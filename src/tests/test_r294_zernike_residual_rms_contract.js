#!/usr/bin/env node
'use strict';
// R294 — Zernike `rmsResidual_um` must be true RMS, not residual standard
// deviation. Partial basis fits that omit piston must not hide a constant bias.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.resolve(__dirname, '..', '..');
function load(rel) { vm.runInThisContext(fs.readFileSync(path.join(root, rel), 'utf8'), { filename: rel }); }
function assert(cond, msg) { if (!cond) throw new Error('R294 Zernike residual RMS fail: ' + msg); }
function approx(a, b, tol, msg) { assert(Number.isFinite(a) && Math.abs(a - b) <= tol, msg + ': expected ' + b + ', got ' + a); }

global.window = global;
load('src/core/zernike.js');

const gridN = 17;
const N = gridN * gridN;
const R = 3.0;
const X = new Float64Array(N);
const Y = new Float64Array(N);
const mask = new Uint8Array(N);
const W = new Float64Array(N);
let q = 0;
for (let iy = 0; iy < gridN; iy++) {
  for (let ix = 0; ix < gridN; ix++) {
    const x = -R + (2 * R * ix) / (gridN - 1);
    const y = -R + (2 * R * iy) / (gridN - 1);
    X[q] = x; Y[q] = y;
    mask[q] = (x * x + y * y <= R * R + 1e-12) ? 1 : 0;
    W[q] = mask[q] ? 5.0 : NaN;
    q++;
  }
}

const fit = fitZernikeModesOnOPD(W, X, Y, mask, N, R, [{ n: 2, m: 2 }]);
assert(fit && fit.ok, 'partial fit should be solvable');
approx(fit.meanResidual_um, 5.0, 1e-12, 'mean residual');
approx(fit.rmsResidual_um, 5.0, 1e-12, 'true RMS residual with unmodelled piston');
approx(fit.residualStd_um, 0.0, 1e-12, 'centred residual standard deviation');

console.log('R294 Zernike residual RMS contract OK');
