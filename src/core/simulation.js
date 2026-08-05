// src/core/simulation.js
//
// Orchestrateurs de simulation optique through-focus.
//
// 3 fonctions :
//   - sweepThroughFocus(residual, grid, cfg, vergences, ...)   : balaie plusieurs vergences objet
//   - findTFIndices(tfRows)                                    : trouve l'index "best" et "distance"
//   - simulateResidualCase(corneaOPD, implantOPD, grid, ...)   : simulation d'un cas residuel
//
// Dependances runtime (appels a d'autres fonctions globales) :
//   - createFFTWorkspace, fft2d, fftshift2d    -> src/core/fft.js
//   - psfFromWavefront, otfFromPsf, mtfFromOtf -> src/core/psfMtf.js
//   - strehlRatio, sampleMTFaxesXY, sampleMTFa -> src/core/psfMtf.js
//   - computeEEandHalo, encircledEnergy        -> src/core/psfMtf.js
//   - precomputeR2, bilinearResamplePlan, ...  -> restent dans src/app-monolith.js
//
// Aucune reference APP.* ou DOM. Fonctions pures coordonnant d'autres fonctions.
// Doit etre charge APRES fft.js, psfMtf.js et AVANT src/app-monolith.js.
// Extrait sans modification de code.

/**
 * Sweep through a range of object vergences, computing full optical metrics at each step.
 * For each vergence L (diopters), adds L·r² defocus to the residual wavefront,
 * computes the PSF (mono or polychromatic), and extracts Strehl, MTF, VSOTF, MTFa.
 *
 * Polychromatic mode: sums weighted PSFs across spectral lines, resampling each
 * to the reference-λ retinal grid via precomputed bilinear plans.
 *
 * @param {Float64Array} residual - Residual wavefront OPD after piston/tilt/defocus removal (µm)
 * @param {PupilGrid} grid - Pupil sampling grid
 * @param {RuntimeConfig} cfg - Simulation configuration
 * @param {number[]} vergences - Array of object vergences to evaluate (D)
 * @param {Float64Array[]|null} vergCache - Precomputed vergence OPD arrays (or null)
 * @param {Float64Array} psfDL - Diffraction-limited PSF (for Strehl normalisation)
 * @param {number} dxRetMm - Retinal pixel pitch (mm)
 * @param {number} nPadded - Padded grid dimension
 * @param {Function|null} progressCb - Optional async progress callback(index, vergence)
 * @param {FFTWorkspace} sharedWS - Shared FFT workspace
 * @param {Float64Array|null} apod - Stiles-Crawford apodisation mask (or null)
 * @param {OpticsSupport} opticsSupport - Precomputed optics context
 * @returns {Promise<TFResult>}
 */
async function sweepThroughFocus(residual, grid, cfg, vergences, vergCache, psfDL, dxRetMm, nPadded, progressCb, sharedWS, apod, opticsSupport) {
  const N = cfg.gridN * cfg.gridN;
  const tfRows = [];
  // GPT5-P0.2 (round-7) — hoisted from the mono branch so the poly
  // branch can also stamp BLOCKED_PSF_PARTIAL_COVERAGE / BLOCKED_TIMEOUT.
  var _SS_sim = (typeof window !== 'undefined' && window.SCORE_STATUS) || null;
  // GPT6-P1.3 (round-8 GPT-5.5 audit, 2026-05-08) — timeout machinery
  // hoisted ABOVE the mono/poly branch so the poly path can use it
  // too. Round 7 added abortSignal handling in poly but the per-cell
  // and sweep budgets were still mono-only, leaving heavy poly sweeps
  // able to hang the tab.
  var perCellTimeoutMs_top = (cfg && Number.isFinite(cfg.psfTimeoutMs)) ? cfg.psfTimeoutMs : 5000;
  var sweepStartedAt_top   = (typeof Date !== 'undefined') ? Date.now() : 0;
  var sweepTimeoutMs_top   = (cfg && Number.isFinite(cfg.sweepTimeoutMs))
                              ? cfg.sweepTimeoutMs
                              : Math.max(30000, perCellTimeoutMs_top * vergences.length);
  var timedOut_top = false;
  // F-P2.3 (Opus follow-up S1.3, 2026-05-06) — wrap createFFTWorkspace
  // so the typed FFT_WORKSPACE_OOM error surfaces a user-actionable
  // notification instead of bubbling up as an uncaught exception. The
  // sweep returns an empty tfRows array — the caller's matrix renderer
  // will see no data and can show "Memory limit reached" rather than
  // a half-rendered matrix.
  let opticsWS;
  if (sharedWS) {
    opticsWS = sharedWS;
  } else {
    try {
      opticsWS = createFFTWorkspace(cfg.gridN, cfg.padFactor);
    } catch (e) {
      if (e && e.code === 'FFT_WORKSPACE_OOM') {
        if (typeof notifyError === 'function') {
          notifyError('Memory limit reached for this gridN/padFactor. Reduce gridN (try 256 or 512) or padFactor and retry.');
        } else if (typeof console !== 'undefined' && console.error) {
          console.error('[sweepThroughFocus] FFT OOM:', e.message);
        }
        return { tfRows: [], bestIdx: -1, distIdx: -1 };
      }
      throw e;
    }
  }

  // Use polychromatic pipeline if opticsSupport provided and poly mode is on
  if (opticsSupport && opticsSupport.poly) {
    var m = opticsSupport.m;
    var buffers = {
      r2: precomputeR2(grid.X, grid.Y, N),
      W: new Float64Array(N),
      psfPoly: new Float64Array(m * m),
      tmpResamp: new Float64Array(m * m)
    };
    for (var vi = 0; vi < vergences.length; vi++) {
      var L = vergences[vi];
      // GPT5-P0.2 + GPT6-P1.3 — share abort/timeout/sweep budgets
      // between mono and poly paths.
      if (cfg && cfg.abortSignal && cfg.abortSignal.aborted) {
        tfRows.push(_tfBlockedRow(
          L, cfg,
          _SS_sim ? (_SS_sim.BLOCKED_TIMEOUT || _SS_sim.BLOCKED_DEGENERATE) : 'blocked_timeout',
          'user_aborted'
        ));
        continue;
      }
      // GPT6-P1.3 — sweep budget exceeded ; mark remaining cells
      // BLOCKED_TIMEOUT and bail.
      if (timedOut_top
          || (sweepStartedAt_top && Date.now() - sweepStartedAt_top > sweepTimeoutMs_top)) {
        timedOut_top = true;
        tfRows.push(_tfBlockedRow(
          L, cfg,
          _SS_sim ? (_SS_sim.BLOCKED_TIMEOUT || _SS_sim.BLOCKED_DEGENERATE) : 'blocked_timeout',
          'sweep_timeout'
        ));
        continue;
      }
      var cellStartedAt_p = (typeof Date !== 'undefined') ? Date.now() : 0;
      var metrics = computeOpticalMetricsAtVergence(residual, grid, cfg, L, opticsSupport, opticsWS, apod, buffers);
      // GPT5-P0.2 (round-7) — block the polychromatic TF row when the
      // aggregated PSF carries _nanRatio > 5%. Same logic as the mono
      // path 100 lines below ; round 6 added the mono guard but left
      // the poly one open.
      if (metrics && metrics.psf && Number.isFinite(metrics.psf._nanRatio)
          && metrics.psf._nanRatio > 0.05) {
        tfRows.push(_tfBlockedRow(
          L, cfg,
          _SS_sim ? (_SS_sim.BLOCKED_PSF_PARTIAL_COVERAGE || _SS_sim.BLOCKED_DEGENERATE) : 'blocked_psf_partial_coverage',
          'psf_partial_nan_coverage',
          {
            psfNanRatio: metrics.psf._nanRatio,
            psfNNaN: metrics.psf._nNaN || 0,
            psfNMask: metrics.psf._nMask || 0
          }
        ));
        if (progressCb) { await progressCb(vi, L); } else if (vi % 10 === 0) { await sleep(0); }
        continue;
      }
      var row = {
        vergence: L,
        strehl: metrics.strehl,
        vsotf: Number.isFinite(metrics.vsotf) ? metrics.vsotf : NaN,
        vsotfRaw: metrics.vsotfRaw, logVsotf: metrics.logVsotf,
        mtfAxisMode: metrics.mtfAxisMode || _mtfAxisModeFallback(cfg),
        mtfFreqUnit: metrics.mtfFreqUnit || 'cycles_per_mm_retina',
        mtf20: Number.isFinite(metrics.mtf20) ? metrics.mtf20 : NaN,
        mtf50: Number.isFinite(metrics.mtf50) ? metrics.mtf50 : NaN,
        mtf100: Number.isFinite(metrics.mtf100) ? metrics.mtf100 : NaN,
        mtf20_x: Number.isFinite(metrics.mtf20_x) ? metrics.mtf20_x : NaN,
        mtf50_x: Number.isFinite(metrics.mtf50_x) ? metrics.mtf50_x : NaN,
        mtf100_x: Number.isFinite(metrics.mtf100_x) ? metrics.mtf100_x : NaN,
        mtf20_y: Number.isFinite(metrics.mtf20_y) ? metrics.mtf20_y : NaN,
        mtf50_y: Number.isFinite(metrics.mtf50_y) ? metrics.mtf50_y : NaN,
        mtf100_y: Number.isFinite(metrics.mtf100_y) ? metrics.mtf100_y : NaN,
        mtf20_sag: Number.isFinite(metrics.mtf20_sag) ? metrics.mtf20_sag : NaN,
        mtf50_sag: Number.isFinite(metrics.mtf50_sag) ? metrics.mtf50_sag : NaN,
        mtf100_sag: Number.isFinite(metrics.mtf100_sag) ? metrics.mtf100_sag : NaN,
        mtf20_tan: Number.isFinite(metrics.mtf20_tan) ? metrics.mtf20_tan : NaN,
        mtf50_tan: Number.isFinite(metrics.mtf50_tan) ? metrics.mtf50_tan : NaN,
        mtf100_tan: Number.isFinite(metrics.mtf100_tan) ? metrics.mtf100_tan : NaN,
        mtf20_radial: Number.isFinite(metrics.mtf20_radial) ? metrics.mtf20_radial : NaN,
        mtf50_radial: Number.isFinite(metrics.mtf50_radial) ? metrics.mtf50_radial : NaN,
        mtf100_radial: Number.isFinite(metrics.mtf100_radial) ? metrics.mtf100_radial : NaN,
        mtfr20: Number.isFinite(metrics.mtfr20) ? metrics.mtfr20 : NaN,
        mtfr50: Number.isFinite(metrics.mtfr50) ? metrics.mtfr50 : NaN,
        mtfr100: Number.isFinite(metrics.mtfr100) ? metrics.mtfr100 : NaN,
        mtfMeridianTangentialDeg: Number.isFinite(metrics.mtfMeridianTangentialDeg) ? metrics.mtfMeridianTangentialDeg : NaN,
        mtfMeridianSagittalDeg: Number.isFinite(metrics.mtfMeridianSagittalDeg) ? metrics.mtfMeridianSagittalDeg : NaN,
        mtfMeridianRatio: Number.isFinite(metrics.mtfMeridianRatio) ? metrics.mtfMeridianRatio : NaN,
        mtfa: Number.isFinite(metrics.mtfa) ? metrics.mtfa : NaN
      };
      // Round 4.3 — optionally cache PSF for the VA-threshold sweep
      // (predictedLogMARFromReading). Off by default to keep memory low;
      // the Reading-TF "Compute VA threshold" button enables it before
      // launching a fresh simulation. We deep-copy the PSF because the
      // poly pipeline reuses a shared psfPoly buffer across vergences.
      if (cfg && cfg.cacheTfPsfs && metrics && metrics.psf) {
        // GPT5-P0.1 (round-7) — preserve _nanRatio across the cache copy.
        row.psf = (typeof copyPsfWithDiagnostics === 'function')
                    ? copyPsfWithDiagnostics(metrics.psf)
                    : new Float64Array(metrics.psf);
        row.dxRetMm = metrics.dxRetMm;
        row.m = opticsSupport.m;
      }
      // GPT7-P1.5 (round-9 GPT-5.5 audit, 2026-05-08) — per-cell budget
      // for the polychromatic path. The mono path 100 lines below
      // already does this ; the poly path created `cellStartedAt_p`
      // (line 124) but never checked it, so a surgeon running a
      // multifocal × deep TF sweep had no way to know which cells
      // were taking minutes to compute. We surface the overrun on
      // `row._cellMs` and `console.warn` exactly like the mono path.
      if (cellStartedAt_p && (Date.now() - cellStartedAt_p) > perCellTimeoutMs_top) {
        row._cellMs = Date.now() - cellStartedAt_p;
        if (typeof console !== 'undefined' && console.warn) {
          if (!sweepThroughFocus._warnedSlowCellPoly) sweepThroughFocus._warnedSlowCellPoly = 0;
          if (sweepThroughFocus._warnedSlowCellPoly < 3) {
            console.warn('[simulation/poly] cell at vergence ' + L.toFixed(2) + ' D took '
                       + row._cellMs + ' ms (budget ' + perCellTimeoutMs_top
                       + ' ms). Consider reducing gridN/padFactor or polychromatic samples.');
            sweepThroughFocus._warnedSlowCellPoly++;
          }
        }
      }
      tfRows.push(row);
      if (progressCb) { await progressCb(vi, L); } else if (vi % 10 === 0) { await sleep(0); }
    }
    var idx = findTFIndices(tfRows);
    return { tfRows: tfRows, bestIdx: idx.bestIdx, distIdx: idx.distIdx };
  }

  // Legacy monochromatic path (also used when opticsSupport is mono)
  const W = new Float64Array(N);
  const wavelengthUm = cfg.wavelength * 1e-3;
  // Audit 2026-05-04 — fallback bumped 32 → 64 (see configBridge.js).
  const mtfrAngles = cfg.mtfrAngles || 64;
  var _psfDL = opticsSupport ? opticsSupport.psfDL : psfDL;
  var _dxRetMm = opticsSupport ? opticsSupport.dxRetMm : dxRetMm;
  var _nPadded = opticsSupport ? opticsSupport.m : nPadded;
  const vsSupport = opticsSupport ? opticsSupport.vsSupport : getVSOTFSupport(_psfDL, _nPadded, _dxRetMm, cfg.fEye, null);
  const r2 = vergCache ? null : precomputeR2(grid.X, grid.Y, N);

  // O-P1.1 (Opus audit B2.7 / S6 timeout, 2026-05-06) — per-cell budget.
  // A multifocal IOL × deep TF sweep × small pupil can hang for many
  // minutes ; the surgeon force-quits the tab. We cap the per-cell PSF
  // computation at cfg.psfTimeoutMs (default 5000 ms) and the whole
  // sweep at cfg.sweepTimeoutMs (default 60 s × number of vergences).
  // JS being single-threaded, we can't truly interrupt a running FFT —
  // but we CAN detect that an iteration overran AND skip subsequent
  // ones with a BLOCKED_TIMEOUT row, instead of letting the matrix hang
  // indefinitely. Also honours cfg.abortSignal (AbortController-style)
  // for explicit user cancel.
  // GPT6-P1.3 — alias the hoisted timeout vars so the existing mono
  // loop below keeps working without a wider rename.
  var perCellTimeoutMs = perCellTimeoutMs_top;
  var sweepStartedAt   = sweepStartedAt_top;
  var sweepTimeoutMs   = sweepTimeoutMs_top;
  var timedOut         = timedOut_top;

  for (let vi = 0; vi < vergences.length; vi++) {
    const L = vergences[vi];
    // O-P1.1 — abort signal check (cooperative cancel).
    if (cfg && cfg.abortSignal && cfg.abortSignal.aborted) {
      timedOut = true;
      tfRows.push(_tfBlockedRow(
        L, cfg,
        _SS_sim ? _SS_sim.BLOCKED_TIMEOUT || _SS_sim.BLOCKED_DEGENERATE : 'blocked_timeout',
        'user_aborted'
      ));
      continue;
    }
    // O-P1.1 — sweep budget exceeded ; mark remaining cells as
    // BLOCKED_TIMEOUT and bail rather than hanging the tab.
    if (timedOut || (sweepStartedAt && Date.now() - sweepStartedAt > sweepTimeoutMs)) {
      timedOut = true;
      tfRows.push(_tfBlockedRow(
        L, cfg,
        _SS_sim ? _SS_sim.BLOCKED_TIMEOUT || _SS_sim.BLOCKED_DEGENERATE : 'blocked_timeout',
        'sweep_timeout'
      ));
      continue;
    }
    var cellStartedAt = (typeof Date !== 'undefined') ? Date.now() : 0;
    if (vergCache) {
      const vergOPD = vergCache[vi];
      for (let i = 0; i < N; i++) W[i] = residual[i] + vergOPD[i];
    } else {
      addVergenceOPDToBuffer(W, residual, r2, N, L);
    }

    const psf = psfFromWavefront(W, grid.mask, cfg.gridN, wavelengthUm, cfg.padFactor, opticsWS, apod);
    // GPT4-P1.6 (round-6 GPT-5.5 audit, 2026-05-07) — block the
    // optical TF row when the PSF was computed on a sub-aperture
    // (NaN cells in the wavefront mask). Without this guard, the
    // surgeon could see Strehl/MTF/VSOTF numbers from a corrupted
    // Pentacam topography even though the optotype path bloqued the
    // R-score downstream. The optical TF curve and CSV are
    // surgeon-facing surfaces too — they must show a NaN row, not a
    // misleading numeric one.
    if (psf && Number.isFinite(psf._nanRatio) && psf._nanRatio > 0.05) {
      tfRows.push(_tfBlockedRow(
        L, cfg,
        _SS_sim ? (_SS_sim.BLOCKED_PSF_PARTIAL_COVERAGE || _SS_sim.BLOCKED_DEGENERATE) : 'blocked_psf_partial_coverage',
        'psf_partial_nan_coverage',
        {
          psfNanRatio: psf._nanRatio,
          psfNNaN: psf._nNaN || 0,
          psfNMask: psf._nMask || 0
        }
      ));
      if (progressCb) { await progressCb(vi, L); } else if (vi % 10 === 0) { await sleep(0); }
      continue;
    }
    const otf = otfFromPsf(psf, _nPadded, opticsWS);
    const vsotf = vsotfFromOtf(otf.re, otf.im, vsSupport);
    const mtf = mtfFromOtf(otf.re, otf.im, _nPadded, opticsWS);
    const mtfXY  = (typeof sampleMTFresolved === 'function')
      ? sampleMTFresolved(mtf, _nPadded, _dxRetMm, cfg.mtfFreqs, cfg)
      : sampleMTFmeanXY(mtf, _nPadded, _dxRetMm, cfg.mtfFreqs, cfg);
    const mtfRad = sampleMTFradial(mtf, _nPadded, _dxRetMm, cfg.mtfFreqs, mtfrAngles);
    const mtfa   = sampleMTFa(mtf, _nPadded, _dxRetMm, cfg.mtfaMaxFreq, cfg.mtfaStep, cfg.mtfaAngles);

    const _f20 = cfg.mtfFreqs[0], _f50 = cfg.mtfFreqs[1], _f100 = cfg.mtfFreqs[2];
    const _m20  = mtfXY[_f20];
    const _m50  = mtfXY[_f50];
    const _m100 = mtfXY[_f100];
    const _r20  = mtfRad[_f20];
    const _r50  = mtfRad[_f50];
    const _r100 = mtfRad[_f100];
    const _mer  = mtfXY._meridians || null;

    var monoRow = {
      vergence: L,
      strehl: strehlRatio(psf, _psfDL),
      vsotf: Number.isFinite(vsotf.clipped) ? vsotf.clipped : NaN,
      vsotfRaw: vsotf.raw, logVsotf: vsotf.log,
      mtfAxisMode: mtfXY._mtfAxisMode || _mtfAxisModeFallback(cfg),
      mtfFreqUnit: mtfXY._mtfFreqUnit || 'cycles_per_mm_retina',
      mtf20: Number.isFinite(_m20) ? _m20 : NaN,
      mtf50: Number.isFinite(_m50) ? _m50 : NaN,
      mtf100: Number.isFinite(_m100) ? _m100 : NaN,
      mtf20_x: Number.isFinite(mtfXY['x_' + _f20]) ? mtfXY['x_' + _f20] : NaN,
      mtf50_x: Number.isFinite(mtfXY['x_' + _f50]) ? mtfXY['x_' + _f50] : NaN,
      mtf100_x: Number.isFinite(mtfXY['x_' + _f100]) ? mtfXY['x_' + _f100] : NaN,
      mtf20_y: Number.isFinite(mtfXY['y_' + _f20]) ? mtfXY['y_' + _f20] : NaN,
      mtf50_y: Number.isFinite(mtfXY['y_' + _f50]) ? mtfXY['y_' + _f50] : NaN,
      mtf100_y: Number.isFinite(mtfXY['y_' + _f100]) ? mtfXY['y_' + _f100] : NaN,
      mtf20_sag: Number.isFinite(mtfXY['sag_' + _f20]) ? mtfXY['sag_' + _f20] : NaN,
      mtf50_sag: Number.isFinite(mtfXY['sag_' + _f50]) ? mtfXY['sag_' + _f50] : NaN,
      mtf100_sag: Number.isFinite(mtfXY['sag_' + _f100]) ? mtfXY['sag_' + _f100] : NaN,
      mtf20_tan: Number.isFinite(mtfXY['tan_' + _f20]) ? mtfXY['tan_' + _f20] : NaN,
      mtf50_tan: Number.isFinite(mtfXY['tan_' + _f50]) ? mtfXY['tan_' + _f50] : NaN,
      mtf100_tan: Number.isFinite(mtfXY['tan_' + _f100]) ? mtfXY['tan_' + _f100] : NaN,
      mtf20_radial: Number.isFinite(_r20) ? _r20 : NaN,
      mtf50_radial: Number.isFinite(_r50) ? _r50 : NaN,
      mtf100_radial: Number.isFinite(_r100) ? _r100 : NaN,
      mtfr20: Number.isFinite(_r20) ? _r20 : NaN,
      mtfr50: Number.isFinite(_r50) ? _r50 : NaN,
      mtfr100: Number.isFinite(_r100) ? _r100 : NaN,
      mtfMeridianTangentialDeg: _mer && Number.isFinite(_mer.thetaTdeg) ? _mer.thetaTdeg : NaN,
      mtfMeridianSagittalDeg: _mer && Number.isFinite(_mer.thetaSdeg) ? _mer.thetaSdeg : NaN,
      mtfMeridianRatio: _mer && Number.isFinite(_mer.ratio) ? _mer.ratio : NaN,
      mtfa: Number.isFinite(mtfa) ? mtfa : NaN
    };
    // Round 4.3 — optionally cache PSF for the VA-threshold sweep.
    // Mono path: psf comes from psfFromWavefront which uses the workspace
    // buffer, so a copy is mandatory before the next iteration overwrites it.
    if (cfg && cfg.cacheTfPsfs) {
      // GPT5-P0.1 (round-7) — preserve _nanRatio across the cache copy.
      monoRow.psf = (typeof copyPsfWithDiagnostics === 'function')
                      ? copyPsfWithDiagnostics(psf)
                      : new Float64Array(psf);
      monoRow.dxRetMm = _dxRetMm;
      monoRow.m = _nPadded;
    }
    // O-P1.1 — log warn if THIS cell exceeded the per-cell budget. We
    // can't abort it (already finished) but we surface the overrun so
    // the surgeon knows the matrix is sluggish and may want to reduce
    // gridN/padFactor or choose a different IOL. The next iteration
    // will check the sweep budget at the top of the loop.
    if (cellStartedAt && (Date.now() - cellStartedAt) > perCellTimeoutMs) {
      monoRow._cellMs = Date.now() - cellStartedAt;
      if (typeof console !== 'undefined' && console.warn) {
        if (!sweepThroughFocus._warnedSlowCell) sweepThroughFocus._warnedSlowCell = 0;
        if (sweepThroughFocus._warnedSlowCell < 3) {
          console.warn('[simulation] cell at vergence ' + L.toFixed(2) + ' D took '
                     + monoRow._cellMs + ' ms (budget ' + perCellTimeoutMs
                     + ' ms). Consider reducing gridN or padFactor.');
          sweepThroughFocus._warnedSlowCell++;
        }
      }
    }
    tfRows.push(monoRow);

    if (progressCb) { await progressCb(vi, L); } else if (vi % 10 === 0) { await sleep(0); }
  }

  const { bestIdx, distIdx } = findTFIndices(tfRows);
  return { tfRows, bestIdx, distIdx };
}

function findTFIndices(tfRows) {
  let distIdx = 0;
  for (let i = 1; i < tfRows.length; i++) {
    if (Math.abs(tfRows[i].vergence) < Math.abs(tfRows[distIdx].vergence)) distIdx = i;
  }

  let bestIdx = distIdx;
  let bestVal = -Infinity;

  for (let i = 0; i < tfRows.length; i++) {
    const v = tfRows[i].mtf50;
    if (Number.isFinite(v) && v > bestVal) {
      bestVal = v;
      bestIdx = i;
    }
  }

  return { bestIdx, distIdx };
}

// R109/R110 — never invent a sagittal/tangential provenance when the MTF
// sampler did not return explicit metadata.  This is especially important
// for Zemax comparisons: a legacy X/Y sampler must not be exported as
// "st_mean" merely because the old UI displayed one scalar MTF50 value.
function _mtfAxisModeFallback(cfg) {
  var raw = cfg && cfg.mtfSTMode != null ? String(cfg.mtfSTMode) : '';
  var norm = raw.toLowerCase().replace(/[\s_\-]/g, '');
  if (norm === 'axesxy' || norm === 'xy' || norm === 'xyaxes') return 'xy_axes';
  if (norm === 'sagtan' || norm === 'st' || norm === 'stmean' || norm === 'meanst' || norm === 'truesagtan') return 'st_mean';
  if (norm === 'radial' || norm === 'radialaverage' || norm === 'radialonly') return 'radial_average';
  if (cfg && cfg.useMTFmeanST === true) return 'st_mean';
  if (cfg && cfg.useMTFmeanST === false) return 'xy_axes';
  return raw || 'unknown';
}

// R110 — schema-stable blocked through-focus row. Carries MTF axis/freq
// provenance and NaN placeholders for every X/Y/sag/tan/radial column so a
// CSV produced from a mix of valid and blocked rows stays consistent.
function _tfBlockedRow(L, cfg, status, metaError, extra) {
  var row = {
    vergence: L,
    strehl: NaN, vsotf: NaN, vsotfRaw: NaN, logVsotf: NaN,
    mtfAxisMode: _mtfAxisModeFallback(cfg),
    mtfFreqUnit: 'cycles_per_mm_retina',
    mtf20: NaN, mtf50: NaN, mtf100: NaN,
    mtf20_x: NaN, mtf50_x: NaN, mtf100_x: NaN,
    mtf20_y: NaN, mtf50_y: NaN, mtf100_y: NaN,
    mtf20_sag: NaN, mtf50_sag: NaN, mtf100_sag: NaN,
    mtf20_tan: NaN, mtf50_tan: NaN, mtf100_tan: NaN,
    mtf20_radial: NaN, mtf50_radial: NaN, mtf100_radial: NaN,
    mtfr20: NaN, mtfr50: NaN, mtfr100: NaN, mtfa: NaN,
    scoreStatus: status,
    metaError: metaError
  };
  if (extra && typeof extra === 'object') {
    Object.keys(extra).forEach(function(k) { row[k] = extra[k]; });
  }
  return row;
}

// R110 — propagation method/enabled resolvers with cfg fallback so headless
// and extracted-module calls honour cfg.* fields instead of always reading
// the DOM (which would be undefined in node-side tests).
function _domValueForSimulation(id, fallback) {
  try {
    var el = (typeof document !== 'undefined' && document.getElementById) ? document.getElementById(id) : null;
    return el && el.value != null && el.value !== '' ? el.value : fallback;
  } catch (_) { return fallback; }
}

function _resolvePropagationMethodFromCfgOrDOM(cfg) {
  return _domValueForSimulation('cfgPropagationMethod',
    (cfg && (cfg.propagationMethod || cfg.zernikePropagationMethod)) || 'iol_plane_raybundle');
}

function _resolvePropagationEnabledFromCfgOrDOM(cfg, corneaOnly) {
  if (corneaOnly) return false;
  try {
    var el = (typeof document !== 'undefined' && document.getElementById) ? document.getElementById('cfgZernikePropagation') : null;
    if (el) return el.checked !== false;
  } catch (_) {}
  if (cfg && cfg.propagationEnabled != null) return cfg.propagationEnabled !== false;
  if (cfg && cfg.zernikePropagationEnabled != null) return cfg.zernikePropagationEnabled !== false;
  if (cfg && cfg.zernikePropagation != null) return cfg.zernikePropagation !== false;
  return true;
}

// AItoric4 (R267c) — resolve the PHYSICAL IOL plane independently from the
// optimizer's internal propagation distance. Only positive, documented values
// are accepted; a bare ACD is never used as if it were an ELP.
function _r267ResolvePhysicalIOLPlane(cfg) {
  cfg = cfg || {};
  function _withSelectedAxialDelta(v, source) {
    var dz = 0;
    try {
      var selected = (typeof APP !== 'undefined' && APP.uiState) ? APP.uiState.selectedSimPose
        : (typeof window !== 'undefined' && window.APP && window.APP.uiState
          ? window.APP.uiState.selectedSimPose : null);
      if (selected && Number.isFinite(+selected.deltaELPmm)) dz = +selected.deltaELPmm;
    } catch (_) {}
    var shifted = +v + dz;
    if (!(shifted > 0 && shifted <= 20)) return { ok:false, reason:'selected_axial_elp_shift_out_of_range' };
    return { ok:true, ELP_mm:shifted,
      source:source + (Math.abs(dz) > 1e-9 ? ' + selected ΔELP ' + dz.toFixed(2) + ' mm' : ''),
      nominalOpticalELP_mm:+v, deltaELP_mm:dz,
      convention:'optical_principal_plane_from_anterior_corneal_vertex' };
  }
  var bio = cfg.biometry || {};
  var pCfg = cfg.physicalIOLPlane || {};
  var pBio = bio.physicalIOLPlane || {};
  var candidates = [
    { source:'cfg.physicalIOLPlane.E_mm', value:pCfg.E_mm },
    { source:'cfg.physicalIOLPlane.ELP_mm', value:pCfg.ELP_mm },
    { source:'bio.physicalIOLPlane.E_mm', value:pBio.E_mm },
    { source:'bio.physicalIOLPlane.ELP_mm', value:pBio.ELP_mm },
    { source:'bio._ELP_mm_observed', value:bio._ELP_mm_observed },
    { source:'bio._ELP_mm_predicted', value:bio._ELP_mm_predicted },
    { source:'cfg.ELP_mm', value:cfg.ELP_mm },
    { source:'bio.ELP_mm', value:bio.ELP_mm },
    { source:'bio.E_mm', value:bio.E_mm },
    { source:'cfg.elpManualMm', value:cfg.elpManualMm },
    { source:'cfg.ELPManual_mm', value:cfg.ELPManual_mm }
  ];
  for (var i=0;i<candidates.length;i++) {
    var v=+candidates[i].value;
    if (Number.isFinite(v) && v>0 && v<=20) return _withSelectedAxialDelta(v, candidates[i].source);
  }
  // R294d — READ WHERE THE APPLICATION ACTUALLY KEEPS THE ELP.
  //
  // The resolver above only inspected cfg/biometry OBJECTS. In the running app
  // the ELP lives in the UI: the Settings field #cfgElpManualMm, and the Toric
  // Optimizer's resolved value #toricELPValue (the one the console reports as
  // "ELP predictor active : 6.10 mm"). A user with a perfectly well-defined ELP
  // on screen therefore got `physical_iol_plane_unresolved`, the v1 branch
  // failed closed on EVERY case, and the run produced nothing. That is the bug
  // that made the application look dead.
  //
  // These are read-only DOM lookups, each one named in the returned source, so
  // a result can always say where its ELP came from.
  var domCandidates = [
    { source: 'ui#cfgElpManualMm',  id: 'cfgElpManualMm' },
    { source: 'ui#toricELPValue',   id: 'toricELPValue' },
    { source: 'ui#toricELPOverride', id: 'toricELPOverride' },
    { source: 'ui#toricELPManual',  id: 'toricELPManual' },
    { source: 'ui#toricELPGatinel', id: 'toricELPGatinel' },
    { source: 'ui#toricELPDefault', id: 'toricELPDefault' }
  ];
  for (var d=0; d<domCandidates.length; d++) {
    try {
      var el = (typeof document !== 'undefined' && document.getElementById)
        ? document.getElementById(domCandidates[d].id) : null;
      if (!el) continue;
      var raw = (el.value != null && el.value !== '') ? el.value : el.textContent;
      var dv = parseFloat(String(raw == null ? '' : raw).replace(',', '.'));
      if (Number.isFinite(dv) && dv > 0 && dv <= 20)
        return _withSelectedAxialDelta(dv, domCandidates[d].source);
    } catch (_eD) {}
  }

  // Documented last-resort fallback only; never use bare ACD as if it were ELP.
  var acd=Number.isFinite(+bio.ACD_mm)?+bio.ACD_mm:(Number.isFinite(+cfg.ACD_mm)?+cfg.ACD_mm:NaN);
  if (!Number.isFinite(acd)) {
    try {
      var elA = (typeof document !== 'undefined' && document.getElementById)
        ? document.getElementById('toricACD') : null;
      if (elA) {
        var av = parseFloat(String(elA.value != null ? elA.value : elA.textContent).replace(',', '.'));
        if (Number.isFinite(av) && av > 0) acd = av;
      }
    } catch (_eA) {}
  }
  if (Number.isFinite(acd) && acd>0 && acd+0.7<=20) return _withSelectedAxialDelta(acd+0.7, 'documented_fallback_ACD_plus_0.7');
  return { ok:false, reason:'physical_iol_plane_unresolved',
    hint: 'Aucune ELP physique trouvée : ni dans cfg/biometry, ni dans les champs '
        + '#cfgElpManualMm / #toricELPValue, ni via ACD+0,7. Renseigner l\'ELP dans '
        + 'les réglages, ou repasser « Propagation method » sur le défaut clinique.' };
}

// R276b (audit Q3) — once the snapshot is built, the three landing arrays kept
// on the public field are dead weight: ~272 KiB per result at gridN 128,
// ~1.06 MiB at 256, multiplied by every implant × pupil of a report. They are
// dropped unless a caller explicitly asks to keep them for debugging.
// The snapshot itself never held them (landingsRetained: false).
function _r276PurgeLandings(snapshot, field, cfg) {
  try {
    if (!field || !field.ok) return snapshot;
    var keep = !!(cfg && cfg.retainTransportLandingsForDebug === true);
    if (keep) {
      if (snapshot) snapshot.landingsRetainedOnField = true;
      return snapshot;
    }
    field.landingXt = null; field.landingYt = null; field.landingValid = null;
    field.landingsPurged = 'R276b_after_snapshot';
    if (snapshot) snapshot.landingsRetainedOnField = false;
    return snapshot;
  } catch (_e) { return snapshot; }
}

// R276a — run-identity resolvers for the pupil-geometry snapshot. Defensive:
// a missing value stays null, which makes the consumer hide the clinical axis
// rather than guess a laterality.
function _r276ResolveEyeSide(cfg) {
  try {
    var b = (cfg && cfg.biometry) || {};
    var v = cfg && (cfg.eyeSide || cfg.eye) || b.eyeSide || b.eye;
    if (!v && typeof APP !== 'undefined' && APP && APP.appState && APP.appState.pentacam) {
      var pen = APP.appState.pentacam;
      v = pen.eyeSide || pen.eye || (pen.elevation && (pen.elevation.eyeSide || pen.elevation.eye));
    }
    var s = String(v == null ? '' : v).trim().toUpperCase();
    if (/^(OD|R|RE|RIGHT|DROIT|RECHTS)$/.test(s)) return 'OD';
    if (/^(OS|OG|L|LE|LEFT|GAUCHE|LINKS)$/.test(s)) return 'OS';
    return null;
  } catch (_e) { return null; }
}
function _r276ResolvePoseId(cfg) {
  try {
    var p = (cfg && (cfg.physicalIOLPose || cfg.iolPose)) || null;
    if (!p) return null;
    if (p.poseId) return String(p.poseId);
    // deterministic identity from the pose values actually used
    var f = function (v) { return Number.isFinite(+v) ? (+v).toFixed(4) : 'na'; };
    return 'pose:' + [f(p.decXmm), f(p.decYmm), f(p.rotDeg), f(p.tiltXdeg), f(p.tiltYdeg),
      p.mode || p.poseMode || 'na'].join('|');
  } catch (_e) { return null; }
}
function _r276RunId(cfg) {
  try {
    if (cfg && cfg.runId) return String(cfg.runId);
    if (typeof window !== 'undefined' && window.__AIOLSCI_CURRENT_RUN_ID) return String(window.__AIOLSCI_CURRENT_RUN_ID);
    return null;
  } catch (_e) { return null; }
}

// R275 — build the per-result pupil-geometry snapshot. Pure summary: source
// aperture, physical IOL plane, and the ray-bundle footprint measured on the
// landings of THIS field. The anatomical iris aperture is deliberately NOT
// computed here: it depends on device/ACD semantics that live in the UI layer,
// and guessing them in the core would be exactly the R274 defect.
function _r275PupilGeometrySnapshot(field, cfg, grid) {
  try {
    if (!field || !field.ok) return null;
    var PG = (typeof window !== 'undefined' && window.AIOLsciPupilGeometry)
      || (typeof globalThis !== 'undefined' && globalThis.AIOLsciPupilGeometry) || null;
    if (!PG || typeof PG.footprintFromLandings !== 'function') return null;
    var fp = PG.footprintFromLandings(field.landingXt, field.landingYt, field.landingValid,
      { axisFrame: field.axisFrame });
    if (!fp || !fp.ok) return null;
    var beam = {
      diameterEq_mm: fp.diameterEq_mm, major_mm: fp.major_mm, minor_mm: fp.minor_mm,
      axis_deg: fp.axis_deg, axisFrame: fp.axisFrame, ellipticityRatio: fp.ellipticityRatio,
      centerWorld_mm: fp.centerWorld_mm, nRays: fp.nRays,
      diameterDefinition: fp.diameterDefinition,
      planeDepth_mm: field.planeDepth_mm, method: fp.method, authoritative: true
    };
    return {
      contract: 'R275_result_pupil_geometry_v1',
      sourcePupilDiameter_mm: field.sourcePupilDiameter_mm,
      physicalELP_mm: field.planeDepth_mm,
      physicalELPSource: (field.pose && field.pose.ELPSource) || null,
      opticalModelVersion: field.modelVersion,
      fieldContractVersion: field.contractVersion || null,
      focusPolicy: field.focusPolicy || null,
      eyeSideAtRun: field.eyeSideAtRun || null,
      poseId: field.poseId || null,
      runId: field.runId || null,
      iolPlaneBeam: beam,
      landingsRetained: false
    };
  } catch (_e) { return null; }
}

async function simulateResidualCase(corneaOPD, implantOPD, grid, cfg, vergences, vergCacheOrNull, psfDL, dxRetMm, nPadded, progressCb, sharedWS, apod, opticsSupport, focusRefA3) {
  const N = cfg.gridN * cfg.gridN;

  // 2026-05-10 (v3.5 Phase 2.2) — optional Zernike propagation cornea→IOL
  // delegated to maybePropagateCornea(), which also returns a tighter R_iol
  // mask reflecting the geometric beam shrinkage (~13% for 43 D / ACD=4 mm
  // in aqueous). Downstream uses _gridUsed so the FFT/PSF use the correct
  // physical aperture at the IOL plane.
  let corneaUsed = corneaOPD;
  let _gridUsed  = grid;
  let zernikePropMeta = null;
  let _r267PhysicalField = null;   // AItoric4 — frozen IOL-plane model
  let _zpBlocked = null;     // RQ-P1-02 — when toggle ON and propagation refused

  // R109 — resolve the run semantics before any propagation branch. The
  // virtual cornea-only implant deliberately passes a zero IOL buffer with the
  // same length as the cornea OPD; length alone is therefore only a raw
  // structural flag, not proof that an optical IOL plane should be used.
  var _r109RawHasImplantOPD = !!(implantOPD && implantOPD.length === corneaOPD.length);
  var _r109CorneaOnly = false;
  try {
    var _r109Global = (typeof window !== 'undefined'
                      && window.AIOLSCI_CORNEA_ONLY === true);
    var _r109PerImp = (cfg && cfg._corneaOnlyImplant === true);
    _r109CorneaOnly = _r109Global || _r109PerImp;
  } catch (_eR109CO) { _r109CorneaOnly = false; }
  var _r109HasImplantOPD = _r109RawHasImplantOPD && !_r109CorneaOnly;
  var _r109PropMethod = _resolvePropagationMethodFromCfgOrDOM(cfg);
  var _r109PropEnabled = _resolvePropagationEnabledFromCfgOrDOM(cfg, _r109CorneaOnly);

  try {
    // 2026-05-12 — Zemax-fidelity option : when Settings selects the
    // ray-slope-full propagation, route through window.toricOptimizer.
    // propagateCorneaOPDFull (full corneal OPD including defocus, geometric
    // ray-slope splat, analytical R_iol mask). This is the closest
    // available analog to Zemax sequential ray-tracing across the aqueous
    // gap and has none of Dai's perturbative limitations (no order-4 cap,
    // no residual-RMS block, no defocus zeroing).
    //
    // R108/R109 (audit cornea-only) — propagation is now gated by the
    // Settings `Propagation enabled` checkbox AND by the cornea-only
    // diagnostic flag. Cornea-only must NOT propagate to the IOL plane: the
    // sweep stays in the cornea diagnostic frame and the defocus is refit
    // per pupil. R109 hoists these flags above the try block so the catch
    // and the no-propagation contract can reuse them.
    const _propEnabled = _r109PropEnabled;
    const _propMethod = _r109PropMethod;
    // R110 — rayslope_full must be fail-closed. If the user explicitly
    // selected the Zemax-like ray-slope-full method but the helper is
    // unavailable, do NOT silently fall through to Dai or to an
    // unpropagated cornea: block the run with an explicit reason so the
    // optical comparison stays traceable.
    const _wantsRaySlopeFull = _propEnabled && (_propMethod === 'rayslope_full');
    const _raySlopeFullAvailable = typeof window !== 'undefined' && window.toricOptimizer
        && typeof window.toricOptimizer.propagateCorneaOPDFull === 'function';

    if (_wantsRaySlopeFull && !_raySlopeFullAvailable) {
      // R110b — soft fallback: warn loudly but keep the simulation running
      // with an unpropagated cornea, so the surgeon-facing pipeline never
      // hangs silently. The CSV/zernikePropMeta still flag method='none'
      // so downstream consumers know the propagation did not actually run.
      if (typeof console !== 'undefined' && console.warn
          && !simulateResidualCase._rsUnavailableWarned) {
        console.warn('[rayslope_full] window.toricOptimizer.propagateCorneaOPDFull is unavailable — falling back to unpropagated cornea.');
        simulateResidualCase._rsUnavailableWarned = true;
      }
    } else if (_wantsRaySlopeFull) {
      const _bio = (cfg && cfg.biometry) || {};
      var _propDistMm = NaN;
      var _propDistSource = 'unresolved';
      // R67 Zemax audit: when an IOL OPD is present, the physically relevant
      // comparison plane is the IOL/effective-lens plane, not the anatomical
      // ACD field. R66 tried cfg.ACD_mm first; that could silently compare a
      // Toric-Optimizer result computed at ELP against a through-focus curve
      // propagated to ACD. Keep ACD first only for cornea-only diagnostics.
      //
      // R108/R109 (audit cornea-only) — the "cornea only" diagnostic mode
      // passes a zero-OPD IOL buffer of the same length as the cornea, so
      // the raw check `length === corneaOPD.length` would incorrectly
      // conclude that an implant is present. The raw structural flag is
      // computed once at the top of simulateResidualCase (R109) and reused
      // here.
      var _rawHasImplantOPD = _r109RawHasImplantOPD;
      var _hasImplantOPD = _r109HasImplantOPD;
      var _distCandidates = _hasImplantOPD ? [
        { source: 'cfg.ELP_mm', value: cfg && cfg.ELP_mm },
        { source: 'cfg.biometry.ELP_mm', value: _bio && _bio.ELP_mm },
        { source: 'cfg.biometry.E_mm', value: _bio && _bio.E_mm },
        { source: 'cfg.zernikeACD_mm', value: cfg && cfg.zernikeACD_mm },
        { source: 'cfg.zernikeACDmm', value: cfg && cfg.zernikeACDmm },
        { source: 'cfg.ACD_mm', value: cfg && cfg.ACD_mm },
        { source: 'cfg.biometry.ACD_mm', value: _bio && _bio.ACD_mm }
      ] : [
        { source: 'cfg.ACD_mm', value: cfg && cfg.ACD_mm },
        { source: 'cfg.zernikeACD_mm', value: cfg && cfg.zernikeACD_mm },
        { source: 'cfg.zernikeACDmm', value: cfg && cfg.zernikeACDmm },
        { source: 'cfg.biometry.ACD_mm', value: _bio && _bio.ACD_mm },
        { source: 'cfg.ELP_mm', value: cfg && cfg.ELP_mm },
        { source: 'cfg.biometry.ELP_mm', value: _bio && _bio.ELP_mm }
      ];
      for (var _di = 0; _di < _distCandidates.length; _di++) {
        var _cand = _distCandidates[_di];
        if (_cand && Number.isFinite(+_cand.value) && +_cand.value >= 0) {
          _propDistMm = +_cand.value;
          _propDistSource = _cand.source;
          break;
        }
      }
      if (!Number.isFinite(_propDistMm) && typeof document !== 'undefined' && document.getElementById) {
        var _acdEl = document.getElementById('cfgZernikeACD');
        if (_acdEl && Number.isFinite(parseFloat(_acdEl.value))) {
          _propDistMm = parseFloat(_acdEl.value);
          _propDistSource = 'DOM#cfgZernikeACD';
        }
      }
      const _rs = window.toricOptimizer.propagateCorneaOPDFull(corneaOPD, grid, _propDistMm, {
        biometry: _bio,
        mediumRefractiveIndex: cfg.nAq || cfg.n_aq || 1.336
      });
      if (_rs && _rs.opd && _rs.mask) {
        corneaUsed = _rs.opd;
        _gridUsed  = Object.assign({}, grid, { mask: _rs.mask });
        zernikePropMeta = {
          R_corneal_mm:  _rs.R_corneal_mm,
          R_iol_mm:      _rs.R_iol_mm,
          shrinkage_pct: _rs.shrinkage_pct,
          method:        _rs.method,
          propagationDistance_mm: _propDistMm,
          propagationDistanceSource: _propDistSource,
          // R108 — export both the raw structural flag (length-based) and
          // the effective optical flag (after cornea-only resolution).
          hasImplantOPD:       _hasImplantOPD,
          hasImplantOPD_raw:   _rawHasImplantOPD,
          isCorneaOnly:        _r109CorneaOnly,
          propagationEnabled:  _propEnabled,
          propagationMethod:   _propMethod
        };
        if (typeof console !== 'undefined' && console.info
            && !simulateResidualCase._rsLogged) {
          console.info('[rayslope_full/sim] Zemax-like geometric propagation: '
            + 'R_corneal=' + _rs.R_corneal_mm.toFixed(3) + ' → '
            + 'R_iol=' + _rs.R_iol_mm.toFixed(3) + 'mm ('
            + _rs.shrinkage_pct.toFixed(1) + '% shrinkage, full OPD with defocus, '
            + 'distance=' + (Number.isFinite(_propDistMm) ? _propDistMm.toFixed(2) : 'NaN')
            + 'mm from ' + _propDistSource + ')');
          simulateResidualCase._rsLogged = true;
        }
      } else {
        // R110b — soft fallback when rayslope_full returns an invalid
        // opd/mask. We log a warning so the user can see the issue but
        // keep the simulation running with the unpropagated cornea.
        // zernikePropMeta will mark method='none' downstream so the CSV
        // tells the truth.
        if (typeof console !== 'undefined' && console.warn
            && !simulateResidualCase._rsInvalidWarned) {
          console.warn('[rayslope_full] propagateCorneaOPDFull returned no valid opd/mask — falling back to unpropagated cornea.');
          simulateResidualCase._rsInvalidWarned = true;
        }
      }
    } else if (_propEnabled && _propMethod === 'iol_plane_raybundle') {
      // ======================================================================
      // AItoric4 (R267c) — FROZEN professional-candidate model
      //   iol_plane_raybundle_astig_physical_focus_v1
      // Complete, exclusive forward path: true double-surface ray bundle +
      // true target-plane OPL, posed IOL aligned to target-world coordinates,
      // ONE combined-field focus. No gradient fallback, no silent legacy
      // fallback: a failure blocks this model and is reported as such.
      // Q / beam magnification is never applied here (transport OR Q).
      // ======================================================================
      var _r283GateFailure = null;
      var _r297HoleDiag = null;      // R297 — geometry + cause of a mask hole
      var _frozen = (typeof window !== 'undefined') ? window.AIOLsciAstigPhysicalFocusV1 : null;
      if (!_frozen && typeof globalThis !== 'undefined') _frozen = globalThis.AIOLsciAstigPhysicalFocusV1 || null;
      var _landFnRB = (typeof corneaIOLPlaneRayLanding === 'function') ? corneaIOLPlaneRayLanding
        : (typeof window !== 'undefined' && window.opticsEngine
          && typeof window.opticsEngine.corneaIOLPlaneRayLanding === 'function'
          ? window.opticsEngine.corneaIOLPlaneRayLanding : null);
      var _elpRB = _r267ResolvePhysicalIOLPlane(cfg);
      var _rbFailure = null;
      if (!_r109HasImplantOPD) _rbFailure = 'transport_requires_optical_iol';
      else if (!_frozen || typeof _frozen.composeCombinedField !== 'function') _rbFailure = 'frozen_model_module_unavailable';
      else if (!_landFnRB) _rbFailure = 'true_ray_bundle_landing_unavailable';
      else if (!_elpRB.ok) _rbFailure = _elpRB.reason;

      var _landRB = null;
      if (!_rbFailure) {
        try { _landRB = _landFnRB(grid, cfg, _elpRB.ELP_mm); }
        catch (_eLandRB) { _rbFailure = 'landing_exception:' + String(_eLandRB && _eLandRB.message); }
        if (!_rbFailure && (!_landRB || !_landRB.ok)) _rbFailure = 'landing_failed:' + (_landRB && _landRB.reason);
      }
      if (!_rbFailure) {
        try {
          _r267PhysicalField = _frozen.composeCombinedField({
            corneaOPD: corneaOPD,
            grid: grid,
            ELP_mm: _elpRB.ELP_mm,
            ELPSource: _elpRB.source,
            landing: _landRB,
            implantOPD: implantOPD,
            implantOPDFrame: 'source_world_grid',
            // R294f — the application passes corneaResult.opl_um; the frozen
            // model's reference (landing.cornealBaseOPD) is -rt.opl_um. The two
            // are exact negatives, which is why every v1 run was refused with
            // `corneal_wavefront_sign_mismatch` since R267a introduced the
            // guard. The convention is DECLARED here and converted explicitly
            // inside the model; the sign guard downstream still verifies.
            corneaOPDConvention: 'raytrace_opl_um',
            sourcePupilDiameter_mm: (cfg && Number.isFinite(+cfg.pupilDiameter)) ? +cfg.pupilDiameter : undefined,
            eyeSide: _r276ResolveEyeSide(cfg),
            poseId: _r276ResolvePoseId(cfg),
            runId: _r276RunId(cfg),
            nAq: (cfg && (cfg.nAq || cfg.n_aq)) || 1.336
          });
        } catch (_eComposeRB) {
          _r267PhysicalField = { ok:false, reason:'compose_exception:' + String(_eComposeRB && _eComposeRB.message) };
        }
        if (!_r267PhysicalField || !_r267PhysicalField.ok) {
          _rbFailure = 'frozen_model_failed:' + (_r267PhysicalField && _r267PhysicalField.reason);
          // R297 — a bare hole COUNT sent us chasing the wrong repair once
          // already. Carry the hole's size, position and attributed cause to
          // the browser console.
          if (_r267PhysicalField && _r267PhysicalField.holeDiagnostics) {
            _r297HoleDiag = { holes: _r267PhysicalField.holeDiagnostics,
              posedInputRepair: _r267PhysicalField.posedInputRepair || null,
              isolatedHoleRepair: _r267PhysicalField.isolatedHoleRepair || null };
          }
        }
      }

      // R288 / P0-1 — ATOMIC RUN CONTEXT. From here on, every stage of this run
      // must declare the model it used. recordStage() throws if a stage reports
      // a foreign model, and finalizeRunContext() refuses if the pipeline did
      // not perform the stages its workflow profile requires. This is what
      // makes "no v1 result is published unless the whole chain was v1" a
      // machine-checked statement instead of a convention.
      if (!_rbFailure) {
        try {
          var _ctxApi = (typeof window !== 'undefined' && window.AIOLsciIOLPlaneTransport)
            || (typeof globalThis !== 'undefined' && globalThis.AIOLsciIOLPlaneTransport) || null;
          if (_ctxApi && typeof _ctxApi.createRunContext === 'function'
              && _frozen && typeof _frozen.toIOLPlaneFieldV2 === 'function') {
            var _fieldV2 = _frozen.toIOLPlaneFieldV2(_r267PhysicalField);
            if (!_fieldV2 || _fieldV2.ok !== true) {
              _rbFailure = 'run_context_field_adapter_failed:' + (_fieldV2 && _fieldV2.reason);
            } else {
              _r288Ctx = _ctxApi.createRunContext(_r267PhysicalField.modelVersion, _fieldV2, {
                workflowProfile: 'fixed_candidate_comparison',
                runId: _r276RunId(cfg)
              });
              var _trace = { runtimeCylinderAmplification: _frozen.runtimeCylinderTrace(_r267PhysicalField) };
              _ctxApi.recordStage(_r288Ctx, 'replay', _r267PhysicalField.modelVersion, _trace);
              _ctxApi.recordStage(_r288Ctx, 'candidateEval', _r267PhysicalField.modelVersion, _trace);
              _ctxApi.recordStage(_r288Ctx, 'qConsistency', _r267PhysicalField.modelVersion);
              _r288CtxApi = _ctxApi;
            }
          }
        } catch (_eCtx) {
          _rbFailure = 'run_context_violation:' + String(_eCtx && _eCtx.message);
        }
      }

      if (!_rbFailure) {
        _gridUsed = Object.assign({}, grid, {
          X: _r267PhysicalField.XLocal,
          Y: _r267PhysicalField.YLocal,
          XLocal: _r267PhysicalField.XLocal,
          YLocal: _r267PhysicalField.YLocal,
          XWorld: _r267PhysicalField.XWorld,
          YWorld: _r267PhysicalField.YWorld,
          mask: _r267PhysicalField.mask,
          apertureCx: _r267PhysicalField.beamCenterWorld_mm.x,
          apertureCy: _r267PhysicalField.beamCenterWorld_mm.y,
          apertureOffsetConsumed: true,
          apertureConsumesApexPupilOffset: true,
          worldCoordinatesAuthoritative: true
        });
        zernikePropMeta = {
          method: _r267PhysicalField.modelVersion,
          modelVersion: _r267PhysicalField.modelVersion,
          focusPolicy: _r267PhysicalField.focusPolicy,
          propagationDistance_mm: _elpRB.ELP_mm,
          propagationDistanceSource: _elpRB.source,
          physicalELP_mm: _elpRB.ELP_mm,
          optimizerPropagationDistance_mm: 0,
          corneaOPDPrePropagatedToIOLPlane: true,
          disableIOLBeamScaling: true,
          qDiagnosticOnly: true,
          noClinicalFallbackApplied: true,
          beamCenterWorld_mm: _r267PhysicalField.beamCenterWorld_mm,
          transport: _r267PhysicalField.transport,
          pose: _r267PhysicalField.pose,
          runtimeGates: _r267PhysicalField.runtimeGates || null,
          research: true
        };
        // R294 — an undersampled field no longer empties the result, but the
        // user must be told, once, with the remedy.
        try {
          var _rg = _r267PhysicalField.runtimeGates;
          if (_rg && _rg.passed === false && _rg.warning
              && typeof console !== 'undefined' && console.warn
              && !simulateResidualCase._r294Warned) {
            console.warn('[R294 v1] ' + _rg.warning);
            simulateResidualCase._r294Warned = true;
          }
        } catch (_eW) {}
        if (typeof console !== 'undefined' && console.info && !simulateResidualCase._rbLogged) {
          console.info('[iol_plane_raybundle/AItoric4] ' + _r267PhysicalField.modelVersion
            + ' · ELP=' + _elpRB.ELP_mm + ' mm (' + _elpRB.source + ') · focus='
            + _r267PhysicalField.focusPolicy + ' · Q neutralised. Default transport; toric coupling remains diagnostic.');
          simulateResidualCase._rbLogged = true;
        }
      } else {
        var _allowExplicitLegacyRB = !!(cfg && cfg.allowIOLPlaneTransportLegacyFallback === true);
        if (!_allowExplicitLegacyRB) {
          _zpBlocked = { reason:'iol_plane_raybundle_failed_closed', errorMessage:_rbFailure,
            holeDiagnostics: _r297HoleDiag };
          if (typeof console !== 'undefined' && console.warn && !simulateResidualCase._rbFailWarned) {
            console.warn('[iol_plane_raybundle/AItoric4] blocked (' + _rbFailure
              + ') — no silent fallback; select another propagation method for a legacy result.');
            simulateResidualCase._rbFailWarned = true;
          }
        } else if (_raySlopeFullAvailable && _elpRB.ok) {
          var _fbRB = window.toricOptimizer.propagateCorneaOPDFull(corneaOPD, grid, _elpRB.ELP_mm, {
            biometry:(cfg && cfg.biometry)||{}, mediumRefractiveIndex:(cfg && (cfg.nAq||cfg.n_aq))||1.336
          });
          if (_fbRB && _fbRB.opd && _fbRB.mask) {
            corneaUsed=_fbRB.opd; _gridUsed=Object.assign({},grid,{mask:_fbRB.mask});
            zernikePropMeta={ method:'legacy_rayslope_full_explicit_fallback', fallbackFrom:'iol_plane_raybundle',
              fallbackReason:_rbFailure, noClinicalFallbackApplied:false, research:true,
              propagationDistance_mm:_elpRB.ELP_mm, propagationDistanceSource:_elpRB.source };
          } else _zpBlocked={ reason:'iol_plane_raybundle_and_explicit_legacy_fallback_failed', errorMessage:_rbFailure };
        } else _zpBlocked={ reason:'iol_plane_raybundle_failed_no_explicit_fallback_available', errorMessage:_rbFailure };
      }
    } else if (_propEnabled && typeof window !== 'undefined' && window.zernikePropagationPipeline
        && window.zernikePropagationPipeline.maybePropagateCornea) {
      const _zp = window.zernikePropagationPipeline.maybePropagateCornea(corneaOPD, grid);
      if (_zp && _zp.active) {
        corneaUsed = _zp.opd;
        _gridUsed  = Object.assign({}, grid, { mask: _zp.mask });
        zernikePropMeta = {
          R_corneal_mm:  _zp.R_corneal_mm,
          R_iol_mm:      _zp.R_iol_mm,
          shrinkage_pct: 100 * (_zp.R_corneal_mm - _zp.R_iol_mm) / _zp.R_corneal_mm,
          rmsResidual_um: _zp.rmsResidual_um
        };
        if (typeof console !== 'undefined' && console.info
            && !simulateResidualCase._zpLogged) {
          console.info('[zernikePropagation/sim] cornea propagated, '
            + 'R_corneal=' + _zp.R_corneal_mm.toFixed(3) + ' → '
            + 'R_iol=' + _zp.R_iol_mm.toFixed(3) + 'mm ('
            + zernikePropMeta.shrinkage_pct.toFixed(1) + '% shrinkage)');
          simulateResidualCase._zpLogged = true;
        }
      } else if (_zp && _zp.blocked) {
        // 2026-05-11 (Phase RQ-P1-02 — audit Round 16 P1-02) — FAIL-CLOSED.
        // The user explicitly enabled Zernike propagation but the pipeline
        // refused (residual too high, ACD invalid, helpers missing, …).
        // Previously this branch silently fell through to the legacy
        // non-propagated cornea, producing a plausible but methodologically
        // wrong score. Now we return a STRUCTURED blocked result so the
        // caller can stamp BLOCKED_ZERNIKE_PROPAGATION_FAILED on the cell.
        _zpBlocked = {
          reason:          _zp.blockedReason || 'unknown',
          rmsResidual_um:  _zp.rmsResidual_um,
          maxResidual_um:  _zp.maxResidual_um,
          R_corneal_mm:    _zp.R_corneal_mm,
          errorMessage:    _zp.errorMessage
        };
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[zernikePropagation/sim] propagation BLOCKED (toggle ON) '
                       + '· reason=' + _zpBlocked.reason
                       + (_zpBlocked.rmsResidual_um != null
                          ? ' · residual=' + _zpBlocked.rmsResidual_um.toFixed(3) + 'µm'
                          : ''));
        }
      }
    }
  } catch (zpErr) {
    // RQ-P1-02 : exception ⇒ also fail-closed when toggle ON.
    // R109 — use the effective propagation flag computed at the top of
    // simulateResidualCase so a stale DOM read cannot resurrect a path
    // the cornea-only contract had already disabled.
    var _toggleOn = !!_r109PropEnabled;
    if (_toggleOn) {
      _zpBlocked = {
        reason: 'exception',
        errorMessage: String(zpErr && zpErr.message)
      };
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[zernikePropagation/sim] exception (toggle ON) → blocked:',
                     zpErr && zpErr.message);
      }
    } else {
      // Toggle OFF : legacy behaviour stays — no propagation attempted.
      corneaUsed = corneaOPD;
      _gridUsed  = grid;
    }
  }

  // R109 — even when propagation is intentionally skipped (e.g. cornea-only
  // diagnostic, propagation toggle OFF, or helper unavailable), keep a small
  // metadata contract.  CSV/Zemax exports can then distinguish "no IOL" from
  // "real IOL but no propagation" without relying on zernikeProp being null.
  if (!zernikePropMeta) {
    zernikePropMeta = {
      method: 'none',
      propagationMethod: _r109PropEnabled ? _r109PropMethod : 'none',
      propagationEnabled: !!_r109PropEnabled,
      propagationDistance_mm: NaN,
      propagationDistanceSource: _r109CorneaOnly
        ? 'cornea_only_no_iol_plane'
        : (_r109PropEnabled ? 'not_propagated' : 'propagation_disabled'),
      hasImplantOPD: _r109HasImplantOPD,
      hasImplantOPD_raw: _r109RawHasImplantOPD,
      isCorneaOnly: _r109CorneaOnly
    };
  } else {
    if (zernikePropMeta.propagationMethod == null) {
      zernikePropMeta.propagationMethod = zernikePropMeta.method || _r109PropMethod || 'unknown';
    }
    if (zernikePropMeta.propagationEnabled == null) zernikePropMeta.propagationEnabled = !!_r109PropEnabled;
    if (zernikePropMeta.hasImplantOPD == null) zernikePropMeta.hasImplantOPD = _r109HasImplantOPD;
    if (zernikePropMeta.hasImplantOPD_raw == null) zernikePropMeta.hasImplantOPD_raw = _r109RawHasImplantOPD;
    if (zernikePropMeta.isCorneaOnly == null) zernikePropMeta.isCorneaOnly = _r109CorneaOnly;
  }

  // RQ-P1-02 — return a structured blocked result BEFORE attempting to combine
  // cornea + implant. Caller can check `result.blocked === true` and stamp the
  // BLOCKED_ZERNIKE_PROPAGATION_FAILED status on the iq instead of consuming
  // a fabricated tfRows.
  if (_zpBlocked) {
    // R294c — a blocked result returns empty tfRows, which the UI renders as
    // "the progress bar swept and nothing appeared". Until now NOTHING said so
    // in the browser console. It does now, once per session, with the reason.
    try {
      if (typeof console !== 'undefined' && console.error
          && !simulateResidualCase._r294BlockedWarned) {
        console.error('[R294 AIOLsci] simulation BLOQUEE — aucun resultat ne sera affiche.'
          + '\n  raison           : ' + _zpBlocked.reason
          + '\n  detail           : ' + (_zpBlocked.errorMessage || '(aucun)')
          + '\n  methode          : ' + String(_r109PropMethod)
          + '\n  propagation      : ' + (_r109PropEnabled ? 'activee' : 'desactivee')
          + (_zpBlocked.runtimeGates && _zpBlocked.runtimeGates.warning
              ? '\n  gate             : ' + _zpBlocked.runtimeGates.warning : '')
          + (_zpBlocked.holeDiagnostics
              ? '\n  trous du masque  : ' + (_zpBlocked.holeDiagnostics.holes || [])
                  .map(function (h) {
                    var c = h.cause || {}, why = [];
                    if (c.transport) why.push('transport ' + c.transport);
                    if (c.implant) why.push('carte IOL ' + c.implant);
                    if (c.toric) why.push('carte torique ' + c.toric);
                    if (c.outsidePupil) why.push('hors pupille ' + c.outsidePupil);
                    return h.size + ' nœud(s), emprise x ' + h.bbox.x0 + '→' + h.bbox.x1
                      + ' / y ' + h.bbox.y0 + '→' + h.bbox.y1
                      + (h.extent_mm ? ' ≈ ' + h.extent_mm.w.toFixed(3) + '×'
                          + h.extent_mm.h.toFixed(3) + ' mm' : '')
                      + ' — ' + (why.join(', ') || 'cause non attribuée');
                  }).join(' | ')
                + '\n  réparations      : amont ' + JSON.stringify(_zpBlocked.holeDiagnostics.posedInputRepair)
                + ', aval ' + JSON.stringify(_zpBlocked.holeDiagnostics.isolatedHoleRepair)
              : '')
          + '\n  -> repasser le selecteur « Propagation method » sur le defaut clinique '
          + 'retablit le calcul.');
        simulateResidualCase._r294BlockedWarned = true;
      }
    } catch (_eB) {}
    return {
      residual: null,
      tfRows:   [],
      bestIdx:  -1,
      distIdx:  -1,
      coeff:    null,
      focusInfo: null,
      blocked:  true,
      blockedReason: _zpBlocked.reason,
      zernikePropBlocked: _zpBlocked,
      zernikeProp: null
    };
  }

  // If propagation tightened the mask or otherwise changed the optical pupil,
  // rebuild the support objects on the propagated grid.  Previously some
  // helper paths propagated the cornea but kept the diffraction-limited PSF,
  // SCE apodisation and dxRetMm from the pre-propagation grid.  That created
  // subtle discrepancies between Run Simulations / Toric Benefit / HOA Benefit
  // and the Toric Optimizer visual layer.
  let apodUsed = apod;
  let supportUsed = opticsSupport;
  let psfDLUsed = psfDL;
  let dxRetMmUsed = dxRetMm;
  let nPaddedUsed = nPadded;
  if (_gridUsed !== grid && typeof buildSCEApod === 'function' && typeof prepareOpticsSupport === 'function') {
    try {
      apodUsed = buildSCEApod(_gridUsed, cfg);
      supportUsed = prepareOpticsSupport(_gridUsed, cfg, apodUsed, sharedWS);
      if (supportUsed) {
        psfDLUsed = supportUsed.psfDL || psfDLUsed;
        dxRetMmUsed = Number.isFinite(+supportUsed.dxRetMm) ? +supportUsed.dxRetMm : dxRetMmUsed;
        nPaddedUsed = Number.isFinite(+supportUsed.m) ? +supportUsed.m : nPaddedUsed;
      }
    } catch (supportErr) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[simulateResidualCase] failed to rebuild propagated-grid optics support; using caller support:', supportErr && supportErr.message);
      }
    }
  }

  // R104 (Benjamin Stern feedback, 2026-05-30) — cornea-only diagnostic mode
  // for cross-validation with Zemax. When window.AIOLSCI_CORNEA_ONLY is true
  // (toggled from Settings → Advanced → Cross-validation mode), the IOL phase
  // is bypassed so the through-focus sweep characterizes the cornea alone.
  //
  // R104c hardening (2026-05-31) — when cornea-only is ON, we ALSO force a
  // local copy of cfg with defocusMode='perPupil' for THIS call only, so the
  // defocus refit re-centres the sweep on the cornea's own focal plane at
  // each pupil instead of using the cornea+IOL reference a3 (which is way
  // off without the IOL and produces NaN-saturated PSFs that hang the plot
  // pipeline). This keeps the cornea-only mode self-contained and avoids
  // touching estimateBaselineReferenceDefocusA3.
  // R109 — reuse the cornea-only flag computed at the top of this function.
  var _corneaOnly = _r109CorneaOnly;
  if (_corneaOnly && typeof console !== 'undefined' && console.info
      && !simulateResidualCase._corneaOnlyLogged) {
    console.info('[R104] AIOLSci cornea-only mode ENABLED — IOL phase is '
      + 'bypassed (implantOPD treated as zero), defocus refit forced per-pupil. '
      + 'Through-focus PSF / MTF characterizes the cornea alone, '
      + 'for Zemax cross-validation.');
    simulateResidualCase._corneaOnlyLogged = true;
  }
  var totalOPD = null;
  var focusFit = null;
  var residual = null;
  if (_r267PhysicalField && _r267PhysicalField.ok) {
    // AItoric4 — the frozen model ALREADY combined cornea + posed implant and
    // removed piston/tilt/defocus exactly once. Never add implantOPD again and
    // never re-apply the legacy refPupil / far-peak focus on this field.
    residual = _r267PhysicalField.W_um;
    focusFit = {
      residual: residual,
      coeff: null,
      focusInfo: {
        mode: 'natural_combined_field',
        modelVersion: _r267PhysicalField.modelVersion,
        naturalDefocusVergence_D: _r267PhysicalField.naturalFocus.defocusVergence_D,
        displayAlignmentApplied: false
      }
    };
  } else {
    totalOPD = new Float64Array(N);
    if (_corneaOnly) {
      for (let i = 0; i < N; i++) totalOPD[i] = corneaUsed[i];
    } else {
      for (let i = 0; i < N; i++) totalOPD[i] = corneaUsed[i] + implantOPD[i];
    }

    // R104c — local cfg override forces per-pupil defocus refit in cornea-only
    // mode. We never mutate the caller's cfg object.
    var _focusCfg = cfg;
    var _focusRefA3 = focusRefA3;
    if (_corneaOnly) {
      _focusCfg = Object.assign({}, cfg, { defocusMode: 'perPupil' });
      _focusRefA3 = NaN; // disable fixed-defocus branch entirely
    }
    focusFit = buildResidualFromTotalOPDWithFocusMode(totalOPD, _gridUsed, _focusCfg, _focusRefA3);
    residual = focusFit.residual;
  }

  const tf = await sweepThroughFocus(residual, _gridUsed, cfg, vergences, vergCacheOrNull, psfDLUsed, dxRetMmUsed, nPaddedUsed, progressCb, sharedWS, apodUsed, supportUsed);
  // R288 / P0-1 — close the atomic run context. The PSF/MTF/through-focus
  // stages have now actually happened, on the field this context was opened
  // with. A cardinality failure here means the pipeline did not do what its
  // workflow profile declares, which is a contract breach, not a data
  // condition: it is raised, not logged. `cfg.strictRunContext === false` is
  // the single, explicit escape hatch.
  if (_r288Ctx && _r288CtxApi) {
    try {
      const _mv = _r267PhysicalField.modelVersion;
      _r288CtxApi.recordStage(_r288Ctx, 'psf', _mv);
      _r288CtxApi.recordStage(_r288Ctx, 'mtf', _mv);
      _r288CtxApi.recordStage(_r288Ctx, 'throughFocus', _mv);
      _r288Trace = _r288CtxApi.finalizeRunContext(_r288Ctx);
    } catch (_eFin) {
      _r288Trace = { ok: false, reason: 'run_context_exception:' + String(_eFin && _eFin.message) };
    }
    if (!_r288Trace || _r288Trace.ok !== true) {
      if (!(cfg && cfg.strictRunContext === false)) {
        throw new Error('[R288] atomic run context refused this v1 result: '
          + JSON.stringify(_r288Trace)
          + '. No v1 result is published unless every stage declared the same optical model.');
      }
    }
  }


  return {
    residual,
    tfRows: tf.tfRows,
    bestIdx: tf.bestIdx,
    distIdx: tf.distIdx,
    coeff: focusFit.coeff,
    focusInfo: focusFit.focusInfo,
    zernikeProp: zernikePropMeta,
    corneaOPDUsed: corneaUsed,
    gridUsed: _gridUsed,
    maskUsed: _gridUsed && _gridUsed.mask,
    apodUsed: apodUsed,
    opticsSupportUsed: supportUsed,
    psfDLUsed: psfDLUsed,
    dxRetMmUsed: dxRetMmUsed,
    nPaddedUsed: nPaddedUsed,
    // R109 — expose the resolved cornea-only contract on the result so
    // callers (runSimulation, plots.js, tests) can stamp consistent metadata.
    isCorneaOnly: _corneaOnly,
    hasImplantOPD: _r109HasImplantOPD,
    hasImplantOPD_raw: _r109RawHasImplantOPD,
    opticalModelVersion: (_r267PhysicalField && _r267PhysicalField.ok)
      ? _r267PhysicalField.modelVersion : 'legacy_or_other_propagation',
    shadowIOLPlaneField: (_r267PhysicalField && _r267PhysicalField.ok) ? _r267PhysicalField : null,
    // R275 — per-result pupil-geometry snapshot (see AIOLsci simulation.js).
    pupilGeometry: _r276PurgeLandings(_r275PupilGeometrySnapshot(_r267PhysicalField, cfg, grid),
                                      _r267PhysicalField, cfg),
    opticalRunContext: _r288Trace,
    effectiveDefocusMode: _corneaOnly
      ? 'perPupil'
      : ((focusFit.focusInfo && focusFit.focusInfo.mode) || (cfg && cfg.defocusMode) || '')
  };
}
