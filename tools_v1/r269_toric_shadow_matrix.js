'use strict';
// ============================================================================
//  r269_toric_shadow_matrix.js — extended shadow matrix for the Toric Optimizer
//  running on the frozen IOL-plane model (R266/R267/R268).
//
//  Every case runs the REAL production optimizeToric through
//  toricOptimizer.optimizeToricIOLPlaneShadow on a field transported by the
//  frozen chain (corneaIOLPlaneRayLanding → propagateCorneaOPD_raybundle).
//
//  MATRIX
//    oblique axes  : 0, 10, 30, 45, 70, 90, 120, 150, 170°   (+ mirrored OD/OG)
//    ELP           : 3.5, 4.5, 5.5 mm
//    pupils        : 3.0, 4.5, 6.0 mm
//    toricities    : 7.6/8.0 (~2.26 D) and 7.4/8.2 (~4.5 D)
//    spherical     : 7.8/7.8 control (no parasitic cylinder)
//
//  CHECKS per case
//    * recommended cylinder matches the IOL-plane cylinder of the TRUE target
//      OPL (internal concordance, ≤ 0.05 D) — the optimizer must not distort
//      the physically transported magnitude;
//    * recommended axis matches the true IOL-plane axis in the OPHTHALMIC
//      POSITIVE-CYLINDER convention, i.e. IOL mark axis = wavefront-astigmatism
//      axis + 90° (the toric adds power on the flat corneal meridian). This
//      90° offset is a convention, not an error: it is cross-checked by the
//      convention-free residual test below;
//    * CONVENTION-FREE: applying the recommended (cyl, axis) candidate to the
//      transported field leaves < 0.05 D of residual cylinder;
//    * anti-double-Q contract satisfied on every single run (mag ≡ 1,
//      K-plane off, Z2 restoration off);
//    * OD/OG mirror symmetry: axis(mirror) = 180 − axis (≤ 1.0°),
//      cylinder identical (≤ 0.02 D);
//    * monotonicity: cylinder increases with ELP, at fixed cornea/pupil;
//    * determinism: identical result on a repeated run.
//
//  Internal-concordance gates; NOT an external Zemax validation.
//  Exit ≠ 0 on any failure.  Env: R269_FULL=1 for the full matrix.
// ============================================================================
const fs = require('fs'), path = require('path'), vm = require('vm');
global.window = global; global.self = global;
const ROOT = path.resolve(__dirname, '..'), SRC = path.join(ROOT, 'src');
function load(f) { vm.runInThisContext(fs.readFileSync(f, 'utf8'), { filename: f }); }
['core/math.js', 'core/utils.js', 'core/iolPose.js', 'core/toric.js', 'core/cornea.js',
 'core/optics.js'].forEach(f => load(path.join(SRC, f)));
load(path.join(SRC, 'core', 'toricSynth.js'));
if (global.toricSynth && !window.toricSynth) window.toricSynth = global.toricSynth;
load(path.join(SRC, 'core', 'toricSynthZernike.js'));
const TO = require(path.join(SRC, 'analysis', 'toricOptimizer.js'));
require(path.join(SRC, 'analysis', 'iolPlaneTransportPropagate.js'));
const TRANSPORT = globalThis.AIOLsciIOLPlaneTransportPropagate;

const SQRT6 = Math.sqrt(6), NAQ = 1.336, GRIDN = 128, DIAM = 10.0, CGRID = 141, KIDX = 1.3375;
const TH = { cyl_D: 0.05, axis_deg: 1.0, residual_D: 0.05, mirrorCyl_D: 0.02, mirrorAxis_deg: 1.0 };

let failures = 0, checks = 0, cases = 0;
function gate(name, cond, detail) {
  checks++;
  const ok = !!cond;
  if (!ok) { failures++; console.log(`FAIL  ${name}${detail ? '  [' + detail + ']' : ''}`); }
  return ok;
}
function axisDist(a, b) { let d = Math.abs((((a - b) % 180) + 180) % 180); return d > 90 ? 180 - d : d; }

function fitCylAxis(W, mask, X, Y, R) {
  const M = Array.from({ length: 6 }, () => new Float64Array(7));
  let nu = 0;
  for (let i = 0; i < W.length; i++) {
    if (!mask[i] || !Number.isFinite(W[i]) || !Number.isFinite(X[i]) || !Number.isFinite(Y[i])) continue;
    const x = X[i], y = Y[i];
    const g = [1, x, y, x * x + y * y, SQRT6 * (x * x - y * y) / (R * R), SQRT6 * (2 * x * y) / (R * R)];
    for (let r = 0; r < 6; r++) { for (let c = 0; c < 6; c++) M[r][c] += g[r] * g[c]; M[r][6] += g[r] * W[i]; }
    nu++;
  }
  if (nu < 24) return { cyl: NaN, axis: NaN };
  for (let c = 0; c < 6; c++) {
    let p = c;
    for (let r = c + 1; r < 6; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    const t = M[c]; M[c] = M[p]; M[p] = t;
    for (let r = c + 1; r < 6; r++) { const f = M[r][c] / M[c][c]; for (let k = c; k < 7; k++) M[r][k] -= f * M[c][k]; }
  }
  const s = new Float64Array(6);
  for (let r = 5; r >= 0; r--) { let v = M[r][6]; for (let k = r + 1; k < 6; k++) v -= M[r][k] * s[k]; s[r] = v / M[r][r]; }
  const cyl = 4 * SQRT6 * Math.hypot(s[4], s[5]) / (R * R);
  return { cyl, axis: cyl > 1e-10 ? ((0.5 * Math.atan2(s[5], s[4]) * 180 / Math.PI) % 180 + 180) % 180 : NaN };
}

// oblique toric cornea (same construction as the R255 gate)
function buildObliqueCornea(antRx, antRy, thetaDeg, mirror) {
  const elev = buildReferenceBiconicCornea({
    diameterMm: DIAM, gridN: CGRID, thicknessMm: 0.55, antRx, antRy,
    antQx: -0.26, antQy: -0.26, postRx: 6.40, postRy: 6.40, postQx: -0.24, postQy: -0.24,
    posteriorShellModel: 'independent_biconic' });
  if (!thetaDeg && !mirror) return elev;
  const th = (mirror ? -1 : 1) * thetaDeg * Math.PI / 180;
  const c = Math.cos(th), s = Math.sin(th);
  const nx = elev.front.nx, ny = elev.front.ny, X = elev.front.x, Y = elev.front.y, half = DIAM / 2;
  const z = new Float64Array(nx * ny);
  for (let iy = 0; iy < ny; iy++) for (let ix = 0; ix < nx; ix++) {
    const xx = X[ix], yy = Y[iy], r = Math.hypot(xx, yy);
    const xr = xx * c + yy * s, yr = -xx * s + yy * c;
    z[iy * nx + ix] = (r <= half) ? biconicSagMm(xr, yr, antRx, antRy, -0.26, -0.26) : NaN;
  }
  const rotFront = attachUniformGridMeta({ x: X.slice(), y: Y.slice(), z, nx, ny, units: 'mm', z_units: 'mm' });
  addGradientsToSurf(rotFront);
  const brf = new Float64Array(nx * ny);
  for (let i = 0; i < nx * ny; i++) brf[i] = (Number.isFinite(elev.back.z[i]) && Number.isFinite(z[i])) ? (elev.back.z[i] - z[i]) : NaN;
  const rotBRF = attachUniformGridMeta({ x: X.slice(), y: Y.slice(), z: brf, nx, ny, units: 'mm', z_units: 'mm' });
  addGradientsToSurf(rotBRF);
  return Object.assign({}, elev, { front: rotFront, backRelFront: rotBRF });
}

function makeEvaluator(R) {
  return function (totalOPD, grid) {
    const c = fitCylAxis(totalOPD, grid.mask, grid.X, grid.Y, R);
    const q = Math.exp(-(c.cyl * c.cyl) / (2 * 0.25 * 0.25));
    return { Strehl: q, MTFa: q, EE_20um: q, residualCyl_D: c.cyl };
  };
}

// one full shadow run + the TRUE target-OPL reference for the same case
function runCase(elev, pupil, ELP, rx, ry) {
  const grid = buildPupilGrid(pupil, GRIDN), N = GRIDN * GRIDN;
  global.APP = { appState: { pentacam: { elevation: elev } } };
  const cfgO = { nAir: 1, nCornea: 1.376, nAq: NAQ, gridN: GRIDN, pupilDiameter: pupil, corneaModel: 'raytrace' };
  const rt = corneaRaytraceOPL(grid, elev, cfgO);
  const W = new Float64Array(N);
  for (let i = 0; i < N; i++) W[i] = (grid.mask[i] && Number.isFinite(rt.opl_um[i])) ? -rt.opl_um[i] : NaN;
  const land = corneaIOLPlaneRayLanding(grid, cfgO, ELP);
  if (!land || !land.ok || !land.opl) return { ok: false, reason: 'landing:' + (land && land.reason) };
  // TRUE IOL-plane reference from the physical landings (independent of the module)
  let h = 0;
  for (let i = 0; i < N; i++) if (land.valid[i]) h = Math.max(h, Math.abs(land.Xt[i]), Math.abs(land.Yt[i]));
  const ref = fitCylAxis(land.opl, land.valid, land.Xt, land.Yt, h);
  const tr = TRANSPORT(W, { X: grid.X, Y: grid.Y, mask: grid.mask }, ELP,
    { nAq: NAQ, keepInputGrid: true, landing: land });
  if (!tr || !tr.ok) return { ok: false, reason: 'transport:' + (tr && tr.reason) };
  const field = {
    corneaOPD: tr.opd, grid: { X: tr.X, Y: tr.Y, mask: tr.mask, R_mm: tr.R_iol_mm },
    R_iol_mm: tr.R_iol_mm, modelVersion: tr.modelVersion,
    physicalELP_mm: ELP, ELPSource: 'r269_matrix_fixed_physical_plane'
  };
  const Kf = 1000 * (KIDX - 1) / Math.max(rx, ry), Ks = 1000 * (KIDX - 1) / Math.min(rx, ry);
  const sh = TO.optimizeToricIOLPlaneShadow({ noBaseIOLPhaseReason: 'r269_cornea_only_matrix_no_implant_phase',
    iolPlaneField: field,
    optimizerOpts: {
      evaluator: makeEvaluator(tr.R_iol_mm), cfg: { R_iol_mm: tr.R_iol_mm },
      mcSamples: 1, surrounding_index: NAQ, mediumRefractiveIndex: NAQ,
      K_flat_D: Kf, K_steep_D: Ks, K_mean_D: 0.5 * (Kf + Ks)
    }
  });
  if (!sh.ok) return { ok: false, reason: 'shadow:' + sh.reason };
  const best = sh.result.best || sh.result.coarseBest;
  // CONVENTION-FREE check: synthesise the recommended candidate on the SAME
  // transported field and measure the residual cylinder it leaves.
  let residual = NaN;
  if (best && Number.isFinite(best.cyl_D) && Number.isFinite(best.axis_deg)) {
    const opd = window.toricSynthZernike.synthesizeToricIOL_OPD({
      X: tr.X, Y: tr.Y, mask: tr.mask,
      cyl_D: best.cyl_D, axis_deg: best.axis_deg, R_iol_mm: tr.R_iol_mm,
      iol_refractive_index: 1.55, surrounding_index: NAQ,
      inputScaleAlongAxis: 1, inputScalePerpendicular: 1
    });
    const tot = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      tot[i] = (tr.mask[i] && Number.isFinite(tr.opd[i]) && Number.isFinite(opd[i]))
        ? tr.opd[i] + opd[i] : NaN;
    }
    residual = Math.abs(fitCylAxis(tot, tr.mask, tr.X, tr.Y, tr.R_iol_mm).cyl);
  }
  return {
    ok: true, refCyl: ref.cyl, refAxis: ref.axis,
    bestCyl: best ? best.cyl_D : NaN, bestAxis: best ? best.axis_deg : NaN,
    seedCyl: sh.result.seed ? sh.result.seed.cyl_D : NaN,
    residualCyl_D: residual,
    contract: sh.contract,
    calibration: sh.result.astigmatismCalibration
  };
}

const FULL = process.env.R269_FULL === '1';
// R269_ANGLES / R269_ELPS / R269_PUPILS allow slicing the full matrix into
// timeout-friendly chunks without changing the physics.
function _envList(name, dflt) {
  const v = process.env[name];
  if (!v) return dflt;
  return v.split(',').map(x => parseFloat(x)).filter(x => Number.isFinite(x));
}
const ANGLES = _envList('R269_ANGLES', FULL ? [0, 10, 30, 45, 70, 90, 120, 150, 170] : [0, 30, 70, 120, 170]);
const ELPS = _envList('R269_ELPS', FULL ? [3.5, 4.5, 5.5] : [4.5]);
const PUPILS = _envList('R269_PUPILS', FULL ? [3.0, 4.5, 6.0] : [3.0, 4.5]);
const TORICITIES = [[7.6, 8.0], [7.4, 8.2]];

console.log('--- R269 Toric Optimizer shadow matrix'
  + (FULL ? ' (FULL)' : ' (standard; R269_FULL=1 for the full matrix)') + ' ---');

const rows = [];
// ---- spherical control -----------------------------------------------------
{
  const sph = buildObliqueCornea(7.8, 7.8, 0, false);
  for (const ELP of ELPS) {
    const r = runCase(sph, 3.0, ELP, 7.8, 7.8);
    cases++;
    gate(`spherical control ELP=${ELP}: run ok`, r.ok, r.reason);
    if (r.ok) gate(`spherical control ELP=${ELP}: no parasitic cylinder`, Math.abs(r.bestCyl) < 0.01,
      'best=' + r.bestCyl.toFixed(4));
  }
}

// ---- oblique × ELP × pupil × toricity --------------------------------------
for (const [rx, ry] of TORICITIES) {
  for (const th of ANGLES) {
    const elev = buildObliqueCornea(rx, ry, th, false);
    for (const ELP of ELPS) {
      for (const pupil of PUPILS) {
        const tag = `${rx}/${ry} θ=${th}° ELP=${ELP} pup=${pupil}`;
        const r = runCase(elev, pupil, ELP, rx, ry);
        cases++;
        if (!gate(`${tag}: run ok`, r.ok, r.reason)) continue;
        gate(`${tag}: cylinder = true IOL-plane OPL (≤ ${TH.cyl_D} D)`,
          Math.abs(r.bestCyl - r.refCyl) <= TH.cyl_D,
          `best=${r.bestCyl.toFixed(3)} ref=${r.refCyl.toFixed(3)}`);
        // ophthalmic positive-cylinder convention: IOL mark axis = astig axis + 90°
        gate(`${tag}: axis = true IOL-plane axis + 90° (positive-cyl convention, ≤ ${TH.axis_deg}°)`,
          axisDist(r.bestAxis, (r.refAxis + 90) % 180) <= TH.axis_deg,
          `best=${r.bestAxis.toFixed(2)} ref+90=${((r.refAxis + 90) % 180).toFixed(2)}`);
        gate(`${tag}: convention-free residual < ${TH.residual_D} D`,
          Number.isFinite(r.residualCyl_D) && r.residualCyl_D < TH.residual_D,
          'residual=' + (Number.isFinite(r.residualCyl_D) ? r.residualCyl_D.toFixed(4) : 'NaN') + ' D');
        gate(`${tag}: anti-double-Q contract`,
          r.contract.cylinderMagnificationEffective === 1
          && r.calibration.usesLegacyKPlaneConversion !== true
          && r.calibration.prepropagatedAstigmatismRestored !== true
          && r.contract.optimizerPropagationDistance_mm === 0);
        gate(`${tag}: physical ELP preserved`, r.contract.physicalELP_mm === ELP);
        rows.push({ cornea: rx + '/' + ry, theta: th, ELP, pupil,
          refCyl: +r.refCyl.toFixed(4), bestCyl: +r.bestCyl.toFixed(4),
          refAxis: +r.refAxis.toFixed(2), bestAxis: +r.bestAxis.toFixed(2),
          residualCyl_D: Number.isFinite(r.residualCyl_D) ? +r.residualCyl_D.toFixed(4) : null });
      }
    }
  }
}

// ---- OD/OG mirror symmetry --------------------------------------------------
for (const th of (FULL ? [10, 30, 70, 120, 170] : [30, 70])) {
  const a = runCase(buildObliqueCornea(7.6, 8.0, th, false), 3.0, 4.5, 7.6, 8.0);
  const b = runCase(buildObliqueCornea(7.6, 8.0, th, true), 3.0, 4.5, 7.6, 8.0);
  cases += 2;
  if (!gate(`mirror θ=${th}°: both runs ok`, a.ok && b.ok, (a.reason || '') + (b.reason || ''))) continue;
  gate(`mirror θ=${th}°: cylinder identical (≤ ${TH.mirrorCyl_D} D)`,
    Math.abs(a.bestCyl - b.bestCyl) <= TH.mirrorCyl_D,
    `${a.bestCyl.toFixed(3)} vs ${b.bestCyl.toFixed(3)}`);
  gate(`mirror θ=${th}°: axis mirrored about 0/180 (≤ ${TH.mirrorAxis_deg}°)`,
    axisDist(b.bestAxis, (180 - a.bestAxis + 180) % 180) <= TH.mirrorAxis_deg,
    `${a.bestAxis.toFixed(2)} → ${b.bestAxis.toFixed(2)}`);
}

// ---- ELP monotonicity + determinism ----------------------------------------
{
  const elev = buildObliqueCornea(7.6, 8.0, 0, false);
  const c35 = runCase(elev, 3.0, 3.5, 7.6, 8.0);
  const c55 = runCase(elev, 3.0, 5.5, 7.6, 8.0);
  cases += 2;
  gate('ELP monotonicity: cyl(5.5) > cyl(3.5)', c35.ok && c55.ok && c55.bestCyl > c35.bestCyl,
    c35.ok && c55.ok ? `${c35.bestCyl.toFixed(3)} → ${c55.bestCyl.toFixed(3)}` : 'run failed');
  const rep = runCase(elev, 3.0, 3.5, 7.6, 8.0);
  cases++;
  gate('determinism: repeated run identical', c35.ok && rep.ok
    && c35.bestCyl === rep.bestCyl && c35.bestAxis === rep.bestAxis,
    c35.ok && rep.ok ? `${c35.bestCyl} / ${rep.bestCyl}` : 'run failed');
}

const OUT = path.join(ROOT, 'AIOLsci_astfix', 'out');
if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, '_r269_toric_shadow_matrix.json'), JSON.stringify({
  contract: 'R269_toric_optimizer_shadow_matrix', full: FULL,
  thresholds: TH, cases, checks, failures, rows
}, null, 1));

console.log(`--- ${cases} cases · ${checks - failures}/${checks} checks passed ---`);
if (failures > 0) { console.log('R269 TORIC SHADOW MATRIX: FAIL'); process.exit(1); }
console.log('R269 TORIC SHADOW MATRIX: PASS');
