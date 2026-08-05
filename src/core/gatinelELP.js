// src/core/gatinelELP.js
// ============================================================
//   Gatinel ELP prediction module — extracted from GRACE v52
// ============================================================
//
// References (R82 — added explicit citations) :
//
//   [1] Gatinel D, Debellemanière G, Saad A, Malet J.
//       "Relationship between intraocular lens power and ocular refraction
//       variations." J Cataract Refract Surg. 2025 Jun 1;51(6):488–495.
//       doi: 10.1097/j.jcrs.0000000000001633. PMID: 40053608.
//       — Gives the closed-form IOL-power adjustment ratio Q = ∂P/∂R
//         = n²/(n − E·K)² that AIOLsci uses for cornea→IOL toric scaling.
//
//   [2] Gatinel D, Malet J.
//       "IOL Power Calculation in Cataract Surgery: Closed-Form
//       Sensitivities to Biometric Uncertainties." Applied Optics 2026,
//       in press.
//       — Generalises the sensitivity calculus (∂R/∂K, ∂R/∂L, ∂R/∂E,
//         ∂R/∂P) from a single implicit paraxial vergence equation, with
//         explicit convention statements. Derives ΔR ≈ 0.0006(P² + 2KP)
//         ΔE_mm as a corollary of ∂R/∂E. §3.E discusses the toric-IOL
//         implication (anisotropic Q at K_flat / K_steep), implemented
//         in src/analysis/toricOptimizer.js.
//
//   [3] Gatinel D, Debellemanière G, Saad A, Rampat R, Wallerstein A,
//       Gauvin M, Malet J. "A simplified method to minimize systematic
//       bias of single-optimized intraocular lens power calculation
//       formulas." Am J Ophthalmol. 2023;253:65–73.
//       — Introduced the empirical ΔR ≈ 0.0006(P² + 2KP)ΔE_mm relation.
//
//   [4] Gatinel D, Debellemanière G, Saad A, Malet J.
//       "Theoretical relationship among effective lens position,
//       predicted refraction, and corneal and intraocular lens power
//       in a pseudophakic eye model." Transl Vis Sci Technol.
//       2022;11(12):1.
//
// Standalone module providing four Gatinel ELP predictors (effective lens
// position, in mm) of increasing sophistication, trained on the same N=24138
// IOLMaster post-op dataset (Gatinel & Malet 2025/2026) :
//
//   1. SIMPLE       — 4-tier linear regression (degrades gracefully when LT,
//                     WTW or ACD are missing)
//                     · Tier 0 : AL + K + A_const
//                     · Tier 1 : + ACD
//                     · Tier 2 : + LT
//                     · Tier 3 : + WTW
//                     σ_ELP ≈ 0.37 mm (Tier 3) → 0.59 mm (Tier 1)
//
//   2. BASIC        — A-agnostic 9-feature linear regression with
//                     per-IOL debiasing and F²-weighted training.
//                     Includes an "extreme cornea" correction gated on short
//                     AL or flat K.   σ_ELP ≈ 0.376 mm.
//
//   3. AWARE        — Basic + A-constant residual correction
//                     ΔELP = f(A−A_REF, u = P²+2KP).  Use when the IOL
//                     A-constant is known.  σ_ELP ≈ 0.40 mm on residuals.
//
//   4. NEURAL (v4)  — MLP 7→32(ReLU)→16(ReLU)→2 (μ + log σ²).
//                     Inputs : ACD, AL, K, LT, WTW, A_const, CCT.
//                     Output : { mu_E_mm, sigma_E_mm (heteroscedastic) }.
//                     σ_ELP ≈ 0.39 mm overall.
//
// All four return E_mm ∈ [2, 8] (hard clamp).
//
// ── API (AstigLab / AIOLSci-compatible) ───────────────────────────────────
//   window.gatinelELP = {
//     predict(bio, opts) → { E_mm, sigma_E_mm, model_id, confidence,
//                            source, tier?, jacobian? }
//
//     // direct backends if you want to bypass auto-selection
//     predictSimple(bio, A_const)
//     predictBasic(bio)
//     predictAware(bio, A_const, P_iol_D)   // returns delta to add to Basic
//     predictNeural(bio, A_const)
//
//     // helpers
//     estimateLT(AL_mm)
//     constants: { A_REF, GS_T0..3, GB_*, GA_*, GN_* }
//   }
//
// Drop-in compatibility with src/core/toricSynth.js setELPPredictor() :
//
//   window.toricSynth.setELPPredictor(function (bio) {
//     return window.gatinelELP.predict(bio, { model: 'neural' });
//   });
//
// ── Bio object shape (all in millimetres unless noted) ────────────────────
//   bio.AL_mm       — axial length              (required)
//   bio.K_mean_D    — mean keratometry (D)       (required for tier ≥ 0)
//   bio.ACD_mm      — anterior chamber depth     (optional, tier ≥ 1)
//   bio.LT_mm       — lens thickness             (optional, tier ≥ 2)
//   bio.WTW_mm      — white-to-white             (optional, tier ≥ 3)
//   bio.CCT_um      — central corneal thickness  (optional, default 547 µm)
//   bio.A_const     — IOL A-constant             (optional, default A_REF)
//   bio.P_iol_D     — expected IOL power (D)     (optional, used by Aware)
//
// Round 32 (AstigLab) — first integration draft.  Not loaded by index.html
// yet; add a <script src="src/core/gatinelELP.js"></script> tag before
// astigLabBoot.js when ready to enable.
// ────────────────────────────────────────────────────────────────────────

(function () {
  'use strict';

  // ═══════════════════════════════════════════════════════════════════════
  //  CONSTANTS — extracted verbatim from GRACE_v52_Rp.html
  // ═══════════════════════════════════════════════════════════════════════
  var A_REF = 118.7;  // SRK/T-style reference A-constant

  // ═══════════════════════════════════════════════════════════════════════
  //  GRACE_v8 PHASE B — IOL CATALOG + CONVENTION HELPERS
  // ═══════════════════════════════════════════════════════════════════════
  // Additive enrichment of the public API.  Adds :
  //   • IOL_CATALOG    : 35 IOLs with published A-constants (IOLCon/ULIB/mfg)
  //                       + back-solved ELP observations from validation cohorts
  //   • lookupIOL(name): resolve any IOL alias (case-insensitive, fuzzy) to a
  //                       catalog entry; used to auto-fill A_const in predict()
  //   • LEGACY_HOLLADAY_TO_BASIC_ALIGNMENT_MM = 0.889 — historical
  //     population-level alignment used only while training the no-AL
  //     Pentacam tiers.  It is NOT an optical displacement to add to a
  //     Gatinel ELP at inference.
  //   • _warnOnce()    : deduplicated console warning helper
  //
  // None of these changes the output value of `E_mm` for existing callers.
  // They add fields (`E_mm_physical`, `SE_pred_D`, `iol_resolved`,
  // `warnings`) and a single warning when predict() is called without A_const
  // AND without iol_id — suppressible via opts.silent = true.

  var LEGACY_HOLLADAY_TO_BASIC_ALIGNMENT_MM = 0.889;
  // Backward-compatible name retained for callers that inspect constants.
  // The current Gatinel equation uses BASIC E_mm directly, hence zero shift.
  var CONVENTION_SHIFT_BASIC_TO_PHYSICAL_MM = 0.0;

  // ═══════════════════════════════════════════════════════════════════════
  //  ANATOMICAL IOL POSITION PRIOR — optical ELP → TILP / IOL envelope
  // ═══════════════════════════════════════════════════════════════════════
  // The applications position the measured transmitted IOL wavefront at the
  // operational optical ELP.  That thin phase plane is not guaranteed to be
  // a literal surface, nor even to lie inside the physical IOL.
  //
  // Two mappings are therefore kept explicit:
  //   1. gatinel_model_convention
  //      The frozen Gatinel vergence equation consumes BASIC E_mm directly;
  //      this formula-specific effective plane is therefore also the plane at
  //      which the applications position the IOL wavefront.  It is not proven
  //      to be a literal thick-lens principal plane. The anatomical bridge is
  //      family-aware when the IOL can be identified, and otherwise uses a
  //      de-duplicated multi-family prior. This channel never moves the
  //      optical phase plane or changes the frozen Gatinel prediction.
  //   2. generic_principal_plane
  //      For a manual optical principal plane without a Gatinel model value,
  //      subtract a power-agnostic h1 prior derived from the exact FineVision
  //      and MX60 geometries over their common 10–34 D range.
  //
  // These are research priors, not manufacturer geometry.  They are exposed
  // with uncertainty so GRACE / Monte-Carlo layers can propagate them and so
  // renderers never present the inferred IOL envelope as a measurement.
  var ANATOMIC_IOL_PRIOR = {
    version: 'tilp_family_bridge_tvst_2026_08_03',
    // Canonical sign: measured anterior IOL surface minus Gatinel BASIC.
    gatinel_generic_face_minus_basic_mm: 0.08526,
    gatinel_generic_face_minus_basic_sigma_mm: 0.22950,
    gatinel_generic_n_eyes: 315,
    gatinel_generic_n_patients_min: 121,
    family_priors: {
      finevision: {
        label: 'FineVision', n_eyes: 48,
        face_minus_basic_mm: -0.03323, sigma_mm: 0.16958,
        evidence: 'v40 documented anatomy + TVST prospective spreadsheet'
      },
      tecnis_eyhance: {
        label: 'Tecnis Eyhance (DIB/DIU/ICB)', n_eyes: 130,
        face_minus_basic_mm: 0.15154, sigma_mm: 0.16279,
        evidence: 'postoperative-anatomy export + TVST prospective spreadsheet'
      },
      tecnis_dcb: {
        label: 'Tecnis DCB', n_eyes: 40,
        face_minus_basic_mm: 0.08817, sigma_mm: 0.19078,
        evidence: 'TVST prospective spreadsheet'
      },
      vivinex: {
        label: 'Hoya Vivinex', n_eyes: 41,
        face_minus_basic_mm: -0.0530, sigma_mm: 0.2561,
        evidence: 'postoperative-anatomy export'
      },
      asphina: {
        label: 'Zeiss CT Asphina', n_eyes: 9,
        face_minus_basic_mm: -0.0539, sigma_mm: 0.1336,
        evidence: 'documented postoperative anatomy; small sample'
      },
      artis: {
        label: 'Cristalens Artis', n_eyes: 21,
        face_minus_basic_mm: 0.3316, sigma_mm: 0.2636,
        evidence: 'postoperative-anatomy export'
      }
    },
    // Backward-compatible aliases. optical - anterior = -(face - BASIC).
    gatinel_optical_to_anterior_mm: -0.08526,
    gatinel_optical_to_anterior_sigma_mm: 0.22950,
    generic_h1_mm: 0.331,
    generic_h1_sigma_mm: 0.150,
    generic_thickness_mm: 0.775,
    generic_thickness_sigma_mm: 0.283,
    default_CCT_mm: 0.547,
    default_CCT_sigma_mm: 0.040,
    measured_CCT_sigma_mm: 0.010,
    evidence: {
      exact_geometry_families: ['FineVision', 'MX60'],
      exact_geometry_common_power_range_D: [10, 34],
      finevision_postop_anatomy_n: 48,
      finevision_anterior_minus_basic_mean_mm: -0.03323,
      finevision_anterior_minus_basic_SD_mm: 0.16958,
      tvst_spreadsheet_n: 204,
      tvst_spreadsheet_patients_n: 121,
      tvst_spreadsheet_anterior_minus_basic_mean_mm: 0.11672,
      tvst_spreadsheet_anterior_minus_basic_SD_mm: 0.16821,
      all_unique_anatomy_n: 315,
      all_unique_anatomy_anterior_minus_basic_mean_mm: 0.08526,
      all_unique_anatomy_anterior_minus_basic_SD_mm: 0.22950,
      finevision_legacy_shifted_minus_anterior_mean_mm: 0.881,
      historical_holladay_to_basic_alignment_mm:
        LEGACY_HOLLADAY_TO_BASIC_ALIGNMENT_MM,
      audit_same_eye_n: 20870,
      audit_direct_basic_MAE_D: 0.41735,
      audit_basic_plus_0_889_MAE_D: 1.24029
    }
  };

  function _finiteFirst(values) {
    for (var i = 0; i < values.length; i++) {
      var value = +values[i];
      if (Number.isFinite(value)) return value;
    }
    return NaN;
  }

  function _ci95(mean, sigma) {
    if (!Number.isFinite(mean) || !Number.isFinite(sigma)) return [NaN, NaN];
    return [mean - 1.96 * sigma, mean + 1.96 * sigma];
  }

  function _normaliseAnatomicIOLText(value) {
    return String(value == null ? '' : value).toLowerCase().replace(/[^a-z0-9]+/g, '');
  }

  function _resolveAnatomicFamilyPrior(input, opts) {
    input = input || {};
    opts = opts || {};
    var candidates = [
      opts.iol_id, opts.iol_name, opts.iol_family, opts.implant_id,
      input.iol_id, input.iol_name, input.iol_family, input.implant_id
    ];
    var joined = '';
    for (var i = 0; i < candidates.length; i++) {
      if (candidates[i] != null && candidates[i] !== '') {
        joined += ' ' + _normaliseAnatomicIOLText(candidates[i]);
      }
    }
    var key = null;
    if (/finevision|podf|podft|physiolfv/.test(joined)) key = 'finevision';
    else if (/eyhance|dib00|\bdib\b|diu|icb00|\bicb\b/.test(joined)) key = 'tecnis_eyhance';
    else if (/dcb00|tecnisdcb|\bdcb\b/.test(joined)) key = 'tecnis_dcb';
    else if (/vivinex|xc1sp|xy1sp|xy1em/.test(joined)) key = 'vivinex';
    else if (/asphina|509mp/.test(joined)) key = 'asphina';
    else if (/artis/.test(joined)) key = 'artis';
    var prior = key && ANATOMIC_IOL_PRIOR.family_priors[key];
    if (!prior) {
      return {
        id: 'generic_multifamily',
        label: 'unidentified IOL family',
        n_eyes: ANATOMIC_IOL_PRIOR.gatinel_generic_n_eyes,
        face_minus_basic_mm: ANATOMIC_IOL_PRIOR.gatinel_generic_face_minus_basic_mm,
        sigma_mm: ANATOMIC_IOL_PRIOR.gatinel_generic_face_minus_basic_sigma_mm,
        match_status: 'generic_fallback',
        evidence: 'de-duplicated multi-family postoperative-anatomy cohort'
      };
    }
    return {
      id: key,
      label: prior.label,
      n_eyes: prior.n_eyes,
      face_minus_basic_mm: prior.face_minus_basic_mm,
      sigma_mm: prior.sigma_mm,
      match_status: 'family_specific',
      evidence: prior.evidence
    };
  }

  /**
   * Estimate the anatomical IOL envelope without requiring IOL power.
   *
   * Input aliases (all optional except an optical/model ELP):
   *   opticalELP_mm / E_mm_optical / E_mm_physical / ELP_mm
   *   modelELP_mm   / E_mm_model
   *   sigmaELP_mm   / sigma_E_mm
   *   CCT_um / CCT_mm
   *
   * opts.mappingMode:
   *   'auto' (default), 'gatinel_model_convention', or
   *   'generic_principal_plane'.
   */
  function estimateAnatomicIOLPosition(input, opts) {
    input = input || {};
    opts = opts || {};
    var opticalELP = _finiteFirst([
      input.opticalELP_mm, input.E_mm_optical, input.E_mm_physical,
      input.ELP_mm, input.E_mm
    ]);
    var modelELP = _finiteFirst([input.modelELP_mm, input.E_mm_model]);
    var sigmaELP = _finiteFirst([input.sigmaELP_mm, input.sigma_E_mm]);
    if (!Number.isFinite(sigmaELP) || sigmaELP < 0) sigmaELP = 0.25;

    var cctMm = _finiteFirst([input.CCT_mm]);
    var cctMeasured = Number.isFinite(cctMm) && cctMm > 0;
    if (!cctMeasured && Number.isFinite(+input.CCT_um) && +input.CCT_um > 0) {
      cctMm = +input.CCT_um / 1000;
      cctMeasured = true;
    }
    if (!cctMeasured) cctMm = ANATOMIC_IOL_PRIOR.default_CCT_mm;
    var sigmaCCT = cctMeasured
      ? ANATOMIC_IOL_PRIOR.measured_CCT_sigma_mm
      : ANATOMIC_IOL_PRIOR.default_CCT_sigma_mm;

    var requestedMode = opts.mappingMode || input.mappingMode || 'auto';
    var mappingMode = requestedMode;
    if (mappingMode === 'auto') {
      mappingMode = Number.isFinite(modelELP)
        ? 'gatinel_model_convention' : 'generic_principal_plane';
    }
    if (mappingMode !== 'gatinel_model_convention'
        && mappingMode !== 'generic_principal_plane') {
      mappingMode = 'generic_principal_plane';
    }

    var ignoredLegacyShiftedInput = false;
    if (mappingMode === 'gatinel_model_convention' && Number.isFinite(modelELP)) {
      ignoredLegacyShiftedInput = Number.isFinite(opticalELP)
        && Math.abs(opticalELP - modelELP) > 1e-9;
      // The model output is authoritative in the frozen Gatinel equation.
      opticalELP = modelELP;
    }
    if (!Number.isFinite(opticalELP)) {
      return {
        ok: false,
        status: 'unavailable_missing_optical_elp',
        mapping_mode: mappingMode,
        geometry_source: 'power_agnostic_research_prior',
        power_used: false,
        prior_version: ANATOMIC_IOL_PRIOR.version
      };
    }

    var opticalToAnterior;
    var sigmaBridge;
    var mappingSource;
    var familyPrior = null;
    if (mappingMode === 'gatinel_model_convention') {
      familyPrior = _resolveAnatomicFamilyPrior(input, opts);
      opticalToAnterior = -familyPrior.face_minus_basic_mm;
      sigmaBridge = familyPrior.sigma_mm;
      mappingSource = Number.isFinite(modelELP)
        ? 'gatinel_BASIC_effective_plane_with_' + familyPrior.id + '_anterior_surface_prior'
        : 'gatinel_effective_plane_with_' + familyPrior.id + '_anterior_surface_prior';
    } else {
      opticalToAnterior = ANATOMIC_IOL_PRIOR.generic_h1_mm;
      sigmaBridge = ANATOMIC_IOL_PRIOR.generic_h1_sigma_mm;
      mappingSource = 'FineVision_MX60_equal_family_generic_h1_prior';
    }

    var anteriorVertex = opticalELP - opticalToAnterior;
    var sigmaAnterior = Math.sqrt(sigmaELP * sigmaELP + sigmaBridge * sigmaBridge);
    var tilp = anteriorVertex - cctMm;
    var sigmaTILP = Math.sqrt(sigmaAnterior * sigmaAnterior + sigmaCCT * sigmaCCT);
    var thickness = ANATOMIC_IOL_PRIOR.generic_thickness_mm;
    var sigmaThickness = ANATOMIC_IOL_PRIOR.generic_thickness_sigma_mm;
    var posteriorVertex = anteriorVertex + thickness;
    var sigmaPosterior = Math.sqrt(
      sigmaAnterior * sigmaAnterior + sigmaThickness * sigmaThickness
    );
    var posteriorGap = opticalELP - posteriorVertex;
    var posteriorGapSigma = Math.sqrt(
      sigmaBridge * sigmaBridge + sigmaThickness * sigmaThickness
    );
    var anteriorGap = opticalELP - anteriorVertex;
    var opticalRegion = mappingMode === 'gatinel_model_convention'
      ? 'near_or_across_uncertain_anterior_surface'
      : (opticalToAnterior < 0
          ? 'anterior_to_nominal_IOL_envelope'
          : (opticalToAnterior <= thickness
              ? 'inside_nominal_IOL_envelope'
              : 'posterior_to_nominal_IOL_envelope'));
    if (mappingMode !== 'gatinel_model_convention'
        && Math.abs(posteriorGap) <= posteriorGapSigma) {
      opticalRegion = 'near_or_across_uncertain_posterior_surface';
    }

    var warnings = [
      'Anatomical IOL position is inferred from a power-agnostic research prior; it is not a postoperative measurement.',
      'The Gatinel ELP is a formula-specific effective vergence plane; it is not proven to be a literal thick-lens principal plane.'
    ];
    if (familyPrior && familyPrior.match_status === 'generic_fallback') {
      warnings.push('The IOL family was not identified; the displayed anatomical envelope uses a broad multi-family prior (n=' + familyPrior.n_eyes + ').');
    } else if (familyPrior && familyPrior.n_eyes < 15) {
      warnings.push('The family-specific anatomical bridge is based on only ' + familyPrior.n_eyes + ' eyes and must be treated as low-evidence.');
    }
    if (ignoredLegacyShiftedInput) {
      warnings.push('A conflicting shifted E_mm_physical input was ignored: frozen Gatinel calculations use E_mm_model directly; +0.889 mm is historical training alignment only.');
    }
    if (!cctMeasured) {
      warnings.push('CCT was unavailable; 0.547 mm was used with additional uncertainty.');
    }

    return {
      ok: true,
      status: familyPrior && familyPrior.match_status === 'family_specific'
        ? 'family_specific_research_prior_not_clinically_validated'
        : 'generic_research_prior_not_clinically_validated',
      reference: {
        optical_ELP: 'anterior_corneal_vertex',
        anterior_IOL_surface: 'anterior_corneal_vertex',
        TILP: 'posterior_corneal_surface_to_anterior_IOL_surface'
      },
      mapping_mode: mappingMode,
      mapping_source: mappingSource,
      geometry_source: mappingMode === 'gatinel_model_convention'
        ? 'empirical_postoperative_anterior_surface_bridge_plus_generic_thickness'
        : 'power_agnostic_FineVision_MX60_principal_plane_prior',
      power_used: false,
      prior_version: ANATOMIC_IOL_PRIOR.version,
      optical_ELP_mm: opticalELP,
      sigma_optical_ELP_mm: sigmaELP,
      optical_to_anterior_surface_mm: opticalToAnterior,
      sigma_optical_to_anterior_surface_mm: sigmaBridge,
      anterior_surface_minus_optical_ELP_mm: -opticalToAnterior,
      sigma_anterior_surface_minus_optical_ELP_mm: sigmaBridge,
      anatomy_bridge_prior: familyPrior,
      iol_family_prior_id: familyPrior ? familyPrior.id : null,
      iol_family_prior_label: familyPrior ? familyPrior.label : null,
      iol_family_prior_n_eyes: familyPrior ? familyPrior.n_eyes : null,
      iol_family_match_status: familyPrior ? familyPrior.match_status : null,
      anatomy_is_patient_measurement: false,
      anterior_IOL_surface_from_vertex_mm: anteriorVertex,
      sigma_anterior_IOL_surface_mm: sigmaAnterior,
      anterior_IOL_surface_CI95_mm: _ci95(anteriorVertex, sigmaAnterior),
      CCT_mm: cctMm,
      CCT_source: cctMeasured ? 'measured_or_imported' : 'population_default',
      TILP_mm: tilp,
      sigma_TILP_mm: sigmaTILP,
      TILP_CI95_mm: _ci95(tilp, sigmaTILP),
      IOL_thickness_prior_mm: thickness,
      sigma_IOL_thickness_mm: sigmaThickness,
      posterior_IOL_surface_from_vertex_mm: posteriorVertex,
      sigma_posterior_IOL_surface_mm: sigmaPosterior,
      posterior_IOL_surface_CI95_mm: _ci95(posteriorVertex, sigmaPosterior),
      optical_plane_nominal_region: opticalRegion,
      optical_plane_minus_nominal_anterior_surface_mm: anteriorGap,
      optical_plane_minus_nominal_posterior_surface_mm: posteriorGap,
      evidence: ANATOMIC_IOL_PRIOR.evidence,
      warnings: warnings
    };
  }

  // ═══════════════════════════════════════════════════════════════════════
  //  GRACE_v8 PHASE D-light + D-full — AL polynomial SE residual boost
  // ═══════════════════════════════════════════════════════════════════════
  //
  //  D-light (a1, a2) — quadratic, trained on n=3689 (Gatinel+DrBrenner+Yeo).
  //  D-full  (a3)    — cubic correction, trained on Peter Hoffman n=2775
  //                    (10-fold CV by patient), targets extreme eyes
  //                    (AL ≤ 22 mm and AL ≥ 26 mm).
  //
  //    boost(AL) = a1 · x  +  a2 · x²  +  a3 · x³        x = AL − 23.7
  //    SE_corrected = SE_predicted − boost(AL)
  //
  // Per-AL-bin verdict on Peter Hoffman (n=2775, RMS in D) :
  //
  //                       LOO seul   LOO + boost   Δ
  //    AL ∈ [20, 22)       0.758       0.607     −0.151  ✓ short gain
  //    AL ∈ [22, 22.5)     0.465       0.398     −0.067  ✓ short gain
  //    AL ∈ [22.5, 26)    core average            ≈ neutral (one bin +0.008)
  //    AL ∈ [26, 28)       0.637       0.451     −0.186  ★ long gain
  //    AL ∈ [28, 32)       1.080       0.614     −0.466  ★ long gain
  //
  //  Pooled  RMS  0.481 → 0.409  (−0.072 D)   %≤0.5D  73.3 % → 80.5 %  (+7.2 pp).
  //
  //  Sole "regression" : bin [24.0, 24.5), Δ = +0.008 D (n=339) — below the
  //  clinically meaningful threshold (Hill ≈ 0.025 D RMS) and intrinsic to
  //  any non-zero boost shift on the central bin.  Boost remains OPT-IN by
  //  default :  predict(bio, { use_al_boost: true })
  //
  // Helper :  gatinelELP.alBoost(AL).

  var AL_BOOST_REF = 23.7;
  var AL_BOOST_A1  = -0.199548;   // D-light linear
  var AL_BOOST_A2  = -0.028374;   // D-light quadratic
  var AL_BOOST_A3  = +0.004728;   // D-full cubic (Peter Hoffman, k=10 CV by patient)

  function alBoost(AL) {
    if (!Number.isFinite(+AL)) return 0;
    var x = (+AL) - AL_BOOST_REF;
    return AL_BOOST_A1 * x + AL_BOOST_A2 * x * x + AL_BOOST_A3 * x * x * x;
  }

  var IOL_CATALOG = [
    {id:"tecnis_dcb00",aliases:["DCB00","DCB","TECNIS DCB00","TECNIS 1P DCB00"],manufacturer:"J&J",family:"Tecnis monofocal 1P aspheric",A_const_optical:119.3,A_const_us:118.8,ELP_back_solved_mm:5.89,n_observed:40,source:"IOLCon",confidence:"hybrid"},
    {id:"tecnis_pcb00",aliases:["PCB00","PCB","TECNIS PCB00"],manufacturer:"J&J",family:"Tecnis monofocal 1P preloaded",A_const_optical:119.3,A_const_us:118.8,ELP_back_solved_mm:null,n_observed:0,source:"IOLCon",confidence:"published"},
    {id:"tecnis_zcb00",aliases:["ZCB00","TECNIS ZCB00","TECNIS 1P ZCB00"],manufacturer:"J&J",family:"Tecnis monofocal 1P (legacy code)",A_const_optical:119.3,A_const_us:118.8,ELP_back_solved_mm:5.878,n_observed:465,source:"IOLCon",confidence:"hybrid"},
    {id:"tecnis_eyhance_dib00",aliases:["DIB00","DIB","TECNIS EYHANCE DIB00","TECNIS EYHANCE"],manufacturer:"J&J",family:"Tecnis Eyhance (monofocal+ EDOF-light)",A_const_optical:119.3,A_const_us:118.8,ELP_back_solved_mm:5.821,n_observed:159,source:"IOLCon",confidence:"hybrid"},
    {id:"tecnis_eyhance_icb00",aliases:["ICB00","ICB","TECNIS EYHANCE ICB00"],manufacturer:"J&J",family:"Tecnis Eyhance preloaded",A_const_optical:119.3,A_const_us:118.8,ELP_back_solved_mm:null,n_observed:0,source:"IOLCon",confidence:"published"},
    {id:"tecnis_zcu",aliases:["ZCU150","ZCU225","ZCU300","ZCU","TECNIS TORIC ZCU"],manufacturer:"J&J",family:"Tecnis Toric II monofocal",A_const_optical:119.3,A_const_us:118.8,ELP_back_solved_mm:null,n_observed:0,source:"IOLCon",confidence:"published"},
    {id:"tecnis_diu",aliases:["DIU150","DIU225","DIU300","DIU375","DIU","TECNIS EYHANCE TORIC II"],manufacturer:"J&J",family:"Tecnis Eyhance Toric II",A_const_optical:119.3,A_const_us:118.8,ELP_back_solved_mm:null,n_observed:0,source:"IOLCon",confidence:"published"},
    {id:"tecnis_zxr00",aliases:["ZXR00","TECNIS SYMFONY"],manufacturer:"J&J",family:"Tecnis Symfony EDOF",A_const_optical:119.3,A_const_us:118.8,ELP_back_solved_mm:null,n_observed:0,source:"IOLCon",confidence:"published"},
    {id:"tecnis_synergy",aliases:["Tecnis Synergy","DFR00V","SYNERGY"],manufacturer:"J&J",family:"Tecnis Synergy EDOF+",A_const_optical:119.3,A_const_us:118.8,ELP_back_solved_mm:5.741,n_observed:43,source:"manufacturer",confidence:"hybrid"},
    {id:"physiol_finevision_pod_f",aliases:["FineVision Pod F","FineVision POD F","FV","FINEVISION POD F"],manufacturer:"PhysIOL (BVI)",family:"FineVision trifocal POD F",A_const_optical:118.9,A_const_us:118.5,ELP_back_solved_mm:null,n_observed:0,source:"IOLCon+user",confidence:"published"},
    {id:"physiol_finevision_pod_ft",aliases:["FineVision Pod TFT","FineVision POD FT","POD FT"],manufacturer:"PhysIOL (BVI)",family:"FineVision trifocal toric POD FT",A_const_optical:118.9,A_const_us:118.5,ELP_back_solved_mm:5.832,n_observed:138,source:"manufacturer",confidence:"hybrid"},
    {id:"physiol_finevision_tf",aliases:["FineVision TF","FIneVision TF","FV TF"],manufacturer:"PhysIOL (BVI)",family:"FineVision trifocal TF",A_const_optical:118.9,A_const_us:118.5,ELP_back_solved_mm:5.723,n_observed:248,source:"manufacturer",confidence:"hybrid"},
    {id:"physiol_isopure_123",aliases:["ISOPURE 123","IsoPure 123","ISOPURE"],manufacturer:"PhysIOL (BVI)",family:"IsoPure monofocal",A_const_optical:118.5,A_const_us:118.0,ELP_back_solved_mm:5.868,n_observed:53,source:"manufacturer",confidence:"hybrid"},
    {id:"physiol_micropure",aliases:["MICROPURE123","MicroPure 123","MicroPure","BVI micropure"],manufacturer:"PhysIOL (BVI)",family:"MicroPure monofocal",A_const_optical:118.5,A_const_us:118.0,ELP_back_solved_mm:null,n_observed:0,source:"manufacturer",confidence:"published"},
    {id:"cristalens_artis_ple",aliases:["ARTIS PLE","Artis PL E","ARTIS"],manufacturer:"Cristalens",family:"ARTIS PL E monofocal aspheric",A_const_optical:118.5,A_const_us:118.0,ELP_back_solved_mm:6.145,n_observed:391,source:"manufacturer",confidence:"hybrid"},
    {id:"cristalens_artis_ple_toric",aliases:["ARTIS T PL E TORIC","ARTIS T"],manufacturer:"Cristalens",family:"ARTIS T PL E toric",A_const_optical:118.5,A_const_us:118.0,ELP_back_solved_mm:null,n_observed:0,source:"manufacturer",confidence:"published"},
    {id:"hoya_vivinex_xc1",aliases:["VIVINEX MULTISERT XC1-SP","VIVINEX XC1","XC1-SP"],manufacturer:"HOYA",family:"Vivinex Multisert XC1-SP monofocal",A_const_optical:118.7,A_const_us:118.2,ELP_back_solved_mm:5.716,n_observed:197,source:"manufacturer",confidence:"hybrid"},
    {id:"hoya_vivinex_xy1",aliases:["VIVINEX MULTISERT XY1-SP","VIVINEX XY1","XY1-SP"],manufacturer:"HOYA",family:"Vivinex Multisert XY1-SP monofocal",A_const_optical:118.7,A_const_us:118.2,ELP_back_solved_mm:5.741,n_observed:129,source:"manufacturer",confidence:"hybrid"},
    {id:"hoya_vivinex_impress_xy1_em",aliases:["VIVINEX IMPRESS XY1-EM","VIVINEX IMPRESS","XY1-EM"],manufacturer:"HOYA",family:"Vivinex Impress XY1-EM EDOF-light",A_const_optical:118.9,A_const_us:118.4,ELP_back_solved_mm:5.669,n_observed:32,source:"manufacturer",confidence:"hybrid"},
    {id:"alcon_acrysof_sa60at",aliases:["SA60AT","SN60AT","SA60AT/SN60AT","ACRYSOF IQ SA60AT","AAY"],manufacturer:"Alcon",family:"Acrysof IQ SA60AT/SN60AT monofocal aspheric",A_const_optical:119.0,A_const_us:118.4,ELP_back_solved_mm:5.424,n_observed:597,source:"IOLCon",confidence:"hybrid"},
    {id:"alcon_acrysof_ma60ac",aliases:["MA60AC","ACRYSOF MA60AC","MA60AC ACRYSOF MONOFOCAL 3 PIECES"],manufacturer:"Alcon",family:"Acrysof MA60AC monofocal 3-piece (legacy)",A_const_optical:118.4,A_const_us:117.9,ELP_back_solved_mm:5.413,n_observed:23,source:"ULIB",confidence:"hybrid"},
    {id:"alcon_clareon_cna0t0",aliases:["CNA0T0","CLAREON CNA0T0","CNA0T0 CLAREON AUTONOME MONOFOCAL"],manufacturer:"Alcon",family:"Clareon CNA0T0 autonome monofocal",A_const_optical:119.2,A_const_us:118.7,ELP_back_solved_mm:5.756,n_observed:44,source:"manufacturer",confidence:"hybrid"},
    {id:"alcon_acrysof_iq_aa",aliases:["AA","Aa","ACRYSOF IQ AA","AA-UV"],manufacturer:"Alcon",family:"Acrysof IQ AA monofocal",A_const_optical:119.0,A_const_us:118.4,ELP_back_solved_mm:null,n_observed:0,source:"ULIB",confidence:"published"},
    {id:"alcon_panoptix_tfnt00",aliases:["TFNT00","PANOPTIX","CNWTT0 CLAREON PANOPTIX TRIFOCAL"],manufacturer:"Alcon",family:"AcrySof IQ PanOptix Trifocal",A_const_optical:119.1,A_const_us:118.6,ELP_back_solved_mm:null,n_observed:0,source:"IOLCon",confidence:"published"},
    {id:"alcon_vivity_dft015",aliases:["DFT015","VIVITY","ACRYSOF IQ VIVITY","DFT015 ACRYSOF IQ VIVITY X-EDOF"],manufacturer:"Alcon",family:"AcrySof IQ Vivity X-EDOF",A_const_optical:119.1,A_const_us:118.6,ELP_back_solved_mm:null,n_observed:0,source:"IOLCon",confidence:"published"},
    {id:"bl_envista_mx60",aliases:["MX60","enVista MX60","ENVISTA","EnVista"],manufacturer:"Bausch+Lomb",family:"enVista MX60 monofocal aspheric",A_const_optical:119.1,A_const_us:118.6,ELP_back_solved_mm:5.851,n_observed:364,source:"IOLCon",confidence:"hybrid"},
    {id:"bl_akreos",aliases:["AKREOS","Akreos","B_L Akreos"],manufacturer:"Bausch+Lomb",family:"Akreos monofocal",A_const_optical:118.0,A_const_us:117.5,ELP_back_solved_mm:null,n_observed:0,source:"ULIB",confidence:"published"},
    {id:"bl_luxsmart",aliases:["LUXSMART","LuxSmart Precharge","LUXSMART PRECHARGE"],manufacturer:"Bausch+Lomb",family:"LuxSmart EDOF",A_const_optical:119.1,A_const_us:118.6,ELP_back_solved_mm:null,n_observed:0,source:"manufacturer",confidence:"published"},
    {id:"zeiss_ct_asphina_509mp",aliases:["CT ASPHINA 509MP","ASPHINA 509MP","CT ASPHINA"],manufacturer:"Zeiss",family:"CT Asphina 509MP monofocal",A_const_optical:118.4,A_const_us:117.9,ELP_back_solved_mm:5.203,n_observed:43,source:"manufacturer",confidence:"hybrid"},
    {id:"zeiss_809m",aliases:["809M","CT 809M","Carl Zeiss 809M"],manufacturer:"Zeiss",family:"Zeiss 809M monofocal",A_const_optical:118.0,A_const_us:117.5,ELP_back_solved_mm:null,n_observed:0,source:"manufacturer",confidence:"published"},
    {id:"zeiss_709m",aliases:["709M","CT 709M","Carl Zeiss 709M"],manufacturer:"Zeiss",family:"Zeiss 709M monofocal",A_const_optical:118.3,A_const_us:117.8,ELP_back_solved_mm:null,n_observed:0,source:"manufacturer",confidence:"published"},
    {id:"zeiss_at_lisa_839mp",aliases:["839MP","AT LISA 839MP","LISA tri"],manufacturer:"Zeiss",family:"AT LISA tri 839MP trifocal",A_const_optical:118.6,A_const_us:118.1,ELP_back_solved_mm:null,n_observed:0,source:"IOLCon",confidence:"published"},
    {id:"lentis_mf15",aliases:["MF15","LENTIS MPLUS MF15","Mplus MF15","LS-313MF15"],manufacturer:"Teleon (Oculentis)",family:"Lentis Mplus MF15 multifocal",A_const_optical:118.6,A_const_us:118.1,ELP_back_solved_mm:null,n_observed:0,source:"ULIB",confidence:"published"},
    {id:"alcon_sn6ad1",aliases:["SN6AD1","RESTOR SN6AD1"],manufacturer:"Alcon",family:"AcrySof ReSTOR SN6AD1 multifocal",A_const_optical:118.9,A_const_us:118.4,ELP_back_solved_mm:null,n_observed:0,source:"IOLCon",confidence:"published"},
    {id:"cornea_only",aliases:["No IOL (cornea only)","NO_IOL"],manufacturer:"—",family:"Cornea-only virtual implant",A_const_optical:null,A_const_us:null,ELP_back_solved_mm:null,n_observed:0,source:"AIOLsci_internal",confidence:"published"}
  ];

  function _normalizeIOLName(s) {
    return String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]+/g, '');
  }

  var _iolLookupIndex = null;
  function _buildIolLookupIndex() {
    if (_iolLookupIndex) return _iolLookupIndex;
    var idx = {};
    for (var i = 0; i < IOL_CATALOG.length; i++) {
      var entry = IOL_CATALOG[i];
      idx[_normalizeIOLName(entry.id)] = entry;
      if (entry.aliases) {
        for (var j = 0; j < entry.aliases.length; j++) {
          idx[_normalizeIOLName(entry.aliases[j])] = entry;
        }
      }
    }
    _iolLookupIndex = idx;
    return idx;
  }

  function lookupIOL(name) {
    if (name == null || name === '') return null;
    var idx = _buildIolLookupIndex();
    var norm = _normalizeIOLName(name);
    if (!norm) return null;
    // exact match
    if (idx[norm]) return idx[norm];
    // substring match (handle "MA60AC ACRYSOF MONOFOCAL 3 PIECES" → ma60ac)
    var bestMatch = null, bestKeyLen = 0;
    for (var key in idx) {
      if (!Object.prototype.hasOwnProperty.call(idx, key)) continue;
      if (key.length >= 3 && (norm.indexOf(key) >= 0 || key.indexOf(norm) >= 0)) {
        if (key.length > bestKeyLen) { bestMatch = idx[key]; bestKeyLen = key.length; }
      }
    }
    return bestMatch;
  }

  var _warnedOnceFlags = {};
  function _warnOnce(key, msg, silent) {
    if (silent) return;
    if (_warnedOnceFlags[key]) return;
    _warnedOnceFlags[key] = true;
    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[gatinelELP] ' + msg);
    }
  }

  // ── Gatinel SIMPLE — 4-tier linear regression coefficients ──
  // Tier 0 : [intercept, AL, K, A_const]
  // Tier 1 : [intercept, ACD, AL, K, A_const]
  // Tier 2 : [intercept, ACD, AL, K, LT, A_const]
  // Tier 3 : [intercept, ACD, AL, K, LT, WTW, A_const]
  var GS_T0 = [-48.748482, 0.188089, 0.046922, 0.394615];                                                       var GS_S0 = 0.461000;
  var GS_T1 = [252.848273, -0.112919, 0.167596, 0.098348, -2.154955];                                           var GS_S1 = 0.585292;
  var GS_T2 = [-63.33352, 0.412815, 0.144544, 0.056293, 0.165434, 0.505361];                                    var GS_S2 = 0.423170;
  var GS_T3 = [-38.202292, 0.504969, 0.126029, 0.046452, 0.224013, 0.092428, 0.287408];                         var GS_S3 = 0.367144;

  // ── Gatinel BASIC — 9-feature standardised linear regression ──
  // Features (in order) : AL_adj, ACD, K_elp, LT, WTW, CCT_mm, mLT, mWTW, mCCT
  // where m* are binary missingness masks (1 if the corresponding measurement
  // was imputed, 0 otherwise).  Inputs are (x − mean) / scale.
  var GB_MEAN  = [23.524269, 3.1656, 43.667389, 4.49128, 12.044929, 0.547939, 0.013384, 0.074789, 0.079737];
  var GB_SCALE = [1.585955, 0.386728, 1.601137, 0.405811, 0.446957, 0.034269, 0.114913, 0.263051, 0.270886];
  var GB_COEF  = [0.194167, 0.173848, 0.082179, 0.073833, 0.063524, 0.024097, 0.003675, 0.006825, 0.015684];
  var GB_B0    = 4.688153;
  var GB_SIG   = 0.376;   // σ_ELP residual (mm)

  // ── Gatinel AWARE — A-constant residual correction (ΔELP) ──
  // Features : (A−A_REF), u=P²+2KP, (A−A_REF)·u
  var GA_MEAN  = [-0.001405, 2287.905877, 14.647259];
  var GA_SCALE = [0.378772, 565.959479, 859.615509];
  var GA_COEF  = [1.114368, 0.054064, -0.59284];
  var GA_B0    = -0.209243;
  var GA_SIG   = 0.402139;

  // ── Gatinel PENTACAM (R72-bis) — 4-tier no-AL regression ──────────────
  // RIGOROUS training method (replaces the R72 distillation approach) :
  //
  //   1. Per-eye ELP back-solved on the IOLMaster N=21,132 dataset using
  //      the paraxial Holladay-1 thin-lens vergence equation :
  //         P = 1336/(AL − ELP)  −  1336·K_eff / (1336 − ELP·K_eff)
  //      where K_eff = K + SE_corneal and SE_corneal is the post-op
  //      spectacle refraction translated to the corneal plane via the
  //      12 mm vertex correction.
  //   2. Convention offset of −0.889 mm applied so the back-solved median
  //      (5.58 mm, anterior-lens convention) aligns with the GRACE BASIC
  //      output convention (median 4.69 mm).  This makes the Pentacam tier
  //      drop-in interchangeable with the other GRACE tiers.
  //   3. ACD converted from IOLMaster external (epithelium→lens) to
  //      Pentacam internal (endothelium→lens) via ACD_pen = ACD − CCT.
  //      The trained model expects INTERNAL ACD at inference, matching
  //      what src/io/pentacamParser.js extracts.  No CCT adjustment is
  //      needed at the call site.
  //   4. Coefficients fitted on a 80% training set (16,905 / 21,132 eyes),
  //      σ reported on an INDEPENDENT 20% holdout test set.  No
  //      distillation, no theoretical σ stacking — the σ printed below is
  //      the honest RMS error vs the back-solved ELP.
  //
  // Tier selection (auto, in predictPentacam) — picks the highest-feature
  // tier whose inputs are all available, falling back to P0 if only K +
  // ACD are present.
  //
  //   P0 : K + ACD_int                          σ_test ≈ 0.464 mm
  //   P1 : K + ACD_int + LT                     σ_test ≈ 0.435 mm
  //   P2 : K + ACD_int + LT + WTW               σ_test ≈ 0.436 mm
  //   P3 : K + ACD_int + LT + WTW + CCT         σ_test ≈ 0.433 mm
  //
  // These σ are realistic — they reflect the unavoidable cost of dropping
  // AL.  For comparison : GRACE BASIC (with AL) achieves σ ≈ 0.376 mm.
  //
  // Standardised : Xs = (X − mean) / scale, ELP = intercept + Σ coef·Xs.
  var GP_P0 = {
    name:   'P0', feat: ['K', 'ACD_int'],
    mean:   [43.618189, 2.604129],
    scale:  [1.569612,  0.371642],
    coef:   [-0.011308, 0.272559],
    b0:     4.705013, sigma: 0.464
  };
  var GP_P1 = {
    name:   'P1', feat: ['K', 'ACD_int', 'LT'],
    mean:   [43.618189, 2.604129, 4.496758],
    scale:  [1.569612,  0.371642, 0.404536],
    coef:   [-0.018805, 0.379213, 0.187279],
    b0:     4.705013, sigma: 0.435
  };
  var GP_P2 = {
    name:   'P2', feat: ['K', 'ACD_int', 'LT', 'WTW'],
    mean:   [43.598920, 2.608852, 4.486691, 12.070445],
    scale:  [1.572874,  0.369411, 0.400993,  0.461086],
    coef:   [-0.026653, 0.381403, 0.190522, -0.016593],
    b0:     4.709369, sigma: 0.436
  };
  var GP_P3 = {
    name:   'P3', feat: ['K', 'ACD_int', 'LT', 'WTW', 'CCT_mm'],
    mean:   [43.598920, 2.608852, 4.486691, 12.070445, 0.547421],
    scale:  [1.572874,  0.369411, 0.400993,  0.461086, 0.035244],
    coef:   [-0.018578, 0.386436, 0.190854, -0.013979, 0.054172],
    b0:     4.709369, sigma: 0.433
  };

  // ── R73 — K-LESS Pentacam tiers (for irregular corneas) ──────────────
  // Same training data and method as P0..P3, but keratometry is REMOVED
  // from the feature set.  These tiers are auto-selected when
  // assessCornealRegularity(bio) flags the cornea as 'moderate' or
  // 'severe' (keratoconus, post-laser, high asymmetry).  In such eyes the
  // measured K is unreliable and would bias the regular tiers.
  //
  // Empirically, dropping K barely degrades σ on a normal-cornea
  // population — but it eliminates the K-bias contribution for irregular
  // corneas, where it can save ~0.5–1.0 mm of systematic ELP error.
  //
  //   P0K0 : ACD_int                      σ_test ≈ 0.465 mm
  //   P1K0 : ACD_int + LT                 σ_test ≈ 0.436 mm
  //   P2K0 : ACD_int + LT + WTW           σ_test ≈ 0.437 mm
  //   P3K0 : ACD_int + LT + WTW + CCT     σ_test ≈ 0.434 mm
  var GP_P0K0 = {
    name:   'P0K0', feat: ['ACD_int'],
    mean:   [2.604129], scale: [0.371642], coef: [0.273095],
    b0:     4.705013, sigma: 0.465
  };
  var GP_P1K0 = {
    name:   'P1K0', feat: ['ACD_int', 'LT'],
    mean:   [2.604129, 4.496758],
    scale:  [0.371642, 0.404536],
    coef:   [0.379468, 0.186163],
    b0:     4.705013, sigma: 0.436
  };
  var GP_P2K0 = {
    name:   'P2K0', feat: ['ACD_int', 'LT', 'WTW'],
    mean:   [2.608852, 4.486691, 12.070445],
    scale:  [0.369411, 0.400993,  0.461086],
    coef:   [0.375681, 0.186534, -0.002808],
    b0:     4.709369, sigma: 0.437
  };
  var GP_P3K0 = {
    name:   'P3K0', feat: ['ACD_int', 'LT', 'WTW', 'CCT_mm'],
    mean:   [2.608852, 4.486691, 12.070445, 0.547421],
    scale:  [0.369411, 0.400993,  0.461086, 0.035244],
    coef:   [0.382715, 0.188135, -0.004432, 0.056313],
    b0:     4.709369, sigma: 0.434
  };

  // ── Gatinel NEURAL v4 — MLP 7→32→16→2 (μ + log σ²) ──
  // Inputs (standardised): ACD, AL, K, LT, WTW, A_const, CCT(µm)
  var GN_MEAN  = [3.181171, 23.737587, 43.609695, 4.484335, 12.078061, 118.861908, 547.166077];
  var GN_SCALE = [0.378304, 1.536074, 1.591966, 0.401338, 0.459329, 0.363128, 35.695808];
  var GN_W1 = [
    [-0.290724,0.137690,0.093889,-0.184936,0.272611,-0.028936,0.190474,-0.039490,-0.024975,0.232746,0.021409,0.016416,0.292846,-0.226300,0.120646,0.026749,-0.146201,0.205922,0.189591,-0.276738,0.127852,-0.176096,0.124346,-0.043095,0.321748,-0.202179,0.119774,0.111624,0.272551,0.006571,-0.087274,0.205324],
    [0.324742,-0.108928,-0.046309,0.203972,-0.115315,0.005928,-0.104442,0.173141,0.123087,-0.133456,-0.075675,-0.076756,-0.394281,-0.164378,-0.203009,-0.061105,-0.327112,-0.102740,0.457030,-0.613598,-0.018755,-0.088155,-0.131940,0.052963,0.337451,-0.300936,0.172506,-0.034785,0.371073,-0.079149,-0.090040,-0.563410],
    [-0.308307,-0.123503,0.021335,0.171279,0.438347,-0.152981,-0.156091,0.307187,-0.029117,0.028804,0.225934,-0.136643,-0.074520,-0.351536,-0.332071,-0.201463,-0.273776,-0.150442,0.523531,0.365929,0.328957,0.071713,-0.006710,0.157588,-0.299252,-0.029709,0.061599,-0.255865,0.030106,-0.013116,-0.276164,-0.329738],
    [0.238761,0.152406,0.152555,-0.150179,0.033542,-0.274942,-0.064159,0.127747,0.069473,-0.244905,0.079042,0.034809,0.033281,-0.237464,-0.250685,0.038440,-0.143992,0.114406,-0.211083,-0.039020,-0.119044,-0.113890,0.015114,-0.045522,-0.013243,-0.041821,0.104126,0.013874,0.162992,-0.080387,-0.019363,-0.309133],
    [-0.055496,-0.041235,0.195461,0.062155,-0.091979,0.261122,-0.039316,-0.141909,0.044389,0.053177,0.254989,0.036503,-0.027605,-0.230277,-0.061322,-0.038130,0.006019,-0.089632,0.208826,-0.191168,-0.196182,0.049280,-0.072525,-0.044376,-0.080259,0.259038,0.061087,-0.116232,-0.079182,0.192755,-0.200089,-0.092952],
    [-0.202756,-0.209632,-0.093078,0.044364,-0.311591,-0.145747,-0.682610,-0.301361,0.162391,0.225572,-0.139935,0.132461,0.112083,-0.037608,-0.370936,0.199627,-0.007390,0.090369,0.619219,-0.092259,-0.399833,-0.148336,0.003043,0.247863,0.490312,0.053985,0.056155,-0.188911,-0.314498,-0.069790,0.372740,0.223425],
    [0.337040,-0.103792,-0.209583,0.039180,0.186910,0.109883,0.030186,0.142440,0.057794,0.008471,0.141026,-0.086946,-0.187257,-0.102335,-0.277194,-0.155140,-0.385118,0.171337,0.234357,0.327376,-0.355454,0.149202,0.050645,-0.006867,-0.312778,0.095723,0.092397,0.144582,-0.415784,-0.023553,0.149834,0.320077]
  ];
  var GN_B1 = [0.061740,0.612014,0.487450,0.527980,0.261853,0.436904,-0.219767,-0.048704,0.612128,0.366441,0.537402,0.672157,0.629937,0.391327,-0.197071,0.612631,-0.208206,0.410524,-0.239102,-0.144971,0.030487,0.659252,0.685924,0.687315,0.005305,0.304520,0.622002,0.195156,0.424142,0.392930,-0.276383,-0.050427];
  var GN_W2 = [
    [0.076666,0.098739,0.205703,-0.021254,-0.163978,0.004786,-0.148684,-0.075066,0.115976,0.042038,0.069111,-0.123177,0.051761,0.135302,-0.074198,-0.178545],
    [0.087099,0.116979,0.009883,0.076130,0.499637,0.073231,0.170803,0.308390,0.172570,-0.030981,0.255075,-0.105268,0.204120,0.064681,0.215109,-0.064013],
    [-0.052844,-0.033681,0.056235,-0.093232,0.165869,-0.134941,0.155574,-0.000972,-0.080432,-0.077363,-0.028095,0.089220,0.015510,-0.275428,0.013230,-0.017652],
    [0.097205,0.118655,0.084128,-0.155898,0.239932,-0.076651,0.245922,0.367757,0.128512,-0.161850,0.357196,0.174802,0.222911,0.098655,0.082278,-0.102282],
    [0.064476,0.135090,0.187457,0.246016,0.152277,0.005678,0.010884,-0.080617,0.030787,0.109742,-0.112436,0.097920,-0.009750,0.087857,-0.069284,-0.043023],
    [-0.067844,-0.064104,-0.162109,-0.058447,0.342505,0.091303,0.126509,-0.060608,0.046324,0.022943,-0.050749,-0.015290,0.059898,-0.291008,0.049916,0.048471],
    [0.121216,0.089059,0.235646,0.039655,-0.429186,0.026872,0.134500,-0.351553,0.064435,-0.007725,-0.286343,0.019843,0.046288,-0.147354,0.009001,0.095937],
    [0.044616,-0.058143,0.004761,0.093160,0.051598,-0.141028,0.121487,-0.103936,0.173227,0.111827,-0.052647,0.002566,-0.201761,-0.135935,-0.188985,-0.083550],
    [0.115352,0.069329,0.227044,0.015322,0.422256,-0.176991,0.046151,0.305466,0.051855,0.044212,0.308010,0.106007,0.244480,0.051875,0.003581,0.169538],
    [0.108901,-0.089503,-0.046950,-0.073448,0.272646,-0.097157,0.098760,0.085342,0.040095,-0.140398,0.191651,0.010879,-0.085115,0.121843,0.007261,-0.099529],
    [-0.044199,0.119893,-0.053358,0.093103,0.426413,0.067750,0.062676,0.124029,-0.018801,0.059214,0.056027,0.100128,-0.115564,-0.213077,0.155829,0.120372],
    [0.126092,-0.034617,0.071427,0.167043,0.522182,-0.061607,-0.068366,0.295810,0.154801,0.073505,0.349007,-0.016038,-0.094200,-0.078618,0.153716,0.041882],
    [-0.190114,-0.255468,-0.126173,-0.290524,0.455896,-0.081683,-0.087992,0.139954,-0.132763,0.042116,0.364523,-0.023964,-0.120450,0.126738,-0.016510,-0.121538],
    [-0.154652,-0.017388,-0.098900,0.064338,0.248243,-0.175996,-0.143762,0.190942,-0.026595,0.145505,0.142120,0.056745,0.074429,-0.104791,-0.096320,-0.093425],
    [-0.155805,0.002110,0.184315,0.183163,-0.086881,0.105786,-0.016444,0.061795,0.009423,-0.179634,0.050995,-0.116160,0.066103,-0.112948,-0.142511,-0.030881],
    [-0.192358,-0.074086,-0.106404,0.023171,0.516808,-0.171580,0.115658,0.064659,-0.048826,-0.223956,0.312109,-0.009085,0.176191,-0.012388,0.189541,-0.091956],
    [-0.072182,0.098241,0.166550,0.001363,-0.002239,-0.119151,-0.039567,0.006978,-0.033583,-0.142924,-0.189111,-0.035596,-0.149484,-0.107307,-0.158471,0.070437],
    [0.013841,0.130628,-0.041507,-0.093185,0.539681,0.084896,0.010083,0.273367,0.087403,-0.045778,0.045649,-0.107010,0.082914,0.090746,0.209310,0.002051],
    [0.047291,0.200697,0.267569,0.122498,-0.218144,0.020461,0.130404,-0.024666,-0.005284,-0.157554,-0.272898,-0.036256,0.042241,0.035849,-0.076751,0.105600],
    [-0.179554,0.088743,0.099355,-0.139864,-0.026224,-0.145249,-0.050273,-0.078125,0.015247,-0.168258,0.126313,-0.135712,-0.101555,0.040468,-0.008729,-0.110517],
    [-0.153066,0.045369,0.128187,0.089114,0.179306,-0.182262,0.022202,-0.148190,0.001370,-0.045913,-0.149110,-0.042293,0.104159,-0.142095,0.026814,0.026716],
    [-0.168278,-0.030862,0.006346,-0.114284,0.464468,-0.086478,-0.067075,0.158794,0.096104,0.023821,0.255389,0.135034,0.183340,-0.099503,0.032092,0.148246],
    [-0.188287,-0.007903,-0.117853,0.042612,0.500305,-0.184861,-0.069940,0.393148,-0.031826,-0.082028,0.298537,0.214970,0.243008,0.106117,0.153990,0.068683],
    [-0.057617,-0.119580,-0.131848,-0.118386,0.412315,0.115480,0.163431,0.294176,0.012245,-0.146299,0.325717,0.125080,0.101541,-0.108921,0.082783,0.138477],
    [0.098001,0.213905,0.197987,-0.000302,-0.011916,0.023944,0.034487,0.001815,0.223687,0.036991,-0.109241,-0.159699,0.116513,-0.036011,-0.142715,-0.104759],
    [0.042369,-0.072532,-0.003777,0.118869,0.253328,0.062124,-0.185875,0.052009,-0.070637,-0.149832,-0.147656,0.047539,-0.134063,0.008227,-0.172060,-0.212179],
    [-0.156304,0.218455,0.034082,0.002929,0.116121,-0.082587,-0.023571,0.247843,0.063957,-0.119844,0.274890,0.172618,0.215720,-0.070974,0.004959,0.076921],
    [-0.138011,0.022094,0.059397,0.167252,0.194163,-0.110591,-0.005210,-0.134915,-0.088346,0.019637,-0.105662,-0.036224,0.092970,0.115846,0.115905,0.113062],
    [-0.129886,0.197809,0.210254,0.051679,-0.154687,-0.024530,0.143840,0.047198,-0.025911,0.072848,-0.042676,-0.147992,0.148480,-0.018982,0.005705,-0.035205],
    [-0.083328,-0.109700,-0.103719,0.041285,0.543261,0.118704,0.031669,0.155070,-0.014843,-0.090267,0.149842,-0.110835,0.016570,-0.127989,-0.019734,-0.107258],
    [0.038779,0.068247,0.061698,0.061698,0.053229,-0.062695,-0.020309,-0.079170,-0.093982,0.133858,-0.049667,-0.145922,-0.079842,0.022696,-0.114853,0.072006],
    [-0.163909,-0.072951,0.139608,-0.108662,0.187397,-0.191202,0.104340,-0.209455,0.000403,0.175639,0.102208,-0.127869,-0.203512,0.158488,-0.138597,-0.047426]
  ];
  var GN_B2 = [-0.048751,0.202186,0.031178,0.033027,0.326879,0.114569,0.133321,0.285950,0.227410,0.118860,0.407551,0.163098,0.235230,-0.093994,0.181646,0.122630];
  var GN_W3 = [
    [0.026297,-0.079764],[0.296745,0.223171],[0.256740,0.304191],[0.247316,0.113801],
    [0.181175,-0.362253],[0.236492,-0.215665],[0.475524,0.095924],[0.259418,-0.138143],
    [0.490620,0.213043],[-0.226311,-0.191768],[0.432550,-0.314977],[0.446567,-0.339761],
    [0.460310,0.047768],[0.412565,0.046487],[0.259786,-0.101417],[0.395789,-0.149117]
  ];
  var GN_B3 = [0.617405, 0.102208];

  // ═══════════════════════════════════════════════════════════════════════
  //  HELPERS
  // ═══════════════════════════════════════════════════════════════════════
  function _clamp(x, lo, hi) { return x < lo ? lo : (x > hi ? hi : x); }
  function _isPos(v) { return Number.isFinite(+v) && +v > 0; }

  /** AL-driven fallback for missing LT (lens thickness, in mm). */
  function estimateLT(AL) {
    if (!_isPos(AL)) return 4.5;
    var lt = 4.0 + 0.1 * (+AL - 23.5);
    return _clamp(lt, 3.0, 6.5);
  }

  /** Tier classification for Gatinel SIMPLE (needs ACD/LT/WTW awareness). */
  function gsTier(bio) {
    var hAcd = _isPos(bio.ACD_mm);
    var hLt  = _isPos(bio.LT_mm);
    var hWtw = _isPos(bio.WTW_mm);
    if (hAcd && hLt && hWtw) return 3;
    if (hAcd && hLt)         return 2;
    if (hAcd)                return 1;
    return 0;
  }

  // ═══════════════════════════════════════════════════════════════════════
  //  PREDICTOR 1 — Gatinel SIMPLE (4-tier linear)
  // ═══════════════════════════════════════════════════════════════════════
  function predictSimple(bio, A_const) {
    A_const = _isPos(A_const) ? +A_const : A_REF;
    var AL = +bio.AL_mm, K = +bio.K_mean_D;
    var ACD = _isPos(bio.ACD_mm) ? +bio.ACD_mm : NaN;
    var LT  = _isPos(bio.LT_mm)  ? +bio.LT_mm  : NaN;
    var WTW = _isPos(bio.WTW_mm) ? +bio.WTW_mm : NaN;
    var t = gsTier(bio);
    var e, sigma;
    if (t === 3) {
      e = GS_T3[0] + GS_T3[1]*ACD + GS_T3[2]*AL + GS_T3[3]*K + GS_T3[4]*LT + GS_T3[5]*WTW + GS_T3[6]*A_const;
      sigma = GS_S3;
    } else if (t === 2) {
      e = GS_T2[0] + GS_T2[1]*ACD + GS_T2[2]*AL + GS_T2[3]*K + GS_T2[4]*LT + GS_T2[5]*A_const;
      sigma = GS_S2;
    } else if (t === 1) {
      e = GS_T1[0] + GS_T1[1]*ACD + GS_T1[2]*AL + GS_T1[3]*K + GS_T1[4]*A_const;
      sigma = GS_S1;
    } else {
      e = GS_T0[0] + GS_T0[1]*AL + GS_T0[2]*K + GS_T0[3]*A_const;
      sigma = GS_S0;
    }
    return {
      E_mm:       _clamp(e, 2, 8),
      sigma_E_mm: sigma,
      model_id:   'gatinel_simple_tier' + t,
      tier:       t,
      confidence: ['low','medium','medium','high'][t],
      source:     'gatinel_simple'
    };
  }

  // ═══════════════════════════════════════════════════════════════════════
  //  PREDICTOR 2 — Gatinel BASIC (9-feature A-agnostic)
  // ═══════════════════════════════════════════════════════════════════════
  // "Extreme-cornea" residual ΔELP (mm), gated to short AL or flat K, clamped
  // ±0.30 mm.  Trained as a ridge on PE/F on a multi-IOL post-op set.
  function _gbExtremeDELP(AL_adj, K_elp, ACD, LT) {
    if (![AL_adj, K_elp, ACD, LT].every(Number.isFinite)) return 0;
    var gAL = 1 / (1 + Math.exp((AL_adj - 21.7) / 0.35));
    var gK  = 1 / (1 + Math.exp((K_elp  - 41.2) / 0.45));
    var g   = 1 - (1 - gAL) * (1 - gK);
    var d = -0.071151566
          + (-0.0000773379097) * (AL_adj - 23.0)
          + ( 0.0185929787   ) * (K_elp  - 43.0)
          + ( 0.171372935    ) * (ACD    - 3.0)
          + ( 0.13223923     ) * (LT     - 4.5);
    d *= g;
    return _clamp(d, -0.30, 0.30);
  }

  function predictBasic(bio) {
    var AL = +bio.AL_mm;
    var AL_adj = _isPos(bio.AL_adj_mm) ? +bio.AL_adj_mm : AL;  // fallback: raw AL
    var K = +bio.K_mean_D;
    var ACD = _isPos(bio.ACD_mm) ? +bio.ACD_mm : 3.2;          // generic default
    // Missing-mask flags and imputation (as in GRACE_v52)
    var mLT  = !_isPos(bio.LT_mm)  ? 1 : 0;
    var LT   = mLT ? estimateLT(AL) : +bio.LT_mm;
    var mWTW = !_isPos(bio.WTW_mm) ? 1 : 0;
    var WTW  = mWTW ? 12.0 : +bio.WTW_mm;
    var mCCT = !_isPos(bio.CCT_um) ? 1 : 0;
    var CCTmm;
    if (mCCT) {
      CCTmm = 0.55;
    } else {
      var c = +bio.CCT_um;
      CCTmm = (c < 20) ? c : (c / 1000);   // tolerate user entering CCT in mm
    }
    var x = [AL_adj, ACD, K, LT, WTW, CCTmm, mLT, mWTW, mCCT];
    var s = GB_B0;
    for (var i = 0; i < 9; i++) s += GB_COEF[i] * ((x[i] - GB_MEAN[i]) / GB_SCALE[i]);
    s += _gbExtremeDELP(AL_adj, K, ACD, LT);
    return {
      E_mm:       _clamp(s, 2, 8),
      sigma_E_mm: GB_SIG,
      model_id:   'gatinel_basic_a_agnostic',
      confidence: 'medium',
      source:     'gatinel_basic',
      missing:    { LT: !!mLT, WTW: !!mWTW, CCT: !!mCCT }
    };
  }

  // ═══════════════════════════════════════════════════════════════════════
  //  PREDICTOR 3 — Gatinel AWARE (A-constant ΔELP correction over BASIC)
  // ═══════════════════════════════════════════════════════════════════════
  // Returns the ΔELP (mm) to ADD to a Basic prediction when both the IOL
  // A-constant and the candidate IOL power P are known.  Use opts.skipExtreme
  // to bypass clamping; otherwise clamp to ±1.5 mm for safety.
  function _gaDELP(A_const, P_iol_D, K_elp_D) {
    var dA = (+A_const || A_REF) - A_REF;
    var u  = P_iol_D * P_iol_D + 2 * K_elp_D * P_iol_D;
    var x0 = (dA          - GA_MEAN[0]) / GA_SCALE[0];
    var x1 = (u           - GA_MEAN[1]) / GA_SCALE[1];
    var x2 = (dA * u      - GA_MEAN[2]) / GA_SCALE[2];
    var dE = GA_B0 + GA_COEF[0]*x0 + GA_COEF[1]*x1 + GA_COEF[2]*x2;
    return _clamp(dE, -1.5, 1.5);
  }

  function predictAware(bio, A_const, P_iol_D) {
    var basic = predictBasic(bio);
    if (!_isPos(A_const) || !Number.isFinite(+P_iol_D) || !Number.isFinite(+bio.K_mean_D)) {
      // No A-constant or no candidate power → fall back to Basic
      var b1 = {};
      for (var k1 in basic) b1[k1] = basic[k1];
      b1.model_id   = 'gatinel_aware_fallback_to_basic';
      b1.confidence = 'medium';
      return b1;
    }
    var dE = _gaDELP(+A_const, +P_iol_D, +bio.K_mean_D);
    var E = _clamp(basic.E_mm + dE, 2, 8);
    return {
      E_mm:       E,
      sigma_E_mm: Math.sqrt(basic.sigma_E_mm * basic.sigma_E_mm + GA_SIG * GA_SIG),
      model_id:   'gatinel_aware_A_const',
      confidence: 'medium',
      source:     'gatinel_aware',
      basic_E_mm: basic.E_mm,
      aware_dE_mm: dE,
      A_const:    +A_const,
      P_iol_D:    +P_iol_D
    };
  }

  // ═══════════════════════════════════════════════════════════════════════
  //  PREDICTOR 4 — Gatinel NEURAL v4 (MLP 7→32→16→2)
  // ═══════════════════════════════════════════════════════════════════════
  function _mlpForward(ACD, AL, K, LT, WTW, A_const, CCT_um) {
    var x = [ACD, AL, K, LT, WTW, A_const, CCT_um], xs = new Array(7), i, j, s;
    for (i = 0; i < 7; i++) xs[i] = (x[i] - GN_MEAN[i]) / GN_SCALE[i];
    var h1 = new Array(32);
    for (j = 0; j < 32; j++) {
      s = GN_B1[j];
      for (i = 0; i < 7; i++) s += xs[i] * GN_W1[i][j];
      h1[j] = s > 0 ? s : 0;                                      // ReLU
    }
    var h2 = new Array(16);
    for (j = 0; j < 16; j++) {
      s = GN_B2[j];
      for (i = 0; i < 32; i++) s += h1[i] * GN_W2[i][j];
      h2[j] = s > 0 ? s : 0;                                      // ReLU
    }
    // Output head 0 : μ (ELP mean)
    var mu = GN_B3[0];
    for (i = 0; i < 16; i++) mu += h2[i] * GN_W3[i][0];
    // Output head 1 : log σ²  → σ floored at 0.10 mm
    var lv = GN_B3[1];
    for (i = 0; i < 16; i++) lv += h2[i] * GN_W3[i][1];
    lv = _clamp(lv, -10, 4);                                      // safety
    var sigma = Math.max(0.10, Math.sqrt(Math.exp(lv)));
    return { mu: _clamp(mu, 2, 8), sigma: sigma };
  }

  function predictNeural(bio, A_const) {
    A_const = _isPos(A_const) ? +A_const : A_REF;
    var ACD = _isPos(bio.ACD_mm) ? +bio.ACD_mm : 3.2;
    var LT  = _isPos(bio.LT_mm)  ? +bio.LT_mm  : estimateLT(bio.AL_mm);
    var WTW = _isPos(bio.WTW_mm) ? +bio.WTW_mm : 12.0;
    var CCT = _isPos(bio.CCT_um) ? +bio.CCT_um : 547;             // µm
    if (CCT < 20) CCT = CCT * 1000;                               // user gave mm
    var out = _mlpForward(ACD, +bio.AL_mm, +bio.K_mean_D, LT, WTW, A_const, CCT);
    var imputed = (!_isPos(bio.LT_mm)) || (!_isPos(bio.WTW_mm)) || (!_isPos(bio.CCT_um));
    return {
      E_mm:       out.mu,
      sigma_E_mm: out.sigma,
      model_id:   'gatinel_neural_v4',
      confidence: imputed ? 'medium' : 'high',
      source:     'gatinel_neural',
      _imputed:   imputed
    };
  }

  // ═══════════════════════════════════════════════════════════════════════
  //  PUBLIC API — auto-selection with explicit model override
  // ═══════════════════════════════════════════════════════════════════════
  // predict(bio, opts) — pick the most informative predictor available.
  //   opts.model = 'auto' | 'simple' | 'basic' | 'aware' | 'neural' | 'pentacam'
  //   opts.A_const = number (overrides bio.A_const)
  //   opts.P_iol_D = number (overrides bio.P_iol_D; needed for 'aware')
  //
  // 'auto' policy :
  //   • neural   if AL + K + ACD all present (best generalisation)
  //   • aware    if A_const + P_iol_D both known
  //   • basic    if AL + K present (degraded but unbiased)
  //   • pentacam if AL is absent but Pentacam internal ACD is available
  //   • simple   only when explicitly requested with AL + K
  // ═══════════════════════════════════════════════════════════════════════
  //  R73 — Corneal regularity assessment
  // ═══════════════════════════════════════════════════════════════════════
  // Classifies the corneal regularity to decide whether the keratometry
  // can be trusted as an ELP predictor.  On keratoconus, post-LASIK and
  // very asymmetric corneas, K is biased and should NOT enter the
  // regression — the K-less Pentacam tiers (P*K0) are used instead.
  //
  // Inputs (any may be missing) :
  //   bio.K1_D, bio.K2_D           — meridional keratometries (D)
  //   bio.Kmax_D                   — Pentacam Kmax (D), if extracted
  //   bio.Q_anterior               — anterior asphericity (Q)
  //   bio.coma_RMS_um              — total corneal coma RMS (µm)
  //   bio.LVC                      — laser vision correction flag (truthy)
  //   bio.surgeryHistory           — string flag for previous refractive sx
  //
  // Output : { regularity, reasons, K_trustworthy }
  //   regularity     : 'normal' | 'mild' | 'moderate' | 'severe'
  //   reasons        : array of human-readable flags
  //   K_trustworthy  : boolean — false if regularity ∈ {moderate, severe}
  function assessCornealRegularity(bio) {
    bio = bio || {};
    var reasons = [];
    var severity = 0;  // 0 normal, 1 mild, 2 moderate, 3 severe

    // 1) Astigmatism (|K2−K1|). Mild < 3 D, moderate < 5 D, severe ≥ 5 D.
    if (Number.isFinite(+bio.K1_D) && Number.isFinite(+bio.K2_D)) {
      var astig = Math.abs((+bio.K2_D) - (+bio.K1_D));
      if (astig >= 5) { severity = Math.max(severity, 3); reasons.push('high astigmatism (' + astig.toFixed(1) + ' D ≥ 5)'); }
      else if (astig >= 3) { severity = Math.max(severity, 2); reasons.push('moderate astigmatism (' + astig.toFixed(1) + ' D ≥ 3)'); }
    }
    // 2) Kmax delta vs mean K — strong cone signal.
    if (Number.isFinite(+bio.Kmax_D) && Number.isFinite(+bio.K1_D) && Number.isFinite(+bio.K2_D)) {
      var Kmean = ((+bio.K1_D) + (+bio.K2_D)) / 2;
      var dK = (+bio.Kmax_D) - Kmean;
      if (dK >= 3.0) { severity = Math.max(severity, 3); reasons.push('Kmax − Kmean = ' + dK.toFixed(1) + ' D (cone-like)'); }
      else if (dK >= 1.5) { severity = Math.max(severity, 2); reasons.push('Kmax − Kmean = ' + dK.toFixed(1) + ' D (suspect cone)'); }
    }
    // 3) Mean K out of normal range — post-laser flat or KC steep.
    if (Number.isFinite(+bio.K1_D) && Number.isFinite(+bio.K2_D)) {
      var Km = ((+bio.K1_D) + (+bio.K2_D)) / 2;
      if (Km < 38)      { severity = Math.max(severity, 3); reasons.push('K_mean ' + Km.toFixed(1) + ' D < 38 (flat — post-LASIK?)'); }
      else if (Km < 40) { severity = Math.max(severity, 2); reasons.push('K_mean ' + Km.toFixed(1) + ' D < 40 (very flat)'); }
      else if (Km > 49) { severity = Math.max(severity, 3); reasons.push('K_mean ' + Km.toFixed(1) + ' D > 49 (steep — KC?)'); }
      else if (Km > 46) { severity = Math.max(severity, 2); reasons.push('K_mean ' + Km.toFixed(1) + ' D > 46 (steep)'); }
    }
    // 4) Q anterior (asphericity) — KC tends toward strongly negative Q,
    //    post-laser tends toward positive (oblate).
    if (Number.isFinite(+bio.Q_anterior)) {
      var Q = +bio.Q_anterior;
      if (Q <= -0.50) { severity = Math.max(severity, 3); reasons.push('Q = ' + Q.toFixed(2) + ' ≤ −0.50 (prolate — KC-like)'); }
      else if (Q >= 0.20) { severity = Math.max(severity, 2); reasons.push('Q = ' + Q.toFixed(2) + ' ≥ 0.20 (oblate — post-laser?)'); }
    }
    // 5) Coma RMS — high coma flags asymmetric topographies.
    if (Number.isFinite(+bio.coma_RMS_um) && (+bio.coma_RMS_um) >= 0.5) {
      severity = Math.max(severity, 2);
      reasons.push('coma RMS = ' + (+bio.coma_RMS_um).toFixed(2) + ' µm ≥ 0.50');
    }
    // 6) Explicit history flags.
    if (bio.LVC || bio.surgeryHistory) {
      severity = Math.max(severity, 3);
      reasons.push('declared refractive surgery history');
    }

    var labels = ['normal', 'mild', 'moderate', 'severe'];
    return {
      regularity:    labels[severity],
      reasons:       reasons,
      K_trustworthy: severity < 2   // moderate or severe → distrust K
    };
  }

  // ═══════════════════════════════════════════════════════════════════════
  //  PREDICTOR 5 (R72/R73) — Gatinel PENTACAM  (no-AL, ACD-internal)
  // ═══════════════════════════════════════════════════════════════════════
  // Auto-selects the highest available no-AL tier based on Pentacam fields
  // present.  R73 — if the corneal regularity assessment flags the eye as
  // moderate or severe (KC, post-laser, asymmetric topography), the
  // K-less tiers (P*K0) are used instead and a warning is attached.
  function predictPentacam(bio) {
    var K = +bio.K_mean_D;
    var ACD_int = +bio.ACD_mm;          // already internal from Pentacam parser
    if (!_isPos(ACD_int)) {
      return {
        E_mm: NaN, sigma_E_mm: NaN,
        model_id:   'gatinel_pentacam_error',
        confidence: 'none',
        source:     'gatinel_pentacam',
        error:      'predictPentacam needs ACD_mm (Pentacam internal).'
      };
    }

    var LT  = _isPos(bio.LT_mm)  ? +bio.LT_mm  : NaN;
    var WTW = _isPos(bio.WTW_mm) ? +bio.WTW_mm : NaN;
    var CCT_mm = NaN;
    if (Number.isFinite(+bio.CCT_um)) {
      var c = +bio.CCT_um;
      CCT_mm = (c < 20) ? c : (c / 1000);   // tolerate µm or mm input
    }

    // R73 — assess corneal regularity. If K is untrustworthy (KC, post-laser,
    // strong asymmetry), bypass keratometry entirely.
    var reg = assessCornealRegularity(bio);
    var useKless = !reg.K_trustworthy || !Number.isFinite(K);

    var tier;
    if (useKless) {
      // K-less tier ladder
      if (Number.isFinite(LT) && Number.isFinite(WTW) && Number.isFinite(CCT_mm)) tier = GP_P3K0;
      else if (Number.isFinite(LT) && Number.isFinite(WTW))                     tier = GP_P2K0;
      else if (Number.isFinite(LT))                                              tier = GP_P1K0;
      else                                                                       tier = GP_P0K0;
    } else {
      // K-trusted tier ladder
      if (Number.isFinite(LT) && Number.isFinite(WTW) && Number.isFinite(CCT_mm)) tier = GP_P3;
      else if (Number.isFinite(LT) && Number.isFinite(WTW))                     tier = GP_P2;
      else if (Number.isFinite(LT))                                              tier = GP_P1;
      else                                                                       tier = GP_P0;
    }

    // Build the standardised feature vector in tier.feat order
    var values = { K: K, ACD_int: ACD_int, LT: LT, WTW: WTW, CCT_mm: CCT_mm };
    var s = tier.b0;
    for (var i = 0; i < tier.feat.length; i++) {
      var v = values[tier.feat[i]];
      s += tier.coef[i] * ((v - tier.mean[i]) / tier.scale[i]);
    }
    var E = _clamp(s, 2, 8);

    var result = {
      E_mm:        E,
      sigma_E_mm:  tier.sigma,
      model_id:    'gatinel_pentacam_' + tier.name,
      tier:        tier.name,
      confidence:  (tier === GP_P3 || tier === GP_P2) ? 'medium' : 'low',
      source:      'gatinel_pentacam',
      ACD_convention: 'internal_endothelium_to_anterior_lens',
      _features:   tier.feat.slice(),
      cornealRegularity: reg.regularity,
      cornealRegularityReasons: reg.reasons
    };
    // R73 — surface a clinical warning when K was bypassed.
    if (useKless && Number.isFinite(K)) {
      result.warning = 'Irregular cornea (' + reg.regularity + ') — keratometry was excluded from the ELP regression. ELP may still be reliable, but verify with intraoperative measurements.';
      result.K_used = false;
    } else if (Number.isFinite(K)) {
      result.K_used = true;
    } else {
      result.K_used = false;
      result.warning = 'Keratometry not provided — fell back to K-less tier (' + tier.name + ').';
    }
    return result;
  }

  // ═══════════════════════════════════════════════════════════════════════
  //  GRACE_v8 PHASE B — predict() wrapper with catalog + enriched output
  // ═══════════════════════════════════════════════════════════════════════
  // Strategy : keep the existing dispatch logic intact (renamed _predictCore
  // below).  The new public predict() :
  //   1. Resolves opts.iol_id via lookupIOL() and injects A_const if catalog
  //      provides one and caller did not pass A_const explicitly
  //   2. Issues a deduplicated warning if neither A_const nor iol_id given
  //   3. Calls the existing logic via _predictCore(bio, effectiveOpts)
  //   4. Enriches the returned result with the explicit effective-plane ELP,
  //      the historical Holladay-aligned audit value, SE_pred_D,
  //      iol_resolved, warnings — without modifying the existing E_mm value
  //
  // Backward compat : any existing call `predict(bio, { A_const: 118.7 })`
  // or `predict(bio)` returns the same E_mm as before unless the host
  // application explicitly publishes AIOL_IOL_POSITIONING_DEFAULT. That
  // opt-in makes an otherwise implicit positioning assumption visible and
  // auditable when manufacturer geometry is unavailable.

  function predict(bio, opts) {
    bio  = bio  || {};
    opts = opts || {};

    // A host default is ignored as soon as the caller or the biometry
    // supplies a real implant identity/A-constant.
    var configuredDefault = null;
    try {
      var runtimeRoot = (typeof window !== 'undefined') ? window
        : ((typeof global !== 'undefined') ? global : null);
      var candidateDefault = runtimeRoot && runtimeRoot.AIOL_IOL_POSITIONING_DEFAULT;
      if (candidateDefault && candidateDefault.iol_id
          && !_isPos(opts.A_const) && !_isPos(bio.A_const)
          && (opts.iol_id == null || opts.iol_id === '')) {
        configuredDefault = candidateDefault;
      }
    } catch (_) {}

    var requestedOpts = opts;
    if (configuredDefault) {
      requestedOpts = {};
      for (var ok in opts) {
        if (Object.prototype.hasOwnProperty.call(opts, ok)) requestedOpts[ok] = opts[ok];
      }
      requestedOpts.iol_id = configuredDefault.iol_id;
    }

    // ── Resolve iol_id via catalog (NEW) ───────────────────────────────
    var iolEntry = null;
    if (requestedOpts.iol_id != null && requestedOpts.iol_id !== '') {
      iolEntry = lookupIOL(requestedOpts.iol_id);
    }
    var effectiveOpts = requestedOpts;
    // Inject A_const from catalog if : caller did not pass A_const + catalog
    // entry has a numeric A_const_optical (skip null e.g. cornea_only)
    if (iolEntry && _isPos(iolEntry.A_const_optical)
        && !_isPos(requestedOpts.A_const) && !_isPos(bio.A_const)) {
      effectiveOpts = {};
      for (var k in requestedOpts) {
        if (Object.prototype.hasOwnProperty.call(requestedOpts, k)) effectiveOpts[k] = requestedOpts[k];
      }
      effectiveOpts.A_const = iolEntry.A_const_optical;
    }

    // ── Warn if no A-constant source provided (NEW) ────────────────────
    if (!_isPos(requestedOpts.A_const) && !_isPos(bio.A_const) && !iolEntry) {
      _warnOnce('no_a_const',
        'predict() called without opts.A_const, opts.iol_id, or bio.A_const — defaulting to A_REF=' + A_REF + '. '
        + 'For accurate predictions, pass opts.iol_id (catalog lookup), opts.A_const, or bio.A_const. '
        + 'Pass opts.silent=true to suppress this warning.',
        requestedOpts.silent);
    }

    // ── Delegate to the (renamed) existing core ────────────────────────
    var raw = _predictCore(bio, effectiveOpts);

    // ── Enrich result (NEW) ────────────────────────────────────────────
    var enriched = _enrichResult(raw, bio, effectiveOpts, iolEntry, requestedOpts);
    if (enriched && configuredDefault) {
      enriched.iol_positioning_default = {
        applied: true,
        iol_id: configuredDefault.iol_id,
        label: configuredDefault.label || configuredDefault.iol_name || configuredDefault.iol_id,
        reason: configuredDefault.reason || 'Host positioning default used because no implant identity or A-constant was supplied.'
      };
    }
    return enriched;
  }

  function _enrichResult(result, bio, opts, iolEntry, originalOpts) {
    if (!result || typeof result !== 'object') return result;
    // Copy result so we don't mutate the original (predictSimple etc. may
    // share constants); shallow-copy is safe (no nested mutation done).
    var out = {};
    for (var k in result) { if (Object.prototype.hasOwnProperty.call(result, k)) out[k] = result[k]; }

    // 1. Effective Gatinel vergence plane.  A same-eye audit (n=20,870)
    //    confirmed that BASIC E_mm is already in the coordinate consumed by
    //    the frozen Gatinel equation.  Adding 0.889 mm changed MAE from
    //    0.417 D to 1.240 D and is therefore prohibited at inference.
    if (Number.isFinite(out.E_mm)) {
      out.E_mm_effective = out.E_mm;
      // Kept as a backward-compatible alias despite its historically
      // misleading name.  It no longer implies a literal physical plane.
      out.E_mm_physical = out.E_mm;
      out.E_mm_legacy_holladay_aligned =
        out.E_mm + LEGACY_HOLLADAY_TO_BASIC_ALIGNMENT_MM;
    } else {
      out.E_mm_effective = NaN;
      out.E_mm_physical = NaN;
      out.E_mm_legacy_holladay_aligned = NaN;
    }

    // 1b. Power-agnostic anatomical estimate.  The optical phase plane stays
    //     untouched; this is a parallel, uncertainty-bearing anatomy channel.
    //     TILP is measured from the posterior corneal surface to the inferred
    //     anterior IOL surface.  Top-level aliases make the result convenient
    //     for AIOLsci / AIOLtoric / AIOLab / AIOLcustom consumers, while the
    //     complete provenance remains in `anatomic_iol`.
    out.anatomic_iol = estimateAnatomicIOLPosition({
      E_mm_optical: out.E_mm_effective,
      E_mm_model: out.E_mm,
      sigma_E_mm: out.sigma_E_mm,
      CCT_um: bio.CCT_um,
      CCT_mm: bio.CCT_mm,
      iol_id: (iolEntry && iolEntry.id) || opts.iol_id,
      iol_name: iolEntry && iolEntry.family
    }, {
      mappingMode: 'gatinel_model_convention',
      iol_id: (iolEntry && iolEntry.id) || opts.iol_id,
      iol_name: iolEntry && iolEntry.family
    });
    if (out.anatomic_iol && out.anatomic_iol.ok) {
      out.TILP_mm = out.anatomic_iol.TILP_mm;
      out.sigma_TILP_mm = out.anatomic_iol.sigma_TILP_mm;
      out.anterior_IOL_surface_mm =
        out.anatomic_iol.anterior_IOL_surface_from_vertex_mm;
      out.posterior_IOL_surface_mm =
        out.anatomic_iol.posterior_IOL_surface_from_vertex_mm;
    } else {
      out.TILP_mm = NaN;
      out.sigma_TILP_mm = NaN;
      out.anterior_IOL_surface_mm = NaN;
      out.posterior_IOL_surface_mm = NaN;
    }

    // 2. SE_pred_D — forward spectacle-plane SE if P_iol_D is known
    var P = Number.isFinite(+opts.P_iol_D) ? +opts.P_iol_D
          : (Number.isFinite(+bio.P_iol_D) ? +bio.P_iol_D : NaN);
    out.SE_pred_D = NaN;
    if (Number.isFinite(out.E_mm_effective) && Number.isFinite(+bio.AL_mm)
        && Number.isFinite(+bio.K_mean_D) && Number.isFinite(P)) {
      var AL = +bio.AL_mm, K = +bio.K_mean_D, ELP = out.E_mm_effective;
      var n  = 1.336;
      if (AL - ELP > 0) {
        var E_m = ELP * 1e-3;
        var A_mat = 1 - (E_m / n) * K;
        var C2 = -P * A_mat + (-K);
        var F = -C2;
        if (Math.abs(F) > 1e-9) {
          var f_image_m = n / F;
          var bfl_m = -n * A_mat / C2;
          var Hp_mm = (E_m + bfl_m - f_image_m) * 1e3;
          var Hr_mm = AL - Hp_mm;
          if (Hr_mm > 0) {
            out.SE_pred_D = 1e3 * n / Hr_mm - F;
          }
        }
      }
    }

    // 3. iol_resolved — how was the A-constant determined ?
    if (iolEntry) {
      out.iol_resolved = {
        source: 'catalog',
        catalog_id: iolEntry.id,
        manufacturer: iolEntry.manufacturer,
        family: iolEntry.family,
        A_const_optical: iolEntry.A_const_optical,
        ELP_back_solved_mm: iolEntry.ELP_back_solved_mm,
        n_observed: iolEntry.n_observed,
        confidence: iolEntry.confidence
      };
    } else if (_isPos((originalOpts || opts).A_const)) {
      out.iol_resolved = { source: 'opts.A_const', A_const_used: +(originalOpts || opts).A_const };
    } else if (_isPos(bio.A_const)) {
      out.iol_resolved = { source: 'bio.A_const', A_const_used: +bio.A_const };
    } else {
      out.iol_resolved = { source: 'A_REF_default', A_const_used: A_REF };
    }

    // 4. warnings array (always present)
    out.warnings = out.warnings || [];
    if (!iolEntry && opts.iol_id != null && opts.iol_id !== '') {
      out.warnings.push({
        code: 'iol_id_not_in_catalog',
        message: 'iol_id "' + opts.iol_id + '" not found in IOL_CATALOG (' + IOL_CATALOG.length + ' entries). Using A_REF default.'
      });
    }
    // Out-of-domain warning (D-full validation evidence): GRACE assumes a
    // primary in-the-bag positive-power IOL. Piggyback/sulcus IOLs and
    // phakic ICL eyes have negative powers and break geometric assumptions
    // (RMS error ≈ 12 D observed on For_Gatinel-2020 n=10 piggyback cases).
    if (Number.isFinite(+bio.P_iol_D) && +bio.P_iol_D < 0) {
      out.warnings.push({
        code: 'iol_power_negative',
        message: 'P_iol_D=' + (+bio.P_iol_D).toFixed(2) + ' D is negative (piggyback / phakic ICL / refractive IOL). '
               + 'GRACE_v8 was trained on standard pseudophakic in-the-bag IOLs with positive power. '
               + 'Prediction is likely off by several diopters — use a dedicated formula for this surgical category.'
      });
    }
    // Post-refractive eye suspected (heuristic from biometry mismatch).
    // Evidence (Phase E, Pred_Timothee n=183 + For_Gatinel_Final n=831, June 2026):
    //   • Post-LASIK myopic eyes (K_mean<41 + AL>25) : the D-full cubic AL boost
    //     naturally compensates the classical "hyperopic surprise" — RMS 0.728 D
    //     on n=86 vs PEARL-DGS 0.953 D (−0.22 D advantage).
    //   • Post-LASIK hyperopic eyes (K_mean>47 + AL<23) : closer to PEARL parity.
    //   • Radial keratotomy (RK) : both formulas struggle (RMS >1.4 D), use a
    //     dedicated post-refractive calculator (ASCRS, Barrett True-K No-History).
    // We flag the case so callers can show clinical context. No numerical change
    // is applied — D-full already handles it well.
    if (Number.isFinite(+bio.AL_mm) && Number.isFinite(+bio.K_mean_D)) {
      var _AL = +bio.AL_mm, _K = +bio.K_mean_D;
      if (_K < 41 && _AL > 25) {
        // R370 audit follow-up — phrase as a heuristic signal, not a validated
        // post-LASIK recommendation. The cubic AL term may partly compensate
        // an AL-linked hyperopic surprise, but it is NOT a dedicated post-
        // refractive K correction — recommend TCRP/TK and a post-refractive
        // calculator for the final IOL choice.
        out.warnings.push({
          code: 'post_refractive_myopic_suspected',
          message: 'Biometric signature suggests prior myopic refractive surgery (LASIK/PKR/SMILE) : '
                 + 'K_mean=' + _K.toFixed(1) + ' D (very flat) + AL=' + _AL.toFixed(2) + ' mm (long). '
                 + 'GRACE_v8 D-full (use_al_boost: true) may be relevant, but this is only a heuristic flag — its cubic AL term '
                 + 'may partly compensate an AL-linked hyperopic surprise. When available, prefer TCRP/TK/EquivK over SimK and validate with a dedicated post-refractive calculator.'
        });
      } else if (_K > 47 && _AL < 23) {
        out.warnings.push({
          code: 'post_refractive_hyperopic_suspected',
          message: 'Biometric signature suggests prior hyperopic refractive surgery : '
                 + 'K_mean=' + _K.toFixed(1) + ' D (very steep) + AL=' + _AL.toFixed(2) + ' mm (short). '
                 + 'Validate against PEARL-DGS or Barrett True-K when available — these eyes have residual '
                 + 'SD ~ 0.9 D for all standard formulas.'
        });
      }
    }

    // 5. Optional AL boost (Phase D-light, opt-in via opts.use_al_boost)
    //    Computes a correction on SE_pred_D that neutralises the AL-dependent
    //    bias observed across cohorts.  Always exposes al_boost_D for
    //    transparency, but only applies it when opts.use_al_boost === true.
    //
    //    R369 audit note (2026-06-29) — this boost is a REFRACTION-PREDICTION
    //    correction, not an ELP correction.  E_mm and E_mm_effective are
    //    intentionally left unchanged.  Callers that use GRACE only as an ELP
    //    predictor must convert the SE correction to an IOL-power update or
    //    run the GRACE_RT optical refinement loop ; otherwise `use_al_boost`
    //    will have NO effect on their downstream IOL-power calculation.
    out.al_boost_target = 'SE_pred_D_only';
    out.al_boost_formula = 'SE_pred_D = SE_pred_D_unboosted - al_boost_D';
    if (Number.isFinite(+bio.AL_mm)) {
      out.al_boost_D = alBoost(+bio.AL_mm);
      out.al_boost_delta_SE_D = -out.al_boost_D;
      if (opts.use_al_boost === true && Number.isFinite(out.SE_pred_D)) {
        out.SE_pred_D_unboosted = out.SE_pred_D;
        out.SE_pred_D = out.SE_pred_D - out.al_boost_D;
        out.al_boost_applied = true;
      } else {
        out.al_boost_applied = false;
        if (opts.use_al_boost === true && !Number.isFinite(out.SE_pred_D)) {
          out.warnings.push({
            code: 'al_boost_not_applied_no_se_prediction',
            message: 'use_al_boost=true was requested, but SE_pred_D could not be computed. Provide P_iol_D, AL_mm and K_mean_D, or apply the AL boost in an IOL-power search layer.'
          });
        }
      }
    } else {
      out.al_boost_D = 0;
      out.al_boost_delta_SE_D = 0;
      out.al_boost_applied = false;
    }

    return out;
  }

  function _predictCore(bio, opts) {
    var A = _isPos(opts.A_const) ? +opts.A_const
          : (_isPos(bio.A_const) ? +bio.A_const : A_REF);
    var P = Number.isFinite(+opts.P_iol_D) ? +opts.P_iol_D
          : (Number.isFinite(+bio.P_iol_D) ? +bio.P_iol_D : NaN);

    // R265 (audit 2026-06-08) — Route Pentacam BEFORE the generic K/AL guards.
    // predictPentacam() has explicit K-less tiers (R73) for irregular or
    // incomplete Pentacam biometry; the previous public wrapper rejected
    // missing K_mean_D first, making those tiers unreachable for callers that
    // used gatinelELP.predict(...). The Pentacam routing is moved above the
    // K guard so an explicit `model: 'pentacam'` request reaches the K-less
    // path even when K_mean_D is absent.
    var modelReq = opts.model || 'auto';
    if (modelReq === 'pentacam') return predictPentacam(bio);
    if (modelReq === 'auto' && !_isPos(bio.AL_mm) && _isPos(bio.ACD_mm)) {
      return predictPentacam(bio);
    }

    // R72 — Without K we can't predict anything (for non-Pentacam tiers).
    if (!Number.isFinite(+bio.K_mean_D)) {
      return {
        E_mm:       NaN,
        sigma_E_mm: NaN,
        model_id:   'gatinel_unknown',
        confidence: 'none',
        source:     'gatinel_error',
        error:      'Required input missing: K_mean_D.'
      };
    }

    if (!_isPos(bio.AL_mm)) {
      return {
        E_mm:       NaN,
        sigma_E_mm: NaN,
        model_id:   'gatinel_unknown',
        confidence: 'none',
        source:     'gatinel_error',
        error:      'Required inputs missing: AL_mm (or use Pentacam tier with ACD_mm).'
      };
    }

    var model = modelReq;
    if (model === 'auto') {
      // R265 (audit 2026-06-08) — fix dead branch. Previously the 3rd test
      // was `_isPos(bio.ACD_mm)` again (a typo), which made the Basic tier
      // unreachable. The documented contract is :
      //   neural  if AL + K + ACD
      //   aware   if AL + K + A_const + P
      //   basic   if AL + K
      //   simple  otherwise (no AL)
      // Since AL+K guard above already rejected !AL, the final fallback is
      // 'basic' (AL + K guaranteed at this point).
      if (_isPos(bio.ACD_mm)) model = 'neural';
      else if (_isPos(A) && Number.isFinite(P)) model = 'aware';
      else model = 'basic';
    }

    if (model === 'neural') return predictNeural(bio, A);
    if (model === 'aware')  return predictAware(bio, A, P);
    if (model === 'basic')  return predictBasic(bio);
    return predictSimple(bio, A);
  }

  // ═══════════════════════════════════════════════════════════════════════
  //  EXPOSE
  // ═══════════════════════════════════════════════════════════════════════
  var api = {
    predict:         predict,
    predictSimple:   predictSimple,
    predictBasic:    predictBasic,
    predictAware:    predictAware,
    predictNeural:   predictNeural,
    predictPentacam:           predictPentacam,           // R72
    assessCornealRegularity:   assessCornealRegularity,   // R73
    estimateAnatomicIOLPosition: estimateAnatomicIOLPosition,
    ANATOMIC_IOL_PRIOR:        ANATOMIC_IOL_PRIOR,
    estimateLT:                estimateLT,
    gsTier:                    gsTier,
    // ── GRACE_v8 Phase B — public IOL catalog API ──────────────────────
    lookupIOL:                 lookupIOL,
    IOL_CATALOG:               IOL_CATALOG,
    // ── GRACE_v8 Phase D-light + D-full — AL cubic boost (opt-in) ──────
    alBoost:                   alBoost,
    constants: {
      A_REF:    A_REF,
      // Current inference shift is zero.  The 0.889-mm value is exposed only
      // under an explicitly historical name for audit/reproduction.
      CONVENTION_SHIFT_BASIC_TO_PHYSICAL_MM: CONVENTION_SHIFT_BASIC_TO_PHYSICAL_MM,
      LEGACY_HOLLADAY_TO_BASIC_ALIGNMENT_MM: LEGACY_HOLLADAY_TO_BASIC_ALIGNMENT_MM,
      ANATOMIC_GATINEL_BRIDGE_SIGMA_MM: ANATOMIC_IOL_PRIOR.gatinel_optical_to_anterior_sigma_mm,
      ANATOMIC_GENERIC_H1_MM: ANATOMIC_IOL_PRIOR.generic_h1_mm,
      ANATOMIC_GENERIC_H1_SIGMA_MM: ANATOMIC_IOL_PRIOR.generic_h1_sigma_mm,
      ANATOMIC_GENERIC_THICKNESS_MM: ANATOMIC_IOL_PRIOR.generic_thickness_mm,
      ANATOMIC_GENERIC_THICKNESS_SIGMA_MM: ANATOMIC_IOL_PRIOR.generic_thickness_sigma_mm,
      // ── GRACE_v8 Phase D-light/D-full — AL boost coefficients (LOOCV+CV-validated) ──
      AL_BOOST_REF: AL_BOOST_REF,
      AL_BOOST_A1:  AL_BOOST_A1,
      AL_BOOST_A2:  AL_BOOST_A2,
      AL_BOOST_A3:  AL_BOOST_A3,
      GS_T0: GS_T0, GS_T1: GS_T1, GS_T2: GS_T2, GS_T3: GS_T3,
      GS_S0: GS_S0, GS_S1: GS_S1, GS_S2: GS_S2, GS_S3: GS_S3,
      GB_MEAN: GB_MEAN, GB_SCALE: GB_SCALE, GB_COEF: GB_COEF, GB_B0: GB_B0, GB_SIG: GB_SIG,
      GA_MEAN: GA_MEAN, GA_SCALE: GA_SCALE, GA_COEF: GA_COEF, GA_B0: GA_B0, GA_SIG: GA_SIG,
      GN_MEAN: GN_MEAN, GN_SCALE: GN_SCALE,
      GP_P0: GP_P0, GP_P1: GP_P1, GP_P2: GP_P2, GP_P3: GP_P3,                   // R72 K-trusted
      GP_P0K0: GP_P0K0, GP_P1K0: GP_P1K0, GP_P2K0: GP_P2K0, GP_P3K0: GP_P3K0    // R73 K-less
      // (network weights omitted from public surface; access via _internalsNN if needed)
    },
    _version: 'gatinel_elp_grace_v8_phaseD_full_effective_plane_audit_2026_08_02'
  };

  if (typeof window !== 'undefined') window.gatinelELP = api;
  if (typeof global !== 'undefined') global.gatinelELP = api;
})();
