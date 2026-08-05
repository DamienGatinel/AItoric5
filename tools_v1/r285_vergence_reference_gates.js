'use strict';
// ============================================================================
//  r285_vergence_reference_gates.js — P0-2 contract gates.
//
//  A  the toric power reference is FROZEN to 'iol_plane' and cannot be changed
//  B  S_defocus is MEASURED, not declared: it is identical at every step size
//     (linear operator) and lands on 1.000, reproducing R284 on the real bundle
//  C  the inconsistency between sphere and astigmatism scaling is DETECTED and
//     reported, not silently corrected
//  D  a consistent synthetic field is declared consistent (the detector is not
//     stuck on "always inconsistent")
//  E  axis mapping: corneal is exact, IOL-plane uses the MEASURED beam ratio²,
//     spectacle uses the exact vertex relation and is NOT a linear scale
//  F  no empirical constant: the source contains no 1.35 / 1.3456 / 1.3148
//  G  unknown references and a tampered toric reference are refused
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
const TFV = require(path.join(SRC, 'analysis', 'throughFocusVergenceReference.js'));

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

const NAQ = 1.336, GRIDN = 128;
function buildCase(rx, ry, pupil, ELP) {
  const elev = buildReferenceBiconicCornea({
    diameterMm: 10, gridN: 141, thicknessMm: 0.55,
    antRx: rx, antRy: ry, antQx: -0.25, antQy: -0.25,
    postRx: 6.40, postRy: 6.40, postQx: -0.24, postQy: -0.24,
    posteriorShellModel: 'independent_biconic'
  });
  global.APP = { appState: { pentacam: { elevation: elev } } };
  const grid = buildPupilGrid(pupil, GRIDN), N = GRIDN * GRIDN;
  const cfgO = { nAir: 1, nCornea: 1.376, nAq: NAQ, gridN: GRIDN,
                 pupilDiameter: pupil, corneaModel: 'raytrace' };
  const rt = corneaRaytraceOPL(grid, elev, cfgO);
  const W0 = new Float64Array(N);
  for (let i = 0; i < N; i++) W0[i] = (grid.mask[i] && Number.isFinite(rt.opl_um[i])) ? -rt.opl_um[i] : NaN;
  const land = corneaIOLPlaneRayLanding(grid, cfgO, ELP);
  if (!land.ok) throw new Error('landing: ' + land.reason);
  const implantOPD = sampleImplant(IOLDATA, grid.X, grid.Y, N, +1, 1, null);
  const compose = (L) => {
    const W = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      if (!grid.mask[i] || !Number.isFinite(W0[i])) { W[i] = NaN; continue; }
      const x = grid.X[i], y = grid.Y[i];
      W[i] = W0[i] + 0.5 * L * (x * x + y * y);
    }
    return V1.composeCombinedField({
      corneaOPD: W, grid, ELP_mm: ELP, ELPSource: 'r285_gate',
      landing: land, implantOPD, implantOPDFrame: 'source_world_grid',
      sourcePupilDiameter_mm: pupil, nAq: NAQ,
      runtimeGates: { enabled: false, overrideReason: 'r285_finite_difference_probe' }
    });
  };
  return { compose, field: compose(0) };
}

console.log('--- R285 through-focus vergence reference (' + TFV.CONTRACT + ') ---');

// ============================ A — toric reference frozen ====================
gate('A toric power reference is frozen to iol_plane',
  TFV.TORIC_POWER_REFERENCE === 'iol_plane');
{
  const c = buildCase(7.6, 8.0, 5.24, 4.40);
  const bad = TFV.resolve({ composeAtCornealVergence: c.compose, field: c.field,
    toricPowerReference: 'corneal_plane' });
  gate('A attempting to change the toric power reference is REFUSED',
    bad.ok === false && /frozen/.test(String(bad.reason)), String(bad.reason));
}

// ============================ B — S_defocus is measured =====================
let R = null;
{
  const c = buildCase(7.6, 8.0, 5.24, 4.40);
  R = TFV.resolve({ composeAtCornealVergence: c.compose, field: c.field,
    throughFocusVergenceReference: 'corneal_equivalent' });
  gate('B the resolution succeeds on a real field', R.ok, R.ok ? '' : R.reason);
  gate('B S_defocus is obtained by symmetric finite difference',
    R.measurement.method === 'symmetric_finite_difference_on_ray_bundle');
  gate('B the operator is linear (same slope at every step size)',
    R.measurement.linear === true,
    'spread=' + R.measurement.linearitySpread.toExponential(2)
    + ' over δ=' + R.measurement.deltas_D.join('/'));
  gate('B S_defocus = 1.000 ± 0.005 — a dioptre of sphere is NOT rescaled',
    Math.abs(R.scales.S_defocus - 1) <= 0.005, 'S_defocus=' + R.scales.S_defocus.toFixed(6));
  gate('B S_geometry comes from the MEASURED beam radii and differs from 1',
    Number.isFinite(R.scales.S_geometry) && R.scales.S_geometry > 1.2 && R.scales.S_geometry < 1.4,
    'S_geometry=' + R.scales.S_geometry.toFixed(5));
  gate('B S_astig is read from the transport carrier and is ≈ 1.47',
    Number.isFinite(R.scales.S_astig) && Math.abs(R.scales.S_astig - 1.47) < 0.05,
    'S_astig=' + R.scales.S_astig.toFixed(5) + ' via ' + R.astigScaleSource);
}

// ============================ C — the inconsistency is DETECTED =============
{
  gate('C the sphere is identified as SOURCE-framed',
    R.consistency.spherePlane === 'corneal_source_frame', R.consistency.spherePlane);
  gate('C the astigmatism is NOT source-framed',
    R.consistency.astigPlane !== 'corneal_source_frame', R.consistency.astigPlane);
  gate('C the carrier scale inconsistency is REPORTED, not corrected',
    R.consistency.consistent === false
    && R.consistency.warning === 'carrier_scale_inconsistency',
    'ratio=' + (R.consistency.carrierScaleRatio == null
      ? 'null' : R.consistency.carrierScaleRatio.toFixed(4)));
  gate('C the explanation names the known v1 limitation',
    /hybrid sphere/i.test(String(R.consistency.explanation)));
  gate('C the cylinder itself is untouched by this module',
    R.toricPowerReference === 'iol_plane' && R.toricPowerReferenceFrozen === true);
}

// ============================ D — the detector is not stuck =================
{
  const v = TFV.assessConsistency(1.29, 1.29, 1.29);
  gate('D a field whose two scalings agree is declared CONSISTENT',
    v.consistent === true && v.warning === null,
    'ratio=' + v.carrierScaleRatio.toFixed(4));
  gate('D and both planes are then identified as the target frame',
    v.spherePlane === 'iol_target_frame' && v.astigPlane === 'iol_target_frame');
  const vNoAstig = TFV.assessConsistency(1.0, NaN, 1.29);
  gate('D a missing astigmatism scale gives null, never a false "consistent"',
    vNoAstig.consistent === null && vNoAstig.warning === 'astigmatism_scale_unavailable');
}

// ============================ E — axis mapping ==============================
{
  const scales = { S_defocus: 1.0, S_astig: 1.48, S_geometry: 1.30 };
  gate('E corneal_equivalent with S_defocus = 1 is the identity',
    TFV.mapFieldVergence(0.75, 'corneal_equivalent', scales) === 0.75);
  gate('E iol_plane uses the MEASURED beam ratio²',
    Math.abs(TFV.mapFieldVergence(1, 'iol_plane', scales) - 1.30) < 1e-12);
  const s2 = { S_defocus: 0.98, S_astig: 1.48, S_geometry: 1.30 };
  gate('E S_defocus ≠ 1 is applied, not ignored',
    Math.abs(TFV.mapFieldVergence(0.98, 'corneal_equivalent', s2) - 1) < 1e-12);
  // spectacle: exact vertex relation, therefore NOT proportional
  const a = TFV.mapFieldVergence(2, 'spectacle_equivalent', scales, { vertexDistance_m: 0.012 });
  const b = TFV.mapFieldVergence(4, 'spectacle_equivalent', scales, { vertexDistance_m: 0.012 });
  gate('E spectacle_equivalent is NON-linear (doubling L does not double L_spec)',
    Math.abs(b - 2 * a) > 1e-3, 'L=2→' + a.toFixed(5) + '  L=4→' + b.toFixed(5));
  gate('E spectacle_equivalent matches the exact vertex relation Lc/(1+d·Lc)',
    Math.abs(a - 2 / (1 + 0.012 * 2)) < 1e-12);
  gate('E spectacle at L = 0 is 0 (no offset introduced)',
    TFV.mapFieldVergence(0, 'spectacle_equivalent', scales) === 0);
  gate('E the axis label states the reference and the measured factor',
    /plan IOL/.test(TFV.axisLabel('iol_plane', scales))
    && /1\.3000/.test(TFV.axisLabel('iol_plane', scales)),
    TFV.axisLabel('iol_plane', scales));
}

// ============================ F — no empirical constant =====================
{
  const src = fs.readFileSync(path.join(SRC, 'analysis', 'throughFocusVergenceReference.js'), 'utf8');
  const code = src.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
  const forbidden = ['1.35', '1.3456', '1.3148', '1.355', '1.348', '1.48'];
  const found = forbidden.filter(k => code.indexOf(k) >= 0);
  gate('F no empirical conversion constant in the executable code',
    found.length === 0, found.length ? 'trouvé: ' + found.join(', ') : 'aucun');
}

// ============================ G — refusals ==================================
{
  const c = buildCase(7.6, 8.0, 3.49, 4.40);
  const bad = TFV.resolve({ composeAtCornealVergence: c.compose, field: c.field,
    throughFocusVergenceReference: 'retinal_plane' });
  gate('G an unknown reference is refused',
    bad.ok === false && /unknown_through_focus_vergence_reference/.test(String(bad.reason)));
  const noCb = TFV.resolve({ field: c.field });
  gate('G a missing compose callback is refused, never defaulted',
    noCb.ok === false && /compose_callback_required/.test(String(noCb.reason)));
  const badCompose = TFV.resolve({ field: c.field,
    composeAtCornealVergence: () => ({ ok: false, reason: 'synthetic' }) });
  gate('G a failing composition propagates the refusal',
    badCompose.ok === false && /compose_failed/.test(String(badCompose.reason)));
  gate('G mapping with a non-finite scale returns NaN, not a silent 1',
    Number.isNaN(TFV.mapFieldVergence(1, 'corneal_equivalent', { S_defocus: NaN })));
}

console.log(`--- ${checks - failures}/${checks} checks passed ---`);
console.log(failures ? 'R285 VERGENCE REFERENCE GATES: FAIL' : 'R285 VERGENCE REFERENCE GATES: PASS');
process.exit(failures ? 1 : 0);
