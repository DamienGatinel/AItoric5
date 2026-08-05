// src/metrics/roi.js
//
// Extrait de src/app-monolith.js sans modification de code.
// 10 fonctions, refs APP=0, DOM=2.
//
// Liste : clampRectROI, meanRect, expandRectROI, meanRectRing, computeRoiVisibilityRetention, computeConvolvedImageQuality, formatImageQualityShort, formatImageQualityTooltip, appendPreviewMetricBadge, computePreviewImageQualityFromPSF

// ============================================================
//  ROI HELPERS — rectangular regions of interest on stimulus images
// ------------------------------------------------------------
//  Used by per-task metrics on scenes that carry explicit ROIs
//  (e.g. nightDriving: sign, pedestrian, central headlights).
//
//  All helpers accept ROIs in {x0,y0,x1,y1} form with pixel coords;
//  the "ring" helpers expand the ROI by padPx to sample the local
//  background immediately surrounding the target.
// ============================================================

function clampRectROI(roi, w, h) {
  if (!roi) return null;
  var x0 = Math.max(0, Math.min(w - 1, Math.round(roi.x0)));
  var y0 = Math.max(0, Math.min(h - 1, Math.round(roi.y0)));
  var x1 = Math.max(0, Math.min(w,     Math.round(roi.x1)));
  var y1 = Math.max(0, Math.min(h,     Math.round(roi.y1)));
  if (x1 <= x0 || y1 <= y0) return null;
  return { x0: x0, y0: y0, x1: x1, y1: y1 };
}

function meanRect(arr, w, h, roi) {
  roi = clampRectROI(roi, w, h);
  if (!roi) return NaN;
  var s = 0, n = 0;
  for (var y = roi.y0; y < roi.y1; y++) {
    for (var x = roi.x0; x < roi.x1; x++) {
      var v = arr[y * w + x];
      if (Number.isFinite(v)) { s += v; n++; }
    }
  }
  return n ? s / n : NaN;
}

function expandRectROI(roi, w, h, padPx) {
  roi = clampRectROI(roi, w, h);
  if (!roi) return null;
  padPx = Math.max(1, Math.round(padPx || 8));
  return {
    x0: Math.max(0, roi.x0 - padPx),
    y0: Math.max(0, roi.y0 - padPx),
    x1: Math.min(w, roi.x1 + padPx),
    y1: Math.min(h, roi.y1 + padPx)
  };
}

function meanRectRing(arr, w, h, roi, padPx) {
  var inner = clampRectROI(roi, w, h);
  var outer = expandRectROI(roi, w, h, padPx);
  if (!inner || !outer) return NaN;

  var s = 0, n = 0;
  for (var y = outer.y0; y < outer.y1; y++) {
    for (var x = outer.x0; x < outer.x1; x++) {
      if (x >= inner.x0 && x < inner.x1 && y >= inner.y0 && y < inner.y1) continue;
      var v = arr[y * w + x];
      if (Number.isFinite(v)) { s += v; n++; }
    }
  }
  return n ? s / n : NaN;
}

/**
 * Visibility retention for a single ROI: local contrast ratio
 * (target − surround) in the convolved image divided by the same
 * contrast in the reference image. Clamped to [0, 1].
 *
 * 1.0  → contrast preserved (task performance unchanged)
 * 0.0  → target indistinguishable from its immediate background
 * NaN  → undefined (e.g. ROI lies outside the image)
 */
function computeRoiVisibilityRetention(ref, test, w, h, roi, padPx) {
  var refTarget  = meanRect(ref,  w, h, roi);
  var refBg      = meanRectRing(ref,  w, h, roi, padPx);
  var testTarget = meanRect(test, w, h, roi);
  var testBg     = meanRectRing(test, w, h, roi, padPx);

  var refContrast  = refTarget  - refBg;
  var testContrast = testTarget - testBg;

  return {
    refTarget: refTarget,
    refBg: refBg,
    testTarget: testTarget,
    testBg: testBg,
    refContrast: refContrast,
    testContrast: testContrast,
    retention: (Number.isFinite(refContrast) && Math.abs(refContrast) > 1e-9)
      ? clamp01(testContrast / refContrast)
      : NaN
  };
}

/**
 * Computes objective image-space degradation metrics.
 *
 * @param {{data:Float64Array, w:number, h:number}} reference  - linear stimulus
 * @param {{data:Float64Array, w:number, h:number}} convolved  - linear convolved image
 * @param {string} mode - 'letters' (dark strokes on light bg) or 'night' (bright sources on dark bg)
 * @returns {object|null}
 */
function computeConvolvedImageQuality(reference, convolved, mode) {
  // G-P1.6 (GPT-5.5 audit 2026-05-06) — return a structured "blocked iq"
  // object instead of bare `null` when inputs are invalid. Callers can
  // then surface a specific reason in the UI badge instead of a silent
  // disappearing cell. The shape mirrors the normal iq just enough that
  // _matrixIQBadgeValue, deriveFromIq and the CSV exporter all work.
  var _SS_roiTop = (typeof window !== 'undefined' && window.SCORE_STATUS) || null;
  function _blockedIq(reasonTag, statusKey) {
    return {
      score:                NaN,
      scoreSource:          'unavailable',
      scoreStatus:          (_SS_roiTop && statusKey && _SS_roiTop[statusKey]) || 'blocked_degenerate',
      calibrationEligible:  false,
      mode:                 'unknown',
      reason:               reasonTag,
      metaError:            reasonTag
    };
  }
  if (!reference || !convolved || !reference.data || !convolved.data) {
    return _blockedIq('missing_reference_or_convolved_data', 'BLOCKED_DEGENERATE');
  }
  if (reference.w !== convolved.w || reference.h !== convolved.h) {
    return _blockedIq('reference_convolved_size_mismatch', 'BLOCKED_DEGENERATE');
  }

  // F-P1.2 (Opus follow-up S1.1 layer B, 2026-05-06) — block cells whose
  // PSF was computed on a NaN-corrupted sub-aperture. The threshold of
  // 5 % matches the Opus recommendation : below 5 % is acceptable
  // numerical noise (a single edge cell), above 5 % means the cornea
  // export is genuinely partial and the surgeon must NOT see a number.
  // The `_psfNanRatio` is propagated from psfFromWavefront via
  // convolvePreviewStimulus (extendedOptotypes.js).
  var PSF_NAN_RATIO_BLOCK_THRESHOLD = 0.05;
  if (convolved && Number.isFinite(convolved._psfNanRatio)
      && convolved._psfNanRatio > PSF_NAN_RATIO_BLOCK_THRESHOLD) {
    var blocked = _blockedIq('psf_partial_nan_coverage', 'BLOCKED_PSF_PARTIAL_COVERAGE');
    blocked.psfNanRatio = convolved._psfNanRatio;
    blocked.psfNNaN     = convolved._psfNNaN || 0;
    blocked.psfNMask    = convolved._psfNMask || 0;
    return blocked;
  }

  // Audit P1-perf (2026-05-02 evening) — instrumentation for performance
  // monitoring. The auditor flagged that line stimuli (EHONC / ETDRS) were
  // blocking the pipeline. We now record :
  //   - iq.metricComputeMs       : total time in this function
  //   - iq.templateObserverMs    : template observer subroutine
  //   - iq.imageQualityMs        : ghost / halo / dispersion metrics
  //   - iq.metricPerformanceWarning : true if total > IQ_PERF_WARN_MS
  // Calibration session can use these to flag slow trials and to tune
  // the dilation radius if needed.
  var _iqStartMs = (typeof performance !== 'undefined' && performance.now)
    ? performance.now()
    : (Date.now ? Date.now() : 0);
  var IQ_PERF_WARN_MS = 1500;   // pilot-grade ceiling per trial

  var ref  = reference.data;
  var test = convolved.data;
  var w = reference.w, h = reference.h;

  // Audit N.1 — strict read of stimulusKind from the reference object.
  // The previous implementation defaulted `mode` to 'letters' when
  // missing, which silently mis-scored sloan/etdrs/tumblingE/landoltC
  // trials as if they were 5-AFC EHONC. We now :
  //   1. Prefer reference.stimulusKind (or .kind) when deriving mode.
  //   2. Surface a non-eligible iq when neither a reference kind nor an
  //      explicit mode is provided — never silently fall through to
  //      'letters'.
  var refKind = reference.stimulusKind || reference.kind || null;
  if (!mode) {
    if (!refKind) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[computeConvolvedImageQuality] missing stimulusKind AND mode — '
                   + 'returning iq with calibrationEligible=false (audit N.1).');
      }
      // B3 (audit 2026-05-06) — propagate the BLOCKED status onto the new
      // unified enum so the UX2 matrix badges can render "—" with a slate
      // tone instead of disappearing silently. The legacy `reason` field
      // is preserved for any caller still reading it.
      var _SS_roi = (typeof window !== 'undefined' && window.SCORE_STATUS) || null;
      return {
        mode: 'unknown',
        score: NaN,
        calibrationEligible: false,
        reason: 'missing_stimulusKind_and_mode',
        scoreStatus: _SS_roi ? _SS_roi.BLOCKED_DEGENERATE : 'blocked_degenerate',
        metaError: 'missing_stimulusKind_and_mode'
      };
    }
    mode = (refKind === 'night' || refKind === 'nightDriving') ? 'night' : 'letters';
  }

  // PSF-crop accounting: energy that was captured by the cropped kernel vs.
  // lost beyond it (wide-halo "skirt"). Reported in the tooltip so users can
  // tell when kernel renormalisation may be hiding a wide residual halo.
  var kernelCropEnergy = Number.isFinite(convolved.kernelEnergy)
    ? convolved.kernelEnergy
    : NaN;
  var wideHaloOutsideCrop = Number.isFinite(kernelCropEnergy)
    ? Math.max(0, 1 - kernelCropEnergy)
    : NaN;

  // Signed/neural PSF honesty flag. Image-space metrics were designed
  // for physical (positive) PSFs. With a band-pass visual / neural PSF,
  // some sub-metrics clamp negatives later in the pipeline, so the
  // composite scores become exploratory rather than quantitative.
  // Optical VSOTF / MTFa remain the primary metrics in that mode.
  var signedKernel = !!convolved.signedKernel;
  var metricWarning = signedKernel
    ? 'Signed/neural PSF: image-space metrics are exploratory; use optical VSOTF/MTFa as primary metrics.'
    : null;

  // -------------------- NIGHT SCENE --------------------
  if (mode === 'night') {
    var isDrivingScene = !!(reference && reference.trueScene === 'nightDriving');

    // For the clean point-source scene a low threshold keeps every dim dot.
    // For the driving scene a higher threshold isolates true headlights and
    // avoids treating the road sign, lane markings or the pedestrian
    // silhouette as light sources — otherwise peakRetention/haloPenalty/
    // SSIM/NCC would no longer measure what they claim to measure.
    var scoreSourceThreshold = isDrivingScene ? 0.50 : 0.05;

    var bright = thresholdMask(ref, function(v) { return v > scoreSourceThreshold; });
    if (countMask(bright) < 3) {
      // GPT3-P1.4 (round-5 GPT-5.5 audit, 2026-05-07) — return a
      // structured _blockedIq() instead of a bare object so downstream
      // consumers (matrix UI, CSV, derivedFromIq) see scoreStatus =
      // BLOCKED_DEGENERATE and a normalized metaError tag.
      var bb = _blockedIq('no_bright_point_sources', 'BLOCKED_DEGENERATE');
      bb.mode = mode;
      return bb;
    }
    var core       = dilateMask(bright, w, h, 3);
    var haloOuter  = dilateMask(bright, w, h, 22);
    var halo       = maskSubtract(haloOuter, core);
    var background = maskNot(haloOuter);
    var roi        = haloOuter;

    var ssim = maskedSSIM(ref, test, roi);
    var corr = maskedPearson(ref, test, roi, false, false);

    var peakRef  = percentileMasked(ref,  bright, 0.95, false);
    var peakTest = percentileMasked(test, bright, 0.95, false);
    var bgMean   = maskedMean(test, background, false);
    var haloMean = maskedMean(test, halo, false);

    var peakRetention = (peakRef > 1e-9) ? clamp01(peakTest / peakRef) : NaN;
    var haloPenalty = (Number.isFinite(haloMean) && Number.isFinite(bgMean) &&
                       peakTest > bgMean + 1e-9)
      ? clamp01((haloMean - bgMean) / (peakTest - bgMean))
      : NaN;

    var corr01 = Number.isFinite(corr) ? clamp01((corr + 1) / 2) : 0;
    var ssim01 = Number.isFinite(ssim) ? clamp01(ssim) : 0;
    var peak01 = Number.isFinite(peakRetention) ? peakRetention : 0;
    var halo01 = Number.isFinite(haloPenalty) ? haloPenalty : 0;

    var score = 100 * clamp01(
      0.35 * peak01 +
      0.30 * corr01 +
      0.25 * ssim01 -
      0.25 * halo01
    );

    // 6F — additional clinical night-scene metrics.
    // Adaptive source-detection threshold:
    //  - Clean "nightPoint" scene: low threshold keeps dim dots detectable.
    //  - "nightDriving" communicative scene: use a higher threshold so that
    //    road markings, signage, pedestrian silhouettes aren't picked up
    //    as if they were point light sources.
    var sourceThreshold = (reference && reference.trueScene === 'nightDriving') ? 0.50 : 0.30;
    var sourceBright = thresholdMask(ref, function(v) { return v > sourceThreshold; });

    var sources = findBrightSources(sourceBright, w, h);

    // Angularly defined analysis windows: expressing halo / starburst / glare
    // radii in visual angle (arcmin) makes them comparable across eyes, grid
    // resolutions and viewing distances, instead of raw preview pixels.
    var dxRetMm_n = Number.isFinite(reference.dxRetMm) ? reference.dxRetMm : NaN;
    var fEyeMm_n  = Number.isFinite(reference.fEyeMm)  ? reference.fEyeMm  : NaN;

    var rMaxPx   = Math.round(arcminToPreviewPx(60, dxRetMm_n, fEyeMm_n, 32)); // 1°
    var rInPx    = Math.round(arcminToPreviewPx(5,  dxRetMm_n, fEyeMm_n, 3));
    var rOutPx   = Math.round(arcminToPreviewPx(35, dxRetMm_n, fEyeMm_n, 18));
    var rGlarePx = Math.round(arcminToPreviewPx(20, dxRetMm_n, fEyeMm_n, 10));
    var bandPx   = Math.max(1, Math.round(arcminToPreviewPx(4, dxRetMm_n, fEyeMm_n, 2)));

    rMaxPx   = Math.max(8, Math.min(rMaxPx, Math.floor(Math.min(w, h) / 2)));
    rInPx    = Math.max(2, Math.min(rInPx, rMaxPx - 2));
    rOutPx   = Math.max(rInPx + 2, Math.min(rOutPx, rMaxPx));
    rGlarePx = Math.max(3, Math.min(rGlarePx, rMaxPx));

    var haloRadii = sources.length
      ? computeHaloRadii(test, w, h, sources, rMaxPx, dxRetMm_n, fEyeMm_n)
      : null;
    var starburst = sources.length
      ? computeStarburstAnisotropy(test, w, h, sources, {
          rInPx: rInPx, rOutPx: rOutPx, sectors: 16
        })
      : null;
    var glare = sources.length
      ? computeGlareDisability(test, w, h, sources, {
          rGlarePx: rGlarePx, bandPx: bandPx
        })
      : null;

    // ── Driving-scene task metrics ──
    // For nightDriving we have explicit ROIs (road sign, pedestrian, central
    // headlights). We measure local-contrast retention inside each ROI vs a
    // surrounding ring, giving a task-level score independent of halo metrics.
    // These complement (not replace) the global Night IQ.
    var drivingTasks = null;
    if (isDrivingScene && reference.rois) {
      var padPxTask = Math.round(arcminToPreviewPx(20, dxRetMm_n, fEyeMm_n, 10));
      drivingTasks = {
        sign:       reference.rois.sign
                      ? computeRoiVisibilityRetention(ref, test, w, h, reference.rois.sign, padPxTask)
                      : null,
        pedestrian: reference.rois.pedestrian
                      ? computeRoiVisibilityRetention(ref, test, w, h, reference.rois.pedestrian, padPxTask)
                      : null,
        centralHeadlights: reference.rois.centralHeadlights
                      ? computeRoiVisibilityRetention(ref, test, w, h, reference.rois.centralHeadlights, padPxTask)
                      : null
      };
    }

    return {
      mode: mode, score: score,
      loss: Number.isFinite(score) ? (100 - score) : NaN,
      ssim: ssim, corr: corr,
      peakRetention: peakRetention,
      haloPenalty: haloPenalty,
      strokeContrastRetention: NaN,
      edgeRetention: NaN,
      inkLeakage: NaN,
      // 6F additions:
      nSources:   sources ? sources.length : 0,
      haloR80Px:  haloRadii ? haloRadii.r80Px : NaN,
      haloR90Px:  haloRadii ? haloRadii.r90Px : NaN,
      haloR80Arcmin: haloRadii ? haloRadii.r80Arcmin : NaN,
      haloR90Arcmin: haloRadii ? haloRadii.r90Arcmin : NaN,
      starburstAnisotropy: starburst ? starburst.anisotropy : NaN,
      glareIndex: glare ? glare.glareIndex : NaN,
      glarePedestal: glare ? glare.pedestal : NaN,
      sourceThreshold: sourceThreshold,
      scoreSourceThreshold: scoreSourceThreshold,
      kernelCropEnergy: kernelCropEnergy,
      wideHaloOutsideCrop: wideHaloOutsideCrop,
      signedKernel: signedKernel,
      metricWarning: metricWarning,
      // Driving-scene task metrics (only filled when reference.trueScene === 'nightDriving')
      drivingTasks: drivingTasks,
      signVisibility:       drivingTasks && drivingTasks.sign       ? drivingTasks.sign.retention       : NaN,
      pedestrianVisibility: drivingTasks && drivingTasks.pedestrian ? drivingTasks.pedestrian.retention : NaN,
      _nightExtras: {
        sources: sources,
        haloRadii: haloRadii,
        starburst: starburst,
        glare: glare
      }
    };
  }

  // -------------------- LETTERS / OPTOTYPES --------------------
  var stroke   = thresholdMask(ref, function(v) { return v < 0.50; });
  var strokeAA = thresholdMask(ref, function(v) { return v < 0.80; });

  if (countMask(stroke) < 5) {
    // GPT3-P1.4 (round-5 GPT-5.5 audit, 2026-05-07) — structured return.
    var bs = _blockedIq('no_detectable_letter_strokes', 'BLOCKED_DEGENERATE');
    bs.mode = mode;
    return bs;
  }

  // Scale morphology to the optotype/stroke size rather than using
  // fixed radii. Fixed 10–14 px rings are too punitive for small logMAR
  // optotypes and too small for large ones.
  var unit = estimateOptotypeStrokeUnitPx(stroke, w, h);

  var rCore  = Math.max(1, Math.round(0.35 * unit));
  var rNear  = Math.max(2, Math.round(1.00 * unit));
  var rHalo  = Math.max(3, Math.round(1.80 * unit));
  var rOuter = Math.max(5, Math.round(2.60 * unit));

  var strokeDilCore  = dilateMask(stroke, w, h, rCore);
  var strokeDilNear  = dilateMask(stroke, w, h, rNear);
  var strokeDilHalo  = dilateMask(stroke, w, h, rHalo);
  var strokeDilOuter = dilateMask(stroke, w, h, rOuter);

  var roiMask = strokeDilHalo;

  var localBackground = maskSubtract(strokeDilOuter, strokeDilHalo);
  if (countMask(localBackground) < 20) {
    localBackground = thresholdMask(ref, function(v) { return v > 0.95; });
  }

  var haloMask = maskSubtract(strokeDilHalo, strokeDilNear);

  var refBg  = safeMaskedMeanFallback(ref,  localBackground, false, 1.0);
  var testBg = safeMaskedMeanFallback(test, localBackground, false, 1.0);

  // Convert both images to local "darkness" maps:
  //   background ≈ 0, black stroke ≈ 1.
  // This models local adaptation and makes readability less dependent on
  // absolute brightness/crop-energy artefacts.
  var refDark  = localDarknessImage(ref,  refBg);
  var testDark = localDarknessImage(test, testBg);

  var refStrokeDark  = maskedMean(refDark,  stroke, false);
  var testStrokeDark = maskedMean(testDark, stroke, false);

  var strokeContrastRetention =
    (Number.isFinite(refStrokeDark) && refStrokeDark > 1e-9)
      ? clamp01(testStrokeDark / refStrokeDark)
      : NaN;

  // Ink leakage / smear: darkness that escaped into the local halo ring,
  // normalised by remaining stroke darkness.
  var testDarkStroke = testStrokeDark;
  var testDarkHalo   = maskedMean(testDark, haloMask, false);
  var inkLeakage =
    (Number.isFinite(testDarkStroke) && testDarkStroke > 1e-9)
      ? clamp01(testDarkHalo / testDarkStroke)
      : NaN;

  // Absolute stroke contrast / darkness:
  //   mean local-darkness on stroke pixels, on the TEST image.
  //   Unlike strokeContrastRetention, this is NOT normalised by the
  //   reference, so it can be compared against a fixed clinical threshold
  //   (e.g. 5% residual stroke darkness) for contrast-threshold simulation.
  var absoluteStrokeContrast = Number.isFinite(testStrokeDark)
    ? clamp01(testStrokeDark)
    : NaN;

  // Structure metrics in local-darkness space.
  var ssimLetters = maskedSSIM(refDark, testDark, roiMask);
  var corrLetters = maskedPearson(refDark, testDark, roiMask, false, false);

  // Contrast-invariant readability metrics (v4).
  // shapeMatch = NCC after histogram-stretching the test darkness map
  //   (proxies "increase the light to read"). High value when the SHAPE of
  //   the letter is preserved even if contrast is faint.
  // letterRecognition = IoU between the reference stroke mask and a
  //   thresholded version of the stretched test image (OCR proxy). High
  //   value when a binary letter shape can be recovered.
  var shapeMatch = (typeof shapeMatchNCC === 'function')
    ? shapeMatchNCC(refDark, testDark, roiMask)
    : NaN;
  // OCR proxy : multi-threshold IoU (more forgiving than fixed 0.45 threshold).
  // Falls back to the single-threshold version when the multi version is
  // unavailable.
  var letterRecog;
  if (typeof letterRecognitionMultiIoU === 'function') {
    letterRecog = letterRecognitionMultiIoU(refDark, testDark, roiMask, stroke,
                                            [0.30, 0.40, 0.50, 0.60, 0.70]);
  } else if (typeof letterRecognitionIoU === 'function') {
    letterRecog = letterRecognitionIoU(refDark, testDark, roiMask, stroke, 0.45);
  } else {
    letterRecog = NaN;
  }

  // PTF-like edge-orientation coherence (v6) + phase split (v8).
  //   gradCoherence ∈ [-1, +1] : signed weighted mean of cos(angle).
  //   phaseGood ∈ [0, 1]      : fraction of edge energy with CORRECT orient.
  //   phaseBad  ∈ [0, 1]      : fraction with INVERTED orient. (anti-phase).
  // Anti-phase is a strong cap on the score : it creates false structures
  // that mislead recognition.
  var phaseRoi = strokeDilNear || roiMask;
  var gradCoherence = (typeof gradientOrientationCoherence === 'function')
    ? gradientOrientationCoherence(refDark, testDark, w, h, phaseRoi)
    : NaN;
  var phaseSplit = (typeof gradientOrientationPhaseSplit === 'function')
    ? gradientOrientationPhaseSplit(refDark, testDark, w, h, phaseRoi)
    : { phaseGood: NaN, phaseBad: NaN };
  var phaseGood = phaseSplit.phaseGood;
  var phaseBad  = phaseSplit.phaseBad;

  // Local-dispersion metrics (v5):
  //   bgInhomogeneity     = SD of testDark within the halo ring around
  //                         strokes (excludes the strokes themselves).
  //                         High → ghosts / halos / smear locally.
  //   strokeInhomogeneity = SD of testDark within the stroke pixels (where
  //                         the letter SHOULD be solid). High → fragmented
  //                         or partially erased letter.
  // Both are penalties (lower is better) and run on the local-darkness map
  // so they're robust to absolute luminance.
  var bgInhomogeneity     = (typeof maskedStdDev === 'function')
    ? maskedStdDev(testDark, haloMask)
    : NaN;
  var strokeInhomogeneity = (typeof maskedStdDev === 'function')
    ? maskedStdDev(testDark, stroke)
    : NaN;

  // P2 audit fix — Ghost on RESIDUAL, not raw testDark.
  //
  // The previous version computed autocorrelation on testDark directly,
  // which double-penalised letters with normal anisotropic structure
  // (E, H, N have high autocorrelation by design — many parallel strokes).
  // The audit fix : compute residual = test − α·ref via LSQ fit, then run
  // autocorrelation on what's NOT explained by the letter shape. This
  // captures ghost / halo / scattered light without the false positives.
  var residual = (typeof residualAfterBestReferenceFit === 'function')
    ? residualAfterBestReferenceFit(refDark, testDark, roiMask)
    : null;
  var ghostStats = (residual && typeof ghostStatsAutocorr === 'function')
    ? ghostStatsAutocorr(residual, w, h, roiMask, unit)
    : (typeof ghostStatsAutocorr === 'function'
        ? ghostStatsAutocorr(testDark, w, h, roiMask, unit)  // fallback
        : null);
  var ghostIndex = ghostStats ? ghostStats.ghostMax   : NaN;
  var ghostBroad = ghostStats ? ghostStats.ghostBroad : NaN;
  var ghostSharp = ghostStats ? ghostStats.ghostSharp : NaN;
  var ghostAlpha = (residual && residual._alpha != null) ? residual._alpha : NaN;

  // Edge retention: allow a slightly wider ROI than the exact antialiased stroke,
  // otherwise coma-induced edge displacement is penalised too aggressively.
  var edgeROI = dilateMask(strokeAA, w, h, Math.max(1, Math.round(0.5 * unit)));
  var edgeRet = edgeRetentionMetric(refDark, testDark, w, h, edgeROI, false);

  // ──────────────────────────────────────────────────────────────────
  //  v7 — Extended sharpness / asymmetry / topology / bg metrics
  // ──────────────────────────────────────────────────────────────────

  // P1 audit fix : sharpness metrics now stored as RATIOS test/ref so they
  // are invariant to image resolution / ppd. Absolute values kept for debug.
  var edgeSharpness = (typeof gradientMagnitudeMean === 'function')
    ? gradientMagnitudeMean(testDark, w, h, edgeROI) : NaN;
  var edgeSharpnessRef = (typeof gradientMagnitudeMean === 'function')
    ? gradientMagnitudeMean(refDark, w, h, edgeROI) : NaN;
  var edgeSharpnessRatio = (Number.isFinite(edgeSharpnessRef) && edgeSharpnessRef > 1e-9)
    ? clamp01(edgeSharpness / edgeSharpnessRef) : NaN;

  var laplacianSharpness = (typeof laplacianMagnitudeMean === 'function')
    ? laplacianMagnitudeMean(testDark, w, h, edgeROI) : NaN;
  var laplacianSharpnessRef = (typeof laplacianMagnitudeMean === 'function')
    ? laplacianMagnitudeMean(refDark, w, h, edgeROI) : NaN;
  var laplacianSharpnessRatio = (Number.isFinite(laplacianSharpnessRef) && laplacianSharpnessRef > 1e-9)
    ? clamp01(laplacianSharpness / laplacianSharpnessRef) : NaN;

  // midFreqEnergy = mean |DoG| over the analysis ROI in the ACUITY-ADAPTED
  // band. The band is centred on the critical spatial frequency derived
  // from the optotype's logMAR (fcrit = 30/MAR cycles per degree). When
  // the stimulus carries logMAR + ppd metadata, σ values are derived from
  // angular frequency rather than the stroke pixel size — this makes
  // small-acuity letters (20/16, 20/20) be evaluated in their proper HF
  // band, not just at the stroke pixel scale.
  var acuity = (Number.isFinite(reference.logmar) && typeof acuityFeatures === 'function')
    ? acuityFeatures(reference.logmar)
    : null;
  var sigmaSmall, sigmaLarge;
  if (acuity && Number.isFinite(reference.ppd)) {
    // σ in pixels for a band roughly centred on fcrit, with low/high cutoffs
    // at fLow / fHigh (cpd). The half-period in pixels for frequency f is
    // ppd / (2·f).
    var halfPeriodHigh = reference.ppd / (2 * acuity.fHigh);
    var halfPeriodLow  = reference.ppd / (2 * acuity.fLow);
    sigmaSmall = Math.max(1, Math.round(halfPeriodHigh));
    sigmaLarge = Math.max(sigmaSmall + 1, Math.round(halfPeriodLow));
    // Sanity clamps against image dimensions
    var lim = Math.max(2, Math.floor(Math.min(w, h) / 6));
    if (sigmaLarge > lim) sigmaLarge = lim;
    if (sigmaSmall > sigmaLarge - 1) sigmaSmall = Math.max(1, sigmaLarge - 1);
  } else {
    // Fallback : use stroke pixel scale.
    sigmaSmall = Math.max(1, Math.round(unit / 2));
    sigmaLarge = Math.max(sigmaSmall + 1, Math.round(2 * unit));
  }
  var midFreqEnergy = (typeof midFreqEnergyDoG === 'function')
    ? midFreqEnergyDoG(testDark, w, h, roiMask, sigmaSmall, sigmaLarge)
    : NaN;
  // P1 audit fix : ratio version (resolution-invariant)
  var midFreqEnergyRef = (typeof midFreqEnergyDoG === 'function')
    ? midFreqEnergyDoG(refDark, w, h, roiMask, sigmaSmall, sigmaLarge)
    : NaN;
  var midFreqEnergyRatio = (Number.isFinite(midFreqEnergyRef) && midFreqEnergyRef > 1e-9)
    ? clamp01(midFreqEnergy / midFreqEnergyRef)
    : NaN;

  // Topology preservation : connected-component ratio between test and ref.
  //   E has 1 component; an over-fragmented "E" might have 3-4. An over-fused
  //   "EH" might collapse 2 letters into 1 component. Either way, |log ratio|
  //   penalises the deviation. Important for letter recognition.
  var topologyMatch = (typeof topologyPreservation === 'function')
    ? topologyPreservation(refDark, testDark, roiMask, stroke, w, h, 0.45)
    : NaN;

  // P2 audit fix — Anisotropy as EXCESS over reference.
  //
  // Letters E/H/N are naturally anisotropic (parallel verticals/horizontals),
  // so absolute anisotropy of the test image cannot distinguish "natural"
  // from "pathological" (coma/astigmatism-induced) directionality. The fix :
  // compute both ref and test anisotropy and use the excess test−ref. This
  // isolates the directional blur ADDED by the optical system.
  var anisotropyIndex = (typeof gradientAnisotropy === 'function')
    ? gradientAnisotropy(testDark, w, h, roiMask)
    : NaN;
  var anisotropyRef = (typeof gradientAnisotropy === 'function')
    ? gradientAnisotropy(refDark, w, h, roiMask)
    : NaN;
  var anisotropyExcess = (Number.isFinite(anisotropyIndex) && Number.isFinite(anisotropyRef))
    ? Math.max(0, anisotropyIndex - anisotropyRef)
    : NaN;

  // Background pollution : SD of testDark FAR from any stroke. Should be
  //   close to 0 for a clean letter on a uniform background. High values
  //   indicate scattered light or wide halo spread across the field.
  var bgFarMask = maskNot(strokeDilOuter);
  var bgFarDispersion = (typeof maskedStdDev === 'function')
    ? maskedStdDev(testDark, bgFarMask)
    : NaN;

  // ──────────────────────────────────────────────────────────────────
  //   v9 Phase 2 — Template observer for the EHONC strip
  // ──────────────────────────────────────────────────────────────────
  // Replaces the per-letter probability approximation (uniform p_strip) by
  // real per-letter recognition probabilities obtained via template matching
  // against the 5 candidate letters in the acuity-adapted band.
  // Only runs when : (a) stimulus kind is 'letters', (b) reference carries
  // proper logmar / dxRetMm / fEyeMm metadata.
  // Run templateObserver on stimuli where it's applicable :
  //   - 'letters'  → EHONC strip,    5-AFC EHONC candidates
  //   - 'etdrs'    → Sloan 5-letter row, 10-AFC Sloan candidates
  //   - 'sloan'    → single Sloan letter, 10-AFC Sloan candidates
  // (orientation tasks like tumblingE / landoltC require a different
  //  candidate space and aren't covered by the letter-template observer.)
  var templateObs = null;
  // Audit A5.3 — strict stimulusKind read. The previous fallback to
  // 'letters' silently mis-scored sloan/etdrs trials when the caller
  // forgot to set reference.kind. Now reference.stimulusKind has
  // priority, then .kind, then .mode ; a null result will be flagged
  // by computeConvolvedImageQuality at the entry above.
  var stimKind = reference.stimulusKind || reference.kind || reference.mode || null;
  if ((stimKind === 'letters' || stimKind === 'etdrs' || stimKind === 'sloan')
      && Number.isFinite(reference.logmar)
      && Number.isFinite(reference.dxRetMm)
      && Number.isFinite(reference.fEyeMm)
      && typeof runTemplateObserver === 'function') {
    try {
      // Audit 2026-05-02 (post-audit external #2 follow-up) — robust fallback
      // chain for ETDRS trueText. The V2 AIOLSci-SloanLike renderer emits
      // `rowText`, `trueLetters` (array), and `target`, but NOT `trueETDRSRow`.
      // Reading only `trueETDRSRow` made roi.js silently fall back to '' →
      // template observer rebuilt EHONC templates → score collapse on Sloan
      // candidates that aren't in EHONC (D, K, R, S, V, Z).
      var trueTextOpt;
      if (stimKind === 'etdrs') {
        trueTextOpt =
             reference.trueETDRSRow
          || reference.rowText
          || (Array.isArray(reference.trueLetters) ? reference.trueLetters.join('') : '')
          || (Array.isArray(reference.letters)     ? reference.letters.join('')     : '')
          || reference.target
          || reference.text
          || '';
      } else if (stimKind === 'sloan') {
        trueTextOpt =
             reference.trueLetter
          || reference.target
          || reference.text
          || '';
      } else {
        trueTextOpt =
             reference.text
          || reference.rowText
          || reference.target
          || 'EHONC';
      }
      templateObs = runTemplateObserver(reference, convolved, {
        trueText: trueTextOpt,
        beta: 6.0
      });
    } catch (e) {
      // G-P1.6 (GPT-5.5 audit 2026-05-06) — log the exception with
      // context so observer crashes don't disappear into the void. The
      // null assignment is preserved (downstream falls back to uniform
      // strip + flags scoreStatus = BLOCKED_OBSERVER_FAILED in
      // imageQuality.js).
      templateObs = null;
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[roi] runTemplateObserver threw for stimKind="'
                   + stimKind + '" : ' + (e && e.message));
      }
    }
  }
  // Orientation observer for Tumbling E / Landolt C variants.
  // Audit A6.3 — include landoltC_4afc_custom and landoltC_8afc_iso so
  // the new stimulus types route to the orientation observer instead of
  // falling through to the uniform-strip fallback.
  var isOrientationStim = (stimKind === 'tumblingE'
                       || stimKind === 'landoltC'
                       || stimKind === 'landoltC_4afc_custom'
                       || stimKind === 'landoltC_8afc_iso');
  if (templateObs == null
      && isOrientationStim
      && Number.isFinite(reference.logmar)
      && Number.isFinite(reference.dxRetMm)
      && Number.isFinite(reference.fEyeMm)
      && typeof runOrientationObserver === 'function') {
    try {
      // Audit 2026-05-06 (S1.8 — Claude Opus software audit) — let the
      // orientation observer pick its own adaptive β. The observer at
      // templateObserver.js:1130-1136 already implements the documented
      // adaptive default (8.0 for 8-AFC, 6.0 for 4-AFC) following audit
      // A8.1. The previous explicit `{ beta: 6.0 }` override here forced
      // β=6 even on 8-AFC ISO Landolt-C — defeating the whole audit A8.1
      // mean-template-centering fix and bringing pTrue back near chance
      // (~0.20) on clean 8-AFC images.
      templateObs = runOrientationObserver(reference, convolved, {});
    } catch (e) {
      // G-P1.6 (GPT-5.5 audit 2026-05-06) — log orientation observer
      // exceptions ; same rationale as the letter-observer catch above.
      templateObs = null;
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[roi] runOrientationObserver threw for stimKind="'
                   + stimKind + '" : ' + (e && e.message));
      }
    }
  }

  // Composite readability uses user-configurable weights — see
  // applyReadabilityWeights below. Sub-metrics are stored raw so the
  // composite can be recomputed live when weights change.
  var iq = {
    mode: mode,
    score: NaN, loss: NaN,
    ssim: ssimLetters,
    corr: corrLetters,
    // v9 — acuity passed through from the rendered stimulus
    logmar: Number.isFinite(reference.logmar) ? reference.logmar : NaN,
    dxRetMm: Number.isFinite(reference.dxRetMm) ? reference.dxRetMm : NaN,
    fEyeMm: Number.isFinite(reference.fEyeMm) ? reference.fEyeMm : NaN,
    arcminPerPx: Number.isFinite(reference.arcminPerPx) ? reference.arcminPerPx : NaN,
    ppd: Number.isFinite(reference.ppd) ? reference.ppd : NaN,
    letterHeightArcmin: Number.isFinite(reference.letterHeightArcmin) ? reference.letterHeightArcmin : NaN,
    // v9.1 — pass stimulus kind so the score formula can adapt for non-letter
    // stimuli (gratings, Landolt C, Tumbling E) that don't fit letter-based
    // metrics (topology, multi-orientation gradients, OCR).
    // Audit A5.3 — read priority : stimulusKind > kind > mode (no fallback
    // to 'letters' anymore — null surfaces the bug).
    stimulusKind: reference.stimulusKind || reference.kind || reference.mode || null,

    // v9 Phase 2 — template observer output (per-letter probabilities,
    // confusion margins). Null when not applicable (non-letters strip).
    templateObs: templateObs,
    templatePsPerLetter:    templateObs ? templateObs.psPerLetter : null,
    templateMargins:        templateObs ? templateObs.marginPerLetter : null,
    templateMinMargin:      templateObs ? templateObs.minMargin : NaN,
    templateMeanMargin:     templateObs ? templateObs.meanMargin : NaN,
    templateConfusions:     templateObs ? templateObs.confusedLetters : null,
    templateTopologyPerLetter: templateObs ? templateObs.topologyPerLetter : null,
    templateHolesPerLetter:    templateObs ? templateObs.holesPerLetter : null,
    // Audit P4β.1 — surface the renderer used by the templateObserver and
    // whether it matches the stimulus rendering path. iq.calibrationEligible
    // should be set to false by the caller when this is 'legacy_font' on
    // a vectorial stimulus (templateMatchesStimulusRenderer === false).
    rendererUsed:                    templateObs ? templateObs.rendererUsed : null,
    templateStimulusKind:            templateObs ? templateObs.templateStimulusKind : null,
    templateMatchesStimulusRenderer: templateObs ? templateObs.templateMatchesStimulusRenderer : null,
    // Audit 2026-05-02 (post-audit external pass 5) — propagate provenance
    // fields explicitly so calibrationTool.appendResponse can export them
    // at row level for the publication-eligibility filter.
    templateRenderingPath:           templateObs ? templateObs.templateRenderingPath : null,
    stimulusRenderingPath:           (templateObs && templateObs.stimulusRenderingPath)
                                      || reference.renderingPath || null,
    renderingPath:                   reference.renderingPath        || null,
    fontFamily:                      reference.fontFamily           || null,
    optotypeGeometryVersion:         reference.optotypeGeometryVersion || null,
    // P0 audit fix : nDisplayed (strip length) ≠ nChoices (AFC alternatives)
    candidateLetters: templateObs ? templateObs.candidateLetters : null,
    // Audit N.2 — strict nChoices. Previously fell back to 5 when
    // templateObs missing ; now we honour reference.nChoices, then
    // _STIMKIND_TO_NCHOICES via reference.stimulusKind, then NaN.
    nChoices: (function () {
      if (templateObs && Number.isFinite(templateObs.nChoices) && templateObs.nChoices >= 2) {
        return templateObs.nChoices;
      }
      if (Number.isFinite(reference.nChoices) && reference.nChoices >= 2) {
        return reference.nChoices;
      }
      return NaN;
    })(),
    nDisplayed: (templateObs && Number.isFinite(templateObs.nDisplayed))
                ? templateObs.nDisplayed
                : (Number.isFinite(reference.nDisplayed) ? reference.nDisplayed : NaN),

    shapeMatch: shapeMatch,
    letterRecog: letterRecog,
    topologyMatch: topologyMatch,
    gradCoherence: gradCoherence,
    phaseGood: phaseGood,
    phaseBad: phaseBad,
    edgeSharpness: edgeSharpness,
    edgeSharpnessRef: edgeSharpnessRef,
    edgeSharpnessRatio: edgeSharpnessRatio,
    laplacianSharpness: laplacianSharpness,
    laplacianSharpnessRef: laplacianSharpnessRef,
    laplacianSharpnessRatio: laplacianSharpnessRatio,
    midFreqEnergy: midFreqEnergy,
    midFreqEnergyRef: midFreqEnergyRef,
    midFreqEnergyRatio: midFreqEnergyRatio,
    anisotropyIndex: anisotropyIndex,
    anisotropyRef: anisotropyRef,
    anisotropyExcess: anisotropyExcess,
    bgFarDispersion: bgFarDispersion,
    ghostIndex: ghostIndex,
    ghostBroad: ghostBroad,
    ghostSharp: ghostSharp,
    ghostAlpha: ghostAlpha,
    bgInhomogeneity: bgInhomogeneity,
    strokeInhomogeneity: strokeInhomogeneity,
    strokeContrastRetention: strokeContrastRetention,
    absoluteStrokeContrast: absoluteStrokeContrast,
    edgeRetention: edgeRet,
    inkLeakage: inkLeakage,
    peakRetention: NaN,
    haloPenalty: NaN,
    kernelCropEnergy: kernelCropEnergy,
    wideHaloOutsideCrop: wideHaloOutsideCrop,
    signedKernel: signedKernel,
    metricWarning: metricWarning
  };
  applyReadabilityWeights(iq);

  // Audit P1-perf — record total time + warning flag.
  var _iqEndMs = (typeof performance !== 'undefined' && performance.now)
    ? performance.now()
    : (Date.now ? Date.now() : 0);
  iq.metricComputeMs = _iqEndMs - _iqStartMs;
  iq.metricPerformanceWarning = iq.metricComputeMs > IQ_PERF_WARN_MS;
  if (iq.metricPerformanceWarning && typeof console !== 'undefined' && console.warn) {
    console.warn('[computeConvolvedImageQuality] slow trial : '
      + iq.metricComputeMs.toFixed(1) + ' ms (warn threshold '
      + IQ_PERF_WARN_MS + ' ms) for stimulusKind=' + (refKind || mode)
      + ' size=' + w + 'x' + h);
  }
  // GPT3-P0.2 (round-5 GPT-5.5 audit, 2026-05-07) — enforce the
  // blocked_* => NaN invariant at the IQ producer's exit. The taxonomy
  // contract states that any cell with a blocked status, missing
  // calibration eligibility or metaError MUST NOT carry a numeric
  // score. Without this enforcement, a downstream consumer (CSV
  // export, Reading-TF curve, badge tooltip) could read iq.score and
  // surface a finite number on a cell whose status said "blocked".
  // Idempotent helper, safe to call multiple times.
  try {
    var _ssH_inv = (typeof window !== 'undefined') ? window.scoreStatusHelpers : null;
    if (_ssH_inv && _ssH_inv.enforceBlockedScoreInvariant) {
      _ssH_inv.enforceBlockedScoreInvariant(iq);
    } else {
      // Inline fallback when scoreStatus.js helper not yet loaded.
      var _blockedFallback = typeof iq.scoreStatus === 'string'
                          && /^blocked_/.test(iq.scoreStatus);
      if (_blockedFallback || iq.calibrationEligible === false || iq.metaError) {
        var _F = ['score','scoreHeuristic','scoreCalibrated','R_final','Q',
                  'qualityScore','qualityScoreHeuristic','qualityScoreCalibrated',
                  'recognitionScore','lineCriterionScore'];
        for (var _fi = 0; _fi < _F.length; _fi++) {
          if (Number.isFinite(iq[_F[_fi]])) iq[_F[_fi]] = NaN;
        }
      }
    }
  } catch (e) { /* never throw from invariant enforcement */ }
  return iq;
}

/** Short textual rendering of the composite score for UI badges. */
function formatImageQualityShort(q) {
  if (!q || !Number.isFinite(q.score)) return 'Image IQ: \u2014';
  if (q.mode === 'night') {
    return 'Night IQ ' + q.score.toFixed(0) + '/100' +
      ' \u00b7 halo ' + (Number.isFinite(q.haloPenalty) ? q.haloPenalty.toFixed(2) : '\u2014') +
      ' \u00b7 peak ' + (Number.isFinite(q.peakRetention) ? q.peakRetention.toFixed(2) : '\u2014');
  }
  return 'Readability ' + q.score.toFixed(0) + '/100' +
    ' \u00b7 SSIM '     + (Number.isFinite(q.ssim) ? q.ssim.toFixed(2) : '\u2014') +
    ' \u00b7 contrast ' + (Number.isFinite(q.strokeContrastRetention) ? q.strokeContrastRetention.toFixed(2) : '\u2014') +
    ' \u00b7 smear '    + (Number.isFinite(q.inkLeakage) ? q.inkLeakage.toFixed(2) : '\u2014');
}

/**
 * Detailed tooltip rendering. Lists all sub-components with tiny
 * explanations so the badge never hides how the composite is built.
 */
function formatImageQualityTooltip(q) {
  if (!q) return '';
  var L = [];
  L.push('mode: ' + q.mode);
  // Surface the signed/neural PSF warning before any metrics so the reader
  // sees it as a context frame for every number that follows.
  if (q.metricWarning) L.push(q.metricWarning);
  if (Number.isFinite(q.score)) L.push('composite: ' + q.score.toFixed(1) + '/100');
  if (Number.isFinite(q.ssim)) L.push('SSIM: ' + q.ssim.toFixed(3));
  if (Number.isFinite(q.corr)) L.push('shape correlation (NCC): ' + q.corr.toFixed(3));
  if (Number.isFinite(q.strokeContrastRetention)) L.push('stroke contrast retention: ' + q.strokeContrastRetention.toFixed(3));
  if (Number.isFinite(q.absoluteStrokeContrast)) L.push('absolute stroke contrast/darkness: ' + q.absoluteStrokeContrast.toFixed(3));
  if (Number.isFinite(q.edgeRetention)) L.push('edge retention: ' + q.edgeRetention.toFixed(3));
  if (Number.isFinite(q.inkLeakage)) L.push('ink leakage (smear): ' + q.inkLeakage.toFixed(3));
  if (Number.isFinite(q.peakRetention)) L.push('peak source retention: ' + q.peakRetention.toFixed(3));
  if (Number.isFinite(q.haloPenalty)) L.push('night halo penalty: ' + q.haloPenalty.toFixed(3));
  // 6F extras
  if (Number.isFinite(q.haloR80Px)) L.push('halo r80: ' + q.haloR80Px.toFixed(1) + ' px');
  if (Number.isFinite(q.haloR90Px)) L.push('halo r90: ' + q.haloR90Px.toFixed(1) + ' px');
  if (Number.isFinite(q.haloR80Arcmin)) L.push('halo r80: ' + q.haloR80Arcmin.toFixed(1) + ' arcmin');
  if (Number.isFinite(q.haloR90Arcmin)) L.push('halo r90: ' + q.haloR90Arcmin.toFixed(1) + ' arcmin');
  // Note: starburstAnisotropy is a coefficient of variation (may exceed 1).
  // Displayed as "Starburst CV" to avoid implying a bounded [0,1] anisotropy.
  if (Number.isFinite(q.starburstAnisotropy)) L.push('starburst CV: ' + q.starburstAnisotropy.toFixed(3));
  if (Number.isFinite(q.glareIndex)) L.push('glare disability index: ' + q.glareIndex.toFixed(3));
  if (Number.isFinite(q.nSources) && q.nSources) L.push('bright sources: ' + q.nSources);
  if (Number.isFinite(q.sourceThreshold)) L.push('source-detection threshold: ' + q.sourceThreshold.toFixed(2));
  if (Number.isFinite(q.scoreSourceThreshold)) L.push('score source threshold: ' + q.scoreSourceThreshold.toFixed(2));
  if (Number.isFinite(q.kernelCropEnergy)) {
    L.push('PSF crop energy: ' + q.kernelCropEnergy.toFixed(3));
    L.push('wide halo outside crop: ' + (1 - q.kernelCropEnergy).toFixed(3));
  }
  return L.join('\n');
}

/** Colour-coded small badge appended under a convolved preview canvas. */
function appendPreviewMetricBadge(elementId, q) {
  var container = document.getElementById(elementId);
  if (!container || !q) return;
  var badge = document.createElement('div');
  var score = q.score;
  var color = '#6b7280';
  if (Number.isFinite(score)) {
    if (score >= 80) color = '#137333';
    else if (score >= 60) color = '#b45309';
    else color = '#b91c1c';
  }
  badge.style.cssText =
    'margin-top:4px;font-size:0.72em;line-height:1.25;color:' + color + ';' +
    'background:#f8fafc;border:1px solid #e5e7eb;border-radius:6px;' +
    'padding:4px 6px;text-align:center;cursor:help;';
  badge.textContent = formatImageQualityShort(q);
  badge.title = formatImageQualityTooltip(q);
  container.appendChild(badge);
}

/** Convenience: render a stimulus, convolve with a given PSF, compute IQ in one call. */
function computePreviewImageQualityFromPSF(psf, m, cfg, dxRetMm, mode) {
  var stimulus = renderPreviewStimulus(mode, dxRetMm, cfg.fEye, cfg.logmar);
  if (!stimulus) return null;
  // Correction B: hand off the stimulus kind so FFT padding uses white paper for
  // letter-like stimuli and dark field for night scenes.
  var conv = convolvePreviewStimulus(stimulus, psf, m, undefined, mode);
  var metricMode = isNightLikeStimulus(mode) ? 'night' : 'letters';
  return computeConvolvedImageQuality(stimulus, conv, metricMode);
}

