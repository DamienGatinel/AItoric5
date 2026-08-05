'use strict';
// ============================================================================
//  iolPlaneTransportPropagate.js — R267a: "IOL-plane ray-bundle" propagation
//  option for AIOLSci (Research / validation).
// ============================================================================
//  Same call contract as window.toricOptimizer.propagateCorneaOPDFull:
//     propagate(corneaOPD, grid, ELP_mm, opts) -> { opd, mask, R_iol_mm, ... }
//  but transports the corneal OPD to the IOL plane by REMAPPING each pupil
//  sample along its aqueous ray (slope = -(1/n) ∇W), then resampling onto a
//  regular beam-centred grid with the audited structured resampler
//  (globalThis.AIOLsciStructuredResampler, R236a: fold detection, boundary
//  recovery, flux-conserving amplitude).  The astigmatism magnification emerges
//  from the physical beam compression, giving the ray-bundle IOL-plane cylinder
//  instead of the paraxial value.
//
//  This is a shadow / research presentation option.  It does NOT modify any
//  protected kernel.  Legacy remains the default and is untouched.
// ============================================================================
(function () {
  // Least-squares fit of W ≈ c0 + cx·x + cy·y + cxx·x² + cyy·y² + cxy·xy over
  // the valid samples at coords (Xc,Yc). Returns [c0,cx,cy,cxx,cyy,cxy] or null.
  function _fitQuadratic(Xc, Yc, W, valid, N) {
    var AtA = [], Atb = new Float64Array(6), p, qi;
    for (p = 0; p < 6; p++) { AtA.push(new Float64Array(6)); }
    for (var i = 0; i < N; i++) {
      if (!valid[i] || !Number.isFinite(W[i])) continue;
      var x = Xc[i], y = Yc[i];
      var b = [1, x, y, x*x, y*y, x*y];
      for (p = 0; p < 6; p++) { for (qi = 0; qi < 6; qi++) AtA[p][qi] += b[p]*b[qi]; Atb[p] += b[p]*W[i]; }
    }
    // Gaussian elimination with partial pivoting on the 6×7 augmented system.
    var M = [];
    for (p = 0; p < 6; p++) { var row = new Float64Array(7); for (qi = 0; qi < 6; qi++) row[qi] = AtA[p][qi]; row[6] = Atb[p]; M.push(row); }
    for (var col = 0; col < 6; col++) {
      var piv = col, best = Math.abs(M[col][col]);
      for (var r = col + 1; r < 6; r++) { var v = Math.abs(M[r][col]); if (v > best) { best = v; piv = r; } }
      if (best < 1e-12) return null;
      if (piv !== col) { var tmp = M[col]; M[col] = M[piv]; M[piv] = tmp; }
      var d = M[col][col];
      for (qi = col; qi < 7; qi++) M[col][qi] /= d;
      for (r = 0; r < 6; r++) { if (r === col) continue; var f = M[r][col]; if (f === 0) continue; for (qi = col; qi < 7; qi++) M[r][qi] -= f * M[col][qi]; }
    }
    return [M[0][6], M[1][6], M[2][6], M[3][6], M[4][6], M[5][6]];
  }

  function _grad(W, mask, n, dx) {
    // central differences on the regular pupil grid; NaN-safe.
    var N = n * n, gx = new Float64Array(N), gy = new Float64Array(N);
    for (var j = 0; j < n; j++) {
      for (var i = 0; i < n; i++) {
        var k = j * n + i;
        if (!mask[k] || !Number.isFinite(W[k])) { gx[k] = NaN; gy[k] = NaN; continue; }
        var xm = (i > 0 && mask[k - 1] && Number.isFinite(W[k - 1])) ? W[k - 1] : W[k];
        var xp = (i < n - 1 && mask[k + 1] && Number.isFinite(W[k + 1])) ? W[k + 1] : W[k];
        var ym = (j > 0 && mask[k - n] && Number.isFinite(W[k - n])) ? W[k - n] : W[k];
        var yp = (j < n - 1 && mask[k + n] && Number.isFinite(W[k + n])) ? W[k + n] : W[k];
        var di = ((i > 0 && i < n - 1) ? 2 : 1) * dx;
        var dj = ((j > 0 && j < n - 1) ? 2 : 1) * dx;
        gx[k] = (xp - xm) / di; gy[k] = (yp - ym) / dj;
      }
    }
    return { gx: gx, gy: gy };
  }

  function _correlationOnSupport(a, b, support, N) {
    var ma = 0, mb = 0, n = 0;
    for (var i = 0; i < N; i++) {
      if (!support[i] || !Number.isFinite(a[i]) || !Number.isFinite(b[i])) continue;
      ma += a[i]; mb += b[i]; n++;
    }
    if (n < 12) return NaN;
    ma /= n; mb /= n;
    var dot = 0, aa = 0, bb = 0;
    for (var j = 0; j < N; j++) {
      if (!support[j] || !Number.isFinite(a[j]) || !Number.isFinite(b[j])) continue;
      var da = a[j] - ma, db = b[j] - mb;
      dot += da * db; aa += da * da; bb += db * db;
    }
    return (aa > 0 && bb > 0) ? dot / Math.sqrt(aa * bb) : NaN;
  }

  // corneaOPD: Float64Array(n*n) in µm (clinical W = -OPL convention).
  // grid: { X, Y, mask } in mm.  ELP_mm: cornea→IOL distance.  opts.nAq default 1.336.
  function propagateCorneaOPD_raybundle(corneaOPD, grid, ELP_mm, opts) {
    opts = opts || {};
    var X = grid.X, Y = grid.Y, mask = grid.mask;
    var N = X.length, n = Math.round(Math.sqrt(N));
    if (n * n !== N) return { ok: false, reason: 'non_square_pupil_grid' };
    var nAq = Number.isFinite(+opts.nAq) ? +opts.nAq : 1.336;
    var d = +ELP_mm;
    if (!Number.isFinite(d) || d <= 0 || d > 20) {
      return { ok: false, reason: 'invalid_physical_iol_plane_distance' };
    }
    // pupil pitch (mm)
    var dx = Math.abs(X[1] - X[0]) || (2 * (Math.abs(X[0]) || 1) / (n - 1));

    var Xs = new Float64Array(N), Ys = new Float64Array(N);
    var Xt = new Float64Array(N), Yt = new Float64Array(N);
    var W = new Float64Array(N); var valid = new Uint8Array(N);
    var cx = 0, cy = 0, nc = 0;

    // -- Landing coordinates at the IOL plane --------------------------------
    // Preferred: TRUE double-surface ray bundle (opts.landing = {Xt,Yt,valid}),
    // supplied by optics.corneaIOLPlaneRayLanding. Smooth and fold-free because
    // the beam is far pre-focus at the IOL plane. The passed corneaOPD is
    // carried as the transported phase, so toric-corrected / SIA-modified
    // corneas are preserved.
    // Fallback: derive the ray slope from the corneal OPD gradient (folds on
    // strongly defocused OPD → speckle; Research approximation only).
    var landing = opts.landing && opts.landing.Xt && opts.landing.Yt ? opts.landing : null;
    if (opts.requireTrueRayBundle === true && !landing) {
      return { ok: false, reason: 'true_ray_bundle_required_no_gradient_fallback' };
    }
    if (landing && opts.requireTrueRayBundle === true) {
      if (landing.trueOPLAtTargetPlane !== true || landing.wavefrontConvention !== 'clinical_W_equals_minus_OPL') {
        return { ok: false, reason: 'unverified_target_plane_opl_contract' };
      }
    }
    var usedRayBundle = false;
    if (landing) {
      usedRayBundle = true;
      for (var kk = 0; kk < N; kk++) {
        Xs[kk] = X[kk]; Ys[kk] = Y[kk];
        var okL = !!mask[kk] && Number.isFinite(corneaOPD[kk])
          && (!landing.valid || landing.valid[kk]) && Number.isFinite(landing.Xt[kk]) && Number.isFinite(landing.Yt[kk]);
        if (!okL) { valid[kk] = 0; W[kk] = NaN; Xt[kk] = NaN; Yt[kk] = NaN; continue; }
        Xt[kk] = landing.Xt[kk]; Yt[kk] = landing.Yt[kk];
        W[kk] = corneaOPD[kk];
        valid[kk] = 1; cx += Xt[kk]; cy += Yt[kk]; nc++;
      }
    } else {
      var g = _grad(corneaOPD, mask, n, dx);
      for (var kg = 0; kg < N; kg++) {
        var okG = !!mask[kg] && Number.isFinite(corneaOPD[kg]) && Number.isFinite(g.gx[kg]) && Number.isFinite(g.gy[kg]);
        Xs[kg] = X[kg]; Ys[kg] = Y[kg];
        if (!okG) { valid[kg] = 0; W[kg] = NaN; Xt[kg] = NaN; Yt[kg] = NaN; continue; }
        var sx = -(1e-3 / nAq) * g.gx[kg];
        var sy = -(1e-3 / nAq) * g.gy[kg];
        Xt[kg] = X[kg] + d * sx; Yt[kg] = Y[kg] + d * sy;
        W[kg] = corneaOPD[kg];
        valid[kg] = 1; cx += Xt[kg]; cy += Yt[kg]; nc++;
      }
    }
    if (nc < 12) return { ok: false, reason: 'insufficient_valid_rays' };
    cx /= nc; cy /= nc;
    // R267a — verify the caller's clinical wavefront sign against the base
    // W=-OPL returned by the same physical raytrace.  Small SIA/corneal deltas
    // preserve a strong positive correlation; an opposite sign is a hard error.
    var inputBaseCorrelation = NaN;
    if (landing && landing.cornealBaseOPD && landing.cornealBaseOPD.length === N) {
      inputBaseCorrelation = _correlationOnSupport(corneaOPD, landing.cornealBaseOPD, valid, N);
      if (Number.isFinite(inputBaseCorrelation) && inputBaseCorrelation < -0.5) {
        return { ok: false, reason: 'corneal_wavefront_sign_mismatch_expected_W_equals_minus_OPL',
          inputBaseCorrelation: inputBaseCorrelation };
      }
    } else if (opts.requireClinicalWConvention === true) {
      return { ok: false, reason: 'missing_base_wavefront_for_sign_contract' };
    }
    var pupilD = 2 * Math.max(Math.abs(X[0]), Math.abs(X[N - 1]));
    // Always recenter on the transported-beam centroid (removes the global
    // world-frame offset and any chief-ray tilt; a lateral pupil shift would
    // only tilt the PSF). keepInputGrid keeps the FULL corneal half-width and
    // n samples so the grid pitch — and therefore the MTF frequency scaling —
    // matches propagateCorneaOPDFull; the compressed beam sits centred inside.
    var beamHalf = 0;   // effective transported-beam half-width (for R_iol)
    var beamHalfX = 0, beamHalfY = 0;   // anisotropic (elliptical) half-widths
    for (var m = 0; m < N; m++) {
      if (!valid[m]) continue;
      Xt[m] -= cx; Yt[m] -= cy;
      var ax = Math.abs(Xt[m]), ay = Math.abs(Yt[m]);
      if (ax > beamHalfX) beamHalfX = ax;
      if (ay > beamHalfY) beamHalfY = ay;
      beamHalf = Math.max(beamHalf, ax, ay);
    }

    // -- Quadratic-carrier / HOA-residual split (R251b) ----------------------
    // R251 real-field capture proved the failure is NOT a holey mask (0 holes,
    // 1 component, checkerboard≈0) but PHASE ALIASING: carrying the raw corneal
    // OPD — which holds a strong quadratic carrier (defocus + astigmatism) —
    // through a large-compression bilinear splat piles samples whose phase
    // differs by ≫0.5 wave into the same target cell; averaging them destroys
    // the phase (50–73 % of adjacent steps exceeded 0.5 wave/pixel at 3–4 mm).
    // Fix (auditor-recommended): fit a quadratic carrier Q at the IOL plane
    // (this is where the astigmatism amplification lives, analytic → no
    // aliasing), splat ONLY the smooth HOA residual r = W − Q (gentle
    // gradients → safe), then reconstruct the field as Q(grid) + r_splat(grid).
    // R251c — amplify ONLY the astigmatism, never the spherical defocus.
    // The real-field capture showed the transported carrier had a huge defocus
    // (cxx≈cyy≈−23.6) amplified by ~1/m² through the compressed-frame fit. That
    // spherical amplification shifts best focus several diopters outside the
    // swept range → the PSF stays a big blurred blob in every column (the
    // "constant oval") and the steep carrier drives the vortex aliasing. The
    // clinical target is the CYLINDER, not the sphere. So:
    //   * fit the carrier in the SOURCE frame (legacy-consistent defocus+tilt);
    //   * fit it in the TARGET frame only to read the AMPLIFIED astigmatism;
    //   * rebuild the carrier = source defocus/tilt/piston + target astigmatism.
    // R252 — the ASTIGMATISM must come from the TRUE IOL-plane OPL, not the
    // carried corneal OPD. Fitting the astig from the carried corneal OPD in the
    // compressed frame couples too much of the huge corneal defocus into the
    // cylinder (validated: ×1.81 vs the physical ray-trace ×1.50). When the
    // caller supplies landing.opl (true IOL-plane optical path length, µm), use
    // it for the target-frame astig + HOA residual; keep the spherical defocus
    // from the source corneal OPD so best focus stays legacy-consistent.
    // R256 — transport corneal-plane MODIFICATIONS (SIA, toric correction) via
    // the SAME rays. The pipeline may pass a modified corneaOPD W; the base
    // corneal wavefront from the same ray trace is landing.cornealBaseOPD. The
    // modification delta = W − cornealBase is carried to the IOL plane and added
    // to the base IOL-plane OPL. No second Q/beam magnification is applied.
    var _hasOPL = !!(landing && landing.opl && landing.opl.length === N);
    var _hasBase = !!(landing && landing.cornealBaseOPD && landing.cornealBaseOPD.length === N);
    var _tgt, _usedModTransport = false;
    if (_hasOPL && _hasBase) {
      _tgt = new Float64Array(N);
      for (var _ti = 0; _ti < N; _ti++) {
        if (!valid[_ti]) { _tgt[_ti] = NaN; continue; }
        var _delta = (Number.isFinite(W[_ti]) && Number.isFinite(landing.cornealBaseOPD[_ti]))
          ? (W[_ti] - landing.cornealBaseOPD[_ti]) : 0;   // corneal-plane modification
        _tgt[_ti] = landing.opl[_ti] + _delta;             // base IOL OPL + carried modification
      }
      _usedModTransport = true;
    } else {
      _tgt = _hasOPL ? landing.opl : W;
    }
    var _cS = _fitQuadratic(X, Y, W, valid, N);          // source frame defocus/tilt (corneal OPD)
    var _cT = _fitQuadratic(Xt, Yt, _tgt, valid, N);     // target frame astig (true OPL + modification)
    if (!_cS || !_cT) return { ok: false, reason: 'quadratic_fit_singular' };
    // defocus & tilt & piston from SOURCE; astigmatism from TARGET
    var _Ssrc = 0.5 * (_cS[3] + _cS[4]);              // spherical defocus (µm/mm²)
    var _AxT  = 0.5 * (_cT[3] - _cT[4]);              // amplified astig 0/90
    var _AxyT = _cT[5];                               // amplified oblique astig
    var _cxxMix = _Ssrc + _AxT, _cyyMix = _Ssrc - _AxT, _cxyMix = _AxyT;
    var _c0 = _cS[0], _cx = _cS[1], _cy = _cS[2];
    // reconstructed IOL-plane carrier used for the field
    function Q(px, py) {
      return _c0 + _cx*px + _cy*py + _cxxMix*px*px + _cyyMix*py*py + _cxyMix*px*py;
    }
    // residual carrier used to extract the smooth HOA at the TARGET coords
    function Qt(px, py) {
      return _cT[0] + _cT[1]*px + _cT[2]*py + _cT[3]*px*px + _cT[4]*py*py + _cT[5]*px*py;
    }
    var _Asrc = 0.5 * (_cS[3] - _cS[4]);
    // R281a — diagnostic only: on a spherical cornea both source and target
    // astigmatism are numerical noise. Dividing noise by noise produced
    // impressive-looking but meaningless ratios (for example -81 or 1.48).
    // Gate the ratio relative to the dominant spherical carrier instead.
    var _astigNoiseFloor = Math.max(1e-10, 1e-8 * Math.abs(_Ssrc));
    var _amplRatio = Math.abs(_Asrc) > _astigNoiseFloor ? (_AxT / _Asrc) : null;
    var _c = { srcDefocus: _Ssrc, tgtDefocus: 0.5*(_cT[3]+_cT[4]),
      astigTgt: _AxT, astigSrc: _Asrc, amplRatio: _amplRatio,
      amplRatioValid: _amplRatio !== null, astigNoiseFloor: _astigNoiseFloor };
    var x0 = X[0], y0 = Y[0];                 // grid origin (corner) mm
    var rsum = new Float64Array(N), wt = new Float64Array(N);
    for (var sIdx = 0; sIdx < N; sIdx++) {
      if (!valid[sIdx]) continue;
      var fx = (Xt[sIdx] - x0) / dx, fy = (Yt[sIdx] - y0) / dx;
      if (!Number.isFinite(fx) || !Number.isFinite(fy)) continue;
      var ixv = Math.floor(fx), iyv = Math.floor(fy);
      if (ixv < 0 || iyv < 0 || ixv >= n - 1 || iyv >= n - 1) continue;
      var txv = fx - ixv, tyv = fy - iyv;
      var k00 = iyv * n + ixv, k10 = k00 + 1, k01 = k00 + n, k11 = k01 + 1;
      var rv = _tgt[sIdx] - Qt(Xt[sIdx], Yt[sIdx]);   // smooth HOA residual (target frame, true OPL)
      var w00 = (1 - txv) * (1 - tyv), w10 = txv * (1 - tyv), w01 = (1 - txv) * tyv, w11 = txv * tyv;
      rsum[k00] += w00 * rv; wt[k00] += w00;
      rsum[k10] += w10 * rv; wt[k10] += w10;
      rsum[k01] += w01 * rv; wt[k01] += w01;
      rsum[k11] += w11 * rv; wt[k11] += w11;
    }
    var maxWt = 0;
    for (var w1 = 0; w1 < N; w1++) if (wt[w1] > maxWt) maxWt = wt[w1];
    if (maxWt <= 0) return { ok: false, reason: 'splat_no_deposit' };
    var wThresh = 0.06 * maxWt;   // trim only near-empty cells; keep the smooth
                                  // boundary ring (beam is fold-free → edge
                                  // cells are valid low-weight interpolations)
    var outOPD = new Float64Array(N), outMask = new Uint8Array(N);
    var R_iol_eff = 0, nOut = 0;
    for (var o = 0; o < N; o++) {
      if (wt[o] > wThresh) {
        // analytic carrier (no aliasing) + smoothly-resampled HOA residual
        outOPD[o] = Q(X[o], Y[o]) + rsum[o] / wt[o]; outMask[o] = 1; nOut++;
        var rr = Math.sqrt(X[o] * X[o] + Y[o] * Y[o]);
        if (rr > R_iol_eff) R_iol_eff = rr;
      } else { outOPD[o] = NaN; outMask[o] = 0; }
    }
    if (nOut < 12) return { ok: false, reason: 'splat_insufficient_support' };

    // R251 — additive diagnostics capture (no kernel touched). Runs only when
    // the transport path is active AND the diagnostics helper is loaded, so it
    // records the REAL landing map + transported field for the auditor.
    try {
      var D = (typeof globalThis !== 'undefined' && globalThis.AIOLsciTransportDiagnostics)
        || (typeof window !== 'undefined' && window.AIOLsciTransportDiagnostics);
      if (D && typeof D.capture === 'function') {
        // landing displacement magnitude stats (irregularity / monotonicity proxy)
        var disp = [];
        for (var dI = 0; dI < N; dI++) {
          if (!valid[dI]) continue;
          var ddx = Xt[dI], ddy = Yt[dI];  // recentred landing (mm)
          disp.push(Math.sqrt(ddx * ddx + ddy * ddy));
        }
        // Split-part diagnostics: residual-only (splatted) and carrier-only,
        // so we can tell whether the residual re-aliases (splat) or the carrier
        // evaluation is wrong (coordinate mismatch → spurious aberration).
        var resGrid = new Float64Array(N), carGrid = new Float64Array(N);
        for (var rg = 0; rg < N; rg++) {
          if (outMask[rg]) { resGrid[rg] = rsum[rg] / wt[rg]; carGrid[rg] = Q(X[rg], Y[rg]); }
          else { resGrid[rg] = NaN; carGrid[rg] = NaN; }
        }
        D.capture('iol-plane-field', {
          usedRayBundle: usedRayBundle,
          nValidRays: nc,
          beamHalf_mm: beamHalf,
          R_iol_mm: R_iol_eff,
          shrinkage_pct: 100 * (1 - R_iol_eff / (pupilD / 2)),
          landingRadius_mm_sample: disp.slice(0, 5),
          beamCenter_mm: { x: cx, y: cy },
          gridCenter_mm: { x: (X[0] + X[N - 1]) / 2, y: (Y[0] + Y[N - 1]) / 2 },
          carrierCoeffs: _c,
          carrierMix: { cxxMix: _cxxMix, cyyMix: _cyyMix, cxyMix: _cxyMix },
          mask: (D.maskDiagnostics ? D.maskDiagnostics(outMask, n) : null),
          phaseStep_full: (D.phaseStepDiagnostics ? D.phaseStepDiagnostics(outOPD, outMask, n, 0.555) : null),
          phaseStep_residual: (D.phaseStepDiagnostics ? D.phaseStepDiagnostics(resGrid, outMask, n, 0.555) : null),
          phaseStep_carrier: (D.phaseStepDiagnostics ? D.phaseStepDiagnostics(carGrid, outMask, n, 0.555) : null)
        });
      }
    } catch (_eDiag) { /* diagnostics must never break the pipeline */ }

    return {
      ok: true,
      method: 'iol_plane_raybundle',
      // Explicit model version (auditor R253): astigmatism carried from the true
      // IOL-plane OPL, spherical defocus kept legacy-consistent. This is NOT a
      // full physical propagation of the entire wavefront/mask/amplitude, and it
      // does NOT yet transport corneal-plane modifications (SIA / toric-corrected
      // rows). Research / validation only.
      modelVersion: 'iol_plane_raybundle_astig_carrier_legacy_sphere_v1',
      usedTrueOPL: _hasOPL,
      usedModificationTransport: _usedModTransport,
      opd: outOPD, mask: outMask,
      // R290 / P1-9 — MEASURED ray density on the target grid. `splatWeights[k]`
      // is the accumulated bilinear weight deposited in target cell k, i.e. the
      // number of source rays that landed there. It is the empirical analogue of
      // 1/|J| and is published so the physical amplitude can be built from what
      // the rays actually did, and cross-checked against the analytic Jacobian.
      splatWeights: wt,
      splatWeightThreshold: wThresh,
      // R285 / P0-2 — the carrier scalings must be readable from the RESULT.
      // They used to be available only through the optional diagnostics capture
      // buffer, which made any consumer depend on an optional loader. The
      // through-focus vergence reference needs S_astig to detect the hybrid
      // sphere, so it is published here. `astigMagnification` is null when the
      // source astigmatism is at the solver noise floor (R281a guard).
      carrier: {
        sphericalDefocusSource_um_per_mm2: _Ssrc,
        sphericalDefocusTarget_um_per_mm2: _c.tgtDefocus,
        astigSource_um_per_mm2: _c.astigSrc,
        astigTarget_um_per_mm2: _AxT,
        astigMagnification: _c.amplRatio,
        astigMagnificationValid: _c.amplRatioValid === true,
        astigNoiseFloor: _c.astigNoiseFloor,
        sphericalFrame: 'source_corneal',
        astigFrame: 'target_iol_plane'
      },
      X: X, Y: Y, R_iol_mm: R_iol_eff,
      R_corneal_mm: pupilD / 2,
      shrinkage_pct: 100 * (1 - R_iol_eff / (pupilD / 2)),
      beamHalf_mm: beamHalf,
      beamHalfX_mm: beamHalfX,
      beamHalfY_mm: beamHalfY,
      beamCenter_mm: { x: cx, y: cy },
      beamCenterWorld_mm: (landing && landing.beamCenterWorld_mm)
        ? { x: +landing.beamCenterWorld_mm.x, y: +landing.beamCenterWorld_mm.y }
        : { x: cx, y: cy },
      coordinateFrame: 'beam_centred_local_fft_grid',
      targetWorldFrame: 'raw_grid_world_vertex_centred',
      inputWavefrontConvention: 'clinical_W_equals_minus_OPL',
      inputBaseCorrelation: inputBaseCorrelation,
      usedRayBundle: usedRayBundle,
      note: (usedRayBundle
        ? 'IOL-plane transport from the TRUE double-surface ray bundle; astigmatism from true IOL-plane OPL, legacy-consistent sphere, clean bilinear splat.'
        : 'Research approximation: ray slope from OPD gradient, rendered by the clean bilinear splat.')
        + ' ELP is consumed (0 downstream). Research/validation; regular toric Std row only.'
    };
  }

  // R251 — one-click JSON download of the captured real-field diagnostics.
  // Usage in the browser console after a transport run:  AIOLsciDumpR251()
  function dumpR251Captures() {
    var caps = (typeof globalThis !== 'undefined' && globalThis.__AIOLSCI_R251_CAPTURES) || [];
    var json = JSON.stringify({ generatedAt: new Date().toISOString(), captures: caps }, null, 2);
    try {
      if (typeof document !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
        var blob = new Blob([json], { type: 'application/json' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'AIOLsci_R251_captures.json';
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        return caps.length + ' capture(s) downloaded.';
      }
    } catch (_e) {}
    if (typeof console !== 'undefined') console.log(json);
    return caps.length + ' capture(s) logged to console.';
  }

  var API = { propagateCorneaOPD_raybundle: propagateCorneaOPD_raybundle, dumpR251Captures: dumpR251Captures };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (typeof window !== 'undefined') {
    window.AIOLsciIOLPlaneTransport = Object.assign(window.AIOLsciIOLPlaneTransport || {}, API);
    window.AIOLsciDumpR251 = dumpR251Captures;
  }
  if (typeof globalThis !== 'undefined') globalThis.AIOLsciIOLPlaneTransportPropagate = propagateCorneaOPD_raybundle;
})();
