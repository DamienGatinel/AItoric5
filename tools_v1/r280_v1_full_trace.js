'use strict';
// ============================================================================
//  r280_v1_full_trace.js — INSTRUMENTED END-TO-END TRACE of the frozen model
//
//      iol_plane_raybundle_astig_physical_focus_v1
//
//  Purpose: give an external auditor the numerical value of EVERY intermediate
//  quantity of one complete v1 run, in the order the production code computes
//  them, using the PRODUCTION functions only (no reimplementation).
//
//  It is a TRACE, not a gate: it asserts nothing except that the pipeline runs.
//  The pass/fail contracts live in r266/r267/r268/r269/r273/r275/r276b.
//
//  Stages traced (see AUDIT_V1_PIPELINE.md for the matching narrative):
//    S0  configuration + source hashes
//    S1  pupil grid                 buildPupilGrid()
//    S2  corneal wavefront          corneaRaytraceOPL()          [optics.js]
//    S3  ray landing at IOL plane   corneaIOLPlaneRayLanding()   [optics.js]
//    S4  posed implant OPD          sampleImplant()              [optics.js]
//    S5  transport                  propagateCorneaOPD_raybundle()
//    S6  composition + focus        composeCombinedField()
//    S7  cylinder / axis read-out   Zernike Z2±2 least squares (audit metric)
//    S8  vergence closure           applyVergence() + fitVergence()
//    S9  PSF / MTF                  psfFromWavefront() + mtfFromPsf() [protected]
//    S10 pupil geometry snapshot    footprintFromLandings()
//
//  Usage:
//    node tools/r280_v1_full_trace.js                 → text trace on stdout
//    node tools/r280_v1_full_trace.js --json out.json → machine-readable dump
//    node tools/r280_v1_full_trace.js --case toric_5.24
// ============================================================================
const fs = require('fs'), path = require('path'), vm = require('vm'),
      zlib = require('zlib'), crypto = require('crypto');
global.window = global; global.self = global;
const ROOT = path.resolve(__dirname, '..'), SRC = path.join(ROOT, 'src');

function load(f) { vm.runInThisContext(fs.readFileSync(f, 'utf8'), { filename: f }); }
function sha(f) { return crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); }

const LOADED = ['core/math.js', 'core/utils.js', 'core/iolPose.js', 'core/toric.js',
  'core/cornea.js', 'core/optics.js', 'core/fft.js', 'core/psfMtf.js'];
LOADED.forEach(f => load(path.join(SRC, f)));
const TRANSPORT = require(path.join(SRC, 'analysis', 'iolPlaneTransportPropagate.js'));
const DIAG = require(path.join(SRC, 'analysis', 'iolPlaneTransportDiagnostics.js'));
const V1 = require(path.join(SRC, 'analysis', 'iolPlaneAstigPhysicalFocusV1.js'));
const PG = require(path.join(SRC, 'core', 'pupilGeometry.js'));

// ---------------------------------------------------------------- utilities
const T = [];                       // trace records (JSON)
function emit(stage, title, obj) { T.push({ stage, title, data: obj }); return obj; }
function f(v, n) {
  if (v === null || v === undefined) return 'n/a';
  return Number.isFinite(+v) ? (+v).toFixed(n == null ? 6 : n) : String(v);
}
function stats(a, mask) {
  let n = 0, s = 0, mn = Infinity, mx = -Infinity, nan = 0, tot = 0;
  for (let i = 0; i < a.length; i++) {
    if (mask && !mask[i]) continue;
    tot++;
    if (!Number.isFinite(a[i])) { nan++; continue; }
    n++; s += a[i]; if (a[i] < mn) mn = a[i]; if (a[i] > mx) mx = a[i];
  }
  if (!n) return { n: 0, nan, inMask: tot };
  const mean = s / n; let v = 0;
  for (let i = 0; i < a.length; i++) {
    if (mask && !mask[i]) continue;
    if (Number.isFinite(a[i])) v += (a[i] - mean) * (a[i] - mean);
  }
  return { n, nan, inMask: tot, min: mn, max: mx, mean, rms: Math.sqrt(v / n), ptv: mx - mn };
}
function fmtStats(s) {
  if (!s || !s.n) return 'n=0';
  return `n=${s.n}/${s.inMask} nan=${s.nan} min=${f(s.min, 4)} max=${f(s.max, 4)} `
       + `mean=${f(s.mean, 4)} rms(dev)=${f(s.rms, 4)} PtV=${f(s.ptv, 4)}`;
}

// ------------------------------------------------- real Clareon (hash-locked)
const CLAREON_SHA = '1008dc9441fa8342c4ad1f7432736126feae7ed7d3c2077b71eb7da02489afb7';
const CLAREON_FILE = path.join(ROOT, 'AIOLsci_astfix', 'vendor', 'demoData_clareon.js');
const IOLDATA = (function () {
  const raw = fs.readFileSync(CLAREON_FILE, 'utf8');
  const mm = raw.match(/DEMO_IMPLANT_R397_ALCON_CLAREON_22_20_0DX2_B64\s*=\s*`([^`]*)`/);
  if (!mm) throw new Error('Clareon blob not found');
  const b64sha = crypto.createHash('sha256').update(mm[1]).digest('hex');
  if (b64sha !== CLAREON_SHA) throw new Error('Clareon hash mismatch: ' + b64sha);
  const R = JSON.parse(zlib.gunzipSync(Buffer.from(mm[1], 'base64')).toString('utf8'));
  const x = Float64Array.from(R.x), y = Float64Array.from(R.y);
  const nx = x.length, ny = y.length, twoD = Array.isArray(R.w[0]);
  const w = new Float64Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const v = twoD ? R.w[j][i] : R.w[j * nx + i];
    w[j * nx + i] = (v == null || !Number.isFinite(+v)) ? NaN : +v;
  }
  // R266 §4.6 — controlled repair of ISOLATED interior holes only.
  let repaired = 0;
  for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const k = j * nx + i;
    if (Number.isFinite(w[k])) continue;
    const a = w[k - 1], b = w[k + 1], c = w[k - nx], d = w[k + nx];
    if ([a, b, c, d].every(Number.isFinite)) { w[k] = 0.25 * (a + b + c + d); repaired++; }
  }
  return { x, y, w, nx, ny, x0: x[0], y0: y[0],
           invDx: 1 / (x[1] - x[0]), invDy: 1 / (y[1] - y[0]),
           _repairedIsolatedHoles: repaired, _b64sha256: b64sha };
})();

// ------------------------------------------------------------------- cases
const CASES = {
  'toric_3.49': { rx: 7.6, ry: 8.0, pupil: 3.49, ELP: 4.40 },
  'toric_5.24': { rx: 7.6, ry: 8.0, pupil: 5.24, ELP: 4.40 },
  'toric_ref':  { rx: 7.6, ry: 8.0, pupil: 5.00, ELP: 4.50 },
  'sph_3.49':   { rx: 7.8, ry: 7.8, pupil: 3.49, ELP: 4.40 },
  'sph_5.24':   { rx: 7.8, ry: 7.8, pupil: 5.24, ELP: 4.40 }
};
const argv = process.argv.slice(2);
const CASEID = (argv.indexOf('--case') >= 0) ? argv[argv.indexOf('--case') + 1] : 'toric_ref';
const JSONOUT = (argv.indexOf('--json') >= 0) ? argv[argv.indexOf('--json') + 1] : null;
const C = CASES[CASEID];
if (!C) { console.error('unknown case: ' + CASEID + ' (have: ' + Object.keys(CASES) + ')'); process.exit(2); }

const GRIDN = 128, PAD = 4, LAMBDA = 0.555, NAQ = 1.336, SQRT6 = Math.sqrt(6);
// A deliberately NON-ZERO pose, so the trace also proves pose preservation.
const POSE = { decXmm: 0.20, decYmm: -0.15, rotDeg: 7, tiltXdeg: 3, tiltYdeg: -2 };

// ============================================================================
//  S0 — configuration and provenance
// ============================================================================
console.log('='.repeat(78));
console.log('  R280 — TRACE COMPLÈTE DU CALCUL v1  ·  case = ' + CASEID);
console.log('  model = ' + V1.MODEL_VERSION);
console.log('  contract = ' + V1.CONTRACT_VERSION + '   focus policy = ' + V1.FOCUS_POLICY);
console.log('='.repeat(78));

const S0 = emit('S0', 'configuration', {
  case: CASEID,
  cornea: { antRx_mm: C.rx, antRy_mm: C.ry, antQ: -0.25,
            postRx_mm: 6.40, postRy_mm: 6.40, postQ: -0.24,
            thickness_mm: 0.55, model: 'reference_biconic_independent_posterior' },
  pupilDiameter_mm: C.pupil, ELP_mm: C.ELP,
  gridN: GRIDN, padFactor: PAD, wavelength_um: LAMBDA,
  n: { air: 1, cornea: 1.376, aqueous: NAQ },
  iolPose: POSE,
  implant: { source: path.relative(ROOT, CLAREON_FILE), b64sha256: IOLDATA._b64sha256,
             nx: IOLDATA.nx, ny: IOLDATA.ny,
             repairedIsolatedHoles: IOLDATA._repairedIsolatedHoles },
  sources: LOADED.reduce((o, r) => (o[r] = sha(path.join(SRC, r)).slice(0, 16), o), {
    'analysis/iolPlaneTransportPropagate.js': sha(path.join(SRC, 'analysis/iolPlaneTransportPropagate.js')).slice(0, 16),
    'analysis/iolPlaneAstigPhysicalFocusV1.js': sha(path.join(SRC, 'analysis/iolPlaneAstigPhysicalFocusV1.js')).slice(0, 16),
    'core/pupilGeometry.js': sha(path.join(SRC, 'core/pupilGeometry.js')).slice(0, 16)
  })
});
console.log('\n[S0] configuration');
console.log('  cornée biconique  Rx=' + C.rx + ' Ry=' + C.ry + ' mm  (Q=-0.25) · postérieure 6.40/6.40 (Q=-0.24) · e=0.55 mm');
console.log('  pupille (plan cornéen) = ' + C.pupil + ' mm      ELP physique = ' + C.ELP + ' mm');
console.log('  gridN = ' + GRIDN + '  padFactor = ' + PAD + '  λ = ' + LAMBDA + ' µm  n_aq = ' + NAQ);
console.log('  pose IOL imposée : dec=(' + POSE.decXmm + ', ' + POSE.decYmm + ') mm, rot=' + POSE.rotDeg
          + '°, tilt=(' + POSE.tiltXdeg + ', ' + POSE.tiltYdeg + ')°');
console.log('  implant Clareon 22.20 D  sha256(b64)=' + IOLDATA._b64sha256.slice(0, 16) + '…  '
          + IOLDATA.nx + '×' + IOLDATA.ny + ' nœuds, ' + IOLDATA._repairedIsolatedHoles + ' trou(s) isolé(s) réparé(s)');

// ============================================================================
//  S1 — pupil grid
// ============================================================================
const elev = buildReferenceBiconicCornea({
  diameterMm: 10, gridN: 141, thicknessMm: 0.55,
  antRx: C.rx, antRy: C.ry, antQx: -0.25, antQy: -0.25,
  postRx: 6.40, postRy: 6.40, postQx: -0.24, postQy: -0.24,
  posteriorShellModel: 'independent_biconic'
});
global.APP = { appState: { pentacam: { elevation: elev } } };

const grid = buildPupilGrid(C.pupil, GRIDN);
const N = GRIDN * GRIDN;
let nMask = 0; for (let i = 0; i < N; i++) if (grid.mask[i]) nMask++;
const pitch = Math.abs(grid.X[1] - grid.X[0]);
const S1 = emit('S1', 'buildPupilGrid', {
  gridN: GRIDN, N, nInMask: nMask, fillRatio: nMask / N,
  pitch_mm: pitch, xMin_mm: grid.X[0], xMax_mm: grid.X[N - 1],
  halfWidth_mm: Math.max(Math.abs(grid.X[0]), Math.abs(grid.X[N - 1])),
  maskRadius_mm: C.pupil / 2,
  note: 'Grille carrée régulière, masque = disque de rayon pupille/2. La demi-largeur '
      + 'de la grille (et donc le pas) est conservée par le transport (keepInputGrid), '
      + "ce qui fixe l'échelle de fréquence de la MTF."
});
console.log('\n[S1] grille pupillaire — buildPupilGrid(' + C.pupil + ', ' + GRIDN + ')');
console.log('  N = ' + N + ' nœuds, ' + nMask + ' dans le masque (' + f(100 * nMask / N, 2) + ' %)');
console.log('  pas = ' + f(pitch, 6) + ' mm   x ∈ [' + f(grid.X[0], 4) + ', ' + f(grid.X[N - 1], 4) + '] mm');

// ============================================================================
//  S2 — corneal wavefront by true double-surface raytrace
// ============================================================================
const cfgO = { nAir: 1, nCornea: 1.376, nAq: NAQ, gridN: GRIDN,
               pupilDiameter: C.pupil, corneaModel: 'raytrace' };
const rt = corneaRaytraceOPL(grid, elev, cfgO);
const corneaOPD = new Float64Array(N);
for (let i = 0; i < N; i++)
  corneaOPD[i] = (grid.mask[i] && Number.isFinite(rt.opl_um[i])) ? -rt.opl_um[i] : NaN;
const s2 = stats(corneaOPD, grid.mask);
const S2 = emit('S2', 'corneaRaytraceOPL', {
  convention: 'W = -OPL  (clinical_W_equals_minus_OPL)',
  unit: 'µm', stats: s2, warning: rt.warning || null
});
console.log('\n[S2] front d\'onde cornéen — corneaRaytraceOPL()  [src/core/optics.js]');
console.log('  convention W = −OPL (µm) : ' + fmtStats(s2));

// ============================================================================
//  S3 — ray landing at the physical IOL plane
// ============================================================================
const land = corneaIOLPlaneRayLanding(grid, cfgO, C.ELP);
if (!land.ok) { console.error('landing failed: ' + land.reason); process.exit(3); }
const sOPL = stats(land.opl, land.valid);
let nValid = 0; for (let i = 0; i < N; i++) if (land.valid[i]) nValid++;
// landing extent
let lxmin = Infinity, lxmax = -Infinity, lymin = Infinity, lymax = -Infinity;
for (let i = 0; i < N; i++) {
  if (!land.valid[i]) continue;
  if (land.Xt[i] < lxmin) lxmin = land.Xt[i]; if (land.Xt[i] > lxmax) lxmax = land.Xt[i];
  if (land.Yt[i] < lymin) lymin = land.Yt[i]; if (land.Yt[i] > lymax) lymax = land.Yt[i];
}
const S3 = emit('S3', 'corneaIOLPlaneRayLanding', {
  d_mm: land.d_mm, nValid, rayCoverage_pct: land.rayCoverage_pct,
  beamCenterWorld_mm: land.beamCenterWorld_mm,
  coordinateFrame: land.coordinateFrame,
  wavefrontConvention: land.wavefrontConvention,
  trueOPLAtTargetPlane: land.trueOPLAtTargetPlane,
  landingExtent_mm: { xMin: lxmin, xMax: lxmax, yMin: lymin, yMax: lymax,
                      widthX: lxmax - lxmin, widthY: lymax - lymin },
  oplAtIOLPlane_stats_um: sOPL,
  rejections: land.diagnostics
});
console.log('\n[S3] atterrissage au plan IOL — corneaIOLPlaneRayLanding(grid, cfg, ' + C.ELP + ')');
console.log('  rayons valides : ' + nValid + '  (couverture ' + f(land.rayCoverage_pct, 2)
          + ' % du masque pupillaire)');
console.log('  compteurs : hors masque=' + (land.diagnostics.nOutsideMask || 0)
          + ' clampés=' + land.diagnostics.nRejectedClamped
          + ' arrière=' + land.diagnostics.nRejectedBackward
          + ' non-finis dans la pupille=' + land.diagnostics.nRejectedNonFinite);
console.log('  centre du faisceau (monde, vertex) = ('
          + f(land.beamCenterWorld_mm.x, 5) + ', ' + f(land.beamCenterWorld_mm.y, 5) + ') mm');
console.log('  emprise des atterrissages : ΔX = ' + f(lxmax - lxmin, 4)
          + ' mm   ΔY = ' + f(lymax - lymin, 4) + ' mm   (pupille source ' + C.pupil + ' mm)');
console.log('  OPL vrai au plan IOL (W=−OPL, µm) : ' + fmtStats(sOPL));

// ============================================================================
//  S4 — posed implant OPD (production sampleImplant, authoritative pose)
// ============================================================================
function samplePosed(pose) {
  return sampleImplant(IOLDATA, grid.X, grid.Y, N, +1, 1, pose);
}
const implantOPD = samplePosed(POSE);
const implantOPD_nopose = samplePosed(null);
let nDiffPose = 0, maxDiffPose = 0;
for (let i = 0; i < N; i++) {
  if (!grid.mask[i]) continue;
  const a = implantOPD[i], b = implantOPD_nopose[i];
  if (Number.isFinite(a) && Number.isFinite(b)) {
    const d = Math.abs(a - b); if (d > 1e-12) nDiffPose++; if (d > maxDiffPose) maxDiffPose = d;
  }
}
const s4 = stats(implantOPD, grid.mask);
const S4 = emit('S4', 'sampleImplant (posed)', {
  signature: 'sampleImplant(data, X, Y, N, sign=+1, scale=1, pose)',
  pose: POSE, stats_um: s4,
  poseEffect: { nSamplesChangedVsNoPose: nDiffPose, maxAbsDelta_um: maxDiffPose },
  contract: 'La pose (tilt / décentrement / rotation) est appliquée ICI, en amont. '
          + 'Le modèle figé consomme implantOPD tel quel et ne la ré-applique jamais.'
});
console.log('\n[S4] OPD de l\'implant posé — sampleImplant()  [src/core/optics.js]');
console.log('  OPD implant (µm) : ' + fmtStats(s4));
console.log('  effet de la pose : ' + nDiffPose + ' échantillons modifiés, |Δ|max = '
          + f(maxDiffPose, 4) + ' µm  → la pose est bien active en amont');

// ============================================================================
//  S5 — transport (called directly to expose its internals)
// ============================================================================
global.__AIOLSCI_R251_CAPTURES = [];
const tr = TRANSPORT.propagateCorneaOPD_raybundle(
  corneaOPD, { X: grid.X, Y: grid.Y, mask: grid.mask }, C.ELP,
  { nAq: NAQ, keepInputGrid: true, landing: land,
    requireTrueRayBundle: true, requireClinicalWConvention: true });
if (!tr.ok) { console.error('transport failed: ' + tr.reason); process.exit(4); }
const cap = (global.__AIOLSCI_R251_CAPTURES || []).slice(-1)[0] || null;
const sTr = stats(tr.opd, tr.mask);
let nTrMask = 0; for (let i = 0; i < N; i++) if (tr.mask[i]) nTrMask++;
const S5 = emit('S5', 'propagateCorneaOPD_raybundle', {
  modelVersion: tr.modelVersion,
  usedRayBundle: tr.usedRayBundle, usedTrueOPL: tr.usedTrueOPL,
  usedModificationTransport: tr.usedModificationTransport,
  inputBaseCorrelation: tr.inputBaseCorrelation,
  R_corneal_mm: tr.R_corneal_mm, R_iol_mm: tr.R_iol_mm, shrinkage_pct: tr.shrinkage_pct,
  beamHalfX_mm: tr.beamHalfX_mm, beamHalfY_mm: tr.beamHalfY_mm,
  beamEllipticity: tr.beamHalfY_mm ? tr.beamHalfX_mm / tr.beamHalfY_mm : null,
  beamCenter_mm: tr.beamCenter_mm, beamCenterWorld_mm: tr.beamCenterWorld_mm,
  coordinateFrame: tr.coordinateFrame, targetWorldFrame: tr.targetWorldFrame,
  nInTransportMask: nTrMask,
  transportedOPD_stats_um: sTr,
  carrier: cap ? cap.data.carrierCoeffs : null,
  carrierMix: cap ? cap.data.carrierMix : null,
  maskDiagnostics: cap ? cap.data.mask : null,
  phaseStep_full: cap ? cap.data.phaseStep_full : null,
  phaseStep_residual: cap ? cap.data.phaseStep_residual : null,
  phaseStep_carrier: cap ? cap.data.phaseStep_carrier : null
});
console.log('\n[S5] transport au plan IOL — propagateCorneaOPD_raybundle()');
console.log('  version         : ' + tr.modelVersion);
console.log('  vrai ray bundle : ' + tr.usedRayBundle + '   vrai OPL cible : ' + tr.usedTrueOPL
          + '   transport des modifications : ' + tr.usedModificationTransport);
console.log('  corrélation de signe entrée/base = ' + f(tr.inputBaseCorrelation, 6) + '  (garde W=−OPL)');
console.log('  R cornéen = ' + f(tr.R_corneal_mm, 4) + ' mm → R au plan IOL = ' + f(tr.R_iol_mm, 4)
          + ' mm   (compression ' + f(tr.shrinkage_pct, 2) + ' %)');
console.log('  demi-largeurs du faisceau : X = ' + f(tr.beamHalfX_mm, 4) + ' mm, Y = '
          + f(tr.beamHalfY_mm, 4) + ' mm   → ellipticité = '
          + f(tr.beamHalfX_mm / tr.beamHalfY_mm, 4));
if (cap) {
  const cc = cap.data.carrierCoeffs, cm = cap.data.carrierMix;
  console.log('  porteuse quadratique (µm/mm²) :');
  console.log('    défocus source (gardé)      Ssrc  = ' + f(cc.srcDefocus, 6));
  console.log('    défocus cible (NON utilisé) Stgt  = ' + f(cc.tgtDefocus, 6));
  console.log('    astig source                Asrc  = ' + f(cc.astigSrc, 6));
  console.log('    astig cible (utilisé)       Atgt  = ' + f(cc.astigTgt, 6));
  console.log('    rapport d\'amplification     Atgt/Asrc = ' + f(cc.amplRatio, 5));
  console.log('    mélange reconstruit : cxx=' + f(cm.cxxMix, 5) + '  cyy=' + f(cm.cyyMix, 5)
            + '  cxy=' + f(cm.cxyMix, 5));
  if (cap.data.phaseStep_full)
    console.log('  pas de phase (λ=0.555) champ complet : p50=' + f(cap.data.phaseStep_full.p50, 4)
              + '  p99=' + f(cap.data.phaseStep_full.p99, 4)
              + '  max=' + f(cap.data.phaseStep_full.max, 4) + ' onde/pixel');
  if (cap.data.phaseStep_residual)
    console.log('  pas de phase résidu HOA seul          : p50=' + f(cap.data.phaseStep_residual.p50, 4)
              + '  p99=' + f(cap.data.phaseStep_residual.p99, 4));
  if (cap.data.mask)
    console.log('  masque transporté : composantes=' + cap.data.mask.components
              + '  trous intérieurs=' + cap.data.mask.interiorHoleCells);
}
console.log('  OPD transportée (µm) : ' + fmtStats(sTr));

// ============================================================================
//  S6 — frozen composition + single focus
// ============================================================================
const field = V1.composeCombinedField({
  corneaOPD, grid, ELP_mm: C.ELP, ELPSource: 'r280_trace_explicit',
  landing: land, implantOPD, implantOPDFrame: 'source_world_grid',
  sourcePupilDiameter_mm: C.pupil,
  eyeSide: 'OD', poseId: 'pose:' + JSON.stringify(POSE), runId: 'R280_TRACE',
  nAq: NAQ
});
if (!field.ok) { console.error('compose failed: ' + field.reason); process.exit(5); }
const sW = stats(field.W_um, field.mask);
const S6 = emit('S6', 'composeCombinedField', {
  modelVersion: field.modelVersion, contractVersion: field.contractVersion,
  focusPolicy: field.focusPolicy, shadowOnly: field.shadowOnly,
  composition: field.composition,
  naturalFocus: field.naturalFocus,
  pose: field.pose, qPolicy: field.qPolicy,
  beamCenterWorld_mm: field.beamCenterWorld_mm,
  sourcePupilDiameter_mm: field.sourcePupilDiameter_mm,
  planeDepth_mm: field.planeDepth_mm, axisFrame: field.axisFrame,
  eyeSideAtRun: field.eyeSideAtRun, poseId: field.poseId, runId: field.runId,
  residualW_stats_um: sW
});
console.log('\n[S6] composition + focus unique — composeCombinedField()');
console.log('  support combiné : ' + field.composition.nSupport + ' nœuds  ·  topologie : '
          + field.composition.topology.components + ' composante(s), '
          + field.composition.topology.holes + ' trou(s)  [fail-closed si ≠ 1/0]');
console.log('  implant présent = ' + field.composition.hasImplant
          + '  · rééchantillonné vers le monde cible = ' + field.composition.implantResampledToTargetWorld);
console.log('  ajustement piston/tilt/défocus (une seule fois, sur le champ COMBINÉ) :');
console.log('    source de l\'ajustement = ' + field.naturalFocus.fitSource);
console.log('    piston = ' + f(field.naturalFocus.piston_um, 5) + ' µm   tiltX = '
          + f(field.naturalFocus.tiltX, 6) + '   tiltY = ' + f(field.naturalFocus.tiltY, 6));
console.log('    vergence de défocus naturelle = ' + f(field.naturalFocus.defocusVergence_D, 5)
          + ' D   (jamais recentrée : c\'est la physique)');
console.log('  politique Q : magnification cylindre = ' + field.qPolicy.cylinderMagnification
          + ', magnification faisceau = ' + field.qPolicy.beamMagnification
          + ', conversion plan K = ' + field.qPolicy.kPlaneConversion);
console.log('  pose : préservée = ' + field.pose.preserved + ', ELP = ' + field.pose.ELP_mm
          + ' mm (source : ' + field.pose.ELPSource + ')');
console.log('  W résiduel (µm) : ' + fmtStats(sW));
// Phase step on the FIELD ACTUALLY HANDED TO THE FFT — this, not the carrier,
// is what governs the sampling validity of the PSF.
const psFinal = DIAG.phaseStepDiagnostics(field.W_um, field.mask, GRIDN, LAMBDA);
S6.finalFieldPhaseStep_wavesPerPixel = psFinal;
console.log('  pas de phase du champ FINAL (λ=' + LAMBDA + ' µm, onde/pixel) : p50='
          + f(psFinal.p50, 5) + '  p99=' + f(psFinal.p99, 5) + '  max=' + f(psFinal.max, 5)
          + '   [critère de Nyquist : < 0,5]');

// ============================================================================
//  S7 — cylinder / axis read-out (audit metric, Zernike Z2±2)
// ============================================================================
function fitCylAxis(W, mask, X, Y, Rr) {
  const M = Array.from({ length: 6 }, () => new Float64Array(7));
  let nu = 0;
  for (let i = 0; i < W.length; i++) {
    if (!mask[i] || !Number.isFinite(W[i])) continue;
    const x = X[i], y = Y[i];
    const g = [1, x, y, x * x + y * y,
               SQRT6 * (x * x - y * y) / (Rr * Rr), SQRT6 * (2 * x * y) / (Rr * Rr)];
    for (let r = 0; r < 6; r++) { for (let c = 0; c < 6; c++) M[r][c] += g[r] * g[c]; M[r][6] += g[r] * W[i]; }
    nu++;
  }
  if (nu < 24) return { cyl: NaN, axis: NaN, n: nu };
  for (let c = 0; c < 6; c++) {
    let p = c;
    for (let r = c + 1; r < 6; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    const t = M[c]; M[c] = M[p]; M[p] = t;
    for (let r = c + 1; r < 6; r++) { const fr = M[r][c] / M[c][c]; for (let k = c; k < 7; k++) M[r][k] -= fr * M[c][k]; }
  }
  const s = new Float64Array(6);
  for (let r = 5; r >= 0; r--) { let v = M[r][6]; for (let k = r + 1; k < 6; k++) v -= M[r][k] * s[k]; s[r] = v / M[r][r]; }
  return { cyl: 4 * SQRT6 * Math.hypot(s[4], s[5]) / (Rr * Rr),
           axis: ((0.5 * Math.atan2(s[5], s[4]) * 180 / Math.PI) % 180 + 180) % 180,
           c22: s[4], c2m2: s[5], n: nu };
}
// R_ref = beam half-width at the IOL plane (the field's own support radius)
let Rref = 0;
for (let i = 0; i < N; i++) if (field.mask[i]) {
  const r = Math.hypot(field.X[i], field.Y[i]); if (r > Rref) Rref = r;
}
const cylCombined = fitCylAxis(field.W_um, field.mask, field.X, field.Y, Rref);
// cornea alone at the IOL plane (no implant), same transport, for reference
const fieldCorneaOnly = V1.composeCombinedField({
  corneaOPD, grid, ELP_mm: C.ELP, ELPSource: 'r280_trace_explicit',
  landing: land, sourcePupilDiameter_mm: C.pupil, nAq: NAQ
});
const cylCornea = fieldCorneaOnly.ok
  ? fitCylAxis(fieldCorneaOnly.W_um, fieldCorneaOnly.mask, fieldCorneaOnly.X, fieldCorneaOnly.Y, Rref)
  : { cyl: NaN, axis: NaN };
// cornea alone at the CORNEAL plane (no transport), same metric
const cylSource = fitCylAxis(corneaOPD, grid.mask, grid.X, grid.Y, C.pupil / 2);
const S7 = emit('S7', 'cylinder/axis read-out (Z2±2)', {
  metric: 'cyl_D = 4·√6·|c22,c2-2| / R²   (R = rayon de support du champ)',
  R_reference_mm: Rref,
  corneal_plane: { cyl_D: cylSource.cyl, axis_deg: cylSource.axis, R_mm: C.pupil / 2 },
  iol_plane_cornea_only: { cyl_D: cylCornea.cyl, axis_deg: cylCornea.axis, R_mm: Rref },
  iol_plane_cornea_plus_posed_iol: { cyl_D: cylCombined.cyl, axis_deg: cylCombined.axis, R_mm: Rref },
  amplification_cornea_only: cylSource.cyl ? cylCornea.cyl / cylSource.cyl : null,
  caveat: 'PLAN IOL. Ces valeurs ne sont PAS comparables telles quelles à un cylindre '
        + 'exprimé au plan cornéen ni à un balayage de vergence en espace objet Zemax '
        + '(facteur de conversion de plan ≈ 1,31–1,35, cf. R277).'
});
console.log('\n[S7] lecture cylindre / axe (métrique d\'audit Z2±2)');
console.log('  R de référence (support du champ) = ' + f(Rref, 4) + ' mm');
console.log('  plan cornéen, cornée seule      : ' + f(cylSource.cyl, 4) + ' D @ ' + f(cylSource.axis, 2) + '°');
console.log('  plan IOL,     cornée seule      : ' + f(cylCornea.cyl, 4) + ' D @ ' + f(cylCornea.axis, 2) + '°');
console.log('  plan IOL,     cornée + IOL posé : ' + f(cylCombined.cyl, 4) + ' D @ ' + f(cylCombined.axis, 2) + '°');
console.log('  amplification cornée seule (plan IOL / plan cornéen) = ' + f(cylCornea.cyl / cylSource.cyl, 4));
console.log('  ⚠ valeurs AU PLAN IOL — non comparables directement à un balayage Zemax en espace objet');

// ============================================================================
//  S8 — vergence closure
// ============================================================================
// W_um has had its own piston/tilt/defocus removed exactly once, so its
// residual defocus is ~0 and the read-back of W+0.5L r² must be L itself.
const residualDefocus0 = V1.fitVergence(field, field.W_um);
const vergTests = [-1, -0.5, -0.25, 0, 0.25, 0.5, 1];
const vergRows = vergTests.map(L => {
  const W = V1.applyVergence(field, L);
  const read = V1.fitVergence(field, W);
  return { applied_D: L, readBack_D: read, closureError_D: read - (residualDefocus0 + L) };
});
const maxClosure = Math.max(...vergRows.map(r => Math.abs(r.closureError_D)));
const S8 = emit('S8', 'vergence closure', {
  formula: 'W_L(x,y) = W(x,y) + 0.5·L·(x² + y²)   avec (x,y) = coordonnées locales du champ (mm), L en D',
  rawFieldDefocusBeforeRemoval_D: field.naturalFocus.defocusVergence_D,
  residualFieldDefocusAfterRemoval_D: residualDefocus0,
  rows: vergRows, maxClosureError_D: maxClosure,
  note: 'Le défocus « naturel » (' + f(field.naturalFocus.defocusVergence_D, 3) + ' D) est la '
      + 'courbure BRUTE du champ combiné au plan IOL, retirée une seule fois. Le champ livré '
      + 'à la FFT a un défocus résiduel nul ; la vergence de balayage est donc lue à l\'identique.'
});
console.log('\n[S8] fermeture de la vergence — applyVergence() / fitVergence()');
console.log('  W_L = W + 0.5·L·(x²+y²)');
console.log('  défocus BRUT du champ combiné avant retrait  = '
          + f(field.naturalFocus.defocusVergence_D, 5) + ' D  (courbure physique au plan IOL)');
console.log('  défocus RÉSIDUEL après le retrait unique     = ' + f(residualDefocus0, 8) + ' D');
console.log('  L appliqué (D)   L relu (D)    erreur de fermeture (D)');
vergRows.forEach(r => console.log('    ' + String(r.applied_D).padStart(7) + '      '
  + f(r.readBack_D, 5).padStart(9) + '      ' + f(r.closureError_D, 10)));
console.log('  |erreur de fermeture| max = ' + f(maxClosure, 10) + ' D');

// ============================================================================
//  S9 — PSF / MTF through the PROTECTED production kernels
// ============================================================================
V1.assertFFTContract(GRIDN, PAD, [field.W_um, field.mask]);
const prep = V1.preparePSFInput(field, GRIDN, PAD);
const m = GRIDN * PAD;
const psf = psfFromWavefront(prep.W, prep.mask, GRIDN, LAMBDA, PAD, null, null);
let peak = 0, sum = 0, nanPsf = 0;
for (let i = 0; i < psf.length; i++) {
  const v = psf[i];
  if (!Number.isFinite(v)) { nanPsf++; continue; }
  if (v > peak) peak = v; sum += v;
}
const mtf = mtfFromPsf(psf, m, null);
// IMPORTANT — mtfFromPsf() returns an FFTSHIFTED array (DC at [m/2, m/2]) and
// is ALREADY normalised to max = 1. It must be sampled with the production
// helper sampleMTFaxesXY(), which uses that centred convention. Indexing it
// from a corner origin returns the noise floor (this is exactly the defect
// found in tools/r257_psf_mtf_gate.js — see AUDIT_V1_PIPELINE.md §11).
const FANG_MM = 16.8;                       // angular/reduced focal length
const dxRetMm = (LAMBDA * 1e-3) * FANG_MM / (m * pitch);
const FREQS = [10, 20, 30, 50, 100];
const mtfXY = sampleMTFaxesXY(mtf, m, dxRetMm, FREQS);
// diffraction-limited reference at the SAME support, for context
const Wzero = new Float64Array(N);
for (let i = 0; i < N; i++) Wzero[i] = field.mask[i] ? 0 : NaN;
const psfDL = psfFromWavefront(Wzero, field.mask, GRIDN, LAMBDA, PAD, null, null);
let peakDL = 0; for (let i = 0; i < psfDL.length; i++) if (psfDL[i] > peakDL) peakDL = psfDL[i];
const mtfDLxy = sampleMTFaxesXY(mtfFromPsf(psfDL, m, null), m, dxRetMm, FREQS);
const S9 = emit('S9', 'PSF / MTF (protected kernels)', {
  kernels: ['src/core/fft.js', 'src/core/psfMtf.js'],
  fftGuard: { gridN: GRIDN, padFactor: PAD, gridN_times_pad: m, bothPowersOfTwo: true },
  mtfConvention: 'mtfFromPsf() renvoie un tableau FFTSHIFTÉ (DC au centre) déjà normalisé à 1 ; '
               + 'échantillonné par sampleMTFaxesXY() (convention centrée de production).',
  retinalScale: { fAngular_mm: FANG_MM, dxRet_mm: dxRetMm, pupilPitch_mm: pitch,
    caveat: 'fAngular = 16,8 mm est une constante NON figée en v1 (lot 3 du R279 : '
          + 'échelle rétinienne biométrique). Elle fixe l\'axe en cyc/mm et donc '
          + 'la comparabilité absolue à Zemax.' },
  psf: { m, peak, sum, nanCells: nanPsf, peakDL, strehl: peakDL > 0 ? peak / peakDL : NaN },
  mtf_cycles_per_mm: FREQS.reduce((o, fr) => (o[fr] = mtfXY[fr], o), {}),
  mtf_diffraction_limited: FREQS.reduce((o, fr) => (o[fr] = mtfDLxy[fr], o), {}),
  mtf_axes_detail: mtfXY._axesXY
});
console.log('\n[S9] PSF / MTF — noyaux de production INCHANGÉS (fft.js, psfMtf.js)');
console.log('  garde FFT : gridN=' + GRIDN + ' et gridN×pad=' + m + ' → puissances de 2 ✔');
console.log('  échelle rétinienne : fAngular = ' + FANG_MM + ' mm → dxRet = '
          + dxRetMm.toExponential(4) + ' mm/pixel   (constante NON figée — lot 3 du R279)');
console.log('  PSF ' + m + '×' + m + ' : pic = ' + peak.toExponential(4) + ', somme = ' + sum.toExponential(4)
          + ', cellules non finies = ' + nanPsf);
console.log('  Strehl (pic / pic limité par la diffraction, même support) = '
          + f(peakDL > 0 ? peak / peakDL : NaN, 5));
console.log('  MTF (moyenne des coupes X et Y, convention centrée de production) :');
console.log('    f (cyc/mm)      MTF        MTF limite de diffraction');
FREQS.forEach(fr => console.log('    ' + String(fr).padStart(7) + '      '
  + f(mtfXY[fr], 5).padStart(8) + '        ' + f(mtfDLxy[fr], 5)));

// ============================================================================
//  S10 — pupil-geometry snapshot
// ============================================================================
const fp = PG.footprintFromLandings(field.landingXt, field.landingYt, field.landingValid,
  { axisFrame: field.axisFrame });
const snapshot = {
  contract: 'R275_result_pupil_geometry_v1',
  sourcePupilDiameter_mm: field.sourcePupilDiameter_mm,
  physicalELP_mm: field.planeDepth_mm,
  opticalModelVersion: field.modelVersion,
  eyeSideAtRun: field.eyeSideAtRun, poseId: field.poseId, runId: field.runId,
  iolPlaneBeam: fp
};
// paraxial cross-check
const K1 = 1000 * (1.3375 - 1) / C.rx, K2 = 1000 * (1.3375 - 1) / C.ry;
const para = PG.footprintParaxial(C.pupil, C.ELP, K1, K2, 0, NAQ);
const S10 = emit('S10', 'pupil geometry snapshot', {
  snapshot,
  paraxialCrossCheck: { K1_D: K1, K2_D: K2, paraxial: para,
    relativeDelta_Deq: para && para.ok ? (fp.diameterEq_mm - para.diameterEq_mm) / para.diameterEq_mm : null }
});
console.log('\n[S10] empreinte du faisceau au plan IOL — footprintFromLandings()');
console.log('  méthode : ' + fp.method);
console.log('  définition du diamètre : ' + fp.diameterDefinition);
console.log('  D équivalent = ' + f(fp.diameterEq_mm, 4) + ' mm   (majeur ' + f(fp.major_mm, 4)
          + ' / mineur ' + f(fp.minor_mm, 4) + ', ellipticité ' + f(fp.ellipticityRatio, 4) + ')');
console.log('  axe (repère brut de la grille) = ' + (fp.axis_deg == null ? 'masqué (quasi-circulaire)' : f(fp.axis_deg, 2) + '°'));
console.log('  centre monde = (' + f(fp.centerWorld_mm.x, 5) + ', ' + f(fp.centerWorld_mm.y, 5) + ') mm  ·  '
          + fp.nRays + ' rayons');
if (para && para.ok)
  console.log('  contrôle paraxial : D_eq = ' + f(para.diameterEq_mm, 4) + ' mm  → écart relatif = '
            + f(100 * (fp.diameterEq_mm - para.diameterEq_mm) / para.diameterEq_mm, 2) + ' %');
console.log('  identité du run : eyeSideAtRun=' + snapshot.eyeSideAtRun
          + '  runId=' + snapshot.runId);

// ============================================================================
console.log('\n' + '='.repeat(78));
console.log('  TRACE COMPLÈTE — ' + T.length + ' étapes enregistrées');
console.log('='.repeat(78));
if (JSONOUT) {
  fs.writeFileSync(JSONOUT, JSON.stringify({
    generatedAt: new Date().toISOString(),
    model: V1.MODEL_VERSION, contract: V1.CONTRACT_VERSION, focusPolicy: V1.FOCUS_POLICY,
    case: CASEID, trace: T
  }, null, 2));
  console.log('JSON écrit : ' + JSONOUT);
}
process.exit(0);
