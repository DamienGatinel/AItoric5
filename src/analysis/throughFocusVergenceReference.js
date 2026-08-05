'use strict';
// ============================================================================
//  throughFocusVergenceReference.js — P0-2 (R285)
//
//  TWO references must never be confused:
//
//    toricPowerReference            FROZEN to 'iol_plane'. The cylinder and the
//                                   axis are, and remain, quantities AT THE IOL
//                                   PLANE. Nothing here may change them.
//
//    throughFocusVergenceReference  CONFIGURABLE. It only decides how the
//                                   vergence AXIS of a through-focus curve is
//                                   labelled and scaled for display and export.
//
//  Everything is derived from MEASURED quantities. There is no 1.35 and no
//  other empirical constant anywhere in this file.
//
//  ---------------------------------------------------------------------------
//  What R284 measured, and why it dictates this design
//  ---------------------------------------------------------------------------
//  Symmetric finite difference on the real ray bundle (add 0.5·(±δ)·r² µm to the
//  corneal OPD, transport it along the same rays, read the defocus of the
//  IOL-plane field) gives, over five configurations and three step sizes:
//
//      S_defocus = 0.9984 … 0.9997      (a dioptre of SPHERE is NOT rescaled)
//      S_astig   = 1.4674 … 1.4852      (a dioptre of CYLINDER is ×1.48)
//      geometry  = 1.279  … 1.308       (1/m², what BOTH should be)
//
//  So the v1 field mixes two scalings: an IOL-plane-scaled astigmatism drawn on
//  a corneal-scaled vergence axis. That is the "hybrid sphere" of R251c, now
//  quantified. This module therefore does NOT silently divide the axis by a
//  plane factor — that would be an empirical patch over an internal defect.
//  It MEASURES both scalings, EXPOSES them, and FLAGS the inconsistency.
//
//  The real fix (a single consistent reference sphere) belongs to v1.2 / the
//  exit-pupil path, because making the sphere target-framed moves best focus by
//  several dioptres outside the swept range.
// ============================================================================
(function () {

  var CONTRACT = 'R285_through_focus_vergence_reference_v1';
  var TORIC_POWER_REFERENCE = 'iol_plane';          // frozen, not configurable
  var REFERENCES = ['iol_plane', 'corneal_equivalent', 'spectacle_equivalent'];
  var DEFAULT_REFERENCE = 'corneal_equivalent';
  var DEFAULT_DELTAS_D = [0.10, 0.25, 0.50];
  var DEFAULT_VERTEX_M = 0.012;                     // spectacle plane, metres
  // Beyond this, the sphere/astigmatism scalings are declared inconsistent.
  // Chosen as "one part in a hundred", i.e. far below the 48 % actually
  // measured; it is a detector, not a tolerance fitted to pass.
  var CONSISTENCY_TOL = 0.01;

  function _f(v) { return Number.isFinite(+v) ? +v : NaN; }

  // ---- 1. measure S_defocus by symmetric finite difference -----------------
  // composeAtCornealVergence(L) must return the composed IOL-plane field for a
  // corneal-plane vergence perturbation of L dioptres, i.e. for the corneal OPD
  // W + 0.5·L·r² pushed through the SAME ray bundle. Injected by the caller so
  // this module stays pure and independently testable.
  function measureDefocusScale(composeAtCornealVergence, opts) {
    opts = opts || {};
    if (typeof composeAtCornealVergence !== 'function')
      return { ok: false, reason: 'compose_callback_required' };
    var deltas = Array.isArray(opts.deltas_D) && opts.deltas_D.length
      ? opts.deltas_D.slice() : DEFAULT_DELTAS_D.slice();
    deltas = deltas.map(_f).filter(function (d) { return Number.isFinite(d) && d > 0; });
    if (!deltas.length) return { ok: false, reason: 'no_valid_delta' };

    var rows = [], i;
    for (i = 0; i < deltas.length; i++) {
      var d = deltas[i];
      var fm = composeAtCornealVergence(-d), fp = composeAtCornealVergence(+d);
      if (!fm || !fm.ok) return { ok: false, reason: 'compose_failed_minus:' + (fm && fm.reason), delta_D: d };
      if (!fp || !fp.ok) return { ok: false, reason: 'compose_failed_plus:' + (fp && fp.reason), delta_D: d };
      var Dm = _f(fm.naturalFocus && fm.naturalFocus.defocusVergence_D);
      var Dp = _f(fp.naturalFocus && fp.naturalFocus.defocusVergence_D);
      if (!Number.isFinite(Dm) || !Number.isFinite(Dp))
        return { ok: false, reason: 'non_finite_defocus_readback', delta_D: d };
      rows.push({ delta_D: d, D_minus: Dm, D_plus: Dp, S: (Dp - Dm) / (2 * d) });
    }
    var S = rows.reduce(function (s, r) { return s + r.S; }, 0) / rows.length;
    var spread = 0;
    for (i = 0; i < rows.length; i++) spread = Math.max(spread, Math.abs(rows[i].S - S));
    return {
      ok: true, method: 'symmetric_finite_difference_on_ray_bundle',
      S_defocus: S, rows: rows, deltas_D: deltas,
      linearitySpread: spread,
      // A linear operator must give the SAME slope at every step size. A spread
      // means the read-back is contaminated (aliasing, clipping, refit).
      linear: spread <= 1e-6 * Math.max(1, Math.abs(S)) || spread <= 1e-6
    };
  }

  // ---- 2. the two other scalings, both MEASURED ---------------------------
  // S_astig    : magnification the transport actually applied to the cylinder.
  // S_geometry : (R_corneal / R_iol)², from the measured beam radii. This is
  //              what BOTH scalings should equal if the model were consistent.
  function readFieldScales(field) {
    var out = { S_astig: NaN, S_geometry: NaN, S_astigSource: null };
    if (!field || !field.transport) return out;
    var Rc = _f(field.transport.R_corneal_mm), Ri = _f(field.transport.R_iol_mm);
    if (Number.isFinite(Rc) && Number.isFinite(Ri) && Ri > 0)
      out.S_geometry = (Rc / Ri) * (Rc / Ri);
    // The carrier scalings are published ON THE FIELD by the transport (R285).
    // No dependency on the optional diagnostics capture buffer: a consumer that
    // must detect the hybrid sphere cannot depend on an optional loader being
    // present. The ratio is null when the source astigmatism sits at the solver
    // noise floor (R281a guard) — reported as such, never as a number.
    var cc = field.transport.carrier;
    if (cc) {
      if (cc.astigMagnificationValid === true && Number.isFinite(+cc.astigMagnification)) {
        out.S_astig = +cc.astigMagnification;
        out.S_astigSource = 'transport_carrier_on_field';
      } else {
        out.S_astigSource = 'unavailable_astigmatism_at_noise_floor';
      }
      out.sphericalFrame = cc.sphericalFrame || null;
      out.astigFrame = cc.astigFrame || null;
    } else {
      out.S_astigSource = 'transport_carrier_absent';
    }
    return out;
  }

  // ---- 3. consistency verdict --------------------------------------------
  function assessConsistency(S_defocus, S_astig, S_geometry) {
    var v = {
      contract: CONTRACT,
      S_defocus: S_defocus, S_astig: S_astig, S_geometry: S_geometry,
      tolerance: CONSISTENCY_TOL,
      spherePlane: null, astigPlane: null,
      carrierScaleRatio: null, consistent: null, warning: null
    };
    function near(a, b) {
      return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= CONSISTENCY_TOL * Math.abs(b);
    }
    if (Number.isFinite(S_defocus))
      v.spherePlane = near(S_defocus, 1) ? 'corneal_source_frame'
        : (near(S_defocus, S_geometry) ? 'iol_target_frame' : 'undetermined');
    if (Number.isFinite(S_astig))
      v.astigPlane = near(S_astig, 1) ? 'corneal_source_frame'
        : (near(S_astig, S_geometry) ? 'iol_target_frame' : 'amplified_beyond_geometry');
    if (Number.isFinite(S_defocus) && Number.isFinite(S_astig) && S_defocus !== 0) {
      v.carrierScaleRatio = S_astig / S_defocus;
      v.consistent = Math.abs(v.carrierScaleRatio - 1) <= CONSISTENCY_TOL;
      if (!v.consistent) {
        v.warning = 'carrier_scale_inconsistency';
        v.explanation = 'The astigmatism and the spherical defocus of this field are '
          + 'not expressed on the same scale (ratio ' + v.carrierScaleRatio.toFixed(4)
          + '). A cylinder read on this through-focus axis is over-stated by that '
          + 'factor. Known v1 limitation (hybrid sphere, R251c/R284): the spherical '
          + 'carrier is kept in the SOURCE frame while the astigmatism is taken in '
          + 'the TARGET frame. Not correctable by rescaling the axis.';
      }
    } else if (Number.isFinite(S_defocus)) {
      v.consistent = null;
      v.warning = 'astigmatism_scale_unavailable';
    }
    return v;
  }

  // ---- 4. axis mapping between references ---------------------------------
  // The field axis is defined by W += 0.5·L·r² on the field coordinates. R284
  // measured that this L equals a corneal-plane vergence to within 0.2 %, so
  // the field axis IS the corneal-equivalent axis — up to S_defocus, which is
  // applied here explicitly rather than assumed to be 1.
  function mapFieldVergence(L_field, reference, scales, opts) {
    opts = opts || {};
    var L = _f(L_field);
    if (!Number.isFinite(L)) return NaN;
    var S = _f(scales && scales.S_defocus);
    if (!Number.isFinite(S) || S === 0) return NaN;
    var Lc = L / S;                                   // corneal-equivalent
    if (reference === 'corneal_equivalent') return Lc;
    if (reference === 'iol_plane') {
      var G = _f(scales && scales.S_geometry);
      return Number.isFinite(G) ? Lc * G : NaN;       // measured beam ratio²
    }
    if (reference === 'spectacle_equivalent') {
      // Exact vertex relation, NOT a linear scale: L_spec = Lc / (1 + d·Lc).
      var d = Number.isFinite(_f(opts.vertexDistance_m)) ? _f(opts.vertexDistance_m) : DEFAULT_VERTEX_M;
      var den = 1 + d * Lc;
      return den === 0 ? NaN : Lc / den;
    }
    return NaN;
  }

  function axisLabel(reference, scales) {
    if (reference === 'iol_plane')
      return 'Vergence au plan IOL (D) — échelle mesurée ×'
        + (Number.isFinite(scales && scales.S_geometry) ? scales.S_geometry.toFixed(4) : '?');
    if (reference === 'spectacle_equivalent')
      return 'Vergence équivalente au plan des lunettes (D)';
    return 'Vergence équivalente au plan cornéen (D)';
  }

  function isValidReference(r) { return REFERENCES.indexOf(r) >= 0; }

  // ---- 5. one call that produces the whole block --------------------------
  function resolve(opts) {
    opts = opts || {};
    var reference = opts.throughFocusVergenceReference || DEFAULT_REFERENCE;
    if (!isValidReference(reference))
      return { ok: false, reason: 'unknown_through_focus_vergence_reference:' + reference };
    if (opts.toricPowerReference && opts.toricPowerReference !== TORIC_POWER_REFERENCE)
      return { ok: false, reason: 'toric_power_reference_is_frozen_to_' + TORIC_POWER_REFERENCE };

    var meas = measureDefocusScale(opts.composeAtCornealVergence, opts);
    if (!meas.ok) return { ok: false, reason: 'defocus_scale_measurement_failed:' + meas.reason };
    var fs = readFieldScales(opts.field);
    var scales = { S_defocus: meas.S_defocus, S_astig: fs.S_astig, S_geometry: fs.S_geometry };
    var verdict = assessConsistency(scales.S_defocus, scales.S_astig, scales.S_geometry);

    return {
      ok: true,
      contract: CONTRACT,
      toricPowerReference: TORIC_POWER_REFERENCE,
      toricPowerReferenceFrozen: true,
      throughFocusVergenceReference: reference,
      axisLabel: axisLabel(reference, scales),
      scales: scales,
      measurement: meas,
      astigScaleSource: fs.S_astigSource,
      consistency: verdict,
      vertexDistance_m: Number.isFinite(_f(opts.vertexDistance_m)) ? _f(opts.vertexDistance_m) : DEFAULT_VERTEX_M,
      convert: function (L_field) {
        return mapFieldVergence(L_field, reference, scales,
          { vertexDistance_m: opts.vertexDistance_m });
      },
      note: 'The cylinder and axis remain IOL-plane quantities. This block only '
          + 'labels and rescales the through-focus vergence axis, from measured '
          + 'factors. No empirical constant is used.'
    };
  }

  var API = {
    CONTRACT: CONTRACT,
    TORIC_POWER_REFERENCE: TORIC_POWER_REFERENCE,
    REFERENCES: REFERENCES,
    DEFAULT_REFERENCE: DEFAULT_REFERENCE,
    DEFAULT_DELTAS_D: DEFAULT_DELTAS_D,
    CONSISTENCY_TOL: CONSISTENCY_TOL,
    measureDefocusScale: measureDefocusScale,
    readFieldScales: readFieldScales,
    assessConsistency: assessConsistency,
    mapFieldVergence: mapFieldVergence,
    axisLabel: axisLabel,
    isValidReference: isValidReference,
    resolve: resolve
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (typeof window !== 'undefined') window.AIOLsciThroughFocusVergenceReference = API;
  if (typeof globalThis !== 'undefined') globalThis.AIOLsciThroughFocusVergenceReference = API;
})();
