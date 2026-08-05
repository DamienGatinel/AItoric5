// src/ui/analysisBindings.js
//
// Extrait de src/app-monolith.js sans modification.
// 1 fonctions.
// Contient des bindings event top-level (on(...), document.addEventListener, etc.) :
// doit etre charge APRES app-monolith.js pour que APP, PlotlyLib, les fonctions
// appelees soient definies.

// ============================================================
//  ANALYSIS SECTION BINDINGS (toric / HOA / SA / perfect cornea)
// ============================================================
function bindAnalysisSectionUI() {
  const cbAstig = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgToricEnable'));
  const cbHOA = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgHOAEnable'));
  const cbSA = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgCorrectSA'));
  const sliderSA = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgSAFixedValue'));
  const labelSA = /** @type {HTMLElement|null} */ (document.getElementById('saFixedVal'));
  const cbPerfect = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgComparePerfectCornea'));

  // Toric checkbox: activate section visually + auto-expand
  if (cbAstig) on(cbAstig, 'change', function() {
    _activateSection('sectionToricBenefit', (/** @type {HTMLInputElement} */ (this)));
  });

  // HOA checkbox: activate section + auto-check toric (HOA implies toric as baseline)
  if (cbHOA) on(cbHOA, 'change', function() {
    _activateSection('sectionHOAImpact', (/** @type {HTMLInputElement} */ (this)));
    if ((/** @type {HTMLInputElement} */ (this)).checked && cbAstig) {
      cbAstig.checked = true;
      _activateSection('sectionToricBenefit', cbAstig);
    }
  });

  // SA checkbox ↔ Fixed SA slider linkage
  if (cbSA) on(cbSA, 'change', function() {
    if ((/** @type {HTMLInputElement} */ (this)).checked && sliderSA) {
      sliderSA.value = '0';
      if (labelSA) labelSA.textContent = '+0.00 µm';
    }
  });
  if (sliderSA) on(sliderSA, 'input', function() {
    const val = parseFloat((/** @type {HTMLInputElement} */ (this)).value);
    if (Math.abs(val) > 0.001 && cbSA) cbSA.checked = false;
  });

  // Perfect cornea checkbox linkage
  if (cbHOA) on(cbHOA, 'change', function() {
    if (!(/** @type {HTMLInputElement} */ (this)).checked && cbPerfect && cbPerfect.checked) cbPerfect.checked = false;
  });
  if (cbPerfect) on(cbPerfect, 'change', function() {
    if ((/** @type {HTMLInputElement} */ (this)).checked) {
      if (cbHOA) { cbHOA.checked = true; _activateSection('sectionHOAImpact', cbHOA); }
      if (cbAstig) { cbAstig.checked = true; _activateSection('sectionToricBenefit', cbAstig); }
    }
  });

  // ── Preview stimulus: toggle conditional sub-controls ──
  var _previewStimSel = document.getElementById('cfgPreviewStimulus');
  function _updatePreviewSubcontrols() {
    var kind = _previewStimSel ? _previewStimSel.value : 'letters';
    var multiOn = !!(document.getElementById('cfgPreviewMultiMode') || {}).checked;
    // When multi mode is ON we expose sub-controls regardless of primary
    // selector, because several stimulus kinds may be active at once.
    function anyMultiChecked(val) {
      var items = document.querySelectorAll('.cfgPreviewMultiItem');
      for (var i = 0; i < items.length; i++) if (items[i].value === val && items[i].checked) return true;
      return false;
    }
    var showSloan   = (kind === 'sloan')     || (multiOn && anyMultiChecked('sloan'));
    var showOrient  = (kind === 'tumblingE' || kind === 'landoltC')
                   || (multiOn && (anyMultiChecked('tumblingE') || anyMultiChecked('landoltC')));
    var showGrating = (kind === 'grating')   || (multiOn && anyMultiChecked('grating'));
    var showNear    = (kind === 'nearReading')
                   || (multiOn && anyMultiChecked('nearReading'));
    var showInter   = (kind === 'intermediateScreen')
                   || (multiOn && anyMultiChecked('intermediateScreen'));
    var wSloan   = document.getElementById('cfgPreviewSloanWrap');
    var wOrient  = document.getElementById('cfgPreviewOrientWrap');
    var wGrating = document.getElementById('cfgPreviewGratingWrap');
    var wNear    = document.getElementById('cfgPreviewNearWrap');
    var wInter   = document.getElementById('cfgPreviewInterWrap');
    if (wSloan)   wSloan.style.display   = showSloan   ? '' : 'none';
    if (wOrient)  wOrient.style.display  = showOrient  ? '' : 'none';
    if (wGrating) wGrating.style.display = showGrating ? '' : 'none';
    if (wNear)    wNear.style.display    = showNear    ? '' : 'none';
    if (wInter)   wInter.style.display   = showInter   ? '' : 'none';
  }
  if (_previewStimSel) {
    _previewStimSel.addEventListener('change', _updatePreviewSubcontrols);
    _updatePreviewSubcontrols();
  }

  // ── Reflect the chosen working distance as a vergence readout ──
  function _updateDistanceVergenceReadout() {
    function fmtVerg(cm) {
      if (!Number.isFinite(cm) || cm <= 0) return '—';
      var v = (typeof vergenceFromDistanceCm === 'function')
        ? vergenceFromDistanceCm(cm)
        : (Math.round((-100 / cm) * 4) / 4);
      return (v >= 0 ? '+' : '') + v.toFixed(2) + ' D';
    }
    var nDist = document.getElementById('cfgPreviewNearDist');
    var nOut  = document.getElementById('cfgPreviewNearVergence');
    if (nDist && nOut) {
      var cm = parseFloat(nDist.value);
      nOut.innerHTML = '<strong>Working vergence:</strong> ' + fmtVerg(cm) +
        ' at spectacle plane · drives PSF used for convolution.';
    }
    var iDist = document.getElementById('cfgPreviewInterDist');
    var iOut  = document.getElementById('cfgPreviewInterVergence');
    if (iDist && iOut) {
      var cmi = parseFloat(iDist.value);
      iOut.innerHTML = '<strong>Working vergence:</strong> ' + fmtVerg(cmi) +
        ' at spectacle plane · drives PSF used for convolution.';
    }
  }
  var _nearDistEl  = document.getElementById('cfgPreviewNearDist');
  var _interDistEl = document.getElementById('cfgPreviewInterDist');
  if (_nearDistEl)  _nearDistEl.addEventListener('change',  _updateDistanceVergenceReadout);
  if (_interDistEl) _interDistEl.addEventListener('change', _updateDistanceVergenceReadout);
  _updateDistanceVergenceReadout();

  // ── Matrix stimulus selectors ──────────────────────────────
  //   - In "Optotypes — all vergences" mode: a single-select
  //     dropdown is shown (letters / sloan / etdrs / tumblingE /
  //     landoltC / grating) and APP.uiState.matrixStimulus
  //     holds the currently chosen kind.
  //   - In "Distance optotypes only" mode: a checkbox panel is
  //     shown (same 6 kinds + night halos + night driving).
  //     APP.uiState.matrixMultiStimuli holds the ordered list of
  //     enabled kinds; the matrix then stacks one row per stimulus
  //     for every visible correction mode.
  // ───────────────────────────────────────────────────────────
  APP.uiState = APP.uiState || {};
  if (!APP.uiState.matrixStimulus) APP.uiState.matrixStimulus = 'letters';
  // nightDriving is no longer a valid in-matrix stimulus (too slow to sweep
  // across all pupils/vergences). It is now exposed only through the
  // dedicated "Night driving preview" panel below the matrix.
  if (APP.uiState.matrixStimulus === 'nightDriving') APP.uiState.matrixStimulus = 'letters';
  if (!Array.isArray(APP.uiState.matrixMultiStimuli) || !APP.uiState.matrixMultiStimuli.length) {
    APP.uiState.matrixMultiStimuli = [
      'letters', 'sloan', 'etdrs', 'tumblingE', 'landoltC',
      'grating', 'night'
    ];
  }

  function _matrixIsDistanceOnly() {
    // Source of truth after a computation has run:
    if (APP.appState && APP.appState.optotype && typeof APP.appState.optotype.distanceOnly === 'boolean') {
      return APP.appState.optotype.distanceOnly;
    }
    // Fallback: the currently selected "Outputs to compute" value.
    var sel = document.getElementById('cfgCompareOutputs');
    return !!(sel && sel.value === 'optotype_distance');
  }

  function _syncMatrixStimulusUIVisibility() {
    var distanceOnly = _matrixIsDistanceOnly();
    var singleSel = document.getElementById('matStimSingleSel');
    var multiWrap = document.getElementById('matStimMultiWrap');
    if (singleSel) singleSel.style.display = distanceOnly ? 'none' : '';
    if (multiWrap) multiWrap.style.display = distanceOnly ? 'inline-block' : 'none';
  }
  // Expose for post-compute synchronisation from plotOptotypeMatrix
  APP.uiState._syncMatrixStimulusUIVisibility = _syncMatrixStimulusUIVisibility;
  APP.uiState._updateMatrixIQMetricOptions   = _updateMatrixIQMetricOptions;

  function _updateMatrixIQMetricOptions() {
    var sel = document.getElementById('matrixIQMetricSelect');
    if (!sel) return;
    var stim = APP.uiState.matrixStimulus || 'letters';
    // In multi-stimulus mode we don't know which stimulus will own the
    // readability badge, so we expose the union of letter-like metrics
    // (the most common case) and keep the selected option if still valid.
    var distanceOnly = _matrixIsDistanceOnly();
    var useNight = !distanceOnly && stim === 'night';
    var opts;
    if (useNight) {
      opts = [
        ['score',         'Night IQ /100'],
        ['ssim',          'SSIM'],
        ['corr',          'Shape corr. (NCC)'],
        ['peakRetention', 'Peak retention'],
        ['haloPenalty',   'Halo penalty']
      ];
    } else {
      opts = [
        ['score',                   'Readability /100'],
        ['ssim',                    'SSIM'],
        ['corr',                    'Shape corr. (NCC)'],
        ['strokeContrastRetention', 'Stroke contrast'],
        ['edgeRetention',           'Edge retention'],
        ['inkLeakage',              'Ink leakage (smear)']
      ];
    }
    var prevVal = sel.value;
    sel.innerHTML = opts.map(function(o) {
      return '<option value="' + o[0] + '">' + o[1] + '</option>';
    }).join('');
    if (Array.from(sel.options).some(function(o) { return o.value === prevVal; })) sel.value = prevVal;
    else sel.value = 'score';
  }

  // Single-select dropdown (all-vergences mode)
  var _matStimSingleSel = document.getElementById('matStimSingleSel');
  if (_matStimSingleSel) {
    // Initialise from current state
    if (Array.from(_matStimSingleSel.options).some(function(o) { return o.value === APP.uiState.matrixStimulus; })) {
      _matStimSingleSel.value = APP.uiState.matrixStimulus;
    }
    _matStimSingleSel.addEventListener('change', function() {
      var newStim = this.value || 'letters';
      if (APP.uiState.matrixStimulus === newStim) return;
      APP.uiState.matrixStimulus = newStim;
      // Keep legacy buttons + distance-only radios in sync so the UI agrees
      // across modes when switching between "all vergences" and "distance only".
      document.querySelectorAll('.mat-stim-btn').forEach(function(b) {
        b.classList.toggle('active', b.dataset.stim === newStim);
      });
      document.querySelectorAll('.matStimMultiItem').forEach(function(r) {
        r.checked = (r.value === newStim);
      });
      if (typeof _syncMultiSummaryLabel === 'function') _syncMultiSummaryLabel();
      _updateMatrixIQMetricOptions();
      if (typeof rerenderOptotypeMatrix === 'function' && APP.appState.optotype) {
        rerenderOptotypeMatrix();
      }
    });
  }

  // Single-select radios in the distance-only palette.
  // Only one stimulus is rendered at a time — switching picks a new kind and
  // triggers a cheap matrix re-render (per-cell convolution, cache-aware).
  function _matStimShortLabelForSummary(kind) {
    switch (kind) {
      case 'letters':      return 'Letters (EHONC)';
      case 'sloan':        return 'Sloan single letter';
      case 'etdrs':        return 'ETDRS row';
      case 'tumblingE':    return 'Tumbling E';
      case 'landoltC':     return 'Landolt C';
      case 'grating':      return 'Sine grating';
      case 'night':        return 'Night halos';
      case 'nightDriving': return 'Night driving scene';
      default:             return String(kind || '');
    }
  }
  function _syncMultiSummaryLabel() {
    var lbl = document.getElementById('matStimMultiSummaryLabel');
    if (lbl) lbl.textContent = _matStimShortLabelForSummary(APP.uiState.matrixStimulus);
  }
  _syncMultiSummaryLabel();

  document.querySelectorAll('.matStimMultiItem').forEach(function(cb) {
    // Make sure the initial checked radio matches APP.uiState.matrixStimulus
    if (cb.value === APP.uiState.matrixStimulus) cb.checked = true;
    cb.addEventListener('change', function() {
      if (!this.checked) return;
      var newStim = this.value || 'letters';
      if (APP.uiState.matrixStimulus === newStim) return;
      APP.uiState.matrixStimulus = newStim;
      _syncMultiSummaryLabel();
      // Keep the all-vergences single-select + legacy buttons in sync
      var sglSel = document.getElementById('matStimSingleSel');
      if (sglSel && Array.from(sglSel.options).some(function(o) { return o.value === newStim; })) {
        sglSel.value = newStim;
      }
      document.querySelectorAll('.mat-stim-btn').forEach(function(b) {
        b.classList.toggle('active', b.dataset.stim === newStim);
      });
      _updateMatrixIQMetricOptions();
      if (typeof rerenderOptotypeMatrix === 'function' && APP.appState.optotype) {
        rerenderOptotypeMatrix();
      }
    });
  });

  // Legacy buttons (kept hidden) — still update state for callers that read
  // their active class, but don't trigger user-visible behaviour.
  document.querySelectorAll('.mat-stim-btn').forEach(function(btn) {
    btn.addEventListener('click', function() {
      var newStim = this.dataset.stim || 'letters';
      if (APP.uiState.matrixStimulus === newStim) return;
      APP.uiState.matrixStimulus = newStim;
      document.querySelectorAll('.mat-stim-btn').forEach(function(b) {
        b.classList.toggle('active', b.dataset.stim === newStim);
      });
      if (_matStimSingleSel && Array.from(_matStimSingleSel.options).some(function(o) { return o.value === newStim; })) {
        _matStimSingleSel.value = newStim;
      }
      _updateMatrixIQMetricOptions();
      if (typeof rerenderOptotypeMatrix === 'function' && APP.appState.optotype) {
        rerenderOptotypeMatrix();
      }
    });
  });

  // Re-sync visibility when the "Outputs to compute" selector changes
  var _compareOutputsSel = document.getElementById('cfgCompareOutputs');
  if (_compareOutputsSel) {
    _compareOutputsSel.addEventListener('change', function() {
      _syncMatrixStimulusUIVisibility();
      _updateMatrixIQMetricOptions();
    });
  }
  _syncMatrixStimulusUIVisibility();

  // ── Matrix IQ metric selector (redraw on change) ──
  var _matrixIQSel = document.getElementById('matrixIQMetricSelect');
  if (_matrixIQSel) {
    _matrixIQSel.addEventListener('change', function() {
      if (typeof rerenderOptotypeMatrix === 'function' && APP.appState.optotype) {
        rerenderOptotypeMatrix();
      }
    });
  }

  // ── Readability weights: live propagation to all cached IQ objects ──
  function _updateReadabilityPositiveSum() {
    var w = getReadabilityWeights();
    var s = (w.shapeMatch || 0) + (w.letterRecog || 0) + (w.topologyMatch || 0)
          + (w.corr || 0) + (w.ssim || 0) + (w.gradCoherence || 0)
          + (w.edgeSharpness || 0) + (w.laplacianSharpness || 0)
          + (w.midFreqEnergy || 0) + (w.edge || 0) + (w.contrast || 0);
    var el = document.getElementById('cfgRWPositiveSum');
    if (el) el.textContent = s.toFixed(2);
    var p = (w.smear || 0) + (w.bgInhomogeneity || 0) + (w.strokeInhomogeneity || 0)
          + (w.ghostBroad || 0) + (w.ghostSharp || 0) + (w.anisotropyPenalty || 0)
          + (w.bgFarDispersion || 0);
    if (el) el.title = 'Positive (benefit) sum: ' + s.toFixed(2)
                     + '   |   Penalty sum: ' + p.toFixed(2);
  }

  // Expose globally so other modules (e.g. calibrationTool) can trigger
  // a full matrix re-score after toggling the calibrated-score override.
  window._reapplyReadabilityWeightsEverywhere = _reapplyReadabilityWeightsEverywhere;

  function _reapplyReadabilityWeightsEverywhere() {
    var weights = getReadabilityWeights();
    // 1) Matrix cell cache (LRU map of subCanvas objects)
    try {
      if (APP.cache && APP.cache.matrixCell && APP.cache.matrixCell.optotype) {
        for (var entry of APP.cache.matrixCell.optotype.values()) {
          if (entry && entry._iq) {
            applyReadabilityWeights(entry._iq, weights);
            entry._iqScore = Number.isFinite(entry._iq.score) ? entry._iq.score : null;
          }
        }
      }
    } catch (e) { /* older browsers: for..of on Map might throw, ignore */ }

    // 2) Toric / HOA preview quality state
    if (APP.appState && APP.appState.previewQuality) {
      Object.keys(APP.appState.previewQuality).forEach(function(key) {
        var entry = APP.appState.previewQuality[key];
        if (!entry) return;
        if (entry.qA) applyReadabilityWeights(entry.qA, weights);
        if (entry.qB) applyReadabilityWeights(entry.qB, weights);
        if (entry.results && entry.results.length) {
          entry.results.forEach(function(r) {
            if (r && r.qA) applyReadabilityWeights(r.qA, weights);
            if (r && r.qB) applyReadabilityWeights(r.qB, weights);
          });
        }
        // Refresh the IQ summary table if the pair has one
        var parts = key.split('|');
        var idA = parts[0], idB = parts[1];
        var tgt = (typeof _iqSummaryTargetFor === 'function') ? _iqSummaryTargetFor(idA, idB) : null;
        if (tgt && typeof renderIQSummaryTable === 'function') {
          var rows = entry.multi
            ? entry.results
            : [{
                kind: entry.mode, metricMode: entry.metricMode,
                qA: entry.qA, qB: entry.qB,
                recognitionA: entry.recognitionA, recognitionB: entry.recognitionB
              }];
          renderIQSummaryTable(tgt.containerId, tgt.labelA, tgt.labelB, rows);
        }
      });
    }

    // 3) Trigger a matrix redraw (reuses cached subCanvas, just re-draws badges)
    if (typeof rerenderOptotypeMatrix === 'function' && APP.appState && APP.appState.optotype) {
      rerenderOptotypeMatrix();
    }
    // 4) Refresh the Reading TF chart so its thumbnails / curve pick up
    //    the new scores (heuristic / calibrated / weight changes).
    if (typeof window !== 'undefined' && typeof window.renderReadingTFTab === 'function') {
      try { window.renderReadingTFTab(); } catch (e) { /* tab not visible yet */ }
    }
    _updateReadabilityPositiveSum();
  }

  document.querySelectorAll('.cfgRW').forEach(function(inp) {
    inp.addEventListener('change', _reapplyReadabilityWeightsEverywhere);
    inp.addEventListener('input',  _reapplyReadabilityWeightsEverywhere);
  });

  var _rwReset = document.getElementById('cfgRWReset');
  if (_rwReset) {
    _rwReset.addEventListener('click', function() {
      document.querySelectorAll('.cfgRW').forEach(function(inp) {
        var d = inp.getAttribute('data-default');
        if (d != null) inp.value = d;
      });
      _reapplyReadabilityWeightsEverywhere();
    });
  }
  _updateReadabilityPositiveSum();

  // ── Matrix cell tooltip (hover to show all sub-metrics) ──
  var _matCanvas = document.getElementById('canvasMatrix');
  if (_matCanvas) {
    var _tipEl = null;
    function _ensureTip() {
      if (_tipEl) return _tipEl;
      _tipEl = document.createElement('div');
      _tipEl.id = 'matrixCellTooltip';
      _tipEl.style.cssText =
        'position:fixed;z-index:9999;pointer-events:none;display:none;' +
        'background:#0f172a;color:#f8fafc;padding:6px 8px;border-radius:6px;' +
        'font-size:0.72em;line-height:1.4;box-shadow:0 2px 10px rgba(0,0,0,0.25);' +
        'max-width:260px;white-space:pre;';
      document.body.appendChild(_tipEl);
      return _tipEl;
    }
    function _findCellAt(clientX, clientY) {
      if (!APP.uiState || !APP.uiState.matrixCellMap) return null;
      var rect = _matCanvas.getBoundingClientRect();
      var sx = _matCanvas.width / rect.width, sy = _matCanvas.height / rect.height;
      var cx = (clientX - rect.left) * sx, cy = (clientY - rect.top) * sy;
      for (var i = 0; i < APP.uiState.matrixCellMap.length; i++) {
        var c = APP.uiState.matrixCellMap[i];
        if (cx >= c.x && cx < c.x + c.w && cy >= c.y && cy < c.y + c.h) return c;
      }
      return null;
    }
    function _subCanvasForCell(cell) {
      // Retrieve the cached subCanvas (with _iq) from the optotype LRU cache.
      if (!cell || !cell.ckBase) return null;
      var store = APP.appState.optotype;
      if (!store) return null;
      var _monoSel = document.getElementById('monoSASelect');
      var _saUm6 = _monoSel ? parseFloat(_monoSel.value) : 0.0;
      var _neuralEl = document.getElementById('cfgNeuralPSF');
      var _neural = _neuralEl ? _neuralEl.checked : false;
      var mKey = _monoCellKey(cell.resIdx, cell.modeKey, cell.vergIdx);
      var isMono = APP.uiState.monoClickedCells && APP.uiState.monoClickedCells.has(mKey);
      var suffix = (isMono ? ('monoeq' + _saUm6.toFixed(2)) : '') + (_neural ? 'neural' : '');
      var ck = matrixCellKey(cell.ckBase.impId, cell.ckBase.pupil, cell.ckBase.mode,
                             cell.vergence, store.cfg.logmar + suffix);
      return APP.cache.matrixCell.optotype.get(ck) || null;
    }
    _matCanvas.addEventListener('mousemove', function(ev) {
      var cell = _findCellAt(ev.clientX, ev.clientY);
      var tip = _ensureTip();
      if (!cell) { tip.style.display = 'none'; return; }
      var sub = _subCanvasForCell(cell);
      if (!sub || !sub._iq) { tip.style.display = 'none'; return; }
      var q = sub._iq;
      var lines = [];
      var _stimLbl = (q.mode === 'night') ? 'Night scene' : 'Letters';
      lines.push('Pupil '  + (cell.ckBase ? cell.ckBase.pupil.toFixed(1) : '?') + ' mm · '
               + 'Mode '   + cell.modeKey + ' · '
               + 'Verg '   + (cell.vergence >= 0 ? '+' : '') + cell.vergence.toFixed(2) + ' D · '
               + _stimLbl);
      lines.push('');
      if (q.mode === 'night') {
        lines.push('Night IQ:        ' + (Number.isFinite(q.score) ? q.score.toFixed(0) + ' /100' : '—'));
        lines.push('SSIM:            ' + (Number.isFinite(q.ssim) ? q.ssim.toFixed(3) : '—'));
        lines.push('Shape corr NCC:  ' + (Number.isFinite(q.corr) ? q.corr.toFixed(3) : '—'));
        lines.push('Peak retention:  ' + (Number.isFinite(q.peakRetention) ? q.peakRetention.toFixed(3) : '—'));
        lines.push('Halo penalty:    ' + (Number.isFinite(q.haloPenalty) ? q.haloPenalty.toFixed(3) : '—'));
      } else {
        lines.push('Readability:     ' + (Number.isFinite(q.score) ? q.score.toFixed(0) + ' /100' : '—'));
        lines.push('Shape match:     ' + (Number.isFinite(q.shapeMatch)  ? q.shapeMatch.toFixed(3)  : '—'));
        lines.push('Letter recog:    ' + (Number.isFinite(q.letterRecog) ? q.letterRecog.toFixed(3) : '—'));
        lines.push('Phase coherence: ' + (Number.isFinite(q.gradCoherence) ? q.gradCoherence.toFixed(3) : '—'));
        lines.push('Phase good:      ' + (Number.isFinite(q.phaseGood) ? q.phaseGood.toFixed(3) : '—'));
        lines.push('Phase bad (anti):' + (Number.isFinite(q.phaseBad) ? q.phaseBad.toFixed(3) : '—'));
        lines.push('Recognition P:   ' + (Number.isFinite(q.recognitionProb) ? q.recognitionProb.toFixed(3) : '—'));
        if (Number.isFinite(q.logmar)) {
          lines.push('logMAR:          ' + q.logmar.toFixed(2));
          if (q.acuity && Number.isFinite(q.acuity.fcrit)) {
            lines.push('fcrit:           ' + q.acuity.fcrit.toFixed(1) + ' cpd');
          }
        }
        if (Number.isFinite(q.lineScore3of5)) {
          lines.push('Line ≥3/5 score: ' + q.lineScore3of5.toFixed(0) + ' /100');
        }
        lines.push('SSIM:            ' + (Number.isFinite(q.ssim) ? q.ssim.toFixed(3) : '—'));
        lines.push('Shape corr NCC:  ' + (Number.isFinite(q.corr) ? q.corr.toFixed(3) : '—'));
        lines.push('Stroke contrast: ' + (Number.isFinite(q.strokeContrastRetention) ? q.strokeContrastRetention.toFixed(3) : '—'));
        lines.push('Edge retention:  ' + (Number.isFinite(q.edgeRetention) ? q.edgeRetention.toFixed(3) : '—'));
        lines.push('Ink leakage:     ' + (Number.isFinite(q.inkLeakage) ? q.inkLeakage.toFixed(3) : '—'));
        lines.push('Ghost broad/HF:  ' + (Number.isFinite(q.ghostBroad) ? q.ghostBroad.toFixed(3) : '—'));
        lines.push('Ghost sharp/dup: ' + (Number.isFinite(q.ghostSharp) ? q.ghostSharp.toFixed(3) : '—'));
        lines.push('Bg dispersion:   ' + (Number.isFinite(q.bgInhomogeneity) ? q.bgInhomogeneity.toFixed(3) : '—'));
        lines.push('Stroke dispers.: ' + (Number.isFinite(q.strokeInhomogeneity) ? q.strokeInhomogeneity.toFixed(3) : '—'));
      }
      tip.textContent = lines.join('\n');
      tip.style.display = 'block';
      tip.style.left = (ev.clientX + 14) + 'px';
      tip.style.top  = (ev.clientY + 14) + 'px';
    });
    _matCanvas.addEventListener('mouseleave', function() {
      if (_tipEl) _tipEl.style.display = 'none';
    });
  }

  // ── Multi-stimulus mode: show/hide the checkbox panel + refresh sub-controls ──
  var _previewMultiMode = document.getElementById('cfgPreviewMultiMode');
  function _updatePreviewMultiMode() {
    var on = !!(_previewMultiMode && _previewMultiMode.checked);
    var wrap = document.getElementById('cfgPreviewMultiWrap');
    if (wrap) wrap.style.display = on ? '' : 'none';
    // Primary single selector stays enabled: it is still used as fallback for
    // Sloan letter / orientation / grating axis when those multi items are
    // checked but the user has no dedicated sub-controls to tweak.
    _updatePreviewSubcontrols();
  }
  if (_previewMultiMode) {
    _previewMultiMode.addEventListener('change', _updatePreviewMultiMode);
    _updatePreviewMultiMode();
  }
  // React when individual multi checkboxes change (to reveal the right sub-controls)
  document.querySelectorAll('.cfgPreviewMultiItem').forEach(function(cb) {
    cb.addEventListener('change', _updatePreviewSubcontrols);
  });
}

