// src/analysis/axialELPUncertainty.js
//
// Pure planning/summarising helpers for the AIOLtoric axial-ELP prediction
// interval. The optical reruns themselves remain owned by toricOptimizerTab,
// because only that layer knows whether the active corneal transport is raw,
// ray-slope, or pre-propagated Dai.

(function (root) {
  'use strict';

  var Z95 = 1.959963984540054;

  function _finiteFirst(values) {
    for (var i = 0; i < values.length; i++) {
      var v = +values[i];
      if (Number.isFinite(v)) return v;
    }
    return NaN;
  }

  function _axis180(v) {
    var a = +v;
    if (!Number.isFinite(a)) return NaN;
    a %= 180;
    if (a < 0) a += 180;
    return a;
  }

  function _axisSignedDelta(a, reference) {
    a = _axis180(a);
    reference = _axis180(reference);
    if (!Number.isFinite(a) || !Number.isFinite(reference)) return NaN;
    var d = (a - reference) % 180;
    if (d > 90) d -= 180;
    if (d < -90) d += 180;
    return d;
  }

  function buildPlan(elpInfo, opts) {
    elpInfo = elpInfo || {};
    opts = opts || {};
    var E0 = _finiteFirst([
      elpInfo.E_mm, elpInfo.E_mm_optical, elpInfo.E_mm_effective,
      elpInfo.physical_E_mm, elpInfo.ELP_mm
    ]);
    var sigma = _finiteFirst([elpInfo.sigma_E_mm, elpInfo.sigmaELP_mm]);
    var minMm = Number.isFinite(+opts.minELP_mm) ? +opts.minELP_mm : 2.0;
    var maxMm = Number.isFinite(+opts.maxELP_mm) ? +opts.maxELP_mm : 8.0;
    var z = Number.isFinite(+opts.z) && +opts.z > 0 ? +opts.z : Z95;
    if (!Number.isFinite(E0) || E0 <= 0) {
      return { ok: false, reason: 'missing_optical_ELP' };
    }
    if (!Number.isFinite(sigma) || sigma <= 0) {
      return { ok: false, reason: 'missing_or_nonpositive_sigma_E', E0_mm: E0 };
    }
    var rawLow = E0 - z * sigma;
    var rawHigh = E0 + z * sigma;
    var low = Math.max(minMm, rawLow);
    var high = Math.min(maxMm, rawHigh);
    if (!(high > low)) return { ok: false, reason: 'degenerate_ELP_interval', E0_mm: E0, sigma_E_mm: sigma };
    return {
      ok: true,
      E0_mm: E0,
      sigma_E_mm: sigma,
      z: z,
      lower_ELP_mm: low,
      upper_ELP_mm: high,
      raw_lower_ELP_mm: rawLow,
      raw_upper_ELP_mm: rawHigh,
      lower_truncated: low !== rawLow,
      upper_truncated: high !== rawHigh,
      nominal_coverage: 0.95,
      interval_kind: 'individual_prediction_interval',
      source: elpInfo.activeSource || elpInfo.source || elpInfo.model_id || 'ELP predictor',
      uses_anatomic_bridge_sigma: false,
      note: 'Only calibrated optical-ELP uncertainty is propagated. Anatomical face-to-ELP bridge dispersion is not added, preventing double counting.'
    };
  }

  function zeroPerturbation() {
    return {
      rotation_deg: 0,
      decentre_dx_mm: 0,
      decentre_dy_mm: 0,
      decentre_r_mm: 0,
      decentre_theta_rad: 0,
      tilt_theta_deg: 0,
      tilt_phi_deg: 0,
      dELP_mm: 0,
      dK_flat_D: 0,
      dK_steep_D: 0
    };
  }

  function buildBoundOptions(baseOpts, boundELPMm, centralBest, prepared, progress) {
    baseOpts = baseOpts || {};
    centralBest = centralBest || {};
    prepared = prepared || {};
    var E = +boundELPMm;
    if (!Number.isFinite(E) || E <= 0) throw new Error('buildBoundOptions: invalid bound ELP');
    if (!prepared.corneaOPD) throw new Error('buildBoundOptions: prepared corneal OPD missing');
    var c0 = Number.isFinite(+centralBest.cyl_D) ? Math.max(0, +centralBest.cyl_D) : 2.0;
    var a0 = Number.isFinite(+centralBest.axis_deg) ? _axis180(+centralBest.axis_deg)
      : _axis180(centralBest.axis_positive_cylinder_deg);
    if (!Number.isFinite(a0)) a0 = 0;
    var bio = Object.assign({}, baseOpts.biometry || {}, { ELP_mm: E });
    bio._elpInfo = Object.assign({}, bio._elpInfo || {}, {
      E_mm: E,
      physical_E_mm: E,
      source: 'fixed_axial_prediction_bound'
    });
    var out = Object.assign({}, baseOpts, {
      corneaOPD: prepared.corneaOPD,
      ELP_mm: Number.isFinite(+prepared.optimizerInternalELP_mm)
        ? +prepared.optimizerInternalELP_mm : E,
      biometry: bio,
      beamScalingELP_mm: E,
      planeConversionELP_mm: E,
      physicalELP_mm: E,
      corneaOPDPrePropagatedToIOLPlane: !!prepared.prepropagated,
      propagationInfo: prepared.propagationInfo || baseOpts.propagationInfo || null,
      recommendationMode: 'nominal',
      searchStrategy: 'legacy_grid',
      enableNominalFirstSearch: false,
      seedCyl_D: c0,
      seedAxis_deg: a0,
      nFineSeeds: 1,
      mcSamples: 1,
      mcPerturbations: [zeroPerturbation()],
      includeNominalSample: true,
      sigmas: { rotation_deg: 0, decentre_mm: 0, tilt_deg: 0, ELP_mm: 0, K_D: 0 },
      coarseGrid: {
        cyl_min: Math.max(0, c0 - 0.75),
        cyl_max: c0 + 0.75,
        cyl_step: 0.10,
        axis_full_search: false,
        axis_half_window_deg: 10,
        axis_step_deg: 2
      },
      fineGrid: { cyl_half_window: 0.20, cyl_step: 0.05, axis_half_window: 3, axis_step: 1 },
      // R474: the physical pure-Z2 engine recognises this endpoint contract.
      // It searches the central and independently ray-traced direct-Z2
      // neighbourhoods densely, while retaining a deterministic sparse
      // whole-domain guard. The central recommendation is never reused as the
      // answer and each bound still receives a fresh full PSF/MTF evaluation.
      pureZ2FineBasins: 3,
      pureZ2UltraBasins: 2,
      pureZ2QuasiMonteCarloSamples: 192,
      onProgress: typeof progress === 'function' ? progress : null,
      axialELPBoundRun: true,
      axialELPBound_mm: E
    });
    return out;
  }

  function _endpoint(label, E, result) {
    var best = result && result.best;
    var direct = result && result.referenceCandidates && result.referenceCandidates.directZ2Fit;
    if (!result || !result.ok || !best || !Number.isFinite(+best.cyl_D)
        || !Number.isFinite(+best.axis_deg)) {
      return { ok: false, label: label, ELP_mm: E, reason: (result && result.reason) || 'bound_optimization_failed' };
    }
    var directC = direct && Number.isFinite(+direct.cyl_D) ? +direct.cyl_D : null;
    var directA = direct && Number.isFinite(+direct.axis_deg) ? _axis180(+direct.axis_deg) : null;
    var deltaC = directC != null ? Math.abs(+best.cyl_D - directC) : null;
    var deltaA = directA != null ? Math.abs(_axisSignedDelta(+best.axis_deg, directA)) : null;
    return {
      ok: true,
      label: label,
      ELP_mm: E,
      cyl_D: +best.cyl_D,
      axis_deg: _axis180(+best.axis_deg),
      engine: result.engine || null,
      direct_Z2_cyl_D: directC,
      direct_Z2_axis_deg: directA,
      direct_Z2_MTFa: direct && Number.isFinite(+direct.MTFa_mean) ? +direct.MTFa_mean : null,
      optimum_MTFa: Number.isFinite(+best.MTFa_mean) ? +best.MTFa_mean : null,
      optimum_minus_direct_abs_D: deltaC,
      optimum_vs_direct_axis_drift_deg: deltaA,
      physical_MTF_basin_coherent: directC != null && directA != null
        && deltaC <= 0.50 && deltaA <= 5.0,
      n_evaluations: Number.isFinite(+result.n_evaluations) ? +result.n_evaluations : null,
      runtime_ms: Number.isFinite(+result.runtime_ms) ? +result.runtime_ms : null,
      evaluator_mode: result._evaluatorMode || null,
      propagation: result.propagation || null
    };
  }

  function summarize(plan, centralResult, lowerResult, upperResult) {
    if (!plan || !plan.ok) return { ok: false, reason: 'invalid_plan', plan: plan || null };
    var centralBest = centralResult && centralResult.best;
    if (!centralBest || !Number.isFinite(+centralBest.cyl_D) || !Number.isFinite(+centralBest.axis_deg)) {
      return { ok: false, reason: 'central_result_missing' };
    }
    var central = {
      ok: true,
      label: 'central',
      ELP_mm: plan.E0_mm,
      cyl_D: +centralBest.cyl_D,
      axis_deg: _axis180(+centralBest.axis_deg)
    };
    var lower = _endpoint('lower_elp', plan.lower_ELP_mm, lowerResult);
    var upper = _endpoint('upper_elp', plan.upper_ELP_mm, upperResult);
    if (!lower.ok || !upper.ok) {
      return { ok: false, reason: 'one_or_more_bound_runs_failed', plan: plan, central: central, lower: lower, upper: upper };
    }
    if (centralResult && centralResult.engine === 'R458_iol_plane_pure_z2'
        && (!lower.physical_MTF_basin_coherent || !upper.physical_MTF_basin_coherent)) {
      var centralDirect = centralResult.referenceCandidates
        && centralResult.referenceCandidates.directZ2Fit;
      var directValues = [lower.direct_Z2_cyl_D, upper.direct_Z2_cyl_D]
        .filter(function (v) { return Number.isFinite(+v); }).map(Number);
      return {
        ok: false,
        reason: 'unstable_endpoint_mtf_basin',
        method: 'two_fixed_elp_true_ray_direct_Z2_sensitivity_only',
        plan: plan, central: central, lower: lower, upper: upper,
        direct_Z2: {
          central_D: centralDirect && Number.isFinite(+centralDirect.cyl_D) ? +centralDirect.cyl_D : null,
          central_axis_deg: centralDirect && Number.isFinite(+centralDirect.axis_deg) ? _axis180(+centralDirect.axis_deg) : null,
          lower_D: lower.direct_Z2_cyl_D, lower_axis_deg: lower.direct_Z2_axis_deg,
          upper_D: upper.direct_Z2_cyl_D, upper_axis_deg: upper.direct_Z2_axis_deg,
          min_D: directValues.length ? Math.min.apply(Math, directValues) : null,
          max_D: directValues.length ? Math.max.apply(Math, directValues) : null
        }
      };
    }
    var cylValues = [lower.cyl_D, central.cyl_D, upper.cyl_D];
    lower.axis_delta_from_central_deg = _axisSignedDelta(lower.axis_deg, central.axis_deg);
    upper.axis_delta_from_central_deg = _axisSignedDelta(upper.axis_deg, central.axis_deg);
    var minDelta = Math.min(0, lower.axis_delta_from_central_deg, upper.axis_delta_from_central_deg);
    var maxDelta = Math.max(0, lower.axis_delta_from_central_deg, upper.axis_delta_from_central_deg);
    return {
      ok: true,
      method: 'two_fixed_elp_full_optical_reoptimizations',
      interval_kind: 'individual_prediction_interval',
      central_recommendation_unchanged: true,
      uses_anatomic_bridge_sigma: false,
      plan: plan,
      central: central,
      lower: lower,
      upper: upper,
      cylinder: {
        central_D: central.cyl_D,
        min_D: Math.min.apply(Math, cylValues),
        max_D: Math.max.apply(Math, cylValues),
        lower_elp_D: lower.cyl_D,
        upper_elp_D: upper.cyl_D
      },
      axis: {
        central_deg: central.axis_deg,
        lower_elp_deg: lower.axis_deg,
        upper_elp_deg: upper.axis_deg,
        lower_delta_deg: lower.axis_delta_from_central_deg,
        upper_delta_deg: upper.axis_delta_from_central_deg,
        min_delta_deg: minDelta,
        max_delta_deg: maxDelta,
        max_abs_drift_deg: Math.max(Math.abs(minDelta), Math.abs(maxDelta))
      }
    };
  }

  var api = {
    VERSION: 'axial_elp_prediction_interval_v2_guarded_warmstart_2026_08_05',
    Z95: Z95,
    buildPlan: buildPlan,
    buildBoundOptions: buildBoundOptions,
    summarize: summarize,
    zeroPerturbation: zeroPerturbation,
    axisSignedDelta: _axisSignedDelta
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.axialELPUncertainty = api;
})(typeof window !== 'undefined' ? window : globalThis);
