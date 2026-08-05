// src/core/opticsPipeline.js
//
// Pipeline haut-niveau de calcul optique : orchestration des FFT, PSF, OTF, MTF,
// metriques, resampling, gestion polychromatique.
//
// 19 fonctions :
//   CONFIG & VALIDATION :
//     - validateRuntimeConfig(cfg)          : validation de la config runtime
//     - readRuntimeConfig()                 : lecture (pure, testable)
//     - validateUniformAxis(axis, label)    : verifie l'uniformite d'un axe
//     - validateImportedWavefrontGrid(...)  : validation d'une grille importee
//     - computeFiniteCoverage(...)          : couverture finite mask
//
//   OPERATIONS ARRAY :
//     - normalizeArraySumInPlace(arr)
//     - addScaledArrayInPlace(dst, src, k)
//     - precomputeR2(X, Y, N)               : |x|^2 + |y|^2 (utile pour vergence)
//
//   VERGENCE :
//     - addVergenceOPDToBuffer(...)
//     - addVergenceOnlyInPlace(...)
//
//   RESAMPLING :
//     - resamplePSFToReferenceDx(...)
//     - buildResamplingPlan(...)
//     - applyResamplingPlan(...)
//
//   POLYCHROMATIQUE :
//     - prepareOpticsSupport(cfg, grid)     : prepare le support poly (plans, apod, etc.)
//
//   METRIQUES & PSF HAUT-NIVEAU :
//     - computeMetricsFromPSF(...)
//     - computeOpticalMetricsAtVergence(...)
//     - computePSFAtVergence(...)           : API principale mono
//     - computePSFAtVergenceCopy(...)
//     - computePolyPSFAtVergence(...)       : API principale poly
//
// Aucune reference APP.* ou DOM. Module pur, testable standalone.
// Dependances :
//   - core/fft.js          (fft2d, createFFTWorkspace, fftshift2d)
//   - core/psfMtf.js       (psfFromWavefront, otfFromPsf, mtfFromOtf, metrics)
//   - core/fftConvolve.js  (indirectement via psfMtf)
//
// Doit etre charge APRES fft.js, psfMtf.js et AVANT app-monolith.js.
// Extrait sans modification de code.

// ============================================================
//  PURE CONFIG VALIDATION (no DOM — testable standalone)
// ============================================================

function validateRuntimeConfig(cfg) {
  if (!Number.isFinite(cfg.wavelength) || cfg.wavelength < 400 || cfg.wavelength > 700) throw new Error('Invalid simulation wavelength: ' + cfg.wavelength);
  if (!isPowerOfTwo(cfg.gridN)) throw new Error('Grid N must be a power of 2');
  if (!isPowerOfTwo(cfg.gridN * cfg.padFactor)) throw new Error('GridN x padFactor must be a power of 2');
  if (cfg.polyEnabled && (!Number.isFinite(cfg.polyRefWavelengthNm) || cfg.polyRefWavelengthNm < 400 || cfg.polyRefWavelengthNm > 700))
    throw new Error('Invalid polychromatic reference wavelength');
  if (cfg.defocusMode === 'refPupil') {
    if (!Number.isFinite(cfg.defocusRefPupilMm) || cfg.defocusRefPupilMm < 1.5 || cfg.defocusRefPupilMm > 6.5) {
      throw new Error('Invalid reference pupil for fixed-defocus mode: ' + cfg.defocusRefPupilMm);
    }
  }
}

/**
 * Read + validate runtime configuration from the UI (convenience wrapper).
 * @returns {RuntimeConfig}
 * @throws {Error} If any parameter is invalid
 */
function readRuntimeConfig() {
  var cfg = collectRuntimeConfigFromUI();
  validateRuntimeConfig(cfg);
  return cfg;
}

// ── Pure helper (no DOM) ──

// ── Array helpers ──
function normalizeArraySumInPlace(arr) {
  var sum = 0;
  for (var i = 0; i < arr.length; i++) sum += arr[i];
  if (sum > 0) { var inv = 1 / sum; for (var i = 0; i < arr.length; i++) arr[i] *= inv; }
}

function addScaledArrayInPlace(dst, src, scale) {
  for (var i = 0; i < dst.length; i++) dst[i] += scale * src[i];
}

// ── Precompute r^2 for vergence OPD ──
function precomputeR2(X, Y, N) {
  var r2 = new Float64Array(N);
  for (var i = 0; i < N; i++) r2[i] = X[i] * X[i] + Y[i] * Y[i];
  return r2;
}

// ── Add vergence defocus to a wavefront buffer ──
function addVergenceOPDToBuffer(W, residual, r2, N, L_D) {
  if (!Number.isFinite(L_D) || Math.abs(L_D) < 1e-15) {
    for (var i = 0; i < N; i++) W[i] = residual[i];
    return;
  }

  const s_mm = 1000.0 / Math.abs(L_D);
  const s2 = s_mm * s_mm;
  const sign = -Math.sign(L_D);

  for (var i = 0; i < N; i++) {
    W[i] = residual[i] + sign * 1000.0 * (Math.sqrt(s2 + r2[i]) - s_mm);
  }
}

function addVergenceOnlyInPlace(W, r2, N, L_D) {
  if (!Number.isFinite(L_D) || Math.abs(L_D) < 1e-15) return;

  const s_mm = 1000.0 / Math.abs(L_D);
  const s2 = s_mm * s_mm;
  const sign = -Math.sign(L_D);

  for (var i = 0; i < N; i++) {
    W[i] += sign * 1000.0 * (Math.sqrt(s2 + r2[i]) - s_mm);
  }
}

// ── PSF resampling across wavelengths ──
function resamplePSFToReferenceDx(psfSrc, n, dxSrcMm, dxRefMm, out) {
  // Short-circuit: skip interpolation when source ≈ reference sampling
  if (Math.abs(dxSrcMm - dxRefMm) < 1e-15) {
    out.set(psfSrc);
    return;
  }
  var c = n >> 1;
  var invScale = dxRefMm / dxSrcMm;
  var areaScale = invScale * invScale;
  for (var y = 0; y < n; y++) {
    var ys = c + (y - c) * invScale;
    for (var x = 0; x < n; x++) {
      var xs = c + (x - c) * invScale;
      var v = bilinearSample2D(psfSrc, n, xs, ys);
      out[y * n + x] = Number.isFinite(v) ? (v * areaScale) : 0;
    }
  }
}

// ── Pre-computed resampling plan (indices + weights) ──
// Builds a lookup table so that resamplePSFToReferenceDx can be
// replaced by a simple weighted read per pixel, avoiding repeated
// floor/tx/ty computations across hundreds of vergence steps.

/**
 * Precompute bilinear interpolation plan for resampling a PSF from one retinal
 * pixel pitch to another (used in polychromatic mode to align λ-dependent grids).
 * Returns null if source and reference pitches are identical (no resampling needed).
 *
 * @param {number} n - Grid dimension
 * @param {number} dxSrcMm - Source pixel pitch (mm)
 * @param {number} dxRefMm - Reference pixel pitch (mm)
 * @returns {ResamplingPlan|null}
 */
function buildResamplingPlan(n, dxSrcMm, dxRefMm) {
  if (Math.abs(dxSrcMm - dxRefMm) < 1e-15) return null; // identity — no plan needed
  var c = n >> 1;
  var invScale = dxRefMm / dxSrcMm;
  var areaScale = invScale * invScale;
  var sz = n * n;
  // For each output pixel: 4 source indices + 4 weights
  var idx0 = new Int32Array(sz);   // top-left
  var idx1 = new Int32Array(sz);   // top-right
  var idx2 = new Int32Array(sz);   // bottom-left
  var idx3 = new Int32Array(sz);   // bottom-right
  var w0 = new Float64Array(sz);
  var w1 = new Float64Array(sz);
  var w2 = new Float64Array(sz);
  var w3 = new Float64Array(sz);
  var valid = new Uint8Array(sz);  // 1 if inside bounds

  for (var y = 0; y < n; y++) {
    var ys = c + (y - c) * invScale;
    var iy = Math.floor(ys);
    var ty = ys - iy;
    var base = y * n;
    for (var x = 0; x < n; x++) {
      var xs = c + (x - c) * invScale;
      var ix = Math.floor(xs);
      var tx = xs - ix;
      var k = base + x;
      if (ix < 0 || iy < 0 || ix >= n - 1 || iy >= n - 1) {
        valid[k] = 0;
        continue;
      }
      valid[k] = 1;
      var srcBase = iy * n + ix;
      idx0[k] = srcBase;
      idx1[k] = srcBase + 1;
      idx2[k] = srcBase + n;
      idx3[k] = srcBase + n + 1;
      w0[k] = (1 - tx) * (1 - ty) * areaScale;
      w1[k] = tx * (1 - ty) * areaScale;
      w2[k] = (1 - tx) * ty * areaScale;
      w3[k] = tx * ty * areaScale;
    }
  }
  return { n: n, sz: sz, idx0: idx0, idx1: idx1, idx2: idx2, idx3: idx3,
           w0: w0, w1: w1, w2: w2, w3: w3, valid: valid };
}

/**
 * Apply a precomputed bilinear resampling plan to a PSF array.
 * Each output pixel is a weighted sum of 4 source neighbours.
 *
 * @param {Float64Array} psfSrc - Source PSF (n × n)
 * @param {ResamplingPlan} plan - Precomputed plan from buildResamplingPlan
 * @param {Float64Array} out - Output buffer (n × n)
 */
function applyResamplingPlan(psfSrc, plan, out) {
  var sz = plan.sz;
  var idx0 = plan.idx0, idx1 = plan.idx1, idx2 = plan.idx2, idx3 = plan.idx3;
  var w0 = plan.w0, w1 = plan.w1, w2 = plan.w2, w3 = plan.w3;
  var valid = plan.valid;
  for (var k = 0; k < sz; k++) {
    if (!valid[k]) { out[k] = 0; continue; }
    out[k] = psfSrc[idx0[k]] * w0[k]
           + psfSrc[idx1[k]] * w1[k]
           + psfSrc[idx2[k]] * w2[k]
           + psfSrc[idx3[k]] * w3[k];
  }
}

/**
 * Build the optical support structure shared across all vergence steps.
 * Computes the diffraction-limited PSF, retinal pixel pitch, VSOTF neural weights,
 * and (in polychromatic mode) per-wavelength resampling plans.
 *
 * @param {PupilGrid} grid - Pupil sampling grid
 * @param {RuntimeConfig} cfg - Simulation configuration
 * @param {Float64Array|null} apod - Stiles-Crawford apodisation (or null)
 * @param {FFTWorkspace} workspace - FFT workspace
 * @returns {OpticsSupport}
 */
// ── Optics support: mono or polychromatic ──
function prepareOpticsSupport(grid, cfg, apod, workspace) {
  var N = cfg.gridN * cfg.gridN;
  var m = cfg.gridN * cfg.padFactor;
  var pupilDx = grid.x[1] - grid.x[0];
  var zeroes = new Float64Array(N);

  if (!cfg.polyEnabled) {
    var dxRetMm = ((cfg.wavelength * 1e-6) / cfg.nAq) * cfg.fEye / (m * pupilDx);
    var psfDL = psfFromWavefront(zeroes, grid.mask, cfg.gridN, cfg.wavelength * 1e-3, cfg.padFactor, workspace, apod).slice();
    return {
      poly: false, m: m, dxRetMm: dxRetMm, psfDL: psfDL,
      vsSupport: getVSOTFSupport(psfDL, m, dxRetMm, cfg.fEye, null),
      spectral: [{ nm: cfg.wavelength, weight: 1, dxRetMm: dxRetMm }]
    };
  }

  // Polychromatic mode
  var dxRetMmRef = ((cfg.polyRefWavelengthNm * 1e-6) / cfg.nAq) * cfg.fEye / (m * pupilDx);
  var spectral = cfg.polySpectrum.map(function(line) {
    var dxLam = ((line.nm * 1e-6) / cfg.nAq) * cfg.fEye / (m * pupilDx);
    return {
      nm: line.nm, weight: line.weight, dxRetMm: dxLam,
      resampPlan: buildResamplingPlan(m, dxLam, dxRetMmRef)  // null if identity
    };
  });
  var psfDLPoly = new Float64Array(m * m);
  var tmp = new Float64Array(m * m);
  for (var si = 0; si < spectral.length; si++) {
    var line = spectral[si];
    var psfLam = psfFromWavefront(zeroes, grid.mask, cfg.gridN, line.nm * 1e-3, cfg.padFactor, workspace, apod);
    if (line.resampPlan) {
      applyResamplingPlan(psfLam, line.resampPlan, tmp);
    } else {
      tmp.set(psfLam);
    }
    addScaledArrayInPlace(psfDLPoly, tmp, line.weight);
  }
  normalizeArraySumInPlace(psfDLPoly);
  return {
    poly: true, m: m, dxRetMm: dxRetMmRef, psfDL: psfDLPoly,
    vsSupport: getVSOTFSupport(psfDLPoly, m, dxRetMmRef, cfg.fEye, null),
    spectral: spectral
  };
}

/**
 * Extract all optical quality metrics from a single PSF.
 * Computes OTF (via FFT of PSF), then samples MTF at standard frequencies,
 * calculates Strehl ratio, VSOTF, MTFa, encircled energy, and halo metrics.
 *
 * @param {Float64Array} psf - Point Spread Function (m × m, normalised)
 * @param {OpticsSupport} support - Optical context (DL-PSF, pixel pitch, etc.)
 * @param {RuntimeConfig} cfg - Configuration (frequency list, angles)
 * @param {FFTWorkspace} workspace - FFT workspace
 * @returns {OpticalMetrics}
 */
// ── Compute all optical metrics from a PSF ──
function computeMetricsFromPSF(psf, support, cfg, workspace) {
  var m = support.m;
  var otf = otfFromPsf(psf, m, workspace);
  var vs = vsotfFromOtf(otf.re, otf.im, support.vsSupport);
  var mtf = mtfFromOtf(otf.re, otf.im, m, workspace);
  // R67: resolve all standard MTF cuts at once. The legacy mtf20/50/100
  // fields remain the selected user-facing mode, but explicit X/Y,
  // sagittal/tangential and radial values are now carried for Zemax audits.
  var mtfXY = (typeof sampleMTFresolved === 'function')
    ? sampleMTFresolved(mtf, m, support.dxRetMm, cfg.mtfFreqs, cfg)
    : sampleMTFmeanXY(mtf, m, support.dxRetMm, cfg.mtfFreqs, cfg);
  var mtfRad = sampleMTFradial(mtf, m, support.dxRetMm, cfg.mtfFreqs, cfg.mtfrAngles || 64);
  var mtfa = sampleMTFa(mtf, m, support.dxRetMm, cfg.mtfaMaxFreq || 50, cfg.mtfaStep || 5, cfg.mtfaAngles || 32);
  var eeHalo = computeEEandHalo(psf, m, support.dxRetMm);
  var _f20 = cfg.mtfFreqs[0], _f50 = cfg.mtfFreqs[1], _f100 = cfg.mtfFreqs[2];
  return {
    psf: psf, otf: otf, mtf: mtf, dxRetMm: support.dxRetMm,
    mtfAxisMode: mtfXY._mtfAxisMode || 'st_mean',
    mtfFreqUnit: mtfXY._mtfFreqUnit || 'cycles_per_mm_retina',
    strehl: strehlRatio(psf, support.psfDL),
    vsotf: vs.clipped, vsotfRaw: vs.raw, logVsotf: vs.log,
    mtf20: mtfXY[_f20], mtf50: mtfXY[_f50], mtf100: mtfXY[_f100],
    mtf20_x: mtfXY['x_' + _f20], mtf50_x: mtfXY['x_' + _f50], mtf100_x: mtfXY['x_' + _f100],
    mtf20_y: mtfXY['y_' + _f20], mtf50_y: mtfXY['y_' + _f50], mtf100_y: mtfXY['y_' + _f100],
    mtf20_sag: mtfXY['sag_' + _f20], mtf50_sag: mtfXY['sag_' + _f50], mtf100_sag: mtfXY['sag_' + _f100],
    mtf20_tan: mtfXY['tan_' + _f20], mtf50_tan: mtfXY['tan_' + _f50], mtf100_tan: mtfXY['tan_' + _f100],
    mtf20_st: mtfXY['st_' + _f20], mtf50_st: mtfXY['st_' + _f50], mtf100_st: mtfXY['st_' + _f100],
    mtfr20: mtfRad[_f20], mtfr50: mtfRad[_f50], mtfr100: mtfRad[_f100],
    mtf20_radial: mtfRad[_f20], mtf50_radial: mtfRad[_f50], mtf100_radial: mtfRad[_f100],
    meridians: mtfXY._meridians || null,
    mtfMeridianTangentialDeg: mtfXY._meridians ? mtfXY._meridians.thetaTdeg : NaN,
    mtfMeridianSagittalDeg: mtfXY._meridians ? mtfXY._meridians.thetaSdeg : NaN,
    mtfMeridianRatio: mtfXY._meridians ? mtfXY._meridians.ratio : NaN,
    mtfa: mtfa,
    ee10: eeHalo.ee10, ee20: eeHalo.ee20, ee50: eeHalo.ee50,
    haloRatio_25_150: eeHalo.haloRatio_25_150,
    // GPT5-P0.2 (round-7) — propagate PSF NaN diagnostics in the
    // metrics output so the TF row builder can stamp
    // BLOCKED_PSF_PARTIAL_COVERAGE.
    psfNanRatio: (psf && Number.isFinite(psf._nanRatio)) ? psf._nanRatio : 0,
    psfNNaN:     (psf && Number.isFinite(psf._nNaN))     ? psf._nNaN     : 0,
    psfNMask:    (psf && Number.isFinite(psf._nMask))    ? psf._nMask    : 0
  };
}

/**
 * Compute optical metrics at a single vergence, handling both mono and polychromatic paths.
 * Adds vergence-dependent defocus to the residual wavefront, computes the PSF
 * (summing weighted spectral PSFs in poly mode), and returns full metrics.
 *
 * @param {Float64Array} residual - Residual wavefront OPD (µm)
 * @param {PupilGrid} grid - Pupil grid
 * @param {RuntimeConfig} cfg - Configuration
 * @param {number} L - Object vergence (D)
 * @param {OpticsSupport} support - Optical context
 * @param {FFTWorkspace} workspace - FFT workspace
 * @param {Float64Array|null} apod - Apodisation
 * @param {Object} buffers - Preallocated scratch buffers {r2, W, psfPoly, tmpResamp}
 * @returns {OpticalMetrics}
 */
// ── Compute metrics at a specific vergence (mono or poly) ──
function computeOpticalMetricsAtVergence(residual, grid, cfg, L, support, workspace, apod, buffers) {
  var N = cfg.gridN * cfg.gridN;
  var r2 = buffers.r2, W = buffers.W;

  if (!support.poly) {
    // Monochromatic
    addVergenceOPDToBuffer(W, residual, r2, N, L);
    var psf = psfFromWavefront(W, grid.mask, cfg.gridN, cfg.wavelength * 1e-3, cfg.padFactor, workspace, apod);
    return computeMetricsFromPSF(psf, support, cfg, workspace);
  }

  // Polychromatic: incoherent sum of PSFs (uses pre-computed resampling plans)
  var psfPoly = buffers.psfPoly;
  var tmpResamp = buffers.tmpResamp;
  psfPoly.fill(0);
  // GPT5-P0.2 (round-7 GPT-5.5 audit, 2026-05-07) — track worst-case
  // PSF NaN coverage across all spectral lines, exactly like the
  // companion `computePolyPSFAtVergence`. Without this, a wavelength
  // computed on a corrupted sub-aperture would be averaged silently
  // into psfPoly, and the downstream BLOCKED_PSF_PARTIAL_COVERAGE
  // guard in roi.js would never fire.
  var maxNanRatio_pm = 0, maxNNaN_pm = 0, maxNMask_pm = 0;
  for (var si = 0; si < support.spectral.length; si++) {
    var line = support.spectral[si];
    addVergenceOPDToBuffer(W, residual, r2, N, L);
    var chromShift = chromaticFocusShiftD(line.nm, cfg);
    if (Math.abs(chromShift) > 1e-15) addVergenceOnlyInPlace(W, r2, N, chromShift);
    var psfLam = psfFromWavefront(W, grid.mask, cfg.gridN, line.nm * 1e-3, cfg.padFactor, workspace, apod);
    if (psfLam && Number.isFinite(psfLam._nanRatio) && psfLam._nanRatio > maxNanRatio_pm) {
      maxNanRatio_pm = psfLam._nanRatio;
      maxNNaN_pm     = psfLam._nNaN  || 0;
      maxNMask_pm    = psfLam._nMask || 0;
    }
    if (line.resampPlan) {
      applyResamplingPlan(psfLam, line.resampPlan, tmpResamp);
    } else {
      tmpResamp.set(psfLam);  // identity (ref wavelength)
    }
    addScaledArrayInPlace(psfPoly, tmpResamp, line.weight);
  }
  normalizeArraySumInPlace(psfPoly);
  // Attach diagnostics so downstream consumers (sweepThroughFocus
  // poly path, convolvePreviewStimulus) can read them.
  try {
    Object.defineProperty(psfPoly, '_nanRatio', { value: maxNanRatio_pm, enumerable: false, writable: true, configurable: true });
    Object.defineProperty(psfPoly, '_nNaN',     { value: maxNNaN_pm,     enumerable: false, writable: true, configurable: true });
    Object.defineProperty(psfPoly, '_nMask',    { value: maxNMask_pm,    enumerable: false, writable: true, configurable: true });
  } catch (e) { /* non-fatal */ }
  return computeMetricsFromPSF(psfPoly, support, cfg, workspace);
}

// ── Unified PSF helper (mono or poly, single vergence) ──
// Thin wrapper so every call site uses the same backend.
function computePSFAtVergence(residual, grid, cfg, L, support, ws, apod, bufs) {
  return computeOpticalMetricsAtVergence(residual, grid, cfg, L, support, ws, apod, bufs).psf;
}

function computePSFAtVergenceCopy(residual, grid, cfg, L, support, ws, apod, bufs) {
  var psf = computePSFAtVergence(residual, grid, cfg, L, support, ws, apod, bufs);
  // GPT5-P0.1 (round-7 GPT-5.5 audit, 2026-05-07) — preserve _nanRatio
  // and _nNaN/_nMask diagnostics across the copy. Float64Array.slice()
  // drops non-enumerable properties, which silently disabled the
  // BLOCKED_PSF_PARTIAL_COVERAGE guard for any cached PSF.
  if (typeof copyPsfWithDiagnostics === 'function') {
    return copyPsfWithDiagnostics(psf);
  }
  return (psf && typeof psf.slice === 'function') ? psf.slice() : Float64Array.from(psf || []);
}

/**
 * Compute ONLY the polychromatic PSF at a given vergence, without computing OTF/MTF/VSOTF/MTFa.
 * This is the fast path for matrix cell rendering where only the PSF is needed for convolution.
 * For monochromatic mode, falls back to psfFromWavefront directly.
 *
 * @param {Float64Array} residual - Residual wavefront OPD (µm)
 * @param {PupilGrid} grid - Pupil grid
 * @param {RuntimeConfig} cfg - Configuration
 * @param {number} L - Object vergence (D)
 * @param {OpticsSupport} support - Optical context (must have poly = true)
 * @param {FFTWorkspace} workspace - FFT workspace
 * @param {Float64Array|null} apod - Apodisation
 * @param {Object} buffers - Preallocated scratch buffers {r2, W, psfPoly, tmpResamp}
 * @returns {Float64Array} normalized PSF (m × m)
 */
function computePolyPSFAtVergence(residual, grid, cfg, L, support, workspace, apod, buffers) {
  var N = cfg.gridN * cfg.gridN;
  if (!support || !support.poly) {
    // Mono fallback
    addVergenceOPDToBuffer(buffers.W, residual, buffers.r2, N, L);
    return psfFromWavefront(buffers.W, grid.mask, cfg.gridN, cfg.wavelength * 1e-3, cfg.padFactor, workspace, apod);
  }
  var psfPoly = buffers.psfPoly;
  var tmpResamp = buffers.tmpResamp;
  psfPoly.fill(0);
  // GPT4-P1.5 (round-6 GPT-5.5 audit, 2026-05-07) — propagate PSF NaN
  // diagnostics across the polychromatic aggregation. Each per-line
  // psfLam carries _nanRatio / _nNaN / _nMask attached by
  // psfFromWavefront. The previous code averaged the PSF buffers
  // without preserving these diagnostics, so the downstream guard in
  // roi.js (BLOCKED_PSF_PARTIAL_COVERAGE) saw _psfNanRatio=0 and
  // accepted a corrupted polychromatic simulation as clean.
  // We track the worst-case NaN ratio across all spectral lines and
  // attach it to psfPoly so convolvePreviewStimulus and roi.js see it.
  var maxNanRatio_p = 0, maxNNaN_p = 0, maxNMask_p = 0;
  for (var si = 0; si < support.spectral.length; si++) {
    var line = support.spectral[si];
    addVergenceOPDToBuffer(buffers.W, residual, buffers.r2, N, L);
    var chromShift = chromaticFocusShiftD(line.nm, cfg);
    if (Math.abs(chromShift) > 1e-15) addVergenceOnlyInPlace(buffers.W, buffers.r2, N, chromShift);
    var psfLam = psfFromWavefront(buffers.W, grid.mask, cfg.gridN, line.nm * 1e-3, cfg.padFactor, workspace, apod);
    // Track worst-case NaN coverage across all wavelengths : if ANY
    // wavelength has a corrupted sub-aperture, the polychromatic PSF
    // is also corrupted.
    if (psfLam && Number.isFinite(psfLam._nanRatio) && psfLam._nanRatio > maxNanRatio_p) {
      maxNanRatio_p = psfLam._nanRatio;
      maxNNaN_p     = psfLam._nNaN  || 0;
      maxNMask_p    = psfLam._nMask || 0;
    }
    if (line.resampPlan) {
      applyResamplingPlan(psfLam, line.resampPlan, tmpResamp);
    } else {
      tmpResamp.set(psfLam);
    }
    addScaledArrayInPlace(psfPoly, tmpResamp, line.weight);
  }
  normalizeArraySumInPlace(psfPoly);
  // Attach the aggregated NaN diagnostics on the polychromatic PSF
  // buffer (non-enumerable so they don't pollute serialization but
  // can still be read by downstream code).
  try {
    Object.defineProperty(psfPoly, '_nanRatio', { value: maxNanRatio_p, enumerable: false, writable: true, configurable: true });
    Object.defineProperty(psfPoly, '_nNaN',     { value: maxNNaN_p,     enumerable: false, writable: true, configurable: true });
    Object.defineProperty(psfPoly, '_nMask',    { value: maxNMask_p,    enumerable: false, writable: true, configurable: true });
  } catch (e) { /* non-fatal */ }
  return psfPoly;
}

// ── Validation functions ──
function validateUniformAxis(axis, name) {
  if (!axis || axis.length < 8) throw new Error(name + ': axis too short (' + (axis ? axis.length : 0) + ')');
  var d0 = axis[1] - axis[0];
  if (!Number.isFinite(d0) || Math.abs(d0) < 1e-12) throw new Error(name + ': invalid spacing');
  var maxDeviation = 0;
  for (var i = 1; i < axis.length; i++) {
    var d = axis[i] - axis[i - 1];
    if (!Number.isFinite(d) || d <= 0) throw new Error(name + ': axis must be strictly increasing at index ' + i);
    var dev = Math.abs(d - d0);
    if (dev > maxDeviation) maxDeviation = dev;
  }
  var relDev = maxDeviation / Math.abs(d0);
  // Tier 1: float noise (< 0.2%) — silent, expected from JSON/CSV serialization
  // Tier 2: suspicious (0.2%–1%) — warn, grid treated as uniform
  // Tier 3: structurally non-uniform (> 1%) — throw, bilinear interp would be wrong
  if (relDev > 0.01) {
    throw new Error(name + ': non-uniform spacing (maxDev=' + (relDev * 100).toFixed(2) + '% at step ' + d0.toExponential(3) + '). Bilinear interpolation requires a uniform grid.');
  } else if (relDev > 0.002) {
    console.warn(name + ': minor non-uniform spacing (' + (relDev * 100).toFixed(3) + '%). Treating as uniform with step=' + d0.toExponential(4));
  }
}

function validateImportedWavefrontGrid(grid, label) {
  if (!grid || !grid.x || !grid.y || !grid.w) throw new Error(label + ': missing grid arrays');
  if (!Number.isFinite(grid.nx)) grid.nx = grid.x.length;
  if (!Number.isFinite(grid.ny)) grid.ny = grid.y.length;
  if (grid.x.length !== grid.nx) throw new Error(label + ': x length mismatch (' + grid.x.length + ' vs nx=' + grid.nx + ')');
  if (grid.y.length !== grid.ny) throw new Error(label + ': y length mismatch (' + grid.y.length + ' vs ny=' + grid.ny + ')');
  if (grid.w.length !== grid.nx * grid.ny) throw new Error(label + ': wavefront length mismatch (' + grid.w.length + ' vs ' + (grid.nx * grid.ny) + ')');

  // Try validation — if non-uniform, resample then re-validate
  var needResample = false;
  try { validateUniformAxis(grid.x, label + ' x'); } catch (ex) { needResample = true; }
  if (!needResample) {
    try { validateUniformAxis(grid.y, label + ' y'); } catch (ex) { needResample = true; }
  }
  if (needResample) {
    console.warn(label + ': non-uniform grid detected — resampling to uniform spacing');
    grid = resampleToUniformGrid(grid);
    grid = attachUniformGridMeta(grid);
    // Re-validate after resampling (should now pass)
    validateUniformAxis(grid.x, label + ' x (resampled)');
    validateUniformAxis(grid.y, label + ' y (resampled)');
  }

  var finite = 0;
  for (var i = 0; i < grid.w.length; i++) { if (Number.isFinite(grid.w[i])) finite++; }
  grid.validPct = 100 * finite / Math.max(1, grid.w.length);
  // O-P0.1 (Opus audit S1.2.a, 2026-05-06) — graduated thresholds.
  //   Publication-grade : reject < 50 % (existing).
  //   Clinical-pilot    : reject < 95 % when source is 'elevation' (i.e.
  //                        a Pentacam topography map). For an implant
  //                        wavefront an isolated NaN is acceptable, but
  //                        an elevation map with > 5 % corruption causes
  //                        the cornea OPD to be sampled on a sub-aperture
  //                        and silently shifts every downstream metric.
  if (grid.validPct < 50) {
    console.warn(label + ': low finite coverage (' + grid.validPct.toFixed(1) + '%)');
  }
  // Detect "elevation source" via either a label hint or grid.source if set
  // by the caller (Pentacam / Scansys / MS39 elevation parsers).
  var isElev = (typeof label === 'string' && /elevation/i.test(label))
            || grid.source === 'elevation'
            || grid.kind   === 'elevation';
  if (isElev && grid.validPct < 95) {
    var msg = label + ': cornea elevation map with '
            + (100 - grid.validPct).toFixed(1) + '% NaN cells '
            + '— refusing to use for clinical-grade simulation. '
            + 'Re-export the topography or trim the corrupted region.';
    if (typeof console !== 'undefined' && console.error) console.error(msg);
    var err = new Error(msg);
    err.code = 'ELEVATION_PARTIAL_NAN';
    err.validPct = grid.validPct;
    throw err;
  }
  return grid;
}

// GPT-P0.2 (round-3 GPT-5.5 audit, 2026-05-07) — elevation-surface
// validator. Distinct from validateImportedWavefrontGrid because :
//   - wavefront grids carry the OPD field as `grid.w` ;
//   - corneal elevation maps from Pentacam / MS39 / Anterion / Scansys
//     carry the elevation field as `surface.z`.
// The previous validator threw "missing grid arrays" when invoked on
// an elevation surface — so the 95 % NaN guard was effectively dead
// code on the clinical Pentacam path. GPT reproduced this by importing
// a corrupted Pentacam : the simulation produced a numeric R from a
// sub-aperture PSF.
//
// This function checks the same 95 % threshold but on the surface's
// `.z` field. Throws ELEVATION_PARTIAL_NAN with `validPct` when below.
// Optional `opts.mask` lets callers compute coverage only inside a
// clinically-relevant region (e.g. pupil radius + margin) rather than
// over the whole instrument export rectangle.
function validateElevationSurfaceGrid(surface, label, opts) {
  if (!surface) throw new Error(label + ': missing elevation surface');
  if (!surface.x || !surface.y || !surface.z) {
    throw new Error(label + ': missing elevation surface arrays (x, y, z)');
  }
  var z = surface.z;
  var mask = opts && opts.mask ? opts.mask : (surface.mask || null);

  // GPT8-P1.2 (round-10 GPT-5.5 audit, 2026-05-08) — auto-derive a
  // disk mask when none is provided. The previous behaviour counted
  // NaN over the whole rectangular export, so a circular topography
  // (Pentacam / MS39 / Anterion polar→cartesian) of 6 mm radius in a
  // 12×12 mm square had ~78.5 % finite coverage — perfectly valid
  // clinically — and was rejected by the 95 % threshold.
  //
  // We only auto-derive when the surface looks centred (x and y span
  // both negative and positive) and has at least 4 samples per axis ;
  // a non-centred export keeps the legacy whole-rectangle count.
  if (!mask) {
    try {
      var xs = surface.x, ys = surface.y;
      if (xs && ys && xs.length >= 4 && ys.length >= 4) {
        var xMin = +Infinity, xMax = -Infinity;
        var yMin = +Infinity, yMax = -Infinity;
        for (var ix = 0; ix < xs.length; ix++) {
          if (Number.isFinite(xs[ix])) {
            if (xs[ix] < xMin) xMin = xs[ix];
            if (xs[ix] > xMax) xMax = xs[ix];
          }
        }
        for (var iy = 0; iy < ys.length; iy++) {
          if (Number.isFinite(ys[iy])) {
            if (ys[iy] < yMin) yMin = ys[iy];
            if (ys[iy] > yMax) yMax = ys[iy];
          }
        }
        // Treat as centred if both axes straddle 0 with reasonable
        // symmetry (within 10 % of half-extent).
        var hxAbs = Math.max(Math.abs(xMin), Math.abs(xMax));
        var hyAbs = Math.max(Math.abs(yMin), Math.abs(yMax));
        var asymX = (xMax + xMin);
        var asymY = (yMax + yMin);
        var centred = hxAbs > 0 && hyAbs > 0
          && Math.abs(asymX) < 0.1 * hxAbs
          && Math.abs(asymY) < 0.1 * hyAbs;
        if (centred) {
          // GPT18-PostFix (round-19+, 2026-05-08) — adaptive disk
          // auto-mask. The original implementation (round 14)
          // inscribed the largest disk in the grid bounding box
          // (`min(hxAbs, hyAbs)`), but a real Pentacam grid spans
          // ~14×14 mm (R=7 mm) while the reliable measurement zone
          // is typically only ~5 mm — so the corners between 5 mm
          // and 7 mm are NaN and the 95% threshold rejected many
          // perfectly-usable real exports.
          //
          // We now try a sequence of progressively smaller disks
          // (full extent, 0.85, 0.70, 0.55) and keep the FIRST one
          // that passes the 95% threshold. If none passes, we fall
          // back to the smallest disk so the error message reports
          // the most charitable validPct. Surgeons can also pass
          // `opts.maskRadiusMm` to force an explicit radius.
          var fullR = Math.min(hxAbs, hyAbs) + 1e-6;
          var rTries;
          if (opts && Number.isFinite(opts.maskRadiusMm) && opts.maskRadiusMm > 0) {
            rTries = [opts.maskRadiusMm];
          } else {
            rTries = [fullR, fullR * 0.85, fullR * 0.70, fullR * 0.55];
          }
          var bestR = rTries[rTries.length - 1];
          var bestMask = null;
          var bestPct  = 0;
          for (var rt = 0; rt < rTries.length; rt++) {
            var diskR = rTries[rt];
            var tryMask = new Uint8Array(z.length);
            var tryInside = 0, tryFinite = 0;
            for (var jy = 0; jy < ys.length; jy++) {
              for (var jx = 0; jx < xs.length; jx++) {
                var rr = Math.hypot(xs[jx], ys[jy]);
                if (rr <= diskR) {
                  tryMask[jy * xs.length + jx] = 1;
                  tryInside++;
                  if (Number.isFinite(z[jy * xs.length + jx])) tryFinite++;
                }
              }
            }
            var pct = tryInside > 0 ? (100 * tryFinite / tryInside) : 0;
            if (pct >= 95 || rt === rTries.length - 1) {
              bestR = diskR; bestMask = tryMask; bestPct = pct;
              if (pct >= 95) break;
            }
          }
          mask = bestMask;
          surface.mask         = mask;
          surface.maskAuto     = true;
          surface.maskDiskR_mm = bestR;
        }
      }
    } catch (_e) { mask = null; /* fail-safe : revert to legacy count */ }
  }

  var inside = 0, finite = 0;
  for (var i = 0; i < z.length; i++) {
    if (mask && !mask[i]) continue;
    inside++;
    if (Number.isFinite(z[i])) finite++;
  }
  // When no mask is provided AND auto-derivation didn't fire, count
  // over the whole rectangle (legacy behaviour).
  if (!mask) inside = z.length;
  var validPct = 100 * finite / Math.max(1, inside);
  surface.validPct = validPct;
  if (validPct < 95) {
    var msg = label + ': cornea elevation surface has only '
            + validPct.toFixed(1) + '% finite coverage '
            + (mask ? '(inside the auto-derived disk mask, R='
                    + (surface.maskDiskR_mm || 0).toFixed(2) + ' mm) '
                    : '')
            + '(threshold 95% for clinical-grade simulation). '
            + 'Re-export the topography or trim the corrupted region.';
    if (typeof console !== 'undefined' && console.error) console.error(msg);
    var err = new Error(msg);
    err.code = 'ELEVATION_PARTIAL_NAN';
    err.validPct = validPct;
    err.surface = label;
    throw err;
  }
  return surface;
}

function computeFiniteCoverage(values, mask) {
  var inside = 0, finite = 0;
  for (var i = 0; i < values.length; i++) {
    if (!mask[i]) continue;
    inside++;
    if (Number.isFinite(values[i])) finite++;
  }
  return { inside: inside, finite: finite, pct: inside > 0 ? 100 * finite / inside : 0 };
}

// ┌──────────────────────────────────────────────────────────────────────────┐
// │  §2  SOURCES — Cornea & implant parsers, synthetic cornea              │
// │                                                                        │
// │  Cornea: Pentacam CSV, Anterion CSV, OPDScan CSV, MS39 CSV/WF         │
// │  Implant: CSV, XLSX, JSON import + normalization + resampling          │
// │  Synthetic: buildReferenceBiconicCornea, loadReferenceBiconicCornea    │
// │  Demo: loadExampleMS39TopoEye, EXAMPLE_MS39_TOPO_DATA                 │
// └──────────────────────────────────────────────────────────────────────────┘
