#!/usr/bin/env node
'use strict';
// R265 — PTD fit must build its normal equations on the finite wavefront sample.
// Regression target: NaNs inside the masked pupil must not bias piston/tip/tilt/defocus.

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..', '..');
vm.runInThisContext(fs.readFileSync(path.join(root, 'src/core/optics.js'), 'utf8'), {
  filename: 'src/core/optics.js'
});

let nOK = 0, nFAIL = 0;
function check(cond, label, detail) {
  if (cond) { nOK++; console.log('OK   ' + label); }
  else { nFAIL++; console.error('FAIL ' + label + (detail ? ' — ' + detail : '')); }
}
function approx(a, b, tol, label) {
  check(Number.isFinite(a) && Math.abs(a - b) <= tol, label, 'expected ' + b + ' got ' + a);
}

check(typeof fitPistonTiltDefocus === 'function', 'fitPistonTiltDefocus is exported');

const side = 41;
const R = 2.5;
const N = side * side;
const X = new Float64Array(N);
const Y = new Float64Array(N);
const mask = new Uint8Array(N);
const W = new Float64Array(N);

const c0 = 2.0, cx = 3.0, cy = -5.0, cr2 = 7.0;
let finiteInside = 0, nanInside = 0;
for (let iy = 0; iy < side; iy++) {
  const y = -R + 2 * R * iy / (side - 1);
  for (let ix = 0; ix < side; ix++) {
    const x = -R + 2 * R * ix / (side - 1);
    const k = iy * side + ix;
    X[k] = x; Y[k] = y;
    const r2 = x * x + y * y;
    mask[k] = r2 <= R * R ? 1 : 0;
    W[k] = c0 + cx * x + cy * y + cr2 * r2;

    // Deliberately asymmetric missing-data hole inside the mask.
    if (mask[k] && x > 0.15 && y < 0.90 && x + 0.35 * y > 0.45) {
      W[k] = NaN;
      nanInside++;
    } else if (mask[k]) {
      finiteInside++;
    }
  }
}
check(finiteInside > 100 && nanInside > 20, 'fixture contains finite data plus asymmetric NaNs');

const fit = fitPistonTiltDefocus(W, X, Y, mask, N);
approx(fit.coeff[0], c0, 1e-9, 'piston coefficient is unbiased with NaNs');
approx(fit.coeff[1], cx, 1e-9, 'tip-X coefficient is unbiased with NaNs');
approx(fit.coeff[2], cy, 1e-9, 'tilt-Y coefficient is unbiased with NaNs');
approx(fit.coeff[3], cr2, 1e-9, 'defocus/r² coefficient is unbiased with NaNs');

let maxResidual = 0;
for (let i = 0; i < N; i++) {
  if (!mask[i] || !Number.isFinite(W[i])) continue;
  const resid = Math.abs(W[i] - fit.fit[i]);
  if (resid > maxResidual) maxResidual = resid;
}
check(maxResidual <= 1e-8, 'finite-sample residual after PTD fit is numerical zero', 'max residual ' + maxResidual);

console.log('OK   : ' + nOK);
console.log('FAIL : ' + nFAIL);
if (nFAIL) process.exit(1);
console.log('R265 PTD finite-sample contract OK');
