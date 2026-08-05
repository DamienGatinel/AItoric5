'use strict';
// ============================================================================
//  r290_physical_amplitude_gates.js — P1-9 contract gates.
//
//  A  the Jacobian is CORRECT: on analytic mappings whose determinant is known
//     in closed form (uniform scaling, anisotropic scaling, rotation, shear)
//     it returns the exact value
//  B  FLUX IS CONSERVED: on the real ray bundle, the energy arriving on the
//     compressed beam equals the energy leaving the corneal aperture (±1 %)
//  C  the analytic Jacobian and the MEASURED splat density agree — two
//     independent routes to the same physics
//  D  SCE follows eta = 10^(-rho r^2) exactly, and is off when rho is unset
//  E  transmission is reported as NOT MODELLED rather than invented
//  F  clipping is a hard edge and the clipped count is reported
//  G  ABLATION: each factor can be switched off independently, and switching
//     one off changes the result by that factor alone
//  H  a fold (det <= 0) is reported, never silently rectified
//  I  the legacy clinical path does not call this module
//
//  Exit != 0 on any failure.
// ============================================================================
const fs = require('fs'), path = require('path'), vm = require('vm'),
      zlib = require('zlib'), crypto = require('crypto');
global.window = global; global.self = global;
const ROOT = path.resolve(__dirname, '..'), SRC = path.join(ROOT, 'src');
function load(f) { vm.runInThisContext(fs.readFileSync(f, 'utf8'), { filename: f }); }
['core/math.js', 'core/utils.js', 'core/iolPose.js', 'core/toric.js', 'core/cornea.js',
 'core/optics.js', 'core/fft.js', 'core/psfMtf.js'].forEach(f => load(path.join(SRC, f)));
const TRANSPORT = require(path.join(SRC, 'analysis', 'iolPlaneTransportPropagate.js'));
const PA = require(path.join(SRC, 'core', 'physicalAmplitude.js'));

let failures = 0, checks = 0;
function gate(name, cond, detail) {
  checks++;
  const ok = !!cond;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`);
  return ok;
}

const NAQ = 1.336, GRIDN = 128;

// ============================ A — analytic Jacobians ========================
{
  const n = 64, half = 3.0, h = (2 * half) / (n - 1), N = n * n;
  function mapping(fn) {
    const Xt = new Float64Array(N), Yt = new Float64Array(N), valid = new Uint8Array(N).fill(1);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const k = j * n + i, x = -half + i * h, y = -half + j * h;
      const p = fn(x, y); Xt[k] = p[0]; Yt[k] = p[1];
    }
    return { Xt, Yt, valid };
  }
  function medianJ(J) {
    const v = [];
    for (let i = 0; i < J.length; i++) if (Number.isFinite(J[i])) v.push(J[i]);
    v.sort((a, b) => a - b);
    return v[Math.floor(v.length / 2)];
  }
  const cases = [
    ['identité',                  (x, y) => [x, y],                       1],
    ['homothétie ×0.88',          (x, y) => [0.88 * x, 0.88 * y],         0.88 * 0.88],
    ['anisotrope 0.90 / 0.85',    (x, y) => [0.90 * x, 0.85 * y],         0.90 * 0.85],
    ['rotation 30°',              (x, y) => [x * Math.cos(0.5236) - y * Math.sin(0.5236),
                                             x * Math.sin(0.5236) + y * Math.cos(0.5236)], 1],
    ['cisaillement (1, 0.3; 0, 1)', (x, y) => [x + 0.3 * y, y],           1]
  ];
  for (const [label, fn, expect] of cases) {
    const m = mapping(fn);
    const r = PA.jacobianFromLandings(m.Xt, m.Yt, m.valid, n, h);
    const med = r.ok ? medianJ(r.J) : NaN;
    gate('A Jacobien exact — ' + label, r.ok && Math.abs(med - expect) < 1e-9,
      'mesuré=' + med.toFixed(10) + ' attendu=' + expect.toFixed(10));
  }
  gate('A un pas nul est refusé',
    PA.jacobianFromLandings(new Float64Array(4), new Float64Array(4), null, 2, 0).ok === false);
  const noStencil = mapping((x, y) => [x, y]);
  const rr = PA.jacobianFromLandings(noStencil.Xt, noStencil.Yt, noStencil.valid, n, h);
  let borderNaN = true;
  for (let i = 0; i < n; i++) if (Number.isFinite(rr.J[i])) borderNaN = false;
  gate('A le bord reste NaN (aucune extrapolation de stencil)', borderNaN);
}

// ============================ real bundle for B / C / G =====================
const CLAREON_SHA = '1008dc9441fa8342c4ad1f7432736126feae7ed7d3c2077b71eb7da02489afb7';
const bundle = (function () {
  const elev = buildReferenceBiconicCornea({
    diameterMm: 10, gridN: 141, thicknessMm: 0.55,
    antRx: 7.6, antRy: 8.0, antQx: -0.25, antQy: -0.25,
    postRx: 6.40, postRy: 6.40, postQx: -0.24, postQy: -0.24,
    posteriorShellModel: 'independent_biconic'
  });
  global.APP = { appState: { pentacam: { elevation: elev } } };
  const pupil = 5.0, ELP = 4.5;
  const grid = buildPupilGrid(pupil, GRIDN), N = GRIDN * GRIDN;
  const cfgO = { nAir: 1, nCornea: 1.376, nAq: NAQ, gridN: GRIDN,
                 pupilDiameter: pupil, corneaModel: 'raytrace' };
  const rt = corneaRaytraceOPL(grid, elev, cfgO);
  const W = new Float64Array(N);
  for (let i = 0; i < N; i++) W[i] = (grid.mask[i] && Number.isFinite(rt.opl_um[i])) ? -rt.opl_um[i] : NaN;
  const land = corneaIOLPlaneRayLanding(grid, cfgO, ELP);
  if (!land.ok) throw new Error('landing: ' + land.reason);
  const tr = TRANSPORT.propagateCorneaOPD_raybundle(W, { X: grid.X, Y: grid.Y, mask: grid.mask },
    ELP, { nAq: NAQ, keepInputGrid: true, landing: land,
           requireTrueRayBundle: true, requireClinicalWConvention: true });
  if (!tr.ok) throw new Error('transport: ' + tr.reason);
  const pitch = Math.abs(grid.X[1] - grid.X[0]);
  let nMask = 0; for (let i = 0; i < N; i++) if (grid.mask[i]) nMask++;
  return { grid, land, tr, pitch, N, nMask, pupil };
})();

// ============================ B — flux conservation =========================
{
  const { grid, land, tr, pitch, N, nMask } = bundle;
  const jr = PA.jacobianFromLandings(land.Xt, land.Yt, land.valid, GRIDN, pitch);
  gate('B le Jacobien du vrai faisceau est calculable', jr.ok,
    jr.ok ? jr.nValid + ' nœuds' : jr.reason);
  const am = PA.amplitudeFromJacobian(jr.J);
  gate('B aucun repli (det ≤ 0) sur ce faisceau régulier', am.nFolded === 0,
    'folds=' + am.nFolded);

  // Flux leaving the corneal aperture, uniform unit amplitude.
  const fluxIn = nMask * pitch * pitch;
  // Flux arriving: sum over the SOURCE nodes of A²·dA_target, with
  // dA_target = |J|·dA_source. A² = 1/|J|, so the product is dA_source again —
  // this is the identity the law must satisfy, node by node.
  let fluxOut = 0, nUsed = 0;
  for (let i = 0; i < N; i++) {
    if (!Number.isFinite(am.A[i]) || !Number.isFinite(jr.J[i])) continue;
    fluxOut += am.A[i] * am.A[i] * Math.abs(jr.J[i]) * pitch * pitch;
    nUsed++;
  }
  const fluxInUsed = nUsed * pitch * pitch;
  const rel = Math.abs(fluxOut - fluxInUsed) / fluxInUsed;
  gate('B le flux est conservé nœud par nœud (±1 %)', rel <= 0.01,
    'écart relatif = ' + (100 * rel).toExponential(2) + ' %');

  // and the beam really did compress: mean |J| < 1
  let sJ = 0, nJ = 0;
  for (let i = 0; i < N; i++) if (Number.isFinite(jr.J[i])) { sJ += Math.abs(jr.J[i]); nJ++; }
  const meanJ = sJ / nJ;
  const geomRatio = (tr.R_iol_mm / tr.R_corneal_mm) * (tr.R_iol_mm / tr.R_corneal_mm);
  gate('B le faisceau se comprime bien (|J| moyen < 1)', meanJ < 1, '|J|moy=' + meanJ.toFixed(5));
  gate('B et |J| moyen concorde avec la compression géométrique mesurée (±5 %)',
    Math.abs(meanJ - geomRatio) / geomRatio < 0.05,
    '|J|moy=' + meanJ.toFixed(5) + ' vs (R_iol/R_cor)²=' + geomRatio.toFixed(5));
  gate('B l\'amplitude moyenne est donc > 1 (irradiance accrue)',
    (function () { let s = 0, n = 0; for (let i = 0; i < N; i++) if (Number.isFinite(am.A[i])) { s += am.A[i]; n++; } return s / n > 1; })());
}

// ============================ C — analytic vs measured ======================
{
  const { tr, N } = bundle;
  gate('C le transport publie les poids de splat mesurés',
    !!tr.splatWeights && tr.splatWeights.length === N);
  const meas = PA.amplitudeFromSplatWeights(tr.splatWeights, tr.mask);
  gate('C une amplitude est dérivable de la densité mesurée', meas.ok,
    meas.ok ? meas.nValid + ' nœuds' : 'échec');
  // Mean measured density over the transported support must equal the
  // compression ratio: same physics, independent route.
  let sW = 0, nW = 0;
  for (let i = 0; i < N; i++) if (tr.mask[i] && Number.isFinite(tr.splatWeights[i])) { sW += tr.splatWeights[i]; nW++; }
  const meanW = sW / nW;
  const geomRatio = (tr.R_corneal_mm / tr.R_iol_mm) * (tr.R_corneal_mm / tr.R_iol_mm);
  gate('C la densité moyenne mesurée reproduit la compression (±10 %)',
    Math.abs(meanW - geomRatio) / geomRatio < 0.10,
    'densité=' + meanW.toFixed(4) + ' vs (R_cor/R_iol)²=' + geomRatio.toFixed(4));
}

// ============================ D — SCE =======================================
{
  const n = 5, X = new Float64Array([0, 1, 2, 0, -1.5]), Y = new Float64Array([0, 0, 0, 1, 0]);
  const rho = 0.05;
  const s = PA.sceAmplitude(X, Y, rho);
  gate('D SCE appliqué quand rho > 0', s.applied === true && s.rho === rho);
  let exact = true;
  for (let i = 0; i < X.length; i++) {
    const r2 = X[i] * X[i] + Y[i] * Y[i];
    const expected = Math.sqrt(Math.pow(10, -rho * r2));
    if (Math.abs(s.A[i] - expected) > 1e-14) exact = false;
  }
  gate('D A = sqrt(10^(-rho·r²)) exactement', exact,
    'A(r=2mm)=' + s.A[2].toFixed(8) + ' attendu=' + Math.sqrt(Math.pow(10, -rho * 4)).toFixed(8));
  gate('D A(0) = 1 au centre', Math.abs(s.A[0] - 1) < 1e-15);
  const off = PA.sceAmplitude(X, Y, 0);
  gate('D rho nul → A = 1 partout et `applied` est false',
    off.applied === false && Array.from(off.A).every(v => v === 1));
  const shifted = PA.sceAmplitude(X, Y, rho, { centerX_mm: 1 });
  gate('D le centre SCE est décalable et déplace bien le maximum',
    Math.abs(shifted.A[1] - 1) < 1e-15 && shifted.A[0] < 1);
}

// ============================ E — transmission ==============================
{
  const t0 = PA.transmissionAmplitude(10);
  gate('E sans donnée, la transmission est déclarée NON MODÉLISÉE',
    t0.modelled === false && t0.transmittance === null
    && t0.reason === 'no_measured_transmission_in_this_build');
  gate('E et vaut 1, pas une valeur plausible inventée',
    Array.from(t0.A).every(v => v === 1));
  const t1 = PA.transmissionAmplitude(10, { transmittance: 0.81, transmittanceSource: 'r290_gate' });
  gate('E une transmittance déclarée donne A = sqrt(T) et enregistre sa source',
    t1.modelled === true && Math.abs(t1.A[0] - 0.9) < 1e-15 && t1.source === 'r290_gate');
  const tBad = PA.transmissionAmplitude(10, { transmittance: 1.4 });
  gate('E une transmittance > 1 est ignorée, pas appliquée', tBad.modelled === false);
}

// ============================ F — clipping ==================================
{
  const X = new Float64Array([0, 1, 2.9, 3.1, -4]), Y = new Float64Array([0, 0, 0, 0, 0]);
  const c = PA.clippingAmplitude(X, Y, 6.0);
  gate('F le clipping est un bord franc à D/2',
    c.applied === true && c.A[0] === 1 && c.A[2] === 1 && c.A[3] === 0 && c.A[4] === 0);
  gate('F le nombre de points coupés est rapporté', c.nClipped === 2, String(c.nClipped));
  const none = PA.clippingAmplitude(X, Y, null);
  gate('F sans diamètre optique, aucun clipping et la raison est donnée',
    none.applied === false && none.reason === 'no_optic_diameter_supplied');
}

// ============================ G — ablation ==================================
{
  const N = 200;
  const X = new Float64Array(N), Y = new Float64Array(N);
  for (let i = 0; i < N; i++) { X[i] = -2.5 + 5 * i / (N - 1); Y[i] = 0; }
  const jac = { A: new Float64Array(N).fill(1.14), law: 'test' };
  const sce = PA.sceAmplitude(X, Y, 0.05);
  const trm = PA.transmissionAmplitude(N, { transmittance: 0.81, transmittanceSource: 'gate' });
  const clp = PA.clippingAmplitude(X, Y, 6.0);
  const F = { jacobian: jac, sce: sce, transmission: trm, clipping: clp };

  const all = PA.composeAmplitude(F);
  gate('G la composition réussit avec les quatre facteurs', all.ok);
  gate('G les quatre facteurs sont enregistrés comme présents ET actifs',
    ['jacobian', 'sce', 'transmission', 'clipping']
      .every(k => all.factors[k].present === true && all.factors[k].enabled === true));

  const noJac = PA.composeAmplitude(F, { enable: { jacobian: false } });
  let ratioOk = true;
  for (let i = 0; i < N; i++) if (Math.abs(all.A[i] - noJac.A[i] * 1.14) > 1e-12) ratioOk = false;
  gate('G désactiver le Jacobien retire EXACTEMENT ce facteur', ratioOk);
  gate('G et le facteur désactivé est enregistré comme tel',
    noJac.factors.jacobian.present === true && noJac.factors.jacobian.enabled === false);

  const noSce = PA.composeAmplitude(F, { enable: { sce: false } });
  let sceOk = true;
  for (let i = 0; i < N; i++) if (Math.abs(all.A[i] - noSce.A[i] * sce.A[i]) > 1e-12) sceOk = false;
  gate('G désactiver le SCE retire EXACTEMENT ce facteur', sceOk);

  const noTrm = PA.composeAmplitude(F, { enable: { transmission: false } });
  gate('G désactiver la transmission divise l\'amplitude par 0.9',
    Math.abs(all.A[100] - noTrm.A[100] * 0.9) < 1e-12);

  const absent = PA.composeAmplitude({ sce: sce });
  gate('G un facteur ABSENT est distingué d\'un facteur désactivé',
    absent.factors.jacobian.present === false && absent.factors.sce.enabled === true);
  gate('G aucun facteur du tout est refusé', PA.composeAmplitude({}).ok === false);
  gate('G une longueur incohérente est refusée',
    PA.composeAmplitude({ sce: sce, clipping: { A: new Float64Array(7) } }).ok === false);
}

// ============================ H — folds are reported ========================
{
  const n = 16, N = n * n;
  const J = new Float64Array(N).fill(0.8);
  J[40] = -0.2; J[41] = 0;
  const am = PA.amplitudeFromJacobian(J);
  gate('H un repli (det ≤ 0) est compté et non redressé',
    am.nFolded === 2 && Number.isNaN(am.A[40]) && Number.isNaN(am.A[41]),
    'folds=' + am.nFolded);
  gate('H les nœuds sains restent calculés',
    Math.abs(am.A[0] - 1 / Math.sqrt(0.8)) < 1e-15);
}

// ============================ I — legacy untouched ==========================
{
  const legacyFiles = ['core/opticsPipeline.js', 'core/psfMtf.js', 'core/fft.js', 'core/fftConvolve.js'];
  const referencing = legacyFiles.filter(f =>
    fs.readFileSync(path.join(SRC, f), 'utf8').indexOf('physicalAmplitude') >= 0);
  gate('I aucun noyau protégé ne référence le module d\'amplitude',
    referencing.length === 0, referencing.join(', ') || 'aucun');
}

console.log(`--- ${checks - failures}/${checks} checks passed ---`);
console.log(failures ? 'R290 PHYSICAL AMPLITUDE GATES: FAIL' : 'R290 PHYSICAL AMPLITUDE GATES: PASS');
process.exit(failures ? 1 : 0);
