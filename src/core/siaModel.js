// src/core/siaModel.js
//
// Round 45 (2026-05-23) — Surgically Induced Astigmatism (SIA) model.
//
// Clinical principle
// ------------------
// A clear-corneal or limbal cataract incision flattens the meridian along
// which it is placed. With ~1:1 vector coupling, the induced corneal
// astigmatism vector lies orthogonal to the flattened meridian :
//
//   incision / flattening meridian = φ        (entered by surgeon)
//   induced corneal vector         = mag_D @ (φ + 90°)
//
// Example : a temporal-clear-cornea incision at 0° (horizontal) of nominal
// SIA 0.10 D flattens the 0° meridian → induced K2 vector = 0.10 D @ 90°.
// If the cornea was steep at 0°, this REDUCES the astigmatism ; if steep at
// 90°, it INCREASES it. Surgeon-personal SIA from postop vector analysis is
// strongly preferred over a population default (Alpins vector method).
//
// Where SIA must be applied in AIOLSci pipeline
// ---------------------------------------------
//   Pentacam / preop corneal OPD
//     ↓
//   ADD planned SIA vector to the corneal OPD          ← this module
//     ↓
//   Defocus removal
//     ↓
//   Cornea → IOL propagation with ELP
//     ↓
//   IOL base + candidate toric power & axis
//     ↓
//   PSF / MTF / Strehl / EE / score
//     ↓
//   Toric optimizer ranking
//
// SIA must NOT be applied AFTER the toric is chosen, nor be added to the IOL
// itself : it is a corneal modification, not an implant property.
//
// Sign / axis convention used here
// --------------------------------
//   axisMode = 'flattening_meridian' (DEFAULT) :
//     the entered axis is the meridian that the incision flattens.
//     Induced corneal vector is at (axis + 90°).
//   axisMode = 'sia_vector_k2_axis' :
//     the entered axis IS already the induced K2 / steep-axis direction.
//     Skip the +90° step.
//
// In both cases the magnitude `sia_D` is the magnitude of the induced
// corneal astigmatism vector (cyl_D ≥ 0).
//
// API (browser global)
// --------------------
//   window.siaModel = {
//     resolveSIA(options, context)
//     applySiaToCornealOPD(opd_um, grid, options, context)
//     applySiaToBiometry(bio, options)
//     prepareToricOptimizerOptions(runOpts, options)
//     scanIncisionMeridians({ baseOpts, sia, step_deg, runOptimizer })
//     computeSiaFromPrePost(pre, post)
//     estimateSiaMagnitudeFromIncision({ width_mm, architecture, site })
//   }
//
// No DOM/APP dependency; pure module.

(function () {
  'use strict';

  var DEG = 180 / Math.PI;
  var RAD = Math.PI / 180;

  // ----------------------------------------------------------------------
  //  Helpers — vector astigmatism (double-angle, Alpins-style)
  // ----------------------------------------------------------------------
  function _norm180(deg) {
    var d = deg % 180;
    if (d < 0) d += 180;
    return d;
  }
  function _norm360(deg) {
    var d = deg % 360;
    if (d < 0) d += 360;
    return d;
  }
  function astigToVector(cyl_D, axis_deg) {
    // Double-angle vector. Magnitude = cyl_D (assumed ≥ 0).
    var two = 2 * axis_deg * RAD;
    return { x: cyl_D * Math.cos(two), y: cyl_D * Math.sin(two) };
  }
  function vectorToAstig(x, y) {
    var cyl = Math.sqrt(x * x + y * y);
    if (cyl < 1e-9) return { cyl_D: 0, axis_deg: 0 };
    var ax = (Math.atan2(y, x) * DEG) / 2;
    return { cyl_D: cyl, axis_deg: _norm180(ax) };
  }

  // ----------------------------------------------------------------------
  //  resolveSIA — sanitise user inputs and produce a canonical SIA object.
  //
  //  Input :
  //    options = {
  //      enabled       : boolean — gate for the SIA pipeline
  //      mode          : 'manual_flattening' | 'manual_vector' (informational)
  //      sia_D         : magnitude of induced corneal astigmatism (D)
  //      axis_deg      : surgeon-entered meridian (see axisMode)
  //      axisMode      : 'flattening_meridian' | 'sia_vector_k2_axis'
  //      sigma_D       : optional standard deviation for scenario analysis
  //    }
  //    context = { K2_axis_deg : optional preop K2 axis for diagnostics }
  //
  //  Output :
  //    {
  //      ok                  : bool
  //      reason              : string if !ok
  //      enabled             : bool (gate)
  //      input               : echoed sanitised inputs
  //      flattening_axis_deg : meridian aplati
  //      induced_K2_axis_deg : meridian raide induit (= flattening + 90°)
  //      induced_cyl_D       : magnitude
  //      vector              : { x, y } (double-angle)
  //      sigma_D             : sanitised sigma
  //    }
  // ----------------------------------------------------------------------
  function resolveSIA(options, context) {
    options = options || {};
    context = context || {};
    var enabled = !!options.enabled;
    var mag = +options.sia_D;
    var ax  = +options.axis_deg;
    var sigma = Number.isFinite(+options.sigma_D) ? +options.sigma_D : 0;
    var axisMode = String(options.axisMode || 'flattening_meridian');
    var mode = String(options.mode || 'manual_flattening');
    if (!enabled) {
      return {
        ok: true, enabled: false,
        input: { sia_D: mag, axis_deg: ax, axisMode: axisMode, mode: mode },
        flattening_axis_deg: null, induced_K2_axis_deg: null,
        induced_cyl_D: 0, vector: { x: 0, y: 0 }, sigma_D: 0
      };
    }
    if (!Number.isFinite(mag) || mag < 0) {
      return { ok: false, reason: 'invalid sia_D (' + options.sia_D + ')' };
    }
    if (!Number.isFinite(ax)) {
      return { ok: false, reason: 'invalid axis_deg (' + options.axis_deg + ')' };
    }
    if (mag > 2.0) {
      return { ok: false, reason: 'sia_D > 2.0 D — implausible for cataract incision' };
    }
    // Convert to flattening + induced-K2 conventions
    var flatten_deg, k2_deg;
    if (axisMode === 'sia_vector_k2_axis') {
      k2_deg     = _norm180(ax);
      flatten_deg = _norm180(ax - 90);
    } else {
      // 'flattening_meridian' (default)
      flatten_deg = _norm180(ax);
      k2_deg      = _norm180(ax + 90);
    }
    var vec = astigToVector(mag, k2_deg);
    return {
      ok: true, enabled: true,
      input: { sia_D: mag, axis_deg: ax, axisMode: axisMode, mode: mode },
      flattening_axis_deg: flatten_deg,
      induced_K2_axis_deg: k2_deg,
      induced_cyl_D: mag,
      vector: vec,
      sigma_D: Math.max(0, sigma),
      context_K2_axis_deg: Number.isFinite(+context.K2_axis_deg) ? +context.K2_axis_deg : null
    };
  }

  // ----------------------------------------------------------------------
  //  Build a 2-D corneal OPD perturbation corresponding to an astigmatism
  //  vector (cyl_D @ K2_axis_deg) sampled on the same grid as the corneal
  //  OPD that will receive it.
  //
  //  Mathematical formula
  //  --------------------
  //  An astigmatism of cylinder C [D] with steep axis θ (K2) adds a wavefront
  //  defocus-free Sturm OPD :
  //
  //    W(x, y) = (C / 2) · [ x²·sin²(θ) + y²·cos²(θ)
  //                          - 2·x·y·sin(θ)·cos(θ)
  //                          - (x² + y²)/2 ]    (defocus-balanced)
  //
  //  More convenient form using Zernike Z₂±² (OSA notation) with r in mm :
  //
  //    W(x, y) = c₂ · (x² - y²)·cos(2θ_z) + c₂ · (2·x·y)·sin(2θ_z)
  //
  //  where c₂ = C / 4 (D·mm) ; W has units of µm if we multiply by 1000 (D = 1/m).
  //
  //  We compute W on the same grid as opd_um.
  // ----------------------------------------------------------------------
  function buildCornealAstigOPD(grid, cyl_D, K2_axis_deg) {
    if (!grid || !grid.x || !grid.y) {
      throw new Error('buildCornealAstigOPD : missing grid');
    }
    var x = grid.x, y = grid.y;
    var nx = grid.nx || x.length;
    var ny = grid.ny || y.length;
    var n = nx * ny;
    var out = new Float64Array(n);
    var th = (K2_axis_deg || 0) * RAD;
    // R45a (2026-05-23) — UNIT FIX. The previous coefficient `cyl_D * 250`
    // was off by 1000× and produced absurd IOL cylinder recommendations
    // (e.g. 125 D for a 0.10 D incision). Correct derivation :
    //
    //   For a thin cylindrical lens of power C [D = 1/m], the defocus-balanced
    //   astigmatic wavefront at corneal radius r [mm] and angle θ is :
    //
    //     W(r,θ) = (C/4) · r² · cos(2(θ − θ_steep))
    //
    //   With C in [1/m], r in [mm = 1e-3 m] :
    //     W [m] = C [1/m] · (r·1e-3)² [m²] / 4 = C · r² · 1e-6 / 4   [m]
    //     W [µm] = W[m] × 1e6 = C [D] · r²[mm²] / 4                  [µm]
    //
    //   So the per-D, per-mm² coefficient is **0.25**, not 250.
    //
    //   Cartesian form : r² · cos(2(θ − θ_steep)) =
    //     (x² − y²)·cos(2θ_steep) + 2xy·sin(2θ_steep)
    //
    //   k = C_D · 0.25 → W_µm = k · ((x² − y²)·c2 + 2xy·s2), with k = -C/4 for corneal OPD
    //
    //   Sanity check : C = 1 D, r = 2 mm → |W| = 1·4/4 = 1 µm  ✓
    //                 (was 1000 µm with the buggy coefficient).
    var k = -(cyl_D || 0) * 0.25;
    var c2 = Math.cos(2 * th);
    var s2 = Math.sin(2 * th);
    for (var iy = 0; iy < ny; iy++) {
      var yy = y[iy];
      for (var ix = 0; ix < nx; ix++) {
        var xx = x[ix];
        var v = k * ((xx * xx - yy * yy) * c2 + 2 * xx * yy * s2);
        out[iy * nx + ix] = v;
      }
    }
    return out;
  }

  // ----------------------------------------------------------------------
  //  Apply SIA to a corneal OPD map (in-place safe — returns a new array
  //  if SIA is enabled, or the original opd if SIA is disabled).
  //
  //  Returns :
  //    { ok, opd_um, delta_um, sia, reason? }
  //  where delta_um is the perturbation map (= 0 if SIA disabled).
  // ----------------------------------------------------------------------
  function _addArrays(a, b) {
    var n = a.length;
    var out = new Float64Array(n);
    for (var i = 0; i < n; i++) out[i] = a[i] + b[i];
    return out;
  }
  function applySiaToCornealOPD(corneaOPD_um, grid, siaOptions, context) {
    var sia = resolveSIA(siaOptions, context || {});
    if (!sia.ok) return { ok: false, reason: sia.reason, sia: sia };
    if (!sia.enabled || sia.induced_cyl_D === 0) {
      return { ok: true, opd_um: corneaOPD_um, delta_um: null, sia: sia };
    }
    var delta = buildCornealAstigOPD(grid, sia.induced_cyl_D, sia.induced_K2_axis_deg);
    var combined = _addArrays(corneaOPD_um, delta);
    combined._plannedSIA = sia;
    return { ok: true, opd_um: combined, delta_um: delta, sia: sia };
  }

  // ----------------------------------------------------------------------
  //  R74 — Apply SIA to a full cornea-result object once, preserving metadata.
  //  This is the shared hook for Toric Benefit, HOA Impact, Run Simulation,
  //  Reading TF and stimulus generation. Toric Optimizer keeps its explicit
  //  local hook because it also updates K1/K2 biometry diagnostics.
  // ----------------------------------------------------------------------
  function _collectSiaSettingsFromDOMSafe() {
    try {
      if (typeof window !== 'undefined' && typeof window.collectSiaSettingsFromDOM === 'function') {
        return window.collectSiaSettingsFromDOM();
      }
    } catch (_) {}
    return { enabled: false, sia_D: 0, axis_deg: 0, axisMode: 'flattening_meridian', sigma_D: 0 };
  }
  function _appendWarning(a, b) {
    if (!b) return a || '';
    return a ? (a + ' | ' + b) : b;
  }
  function _inferSiaContext(context) {
    context = context || {};
    if (Number.isFinite(+context.K2_axis_deg)) return context;
    try {
      var st = (typeof APP !== 'undefined' && APP.appState && APP.appState.pentacam) ? APP.appState.pentacam
             : ((typeof window !== 'undefined' && window.appState && window.appState.pentacam) ? window.appState.pentacam
             : ((typeof window !== 'undefined' && window.pentacamStore) ? window.pentacamStore : null));
      var pools = [st && st.simK, st && st.metadata, st && st.elevation, st];
      for (var i = 0; i < pools.length; i++) {
        var o = pools[i];
        if (!o) continue;
        var ax = o.K2_axis_deg != null ? +o.K2_axis_deg
               : (o.simK_steep_axis != null ? +o.simK_steep_axis
               : (o.k2_axis_deg != null ? +o.k2_axis_deg : NaN));
        if (Number.isFinite(ax)) return Object.assign({}, context, { K2_axis_deg: ax });
      }
    } catch (_) {}
    return context;
  }
  function applySiaToCorneaResult(corneaResult, grid, siaOptions, context) {
    if (!corneaResult || !corneaResult.opl_um || !grid) return corneaResult;
    if (corneaResult._siaAppliedToCorneaOPD) return corneaResult;
    var opts = siaOptions || { enabled: false };
    var res = applySiaToCornealOPD(corneaResult.opl_um, grid, opts, _inferSiaContext(context));
    if (!res || !res.ok) {
      var failed = Object.assign({}, corneaResult);
      failed.siaError = res && res.reason ? res.reason : 'unknown SIA error';
      failed.warning = _appendWarning(corneaResult.warning, 'SIA not applied: ' + failed.siaError);
      return failed;
    }
    if (!res.sia || !res.sia.enabled || res.sia.induced_cyl_D === 0) return corneaResult;
    var out = Object.assign({}, corneaResult);
    out.preSIA_opl_um = corneaResult.opl_um;
    out.opl_um = res.opd_um;
    out.siaDeltaOPD_um = res.delta_um;
    out.plannedSIA = res.sia;
    out._siaAppliedToCorneaOPD = true;
    out.warning = _appendWarning(corneaResult.warning,
      'SIA applied: ' + res.sia.induced_cyl_D.toFixed(2) + ' D @ ' + res.sia.induced_K2_axis_deg.toFixed(0) + '°');
    return out;
  }
  function applySiaToCorneaResultFromDOM(corneaResult, grid, context) {
    return applySiaToCorneaResult(corneaResult, grid, _collectSiaSettingsFromDOMSafe(), context || {});
  }

  // ----------------------------------------------------------------------
  //  Apply SIA to the (K1, K2, K2_axis) biometry tuple used downstream by
  //  modules that read keratometry rather than corneal OPD directly.
  //
  //  Conservation : K_mean is preserved (the incision flattens one meridian
  //  and steepens the orthogonal — both effects cancel in the mean K).
  // ----------------------------------------------------------------------
  function _readKBiometry(bio) {
    if (!bio) return null;
    var k1 = bio.K1_D != null ? +bio.K1_D
            : (bio.simK_flat_D != null ? +bio.simK_flat_D : NaN);
    var k2 = bio.K2_D != null ? +bio.K2_D
            : (bio.simK_steep_D != null ? +bio.simK_steep_D : NaN);
    var ax = bio.K2_axis_deg != null ? +bio.K2_axis_deg
            : (bio.simK_steep_axis != null ? +bio.simK_steep_axis : NaN);
    if (!Number.isFinite(k1) || !Number.isFinite(k2) || !Number.isFinite(ax)) return null;
    return {
      K1_D: k1, K2_D: k2,
      K2_axis_deg: _norm180(ax),
      Kmean_D: (k1 + k2) / 2,
      cyl_D: Math.abs(k2 - k1)
    };
  }
  function applySiaToBiometry(bio, siaOptions) {
    bio = bio || {};
    var k = _readKBiometry(bio);
    var context = k ? { K2_axis_deg: k.K2_axis_deg } : {};
    var sia = resolveSIA(siaOptions, context);
    var out = Object.assign({}, bio);
    out.plannedSIA = sia;
    if (!sia.ok || !k || !sia.enabled || sia.induced_cyl_D === 0) return out;
    var pre = astigToVector(k.cyl_D, k.K2_axis_deg);
    var post = vectorToAstig(pre.x + sia.vector.x, pre.y + sia.vector.y);
    out.preSIA_K1_D = k.K1_D;
    out.preSIA_K2_D = k.K2_D;
    out.preSIA_K2_axis_deg = k.K2_axis_deg;
    out.K1_D = out.K_flat_D = out.simK_flat_D = k.Kmean_D - post.cyl_D / 2;
    out.K2_D = out.K_steep_D = out.simK_steep_D = k.Kmean_D + post.cyl_D / 2;
    out.K2_axis_deg = out.axis_deg = out.simK_steep_axis = post.axis_deg;
    out.K1_axis_deg = _norm180(post.axis_deg + 90);
    out.siaAdjustedBiometry = true;
    out.postSIA_cyl_D = post.cyl_D;
    out.postSIA_K2_axis_deg = post.axis_deg;
    return out;
  }

  // ----------------------------------------------------------------------
  //  prepareToricOptimizerOptions — non-mutating helper that attaches a
  //  resolved SIA + a planned cornea OPD onto the runOpts object passed to
  //  the Toric Optimizer. The optimiser then uses runOpts.cornealOPD_um as
  //  the post-incision corneal wavefront for its optimisation.
  //
  //  If the optimiser already accepts an opaque `cornealOPD_um` field, the
  //  helper writes there. Otherwise it stores under `planned_cornealOPD_um`
  //  so the optimiser can pick it up.
  // ----------------------------------------------------------------------
  function prepareToricOptimizerOptions(runOpts, siaOptions) {
    runOpts = runOpts || {};
    var bio = runOpts.bio || runOpts.biometry || {};
    var corneaOPD = runOpts.corneaOPD || runOpts.cornealOPD || runOpts.cornealOPD_um || runOpts.opd_um || null;
    var grid = runOpts.grid || runOpts.cornealGrid || null;
    var sia = resolveSIA(siaOptions, _readKBiometry(bio) ? { K2_axis_deg: _readKBiometry(bio).K2_axis_deg } : {});
    if (!sia.ok) {
      runOpts.siaError = sia.reason;
      runOpts.plannedSIA = sia;
      return runOpts;
    }
    runOpts.plannedSIA = sia;
    if (!sia.enabled || sia.induced_cyl_D === 0) {
      return runOpts;
    }
    runOpts.preSIA_corneaOPD = corneaOPD;
    if (corneaOPD && grid) {
      var res = applySiaToCornealOPD(corneaOPD, grid, siaOptions, {});
      if (res.ok) {
        runOpts.corneaOPD = res.opd_um;
        runOpts.cornealOPD = res.opd_um;
        runOpts.cornealOPD_um = res.opd_um;
        runOpts.planned_cornealOPD_um = res.opd_um;
        runOpts.siaDeltaOPD = res.delta_um;
      } else {
        runOpts.siaError = res.reason;
      }
    }
    // Biometry post-SIA (for modules that consume K1/K2)
    runOpts.bio_postSIA = applySiaToBiometry(bio, siaOptions);
    return runOpts;
  }

  // ----------------------------------------------------------------------
  //  scanIncisionMeridians — iterate over candidate incision angles and
  //  return for each the Toric Optimizer outcome. Used by the "Scan incision
  //  site" feature in the surgical-planning panel.
  //
  //  Args :
  //    baseOpts    : runOpts skeleton (with bio, grid, cornealOPD, etc.)
  //    sia         : sia template (sia_D, axisMode='flattening_meridian')
  //    step_deg    : sweep step (default 10°, covering 0..170°)
  //    runOptimizer: async function(opts) → optimiser result
  //
  //  Returns Promise<Array<{ axis_deg, sia, result, score }>>
  // ----------------------------------------------------------------------
  async function scanIncisionMeridians(args) {
    var baseOpts = args.baseOpts || {};
    var sia = Object.assign({}, args.sia || { sia_D: 0.10, enabled: true });
    sia.axisMode = sia.axisMode || 'flattening_meridian';
    var step = args.step_deg || 10;
    var runner = args.runOptimizer;
    if (typeof runner !== 'function') {
      throw new Error('scanIncisionMeridians : runOptimizer must be a function');
    }
    var out = [];
    for (var ax = 0; ax < 180; ax += step) {
      var localSia = Object.assign({}, sia, { axis_deg: ax, enabled: true });
      var opts = Object.assign({}, baseOpts);
      prepareToricOptimizerOptions(opts, localSia);
      var res = await runner(opts);
      out.push({
        axis_deg: ax,
        sia: opts.plannedSIA,
        result: res,
        score: (res && (res.score || res.bestScore || res.strehl)) || null
      });
    }
    return out;
  }

  // ----------------------------------------------------------------------
  //  computeSiaFromPrePost — given preoperative and postoperative astigmatism
  //  vectors, compute the SIA vector (post − pre) for surgeon-personal
  //  calibration.
  //
  //  Args : pre = { cyl_D, axis_deg }, post = { cyl_D, axis_deg }
  //  Out  : { sia_D, induced_K2_axis_deg, flattening_axis_deg, vector }
  // ----------------------------------------------------------------------
  function computeSiaFromPrePost(pre, post) {
    var v_pre  = astigToVector(pre.cyl_D || 0, pre.axis_deg || 0);
    var v_post = astigToVector(post.cyl_D || 0, post.axis_deg || 0);
    var vec = { x: v_post.x - v_pre.x, y: v_post.y - v_pre.y };
    var astig = vectorToAstig(vec.x, vec.y);
    return {
      sia_D: astig.cyl_D,
      induced_K2_axis_deg: astig.axis_deg,
      flattening_axis_deg: _norm180(astig.axis_deg - 90),
      vector: vec,
      pre_vector: v_pre,
      post_vector: v_post
    };
  }

  // ----------------------------------------------------------------------
  //  estimateSiaMagnitudeFromIncision — weak prior on SIA magnitude given
  //  incision width and architecture. NOT a validated nomogram — used only
  //  to seed the UI input when surgeon-personal data is not yet available.
  //
  //  References (qualitative trends) :
  //    - clear-corneal incisions 2.0–2.4 mm : SIA typically 0.08–0.15 D
  //    - clear-corneal 2.75–3.0 mm           : 0.15–0.30 D
  //    - clear-corneal 3.2 mm                : 0.30–0.50 D
  //    - scleral tunnel reduces SIA by ~20%
  //    - on-steep meridian (intentional astig reduction) ~25 % larger
  //      magnitude (because the corneal response is more pronounced when
  //      placed where the cornea is steep) — surgeon-dependent.
  // ----------------------------------------------------------------------
  function estimateSiaMagnitudeFromIncision(opts) {
    opts = opts || {};
    var width = Number.isFinite(+opts.width_mm) ? +opts.width_mm : 2.2;
    var architecture = String(opts.architecture || 'clear_corneal').toLowerCase();
    var site = String(opts.site || '').toLowerCase();
    var sia = 0.08 + Math.max(0, width - 2.2) * 0.08;
    if (architecture.indexOf('scleral') >= 0 ||
        architecture.indexOf('tunnel') >= 0) sia *= 0.8;
    if (architecture.indexOf('limbal') >= 0) sia *= 1.1;
    if (site.indexOf('superior') >= 0 ||
        site.indexOf('on_steep') >= 0 ||
        site.indexOf('on-steep') >= 0) sia *= 1.25;
    sia = Math.max(0.02, Math.min(0.60, sia));
    return {
      sia_D: sia,
      source: 'weak_prior_from_width_and_site__replace_with_personal_surgeon_SIA',
      width_mm: width, architecture: architecture, site: site
    };
  }

  // ----------------------------------------------------------------------
  //  Public API
  // ----------------------------------------------------------------------
  var API = {
    resolveSIA: resolveSIA,
    buildCornealAstigOPD: buildCornealAstigOPD,
    applySiaToCornealOPD: applySiaToCornealOPD,
    applySiaToCorneaResult: applySiaToCorneaResult,
    applySiaToCorneaResultFromDOM: applySiaToCorneaResultFromDOM,
    applySiaToBiometry: applySiaToBiometry,
    prepareToricOptimizerOptions: prepareToricOptimizerOptions,
    scanIncisionMeridians: scanIncisionMeridians,
    computeSiaFromPrePost: computeSiaFromPrePost,
    estimateSiaMagnitudeFromIncision: estimateSiaMagnitudeFromIncision,
    // Exposed helpers (also useful for tests and downstream tooling)
    _astigToVector: astigToVector,
    _vectorToAstig: vectorToAstig,
    _norm180: _norm180
  };
  if (typeof window !== 'undefined') window.siaModel = API;
  if (typeof globalThis !== 'undefined') globalThis.siaModel = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();
