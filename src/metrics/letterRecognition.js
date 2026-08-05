// src/metrics/letterRecognition.js
//
// Extrait de src/app-monolith.js sans modification de code.
// 4 fonctions, refs APP=0, DOM=1.
//
// Liste : _renderSloanTemplate, _imageCorrelation, _softmaxFromCorrelationScores, computeRecognitionMargin

// ============================================================
//  LETTER RECOGNITION MARGIN (Sloan template matching)
// ------------------------------------------------------------
//  For a given convolved image of a *single* reference letter,
//  score the correlation with each Sloan candidate and return
//  the margin recognition = corr(true) - max corr(others).
//  Templates are rebuilt at the current display resolution so
//  shape matching is scale-consistent.
// ============================================================

var SLOAN_LETTERS = ['C','D','H','K','N','O','R','S','V','Z'];

/**
 * Render a Sloan template letter on the SAME pixel grid as renderSingleLetter()
 * produces. Both functions must share font, size, baseline, alignment and
 * position — otherwise the template-matching margin penalises geometric
 * differences that do not belong to the optical system.
 *
 * renderSingleLetter uses:
 *   - padding = 24
 *   - fontSize = max(12, round(letterHpx * 0.9))
 *   - h = letterHpx + 2*padding
 *   - w = max(letterHpx + 2*padding, ceil(textWidth) + 2*padding)
 *   - textBaseline = 'top', textAlign = 'left'
 *   - draw position: x = round((w − textWidth) / 2), y = padding
 *
 * Correction F: reconstruct the same geometry here so the template and the
 * convolved source coincide pixel-for-pixel in the absence of blur.
 */
function _renderSloanTemplate(letter, w, h) {
  if (typeof document === 'undefined') return null;

  var letter1 = (letter || 'E').toUpperCase().charAt(0);
  var cnv = document.createElement('canvas');
  cnv.width = w;
  cnv.height = h;

  var ctx = cnv.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);

  // Match renderSingleLetter() geometry as closely as possible.
  var padding = 24;
  var letterHpx = Math.max(20, h - 2 * padding);
  var fontSize = Math.max(12, Math.round(letterHpx * 0.9));

  ctx.fillStyle = '#000';
  ctx.font = 'bold ' + fontSize + 'px DejaVu Sans, Arial, sans-serif';
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';

  var metrics = ctx.measureText(letter1);
  var x = Math.round((w - metrics.width) / 2);
  var y = padding;

  ctx.fillText(letter1, x, y);

  var imgData = ctx.getImageData(0, 0, w, h);
  var arr = new Float64Array(w * h);
  for (var i = 0; i < w * h; i++) arr[i] = imgData.data[i * 4] / 255.0;

  return { data: arr, w: w, h: h };
}

function _imageCorrelation(a, b, invert) {
  var ma = maskedMean(a, null, invert);
  var mb = maskedMean(b, null, invert);
  var sum = 0, sa = 0, sb = 0, n = 0;
  for (var i = 0; i < a.length; i++) {
    var va = pixelValueForMetric(a, i, invert);
    var vb = pixelValueForMetric(b, i, invert);
    if (!Number.isFinite(va) || !Number.isFinite(vb)) continue;
    var da = va - ma, db = vb - mb;
    sum += da * db;
    sa  += da * da;
    sb  += db * db;
    n++;
  }
  if (!n || sa <= 1e-12 || sb <= 1e-12) return NaN;
  return sum / Math.sqrt(sa * sb);
}

/**
 * Turn raw correlation scores {letter → corr} into a softmax probability
 * distribution. `sigma` is a perceptual noise scale — smaller sigma means
 * harsher separation (a 2-point lead already implies near-certain ID).
 *
 * We subtract the maximum score before exp() for numerical stability.
 */
function _softmaxFromCorrelationScores(scores, sigma) {
  sigma = (Number.isFinite(sigma) && sigma > 0) ? sigma : 0.08;
  var keys = Object.keys(scores);
  var vals = [];
  var maxVal = -Infinity;
  for (var i = 0; i < keys.length; i++) {
    var v = scores[keys[i]];
    if (Number.isFinite(v)) {
      vals.push({ k: keys[i], v: v });
      if (v > maxVal) maxVal = v;
    }
  }
  if (!vals.length) return {};
  var expSum = 0;
  var expVals = new Array(vals.length);
  for (var j = 0; j < vals.length; j++) {
    var e = Math.exp((vals[j].v - maxVal) / sigma);
    expVals[j] = e;
    expSum += e;
  }
  var probs = {};
  if (!(expSum > 0)) return probs;
  for (var k = 0; k < vals.length; k++) {
    probs[vals[k].k] = expVals[k] / expSum;
  }
  return probs;
}

/**
 * Given a single-letter convolved image, compute the Sloan-template
 * recognition margin AND the softmax recognition probability.
 *
 * @param {string} trueLetter - the reference letter that was blurred
 * @param {{data:Float64Array,w:number,h:number}} convolved
 * @param {{sigma?:number}} [opts] - softmax noise scale (default 0.08)
 * @returns {{
 *   margin:number, bestLetter:string, trueCorr:number, bestOtherCorr:number,
 *   scores:object, probabilities:object,
 *   probabilityTrue:number, bestConfuser:string, bestConfuserProb:number
 * }|null}
 */
function computeRecognitionMargin(trueLetter, convolved, opts) {
  if (!convolved || !convolved.data) return null;
  trueLetter = (trueLetter || '').toUpperCase();
  if (SLOAN_LETTERS.indexOf(trueLetter) < 0) return null;
  opts = opts || {};
  var scores = {};
  var bestOther = -Infinity;
  var bestOtherLetter = null;
  var trueCorr = NaN;
  for (var i = 0; i < SLOAN_LETTERS.length; i++) {
    var L = SLOAN_LETTERS[i];
    var tpl = _renderSloanTemplate(L, convolved.w, convolved.h);
    if (!tpl) continue;
    var c = _imageCorrelation(convolved.data, tpl.data, true); // dark-on-light inversion
    scores[L] = c;
    if (L === trueLetter) trueCorr = c;
    else if (Number.isFinite(c) && c > bestOther) {
      bestOther = c; bestOtherLetter = L;
    }
  }
  if (!Number.isFinite(trueCorr)) return null;

  // 6B — Softmax recognition probability.
  var probs = _softmaxFromCorrelationScores(scores, opts.sigma);
  var pTrue = Number.isFinite(probs[trueLetter]) ? probs[trueLetter] : NaN;
  // Best confuser = highest-prob letter other than the true one.
  var bestConfuser = null, bestConfuserProb = -Infinity;
  var pk = Object.keys(probs);
  for (var kk = 0; kk < pk.length; kk++) {
    if (pk[kk] === trueLetter) continue;
    if (probs[pk[kk]] > bestConfuserProb) {
      bestConfuserProb = probs[pk[kk]];
      bestConfuser = pk[kk];
    }
  }

  return {
    margin: Number.isFinite(bestOther) ? (trueCorr - bestOther) : trueCorr,
    bestLetter: (Number.isFinite(bestOther) && bestOther > trueCorr) ? bestOtherLetter : trueLetter,
    trueCorr: trueCorr,
    bestOtherCorr: Number.isFinite(bestOther) ? bestOther : NaN,
    scores: scores,
    // --- 6B additions ---
    probabilities: probs,
    probabilityTrue: pTrue,
    bestConfuser: bestConfuser,
    bestConfuserProb: Number.isFinite(bestConfuserProb) ? bestConfuserProb : NaN,
    _sigma: (Number.isFinite(opts.sigma) && opts.sigma > 0) ? opts.sigma : 0.08
  };
}

