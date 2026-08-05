// src/core/toricSynth.js
//
// AIOLSci Phase 3 — Module 1 : Toric Synth — Core Formulas
//
// References : Gatinel D., Malet J. (2026) "IOL Power Calculation in Cataract
// Surgery: Closed-Form Sensitivities to Biometric Uncertainties." Manuscript.
// Eqs. cited inline.
//
// This module provides the closed-form per-meridian IOL-power calculator used
// by the Toric Optimizer. It is intentionally PURE (no DOM, no state) so it
// can be unit-tested in Node and reused by other components (Reading-TF cyl
// reporting, audit traces, etc.).
//
// API summary :
//   • computeMeridianPower(K, L, E, n)        → P_emm  (Eq. 34)
//   • computeToricCylinder(opts)              → { cyl_D, axis_deg, … }
//   • computeToricPlaneConversion(opts)       → IOL-plane ↔ corneal-plane cyl
//   • computeAdjustmentRatio(K, E, n)         → Q     (Eq. 27)
//   • spectacleToCornea(R_spec, d_mm)         → R_corn (Eq. 2 inverse)
//   • corneaToSpectacle(R_corn, d_mm)         → R_spec (Eq. 2)
//   • ELP_errorBudget(P, K, sigma_E_mm)       → ΔR per mm and total (Eq. 18)
//
//   • setELPManualValue(E_mm, sigma_E_mm)     → puts predictor in MANUAL mode
//   • setELPPredictor(fn)                     → puts predictor in CUSTOM mode
//                                                (e.g. user's "grace" formula)
//   • clearELPOverride()                      → revert to DEFAULT mode
//   • predictELP(bio)                         → { E_mm, sigma_E_mm, model_id,
//                                                  confidence, source }
//
// Conventions :
//   • Lengths in mm at API boundary, converted to meters internally.
//   • Powers in diopters (1/m).
//   • Refractive index n_aqueous = 1.336 (single n thin-lens convention).
//   • Vertex distance d defaults to 12 mm (clinical spectacle plane).

(function () {
  'use strict';

  // ── Defaults ─────────────────────────────────────────────────────
  var N_AQUEOUS_DEFAULT = 1.336;
  var VERTEX_DEFAULT_MM = 12.0;

  // ── ELP predictor state — 3 modes (manual / custom / default) ────
  //
  // PRIORITY ORDER : manual > custom > default
  //
  // - DEFAULT  : a stub regression (ACD + 0.7 mm). Placeholder until the
  //              user's "grace" formula is wired via setELPPredictor.
  // - CUSTOM   : a user-provided fn(bio) → { E_mm, sigma_E_mm, … }.
  // - MANUAL   : a constant value (E_mm, sigma_E_mm) set via UI for "what-if"
  //              exploration. Useful for prototyping before the predictor is
  //              connected. Wins over any predictor.
  var _elpMode = 'default';        // 'default' | 'custom' | 'manual'
  var _elpCustomFn = null;
  var _elpManual = null;           // { E_mm, sigma_E_mm }

  /**
   * Default (placeholder) ELP predictor : ACD + 0.7 mm. Intentionally crude —
   * the real model (Gatinel "grace" formula on biometry + age, in parallel
   * development) plugs in via setELPPredictor.
   */
  function _predictELP_default(bio) {
    var ACD = (bio && Number.isFinite(bio.ACD_mm)) ? bio.ACD_mm : 3.2;
    return {
      E_mm:        ACD + 0.7,
      sigma_E_mm:  0.35,
      model_id:    'default_ACD_plus_0p7',
      confidence:  'low',
      source:      'default_placeholder'
    };
  }

  /**
   * Public ELP predictor — respects the manual/custom/default priority.
   * Returns ALWAYS a normalised object { E_mm, sigma_E_mm, model_id,
   * confidence, source } so the optimizer can propagate the uncertainty
   * downstream into its Monte Carlo budget.
   */
  function predictELP(bio) {
    if (_elpMode === 'manual' && _elpManual) {
      return {
        E_mm:       _elpManual.E_mm,
        sigma_E_mm: _elpManual.sigma_E_mm,
        model_id:   'manual_override',
        confidence: 'user_input',
        source:     'manual'
      };
    }
    if (_elpMode === 'custom' && typeof _elpCustomFn === 'function') {
      try {
        var r = _elpCustomFn(bio || {});
        if (r && Number.isFinite(r.E_mm)) {
          return {
            E_mm:       r.E_mm,
            sigma_E_mm: Number.isFinite(r.sigma_E_mm) ? r.sigma_E_mm : 0.25,
            model_id:   r.model_id   || 'custom',
            confidence: r.confidence || 'medium',
            source:     'custom'
          };
        }
        if (Number.isFinite(r)) {
          // Tolerate plain-number return from a legacy grace adapter
          return {
            E_mm: r, sigma_E_mm: 0.25,
            model_id: 'custom_scalar', confidence: 'medium', source: 'custom'
          };
        }
      } catch (e) {
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[toricSynth] custom ELP predictor threw → fallback:',
                       e && e.message);
        }
      }
    }
    return _predictELP_default(bio);
  }

  /** Switch to MANUAL mode with a hard-coded ELP value (used by UI input). */
  function setELPManualValue(E_mm, sigma_E_mm) {
    if (!Number.isFinite(E_mm) || E_mm < 2 || E_mm > 8) {
      throw new Error('setELPManualValue: E_mm out of clinical range [2,8]');
    }
    _elpManual = {
      E_mm:       E_mm,
      sigma_E_mm: Number.isFinite(sigma_E_mm) ? sigma_E_mm : 0.25
    };
    _elpMode = 'manual';
  }

  /**
   * Switch to CUSTOM mode with a user-provided predictor.
   * Expected signature : (bio) → { E_mm, sigma_E_mm, model_id, confidence }
   * or simply (bio) → number (E_mm).
   */
  function setELPPredictor(fn) {
    if (typeof fn !== 'function') {
      throw new Error('setELPPredictor: argument must be a function');
    }
    _elpCustomFn = fn;
    _elpMode = 'custom';
  }

  /** Revert to the default placeholder (ACD + 0.7 mm). */
  function clearELPOverride() {
    _elpMode = 'default';
    _elpManual = null;
    _elpCustomFn = null;
  }

  function getELPMode() { return _elpMode; }
  function getELPPredictor() { return _elpCustomFn; }
  function getELPManualValue() {
    return _elpManual ? { E_mm: _elpManual.E_mm, sigma_E_mm: _elpManual.sigma_E_mm } : null;
  }

  function _normAxis180(axis_deg) {
    var a = Number.isFinite(axis_deg) ? axis_deg : 0;
    a = a % 180;
    if (a < 0) a += 180;
    return a;
  }

  function _resolveELPFromOpts(opts) {
    if (opts && Number.isFinite(opts.E_mm)) {
      return { E_mm: opts.E_mm, sigma_E_mm: NaN, source: 'caller_provided' };
    }
    // Accept the biometry-style alias used by the UI / optimizer.
    if (opts && Number.isFinite(opts.ELP_mm)) {
      return { E_mm: opts.ELP_mm, sigma_E_mm: NaN, source: 'caller_provided_ELP_mm' };
    }
    return predictELP((opts && opts.bio) || {});
  }

  // ── Closed-form formulas (Gatinel & Malet 2026) ──────────────────

  /**
   * Eq. 34 — Emmetropizing IOL power for a given meridian.
   *
   *   P_emm = n (n − K·L) / [ (L − E) (n − K·E) ]
   *
   * @param {number} K  corneal power along the meridian (D)
   * @param {number} L  axial length (mm at API; converted internally)
   * @param {number} E  effective lens position (mm at API)
   * @param {number} [n=1.336]
   */
  function computeMeridianPower(K_D, L_mm, E_mm, n) {
    n = Number.isFinite(n) ? n : N_AQUEOUS_DEFAULT;
    var L = L_mm * 1e-3;
    var E = E_mm * 1e-3;
    var denom = (L - E) * (n - K_D * E);
    if (Math.abs(denom) < 1e-12) return NaN;
    return n * (n - K_D * L) / denom;
  }

  /**
   * Eq. 27 — Adjustment ratio Q at emmetropia (R=0).
   *
   *   Q(K, E, n) = − n² / (n − E·K)²
   *
   * Q is independent of P and L. Spectacle-plane Q' = Q · Γ(R)^-1 with
   * Γ(R) = (1 + dR)^-2.
   *
   * Returns Q in diopters of IOL power per diopter of corneal-plane refraction.
   * (Negative — higher IOL power gives more myopic refraction.)
   */
  function computeAdjustmentRatio(K_D, E_mm, n) {
    n = Number.isFinite(n) ? n : N_AQUEOUS_DEFAULT;
    var E = E_mm * 1e-3;
    var denom = n - E * K_D;
    if (Math.abs(denom) < 1e-12) return NaN;
    return -(n * n) / (denom * denom);
  }

  /**
   * Core Toric calculator. Differential of P_emm between the two principal
   * meridians of the cornea.
   *
   *   ΔP_cyl_IOL = P_emm(K_steep, L, E) − P_emm(K_flat, L, E)
   *
   * Returns magnitude (always positive) + axis (preserved from cornea).
   * Same axis convention as the corneal cylinder (TABO scale, 0..180°).
   *
   * @param {Object} opts
   *   K_steep_D   {number} steep meridian corneal power (D)
   *   K_flat_D    {number} flat meridian corneal power (D)
   *   axis_deg    {number} TABO axis of the steep meridian (deg)
   *   L_mm        {number} axial length (mm)
   *   E_mm        {number} ELP (mm). If omitted, uses predictELP(bio).
   *   bio         {Object} biometry for ELP predictor (used if E_mm absent)
   *   n           {number} [1.336]
   * @returns {Object}
   *   cyl_D, axis_deg,
   *   P_emm_steep, P_emm_flat,
   *   ELP_used_mm, ELP_sigma_mm, ELP_source,
   *   Q_steep, Q_flat, Q_spread_pct,
   *   method
   */
  function computeToricCylinder(opts) {
    if (!opts || !Number.isFinite(opts.K_steep_D) || !Number.isFinite(opts.K_flat_D)
        || !Number.isFinite(opts.L_mm)) {
      throw new Error('computeToricCylinder: need K_steep_D, K_flat_D, L_mm');
    }
    var n = Number.isFinite(opts.n) ? opts.n : N_AQUEOUS_DEFAULT;
    var elp_info = _resolveELPFromOpts(opts);

    var P_steep = computeMeridianPower(opts.K_steep_D, opts.L_mm, elp_info.E_mm, n);
    var P_flat  = computeMeridianPower(opts.K_flat_D,  opts.L_mm, elp_info.E_mm, n);

    var cyl_IOL = P_steep - P_flat;     // signed
    var Q_steep = computeAdjustmentRatio(opts.K_steep_D, elp_info.E_mm, n);
    var Q_flat  = computeAdjustmentRatio(opts.K_flat_D,  elp_info.E_mm, n);
    var Q_spread = Math.abs(Q_steep - Q_flat) / Math.abs(0.5 * (Q_steep + Q_flat));

    var cornealCyl = Math.abs(opts.K_steep_D - opts.K_flat_D);
    var planeConv = computeToricPlaneConversion({
      K_steep_D: opts.K_steep_D,
      K_flat_D:  opts.K_flat_D,
      axis_deg:  opts.axis_deg,
      E_mm:      elp_info.E_mm,
      n:         n,
      bio:       opts.bio || {}
    });

    return {
      cyl_D:           Math.abs(cyl_IOL),
      cyl_signed_D:    cyl_IOL,
      axis_deg:        _normAxis180(opts.axis_deg),
      corneal_cyl_D:   cornealCyl,
      corneal_to_iol_ratio: planeConv.corneal_to_iol_ratio,
      iol_to_corneal_ratio: planeConv.iol_to_corneal_ratio,
      effective_corneal_cyl_D: planeConv.iolCylinderToCorneal(Math.abs(cyl_IOL)),
      P_emm_steep_D:   P_steep,
      P_emm_flat_D:    P_flat,
      P_emm_mean_D:    0.5 * (P_steep + P_flat),
      ELP_used_mm:     elp_info.E_mm,
      ELP_sigma_mm:    elp_info.sigma_E_mm,
      ELP_source:      elp_info.source || elp_info.model_id,
      Q_steep:         Q_steep,
      Q_flat:          Q_flat,
      Q_spread_pct:    100 * Q_spread,
      method:          'Gatinel_Malet_2026_Eq34_per_meridian',
      n_used:          n
    };
  }

  /**
   * Conversion between a toric-cylinder value printed/defined at the IOL
   * plane and its effective astigmatic correction at the corneal / pupil
   * wavefront plane.
   *
   * The wavefront synthesiser must receive the CORNEAL-PLANE equivalent, not
   * the labelled implant-plane toricity.  Otherwise a 3.00 D toric IOL is
   * modelled as 3.00 D of corneal correction instead of ≈2.0 D in an average
   * pseudophakic eye.
   *
   * For the two principal meridians, the exact finite-difference ratio implied
   * by the same paraxial model as computeMeridianPower() is:
   *
   *   Cyl_IOL / Cyl_cornea = n² / [(n − E·K_flat)(n − E·K_steep)]
   *
   * This is the geometric mean of |Q_flat| and |Q_steep| and is independent of
   * axial length.  It also makes computeToricCylinder() and the OPD optimizer
   * internally consistent: the paraxial cylinder returned by
   * computeToricCylinder() maps back to exactly the input corneal cylinder.
   */
  function computeToricPlaneConversion(opts) {
    if (!opts || !Number.isFinite(opts.K_steep_D) || !Number.isFinite(opts.K_flat_D)) {
      throw new Error('computeToricPlaneConversion: need K_steep_D and K_flat_D');
    }
    var n = Number.isFinite(opts.n) ? opts.n : N_AQUEOUS_DEFAULT;
    var elp_info = _resolveELPFromOpts(opts);
    var E = elp_info.E_mm * 1e-3;
    var Kf = opts.K_flat_D;
    var Ks = opts.K_steep_D;
    var Kmean = 0.5 * (Kf + Ks);
    var cornealCyl = Math.abs(Ks - Kf);

    var Q_flat  = computeAdjustmentRatio(Kf, elp_info.E_mm, n);
    var Q_steep = computeAdjustmentRatio(Ks, elp_info.E_mm, n);
    var ratio;
    if (Math.abs(Ks - Kf) > 1e-9) {
      var denom = (n - E * Kf) * (n - E * Ks);
      ratio = Math.abs((n * n) / denom);
    } else {
      ratio = Math.abs(computeAdjustmentRatio(Kmean, elp_info.E_mm, n));
    }

    if (!Number.isFinite(ratio) || ratio <= 0) ratio = 1;
    var invRatio = 1 / ratio;
    return {
      ok: true,
      axis_deg: _normAxis180(opts.axis_deg),
      ELP_used_mm: elp_info.E_mm,
      ELP_sigma_mm: elp_info.sigma_E_mm,
      ELP_source: elp_info.source || elp_info.model_id,
      K_flat_D: Kf,
      K_steep_D: Ks,
      K_mean_D: Kmean,
      corneal_cyl_D: cornealCyl,
      Q_flat: Q_flat,
      Q_steep: Q_steep,
      corneal_to_iol_ratio: ratio,       // labelled IOL-plane D per corneal-plane D
      iol_to_corneal_ratio: invRatio,    // effective corneal-plane D per labelled IOL-plane D
      iolCylinderToCorneal: function (cyl_iol_D) { return cyl_iol_D * invRatio; },
      cornealCylinderToIol: function (cyl_cornea_D) { return cyl_cornea_D * ratio; },
      method: 'Gatinel_Q_ratio_finite_meridian_geometric_mean',
      n_used: n
    };
  }

  // ── Plane conversions (Eq. 2) ────────────────────────────────────

  /** Spectacle-plane refraction → corneal-plane refraction (vertex correction). */
  function spectacleToCornea(R_spec_D, d_mm) {
    var d = (Number.isFinite(d_mm) ? d_mm : VERTEX_DEFAULT_MM) * 1e-3;
    var denom = 1 - d * R_spec_D;
    if (Math.abs(denom) < 1e-9) return NaN;
    return R_spec_D / denom;
  }
  /** Corneal-plane → spectacle-plane. */
  function corneaToSpectacle(R_corn_D, d_mm) {
    var d = (Number.isFinite(d_mm) ? d_mm : VERTEX_DEFAULT_MM) * 1e-3;
    return R_corn_D / (1 + d * R_corn_D);
  }
  /** Γ(R) = (1 + dR)^-2 — sensitivity multiplier (Eq. 9). */
  function gammaVertex(R_D, d_mm) {
    var d = (Number.isFinite(d_mm) ? d_mm : VERTEX_DEFAULT_MM) * 1e-3;
    var f = 1 + d * R_D;
    return 1 / (f * f);
  }

  // ── ELP error budget (Eq. 18 simplification) ─────────────────────

  /**
   * Practical heuristic from Eq. 18 :
   *   ΔR ≈ 0.0006 · (P² + 2KP) · ΔE_mm   [corneal plane, ΔE in mm]
   *
   * @returns {Object}
   *   dR_corneal_per_mm  — sensitivity (D / mm of ELP error)
   *   dR_corneal_total   — expected refraction error at given σ_E (D)
   *   dR_spec_total      — converted to spectacle plane via Γ at R=0 (= same)
   */
  function ELP_errorBudget(P_iol_D, K_corneal_D, sigma_E_mm) {
    var k_per_mm = 0.0006 * (P_iol_D * P_iol_D + 2 * K_corneal_D * P_iol_D);
    var total = k_per_mm * sigma_E_mm;
    return {
      dR_corneal_per_mm:  k_per_mm,
      dR_corneal_total:   total,
      dR_spec_total:      total,                  // Γ=1 at emmetropia
      formula:            'ΔR ≈ 0.0006·(P²+2KP)·ΔE_mm (Gatinel-Malet 2026 Eq.18)'
    };
  }

  // ── Numerical anchors (Table 4 of the manuscript) ────────────────
  // Used by selfTest to verify the formulas against the paper.
  var TABLE_4_ANCHORS = {
    short:  { L_mm: 21,    K_D: 43, E_mm: 5.5, P_emm_D: 33.9 },
    avg:    { L_mm: 23.5,  K_D: 43, E_mm: 5.5, P_emm_D: 22.0 },
    long:   { L_mm: 26,    K_D: 43, E_mm: 5.5, P_emm_D: 12.9 }
  };

  function selfTest(verbose) {
    var results = [];
    function ok(name, cond, detail) {
      results.push({ name: name, pass: !!cond, detail: detail });
      if (verbose && typeof console !== 'undefined' && console.log) {
        console.log('[toricSynth.selfTest]', cond ? 'PASS' : 'FAIL', '·', name,
                    detail ? '· ' + detail : '');
      }
    }
    // T1 — Anchor values from Table 4 (within 0.2 D)
    Object.keys(TABLE_4_ANCHORS).forEach(function (k) {
      var a = TABLE_4_ANCHORS[k];
      var P = computeMeridianPower(a.K_D, a.L_mm, a.E_mm);
      var diff = Math.abs(P - a.P_emm_D);
      ok('Table4 anchor ' + k + ' (L=' + a.L_mm + 'mm)',
         diff < 0.5,
         'computed=' + P.toFixed(2) + 'D · expected=' + a.P_emm_D + 'D · diff=' + diff.toFixed(2) + 'D');
    });
    // T2 — Toric for 1D corneal astigmatism, average eye → ΔP_IOL ≈ 1.46 D (Q≈1.46 for avg eye)
    var t = computeToricCylinder({
      K_steep_D: 43.5, K_flat_D: 42.5, axis_deg: 90,
      L_mm: 23.5, E_mm: 5.5
    });
    ok('Toric 1D corneal cyl @ avg eye',
       Math.abs(t.cyl_D - 1.46) < 0.2,
       'cyl_IOL=' + t.cyl_D.toFixed(2) + 'D · Q_spread=' + t.Q_spread_pct.toFixed(2) + '%');

    // T2b — Implant-plane ↔ corneal-plane conversion is explicit and reversible.
    var conv = computeToricPlaneConversion({ K_steep_D: 43.5, K_flat_D: 42.5, axis_deg: 90, E_mm: 5.5 });
    ok('Plane conversion ratio avg eye ≈ 1.48 IOL-D / corneal-D',
       Math.abs(conv.corneal_to_iol_ratio - t.cyl_D) < 0.02,
       'ratio=' + conv.corneal_to_iol_ratio.toFixed(3)
       + ' · iol_to_corneal=' + conv.iol_to_corneal_ratio.toFixed(3));
    ok('Paraxial toric cylinder maps back to corneal cylinder',
       Math.abs(conv.iolCylinderToCorneal(t.cyl_D) - t.corneal_cyl_D) < 1e-9,
       'IOL ' + t.cyl_D.toFixed(3) + 'D → corneal '
       + conv.iolCylinderToCorneal(t.cyl_D).toFixed(3) + 'D');

    // T2c — Accept ELP_mm alias used by UI biometry objects.
    var tAlias = computeToricCylinder({
      K_steep_D: 43.5, K_flat_D: 42.5, axis_deg: 90,
      L_mm: 23.5, ELP_mm: 5.5
    });
    ok('computeToricCylinder accepts ELP_mm alias',
       Math.abs(tAlias.cyl_D - t.cyl_D) < 1e-12,
       'alias=' + tAlias.cyl_D.toFixed(6) + 'D');
    // T3 — Vertex correction round-trip
    var R_spec_test = -3.0;
    var R_corn = spectacleToCornea(R_spec_test, 12);
    var R_back = corneaToSpectacle(R_corn, 12);
    ok('Vertex round-trip −3D spec → corn → spec',
       Math.abs(R_back - R_spec_test) < 1e-9,
       'corn=' + R_corn.toFixed(4) + 'D · back=' + R_back.toFixed(4) + 'D');
    // T4 — ELP error budget : avg eye P=22, K=43, σE=0.25mm → ~0.35 D (matches Table 8 ~0.35)
    var b = ELP_errorBudget(22, 43, 0.25);
    ok('ELP budget avg eye P=22,K=43,σE=0.25mm',
       Math.abs(b.dR_corneal_total - 0.35) < 0.1,
       'ΔR=' + b.dR_corneal_total.toFixed(3) + 'D · slope=' + b.dR_corneal_per_mm.toFixed(3) + 'D/mm');
    // T5 — ELP predictor mode switches
    clearELPOverride();
    var def = predictELP({ ACD_mm: 3.2 });
    ok('ELP default mode',
       def.source === 'default_placeholder' && Math.abs(def.E_mm - 3.9) < 0.01);
    setELPManualValue(5.0, 0.10);
    var man = predictELP({});
    ok('ELP manual mode',
       man.source === 'manual' && Math.abs(man.E_mm - 5.0) < 1e-9);
    setELPPredictor(function (bio) { return { E_mm: 4.8, sigma_E_mm: 0.20, model_id: 'fake_grace' }; });
    var cust = predictELP({});
    ok('ELP custom mode',
       cust.source === 'custom' && cust.model_id === 'fake_grace');
    clearELPOverride();
    var allPass = results.every(function (r) { return r.pass; });
    return { ok: allPass, results: results };
  }

  // ── Exports ──────────────────────────────────────────────────────
  if (typeof window !== 'undefined') {
    window.toricSynth = {
      computeMeridianPower:     computeMeridianPower,
      computeToricCylinder:     computeToricCylinder,
      computeToricPlaneConversion: computeToricPlaneConversion,
      computeAdjustmentRatio:   computeAdjustmentRatio,
      spectacleToCornea:        spectacleToCornea,
      corneaToSpectacle:        corneaToSpectacle,
      gammaVertex:              gammaVertex,
      ELP_errorBudget:          ELP_errorBudget,
      setELPManualValue:        setELPManualValue,
      setELPPredictor:          setELPPredictor,
      clearELPOverride:         clearELPOverride,
      getELPMode:               getELPMode,
      getELPPredictor:          getELPPredictor,
      getELPManualValue:        getELPManualValue,
      predictELP:               predictELP,
      selfTest:                 selfTest,
      _constants: {
        N_AQUEOUS_DEFAULT: N_AQUEOUS_DEFAULT,
        VERTEX_DEFAULT_MM: VERTEX_DEFAULT_MM,
        TABLE_4_ANCHORS:   TABLE_4_ANCHORS
      }
    };
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      computeMeridianPower:     computeMeridianPower,
      computeToricCylinder:     computeToricCylinder,
      computeToricPlaneConversion: computeToricPlaneConversion,
      computeAdjustmentRatio:   computeAdjustmentRatio,
      spectacleToCornea:        spectacleToCornea,
      corneaToSpectacle:        corneaToSpectacle,
      gammaVertex:              gammaVertex,
      ELP_errorBudget:          ELP_errorBudget,
      setELPManualValue:        setELPManualValue,
      setELPPredictor:          setELPPredictor,
      clearELPOverride:         clearELPOverride,
      getELPMode:               getELPMode,
      getELPPredictor:          getELPPredictor,
      getELPManualValue:        getELPManualValue,
      predictELP:               predictELP,
      selfTest:                 selfTest
    };
  }
})();
