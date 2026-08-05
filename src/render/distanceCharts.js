// src/render/distanceCharts.js
//
// Rendu de stimuli/optotypes — extrait de src/app-monolith.js sans modification.
// 4 fonctions (APP=0, DOM=4).

// ============================================================
//  DISTANCE-AWARE CHARTS — Near reading (30–50 cm) + Intermediate (60–80 cm)
// ------------------------------------------------------------
//  These two stimuli mimic a printed reading card (near) and a
//  computer-screen view (intermediate) rendered at a user-chosen
//  working distance. Distance drives:
//    1. the vergence at the spectacle plane (−100/cm, rounded to 0.25 D),
//       used upstream by Toric/HOA/through-focus computations to pick
//       the PSF at that object vergence, and
//    2. nothing in the pixel rendering itself — line heights are fixed
//       in arcmin of visual angle so the chart always spans the same
//       retinal field. Each line is calibrated to a Snellen-equivalent
//       VA line (20/40 → 20/20 from top to bottom).
// ============================================================

/** Vergence (D) at spectacle plane for an object at distanceCm, rounded to 0.25 D. */
function vergenceFromDistanceCm(distanceCm) {
  if (!Number.isFinite(distanceCm) || distanceCm <= 0) return NaN;
  var L = -100 / distanceCm;                 // diopters, negative = object in front
  return Math.round(L * 4) / 4;              // round to nearest 0.25
}

/** Retinal pixels subtended by `arcmin` of visual angle, clamped to a minimum. */
function _arcminToRetinalPx(arcmin, dxRetMm, fEyeMm) {
  var mm = fEyeMm * Math.tan(arcmin / 60 * Math.PI / 180);
  return Math.max(1, mm / dxRetMm);
}

/**
 * Near reading chart at a chosen working distance (30–50 cm).
 * Returns a canvas-rendered bitmap with decreasing-size lines, each
 * calibrated to a Snellen-equivalent VA line. The top line targets
 * 20/40 (10 arcmin), bottom line 20/20 (5 arcmin).
 *
 * @param {number} dxRetMm
 * @param {number} fEyeMm
 * @param {number} distanceCm   30..50, step 5 (free-form also accepted)
 */
function renderNearReadingChart(dxRetMm, fEyeMm, distanceCm, opts) {
  if (typeof document === 'undefined') return null;
  opts = opts || {};
  distanceCm = Number.isFinite(distanceCm) ? distanceCm : 40;

  // 4 VA lines, arcmin heights from top (coarser) to bottom (finer).
  var linesSpec = [
    { va: '20/40', arcmin: 10.0, text: 'QUICK BROWN FOX' },
    { va: '20/32', arcmin: 8.0,  text: 'SUNSET OVER RIVER' },
    { va: '20/25', arcmin: 6.25, text: 'flight boarding now' },
    { va: '20/20', arcmin: 5.0,  text: 'a small grey mouse' }
  ];

  // Compute line heights in retinal pixels + gaps.
  var heights = linesSpec.map(function(ls) {
    return Math.max(12, Math.round(_arcminToRetinalPx(ls.arcmin, dxRetMm, fEyeMm)));
  });
  var interLine = Math.max(6, Math.round(heights[heights.length - 1] * 1.2));
  var padding   = Math.max(14, Math.round(heights[0] * 0.8));

  // Canvas dimensions
  var totalH = padding * 2 + heights.reduce(function(s, v) { return s + v; }, 0) + interLine * (linesSpec.length - 1);
  // Width scaled on the longest line at its line height
  var maxLineLen = 0;
  var tmp = document.createElement('canvas');
  var tctx = tmp.getContext('2d');
  for (var i = 0; i < linesSpec.length; i++) {
    tctx.font = '600 ' + Math.round(heights[i] * 0.92) + 'px DejaVu Sans, Arial, sans-serif';
    maxLineLen = Math.max(maxLineLen, tctx.measureText(linesSpec[i].text).width);
  }
  var totalW = Math.max(320, Math.round(maxLineLen + padding * 2 + 120)); // + margin for VA label

  var cnv = document.createElement('canvas');
  cnv.width = totalW; cnv.height = totalH;
  var ctx = cnv.getContext('2d');

  // White paper + subtle border
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, totalW, totalH);
  ctx.strokeStyle = '#e5e7eb'; ctx.lineWidth = 2;
  ctx.strokeRect(3, 3, totalW - 6, totalH - 6);

  // Draw lines (dark ink)
  var y = padding;
  for (var i2 = 0; i2 < linesSpec.length; i2++) {
    var ls = linesSpec[i2];
    var hpx = heights[i2];
    ctx.fillStyle = '#000';
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.font = '600 ' + Math.round(hpx * 0.92) + 'px DejaVu Sans, Arial, sans-serif';
    ctx.fillText(ls.text, padding, y);
    // Tiny VA tag on the right
    ctx.font = '500 ' + Math.max(9, Math.round(hpx * 0.35)) + 'px DejaVu Sans, Arial, sans-serif';
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'right';
    ctx.fillText(ls.va, totalW - padding * 0.6, y + hpx * 0.35);
    y += hpx + interLine;
  }

  // Build linear stimulus array
  var imgData = ctx.getImageData(0, 0, totalW, totalH);
  var arr = new Float64Array(totalW * totalH);
  for (var p = 0; p < totalW * totalH; p++) arr[p] = imgData.data[p * 4] / 255.0;

  var verg = vergenceFromDistanceCm(distanceCm);
  return {
    data: arr, w: totalW, h: totalH,
    bg: 1.0,
    trueScene: 'nearReading',
    distanceCm: distanceCm,
    vergenceD: verg,
    lines: linesSpec.map(function(ls, i) { return { va: ls.va, arcmin: ls.arcmin, heightPx: heights[i] }; })
  };
}

/**
 * Intermediate-distance computer screen chart (60–80 cm).
 * Simulates a window-like frame with a title bar, three text lines at
 * varying VA, and a button-like rectangle — all at retinal-angular sizes
 * matching the chosen intermediate distance.
 */
function renderIntermediateScreen(dxRetMm, fEyeMm, distanceCm, opts) {
  if (typeof document === 'undefined') return null;
  opts = opts || {};
  distanceCm = Number.isFinite(distanceCm) ? distanceCm : 65;

  // Line VAs — 20/32 title, 20/25 body, 20/20 footer (a bit tighter since
  // intermediate use is usually well-lit and not the most demanding near).
  var linesSpec = [
    { va: '20/40', arcmin: 10.0, text: 'APPLICATION WINDOW' },
    { va: '20/32', arcmin: 8.0,  text: 'Reading mail at intermediate range' },
    { va: '20/25', arcmin: 6.25, text: 'Visual acuity and contrast test' }
  ];
  var heights = linesSpec.map(function(ls) {
    return Math.max(12, Math.round(_arcminToRetinalPx(ls.arcmin, dxRetMm, fEyeMm)));
  });
  var interLine = Math.max(8, Math.round(heights[heights.length - 1] * 1.4));
  var padding   = Math.max(16, Math.round(heights[0] * 0.9));
  var titleBar  = Math.max(18, Math.round(heights[0] * 1.3));

  var maxLineLen = 0;
  var tmp = document.createElement('canvas');
  var tctx = tmp.getContext('2d');
  for (var i = 0; i < linesSpec.length; i++) {
    tctx.font = '600 ' + Math.round(heights[i] * 0.92) + 'px DejaVu Sans, Arial, sans-serif';
    maxLineLen = Math.max(maxLineLen, tctx.measureText(linesSpec[i].text).width);
  }
  var contentH = heights.reduce(function(s, v) { return s + v; }, 0) + interLine * (linesSpec.length - 1);
  var totalW = Math.max(360, Math.round(maxLineLen + padding * 2 + 80));
  var totalH = padding + titleBar + padding + contentH + padding + Math.round(titleBar * 1.0);

  var cnv = document.createElement('canvas');
  cnv.width = totalW; cnv.height = totalH;
  var ctx = cnv.getContext('2d');

  // Desktop background (very light gray) + "window" frame
  ctx.fillStyle = '#f4f5f7'; ctx.fillRect(0, 0, totalW, totalH);
  var wx = 6, wy = 6, ww = totalW - 12, wh = totalH - 12;
  ctx.fillStyle = '#ffffff'; ctx.fillRect(wx, wy, ww, wh);
  ctx.strokeStyle = '#cbd5e1'; ctx.lineWidth = 2;
  ctx.strokeRect(wx, wy, ww, wh);

  // Title bar
  ctx.fillStyle = '#e2e8f0'; ctx.fillRect(wx, wy, ww, titleBar);
  // Window dots
  var dotR = Math.max(3, Math.round(titleBar * 0.25));
  for (var d = 0; d < 3; d++) {
    ctx.beginPath();
    ctx.arc(wx + padding * 0.5 + d * (dotR * 2.6), wy + titleBar / 2, dotR, 0, 2 * Math.PI);
    ctx.fillStyle = ['#ef4444', '#eab308', '#22c55e'][d];
    ctx.fill();
  }
  // Title text
  ctx.fillStyle = '#0f172a';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  var titleFontPx = Math.max(10, Math.round(titleBar * 0.62));
  ctx.font = '600 ' + titleFontPx + 'px DejaVu Sans, Arial, sans-serif';
  ctx.fillText(linesSpec[0].text, wx + ww / 2, wy + titleBar / 2 + 1);

  // Body lines
  var yBody = wy + titleBar + padding;
  ctx.textBaseline = 'top'; ctx.textAlign = 'left';
  for (var i3 = 1; i3 < linesSpec.length; i3++) {
    ctx.fillStyle = (i3 === 1) ? '#000' : '#1f2937';
    var hpx = heights[i3];
    ctx.font = '600 ' + Math.round(hpx * 0.92) + 'px DejaVu Sans, Arial, sans-serif';
    ctx.fillText(linesSpec[i3].text, wx + padding, yBody);
    // VA tag on the right
    ctx.font = '500 ' + Math.max(9, Math.round(hpx * 0.38)) + 'px DejaVu Sans, Arial, sans-serif';
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'right';
    ctx.fillText(linesSpec[i3].va, wx + ww - padding * 0.5, yBody + hpx * 0.35);
    ctx.textAlign = 'left';
    yBody += hpx + interLine;
  }

  // Button-like rectangle near the bottom
  var btnH = Math.max(16, Math.round(titleBar * 0.9));
  var btnW = Math.max(80, Math.round(heights[heights.length - 1] * 5));
  var btnX = wx + ww - padding - btnW;
  var btnY = wy + wh - padding - btnH;
  ctx.fillStyle = '#1d4ed8';
  ctx.fillRect(btnX, btnY, btnW, btnH);
  ctx.fillStyle = '#fff';
  ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
  ctx.font = '600 ' + Math.max(10, Math.round(btnH * 0.56)) + 'px DejaVu Sans, Arial, sans-serif';
  ctx.fillText('OK', btnX + btnW / 2, btnY + btnH / 2 + 1);

  var imgData = ctx.getImageData(0, 0, totalW, totalH);
  var arr = new Float64Array(totalW * totalH);
  for (var p = 0; p < totalW * totalH; p++) arr[p] = imgData.data[p * 4] / 255.0;

  var verg = vergenceFromDistanceCm(distanceCm);
  return {
    data: arr, w: totalW, h: totalH,
    bg: 1.0,
    trueScene: 'intermediateScreen',
    distanceCm: distanceCm,
    vergenceD: verg,
    lines: linesSpec.map(function(ls, i) { return { va: ls.va, arcmin: ls.arcmin, heightPx: heights[i] }; })
  };
}

