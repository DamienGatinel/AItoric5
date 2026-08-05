// src/metrics/displayNormalization.js
//
// DISPLAY-ONLY NORMALISATION — extrait de src/app-monolith.js sans modification.
// 4 fonctions (APP=0, DOM=2).

// ============================================================
//  DISPLAY-ONLY NORMALISATION — percentile denom for night scenes
// ------------------------------------------------------------
//  Night-driving rendering normalized by the absolute peak is often
//  dominated by the headlights: halos, pedestal glare and low-contrast
//  targets collapse into a dim background. Normalizing by a high
//  percentile instead lets us saturate a few hundred headlight pixels
//  and reveal the clinically relevant features (halos, pedestrian,
//  road sign). This MUST stay display-only — metrics are always
//  computed on the original linear arrays, never on the tone-mapped
//  preview.
// ============================================================

/** q-th percentile of the strictly-positive finite values in arr (q in [0,1]). */
function percentilePositiveForDisplay(arr, q) {
  var vals = [];
  for (var i = 0; i < arr.length; i++) {
    var v = arr[i];
    if (Number.isFinite(v) && v > 0) vals.push(v);
  }
  if (!vals.length) return NaN;
  vals.sort(function(a, b) { return a - b; });
  var pos = (vals.length - 1) * q;
  var lo = Math.floor(pos), hi = Math.ceil(pos);
  if (lo === hi) return vals[lo];
  var t = pos - lo;
  return vals[lo] * (1 - t) + vals[hi] * t;
}

/**
 * Denominator used for display normalisation of a preview.
 * - nightDriving → 99.5th percentile (clips headlights, reveals halos / targets)
 * - other modes  → absolute positive max (legacy behaviour)
 */
function previewDisplayDenom(data, mode) {
  if (mode === 'nightDriving') {
    var p995 = percentilePositiveForDisplay(data, 0.995);
    if (Number.isFinite(p995) && p995 > 1e-12) return p995;
  }

  var maxVal = 0;
  for (var i = 0; i < data.length; i++) {
    if (Number.isFinite(data[i]) && data[i] > maxVal) maxVal = data[i];
  }
  return maxVal > 1e-12 ? maxVal : 1;
}

/**
 * Tone mapping for display.
 * Letters: linear, inverted (white bg, dark letter).
 * Night: sqrt compression, dark bg, bright highlights.
 */
function toneMapPreview(v, mode) {
  var x = Math.max(0, v);

  // Communicative driving scene: stronger gamma so low-intensity halos and
  // glare pedestals around the headlights are visually more obvious. The
  // metrics remain computed on the original linear arrays — this mapping
  // affects only the on-screen rendering.
  if (mode === 'nightDriving') {
    return Math.pow(x, 0.35);
  }

  if (isNightLikeStimulus(mode)) return Math.sqrt(x);
  return Math.max(0, Math.min(1, v));
}

/**
 * Draw a convolved preview into a container element.
 * Scale is fixed across a comparison pair: caller provides refMax (max of
 * both A and B convolutions) so brightness is comparable.
 *
 * @param {string} elementId
 * @param {{data: Float64Array|Uint8ClampedArray, w:number, h:number}} convolved
 * @param {string} mode
 * @param {number} displayW
 * @param {number} displayH
 * @param {number} [refMax]
 * @param {boolean} [darkBg=false]
 */
function drawPreviewCanvas(elementId, convolved, mode, displayW, displayH, refMax, darkBg) {
  darkBg = !!darkBg;
  var container = document.getElementById(elementId);
  if (!container) return;
  var canvas = /** @type {HTMLCanvasElement} */ (document.createElement('canvas'));
  canvas.width = displayW; canvas.height = displayH;
  var ctx = canvas.getContext('2d');
  var data = convolved.data, sw = convolved.w, sh = convolved.h;

  // Find max for normalisation
  var maxVal = 0;
  if (refMax && refMax > 0) {
    maxVal = refMax;
  } else {
    for (var i = 0; i < data.length; i++) if (data[i] > maxVal) maxVal = data[i];
    maxVal = Math.max(maxVal, 1e-10);
  }

  // Determine background fill for letterboxing
  var isDark = isNightLikeStimulus(mode) || darkBg;
  var bgGray = isDark ? 0 : 255;

  // Compute aspect-ratio-preserving fit (letterbox)
  var srcAspect = sw / sh;
  var dstAspect = displayW / displayH;
  var fitW, fitH, offX, offY;
  if (srcAspect > dstAspect) {
    // Stimulus wider than canvas: fit to width, letterbox top/bottom
    fitW = displayW;
    fitH = Math.round(displayW / srcAspect);
    offX = 0;
    offY = Math.floor((displayH - fitH) / 2);
  } else {
    // Stimulus taller than canvas: fit to height, pillarbox left/right
    fitH = displayH;
    fitW = Math.round(displayH * srcAspect);
    offX = Math.floor((displayW - fitW) / 2);
    offY = 0;
  }

  var imgData = ctx.createImageData(displayW, displayH);
  var px = imgData.data;

  // Fill entire canvas with background first
  for (var i = 0; i < displayW * displayH; i++) {
    px[i * 4] = bgGray; px[i * 4 + 1] = bgGray; px[i * 4 + 2] = bgGray; px[i * 4 + 3] = 255;
  }

  // Draw fitted image with correct aspect ratio
  for (var iy = 0; iy < fitH; iy++) {
    for (var ix = 0; ix < fitW; ix++) {
      var sy = Math.floor((iy / fitH) * sh);
      var sx = Math.floor((ix / fitW) * sw);
      var raw = data[sy * sw + sx] / maxVal;
      var mapped = toneMapPreview(raw, mode);
      var gray;
      if (isNightLikeStimulus(mode)) {
        gray = Math.min(255, Math.round(mapped * 255));
      } else if (darkBg) {
        gray = Math.round(255 * (1 - mapped));
      } else {
        gray = Math.min(255, Math.round(mapped * 255));
      }
      var idx = ((offY + iy) * displayW + (offX + ix)) * 4;
      px[idx] = gray; px[idx + 1] = gray; px[idx + 2] = gray; px[idx + 3] = 255;
    }
  }
  ctx.putImageData(imgData, 0, 0);
  container.innerHTML = '';
  container.appendChild(canvas);
}

/**
 * High-level helper: render a paired preview (A vs B) with shared scale.
 * Used by toric analysis, HOA analysis, mono-eq click, etc.
 *
 * @param {string} idA, idB      - container element ids for the two previews
 * @param {Float64Array} psfA, psfB - PSF arrays (padded grid, size m×m)
 * @param {number} m             - padded grid dimension
 * @param {object} cfg           - simulation config (needs .fEye, .logmar)
 * @param {number} dxRetMm       - retinal pixel spacing
 * @param {string} mode          - 'letters' | 'night'
 * @param {number} displayW, displayH - canvas display dimensions
 */

/**
 * Build a reusable PSF provider for preview renderers.
 * The provider always returns a COPY of the PSF so callers may safely feed it
 * to MTF/convolution FFTs without corrupting the shared workspace buffer.
 */
function makePreviewPSFProvider(residual, grid, cfg, opticsSupport, ws, apod, buffers) {
  var bufs = buffers || null;
  if (!bufs && grid && cfg && opticsSupport) {
    var N = (cfg.gridN || Math.round(Math.sqrt(grid.X && grid.X.length || 0))) ** 2;
    if (!N || !Number.isFinite(N)) N = (grid.X && grid.X.length) || 0;
    bufs = {
      r2: (typeof precomputeR2 === 'function' && grid.X && grid.Y) ? precomputeR2(grid.X, grid.Y, grid.X.length) : null,
      W: new Float64Array(grid.X ? grid.X.length : 0),
      psfPoly: new Float64Array((opticsSupport.m || (cfg.gridN * (cfg.padFactor || 2))) ** 2),
      tmpResamp: new Float64Array((opticsSupport.m || (cfg.gridN * (cfg.padFactor || 2))) ** 2)
    };
  }
  return function previewPSFAtVergence(vergence_D) {
    var L = Number.isFinite(+vergence_D) ? +vergence_D : 0;
    if (typeof computePSFAtVergenceCopy === 'function') {
      return computePSFAtVergenceCopy(residual, grid, cfg, L, opticsSupport, ws, apod, bufs);
    }
    if (typeof computeOpticalMetricsAtVergence === 'function') {
      var m = computeOpticalMetricsAtVergence(residual, grid, cfg, L, opticsSupport, ws, apod, bufs);
      if (m && m.psf) return (typeof copyPsfWithDiagnostics === 'function') ? copyPsfWithDiagnostics(m.psf) : new Float64Array(m.psf);
    }
    return null;
  };
}

/**
 * Canonical paired optotype preview used by Toric Benefit, HOA Benefit and
 * legacy result panels.  It deliberately routes through the same
 * renderPreviewStimulus → convolvePreviewStimulus → drawPreviewCanvas chain as
 * the Toric Optimizer visual report, including the perceived-vs-retinal
 * orientation switch in cropPsfKernelForConvolution().
 */
function drawPairedPreview(idA, idB, psfA, psfB, m, cfg, dxRetMm, mode, displayW, displayH, psfProviderA, psfProviderB, vergence_D, opts) {
  mode = mode || 'letters';
  opts = opts || {};
  if (mode === 'off') return;
  if (typeof renderPreviewStimulus !== 'function' || typeof convolvePreviewStimulus !== 'function' || typeof drawPreviewCanvas !== 'function') {
    var miss = [];
    if (typeof renderPreviewStimulus !== 'function') miss.push('renderPreviewStimulus');
    if (typeof convolvePreviewStimulus !== 'function') miss.push('convolvePreviewStimulus');
    if (typeof drawPreviewCanvas !== 'function') miss.push('drawPreviewCanvas');
    if (typeof console !== 'undefined' && console.warn) console.warn('[drawPairedPreview] unavailable helper(s): ' + miss.join(', '));
    return;
  }

  // Round 22 — the two compared optical cases can legitimately have distinct
  // retinal sampling after cornea→IOL propagation rebuilds the support.  Render
  // each stimulus with its own dxRetMm/m instead of silently forcing case B onto
  // the base-case sampling.  When both samplings are identical this collapses to
  // the previous shared-stimulus path.
  var mA = Number.isFinite(+m) && +m > 0 ? +m : 0;
  var dxA = Number.isFinite(+dxRetMm) && +dxRetMm > 0 ? +dxRetMm : NaN;
  var mB = Number.isFinite(+opts.mB) && +opts.mB > 0 ? +opts.mB : mA;
  var dxB = Number.isFinite(+opts.dxRetMmB) && +opts.dxRetMmB > 0 ? +opts.dxRetMmB : dxA;

  var logmar = Number.isFinite(cfg && +cfg.logmar) ? +cfg.logmar : 0;
  var stimA = renderPreviewStimulus(mode, dxA, cfg && cfg.fEye, logmar, {});
  var sameSampling = (mA === mB) && Math.abs(dxA - dxB) < 1e-12;
  var stimB = sameSampling ? stimA : renderPreviewStimulus(mode, dxB, cfg && cfg.fEye, logmar, {});
  if (!stimA || !stimA.data || !stimA.w || !stimA.h || !stimB || !stimB.data || !stimB.w || !stimB.h) return;

  var L = Number.isFinite(+vergence_D) ? +vergence_D : 0;
  var pA = (typeof psfProviderA === 'function') ? (psfProviderA(L) || psfA) : psfA;
  var pB = (typeof psfProviderB === 'function') ? (psfProviderB(L) || psfB) : psfB;
  if (!pA || !pB) return;

  var bA = convolvePreviewStimulus(stimA, pA, mA, undefined, mode);
  var bB = convolvePreviewStimulus(stimB, pB, mB, undefined, mode);
  if (!bA || !bB || !bA.data || !bB.data) return;

  var refMax = 0;
  for (var i = 0; i < bA.data.length; i++) if (bA.data[i] > refMax) refMax = bA.data[i];
  for (var j = 0; j < bB.data.length; j++) if (bB.data[j] > refMax) refMax = bB.data[j];
  if (!(refMax > 0)) refMax = 1;

  var darkBg = (typeof isNightLikeStimulus === 'function') ? isNightLikeStimulus(mode) : (mode === 'night' || mode === 'nightDriving');
  drawPreviewCanvas(idA, bA, mode, displayW, displayH, refMax, darkBg);
  drawPreviewCanvas(idB, bB, mode, displayW, displayH, refMax, darkBg);

  try {
    var aEl = document.getElementById(idA), bEl = document.getElementById(idB);
    var orient = bA.orientationMode || (typeof previewOrientationMode === 'function' ? previewOrientationMode() : 'perceived_scene_rotate_psf_180');
    if (aEl) aEl.setAttribute('data-preview-orientation', orient);
    if (bEl) bEl.setAttribute('data-preview-orientation', orient);
  } catch (_) {}
}
