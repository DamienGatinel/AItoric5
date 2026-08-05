#!/usr/bin/env node
'use strict';
// R294 — toric synthesis should parse string / decimal-comma cylinder and axis.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.resolve(__dirname, '..', '..');
function load(rel) { vm.runInThisContext(fs.readFileSync(path.join(root, rel), 'utf8'), { filename: rel }); }
function assert(cond, msg) { if (!cond) throw new Error('R294 toric synth decimal axis fail: ' + msg); }

global.window = global;
load('src/core/toricSynthZernike.js');

const gridN = 41;
const R = 3.0;
const N = gridN * gridN;
const X = new Float64Array(N);
const Y = new Float64Array(N);
const mask = new Uint8Array(N);
let q = 0;
for (let iy = 0; iy < gridN; iy++) {
  for (let ix = 0; ix < gridN; ix++) {
    const x = -R + (2 * R * ix) / (gridN - 1);
    const y = -R + (2 * R * iy) / (gridN - 1);
    X[q] = x; Y[q] = y; mask[q] = (x * x + y * y <= R * R + 1e-12) ? 1 : 0; q++;
  }
}
const numeric = global.toricSynthZernike.synthesizeToricIOL_OPD({ cyl_D: 1.0, axis_deg: 45.0, R_iol_mm: R, X, Y, mask });
const comma = global.toricSynthZernike.synthesizeToricIOL_OPD({ cyl_D: '1,0', axis_deg: '45,0', R_iol_mm: '3,0', X, Y, mask });
let maxDiff = 0;
for (let i = 0; i < N; i++) {
  if (!mask[i]) continue;
  if (!Number.isFinite(numeric[i]) && !Number.isFinite(comma[i])) continue;
  assert(Number.isFinite(numeric[i]) && Number.isFinite(comma[i]), 'finite mask samples must agree on finite/NaN state at index ' + i);
  maxDiff = Math.max(maxDiff, Math.abs(numeric[i] - comma[i]));
}
assert(maxDiff < 1e-12, 'decimal-comma synth differs from numeric synth, maxDiff=' + maxDiff);

const coef = global.toricSynthZernike.cylDtoCoefUm('1,0', '3,0');
assert(Number.isFinite(coef) && coef > 0.3, 'cylDtoCoefUm parses decimal comma');

console.log('R294 toric synth decimal axis contract OK');
