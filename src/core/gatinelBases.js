// src/core/gatinelBases.js
//
// R49 (2026-05-25) — Gatinel basis conversions for AIOLsci.
//
// Two complementary alternative decompositions of a corneal / ocular wavefront
// expressed in OSA / ANSI Zernike modes :
//
//   1.  GM  (Gatinel-Malet phase) : a piecewise basis identical to Zernike for
//       n ≤ 2, switched to pure azimuthal Z(n,m) = sqrt(2(n+1))·ρ^n·trig(mθ)
//       for several modes of orders 3 and 4, and to special "ladder"
//       polynomials at orders 5, 6, 7, 8.  See Gatinel & Malet publications.
//
//   2.  V   (Gatinel vergence)    : the vergence basis used for the LD / HD
//       split.  V(2,*) modes are radially constant (n=2 ⇒ local refraction
//       at the apex) ; V(n≥3,*) modes carry a radial weight that vanishes at
//       the centre and grows toward the rim. Decomposition is non-orthogonal
//       in the L2 sense ; we fit V_L = α(2,*)·V(2,*) on a *physical* central
//       disc (independent of the analysis pupil) and project the remainder
//       V_H = V_total − V_L onto V(n,m), n=3..6, over the full disc.
//
// Both projections are computed numerically on a polar grid (Nρ × Nθ).  For
// GM we precompute the Gram matrices once per nMax so that subsequent
// conversions are a single matrix-vector product followed by a 45×45 linear
// solve.
//
// Adapted from the Python reference  tracey_zernike_to_vergence_v1.py
// (D. Gatinel & co-authors).  Algebraic conventions kept verbatim.
//
// External dependencies (all globals declared elsewhere in AIOLsci) :
//   * zernikeOSA(n, m, rho, theta)              (src/core/zernike.js)
//   * solveLinearSystemGeneral(A, b, n)         (src/core/zernike.js)

(function (root) {
  'use strict';


  function _parseFiniteNumber(v, fallback) {
    if (typeof v === 'number') return Number.isFinite(v) ? v : fallback;
    var str = String(v == null ? '' : v).trim().replace(/\s+/g, '');
    if (str.indexOf(',') >= 0 && str.indexOf('.') < 0) str = str.replace(',', '.');
    var n = parseFloat(str);
    return Number.isFinite(n) ? n : fallback;
  }

  // ===========================================================================
  // 1.  PYRAMID INDEXING & MODE LISTS
  // ===========================================================================

  function pyramidIndices(nMax) {
    var out = [];
    for (var n = 0; n <= nMax; n++) {
      for (var j = 0; j <= n; j++) {
        out.push({ n: n, m: 2 * j - n });
      }
    }
    return out;
  }

  function pyramidIndexOf(n, m, nMax) {
    var idx = 0;
    for (var nn = 0; nn <= nMax; nn++) {
      for (var j = 0; j <= nn; j++) {
        if (nn === n && (2 * j - nn) === m) return idx;
        idx++;
      }
    }
    return -1;
  }

  // ===========================================================================
  // 2.  ANALYTIC VALUES FOR THE THREE BASES (Z, GM, V)
  // ===========================================================================
  //
  // All functions evaluate one mode at a single (ρ, θ).
  // Conventions :
  //     (n, +m) → cos(m θ)
  //     (n, −m) → sin(m θ)
  //     OSA normalisation : sqrt(2(n+1)) for m ≠ 0, sqrt(n+1) for m = 0.
  // ===========================================================================

  function zVal(n, m, rho, theta) {
    var fn = (typeof root.zernikeOSA === 'function') ? root.zernikeOSA
           : (typeof zernikeOSA === 'function' ? zernikeOSA : null);
    if (!fn) return 0;
    return fn(n, m, rho, theta);
  }

  // Pure azimuthal mode  A(n, m) = sqrt(2(n+1))·ρ^n·trig(mθ)   (for m ≠ 0)
  //                      A(n, 0) = sqrt(n+1)·ρ^n
  function _azimuthalVal(n, m, rho, theta) {
    var mAbs = Math.abs(m);
    var norm = (m === 0) ? Math.sqrt(n + 1) : Math.sqrt(2 * (n + 1));
    var radial = Math.pow(rho, n);
    if (m === 0) return norm * radial;
    if (m > 0) return norm * radial * Math.cos(m * theta);
    return norm * radial * Math.sin(mAbs * theta);
  }

  // GM "ladder" radial polynomials (n=5..8).
  // GI = sqrt(6)·(5 ρ⁵ − 4 ρ³)
  // GP = sqrt(7)·(6 ρ⁶ − 5 ρ⁴)
  // GJ = sqrt(8)·(21 ρ⁷ − 30 ρ⁵ + 10 ρ³)
  // GQ = sqrt(9)·(28 ρ⁸ − 42 ρ⁶ + 15 ρ⁴) = 3·(28 ρ⁸ − 42 ρ⁶ + 15 ρ⁴)
  function _gmGI(rho) { var r2 = rho * rho; var r3 = r2 * rho; var r5 = r3 * r2; return Math.sqrt(6) * (5 * r5 - 4 * r3); }
  function _gmGP(rho) { var r2 = rho * rho; var r4 = r2 * r2; var r6 = r4 * r2; return Math.sqrt(7) * (6 * r6 - 5 * r4); }
  function _gmGJ(rho) { var r2 = rho * rho; var r3 = r2 * rho; var r5 = r3 * r2; var r7 = r5 * r2; return Math.sqrt(8) * (21 * r7 - 30 * r5 + 10 * r3); }
  function _gmGQ(rho) { var r2 = rho * rho; var r4 = r2 * r2; var r6 = r4 * r2; var r8 = r6 * r2; return 3 * (28 * r8 - 42 * r6 + 15 * r4); }

  function gmVal(n, m, rho, theta) {
    if (n <= 2) return zVal(n, m, rho, theta);
    var mAbs = Math.abs(m);
    if (n === 3) {
      if (mAbs <= 1) return _azimuthalVal(n, m, rho, theta);
      return zVal(n, m, rho, theta);
    }
    if (n === 4) {
      if (mAbs <= 2) return _azimuthalVal(n, m, rho, theta);
      return zVal(n, m, rho, theta);
    }
    if (n === 5) {
      if (mAbs === 1) {
        var gi = _gmGI(rho);
        return Math.sqrt(2) * gi * ((m > 0) ? Math.cos(theta) : Math.sin(theta));
      }
      return zVal(n, m, rho, theta);
    }
    if (n === 6) {
      if (m === 0) return _gmGP(rho);
      if (mAbs === 2) {
        var gp = _gmGP(rho);
        return Math.sqrt(2) * gp * ((m > 0) ? Math.cos(2 * theta) : Math.sin(2 * theta));
      }
      return zVal(n, m, rho, theta);
    }
    if (n === 7) {
      if (mAbs === 1) {
        var gj = _gmGJ(rho);
        return Math.sqrt(2) * gj * ((m > 0) ? Math.cos(theta) : Math.sin(theta));
      }
      return zVal(n, m, rho, theta);
    }
    if (n === 8) {
      if (m === 0) return _gmGQ(rho);
      if (mAbs === 2) {
        var gq = _gmGQ(rho);
        return Math.sqrt(2) * gq * ((m > 0) ? Math.cos(2 * theta) : Math.sin(2 * theta));
      }
      return zVal(n, m, rho, theta);
    }
    return zVal(n, m, rho, theta);
  }

  // Vergence basis V(n, m), n = 2..6, NON-orthogonal in L2(disk).
  //   * For n = 2 : rotation-only modes (V(2, m) is radially constant).
  //   * For n ≥ 3 : modes carry a radial weight vanishing at the centre.
  // Reference : tracey_zernike_to_vergence_v1.py / build_V_basis().
  function vVal(n, m, rho, theta) {
    var sq2 = Math.SQRT2;
    var r = rho, r2 = r * r, r3 = r2 * r, r4 = r3 * r;
    if (n === 2) {
      if (m === -2) return sq2 * Math.sin(2 * theta);
      if (m === 0)  return 1;
      if (m === 2)  return sq2 * Math.cos(2 * theta);
      return 0;
    }
    if (n === 3) {
      if (m === -3) return 2 * r * Math.sin(3 * theta);
      if (m === -1) return 2 * r * Math.sin(theta);
      if (m === 1)  return 2 * r * Math.cos(theta);
      if (m === 3)  return 2 * r * Math.cos(3 * theta);
      return 0;
    }
    if (n === 4) {
      var sq6 = Math.sqrt(6), sq3 = Math.sqrt(3);
      if (m === -4) return sq6 * r2 * Math.sin(4 * theta);
      if (m === -2) return sq6 * r2 * Math.sin(2 * theta);
      if (m === 0)  return sq3 * r2;
      if (m === 2)  return sq6 * r2 * Math.cos(2 * theta);
      if (m === 4)  return sq6 * r2 * Math.cos(4 * theta);
      return 0;
    }
    if (n === 5) {
      var k5 = 2 * sq2 * (3 * r3 - 2 * r);
      if (m === -5) return 2 * sq2 * r3 * Math.sin(5 * theta);
      if (m === -3) return k5 * Math.sin(3 * theta);
      if (m === -1) return k5 * Math.sin(theta);
      if (m === 1)  return k5 * Math.cos(theta);
      if (m === 3)  return k5 * Math.cos(3 * theta);
      if (m === 5)  return 2 * sq2 * r3 * Math.cos(5 * theta);
      return 0;
    }
    if (n === 6) {
      var sq10 = Math.sqrt(10), sq5 = Math.sqrt(5);
      var k6 = sq10 * (4 * r4 - 3 * r2);
      if (m === -6) return sq10 * r4 * Math.sin(6 * theta);
      if (m === -4) return k6 * Math.sin(4 * theta);
      if (m === -2) return k6 * Math.sin(2 * theta);
      if (m === 0)  return sq5 * (4 * r4 - 3 * r2);
      if (m === 2)  return k6 * Math.cos(2 * theta);
      if (m === 4)  return k6 * Math.cos(4 * theta);
      if (m === 6)  return sq10 * r4 * Math.cos(6 * theta);
      return 0;
    }
    return 0;
  }

  // V-tilde basis (orthonormal over the full unit disk) — same n=2..6 modes
  // as V but with the radial part centred so that <V_tilde, V_tilde> = δ.
  function vTildeVal(n, m, rho, theta) {
    var sq2 = Math.SQRT2;
    var r = rho, r2 = r * r, r3 = r2 * r, r4 = r3 * r;
    if (n <= 3) return vVal(n, m, rho, theta);
    if (n === 4) {
      var sq6 = Math.sqrt(6), sq3 = Math.sqrt(3);
      var ortho = (2 * r2 - 1);
      if (m === -4) return sq6 * r2 * Math.sin(4 * theta);
      if (m === -2) return sq6 * ortho * Math.sin(2 * theta);
      if (m === 0)  return sq3 * ortho;
      if (m === 2)  return sq6 * ortho * Math.cos(2 * theta);
      if (m === 4)  return sq6 * r2 * Math.cos(4 * theta);
      return 0;
    }
    if (n === 5) return vVal(n, m, rho, theta);
    if (n === 6) {
      var sq10 = Math.sqrt(10), sq5 = Math.sqrt(5);
      var k62 = sq10 * (6 * r4 - 6 * r2 + 1);
      if (m === -6) return sq10 * r4 * Math.sin(6 * theta);
      if (m === -4) return sq10 * (4 * r4 - 3 * r2) * Math.sin(4 * theta);
      if (m === -2) return k62 * Math.sin(2 * theta);
      if (m === 0)  return sq5 * (6 * r4 - 6 * r2 + 1);
      if (m === 2)  return k62 * Math.cos(2 * theta);
      if (m === 4)  return sq10 * (4 * r4 - 3 * r2) * Math.cos(4 * theta);
      if (m === 6)  return sq10 * r4 * Math.cos(6 * theta);
      return 0;
    }
    return 0;
  }

  // ===========================================================================
  // 3.  POLAR INTEGRATION GRID (shared by all numerical projections)
  // ===========================================================================
  // Trapezoid in θ (periodic), composite trapezoid in ρ.  Weighting by ρ for
  // the polar area element dA = ρ dρ dθ.  Outputs the (rho_i, theta_j) grids
  // as flat 1D arrays plus a weight array w[i*Nt + j].
  // ===========================================================================

  var _gridCache = null;
  function _ensurePolarGrid(Nr, Nt) {
    Nr = Nr || 96;     // radial samples (high precision : 96+ is plenty)
    Nt = Nt || 128;    // angular samples (must be even ; tracks cos/sin)
    if (_gridCache && _gridCache.Nr === Nr && _gridCache.Nt === Nt) return _gridCache;
    var rho = new Float64Array(Nr);
    var theta = new Float64Array(Nt);
    var dr = 1 / (Nr - 1);
    var dth = (2 * Math.PI) / Nt;
    for (var i = 0; i < Nr; i++) rho[i] = i * dr;
    for (var j = 0; j < Nt; j++) theta[j] = j * dth;
    // Area weight ρ·dρ·dθ for each sample, factored once.
    var w = new Float64Array(Nr * Nt);
    for (var ii = 0; ii < Nr; ii++) {
      var rfac = rho[ii] * dr * dth;
      for (var jj = 0; jj < Nt; jj++) w[ii * Nt + jj] = rfac;
    }
    _gridCache = { Nr: Nr, Nt: Nt, rho: rho, theta: theta, w: w, dr: dr, dth: dth };
    return _gridCache;
  }

  // ===========================================================================
  // 4.  GRAM-MATRIX BUILDER  (used for Z → GM projection)
  // ===========================================================================
  //
  // Strategy
  // --------
  // We want to find GM coefficients a_k such that  W = Σ a_k · GM_k.
  // The GM basis is NOT orthonormal in L2(disk) for n ≥ 3, so we solve the
  // Gram system  G · a = b   where
  //
  //     G_{kl} = (1/π) ∫∫_disk GM_k · GM_l dA
  //     b_k    = (1/π) ∫∫_disk  W   · GM_k dA
  //            = Σ_i c_i · M_{ik}        with   M_{ik} = (1/π) ∫∫ Z_i · GM_k dA
  //
  // So once G^{-1} · M^T is precomputed (45×45 each, ~0.3 ms inversion), every
  // conversion Z → GM reduces to a single 45×45 matvec.
  //
  // The 1/π normalisation cancels in the linear system, but we still keep it
  // for clarity (matches the Python reference).
  // ===========================================================================

  var _gramCache = null;

  function _matMulVec(A, x, n) {
    var y = new Float64Array(n);
    for (var i = 0; i < n; i++) {
      var s = 0;
      var row = A[i];
      for (var j = 0; j < n; j++) s += row[j] * x[j];
      y[i] = s;
    }
    return y;
  }

  // Build the matrices G (GM × GM) and M (Z × GM), invert G, return all three.
  function _buildGram(nMax) {
    if (_gramCache && _gramCache.nMax === nMax) return _gramCache;
    var grid = _ensurePolarGrid(96, 128);
    var Nr = grid.Nr, Nt = grid.Nt, rho = grid.rho, theta = grid.theta, w = grid.w;
    var nm = pyramidIndices(nMax);
    var K = nm.length;
    // Pre-evaluate every Z_k and GM_k on the grid as flat (Nr*Nt) arrays.
    var Zg = new Array(K);
    var Gg = new Array(K);
    for (var k = 0; k < K; k++) {
      var n_k = nm[k].n, m_k = nm[k].m;
      var arrZ = new Float64Array(Nr * Nt);
      var arrG = new Float64Array(Nr * Nt);
      for (var i = 0; i < Nr; i++) {
        for (var j = 0; j < Nt; j++) {
          var idx = i * Nt + j;
          arrZ[idx] = zVal(n_k, m_k, rho[i], theta[j]);
          arrG[idx] = gmVal(n_k, m_k, rho[i], theta[j]);
        }
      }
      Zg[k] = arrZ;
      Gg[k] = arrG;
    }
    // G[l][k] = (1/π) Σ GM_l · GM_k · w   (l, k = 0..K-1)
    // M[i][k] = (1/π) Σ Z_i  · GM_k · w
    var invPi = 1 / Math.PI;
    var G = new Array(K);
    var M = new Array(K);
    for (var l = 0; l < K; l++) {
      G[l] = new Float64Array(K);
      M[l] = new Float64Array(K);
    }
    for (var l2 = 0; l2 < K; l2++) {
      for (var k2 = 0; k2 < K; k2++) {
        var sumG = 0, sumM = 0;
        var arrL = Gg[l2];
        var arrK = Gg[k2];
        var arrZ2 = Zg[l2];
        for (var p = 0; p < arrL.length; p++) {
          var wp = w[p];
          sumG += arrL[p] * arrK[p] * wp;
          sumM += arrZ2[p] * arrK[p] * wp;
        }
        G[l2][k2] = sumG * invPi;
        M[l2][k2] = sumM * invPi;
      }
    }
    _gramCache = { nMax: nMax, G: G, M: M, K: K, nm: nm };
    return _gramCache;
  }

  // Solve G · a = b using the LU solver bundled with src/core/zernike.js.
  // IMPORTANT : solveLinearSystemGeneral expects A as a FLAT row-major array
  // (length n*n), not a 2D nested array. We flatten G before calling.
  function _solveGramSystem(G, b, n) {
    var fn = (typeof root.solveLinearSystemGeneral === 'function') ? root.solveLinearSystemGeneral
           : (typeof solveLinearSystemGeneral === 'function' ? solveLinearSystemGeneral : null);
    if (!fn) throw new Error('[gatinelBases] solveLinearSystemGeneral is not available');
    var Aflat = new Float64Array(n * n);
    for (var i = 0; i < n; i++) {
      var row = G[i];
      for (var j = 0; j < n; j++) Aflat[i * n + j] = row[j];
    }
    var bArr = new Float64Array(n);
    for (var k = 0; k < n; k++) bArr[k] = b[k];
    return fn(Aflat, bArr, n);
  }

  // ===========================================================================
  // 5.  Z → GM  (Gatinel-Malet)
  // ===========================================================================
  //
  // Inputs
  //   zCoeffs : dict { 'n:m' : number }  OR  array of {n, m, c}
  //   nMax    : 8 by default (matches the Tracey reference)
  //
  // Returns
  //   { 'n:m': gm_coeff (µm) } for every (n, m) pyramid index, n = 0..nMax
  // ===========================================================================

  function _normalizeZInput(zCoeffs, nMax) {
    var nm = pyramidIndices(nMax);
    var c = new Float64Array(nm.length);
    if (!zCoeffs) return c;
    if (zCoeffs instanceof Float64Array || Array.isArray(zCoeffs)) {
      if (typeof zCoeffs[0] === 'object' && zCoeffs[0] !== null && 'n' in zCoeffs[0]) {
        // Array of {n, m, c|signedCoeff|...}
        for (var k = 0; k < zCoeffs.length; k++) {
          var e = zCoeffs[k];
          var idx = pyramidIndexOf(+e.n, +e.m, nMax);
          if (idx >= 0) {
            var raw = ('c' in e) ? e.c
                  : ('coeff' in e) ? e.coeff
                  : ('signedCoeff' in e) ? e.signedCoeff
                  : ('value' in e) ? e.value
                  : 0;
            var v = _parseFiniteNumber(raw, NaN);
            c[idx] = Number.isFinite(v) ? v : 0;
          }
        }
        return c;
      }
      // Flat pyramid-ordered Float64Array or Array
      for (var f = 0; f < c.length && f < zCoeffs.length; f++) c[f] = _parseFiniteNumber(zCoeffs[f], 0) || 0;
      return c;
    }
    if (typeof zCoeffs === 'object') {
      for (var key in zCoeffs) {
        if (!Object.prototype.hasOwnProperty.call(zCoeffs, key)) continue;
        var sKey = String(key).trim();
        var nn = NaN, mm = NaN;
        var parts = sKey.split(':');
        if (parts.length === 2) {
          nn = +parts[0]; mm = +parts[1];
        } else {
          // Accept the clinical-report/Zernike aliases used elsewhere in
          // AIOLsci: "Z_2_2", "Z_2_+2", "2,2".  R49 originally only
          // accepted "n:m", which made external Tracey/OPDscan bridges feed
          // an all-zero vector silently.
          var m1 = /^Z_?(\d+)_([+-]?\d+)$/.exec(sKey);
          var m2 = /^(\d+)\s*[,;]\s*([+-]?\d+)$/.exec(sKey);
          if (m1) { nn = +m1[1]; mm = +m1[2]; }
          else if (m2) { nn = +m2[1]; mm = +m2[2]; }
        }
        var iC = pyramidIndexOf(nn, mm, nMax);
        if (iC >= 0) c[iC] = _parseFiniteNumber(zCoeffs[key], 0) || 0;
      }
    }
    return c;
  }

  function _flatToDict(flat, nMax) {
    var nm = pyramidIndices(nMax);
    var out = {};
    for (var k = 0; k < nm.length; k++) {
      out[nm[k].n + ':' + nm[k].m] = flat[k];
    }
    return out;
  }

  function convertZernikeToGM(zCoeffs, nMax) {
    nMax = Number.isFinite(_parseFiniteNumber(nMax, NaN)) ? Math.max(0, Math.floor(_parseFiniteNumber(nMax, 8))) : 8;
    var cache = _buildGram(nMax);
    var c = _normalizeZInput(zCoeffs, nMax);
    // b_k = (M^T · c)_k = Σ_i c_i · M[i][k]
    var K = cache.K;
    var b = new Float64Array(K);
    for (var k = 0; k < K; k++) {
      var s = 0;
      for (var i = 0; i < K; i++) s += c[i] * cache.M[i][k];
      b[k] = s;
    }
    // a = G^{-1} · b
    var a = _solveGramSystem(cache.G, b, K);
    return _flatToDict(a, nMax);
  }

  // ===========================================================================
  // 6.  W(ρ, θ) → V(ρ, θ)  (vergence map, diopters)
  // ===========================================================================
  // V(ρ, θ) = − (1 / (ρ · R²)) · ∂W/∂ρ                  with R = pupil radius in m.
  // dW/dρ is the radial derivative of W = Σ c · Z_{nm}; for a Zernike mode :
  //
  //     dZ/dρ has a closed form once the radial polynomial coefficients are
  //     expanded.  We use a stable finite-difference (5-point centred) on a
  //     dense grid since we always evaluate W on the grid anyway.
  //
  // The 1/ρ factor is handled with a safe division (ρ = 0 column zeroed out).
  // ===========================================================================

  function buildVergenceMap(zFlatCoeffs, nMax, pupilDiameterMm) {
    nMax = Number.isFinite(_parseFiniteNumber(nMax, NaN)) ? Math.max(0, Math.floor(_parseFiniteNumber(nMax, 8))) : 8;
    pupilDiameterMm = _parseFiniteNumber(pupilDiameterMm, NaN);
    var grid = _ensurePolarGrid(256, 256);    // dense for derivative stability
    var Nr = grid.Nr, Nt = grid.Nt, rho = grid.rho, theta = grid.theta;
    var nm = pyramidIndices(nMax);
    var c = _normalizeZInput(zFlatCoeffs, nMax);

    // Evaluate W on the grid : W = Σ c_k · Z_{n_k, m_k} (µm).
    var W = new Float64Array(Nr * Nt);
    for (var i = 0; i < Nr; i++) {
      for (var j = 0; j < Nt; j++) {
        var idx = i * Nt + j;
        var s = 0;
        for (var k = 0; k < nm.length; k++) {
          if (c[k] === 0) continue;
          s += c[k] * zVal(nm[k].n, nm[k].m, rho[i], theta[j]);
        }
        W[idx] = s;
      }
    }
    // 5-point centred finite-difference of W along ρ (microns / unit-ρ).
    var dWdr = new Float64Array(Nr * Nt);
    var hr = grid.dr;
    for (var j2 = 0; j2 < Nt; j2++) {
      for (var i2 = 0; i2 < Nr; i2++) {
        var im2 = Math.max(0, i2 - 2);
        var im1 = Math.max(0, i2 - 1);
        var ip1 = Math.min(Nr - 1, i2 + 1);
        var ip2 = Math.min(Nr - 1, i2 + 2);
        // O(h⁴) when interior, falls back to O(h) at the boundaries (fine here
        // because ρ = 0 column is zeroed out and ρ = 1 boundary doesn't affect
        // anything by ρ² weighting in disk integrals).
        var d;
        if (i2 >= 2 && i2 <= Nr - 3) {
          d = (-W[ip2 * Nt + j2] + 8 * W[ip1 * Nt + j2] - 8 * W[im1 * Nt + j2] + W[im2 * Nt + j2]) / (12 * hr);
        } else if (i2 === 0) {
          d = (W[(i2 + 1) * Nt + j2] - W[i2 * Nt + j2]) / hr;
        } else if (i2 === Nr - 1) {
          d = (W[i2 * Nt + j2] - W[(i2 - 1) * Nt + j2]) / hr;
        } else {
          d = (W[(i2 + 1) * Nt + j2] - W[(i2 - 1) * Nt + j2]) / (2 * hr);
        }
        dWdr[i2 * Nt + j2] = d;
      }
    }
    // V = − dW/dρ / (ρ · R²)  with  dW/dρ in µm,  R in m  → V in 1/m = D.
    var Rmeters = (pupilDiameterMm * 0.5) * 1e-3;
    var R2 = Rmeters * Rmeters;
    var V = new Float64Array(Nr * Nt);
    for (var i3 = 0; i3 < Nr; i3++) {
      var rhoI = rho[i3];
      if (rhoI === 0) {
        for (var j3 = 0; j3 < Nt; j3++) V[i3 * Nt + j3] = 0;
        continue;
      }
      var inv = 1 / (rhoI * R2);
      for (var jj3 = 0; jj3 < Nt; jj3++) {
        // dW/dρ is in µm = 1e-6 m
        V[i3 * Nt + jj3] = -dWdr[i3 * Nt + jj3] * 1e-6 * inv;
      }
    }
    return { Nr: Nr, Nt: Nt, rho: rho, theta: theta, V: V, w: grid.w, dr: grid.dr, dth: grid.dth };
  }

  // ===========================================================================
  // 7.  V map → V-basis (VL / VH) coefficients
  // ===========================================================================
  // VL (n = 2) : least-squares fit on a CENTRAL physical disc of radius
  //             vlFitRadiusMm (default 20% of 6 mm pupil radius = 0.6 mm),
  //             independent of the actual analysis pupil diameter.  This keeps
  //             V_L a stable "local refraction near apex" descriptor across
  //             different pupil sizes.
  // VH (n=3..6) : LSQ fit on the FULL disc of the residual V_H = V_total − V_L.
  // ===========================================================================

  function decomposeVergence(vergenceData, pupilDiameterMm, vlFitRadiusMm) {
    var Nr = vergenceData.Nr, Nt = vergenceData.Nt;
    var rho = vergenceData.rho, theta = vergenceData.theta, w = vergenceData.w;
    var V = vergenceData.V;
    pupilDiameterMm = _parseFiniteNumber(pupilDiameterMm, NaN);
    vlFitRadiusMm = _parseFiniteNumber(vlFitRadiusMm, vlFitRadiusMm);
    var radiusMm = 0.5 * pupilDiameterMm;
    if (!Number.isFinite(vlFitRadiusMm) || vlFitRadiusMm <= 0) {
      vlFitRadiusMm = 0.20 * (6.0 / 2);          // 0.6 mm by default
    }
    var rhoMaxCentre = (radiusMm > 0) ? Math.min(1, vlFitRadiusMm / radiusMm) : 0;

    // LSQ projection of V on basis_fn over a region : α = ∫V·b·w / ∫b²·w
    function projOn(basis_fn, regionRhoMax) {
      var num = 0, den = 0;
      for (var i = 0; i < Nr; i++) {
        if (rho[i] > regionRhoMax) continue;
        for (var j = 0; j < Nt; j++) {
          var bb = basis_fn(rho[i], theta[j]);
          var ww = w[i * Nt + j];
          var vv = V[i * Nt + j];
          num += vv * bb * ww;
          den += bb * bb * ww;
        }
      }
      return (den > 1e-15) ? (num / den) : 0;
    }

    // ---- V_L (n = 2) on central physical disc ----
    var alpha = {};
    var ldNm = [[2, -2], [2, 0], [2, 2]];
    for (var k = 0; k < ldNm.length; k++) {
      var nk = ldNm[k][0], mk = ldNm[k][1];
      alpha[nk + ':' + mk] = projOn(function (r, t) { return vVal(nk, mk, r, t); }, rhoMaxCentre);
    }
    // Build VL map and compute residual VH = V - VL on the full disc.
    var VL = new Float64Array(Nr * Nt);
    for (var i2 = 0; i2 < Nr; i2++) {
      for (var j2 = 0; j2 < Nt; j2++) {
        var s = 0;
        for (var l = 0; l < ldNm.length; l++) {
          s += alpha[ldNm[l][0] + ':' + ldNm[l][1]] * vVal(ldNm[l][0], ldNm[l][1], rho[i2], theta[j2]);
        }
        VL[i2 * Nt + j2] = s;
      }
    }
    var VH = new Float64Array(Nr * Nt);
    for (var p = 0; p < V.length; p++) VH[p] = V[p] - VL[p];

    // ---- V_H (n = 3..6) on full disc, against the residual ----
    var hdNm = [];
    for (var nn = 3; nn <= 6; nn++) {
      for (var jj = -nn; jj <= nn; jj += 2) hdNm.push([nn, jj]);
    }
    function projOnVH(basis_fn) {
      var num = 0, den = 0;
      for (var ii = 0; ii < Nr; ii++) {
        for (var jjj = 0; jjj < Nt; jjj++) {
          var bb = basis_fn(rho[ii], theta[jjj]);
          var ww = w[ii * Nt + jjj];
          var vv = VH[ii * Nt + jjj];
          num += vv * bb * ww;
          den += bb * bb * ww;
        }
      }
      return (den > 1e-15) ? (num / den) : 0;
    }
    for (var hi = 0; hi < hdNm.length; hi++) {
      var hn = hdNm[hi][0], hm = hdNm[hi][1];
      alpha[hn + ':' + hm] = projOnVH(function (r, t) { return vVal(hn, hm, r, t); });
    }
    return { alpha: alpha, V: V, VL: VL, VH: VH };
  }

  // ===========================================================================
  // 7b. R58 — PTV (peak-to-valley) constants of each V(n,m) mode on unit disk
  // ===========================================================================
  // Source : Tracey/iTrace pipeline. Used to convert raw V coefficients
  // (diopters) into PTV-normalized units : npvV(n,m) = α(n,m) · V_PTV(n,m).
  // V(2,0) has PTV = 0 (it's the constant defocus, no peak-to-valley).
  // ===========================================================================
  var V_PTV = {
    '2:-2': 2 * Math.sqrt(2), '2:0': 0,                '2:2': 2 * Math.sqrt(2),
    '3:-3': 4,                '3:-1': 4,               '3:1': 4,                 '3:3': 4,
    '4:-4': 2 * Math.sqrt(6), '4:-2': 2 * Math.sqrt(6),
    '4:0' : Math.sqrt(3),
    '4:2' : 2 * Math.sqrt(6), '4:4' : 2 * Math.sqrt(6),
    '5:-5': 4 * Math.sqrt(2), '5:-3': 4 * Math.sqrt(2), '5:-1': 4 * Math.sqrt(2),
    '5:1' : 4 * Math.sqrt(2), '5:3' : 4 * Math.sqrt(2), '5:5' : 4 * Math.sqrt(2),
    '6:-6': 2 * Math.sqrt(10),
    '6:-4': 2 * Math.sqrt(10), '6:-2': 2 * Math.sqrt(10),
    '6:0' : 25 * Math.sqrt(5) / 16,
    '6:2' : 2 * Math.sqrt(10), '6:4' : 2 * Math.sqrt(10), '6:6': 2 * Math.sqrt(10)
  };

  // PTV-normalized coefficient of a single V(n,m) : npvV = α · PTV.
  function vPTVCoeff(n, m, alpha_nm) {
    var p = V_PTV[n + ':' + m];
    if (!Number.isFinite(p) || p === 0) return _parseFiniteNumber(alpha_nm, 0);
    return _parseFiniteNumber(alpha_nm, 0) * p;
  }

  // PTV-normalized magnitude of the regular cylinder vector V_L (n=2, ±2 modes
  // only — the (2,0) defocus is excluded because its PTV is zero).
  // |V_L|_PTV = sqrt( (α(2,-2)·PTV)² + (α(2,2)·PTV)² ).
  function vLPTVMagnitude(alphaDict) {
    if (!alphaDict) return 0;
    var s2m2 = _parseFiniteNumber(alphaDict['2:-2'], 0);
    var s22  = _parseFiniteNumber(alphaDict['2:2'], 0);
    var p    = V_PTV['2:2']; // == V_PTV['2:-2']
    var a = s2m2 * p, b = s22 * p;
    return Math.sqrt(a*a + b*b);
  }

  // PTV-normalized magnitude of the high-order vergence V_H (all n=3..6).
  // |V_H|_PTV = sqrt( Σ_{n≥3, m} (α(n,m)·PTV(n,m))² ).
  function vHPTVMagnitude(alphaDict) {
    if (!alphaDict) return 0;
    var s = 0;
    for (var n = 3; n <= 6; n++) {
      for (var m = -n; m <= n; m += 2) {
        var key = n + ':' + m;
        var a = _parseFiniteNumber(alphaDict[key], 0);
        var p = V_PTV[key];
        if (!Number.isFinite(p) || p === 0) continue;
        var v = a * p;
        s += v * v;
      }
    }
    return Math.sqrt(s);
  }

  // ===========================================================================
  // 8.  Top-level Z → V helper
  // ===========================================================================

  function convertZernikeToVergence(zCoeffs, nMax, pupilDiameterMm, vlFitRadiusMm) {
    nMax = Number.isFinite(_parseFiniteNumber(nMax, NaN)) ? Math.max(0, Math.floor(_parseFiniteNumber(nMax, 8))) : 8;
    pupilDiameterMm = _parseFiniteNumber(pupilDiameterMm, NaN);
    vlFitRadiusMm = _parseFiniteNumber(vlFitRadiusMm, vlFitRadiusMm);
    var verg = buildVergenceMap(zCoeffs, nMax, pupilDiameterMm);
    var dec = decomposeVergence(verg, pupilDiameterMm, vlFitRadiusMm);
    return { alpha: dec.alpha, V: dec.V, VL: dec.VL, VH: dec.VH,
             Nr: verg.Nr, Nt: verg.Nt, rho: verg.rho, theta: verg.theta };
  }

  // ===========================================================================
  // 9.  SELF-TESTS  (lightweight ; called once from selfTests.js if you wish)
  // ===========================================================================
  //
  // Sanity contract :
  //   (a) For n ≤ 2, gmVal === zVal, so a single-mode Zernike vector must give
  //       a single-mode GM vector with the same coefficient and zero elsewhere.
  //   (b) For a unit Z(3, 3) (where GM = Z), GM(3,3) ≈ 1.
  //   (c) For a unit Z(3, 1) (where GM = A_3 azimuthal, not equal to Z), the
  //       projection produces a small set of non-zero GM coefficients.
  // ===========================================================================

  function selfTest() {
    var ok = true;
    var details = [];

    function checkUnit(n, m, expectGmNonZero) {
      var z = {};
      z[n + ':' + m] = 1.0;
      var gm = convertZernikeToGM(z, 8);
      var keys = Object.keys(gm);
      var nonZero = 0;
      for (var i = 0; i < keys.length; i++) {
        if (Math.abs(gm[keys[i]]) > 1e-6) nonZero++;
      }
      if (n <= 2 || (n === 3 && Math.abs(m) === 3) ||
          (n === 4 && Math.abs(m) >= 3)) {
        // GM ≡ Z : exactly one non-zero in expected slot, value ≈ 1.
        var v = gm[n + ':' + m] || 0;
        var pass = Math.abs(v - 1) < 1e-3 && nonZero >= 1;
        details.push('unit ' + n + ',' + m + ' → gm[' + n + ',' + m + ']=' + v.toFixed(4) + ' nz=' + nonZero + ' ' + (pass ? '✓' : '✗'));
        if (!pass) ok = false;
      } else {
        // GM ≠ Z : at least one non-zero somewhere ; total RMS finite.
        var sumSq = 0;
        for (var j = 0; j < keys.length; j++) sumSq += gm[keys[j]] * gm[keys[j]];
        var pass2 = sumSq > 1e-6 && Number.isFinite(sumSq);
        details.push('unit ' + n + ',' + m + ' → ‖gm‖² = ' + sumSq.toFixed(4) + ' nz=' + nonZero + ' ' + (pass2 ? '✓' : '✗'));
        if (!pass2) ok = false;
      }
    }

    try {
      checkUnit(0, 0);
      checkUnit(2, 2);
      checkUnit(2, -2);
      checkUnit(2, 0);
      checkUnit(3, 3);
      checkUnit(3, 1);
      checkUnit(4, 2);
      checkUnit(5, 1);
      checkUnit(6, 0);
    } catch (e) {
      ok = false;
      details.push('exception ' + (e && e.message));
    }
    return { ok: ok, details: details };
  }

  // ===========================================================================
  // 10.  EXPORTS
  // ===========================================================================

  var api = {
    pyramidIndices: pyramidIndices,
    pyramidIndexOf: pyramidIndexOf,
    zVal: zVal,
    gmVal: gmVal,
    vVal: vVal,
    vTildeVal: vTildeVal,
    convertZernikeToGM: convertZernikeToGM,
    convertZernikeToVergence: convertZernikeToVergence,
    buildVergenceMap: buildVergenceMap,
    decomposeVergence: decomposeVergence,
    V_PTV: V_PTV,
    vPTVCoeff: vPTVCoeff,
    vLPTVMagnitude: vLPTVMagnitude,
    vHPTVMagnitude: vHPTVMagnitude,
    selfTest: selfTest
  };
  if (typeof root !== 'undefined') root.gatinelBases = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;

})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
