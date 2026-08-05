'use strict';
// ============================================================================
//  physicalAmplitude.js — P1-9 (R290): the amplitude of the pupil function,
//  as physics, not as a fitting coefficient.
//
//  v1 hands the FFT a wavefront with a uniform amplitude of 1 inside the mask.
//  That is a declared simplification, and it is wrong in four separate ways:
//
//    A_total = A_jacobian × A_SCE × A_transmission × A_clipping
//
//    A_jacobian     the ray bundle compresses on its way to the IOL plane, so
//                   the same flux arrives on a smaller area: the irradiance
//                   rises. I ∝ 1/|J|, A = 1/√|J|.
//    A_SCE          Stiles–Crawford: light entering near the pupil edge is
//                   less effective. η(r) = 10^(−ρ r²), A = √η.
//    A_transmission absorption and Fresnel losses in cornea, aqueous and IOL.
//    A_clipping     the physical edge of the optic: hard zero outside.
//
//  Design rules, all enforced by the gates:
//    * EVERY factor can be switched off independently, so its contribution can
//      be measured by ablation rather than asserted;
//    * NOTHING is invented: transmission has no measured data in this build, so
//      it defaults to 1 and is reported as `not_modelled` — not as a value;
//    * flux is conserved: the module states, and the gate verifies, that the
//      Jacobian factor redistributes energy without creating or destroying it;
//    * the legacy clinical path never calls this module.
//
//  Pure computation, no DOM, no kernel dependency.
// ============================================================================
(function () {

  var CONTRACT = 'R290_physical_amplitude_v1';
  var LN10 = Math.LN10;

  function _f(v) { return Number.isFinite(+v) ? +v : NaN; }

  // ---- (1) Jacobian of the ray mapping, on the SOURCE grid ----------------
  // |J| = |∂(Xt,Yt)/∂(x,y)| by central differences on the landing map. |J| < 1
  // means the bundle compressed, so the irradiance there is HIGHER.
  // Returns NaN wherever the stencil is incomplete: an edge value is never
  // extrapolated, it is simply absent.
  function jacobianFromLandings(Xt, Yt, valid, n, pitch_mm) {
    var N = n * n, J = new Float64Array(N);
    var h = _f(pitch_mm);
    if (!Number.isFinite(h) || h === 0) return { ok: false, reason: 'invalid_pitch' };
    var nOk = 0;
    for (var j = 0; j < n; j++) {
      for (var i = 0; i < n; i++) {
        var k = j * n + i;
        if (i === 0 || i === n - 1 || j === 0 || j === n - 1) { J[k] = NaN; continue; }
        var kL = k - 1, kR = k + 1, kD = k - n, kU = k + n;
        if (valid && (!valid[k] || !valid[kL] || !valid[kR] || !valid[kD] || !valid[kU])) { J[k] = NaN; continue; }
        var dXdx = (Xt[kR] - Xt[kL]) / (2 * h);
        var dYdx = (Yt[kR] - Yt[kL]) / (2 * h);
        var dXdy = (Xt[kU] - Xt[kD]) / (2 * h);
        var dYdy = (Yt[kU] - Yt[kD]) / (2 * h);
        var det = dXdx * dYdy - dXdy * dYdx;
        if (!Number.isFinite(det)) { J[k] = NaN; continue; }
        J[k] = det; nOk++;
      }
    }
    if (!nOk) return { ok: false, reason: 'no_complete_stencil' };
    return { ok: true, J: J, nValid: nOk, definition: 'det(d(Xt,Yt)/d(x,y)) by central differences' };
  }

  // A = 1/sqrt(|J|). A fold (det ≤ 0) is NOT silently rectified: it is reported.
  function amplitudeFromJacobian(J, opts) {
    opts = opts || {};
    var N = J.length, A = new Float64Array(N);
    var nFold = 0, nOk = 0;
    for (var i = 0; i < N; i++) {
      var d = J[i];
      if (!Number.isFinite(d)) { A[i] = NaN; continue; }
      if (d <= 0) { nFold++; A[i] = NaN; continue; }
      A[i] = 1 / Math.sqrt(d); nOk++;
    }
    return { ok: nOk > 0, A: A, nFolded: nFold, nValid: nOk,
             law: 'A = 1/sqrt(|J|)  (I proportional to 1/|J|, flux conserving)' };
  }

  // ---- (2) Stiles–Crawford, on the ENTRANCE pupil coordinates -------------
  // η(r) = 10^(−ρ r²) with r in mm; amplitude is the square root of the
  // luminous efficiency. Applied on the corneal-plane coordinates, because
  // that is where the ray enters the pupil.
  function sceAmplitude(X, Y, rho_per_mm2, opts) {
    opts = opts || {};
    var rho = _f(rho_per_mm2);
    var N = X.length, A = new Float64Array(N);
    if (!Number.isFinite(rho) || rho <= 0) {
      A.fill(1);
      return { ok: true, A: A, applied: false, rho: null,
               reason: 'sce_disabled_or_unset', law: 'A = 1 (SCE off)' };
    }
    var cx = _f(opts.centerX_mm) || 0, cy = _f(opts.centerY_mm) || 0;
    var k = 0.5 * rho * LN10;                 // sqrt(10^(-rho r²)) = exp(-0.5 rho ln10 r²)
    for (var i = 0; i < N; i++) {
      var dx = X[i] - cx, dy = Y[i] - cy;
      A[i] = Math.exp(-k * (dx * dx + dy * dy));
    }
    return { ok: true, A: A, applied: true, rho: rho, center_mm: { x: cx, y: cy },
             law: 'eta(r) = 10^(-rho*r^2), A = sqrt(eta)' };
  }

  // ---- (3) transmission ---------------------------------------------------
  // There is no measured spectral transmission in this build. Returning 1 with
  // `modelled: false` is the honest answer; inventing a plausible 0.9 would be
  // an empirical factor by another name.
  function transmissionAmplitude(N, opts) {
    opts = opts || {};
    var A = new Float64Array(N);
    var t = _f(opts.transmittance);
    if (Number.isFinite(t) && t > 0 && t <= 1) {
      A.fill(Math.sqrt(t));
      return { ok: true, A: A, modelled: true, transmittance: t,
               source: String(opts.transmittanceSource || 'caller_declared'),
               law: 'A = sqrt(T), uniform' };
    }
    A.fill(1);
    return { ok: true, A: A, modelled: false, transmittance: null,
             reason: 'no_measured_transmission_in_this_build', law: 'A = 1' };
  }

  // ---- (4) clipping -------------------------------------------------------
  // The physical edge of the optic. A hard zero, and the count is reported.
  function clippingAmplitude(X, Y, opticDiameter_mm, opts) {
    opts = opts || {};
    var N = X.length, A = new Float64Array(N);
    var D = _f(opticDiameter_mm);
    if (!Number.isFinite(D) || D <= 0) {
      A.fill(1);
      return { ok: true, A: A, applied: false, opticDiameter_mm: null,
               reason: 'no_optic_diameter_supplied' };
    }
    var cx = _f(opts.centerX_mm) || 0, cy = _f(opts.centerY_mm) || 0;
    var r2max = (D / 2) * (D / 2), nOut = 0;
    for (var i = 0; i < N; i++) {
      var dx = X[i] - cx, dy = Y[i] - cy;
      if (dx * dx + dy * dy > r2max) { A[i] = 0; nOut++; } else A[i] = 1;
    }
    return { ok: true, A: A, applied: true, opticDiameter_mm: D,
             nClipped: nOut, center_mm: { x: cx, y: cy }, law: 'hard edge, A = 0 outside' };
  }

  // ---- composition + flux bookkeeping -------------------------------------
  // factors: { jacobian, sce, transmission, clipping } — each an {A} object or
  // null. `enable` switches any of them off for ablation. A factor that is
  // disabled is recorded as disabled, never silently dropped.
  function composeAmplitude(factors, opts) {
    opts = opts || {};
    var enable = Object.assign({ jacobian: true, sce: true, transmission: true, clipping: true },
      opts.enable || {});
    var order = ['jacobian', 'sce', 'transmission', 'clipping'];
    var N = null;
    for (var oi = 0; oi < order.length; oi++) {
      var fo = factors[order[oi]];
      if (fo && fo.A) { N = fo.A.length; break; }
    }
    if (!N) return { ok: false, reason: 'no_factor_supplied' };

    var A = new Float64Array(N);
    A.fill(1);
    var applied = {}, nNaN = 0;
    for (var f = 0; f < order.length; f++) {
      var key = order[f], fac = factors[key];
      if (!fac || !fac.A) { applied[key] = { present: false }; continue; }
      if (fac.A.length !== N) return { ok: false, reason: 'factor_length_mismatch:' + key };
      if (!enable[key]) { applied[key] = { present: true, enabled: false }; continue; }
      for (var i = 0; i < N; i++) A[i] *= fac.A[i];
      applied[key] = { present: true, enabled: true,
        law: fac.law || null, applied: fac.applied, modelled: fac.modelled,
        nFolded: fac.nFolded, nClipped: fac.nClipped };
    }
    for (var q = 0; q < N; q++) if (!Number.isFinite(A[q])) nNaN++;

    return { ok: true, contract: CONTRACT, A: A, enable: enable, factors: applied,
             nNonFinite: nNaN,
             note: 'A factor that is present but disabled is recorded as such; a factor '
                 + 'that is absent is recorded as absent. Neither is silently treated as 1.' };
  }

  // Flux carried by an amplitude map over a regular grid of pitch h.
  // Phi = sum(A² · h²) over the support. Used to VERIFY that the Jacobian
  // factor redistributes energy without creating it.
  function flux(A, mask, pitch_mm) {
    var h = _f(pitch_mm);
    if (!Number.isFinite(h)) return NaN;
    var s = 0;
    for (var i = 0; i < A.length; i++) {
      if (mask && !mask[i]) continue;
      if (!Number.isFinite(A[i])) continue;
      s += A[i] * A[i];
    }
    return s * h * h;
  }

  // Ray density measured on the target grid from the transport splat weights.
  // I ∝ weight / weightForUnitDensity, so A = sqrt(weight / w0) with w0 the
  // weight a cell would receive if the mapping were the identity (= 1).
  function amplitudeFromSplatWeights(weights, mask, opts) {
    opts = opts || {};
    var N = weights.length, A = new Float64Array(N);
    var w0 = Number.isFinite(_f(opts.unitDensityWeight)) ? _f(opts.unitDensityWeight) : 1;
    var nOk = 0;
    for (var i = 0; i < N; i++) {
      if (mask && !mask[i]) { A[i] = NaN; continue; }
      var w = weights[i];
      if (!Number.isFinite(w) || w <= 0) { A[i] = NaN; continue; }
      A[i] = Math.sqrt(w / w0); nOk++;
    }
    return { ok: nOk > 0, A: A, nValid: nOk, unitDensityWeight: w0,
             law: 'A = sqrt(deposited_weight / unit_density_weight)',
             note: 'Empirical counterpart of 1/sqrt(|J|), measured on the real splat.' };
  }

  var API = {
    CONTRACT: CONTRACT,
    jacobianFromLandings: jacobianFromLandings,
    amplitudeFromJacobian: amplitudeFromJacobian,
    sceAmplitude: sceAmplitude,
    transmissionAmplitude: transmissionAmplitude,
    clippingAmplitude: clippingAmplitude,
    composeAmplitude: composeAmplitude,
    amplitudeFromSplatWeights: amplitudeFromSplatWeights,
    flux: flux
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (typeof window !== 'undefined') window.AIOLsciPhysicalAmplitude = API;
  if (typeof globalThis !== 'undefined') globalThis.AIOLsciPhysicalAmplitude = API;
})();
