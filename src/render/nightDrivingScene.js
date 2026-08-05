// src/render/nightDrivingScene.js
//
// NIGHT DRIVING SCENE — DEDICATED ON-DEMAND PREVIEW
// Extrait de src/app-monolith.js sans modification.
// 15 fonctions (APP=25, DOM=42).

// B2 (audit 2026-05-06) — file-local helper that prefers the session
// PRNG when calibrationTrialSampler is loaded, otherwise falls back to
// Math.random(). Inlined rather than imported because nightDrivingScene
// is loaded as a plain global script in index.html.
function _ndsSessionRndInt(n) {
  if (!Number.isFinite(n) || n <= 0) return 0;
  var ts = (typeof window !== 'undefined') ? window.calibrationTrialSampler : null;
  if (ts && typeof ts.nextInt === 'function') return ts.nextInt(n);
  return Math.floor(Math.random() * n) | 0;
}

// ============================================================
//  NIGHT DRIVING SCENE — DEDICATED ON-DEMAND PREVIEW
// ------------------------------------------------------------
//  The night-driving scene is too heavy to sweep across every
//  pupil and vergence: one large FFT convolution per cell would
//  freeze the UI. Instead we expose it as a standalone, cancelable
//  preview for a single (pupil, implant, correction-mode, vergence)
//  tuple, driven by the already-computed matrix state.
//
//  B2 (audit 2026-05-06) — random letter / orientation picks below
//  use the session PRNG (calibrationTrialSampler) when available so
//  scene replays are bit-identical given the session seed. Falls
//  back to Math.random() during early bootstrap.
//
//  Cancellation strategy:
//   - a generation counter `_ndPreviewGen` is incremented on every
//     new run AND on every explicit Cancel click;
//   - the async pipeline checks its own local generation at every
//     yield point; if the global counter has moved on, it bails.
//   - the underlying FFT call is synchronous and cannot be
//     interrupted mid-transform; the yield points simply prevent
//     drawing a stale result on a later cell.
// ============================================================

var _ndPreviewGen = 0;
var _ndPreviewInFlight = false;

function setupNightDrivingPreviewPanel(results, cfg, flags) {
  var panel = document.getElementById('ndPreviewPanel');
  if (!panel || !results || !results.length) return;
  flags = flags || {};

  // Gather unique pupils (sorted) and implants.
  var pupilSet = new Set();
  var implantMap = new Map();
  for (var i = 0; i < results.length; i++) {
    var r = results[i];
    pupilSet.add(r.pupil);
    if (!implantMap.has(r.implantId)) {
      implantMap.set(r.implantId, r.implantName || r.implantId);
    }
  }
  var pupils = Array.from(pupilSet).sort(function(a, b) { return a - b; });
  var implants = Array.from(implantMap.entries());

  var pupSel = document.getElementById('ndPreviewPupil');
  var impSel = document.getElementById('ndPreviewImplant');
  var modeSel = document.getElementById('ndPreviewMode');
  if (pupSel) {
    pupSel.innerHTML = pupils.map(function(p) {
      return '<option value="' + p + '">' + p.toFixed(1) + ' mm</option>';
    }).join('');
  }
  if (impSel) {
    impSel.innerHTML = implants.map(function(e) {
      return '<option value="' + e[0] + '">' + e[1] + '</option>';
    }).join('');
  }
  if (modeSel) {
    // Hide mode options that are not applicable to the current run.
    Array.from(modeSel.options).forEach(function(opt) {
      if (opt.value === 'toric')   opt.disabled = !flags.hasToric;
      if (opt.value === 'hoa')     opt.disabled = !flags.hasHOA;
      if (opt.value === 'perfect') opt.disabled = !flags.hasPerfect;
    });
    if (modeSel.options[modeSel.selectedIndex] &&
        modeSel.options[modeSel.selectedIndex].disabled) {
      modeSel.value = 'base';
    }
  }

  // Stash the raw results on the panel so the Render handler finds them
  // without re-deriving them from APP.appState.optotype (which may be
  // replaced if the user starts a new simulation).
  panel._ndResults = results;
  panel._ndCfg = cfg;
  panel.style.display = '';

  // Bind run / cancel handlers once.
  if (!panel._ndHandlersBound) {
    panel._ndHandlersBound = true;
    var runBtn = document.getElementById('ndPreviewRun');
    var cancelBtn = document.getElementById('ndPreviewCancel');
    if (runBtn) runBtn.addEventListener('click', function() {
      _runNightDrivingPreview();
    });
    if (cancelBtn) cancelBtn.addEventListener('click', function() {
      _cancelNightDrivingPreview();
    });

    // R168 — Auto-render on selector change.  The user asked for the
    // Night Driving preview to refresh automatically whenever the
    // implant / pupil / correction mode / vergence / display picker
    // changes, instead of requiring a Render-button click each time.
    // A short debounce (160 ms) collapses bursts (e.g. quickly cycling
    // through implants).  Cancel anything in-flight first so the
    // previous PSF computation doesn't paint over the new one.
    var _r168DebounceTimer = null;
    function _r168ScheduleAutoRun() {
      if (_r168DebounceTimer) clearTimeout(_r168DebounceTimer);
      _r168DebounceTimer = setTimeout(function () {
        _r168DebounceTimer = null;
        try {
          // If a render is already running, increment generation so it
          // aborts at the next yield ; _runNightDrivingPreview() then
          // restarts cleanly with the new selector values.
          if (_ndPreviewInFlight) _ndPreviewGen++;
          _runNightDrivingPreview();
        } catch (_) {}
      }, 160);
    }
    ['ndPreviewImplant', 'ndPreviewPupil', 'ndPreviewMode',
     'ndPreviewVergence', 'ndPreviewDisplayMode'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.addEventListener('change', _r168ScheduleAutoRun);
    });

    // R168 — Also fire when the user opens the <details> panel for
    // the first time, so the user sees the night scene immediately
    // without having to click Render once.
    if (panel.addEventListener) {
      panel.addEventListener('toggle', function () {
        if (panel.open && !panel._r168FirstRunDone) {
          panel._r168FirstRunDone = true;
          _r168ScheduleAutoRun();
        }
      });
    }
  }
}

function _cancelNightDrivingPreview() {
  _ndPreviewGen++;
  var runBtn = document.getElementById('ndPreviewRun');
  var cancelBtn = document.getElementById('ndPreviewCancel');
  var statusEl = document.getElementById('ndPreviewStatus');
  if (runBtn) runBtn.disabled = false;
  if (cancelBtn) cancelBtn.style.display = 'none';
  if (statusEl) statusEl.textContent = _ndPreviewInFlight
    ? 'Cancel requested \u2014 stopping at next yield.'
    : 'Canceled.';
  _ndPreviewInFlight = false;
}

async function _runNightDrivingPreview() {
  var panel = document.getElementById('ndPreviewPanel');
  var runBtn = document.getElementById('ndPreviewRun');
  var cancelBtn = document.getElementById('ndPreviewCancel');
  var statusEl = document.getElementById('ndPreviewStatus');
  var metricsEl = document.getElementById('ndPreviewMetrics');
  var canvas = /** @type {HTMLCanvasElement|null} */ (document.getElementById('ndPreviewCanvas'));
  if (!panel || !canvas) return;

  var results = panel._ndResults;
  var cfg = panel._ndCfg;
  if (!results || !cfg) {
    if (statusEl) statusEl.textContent = 'No matrix data yet \u2014 run a simulation first.';
    return;
  }

  _ndPreviewGen++;
  var myGen = _ndPreviewGen;
  _ndPreviewInFlight = true;
  if (runBtn) runBtn.disabled = true;
  if (cancelBtn) cancelBtn.style.display = '';
  if (statusEl) statusEl.textContent = 'Rendering night-driving scene\u2026';
  if (metricsEl) metricsEl.innerHTML = '';

  // Micro-helper: yield + abort check.
  function checkAbort() {
    if (myGen !== _ndPreviewGen) throw new Error('__ndCanceled__');
  }
  async function yieldAndCheck() {
    await new Promise(function(r) { setTimeout(r, 0); });
    checkAbort();
  }

  try {
    var pupil = parseFloat(document.getElementById('ndPreviewPupil').value);
    var impId = document.getElementById('ndPreviewImplant').value;
    var modeKey = document.getElementById('ndPreviewMode').value;
    var L = parseFloat(document.getElementById('ndPreviewVergence').value);

    var res = null;
    for (var i = 0; i < results.length; i++) {
      if (results[i].implantId === impId && Math.abs(results[i].pupil - pupil) < 1e-6) {
        res = results[i]; break;
      }
    }
    if (!res) {
      if (statusEl) statusEl.textContent = 'No matching (pupil, implant) in current results.';
      return;
    }

    // Resolve residual for the chosen correction mode.
    var residual;
    if (modeKey === 'base') residual = res.residual;
    else if (modeKey === 'toric'      && res.toric)      residual = res.toric.residual;
    else if (modeKey === 'optimToric' && res.optimToric) residual = res.optimToric.residual;
    else if (modeKey === 'hoa'        && res.hoa)        residual = res.hoa.residual;
    else if (modeKey === 'perfect'    && res.perfect)    residual = res.perfect.residual;
    if (!residual) {
      if (statusEl) statusEl.textContent = 'Selected correction mode not available for this combination.';
      return;
    }

    await yieldAndCheck();

    // Build the night-driving stimulus (cropped v7.1 layout).
    var stim = (typeof buildMatrixStimulus === 'function')
      ? buildMatrixStimulus('nightDriving', res, cfg)
      : null;
    if (!stim) {
      if (statusEl) statusEl.textContent = 'Failed to build night-driving scene.';
      return;
    }

    await yieldAndCheck();

    // Build PSF infrastructure for this single cell.
    var apod = buildSCEApod(res.grid, cfg);
    // F-P2.3 — surface FFT OOM as user-facing notifyError instead of crash.
    var ws   = (typeof createFFTWorkspaceSafe === 'function')
                 ? createFFTWorkspaceSafe(cfg.gridN, cfg.padFactor, 'night-driving preview')
                 : createFFTWorkspace(cfg.gridN, cfg.padFactor);
    if (!ws) return;
    var support = prepareOpticsSupport(res.grid, cfg, apod, ws);
    var N = cfg.gridN * cfg.gridN;
    var m = support.m || (cfg.gridN * cfg.padFactor);
    var bufs = {
      r2:        precomputeR2(res.grid.X, res.grid.Y, N),
      W:         new Float64Array(N),
      psfPoly:   new Float64Array(m * m),
      tmpResamp: new Float64Array(m * m)
    };

    await yieldAndCheck();

    if (statusEl) statusEl.textContent = 'Computing PSF\u2026';
    // Fast PSF-only path — computeMatrixCellPSF avoids the full
    // metrics pipeline that computePSFAtVergenceCopy can run internally.
    var _mask = res.mask || (res.grid && res.grid.mask);
    var psf = (typeof computeMatrixCellPSF === 'function' && _mask)
      ? computeMatrixCellPSF(residual, _mask, res.grid, cfg.gridN, cfg, L, support, ws, apod, bufs)
      : computePSFAtVergenceCopy(residual, res.grid, cfg, L, support, ws, apod, bufs);
    // GPT6-P1.2 (round-8 GPT-5.5 audit, 2026-05-08) — preserve PSF
    // diagnostics on the night-driving dedicated path. The previous
    // psf.slice() dropped _nanRatio so a corrupted Pentacam topography
    // could still produce night-IQ metrics (Strehl/halo/glare) on a
    // sub-aperture PSF.
    psf = (typeof copyPsfWithDiagnostics === 'function')
            ? copyPsfWithDiagnostics(psf)
            : (psf && psf.slice ? psf.slice() : Float64Array.from(psf || []));
    await yieldAndCheck();

    if (statusEl) statusEl.textContent = 'Convolving scene\u2026';
    // Use 'nightDriving' explicitly so the convolution pipeline and background
    // inference see the correct stimulus type (both 'night' and 'nightDriving'
    // sit on a dark field but keeping them distinct avoids future coupling bugs).
    var conv = convolvePreviewStimulus(stim, psf, m, 96, 'nightDriving');
    await yieldAndCheck();

    // Quantitative point-source reference scene.
    // Same PSF, same pupil, same vergence, but a clean stimulus designed
    // specifically for halo / starburst / glare metrics. Halo r80/r90,
    // starburst anisotropy and glare index computed on the driving scene
    // would be contaminated by road, lane markings, sign and pedestrian
    // geometry — they must be measured on the standardised point scene.
    // Prefer the isolated single-point metric scene: radial / angular
    // halo / starburst / glare analysis on a multi-source "illustrative"
    // scene is contaminated by neighbouring points and the scene edges.
    // We fall back to the legacy multi-source scene only if the isolated
    // one is unavailable for some reason.
    var stimPoint = (typeof renderIsolatedNightPointMetricScene === 'function')
      ? renderIsolatedNightPointMetricScene(res.dxRetMm, cfg.fEye)
      : (typeof renderNightPointScene === 'function')
        ? renderNightPointScene(res.dxRetMm, cfg.fEye)
        : null;
    var convPoint = stimPoint
      ? convolvePreviewStimulus(stimPoint, psf, m, 96, 'night')
      : null;
    await yieldAndCheck();

    // PSF secondary-structure diagnostic — tells whether ghost replicas in
    // the driving scene correspond to real secondary peaks of the PSF or
    // to halo-enhanced tone mapping amplification. We inspect the EXACT
    // cropped / (optionally renormalised) kernel that the FFT convolution
    // received, not just the full PSF — only this kernel can explain what
    // the preview actually shows.
    var psfSecondary = (typeof analyzeConvolutionKernelSecondaryStructure === 'function')
      ? analyzeConvolutionKernelSecondaryStructure(psf, m, 96, res.dxRetMm, cfg.fEye)
      : (typeof analyzePsfSecondaryStructure === 'function'
          ? analyzePsfSecondaryStructure(psf, m, { coreRadiusPx: 8, thresholdRatio: 0.003 })
          : null);

    // ── Display tone mapping (user-selectable) ──
    // Metrics below are always computed on the *linear* convolved data,
    // independently of this choice. The selector only changes the pixels
    // painted to the preview canvas.
    var displayModeEl = document.getElementById('ndPreviewDisplayMode');
    var displayMode = displayModeEl ? displayModeEl.value : 'sqrt';

    // Display-only array — 'source' mode paints the raw stimulus for audit
    // purposes ("is the EXIT sign actually duplicated in the source?"). All
    // metrics further below are always computed on conv.data, regardless.
    var blurred = (displayMode === 'source') ? stim.data : conv.data;
    canvas.width = stim.w;
    canvas.height = stim.h;
    var cctx = canvas.getContext('2d');
    var imgData = cctx.createImageData(stim.w, stim.h);
    // Enhanced mode: percentile-99.5 denom reveals halos/targets but
    // saturates the headlight peaks. Other modes use the absolute peak
    // (legacy behaviour).
    var denom = (displayMode === 'enhanced')
      ? previewDisplayDenom(blurred, 'nightDriving')
      : previewDisplayDenom(blurred, 'night');
    for (var k2 = 0; k2 < stim.w * stim.h; k2++) {
      var norm = Math.max(0, blurred[k2]) / denom;
      var mapped;
      if (displayMode === 'source') {
        // Audit mode: show the raw generated scene, no convolution, no halo
        // boost. Falling through to the 'enhanced' branch would apply gamma
        // 0.35 to a source that hasn't been convolved, which is cosmetically
        // wrong for an "unconvolved source" audit.
        mapped = Math.max(0, Math.min(1, norm));
      } else if (displayMode === 'linear') {
        mapped = Math.max(0, Math.min(1, norm));
      } else if (displayMode === 'sqrt') {
        mapped = Math.sqrt(Math.max(0, norm));
      } else {
        mapped = toneMapPreview(norm, 'nightDriving');
      }
      var v = Math.min(255, Math.round(mapped * 255));
      imgData.data[k2 * 4]     = v;
      imgData.data[k2 * 4 + 1] = v;
      imgData.data[k2 * 4 + 2] = v;
      imgData.data[k2 * 4 + 3] = 255;
    }
    cctx.putImageData(imgData, 0, 0);

    // IQ metrics (night-scene mode) — driving (task) + point (optical).
    var iqDriving = null;
    var iqPoint = null;
    try {
      if (typeof computeConvolvedImageQuality === 'function') {
        iqDriving = computeConvolvedImageQuality(stim, conv, 'night');
        if (stimPoint && convPoint) {
          iqPoint = computeConvolvedImageQuality(stimPoint, convPoint, 'night');
        }
      }
    } catch (_) {
      iqDriving = null;
      iqPoint = null;
    }

    if (metricsEl) {
      var lines = [];
      var implantName = (panel._ndResults.find && panel._ndResults.find(function(r) { return r.implantId === impId; }) || {}).implantName || impId;
      // R273 — iris aperture + IOL-plane beam footprint, small type
      lines.push('<strong>' + implantName + '</strong> &middot; ' + pupil.toFixed(1) + ' mm' + ((typeof window!=='undefined'&&window.AIOLsciPupilAnnotation)?(window.AIOLsciPupilAnnotation.annotateText(pupil,{result:(panel&&panel._ndResults&&panel._ndResults.find&&panel._ndResults.find(function(r){return r.implantId===impId;}))||null})||''):'') + ' &middot; ' + modeKey + ' @ ' + (L >= 0 ? '+' : '') + L.toFixed(2) + ' D');

      // ── Driving-scene task metrics (contaminated by scene geometry,
      //     presented as TASK metrics not optical metrics) ──
      if (iqDriving) {
        lines.push('<br><strong>Driving-scene task metrics</strong>');
        if (Number.isFinite(iqDriving.score))         lines.push('Driving scene IQ: <strong>' + iqDriving.score.toFixed(0) + '</strong> / 100');
        if (Number.isFinite(iqDriving.signVisibility))       lines.push('Road sign visibility: '  + iqDriving.signVisibility.toFixed(3));
        if (Number.isFinite(iqDriving.pedestrianVisibility)) lines.push('Pedestrian visibility: ' + iqDriving.pedestrianVisibility.toFixed(3));
        if (Number.isFinite(iqDriving.peakRetention)) lines.push('Headlight peak retention: '   + iqDriving.peakRetention.toFixed(3));
        if (Number.isFinite(iqDriving.haloPenalty))   lines.push('Driving-scene halo penalty: ' + iqDriving.haloPenalty.toFixed(3));
      }

      // ── Point-source optical halo metrics (STANDARDISED scene —
      //     these are the quantitative reference values) ──
      if (iqPoint) {
        lines.push('<br><strong>Point-source optical halo metrics</strong>');
        if (Number.isFinite(iqPoint.peakRetention))       lines.push('Point-source peak retention: ' + iqPoint.peakRetention.toFixed(3));
        if (Number.isFinite(iqPoint.haloPenalty))         lines.push('Point-source halo penalty: '   + iqPoint.haloPenalty.toFixed(3));
        if (Number.isFinite(iqPoint.haloR80Arcmin))       lines.push('Halo r80: ' + iqPoint.haloR80Arcmin.toFixed(1) + ' arcmin');
        else if (Number.isFinite(iqPoint.haloR80Px))      lines.push('Halo r80: ' + iqPoint.haloR80Px.toFixed(1) + ' px');
        if (Number.isFinite(iqPoint.haloR90Arcmin))       lines.push('Halo r90: ' + iqPoint.haloR90Arcmin.toFixed(1) + ' arcmin');
        else if (Number.isFinite(iqPoint.haloR90Px))      lines.push('Halo r90: ' + iqPoint.haloR90Px.toFixed(1) + ' px');
        if (Number.isFinite(iqPoint.starburstAnisotropy)) lines.push('Starburst CV: ' + iqPoint.starburstAnisotropy.toFixed(3));
        if (Number.isFinite(iqPoint.glareIndex))          lines.push('Glare index: ' + iqPoint.glareIndex.toFixed(3));
        if (Number.isFinite(iqPoint.nSources))            lines.push('Point sources detected: ' + iqPoint.nSources);
      }

      // ── PSF secondary-structure diagnostic ──
      if (psfSecondary) {
        lines.push('<br><strong>PSF secondary-structure diagnostic</strong>');
        if (Number.isFinite(psfSecondary.maxOutsideRatio))       lines.push('Max secondary/core peak: '       + psfSecondary.maxOutsideRatio.toFixed(4));
        if (Number.isFinite(psfSecondary.outsideEnergyFraction)) lines.push('Energy outside core: '           + psfSecondary.outsideEnergyFraction.toFixed(3));
        if (Number.isFinite(psfSecondary.strongestRadiusPx))     lines.push('Strongest secondary radius: '    + psfSecondary.strongestRadiusPx.toFixed(1) + ' px');
        if (Number.isFinite(psfSecondary.strongestRadiusArcmin)) lines.push('Strongest secondary radius: '    + psfSecondary.strongestRadiusArcmin.toFixed(1) + ' arcmin');
        if (Number.isFinite(psfSecondary.strongestDxArcmin) && Number.isFinite(psfSecondary.strongestDyArcmin)) {
          lines.push(
            'Secondary offset: \u0394x=' + psfSecondary.strongestDxArcmin.toFixed(1) +
            ' arcmin, \u0394y='          + psfSecondary.strongestDyArcmin.toFixed(1) + ' arcmin'
          );
        }
        if (Number.isFinite(psfSecondary.kernelCropEnergy))      lines.push('Convolution-kernel captured energy: ' + psfSecondary.kernelCropEnergy.toFixed(3));
      }

      // Honesty reminder: display ≠ metrics. Message depends on mode.
      var displayNote =
        (displayMode === 'source')
          ? 'Display shows the unconvolved source scene; metrics are computed on the convolved linear data.'
          : (displayMode === 'enhanced')
            ? 'Display uses halo-enhanced audit tone mapping; metrics are computed on linear data.'
            : (displayMode === 'sqrt')
              ? 'Display uses standard sqrt night tone mapping; metrics are computed on linear data.'
              : 'Display uses linear peak-normalized rendering; metrics are computed on linear data.';
      lines.push('<br><span style="color:#64748b;font-size:0.85em;font-style:italic;">' +
        displayNote +
        '</span>');
      metricsEl.innerHTML = lines.join('<br>');
    }
    if (statusEl) statusEl.textContent = 'Done.';
  } catch (e) {
    if (e && e.message === '__ndCanceled__') {
      if (statusEl) statusEl.textContent = 'Canceled.';
    } else {
      if (statusEl) statusEl.textContent = 'Error: ' + (e && e.message ? e.message : e);
      // eslint-disable-next-line no-console
      console.error('Night driving preview failed:', e);
    }
  } finally {
    _ndPreviewInFlight = false;
    if (runBtn) runBtn.disabled = false;
    if (cancelBtn) cancelBtn.style.display = 'none';
  }
}

async function plotOptotypeMatrix(results, cfg, compareMode, hoaMode, perfectMode, implantCompare, distanceOnly) {
  // GPT12-P0.1 + GPT13-P2.2 (rounds 14/15 GPT-5.5 audit, 2026-05-08) —
  // invalidate matrix caches at the very start, BEFORE the empty-
  // results early return. Round 15 flagged that an empty results
  // array used to skip the cleanup, leaving stale entries
  // consumable by `APP.uiState.matrixCellMap`-aware charts / CSVs.
  // We now fail-closed on every entry, then bail when the run is
  // empty.
  if (typeof clearMatrixCellCache === 'function') clearMatrixCellCache();
  if (typeof bumpMatrixRunId === 'function') bumpMatrixRunId();
  if (APP.uiState) APP.uiState.matrixCellMap = [];
  if (!results || results.length === 0) return;
  // Reset monofocal-equivalent state on new simulation
  APP.uiState.monoClickedCells = new Set();
  APP.cache.monoResidual = new Map();
  APP.uiState.matrixDisplayScaleCache = new Map();
  // Store for re-render
  APP.appState.optotype = { results: results, cfg: cfg, compareMode: compareMode, hoaMode: hoaMode, perfectMode: perfectMode, implantCompare: implantCompare, distanceOnly: !!distanceOnly };
  // Sync the post-compute stimulus UI (single-select vs multi-select checkboxes)
  try {
    if (APP.uiState && typeof APP.uiState._syncMatrixStimulusUIVisibility === 'function') {
      APP.uiState._syncMatrixStimulusUIVisibility();
    }
    if (APP.uiState && typeof APP.uiState._updateMatrixIQMetricOptions === 'function') {
      APP.uiState._updateMatrixIQMetricOptions();
    }
  } catch (_) {}
  // SA selector change → clear mono cache and redraw
  var _monSel = document.getElementById('monoSASelect');
  if (_monSel && !_monSel._monoBound) {
    _monSel._monoBound = true;
    _monSel.addEventListener('change', function() {
      // Clear mono-specific cache entries
      clearMatrixCellCache();
      if (APP.uiState.monoClickedCells && APP.uiState.monoClickedCells.size > 0) rerenderOptotypeMatrix();
    });
  }
  // Setup toolbar buttons visibility
  var tb = document.getElementById('matrixToolbar');
  var hasToric = (compareMode || hoaMode || perfectMode) && results.some(function(r) { return r.toric; });
  var hasOptimToric = results.some(function(r) { return r.optimToric; });
  var hasHOA = (hoaMode || perfectMode) && results.some(function(r) { return r.hoa; });
  var hasPerfect = perfectMode && results.some(function(r) { return r.perfect; });
  tb.style.display = '';
  tb.querySelectorAll('.mat-mode').forEach(function(b) {
    const bEl = /** @type {HTMLElement} */ (b);
    if (bEl.dataset.mode === 'toric') bEl.style.display = hasToric ? '' : 'none';
    if (bEl.dataset.mode === 'optimToric') bEl.style.display = hasOptimToric ? '' : 'none';
    if (bEl.dataset.mode === 'hoa') bEl.style.display = hasHOA ? '' : 'none';
    if (bEl.dataset.mode === 'perfect') bEl.style.display = hasPerfect ? '' : 'none';
    bEl.classList.add('active'); // default all ON
  });
  // Show group-by-pupil button only in multi-implant mode
  var grpBtn = document.getElementById('matrixGroupByPupil');
  if (grpBtn) grpBtn.style.display = implantCompare ? 'flex' : 'none';
  await rerenderOptotypeMatrix();
  // Populate the dedicated "Night driving preview" panel with available
  // pupil × implant × mode combinations from the just-computed results.
  if (typeof setupNightDrivingPreviewPanel === 'function') {
    setupNightDrivingPreviewPanel(results, cfg, { hasToric: hasToric, hasOptimToric: hasOptimToric, hasHOA: hasHOA, hasPerfect: hasPerfect });
  }
}

/**
 * Pupil-diameter → banner colour: light blue (2 mm) → dark navy (6 mm).
 * @param {number} pupilMm
 * @returns {string} CSS rgb()
 */
function _pupilBannerColor(pupilMm) {
  var t = Math.max(0, Math.min(1, (pupilMm - 2.0) / 4.0));
  var r = Math.round(135 + t * (10 - 135));
  var g = Math.round(206 + t * (25 - 206));
  var b = Math.round(235 + t * (70 - 235));
  return 'rgb(' + r + ',' + g + ',' + b + ')';
}

/**
 * Compute optotype-matrix layout dimensions.
 * @param {Array} results
 * @param {number} nRowsPerPupil
 * @param {boolean} implantCompare
 * @returns {object} layout
 */
/**
 * Update the metric vergence slider range depending on distance-only vs full mode.
 * Distance-only: +0.50 → −0.50, step 0.25 D
 * Full vergences: +0.50 → −4.00, step 0.50 D
 * The slider uses direction:rtl so positive is on the left.
 * @param {boolean} distanceOnly
 */
function updateMetricSliderRange(distanceOnly) {
  var sl = /** @type {HTMLInputElement|null} */ (document.getElementById('metricVergSlider'));
  if (!sl) return;
  var newMin, newMax, newStep;
  if (distanceOnly) {
    newMin = -0.50; newMax = 0.50; newStep = 0.25;
  } else {
    newMin = -4.00; newMax = 0.50; newStep = 0.50;
  }
  // Only update if range actually changed to avoid resetting user's selection
  if (parseFloat(sl.min) !== newMin || parseFloat(sl.max) !== newMax || parseFloat(sl.step) !== newStep) {
    sl.min = String(newMin);
    sl.max = String(newMax);
    sl.step = String(newStep);
    // Clamp current value to new range and snap to step
    var cur = parseFloat(sl.value);
    if (!Number.isFinite(cur)) cur = 0;
    cur = Math.max(newMin, Math.min(newMax, cur));
    cur = Math.round(cur / newStep) * newStep;
    sl.value = String(cur);
    var lbl = document.getElementById('metricVergLabel');
    if (lbl) lbl.textContent = (cur >= 0 ? '+' : '') + cur.toFixed(2) + ' D';
  }
}

function _computeOMLayout(results, nRowsPerPupil, implantCompare, distanceOnly, nStimsPerMode) {
  var _mob = window.innerWidth <= 720;
  var cellW = _mob ? 220 : 160, cellH = _mob ? 80 : 56;
  var labelW = _mob ? 60 : 50, headerH = _mob ? 38 : 32;
  var pupilBannerH = _mob ? 32 : 26;
  var fontLg = _mob ? 17 : 14, fontMd = _mob ? 16 : 13;

  var vergences = [];
  if (distanceOnly) {
    // Distance-only: show only vergences around 0 D (far vision)
    vergences.push(0.50, 0.25, 0.00, -0.25, -0.50);
  } else {
    for (var v = 0.5; v >= -4.0 - 0.01; v -= 0.5) vergences.push(Math.round(v * 100) / 100);
  }
  var nCols = vergences.length;

  // Multi-stimulus mode produces one row per (correction-mode, stimulus) pair.
  // In single-stimulus mode this factor is 1 (legacy behaviour).
  var nStims = Math.max(1, nStimsPerMode || 1);

  var totalExtraH = 0;
  if (implantCompare) {
    var seenImps = new Set();
    for (var _r of results) { if (!seenImps.has(_r.implantId)) { seenImps.add(_r.implantId); totalExtraH += cellH; } }
  } else if (results.length > 0 && results[0].implantName) {
    // R106 — reserve a row for the implant name banner shown in single mode.
    totalExtraH += cellH;
  }
  var pupilBannerCount = 0;
  if (implantCompare) {
    var seenImps2 = {};
    for (var _r2 of results) {
      if (!seenImps2[_r2.implantId]) seenImps2[_r2.implantId] = new Set();
      seenImps2[_r2.implantId].add(_r2.pupil);
    }
    for (var _k in seenImps2) pupilBannerCount += seenImps2[_k].size;
  } else {
    pupilBannerCount = results.length;
  }
  var totalDataRows = results.length * nRowsPerPupil * nStims;
  var totalH = headerH + totalExtraH + pupilBannerCount * pupilBannerH + totalDataRows * cellH;

  // Metric columns: only those toggled ON via toolbar buttons
  var metricColW = _mob ? 72 : 60;
  var allMetrics = [
    { name: 'Strehl', key: 'strehl', btnId: 'btnMetricStrehl' },
    { name: 'MTFa',   key: 'mtfa',   btnId: 'btnMetricMTFa' },
    { name: 'VSOTF',  key: 'vsotf',  btnId: 'btnMetricVSOTF' }
  ];
  var activeMetrics = [];
  for (var _mi = 0; _mi < allMetrics.length; _mi++) {
    var _mbtn = document.getElementById(allMetrics[_mi].btnId);
    if (_mbtn && _mbtn.classList.contains('active')) activeMetrics.push(allMetrics[_mi]);
  }
  var metricGap = activeMetrics.length > 0 ? 8 : 0;
  var totalW = labelW + nCols * cellW + metricGap + activeMetrics.length * metricColW;

  // Read metric vergence from slider (default 0 D)
  var metricVergSlider = /** @type {HTMLInputElement|null} */ (document.getElementById('metricVergSlider'));
  var metricVergence = metricVergSlider ? parseFloat(metricVergSlider.value) : 0;
  if (!Number.isFinite(metricVergence)) metricVergence = 0;

  return {
    vergences: vergences, nCols: nCols,
    cellW: cellW, cellH: cellH, labelW: labelW, headerH: headerH,
    pupilBannerH: pupilBannerH, fontLg: fontLg, fontMd: fontMd,
    totalW: totalW, totalH: totalH, mobile: _mob,
    metricColW: metricColW, activeMetrics: activeMetrics, metricGap: metricGap,
    metricX0: labelW + nCols * cellW + metricGap, metricVergence: metricVergence,
    nStims: nStims
  };
}

/**
 * Draw an implant header banner on the optotype matrix canvas.
 * @param {CanvasRenderingContext2D} ctx
 * @param {string} impName
 * @param {string} impColor
 * @param {number} yPos
 * @param {number} totalW
 * @param {number} bannerH
 * @param {number} fontSize
 */
function _drawOMImplantHeader(ctx, impName, impColor, yPos, totalW, bannerH, fontSize) {
  ctx.fillStyle = impColor + '22';
  ctx.fillRect(0, yPos, totalW, bannerH);
  ctx.fillStyle = impColor;
  ctx.font = 'bold ' + fontSize + 'px sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('\u25C6 ' + impName, 6, yPos + bannerH / 2 + 4);
}

/**
 * Draw a pupil-diameter banner on the optotype matrix canvas.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} yPos
 * @param {number} pupilMm        Entrance-pupil diameter (cornea plane) in mm
 * @param {number} bannerH
 * @param {number} totalW
 * @param {number} fontSize
 * @param {Object} [zpInfo]       Optional Zernike-propagation info
 *                                { R_iol_mm: radius @ IOL plane (mm),
 *                                  shrinkage_pct: 100 × (R_corneal − R_iol) / R_corneal }
 *                                When provided, appended as "(R_iol = 2.61 mm · 13.1%)".
 */
function _drawOMPupilBanner(ctx, yPos, pupilMm, bannerH, totalW, fontSize, zpInfo) {
  var mainText = pupilMm.toFixed(1) + ' mm';
  // Build the secondary text (R_iol + shrinkage) separately so we can render
  // it at HALF the main font size — visual hierarchy : entrance pupil dominant,
  // IOL-plane info as discreet annotation.
  var suffixText = '';
  if (zpInfo && Number.isFinite(zpInfo.R_iol_mm)) {
    suffixText = '  ·  Dia_IOL = ' + (zpInfo.R_iol_mm * 2).toFixed(2) + ' mm';
    if (Number.isFinite(zpInfo.shrinkage_pct)) {
      suffixText += ' (' + zpInfo.shrinkage_pct.toFixed(1) + '%)';
    }
  }
  var mainFontPx   = fontSize;
  var suffixFontPx = Math.max(8, Math.round(fontSize * 0.5));

  // Measure both segments at their respective font sizes.
  ctx.font = 'bold ' + mainFontPx + 'px sans-serif';
  var twMain = ctx.measureText(mainText).width;
  var twSuffix = 0;
  if (suffixText) {
    ctx.font = 'bold ' + suffixFontPx + 'px sans-serif';
    twSuffix = ctx.measureText(suffixText).width;
  }
  var tw = twMain + twSuffix;
  var bw = tw + 16, bh = 20, bx = 4, by = yPos + (bannerH - bh) / 2;

  // Pill background
  ctx.fillStyle = _pupilBannerColor(pupilMm);
  ctx.beginPath();
  var r = 4;
  ctx.moveTo(bx + r, by); ctx.lineTo(bx + bw - r, by); ctx.quadraticCurveTo(bx + bw, by, bx + bw, by + r);
  ctx.lineTo(bx + bw, by + bh - r); ctx.quadraticCurveTo(bx + bw, by + bh, bx + bw - r, by + bh);
  ctx.lineTo(bx + r, by + bh); ctx.quadraticCurveTo(bx, by + bh, bx, by + bh - r);
  ctx.lineTo(bx, by + r); ctx.quadraticCurveTo(bx, by, bx + r, by);
  ctx.fill();

  // Main text (entrance pupil) — full font size
  ctx.fillStyle = '#fff'; ctx.textAlign = 'left';
  ctx.font = 'bold ' + mainFontPx + 'px sans-serif';
  ctx.fillText(mainText, bx + 8, by + 14);

  // Secondary text (R_iol + shrinkage) — half font size, aligned to share the
  // visual baseline of the main text (y + 14, like the main one).
  if (suffixText) {
    ctx.font = 'bold ' + suffixFontPx + 'px sans-serif';
    ctx.fillText(suffixText, bx + 8 + twMain, by + 14);
  }

  // Trailing separator line
  ctx.strokeStyle = 'rgba(15,52,96,0.12)'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(bx + bw + 6, yPos + bannerH / 2); ctx.lineTo(totalW, yPos + bannerH / 2); ctx.stroke();
}

/**
 * Finalize optotype matrix canvas: crop, draw grid, attach click handler.
 * @param {HTMLCanvasElement} canvas
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} yPtr - actual drawn height
 * @param {object} lay - layout from _computeOMLayout
 * @param {number[]} gridLineYs
 */
function _finalizeOMCanvas(canvas, ctx, yPtr, lay, gridLineYs) {
  var actualH = yPtr;
  if (canvas.height !== actualH) {
    var imgCopy = ctx.getImageData(0, 0, lay.totalW, actualH);
    canvas.height = actualH;
    ctx.putImageData(imgCopy, 0, 0);
  }
  // Thin light-gray grid lines between cells.
  // lineWidth 1 + half-pixel alignment => crisp 1-px line without AA blur.
  // Color chosen to stay visible over the pastel mode backgrounds (toric #eef6ff,
  // hoa #f0eeff, perfect #eefaf0) without being obtrusive.
  //
  // gridLineYs contains the top of every data row plus the bottom of the last
  // row of each pupil block. Between two pupil blocks there is a banner (e.g.
  // "2.0 mm") of height pupilBannerH that creates a Y gap larger than cellH.
  // We use this gap to split gridLineYs into contiguous "cell blocks" so that
  // vertical separators are drawn ONLY across the data rows (not through the
  // pupil banners or the implant headers).
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.strokeStyle = '#b8c0ca'; ctx.lineWidth = 1;

  var _cellH = lay.cellH;
  var _blocks = [];
  if (gridLineYs.length >= 2) {
    var _blkTop = gridLineYs[0];
    for (var _i = 1; _i < gridLineYs.length; _i++) {
      var _delta = gridLineYs[_i] - gridLineYs[_i - 1];
      if (_delta > _cellH + 2) {
        // Banner gap detected: close current block before the gap.
        _blocks.push({ top: _blkTop, bottom: gridLineYs[_i - 1] });
        _blkTop = gridLineYs[_i];
      }
    }
    _blocks.push({ top: _blkTop, bottom: gridLineYs[gridLineYs.length - 1] });
  }

  // Vertical separators — one segment per cell block (skips banner rows)
  for (var c = 0; c <= lay.nCols; c++) {
    var _vx = Math.round(lay.labelW + c * lay.cellW) + 0.5;
    for (var _b = 0; _b < _blocks.length; _b++) {
      ctx.beginPath();
      ctx.moveTo(_vx, _blocks[_b].top);
      ctx.lineTo(_vx, _blocks[_b].bottom);
      ctx.stroke();
    }
  }
  // Horizontal row separators (one per gridLineY entry — these already sit at
  // row boundaries, never inside a banner).
  for (var gi = 0; gi < gridLineYs.length; gi++) {
    var _hy = Math.round(gridLineYs[gi]) + 0.5;
    ctx.beginPath(); ctx.moveTo(lay.labelW, _hy); ctx.lineTo(lay.totalW, _hy); ctx.stroke();
  }
  ctx.restore();
  // Metric columns vertical separator and inner grid lines
  if (lay.activeMetrics && lay.activeMetrics.length > 0) {
    ctx.strokeStyle = '#90a4ae'; ctx.lineWidth = 1;
    var _mSepX = Math.round(lay.metricX0 - 4) + 0.5;
    ctx.beginPath(); ctx.moveTo(_mSepX, 0); ctx.lineTo(_mSepX, actualH); ctx.stroke();
    // Thin vertical separators between metric columns
    ctx.strokeStyle = '#b8c0ca'; ctx.lineWidth = 1;
    for (var mc = 1; mc < lay.activeMetrics.length; mc++) {
      var mx = Math.round(lay.metricX0 + mc * lay.metricColW) + 0.5;
      ctx.beginPath(); ctx.moveTo(mx, lay.headerH); ctx.lineTo(mx, actualH); ctx.stroke();
    }
  }
  // Highlight the vergence column corresponding to the metric slider
  if (lay.activeMetrics && lay.activeMetrics.length > 0) {
    var _mVerg = lay.metricVergence;
    // Find closest vergence column
    var _bestVci = 0, _bestVdist = Infinity;
    for (var _vi = 0; _vi < lay.vergences.length; _vi++) {
      var _vd = Math.abs(lay.vergences[_vi] - _mVerg);
      if (_vd < _bestVdist) { _bestVdist = _vd; _bestVci = _vi; }
    }
    var _hx = lay.labelW + _bestVci * lay.cellW;
    ctx.strokeStyle = '#0f3460'; ctx.lineWidth = 2.5;
    ctx.setLineDash([6, 3]);
    ctx.strokeRect(_hx, lay.headerH, lay.cellW, actualH - lay.headerH);
    ctx.setLineDash([]);
  }
  canvas.removeEventListener('click', _onMatrixCanvasClick);
  canvas.addEventListener('click', _onMatrixCanvasClick);
  canvas.style.cursor = 'pointer';
}

/**
 * Build a matrix-cell stimulus (Float64Array + w + h + mode) for a given kind
 * and result context. Used by rerenderOptotypeMatrix() to allow per-cell
 * stimulus switching and multi-stimulus stacking in distance-only mode.
 *
 * Sloan / Tumbling E / Landolt C / Grating opts are inherited from the
 * preview side-panel selectors so that the matrix stays consistent with
 * the toric / HOA previews.
 */
function buildMatrixStimulus(kind, res, cfg) {
  var dxRetMm = res.dxRetMm;
  var fEye = cfg.fEye;
  var logmar = cfg.logmar;

  // Inherit sub-options from preview selectors (robust to missing nodes)
  var letterEl  = document.getElementById('cfgPreviewLetter');
  var orientEl  = document.getElementById('cfgPreviewOrientation');
  var gratingEl = document.getElementById('cfgPreviewGrating');

  var stim;
  switch (kind) {
    case 'night':
      stim = renderNightPointScene(dxRetMm, fEye);
      break;
    case 'nightDriving':
      stim = renderNightDrivingScene(dxRetMm, fEye, {});
      break;
    case 'sloan': {
      var _sLetter = (letterEl && letterEl.value) || 'random';
      if (_sLetter === 'random') {
        var _sloanAlpha = ['C','D','H','K','N','O','R','S','V','Z'];
        _sLetter = _sloanAlpha[_ndsSessionRndInt(_sloanAlpha.length)];
      }
      // Audit 2026-05-03 — route through renderPreviewStimulus so the V2
      // SLOAN_REF_RENDERER (AIOLSci-SloanLike font) is used when available.
      if (typeof renderPreviewStimulus === 'function') {
        stim = renderPreviewStimulus('sloan', dxRetMm, fEye, logmar,
                                     { letter: _sLetter });
      } else {
        stim = renderSingleLetter(
          normalizedSloanLetter(_sLetter),
          dxRetMm, fEye, logmar
        );
      }
      // Audit 2026-05-04 — explicitly tag the rendered letter on the stim
      // so the templateObserver can read it as trueText. Without this the
      // observer falls back to the 'EHONC' default and softmax goes uniform
      // for any sloan letter outside EHONC (D K R S V Z), which was the
      // root cause of pTrue=0.10 across all matrix sloan cells.
      if (stim) {
        if (!stim.text)       stim.text       = _sLetter;
        if (!stim.trueText)   stim.trueText   = _sLetter;
        if (!stim.trueLetter) stim.trueLetter = _sLetter;
      }
      break;
    }
    case 'etdrs':
      // Audit 2026-05-03 — same fix as for sloan : route through
      // renderPreviewStimulus to use the V2 font path when available.
      if (typeof renderPreviewStimulus === 'function') {
        stim = renderPreviewStimulus('etdrs', dxRetMm, fEye, logmar, {});
      } else {
        stim = renderETDRSRow(dxRetMm, fEye, logmar);
      }
      break;
    case 'tumblingE': {
      var _oE = (orientEl && orientEl.value) || 'random';
      if (_oE === 'random') {
        var _opts = ['right', 'left', 'up', 'down'];
        _oE = _opts[_ndsSessionRndInt(_opts.length)];
      }
      stim = renderTumblingE(_oE, dxRetMm, fEye, logmar);
      break;
    }
    case 'landoltC': {
      var _oC = (orientEl && orientEl.value) || 'random';
      if (_oC === 'random') {
        var _optsC = ['right', 'left', 'up', 'down'];
        _oC = _optsC[_ndsSessionRndInt(_optsC.length)];
      }
      stim = renderLandoltC(_oC, dxRetMm, fEye, logmar);
      break;
    }
    case 'grating':
      stim = renderGrating((gratingEl && gratingEl.value) || 'vertical', dxRetMm, fEye, logmar);
      break;
    case 'letters':
    default:
      // Audit 2026-05-05 (v0.4.1) — route via renderPreviewStimulus so the
      // matrix uses renderEHONCSloanish (analytical_vector family, has E
      // glyph geometric) instead of the legacy renderOptotypeStrip
      // (legacy_font_outline family). This matches the templateObserver
      // which already routes 'letters' through renderEHONCSloanish for
      // the canonical and renderSloanRow for candidates (audit A4.6 added
      // the E case in renderSloanRow). Without this fix, stim and
      // templates were in different families ('legacy' vs
      // 'analytical_vector'), making templateMatchesStimulusRenderer=false
      // and tripping the audit N.5 guard in predictCalibratedScore —
      // which returned NaN and produced a flat readability_calibrated
      // curve on the EHONC matrix.
      if (typeof renderPreviewStimulus === 'function') {
        stim = renderPreviewStimulus('letters', dxRetMm, fEye, logmar, {});
      } else {
        stim = renderOptotypeStrip('E H O N C', dxRetMm, fEye, logmar);
      }
      kind = 'letters';
      break;
  }
  if (stim) {
    stim.mode = kind;
    // Enrich the stim with acuity / sampling metadata so downstream
    // observers (runTemplateObserver, runOrientationObserver) can adapt
    // to the letter size. Only `renderOptotypeStrip` populates these
    // fields by itself; the other renderers (renderTumblingE,
    // renderLandoltC, renderSingleLetter for Sloan, renderETDRSRow)
    // return raw stims. Without this enrichment, runOrientationObserver
    // returns null at `if (!Number.isFinite(reference.logmar)) return null;`
    // and iq.templatePsPerLetter ends up null — which is why pre-fix
    // Tumbling E and Sloan trials had pTrue/margin/topologyError = null.
    if (Number.isFinite(logmar) && stim.logmar == null)        stim.logmar = logmar;
    if (Number.isFinite(dxRetMm) && stim.dxRetMm == null)      stim.dxRetMm = dxRetMm;
    if (Number.isFinite(fEye) && stim.fEyeMm == null)          stim.fEyeMm = fEye;
    if (stim.arcminPerPx == null
        && Number.isFinite(dxRetMm) && Number.isFinite(fEye)) {
      var arcminPerPx = (dxRetMm / fEye) * (180 / Math.PI) * 60;
      stim.arcminPerPx = arcminPerPx;
      stim.ppd = 60 / arcminPerPx;
    }
    if (stim.letterHeightArcmin == null && Number.isFinite(logmar)) {
      stim.letterHeightArcmin = 5 * Math.pow(10, logmar);
    }
  }
  return stim;
}

/**
 * Returns the ordered list of stimulus kinds to render per pupil block.
 *
 * Policy: render ONLY ONE stimulus at a time, in every output mode, so that
 * the matrix stays fast. The `distanceOnly` flag only affects which UI
 * control is used to pick the single stimulus; it no longer causes several
 * stimuli to be convolved together. Switching stimulus triggers a cheap
 * re-render (FFT convolutions per cell, cache-aware).
 *
 * @param {boolean} _distanceOnly  unused — kept for call-site compatibility.
 */
function getMatrixStimulusKinds(_distanceOnly) {
  var single = (APP && APP.uiState && APP.uiState.matrixStimulus) || 'letters';
  return [single];
}

/** Short display label for the matrix left-column stimulus tag. */
function matrixStimulusShortLabel(kind) {
  switch (kind) {
    case 'letters':      return 'Letters';
    case 'sloan':        return 'Sloan';
    case 'etdrs':        return 'ETDRS';
    case 'tumblingE':    return 'Tumb. E';
    case 'landoltC':     return 'Landolt';
    case 'grating':      return 'Grating';
    case 'night':        return 'Night';
    case 'nightDriving': return 'NightDr';
    default:             return String(kind || '');
  }
}

// Re-entrance guard for rerenderOptotypeMatrix.
// Each matrix render is a long, synchronous pipeline (per-cell FFT convolutions
// for every pupil × vergence). If the user clicks several stimulus radios in
// quick succession, concurrent calls would stack up, each redrawing the
// canvas as they interleave — blocking the UI. We instead:
//   • if nothing is running, run now;
//   • if a run is already in progress, flag "pending" and return — the
//     in-progress run will restart once it finishes, picking up the latest
//     user selection.
var _matrixRerenderBusy = false;
var _matrixRerenderPending = false;

async function rerenderOptotypeMatrix() {
  if (_matrixRerenderBusy) {
    _matrixRerenderPending = true;
    return;
  }
  _matrixRerenderBusy = true;
  try {
    await _rerenderOptotypeMatrixImpl();
    // v9 Phase B — refresh the dedicated Reading TF tab when the matrix
    // (which provides per-cell readability + letter sub-canvases) finishes.
    if (typeof renderReadingTFTab === 'function') {
      try { renderReadingTFTab(); } catch (e) { console.warn('Reading TF tab refresh error:', e); }
    }
  } finally {
    _matrixRerenderBusy = false;
    if (_matrixRerenderPending) {
      _matrixRerenderPending = false;
      // Chain asynchronously so the stack unwinds cleanly.
      setTimeout(function() { rerenderOptotypeMatrix(); }, 0);
    }
  }
}

async function _rerenderOptotypeMatrixImpl() {
  var store = APP.appState.optotype;
  if (!store) return;
  var results = store.results, cfg = store.cfg, compareMode = store.compareMode, hoaMode = store.hoaMode, perfectMode = store.perfectMode, implantCompare = store.implantCompare, distanceOnly = !!store.distanceOnly;

  // Sync slider range with current mode (distance-only vs full)
  updateMetricSliderRange(distanceOnly);

  // Sync the stimulus-control panel visibility with the just-computed mode:
  // distance-only → multi-checkbox panel, all-vergences → single-select dropdown.
  try {
    var _sglSel = document.getElementById('matStimSingleSel');
    var _mltWrap = document.getElementById('matStimMultiWrap');
    if (_sglSel)  _sglSel.style.display  = distanceOnly ? 'none' : '';
    if (_mltWrap) _mltWrap.style.display = distanceOnly ? 'inline-block' : 'none';
  } catch (_) { /* no-op: toolbar nodes are optional */ }

  var activeModes = getActiveMatrixModes('matrixToolbar');
  var showBase = activeModes.has('base');
  var showToric = activeModes.has('toric') && (compareMode || hoaMode || perfectMode) && results.some(function(r) { return r.toric; });
  // R152a — Optimized doit être compté dans nModeRows et conditionner son
  // dessin, sinon : seul "Optimized" actif → nModeRows=0 → canvas vidé.
  var showOptimToric = activeModes.has('optimToric') && results.some(function(r) { return r.optimToric; });
  var showHOA = activeModes.has('hoa') && (hoaMode || perfectMode) && results.some(function(r) { return r.hoa; });
  var showPerfect = activeModes.has('perfect') && perfectMode && results.some(function(r) { return r.perfect; });

  const hasToric = showToric;
  const hasOptimToric = showOptimToric;
  const hasHOA = showHOA;
  const hasPerfect = showPerfect;
  const nModeRows = (showBase ? 1 : 0) + (hasToric ? 1 : 0) + (hasOptimToric ? 1 : 0) + (hasHOA ? 1 : 0) + (hasPerfect ? 1 : 0);

  // Multi-stimulus stacking: each selected stimulus becomes its own group of mode rows.
  const _matrixStimKinds = getMatrixStimulusKinds(distanceOnly);
  const nStimuli = Math.max(1, _matrixStimKinds.length);
  // The grouping shown is (nModeRows × nStimuli) — but we feed _computeOMLayout
  // the *per-mode* row count and the stimulus multiplier separately so that
  // it builds the correct canvas height without double counting.
  const nRowsPerPupil = nModeRows * nStimuli;
  if (nRowsPerPupil === 0) { document.getElementById('canvasMatrix').width = 0; return; }

  // ── Layout computation (delegated) ──
  var lay = _computeOMLayout(results, nModeRows, implantCompare, distanceOnly, nStimuli);
  const vergences = lay.vergences;
  const baseLetterText = 'E H O N C';
  const cellW = lay.cellW, cellH = lay.cellH, labelW = lay.labelW, headerH = lay.headerH;
  const pupilBannerH = lay.pupilBannerH;
  const _matFontLg = lay.fontLg, _matFontMd = lay.fontMd;
  const nCols = lay.nCols;
  const totalW = lay.totalW;

  const canvas = /** @type {HTMLCanvasElement|null} */ (document.getElementById('canvasMatrix'));
  if (!canvas) return;
  canvas.width = totalW; canvas.height = Math.max(lay.totalH + 500, 1);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Header — vergence labels
  ctx.fillStyle = '#333'; ctx.font = 'bold ' + _matFontLg + 'px sans-serif'; ctx.textAlign = 'center';
  for (let c = 0; c < nCols; c++)
    ctx.fillText(`${vergences[c] >= 0 ? '+' : ''}${vergences[c].toFixed(2)} D`, labelW + c * cellW + cellW / 2, headerH - 6);

  // Header — metric column labels (only active ones)
  if (lay.activeMetrics && lay.activeMetrics.length > 0) {
    // Sub-header: vergence value
    var _mvLabel = (lay.metricVergence >= 0 ? '+' : '') + lay.metricVergence.toFixed(2) + ' D';
    ctx.fillStyle = '#0f3460'; ctx.font = (lay.fontMd - 2) + 'px sans-serif'; ctx.textAlign = 'center';
    var _mvCenterX = lay.metricX0 + (lay.activeMetrics.length * lay.metricColW) / 2;
    ctx.fillText('@ ' + _mvLabel, _mvCenterX, 10);
    // Column names
    ctx.fillStyle = '#1a237e'; ctx.font = 'bold ' + (lay.fontMd) + 'px sans-serif'; ctx.textAlign = 'center';
    for (let mi = 0; mi < lay.activeMetrics.length; mi++) {
      ctx.fillText(lay.activeMetrics[mi].name, lay.metricX0 + mi * lay.metricColW + lay.metricColW / 2, headerH - 6);
    }
    // Vertical separator line before metric columns
    ctx.strokeStyle = '#90a4ae'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(lay.metricX0 - 4, 0); ctx.lineTo(lay.metricX0 - 4, headerH); ctx.stroke();
  }

  // ── Monofocal-equivalent comparison setup ──
  APP.uiState.matrixCellMap = [];
  var _monoSASel = /** @type {HTMLSelectElement|null} */ (document.getElementById('monoSASelect'));
  var _monoSAum6 = _monoSASel ? parseFloat(_monoSASel.value) : 0.0;
  var _monoClicked = APP.uiState.monoClickedCells || new Set();
  // Track which result index each (implantId, pupil) corresponds to
  var _resIdxCounter = 0;

  // R52a/R53 — both "w/o CT" (standard Toric Benefit) and "Optim." (Toric
  // Optimizer) rows can be present in the result object ; we list both keys
  // so the scene matrix shows them side by side when applicable.
  var modeLabels = { base: 'Std.', toric: 'w/o CT', optimToric: 'Optim.', hoa: 'T+HOA', perfect: 'ISO SA' };
  var modeBgColors = { base: null, toric: '#eef6ff', optimToric: '#f4ecff', hoa: '#f0eeff', perfect: '#eefaf0' };
  var _monoBg = '#fff3e0'; // warm orange tint for monofocal cells

  // Neural PSF (visual filtering) option
  var _neuralPSFEl = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgNeuralPSF'));
  var _useNeuralPSF = _neuralPSFEl ? _neuralPSFEl.checked : false;
  var _neuralCSFWeights = null; // built once per pupil block (depends on m and dxRetMm)
  var _neuralReBuf = null; // preallocated buffer for applyNeuralFilterToPSF (re)
  var _neuralImBuf = null; // preallocated buffer for applyNeuralFilterToPSF (im)

  // Helper to draw one row of optotypes at pixel position yPos
  const optCache = APP.cache.matrixCell.optotype;
  var _matApod = null; // SCE apodization for current pupil block
  var _matOptSupport = null; // opticsSupport for current pupil block (mono or poly)
  var _matOptWS = null; // FFT workspace
  var _matOptBufs = null; // reusable buffers for poly PSF
  var _currentResIdx = 0; // current result index (for cell map)
  async function drawRow(yPos, residualData, maskData, gridData, letter, gN, modeKey, bgColor, cacheKeyBase, corneaOPDForMono) {
    const N = gN * gN;
    const m = gN * cfg.padFactor;
    if (bgColor) {
      ctx.fillStyle = bgColor;
      ctx.fillRect(labelW, yPos, nCols * cellW, cellH);
    }
    // Mode label (and stimulus tag when multi-stim) in left margin.
    // We stack:
    //   "Std."        ← correction-mode label (base / toric / hoa / perfect)
    //   "Sloan"       ← only shown when more than one stimulus is drawn
    ctx.fillStyle = modeKey === 'base' ? '#555' : (modeKey === 'toric' ? '#1565c0' : modeKey === 'hoa' ? '#6a1b9a' : '#2e7d32');
    ctx.textAlign = 'right';
    var _showStimTag = !!(letter && letter.kind) && (typeof _matrixStimKinds !== 'undefined') && (_matrixStimKinds.length > 1);
    if (_showStimTag) {
      ctx.font = 'bold ' + _matFontMd + 'px sans-serif';
      ctx.fillText(modeLabels[modeKey] || modeKey, labelW - 5, yPos + cellH / 2 - 1);
      ctx.font = (_matFontMd - 2) + 'px sans-serif';
      ctx.fillStyle = '#64748b';
      ctx.fillText(matrixStimulusShortLabel(letter.kind), labelW - 5, yPos + cellH / 2 + 12);
    } else {
      ctx.font = 'bold ' + _matFontMd + 'px sans-serif';
      ctx.fillText(modeLabels[modeKey] || modeKey, labelW - 5, yPos + cellH / 2 + 5);
    }
    for (let ci = 0; ci < nCols; ci++) {
      const L = vergences[ci];

      // Register cell in the cell map for click detection + in-place redraw.
      // letter carries a .mode field ('letters' | 'night') so the click handler
      // knows which tone-map and IQ mode to use.
      var cellX = labelW + ci * cellW;
      APP.uiState.matrixCellMap.push({
        x: cellX, y: yPos, w: cellW, h: cellH,
        resIdx: _currentResIdx, modeKey: modeKey, vergIdx: ci, vergence: L,
        // Data refs for in-place redraw
        residualData: residualData, corneaOPD: corneaOPDForMono,
        maskData: maskData, gridData: gridData, gN: gN,
        letter: letter, apod: _matApod, bgColor: bgColor,
        pupilR: cacheKeyBase ? cacheKeyBase.pupil / 2 : (gridData.x[gridData.x.length - 1]),
        ckBase: cacheKeyBase
      });

      // Check if this cell is toggled to monofocal-equivalent mode
      var mKey = _monoCellKey(_currentResIdx, modeKey, ci);
      var isMono = _monoClicked.has(mKey);

      // Cache suffix must differentiate *kind* (sloan vs letters vs etdrs …)
      // not only the tone-map class (letters vs night), otherwise previously
      // cached cells would be reused for a different optotype.
      var _stimSuffix = '-' + (letter.kind || letter.mode || 'letters');
      var ckSuffix = (isMono ? ('monoeq' + _monoSAum6.toFixed(2)) : '') + (_useNeuralPSF ? 'neural' : '') + _stimSuffix;
      const ck = cacheKeyBase ? matrixCellKey(cacheKeyBase.impId, cacheKeyBase.pupil, cacheKeyBase.mode, L, cfg.logmar + ckSuffix) : null;
      let subCanvas = ck ? optCache.get(ck) : null;

      if (!subCanvas) {
        var useResidual;
        if (isMono && corneaOPDForMono) {
          var cellRef = APP.uiState.matrixCellMap[APP.uiState.matrixCellMap.length - 1];
          useResidual = getEquivalentMonofocalResidualForCell(cellRef, _monoSAum6) || residualData;
        } else {
          useResidual = residualData;
        }

        var psf = computeMatrixCellPSF(useResidual, maskData, gridData, gN, cfg, L, _matOptSupport, _matOptWS, _matApod, _matOptBufs);
        // Apply neural (CSF) filtering if enabled → visual PSF (signed kernel, band-pass)
        if (_useNeuralPSF && _neuralCSFWeights) {
          psf = applyNeuralFilterToPSF(psf, m, _neuralCSFWeights, _matOptWS, _neuralReBuf, _neuralImBuf);
        }
        // Patch v7: background-extended FFT convolution with energy-preserving
        // kernel crop, signed/neural PSF passthrough. See convolvePreviewStimulus.
        var _isNightStim = (letter.mode === 'night');
        const _convCell = convolvePreviewStimulus(letter, psf, m, 96, _isNightStim ? 'night' : 'letters');
        const blurred = _convCell.data;
        let bmax = 0;
        for (let i = 0; i < letter.w * letter.h; i++) { const b = blurred[i]; if (b > bmax) bmax = b; }
        const defaultScale = bmax > 0 ? 255 / bmax : 255;
        if (!isMono) APP.uiState.matrixDisplayScaleCache.set(mKey, defaultScale);
        // Option A: mono cells auto-normalise on their own bmax for consistent luminance
        const bscale = defaultScale;
        subCanvas = /** @type {HTMLCanvasElement} */ (document.createElement('canvas'));
        subCanvas.width = letter.w; subCanvas.height = letter.h;
        const subCtx = subCanvas.getContext('2d');
        const imgData = subCtx.createImageData(letter.w, letter.h);
        for (let i = 0; i < letter.w * letter.h; i++) {
          var _raw = Math.max(0, blurred[i]) / (bmax > 0 ? bmax : 1);
          if (_isNightStim) _raw = Math.sqrt(_raw); // sqrt tone map → reveal faint halos
          const v = Math.min(255, Math.round(_raw * 255));
          imgData.data[i * 4] = v; imgData.data[i * 4 + 1] = v; imgData.data[i * 4 + 2] = v; imgData.data[i * 4 + 3] = 255;
        }
        subCtx.putImageData(imgData, 0, 0);

        // ── Compute IQ on linear arrays (before display normalisation) ──
        try {
          var _iqMode = _isNightStim ? 'night' : 'letters';
          // GPT5-P0.1 (round-7 GPT-5.5 audit, 2026-05-07) — pass the
          // FULL `_convCell` object instead of reconstructing a bare
          // `{ data, w, h }`. The reconstruction dropped the
          // `_psfNanRatio`, `_psfNNaN`, `_psfNMask` diagnostics that
          // convolvePreviewStimulus attached, so the
          // BLOCKED_PSF_PARTIAL_COVERAGE guard in roi.js could not
          // fire on a corrupted Pentacam topography. Now the matrix
          // cell sees the same NaN ratio as the upstream PSF.
          var _iq = (typeof computeConvolvedImageQuality === 'function')
            ? computeConvolvedImageQuality(letter, _convCell, _iqMode)
            : null;
          subCanvas._iqScore = (_iq && Number.isFinite(_iq.score)) ? _iq.score : null;
          subCanvas._iq = _iq;
          subCanvas._stimMode = _iqMode;
        } catch (e) {
          // GPT15-P2.1 (round-17 GPT-5.5 audit, 2026-05-08) — stamp
          // a structured blocked IQ when computeConvolvedImageQuality
          // throws (renderer/template/observer error). Round 17
          // flagged that the previous `subCanvas._iqScore = null`
          // hid the failure : the matrix cell looked merely unscored
          // instead of blocked, and downstream consumers couldn't
          // tell why.
          var _SS_mc = (typeof window !== 'undefined') ? window.SCORE_STATUS
            : (typeof globalThis !== 'undefined') ? globalThis.SCORE_STATUS : null;
          var _BLK_mc = (_SS_mc && _SS_mc.BLOCKED_OBSERVER_FAILED) || 'blocked_observer_failed';
          subCanvas._iqScore = null;
          subCanvas._iq = {
            score:           NaN,
            scoreHeuristic:  NaN,
            scoreCalibrated: NaN,
            R_final:         NaN,
            Q:               NaN,
            scoreStatus:     _BLK_mc,
            calibrationEligible: false,
            metaError:       'matrix_iq_exception:' + (e && e.message ? e.message : String(e))
          };
          try {
            var _ssH_mc = (typeof window !== 'undefined') ? window.scoreStatusHelpers : null;
            if (_ssH_mc && _ssH_mc.enforceBlockedScoreInvariant) {
              _ssH_mc.enforceBlockedScoreInvariant(subCanvas._iq);
            }
          } catch (_e2) {}
          if (typeof console !== 'undefined' && console.warn) {
            console.warn('[matrix] computeConvolvedImageQuality threw : '
              + (e && e.message ? e.message : e));
          }
        }

        if (ck) optCache.set(ck, subCanvas);

        // Cooperative yield after an expensive cache-miss computation so the
        // browser can paint partial progress instead of freezing the whole
        // matrix (e.g. heavy night-driving scenes at large pupils).
        await new Promise(function(r) { setTimeout(r, 0); });
      }

      // Expose iq + sub-canvas on the cell so the IQ Inspector (hover/click)
      // and other UI helpers can read them without re-running the FFT.
      // This MUST run on every render path (cache-hit AND cache-miss),
      // because the cell entry is freshly pushed each time and the click
      // handler in plots.js was previously the only writer of cell._iq.
      var _cellNow = APP.uiState.matrixCellMap[APP.uiState.matrixCellMap.length - 1];
      if (_cellNow) {
        _cellNow.subCanvas = subCanvas;
        if (subCanvas && subCanvas._iq) _cellNow._iq = subCanvas._iq;
      }

      // Draw cell background tint for monofocal-equivalent cells
      if (isMono) {
        ctx.fillStyle = _monoBg;
        ctx.fillRect(cellX + 1, yPos + 1, cellW - 2, cellH - 2);
      }

      // Aspect-preserving draw : single-letter stimuli (Sloan, Tumbling E,
      // Landolt C) have a roughly square sub-canvas, while matrix cells are
      // wide. Stretching to the cell width was distorting the optotype
      // (the C looked squashed/elongated). Centre & contain instead.
      (function drawAspectFit(){
        var dstX = cellX + 2, dstY = yPos + 2;
        var dstW = cellW - 4, dstH = cellH - 4;
        if (!subCanvas.width || !subCanvas.height) return;
        var srcAR = subCanvas.width / subCanvas.height;
        var dstAR = dstW / dstH;
        var drawW, drawH;
        if (srcAR > dstAR) { drawW = dstW; drawH = drawW / srcAR; }
        else                { drawH = dstH; drawW = drawH * srcAR; }
        var drawX = dstX + (dstW - drawW) / 2;
        var drawY = dstY + (dstH - drawH) / 2;
        ctx.drawImage(subCanvas, drawX, drawY, drawW, drawH);
      })();

      // Label for monofocal-equivalent cells
      if (isMono) {
        ctx.save();
        ctx.font = 'bold 9px sans-serif';
        ctx.fillStyle = '#e65100';
        ctx.textAlign = 'left';
        ctx.fillText('mono eq', cellX + 3, yPos + 10);
        ctx.restore();
      }

      // Readability score badge (bottom-right of the cell)
      var _showIQ = !document.getElementById('cfgPreviewShowMetrics')
                 || !!document.getElementById('cfgPreviewShowMetrics').checked;
      if (_showIQ && subCanvas && subCanvas._iq) {
        var _b = _matrixIQBadgeValue(subCanvas._iq);
        if (_b) {
          ctx.save();
          ctx.font = 'bold 10px sans-serif';
          var _w = ctx.measureText(_b.text).width;
          var _padX = 3, _padY = 1.5;
          var _bw = _w + 2 * _padX, _bh = 12 + _padY;
          var _bx = cellX + cellW - _bw - 3;
          var _by = yPos + cellH - _bh - 3;
          // Memorise badge bounds on the cell so the IQ Inspector can detect
          // whether a hover/click landed on the score badge.
          if (_cellNow) _cellNow._iqBadge = { x: _bx, y: _by, w: _bw, h: _bh };
          ctx.fillStyle = 'rgba(255,255,255,0.88)';
          ctx.strokeStyle = '#e5e7eb';
          ctx.lineWidth = 1;
          if (ctx.roundRect) {
            ctx.beginPath(); ctx.roundRect(_bx, _by, _bw, _bh, 4); ctx.fill(); ctx.stroke();
          } else {
            ctx.fillRect(_bx, _by, _bw, _bh);
            ctx.strokeRect(_bx, _by, _bw, _bh);
          }
          ctx.fillStyle = _b.color;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(_b.text, _bx + _bw / 2, _by + _bh / 2 + 0.5);
          ctx.restore();
        }

        // Quality badge (bottom-LEFT) — Q-score v1, image quality
        // independent of recognition. Same green/amber/red thresholds
        // as the readability badge for consistent reading.
        // G-P1.1 (GPT-5.5 audit 2026-05-06) — prefer the strict iq.Q
        // (= R_final × cQ post-technicalCap) over the legacy uncapped
        // iq.qualityScore.
        var _qIQ2 = subCanvas._iq;
        var _qSrc2 = (_qIQ2 && Number.isFinite(_qIQ2.Q))
                       ? _qIQ2.Q
                       : ((_qIQ2 && Number.isFinite(_qIQ2.qualityScore))
                           ? _qIQ2.qualityScore : NaN);
        if (Number.isFinite(_qSrc2)) {
          var _qVal2 = _qSrc2;
          var _qText2 = _qVal2.toFixed(0);
          var _qColor2 = '#b91c1c';
          if (_qVal2 >= 80) _qColor2 = '#15803d';
          else if (_qVal2 >= 60) _qColor2 = '#b45309';
          ctx.save();
          ctx.font = 'bold 10px sans-serif';
          var _qW2 = ctx.measureText(_qText2).width;
          var _qPadX2 = 3, _qPadY2 = 1.5;
          var _qBw2 = _qW2 + 2 * _qPadX2, _qBh2 = 12 + _qPadY2;
          var _qBx2 = cellX + 3;
          var _qBy2 = yPos + cellH - _qBh2 - 3;
          ctx.fillStyle = 'rgba(255,255,255,0.88)';
          ctx.strokeStyle = '#e5e7eb';
          ctx.lineWidth = 1;
          if (ctx.roundRect) {
            ctx.beginPath(); ctx.roundRect(_qBx2, _qBy2, _qBw2, _qBh2, 4); ctx.fill(); ctx.stroke();
          } else {
            ctx.fillRect(_qBx2, _qBy2, _qBw2, _qBh2);
            ctx.strokeRect(_qBx2, _qBy2, _qBw2, _qBh2);
          }
          ctx.fillStyle = _qColor2;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(_qText2, _qBx2 + _qBw2 / 2, _qBy2 + _qBh2 / 2 + 0.5);
          ctx.restore();
        }
      }
    }
  }

  // Pupil banner helpers: delegated to top-level _drawOMPupilBanner / _pupilBannerColor
  // 2026-05-10 (Phase 2.2) — optional `zpInfo` forwarded so the banner can
  // display the IOL-plane pupil diameter when Zernike propagation is active.
  function drawPupilBanner(yPos, pupilMm, zpInfo) {
    _drawOMPupilBanner(ctx, yPos, pupilMm, pupilBannerH, totalW, _matFontMd, zpInfo);
  }

  // ── Group results for rendering ──
  let yPtr = headerH; // current Y pixel position
  const gridLineYs = []; // Y positions for horizontal grid lines (cell boundaries)

  // Helper: draw 3 distance-quality metric values (Strehl, MTFa, VSOTF) for a given mode row
  function drawMetricValues(yPos, res, modeKey) {
    if (!lay.activeMetrics || lay.activeMetrics.length === 0) return;

    // Get the right tfRows for this mode
    var tfObj = null;
    if (modeKey === 'base') tfObj = res;
    else if (modeKey === 'toric' && res.toric) tfObj = res.toric;
    else if (modeKey === 'hoa' && res.hoa) tfObj = res.hoa;
    else if (modeKey === 'perfect' && res.perfect) tfObj = res.perfect;
    if (!tfObj || !tfObj.tfRows) return;

    // Find the tfRow closest to the selected metric vergence
    var targetV = lay.metricVergence;
    var bestRowIdx = 0, bestDist = Infinity;
    for (var ri = 0; ri < tfObj.tfRows.length; ri++) {
      var d = Math.abs(tfObj.tfRows[ri].vergence - targetV);
      if (d < bestDist) { bestDist = d; bestRowIdx = ri; }
    }
    var row = tfObj.tfRows[bestRowIdx];
    if (!row) return;

    // Draw separator line
    ctx.strokeStyle = '#90a4ae'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(lay.metricX0 - 4, yPos); ctx.lineTo(lay.metricX0 - 4, yPos + cellH); ctx.stroke();

    for (var mi = 0; mi < lay.activeMetrics.length; mi++) {
      var key = lay.activeMetrics[mi].key; // 'strehl', 'mtfa', 'vsotf'
      var v = row[key];
      if (v == null || isNaN(v)) continue;

      // Color coding
      var color;
      if (v >= 0.5) color = '#2e7d32';
      else if (v >= 0.2) color = '#e65100';
      else color = '#c62828';

      var cx = lay.metricX0 + mi * lay.metricColW + lay.metricColW / 2;
      var cy = yPos + cellH / 2 + 5;

      ctx.fillStyle = color;
      ctx.font = 'bold ' + lay.fontMd + 'px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(v.toFixed(3), cx, cy);
    }
  }

  async function renderPupilBlock(res, impId, resIndexStart) {
    const gN = cfg.gridN;
    const N = gN * gN;

    // Stimulus kinds to render for this pupil block. In distance-only mode,
    // the user may pick several (checkboxes) and each one becomes its own
    // group of mode rows (Std / Toric / T+HOA / ISO SA).
    const stimKinds = _matrixStimKinds;

    _matApod = buildSCEApod(res.grid, cfg);
    // F-P2.3 — surface FFT OOM as user-facing notifyError instead of crash.
    _matOptWS = (typeof createFFTWorkspaceSafe === 'function')
                  ? createFFTWorkspaceSafe(cfg.gridN, cfg.padFactor, 'matrix optical computation')
                  : createFFTWorkspace(cfg.gridN, cfg.padFactor);
    if (!_matOptWS) return;
    _matOptSupport = prepareOpticsSupport(res.grid, cfg, _matApod, _matOptWS);
    _matOptBufs = {
      r2: precomputeR2(res.grid.X, res.grid.Y, N),
      W: new Float64Array(N),
      psfPoly: new Float64Array(_matOptSupport.m * _matOptSupport.m),
      tmpResamp: new Float64Array(_matOptSupport.m * _matOptSupport.m)
    };

    // Build CSF weights and preallocate FFT buffers for neural PSF mode (once per pupil block)
    if (_useNeuralPSF) {
      _neuralCSFWeights = buildVSOTFWeights(_matOptSupport.m, _matOptSupport.dxRetMm, cfg.fEye);
      var _neuralBufSize = _matOptSupport.m * _matOptSupport.m;
      if (!_neuralReBuf || _neuralReBuf.length < _neuralBufSize) _neuralReBuf = new Float64Array(_neuralBufSize);
      if (!_neuralImBuf || _neuralImBuf.length < _neuralBufSize) _neuralImBuf = new Float64Array(_neuralBufSize);
    }

    // Draw pupil banner (skip in group-by-pupil mode since the outer loop already drew it)
    // The 3rd arg used to be a dead color forwarded; now it's the Zernike propagation
    // metadata so the banner can append "(R_iol = X.XX mm)" when active.
    if (!APP.uiState.matrixGroupByPupil || !store.implantCompare) {
      drawPupilBanner(yPtr, res.pupil, res.zernikeProp || null);
      yPtr += pupilBannerH;
    }

    // Corneal OPDs for monofocal-equivalent comparison per mode
    var baseCornea = res.corneaOPD || null;
    var toricCornea = (res.toric && res.toric.corneaOPD) ? res.toric.corneaOPD : baseCornea;
    var hoaCornea = (res.hoa && res.hoa.corneaOPD) ? res.hoa.corneaOPD : toricCornea;

    _currentResIdx = resIndexStart;

    // Helper: label for a stimulus group (small caption drawn before its rows
    // when more than one stimulus is stacked).
    var stimLabels = {
      letters: 'Letters (EHONC)',
      sloan: 'Sloan',
      etdrs: 'ETDRS row',
      tumblingE: 'Tumbling E',
      landoltC: 'Landolt C',
      grating: 'Sine grating',
      night: 'Night halos',
      nightDriving: 'Night driving'
    };

    for (var si = 0; si < stimKinds.length; si++) {
      var kind = stimKinds[si];
      var letter = buildMatrixStimulus(kind, res, cfg);
      if (!letter) continue;

      // Caption above the first mode row of each stimulus group, but only
      // when several stimuli are stacked (otherwise the layout is identical
      // to the single-stimulus case).
      if (stimKinds.length > 1) {
        ctx.save();
        ctx.fillStyle = '#0f3460';
        ctx.font = 'bold ' + Math.max(10, _matFontMd - 1) + 'px sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText('\u25B8 ' + (stimLabels[kind] || kind), 6, yPtr + 11);
        ctx.restore();
      }

      if (showBase) {
        gridLineYs.push(yPtr);
        await drawRow(yPtr, res.residual, res.mask, res.grid, letter, gN,
          'base', null, {impId: impId, pupil: res.pupil, mode: 'base'}, baseCornea);
        drawMetricValues(yPtr, res, 'base');
        yPtr += cellH;
      }

      if (hasToric && res.toric) {
        gridLineYs.push(yPtr);
        await drawRow(yPtr, res.toric.residual, res.mask, res.grid, letter, gN,
          'toric', '#eef6ff', {impId: impId, pupil: res.pupil, mode: 'toric'}, toricCornea);
        drawMetricValues(yPtr, res, 'toric');
        yPtr += cellH;
      }

      if (hasOptimToric && res.optimToric) {
        gridLineYs.push(yPtr);
        await drawRow(yPtr, res.optimToric.residual, res.mask, res.grid, letter, gN,
          'optimToric', '#f4ecff', {impId: impId, pupil: res.pupil, mode: 'optimToric'}, res.optimToric.corneaOPD);
        drawMetricValues(yPtr, res, 'optimToric');
        yPtr += cellH;
      }

      if (hasHOA && res.hoa) {
        gridLineYs.push(yPtr);
        await drawRow(yPtr, res.hoa.residual, res.mask, res.grid, letter, gN,
          'hoa', '#f0eeff', {impId: impId, pupil: res.pupil, mode: 'hoa'}, hoaCornea);
        drawMetricValues(yPtr, res, 'hoa');
        yPtr += cellH;
      }

      if (hasPerfect && res.perfect) {
        gridLineYs.push(yPtr);
        await drawRow(yPtr, res.perfect.residual, res.mask, res.grid, letter, gN,
          'perfect', '#eefaf0', {impId: impId, pupil: res.pupil, mode: 'perfect'}, null);
        drawMetricValues(yPtr, res, 'perfect');
        yPtr += cellH;
      }
    }
    gridLineYs.push(yPtr); // bottom of last row
  }

  if (implantCompare) {
    const implantIds = [];
    const implantMeta = {};
    for (const r of results) {
      if (!implantMeta[r.implantId]) {
        implantMeta[r.implantId] = { name: r.implantName, color: r.implantColor };
        implantIds.push(r.implantId);
      }
    }

    if (APP.uiState.matrixGroupByPupil) {
      // ── GROUP BY PUPIL DIAMETER ──
      // Collect distinct pupil diameters (sorted)
      const pupilSet = new Set();
      for (const r of results) pupilSet.add(r.pupil);
      const pupils = Array.from(pupilSet).sort(function(a, b) { return a - b; });

      for (const pup of pupils) {
        // Pupil diameter header banner. Look up Zernike-propagation info from
        // any matching result (all implants at the same pupil share the same
        // propagation geometry — same ACD, same cornea, same R_iol).
        var _zpForPup = null;
        var _matchRes = results.find(function (r) { return r.pupil === pup && r.zernikeProp; });
        if (_matchRes) _zpForPup = _matchRes.zernikeProp;
        drawPupilBanner(yPtr, pup, _zpForPup);
        yPtr += pupilBannerH;

        // For each implant that has this pupil diameter
        for (const impId of implantIds) {
          const res = results.find(r => r.implantId === impId && r.pupil === pup);
          if (!res) continue;
          const imp = implantMeta[impId];

          // Small implant label (compact)
          var compactH = Math.round(cellH * 0.6);
          _drawOMImplantHeader(ctx, imp.name, imp.color, yPtr, totalW, compactH, _matFontMd);
          yPtr += compactH;

          var _riIdx = results.indexOf(res);
          await renderPupilBlock(res, res.implantId, _riIdx);
        }
        await sleep(0);
      }
    } else {
      // ── GROUP BY IMPLANT (original behavior) ──
      for (const impId of implantIds) {
        const impResults = results.filter(r => r.implantId === impId);
        const imp = implantMeta[impId];

        // Implant header banner (delegated)
        _drawOMImplantHeader(ctx, imp.name, imp.color, yPtr, totalW, cellH, _matFontMd);
        yPtr += cellH;

        for (const res of impResults) {
          var _riIdx = results.indexOf(res);
          await renderPupilBlock(res, res.implantId, _riIdx);
        }
        await sleep(0);
      }
    }
  } else {
    // R106 — single-implant mode also shows the implant name banner at the
    // top (previously only multi-implant mode displayed it). Lets the user
    // identify which IOL the results correspond to — and is especially
    // important for the virtual "No IOL (cornea only)" entry where the
    // distinction from a regular implant matters.
    if (results.length > 0 && results[0].implantName) {
      _drawOMImplantHeader(ctx, results[0].implantName,
                           results[0].implantColor || '#1e293b',
                           yPtr, totalW, cellH, _matFontMd);
      yPtr += cellH;
    }
    for (let ri = 0; ri < results.length; ri++) {
      const res = results[ri];
      await renderPupilBlock(res, res.implantId || 'single', ri);
      setProgress(95 + (ri / results.length) * 5, (res.implantName || '') + ' — ' + T('optotypePupil') + ' ' + res.pupil.toFixed(1) + ' mm');
      await sleep(0);
    }
  }

  // Audit 2026-05-05 (v0.4.1) — restore the "completed" status text after
  // the matrix render loop. runSimulation already set progress to 100%
  // with T('completed') before the matrix render starts, but our per-pupil
  // setProgress(...) calls above overwrite that text with the current
  // pupil being rendered. Without this final reset, the banner stays
  // stuck on "Optotypes — pupil 5.0 mm" (the last iteration) instead of
  // "Simulation completed.".
  if (typeof setProgress === 'function' && typeof T === 'function') {
    setProgress(100, T('completed'));
  }

  // ── Readability / IQ legend under the matrix ──
  var _showIQLegend = !document.getElementById('cfgPreviewShowMetrics')
                   || !!document.getElementById('cfgPreviewShowMetrics').checked;
  if (_showIQLegend) {
    var _legY = yPtr + 12;
    var _iqKey = _matrixIQMetricKey();
    var _iqLabel = _matrixIQMetricLabel(_iqKey);
    var _lgItems;
    if (_iqKey === 'score') {
      _lgItems = [
        { c: '#15803d', t: '\u2265 80 very good' },
        { c: '#b45309', t: '60\u201380 degraded' },
        { c: '#b91c1c', t: '< 60 poor' }
      ];
    } else if (_iqKey === 'inkLeakage') {
      _lgItems = [
        { c: '#15803d', t: '\u2264 0.10 clean strokes' },
        { c: '#b45309', t: '0.10\u20130.25 mild smear' },
        { c: '#b91c1c', t: '> 0.25 heavy smear' }
      ];
    } else if (_iqKey === 'haloPenalty') {
      _lgItems = [
        { c: '#15803d', t: '\u2264 0.10 no halo' },
        { c: '#b45309', t: '0.10\u20130.25 moderate halo' },
        { c: '#b91c1c', t: '> 0.25 strong halo' }
      ];
    } else {
      _lgItems = [
        { c: '#15803d', t: '\u2265 0.80 very good' },
        { c: '#b45309', t: '0.60\u20130.80 degraded' },
        { c: '#b91c1c', t: '< 0.60 poor' }
      ];
    }
    ctx.save();
    ctx.fillStyle = '#334155';
    ctx.font = 'bold 12px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(_iqLabel + ' (shown in each cell corner) \u2014 hover a cell for details:', 10, _legY + 12);
    var _lgX = Math.max(10, ctx.measureText(_iqLabel + ' (shown in each cell corner) \u2014 hover a cell for details:').width + 20);
    for (var _lgi = 0; _lgi < _lgItems.length; _lgi++) {
      var it = _lgItems[_lgi];
      ctx.fillStyle = it.c;
      ctx.beginPath(); ctx.arc(_lgX, _legY + 8, 4, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#475569';
      ctx.font = '11px sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(it.t, _lgX + 10, _legY + 12);
      _lgX += ctx.measureText(it.t).width + 40;
    }
    ctx.restore();
    yPtr = _legY + 24;
  }

  // ── Finalize: crop, grid lines, click handler (delegated) ──
  _finalizeOMCanvas(canvas, ctx, yPtr, lay, gridLineYs);
}

