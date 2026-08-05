// src/render/clinicalStimuli.js
//
// Rendu de stimuli/optotypes — extrait de src/app-monolith.js sans modification.
// 8 fonctions (APP=0, DOM=2).

// ============================================================
//  CLINICAL PREVIEW STIMULI — NIGHT DRIVING + READING PANEL
// ============================================================

function _newStimulusArray(w, h, bg) {
  var arr = new Float64Array(w * h);
  bg = Number.isFinite(bg) ? bg : 0;
  if (bg !== 0) {
    for (var i = 0; i < arr.length; i++) arr[i] = bg;
  }
  return arr;
}

function _putGaussianSpot(arr, w, h, cx, cy, sigmaPx, amp) {
  sigmaPx = Math.max(0.5, sigmaPx || 1.0);
  amp = Number.isFinite(amp) ? amp : 1.0;

  var rad = Math.ceil(4 * sigmaPx);
  var x0 = Math.max(0, Math.floor(cx - rad));
  var x1 = Math.min(w - 1, Math.ceil(cx + rad));
  var y0 = Math.max(0, Math.floor(cy - rad));
  var y1 = Math.min(h - 1, Math.ceil(cy + rad));
  var denom = 2 * sigmaPx * sigmaPx;

  for (var y = y0; y <= y1; y++) {
    for (var x = x0; x <= x1; x++) {
      var dx = x - cx;
      var dy = y - cy;
      var v = amp * Math.exp(-(dx * dx + dy * dy) / denom);
      var idx = y * w + x;
      if (v > arr[idx]) arr[idx] = v;
    }
  }
}

function _putRectStim(arr, w, h, x0, y0, ww, hh, val) {
  var x1 = Math.min(w, Math.round(x0 + ww));
  var y1 = Math.min(h, Math.round(y0 + hh));
  x0 = Math.max(0, Math.round(x0));
  y0 = Math.max(0, Math.round(y0));
  val = Number.isFinite(val) ? val : 1.0;

  for (var y = y0; y < y1; y++) {
    var off = y * w;
    for (var x = x0; x < x1; x++) {
      var idx = off + x;
      if (val > arr[idx]) arr[idx] = val;
    }
  }
}

function _putLineStim(arr, w, h, x0, y0, x1, y1, thicknessPx, val) {
  thicknessPx = Math.max(1, Math.round(thicknessPx || 1));
  var minX = Math.max(0, Math.floor(Math.min(x0, x1) - thicknessPx));
  var maxX = Math.min(w - 1, Math.ceil(Math.max(x0, x1) + thicknessPx));
  var minY = Math.max(0, Math.floor(Math.min(y0, y1) - thicknessPx));
  var maxY = Math.min(h - 1, Math.ceil(Math.max(y0, y1) + thicknessPx));
  var dx = x1 - x0, dy = y1 - y0;
  var len2 = dx * dx + dy * dy;
  val = Number.isFinite(val) ? val : 1.0;

  if (len2 <= 1e-12) {
    _putRectStim(arr, w, h, x0 - thicknessPx, y0 - thicknessPx, 2 * thicknessPx + 1, 2 * thicknessPx + 1, val);
    return;
  }

  for (var y = minY; y <= maxY; y++) {
    for (var x = minX; x <= maxX; x++) {
      var t = ((x - x0) * dx + (y - y0) * dy) / len2;
      if (t < 0) t = 0;
      if (t > 1) t = 1;
      var px = x0 + t * dx;
      var py = y0 + t * dy;
      var ddx = x - px;
      var ddy = y - py;
      if (ddx * ddx + ddy * ddy <= thicknessPx * thicknessPx) {
        var idx = y * w + x;
        if (val > arr[idx]) arr[idx] = val;
      }
    }
  }
}

function _burnCanvasTextIntoStimulus(arr, w, h, text, x, y, fontPx, amp, align) {
  if (typeof document === 'undefined') return;

  var cnv = document.createElement('canvas');
  cnv.width = w;
  cnv.height = h;

  var ctx = cnv.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#fff';
  ctx.textAlign = align || 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'bold ' + Math.round(fontPx) + 'px DejaVu Sans, Arial, sans-serif';
  ctx.fillText(text, x, y);

  var img = ctx.getImageData(0, 0, w, h).data;
  amp = Number.isFinite(amp) ? amp : 1.0;

  for (var i = 0; i < w * h; i++) {
    var a = img[i * 4 + 3] / 255.0;
    if (a <= 0) continue;
    var v = amp * a;
    if (v > arr[i]) arr[i] = v;
  }
}

function _canvasToStimulusArray(cnv) {
  var ctx = cnv.getContext('2d');
  var w = cnv.width;
  var h = cnv.height;
  var img = ctx.getImageData(0, 0, w, h).data;
  var arr = new Float64Array(w * h);

  for (var i = 0; i < w * h; i++) {
    // canvas is grayscale by construction
    arr[i] = img[i * 4] / 255.0;
  }

  return { data: arr, w: w, h: h };
}

/**
 * More communicative nocturnal scene:
 * - headlight pairs,
 * - reflective lane markings,
 * - small sign,
 * - low-contrast pedestrian silhouette.
 *
 * Use this for qualitative clinical communication.
 * Keep renderNightPointScene() for clean quantitative halo metrics.
 */
function renderNightDrivingScene(dxRetMm, fEyeMm, opts) {
  opts = opts || {};

  var mmPerDeg = retinalMmPerDegree(fEyeMm);
  var pxPerDeg = mmPerDeg / dxRetMm;

  // Cropped layout (v7.1): the left/right margins of the previous 4°-wide
  // scene were almost empty and wasted FFT/ display area. We now crop to
  // ~3° horizontally and shift the content outward so every feature
  // (sign, pedestrian, headlights, distant lights) is clearly visible
  // without wasted background.
  var w = Math.max(260, Math.min(440, Math.round(3.0 * pxPerDeg)));
  var h = Math.max(150, Math.min(260, Math.round(1.55 * pxPerDeg)));

  var arr = _newStimulusArray(w, h, 0.0);

  // Very low luminance road background / horizon
  _putRectStim(arr, w, h, 0, Math.round(0.58 * h), w, Math.round(0.42 * h), 0.012);

  // Lane markings / road edges — expanded outward toward the new frame
  _putLineStim(arr, w, h, 0.34 * w, 0.98 * h, 0.46 * w, 0.58 * h, 1, 0.08);
  _putLineStim(arr, w, h, 0.66 * w, 0.98 * h, 0.54 * w, 0.58 * h, 1, 0.08);

  for (var k = 0; k < 4; k++) {
    var yy = 0.68 * h + k * 0.075 * h;
    var len = 0.034 * w + k * 0.020 * w;
    _putRectStim(arr, w, h, 0.50 * w - len / 2, yy, len, Math.max(1, h * 0.008), 0.11);
  }

  // Headlight pairs — the main halo/starburst challenge
  var sig = Math.max(1.2, 0.006 / dxRetMm);

  // Central oncoming car (kept centred)
  _putGaussianSpot(arr, w, h, 0.450 * w, 0.62 * h, sig, 1.00);
  _putGaussianSpot(arr, w, h, 0.520 * w, 0.62 * h, sig, 0.95);

  // Car to the right — moved slightly further toward the new right edge
  _putGaussianSpot(arr, w, h, 0.785 * w, 0.54 * h, sig * 0.9, 0.65);
  _putGaussianSpot(arr, w, h, 0.830 * w, 0.54 * h, sig * 0.9, 0.60);

  // Distant small lights — placed close to the new crop boundaries
  _putGaussianSpot(arr, w, h, 0.12 * w, 0.45 * h, sig * 0.8, 0.35);
  _putGaussianSpot(arr, w, h, 0.92 * w, 0.34 * h, sig * 0.7, 0.28);

  // Road sign: moderate luminance so it can be veiled by glare.
  // Shifted left so it sits comfortably against the new cropped edge.
  var sx = Math.round(0.05 * w), sy = Math.round(0.18 * h);
  var sw = Math.round(0.20 * w), sh = Math.round(0.20 * h);
  // Reflective / moderately illuminated road sign.
  // Keep it well below the true-headlight threshold and avoid making it
  // behave like a second bright extended source — otherwise the PSF will
  // convolve it into obvious ghost-sign replicas that are NOT what the
  // patient sees in reality. Metric contamination is also reduced this
  // way (point-source halo metrics use a dedicated scene anyway).
  _putRectStim(arr, w, h, sx, sy, sw, sh, 0.035);
  _putRectStim(arr, w, h, sx + 2, sy + 2, sw - 4, 2, 0.12);
  _putRectStim(arr, w, h, sx + 2, sy + sh - 4, sw - 4, 2, 0.12);
  _putRectStim(arr, w, h, sx + 2, sy + 2, 2, sh - 4, 0.12);
  _putRectStim(arr, w, h, sx + sw - 4, sy + 2, 2, sh - 4, 0.12);
  _burnCanvasTextIntoStimulus(arr, w, h, 'EXIT', sx + sw / 2, sy + sh / 2, Math.max(10, sh * 0.42), 0.20, 'center');

  // Low-contrast pedestrian silhouette near headlights
  var px = 0.62 * w, py = 0.63 * h;
  _putGaussianSpot(arr, w, h, px, py - 0.045 * h, Math.max(1.2, 0.012 * h), 0.10); // head
  _putRectStim(arr, w, h, px - 0.010 * w, py - 0.030 * h, 0.020 * w, 0.095 * h, 0.08);
  _putLineStim(arr, w, h, px, py + 0.060 * h, px - 0.030 * w, py + 0.130 * h, 1, 0.08);
  _putLineStim(arr, w, h, px, py + 0.060 * h, px + 0.030 * w, py + 0.130 * h, 1, 0.08);

  // Task ROIs — bounding boxes of the three clinically meaningful targets.
  // Used by computeConvolvedImageQuality to produce per-task visibility
  // retention (sign vs. pedestrian) and to locate the central glare source.
  var rois = {
    sign: {
      x0: sx,
      y0: sy,
      x1: sx + sw,
      y1: sy + sh,
      label: 'Road sign'
    },
    pedestrian: {
      x0: Math.round(px - 0.055 * w),
      y0: Math.round(py - 0.080 * h),
      x1: Math.round(px + 0.055 * w),
      y1: Math.round(py + 0.160 * h),
      label: 'Pedestrian'
    },
    centralHeadlights: {
      x0: Math.round(0.40 * w),
      y0: Math.round(0.55 * h),
      x1: Math.round(0.57 * w),
      y1: Math.round(0.69 * h),
      label: 'Central headlights'
    }
  };

  return {
    data: arr,
    w: w,
    h: h,
    bg: 0,
    trueScene: 'nightDriving',
    dxRetMm: dxRetMm,
    fEyeMm: fEyeMm,
    rois: rois
  };
}

/**
 * Reading panel on white background.
 *
 * Intended for simulated reading / functional contrast comparison.
 * It deliberately contains:
 * - high contrast text,
 * - medium contrast text,
 * - smaller low-contrast line.
 */
function renderReadingPanel(dxRetMm, fEyeMm, logmar, opts) {
  if (typeof document === 'undefined') return null;

  opts = opts || {};

  var basePx = _letterPxSize(dxRetMm, fEyeMm, Number.isFinite(logmar) ? logmar : 0.1);
  basePx = Math.max(22, Math.min(64, basePx));

  var w = Math.max(520, Math.round(basePx * 13.0));
  var h = Math.max(220, Math.round(basePx * 5.2));

  var cnv = document.createElement('canvas');
  cnv.width = w;
  cnv.height = h;

  var ctx = cnv.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);

  // Light grey paper border
  ctx.strokeStyle = '#e5e7eb';
  ctx.lineWidth = 2;
  ctx.strokeRect(4, 4, w - 8, h - 8);

  function drawLine(txt, y, fontPx, gray, weight) {
    ctx.fillStyle = 'rgb(' + gray + ',' + gray + ',' + gray + ')';
    ctx.font = (weight || '600') + ' ' + Math.round(fontPx) + 'px DejaVu Sans, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(txt, w / 2, y);
  }

  drawLine('LECTURE DE PRES',                 0.17 * h, basePx * 0.92, 0,   '700');
  drawLine('LE CHAT NOIR PASSE PRES DU MUR',  0.38 * h, basePx * 0.58, 20,  '600');
  drawLine('VISION FONCTIONNELLE ET CONTRASTE', 0.56 * h, basePx * 0.48, 55, '600');
  drawLine('ligne plus petite a contraste reduit', 0.72 * h, basePx * 0.36, 95, '500');

  // Tiny calibration marks / separators
  ctx.strokeStyle = '#d1d5db';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0.10 * w, 0.84 * h);
  ctx.lineTo(0.90 * w, 0.84 * h);
  ctx.stroke();

  drawLine('simulation optique — panneau standardise', 0.91 * h, basePx * 0.24, 125, '500');

  var stim = _canvasToStimulusArray(cnv);
  stim.bg = 1.0;
  stim.trueScene = 'readingPanel';
  return stim;
}

