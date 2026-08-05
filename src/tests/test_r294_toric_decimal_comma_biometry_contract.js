#!/usr/bin/env node
'use strict';
// R294 — Toric optimizer biometry / ELP public path should accept decimal-comma
// values instead of silently disabling physical IOL-plane magnification.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.resolve(__dirname, '..', '..');
function load(rel) { vm.runInThisContext(fs.readFileSync(path.join(root, rel), 'utf8'), { filename: rel }); }
function assert(cond, msg) { if (!cond) throw new Error('R294 toric comma biometry fail: ' + msg); }
function approx(actual, expected, tol, label) {
  assert(Number.isFinite(actual) && Math.abs(actual - expected) <= tol, label + ': expected ' + expected + ' ± ' + tol + ', got ' + actual);
}

global.window = global;
global.performance = { now: () => Date.now() };
load('src/core/toricSynthZernike.js');
load('src/analysis/toricOptimizer.js');

const norm = global.toricOptimizer.normaliseK1K2Biometry({ K_flat_D: '43,0', K_steep_D: '45,0', axis_deg: '86,0' });
assert(norm.ok && norm.K_flat_D === 43 && norm.K_steep_D === 45 && norm.axis_deg === 86, 'normaliseK1K2Biometry parses comma values');

const N = 64;
const R = 3.0;
const X = new Float64Array(N * N);
const Y = new Float64Array(N * N);
const mask = new Uint8Array(N * N);
const step = 2 * R / (N - 1);
for (let iy = 0; iy < N; iy++) {
  for (let ix = 0; ix < N; ix++) {
    const i = iy * N + ix;
    const x = -R + ix * step;
    const y = -R + iy * step;
    X[i] = x; Y[i] = y; mask[i] = (x * x + y * y <= R * R) ? 1 : 0;
  }
}
const grid = { X, Y, XLocal: X, YLocal: Y, mask, N, gridN: N, R_mm: R, apertureCx: 0, apertureCy: 0 };
const srcCyl = 2.0;
const axis = 86;
const bio = { K_flat_D: '43,0', K_steep_D: '45,0', K_mean_D: '44,0', axis_deg: '86,0', ELP_mm: '4,5' };
const n = 1.336;
const E = 4.5e-3;
const mFlat = 1 - E * 43 / n;
const mSteep = 1 - E * 45 / n;
const expected = srcCyl / (0.5 * (mFlat * mFlat + mSteep * mSteep));

const iolPlane2D = global.toricSynthZernike.synthesizeToricIOL_OPD({ cyl_D: srcCyl, axis_deg: axis, R_iol_mm: R, X, Y, mask });
const corneaOPD = Float64Array.from(iolPlane2D, v => Number.isFinite(v) ? -v : NaN);
function rmsEvaluator(total) {
  let nPix = 0, s = 0, ss = 0;
  for (let i = 0; i < total.length; i++) {
    if (!mask[i] || !Number.isFinite(total[i])) continue;
    nPix++; s += total[i]; ss += total[i] * total[i];
  }
  const mean = s / nPix;
  const rms = Math.sqrt(Math.max(0, ss / nPix - mean * mean));
  return { R_score: -rms, Strehl: Math.exp(-rms), MTFa: Math.exp(-rms), EE_20um: Math.exp(-rms) };
}

const res = global.toricOptimizer.optimizeToric({
  corneaOPD, grid, cfg: { wavelength: 555 }, R_iol_mm: R,
  biometry: bio,
  ELP_mm: 0,
  beamScalingELP_mm: '4,5',
  planeConversionELP_mm: '4,5',
  physicalELP_mm: '4,5',
  enableKPlaneConversionCalibration: false,
  corneaAstig: { cyl_D: srcCyl, cyl_pupil_D: srcCyl, axis_positive_cylinder_deg: axis, axis_iol_mark_deg: axis },
  evaluator: rmsEvaluator,
  mcSamples: 1,
  k_std: 0,
  recommendationMode: 'nominal',
  sigmas: { rotation_deg: 0, decentre_mm: 0, tilt_deg: 0, ELP_mm: 0, K_D: 0 },
  coarseGrid: { cyl_min: 0, cyl_max: 4, cyl_step: 0.5, axis_full_search: false, axis_half_window_deg: 20, axis_step_deg: 5 },
  fineGrid: { cyl_half_window: 0.4, cyl_step: 0.05, axis_half_window: 5, axis_step: 1 }
});

assert(res && res.ok && res.best, 'optimizer returned no best candidate');
assert(res.propagation && res.propagation.usesK1K2ForBeamMagnification === true, 'comma biometry still uses K1/K2 magnification');
assert(res.beamMagnification && res.beamMagnification.cylinderMagnification > 1.10, 'beam magnification must be active');
approx(res.best.cyl_D, expected, 0.08, 'IOL-plane cylinder magnitude');

console.log('R294 toric decimal-comma biometry contract OK');
