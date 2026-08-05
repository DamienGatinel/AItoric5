'use strict';
// ============================================================================
//  iolPlaneTransport.js — R246 integration gate for dual optical models
// ============================================================================
//  Centralises the mutually-exclusive cylinder-plane policies used by AIOLsci:
//
//    legacy_q_cornea_plane_v1
//      * corneal OPD remains at the corneal plane;
//      * paraxial beam/Q magnification converts the labelled IOL cylinder.
//
//    iol_plane_raybundle_shadow_v1
//      * the corneal field is physically transported to the nominal IOL plane;
//      * the labelled IOL cylinder is applied directly at that plane;
//      * every legacy Q/beam/Z2-restoration mechanism is identity/off.
//
//  This module does not modify FFT, PSF, MTF, convolution or simulation kernels.
//  It is a fail-closed gate and trace contract for callers in the optimizer,
//  replay, preview and export paths.
// ============================================================================

(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  // R302 — MERGE THE NAMESPACE, NEVER REPLACE IT.
  //
  // iolPlaneTransportPropagate.js publishes propagateCorneaOPD_raybundle onto
  // AIOLsciIOLPlaneTransport with Object.assign. This module loaded AFTER it
  // and assigned the whole object, wiping that function: measured on the real
  // page load, the function is PRESENT after the propagate module and ABSENT
  // once this one runs. Callers looking it up on the namespace — the Toric
  // Optimizer shadow path among them — could conclude the transport was simply
  // unavailable, with no error anywhere.
  //
  // The R293 load contract did not catch it because it verified that scripts
  // LOAD, not that the API survives them. That check is now part of R293.
  //
  // Assign key by key so a later module can add to this namespace too, and so
  // this module's own keys still win for anything it defines itself.
  if (root) {
    var ns = root.AIOLsciIOLPlaneTransport;
    if (ns && typeof ns === 'object') {
      for (var k in api) if (Object.prototype.hasOwnProperty.call(api, k)) ns[k] = api[k];
    } else {
      root.AIOLsciIOLPlaneTransport = api;
    }
    // iolPlaneTransportPropagate.js also publishes the primitive under its own
    // never-shared name (globalThis.AIOLsciIOLPlaneTransportPropagate, the
    // function itself). That is the fallback callers can rely on; it is left
    // untouched here on purpose.
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  var OpticalModel = Object.freeze({
    LEGACY_Q_CORNEAL_PLANE: 'legacy_q_cornea_plane_v1',
    IOL_PLANE_RAYBUNDLE_SHADOW: 'iol_plane_raybundle_shadow_v1',
    // R288 / P0-1 — the FROZEN production model. Until now this scaffold only
    // knew the generic shadow name, so createRunContext refused the very model
    // it was written to protect, and the v1 branch could not use it. Registered
    // here with its own canonical policy (identical content, own version
    // string), which is what makes the atomic run context usable end-to-end.
    IOL_PLANE_RAYBUNDLE_ASTIG_PHYSICAL_FOCUS_V1: 'iol_plane_raybundle_astig_physical_focus_v1'
  });

  var WorkflowProfile = Object.freeze({
    FULL_OPTIMIZER: 'full_optimizer',
    FIXED_CANDIDATE_COMPARISON: 'fixed_candidate_comparison'
  });

  var ALL_STAGES = Object.freeze([
    'seed', 'coarseSweep', 'fineSweep', 'candidateEval', 'replay',
    'psf', 'mtf', 'throughFocus', 'qConsistency', 'export', 'report'
  ]);

  var STAGE_REQUIRES_RUNTIME_TRACE = Object.freeze(['seed', 'candidateEval', 'replay']);

  var WORKFLOW_PLANS = Object.freeze({
    full_optimizer: Object.freeze({
      exactlyOne: Object.freeze(['seed', 'coarseSweep', 'replay', 'qConsistency']),
      atLeastOne: Object.freeze(['candidateEval', 'psf', 'mtf']),
      optional: Object.freeze(['fineSweep', 'throughFocus', 'export', 'report'])
    }),
    fixed_candidate_comparison: Object.freeze({
      exactlyOne: Object.freeze(['replay', 'qConsistency']),
      atLeastOne: Object.freeze(['candidateEval', 'psf', 'mtf']),
      optional: Object.freeze(['seed', 'coarseSweep', 'fineSweep', 'throughFocus', 'export', 'report'])
    })
  });

  var REQUIRED_POLICY_FIELDS = Object.freeze([
    'modelVersion', 'corneaSimulationPlane', 'candidateLabelPlane',
    'toricSynthesisPlane', 'transportCorneaToIOL', 'applyQToSeed',
    'applyBeamMagnificationToSynthesis', 'convertIolLabelToCornealEquivalent',
    'qDiagnosticOnly', 'useRayTransportField', 'seedSource', 'siaApplicationPlane',
    'sourceCorneaField', 'candidateInputScaling'
  ]);

  var _CANONICAL = Object.freeze({
    legacy_q_cornea_plane_v1: Object.freeze({
      modelVersion: OpticalModel.LEGACY_Q_CORNEAL_PLANE,
      corneaSimulationPlane: 'corneal',
      candidateLabelPlane: 'iol',
      toricSynthesisPlane: 'corneal',
      transportCorneaToIOL: false,
      applyQToSeed: true,
      applyBeamMagnificationToSynthesis: true,
      convertIolLabelToCornealEquivalent: true,
      qDiagnosticOnly: false,
      useRayTransportField: false,
      seedSource: 'legacy_corneal_cylinder_times_beam_magnification',
      siaApplicationPlane: 'corneal_before_paraxial_conversion',
      sourceCorneaField: 'legacy_corneal_plane_opd',
      candidateInputScaling: 'beam_magnification'
    }),
    iol_plane_raybundle_shadow_v1: Object.freeze({
      modelVersion: OpticalModel.IOL_PLANE_RAYBUNDLE_SHADOW,
      corneaSimulationPlane: 'iol',
      candidateLabelPlane: 'iol',
      toricSynthesisPlane: 'iol',
      transportCorneaToIOL: true,
      applyQToSeed: false,
      applyBeamMagnificationToSynthesis: false,
      convertIolLabelToCornealEquivalent: false,
      qDiagnosticOnly: true,
      useRayTransportField: true,
      seedSource: 'fit_astig_on_transported_iol_plane_opd',
      siaApplicationPlane: 'corneal_before_physical_transport',
      sourceCorneaField: 'transported_iol_plane_field',
      candidateInputScaling: 'identity'
    }),
    // R288 — same physics contract as the shadow entry, under the frozen name.
    iol_plane_raybundle_astig_physical_focus_v1: Object.freeze({
      modelVersion: OpticalModel.IOL_PLANE_RAYBUNDLE_ASTIG_PHYSICAL_FOCUS_V1,
      corneaSimulationPlane: 'iol',
      candidateLabelPlane: 'iol',
      toricSynthesisPlane: 'iol',
      transportCorneaToIOL: true,
      applyQToSeed: false,
      applyBeamMagnificationToSynthesis: false,
      convertIolLabelToCornealEquivalent: false,
      qDiagnosticOnly: true,
      useRayTransportField: true,
      seedSource: 'fit_astig_on_transported_iol_plane_opd',
      siaApplicationPlane: 'corneal_before_physical_transport',
      sourceCorneaField: 'transported_iol_plane_field',
      candidateInputScaling: 'identity'
    })
  });

  function resolveCylinderPlanePolicy(modelVersion) {
    var policy = _CANONICAL[modelVersion];
    if (!policy) throw new Error('resolveCylinderPlanePolicy: unknown optical model version: ' + modelVersion);
    return policy;
  }

  function resolveWorkflowPlan(profile) {
    var name = profile || WorkflowProfile.FULL_OPTIMIZER;
    var plan = WORKFLOW_PLANS[name];
    if (!plan) throw new Error('resolveWorkflowPlan: unknown workflow profile: ' + name);
    return plan;
  }

  function validatePolicy(policy) {
    if (!policy || typeof policy !== 'object') return { ok: false, reason: 'missing_policy_object' };
    var missing = REQUIRED_POLICY_FIELDS.filter(function (key) { return !(key in policy); });
    if (missing.length) return { ok: false, reason: 'incomplete_policy', missing: missing };
    var canonical = _CANONICAL[policy.modelVersion];
    if (!canonical) return { ok: false, reason: 'unknown_model_version', modelVersion: policy.modelVersion };
    var drifted = REQUIRED_POLICY_FIELDS.filter(function (key) { return policy[key] !== canonical[key]; });
    if (drifted.length) return { ok: false, reason: 'policy_diverges_from_canonical', drifted: drifted };
    return { ok: true };
  }

  function assertNoDoubleCylinderAmplification(policy) {
    var valid = validatePolicy(policy);
    if (!valid.ok) return { ok: false, reason: valid.reason, detail: valid };
    var qActive = !!(policy.applyQToSeed
      || policy.applyBeamMagnificationToSynthesis
      || policy.convertIolLabelToCornealEquivalent);

    if (policy.transportCorneaToIOL && qActive) {
      return { ok: false, reason: 'double_cylinder_amplification_transport_plus_Q' };
    }
    if (policy.applyQToSeed !== policy.applyBeamMagnificationToSynthesis) {
      return { ok: false, reason: 'inconsistent_partial_amplification_seed_vs_synthesis' };
    }
    if (policy.useRayTransportField !== policy.transportCorneaToIOL) {
      return { ok: false, reason: 'transport_field_flag_inconsistent_with_transport_plane' };
    }
    if (!policy.transportCorneaToIOL && !qActive) {
      return { ok: false, reason: 'no_amplification_mechanism_active' };
    }
    return { ok: true };
  }

  function beamMagnificationOverrideFor(policy) {
    var guard = assertNoDoubleCylinderAmplification(policy);
    if (!guard.ok) throw new Error('beamMagnificationOverrideFor: invalid policy: ' + guard.reason);
    if (policy.applyQToSeed || policy.applyBeamMagnificationToSynthesis) {
      return Object.freeze({ forceIdentity: false });
    }
    return Object.freeze({
      forceIdentity: true,
      cylinderMagnification: 1,
      scaleAlongAxis: 1,
      scalePerpendicular: 1,
      reason: 'iol_plane_raybundle_transport_carries_the_physical_magnification'
    });
  }

  function _isArrayLike(value, length) {
    return !!value && typeof value.length === 'number' && (length == null || value.length === length);
  }

  function _finiteNumber(value) {
    return Number.isFinite(+value);
  }

  function _finiteVec2(value) {
    return !!value && _finiteNumber(value.x) && _finiteNumber(value.y);
  }

  function _finiteVec3(value) {
    return !!value && _finiteNumber(value.x) && _finiteNumber(value.y) && _finiteNumber(value.z);
  }

  function _arrayValuesEqual(a, b, length) {
    if (!_isArrayLike(a, length) || !_isArrayLike(b, length)) return false;
    if (a === b) return true;
    for (var i = 0; i < length; i++) if (+a[i] !== +b[i]) return false;
    return true;
  }

  function validateIOLPlaneField(field, opts) {
    opts = opts || {};
    var tolerance = _finiteNumber(opts.coordinateToleranceMm)
      ? Math.max(1e-12, +opts.coordinateToleranceMm) : 1e-7;

    if (!field || typeof field !== 'object') return { ok: false, reason: 'missing_field' };
    if (field.ok !== true) return { ok: false, reason: 'field_not_ok' };
    if (field.contractVersion !== 'R238_iol_plane_field_v2') {
      return { ok: false, reason: 'wrong_or_missing_field_contract_version' };
    }

    var grid = field.grid;
    if (!grid || typeof grid !== 'object') return { ok: false, reason: 'missing_grid' };
    var n = grid.n;
    if (!Number.isInteger(n) || n < 2) return { ok: false, reason: 'invalid_grid_n' };
    if (grid.gridN !== n) return { ok: false, reason: 'gridN_neq_n' };
    var N = n * n;

    var arrays = [
      ['corneaOPD_um', field.corneaOPD_um],
      ['mask', field.mask],
      ['amplitude', field.amplitude],
      ['grid_X', grid.X],
      ['grid_Y', grid.Y],
      ['XLocal', grid.XLocal],
      ['YLocal', grid.YLocal],
      ['XWorld', grid.XWorld],
      ['YWorld', grid.YWorld],
      ['grid_mask', grid.mask]
    ];
    for (var ai = 0; ai < arrays.length; ai++) {
      if (!_isArrayLike(arrays[ai][1], N)) return { ok: false, reason: 'invalid_' + arrays[ai][0] };
    }
    if (!_arrayValuesEqual(grid.X, grid.XLocal, N)) return { ok: false, reason: 'grid_X_not_local_alias' };
    if (!_arrayValuesEqual(grid.Y, grid.YLocal, N)) return { ok: false, reason: 'grid_Y_not_local_alias' };
    if (!_arrayValuesEqual(grid.mask, field.mask, N)) return { ok: false, reason: 'grid_mask_not_field_mask_alias' };

    if (grid.coordinateFrame !== 'beam_centred_local_fft_grid') {
      return { ok: false, reason: 'field_not_beam_centred' };
    }
    if (grid.apertureOffsetConsumed !== true || grid.apertureConsumesApexPupilOffset !== true) {
      return { ok: false, reason: 'aperture_offset_not_consumed' };
    }
    if (grid.worldCoordinatesAuthoritative !== true) {
      return { ok: false, reason: 'world_coordinates_not_authoritative' };
    }
    if (!_finiteNumber(grid.apertureCx) || !_finiteNumber(grid.apertureCy)) {
      return { ok: false, reason: 'invalid_iol_plane_aperture_center' };
    }
    if (!_finiteNumber(grid.sourceApertureCx) || !_finiteNumber(grid.sourceApertureCy)) {
      return { ok: false, reason: 'invalid_source_aperture_center' };
    }
    if (grid.aperturePlane !== 'iol_target_plane'
        || grid.sourceAperturePlane !== 'corneal_source_plane') {
      return { ok: false, reason: 'invalid_aperture_plane_contract' };
    }

    if (!_finiteVec3(field.beamCenterWorld_mm)) return { ok: false, reason: 'missing_beam_center_world' };
    if (Math.abs(+field.beamCenterWorld_mm.x - +grid.apertureCx) > tolerance
        || Math.abs(+field.beamCenterWorld_mm.y - +grid.apertureCy) > tolerance) {
      return { ok: false, reason: 'beam_center_aperture_mismatch' };
    }

    if (!field.targetPlane || !_finiteVec3(field.targetPlane.point)
        || !_finiteVec3(field.targetPlane.normal)
        || !_finiteVec3(field.targetPlane.basisX)
        || !_finiteVec3(field.targetPlane.basisY)) {
      return { ok: false, reason: 'invalid_target_plane' };
    }
    var normal = field.targetPlane.normal;
    if (Math.abs(+normal.x) > tolerance || Math.abs(+normal.y) > tolerance
        || Math.abs(+normal.z - 1) > tolerance) {
      return { ok: false, reason: 'architecture_B_requires_nominal_axial_target_plane' };
    }

    if (!field.sourcePupil || !_finiteNumber(field.sourcePupil.diameter_mm)
        || !_finiteVec2(field.sourcePupil.apexPupilOffset_mm)) {
      return { ok: false, reason: 'invalid_source_pupil_contract' };
    }

    var bridge = field.diagnostics && field.diagnostics.bridge;
    if (!bridge || bridge.acceptedForShadowUse !== true) {
      return { ok: false, reason: 'field_not_accepted_for_shadow_use' };
    }
    if (bridge.poseApplicationContract
        !== 'architecture_B_nominal_axial_plane_pose_in_sampleImplant') {
      return { ok: false, reason: 'invalid_pose_application_contract' };
    }
    if (!field.provenance || field.provenance.iolPlaneFieldContract
        !== 'R238_iol_plane_field_v2') {
      return { ok: false, reason: 'missing_or_invalid_provenance' };
    }

    var nMask = 0;
    var maxWorldOffsetError = 0;
    for (var i = 0; i < N; i++) {
      if (!_finiteNumber(grid.XLocal[i]) || !_finiteNumber(grid.YLocal[i])
          || !_finiteNumber(grid.XWorld[i]) || !_finiteNumber(grid.YWorld[i])) {
        return { ok: false, reason: 'non_finite_grid_coordinate', index: i };
      }
      maxWorldOffsetError = Math.max(maxWorldOffsetError,
        Math.abs((+grid.XWorld[i] - +grid.XLocal[i]) - +grid.apertureCx),
        Math.abs((+grid.YWorld[i] - +grid.YLocal[i]) - +grid.apertureCy));
      if (field.mask[i]) {
        nMask++;
        if (!_finiteNumber(field.corneaOPD_um[i])) {
          return { ok: false, reason: 'non_finite_wavefront_inside_mask', index: i };
        }
        if (!_finiteNumber(field.amplitude[i]) || +field.amplitude[i] < 0) {
          return { ok: false, reason: 'invalid_amplitude_inside_mask', index: i };
        }
      }
    }
    if (!nMask) return { ok: false, reason: 'empty_target_support' };
    if (maxWorldOffsetError > tolerance) {
      return { ok: false, reason: 'world_local_offset_inconsistent', maxError_mm: maxWorldOffsetError };
    }

    return {
      ok: true,
      n: n,
      nMask: nMask,
      maxWorldOffsetError_mm: maxWorldOffsetError
    };
  }

  function _looksLikeTransportField(field) {
    return !!(field && typeof field === 'object'
      && (field.contractVersion || field.grid || field.corneaOPD_um));
  }

  function assertTransportInputs(policy, field) {
    var guard = assertNoDoubleCylinderAmplification(policy);
    if (!guard.ok) return { ok: false, reason: guard.reason };
    if (!policy.useRayTransportField) {
      if (_looksLikeTransportField(field)) return { ok: false, reason: 'legacy_model_received_transport_field' };
      return { ok: true };
    }
    var validated = validateIOLPlaneField(field);
    if (!validated.ok) return transportFailure(policy.modelVersion, 'transport_field_' + validated.reason, validated);
    return { ok: true, fieldValidation: validated };
  }

  function assertRuntimeCylinderAmplification(policy, runtime) {
    var guard = assertNoDoubleCylinderAmplification(policy);
    if (!guard.ok) return { ok: false, reason: guard.reason };
    if (!runtime || typeof runtime !== 'object') {
      return { ok: false, reason: 'missing_runtime_amplification' };
    }

    if (runtime.transportFieldUsed !== policy.useRayTransportField) {
      return { ok: false, reason: 'runtime_transport_field_flag_mismatch' };
    }
    if (runtime.physicalTransportApplied !== policy.transportCorneaToIOL) {
      return { ok: false, reason: 'runtime_physical_transport_flag_mismatch' };
    }

    var strings = ['seedSource', 'siaApplicationPlane', 'sourceCorneaField', 'candidateInputScaling'];
    for (var i = 0; i < strings.length; i++) {
      var key = strings[i];
      if (runtime[key] !== policy[key]) {
        return { ok: false, reason: 'runtime_' + key + '_mismatch' };
      }
    }

    if (policy.transportCorneaToIOL) {
      var beam = runtime.beamTransform || {};
      if (beam.cylinderMagnification !== 1
          || beam.scaleAlongAxis !== 1
          || beam.scalePerpendicular !== 1) {
        return { ok: false, reason: 'transport_model_non_identity_beam_magnification' };
      }
      if (runtime.appliedCornealToIolRatio !== 1) {
        return { ok: false, reason: 'transport_model_non_identity_Q_ratio' };
      }
      if (runtime.legacyKPlaneConversionApplied !== false) {
        return { ok: false, reason: 'transport_model_legacy_kplane_applied' };
      }
      if (runtime.legacySecondOrderRestored !== false) {
        return { ok: false, reason: 'transport_model_legacy_Z2_restored' };
      }
    } else {
      if (runtime.transportFieldUsed !== false || runtime.physicalTransportApplied !== false) {
        return { ok: false, reason: 'legacy_model_transport_runtime_active' };
      }
      var legacyBeam = runtime.beamTransform || {};
      if (!_finiteNumber(legacyBeam.cylinderMagnification)
          || !_finiteNumber(legacyBeam.scaleAlongAxis)
          || !_finiteNumber(legacyBeam.scalePerpendicular)
          || +legacyBeam.cylinderMagnification <= 0
          || +legacyBeam.scaleAlongAxis <= 0
          || +legacyBeam.scalePerpendicular <= 0) {
        return { ok: false, reason: 'legacy_model_invalid_beam_magnification' };
      }
    }
    return { ok: true };
  }

  function createRunContext(modelVersion, transportField, opts) {
    opts = opts || {};
    var policy = resolveCylinderPlanePolicy(modelVersion);
    var guard = assertNoDoubleCylinderAmplification(policy);
    if (!guard.ok) throw new Error('createRunContext: policy guard failed: ' + guard.reason);
    var transport = assertTransportInputs(policy, transportField);
    if (!transport.ok) throw new Error('createRunContext: ' + (transport.reason || 'transport_input_invalid'));
    var workflowProfile = opts.workflowProfile || WorkflowProfile.FULL_OPTIMIZER;
    var workflowPlan = resolveWorkflowPlan(workflowProfile);
    return {
      __ctx: true,
      gateVersion: 'R246_iol_plane_transport_gate_v1',
      modelVersion: modelVersion,
      policy: policy,
      workflowProfile: workflowProfile,
      workflowPlan: workflowPlan,
      runId: opts.runId || null,
      override: beamMagnificationOverrideFor(policy),
      counts: {},
      finalized: false,
      transportFieldValidation: transport.fieldValidation || null
    };
  }

  function recordStage(context, stage, usedModelVersion, opts) {
    if (!context || context.__ctx !== true) throw new Error('recordStage: invalid run context');
    if (context.finalized) throw new Error('recordStage: run context already finalized');
    if (ALL_STAGES.indexOf(stage) < 0) throw new Error('recordStage: unknown pipeline stage: ' + stage);
    if (usedModelVersion !== context.modelVersion) {
      throw new Error('recordStage: stage ' + stage + ' used foreign model '
        + usedModelVersion + ' (run is ' + context.modelVersion + ')');
    }
    if (STAGE_REQUIRES_RUNTIME_TRACE.indexOf(stage) >= 0) {
      var runtime = opts && opts.runtimeCylinderAmplification;
      if (!runtime) throw new Error('recordStage: runtime cylinder trace required for stage ' + stage);
      var checked = assertRuntimeCylinderAmplification(context.policy, runtime);
      if (!checked.ok) {
        throw new Error('recordStage: runtime cylinder trace invalid for '
          + stage + ': ' + checked.reason);
      }
    }
    context.counts[stage] = (context.counts[stage] || 0) + 1;
    return true;
  }

  function finalizeRunContext(context) {
    if (!context || context.__ctx !== true) return { ok: false, reason: 'invalid_run_context' };
    if (context.finalized) return { ok: false, reason: 'run_context_already_finalized' };
    var counts = context.counts;
    var plan = context.workflowPlan;
    var bad = [];
    plan.exactlyOne.forEach(function (stage) {
      if ((counts[stage] || 0) !== 1) bad.push({ stage: stage, expected: 'exactly_one', actual: counts[stage] || 0 });
    });
    plan.atLeastOne.forEach(function (stage) {
      if ((counts[stage] || 0) < 1) bad.push({ stage: stage, expected: 'at_least_one', actual: counts[stage] || 0 });
    });
    context.finalized = true;
    if (bad.length) {
      return {
        ok: false,
        reason: 'atomic_trace_cardinality_failed',
        workflowProfile: context.workflowProfile,
        stages: bad
      };
    }
    var snapshot = {};
    Object.keys(counts).forEach(function (key) { snapshot[key] = counts[key]; });
    return {
      ok: true,
      gateVersion: context.gateVersion,
      modelVersion: context.modelVersion,
      workflowProfile: context.workflowProfile,
      runId: context.runId,
      counts: Object.freeze(snapshot)
    };
  }

  function transportFailure(modelVersion, reason, detail) {
    return {
      ok: false,
      modelVersion: modelVersion,
      reason: reason,
      detail: detail || null,
      noClinicalFallbackApplied: true
    };
  }

  return {
    OpticalModel: OpticalModel,
    WorkflowProfile: WorkflowProfile,
    ALL_STAGES: ALL_STAGES,
    STAGE_REQUIRES_RUNTIME_TRACE: STAGE_REQUIRES_RUNTIME_TRACE,
    REQUIRED_POLICY_FIELDS: REQUIRED_POLICY_FIELDS,
    resolveCylinderPlanePolicy: resolveCylinderPlanePolicy,
    resolveWorkflowPlan: resolveWorkflowPlan,
    validatePolicy: validatePolicy,
    validateIOLPlaneField: validateIOLPlaneField,
    assertNoDoubleCylinderAmplification: assertNoDoubleCylinderAmplification,
    beamMagnificationOverrideFor: beamMagnificationOverrideFor,
    assertTransportInputs: assertTransportInputs,
    assertRuntimeCylinderAmplification: assertRuntimeCylinderAmplification,
    createRunContext: createRunContext,
    recordStage: recordStage,
    finalizeRunContext: finalizeRunContext,
    transportFailure: transportFailure
  };
});
