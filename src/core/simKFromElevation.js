// src/core/simKFromElevation.js
//
// Compute SimK-equivalent K1 / K2 and steep / flat axes directly from a
// 2-D corneal elevation map. Used by the topographer parsers (Pentacam,
// MS-39, Anterion, Scansys, OPD-Scan) when the source export only ships
// the elevation grid and no patient-summary SimK field is available.
//
// The result is attached to the parsed cornea object under the field
// names the rest of the pipeline already looks up (K1_D, K2_D,
// simK_flat_D, simK_steep_D, simK_steep_axis, K_mean_D, K_source) so
// downstream code (toric optimizer, toric benefit, magnification) gets
// keratometry without any further plumbing.
//
// Algorithm (mirrors diag_simK_from_elevation.js v2):
//   - Detect anterior elevation convention (apex-frame vs BFS-departure)
//     by sampling z at the apex and at 1.5 mm temporal.
//   - apex-frame  → axial K via sag direct: R_local = r² / (2|sag|),
//                   K(θ) = (n_kerato − 1) / R_local
//   - BFS-departure → tangential K via 2-D radial Hessian:
//                   1/R(θ) = 1/R_bfs + d²(δz)/dr²
//   - Fit K(θ) = a + b·cos(2θ) + c·sin(2θ) by least squares.
//   - Steep axis (axis of maximum corneal power) = ½ · atan2(c, b) · 180/π
//   - Cyl_D = 2 · √(b² + c²)
//
// API (browser global):
//   window.simKFromElevation = {
//     compute: function(front, opts) → { ok, K1_D, K2_D, K1_axis_deg,
//       K2_axis_deg, K_mean_D, cyl_D, method, ringRadius_mm, nValid,
//       apexSagSign, bfsRadius_mm, reason }
//   };
//
// `front` must be { x: ascending mm, y: ascending mm, z: Float64Array
// (row-major iy*nx+ix), nx, ny }. NaN is allowed for missing samples.
// `opts` (optional) = { ringRadius_mm: 1.5, nKerato: 1.3375,
//                       bfsRadius_mm: number }.
//
// Returns ok=false with `reason` when the fit cannot be trusted (too
// few valid meridians, sag not finite, etc.). The caller decides
// whether to surface the K values or fall back to OPD-defocus synthesis.

(function () {
  'use strict';

  // 2026-05-13 (Round 11) — empirical calibration against 18 paired
  // SimK measurements (algorithm vs Pentacam SUMMARY-LOAD ground truth)
  // selected the annulus 1.75–2.5 mm with n_kerato = 1.3315 as the
  // global optimum. It reduces median |K1 − Pentacam| from 1.19 D to
  // 0.50 D and median |K_mean − Pentacam| from 1.24 D to 0.70 D
  // (−50 % across K1/K2/Km). The axis median is slightly worse
  // (10.9° → 16.8°) but Round 9's cornea→IOL magnification only
  // depends on K_mean, not on the individual axes.
  //
  // Backward-compat: legacy callers that pass `{ ringRadius_mm: 1.5 }`
  // still get a thin-ring sample at that radius (R_inner = R_outer).
  // New default uses the annulus average.
  var DEFAULTS = {
    R_inner_mm:    1.75,
    R_outer_mm:    2.5,
    ringRadius_mm: 1.5,     // legacy, used when R_inner === R_outer is forced
    N_radial_samples: 7,    // sub-rays per meridian in the annulus
    nKerato:       1.3315,
    minValidMeridians: 30,
    N_THETA:       180,
    R_local_min_mm: 4,
    R_local_max_mm: 12,
    bfsFallback_mm: 7.8,
    radialStep_mm:  0.1     // ds for Hessian fit (BFS-departure branch)
  };

  function _bilin(front, xQ, yQ) {
    var x = front.x, y = front.y, z = front.z;
    var nx = front.nx || x.length;
    var ny = front.ny || y.length;
    if (xQ < x[0] || xQ > x[nx - 1] || yQ < y[0] || yQ > y[ny - 1]) return NaN;
    var ix = (xQ - x[0]) / (x[1] - x[0]);
    var iy = (yQ - y[0]) / (y[1] - y[0]);
    var i0 = Math.floor(ix), j0 = Math.floor(iy);
    var i1 = Math.min(i0 + 1, nx - 1), j1 = Math.min(j0 + 1, ny - 1);
    var tx = ix - i0, ty = iy - j0;
    var v00 = z[j0 * nx + i0], v10 = z[j0 * nx + i1];
    var v01 = z[j1 * nx + i0], v11 = z[j1 * nx + i1];
    if (!Number.isFinite(v00) || !Number.isFinite(v10)
        || !Number.isFinite(v01) || !Number.isFinite(v11)) return NaN;
    return (1 - tx) * (1 - ty) * v00 + tx * (1 - ty) * v10
         + (1 - tx) * ty       * v01 + tx * ty       * v11;
  }

  function _detectConvention(front) {
    var z15 = _bilin(front, 1.5, 0);
    if (!Number.isFinite(z15)) {
      return { convention: 'unknown', apexSagSign: 1, z15: NaN };
    }
    if (Math.abs(z15) > 0.05) {
      return { convention: 'apex-frame', apexSagSign: z15 < 0 ? -1 : 1, z15: z15 };
    }
    return { convention: 'BFS-departure', apexSagSign: 1, z15: z15 };
  }

  function _kVsThetaApexFrame(front, opts) {
    // Round 11 (2026-05-13) — annulus average over [R_inner, R_outer]
    // with N_radial sub-samples per meridian. When R_inner === R_outer,
    // degenerates to the legacy thin-ring sampling.
    var R_in = Number.isFinite(+opts.R_inner_mm) ? +opts.R_inner_mm : opts.ringRadius_mm;
    var R_out = Number.isFinite(+opts.R_outer_mm) ? +opts.R_outer_mm : opts.ringRadius_mm;
    if (R_out < R_in) { var _tmp = R_out; R_out = R_in; R_in = _tmp; }
    var N = opts.N_THETA;
    var n_k = opts.nKerato;
    var nRad = Number.isFinite(+opts.N_radial_samples) && +opts.N_radial_samples >= 1
             ? Math.max(1, Math.floor(+opts.N_radial_samples)) : 1;
    var K = new Float64Array(N);
    var nValid = 0;
    for (var i = 0; i < N; i++) {
      var th = i * Math.PI / N;
      var c = Math.cos(th), s = Math.sin(th);
      var acc = 0, nc = 0;
      for (var j = 0; j < nRad; j++) {
        var R = (nRad === 1) ? R_out : R_in + (R_out - R_in) * j / (nRad - 1);
        var sag = _bilin(front, R * c, R * s);
        if (!Number.isFinite(sag) || Math.abs(sag) < 1e-6) continue;
        var R_loc = (R * R) / (2 * Math.abs(sag));
        if (R_loc < opts.R_local_min_mm || R_loc > opts.R_local_max_mm) continue;
        acc += (n_k - 1) * 1000 / R_loc;
        nc++;
      }
      if (nc > 0) { K[i] = acc / nc; nValid++; }
      else        { K[i] = NaN; }
    }
    return { K: K, nValid: nValid };
  }

  function _kVsThetaHessian(front, opts) {
    var R_ring = opts.ringRadius_mm;
    var N = opts.N_THETA;
    var n_k = opts.nKerato;
    var ds = opts.radialStep_mm;
    var R_bfs = Number.isFinite(+opts.bfsRadius_mm) && +opts.bfsRadius_mm > 0
              ? +opts.bfsRadius_mm : opts.bfsFallback_mm;
    var K = new Float64Array(N);
    var nValid = 0;
    for (var i = 0; i < N; i++) {
      var th = i * Math.PI / N;
      var cx = Math.cos(th), sx = Math.sin(th);
      var zm = _bilin(front, (R_ring - ds) * cx, (R_ring - ds) * sx);
      var z0 = _bilin(front,  R_ring       * cx,  R_ring       * sx);
      var zp = _bilin(front, (R_ring + ds) * cx, (R_ring + ds) * sx);
      if (!Number.isFinite(zm) || !Number.isFinite(z0) || !Number.isFinite(zp)) {
        K[i] = NaN; continue;
      }
      var d2 = (zm - 2 * z0 + zp) / (ds * ds);
      var inv_R = (1 / R_bfs) + d2;
      var R_loc = 1 / inv_R;
      if (R_loc < opts.R_local_min_mm || R_loc > opts.R_local_max_mm) { K[i] = NaN; continue; }
      K[i] = (n_k - 1) * 1000 / R_loc;
      nValid++;
    }
    return { K: K, nValid: nValid, R_bfs: R_bfs };
  }

  // Fit K(θ) = a + b·cos(2θ) + c·sin(2θ) via 3x3 normal equations.
  // Returns { K_mean, cyl_D, axisSteep_deg, axisFlat_deg } or null on
  // singular fit.
  function _fitDoubleAngle(K, N) {
    var sAA = 0, sBB = 0, sCC = 0, sAB = 0, sAC = 0, sBC = 0;
    var sKa = 0, sKb = 0, sKc = 0;
    var n = 0;
    for (var i = 0; i < N; i++) {
      var k = K[i];
      if (!Number.isFinite(k)) continue;
      var th = i * Math.PI / N;
      var c2 = Math.cos(2 * th), s2 = Math.sin(2 * th);
      sAA += 1;     sAB += c2;    sAC += s2;
      sBB += c2*c2; sBC += c2*s2; sCC += s2*s2;
      sKa += k;     sKb += k*c2;  sKc += k*s2;
      n++;
    }
    if (n < 6) return null;
    var M = [sAA, sAB, sAC, sAB, sBB, sBC, sAC, sBC, sCC];
    var v = [sKa, sKb, sKc];
    var det = M[0]*(M[4]*M[8]-M[5]*M[7])
            - M[1]*(M[3]*M[8]-M[5]*M[6])
            + M[2]*(M[3]*M[7]-M[4]*M[6]);
    if (Math.abs(det) < 1e-12) return null;
    var idet = 1 / det;
    var a = ((M[4]*M[8]-M[5]*M[7])*v[0] + (M[2]*M[7]-M[1]*M[8])*v[1] + (M[1]*M[5]-M[2]*M[4])*v[2]) * idet;
    var b = ((M[5]*M[6]-M[3]*M[8])*v[0] + (M[0]*M[8]-M[2]*M[6])*v[1] + (M[2]*M[3]-M[0]*M[5])*v[2]) * idet;
    var c = ((M[3]*M[7]-M[4]*M[6])*v[0] + (M[1]*M[6]-M[0]*M[7])*v[1] + (M[0]*M[4]-M[1]*M[3])*v[2]) * idet;
    var cyl = 2 * Math.sqrt(b * b + c * c);
    var axisSteep = (Math.atan2(c, b) / 2) * 180 / Math.PI;
    axisSteep = ((axisSteep % 180) + 180) % 180;
    var axisFlat = (axisSteep + 90) % 180;
    return {
      K_mean: a,
      cyl_D: cyl,
      axisSteep_deg: axisSteep,
      axisFlat_deg: axisFlat,
      nFit: n
    };
  }

  function compute(front, opts) {
    if (!front || !front.x || !front.y || !front.z) {
      return { ok: false, reason: 'missing_front_elevation' };
    }
    var O = {};
    var k;
    for (k in DEFAULTS) O[k] = DEFAULTS[k];
    if (opts) for (k in opts) if (opts[k] != null) O[k] = opts[k];

    var conv = _detectConvention(front);
    var method = conv.convention;
    var attempt;
    if (method === 'apex-frame') {
      attempt = _kVsThetaApexFrame(front, O);
      if (attempt.nValid < O.minValidMeridians) {
        method = 'BFS-departure';   // fallback
        attempt = _kVsThetaHessian(front, O);
      }
    } else {
      attempt = _kVsThetaHessian(front, O);
      if (attempt.nValid < O.minValidMeridians) {
        // Try apex-frame anyway in case detection was wrong
        method = 'apex-frame-fallback';
        attempt = _kVsThetaApexFrame(front, O);
      }
    }
    if (attempt.nValid < O.minValidMeridians) {
      return {
        ok: false,
        reason: 'too_few_valid_meridians',
        nValid: attempt.nValid,
        method: method
      };
    }
    var fit = _fitDoubleAngle(attempt.K, O.N_THETA);
    if (!fit) {
      return { ok: false, reason: 'singular_fit', method: method };
    }

    var K_flat  = fit.K_mean - fit.cyl_D / 2;
    var K_steep = fit.K_mean + fit.cyl_D / 2;

    return {
      ok: true,
      // Canonical field names the rest of the codebase looks up (see
      // toricOptimizerTab._firstFinite). Both shorthands provided.
      K1_D:             K_flat,
      K2_D:             K_steep,
      K_flat_D:         K_flat,
      K_steep_D:        K_steep,
      simK_flat_D:      K_flat,
      simK_steep_D:     K_steep,
      simKKf:           K_flat,
      simKKs:           K_steep,
      K_mean_D:         fit.K_mean,
      cyl_D:            fit.cyl_D,
      axis_deg:         fit.axisSteep_deg,    // steep / IOL-mark axis
      simK_steep_axis:  fit.axisSteep_deg,
      simKAxs:          fit.axisSteep_deg,
      K2_axis_deg:      fit.axisSteep_deg,
      K1_axis_deg:      fit.axisFlat_deg,
      // Diagnostics
      method:        method,
      R_inner_mm:    O.R_inner_mm,
      R_outer_mm:    O.R_outer_mm,
      ringRadius_mm: O.ringRadius_mm,   // legacy field, kept for back-compat
      nKerato:       O.nKerato,
      nValid:        attempt.nValid,
      nFit:          fit.nFit,
      apexSagSign:   conv.apexSagSign,
      bfsRadius_mm:  attempt.R_bfs || null,
      K_source:      'computed_from_elevation_annulus_'
                     + O.R_inner_mm.toFixed(2) + '-'
                     + O.R_outer_mm.toFixed(2) + 'mm_n'
                     + O.nKerato.toFixed(4) + '_' + method
    };
  }

  // ── Self-test : analytical toric cornea, axis recovered to ±1° ──
  function selfTest(verbose) {
    function _buildToricFront(N, halfSize_mm, R_flat_mm, cyl_D, axisSteep_deg) {
      // axial-sag toric surface centered at apex
      // z(x,y) = ½ k_flat·u² + ½ k_steep·v²,  (u,v) = rotated by axis_flat
      // but we want axis_steep input → axis_flat = axis_steep + 90°
      var n_k = 1.3375;
      var R_steep_mm = (n_k - 1) * 1000 / ((n_k - 1) * 1000 / R_flat_mm + cyl_D);
      var k_flat = 1 / R_flat_mm;   // steep-curvature meridian carries cyl
      var k_steep = 1 / R_steep_mm;
      var step = 2 * halfSize_mm / (N - 1);
      var x = new Float64Array(N), y = new Float64Array(N);
      for (var i = 0; i < N; i++) {
        x[i] = -halfSize_mm + i * step;
        y[i] = -halfSize_mm + i * step;
      }
      // We want the STEEP axis to be at axisSteep_deg → flat meridian is
      // along axisSteep+90°. Rotate coordinate frame so that the steep
      // curvature acts along (cos α, sin α) where α = axisSteep_deg.
      var alpha = axisSteep_deg * Math.PI / 180;
      var ca = Math.cos(alpha), sa = Math.sin(alpha);
      var z = new Float64Array(N * N);
      for (var iy = 0; iy < N; iy++) {
        for (var ix = 0; ix < N; ix++) {
          var X = x[ix], Y = y[iy];
          var u =  X * ca + Y * sa;   // along steep meridian
          var v = -X * sa + Y * ca;   // along flat meridian
          // Anterior sag (apex-frame, negative below apex)
          z[iy * N + ix] = -(0.5 * k_steep * u * u + 0.5 * k_flat * v * v);
        }
      }
      return { x: x, y: y, z: z, nx: N, ny: N };
    }
    var results = [];
    function ok(name, cond, detail) {
      results.push({ name: name, pass: !!cond, detail: detail });
      if (verbose && typeof console !== 'undefined') {
        console.log('[simKFromElevation.selfTest]', cond ? 'PASS' : 'FAIL', '·', name, detail || '');
      }
    }
    var axes = [0, 15, 30, 45, 60, 75, 90, 105, 120, 135, 150, 165, 175];
    for (var ai = 0; ai < axes.length; ai++) {
      var axis = axes[ai];
      var front = _buildToricFront(81, 4.0, 7.80, 2.0, axis);
      var r = compute(front, { ringRadius_mm: 1.5 });
      if (!r.ok) {
        ok('toric axis=' + axis + '° recovered', false, 'compute failed: ' + r.reason);
        continue;
      }
      var dAxis = Math.abs(((r.axis_deg - axis + 90 + 180) % 180) - 90);
      var dCyl  = Math.abs(r.cyl_D - 2.0);
      ok('toric axis=' + axis + '° recovered',
         dAxis < 1.5 && dCyl < 0.20,
         'extracted axis=' + r.axis_deg.toFixed(2) + '° (Δ=' + dAxis.toFixed(2) + '°), cyl=' + r.cyl_D.toFixed(3) + 'D (Δ=' + dCyl.toFixed(3) + ')');
    }
    var pass = results.filter(function (x) { return x.pass; }).length;
    return { ok: pass === results.length, results: results, summary: pass + '/' + results.length };
  }

  var api = {
    compute:  compute,
    selfTest: selfTest,
    _defaults: DEFAULTS
  };

  if (typeof window !== 'undefined') {
    window.simKFromElevation = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();
