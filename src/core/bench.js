// src/core/bench.js
//
// Simulation de banc optique / estimation de puissance d'implant.
// Regroupe quatre sections consecutives du code applicatif d'origine :
//   - PISTON+TILT ONLY FIT      : ajustement piston/tilt preservant la puissance
//   - FIXED RETINAL FOCUS PLANE : defocus a plan retinien fixe (reference-pupil)
//   - IOL POWER ESTIMATION      : estimation de puissance IOL (central / full-pupil)
//   - BENCH HELPERS             : utilitaires simulation (vergences, clonage metriques)
//
// 9 fonctions pures sauf pour APP.uiState en runtime (initialise par app-monolith.js).
// Doit etre charge AVANT src/app-monolith.js.
// Extrait sans modification de code.

// ============================================================
//  PISTON+TILT ONLY FIT  (bench mode — preserves power)
// ============================================================
function fitPistonTiltOnly(W, X, Y, mask, N) {
  var M = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0]
  ];
  for (var i = 0; i < N; i++) {
    if (!mask[i]) continue;
    var w = W[i];
    if (!Number.isFinite(w)) continue;
    var x = X[i], y = Y[i];
    M[0][0] += 1;   M[0][1] += x;   M[0][2] += y;   M[0][3] += w;
    M[1][0] += x;   M[1][1] += x*x; M[1][2] += x*y; M[1][3] += x*w;
    M[2][0] += y;   M[2][1] += x*y; M[2][2] += y*y; M[2][3] += y*w;
  }
  for (var col = 0; col < 3; col++) {
    var maxRow = col, maxVal = Math.abs(M[col][col]);
    for (var r = col + 1; r < 3; r++) {
      var v = Math.abs(M[r][col]);
      if (v > maxVal) { maxVal = v; maxRow = r; }
    }
    if (maxVal < 1e-18) return { coeff: new Float64Array(3), fit: new Float64Array(N) };
    if (maxRow !== col) { var tmp = M[col]; M[col] = M[maxRow]; M[maxRow] = tmp; }
    for (var r = col + 1; r < 3; r++) {
      var f = M[r][col] / M[col][col];
      for (var c = col; c <= 3; c++) M[r][c] -= f * M[col][c];
    }
  }
  var coeff = new Float64Array(3);
  for (var r = 2; r >= 0; r--) {
    var s = M[r][3];
    for (var c = r + 1; c < 3; c++) s -= M[r][c] * coeff[c];
    coeff[r] = Math.abs(M[r][r]) < 1e-18 ? 0 : s / M[r][r];
  }
  var fit = new Float64Array(N);
  for (var i = 0; i < N; i++) {
    fit[i] = coeff[0] + coeff[1] * X[i] + coeff[2] * Y[i];
  }
  return { coeff: coeff, fit: fit };
}

// ============================================================
//  FIXED RETINAL FOCUS PLANE / REFERENCE-PUPIL DEFOCUS
// ============================================================

function fixedDefocusEnabled(cfg) {
  return !!(cfg && cfg.defocusMode === 'refPupil');
}

/**
 * Fit piston + tilt while forcing the defocus coefficient a3 to a fixed value.
 *
 * Model:
 *   W(x,y) = a0 + a1*x + a2*y + a3Fixed*(x²+y²) + residual
 *
 * We subtract the fixed defocus first, then fit piston/tilt only.
 *
 * Units:
 *   W: µm
 *   x,y: mm
 *   a3Fixed: µm/mm²
 */
function fitPistonTiltFixedDefocus(W, X, Y, mask, N, a3Fixed) {
  if (!Number.isFinite(a3Fixed)) {
    return fitPistonTiltDefocus(W, X, Y, mask, N);
  }

  var r2 = precomputeR2(X, Y, N);
  var Wminus = new Float64Array(N);

  for (var i = 0; i < N; i++) {
    var wv = W[i];
    // R270 audit (2026-06-08) — port from AIOLsci R270. Preserve NaN holes
    // so fitPistonTiltOnly skips the same finite sample set as the source
    // wavefront. Zero-filling missing samples biases the piston/tilt fit
    // on asymmetric NaN maps.
    Wminus[i] = Number.isFinite(wv) ? (wv - a3Fixed * r2[i]) : NaN;
  }

  var pt = fitPistonTiltOnly(Wminus, X, Y, mask, N);

  var fit = new Float64Array(N);
  for (var j = 0; j < N; j++) {
    fit[j] = pt.fit[j] + a3Fixed * r2[j];
  }

  var coeff = new Float64Array(4);
  coeff[0] = pt.coeff[0];
  coeff[1] = pt.coeff[1];
  coeff[2] = pt.coeff[2];
  coeff[3] = a3Fixed;

  return {
    coeff: coeff,
    coeffs: coeff,
    fit: fit,
    fixedDefocus: true
  };
}

/**
 * Build residual wavefront according to the selected focus convention.
 *
 * Legacy:
 *   fit and remove piston + tilt + defocus for this exact pupil.
 *
 * Fixed reference pupil:
 *   keep a3 fixed from the reference pupil, but re-fit piston + tilt
 *   for the current pupil.
 */
function buildResidualFromTotalOPDWithFocusMode(totalOPD, grid, cfg, focusRefA3) {
  var N = cfg.gridN * cfg.gridN;
  var useFixed = fixedDefocusEnabled(cfg) && Number.isFinite(focusRefA3);

  if (!useFixed) {
    var fitLegacy = fitPistonTiltDefocus(totalOPD, grid.X, grid.Y, grid.mask, N);
    var residualLegacy = new Float64Array(N);

    for (var i = 0; i < N; i++) {
      // R270 audit (2026-06-08) — port from AIOLsci R270. Preserve NaN
      // coverage in the residual so psfFromWavefront() can report
      // _nanRatio/_nNaN diagnostics.
      residualLegacy[i] = Number.isFinite(totalOPD[i]) ? (totalOPD[i] - fitLegacy.fit[i]) : NaN;
    }

    return {
      residual: residualLegacy,
      coeff: fitLegacy.coeff,
      fit: fitLegacy.fit,
      focusInfo: {
        mode: 'perPupil',
        fixed: false,
        refA3: NaN,
        nativeA3: fitLegacy.coeff[3],
        deltaA3: 0,
        approxDeltaD: 0
      }
    };
  }

  // Native fit is kept only for diagnostic/reporting.
  var fitNative = fitPistonTiltDefocus(totalOPD, grid.X, grid.Y, grid.mask, N);
  var fitFixed = fitPistonTiltFixedDefocus(totalOPD, grid.X, grid.Y, grid.mask, N, focusRefA3);
  var residualFixed = new Float64Array(N);

  for (var j = 0; j < N; j++) {
    // R270 audit (2026-06-08) — same NaN-preservation contract for fixed
    // reference defocus mode.
    residualFixed[j] = Number.isFinite(totalOPD[j]) ? (totalOPD[j] - fitFixed.fit[j]) : NaN;
  }

  return {
    residual: residualFixed,
    coeff: fitFixed.coeff,
    fit: fitFixed.fit,
    focusInfo: {
      mode: 'refPupil',
      fixed: true,
      refA3: focusRefA3,
      nativeA3: fitNative.coeff[3],
      deltaA3: fitNative.coeff[3] - focusRefA3,
      // Paraxial equivalence used elsewhere in the code: D ≈ 2*a3.
      approxDeltaD: 2.0 * (fitNative.coeff[3] - focusRefA3)
    }
  };
}

/**
 * Compute baseline reference defocus coefficient a3 at cfg.defocusRefPupilMm.
 *
 * This is intentionally based on the baseline optical system:
 *   current cornea + current implant + current IOL pose.
 *
 * It defines the fixed retinal focus plane.
 */
function estimateBaselineReferenceDefocusA3(implantEntry, cfg) {
  var refPupil = Number.isFinite(cfg.defocusRefPupilMm) ? cfg.defocusRefPupilMm : 3.0;
  var apertureOffset = (typeof getR122PupilApertureOffset === 'function') ? getR122PupilApertureOffset() : null;
  var refGrid = buildPupilGrid(refPupil, cfg.gridN, apertureOffset);
  if (typeof _ensurePupilGridWorld === 'function') _ensurePupilGridWorld(refGrid, cfg);
  var N = cfg.gridN * cfg.gridN;

  var implantData = implantEntry && implantEntry.data ? implantEntry.data : implantEntry;
  if (!implantData) throw new Error('No implant data available for reference defocus');

  var simPoseEff = getEffectivePose(APP.uiState.selectedSimPose);
  var simPose = hasNonZeroIOLPose(simPoseEff) ? simPoseEff : null;

  var wiRef = sampleImplant(implantData, refGrid.XWorld || refGrid.X, refGrid.YWorld || refGrid.Y, N, cfg.sign, cfg.scale, simPose);
  var cov = computeFiniteCoverage(wiRef, refGrid.mask);
  if (cov.pct < 99.5) {
    throw new Error(
      'Reference pupil implant coverage insufficient: ' +
      cov.pct.toFixed(1) + '% at ' + refPupil.toFixed(1) + ' mm'
    );
  }

  ensureBestWavefrontSelected(refGrid);
  var corneaRef = getCurrentCorneaResult(refGrid, cfg);

  if (!hasFiniteCornealOPD(corneaRef.opl_um, refGrid.mask)) {
    throw new Error('Invalid corneal OPD at reference pupil ' + refPupil.toFixed(1) + ' mm');
  }

  var totalRef = new Float64Array(N);
  for (var i = 0; i < N; i++) totalRef[i] = corneaRef.opl_um[i] + wiRef[i];

  var fitRef = fitPistonTiltDefocus(totalRef, refGrid.X, refGrid.Y, refGrid.mask, N);

  return {
    pupilMm: refPupil,
    a3: fitRef.coeff[3],
    coeff: fitRef.coeff,
    approxPowerD: 2.0 * fitRef.coeff[3],
    implantName: implantEntry && implantEntry.name ? implantEntry.name : 'Implant',
    coveragePct: cov.pct,
    warning: corneaRef.warning || null
  };
}

// ============================================================
//  IOL POWER ESTIMATION — central vs full-pupil
// ============================================================
// Both return power in dioptres (vergence at image plane).
// Discrepancy between the two reveals asphericity, EDOF or
// diffractive structure.

/**
 * 1) Parabolic power: LS fit of a0+a1·X+a2·Y+a3·r² over the
 *    entire pupil. Per the AIOLsci OPD convention (see optics.js
 *    objectVergenceOPD: OPD ≈ (-L_D/2)·r²) we have a3 = -L_D/2,
 *    so the IOL optical power is L_D = -2·a3. With this
 *    convention a converging IOL reports a POSITIVE power.
 *    R92 (2026-05-30) — fix sign : was `+2 * a3` which inverted
 *    the sign for every IOL and triggered the diverging-lens
 *    warning on standard convex implants.
 */
function iolPowerParabolic(fitPTDCoeff) {
  return -2.0 * (fitPTDCoeff[3] || 0);
}

/**
 * 2) Central power: same LS model but restricted to the central
 *    zone r < rMaxMm (default 1.5 mm, i.e. 3 mm diameter).
 *    Gives the power of the central optical zone. Same sign
 *    convention as iolPowerParabolic (R92).
 */
function iolPowerCentral(W, X, Y, mask, N, rMaxMm) {
  rMaxMm = rMaxMm || 1.5;
  var rMax2 = rMaxMm * rMaxMm;
  // Build sub-mask for central zone
  var subMask = new Uint8Array(N);
  var cnt = 0;
  for (var i = 0; i < N; i++) {
    if (!mask[i]) continue;
    var r2 = X[i] * X[i] + Y[i] * Y[i];
    if (r2 <= rMax2) { subMask[i] = 1; cnt++; }
  }
  if (cnt < 10) return { power: NaN, a3: NaN, count: cnt, rMaxMm: rMaxMm };
  var fit = fitPistonTiltDefocus(W, X, Y, subMask, N);
  return {
    power: -2.0 * fit.coeff[3],
    a3:    fit.coeff[3],
    count: cnt,
    rMaxMm: rMaxMm
  };
}

// ============================================================
//  BENCH HELPERS
// ============================================================
function buildVergenceList(minD, maxD, stepD) {
  var out = [];
  for (var v = maxD; v >= minD - 0.5 * stepD; v -= stepD) out.push(v);
  return out;
}

function cloneMetricsForStorage(m) {
  var clone = {};
  for (var k in m) {
    if (!m.hasOwnProperty(k)) continue;
    var val = m[k];
    clone[k] = (val && typeof val.slice === 'function') ? val.slice() : val;
  }
  return clone;
}

