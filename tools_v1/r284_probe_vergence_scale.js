'use strict';
// ============================================================================
//  r284_probe_vergence_scale.js — MEASURE the vergence scale factor of v1.
//
//  P0-2 requires a through-focus vergence reference whose conversion factor is
//  COMPUTED, never hard-coded at 1.35. Before writing that module, this probe
//  answers the prior question: what does the v1 forward model actually do to a
//  vergence perturbation applied at the corneal plane?
//
//  Two independent scale factors are measured on the SAME field:
//
//    S_defocus  symmetric finite difference: add 0.5·(±δ)·r² µm to the corneal
//               OPD, push it through the real ray bundle (the transport carries
//               corneal-plane modifications along the same rays), and read the
//               defocus vergence of the resulting IOL-plane field.
//                   S_defocus = [D_iol(+δ) − D_iol(−δ)] / (2δ)
//
//    S_astig    the astigmatism magnification the transport actually applies,
//               A_target / A_source.
//
//  If the model were internally consistent, the two would be equal: a dioptre
//  of sphere and a dioptre of cylinder would be rescaled the same way when
//  changing plane. The v1 carrier deliberately keeps the SOURCE-frame spherical
//  defocus and the TARGET-frame astigmatism, so they may not be. This probe
//  measures the gap instead of assuming it.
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
function build(rx, ry, pupil, ELP) {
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
  return { grid, W0, land, implantOPD, N, ELP, pupil };
}

// Add a pure corneal-plane vergence L (D): W += 0.5·L·r²  [µm, r in mm].
// This is the exact definition of a vergence change of the incoming wavefront.
function withCornealVergence(c, L) {
  const W = new Float64Array(c.N);
  for (let i = 0; i < c.N; i++) {
    if (!c.grid.mask[i] || !Number.isFinite(c.W0[i])) { W[i] = NaN; continue; }
    const x = c.grid.X[i], y = c.grid.Y[i];
    W[i] = c.W0[i] + 0.5 * L * (x * x + y * y);
  }
  return W;
}
function compose(c, W) {
  return V1.composeCombinedField({
    corneaOPD: W, grid: c.grid, ELP_mm: c.ELP, ELPSource: 'r284_probe',
    landing: c.land, implantOPD: c.implantOPD, implantOPDFrame: 'source_world_grid',
    sourcePupilDiameter_mm: c.pupil, nAq: NAQ,
    // the perturbed fields are only used to read a defocus coefficient, and a
    // large δ can push the phase step past Nyquist; the gate is explicitly
    // opted out here and the reason is recorded on each field.
    runtimeGates: { enabled: false, overrideReason: 'r284_finite_difference_probe' }
  });
}
// raw (un-referenced) defocus vergence of a field, in the field's own coords
function rawDefocus(c, W) {
  const f = compose(c, W);
  if (!f.ok) throw new Error('compose: ' + f.reason);
  return { D: f.naturalFocus.defocusVergence_D, field: f };
}

const CASES = [
  ['Arizona toric 7.6/8.0 · 3.49 mm', 7.6, 8.0, 3.49, 4.40],
  ['Arizona toric 7.6/8.0 · 5.24 mm', 7.6, 8.0, 5.24, 4.40],
  ['Arizona sph   7.8/7.8 · 3.49 mm', 7.8, 7.8, 3.49, 4.40],
  ['Arizona sph   7.8/7.8 · 5.24 mm', 7.8, 7.8, 5.24, 4.40],
  ['toric 7.4/8.2 · 4.00 mm',         7.4, 8.2, 4.00, 4.40]
];
const DELTAS = [0.10, 0.25, 0.50];

console.log('# R284 — mesure du facteur d\'échelle de vergence du modèle v1');
console.log('# S_defocus = [D_iol(+δ) − D_iol(−δ)] / (2δ)   ·   S_astig = A_cible / A_source\n');

for (const [label, rx, ry, pupil, ELP] of CASES) {
  const c = build(rx, ry, pupil, ELP);
  const base = rawDefocus(c, c.W0);
  const tr = base.field.transport;
  const mGeom = tr.R_iol_mm / tr.R_corneal_mm;              // linear beam ratio
  console.log(label);
  console.log('   compression du faisceau : R ' + tr.R_corneal_mm.toFixed(4) + ' → '
    + tr.R_iol_mm.toFixed(4) + ' mm   (m = ' + mGeom.toFixed(5)
    + ', 1/m² = ' + (1 / (mGeom * mGeom)).toFixed(5) + ')');
  console.log('   δ (D)     D_iol(−δ)      D_iol(+δ)      S_defocus');
  let sRef = null;
  for (const d of DELTAS) {
    const dm = rawDefocus(c, withCornealVergence(c, -d)).D;
    const dp = rawDefocus(c, withCornealVergence(c, +d)).D;
    const S = (dp - dm) / (2 * d);
    if (sRef === null) sRef = S;
    console.log('   ' + d.toFixed(2).padStart(5) + '   ' + dm.toFixed(6).padStart(12)
      + '   ' + dp.toFixed(6).padStart(12) + '   ' + S.toFixed(6).padStart(10)
      + (Math.abs(S - sRef) > 1e-3 ? '   ← non linéaire' : ''));
  }
  // astigmatism magnification actually applied by the transport, same field
  const capt = (global.__AIOLSCI_R251_CAPTURES || []).slice(-1)[0];
  console.log('   S_astig (A_cible/A_source) = '
    + (capt && capt.data.carrierCoeffs && capt.data.carrierCoeffs.amplRatio != null
        ? capt.data.carrierCoeffs.amplRatio.toFixed(6)
        : 'n/a (astigmatisme au niveau du bruit)'));
  console.log('');
}

console.log('# Lecture :');
console.log('#   S_defocus ≈ 1  ⇒ une dioptrie de SPHÈRE appliquée à la cornée arrive');
console.log('#                    inchangée au plan IOL (porteuse sphérique en repère SOURCE)');
console.log('#   S_astig  ≈ 1,48 ⇒ une dioptrie de CYLINDRE y est amplifiée (repère CIBLE)');
console.log('#   L\'écart entre les deux est la mesure directe de la sphère hybride.');
