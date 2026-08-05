// src/metrics/nightScene.js
//
// Extrait de src/app-monolith.js sans modification de code.
// 4 fonctions, refs APP=0, DOM=0.
//
// Liste : findBrightSources, computeHaloRadii, computeStarburstAnisotropy, computeGlareDisability

// ============================================================
//  6F — NIGHT-SCENE QUANTITATIVE METRICS
// ------------------------------------------------------------
//   findBrightSources      — connected-components centroids of bright sources
//   computeHaloRadii       — r80/r90 (radius containing 80%/90% of energy)
//   computeStarburstAnisotropy — directional variance of the halo profile
//   computeGlareDisability — pedestal intensity at a fixed clinical distance
//
// These complement the existing peakRetention / haloPenalty and are
// particularly relevant for EDOF / multifocal IOLs where halo size and
// anisotropy drive patient-reported dysphotopsia.
// ============================================================

/**
 * Locate connected bright-source components in a binary mask.
 * @returns {Array<{cx:number,cy:number,mass:number,bbox:{x0:number,y0:number,x1:number,y1:number}}>}
 */
function findBrightSources(mask, w, h) {
  var visited = new Uint8Array(mask.length);
  var sources = [];
  var queueX = new Int32Array(mask.length);
  var queueY = new Int32Array(mask.length);
  for (var y = 0; y < h; y++) {
    for (var x = 0; x < w; x++) {
      var idx = y * w + x;
      if (!mask[idx] || visited[idx]) continue;
      // BFS flood fill (4-connected)
      var qHead = 0, qTail = 0;
      queueX[qTail] = x; queueY[qTail] = y; qTail++;
      visited[idx] = 1;
      var sumX = 0, sumY = 0, mass = 0;
      var x0c = x, y0c = y, x1c = x, y1c = y;
      while (qHead < qTail) {
        var cx = queueX[qHead], cy = queueY[qHead]; qHead++;
        sumX += cx; sumY += cy; mass++;
        if (cx < x0c) x0c = cx; if (cx > x1c) x1c = cx;
        if (cy < y0c) y0c = cy; if (cy > y1c) y1c = cy;
        var ns = [[cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]];
        for (var k = 0; k < 4; k++) {
          var nx = ns[k][0], ny = ns[k][1];
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          var nIdx = ny * w + nx;
          if (visited[nIdx] || !mask[nIdx]) continue;
          visited[nIdx] = 1;
          queueX[qTail] = nx; queueY[qTail] = ny; qTail++;
        }
      }
      if (mass >= 2) {
        sources.push({
          cx: sumX / mass, cy: sumY / mass, mass: mass,
          bbox: { x0: x0c, y0: y0c, x1: x1c, y1: y1c }
        });
      }
    }
  }
  return sources;
}

/**
 * Radial cumulative-energy radii (in pixels) per source.
 * For each source centroid, sum intensity over concentric disks and
 * find the smallest radius that captures 80% (r80) and 90% (r90) of
 * the total energy within `rMaxPx`.
 *
 * @param {Float64Array} img   source (pre-tone-map) image
 * @param {number} w,h         image dimensions
 * @param {Array} sources      output of findBrightSources
 * @param {number} [rMaxPx=32] outer analysis radius
 * @param {number} [dxRetMm]   retinal pixel pitch (mm) — if provided, r80/r90 also
 *                             reported in arcmin
 * @param {number} [fEyeMm]    posterior nodal distance (mm)
 */
function computeHaloRadii(img, w, h, sources, rMaxPx, dxRetMm, fEyeMm) {
  rMaxPx = Math.max(4, Math.round(rMaxPx || 32));
  if (!sources || !sources.length) return null;
  var r80s = [], r90s = [];
  var nBins = rMaxPx + 1;
  for (var s = 0; s < sources.length; s++) {
    var cx = sources[s].cx, cy = sources[s].cy;
    var hist = new Float64Array(nBins);
    var total = 0;
    var y0 = Math.max(0, Math.floor(cy - rMaxPx));
    var y1 = Math.min(h - 1, Math.ceil(cy + rMaxPx));
    var x0 = Math.max(0, Math.floor(cx - rMaxPx));
    var x1 = Math.min(w - 1, Math.ceil(cx + rMaxPx));
    for (var y = y0; y <= y1; y++) {
      for (var x = x0; x <= x1; x++) {
        var dx = x - cx, dy = y - cy;
        var r = Math.sqrt(dx * dx + dy * dy);
        if (r > rMaxPx) continue;
        var v = img[y * w + x];
        if (!Number.isFinite(v) || v <= 0) continue;
        var b = Math.min(nBins - 1, Math.round(r));
        hist[b] += v;
        total += v;
      }
    }
    if (!(total > 0)) continue;
    var cum = 0, r80 = NaN, r90 = NaN;
    for (var bi = 0; bi < nBins; bi++) {
      cum += hist[bi];
      var frac = cum / total;
      if (!Number.isFinite(r80) && frac >= 0.80) r80 = bi;
      if (!Number.isFinite(r90) && frac >= 0.90) { r90 = bi; break; }
    }
    if (Number.isFinite(r80)) r80s.push(r80);
    if (Number.isFinite(r90)) r90s.push(r90);
  }

  function mean(a) { if (!a.length) return NaN; var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return s / a.length; }
  var r80Px = mean(r80s), r90Px = mean(r90s);
  var result = { r80Px: r80Px, r90Px: r90Px, nSources: sources.length };
  // Arcmin conversion if imaging geometry is available.
  if (Number.isFinite(dxRetMm) && Number.isFinite(fEyeMm) && fEyeMm > 0) {
    var pxToArcmin = function(px) {
      if (!Number.isFinite(px)) return NaN;
      return Math.atan2(px * dxRetMm, fEyeMm) * 180 / Math.PI * 60;
    };
    result.r80Arcmin = pxToArcmin(r80Px);
    result.r90Arcmin = pxToArcmin(r90Px);
  }
  return result;
}

/**
 * Starburst anisotropy: how directional is the halo around each source?
 * Computes the standard deviation / mean of intensity sampled in N angular
 * sectors across an annulus (rIn → rOut) around each source.  A perfectly
 * rotationally symmetric halo → ~0, strong starburst / flare → > 0.5.
 *
 * @param {Float64Array} img
 * @param {number} w,h
 * @param {Array} sources
 * @param {{rInPx?:number, rOutPx?:number, sectors?:number}} [opts]
 * @returns {{anisotropy:number, perSource:Array<number>, sectors:number}}
 */
function computeStarburstAnisotropy(img, w, h, sources, opts) {
  opts = opts || {};
  var rIn = Math.max(1, opts.rInPx || 3);
  var rOut = Math.max(rIn + 2, opts.rOutPx || 18);
  var nSec = Math.max(4, opts.sectors || 16);
  if (!sources || !sources.length) return { anisotropy: NaN, perSource: [], sectors: nSec };

  var perSource = [];
  for (var s = 0; s < sources.length; s++) {
    var cx = sources[s].cx, cy = sources[s].cy;
    var secSum = new Float64Array(nSec);
    var secCnt = new Int32Array(nSec);
    var y0 = Math.max(0, Math.floor(cy - rOut));
    var y1 = Math.min(h - 1, Math.ceil(cy + rOut));
    var x0 = Math.max(0, Math.floor(cx - rOut));
    var x1 = Math.min(w - 1, Math.ceil(cx + rOut));
    for (var y = y0; y <= y1; y++) {
      for (var x = x0; x <= x1; x++) {
        var dx = x - cx, dy = y - cy;
        var r = Math.sqrt(dx * dx + dy * dy);
        if (r < rIn || r > rOut) continue;
        var ang = Math.atan2(dy, dx); // [-π, π]
        if (ang < 0) ang += 2 * Math.PI;
        var b = Math.min(nSec - 1, Math.floor(ang / (2 * Math.PI) * nSec));
        var v = img[y * w + x];
        if (!Number.isFinite(v)) continue;
        secSum[b] += v;
        secCnt[b] += 1;
      }
    }
    // Guard against a near-empty annulus: if the total sampled intensity
    // around this source is essentially zero, the coefficient of variation
    // becomes numerically unstable (we'd divide by ~0 below). Better to
    // skip this source than report an arbitrarily large "starburst CV".
    var totalAnnulus = 0;
    for (var kk = 0; kk < nSec; kk++) totalAnnulus += secSum[kk];
    if (!(totalAnnulus > 1e-10)) continue;

    var means = [];
    for (var k = 0; k < nSec; k++) {
      if (secCnt[k] > 0) means.push(secSum[k] / secCnt[k]);
    }
    if (means.length < 4) continue;
    var m0 = 0; for (var i = 0; i < means.length; i++) m0 += means[i]; m0 /= means.length;
    // Stricter threshold than the previous 1e-9: at very low annulus
    // signal the CV amplifies quantisation noise into apparent starbursts.
    if (!(m0 > 1e-8)) continue;
    var v0 = 0; for (var j = 0; j < means.length; j++) v0 += (means[j] - m0) * (means[j] - m0);
    v0 /= means.length;
    var aniso = Math.sqrt(v0) / m0; // coefficient of variation across sectors
    perSource.push(aniso);
  }
  var meanAniso = NaN;
  if (perSource.length) {
    var s2 = 0; for (var p = 0; p < perSource.length; p++) s2 += perSource[p];
    meanAniso = s2 / perSource.length;
  }
  return { anisotropy: meanAniso, perSource: perSource, sectors: nSec, rInPx: rIn, rOutPx: rOut };
}

/**
 * Glare-disability proxy: at a clinically relevant radius r_glare
 * (default 10 px ≈ a few arcmin in retinal coords) around each bright
 * source, measure the pedestal intensity. A high pedestal indicates
 * that a small low-contrast target placed that distance from a glare
 * source would be washed out.
 *
 * Returns { pedestal, pedestalNorm, glareIndex } where glareIndex
 * ∈ [0,1] is `pedestal / peak` — higher = more disabling glare.
 */
function computeGlareDisability(img, w, h, sources, opts) {
  opts = opts || {};
  var rGlare = Math.max(3, opts.rGlarePx || 10);
  var rBand  = Math.max(1, opts.bandPx || 2);
  if (!sources || !sources.length) return { glareIndex: NaN, pedestal: NaN };

  var peds = [], peaks = [];
  for (var s = 0; s < sources.length; s++) {
    var cx = sources[s].cx, cy = sources[s].cy;
    var sumBand = 0, cntBand = 0;
    var peak = 0;
    var y0 = Math.max(0, Math.floor(cy - (rGlare + rBand)));
    var y1 = Math.min(h - 1, Math.ceil(cy + (rGlare + rBand)));
    var x0 = Math.max(0, Math.floor(cx - (rGlare + rBand)));
    var x1 = Math.min(w - 1, Math.ceil(cx + (rGlare + rBand)));
    for (var y = y0; y <= y1; y++) {
      for (var x = x0; x <= x1; x++) {
        var dx = x - cx, dy = y - cy;
        var r = Math.sqrt(dx * dx + dy * dy);
        var v = img[y * w + x];
        if (!Number.isFinite(v)) continue;
        if (r <= 2) { if (v > peak) peak = v; }
        if (r >= rGlare - rBand && r <= rGlare + rBand) {
          sumBand += v; cntBand++;
        }
      }
    }
    if (cntBand > 0) peds.push(sumBand / cntBand);
    if (peak > 0)    peaks.push(peak);
  }
  function mean(a) { if (!a.length) return NaN; var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return s / a.length; }
  var pedestal = mean(peds);
  var peak = mean(peaks);
  var glareIndex = (Number.isFinite(pedestal) && Number.isFinite(peak) && peak > 1e-9)
    ? Math.max(0, Math.min(1, pedestal / peak))
    : NaN;
  return { glareIndex: glareIndex, pedestal: pedestal, peak: peak, rGlarePx: rGlare };
}

