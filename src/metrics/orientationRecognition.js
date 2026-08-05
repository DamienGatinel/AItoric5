// src/metrics/orientationRecognition.js
//
// Extrait de src/app-monolith.js sans modification de code.
// 2 fonctions, refs APP=0, DOM=0.
//
// Liste : _centerPadTo, computeOrientationMargin

// ============================================================
//  6D — ORIENTATION RECOGNITION MARGIN (Landolt C, Tumbling E)
// ------------------------------------------------------------
//  Given a convolved image of a known-orientation stimulus, this
//  measures whether the orientation is still decodable — i.e. is
//  the correlation with the true-orientation template higher than
//  with up/down/left templates? Useful for irregular corneas where
//  coma/astigmatism/trefoil preserve some orientations and degrade
//  others. Returns both a raw margin and a softmax probability.
// ============================================================

var ORIENTATION_LIST = ['right', 'up', 'left', 'down'];

/** Pad/crop a rendered template to exactly (targetW, targetH). */
function _centerPadTo(data, w, h, targetW, targetH, bgValue) {
  if (w === targetW && h === targetH) return data;
  var bg = Number.isFinite(bgValue) ? bgValue : 1.0;
  var out = new Float64Array(targetW * targetH);
  for (var i = 0; i < out.length; i++) out[i] = bg;
  var dx = Math.round((targetW - w) / 2);
  var dy = Math.round((targetH - h) / 2);
  for (var y = 0; y < h; y++) {
    var ty = y + dy; if (ty < 0 || ty >= targetH) continue;
    for (var x = 0; x < w; x++) {
      var tx = x + dx; if (tx < 0 || tx >= targetW) continue;
      out[ty * targetW + tx] = data[y * w + x];
    }
  }
  return out;
}

/**
 * Compute orientation-recognition margin for a Landolt C or Tumbling E.
 *
 * @param {'landoltC'|'tumblingE'} kind
 * @param {'right'|'up'|'left'|'down'} trueOrientation
 * @param {{data:Float64Array,w:number,h:number}} convolved
 * @param {number} dxRetMm
 * @param {number} fEyeMm
 * @param {number} logmar
 * @param {{sigma?:number}} [opts]
 * @returns {{margin:number,bestOrientation:string,trueCorr:number,bestOtherCorr:number,
 *           scores:object,probabilities:object,probabilityTrue:number,
 *           bestConfuser:string,bestConfuserProb:number}|null}
 */
function computeOrientationMargin(kind, trueOrientation, convolved, dxRetMm, fEyeMm, logmar, opts) {
  if (!convolved || !convolved.data) return null;
  if (kind !== 'landoltC' && kind !== 'tumblingE') return null;
  trueOrientation = (trueOrientation || 'right').toLowerCase();
  if (ORIENTATION_LIST.indexOf(trueOrientation) < 0) return null;
  opts = opts || {};
  var render = (kind === 'landoltC') ? renderLandoltC : renderTumblingE;

  var scores = {};
  var trueCorr = NaN;
  var bestOther = -Infinity;
  var bestOtherOri = null;

  for (var i = 0; i < ORIENTATION_LIST.length; i++) {
    var ori = ORIENTATION_LIST[i];
    var tpl = render(ori, dxRetMm, fEyeMm, logmar);
    if (!tpl || !tpl.data) continue;
    // Rendered templates can differ in w/h after rotation (90/270°).
    // Pad/crop to the convolved image grid, using white bg (same as stimulus).
    var tplData = _centerPadTo(tpl.data, tpl.w, tpl.h, convolved.w, convolved.h, 1.0);
    var c = _imageCorrelation(convolved.data, tplData, true); // dark strokes on light
    scores[ori] = c;
    if (ori === trueOrientation) trueCorr = c;
    else if (Number.isFinite(c) && c > bestOther) {
      bestOther = c; bestOtherOri = ori;
    }
  }
  if (!Number.isFinite(trueCorr)) return null;

  var probs = _softmaxFromCorrelationScores(scores, opts.sigma);
  var pTrue = Number.isFinite(probs[trueOrientation]) ? probs[trueOrientation] : NaN;
  var bestConfuser = null, bestConfuserProb = -Infinity;
  var pk = Object.keys(probs);
  for (var k = 0; k < pk.length; k++) {
    if (pk[k] === trueOrientation) continue;
    if (probs[pk[k]] > bestConfuserProb) {
      bestConfuserProb = probs[pk[k]];
      bestConfuser = pk[k];
    }
  }

  return {
    margin: Number.isFinite(bestOther) ? (trueCorr - bestOther) : trueCorr,
    bestOrientation: (Number.isFinite(bestOther) && bestOther > trueCorr) ? bestOtherOri : trueOrientation,
    trueCorr: trueCorr,
    bestOtherCorr: Number.isFinite(bestOther) ? bestOther : NaN,
    scores: scores,
    probabilities: probs,
    probabilityTrue: pTrue,
    bestConfuser: bestConfuser,
    bestConfuserProb: Number.isFinite(bestConfuserProb) ? bestConfuserProb : NaN,
    _sigma: (Number.isFinite(opts.sigma) && opts.sigma > 0) ? opts.sigma : 0.08,
    _kind: kind
  };
}

