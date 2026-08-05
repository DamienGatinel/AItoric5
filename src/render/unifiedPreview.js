// src/render/unifiedPreview.js
//
// Rendu de stimuli/optotypes — extrait de src/app-monolith.js sans modification.
// 2 fonctions (APP=0, DOM=0).

// ============================================================
//  UNIFIED OPTICAL PREVIEW — Letters + Night lights
// ============================================================
// Standardised stimulus factory: two clinically relevant stimuli on the
// same FFT convolution pipeline (renderOptotypeStrip / fftConvolveSame).
// Display scale is fixed per comparison pair, never per-image renorm.

/**
 * Night-light scene: dark field with 3–5 bright point sources at various
 * intensities. Ideal for visualising halos, straylight, and asymmetric
 * PSF spread (coma, trefoil) — very parlant for multifocal/EDOF and
 * nocturnal complaints.
 */
function renderNightPointScene(dxRetMm, fEyeMm) {
  // Scene dimensions in retinal pixels — wide format
  var w = 280, h = 100;
  var arr = new Float64Array(w * h);

  // Helper: Gaussian dot
  function putDot(cx, cy, sigPx, amp) {
    var r2 = 3 * sigPx;
    var y0 = Math.max(0, Math.floor(cy - r2));
    var y1 = Math.min(h - 1, Math.ceil(cy + r2));
    var x0 = Math.max(0, Math.floor(cx - r2));
    var x1 = Math.min(w - 1, Math.ceil(cx + r2));
    for (var y = y0; y <= y1; y++) {
      for (var x = x0; x <= x1; x++) {
        var d2 = (x - cx) * (x - cx) + (y - cy) * (y - cy);
        var v = amp * Math.exp(-d2 / (2 * sigPx * sigPx));
        arr[y * w + x] = Math.max(arr[y * w + x], v);
      }
    }
  }

  // Helper: short horizontal bar (simulates headlights / signage)
  function putBar(cx, cy, halfLen, thickness, amp) {
    var y0 = Math.max(0, Math.round(cy - thickness));
    var y1 = Math.min(h - 1, Math.round(cy + thickness));
    var x0 = Math.max(0, Math.round(cx - halfLen));
    var x1 = Math.min(w - 1, Math.round(cx + halfLen));
    for (var y = y0; y <= y1; y++)
      for (var x = x0; x <= x1; x++)
        arr[y * w + x] = Math.max(arr[y * w + x], amp);
  }

  // Point size: ~2 px Gaussian sigma = sub-arcmin source
  var sig = Math.max(1.2, 0.005 / dxRetMm);

  // Scene: scattered point lights at different intensities
  putDot(55,  50, sig, 1.0);   // bright central-left
  putDot(130, 35, sig, 0.9);   // upper centre
  putDot(200, 60, sig, 0.85);  // right
  putDot(240, 25, sig, 0.6);   // dim upper-right
  putDot(90,  75, sig, 0.5);   // dim lower-left

  // Short bar: simulates distant headlight pair
  putBar(170, 78, 8, 1, 0.7);

  return {
    data: arr,
    w: w,
    h: h,
    bg: 0,
    trueScene: 'nightPoint',
    dxRetMm: dxRetMm,
    fEyeMm: fEyeMm
  };
}

/**
 * Isolated-point metric scene — a SINGLE Gaussian source at the centre
 * of a large field (≈2.6° across).
 *
 * This is the scene to use when we want rigorous point-source optics
 * metrics (halo r80/r90, starburst CV, glare index). Unlike
 * renderNightPointScene() — which contains several points and a short
 * bar for illustration — here the field around the source is totally
 * empty, so that radial / angular analysis of the halo is not
 * contaminated by other sources or by the scene edges.
 */
function renderIsolatedNightPointMetricScene(dxRetMm, fEyeMm, opts) {
  opts = opts || {};

  var mmPerDeg = retinalMmPerDegree(fEyeMm);
  var pxPerDeg = mmPerDeg / dxRetMm;

  // Large enough for ±1° halo analysis without clipping.
  var size = Math.max(300, Math.min(640, Math.round(2.6 * pxPerDeg)));
  var w = size;
  var h = size;

  var arr = new Float64Array(w * h);

  var cx = Math.floor(w / 2);
  var cy = Math.floor(h / 2);

  // Sub-arcmin source (sigma ≈ 0.005 mm → ~arcmin at f=22.5 mm).
  var sig = Math.max(1.2, 0.005 / dxRetMm);
  var rad = Math.ceil(4 * sig);

  for (var y = cy - rad; y <= cy + rad; y++) {
    if (y < 0 || y >= h) continue;
    for (var x = cx - rad; x <= cx + rad; x++) {
      if (x < 0 || x >= w) continue;
      var dx = x - cx;
      var dy = y - cy;
      var v = Math.exp(-(dx * dx + dy * dy) / (2 * sig * sig));
      arr[y * w + x] = Math.max(arr[y * w + x], v);
    }
  }

  return {
    data: arr,
    w: w,
    h: h,
    bg: 0,
    trueScene: 'nightPointIsolated',
    dxRetMm: dxRetMm,
    fEyeMm: fEyeMm
  };
}

