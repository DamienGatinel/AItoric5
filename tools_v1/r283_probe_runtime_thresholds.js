'use strict';
// ============================================================================
//  r283_probe_runtime_thresholds.js — MEASURE before imposing.
//
//  P0-3 asks for blocking runtime gates (ray coverage >= 99.5 %, p99 phase step
//  < 0.5 wave/pixel). Turning a threshold on without knowing the real margin is
//  how a fail-closed guard becomes a false alarm. This probe sweeps the domain
//  the v1 model is actually used on and reports the DISTRIBUTION of both
//  quantities, so the thresholds are chosen from data, not from a round number.
//
//  Output: one row per case + a summary of the worst observed values.
// ============================================================================
const fs = require('fs'), path = require('path'), vm = require('vm'),
      zlib = require('zlib'), crypto = require('crypto');
global.window = global; global.self = global;
const ROOT = path.resolve(__dirname, '..'), SRC = path.join(ROOT, 'src');
function load(f) { vm.runInThisContext(fs.readFileSync(f, 'utf8'), { filename: f }); }
['core/math.js', 'core/utils.js', 'core/iolPose.js', 'core/toric.js', 'core/cornea.js',
 'core/optics.js', 'core/fft.js', 'core/psfMtf.js'].forEach(f => load(path.join(SRC, f)));
require(path.join(SRC, 'analysis', 'iolPlaneTransportPropagate.js'));
const DIAG = require(path.join(SRC, 'analysis', 'iolPlaneTransportDiagnostics.js'));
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

const NAQ = 1.336, LAMBDA = 0.555;
const CORNEAS = [
  ['sph 7.8', 7.8, 7.8], ['toric 7.6/8.0', 7.6, 8.0],
  ['toric 7.4/8.2', 7.4, 8.2], ['toric fort 7.2/8.4', 7.2, 8.4]
];
const PUPILS = [2.5, 3.0, 3.49, 4.0, 4.5, 5.0, 5.24, 6.0];
const ELPS = [3.8, 4.4, 5.2];
const GRIDNS = [128, 256];
const POSES = [null, { decXmm: 0.30, decYmm: -0.25, rotDeg: 10, tiltXdeg: 5, tiltYdeg: -4 }];

const rows = [];
let worstCoverage = Infinity, worstP99 = 0, worstMax = 0, nFail = 0, n = 0;

console.log('# R283 — mesure des marges avant de rendre les seuils bloquants');
console.log(['cornée', 'pup', 'ELP', 'gridN', 'pose', 'couv%', 'p50', 'p99', 'max', 'nonFinis'].join('\t'));

for (const [label, rx, ry] of CORNEAS)
for (const pupil of PUPILS)
for (const ELP of ELPS)
for (const gridN of GRIDNS)
for (let p = 0; p < POSES.length; p++) {
  n++;
  const elev = buildReferenceBiconicCornea({
    diameterMm: 10, gridN: 141, thicknessMm: 0.55,
    antRx: rx, antRy: ry, antQx: -0.25, antQy: -0.25,
    postRx: 6.40, postRy: 6.40, postQx: -0.24, postQy: -0.24,
    posteriorShellModel: 'independent_biconic'
  });
  global.APP = { appState: { pentacam: { elevation: elev } } };
  const grid = buildPupilGrid(pupil, gridN), N = gridN * gridN;
  const cfgO = { nAir: 1, nCornea: 1.376, nAq: NAQ, gridN, pupilDiameter: pupil, corneaModel: 'raytrace' };
  let rt, land, field;
  try {
    rt = corneaRaytraceOPL(grid, elev, cfgO);
    const W = new Float64Array(N);
    for (let i = 0; i < N; i++) W[i] = (grid.mask[i] && Number.isFinite(rt.opl_um[i])) ? -rt.opl_um[i] : NaN;
    land = corneaIOLPlaneRayLanding(grid, cfgO, ELP);
    if (!land.ok) { console.log([label, pupil, ELP, gridN, p, 'LANDING_FAIL:' + land.reason].join('\t')); nFail++; continue; }
    const implantOPD = sampleImplant(IOLDATA, grid.X, grid.Y, N, +1, 1, POSES[p]);
    field = V1.composeCombinedField({
      corneaOPD: W, grid, ELP_mm: ELP, ELPSource: 'r283_probe',
      landing: land, implantOPD, implantOPDFrame: 'source_world_grid',
      sourcePupilDiameter_mm: pupil, nAq: NAQ
    });
    if (!field.ok) { console.log([label, pupil, ELP, gridN, p, 'COMPOSE_FAIL:' + field.reason].join('\t')); nFail++; continue; }
  } catch (e) {
    console.log([label, pupil, ELP, gridN, p, 'THROW:' + e.message].join('\t')); nFail++; continue;
  }
  const ps = DIAG.phaseStepDiagnostics(field.W_um, field.mask, gridN, LAMBDA);
  let nonFinite = 0;
  for (let i = 0; i < N; i++) if (field.mask[i] && !Number.isFinite(field.W_um[i])) nonFinite++;
  const cov = land.rayCoverage_pct;
  if (cov < worstCoverage) worstCoverage = cov;
  if (ps.p99 > worstP99) worstP99 = ps.p99;
  if (ps.max > worstMax) worstMax = ps.max;
  rows.push({ label, pupil, ELP, gridN, pose: p, cov, p50: ps.p50, p99: ps.p99, max: ps.max, nonFinite });
  console.log([label, pupil, ELP, gridN, p, cov.toFixed(3), ps.p50.toFixed(4),
               ps.p99.toFixed(4), ps.max.toFixed(4), nonFinite].join('\t'));
}

rows.sort((a, b) => b.p99 - a.p99);
console.log('\n# 10 pires p99 (marche de phase du champ final, onde/pixel)');
rows.slice(0, 10).forEach(r => console.log('  ' + [r.label, 'pup ' + r.pupil, 'ELP ' + r.ELP,
  'grid ' + r.gridN, 'pose ' + r.pose, 'p99=' + r.p99.toFixed(4), 'max=' + r.max.toFixed(4)].join('  ')));

console.log('\n# RÉSUMÉ sur ' + n + ' cas (' + rows.length + ' aboutis, ' + nFail + ' refusés en amont)');
console.log('  couverture rayons minimale observée : ' + worstCoverage.toFixed(3) + ' %');
console.log('  p99 marche de phase maximale        : ' + worstP99.toFixed(4) + ' onde/pixel');
console.log('  max marche de phase maximale        : ' + worstMax.toFixed(4) + ' onde/pixel');
console.log('  nœuds non finis dans le masque      : ' + rows.reduce((s, r) => s + r.nonFinite, 0));
console.log('\n  seuil couverture 99,5 %   → marge = ' + (worstCoverage - 99.5).toFixed(3) + ' point');
console.log('  seuil p99 < 0,5 onde/px   → marge = ' + (0.5 - worstP99).toFixed(4) + ' onde/pixel');
