// src/analysis/toricOptimizer.js
//
// AIOLSci Phase 3 — OPD-first Toric IOL Optimizer.
//
// Goal of this implementation:
//   • use the measured corneal wavefront OPD as the input, after removing
//     piston/tip/tilt/defocus;
//   • propagate that corneal OPD to the predicted IOL plane using only ELP_mm;
//   • add the selected base implant wavefront in that same IOL plane;
//   • search the positive-cylinder toric IOL phase screen that maximises the
//     chosen optical metric under Monte Carlo rotation/decentration/tilt/ELP
//     perturbations.
//
// Axial length is deliberately NOT required by the default solver.  The
// astigmatic vector is fitted directly from the measured OPD.  When the OPD is
// a corneal-plane map and ELP_mm > 0, a physically labelled IOL-plane cylinder
// also needs the paraxial lateral beam scale between cornea and implant.  That
// scale is computed from K_mean/K_flat/K_steep metadata or, when available,
// from the raw corneal OPD defocus coefficient.  If K_mean cannot be inferred,
// the optimizer explicitly warns and reports an effective pupil-plane cylinder.
// A legacy Gatinel-Malet rescaling path remains available only behind the
// explicit `enableKPlaneConversionCalibration` opt-in flag for comparisons.
//
// Axis convention returned to the UI:
//   axis_deg = positive-cylinder IOL axis / IOL mark axis, TABO 0..180°.
// The high-power meridian of the positive-cylinder component is therefore
//   (axis_deg + 90) mod 180.

(function () {
  'use strict';

  var DEFAULT_MC_SAMPLES = 20;
  var DEFAULT_K_STD      = 1.0;
  var DEFAULT_SIGMAS = {
    rotation_deg:  5.0,
    decentre_mm:   0.25,     // Rayleigh component σ, mm
    tilt_deg:      1.5,      // Rayleigh component σ, degrees
    ELP_mm:        0.25,     // Gaussian σ, mm
    K_D:           0.0       // Optional Gaussian σ for K_flat/K_steep in the plane ratio
  };
  var DEFAULT_COARSE = {
    cyl_min: 0.0,
    cyl_max: NaN,            // auto from OPD seed when NaN
    cyl_step: 0.50,
    axis_full_search: true,
    axis_half_window_deg: 90,
    axis_step_deg: 5
  };
  var DEFAULT_FINE = {
    cyl_half_window: 0.50,
    cyl_step: 0.05,
    axis_half_window: 7,
    axis_step: 1
  };
  var DEFAULT_ASTIG_FIT_MAX_ORDER = 4;
  var DEFAULT_FINE_SEEDS = 3;
  // The recommended cylinder should, by default, be the nominal optical optimum.
  // Monte-Carlo perturbations are still evaluated and reported as robustness
  // diagnostics, but they must not silently undersize the IOL cylinder through a
  // mean-std risk penalty unless the caller explicitly asks for robust ranking.
  var DEFAULT_RECOMMENDATION_MODE = 'nominal';
  // A guarded seeded search keeps a sparse whole-domain safety net, then
  // refines around the best basin at the same 0.05 D / 1° resolution as the
  // historical exhaustive grid.  `legacy_grid` remains available for direct
  // comparisons and automatic fallback.
  var DEFAULT_SEARCH_STRATEGY = 'seeded_guarded';
  var DEFAULT_SEEDED_FINE = {
    cyl_half_window: 0.35,
    cyl_step: 0.05,
    axis_half_window: 5,
    axis_step: 1
  };

  var DEG2RAD = Math.PI / 180;
  var RAD2DEG = 180 / Math.PI;
  var SQRT3 = Math.sqrt(3);
  var SQRT6 = Math.sqrt(6);

  function _parseFiniteNumber(v, fallback) {
    if (typeof v === 'number') return Number.isFinite(v) ? v : fallback;
    var s = String(v == null ? '' : v).trim().replace(/\s+/g, '');
    if (s.indexOf(',') >= 0 && s.indexOf('.') < 0) s = s.replace(',', '.');
    var n = parseFloat(s);
    return Number.isFinite(n) ? n : fallback;
  }
  function _isFiniteNumber(v) { return Number.isFinite(_parseFiniteNumber(v, NaN)); }

  // ── Composite metric ─────────────────────────────────────────────
  function composeMetric(metrics, weights) {
    weights = weights || { Strehl: 0.5, MTFa: 0.3, EE: 0.2 };
    var s = Number.isFinite(metrics.Strehl)  ? metrics.Strehl  : 0;
    var m = Number.isFinite(metrics.MTFa)    ? metrics.MTFa    : 0;
    var e = Number.isFinite(metrics.EE_20um) ? metrics.EE_20um : 0;
    var raw = weights.Strehl * s + weights.MTFa * m + weights.EE * e;
    return 100 * Math.max(0, Math.min(1, raw));
  }

  // ── Random samplers ──────────────────────────────────────────────
  function _rand01(rng) { return (typeof rng === 'function') ? rng() : Math.random(); }
  function _sampleGaussian(mu, sigma, rng) {
    sigma = Math.max(0, +sigma || 0);
    if (sigma === 0) return mu;
    var u1 = _rand01(rng); if (u1 < 1e-12) u1 = 1e-12;
    var u2 = _rand01(rng);
    var z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    return mu + sigma * z;
  }
  function _sampleRayleigh(sigma, rng) {
    sigma = Math.max(0, +sigma || 0);
    if (sigma === 0) return { dx: 0, dy: 0, r: 0, theta: 0 };
    var u = _rand01(rng); if (u < 1e-12) u = 1e-12;
    var r = sigma * Math.sqrt(-2 * Math.log(u));
    var theta = 2 * Math.PI * _rand01(rng);
    return { dx: r * Math.cos(theta), dy: r * Math.sin(theta), r: r, theta: theta };
  }
  function _makeSeededRng(seed) {
    var x = Number.isFinite(+seed) ? (+seed >>> 0) : 0xA10C2026;
    if (x === 0) x = 0x6D2B79F5;
    return function () {
      x = (1664525 * x + 1013904223) >>> 0;
      return x / 4294967296;
    };
  }
  function _rngForRun(opts) {
    if (opts && typeof opts.rng === 'function') return opts.rng;
    if (opts && Number.isFinite(+opts.rngSeed)) return _makeSeededRng(+opts.rngSeed);
    return Math.random;
  }
  function _normaliseMcSamples(n) {
    n = Number.isFinite(+n) ? Math.floor(+n) : DEFAULT_MC_SAMPLES;
    return Math.max(1, n);
  }

  function _normaliseRecommendationMode(v) {
    var s = (v == null ? DEFAULT_RECOMMENDATION_MODE : String(v)).toLowerCase().trim();
    if (s === 'robust' || s === 'mc_robust' || s === 'mean_minus_std') return 'robust';
    if (s === 'mean' || s === 'expected' || s === 'mc_mean') return 'mean';
    if (s === 'nominal' || s === 'deterministic' || s === 'unperturbed') return 'nominal';
    return DEFAULT_RECOMMENDATION_MODE;
  }
  function _normaliseSearchStrategy(v) {
    var s = (v == null ? DEFAULT_SEARCH_STRATEGY : String(v)).toLowerCase().trim();
    if (s === 'legacy' || s === 'legacy_grid' || s === 'exhaustive') return 'legacy_grid';
    return 'seeded_guarded';
  }
  function _generateMcPerturbations(opts) {
    if (opts && Array.isArray(opts.mcPerturbations) && opts.mcPerturbations.length) {
      return opts.mcPerturbations;
    }
    var mcN = _normaliseMcSamples(opts && opts.mcSamples);
    var sig = Object.assign({}, DEFAULT_SIGMAS, (opts && opts.sigmas) || {});
    var rng = _rngForRun(opts || {});
    var out = [];

    // Always include the nominal, unperturbed case unless explicitly disabled.
    // This prevents a small MC sample from evaluating only unlucky rotations and
    // missing the deterministic optical optimum.
    if (!opts || opts.includeNominalSample !== false) {
      out.push({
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
      });
    }

    while (out.length < mcN) {
      var dec = _sampleRayleigh(sig.decentre_mm, rng);
      var tilt = _sampleRayleigh(sig.tilt_deg, rng);
      out.push({
        rotation_deg: _sampleGaussian(0, sig.rotation_deg, rng),
        decentre_dx_mm: dec.dx,
        decentre_dy_mm: dec.dy,
        decentre_r_mm:  dec.r,
        decentre_theta_rad: dec.theta,
        tilt_theta_deg: tilt.r,
        tilt_phi_deg:   tilt.theta * RAD2DEG,
        dELP_mm:        _sampleGaussian(0, sig.ELP_mm, rng),
        dK_flat_D:      _sampleGaussian(0, sig.K_D, rng),
        dK_steep_D:     _sampleGaussian(0, sig.K_D, rng)
      });
    }
    return out;
  }

  function _isNominalPerturbation(p) {
    p = p || {};
    return Math.abs(+p.rotation_deg || 0) < 1e-12
        && Math.abs(+p.decentre_dx_mm || 0) < 1e-12
        && Math.abs(+p.decentre_dy_mm || 0) < 1e-12
        && Math.abs(+p.decentre_r_mm  || 0) < 1e-12
        && Math.abs(+p.tilt_theta_deg || 0) < 1e-12
        && Math.abs(+p.dELP_mm || 0) < 1e-12
        && Math.abs(+p.dK_flat_D || 0) < 1e-12
        && Math.abs(+p.dK_steep_D || 0) < 1e-12;
  }

  // ── Axis helpers ─────────────────────────────────────────────────
  function _normAxis180(axis_deg) {
    var a = _parseFiniteNumber(axis_deg, 0);
    a = a % 180;
    if (a < 0) a += 180;
    return a;
  }
  function _axisDistanceDeg(a, b) {
    var d = Math.abs(_normAxis180(a) - _normAxis180(b)) % 180;
    return d > 90 ? 180 - d : d;
  }

  function _axisSignedDeltaDeg(a, b) {
    var d = (_normAxis180(a) - _normAxis180(b)) % 180;
    if (d > 90) d -= 180;
    if (d < -90) d += 180;
    return d;
  }

  function normaliseK1K2Biometry(bioLike) {
    bioLike = bioLike || {};
    var K1 = _firstFinite([
      bioLike.K1_D, bioLike.K1, bioLike.k1,
      bioLike.K_flat_D, bioLike.K_flat, bioLike.kFlat_D,
      bioLike.simKKf, bioLike.simK_flat_D
    ]);
    var K2 = _firstFinite([
      bioLike.K2_D, bioLike.K2, bioLike.k2,
      bioLike.K_steep_D, bioLike.K_steep, bioLike.kSteep_D,
      bioLike.simKKs, bioLike.simK_steep_D
    ]);
    if (!Number.isFinite(K1) || !Number.isFinite(K2)) return { ok: false, reason: 'missing_K1_or_K2' };

    var A1 = _firstFinite([
      bioLike.K1_axis_deg, bioLike.K1_axis,
      bioLike.K_flat_axis_deg, bioLike.flatAxis_deg, bioLike.axisFlat,
      bioLike.simKAxf, bioLike.SimKAxf
    ]);
    var A2 = _firstFinite([
      bioLike.K2_axis_deg, bioLike.K2_axis,
      bioLike.K_steep_axis_deg, bioLike.steepAxis_deg, bioLike.axisSteep,
      bioLike.simKAxs, bioLike.SimKAxs, bioLike.simK_steep_axis
    ]);
    // Generic axis_deg fields in AIOLSci are clinical steep-axis fields.  Keep
    // them separate from explicit K2-axis aliases so a swapped K1>K2 pair does
    // not accidentally reinterpret the generic steep axis as the flat axis.
    var AG = _firstFinite([bioLike.axis_deg, bioLike.axis, bioLike.steepAxis_deg, bioLike.axisSteep, bioLike.simKAxs, bioLike.simK_steep_axis]);

    var swapped = K1 > K2;
    var flat = swapped ? K2 : K1;
    var steep = swapped ? K1 : K2;
    var flatAxis, steepAxis;
    if (!swapped) {
      steepAxis = Number.isFinite(A2) ? A2 : AG;
      flatAxis = Number.isFinite(A1) ? A1 : NaN;
    } else {
      // The larger power lives in the upstream K1 slot; if its own axis is not
      // present, fall back to generic steep-axis metadata rather than K2_axis.
      steepAxis = Number.isFinite(A1) ? A1 : AG;
      flatAxis = Number.isFinite(A2) ? A2 : NaN;
    }
    if (!Number.isFinite(steepAxis) && Number.isFinite(flatAxis)) steepAxis = _normAxis180(flatAxis + 90);
    if (!Number.isFinite(flatAxis) && Number.isFinite(steepAxis)) flatAxis = _normAxis180(steepAxis + 90);
    return {
      ok: true,
      K1_D: flat,
      K2_D: steep,
      K_flat_D: flat,
      K_steep_D: steep,
      K_mean_D: 0.5 * (flat + steep),
      corneal_cyl_D: steep - flat,
      K1_axis_deg: Number.isFinite(flatAxis) ? _normAxis180(flatAxis) : NaN,
      K2_axis_deg: Number.isFinite(steepAxis) ? _normAxis180(steepAxis) : NaN,
      axis_deg: Number.isFinite(steepAxis) ? _normAxis180(steepAxis) : NaN,
      swapped: swapped,
      axis_assumed_after_K_swap: swapped && !Number.isFinite(A1) && Number.isFinite(AG),
      convention: 'K1_flat_lower_power__K2_steep_higher_power'
    };
  }


  // Single source of truth for AIOLSci's corneal-OPD → positive-cylinder-IOL
  // convention.  OSA astigmatism coefficients are ordered as:
  //   c3 = Z_2^-2 = sqrt(6) rho^2 sin(2 theta)
  //   c5 = Z_2^+2 = sqrt(6) rho^2 cos(2 theta)
  // A positive-cylinder IOL phase screen at axis alpha is synthesized as
  //   +c [sin(2 alpha), cos(2 alpha)].
  // Therefore the IOL mark / positive-cylinder axis required to CANCEL a
  // measured corneal OPD vector [c3,c5] is the opposite vector.
  function _resolveAstigmatismConvention(c3, c5, R_mm) {
    c3 = _parseFiniteNumber(c3, 0);
    c5 = _parseFiniteNumber(c5, 0);
    var R = _parseFiniteNumber(R_mm, 1);
    if (!(R > 0)) R = 1;
    var mag = Math.sqrt(c3*c3 + c5*c5);
    var cyl = (4 * SQRT6 * mag) / (R * R);
    var axisWavefrontMax = _normAxis180(Math.atan2(c3, c5) * 90 / Math.PI);
    var axisPositive = _normAxis180(Math.atan2(-c3, -c5) * 90 / Math.PI);
    return {
      c3_um: c3,
      c5_um: c5,
      c_astig_um: mag,
      cyl_D: cyl,
      axis_wavefront_max_deg: axisWavefrontMax,
      axis_positive_cylinder_deg: axisPositive,
      axis_iol_mark_deg: axisPositive,
      axis_high_power_meridian_deg: _normAxis180(axisPositive + 90),
      axis_corneal_steep_deg: axisPositive,
      axis_corneal_flat_deg: axisWavefrontMax,
      axis_signed_vector_convention: 'corneal_OPD_vector_opposite_positive_cylinder_IOL_vector'
    };
  }

  function _cornealOPDCoeffsForPositiveCylinder(cyl_D, axis_deg, R_mm) {
    var cyl = Math.abs(_parseFiniteNumber(cyl_D, 0));
    var R = _parseFiniteNumber(R_mm, NaN);
    if (!(R > 0)) R = 1;
    var c = cyl * R * R / (4 * SQRT6);
    var a = _normAxis180(axis_deg) * DEG2RAD;
    return {
      c3_um: -c * Math.sin(2*a),
      c5_um: -c * Math.cos(2*a),
      c_astig_um: Math.abs(c),
      cyl_D: cyl,
      axis_positive_cylinder_deg: _normAxis180(axis_deg)
    };
  }
  function _uniqueSortedAxes(vals) {
    var seen = {}, out = [];
    for (var i = 0; i < vals.length; i++) {
      if (!Number.isFinite(vals[i])) continue;
      var v = +_normAxis180(vals[i]).toFixed(6);
      var k = String(v);
      if (!seen[k]) { seen[k] = true; out.push(v); }
    }
    out.sort(function (a, b) { return a - b; });
    return out;
  }
  function _circularAxisBand(axisVals, fallbackAxis) {
    var vals = _uniqueSortedAxes(axisVals || []);
    if (vals.length === 0) {
      var f = _normAxis180(fallbackAxis || 0);
      return { axis_min: f, axis_max: f, axis_center: f, axis_half: 0, axis_wrap: false };
    }
    if (vals.length === 1) {
      return { axis_min: vals[0], axis_max: vals[0], axis_center: vals[0], axis_half: 0, axis_wrap: false };
    }
    var maxGap = -1, gapIdx = 0;
    for (var i = 0; i < vals.length; i++) {
      var a0 = vals[i];
      var a1 = (i === vals.length - 1) ? vals[0] + 180 : vals[i + 1];
      var gap = a1 - a0;
      if (gap > maxGap) { maxGap = gap; gapIdx = i; }
    }
    var start = vals[(gapIdx + 1) % vals.length];
    var end = vals[gapIdx];
    var span = Math.max(0, 180 - maxGap);
    return {
      axis_min: start,
      axis_max: end,
      axis_center: _normAxis180(start + span / 2),
      axis_half: span / 2,
      axis_wrap: start > end,
      method: 'minimal_circular_interval_mod_180'
    };
  }

  // ── Small linear algebra ─────────────────────────────────────────
  function _solve4x4(A, b) {
    var M = [];
    for (var r = 0; r < 4; r++) {
      M[r] = [A[4*r], A[4*r+1], A[4*r+2], A[4*r+3], b[r]];
    }
    for (var col = 0; col < 4; col++) {
      var maxRow = col, maxVal = Math.abs(M[col][col]);
      for (var rr = col + 1; rr < 4; rr++) {
        var v = Math.abs(M[rr][col]);
        if (v > maxVal) { maxVal = v; maxRow = rr; }
      }
      if (maxVal < 1e-14) return [0, 0, 0, 0];
      if (maxRow !== col) { var tmp = M[col]; M[col] = M[maxRow]; M[maxRow] = tmp; }
      for (var r2 = col + 1; r2 < 4; r2++) {
        var f = M[r2][col] / M[col][col];
        for (var c = col; c <= 4; c++) M[r2][c] -= f * M[col][c];
      }
    }
    var x = [0, 0, 0, 0];
    for (var r3 = 3; r3 >= 0; r3--) {
      var s = M[r3][4];
      for (var c2 = r3 + 1; c2 < 4; c2++) s -= M[r3][c2] * x[c2];
      x[r3] = Math.abs(M[r3][r3]) < 1e-14 ? 0 : s / M[r3][r3];
    }
    return x;
  }

  function _solveLinearSystem(A, b, n) {
    var M = [];
    for (var r = 0; r < n; r++) {
      M[r] = new Array(n + 1);
      for (var c = 0; c < n; c++) M[r][c] = A[n*r + c];
      M[r][n] = b[r];
    }
    for (var col = 0; col < n; col++) {
      var maxRow = col, maxVal = Math.abs(M[col][col]);
      for (var rr = col + 1; rr < n; rr++) {
        var v = Math.abs(M[rr][col]);
        if (v > maxVal) { maxVal = v; maxRow = rr; }
      }
      if (maxVal < 1e-14) return null;
      if (maxRow !== col) { var tmp = M[col]; M[col] = M[maxRow]; M[maxRow] = tmp; }
      for (var r2 = col + 1; r2 < n; r2++) {
        var f = M[r2][col] / M[col][col];
        for (var c2 = col; c2 <= n; c2++) M[r2][c2] -= f * M[col][c2];
      }
    }
    var x = new Float64Array(n);
    for (var r3 = n - 1; r3 >= 0; r3--) {
      var s = M[r3][n];
      for (var c3 = r3 + 1; c3 < n; c3++) s -= M[r3][c3] * x[c3];
      if (Math.abs(M[r3][r3]) < 1e-14) return null;
      x[r3] = s / M[r3][r3];
    }
    return x;
  }

  function _factorialInt(n) {
    var v = 1;
    for (var i = 2; i <= n; i++) v *= i;
    return v;
  }

  function _zernikeRadial(n, mAbs, rho) {
    if (mAbs > n || ((n - mAbs) & 1)) return 0;
    rho = Math.max(0, Math.min(1, rho));
    var sum = 0;
    var kMax = (n - mAbs) / 2;
    for (var k = 0; k <= kMax; k++) {
      var sign = (k & 1) ? -1 : 1;
      var num = _factorialInt(n - k);
      var den = _factorialInt(k)
              * _factorialInt((n + mAbs) / 2 - k)
              * _factorialInt((n - mAbs) / 2 - k);
      sum += sign * (num / den) * Math.pow(rho, n - 2*k);
    }
    return sum;
  }

  function _zernikeOSA(n, m, rho, theta) {
    var mAbs = Math.abs(m);
    var radial = _zernikeRadial(n, mAbs, rho);
    var norm = (m === 0) ? Math.sqrt(n + 1) : Math.sqrt(2 * (n + 1));
    if (m > 0) return norm * radial * Math.cos(m * theta);
    if (m < 0) return norm * radial * Math.sin(mAbs * theta);
    return norm * radial;
  }

  function _astigFitModeList(maxOrder) {
    maxOrder = Number.isFinite(+maxOrder) ? Math.max(2, Math.min(8, Math.floor(+maxOrder))) : DEFAULT_ASTIG_FIT_MAX_ORDER;
    var modes = [];
    var idxAstigSin = -1, idxAstigCos = -1;
    for (var n = 0; n <= maxOrder; n++) {
      for (var m = -n; m <= n; m += 2) {
        var idx = modes.length;
        modes.push({ n: n, m: m });
        if (n === 2 && m === -2) idxAstigSin = idx;
        if (n === 2 && m ===  2) idxAstigCos = idx;
      }
    }
    return { modes: modes, idxAstigSin: idxAstigSin, idxAstigCos: idxAstigCos, maxOrder: maxOrder };
  }

  function _fitAstigmatismFullGram(opd, grid, opts) {
    opts = opts || {};
    var R = _gridRadius(grid);
    var spec = _astigFitModeList(opts.astigFitMaxOrder || opts.zernikeMaxOrder);
    var modes = spec.modes;
    var mCount = modes.length;
    var A = new Float64Array(mCount * mCount);
    var b = new Float64Array(mCount);
    var nPts = 0;

    for (var i = 0; i < opd.length; i++) {
      if (grid.mask && !grid.mask[i]) continue;
      var w = opd[i]; if (!Number.isFinite(w)) continue;
      var x = grid.X[i] / R;
      var y = grid.Y[i] / R;
      var rho = Math.hypot(x, y);
      if (rho > 1.0000001) continue;
      var theta = Math.atan2(y, x);
      var vals = new Float64Array(mCount);
      for (var a = 0; a < mCount; a++) vals[a] = _zernikeOSA(modes[a].n, modes[a].m, rho, theta);
      for (var r = 0; r < mCount; r++) {
        b[r] += vals[r] * w;
        for (var c = 0; c < mCount; c++) A[mCount*r + c] += vals[r] * vals[c];
      }
      nPts++;
    }
    if (nPts < Math.max(8, mCount)) return { ok: false, reason: 'insufficient_points', n: nPts };
    var coeffs = _solveLinearSystem(A, b, mCount);
    if (!coeffs) return { ok: false, reason: 'singular_normal_matrix', n: nPts };
    var c3 = coeffs[spec.idxAstigSin];
    var c5 = coeffs[spec.idxAstigCos];
    // Locate the defocus mode (Z_2^0) in the coefficient vector. Used by the
    // toric optimizer to derive K_mean from the corneal OPD (no need for
    // topographer simK).
    var idxDefocus = -1;
    for (var iD = 0; iD < modes.length; iD++) {
      if (modes[iD].n === 2 && modes[iD].m === 0) { idxDefocus = iD; break; }
    }
    var c_defocus_OSA = idxDefocus >= 0 ? coeffs[idxDefocus] : NaN;
    return {
      ok: true,
      c3_um: c3,
      c5_um: c5,
      c_defocus_OSA_um: c_defocus_OSA,    // Z_2^0 coefficient (µm)
      coeffs: coeffs,
      modeList: modes,
      n: nPts,
      astigFitMaxOrder: spec.maxOrder,
      method: 'full_Zernike_Gram_fit_order_' + spec.maxOrder
    };
  }

  function _astigmatismValidityDiagnostics(opd, grid, fit, c3, c5, R) {
    if (!fit || !fit.ok || !fit.coeffs || !fit.modeList) return null;
    var sumAst = 0, sumHoa = 0, sumFullResid = 0, n = 0;
    for (var i = 0; i < opd.length; i++) {
      if (grid.mask && !grid.mask[i]) continue;
      var w = opd[i]; if (!Number.isFinite(w)) continue;
      var x = grid.X[i] / R, y = grid.Y[i] / R;
      var rho = Math.hypot(x, y); if (rho > 1.0000001) continue;
      var theta = Math.atan2(y, x);
      var ast = 0, low = 0, full = 0;
      for (var k = 0; k < fit.modeList.length; k++) {
        var mode = fit.modeList[k];
        var z = _zernikeOSA(mode.n, mode.m, rho, theta);
        var ck = fit.coeffs[k];
        if (!Number.isFinite(ck)) continue;
        full += ck * z;
        if (mode.n <= 2) low += ck * z;
      }
      ast = c3 * _zernikeOSA(2, -2, rho, theta) + c5 * _zernikeOSA(2, 2, rho, theta);
      var hoa = w - low;
      var fr = w - full;
      sumAst += ast * ast;
      sumHoa += hoa * hoa;
      sumFullResid += fr * fr;
      n++;
    }
    if (!n) return null;
    var astRms = Math.sqrt(sumAst / n);
    var hoaRms = Math.sqrt(sumHoa / n);
    var fitRms = Math.sqrt(sumFullResid / n);
    var ratio = hoaRms / Math.max(1e-9, astRms);
    var cls = 'regular_astigmatism_dominant';
    if (ratio >= 1.0) cls = 'highly_irregular_HOA_dominant';
    else if (ratio >= 0.50) cls = 'irregular_caution_HOA_significant';
    else if (ratio >= 0.25) cls = 'borderline_regular_HOA_present';
    return {
      astig_rms_um: astRms,
      hoa_after_low_order_rms_um: hoaRms,
      full_fit_residual_rms_um: fitRms,
      hoa_to_astig_rms: ratio,
      regularity_class: cls,
      interpretation: ratio >= 0.50
        ? 'Z2 cylinder is a best regular-cylinder projection, not a reliable anatomical steep-axis descriptor.'
        : 'Z2 cylinder is likely interpretable as regular astigmatism over the analysed pupil.',
      n: n
    };
  }

  // R301 — THE CORNEAL-PLANE BEAM RADIUS, WHATEVER THE GRID CALLS IT.
  //
  // Two grid builders coexist and name the same quantity differently:
  //   * the Toric Optimizer's own builder sets  grid.R_mm = pupil_mm / 2
  //   * the application's buildPupilGrid() sets grid.pupilRadiusMm
  //
  // propagateCorneaOPDFull() read grid.R_mm directly, so on the application's
  // grid it received undefined, _computeRiolMmParaxial returned NaN, the IOL
  // mask could not be built, and the ENTIRE propagation was dropped — silently,
  // while the selector still read "Ray-slope full". The Toric Optimizer was
  // unaffected, which is why this never showed up in any gate.
  //
  // The order is explicit: a declared R_mm wins (so the Toric Optimizer path is
  // bit-identical), then the declared pupil radius (exact), then the measured
  // extent of the mask (discretised, last resort). Never silently NaN.
  function _resolveCornealBeamRadiusMm(grid) {
    if (!grid) return { R_mm: NaN, source: 'no_grid' };
    if (Number.isFinite(+grid.R_mm) && +grid.R_mm > 0)
      return { R_mm: +grid.R_mm, source: 'grid.R_mm' };
    if (Number.isFinite(+grid.pupilRadiusMm) && +grid.pupilRadiusMm > 0)
      return { R_mm: +grid.pupilRadiusMm, source: 'grid.pupilRadiusMm' };
    if (Number.isFinite(+grid.pupilDiamMm) && +grid.pupilDiamMm > 0)
      return { R_mm: 0.5 * (+grid.pupilDiamMm), source: 'grid.pupilDiamMm/2' };
    var measured = _gridRadius(grid);
    if (Number.isFinite(measured) && measured > 0)
      return { R_mm: measured, source: 'measured_mask_extent' };
    return { R_mm: NaN, source: 'unresolved' };
  }

  function _gridRadius(grid) {
    if (grid && Number.isFinite(+grid.R_mm) && +grid.R_mm > 0) return +grid.R_mm;
    var maxR2 = 0;
    for (var i = 0; i < grid.X.length; i++) {
      if (grid.mask && !grid.mask[i]) continue;
      var r2 = grid.X[i]*grid.X[i] + grid.Y[i]*grid.Y[i];
      if (r2 > maxR2) maxR2 = r2;
    }
    return Math.sqrt(maxR2);
  }

  function _stripPistonTiltDefocus(opd, grid) {
    var N = opd.length;
    var R = _gridRadius(grid);
    var A = new Float64Array(16);
    var b = new Float64Array(4);
    var n = 0;
    for (var i = 0; i < N; i++) {
      if (grid.mask && !grid.mask[i]) continue;
      var w = opd[i]; if (!Number.isFinite(w)) continue;
      var x = grid.X[i] / R, y = grid.Y[i] / R;
      var rho2 = x*x + y*y; if (rho2 > 1.0000001) continue;
      var z = [1, 2*x, 2*y, SQRT3 * (2*rho2 - 1)];
      for (var r = 0; r < 4; r++) {
        b[r] += z[r] * w;
        for (var c = 0; c < 4; c++) A[4*r+c] += z[r] * z[c];
      }
      n++;
    }
    var coeff = n >= 4 ? _solve4x4(A, b) : [0, 0, 0, 0];
    var residual = new Float64Array(N);
    var fit = new Float64Array(N);
    for (var j = 0; j < N; j++) {
      if (grid.mask && !grid.mask[j]) { residual[j] = NaN; fit[j] = NaN; continue; }
      var v = opd[j];
      if (!Number.isFinite(v)) { residual[j] = NaN; fit[j] = NaN; continue; }
      var xj = grid.X[j] / R, yj = grid.Y[j] / R;
      var rho2j = xj*xj + yj*yj;
      var fj = coeff[0] + coeff[1]*2*xj + coeff[2]*2*yj + coeff[3]*SQRT3*(2*rho2j - 1);
      fit[j] = fj;
      residual[j] = v - fj;
    }
    return { residual: residual, fit: fit, coeffs: coeff, n: n };
  }

  function _projectAstigmatism(opd, grid, alreadyStripped, fitOpts) {
    fitOpts = fitOpts || {};
    var W = alreadyStripped ? opd : opd;
    var N = W.length;
    var R = _gridRadius(grid);

    // The old code projected Z₂⁻² and Z₂⁺² with a diagonal Gram estimator.
    // That is exact only for a full circular pupil.  On real Pentacam/OPD maps
    // the valid mask is often cropped or decentered; then defocus/coma/SA can
    // leak into the two astigmatic coefficients and rotate the inferred axis by
    // several degrees.  Fit a full OSA Zernike basis up to order 4 by default
    // and read the Z₂±² coefficients from the coupled least-squares solution.
    var fit = _fitAstigmatismFullGram(W, grid, fitOpts);
    var c3, c5, n, fitMethod, fitOrder, fitReason, c_defocus_OSA = NaN;
    if (fit && fit.ok) {
      c3 = fit.c3_um;
      c5 = fit.c5_um;
      c_defocus_OSA = fit.c_defocus_OSA_um;
      n = fit.n;
      fitMethod = fit.method;
      fitOrder = fit.astigFitMaxOrder;
    } else {
      // Robust fallback for very sparse masks: strip PTD, then use a full 2×2
      // Gram solve on Z₂±².  The normal path above is preferred because it fits
      // PTD, astigmatism and HOAs simultaneously on the actual finite mask.
      W = alreadyStripped ? opd : _stripPistonTiltDefocus(opd, grid).residual;
      var sZ3 = 0, sZ5 = 0, g33 = 0, g35 = 0, g55 = 0;
      n = 0;
      for (var i = 0; i < N; i++) {
        if (grid.mask && !grid.mask[i]) continue;
        var w = W[i]; if (!Number.isFinite(w)) continue;
        var x = grid.X[i] / R, y = grid.Y[i] / R;
        var rho2 = x*x + y*y; if (rho2 > 1.0000001) continue;
        var theta = Math.atan2(y, x);
        var z3 = SQRT6 * rho2 * Math.sin(2 * theta);
        var z5 = SQRT6 * rho2 * Math.cos(2 * theta);
        sZ3 += w * z3; sZ5 += w * z5;
        g33 += z3 * z3; g35 += z3 * z5; g55 += z5 * z5;
        n++;
      }
      var det = g33 * g55 - g35 * g35;
      if (Math.abs(det) > 1e-12) {
        c3 = (sZ3 * g55 - sZ5 * g35) / det;
        c5 = (g33 * sZ5 - g35 * sZ3) / det;
      } else {
        c3 = g33 > 1e-12 ? sZ3 / g33 : 0;
        c5 = g55 > 1e-12 ? sZ5 / g55 : 0;
      }
      fitMethod = 'fallback_full_2x2_Gram_Z2_astig';
      fitOrder = 2;
      fitReason = fit && fit.reason;
    }
    var axisConv = _resolveAstigmatismConvention(c3, c5, R);
    var mag = axisConv.c_astig_um;
    var cyl = axisConv.cyl_D;
    var axisWavefrontMax = axisConv.axis_wavefront_max_deg;
    var axisPositive = axisConv.axis_positive_cylinder_deg;

    // ────────────────────────────────────────────────────────────────
    // K_mean from the corneal OPD defocus coefficient (Z_2^0, c_4 in OSA).
    //
    // Derivation (apex-frame elevation convention, n_cornea = 1.376,
    // n_kerato = 1.3375 for industry-standard keratometric power) :
    //
    //   sag(r) = r²/(2R)   for a spherical cornea of radius R [mm]
    //   OPD(r) - <OPD> = (1 - n_cornea) · R_pupil²/(4R) · (2ρ² − 1)   [µm]
    //                  = c_4 · √3 · (2ρ² − 1)
    //   ⇒  c_4 = (1 - n_cornea) · R_pupil² · 1000 / (4·√3·R)          [µm]
    //   ⇒  1/R [mm⁻¹] = 4·√3·c_4 / [(1-n_cornea) · 1000 · R_pupil²]
    //   ⇒  K [D] = (n_kerato - 1) / R[m] = 337.5 · c_4 · 4·√3 / [(1-n_c)·1000·R_p²]
    //            = -6.22 · c_4 [µm] / R_pupil [mm]²
    //
    // Sanity check : a 43 D cornea (R=7.85 mm) on R_pupil=2 mm gives
    //   c_4 = (1-1.376) · 4 · 1000 / (4·√3·7.85) = -27.65 µm
    //   K   = -6.22 · (-27.65) / 4 = 43.0 D                            ✓
    //
    // K1 / K2 split symmetrically by the measured cyl :
    //   K_flat  = K_mean − cyl/2
    //   K_steep = K_mean + cyl/2
    // ────────────────────────────────────────────────────────────────
    var K_mean_D = NaN, K_flat_D = NaN, K_steep_D = NaN;
    if (Number.isFinite(c_defocus_OSA) && R > 0) {
      K_mean_D = -6.220 * c_defocus_OSA / (R * R);
      // Plausibility filter : clinical cornea range is roughly 35 – 60 D.
      // Outside that range, the OPD likely was not in apex-frame elevation
      // convention (e.g. BFS-departure has near-zero c_4) and we should
      // fall back to a clinical default rather than report an absurd K.
      if (K_mean_D < 30 || K_mean_D > 65) {
        K_mean_D = NaN;   // signal to caller : fall back to topographer simK or default
      } else {
        K_flat_D  = K_mean_D - cyl / 2;
        K_steep_D = K_mean_D + cyl / 2;
      }
    }

    return {
      ok: n > 0,
      c3_um: c3,
      c5_um: c5,
      c_defocus_OSA_um: c_defocus_OSA,
      c_astig_um: mag,
      cyl_D: cyl,
      cylinder_iol_plane_D: cyl,
      K_mean_D: K_mean_D,
      K_flat_D: K_flat_D,
      K_steep_D: K_steep_D,
      K_source: Number.isFinite(K_mean_D) ? 'derived_from_corneal_OPD_defocus' : 'unavailable',
      validity: _astigmatismValidityDiagnostics(W, grid, fit, c3, c5, R),
      axis_wavefront_max_deg: axisWavefrontMax,
      axis_positive_cylinder_deg: axisPositive,
      axis_iol_mark_deg: axisPositive,
      axis_high_power_meridian_deg: _normAxis180(axisPositive + 90),
      axis_corneal_steep_deg: axisPositive,
      axis_corneal_flat_deg: axisWavefrontMax,
      pupil_radius_mm: R,
      astig_fit_method: fitMethod,
      astig_fit_max_order: fitOrder,
      astig_fit_fallback_reason: fitReason,
      n: n
    };
  }

  // Public helper: estimate the positive-cylinder IOL from an OPD map.
  function estimatePositiveCylinderFromOPD(opd, grid, opts) {
    opts = opts || {};
    return _projectAstigmatism(opd, grid, !!opts.alreadyStripped, opts);
  }

  function _normaliseAxisTransform(transform) {
    transform = transform || {};
    return {
      sign: Number.isFinite(+transform.sign) ? (+transform.sign < 0 ? -1 : 1) : 1,
      mirrorX: !!transform.mirrorX,
      mirrorY: !!transform.mirrorY,
      name: transform.name || null
    };
  }

  function _transformOPDForAxisConvention(opd, grid, transform) {
    var tr = _normaliseAxisTransform(transform);
    var N = opd.length;
    var out = new Float64Array(N);
    var needMirror = tr.mirrorX || tr.mirrorY;
    if (!needMirror) {
      for (var i0 = 0; i0 < N; i0++) out[i0] = Number.isFinite(opd[i0]) ? tr.sign * opd[i0] : NaN;
      return out;
    }
    var gi = _regularGridInfo(grid);
    if (!gi || !gi.side) return null;
    var n = gi.side;
    for (var iy = 0; iy < n; iy++) {
      var sy = tr.mirrorY ? (n - 1 - iy) : iy;
      for (var ix = 0; ix < n; ix++) {
        var sx = tr.mirrorX ? (n - 1 - ix) : ix;
        var dst = iy*n + ix;
        var src = sy*n + sx;
        var v = opd[src];
        out[dst] = Number.isFinite(v) ? tr.sign * v : NaN;
      }
    }
    return out;
  }

  function applyAstigmatismAxisTransform(opd, grid, transform) {
    return _transformOPDForAxisConvention(opd, grid, transform || { sign: 1, mirrorX: false, mirrorY: false });
  }

  // Diagnostic for the common reason why a topographer steep axis and the
  // OPD-derived cylinder axis disagree: the imported corneal wavefront/elevation
  // may be sign-inverted (flat/steep swap by 90°) or laterally mirrored
  // (axis α becomes 180−α).  The function tests only coordinate/sign
  // conventions; it does not force irregular corneas to look regular.
  function diagnoseAstigmatismAxisConventions(opd, grid, referenceSteepAxisDeg, opts) {
    opts = opts || {};
    var refOk = Number.isFinite(+referenceSteepAxisDeg);
    var ref = refOk ? _normAxis180(referenceSteepAxisDeg) : NaN;
    var candidates = [
      { name: 'identity',              label: 'as imported',        sign:  1, mirrorX: false, mirrorY: false },
      { name: 'sign_flip',             label: 'OPD sign × −1',      sign: -1, mirrorX: false, mirrorY: false },
      { name: 'mirror_x',              label: 'mirror X',           sign:  1, mirrorX: true,  mirrorY: false },
      { name: 'mirror_y',              label: 'mirror Y',           sign:  1, mirrorX: false, mirrorY: true  },
      { name: 'mirror_xy',             label: 'mirror X+Y',         sign:  1, mirrorX: true,  mirrorY: true  },
      { name: 'sign_flip_mirror_x',    label: 'OPD sign × −1 + mirror X', sign: -1, mirrorX: true,  mirrorY: false },
      { name: 'sign_flip_mirror_y',    label: 'OPD sign × −1 + mirror Y', sign: -1, mirrorX: false, mirrorY: true  },
      { name: 'sign_flip_mirror_xy',   label: 'OPD sign × −1 + mirror X+Y', sign: -1, mirrorX: true,  mirrorY: true  }
    ];
    var results = [];
    for (var i = 0; i < candidates.length; i++) {
      var W = _transformOPDForAxisConvention(opd, grid, candidates[i]);
      if (!W) continue;
      var est = _projectAstigmatism(W, grid, false, opts);
      if (!est || !est.ok) continue;
      var drift = refOk ? _axisDistanceDeg(est.axis_positive_cylinder_deg, ref) : NaN;
      var signed = refOk ? _axisSignedDeltaDeg(est.axis_positive_cylinder_deg, ref) : NaN;
      results.push({
        name: candidates[i].name,
        label: candidates[i].label,
        transform: { sign: candidates[i].sign, mirrorX: candidates[i].mirrorX, mirrorY: candidates[i].mirrorY, name: candidates[i].name },
        estimate: est,
        axis_positive_cylinder_deg: est.axis_positive_cylinder_deg,
        axis_wavefront_max_deg: est.axis_wavefront_max_deg,
        cyl_D: est.cyl_D,
        drift_to_reference_deg: drift,
        signed_delta_to_reference_deg: signed
      });
    }
    var identity = null, best = null;
    for (var j = 0; j < results.length; j++) {
      if (results[j].name === 'identity') identity = results[j];
      if (!best) best = results[j];
      else if (refOk && results[j].drift_to_reference_deg < best.drift_to_reference_deg - 1e-9) best = results[j];
    }
    if (!refOk) best = identity || best;
    var idDrift = identity && Number.isFinite(identity.drift_to_reference_deg) ? identity.drift_to_reference_deg : NaN;
    var bestDrift = best && Number.isFinite(best.drift_to_reference_deg) ? best.drift_to_reference_deg : NaN;
    var improvement = (Number.isFinite(idDrift) && Number.isFinite(bestDrift)) ? idDrift - bestDrift : NaN;
    var minCyl = Number.isFinite(+opts.axisDiagnosticMinCyl_D) ? +opts.axisDiagnosticMinCyl_D : 0.50;
    var maxAccept = Number.isFinite(+opts.axisDiagnosticAcceptDeg) ? +opts.axisDiagnosticAcceptDeg : 5.0;
    var minImprove = Number.isFinite(+opts.axisDiagnosticMinImprovementDeg) ? +opts.axisDiagnosticMinImprovementDeg : 7.5;
    var minIdentityDrift = Number.isFinite(+opts.axisDiagnosticMinIdentityDriftDeg) ? +opts.axisDiagnosticMinIdentityDriftDeg : 12.0;
    var autoApply = !!(refOk && identity && best && best.name !== 'identity'
      && Number.isFinite(idDrift) && idDrift >= minIdentityDrift
      && Number.isFinite(bestDrift) && bestDrift <= maxAccept
      && Number.isFinite(improvement) && improvement >= minImprove
      && Number.isFinite(best.cyl_D) && best.cyl_D >= minCyl);
    return {
      ok: results.length > 0,
      reference_axis_deg: ref,
      reference_axis_source: opts.referenceAxisSource || 'topographer_steep_axis',
      identity: identity,
      best: best,
      candidates: results,
      autoApplyRecommended: autoApply,
      recommendedTransform: autoApply && best ? best.transform : null,
      identityDrift_deg: idDrift,
      bestDrift_deg: bestDrift,
      improvement_deg: improvement,
      rule: 'auto only if identity drift ≥ ' + minIdentityDrift + '°, best drift ≤ ' + maxAccept + '°, improvement ≥ ' + minImprove + '°, cyl ≥ ' + minCyl + ' D',
      note: 'Sign flip gives a 90° flat/steep swap; mirror X/Y maps axis α to 180−α. This diagnostic is a convention check, not a substitute for clinical judgement on irregular astigmatism.'
    };
  }


  // ── Cornea-plane ↔ IOL-plane cylinder calibration ───────────────
  function _firstFinite(vals) {
    for (var i = 0; i < vals.length; i++) {
      var v = _parseFiniteNumber(vals[i], NaN);
      if (Number.isFinite(v)) return v;
    }
    return NaN;
  }
  function _hasOwnFinite(obj, key) {
    return obj && Object.prototype.hasOwnProperty.call(obj, key) && _isFiniteNumber(obj[key]);
  }
  function _positiveDomNumber(id) {
    try {
      if (typeof document === 'undefined' || !document.getElementById) return NaN;
      var el = document.getElementById(id);
      var v = el ? _parseFiniteNumber(el.value, NaN) : NaN;
      return Number.isFinite(v) && v > 0 ? v : NaN;
    } catch (_) { return NaN; }
  }
  function _nestedPositive(obj, path) {
    var cur = obj;
    for (var i = 0; i < path.length; i++) {
      if (!cur) return NaN;
      cur = cur[path[i]];
    }
    var v = _parseFiniteNumber(cur, NaN);
    return Number.isFinite(v) && v > 0 ? v : NaN;
  }
  function _getPhysicalELPInfo(opts) {
    opts = opts || {};
    var bio = opts.biometry || {};
    var acd = _firstFinite([opts.ACD_mm, opts.acd_mm, bio.ACD_mm, bio.acd_mm]);
    var candidates = [
      { v: _nestedPositive(opts, ['physicalIOLPlane', 'E_mm']),   source: 'physicalIOLPlane.E_mm' },
      { v: _nestedPositive(opts, ['physicalIOLPlane', 'ELP_mm']), source: 'physicalIOLPlane.ELP_mm' },
      { v: _nestedPositive(bio,  ['physicalIOLPlane', 'E_mm']),   source: 'biometry.physicalIOLPlane.E_mm' },
      { v: _nestedPositive(bio,  ['physicalIOLPlane', 'ELP_mm']), source: 'biometry.physicalIOLPlane.ELP_mm' },
      { v: opts.beamScalingELP_mm,     source: 'beamScalingELP_mm' },
      { v: opts.physicalELP_mm,        source: 'physicalELP_mm' },
      { v: opts.planeConversionELP_mm, source: 'planeConversionELP_mm' },
      { v: opts.conversionELP_mm,      source: 'conversionELP_mm' },
      { v: opts._conversionELP_mm,     source: '_conversionELP_mm' },
      { v: bio._ELP_mm_observed,       source: 'biometry._ELP_mm_observed' },
      { v: bio.ELP_observed_mm,        source: 'biometry.ELP_observed_mm' },
      { v: bio.observed_ELP_mm,        source: 'biometry.observed_ELP_mm' },
      { v: bio._ELP_mm_predicted,      source: 'biometry._ELP_mm_predicted' },
      { v: bio.ELP_predicted_mm,       source: 'biometry.ELP_predicted_mm' },
      { v: bio.predicted_ELP_mm,       source: 'biometry.predicted_ELP_mm' },
      { v: _nestedPositive(bio, ['_elpInfo', 'E_mm']), source: 'biometry._elpInfo.E_mm' },
      { v: _nestedPositive(bio, ['elpInfo', 'E_mm']),  source: 'biometry.elpInfo.E_mm' },
      { v: bio.ELP_mm,                 source: 'biometry.ELP_mm' },
      { v: bio.E_mm,                   source: 'biometry.E_mm' },
      { v: opts.cfgElpManualMm,        source: 'cfgElpManualMm' },
      { v: opts.manualELP_mm,          source: 'manualELP_mm' },
      { v: _positiveDomNumber('cfgElpManualMm'), source: 'DOM#cfgElpManualMm' },
      { v: _positiveDomNumber('cfgELP'),         source: 'DOM#cfgELP' },
      { v: _positiveDomNumber('toricELPValue'),  source: 'DOM#toricELPValue' },
      { v: _positiveDomNumber('toricELPOverride'), source: 'DOM#toricELPOverride' },
      { v: Number.isFinite(acd) && acd > 0 ? acd + 0.7 : NaN, source: 'ACD+0.7 fallback' },
      // Last-resort optimizer-internal fields.  They can legitimately be 0 in
      // Dai/pre-propagated paths, so they must never outrank physical sources.
      { v: opts.E_mm,                  source: 'optimizer E_mm' },
      { v: opts._ELP_mm,               source: 'optimizer _ELP_mm' },
      { v: opts.ELP_mm,                source: 'optimizer ELP_mm' }
    ];
    for (var i = 0; i < candidates.length; i++) {
      var v = _parseFiniteNumber(candidates[i].v, NaN);
      if (Number.isFinite(v) && v > 0) {
        return { ok: true, E_mm: v, source: candidates[i].source, priorityIndex: i };
      }
    }
    return { ok: false, E_mm: NaN, source: 'missing_physical_ELP' };
  }

  function _getPhysicalELPmm(opts) {
    var info = _getPhysicalELPInfo(opts || {});
    return info.ok ? info.E_mm : NaN;
  }

  function _buildOptimizerELPInfo(runOpts) {
    runOpts = runOpts || {};
    var info = _getPhysicalELPInfo(runOpts);
    return {
      E_mm: info.ok ? info.E_mm : NaN,
      source: info.source,
      physical_E_mm: info.ok ? info.E_mm : NaN,
      optimizerInternal_E_mm: runOpts._ELP_mm,
      conversion_E_mm: runOpts._conversionELP_mm,
      isOptimizerInternalZero: Number.isFinite(+runOpts._ELP_mm) && Math.abs(+runOpts._ELP_mm) < 1e-12,
      sigma_E_mm: ((runOpts.sigmas && runOpts.sigmas.ELP_mm) || DEFAULT_SIGMAS.ELP_mm)
    };
  }
  function _getPlaneConversionELPmm(opts) {
    return _getPhysicalELPmm(opts || {});
  }
  function _getBiometryK(opts, perturb) {
    var bio = (opts && opts.biometry) || {};
    var merged = Object.assign({}, bio, opts || {});
    var kk = normaliseK1K2Biometry(merged);
    if (!kk.ok) return null;
    var Kf = kk.K_flat_D + (_parseFiniteNumber(perturb && perturb.dK_flat_D, 0) || 0);
    var Ks = kk.K_steep_D + (_parseFiniteNumber(perturb && perturb.dK_steep_D, 0) || 0);
    var axF = kk.K1_axis_deg, axS = kk.K2_axis_deg;
    if (Ks < Kf) {
      var tmp = Ks; Ks = Kf; Kf = tmp;
      var axTmp = axS; axS = axF; axF = axTmp;
    }
    return {
      K_flat_D: Kf,
      K_steep_D: Ks,
      K_mean_D: 0.5 * (Kf + Ks),
      K1_axis_deg: axF,
      K2_axis_deg: axS,
      swapped: kk.swapped,
      convention: kk.convention
    };
  }
  function _computePlaneConversionForPerturbation(opts, perturb) {
    if (opts && opts.disablePlaneConversionCalibration === true) {
      return {
        ok: false,
        disabled: true,
        corneal_to_iol_ratio: 1,
        iol_to_corneal_ratio: 1,
        method: 'disabled_by_caller'
      };
    }
    var kk = _getBiometryK(opts, perturb || {});
    var E = _getPlaneConversionELPmm(opts || {});
    E += _parseFiniteNumber(perturb && perturb.dELP_mm, 0) || 0;
    if (!kk || !Number.isFinite(E) || E <= 0) {
      return {
        ok: false,
        corneal_to_iol_ratio: 1,
        iol_to_corneal_ratio: 1,
        reason: !kk ? 'missing_K_flat_or_K_steep' : 'missing_conversion_ELP_mm',
        method: 'identity_fallback'
      };
    }
    E = Math.max(0.5, Math.min(12.0, E));
    try {
      if (typeof window !== 'undefined' && window.toricSynth && typeof window.toricSynth.computeToricPlaneConversion === 'function') {
        var pc = window.toricSynth.computeToricPlaneConversion({
          K_flat_D: kk.K_flat_D,
          K_steep_D: kk.K_steep_D,
          axis_deg: Number.isFinite(kk.K2_axis_deg) ? kk.K2_axis_deg
                  : ((opts && opts.biometry && _isFiniteNumber(opts.biometry.axis_deg)) ? _parseFiniteNumber(opts.biometry.axis_deg, 0) : 0),
          E_mm: E,
          n: _parseFiniteNumber(opts && opts.surrounding_index, 1.336)
        });
        pc.ok = true;
        pc.calibrates_opd_astigmatism_to_iol_plane = true;
        return pc;
      }
    } catch (e) {
      if (opts && opts._warnings) opts._warnings.push('Plane-conversion helper failed: ' + (e && e.message ? e.message : e));
    }
    var n = _parseFiniteNumber(opts && opts.surrounding_index, 1.336);
    var Em = E * 1e-3;
    var denom = (n - Em * kk.K_flat_D) * (n - Em * kk.K_steep_D);
    var ratio = Math.abs((n * n) / denom);
    if (!Number.isFinite(ratio) || ratio <= 0) ratio = 1;
    return {
      ok: true,
      ELP_used_mm: E,
      K_flat_D: kk.K_flat_D,
      K_steep_D: kk.K_steep_D,
      corneal_cyl_D: Math.abs(kk.K_steep_D - kk.K_flat_D),
      corneal_to_iol_ratio: ratio,
      iol_to_corneal_ratio: 1 / ratio,
      method: 'Gatinel_Malet_finite_meridian_ratio_inline',
      n_used: n,
      calibrates_opd_astigmatism_to_iol_plane: true
    };
  }

  function _copyAstigMetadataFromHint(dst, hint) {
    if (!dst || !hint) return dst;
    var keys = [
      'K_mean_D', 'K_flat_D', 'K_steep_D', 'K_source',
      'c_defocus_OSA_um', 'simK_axis_deg', 'simK_axis_source',
      'simK_vs_extracted_drift_deg', 'astig_fit_method', 'astig_fit_max_order'
    ];
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (hint[k] != null && dst[k] == null) dst[k] = hint[k];
    }
    return dst;
  }

  function _beamScaleKMean(opts, sourceAstig, perturb) {
    opts = opts || {};
    var bio = opts.biometry || {};
    var kk = normaliseK1K2Biometry(Object.assign({}, sourceAstig || {}, bio, opts || {}));
    if (kk.ok) {
      var Kf = kk.K_flat_D + (+(perturb && perturb.dK_flat_D) || 0);
      var Ks = kk.K_steep_D + (+(perturb && perturb.dK_steep_D) || 0);
      var axF = kk.K1_axis_deg, axS = kk.K2_axis_deg;
      if (Ks < Kf) { var tmp = Ks; Ks = Kf; Kf = tmp; var axTmp = axS; axS = axF; axF = axTmp; }
      return {
        ok: true,
        K_mean_D: 0.5 * (Kf + Ks),
        K_flat_D: Kf,
        K_steep_D: Ks,
        K1_axis_deg: axF,
        K2_axis_deg: axS,
        source: kk.swapped ? 'K_metadata_canonicalized_K1_flat_K2_steep' : 'K_flat_K_steep_metadata_or_OPD'
      };
    }
    var Km = _firstFinite([opts.beamK_mean_D, opts.K_mean_D, bio.K_mean_D, sourceAstig && sourceAstig.K_mean_D]);
    if (Number.isFinite(Km)) {
      var dK = 0.5 * ((+(perturb && perturb.dK_flat_D) || 0) + (+(perturb && perturb.dK_steep_D) || 0));
      Km += dK;
      return { ok: true, K_mean_D: Km, K_flat_D: NaN, K_steep_D: NaN, source: 'K_mean_metadata_or_OPD_defocus' };
    }
    return { ok: false, reason: 'missing_K_mean_for_beam_scale' };
  }

  function _beamScaleELPmm(opts, perturb) {
    opts = opts || {};
    // R179 — strict physical ELP resolver.  opts._ELP_mm / opts.ELP_mm may be
    // 0 in Dai or pre-propagated paths as an internal double-propagation guard;
    // that value must not suppress cornea→implant cylinder magnification.
    // Use the physical IOL plane first, then observed/predicted Gatinel ELP,
    // manual/fallback values, and only finally the optimizer-internal fields.
    var E = _getPhysicalELPmm(opts);
    if (!Number.isFinite(E) || E <= 0) return E;
    E += _parseFiniteNumber(perturb && perturb.dELP_mm, 0) || 0;
    return Math.max(0.5, Math.min(12.0, E));
  }

  /**
   * Cornea→IOL plane cylinder magnification ratio (R82 — citations added).
   *
   * Per-meridian paraxial closed form, derived from the Holladay-1 thin-lens
   * vergence model with the aqueous refractive index n = 1.336 :
   *
   *     m_steep = 1 − E · K_steep / n
   *     m_flat  = 1 − E · K_flat  / n
   *
   * The anisotropic cornea→IOL cylinder magnification is the geometric mean
   * of the per-meridian IOL-power adjustment ratios Q(K) = n² / (n − E·K)² :
   *
   *     Q_anisotropic = n² / [ (n − E·K_flat) × (n − E·K_steep) ]
   *                   = √[ Q(K_flat) × Q(K_steep) ]
   *
   * For typical corneal astigmatism (≤3 D) this differs from the isotropic
   * Q(K_mean) by ~2–3 % (<0.1 D on the toric component, clinically
   * negligible). For higher astigmatism, K1/K2 separately may improve toric
   * IOL accuracy ([2] §3.E).
   *
   * REFERENCES
   * ----------
   * [1] Gatinel D, Debellemanière G, Saad A, Malet J.
   *     "Relationship between intraocular lens power and ocular refraction
   *     variations." J Cataract Refract Surg. 2025 Jun 1;51(6):488–495.
   *     doi: 10.1097/j.jcrs.0000000000001633. PMID: 40053608.
   *
   * [2] Gatinel D, Malet J.
   *     "IOL Power Calculation in Cataract Surgery: Closed-Form
   *     Sensitivities to Biometric Uncertainties." Applied Optics 2026,
   *     in press. Section 3.E ("Implication for toric IOL power
   *     calculation") gives Q1 − Q2 ≈ −n/(n − E·K)² (K1 − K2).
   *
   * PRIOR ART
   * ---------
   * The lateral magnification m = 1 − E·K/n is classical paraxial optics
   * (Holladay-1 thin lens, Olsen 1992, Norrby 2008), but those earlier
   * works obtained sensitivities numerically. The explicit anisotropic
   * per-meridian closed-form Q used here is — to our knowledge — not
   * described in the pre-2025 peer-reviewed toric-calculator literature
   * (Naeser T-factor, Goggin toric ratio, Abulafia-Koch regression,
   * Barrett Toric proprietary fit). It first appears in [1] within a
   * unified vergence-sensitivity framework and is formalised in [2].
   */
  function _computeIOLBeamTransform(opts, perturb, sourceAstig) {
    opts = opts || {};
    if (opts.disableIOLBeamScaling === true || opts.disableBeamScaling === true) {
      return { ok: false, disabled: true, scale: 1, effectiveCylinderScale: 1, cylinderMagnification: 1, method: 'disabled_by_caller' };
    }
    var explicitScale = _parseFiniteNumber(opts.iolCoordinateScale, NaN);
    if (Number.isFinite(explicitScale) && explicitScale > 0) {
      var mExplicit = explicitScale;
      return {
        ok: true,
        explicit: true,
        scale: mExplicit,
        scaleAlongAxis: mExplicit,
        scalePerpendicular: mExplicit,
        axis_deg: sourceAstig && Number.isFinite(sourceAstig.axis_positive_cylinder_deg) ? sourceAstig.axis_positive_cylinder_deg : 0,
        effectiveCylinderScale: mExplicit * mExplicit,
        cylinderMagnification: 1 / (mExplicit * mExplicit),
        method: 'explicit_iolCoordinateScale'
      };
    }
    var E = _beamScaleELPmm(opts, perturb || {});
    if (!Number.isFinite(E) || E <= 0) {
      return { ok: true, scale: 1, scaleAlongAxis: 1, scalePerpendicular: 1, axis_deg: 0, effectiveCylinderScale: 1, cylinderMagnification: 1, method: 'no_propagation_or_prepropagated_OPD' };
    }
    var k = _beamScaleKMean(opts, sourceAstig, perturb || {});
    if (!k.ok) {
      return { ok: false, scale: 1, scaleAlongAxis: 1, scalePerpendicular: 1, axis_deg: 0, effectiveCylinderScale: 1, cylinderMagnification: 1, ELP_mm: E, reason: k.reason, method: 'identity_missing_K_mean' };
    }
    var n = _parseFiniteNumber(opts.mediumRefractiveIndex, NaN);
    if (!Number.isFinite(n)) n = _parseFiniteNumber(opts.surrounding_index, 1.336);
    var Em = E * 1e-3;
    // The anisotropic beam-shrink axes are geometric corneal principal axes.
    // Prefer explicit K2/steep-axis metadata; fall back to the OPD-extracted
    // positive-cylinder axis only when K axes are unavailable.  On irregular
    // corneas these can differ by several degrees, and using the OPD axis for
    // the beam geometry can slightly bias candidate ranking.
    var axisSource = 'fallback_zero';
    var axis = 0;
    if (Number.isFinite(+k.K2_axis_deg)) {
      axis = _normAxis180(+k.K2_axis_deg);
      axisSource = 'K2_steep_axis_metadata';
    } else if (sourceAstig && Number.isFinite(+sourceAstig.axis_positive_cylinder_deg)) {
      axis = _normAxis180(+sourceAstig.axis_positive_cylinder_deg);
      axisSource = 'OPD_positive_cylinder_axis';
    } else if (opts.biometry && Number.isFinite(+opts.biometry.axis_deg)) {
      axis = _normAxis180(+opts.biometry.axis_deg);
      axisSource = 'biometry_axis_deg';
    }

    var mMean = 1 - Em * k.K_mean_D / n;
    var mSteep = Number.isFinite(k.K_steep_D) ? (1 - Em * k.K_steep_D / n) : mMean;
    var mFlat  = Number.isFinite(k.K_flat_D)  ? (1 - Em * k.K_flat_D  / n) : mMean;
    if (!Number.isFinite(mMean) || mMean <= 0.35 || mMean > 1.25 ||
        !Number.isFinite(mSteep) || mSteep <= 0.35 || mSteep > 1.25 ||
        !Number.isFinite(mFlat)  || mFlat  <= 0.35 || mFlat  > 1.25) {
      return { ok: false, scale: 1, scaleAlongAxis: 1, scalePerpendicular: 1, axis_deg: axis, effectiveCylinderScale: 1, cylinderMagnification: 1, ELP_mm: E, K_mean_D: k.K_mean_D, reason: 'implausible_beam_scale', method: 'identity_implausible_beam_scale' };
    }
    // R303 harmonization — two cornea→IOL-plane cylinder ratios are
    // reported side-by-side. Both are computed from the same closed-form
    // per-meridian magnifications mFlat = 1 − E·K_flat/n,
    // mSteep = 1 − E·K_steep/n :
    //
    //   (A) effectiveCylinderScale = 0.5·(mFlat² + mSteep²)
    //       cylinderMagnification  = 1 / effectiveCylinderScale
    //       → PHASE-SCREEN consistent. Matches synthesizeToricIOL_OPD()
    //         which applies (inputScaleAlongAxis, inputScalePerpendicular)
    //         to the Z(2,±2) IOL OPD lobes after defocus refit.
    //       → Use this for the actual numerical optimum that drives the
    //         on-screen toric IOL recommendation.
    //
    //   (B) meridionalEffectiveCylinderScale = mFlat · mSteep
    //       meridionalCylinderMagnification  = 1 / (mFlat · mSteep)
    //                                        = n² / [(n − E·K_flat)(n − E·K_steep)]
    //       → GATINEL-MALET paraxial classical. Identical to
    //         toricSynth.computeToricPlaneConversion().corneal_to_iol_ratio
    //         (proven by tests/test_R303_Q_harmonization_synth_vs_optimizer_contract.js).
    //       → Use this for cross-checks against the published paraxial
    //         analytic comparator and against the Toric Benefit module
    //         which keeps using formula (B).
    //
    // For normal corneas Δ = 100·(magPhase − magMeridional)/magMeridional
    // is sub-0.05 % (see magnificationModelDelta_pct below). It only opens
    // up on extreme ectasias and is then surfaced explicitly so the
    // clinician knows the optimum is the phase-screen one and the cross-
    // check is the meridional one — neither is silently picked.
    var eff = 0.5 * (mSteep*mSteep + mFlat*mFlat);
    if (!Number.isFinite(eff) || eff <= 0) eff = mMean*mMean;
    var effMeridional = (Number.isFinite(mSteep) && Number.isFinite(mFlat) && mSteep > 0 && mFlat > 0)
      ? (mSteep * mFlat) : eff;
    var mag = 1 / eff;
    var magMeridional = 1 / effMeridional;
    return {
      ok: true,
      scale: mMean,
      scaleAlongAxis: mSteep,
      scalePerpendicular: mFlat,
      axis_deg: axis,
      axis_source: axisSource,
      effectiveCylinderScale: eff,
      cylinderMagnification: mag,
      meridionalEffectiveCylinderScale: effMeridional,
      meridionalCylinderMagnification: magMeridional,
      magnificationModelDelta_pct: Number.isFinite(magMeridional) && magMeridional !== 0 ? 100 * (mag - magMeridional) / magMeridional : 0,
      ELP_mm: E,
      K_mean_D: k.K_mean_D,
      K_flat_D: k.K_flat_D,
      K_steep_D: k.K_steep_D,
      K1_axis_deg: k.K1_axis_deg,
      K2_axis_deg: k.K2_axis_deg,
      K_source: k.source,
      n_used: n,
      method: Number.isFinite(k.K_flat_D) && Number.isFinite(k.K_steep_D)
        ? 'anisotropic_paraxial_lateral_beam_scale_from_Kflat_Ksteep_ELP'
        : 'isotropic_paraxial_lateral_beam_scale_from_Kmean_ELP'
    };
  }

  function _beamTransformUsesK1K2(beam) {
    return !!(beam && beam.ok
      && Number.isFinite(+beam.K_flat_D)
      && Number.isFinite(+beam.K_steep_D));
  }

  function _beamTransformUsesKMean(beam) {
    return !!(beam && beam.ok && Number.isFinite(+beam.K_mean_D));
  }

  function _usesK1K2InThisRun(runOpts) {
    return !!(runOpts && (runOpts._useKPlaneConversionCalibration
      || _beamTransformUsesK1K2(runOpts._nominalBeamTransform)));
  }

  function _applyBeamScaleToSeed(seed, beam) {
    if (!seed || !Number.isFinite(+seed.cyl_D)) return seed;
    beam = beam || { effectiveCylinderScale: 1, cylinderMagnification: 1 };
    var eff = Number.isFinite(+beam.effectiveCylinderScale) && +beam.effectiveCylinderScale > 0 ? +beam.effectiveCylinderScale : 1;
    var mag = Number.isFinite(+beam.cylinderMagnification) && +beam.cylinderMagnification > 0 ? +beam.cylinderMagnification : 1 / eff;
    var out = Object.assign({}, seed);
    out.effective_pupil_cyl_D = seed.cyl_D;
    out.cyl_D = seed.cyl_D * mag;
    out.cyl_iol_D = out.cyl_D;
    out.cyl_beam_scaled_from_effective_D = out.effective_pupil_cyl_D;
    out.beam_effectiveCylinderScale = eff;
    out.beam_cylinderMagnification = mag;
    out.beamScale = beam;
    return out;
  }

  function _cornealAstigFromExternalHint(opts, stripped, rawCorneaOPD) {
    var grid = opts.grid;
    var R = _gridRadius(grid);
    var hint = (opts && opts.corneaAstig) || (opts && opts.biometry && opts.biometry._corneaAstig) || null;
    if (hint) {
      var c3 = _firstFinite([hint.c3_um, hint.c3, hint.Z3_um]);
      var c5 = _firstFinite([hint.c5_um, hint.c5, hint.Z5_um]);
      if (Number.isFinite(c3) && Number.isFinite(c5)) {
        var conv = _resolveAstigmatismConvention(c3, c5, R);
        conv.ok = true;
        conv.cyl_pupil_D = conv.cyl_D;
        conv.pupil_radius_mm = R;
        conv.source = 'provided_corneaAstig_coefficients';
        _copyAstigMetadataFromHint(conv, hint);
        return conv;
      }
      var cylHint = _firstFinite([hint.cyl_pupil_D, hint.cyl_D, hint.cylinder_D]);
      var axisHint = _firstFinite([hint.axis_positive_cylinder_deg, hint.axis_iol_mark_deg, hint.axis_deg]);
      if (Number.isFinite(cylHint) && Number.isFinite(axisHint)) {
        var cc = _cornealOPDCoeffsForPositiveCylinder(cylHint, axisHint, R);
        var conv2 = _resolveAstigmatismConvention(cc.c3_um, cc.c5_um, R);
        conv2.ok = true;
        conv2.cyl_pupil_D = conv2.cyl_D;
        conv2.pupil_radius_mm = R;
        conv2.source = 'provided_corneaAstig_cylinder_axis';
        _copyAstigMetadataFromHint(conv2, hint);
        return conv2;
      }
    }
    // Estimate from the raw corneal OPD, not from the stripped residual, so the
    // defocus coefficient can be used to infer K_mean for cornea→IOL beam
    // magnification. If the input OPD is already defocus-free, K_mean simply
    // remains unavailable and the caller receives an explicit warning.
    var est = _projectAstigmatism(rawCorneaOPD || stripped, grid, false, opts);
    est.cyl_pupil_D = est.cyl_D;
    est.source = 'projected_from_input_corneaOPD';
    return est;
  }
  function _scaleAstigToIOLPlane(sourceAstig, planeConv) {
    var ratio = (planeConv && planeConv.ok && Number.isFinite(+planeConv.corneal_to_iol_ratio)) ? +planeConv.corneal_to_iol_ratio : 1;
    return {
      ok: !!(sourceAstig && sourceAstig.ok),
      c3_um: sourceAstig.c3_um * ratio,
      c5_um: sourceAstig.c5_um * ratio,
      c_astig_um: sourceAstig.c_astig_um * ratio,
      cyl_D: sourceAstig.cyl_D * ratio,
      cylinder_iol_plane_D: sourceAstig.cyl_D * ratio,
      cyl_corneal_equiv_D: sourceAstig.cyl_D,
      axis_wavefront_max_deg: sourceAstig.axis_wavefront_max_deg,
      axis_positive_cylinder_deg: sourceAstig.axis_positive_cylinder_deg,
      axis_iol_mark_deg: sourceAstig.axis_iol_mark_deg,
      axis_high_power_meridian_deg: sourceAstig.axis_high_power_meridian_deg,
      pupil_radius_mm: sourceAstig.pupil_radius_mm,
      corneal_to_iol_ratio: ratio,
      iol_to_corneal_ratio: ratio > 0 ? 1 / ratio : 1,
      source: 'corneal_astig_scaled_by_plane_conversion'
    };
  }
  function _replaceAstigmatismCoefficients(opd, grid, targetAstig) {
    var current = _projectAstigmatism(opd, grid, true);
    var R = _gridRadius(grid);
    var dc3 = targetAstig.c3_um - current.c3_um;
    var dc5 = targetAstig.c5_um - current.c5_um;
    var N = opd.length;
    var out = new Float64Array(N);
    for (var i = 0; i < N; i++) {
      if (grid.mask && !grid.mask[i]) { out[i] = NaN; continue; }
      var v = opd[i];
      if (!Number.isFinite(v)) { out[i] = NaN; continue; }
      var x = grid.X[i] / R, y = grid.Y[i] / R;
      var rho2 = x*x + y*y;
      var theta = Math.atan2(y, x);
      var z3 = SQRT6 * rho2 * Math.sin(2 * theta);
      var z5 = SQRT6 * rho2 * Math.cos(2 * theta);
      out[i] = v + dc3 * z3 + dc5 * z5;
    }
    return _stripPistonTiltDefocus(out, grid).residual;
  }

  function _isPrepropagatedCorneaOPD(opts) {
    if (!opts) return false;
    if (opts.corneaOPDPrePropagatedToIOLPlane === true ||
        opts.prepropagatedCorneaOPD === true ||
        opts.corneaAlreadyAtIOLPlane === true ||
        opts._corneaOPDPrePropagatedToIOLPlane === true) return true;
    var pi = opts.propagationInfo || opts.propInfo || opts._propInfo || null;
    if (pi && pi.activated === true && String(pi.method || '').toLowerCase().indexOf('dai') >= 0) return true;
    return false;
  }

  function _restoreSourceAstigForPrepropagatedCornea(opd, opts, sourceAstig) {
    var out = { applied: false, opd: opd, reason: 'not_needed' };
    // R268 — explicit opt-out for the IOL-plane TRANSPORT shadow model.  The
    // R159 re-anchoring exists for the Dai pipeline, whose pre-propagated OPD
    // must be re-labelled with the SOURCE corneal cylinder before beam scaling.
    // The physical transport carries the correct IOL-plane cylinder already;
    // re-anchoring it to the corneal value would destroy the validated
    // magnitude (3.395 D vs Zemax 3.414–3.419 D).  Default false: the legacy
    // and Dai paths are byte-identical when the flag is absent.
    if (opts && opts.disablePrepropagatedZ2Restore === true) {
      out.reason = 'disabled_by_optical_model_context_R268';
      return out;
    }
    if (!_isPrepropagatedCorneaOPD(opts)) return out;
    if (!sourceAstig || !Number.isFinite(+sourceAstig.cyl_D) || +sourceAstig.cyl_D <= 0) {
      out.reason = 'missing_source_astig';
      return out;
    }
    var current = _projectAstigmatism(opd, opts.grid, true, opts);
    if (!current || !Number.isFinite(+current.cyl_D)) {
      out.reason = 'cannot_fit_current_astig';
      return out;
    }
    var srcCyl = +sourceAstig.cyl_D;
    var curCyl = Math.abs(+current.cyl_D);
    var ratio = curCyl > 1e-9 ? (srcCyl / curCyl) : Infinity;
    // R159: Dai/pre-propagated OPD can already carry the IOL-plane beam
    // shrinkage in its regular Z2 astigmatism.  The toric optimizer still
    // labels candidate cylinders at the implant plane via beam scaling.  Without
    // re-anchoring Z2 to the source corneal-cylinder metadata, the runtime UI
    // optimizes against a cylinder that has already been reduced once.
    var target = {
      cyl_D: srcCyl,
      axis_positive_cylinder_deg: Number.isFinite(+sourceAstig.axis_positive_cylinder_deg)
        ? +sourceAstig.axis_positive_cylinder_deg
        : current.axis_positive_cylinder_deg,
      c3_um: Number.isFinite(+sourceAstig.c3_um) ? +sourceAstig.c3_um : current.c3_um * ratio,
      c5_um: Number.isFinite(+sourceAstig.c5_um) ? +sourceAstig.c5_um : current.c5_um * ratio
    };
    var restored = _replaceAstigmatismCoefficients(opd, opts.grid, target);
    out.applied = true;
    out.opd = restored;
    out.reason = 'prepropagated_Z2_reanchored_to_source_corneal_astigmatism';
    out.source_cyl_D = srcCyl;
    out.pre_restore_cyl_D = curCyl;
    out.post_restore_cyl_D = _projectAstigmatism(restored, opts.grid, true, opts).cyl_D;
    out.axis_deg = target.axis_positive_cylinder_deg;
    out.restore_ratio = ratio;
    return out;
  }

  // ── Geometric propagation cornea plane → IOL plane ───────────────
  function _regularGridInfo(grid) {
    var N = grid.X.length;
    var side = Number.isFinite(+grid.gridN) ? Math.floor(+grid.gridN)
             : (Number.isFinite(+grid.N) && (+grid.N)*(+grid.N) === N ? Math.floor(+grid.N)
                : Math.round(Math.sqrt(N)));
    if (side * side !== N || side < 4) return null;
    var dx = grid.X[1] - grid.X[0];
    var dy = grid.Y[side] - grid.Y[0];
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || Math.abs(dx) < 1e-12 || Math.abs(dy) < 1e-12) return null;
    return { side: side, dx: dx, dy: dy, x0: grid.X[0], y0: grid.Y[0] };
  }

  function _gradAt(W, grid, gi, ix, iy) {
    var n = gi.side;
    var idx = iy * n + ix;
    var w0 = W[idx];
    if (!Number.isFinite(w0)) return { gx: 0, gy: 0 };
    function finiteAt(x, y) {
      if (x < 0 || y < 0 || x >= n || y >= n) return NaN;
      var k = y*n + x;
      if (grid.mask && !grid.mask[k]) return NaN;
      return W[k];
    }
    var wl = finiteAt(ix-1, iy), wr = finiteAt(ix+1, iy);
    var wb = finiteAt(ix, iy-1), wt = finiteAt(ix, iy+1);
    var gx = 0, gy = 0;
    if (Number.isFinite(wl) && Number.isFinite(wr)) gx = (wr - wl) / (2 * gi.dx);
    else if (Number.isFinite(wr)) gx = (wr - w0) / gi.dx;
    else if (Number.isFinite(wl)) gx = (w0 - wl) / gi.dx;
    if (Number.isFinite(wb) && Number.isFinite(wt)) gy = (wt - wb) / (2 * gi.dy);
    else if (Number.isFinite(wt)) gy = (wt - w0) / gi.dy;
    else if (Number.isFinite(wb)) gy = (w0 - wb) / gi.dy;
    return { gx: gx, gy: gy };
  }

  function _propagateStrippedOPDGeometric(stripped, grid, ELP_mm, opts) {
    opts = opts || {};
    var N = stripped.length;
    var gi = _regularGridInfo(grid);
    var out = new Float64Array(N);
    for (var z0 = 0; z0 < N; z0++) out[z0] = (grid.mask && !grid.mask[z0]) ? NaN : stripped[z0];
    if (!gi || !Number.isFinite(+ELP_mm) || Math.abs(+ELP_mm) < 1e-12 || opts.disableGeometricPropagation === true) {
      return out;
    }
    var nMed = Number.isFinite(+opts.mediumRefractiveIndex) ? +opts.mediumRefractiveIndex : 1.336;
    var slopeSign = Number.isFinite(+opts.propagationSlopeSign) ? +opts.propagationSlopeSign : -1;
    var sum = new Float64Array(N);
    var wtArr = new Float64Array(N);
    var side = gi.side;

    function splat(x, y, val) {
      var fx = (x - gi.x0) / gi.dx;
      var fy = (y - gi.y0) / gi.dy;
      if (!Number.isFinite(fx) || !Number.isFinite(fy)) return;
      var ix = Math.floor(fx), iy = Math.floor(fy);
      var tx = fx - ix, ty = fy - iy;
      if (ix < 0 || iy < 0 || ix >= side - 1 || iy >= side - 1) return;
      var k00 = iy*side + ix;
      var k10 = k00 + 1;
      var k01 = k00 + side;
      var k11 = k01 + 1;
      var w00 = (1-tx)*(1-ty), w10 = tx*(1-ty), w01 = (1-tx)*ty, w11 = tx*ty;
      if (!grid.mask || grid.mask[k00]) { sum[k00] += w00*val; wtArr[k00] += w00; }
      if (!grid.mask || grid.mask[k10]) { sum[k10] += w10*val; wtArr[k10] += w10; }
      if (!grid.mask || grid.mask[k01]) { sum[k01] += w01*val; wtArr[k01] += w01; }
      if (!grid.mask || grid.mask[k11]) { sum[k11] += w11*val; wtArr[k11] += w11; }
    }

    for (var iy = 0; iy < side; iy++) {
      for (var ix = 0; ix < side; ix++) {
        var idx = iy*side + ix;
        if (grid.mask && !grid.mask[idx]) continue;
        var w = stripped[idx]; if (!Number.isFinite(w)) continue;
        var g = _gradAt(stripped, grid, gi, ix, iy);
        // dW/dx is µm/mm. Convert to dimensionless ray slope by 1e-3/n.
        var sx = slopeSign * (g.gx * 1e-3) / nMed;
        var sy = slopeSign * (g.gy * 1e-3) / nMed;
        splat(grid.X[idx] + (+ELP_mm) * sx, grid.Y[idx] + (+ELP_mm) * sy, w);
      }
    }
    for (var i = 0; i < N; i++) {
      if (grid.mask && !grid.mask[i]) { out[i] = NaN; continue; }
      out[i] = wtArr[i] > 1e-9 ? sum[i] / wtArr[i] : stripped[i];
    }
    // For the toric optimizer the output must remain defocus-free (the
    // cost function operates on the residual wavefront). For matrix-IQ
    // Zemax-fidelity propagation, the caller sets `preserveLowOrder=true`
    // so the full propagated wavefront (defocus included) is returned.
    if (opts.preserveLowOrder === true) return out;
    return _stripPistonTiltDefocus(out, grid).residual;
  }

  // ────────────────────────────────────────────────────────────────
  // Analytic paraxial beam-shrinkage radius at the IOL plane.
  //
  //   R_iol_mm = R_corneal · ( 1 − E · K̄ / n_aq )
  //
  // For a toric cornea, K̄ is taken as the meridian-averaged corneal power
  // (mean of K_flat and K_steep). This gives the clinically-observed ~13%
  // shrinkage at ACD=4 mm with K=43 D in aqueous. Same formula as Dai
  // pipeline's `propagatedPupilRadius()` derived from Eq.23, but computed
  // here analytically without the Zernike fit prerequisite — so the
  // ray-slope path now produces the same R_iol diagnostic as Dai, without
  // any of Dai's blocking conditions.
  function _computeRiolMmParaxial(R_corneal_mm, K_mean_D, ELP_mm, n_aq) {
    if (!Number.isFinite(R_corneal_mm) || R_corneal_mm <= 0) return NaN;
    if (!Number.isFinite(ELP_mm) || ELP_mm <= 0) return R_corneal_mm;
    if (!Number.isFinite(K_mean_D) || K_mean_D <= 0) return R_corneal_mm;
    var n = Number.isFinite(n_aq) ? n_aq : 1.336;
    var E_m = ELP_mm * 1e-3;
    var factor = 1 - (E_m * K_mean_D / n);
    if (!Number.isFinite(factor) || factor <= 0) return R_corneal_mm;
    return R_corneal_mm * factor;
  }

  function propagateCorneaOPDToIOLPlane(corneaOPD, grid, ELP_mm, opts) {
    opts = opts || {};
    var stripped = _stripPistonTiltDefocus(corneaOPD, grid).residual;
    var propagated = _propagateStrippedOPDGeometric(stripped, grid, ELP_mm, opts);
    var astig = _projectAstigmatism(propagated, grid, true);

    // Paraxial R_iol diagnostic (no mask change here — caller decides whether
    // to tighten the mask to r ≤ R_iol). For toric optimization on a 4 mm
    // pupil with ELP=4.5 mm and K̄=44 D in aqueous, R_iol ≈ 1.71 mm vs
    // R_corneal = 2.0 mm → ~14% shrinkage.
    var bio = opts.biometry || {};
    var K_mean_D = NaN;
    if (Number.isFinite(+bio.K_flat_D) && Number.isFinite(+bio.K_steep_D)) {
      K_mean_D = 0.5 * (+bio.K_flat_D + +bio.K_steep_D);
    } else if (Number.isFinite(+opts.K_mean_D)) {
      K_mean_D = +opts.K_mean_D;
    }
    var _beam = _resolveCornealBeamRadiusMm(grid);
    var R_iol_mm = _computeRiolMmParaxial(_beam.R_mm, K_mean_D, ELP_mm,
                                          opts.mediumRefractiveIndex || 1.336);

    return {
      opd: propagated,
      input_no_defocus: stripped,
      ELP_mm: +ELP_mm,
      astigmatism: astig,
      R_corneal_mm: _beam.R_mm,
      R_corneal_source: _beam.source,
      R_iol_mm: R_iol_mm,
      shrinkage_pct: (Number.isFinite(R_iol_mm) && Number.isFinite(_beam.R_mm) && _beam.R_mm > 0)
                     ? 100 * (_beam.R_mm - R_iol_mm) / _beam.R_mm
                     : NaN,
      K_mean_D: K_mean_D,
      method: 'PTD_removed_geometric_slope_propagation_to_IOL_plane'
    };
  }

  // ────────────────────────────────────────────────────────────────────
  // Zemax-fidelity full-OPD geometric propagation.
  //
  // Unlike `propagateCorneaOPDToIOLPlane` (toric optimizer path, which strips
  // piston/tip/tilt/defocus before propagation), this function propagates the
  // RAW corneal OPD including the full ~43 D defocus mode. This is the closest
  // direct analog of Zemax sequential ray-tracing across the aqueous gap
  // because:
  //   * the convergent beam is propagated as-is (no perturbative decomposition)
  //   * c_4 produces the geometric beam shrinkage naturally
  //   * the astigmatism magnification (Gatinel-Malet ratio) emerges from the
  //     differential meridian-by-meridian convergence — no analytical
  //     correction needed afterward
  //   * arbitrary Zernike order is preserved (no truncation at order 4)
  //
  // Use this for the matrix IQ pipeline (simulation.js) when maximum fidelity
  // to Zemax-like ray-tracing is required.
  function propagateCorneaOPDFull(corneaOPD, grid, ELP_mm, opts) {
    opts = Object.assign({}, opts || {}, { preserveLowOrder: true });
    // No PTD stripping — propagate the full OPD with its defocus content.
    var propagated = _propagateStrippedOPDGeometric(corneaOPD, grid, ELP_mm, opts);
    // Compute the analytical R_iol for the tight IOL-plane mask.
    var bio = opts.biometry || {};
    var K_mean_D = NaN;
    if (Number.isFinite(+bio.K_flat_D) && Number.isFinite(+bio.K_steep_D)) {
      K_mean_D = 0.5 * (+bio.K_flat_D + +bio.K_steep_D);
    } else if (Number.isFinite(+opts.K_mean_D)) {
      K_mean_D = +opts.K_mean_D;
    }
    var _beam = _resolveCornealBeamRadiusMm(grid);
    var R_iol_mm = _computeRiolMmParaxial(_beam.R_mm, K_mean_D, ELP_mm,
                                          opts.mediumRefractiveIndex || 1.336);
    // Build a tight IOL-plane mask at r ≤ R_iol_mm.
    var iolMask = null;
    if (Number.isFinite(R_iol_mm) && Number.isFinite(_beam.R_mm) && R_iol_mm > 0) {
      var N = propagated.length;
      iolMask = new Uint8Array(N);
      var R2 = R_iol_mm * R_iol_mm;
      for (var i = 0; i < N; i++) {
        if (grid.mask && !grid.mask[i]) { iolMask[i] = 0; continue; }
        var x = grid.X[i], y = grid.Y[i];
        iolMask[i] = (x*x + y*y <= R2) ? 1 : 0;
      }
    }
    return {
      opd: propagated,
      ELP_mm: +ELP_mm,
      R_corneal_mm: _beam.R_mm,
      R_corneal_source: _beam.source,
      R_iol_mm: R_iol_mm,
      shrinkage_pct: (Number.isFinite(R_iol_mm) && Number.isFinite(_beam.R_mm) && _beam.R_mm > 0)
                     ? 100 * (_beam.R_mm - R_iol_mm) / _beam.R_mm
                     : NaN,
      K_mean_D: K_mean_D,
      mask: iolMask,
      method: 'full_OPD_geometric_slope_propagation_Zemax_like'
    };
  }

  function _getELPmm(opts) {
    var bio = (opts && opts.biometry) || {};
    // Explicit opts.ELP_mm = 0 is meaningful: it means the OPD has already
    // been propagated to the IOL plane upstream (e.g. Dai pipeline) and the
    // optimizer must not apply a second geometric propagation.
    if (_hasOwnFinite(opts, 'ELP_mm') && _parseFiniteNumber(opts.ELP_mm, NaN) >= 0) return _parseFiniteNumber(opts.ELP_mm, NaN);
    if (_hasOwnFinite(opts, 'E_mm') && _parseFiniteNumber(opts.E_mm, NaN) >= 0) return _parseFiniteNumber(opts.E_mm, NaN);
    var vals = [bio.ELP_mm, bio.E_mm];
    for (var i = 0; i < vals.length; i++) {
      var v = _parseFiniteNumber(vals[i], NaN);
      if (Number.isFinite(v) && v > 0) return v;
    }
    return NaN;
  }

  function _preparePropagatedCorneaSamples(opts) {
    var E0 = opts._ELP_mm;
    var perturbations = opts._mcPerturbations || [];
    var stripped = _stripPistonTiltDefocus(opts.corneaOPD, opts.grid).residual;
    var sourceAstig = _cornealAstigFromExternalHint(opts, stripped, opts.corneaOPD);
    var useKPlaneCalibration = !!(opts.enableKPlaneConversionCalibration || opts.calibrateAstigmatismToIOLPlaneViaK);
    opts._useKPlaneConversionCalibration = useKPlaneCalibration;
    var nominalPlaneConv = useKPlaneCalibration ? _computePlaneConversionForPerturbation(opts, {}) : null;
    if (useKPlaneCalibration && (!nominalPlaneConv || !nominalPlaneConv.ok) && opts._warnings) {
      opts._warnings.push('K/ELP plane-conversion calibration was requested but K_flat/K_steep or conversion ELP is missing; falling back to direct OPD-first IOL-plane cylinder.');
    }
    opts._nominalPlaneConversion = nominalPlaneConv;
    opts._sourceCorneaAstigmatism = sourceAstig;
    if (sourceAstig && sourceAstig.validity && sourceAstig.validity.hoa_to_astig_rms >= 0.50 && opts._warnings) {
      opts._warnings.push('Corneal astigmatism is irregular: HOA/astig RMS = ' + sourceAstig.validity.hoa_to_astig_rms.toFixed(2) + '. The reported cylinder/axis is a best regular-cylinder optical projection, not necessarily an anatomical SimK/steep-axis descriptor.');
    }
    var nominalBeamTransform = _computeIOLBeamTransform(opts, {}, sourceAstig);
    if (!useKPlaneCalibration && (!nominalBeamTransform || !nominalBeamTransform.ok)
        && opts._ELP_mm > 0 && opts._warnings) {
      opts._warnings.push('Cornea→IOL beam magnification was not applied because K_mean could not be inferred from the raw corneal OPD or metadata. The cylinder is then an effective pupil-plane cylinder, not a fully labelled IOL-plane cylinder.');
    }
    if (useKPlaneCalibration) {
      nominalBeamTransform = { ok: true, scale: 1, scaleAlongAxis: 1, scalePerpendicular: 1, axis_deg: sourceAstig.axis_positive_cylinder_deg || 0, effectiveCylinderScale: 1, cylinderMagnification: 1, method: 'disabled_to_avoid_double_scaling_with_legacy_K_plane_calibration' };
    }
    opts._nominalBeamTransform = nominalBeamTransform;

    function buildSample(perturb) {
      perturb = perturb || {};
      var dE = _parseFiniteNumber(perturb.dELP_mm, 0) || 0;
      var Eprop = E0;
      // If E0 is explicitly zero, the caller has supplied a pre-propagated OPD;
      // keep propagation at zero even when ELP uncertainty is used for the
      // plane-conversion ratio.
      if (E0 > 0 && Math.abs(dE) > 1e-12) Eprop = Math.max(0.5, Math.min(12.0, E0 + dE));
      var propagated = _propagateStrippedOPDGeometric(stripped, opts.grid, Eprop, opts);
      if (useKPlaneCalibration) {
        var pc = _computePlaneConversionForPerturbation(opts, perturb);
        if (pc && pc.ok) {
          var targetAstig = _scaleAstigToIOLPlane(sourceAstig, pc);
          return _replaceAstigmatismCoefficients(propagated, opts.grid, targetAstig);
        }
      }
      // Default clinical path: the full defocus-free corneal OPD is propagated
      // by ELP.  The physical cylinder magnitude is then labelled at the IOL
      // plane by evaluating the IOL phase at cornea→IOL beam-scaled
      // coordinates.  Axial length is not used.
      var restore = _restoreSourceAstigForPrepropagatedCornea(propagated, opts, sourceAstig);
      if (restore && restore.applied) opts._r159PrepropAstigRestore = restore;
      return (restore && restore.applied) ? restore.opd : propagated;
    }

    var nominal = buildSample({});
    var out = [];
    var beamTransforms = [];
    for (var s = 0; s < perturbations.length; s++) {
      var p = perturbations[s] || {};
      if ((+p.dELP_mm || 0) === 0 && (+p.dK_flat_D || 0) === 0 && (+p.dK_steep_D || 0) === 0) out.push(nominal);
      else out.push(buildSample(p));
      var bt = useKPlaneCalibration
        ? { ok: true, scale: 1, scaleAlongAxis: 1, scalePerpendicular: 1, axis_deg: sourceAstig.axis_positive_cylinder_deg || 0, effectiveCylinderScale: 1, cylinderMagnification: 1, method: 'disabled_to_avoid_double_scaling_with_legacy_K_plane_calibration' }
        : _computeIOLBeamTransform(opts, p, sourceAstig);
      beamTransforms.push(bt);
    }
    return {
      strippedCorneaOPD: stripped,
      sourceCorneaAstigmatism: sourceAstig,
      nominalPlaneConversion: nominalPlaneConv,
      nominalBeamTransform: nominalBeamTransform,
      nominalCorneaAtIOL: nominal,
      samples: out,
      beamTransforms: beamTransforms,
      nominalAstig: _projectAstigmatism(nominal, opts.grid, true, opts),
      calibration: {
        method: useKPlaneCalibration
          ? 'legacy_replace_Z2_astig_with_Gatinel_Malet_IOL_plane_equivalent'
          : 'direct_OPD_first_ELP_propagation_with_optional_paraxial_beam_magnification',
        source: sourceAstig.source,
        ratio: nominalPlaneConv && nominalPlaneConv.corneal_to_iol_ratio,
        beamScale: nominalBeamTransform,
        beamCylinderMagnification: nominalBeamTransform && nominalBeamTransform.cylinderMagnification,
        available: !!(useKPlaneCalibration && nominalPlaneConv && nominalPlaneConv.ok),
        usesK1K2: !!(useKPlaneCalibration || _beamTransformUsesK1K2(nominalBeamTransform)),
        usesK1K2ForBeamMagnification: !!(!useKPlaneCalibration && _beamTransformUsesK1K2(nominalBeamTransform)),
        usesKMeanForBeamMagnification: !!(!useKPlaneCalibration && _beamTransformUsesKMean(nominalBeamTransform)),
        usesLegacyKPlaneConversion: !!useKPlaneCalibration,
        usesBeamMagnification: !!(!useKPlaneCalibration && nominalBeamTransform && nominalBeamTransform.ok && nominalBeamTransform.cylinderMagnification !== 1),
        prepropagatedAstigmatismRestored: !!(opts._r159PrepropAstigRestore && opts._r159PrepropAstigRestore.applied),
        prepropagatedAstigmatismRestore: opts._r159PrepropAstigRestore || null,
        astigFitMaxOrder: opts.astigFitMaxOrder || DEFAULT_ASTIG_FIT_MAX_ORDER
      }
    };
  }

  // ── Grid builders ────────────────────────────────────────────────
  function _pushUnique(vals, v, digits) {
    if (!Number.isFinite(+v)) return;
    var q = +(+v).toFixed(digits == null ? 6 : digits);
    for (var i = 0; i < vals.length; i++) if (Math.abs(vals[i] - q) < 1e-9) return;
    vals.push(q);
  }
  function _autoCylMax(seedCyl) {
    var c = Number.isFinite(+seedCyl) ? Math.max(0, +seedCyl) : 0;
    return Math.max(3.0, Math.ceil((1.8 * c + 0.75) * 2) / 2);
  }
  function _buildCoarseGrid(opts, seed) {
    var strategy = _normaliseSearchStrategy(opts && opts.searchStrategy);
    var hasExplicitGrid = !!(opts && opts.coarseGrid);
    var defaults = DEFAULT_COARSE;
    if (strategy === 'seeded_guarded' && !hasExplicitGrid) {
      defaults = Object.assign({}, DEFAULT_COARSE, {
        cyl_step: 0.50,
        axis_full_search: true,
        axis_step_deg: 10
      });
    }
    var cs = Object.assign({}, defaults, (opts && opts.coarseGrid) || {});
    if (!Number.isFinite(+cs.cyl_max)) cs.cyl_max = _autoCylMax(seed && seed.cyl_D);
    var cylVals = [];
    for (var c = cs.cyl_min; c <= cs.cyl_max + 1e-9; c += cs.cyl_step) _pushUnique(cylVals, c, 3);
    if (seed && Number.isFinite(seed.cyl_D)) {
      _pushUnique(cylVals, seed.cyl_D, 3);
      if (strategy === 'seeded_guarded' && !hasExplicitGrid) {
        [-1.0, -0.5, 0.5, 1.0].forEach(function (dc) {
          var cv = seed.cyl_D + dc;
          if (cv >= cs.cyl_min - 1e-9 && cv <= cs.cyl_max + 1e-9) _pushUnique(cylVals, cv, 3);
        });
      }
    }
    cylVals.sort(function (a, b) { return a - b; });

    var axisVals = [];
    var center = _normAxis180(seed && Number.isFinite(seed.axis_positive_cylinder_deg)
      ? seed.axis_positive_cylinder_deg
      : (opts && opts.biometry && Number.isFinite(opts.biometry.axis_deg) ? opts.biometry.axis_deg : 0));
    var full = cs.axis_full_search !== false || Math.abs(+cs.axis_half_window_deg || 0) >= 89.999;
    if (full) {
      for (var a = 0; a < 180 - 1e-9; a += cs.axis_step_deg) _pushUnique(axisVals, a, 2);
    } else {
      var a0 = center - cs.axis_half_window_deg;
      var a1 = center + cs.axis_half_window_deg;
      for (var aa = a0; aa <= a1 + 1e-9; aa += cs.axis_step_deg) _pushUnique(axisVals, _normAxis180(aa), 2);
    }
    _pushUnique(axisVals, center, 2);
    if (strategy === 'seeded_guarded' && !hasExplicitGrid) {
      [-20, -10, -5, 5, 10, 20].forEach(function (da) {
        _pushUnique(axisVals, _normAxis180(center + da), 2);
      });
    }
    axisVals.sort(function (a, b) { return a - b; });
    return { cylVals: cylVals, axisVals: axisVals, strategy: strategy };
  }
  function _buildFineGrid(opts, cylCenter, axisCenter) {
    var strategy = _normaliseSearchStrategy(opts && opts.searchStrategy);
    var fineDefaults = (strategy === 'seeded_guarded' && !(opts && opts.fineGrid))
      ? DEFAULT_SEEDED_FINE : DEFAULT_FINE;
    var fs = Object.assign({}, fineDefaults, (opts && opts.fineGrid) || {});
    var cylVals = [];
    var c0 = Math.max(0, cylCenter - fs.cyl_half_window);
    var c1 = cylCenter + fs.cyl_half_window;
    for (var c = c0; c <= c1 + 1e-9; c += fs.cyl_step) _pushUnique(cylVals, c, 3);
    _pushUnique(cylVals, cylCenter, 3);
    cylVals.sort(function (a, b) { return a - b; });
    var axisVals = [];
    for (var a = axisCenter - fs.axis_half_window; a <= axisCenter + fs.axis_half_window + 1e-9; a += fs.axis_step) {
      _pushUnique(axisVals, _normAxis180(a), 2);
    }
    _pushUnique(axisVals, axisCenter, 2);
    axisVals.sort(function (a, b) { return a - b; });
    return { cylVals: cylVals, axisVals: axisVals };
  }

  // ── Wavefront assembly ───────────────────────────────────────────
  function _combineWavefronts(corneaAtIOL, iolBaseOPD, toricOPD, N) {
    var out = new Float64Array(N);
    for (var i = 0; i < N; i++) {
      var c = corneaAtIOL ? corneaAtIOL[i] : 0;
      var b = iolBaseOPD ? iolBaseOPD[i] : 0;
      var t = toricOPD ? toricOPD[i] : 0;
      if (!Number.isFinite(c) || !Number.isFinite(t) || (iolBaseOPD && !Number.isFinite(b))) {
        out[i] = NaN;
      } else {
        out[i] = c + (Number.isFinite(b) ? b : 0) + t;
      }
    }
    return out;
  }

  function _beamTransformNeedsResampling(beam) {
    beam = beam || {};
    var s = Number.isFinite(+beam.scale) ? +beam.scale : 1;
    var a = Number.isFinite(+beam.scaleAlongAxis) ? +beam.scaleAlongAxis : s;
    var p = Number.isFinite(+beam.scalePerpendicular) ? +beam.scalePerpendicular : s;
    return Math.abs(a - 1) > 1e-12 || Math.abs(p - 1) > 1e-12;
  }

  function _beamScalePoint(x, y, beam) {
    beam = beam || {};
    var iso = Number.isFinite(+beam.scale) && +beam.scale > 0 ? +beam.scale : 1;
    var along = Number.isFinite(+beam.scaleAlongAxis) && +beam.scaleAlongAxis > 0 ? +beam.scaleAlongAxis : iso;
    var perp  = Number.isFinite(+beam.scalePerpendicular) && +beam.scalePerpendicular > 0 ? +beam.scalePerpendicular : iso;
    var a = (Number.isFinite(+beam.axis_deg) ? +beam.axis_deg : 0) * DEG2RAD;
    var ca = Math.cos(a), sa = Math.sin(a);
    var u =  x * ca + y * sa;
    var v = -x * sa + y * ca;
    u *= along;
    v *= perp;
    return { x: u * ca - v * sa, y: u * sa + v * ca };
  }

  function _bilinearSampleOPD(opd, grid, gi, x, y) {
    var fx = (x - gi.x0) / gi.dx;
    var fy = (y - gi.y0) / gi.dy;
    if (!Number.isFinite(fx) || !Number.isFinite(fy)) return NaN;
    var ix = Math.floor(fx), iy = Math.floor(fy);
    var tx = fx - ix, ty = fy - iy;
    var side = gi.side;
    if (ix < 0 || iy < 0 || ix >= side - 1 || iy >= side - 1) return NaN;
    var k00 = iy*side + ix, k10 = k00 + 1, k01 = k00 + side, k11 = k01 + 1;
    var v00 = opd[k00], v10 = opd[k10], v01 = opd[k01], v11 = opd[k11];
    var wsum = 0, sum = 0;
    function add(v, w) { if (Number.isFinite(v)) { sum += w*v; wsum += w; } }
    add(v00, (1-tx)*(1-ty)); add(v10, tx*(1-ty)); add(v01, (1-tx)*ty); add(v11, tx*ty);
    return wsum > 1e-12 ? sum / wsum : NaN;
  }

  function _resampleStaticIolBaseForBeam(opd, opts, mcIndex) {
    if (!opd || !opts || !opts.grid) return opd || null;
    if (opts.iolBaseOPDAlreadyBeamScaled === true || opts.iolBaseOPDAlreadyAtIOLCoordinates === true) return opd;
    var beam = (opts._beamTransforms && opts._beamTransforms[mcIndex]) || opts._nominalBeamTransform || null;
    if (!_beamTransformNeedsResampling(beam)) return opd;
    var gi = _regularGridInfo(opts.grid);
    if (!gi) {
      if (opts._warnings) opts._warnings.push('Static iolBaseOPD could not be beam-resampled because the analysis grid is not regular.');
      return opd;
    }
    var N = opts.grid.X.length;
    var out = new Float64Array(N);
    for (var i = 0; i < N; i++) {
      if (opts.grid.mask && !opts.grid.mask[i]) { out[i] = NaN; continue; }
      var xy = _beamScalePoint(opts.grid.X[i], opts.grid.Y[i], beam);
      out[i] = _bilinearSampleOPD(opd, opts.grid, gi, xy.x, xy.y);
    }
    return out;
  }

  function _normaliseIolPoseForToricOverlay(pose) {
    pose = pose || {};
    function num(v, d) { return _parseFiniteNumber(v, (arguments.length > 1 ? d : 0)); }
    return {
      decXmm: num(pose.decXmm != null ? pose.decXmm : pose.dx_mm, 0),
      decYmm: num(pose.decYmm != null ? pose.decYmm : pose.dy_mm, 0),
      tiltXdeg: num(pose.tiltXdeg != null ? pose.tiltXdeg : pose.tiltVdeg, 0),
      tiltYdeg: num(pose.tiltYdeg != null ? pose.tiltYdeg : pose.tiltHdeg, 0),
      rotDeg: num(pose.rotDeg != null ? pose.rotDeg : (pose.rotationDeg != null ? pose.rotationDeg : pose.inPlaneRotDeg), 0)
    };
  }

  function _toricOverlayPoseWithPerturbation(basePose, perturb) {
    // R164a: the synthetic toric component must live on the SAME physical IOL
    // mid-plane as the selected base IOL wavefront.  Earlier AIstiglab ports
    // applied only MC perturbations to synthesizeToricIOL_OPD(), while the base
    // IOL provider used iolBasePose + perturbation.  That split made tilt,
    // decentration and pupil-vs-vertex offsets inconsistent between the two
    // additive implant wavefront components.
    var p = _normaliseIolPoseForToricOverlay(basePose);
    perturb = perturb || {};
    p.decXmm += (_parseFiniteNumber(perturb.decentre_dx_mm, 0) || 0);
    p.decYmm += (_parseFiniteNumber(perturb.decentre_dy_mm, 0) || 0);
    var t = _parseFiniteNumber(perturb.tilt_theta_deg, 0) || 0;
    var phi = Number.isFinite(_parseFiniteNumber(perturb.tilt_phi_deg, NaN)) ? _parseFiniteNumber(perturb.tilt_phi_deg, 0) * DEG2RAD : 0;
    // tilt_phi_deg is the direction toward which the normal leans.
    // Canonical pose convention: normal.x≈tiltYdeg, normal.y≈−tiltXdeg.
    p.tiltYdeg += t * Math.cos(phi);
    p.tiltXdeg += -t * Math.sin(phi);
    p.rotDeg += (_parseFiniteNumber(perturb.rotation_deg, 0) || 0);
    return p;
  }

  function _toricSynthPoseArgsFromRawPoseForLocalGrid(pose, grid) {
    pose = _normaliseIolPoseForToricOverlay(pose);
    grid = grid || {};
    var cx = _parseFiniteNumber(grid.apertureCx, 0);
    var cy = _parseFiniteNumber(grid.apertureCy, 0);

    // optimizeToric evaluates synthetic toric OPD on grid.X/Y, which are
    // P-centred LOCAL coordinates by the R153a contract.  sampleImplant() and
    // the UI base-IOL provider evaluate the base IOL on raw-grid WORLD
    // coordinates.  Therefore raw decentration must be translated into the
    // local pupil frame before it is passed to synthesizeToricIOL_OPD().
    var dxLocal = pose.decXmm - cx;
    var dyLocal = pose.decYmm - cy;

    var nx = Math.tan((_parseFiniteNumber(pose.tiltYdeg, 0) || 0) * DEG2RAD);
    var ny = -Math.tan((_parseFiniteNumber(pose.tiltXdeg, 0) || 0) * DEG2RAD);
    var theta = Math.atan(Math.sqrt(nx*nx + ny*ny)) * RAD2DEG;
    var phiDeg = theta > 1e-12 ? Math.atan2(ny, nx) * RAD2DEG : 0;
    return {
      decentre_dx_mm: dxLocal,
      decentre_dy_mm: dyLocal,
      tilt_theta_deg: theta,
      tilt_phi_deg: phiDeg,
      rotation_deg: pose.rotDeg,
      apertureCx_mm: cx,
      apertureCy_mm: cy,
      rawPose: pose
    };
  }

  function _computeIolBaseOPD(opts, perturb, mcIndex) {
    if (typeof opts.iolBaseProvider === 'function') {
      try {
        return opts.iolBaseProvider({
          perturbation: perturb || {},
          mcIndex: mcIndex,
          grid: opts.grid,
          cfg: opts.cfg,
          beamTransform: opts._beamTransforms && opts._beamTransforms[mcIndex]
        });
      } catch (e) {
        if (opts._warnings) opts._warnings.push('iolBaseProvider failed for MC sample ' + mcIndex + ': ' + (e && e.message ? e.message : e));
        return _resampleStaticIolBaseForBeam(opts.iolBaseOPD || null, opts, mcIndex);
      }
    }
    return _resampleStaticIolBaseForBeam(opts.iolBaseOPD || null, opts, mcIndex);
  }

  function _prepareIolBaseSamples(opts) {
    var perturbations = opts._mcPerturbations || [];
    var samples = new Array(perturbations.length);
    for (var i = 0; i < perturbations.length; i++) {
      samples[i] = _computeIolBaseOPD(opts, perturbations[i] || {}, i);
    }
    opts._iolBaseSamples = samples;
    return samples;
  }

  function _getIolBaseOPD(opts, perturb, mcIndex) {
    if (opts && Array.isArray(opts._iolBaseSamples)
        && mcIndex >= 0 && mcIndex < opts._iolBaseSamples.length) {
      return opts._iolBaseSamples[mcIndex];
    }
    return _computeIolBaseOPD(opts, perturb, mcIndex);
  }

  function _selectFineSeeds(coarseResults, count, opts) {
    var sorted = (coarseResults || []).slice().sort(function (a, b) { return b.rank_cost - a.rank_cost; });
    if (_normaliseSearchStrategy(opts && opts.searchStrategy) !== 'seeded_guarded') return sorted.slice(0, count);
    var selected = [];
    for (var i = 0; i < sorted.length && selected.length < count; i++) {
      var cand = sorted[i];
      var overlaps = selected.some(function (s) {
        return Math.abs(s.cyl_D - cand.cyl_D) < 0.20 && _axisDistanceDeg(s.axis_deg, cand.axis_deg) < 2;
      });
      if (!overlaps) selected.push(cand);
    }
    return selected.length ? selected : sorted.slice(0, count);
  }

  function _evaluateCandidate(opts, cyl_D, axis_deg) {
    var perturbations = opts._mcPerturbations || _generateMcPerturbations(opts || {});
    var N = opts.grid.X.length;
    var R_iol = opts.R_iol_mm;
    var samples = [];
    var sampleMeta = [];
    var nFails = 0;

    for (var s = 0; s < perturbations.length; s++) {
      var p = perturbations[s] || {};
      var dRot = +p.rotation_deg || 0;
      var dTilt = +p.tilt_theta_deg || 0;
      var dPhi = Number.isFinite(+p.tilt_phi_deg) ? +p.tilt_phi_deg : 0;
      var dec = {
        dx: +p.decentre_dx_mm || 0,
        dy: +p.decentre_dy_mm || 0,
        r:  +p.decentre_r_mm  || Math.hypot(+p.decentre_dx_mm || 0, +p.decentre_dy_mm || 0),
        theta: +p.decentre_theta_rad || 0
      };
      var corneaAtIOL = (opts._corneaAtIolSamples && opts._corneaAtIolSamples[s]) || opts._corneaAtIOL;
      var beamTransform = (opts._beamTransforms && opts._beamTransforms[s]) || opts._nominalBeamTransform || { scale: 1, scaleAlongAxis: 1, scalePerpendicular: 1, axis_deg: 0, effectiveCylinderScale: 1, cylinderMagnification: 1 };
      var iolBase = _getIolBaseOPD(opts, p, s);
      var overlayPose = _toricOverlayPoseWithPerturbation(opts.iolBasePose, p);
      var overlayArgs = _toricSynthPoseArgsFromRawPoseForLocalGrid(overlayPose, opts.grid);

      var toricOPD;
      try {
        toricOPD = window.toricSynthZernike.synthesizeToricIOL_OPD({
          cyl_D: cyl_D,
          axis_deg: _normAxis180(axis_deg + overlayArgs.rotation_deg),
          axisConvention: 'positive_cylinder',
          cylinderConvention: 'positive_cylinder',
          R_iol_mm: R_iol,
          // grid.X/Y are intentionally LOCAL, P-centred coordinates.  R164a
          // converts raw-grid base pose into local decentre above, so the
          // synthetic toric overlay and selected base IOL share the same
          // physical vertex/pupil/IOL geometry without changing FFT grids.
          X: opts.grid.X, Y: opts.grid.Y, mask: opts.grid.mask,
          inputCoordinateScale: beamTransform.scale,
          inputScaleAlongAxis: beamTransform.scaleAlongAxis,
          inputScalePerpendicular: beamTransform.scalePerpendicular,
          inputScaleAxis_deg: beamTransform.axis_deg,
          inputCoordinateCenterX_mm: 0,
          inputCoordinateCenterY_mm: 0,
          decentre_dx_mm: overlayArgs.decentre_dx_mm,
          decentre_dy_mm: overlayArgs.decentre_dy_mm,
          tilt_theta_deg: overlayArgs.tilt_theta_deg,
          tilt_phi_deg:   overlayArgs.tilt_phi_deg,
          sphAberr_um_at_6mm: opts.sphAberr_um_at_6mm,
          iol_sphere_D: opts.iol_sphere_D,
          iol_cyl_D: cyl_D,
          iol_to_corneal_ratio: 1,
          iol_refractive_index: opts.iol_refractive_index,
          surrounding_index: opts.surrounding_index,
          tilt_coma_um_per_deg: opts.tilt_coma_um_per_deg
        });
      } catch (e) { nFails++; continue; }

      var totalOPD = _combineWavefronts(corneaAtIOL, iolBase, toricOPD, N);
      var metrics;
      var hasKPlaneCal = !!(opts._useKPlaneConversionCalibration && opts._nominalPlaneConversion && opts._nominalPlaneConversion.ok);
      try {
        metrics = opts.evaluator(totalOPD, opts.grid, opts.cfg, {
          mcIndex: s,
          cyl_D: cyl_D,
          cyl_iol_D: cyl_D,
          cyl_corneal_equiv_D: hasKPlaneCal
            ? (cyl_D * opts._nominalPlaneConversion.iol_to_corneal_ratio)
            : ((beamTransform && Number.isFinite(+beamTransform.effectiveCylinderScale))
                ? cyl_D * +beamTransform.effectiveCylinderScale : NaN),
          cyl_plane: 'iol',
          axis_deg: _normAxis180(axis_deg),
          axis_positive_cylinder_deg: _normAxis180(axis_deg),
          axis_iol_mark_deg: _normAxis180(axis_deg),
          axis_high_power_meridian_deg: _normAxis180(axis_deg + 90),
          ELP_mm: opts._ELP_mm,
          perturbations: {
            rotation_deg: dRot,
            decentre: dec,
            tilt_deg: dTilt,
            tilt_phi_deg: dPhi,
            dELP_mm: +p.dELP_mm || 0,
            beamTransform: beamTransform,
            toricOverlayPose: {
              decentre_dx_local_mm: overlayArgs.decentre_dx_mm,
              decentre_dy_local_mm: overlayArgs.decentre_dy_mm,
              decentre_dx_raw_mm: overlayPose.decXmm,
              decentre_dy_raw_mm: overlayPose.decYmm,
              apertureCx_mm: overlayArgs.apertureCx_mm,
              apertureCy_mm: overlayArgs.apertureCy_mm,
              tilt_theta_deg: overlayArgs.tilt_theta_deg,
              tilt_phi_deg: overlayArgs.tilt_phi_deg,
              rotation_deg: overlayArgs.rotation_deg
            }
          }
        });
      } catch (e2) { nFails++; continue; }
      if (!metrics) { nFails++; continue; }
      samples.push(metrics);
      sampleMeta.push({ index: s, isNominal: _isNominalPerturbation(p) });
    }

    if (samples.length === 0) return { ok: false, reason: 'all_MC_failed', nFails: nFails };

    function mean(key) {
      var sum = 0, n = 0;
      for (var i = 0; i < samples.length; i++) {
        var v = samples[i][key];
        if (Number.isFinite(v)) { sum += v; n++; }
      }
      return n > 0 ? sum / n : NaN;
    }
    function std(key, m) {
      var sumSq = 0, n = 0;
      for (var i = 0; i < samples.length; i++) {
        var v = samples[i][key];
        if (Number.isFinite(v)) { sumSq += (v - m) * (v - m); n++; }
      }
      return n > 0 ? Math.sqrt(sumSq / n) : NaN;
    }

    var rScoreCount = 0;
    for (var ri = 0; ri < samples.length; ri++) if (Number.isFinite(samples[ri].R_score)) rScoreCount++;
    var costSource = (rScoreCount === samples.length) ? 'R_score' : 'composite';
    var mixedRScoreIgnored = rScoreCount > 0 && rScoreCount < samples.length;
    var costSamples = samples.map(function (m) {
      return costSource === 'R_score' ? m.R_score : composeMetric(m, opts.metricWeights);
    });
    var costMean = costSamples.reduce(function (a, b) { return a + b; }, 0) / costSamples.length;
    var costSumSq = 0;
    for (var ci = 0; ci < costSamples.length; ci++) costSumSq += (costSamples[ci] - costMean) * (costSamples[ci] - costMean);
    var costStd = Math.sqrt(costSumSq / costSamples.length);
    var kStd = Number.isFinite(opts.k_std) ? opts.k_std : DEFAULT_K_STD;
    var costRobust = costMean - kStd * costStd;
    var nominalSampleIndex = -1;
    for (var nsi = 0; nsi < sampleMeta.length; nsi++) {
      if (sampleMeta[nsi].isNominal) { nominalSampleIndex = nsi; break; }
    }
    var costNominal = (nominalSampleIndex >= 0 && Number.isFinite(costSamples[nominalSampleIndex]))
      ? costSamples[nominalSampleIndex] : costMean;
    var rankMode = _normaliseRecommendationMode(opts && (opts.recommendationMode || opts.optimizationMode || opts.rankMode));
    var rankCost = rankMode === 'robust' ? costRobust : (rankMode === 'mean' ? costMean : costNominal);

    var Sm = mean('Strehl'), Mm = mean('MTFa'), Em = mean('EE_20um'), Rm = mean('R_score');
    return {
      ok: true,
      cyl_D: +cyl_D,
      cyl_iol_D: +cyl_D,
      cyl_corneal_equiv_D: (opts._useKPlaneConversionCalibration && opts._nominalPlaneConversion && opts._nominalPlaneConversion.ok)
        ? (+cyl_D * opts._nominalPlaneConversion.iol_to_corneal_ratio)
        : ((opts._nominalBeamTransform && Number.isFinite(+opts._nominalBeamTransform.effectiveCylinderScale))
            ? +cyl_D * +opts._nominalBeamTransform.effectiveCylinderScale : NaN),
      cyl_plane: 'iol',
      plane_conversion_ratio: (opts._useKPlaneConversionCalibration && opts._nominalPlaneConversion && opts._nominalPlaneConversion.ok)
        ? opts._nominalPlaneConversion.corneal_to_iol_ratio
        : (opts._nominalBeamTransform && Number.isFinite(+opts._nominalBeamTransform.cylinderMagnification) ? opts._nominalBeamTransform.cylinderMagnification : NaN),
      beamTransform: opts._nominalBeamTransform || null,
      axis_deg: _normAxis180(axis_deg),
      axis_positive_cylinder_deg: _normAxis180(axis_deg),
      axis_iol_mark_deg: _normAxis180(axis_deg),
      axis_high_power_meridian_deg: _normAxis180(axis_deg + 90),
      axis_corneal_steep_reference_deg: _normAxis180(axis_deg),
      cost_mean: costMean,
      cost_std: costStd,
      cost_robust: costRobust,
      cost_nominal: costNominal,
      rank_cost: rankCost,
      rank_mode: rankMode,
      nominal_sample_index: nominalSampleIndex,
      cost_source: costSource,
      mixed_R_score_ignored: mixedRScoreIgnored,
      R_score_samples: rScoreCount,
      Strehl_mean: Sm, Strehl_std: std('Strehl', Sm),
      MTFa_mean: Mm, MTFa_std: std('MTFa', Mm),
      EE_mean: Em, EE_std: std('EE_20um', Em),
      R_score_mean: Rm, R_score_std: std('R_score', Rm),
      nMC_valid: samples.length,
      nMC_failed: nFails
    };
  }

  function _bestByCostField(results, field) {
    var best = null;
    if (!Array.isArray(results)) return null;
    for (var i = 0; i < results.length; i++) {
      var r = results[i];
      if (!r || !r.ok || !Number.isFinite(+r[field])) continue;
      if (!best || +r[field] > +best[field]) best = r;
    }
    return best;
  }

  // ── Main API ─────────────────────────────────────────────────────
  // ── Cooperative yield helper ─────────────────────────────────────────
  // Used by optimizeToricAsync (below) to let the browser repaint between
  // batches of candidate evaluations. The synchronous optimizeToric does
  // not use it, so Node tests and legacy callers stay unchanged.
  function _yieldToBrowser() {
    return new Promise(function (resolve) {
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(function () { setTimeout(resolve, 0); });
      } else {
        setTimeout(resolve, 0);
      }
    });
  }

  function _optimizeToricGrid(opts) {
    var t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    if (!opts || !opts.corneaOPD || !opts.grid || !opts.evaluator || !Number.isFinite(opts.R_iol_mm)) {
      throw new Error('optimizeToric: missing corneaOPD/grid/evaluator/R_iol_mm');
    }
    if (typeof window === 'undefined' || !window.toricSynthZernike) {
      throw new Error('optimizeToric: toricSynthZernike not loaded');
    }
    var runOpts = Object.assign({}, opts);
    var warnings = [];
    runOpts._warnings = warnings;
    runOpts._ELP_mm = _getELPmm(runOpts);
    runOpts._conversionELP_mm = _getPlaneConversionELPmm(runOpts);
    if (!Number.isFinite(runOpts._ELP_mm)) {
      return {
        ok: false,
        reason: 'missing_ELP_mm',
        message: 'Toric optimization requires ELP_mm for cornea→IOL propagation, or explicit ELP_mm=0 when the OPD is already propagated upstream.',
        required: ['ELP_mm / E_mm / biometry.ELP_mm, or explicit ELP_mm=0 for pre-propagated OPD']
      };
    }
    if (!Number.isFinite(+runOpts.iol_refractive_index)) runOpts.iol_refractive_index = 1.55;
    if (!Number.isFinite(+runOpts.surrounding_index)) runOpts.surrounding_index = 1.336;
    if (!Number.isFinite(+runOpts.mediumRefractiveIndex)) runOpts.mediumRefractiveIndex = runOpts.surrounding_index;
    // 2026-05-12 — Removed the "Tilt low-order power-vector surrogate disabled"
    // warning. It was clinically uninformative (the rigid tilted-plane sampling
    // captures the dominant tilt effect, and the missing surrogate is a
    // second-order paraxial correction <0.2 D in typical cases). The condition
    // remains in `runOpts.iol_sphere_D` for code paths that need it; only the
    // UI-facing warning is silenced.
    // if (!Number.isFinite(+runOpts.iol_sphere_D)) { /* warning removed */ }

    runOpts.mcSamples = _normaliseMcSamples(runOpts.mcSamples);
    runOpts._mcPerturbations = _generateMcPerturbations(runOpts);
    var prep = _preparePropagatedCorneaSamples(runOpts);
    runOpts._corneaAtIOL = prep.nominalCorneaAtIOL;
    runOpts._corneaAtIolSamples = prep.samples;
    runOpts._beamTransforms = prep.beamTransforms;
    runOpts._nominalBeamTransform = prep.nominalBeamTransform;
    _prepareIolBaseSamples(runOpts);

    // Seed from the actual wavefront to be corrected: propagated cornea plus
    // nominal selected implant wavefront.  This includes corneal HOAs and any
    // astigmatic/HOA component already present in the chosen implant map.
    var nominalBase = _getIolBaseOPD(runOpts, runOpts._mcPerturbations[0] || {}, 0);
    var N = runOpts.grid.X.length;
    var seedTarget = _combineWavefronts(prep.nominalCorneaAtIOL, nominalBase, null, N);
    // When toricOPD is null, _combineWavefronts needs a zero toric map.  Avoid
    // NaN by building the target manually.
    seedTarget = new Float64Array(N);
    for (var si = 0; si < N; si++) {
      var cv = prep.nominalCorneaAtIOL ? prep.nominalCorneaAtIOL[si] : 0;
      var bv = nominalBase ? nominalBase[si] : 0;
      seedTarget[si] = (!Number.isFinite(cv) || (nominalBase && !Number.isFinite(bv))) ? NaN : cv + (Number.isFinite(bv) ? bv : 0);
    }
    var opticalSeed = _projectAstigmatism(seedTarget, runOpts.grid, false, runOpts);
    opticalSeed = _applyBeamScaleToSeed(opticalSeed, runOpts._nominalBeamTransform);
    var seed = opticalSeed;
    if (Number.isFinite(+opts.seedCyl_D)) seed.cyl_D = +opts.seedCyl_D;
    if (Number.isFinite(+opts.seedAxis_deg)) {
      seed.axis_positive_cylinder_deg = _normAxis180(+opts.seedAxis_deg);
      seed.axis_iol_mark_deg = seed.axis_positive_cylinder_deg;
      seed.axis_high_power_meridian_deg = _normAxis180(seed.axis_positive_cylinder_deg + 90);
    }
    runOpts._opdSeed = seed;

    var totalEvals = 0;
    var coarse = _buildCoarseGrid(runOpts, seed);
    var coarseResults = [];
    var coarseBest = null;
    if (runOpts.onProgress) runOpts.onProgress(0, 'Coarse pass starting');
    var nCoarse = coarse.cylVals.length * coarse.axisVals.length;
    var idx = 0;
    for (var i = 0; i < coarse.cylVals.length; i++) {
      for (var j = 0; j < coarse.axisVals.length; j++) {
        var r = _evaluateCandidate(runOpts, coarse.cylVals[i], coarse.axisVals[j]);
        if (r.ok) {
          coarseResults.push(r);
          if (!coarseBest || r.rank_cost > coarseBest.rank_cost) coarseBest = r;
        }
        idx++; totalEvals += r.nMC_valid || 0;
        if (runOpts.onProgress && (idx % 10 === 0)) runOpts.onProgress(50 * idx / nCoarse, 'Coarse ' + idx + '/' + nCoarse);
      }
    }
    if (!coarseBest) return { ok: false, reason: 'no_coarse_candidate_succeeded', warnings: warnings };

    var fineSeedCount = Number.isFinite(+runOpts.nFineSeeds) ? Math.max(1, Math.floor(+runOpts.nFineSeeds))
      : (_normaliseSearchStrategy(runOpts.searchStrategy) === 'seeded_guarded' ? 2 : DEFAULT_FINE_SEEDS);
    var fineSeeds = _selectFineSeeds(coarseResults, fineSeedCount, runOpts);
    // Keep the robust and mean optima as additional diagnostic refinement seeds
    // without letting the robust metric hijack the final recommendation mode.
    var coarseRobustSeed = _bestByCostField(coarseResults, 'cost_robust');
    var coarseMeanSeed = _bestByCostField(coarseResults, 'cost_mean');
    [coarseBest, coarseRobustSeed, coarseMeanSeed].forEach(function (cand) {
      if (!cand) return;
      var exists = fineSeeds.some(function (x) { return Math.abs(x.cyl_D - cand.cyl_D) < 1e-9 && _axisDistanceDeg(x.axis_deg, cand.axis_deg) < 1e-9; });
      if (!exists) fineSeeds.push(cand);
    });
    if (!fineSeeds.length) fineSeeds = [coarseBest];
    var fineResults = [];
    var fineBest = null;
    var fineSeen = {};
    var nFine = 0;
    for (var fs0 = 0; fs0 < fineSeeds.length; fs0++) {
      var countGrid = _buildFineGrid(runOpts, fineSeeds[fs0].cyl_D, fineSeeds[fs0].axis_deg);
      nFine += countGrid.cylVals.length * countGrid.axisVals.length;
    }
    idx = 0;
    if (runOpts.onProgress) runOpts.onProgress(50, 'Fine pass starting');
    for (var fs = 0; fs < fineSeeds.length; fs++) {
      var fine = _buildFineGrid(runOpts, fineSeeds[fs].cyl_D, fineSeeds[fs].axis_deg);
      for (var i2 = 0; i2 < fine.cylVals.length; i2++) {
        for (var j2 = 0; j2 < fine.axisVals.length; j2++) {
        var keyFine = fine.cylVals[i2].toFixed(3) + '@' + _normAxis180(fine.axisVals[j2]).toFixed(2);
        if (fineSeen[keyFine]) { idx++; continue; }
        fineSeen[keyFine] = true;
        var r2 = _evaluateCandidate(runOpts, fine.cylVals[i2], fine.axisVals[j2]);
        if (r2.ok) {
          fineResults.push(r2);
          if (!fineBest || r2.rank_cost > fineBest.rank_cost) fineBest = r2;
        }
        idx++; totalEvals += r2.nMC_valid || 0;
        if (runOpts.onProgress && (idx % 10 === 0)) runOpts.onProgress(50 + 50 * idx / nFine, 'Fine ' + idx + '/' + nFine);
        }
      }
    }
    var allResults = coarseResults.concat(fineResults);
    var opticalBest = _bestByCostField(allResults, 'rank_cost') || fineBest || coarseBest;
    var best = opticalBest;
    var nominalBest = _bestByCostField(allResults, 'cost_nominal');
    var robustBest = _bestByCostField(allResults, 'cost_robust');
    var meanBest = _bestByCostField(allResults, 'cost_mean');
    var maxCost = best.rank_cost;
    var threshold = maxCost >= 0 ? 0.95 * maxCost : maxCost - 0.05 * Math.max(1, Math.abs(maxCost));
    var bandCyl_min = +Infinity, bandCyl_max = -Infinity;
    var bandAxes = [];
    for (var k = 0; k < allResults.length; k++) {
      if (allResults[k].rank_cost >= threshold) {
        if (allResults[k].cyl_D < bandCyl_min) bandCyl_min = allResults[k].cyl_D;
        if (allResults[k].cyl_D > bandCyl_max) bandCyl_max = allResults[k].cyl_D;
        bandAxes.push(allResults[k].axis_deg);
      }
    }
    if (!Number.isFinite(bandCyl_min) || !Number.isFinite(bandCyl_max)) {
      bandCyl_min = best.cyl_D; bandCyl_max = best.cyl_D; bandAxes = [best.axis_deg];
    }
    var axisBand = _circularAxisBand(bandAxes, best.axis_deg);
    var toleranceBand = {
      cyl_min: bandCyl_min,
      cyl_max: bandCyl_max,
      cyl_half: 0.5 * (bandCyl_max - bandCyl_min),
      cyl_plane: 'iol',
      axis_min: axisBand.axis_min,
      axis_max: axisBand.axis_max,
      axis_center: axisBand.axis_center,
      axis_half: axisBand.axis_half,
      axis_wrap: axisBand.axis_wrap,
      axis_method: axisBand.method,
      criterion: '95% of max(rank_cost)',
      threshold: threshold,
      maxCost: maxCost
    };

    var opdConsistency = {
      seed_cyl_D: seed.cyl_D,
      seed_axis_deg: seed.axis_positive_cylinder_deg,
      seed_axis_wavefront_max_deg: seed.axis_wavefront_max_deg,
      best_cyl_D: best.cyl_D,
      best_axis_deg: best.axis_deg,
      delta_cyl_D: best.cyl_D - seed.cyl_D,
      delta_axis_deg: _axisDistanceDeg(best.axis_deg, seed.axis_positive_cylinder_deg),
      note: 'Seed is the least-squares positive-cylinder cancellation of the propagated IOL-plane OPD. best is ranked by recommendationMode; Monte-Carlo robustBest is reported separately so MC risk penalties do not silently undersize the nominal cylinder.'
    };

    var planeConv = runOpts._nominalPlaneConversion || prep.nominalPlaneConversion || null;
    var srcAstig = prep.sourceCorneaAstigmatism || runOpts._sourceCorneaAstigmatism || null;
    var beamForQC = runOpts._nominalBeamTransform || prep.nominalBeamTransform || null;
    var qConsistency = null;
    var qSourceAstig = srcAstig;
    if (qSourceAstig) {
      var ratio = NaN, ratioMethod = 'none', ratioOk = false;
      if (planeConv && runOpts._useKPlaneConversionCalibration) {
        ratio = (planeConv.ok && Number.isFinite(+planeConv.corneal_to_iol_ratio)) ? +planeConv.corneal_to_iol_ratio : 1;
        ratioMethod = planeConv.method || 'legacy_plane_conversion';
        ratioOk = !!planeConv.ok;
      } else if (beamForQC && Number.isFinite(+beamForQC.cylinderMagnification) && +beamForQC.cylinderMagnification > 0) {
        ratio = +beamForQC.cylinderMagnification;
        ratioMethod = beamForQC.method || 'paraxial_beam_magnification';
        ratioOk = !!beamForQC.ok;
      }
      if (Number.isFinite(ratio) && ratio > 0) {
        var expectedIol = qSourceAstig.cyl_D * ratio;
        var denomQC = Math.max(1e-9, Math.abs(expectedIol));
        qConsistency = {
          ok: ratioOk,
          source_cornea_cyl_D: qSourceAstig.cyl_D,
          source_axis_positive_cylinder_deg: qSourceAstig.axis_positive_cylinder_deg,
          source: qSourceAstig.source,
          corneal_to_iol_ratio: ratio,
          expected_iol_cyl_D: expectedIol,
          best_iol_cyl_D: best.cyl_D,
          best_corneal_equiv_D: ratio > 0 ? best.cyl_D / ratio : best.cyl_D,
          agreement_pct: 100 * (1 - Math.abs(best.cyl_D - expectedIol) / denomQC),
          delta_D: best.cyl_D - expectedIol,
          method: ratioMethod,
          usesLegacyKPlaneConversion: !!runOpts._useKPlaneConversionCalibration,
          usesParaxialBeamMagnification: !!(!runOpts._useKPlaneConversionCalibration && beamForQC && beamForQC.ok),
          prepropagated_astigmatism_restored: !!(runOpts._r159PrepropAstigRestore && runOpts._r159PrepropAstigRestore.applied),
          prepropagated_astigmatism_restore: runOpts._r159PrepropAstigRestore || null
        };
        if (ratio > 1.03 && Number.isFinite(+best.cyl_D) && +best.cyl_D < qSourceAstig.cyl_D * 0.98 && warnings) {
          warnings.push('Toric cylinder check: physical ELP/K imply an IOL-plane cylinder should exceed the corneal cylinder, but the best candidate is lower. Check input OPD sign/axis, base IOL astigmatism, or the candidate search range.');
        }
      }
    }
    var t1 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    if (runOpts.onProgress) runOpts.onProgress(100, 'Done');
    return {
      ok: true,
      best: best,
      opticalBest: opticalBest,
      operativeCylinderPolicy: 'optical_rank_cost',
      recommendationMode: _normaliseRecommendationMode(runOpts.recommendationMode || runOpts.optimizationMode || runOpts.rankMode),
      nominalBest: nominalBest,
      robustBest: robustBest,
      meanBest: meanBest,
      cylinderPlane: 'iol',
      axisConvention: 'positive_cylinder_IOL_mark_axis_TABO',
      propagation: (function () {
        // Compute paraxial R_iol shrinkage analytically (same formula as Dai's
        // propagatedPupilRadius, but without requiring the Zernike fit). Gives
        // the ray-slope path the same R_iol diagnostic as Dai HOA-only.
        //
        // R_iol must reflect the PHYSICAL cornea→IOL distance, not the
        // optimizer's internal ELP_mm (which can be 0 in Dai pre-propagation
        // mode). Prefer biometry.ELP_mm or the dedicated conversion ELP.
        var bioR = (opts.biometry) || {};
        var beamR = runOpts._nominalBeamTransform || {};
        var Kmean = (Number.isFinite(+bioR.K_flat_D) && Number.isFinite(+bioR.K_steep_D))
                     ? 0.5*(+bioR.K_flat_D + +bioR.K_steep_D)
                     : (Number.isFinite(+beamR.K_mean_D) ? +beamR.K_mean_D : NaN);
        var Rc = (opts.grid && Number.isFinite(opts.grid.R_mm)) ? opts.grid.R_mm : NaN;
        var physicalELPInfo = _getPhysicalELPInfo(runOpts);
        var physicalELP_mm = physicalELPInfo.ok ? physicalELPInfo.E_mm : runOpts._ELP_mm;
        var Riol = _computeRiolMmParaxial(Rc, Kmean, physicalELP_mm,
                     Number.isFinite(+runOpts.mediumRefractiveIndex) ? +runOpts.mediumRefractiveIndex : 1.336);
        return {
          method: runOpts._useKPlaneConversionCalibration
            ? 'OPD_first_HOA_geometric_propagation_plus_legacy_Gatinel_Malet_Z2_astig_calibration'
            : ((beamR && beamR.ok && Number.isFinite(+beamR.cylinderMagnification) && Math.abs(+beamR.cylinderMagnification - 1) > 1e-6)
                ? 'OPD_first_defocus_removed_ELP_propagation_plus_paraxial_cornea_to_IOL_beam_magnification'
                : 'OPD_first_defocus_removed_ELP_propagation_direct_effective_pupil_cylinder'),
          ELP_mm: physicalELP_mm,             // physical cornea→IOL distance
          optimizerInternalELP_mm: runOpts._ELP_mm,   // diagnostic: 0 in Dai mode
          planeConversionELP_mm: runOpts._conversionELP_mm,
          mediumRefractiveIndex: Number.isFinite(+runOpts.mediumRefractiveIndex) ? +runOpts.mediumRefractiveIndex : 1.336,
          slopeSign: Number.isFinite(+runOpts.propagationSlopeSign) ? +runOpts.propagationSlopeSign : -1,
          usesK1K2: _usesK1K2InThisRun(runOpts),
          usesK1K2ForBeamMagnification: !!(!runOpts._useKPlaneConversionCalibration && _beamTransformUsesK1K2(beamR)),
          usesLegacyKPlaneConversion: !!runOpts._useKPlaneConversionCalibration,
          R_corneal_mm: Rc,
          R_iol_mm: Riol,
          shrinkage_pct: (Number.isFinite(Riol) && Number.isFinite(Rc) && Rc > 0)
                         ? 100 * (Rc - Riol) / Rc : NaN,
          K_mean_D: Kmean,
          beamScale: beamR,
          cylinderMagnification: Number.isFinite(+beamR.cylinderMagnification) ? +beamR.cylinderMagnification : NaN,
          beamCylinderMagnification: Number.isFinite(+beamR.cylinderMagnification) ? +beamR.cylinderMagnification : NaN,
          effectiveCylinderScale: Number.isFinite(+beamR.effectiveCylinderScale) ? +beamR.effectiveCylinderScale : NaN,
          meridionalCylinderMagnification: Number.isFinite(+beamR.meridionalCylinderMagnification) ? +beamR.meridionalCylinderMagnification : NaN,
          magnificationModelDelta_pct: Number.isFinite(+beamR.magnificationModelDelta_pct) ? +beamR.magnificationModelDelta_pct : NaN,
          beamScaleAxisSource: beamR.axis_source || null
        };
      })(),
      corneaAtIOLAstigmatism: prep.nominalAstig,
      corneaSourceAstigmatism: prep.sourceCorneaAstigmatism,
      astigmatismCalibration: prep.calibration,
      beamMagnification: prep.nominalBeamTransform,
      seed: seed,
      opdConsistency: opdConsistency,
      planeConversion: planeConv,
      warnings: warnings,
      mcPerturbations: { n: runOpts._mcPerturbations.length, commonRandomNumbers: true, nominalSampleIncluded: runOpts._mcPerturbations.some(_isNominalPerturbation) },
      // Exact perturbation table used for this run.  Differential analyses reuse
      // it so baseline vs modified comparisons are not polluted by a different
      // random Monte-Carlo draw.  Kept as plain objects for safe structured clone.
      mcPerturbationTable: runOpts._mcPerturbations.map(function (p) { return Object.assign({}, p); }),
      toleranceBand: toleranceBand,
      qConsistency: qConsistency,
      elpInfo: _buildOptimizerELPInfo(runOpts),
      coarseResults: coarseResults,
      fineResults: fineResults,
      allCandidates: allResults,
      n_evaluations: totalEvals,
      runtime_ms: t1 - t0
    };
  }

  // ── Async variant ────────────────────────────────────────────────
  // Yields the JS thread every YIELD_EVERY candidate evaluations so the
  // browser can repaint (button ondulation, progress bar fill). Functionally
  // identical to optimizeToric — same arguments, same return shape — but
  // returns a Promise. Used by the UI; Node tests keep using the sync
  // optimizeToric so they remain ergonomic.
  async function _optimizeToricGridAsync(opts) {
    var YIELD_EVERY = 32;
    var t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    if (!opts || !opts.corneaOPD || !opts.grid || !opts.evaluator || !Number.isFinite(opts.R_iol_mm)) {
      throw new Error('optimizeToricAsync: missing corneaOPD/grid/evaluator/R_iol_mm');
    }
    if (typeof window === 'undefined' || !window.toricSynthZernike) {
      throw new Error('optimizeToricAsync: toricSynthZernike not loaded');
    }
    var runOpts = Object.assign({}, opts);
    var warnings = [];
    runOpts._warnings = warnings;
    runOpts._ELP_mm = _getELPmm(runOpts);
    runOpts._conversionELP_mm = _getPlaneConversionELPmm(runOpts);
    if (!Number.isFinite(runOpts._ELP_mm)) {
      return {
        ok: false,
        reason: 'missing_ELP_mm',
        message: 'Toric optimization requires ELP_mm for cornea→IOL propagation, or explicit ELP_mm=0 when the OPD is already propagated upstream.',
        required: ['ELP_mm / E_mm / biometry.ELP_mm, or explicit ELP_mm=0 for pre-propagated OPD']
      };
    }
    if (!Number.isFinite(+runOpts.iol_refractive_index)) runOpts.iol_refractive_index = 1.55;
    if (!Number.isFinite(+runOpts.surrounding_index)) runOpts.surrounding_index = 1.336;
    if (!Number.isFinite(+runOpts.mediumRefractiveIndex)) runOpts.mediumRefractiveIndex = runOpts.surrounding_index;

    runOpts.mcSamples = _normaliseMcSamples(runOpts.mcSamples);
    runOpts._mcPerturbations = _generateMcPerturbations(runOpts);
    var prep = _preparePropagatedCorneaSamples(runOpts);
    runOpts._corneaAtIOL = prep.nominalCorneaAtIOL;
    runOpts._corneaAtIolSamples = prep.samples;
    runOpts._beamTransforms = prep.beamTransforms;
    runOpts._nominalBeamTransform = prep.nominalBeamTransform;
    _prepareIolBaseSamples(runOpts);

    var nominalBase = _getIolBaseOPD(runOpts, runOpts._mcPerturbations[0] || {}, 0);
    var N = runOpts.grid.X.length;
    var seedTarget = new Float64Array(N);
    for (var si = 0; si < N; si++) {
      var cv = prep.nominalCorneaAtIOL ? prep.nominalCorneaAtIOL[si] : 0;
      var bv = nominalBase ? nominalBase[si] : 0;
      seedTarget[si] = (!Number.isFinite(cv) || (nominalBase && !Number.isFinite(bv))) ? NaN : cv + (Number.isFinite(bv) ? bv : 0);
    }
    var opticalSeed = _projectAstigmatism(seedTarget, runOpts.grid, false, runOpts);
    opticalSeed = _applyBeamScaleToSeed(opticalSeed, runOpts._nominalBeamTransform);
    var seed = opticalSeed;
    if (Number.isFinite(+opts.seedCyl_D)) seed.cyl_D = +opts.seedCyl_D;
    if (Number.isFinite(+opts.seedAxis_deg)) {
      seed.axis_positive_cylinder_deg = _normAxis180(+opts.seedAxis_deg);
      seed.axis_iol_mark_deg = seed.axis_positive_cylinder_deg;
      seed.axis_high_power_meridian_deg = _normAxis180(seed.axis_positive_cylinder_deg + 90);
    }
    runOpts._opdSeed = seed;

    var totalEvals = 0;
    var coarse = _buildCoarseGrid(runOpts, seed);
    var coarseResults = [];
    var coarseBest = null;
    if (runOpts.onProgress) runOpts.onProgress(0, 'Coarse pass starting');
    // Initial yield BEFORE the first heavy work, so the .running class can
    // paint and the button animation starts before we lock the thread.
    await _yieldToBrowser();
    var nCoarse = coarse.cylVals.length * coarse.axisVals.length;
    var idx = 0;
    for (var i = 0; i < coarse.cylVals.length; i++) {
      for (var j = 0; j < coarse.axisVals.length; j++) {
        var r = _evaluateCandidate(runOpts, coarse.cylVals[i], coarse.axisVals[j]);
        if (r.ok) {
          coarseResults.push(r);
          if (!coarseBest || r.rank_cost > coarseBest.rank_cost) coarseBest = r;
        }
        idx++; totalEvals += r.nMC_valid || 0;
        if (runOpts.onProgress && (idx % 10 === 0)) runOpts.onProgress(50 * idx / nCoarse, 'Coarse ' + idx + '/' + nCoarse);
        if (idx % YIELD_EVERY === 0) await _yieldToBrowser();
      }
    }
    if (!coarseBest) return { ok: false, reason: 'no_coarse_candidate_succeeded', warnings: warnings };

    var fineSeedCount = Number.isFinite(+runOpts.nFineSeeds) ? Math.max(1, Math.floor(+runOpts.nFineSeeds))
      : (_normaliseSearchStrategy(runOpts.searchStrategy) === 'seeded_guarded' ? 2 : DEFAULT_FINE_SEEDS);
    var fineSeeds = _selectFineSeeds(coarseResults, fineSeedCount, runOpts);
    // Keep the robust and mean optima as additional diagnostic refinement seeds
    // without letting the robust metric hijack the final recommendation mode.
    var coarseRobustSeed = _bestByCostField(coarseResults, 'cost_robust');
    var coarseMeanSeed = _bestByCostField(coarseResults, 'cost_mean');
    [coarseBest, coarseRobustSeed, coarseMeanSeed].forEach(function (cand) {
      if (!cand) return;
      var exists = fineSeeds.some(function (x) { return Math.abs(x.cyl_D - cand.cyl_D) < 1e-9 && _axisDistanceDeg(x.axis_deg, cand.axis_deg) < 1e-9; });
      if (!exists) fineSeeds.push(cand);
    });
    if (!fineSeeds.length) fineSeeds = [coarseBest];
    var fineResults = [];
    var fineBest = null;
    var fineSeen = {};
    var nFine = 0;
    for (var fs0 = 0; fs0 < fineSeeds.length; fs0++) {
      var countGrid = _buildFineGrid(runOpts, fineSeeds[fs0].cyl_D, fineSeeds[fs0].axis_deg);
      nFine += countGrid.cylVals.length * countGrid.axisVals.length;
    }
    idx = 0;
    if (runOpts.onProgress) runOpts.onProgress(50, 'Fine pass starting');
    await _yieldToBrowser();
    for (var fs = 0; fs < fineSeeds.length; fs++) {
      var fine = _buildFineGrid(runOpts, fineSeeds[fs].cyl_D, fineSeeds[fs].axis_deg);
      for (var i2 = 0; i2 < fine.cylVals.length; i2++) {
        for (var j2 = 0; j2 < fine.axisVals.length; j2++) {
          var keyFine = fine.cylVals[i2].toFixed(3) + '@' + _normAxis180(fine.axisVals[j2]).toFixed(2);
          if (fineSeen[keyFine]) { idx++; continue; }
          fineSeen[keyFine] = true;
          var r2 = _evaluateCandidate(runOpts, fine.cylVals[i2], fine.axisVals[j2]);
          if (r2.ok) {
            fineResults.push(r2);
            if (!fineBest || r2.rank_cost > fineBest.rank_cost) fineBest = r2;
          }
          idx++; totalEvals += r2.nMC_valid || 0;
          if (runOpts.onProgress && (idx % 10 === 0)) runOpts.onProgress(50 + 50 * idx / nFine, 'Fine ' + idx + '/' + nFine);
          if (idx % YIELD_EVERY === 0) await _yieldToBrowser();
        }
      }
    }
    var allResults = coarseResults.concat(fineResults);
    var opticalBest = _bestByCostField(allResults, 'rank_cost') || fineBest || coarseBest;
    var best = opticalBest;
    var nominalBest = _bestByCostField(allResults, 'cost_nominal');
    var robustBest = _bestByCostField(allResults, 'cost_robust');
    var meanBest = _bestByCostField(allResults, 'cost_mean');
    var maxCost = best.rank_cost;
    var threshold = maxCost >= 0 ? 0.95 * maxCost : maxCost - 0.05 * Math.max(1, Math.abs(maxCost));
    var bandCyl_min = +Infinity, bandCyl_max = -Infinity;
    var bandAxes = [];
    for (var k = 0; k < allResults.length; k++) {
      if (allResults[k].rank_cost >= threshold) {
        if (allResults[k].cyl_D < bandCyl_min) bandCyl_min = allResults[k].cyl_D;
        if (allResults[k].cyl_D > bandCyl_max) bandCyl_max = allResults[k].cyl_D;
        bandAxes.push(allResults[k].axis_deg);
      }
    }
    if (!Number.isFinite(bandCyl_min) || !Number.isFinite(bandCyl_max)) {
      bandCyl_min = best.cyl_D; bandCyl_max = best.cyl_D; bandAxes = [best.axis_deg];
    }
    var axisBand = _circularAxisBand(bandAxes, best.axis_deg);
    var toleranceBand = {
      cyl_min: bandCyl_min, cyl_max: bandCyl_max,
      cyl_half: 0.5 * (bandCyl_max - bandCyl_min), cyl_plane: 'iol',
      axis_min: axisBand.axis_min, axis_max: axisBand.axis_max,
      axis_center: axisBand.axis_center, axis_half: axisBand.axis_half,
      axis_wrap: axisBand.axis_wrap, axis_method: axisBand.method,
      criterion: '95% of max(rank_cost)', threshold: threshold, maxCost: maxCost
    };
    var opdConsistency = {
      seed_cyl_D: seed.cyl_D, seed_axis_deg: seed.axis_positive_cylinder_deg,
      seed_axis_wavefront_max_deg: seed.axis_wavefront_max_deg,
      best_cyl_D: best.cyl_D, best_axis_deg: best.axis_deg,
      delta_cyl_D: best.cyl_D - seed.cyl_D,
      delta_axis_deg: _axisDistanceDeg(best.axis_deg, seed.axis_positive_cylinder_deg),
      note: 'Seed is the least-squares positive-cylinder cancellation of the propagated IOL-plane OPD. best is ranked by recommendationMode; async variant.'
    };
    var planeConv = runOpts._nominalPlaneConversion || prep.nominalPlaneConversion || null;
    var srcAstig = prep.sourceCorneaAstigmatism || runOpts._sourceCorneaAstigmatism || null;
    var beamForQC = runOpts._nominalBeamTransform || prep.nominalBeamTransform || null;
    var qConsistency = null;
    var qSourceAstig = srcAstig;
    if (qSourceAstig) {
      var ratio = NaN, ratioMethod = 'none', ratioOk = false;
      if (planeConv && runOpts._useKPlaneConversionCalibration) {
        ratio = (planeConv.ok && Number.isFinite(+planeConv.corneal_to_iol_ratio)) ? +planeConv.corneal_to_iol_ratio : 1;
        ratioMethod = planeConv.method || 'legacy_plane_conversion';
        ratioOk = !!planeConv.ok;
      } else if (beamForQC && Number.isFinite(+beamForQC.cylinderMagnification) && +beamForQC.cylinderMagnification > 0) {
        ratio = +beamForQC.cylinderMagnification;
        ratioMethod = beamForQC.method || 'paraxial_beam_magnification';
        ratioOk = !!beamForQC.ok;
      }
      if (Number.isFinite(ratio) && ratio > 0) {
        var expectedIol = qSourceAstig.cyl_D * ratio;
        var denomQC = Math.max(1e-9, Math.abs(expectedIol));
        qConsistency = {
          ok: ratioOk,
          source_cornea_cyl_D: qSourceAstig.cyl_D,
          source_axis_positive_cylinder_deg: qSourceAstig.axis_positive_cylinder_deg,
          source: qSourceAstig.source,
          corneal_to_iol_ratio: ratio,
          expected_iol_cyl_D: expectedIol,
          best_iol_cyl_D: best.cyl_D,
          best_corneal_equiv_D: ratio > 0 ? best.cyl_D / ratio : best.cyl_D,
          agreement_pct: 100 * (1 - Math.abs(best.cyl_D - expectedIol) / denomQC),
          delta_D: best.cyl_D - expectedIol,
          method: ratioMethod,
          usesLegacyKPlaneConversion: !!runOpts._useKPlaneConversionCalibration,
          usesParaxialBeamMagnification: !!(!runOpts._useKPlaneConversionCalibration && beamForQC && beamForQC.ok),
          prepropagated_astigmatism_restored: !!(runOpts._r159PrepropAstigRestore && runOpts._r159PrepropAstigRestore.applied),
          prepropagated_astigmatism_restore: runOpts._r159PrepropAstigRestore || null
        };
        if (ratio > 1.03 && Number.isFinite(+best.cyl_D) && +best.cyl_D < qSourceAstig.cyl_D * 0.98 && warnings) {
          warnings.push('Toric cylinder check: physical ELP/K imply an IOL-plane cylinder should exceed the corneal cylinder, but the best candidate is lower. Check input OPD sign/axis, base IOL astigmatism, or the candidate search range.');
        }
      }
    }
    var t1 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    if (runOpts.onProgress) runOpts.onProgress(100, 'Done');
    return {
      ok: true,
      best: best,
      opticalBest: opticalBest,
      operativeCylinderPolicy: 'optical_rank_cost',
      recommendationMode: _normaliseRecommendationMode(runOpts.recommendationMode || runOpts.optimizationMode || runOpts.rankMode),
      nominalBest: nominalBest,
      robustBest: robustBest,
      meanBest: meanBest,
      cylinderPlane: 'iol',
      axisConvention: 'positive_cylinder_IOL_mark_axis_TABO',
      propagation: (function () {
        var bioR = (opts.biometry) || {};
        var beamR = runOpts._nominalBeamTransform || {};
        var Kmean = (Number.isFinite(+bioR.K_flat_D) && Number.isFinite(+bioR.K_steep_D))
                     ? 0.5*(+bioR.K_flat_D + +bioR.K_steep_D)
                     : (Number.isFinite(+beamR.K_mean_D) ? +beamR.K_mean_D : NaN);
        var Rc = (opts.grid && Number.isFinite(opts.grid.R_mm)) ? opts.grid.R_mm : NaN;
        var physicalELPInfo = _getPhysicalELPInfo(runOpts);
        var physicalELP_mm = physicalELPInfo.ok ? physicalELPInfo.E_mm : runOpts._ELP_mm;
        var Riol = _computeRiolMmParaxial(Rc, Kmean, physicalELP_mm,
                     Number.isFinite(+runOpts.mediumRefractiveIndex) ? +runOpts.mediumRefractiveIndex : 1.336);
        return {
          method: runOpts._useKPlaneConversionCalibration
            ? 'OPD_first_HOA_geometric_propagation_plus_legacy_Gatinel_Malet_Z2_astig_calibration'
            : ((beamR && beamR.ok && Number.isFinite(+beamR.cylinderMagnification) && Math.abs(+beamR.cylinderMagnification - 1) > 1e-6)
                ? 'OPD_first_defocus_removed_ELP_propagation_plus_paraxial_cornea_to_IOL_beam_magnification'
                : 'OPD_first_defocus_removed_ELP_propagation_direct_effective_pupil_cylinder'),
          ELP_mm: physicalELP_mm,
          optimizerInternalELP_mm: runOpts._ELP_mm,
          planeConversionELP_mm: runOpts._conversionELP_mm,
          mediumRefractiveIndex: Number.isFinite(+runOpts.mediumRefractiveIndex) ? +runOpts.mediumRefractiveIndex : 1.336,
          slopeSign: Number.isFinite(+runOpts.propagationSlopeSign) ? +runOpts.propagationSlopeSign : -1,
          usesK1K2: _usesK1K2InThisRun(runOpts),
          usesK1K2ForBeamMagnification: !!(!runOpts._useKPlaneConversionCalibration && _beamTransformUsesK1K2(beamR)),
          usesLegacyKPlaneConversion: !!runOpts._useKPlaneConversionCalibration,
          R_corneal_mm: Rc, R_iol_mm: Riol,
          shrinkage_pct: (Number.isFinite(Riol) && Number.isFinite(Rc) && Rc > 0) ? 100 * (Rc - Riol) / Rc : NaN,
          K_mean_D: Kmean,
          beamScale: beamR,
          cylinderMagnification: Number.isFinite(+beamR.cylinderMagnification) ? +beamR.cylinderMagnification : NaN,
          beamCylinderMagnification: Number.isFinite(+beamR.cylinderMagnification) ? +beamR.cylinderMagnification : NaN,
          effectiveCylinderScale: Number.isFinite(+beamR.effectiveCylinderScale) ? +beamR.effectiveCylinderScale : NaN,
          meridionalCylinderMagnification: Number.isFinite(+beamR.meridionalCylinderMagnification) ? +beamR.meridionalCylinderMagnification : NaN,
          magnificationModelDelta_pct: Number.isFinite(+beamR.magnificationModelDelta_pct) ? +beamR.magnificationModelDelta_pct : NaN,
          beamScaleAxisSource: beamR.axis_source || null
        };
      })(),
      corneaAtIOLAstigmatism: prep.nominalAstig,
      corneaSourceAstigmatism: prep.sourceCorneaAstigmatism,
      astigmatismCalibration: prep.calibration,
      beamMagnification: prep.nominalBeamTransform,
      seed: seed,
      opdConsistency: opdConsistency,
      planeConversion: planeConv,
      warnings: warnings,
      mcPerturbations: { n: runOpts._mcPerturbations.length, commonRandomNumbers: true, nominalSampleIncluded: runOpts._mcPerturbations.some(_isNominalPerturbation) },
      // Exact perturbation table used for this run.  Differential analyses reuse
      // it so baseline vs modified comparisons are not polluted by a different
      // random Monte-Carlo draw.  Kept as plain objects for safe structured clone.
      mcPerturbationTable: runOpts._mcPerturbations.map(function (p) { return Object.assign({}, p); }),
      toleranceBand: toleranceBand,
      qConsistency: qConsistency,
      elpInfo: _buildOptimizerELPInfo(runOpts),
      coarseResults: coarseResults,
      fineResults: fineResults,
      allCandidates: allResults,
      n_evaluations: totalEvals,
      runtime_ms: t1 - t0
    };
  }

  function _candidateKey(c) {
    return (+c.cyl_D).toFixed(3) + '@' + _normAxis180(+c.axis_deg).toFixed(2);
  }

  function _mergeCandidateResults(primary, replacements) {
    var byKey = {}, order = [];
    function add(c, replace) {
      if (!c || !c.ok) return;
      var key = _candidateKey(c);
      if (!Object.prototype.hasOwnProperty.call(byKey, key)) order.push(key);
      if (replace || !byKey[key]) byKey[key] = c;
    }
    (primary || []).forEach(function (c) { add(c, false); });
    (replacements || []).forEach(function (c) { add(c, true); });
    return order.map(function (key) { return byKey[key]; });
  }

  function _mergeWarnings(a, b) {
    var out = [];
    (a || []).concat(b || []).forEach(function (w) {
      if (out.indexOf(w) < 0) out.push(w);
    });
    return out;
  }

  function _stageProgress(cb, start, span, prefix) {
    if (typeof cb !== 'function') return null;
    return function (pct, msg) {
      cb(start + span * Math.max(0, Math.min(100, +pct || 0)) / 100,
         (prefix || '') + (msg || ''));
    };
  }

  function _applySearchDefaults(opts) {
    var out = Object.assign({}, opts || {});
    out.searchStrategy = _normaliseSearchStrategy(out.searchStrategy);
    if (out.searchStrategy === 'seeded_guarded' && !Number.isFinite(+out.nFineSeeds)) out.nFineSeeds = 2;
    return out;
  }

  function _nominalFirstPlan(opts) {
    var mode = _normaliseRecommendationMode(opts && (opts.recommendationMode || opts.optimizationMode || opts.rankMode));
    var strategy = _normaliseSearchStrategy(opts && opts.searchStrategy);
    if (mode !== 'nominal' || strategy === 'legacy_grid' || (opts && opts.enableNominalFirstSearch === false)) return null;
    var full = _generateMcPerturbations(opts || {});
    if (full.length <= 1) return null;
    var nominal = null;
    for (var i = 0; i < full.length; i++) if (_isNominalPerturbation(full[i])) { nominal = full[i]; break; }
    if (!nominal) return null;
    return { full: full, nominal: nominal };
  }

  function _verificationOptions(base, search, plan, progress) {
    var c = search.best.cyl_D;
    var a = search.best.axis_deg;
    var cylHalf = Number.isFinite(+base.verificationCylHalfWindow_D) ? Math.max(0.15, +base.verificationCylHalfWindow_D) : 0.35;
    var axisHalf = Number.isFinite(+base.verificationAxisHalfWindow_deg) ? Math.max(2, +base.verificationAxisHalfWindow_deg) : 6;
    return Object.assign({}, base, {
      mcPerturbations: plan.full,
      mcSamples: plan.full.length,
      seedCyl_D: c,
      seedAxis_deg: a,
      nFineSeeds: 1,
      coarseGrid: {
        cyl_min: Math.max(0, c - cylHalf), cyl_max: c + cylHalf, cyl_step: cylHalf / 2,
        axis_full_search: false, axis_half_window_deg: axisHalf, axis_step_deg: axisHalf / 2
      },
      fineGrid: { cyl_half_window: 0.10, cyl_step: 0.05, axis_half_window: 1, axis_step: 1 },
      onProgress: progress,
      _verificationCenter: { cyl_D: c, axis_deg: a, cylHalf: cylHalf, axisHalf: axisHalf }
    });
  }

  function _verificationAtBoundary(result, center) {
    if (!result || !center) return false;
    var candidates = [result.robustBest, result.meanBest];
    for (var i = 0; i < candidates.length; i++) {
      var c = candidates[i];
      if (!c) continue;
      if (Math.abs(c.cyl_D - center.cyl_D) >= center.cylHalf - 0.051) return true;
      if (_axisDistanceDeg(c.axis_deg, center.axis_deg) >= center.axisHalf - 1.01) return true;
    }
    return false;
  }

  function _combineSearchAndVerification(search, verified, plan) {
    var originalSeed = search.seed;
    var all = _mergeCandidateResults(search.allCandidates, verified.allCandidates);
    var out = verified;
    out.searchStrategy = 'seeded_guarded_nominal_then_mc_local';
    out.searchDiagnostics = {
      nominalSearchBest: { cyl_D: search.best.cyl_D, axis_deg: search.best.axis_deg, cost: search.best.cost_nominal },
      verifiedBest: { cyl_D: verified.best.cyl_D, axis_deg: verified.best.axis_deg, cost: verified.best.cost_nominal },
      delta_cyl_D: verified.best.cyl_D - search.best.cyl_D,
      delta_axis_deg: _axisDistanceDeg(verified.best.axis_deg, search.best.axis_deg),
      nominalSearchEvaluations: search.n_evaluations,
      monteCarloVerificationEvaluations: verified.n_evaluations,
      mcSamples: plan.full.length,
      fallbackToLegacy: false
    };
    out.explorationResult = {
      best: search.best,
      toleranceBand: search.toleranceBand,
      coarseResults: search.coarseResults,
      fineResults: search.fineResults
    };
    out.verificationResults = verified.allCandidates;
    out.coarseResults = search.coarseResults;
    out.fineResults = search.fineResults;
    out.allCandidates = all;
    out.toleranceBand = search.toleranceBand;
    out.seed = originalSeed;
    out.opdConsistency = Object.assign({}, search.opdConsistency || {}, {
      best_cyl_D: out.best.cyl_D,
      best_axis_deg: out.best.axis_deg,
      delta_cyl_D: originalSeed ? out.best.cyl_D - originalSeed.cyl_D : NaN,
      delta_axis_deg: originalSeed ? _axisDistanceDeg(out.best.axis_deg, originalSeed.axis_positive_cylinder_deg) : NaN,
      note: 'Seeded whole-domain nominal search followed by full Monte-Carlo verification around the converged optimum.'
    });
    out.warnings = _mergeWarnings(search.warnings, verified.warnings);
    out.n_evaluations = search.n_evaluations + verified.n_evaluations;
    out.runtime_ms = search.runtime_ms + verified.runtime_ms;
    return out;
  }

  function _tagSingleSearch(res, opts) {
    if (res && typeof res === 'object') {
      if (!res.searchStrategy) res.searchStrategy = _normaliseSearchStrategy(opts && opts.searchStrategy);
      res.iolBaseCache = { enabled: true, samples: res.mcPerturbations && res.mcPerturbations.n };
    }
    return res;
  }

  function optimizeToric(opts) {
    var base = _applySearchDefaults(opts);
    var plan = _nominalFirstPlan(base);
    if (!plan) return _tagSingleSearch(_optimizeToricGrid(base), base);

    var searchOpts = Object.assign({}, base, {
      mcPerturbations: [Object.assign({}, plan.nominal)],
      mcSamples: 1,
      onProgress: _stageProgress(base.onProgress, 0, 65, 'Nominal search · ')
    });
    var search = _optimizeToricGrid(searchOpts);
    if (!search || !search.ok || !search.best) return _tagSingleSearch(_optimizeToricGrid(Object.assign({}, base, { mcPerturbations: plan.full })), base);

    var verifyOpts = _verificationOptions(base, search, plan, _stageProgress(base.onProgress, 65, 35, 'MC verification · '));
    var verified = _optimizeToricGrid(verifyOpts);
    if (!verified || !verified.ok || !verified.best || _verificationAtBoundary(verified, verifyOpts._verificationCenter)) {
      var fallback = _optimizeToricGrid(Object.assign({}, base, {
        searchStrategy: 'legacy_grid', mcPerturbations: plan.full,
        onProgress: _stageProgress(base.onProgress, 0, 100, 'Safety fallback · ')
      }));
      if (fallback && fallback.ok) {
        var fallbackGridEvaluations = fallback.n_evaluations;
        var preliminaryEvaluations = search.n_evaluations + ((verified && verified.n_evaluations) || 0);
        var preliminaryRuntime = search.runtime_ms + ((verified && verified.runtime_ms) || 0);
        fallback.n_evaluations += preliminaryEvaluations;
        fallback.runtime_ms += preliminaryRuntime;
        fallback.searchStrategy = 'legacy_grid_safety_fallback';
        fallback.searchDiagnostics = {
          nominalSearchBest: search.best,
          fallbackToLegacy: true,
          reason: verified && verified.ok ? 'robust_or_mean_optimum_reached_verification_boundary' : 'verification_failed',
          preliminaryEvaluations: preliminaryEvaluations,
          fallbackGridEvaluations: fallbackGridEvaluations
        };
      }
      return _tagSingleSearch(fallback, { searchStrategy: 'legacy_grid' });
    }
    return _tagSingleSearch(_combineSearchAndVerification(search, verified, plan), base);
  }

  async function optimizeToricAsync(opts) {
    var base = _applySearchDefaults(opts);
    var plan = _nominalFirstPlan(base);
    if (!plan) return _tagSingleSearch(await _optimizeToricGridAsync(base), base);

    var searchOpts = Object.assign({}, base, {
      mcPerturbations: [Object.assign({}, plan.nominal)], mcSamples: 1,
      onProgress: _stageProgress(base.onProgress, 0, 65, 'Nominal search · ')
    });
    var search = await _optimizeToricGridAsync(searchOpts);
    if (!search || !search.ok || !search.best) {
      return _tagSingleSearch(await _optimizeToricGridAsync(Object.assign({}, base, { mcPerturbations: plan.full })), base);
    }
    var verifyOpts = _verificationOptions(base, search, plan, _stageProgress(base.onProgress, 65, 35, 'MC verification · '));
    var verified = await _optimizeToricGridAsync(verifyOpts);
    if (!verified || !verified.ok || !verified.best || _verificationAtBoundary(verified, verifyOpts._verificationCenter)) {
      var fallback = await _optimizeToricGridAsync(Object.assign({}, base, {
        searchStrategy: 'legacy_grid', mcPerturbations: plan.full,
        onProgress: _stageProgress(base.onProgress, 0, 100, 'Safety fallback · ')
      }));
      if (fallback && fallback.ok) {
        var fallbackGridEvaluations = fallback.n_evaluations;
        var preliminaryEvaluations = search.n_evaluations + ((verified && verified.n_evaluations) || 0);
        var preliminaryRuntime = search.runtime_ms + ((verified && verified.runtime_ms) || 0);
        fallback.n_evaluations += preliminaryEvaluations;
        fallback.runtime_ms += preliminaryRuntime;
        fallback.searchStrategy = 'legacy_grid_safety_fallback';
        fallback.searchDiagnostics = {
          nominalSearchBest: search.best,
          fallbackToLegacy: true,
          reason: verified && verified.ok ? 'robust_or_mean_optimum_reached_verification_boundary' : 'verification_failed',
          preliminaryEvaluations: preliminaryEvaluations,
          fallbackGridEvaluations: fallbackGridEvaluations
        };
      }
      return _tagSingleSearch(fallback, { searchStrategy: 'legacy_grid' });
    }
    return _tagSingleSearch(_combineSearchAndVerification(search, verified, plan), base);
  }

  // ── Self-tests ───────────────────────────────────────────────────
  function _buildTestGrid(N, R_mm) {
    var X = new Float64Array(N * N), Y = new Float64Array(N * N);
    var mask = new Uint8Array(N * N);
    var step = (2 * R_mm) / (N - 1);
    for (var iy = 0; iy < N; iy++) {
      for (var ix = 0; ix < N; ix++) {
        var ii = iy * N + ix;
        X[ii] = -R_mm + ix * step;
        Y[ii] = -R_mm + iy * step;
        mask[ii] = (X[ii]*X[ii] + Y[ii]*Y[ii] <= R_mm*R_mm) ? 1 : 0;
      }
    }
    return { X: X, Y: Y, mask: mask, gridN: N, N: N, R_mm: R_mm };
  }
  function _buildCorneaToCancelPositiveCyl(grid, cyl_D, positiveAxis_deg, K_mean_D) {
    var R = grid.R_mm;
    var c = cyl_D * R * R / (4 * SQRT6);
    var a = positiveAxis_deg * DEG2RAD;
    // Cornea coefficients are the opposite of the positive-cylinder IOL phase
    // screen, so the optimum returned by the optimizer should be positiveAxis.
    var c3 = -c * Math.sin(2*a);
    var c5 = -c * Math.cos(2*a);
    // Optional apex-frame defocus term used only to test K_mean recovery from
    // the raw corneal OPD.  The optimizer strips defocus before scoring, but
    // retains c_4 to compute the cornea→IOL beam magnification.
    var c4 = Number.isFinite(+K_mean_D) ? -(+K_mean_D) * R * R / 6.220 : 0;
    var opd = new Float64Array(grid.X.length);
    for (var i = 0; i < opd.length; i++) {
      if (!grid.mask[i]) { opd[i] = NaN; continue; }
      var rho2 = (grid.X[i]*grid.X[i] + grid.Y[i]*grid.Y[i]) / (R*R);
      var theta = Math.atan2(grid.Y[i], grid.X[i]);
      opd[i] = c3 * SQRT6 * rho2 * Math.sin(2*theta)
             + c5 * SQRT6 * rho2 * Math.cos(2*theta)
             + c4 * SQRT3 * (2*rho2 - 1);
    }
    return opd;
  }
  function _wavefrontRmsEvaluator() {
    return function (wavefront, grid) {
      var stripped = _stripPistonTiltDefocus(wavefront, grid).residual;
      var sum = 0, sumSq = 0, n = 0;
      for (var i = 0; i < stripped.length; i++) {
        if (grid.mask && !grid.mask[i]) continue;
        var v = stripped[i]; if (!Number.isFinite(v)) continue;
        sum += v; sumSq += v*v; n++;
      }
      if (n === 0) return null;
      var mean = sum / n;
      var sigma = Math.sqrt(Math.max(0, sumSq/n - mean*mean));
      var phi = 2 * Math.PI * sigma / 0.555;
      var Strehl = Math.exp(-phi*phi);
      return { Strehl: Strehl, MTFa: Strehl, EE_20um: Strehl };
    };
  }
  function selfTest(verbose) {
    var results = [];
    function ok(name, cond, detail) {
      results.push({ name: name, pass: !!cond, detail: detail });
      if (verbose && typeof console !== 'undefined' && console.log) {
        console.log('[toricOptimizer.selfTest]', cond ? 'PASS' : 'FAIL', '·', name, detail ? '· ' + detail : '');
      }
    }
    var g = _buildTestGrid(48, 3.0);
    var ev = _wavefrontRmsEvaluator();

    var normK = normaliseK1K2Biometry({ K1_D: 45, K2_D: 43, K1_axis_deg: 90, K2_axis_deg: 0 });
    ok('K1/K2 canonicalisation swaps powers and axes when upstream K1>K2',
       normK.ok && normK.swapped && Math.abs(normK.K1_D - 43) < 1e-9 && Math.abs(normK.K2_D - 45) < 1e-9
       && _axisDistanceDeg(normK.K1_axis_deg, 0) < 1e-9 && _axisDistanceDeg(normK.K2_axis_deg, 90) < 1e-9,
       normK.ok ? ('K1=' + normK.K1_D + 'D @' + normK.K1_axis_deg + '°, K2=' + normK.K2_D + 'D @' + normK.K2_axis_deg + '°') : normK.reason);

    var normKGenericAxis = normaliseK1K2Biometry({ K1_D: 45, K2_D: 43, axis_deg: 90 });
    ok('Generic axis_deg remains the clinical steep/K2 axis after K1>K2 canonicalisation',
       normKGenericAxis.ok && normKGenericAxis.swapped && _axisDistanceDeg(normKGenericAxis.K2_axis_deg, 90) < 1e-9
       && !!normKGenericAxis.axis_assumed_after_K_swap,
       normKGenericAxis.ok ? ('K2 axis=' + normKGenericAxis.K2_axis_deg + '°') : normKGenericAxis.reason);

    var axes = [0, 15, 30, 45, 60, 75, 90, 105, 120, 135, 150, 165, 175];
    for (var ai = 0; ai < axes.length; ai++) {
      var axis = axes[ai];
      var cornea = _buildCorneaToCancelPositiveCyl(g, 2.0, axis);
      var res = optimizeToric({
        corneaOPD: cornea,
        grid: g,
        R_iol_mm: 3.0,
        ELP_mm: 0,
        evaluator: ev,
        mcSamples: 1,
        k_std: 0,
        sigmas: { rotation_deg: 0, decentre_mm: 0, tilt_deg: 0, ELP_mm: 0 },
        coarseGrid: { cyl_min: 0, cyl_max: 3, cyl_step: 0.5, axis_full_search: true, axis_step_deg: 10 },
        fineGrid: { cyl_half_window: 0.4, cyl_step: 0.05, axis_half_window: 5, axis_step: 1 }
      });
      ok('Recovers positive-cylinder axis ' + axis + '°',
         res.ok && _axisDistanceDeg(res.best.axis_deg, axis) <= 1.1,
         res.ok ? ('best=' + res.best.axis_deg.toFixed(1) + '°') : res.reason);
      ok('Recovers IOL-plane cylinder for axis ' + axis + '°',
         res.ok && Math.abs(res.best.cyl_D - 2.0) <= 0.08,
         res.ok ? ('cyl=' + res.best.cyl_D.toFixed(2) + 'D') : res.reason);
    }


    // Selected base IOL wavefront must be included in the optical target.
    // A base IOL that already contributes +0.50 D positive cylinder at 90°
    // should reduce the required toric overlay from 2.00 D to about 1.50 D.
    var cornea90 = _buildCorneaToCancelPositiveCyl(g, 2.0, 90);
    var baseIolAstig = window.toricSynthZernike.synthesizeToricIOL_OPD({
      cyl_D: 0.50, axis_deg: 90, axisConvention: 'positive_cylinder', R_iol_mm: 3.0,
      X: g.X, Y: g.Y, mask: g.mask
    });
    var resBase = optimizeToric({
      corneaOPD: cornea90,
      iolBaseOPD: baseIolAstig,
      grid: g,
      R_iol_mm: 3.0,
        ELP_mm: 0,
      evaluator: ev,
      mcSamples: 1,
      k_std: 0,
      sigmas: { rotation_deg: 0, decentre_mm: 0, tilt_deg: 0, ELP_mm: 0 },
      coarseGrid: { cyl_min: 0, cyl_max: 3, cyl_step: 0.5, axis_full_search: true, axis_step_deg: 10 },
      fineGrid: { cyl_half_window: 0.4, cyl_step: 0.05, axis_half_window: 5, axis_step: 1 }
    });
    ok('Selected base IOL astigmatism changes required toric overlay',
       resBase.ok && Math.abs(resBase.best.cyl_D - 1.50) <= 0.08 && _axisDistanceDeg(resBase.best.axis_deg, 90) <= 1.1,
       resBase.ok ? ('cyl=' + resBase.best.cyl_D.toFixed(2) + 'D · axis=' + resBase.best.axis_deg.toFixed(1) + '°') : resBase.reason);


    // Default OPD-first regression: K1/K2 may be present in metadata, but the
    // optimizer must not rescale the cylinder unless the legacy calibration flag
    // is explicitly enabled.  The cylinder below is already an IOL-plane OPD.
    var convRegression = window.toricSynth && window.toricSynth.computeToricPlaneConversion
      ? window.toricSynth.computeToricPlaneConversion({ K_flat_D: 43, K_steep_D: 45, E_mm: 4.5 })
      : (function () {
          var n = 1.336, E = 4.5e-3, Kf = 43, Ks = 45;
          return { corneal_to_iol_ratio: (n*n) / ((n - E*Kf) * (n - E*Ks)) };
        })();
    var corneaGM = _buildCorneaToCancelPositiveCyl(g, 2.0, 86);
    var resNoKScale = optimizeToric({
      corneaOPD: corneaGM,
      corneaAstig: { cyl_pupil_D: 2.0, axis_positive_cylinder_deg: 86 },
      grid: g,
      R_iol_mm: 3.0,
      ELP_mm: 0,
      planeConversionELP_mm: 4.5,
      biometry: { K_flat_D: 43, K_steep_D: 45, ELP_mm: 4.5, axis_deg: 86 },
      evaluator: ev,
      mcSamples: 1,
      k_std: 0,
      sigmas: { rotation_deg: 0, decentre_mm: 0, tilt_deg: 0, ELP_mm: 0, K_D: 0 },
      coarseGrid: { cyl_min: 0, cyl_max: 4, cyl_step: 0.5, axis_full_search: false, axis_half_window_deg: 20, axis_step_deg: 5 },
      fineGrid: { cyl_half_window: 0.4, cyl_step: 0.05, axis_half_window: 5, axis_step: 1 }
    });
    var expectedNoKScale = 2.0 * convRegression.corneal_to_iol_ratio;
    ok('Default OPD-first mode uses physical ELP/K for IOL-plane cylinder labelling',
       resNoKScale.ok && Math.abs(resNoKScale.best.cyl_D - expectedNoKScale) <= 0.08 && _axisDistanceDeg(resNoKScale.best.axis_deg, 86) <= 1.1,
       resNoKScale.ok ? ('best=' + resNoKScale.best.cyl_D.toFixed(3) + 'D · expected=' + expectedNoKScale.toFixed(3) + 'D · axis=' + resNoKScale.best.axis_deg.toFixed(1) + '°') : resNoKScale.reason);

    var resGM = optimizeToric({
      corneaOPD: corneaGM,
      corneaAstig: { cyl_pupil_D: 2.0, axis_positive_cylinder_deg: 86 },
      grid: g,
      R_iol_mm: 3.0,
      ELP_mm: 0,
      planeConversionELP_mm: 4.5,
      enableKPlaneConversionCalibration: true,
      biometry: { K_flat_D: 43, K_steep_D: 45, ELP_mm: 4.5, axis_deg: 86 },
      evaluator: ev,
      mcSamples: 1,
      k_std: 0,
      sigmas: { rotation_deg: 0, decentre_mm: 0, tilt_deg: 0, ELP_mm: 0, K_D: 0 },
      coarseGrid: { cyl_min: 0, cyl_max: 4, cyl_step: 0.5, axis_full_search: false, axis_half_window_deg: 20, axis_step_deg: 5 },
      fineGrid: { cyl_half_window: 0.4, cyl_step: 0.05, axis_half_window: 5, axis_step: 1 }
    });
    var expectedGM = 2.0 * convRegression.corneal_to_iol_ratio;
    ok('Legacy opt-in Gatinel-Malet calibrated cylinder magnitude',
       resGM.ok && Math.abs(resGM.best.cyl_D - expectedGM) <= 0.08 && _axisDistanceDeg(resGM.best.axis_deg, 86) <= 1.1,
       resGM.ok ? ('best=' + resGM.best.cyl_D.toFixed(3) + 'D · expected=' + expectedGM.toFixed(3) + 'D · ratio=' + convRegression.corneal_to_iol_ratio.toFixed(3)) : resGM.reason);

    // Default OPD-first with ELP>0 must still return a labelled IOL-plane
    // cylinder when K_mean can be derived from the raw OPD defocus.  The
    // physical IOL phase is evaluated at the shrunken IOL-plane coordinates;
    // therefore the labelled IOL cylinder is larger than the effective
    // corneal/pupil cylinder by approximately 1 / (1 - E*K/n)^2.
    var corneaWithK = _buildCorneaToCancelPositiveCyl(g, 2.0, 90, 43.0);
    var resBeam = optimizeToric({
      corneaOPD: corneaWithK,
      grid: g,
      R_iol_mm: 3.0,
      ELP_mm: 4.5,
      evaluator: ev,
      mcSamples: 1,
      k_std: 0,
      sigmas: { rotation_deg: 0, decentre_mm: 0, tilt_deg: 0, ELP_mm: 0, K_D: 0 },
      coarseGrid: { cyl_min: 0, cyl_max: 4, cyl_step: 0.5, axis_full_search: false, axis_half_window_deg: 20, axis_step_deg: 5 },
      fineGrid: { cyl_half_window: 0.5, cyl_step: 0.05, axis_half_window: 5, axis_step: 1 }
    });
    var expectedBeam = resBeam.ok && resBeam.beamMagnification ? 2.0 * resBeam.beamMagnification.cylinderMagnification : NaN;
    ok('Default OPD-first applies cornea→IOL beam magnification when K_mean is available',
       resBeam.ok && Math.abs(resBeam.best.cyl_D - expectedBeam) <= 0.08 && _axisDistanceDeg(resBeam.best.axis_deg, 90) <= 1.1,
       resBeam.ok ? ('best=' + resBeam.best.cyl_D.toFixed(3) + 'D · expected=' + expectedBeam.toFixed(3) + 'D · ratio=' + resBeam.beamMagnification.cylinderMagnification.toFixed(3)) : resBeam.reason);

    var resBeamSwappedK = optimizeToric({
      corneaOPD: _buildCorneaToCancelPositiveCyl(g, 2.0, 90, 44.0),
      grid: g,
      R_iol_mm: 3.0,
      ELP_mm: 4.5,
      biometry: { K1_D: 45, K2_D: 43, K1_axis_deg: 90, K2_axis_deg: 0, ELP_mm: 4.5 },
      evaluator: ev,
      mcSamples: 1,
      k_std: 0,
      sigmas: { rotation_deg: 0, decentre_mm: 0, tilt_deg: 0, ELP_mm: 0, K_D: 0 },
      coarseGrid: { cyl_min: 0, cyl_max: 4, cyl_step: 0.5, axis_full_search: false, axis_half_window_deg: 20, axis_step_deg: 5 },
      fineGrid: { cyl_half_window: 0.5, cyl_step: 0.05, axis_half_window: 5, axis_step: 1 }
    });
    var beamSwap = resBeamSwappedK.ok && resBeamSwappedK.beamMagnification ? resBeamSwappedK.beamMagnification : null;
    var expectedSwap = beamSwap ? 2.0 * beamSwap.cylinderMagnification : NaN;
    ok('Optimizer canonicalises reversed K1/K2 before beam magnification and keeps K2 axis as steep axis',
       resBeamSwappedK.ok && beamSwap && beamSwap.K_flat_D < beamSwap.K_steep_D
       && _axisDistanceDeg(beamSwap.K2_axis_deg, 90) <= 1.1
       && _axisDistanceDeg(resBeamSwappedK.best.axis_deg, 90) <= 1.1
       && Math.abs(resBeamSwappedK.best.cyl_D - expectedSwap) <= 0.08
       && resBeamSwappedK.propagation && resBeamSwappedK.propagation.usesK1K2ForBeamMagnification === true,
       resBeamSwappedK.ok && beamSwap ? ('Kflat=' + beamSwap.K_flat_D + 'D, Ksteep=' + beamSwap.K_steep_D + 'D @' + beamSwap.K2_axis_deg + '°, best=' + resBeamSwappedK.best.cyl_D.toFixed(3) + 'D') : (resBeamSwappedK.reason || 'no beam'));

    var corneaNoK = _buildCorneaToCancelPositiveCyl(g, 2.0, 90);
    var resNoBeam = optimizeToric({
      corneaOPD: corneaNoK,
      grid: g,
      R_iol_mm: 3.0,
      ELP_mm: 4.5,
      evaluator: ev,
      mcSamples: 1,
      k_std: 0,
      sigmas: { rotation_deg: 0, decentre_mm: 0, tilt_deg: 0, ELP_mm: 0, K_D: 0 },
      coarseGrid: { cyl_min: 0, cyl_max: 3, cyl_step: 0.5, axis_full_search: false, axis_half_window_deg: 20, axis_step_deg: 5 },
      fineGrid: { cyl_half_window: 0.4, cyl_step: 0.05, axis_half_window: 5, axis_step: 1 }
    });
    ok('Missing K_mean with ELP>0 is reported instead of silently labelling pupil cylinder as IOL cylinder',
       resNoBeam.ok && resNoBeam.warnings && resNoBeam.warnings.some(function (w) { return /beam magnification/.test(w); }),
       resNoBeam.ok ? (resNoBeam.warnings || []).join(' | ') : resNoBeam.reason);

    // Quadratic cylinder phase is independent of the arbitrary Zernike radius
    // used by the synthesizer, provided it is evaluated inside the optic.
    var opdR2 = window.toricSynthZernike.synthesizeToricIOL_OPD({ cyl_D: 1, axis_deg: 0, R_iol_mm: 2, X: g.X, Y: g.Y, mask: g.mask });
    var opdR3 = window.toricSynthZernike.synthesizeToricIOL_OPD({ cyl_D: 1, axis_deg: 0, R_iol_mm: 3, X: g.X, Y: g.Y, mask: g.mask });
    var maxDiffR = 0;
    for (var rd = 0; rd < opdR2.length; rd++) {
      if (g.mask[rd] && Number.isFinite(opdR2[rd]) && Number.isFinite(opdR3[rd])) maxDiffR = Math.max(maxDiffR, Math.abs(opdR2[rd] - opdR3[rd]));
    }
    ok('Pure quadratic cylinder is invariant to R_iol_mm inside the optic', maxDiffR < 1e-10, 'maxDiff=' + maxDiffR.toExponential(2));

    var diagCornea = _buildCorneaToCancelPositiveCyl(g, 2.0, 100);
    var diagMirrorX = applyAstigmatismAxisTransform(diagCornea, g, { mirrorX: true });
    var diagM = diagnoseAstigmatismAxisConventions(diagMirrorX, g, 100, { astigFitMaxOrder: 4 });
    ok('Axis diagnostic detects X/Y mirror convention error',
       diagM.ok && diagM.autoApplyRecommended && diagM.best && (diagM.best.name === 'mirror_x' || diagM.best.name === 'mirror_y') && diagM.bestDrift_deg <= 1.1,
       diagM.best ? ('best=' + diagM.best.name + ' drift=' + diagM.bestDrift_deg.toFixed(2) + '°') : 'no best');

    var diagSign = applyAstigmatismAxisTransform(diagCornea, g, { sign: -1 });
    var diagS = diagnoseAstigmatismAxisConventions(diagSign, g, 100, { astigFitMaxOrder: 4 });
    ok('Axis diagnostic detects OPD sign inversion / flat-steep swap',
       diagS.ok && diagS.autoApplyRecommended && diagS.best && diagS.best.name === 'sign_flip' && diagS.bestDrift_deg <= 1.1,
       diagS.best ? ('best=' + diagS.best.name + ' drift=' + diagS.bestDrift_deg.toFixed(2) + '°') : 'no best');


    var resMcNominal = optimizeToric({
      corneaOPD: _buildCorneaToCancelPositiveCyl(g, 2.0, 90, 43.0),
      grid: g,
      R_iol_mm: 3.0,
      ELP_mm: 4.5,
      evaluator: ev,
      mcSamples: 12,
      rngSeed: 1234,
      k_std: 2.0,
      recommendationMode: 'nominal',
      sigmas: { rotation_deg: 8, decentre_mm: 0.15, tilt_deg: 0, ELP_mm: 0, K_D: 0 },
      coarseGrid: { cyl_min: 0, cyl_max: 4, cyl_step: 0.5, axis_full_search: false, axis_half_window_deg: 20, axis_step_deg: 5 },
      fineGrid: { cyl_half_window: 0.5, cyl_step: 0.05, axis_half_window: 5, axis_step: 1 }
    });
    var expMcNominal = resMcNominal.ok && resMcNominal.beamMagnification ? 2.0 * resMcNominal.beamMagnification.cylinderMagnification : NaN;
    ok('Monte-Carlo diagnostics do not displace the nominal recommendation by default',
       resMcNominal.ok && resMcNominal.recommendationMode === 'nominal'
       && resMcNominal.nominalBest && resMcNominal.robustBest
       && Math.abs(resMcNominal.best.cyl_D - expMcNominal) <= 0.08,
       resMcNominal.ok ? ('best=' + resMcNominal.best.cyl_D.toFixed(3) + 'D · expected=' + expMcNominal.toFixed(3) + 'D · robustBest=' + resMcNominal.robustBest.cyl_D.toFixed(3) + 'D') : resMcNominal.reason);

    var missing = optimizeToric({ corneaOPD: _buildCorneaToCancelPositiveCyl(g, 1, 90), grid: g, R_iol_mm: 3, evaluator: ev });
    ok('Missing ELP is blocked', missing.ok === false && missing.reason === 'missing_ELP_mm', missing.reason);

    var ab = _circularAxisBand([178, 179, 0, 1], 0);
    ok('Axis tolerance band wraps 0/180', ab.axis_wrap && ab.axis_half <= 1.6, 'half=' + ab.axis_half.toFixed(2));

    var allPass = results.every(function (r) { return r.pass; });
    return { ok: allPass, results: results };
  }

  // ── R268 — IOL-plane TRANSPORT shadow entry (Research, additive) ─────────
  // Runs the REAL optimizeToric on a corneal field ALREADY transported to the
  // IOL plane (frozen model chain: corneaIOLPlaneRayLanding →
  // propagateCorneaOPD_raybundle), with the auditor-mandated neutralisations
  // ENFORCED and VERIFIED fail-closed:
  //   optimizerPropagationDistance (ELP_mm)   = 0   (no second propagation)
  //   beam/Q cylinderMagnification            = 1   (disableIOLBeamScaling)
  //   inputScaleAlongAxis/Perpendicular       = 1   (identity beam transform)
  //   legacy K-plane conversion               = off (flags forbidden)
  //   legacy R159 Z2 restoration              = off (disablePrepropagatedZ2Restore)
  //   physical ELP                            = preserved + source documented
  // The SAME model therefore drives seed, coarse, fine, replay and exports of
  // this shadow run (single optimizeToric flow on the transported field).
  // The clinical/legacy result is NEVER touched: this is a separate call with
  // a separate, explicitly tagged result object (transport OR Q, never both).
  var IOL_PLANE_TORIC_SHADOW_CONTRACT = 'iol_plane_raybundle_toric_shadow_v1_R268';
  function optimizeToricIOLPlaneShadow(shadowOpts) {
    shadowOpts = shadowOpts || {};
    var f = shadowOpts.iolPlaneField || {};
    var corneaOPD = f.corneaOPD || f.opd || null;
    var grid = f.grid || ((f.X && f.Y && f.mask) ? { X: f.X, Y: f.Y, mask: f.mask } : null);
    var R_iol = _parseFiniteNumber(f.R_iol_mm, NaN);
    // fail-closed field contract
    if (!corneaOPD || !grid || !grid.X || !grid.Y || !grid.mask)
      return { ok: false, shadow: true, reason: 'missing_transported_field' };
    if (!Number.isFinite(R_iol) || R_iol <= 0)
      return { ok: false, shadow: true, reason: 'missing_R_iol_mm' };
    if (!f.modelVersion)
      return { ok: false, shadow: true, reason: 'undocumented_field_model_version' };
    var physELP = _parseFiniteNumber(f.physicalELP_mm, NaN);
    if (!Number.isFinite(physELP) || physELP <= 0)
      return { ok: false, shadow: true, reason: 'missing_physical_ELP' };
    if (!f.ELPSource)
      return { ok: false, shadow: true, reason: 'undocumented_ELP_source' };
    var base = shadowOpts.optimizerOpts || {};
    // anti-double-Q pre-flight: any plane-change lever in the caller opts is
    // a contract violation, not a warning (R244/R245 discipline).
    var forbidden = ['enableKPlaneConversionCalibration', 'calibrateAstigmatismToIOLPlaneViaK',
                     'iolCoordinateScale', 'inputScaleAlongAxis', 'inputScalePerpendicular',
                     'beamScalingELP_mm'];
    for (var fi = 0; fi < forbidden.length; fi++) {
      var fk = forbidden[fi];
      if (base[fk] !== undefined && base[fk] !== null && base[fk] !== false)
        throw new Error('optimizeToricIOLPlaneShadow: forbidden plane-change option "' + fk
          + '" on the transported path (anti-double-Q, transport OR Q never both).');
    }
    if (_hasOwnFinite(base, 'ELP_mm') && Math.abs(_parseFiniteNumber(base.ELP_mm, 0)) > 1e-12)
      throw new Error('optimizeToricIOLPlaneShadow: optimizer ELP_mm must be 0 on the transported path; the physical ELP is carried separately (physicalELP_mm).');
    // R287 / P0-4 — the POSED BASE IOL must be part of the optical system that
    // the seed and the ranking see. The engine already adds `iolBaseOPD` to the
    // seed target (see _combineWavefronts / seedTarget), but the shadow entry
    // never supplied it: the optimiser was therefore seeded on "cornea alone at
    // the IOL plane" while the candidates were judged on cornea + overlay.
    //
    // For an axisymmetric coaxial IOL the difference is small. It stops being
    // small with tilt, decentration, a non-axisymmetric map, residual toricity
    // or interpolation defects — exactly the cases the transported path exists
    // to describe. So it is now MANDATORY, and waiving it requires saying so.
    // R294 — the posed base IOL may be supplied EITHER at the top level of
    // shadowOpts (harnesses and gates) OR inside optimizerOpts, which is where
    // the production UI has always put it. Looking only at the top level made
    // every real UI call fail closed: the requirement was right, the lookup was
    // in the wrong place. Both are the SAME posed OPD; whichever is present is
    // used, and its origin is recorded.
    var baseOPD = shadowOpts.iolBaseOPD || (base && base.iolBaseOPD) || null;
    var baseFrom = shadowOpts.iolBaseOPD ? 'shadowOpts.iolBaseOPD'
      : ((base && base.iolBaseOPD) ? 'optimizerOpts.iolBaseOPD' : null);
    if (baseOPD && baseOPD.length !== corneaOPD.length)
      return { ok: false, shadow: true, reason: 'iol_base_opd_length_mismatch' };
    if (!baseOPD) {
      if (shadowOpts.noBaseIOLPhaseReason == null)
        return { ok: false, shadow: true,
          reason: 'fail_closed_missing_posed_base_iol_opd',
          hint: 'Pass the base IOL sampled with the authoritative pose, on the same grid '
              + 'as the transported cornea — either as shadowOpts.iolBaseOPD or as '
              + 'optimizerOpts.iolBaseOPD — or declare shadowOpts.noBaseIOLPhaseReason '
              + 'to state explicitly why this run has none.' };
    }
    // Provenance is required for a base OPD passed at the TOP level (a harness
    // must say what it injected). When it comes from optimizerOpts it is the
    // application's own posed implant, and its origin is recorded from the
    // caller context rather than demanded again.
    var baseProvenance = null;
    if (baseOPD) {
      if (baseFrom === 'shadowOpts.iolBaseOPD') {
        if (shadowOpts.iolBaseOPDProvenance == null)
          return { ok: false, shadow: true, reason: 'fail_closed_undocumented_base_iol_provenance' };
        baseProvenance = String(shadowOpts.iolBaseOPDProvenance);
      } else {
        baseProvenance = String(shadowOpts.iolBaseOPDProvenance
          || base.implantName || 'optimizerOpts.iolBaseOPD');
      }
    }

    var inner = Object.assign({}, base, {
      corneaOPD: corneaOPD,
      grid: grid,
      R_iol_mm: R_iol,
      ELP_mm: 0,                                   // internal propagation distance
      physicalELP_mm: physELP,                     // physical plane, documented
      corneaOPDPrePropagatedToIOLPlane: true,
      disablePrepropagatedZ2Restore: true,         // R268: transport carries the true IOL-plane Z2
      disableIOLBeamScaling: true                  // beam/Q identity, Q diagnostic only
    });
    if (baseOPD) {
      inner.iolBaseOPD = baseOPD;
      // The posed base OPD was sampled by the production sampleImplant on the
      // very grid the transported cornea lives on. It must NOT be beam-rescaled
      // a second time (that would be a Q applied to the implant).
      inner.iolBaseOPDAlreadyAtIOLCoordinates = true;
    }
    var res = optimizeToric(inner);
    if (!res || res.ok === false)
      return { ok: false, shadow: true, reason: 'optimizer_failed:' + (res && res.reason), legacyUntouched: true };
    // post-hoc fail-closed verification (the engine must PROVE neutrality)
    var bm = res.beamMagnification || {};
    var mag = Number.isFinite(+bm.cylinderMagnification) ? +bm.cylinderMagnification : NaN;
    if (!(Math.abs(mag - 1) <= 1e-9))
      throw new Error('optimizeToricIOLPlaneShadow: effective cylinderMagnification=' + mag
        + ' on the transported path — anti-double-Q violation.');
    var cal = res.astigmatismCalibration || {};
    if (cal.usesLegacyKPlaneConversion === true)
      throw new Error('optimizeToricIOLPlaneShadow: legacy K-plane conversion active on the transported path.');
    if (cal.prepropagatedAstigmatismRestored === true)
      throw new Error('optimizeToricIOLPlaneShadow: R159 Z2 restoration fired on the transported path.');
    return {
      ok: true,
      shadow: true,
      workflow: 'toric_optimizer_shadow',
      opticalModelVersion: String(f.modelVersion),
      shadowContract: IOL_PLANE_TORIC_SHADOW_CONTRACT,
      contract: {
        physicalELP_mm: physELP,
        ELPSource: String(f.ELPSource),
        optimizerPropagationDistance_mm: 0,
        corneaOPDPrePropagatedToIOLPlane: true,
        disableIOLBeamScaling: true,
        cylinderMagnificationEffective: mag,
        inputScaleAlongAxis: 1,
        inputScalePerpendicular: 1,
        kPlaneConversion: 'off',
        z2Restoration: 'off',
        qDiagnosticOnly: true,
        // R287 / P0-4 — state of the posed base IOL in the optical target.
        posedBaseIOLIncluded: !!baseOPD,
        posedBaseIOLProvenance: baseProvenance,
        posedBaseIOLSource: baseFrom,
        noBaseIOLPhaseReason: baseOPD ? null : String(shadowOpts.noBaseIOLPhaseReason),
        baseIOLRescaledByOptimizer: false
      },
      result: res
    };
  }

  // ── R469 — global physical IOL-plane pure-cylinder engine ──────
  //
  // The optical field and the metric still come from the validated AIOLcustom
  // core.  Unlike R462, however, the prescription is no longer the output of a
  // short coefficient-space pattern search.  R463 evaluates a complete
  // cylinder/axis surface at the physical IOL plane, then performs a fine
  // metric search in the best global basins.  Every candidate is a literal
  // pure Z(2,-2)+Z(2,+2) phase screen whose labelled cylinder is measured on
  // the full 6-mm optic.  The same composed residual is retained for EHONC.
  async function optimizeToricIOLPlanePureZ2Async(userOpts) {
    var opts = userOpts || {};
    var started = (typeof performance !== 'undefined' && performance.now)
      ? performance.now() : Date.now();
    function fail(reason, detail) {
      return {
        ok: false,
        reason: reason + (detail ? ':' + detail : ''),
        engine: 'R458_iol_plane_pure_z2',
        coreVersion: 'R474_absolute_posterior_global_multibasin_endpoint_warmstart_AIOLcustom_shared_core'
      };
    }

    var core = (typeof window !== 'undefined' && window.customIOLTab
      && window.customIOLTab._internals) || null;
    if (!core || typeof core.prepareDomain !== 'function'
        || typeof core.composeTotal !== 'function'
        || typeof core.implantCylinderAudit !== 'function'
        || typeof core.implantCylinder !== 'function'
        || typeof core.scoreCandidate !== 'function') {
      return fail('aiolcustom_shared_core_unavailable');
    }

    var physicalELP = _parseFiniteNumber(opts.physicalELP_mm, NaN);
    if (!Number.isFinite(physicalELP) || physicalELP <= 0 || physicalELP > 20) {
      return fail('missing_physical_gatinel_elp');
    }
    if (opts.enableKPlaneConversionCalibration === true
        || opts.calibrateAstigmatismToIOLPlaneViaK === true) {
      return fail('forbidden_q_on_shared_core_path');
    }

    var rawGrid = opts.rawGrid || opts.grid || {};
    var pupilMm = _parseFiniteNumber(opts.analysisPupil_mm, NaN);
    if (!(pupilMm > 0)) {
      var rawR = _parseFiniteNumber(rawGrid.R_mm, NaN);
      if (rawR > 0) pupilMm = 2 * rawR;
    }
    if (!(pupilMm > 0) || pupilMm > 6.0) return fail('invalid_analysis_pupil');

    var center = opts.pupilCenter || {};
    var centerX = _parseFiniteNumber(center.dx, NaN);
    var centerY = _parseFiniteNumber(center.dy, NaN);
    if (!Number.isFinite(centerX)) centerX = _parseFiniteNumber(rawGrid.apertureCx, 0);
    if (!Number.isFinite(centerY)) centerY = _parseFiniteNumber(rawGrid.apertureCy, 0);

    var cfg = Object.assign({}, opts.cfg || {});
    var gridN = Math.floor(_parseFiniteNumber(cfg.gridN, 64));
    if (!(gridN === 64 || gridN === 128 || gridN === 256)) gridN = 64;
    cfg.gridN = gridN;
    cfg.zernikeACD_mm = physicalELP;
    cfg.zernikeACDmm = physicalELP;
    if (opts.biometry) cfg.biometry = Object.assign({}, cfg.biometry || {}, opts.biometry);

    var modes = [
      { n: 2, m: -2, key: '2:-2', label: 'Z(2,-2)' },
      { n: 2, m:  2, key: '2:2',  label: 'Z(2,+2)' }
    ];
    var dCfg = {
      cfg: cfg,
      objective: 'far',
      metric: 'csfMtfa',
      vergA: 0,
      vergB: 0,
      vergStep: 0.25,
      threshold: 0,
      dofAnchorD: 0,
      pose: opts.iolPose || { decXmm: 0, decYmm: 0, rotDeg: 0, tiltXdeg: 0, tiltYdeg: 0 },
      propagationEnabled: true,
      propagationMethod: 'iol_plane_raybundle',
      // Explicit AItoric5 boundary: getCurrentCorneaResult().opl_um is the
      // historical ray-trace OPL array. The shared core converts it once to
      // clinical W=-OPL before the true-ray transport.
      sourceCorneaConvention: 'raytrace_opl_um',
      // R469: retain the R468 global bound while aligning posterior parsing.
      // The former 8-µm coefficient ceiling limited the labelled pure
      // cylinder to about 8.7 D.  That is unnecessarily restrictive for an
      // irregular/keratoconic cornea.  This is a numerical search boundary,
      // not an available-IOL catalogue limit; 24 µm leaves room for roughly
      // 26 D on the 6-mm optic and the reported cylinder remains physical.
      bound: Math.max(1, _parseFiniteNumber(opts.coefficientBound_um, 24)),
      budget: 0,
      coverageProbe: false
    };

    try {
      var domain = core.prepareDomain('toric ' + pupilMm.toFixed(2) + ' mm', pupilMm,
        { dx: centerX, dy: centerY }, dCfg, modes, 1);
      if (!domain || !domain.W0 || !domain.grid || !domain.basis) {
        return fail('aiolcustom_domain_preparation_failed');
      }

      var domains = [domain];
      var zero = new Float64Array(2);
      var baselineScore = core.scoreCandidate(domains, zero, dCfg, [0]);
      var lsq = core.lsqSeed(domains, modes, dCfg);
      var directCoeffs = lsq && lsq.seed ? Float64Array.from(lsq.seed) : zero;

      var OPTIC_R_MM = 3.0;
      var SQRT6_LOCAL = Math.sqrt(6);
      var RAD = Math.PI / 180;

      // Exact inverse of _implantCylinder() for the primary OSA pair.  The
      // shared core expresses the intrinsic phase-vector axis 90 degrees from
      // the clinical positive-cylinder/IOL-mark axis used by the toric UI.
      function coeffsForCylinderAxis(cylD, clinicalAxisDeg) {
        var C = Math.max(0, +cylD || 0);
        var aIntrinsic = _normAxis180((+clinicalAxisDeg || 0) - 90) * RAD;
        var magUm = C * OPTIC_R_MM * OPTIC_R_MM / (4 * SQRT6_LOCAL);
        return new Float64Array([
          magUm * Math.sin(2 * aIntrinsic),
          magUm * Math.cos(2 * aIntrinsic)
        ]);
      }

      function candidateFrom(coeffs, source, knownScore, requested) {
        var c = Float64Array.from(coeffs || zero);
        var scoreObj = Number.isFinite(+knownScore)
          ? { S: +knownScore }
          : core.scoreCandidate(domains, c, dCfg, [0]);
        var intrinsic = core.implantCylinder(modes, c);
        var audit = core.implantCylinderAudit(domains, modes, c, intrinsic);
        var row = audit && audit.primary;
        var implant = row && row.implant;
        // The clinical label belongs to the manufactured 6-mm pure-cylinder
        // phase screen.  The separate beam audit records what the transported
        // sub-aperture actually samples after pose/resampling.
        var cyl = intrinsic && Number.isFinite(+intrinsic.cylD)
          ? Math.abs(+intrinsic.cylD) : 0;
        var axis = intrinsic && Number.isFinite(+intrinsic.positiveCylinderAxisDeg)
          ? _normAxis180(+intrinsic.positiveCylinderAxisDeg + 90)
          : (requested && Number.isFinite(+requested.axis_deg)
            ? _normAxis180(+requested.axis_deg) : 0);
        if (!(cyl > 1e-10) && requested && Number.isFinite(+requested.axis_deg)) {
          axis = _normAxis180(+requested.axis_deg);
        }
        var score = scoreObj && Number.isFinite(+scoreObj.S) ? +scoreObj.S : -1;
        return {
          ok: score >= 0,
          source: source,
          coeffs: c,
          cyl_D: cyl,
          cyl_iol_D: cyl,
          cyl_corneal_equiv_D: NaN,
          cyl_plane: 'iol',
          plane_conversion_ratio: 1,
          axis_deg: axis,
          axis_positive_cylinder_deg: axis,
          axis_iol_mark_deg: axis,
          axis_high_power_meridian_deg: _normAxis180(axis + 90),
          cost_mean: 100 * score,
          cost_std: 0,
          cost_robust: 100 * score,
          cost_nominal: 100 * score,
          rank_cost: 100 * score,
          rank_mode: 'nominal',
          cost_source: 'AIOLcustom_shared_CSF_weighted_worst_meridian_MTFa',
          Strehl_mean: NaN,
          Strehl_std: 0,
          MTFa_mean: score,
          MTFa_std: 0,
          EE_mean: NaN,
          EE_std: 0,
          nMC_valid: 1,
          nMC_failed: 0,
          requested_cyl_D: requested && Number.isFinite(+requested.cyl_D)
            ? +requested.cyl_D : cyl,
          requested_axis_deg: requested && Number.isFinite(+requested.axis_deg)
            ? _normAxis180(+requested.axis_deg) : axis,
          sampled_beam_cyl_D: implant && Number.isFinite(+implant.cylD)
            ? Math.abs(+implant.cylD) : null,
          sampled_beam_axis_deg: implant && Number.isFinite(+implant.alignmentAxisDeg)
            ? _normAxis180(+implant.alignmentAxisDeg + 90) : null,
          cylinderAudit: audit
        };
      }

      var noToric = candidateFrom(zero, 'no_toric', baselineScore && baselineScore.S,
        { cyl_D: 0, axis_deg: 0 });
      var direct = candidateFrom(directCoeffs, 'direct_Z2_least_squares', NaN);

      // R474: a fixed-ELP endpoint is a continuation of the already validated
      // central solution. Use both that central optimum and the endpoint's own
      // direct-Z2 inverse as independent warm starts, then challenge the local
      // basins with a sparse deterministic whole-domain Halton net. The full
      // PSF/MTF metric and the final 0.01 D / 0.25° convergence grid are
      // unchanged; only the expensive broad discovery pass is shortened.
      var endpointWarmStart = opts.axialELPBoundRun === true;
      var endpointCentralC = Number.isFinite(+opts.seedCyl_D)
        ? Math.max(0, +opts.seedCyl_D) : direct.cyl_D;
      var endpointCentralA = Number.isFinite(+opts.seedAxis_deg)
        ? _normAxis180(+opts.seedAxis_deg) : direct.axis_deg;
      var endpointGrid = (opts.coarseGrid && typeof opts.coarseGrid === 'object')
        ? opts.coarseGrid : {};
      var coarseCylStep = Math.max(0.05, _parseFiniteNumber(
        endpointWarmStart ? endpointGrid.cyl_step : opts.pureZ2CoarseCylStep_D,
        endpointWarmStart ? 0.10 : 0.25));
      var coarseAxisStep = Math.max(0.5, _parseFiniteNumber(
        endpointWarmStart ? endpointGrid.axis_step_deg : opts.pureZ2CoarseAxisStep_deg,
        2.0));
      var maxPhysicalCylinder = 4 * SQRT6_LOCAL * dCfg.bound /
        (OPTIC_R_MM * OPTIC_R_MM);
      // Cover a deliberately wide manufactured-cylinder domain.  The direct
      // transported-Z2 solution remains a control point, never an anchor.
      var maxCyl = Math.max(20.0, Math.ceil((direct.cyl_D + 4.0) * 2) / 2);
      maxCyl = Math.min(maxPhysicalCylinder - 1e-6,
        _parseFiniteNumber(opts.pureZ2MaxCylinder_D, maxCyl));
      var fineCylHalf = Math.max(0.15, _parseFiniteNumber(
        endpointWarmStart && opts.fineGrid ? opts.fineGrid.cyl_half_window
          : opts.pureZ2FineCylHalfWindow_D,
        endpointWarmStart ? 0.30 : 0.75));
      var fineCylStep = Math.max(0.01, _parseFiniteNumber(
        endpointWarmStart && opts.fineGrid ? opts.fineGrid.cyl_step
          : opts.pureZ2FineCylStep_D, 0.05));
      var fineAxisHalf = Math.max(2, _parseFiniteNumber(
        endpointWarmStart && opts.fineGrid ? opts.fineGrid.axis_half_window
          : opts.pureZ2FineAxisHalfWindow_deg,
        endpointWarmStart ? 5.0 : 10.0));
      var fineAxisStep = Math.max(0.25, _parseFiniteNumber(
        endpointWarmStart && opts.fineGrid ? opts.fineGrid.axis_step
          : opts.pureZ2FineAxisStep_deg, 1.0));
      var nFineBasins = Math.max(1, Math.min(12,
        Math.floor(_parseFiniteNumber(opts.pureZ2FineBasins,
          endpointWarmStart ? 3 : 6))));
      var quasiMonteCarloSamples = Math.max(0, Math.min(8192,
        Math.floor(_parseFiniteNumber(opts.pureZ2QuasiMonteCarloSamples,
          endpointWarmStart ? 192 : 1024))));
      var ultraCylHalf = Math.max(0.05,
        _parseFiniteNumber(opts.pureZ2UltraCylHalfWindow_D, 0.10));
      var ultraCylStep = Math.max(0.005,
        _parseFiniteNumber(opts.pureZ2UltraCylStep_D, 0.01));
      var ultraAxisHalf = Math.max(0.5,
        _parseFiniteNumber(opts.pureZ2UltraAxisHalfWindow_deg, 1.5));
      var ultraAxisStep = Math.max(0.10,
        _parseFiniteNumber(opts.pureZ2UltraAxisStep_deg, 0.25));
      var nUltraBasins = Math.max(1, Math.min(8,
        Math.floor(_parseFiniteNumber(opts.pureZ2UltraBasins,
          endpointWarmStart ? 2 : 3))));

      function inclusiveValues(lo, hi, step) {
        var out = [];
        var n = Math.max(0, Math.floor((hi - lo) / step + 1e-9));
        for (var i = 0; i <= n; i++) out.push(+(lo + i * step).toFixed(6));
        if (!out.length || out[out.length - 1] < hi - 1e-7) out.push(+hi.toFixed(6));
        return out;
      }
      function pushUniqueNumber(out, value, circularAxis) {
        value = circularAxis ? _normAxis180(value) : +value;
        if (!Number.isFinite(value)) return;
        var duplicate = out.some(function (v) {
          return circularAxis ? _axisDistanceDeg(v, value) < 1e-7
            : Math.abs(v - value) < 1e-7;
        });
        if (!duplicate) out.push(+value.toFixed(6));
      }
      var coarseCylinders;
      var coarseAxes = [];
      var endpointLocalCMin = 0;
      var endpointLocalCMax = maxCyl;
      if (endpointWarmStart) {
        // Honour the requested local window while always containing both the
        // central recommendation and the endpoint's independently ray-traced
        // direct-Z2 control. Neither seed is allowed to dictate the winner.
        endpointLocalCMin = Math.max(0, Math.min(
          _parseFiniteNumber(endpointGrid.cyl_min, endpointCentralC - 0.75),
          endpointCentralC - 0.35, direct.cyl_D - 0.35));
        endpointLocalCMax = Math.min(maxCyl, Math.max(
          _parseFiniteNumber(endpointGrid.cyl_max, endpointCentralC + 0.75),
          endpointCentralC + 0.35, direct.cyl_D + 0.35));
        coarseCylinders = inclusiveValues(endpointLocalCMin, endpointLocalCMax, coarseCylStep);
        pushUniqueNumber(coarseCylinders, endpointCentralC, false);
        pushUniqueNumber(coarseCylinders, direct.cyl_D, false);
        coarseCylinders.sort(function (a, b) { return a - b; });
        var endpointAxisHalf = Math.max(coarseAxisStep,
          _parseFiniteNumber(endpointGrid.axis_half_window_deg, 10));
        [endpointCentralA, direct.axis_deg].forEach(function (centreAxis) {
          for (var daLocal = -endpointAxisHalf;
               daLocal <= endpointAxisHalf + 1e-9; daLocal += coarseAxisStep) {
            pushUniqueNumber(coarseAxes, centreAxis + daLocal, true);
          }
          pushUniqueNumber(coarseAxes, centreAxis, true);
        });
        coarseAxes.sort(function (a, b) { return a - b; });
      } else {
        coarseCylinders = inclusiveValues(0, maxCyl, coarseCylStep);
        for (var ca = 0; ca < 180 - 1e-9; ca += coarseAxisStep) {
          coarseAxes.push(+ca.toFixed(6));
        }
      }

      function reportProgress(pct, phase, evals) {
        if (typeof opts.onProgress !== 'function') return;
        try {
          opts.onProgress(Math.max(0, Math.min(100, pct)),
            'physical IOL-plane cylinder×axis ' + phase + ' · ' + evals + ' PSF/MTF evaluations');
        } catch (_) {}
      }
      function yieldUI() {
        return new Promise(function (resolve) { setTimeout(resolve, 0); });
      }

      var evals = 2; // no-toric reference + direct transported-Z2 control
      var coarseResults = [];
      var quasiMonteCarloResults = [];
      var fineResults = [];
      var ultraResults = [];
      var allByKey = Object.create(null);
      var allResults = [];
      function keyFor(C, A) {
        return (+C).toFixed(4) + '@' + _normAxis180(+A).toFixed(3);
      }
      function remember(row) {
        var key = keyFor(row.cyl_D, row.axis_deg);
        if (!allByKey[key]) {
          allByKey[key] = row;
          allResults.push(row);
        } else if (+row.rank_cost > +allByKey[key].rank_cost) {
          var old = allByKey[key];
          var idx = allResults.indexOf(old);
          if (idx >= 0) allResults[idx] = row;
          allByKey[key] = row;
        }
        return allByKey[key];
      }
      remember(noToric);
      remember(direct);
      var endpointCentralCandidate = null;
      if (endpointWarmStart) {
        endpointCentralCandidate = candidateFrom(
          coeffsForCylinderAxis(endpointCentralC, endpointCentralA),
          'axial_endpoint_central_warm_start', NaN,
          { cyl_D: endpointCentralC, axis_deg: endpointCentralA });
        evals++;
        remember(endpointCentralCandidate);
      }

      function physicallyCloserToDirect(a, b) {
        if (!b) return true;
        var dsA = Math.abs(a.cyl_D - direct.cyl_D)
          + _axisDistanceDeg(a.axis_deg, direct.axis_deg) / 90;
        var dsB = Math.abs(b.cyl_D - direct.cyl_D)
          + _axisDistanceDeg(b.axis_deg, direct.axis_deg) / 90;
        return dsA < dsB;
      }
      function isBetter(a, b) {
        if (!b) return true;
        var da = +a.rank_cost, db = +b.rank_cost;
        if (da > db + 1e-10) return true;
        if (Math.abs(da - db) <= 1e-10) return physicallyCloserToDirect(a, b);
        return false;
      }
      var best = null;

      // Global surface.  The zero-cylinder row is physically identical at
      // every axis; duplicate labelled rows are retained only so the polar
      // centre is rendered uniformly, without inventing data by interpolation.
      var coarseTotal = coarseAxes.length * coarseCylinders.length;
      var coarseDone = 0;
      for (var ia = 0; ia < coarseAxes.length; ia++) {
        var axisCoarse = coarseAxes[ia];
        for (var ic = 0; ic < coarseCylinders.length; ic++) {
          var cylCoarse = coarseCylinders[ic];
          var rowCoarse;
          if (cylCoarse < 1e-12) {
            rowCoarse = Object.assign({}, noToric, {
              source: 'global_surface', axis_deg: axisCoarse,
              axis_positive_cylinder_deg: axisCoarse,
              axis_iol_mark_deg: axisCoarse,
              axis_high_power_meridian_deg: _normAxis180(axisCoarse + 90),
              requested_axis_deg: axisCoarse
            });
          } else {
            var coeffCoarse = coeffsForCylinderAxis(cylCoarse, axisCoarse);
            rowCoarse = candidateFrom(coeffCoarse, 'global_surface', NaN,
              { cyl_D: cylCoarse, axis_deg: axisCoarse });
            evals++;
          }
          coarseResults.push(rowCoarse);
          remember(rowCoarse);
          if (isBetter(rowCoarse, best)) best = rowCoarse;
          coarseDone++;
          if ((coarseDone & 31) === 0) {
            reportProgress(45 * coarseDone / coarseTotal,
              endpointWarmStart ? 'endpoint dual-seed local surface' : 'global rectangular surface',
              evals);
            await yieldUI();
          }
        }
      }

      // Fail-safe boundary expansion.  Twenty dioptres is the ordinary wide
      // domain, not a claim that an optimum cannot exist beyond it.  If the
      // best rectangular-grid point touches the upper rim, extend the same
      // exact grid to the coefficient-space ceiling before running Halton or
      // any local refinement.  Thus a boundary hit can never masquerade as a
      // converged interior optimum.
      var initialMaxCyl = maxCyl;
      var adaptiveBoundaryExpansion = false;
      if (!endpointWarmStart && best
          && best.cyl_D >= maxCyl - Math.max(0.50, 2 * coarseCylStep)
          && maxCyl < maxPhysicalCylinder - coarseCylStep) {
        var expandedMax = Math.min(maxPhysicalCylinder - 1e-6,
          Math.max(maxCyl + 6.0, Math.ceil((best.cyl_D + 4.0) * 2) / 2));
        var extraCs = inclusiveValues(maxCyl + coarseCylStep, expandedMax, coarseCylStep);
        var extraTotal = Math.max(1, extraCs.length * coarseAxes.length);
        var extraDone = 0;
        for (var exa = 0; exa < coarseAxes.length; exa++) {
          var extraAxis = coarseAxes[exa];
          for (var exc = 0; exc < extraCs.length; exc++) {
            var extraC = extraCs[exc];
            var rowExtra = candidateFrom(coeffsForCylinderAxis(extraC, extraAxis),
              'global_surface_boundary_extension', NaN,
              { cyl_D: extraC, axis_deg: extraAxis });
            evals++;
            coarseResults.push(rowExtra);
            remember(rowExtra);
            if (isBetter(rowExtra, best)) best = rowExtra;
            extraDone++;
            if ((extraDone & 31) === 0) {
              reportProgress(45, 'automatic boundary extension', evals);
              await yieldUI();
            }
          }
        }
        coarseCylinders = coarseCylinders.concat(extraCs);
        maxCyl = expandedMax;
        adaptiveBoundaryExpansion = true;
      }

      // Independent deterministic low-discrepancy challenge of the complete
      // cylinder×axis domain.  A Halton (base 2,3) sequence gives the useful
      // coverage of a Monte-Carlo search without run-to-run randomness or
      // clusters/gaps.  Any better point becomes a basin seed below.
      function radicalInverse(index, base) {
        var x = 0, f = 1 / base, i = index;
        while (i > 0) {
          x += f * (i % base);
          i = Math.floor(i / base);
          f /= base;
        }
        return x;
      }
      for (var qp = 1; qp <= quasiMonteCarloSamples; qp++) {
        var qC = maxCyl * radicalInverse(qp, 2);
        var qA = 180 * radicalInverse(qp, 3);
        var rowQ = candidateFrom(coeffsForCylinderAxis(qC, qA),
          'global_halton_challenge', NaN, { cyl_D: qC, axis_deg: qA });
        evals++;
        quasiMonteCarloResults.push(rowQ);
        remember(rowQ);
        if (isBetter(rowQ, best)) best = rowQ;
        if ((qp & 31) === 0) {
          reportProgress(45 + 15 * qp / Math.max(1, quasiMonteCarloSamples),
            'global Halton challenge', evals);
          await yieldUI();
        }
      }

      // Refine the best distinct global basins.  The direct Z2 inverse is
      // included as a seed because it is the physical zero-residual reference,
      // while the optical metric remains free to move away from it.
      var sortedCoarse = coarseResults.concat(quasiMonteCarloResults)
        .filter(function (r) { return r.cyl_D > 0; })
        .slice().sort(function (a, b) { return b.rank_cost - a.rank_cost; });
      var basinSeeds = [];
      function offerSeed(row) {
        if (!row || !(row.cyl_D >= 0) || !Number.isFinite(+row.axis_deg)) return;
        for (var s = 0; s < basinSeeds.length; s++) {
          if (Math.abs(basinSeeds[s].cyl_D - row.cyl_D) < 0.30
              && _axisDistanceDeg(basinSeeds[s].axis_deg, row.axis_deg) < 5) return;
        }
        basinSeeds.push(row);
      }
      offerSeed(best);
      offerSeed(direct);
      offerSeed(endpointCentralCandidate);
      for (var sc = 0; sc < sortedCoarse.length && basinSeeds.length < nFineBasins; sc++) {
        offerSeed(sortedCoarse[sc]);
      }
      basinSeeds = basinSeeds.slice(0, nFineBasins);

      var finePerBasin = (Math.floor((2 * fineCylHalf) / fineCylStep) + 2)
        * (Math.floor((2 * fineAxisHalf) / fineAxisStep) + 2);
      var fineExpected = Math.max(1, finePerBasin * basinSeeds.length);
      var fineDone = 0;
      for (var bs = 0; bs < basinSeeds.length; bs++) {
        var seedRow = basinSeeds[bs];
        var cLo = Math.max(0, seedRow.cyl_D - fineCylHalf);
        var cHi = Math.min(maxCyl, seedRow.cyl_D + fineCylHalf);
        var fineCs = inclusiveValues(cLo, cHi, fineCylStep);
        for (var fc = 0; fc < fineCs.length; fc++) {
          for (var fa = -fineAxisHalf; fa <= fineAxisHalf + 1e-9; fa += fineAxisStep) {
            var fineAxis = _normAxis180(seedRow.axis_deg + fa);
            var fineC = fineCs[fc];
            var fineKey = keyFor(fineC, fineAxis);
            var rowFine = allByKey[fineKey];
            if (!rowFine) {
              rowFine = candidateFrom(coeffsForCylinderAxis(fineC, fineAxis),
                'fine_metric_refinement', NaN,
                { cyl_D: fineC, axis_deg: fineAxis });
              evals++;
              remember(rowFine);
            }
            fineResults.push(rowFine);
            if (isBetter(rowFine, best)) best = rowFine;
            fineDone++;
            if ((fineDone & 31) === 0) {
            reportProgress(60 + 30 * Math.min(1, fineDone / fineExpected),
                'multi-basin metric refinement', evals);
              await yieldUI();
            }
          }
        }
      }

      // Final sub-grid search in several independently discovered basins.
      // This is deliberately finer than any clinically selectable IOL step;
      // its role is numerical convergence and not false prescribing precision.
      var sortedAfterFine = allResults.filter(function (r) { return r.cyl_D > 0; })
        .slice().sort(function (a, b) { return b.rank_cost - a.rank_cost; });
      var ultraSeeds = [];
      function offerUltraSeed(row) {
        if (!row || !(row.cyl_D >= 0) || !Number.isFinite(+row.axis_deg)) return;
        for (var us = 0; us < ultraSeeds.length; us++) {
          if (Math.abs(ultraSeeds[us].cyl_D - row.cyl_D) < 0.12
              && _axisDistanceDeg(ultraSeeds[us].axis_deg, row.axis_deg) < 1.0) return;
        }
        ultraSeeds.push(row);
      }
      offerUltraSeed(best);
      for (var sr = 0; sr < sortedAfterFine.length && ultraSeeds.length < nUltraBasins; sr++) {
        offerUltraSeed(sortedAfterFine[sr]);
      }
      ultraSeeds = ultraSeeds.slice(0, nUltraBasins);
      var ultraPerBasin = (Math.floor((2 * ultraCylHalf) / ultraCylStep) + 2)
        * (Math.floor((2 * ultraAxisHalf) / ultraAxisStep) + 2);
      var ultraExpected = Math.max(1, ultraPerBasin * ultraSeeds.length);
      var ultraDone = 0;
      for (var ub = 0; ub < ultraSeeds.length; ub++) {
        var ultraSeed = ultraSeeds[ub];
        var uLo = Math.max(0, ultraSeed.cyl_D - ultraCylHalf);
        var uHi = Math.min(maxCyl, ultraSeed.cyl_D + ultraCylHalf);
        var ultraCs = inclusiveValues(uLo, uHi, ultraCylStep);
        for (var uc = 0; uc < ultraCs.length; uc++) {
          for (var ua = -ultraAxisHalf; ua <= ultraAxisHalf + 1e-9; ua += ultraAxisStep) {
            var ultraAxis = _normAxis180(ultraSeed.axis_deg + ua);
            var ultraC = ultraCs[uc];
            var ultraKey = keyFor(ultraC, ultraAxis);
            var rowUltra = allByKey[ultraKey];
            if (!rowUltra) {
              rowUltra = candidateFrom(coeffsForCylinderAxis(ultraC, ultraAxis),
                'ultra_metric_refinement', NaN,
                { cyl_D: ultraC, axis_deg: ultraAxis });
              evals++;
              remember(rowUltra);
            }
            ultraResults.push(rowUltra);
            if (isBetter(rowUltra, best)) best = rowUltra;
            ultraDone++;
            if ((ultraDone & 31) === 0) {
              reportProgress(90 + 10 * Math.min(1, ultraDone / ultraExpected),
                'ultra-fine convergence audit', evals);
              await yieldUI();
            }
          }
        }
      }
      reportProgress(100, 'complete', evals);
      if (!best || !(best.rank_cost >= 0)) return fail('exhaustive_metric_search_failed');

      function bestIn(rows) {
        var winner = null;
        for (var br = 0; br < rows.length; br++) {
          if (isBetter(rows[br], winner)) winner = rows[br];
        }
        return winner;
      }
      var gridBest = bestIn(coarseResults);
      var haltonBest = bestIn(quasiMonteCarloResults);
      var broadRefinementBest = bestIn(fineResults);
      var ultraBest = bestIn(ultraResults);
      var rankedAll = allResults.filter(function (r) { return r.cyl_D > 0; })
        .slice().sort(function (a, b) { return b.rank_cost - a.rank_cost; });
      var secondDistinct = null;
      for (var rd = 0; rd < rankedAll.length; rd++) {
        var contender = rankedAll[rd];
        // A neighbouring grid node on the same broad peak is not a competing
        // basin. Require a clinically/numerically meaningful separation.
        if (Math.abs(contender.cyl_D - best.cyl_D) >= 0.75
            || _axisDistanceDeg(contender.axis_deg, best.axis_deg) >= 8.0) {
          secondDistinct = contender;
          break;
        }
      }
      var convergenceAudit = {
        final_source: best.source,
        grid_best: gridBest ? { cyl_D: gridBest.cyl_D, axis_deg: gridBest.axis_deg,
          score: gridBest.rank_cost } : null,
        halton_best: haltonBest ? { cyl_D: haltonBest.cyl_D, axis_deg: haltonBest.axis_deg,
          score: haltonBest.rank_cost } : null,
        broad_refinement_best: broadRefinementBest ? {
          cyl_D: broadRefinementBest.cyl_D, axis_deg: broadRefinementBest.axis_deg,
          score: broadRefinementBest.rank_cost } : null,
        ultra_best: ultraBest ? { cyl_D: ultraBest.cyl_D, axis_deg: ultraBest.axis_deg,
          score: ultraBest.rank_cost } : null,
        second_distinct_basin: secondDistinct ? {
          cyl_D: secondDistinct.cyl_D, axis_deg: secondDistinct.axis_deg,
          score: secondDistinct.rank_cost,
          score_gap_percent: Math.abs(best.rank_cost) > 1e-12
            ? 100 * (best.rank_cost - secondDistinct.rank_cost) / Math.abs(best.rank_cost) : null
        } : null,
        boundary_margin_D: maxCyl - best.cyl_D,
        adaptive_boundary_expansion: adaptiveBoundaryExpansion,
        initial_max_cylinder_D: initialMaxCyl,
        final_max_cylinder_D: maxCyl,
        final_vs_broad_delta_D: broadRefinementBest
          ? best.cyl_D - broadRefinementBest.cyl_D : null,
        final_vs_broad_axis_delta_deg: broadRefinementBest
          ? _axisDistanceDeg(best.axis_deg, broadRefinementBest.axis_deg) : null
      };

      var tolCut = best.rank_cost * 0.98;
      var tolRows = allResults.filter(function (r) {
        return r.cyl_D > 0 && Number.isFinite(+r.rank_cost) && +r.rank_cost >= tolCut;
      });
      var tolAxes = tolRows.map(function (r) { return r.axis_deg; });
      var tolAxisBand = _circularAxisBand(tolAxes, best.axis_deg);
      var tolCyls = tolRows.map(function (r) { return r.cyl_D; });
      var toleranceBand = Object.assign({
        cost_fraction: 0.98,
        cyl_min: tolCyls.length ? Math.min.apply(Math, tolCyls) : best.cyl_D,
        cyl_max: tolCyls.length ? Math.max.apply(Math, tolCyls) : best.cyl_D
      }, tolAxisBand);
      toleranceBand.cyl_half = 0.5 * (toleranceBand.cyl_max - toleranceBand.cyl_min);

      var prop = domain.propInfo || {};
      var supportAudit = { maskSamples: 0, finiteWavefrontSamples: 0,
        nonFiniteInsideMask: 0, outsideInsideMask: 0,
        nonFiniteCoordinateInsideMask: 0,
        nonFiniteR2InsideMask: 0,
        nonFiniteBasisInsideMask: 0,
        nonFiniteZeroResidualInsideMask: 0,
        nonFiniteBestResidualInsideMask: 0 };
      var zeroResidualAudit = Float64Array.from(core.composeTotal(domain, zero));
      var bestResidualAudit = Float64Array.from(core.composeTotal(domain, best.coeffs));
      for (var sa = 0; sa < domain.N; sa++) {
        if (!domain.grid.mask[sa]) continue;
        supportAudit.maskSamples++;
        if (Number.isFinite(domain.W0[sa])) supportAudit.finiteWavefrontSamples++;
        else supportAudit.nonFiniteInsideMask++;
        if (domain.outside && domain.outside[sa]) supportAudit.outsideInsideMask++;
        if (!Number.isFinite(domain.grid.X[sa]) || !Number.isFinite(domain.grid.Y[sa])) {
          supportAudit.nonFiniteCoordinateInsideMask++;
        }
        if (!domain.buffers || !domain.buffers.r2
            || !Number.isFinite(domain.buffers.r2[sa])) {
          supportAudit.nonFiniteR2InsideMask++;
        }
        for (var sb = 0; sb < domain.basis.length; sb++) {
          if (!Number.isFinite(domain.basis[sb][sa])) {
            supportAudit.nonFiniteBasisInsideMask++;
          }
        }
        if (!Number.isFinite(zeroResidualAudit[sa])) supportAudit.nonFiniteZeroResidualInsideMask++;
        if (!Number.isFinite(bestResidualAudit[sa])) supportAudit.nonFiniteBestResidualInsideMask++;
      }
      if (typeof console !== 'undefined' && console.info) {
        console.info('[AIOLtoric5 R474] common optical support: ' + JSON.stringify(supportAudit));
      }
      var elapsed = ((typeof performance !== 'undefined' && performance.now)
        ? performance.now() : Date.now()) - started;

      return {
        ok: true,
        engine: 'R458_iol_plane_pure_z2',
        coreVersion: 'R474_absolute_posterior_global_multibasin_endpoint_warmstart_AIOLcustom_shared_core',
        workflow: endpointWarmStart
          ? 'Gatinel_ELP_true_ray_bundle_endpoint_local_dual_seed_global_guard_pure_Z2_full_PSF_MTF'
          : 'Gatinel_ELP_true_ray_bundle_global_grid_Halton_multibasin_pure_Z2_full_PSF_MTF',
        best: best,
        nominalBest: best,
        opticalBest: best,
        allCandidates: allResults,
        costSurfaceCandidates: coarseResults,
        searchSurface: {
          exactEvaluatedGrid: !endpointWarmStart,
          endpointWarmStart: endpointWarmStart,
          endpointDualSeed: endpointWarmStart,
          wholeDomainGuard: endpointWarmStart ? 'deterministic_Halton' : 'rectangular_plus_Halton',
          cylinder_min_D: endpointWarmStart ? endpointLocalCMin : 0,
          cylinder_max_D: endpointWarmStart ? endpointLocalCMax : maxCyl,
          cylinder_step_D: coarseCylStep,
          axis_min_deg: 0,
          axis_max_exclusive_deg: 180,
          axis_step_deg: coarseAxisStep,
          n_cylinders: coarseCylinders.length,
          n_axes: coarseAxes.length,
          fine_cylinder_step_D: fineCylStep,
          fine_axis_step_deg: fineAxisStep,
          fine_basins: basinSeeds.length,
          halton_samples: quasiMonteCarloSamples,
          ultra_cylinder_step_D: ultraCylStep,
          ultra_axis_step_deg: ultraAxisStep,
          ultra_basins: ultraSeeds.length,
          adaptive_boundary_expansion: adaptiveBoundaryExpansion,
          initial_cylinder_max_D: initialMaxCyl,
          metric: 'CSF_weighted_worst_meridian_MTFa_full_PSF',
          plane: 'Gatinel_optical_ELP_IOL_plane'
        },
        seed: {
          ok: !!(lsq && lsq.seed),
          cyl_D: direct.cyl_D,
          effective_pupil_cyl_D: direct.cyl_D,
          axis_positive_cylinder_deg: direct.axis_deg,
          axis_deg: direct.axis_deg,
          source: 'AIOLcustom_coupled_PTD_projected_least_squares',
          fit: lsq || null
        },
        toleranceBand: toleranceBand,
        recommendationMode: 'nominal',
        operativeCylinderPolicy: 'physical_iol_plane_pure_z2_rank_cost',
        metricWeights: { Strehl: 0, MTFa: 1, EE: 0 },
        referenceCandidates: { noToric: noToric, directZ2Fit: direct },
        beamMagnification: {
          ok: true, disabled: true, scale: 1, scaleAlongAxis: 1,
          scalePerpendicular: 1, effectiveCylinderScale: 1,
          cylinderMagnification: 1,
          method: 'AIOLcustom_aligned_basis_already_at_true_iol_plane'
        },
        astigmatismCalibration: {
          usesLegacyKPlaneConversion: false,
          prepropagatedAstigmatismRestored: false,
          method: 'none_shared_core_field_already_at_iol_plane'
        },
        propagation: {
          method: 'iol_plane_raybundle',
          activated: true,
          physicalELP_mm: physicalELP,
          optimizerInternalELP_mm: 0,
          R_iol_mm: domain.grid.R_mm,
          R_corneal_mm: prop.R_corneal_mm,
          shrinkage_pct: prop.shrinkage_pct,
          physicalAstigMagnification: prop.astigMagnification,
          transportModelVersion: prop.modelVersion,
          cylinderMagnification: 1,
          pureZ2Only: true,
          qApplied: false,
          baseIOLIncluded: false,
          alignedImplantSampling: domain.aligned === true
        },
        elpInfo: { E_mm: physicalELP, source: prop.ELPSource || 'Gatinel optical ELP' },
        warnings: best.cyl_D >= maxCyl - fineCylStep
          ? ['Optical optimum reached the maximum cylinder search boundary.'] : [],
        n_evaluations: evals,
        runtime_ms: elapsed,
        searchStrategy: endpointWarmStart
          ? 'axial_endpoint_dual_warm_start_local_plus_global_Halton_guard'
          : 'global_rectangular_plus_halton_multibasin_ultrafine_full_PSF_MTF',
        convergenceAudit: convergenceAudit,
        coarseResults: coarseResults,
        quasiMonteCarloResults: quasiMonteCarloResults,
        fineResults: fineResults,
        ultraResults: ultraResults,
        customCore: {
          internals: core,
          domain: domain,
          domains: domains,
          modes: modes,
          dCfg: dCfg,
          bestCoeffs: Float64Array.from(best.coeffs),
          directCoeffs: Float64Array.from(directCoeffs),
          zeroCoeffs: zero,
          centralCylinderD: best.cyl_D,
          centralAxisDeg: best.axis_deg,
          baselineScore: noToric.MTFa_mean,
          optimizedScore: best.MTFa_mean,
          supportAudit: supportAudit,
          cylinderAudit: best.cylinderAudit
        }
      };
    } catch (e) {
      return fail('aiolcustom_shared_core_exception', e && e.message ? e.message : String(e));
    }
  }

  // ── R458 — deprecated standalone implementation, retained only as an
  // auditable comparator. It is no longer exported or used clinically. ────
  //
  // This entry deliberately bypasses every historical plane-conversion,
  // clinical-vector, Q, base-IOL and Monte-Carlo branch above.  Its input is
  // already the measured corneal field transported by the true ray bundle to
  // the Gatinel optical ELP.  Its only two degrees of freedom are therefore
  // the coefficients of Z(2,-2) and Z(2,+2), parameterised for the UI as a
  // positive-cylinder magnitude and IOL-mark axis.
  //
  // The architecture is intentionally the toric restriction of AIOLcustom:
  //   transported cornea + candidate implant phase -> coupled PTD removal ->
  //   full PSF -> CSF-weighted worst-meridian MTF ranking.
  // No corneal keratometric cylinder is accepted by this function, even as a
  // seed.  The seed is fitted from the transported wavefront itself.
  async function _optimizeToricIOLPlanePureZ2R458DeprecatedAsync(userOpts) {
    var opts = userOpts || {};
    var started = (typeof performance !== 'undefined' && performance.now)
      ? performance.now() : Date.now();
    function fail(reason) {
      return { ok: false, reason: reason, engine: 'R458_iol_plane_pure_z2' };
    }
    if (typeof window === 'undefined' || !window.toricSynthZernike
        || typeof window.toricSynthZernike.synthesizeToricIOL_OPD !== 'function') {
      return fail('toric_synthesizer_unavailable');
    }
    var grid = opts.grid || {};
    var W0 = opts.corneaOPD;
    if (!W0 || !grid.X || !grid.Y || !grid.mask || W0.length !== grid.X.length) {
      return fail('missing_transported_iol_plane_field');
    }
    if (Math.abs(_parseFiniteNumber(opts.ELP_mm, NaN)) > 1e-12) {
      return fail('nonzero_internal_elp_would_double_propagate');
    }
    if (opts.corneaOPDPrePropagatedToIOLPlane !== true
        || opts.disableIOLBeamScaling !== true
        || opts.disablePrepropagatedZ2Restore !== true
        || opts.pureZ2Only !== true) {
      return fail('physical_pure_z2_contract_incomplete');
    }
    if (opts.enableKPlaneConversionCalibration === true
        || opts.calibrateAstigmatismToIOLPlaneViaK === true
        || opts.beamScalingELP_mm != null
        || opts.planeConversionELP_mm != null
        || opts.iolBaseOPD || opts.iolBaseProvider || opts.corneaAstig) {
      return fail('forbidden_q_base_or_clinical_anchor_on_pure_z2_path');
    }
    var physicalELP = _parseFiniteNumber(opts.physicalELP_mm, NaN);
    if (!Number.isFinite(physicalELP) || physicalELP <= 0 || physicalELP > 20) {
      return fail('missing_physical_gatinel_elp');
    }
    var R = _parseFiniteNumber(opts.R_iol_mm, NaN);
    if (!Number.isFinite(R) || R <= 0) return fail('missing_iol_plane_beam_radius');

    // A fresh evaluator is built for every central/endpoint call so its cached
    // FFT support always matches the transported mask and beam radius.
    var evaluator = opts.evaluator;
    if (opts.realisticEvaluatorCfg && typeof window !== 'undefined'
        && window.toricEvaluatorFull
        && typeof window.toricEvaluatorFull.makeOpticalEvaluator === 'function') {
      evaluator = window.toricEvaluatorFull.makeOpticalEvaluator(opts.realisticEvaluatorCfg);
    }
    if (typeof evaluator !== 'function') return fail('astigmatism_sensitive_evaluator_unavailable');

    // Match AIOLcustom's default far-vision objective exactly: the
    // CSF-weighted area of the WORST MTF meridian. Strehl and EE remain
    // reported as safety diagnostics but do not dilute the astigmatism-
    // sensitive selector.
    var weights = opts.metricWeights || { Strehl: 0, MTFa: 1, EE: 0 };
    var seedFit = estimatePositiveCylinderFromOPD(W0, grid, {
      astigFitMaxOrder: Number.isFinite(+opts.astigFitMaxOrder) ? +opts.astigFitMaxOrder : 4
    });
    // The physical engine always derives its search origin from the transported
    // field itself.  In particular, axial-ELP endpoint runs must not inherit
    // the nominal recommendation as a hidden anchor: each fixed ELP has its
    // own ray-traced Z2 vector. External seedCyl/seedAxis values are therefore
    // intentionally ignored on this path.
    var seedC = seedFit && seedFit.ok && Number.isFinite(+seedFit.cyl_D)
      ? Math.max(0, +seedFit.cyl_D) : 0;
    var seedA = seedFit && seedFit.ok && Number.isFinite(+seedFit.axis_positive_cylinder_deg)
      ? _normAxis180(+seedFit.axis_positive_cylinder_deg) : 0;

    var coarseCfg = Object.assign({
      cyl_min: 0, cyl_max: Math.max(7, Math.ceil((seedC + 1) * 2) / 2), cyl_step: 0.25,
      axis_full_search: true, axis_half_window_deg: 90, axis_step_deg: 5
    }, opts.coarseGrid || {});
    var fineCfg = Object.assign({
      cyl_half_window: 0.35, cyl_step: 0.05,
      axis_half_window: 6, axis_step: 1
    }, opts.fineGrid || {});
    var cMin = Math.max(0, _parseFiniteNumber(coarseCfg.cyl_min, 0));
    var cMax = Math.max(cMin, _parseFiniteNumber(coarseCfg.cyl_max, Math.max(7, seedC + 1)));
    var cStep = Math.max(0.01, _parseFiniteNumber(coarseCfg.cyl_step, 0.25));
    var aStep = Math.max(0.25, _parseFiniteNumber(coarseCfg.axis_step_deg, 5));
    var seen = Object.create(null), all = [], nEvaluated = 0;

    function key(c, a) {
      return (+c).toFixed(4) + '@' + _normAxis180(a).toFixed(4);
    }
    function finiteMetrics(m) {
      return m && (Number.isFinite(+m.Strehl) || Number.isFinite(+m.MTFa)
        || Number.isFinite(+m.EE_20um));
    }
    function evaluate(cyl, axis) {
      cyl = Math.max(0, +cyl); axis = _normAxis180(axis);
      var k = key(cyl, axis);
      if (seen[k]) return seen[k];
      var toricOPD;
      try {
        toricOPD = window.toricSynthZernike.synthesizeToricIOL_OPD({
          cyl_D: cyl, axis_deg: axis,
          axisConvention: 'positive_cylinder',
          cylinderConvention: 'positive_cylinder',
          R_iol_mm: R,
          X: grid.X, Y: grid.Y, mask: grid.mask,
          inputCoordinateScale: 1,
          inputScaleAlongAxis: 1,
          inputScalePerpendicular: 1,
          inputCoordinateCenterX_mm: 0,
          inputCoordinateCenterY_mm: 0,
          decentre_dx_mm: 0, decentre_dy_mm: 0,
          tilt_theta_deg: 0, tilt_phi_deg: 0
        });
      } catch (_) { return null; }
      var total = _combineWavefronts(W0, null, toricOPD, W0.length);
      var m;
      try {
        m = evaluator(total, grid, opts.cfg || {}, {
          cyl_D: cyl, cyl_iol_D: cyl, cyl_plane: 'iol',
          axis_deg: axis, axis_positive_cylinder_deg: axis,
          axis_iol_mark_deg: axis, axis_high_power_meridian_deg: _normAxis180(axis + 90),
          physicalELP_mm: physicalELP,
          correctiveModes: ['Z(2,-2)', 'Z(2,+2)']
        });
      } catch (_) { return null; }
      if (!finiteMetrics(m)) return null;
      var cost = composeMetric(m, weights);
      var out = {
        ok: true,
        cyl_D: cyl, cyl_iol_D: cyl, cyl_corneal_equiv_D: NaN,
        cyl_plane: 'iol', plane_conversion_ratio: 1,
        beamTransform: { ok: true, disabled: true, scale: 1,
          effectiveCylinderScale: 1, cylinderMagnification: 1,
          method: 'already_at_true_iol_plane' },
        axis_deg: axis, axis_positive_cylinder_deg: axis,
        axis_iol_mark_deg: axis,
        axis_high_power_meridian_deg: _normAxis180(axis + 90),
        cost_mean: cost, cost_std: 0, cost_robust: cost,
        cost_nominal: cost, rank_cost: cost, rank_mode: 'nominal',
        nominal_sample_index: 0, cost_source: 'csf_weighted_worst_meridian_mtfa',
        mixed_R_score_ignored: false, R_score_samples: 0,
        Strehl_mean: Number.isFinite(+m.Strehl) ? +m.Strehl : NaN, Strehl_std: 0,
        MTFa_mean: Number.isFinite(+m.MTFa) ? +m.MTFa : NaN, MTFa_std: 0,
        EE_mean: Number.isFinite(+m.EE_20um) ? +m.EE_20um : NaN, EE_std: 0,
        R_score_mean: NaN, R_score_std: NaN,
        nMC_valid: 1, nMC_failed: 0
      };
      seen[k] = out; all.push(out); nEvaluated++;
      return out;
    }
    function sortedUniqueSeeds(candidates, nSeeds) {
      var sorted = candidates.slice().sort(function (a, b) { return b.rank_cost - a.rank_cost; });
      var selected = [];
      for (var i = 0; i < sorted.length && selected.length < nSeeds; i++) {
        var cand = sorted[i];
        var overlaps = selected.some(function (s) {
          return Math.abs(s.cyl_D - cand.cyl_D) < 0.35
            && _axisDistanceDeg(s.axis_deg, cand.axis_deg) < 5;
        });
        if (!overlaps) selected.push(cand);
      }
      return selected.length ? selected : sorted.slice(0, nSeeds);
    }
    async function maybeYield(done, total, label) {
      if (typeof opts.onProgress === 'function') {
        try { opts.onProgress(total > 0 ? 100 * done / total : 0, label); } catch (_) {}
      }
      await new Promise(function (resolve) { setTimeout(resolve, 0); });
    }

    var coarseCyl = [];
    for (var c = cMin; c <= cMax + 1e-9; c += cStep) coarseCyl.push(Math.min(c, cMax));
    if (coarseCyl.every(function (v) { return Math.abs(v - seedC) > 1e-6; })) coarseCyl.push(seedC);
    var coarseAxes = [];
    if (coarseCfg.axis_full_search !== false) {
      for (var a = 0; a < 180 - 1e-9; a += aStep) coarseAxes.push(a);
    } else {
      var ah = Math.max(aStep, _parseFiniteNumber(coarseCfg.axis_half_window_deg, 20));
      for (var da = -ah; da <= ah + 1e-9; da += aStep) coarseAxes.push(_normAxis180(seedA + da));
    }
    var coarseTotal = coarseCyl.length * coarseAxes.length, coarseDone = 0;
    for (var ci = 0; ci < coarseCyl.length; ci++) {
      for (var ai = 0; ai < coarseAxes.length; ai++) {
        evaluate(coarseCyl[ci], coarseAxes[ai]); coarseDone++;
      }
      if (ci % 2 === 1) await maybeYield(coarseDone, coarseTotal, 'physical IOL-plane coarse Z2 search');
    }
    if (!all.length) return fail('all_physical_candidates_failed');

    var fineSeeds = sortedUniqueSeeds(all, Math.max(1, Math.floor(_parseFiniteNumber(opts.nFineSeeds, 5))));
    var fhC = Math.max(0.05, _parseFiniteNumber(fineCfg.cyl_half_window, 0.35));
    var fsC = Math.max(0.01, _parseFiniteNumber(fineCfg.cyl_step, 0.05));
    var fhA = Math.max(1, _parseFiniteNumber(fineCfg.axis_half_window, 6));
    var fsA = Math.max(0.25, _parseFiniteNumber(fineCfg.axis_step, 1));
    var fineTotal = fineSeeds.length * (Math.floor(2 * fhC / fsC) + 1)
      * (Math.floor(2 * fhA / fsA) + 1), fineDone = 0;
    for (var si = 0; si < fineSeeds.length; si++) {
      var s = fineSeeds[si];
      for (var dc = -fhC; dc <= fhC + 1e-9; dc += fsC) {
        var fc = Math.max(0, s.cyl_D + dc);
        for (var dax = -fhA; dax <= fhA + 1e-9; dax += fsA) {
          evaluate(fc, s.axis_deg + dax); fineDone++;
        }
      }
      await maybeYield(fineDone, fineTotal, 'physical IOL-plane fine Z2 search');
    }

    // Exact physical references, evaluated even when they do not coincide with
    // a coarse axis sample. They are diagnostics only and never anchors.
    var noToricCandidate = evaluate(0, 0);
    var fittedZ2Candidate = evaluate(seedC, seedA);
    all.sort(function (a, b) { return b.rank_cost - a.rank_cost; });
    var best = all[0];
    var threshold = best.rank_cost * 0.95;
    var near = all.filter(function (x) { return x.rank_cost >= threshold; });
    var bandCMin = best.cyl_D, bandCMax = best.cyl_D, bandAxes = [];
    for (var ni = 0; ni < near.length; ni++) {
      bandCMin = Math.min(bandCMin, near[ni].cyl_D);
      bandCMax = Math.max(bandCMax, near[ni].cyl_D);
      bandAxes.push(near[ni].axis_deg);
    }
    var axisBand = _circularAxisBand(bandAxes, best.axis_deg);
    var elapsed = ((typeof performance !== 'undefined' && performance.now)
      ? performance.now() : Date.now()) - started;
    if (typeof opts.onProgress === 'function') {
      try { opts.onProgress(100, 'physical IOL-plane pure-Z2 optimum'); } catch (_) {}
    }
    return {
      ok: true,
      engine: 'R458_iol_plane_pure_z2',
      workflow: 'Gatinel_ELP_true_ray_bundle_pure_Z2',
      best: best, nominalBest: best, opticalBest: best,
      allCandidates: all,
      seed: {
        ok: !!(seedFit && seedFit.ok), cyl_D: seedC,
        effective_pupil_cyl_D: seedC,
        axis_positive_cylinder_deg: seedA,
        axis_deg: seedA,
        source: 'least_squares_Z2_fit_of_transported_iol_plane_field',
        fit: seedFit || null
      },
      toleranceBand: {
        cost_fraction: 0.95,
        cyl_min: bandCMin, cyl_max: bandCMax,
        cyl_half: Math.max(best.cyl_D - bandCMin, bandCMax - best.cyl_D),
        axis_half: axisBand.axis_half,
        axis_wrap: axisBand.axis_wrap,
        axis_min: axisBand.axis_min,
        axis_max: axisBand.axis_max
      },
      recommendationMode: 'nominal',
      operativeCylinderPolicy: 'physical_iol_plane_pure_z2_rank_cost',
      metricWeights: weights,
      referenceCandidates: {
        noToric: noToricCandidate,
        directZ2Fit: fittedZ2Candidate
      },
      beamMagnification: {
        ok: true, disabled: true, scale: 1, scaleAlongAxis: 1,
        scalePerpendicular: 1, effectiveCylinderScale: 1,
        cylinderMagnification: 1, method: 'already_at_true_iol_plane'
      },
      astigmatismCalibration: {
        usesLegacyKPlaneConversion: false,
        prepropagatedAstigmatismRestored: false,
        method: 'none_field_already_at_iol_plane'
      },
      propagation: {
        method: 'iol_plane_raybundle', activated: true,
        physicalELP_mm: physicalELP, optimizerInternalELP_mm: 0,
        R_iol_mm: R, R_corneal_mm: opts.propagationInfo && opts.propagationInfo.R_corneal_mm,
        shrinkage_pct: opts.propagationInfo && opts.propagationInfo.shrinkage_pct,
        physicalAstigMagnification: opts.propagationInfo && opts.propagationInfo.physicalAstigMagnification,
        transportModelVersion: opts.propagationInfo && opts.propagationInfo.modelVersion,
        cylinderMagnification: 1,
        pureZ2Only: true, qApplied: false, baseIOLIncluded: false
      },
      elpInfo: { E_mm: physicalELP, source: opts.propagationInfo && opts.propagationInfo.ELPSource },
      warnings: [],
      n_evaluations: nEvaluated,
      runtime_ms: elapsed,
      searchStrategy: 'dedicated_physical_coarse_fine_Z2'
    };
  }

  // ── Exports ──────────────────────────────────────────────────────
  if (typeof window !== 'undefined') {
    window.toricOptimizer = {
      optimizeToric: optimizeToric,
      optimizeToricAsync: optimizeToricAsync,
      optimizeToricIOLPlanePureZ2Async: optimizeToricIOLPlanePureZ2Async,
      optimizeToricIOLPlaneShadow: optimizeToricIOLPlaneShadow,
      composeMetric: composeMetric,
      propagateCorneaOPDToIOLPlane: propagateCorneaOPDToIOLPlane,
      propagateCorneaOPDFull: propagateCorneaOPDFull,
      estimatePositiveCylinderFromOPD: estimatePositiveCylinderFromOPD,
      resolveAstigmatismConvention: _resolveAstigmatismConvention,
      normaliseK1K2Biometry: normaliseK1K2Biometry,
      cornealOPDCoeffsForPositiveCylinder: _cornealOPDCoeffsForPositiveCylinder,
      diagnoseAstigmatismAxisConventions: diagnoseAstigmatismAxisConventions,
      applyAstigmatismAxisTransform: applyAstigmatismAxisTransform,
      selfTest: selfTest,
      _defaults: {
        DEFAULT_MC_SAMPLES: DEFAULT_MC_SAMPLES,
        DEFAULT_SIGMAS: DEFAULT_SIGMAS,
        DEFAULT_COARSE: DEFAULT_COARSE,
        DEFAULT_FINE: DEFAULT_FINE,
        DEFAULT_ASTIG_FIT_MAX_ORDER: DEFAULT_ASTIG_FIT_MAX_ORDER,
        DEFAULT_FINE_SEEDS: DEFAULT_FINE_SEEDS,
        DEFAULT_RECOMMENDATION_MODE: DEFAULT_RECOMMENDATION_MODE,
        DEFAULT_SEARCH_STRATEGY: DEFAULT_SEARCH_STRATEGY,
        DEFAULT_SEEDED_FINE: DEFAULT_SEEDED_FINE
      }
    };
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      optimizeToric: optimizeToric,
      optimizeToricAsync: optimizeToricAsync,
      optimizeToricIOLPlanePureZ2Async: optimizeToricIOLPlanePureZ2Async,
      optimizeToricIOLPlaneShadow: optimizeToricIOLPlaneShadow,
      composeMetric: composeMetric,
      propagateCorneaOPDToIOLPlane: propagateCorneaOPDToIOLPlane,
      estimatePositiveCylinderFromOPD: estimatePositiveCylinderFromOPD,
      resolveAstigmatismConvention: _resolveAstigmatismConvention,
      normaliseK1K2Biometry: normaliseK1K2Biometry,
      cornealOPDCoeffsForPositiveCylinder: _cornealOPDCoeffsForPositiveCylinder,
      diagnoseAstigmatismAxisConventions: diagnoseAstigmatismAxisConventions,
      applyAstigmatismAxisTransform: applyAstigmatismAxisTransform,
      selfTest: selfTest
    };
  }
})();
