// src/metrics/multiStimulus.js
//
// MULTI-STIMULUS PREVIEW — extrait de src/app-monolith.js sans modification.
// 11 fonctions (APP=8, DOM=29).

// ============================================================
//  MULTI-STIMULUS PREVIEW
// ------------------------------------------------------------
//  When the "Multi-stimulus mode" checkbox is active, several
//  optotypes / scenes can be displayed simultaneously in the same
//  analysis panel. Each stimulus becomes a sub-row with its own
//  canvas pair, IQ badge and (for Sloan) recognition margin.
// ============================================================

/**
 * Returns the list of stimulus kinds that should be rendered, based on
 * the current UI state. An empty array means "preview is off".
 */
function getSelectedStimulusModes() {
  var multiEl = document.getElementById('cfgPreviewMultiMode');
  if (multiEl && multiEl.checked) {
    var items = document.querySelectorAll('.cfgPreviewMultiItem');
    var list = [];
    for (var i = 0; i < items.length; i++) {
      if (items[i].checked) {
        // Night driving is heavy and has a dedicated preview panel below the
        // matrix (with its own Run/Cancel buttons). Keep it out of
        // multi-stimulus batches so it never blocks the UI when several
        // stimuli are ticked simultaneously.
        if (items[i].value === 'nightDriving') continue;
        list.push(items[i].value);
      }
    }
    return list;
  }
  var sel = document.getElementById('cfgPreviewStimulus');
  var v = sel ? sel.value : 'off';
  return (v === 'off') ? [] : [v];
}

/** True iff at least one stimulus is currently selected. */
function shouldRenderPreview() {
  return getSelectedStimulusModes().length > 0;
}

function _stimulusLabel(kind) {
  var map = {
    letters:             'Letters (EHONC)',
    sloan:               'Sloan letter',
    etdrs:               'ETDRS row',
    tumblingE:           'Tumbling E',
    landoltC:            'Landolt C',
    grating:             'Grating',
    night:               'Night halos',
    nightDriving:        'Night driving',
    reading:             'Reading panel',
    nearReading:         'Near reading chart',
    intermediateScreen:  'Intermediate screen'
  };
  return map[kind] || kind;
}

var _multiRowCounter = 0;
function _createStimulusSubRow(parent, kind, index, deltaText) {
  _multiRowCounter++;
  var wrap = document.createElement('div');
  wrap.style.cssText =
    'display:flex;flex-direction:column;align-items:center;gap:2px;' +
    'padding:4px;background:#ffffff;border:1px solid #e5e7eb;border-radius:6px;';
  var head = document.createElement('div');
  head.style.cssText =
    'display:flex;justify-content:space-between;width:100%;' +
    'font-size:0.7em;color:#334155;font-weight:600;';
  var lbl = document.createElement('span');
  lbl.textContent = _stimulusLabel(kind);
  head.appendChild(lbl);
  if (deltaText) {
    var d = document.createElement('span');
    d.style.color = '#64748b';
    d.style.fontWeight = '500';
    d.textContent = deltaText;
    head.appendChild(d);
  }
  wrap.appendChild(head);
  var canvasWrap = document.createElement('div');
  var canvasId = (parent.id || 'previewParent') + '_sub_' + index + '_' + _multiRowCounter;
  canvasWrap.id = canvasId;
  canvasWrap.style.cssText = 'display:flex;flex-direction:column;align-items:center;';
  wrap.appendChild(canvasWrap);
  parent.appendChild(wrap);
  return { canvasId: canvasId, wrap: wrap };
}

/**
 * Render several stimuli stacked inside the same pair of containers.
 * Each stimulus row has its OWN shared-normalisation across A and B
 * (but not across stimuli, because the intrinsic dynamic ranges
 * differ — e.g. letters ≈ 1, night lights with tight PSF peaks ≫ 1).
 *
 * @param {string} idA, idB
 * @param {Float64Array} psfA, psfB
 * @param {number} m
 * @param {object} cfg
 * @param {number} dxRetMm
 * @param {string[]} stimuli - list of stimulus kinds
 * @param {number} rowW, rowH - display dimensions of each sub-row canvas
 * @returns {{multi:boolean, stimuli:string[], results:Array}}
 */
/**
 * Map a preview container pair to a dedicated IQ summary div + human labels.
 * Returns null if none is declared for this pair.
 */
function _iqSummaryTargetFor(idA, idB) {
  if (idA === 'toricOptotypeBase' && idB === 'toricOptotypeToric')
    return { containerId: 'toricIQSummary', labelA: 'Uncorrected', labelB: 'w/o corneal toricity' };
  if (idA === 'hoaOptotypeWith' && idB === 'hoaOptotypeRemoved')
    return { containerId: 'hoaIQSummary',   labelA: 'With HOA',    labelB: 'HOA removed' };
  return null;
}

/**
 * Helpers to allow preview rendering to use a PSF specific to the stimulus
 * vergence (e.g. near-reading / intermediate screen) instead of the default
 * distance PSF. If no provider is supplied, the default PSF is used.
 */
function previewVergenceFromStimulus(stimulus, fallbackL) {
  if (stimulus && Number.isFinite(stimulus.vergenceD)) return stimulus.vergenceD;
  return Number.isFinite(fallbackL) ? fallbackL : 0.0;
}

function resolvePreviewPSF(defaultPsf, provider, stimulus, fallbackL) {
  if (typeof provider === 'function') {
    var L = previewVergenceFromStimulus(stimulus, fallbackL);
    try {
      var psf = provider(L);
      if (psf) return psf;
    } catch (err) {
      // B4 (audit 2026-05-06) — provider failure was previously silenced
      // entirely, leaving the caller to compute a stale-PSF score with no
      // signal that a fallback occurred. Log the error so future audit
      // sessions can spot recurring provider faults.
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[multiStimulus] PSF provider threw at L=' + L
                   + ' — falling back to defaultPsf:', err && err.message);
      }
    }
  }
  return defaultPsf;
}

function makePreviewPSFProvider(residual, grid, cfg, support, ws, apod) {
  var N = cfg.gridN * cfg.gridN;
  var m = support && support.m ? support.m : cfg.gridN * cfg.padFactor;
  var bufs = {
    r2: precomputeR2(grid.X, grid.Y, N),
    W: new Float64Array(N),
    psfPoly: new Float64Array(m * m),
    tmpResamp: new Float64Array(m * m)
  };

  // Cache by vergence: in multi-stimulus preview mode the same distance PSF
  // may be requested repeatedly for letters / Sloan / ETDRS / night. We
  // return a defensive copy so the cached buffer isn't mutated by the caller.
  var cache = new Map();

  return function(L) {
    L = Number.isFinite(L) ? L : 0.0;
    var key = L.toFixed(4);

    if (cache.has(key)) {
      var cached = cache.get(key);
      // GPT6-P0.1 (round-8 GPT-5.5 audit, 2026-05-08) — preserve _nanRatio
      // across the cache hit. The previous `cached.slice()` dropped the
      // non-enumerable diagnostics, so the SECOND access at the same
      // vergence (a normal multi-stimulus comparison flow) produced a
      // PSF without _nanRatio — and BLOCKED_PSF_PARTIAL_COVERAGE could
      // not fire downstream. The cache miss already used the helper ;
      // the cache hit must too for symmetry.
      return (typeof copyPsfWithDiagnostics === 'function')
               ? copyPsfWithDiagnostics(cached)
               : (cached && cached.slice ? cached.slice() : Float64Array.from(cached || []));
    }

    var psf;
    // Preferred fast path: computeMatrixCellPSF only computes the PSF,
    // whereas computePSFAtVergenceCopy can end up running the full
    // metrics pipeline (MTF/OTF/VSOTF) — wasted work for previews.
    if (typeof computeMatrixCellPSF === 'function' && grid && grid.mask) {
      psf = computeMatrixCellPSF(
        residual,
        grid.mask,
        grid,
        cfg.gridN,
        cfg,
        L,
        support,
        ws,
        apod,
        bufs
      );
    } else {
      psf = computePSFAtVergenceCopy(
        residual,
        grid,
        cfg,
        L,
        support,
        ws,
        apod,
        bufs
      );
    }

    // GPT5-P0.1 (round-7 GPT-5.5 audit, 2026-05-07) — use the diagnostic-
    // preserving copy helper so cached PSFs keep _nanRatio and the
    // downstream BLOCKED_PSF_PARTIAL_COVERAGE guard continues to fire
    // through the multi-stim cache layer.
    var out = (typeof copyPsfWithDiagnostics === 'function')
                ? copyPsfWithDiagnostics(psf)
                : (psf && psf.slice ? psf.slice() : Float64Array.from(psf || []));
    cache.set(key, out);
    return (typeof copyPsfWithDiagnostics === 'function')
             ? copyPsfWithDiagnostics(out)
             : out.slice();
  };
}

function drawMultiStimulusPreview(idA, idB, psfA, psfB, m, cfg, dxRetMm, stimuli, rowW, rowH, psfProviderA, psfProviderB, fallbackVergence) {
  var contA = document.getElementById(idA);
  var contB = document.getElementById(idB);
  if (!contA || !contB) return null;

  // Reset parents
  contA.innerHTML = '';
  contB.innerHTML = '';
  contA.style.display = 'flex';
  contA.style.flexDirection = 'column';
  contA.style.gap = '6px';
  contB.style.display = 'flex';
  contB.style.flexDirection = 'column';
  contB.style.gap = '6px';

  // Stimulus options (inherit from the single-mode sub-selectors when present)
  var letterEl  = document.getElementById('cfgPreviewLetter');
  var orientEl  = document.getElementById('cfgPreviewOrientation');
  var gratingEl = document.getElementById('cfgPreviewGrating');
  var nearDistEl  = document.getElementById('cfgPreviewNearDist');
  var interDistEl = document.getElementById('cfgPreviewInterDist');
  var baseOpts = {
    letter: normalizedSloanLetter(letterEl && letterEl.value),
    orientation: (orientEl && orientEl.value) || 'right',
    gratingOrientation: (gratingEl && gratingEl.value) || 'vertical'
  };
  var darkBgEl = document.getElementById('cfgPreviewDarkBg');
  var darkBg = !!(darkBgEl && darkBgEl.checked);
  var showBadges = !document.getElementById('cfgPreviewShowMetrics')
                || !!document.getElementById('cfgPreviewShowMetrics').checked;

  var results = [];

  for (var i = 0; i < stimuli.length; i++) {
    var kind = stimuli[i];
    // Per-stimulus opts: inject the chosen distance when relevant.
    var opts = Object.assign({}, baseOpts);
    if (kind === 'nearReading') {
      opts.distanceCm = nearDistEl ? parseFloat(nearDistEl.value) || 40 : 40;
    } else if (kind === 'intermediateScreen') {
      opts.distanceCm = interDistEl ? parseFloat(interDistEl.value) || 65 : 65;
    }
    var stim = renderPreviewStimulus(kind, dxRetMm, cfg.fEye, cfg.logmar, opts);
    if (!stim) continue;

    var psfUseA = resolvePreviewPSF(psfA, psfProviderA, stim, fallbackVergence);
    var psfUseB = resolvePreviewPSF(psfB, psfProviderB, stim, fallbackVergence);

    var convA = convolvePreviewStimulus(stim, psfUseA, m, undefined, kind);
    var convB = convolvePreviewStimulus(stim, psfUseB, m, undefined, kind);

    // Per-stimulus shared normalisation (A vs B only)
    var maxA = 0, maxB = 0;
    for (var j = 0; j < convA.data.length; j++) if (convA.data[j] > maxA) maxA = convA.data[j];
    for (var k = 0; k < convB.data.length; k++) if (convB.data[k] > maxB) maxB = convB.data[k];
    var refMax = Math.max(maxA, maxB, 1e-10);

    var metricMode = isNightLikeStimulus(kind) ? 'night' : 'letters';
    var qA = computeConvolvedImageQuality(stim, convA, metricMode);
    var qB = computeConvolvedImageQuality(stim, convB, metricMode);

    var recA = null, recB = null;
    if (kind === 'sloan') {
      recA = computeRecognitionMargin(opts.letter, convA);
      recB = computeRecognitionMargin(opts.letter, convB);
    } else if (kind === 'landoltC' || kind === 'tumblingE') {
      recA = computeOrientationMargin(kind, opts.orientation || 'right', convA, dxRetMm, cfg.fEye, cfg.logmar);
      recB = computeOrientationMargin(kind, opts.orientation || 'right', convB, dxRetMm, cfg.fEye, cfg.logmar);
    }

    var delta = (qA && qB && Number.isFinite(qA.score) && Number.isFinite(qB.score))
      ? (qB.score - qA.score) : NaN;
    var dTxt = Number.isFinite(delta)
      ? ('\u0394 ' + (delta >= 0 ? '+' : '') + delta.toFixed(1))
      : '';

    var rowA = _createStimulusSubRow(contA, kind, i, dTxt);
    var rowB = _createStimulusSubRow(contB, kind, i, dTxt);

    drawPreviewCanvas(rowA.canvasId, convA, kind, rowW, rowH, refMax, darkBg);
    drawPreviewCanvas(rowB.canvasId, convB, kind, rowW, rowH, refMax, darkBg);

    if (showBadges && rowW >= 140 && rowH >= 100) {
      appendPreviewMetricBadge(rowA.canvasId, qA);
      appendPreviewMetricBadge(rowB.canvasId, qB);
      if (recA) appendRecognitionBadge(rowA.canvasId, recA);
      if (recB) appendRecognitionBadge(rowB.canvasId, recB);
    }

    results.push({
      kind: kind, metricMode: metricMode,
      qA: qA, qB: qB,
      recognitionA: recA, recognitionB: recB,
      deltaScore: delta
    });
  }

  if (APP && APP.appState) {
    APP.appState.previewQuality = APP.appState.previewQuality || {};
    APP.appState.previewQuality[idA + '|' + idB] = {
      multi: true, stimuli: stimuli, results: results
    };
  }

  // Render the comparison summary table in its dedicated container, if any.
  var tgt = _iqSummaryTargetFor(idA, idB);
  if (tgt) renderIQSummaryTable(tgt.containerId, tgt.labelA, tgt.labelB, results);

  return { multi: true, stimuli: stimuli, results: results };
}

function drawPairedPreview(idA, idB, psfA, psfB, m, cfg, dxRetMm, mode, displayW, displayH, psfProviderA, psfProviderB, fallbackVergence) {
  // ----- Multi-stimulus mode delegation -----
  var multiEl = document.getElementById('cfgPreviewMultiMode');
  if (multiEl && multiEl.checked) {
    var modes = getSelectedStimulusModes();
    if (!modes.length) return null;
    // Each sub-row takes roughly 90% of the requested single-stimulus height
    // so the stack fits a similar visual footprint.
    var rowH = Math.max(110, Math.round(displayH * 0.95));
    return drawMultiStimulusPreview(
      idA, idB, psfA, psfB, m, cfg, dxRetMm,
      modes, displayW, rowH,
      psfProviderA, psfProviderB, fallbackVergence
    );
  }

  // ----- Single-stimulus mode (legacy path) -----
  // Optional stimulus options read from the dedicated UI selectors.
  // Failing gracefully if the selectors have not been rendered yet.
  var letterEl    = document.getElementById('cfgPreviewLetter');
  var orientEl    = document.getElementById('cfgPreviewOrientation');
  var gratingEl   = document.getElementById('cfgPreviewGrating');
  var nearDistEl  = document.getElementById('cfgPreviewNearDist');
  var interDistEl = document.getElementById('cfgPreviewInterDist');
  var opts = {
    letter: normalizedSloanLetter(letterEl && letterEl.value),
    orientation: (orientEl && orientEl.value) || 'right',
    gratingOrientation: (gratingEl && gratingEl.value) || 'vertical'
  };
  if (mode === 'nearReading') {
    opts.distanceCm = nearDistEl ? parseFloat(nearDistEl.value) || 40 : 40;
  } else if (mode === 'intermediateScreen') {
    opts.distanceCm = interDistEl ? parseFloat(interDistEl.value) || 65 : 65;
  }

  var stimulus = renderPreviewStimulus(mode, dxRetMm, cfg.fEye, cfg.logmar, opts);
  if (!stimulus) return null;

  var psfUseA = resolvePreviewPSF(psfA, psfProviderA, stimulus, fallbackVergence);
  var psfUseB = resolvePreviewPSF(psfB, psfProviderB, stimulus, fallbackVergence);

  var convA = convolvePreviewStimulus(stimulus, psfUseA, m, undefined, mode);
  var convB = convolvePreviewStimulus(stimulus, psfUseB, m, undefined, mode);

  // --- Display normalisation (max of both convolutions) ---
  var maxA = 0, maxB = 0;
  for (var i = 0; i < convA.data.length; i++) if (convA.data[i] > maxA) maxA = convA.data[i];
  for (var j = 0; j < convB.data.length; j++) if (convB.data[j] > maxB) maxB = convB.data[j];
  var refMax = Math.max(maxA, maxB, 1e-10);

  var darkBgEl = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgPreviewDarkBg'));
  var darkBg = !!(darkBgEl && darkBgEl.checked);

  // --- Objective metrics (computed on LINEAR data, not on the canvas) ---
  var metricMode = isNightLikeStimulus(mode) ? 'night' : 'letters';
  var qA = computeConvolvedImageQuality(stimulus, convA, metricMode);
  var qB = computeConvolvedImageQuality(stimulus, convB, metricMode);

  // Single-letter recognition margin (optional, when stimulus is Sloan)
  // Orientation margin (when stimulus is Landolt C or Tumbling E)
  var margA = null, margB = null;
  if (mode === 'sloan') {
    margA = computeRecognitionMargin(opts.letter, convA);
    margB = computeRecognitionMargin(opts.letter, convB);
  } else if (mode === 'landoltC' || mode === 'tumblingE') {
    margA = computeOrientationMargin(mode, opts.orientation || 'right', convA, dxRetMm, cfg.fEye, cfg.logmar);
    margB = computeOrientationMargin(mode, opts.orientation || 'right', convB, dxRetMm, cfg.fEye, cfg.logmar);
  }

  // --- Draw both canvases ---
  drawPreviewCanvas(idA, convA, mode, displayW, displayH, refMax, darkBg);
  drawPreviewCanvas(idB, convB, mode, displayW, displayH, refMax, darkBg);

  // --- Append the metrics badges (threshold relaxed so small previews also get one) ---
  var showBadges = !document.getElementById('cfgPreviewShowMetrics')
                || !!document.getElementById('cfgPreviewShowMetrics').checked;
  if (showBadges && displayW >= 120 && displayH >= 80) {
    appendPreviewMetricBadge(idA, qA);
    appendPreviewMetricBadge(idB, qB);
    if (margA) appendRecognitionBadge(idA, margA);
    if (margB) appendRecognitionBadge(idB, margB);
  }

  // --- Persist in APP state for downstream widgets/exports ---
  var out = {
    mode: mode, metricMode: metricMode,
    stimulus: stimulus,
    convA: convA, convB: convB,
    qA: qA, qB: qB,
    recognitionA: margA, recognitionB: margB,
    deltaScore: (qA && qB && Number.isFinite(qA.score) && Number.isFinite(qB.score))
      ? (qB.score - qA.score) : NaN
  };
  if (APP && APP.appState) {
    APP.appState.previewQuality = APP.appState.previewQuality || {};
    APP.appState.previewQuality[idA + '|' + idB] = out;
  }

  // Render the comparison summary table in its dedicated container, if any.
  var tgt = _iqSummaryTargetFor(idA, idB);
  if (tgt) {
    renderIQSummaryTable(tgt.containerId, tgt.labelA, tgt.labelB, [{
      kind: mode,
      metricMode: metricMode,
      qA: qA, qB: qB,
      recognitionA: margA, recognitionB: margB
    }]);
  }

  return out;
}

/** Small bottom-tagged badge displaying the Sloan recognition margin. */
function appendRecognitionBadge(elementId, rec) {
  var container = document.getElementById(elementId);
  if (!container || !rec) return;
  var el = document.createElement('div');
  var color = '#6b7280';
  if (Number.isFinite(rec.margin)) {
    if (rec.margin >= 0.10) color = '#137333';
    else if (rec.margin >= 0) color = '#b45309';
    else color = '#b91c1c';
  }
  el.style.cssText =
    'margin-top:3px;font-size:0.7em;color:' + color + ';' +
    'background:#f1f5f9;border:1px solid #e5e7eb;border-radius:6px;' +
    'padding:3px 6px;text-align:center;cursor:help;';
  var isOrientation = !!rec.bestOrientation;
  var best = isOrientation ? rec.bestOrientation : rec.bestLetter;
  var label = isOrientation ? 'Orientation margin' : 'Recognition margin';

  el.textContent = label + ': ' +
    (Number.isFinite(rec.margin) ? rec.margin.toFixed(3) : '\u2014') +
    '  (best ' + best + ')';
  var lines = [isOrientation ? 'Orientation correlations:' : 'Sloan correlations:'];
  Object.keys(rec.scores).forEach(function(L) {
    var v = rec.scores[L];
    lines.push('  ' + L + ': ' + (Number.isFinite(v) ? v.toFixed(3) : '\u2014'));
  });
  el.title = lines.join('\n');
  container.appendChild(el);
}

