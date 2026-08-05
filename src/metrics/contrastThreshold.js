// src/metrics/contrastThreshold.js
//
// Extrait de src/app-monolith.js sans modification de code.
// 2 fonctions, refs APP=0, DOM=1.
//
// Liste : renderSingleLetterAtContrast, computeLetterContrastThreshold

// ============================================================
//  6C — SIMULATED LETTER CONTRAST THRESHOLD (logCS)
// ------------------------------------------------------------
//  Principle: render the same Sloan letter at decreasing contrast
//  levels (100 / 50 / 25 / 12.5 / 6%), convolve each with the PSF,
//  and look for the lowest contrast at which the recognition margin
//  (6B) still exceeds a safe threshold. This mirrors letter-contrast
//  threshold tests used clinically to probe visual function beyond
//  high-contrast acuity. Output includes an equivalent logCS estimate.
// ============================================================

/**
 * Render a single Sloan letter at a specified Michelson-like contrast.
 * The paper stays at 1.0 and the stroke is set to `1 − contrast` (in [0,1]).
 * Geometry matches renderSingleLetter exactly so that recognition
 * templates still align.
 *
 * @param {string} letter
 * @param {number} dxRetMm
 * @param {number} fEyeMm
 * @param {number} logmar
 * @param {number} contrast  [0,1], 1 = full black/white contrast
 */
function renderSingleLetterAtContrast(letter, dxRetMm, fEyeMm, logmar, contrast) {
  if (typeof document === 'undefined') return null;
  contrast = (Number.isFinite(contrast) && contrast > 0) ? Math.min(1, contrast) : 1;
  var strokeGray01 = 1 - contrast;                       // 0 = black, 1 = white
  var strokeGray255 = Math.max(0, Math.min(255, Math.round(strokeGray01 * 255)));
  var hex = strokeGray255.toString(16).padStart(2, '0');
  var strokeHex = '#' + hex + hex + hex;

  var letter1 = normalizedSloanLetter(letter || 'C');
  var letterHpx = _letterPxSize(dxRetMm, fEyeMm, logmar);
  var fontSize = Math.max(12, Math.round(letterHpx * 0.9));
  var padding = 24;
  var cnv = document.createElement('canvas');
  var ctx = cnv.getContext('2d');
  ctx.font = 'bold ' + fontSize + 'px DejaVu Sans, Arial, sans-serif';
  var metrics = ctx.measureText(letter1);
  var w = Math.max(letterHpx + 2 * padding, Math.ceil(metrics.width) + 2 * padding);
  var h = letterHpx + 2 * padding;
  cnv.width = w; cnv.height = h;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = strokeHex;
  ctx.font = 'bold ' + fontSize + 'px DejaVu Sans, Arial, sans-serif';
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillText(letter1, Math.round((w - metrics.width) / 2), padding);
  var imgData = ctx.getImageData(0, 0, w, h);
  var arr = new Float64Array(w * h);
  for (var i = 0; i < w * h; i++) arr[i] = imgData.data[i * 4] / 255.0;
  return { data: arr, w: w, h: h, trueLetter: letter1, contrast: contrast };
}

/**
 * Simulate a psychophysical letter-contrast threshold for a given PSF.
 * Returns the lowest contrast at which the Sloan recognition margin
 * (best-confuser softmax gap) is still above `opts.marginThreshold`.
 *
 * @param {Float64Array} psf         physical PSF (m × m, unsigned)
 * @param {number} m                 PSF array width
 * @param {{fEye:number,logmar:number}} cfg
 * @param {number} dxRetMm
 * @param {string} [letter='E']      Sloan-like letter
 * @param {{contrasts?:number[], marginThreshold?:number, sigma?:number,
 *          useProbability?:boolean, probabilityThreshold?:number}} [opts]
 * @returns {{thresholdContrast:number, logCS:number,
 *           byContrast:Array<{contrast:number,margin:number,probabilityTrue:number}>}|null}
 */
function computeLetterContrastThreshold(psf, m, cfg, dxRetMm, letter, opts) {
  opts = opts || {};
  var letter1 = normalizedSloanLetter(letter || 'C');

  var contrasts = (opts.contrasts && opts.contrasts.length)
    ? opts.contrasts.slice()
    : [1.00, 0.50, 0.25, 0.125, 0.06];
  // Ensure high→low ordering so we find threshold on the way down.
  contrasts.sort(function(a, b) { return b - a; });
  var marginThreshold = Number.isFinite(opts.marginThreshold) ? opts.marginThreshold : 0.02;
  var probabilityThreshold = Number.isFinite(opts.probabilityThreshold) ? opts.probabilityThreshold : 0.55;
  var useProbability = !!opts.useProbability;

  var byContrast = [];
  var threshold = null; // last contrast that still passed

  // Additional pass criterion: require a minimum ABSOLUTE residual stroke
  // contrast (local darkness) in the image-space. Pure template correlation
  // is largely scale-invariant with respect to the input contrast level, so
  // without an absolute floor the simulated threshold can drop unrealistically
  // low. This is a minimal proxy for a noise/decision model.
  var outputContrastThreshold = Number.isFinite(opts.outputContrastThreshold)
    ? opts.outputContrastThreshold
    : 0.05;

  for (var i = 0; i < contrasts.length; i++) {
    var c = contrasts[i];
    var stim = renderSingleLetterAtContrast(letter1, dxRetMm, cfg.fEye, cfg.logmar, c);
    if (!stim) continue;
    // Convolve with the FFT pipeline (bg-aware path via convolvePreviewStimulus).
    var conv = convolvePreviewStimulus(stim, psf, m, undefined, 'sloan');
    var rec = computeRecognitionMargin(letter1, { data: conv.data, w: stim.w, h: stim.h }, { sigma: opts.sigma });
    // GPT5-P0.1 (round-7 GPT-5.5 audit, 2026-05-07) — pass `conv` whole
    // so `_psfNanRatio` reaches roi.js. Reconstructing { data, w, h }
    // dropped the PSF coverage diagnostic and let a corrupted PSF
    // produce a finite contrast-threshold score.
    var iq  = computeConvolvedImageQuality(stim, conv, 'letters');

    if (!rec || !iq) continue;

    var recognitionPass = useProbability
      ? (Number.isFinite(rec.probabilityTrue) && rec.probabilityTrue >= probabilityThreshold)
      : (Number.isFinite(rec.margin) && rec.margin >= marginThreshold);

    var contrastPass =
      Number.isFinite(iq.absoluteStrokeContrast) &&
      iq.absoluteStrokeContrast >= outputContrastThreshold;

    var pass = recognitionPass && contrastPass;

    byContrast.push({
      contrast: c,
      margin: rec.margin,
      probabilityTrue: rec.probabilityTrue,
      bestConfuser: rec.bestConfuser,
      bestConfuserProb: rec.bestConfuserProb,
      absoluteStrokeContrast: iq.absoluteStrokeContrast,
      contrastPass: contrastPass,
      recognitionPass: recognitionPass,
      outputContrastThreshold: outputContrastThreshold,
      pass: pass
    });
    if (pass) threshold = c;
  }

  // threshold = lowest contrast that still passed; if none passed, undefined.
  var logCS = (threshold && threshold > 0) ? Math.log10(1 / threshold) : NaN;
  return {
    thresholdContrast: threshold != null ? threshold : NaN,
    logCS: logCS,
    byContrast: byContrast,
    letter: letter1,
    marginThreshold: marginThreshold,
    probabilityThreshold: probabilityThreshold,
    useProbability: useProbability
  };
}

