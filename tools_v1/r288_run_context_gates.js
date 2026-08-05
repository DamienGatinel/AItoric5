'use strict';
// ============================================================================
//  r288_run_context_gates.js — P0-1 contract gates.
//
//  A  the FROZEN model is registered in the canonical policy table (before
//     R288 the scaffold refused the very model it was written to protect)
//  B  the frozen field adapts to the R238 IOLPlaneField v2 contract and PASSES
//     the real validator — arrays by reference, world = local + beam centre
//  C  the adapter declares the amplitude model instead of pretending to have one
//  D  a full v1 chain finalises OK with the expected stage cardinality
//  E  a FOREIGN model on any stage THROWS (this is the whole point)
//  F  a missing mandatory stage makes finalisation FAIL
//  G  the runtime cylinder trace is read from the field and passes the
//     anti-double-Q runtime check; a tampered trace is rejected
//  H  index.html actually loads the modules the v1 branch now depends on
//     (the R267 "documented but not wired" defect must not come back)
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
require(path.join(SRC, 'analysis', 'iolPlaneTransportPropagate.js'));
const V1 = require(path.join(SRC, 'analysis', 'iolPlaneAstigPhysicalFocusV1.js'));
const CTX = require(path.join(SRC, 'core', 'iolPlaneTransport.js'));

let failures = 0, checks = 0;
function gate(name, cond, detail) {
  checks++;
  const ok = !!cond;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`);
  return ok;
}
function throws(fn) { try { fn(); return false; } catch (e) { return e.message || true; } }

const CLAREON_SHA = '1008dc9441fa8342c4ad1f7432736126feae7ed7d3c2077b71eb7da02489afb7';
const IOLDATA = (function () {
  const raw = fs.readFileSync(path.join(ROOT, 'AIOLsci_astfix', 'vendor', 'demoData_clareon.js'), 'utf8');
  const mm = raw.match(/DEMO_IMPLANT_R397_ALCON_CLAREON_22_20_0DX2_B64\s*=\s*`([^`]*)`/);
  if (crypto.createHash('sha256').update(mm[1]).digest('hex') !== CLAREON_SHA)
    throw new Error('clareon hash mismatch');
  const R = JSON.parse(zlib.gunzipSync(Buffer.from(mm[1], 'base64')).toString('utf8'));
  const x = Float64Array.from(R.x), y = Float64Array.from(R.y);
  const nx = x.length, ny = y.length, twoD = Array.isArray(R.w[0]);
  const w = new Float64Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const v = twoD ? R.w[j][i] : R.w[j * nx + i];
    w[j * nx + i] = (v == null || !Number.isFinite(+v)) ? NaN : +v;
  }
  for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const k = j * nx + i;
    if (Number.isFinite(w[k])) continue;
    const a = w[k - 1], b = w[k + 1], c = w[k - nx], d = w[k + nx];
    if ([a, b, c, d].every(Number.isFinite)) w[k] = 0.25 * (a + b + c + d);
  }
  return { x, y, w, nx, ny, x0: x[0], y0: y[0],
           invDx: 1 / (x[1] - x[0]), invDy: 1 / (y[1] - y[0]) };
})();

const NAQ = 1.336, GRIDN = 128, ELP = 4.5, PUP = 5.0;
const field = (function () {
  const elev = buildReferenceBiconicCornea({
    diameterMm: 10, gridN: 141, thicknessMm: 0.55,
    antRx: 7.6, antRy: 8.0, antQx: -0.25, antQy: -0.25,
    postRx: 6.40, postRy: 6.40, postQx: -0.24, postQy: -0.24,
    posteriorShellModel: 'independent_biconic'
  });
  global.APP = { appState: { pentacam: { elevation: elev } } };
  const grid = buildPupilGrid(PUP, GRIDN), N = GRIDN * GRIDN;
  const cfgO = { nAir: 1, nCornea: 1.376, nAq: NAQ, gridN: GRIDN,
                 pupilDiameter: PUP, corneaModel: 'raytrace' };
  const rt = corneaRaytraceOPL(grid, elev, cfgO);
  const W = new Float64Array(N);
  for (let i = 0; i < N; i++) W[i] = (grid.mask[i] && Number.isFinite(rt.opl_um[i])) ? -rt.opl_um[i] : NaN;
  const land = corneaIOLPlaneRayLanding(grid, cfgO, ELP);
  if (!land.ok) throw new Error('landing: ' + land.reason);
  const implantOPD = sampleImplant(IOLDATA, grid.X, grid.Y, N, +1, 1,
    { decXmm: 0.2, decYmm: -0.15, rotDeg: 7, tiltXdeg: 3, tiltYdeg: -2 });
  const f = V1.composeCombinedField({
    corneaOPD: W, grid, ELP_mm: ELP, ELPSource: 'r288_gate',
    landing: land, implantOPD, implantOPDFrame: 'source_world_grid',
    sourcePupilDiameter_mm: PUP, eyeSide: 'OD', runId: 'R288_GATE', nAq: NAQ
  });
  if (!f.ok) throw new Error('compose: ' + f.reason);
  return f;
})();

console.log('--- R288 atomic run context, end to end (P0-1) ---');

// ============================ A — the model is registered ===================
{
  gate('A the frozen model is a canonical optical model',
    CTX.OpticalModel.IOL_PLANE_RAYBUNDLE_ASTIG_PHYSICAL_FOCUS_V1
      === 'iol_plane_raybundle_astig_physical_focus_v1');
  const pol = CTX.resolveCylinderPlanePolicy(field.modelVersion);
  gate('A its policy resolves without throwing', !!pol && pol.modelVersion === field.modelVersion);
  gate('A the policy declares transport ON and Q diagnostic-only',
    pol.transportCorneaToIOL === true && pol.useRayTransportField === true
    && pol.qDiagnosticOnly === true && pol.applyQToSeed === false);
  gate('A an unregistered model still throws',
    !!throws(() => CTX.resolveCylinderPlanePolicy('some_other_model_v9')));
}

// ============================ B — the adapter passes the REAL validator =====
let v2 = null;
{
  v2 = V1.toIOLPlaneFieldV2(field);
  gate('B the adapter produces a v2 field', v2.ok === true, v2.ok ? '' : v2.reason);
  const val = CTX.validateIOLPlaneField(v2);
  gate('B it PASSES the production validator', val.ok === true, val.ok ? '' : val.reason);
  gate('B world = local + beam centre, to machine precision',
    val.ok && val.maxWorldOffsetError_mm < 1e-12,
    val.ok ? val.maxWorldOffsetError_mm.toExponential(2) + ' mm' : '');
  gate('B arrays are shared by REFERENCE, not copied',
    v2.corneaOPD_um === field.W_um && v2.mask === field.mask
    && v2.grid.XLocal === field.XLocal && v2.grid.XWorld === field.XWorld);
  gate('B the target plane is the NOMINAL AXIAL plane at the physical ELP',
    v2.targetPlane.normal.z === 1 && v2.targetPlane.normal.x === 0
    && v2.targetPlane.normal.y === 0 && v2.targetPlane.point.z === ELP);
  gate('B the pose contract is architecture B (pose applied upstream)',
    v2.diagnostics.bridge.poseApplicationContract
      === 'architecture_B_nominal_axial_plane_pose_in_sampleImplant');
}

// ============================ C — honest amplitude ==========================
{
  gate('C the adapter DECLARES that v1 has no physical amplitude model',
    v2.diagnostics.amplitudeModel === 'uniform_unity_no_physical_amplitude_in_v1');
  let ok = true, nIn = 0;
  for (let i = 0; i < v2.amplitude.length; i++) {
    if (field.mask[i]) { nIn++; if (v2.amplitude[i] !== 1) ok = false; }
    else if (v2.amplitude[i] !== 0) ok = false;
  }
  gate('C amplitude is exactly 1 inside the mask and 0 outside', ok && nIn > 0, 'nIn=' + nIn);
}

// ============================ D — a full chain finalises ====================
function runChain(stages, modelOverrides) {
  const ctx = CTX.createRunContext(field.modelVersion, v2,
    { workflowProfile: 'fixed_candidate_comparison', runId: 'R288_GATE' });
  const trace = { runtimeCylinderAmplification: V1.runtimeCylinderTrace(field) };
  stages.forEach((s, i) => {
    const mv = (modelOverrides && modelOverrides[s]) || field.modelVersion;
    CTX.recordStage(ctx, s, mv, trace);
  });
  return CTX.finalizeRunContext(ctx);
}
const FULL = ['replay', 'candidateEval', 'qConsistency', 'psf', 'mtf', 'throughFocus'];
{
  const fin = runChain(FULL);
  gate('D the complete v1 chain finalises OK', fin.ok === true, fin.ok ? '' : JSON.stringify(fin));
  gate('D the trace names the frozen model and the workflow profile',
    fin.ok && fin.modelVersion === field.modelVersion
    && fin.workflowProfile === 'fixed_candidate_comparison');
  gate('D the stage counts are recorded exactly once each',
    fin.ok && FULL.every(s => fin.counts[s] === 1), JSON.stringify(fin.counts));
  gate('D the runId is carried', fin.ok && fin.runId === 'R288_GATE');
}

// ============================ E — a foreign model THROWS ====================
{
  for (const s of ['replay', 'psf', 'throughFocus']) {
    const msg = throws(() => runChain(FULL, { [s]: 'legacy_q_cornea_plane_v1' }));
    gate('E stage "' + s + '" declaring a FOREIGN model throws',
      !!msg && /foreign model/.test(String(msg)),
      typeof msg === 'string' ? msg.slice(0, 80) : String(msg));
  }
}

// ============================ F — a missing stage FAILS =====================
{
  const fin = runChain(['replay', 'qConsistency', 'psf', 'mtf', 'throughFocus']); // no candidateEval
  gate('F omitting a mandatory stage makes finalisation FAIL',
    fin.ok === false && fin.reason === 'atomic_trace_cardinality_failed',
    JSON.stringify(fin.stages || fin.reason));
  const fin2 = runChain(['replay', 'replay', 'candidateEval', 'qConsistency', 'psf', 'mtf', 'throughFocus']);
  gate('F running an exactly-once stage TWICE also fails',
    fin2.ok === false && (fin2.stages || []).some(s => s.stage === 'replay'));
}

// ============================ G — the runtime trace is real =================
{
  const tr = V1.runtimeCylinderTrace(field);
  gate('G the trace is READ from the field qPolicy',
    tr.beamTransform.cylinderMagnification === field.qPolicy.cylinderMagnification
    && tr.beamTransform.scaleAlongAxis === field.qPolicy.inputScaleAlongAxis);
  gate('G it declares transport ON and no legacy conversion',
    tr.transportFieldUsed === true && tr.physicalTransportApplied === true
    && tr.legacyKPlaneConversionApplied === false && tr.legacySecondOrderRestored === false);
  const pol = CTX.resolveCylinderPlanePolicy(field.modelVersion);
  gate('G it passes the runtime anti-double-Q check',
    CTX.assertRuntimeCylinderAmplification(pol, tr).ok === true);
  const tampered = JSON.parse(JSON.stringify(tr));
  tampered.beamTransform.cylinderMagnification = 1.35;
  const bad = CTX.assertRuntimeCylinderAmplification(pol, tampered);
  gate('G a tampered magnification is REJECTED',
    bad.ok === false && bad.reason === 'transport_model_non_identity_beam_magnification',
    String(bad.reason));
  const noTrace = throws(() => {
    const ctx = CTX.createRunContext(field.modelVersion, v2,
      { workflowProfile: 'fixed_candidate_comparison' });
    CTX.recordStage(ctx, 'replay', field.modelVersion);          // no runtime trace
  });
  gate('G a stage that requires a runtime trace refuses to run without one',
    !!noTrace && /runtime cylinder trace required/.test(String(noTrace)));
}

// ============================ H — actually wired in the app =================
{
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const needed = [
    'src/core/iolPlaneTransport.js',
    'src/core/poseIdentity.js',
    'src/analysis/iolPlaneAstigPhysicalFocusV1.js',
    'src/analysis/throughFocusVergenceReference.js',
    'src/analysis/iolPlaneTransportPropagate.js'
  ];
  needed.forEach(m => gate('H index.html loads ' + m, html.indexOf(m) >= 0));
  const sim = fs.readFileSync(path.join(SRC, 'core', 'simulation.js'), 'utf8');
  gate('H the v1 branch of simulation.js CONSUMES createRunContext',
    /createRunContext/.test(sim) && /finalizeRunContext/.test(sim));
  gate('H and it publishes the finalized trace on the result',
    /opticalRunContext/.test(sim));
  gate('H a finalisation failure is raised, not logged',
    /atomic run context refused this v1 result/.test(sim));
}

console.log(`--- ${checks - failures}/${checks} checks passed ---`);
console.log(failures ? 'R288 RUN CONTEXT GATES: FAIL' : 'R288 RUN CONTEXT GATES: PASS');
process.exit(failures ? 1 : 0);
