#!/usr/bin/env node
'use strict';
// R294 — IOL pose Pentacam chord fallback should accept decimal-comma strings
// instead of losing patient-specific pupil/chord offsets.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.resolve(__dirname, '..', '..');
function load(rel) { vm.runInThisContext(fs.readFileSync(path.join(root, rel), 'utf8'), { filename: rel }); }
function assert(cond, msg) { if (!cond) throw new Error('R294 IOL pose chord comma fail: ' + msg); }
function approx(a, b, tol, msg) { assert(Number.isFinite(a) && Math.abs(a - b) <= tol, msg + ': expected ' + b + ', got ' + a); }

global.window = global;
load('src/support/iolPose.js');

global.document = {
  getElementById(id) {
    if (id === 'cfgPhysPoseEnable') return { checked: true };
    if (id === 'cfgPhysPoseMode') return { value: 'pentacam' };
    return null;
  }
};

global.getPentacamPoseFromStore = function () {
  return { eyeSide: 'OS', chord_mm: '0,45', kappa_axis_deg: '0,0' };
};
let p = global.getEffectivePoseFromUI();
approx(p.decXmm, 0.45, 1e-12, 'OS chord raw X');
approx(p.decYmm, 0.0, 1e-12, 'OS chord raw Y');

global.getPentacamPoseFromStore = function () {
  return { eyeSide: 'OD', chord_mm: '0,45', kappa_axis_deg: '0,0' };
};
p = global.getEffectivePoseFromUI();
approx(p.decXmm, -0.45, 1e-12, 'OD chord raw X mirror');

console.log('R294 IOL pose chord decimal comma contract OK');
