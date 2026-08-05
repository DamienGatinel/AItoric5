#!/usr/bin/env node
'use strict';
// R267 — residual construction must preserve NaN coverage.
// Regression target: PTD/fixed-defocus subtraction must not zero-fill missing
// wavefront samples, otherwise psfFromWavefront cannot emit _nanRatio and the
// simulation can report finite clinical metrics from a corrupted sub-aperture.

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..', '..');
for (const rel of [
  'src/core/fft.js',
  'src/core/psfMtf.js',
  'src/core/optics.js',
  'src/core/opticsPipeline.js',
  'src/core/bench.js'
]) {
  vm.runInThisContext(fs.readFileSync(path.join(root, rel), 'utf8'), { filename: rel });
}

let nOK = 0, nFAIL = 0;
function check(cond, label, detail) {
  if (cond) { nOK++; console.log('OK   ' + label); }
  else { nFAIL++; console.error('FAIL ' + label + (detail ? ' — ' + detail : '')); }
}
function approx(a, b, tol, label) {
  check(Number.isFinite(a) && Math.abs(a - b) <= tol, label, 'expected ' + b + ' got ' + a);
}

const side = 41;
const R = 2.5;
const N = side * side;
const X = new Float64Array(N);
const Y = new Float64Array(N);
const mask = new Uint8Array(N);
const totalOPD = new Float64Array(N);

const c0 = 2.0, cx = 3.0, cy = -5.0, a3 = 7.0;
let nMask = 0, nNaN = 0;
for (let iy = 0; iy < side; iy++) {
  const y = -R + 2 * R * iy / (side - 1);
  for (let ix = 0; ix < side; ix++) {
    const x = -R + 2 * R * ix / (side - 1);
    const k = iy * side + ix;
    X[k] = x; Y[k] = y;
    const r2 = x * x + y * y;
    mask[k] = r2 <= R * R ? 1 : 0;
    totalOPD[k] = c0 + cx * x + cy * y + a3 * r2;
    if (mask[k]) nMask++;

    // Deliberately asymmetric missing-data wedge inside the pupil.
    if (mask[k] && x > 0.15 && y < 0.90 && x + 0.35 * y > 0.45) {
      totalOPD[k] = NaN;
      nNaN++;
    }
  }
}

const grid = { X, Y, mask };
const cfgPerPupil = { gridN: side, defocusMode: 'perPupil' };
const cfgFixed = { gridN: side, defocusMode: 'refPupil' };

check(nNaN > 0 && nNaN / nMask > 0.05, 'fixture has clinically-blocking NaN coverage');

const perPupil = buildResidualFromTotalOPDWithFocusMode(totalOPD, grid, cfgPerPupil, NaN);
let residualNaNs = 0;
for (let i = 0; i < N; i++) if (mask[i] && !Number.isFinite(perPupil.residual[i])) residualNaNs++;
check(residualNaNs === nNaN, 'per-pupil residual preserves NaN holes', residualNaNs + '/' + nNaN);

const psf = psfFromWavefront(perPupil.residual, mask, side, 0.55, 2, null, null);
approx(psf._nanRatio, nNaN / nMask, 1e-12, 'PSF diagnostic sees residual NaN ratio');
check(psf._nanRatio > 0.05, 'PSF diagnostic exceeds block threshold');

const fixed = buildResidualFromTotalOPDWithFocusMode(totalOPD, grid, cfgFixed, a3);
let fixedNaNs = 0;
for (let i = 0; i < N; i++) if (mask[i] && !Number.isFinite(fixed.residual[i])) fixedNaNs++;
check(fixedNaNs === nNaN, 'fixed-defocus residual preserves NaN holes', fixedNaNs + '/' + nNaN);

approx(fixed.coeff[0], c0, 1e-9, 'fixed-defocus piston fit ignores NaN holes');
approx(fixed.coeff[1], cx, 1e-9, 'fixed-defocus tip-X fit ignores NaN holes');
approx(fixed.coeff[2], cy, 1e-9, 'fixed-defocus tilt-Y fit ignores NaN holes');
approx(fixed.coeff[3], a3, 1e-12, 'fixed-defocus coefficient remains fixed');

console.log('OK   : ' + nOK);
console.log('FAIL : ' + nFAIL);
if (nFAIL) process.exit(1);
console.log('R267 residual NaN propagation contract OK');
