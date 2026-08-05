// src/core/zernike.js
//
// Decomposition Zernike et operations associees sur la carte OPD corneenne.
//
// Fonctions exportees implicitement via declarations top-level :
//   - factorialInt(n)
//   - clamp01(x)
//   - buildZernikeModeList(maxOrder, minOrder)
//   - computeZernikeRadialPolynomial(n, mAbs, rho)
//   - computeZernikeNormalization(n, m)
//   - zernikeOSA(n, m, rho, theta)
//   - wrapAxisPeriodicDeg(axisDeg, m)
//   - solveLinearSystemGeneral(A, b, n)
//   - _zernikeBasisKey(N, pupilRadiusMm, modeList)
//   - _getOrBuildZernikeBasis(X, Y, mask, N, pupilRadiusMm, modeList, corneaOPD)
//   - fitZernikeModesOnOPD(corneaOPD, X, Y, mask, N, pupilRadiusMm, modeList)
//   - removeCornealAstigmatismWithUncertainty(...)
//
// Dependances externes documentees :
//   - fitZernikeModesOnOPDFinite(...)  -- declaree dans src/core/toric.js
//     depuis la Phase 3g (auparavant dans src/app-monolith.js).
//     Appelee par removeCornealAstigmatismWithUncertainty. A terme, cette
//     fonction pourra etre rapatriee ici pour reduire le couplage croise.
//
// Doit etre charge AVANT src/app-monolith.js dans index.html.
// Extrait de src/app-monolith.js sans modification de code.

// ============================================================
//  ZERNIKE / CORNEAL OPD CONSOLIDATED BLOCK
//  OSA/ANSI normalized basis, consistent with corneal OPD
// ============================================================

function factorialInt(n) {
  let v = 1;
  for (let i = 2; i <= n; i++) v *= i;
  return v;
}

function clamp01(x) {
  if (!Number.isFinite(x)) return 0;
  return Math.max(0, Math.min(1, x));
}

function buildZernikeModeList(maxOrder, minOrder) {
  maxOrder = Number.isFinite(maxOrder) ? Math.max(0, Math.floor(maxOrder)) : 0;
  minOrder = Number.isFinite(minOrder) ? Math.max(0, Math.floor(minOrder)) : 0;
  if (minOrder > maxOrder) return [];
  const modes = [];
  for (let n = minOrder; n <= maxOrder; n++) {
    for (let m = -n; m <= n; m += 2) {
      modes.push({ n, m });
    }
  }
  return modes;
}

function computeZernikeRadialPolynomial(n, mAbs, rho) {
  if (mAbs > n) return 0;
  if (((n - mAbs) & 1) !== 0) return 0;

  if (!Number.isFinite(rho)) return 0;
  rho = Math.max(0, Math.min(1, rho));

  let sum = 0;
  const kMax = (n - mAbs) / 2;

  for (let k = 0; k <= kMax; k++) {
    const sign = (k & 1) ? -1 : 1;
    const num = factorialInt(n - k);
    const den =
      factorialInt(k) *
      factorialInt((n + mAbs) / 2 - k) *
      factorialInt((n - mAbs) / 2 - k);

    sum += sign * (num / den) * Math.pow(rho, n - 2 * k);
  }

  return sum;
}

function computeZernikeNormalization(n, m) {
  // OSA/ANSI normalized Zernike polynomials
  return (m === 0) ? Math.sqrt(n + 1) : Math.sqrt(2 * (n + 1));
}

function zernikeOSA(n, m, rho, theta) {
  const mAbs = Math.abs(m);
  const R = computeZernikeRadialPolynomial(n, mAbs, rho);
  const N = computeZernikeNormalization(n, m);

  if (m > 0) return N * R * Math.cos(m * theta);
  if (m < 0) return N * R * Math.sin(mAbs * theta);
  return N * R;
}

function wrapAxisPeriodicDeg(axisDeg, m) {
  if (m === 0 || !Number.isFinite(axisDeg)) return null;
  const period = 360 / Math.abs(m);
  let a = axisDeg % period;
  if (a < 0) a += period;
  return a;
}

function solveLinearSystemGeneral(A, b, n) {
  const M = Array.from({ length: n }, (_, r) => {
    const row = new Float64Array(n + 1);
    for (let c = 0; c < n; c++) row[c] = A[r * n + c];
    row[n] = b[r];
    return row;
  });

  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    }

    if (Math.abs(M[piv][col]) < 1e-14) {
      throw new Error('Singular normal matrix in Zernike solve');
    }

    if (piv !== col) [M[col], M[piv]] = [M[piv], M[col]];

    for (let r = col + 1; r < n; r++) {
      const f = M[r][col] / M[col][col];
      for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }

  const x = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let c = r + 1; c < n; c++) s -= M[r][c] * x[c];
    x[r] = s / M[r][r];
  }
  return x;
}

// ── Zernike basis cache per (pupil, grid, modeList) ──
var _zernikeBasisCache = new Map(); // key → { basis, ATA, idxs, nPts }
var _zernikeBasisCacheMaxSize = 16;

function _zernikeBasisKey(N, pupilRadiusMm, modeList) {
  return N + '_' + pupilRadiusMm.toFixed(6) + '_' + modeList.map(function(m) { return m.n + ',' + m.m; }).join(';');
}

// R303 — full equality check on the valid-index array.
// Previously the cache validation used (nPts + first idx + last idx) only,
// which allowed two OPDs with same bounds but different internal NaN patterns
// to reuse the WRONG basis and silently produce false Zernike coefficients
// (audit 2026-06-12 : [0.250, -0.110] → contaminated to [0.205864, -0.116427]).
// Fix : compare the entire idxs array.
function _idxsEqual(a, b) {
  if (!a || !b) return false;
  if (a.length !== b.length) return false;
  for (var i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function _getOrBuildZernikeBasis(X, Y, mask, N, pupilRadiusMm, modeList, corneaOPD) {
  var key = _zernikeBasisKey(N, pupilRadiusMm, modeList);
  var cached = _zernikeBasisCache.get(key);

  // Build the actual idxs from current mask + OPD-finite pattern.
  var idxs = [];
  for (var i0 = 0; i0 < N; i0++) {
    if (mask[i0] && Number.isFinite(corneaOPD[i0])) idxs.push(i0);
  }
  var nPts = idxs.length, mCount = modeList.length;

  // R303 — exact equality on the full index array. Replaces the previous
  // 3-field heuristic (nPts + first + last).
  if (cached && _idxsEqual(idxs, cached.idxs)) {
    return { basis: cached.basis, ATA: cached.ATA, idxs: idxs, nPts: nPts, fromCache: true };
  }

  // Build basis from scratch (idxs already computed above)

  if (nPts < Math.max(3, mCount)) {
    return { basis: null, ATA: null, idxs: idxs, nPts: nPts, fromCache: false };
  }

  var ATA = new Float64Array(mCount * mCount);
  var basis = Array.from({ length: mCount }, function() { return new Float64Array(nPts); });

  for (var k = 0; k < nPts; k++) {
    var ii = idxs[k];
    var rho = Math.min(1, Math.hypot(X[ii], Y[ii]) / pupilRadiusMm);
    var theta = Math.atan2(Y[ii], X[ii]);
    var vals = new Float64Array(mCount);

    for (var a = 0; a < mCount; a++) {
      var v = zernikeOSA(modeList[a].n, modeList[a].m, rho, theta);
      vals[a] = v;
      basis[a][k] = v;
    }
    for (var a = 0; a < mCount; a++) {
      for (var b = 0; b < mCount; b++) {
        ATA[a * mCount + b] += vals[a] * vals[b];
      }
    }
  }

  // Evict oldest if cache too large
  if (_zernikeBasisCache.size >= _zernikeBasisCacheMaxSize) {
    var firstKey = _zernikeBasisCache.keys().next().value;
    _zernikeBasisCache.delete(firstKey);
  }
  _zernikeBasisCache.set(key, { basis: basis, ATA: ATA, idxs: idxs, nPts: nPts });

  return { basis: basis, ATA: ATA, idxs: idxs, nPts: nPts, fromCache: false };
}

function fitZernikeModesOnOPD(corneaOPD, X, Y, mask, N, pupilRadiusMm, modeList) {
  var mCount = modeList.length;
  var geom = _getOrBuildZernikeBasis(X, Y, mask, N, pupilRadiusMm, modeList, corneaOPD);
  var idxs = geom.idxs, nPts = geom.nPts;

  if (!geom.basis || nPts < Math.max(3, mCount)) {
    return {
      ok: false, idxs: idxs, nPts: nPts, modeList: modeList,
      coeffs: new Float64Array(mCount),
      basis: Array.from({ length: mCount }, function() { return new Float64Array(0); })
    };
  }

  var basis = geom.basis;
  // Only recompute ATb (data-dependent)
  var ATb = new Float64Array(mCount);
  for (var k = 0; k < nPts; k++) {
    var wv = corneaOPD[idxs[k]];
    for (var a = 0; a < mCount; a++) {
      ATb[a] += basis[a][k] * wv;
    }
  }

  try {
    // Copy ATA (solveLinearSystemGeneral may mutate via augmented matrix)
    var ATA = new Float64Array(geom.ATA);
    var coeffs = solveLinearSystemGeneral(ATA, ATb, mCount);

    // 2026-05-11 (Phase RQ-K) — Compute fit residual metrics.
    // Audit Round 15 P2-03 reproduced that rmsResidual_um was advertised
    // in the API but always null because we never computed it. For a
    // propagation feature based on polynomial truncation, this is a
    // CRITICAL validity indicator : if the cornea OPD contains energy
    // outside the fitted basis (n ≥ 5 modes, irregular surfaces, etc.),
    // the propagation silently drops that energy. We now :
    //   - reconstruct W_fit at every sample inside the pupil
    //   - compute residual r_i = W_orig(i) − W_fit(i)
    //   - report RMS, PV and L∞ on the residual
    //   - callers (e.g. Dai pipeline) can BLOCK the simulation when the
    //     residual exceeds a clinical threshold.
    var residualSumSq = 0, residualSum = 0;
    var residualMax  = 0, residualMin = 0;     // for PV
    var firstResidual = true;
    for (var k2 = 0; k2 < nPts; k2++) {
      var w_orig = corneaOPD[idxs[k2]];
      var w_fit = 0;
      for (var a2 = 0; a2 < mCount; a2++) {
        w_fit += coeffs[a2] * basis[a2][k2];
      }
      var r = w_orig - w_fit;
      residualSum   += r;
      residualSumSq += r * r;
      if (firstResidual) {
        residualMax = r;
        residualMin = r;
        firstResidual = false;
      } else {
        if (r > residualMax) residualMax = r;
        if (r < residualMin) residualMin = r;
      }
    }
    var residualMean = nPts > 0 ? (residualSum / nPts) : 0;
    var residualMeanSq = nPts > 0 ? (residualSumSq / nPts) : 0;
    var residualVar  = Math.max(0, residualMeanSq - residualMean * residualMean);

    // R294 audit: `rmsResidual_um` must be the true root-mean-square of the
    // residual, not the standard deviation after removing the residual mean.
    // When callers fit a partial basis without piston (for example HOA-only or
    // astig-only diagnostics), the old implementation could report 0 µm RMS
    // for a constant 5 µm unmodelled piston.  Keep the centred value as an
    // explicit diagnostic for callers that need spread independent of bias.
    var rmsResidual_um = Math.sqrt(residualMeanSq);
    var residualStd_um = Math.sqrt(residualVar);
    var pvResidual_um  = residualMax - residualMin;

    return {
      ok: true, idxs: idxs, nPts: nPts, modeList: modeList,
      coeffs: coeffs, basis: basis,
      rmsResidual_um:  rmsResidual_um,
      residualStd_um:  residualStd_um,
      pvResidual_um:   pvResidual_um,
      meanResidual_um: residualMean
    };
  } catch (e) {
    return {
      ok: false, idxs: idxs, nPts: nPts, modeList: modeList,
      coeffs: new Float64Array(mCount), basis: basis,
      rmsResidual_um: null, residualStd_um: null, pvResidual_um: null, meanResidual_um: null
    };
  }
}


// ------------------------------------------------------------
//  CORNEAL ASTIGMATISM REMOVAL WITH CYL / AXIS UNCERTAINTY
// ------------------------------------------------------------
function removeCornealAstigmatismWithUncertainty(
  corneaOPD, X, Y, mask, N, pupilRadiusMm, fraction, cylinderUncertaintyD, axisMisalignDeg
) {
  const modes = [
    { n: 2, m: -2 },
    { n: 2, m:  2 }
  ];

  const fit = fitZernikeModesOnOPDFinite(corneaOPD, X, Y, mask, N, pupilRadiusMm, modes);
  if (!fit.ok) {
    return { corrected: corneaOPD.slice(), astig: new Float64Array(N), astigInfo: {} };
  }

  const cNeg = fit.coeffs[0];
  const cPos = fit.coeffs[1];

  const mag = Math.hypot(cNeg, cPos);
  const axisRad = 0.5 * Math.atan2(cNeg, cPos);

  // Approximate mapping: cylinder uncertainty in D -> residual Z(2,\u00b12) coefficient in \u00b5m
  const sqrt6 = Math.sqrt(6);
  const residualCoeffUm =
    Math.max(0, Number(cylinderUncertaintyD) || 0) *
    pupilRadiusMm * pupilRadiusMm / (4 * sqrt6);

  const requestedRemovalMag = clamp01(fraction) * mag;
  const removalMag = Math.max(0, requestedRemovalMag - residualCoeffUm);

  const correctedAxisRad = axisRad + ((Number(axisMisalignDeg) || 0) * Math.PI / 180);

  const remNeg = removalMag * Math.sin(2 * correctedAxisRad);
  const remPos = removalMag * Math.cos(2 * correctedAxisRad);

  const astig = new Float64Array(N);
  const corrected = corneaOPD.slice();

  for (let k = 0; k < fit.nPts; k++) {
    const i = fit.idxs[k];
    const rem = remNeg * fit.basis[0][k] + remPos * fit.basis[1][k];
    astig[i] = rem;
    corrected[i] -= rem;
  }

  return {
    corrected,
    astig,
    astigInfo: {
      originalMag: mag,
      originalAxisDeg: wrapAxisPeriodicDeg(axisRad * 180 / Math.PI, 2),
      removalMag,
      correctedAxisDeg: wrapAxisPeriodicDeg(correctedAxisRad * 180 / Math.PI, 2),
      residualCoeffUm,
      coeffs: [cNeg, cPos]
    }
  };
}

/*
  IOL pose + synthetic toric support v3
  ----------------------------------
  Goal:
    - Add decentration / in-plane rotation / small-angle tilt to the implant map sampling.
    - Build an optional synthetic toric Z(2,±2) term from the current corneal astigmatism,
      using the same logic as the Toric Benefit module.
    - Add a dedicated distance-only IOL position robustness analysis.
*/

