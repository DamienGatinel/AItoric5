#!/usr/bin/env node
'use strict';

// R248 (POSE-DEDUP phase 3a, 2026-06-08) — Numerical parity test between
// the R247 poseResolver façade and the legacy underlying APIs.
//
// For 2 synthetic stores (OD + OS) with realistic clinical values, asserts :
//   (1) PoseResolver.resolvePatientPoseEyeFrame(store)
//        agrees key-by-key with legacy getPentacamPoseFromStore()
//        (for the keys the façade actually exposes — see _eyeFrameMap)
//   (2) PoseResolver.resolvePatientPoseRawGrid(store)
//        agrees with the R151d sign convention applied to the legacy
//        eye-frame pose : raw.decXmm == -eye.x for OD, +eye.x for OS.
//        Same for raw.tiltYdeg vs eye-frame temporalTiltDeg.
//   (3) PoseResolver.resolvePatientPosePupilApertureRawGrid(store)
//        re-exports legacy getR122PupilApertureOffset().{cx,cy} as
//        {dx_mm,dy_mm}.
//   (4) PoseResolver.resolveIolPoseForSimulation(store, null)
//        is byte-equal to legacy getEffectivePose(null).
//
// Exits 0 if all assertions pass. Exits 1 on any FAIL, with the failing
// assertion printed last.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.resolve(__dirname, '..', '..');

let nOK = 0;
let nFAIL = 0;
const failures = [];

function load(rel) {
  vm.runInThisContext(fs.readFileSync(path.join(root, rel), 'utf8'), { filename: rel });
}

function ok(label) {
  nOK++;
  console.log('OK   ' + label);
}

function fail(label, detail) {
  nFAIL++;
  const msg = detail ? (label + ' : ' + detail) : label;
  console.log('FAIL ' + msg);
  failures.push(msg);
}

function assertEq(actual, expected, label) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) {
    ok(label);
  } else {
    fail(label, 'expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual));
  }
}

function assertApprox(actual, expected, tol, label) {
  if (!Number.isFinite(actual) || !Number.isFinite(expected)) {
    fail(label, 'non-finite : actual=' + actual + ' expected=' + expected);
    return;
  }
  if (Math.abs(actual - expected) <= tol) {
    ok(label);
  } else {
    fail(label, 'expected ' + expected + ' ± ' + tol + ', got ' + actual);
  }
}

function assertTrue(cond, label) {
  if (cond) ok(label); else fail(label);
}

// ---------------------------------------------------------------------------
// Minimal global scaffolding — mimic the browser globals the legacy APIs
// peek at. We DELIBERATELY pin window === globalThis so that
// `(typeof APP !== 'undefined' && APP.appState.pentacam)` works without
// loading bootstrap.js. We do NOT load Plotly / DOM / any UI helper.
// ---------------------------------------------------------------------------
global.window = global;
global.document = {
  getElementById: function () { return null; },
  addEventListener: function () {},
  readyState: 'complete'
};
global.APP = global.window;
global.uiState = {};
// gatinelELP : the underlying API peeks at this for ELP prediction. We stub
// a deterministic predictor so ELP is finite and the IOL plane façade returns
// a number.
global.gatinelELP = {
  predict: function (bio) {
    var E = 0.62 * (bio && bio.AL_mm || 23.5) - 11.0;  // synthetic linear stub
    if (!Number.isFinite(E)) E = 4.4;
    return { E_mm: E, model_id: 'unit_stub', source: 'unit_stub' };
  }
};

// DOM helper stubs : inputEl/selectEl/canvasEl normally come from
// src/ui/domHelpers.js which throws if the element is missing. In Node we
// don't have a DOM, and getPhysiologicPoseConfig() reads cfgPhysPoseEnable /
// cfgPhysPoseMode / cfgPhysMaxTiltDeg. We return null so the legacy code's
// `elXxx && elXxx.value` patterns hit the falsy fallback.
global.inputEl = function () { return null; };
global.selectEl = function () { return null; };
global.canvasEl = function () { return null; };
// parseFloatSafe : used by buildPhysiologicBaselinePose to read defaults
// when DOM inputs are missing.
global.parseFloatSafe = function (v, dflt) {
  var n = parseFloat(v);
  return Number.isFinite(n) ? n : (Number.isFinite(dflt) ? dflt : NaN);
};
// Some functions reference `mustGetEl` indirectly via on()/bind().
global.mustGetEl = function () { return null; };
// canonicalEyeSide : used by distanceRobustness.js; may already be defined
// by iolPose.js. Keep this as a guard.
if (typeof global.canonicalEyeSide !== 'function') {
  global.canonicalEyeSide = function (s) {
    if (s == null) return null;
    var t = String(s).trim().toUpperCase();
    if (t === 'OD' || t === 'R' || t === 'RIGHT') return 'OD';
    if (t === 'OS' || t === 'L' || t === 'LEFT') return 'OS';
    return null;
  };
}

// ---------------------------------------------------------------------------
// Build a populated, realistic synthetic store for a given eye side.
// Values picked from typical post-cataract patient measurements :
//   kappa  ≈ 4.5° at axis 5°
//   chord α ≈ 0.3 mm
//   limbus offset ≈ 0.10 mm temporal, -0.02 mm inferior (OD example)
//   ELP ≈ 4.7 mm
//   limbus radius ≈ 5.85 mm
//   ring tilt α ≈ 3.0° at axis 180°
// ---------------------------------------------------------------------------
function buildStore(side) {
  const DEG = Math.PI / 180;
  // For OD : limbus center at (0.10, -0.02) eye-frame
  // For OS : limbus center mirrored to (-0.10, -0.02) eye-frame
  const lx = (side === 'OD') ? 0.40 : -0.40;
  const ly = (side === 'OD') ? -0.10 : -0.10;
  return {
    eyeSide: side,
    elevation: {
      eyeSide: side,
      pupillaryAxis: {
        ok: true,
        eyeSide: side,
        kappa_deg: 4.5,
        kappa_axis_deg: 5.0,
        chord_mm: 0.30,
        R_used_mm: 7.70,
        ACD_used_mm: 3.20,
        method: 'unit_realistic'
      },
      limbusGeometry: {
        center_mm: { x: lx, y: ly },
        offset_chord_mm: Math.hypot(lx, ly),
        offset_axis_deg: Math.atan2(ly, lx) * 180 / Math.PI,
        width_mm: 11.65, height_mm: 11.42,
        R_mean_mm: 5.85,
        center_source: 'unit_realistic',
        ring_tilt: {
          ok: true,
          alpha_deg: 3.0,
          alpha_axis_deg: 180.0,
          rms_residual_mm: 0.05,
          normal_eye: { x: Math.sin(3 * DEG), y: Math.sin(1 * DEG), z: Math.cos(3 * DEG) }
        }
      }
    }
  };
}

// ---------------------------------------------------------------------------
// Load the codebase in the same order as index.html.
// ---------------------------------------------------------------------------
load('src/support/iolPose.js');
load('src/analysis/distanceRobustness.js');
load('src/support/poseIntegration.js');
load('src/support/poseResolver.js');

assertTrue(typeof PoseResolver === 'object', 'PoseResolver global must be defined');
assertTrue(typeof PoseResolver.resolveIolPoseForSimulation === 'function',
           'R248 façade resolveIolPoseForSimulation must be defined');
assertTrue(typeof getPentacamPoseFromStore === 'function',
           'legacy getPentacamPoseFromStore must be reachable');
assertTrue(typeof getEffectivePose === 'function',
           'legacy getEffectivePose must be reachable');
assertTrue(typeof getR122PupilApertureOffset === 'function',
           'legacy getR122PupilApertureOffset must be reachable');

const R = PoseResolver;

// ---------------------------------------------------------------------------
// One-pass parity check for a given eye.
// ---------------------------------------------------------------------------
function runParityForEye(side) {
  console.log('\n--- ' + side + ' eye parity ---');

  // Wire the synthetic store into the global the legacy APIs look at.
  // (1) APP.appState.pentacam for getPentacamPoseFromStore/getEffectivePose
  // (2) APP.uiState.selectedSimPose for refreshSimPoseDisplay equivalent
  global.appState = {
    biometry: { AL_mm: 23.5, K_mean_D: 43.81, ACD_mm: 3.20, A_const: 118.7 },
    pentacam: buildStore(side)
  };
  global.APP.appState = global.appState;
  global.APP.uiState = { selectedSimPose: null };

  // -----------------------------------------------------------------------
  // (1) Eye-frame pose parity
  // -----------------------------------------------------------------------
  const facadeEye  = R.resolvePatientPoseEyeFrame(global.appState.pentacam);
  const legacyEye  = getPentacamPoseFromStore();
  assertTrue(facadeEye && typeof facadeEye === 'object',
             side + ' façade eye-frame must return an object');
  assertTrue(legacyEye && legacyEye.ok === true,
             side + ' legacy pose must be ok');

  // Key-by-key mapping. The façade exposes its own key names, all derived
  // strictly from the legacy pose with the formulas documented in
  // poseResolver.js. We verify the formulas here.
  assertEq(facadeEye.eyeSide,        side,                       side + ' eye-frame.eyeSide');
  assertApprox(facadeEye.kappa_deg,        legacyEye.kappa_deg,        1e-12, side + ' eye-frame.kappa_deg');
  assertApprox(facadeEye.axis_pupil_deg,   legacyEye.kappa_axis_deg,   1e-12, side + ' eye-frame.axis_pupil_deg');
  assertApprox(facadeEye.chord_alpha_mm,   legacyEye.chord_mm,         1e-12, side + ' eye-frame.chord_alpha_mm');
  assertApprox(facadeEye.chord_mu_mm,      legacyEye.limbusOffsetChord_mm, 1e-12,
               side + ' eye-frame.chord_mu_mm');
  assertApprox(facadeEye.limbus_center_mm.x, legacyEye.limbusCenter_eye_mm.x, 1e-12,
               side + ' eye-frame.limbus_center.x');
  assertApprox(facadeEye.limbus_center_mm.y, legacyEye.limbusCenter_eye_mm.y, 1e-12,
               side + ' eye-frame.limbus_center.y');
  assertApprox(facadeEye.limbus_R_mm,      legacyEye.limbusRadius_mm,  1e-12, side + ' eye-frame.limbus_R_mm');
  assertApprox(facadeEye.limbus_ring_tilt_deg, legacyEye.ringTiltAlpha_deg, 1e-12,
               side + ' eye-frame.limbus_ring_tilt_deg');
  assertApprox(facadeEye.limbus_ring_axis_deg, legacyEye.ringTiltAxis_deg, 1e-12,
               side + ' eye-frame.limbus_ring_axis_deg');

  // -----------------------------------------------------------------------
  // (2) Raw-grid pose parity (R151d sign convention)
  // -----------------------------------------------------------------------
  const facadeRaw = R.resolvePatientPoseRawGrid(global.appState.pentacam);
  assertTrue(facadeRaw && typeof facadeRaw === 'object',
             side + ' façade raw-grid must return an object');
  assertEq(facadeRaw.eyeSide, side, side + ' raw-grid.eyeSide');

  // R151d : OD has X sign flipped vs eye-frame, OS is identity in X.
  const sx = (side === 'OD') ? -1 : +1;
  assertApprox(facadeRaw.decXmm,   sx * legacyEye.limbusCenter_eye_mm.x, 1e-12,
               side + ' raw-grid.decXmm == sx × eye-frame.limbus_center.x  (R151d)');
  assertApprox(facadeRaw.decYmm,   legacyEye.limbusCenter_eye_mm.y,      1e-12,
               side + ' raw-grid.decYmm == eye-frame.limbus_center.y');
  assertApprox(facadeRaw.tiltXdeg, -legacyEye.verticalTiltDeg,           1e-12,
               side + ' raw-grid.tiltXdeg == -eye-frame.verticalTiltDeg');
  assertApprox(facadeRaw.tiltYdeg, sx * legacyEye.temporalTiltDeg,        1e-12,
               side + ' raw-grid.tiltYdeg == sx × eye-frame.temporalTiltDeg');

  // -----------------------------------------------------------------------
  // (3) Pupil aperture offset parity
  // -----------------------------------------------------------------------
  const facadeAp = R.resolvePatientPosePupilApertureRawGrid(global.appState.pentacam);
  const legacyAp = getR122PupilApertureOffset();
  assertTrue(facadeAp && typeof facadeAp === 'object',
             side + ' façade aperture must return an object');
  assertTrue(legacyAp && typeof legacyAp === 'object',
             side + ' legacy aperture must return an object');
  assertApprox(facadeAp.dx_mm, legacyAp.cx, 1e-12,
               side + ' aperture.dx_mm == legacy.cx');
  assertApprox(facadeAp.dy_mm, legacyAp.cy, 1e-12,
               side + ' aperture.dy_mm == legacy.cy');

  // -----------------------------------------------------------------------
  // (4) IOL pose for simulation parity (R248 5th façade)
  // -----------------------------------------------------------------------
  // (4a) delta = null → must equal getEffectivePose(null) byte-for-byte
  const facadeSimNull = R.resolveIolPoseForSimulation(global.appState.pentacam, null);
  const legacySimNull = getEffectivePose(null);
  assertTrue(facadeSimNull && typeof facadeSimNull === 'object',
             side + ' façade IOL sim pose (delta=null) must return an object');
  for (const k of ['decXmm', 'decYmm', 'rotDeg', 'tiltXdeg', 'tiltYdeg']) {
    assertApprox(facadeSimNull[k], legacySimNull[k], 1e-12,
                 side + ' resolveIolPoseForSimulation(null).' + k + ' == getEffectivePose(null).' + k);
  }

  // (4b) delta = small perturbation → must equal getEffectivePose(delta) byte-for-byte
  const delta = { decXmm: 0.01, decYmm: -0.02, rotDeg: 0, tiltXdeg: 0.5, tiltYdeg: -0.3 };
  const facadeSimD = R.resolveIolPoseForSimulation(global.appState.pentacam, delta);
  const legacySimD = getEffectivePose(delta);
  for (const k of ['decXmm', 'decYmm', 'rotDeg', 'tiltXdeg', 'tiltYdeg']) {
    assertApprox(facadeSimD[k], legacySimD[k], 1e-12,
                 side + ' resolveIolPoseForSimulation(δ).' + k + ' == getEffectivePose(δ).' + k);
  }

  // (4c) R216a bench short-circuit : metadata.iolBench=true → both must
  // return zeroPose() identically.
  global.appState.pentacam.metadata = { iolBench: true };
  global.APP.appState = global.appState;
  const facadeSimBench = R.resolveIolPoseForSimulation(global.appState.pentacam, delta);
  const legacySimBench = getEffectivePose(delta);
  for (const k of ['decXmm', 'decYmm', 'rotDeg', 'tiltXdeg', 'tiltYdeg']) {
    assertApprox(facadeSimBench[k], legacySimBench[k], 1e-12,
                 side + ' R216a bench short-circuit : façade.' + k + ' == legacy.' + k);
    assertApprox(facadeSimBench[k], 0, 1e-12,
                 side + ' R216a bench short-circuit : façade.' + k + ' == 0 (zeroPose)');
  }
  delete global.appState.pentacam.metadata;
}

// Run both eyes.
runParityForEye('OD');
runParityForEye('OS');

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
console.log('\n--- R248 parity summary ---');
console.log('OK  : ' + nOK);
console.log('FAIL: ' + nFAIL);
if (nFAIL > 0) {
  console.log('\nFAILURES :');
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
console.log('R248 pose resolver parity OK');
process.exit(0);
