#!/usr/bin/env node
// R274 — patient-specific eye-frame pose conversion must not silently assume OD
// when laterality is unknown. Unknown laterality preserves X; explicit OD flips.

const path = require('path');
const modPath = path.join(__dirname, '..', 'support', 'iolPose.js');
const iolPose = require(modPath);

let failures = 0;
function check(cond, label) { if (!cond) { failures++; console.error('FAIL:', label); } }
function approx(a, b, tol, label) { check(Number.isFinite(a) && Math.abs(a - b) <= tol, `${label}: got ${a}, expected ${b}`); }

function runPose(pose) {
  global.document = {
    getElementById(id) {
      if (id === 'cfgPhysPoseEnable') return { checked: true };
      if (id === 'cfgPhysPoseMode') return { value: 'pentacam' };
      return null;
    }
  };
  global.getPentacamPoseFromStore = () => Object.assign({ ok: true }, pose);
  return iolPose.getEffectivePoseFromUI();
}

const basePose = {
  limbusCenter_eye_mm: { x: 0.4, y: 0.1 },
  temporalTiltDeg: 5,
  verticalTiltDeg: 1
};

let p = runPose(basePose);
approx(p.decXmm, +0.4, 1e-12, 'unknown laterality preserves decX');
approx(p.decYmm, +0.1, 1e-12, 'unknown laterality preserves decY');
approx(p.tiltYdeg, +5, 1e-12, 'unknown laterality preserves temporal tilt sign');
approx(p.tiltXdeg, -1, 1e-12, 'vertical tilt convention');

p = runPose(Object.assign({ eyeSide: 'OD' }, basePose));
approx(p.decXmm, -0.4, 1e-12, 'OD flips eye-frame temporal decX to raw grid');
approx(p.tiltYdeg, -5, 1e-12, 'OD flips temporal tilt to raw grid');

p = runPose(Object.assign({ eyeSide: 'OS' }, basePose));
approx(p.decXmm, +0.4, 1e-12, 'OS preserves eye-frame temporal decX in raw grid');
approx(p.tiltYdeg, +5, 1e-12, 'OS preserves temporal tilt in raw grid');

if (failures) {
  console.error('R274 iolPose unknown laterality contract FAILED (' + failures + ')');
  process.exit(1);
}
console.log('R274 iolPose unknown laterality contract OK');
