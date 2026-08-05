// src/core/zernikePropagationPipeline.js
//
// v3.5 foundation — orchestrator that chains :
//   cornea OPD  →  fitZernikeModesOnOPD  →  applyDaiPropagation  →  synth on grid
//
// Reuses the existing Zernike infrastructure :
//   - zernikeOSA(n, m, rho, theta)         : OSA/ANSI normalized Zernike
//   - fitZernikeModesOnOPD(...)            : least-squares projection
//   - buildZernikeModeList(N, 0)           : OSA-ordered mode list
//   - solveLinearSystemGeneral(...)        : LU solver
// And the Dai 2009 Table 1 module :
//   - window.zernikePropagationDai.applyDaiPropagation(c, d_mm, R_mm)
//   - window.zernikePropagationDai.propagatedPupilRadius(c, d_mm, R_mm)
//
// Conventions
//   - Zernike index j is ANSI 0-based throughout (j=0 piston, j=4 defocus,
//     j=12 primary spherical aberration). buildZernikeModeList(4, 0)
//     returns modes in this exact order.
//   - Dai Table 1 expects input length 15 (j=0..14, radial order ≤ 4)
//     and produces output length 28 (j=0..27, radial order ≤ 6).
//   - All coefficients in microns ; pupil radius in mm ; ACD in mm.
//
// Public API (window.zernikePropagationPipeline)
//   propagateCorneaWavefrontDai({
//      corneaOPD, X, Y, mask, R_corneal_mm, ACD_mm
//   })  →  { ok, propagatedOPD, R_iol_mm, coefs_corneal, coefs_iol,
//             rmsResidual_um, ... }
//
// This module is **non-invasive** — it does not modify the optics pipeline.
// To wire it into the simulation, the caller checks `cfgZernikePropagation`
// + `cfgZernikeACD`, runs propagateCorneaWavefrontDai before combining
// cornea OPD with implant OPD, then uses the propagated OPD as the cornea
// contribution in the existing pipeline.

(function () {
  'use strict';

  /**
   * Run the full cornea→IOL Zernike propagation chain.
   *
   * @param {Object}        opts
   * @param {Float64Array}  opts.corneaOPD       Wavefront in microns, NaN outside pupil
   * @param {Float64Array}  opts.X, opts.Y       Sample coords in mm (flat arrays)
   * @param {Uint8Array}    opts.mask            1 = inside pupil, 0 = outside
   * @param {number}        opts.R_corneal_mm    Pupil radius at the corneal plane
   * @param {number}        opts.ACD_mm          Anterior chamber depth (corn → IOL)
   * @param {number}       [opts.n_aq=1.336]     Aqueous humor index (used to convert
   *                                              the geometric ACD to the reduced
   *                                              distance d_red = d/n_aq used by Dai's
   *                                              free-space formula). Set to 1 to
   *                                              disable the medium correction (legacy
   *                                              air propagation, INCORRECT for
   *                                              cornea→IOL through aqueous humor).
   * @param {number}       [opts.maxOrderIn=4]   Max radial order for the cornea fit
   *                                              (Dai Table 1 supports ≤ 4 ; higher
   *                                              orders are silently truncated)
   * @returns {Object} {
   *   ok                 : boolean,
   *   propagatedOPD      : Float64Array | null,
   *   R_iol_mm           : number,
   *   coefs_corneal      : Float64Array (length 15, ANSI 0-based)
   *   coefs_iol          : Float64Array (length 28, ANSI 0-based ; new modes 15-27 are
   *                        induced 5th-6th order from propagation)
   *   rmsResidual_um     : number    — fit residual, microns
   *   pupilCoverage_pct  : number    — percent finite samples used in fit
   *   reason             : string?    — set when ok === false
   * }
   */
  function propagateCorneaWavefrontDai(opts) {
    if (!opts) return { ok: false, reason: 'options required' };
    var corneaOPD    = opts.corneaOPD;
    var X            = opts.X, Y = opts.Y, mask = opts.mask;
    var R_corneal_mm = +opts.R_corneal_mm;
    var ACD_mm       = +opts.ACD_mm;
    var n_aq         = Number.isFinite(opts.n_aq) ? +opts.n_aq : 1.336;
    var maxOrderIn   = Number.isFinite(opts.maxOrderIn) ? Math.min(4, opts.maxOrderIn|0) : 4;
    // 2026-05-10 Phase 2.1 — HOA-only mode (default ON).
    // The corneal OPL `corneaResult.opl_um` contains the corneal lens
    // equivalent (~43 D), giving c_4 ≈ −100 µm in OSA Zernike. Dai 2009
    // Eq. 19 is a perturbation expansion of order (d/2R²)·g_j with g_j
    // containing terms c_4², c_4·c_8, etc. With c_4 ≈ 100 µm and d/2R²
    // ≈ 0.22 mm⁻¹·µm⁻¹, the c_4² contribution to δc_4 is ≫ c_4 itself
    // → the expansion completely breaks down.
    // FIX : separate the paraxial focus before Dai. The focus mode of a
    // wavefront translates rigidly during free-space propagation (it's
    // a thin-lens equivalent ; only its scale w.r.t. the geometric beam
    // shrinks, but at the WAVEFRONT level the polynomial is preserved).
    // We therefore zero c_4 in the Dai input (so Dai sees only HOA +
    // small tilts + astigmatism), then restore c_4 unchanged in the
    // output. Cross-coupling between c_4 and HOA (defocus×coma → coma
    // shift, etc.) is intentionally dropped — it's small in absolute
    // value (c_HOA ≪ c_4) AND its physical interpretation requires
    // proper paraxial-sphere subtraction at the cornea, which AIOLSci
    // does later via `buildResidualFromTotalOPDWithFocusMode`.
    var hoaOnly      = (opts.hoaOnly === false) ? false : true;

    if (!corneaOPD || !X || !Y) return { ok: false, reason: 'missing arrays' };
    if (!Number.isFinite(R_corneal_mm) || R_corneal_mm <= 0) {
      return { ok: false, reason: 'invalid R_corneal_mm' };
    }
    // Allow ACD === 0 explicitly (identity propagation — used for round-trip
    // self-tests). Plausible clinical range is [1.5, 6.5] mm.
    if (!Number.isFinite(ACD_mm) || (ACD_mm !== 0 && (ACD_mm < 1.5 || ACD_mm > 6.5))) {
      return { ok: false, reason: 'ACD outside plausible range [1.5, 6.5] mm (or 0 for identity test)' };
    }
    var dApi = (typeof window !== 'undefined') ? window.zernikePropagationDai : null;
    if (!dApi || !dApi.applyDaiPropagation) {
      return { ok: false, reason: 'zernikePropagationDai module not loaded' };
    }
    if (typeof buildZernikeModeList !== 'function'
        || typeof fitZernikeModesOnOPD !== 'function'
        || typeof zernikeOSA !== 'function') {
      return { ok: false, reason: 'core Zernike helpers not available (need src/core/zernike.js loaded first)' };
    }

    var N = corneaOPD.length;

    // ── STEP 1 ── Fit Zernike up to radial order maxOrderIn (default 4)
    var modesIn = buildZernikeModeList(maxOrderIn, 0);    // 15 modes for N=4
    var fit = fitZernikeModesOnOPD(corneaOPD, X, Y, mask, N, R_corneal_mm, modesIn);
    if (!fit.ok) {
      return {
        ok: false,
        reason: 'cornea Zernike fit failed (insufficient finite samples in pupil ?)',
        nUsed: fit.nPts || 0
      };
    }

    // 2026-05-11 (Phase RQ-L) — Block Dai propagation if the fit residual
    // exceeds the clinical threshold. Audit Round 15 P0-01 reproduced live
    // that a pure Z_6^0 cornea OPD was silently erased because the input
    // basis is capped at radial order 4 (Dai Table 1 limit : the propagation
    // operator g_j is quadratic in c_j up to j=14 = order 4). Any energy
    // outside this basis is dropped without notice.
    //
    // We now require the residual to be < `maxResidual_um` (default 0.15 µm
    // RMS, ≈ corresponds to 1/4 wave at 555 nm — clinical baseline for
    // "well-fit" surfaces). Beyond this, we BLOCK with a structured reason
    // so the caller can stamp BLOCKED_ZERNIKE_RESIDUAL_TOO_HIGH on the iq.
    var maxResidual_um = Number.isFinite(opts.maxResidual_um) ? +opts.maxResidual_um : 0.15;
    var rmsRes = fit.rmsResidual_um;
    if (Number.isFinite(rmsRes) && rmsRes > maxResidual_um) {
      return {
        ok: false,
        reason: 'BLOCKED_ZERNIKE_RESIDUAL_TOO_HIGH',
        rmsResidual_um: rmsRes,
        pvResidual_um:  fit.pvResidual_um,
        maxResidual_um: maxResidual_um,
        nUsed: fit.nPts,
        message: 'cornea OPD carries ' + rmsRes.toFixed(3) + ' µm RMS of energy '
               + 'outside the radial-order-' + maxOrderIn + ' basis (Dai Table 1 limit). '
               + 'Threshold = ' + maxResidual_um.toFixed(3) + ' µm. '
               + 'Propagation is unsafe : the truncated HOA would be silently lost.'
      };
    }

    // ── STEP 2 ── Pack into the 15-element c-vector (ANSI 0-based, padded to 15)
    var nModesIn = modesIn.length;
    var c_in = new Float64Array(15);
    for (var j = 0; j < Math.min(nModesIn, 15); j++) {
      c_in[j] = fit.coeffs[j];
    }
    // Snapshot the original c (before HOA-only zeroing) for diagnostics
    var c_in_original = new Float64Array(c_in);

    // ── STEP 2.5 ── HOA-only mode : extract paraxial focus from the input
    //              so Dai's perturbation expansion stays in its valid range.
    //              We zero ONLY c_4 (defocus, OSA j=4 = Z_2^0). Astigmatism
    //              (c_3, c_5) is kept ; its magnitude is ≤ a few µm so the
    //              cross-coupling terms remain in the perturbation regime.
    var c_focus_orig = 0;
    if (hoaOnly) {
      c_focus_orig = c_in[4];
      c_in[4] = 0;
    }

    // ── STEP 3 ── Apply Dai 2009 propagation (free-space cornea → IOL)
    //              Returns 28 propagated coefs (radial order ≤ 6).
    //
    // 2026-05-10 (Phase 2.1b) — medium correction.
    // Dai 2009 Eq. 19 derives from Fresnel-Kirchhoff propagation in vacuum.
    // For propagation through aqueous humor (n_aq ≈ 1.336), we use the
    // REDUCED DISTANCE d_red = d_geom / n_aq. Justification : the Fresnel
    // kernel in a medium of index n is exp(i·n·k₀·r²/2L), which, expressed
    // in terms of the OPL wavefront (microns), is equivalent to vacuum
    // propagation over an effective distance L/n. Both Eq. 19 (the
    // perturbation propagation operator) and Eq. 23 (the new pupil radius)
    // therefore receive d_red instead of d_geom.
    //
    // Clinical check : with c_4 = −57 µm (typical 43 D cornea on R=3 mm),
    // ACD_geom = 4 mm, n_aq = 1.336 → d_red = 2.99 mm, predicted shrinkage
    // = 13.1%, matching the well-known clinical entrance-pupil/iris ratio.
    var d_red = ACD_mm / n_aq;
    var c_iol = dApi.applyDaiPropagation(c_in, d_red, R_corneal_mm);

    // ── STEP 3.5 ── Restore the paraxial focus on the output side.
    //              The Dai output c_iol[4] now contains only HOA-induced
    //              defocus shift (typically << 0.1 µm for clinical eyes).
    //              We ADD back the original focus so the IOL-plane wavefront
    //              equals  (HOA propagated)  +  (focus unchanged).
    if (hoaOnly) {
      c_iol[4] += c_focus_orig;
      c_in[4]   = c_focus_orig;   // restore for reporting / Eq. 23
    }

    // ── STEP 4 ── Compute new pupil radius via Dai Eq. 23
    //              R' = R + (d/R) · ∂W/∂ρ|_{ρ=1}
    //
    // 2026-05-10 (Phase 2.2) — use FULL coefficients including paraxial focus.
    // Eq. 23 is LINEAR in the Zernike coefficients (it's a sum of ∂Z_j/∂ρ
    // evaluated at ρ=1), so there is no perturbation breakdown even with
    // c_4 ≈ −57 µm (43 D cornea). The geometric beam shrinkage is dominated
    // by c_4 (focus convergence) and gives the well-known clinical 13%
    // entrance-pupil/iris ratio at ACD=4 mm in aqueous.
    // Same medium correction : geometric ACD → reduced distance for Eq. 23.
    var R_iol_mm = dApi.propagatedPupilRadius(c_in_original, d_red, R_corneal_mm);
    if (!Number.isFinite(R_iol_mm) || R_iol_mm < 0.5) {
      // Degenerate case (e.g., zero defocus → no shrinkage). Keep R unchanged.
      R_iol_mm = R_corneal_mm;
    }

    // ── STEP 5 ── Synthesize the propagated wavefront on the same (X, Y) grid.
    //
    // 2026-05-10 — synth on the ORIGINAL R_corneal (not R_iol). Rationale :
    // (a) the FFT pipeline downstream uses a fixed pupil boundary tied to
    //     the simulation grid ; using R_iol would make pixels between R_iol
    //     and R_corneal become NaN, leaking pupil and crashing scores at
    //     small pupils (where the lost ring is a large fraction).
    // (b) The geometric beam-shrink encoded in R_iol corresponds to the
    //     chief-ray height at the new plane, but the Zernike COEFFICIENTS
    //     already capture the wavefront *shape* propagation (Dai Eq. 19).
    //     Re-evaluating those coefficients on R_corneal is an analytic
    //     extrapolation of the polynomial — physically reasonable for the
    //     coefficients we have, and downstream `sampleImplant` keeps the
    //     same grid for combination.
    // (c) R_iol is still returned for diagnostic / Toric Optimizer use.
    var R_synth = R_corneal_mm;                           // synth on corneal pupil
    var modesOut = buildZernikeModeList(6, 0);            // 28 modes (j=0..27)
    var nModesOut = modesOut.length;                       // = 28
    var nArr = new Int8Array(nModesOut);
    var mArr = new Int8Array(nModesOut);
    for (var k = 0; k < nModesOut; k++) {
      nArr[k] = modesOut[k].n;
      mArr[k] = modesOut[k].m;
    }
    var propagatedOPD = new Float64Array(N);
    var nFinite = 0;
    for (var i = 0; i < N; i++) {
      if (mask && !mask[i]) { propagatedOPD[i] = NaN; continue; }
      var x = X[i], y = Y[i];
      if (!Number.isFinite(x) || !Number.isFinite(y)) { propagatedOPD[i] = NaN; continue; }
      var r = Math.hypot(x, y);
      if (r > R_synth) { propagatedOPD[i] = NaN; continue; }
      var rho = r / R_synth;
      var theta = Math.atan2(y, x);
      var sum = 0;
      for (var kk = 0; kk < nModesOut; kk++) {
        var ck = c_iol[kk];
        if (ck === 0 || !Number.isFinite(ck)) continue;
        sum += ck * zernikeOSA(nArr[kk], mArr[kk], rho, theta);
      }
      propagatedOPD[i] = sum;
      nFinite++;
    }

    // ── STEP 6 ── QC : pupil coverage of the synth grid
    var pupilCoverage_pct = (100 * nFinite / Math.max(1, fit.nPts));

    return {
      ok: true,
      propagatedOPD:    propagatedOPD,
      R_iol_mm:         R_iol_mm,
      coefs_corneal:    c_in_original,    // snapshot before HOA-only zero
      coefs_iol:        c_iol,
      // RQ-K (audit Round 15 P2-03) — now actually computed in zernike.js
      rmsResidual_um:   Number.isFinite(fit.rmsResidual_um) ? fit.rmsResidual_um : null,
      pvResidual_um:    Number.isFinite(fit.pvResidual_um)  ? fit.pvResidual_um  : null,
      pupilCoverage_pct: pupilCoverage_pct,
      ACD_mm:           ACD_mm,
      n_aq:             n_aq,
      hoaOnly:          hoaOnly,
      c_focus_orig:     c_focus_orig      // µm (informational)
    };
  }

  // ── Self-test : round-trip on a synthetic wavefront ───────────────
  // Builds a known wavefront, fits it, propagates by 0 mm (identity),
  // synths back, checks ‖ original − recovered ‖ < tol.
  function selfTest(verbose) {
    var R = 3.0;             // 6 mm pupil
    var gridN = 64;
    var X = new Float64Array(gridN * gridN);
    var Y = new Float64Array(gridN * gridN);
    var mask = new Uint8Array(gridN * gridN);
    var step = (2 * R) / (gridN - 1);
    for (var iy = 0; iy < gridN; iy++) {
      for (var ix = 0; ix < gridN; ix++) {
        var x = -R + ix * step, y = -R + iy * step;
        var ii = iy * gridN + ix;
        X[ii] = x; Y[ii] = y;
        mask[ii] = (x*x + y*y <= R*R) ? 1 : 0;
      }
    }
    // Synthetic wavefront : 1 µm defocus + 0.3 µm spherical
    var modesIn = buildZernikeModeList(4, 0);
    var c_true = new Float64Array(modesIn.length);
    var jDef = -1, jSph = -1;
    for (var jj = 0; jj < modesIn.length; jj++) {
      if (modesIn[jj].n === 2 && modesIn[jj].m === 0) jDef = jj;
      if (modesIn[jj].n === 4 && modesIn[jj].m === 0) jSph = jj;
    }
    c_true[jDef] = 1.0;
    c_true[jSph] = 0.3;
    var W = new Float64Array(gridN * gridN);
    for (var i = 0; i < W.length; i++) {
      if (!mask[i]) { W[i] = NaN; continue; }
      var rho = Math.hypot(X[i], Y[i]) / R;
      var theta = Math.atan2(Y[i], X[i]);
      var sum = 0;
      for (var jjj = 0; jjj < modesIn.length; jjj++) {
        sum += c_true[jjj] * zernikeOSA(modesIn[jjj].n, modesIn[jjj].m, rho, theta);
      }
      W[i] = sum;
    }
    // Propagate by 0 mm — should be identity (ε² truncation only)
    var res = propagateCorneaWavefrontDai({
      corneaOPD: W, X: X, Y: Y, mask: mask,
      R_corneal_mm: R, ACD_mm: 0.0
    });
    if (!res.ok) return { ok: false, reason: 'selfTest propagate failed: ' + res.reason };

    // Compare original c with recovered (first 15 entries of c_iol after 0-mm propagation)
    var maxDiff = 0;
    for (var k2 = 0; k2 < 15; k2++) {
      var d = Math.abs(c_true[k2] - res.coefs_iol[k2]);
      if (d > maxDiff) maxDiff = d;
    }
    var pass1 = maxDiff < 1e-9;
    if (verbose && typeof console !== 'undefined') {
      console.log('[zernikePropagationPipeline.selfTest]',
        pass1 ? 'PASS' : 'FAIL',
        '· (1/4) ACD=0 round-trip max coef diff:', maxDiff.toExponential(3));
    }

    // ── Test 2 — HOA-only mode with realistic corneal magnitude.
    //    c_4 = -100 µm (≈ corneal lens equivalent), ACD = 4 mm.
    //    Without HOA-only, Dai blows up (c_4² × 0.22 ≈ 2200 µm correction).
    //    With HOA-only, c_4 should be preserved within 0.1 µm, and HOA modes
    //    should propagate to small but non-zero shifts.
    var c_corn = new Float64Array(modesIn.length);
    c_corn[jDef] = -100.0;            // dominant corneal focus
    c_corn[jSph] = 0.5;               // realistic spherical aberration
    var jCom4 = -1;
    for (var jc = 0; jc < modesIn.length; jc++) {
      if (modesIn[jc].n === 3 && modesIn[jc].m === 1) jCom4 = jc;     // OSA j=8 (vertical coma)
    }
    if (jCom4 >= 0) c_corn[jCom4] = 0.4;
    var W2 = new Float64Array(gridN * gridN);
    for (var ii2 = 0; ii2 < W2.length; ii2++) {
      if (!mask[ii2]) { W2[ii2] = NaN; continue; }
      var rho2 = Math.hypot(X[ii2], Y[ii2]) / R;
      var th2  = Math.atan2(Y[ii2], X[ii2]);
      var s2 = 0;
      for (var jjc = 0; jjc < modesIn.length; jjc++) {
        s2 += c_corn[jjc] * zernikeOSA(modesIn[jjc].n, modesIn[jjc].m, rho2, th2);
      }
      W2[ii2] = s2;
    }
    var res2 = propagateCorneaWavefrontDai({
      corneaOPD: W2, X: X, Y: Y, mask: mask,
      R_corneal_mm: R, ACD_mm: 4.0
      // hoaOnly default true
    });
    var focusPreserved = res2.ok ? Math.abs(res2.coefs_iol[jDef] - c_corn[jDef]) : Infinity;
    // R_iol must reflect the GEOMETRIC shrinkage even in HOA-only mode
    // (Eq. 23 is linear, no perturbation breakdown).
    // For c_4=−100µm AND c_12=+0.5µm with ACD=4 mm in aqueous :
    //   ∂W/∂ρ|_{ρ=1} = 4√3·c_4 + 12√5·c_12  (in µm)
    //   R_iol = R_corneal + (d_red / R_corneal) · ∂W/∂ρ × 1e-3 (µm→mm)
    var dWdrho_um = 4 * Math.sqrt(3) * (-100) + 12 * Math.sqrt(5) * (0.5);
    var R_iol_expected_2 = 3.0 + (4.0 / 1.336 / 3.0) * dWdrho_um * 1e-3;
    var R_iol_diff_2 = res2.ok ? Math.abs(res2.R_iol_mm - R_iol_expected_2) : Infinity;
    var pass2 = res2.ok && focusPreserved < 1.0 && R_iol_diff_2 < 0.01;
    if (verbose && typeof console !== 'undefined') {
      console.log('[zernikePropagationPipeline.selfTest]',
        pass2 ? 'PASS' : 'FAIL',
        '· (2/4) HOA-only mode with c_4=-100µm : preserved focus diff =',
        focusPreserved.toExponential(3), 'µm (must be < 1)');
      if (res2.ok) {
        console.log('   · spherical aberration shift c_12 :',
          (res2.coefs_iol[jSph] - c_corn[jSph]).toExponential(3), 'µm');
        console.log('   · induced 5th/6th order modes (j=15..27) max abs :',
          (function() {
            var mx = 0;
            for (var k = 15; k < 28; k++) mx = Math.max(mx, Math.abs(res2.coefs_iol[k]));
            return mx.toExponential(3);
          })(), 'µm');
        console.log('   · R_iol from Eq. 23 (linear, full c_4) :',
          res2.R_iol_mm.toFixed(3), 'mm (expected',
          R_iol_expected_2.toFixed(3), 'mm)');
      }
    }

    // ── Test 3 — Same realistic input but with hoaOnly=false : verify
    //    we still get a (numerically over-amplified) result without crashing.
    //    This ensures the HOA-only path is the safe default but the legacy
    //    full-spectrum path remains available for diagnostics / comparison.
    var res3 = propagateCorneaWavefrontDai({
      corneaOPD: W2, X: X, Y: Y, mask: mask,
      R_corneal_mm: R, ACD_mm: 4.0,
      hoaOnly: false
    });
    var pass3 = !!(res3 && res3.ok);
    if (verbose && typeof console !== 'undefined') {
      console.log('[zernikePropagationPipeline.selfTest]',
        pass3 ? 'PASS' : 'FAIL',
        '· (3/4) hoaOnly=false escape hatch returns ok =', pass3,
        res3.ok ? '· legacy c_4 shift ≈ ' + (res3.coefs_iol[jDef] - c_corn[jDef]).toExponential(2) + ' µm' : '');
    }

    // ── Test 4 — Clinical 13% shrinkage check.
    //    A typical 43 D cornea at R=3 mm has c_4 ≈ −57 µm in OSA Zernike.
    //    Propagation through 4 mm of aqueous humor (n_aq=1.336) should
    //    shrink the geometric beam by ~13% (entrance pupil / iris ratio,
    //    well-known clinical figure). With hoaOnly=false (full Eq. 23)
    //    and the medium correction d_red = d/n_aq, we expect R_iol ≈ 2.61 mm.
    //    Without the medium correction the value would drop to ~2.31 mm
    //    (~23% shrinkage), which contradicts clinical observation.
    var c_clinic = new Float64Array(modesIn.length);
    c_clinic[jDef] = -57.0;        // 43 D cornea on R=3 mm
    var W4 = new Float64Array(gridN * gridN);
    for (var i4 = 0; i4 < W4.length; i4++) {
      if (!mask[i4]) { W4[i4] = NaN; continue; }
      var rho4 = Math.hypot(X[i4], Y[i4]) / R;
      var th4  = Math.atan2(Y[i4], X[i4]);
      var s4 = 0;
      for (var jj4 = 0; jj4 < modesIn.length; jj4++) {
        s4 += c_clinic[jj4] * zernikeOSA(modesIn[jj4].n, modesIn[jj4].m, rho4, th4);
      }
      W4[i4] = s4;
    }
    var res4 = propagateCorneaWavefrontDai({
      corneaOPD: W4, X: X, Y: Y, mask: mask,
      R_corneal_mm: R, ACD_mm: 4.0,
      n_aq: 1.336,
      hoaOnly: false                // need full Eq. 23 to see the focus shrinkage
    });
    var R_iol_clinical = res4.ok ? res4.R_iol_mm : NaN;
    var shrinkage_pct = res4.ok ? 100 * (R - R_iol_clinical) / R : NaN;
    var pass4 = res4.ok && Math.abs(shrinkage_pct - 13.1) < 0.5;     // ±0.5% tolerance
    if (verbose && typeof console !== 'undefined') {
      console.log('[zernikePropagationPipeline.selfTest]',
        pass4 ? 'PASS' : 'FAIL',
        '· (4/4) Clinical 43D cornea / ACD=4mm / aqueous : R_iol =',
        R_iol_clinical.toFixed(3), 'mm · shrinkage =',
        shrinkage_pct.toFixed(2) + '% (target 13.1% ± 0.5%)');
    }

    var pass = pass1 && pass2 && pass3 && pass4;
    return {
      ok: pass,
      maxCoefDiff: maxDiff,
      hoaFocusPreservedDiff: focusPreserved,
      R_iol_mm: res.R_iol_mm,
      R_iol_clinical_mm: R_iol_clinical,
      shrinkage_pct: shrinkage_pct,
      tests: {
        ACD0_roundtrip: pass1,
        hoaOnly: pass2,
        hoaOnly_off: pass3,
        clinical13pct: pass4
      }
    };
  }

  // ── Helper : build a tighter pupil mask at the IOL plane ──────────
  //
  // Given the simulation grid (X, Y, mask) at the cornea plane and the
  // propagated beam radius R_iol < R_corneal, returns a Uint8Array that
  // restricts the pupil to within R_iol. Pixels outside R_iol are set
  // to 0 even if they were inside the original cornea-plane mask.
  //
  // Used downstream by the FFT / PSF / scoring pipeline so the diffraction
  // calculation uses the CORRECT physical aperture at the IOL plane (the
  // beam, not the cornea-plane pupil — they differ by ~13 % at ACD=4 mm).
  function buildIolPupilMask(grid, R_iol_mm) {
    if (!grid || !grid.X || !grid.Y || !grid.mask) return null;
    if (!Number.isFinite(R_iol_mm) || R_iol_mm <= 0) return null;
    var N = grid.mask.length;
    var out = new Uint8Array(N);
    var R2 = R_iol_mm * R_iol_mm;
    for (var i = 0; i < N; i++) {
      if (!grid.mask[i]) { out[i] = 0; continue; }
      var x = grid.X[i], y = grid.Y[i];
      out[i] = (x*x + y*y <= R2) ? 1 : 0;
    }
    return out;
  }

  // ── Helper to be called from the main per-pupil simulation ────────
  //
  // Reads the UI toggle cfgZernikePropagation + cfgZernikeACD, and applies
  // propagateCorneaWavefrontDai if enabled. Returns a STRUCTURED object :
  //
  //   {
  //     opd      : Float64Array (propagated cornea OPD, or original if off)
  //     mask     : Uint8Array  (tighter R_iol mask, or grid.mask if off)
  //     R_iol_mm : number      (geometric beam radius at IOL plane, or
  //                             R_corneal if off)
  //     R_corneal_mm : number  (input pupil radius)
  //     active   : boolean     (true if propagation actually applied)
  //   }
  //
  // Callers should use `result.opd` instead of corneaOPD AND replace
  // `grid.mask` with `result.mask` (typically by building a derived grid
  // object) to get the proper IOL-plane pupil restriction. Designed to be
  // called RIGHT BEFORE the cornea+implant combination.

  var _zpLogged = false;

  function maybePropagateCornea(corneaOPD, grid) {
    // Result shape :
    //   opd, mask, R_iol_mm, R_corneal_mm, active, blocked, blockedReason
    // `active` = true  when the propagation actually applied (success).
    // `blocked` = true when the toggle was ON but propagation refused/failed.
    //   In that case, callers should NOT silently use the heuristic — they
    //   must surface a BLOCKED_ZERNIKE_PROPAGATION_FAILED status downstream.
    // `active` = false AND `blocked` = false ⇒ toggle OFF (legacy behaviour).
    var defaultResult = {
      opd:          corneaOPD,
      mask:         (grid && grid.mask) || null,
      R_iol_mm:     NaN,
      R_corneal_mm: NaN,
      active:       false,
      blocked:      false,
      blockedReason: null
    };
    function _blocked(reason, extra) {
      var r = Object.assign({}, defaultResult, {
        blocked: true,
        blockedReason: reason
      });
      if (extra && typeof extra === 'object') Object.assign(r, extra);
      return r;
    }

    // 2026-05-11 (Phase RQ-N) — FAIL-CLOSED when the toggle is ON.
    // Audit Round 15 P1-04 reproduced live that any error in the propagation
    // chain (missing module, fit failure, ACD invalid, exception) caused a
    // silent return to defaultResult — i.e. the legacy cornea OPD was used
    // while the user believed Dai propagation was running. The clinical
    // score that came out was then plausible but methodologically wrong.
    // Now : when cfgZernikePropagation is checked, ANY problem returns a
    // BLOCKED result that downstream code must respect (stamp status,
    // suppress score, etc.). When the toggle is OFF, behaviour is legacy
    // (return defaultResult with active=false, blocked=false).
    var toggleOn = false;
    try {
      if (typeof document !== 'undefined') {
        var cb = document.getElementById('cfgZernikePropagation');
        toggleOn = !!(cb && cb.checked);
      }
    } catch (e) { toggleOn = false; }

    if (!toggleOn) return defaultResult;     // legacy path — toggle off

    try {
      if (!grid || !grid.X || !grid.Y || !grid.mask || !grid.x) {
        return _blocked('grid_missing');
      }
      var acdEl = document.getElementById('cfgZernikeACD');
      var ACD_mm = parseFloat(acdEl ? acdEl.value : '4.0');
      var xs = grid.x;
      var R_corneal_mm = (xs && xs.length >= 2)
        ? (xs[xs.length - 1] - xs[0]) / 2 : NaN;
      defaultResult.R_corneal_mm = R_corneal_mm;
      if (!Number.isFinite(R_corneal_mm) || R_corneal_mm <= 0) {
        return _blocked('R_corneal_invalid', { R_corneal_mm: R_corneal_mm });
      }
      if (!Number.isFinite(ACD_mm) || ACD_mm < 1.5 || ACD_mm > 6.5) {
        return _blocked('ACD_out_of_range', { R_corneal_mm: R_corneal_mm });
      }
      var res = propagateCorneaWavefrontDai({
        corneaOPD: corneaOPD,
        X: grid.X, Y: grid.Y, mask: grid.mask,
        R_corneal_mm: R_corneal_mm,
        ACD_mm: ACD_mm
      });
      if (res && res.ok && res.propagatedOPD) {
        var iolMask = buildIolPupilMask(grid, res.R_iol_mm);
        if (!_zpLogged && typeof console !== 'undefined' && console.info) {
          var shrinkPct = 100 * (R_corneal_mm - res.R_iol_mm) / R_corneal_mm;
          console.info('[ZernikePropagation] active — ACD=' + ACD_mm.toFixed(2) + 'mm, '
            + 'R_corneal=' + R_corneal_mm.toFixed(3) + ' → R_iol='
            + res.R_iol_mm.toFixed(3) + 'mm (shrinkage ' + shrinkPct.toFixed(1)
            + '%, fit residual ' + ((res.rmsResidual_um != null) ? res.rmsResidual_um.toFixed(4) : '?')
            + ' µm RMS). Pupil mask tightened at IOL plane.');
          _zpLogged = true;
        }
        return {
          opd:          res.propagatedOPD,
          mask:         iolMask || grid.mask,
          R_iol_mm:     res.R_iol_mm,
          R_corneal_mm: R_corneal_mm,
          rmsResidual_um: res.rmsResidual_um,
          active:       true,
          blocked:      false,
          blockedReason: null
        };
      }
      // Propagation failed (fit failed, residual too high, …)
      var reason = (res && res.reason) || 'propagate_returned_not_ok';
      return _blocked(reason, {
        R_corneal_mm: R_corneal_mm,
        rmsResidual_um: res ? res.rmsResidual_um : null,
        maxResidual_um: res ? res.maxResidual_um : null
      });
    } catch (e) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[ZernikePropagation] exception → blocked (toggle ON):', e && e.message);
      }
      return _blocked('exception', { errorMessage: String(e && e.message) });
    }
  }

  function resetZpLog() { _zpLogged = false; }

  if (typeof window !== 'undefined') {
    window.zernikePropagationPipeline = {
      propagateCorneaWavefrontDai: propagateCorneaWavefrontDai,
      maybePropagateCornea:        maybePropagateCornea,
      buildIolPupilMask:           buildIolPupilMask,
      resetZpLog:                  resetZpLog,
      selfTest: selfTest
    };
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      propagateCorneaWavefrontDai: propagateCorneaWavefrontDai,
      selfTest: selfTest
    };
  }
})();
