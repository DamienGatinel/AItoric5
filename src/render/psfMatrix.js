// src/render/psfMatrix.js
//
// Extrait de src/app-monolith.js sans modification.
// 7 fonctions (APP=15, DOM=16).

// ============================================================
//  PSF MATRIX (same pupil × vergence layout as optotype matrix)
// ============================================================
// Store PSF matrix data for re-rendering with scale toggle
APP.appState.psfMatrix = null;

// ── Matrix cell PSF computation (analysis, no DOM) ──
// Shared by optotype and PSF matrix renderers.
// Returns the raw PSF Float64Array for a given wavefront residual at a given vergence.
function computeMatrixCellPSF(residualData, maskData, gridData, gN, cfg, vergence, optSupport, ws, apod, bufs) {
  var N = gN * gN;
  if (optSupport && optSupport.poly) {
    // Poly path: use computePSFAtVergence (PSF only, avoids full metrics computation)
    return computePolyPSFAtVergence(residualData, gridData, cfg, vergence, optSupport, ws, apod, bufs);
  }
  // Mono path: reuse preallocated buffers (bufs.W, bufs.r2) to avoid allocation per cell
  if (bufs && bufs.W && bufs.r2) {
    addVergenceOPDToBuffer(bufs.W, residualData, bufs.r2, N, vergence);
    return psfFromWavefront(bufs.W, maskData, gN, cfg.wavelength * 1e-3, cfg.padFactor, ws, apod);
  }
  // Fallback: allocate (should not happen if callers provide bufs)
  var vergOPD = objectVergenceOPD(gridData.X, gridData.Y, N, vergence);
  var W = new Float64Array(N);
  for (var i = 0; i < N; i++) W[i] = residualData[i] + vergOPD[i];
  return psfFromWavefront(W, maskData, gN, cfg.wavelength * 1e-3, cfg.padFactor, ws, apod);
}

/**
 * Apply neural (CSF) filtering to an optical PSF to produce a visual PSF (vPSF).
 *
 * Pipeline: PSF → FFT → OTF → multiply by neural transfer function (NTF/CSF) → IFFT → vPSF.
 * The NTF (Mannos–Sakrison CSF) is band-pass, so the resulting kernel is naturally signed
 * (has negative lobes). This is physically correct: the visual system attenuates low and
 * high spatial frequencies, producing a bipolar impulse response.
 *
 * IMPORTANT: we do NOT clamp negatives or re-normalize to sum=1, because:
 *   - clamping would destroy the band-pass character of the neural filter;
 *   - the negative lobes carry real contrast information.
 * The clip to [0, 255] happens at the final display step (image rendering), not here.
 *
 * The CSF/NTF weights must be normalized so that NTF(0,0) = 1 (DC gain = 1).
 * This ensures that a uniform field remains uniform after filtering.
 *
 * @param {Float64Array} psf - optical PSF (m × m, already normalized to sum = 1)
 * @param {number} m - padded grid size
 * @param {Float64Array} csfWeights - 2D NTF array (m × m), from buildVSOTFWeights, DC-normalized to 1
 * @param {object} [ws] - FFT workspace (optional; will be created if null)
 * @param {Float64Array} [reOut] - preallocated buffer (m*m) for real part (avoids allocation)
 * @param {Float64Array} [imOut] - preallocated buffer (m*m) for imaginary part (avoids allocation)
 * @returns {Float64Array} visual PSF (vPSF), signed kernel (may contain negative values)
 */
function applyNeuralFilterToPSF(psf, m, csfWeights, ws, reOut, imOut) {
  var size = m * m;
  var re = reOut || new Float64Array(size);
  var im = imOut || new Float64Array(size);
  if (re.length < size) re = new Float64Array(size);
  if (im.length < size) im = new Float64Array(size);
  // Copy PSF into real part, zero imaginary
  re.set(psf);
  im.fill(0);
  // PSF → OTF via FFT
  fftshift2d(re, im, m);
  fft2d(re, im, m, m, false, ws);
  fftshift2d(re, im, m);
  // Multiply OTF by NTF (neural transfer function / CSF weights)
  for (var i = 0; i < size; i++) {
    re[i] *= csfWeights[i];
    im[i] *= csfWeights[i];
  }
  // Neural OTF → vPSF via inverse FFT
  fftshift2d(re, im, m);
  fft2d(re, im, m, m, true, ws);  // inverse FFT
  fftshift2d(re, im, m);
  // GPT13-P0.1 (round-15 GPT-5.5 audit, 2026-05-08) — preserve PSF
  // diagnostics across the neural filter. Round 15 reproduced live a
  // P0 wrong-answer hazard : when cfgNeuralPSF was enabled in the
  // optotype matrix, the filtered buffer dropped `_nanRatio`,
  // `_nNaN`, `_nMask`. convolvePreviewStimulus then read 0 and the
  // BLOCKED_PSF_PARTIAL_COVERAGE guard never fired — a corrupted
  // sub-aperture wavefront could produce a finite R/Q/VA in
  // neural-CSF mode while the same wavefront blocked correctly in
  // standard mode.
  // We re-attach the source diagnostics to the return buffer so the
  // chain `applyNeuralFilterToPSF → convolvePreviewStimulus →
  // computeConvolvedImageQuality` keeps the corruption signal.
  // Always re-stamp (even with zeros) so a workspace `reOut` reused
  // across calls cannot carry stale diagnostics from a previous PSF.
  var _nr   = (psf && Number.isFinite(psf._nanRatio)) ? psf._nanRatio : 0;
  var _nNaN = (psf && Number.isFinite(psf._nNaN))     ? psf._nNaN     : 0;
  var _nMsk = (psf && Number.isFinite(psf._nMask))    ? psf._nMask    : 0;
  try {
    Object.defineProperty(re, '_nanRatio', { value: _nr,   writable: true, configurable: true, enumerable: false });
    Object.defineProperty(re, '_nNaN',     { value: _nNaN, writable: true, configurable: true, enumerable: false });
    Object.defineProperty(re, '_nMask',    { value: _nMsk, writable: true, configurable: true, enumerable: false });
  } catch (_e) {
    // Some environments restrict defineProperty on TypedArrays. Fall
    // back to direct assignment, which is functionally equivalent
    // for the consumer (only iteration order differs).
    try { re._nanRatio = _nr; re._nNaN = _nNaN; re._nMask = _nMsk; } catch (__e) {}
  }
  // Return the real part as the visual PSF (imaginary ≈ 0 for a real-valued PSF input).
  // No clamping, no re-normalization — the kernel is intentionally signed.
  return re;
}

// Matrix cell cache — avoids recomputing PSF/optotype when toggling toolbar modes
APP.cache.matrixCell = { optotype: new Map(), psf: new Map() };

// GPT12-P0.1 (round-14 GPT-5.5 audit, 2026-05-08) — runId-keyed cache.
// Round 14 reproduced live a wrong-answer hazard : two simulations
// with the same visible matrix-cell key (impId|pupil|mode|vergence|
// extra) but different cornea / OPD / config could share the same
// _iq, so the second matrix would display the score and miniature
// of the first run. We add a runId that the orchestrator
// (`plotOptotypeMatrix`) increments at the start of every fresh
// run. The cache key embeds the runId so a stale entry from a
// previous run cannot match.
APP.cache.matrixRunId = 0;
function bumpMatrixRunId() {
  APP.cache.matrixRunId = (APP.cache.matrixRunId | 0) + 1;
  return APP.cache.matrixRunId;
}
function matrixCellKey(implantId, pupil, modeKey, vergence, extra) {
  // Embed runId so the cache cannot reuse cells from a previous run.
  var runId = (APP && APP.cache && (APP.cache.matrixRunId | 0)) || 0;
  return 'r' + runId + '|'
       + (implantId || 'single') + '|'
       + pupil.toFixed(2) + '|'
       + modeKey + '|'
       + vergence.toFixed(2) + '|'
       + (extra || '');
}
function clearMatrixCellCache() {
  APP.cache.matrixCell.optotype.clear();
  APP.cache.matrixCell.psf.clear();
  if (APP.cache.monoResidual) APP.cache.monoResidual.clear();
  if (APP.uiState.matrixDisplayScaleCache) APP.uiState.matrixDisplayScaleCache.clear();
}

function renderPSFMatrixCanvas(store, scale) {
  const { results, cfg, compareMode, hoaMode, perfectMode, vergences, implantCompare } = store;

  var activeModes = getActiveMatrixModes('psfToolbar');
  var showBase = activeModes.has('base');
  var showToric = activeModes.has('toric') && (compareMode || hoaMode || perfectMode) && results.some(function(r) { return r.toric; });
  // R152a — Optimized doit être compté dans nRowsPerPupil et conditionner
  // son dessin, sinon : seul "Optimized" actif → canvas vidé.
  var showOptimToric = activeModes.has('optimToric') && results.some(function(r) { return r.optimToric; });
  var showHOA = activeModes.has('hoa') && (hoaMode || perfectMode) && results.some(function(r) { return r.hoa; });
  var showPerfect = activeModes.has('perfect') && perfectMode && results.some(function(r) { return r.perfect; });

  var _mobileMatrix = window.innerWidth <= 720;
  const psfDisplaySize = _mobileMatrix ? 110 : 80;
  const cellW = psfDisplaySize + 4, cellH = psfDisplaySize + 4;
  const labelW = _mobileMatrix ? 90 : 80, headerH = _mobileMatrix ? 38 : 30;
  const pupilBannerH = _mobileMatrix ? 32 : 26;
  const _matFontLg = _mobileMatrix ? 17 : 14;
  const _matFontMd = _mobileMatrix ? 16 : 13;
  const hasToric = showToric;
  const hasOptimToric = showOptimToric;
  const hasHOA = showHOA;
  const hasPerfect = showPerfect;
  const nRowsPerPupil = (showBase ? 1 : 0) + (hasToric ? 1 : 0) + (hasOptimToric ? 1 : 0) + (hasHOA ? 1 : 0) + (hasPerfect ? 1 : 0);
  if (nRowsPerPupil === 0) { document.getElementById('canvasPSFMatrix').width = 0; return; }
  const nCols = vergences.length;

  // R52a/R53 — toric labels are computed at render time so the matrix shows
  // both "w/o CT" (standard Toric Benefit) and "Optim." (Toric Optimizer)
  // rows side by side when both residuals are available in the result object.
  var psfModeLabels = { base: 'Std.', toric: 'w/o CT', optimToric: 'Optim.', hoa: 'T+HOA', perfect: 'ISO SA' };
  var psfModeBgColors = { base: null, toric: '#111a2a', optimToric: '#1a0e2e', hoa: '#1a112a', perfect: '#112418' };
  // Pupil banner color: light blue (small) → dark blue (large) — same as optotype matrix
  function psfPupilBannerColor(pupilMm) {
    var t = Math.max(0, Math.min(1, (pupilMm - 2.0) / 4.0));
    var r = Math.round(135 + t * (80 - 135));
    var g = Math.round(206 + t * (140 - 206));
    var b = Math.round(235 + t * (220 - 235));
    return 'rgb(' + r + ',' + g + ',' + b + ')';
  }

  // Compute total height with pupil banners
  var pupilBannerCount = 0;
  var totalImplantHeaderH = 0;
  if (implantCompare) {
    var seenImps = {};
    for (var _r of results) {
      if (!seenImps[_r.implantId]) seenImps[_r.implantId] = new Set();
      seenImps[_r.implantId].add(_r.pupil);
    }
    for (var _k in seenImps) { pupilBannerCount += seenImps[_k].size; totalImplantHeaderH += cellH; }
  } else {
    pupilBannerCount = results.length;
    // R106 — reserve a row for the implant name banner in single mode too.
    if (results.length > 0 && results[0].implantName) totalImplantHeaderH += cellH;
  }
  const totalDataRows = results.length * nRowsPerPupil;
  const estTotalH = headerH + totalImplantHeaderH + pupilBannerCount * pupilBannerH + totalDataRows * cellH + 50;
  const totalW = labelW + nCols * cellW;

  const canvas = /** @type {HTMLCanvasElement|null} */ (document.getElementById('canvasPSFMatrix'));
  if (!canvas) return;
  canvas.width = totalW; canvas.height = estTotalH + 500;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, totalW, estTotalH);

  // Header
  ctx.fillStyle = '#ccc'; ctx.font = 'bold ' + _matFontLg + 'px sans-serif'; ctx.textAlign = 'center';
  for (let c = 0; c < nCols; c++)
    ctx.fillText(`${vergences[c] >= 0 ? '+' : ''}${vergences[c].toFixed(2)} D`, labelW + c * cellW + cellW / 2, headerH - 6);

  // Pupil banner on dark background
  function drawPsfPupilBanner(yPos, pupilMm) {
    var text = pupilMm.toFixed(1) + ' mm';
    ctx.font = 'bold ' + _matFontMd + 'px sans-serif';
    var tw = ctx.measureText(text).width;
    var bw = tw + 16, bh = 20, bx = 4, by = yPos + (pupilBannerH - bh) / 2;
    ctx.fillStyle = psfPupilBannerColor(pupilMm);
    ctx.beginPath();
    var r = 4;
    ctx.moveTo(bx + r, by); ctx.lineTo(bx + bw - r, by); ctx.quadraticCurveTo(bx + bw, by, bx + bw, by + r);
    ctx.lineTo(bx + bw, by + bh - r); ctx.quadraticCurveTo(bx + bw, by + bh, bx + bw - r, by + bh);
    ctx.lineTo(bx + r, by + bh); ctx.quadraticCurveTo(bx, by + bh, bx, by + bh - r);
    ctx.lineTo(bx, by + r); ctx.quadraticCurveTo(bx, by, bx + r, by);
    ctx.fill();
    ctx.fillStyle = '#fff'; ctx.textAlign = 'left';
    ctx.fillText(text, bx + 8, by + 14);
    // Subtle line across
    ctx.strokeStyle = 'rgba(100,180,255,0.15)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(bx + bw + 6, yPos + pupilBannerH / 2); ctx.lineTo(totalW, yPos + pupilBannerH / 2); ctx.stroke();
  }

  var _psfMatApod = null; // SCE apodization for current PSF pupil block
  var _psfMatSupport = null; // opticsSupport for current pupil block (mono or poly)
  var _psfMatWS = null; // FFT workspace for current pupil block
  var _psfMatBufs = null; // reusable buffers for poly PSF
  function drawPSFRow(yPos, residualData, maskData, gridData, gN, modeKey, bgColor, cacheKeyBase) {
    const N = gN * gN;
    const m = gN * cfg.padFactor;
    if (bgColor) {
      ctx.fillStyle = bgColor;
      ctx.fillRect(labelW, yPos, nCols * cellW, cellH);
    }
    // Mode label — same style as optotype matrix
    ctx.fillStyle = modeKey === 'base' ? '#aaa' : (modeKey === 'toric' ? '#64b5f6' : modeKey === 'hoa' ? '#b39ddb' : '#81c784');
    ctx.font = 'bold ' + _matFontMd + 'px sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(psfModeLabels[modeKey] || modeKey, labelW - 6, yPos + cellH / 2 + 5);
    const psfCache = APP.cache.matrixCell.psf;

    for (let ci = 0; ci < nCols; ci++) {
      const L = vergences[ci];
      const ck = cacheKeyBase ? matrixCellKey(cacheKeyBase.impId, cacheKeyBase.pupil, cacheKeyBase.mode, L, scale) : null;
      let tmpCanvas = ck ? psfCache.get(ck) : null;

      if (!tmpCanvas) {
        var psf = computeMatrixCellPSF(residualData, maskData, gridData, gN, cfg, L, _psfMatSupport, _psfMatWS, _psfMatApod, _psfMatBufs);

        const c = m >> 1;
        const half = Math.min(40, c - 1);
        const sz = 2 * half + 1;
        const view = new Float64Array(sz * sz);
        let maxV = 0;

        if (scale === 'log') {
          let rawMax = 0;
          for (let y = 0; y < sz; y++)
            for (let x = 0; x < sz; x++) {
              const v = psf[(c - half + y) * m + (c - half + x)];
              if (v > rawMax) rawMax = v;
            }
          for (let y = 0; y < sz; y++)
            for (let x = 0; x < sz; x++) {
              const v = psf[(c - half + y) * m + (c - half + x)];
              const logV = Math.log10(v / (rawMax || 1) + 1e-6);
              view[y * sz + x] = logV;
              if (logV > maxV) maxV = logV;
            }
        } else {
          for (let y = 0; y < sz; y++)
            for (let x = 0; x < sz; x++) {
              const v = psf[(c - half + y) * m + (c - half + x)];
              view[y * sz + x] = v;
              if (v > maxV) maxV = v;
            }
        }

        tmpCanvas = document.createElement('canvas');
        tmpCanvas.width = sz; tmpCanvas.height = sz;
        drawImage2DCanvas(tmpCanvas, view, sz, sz, 'jet', scale === 'log' ? -6 : 0, maxV);
        if (ck) psfCache.set(ck, tmpCanvas);
      }

      const dx = labelW + ci * cellW + 2, dy = yPos + 2;
      ctx.drawImage(tmpCanvas, dx, dy, psfDisplaySize, psfDisplaySize);
    }
  }

  let yPtr = headerH;
  const gridLineYs = [];

  function renderPsfPupilBlock(res, impId) {
    const gN = cfg.gridN;
    const N = gN * gN;
    _psfMatApod = buildSCEApod(res.grid, cfg);
    // F-P2.3 — surface FFT OOM as user-facing notifyError instead of crash.
    _psfMatWS = (typeof createFFTWorkspaceSafe === 'function')
                  ? createFFTWorkspaceSafe(cfg.gridN, cfg.padFactor, 'PSF matrix')
                  : createFFTWorkspace(cfg.gridN, cfg.padFactor);
    if (!_psfMatWS) return;
    _psfMatSupport = prepareOpticsSupport(res.grid, cfg, _psfMatApod, _psfMatWS);
    _psfMatBufs = {
      r2: precomputeR2(res.grid.X, res.grid.Y, N),
      W: new Float64Array(N),
      psfPoly: new Float64Array(_psfMatSupport.m * _psfMatSupport.m),
      tmpResamp: new Float64Array(_psfMatSupport.m * _psfMatSupport.m)
    };

    if (!APP.uiState.matrixGroupByPupil || !implantCompare) {
      drawPsfPupilBanner(yPtr, res.pupil);
      yPtr += pupilBannerH;
    }

    if (showBase) {
      gridLineYs.push(yPtr);
      drawPSFRow(yPtr, res.residual, res.mask, res.grid, gN, 'base', null, {impId: impId, pupil: res.pupil, mode: 'base'});
      yPtr += cellH;
    }
    if (hasToric && res.toric) {
      gridLineYs.push(yPtr);
      drawPSFRow(yPtr, res.toric.residual, res.mask, res.grid, gN, 'toric', psfModeBgColors.toric, {impId: impId, pupil: res.pupil, mode: 'toric'});
      yPtr += cellH;
    }
    if (hasOptimToric && res.optimToric) {
      gridLineYs.push(yPtr);
      drawPSFRow(yPtr, res.optimToric.residual, res.mask, res.grid, gN, 'optimToric', psfModeBgColors.optimToric, {impId: impId, pupil: res.pupil, mode: 'optimToric'});
      yPtr += cellH;
    }
    if (hasHOA && res.hoa) {
      gridLineYs.push(yPtr);
      drawPSFRow(yPtr, res.hoa.residual, res.mask, res.grid, gN, 'hoa', psfModeBgColors.hoa, {impId: impId, pupil: res.pupil, mode: 'hoa'});
      yPtr += cellH;
    }
    if (hasPerfect && res.perfect) {
      gridLineYs.push(yPtr);
      drawPSFRow(yPtr, res.perfect.residual, res.mask, res.grid, gN, 'perfect', psfModeBgColors.perfect, {impId: impId, pupil: res.pupil, mode: 'perfect'});
      yPtr += cellH;
    }
    gridLineYs.push(yPtr);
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
      const pupilSet = new Set();
      for (const r of results) pupilSet.add(r.pupil);
      const pupils = Array.from(pupilSet).sort(function(a, b) { return a - b; });

      for (const pup of pupils) {
        // Pupil diameter header banner
        drawPsfPupilBanner(yPtr, pup);
        yPtr += pupilBannerH;

        for (const impId of implantIds) {
          const res = results.find(r => r.implantId === impId && r.pupil === pup);
          if (!res) continue;
          const imp = implantMeta[impId];

          // Small implant label
          ctx.fillStyle = imp.color + '44';
          ctx.fillRect(0, yPtr, totalW, Math.round(cellH * 0.6));
          ctx.fillStyle = '#90caf9';
          ctx.font = 'bold ' + _matFontMd + 'px sans-serif';
          ctx.textAlign = 'left';
          ctx.fillText('◆ ' + imp.name, 6, yPtr + Math.round(cellH * 0.3) + 4);
          yPtr += Math.round(cellH * 0.6);

          renderPsfPupilBlock(res, res.implantId);
        }
      }
    } else {
      // ── GROUP BY IMPLANT (original behavior) ──
      for (const impId of implantIds) {
        const impResults = results.filter(r => r.implantId === impId);
        const imp = implantMeta[impId];

        // Implant header banner
        ctx.fillStyle = imp.color + '44';
        ctx.fillRect(0, yPtr, totalW, cellH);
        ctx.fillStyle = '#90caf9';
        ctx.font = 'bold ' + _matFontMd + 'px sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(`◆ ${imp.name}`, 6, yPtr + cellH / 2 + 4);
        yPtr += cellH;

        for (const res of impResults) {
          renderPsfPupilBlock(res, res.implantId);
        }
      }
    }
  } else {
    // R106 — single-implant mode also displays the implant name banner at
    // the top, so the user sees which IOL (or "No IOL (cornea only)") the
    // PSF matrix corresponds to. Previously this banner only existed in
    // multi-implant mode.
    if (results.length > 0 && results[0].implantName) {
      var _sImp = results[0];
      ctx.fillStyle = (_sImp.implantColor || '#1e293b') + '44';
      ctx.fillRect(0, yPtr, totalW, cellH);
      ctx.fillStyle = '#90caf9';
      ctx.font = 'bold ' + _matFontMd + 'px sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText('◆ ' + _sImp.implantName, 6, yPtr + cellH / 2 + 4);
      yPtr += cellH;
    }
    for (const res of results) {
      renderPsfPupilBlock(res, res.implantId || 'single');
    }
  }

  // Crop canvas to actual drawn height
  const actualPsfH = yPtr;
  if (canvas.height !== actualPsfH) {
    var psfImgCopy = ctx.getImageData(0, 0, totalW, actualPsfH);
    canvas.height = actualPsfH;
    ctx.putImageData(psfImgCopy, 0, 0);
  }
  // Vertical grid lines
  ctx.strokeStyle = '#333'; ctx.lineWidth = 0.5;
  for (let c = 0; c <= nCols; c++) {
    ctx.beginPath(); ctx.moveTo(labelW + c * cellW, headerH); ctx.lineTo(labelW + c * cellW, actualPsfH); ctx.stroke();
  }
  // Horizontal grid lines at cell boundaries
  for (const gy of gridLineYs) {
    ctx.beginPath(); ctx.moveTo(labelW, gy); ctx.lineTo(totalW, gy); ctx.stroke();
  }
}

function rerenderPSFMatrix() {
  if (!APP.appState.psfMatrix) return;
  var scaleRadio = document.querySelector('input[name="psfMatrixScale"]:checked');
  var scale = scaleRadio ? scaleRadio.value : 'linear';
  renderPSFMatrixCanvas(APP.appState.psfMatrix, scale);
}

async function plotPSFMatrix(results, cfg, compareMode, hoaMode, perfectMode, implantCompare) {
  if (results.length === 0) return;
  const vergences = [];
  for (let v = 0.5; v >= -4.0 - 0.01; v -= 0.5) vergences.push(Math.round(v * 100) / 100);

  // Store for re-rendering
  APP.appState.psfMatrix = { results, cfg, compareMode, hoaMode, perfectMode, vergences, implantCompare };

  // Setup PSF toolbar buttons visibility
  var ptb = document.getElementById('psfToolbar');
  var pHasToric = (compareMode || hoaMode || perfectMode) && results.some(function(r) { return r.toric; });
  var pHasOptimToric = results.some(function(r) { return r.optimToric; });
  var pHasHOA = (hoaMode || perfectMode) && results.some(function(r) { return r.hoa; });
  var pHasPerfect = perfectMode && results.some(function(r) { return r.perfect; });
  if (pHasToric || pHasOptimToric || pHasHOA || pHasPerfect) {
    ptb.style.display = '';
    ptb.querySelectorAll('.mat-mode').forEach(function(b) {
      const bEl = /** @type {HTMLElement} */ (b);
      if (bEl.dataset.mode === 'toric') bEl.style.display = pHasToric ? '' : 'none';
      if (bEl.dataset.mode === 'optimToric') bEl.style.display = pHasOptimToric ? '' : 'none';
      if (bEl.dataset.mode === 'hoa') bEl.style.display = pHasHOA ? '' : 'none';
      if (bEl.dataset.mode === 'perfect') bEl.style.display = pHasPerfect ? '' : 'none';
      bEl.classList.add('active');
    });
  } else {
    ptb.style.display = 'none';
  }
  // Show group-by-pupil button only in multi-implant mode
  var psfGrpBtn = document.getElementById('psfGroupByPupil');
  if (psfGrpBtn) (/** @type {HTMLElement} */ (psfGrpBtn)).style.display = implantCompare ? 'flex' : 'none';

  // Add scale toggle if not already present
  const container = /** @type {HTMLElement} */ (document.getElementById('psfMatrixContainer'));
  let toggleDiv = container.querySelector('.psf-matrix-toggle');
  if (!toggleDiv) {
    toggleDiv = document.createElement('div');
    toggleDiv.className = 'psf-matrix-toggle';
    toggleDiv.style.marginBottom = '12px';
    const label = document.createElement('label');
    label.textContent = T('psfScale') + ': ';
    label.style.fontWeight = '600';
    label.style.marginRight = '12px';

    const linearRadio = document.createElement('input');
    linearRadio.type = 'radio'; linearRadio.name = 'psfMatrixScale';
    linearRadio.value = 'linear'; linearRadio.checked = true;
    linearRadio.style.marginRight = '4px';
    const linearLabel = document.createElement('label');
    linearLabel.style.display = 'inline'; linearLabel.style.marginRight = '16px';
    linearLabel.appendChild(linearRadio);
    linearLabel.appendChild(document.createTextNode(T('psfLinear')));

    const logRadio = document.createElement('input');
    logRadio.type = 'radio'; logRadio.name = 'psfMatrixScale';
    logRadio.value = 'log'; logRadio.style.marginRight = '4px';
    const logLabel = document.createElement('label');
    logLabel.style.display = 'inline';
    logLabel.appendChild(logRadio);
    logLabel.appendChild(document.createTextNode(T('psfLog')));

    toggleDiv.appendChild(label);
    toggleDiv.appendChild(linearLabel);
    toggleDiv.appendChild(logLabel);
    container.insertBefore(toggleDiv, container.firstChild);

    // Attach event listeners
    [linearRadio, logRadio].forEach(radio => {
      radio.addEventListener('change', () => { rerenderPSFMatrix(); });
    });
  }

  renderPSFMatrixCanvas(APP.appState.psfMatrix, 'linear');
}

