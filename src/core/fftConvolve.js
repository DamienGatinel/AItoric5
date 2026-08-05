// src/core/fftConvolve.js
//
// Convolutions FFT optotype-aware et helpers sur les noyaux PSF.
//
// Fonctions :
//   - fftConvolveSame(image, iw, ih, kernel, kw, kh)
//     Convolution FFT circulaire, sortie meme taille que l'image.
//   - cropPsfKernel(psf, m, halfSize) / cropPsfKernelForDisplay / cropPsfKernelForConvolution
//     Decoupes de PSF centrees pour convolution ou affichage.
//   - rotateKernel180(data, n)
//     Rotation 180 degres (convention convolution vs correlation).
//   - previewPerceivedOrientationEnabled()
//     Lit une checkbox UI (document.getElementById) — defaut true.
//   - kernelStatsForConvolution(data)
//     Statistiques somme/max/min/etc.
//   - inferStimulusBackgroundValue(stimulus, mode)
//     Heuristique pour la valeur de fond d'un stimulus.
//   - fftConvolveSameWithBackground / *Linear / *LinearWithBackground
//     Variantes : preservation d'energie, arriere-plan non nul, lineaire.
//
// Dependances :
//   - fft2d, fftshift2d, createFFTWorkspace   -> src/core/fft.js
//   - document.getElementById (runtime only)  -> DOM global
//
// Doit etre charge APRES fft.js et AVANT src/app-monolith.js.
// Extrait sans modification de code.

function fftConvolveSame(image, iw, ih, kernel, kw, kh) {
  // Output same size as image — use independent pw/ph to save memory
  const ow = iw + kw - 1, oh = ih + kh - 1;
  let pw = 1; while (pw < ow) pw <<= 1;
  let ph = 1; while (ph < oh) ph <<= 1;

  const len = pw * ph;
  const aRe = new Float64Array(len), aIm = new Float64Array(len);
  const bRe = new Float64Array(len), bIm = new Float64Array(len);
  for (let y = 0; y < ih; y++) for (let x = 0; x < iw; x++) aRe[y * pw + x] = image[y * iw + x];
  for (let y = 0; y < kh; y++) for (let x = 0; x < kw; x++) bRe[y * pw + x] = kernel[y * kw + x];

  fft2d(aRe, aIm, ph, pw, false);
  fft2d(bRe, bIm, ph, pw, false);

  const cRe = new Float64Array(len), cIm = new Float64Array(len);
  for (let i = 0; i < len; i++) {
    cRe[i] = aRe[i] * bRe[i] - aIm[i] * bIm[i];
    cIm[i] = aRe[i] * bIm[i] + aIm[i] * bRe[i];
  }
  fft2d(cRe, cIm, ph, pw, true);

  const result = new Float64Array(iw * ih);
  const y0 = (kh - 1) >> 1, x0 = (kw - 1) >> 1;
  for (let y = 0; y < ih; y++)
    for (let x = 0; x < iw; x++)
      result[y * iw + x] = Math.max(0, Math.min(1, cRe[(y + y0) * pw + (x + x0)]));
  return result;
}

function cropPsfKernel(psf, m, halfSize) {
  halfSize = halfSize || 64;
  const c = m >> 1;
  const h = Math.min(halfSize, c - 1);
  const sz = 2 * h + 1;
  const out = new Float64Array(sz * sz);
  for (let y = 0; y < sz; y++)
    for (let x = 0; x < sz; x++)
      out[y * sz + x] = psf[(c - h + y) * m + (c - h + x)];
  return { data: out, size: sz };
}

function rotateKernel180(data, n) {
  const out = new Float64Array(data.length);
  for (let y = 0; y < n; y++) {
    const yy = n - 1 - y;
    for (let x = 0; x < n; x++) {
      out[y * n + x] = data[yy * n + (n - 1 - x)];
    }
  }
  return out;
}

function previewPerceivedOrientationEnabled() {
  // Display previews are intended to represent the PERCEIVED scene by
  // default, not the raw inverted retinal mosaic.  In a browser the user may
  // opt out via #cfgPreviewPerceived; in Node/headless audit bundles there is
  // no DOM, so keep the clinical default and do not throw.
  if (typeof document === 'undefined' || !document.getElementById) return true;
  var el = document.getElementById('cfgPreviewPerceived');
  return !el || !!el.checked;
}

function previewOrientationMode() {
  return previewPerceivedOrientationEnabled() ? 'perceived_scene_rotate_psf_180' : 'raw_retinal_image';
}

function cropPsfKernelForDisplay(psf, m, halfSize) {
  var k = cropPsfKernel(psf, m, halfSize);
  var perceived = previewPerceivedOrientationEnabled();
  if (perceived) {
    // A displayed optotype is authored in scene/perceptual coordinates.  The
    // physical retinal image is inverted by the eye; to display what the
    // patient perceives after cortical re-inversion, convolve the scene with
    // the PSF rotated by 180°.  Disabling #cfgPreviewPerceived intentionally
    // shows the raw retinal mosaic.
    k.data = rotateKernel180(k.data, k.size);
  }
  k.orientationMode = perceived ? 'perceived_scene_rotate_psf_180' : 'raw_retinal_image';
  return k;
}

// ============================================================
//  CONVOLUTION HELPERS — optotype-aware padding + energy-preserving
//  crop for physical (unsigned) PSFs, untouched for signed/neural PSFs.
// ============================================================

/** Inspect a kernel patch: sign, total energy, max magnitude. */
function kernelStatsForConvolution(data) {
  var sum = 0;
  var absSum = 0;
  var hasNegative = false;
  var maxAbs = 0;

  for (var i = 0; i < data.length; i++) {
    var v = data[i];
    if (!Number.isFinite(v)) continue;
    sum += v;
    absSum += Math.abs(v);
    if (v < -1e-14) hasNegative = true;
    if (Math.abs(v) > maxAbs) maxAbs = Math.abs(v);
  }

  return {
    sum: sum,
    absSum: absSum,
    hasNegative: hasNegative,
    maxAbs: maxAbs
  };
}

/**
 * Convolution-grade PSF crop: like cropPsfKernelForDisplay but, for physical
 * (unsigned) PSFs, renormalises energy to 1 so that crop-induced halo loss
 * does not penalise the convolved image. For signed visual / neural PSFs
 * (kernels with negative lobes), the kernel is left as-is — renormalising by
 * the algebraic sum there would flip or amplify contrast.
 */
function cropPsfKernelForConvolution(psf, m, halfSize) {
  var k = cropPsfKernelForDisplay(psf, m, halfSize || 96);
  var st = kernelStatsForConvolution(k.data);

  k.energyBeforeNorm = st.sum;
  k.absEnergyBeforeNorm = st.absSum;
  k.signedKernel = st.hasNegative;

  // Signed visual PSF / neural PSF: do not renormalize by algebraic sum.
  if (st.hasNegative || !(Math.abs(st.sum) > 1e-12)) {
    return k;
  }

  // Physical optical PSF: preserve energy after crop.
  var out = new Float64Array(k.data.length);
  for (var i = 0; i < k.data.length; i++) out[i] = k.data[i] / st.sum;

  k.data = out;
  k.energyAfterNorm = 1.0;
  return k;
}

/**
 * Infer the background level to pad with during convolution.
 * - Night scenes → 0 (dark field).
 * - Letter-like stimuli → sample 4 corner regions of the image: if their
 *   mean is > 0.5, assume white paper (bg = 1), else dark field (bg = 0).
 * - If the stimulus carries an explicit numeric `bg` field, trust it.
 */
function inferStimulusBackgroundValue(stimulus, mode) {
  // Both 'night' and 'nightDriving' stimuli live on a dark field.
  if (mode && (mode === 'night' || mode === 'nightDriving' ||
               (typeof isNightLikeStimulus === 'function' && isNightLikeStimulus(mode)))) {
    return 0;
  }
  if (stimulus && Number.isFinite(stimulus.bg)) return stimulus.bg;

  // Infer from the image corners. Letters/gratings have white corners.
  if (!stimulus || !stimulus.data || !stimulus.w || !stimulus.h) return 0;

  var data = stimulus.data;
  var w = stimulus.w, h = stimulus.h;
  var r = Math.max(2, Math.min(8, Math.floor(Math.min(w, h) / 10)));
  var sum = 0, n = 0;

  function addRegion(x0, y0, x1, y1) {
    for (var y = y0; y < y1; y++) {
      for (var x = x0; x < x1; x++) {
        var v = data[y * w + x];
        if (Number.isFinite(v)) {
          sum += v;
          n++;
        }
      }
    }
  }

  addRegion(0, 0, r, r);
  addRegion(w - r, 0, w, r);
  addRegion(0, h - r, r, h);
  addRegion(w - r, h - r, w, h);

  var meanCorner = n ? (sum / n) : 0;
  return meanCorner > 0.5 ? 1.0 : 0.0;
}

/**
 * FFT convolution with an explicit constant-value extension of the image.
 * Pads the input by (kw-1)/2 × (kh-1)/2 on each side with `bgValue` before
 * convolving, then crops the central iw × ih window. For bgValue ≈ 0 it
 * falls back to the legacy zero-padded path.
 */
function fftConvolveSameWithBackground(image, iw, ih, kernel, kw, kh, bgValue) {
  bgValue = Number.isFinite(bgValue) ? bgValue : 0;

  // Zero background is the old behavior.
  if (Math.abs(bgValue) < 1e-12) {
    return fftConvolveSame(image, iw, ih, kernel, kw, kh);
  }

  var padX = (kw - 1) >> 1;
  var padY = (kh - 1) >> 1;
  var ew = iw + 2 * padX;
  var eh = ih + 2 * padY;

  var ext = new Float64Array(ew * eh);
  for (var i = 0; i < ext.length; i++) ext[i] = bgValue;

  for (var y = 0; y < ih; y++) {
    var srcOff = y * iw;
    var dstOff = (y + padY) * ew + padX;
    for (var x = 0; x < iw; x++) {
      ext[dstOff + x] = image[srcOff + x];
    }
  }

  var convExt = fftConvolveSame(ext, ew, eh, kernel, kw, kh);
  var out = new Float64Array(iw * ih);

  for (var yy = 0; yy < ih; yy++) {
    var src = (yy + padY) * ew + padX;
    var dst = yy * iw;
    for (var xx = 0; xx < iw; xx++) {
      out[dst + xx] = convExt[src + xx];
    }
  }

  return out;
}

/**
 * Linear (UNCLAMPED) FFT convolution — same geometry as fftConvolveSame, but
 * the output is returned as-is without the [0, 1] clipping.
 *
 * Required for signed/neural (band-pass) visual PSFs, whose negative lobes
 * carry real contrast information. Clipping would destroy that signal before
 * the IQ metrics are even computed. Display-side clipping (when converting
 * to 8-bit) is unchanged and happens elsewhere.
 */
function fftConvolveSameLinear(image, iw, ih, kernel, kw, kh) {
  const ow = iw + kw - 1, oh = ih + kh - 1;
  let pw = 1; while (pw < ow) pw <<= 1;
  let ph = 1; while (ph < oh) ph <<= 1;

  const len = pw * ph;
  const aRe = new Float64Array(len), aIm = new Float64Array(len);
  const bRe = new Float64Array(len), bIm = new Float64Array(len);
  for (let y = 0; y < ih; y++) for (let x = 0; x < iw; x++) aRe[y * pw + x] = image[y * iw + x];
  for (let y = 0; y < kh; y++) for (let x = 0; x < kw; x++) bRe[y * pw + x] = kernel[y * kw + x];

  fft2d(aRe, aIm, ph, pw, false);
  fft2d(bRe, bIm, ph, pw, false);

  const cRe = new Float64Array(len), cIm = new Float64Array(len);
  for (let i = 0; i < len; i++) {
    cRe[i] = aRe[i] * bRe[i] - aIm[i] * bIm[i];
    cIm[i] = aRe[i] * bIm[i] + aIm[i] * bRe[i];
  }
  fft2d(cRe, cIm, ph, pw, true);

  const result = new Float64Array(iw * ih);
  const y0 = (kh - 1) >> 1, x0 = (kw - 1) >> 1;
  for (let y = 0; y < ih; y++)
    for (let x = 0; x < iw; x++)
      result[y * iw + x] = cRe[(y + y0) * pw + (x + x0)]; // NO clip — linear out
  return result;
}

/**
 * Linear (UNCLAMPED) background-extended FFT convolution — same padding trick
 * as fftConvolveSameWithBackground, but delegates to fftConvolveSameLinear so
 * negative lobes of signed PSFs are preserved through to the IQ pipeline.
 */
function fftConvolveSameWithBackgroundLinear(image, iw, ih, kernel, kw, kh, bgValue) {
  bgValue = Number.isFinite(bgValue) ? bgValue : 0;

  if (Math.abs(bgValue) < 1e-12) {
    return fftConvolveSameLinear(image, iw, ih, kernel, kw, kh);
  }

  var padX = (kw - 1) >> 1;
  var padY = (kh - 1) >> 1;
  var ew = iw + 2 * padX;
  var eh = ih + 2 * padY;

  var ext = new Float64Array(ew * eh);
  for (var i = 0; i < ext.length; i++) ext[i] = bgValue;

  for (var y = 0; y < ih; y++) {
    var srcOff = y * iw;
    var dstOff = (y + padY) * ew + padX;
    for (var x = 0; x < iw; x++) {
      ext[dstOff + x] = image[srcOff + x];
    }
  }

  var convExt = fftConvolveSameLinear(ext, ew, eh, kernel, kw, kh);
  var out = new Float64Array(iw * ih);

  for (var yy = 0; yy < ih; yy++) {
    var src = (yy + padY) * ew + padX;
    var dst = yy * iw;
    for (var xx = 0; xx < iw; xx++) {
      out[dst + xx] = convExt[src + xx];
    }
  }

  return out;
}

