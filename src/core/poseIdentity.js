'use strict';
// ============================================================================
//  poseIdentity.js — P0-5 (R286): prove that two runs used the SAME IOL pose
//  before any of their results are compared.
//
//  Why this exists. The legacy path and the v1 path are compared constantly:
//  in the Toric Optimizer shadow mode, in the audit harnesses, in the reports.
//  Every one of those comparisons is meaningless if the two runs did not place
//  the implant identically. A 0.2 mm decentration or a 1° rotation difference
//  produces a cylinder difference of the same order as the effect being
//  measured — and nothing, today, says so.
//
//  This module answers ONE question: are these two poses the same? It never
//  computes a pose, never repairs one, and never chooses between two. A missing
//  field is a REFUSAL, not a zero: the whole point is to catch the case where
//  one path silently defaulted while the other did not.
//
//  Seven quantities are compared, exactly the list required by P0-5:
//      ELP · tilt (X, Y) · decentration (X, Y) · rotation · IOL centre ·
//      laterality · poseId
//
//  Pure computation. No DOM, no kernel dependency. Shared verbatim between
//  AIOLsci, AItoric and AIOLab.
// ============================================================================
(function () {

  var CONTRACT = 'R286_pose_identity_v1';

  // Tolerances are NOT fitted: they are the resolution below which the two
  // paths cannot be distinguished anyway, given a typical 128-node grid over a
  // 5 mm pupil (pitch ≈ 39 µm) and a pose stored in degrees.
  var DEFAULT_TOL = {
    ELP_mm: 1e-6,
    dec_mm: 1e-6,
    rot_deg: 1e-6,
    tilt_deg: 1e-6,
    center_mm: 1e-6
  };

  function _f(v) {
    if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return NaN;
    return Number.isFinite(+v) ? +v : NaN;
  }
  function _eyeSide(v) {
    var s = String(v == null ? '' : v).trim().toUpperCase();
    if (/^(OD|R|RE|RIGHT|DROIT|RECHTS)$/.test(s)) return 'OD';
    if (/^(OS|OG|L|LE|LEFT|GAUCHE|LINKS)$/.test(s)) return 'OS';
    return null;
  }

  // ---- canonical descriptor -----------------------------------------------
  // Accepts either a raw cfg/biometry-like object or an already-built pose.
  // Every field that could not be resolved stays null and is reported in
  // `missing`; nothing is defaulted to zero.
  function describePose(src) {
    src = src || {};
    var bio = src.biometry || {};
    var pose = src.physicalIOLPose || src.iolPose || src.pose || src;
    var phys = src.physicalIOLPlane || bio.physicalIOLPlane || {};

    var d = {
      contract: CONTRACT,
      ELP_mm: null, ELPSource: null,
      decXmm: null, decYmm: null, rotDeg: null, tiltXdeg: null, tiltYdeg: null,
      centerXmm: null, centerYmm: null,
      eyeSide: null, poseId: null, poseMode: null,
      missing: []
    };

    var elp = _f(src.ELP_mm);
    if (!Number.isFinite(elp)) elp = _f(phys.E_mm);
    if (!Number.isFinite(elp)) elp = _f(phys.ELP_mm);
    if (!Number.isFinite(elp)) elp = _f(bio._ELP_mm_observed);
    if (!Number.isFinite(elp)) elp = _f(bio._ELP_mm_predicted);
    if (!Number.isFinite(elp)) elp = _f(bio.ELP_mm);
    if (Number.isFinite(elp)) d.ELP_mm = elp; else d.missing.push('ELP_mm');
    d.ELPSource = src.ELPSource || (src.pose && src.pose.ELPSource) || null;

    [['decXmm', 'decXmm'], ['decYmm', 'decYmm'], ['rotDeg', 'rotDeg'],
     ['tiltXdeg', 'tiltXdeg'], ['tiltYdeg', 'tiltYdeg']].forEach(function (p) {
      var v = _f(pose[p[1]]);
      if (Number.isFinite(v)) d[p[0]] = v; else d.missing.push(p[0]);
    });

    var cx = _f(pose.centerXmm), cy = _f(pose.centerYmm);
    if (!Number.isFinite(cx)) cx = _f(src.iolCenterXmm);
    if (!Number.isFinite(cy)) cy = _f(src.iolCenterYmm);
    if (Number.isFinite(cx)) d.centerXmm = cx; else d.missing.push('centerXmm');
    if (Number.isFinite(cy)) d.centerYmm = cy; else d.missing.push('centerYmm');

    d.eyeSide = _eyeSide(src.eyeSide || src.eye || bio.eyeSide || bio.eye
      || pose.eyeSide || pose.eye);
    if (!d.eyeSide) d.missing.push('eyeSide');

    d.poseId = (pose.poseId != null) ? String(pose.poseId)
      : ((src.poseId != null) ? String(src.poseId) : null);
    if (!d.poseId) d.missing.push('poseId');
    d.poseMode = pose.mode || pose.poseMode || src.poseMode || null;

    d.complete = d.missing.length === 0;
    return d;
  }

  // ---- comparison ---------------------------------------------------------
  function comparePoses(a, b, tol) {
    tol = Object.assign({}, DEFAULT_TOL, tol || {});
    var A = (a && a.contract === CONTRACT) ? a : describePose(a);
    var B = (b && b.contract === CONTRACT) ? b : describePose(b);
    var diffs = [];

    function num(field, t) {
      var va = A[field], vb = B[field];
      if (va === null || vb === null) {
        // A quantity absent on ONE side only is the dangerous case: one path
        // defaulted, the other did not. Absent on BOTH sides is still reported,
        // because an unverifiable pose must never pass as "identical".
        diffs.push({ field: field, a: va, b: vb,
          kind: (va === null && vb === null) ? 'missing_on_both' : 'missing_on_one_side' });
        return;
      }
      var delta = Math.abs(va - vb);
      if (delta > t) diffs.push({ field: field, a: va, b: vb, delta: delta, tolerance: t, kind: 'value' });
    }
    function exact(field) {
      var va = A[field], vb = B[field];
      if (va === null || vb === null) {
        diffs.push({ field: field, a: va, b: vb,
          kind: (va === null && vb === null) ? 'missing_on_both' : 'missing_on_one_side' });
        return;
      }
      if (va !== vb) diffs.push({ field: field, a: va, b: vb, kind: 'value' });
    }

    num('ELP_mm', tol.ELP_mm);
    num('decXmm', tol.dec_mm);
    num('decYmm', tol.dec_mm);
    num('rotDeg', tol.rot_deg);
    num('tiltXdeg', tol.tilt_deg);
    num('tiltYdeg', tol.tilt_deg);
    num('centerXmm', tol.center_mm);
    num('centerYmm', tol.center_mm);
    exact('eyeSide');
    exact('poseId');

    return {
      contract: CONTRACT,
      identical: diffs.length === 0,
      differences: diffs,
      comparedFields: ['ELP_mm', 'decXmm', 'decYmm', 'rotDeg', 'tiltXdeg', 'tiltYdeg',
                       'centerXmm', 'centerYmm', 'eyeSide', 'poseId'],
      tolerances: tol,
      a: A, b: B
    };
  }

  // ---- fail-closed assertion ----------------------------------------------
  // Intended to be called immediately BEFORE publishing any legacy-vs-v1
  // comparison. Returns a verdict; throws only if the caller asks for it.
  function assertPoseIdentity(a, b, opts) {
    opts = opts || {};
    var r = comparePoses(a, b, opts.tolerances);
    r.context = opts.context || null;
    if (!r.identical) {
      r.message = 'Pose identity violated between "' + (opts.labelA || 'A') + '" and "'
        + (opts.labelB || 'B') + '": '
        + r.differences.map(function (d) {
            return d.field + ' (' + d.kind + (d.delta != null ? ', Δ=' + d.delta : '') + ')';
          }).join(', ')
        + '. The two results are not comparable.';
      if (opts.throwOnMismatch === true) throw new Error('[' + CONTRACT + '] ' + r.message);
    }
    return r;
  }

  var API = {
    CONTRACT: CONTRACT,
    DEFAULT_TOL: DEFAULT_TOL,
    describePose: describePose,
    comparePoses: comparePoses,
    assertPoseIdentity: assertPoseIdentity
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (typeof window !== 'undefined') window.AIOLsciPoseIdentity = API;
  if (typeof globalThis !== 'undefined') globalThis.AIOLsciPoseIdentity = API;
})();
