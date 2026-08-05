#!/usr/bin/env node
'use strict';
// R273 regression: explicit NaN defaults must survive _elNum/_num so a blank
// biometric lens tilt input triggers the chord-alpha fallback instead of being
// collapsed to 0 degrees.

const assert = require('assert');

global.document = {
  getElementById(id) {
    const values = {
      cfgPhysPoseEnable: { checked: true },
      cfgPhysPoseMode: { value: 'biometric' },
      cfgPhysBioChordMu: { value: '0.25' },
      cfgPhysBioPupilDecMm: { value: '0.00' },
      cfgPhysBioLensTilt: { value: '' },
      cfgPhysBioChordAlpha: { value: '0.45' },
      cfgPhysBioRcornea: { value: '7.8' },
      cfgPhysBioACD: { value: '3.2' },
      cfgPhysMaxTiltDeg: { value: '10' }
    };
    return values[id] || null;
  }
};
delete global.APP;
delete global.window;

const pose = require('../support/iolPose.js').getEffectivePoseFromUI();
const expectedTilt = Math.atan(0.45 / (7.8 - 3.2)) * 180 / Math.PI;

assert.ok(Math.abs(pose.tiltYdeg - expectedTilt) < 1e-12,
  `biometric fallback tilt mismatch: got ${pose.tiltYdeg}, expected ${expectedTilt}`);
assert.ok(pose.tiltYdeg > 0, 'blank lens tilt must not collapse to zero');
assert.strictEqual(pose.tiltXdeg, 0);
assert.strictEqual(pose.decXmm, 0.25);

console.log('R273 iolPose biometric fallback contract OK');
