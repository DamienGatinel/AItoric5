#!/usr/bin/env node
'use strict';
// R287 regression: French/EU decimal commas must not be truncated in pose,
// kappa and IOL-pose helpers.  Native parseFloat('0,25') returns 0.

const fs = require('fs');
const path = require('path');
const vm = require('vm');

function check(cond, label) { if (!cond) throw new Error(label); }
function approx(a, b, tol, label) {
  if (!Number.isFinite(a) || Math.abs(a - b) > tol) {
    throw new Error(label + ': got ' + a + ', expected ' + b);
  }
}

// Shared core helper.
{
  const sandbox = { console, Math, Number, String, parseFloat };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../core/utils.js'), 'utf8'), sandbox);
  approx(sandbox.parseFloatSafe('0,25', 9), 0.25, 1e-12, 'core parseFloatSafe decimal comma');
}

// Distance-robustness local helper and kappa inference.
{
  const sandbox = {
    console, Math, Number, Array, Object, String, parseFloat,
    APP: { uiState: {}, appState: {} }
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../analysis/distanceRobustness.js'), 'utf8'), sandbox);
  approx(sandbox.parseFloatSafe('7,80', 0), 7.8, 1e-12, 'distanceRobustness parseFloatSafe decimal comma');
  const inf = sandbox.inferKappaFromChordAlpha('0,45', '7,80', '3,20');
  check(inf.ok === true, 'kappa inference ok');
  approx(inf.denominator_mm, 4.6, 1e-12, 'kappa denominator R-ACD with decimal comma');
  approx(inf.deg, Math.atan(0.45 / 4.6) * 180 / Math.PI, 1e-12, 'kappa deg with decimal comma');
}

// IOL-pose normalisation.
{
  const sandbox = { console, Math, Number, String, parseFloat, window: null, globalThis: null };
  sandbox.window = sandbox; sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../support/iolPose.js'), 'utf8'), sandbox);
  const p = sandbox.normaliseIOLPose({ decXmm: '0,25', decYmm: '-0,10', tiltXdeg: '1,50', tiltYdeg: '-4,25' });
  approx(p.decXmm, 0.25, 1e-12, 'iolPose decX comma');
  approx(p.decYmm, -0.10, 1e-12, 'iolPose decY comma');
  approx(p.tiltXdeg, 1.50, 1e-12, 'iolPose tiltX comma');
  approx(p.tiltYdeg, -4.25, 1e-12, 'iolPose tiltY comma');
  check(sandbox.normalizeIOLPose === sandbox.normaliseIOLPose, 'US alias exported for API facade');
}

// PoseResolver public façade path.
{
  const sandbox = {
    console, Math, Number, String, parseFloat, window: null, globalThis: null,
    normaliseIOLPose: p => p,
    getPentacamPoseFromStore: () => ({
      ok: true, eyeSide: 'OS',
      limbusCenter_eye_mm: { x: '0,25', y: '-0,10' },
      temporalTiltDeg: '4,50', verticalTiltDeg: '-1,25'
    })
  };
  sandbox.window = sandbox; sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../support/poseResolver.js'), 'utf8'), sandbox);
  const raw = sandbox.PoseResolver.resolvePatientPoseRawGrid({ eyeSide: 'OS', elevation: { pupillaryAxis: { ok: true } } });
  approx(raw.decXmm, 0.25, 1e-12, 'PoseResolver decX comma');
  approx(raw.decYmm, -0.10, 1e-12, 'PoseResolver decY comma');
  approx(raw.tiltXdeg, 1.25, 1e-12, 'PoseResolver vertical tilt comma');
  approx(raw.tiltYdeg, 4.50, 1e-12, 'PoseResolver horizontal tilt comma');
}

console.log('R287 pose decimal-comma contract OK');
