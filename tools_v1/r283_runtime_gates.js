'use strict';
// ============================================================================
//  r283_runtime_gates.js — P0-3: the BLOCKING physical runtime gates.
//
//  What is asserted here:
//    A  a well-sampled configuration passes, and the field carries the measured
//       values and the thresholds that were applied (no silent pass);
//    B  an UNDERSAMPLED configuration is REFUSED fail-closed — this is the case
//       that used to produce an aliased PSF and a wrong MTF without any signal;
//    C  the refusal is ACTIONABLE: the suggested gridN is a power of two, is
//       strictly larger, and re-running at that gridN actually passes;
//    D  the opt-out works, is explicit, and is RECORDED (overridden + reason),
//       and the violations remain visible on the field;
//    E  the coverage gate bites when the threshold is raised above the measured
//       value (proves it is wired, not decorative);
//    F  phaseStepStats is correct on analytic references (flat field, and a
//       pure tilt whose step is known in closed form).
//
//  Thresholds come from tools/r283_probe_runtime_thresholds.js, run over 384
//  configurations: coverage was 100.000 % everywhere (so 99.5 % is a floor, not
//  a fit) and the phase step exceeded half a wave in 53 of them.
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

let failures = 0, checks = 0;
function gate(name, cond, detail) {
  checks++;
  const ok = !!cond;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`);
  return ok;
}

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

const NAQ = 1.336;
function run(rx, ry, pupil, gridN, ELP, runtimeGates) {
  const elev = buildReferenceBiconicCornea({
    diameterMm: 10, gridN: 141, thicknessMm: 0.55,
    antRx: rx, antRy: ry, antQx: -0.25, antQy: -0.25,
    postRx: 6.40, postRy: 6.40, postQx: -0.24, postQy: -0.24,
    posteriorShellModel: 'independent_biconic'
  });
  global.APP = { appState: { pentacam: { elevation: elev } } };
  const grid = buildPupilGrid(pupil, gridN), N = gridN * gridN;
  const cfgO = { nAir: 1, nCornea: 1.376, nAq: NAQ, gridN, pupilDiameter: pupil, corneaModel: 'raytrace' };
  const rt = corneaRaytraceOPL(grid, elev, cfgO);
  const W = new Float64Array(N);
  for (let i = 0; i < N; i++) W[i] = (grid.mask[i] && Number.isFinite(rt.opl_um[i])) ? -rt.opl_um[i] : NaN;
  const land = corneaIOLPlaneRayLanding(grid, cfgO, ELP);
  if (!land.ok) throw new Error('landing failed: ' + land.reason);
  const implantOPD = sampleImplant(IOLDATA, grid.X, grid.Y, N, +1, 1, null);
  const opts = { corneaOPD: W, grid, ELP_mm: ELP, ELPSource: 'r283_gate',
    landing: land, implantOPD, implantOPDFrame: 'source_world_grid',
    sourcePupilDiameter_mm: pupil, nAq: NAQ,
    // R294 — the app default is 'warn'; this gate is mostly about the BLOCKING
    // policy, so it asks for it explicitly. Pass 'module-default' to exercise
    // the module's own default instead.
    runtimeGates: { policy: 'block' } };
  if (runtimeGates === 'module-default') { delete opts.runtimeGates; return V1.composeCombinedField(opts); }
  // A caller that explicitly asks for another policy (or for the opt-out) keeps
  // it; only the absence of any instruction defaults to 'block' here.
  if (runtimeGates) {
    opts.runtimeGates = (runtimeGates.policy != null || runtimeGates.enabled === false)
      ? runtimeGates : Object.assign({ policy: 'block' }, runtimeGates);
  }
  return V1.composeCombinedField(opts);
}
function isPow2(n) { return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0; }

console.log('--- R283 runtime physical gates (' + V1.MODEL_VERSION + ') ---');

// ========================= A — well-sampled case passes =====================
{
  const f = run(7.6, 8.0, 5.0, 128, 4.5);
  gate('A well-sampled case (7.6/8.0, 5.0 mm, gridN 128) is accepted', f.ok,
    f.ok ? '' : f.reason);
  const G = f.ok && f.runtimeGates;
  gate('A the field carries the runtime-gate block', !!G && G.contract === 'R283_runtime_physical_gates_v1');
  gate('A the block records the thresholds that were APPLIED',
    !!G && G.thresholds.minRayCoverage_pct === 99.5 && G.thresholds.maxPhaseStepP99_waves === 0.5,
    G ? JSON.stringify(G.thresholds) : '');
  gate('A the block records the MEASURED values (no silent pass)',
    !!G && Number.isFinite(G.measured.rayCoverage_pct)
        && G.measured.phaseStep && Number.isFinite(G.measured.phaseStep.p99),
    G ? 'coverage=' + G.measured.rayCoverage_pct.toFixed(3) + '% p99='
        + G.measured.phaseStep.p99.toFixed(4) : '');
  gate('A passed = true, overridden = false, no violation',
    !!G && G.passed === true && G.overridden === false && G.violations.length === 0);
  gate('A no non-finite phase inside the mask', !!G && G.measured.nonFinitePhaseInMask === 0);
}

// ========================= B — undersampled case refused ====================
let suggested = null;
{
  const f = run(7.4, 8.2, 5.24, 128, 4.4);
  gate('B undersampled case (7.4/8.2, 5.24 mm, gridN 128) is REFUSED', f.ok === false,
    f.ok ? 'ACCEPTED — the aliasing guard did not fire' : f.reason);
  gate('B the refusal names the phase-step gate',
    !f.ok && /phase_step_p99/.test(String(f.reason)), String(f.reason));
  const v = (!f.ok && f.runtimeGates && f.runtimeGates.violations || [])
    .find(x => x.gate === 'phase_step_p99');
  gate('B the violation reports the measured step and the threshold',
    !!v && v.measured_waves > 0.5 && v.threshold_waves === 0.5,
    v ? 'p99=' + v.measured_waves.toFixed(4) + ' ≥ ' + v.threshold_waves : '');
  gate('B the refusal still carries the full diagnostic block',
    !f.ok && !!f.runtimeGates && f.runtimeGates.passed === false);
  suggested = v && v.suggestedGridN;
  gate('C the suggested gridN is a power of two and strictly larger than 128',
    isPow2(suggested) && suggested > 128, 'suggestedGridN=' + suggested);
}

// ========================= C — the advice actually works ====================
{
  const f = run(7.4, 8.2, 5.24, suggested, 4.4);
  gate('C re-running at the suggested gridN is ACCEPTED', f.ok,
    f.ok ? 'p99=' + f.runtimeGates.measured.phaseStep.p99.toFixed(4)
         : 'still refused: ' + f.reason);
  gate('C and the measured step is then below the threshold',
    f.ok && f.runtimeGates.measured.phaseStep.p99 < 0.5);
}

// ========================= D — explicit opt-out, recorded ===================
{
  const f = run(7.4, 8.2, 5.24, 128, 4.4,
    { enabled: false, overrideReason: 'r283_gate_deliberate_undersampled_probe' });
  gate('D opt-out produces a field instead of a refusal', f.ok, f.ok ? '' : f.reason);
  const G = f.ok && f.runtimeGates;
  gate('D the override is RECORDED on the field',
    !!G && G.overridden === true && G.enabled === false
        && G.overrideReason === 'r283_gate_deliberate_undersampled_probe');
  gate('D the violations remain visible (not erased by the opt-out)',
    !!G && G.passed === false && G.violations.some(v => v.gate === 'phase_step_p99'));
  const fNoReason = run(7.4, 8.2, 5.24, 128, 4.4, { enabled: false });
  gate('D an opt-out without a reason is recorded as "unspecified"',
    fNoReason.ok && fNoReason.runtimeGates.overrideReason === 'unspecified');
}

// ========================= D-bis — the APP default policy is 'warn' =========
// R294: blocking by default emptied every result in the application. The
// interactive default is now 'warn' — the field IS produced, and the violation
// travels with it. These checks lock that behaviour in.
{
  const f = run(7.4, 8.2, 5.24, 128, 4.4, 'module-default');   // same case as B
  gate("D-bis the DEFAULT policy produces a field instead of refusing", f.ok,
    f.ok ? '' : f.reason);
  const G = f.ok && f.runtimeGates;
  gate("D-bis the default policy is 'warn'", !!G && G.policy === 'warn', G ? G.policy : '');
  gate('D-bis the violation is still recorded, not erased',
    !!G && G.passed === false && G.violations.some(v => v.gate === 'phase_step_p99'));
  gate('D-bis an ACTIONABLE warning is attached (measured value + suggested gridN)',
    !!G && typeof G.warning === 'string' && /marche de phase p99/.test(G.warning)
    && /gridN à 256/.test(G.warning), G ? G.warning.slice(0, 90) + '…' : '');
  const wellSampled = run(7.6, 8.0, 3.0, 128, 4.4, 'module-default');
  gate('D-bis a clean case under the default policy has NO warning',
    wellSampled.ok && wellSampled.runtimeGates.passed === true
    && wellSampled.runtimeGates.warning === undefined);
  const bad = run(7.6, 8.0, 3.0, 128, 4.4, { policy: 'nonsense' });
  gate('D-bis an unknown policy is refused, never silently defaulted',
    bad.ok === false && /unknown_runtime_gate_policy/.test(String(bad.reason)));
}

// ========================= E — the coverage gate is wired ===================
{
  const f = run(7.6, 8.0, 5.0, 128, 4.5, { minRayCoverage_pct: 100.5 });
  gate('E raising the coverage threshold above the measured value REFUSES',
    f.ok === false && /ray_coverage/.test(String(f.reason)),
    f.ok ? 'ACCEPTED — coverage gate is decorative' : String(f.reason));
  const v = (!f.ok && f.runtimeGates.violations || []).find(x => x.gate === 'ray_coverage');
  gate('E the coverage violation reports measured and threshold',
    !!v && Number.isFinite(v.measured_pct) && v.threshold_pct === 100.5,
    v ? v.measured_pct.toFixed(3) + '% < ' + v.threshold_pct + '%' : '');
}

// ========================= F — phaseStepStats on analytic references ========
{
  const n = 32, N = n * n;
  const mask = new Uint8Array(N).fill(1);
  const flat = new Float64Array(N);                       // no phase variation
  const s0 = V1.phaseStepStats(flat, mask, n, 0.555);
  gate('F flat field → every step is exactly zero',
    s0.ok && s0.p99 === 0 && s0.max === 0 && s0.edgesAboveHalfWave === 0);
  // pure tilt: W = a·x with x = column index. Step along x is |a|/λ waves,
  // step along y is 0, so p50 (half the edges are y-edges) must be ~0 and the
  // max must be exactly |a|/λ.
  const a = 0.4;                                          // µm per column
  const tilt = new Float64Array(N);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) tilt[y * n + x] = a * x;
  const s1 = V1.phaseStepStats(tilt, mask, n, 0.555);
  gate('F pure tilt → max step equals |a|/λ exactly',
    s1.ok && Math.abs(s1.max - a / 0.555) < 1e-12, 'max=' + s1.max.toFixed(6)
    + ' expected=' + (a / 0.555).toFixed(6));
  gate('F pure tilt → half the edges are above half a wave (x-edges only)',
    s1.ok && Math.abs(s1.edgesAboveHalfWave_pct - 50) < 2,
    s1.edgesAboveHalfWave_pct.toFixed(2) + ' %');
  const s2 = V1.phaseStepStats(flat, mask, n, 0);
  gate('F a non-positive wavelength is refused, not defaulted',
    s2.ok === false && s2.reason === 'invalid_wavelength');
}

console.log(`--- ${checks - failures}/${checks} checks passed ---`);
console.log(failures ? 'R283 RUNTIME GATES: FAIL' : 'R283 RUNTIME GATES: PASS');
process.exit(failures ? 1 : 0);
