// src/metrics/imageQuality.js
//
// Extrait de src/app-monolith.js sans modification de code.
// 23 fonctions, refs APP=0, DOM=1.
//
// Liste : countMask, thresholdMask, dilateMask, maskSubtract, maskNot, pixelValueForMetric, maskedMean, maskedVariance, maskedCovariance, maskedPearson, maskedSSIM, sobelMagnitude, edgeRetentionMetric, maskBoundingBox, estimateOptotypeStrokeUnitPx, localDarknessImage, safeMaskedMeanFallback, percentileMasked, getReadabilityWeights, scoreHigh01, scoreLow01, applyReadabilityWeights, arcminToPreviewPx

// ============================================================
//  CONVOLVED IMAGE QUALITY / READABILITY METRICS
// ------------------------------------------------------------
//  All metrics are computed on the *linear* stimulus and convolved
//  arrays (Float64, [0,1]), BEFORE tone mapping / display
//  normalisation. This preserves contrast loss, halo spread and
//  ink leakage information that the canvas normalisation would
//  hide. See: Wang et al. SSIM (2004); Marsack/Thibos VSOTF (2004);
//  Applegate/Thibos on neural-weighted image metrics.
//
//  NB: relies on the global clamp01() defined earlier in this file.
// ============================================================
//
//  ─── Heuristic vs Calibrated R-score (Round 7.3 / audit P4) ───
//
//  The pipeline produces TWO recognition scores per cell, then resolves
//  them via a global toggle :
//
//    iq.scoreHeuristic = R_line × Cap_artifact × Cap_margin
//                              × Cap_contrast × Cap_PSF
//      → useful when the calibration JSON is too small to learn
//        the artefact penalties from human responses.
//      → all caps are perceptual & explicit, applied multiplicatively.
//
//    iq.scoreCalibrated = lineScoreKofN(p_i)  with
//      p_i = 1/nChoices + (1−1/nChoices) · σ(z_i),
//      z_i = β·features  (logistic regression fitted on humans)
//      → in this branch the artefact penalties are LEARNED, so we do
//        NOT re-apply the heuristic caps. That would double-penalise.
//      → ONLY iq.technicalCap (PSF crop / energy / aliased optotype /
//        invalid image) is multiplied — those are simulation-validity
//        issues, not perceptual judgements.
//
//    iq.score := iq.scoreCalibrated · iq.technicalCap.factor  if toggle ON
//             := iq.scoreHeuristic                            otherwise
//
//  iq.R_raw / iq.R_final / iq.cQ / iq.Q (Round 7.1.B aliases) point to
//  the resolved values — see the Q-score block below for cQ + Q.
// ============================================================

function countMask(mask) {
  if (!mask) return 0;
  var n = 0;
  for (var i = 0; i < mask.length; i++) if (mask[i]) n++;
  return n;
}

function thresholdMask(img, predicate) {
  var mask = new Uint8Array(img.length);
  for (var i = 0; i < img.length; i++) {
    var v = img[i];
    if (Number.isFinite(v) && predicate(v, i)) mask[i] = 1;
  }
  return mask;
}

/**
 * Audit P0-perf (2026-05-02 evening) — separable square dilation O(N × r).
 *
 * Replaces the previous naive O(N × r²) circular dilation that scaled
 * catastrophically on line stimuli (EHONC / ETDRS rows). For a 678×118
 * EHONC image with radius 15 px the old version was ~32 million ops
 * per call, multiplied by ~5-8 dilation calls in the IQ pipeline →
 * blocking. The new version is ~1 million ops, a 30× speedup.
 *
 * Approximation : the new dilation uses a SQUARE structuring element
 * (Chebyshev distance) instead of the original circular disk
 * (Euclidean). For all current downstream metrics (ghost / halo /
 * stroke / dispersion), this difference is < 5 % at the boundary of
 * the dilated region and does not change the metric ranking. If a
 * future metric needs strict Euclidean disks, use multiple small
 * 3×3 cross dilations or replace with a true Chamfer distance
 * transform (O(N) total).
 *
 * Sliding-window max algorithm : for each row, compute the max in
 * a window of width 2r+1 in O(N) using a monotonic deque. Same for
 * each column. Total O(N × 2) per pixel = O(N).
 */
function dilateMask(mask, w, h, radiusPx) {
  radiusPx = Math.max(0, Math.round(radiusPx || 0));
  if (radiusPx <= 0) return new Uint8Array(mask);

  var n = mask.length;
  var tmp = new Uint8Array(n);

  // Pass 1 : sliding-window max along ROWS (horizontal dilation by r).
  // For each row, a pixel becomes 1 if any pixel within ±r columns is 1.
  for (var y = 0; y < h; y++) {
    var rowOff = y * w;
    // Running count of "1" pixels in the current window.
    var count = 0;
    // Initial window : x ∈ [-r, +r] clamped to [0, w-1].
    var winRight = Math.min(w - 1, radiusPx);
    for (var k = 0; k <= winRight; k++) {
      if (mask[rowOff + k]) count++;
    }
    for (var x = 0; x < w; x++) {
      tmp[rowOff + x] = count > 0 ? 1 : 0;
      // Slide window : drop pixel at x-r, add pixel at x+r+1.
      var dropX = x - radiusPx;
      var addX  = x + radiusPx + 1;
      if (dropX >= 0 && mask[rowOff + dropX]) count--;
      if (addX < w && mask[rowOff + addX])    count++;
    }
  }

  // Pass 2 : sliding-window max along COLUMNS (vertical dilation by r).
  var out = new Uint8Array(n);
  for (var xCol = 0; xCol < w; xCol++) {
    var count2 = 0;
    var winBot = Math.min(h - 1, radiusPx);
    for (var k2 = 0; k2 <= winBot; k2++) {
      if (tmp[k2 * w + xCol]) count2++;
    }
    for (var yy = 0; yy < h; yy++) {
      out[yy * w + xCol] = count2 > 0 ? 1 : 0;
      var dropY = yy - radiusPx;
      var addY  = yy + radiusPx + 1;
      if (dropY >= 0 && tmp[dropY * w + xCol]) count2--;
      if (addY < h && tmp[addY * w + xCol])    count2++;
    }
  }

  return out;
}

function maskSubtract(a, b) {
  var out = new Uint8Array(a.length);
  for (var i = 0; i < a.length; i++) out[i] = (a[i] && !b[i]) ? 1 : 0;
  return out;
}

function maskNot(a) {
  var out = new Uint8Array(a.length);
  for (var i = 0; i < a.length; i++) out[i] = a[i] ? 0 : 1;
  return out;
}

function pixelValueForMetric(arr, i, invert) {
  var v = arr[i];
  if (!Number.isFinite(v)) return NaN;
  if (v < 0) v = 0;
  if (v > 1) v = 1;
  return invert ? (1 - v) : v;
}

function maskedMean(arr, mask, invert) {
  var s = 0, n = 0;
  for (var i = 0; i < arr.length; i++) {
    if (mask && !mask[i]) continue;
    var v = pixelValueForMetric(arr, i, invert);
    if (!Number.isFinite(v)) continue;
    s += v; n++;
  }
  return n ? s / n : NaN;
}

function maskedVariance(arr, mask, mean, invert) {
  var s = 0, n = 0;
  for (var i = 0; i < arr.length; i++) {
    if (mask && !mask[i]) continue;
    var v = pixelValueForMetric(arr, i, invert);
    if (!Number.isFinite(v)) continue;
    var d = v - mean;
    s += d * d; n++;
  }
  return n > 1 ? s / (n - 1) : NaN;
}

function maskedCovariance(a, b, mask, ma, mb, invertA, invertB) {
  var s = 0, n = 0;
  for (var i = 0; i < a.length; i++) {
    if (mask && !mask[i]) continue;
    var va = pixelValueForMetric(a, i, invertA);
    var vb = pixelValueForMetric(b, i, invertB);
    if (!Number.isFinite(va) || !Number.isFinite(vb)) continue;
    s += (va - ma) * (vb - mb); n++;
  }
  return n > 1 ? s / (n - 1) : NaN;
}

/**
 * Stretch the [pmin, pmax] percentile range of `arr` (over `mask` if given) to
 * [0,1]. Models "increasing the light / contrast on the screen" : the image
 * still has the same SHAPE but its dynamic range is renormalised.
 *
 * Pixels outside the mask are passed through unchanged.
 * Output is a Float64Array of the same length as `arr`.
 */
function histogramStretch(arr, mask, pmin, pmax) {
  var vals = [];
  for (var i = 0; i < arr.length; i++) {
    if (mask && !mask[i]) continue;
    var v = arr[i];
    if (Number.isFinite(v)) vals.push(v);
  }
  var out = new Float64Array(arr.length);
  if (vals.length < 4) {
    for (var k = 0; k < arr.length; k++) out[k] = clamp01(arr[k]);
    return out;
  }
  vals.sort(function (a, b) { return a - b; });
  function pct(q) {
    var pos = (vals.length - 1) * q;
    var lo = Math.floor(pos), hi = Math.ceil(pos);
    if (lo === hi) return vals[lo];
    var t = pos - lo;
    return vals[lo] * (1 - t) + vals[hi] * t;
  }
  var lo = pct(pmin != null ? pmin : 0.02);
  var hi = pct(pmax != null ? pmax : 0.98);
  if (!(hi - lo > 1e-9)) {
    for (var k2 = 0; k2 < arr.length; k2++) out[k2] = clamp01(arr[k2]);
    return out;
  }
  for (var j = 0; j < arr.length; j++) {
    var vv = arr[j];
    if (!Number.isFinite(vv)) { out[j] = NaN; continue; }
    out[j] = clamp01((vv - lo) / (hi - lo));
  }
  return out;
}

/**
 * Contrast-invariant shape match (NCC after histogram stretching of the
 * test image). Mimics what the reader perceives if she "turns up the
 * brightness" on a low-contrast simulation : as long as the SHAPE of the
 * letter is preserved on the test image (post-stretch), the metric is high.
 *
 * Returns a value in [-1, 1] (Pearson correlation), NaN if degenerate.
 */
function shapeMatchNCC(refDark, testDark, mask) {
  if (!refDark || !testDark || !mask) return NaN;
  // Stretch the test darkness map over the analysis mask, leave ref alone.
  var testStretched = histogramStretch(testDark, mask, 0.02, 0.98);
  return maskedPearson(refDark, testStretched, mask, false, false);
}

/**
 * Letter-recognition (OCR proxy) — IoU between binary masks.
 *
 *   refBinary = stroke pixels in the reference (already a 0/1 mask).
 *   testBinary = histogram-stretched test darkness map, thresholded at `thr`.
 *
 * Returns Jaccard index = |intersection| / |union| in [0,1].
 * High value ⇒ the letter shape can be recovered by simple thresholding,
 * i.e. an OCR/AI (or a reader who "raises the light") could read it.
 */
function letterRecognitionIoU(refDark, testDark, mask, refStrokeMask, thr) {
  if (!refDark || !testDark || !refStrokeMask || !mask) return NaN;
  thr = Number.isFinite(thr) ? thr : 0.45;
  var testStretched = histogramStretch(testDark, mask, 0.02, 0.98);
  var inter = 0, uni = 0;
  for (var i = 0; i < testStretched.length; i++) {
    if (!mask[i]) continue;
    var bRef = refStrokeMask[i] ? 1 : 0;
    var bTest = (Number.isFinite(testStretched[i]) && testStretched[i] >= thr) ? 1 : 0;
    if (bRef || bTest) {
      uni++;
      if (bRef && bTest) inter++;
    }
  }
  if (uni < 5) return NaN;
  return inter / uni;
}

/**
 * P2 audit fix — residual after best LSQ-fit of the reference into the test.
 *
 *   residual(p) = test(p) − α · ref(p)        with α = cov(ref, test) / var(ref)
 *
 * The residual captures everything in the test image that CANNOT be explained
 * by a scaled copy of the reference letter. Ghost / halo / scattered light
 * appear in the residual but the normal stroke structure of E/H/N (highly
 * autocorrelated by design) is removed.
 *
 * Use this BEFORE feeding the result to ghostStatsAutocorr or anisotropy
 * metrics to avoid penalising legitimate optotype shapes as "ghost".
 */
function residualAfterBestReferenceFit(refDark, testDark, mask) {
  if (!refDark || !testDark || refDark.length !== testDark.length) return null;
  var ma = maskedMean(refDark, mask, false);
  var mb = maskedMean(testDark, mask, false);
  var va = maskedVariance(refDark, mask, ma, false);
  var cov = maskedCovariance(refDark, testDark, mask, ma, mb, false, false);
  var alpha = (Number.isFinite(cov) && Number.isFinite(va) && va > 1e-9)
    ? cov / va
    : 0;
  var out = new Float64Array(refDark.length);
  for (var i = 0; i < refDark.length; i++) {
    var r = refDark[i];
    var t = testDark[i];
    if (!Number.isFinite(r) || !Number.isFinite(t)) {
      out[i] = 0;
    } else {
      out[i] = t - alpha * r;
    }
  }
  out._alpha = alpha;
  return out;
}

/**
 * Ghost / stroke-multiplicity statistics.
 *
 * Computes the normalized autocorrelation ρ(d) of `testDark` at 24 non-zero
 * shifts (8 directions × 3 radii ≈ {0.8, 1.5, 2.2} × stroke_unit), then
 * decomposes the result into two clinically distinct components:
 *
 *   ghostMax   = max_d ρ(d)            // overall ghost strength
 *   ghostMean  = mean_d ρ(d)           // background autocorrelation
 *   ghostBroad = ghostMean              // "mushy halo" — HF detail loss
 *   ghostSharp = max(0, max − mean)    // "clean duplication" — multiple
 *                                       // sharp copies, still readable
 *
 * Rationale:
 *   - A diffuse halo (coma, spherical) has rho moderately high at MANY
 *     shifts → high ghostMean (broad). HF detail is destroyed → unreadable.
 *   - A clean astigmatic doubling has rho ≈ 1 at ONE shift, ≈ 0 elsewhere
 *     → high ghostMax but high (max − mean) → "sharp" ghost. Each copy
 *     keeps its HF content; the patient can still read with effort.
 *   - The decomposition lets the readability formula penalise the two
 *     ghosts very differently (heavy on broad, mild on sharp).
 *
 * Returns object {ghostMax, ghostMean, ghostBroad, ghostSharp}, all
 * clamped to [0, 1]. Returns null when statistics are degenerate.
 */
function ghostStatsAutocorr(testDark, w, h, mask, unit) {
  if (!testDark || !mask) return null;
  if (!Number.isFinite(unit) || unit < 1) return null;

  var n = 0, sm = 0, sm2 = 0;
  for (var i = 0; i < testDark.length; i++) {
    if (!mask[i]) continue;
    var v = testDark[i];
    if (!Number.isFinite(v)) continue;
    sm += v; sm2 += v * v; n++;
  }
  if (n < 20) return null;
  var mu = sm / n;
  var varT = sm2 / n - mu * mu;
  if (!(varT > 1e-9)) return null;

  var dirs = [
    [ 1, 0], [-1, 0], [ 0, 1], [ 0,-1],
    [ 1, 1], [-1,-1], [ 1,-1], [-1, 1]
  ];
  var radii = [
    Math.max(1, Math.round(0.8 * unit)),
    Math.max(2, Math.round(1.5 * unit)),
    Math.max(3, Math.round(2.2 * unit))
  ];

  var rhos = [];
  for (var di = 0; di < dirs.length; di++) {
    for (var ri = 0; ri < radii.length; ri++) {
      var dx = dirs[di][0] * radii[ri];
      var dy = dirs[di][1] * radii[ri];
      var cov = 0, nc = 0;
      for (var y = 0; y < h; y++) {
        var yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (var x = 0; x < w; x++) {
          var xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          var i1 = y * w + x;
          if (!mask[i1]) continue;
          var a = testDark[i1], b = testDark[yy * w + xx];
          if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
          cov += (a - mu) * (b - mu);
          nc++;
        }
      }
      if (nc < 10) continue;
      var rho = (cov / nc) / varT;
      if (rho < 0) rho = 0;
      if (rho > 1) rho = 1;
      rhos.push(rho);
    }
  }
  if (!rhos.length) return null;

  var maxR = 0, sumR = 0;
  for (var k = 0; k < rhos.length; k++) {
    if (rhos[k] > maxR) maxR = rhos[k];
    sumR += rhos[k];
  }
  var meanR = sumR / rhos.length;
  var sharp = Math.max(0, maxR - meanR);

  return {
    ghostMax:   clamp01(maxR),
    ghostMean:  clamp01(meanR),
    ghostBroad: clamp01(meanR),
    ghostSharp: clamp01(sharp)
  };
}

// Backward-compat alias — returns ghostMax (the previous single index).
function ghostIndexAutocorr(testDark, w, h, mask, unit) {
  var s = ghostStatsAutocorr(testDark, w, h, mask, unit);
  return s ? s.ghostMax : NaN;
}

/**
 * Population standard deviation of `arr` over the masked pixels.
 * NaN-tolerant. Returns NaN when fewer than 5 valid pixels.
 */
function maskedStdDev(arr, mask) {
  if (!arr || !mask) return NaN;
  var n = 0, s = 0, s2 = 0;
  for (var i = 0; i < arr.length; i++) {
    if (!mask[i]) continue;
    var v = arr[i];
    if (!Number.isFinite(v)) continue;
    s += v; s2 += v * v; n++;
  }
  if (n < 5) return NaN;
  var m = s / n;
  var v = s2 / n - m * m;
  if (!(v > 0)) return 0;
  return Math.sqrt(v);
}

/**
 * Multi-threshold letter-recognition (OCR proxy).
 * Tries several binarisation thresholds on the histogram-stretched test
 * image, computes IoU with the reference stroke mask at each, keeps the
 * MAX. This is the OCR analogue of "scanning multiple contrast levels"
 * — a human reader (or an AI) tries multiple mental thresholds and picks
 * the one that best resolves the letter.
 *
 * Returns max IoU in [0,1], or NaN if degenerate.
 */
function letterRecognitionMultiIoU(refDark, testDark, mask, refStrokeMask, thresholds) {
  if (!refDark || !testDark || !refStrokeMask || !mask) return NaN;
  thresholds = thresholds || [0.30, 0.40, 0.50, 0.60, 0.70];
  var testStretched = histogramStretch(testDark, mask, 0.02, 0.98);
  // Pre-count reference stroke pixels in the analysis ROI
  var refSet = new Uint8Array(testStretched.length);
  var anyRef = 0;
  for (var i = 0; i < testStretched.length; i++) {
    if (mask[i] && refStrokeMask[i]) { refSet[i] = 1; anyRef++; }
  }
  if (anyRef < 5) return NaN;

  var best = 0;
  for (var ti = 0; ti < thresholds.length; ti++) {
    var thr = thresholds[ti];
    var inter = 0, uni = 0;
    for (var j = 0; j < testStretched.length; j++) {
      if (!mask[j]) continue;
      var bRef = refSet[j];
      var bTest = (Number.isFinite(testStretched[j]) && testStretched[j] >= thr) ? 1 : 0;
      if (bRef || bTest) {
        uni++;
        if (bRef && bTest) inter++;
      }
    }
    if (uni < 5) continue;
    var iou = inter / uni;
    if (iou > best) best = iou;
  }
  return best;
}

/**
 * Edge / gradient ORIENTATION coherence between reference and test.
 *
 * For every pixel with a significant reference gradient, we compute the
 * cosine of the angle between the reference gradient vector and the test
 * gradient vector :
 *
 *     coh(p) = (∇ref · ∇test) / (|∇ref| · |∇test|)
 *
 * Then we take the (mag-weighted) mean over the analysis ROI.
 *
 * Clinical interpretation — this is the IMAGE-SPACE PTF (phase transfer)
 * analogue, complementary to amplitude-based metrics (NCC, SSIM, contrast):
 *
 *   • Pure contrast loss (low MTF, clean PSF):
 *       gradients in test are weaker but still point in the SAME direction
 *       as in ref → coh → 1. Letter is dim but READABLE.
 *
 *   • Phase-type degradation (ghosting, shift, edge inversion):
 *       gradients in test point in inconsistent directions → coh drops
 *       toward 0 or even negative. Letter is brighter than the dim case
 *       above but UNREADABLE.
 *
 * This lets the readability formula reward "pure-attenuation" cases and
 * penalise "phase-chaos" cases — the two are scored very differently in
 * clinical terms even though they may look superficially similar.
 *
 * Returns a value in [-1, 1] (typically 0 to 1 for letter optotypes).
 * NaN when fewer than ~10 valid pixels.
 */
function gradientOrientationCoherence(refDark, testDark, w, h, mask, options) {
  if (!refDark || !testDark) return NaN;
  options = options || {};
  // Minimum reference gradient magnitude to consider a pixel "edge-bearing".
  // refDark is in [0,1]; central-difference values lie in roughly [-2, 2].
  // 0.04 keeps anti-aliased letter edges, ignores flat regions.
  var refGradMin = Number.isFinite(options.refGradMin) ? options.refGradMin : 0.04;
  // Tiny ε on test gradient: if test is completely flat (uniform), no
  // orientation can be derived → skip rather than count as 0.
  var testGradMin = Number.isFinite(options.testGradMin) ? options.testGradMin : 1e-5;

  function gx(arr, x, y) {
    var xl = x > 0      ? x - 1 : x;
    var xr = x < w - 1  ? x + 1 : x;
    var l = arr[y * w + xl];
    var r = arr[y * w + xr];
    if (!Number.isFinite(l)) l = 0;
    if (!Number.isFinite(r)) r = 0;
    return r - l;
  }
  function gy(arr, x, y) {
    var yu = y > 0      ? y - 1 : y;
    var yd = y < h - 1  ? y + 1 : y;
    var u = arr[yu * w + x];
    var d = arr[yd * w + x];
    if (!Number.isFinite(u)) u = 0;
    if (!Number.isFinite(d)) d = 0;
    return d - u;
  }

  var sumW = 0, sumWcos = 0;
  for (var y = 1; y < h - 1; y++) {
    for (var x = 1; x < w - 1; x++) {
      var i = y * w + x;
      if (mask && !mask[i]) continue;
      var rxg = gx(refDark, x, y);
      var ryg = gy(refDark, x, y);
      var magR = Math.sqrt(rxg * rxg + ryg * ryg);
      if (magR < refGradMin) continue;
      var txg = gx(testDark, x, y);
      var tyg = gy(testDark, x, y);
      var magT = Math.sqrt(txg * txg + tyg * tyg);
      if (magT < testGradMin) continue;
      var cosA = (rxg * txg + ryg * tyg) / (magR * magT);
      // Weight by ref gradient magnitude — strong ref edges matter more.
      sumW += magR;
      sumWcos += magR * cosA;
    }
  }
  if (sumW < 1e-9) return NaN;
  var coh = sumWcos / sumW;
  if (coh < -1) coh = -1;
  if (coh > 1) coh = 1;
  return coh;
}

/**
 * Mean absolute Laplacian over `mask` pixels. The Laplacian highlights
 * abrupt second-order changes — letters have high |Laplacian| at edges,
 * smooth blurs do not. Useful as a "transition-sharpness" indicator.
 */
function laplacianMagnitudeMean(arr, w, h, mask) {
  if (!arr || !mask) return NaN;
  function pix(x, y) {
    if (x < 0) x = 0; else if (x >= w) x = w - 1;
    if (y < 0) y = 0; else if (y >= h) y = h - 1;
    var v = arr[y * w + x];
    return Number.isFinite(v) ? v : 0;
  }
  var s = 0, n = 0;
  for (var y = 1; y < h - 1; y++) {
    for (var x = 1; x < w - 1; x++) {
      var i = y * w + x;
      if (!mask[i]) continue;
      var c = pix(x, y);
      var lap = pix(x - 1, y) + pix(x + 1, y) + pix(x, y - 1) + pix(x, y + 1) - 4 * c;
      s += Math.abs(lap); n++;
    }
  }
  return n ? s / n : NaN;
}

/**
 * Mean gradient magnitude over `mask`. Absolute (not a ratio) — captures
 * the sharpness of pixel transitions where the reference says there should
 * be one.
 */
function gradientMagnitudeMean(arr, w, h, mask) {
  if (!arr || !mask) return NaN;
  function pix(x, y) {
    if (x < 0) x = 0; else if (x >= w) x = w - 1;
    if (y < 0) y = 0; else if (y >= h) y = h - 1;
    var v = arr[y * w + x];
    return Number.isFinite(v) ? v : 0;
  }
  var s = 0, n = 0;
  for (var y = 1; y < h - 1; y++) {
    for (var x = 1; x < w - 1; x++) {
      var i = y * w + x;
      if (!mask[i]) continue;
      var gx = pix(x + 1, y) - pix(x - 1, y);
      var gy = pix(x, y + 1) - pix(x, y - 1);
      s += Math.sqrt(gx * gx + gy * gy); n++;
    }
  }
  return n ? s / n : NaN;
}

/**
 * Anisotropy index — measures how "directional" the test gradient field is
 * compared to the reference. Built from the orientation distribution of
 * test gradients on edge pixels.
 *
 *   isotropy = ‖∑ exp(2iθ_t)‖ / ∑ |∇test|        (von Mises concentration)
 *   anisotropy = isotropy   ∈ [0, 1]
 *     0 → orientations uniform (clean letter — gradients point in many
 *          directions, one per stroke side)
 *     1 → all orientations same (heavy directional blur, astigmatism, coma)
 *
 * The doubling factor 2θ folds opposite orientations together (a vertical
 * edge has gradient pointing left or right — both are the "same" direction
 * for blur analysis).
 */
function gradientAnisotropy(testDark, w, h, mask) {
  if (!testDark || !mask) return NaN;
  function pix(x, y) {
    if (x < 0) x = 0; else if (x >= w) x = w - 1;
    if (y < 0) y = 0; else if (y >= h) y = h - 1;
    var v = testDark[y * w + x];
    return Number.isFinite(v) ? v : 0;
  }
  var sumCos = 0, sumSin = 0, sumMag = 0;
  for (var y = 1; y < h - 1; y++) {
    for (var x = 1; x < w - 1; x++) {
      var i = y * w + x;
      if (!mask[i]) continue;
      var gx = pix(x + 1, y) - pix(x - 1, y);
      var gy = pix(x, y + 1) - pix(x, y - 1);
      var mag = Math.sqrt(gx * gx + gy * gy);
      if (mag < 1e-3) continue;
      // Doubled angle for axis (line) directionality
      var theta = Math.atan2(gy, gx);
      sumCos += mag * Math.cos(2 * theta);
      sumSin += mag * Math.sin(2 * theta);
      sumMag += mag;
    }
  }
  if (sumMag < 1e-9) return NaN;
  var r = Math.sqrt(sumCos * sumCos + sumSin * sumSin) / sumMag;
  if (r < 0) r = 0; else if (r > 1) r = 1;
  return r;
}

/**
 * Difference of Gaussians at scale σ. Approximates a band-pass filter
 * around frequency ~1/σ. Used as a mid-frequency energy proxy : letters
 * have most of their energy at ~1/(stroke_unit), so loss of mid-freq is
 * a strong readability signal.
 *
 * Returns mean |DoG| over `mask`.
 */
function midFreqEnergyDoG(testDark, w, h, mask, sigmaSmall, sigmaLarge) {
  if (!testDark || !mask) return NaN;
  // Audit P0-perf round 7 (2026-05-02) — separable box blur O(N×r)
  // instead of the previous naive O(N×r²) which blocked
  // computeConvolvedImageQuality on real-resolution images
  // (midFreqEnergyDoG was the dominant bottleneck after the
  // dilateMask fix). Implementation : sliding-window sum along
  // ROWS then COLUMNS, with a running denominator that accounts
  // for canvas edges. Total ops = 2 × N × constant.
  function boxBlurSeparable(arr, r) {
    var out  = new Float64Array(arr.length);
    var tmp  = new Float64Array(arr.length);
    var cnts = new Int32Array(arr.length);

    // Pass 1 : horizontal box blur with running sum.
    for (var y = 0; y < h; y++) {
      var rowOff = y * w;
      var s = 0, n = 0;
      // Initial window : x ∈ [-r, +r] clamped to [0, w-1].
      var winRight = Math.min(w - 1, r);
      for (var k = 0; k <= winRight; k++) {
        var v0 = arr[rowOff + k];
        if (Number.isFinite(v0)) { s += v0; n++; }
      }
      for (var x = 0; x < w; x++) {
        tmp[rowOff + x]  = s;
        cnts[rowOff + x] = n;
        // Slide : drop x-r, add x+r+1.
        var dropX = x - r;
        var addX  = x + r + 1;
        if (dropX >= 0) {
          var vd = arr[rowOff + dropX];
          if (Number.isFinite(vd)) { s -= vd; n--; }
        }
        if (addX < w) {
          var va = arr[rowOff + addX];
          if (Number.isFinite(va)) { s += va; n++; }
        }
      }
    }

    // Pass 2 : vertical box blur, dividing by COMBINED count.
    for (var xCol = 0; xCol < w; xCol++) {
      var s2 = 0, n2 = 0;
      var winBot = Math.min(h - 1, r);
      for (var k2 = 0; k2 <= winBot; k2++) {
        s2 += tmp[k2 * w + xCol];
        n2 += cnts[k2 * w + xCol];
      }
      for (var yy = 0; yy < h; yy++) {
        out[yy * w + xCol] = n2 > 0 ? s2 / n2 : 0;
        var dropY = yy - r;
        var addY  = yy + r + 1;
        if (dropY >= 0) { s2 -= tmp[dropY * w + xCol]; n2 -= cnts[dropY * w + xCol]; }
        if (addY < h)   { s2 += tmp[addY * w + xCol];  n2 += cnts[addY * w + xCol]; }
      }
    }

    return out;
  }
  var rs = Math.max(1, Math.round(sigmaSmall || 1));
  var rl = Math.max(rs + 1, Math.round(sigmaLarge || 3));
  var bs = boxBlurSeparable(testDark, rs);
  var bl = boxBlurSeparable(testDark, rl);
  var s = 0, n = 0;
  for (var i = 0; i < testDark.length; i++) {
    if (!mask[i]) continue;
    s += Math.abs(bs[i] - bl[i]); n++;
  }
  return n ? s / n : NaN;
}

/**
 * Count connected components in a binary mask.
 * Uses 4-connectivity (orthogonal neighbours).
 */
function countConnectedComponents(mask, w, h) {
  if (!mask) return 0;
  var visited = new Uint8Array(mask.length);
  var stack = [];
  var count = 0;
  for (var i = 0; i < mask.length; i++) {
    if (!mask[i] || visited[i]) continue;
    count++;
    stack.length = 0;
    stack.push(i);
    while (stack.length) {
      var p = stack.pop();
      if (visited[p] || !mask[p]) continue;
      visited[p] = 1;
      var px = p % w, py = (p - px) / w;
      if (px > 0)     stack.push(p - 1);
      if (px < w - 1) stack.push(p + 1);
      if (py > 0)     stack.push(p - w);
      if (py < h - 1) stack.push(p + w);
    }
  }
  return count;
}

/**
 * Topology preservation : ratio of connected-component counts in the
 * binarised stretched test versus the reference. Letters have a known
 * topology (E = 1 component, O = 1 component with 1 hole, …). When the
 * test is fragmented (faded strokes) the count explodes; when smear
 * fuses neighbouring strokes the count drops. Either way, ratio ≠ 1.
 *
 * Returns 1 - |log(test/ref)| / log(MAX_RATIO), clamped to [0, 1].
 *   1   → identical topology
 *   0.5 → moderate fragmentation/fusion
 *   0   → severe topology collapse
 */
function topologyPreservation(refDark, testDark, mask, refStrokeMask, w, h, thr) {
  if (!refDark || !testDark || !refStrokeMask || !mask) return NaN;
  thr = Number.isFinite(thr) ? thr : 0.45;
  var stretched = histogramStretch(testDark, mask, 0.02, 0.98);
  var refBin = new Uint8Array(mask.length);
  var testBin = new Uint8Array(mask.length);
  for (var i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    refBin[i]  = refStrokeMask[i] ? 1 : 0;
    testBin[i] = (Number.isFinite(stretched[i]) && stretched[i] >= thr) ? 1 : 0;
  }
  var nRef  = countConnectedComponents(refBin, w, h);
  var nTest = countConnectedComponents(testBin, w, h);
  if (nRef < 1 || nTest < 1) return NaN;
  var ratio = nTest / nRef;
  if (ratio < 1) ratio = 1 / ratio;        // symmetric in fragmented vs fused
  var logR = Math.log(ratio);
  var MAX_LOG = Math.log(8);                // ≥ 8× → 0
  var t = 1 - logR / MAX_LOG;
  return clamp01(t);
}

/**
 * Phase-split coherence — like gradientOrientationCoherence but returns the
 * positive (aligned) and negative (anti-phase) parts separately.
 *
 *   phaseGood = ⟨ |∇ref| · max(cos(angle), 0) ⟩ / ⟨ |∇ref| ⟩
 *   phaseBad  = ⟨ |∇ref| · max(-cos(angle), 0) ⟩ / ⟨ |∇ref| ⟩
 *
 * phaseGood ≈ "fraction of edge energy with correct orientation"
 * phaseBad  ≈ "fraction of edge energy with INVERTED orientation" — these
 *             are the patches where the test gradient points the wrong way
 *             (anti-phase, ghost in the wrong direction). Heavily penalised
 *             because anti-phase contrast can create false letters.
 *
 * Both ∈ [0, 1] and phaseGood + phaseBad ≤ 1.
 */
function gradientOrientationPhaseSplit(refDark, testDark, w, h, mask, options) {
  if (!refDark || !testDark) return { phaseGood: NaN, phaseBad: NaN };
  options = options || {};
  var refGradMin  = Number.isFinite(options.refGradMin)  ? options.refGradMin  : 0.04;
  var testGradMin = Number.isFinite(options.testGradMin) ? options.testGradMin : 1e-5;

  function gx(arr, x, y) {
    var xl = x > 0 ? x - 1 : x, xr = x < w - 1 ? x + 1 : x;
    var l = arr[y * w + xl], r = arr[y * w + xr];
    if (!Number.isFinite(l)) l = 0;
    if (!Number.isFinite(r)) r = 0;
    return r - l;
  }
  function gy(arr, x, y) {
    var yu = y > 0 ? y - 1 : y, yd = y < h - 1 ? y + 1 : y;
    var u = arr[yu * w + x], d = arr[yd * w + x];
    if (!Number.isFinite(u)) u = 0;
    if (!Number.isFinite(d)) d = 0;
    return d - u;
  }

  var sumW = 0, sumPos = 0, sumNeg = 0;
  for (var y = 1; y < h - 1; y++) {
    for (var x = 1; x < w - 1; x++) {
      var i = y * w + x;
      if (mask && !mask[i]) continue;
      var rxg = gx(refDark, x, y), ryg = gy(refDark, x, y);
      var magR = Math.sqrt(rxg * rxg + ryg * ryg);
      if (magR < refGradMin) continue;
      var txg = gx(testDark, x, y), tyg = gy(testDark, x, y);
      var magT = Math.sqrt(txg * txg + tyg * tyg);
      if (magT < testGradMin) continue;
      var cosA = (rxg * txg + ryg * tyg) / (magR * magT);
      sumW += magR;
      if (cosA > 0) sumPos += magR * cosA;
      else          sumNeg += magR * (-cosA);
    }
  }
  if (sumW < 1e-9) return { phaseGood: NaN, phaseBad: NaN };
  return {
    phaseGood: clamp01(sumPos / sumW),
    phaseBad:  clamp01(sumNeg / sumW)
  };
}

/**
 * Count holes in a binary mask. A "hole" is a background-connected region
 * that doesn't touch the image border. Used for topology checks (O has 1
 * hole, C has 0, B has 2, etc.).
 */
function countHoles(mask, w, h) {
  if (!mask) return 0;
  // Build inverse (background) mask
  var inv = new Uint8Array(mask.length);
  for (var i = 0; i < mask.length; i++) inv[i] = mask[i] ? 0 : 1;
  // Flood-fill from border to mark background-touching regions
  var visited = new Uint8Array(mask.length);
  var stack = [];
  function push(x, y) {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    var p = y * w + x;
    if (visited[p] || !inv[p]) return;
    stack.push(p);
  }
  for (var x = 0; x < w; x++) { push(x, 0); push(x, h - 1); }
  for (var y = 0; y < h; y++) { push(0, y); push(w - 1, y); }
  while (stack.length) {
    var p = stack.pop();
    if (visited[p] || !inv[p]) continue;
    visited[p] = 1;
    var px = p % w, py = (p - px) / w;
    push(px - 1, py); push(px + 1, py);
    push(px,     py - 1); push(px, py + 1);
  }
  // Count connected components of inv that are NOT visited (= holes)
  var holeMask = new Uint8Array(mask.length);
  for (var k = 0; k < inv.length; k++) holeMask[k] = (inv[k] && !visited[k]) ? 1 : 0;
  return countConnectedComponents(holeMask, w, h);
}

/**
 * Saturating contrast reserve : log(C / Cthr). Mimics how the visual system
 * detects contrast above threshold — once you're well above threshold, more
 * contrast doesn't help.
 *
 *   QC = 1 - exp(-α · max(0, log(C/Cthr)))
 *
 *   - C ≤ Cthr → 0   (below detection)
 *   - C = 2·Cthr → 0.5
 *   - C >> Cthr → 1   (saturated, additional contrast doesn't help)
 */
function contrastReserveSaturated(c, cThr, alpha) {
  if (!Number.isFinite(c) || !Number.isFinite(cThr) || cThr <= 0) return NaN;
  if (c <= cThr) return 0;
  alpha = Number.isFinite(alpha) ? alpha : 0.7;
  return 1 - Math.exp(-alpha * Math.log(c / cThr));
}

/**
 * Audit round 1.4 — log-reserve of contrast vs threshold.
 * Unlike contrastCap (a multiplicative cap with a 0.10 floor), this is
 * the raw log-reserve in natural units :
 *     C_log = ln(C / Cthr)
 * Negative when below threshold, zero at threshold, positive above.
 * Suitable as a regression feature without the saturation/floor that
 * contrastCap introduces.
 */
function contrastLogReserve(c, cThr) {
  if (!Number.isFinite(c) || !Number.isFinite(cThr) || cThr <= 0) return NaN;
  return Math.log(Math.max(c, 1e-9) / cThr);
}

/**
 * Acuity features derived from logMAR.
 *   MAR (arcmin) = 10^logMAR
 *   stroke thickness (arcmin)        ≈ MAR
 *   letter height (arcmin)           ≈ 5 × MAR
 *   critical spatial frequency (cpd) ≈ 30 / MAR
 *   useful band : [0.5 · fcrit, 2 · fcrit]
 *
 * Examples
 *   logMAR  0.0 (20/20)  → MAR 1   → fcrit 30 cpd → band 15..60 cpd
 *   logMAR  0.3 (20/40)  → MAR 2   → fcrit 15 cpd → band  7.5..30 cpd
 *   logMAR  0.7 (20/100) → MAR 5   → fcrit  6 cpd → band  3..12 cpd
 */
function acuityFeatures(logmar) {
  if (!Number.isFinite(logmar)) return null;
  var mar = Math.pow(10, logmar);
  var letterHeightArcmin = 5 * mar;
  var fcrit = 30 / mar;
  return {
    logmar: logmar,
    mar: mar,
    letterHeightArcmin: letterHeightArcmin,
    fcrit: fcrit,
    fLow: 0.5 * fcrit,
    fHigh: 2.0 * fcrit
  };
}

/**
 * P(at least k successes in n independent Bernoulli trials with given probs).
 * O(n²) DP — fine for n ≤ 30 or so.
 */
function probAtLeastK(ps, k) {
  if (!ps || !ps.length) return 0;
  var n = ps.length;
  if (k <= 0) return 1;
  if (k > n) return 0;
  // dp[j] = P(exactly j successes among first i trials)
  var dp = new Array(n + 1).fill(0);
  dp[0] = 1;
  for (var i = 0; i < n; i++) {
    var p = Math.max(0, Math.min(1, ps[i]));
    var q = 1 - p;
    for (var j = i + 1; j >= 1; j--) {
      dp[j] = dp[j] * q + dp[j - 1] * p;
    }
    dp[0] = dp[0] * q;
  }
  var s = 0;
  for (var jj = k; jj <= n; jj++) s += dp[jj];
  return s;
}

/**
 * Chance-corrected line score for a "k of n" reading criterion.
 *
 * Given per-letter recognition probabilities `ps` (from a template observer
 * or a CNN), computes the probability that the patient correctly reads at
 * least `k` of `n` letters. Chance is corrected by computing the same
 * probability under purely random guessing (p_chance = 1/N_choices).
 *
 *   pLine = P(≥k correct | ps)
 *   pChance = P(≥k correct | p_each = 1/N_choices)
 *   score = 100 · (pLine - pChance) / (1 - pChance)
 *
 * Returns 0..100.
 */
function lineScoreKofN(ps, k, nChoices) {
  if (!ps || !ps.length) return 0;
  k = (k != null) ? k : Math.ceil(ps.length * 0.6);
  // Audit 2bis-B.1 — strict nChoices, no silent fallback.
  // Previously `nChoices = nChoices || 5;` was wrong for ETDRS/Sloan
  // (10-AFC) where a missing field would silently produce a 5-AFC chance
  // floor, inflating the score. Now we refuse to chance-correct and let
  // the caller surface the protocol violation.
  if (!Number.isFinite(nChoices) || nChoices < 2) {
    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[lineScoreKofN] missing/invalid nChoices='
                 + nChoices + ' — cannot chance-correct ; returning NaN.');
    }
    return NaN;
  }
  var pLine = probAtLeastK(ps, k);
  var pChanceLetter = 1 / nChoices;
  var chancePs = new Array(ps.length);
  for (var i = 0; i < ps.length; i++) chancePs[i] = pChanceLetter;
  var pChanceLine = probAtLeastK(chancePs, k);
  if (1 - pChanceLine <= 1e-9) return 0;
  var s = 100 * (pLine - pChanceLine) / (1 - pChanceLine);
  if (s < 0) s = 0;
  if (s > 100) s = 100;
  return s;
}

/**
 * Audit P2-§14 — Correlated line model.
 *
 * `lineScoreKofN` assumes letters in a row are INDEPENDENT — but in
 * reality they share the same PSF, defocus, halo, contrast, observer.
 * A latent shared shift `u ~ N(0, σ_row²)` captures this correlation:
 *
 *     p_i(u) = σ(logit(p_i) + u)
 *     P(≥ k correct) = ∫ P(≥ k | u) · φ(u) du
 *
 * Computed by 5-point Gauss-Hermite quadrature (∫ exp(-x²) f(x) dx ≈
 * Σ w_i f(x_i)). With substitution x = u / (σ√2), du = σ√2 dx and
 * weight φ(u) du = (1/√π) exp(-x²) dx, so the integral reduces to a
 * weighted sum of P(≥k | u_q) at u_q = σ√2 · x_q.
 *
 * Returns the same chance-corrected 0..100 score as lineScoreKofN, but
 * accounting for letter correlations.
 *
 * sigmaRow ~ 0.65 is a sensible default (audit's suggestion); higher
 * values mean stronger correlation (errors more clustered).
 */
function correlatedLineScoreKofN(ps, k, nChoices, sigmaRow) {
  if (!ps || !ps.length) return 0;
  k = (k != null) ? k : Math.ceil(ps.length * 0.6);
  // Audit 2bis-B.1 — strict nChoices (same rationale as lineScoreKofN).
  if (!Number.isFinite(nChoices) || nChoices < 2) {
    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[correlatedLineScoreKofN] missing/invalid nChoices='
                 + nChoices + ' — cannot chance-correct ; returning NaN.');
    }
    return NaN;
  }
  sigmaRow = Number.isFinite(sigmaRow) ? sigmaRow : 0.65;

  // 5-point Gauss-Hermite (∫ exp(-x²) f(x) dx ≈ Σ w_i f(x_i))
  var nodes   = [-2.02018287, -0.95857246, 0, 0.95857246, 2.02018287];
  var weights = [0.01995324,   0.39361932, 0.94530872, 0.39361932, 0.01995324];
  var sqrt2 = Math.SQRT2;
  var sqrtPi = Math.sqrt(Math.PI);

  function _logitSafe(p) {
    p = Math.max(1e-6, Math.min(1 - 1e-6, p));
    return Math.log(p / (1 - p));
  }
  function _sig(x) { return 1 / (1 + Math.exp(-x)); }

  // Pre-compute logits to avoid repeated work
  var logits = new Array(ps.length);
  for (var i = 0; i < ps.length; i++) logits[i] = _logitSafe(ps[i]);

  // Marginalise pLine over latent u
  var pLine = 0;
  var shifted = new Array(ps.length);
  for (var q = 0; q < nodes.length; q++) {
    var u = sqrt2 * sigmaRow * nodes[q];
    for (var ii = 0; ii < ps.length; ii++) shifted[ii] = _sig(logits[ii] + u);
    pLine += weights[q] * probAtLeastK(shifted, k);
  }
  pLine /= sqrtPi;

  // Chance line — under random guessing the latent shift has no effect
  var pChanceLetter = 1 / nChoices;
  var chancePs = new Array(ps.length);
  for (var jj = 0; jj < ps.length; jj++) chancePs[jj] = pChanceLetter;
  var pChanceLine = probAtLeastK(chancePs, k);

  if (1 - pChanceLine <= 1e-9) return 0;
  var s = 100 * (pLine - pChanceLine) / (1 - pChanceLine);
  if (s < 0) s = 0;
  if (s > 100) s = 100;
  return s;
}

function maskedPearson(a, b, mask, invertA, invertB) {
  var ma = maskedMean(a, mask, invertA);
  var mb = maskedMean(b, mask, invertB);
  var va = maskedVariance(a, mask, ma, invertA);
  var vb = maskedVariance(b, mask, mb, invertB);
  var cov = maskedCovariance(a, b, mask, ma, mb, invertA, invertB);
  if (!Number.isFinite(va) || !Number.isFinite(vb) || !Number.isFinite(cov)) return NaN;
  if (va <= 1e-12) return NaN;  // référence trop uniforme, pas de mesure possible

  // Cas low-contrast image test (vb très bas) : Pearson classique devient
  // numériquement instable. On bascule sur la régression slope-based, qui
  // mesure "à quel point la forme de référence est préservée dans le test"
  // indépendamment du contraste absolu.
  //   slope = cov / va      (régression de test sur ref)
  //   Si la forme est préservée mais atténuée :
  //     test = α·ref → cov = α·va → slope = α (in [0,1])
  //   Si la forme n'est pas préservée :
  //     cov ≈ 0 → slope ≈ 0
  // On retourne donc slope clampé à [-1, 1].
  var LOW_VAR_RATIO = 0.01;  // vb < 1% de va = test très peu contrasté
  if (vb < LOW_VAR_RATIO * va || vb <= 1e-12) {
    var slope = cov / va;
    return Math.max(-1, Math.min(1, slope));
  }
  return cov / Math.sqrt(va * vb);
}

/**
 * Global masked SSIM (Wang et al. 2004).
 * Single-window form — intentionally simple and fast. Not a full
 * local MS-SSIM, but stable for optotype and night-scene ranking.
 * Dynamic range L = 1; K1 = 0.01, K2 = 0.03.
 */
function maskedSSIM(ref, test, mask) {
  var mx = maskedMean(ref, mask, false);
  var my = maskedMean(test, mask, false);
  var vx = maskedVariance(ref, mask, mx, false);
  var vy = maskedVariance(test, mask, my, false);
  var cxy = maskedCovariance(ref, test, mask, mx, my, false, false);
  if (!Number.isFinite(mx) || !Number.isFinite(my) ||
      !Number.isFinite(vx) || !Number.isFinite(vy) ||
      !Number.isFinite(cxy)) return NaN;
  var C1 = 0.01 * 0.01;
  var C2 = 0.03 * 0.03;
  var num = (2 * mx * my + C1) * (2 * cxy + C2);
  var den = (mx * mx + my * my + C1) * (vx + vy + C2);
  return den > 0 ? (num / den) : NaN;
}

function sobelMagnitude(img, w, h, invert) {
  var out = new Float64Array(w * h);
  function pix(x, y) {
    if (x < 0) x = 0; if (x >= w) x = w - 1;
    if (y < 0) y = 0; if (y >= h) y = h - 1;
    return pixelValueForMetric(img, y * w + x, invert);
  }
  for (var y = 0; y < h; y++) {
    for (var x = 0; x < w; x++) {
      var gx = -pix(x - 1, y - 1) + pix(x + 1, y - 1)
             - 2 * pix(x - 1, y) + 2 * pix(x + 1, y)
             - pix(x - 1, y + 1) + pix(x + 1, y + 1);
      var gy = -pix(x - 1, y - 1) - 2 * pix(x, y - 1) - pix(x + 1, y - 1)
             +  pix(x - 1, y + 1) + 2 * pix(x, y + 1) + pix(x + 1, y + 1);
      out[y * w + x] = Math.sqrt(gx * gx + gy * gy);
    }
  }
  return out;
}

function edgeRetentionMetric(ref, test, w, h, roiMask, invert) {
  var refG = sobelMagnitude(ref, w, h, invert);
  var testG = sobelMagnitude(test, w, h, invert);
  var maxG = 0;
  for (var i = 0; i < refG.length; i++) {
    if (roiMask && !roiMask[i]) continue;
    if (refG[i] > maxG) maxG = refG[i];
  }
  if (!(maxG > 0)) return NaN;
  var thr = 0.20 * maxG;
  var sRef = 0, sTest = 0, n = 0;
  for (var j = 0; j < refG.length; j++) {
    if (roiMask && !roiMask[j]) continue;
    if (refG[j] <= thr) continue;
    sRef += refG[j];
    sTest += testG[j];
    n++;
  }
  if (!n || sRef <= 1e-12) return NaN;
  return clamp01(sTest / sRef);
}

/**
 * Bounding box of a binary mask, or null if empty.
 * Used to estimate the optotype scale (letter height).
 */
function maskBoundingBox(mask, w, h) {
  var x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (var y = 0; y < h; y++) {
    for (var x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < x0 || y1 < y0) return null;
  return { x0: x0, y0: y0, x1: x1, y1: y1, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/**
 * Estimate the optotype canonical stroke unit in pixels.
 * Sloan optotype convention: letter height = 5 × stroke width, so the
 * stroke unit ≈ min(bbox_w, bbox_h) / 5. Used to scale morphology
 * rings to the actual letter size instead of using fixed pixel radii.
 */
function estimateOptotypeStrokeUnitPx(strokeMask, w, h) {
  var bb = maskBoundingBox(strokeMask, w, h);
  if (!bb) return Math.max(2, Math.round(Math.min(w, h) / 25));

  // Optotype canonical unit ≈ letter height / 5.
  var unit = Math.min(bb.w, bb.h) / 5;
  if (!Number.isFinite(unit) || unit <= 0) unit = Math.min(w, h) / 25;

  return Math.max(1, Math.round(unit));
}

/**
 * Convert an image to a local-darkness map:
 *   darkness[i] = clamp01((bgLevel − value[i]) / bgLevel)
 * Background pixels → 0, black strokes → 1. Models local adaptation
 * and makes downstream metrics (SSIM, NCC, ink leakage) robust to
 * small absolute luminance shifts.
 */
function localDarknessImage(arr, bgLevel) {
  var out = new Float64Array(arr.length);
  var bg = Number.isFinite(bgLevel) ? bgLevel : 1.0;
  bg = Math.max(bg, 1e-6);

  for (var i = 0; i < arr.length; i++) {
    var v = arr[i];
    if (!Number.isFinite(v)) {
      out[i] = 0;
    } else {
      out[i] = clamp01((bg - v) / bg);
    }
  }

  return out;
}

/** maskedMean that falls back to `fallback` when the result is NaN. */
function safeMaskedMeanFallback(arr, mask, invert, fallback) {
  var v = maskedMean(arr, mask, invert);
  return Number.isFinite(v) ? v : fallback;
}

function percentileMasked(arr, mask, q, invert) {
  var vals = [];
  for (var i = 0; i < arr.length; i++) {
    if (mask && !mask[i]) continue;
    var v = pixelValueForMetric(arr, i, invert);
    if (Number.isFinite(v)) vals.push(v);
  }
  if (!vals.length) return NaN;
  vals.sort(function(a, b) { return a - b; });
  var pos = (vals.length - 1) * q;
  var lo = Math.floor(pos), hi = Math.ceil(pos);
  if (lo === hi) return vals[lo];
  var t = pos - lo;
  return vals[lo] * (1 - t) + vals[hi] * t;
}

// ------------------------------------------------------------
//  READABILITY COMPOSITE WEIGHTS — user-configurable
// ------------------------------------------------------------
var READABILITY_WEIGHT_DEFAULTS = {
  // -----------------------------------------------------------------------
  // Calibrage clinique v7 — bibliothèque étendue, regroupée par familles.
  // Les poids ne sont plus bornés à [0, 1] : l'utilisateur peut entrer
  // librement des valeurs (négatives = inverse, > 1 = amplification).
  //
  //   Famille "Recognition" (positive) : capacité à identifier la lettre
  //   Famille "Phase" (positive)       : préservation de l'orientation
  //   Famille "Sharpness" (positive)   : netteté des transitions de pixel
  //   Famille "Contrast" (positive)    : amplitude / dynamique
  //   Famille "Topology" (positive)    : connectivité / nombre de composants
  //   Famille "Halo" (penalty)         : bruit autour des lettres
  //   Famille "Ghost" (penalty)        : duplication, anti-phase
  //   Famille "Asymmetry" (penalty)    : flou directionnel (astig, coma)
  //   Famille "Background" (penalty)   : pollution lointaine du fond
  // -----------------------------------------------------------------------

  // ── Recognition (positive) — DOMINANT ─────────────────────────────────
  // Contrast-invariant metrics receive most of the weight: a low-contrast
  // letter that's still SHAPE-recognisable (post-stretch) should score high.
  shapeMatch:           0.80,  // ↑ from 0.55 — contrast-invariant NCC
  letterRecog:          0.60,  // ↑ from 0.40 — multi-threshold OCR (best signal)
  topologyMatch:        0.20,  // connected-component ratio
  corr:                 0.05,  // ↓ from 0.20 — raw NCC, contrast-sensitive
  ssim:                 0.05,  // ↓ from 0.10 — contrast-sensitive

  // ── Phase / orientation (positive) ─ contrast-invariant ────────────
  gradCoherence:        0.50,  // ↑ from 0.40 — orientation preservation

  // ── Sharpness (positive) — DOWNWEIGHTED ────────────────────────────
  // These metrics measure ABSOLUTE pixel-transition magnitude, so they
  // collapse for low-contrast test images regardless of readability.
  // Keep only as small modulators.
  edgeSharpness:        0.05,  // ↓ from 0.20
  laplacianSharpness:   0.05,  // ↓ from 0.20
  midFreqEnergy:        0.05,  // ↓ from 0.15
  edge:                 0.05,  // edge retention ratio (legacy)

  // ── Contrast (positive) ────────────────────────────────────────────────
  contrast:             0.05,  // small modulator — readable low-contrast OK

  // ── Halo / smear (penalty) — v8.1 reduced weights ────────────────────
  smear:                0.25,
  bgInhomogeneity:      0.20,  // ↓ from 0.30
  strokeInhomogeneity:  0.15,  // ↓ from 0.30

  // ── Ghost / doubling (penalty) ─────────────────────────────────────────
  ghostBroad:           0.20,  // ↓ from 0.25
  ghostSharp:           0.10,

  // ── Asymmetry (penalty) ─────────────────────────────────────────────────
  anisotropyPenalty:    0.15,  // ↓ from 0.20

  // ── Background pollution (penalty) ─────────────────────────────────────
  bgFarDispersion:      0.10   // ↓ from 0.15
};

/**
 * Read the current user-selected weights from the DOM, or return defaults
 * when called outside a browser context. Values outside [-1,2] are clamped.
 */
function getReadabilityWeights() {
  var w = {};
  Object.keys(READABILITY_WEIGHT_DEFAULTS).forEach(function (k) {
    w[k] = READABILITY_WEIGHT_DEFAULTS[k];
  });
  if (typeof document === 'undefined') return w;
  function read(id, key) {
    var el = document.getElementById(id);
    if (!el) return;
    var v = parseFloat(el.value);
    if (!Number.isFinite(v)) return;
    // v7 : weights are now FREE (no clamp). User can use negative values
    // (inverse a metric), or > 1 (amplify), to explore subjective fits.
    w[key] = v;
  }
  // Recognition family
  read('cfgRW_shape',       'shapeMatch');
  read('cfgRW_letterRecog', 'letterRecog');
  read('cfgRW_topology',    'topologyMatch');
  read('cfgRW_corr',        'corr');
  read('cfgRW_ssim',        'ssim');
  // Phase
  read('cfgRW_phase',       'gradCoherence');
  // Sharpness
  read('cfgRW_edgeSharp',   'edgeSharpness');
  read('cfgRW_laplaSharp',  'laplacianSharpness');
  read('cfgRW_midFreq',     'midFreqEnergy');
  read('cfgRW_edge',        'edge');
  // Contrast
  read('cfgRW_contrast',    'contrast');
  // Halo / smear
  read('cfgRW_smear',       'smear');
  read('cfgRW_bgDisp',      'bgInhomogeneity');
  read('cfgRW_strokeDisp',  'strokeInhomogeneity');
  // Ghost
  read('cfgRW_ghostBroad',  'ghostBroad');
  read('cfgRW_ghostSharp',  'ghostSharp');
  // Asymmetry
  read('cfgRW_aniso',       'anisotropyPenalty');
  // Background pollution
  read('cfgRW_bgFar',       'bgFarDispersion');
  return w;
}

/**
 * Piecewise-sigmoid-like mapping.
 *  - Below `bad`           → 0 (completely unreadable contribution)
 *  - Above `good`          → 1 (already clinically good enough)
 *  - Between               → (t)^gamma where t = (v − bad) / (good − bad)
 * A gamma < 1 gives a diminishing-returns curve (useful for edges),
 * gamma > 1 gives a late-saturating curve.
 */
function scoreHigh01(v, bad, good, gamma, missingValue) {
  // P2 audit fix : NaN now returns 0 by default (clinical safety — a
  // missing metric should NOT artificially favour the score). The
  // optional `missingValue` parameter lets specific call sites opt in
  // to a different fallback (e.g. 0.5 for purely diagnostic indicators).
  if (!Number.isFinite(v)) {
    return Number.isFinite(missingValue) ? missingValue : 0;
  }
  if (v <= bad) return 0;
  if (v >= good) return 1;
  var t = (v - bad) / (good - bad);
  gamma = Number.isFinite(gamma) ? gamma : 1.0;
  return Math.pow(clamp01(t), gamma);
}

/** Mirror of scoreHigh01 for "lower is better" metrics (ink leakage).
 *  P2 audit fix : NaN → 0 by default (no penalty when metric absent),
 *  override via `missingValue`. */
function scoreLow01(v, good, bad, gamma, missingValue) {
  if (!Number.isFinite(v)) {
    return Number.isFinite(missingValue) ? missingValue : 0;
  }
  if (v <= good) return 0;
  if (v >= bad) return 1;
  var t = (v - good) / (bad - good);
  gamma = Number.isFinite(gamma) ? gamma : 1.0;
  return Math.pow(clamp01(t), gamma);
}

/**
 * More clinically forgiving readability score.
 *
 * It treats the components as psychometric-like sub-scores rather than
 * raw linear ratios. The aim is not to predict exact VA, but to rank
 * simulated optotype readability in a way closer to visual impression.
 *
 * Night-mode scores are not recomputed here — only letter/optotype.
 */
function applyReadabilityWeights(iq, weights) {
  if (!iq) return iq;
  // GPT4-P0.1 (round-6 GPT-5.5 audit, 2026-05-07) — apply the
  // blocked_* => NaN invariant on entry so we never recompute a finite
  // score for a cell that the upstream pipeline already rejected.
  // GPT round-6 reproduced live that calling applyReadabilityWeights()
  // directly on an iq with scoreStatus = 'blocked_observer_failed' +
  // calibrationEligible: false yielded score=84.35 (the function
  // recomputed from synthetic feature values without checking the
  // blocked status). The fallback toggle paths and iqInspector preview
  // paths both call this function directly on cached objects, so the
  // entry-point check is the right place.
  var _ssH_arw = (typeof window !== 'undefined') ? window.scoreStatusHelpers : null;
  function _enforceArwInvariant(target) {
    if (_ssH_arw && _ssH_arw.enforceBlockedScoreInvariant) {
      try { _ssH_arw.enforceBlockedScoreInvariant(target); } catch (e) {}
    } else {
      // Inline fallback when scoreStatus.js helper isn't loaded yet.
      var blocked = typeof target.scoreStatus === 'string'
                 && /^blocked_/.test(target.scoreStatus);
      if (blocked || target.calibrationEligible === false || target.metaError) {
        var F = ['score','scoreHeuristic','scoreCalibrated','R_final','Q',
                 'qualityScore','qualityScoreHeuristic','qualityScoreCalibrated',
                 'recognitionScore','lineCriterionScore'];
        for (var i = 0; i < F.length; i++) {
          if (Number.isFinite(target[F[i]])) target[F[i]] = NaN;
        }
        target._blockedInvariantApplied = true;
      }
    }
  }
  // Apply on entry — refuses to recompute on a pre-blocked iq.
  _enforceArwInvariant(iq);
  if (iq._blockedInvariantApplied) {
    // Already blocked — nothing else to do, but make sure we don't fall
    // into the night-mode early return (which would skip the invariant
    // application above on subsequent calls).
    return iq;
  }
  if (iq.mode && iq.mode === 'night') {
    // Even in night mode, apply the invariant so a blocked-night iq
    // can't carry a finite score from a previous run.
    _enforceArwInvariant(iq);
    return iq;
  }

  var w = weights || getReadabilityWeights();

  // v9.1 — adapt scoring strategy to stimulus kind. For gratings, Tumbling E
  // and Landolt C, several letter-specific penalties don't apply and would
  // erroneously drag the score down :
  //   - anisotropy : a vertical grating has all gradients horizontal by
  //     design → high anisotropy is normal, NOT a defect.
  //   - topology   : gratings have N bars (many components) → the binarised
  //     count is unstable and meaningless.
  //   - letterRecog: there's no specific letter to recognise.
  // For these stimuli we override the relevant weights to 0 and tweak the
  // sigmoid to be more generous (the "task" is just visibility).
  var kind = iq.stimulusKind || 'letters';
  var isGrating = (kind === 'grating');
  // Audit 2026-05-02 (post-audit external #8) — also recognise the new
  // ISO-conformant Landolt variants (4-AFC custom and 8-AFC ISO 8596),
  // otherwise these get the letter-style readability weights instead of
  // the orientation-style ones (topology shrinkage off, no letter prior).
  var isLandoltOrE = (kind === 'landoltC'
                  ||  kind === 'landoltC_4afc_custom'
                  ||  kind === 'landoltC_8afc_iso'
                  ||  kind === 'tumblingE');
  if (isGrating || isLandoltOrE) {
    // Clone weights, override the irrelevant ones to 0.
    var w2 = {};
    Object.keys(w).forEach(function(k) { w2[k] = w[k]; });
    if (isGrating) {
      w2.anisotropyPenalty = 0;       // expected high for gratings
      w2.topologyMatch     = 0;       // many bars → unstable
      w2.letterRecog       = 0.10 * (w.letterRecog || 0);  // mostly off
      w2.strokeInhomogeneity = 0.20 * (w.strokeInhomogeneity || 0);
      // Boost contrast & shape : grating visibility ≈ contrast preservation
      w2.contrast = Math.max(w.contrast || 0, 0.30);
      w2.shapeMatch = Math.max(w.shapeMatch || 0, 0.80);
    } else {
      // Landolt C / Tumbling E : single-letter, multi-orientation OK but
      // topology is brittle (broken stroke easily flips component count).
      w2.topologyMatch = 0.30 * (w.topologyMatch || 0);
    }
    w = w2;
  }

  // Raw metrics → perceptual sub-scores.
  // Calibrage clinique : si la lettre est lisible et les halos modérés,
  // le score doit refléter une bonne qualité fonctionnelle (≥ 70 %),
  // sans exiger une perfection optique pour atteindre 100 %.
  //
  // - bad : seuil sous lequel le score est 0 (illisible)
  // - good : seuil au-dessus duquel le score est 1 (qualité parfaite atteinte)
  // - gamma < 1 → score monte vite depuis bad (rendement croissant)
  // - gamma > 1 → score monte lentement depuis bad (rendement à seuils tardifs)
  // Seuils v3 — beaucoup plus tolérants en bas de plage.
  // corr : bad=0.03 (pratiquement aucun seuil flouré) pour qu'une lettre
  //        faiblement corrélée donne quand même un score positif.
  //        gamma=0.70 = score monte vite depuis le bas.
  // ssim : tolérant aussi (bad=0.15).
  // contrast/edge : ne doivent JAMAIS faire chuter à 0 — bad très bas (0.02)
  //        pour qu'une image low-contrast mais lisible ne soit pas pénalisée.
  // ── Recognition family (relaxed thresholds for low-contrast letters) ──
  // Faint but readable letters can have shape/recog values around 0.20-0.40
  // (the histogram stretch preserves the shape but absolute values stay low
  // when test variance is small). Map those to mid-range scores, not zero.
  var shapeScore    = scoreHigh01(iq.shapeMatch,    0.05, 0.50, 0.55);
  var recogScore    = scoreHigh01(iq.letterRecog,   0.05, 0.40, 0.50);
  var topologyScore = scoreHigh01(iq.topologyMatch, 0.30, 0.80, 0.70);
  var corrScore     = scoreHigh01(iq.corr,          0.02, 0.50, 0.65);
  var ssimScore     = scoreHigh01(iq.ssim,          0.10, 0.55, 0.55);

  // ── Phase / orientation (relaxed) ─────────────────────────────────
  var coh = Number.isFinite(iq.gradCoherence) ? (iq.gradCoherence + 1) / 2 : NaN;
  var phaseScore = scoreHigh01(coh, 0.50, 0.85, 0.50);

  // ── Sharpness / abrupt transitions (P1 — RATIOS test/ref) ─────────
  // Use ratio versions (resolution-invariant) when available; fall back
  // to absolute only as last resort. Thresholds calibrated for ratios.
  var _edgeSharpVal = Number.isFinite(iq.edgeSharpnessRatio)
    ? iq.edgeSharpnessRatio : iq.edgeSharpness;
  var _laplaSharpVal = Number.isFinite(iq.laplacianSharpnessRatio)
    ? iq.laplacianSharpnessRatio : iq.laplacianSharpness;
  var _midFreqVal = Number.isFinite(iq.midFreqEnergyRatio)
    ? iq.midFreqEnergyRatio : iq.midFreqEnergy;
  var edgeSharpScore   = scoreHigh01(_edgeSharpVal,  0.05, 0.60, 0.65);
  var laplaSharpScore  = scoreHigh01(_laplaSharpVal, 0.05, 0.60, 0.65);
  var midFreqScore     = scoreHigh01(_midFreqVal,    0.05, 0.55, 0.55);
  var edgeScore        = scoreHigh01(iq.edgeRetention, 0.02, 0.35, 0.55);

  // ── Contrast ──────────────────────────────────────────────────────
  var contrastScore = scoreHigh01(iq.strokeContrastRetention, 0.03, 0.40, 0.45);

  // ── Penalties (v8.2 — fire only for SEVERE issues) ────────────────
  // The raw thresholds are deliberately set HIGH so that mild/normal levels
  // produce ~0 penalty. Faint readable letters were being killed by the
  // accumulation of many small penalties at moderate values.
  var smearBad      = scoreLow01(iq.inkLeakage,           0.40, 0.85, 1.30);
  var bgDispBad     = scoreLow01(iq.bgInhomogeneity,      0.10, 0.30, 1.20);
  var strokeDispBad = scoreLow01(iq.strokeInhomogeneity,  0.15, 0.35, 1.10);
  var ghostBroadBad = scoreLow01(iq.ghostBroad,           0.40, 0.75, 1.40);
  var ghostSharpBad = scoreLow01(iq.ghostSharp,           0.30, 0.70, 0.90);
  // P2 audit fix : anisotropy as EXCESS over reference. Letters E/H/N
  // are naturally anisotropic ; only the excess test−ref reflects the
  // optical defect (coma, axial astigmatism). Fallback to absolute
  // index when excess is unavailable.
  var anisoBad      = Number.isFinite(iq.anisotropyExcess)
    ? scoreLow01(iq.anisotropyExcess, 0.05, 0.30, 1.20)
    : scoreLow01(iq.anisotropyIndex,  0.55, 0.90, 1.20);
  var bgFarBad      = scoreLow01(iq.bgFarDispersion,      0.05, 0.20, 1.10);

  // Positive (benefit) sum — uses raw weights (allows negative for inversion).
  var posSum =
    (w.shapeMatch         || 0) +
    (w.letterRecog        || 0) +
    (w.topologyMatch      || 0) +
    (w.corr               || 0) +
    (w.ssim               || 0) +
    (w.gradCoherence      || 0) +
    (w.edgeSharpness      || 0) +
    (w.laplacianSharpness || 0) +
    (w.midFreqEnergy      || 0) +
    (w.edge               || 0) +
    (w.contrast           || 0);

  if (!(Math.abs(posSum) > 1e-9)) posSum = 1.0;

  var benefit =
    (w.shapeMatch         || 0) * shapeScore +
    (w.letterRecog        || 0) * recogScore +
    (w.topologyMatch      || 0) * topologyScore +
    (w.corr               || 0) * corrScore +
    (w.ssim               || 0) * ssimScore +
    (w.gradCoherence      || 0) * phaseScore +
    (w.edgeSharpness      || 0) * edgeSharpScore +
    (w.laplacianSharpness || 0) * laplaSharpScore +
    (w.midFreqEnergy      || 0) * midFreqScore +
    (w.edge               || 0) * edgeScore +
    (w.contrast           || 0) * contrastScore;

  benefit /= posSum;

  // Penalty terms (subtracted from positive benefit). Raw weights — user
  // can use any value (negative = bonus, > 1 = amplification).
  var penaltySum =
            (w.smear               || 0) * smearBad
          + (w.bgInhomogeneity     || 0) * bgDispBad
          + (w.strokeInhomogeneity || 0) * strokeDispBad
          + (w.ghostBroad          || 0) * ghostBroadBad
          + (w.ghostSharp          || 0) * ghostSharpBad
          + (w.anisotropyPenalty   || 0) * anisoBad
          + (w.bgFarDispersion     || 0) * bgFarBad;

  var raw = benefit - penaltySum;
  raw = clamp01(raw);

  // -----------------------------------------------------------------------
  //   v8.1 — CHANCE-CORRECTED RECOGNITION PROBABILITY (calibrated softer)
  //
  //   Calibration target (empirical):
  //     raw = 0.30 → score ≈ 25   (clearly degraded)
  //     raw = 0.40 → score ≈ 50   (intermediate)
  //     raw = 0.55 → score ≈ 80   (readable)
  //     raw = 0.70 → score ≈ 95   (excellent)
  //
  //   Caps: SOFTENED with √(product) combination so they don't compound
  //   excessively. Individual caps have floor 0.5 and gentler slopes.
  // -----------------------------------------------------------------------
  var nLetters = (typeof iq.nLetters === 'number' && iq.nLetters > 1) ? iq.nLetters : 5;
  var p0 = 1 / nLetters;

  // Sigmoid centred on raw=0.40 (was 0.50) — readable letters typically have
  // raw 0.50–0.65 with all the fine-grained metrics, so we want them in the
  // "high score" plateau, not the steep middle.
  var z = 12 * (raw - 0.40);
  var sig = 1 / (1 + Math.exp(-z));
  var p = p0 + (1 - p0) * sig;

  // ── Caps (softer in v8.1) ────────────────────────────────────────────
  //   - capPhase: σ(8·(phaseGood-0.25)) — only severe phase chaos caps.
  //     phaseGood=0.30 → 0.60 ; 0.50 → 0.88 ; 0.70 → 0.98
  //   - capGhostSharp: exp(-0.8·ghostSharp) — gentler.
  //     ghostSharp=0.20 → 0.85 ; 0.50 → 0.67 ; 1.0 → 0.45
  //   - capTopology: floor 0.55 (was 0.30) — topology is informative but
  //     not catastrophic; small fragmentation shouldn't halve score.
  //   - capPhaseBad: exp(-1.2·phaseBad) — anti-phase still punished but
  //     less aggressively.
  var capPhase = 1.0;
  if (Number.isFinite(iq.phaseGood)) {
    capPhase = 1 / (1 + Math.exp(-8 * (iq.phaseGood - 0.25)));
  }
  var capGhostSharp = Number.isFinite(iq.ghostSharp)
    ? Math.exp(-0.8 * iq.ghostSharp)
    : 1.0;
  var capTopology = Number.isFinite(iq.topologyMatch)
    ? Math.max(0.55, iq.topologyMatch)  // floor raised 0.30 → 0.55
    : 1.0;
  var capPhaseBad = 1.0;
  if (Number.isFinite(iq.phaseBad)) {
    capPhaseBad = Math.exp(-1.2 * iq.phaseBad);
  }

  // Combine caps as √(product) — gentler than full product, but still
  // tightens when MULTIPLE caps fire simultaneously (e.g. ghost+phase).
  // Example: 4 caps at 0.85 each → product=0.52 → √ = 0.72  (was 0.52).
  var capProductRaw = capPhase * capGhostSharp * capTopology * capPhaseBad;
  var capProduct = Math.sqrt(Math.max(0, capProductRaw));

  var scoreProb = 100 * (p - p0) / (1 - p0) * capProduct;
  if (scoreProb < 0)   scoreProb = 0;
  if (scoreProb > 100) scoreProb = 100;

  // ── P0 (audit) — Recognition-driven final score ─────────────────────
  //
  // The audit's central correction : the FINAL score must be governed by
  // recognition (lineScoreKofN of per-letter probabilities), with the
  // image-space metrics acting as caps/penalties — not the inverse.
  //
  // Pipeline :
  //   1. Recognition score  ← lineScoreKofN(psPerLetter, k, nChoices)
  //                          (templateObserver) OR fallback weighted-image
  //                          score when not applicable (gratings, etc.).
  //   2. Artifact cap       ← capPhase × capGhostSharp × capPhaseBad × capTopo
  //                          (already computed above as capProduct).
  //   3. Contrast cap       ← saturating reserve over CSF threshold.
  //   4. PSF crop cap       ← exp(-3 · wideHaloOutsideCrop).
  //   5. Final score        ← recognition × all caps, clamped [0, 100].
  //
  // The legacy weighted-image score is kept as iq.scoreWeightedLegacy.
  // ──────────────────────────────────────────────────────────────────

  // chance-corrected sigmoid (legacy formula) → kept for fallback only
  var stripScoreNoCaps = 100 * sig;

  function _validProbArray(ps) {
    if (!Array.isArray(ps) || !ps.length) return false;
    for (var ii = 0; ii < ps.length; ii++) {
      var pv = ps[ii];
      if (!Number.isFinite(pv) || pv < 0 || pv > 1) return false;
    }
    return true;
  }

  // P0 fix : nDisplayed (strip length) decoupled from nChoices (AFC).
  var nDisplayed = (typeof iq.nDisplayed === 'number' && iq.nDisplayed > 0)
    ? iq.nDisplayed
    : (_validProbArray(iq.templatePsPerLetter) ? iq.templatePsPerLetter.length : 5);
  // Audit A5.5 — strict nChoices : NO silent fallback to 5. Any optotype
  // trial without a valid nChoices must fail the chance correction
  // explicitly so the upstream calibrationEligible flag picks it up.
  var nChoices   = (typeof iq.nChoices === 'number' && iq.nChoices > 1)
    ? iq.nChoices
    : NaN;
  var kLine = Number.isFinite(iq.kLine)
    ? iq.kLine
    : Math.ceil(0.6 * nDisplayed);   // ≥3/5 by default, ≥6/10 for 10-letter rows

  // Round 4.1.1 audit revert — recognitionScore reverts to the
  // INDEPENDENT line score until the correlated model is fixed to
  // preserve marginal probabilities AND apply the same correlation
  // structure to chance baseline. The current Gauss-Hermite shift
  // can yield score > 0 at pure chance, which is a real bug.
  //
  // The correlated value is still computed and exposed as
  // `iq.lineScoreCorrelated` for secondary analysis, but it does NOT
  // drive the score. To re-enable later, set SIGMA_ROW > 0 and run
  // the marginal-preserving variant.
  var SIGMA_ROW = 0.0;
  var recognitionScore;
  var recognitionSource;
  var lineScore = NaN;
  var lineScoreCorr = NaN;
  var psPerLetter;
  if (_validProbArray(iq.templatePsPerLetter)) {
    psPerLetter = iq.templatePsPerLetter;
    lineScore = lineScoreKofN(psPerLetter, kLine, nChoices);
    lineScoreCorr = (typeof correlatedLineScoreKofN === 'function')
      ? correlatedLineScoreKofN(psPerLetter, kLine, nChoices, 0.65)  // exposed only
      : lineScore;
    recognitionScore = lineScore;                                       // independent (default)
    recognitionSource = 'templateObserver-lineKofN';
  } else {
    // Audit A4.5 — the weighted-image fallback is RETAINED for preview /
    // non-optotype / debug paths but MUST NOT silently produce a score
    // for an optotype trial in calibration mode. We mark
    // calibrationEligible=false and surface a metricWarning so the row
    // is dropped from any downstream R/Q fit.
    psPerLetter = [p, p, p, p, p];
    recognitionScore = stripScoreNoCaps;
    recognitionSource = 'weighted-image-fallback';
    lineScore = (typeof lineScoreKofN === 'function')
      ? lineScoreKofN(psPerLetter, kLine, nChoices) : NaN;
    lineScoreCorr = (typeof correlatedLineScoreKofN === 'function')
      ? correlatedLineScoreKofN(psPerLetter, kLine, nChoices, 0.65) : NaN;
    // Audit A4.5 — flag : the template observer failed and we filled
    // the per-letter probabilities with the uniform strip approximation.
    // For optotype calibration this is NOT a valid R-score.
    var refKindForFlag = (iq && (iq.stimulusKind || iq.kind)) || null;
    var isOptotypeKind = (refKindForFlag === 'sloan' || refKindForFlag === 'etdrs'
                       || refKindForFlag === 'letters' || refKindForFlag === 'tumblingE'
                       || refKindForFlag === 'landoltC'
                       || refKindForFlag === 'landoltC_4afc_custom'
                       || refKindForFlag === 'landoltC_8afc_iso');
    if (isOptotypeKind) {
      iq.calibrationEligible = false;
      iq.metricWarning = (iq.metricWarning ? iq.metricWarning + ' ; ' : '')
        + 'template_observer_failed_uniform_fallback';
      // B3 (audit 2026-05-06) — set the unified scoreStatus so the matrix
      // badges, CSV provenance column and Reading-TF curve can flag the
      // observer failure with the BLOCKED_OBSERVER_FAILED marker. Without
      // this the cell shows a uniform-strip score under a calibrated
      // label, which is exactly the silent-substitution path the audit
      // wanted to eliminate.
      // GPT-P1.4 — go through the monotone helper. This is a hard
      // BLOCKED, so it would always win the severity comparison
      // anyway, but staying consistent with the helper pattern across
      // every emitter site makes future audits faster.
      var _SS_iq = (typeof window !== 'undefined' && window.SCORE_STATUS) || null;
      var _ssH_iq = (typeof window !== 'undefined') ? window.scoreStatusHelpers : null;
      if (_ssH_iq && _ssH_iq.setScoreStatusIfMoreSevere && _SS_iq) {
        _ssH_iq.setScoreStatusIfMoreSevere(iq, _SS_iq.BLOCKED_OBSERVER_FAILED);
      } else if (_SS_iq) {
        iq.scoreStatus = _SS_iq.BLOCKED_OBSERVER_FAILED;
      }
      iq.metaError = 'template_observer_failed';
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[imageQuality] template observer failed for stimulusKind="'
                   + refKindForFlag + '" — falling back to uniform strip ; '
                   + 'row marked calibrationEligible=false (audit A4.5).');
      }
    }
  }
  // Audit A4.5 — ALSO refuse to chance-correct when nChoices is missing
  // for an optotype trial. lineScoreKofN already returns NaN ; we surface
  // the failure on the iq so the row is dropped.
  if (!Number.isFinite(nChoices) || nChoices < 2) {
    var refKindForNC = (iq && (iq.stimulusKind || iq.kind)) || null;
    if (refKindForNC === 'sloan' || refKindForNC === 'etdrs'
     || refKindForNC === 'letters' || refKindForNC === 'tumblingE'
     || refKindForNC === 'landoltC' || refKindForNC === 'landoltC_4afc_custom'
     || refKindForNC === 'landoltC_8afc_iso') {
      iq.calibrationEligible = false;
      iq.metricWarning = (iq.metricWarning ? iq.metricWarning + ' ; ' : '')
        + 'missing_nChoices_for_optotype';
      // B3 (audit 2026-05-06) — when nChoices is missing for an optotype,
      // we cannot chance-correct ; mark BLOCKED_DEGENERATE so the matrix
      // UI shows "—" with the slate badge, instead of leaving an inflated
      // pre-correction score visible.
      // GPT-P1.4 — monotone helper.
      var _SS_iqNC = (typeof window !== 'undefined' && window.SCORE_STATUS) || null;
      var _ssH_iqNC = (typeof window !== 'undefined') ? window.scoreStatusHelpers : null;
      if (_ssH_iqNC && _ssH_iqNC.setScoreStatusIfMoreSevere && _SS_iqNC) {
        _ssH_iqNC.setScoreStatusIfMoreSevere(iq, _SS_iqNC.BLOCKED_DEGENERATE);
      } else if (_SS_iqNC) {
        iq.scoreStatus = _SS_iqNC.BLOCKED_DEGENERATE;
      }
      iq.metaError = 'missing_nChoices_for_optotype';
    }
  }

  // ── Artifact cap V2 (audit P0-1) ───────────────────────────────────
  // The previous artifactCap was just `capProduct` = capPhase × capGhostSharp
  // × capTopology × capPhaseBad. Several penalties were computed (smear,
  // bgDispBad, strokeDispBad, ghostBroadBad, anisoBad, bgFarBad) but only
  // entered the legacy `raw = benefit - penaltySum` (used for display
  // diagnostics), NOT the recognition-driven final score. The audit
  // rightly flagged this as the most important conceptual bug.
  //
  // V2 splits the cap into three perceptually-meaningful sub-caps and
  // composes them with sqrt(product) — softens accumulation of small
  // penalties while preserving the bite of severe ones.
  var phasePart = capPhase * capPhaseBad * capTopology;   // shape integrity
  var ghostPart = Math.exp(
        -0.8 * (Number.isFinite(iq.ghostSharp) ? iq.ghostSharp : 0)
        -1.4 * ghostBroadBad
      );                                                   // duplications
  var dispersionPart = Math.exp(
        -0.9 * smearBad
        -0.7 * bgDispBad
        -0.6 * strokeDispBad
        -0.8 * anisoBad
        -0.5 * bgFarBad
      );                                                   // diffuse halo / inhomogeneity
  var artifactCap = Math.sqrt(Math.max(0, phasePart * ghostPart * dispersionPart));
  if (artifactCap > 1) artifactCap = 1;
  if (artifactCap < 0) artifactCap = 0;

  // Margin cap : if the worst-case letter is barely distinguishable, soft
  // cap the score. Floor 0.15 (audit recommendation). Effectively a part
  // of the artifactCap family but kept separate for transparency.
  var marginCap = 1.0;
  if (Number.isFinite(iq.templateMinMargin)) {
    marginCap = 1 / (1 + Math.exp(-12 * (iq.templateMinMargin - 0.03)));
    marginCap = 0.15 + 0.85 * marginCap;
  }

  // Contrast cap : prevents an "almost invisible but stretched" image
  // from scoring high. Floor 0.10 — a totally below-threshold contrast
  // can never look readable.
  var contrastCap = 1.0;
  if (Number.isFinite(iq.absoluteStrokeContrast)
      && typeof contrastReserveSaturated === 'function') {
    var cThr = Number.isFinite(iq.contrastThreshold) ? iq.contrastThreshold : 0.04;
    var contrastReserve = contrastReserveSaturated(iq.absoluteStrokeContrast, cThr, 0.7);
    if (Number.isFinite(contrastReserve)) {
      contrastCap = 0.10 + 0.90 * contrastReserve;
    }
    // Audit round 1.4 — also expose the log-reserve as a regression feature
    iq.contrastThresholdUsed = cThr;
    iq.contrastLogReserve = (typeof contrastLogReserve === 'function')
      ? contrastLogReserve(iq.absoluteStrokeContrast, cThr)
      : NaN;
  }

  // PSF crop reliability cap : if a significant share of the PSF energy
  // sits outside the convolution crop, the image-space metrics are
  // optimistic. Penalise accordingly.
  var psfCropCap = 1.0;
  if (Number.isFinite(iq.wideHaloOutsideCrop)) {
    psfCropCap = Math.exp(-3.0 * Math.max(0, iq.wideHaloOutsideCrop));
  }

  // Final score
  var finalScore = recognitionScore * artifactCap * marginCap * contrastCap * psfCropCap;
  if (finalScore < 0)   finalScore = 0;
  if (finalScore > 100) finalScore = 100;

  iq.score              = finalScore;
  iq.scoreProb          = finalScore;        // explicit alias
  iq.loss               = 100 - finalScore;
  iq.recognitionScore   = recognitionScore;
  iq.recognitionSource  = recognitionSource;
  // Audit round 1.6 — generic name (lineScoreKofN) instead of stim-specific
  // lineScore3of5. The old name is kept as an alias only when (k=3, n=5)
  // genuinely applies, so legacy CSV consumers don't break silently.
  iq.lineScoreKofN      = lineScore;
  iq.lineCriterionK     = kLine;
  iq.lineCriterionN     = Array.isArray(psPerLetter) ? psPerLetter.length : NaN;
  iq.lineScore3of5      = (iq.lineCriterionK === 3 && iq.lineCriterionN === 5)
                          ? lineScore
                          : NaN;
  // Audit P2-§14 — independent vs correlated-letter line scores stored
  // side-by-side. lineScoreIndependent === lineScoreKofN (alias).
  // lineScoreCorrelated marginalises a shared latent shift (sigmaRow=0.65)
  // and is the value now used for recognitionScore (round 3.3 default).
  iq.lineScoreIndependent = lineScore;
  iq.lineScoreCorrelated  = lineScoreCorr;     // computed at sigmaRow=0.65, secondary
  iq.lineSigmaRow         = SIGMA_ROW;          // 0.0 = independent active
  iq.psPerLetter        = psPerLetter;
  // Round 4.1.2 audit fix — accept any 'templateObserver-*' variant
  // (e.g. -lineKofN, -lineKofN-correlated) so psSource isn't falsely
  // tagged 'uniform-strip' after the 3.3 / 4.1.1 changes.
  iq.psSource           = (typeof recognitionSource === 'string'
                            && recognitionSource.indexOf('templateObserver') === 0)
                          ? 'templateObserver' : 'uniform-strip';
  iq.scoreLinear        = 100 * raw;          // benefit/penalty pre-sigmoid
  iq.scoreWeightedLegacy = stripScoreNoCaps * artifactCap;  // old composite for debug
  iq.recognitionProb    = p;
  iq.kLine              = kLine;
  iq.artifactCap        = artifactCap;
  iq.marginCap          = marginCap;
  iq.contrastCap        = contrastCap;
  iq.psfCropCap         = psfCropCap;
  iq._weights           = w;

  // Read the global calibration toggle ONCE — used by both Q-score and
  // R-score blocks below to decide whether to expose the calibrated value.
  var calibToggleOn = false;
  try {
    calibToggleOn = window && window.calibrationTool
                 && window.calibrationTool.getCalibrationToggle
                 && window.calibrationTool.getCalibrationToggle();
  } catch (eTog) {}

  // ─────────────────────────────────────────────────────────────────
  //  Round 7.3 — Heuristic vs Calibrated mode separation
  //  (audit 2026-04-30 priority 4).
  //
  //  HEURISTIC mode :
  //    iq.scoreHeuristic = R_line × Cap_artifact × Cap_margin
  //                              × Cap_contrast × Cap_PSF
  //    Caps are explicit perceptual penalties applied multiplicatively
  //    to the line-recognition score. Defensible while the calibration
  //    JSON is too small to learn the same penalties from data.
  //
  //  CALIBRATED mode :
  //    iq.scoreCalibrated = lineScoreKofN of the model's per-letter
  //                         probabilities, where the model has LEARNED
  //                         the artefact penalties from human responses.
  //    NO additional perceptual caps are applied — that would
  //    double-penalise. Only TECHNICAL caps remain (PSF crop, optotype
  //    aliased, image invalid). Those are tracked via iq.technicalCap.
  //
  //  When the global "Calibrated" toggle is ON, iq.score := scoreCalibrated
  //  (×technicalCap.factor) ; otherwise iq.score := scoreHeuristic.
  // ─────────────────────────────────────────────────────────────────
  //
  // Build the technical cap. These reasons reflect simulation validity
  // issues, NOT perceptual penalties — they apply in BOTH modes.
  var technicalReasons = [];
  var technicalFactor = 1.0;
  if (Number.isFinite(iq.wideHaloOutsideCrop) && iq.wideHaloOutsideCrop > 0.05) {
    technicalReasons.push('psf_crop_insufficient');
    // Same exponential as the heuristic psfCropCap, since this IS a
    // simulation reliability issue, not a perceptual penalty.
    technicalFactor *= Math.exp(-3.0 * Math.max(0, iq.wideHaloOutsideCrop));
  }
  if (Number.isFinite(iq.kernelCropEnergy) && iq.kernelCropEnergy < 0.85) {
    technicalReasons.push('psf_energy_loss');
    technicalFactor *= Math.max(0.10, iq.kernelCropEnergy);
  }
  if (typeof iq.metricWarning === 'string' && iq.metricWarning) {
    if (iq.metricWarning.indexOf('tiny_optotype') === 0) {
      technicalReasons.push(iq.metricWarning);
      // Sub-Nyquist optotypes produce aliased recognition — not a
      // perceptual issue, the simulation is simply unreliable here.
      technicalFactor *= 0.5;
    } else if (iq.metricWarning.indexOf('invalid') >= 0) {
      technicalReasons.push('image_invalid');
      technicalFactor = 0.0;
    }
  }
  iq.technicalCap = {
    ok:      technicalReasons.length === 0,
    reasons: technicalReasons,
    factor:  Math.max(0, Math.min(1, technicalFactor))
  };

  // ── R-score : compute heuristic + calibrated, resolve toggle ───────
  //
  //   iq.scoreHeuristic  = always heuristic (final score with all caps)
  //   iq.scoreCalibrated = logistic regression prediction (NaN if model
  //                        absent or feature missing)
  //   iq.score           = whichever the GLOBAL toggle selects, with
  //                        technicalCap.factor applied to the calibrated
  //                        branch (perceptual caps NOT re-applied).
  iq.scoreHeuristic  = iq.score;
  iq.scoreCalibrated = NaN;
  iq.scoreSource     = 'heuristic';
  // ── UX1 + GPT-5.5 audit S1-01 (G-P0.1, 2026-05-06) ──
  // Default state before the calibration branch fires : provisional
  // HEURISTIC. CRITICAL — earlier code paths in this same function may
  // have already stamped iq.scoreStatus with a more specific BLOCKED_*
  // (e.g. BLOCKED_OBSERVER_FAILED at the template-observer-failed
  // fallback site, or BLOCKED_DEGENERATE for missing nChoices). We MUST
  // NOT overwrite those — they encode actionable failure causes that
  // the surgeon needs to see. Use setScoreStatusIfMoreSevere so that
  // HEURISTIC only "wins" if no upstream BLOCKED_* / LEGACY status is
  // already in place.
  var _SS = (typeof window !== 'undefined' && window.SCORE_STATUS) || null;
  var _ssH = (typeof window !== 'undefined') ? window.scoreStatusHelpers : null;
  if (_ssH && _ssH.setScoreStatusIfMoreSevere) {
    _ssH.setScoreStatusIfMoreSevere(iq, _SS ? _SS.HEURISTIC : 'heuristic');
  } else if (!iq.scoreStatus) {
    // Fallback when scoreStatus.js hasn't loaded yet (early bootstrap).
    iq.scoreStatus = _SS ? _SS.HEURISTIC : 'heuristic';
  }

  // GPT10-P0.1 (round-12 GPT-5.5 audit, 2026-05-08) — decouple the
  // calibrated probe from the primary R-status field. Round 12
  // reproduced live a P0/P1 hazard : in heuristic mode (toggle OFF),
  // applyReadabilityWeights() still calls predictCalibratedScore()
  // to populate iq.scoreCalibrated. That call MUTATES iq.scoreStatus
  // when the loaded model is missing/inapplicable
  // (blocked_no_model / blocked_no_per_stim_model /
  // blocked_unvalidated_optics_mode), then the final
  // enforceBlockedScoreInvariant wipes iq.scoreHeuristic to NaN —
  // even though the heuristic R was perfectly valid. A surgeon
  // toggling Heuristic could see all matrix cells disappear because
  // a stale or stimulus-specific calibration bundle was loaded.
  //
  // Fix : snapshot the primary status/metaError BEFORE the probe,
  // run the probe unchanged, then in heuristic mode RESTORE the
  // primary fields and write the calibrated-availability reason to
  // dedicated fields (`iq.calibratedScoreStatus`,
  // `iq.calibratedUnavailableReason`). This preserves the
  // diagnostic information for the surgeon while keeping the
  // primary R domain intact.
  var _preProbeStatus    = iq.scoreStatus;
  var _preProbeMetaError = iq.metaError;
  if (typeof window !== 'undefined' && window.calibrationTool
      && window.calibrationTool.predictCalibratedScore
      && window.calibrationTool.loadModel) {
    try {
      var calModel = window.calibrationTool.loadModel();
      var rHasAny = calModel && (calModel.coefs || calModel.stimModels || (calModel.globalModel && calModel.globalModel.coefs));
      if (rHasAny) {
        // GPT6-P0.2 + GPT7-P0.1 + GPT8-P0.1 (rounds 8/9/10 GPT-5.5
        // audit) — fail-closed resolution of the active optics config.
        //
        // Round 8 lookup `APP.runtimeConfig || APP.appState.cfg` was
        // wrong because the live config lives elsewhere.
        // Round 9 expanded the chain to 5 locations but still picked
        // the FIRST TRUTHY object — Round 10 reproduced that
        // `appState.cfg = {}` masks `optotype.cfg.polyEnabled = true`,
        // returning score 99.93 with a mono model on a poly sim.
        // Round 10 fix : `resolveActiveOpticsConfig` keeps only stores
        // that explicitly carry `polyEnabled` as a boolean, and fails
        // closed (poly + BLOCKED_UNVALIDATED_OPTICS_MODE) on conflict.
        try {
          var _app = (typeof window !== 'undefined') ? window.APP : null;
          var _resolveFn = (_ssH && _ssH.resolveActiveOpticsConfig)
            || (typeof scoreStatusHelpers !== 'undefined'
                && scoreStatusHelpers.resolveActiveOpticsConfig);
          if (_resolveFn) {
            var _resolved = _resolveFn(_app);
            if (_resolved && _resolved.polyEnabled !== null) {
              iq.polyEnabled = !!_resolved.polyEnabled;
              iq.opticsMode  = _resolved.polyEnabled ? 'poly' : 'mono_543nm';
              if (_resolved.conflict) {
                iq.metaError = 'conflicting_polyEnabled_config';
                if (_ssH && _ssH.setScoreStatusIfMoreSevere && _SS
                    && _SS.BLOCKED_UNVALIDATED_OPTICS_MODE) {
                  _ssH.setScoreStatusIfMoreSevere(iq,
                    _SS.BLOCKED_UNVALIDATED_OPTICS_MODE);
                }
              }
            }
          } else {
            // scoreStatus.js helper not loaded — emergency fallback:
            // fail-closed on ANY explicit polyEnabled in the chain.
            var _appSt  = _app && _app.appState;
            var _stores = [
              _app && _app.runtimeConfig,
              _appSt && _appSt.cfg,
              _appSt && _appSt.optotype  && _appSt.optotype.cfg,
              _appSt && _appSt.tf        && _appSt.tf.cfg,
              _appSt && _appSt.psfMatrix && _appSt.psfMatrix.cfg
            ].filter(function (c) { return c && typeof c.polyEnabled === 'boolean'; });
            if (_stores.length) {
              var _anyPoly = _stores.some(function (c) { return c.polyEnabled === true; });
              iq.polyEnabled = _anyPoly;
              iq.opticsMode  = _anyPoly ? 'poly' : 'mono_543nm';
            }
          }
        } catch (e) { /* non-fatal */ }
        // 2026-05-10 (Phase RQ-H) — Pass allowGlobalFallback=true so cells
        // without a stimulus-specific per-stim model still get a calibrated
        // value from the global model. Otherwise the strict default refuses
        // and the matrix silently falls back to heuristic everywhere.
        // The caller (matrix UI) is responsible for surfacing the fallback
        // status via iq._calibratedFallback when needed.
        var calScore = window.calibrationTool.predictCalibratedScore(iq, calModel,
          { allowGlobalFallback: true });
        if (Number.isFinite(calScore)) {
          iq.scoreCalibrated  = calScore;
          iq.scoreModelDate   = calModel.fittedAt;
          iq.scoreModelN      = calModel.n || (calModel.globalModel ? calModel.globalModel.n : null);
        }
      }
    } catch (e) { /* fall through */ }
  }

  // GPT10-P0.1 (round-12 GPT-5.5 audit, 2026-05-08) — heuristic-mode
  // restore. When the calibration toggle is OFF, the probe above
  // must NOT pollute the primary R-status with calibrated-only
  // failure modes. Move any blocked_* / metaError written by the
  // probe to dedicated calibrated-availability fields and restore
  // the pre-probe primary state.
  //
  // We test for blocked_* statuses set by the probe (i.e. statuses
  // that did not exist before the probe AND are calibrated-domain
  // codes). Other blocked_* (BLOCKED_OBSERVER_FAILED,
  // BLOCKED_PSF_PARTIAL_COVERAGE, etc.) come from the upstream
  // observer / PSF and are legitimate primary blocks regardless
  // of mode.
  if (!calibToggleOn) {
    var _CAL_ONLY_BLOCKED = /^(blocked_no_model|blocked_no_per_stim_model|blocked_unvalidated_optics_mode|blocked_calibration_disabled)$/;
    var _curStatus = iq.scoreStatus;
    if (typeof _curStatus === 'string'
        && _CAL_ONLY_BLOCKED.test(_curStatus)
        && _curStatus !== _preProbeStatus) {
      iq.calibratedScoreStatus       = _curStatus;
      iq.calibratedUnavailableReason = _curStatus;
      iq.scoreStatus = (typeof _preProbeStatus === 'string')
        ? _preProbeStatus
        : (_SS ? _SS.HEURISTIC : 'heuristic');
    }
    // The conflict-detection branch may have written
    // metaError='conflicting_polyEnabled_config'. That's a
    // calibrated-domain concern when the toggle is off — preserve
    // the diagnostic but don't let it block the heuristic primary.
    if (iq.metaError && iq.metaError !== _preProbeMetaError) {
      iq.calibratedMetaError = iq.metaError;
      iq.metaError = _preProbeMetaError;
    }
  }

  if (calibToggleOn) {
    if (Number.isFinite(iq.scoreCalibrated)) {
      // Round 7.3.A — Apply ONLY technical caps to the calibrated branch.
      // Perceptual artefacts are already learned by the model ; reapplying
      // contrastCap / artifactCap / marginCap would double-penalise.
      var calFinal = iq.scoreCalibrated * iq.technicalCap.factor;
      if (calFinal < 0)   calFinal = 0;
      if (calFinal > 100) calFinal = 100;
      iq.score       = calFinal;
      iq.scoreSource = iq.technicalCap.ok ? 'calibrated'
                                          : 'calibrated+technicalCap';
      // GPT8-P1.1 + GPT15-P1.3 (rounds 10/17 GPT-5.5 audit) —
      // clean→clean transition with technicalCap-aware status.
      // Round 17 flagged that `setCleanScoreStatus(iq, CALIBRATED)`
      // unconditionally hid the technicalCap signal in the badge :
      // a cell could carry `scoreSource='calibrated+technicalCap'`
      // but `scoreStatus='calibrated'`, so the matrix UI showed a
      // plain calibrated badge for a technically-capped score. The
      // fix : pick the status based on `iq.technicalCap.ok`. The
      // new `CALIBRATED_TECHNICAL_CAP` enum (severity 5, between
      // CALIBRATED=0 and HEURISTIC=10) tells the surgeon a
      // technical penalty was applied while keeping the score
      // calibrated.
      var _calStatus =
        (iq.technicalCap && iq.technicalCap.ok === false
         && _SS && _SS.CALIBRATED_TECHNICAL_CAP)
          ? _SS.CALIBRATED_TECHNICAL_CAP
          : (_SS ? _SS.CALIBRATED : 'calibrated');
      if (_ssH && _ssH.setCleanScoreStatus) {
        _ssH.setCleanScoreStatus(iq, _calStatus);
      } else if (_ssH && _ssH.setScoreStatusIfMoreSevere) {
        _ssH.setScoreStatusIfMoreSevere(iq, _calStatus);
      } else if (!_SS || iq.scoreStatus !== _SS.CALIBRATED_GLOBAL_FALLBACK) {
        iq.scoreStatus = _calStatus;
      }
    } else {
      // 2026-05-10 (Phase RQ-B) + 2026-05-11 (Phase RQ-O — audit Round 15
      // P1-05) — AUTOMATIC HEURISTIC FALLBACK with PROPER TAXONOMY.
      //
      // When the user keeps the Calibrated toggle ON but no model is
      // available for this cell (no fitted globalModel, no per-stim
      // model, optics mode not validated, etc.), iq.score falls back to
      // iq.scoreHeuristic and iq.scoreStatus becomes a NON-BLOCKED
      // status : CALIBRATED_UNAVAILABLE_HEURISTIC_FALLBACK. Severity
      // 25 — between HEURISTIC (10) and the fallback tier.
      //
      // Audit Round 15 P1-05 reproduced live that the previous
      // BLOCKED_CALIBRATED_UNAVAILABLE status was a CONTRACT VIOLATION :
      // by taxonomy `blocked_*` means score MUST be NaN, but the cell
      // was carrying a finite heuristic score. This contradicted the
      // taxonomy and made `getFinalRScore()` return NaN while the badge
      // displayed the heuristic number. Now the status string itself
      // does not start with `blocked_`, so the taxonomy is internally
      // consistent.
      var _scoreHeur = Number.isFinite(iq.scoreHeuristic) ? iq.scoreHeuristic : NaN;
      iq.score       = _scoreHeur;
      iq.scoreSource = Number.isFinite(_scoreHeur)
        ? 'calibrated_unavailable_fallback_heuristic'
        : 'calibrated_unavailable';
      // F-P1.3 (Opus follow-up S2.1, 2026-05-06) — same severity-helper
      // approach as the calibrated branch above. The legacy explicit
      // list missed BLOCKED_TIMEOUT (severity 75), BLOCKED_OBSERVER_MISSING_PATH
      // (severity 78), and BLOCKED_PARTIAL_COVERAGE — so any cell that
      // hit one of those upstream would be silently downgraded to the
      // generic BLOCKED_CALIBRATED_UNAVAILABLE (severity 70). The helper
      // automatically preserves any status with severity ≥ 70.
      // 2026-05-11 (Phase RQ-P0-01 — audit Round 16 P0-01) — STATUS DOWNGRADE.
      //
      // When heuristic fallback IS available (_scoreHeur finite), we want
      // the non-blocked status CALIBRATED_UNAVAILABLE_HEURISTIC_FALLBACK
      // to win — including overriding a `blocked_*` stamped earlier by
      // predictCalibratedScore (e.g. BLOCKED_NO_PER_STIM_MODEL). We CANNOT
      // use setScoreStatusIfMoreSevere here because the new status has
      // severity 25, while blocked_* statuses have severity ≥ 60 and would
      // keep winning — leaving the iq in a contradictory state (finite
      // iq.score under a blocked_* status, which the strict invariant
      // would then nullify at exit).
      //
      // We must therefore DIRECTLY override, but only for the calibrated-
      // domain blocked statuses. Real upstream blocks (observer_failed,
      // psf_partial_coverage, timeout, …) MUST be preserved — they signal
      // a problem that invalidates ANY score, heuristic or calibrated.
      //
      // When heuristic IS NOT available (NaN), we honour the blocked
      // status and let the invariant nullify everything.
      var _CAL_DOMAIN_BLOCKED_RE = /^(blocked_no_model|blocked_no_per_stim_model|blocked_unvalidated_optics_mode|blocked_calibration_disabled|blocked_calibrated_unavailable)$/;
      var _curIsCalDomainBlocked = (typeof iq.scoreStatus === 'string')
                                && _CAL_DOMAIN_BLOCKED_RE.test(iq.scoreStatus);
      if (Number.isFinite(_scoreHeur) && _SS && _SS.CALIBRATED_UNAVAILABLE_HEURISTIC_FALLBACK) {
        // Fallback succeeded. Override the calibrated-domain blocked status
        // (if any) with the non-blocked fallback status. Do NOT override
        // real upstream blocks.
        if (!iq.scoreStatus || _curIsCalDomainBlocked
            || iq.scoreStatus === _SS.HEURISTIC
            || iq.scoreStatus === _SS.CALIBRATED
            || iq.scoreStatus === _SS.CALIBRATED_GLOBAL_FALLBACK) {
          iq.scoreStatus = _SS.CALIBRATED_UNAVAILABLE_HEURISTIC_FALLBACK;
        }
        // else: a real upstream block is in place — keep it; the strict
        // invariant will nullify iq.score (set above) at function exit,
        // which is the correct behaviour for a real failure.
      } else {
        // True failure (heuristic also NaN). Honour the blocked status.
        var _newStatus = _SS ? _SS.BLOCKED_CALIBRATED_UNAVAILABLE : 'blocked_calibrated_unavailable';
        if (_ssH && _ssH.setScoreStatusIfMoreSevere) {
          _ssH.setScoreStatusIfMoreSevere(iq, _newStatus);
        } else if (_SS && (iq.scoreStatus === _SS.BLOCKED_NO_PER_STIM_MODEL
                 || iq.scoreStatus === _SS.BLOCKED_NO_MODEL
                 || iq.scoreStatus === _SS.BLOCKED_DEGENERATE
                 || iq.scoreStatus === _SS.BLOCKED_OBSERVER_FAILED
                 || iq.scoreStatus === _SS.BLOCKED_RENDERER_MISMATCH
                 || iq.scoreStatus === _SS.BLOCKED_TIMEOUT
                 || iq.scoreStatus === _SS.BLOCKED_OBSERVER_MISSING_PATH
                 || iq.scoreStatus === _SS.BLOCKED_PARTIAL_COVERAGE)) {
          // keep more-specific blocking reason (helper unavailable)
        } else {
          iq.scoreStatus = _newStatus;
        }
      }
    }
  }

  // ── Q-score : analytic for both branches (round 2.1 + 4.2.4) ──────
  //
  //   Q_heur = R_heur × C_Q_heur
  //   Q_cal  = R_cal  × C_Q_cal   where C_Q_cal = predictQualityFactor(iq, qModel)
  //
  //   Both have Q ≤ R by construction (factors ∈ [0, 1]).
  //
  //   Round 4.2.4 audit fix — C_Q_heur is no longer a raw edgeRetention
  //   multiplier. Plugging edgeRetention directly crushed Q whenever
  //   the cell had any blur (often edgeRet ≈ 0.05–0.20 in real cells).
  //   Replaced with a softened transform :
  //       C_Q = 0.25 + 0.75 · edgeRetention^0.7
  //   so that : edgeRet=1 → C_Q=1.0, edgeRet=0.5 → C_Q≈0.71,
  //             edgeRet=0.1 → C_Q≈0.41, edgeRet=0 → C_Q=0.25 (floor).
  //   Keeps Q ≤ R while remaining clinically usable when sharpness drops.
  //
  //   marginCap is volontairement EXCLU (audit P1-§6) : une mauvaise
  //   marge est un problème de reconnaissance, pas de qualité perceptuelle.
  var sharpnessCap = Number.isFinite(iq.edgeRetention)
    ? Math.max(0, Math.min(1, iq.edgeRetention))
    : 1.0;
  iq.sharpnessCap = sharpnessCap;

  // Round 4.2.4 — softened heuristic quality factor
  var qFactorHeur = 0.25 + 0.75 * Math.pow(sharpnessCap, 0.7);
  if (qFactorHeur < 0) qFactorHeur = 0;
  if (qFactorHeur > 1) qFactorHeur = 1;
  iq.qualityFactorHeuristic = qFactorHeur;

  // Heuristic Q-score : R_heur × C_Q_heur
  // Audit 2026-05-06 (S1.7 — Opus software audit) — propagate NaN.
  // Previous : when scoreHeuristic was NaN, qScoreHeur = 0 × factor = 0.
  // The surgeon would see Q = 0 ("quality is zero") instead of "quality
  // could not be computed". The Reading TF Q chart could show a flat
  // zero band in degraded-matching regions, indistinguishable from a
  // genuine "image is unreadable" signal.
  // New : if scoreHeuristic is NaN, Q_heuristic is NaN — consumer must
  // handle.
  var qScoreHeur;
  if (Number.isFinite(iq.scoreHeuristic)) {
    qScoreHeur = iq.scoreHeuristic * qFactorHeur;
    if (qScoreHeur < 0)   qScoreHeur = 0;
    if (qScoreHeur > 100) qScoreHeur = 100;
  } else {
    qScoreHeur = NaN;
  }
  iq.qualityScoreHeuristic = qScoreHeur;
  iq.qualityScoreCalibrated = NaN;
  iq.qualityScoreSource = 'heuristic';
  iq.qualityFactorCalibrated = NaN;       // C_Q stored separately for diagnostics

  // Calibrated Q-score : R_cal × C_Q
  if (typeof window !== 'undefined' && window.calibrationTool
      && window.calibrationTool.predictQualityScore
      && window.calibrationTool.loadQualityModel) {
    try {
      var qModel = window.calibrationTool.loadQualityModel();
      var qHasAny = qModel && (qModel.coefs || qModel.stimModels || (qModel.globalModel && qModel.globalModel.coefs));
      if (qHasAny) {
        // Capture C_Q for diagnostics (independent of R)
        if (window.calibrationTool.predictQualityFactor) {
          var cQ = window.calibrationTool.predictQualityFactor(iq, qModel);
          if (Number.isFinite(cQ)) iq.qualityFactorCalibrated = cQ;
        }
        // Q_cal = R_cal × C_Q (predictQualityScore picks R_cal automatically
        // from iq.scoreCalibrated which is now set above)
        var qCal = window.calibrationTool.predictQualityScore(iq, qModel);
        if (Number.isFinite(qCal)) {
          iq.qualityScoreCalibrated = qCal;
          iq.qualityScoreModelDate  = qModel.fittedAt;
          iq.qualityScoreModelN     = qModel.n || (qModel.globalModel ? qModel.globalModel.n : null);
        }
      }
    } catch (e) { /* fall through */ }
  }

  if (calibToggleOn && Number.isFinite(iq.qualityScoreCalibrated)) {
    iq.qualityScore       = iq.qualityScoreCalibrated;
    iq.qualityScoreSource = 'calibrated';
  } else {
    iq.qualityScore = qScoreHeur;
  }

  // ─────────────────────────────────────────────────────────────────
  //  Round 7.1.B — Semantic aliases on iq for audit clarity.
  //
  //  Following the auditor's revised verdict (2026-04-30, priority 1):
  //  expose explicit names for R_raw / R_final / cQ / Q so external
  //  reviewers + plot consumers can read them without having to know
  //  the internal field provenance. NOT a rename — these are aliases
  //  that point to the same numbers ; the original fields stay too.
  //
  //    R_raw    = chance-aware line score BEFORE caps
  //               (= iq.lineScoreKofN, on a 0..100 scale)
  //    R_final  = R that the rest of the pipeline / chart uses
  //               (= iq.scoreCalibrated when calibrated toggle is on,
  //                  else iq.scoreHeuristic)
  //    cQ       = quality FACTOR ∈ [0..1] (Q-model output, conditional
  //               on R), as defined by Q = R × cQ
  //               (= iq.qualityFactorCalibrated when available, else
  //                  iq.qualityFactorHeuristic)
  //    Q        = final quality SCORE on 0..100 = R × cQ
  //               (= iq.qualityScore, already computed above)
  // ─────────────────────────────────────────────────────────────────
  iq.R_raw   = iq.lineScoreKofN;
  // Audit 2bis-B.2 — R_final must be POST technicalCap. The previous
  // implementation aliased iq.scoreCalibrated (pre-cap) which broke the
  // contract that "R_final is what the rest of the pipeline uses",
  // since iq.score is set to (scoreCalibrated × technicalCap.factor) at
  // line 1825. The two diverged whenever technicalCap.factor < 1
  // (PSF crop too tight, aliased optotype, energy issue), and the
  // invariant Q ≤ R_final could be violated. Aliasing R_final on iq.score
  // restores consistency : iq.score already contains the post-cap value
  // (calFinal in the calibrated branch, finalScore in the heuristic
  // branch).
  iq.R_final = iq.score;

  // GPT11-P0.1 (round-13 GPT-5.5 audit, 2026-05-08) — Q-invariant.
  // When iq.qScoreStatus is blocked_*, the calibrated Q domain is
  // not applicable, so cQ MUST NOT be picked from
  // iq.qualityFactorCalibrated even if it happens to be finite. We
  // wipe the calibrated Q diagnostics here AND fall back to the
  // heuristic Q-factor with an explicit `qScoreFallback` tag so
  // downstream displays can label the fallback rather than show a
  // contradictory finite Q with a blocked status.
  var _qBlocked = (typeof iq.qScoreStatus === 'string'
                   && /^blocked_/.test(iq.qScoreStatus));
  if (_qBlocked) {
    iq.qualityFactorCalibrated = NaN;
    iq.qualityScoreCalibrated  = NaN;
    if (Number.isFinite(iq.qualityFactorHeuristic)) {
      iq.qScoreFallback = 'heuristic_quality_factor';
    }
  }
  iq.cQ      = (calibToggleOn && !_qBlocked && Number.isFinite(iq.qualityFactorCalibrated))
                 ? iq.qualityFactorCalibrated
                 : iq.qualityFactorHeuristic;
  // Audit N.3 — Q is now STRICTLY computed as R_final × cQ.
  // Previously iq.Q was aliased on iq.qualityScore, which itself came
  // from a Q-model trained on scoreCalibrated (pre-technicalCap). With
  // technicalCap.factor < 1, that broke Q ≤ R_final.
  //
  // From this build forward, the invariant Q ∈ [0, R_final] is enforced
  // as a hard contract. iq.qualityScore is preserved as
  // iq.qualityScoreUncapped for the auditor, so the divergence between
  // the legacy Q-model output and the post-cap value can be diagnosed.
  iq.qualityScoreUncapped = iq.qualityScore;   // legacy Q (pre-cap), kept for diagnostics
  if (Number.isFinite(iq.R_final) && Number.isFinite(iq.cQ)) {
    var cQ_clipped = Math.max(0, Math.min(1, iq.cQ));   // safety clip
    iq.Q = iq.R_final * cQ_clipped;
  } else {
    iq.Q = NaN;
  }
  // Bookkeeping — surface the residual divergence so the auditor can
  // see how much technicalCap was eating, and so a future Q-model
  // recalibration on R_final can be quantified.
  if (Number.isFinite(iq.qualityScoreUncapped)
      && Number.isFinite(iq.Q)
      && iq.qualityScoreUncapped > iq.Q + 1e-6) {
    iq.Q_capped_by = iq.qualityScoreUncapped - iq.Q;
  } else {
    iq.Q_capped_by = 0;
  }

  if (iq._subscores) {
    iq._subscores.marginCap   = marginCap;
    iq._subscores.contrastCap = contrastCap;
    iq._subscores.psfCropCap  = psfCropCap;
  }

  if (Number.isFinite(iq.logmar)) {
    iq.acuity = (typeof acuityFeatures === 'function')
      ? acuityFeatures(iq.logmar)
      : null;
  }

  // ── Clinical constraint : Q ≤ R (round 2.1 — fully analytic) ─────
  //
  //   Both branches now satisfy Q ≤ R by construction :
  //
  //     • Heuristic   : Q_heur = R_heur × sharpnessCap   (sharpnessCap ∈ [0,1])
  //     • Calibrated  : Q_cal  = R_cal  × C_Q            (C_Q ∈ [0,1])
  //
  //   No post-hoc Math.min() compensating barrier needed. The previous
  //   cap on the calibrated branch is removed — the Q-model is now
  //   trained as a quality FACTOR ∈ [0,1] which is multiplied by R.
  //   See predictQualityFactor / predictQualityScore in calibrationTool.

  iq._subscores = {
    shapeScore: shapeScore,
    recogScore: recogScore,
    topologyScore: topologyScore,
    phaseScore: phaseScore,
    edgeSharpScore: edgeSharpScore,
    laplaSharpScore: laplaSharpScore,
    midFreqScore: midFreqScore,
    corrScore: corrScore,
    ssimScore: ssimScore,
    contrastScore: contrastScore,
    edgeScore: edgeScore,
    smearBad: smearBad,
    ghostBroadBad: ghostBroadBad,
    ghostSharpBad: ghostSharpBad,
    bgDispBad: bgDispBad,
    strokeDispBad: strokeDispBad,
    anisoBad: anisoBad,
    bgFarBad: bgFarBad,
    rawBenefit: benefit,
    rawPenalty: penaltySum,
    raw: raw,
    capPhase: capPhase,
    capGhostSharp: capGhostSharp,
    capTopology: capTopology,
    capPhaseBad: capPhaseBad,
    capProduct: capProduct
  };

  // GPT4-P0.1 (round-6) — final invariant check. Even though the entry
  // check above caught any pre-blocked iq, downstream code in this
  // function may have flipped iq.scoreStatus to BLOCKED_* for a fresh
  // reason (template-observer fallback, missing nChoices, etc.). This
  // final pass guarantees the contract `blocked_* => NaN` is true at
  // function exit for ALL paths.
  _enforceArwInvariant(iq);
  return iq;
}

/**
 * Convert a visual angle (arcmin) to a preview-image pixel distance.
 * Uses the same arcmin→mm→pixel conversion as renderOptotypeStrip,
 * so that halo / starburst / glare analysis windows are expressed in
 * an eye-independent unit.
 * Returns `fallbackPx` when dxRetMm / fEyeMm are missing.
 */
function arcminToPreviewPx(arcmin, dxRetMm, fEyeMm, fallbackPx) {
  if (
    Number.isFinite(arcmin) &&
    Number.isFinite(dxRetMm) && dxRetMm > 0 &&
    Number.isFinite(fEyeMm) && fEyeMm > 0
  ) {
    var mm = fEyeMm * Math.tan((arcmin / 60.0) * Math.PI / 180.0);
    var px = mm / dxRetMm;
    if (Number.isFinite(px) && px > 0) return px;
  }
  return Number.isFinite(fallbackPx) ? fallbackPx : 32;
}

