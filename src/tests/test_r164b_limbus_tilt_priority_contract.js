#!/usr/bin/env node
'use strict';

// R164b — Pentacam patient-specific IOL tilt should use the quality-approved
// limbus/capsular-bag plane when present, not silently fall back to κ while
// only rendering the limbus tilt in 3D.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.resolve(__dirname, '..', '..');
function load(rel) { vm.runInThisContext(fs.readFileSync(path.join(root, rel), 'utf8'), { filename: rel }); }
function approx(actual, expected, tol, label) {
  if (!(Number.isFinite(actual) && Math.abs(actual - expected) <= tol)) {
    throw new Error(label + ': expected ' + expected + ' ± ' + tol + ', got ' + actual);
  }
}
function assert(cond, label) { if (!cond) throw new Error(label); }

global.window = global;
global.document = { getElementById: () => null };
const DEG = Math.PI / 180;

global.appState = {
  biometry: { AL_mm: 23.5, K_mean_D: 44, ACD_mm: 3.2, A_const: 118.7 },
  pentacam: {
    eyeSide: 'OD',
    elevation: {
      eyeSide: 'OD',
      pupillaryAxis: {
        ok: true,
        eyeSide: 'OD',
        kappa_deg: 5.0,
        kappa_axis_deg: 0.0,
        chord_mm: 0.35,
        R_used_mm: 7.7,
        ACD_used_mm: 3.2,
        method: 'unit'
      },
      limbusGeometry: {
        center_mm: { x: 0.10, y: -0.02 },
        offset_chord_mm: 0.10,
        offset_axis_deg: 0,
        width_mm: 11.6,
        height_mm: 11.4,
        ring_tilt: {
          ok: true,
          alpha_deg: 3.0,
          alpha_axis_deg: 180.0,
          rms_residual_mm: 0.05,
          normal_eye: { x: Math.sin(3 * DEG), y: Math.sin(1 * DEG), z: Math.cos(3 * DEG) }
        }
      }
    }
  }
};
global.APP = global.window;
global.uiState = {};
global.gatinelELP = { predict: () => ({ E_mm: 4.4, source: 'unit_gatinel' }) };

load('src/analysis/distanceRobustness.js');
const p = getPentacamPoseFromStore();
assert(p && p.ok, 'getPentacamPoseFromStore did not return an OK pose');
approx(p.kappaTemporalTiltDeg, 5.0, 1e-12, 'diagnostic κ temporal tilt must remain exposed');
approx(p.temporalTiltDeg, 3.0, 0.01, 'runtime temporal tilt must follow limbus ring normal');
approx(p.verticalTiltDeg, 1.0, 0.02, 'runtime vertical tilt must follow limbus ring normal');
assert(/limbus_ring_plane/.test(p.tiltSource), 'tiltSource must identify limbus ring as the runtime source');

// No valid ring: fallback remains κ, preserving older datasets and synthetic tests.
global.appState.pentacam.elevation.limbusGeometry.ring_tilt.ok = false;
const q = getPentacamPoseFromStore();
approx(q.temporalTiltDeg, 5.0, 1e-12, 'invalid ring tilt must fall back to κ temporal component');
approx(q.verticalTiltDeg, 0.0, 1e-12, 'invalid ring tilt must fall back to κ vertical component');
assert(q.tiltSource === 'kappa_pupillary_axis_fallback', 'fallback tiltSource must be explicit');

console.log('R164b limbus tilt priority contract OK');
