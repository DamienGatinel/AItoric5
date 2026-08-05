#!/usr/bin/env node
'use strict';
// R294 — Gatinel basis / vergence helpers should accept decimal-comma numeric
// strings from EU-localised imports or UI bridges.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.resolve(__dirname, '..', '..');
function load(rel) { vm.runInThisContext(fs.readFileSync(path.join(root, rel), 'utf8'), { filename: rel }); }
function assert(cond, msg) { if (!cond) throw new Error('R294 Gatinel decimal comma fail: ' + msg); }
function approx(a, b, tol, msg) { assert(Number.isFinite(a) && Math.abs(a - b) <= tol, msg + ': expected ' + b + ', got ' + a); }

global.window = global;
load('src/core/zernike.js');
load('src/core/gatinelBases.js');

const gm = global.gatinelBases.convertZernikeToGM({ '2:2': '0,50' }, '4');
approx(gm['2:2'], 0.50, 1e-6, 'GM coefficient preserves decimal comma');

const verg = global.gatinelBases.convertZernikeToVergence({ '2:0': '1,0' }, '6', '6,0');
assert(verg && verg.alpha && Number.isFinite(verg.alpha['2:0']), 'vergence alpha[2:0] finite');
assert(Math.abs(verg.alpha['2:0']) > 0.1, 'vergence coefficient non-zero after comma parsing');

const lptv = global.gatinelBases.vLPTVMagnitude({ '2:-2': '0,25', '2:2': '0,25' });
assert(Number.isFinite(lptv) && lptv > 0.3, 'LPTV magnitude uses comma coefficients');

console.log('R294 Gatinel decimal comma contract OK');
