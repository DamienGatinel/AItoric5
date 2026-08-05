// src/support/poseResolver.js
//
// R247 (POSE-DEDUP, 2026-06-08) — Single source-of-truth FAÇADE over the
// 3 concurrent pose APIs that already exist in the codebase. This module
// does NOT change numerical behaviour anywhere; it only exposes 4 named
// entry points that delegate to the underlying APIs.
//
// Migration of callsites and deprecation of the legacy APIs is OUT OF SCOPE
// for this commit; they remain the active implementations.
//
// Underlying APIs being wrapped (R186 §3.3 + R179 §8.1 audit inventory):
//
//   (1) getPentacamPoseFromStore()                — src/analysis/distanceRobustness.js:404
//         Reads APP.appState.pentacam.elevation.{pupillaryAxis,limbusGeometry}
//         and biometry. Returns a "Pentacam pose" object in EYE-FRAME
//         (clinical N/T/S/I, +X temporal, +Y superior, mm). Used by
//         distanceRobustness, corneaVisualization (Anterior Segment / Eye
//         Globe 3D), refreshPentacamPoseStatus, support/iolPose.js,
//         support/poseIntegration.js.
//
//   (2) getEffectivePose(delta)                   — src/analysis/distanceRobustness.js:947
//       _pentacamPoseToRaw(pose)                  — src/support/iolPose.js:173
//       getEffectivePoseFromUI(input)             — src/support/iolPose.js:222
//         Returns the IOL pose in RAW-GRID coordinates (Plotly / topographer
//         matrix; OD: +X = patient-left, OD X-flip already applied per R151d).
//         getEffectivePose = clamp(baseline + delta) — used by bench.js,
//         hoaImpact.js, toricBenefit.js, iolPositionDistance.js,
//         toricOptimizerTab.js. getEffectivePoseFromUI = read from physPose
//         UI widgets (custom / pentacam / population / biometric), returns a
//         raw-grid pose. _pentacamPoseToRaw bridges eye-frame → raw-grid.
//
//   (3) getR122PupilApertureOffset()              — src/support/poseIntegration.js:217
//         Returns { cx, cy } (mm) of the pupil aperture in RAW-GRID
//         coordinates, suitable for buildPupilGrid(diam, N, offset). Reads
//         the same Pentacam pose; signFlippedForOD baked in.
//
// FRAME CONVENTION SUMMARY (per R151c + R151d + R164b):
//   • Eye-frame  : +X = temporal,           +Y = superior,         OD/OS independent
//   • Raw-grid   : +X = topographer image right (patient-left for OD),
//                  +Y = superior,           OD has X sign flipped vs eye-frame
//                  → for OD: rawX = -eyeX ; for OS: rawX = +eyeX
//
// IMPORTANT — Do NOT recompute anything here. If you need a new computed
// quantity, add it to the underlying API and re-expose it through this
// façade, never inline the math.

(function () {
  'use strict';

  // ---------------------------------------------------------------------
  // Internal helpers — keep these tiny; all real logic lives in the
  // delegated implementations.
  // ---------------------------------------------------------------------
  function _canonicalEyeSide(side) {
    var s = (side == null) ? '' : String(side).trim().toUpperCase();
    if (s === 'OD' || s === 'R' || s === 'RIGHT' || s === 'RE') return 'OD';
    if (s === 'OS' || s === 'OG' || s === 'L' || s === 'LEFT' || s === 'LE') return 'OS';
    return null;
  }

  function _eyeSideFromStore(store) {
    try {
      return _canonicalEyeSide(store && store.eyeSide)
          || _canonicalEyeSide(store && store.elevation && store.elevation.eyeSide)
          || _canonicalEyeSide(store && store.elevation && store.elevation.pupillaryAxis
                                && store.elevation.pupillaryAxis.eyeSide);
    } catch (_) { return null; }
  }

  function _storeReady(store) {
    if (!store) return false;
    try {
      var elev = store.elevation;
      if (!elev) return false;
      if (!elev.pupillaryAxis || !elev.pupillaryAxis.ok) return false;
      return true;
    } catch (_) { return false; }
  }

  function _num(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
    var s = String(v == null ? '' : v).trim();
    if (s.indexOf(',') >= 0 && s.indexOf('.') < 0) s = s.replace(',', '.');
    var n = parseFloat(s);
    return Number.isFinite(n) ? n : NaN;
  }

  // ---------------------------------------------------------------------
  // (1) Eye-frame pose façade
  // ---------------------------------------------------------------------
  /**
   * resolvePatientPoseEyeFrame(store, opts)
   *
   * Returns the patient pose in EYE-FRAME coordinates (mm relative to the
   * corneal vertex V, with clinical N/T/S/I convention per R151c:
   * +X = temporal, +Y = superior). Strictly façades getPentacamPoseFromStore().
   *
   * @param {object} store  Usually APP.appState.pentacam. May be null/undefined.
   * @param {object} [opts] {
   *     source: 'pentacam' | 'biconic' | 'auto'  (TODO — currently always
   *             'pentacam'; biconic/auto branching is not yet wired; the
   *             underlying getPentacamPoseFromStore only ever reads the
   *             Pentacam path),
   *     includeSIA: boolean                       (TODO — SIA composition is
   *             applied downstream by composeIOLPose, not by the underlying
   *             API; this façade currently never adds SIA)
   * }
   *
   * @returns {{
   *   chord_alpha_mm: number,       // chord α (vertex → pupil centre), mm, eye-frame
   *   chord_mu_mm:    number,       // chord μ (limbus offset), mm, eye-frame
   *   kappa_deg:      number,       // angle κ magnitude, degrees
   *   axis_pupil_deg: number,       // κ axis (pupillary-axis projection), degrees
   *   limbus_center_mm: { x:number, y:number },  // eye-frame, mm
   *   limbus_R_mm:    number,       // limbus radius, mm
   *   limbus_ring_tilt_deg: number, // |α| of fitted limbus ring plane, degrees
   *   limbus_ring_axis_deg: number, // axis of fitted limbus ring plane, degrees
   *   eyeSide: 'OD'|'OS'|null
   * } | null}
   *
   * Returns null if the store is not ready (no cornea or pupillaryAxis.ok=false)
   * or if the delegate throws.
   *
   * Source of truth : src/analysis/distanceRobustness.js → getPentacamPoseFromStore()
   */
  function resolvePatientPoseEyeFrame(store, opts) {
    /* eslint no-unused-vars: "off" */
    opts = opts || {};
    try {
      if (!_storeReady(store)) return null;
      var fn = (typeof getPentacamPoseFromStore === 'function')
        ? getPentacamPoseFromStore
        : (typeof window !== 'undefined' ? window.getPentacamPoseFromStore : null);
      if (typeof fn !== 'function') return null;
      var p = fn();
      if (!p || p.ok === false) return null;
      var lc = (p.limbusCenter_eye_mm && Number.isFinite(p.limbusCenter_eye_mm.x))
                ? { x: _num(p.limbusCenter_eye_mm.x), y: _num(p.limbusCenter_eye_mm.y) }
                : { x: NaN, y: NaN };
      // Eye-frame H/V components recombined into magnitude/axis. ring_tilt
      // diagnostics may be null when the fit failed — we surface that as NaN.
      var ringMag = (Number.isFinite(p.ringTiltAlpha_deg))
                      ? _num(p.ringTiltAlpha_deg)
                      : Math.hypot(_num(p.temporalTiltDeg) || 0, _num(p.verticalTiltDeg) || 0);
      var ringAxis = Number.isFinite(p.ringTiltAxis_deg) ? _num(p.ringTiltAxis_deg) : NaN;
      return {
        chord_alpha_mm:        _num(p.chord_mm),
        chord_mu_mm:           _num(p.limbusOffsetChord_mm),
        kappa_deg:             _num(p.kappa_deg),
        axis_pupil_deg:        _num(p.kappa_axis_deg),
        limbus_center_mm:      lc,
        limbus_R_mm:           _num(p.limbusRadius_mm),
        limbus_ring_tilt_deg:  ringMag,
        limbus_ring_axis_deg:  ringAxis,
        eyeSide: _canonicalEyeSide(p.eyeSide) || _eyeSideFromStore(store) || null
      };
    } catch (e) {
      try {
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[poseResolver R247] resolvePatientPoseEyeFrame delegate threw :', e && e.message);
        }
      } catch (_) {}
      return null;
    }
  }

  // ---------------------------------------------------------------------
  // (2) Raw-grid pose façade
  // ---------------------------------------------------------------------
  /**
   * resolvePatientPoseRawGrid(store, opts)
   *
   * Returns the patient pose in RAW-GRID coordinates (Plotly / topographer
   * matrix frame; OD X-flip already applied per R151d).
   *
   * @param {object} store  Usually APP.appState.pentacam.
   * @param {object} [opts] {
   *     source: 'pentacam' | 'biconic' | 'auto',  // TODO — see (1)
   *     includeSIA: boolean                       // TODO — see (1)
   * }
   *
   * @returns {{
   *   decXmm: number,    // raw-grid decentration X, mm
   *   decYmm: number,    // raw-grid decentration Y, mm
   *   tiltXdeg: number,  // vertical (superior-inferior) tilt, deg
   *   tiltYdeg: number,  // horizontal (naso-temporal raw-grid) tilt, deg
   *   rotDeg:   number,  // in-plane rotation, deg
   *   eyeSide: 'OD'|'OS'|null
   * } | null}
   *
   * Source of truth : src/support/iolPose.js → _pentacamPoseToRaw() consumed
   * via getEffectivePoseFromUI('pentacam') / via the same Pentacam pose pulled
   * from getPentacamPoseFromStore(). Identical numerics to the existing flow.
   *
   * Implementation note : _pentacamPoseToRaw is a closure-private helper, so
   * we replicate the eye-frame→raw-grid sign convention here using only
   * documented public values (no new math, just the same R151d sign flip):
   *   • OD : rawX = -eyeX, rawY = +eyeY  (and tiltY swaps sign vs eye-frame
   *           temporal tilt, tiltX = -eye-frame vertical tilt, per the
   *           iolPose contract)
   *   • OS : rawX = +eyeX                (identity)
   */
  function resolvePatientPoseRawGrid(store, opts) {
    /* eslint no-unused-vars: "off" */
    opts = opts || {};
    try {
      if (!_storeReady(store)) return null;
      // Mirror the same delegation chain used by getEffectivePoseFromUI when
      // mode === 'pentacam': call getPentacamPoseFromStore(), then convert
      // to raw-grid via the eye-frame sign contract used by _pentacamPoseToRaw.
      var fn = (typeof getPentacamPoseFromStore === 'function')
        ? getPentacamPoseFromStore
        : (typeof window !== 'undefined' ? window.getPentacamPoseFromStore : null);
      if (typeof fn !== 'function') return null;
      var p = fn();
      if (!p || p.ok === false) return null;
      var side = _canonicalEyeSide(p.eyeSide) || _eyeSideFromStore(store);
      // R274 audit: do not assume OD when laterality is unavailable.
      // Unknown side preserves the eye-frame sign rather than silently applying
      // the OD mirror; explicit OD/OS continue to use the R151d convention.
      var sx = (side === 'OD') ? -1 : +1;  // R151d: OD raw-X is temporal-flipped
      // Eye-frame H/V tilt components (temporal-positive H, superior-positive V)
      // come from getPentacamPoseFromStore(); convert exactly as
      // _pentacamPoseToRaw() does: tiltXdeg = -tiltV, tiltYdeg = sx * tiltH.
      var decXeye = _num(p.limbusCenter_eye_mm && p.limbusCenter_eye_mm.x);
      var decYeye = _num(p.limbusCenter_eye_mm && p.limbusCenter_eye_mm.y);
      if (!Number.isFinite(decXeye)) decXeye = _num(p.temporalDecMm);
      if (!Number.isFinite(decYeye)) decYeye = _num(p.decYmm);
      var tiltH = _num(p.temporalTiltDeg);
      var tiltV = _num(p.verticalTiltDeg);
      var raw = {
        decXmm:   sx * (Number.isFinite(decXeye) ? decXeye : 0),
        decYmm:   Number.isFinite(decYeye) ? decYeye : 0,
        tiltXdeg: -(Number.isFinite(tiltV) ? tiltV : 0),
        tiltYdeg: sx * (Number.isFinite(tiltH) ? tiltH : 0),
        rotDeg:   0,
        eyeSide:  side
      };
      // If normaliseIOLPose() is available, normalise to canonical shape so
      // sampleImplant()/buildIOLPoseMatrix() get the exact contract they expect.
      if (typeof normaliseIOLPose === 'function') {
        var n = normaliseIOLPose(raw);
        n.eyeSide = side;
        return n;
      }
      return raw;
    } catch (e) {
      try {
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[poseResolver R247] resolvePatientPoseRawGrid delegate threw :', e && e.message);
        }
      } catch (_) {}
      return null;
    }
  }

  // ---------------------------------------------------------------------
  // (3) Pupil aperture offset (raw-grid) façade
  // ---------------------------------------------------------------------
  /**
   * resolvePatientPosePupilApertureRawGrid(store, opts)
   *
   * Returns the pupil aperture offset (centre of the aperture used by
   * buildPupilGrid) in RAW-GRID coordinates. This is the R122 contract.
   *
   * @param {object} store  Usually APP.appState.pentacam. Currently unused
   *                        by the delegate, which reads the pose itself —
   *                        passed for API symmetry only.
   * @param {object} [opts] {
   *     source: 'pentacam' | 'biconic' | 'auto',  // TODO — see (1); the
   *             delegate currently only consumes the Pentacam pose.
   *     includeSIA: boolean                       // TODO — not applicable
   *             to the pupil aperture offset itself.
   * }
   *
   * @returns {{ dx_mm: number, dy_mm: number } | null}
   *
   * Source of truth : src/support/poseIntegration.js → getR122PupilApertureOffset()
   * (returns { cx, cy, ...diagnostics }; we re-expose as dx_mm/dy_mm).
   */
  function resolvePatientPosePupilApertureRawGrid(store, opts) {
    /* eslint no-unused-vars: "off" */
    opts = opts || {};
    try {
      if (!_storeReady(store)) return null;
      var fn = (typeof getR122PupilApertureOffset === 'function')
        ? getR122PupilApertureOffset
        : (typeof window !== 'undefined' ? window.getR122PupilApertureOffset : null);
      if (typeof fn !== 'function') return null;
      var off = fn();
      if (!off) return null;
      var dx = _num(off.cx);
      var dy = _num(off.cy);
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
      return { dx_mm: dx, dy_mm: dy };
    } catch (e) {
      try {
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[poseResolver R247] resolvePatientPosePupilApertureRawGrid delegate threw :', e && e.message);
        }
      } catch (_) {}
      return null;
    }
  }

  // ---------------------------------------------------------------------
  // (4) Optical IOL phase-plane façade
  // ---------------------------------------------------------------------
  /**
   * resolvePatientPosePhysicalIOLPlane(store, opts)
   *
   * Returns the optical IOL phase-plane parameters at ELP (R148-style: the plane
   * is parallel to the fitted limbus ring when the ring tilt is valid, with
   * decentration coming from the limbus/bag centre).
   *
   * @param {object} store  Usually APP.appState.pentacam.
   * @param {object} [opts] {
   *     source: 'pentacam' | 'biconic' | 'auto',  // TODO — see (1)
   *     includeSIA: boolean                       // TODO — SIA enters via
   *             composeIOLPose downstream; not added here.
   * }
   *
   * @returns {{
   *   z_mm:           number,   // optical ELP from anterior corneal vertex, mm
   *   tilt_alpha_deg: number,   // |tilt| magnitude of the IOL plane normal, deg
   *   tilt_axis_deg:  number,   // axis (rise direction) of the tilted plane, deg
   *   decentration_mm: { x: number, y: number }  // eye-frame, mm
   * } | null}
   *
   * Source of truth : composes outputs from
   *   • getPentacamPoseFromStore() — ELP_mm, limbusCenter_eye_mm,
   *                                  ringTiltAlpha_deg / ringTiltAxis_deg
   *                                  (R148, R164b)
   */
  function resolvePatientPosePhysicalIOLPlane(store, opts) {
    /* eslint no-unused-vars: "off" */
    opts = opts || {};
    try {
      if (!_storeReady(store)) return null;
      var fn = (typeof getPentacamPoseFromStore === 'function')
        ? getPentacamPoseFromStore
        : (typeof window !== 'undefined' ? window.getPentacamPoseFromStore : null);
      if (typeof fn !== 'function') return null;
      var p = fn();
      if (!p || p.ok === false) return null;
      var dx = _num(p.limbusCenter_eye_mm && p.limbusCenter_eye_mm.x);
      var dy = _num(p.limbusCenter_eye_mm && p.limbusCenter_eye_mm.y);
      if (!Number.isFinite(dx)) dx = _num(p.temporalDecMm);
      if (!Number.isFinite(dy)) dy = _num(p.decYmm);
      // tilt magnitude/axis — prefer the limbus ring plane (R148/R164b);
      // fall back to the H/V components from getPentacamPoseFromStore().
      var alpha = _num(p.ringTiltAlpha_deg);
      var axis  = _num(p.ringTiltAxis_deg);
      if (!Number.isFinite(alpha) || !Number.isFinite(axis)) {
        var th = _num(p.temporalTiltDeg) || 0;
        var tv = _num(p.verticalTiltDeg) || 0;
        alpha = Math.hypot(th, tv);
        axis  = Math.atan2(tv, th) * 180 / Math.PI;
      }
      return {
        z_mm:            _num(p.ELP_mm),
        z_convention:    'optical_principal_plane_from_anterior_corneal_vertex',
        tilt_alpha_deg:  alpha,
        tilt_axis_deg:   axis,
        decentration_mm: {
          x: Number.isFinite(dx) ? dx : 0,
          y: Number.isFinite(dy) ? dy : 0
        }
      };
    } catch (e) {
      try {
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[poseResolver R247] resolvePatientPosePhysicalIOLPlane delegate threw :', e && e.message);
        }
      } catch (_) {}
      return null;
    }
  }

  // ---------------------------------------------------------------------
  // (5) IOL pose for simulation façade — R248 (POSE-DEDUP phase 3a, 2026-06-08)
  // ---------------------------------------------------------------------
  /**
   * resolveIolPoseForSimulation(store, delta, opts)
   *
   * Returns the canonical raw-grid IOL pose used directly by the numerical
   * pipeline (sampleImplant / simulateResidualCase / buildIOLPoseMatrix).
   *
   * Delegates to distanceRobustness.js:getEffectivePose(delta).
   * Returns the canonical raw-grid IOL pose AFTER baseline composition
   * + R216a IOL-only bench short-circuit (returns zeroPose() when
   * APP.appState.pentacam.metadata.iolBench === true) + R74 clinical
   * clamp (|tilt| ≤ maxTotalTiltDeg).
   *
   * Use this when feeding the pose into sampleImplant() /
   * simulateResidualCase() / buildIOLPoseMatrix() etc.
   *
   * @param {object}  store  Usually APP.appState.pentacam. Unused by the
   *                         delegate itself (it reads APP globals) but
   *                         kept for API symmetry with the other 4 façades.
   * @param {object}  delta  The selectedSimPose perturbation, or null to
   *                         use the canonical baseline only. Same shape
   *                         as zeroPose() : { decXmm, decYmm, rotDeg,
   *                         tiltXdeg, tiltYdeg }.
   * @param {object} [opts]  Currently {}. Reserved for future expansion :
   *     {
   *       skipClamp:    boolean  // TODO — bypass the R74 maxTotalTiltDeg clamp
   *       skipBench:    boolean  // TODO — bypass the R216a IOL-only short-circuit
   *       siaOverride:  object   // TODO — composeIOLPose SIA composition hook
   *     }
   *
   * @returns {{
   *   decXmm: number, decYmm: number,
   *   tiltXdeg: number, tiltYdeg: number, rotDeg: number
   * } | null}
   *
   * Returns null only if the delegate throws (the delegate itself never
   * returns null — falls through to clampPoseToClinicalRange(zeroPose())).
   *
   * Source of truth : src/analysis/distanceRobustness.js → getEffectivePose()
   */
  function resolveIolPoseForSimulation(store, delta, opts) {
    /* eslint no-unused-vars: "off" */
    opts = opts || {};
    try {
      var fn = (typeof getEffectivePose === 'function')
        ? getEffectivePose
        : (typeof window !== 'undefined' ? window.getEffectivePose : null);
      if (typeof fn !== 'function') return null;
      // Pass delta through verbatim — getEffectivePose treats null/undefined
      // as zeroPose() internally.
      return fn(delta || null);
    } catch (e) {
      try {
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[poseResolver R248] resolveIolPoseForSimulation delegate threw :', e && e.message);
        }
      } catch (_) {}
      return null;
    }
  }

  // ---------------------------------------------------------------------
  // Public API — global (browser) + CommonJS (Node tests). Mirrors the
  // pattern used by src/support/iolPose.js.
  // ---------------------------------------------------------------------
  var api = {
    resolvePatientPoseEyeFrame:                  resolvePatientPoseEyeFrame,
    resolvePatientPoseRawGrid:                   resolvePatientPoseRawGrid,
    resolvePatientPosePupilApertureRawGrid:      resolvePatientPosePupilApertureRawGrid,
    resolvePatientPosePhysicalIOLPlane:          resolvePatientPosePhysicalIOLPlane,
    // R248 (POSE-DEDUP phase 3a, 2026-06-08) — 5th façade : IOL pose for simulation.
    resolveIolPoseForSimulation:                 resolveIolPoseForSimulation,
    _R247_MARK: 'R247 (POSE-DEDUP, 2026-06-08)',
    _R248_MARK: 'R248 (POSE-DEDUP phase 3a, 2026-06-08)'
  };

  if (typeof window !== 'undefined') {
    window.PoseResolver = api;
  }
  if (typeof globalThis !== 'undefined') {
    globalThis.PoseResolver = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();
