// src/core/iolPose.js
//
// Self-contained IOL pose helpers used by sampleImplant() and by the OPD-first
// toric optimizer.  The original audit package referenced this module from
// index.html but did not include it, so sampleImplant(pose) could throw when
// tilt/decentration were requested.

(function () {
  'use strict';

  var DEG2RAD = Math.PI / 180;

  function _num(v, dflt) {
    var s = String(v == null ? '' : v).trim();
    if (s.indexOf(',') >= 0 && s.indexOf('.') < 0) s = s.replace(',', '.');
    var n = (typeof v === 'number') ? v : parseFloat(s);
    // Preserve explicit sentinel defaults such as NaN. The previous `dflt || 0`
    // collapsed NaN to zero and disabled biometric fallback tilt computation.
    return Number.isFinite(n) ? n : (arguments.length > 1 ? dflt : 0);
  }

  function _elNum(id, dflt) {
    var fallback = (arguments.length > 1) ? dflt : 0;
    if (typeof document === 'undefined') return fallback;
    var el = document.getElementById(id);
    return el ? _num(el.value, fallback) : fallback;
  }

  function _canonicalEyeSide(side) {
    var s = (side == null) ? '' : String(side).trim().toUpperCase();
    if (s === 'OD' || s === 'R' || s === 'RIGHT' || s === 'RE') return 'OD';
    if (s === 'OS' || s === 'OG' || s === 'L' || s === 'LEFT' || s === 'LE') return 'OS';
    return null;
  }

  function _loadedEyeSide() {
    try {
      var st = (typeof APP !== 'undefined' && APP.appState && APP.appState.pentacam) ? APP.appState.pentacam
             : ((typeof window !== 'undefined' && window.appState && window.appState.pentacam) ? window.appState.pentacam
             : ((typeof window !== 'undefined' && window.pentacamStore) ? window.pentacamStore : null));
      return _canonicalEyeSide(st && st.eyeSide)
          || _canonicalEyeSide(st && st.elevation && st.elevation.eyeSide)
          || _canonicalEyeSide(st && st.elevation && st.elevation.pupillaryAxis && st.elevation.pupillaryAxis.eyeSide);
    } catch (_) {}
    return null;
  }
  function _temporalSignXForSide(side) {
    side = _canonicalEyeSide(side);
    if (side === 'OD') return -1;  // raw grid −X = temporal in OD
    if (side === 'OS') return +1;  // raw grid +X = temporal in OS
    return +1;                     // unknown: keep raw sign
  }
  function _temporalSignXForEye() {
    return _temporalSignXForSide(_loadedEyeSide());
  }


  function _rotZ(v, a) {
    var c = Math.cos(a), s = Math.sin(a);
    return [c*v[0] - s*v[1], s*v[0] + c*v[1], v[2]];
  }

  function _dot(a, b) { return a[0]*b[0] + a[1]*b[1] + a[2]*b[2]; }
  function _cross(a, b) {
    return [a[1]*b[2] - a[2]*b[1], a[2]*b[0] - a[0]*b[2], a[0]*b[1] - a[1]*b[0]];
  }
  function _norm(v) {
    var m = Math.sqrt(_dot(v, v));
    return m > 1e-12 ? [v[0]/m, v[1]/m, v[2]/m] : [0, 0, 1];
  }
  function _sub(a, b) { return [a[0]-b[0], a[1]-b[1], a[2]-b[2]]; }
  function _mul(v, k) { return [v[0]*k, v[1]*k, v[2]*k]; }

  function normaliseIOLPose(pose) {
    pose = pose || {};
    var decX = _num(pose.decXmm != null ? pose.decXmm : pose.dx_mm, 0);
    var decY = _num(pose.decYmm != null ? pose.decYmm : pose.dy_mm, 0);
    // Canonical AIOLsci pose convention used by distanceRobustness:
    //   tiltYdeg = horizontal naso-temporal normal lean (tiltH)
    //   tiltXdeg = vertical superior-inferior normal lean (tiltV)
    var tiltX = _num(pose.tiltXdeg != null ? pose.tiltXdeg : pose.tiltVdeg, 0);
    var tiltY = _num(pose.tiltYdeg != null ? pose.tiltYdeg : pose.tiltHdeg, 0);
    var rot = _num(pose.rotDeg != null ? pose.rotDeg : (pose.inPlaneRotDeg != null ? pose.inPlaneRotDeg : pose.rotationDeg), 0);
    return { decXmm: decX, decYmm: decY, tiltXdeg: tiltX, tiltYdeg: tiltY, rotDeg: rot };
  }

  function hasNonZeroIOLPose(pose) {
    var p = normaliseIOLPose(pose);
    return Math.abs(p.decXmm) > 1e-12 || Math.abs(p.decYmm) > 1e-12 ||
           Math.abs(p.tiltXdeg) > 1e-12 || Math.abs(p.tiltYdeg) > 1e-12 ||
           Math.abs(p.rotDeg) > 1e-12;
  }

  function _finiteXY(obj) {
    return obj && Number.isFinite(_num(obj.x, NaN)) && Number.isFinite(_num(obj.y, NaN));
  }

  function _pickDefined() {
    for (var i = 0; i < arguments.length; i++) {
      if (arguments[i] != null) return arguments[i];
    }
    return undefined;
  }

  function _resolvePentacamIolDecEye(pose) {
    pose = pose || {};
    // Preferred R151/R151b source: limbus/capsular-bag centre in the clinical
    // eye-frame (+X temporal for OD and OS). This prevents accidental use of
    // raw-grid X for OS and preserves limbus-centred IOL placement.
    if (_finiteXY(pose.limbusCenter_eye_mm)) {
      return { x: _num(pose.limbusCenter_eye_mm.x, 0), y: _num(pose.limbusCenter_eye_mm.y, 0), source: 'limbusCenter_eye_mm' };
    }
    if (Number.isFinite(_num(pose.temporalDecMm, NaN)) || Number.isFinite(_num(pose.decYmm, NaN))) {
      return { x: _num(pose.temporalDecMm, 0), y: _num(pose.decYmm, 0), source: 'temporalDecMm_decYmm' };
    }
    if (Number.isFinite(_num(pose.chord_mm, NaN)) && Number.isFinite(_num(pose.kappa_axis_deg, NaN))) {
      var chord = _num(pose.chord_mm, 0);
      var a = _num(pose.kappa_axis_deg, 0) * DEG2RAD;
      return {
        x: chord * Math.cos(a),
        y: chord * Math.sin(a),
        source: 'fallback_pupil_chord_not_limbus'
      };
    }
    return { x: 0, y: 0, source: 'zero' };
  }

  function _ringNormalToTiltHV(normal) {
    if (!normal) return null;
    var nx = _num(normal.x, NaN), ny = _num(normal.y, NaN), nz = _num(normal.z, NaN);
    if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz) || Math.abs(nz) < 1e-9) return null;
    // Eye-frame normal -> clinical normal-lean components.
    // h>0 means the normal leans temporally; v>0 means it leans superiorly.
    return {
      h: Math.atan2(nx, nz) / DEG2RAD,
      v: Math.atan2(ny, nz) / DEG2RAD,
      source: 'ring_tilt.normal_eye'
    };
  }

  function _ringGradientAxisToTiltHV(alphaDeg, axisDeg) {
    alphaDeg = _num(alphaDeg, NaN);
    axisDeg = _num(axisDeg, NaN);
    if (!Number.isFinite(alphaDeg) || !Number.isFinite(axisDeg)) return null;
    var a = axisDeg * DEG2RAD;
    // alpha_axis_deg is a plane-gradient / rise direction.  The plane normal
    // leans in the opposite lateral direction.
    return {
      h: -alphaDeg * Math.cos(a),
      v: -alphaDeg * Math.sin(a),
      source: 'ring_tilt.gradient_axis_to_normal'
    };
  }

  function _resolvePentacamIolTiltEye(pose) {
    pose = pose || {};
    // R151g — Prefer the explicit clinical H/V components when present.
    // getPentacamPoseFromStore() exposes these from κ, and Custom/Population/
    // Biometric modes also use the same contract. ringTilt remains a fallback
    // diagnostic source, not an override of the active pose.
    if (Number.isFinite(_num(pose.temporalTiltDeg, NaN)) || Number.isFinite(_num(pose.verticalTiltDeg, NaN))) {
      return { h: _num(pose.temporalTiltDeg, 0), v: _num(pose.verticalTiltDeg, 0), source: pose.tiltSource || 'kappa_components' };
    }
    var rt = pose.ring_tilt || pose.ringTilt || null;
    var rtUsable = !rt || rt.ok !== false;
    var q = rtUsable && _ringNormalToTiltHV(
      (rt && (rt.normal_eye || rt.normalEye || rt.normal))
      || pose.ringTiltNormal_eye || pose.ringTiltNormalEye || pose.ringTiltNormal
    );
    if (q) return q;
    q = rtUsable && _ringGradientAxisToTiltHV(
      _pickDefined(rt && rt.alpha_deg, rt && rt.angle_deg, rt && rt.tilt_deg,
                   pose.ringTiltAlpha_deg, pose.ringTiltAngle_deg),
      _pickDefined(rt && rt.alpha_axis_deg, rt && rt.axis_deg,
                   pose.ringTiltAxis_deg, pose.ringTiltAlphaAxis_deg)
    );
    if (q) return q;
    return { h: 0, v: 0, source: 'zero' };
  }

  function _pentacamPoseToRaw(pose) {
    if (!pose || typeof pose !== 'object') return null;
    var side = _canonicalEyeSide(pose.eyeSide || pose.side) || _loadedEyeSide();
    // R274 audit: do not assume OD when laterality is unknown.  The helper
    // _temporalSignXForSide(null) deliberately preserves X rather than
    // applying a silent OD mirror; assuming OD here could flip a manually
    // selected patient-specific pose in stripped/anonymised datasets.
    var sx = _temporalSignXForSide(side);
    var dec = _resolvePentacamIolDecEye(pose);
    var tilt = _resolvePentacamIolTiltEye(pose);
    // sampleImplant() uses the raw corneal/topographer matrix grid: +X is
    // topographer image right / patient-left. Pose objects from
    // getPentacamPoseFromStore() are clinical eye-frame (+X temporal).
    // Convert clinical temporal X to raw X exactly once here.
    return normaliseIOLPose({
      decXmm:   sx * dec.x,
      decYmm:   dec.y,
      tiltXdeg: -tilt.v,
      tiltYdeg: sx * tilt.h,
      rotDeg:   0
    });
  }

  function buildIOLPoseMatrix(pose) {
    var p = normaliseIOLPose(pose);
    // Match the clinical/UI convention used by distanceRobustness:
    //   tiltH / tiltYdeg -> horizontal temporal-nasal normal component (x)
    //   tiltV / tiltXdeg -> vertical superior-inferior rotation around X;
    //                        small-angle normal.y ≈ -tiltX, matching core/iolPose.js
    // This file is loaded after src/core/iolPose.js, so this definition wins.
    var nx = Math.tan(p.tiltYdeg * DEG2RAD);
    var ny = -Math.tan(p.tiltXdeg * DEG2RAD);
    var ez = _norm([nx, ny, 1]);

    // Preserve in-plane rotation around the visual axis by projecting the
    // rotated global x-axis onto the tilted plane.
    var ex0 = _rotZ([1, 0, 0], p.rotDeg * DEG2RAD);
    var ex = _sub(ex0, _mul(ez, _dot(ex0, ez)));
    ex = _norm(ex);
    if (Math.abs(_dot(ex, ex)) < 1e-12) ex = [1, 0, 0];
    var ey = _norm(_cross(ez, ex));
    ex = _norm(_cross(ey, ez));

    return { decXmm: p.decXmm, decYmm: p.decYmm, ex: ex, ey: ey, ez: ez, pose: p };
  }

  // R153c (2026-06-07) — renamed from `getEffectivePose` to `getEffectivePoseFromUI`
  // to remove the homonymy with distanceRobustness.js → getEffectivePose, which
  // does a fundamentally different thing (applies a delta around a clinical
  // baseline). distanceRobustness loads AFTER iolPose in index.html, so the
  // legacy `window.getEffectivePose` binding from iolPose was already being
  // shadowed at runtime — this rename makes the design explicit instead of
  // accidental, and makes audit greps unambiguous.
  function getEffectivePoseFromUI(inputPose) {
    if (inputPose && typeof inputPose === 'object') return normaliseIOLPose(inputPose);
    if (typeof document === 'undefined') return normaliseIOLPose(null);

    var enabled = document.getElementById('cfgPhysPoseEnable');
    if (enabled && !enabled.checked) return normaliseIOLPose(null);
    var modeEl = document.getElementById('cfgPhysPoseMode');
    var mode = modeEl ? modeEl.value : 'population';

    if (mode === 'custom') {
      // Custom UI inputs are clinical/anatomical values:
      //   Dec X and Tilt H are temporal-positive. Convert to the raw
      //   topographer frame expected by sampleImplant() exactly once.
      var sxCust = _temporalSignXForEye();
      return normaliseIOLPose({
        tiltXdeg: -_elNum('cfgPhysCustTiltV', 0),
        tiltYdeg: sxCust * _elNum('cfgPhysCustTiltH', 0),
        decXmm:   sxCust * _elNum('cfgPhysCustDecX', 0),
        decYmm:   _elNum('cfgPhysCustDecY', 0),
        rotDeg:   0
      });
    }

    if (mode === 'pentacam' || mode === 'patient' || mode === 'patient-specific') {
      try {
        if (typeof getPentacamPoseFromStore === 'function') {
          var pp = getPentacamPoseFromStore();
          var pq = _pentacamPoseToRaw(pp);
          if (pq) return pq;
        }
      } catch (_) {}
      // If no validated Pentacam pose exists, fall through to the population
      // default instead of returning a half-populated, wrong-frame object.
    }

    if (mode === 'biometric') {
      var mu = _elNum('cfgPhysBioChordMu', 0.25);
      var pupilDec = _elNum('cfgPhysBioPupilDecMm', 0);
      var lensTilt = _elNum('cfgPhysBioLensTilt', NaN);
      if (!Number.isFinite(lensTilt)) {
        var chordAlphaMm = _elNum('cfgPhysBioChordAlpha', 0.45);
        var rCorneaMm = Math.max(1, _elNum('cfgPhysBioRcornea', 7.8));
        var acdMm = _elNum('cfgPhysBioACD', NaN);
        var denom = (Number.isFinite(acdMm) && acdMm > 0 && acdMm < rCorneaMm - 0.25)
          ? (rCorneaMm - acdMm) : rCorneaMm;
        lensTilt = Math.atan(Math.abs(chordAlphaMm) / denom) / DEG2RAD;
      }
      var maxTilt = Math.max(0, _elNum('cfgPhysMaxTiltDeg', 10));
      lensTilt = Math.max(-maxTilt, Math.min(maxTilt, lensTilt));
      var sxBio = _temporalSignXForEye();
      return normaliseIOLPose({ decXmm: sxBio * (mu - pupilDec), decYmm: 0, tiltXdeg: 0, tiltYdeg: sxBio * lensTilt, rotDeg: 0 });
    }

    // Population default: temporal decentration and temporal posterior lean.
    // R74: output pose is in the raw corneal-grid frame used by sampleImplant().
    var sxPop = _temporalSignXForEye();
    return normaliseIOLPose({
      decXmm:   sxPop * _elNum('cfgPhysTemporalDecMm', 0.25),
      decYmm:   0,
      tiltXdeg: 0,
      tiltYdeg: sxPop * _elNum('cfgPhysAlphaDeg', 5.0),
      rotDeg:   0
    });
  }

  if (typeof window !== 'undefined') {
    window.normaliseIOLPose = normaliseIOLPose;
    window.normalizeIOLPose = normaliseIOLPose;
    window.hasNonZeroIOLPose = hasNonZeroIOLPose;
    window.buildIOLPoseMatrix = buildIOLPoseMatrix;
    // R153c — expose under the explicit name. Do NOT alias to window.getEffectivePose
    // anymore: distanceRobustness.js owns that global and applies the baseline+delta
    // contract; conflating the two created a dead binding here.
    window.getEffectivePoseFromUI = getEffectivePoseFromUI;
  }
  if (typeof globalThis !== 'undefined') {
    globalThis.normaliseIOLPose = normaliseIOLPose;
    globalThis.normalizeIOLPose = normaliseIOLPose;
    globalThis.hasNonZeroIOLPose = hasNonZeroIOLPose;
    globalThis.buildIOLPoseMatrix = buildIOLPoseMatrix;
    globalThis.getEffectivePoseFromUI = getEffectivePoseFromUI;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { normaliseIOLPose: normaliseIOLPose, normalizeIOLPose: normaliseIOLPose,
      hasNonZeroIOLPose: hasNonZeroIOLPose, buildIOLPoseMatrix: buildIOLPoseMatrix,
      getEffectivePoseFromUI: getEffectivePoseFromUI };
  }
})();
