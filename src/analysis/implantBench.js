// src/analysis/implantBench.js
//
// Analyse "implant seul sur banc optique" (sans cornee reelle, feature-flaggee).
// 5 fonctions.
//
// Dependances runtime : APP.appState, DOM, core/ via hoisting global.
// Extrait de src/app-monolith.js sans modification de code.

// ============================================================
//  IMPLANT-ONLY BENCH ANALYSIS  (feature-flagged)
// ============================================================
async function analyzeImplantOnly(implantEntry, benchOpts) {
  if (!featureEnabled('INTERNAL_IOL_BENCH')) throw new Error('IOL bench feature not enabled');
  benchOpts = benchOpts || {};
  var baseCfg = readRuntimeConfig();
  var cfg = Object.assign({}, baseCfg, {
    fEye:       Number.isFinite(benchOpts.imageDistanceMm) ? benchOpts.imageDistanceMm : 24.0,
    nAq:        Number.isFinite(benchOpts.imageMediumN)    ? benchOpts.imageMediumN    : 1.336,
    sceEnabled: !!benchOpts.useSCE
  });
  var pupilDiamMm = Number(benchOpts.pupilDiamMm || 4.5);
  var grid = buildPupilGrid(pupilDiamMm, cfg.gridN);
  var N = cfg.gridN * cfg.gridN;

  var apod = buildSCEApod(grid, cfg);
  var ws   = createFFTWorkspace(cfg.gridN, cfg.padFactor);
  var support = prepareOpticsSupport(grid, cfg, apod, ws);

  var implantData = implantEntry.data || implantEntry;
  var wi = sampleImplant(implantData, grid.X, grid.Y, N, cfg.sign || 1, cfg.scale || 1);

  var coverage = computeFiniteCoverage(wi, grid.mask);
  if (coverage.pct < 99.5) {
    throw new Error('Implant coverage insufficient for bench analysis: ' + coverage.pct.toFixed(1) + '%');
  }

  // A. Piston+tilt only  (preserves IOL power → through-focus bench)
  var fitPT  = fitPistonTiltOnly(wi, grid.X, grid.Y, grid.mask, N);
  // B. Piston+tilt+defocus (intrinsic quality at best focus)
  var fitPTD = fitPistonTiltDefocus(wi, grid.X, grid.Y, grid.mask, N);

  // C. IOL power estimates: central zone vs full pupil
  var powerParabolic = iolPowerParabolic(fitPTD.coeff);
  var powerCentral   = iolPowerCentral(wi, grid.X, grid.Y, grid.mask, N, 1.5);

  var wfNoPT      = new Float64Array(N);
  var wfBestFocus = new Float64Array(N);
  for (var i = 0; i < N; i++) {
    wfNoPT[i]      = wi[i] - fitPT.fit[i];
    wfBestFocus[i] = wi[i] - fitPTD.fit[i];
  }

  var bufs = {
    r2:        precomputeR2(grid.X, grid.Y, N),
    W:         new Float64Array(N),
    psfPoly:   support.poly ? new Float64Array(support.m * support.m) : null,
    tmpResamp: support.poly ? new Float64Array(support.m * support.m) : null
  };

  // Best-focus intrinsic quality (defocus removed)
  var bestFocusMetrics = cloneMetricsForStorage(
    computeOpticalMetricsAtVergence(wfBestFocus, grid, cfg, 0, support, ws, apod, bufs)
  );

  // ── Through-focus sweep using wfNoPT (full IOL power preserved) ──
  // The defocus fit coeff a3 (µm/mm²) gives the average IOL power.
  // Convert to vergence: paraxial OPD ≈ L_D * r²/2 (µm, r in mm)
  // so a3 = L_D/2  →  L_center = 2 * a3
  // We center the sweep around this vergence so the far-focus region is
  // well-covered and multifocal additions (intermediate, near) are visible.
  var a3_defocus = fitPTD.coeff[3];
  var L_center = 2.0 * a3_defocus;  // approximate center vergence in D

  // Default sweep: from (center + 1D) to (center - 4D) at 0.1D steps
  // Sign-inverted bench convention: far focus = +, near = -
  var userVergMin  = Number.isFinite(benchOpts.vergMin)  ? benchOpts.vergMin  :  1.0;
  var userVergMax  = Number.isFinite(benchOpts.vergMax)  ? benchOpts.vergMax  : -4.0;
  var vergStep     = Number.isFinite(benchOpts.vergStep) ? benchOpts.vergStep :  0.10;
  var vergA = L_center + userVergMin;
  var vergB = L_center + userVergMax;
  var vergMin = Math.min(vergA, vergB);
  var vergMax = Math.max(vergA, vergB);
  var vergences = buildVergenceList(vergMin, vergMax, vergStep);

  var tf = await sweepThroughFocus(
    wfNoPT, grid, cfg, vergences, null,
    support.psfDL, support.dxRetMm, support.m,
    null, ws, apod, support
  );

  // Use L_center as initial far-focus reference for bench peak detection.
  // Then refine: if a far peak is found, use it as the true reference.
  var focusSummary = computeIOLBenchFocusSummary(tf.tfRows, Math.min(vergMin, vergMax), Math.max(vergMin, vergMax), L_center);
  // Refine farRef if a far peak was detected on MTF50
  var detectedFar = focusSummary.mtf50 && focusSummary.mtf50.farPeak;
  if (detectedFar && Math.abs(detectedFar.vergence - L_center) > 0.15) {
    // Re-run with refined far reference
    focusSummary = computeIOLBenchFocusSummary(tf.tfRows, Math.min(vergMin, vergMax), Math.max(vergMin, vergMax), detectedFar.vergence);
  }
  var mtf50Peak = focusSummary.mtf50 && focusSummary.mtf50.bestPeak ? focusSummary.mtf50.bestPeak : tf.tfRows[tf.bestIdx];
  var peakMetrics = cloneMetricsForStorage(
    computeOpticalMetricsAtVergence(wfNoPT, grid, cfg, mtf50Peak.vergence, support, ws, apod, bufs)
  );

  var rawFreqs = Array.isArray(benchOpts.mtfFreqs) && benchOpts.mtfFreqs.length ? benchOpts.mtfFreqs.slice() : [10, 25, 50, 100, 150, 200];
  var nyquist = 0.5 / Math.max(peakMetrics.dxRetMm || support.dxRetMm, 1e-12);
  var mtfFreqs = rawFreqs.filter(function(f) { return Number.isFinite(f) && f > 0 && f < 0.98 * nyquist; });
  if (!mtfFreqs.length) {
    var f1 = Math.max(5, Math.round(nyquist * 0.15));
    var f2 = Math.max(f1 + 5, Math.round(nyquist * 0.35));
    var f3 = Math.max(f2 + 5, Math.round(nyquist * 0.60));
    mtfFreqs = [f1, f2, f3].filter(function(v, i, a) { return v < 0.98 * nyquist && a.indexOf(v) === i; });
  }

  var bestFocusImage = computeIOLBenchImageSummary(bestFocusMetrics, support, mtfFreqs);
  var peakImage = computeIOLBenchImageSummary(peakMetrics, support, mtfFreqs);

  var previewKind = benchOpts.previewKind || 'letters';
  var stimulusBest = previewKind !== 'off' ? renderPreviewStimulus(previewKind, bestFocusMetrics.dxRetMm, cfg.fEye, 0.0) : null;
  var stimulusPeak = previewKind !== 'off' ? renderPreviewStimulus(previewKind, peakMetrics.dxRetMm, cfg.fEye, 0.0) : null;
  var bestPreview = stimulusBest ? convolvePreviewStimulus(stimulusBest, bestFocusMetrics.psf, support.m) : null;
  var peakPreview = stimulusPeak ? convolvePreviewStimulus(stimulusPeak, peakMetrics.psf, support.m) : null;

  // Identify far-focus vergence for the "addition" axis
  var farPeakVergence = L_center;
  if (focusSummary.mtf50 && focusSummary.mtf50.farPeak) {
    farPeakVergence = focusSummary.mtf50.farPeak.vergence;
  }

  return {
    mode: 'implant_only_bench',
    implantId: implantEntry.id || null,
    implantName: implantEntry.name || implantEntry.filename || 'Implant',
    implantColor: implantEntry.color || '#e94560',
    pupilDiamMm:     pupilDiamMm,
    imageDistanceMm: cfg.fEye,
    imageMediumN:    cfg.nAq,
    coverage:        coverage,
    fitPTCoeff:      fitPT.coeff,
    fitPTDCoeff:     fitPTD.coeff,
    L_center:        L_center,
    farPeakVergence: farPeakVergence,
    iolPower: {
      parabolic: { power: powerParabolic, a3: fitPTD.coeff[3] },
      central:   powerCentral
    },
    bestFocusMetrics: bestFocusMetrics,
    bestFocusImage:   bestFocusImage,
    throughFocus:    tf,
    focusSummary:    focusSummary,
    throughFocusPeak: mtf50Peak,
    peakMetric:      'mtf50',
    peakMetrics:     peakMetrics,
    peakImage:       peakImage,
    mtfFreqs:        mtfFreqs,
    previewKind:     previewKind,
    bestPreview:     bestPreview,
    peakPreview:     peakPreview,
    support:         support,
    cfg:             { wavelength: cfg.wavelength, polyEnabled: !!cfg.polyEnabled }
  };
}

function benchFreqMapToArray(freqMap) {
  if (!freqMap) return [];
  if (Array.isArray(freqMap)) return freqMap.slice();
  return Object.keys(freqMap)
    .map(function(k) { return Number(k); })
    .filter(Number.isFinite)
    .sort(function(a, b) { return a - b; })
    .map(function(freq) { return { freq: freq, mtf: freqMap[freq] }; });
}

function computeIOLBenchImageSummary(metrics, support, radialFreqs) {
  radialFreqs = radialFreqs || [10, 25, 50, 100, 150, 200];
  return {
    strehl: metrics.strehl,
    vsotf: metrics.vsotf,
    vsotfRaw: metrics.vsotfRaw,
    logVsotf: metrics.logVsotf,
    mtf20: metrics.mtf20,
    mtf50: metrics.mtf50,
    mtf100: metrics.mtf100,
    mtfa: metrics.mtfa,
    ee10: metrics.ee10,
    ee20: metrics.ee20,
    ee50: metrics.ee50,
    halo: metrics.haloRatio_25_150,
    radialMTF: benchFreqMapToArray(sampleMTFradial(metrics.mtf, support.m, metrics.dxRetMm, radialFreqs, 64)),
    anisotropy: {
      20:  computeMTFAnisotropy(metrics.mtf, support.m, metrics.dxRetMm, 20),
      50:  computeMTFAnisotropy(metrics.mtf, support.m, metrics.dxRetMm, 50),
      100: computeMTFAnisotropy(metrics.mtf, support.m, metrics.dxRetMm, 100)
    }
  };
}

/**
 * Bench peak-picking: works on addition relative to farRef.
 * Windows (in D of addition from far focus):
 *   far:          [-0.50, +0.75]
 *   intermediate: [+0.75, +2.25]
 *   near:         [+2.25, maxAdd]
 */
function pickBenchPeaksTF(tfRows, key, farRef, vergMin, vergMax) {
  var addMin = vergMin - farRef;
  var addMax = vergMax - farRef;
  var farPeak  = pickWindowPeak(tfRows, key, farRef - 0.50, farRef + 0.75);
  var intPeak  = pickWindowPeak(tfRows, key, farRef + 0.75, farRef + 2.25);
  var nearPeak = pickWindowPeak(tfRows, key, farRef + 2.25, vergMax);
  return { farPeak: farPeak, intPeak: intPeak, nearPeak: nearPeak };
}

function computeIOLBenchFocusSummary(tfRows, vergMin, vergMax, farRef) {
  // farRef: absolute vergence of the far-focus reference
  // If not provided, fall back to the legacy clinical logic
  var useBench = Number.isFinite(farRef);

  var out = {};
  var fields = ['mtf20', 'mtf50', 'mtf100', 'mtfa', 'strehl', 'vsotf'];
  for (var fi = 0; fi < fields.length; fi++) {
    var field = fields[fi];
    var peaks = useBench
      ? pickBenchPeaksTF(tfRows, field, farRef, vergMin, vergMax)
      : pickClinicalPeaksTF(tfRows, field, vergMin, vergMax);
    var bestIdx = bestIdxForField(tfRows, field);
    var bestPeak = {
      idx: bestIdx,
      vergence: tfRows[bestIdx].vergence,
      value: tfRows[bestIdx][field]
    };
    // For bench: reference peak = far peak (DOF measured around far)
    var refPeak = peaks.farPeak || bestPeak;
    out[field] = {
      farPeak: peaks.farPeak,
      intPeak: peaks.intPeak,
      nearPeak: peaks.nearPeak,
      bestPeak: bestPeak,
      referencePeak: refPeak,
      dof50: depthOfFocusAroundPeak(tfRows, field, refPeak, 0.5),
      dof80: depthOfFocusAroundPeak(tfRows, field, refPeak, 0.8),
      auc: tfAUC(tfRows, field),
      valleyDI: computeValleyBetweenPeaks(tfRows, field, peaks.farPeak, peaks.intPeak),
      valleyIN: computeValleyBetweenPeaks(tfRows, field, peaks.intPeak, peaks.nearPeak),
      focusShift: useBench ? NaN : computeFarFocusShift(tfRows, field)
    };
  }
  out.localPeaksMTF50 = findLocalPeaksTF(tfRows, 'mtf50', 0.002, 1).map(function(p) {
    return { idx: p.idx, vergence: p.vergence, value: p.value };
  });
  out.localPeaksMTFa = findLocalPeaksTF(tfRows, 'mtfa', 0.002, 1).map(function(p) {
    return { idx: p.idx, vergence: p.vergence, value: p.value };
  });
  return out;
}

