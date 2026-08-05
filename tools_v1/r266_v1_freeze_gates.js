'use strict';
// ============================================================================
//  r266_v1_freeze_gates.js — freeze gates for the professional-candidate model
//  iol_plane_raybundle_astig_physical_focus_v1 (src/analysis/iolPlaneAstigPhysicalFocusV1.js)
//
//  GATE P  Pose preservation: the posed implant OPD (production sampleImplant
//          with non-zero tilt/decentration/rotation) is consumed byte-identical;
//          the pose actually alters the sampled OPD (hasNonZeroIOLPose active);
//          the module declares pose.preserved and applies no pose transform.
//  GATE F  FFT guard: gridN=129 is REFUSED fail-closed (explicit throw, no
//          approximate PSF); gridN=128 passes.
//  GATE C  Cylinder through the frozen model: spherical < 0.01 D;
//          toric 7.6/8.0 @ ELP 4.5 in [3.37, 3.42] D.
//  GATE V  Vergence closure on the field coords: +1.000 → 1.000 ± 0.010 D.
//  GATE N  Numerical convergence 128 vs 256: Δcyl ≤ 0.02 D, Δaxis ≤ 0.2°,
//          ΔMTF50 peak ≤ 3 % (combined cornea+Clareon field, same physics).
//  GATE Q  Q neutralisation + focus policy declared (natural_combined_field,
//          all magnifications ≡ 1, no far_peak_alignment in the physics).
//
//  Internal-concordance and contract gates; NOT an external Zemax validation.
//  Exit ≠ 0 on any failure.
// ============================================================================
const fs = require('fs'), path = require('path'), vm = require('vm'), zlib = require('zlib'), crypto = require('crypto');
global.window = global; global.self = global;
const ROOT = path.resolve(__dirname, '..'), SRC = path.join(ROOT, 'src');
function load(f) { vm.runInThisContext(fs.readFileSync(f, 'utf8'), { filename: f }); }
['core/math.js', 'core/utils.js', 'core/iolPose.js', 'core/toric.js', 'core/cornea.js',
 'core/optics.js', 'core/fft.js', 'core/psfMtf.js'].forEach(f => load(path.join(SRC, f)));
require(path.join(SRC, 'analysis', 'iolPlaneTransportPropagate.js')); // registers global transport
const V1 = require(path.join(SRC, 'analysis', 'iolPlaneAstigPhysicalFocusV1.js'));

let failures = 0, checks = 0;
function gate(name, cond, detail) {
  checks++;
  const ok = !!cond;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`);
  return ok;
}

// ---- real Clareon (hash-checked) --------------------------------------------
const raw = fs.readFileSync(path.join(ROOT, 'AIOLsci_astfix', 'vendor', 'demoData_clareon.js'), 'utf8');
const mm = raw.match(/DEMO_IMPLANT_R397_ALCON_CLAREON_22_20_0DX2_B64\s*=\s*`([^`]*)`/);
if (crypto.createHash('sha256').update(mm[1]).digest('hex') !== '1008dc9441fa8342c4ad1f7432736126feae7ed7d3c2077b71eb7da02489afb7')
  throw new Error('clareon hash mismatch');
const IOLRAW = JSON.parse(zlib.gunzipSync(Buffer.from(mm[1], 'base64')).toString('utf8'));
// production implant object for sampleImplant/bilinearInterp: FLAT w + uniform
// grid meta (x0, y0, invDx, invDy, nx, ny) as attachUniformGridMeta provides.
const IOLDATA = (function () {
  const x = Float64Array.from(IOLRAW.x), y = Float64Array.from(IOLRAW.y);
  const nx = x.length, ny = y.length, twoD = Array.isArray(IOLRAW.w[0]);
  const w = new Float64Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const v = twoD ? IOLRAW.w[j][i] : IOLRAW.w[j * nx + i];
    w[j * nx + i] = (v == null || !Number.isFinite(+v)) ? NaN : +v;
  }
  // R266 §4.6 — controlled repair of ISOLATED interior holes (the vendored
  // Clareon blob has a single NaN node at the exact centre). Only nodes whose
  // 4 neighbours are all finite are repaired (neighbour mean); peripheral
  // missing phase is NEVER extrapolated. The repair count is exported and
  // gated (must stay tiny).
  let repaired = 0;
  for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const k = j * nx + i;
    if (Number.isFinite(w[k])) continue;
    const a = w[k - 1], b = w[k + 1], c = w[k - nx], d = w[k + nx];
    if ([a, b, c, d].every(Number.isFinite)) { w[k] = 0.25 * (a + b + c + d); repaired++; }
  }
  return { x, y, w, nx, ny, x0: x[0], y0: y[0],
           invDx: 1 / (x[1] - x[0]), invDy: 1 / (y[1] - y[0]), _repairedIsolatedHoles: repaired };
})();

const NAQ = 1.336, SQRT6 = Math.sqrt(6);
function buildCornea(rx, ry) {
  return buildReferenceBiconicCornea({
    diameterMm: 10, gridN: 141, thicknessMm: 0.55,
    antRx: rx, antRy: ry, antQx: -0.25, antQy: -0.25,
    postRx: 6.40, postRy: 6.40, postQx: -0.24, postQy: -0.24,
    posteriorShellModel: 'independent_biconic'
  });
}
function corneaField(rx, ry, pupil, gridN, d, apertureOffset) {
  const elev = buildCornea(rx, ry);
  global.APP = { appState: { pentacam: { elevation: elev } } };
  const grid = buildPupilGrid(pupil, gridN, apertureOffset), N = gridN * gridN;
  const cfgO = { nAir: 1, nCornea: 1.376, nAq: NAQ, gridN, pupilDiameter: pupil, corneaModel: 'raytrace' };
  const rt = corneaRaytraceOPL(grid, elev, cfgO);
  const W = new Float64Array(N);
  for (let i = 0; i < N; i++) W[i] = (grid.mask[i] && Number.isFinite(rt.opl_um[i])) ? -rt.opl_um[i] : NaN;
  const land = corneaIOLPlaneRayLanding(grid, cfgO, d);
  if (!land.ok) throw new Error('landing failed: ' + land.reason);
  return { grid, W, land, N };
}
function fitCylAxis(W, mask, X, Y, Rr) {
  const N = W.length, M = Array.from({ length: 6 }, () => new Float64Array(7));
  let nu = 0;
  for (let i = 0; i < N; i++) {
    if (!mask[i] || !Number.isFinite(W[i])) continue;
    const x = X[i], y = Y[i], g = [1, x, y, x * x + y * y, SQRT6 * (x * x - y * y) / (Rr * Rr), SQRT6 * (2 * x * y) / (Rr * Rr)];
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
  return { cyl: 4 * SQRT6 * Math.hypot(s[4], s[5]) / (Rr * Rr), axis: ((0.5 * Math.atan2(s[5], s[4]) * 180 / Math.PI) % 180 + 180) % 180 };
}

console.log('--- R266 freeze gates: ' + V1.MODEL_VERSION + ' ---');
gate('L Clareon loader: isolated-hole repair controlled (≤ 5 nodes)',
  IOLDATA._repairedIsolatedHoles <= 5, 'repaired=' + IOLDATA._repairedIsolatedHoles);

// =========================== GATE P — pose preservation ======================
{
  const { grid, W, land, N } = corneaField(7.8, 7.8, 3.49, 128, 4.60,
    { cx: 0.35, cy: -0.08, source: 'R267_gate_chord_alpha' });
  const pose = { decXmm: 0.3, decYmm: -0.1, rotDeg: 12, tiltXdeg: 3, tiltYdeg: 1 };
  gate('P hasNonZeroIOLPose(active pose)', hasNonZeroIOLPose(pose) === true);
  const posed = sampleImplant(IOLDATA, grid.XWorld, grid.YWorld, N, 1, 1, pose, {});
  const coaxial = sampleImplant(IOLDATA, grid.XWorld, grid.YWorld, N, 1, 1, null, {});
  let diff = 0, nB = 0;
  for (let i = 0; i < N; i++) {
    if (!Number.isFinite(posed[i]) || !Number.isFinite(coaxial[i])) continue;
    diff = Math.max(diff, Math.abs(posed[i] - coaxial[i])); nB++;
  }
  gate('P pose actually alters sampled implant OPD', nB > 1000 && diff > 1e-3, 'maxΔ=' + diff.toFixed(4) + ' µm');
  const snapshot = Float64Array.from(posed);
  const field = V1.composeCombinedField({
    corneaOPD: W, grid, ELP_mm: 4.60, ELPSource: 'gate_fixed_zemax_model',
    landing: land, implantOPD: posed, implantOPDFrame: 'source_world_grid', nAq: NAQ
  });
  gate('P composeCombinedField ok', field.ok, field.ok ? field.modelVersion : field.reason);
  let identical = true;
  for (let i = 0; i < N; i++) {
    const a = posed[i], b = snapshot[i];
    if ((Number.isFinite(a) || Number.isFinite(b)) && a !== b && !(isNaN(a) && isNaN(b))) { identical = false; break; }
  }
  gate('P implantOPD source buffer remains byte-identical (no mutation)', identical);
  gate('P posed IOL resampled to target-world beam grid', field.ok
    && field.composition && field.composition.implantResampledToTargetWorld === true
    && field.contractVersion === 'R267_target_world_pose_aligned_v1');
  if (field.ok) {
    let maxWorldErr = 0;
    for (let i = 0; i < N; i++) {
      maxWorldErr = Math.max(maxWorldErr, Math.abs((field.XWorld[i] - field.XLocal[i]) - field.beamCenterWorld_mm.x));
      maxWorldErr = Math.max(maxWorldErr, Math.abs((field.YWorld[i] - field.YLocal[i]) - field.beamCenterWorld_mm.y));
    }
    gate('P target local/world relation exact', maxWorldErr < 1e-10, 'maxErr=' + maxWorldErr.toExponential(2));
  }
  gate('P pose contract declared', field.ok && field.pose && field.pose.preserved === true
    && field.pose.ELPSource === 'gate_fixed_zemax_model');
  // Q + focus policy contract (GATE Q)
  gate('Q neutralisation declared (all magnifications = 1)', field.ok
    && field.qPolicy.cylinderMagnification === 1 && field.qPolicy.inputScaleAlongAxis === 1
    && field.qPolicy.inputScalePerpendicular === 1 && field.qPolicy.beamMagnification === 1
    && field.qPolicy.kPlaneConversion === 'off');
  gate('Q focus policy = natural_combined_field, natural defocus recorded', field.ok
    && field.focusPolicy === 'natural_combined_field'
    && Number.isFinite(field.naturalFocus.defocusVergence_D));
  // GATE V — vergence closure
  if (field.ok) {
    const L0 = V1.fitVergence(field, field.W_um);
    const W1 = V1.applyVergence(field, 1.000);
    const dL = V1.fitVergence(field, W1) - L0;
    gate('V vergence closure 1.000 ± 0.010 D', Math.abs(dL - 1.000) <= 0.010, 'read back ' + dL.toFixed(4) + ' D');
    gate('V field is PTD-referenced (residual defocus ≈ 0)', Math.abs(L0) < 1e-6, 'L0=' + L0.toExponential(2));
  }
  // GATE F — FFT guard
  let threw129 = false, msg = '';
  try { V1.assertFFTContract(129, 4, []); } catch (e) { threw129 = true; msg = e.message.slice(0, 60); }
  gate('F gridN=129 refused fail-closed', threw129, msg);
  let ok128 = false;
  try { ok128 = field.ok && !!V1.preparePSFInput(field, 128, 4); } catch (e) { ok128 = false; }
  gate('F gridN=128 passes the guard with finite field', ok128);
}

// =========================== GATE C — cylinder through frozen model ==========
{
  const sph = corneaField(7.8, 7.8, 3.0, 128, 4.5);
  const fS = V1.composeCombinedField({ corneaOPD: sph.W, grid: sph.grid, ELP_mm: 4.5, ELPSource: 'gate', landing: sph.land, nAq: NAQ });
  const cS = fS.ok ? fitCylAxis(fS.W_um, fS.mask, fS.X, fS.Y, fS.transport.R_iol_mm) : { cyl: NaN };
  gate('C spherical cyl < 0.01 D', fS.ok && cS.cyl < 0.01, 'cyl=' + cS.cyl.toFixed(4));
  const tor = corneaField(7.6, 8.0, 3.0, 128, 4.5);
  const fT = V1.composeCombinedField({ corneaOPD: tor.W, grid: tor.grid, ELP_mm: 4.5, ELPSource: 'gate', landing: tor.land, nAq: NAQ });
  const cT = fT.ok ? fitCylAxis(fT.W_um, fT.mask, fT.X, fT.Y, fT.transport.R_iol_mm) : { cyl: NaN };
  gate('C toric 7.6/8.0 cyl in [3.37, 3.42] D', fT.ok && cT.cyl >= 3.37 && cT.cyl <= 3.42,
    'cyl=' + cT.cyl.toFixed(3) + ' axis=' + cT.axis.toFixed(1));
}

// =========================== GATE N — 128 vs 256 convergence =================
{
  const res = {};
  for (const gN of [128, 256]) {
    const tor = corneaField(7.6, 8.0, 3.49, gN, 4.60);
    const posedIOL = sampleImplant(IOLDATA, tor.grid.XWorld, tor.grid.YWorld, gN * gN, 1, 1, null, {});
    const f = V1.composeCombinedField({
      corneaOPD: tor.W, grid: tor.grid, ELP_mm: 4.60, ELPSource: 'gate',
      landing: tor.land, implantOPD: posedIOL, implantOPDFrame: 'source_world_grid', nAq: NAQ
    });
    if (!f.ok) throw new Error('compose failed at gridN=' + gN + ': ' + f.reason);
    const c = fitCylAxis(f.W_um, f.mask, f.X, f.Y, f.transport.R_iol_mm);
    // MTF50 peak (x-cut, coarse sweep around the sagittal focus)
    const m = gN * 4, pitch = Math.abs(tor.grid.X[1] - tor.grid.X[0]);
    const dxRet = (0.543e-3) * 16.8 / (m * pitch);
    let best = 0;
    for (let L = -2.2; L <= -1.2 + 1e-9; L += 0.05) {
      const Wl = V1.applyVergence(f, L);
      const psf = psfFromWavefront(Wl, f.mask, gN, 0.543, 4, null, null);
      const mtf = mtfFromPsf(psf, m, null);
      const s = sampleMTFaxesXY(mtf, m, dxRet, [50]);
      const v = s._axesXY[50].x;
      if (Number.isFinite(v) && v > best) best = v;
    }
    res[gN] = { cyl: c.cyl, axis: c.axis, mtf50: best };
  }
  const dCyl = Math.abs(res[128].cyl - res[256].cyl);
  const dAx = Math.min(Math.abs(res[128].axis - res[256].axis), 180 - Math.abs(res[128].axis - res[256].axis));
  const dM = Math.abs(res[128].mtf50 - res[256].mtf50) / Math.max(res[256].mtf50, 1e-9);
  gate('N Δcyl 128 vs 256 ≤ 0.02 D', dCyl <= 0.02, '128=' + res[128].cyl.toFixed(4) + ' 256=' + res[256].cyl.toFixed(4));
  gate('N Δaxis 128 vs 256 ≤ 0.2°', dAx <= 0.2, 'Δ=' + dAx.toFixed(3) + '°');
  gate('N ΔMTF50 peak 128 vs 256 ≤ 3 %', dM <= 0.03,
    '128=' + res[128].mtf50.toFixed(4) + ' 256=' + res[256].mtf50.toFixed(4) + ' Δ=' + (100 * dM).toFixed(2) + '%');
}

console.log(`--- ${checks - failures}/${checks} checks passed ---`);
if (failures > 0) { console.log('R266 FREEZE GATES: FAIL'); process.exit(1); }
console.log('R266 FREEZE GATES: PASS');
