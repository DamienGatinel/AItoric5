// src/support/poseIntegration.js
//
// R122 — Patient pose integration into the optical pipeline.
//
// Without this module the patient pose (κ, chord α, ELP) inferred from the
// Pentacam exam is only used to render the 3D anatomical figures. The
// downstream optics (PSF, MTF, Toric Optimizer, Toric Benefit, HOA Impact)
// would still compute around the corneal vertex V = (0, 0) regardless.
//
// Two coupled mechanisms close that loop, both gated by Settings toggles
// (default ON):
//
//   (A) Auto-propagate Pentacam pose
//       — mirror the reconstructed IOL/capsular-bag pose into the Phys Pose
//         Custom input fields for transparency. R127 no longer silently
//         overwrites the selected pose mode (custom / population / biometric)
//         during status refreshes; the mode is forced to 'pentacam' only when
//         explicitly requested by the UI toggle or by a caller option.
//         Decentration is limbus/bag-centred when available; tilt is derived
//         from the fitted limbus-ring plane before falling back to κ.
//       — `applyPentacamPoseToPhysPose(opts)` is idempotent and triggered:
//           · on every refreshPentacamPoseStatus() call (R74),
//           · on every Pentacam parse (pentacamParser hook),
//           · on toggle change (re-arm when the user re-enables it).
//
//   (B) Center pupil aperture on P
//       — `getR122PupilApertureOffset()` returns { cx, cy } in mm whenever
//         the toggle is ON and chord_mm is finite, else null. Major optical
//         callers (`simulation.js sweepThroughFocus`, `toricBenefit.js`,
//         `hoaImpact.js`, `bench.js`, `toricOptimizerTab.js`) pass it to
//         `buildPupilGrid(pupilDiam, gridN, offset)`.
//
// Conventions
//   • The toggle IDs are `cfgAutoPushPentacamPose` and `cfgPupilApertureOnP`.
//   • Both default to ON (and persist to localStorage under
//     `aiolsci_cfgAutoPushPentacamPose` / `aiolsci_cfgPupilApertureOnP`).
//   • If a toggle UI element is missing (e.g. headless tests), we treat it
//     as enabled — but we also require a valid pose, so the module is safely
//     a no-op when no exam is loaded.

(function () {
  'use strict';

  var TOGGLE_AUTOPUSH = 'cfgAutoPushPentacamPose';
  var TOGGLE_APERTURE = 'cfgPupilApertureOnP';

  function _toggleOn(id, dfltOn) {
    if (typeof document === 'undefined') return dfltOn;
    var el = document.getElementById(id);
    if (!el) {
      // Toggle DOM element not present yet: check persisted state.
      try {
        var v = localStorage.getItem('aiolsci_' + id);
        if (v === '0' || v === 'false') return false;
        if (v === '1' || v === 'true')  return true;
      } catch (e) {}
      return dfltOn;
    }
    return !!el.checked;
  }

  function _getPose() {
    try {
      if (typeof getPentacamPoseFromStore === 'function') {
        var p = getPentacamPoseFromStore();
        if (p && p.ok === true) return p;
      }
    } catch (e) {}
    return null;
  }

  function _normaliseEyeSide(side) {
    var s = String(side || '').trim().toUpperCase();
    if (s === 'OD' || s === 'R' || s === 'RIGHT' || s === 'RE') return 'OD';
    if (s === 'OS' || s === 'OG' || s === 'L' || s === 'LEFT' || s === 'LE') return 'OS';
    return null;
  }

  function _eyeXToGridX(xEye, eyeSide) {
    // eye-frame convention: +X = temporal for OD and OS.
    // Pentacam CSV/raw grid convention used for corneal sampling:
    //   OD: raw -X = temporal, raw +X = nasal
    //   OS: raw +X = temporal, raw -X = nasal.
    return _normaliseEyeSide(eyeSide) === 'OD' ? -xEye : xEye;
  }

  function _gridXToEyeX(xGrid, eyeSide) {
    return _normaliseEyeSide(eyeSide) === 'OD' ? -xGrid : xGrid;
  }

  function _projectChordToXY(pose) {
    if (!pose) return null;
    var chord = Number(pose.chord_mm);
    var axis  = Number(pose.kappa_axis_deg);
    if (!Number.isFinite(chord) || !Number.isFinite(axis)) return null;
    var rad = axis * Math.PI / 180;
    // Returned in EYE-FRAME coordinates: +X = temporal OD/OS, +Y = superior.
    return { cx: chord * Math.cos(rad), cy: chord * Math.sin(rad) };
  }

  function _parseNumber(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
    var s = String(v == null ? '' : v).trim();
    if (s.indexOf(',') >= 0 && s.indexOf('.') < 0) s = s.replace(',', '.');
    var n = Number(s);
    if (!Number.isFinite(n)) n = parseFloat(s);
    return Number.isFinite(n) ? n : NaN;
  }

  function _finiteXY(obj, xKey, yKey) {
    if (!obj) return null;
    var x = _parseNumber(obj[xKey || 'x']);
    var y = _parseNumber(obj[yKey || 'y']);
    return (Number.isFinite(x) && Number.isFinite(y)) ? { x: x, y: y } : null;
  }

  function _resolvePupilApertureOffset(pose) {
    if (!pose) return null;
    var side = _normaliseEyeSide(pose.eyeSide);
    var sideKnown = !!side;
    var grid = _finiteXY(pose.pupilOffset_grid_mm, 'dx', 'dy');
    var eye = _finiteXY(pose.pupilOffset_eye_mm, 'dx', 'dy');
    var source = 'pentacam_pupil_offset';

    // R274 audit: raw-grid offsets are safe without laterality because they
    // are already in the sampling frame.  Eye-frame/chord-derived offsets are
    // NOT safe without OD/OS: converting +temporal to raw grid requires the
    // OD X-mirror.  Fail closed rather than silently treating unknown as OS.
    if (!grid && eye) {
      if (!sideKnown) return null;
      grid = { x: _eyeXToGridX(eye.x, side), y: eye.y };
      source = 'eye_to_raw_grid_from_pupilOffset_eye_mm';
    }
    if (!eye && grid && sideKnown) {
      eye = { x: _gridXToEyeX(grid.x, side), y: grid.y };
    }
    if (!grid) {
      eye = _projectChordToXY(pose);
      if (!eye || !sideKnown) return null;
      grid = { x: _eyeXToGridX(eye.cx, side), y: eye.cy };
      eye = { x: eye.cx, y: eye.cy };
      source = 'fallback_chord_axis_eye_to_raw_grid';
    }
    return {
      cx: grid.x, cy: grid.y,
      eyeCx: eye ? eye.x : NaN, eyeCy: eye ? eye.y : NaN,
      eyeSide: side,
      eyeSideKnown: sideKnown,
      frame: 'raw_topographer_grid',
      source: source,
      signFlippedForOD: side === 'OD'
    };
  }

  function _resolveIolDecentrationEye(pose) {
    if (!pose) return null;
    // IOL/capsular-bag decentration is not the same physical quantity as
    // the pupil aperture centre. Prefer the limbus/bag centre exposed by
    // getPentacamPoseFromStore(); fall back only if unavailable.
    var limbus = _finiteXY(pose.limbusCenter_eye_mm, 'x', 'y');
    if (limbus) return { x: limbus.x, y: limbus.y, source: 'limbus_center_eye_frame' };
    var tx = Number(pose.temporalDecMm);
    var dy = Number(pose.decYmm);
    if (Number.isFinite(tx) && Number.isFinite(dy)) {
      return { x: tx, y: dy, source: pose.positionSource || 'pose_temporalDec_decY' };
    }
    var pupil = _projectChordToXY(pose);
    if (pupil) return { x: pupil.cx, y: pupil.cy, source: 'fallback_pupil_chord_not_limbus' };
    return null;
  }

  function _ringNormalToTiltHV(normal) {
    if (!normal || !Number.isFinite(+normal.x) || !Number.isFinite(+normal.y) || !Number.isFinite(+normal.z) || Math.abs(+normal.z) < 1e-9) return null;
    return {
      h: Math.atan2(+normal.x, +normal.z) * 180 / Math.PI,
      v: Math.atan2(+normal.y, +normal.z) * 180 / Math.PI,
      source: 'limbus_ring_plane_normal'
    };
  }

  function _ringGradientAxisToTiltHV(alphaDeg, axisDeg) {
    var a = Number(alphaDeg), th = Number(axisDeg);
    if (!Number.isFinite(a) || !Number.isFinite(th)) return null;
    var r = th * Math.PI / 180;
    // pupillaryAxis R151 exposes alpha_axis_deg as a plane-gradient / rise
    // direction. The lateral direction of the plane normal is 180° opposite.
    return {
      h: -a * Math.cos(r),
      v: -a * Math.sin(r),
      source: 'limbus_ring_plane_gradient_to_normal'
    };
  }

  function _resolveIolTiltEye(pose, pupilXY) {
    // R151g — active pose first. κ/custom/population/biometric H/V components
    // are the clinical pose contract. ringTilt is retained only as a fallback
    // for older stores that do not expose temporalTiltDeg/verticalTiltDeg.
    var tH = Number(pose && pose.temporalTiltDeg);
    var tV = Number(pose && pose.verticalTiltDeg);
    if (Number.isFinite(tH) || Number.isFinite(tV)) {
      return { h: Number.isFinite(tH) ? tH : 0, v: Number.isFinite(tV) ? tV : 0,
               source: (pose && pose.tiltSource) || 'pupillary_axis_kappa_components' };
    }

    var ringTilt = _ringNormalToTiltHV(pose && (pose.ringTiltNormal_eye || pose.limbusRingNormal_eye));
    if (!ringTilt && pose && Number.isFinite(+pose.ringTiltAlpha_deg) && Number.isFinite(+pose.ringTiltAxis_deg)) {
      ringTilt = _ringGradientAxisToTiltHV(+pose.ringTiltAlpha_deg, +pose.ringTiltAxis_deg);
    }
    if (ringTilt) return ringTilt;

    // Fallback spherical estimate when older stores do not expose the
    // decomposed κ components. This is secondary and is labelled as such.
    var xy = pupilXY || _projectChordToXY(pose);
    if (!xy) return null;
    var rCornea = Number.isFinite(pose && pose.R_used_mm) ? pose.R_used_mm : 7.8;
    var acd     = Number.isFinite(pose && pose.ACD_used_mm) ? pose.ACD_used_mm
                : (Number.isFinite(pose && pose.ACD_mm) ? pose.ACD_mm
                : (Number.isFinite(pose && pose.ELP_mm) ? pose.ELP_mm : NaN));
    var denom   = (Number.isFinite(acd) && acd > 0 && acd < rCornea - 0.25)
                  ? (rCornea - acd) : rCornea;
    var chord   = Math.hypot(xy.cx || xy.x || 0, xy.cy || xy.y || 0);
    var tiltMag = Math.atan(chord / denom) * 180 / Math.PI;
    return {
      h: tiltMag * (chord > 1e-9 ? (xy.cx || xy.x || 0) / chord : 0),
      v: tiltMag * (chord > 1e-9 ? (xy.cy || xy.y || 0) / chord : 0),
      source: 'fallback_chord_over_R_minus_ACD'
    };
  }

  // -------------------------------------------------------------------
  // (B) Pupil aperture offset — consumed by every runtime optical caller.
  // -------------------------------------------------------------------
  function getR122PupilApertureOffset() {
    if (!_toggleOn(TOGGLE_APERTURE, true)) return null;
    var pose = _getPose();
    var off = _resolvePupilApertureOffset(pose);
    if (!off) return null;
    // CRITICAL R123/R151g: buildPupilGrid()/corneal sampling consume RAW-GRID
    // coordinates, not eye-frame temporal-normalised coordinates. For OD,
    // this is the difference between sampling the real pupil and sampling the
    // mirrored side of the cornea.
    return off;
  }

  // -------------------------------------------------------------------
  // (A) Auto-propagate Pentacam pose → Phys Pose Custom fields.
  // -------------------------------------------------------------------
  function _setInputValue(id, value, opts) {
    if (typeof document === 'undefined') return false;
    var el = document.getElementById(id);
    if (!el) return false;
    var current = _parseNumber(el.value);
    var target  = Number(value);
    if (!Number.isFinite(target)) return false;
    // Respect the user's manual override: don't clobber a value that the
    // user has explicitly modified more than 0.05 mm / 0.5° away from what
    // the previous auto-push had written. The "lastAutoValue" marker keeps
    // track of what we wrote last so we can tell user-edits from our edits.
    var tol = (opts && Number.isFinite(opts.tolerance)) ? opts.tolerance : 0.05;
    var marker = '__r122AutoValue';
    var lastAuto = el[marker];
    if (Number.isFinite(current) && Number.isFinite(lastAuto)
        && Math.abs(current - lastAuto) > tol) {
      return false;  // user changed it manually — leave it alone
    }
    el.value = target.toFixed((opts && Number.isFinite(opts.digits)) ? opts.digits : 3);
    el[marker] = _parseNumber(el.value);
    // Fire change event so downstream listeners (simulation refresh) react.
    try { el.dispatchEvent(new Event('change', { bubbles: true })); } catch (e) {}
    return true;
  }

  function _setCheckbox(id, checked) {
    if (typeof document === 'undefined') return false;
    var el = document.getElementById(id);
    if (!el) return false;
    if (el.checked === checked) return false;
    el.checked = checked;
    try { el.dispatchEvent(new Event('change', { bubbles: true })); } catch (e) {}
    return true;
  }

  function _setSelectValue(id, value) {
    if (typeof document === 'undefined') return false;
    var el = document.getElementById(id);
    if (!el) return false;
    if (el.value === value) return false;
    el.value = value;
    try { el.dispatchEvent(new Event('change', { bubbles: true })); } catch (e) {}
    return true;
  }

  function _getSelectValue(id) {
    if (typeof document === 'undefined') return '';
    var el = document.getElementById(id);
    return el && typeof el.value === 'string' ? el.value : '';
  }

  function _isKnownPoseMode(v) {
    v = String(v || '').toLowerCase();
    return v === 'pentacam' || v === 'patient' || v === 'custom' || v === 'population' || v === 'average' || v === 'biometric';
  }

  function _forcePentacamModeRequested(opts) {
    return !!(opts && (opts.forceMode === true || opts.forcePentacamMode === true));
  }

  function applyPentacamPoseToPhysPose(opts) {
    opts = opts || {};
    if (!_toggleOn(TOGGLE_AUTOPUSH, true)) {
      return { ok: false, reason: 'toggle off' };
    }
    var pose = _getPose();
    if (!pose) return { ok: false, reason: 'no pose' };

    var pupilXY = _projectChordToXY(pose);
    var dec = _resolveIolDecentrationEye(pose);
    if (!dec) return { ok: false, reason: 'no IOL decentration source' };
    var tilt = _resolveIolTiltEye(pose, pupilXY);
    if (!tilt) return { ok: false, reason: 'no IOL tilt source' };

    // CRITICAL R123: the pupil aperture and the IOL/capsular-bag pose are
    // distinct anatomical objects. The aperture is centred on P (pupil); the
    // IOL baseline is centred on the limbus/bag centre when available. Do not
    // write chord-α into cfgPhysCustDecX/Y unless limbus geometry is absent.
    var changed = false;
    changed |= _setInputValue('cfgPhysCustDecX', dec.x,    { digits: 3, tolerance: 0.05 });
    changed |= _setInputValue('cfgPhysCustDecY', dec.y,    { digits: 3, tolerance: 0.05 });
    changed |= _setInputValue('cfgPhysCustTiltH', tilt.h,  { digits: 2, tolerance: 0.5 });
    changed |= _setInputValue('cfgPhysCustTiltV', tilt.v,  { digits: 2, tolerance: 0.5 });
    // R127 — Make sure Phys Pose is enabled, but do NOT silently clobber
    // the user's selected pose mode during routine refreshes.  Pentacam data
    // are always mirrored into the Custom fields for transparency; they are
    // actually consumed by getEffectivePose() only when the active mode is
    // 'pentacam' / patient-specific.  The UI toggle may explicitly request
    // forceMode=true when the clinician re-arms automatic Pentacam pose.
    changed |= _setCheckbox('cfgPhysPoseEnable', true);
    var modeBefore = _getSelectValue('cfgPhysPoseMode');
    var forceMode = _forcePentacamModeRequested(opts) || !_isKnownPoseMode(modeBefore);
    if (forceMode) changed |= _setSelectValue('cfgPhysPoseMode', 'pentacam');
    var modeAfter = _getSelectValue('cfgPhysPoseMode') || modeBefore;

    return {
      ok: true, changed: !!changed,
      decXmm: dec.x, decYmm: dec.y,
      tiltHdeg: tilt.h, tiltVdeg: tilt.v,
      pupilDecXmm: pupilXY ? pupilXY.cx : NaN,
      pupilDecYmm: pupilXY ? pupilXY.cy : NaN,
      decentrationSource: dec.source,
      tiltSource: tilt.source,
      modeBefore: modeBefore,
      modeAfter: modeAfter,
      modeForced: !!forceMode,
      source: 'pentacam_pose_to_phys_custom_r127'
    };
  }

  // -------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------
  var api = {
    getR122PupilApertureOffset: getR122PupilApertureOffset,
    applyPentacamPoseToPhysPose: applyPentacamPoseToPhysPose,
    // Test handles
    _projectChordToXY: _projectChordToXY,
    _resolvePupilApertureOffset: _resolvePupilApertureOffset,
    _resolveIolDecentrationEye: _resolveIolDecentrationEye,
    _resolveIolTiltEye: _resolveIolTiltEye,
    _ringGradientAxisToTiltHV: _ringGradientAxisToTiltHV,
    _eyeXToGridX: _eyeXToGridX,
    _getSelectValue: _getSelectValue,
    _forcePentacamModeRequested: _forcePentacamModeRequested,
    _toggleOn: _toggleOn
  };

  if (typeof window !== 'undefined') {
    window.getR122PupilApertureOffset  = getR122PupilApertureOffset;
    window.applyPentacamPoseToPhysPose = applyPentacamPoseToPhysPose;
    window.r122PoseIntegration         = api;
  }
  if (typeof globalThis !== 'undefined') {
    globalThis.getR122PupilApertureOffset  = getR122PupilApertureOffset;
    globalThis.applyPentacamPoseToPhysPose = applyPentacamPoseToPhysPose;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();
