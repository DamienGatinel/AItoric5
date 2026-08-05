// src/analysis/opticalMetricsTab.js
//
// OPTICAL METRICS TAB
// Extrait de src/app-monolith.js sans modification.
// 49 fonctions (APP=10, DOM=14).

// ============================================================
//  OPTICAL METRICS TAB
//  Post-processing only: uses allResults after simulation
// ============================================================

APP.opticalMetricsStore = null;

// ── [N3] bilinearSample2D deplacee vers src/core/utils.js (globale hoistee) ──

function sampleMTFAngularProfile(mtf, m, dxRetMm, freq, nAngles) {
  nAngles = nAngles || 72;
  const df = 1.0 / (m * dxRetMm);
  const c = m >> 1;
  const r = freq / df;
  const vals = [];

  for (let a = 0; a < nAngles; a++) {
    const ang = 2 * Math.PI * a / nAngles;
    const x = c + r * Math.cos(ang);
    const y = c + r * Math.sin(ang);
    const v = bilinearSample2D(mtf, m, x, y);
    if (Number.isFinite(v)) vals.push(v);
  }
  return vals;
}

function computeMTFAnisotropy(mtf, m, dxRetMm, freq, nAngles) {
  const vals = sampleMTFAngularProfile(mtf, m, dxRetMm, freq, nAngles);
  if (!vals.length) {
    return { min: NaN, max: NaN, mean: NaN, ratio: NaN, range: NaN, std: NaN };
  }

  let s = 0, s2 = 0, vmin = Infinity, vmax = -Infinity;
  for (const v of vals) {
    s += v; s2 += v * v;
    if (v < vmin) vmin = v;
    if (v > vmax) vmax = v;
  }
  const mean = s / vals.length;
  const std = Math.sqrt(Math.max(0, s2 / vals.length - mean * mean));
  return {
    min: vmin,
    max: vmax,
    mean: mean,
    ratio: vmin > 1e-12 ? vmax / vmin : NaN,
    range: vmax - vmin,
    std: std
  };
}

// ── Clinical analysis metrics ──
function computePerfectCorneaDelta(rows) {
  const out = [];
  const byKey = {};
  for (const row of rows) {
    const k = (row.implantId || 'single') + '__' + row.pupil;
    if (!byKey[k]) byKey[k] = {};
    byKey[k][row.modeKey] = row;
  }
  for (const k of Object.keys(byKey)) {
    const g = byKey[k];
    if (!g.base || !g.perfect) continue;
    const bf = g.base.metrics.focus, pf = g.perfect.metrics.focus;
    out.push({
      implantName: g.base.implantName || 'Implant',
      implantColor: g.base.implantColor || '#0f3460',
      pupil: g.base.pupil,
      deltaFarPeakMTF50: ((pf.mtf50.farPeak ? pf.mtf50.farPeak.value : NaN) - (bf.mtf50.farPeak ? bf.mtf50.farPeak.value : NaN)),
      deltaAUCMTF50: pf.mtf50.auc - bf.mtf50.auc,
      deltaDOF80: (Number.isFinite(pf.mtf50.dof80) && Number.isFinite(bf.mtf50.dof80)) ? pf.mtf50.dof80 - bf.mtf50.dof80 : NaN,
      deltaHalo: g.base.metrics.image.halo - g.perfect.metrics.image.halo
    });
  }
  return out;
}

function computePupilSensitivityAll(rows, fieldKey) {
  fieldKey = fieldKey || 'mtf50';
  const groups = new Map();
  for (const row of rows) {
    const key = (row.implantId || 'single') + '|' + row.modeKey;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const out = [];
  for (const [, arr] of groups.entries()) {
    arr.sort((a, b) => a.pupil - b.pupil);
    if (arr.length < 2) continue;
    const p0 = arr[0], p1 = arr[arr.length - 1];
    const dp = p1.pupil - p0.pupil;
    if (dp <= 0) continue;
    const farA = p0.metrics.focus[fieldKey].farPeak ? p0.metrics.focus[fieldKey].farPeak.value : NaN;
    const farB = p1.metrics.focus[fieldKey].farPeak ? p1.metrics.focus[fieldKey].farPeak.value : NaN;
    const aucA = p0.metrics.focus[fieldKey].auc;
    const aucB = p1.metrics.focus[fieldKey].auc;
    out.push({
      implantId: p0.implantId,
      implantName: p0.implantName,
      implantColor: p0.implantColor,
      modeKey: p0.modeKey,
      modeLabel: p0.modeLabel,
      pupilMin: p0.pupil,
      pupilMax: p1.pupil,
      slopeFarPeak: (farB - farA) / dp,
      slopeAUC: (aucB - aucA) / dp,
      slopeHalo: (p1.metrics.image.halo - p0.metrics.image.halo) / dp
    });
  }
  return out;
}

function computeFarFocusShift(tfRows, field) {
  field = field || 'mtf50';
  const distIdx = nearestZeroIdx(tfRows);
  const bestIdx = bestIdxForField(tfRows, field);
  if (!Number.isFinite(tfRows[bestIdx][field])) return NaN;
  return tfRows[bestIdx].vergence - tfRows[distIdx].vergence;
}

function nearestZeroIdx(tfRows) {
  let best = 0;
  for (let i = 1; i < tfRows.length; i++) {
    if (Math.abs(tfRows[i].vergence) < Math.abs(tfRows[best].vergence)) best = i;
  }
  return best;
}

function bestIdxForField(tfRows, key) {
  let best = 0;
  let bestVal = -Infinity;
  for (let i = 0; i < tfRows.length; i++) {
    const v = tfRows[i][key];
    if (Number.isFinite(v) && v > bestVal) {
      bestVal = v;
      best = i;
    }
  }
  return best;
}

function findLocalPeaksTF(tfRows, key, minProm, minSpacing) {
  minProm = (minProm === undefined) ? 0.003 : minProm;
  minSpacing = (minSpacing === undefined) ? 2 : minSpacing;

  const peaks = [];
  for (let i = 1; i < tfRows.length - 1; i++) {
    const y0 = tfRows[i - 1][key];
    const y1 = tfRows[i][key];
    const y2 = tfRows[i + 1][key];
    if (!Number.isFinite(y0) || !Number.isFinite(y1) || !Number.isFinite(y2)) continue;

    const isPeak = ((y1 >= y0 && y1 > y2) || (y1 > y0 && y1 >= y2));
    if (!isPeak) continue;

    const prom = y1 - Math.max(y0, y2);
    if (prom < minProm) continue;

    peaks.push({
      idx: i,
      vergence: tfRows[i].vergence,
      value: y1
    });
  }

  peaks.sort((a, b) => b.value - a.value);

  const kept = [];
  for (const p of peaks) {
    if (!kept.some(k => Math.abs(k.idx - p.idx) < minSpacing)) {
      kept.push(p);
    }
  }

  kept.sort((a, b) => a.idx - b.idx);
  return kept;
}

function pickWindowPeak(tfRows, key, vMin, vMax) {
  if (!Number.isFinite(vMin) || !Number.isFinite(vMax) || vMax < vMin) return null;

  const locals = findLocalPeaksTF(tfRows, key).filter(
    p => p.vergence >= vMin && p.vergence <= vMax
  );
  if (locals.length) {
    locals.sort((a, b) => b.value - a.value);
    return locals[0];
  }

  let best = null;
  for (let i = 0; i < tfRows.length; i++) {
    const L = tfRows[i].vergence;
    const V = tfRows[i][key];
    if (L < vMin || L > vMax || !Number.isFinite(V)) continue;
    if (!best || V > best.value) {
      best = { idx: i, vergence: L, value: V };
    }
  }
  return best;
}

function pickClinicalPeaksTF(tfRows, key, vergMin, vergMax) {
  const farPeak = pickWindowPeak(tfRows, key, -0.75, Math.min(0.50, vergMax));
  const intPeak = pickWindowPeak(tfRows, key, -2.00, -0.75);
  const nearPeak = pickWindowPeak(tfRows, key, vergMin, -2.00);

  return {
    farPeak: farPeak,
    intPeak: intPeak,
    nearPeak: nearPeak
  };
}

function computeValleyBetweenPeaks(tfRows, key, p1, p2) {
  if (!p1 || !p2) return null;

  const i0 = Math.min(p1.idx, p2.idx);
  const i1 = Math.max(p1.idx, p2.idx);
  if (i1 - i0 < 2) return null;

  let bestIdx = i0;
  let valley = Infinity;
  for (let i = i0; i <= i1; i++) {
    const v = tfRows[i][key];
    if (Number.isFinite(v) && v < valley) {
      valley = v;
      bestIdx = i;
    }
  }

  const refPeak = Math.min(p1.value, p2.value);
  return {
    idx: bestIdx,
    vergence: tfRows[bestIdx].vergence,
    value: valley,
    depthAbs: refPeak - valley,
    depthNorm: refPeak > 1e-12 ? 1 - valley / refPeak : NaN
  };
}

function depthOfFocusAroundPeak(tfRows, key, peak, frac) {
  if (!peak || !Number.isFinite(peak.value)) return NaN;
  frac = frac || 0.5;

  const thr = peak.value * frac;
  let i0 = peak.idx, i1 = peak.idx;

  while (i0 > 0 && Number.isFinite(tfRows[i0 - 1][key]) && tfRows[i0 - 1][key] >= thr) i0--;
  while (i1 < tfRows.length - 1 && Number.isFinite(tfRows[i1 + 1][key]) && tfRows[i1 + 1][key] >= thr) i1++;

  return Math.abs(tfRows[i1].vergence - tfRows[i0].vergence);
}

function analyzeCornealResidualModes(corneaOPD, grid) {
  if (!corneaOPD || typeof fitZernikeModesOnOPD !== 'function') {
    return { astig: NaN, coma: NaN, trefoil: NaN, sa: NaN, hoa: NaN };
  }

  const N = grid.gridN * grid.gridN;
  const ptd = fitPistonTiltDefocus(corneaOPD, grid.X, grid.Y, grid.mask, N);
  const work = new Float64Array(N);
  for (let i = 0; i < N; i++) work[i] = corneaOPD[i] - ptd.fit[i];

  const pupilRadiusMm = Math.max(Math.abs(grid.x[0]), Math.abs(grid.x[grid.x.length - 1]));

  const modes = [
    { n: 2, m: -2 }, { n: 2, m:  2 },
    { n: 3, m: -1 }, { n: 3, m:  1 },
    { n: 3, m: -3 }, { n: 3, m:  3 },
    { n: 4, m:  0 }
  ];

  const fit = fitZernikeModesOnOPD(work, grid.X, grid.Y, grid.mask, N, pupilRadiusMm, modes);
  if (!fit.ok) {
    return { astig: NaN, coma: NaN, trefoil: NaN, sa: NaN, hoa: NaN };
  }

  const astig = Math.hypot(fit.coeffs[0], fit.coeffs[1]);
  const coma = Math.hypot(fit.coeffs[2], fit.coeffs[3]);
  const trefoil = Math.hypot(fit.coeffs[4], fit.coeffs[5]);
  const sa = Math.abs(fit.coeffs[6]);
  const hoaTotal = Math.sqrt(coma * coma + trefoil * trefoil + sa * sa);

  return { astig, coma, trefoil, sa, hoa: hoaTotal };
}

function computeStaticModeMetrics(rootRes, modeObj, cfg, refVergence) {
  const grid = rootRes.grid;
  const N = cfg.gridN * cfg.gridN;
  const apod = buildSCEApod(grid, cfg);
  const ws = createFFTWorkspace(cfg.gridN, cfg.padFactor);
  const support = prepareOpticsSupport(grid, cfg, apod, ws);
  const nPadded = support.m;

  var psf, mtf;
  if (support.poly) {
    var bufs = {
      r2: precomputeR2(grid.X, grid.Y, N),
      W: new Float64Array(N),
      psfPoly: new Float64Array(nPadded * nPadded),
      tmpResamp: new Float64Array(nPadded * nPadded)
    };
    var metrics = computeOpticalMetricsAtVergence(modeObj.residual, grid, cfg, refVergence, support, ws, apod, bufs);
    psf = metrics.psf;
    mtf = metrics.mtf;
  } else {
    const vergOPD = objectVergenceOPD(grid.X, grid.Y, N, refVergence);
    const W = new Float64Array(N);
    for (let i = 0; i < N; i++) W[i] = modeObj.residual[i] + vergOPD[i];
    psf = psfFromWavefront(W, rootRes.mask, cfg.gridN, cfg.wavelength * 1e-3, cfg.padFactor, ws, apod);
    mtf = mtfFromPsf(psf, nPadded, ws);
  }

  // GPT12-P1.1 (round-14 GPT-5.5 audit, 2026-05-08) — fail-closed
  // on partial PSF coverage. Round 14 reproduced live a P1 hazard :
  // the Through-Focus sweep correctly blocked rows when
  // psf._nanRatio > 5 %, but computeStaticModeMetrics (used by the
  // Optical Metrics report tab) computed ee10/ee20/ee50/halo/
  // radialMTF/anisotropy unconditionally, so the static report
  // could show finite metrics from a sub-aperture PSF while the TF
  // curve was correctly blocked. We now match the TF behaviour :
  // a partially-corrupted PSF returns a blocked-status diagnostic
  // object with NaN metrics + the full diagnostic context.
  var _SS_static = (typeof window !== 'undefined') ? window.SCORE_STATUS
    : (typeof globalThis !== 'undefined') ? globalThis.SCORE_STATUS : null;
  if (psf && Number.isFinite(psf._nanRatio) && psf._nanRatio > 0.05) {
    var _blockedStatic = (_SS_static && _SS_static.BLOCKED_PSF_PARTIAL_COVERAGE)
      || 'blocked_psf_partial_coverage';
    return {
      refVergence: refVergence,
      scoreStatus: _blockedStatic,
      metaError:   'psf_partial_nan_coverage',
      psfNanRatio: psf._nanRatio,
      psfNNaN:     psf._nNaN || 0,
      psfNMask:    psf._nMask || 0,
      ee10: NaN, ee20: NaN, ee50: NaN, halo: NaN,
      radialMTF: { 20: NaN, 50: NaN, 100: NaN, f0: NaN, f1: NaN, f2: NaN },
      anisotropy: {
        20:  { ratio: NaN }, 50:  { ratio: NaN }, 100: { ratio: NaN },
        f0:  { ratio: NaN }, f1:  { ratio: NaN }, f2:  { ratio: NaN }
      },
      lettersIQ: { scoreStatus: _blockedStatic, score: NaN },
      nightIQ:   { scoreStatus: _blockedStatic, score: NaN }
    };
  }

  var _freqs = (cfg && cfg.mtfFreqs) ? cfg.mtfFreqs : [20, 50, 100];

  var _radialMTF = sampleMTFradial(mtf, nPadded, rootRes.dxRetMm, _freqs);

  // Slot aliases:
  // In cy/mm mode, these are literally 20/50/100 cy/mm.
  // In cy/deg mode, they mean low/mid/high clinical slots, internally converted to cy/mm.
  _radialMTF.f0 = _radialMTF[_freqs[0]];
  _radialMTF.f1 = _radialMTF[_freqs[1]];
  _radialMTF.f2 = _radialMTF[_freqs[2]];
  _radialMTF[20] = _radialMTF[_freqs[0]];
  _radialMTF[50] = _radialMTF[_freqs[1]];
  _radialMTF[100] = _radialMTF[_freqs[2]];

  var _an0 = computeMTFAnisotropy(mtf, nPadded, rootRes.dxRetMm, _freqs[0]);
  var _an1 = computeMTFAnisotropy(mtf, nPadded, rootRes.dxRetMm, _freqs[1]);
  var _an2 = computeMTFAnisotropy(mtf, nPadded, rootRes.dxRetMm, _freqs[2]);

  // Readability & night-clarity metrics (computed on the LINEAR stimulus, not on display canvas).
  var lettersIQ = null, nightIQ = null;
  try {
    lettersIQ = computePreviewImageQualityFromPSF(psf, nPadded, cfg, rootRes.dxRetMm, 'letters');
  } catch (e) { lettersIQ = null; }
  try {
    nightIQ = computePreviewImageQualityFromPSF(psf, nPadded, cfg, rootRes.dxRetMm, 'night');
  } catch (e) { nightIQ = null; }

  return {
    refVergence: refVergence,
    ee10: encircledEnergy(psf, nPadded, rootRes.dxRetMm, 10),
    ee20: encircledEnergy(psf, nPadded, rootRes.dxRetMm, 20),
    ee50: encircledEnergy(psf, nPadded, rootRes.dxRetMm, 50),
    halo: haloRatio(psf, nPadded, rootRes.dxRetMm, 10, 60),
    radialMTF: _radialMTF,
    anisotropy: {
      f0: _an0,
      f1: _an1,
      f2: _an2,

      // Back-compat aliases for callers still keyed on slot labels.
      20: _an0,
      50: _an1,
      100: _an2
    },
    lettersIQ: lettersIQ,
    nightIQ: nightIQ
  };
}

async function computeModeMetrics(rootRes, modeKey, modeObj, cfg) {
  const tfRows = modeObj.tfRows;
  const focus = {};
  const fields = ['mtf20', 'mtf50', 'mtf100', 'mtfa', 'strehl', 'vsotf'];

  for (const field of fields) {
    const peaks = pickClinicalPeaksTF(tfRows, field, cfg.vergMin, cfg.vergMax);
    focus[field] = {
      farPeak: peaks.farPeak,
      intPeak: peaks.intPeak,
      nearPeak: peaks.nearPeak,
      dof50: depthOfFocusAroundPeak(tfRows, field, peaks.farPeak, 0.5),
      dof80: depthOfFocusAroundPeak(tfRows, field, peaks.farPeak, 0.8),
      auc: tfAUC(tfRows, field),
      valleyDI: computeValleyBetweenPeaks(tfRows, field, peaks.farPeak, peaks.intPeak),
      valleyIN: computeValleyBetweenPeaks(tfRows, field, peaks.intPeak, peaks.nearPeak)
    };
  }

  const refPeak = focus.mtf50.farPeak || {
    idx: nearestZeroIdx(tfRows),
    vergence: tfRows[nearestZeroIdx(tfRows)].vergence,
    value: tfRows[nearestZeroIdx(tfRows)].mtf50
  };

  // Yield to UI thread before heavy FFT computation
  await sleep(0);
  const image = computeStaticModeMetrics(rootRes, modeObj, cfg, refPeak.vergence);
  const cornea = analyzeCornealResidualModes(modeObj.corneaOPD || rootRes.corneaOPD, rootRes.grid);

  // Focus shift: difference between geometric 0D and actual far peak
  const focusShift = computeFarFocusShift(tfRows, 'mtf50');

  return {
    focus: focus,
    image: image,
    cornea: cornea,
    focusShift: focusShift
  };
}

function getModeDisplayLabel(modeKey) {
  // R52a/R53 — 'toric' and 'optimToric' are two independent series that can
  // coexist in the same result. Both are labelled explicitly here so the
  // optical-metrics table shows them side by side.
  const fr = {
    base: 'Brut',
    toric: 'sans toricité cornéenne',
    optimToric: 'correction torique optimisée',
    hoa: 'T+HOA',
    perfect: 'Cornée parfaite'
  };
  const en = {
    base: 'Base',
    toric: 'w/o corneal toricity',
    optimToric: 'Optimized toric correction',
    hoa: 'T+HOA',
    perfect: 'Perfect cornea'
  };
  return (currentLang === 'fr' ? fr : en)[modeKey] || modeKey;
}

async function collectOpticalMetricRows(results, cfg) {
  const rows = [];
  const modeOrder = ['base', 'toric', 'hoa', 'perfect'];

  for (const res of results) {
    const modeMap = {
      base: res,
      toric: res.toric || null,
      hoa: res.hoa || null,
      perfect: res.perfect || null
    };

    for (const modeKey of modeOrder) {
      const modeObj = modeMap[modeKey];
      if (!modeObj || !modeObj.tfRows || !modeObj.residual) continue;

      rows.push({
        pupil: res.pupil,
        implantId: res.implantId || 'single',
        implantName: res.implantName || 'Implant',
        implantColor: res.implantColor || '#0f3460',
        modeKey: modeKey,
        modeLabel: getModeDisplayLabel(modeKey),
        metrics: await computeModeMetrics(res, modeKey, modeObj, cfg)
      });
    }
  }

  rows.sort((a, b) => {
    if (a.pupil !== b.pupil) return a.pupil - b.pupil;
    if (a.implantName !== b.implantName) return a.implantName.localeCompare(b.implantName);
    const order = { base: 0, toric: 1, hoa: 2, perfect: 3 };
    return order[a.modeKey] - order[b.modeKey];
  });

  return rows;
}

function fmtMetric(v, digits) {
  digits = (digits === undefined) ? 3 : digits;
  return Number.isFinite(v) ? v.toFixed(digits) : '\u2014';
}

function formatPeakCell(peak) {
  if (!peak) return '\u2014';
  return `${peak.vergence.toFixed(2)} D / ${peak.value.toFixed(3)}`;
}

function getMetricValueForChart(row, metricKey, fieldKey) {
  const f = row.metrics.focus[fieldKey];

  switch (metricKey) {
    case 'farPeak':   return f.farPeak ? f.farPeak.value : NaN;
    case 'intPeak':   return f.intPeak ? f.intPeak.value : NaN;
    case 'nearPeak':  return f.nearPeak ? f.nearPeak.value : NaN;
    case 'dof50':     return f.dof50;
    case 'dof80':     return f.dof80;
    case 'auc':       return f.auc;
    case 'valleyDI':  return f.valleyDI ? f.valleyDI.depthNorm : NaN;
    case 'valleyIN':  return f.valleyIN ? f.valleyIN.depthNorm : NaN;
    case 'ee20':      return row.metrics.image.ee20;
    case 'halo':      return row.metrics.image.halo;
    case 'radial50':  return row.metrics.image.radialMTF[50];
    case 'aniso50':   return row.metrics.image.anisotropy[50].ratio;
    case 'astig':     return row.metrics.cornea.astig;
    case 'coma':      return row.metrics.cornea.coma;
    case 'trefoil':   return row.metrics.cornea.trefoil;
    case 'sa':        return row.metrics.cornea.sa;
    case 'focusShift': return row.metrics.focusShift;

    // Image-space readability & night-clarity metrics
    case 'readability':   return (row.metrics.image.lettersIQ && Number.isFinite(row.metrics.image.lettersIQ.score)) ? row.metrics.image.lettersIQ.score : NaN;
    case 'letterSSIM':    return row.metrics.image.lettersIQ ? row.metrics.image.lettersIQ.ssim : NaN;
    case 'letterNCC':     return row.metrics.image.lettersIQ ? row.metrics.image.lettersIQ.corr : NaN;
    case 'letterContrast':return row.metrics.image.lettersIQ ? row.metrics.image.lettersIQ.strokeContrastRetention : NaN;
    case 'letterEdge':    return row.metrics.image.lettersIQ ? row.metrics.image.lettersIQ.edgeRetention : NaN;
    case 'letterSmear':   return row.metrics.image.lettersIQ ? row.metrics.image.lettersIQ.inkLeakage : NaN;
    case 'nightIQ':       return (row.metrics.image.nightIQ && Number.isFinite(row.metrics.image.nightIQ.score)) ? row.metrics.image.nightIQ.score : NaN;
    case 'nightHalo':     return row.metrics.image.nightIQ ? row.metrics.image.nightIQ.haloPenalty : NaN;
    case 'nightPeak':     return row.metrics.image.nightIQ ? row.metrics.image.nightIQ.peakRetention : NaN;

    default:          return NaN;
  }
}

function getFieldDisplayLabel(fieldKey) {
  const map = {
    mtf20: 'MTF 20',
    mtf50: 'MTF 50',
    mtf100: 'MTF 100',
    mtfa: 'MTFa 0\u201350',
    strehl: 'Strehl',
    vsotf: 'VSOTF'
  };
  return map[fieldKey] || fieldKey;
}

function getThroughFocusFieldLabel(fieldKey) {
  const map = {
    mtf20: 'MTF 20',
    mtf50: 'MTF 50',
    mtf100: 'MTF 100',
    mtfr20: 'MTFr 20',
    mtfr50: 'MTFr 50',
    mtfr100: 'MTFr 100',
    mtfa: 'MTFa 0\u201350',
    strehl: 'Strehl',
    vsotf: 'VSOTF'
  };
  return map[fieldKey] || getFieldDisplayLabel(fieldKey) || fieldKey;
}

function getChartMetricDisplayLabel(metricKey, fieldKey) {
  const mapFr = {
    farPeak:  `Pic distance (${getFieldDisplayLabel(fieldKey)})`,
    intPeak:  `Pic interm\u00e9diaire (${getFieldDisplayLabel(fieldKey)})`,
    nearPeak: `Pic pr\u00e8s (${getFieldDisplayLabel(fieldKey)})`,
    dof50:    `DOF 50% pic distance (${getFieldDisplayLabel(fieldKey)})`,
    dof80:    `DOF 80% pic distance (${getFieldDisplayLabel(fieldKey)})`,
    auc:      `AUC through-focus (${getFieldDisplayLabel(fieldKey)})`,
    valleyDI: `Vall\u00e9e dist-int`,
    valleyIN: `Vall\u00e9e int-pr\u00e8s`,
    ee20:     'EE 20 \u00b5m',
    halo:     'Halo 10\u201360 / c\u0153ur',
    radial50: 'MTF radiale 50 c/mm',
    aniso50:  'Anisotropie MTF 50',
    astig:    'Astigmatisme corn\u00e9en r\u00e9siduel',
    coma:     'Coma corn\u00e9en r\u00e9siduel',
    trefoil:  'Tr\u00e9foil corn\u00e9en r\u00e9siduel',
    sa:       'SA corn\u00e9enne r\u00e9siduelle',
    focusShift: 'Shift du foyer distance (D)',
    readability:    'Lisibilit\u00e9 image /100',
    letterSSIM:     'SSIM optotype',
    letterNCC:      'Corr\u00e9lation de forme (NCC)',
    letterContrast: 'Contraste du trait (retention)',
    letterEdge:     'R\u00e9tention des contours',
    letterSmear:    'Bavure/fuite autour des traits',
    nightIQ:        'Clart\u00e9 nocturne /100',
    nightHalo:      'P\u00e9nalit\u00e9 halo nocturne',
    nightPeak:      'Conservation du pic lumineux'
  };

  const mapEn = {
    farPeak:  `Far peak (${getFieldDisplayLabel(fieldKey)})`,
    intPeak:  `Intermediate peak (${getFieldDisplayLabel(fieldKey)})`,
    nearPeak: `Near peak (${getFieldDisplayLabel(fieldKey)})`,
    dof50:    `DOF 50% far peak (${getFieldDisplayLabel(fieldKey)})`,
    dof80:    `DOF 80% far peak (${getFieldDisplayLabel(fieldKey)})`,
    auc:      `Through-focus AUC (${getFieldDisplayLabel(fieldKey)})`,
    valleyDI: `Valley far-int`,
    valleyIN: `Valley int-near`,
    ee20:     'EE 20 \u00b5m',
    halo:     'Halo 10\u201360 / core',
    radial50: 'Radial MTF 50 c/mm',
    aniso50:  'MTF anisotropy 50',
    astig:    'Residual corneal astig',
    coma:     'Residual corneal coma',
    trefoil:  'Residual corneal trefoil',
    sa:       'Residual corneal SA',
    focusShift: 'Distance focus shift (D)',
    readability:    'Image readability /100',
    letterSSIM:     'Optotype SSIM',
    letterNCC:      'Shape correlation (NCC)',
    letterContrast: 'Stroke contrast retention',
    letterEdge:     'Edge retention',
    letterSmear:    'Ink leakage / smear',
    nightIQ:        'Night clarity /100',
    nightHalo:      'Night halo penalty',
    nightPeak:      'Peak source retention'
  };

  return (currentLang === 'fr' ? mapFr : mapEn)[metricKey] || metricKey;
}

function renderMetricsToolbar(store) {
  const toolbar = /** @type {HTMLElement|null} */ (document.getElementById('metricsToolbar'));
  if (!toolbar) return;

  const freqLabel = currentLang === 'fr' ? 'Fr\u00e9quence:' : 'Frequency:';
  const chartLabel = currentLang === 'fr' ? 'Graphique:' : 'Chart:';
  const noteText = currentLang === 'fr'
    ? 'DOF = intervalle contigu autour du pic distance. Pics recherch\u00e9s en fen\u00eatres distance / interm\u00e9diaire / pr\u00e8s.'
    : 'DOF = contiguous span around far peak. Peaks are searched in far / intermediate / near vergence windows.';

  toolbar.innerHTML = `
    <div style="display:flex; flex-wrap:wrap; gap:16px; align-items:center;">
      <div style="display:flex; align-items:center; gap:6px;">
        <span style="font-size:0.82em; font-weight:600; color:#555;">${freqLabel}</span>
        <select id="metricsFreqSelect" style="width:auto; margin-bottom:0;">
          <option value="mtf20" ${store.fieldKey === 'mtf20' ? 'selected' : ''}>MTF 20</option>
          <option value="mtf50" ${store.fieldKey === 'mtf50' ? 'selected' : ''}>MTF 50</option>
          <option value="mtf100" ${store.fieldKey === 'mtf100' ? 'selected' : ''}>MTF 100</option>
          <option value="mtfa" ${store.fieldKey === 'mtfa' ? 'selected' : ''}>MTFa 0\u201350</option>
          <option value="strehl" ${store.fieldKey === 'strehl' ? 'selected' : ''}>Strehl</option>
          <option value="vsotf" ${store.fieldKey === 'vsotf' ? 'selected' : ''}>VSOTF</option>
        </select>
      </div>

      <div style="display:flex; align-items:center; gap:6px;">
        <span style="font-size:0.82em; font-weight:600; color:#555;">${chartLabel}</span>
        <select id="metricsChartMetricSelect" style="width:auto; margin-bottom:0;">
          <option value="dof80" ${store.chartMetric === 'dof80' ? 'selected' : ''}>DOF 80%</option>
          <option value="dof50" ${store.chartMetric === 'dof50' ? 'selected' : ''}>DOF 50%</option>
          <option value="auc" ${store.chartMetric === 'auc' ? 'selected' : ''}>AUC</option>
          <option value="farPeak" ${store.chartMetric === 'farPeak' ? 'selected' : ''}>Far peak</option>
          <option value="intPeak" ${store.chartMetric === 'intPeak' ? 'selected' : ''}>Intermediate peak</option>
          <option value="nearPeak" ${store.chartMetric === 'nearPeak' ? 'selected' : ''}>Near peak</option>
          <option value="valleyDI" ${store.chartMetric === 'valleyDI' ? 'selected' : ''}>Valley D-I</option>
          <option value="valleyIN" ${store.chartMetric === 'valleyIN' ? 'selected' : ''}>Valley I-N</option>
          <option value="ee20" ${store.chartMetric === 'ee20' ? 'selected' : ''}>EE 20\u00b5m</option>
          <option value="halo" ${store.chartMetric === 'halo' ? 'selected' : ''}>Halo</option>
          <option value="radial50" ${store.chartMetric === 'radial50' ? 'selected' : ''}>Radial MTF 50</option>
          <option value="aniso50" ${store.chartMetric === 'aniso50' ? 'selected' : ''}>Anisotropy 50</option>
          <option value="astig" ${store.chartMetric === 'astig' ? 'selected' : ''}>Astig</option>
          <option value="coma" ${store.chartMetric === 'coma' ? 'selected' : ''}>Coma</option>
          <option value="trefoil" ${store.chartMetric === 'trefoil' ? 'selected' : ''}>Trefoil</option>
          <option value="sa" ${store.chartMetric === 'sa' ? 'selected' : ''}>SA</option>
          <option value="focusShift" ${store.chartMetric === 'focusShift' ? 'selected' : ''}>Focus shift</option>
          <option value="readability" ${store.chartMetric === 'readability' ? 'selected' : ''}>Readability /100</option>
          <option value="letterSSIM" ${store.chartMetric === 'letterSSIM' ? 'selected' : ''}>Letter SSIM</option>
          <option value="letterNCC" ${store.chartMetric === 'letterNCC' ? 'selected' : ''}>Letter NCC</option>
          <option value="letterContrast" ${store.chartMetric === 'letterContrast' ? 'selected' : ''}>Stroke contrast</option>
          <option value="letterEdge" ${store.chartMetric === 'letterEdge' ? 'selected' : ''}>Edge retention</option>
          <option value="letterSmear" ${store.chartMetric === 'letterSmear' ? 'selected' : ''}>Letter smear</option>
          <option value="nightIQ" ${store.chartMetric === 'nightIQ' ? 'selected' : ''}>Night IQ /100</option>
          <option value="nightHalo" ${store.chartMetric === 'nightHalo' ? 'selected' : ''}>Night halo</option>
          <option value="nightPeak" ${store.chartMetric === 'nightPeak' ? 'selected' : ''}>Night peak retention</option>
        </select>
      </div>

      <div style="font-size:0.78em; color:#666;">${noteText}</div>
    </div>
  `;

  selectEl('metricsFreqSelect').addEventListener('change', function() {
    store.fieldKey = (/** @type {HTMLSelectElement} */ (this)).value;
    renderMetricsToolbar(store);
    renderMetricsSummary(store);
    renderMetricsChart(store);
  });

  selectEl('metricsChartMetricSelect').addEventListener('change', function() {
    store.chartMetric = (/** @type {HTMLSelectElement} */ (this)).value;
    renderMetricsChart(store);
  });

  (/** @type {HTMLElement} */ (toolbar)).style.display = '';
}

function renderMetricsSummary(store) {
  const container = /** @type {HTMLElement|null} */ (document.getElementById('metricsSummary'));
  if (!container) return;

  const fieldKey = store.fieldKey;
  const rows = store.rows;

  let html = `
    <div style="overflow-x:auto; margin-bottom:14px;">
      <table style="width:100%; border-collapse:collapse; font-size:0.82em;">
        <thead style="background:#f0f4fa; border-bottom:2px solid #0f3460;">
          <tr>
            <th style="padding:8px; text-align:left;">Pupil</th>` + (store.implantCompare ? `
            <th style="padding:8px; text-align:left;">Implant</th>` : '') + `
            <th style="padding:8px; text-align:left;">Mode</th>
            <th style="padding:8px; text-align:right;">Far peak</th>
            <th style="padding:8px; text-align:right;">Intermediate peak</th>
            <th style="padding:8px; text-align:right;">Near peak</th>
            <th style="padding:8px; text-align:right;">DOF 50%</th>
            <th style="padding:8px; text-align:right;">DOF 80%</th>
            <th style="padding:8px; text-align:right;">AUC</th>
            <th style="padding:8px; text-align:right;">Valley D-I</th>
            <th style="padding:8px; text-align:right;">Valley I-N</th>
            <th style="padding:8px; text-align:right;">Focus shift</th>
          </tr>
        </thead>
        <tbody>
  `;

  rows.forEach((row, idx) => {
    const bg = idx % 2 === 0 ? '#fff' : '#f8f9fa';
    const f = row.metrics.focus[fieldKey];
    const fs = row.metrics.focusShift;
    html += `
      <tr style="background:${bg}; border-bottom:1px solid #e4e7ec;">
        <td style="padding:8px;">${row.pupil.toFixed(1)} mm</td>` + (store.implantCompare ? `
        <td style="padding:8px; color:${row.implantColor}; font-weight:600;">${row.implantName}</td>` : '') + `
        <td style="padding:8px; font-weight:600;">${row.modeLabel}</td>
        <td style="padding:8px; text-align:right;">${formatPeakCell(f.farPeak)}</td>
        <td style="padding:8px; text-align:right;">${formatPeakCell(f.intPeak)}</td>
        <td style="padding:8px; text-align:right;">${formatPeakCell(f.nearPeak)}</td>
        <td style="padding:8px; text-align:right;">${fmtMetric(f.dof50, 2)}</td>
        <td style="padding:8px; text-align:right;">${fmtMetric(f.dof80, 2)}</td>
        <td style="padding:8px; text-align:right;">${fmtMetric(f.auc, 4)}</td>
        <td style="padding:8px; text-align:right;">${f.valleyDI ? fmtMetric(f.valleyDI.depthNorm, 3) : '\u2014'}</td>
        <td style="padding:8px; text-align:right;">${f.valleyIN ? fmtMetric(f.valleyIN.depthNorm, 3) : '\u2014'}</td>
        <td style="padding:8px; text-align:right;">${Number.isFinite(fs) ? (fs >= 0 ? '+' : '') + fs.toFixed(2) + ' D' : '\u2014'}</td>
      </tr>
    `;
  });

  html += `</tbody></table></div>`;

  html += `
    <div style="overflow-x:auto;">
      <table style="width:100%; border-collapse:collapse; font-size:0.82em;">
        <thead style="background:#f0f4fa; border-bottom:2px solid #0f3460;">
          <tr>
            <th style="padding:8px; text-align:left;">Pupil</th>` + (store.implantCompare ? `
            <th style="padding:8px; text-align:left;">Implant</th>` : '') + `
            <th style="padding:8px; text-align:left;">Mode</th>
            <th style="padding:8px; text-align:right;">EE10</th>
            <th style="padding:8px; text-align:right;">EE20</th>
            <th style="padding:8px; text-align:right;">EE50</th>
            <th style="padding:8px; text-align:right;">Halo</th>
            <th style="padding:8px; text-align:right;">RadMTF20</th>
            <th style="padding:8px; text-align:right;">RadMTF50</th>
            <th style="padding:8px; text-align:right;">RadMTF100</th>
            <th style="padding:8px; text-align:right;">Aniso50</th>
            <th style="padding:8px; text-align:right;">Astig</th>
            <th style="padding:8px; text-align:right;">Coma</th>
            <th style="padding:8px; text-align:right;">Trefoil</th>
            <th style="padding:8px; text-align:right;">SA</th>
          </tr>
        </thead>
        <tbody>
  `;

  rows.forEach((row, idx) => {
    const bg = idx % 2 === 0 ? '#fff' : '#f8f9fa';
    html += `
      <tr style="background:${bg}; border-bottom:1px solid #e4e7ec;">
        <td style="padding:8px;">${row.pupil.toFixed(1)} mm</td>` + (store.implantCompare ? `
        <td style="padding:8px; color:${row.implantColor}; font-weight:600;">${row.implantName}</td>` : '') + `
        <td style="padding:8px; font-weight:600;">${row.modeLabel}</td>
        <td style="padding:8px; text-align:right;">${fmtMetric(row.metrics.image.ee10, 3)}</td>
        <td style="padding:8px; text-align:right;">${fmtMetric(row.metrics.image.ee20, 3)}</td>
        <td style="padding:8px; text-align:right;">${fmtMetric(row.metrics.image.ee50, 3)}</td>
        <td style="padding:8px; text-align:right;">${fmtMetric(row.metrics.image.halo, 3)}</td>
        <td style="padding:8px; text-align:right;">${fmtMetric(row.metrics.image.radialMTF[20], 4)}</td>
        <td style="padding:8px; text-align:right;">${fmtMetric(row.metrics.image.radialMTF[50], 4)}</td>
        <td style="padding:8px; text-align:right;">${fmtMetric(row.metrics.image.radialMTF[100], 4)}</td>
        <td style="padding:8px; text-align:right;">${fmtMetric(row.metrics.image.anisotropy[50].ratio, 3)}</td>
        <td style="padding:8px; text-align:right;">${fmtMetric(row.metrics.cornea.astig, 3)}</td>
        <td style="padding:8px; text-align:right;">${fmtMetric(row.metrics.cornea.coma, 3)}</td>
        <td style="padding:8px; text-align:right;">${fmtMetric(row.metrics.cornea.trefoil, 3)}</td>
        <td style="padding:8px; text-align:right;">${fmtMetric(row.metrics.cornea.sa, 3)}</td>
      </tr>
    `;
  });

  html += `</tbody></table></div>`;

  // ── Clinical summary panels ──
  // Halo clinical labels + focus shift
  html += `<div style="margin-top:16px; display:grid; grid-template-columns: 1fr 1fr; gap:16px;">`;

  // Focus shift & halo labels per mode/pupil
  html += `<div style="border:1px solid #e4e7ec; border-radius:8px; padding:12px;">
    <h4 style="margin:0 0 8px; font-size:0.9em; color:#0f3460;">Focus shift &amp; Halo</h4>
    <table style="width:100%; border-collapse:collapse; font-size:0.8em;">
      <thead><tr style="border-bottom:1px solid #ccc;">
        <th style="text-align:left; padding:4px;">Pupil</th>` + (store.implantCompare ? `<th style="text-align:left; padding:4px;">Implant</th>` : '') + `
        <th style="text-align:left; padding:4px;">Mode</th>
        <th style="text-align:right; padding:4px;">Focus shift</th>
        <th style="text-align:right; padding:4px;">Halo</th>
        <th style="text-align:left; padding:4px;">Level</th>
      </tr></thead><tbody>`;
  rows.forEach(row => {
    const h = row.metrics.image.halo;
    const hLabel = h < 0.3 ? 'Low' : h < 0.55 ? 'Moderate' : 'High';
    const hColor = h < 0.3 ? '#059669' : h < 0.55 ? '#b45309' : '#dc2626';
    const fs = row.metrics.focusShift;
    html += `<tr style="border-bottom:1px solid #f0f0f0;">
      <td style="padding:3px 4px;">${row.pupil.toFixed(1)} mm</td>` + (store.implantCompare ? `<td style="padding:3px 4px; color:${row.implantColor};">${row.implantName}</td>` : '') + `
      <td style="padding:3px 4px;">${row.modeLabel}</td>
      <td style="padding:3px 4px; text-align:right;">${Number.isFinite(fs) ? (fs >= 0 ? '+' : '') + fs.toFixed(2) + ' D' : '\u2014'}</td>
      <td style="padding:3px 4px; text-align:right;">${fmtMetric(h, 3)}</td>
      <td style="padding:3px 4px; color:${hColor}; font-weight:600;">${hLabel}</td>
    </tr>`;
  });
  html += `</tbody></table></div>`;

  // Delta vs perfect cornea
  const deltas = computePerfectCorneaDelta(rows);
  if (deltas.length > 0) {
    html += `<div style="border:1px solid #e4e7ec; border-radius:8px; padding:12px;">
      <h4 style="margin:0 0 8px; font-size:0.9em; color:#0f3460;">Corneal limitation (base vs perfect cornea)</h4>
      <table style="width:100%; border-collapse:collapse; font-size:0.8em;">
        <thead><tr style="border-bottom:1px solid #ccc;">
          ${store.implantCompare ? '<th style="text-align:left; padding:4px;">Implant</th>' : ''}
          <th style="text-align:left; padding:4px;">Pupil</th>
          <th style="text-align:right; padding:4px;">\u0394 Far peak MTF50</th>
          <th style="text-align:right; padding:4px;">\u0394 AUC MTF50</th>
          <th style="text-align:right; padding:4px;">\u0394 DOF80</th>
          <th style="text-align:right; padding:4px;">\u0394 Halo</th>
        </tr></thead><tbody>`;
    deltas.forEach(d => {
      html += `<tr style="border-bottom:1px solid #f0f0f0;">
        ${store.implantCompare ? '<td style="padding:3px 4px; color:' + d.implantColor + ';">' + d.implantName + '</td>' : ''}
        <td style="padding:3px 4px;">${d.pupil.toFixed(1)} mm</td>
        <td style="padding:3px 4px; text-align:right; color:${d.deltaFarPeakMTF50 < 0 ? '#dc2626' : '#059669'};">${Number.isFinite(d.deltaFarPeakMTF50) ? (d.deltaFarPeakMTF50 >= 0 ? '+' : '') + d.deltaFarPeakMTF50.toFixed(3) : '\u2014'}</td>
        <td style="padding:3px 4px; text-align:right; color:${d.deltaAUCMTF50 < 0 ? '#dc2626' : '#059669'};">${Number.isFinite(d.deltaAUCMTF50) ? (d.deltaAUCMTF50 >= 0 ? '+' : '') + d.deltaAUCMTF50.toFixed(4) : '\u2014'}</td>
        <td style="padding:3px 4px; text-align:right; color:${d.deltaDOF80 < 0 ? '#dc2626' : '#059669'};">${Number.isFinite(d.deltaDOF80) ? (d.deltaDOF80 >= 0 ? '+' : '') + d.deltaDOF80.toFixed(2) + ' D' : '\u2014'}</td>
        <td style="padding:3px 4px; text-align:right; color:${d.deltaHalo > 0 ? '#dc2626' : '#059669'};">${Number.isFinite(d.deltaHalo) ? (d.deltaHalo >= 0 ? '+' : '') + d.deltaHalo.toFixed(3) : '\u2014'}</td>
      </tr>`;
    });
    html += `</tbody></table>
      <p style="font-size:0.75em; color:#888; margin:6px 0 0;">Negative \u0394 Far peak / \u0394 AUC = cornea limits performance. Positive \u0394 Halo = cornea adds scatter.</p>
    </div>`;
  }

  html += `</div>`;

  // Pupillary sensitivity (all modes)
  const sensList = computePupilSensitivityAll(rows, fieldKey);
  if (sensList.length > 0) {
    html += `<div style="margin-top:12px; border:1px solid #e4e7ec; border-radius:8px; padding:12px;">
      <h4 style="margin:0 0 8px; font-size:0.9em; color:#0f3460;">Pupillary sensitivity (${getFieldDisplayLabel(fieldKey)})</h4>
      <table style="width:100%; border-collapse:collapse; font-size:0.8em;">
        <thead><tr style="border-bottom:1px solid #ccc;">` + (store.implantCompare ? `
          <th style="text-align:left; padding:4px;">Implant</th>` : '') + `
          <th style="text-align:left; padding:4px;">Mode</th>
          <th style="text-align:center; padding:4px;">Pupil range</th>
          <th style="text-align:right; padding:4px;">Slope far peak</th>
          <th style="text-align:right; padding:4px;">Slope AUC</th>
          <th style="text-align:right; padding:4px;">Slope halo</th>
        </tr></thead><tbody>`;
    sensList.forEach((s, idx) => {
      const bg = idx % 2 === 0 ? '#fff' : '#f8f9fa';
      html += `<tr style="background:${bg}; border-bottom:1px solid #f0f0f0;">` + (store.implantCompare ? `
        <td style="padding:3px 4px; color:${s.implantColor}; font-weight:600;">${s.implantName}</td>` : '') + `
        <td style="padding:3px 4px; font-weight:600;">${s.modeLabel}</td>
        <td style="padding:3px 4px; text-align:center;">${s.pupilMin.toFixed(1)} \u2192 ${s.pupilMax.toFixed(1)} mm</td>
        <td style="padding:3px 4px; text-align:right; color:${s.slopeFarPeak < -0.05 ? '#dc2626' : '#059669'};">${Number.isFinite(s.slopeFarPeak) ? (s.slopeFarPeak >= 0 ? '+' : '') + s.slopeFarPeak.toFixed(3) + '/mm' : '\u2014'}</td>
        <td style="padding:3px 4px; text-align:right; color:${s.slopeAUC < -0.01 ? '#dc2626' : '#059669'};">${Number.isFinite(s.slopeAUC) ? (s.slopeAUC >= 0 ? '+' : '') + s.slopeAUC.toFixed(4) + '/mm' : '\u2014'}</td>
        <td style="padding:3px 4px; text-align:right; color:${s.slopeHalo > 0.05 ? '#dc2626' : '#059669'};">${Number.isFinite(s.slopeHalo) ? (s.slopeHalo >= 0 ? '+' : '') + s.slopeHalo.toFixed(3) + '/mm' : '\u2014'}</td>
      </tr>`;
    });
    html += `</tbody></table>
      <p style="font-size:0.75em; color:#888; margin:6px 0 0;">Steep negative far peak / AUC slope or steep positive halo slope = poor scotopic tolerance.</p>
    </div>`;
  }

  container.innerHTML = html;
}

function renderMetricsChart(store) {
  const fieldKey = store.fieldKey;
  const metricKey = store.chartMetric;
  const chartDiv = document.getElementById('metricsChart');
  if (!chartDiv) return;

  const traces = [];

  if (store.implantCompare) {
    // Multi-implant mode: group by implantId × mode
    const series = {};
    for (const row of store.rows) {
      const key = String(row.implantId) + '__' + row.modeKey;
      if (!series[key]) {
        series[key] = {
          type: 'bar',
          name: row.implantName + ' — ' + row.modeLabel,
          marker: { color: row.implantColor },
          x: [],
          y: []
        };
      }
      series[key].x.push(row.pupil.toFixed(1) + ' mm');
      series[key].y.push(getMetricValueForChart(row, metricKey, fieldKey));
    }
    for (const k of Object.keys(series)) traces.push(series[k]);
  } else {
    // Single implant mode: group by mode
    const modeOrder = ['base', 'toric', 'hoa', 'perfect'];
    const modeColors = { base: '#1f77b4', toric: '#ff7f0e', hoa: '#2ca02c', perfect: '#d62728' };
    for (const modeKey of modeOrder) {
      const rows = store.rows.filter(r => r.modeKey === modeKey);
      if (!rows.length) continue;
      traces.push({
        type: 'bar',
        name: getModeDisplayLabel(modeKey),
        marker: { color: modeColors[modeKey] },
        x: rows.map(r => r.pupil.toFixed(1) + ' mm'),
        y: rows.map(r => getMetricValueForChart(r, metricKey, fieldKey))
      });
    }
  }

  const layout = {
    title: getChartMetricDisplayLabel(metricKey, fieldKey),
    barmode: 'group',
    xaxis: { title: currentLang === 'fr' ? 'Pupille' : 'Pupil' },
    yaxis: { title: getChartMetricDisplayLabel(metricKey, fieldKey) },
    height: 420,
    margin: { t: 50, b: 50, l: 60, r: 20 }
  };
  if (chartDiv.data) {
    _safeReact(chartDiv, traces, layout, { responsive: true });
  } else {
    _safePlot(chartDiv, traces, layout, { responsive: true });
  }
}

function exportReportPDF() {
  var el = document.getElementById('reportContent');
  if (!el) return;
  var opt = {
    margin: [10, 10, 15, 10],
    filename: 'Gatinel_Report_' + new Date().toISOString().slice(0,10) + '.pdf',
    image: { type: 'jpeg', quality: 0.95 },
    html2canvas: { scale: 2, useCORS: true },
    jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
    pagebreak: { mode: ['avoid-all', 'css', 'legacy'] }
  };
  html2pdfLib().set(opt).from(el).save();
}

// ── Tab-level PNG / PDF / Clipboard export ──
var _tabExportNames = {
  tabTF: 'Through-Focus',
  tabMatrix: 'Optotype_Matrix',
  tabPSFMatrix: 'PSF_Matrix',
  tabMetrics: 'Metrics',
  tabToricBenefit: 'Toric_Benefit',
  tabHOAImpact: 'HOA_Impact',
  tabCentration: 'Centration',
  tabCornea: 'Cornea',
  tabWF: 'Wavefront'
};

// Maps tab IDs to the canvas ID or Plotly div they primarily contain
var _tabCanvasMap = {
  tabMatrix: 'canvasMatrix',
  tabPSFMatrix: 'canvasPSFMatrix'
};
var _tabPlotlyMap = {
  tabTF: 'plotTF',
  tabToricBenefit: 'toricTFPlot'
};

/** Capture a tab as a canvas, handling Canvas elements, Plotly charts, and mixed HTML.
 *  Returns a Promise<HTMLCanvasElement>. */
function _captureTabAsCanvas(tabId) {
  return new Promise(function(resolve, reject) {
    // Route 1: Direct canvas element (optotype / PSF matrix)
    var canvasId = _tabCanvasMap[tabId];
    if (canvasId) {
      var srcCanvas = /** @type {HTMLCanvasElement|null} */ (document.getElementById(canvasId));
      if (srcCanvas && srcCanvas.width > 0 && srcCanvas.height > 0) {
        resolve(srcCanvas);
        return;
      }
    }

    // Route 2: Plotly chart — use Plotly.toImage then draw onto canvas
    var plotlyDivId = _tabPlotlyMap[tabId];
    if (plotlyDivId) {
      var plotDiv = document.getElementById(plotlyDivId);
      // Plotly containers have children with .js-plotly-plot
      var plotlyEl = plotDiv && (plotDiv.querySelector('.js-plotly-plot') || plotDiv);
      // GPT13-P2.1 (round-15 GPT-5.5 audit, 2026-05-08) — resolve
      // Plotly safely. PlotlyLib may be undefined when the bundle
      // loads without the CDN ; the unguarded reference below used
      // to throw ReferenceError at export time.
      var _Pexp = (typeof _resolvePlotlyLib === 'function') ? _resolvePlotlyLib()
                : (typeof PlotlyLib !== 'undefined' && PlotlyLib) ? PlotlyLib
                : (typeof Plotly !== 'undefined' && Plotly) ? Plotly
                : null;
      if (plotlyEl && plotlyEl.data && _Pexp && _Pexp.toImage) {
        _Pexp.toImage(plotlyEl, { format: 'png', width: 1600, height: 900, scale: 2 }).then(function(dataUrl) {
          var img = new Image();
          img.onload = function() {
            var c = document.createElement('canvas');
            c.width = img.naturalWidth; c.height = img.naturalHeight;
            var ctx = c.getContext('2d');
            ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
            ctx.drawImage(img, 0, 0);
            resolve(c);
          };
          img.onerror = function() { reject(new Error('Failed to load Plotly image')); };
          img.src = dataUrl;
        }).catch(reject);
        return;
      }
    }

    // Route 3: Multi-Plotly (tabTF may have multiple sub-plots in multi mode)
    if (tabId === 'tabTF') {
      var tfContainer = document.getElementById('plotTF');
      var subPlots = tfContainer ? tfContainer.querySelectorAll('.js-plotly-plot') : [];
      if (subPlots.length > 0) {
        var promises = [];
        // GPT13-P2.1 (round-15 GPT-5.5 audit, 2026-05-08) — resolve
        // Plotly safely on the multi-plot export path too.
        var _Pmul = (typeof _resolvePlotlyLib === 'function') ? _resolvePlotlyLib()
                  : (typeof PlotlyLib !== 'undefined' && PlotlyLib) ? PlotlyLib
                  : (typeof Plotly !== 'undefined' && Plotly) ? Plotly
                  : null;
        subPlots.forEach(function(sp) {
          if (sp.data && _Pmul && _Pmul.toImage) promises.push(_Pmul.toImage(sp, { format: 'png', width: 1400, height: 700, scale: 2 }));
        });
        Promise.all(promises).then(function(dataUrls) {
          var imgs = [];
          var loadPromises = dataUrls.map(function(url) {
            return new Promise(function(res) {
              var im = new Image();
              im.onload = function() { imgs.push(im); res(); };
              im.onerror = function() { res(); };
              im.src = url;
            });
          });
          Promise.all(loadPromises).then(function() {
            if (imgs.length === 0) { reject(new Error('No plots captured')); return; }
            var totalH = 0, maxW = 0;
            imgs.forEach(function(im) { totalH += im.naturalHeight; if (im.naturalWidth > maxW) maxW = im.naturalWidth; });
            var c = document.createElement('canvas');
            c.width = maxW; c.height = totalH;
            var ctx = c.getContext('2d');
            ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
            var yOff = 0;
            imgs.forEach(function(im) { ctx.drawImage(im, 0, yOff); yOff += im.naturalHeight; });
            resolve(c);
          });
        }).catch(reject);
        return;
      }
    }

    // Route 4: HTML content — render via off-screen clone + html2pdf's internal html2canvas
    // html2pdf v0.10.1 bundles html2canvas but doesn't always expose it globally.
    // We use html2pdf's .outputImg() pipeline to get a canvas.
    var el = document.getElementById(tabId);
    if (!el) { reject(new Error('Tab not found')); return; }
    try {
      html2pdfLib().set({
        html2canvas: { scale: 2, useCORS: true, backgroundColor: '#ffffff', logging: false },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'landscape' }
      }).from(el).toCanvas().then(function(canvas) {
        resolve(canvas);
      }).catch(reject);
    } catch (e) { reject(e); }
  });
}

/** Download a blob as a file */
function _downloadBlob(blob, filename) {
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(function() { URL.revokeObjectURL(a.href); }, 5000);
}

function exportTabPNG(tabId) {
  var name = _tabExportNames[tabId] || tabId;
  notifyInfo('Capturing ' + name + '…');
  _captureTabAsCanvas(tabId).then(function(canvas) {
    canvas.toBlob(function(blob) {
      if (!blob) { notifyError('PNG export failed — empty image'); return; }
      _downloadBlob(blob, 'AIOLSci_' + name + '_' + new Date().toISOString().slice(0, 10) + '.png');
      notifyInfo('PNG saved.');
    }, 'image/png');
  }).catch(function(err) { notifyError('PNG export failed: ' + err.message); });
}

function exportTabPDF(tabId) {
  var name = _tabExportNames[tabId] || tabId;
  notifyInfo('Generating PDF…');
  _captureTabAsCanvas(tabId).then(function(canvas) {
    // Convert canvas to PDF via html2pdf's jsPDF
    var imgData = canvas.toDataURL('image/jpeg', 0.95);
    var pxW = canvas.width, pxH = canvas.height;
    // A4 landscape: 297×210 mm, with margins
    var pageW = 287, pageH = 200;
    var ratio = Math.min(pageW / pxW, pageH / pxH);
    var imgW = pxW * ratio, imgH = pxH * ratio;
    var jsPDF = html2pdfLib().opt.jsPDF;
    // Use html2pdf to create a clean PDF
    try {
      html2pdfLib().set({
        margin: [5, 5, 5, 5],
        filename: 'AIOLSci_' + name + '_' + new Date().toISOString().slice(0, 10) + '.pdf',
        image: { type: 'jpeg', quality: 0.95 },
        html2canvas: { scale: 2, useCORS: true, backgroundColor: '#ffffff' },
        jsPDF: { unit: 'mm', format: 'a4', orientation: pxW > pxH ? 'landscape' : 'portrait' },
        pagebreak: { mode: ['avoid-all'] }
      }).from(canvas).save().then(function() {
        notifyInfo('PDF saved.');
      });
    } catch (e) { notifyError('PDF export failed: ' + e.message); }
  }).catch(function(err) { notifyError('PDF export failed: ' + err.message); });
}

function exportTabClipboard(tabId) {
  var name = _tabExportNames[tabId] || tabId;
  notifyInfo('Copying ' + name + ' to clipboard…');
  _captureTabAsCanvas(tabId).then(function(canvas) {
    canvas.toBlob(function(blob) {
      if (!blob) { notifyError('Clipboard copy failed — empty image'); return; }
      try {
        navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]).then(function() {
          notifyInfo('Image copied to clipboard ✓');
        }).catch(function(err) { notifyError('Clipboard write failed: ' + err.message); });
      } catch (e) {
        notifyError('Clipboard API not available in this browser.');
      }
    }, 'image/png');
  }).catch(function(err) { notifyError('Capture failed: ' + err.message); });
}

// ════════════════════════════════════════════════════════════════════
//  REPORT SUB-FUNCTIONS  (extracted from generateReport)
// ════════════════════════════════════════════════════════════════════

/** Qualify contrast level from Strehl ratio */
function reportStrehlWord(s) {
  if (!Number.isFinite(s)) return 'undetermined';
  if (s >= 0.80) return 'excellent';
  if (s >= 0.50) return 'good';
  if (s >= 0.20) return 'moderate';
  if (s >= 0.05) return 'reduced';
  return 'markedly reduced';
}
/** Qualify halo level */
function reportHaloWord(h) {
  if (!Number.isFinite(h) || h < 0.02) return '';
  if (h < 0.10) return 'minimal';
  if (h < 0.25) return 'moderate';
  return 'notable';
}

/** Group results array by implant → { implants, implantOrder } */
function groupResultsByImplant(results) {
  var implants = {};
  var implantOrder = [];
  for (var i = 0; i < results.length; i++) {
    var r = results[i];
    var key = r.implantId || 'single';
    if (!implants[key]) {
      implants[key] = { name: r.implantName || 'Implant', color: r.implantColor || '#0f3460', results: [] };
      implantOrder.push(key);
    }
    implants[key].results.push(r);
  }
  return { implants: implants, implantOrder: implantOrder };
}

/** Build VA/DOF/metrics HTML block for a given through-focus dataset */
function buildReportMetricsBlock(tf, bestIdx, pupil, blockId, sectionLabel) {
  var bhtml = '';
  if (!tf || tf.length === 0) return bhtml;

  var bestRow = tf[bestIdx || 0];
  var farRow = extractMetricsAtVergence(tf, 0);
  var interRow = extractMetricsAtVergence(tf, -1.5);
  var nearRow = extractMetricsAtVergence(tf, -2.5);

  var vaFar = predictVAfromMTFa(farRow ? farRow.mtfa : NaN);
  var vaInter = predictVAfromMTFa(interRow ? interRow.mtfa : NaN);
  var vaNear = predictVAfromMTFa(nearRow ? nearRow.mtfa : NaN);

  var dofStrict = computeDOF(tf, 'mtf50', 0.10);

  if (sectionLabel) {
    bhtml += '<div style="font-weight:600;color:#333;font-size:0.92em;margin-bottom:8px;border-bottom:1px solid #eee;padding-bottom:4px;">' + sectionLabel + '</div>';
  }

  bhtml += '<table style="width:100%;border-collapse:collapse;font-size:0.84em;margin-bottom:10px;">';
  bhtml += '<thead><tr style="background:#f0f2f6;">';
  bhtml += '<th style="padding:6px 8px;text-align:left;font-weight:600;border-bottom:2px solid #ccc;">Distance</th>';
  bhtml += '<th style="padding:6px 8px;text-align:center;font-weight:600;border-bottom:2px solid #ccc;">Vergence</th>';
  bhtml += '<th style="padding:6px 8px;text-align:center;font-weight:600;border-bottom:2px solid #ccc;">MTFa</th>';
  bhtml += '<th style="padding:6px 8px;text-align:center;font-weight:600;border-bottom:2px solid #ccc;">VSOTF</th>';
  bhtml += '<th style="padding:6px 8px;text-align:center;font-weight:600;border-bottom:2px solid #ccc;">Est. VA (MTFa, logMAR)</th>';
  bhtml += '<th style="padding:6px 8px;text-align:center;font-weight:600;border-bottom:2px solid #ccc;">Est. VA (MTFa, Snellen)</th>';
  bhtml += '<th style="padding:6px 8px;text-align:center;font-weight:600;border-bottom:2px solid #ccc;">Strehl</th>';
  bhtml += '<th style="padding:6px 8px;text-align:center;font-weight:600;border-bottom:2px solid #ccc;">MTF@50</th>';
  bhtml += '<th style="padding:6px 8px;text-align:center;font-weight:600;border-bottom:2px solid #ccc;">Halo</th>';
  bhtml += '</tr></thead><tbody>';

  var vRows = [
    { label: 'Far (0 D)', row: farRow, va: vaFar },
    { label: 'Intermediate (-1.5 D)', row: interRow, va: vaInter },
    { label: 'Near (-2.5 D)', row: nearRow, va: vaNear }
  ];
  for (var vi = 0; vi < vRows.length; vi++) {
    var vr = vRows[vi];
    var row = vr.row;
    bhtml += '<tr style="border-bottom:1px solid #eee;">';
    bhtml += '<td style="padding:5px 8px;font-weight:500;">' + vr.label + '</td>';
    bhtml += '<td style="padding:5px 8px;text-align:center;">' + (row ? row.vergence.toFixed(2) : '—') + ' D</td>';
    bhtml += '<td style="padding:5px 8px;text-align:center;font-weight:600;">' + (row && Number.isFinite(row.mtfa) ? row.mtfa.toFixed(3) : '—') + '</td>';
    bhtml += '<td style="padding:5px 8px;text-align:center;">' + (row && Number.isFinite(row.vsotf) ? row.vsotf.toFixed(3) : '—') + '</td>';
    bhtml += '<td style="padding:5px 8px;text-align:center;font-weight:600;color:#0f3460;">' + (Number.isFinite(vr.va.logMAR) ? vr.va.logMAR.toFixed(2) : '—') + '</td>';
    bhtml += '<td style="padding:5px 8px;text-align:center;font-weight:600;color:#0f3460;">' + vr.va.snellen + '</td>';
    bhtml += '<td style="padding:5px 8px;text-align:center;">' + (row && Number.isFinite(row.strehl) ? row.strehl.toFixed(3) : '—') + '</td>';
    bhtml += '<td style="padding:5px 8px;text-align:center;">' + (row && Number.isFinite(row.mtf50) ? row.mtf50.toFixed(3) : '—') + '</td>';
    bhtml += '<td style="padding:5px 8px;text-align:center;">' + (row && Number.isFinite(row.halo) ? row.halo.toFixed(2) : '—') + '</td>';
    bhtml += '</tr>';
  }
  bhtml += '</tbody></table>';

  bhtml += '<div style="font-size:0.84em;margin-bottom:8px;">';
  bhtml += '<div style="display:inline-block;background:#e3f2fd;border-radius:6px;padding:8px 14px;">';
  bhtml += '<div style="font-weight:600;color:#1565c0;font-size:0.85em;">Estimated DOF <span style="font-weight:400;color:#888;font-size:0.9em;">(MTF@50 ≥ 0.10)</span></div>';
  bhtml += '<div style="font-size:1.3em;font-weight:700;color:#0d47a1;">' + (Number.isFinite(dofStrict.dof) ? dofStrict.dof.toFixed(2) : '—') + ' D</div>';
  if (Number.isFinite(dofStrict.rangeMin)) bhtml += '<div style="font-size:0.8em;color:#555;">Range: ' + dofStrict.rangeMax.toFixed(2) + ' to ' + dofStrict.rangeMin.toFixed(2) + ' D</div>';
  bhtml += '</div>';
  bhtml += '</div>';

  bhtml += '<div style="font-size:0.82em;color:#555;margin-bottom:4px;">';
  bhtml += 'Best focus: <strong>' + (bestRow ? bestRow.vergence.toFixed(2) : '—') + ' D</strong>';
  bhtml += ' | Peak Strehl: <strong>' + (bestRow ? bestRow.strehl.toFixed(3) : '—') + '</strong>';
  bhtml += ' | Peak VSOTF: <strong>' + (bestRow && Number.isFinite(bestRow.vsotf) ? bestRow.vsotf.toFixed(3) : '—') + '</strong>';
  bhtml += ' | Peak MTF@100: <strong>' + (bestRow && Number.isFinite(bestRow.mtf100) ? bestRow.mtf100.toFixed(3) : '—') + '</strong>';
  bhtml += '</div>';

  if (blockId) bhtml += '<div id="' + blockId + '" style="margin-top:8px;"></div>';

  return bhtml;
}

/** Report header + simulation parameters table */
function buildReportHeader(cfg, implantOrder, isMulti) {
  var html = '';
  html += '<div style="text-align:center;border-bottom:3px solid #0f3460;padding-bottom:16px;margin-bottom:24px;">';
  html += '<div style="font-size:1.4em;font-weight:700;color:#0f3460;letter-spacing:1px;">GATINEL REPORT</div>';
  html += '<div style="font-size:0.9em;color:#666;margin-top:4px;">AIOLsci — Advanced IOL Simulation & Clinical Intelligence</div>';
  html += '<div style="font-size:0.8em;color:#999;margin-top:4px;">' + new Date().toLocaleDateString('en-GB', {day:'numeric',month:'long',year:'numeric'}) + '</div>';
  html += '</div>';

  html += '<div style="background:#f5f7fa;border-radius:8px;padding:14px 18px;margin-bottom:20px;font-size:0.85em;">';
  html += '<div style="font-weight:600;color:#0f3460;margin-bottom:8px;font-size:1em;">Simulation Parameters</div>';
  html += '<table style="width:100%;border-collapse:collapse;">';
  html += '<tr><td style="padding:2px 8px;color:#555;">Cornea model</td><td style="padding:2px 8px;font-weight:500;">' + (cfg.corneaModel || 'N/A') + '</td>';
  html += '<td style="padding:2px 8px;color:#555;">Wavelength</td><td style="padding:2px 8px;font-weight:500;">' + (cfg.wavelength || 'N/A') + ' nm</td></tr>';
  html += '<tr><td style="padding:2px 8px;color:#555;">Grid</td><td style="padding:2px 8px;font-weight:500;">' + cfg.gridN + ' × ' + cfg.gridN + ' (pad ×' + cfg.padFactor + ')</td>';
  html += '<td style="padding:2px 8px;color:#555;">Implants</td><td style="padding:2px 8px;font-weight:500;">' + implantOrder.length + (isMulti ? ' (comparison)' : ' (single)') + '</td></tr>';
  html += '</table></div>';
  return html;
}

/** Warning banners (toric not enabled, skipped pupils) */
function buildReportWarnings(hasToric, compareAstigChecked) {
  var html = '';

  if (!hasToric && !compareAstigChecked) {
    html += '<div style="background:#fff3e0;border-left:4px solid #e65100;border-radius:4px;padding:10px 14px;margin-bottom:20px;font-size:0.84em;color:#5d4037;line-height:1.5;">';
    html += '<strong style="color:#e65100;">Note:</strong> This report was generated <strong>without toric correction</strong> of corneal astigmatism. ';
    html += 'If the cornea presents significant astigmatism, the reported metrics (especially distance VA and Strehl) may underestimate the true potential of the IOL. ';
    html += 'For a more representative assessment, consider re-running the simulation with the <em>"Compare with toric correction"</em> option enabled in the Astigmatism panel.';
    html += '</div>';
  }

  var _sp = APP.uiState.skippedPupils;
  if (_sp && _sp.length > 0) {
    var skippedByImplant = {};
    for (var si = 0; si < _sp.length; si++) {
      var sk = _sp[si];
      var key = sk.implant || 'Implant';
      if (!skippedByImplant[key]) skippedByImplant[key] = [];
      skippedByImplant[key].push(sk.pupil.toFixed(1) + ' mm (' + (sk.reason === 'implant' ? 'IOL map too small' : 'corneal data unavailable') + ')');
    }
    html += '<div style="background:#fff8e1;border-left:4px solid #f9a825;border-radius:4px;padding:10px 14px;margin-bottom:20px;font-size:0.82em;color:#5d4037;line-height:1.5;">';
    html += '<strong style="color:#f9a825;">Skipped pupil diameters:</strong> ';
    html += 'The following pupil sizes could not be computed because the requested diameter exceeds the available data coverage. ';
    html += 'This typically occurs when the IOL wavefront map or the corneal elevation data does not extend far enough to cover larger pupils.';
    for (var imp in skippedByImplant) {
      html += '<br><span style="color:#333;">' + imp + ':</span> ' + skippedByImplant[imp].join(', ');
    }
    html += '</div>';
  }
  return html;
}

/** Clinical Summary prose — per-implant VA, contrast, photic, DOF, toric gain */
function buildReportClinicalSummary(implantOrder, implants) {
  var html = '';
  html += '<div style="border-top:2px solid #0f3460;margin-top:24px;padding-top:16px;">';
  html += '<div style="font-size:1.1em;font-weight:700;color:#0f3460;margin-bottom:12px;">Clinical Summary</div>';
  html += '<div style="font-size:0.85em;color:#333;line-height:1.75;">';

  for (var cs_ii = 0; cs_ii < implantOrder.length; cs_ii++) {
    var csKey = implantOrder[cs_ii];
    var csImp = implants[csKey];

    for (var cs_pi = 0; cs_pi < csImp.results.length; cs_pi++) {
      var csR = csImp.results[cs_pi];
      var csPupil = csR.pupil;
      var csTf = csR.tfRows;
      var csToric = csR.toric;
      var csHasToric = csToric && csToric.tfRows && csToric.tfRows.length > 0;

      var csPrimTf = csHasToric ? csToric.tfRows : csTf;
      var csFar = extractMetricsAtVergence(csPrimTf, 0);
      var csInter = extractMetricsAtVergence(csPrimTf, -1.5);
      var csNear = extractMetricsAtVergence(csPrimTf, -2.5);
      var csVaFar = predictVAfromMTFa(csFar ? csFar.mtfa : NaN);
      var csVaInter = predictVAfromMTFa(csInter ? csInter.mtfa : NaN);
      var csVaNear = predictVAfromMTFa(csNear ? csNear.mtfa : NaN);
      var csDof = computeDOF(csPrimTf, 'mtf50', 0.10);

      html += '<p style="margin:0 0 4px 0;font-weight:600;color:#0f3460;">' + csImp.name + ' — pupil ' + csPupil.toFixed(1) + ' mm' + (csHasToric ? ' (with toric correction)' : '') + '</p>';

      // Visual Acuity
      html += '<p style="margin:0 0 6px 0;"><strong>Visual acuity.</strong> ';
      html += 'Estimated distance VA is <strong>' + csVaFar.snellen + '</strong> (logMAR ' + (Number.isFinite(csVaFar.logMAR) ? csVaFar.logMAR.toFixed(2) : '—') + ')';
      if (csInter && Number.isFinite(csVaInter.logMAR)) html += ', intermediate VA (–1.5 D) is ' + csVaInter.snellen;
      if (csNear && Number.isFinite(csVaNear.logMAR)) html += ', and near VA (–2.5 D) is ' + csVaNear.snellen;
      html += '.</p>';

      // Contrast quality
      html += '<p style="margin:0 0 6px 0;"><strong>Retinal contrast.</strong> ';
      if (csFar && Number.isFinite(csFar.strehl)) {
        var sW = reportStrehlWord(csFar.strehl);
        html += 'Distance contrast quality is <strong>' + sW + '</strong> (Strehl ' + (csFar.strehl * 100).toFixed(1) + '% of diffraction limit). ';
        html += 'This means the cornea–IOL system transmits ' + (csFar.strehl * 100).toFixed(0) + '% of the theoretically achievable retinal image contrast. ';
      }
      if (csFar && Number.isFinite(csFar.mtf50)) {
        html += 'Fine-detail contrast (MTF at 50 cpd) is ' + csFar.mtf50.toFixed(3);
        if (csFar.mtf50 >= 0.10) html += ', compatible with good high-resolution discrimination.';
        else if (csFar.mtf50 >= 0.03) html += ', indicating mild degradation at high spatial frequencies.';
        else html += ', indicating limited contrast at the finest spatial scale.';
      }
      html += '</p>';

      // Photic phenomena
      if (csFar && Number.isFinite(csFar.halo) && csFar.halo >= 0.02) {
        var hW = reportHaloWord(csFar.halo);
        html += '<p style="margin:0 0 6px 0;"><strong>Photic phenomena.</strong> ';
        html += 'The halo index at distance is ' + csFar.halo.toFixed(2) + ' (' + hW + '). ';
        html += 'This fraction of incident light energy is diffracted outside the central Airy disc, potentially contributing to halos or glare under mesopic/scotopic conditions.</p>';
      }

      // Depth of focus
      html += '<p style="margin:0 0 6px 0;"><strong>Depth of focus.</strong> ';
      if (Number.isFinite(csDof.dof)) {
        html += 'The functional depth of focus (MTF@50 ≥ 0.10) spans <strong>' + csDof.dof.toFixed(2) + ' D</strong>';
        if (Number.isFinite(csDof.rangeMin)) html += ' (from ' + csDof.rangeMax.toFixed(2) + ' to ' + csDof.rangeMin.toFixed(2) + ' D)';
        html += '. ';
        if (csDof.dof >= 3.0) html += 'This extended range suggests effective intermediate and near performance.';
        else if (csDof.dof >= 1.5) html += 'This range is consistent with reasonable intermediate vision.';
        else html += 'This depth of focus is characteristic of a monofocal-type profile.';
      } else {
        html += 'No measurable depth of focus above the 0.10 MTF@50 threshold was obtained.';
      }
      html += '</p>';

      // Toric gain
      if (csHasToric) {
        var csBaseFar = extractMetricsAtVergence(csTf, 0);
        var csBaseVa = predictVAfromMTFa(csBaseFar ? csBaseFar.mtfa : NaN);
        if (csBaseFar && csFar && Number.isFinite(csBaseVa.logMAR) && Number.isFinite(csVaFar.logMAR)) {
          var csVaGainLines = (csBaseVa.logMAR - csVaFar.logMAR) / 0.1;
          var csStrehlGain = (csFar.strehl && csBaseFar.strehl) ? ((csFar.strehl - csBaseFar.strehl) / csBaseFar.strehl * 100) : NaN;

          html += '<p style="margin:0 0 6px 0;"><strong>Toric correction benefit.</strong> ';
          html += 'Compared to the uncorrected state (' + csBaseVa.snellen + '), toric compensation improves distance VA to ' + csVaFar.snellen;
          html += ', a gain of approximately <strong>' + (csVaGainLines > 0 ? '+' : '') + csVaGainLines.toFixed(1) + ' VA lines</strong>. ';
          if (Number.isFinite(csStrehlGain)) {
            html += 'Retinal contrast improves by ' + (csStrehlGain > 0 ? '+' : '') + csStrehlGain.toFixed(0) + '% (Strehl from ' + csBaseFar.strehl.toFixed(3) + ' to ' + csFar.strehl.toFixed(3) + '). ';
            if (csStrehlGain > 50) html += 'This substantial contrast gain translates to noticeably sharper retinal imagery.';
            else if (csStrehlGain > 15) html += 'This contrast improvement is clinically meaningful.';
            else html += 'The contrast gain, while modest, contributes to overall optical quality.';
          }
          html += '</p>';
        }
      }

      html += '<hr style="border:none;border-top:1px solid #e0e0e0;margin:10px 0;">';
    }
  }

  html += '</div>';
  html += '</div>';
  return html;
}

/** Toric Benefit Analysis section (from dedicated toricBenefitStore) */
function buildReportToricBenefit() {
  var tbStore = APP.appState.toricBenefit;
  if (!tbStore) return '';
  var html = '';

  html += '<div style="border-top:2px solid #0f3460;margin-top:24px;padding-top:16px;">';
  html += '<div style="font-size:1.05em;font-weight:700;color:#0f3460;margin-bottom:8px;">Toric Benefit Analysis</div>';
  html += '<div style="font-size:0.85em;color:#333;line-height:1.75;">';

  html += '<p style="margin:0 0 6px 0;">Corneal astigmatism of <strong>' + tbStore.astigCylD.toFixed(2) + ' D</strong>';
  if (Number.isFinite(tbStore.steepAxisDeg)) html += ' (steep meridian at ' + tbStore.steepAxisDeg.toFixed(0) + '\u00b0)';
  html += ' was evaluated with ' + (tbStore.correctionFrac * 100).toFixed(0) + '% toric cylinder correction';
  if (tbStore.axisMisalign > 0) html += ' and ' + tbStore.axisMisalign.toFixed(1) + '\u00b0 axis misalignment';
  html += ' (' + tbStore.implantName + ', pupil ' + tbStore.pupilDiam.toFixed(1) + ' mm).</p>';

  var tbLinesGained = tbStore.linesGained;
  var tbLgColor = tbLinesGained >= 1.0 ? '#10b981' : tbLinesGained >= 0.5 ? '#d97706' : '#555';
  html += '<p style="margin:0 0 6px 0;"><strong>Visual acuity.</strong> ';
  html += 'Estimated distance VA improves from ' + tbStore.vaBase.snellen + ' to <strong>' + tbStore.vaToric.snellen + '</strong>, ';
  html += 'a gain of <span style="font-weight:600;color:' + tbLgColor + ';">' + (tbLinesGained >= 0 ? '+' : '') + tbLinesGained.toFixed(1) + ' VA lines</span>. ';
  if (tbLinesGained >= 2) html += 'This is a clinically significant improvement in resolving power.';
  else if (tbLinesGained >= 1) html += 'This gain is clearly perceptible and clinically relevant.';
  else if (tbLinesGained >= 0.5) html += 'This represents a moderate but meaningful improvement.';
  else html += 'The VA change is relatively modest in this configuration.';
  html += '</p>';

  html += '<p style="margin:0 0 6px 0;"><strong>Retinal contrast.</strong> ';
  html += 'The Strehl ratio (retinal contrast efficiency) changes from ' + (tbStore.strehlBase * 100).toFixed(1) + '% to <strong>' + (tbStore.strehlToric * 100).toFixed(1) + '%</strong> of the diffraction limit';
  html += ' (' + (tbStore.strehlGainPct > 0 ? '+' : '') + tbStore.strehlGainPct.toFixed(0) + '% relative gain). ';
  if (tbStore.strehlGainPct > 50) html += 'This substantial contrast enhancement means a markedly sharper retinal image with better edge definition.';
  else if (tbStore.strehlGainPct > 15) html += 'This meaningful contrast improvement should be perceptible in everyday visual tasks.';
  else html += 'The contrast change is modest.';
  html += '</p>';

  var tbDofDiff = tbStore.dof50_toric - tbStore.dof50_base;
  html += '<p style="margin:0 0 6px 0;"><strong>Depth of focus.</strong> ';
  html += 'DOF at 50% MTF threshold is ' + tbStore.dof50_base.toFixed(2) + ' D uncorrected and ' + tbStore.dof50_toric.toFixed(2) + ' D with toric correction';
  if (Math.abs(tbDofDiff) >= 0.05) {
    html += ' (' + (tbDofDiff >= 0 ? '+' : '') + tbDofDiff.toFixed(2) + ' D). ';
    if (tbDofDiff < -0.20) html += 'The depth of focus is somewhat reduced by the toric correction, as the regularized wavefront narrows the through-focus envelope.';
    else html += 'The depth of focus remains stable after toric correction.';
  } else { html += '. The depth of focus is essentially unchanged.'; }
  html += '</p>';

  html += '</div>';
  html += '</div>';
  return html;
}

/** HOA Impact Analysis section (from dedicated hoaImpactStore) */
function buildReportHOAImpact() {
  var hoaStore = APP.appState.hoaImpact;
  if (!hoaStore) return '';
  var html = '';

  html += '<div style="border-top:2px solid #0f3460;margin-top:24px;padding-top:16px;">';
  html += '<div style="font-size:1.05em;font-weight:700;color:#0f3460;margin-bottom:8px;">Higher-Order Aberration Impact</div>';
  html += '<div style="font-size:0.85em;color:#333;line-height:1.75;">';

  html += '<p style="margin:0 0 6px 0;">The optical cost of the selected higher-order aberrations (' + hoaStore.modeLabels + ') was evaluated for ' + hoaStore.implantName + ' at a pupil of ' + hoaStore.pupilDiam.toFixed(1) + ' mm.</p>';

  var hoaLL = Math.abs(hoaStore.linesLost);
  var hoaCColor = hoaLL >= 1.0 ? '#ef4444' : hoaLL >= 0.5 ? '#d97706' : '#555';
  html += '<p style="margin:0 0 6px 0;"><strong>Visual acuity cost.</strong> ';
  html += 'With the selected HOA present, estimated distance VA is ' + hoaStore.vaBase.snellen + '. ';
  html += 'Without them (ideal correction), VA would improve to ' + hoaStore.vaRemoved.snellen + '. ';
  html += 'These aberrations therefore account for a loss of <span style="font-weight:600;color:' + hoaCColor + ';">' + hoaLL.toFixed(1) + ' VA line' + (hoaLL !== 1 ? 's' : '') + '</span>. ';
  if (hoaLL >= 1.5) html += 'This is a substantial penalty; targeted HOA management (e.g., wavefront-guided or -optimized IOL) would yield meaningful visual benefit.';
  else if (hoaLL >= 0.5) html += 'This moderate impact suggests the aberrations have a measurable, though not dominant, effect on visual performance.';
  else html += 'The impact is clinically minor.';
  html += '</p>';

  html += '<p style="margin:0 0 6px 0;"><strong>Contrast degradation.</strong> ';
  html += 'The Strehl ratio drops from ' + (hoaStore.strehlRemoved * 100).toFixed(1) + '% (HOA-free) to ' + (hoaStore.strehlBase * 100).toFixed(1) + '% ';
  html += '(\u2212' + hoaStore.strehlLossPct.toFixed(0) + '% relative). ';
  if (hoaStore.strehlLossPct > 40) html += 'This major contrast loss indicates that the HOA substantially blur the retinal image, reducing edge sharpness and fine-detail discrimination.';
  else if (hoaStore.strehlLossPct > 15) html += 'This contrast reduction is perceptible and may affect performance in demanding visual conditions (low contrast, mesopic lighting).';
  else html += 'The contrast effect is limited and unlikely to be clinically perceptible for most patients.';
  html += '</p>';

  var hoaDofDiff = hoaStore.dof50_base - hoaStore.dof50_removed;
  if (Math.abs(hoaDofDiff) >= 0.05) {
    html += '<p style="margin:0 0 6px 0;"><strong>Depth of focus effect.</strong> ';
    html += 'DOF is ' + hoaStore.dof50_base.toFixed(2) + ' D with HOA and ' + hoaStore.dof50_removed.toFixed(2) + ' D without (' + (hoaDofDiff >= 0 ? '+' : '') + hoaDofDiff.toFixed(2) + ' D). ';
    if (hoaDofDiff > 0.15) html += 'Interestingly, the HOA extend the depth of focus, which may provide some compensatory benefit for intermediate vision despite the contrast cost.';
    else if (hoaDofDiff < -0.15) html += 'Removing the HOA also broadens the useful depth of focus.';
    html += '</p>';
  }

  html += '<p style="margin:0;"><strong>Overall assessment:</strong> the optical impact of these aberrations is rated as <strong>' + hoaStore.impactLevel + '</strong>.</p>';

  html += '</div>';
  html += '</div>';
  return html;
}

/** IOL Positional Tolerance section (from dedicated iolPoseAnalysisStore) */
function buildReportIOLPose() {
  var poseStore = APP.appState.iolPoseAnalysis;
  if (!poseStore || !poseStore.rows || poseStore.rows.length <= 1 || !poseStore.summary) return '';
  var html = '';

  var ps = poseStore.summary;
  var pNom = poseStore.nominal;
  var pWorst = poseStore.worst;
  var nPoses = poseStore.rows.length;
  var mcRows = poseStore.rows.filter(function(r) { return r._tag === 'mc'; });

  html += '<div style="border-top:2px solid #0f3460;margin-top:24px;padding-top:16px;">';
  html += '<div style="font-size:1.05em;font-weight:700;color:#0f3460;margin-bottom:8px;">IOL Positional Tolerance</div>';
  html += '<div style="font-size:0.85em;color:#333;line-height:1.75;">';

  html += '<p style="margin:0 0 6px 0;">' + nPoses + ' decentration/tilt combinations were tested for ' + poseStore.implantName + ' at a pupil of ' + poseStore.pupilDiam.toFixed(1) + ' mm';
  if (poseStore.syntheticToric && poseStore.syntheticToric.enabled) html += ' (synthetic toric mode)';
  html += '.</p>';

  var baselineName = poseStore.physiologicEnabled ? 'Physiological baseline' : 'Nominal position';
  var baselineShort = poseStore.physiologicEnabled ? 'physiological baseline' : 'nominal position';
  var baselineLead = poseStore.physiologicEnabled
    ? 'At the physiological baseline pose, retinal contrast quality is '
    : 'At ideal centration, retinal contrast quality is ';
  var baselineStrehlLabel = poseStore.physiologicEnabled ? 'baseline Strehl' : 'nominal Strehl';

  if (pNom) {
    html += '<p style="margin:0 0 6px 0;"><strong>' + baselineName + '.</strong> ';
    html += baselineLead + reportStrehlWord(pNom.strehl) + ' (Strehl ' + (pNom.strehl * 100).toFixed(1) + '%), ';
    html += 'with a fine-detail contrast (MTF@50) of ' + pNom.mtf50.toFixed(3) + '.';
    if (poseStore.physiologicEnabled && poseStore.basePose) {
      html += ' Reference pose: ' + formatPoseShort(poseStore.basePose) + '.';
    }
    html += '</p>';
  }

  if (pWorst && pNom) {
    html += '<p style="margin:0 0 6px 0;"><strong>Worst-case pose</strong> (' + formatPoseShort(pWorst) + '): ';
    html += 'contrast drops to ' + reportStrehlWord(pWorst.strehl) + ' (Strehl ' + (pWorst.strehl * 100).toFixed(1) + '%), MTF@50 = ' + pWorst.mtf50.toFixed(3) + '.';

    if (Number.isFinite(pNom.mtfa) && Number.isFinite(pWorst.mtfa) && pNom.mtfa > 1e-6 && pWorst.mtfa > 1e-6) {
      var pVaLoss = -0.63 * Math.log(pWorst.mtfa / pNom.mtfa) / 0.1;
      var pVaColor = pVaLoss < 0.5 ? '#10b981' : pVaLoss < 1.5 ? '#d97706' : '#ef4444';
      html += ' This corresponds to an estimated loss of <span style="font-weight:600;color:' + pVaColor + ';">' + pVaLoss.toFixed(1) + ' VA line' + (Math.abs(pVaLoss) !== 1 ? 's' : '') + '</span> versus the ' + baselineShort + '.';
    }
    html += '</p>';
  }

  if (ps.strehl && pNom && Number.isFinite(ps.strehl.p10) && Number.isFinite(pNom.strehl)) {
    var sP10Drop = (pNom.strehl - ps.strehl.p10) / pNom.strehl;
    html += '<p style="margin:0 0 6px 0;"><strong>Positional tolerance.</strong> ';
    if (sP10Drop < 0.10) {
      html += 'Across the tested tilt and decentration range, the optical quality remains stable. 90% of poses preserve a contrast level within 10% of the ' + baselineStrehlLabel + '. ';
      html += 'The IOL demonstrates <strong>good tolerance</strong> to reasonable positional variations; ';
      html += 'clinically relevant decentrations and tilts are unlikely to cause significant visual loss.';
    } else if (sP10Drop < 0.25) {
      html += 'The IOL shows <strong>moderate sensitivity</strong> to positioning. The 10th-percentile Strehl is ' + (ps.strehl.p10 * 100).toFixed(1) + '% (median ' + (ps.strehl.p50 * 100).toFixed(1) + '%). ';
      html += 'Careful centration and tilt control are beneficial but minor misalignments remain acceptable.';
    } else {
      html += 'The IOL shows <strong>notable sensitivity</strong> to positioning. The 10th-percentile Strehl drops to ' + (ps.strehl.p10 * 100).toFixed(1) + '% (median ' + (ps.strehl.p50 * 100).toFixed(1) + '%). ';
      html += 'Precise centration and tilt control are important to preserve the intended optical performance.';
    }
    html += '</p>';
  }

  if (mcRows.length > 10) {
    var mcMtfa = mcRows.map(function(r) { return r.mtfa; }).filter(Number.isFinite).sort(function(a,b) { return a-b; });
    var mcP10 = percentile(mcMtfa, 0.10);
    var mcP50 = percentile(mcMtfa, 0.50);
    html += '<p style="margin:0;">A Monte Carlo simulation (' + mcRows.length + ' random poses) confirms these findings: median global contrast (MTFa) is ' + mcP50.toFixed(4) + ', with a 10th-percentile value of ' + mcP10.toFixed(4) + '.</p>';
  }

  html += '</div>';
  html += '</div>';
  return html;
}

/** Detailed Optical Metrics tables — per implant */
function buildReportDetailedMetrics(implantOrder, implants) {
  var html = '';
  html += '<div style="border-top:3px solid #0f3460;margin-top:30px;padding-top:16px;">';
  html += '<div style="font-size:1.1em;font-weight:700;color:#0f3460;margin-bottom:12px;">Detailed Optical Metrics</div>';
  html += '</div>';

  for (var ii = 0; ii < implantOrder.length; ii++) {
    var impKey = implantOrder[ii];
    var imp = implants[impKey];

    html += '<div style="border-left:6px solid ' + imp.color + ';padding:12px 16px;margin-bottom:20px;background:#fff;border-radius:0 8px 8px 0;box-shadow:0 1px 4px rgba(0,0,0,0.06);">';
    html += '<div style="font-size:1.1em;font-weight:700;color:' + imp.color + ';margin-bottom:12px;">' + imp.name + '</div>';

    for (var pi = 0; pi < imp.results.length; pi++) {
      var res = imp.results[pi];
      var pupil = res.pupil;
      var resToric = res.toric;
      var hasToric_r = resToric && resToric.tfRows && resToric.tfRows.length > 0;

      html += '<div style="margin-bottom:16px;">';

      if (hasToric_r) {
        html += buildReportMetricsBlock(
          resToric.tfRows, resToric.bestIdx, pupil,
          'reportTF_' + impKey + '_' + pi,
          'Pupil: ' + pupil.toFixed(1) + ' mm' + ((typeof window!=='undefined'&&window.AIOLsciPupilAnnotation)?(window.AIOLsciPupilAnnotation.annotateText(pupil,{result:(typeof resToric!=='undefined'&&resToric)||res})||''):'') + ' — with toric compensation'
        );
      } else {
        html += buildReportMetricsBlock(
          res.tfRows, res.bestIdx, pupil,
          'reportTF_' + impKey + '_' + pi,
          'Pupil: ' + pupil.toFixed(1) + ' mm' + ((typeof window!=='undefined'&&window.AIOLsciPupilAnnotation)?(window.AIOLsciPupilAnnotation.annotateText(pupil,{result:(typeof resToric!=='undefined'&&resToric)||res})||''):'')
        );
      }

      html += '</div>';
    }
    html += '</div>';
  }
  return html;
}

/** Additional Correction Analysis (HOA / Perfect cornea comparison) */
function buildReportExtraCorrections(results, implantOrder, implants) {
  var hasExtraCorrections = results.some(function(r) { return r.hoa || r.perfect; });
  if (!hasExtraCorrections) return '';
  var html = '';

  html += '<div style="border-top:2px solid #0f3460;margin-top:24px;padding-top:16px;">';
  html += '<div style="font-size:1.05em;font-weight:700;color:#0f3460;margin-bottom:12px;">Additional Correction Analysis</div>';

  for (var ii2 = 0; ii2 < implantOrder.length; ii2++) {
    var impKey2 = implantOrder[ii2];
    var imp2 = implants[impKey2];

    for (var pi2 = 0; pi2 < imp2.results.length; pi2++) {
      var res2 = imp2.results[pi2];
      if (!res2.hoa && !res2.perfect) continue;

      html += '<div style="margin-bottom:16px;padding:10px 14px;background:#fafafa;border-radius:6px;">';
      html += '<div style="font-weight:600;color:#333;font-size:0.9em;margin-bottom:8px;">' + imp2.name + ' — ' + res2.pupil.toFixed(1) + ' mm</div>';

      html += '<table style="width:100%;border-collapse:collapse;font-size:0.82em;">';
      html += '<thead><tr style="background:#f0f2f6;">';
      html += '<th style="padding:5px 8px;text-align:left;">Condition</th>';
      html += '<th style="padding:5px 8px;text-align:center;">MTFa (far)</th>';
      html += '<th style="padding:5px 8px;text-align:center;">Est. VA far</th>';
      html += '<th style="padding:5px 8px;text-align:center;">DOF (0.05)</th>';
      html += '<th style="padding:5px 8px;text-align:center;">Peak Strehl</th>';
      html += '</tr></thead><tbody>';

      var modes = [];
      var tfRef = (res2.toric && res2.toric.tfRows) ? res2.toric : res2;
      modes.push({ label: tfRef === res2 ? 'Base' : 'Toric corrected', tf: tfRef.tfRows, idx: tfRef.bestIdx });
      if (res2.hoa) modes.push({ label: 'Toric + HOA corrected', tf: res2.hoa.tfRows, idx: res2.hoa.bestIdx });
      if (res2.perfect) modes.push({ label: 'Perfect cornea (ISO SA)', tf: res2.perfect.tfRows, idx: res2.perfect.bestIdx });

      for (var mi = 0; mi < modes.length; mi++) {
        var mode = modes[mi];
        var mFar = extractMetricsAtVergence(mode.tf, 0);
        var mVa = predictVAfromMTFa(mFar ? mFar.mtfa : NaN);
        var mDof = computeDOF(mode.tf, 'mtf50', 0.05);
        var mBest = mode.tf[mode.idx || 0];
        var bg = mi === 0 ? '' : 'background:#e8f5e9;';
        html += '<tr style="border-bottom:1px solid #eee;' + bg + '">';
        html += '<td style="padding:5px 8px;font-weight:500;">' + mode.label + '</td>';
        html += '<td style="padding:5px 8px;text-align:center;">' + (mFar && Number.isFinite(mFar.mtfa) ? mFar.mtfa.toFixed(3) : '—') + '</td>';
        html += '<td style="padding:5px 8px;text-align:center;font-weight:600;">' + mVa.snellen + '</td>';
        html += '<td style="padding:5px 8px;text-align:center;">' + (Number.isFinite(mDof.dof) ? mDof.dof.toFixed(2) + ' D' : '—') + '</td>';
        html += '<td style="padding:5px 8px;text-align:center;">' + (mBest ? mBest.strehl.toFixed(3) : '—') + '</td>';
        html += '</tr>';
      }
      html += '</tbody></table></div>';
    }
  }
  html += '</div>';
  return html;
}

/** Disclaimer + footer */
function buildReportDisclaimer() {
  var html = '';
  html += '<div style="margin-top:30px;padding:12px 16px;background:#f5f5f5;border-radius:6px;font-size:0.72em;color:#888;line-height:1.6;border:1px solid #e0e0e0;">';
  html += '<strong>Disclaimer</strong> — Theoretical simulation results based on monochromatic scalar diffraction models. ';
  html += 'Predicted visual acuity values are statistical estimates derived from published correlations (Alarcon et al., Ruiz-Alcocer et al.). ';
  html += 'Results should be interpreted by qualified professionals in the context of their own clinical judgment.';
  html += '</div>';

  html += '<div style="text-align:center;margin-top:20px;padding-top:12px;border-top:1px solid #ddd;font-size:0.78em;color:#999;">';
  html += '©AIOLsci, 2026 — Advanced IOL Simulation & Clinical Intelligence';
  html += '</div>';
  return html;
}

/** Render through-focus mini-plots in report (called after DOM injection) */
function renderReportTFPlots(implantOrder, implants) {
  setTimeout(function() {
    for (var ii3 = 0; ii3 < implantOrder.length; ii3++) {
      var impKey3 = implantOrder[ii3];
      var imp3 = implants[impKey3];
      for (var pi3 = 0; pi3 < imp3.results.length; pi3++) {
        var res3 = imp3.results[pi3];
        var tf3 = res3.tfRows;
        if (!tf3 || tf3.length === 0) continue;
        var divId = 'reportTF_' + impKey3 + '_' + pi3;
        var div3 = document.getElementById(divId);
        if (!div3) continue;

        var x = tf3.map(function(r) { return r.vergence; });
        var traces3 = [
          { x: x, y: tf3.map(function(r) { return r.mtf50; }), name: 'MTF@50', mode: 'lines', line: { color: '#ff7f0e', width: 2 } },
          { x: x, y: tf3.map(function(r) { return r.mtfa; }), name: 'MTFa', mode: 'lines', line: { color: '#6a1b9a', width: 2 } },
          { x: x, y: tf3.map(function(r) { return r.strehl; }), name: 'Strehl', mode: 'lines', line: { color: '#888', width: 1.5, dash: 'dot' } },
        ];

        if (res3.toric && res3.toric.tfRows) {
          traces3.push({ x: x, y: res3.toric.tfRows.map(function(r) { return r.mtf50; }), name: 'MTF@50 Toric', mode: 'lines', line: { color: '#ff7f0e', width: 1.5, dash: 'dash' } });
        }
        if (res3.hoa && res3.hoa.tfRows) {
          traces3.push({ x: x, y: res3.hoa.tfRows.map(function(r) { return r.mtf50; }), name: 'MTF@50 Toric+HOA', mode: 'lines', line: { color: '#ff7f0e', width: 1.5, dash: 'longdashdot' } });
        }

        var layout3 = {
          title: { text: 'Through-Focus — ' + res3.pupil.toFixed(1) + ' mm', font: { size: 13 } },
          xaxis: { title: { text: 'Object vergence (D)', standoff: 4 }, autorange: 'reversed' },
          yaxis: { title: 'Value', range: [0, 1] },
          height: 300, margin: { t: 35, b: 60, l: 50, r: 20 },
          legend: { font: { size: 9 }, orientation: 'h', y: -0.32, yanchor: 'top' },
          shapes: [
            { type: 'line', x0: x[0], x1: x[x.length-1], y0: 0.10, y1: 0.10, line: { color: '#1565c0', width: 1, dash: 'dash' } },
          ],
        };

        _safePlot(div3, traces3, layout3, { responsive: true, staticPlot: true });
      }
    }
  }, 100);
}

// ════════════════════════════════════════════════════════════════════
//  generateReport — orchestrator (calls sub-functions above)
// ════════════════════════════════════════════════════════════════════

/**
 * Generate the clinical Gatinel Report from stored simulation results.
 * Assembles HTML sections: header, warnings, clinical summary, toric/HOA/pose analyses,
 * detailed metrics tables, correction comparisons, and through-focus mini-plots.
 * Injects the assembled HTML into the report DOM container.
 */
function generateReport() {
  var store = APP.appState.tf;
  if (!store || !store.results || store.results.length === 0) return;

  var results = store.results;
  var cfg = store.cfg;
  var grouped = groupResultsByImplant(results);
  var implants = grouped.implants;
  var implantOrder = grouped.implantOrder;

  var html = '';
  html += buildReportHeader(cfg, implantOrder, store.implantCompare);
  html += buildReportWarnings(store.hasToric, store.compareAstigChecked);
  html += buildReportClinicalSummary(implantOrder, implants);
  html += buildReportToricBenefit();
  html += buildReportHOAImpact();
  html += buildReportIOLPose();
  html += buildReportDetailedMetrics(implantOrder, implants);
  html += buildReportExtraCorrections(results, implantOrder, implants);
  html += buildReportDisclaimer();

  // Inject into DOM
  (/** @type {HTMLElement} */ (document.getElementById('reportContent'))).innerHTML = html;
  (/** @type {HTMLElement} */ (document.getElementById('btnExportPDF'))).style.display = '';

  // Render through-focus mini-plots
  renderReportTFPlots(implantOrder, implants);
}

async function plotOpticalMetricsTab(results, cfg, implantCompare) {
  const rows = await collectOpticalMetricRows(results, cfg);

  APP.appState.opticalMetrics = {
    rows: rows,
    cfg: cfg,
    implantCompare: !!implantCompare,
    fieldKey: 'mtf50',
    chartMetric: 'dof80'
  };

  renderMetricsToolbar(APP.appState.opticalMetrics);
  renderMetricsSummary(APP.appState.opticalMetrics);
  renderMetricsChart(APP.appState.opticalMetrics);
}


