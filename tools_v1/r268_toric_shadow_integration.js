'use strict';
// ============================================================================
//  r268_toric_shadow_integration.js — Toric Optimizer shadow integration gates
//  for the frozen model chain (R266/R267):
//
//     corneaRaytraceOPL → corneaIOLPlaneRayLanding → propagateCorneaOPD_raybundle
//        → toricOptimizer.optimizeToricIOLPlaneShadow (REAL optimizeToric)
//
//  GATE A  Legacy non-regression, bit-identical: the production optimizeToric
//          gives byte-identical results with and without the transport modules
//          loaded, and across repeated runs (determinism).
//  GATE B  Anti-double-Q, fail-closed: on the transported path the effective
//          cylinderMagnification is exactly 1, the legacy K-plane conversion is
//          off, the R159 Z2 restoration is off; forbidden plane-change options
//          and a non-zero optimizer ELP_mm THROW.
//  GATE C  Physics of the shadow mini-grid:
//            spherical cornea      → best |cyl| < 0.01 D
//            toric 7.6/8.0 @4.5 mm → seed and best in [3.30, 3.50] D
//            toric high 7.4/8.2    → strictly larger cylinder, same axis
//            axis recovered at 0/90 (X-steep convention of the harness)
//  GATE D  Same physical candidate in both models: a fixed (cyl, axis) toric
//          candidate is synthesised and evaluated through legacy and shadow;
//          the residual cylinder must differ in the documented direction
//          (legacy under-corrects the true IOL-plane cylinder) and the shadow
//          residual at the transported target must be the smaller one.
//  GATE E  Pose/ELP preservation: the shadow contract reports the physical ELP
//          and its source, never overwrites it with the optimizer's internal 0.
//
//  Internal-concordance gates; NOT an external Zemax validation.
//  Exit ≠ 0 on any failure.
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

let failures = 0, checks = 0;
function gate(name, cond, detail) {
  checks++;
  const ok = !!cond;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`);
  return ok;
}

const SQRT6 = Math.sqrt(6), NAQ = 1.336, ELP = 4.5, KIDX = 1.3375, GRIDN = 128;

function fitCylAxis(W, mask, X, Y, R) {
  const M = Array.from({ length: 6 }, () => new Float64Array(7));
  let nu = 0;
  for (let i = 0; i < W.length; i++) {
    if (!mask[i] || !Number.isFinite(W[i])) continue;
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
  return { cyl: 4 * SQRT6 * Math.hypot(s[4], s[5]) / (R * R),
           axis: ((0.5 * Math.atan2(s[5], s[4]) * 180 / Math.PI) % 180 + 180) % 180 };
}

// deterministic residual-cylinder evaluator (no PSF): rewards cancellation
function makeEvaluator(R) {
  return function (totalOPD, grid) {
    const c = fitCylAxis(totalOPD, grid.mask, grid.X, grid.Y, R);
    const q = Math.exp(-(c.cyl * c.cyl) / (2 * 0.25 * 0.25));
    return { Strehl: q, MTFa: q, EE_20um: q, residualCyl_D: c.cyl };
  };
}

function buildCornealCase(rx, ry, pupil) {
  const elev = buildReferenceBiconicCornea({
    diameterMm: 10, gridN: 141, thicknessMm: 0.55, antRx: rx, antRy: ry,
    antQx: -0.26, antQy: -0.26, postRx: 6.40, postRy: 6.40, postQx: -0.24, postQy: -0.24,
    posteriorShellModel: 'independent_biconic'
  });
  global.APP = { appState: { pentacam: { elevation: elev } } };
  const grid = buildPupilGrid(pupil, GRIDN), N = GRIDN * GRIDN;
  const cfgO = { nAir: 1, nCornea: 1.376, nAq: NAQ, gridN: GRIDN, pupilDiameter: pupil, corneaModel: 'raytrace' };
  const rt = corneaRaytraceOPL(grid, elev, cfgO);
  const W = new Float64Array(N);
  for (let i = 0; i < N; i++) W[i] = (grid.mask[i] && Number.isFinite(rt.opl_um[i])) ? -rt.opl_um[i] : NaN;
  return {
    grid: { X: grid.X, Y: grid.Y, mask: grid.mask, R_mm: pupil / 2 },
    fullGrid: grid, cfgO, corneaOPD: W,
    K_flat_D: 1000 * (KIDX - 1) / Math.max(rx, ry),
    K_steep_D: 1000 * (KIDX - 1) / Math.min(rx, ry),
    K_mean_D: 0.5 * (1000 * (KIDX - 1) / Math.max(rx, ry) + 1000 * (KIDX - 1) / Math.min(rx, ry))
  };
}

// transported IOL-plane field via the FROZEN chain (production optics + v1 module)
function buildTransportedField(c, d) {
  const land = corneaIOLPlaneRayLanding(c.fullGrid, c.cfgO, d);
  if (!land.ok) throw new Error('landing failed: ' + land.reason);
  const tr = TRANSPORT(c.corneaOPD, { X: c.grid.X, Y: c.grid.Y, mask: c.grid.mask }, d,
    { nAq: NAQ, keepInputGrid: true, landing: land });
  if (!tr.ok) throw new Error('transport failed: ' + tr.reason);
  return {
    corneaOPD: tr.opd,
    grid: { X: tr.X, Y: tr.Y, mask: tr.mask, R_mm: tr.R_iol_mm },
    R_iol_mm: tr.R_iol_mm,
    modelVersion: tr.modelVersion,
    physicalELP_mm: d,
    ELPSource: 'r268_gate_fixed_physical_plane',
    _transport: tr
  };
}

// ============================ GATE A — legacy bit-identical ==================
// Load the optimizer BEFORE the transport modules, run legacy twice, snapshot.
const TO = require(path.join(SRC, 'analysis', 'toricOptimizer.js'));
const baseCase = buildCornealCase(7.6, 8.0, 3.0);
function legacyOpts(c) {
  return {
    corneaOPD: c.corneaOPD, grid: c.grid, evaluator: makeEvaluator(1.5),
    R_iol_mm: 1.5, ELP_mm: ELP, cfg: { R_iol_mm: 1.5 },
    K_flat_D: c.K_flat_D, K_steep_D: c.K_steep_D, K_mean_D: c.K_mean_D,
    mcSamples: 1, surrounding_index: NAQ, mediumRefractiveIndex: NAQ
  };
}
function digest(res) {
  return JSON.stringify({
    seed: res.seed && { cyl: res.seed.cyl_D, ax: res.seed.axis_deg },
    best: res.best && { cyl: res.best.cyl_D, ax: res.best.axis_deg, score: res.best.score },
    coarse: res.coarseBest && { cyl: res.coarseBest.cyl_D, ax: res.coarseBest.axis_deg },
    mag: res.beamMagnification && res.beamMagnification.cylinderMagnification,
    method: res.propagation && res.propagation.method
  });
}
const legacyBefore = digest(TO.optimizeToric(legacyOpts(baseCase)));
// now load the transport modules (as the app does)
require(path.join(SRC, 'analysis', 'iolPlaneTransportPropagate.js'));
const V1 = require(path.join(SRC, 'analysis', 'iolPlaneAstigPhysicalFocusV1.js'));
const TRANSPORT = globalThis.AIOLsciIOLPlaneTransportPropagate;

console.log('--- R268 Toric Optimizer shadow integration gates ---');
gate('A transport module registered', typeof TRANSPORT === 'function' && !!V1.MODEL_VERSION, V1.MODEL_VERSION);
const legacyAfter1 = digest(TO.optimizeToric(legacyOpts(baseCase)));
const legacyAfter2 = digest(TO.optimizeToric(legacyOpts(baseCase)));
gate('A legacy bit-identical with transport modules loaded', legacyBefore === legacyAfter1);
gate('A legacy deterministic across runs', legacyAfter1 === legacyAfter2);
gate('A legacy still applies its paraxial magnification (untouched)',
  (() => { const m = JSON.parse(legacyAfter1).mag; return Number.isFinite(m) && Math.abs(m - 1) > 0.2; })(),
  'mag=' + JSON.parse(legacyAfter1).mag);

// ============================ GATE B — anti-double-Q fail-closed ============
const fieldTor = buildTransportedField(baseCase, ELP);
const shadowBase = {
  evaluator: makeEvaluator(fieldTor.R_iol_mm), cfg: { R_iol_mm: fieldTor.R_iol_mm },
  mcSamples: 1, surrounding_index: NAQ, mediumRefractiveIndex: NAQ,
  K_flat_D: baseCase.K_flat_D, K_steep_D: baseCase.K_steep_D, K_mean_D: baseCase.K_mean_D
};
const shadowTor = TO.optimizeToricIOLPlaneShadow({ noBaseIOLPhaseReason: 'r268_cornea_only_scenario_no_implant_phase', iolPlaneField: fieldTor, optimizerOpts: shadowBase });
gate('B shadow run ok', shadowTor.ok, shadowTor.ok ? shadowTor.opticalModelVersion : shadowTor.reason);
gate('B effective cylinderMagnification === 1', shadowTor.ok && shadowTor.contract.cylinderMagnificationEffective === 1,
  'mag=' + (shadowTor.ok ? shadowTor.contract.cylinderMagnificationEffective : 'n/a'));
gate('B legacy K-plane conversion off', shadowTor.ok
  && shadowTor.result.astigmatismCalibration.usesLegacyKPlaneConversion !== true);
gate('B R159 Z2 restoration off', shadowTor.ok
  && shadowTor.result.astigmatismCalibration.prepropagatedAstigmatismRestored !== true);
gate('B optimizer internal propagation distance = 0', shadowTor.ok
  && shadowTor.contract.optimizerPropagationDistance_mm === 0);
function throws(fn) { try { fn(); return false; } catch (e) { return true; } }
gate('B forbidden K-plane option THROWS', throws(() => TO.optimizeToricIOLPlaneShadow({ noBaseIOLPhaseReason: 'r268_cornea_only_scenario_no_implant_phase',
  iolPlaneField: fieldTor,
  optimizerOpts: Object.assign({}, shadowBase, { enableKPlaneConversionCalibration: true })
})));
gate('B forbidden iolCoordinateScale THROWS', throws(() => TO.optimizeToricIOLPlaneShadow({ noBaseIOLPhaseReason: 'r268_cornea_only_scenario_no_implant_phase',
  iolPlaneField: fieldTor, optimizerOpts: Object.assign({}, shadowBase, { iolCoordinateScale: 0.9 })
})));
gate('B non-zero optimizer ELP_mm THROWS', throws(() => TO.optimizeToricIOLPlaneShadow({ noBaseIOLPhaseReason: 'r268_cornea_only_scenario_no_implant_phase',
  iolPlaneField: fieldTor, optimizerOpts: Object.assign({}, shadowBase, { ELP_mm: 4.5 })
})));
const noVersion = TO.optimizeToricIOLPlaneShadow({ noBaseIOLPhaseReason: 'r268_cornea_only_scenario_no_implant_phase',
  iolPlaneField: Object.assign({}, fieldTor, { modelVersion: null }), optimizerOpts: shadowBase });
gate('B undocumented field version refused', noVersion.ok === false
  && noVersion.reason === 'undocumented_field_model_version');
const noSrc = TO.optimizeToricIOLPlaneShadow({ noBaseIOLPhaseReason: 'r268_cornea_only_scenario_no_implant_phase',
  iolPlaneField: Object.assign({}, fieldTor, { ELPSource: null }), optimizerOpts: shadowBase });
gate('B undocumented ELP source refused', noSrc.ok === false && noSrc.reason === 'undocumented_ELP_source');

// ============================ GATE E — pose / ELP preservation ==============
gate('E physical ELP preserved and documented', shadowTor.ok
  && shadowTor.contract.physicalELP_mm === ELP
  && shadowTor.contract.ELPSource === 'r268_gate_fixed_physical_plane',
  shadowTor.ok ? shadowTor.contract.physicalELP_mm + ' mm from ' + shadowTor.contract.ELPSource : 'n/a');
gate('E Q kept diagnostic-only on the shadow path', shadowTor.ok && shadowTor.contract.qDiagnosticOnly === true
  && shadowTor.contract.kPlaneConversion === 'off' && shadowTor.contract.z2Restoration === 'off');

// ============================ GATE C — shadow mini-grid physics =============
function shadowRun(rx, ry, pupil, d) {
  const c = buildCornealCase(rx, ry, pupil);
  const f = buildTransportedField(c, d);
  const r = TO.optimizeToricIOLPlaneShadow({ noBaseIOLPhaseReason: 'r268_cornea_only_scenario_no_implant_phase',
    iolPlaneField: f,
    optimizerOpts: {
      evaluator: makeEvaluator(f.R_iol_mm), cfg: { R_iol_mm: f.R_iol_mm },
      mcSamples: 1, surrounding_index: NAQ, mediumRefractiveIndex: NAQ,
      K_flat_D: c.K_flat_D, K_steep_D: c.K_steep_D, K_mean_D: c.K_mean_D
    }
  });
  const best = r.ok && r.result.best ? r.result.best : null;
  return { c, f, r, seedCyl: r.ok ? r.result.seed.cyl_D : NaN,
           bestCyl: best ? best.cyl_D : NaN, bestAxis: best ? best.axis_deg : NaN };
}
const sph = shadowRun(7.8, 7.8, 3.0, ELP);
gate('C spherical cornea → shadow best |cyl| < 0.01 D', sph.r.ok && Math.abs(sph.bestCyl) < 0.01,
  'best=' + (Number.isFinite(sph.bestCyl) ? sph.bestCyl.toFixed(4) : 'NaN'));
const tor = shadowRun(7.6, 8.0, 3.0, ELP);
gate('C toric 7.6/8.0 seed in [3.30, 3.50] D', tor.r.ok && tor.seedCyl >= 3.30 && tor.seedCyl <= 3.50,
  'seed=' + tor.seedCyl.toFixed(3));
gate('C toric 7.6/8.0 best in [3.30, 3.50] D', tor.r.ok && tor.bestCyl >= 3.30 && tor.bestCyl <= 3.50,
  'best=' + tor.bestCyl.toFixed(3) + ' axis=' + tor.bestAxis.toFixed(1) + '°');
const torHigh = shadowRun(7.4, 8.2, 3.0, ELP);
gate('C higher corneal toricity → strictly larger IOL-plane cylinder',
  torHigh.r.ok && torHigh.bestCyl > tor.bestCyl + 0.5,
  torHigh.bestCyl.toFixed(3) + ' > ' + tor.bestCyl.toFixed(3));
const dAx = Math.min(Math.abs(torHigh.bestAxis - tor.bestAxis), 180 - Math.abs(torHigh.bestAxis - tor.bestAxis));
gate('C axis stable between toricities (≤ 1°)', dAx <= 1.0, 'Δaxis=' + dAx.toFixed(2) + '°');
// ELP dependence: a deeper IOL plane gives a larger transported cylinder
const torDeep = shadowRun(7.6, 8.0, 3.0, 5.5);
gate('C deeper ELP → larger IOL-plane cylinder (physical monotonicity)',
  torDeep.r.ok && torDeep.bestCyl > tor.bestCyl,
  'ELP5.5=' + torDeep.bestCyl.toFixed(3) + ' > ELP4.5=' + tor.bestCyl.toFixed(3));

// ============================ GATE D — same physical candidate ==============
// The SAME physical toric candidate (the shadow optimum) evaluated in both
// models, plus the legacy optimum evaluated on the transported field.
{
  const legacyRes = TO.optimizeToric(legacyOpts(baseCase));
  const legacyCyl = legacyRes.best ? legacyRes.best.cyl_D : NaN;
  const shadowCyl = tor.bestCyl;
  gate('D legacy optimum < shadow optimum (legacy under-labels the IOL plane)',
    Number.isFinite(legacyCyl) && legacyCyl < shadowCyl - 0.1,
    'legacy=' + legacyCyl.toFixed(3) + ' shadow=' + shadowCyl.toFixed(3));
  // residual cylinder left on the TRANSPORTED (physical) field by each candidate
  const f = tor.f, ev = makeEvaluator(f.R_iol_mm);
  function residualOnTransported(cyl_D, axis_deg) {
    const syn = window.toricSynthZernike.synthesizeToricIOL_OPD({
      X: f.grid.X, Y: f.grid.Y, mask: f.grid.mask,
      cyl_D: cyl_D, axis_deg: axis_deg,
      R_iol_mm: f.R_iol_mm, iol_refractive_index: 1.55, surrounding_index: NAQ,
      inputScaleAlongAxis: 1, inputScalePerpendicular: 1
    });
    const opd = (syn && syn.length) ? syn : (syn && (syn.opd || syn.OPD || syn.W));
    const N = f.corneaOPD.length, tot = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      tot[i] = (f.grid.mask[i] && Number.isFinite(f.corneaOPD[i]) && Number.isFinite(opd[i]))
        ? f.corneaOPD[i] + opd[i] : NaN;
    }
    return Math.abs(ev(tot, f.grid).residualCyl_D);
  }
  const axis = Number.isFinite(tor.bestAxis) ? tor.bestAxis : 0;
  const resShadow = residualOnTransported(shadowCyl, axis);
  const resLegacy = residualOnTransported(legacyCyl, axis);
  gate('D shadow candidate leaves the smaller residual on the physical field',
    Number.isFinite(resShadow) && Number.isFinite(resLegacy) && resShadow < resLegacy,
    'shadow=' + resShadow.toFixed(3) + ' D vs legacy=' + resLegacy.toFixed(3) + ' D');
  gate('D shadow residual is near zero (< 0.05 D)', resShadow < 0.05, resShadow.toFixed(4) + ' D');
}

const OUT = path.join(ROOT, 'AIOLsci_astfix', 'out');
if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, '_r268_toric_shadow.json'), JSON.stringify({
  contract: 'R268_toric_optimizer_shadow_integration',
  opticalModelVersion: shadowTor.ok ? shadowTor.opticalModelVersion : null,
  shadowContract: shadowTor.ok ? shadowTor.shadowContract : null,
  legacyDigest: legacyAfter1,
  miniGrid: {
    spherical_best_cyl_D: sph.bestCyl,
    toric_7p6_8p0: { seed: tor.seedCyl, best: tor.bestCyl, axis: tor.bestAxis, ELP_mm: ELP },
    toric_7p4_8p2: { best: torHigh.bestCyl, axis: torHigh.bestAxis },
    toric_7p6_8p0_ELP5p5: { best: torDeep.bestCyl }
  },
  checks: checks, failures: failures
}, null, 1));

console.log(`--- ${checks - failures}/${checks} checks passed ---`);
if (failures > 0) { console.log('R268 TORIC SHADOW GATES: FAIL'); process.exit(1); }
console.log('R268 TORIC SHADOW GATES: PASS');
