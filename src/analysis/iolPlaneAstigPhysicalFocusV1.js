'use strict';
// ============================================================================
//  iolPlaneAstigPhysicalFocusV1.js — R267b: FROZEN professional-candidate model
//
//      iol_plane_raybundle_astig_physical_focus_v1
//
//  This module formalises the composition that won the R265b level-1 external
//  comparison (v1 transport + clean physical focus):
//
//    corneal field transported to the IOL plane (v1 transport, true ray
//    bundle + true OPL, fail-closed)
//    + posed implant OPD (sampled UPSTREAM by production sampleImplant with
//      the authoritative PhysicalIOLPose — this module NEVER re-applies or
//      modifies tilt / decentration / rotation / ELP)
//    + optional toric overlay OPD (same pose, composed upstream)
//    → ONE piston/tilt/defocus removal on the COMBINED field
//      (focus policy: 'natural_combined_field' — no refPupil inheritance,
//       no far_peak_alignment, no display re-centering in the physics)
//    → vergence L applied as 0.5·L·(x²+y²) on the field coordinates
//    → production FFT/PSF/MTF kernels, UNMODIFIED, behind a mandatory
//      power-of-two guard (radix-2 FFT: a 129-grid silently corrupts the PSF
//      — found and documented in R265b).
//
//  Q / beam magnification is NEVER applied on this path (transport OR Q,
//  never both). The paraxial Q remains a diagnostic elsewhere.
//
//  R265b external anchors (level-1, zero empirical parameters):
//    sph 3.49 mm  : MTF20/50/100 = 0.99/0.99/0.97 × Zemax
//    sph 5.24 mm  : ×1.08/1.45/1.18, focal spread 0.303 D vs 0.394 D
//    toric 3.49/5.24 : astig separation 3.441/3.485 D vs Zemax 3.419/3.414 D
//
//  SHADOW / Research. The clinical default (legacy_q_cornea_plane_v1) is
//  untouched. Protected kernels (fft.js, psfMtf.js, fftConvolve.js,
//  opticsPipeline.js) are consumed, never modified.
// ============================================================================
(function () {

  var MODEL_VERSION = 'iol_plane_raybundle_astig_physical_focus_v1';
  var CONTRACT_VERSION = 'R267_target_world_pose_aligned_v1';
  var FOCUS_POLICY  = 'natural_combined_field';

  function _isPow2(n) { return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0; }

  // ---- mandatory FFT contract (R266 §4.2) — fail-closed, explicit ---------
  function assertFFTContract(gridN, padFactor, arrays) {
    if (!_isPow2(gridN))
      throw new Error('[' + MODEL_VERSION + '] FFT guard: gridN=' + gridN
        + ' is not a power of two. The production FFT is radix-2; a non-pow2 '
        + 'grid silently corrupts the PSF (R265b finding). No approximate result is produced.');
    if (!_isPow2(gridN * padFactor))
      throw new Error('[' + MODEL_VERSION + '] FFT guard: gridN×padFactor='
        + (gridN * padFactor) + ' is not a power of two.');
    var N = gridN * gridN;
    (arrays || []).forEach(function (a, i) {
      if (!a || a.length !== N)
        throw new Error('[' + MODEL_VERSION + '] FFT guard: array #' + i
          + ' length ' + (a ? a.length : 'null') + ' ≠ gridN² (' + N + ').');
    });
    return true;
  }

  // ---- single authoritative piston/tilt/defocus fit ------------------------
  // ONE implementation used by the combined-field focus, the vergence
  // read-back and the gates (R266 §4.3: no per-tab reimplementation).
  function _fitPTDFallback(W, mask, X, Y) {
    var N = W.length, A = [], p, q, k;
    for (p = 0; p < 4; p++) A.push(new Float64Array(5));
    var nv = 0;
    for (k = 0; k < N; k++) {
      if (!mask[k] || !Number.isFinite(W[k])) continue;
      var x = X[k], y = Y[k], c = [1, x, y, x * x + y * y];
      for (p = 0; p < 4; p++) { for (q = 0; q < 4; q++) A[p][q] += c[p] * c[q]; A[p][4] += c[p] * W[k]; }
      nv++;
    }
    if (nv < 24) return null;
    for (var col = 0; col < 4; col++) {
      var pv = col, best = Math.abs(A[col][col]);
      for (var r = col + 1; r < 4; r++) { var v = Math.abs(A[r][col]); if (v > best) { best = v; pv = r; } }
      if (best < 1e-12) return null;   // conditioning guard (R266 §4.3)
      if (pv !== col) { var t = A[col]; A[col] = A[pv]; A[pv] = t; }
      var d = A[col][col];
      for (q = col; q < 5; q++) A[col][q] /= d;
      for (r = 0; r < 4; r++) {
        if (r === col) continue;
        var f = A[r][col]; if (f === 0) continue;
        for (q = col; q < 5; q++) A[r][q] -= f * A[col][q];
      }
    }
    return { piston: A[0][4], tiltX: A[1][4], tiltY: A[2][4], defocus: A[3][4],
             defocusVergence_D: 2 * A[3][4], nValid: nv, fitSource: 'R267_fallback_local' };
  }

  function fitPTD(W, mask, X, Y) {
    // Prefer the production fit when optics.js is loaded. This keeps the
    // shadow/frozen model on the same numerical focus contract as the app.
    var prod = (typeof globalThis !== 'undefined' && typeof globalThis.fitPistonTiltDefocus === 'function')
      ? globalThis.fitPistonTiltDefocus : null;
    if (prod) {
      var r = prod(W, X, Y, mask, W.length);
      var c = r && (r.coeff || r.coeffs);
      if (c && c.length >= 4 && [c[0], c[1], c[2], c[3]].every(Number.isFinite)) {
        return { piston: c[0], tiltX: c[1], tiltY: c[2], defocus: c[3],
          defocusVergence_D: 2 * c[3], nValid: null, fitSource: 'production_fitPistonTiltDefocus' };
      }
    }
    return _fitPTDFallback(W, mask, X, Y);
  }

  function _regularGridMeta(X, Y, n) {
    if (!X || !Y || X.length !== n*n || Y.length !== n*n || n < 2) return null;
    var x0 = +X[0], y0 = +Y[0], dx = +X[1] - x0, dy = +Y[n] - y0;
    if (![x0,y0,dx,dy].every(Number.isFinite) || Math.abs(dx) < 1e-12 || Math.abs(dy) < 1e-12) return null;
    var tol = 1e-7 * Math.max(1, Math.abs(x0), Math.abs(y0), Math.abs(dx), Math.abs(dy));
    for (var i = 0; i < n; i++) {
      if (Math.abs(+X[i] - (x0 + i*dx)) > tol || Math.abs(+Y[i] - y0) > tol) return null;
      var k = i*n;
      if (Math.abs(+Y[k] - (y0 + i*dy)) > tol || Math.abs(+X[k] - x0) > tol) return null;
    }
    return { x0:x0, y0:y0, dx:dx, dy:dy, n:n };
  }

  function _sampleWorld(values, meta, x, y) {
    var fx=(x-meta.x0)/meta.dx, fy=(y-meta.y0)/meta.dy;
    var ix=Math.floor(fx), iy=Math.floor(fy);
    if (ix<0 || iy<0 || ix>=meta.n-1 || iy>=meta.n-1) return NaN;
    var tx=fx-ix, ty=fy-iy, k=iy*meta.n+ix;
    var a=values[k], b=values[k+1], c=values[k+meta.n], d=values[k+meta.n+1];
    if (![a,b,c,d].every(Number.isFinite)) return NaN;
    return a*(1-tx)*(1-ty)+b*tx*(1-ty)+c*(1-tx)*ty+d*tx*ty;
  }

  // R297 — REPAIR AN ISOLATED HOLE IN ITS OWN FRAME, BEFORE RESAMPLING.
  //
  // _sampleWorld invalidates an output node as soon as ANY of its four bilinear
  // corners is NaN. One missing sample in a posed map therefore poisons up to
  // FOUR target nodes: a 2x2 CLUSTER, which the narrow target-frame repair
  // (4 valid neighbours) correctly refuses to bridge — and the whole run was
  // refused for what is a single missing sample.
  //
  // The fix belongs upstream, in the map's own frame, where the artefact is
  // still one node: exactly what the R266 Clareon loader already does on the
  // vendored map. This is an interpolation of a measured map on its own grid,
  // not a new physical assumption. Same narrow criterion, same cap, declared.
  function _repairIsolatedHoles(values, domainMask, n, cap) {
    var N = n * n, cand = [], aborted = false;
    for (var y = 1; y < n - 1 && !aborted; y++) {
      for (var x = 1; x < n - 1; x++) {
        var k = y * n + x;
        if (Number.isFinite(values[k])) continue;
        if (domainMask && !domainMask[k]) continue;      // outside the domain: not a hole
        var a = values[k - 1], b = values[k + 1], c = values[k - n], d = values[k + n];
        if (!(Number.isFinite(a) && Number.isFinite(b)
              && Number.isFinite(c) && Number.isFinite(d))) continue;
        cand.push([k, 0.25 * (a + b + c + d)]);
        if (cand.length > cap) { aborted = true; break; }
      }
    }
    if (aborted || !cand.length)
      return { values: values, repaired: 0, aborted: aborted, cap: cap };
    var out = new Float64Array(N);
    for (var i = 0; i < N; i++) out[i] = values[i];
    for (var j = 0; j < cand.length; j++) out[cand[j][0]] = cand[j][1];
    return { values: out, repaired: cand.length, aborted: false, cap: cap };
  }

  function _alignPosedOPDToTargetWorld(values, frame, grid, XWorldTarget, YWorldTarget, n) {
    if (!values) return null;
    if (values.length !== n*n) return { ok:false, reason:'posed_opd_wrong_length' };
    if (frame === 'target_world_grid') return { ok:true, values:values, resampled:false };
    if (frame !== 'source_world_grid') return { ok:false, reason:'explicit_posed_opd_frame_required' };
    var Xw=grid.XWorld, Yw=grid.YWorld;
    if (!Xw || !Yw) return { ok:false, reason:'source_world_grid_missing' };
    var meta=_regularGridMeta(Xw,Yw,n);
    if (!meta) return { ok:false, reason:'source_world_grid_not_regular' };
    var out=new Float64Array(n*n);
    for (var i=0;i<out.length;i++) out[i]=_sampleWorld(values,meta,XWorldTarget[i],YWorldTarget[i]);
    return { ok:true, values:out, resampled:true };
  }

  // ---- R283/P0-3: phase-step sampling statistics ---------------------------
  // The pupil phase handed to a radix-2 FFT must be sampled finely enough that
  // the wrapped phase is recoverable: adjacent samples must differ by less than
  // half a wave. Beyond that the PSF is aliased and the MTF is wrong — silently.
  // Implemented locally, with no dependency on the optional diagnostics module,
  // because a fail-closed guard must never depend on an optional loader.
  function phaseStepStats(W, mask, n, wavelength_um) {
    var lam = +wavelength_um;
    if (!(lam > 0)) return { ok: false, reason: 'invalid_wavelength' };
    var steps = [], above = 0, edges = 0;
    function add(a, b) {
      if (!mask[a] || !mask[b] || !Number.isFinite(W[a]) || !Number.isFinite(W[b])) return;
      var d = Math.abs(W[a] - W[b]) / lam;
      steps.push(d); edges++; if (d > 0.5) above++;
    }
    for (var y = 0; y < n; y++) for (var x = 0; x < n; x++) {
      var k = y * n + x;
      if (x + 1 < n) add(k, k + 1);
      if (y + 1 < n) add(k, k + n);
    }
    if (!edges) return { ok: false, reason: 'no_interior_edges' };
    steps.sort(function (a, b) { return a - b; });
    function pct(p) {
      var i = Math.min(steps.length - 1, Math.max(0, Math.round(p * (steps.length - 1))));
      return steps[i];
    }
    return { ok: true, units: 'waves_per_pixel', nEdges: edges,
             p50: pct(0.50), p95: pct(0.95), p99: pct(0.99), max: steps[steps.length - 1],
             edgesAboveHalfWave: above,
             edgesAboveHalfWave_pct: 100 * above / edges };
  }

  // Actionable advice: the step scales as 1/gridN for a fixed aperture, so the
  // grid that would satisfy the threshold is directly computable. Rounded UP to
  // the next power of two, because the FFT is radix-2.
  function _suggestGridN(gridN, p99, target) {
    if (!(p99 > 0) || !(target > 0)) return null;
    var needed = gridN * (p99 / (0.9 * target));      // 10 % safety margin
    var pow2 = 1; while (pow2 < needed) pow2 *= 2;
    return Math.max(gridN * 2, pow2);
  }

  // ---- mask topology (fail-closed prerequisite) -----------------------------
  function maskTopology(mask, n) {
    var seen = new Uint8Array(n * n);
    function flood(start, want, tag) {
      var st = [start]; seen[start] = tag;
      while (st.length) {
        var k = st.pop(), x = k % n, y = (k - x) / n, nb = [];
        if (x > 0) nb.push(k - 1); if (x < n - 1) nb.push(k + 1);
        if (y > 0) nb.push(k - n); if (y < n - 1) nb.push(k + n);
        for (var i = 0; i < nb.length; i++) {
          var m2 = nb[i];
          if (!seen[m2] && !!mask[m2] === want) { seen[m2] = tag; st.push(m2); }
        }
      }
    }
    var comps = 0, k;
    for (k = 0; k < n * n; k++) if (mask[k] && !seen[k]) { comps++; flood(k, true, 1); }
    for (var x = 0; x < n; x++) {
      [x, (n - 1) * n + x, x * n, x * n + n - 1].forEach(function (b) {
        if (!mask[b] && !seen[b]) flood(b, false, 2);
      });
    }
    var holes = 0;
    for (k = 0; k < n * n; k++) if (!mask[k] && !seen[k]) { holes++; flood(k, false, 3); }
    return { components: comps, holes: holes };
  }

  // ---- the frozen composition ----------------------------------------------
  // opts = {
  //   corneaOPD   : Float64Array n² (µm, W=−OPL; SIA/correction ALREADY applied)
  //   grid        : { X, Y, mask }  (source pupil grid, mm)
  //   ELP_mm      : transport plane distance (from the production ELP
  //                 hierarchy: observed → Gatinel-predicted → manual → fallback;
  //                 this module records the value+source, never invents one)
  //   ELPSource   : string (documentation only, required)
  //   landing     : REQUIRED result of optics.corneaIOLPlaneRayLanding
  //   implantOPD  : Float64Array n² — POSED implant OPD from production
  //                 sampleImplant(data, XWorld, YWorld, N, sign, scale, pose).
  //                 Passed through UNMODIFIED (pose preservation contract).
  //   toricOPD    : optional Float64Array n² (same pose, composed upstream)
  //   nAq         : refractive index (default 1.336)
  //   transportFn : optional injection (defaults to the global v1 transport)
  // }
  function composeCombinedField(opts) {
    opts = opts || {};
    var grid = opts.grid;
    if (!grid || !grid.X || !grid.Y || !grid.mask)
      return { ok: false, reason: 'missing_grid' };
    var N = grid.X.length, n = Math.round(Math.sqrt(N));
    if (n * n !== N) return { ok: false, reason: 'non_square_grid' };
    if (!opts.corneaOPD || opts.corneaOPD.length !== N)
      return { ok: false, reason: 'missing_corneaOPD' };
    if (!opts.landing || !opts.landing.ok || !opts.landing.opl)
      return { ok: false, reason: 'fail_closed_no_true_ray_bundle_landing' };
    if (!Number.isFinite(+opts.ELP_mm) || +opts.ELP_mm <= 0)
      return { ok: false, reason: 'fail_closed_invalid_ELP' };
    if (!opts.ELPSource)
      return { ok: false, reason: 'fail_closed_undocumented_ELP_source' };

    var transportFn = opts.transportFn
      || (typeof globalThis !== 'undefined' && globalThis.AIOLsciIOLPlaneTransportPropagate)
      || null;
    if (typeof transportFn !== 'function')
      return { ok: false, reason: 'transport_module_unavailable' };

    // R294e — DECLARED INPUT CONVENTION, never inferred.
    //
    // The transport verifies the caller's corneal wavefront against
    // landing.cornealBaseOPD, which is built as −rt.opl_um. The gates feed
    // −rt.opl_um and correlate +1. The APPLICATION feeds rt.opl_um itself and
    // correlates −1, so every real run was refused with
    // `corneal_wavefront_sign_mismatch`. The two conventions are exact
    // negatives of one another.
    //
    // The caller now SAYS which one it uses; the model converts explicitly and
    // records it. The sign guard downstream is untouched and still verifies —
    // it remains a check, not something this bypasses.
    var conv = opts.corneaOPDConvention || 'negated_raytrace_opl';
    if (['negated_raytrace_opl', 'raytrace_opl_um'].indexOf(conv) < 0)
      return { ok: false, reason: 'unknown_cornea_opd_convention:' + conv };
    var corneaIn = opts.corneaOPD;
    if (conv === 'raytrace_opl_um') {
      corneaIn = new Float64Array(N);
      for (var ci = 0; ci < N; ci++) {
        corneaIn[ci] = Number.isFinite(opts.corneaOPD[ci]) ? -opts.corneaOPD[ci] : NaN;
      }
    }

    // 1. v1 transport — the ONLY plane change. Q/beam magnification is never
    //    applied on this path (exclusivity contract R243/R245).
    var tr = transportFn(corneaIn, { X: grid.X, Y: grid.Y, mask: grid.mask },
      +opts.ELP_mm, { nAq: opts.nAq || 1.336, keepInputGrid: true, landing: opts.landing,
        requireTrueRayBundle: true, requireClinicalWConvention: true });
    if (!tr || !tr.ok) return { ok: false, reason: 'transport_failed:' + (tr && tr.reason) };
    if (!tr.usedRayBundle || !tr.usedTrueOPL)
      return { ok: false, reason: 'fail_closed_transport_without_true_ray_bundle' };

    // 2. combine cornea@IOL + posed implant (+ toric) BEFORE any focus
    //    (auditor rule 3). implantOPD is consumed as-is: tilt / decentration /
    //    rotation / centres were applied upstream by sampleImplant with the
    //    authoritative pose. This module must not touch them.
    var beamCenter = tr.beamCenterWorld_mm || opts.landing.beamCenterWorld_mm;
    if (!beamCenter || !Number.isFinite(+beamCenter.x) || !Number.isFinite(+beamCenter.y))
      return { ok:false, reason:'missing_target_beam_center_world' };
    var XWorldTarget = new Float64Array(N), YWorldTarget = new Float64Array(N);
    for (var iw=0;iw<N;iw++) {
      XWorldTarget[iw]=grid.X[iw]+(+beamCenter.x);
      YWorldTarget[iw]=grid.Y[iw]+(+beamCenter.y);
    }
    // R297 — pre-repair the posed maps in the SOURCE frame, where a resampling
    // artefact is still ONE node. Applied only when the map is about to be
    // resampled; a map already declared in the target frame is handled by the
    // combined-field repair below, so no node is ever repaired twice.
    var _capIn = Number.isFinite(+(opts.maxIsolatedHoleRepair))
      ? +(opts.maxIsolatedHoleRepair) : 8;
    var posedInputRepair = { implant: 0, toric: 0, cap: _capIn, aborted: false };
    var implantIn = opts.implantOPD, toricIn = opts.toricOPD;
    if (implantIn && opts.implantOPDFrame === 'source_world_grid') {
      var _ri = _repairIsolatedHoles(implantIn, grid.mask, n, _capIn);
      implantIn = _ri.values;
      posedInputRepair.implant = _ri.repaired;
      if (_ri.aborted) posedInputRepair.aborted = true;
    }
    if (toricIn && opts.toricOPDFrame === 'source_world_grid') {
      var _rt2 = _repairIsolatedHoles(toricIn, grid.mask, n, _capIn);
      toricIn = _rt2.values;
      posedInputRepair.toric = _rt2.repaired;
      if (_rt2.aborted) posedInputRepair.aborted = true;
    }

    var implantAligned = implantIn ? _alignPosedOPDToTargetWorld(
      implantIn, opts.implantOPDFrame, grid, XWorldTarget, YWorldTarget, n) : null;
    if (implantAligned && !implantAligned.ok) return implantAligned;
    var toricAligned = toricIn ? _alignPosedOPDToTargetWorld(
      toricIn, opts.toricOPDFrame, grid, XWorldTarget, YWorldTarget, n) : null;
    if (toricAligned && !toricAligned.ok) return toricAligned;

    var W = new Float64Array(N), M = new Uint8Array(N);
    var hasImplant = !!implantAligned;
    var hasToric = !!toricAligned;
    var nSup = 0;
    for (var i = 0; i < N; i++) {
      if (!tr.mask[i] || !Number.isFinite(tr.opd[i])) { W[i] = NaN; M[i] = 0; continue; }
      var w = tr.opd[i];
      if (hasImplant) {
        if (!Number.isFinite(implantAligned.values[i])) { W[i] = NaN; M[i] = 0; continue; }
        w += implantAligned.values[i];
      }
      if (hasToric) {
        if (!Number.isFinite(toricAligned.values[i])) { W[i] = NaN; M[i] = 0; continue; }
        w += toricAligned.values[i];
      }
      W[i] = w; M[i] = 1; nSup++;
    }
    if (nSup < 24) return { ok: false, reason: 'combined_support_too_small' };

    // R295b — CONTROLLED REPAIR OF ISOLATED INTERIOR HOLES.
    //
    // A single node that is invalid while ALL FOUR of its neighbours are valid
    // is an interpolation artefact (one missing sample in the implant map, one
    // ray that failed a clamp), not missing physics. The R266 Clareon loader
    // already repairs exactly this on the vendored map; the production
    // sampleImplant does not, so a real Pentacam cornea reached the topology
    // guard with one interior hole and the whole run was refused.
    //
    // The repair is deliberately narrow and fully declared:
    //   * ONLY nodes whose 4 neighbours are all valid — a cluster is never
    //     bridged, and a hole touching the support edge is never filled;
    //   * capped: beyond the cap the field is refused as before, because many
    //     holes mean something is actually wrong;
    //   * counted and reported on the field, never silent.
    var maxRepair = Number.isFinite(+(opts.maxIsolatedHoleRepair))
      ? +(opts.maxIsolatedHoleRepair) : 8;
    var repaired = 0, repairAborted = false;
    (function () {
      var cand = [];
      for (var y = 1; y < n - 1 && !repairAborted; y++) {
        for (var x = 1; x < n - 1; x++) {
          var k = y * n + x;
          if (M[k]) continue;
          if (!grid.mask[k]) continue;                 // outside the pupil: not a hole
          if (!(M[k - 1] && M[k + 1] && M[k - n] && M[k + n])) continue;
          var a = W[k - 1], b = W[k + 1], c = W[k - n], d = W[k + n];
          if (![a, b, c, d].every(Number.isFinite)) continue;
          cand.push([k, 0.25 * (a + b + c + d)]);
          if (cand.length > maxRepair) { repairAborted = true; break; }
        }
      }
      if (repairAborted) return;
      for (var i2 = 0; i2 < cand.length; i2++) {
        W[cand[i2][0]] = cand[i2][1];
        M[cand[i2][0]] = 1;
        nSup++; repaired++;
      }
    })();


    // 3. ONE focus policy on the combined field: natural_combined_field
    var ptd = fitPTD(W, M, grid.X, grid.Y);
    if (!ptd) return { ok: false, reason: 'focus_fit_singular' };
    var Wref = new Float64Array(N);
    for (var k2 = 0; k2 < N; k2++) {
      if (!M[k2]) { Wref[k2] = NaN; continue; }
      var x = grid.X[k2], y = grid.Y[k2];
      Wref[k2] = W[k2] - (ptd.piston + ptd.tiltX * x + ptd.tiltY * y + ptd.defocus * (x * x + y * y));
    }

    // 4. fail-closed diagnostics
    var topo = maskTopology(M, n);
    if (topo.components !== 1)
      return { ok: false, reason: 'fail_closed_mask_components_' + topo.components };
    if (topo.holes !== 0) {
      // R297 — a bare count told us nothing. When a hole survives BOTH repairs,
      // say how big it is, where it is, and WHICH input is missing there, so the
      // next diagnosis starts from a measurement instead of a guess.
      var _holeDiag = (function () {
        var seen2 = new Uint8Array(N), comps = [];
        for (var s = 0; s < N; s++) {
          if (M[s] || seen2[s]) continue;
          var sx = s % n, sy = (s - sx) / n;
          if (sx === 0 || sy === 0 || sx === n - 1 || sy === n - 1) continue;
          var st = [s], nodes = [], touchesBorder = false;
          seen2[s] = 1;
          while (st.length) {
            var k3 = st.pop(); nodes.push(k3);
            var x3 = k3 % n, y3 = (k3 - x3) / n;
            if (x3 === 0 || y3 === 0 || x3 === n - 1 || y3 === n - 1) touchesBorder = true;
            var nb3 = [];
            if (x3 > 0) nb3.push(k3 - 1); if (x3 < n - 1) nb3.push(k3 + 1);
            if (y3 > 0) nb3.push(k3 - n); if (y3 < n - 1) nb3.push(k3 + n);
            for (var q = 0; q < nb3.length; q++)
              if (!seen2[nb3[q]] && !M[nb3[q]]) { seen2[nb3[q]] = 1; st.push(nb3[q]); }
          }
          if (touchesBorder) continue;                 // exterior, not an interior hole
          var cause = { transport: 0, implant: 0, toric: 0, outsidePupil: 0 };
          for (var q2 = 0; q2 < nodes.length; q2++) {
            var k4 = nodes[q2];
            if (!grid.mask[k4]) cause.outsidePupil++;
            if (!tr.mask[k4] || !Number.isFinite(tr.opd[k4])) cause.transport++;
            if (hasImplant && !Number.isFinite(implantAligned.values[k4])) cause.implant++;
            if (hasToric && !Number.isFinite(toricAligned.values[k4])) cause.toric++;
          }
          var bb = { x0: n, x1: -1, y0: n, y1: -1 };
          for (var q3 = 0; q3 < nodes.length; q3++) {
            var bx = nodes[q3] % n, by = (nodes[q3] - bx) / n;
            if (bx < bb.x0) bb.x0 = bx; if (bx > bb.x1) bb.x1 = bx;
            if (by < bb.y0) bb.y0 = by; if (by > bb.y1) bb.y1 = by;
          }
          var pitch = (n > 1 && Number.isFinite(grid.X[1] - grid.X[0]))
            ? Math.abs(grid.X[1] - grid.X[0]) : NaN;
          comps.push({ size: nodes.length, cause: cause, bbox: bb,
            extent_mm: Number.isFinite(pitch)
              ? { w: (bb.x1 - bb.x0 + 1) * pitch, h: (bb.y1 - bb.y0 + 1) * pitch } : null,
            firstNode: { ix: nodes[0] % n, iy: (nodes[0] - nodes[0] % n) / n } });
          if (comps.length >= 6) break;
        }
        return comps;
      })();
      return { ok: false, reason: 'fail_closed_mask_interior_holes_' + topo.holes,
        holeDiagnostics: _holeDiag,
        posedInputRepair: posedInputRepair,
        isolatedHoleRepair: { repaired: repaired, aborted: repairAborted, cap: maxRepair,
          note: repairAborted
            ? 'More than ' + maxRepair + ' isolated holes: repair refused, this is not an artefact.'
            : 'Remaining holes are not ISOLATED (a cluster, or touching the support edge) '
              + 'and are never bridged.' } };
    }

    // 4b. R283 / P0-3 — BLOCKING physical runtime gates.
    //
    // Measured on 384 configurations (tools/r283_probe_runtime_thresholds.js):
    // ray coverage was 100.000 % everywhere, so 99.5 % is a genuine floor and
    // not a fitted number; the phase step, however, exceeded half a wave in 53
    // of those 384 cases (47 at gridN 128). Those PSFs were aliased and nothing
    // said so. From here on they are refused, with the grid that would fix it.
    //
    // The opt-out exists for research harnesses that deliberately explore the
    // undersampled regime. It is explicit, it is recorded on the field, and it
    // is never the default.
    // R294 — POLICY, not a binary switch.
    //
    // P0-3 originally made these gates refuse outright. That was wrong for the
    // interactive application: a real toric cornea at 5 mm on the production
    // default grid (gridN 128) exceeds half a wave per pixel, so EVERY run was
    // refused, simulateResidualCase returned blocked with an empty tfRows, and
    // the user saw a progress bar sweep and nothing else — with no message.
    // The measurement was right; making it fatal by default was not.
    //
    //   'warn'  (default) — the field IS produced, the violations are attached
    //                       and reported. The result is usable and honest.
    //   'block'           — fail-closed. Correct for gates and harnesses.
    //   'off'             — no evaluation at all (still recorded as such).
    var gcfg = opts.runtimeGates || {};
    var gatesPolicy = gcfg.policy;
    if (gatesPolicy == null) gatesPolicy = (gcfg.enabled === false) ? 'off' : 'warn';
    if (['off', 'warn', 'block'].indexOf(gatesPolicy) < 0)
      return { ok: false, reason: 'unknown_runtime_gate_policy:' + gatesPolicy };
    var gatesEnabled = gatesPolicy !== 'off';
    var minCoverage_pct = Number.isFinite(+gcfg.minRayCoverage_pct) ? +gcfg.minRayCoverage_pct : 99.5;
    var maxPhaseStepP99 = Number.isFinite(+gcfg.maxPhaseStepP99_waves) ? +gcfg.maxPhaseStepP99_waves : 0.5;
    var lambda_um = Number.isFinite(+opts.wavelength_um) ? +opts.wavelength_um : 0.555;

    var coverage_pct = Number.isFinite(+opts.landing.rayCoverage_pct)
      ? +opts.landing.rayCoverage_pct : null;
    var nNonFiniteInMask = 0;
    for (var kf = 0; kf < N; kf++) if (M[kf] && !Number.isFinite(Wref[kf])) nNonFiniteInMask++;
    var pstep = phaseStepStats(Wref, M, n, lambda_um);

    var violations = [];
    if (coverage_pct === null) {
      violations.push({ gate: 'ray_coverage', reason: 'not_reported_by_landing' });
    } else if (coverage_pct < minCoverage_pct) {
      violations.push({ gate: 'ray_coverage', measured_pct: coverage_pct,
        threshold_pct: minCoverage_pct });
    }
    if (nNonFiniteInMask > 0) {
      violations.push({ gate: 'finite_phase_in_mask', nNonFinite: nNonFiniteInMask });
    }
    if (!pstep.ok) {
      violations.push({ gate: 'phase_step', reason: pstep.reason });
    } else if (pstep.p99 >= maxPhaseStepP99) {
      violations.push({ gate: 'phase_step_p99', measured_waves: pstep.p99,
        threshold_waves: maxPhaseStepP99,
        edgesAboveHalfWave_pct: pstep.edgesAboveHalfWave_pct,
        suggestedGridN: _suggestGridN(n, pstep.p99, maxPhaseStepP99),
        note: 'The pupil phase is undersampled: the PSF would be aliased and the '
            + 'MTF wrong. Increase gridN (radix-2) or reduce the aperture.' });
    }

    var runtimeGatesBlock = {
      contract: 'R283_runtime_physical_gates_v1',
      policy: gatesPolicy,
      enabled: gatesEnabled,
      thresholds: { minRayCoverage_pct: minCoverage_pct,
                    maxPhaseStepP99_waves: maxPhaseStepP99,
                    wavelength_um: lambda_um },
      measured: { rayCoverage_pct: coverage_pct,
                  nonFinitePhaseInMask: nNonFiniteInMask,
                  phaseStep: pstep.ok ? pstep : null },
      violations: violations,
      passed: violations.length === 0,
      overridden: false
    };

    if (violations.length) {
      if (gatesPolicy === 'block') {
        return { ok: false,
          reason: 'fail_closed_runtime_gate_' + violations.map(function (v) { return v.gate; }).join('+'),
          runtimeGates: runtimeGatesBlock };
      }
      runtimeGatesBlock.overridden = true;
      runtimeGatesBlock.overrideReason = String(gcfg.overrideReason
        || (gatesPolicy === 'warn' ? 'policy_warn_result_produced_with_warning' : 'unspecified'));
      // A human-readable, ACTIONABLE warning: what failed, by how much, and the
      // grid that would fix it. This is what must reach the user instead of an
      // empty result.
      var ps = violations.filter(function (v) { return v.gate === 'phase_step_p99'; })[0];
      runtimeGatesBlock.warning = 'Champ v1 sous-échantillonné : '
        + violations.map(function (v) { return v.gate; }).join(', ')
        + (ps ? ' — marche de phase p99 = ' + ps.measured_waves.toFixed(3)
                + ' onde/pixel (seuil ' + ps.threshold_waves + '). La PSF est aliasée ; '
                + 'passer gridN à ' + ps.suggestedGridN + ' corrigerait ce cas.' : '')
        + ' Résultat produit malgré tout (politique « warn ») : à interpréter avec prudence.';
    }

    // R275 — the aperture this field was actually built from (corneal plane).
    var sourcePupilDiameter = NaN;
    (function () {
      var mx = 0, seen = false;
      for (var i = 0; i < N; i++) {
        if (!grid.mask[i]) continue;
        var ax = Math.abs(grid.X[i]), ay = Math.abs(grid.Y[i]);
        if (Number.isFinite(ax) && ax > mx) { mx = ax; seen = true; }
        if (Number.isFinite(ay) && ay > mx) { mx = ay; seen = true; }
      }
      if (seen && mx > 0) sourcePupilDiameter = 2 * mx;
      if (Number.isFinite(+opts.sourcePupilDiameter_mm) && +opts.sourcePupilDiameter_mm > 0)
        sourcePupilDiameter = +opts.sourcePupilDiameter_mm;
      else if (Number.isFinite(+grid.pupilDiamMm) && +grid.pupilDiamMm > 0) sourcePupilDiameter = +grid.pupilDiamMm;
      else if (Number.isFinite(+grid.R_mm) && +grid.R_mm > 0) sourcePupilDiameter = 2 * (+grid.R_mm);
    })();

    return {
      ok: true,
      modelVersion: MODEL_VERSION,
      contractVersion: CONTRACT_VERSION,
      focusPolicy: FOCUS_POLICY,
      shadowOnly: true,
      W_um: Wref,                       // combined field, single PTD removed
      mask: M,
      X: grid.X, Y: grid.Y,             // beam-centred local FFT coordinates
      XLocal: grid.X, YLocal: grid.Y,
      XWorld: XWorldTarget, YWorld: YWorldTarget,
      beamCenterWorld_mm: { x:+beamCenter.x, y:+beamCenter.y },
      naturalFocus: {                   // physics output — NEVER re-centered
        defocusVergence_D: ptd.defocusVergence_D,
        piston_um: ptd.piston, tiltX: ptd.tiltX, tiltY: ptd.tiltY,
        fitSource: ptd.fitSource || 'unknown',
        note: 'Display alignment (peaks to 0 D) must be a graphic translation applied AFTER this field; it never modifies W_um.'
      },
      transport: {
        R_corneal_mm: tr.R_corneal_mm, R_iol_mm: tr.R_iol_mm,
        shrinkage_pct: tr.shrinkage_pct,
        carrier: tr.carrier || null,          // R285 — carrier scalings (S_astig)
        beamHalfX_mm: tr.beamHalfX_mm, beamHalfY_mm: tr.beamHalfY_mm,
        usedRayBundle: tr.usedRayBundle, usedTrueOPL: tr.usedTrueOPL,
        usedModificationTransport: tr.usedModificationTransport
      },
      runtimeGates: runtimeGatesBlock,
      corneaOPDConvention: conv,
      isolatedHoleRepair: { repaired: repaired, cap: maxRepair, aborted: repairAborted },
      posedInputRepair: posedInputRepair,
      corneaOPDNegatedForTransport: (conv === 'raytrace_opl_um'),
      composition: { hasImplant: hasImplant, hasToric: hasToric, nSupport: nSup, topology: topo,
        implantFrame: opts.implantOPDFrame || null, toricFrame: opts.toricOPDFrame || null,
        implantResampledToTargetWorld: !!(implantAligned && implantAligned.resampled),
        toricResampledToTargetWorld: !!(toricAligned && toricAligned.resampled) },
      pose: {
        preserved: true,
        contract: 'The authoritative pose is applied upstream. Source-world posed OPDs are resampled onto target-world coordinates (beam-centre + XLocal/YLocal) without re-applying tilt/decentration/rotation.',
        ELP_mm: +opts.ELP_mm, ELPSource: String(opts.ELPSource)
      },
      // R275 — self-describing landing block. A consumer (pupil geometry,
      // reports) may only use these landings if the recorded source pupil and
      // plane depth MATCH what it is annotating; this is what makes a stale or
      // cross-pupil reuse impossible. The arrays are references, not copies.
      landingXt: opts.landing.Xt,
      landingYt: opts.landing.Yt,
      landingValid: opts.landing.valid,
      sourcePupilDiameter_mm: sourcePupilDiameter,
      planeDepth_mm: +opts.ELP_mm,
      axisFrame: 'raw_grid_world_vertex_centred',
      eyeSideAtRun: opts.eyeSide || null,
      poseId: opts.poseId || null,
      runId: opts.runId || null,
      qPolicy: {
        cylinderMagnification: 1, inputScaleAlongAxis: 1, inputScalePerpendicular: 1,
        beamMagnification: 1, kPlaneConversion: 'off', q: 'diagnostic_only'
      },
      provenance: {
        rev: 'R266', frozen: true,
        upstream: tr.modelVersion,
        anchors_R265b: 'sph3.49 0.99/0.99/0.97×Zemax; sph5.24 1.08/1.45/1.18, spread 0.303 vs 0.394 D; toric sep 3.441/3.485 vs 3.419/3.414 D'
      }
    };
  }

  // ---- R288 / P0-1: bridge to the R238 IOLPlaneField v2 contract -----------
  // The atomic run context (core/iolPlaneTransport.js) validates its input
  // against the R238 v2 field contract. The frozen model produces a leaner
  // object, so this adapter presents the SAME arrays under that contract —
  // by reference, never by copy, and without inventing anything:
  //   * amplitude is uniform 1 inside the mask, because v1 has NO physical
  //     amplitude model (no Jacobian, no SCE, no transmission, no clipping).
  //     That is declared in `diagnostics.amplitudeModel`, not hidden.
  //   * the target plane is the NOMINAL AXIAL plane at the physical ELP; the
  //     pose is applied upstream by sampleImplant (architecture B).
  function toIOLPlaneFieldV2(field, opts) {
    opts = opts || {};
    if (!field || field.ok !== true) return { ok: false, reason: 'field_not_ok' };
    var N = field.W_um.length, n = Math.round(Math.sqrt(N));
    if (n * n !== N) return { ok: false, reason: 'non_square_field' };
    var amp = new Float64Array(N);
    for (var i = 0; i < N; i++) amp[i] = field.mask[i] ? 1 : 0;
    var bc = field.beamCenterWorld_mm;
    return {
      ok: true,
      contractVersion: 'R238_iol_plane_field_v2',
      corneaOPD_um: field.W_um,
      mask: field.mask,
      amplitude: amp,
      beamCenterWorld_mm: { x: +bc.x, y: +bc.y, z: +field.planeDepth_mm },
      targetPlane: {
        point:  { x: 0, y: 0, z: +field.planeDepth_mm },
        normal: { x: 0, y: 0, z: 1 },
        basisX: { x: 1, y: 0, z: 0 },
        basisY: { x: 0, y: 1, z: 0 }
      },
      sourcePupil: {
        diameter_mm: +field.sourcePupilDiameter_mm,
        apexPupilOffset_mm: {
          x: Number.isFinite(+opts.apexPupilOffsetX_mm) ? +opts.apexPupilOffsetX_mm : 0,
          y: Number.isFinite(+opts.apexPupilOffsetY_mm) ? +opts.apexPupilOffsetY_mm : 0
        }
      },
      grid: {
        n: n, gridN: n,
        X: field.XLocal, Y: field.YLocal,
        XLocal: field.XLocal, YLocal: field.YLocal,
        XWorld: field.XWorld, YWorld: field.YWorld,
        mask: field.mask,
        coordinateFrame: 'beam_centred_local_fft_grid',
        apertureOffsetConsumed: true,
        apertureConsumesApexPupilOffset: true,
        worldCoordinatesAuthoritative: true,
        apertureCx: +bc.x, apertureCy: +bc.y,
        sourceApertureCx: Number.isFinite(+opts.sourceApertureCx) ? +opts.sourceApertureCx : 0,
        sourceApertureCy: Number.isFinite(+opts.sourceApertureCy) ? +opts.sourceApertureCy : 0,
        aperturePlane: 'iol_target_plane',
        sourceAperturePlane: 'corneal_source_plane'
      },
      diagnostics: {
        bridge: {
          acceptedForShadowUse: true,
          poseApplicationContract: 'architecture_B_nominal_axial_plane_pose_in_sampleImplant'
        },
        amplitudeModel: 'uniform_unity_no_physical_amplitude_in_v1',
        runtimeGates: field.runtimeGates || null
      },
      provenance: {
        iolPlaneFieldContract: 'R238_iol_plane_field_v2',
        opticalModelVersion: field.modelVersion,
        focusPolicy: field.focusPolicy,
        ELP_mm: field.pose && field.pose.ELP_mm,
        ELPSource: field.pose && field.pose.ELPSource,
        adapter: 'R288_frozen_v1_to_iol_plane_field_v2'
      }
    };
  }

  // The runtime cylinder trace the atomic context demands for the stages that
  // could hide a double amplification. Every value is READ from the field, so
  // the trace cannot drift from what was actually computed.
  function runtimeCylinderTrace(field) {
    if (!field || field.ok !== true) return null;
    var q = field.qPolicy || {};
    return {
      transportFieldUsed: true,
      physicalTransportApplied: true,
      seedSource: 'fit_astig_on_transported_iol_plane_opd',
      siaApplicationPlane: 'corneal_before_physical_transport',
      sourceCorneaField: 'transported_iol_plane_field',
      candidateInputScaling: 'identity',
      beamTransform: {
        cylinderMagnification: q.cylinderMagnification,
        scaleAlongAxis: q.inputScaleAlongAxis,
        scalePerpendicular: q.inputScalePerpendicular
      },
      appliedCornealToIolRatio: 1,
      legacyKPlaneConversionApplied: false,
      legacySecondOrderRestored: false
    };
  }

  // ---- vergence on the field coordinates (through-focus) --------------------
  function applyVergence(field, L_D) {
    var N = field.W_um.length, out = new Float64Array(N);
    for (var i = 0; i < N; i++) {
      out[i] = (field.mask[i] && Number.isFinite(field.W_um[i]))
        ? field.W_um[i] + 0.5 * L_D * (field.X[i] * field.X[i] + field.Y[i] * field.Y[i])
        : NaN;
    }
    return out;
  }

  // read back the defocus vergence of an arbitrary W on the field support
  function fitVergence(field, W) {
    var ptd = fitPTD(W, field.mask, field.X, field.Y);
    return ptd ? ptd.defocusVergence_D : NaN;
  }

  // ---- guarded PSF input (kernels untouched, guard mandatory) ---------------
  function preparePSFInput(field, gridN, padFactor, W_override) {
    var W = W_override || field.W_um;
    assertFFTContract(gridN, padFactor, [W, field.mask]);
    var nNaN = 0, nM = 0;
    for (var i = 0; i < W.length; i++) {
      if (!field.mask[i]) continue;
      nM++;
      if (!Number.isFinite(W[i])) nNaN++;
    }
    if (nNaN > 0)
      throw new Error('[' + MODEL_VERSION + '] fail-closed: ' + nNaN + '/' + nM
        + ' non-finite OPD samples inside the mask. No PSF is produced.');
    return { W: W, mask: field.mask, gridN: gridN, padFactor: padFactor };
  }

  var API = {
    MODEL_VERSION: MODEL_VERSION,
    CONTRACT_VERSION: CONTRACT_VERSION,
    FOCUS_POLICY: FOCUS_POLICY,
    assertFFTContract: assertFFTContract,
    fitPTD: fitPTD,
    maskTopology: maskTopology,
    phaseStepStats: phaseStepStats,
    toIOLPlaneFieldV2: toIOLPlaneFieldV2,
    runtimeCylinderTrace: runtimeCylinderTrace,
    composeCombinedField: composeCombinedField,
    applyVergence: applyVergence,
    fitVergence: fitVergence,
    preparePSFInput: preparePSFInput
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (typeof window !== 'undefined') window.AIOLsciAstigPhysicalFocusV1 = API;
  if (typeof globalThis !== 'undefined') globalThis.AIOLsciAstigPhysicalFocusV1 = API;
})();
