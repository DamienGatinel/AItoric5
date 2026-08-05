'use strict';
// ============================================================================
//  iolNominalFit.js — P1-8 (R289): the IOL map is normalised ONCE, and the
//  normalisation never depends on the pupil that happens to be active.
//
//  The defect this closes. The nominal power of an implant map was re-derived
//  inside whatever aperture the current run used. A 3 mm run and a 6 mm run
//  therefore split the SAME map into a different "nominal + design residual",
//  which makes two results of the same implant not comparable — and makes the
//  residual design content silently pupil-dependent.
//
//  The contract here is:
//    * the decomposition is computed on a FIXED, DECLARED reference aperture;
//    * it is FROZEN per map: the map is identified by a CONTENT digest, not by
//      object identity, so re-decoding the same blob yields the same fit;
//    * asking for a different aperture on an already-frozen map is REFUSED,
//      not silently honoured — rebinding requires an explicit reason;
//    * sampling NEVER extrapolates: outside the typed optical support the
//      result is NaN and the count is reported.
//
//  What goes in the nominal part: piston, tilt and defocus only. Design
//  toricity, spherical aberration and every higher order stay in the residual —
//  they are properties of the lens, not of the prescription.
//
//  Pure computation, no DOM, no kernel dependency. Shared verbatim between
//  AIOLsci, AItoric and AIOLab.
// ============================================================================
(function () {

  var CONTRACT = 'R289_iol_nominal_fit_v1';
  // The reference aperture is a CONVENTION, declared and fixed. It is not a
  // fitted quantity: 3.0 mm is the aperture implant nominal powers are quoted
  // on. It is recorded in every fit so a consumer can never be in doubt.
  var DEFAULT_FIT_APERTURE_MM = 3.0;
  var MIN_FIT_SAMPLES = 64;

  var _registry = new Map();          // digest+aperture -> frozen fit

  function _f(v) { return Number.isFinite(+v) ? +v : NaN; }

  // ---- content digest (FNV-1a, 2×32 bits) ---------------------------------
  // Object identity is not an identity: the same Clareon blob decoded twice is
  // two different objects. The digest is computed from the VALUES, so a frozen
  // fit survives re-decoding, caching and structured cloning.
  function mapDigest(map) {
    if (!map || !map.w || !map.w.length) return null;
    var h1 = 0x811c9dc5, h2 = 0x01000193;
    var w = map.w, n = w.length;
    var buf = new ArrayBuffer(8), f64 = new Float64Array(buf), u32 = new Uint32Array(buf);
    function mix(x) {
      h1 ^= x; h1 = (h1 * 0x01000193) >>> 0;
      h2 = (h2 + x) >>> 0; h2 = (h2 * 0x85ebca6b) >>> 0; h2 ^= h2 >>> 13;
    }
    for (var i = 0; i < n; i++) {
      f64[0] = Number.isFinite(w[i]) ? w[i] : -0;   // NaN pattern normalised
      mix(u32[0]); mix(u32[1]);
    }
    [map.nx, map.ny, map.x0, map.y0, map.invDx, map.invDy].forEach(function (v) {
      f64[0] = Number.isFinite(+v) ? +v : 0; mix(u32[0]); mix(u32[1]);
    });
    function hex(h) { return ('00000000' + (h >>> 0).toString(16)).slice(-8); }
    return hex(h1) + hex(h2) + hex(n);
  }

  // ---- map geometry -------------------------------------------------------
  function _geom(map) {
    var nx = map.nx, ny = map.ny;
    var dx = 1 / _f(map.invDx), dy = 1 / _f(map.invDy);
    if (!Number.isInteger(nx) || !Number.isInteger(ny) || nx < 2 || ny < 2) return null;
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || dx === 0 || dy === 0) return null;
    if (!Number.isFinite(_f(map.x0)) || !Number.isFinite(_f(map.y0))) return null;
    return { nx: nx, ny: ny, dx: dx, dy: dy, x0: +map.x0, y0: +map.y0,
             xMax: +map.x0 + (nx - 1) * dx, yMax: +map.y0 + (ny - 1) * dy };
  }

  // Bilinear sample with STRICT bounds and strict finiteness: any node of the
  // enclosing cell missing means the sample does not exist. No extrapolation,
  // no nearest-neighbour rescue.
  function sampleMap(map, g, x, y) {
    var fx = (x - g.x0) / g.dx, fy = (y - g.y0) / g.dy;
    var ix = Math.floor(fx), iy = Math.floor(fy);
    if (!(ix >= 0 && iy >= 0 && ix < g.nx - 1 && iy < g.ny - 1)) return NaN;
    var tx = fx - ix, ty = fy - iy, k = iy * g.nx + ix;
    var a = map.w[k], b = map.w[k + 1], c = map.w[k + g.nx], d = map.w[k + g.nx + 1];
    if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c) || !Number.isFinite(d)) return NaN;
    return a * (1 - tx) * (1 - ty) + b * tx * (1 - ty) + c * (1 - tx) * ty + d * tx * ty;
  }

  // ---- least squares on the fixed reference aperture ----------------------
  function _solve(A, n) {
    for (var col = 0; col < n; col++) {
      var piv = col, best = Math.abs(A[col][col]);
      for (var r = col + 1; r < n; r++) { var v = Math.abs(A[r][col]); if (v > best) { best = v; piv = r; } }
      if (best < 1e-14) return null;
      if (piv !== col) { var t = A[col]; A[col] = A[piv]; A[piv] = t; }
      var dv = A[col][col];
      for (var q = col; q <= n; q++) A[col][q] /= dv;
      for (var r2 = 0; r2 < n; r2++) {
        if (r2 === col) continue;
        var fct = A[r2][col]; if (fct === 0) continue;
        for (var q2 = col; q2 <= n; q2++) A[r2][q2] -= fct * A[col][q2];
      }
    }
    var out = new Float64Array(n);
    for (var i = 0; i < n; i++) out[i] = A[i][n];
    return out;
  }

  // Basis: 1, x, y, r², x²−y², 2xy, r⁴, r⁶. Fitted JOINTLY so the nominal
  // defocus is not contaminated by the design astigmatism or asphericity —
  // fitting defocus alone on a toric aspheric lens is exactly how a nominal
  // power drifts with aperture.
  function _basis(x, y) {
    var r2 = x * x + y * y;
    return [1, x, y, r2, x * x - y * y, 2 * x * y, r2 * r2, r2 * r2 * r2];
  }

  function fitNominal(map, opts) {
    opts = opts || {};
    if (!map || !map.w) return { ok: false, reason: 'bad_iol_map' };
    var g = _geom(map);
    if (!g) return { ok: false, reason: 'irregular_or_incomplete_map_grid' };

    var ap = Number.isFinite(_f(opts.fitAperture_mm)) ? _f(opts.fitAperture_mm) : DEFAULT_FIT_APERTURE_MM;
    if (!(ap > 0)) return { ok: false, reason: 'invalid_fit_aperture' };
    var digest = mapDigest(map);
    if (!digest) return { ok: false, reason: 'map_digest_unavailable' };

    // Frozen per MAP, not per (map, aperture): a second aperture on the same
    // map is the pupil-dependence this module exists to forbid.
    var prior = null;
    _registry.forEach(function (v, k) {
      if (!prior && v.digest === digest) prior = v;
    });
    if (prior) {
      if (prior.fitAperture_mm === ap) return prior;
      if (opts.rebindReason == null) {
        return { ok: false, reason: 'nominal_fit_already_frozen_for_this_map',
                 frozenAperture_mm: prior.fitAperture_mm, requestedAperture_mm: ap,
                 frozen: prior,
                 hint: 'The nominal decomposition must not depend on the active pupil. '
                     + 'Use the frozen fit, or pass opts.rebindReason to state explicitly '
                     + 'why this map is being re-normalised.' };
      }
    }

    var rFit = ap / 2, A = [], p;
    for (p = 0; p < 8; p++) A.push(new Float64Array(9));
    var nFit = 0, xs = [], ys = [], ws = [];
    for (var iy = 0; iy < g.ny; iy++) {
      for (var ix = 0; ix < g.nx; ix++) {
        var k = iy * g.nx + ix;
        var wv = map.w[k];
        if (!Number.isFinite(wv)) continue;
        var x = g.x0 + ix * g.dx, y = g.y0 + iy * g.dy;
        if (x * x + y * y > rFit * rFit) continue;
        var b = _basis(x, y);
        for (p = 0; p < 8; p++) {
          for (var q = 0; q < 8; q++) A[p][q] += b[p] * b[q];
          A[p][8] += b[p] * wv;
        }
        nFit++; xs.push(x); ys.push(y); ws.push(wv);
      }
    }
    if (nFit < MIN_FIT_SAMPLES)
      return { ok: false, reason: 'insufficient_samples_in_fit_aperture', nFit: nFit };
    var cf = _solve(A, 8);
    if (!cf) return { ok: false, reason: 'nominal_fit_singular' };

    // residual RMS inside the fit aperture, as a quality read-out
    var s2 = 0;
    for (var j = 0; j < ws.length; j++) {
      var bx = xs[j], by = ys[j], bb = _basis(bx, by), pred = 0;
      for (p = 0; p < 8; p++) pred += cf[p] * bb[p];
      var e = ws[j] - pred; s2 += e * e;
    }

    var fit = {
      ok: true,
      contract: CONTRACT,
      frozen: true,
      digest: digest,
      fitAperture_mm: ap,
      fitApertureSource: Number.isFinite(_f(opts.fitAperture_mm))
        ? 'caller_declared' : 'module_default_declared',
      basis: 'joint_lsq_piston_tilt_defocus_astig_r4_r6',
      // NOMINAL = piston + tilt + defocus only.
      coeffs: { piston: cf[0], tiltX: cf[1], tiltY: cf[2], defocus: cf[3],
                astig0: cf[4], astig45: cf[5], r4: cf[6], r6: cf[7] },
      nominalDefocus_um_per_mm2: cf[3],
      nominalVergence_D: 2 * cf[3],
      nFitSamples: nFit,
      fitResidualRms_um: Math.sqrt(s2 / ws.length),
      geometry: { nx: g.nx, ny: g.ny, dx_mm: g.dx, dy_mm: g.dy,
                  xMin_mm: g.x0, xMax_mm: g.xMax, yMin_mm: g.y0, yMax_mm: g.yMax },
      provenance: {
        signConvention: opts.signConvention || 'as_supplied_by_caller',
        phaseReference: 'piston_tilt_defocus_removed_on_fixed_reference_aperture',
        rebindReason: opts.rebindReason == null ? null : String(opts.rebindReason),
        mapSource: opts.mapSource == null ? null : String(opts.mapSource)
      }
    };
    _registry.set(digest + '@' + ap, fit);
    return fit;
  }

  // ---- decomposition at arbitrary target coordinates ----------------------
  // Returns nominal and residual sampled at (X, Y). Outside the typed optical
  // support both are NaN and the count is reported — clipping is a declared
  // physical boundary, never a silent extrapolation.
  function decomposeAt(map, fit, X, Y, opts) {
    opts = opts || {};
    if (!fit || fit.ok !== true) return { ok: false, reason: 'invalid_fit' };
    var g = _geom(map);
    if (!g) return { ok: false, reason: 'irregular_or_incomplete_map_grid' };
    if (fit.digest !== mapDigest(map))
      return { ok: false, reason: 'fit_does_not_belong_to_this_map' };
    var N = X.length;
    if (!Y || Y.length !== N) return { ok: false, reason: 'coordinate_length_mismatch' };

    var opticD = _f(opts.opticDiameter_mm);
    var rOptic = Number.isFinite(opticD) && opticD > 0 ? opticD / 2 : Infinity;
    var cf = fit.coeffs;
    var nominal = new Float64Array(N), residual = new Float64Array(N), total = new Float64Array(N);
    var support = new Uint8Array(N);
    var nOutsideOptic = 0, nOutsideMap = 0, nIn = 0;

    for (var i = 0; i < N; i++) {
      var x = X[i], y = Y[i];
      if (!Number.isFinite(x) || !Number.isFinite(y)
          || x * x + y * y > rOptic * rOptic) {
        if (Number.isFinite(x) && Number.isFinite(y)) nOutsideOptic++;
        nominal[i] = NaN; residual[i] = NaN; total[i] = NaN; support[i] = 0; continue;
      }
      var w = sampleMap(map, g, x, y);
      if (!Number.isFinite(w)) {
        nOutsideMap++;
        nominal[i] = NaN; residual[i] = NaN; total[i] = NaN; support[i] = 0; continue;
      }
      var nom = cf.piston + cf.tiltX * x + cf.tiltY * y + cf.defocus * (x * x + y * y);
      nominal[i] = nom; residual[i] = w - nom; total[i] = w; support[i] = 1; nIn++;
    }
    if (!nIn) return { ok: false, reason: 'empty_support_after_clipping' };

    return {
      ok: true, contract: CONTRACT,
      nominal_um: nominal, residual_um: residual, total_um: total,
      support: support,
      clipping: {
        opticDiameter_mm: Number.isFinite(opticD) ? opticD : null,
        policy: 'clip_no_extrapolation',
        nInsideSupport: nIn,
        nOutsideOpticDiameter: nOutsideOptic,
        nOutsideMapOrIncompleteCell: nOutsideMap
      },
      fitDigest: fit.digest,
      fitAperture_mm: fit.fitAperture_mm,
      nominalVergence_D: fit.nominalVergence_D
    };
  }

  function resetRegistry() { _registry.clear(); }
  function registrySize() { return _registry.size; }

  var API = {
    CONTRACT: CONTRACT,
    DEFAULT_FIT_APERTURE_MM: DEFAULT_FIT_APERTURE_MM,
    MIN_FIT_SAMPLES: MIN_FIT_SAMPLES,
    mapDigest: mapDigest,
    sampleMap: sampleMap,
    fitNominal: fitNominal,
    decomposeAt: decomposeAt,
    resetRegistry: resetRegistry,
    registrySize: registrySize
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (typeof window !== 'undefined') window.AIOLsciIOLNominalFit = API;
  if (typeof globalThis !== 'undefined') globalThis.AIOLsciIOLNominalFit = API;
})();
