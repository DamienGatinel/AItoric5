// src/core/psfMtf.js
//
// Module PSF / OTF / MTF / metriques (Strehl, VSOTF, MTFa, EE, halo, DOF, VA).
//
// Ce module contient le noyau du calcul de qualite optique :
//   - calcul de la PSF a partir d'une carte de front d'onde (FFT-based)
//   - transformation PSF -> OTF -> MTF
//   - echantillonnage MTF (radial, axial XY, sagittal/tangential, MTFa)
//   - metriques scalaires (Strehl, encircled energy, halo ratio)
//   - VSOTF (visuellement ponderee par CSF Mannos-Sakrison)
//   - prediction d'acuite visuelle (logMAR / Snellen) depuis MTFa
//
// Dependances documentees :
//   - fft2d, fftshift2d                 -> src/core/fft.js           (extrait)
//   - bilinearSample2D, mean            -> src/app-monolith.js       (restent)
//   - APP.cache.vsotfSupport            -> initialise dans src/app-monolith.js
//     (utilise uniquement en runtime, jamais au chargement)
//
// A charger AVANT src/app-monolith.js (apres fft.js et math.js).
// Extrait de src/app-monolith.js sans modification de code.

// ── Stiles-Crawford Effect (SCE1) helpers ──
// readSCEConfig moved to UI→Config bridge section as collectSCEConfigFromUI
function buildSCEApod(grid, cfg) {
  if (!cfg.sceEnabled || !cfg.sceRho || cfg.sceRho <= 0) return null;
  var N = grid.X.length;
  var apod = new Float64Array(N);
  var rho = cfg.sceRho;
  var k = rho * Math.LN10; // ρ·ln(10) for η(r) = exp(-k·r²)
  for (var i = 0; i < N; i++) {
    if (!grid.mask[i]) continue;
    var r2 = grid.X[i] * grid.X[i] + grid.Y[i] * grid.Y[i];
    apod[i] = Math.exp(-k * r2);
  }
  return apod;
}

function psfFromWavefront(W, mask, gridN, wavelength_um, padFactor, workspace, apod) {
  const m = gridN * padFactor;
  const size = m * m;
  const ws = (workspace && workspace.m === m && workspace.re.length === size) ? workspace : null;
  const re = ws ? ws.re : new Float64Array(size);
  const im = ws ? ws.im : new Float64Array(size);
  const psf = ws ? ws.psf : new Float64Array(size);
  re.fill(0); im.fill(0);
  const s = (m - gridN) >> 1;
  const k = 2 * Math.PI / wavelength_um;
  // O-P0.1 (Opus audit S1.2.a, 2026-05-06) — count NaN cells inside the
  // mask so callers can detect a corrupted Pentacam wavefront. The
  // previous implementation silently skipped NaN cells, producing a PSF
  // computed on a sub-aperture smaller than the requested pupil. The
  // surgeon then read a Strehl/MTF/R that reflected the corruption, not
  // the IOL. We attach the count to the returned typed array as a
  // non-enumerable property so it survives the typed-array path AND can
  // be read by the caller (psfFromWavefront returns the SAME object the
  // workspace owns, so attaching to it is safe).
  let nMask = 0, nNaN = 0;
  for (let iy = 0; iy < gridN; iy++)
    for (let ix = 0; ix < gridN; ix++) {
      const idx = iy * gridN + ix;
      if (!mask[idx]) continue;
      nMask++;
      const w = W[idx];
      if (!Number.isFinite(w)) { nNaN++; continue; }
      const phase = k * w;
      const a = apod ? apod[idx] : 1.0;
      const oidx = (s + iy) * m + (s + ix);
      re[oidx] = a * Math.cos(phase);
      im[oidx] = a * Math.sin(phase);
    }
  // Surface the corruption ratio so downstream code (opticsPipeline,
  // imageQuality, simulation) can stamp a BLOCKED_PARTIAL_COVERAGE
  // status when nNaN/nMask exceeds 5 %.
  const nanRatio = nMask > 0 ? (nNaN / nMask) : 0;
  if (nNaN > 0 && typeof console !== 'undefined' && console.warn) {
    if (!psfFromWavefront._warnedNaN) psfFromWavefront._warnedNaN = 0;
    if (psfFromWavefront._warnedNaN < 3) {
      console.warn('[psfFromWavefront] ' + nNaN + '/' + nMask
                 + ' NaN cells in mask (' + (nanRatio * 100).toFixed(1)
                 + '% sub-aperture) — PSF computed on reduced pupil. '
                 + 'A clinical-pilot run on this wavefront is unsafe.');
      psfFromWavefront._warnedNaN++;
    }
  }
  fftshift2d(re, im, m);
  fft2d(re, im, m, m, false, ws);
  fftshift2d(re, im, m);
  let sumPsf = 0;
  for (let i = 0; i < size; i++) {
    const v = re[i] * re[i] + im[i] * im[i];
    psf[i] = v;
    sumPsf += v;
  }
  if (sumPsf > 0) {
    const inv = 1.0 / sumPsf;
    for (let i = 0; i < size; i++) psf[i] *= inv;
  }
  // O-P0.1 — attach corruption diagnostics as a non-enumerable property
  // so the typed array still serializes/copies normally for the FFT
  // pipeline, but a caller can read psf._nanRatio after the fact.
  try {
    Object.defineProperty(psf, '_nanRatio', { value: nanRatio, enumerable: false, writable: true });
    Object.defineProperty(psf, '_nNaN',     { value: nNaN,     enumerable: false, writable: true });
    Object.defineProperty(psf, '_nMask',    { value: nMask,    enumerable: false, writable: true });
  } catch (e) { /* defineProperty fails on some hosts ; non-fatal */ }
  return psf;
}

// GPT5-P0.1 (round-7 GPT-5.5 audit, 2026-05-07) — PSF-with-diagnostics
// copy helper. Float64Array.slice() and `new Float64Array(other)` drop
// non-enumerable properties (such as `_nanRatio`, `_nNaN`, `_nMask`
// that psfFromWavefront attaches above). Several clinical paths copy
// the PSF for caching or per-stim isolation : opticsPipeline's
// computePSFAtVergenceCopy, multiStimulus's PSF provider, simulation's
// cacheTfPsfs, nightDrivingScene's preview. All of those used to lose
// the corruption diagnostic, so the downstream BLOCKED_PSF_PARTIAL_COVERAGE
// guard in roi.js could not fire on the cached/copied PSF.
//
// This helper performs the byte copy AND re-attaches the diagnostics.
// Use it in place of `psf.slice()` or `new Float64Array(psf)` whenever
// the copy must remain audit-traceable.
function copyPsfWithDiagnostics(psf) {
  if (!psf) return psf;
  var out;
  try {
    out = (typeof psf.slice === 'function') ? psf.slice() : Float64Array.from(psf);
  } catch (e) {
    out = Float64Array.from(psf || []);
  }
  ['_nanRatio', '_nNaN', '_nMask'].forEach(function (k) {
    if (Number.isFinite(psf[k])) {
      try {
        Object.defineProperty(out, k, {
          value: psf[k], writable: true, configurable: true, enumerable: false
        });
      } catch (_) {
        try { out[k] = psf[k]; } catch (__) { /* best effort */ }
      }
    }
  });
  return out;
}

function otfFromPsf(psf, m, workspace) {
  const size = m * m;
  const ws = (workspace && workspace.m === m && workspace.re.length === size) ? workspace : null;
  const re = ws ? ws.re : new Float64Array(size);
  const im = ws ? ws.im : new Float64Array(size);
  re.fill(0); im.fill(0);
  re.set(psf);
  fftshift2d(re, im, m);
  fft2d(re, im, m, m, false, ws);
  fftshift2d(re, im, m);
  return { re, im };
}

function mtfFromOtf(otfRe, otfIm, m, workspace) {
  const size = m * m;
  const ws = (workspace && workspace.m === m && workspace.mtf.length === size) ? workspace : null;
  const mtf = ws ? ws.mtf : new Float64Array(size);
  let maxMtf = 0;
  for (let i = 0; i < size; i++) {
    const v = Math.hypot(otfRe[i], otfIm[i]);
    mtf[i] = v;
    if (v > maxMtf) maxMtf = v;
  }
  if (maxMtf > 0) {
    const inv = 1.0 / maxMtf;
    for (let i = 0; i < size; i++) mtf[i] *= inv;
  }
  return mtf;
}

function mtfFromPsf(psf, m, workspace) {
  const otf = otfFromPsf(psf, m, workspace);
  return mtfFromOtf(otf.re, otf.im, m, workspace);
}

function retinalMmPerDegree(fEyeMm) {
  return fEyeMm * Math.tan(Math.PI / 180);
}

function mannosSakrisonCSF(freqCpd) {
  if (!Number.isFinite(freqCpd) || freqCpd < 0) return 0;
  return 2.6 * (0.0192 + 0.114 * freqCpd) * Math.exp(-Math.pow(0.114 * freqCpd, 1.1));
}

function buildVSOTFWeights(m, dxRetMm, fEyeMm) {
  const size = m * m;
  const weights = new Float64Array(size);
  const dfCpmm = 1.0 / (m * dxRetMm);
  const mmPerDeg = retinalMmPerDegree(fEyeMm);
  const c = m >> 1;
  for (let y = 0; y < m; y++) {
    const fy = (y - c) * dfCpmm * mmPerDeg;
    for (let x = 0; x < m; x++) {
      const fx = (x - c) * dfCpmm * mmPerDeg;
      weights[y * m + x] = mannosSakrisonCSF(Math.hypot(fx, fy));
    }
  }
  return weights;
}

function buildVSOTFCacheKey(psfDL, m, dxRetMm, fEyeMm) {
  const c = m >> 1;
  const idx0 = c * m + c;
  const idx1 = Math.min(psfDL.length - 1, idx0 + 1);
  return [
    m,
    dxRetMm.toPrecision(12),
    fEyeMm.toPrecision(8),
    psfDL[idx0].toPrecision(12),
    psfDL[idx1].toPrecision(12)
  ].join('|');
}

function getVSOTFSupport(psfDL, m, dxRetMm, fEyeMm, workspace) {
  if (!APP.cache.vsotfSupport) APP.cache.vsotfSupport = new Map();
  const key = buildVSOTFCacheKey(psfDL, m, dxRetMm, fEyeMm);
  let support = APP.cache.vsotfSupport.get(key);
  if (!support) {
    support = {
      weights: buildVSOTFWeights(m, dxRetMm, fEyeMm),
      denom: NaN
    };
    const otfDL = otfFromPsf(psfDL, m, workspace || null);
    let denom = 0;
    for (let i = 0; i < support.weights.length; i++) denom += otfDL.re[i] * support.weights[i];
    support.denom = denom;
    APP.cache.vsotfSupport.set(key, support);
  }
  return support;
}

function vsotfFromOtf(otfRe, otfIm, support) {
  if (!support || !support.weights || !Number.isFinite(support.denom) || Math.abs(support.denom) < 1e-15) {
    return { raw: NaN, clipped: NaN, log: NaN };
  }
  let num = 0;
  for (let i = 0; i < support.weights.length; i++) num += otfRe[i] * support.weights[i];
  const raw = num / support.denom;
  const clipped = Number.isFinite(raw) ? Math.max(0, raw) : NaN;
  const log = Number.isFinite(clipped) ? Math.log10(Math.max(clipped, 1e-6)) : NaN;
  return { raw, clipped, log };
}

// Axis-aligned XY cuts (Zemax "X/Y cut" convention at field 0).
// NOT a true sagittal/tangential mean for toric eyes with oblique axis.
// Kept for bench/Zemax comparison purposes. Backward-compatible return:
//   result[f] = XY mean
// Audit details for export:
//   result._axesXY[f] = { x, y, mean }
function sampleMTFaxesXY(mtf, m, dxRetMm, freqs) {
  const df = 1.0 / (m * dxRetMm);
  const c = m >> 1;
  const result = {};
  const detail = {};
  for (const f of freqs) {
    const fidx = f / df + c;
    const xCut = bilinearSample2D(mtf, m, fidx, c);
    const yCut = bilinearSample2D(mtf, m, c, fidx);
    const meanXY = (Number.isFinite(xCut) && Number.isFinite(yCut))
      ? 0.5 * (xCut + yCut) : NaN;
    result[f] = meanXY;
    detail[f] = { x: xCut, y: yCut, mean: meanXY };
  }
  result._axesXY = detail;
  result._mtfAxisMode = 'xy_mean';
  return result;
}

// True sagittal/tangential mean: detects principal meridians of the MTF
// ellipse (tangential = angle of MIN MTF at a probe frequency, sagittal
// = perpendicular), then samples both cuts at each requested frequency
// and averages. Falls back to axis-aligned XY mean if MTF is nearly
// isotropic (max/min < 1.02 at probe).
// Returns a freq->value map with an additional `_meridians` field:
//   { thetaTdeg, thetaSdeg, ratio, isotropic }
function sampleMTFmeanST(mtf, m, dxRetMm, freqs, opts) {
  opts = opts || {};
  const df = 1.0 / (m * dxRetMm);
  const c  = m >> 1;
  const result = {};
  const detail = {};

  let fMax = 0;
  for (const f of freqs) if (f > fMax) fMax = f;

  // Plus robuste que fMax*0.5 quand le signal devient faible
  const fProbe = Math.min(
    Number.isFinite(opts.probeFreq) ? opts.probeFreq : 30,
    fMax * 0.5
  );

  if (!(fProbe > 0)) {
    for (const f of freqs) {
      result[f] = NaN;
      detail[f] = { tan: NaN, sag: NaN, mean: NaN };
    }
    result._st = detail;
    result._meridians = { thetaTdeg: NaN, thetaSdeg: NaN, ratio: NaN, isotropic: true };
    result._mtfAxisMode = 'st_mean';
    return result;
  }

  const nAng = opts.nAngles || 72;
  const rProbe = fProbe / df;
  let vmin = Infinity, vmax = -Infinity, aMin = 0;

  for (let a = 0; a < nAng; a++) {
    const ang = Math.PI * a / nAng;
    const x = c + rProbe * Math.cos(ang);
    const y = c + rProbe * Math.sin(ang);
    const v = bilinearSample2D(mtf, m, x, y);
    if (Number.isFinite(v)) {
      if (v < vmin) { vmin = v; aMin = ang; }
      if (v > vmax) { vmax = v; }
    }
  }

  const ratio = (vmin > 1e-12) ? (vmax / vmin) : Infinity;

  // Plus tolérant + fallback quand le signal est trop bas
  const ISOTROPY_TOL = Number.isFinite(opts.isotropyTol) ? opts.isotropyTol : 1.05;
  const LOW_SIGNAL   = Number.isFinite(opts.lowSignal)   ? opts.lowSignal   : 0.03;

  const isotropic =
    !Number.isFinite(ratio) ||
    !Number.isFinite(vmax) ||
    vmax < LOW_SIGNAL ||
    ratio < ISOTROPY_TOL;

  if (isotropic) {
    for (const f of freqs) {
      const fidx = f / df + c;
      const xCut = bilinearSample2D(mtf, m, fidx, c);
      const yCut = bilinearSample2D(mtf, m, c, fidx);
      const meanXY = (Number.isFinite(xCut) && Number.isFinite(yCut))
        ? 0.5 * (xCut + yCut) : NaN;
      result[f] = meanXY;
      // In an isotropic or low-signal case there is no stable principal axis.
      // We still expose sag/tan as the two orthogonal XY cuts so downstream
      // CSV exports remain rectangular and explicit.
      detail[f] = { tan: xCut, sag: yCut, mean: meanXY, fallback: 'axesXY_isotropic' };
    }
    result._st = detail;
    result._meridians = {
      thetaTdeg: NaN,
      thetaSdeg: NaN,
      ratio: Number.isFinite(ratio) ? ratio : 1,
      isotropic: true
    };
    result._mtfAxisMode = 'st_mean';
    return result;
  }

  const thetaT = aMin;
  const thetaS = aMin + Math.PI / 2;
  const cosT = Math.cos(thetaT), sinT = Math.sin(thetaT);
  const cosS = Math.cos(thetaS), sinS = Math.sin(thetaS);

  for (const f of freqs) {
    const r = f / df;
    const vt = bilinearSample2D(mtf, m, c + r * cosT, c + r * sinT);
    const vs = bilinearSample2D(mtf, m, c + r * cosS, c + r * sinS);
    const meanST = (Number.isFinite(vt) && Number.isFinite(vs))
      ? 0.5 * (vt + vs) : NaN;
    result[f] = meanST;
    detail[f] = { tan: vt, sag: vs, mean: meanST };
  }

  const norm180 = function(deg) { return ((deg % 180) + 180) % 180; };
  result._st = detail;
  result._meridians = {
    thetaTdeg: norm180(thetaT * 180 / Math.PI),
    thetaSdeg: norm180(thetaS * 180 / Math.PI),
    ratio: ratio,
    isotropic: false
  };
  result._mtfAxisMode = 'st_mean';
  return result;
}

// R67 — Resolve all MTF cuts needed for reliable external comparisons.
// Backward-compatible consumers can keep reading result[f]. Zemax/OSLO export
// code should read the explicit fields instead: x/y, sag/tan, radial.
function sampleMTFresolved(mtf, m, dxRetMm, freqs, cfg) {
  const xy = sampleMTFaxesXY(mtf, m, dxRetMm, freqs);
  const st = sampleMTFmeanST(mtf, m, dxRetMm, freqs, {
    nAngles: 72,
    probeFreq: (cfg && cfg.mtfProbeFreq) || 30,
    isotropyTol: (cfg && cfg.mtfIsotropyTol) || 1.05,
    lowSignal: (cfg && cfg.mtfLowSignal) || 0.03
  });
  const radial = sampleMTFradial(mtf, m, dxRetMm, freqs, (cfg && cfg.mtfrAngles) || 64);

  let mode = 'st_mean';
  if (cfg && cfg.mtfSTMode === 'axesXY') mode = 'xy_mean';
  else if (cfg && cfg.mtfSTMode === 'radial') mode = 'radial_mean';
  else if (cfg && cfg.useMTFmeanST === false) mode = 'xy_mean';

  const out = {};
  for (const f of freqs) {
    const xyd = xy._axesXY && xy._axesXY[f] ? xy._axesXY[f] : {};
    const std = st._st && st._st[f] ? st._st[f] : {};
    const rad = radial[f];
    const selected = (mode === 'xy_mean') ? xyd.mean
                   : (mode === 'radial_mean') ? rad
                   : std.mean;
    out[f] = Number.isFinite(selected) ? selected : NaN;
    out['x_' + f] = Number.isFinite(xyd.x) ? xyd.x : NaN;
    out['y_' + f] = Number.isFinite(xyd.y) ? xyd.y : NaN;
    out['xy_' + f] = Number.isFinite(xyd.mean) ? xyd.mean : NaN;
    out['sag_' + f] = Number.isFinite(std.sag) ? std.sag : NaN;
    out['tan_' + f] = Number.isFinite(std.tan) ? std.tan : NaN;
    out['st_' + f] = Number.isFinite(std.mean) ? std.mean : NaN;
    out['radial_' + f] = Number.isFinite(rad) ? rad : NaN;
  }
  out._axesXY = xy._axesXY || null;
  out._st = st._st || null;
  out._radial = radial || null;
  out._meridians = st._meridians || null;
  out._mtfAxisMode = mode;
  out._mtfFreqUnit = 'cycles_per_mm_retina';
  return out;
}

// Dispatcher: routes to principal-meridian S/T mean (clinical default) or
// axis-aligned X/Y cuts (Zemax comparison), based on cfg.mtfSTMode.
// Back-compat with the old function name.
function sampleMTFmeanXY(mtf, m, dxRetMm, freqs, cfg) {
  return sampleMTFresolved(mtf, m, dxRetMm, freqs, cfg);
}

// ── R68 — Through-frequency MTF curve sampling ──────────────────────────
//
// sampleMTFcurve()           : at a FIXED focus, return MTF(freq) on a dense
//                              grid for radial-average, sagittal, tangential,
//                              X-axis and Y-axis cuts. Companion of the through-
//                              focus pipeline (which sweeps focus at 3 fixed
//                              frequencies); here we sweep frequency at fixed
//                              focus.
//
// computeDiffractionLimitMTF(): builds the DL reference MTF from a flat
//                              wavefront on the same pupil mask + wavelength,
//                              sampled at the same freqs. This is the exact
//                              DL curve to overlay against the eye's MTF.
//
// Reuses existing primitives (bilinearSample2D / sampleMTFradial /
// principal-meridian detection from sampleMTFmeanST). No new FFT primitive.
function sampleMTFcurve(mtf, m, dxRetMm, opts) {
  opts = opts || {};
  var nSamples = Number.isFinite(+opts.nSamples) ? +opts.nSamples : 80;
  var freqMaxRequested = Number.isFinite(+opts.freqMax) ? +opts.freqMax : 100;  // c/mm at retina
  var freqMin  = Number.isFinite(+opts.freqMin)  ? +opts.freqMin  : 0;
  // R71 — use the same angular density as sampleMTFradial() unless the UI
  // explicitly asks for something else. The R70 tab used 36 here while the
  // through-focus MTFa path normally used 64, creating small but avoidable
  // differences in anisotropic/toric cases.
  var nAngles  = Number.isFinite(+opts.nAngles)  ? +opts.nAngles  : 64;   // radial mean

  if (nSamples < 2) nSamples = 2;
  if (!(freqMaxRequested > freqMin)) freqMaxRequested = freqMin + 1;

  var df = 1.0 / (m * dxRetMm);
  var c  = m >> 1;
  var nyquist = (Number.isFinite(df) && df > 0 && m > 4)
    ? Math.max(0, (m / 2 - 1) * df)
    : Infinity;
  var freqMax = Math.min(freqMaxRequested, nyquist);
  if (!(freqMax > freqMin)) freqMax = freqMin + Math.max(df || 1, 1e-6);

  // Build the freq axis (cycles/mm at retina, evenly spaced, never beyond
  // the finite FFT support). R70 could request 100 c/mm even when the cached
  // PSF support had a lower Nyquist, leaving an artificial NaN tail.
  var freq = new Array(nSamples);
  for (var i = 0; i < nSamples; i++) {
    freq[i] = freqMin + (freqMax - freqMin) * (i / (nSamples - 1));
  }

  // ── Principal-meridian detection (sag/tan), same logic as
  //    sampleMTFmeanST: scan a probe frequency to find the min/max angle.
  //    Falls back to axis-aligned (tan=X, sag=Y) if isotropic / low signal.
  var probeFreq = Math.min(
    Number.isFinite(+opts.probeFreq) ? +opts.probeFreq : 30,
    freqMax * 0.5
  );
  var thetaT_rad = 0;           // tangential (min MTF); fallback = X cut
  var thetaS_rad = Math.PI / 2; // sagittal (perpendicular); fallback = Y cut
  var meridianRatio = 1;
  var meridianIsotropic = true;

  if (probeFreq > 0 && Number.isFinite(df) && df > 0) {
    var nAng = Number.isFinite(+opts.meridianAngles) ? +opts.meridianAngles : 72;
    var rProbe = probeFreq / df;
    var vmin = Infinity, vmax = -Infinity, aMin = 0;
    for (var a = 0; a < nAng; a++) {
      var ang = Math.PI * a / nAng;
      var v = bilinearSample2D(mtf, m,
        c + rProbe * Math.cos(ang),
        c + rProbe * Math.sin(ang));
      if (Number.isFinite(v)) {
        if (v < vmin) { vmin = v; aMin = ang; }
        if (v > vmax) { vmax = v; }
      }
    }
    var ratio = (vmin > 1e-12) ? (vmax / vmin) : Infinity;
    var ISOTROPY_TOL = Number.isFinite(+opts.isotropyTol) ? +opts.isotropyTol : 1.05;
    var LOW_SIGNAL   = Number.isFinite(+opts.lowSignal)   ? +opts.lowSignal   : 0.03;
    var iso = !Number.isFinite(ratio) || !Number.isFinite(vmax)
              || vmax < LOW_SIGNAL || ratio < ISOTROPY_TOL;
    meridianRatio = Number.isFinite(ratio) ? ratio : 1;
    meridianIsotropic = !!iso;
    if (!iso) {
      thetaT_rad = aMin;
      thetaS_rad = aMin + Math.PI / 2;
    }
  }

  var cosT = Math.cos(thetaT_rad), sinT = Math.sin(thetaT_rad);
  var cosS = Math.cos(thetaS_rad), sinS = Math.sin(thetaS_rad);
  var norm180 = function(deg) { return ((deg % 180) + 180) % 180; };

  // Output buffers
  var radial = new Array(nSamples);
  var sag    = new Array(nSamples);
  var tan    = new Array(nSamples);
  var xCut   = new Array(nSamples);
  var yCut   = new Array(nSamples);

  // R71 — radial curve is now delegated to sampleMTFradial(), the same
  // primitive used by the through-focus path. This removes the silent R70
  // divergence between two independent radial implementations.
  var radialMap = sampleMTFradial(mtf, m, dxRetMm, freq, nAngles);

  for (var k = 0; k < nSamples; k++) {
    var r = freq[k] / df;

    radial[k] = Number.isFinite(radialMap[freq[k]]) ? radialMap[freq[k]] : NaN;

    // Sagittal / tangential cuts at the detected principal meridians
    sag[k] = bilinearSample2D(mtf, m, c + r * cosS, c + r * sinS);
    tan[k] = bilinearSample2D(mtf, m, c + r * cosT, c + r * sinT);

    // Axis-aligned X / Y cuts (Zemax X/Y convention)
    xCut[k] = bilinearSample2D(mtf, m, c + r, c);
    yCut[k] = bilinearSample2D(mtf, m, c, c + r);
  }

  return {
    freq: freq,
    radial: radial,
    sag: sag,
    tan: tan,
    x: xCut,
    y: yCut,
    dfCpmm: df,
    nyquistCpmm: nyquist,
    freqMinCpmm: freqMin,
    freqMaxRequestedCpmm: freqMaxRequested,
    freqMaxUsedCpmm: freqMax,
    nAngles: nAngles,
    meridianTangentialDeg: meridianIsotropic ? NaN : norm180(thetaT_rad * 180 / Math.PI),
    meridianSagittalDeg:   meridianIsotropic ? NaN : norm180(thetaS_rad * 180 / Math.PI),
    meridianRatio: meridianRatio,
    meridianIsotropic: meridianIsotropic
  };
}

// R71 — scalar metrics for the through-frequency curves. These are intended
// for UI chips, CSV audit export, and clinical comparisons between candidates.
// All frequencies are cycles/mm at the retinal plane.
function _interpMTFAt(freq, y, x) {
  if (!freq || !y || !freq.length || !Number.isFinite(+x)) return NaN;
  x = +x;
  if (x < freq[0] || x > freq[freq.length - 1]) return NaN;
  for (var i = 0; i < freq.length; i++) {
    if (Math.abs(freq[i] - x) < 1e-12) return Number.isFinite(y[i]) ? y[i] : NaN;
  }
  for (var k = 1; k < freq.length; k++) {
    var x0 = freq[k - 1], x1 = freq[k];
    if (x >= x0 && x <= x1) {
      var y0 = y[k - 1], y1 = y[k];
      if (!Number.isFinite(y0) || !Number.isFinite(y1) || x1 === x0) return NaN;
      var t = (x - x0) / (x1 - x0);
      return y0 + t * (y1 - y0);
    }
  }
  return NaN;
}

function _aucMTF(freq, y, fLow, fHigh) {
  if (!freq || !y || freq.length < 2) return NaN;
  fLow = Number.isFinite(+fLow) ? +fLow : freq[0];
  fHigh = Number.isFinite(+fHigh) ? +fHigh : freq[freq.length - 1];
  fLow = Math.max(fLow, freq[0]);
  fHigh = Math.min(fHigh, freq[freq.length - 1]);
  if (!(fHigh > fLow)) return NaN;

  var xs = [fLow];
  for (var i = 0; i < freq.length; i++) {
    if (freq[i] > fLow && freq[i] < fHigh) xs.push(freq[i]);
  }
  xs.push(fHigh);

  var auc = 0;
  var span = 0;
  for (var k = 1; k < xs.length; k++) {
    var x0 = xs[k - 1], x1 = xs[k];
    var y0 = _interpMTFAt(freq, y, x0);
    var y1 = _interpMTFAt(freq, y, x1);
    if (!Number.isFinite(y0) || !Number.isFinite(y1)) continue;
    auc += 0.5 * (x1 - x0) * (y0 + y1);
    span += (x1 - x0);
  }
  return span > 0 ? auc : NaN;
}

function _freqAtMTFThreshold(freq, y, thr) {
  if (!freq || !y || freq.length < 2 || !Number.isFinite(+thr)) return NaN;
  thr = +thr;
  for (var i = 0; i < freq.length; i++) {
    if (Number.isFinite(y[i]) && y[i] <= thr) {
      if (i === 0) return freq[0];
      var x0 = freq[i - 1], x1 = freq[i];
      var y0 = y[i - 1], y1 = y[i];
      if (!Number.isFinite(y0) || !Number.isFinite(y1) || y1 === y0) return x1;
      var t = (thr - y0) / (y1 - y0);
      if (!Number.isFinite(t)) return x1;
      t = Math.max(0, Math.min(1, t));
      return x0 + t * (x1 - x0);
    }
  }
  return NaN;
}

function computeMTFcurveMetrics(sample, dl, opts) {
  opts = opts || {};
  if (!sample || !sample.freq || !sample.freq.length) return null;
  var freq = sample.freq;
  var fLow = Number.isFinite(+opts.aucLow) ? +opts.aucLow : 0;
  var fHighDefault = Math.min(60, freq[freq.length - 1]);
  var fHigh = Number.isFinite(+opts.aucHigh) ? +opts.aucHigh : fHighDefault;
  var probe = Number.isFinite(+opts.astigProbeFreq) ? +opts.astigProbeFreq : 30;
  var thresholds = opts.thresholds || [0.5, 0.1, 0.03];
  var out = {
    aucLowCpmm: fLow,
    aucHighCpmm: fHigh,
    astigProbeFreqCpmm: probe,
    meridianTangentialDeg: sample.meridianTangentialDeg,
    meridianSagittalDeg: sample.meridianSagittalDeg,
    meridianRatio: sample.meridianRatio,
    meridianIsotropic: !!sample.meridianIsotropic,
    dfCpmm: sample.dfCpmm,
    nyquistCpmm: sample.nyquistCpmm,
    freqMaxRequestedCpmm: sample.freqMaxRequestedCpmm,
    freqMaxUsedCpmm: sample.freqMaxUsedCpmm
  };

  var curves = ['radial', 'sag', 'tan', 'x', 'y'];
  for (var cidx = 0; cidx < curves.length; cidx++) {
    var key = curves[cidx];
    var arr = sample[key];
    out['auc_' + key] = _aucMTF(freq, arr, fLow, fHigh);
    out['mean_' + key] = Number.isFinite(out['auc_' + key]) && fHigh > fLow
      ? out['auc_' + key] / (fHigh - fLow)
      : NaN;
    out['probe_' + key] = _interpMTFAt(freq, arr, probe);
    for (var ti = 0; ti < thresholds.length; ti++) {
      var thr = thresholds[ti];
      var lab = String(thr).replace(/^0\./, '0p').replace('.', 'p');
      out['f_' + key + '_at_' + lab] = _freqAtMTFThreshold(freq, arr, thr);
    }
  }

  if (dl && dl.freq && dl.dl) {
    out.auc_dl = _aucMTF(dl.freq, dl.dl, fLow, fHigh);
    out.mean_dl = Number.isFinite(out.auc_dl) && fHigh > fLow ? out.auc_dl / (fHigh - fLow) : NaN;
    out.mtfAreaRatioRadialDL = (Number.isFinite(out.auc_radial) && Number.isFinite(out.auc_dl) && out.auc_dl > 1e-12)
      ? out.auc_radial / out.auc_dl
      : NaN;
  } else {
    out.auc_dl = NaN;
    out.mean_dl = NaN;
    out.mtfAreaRatioRadialDL = NaN;
  }

  var sagProbe = out.probe_sag;
  var tanProbe = out.probe_tan;
  out.astigIndex = (Number.isFinite(sagProbe) && Number.isFinite(tanProbe) && Math.abs(sagProbe + tanProbe) > 1e-12)
    ? (sagProbe - tanProbe) / (sagProbe + tanProbe)
    : NaN;
  return out;
}

// Build a flat-wavefront diffraction-limited MTF on the same pupil mask
// + wavelength + grid, and sample it at the given freqs. Returns a single
// radial curve { freq, dl }.
//
// grid           : { X, Y, mask } as built by the pupil-grid factory
// wavelength_um  : main wavelength in micrometres (e.g. 0.555)
// dxRetMm        : retinal pixel pitch (mm) — must match the one used for
//                  the eye MTF being compared
// freqs          : array of frequencies (cycles/mm at retina) to sample at
// gridN          : pupil-side grid size
// padFactor      : FFT padding factor (PSF side length = gridN * padFactor)
// workspace      : optional FFT workspace (interop with the eye pipeline)
// apod           : optional apodisation (Stiles–Crawford); pass null for
//                  the strict diffraction limit
function computeDiffractionLimitMTF(grid, wavelength_um, dxRetMm, freqs,
                                    gridN, padFactor, workspace, apod) {
  if (!grid || !grid.mask) {
    return { freq: freqs ? freqs.slice() : [], dl: (freqs || []).map(function(){ return NaN; }) };
  }
  var N = gridN * gridN;
  var W = new Float64Array(N);   // flat wavefront == zero phase
  var m = gridN * padFactor;
  var psfDL = psfFromWavefront(W, grid.mask, gridN, wavelength_um,
                               padFactor, workspace, apod || null);
  var mtfDL = mtfFromPsf(psfDL, m, workspace);

  var df = 1.0 / (m * dxRetMm);
  var c  = m >> 1;
  var nAngles = 64;
  var out = new Array(freqs.length);
  for (var i = 0; i < freqs.length; i++) {
    var r = freqs[i] / df;
    var s = 0, n = 0;
    for (var a = 0; a < nAngles; a++) {
      var ang = 2 * Math.PI * a / nAngles;
      var v = bilinearSample2D(mtfDL, m, c + r * Math.cos(ang), c + r * Math.sin(ang));
      if (Number.isFinite(v)) { s += v; n++; }
    }
    out[i] = n ? s / n : NaN;
  }
  return { freq: freqs.slice(), dl: out };
}

function strehlRatio(psf, psfDL) {
  let maxP = 0, maxDL = 0;
  for (let i = 0; i < psf.length; i++) { if (psf[i] > maxP) maxP = psf[i]; if (psfDL[i] > maxDL) maxDL = psfDL[i]; }
  return maxDL > 0 ? maxP / maxDL : 0;
}

// ── Clinical metrics ──
function sampleMTFradial(mtf, m, dxRetMm, freqs, nAngles) {
  nAngles = nAngles || 64;
  const df = 1.0 / (m * dxRetMm);
  const c = m >> 1;
  const result = {};
  for (const f of freqs) {
    const r = f / df;
    let s = 0, n = 0;
    for (let a = 0; a < nAngles; a++) {
      const ang = 2 * Math.PI * a / nAngles;
      const x = c + r * Math.cos(ang);
      const y = c + r * Math.sin(ang);
      const v = bilinearSample2D(mtf, m, x, y);
      if (Number.isFinite(v)) { s += v; n++; }
    }
    result[f] = n ? s / n : NaN;
  }
  return result;
}

// MTFa: area under the radial MTF curve, normalised to [0,1]
function sampleMTFa(mtf, m, dxRetMm, maxFreq, stepFreq, nAngles) {
  maxFreq  = Number.isFinite(maxFreq)  ? maxFreq  : 50;
  stepFreq = Number.isFinite(stepFreq) ? stepFreq : 5;
  nAngles  = nAngles || 32;
  if (maxFreq <= 0 || stepFreq <= 0) return NaN;

  const freqs = [];
  for (let f = 0; f <= maxFreq; f += stepFreq) freqs.push(f);
  if (freqs[freqs.length - 1] !== maxFreq) freqs.push(maxFreq);

  const mtfRad = sampleMTFradial(mtf, m, dxRetMm, freqs, nAngles);

  let auc = 0;
  for (let i = 1; i < freqs.length; i++) {
    const f0 = freqs[i - 1], f1 = freqs[i];
    const y0 = mtfRad[f0],   y1 = mtfRad[f1];
    if (!Number.isFinite(y0) || !Number.isFinite(y1)) continue;
    auc += 0.5 * (f1 - f0) * (y0 + y1);
  }
  return auc / maxFreq;   // normalised area
}

function tfAUC(tfRows, key) {
  // Mean metric value over valid finite intervals only.
  // This avoids a single invalid MTF sample poisoning the whole AUC.
  key = key || 'mtf50';
  if (!tfRows || tfRows.length < 2) return NaN;

  let auc = 0;
  let span = 0;

  for (let i = 1; i < tfRows.length; i++) {
    const y0 = tfRows[i - 1][key];
    const y1 = tfRows[i][key];
    const dx = Math.abs(tfRows[i].vergence - tfRows[i - 1].vergence);

    if (!Number.isFinite(y0) || !Number.isFinite(y1) || !Number.isFinite(dx) || dx <= 0) {
      continue;
    }

    auc += 0.5 * dx * (y0 + y1);
    span += dx;
  }

  return span > 1e-8 ? auc / span : NaN;
}

function depthOfFocus(tfRows, key, frac) {
  key = key || 'mtf50';
  frac = frac || 0.5;

  if (!tfRows || !tfRows.length) return NaN;

  let peak = -Infinity;
  for (let i = 0; i < tfRows.length; i++) {
    const v = tfRows[i][key];
    if (Number.isFinite(v) && v > peak) peak = v;
  }

  if (!Number.isFinite(peak) || peak <= 0) return NaN;

  const thr = peak * frac;
  const above = [];

  for (let i = 0; i < tfRows.length; i++) {
    const v = tfRows[i][key];
    if (Number.isFinite(v) && v >= thr) {
      above.push(tfRows[i].vergence);
    }
  }

  return above.length >= 2
    ? Math.abs(Math.max(...above) - Math.min(...above))
    : 0;
}

function encircledEnergy(psf, m, dxRetMm, radiusUm) {
  const c = m >> 1;
  const rPx2 = Math.pow(radiusUm / 1000 / dxRetMm, 2);
  let sumIn = 0, sumTotal = 0;
  for (let y = 0; y < m; y++) {
    const dy = y - c;
    for (let x = 0; x < m; x++) {
      const dx = x - c;
      const v = psf[y * m + x];
      sumTotal += v;
      if (dx * dx + dy * dy <= rPx2) sumIn += v;
    }
  }
  return sumTotal > 0 ? sumIn / sumTotal : 0;
}

function haloRatio(psf, m, dxRetMm, coreUm, outerUm) {
  coreUm = coreUm || 10; outerUm = outerUm || 60;
  const c = m >> 1;
  const rCore2 = Math.pow(coreUm / 1000 / dxRetMm, 2);
  const rOuter2 = Math.pow(outerUm / 1000 / dxRetMm, 2);
  let eCore = 0, eHalo = 0;
  for (let y = 0; y < m; y++) {
    const dy = y - c;
    for (let x = 0; x < m; x++) {
      const dx = x - c;
      const r2 = dx * dx + dy * dy;
      const v = psf[y * m + x];
      if (r2 <= rCore2) eCore += v;
      else if (r2 <= rOuter2) eHalo += v;
    }
  }
  return eCore > 1e-15 ? eHalo / eCore : 0;
}

/**
 * Compute encircled energy at multiple radii and halo ratio from a PSF.
 * EE(r) = fraction of total PSF energy within radius r (µm) of the peak.
 * Halo = energy in 25–150 µm annulus divided by energy in 0–25 µm core.
 *
 * @param {Float64Array} psf - PSF array (m × m)
 * @param {number} m - Array dimension
 * @param {number} dxRetMm - Retinal pixel pitch (mm/pixel)
 * @returns {{ee10: number, ee20: number, ee50: number, haloRatio_25_150: number}}
 */
function computeEEandHalo(psf, m, dxRetMm) {
  var c = m >> 1;
  var umToPx = 1 / (1000 * dxRetMm);
  var r10_2  = Math.pow(10  * umToPx, 2);
  var r20_2  = Math.pow(20  * umToPx, 2);
  var r25_2  = Math.pow(25  * umToPx, 2);
  var r50_2  = Math.pow(50  * umToPx, 2);
  var r150_2 = Math.pow(150 * umToPx, 2);
  var sumTotal = 0, s10 = 0, s20 = 0, s50 = 0, hCore = 0, hHalo = 0;
  for (var y = 0; y < m; y++) {
    var dy = y - c, dy2 = dy * dy, base = y * m;
    for (var x = 0; x < m; x++) {
      var dx = x - c, r2 = dx * dx + dy2;
      var v = psf[base + x];
      sumTotal += v;
      if (r2 <= r10_2) s10 += v;
      if (r2 <= r20_2) s20 += v;
      if (r2 <= r50_2) s50 += v;
      if (r2 <= r25_2) hCore += v;
      else if (r2 <= r150_2) hHalo += v;
    }
  }
  var inv = sumTotal > 0 ? 1 / sumTotal : 0;
  return {
    ee10: s10 * inv, ee20: s20 * inv, ee50: s50 * inv,
    haloRatio_25_150: hCore > 1e-15 ? hHalo / hCore : 0
  };
}

/**
 * Predict visual acuity from MTFa using published regression models
 * (Alarcon et al., Ruiz-Alcocer et al.).
 * Maps MTFa → logMAR → Snellen notation.
 *
 * @param {number} mtfa - MTFa value (area-under-MTF, 0–1 range)
 * @returns {VAEstimate}
 */
function predictVAfromMTFa(mtfa) {
  if (!Number.isFinite(mtfa) || mtfa < 0) return { logMAR: NaN, snellen: 'N/A', decimal: NaN, _exploratory: true };

  // Lookup table: MTFa → logMAR (from published correlations)
  var table = [
    [0.50, -0.10], [0.45, -0.05], [0.40, 0.00], [0.35, 0.05],
    [0.30, 0.10], [0.25, 0.15], [0.20, 0.20], [0.15, 0.25],
    [0.10, 0.30], [0.07, 0.40], [0.04, 0.50], [0.02, 0.70],
    [0.00, 1.00]
  ];

  // Interpolate
  var logMAR;
  if (mtfa >= table[0][0]) logMAR = table[0][1];
  else if (mtfa <= table[table.length-1][0]) logMAR = table[table.length-1][1];
  else {
    for (var i = 0; i < table.length - 1; i++) {
      if (mtfa <= table[i][0] && mtfa >= table[i+1][0]) {
        var t = (mtfa - table[i+1][0]) / (table[i][0] - table[i+1][0]);
        logMAR = table[i+1][1] + t * (table[i][1] - table[i+1][1]);
        break;
      }
    }
  }

  // Also compute regression estimate
  var logMAR_reg = Math.max(-0.1, Math.min(1.5, -2.5 * mtfa + 1.0));

  // Use average of both methods
  logMAR = 0.5 * (logMAR + logMAR_reg);
  logMAR = Math.round(logMAR * 100) / 100;

  // Convert to Snellen
  var snellenDenom = Math.round(20 * Math.pow(10, logMAR));
  var snellen = '20/' + snellenDenom;
  var decimal = Math.round(Math.pow(10, -logMAR) * 100) / 100;

  return { logMAR: logMAR, snellen: snellen, decimal: decimal, _exploratory: true };
}

/**
 * VA_AIOLSCI — multi-feature visual-acuity prediction for pseudophakic eyes.
 *
 *   logMAR ≈  β_M · (-log₁₀ MTFa)         ← MTFa baseline (Alarcon-style)
 *           + β_R · (-log₁₀ R/100)         ← AFC chance-aware recognition
 *           + α    · (1 - Q_factor)        ← Q-conditional discomfort
 *           + offset
 *
 * Default coefficients are calibrated so that, when the image is
 * artefact-free (Q≈1) and the recognition score is high (R≈100), the
 * formula reduces to Alarcon's empirical MTFa→logMAR mapping. As Q or R
 * drop, the predicted logMAR worsens by a clinically meaningful amount.
 *
 * Coefficients (β_M=0.5, β_R=0.3, α=0.2, offset=-0.2) are placeholders
 * that can be re-fit on collected human data. Pass `opts` with the same
 * names to override (e.g. opts.alpha = 0.4 for stronger Q sensitivity).
 *
 * Inputs:
 *   x.mtfa     — 0..1 (cell or vergence MTFa)
 *   x.rScore   — 0..100 (chance-aware recognition; iq.scoreHeuristic preferred)
 *   x.qFactor  — 0..1 (Q-factor; iq.qualityFactorCalibrated, else
 *                derive from qualityScoreHeuristic / scoreHeuristic, else 1)
 *
 * Returns { logMAR, snellen, decimal, breakdown:{mtfaTerm, rTerm, qTerm} }
 * or { logMAR: NaN } when inputs are not finite.
 *
 * Patent positioning : the novel contribution vs Alarcon is the
 * combination of recognition probability + quality factor in a single
 * VA prediction for pseudophakic eyes (cornea OPD + IOL OPD), not the
 * regression form per se.
 */
function predictVA_AIOLSCI(x, opts) {
  opts = opts || {};
  var betaM  = Number.isFinite(opts.betaM)  ? opts.betaM  : 0.5;
  var betaR  = Number.isFinite(opts.betaR)  ? opts.betaR  : 0.3;
  var alpha  = Number.isFinite(opts.alpha)  ? opts.alpha  : 0.2;
  var offset = Number.isFinite(opts.offset) ? opts.offset : -0.2;

  if (!x) return { logMAR: NaN };
  var mtfa = Number.isFinite(x.mtfa) ? Math.max(1e-3, x.mtfa) : NaN;
  var R    = Number.isFinite(x.rScore) ? Math.max(1, Math.min(100, x.rScore)) : NaN;
  var Q    = Number.isFinite(x.qFactor) ? Math.max(0, Math.min(1, x.qFactor)) : 1.0;

  if (!Number.isFinite(mtfa) || !Number.isFinite(R)) {
    return { logMAR: NaN, breakdown: null, _exploratory: true };
  }

  var mtfaTerm = betaM * (-Math.log10(mtfa));
  var rTerm    = betaR * (-Math.log10(R / 100));
  var qTerm    = alpha * (1 - Q);
  var logMAR   = mtfaTerm + rTerm + qTerm + offset;

  // Clamp to clinically plausible range
  if (logMAR < -0.30) logMAR = -0.30;
  if (logMAR >  1.50) logMAR =  1.50;

  var snellenDenom = Math.round(20 * Math.pow(10, logMAR));
  var decimal = Math.round(Math.pow(10, -logMAR) * 100) / 100;

  return {
    logMAR: logMAR,
    snellen: '20/' + snellenDenom,
    decimal: decimal,
    breakdown: { mtfaTerm: mtfaTerm, rTerm: rTerm, qTerm: qTerm, offset: offset },
    coeffs:    { betaM: betaM, betaR: betaR, alpha: alpha, offset: offset },
    _exploratory: true
  };
}

/**
 * predictedLogMARFromReading
 * --------------------------
 *
 * Sweep-based VA predictor (audit Round 4.3, P2).
 *
 * Given a set of measured / simulated readability scores at a fixed vergence
 * across multiple optotype sizes, return the logMAR threshold at which the
 * recognition score crosses a user-defined criterion (default 50, i.e. the
 * midpoint between chance and ceiling for a 5-AFC like Sloan).
 *
 *   VA(D) = logMAR such that R(D, logMAR) = criterion
 *
 * This is the formulation recommended by the audit (P2) as a defensible
 * VA prediction:
 *   - it does not bake in a hard-coded MTFa→logMAR table,
 *   - it does not depend on the multi-feature regression (β_M, β_R, α),
 *   - it directly mirrors the clinical psychometric procedure
 *     (find the smallest letter the patient can recognise).
 *
 * Inputs
 * ------
 *   points     : array of { logmar:Number, rScore:Number } samples at the
 *                same vergence. rScore is on a 0..100 scale (chance-aware
 *                recognition / scoreHeuristic). Order is irrelevant — the
 *                function sorts a copy by logmar ascending.
 *   criterion  : threshold in the same 0..100 scale (default 50).
 *
 * Behaviour
 * ---------
 *   - Filters out non-finite rScore values.
 *   - Returns NaN if fewer than 2 valid points remain.
 *   - If R is uniformly above criterion → returns the smallest logmar
 *     in the sweep (= "could read everything"; VA at least this good).
 *   - If R is uniformly below criterion → returns the largest logmar in
 *     the sweep (= "couldn't read anything"; VA at best this poor).
 *   - Otherwise: walks through adjacent pairs and returns the linearly
 *     interpolated logmar at the FIRST crossing of `criterion`.
 *
 * Returns
 * -------
 *   { logMAR, snellen, decimal, source:'sweep', criterion, nPoints,
 *     bracketed:Boolean }
 *   bracketed=true means a true crossing was found (i.e. R was both
 *   above and below criterion in the sweep). bracketed=false means we
 *   clamped to the sweep's lower or upper end.
 */
function predictedLogMARFromReading(points, criterion) {
  if (!points || !points.length) return { logMAR: NaN, source: 'sweep' };
  var T = Number.isFinite(criterion) ? criterion : 50;

  // Defensive copy + filter + sort by logmar ascending.
  var arr = [];
  for (var i = 0; i < points.length; i++) {
    var p = points[i];
    if (!p) continue;
    if (!Number.isFinite(p.logmar) || !Number.isFinite(p.rScore)) continue;
    arr.push({ logmar: p.logmar, rScore: p.rScore });
  }
  if (arr.length < 2) {
    return { logMAR: NaN, source: 'sweep', nPoints: arr.length, bracketed: false };
  }
  arr.sort(function (a, b) { return a.logmar - b.logmar; });

  // Quick scan for any value above / below criterion.
  var anyAbove = false, anyBelow = false;
  for (var k = 0; k < arr.length; k++) {
    if (arr[k].rScore >= T) anyAbove = true;
    else                    anyBelow = true;
  }

  var logMAR, bracketed;
  if (anyAbove && !anyBelow) {
    // Score never drops below T — clamp to smallest logmar (best case).
    logMAR = arr[0].logmar;
    bracketed = false;
  } else if (!anyAbove && anyBelow) {
    // Score never reaches T — clamp to largest logmar (worst case).
    logMAR = arr[arr.length - 1].logmar;
    bracketed = false;
  } else {
    // Walk adjacent pairs, return logmar at first crossing.
    logMAR = NaN;
    for (var j = 1; j < arr.length; j++) {
      var a = arr[j - 1], b = arr[j];
      var da = a.rScore - T;
      var db = b.rScore - T;
      // Sign change → crossing inside [a.logmar, b.logmar].
      if ((da >= 0 && db < 0) || (da < 0 && db >= 0)) {
        var denom = (da - db);
        if (Math.abs(denom) < 1e-12) {
          logMAR = 0.5 * (a.logmar + b.logmar);
        } else {
          var t = da / denom;     // fraction along [a,b] where R = T
          if (t < 0) t = 0;
          if (t > 1) t = 1;
          logMAR = a.logmar + t * (b.logmar - a.logmar);
        }
        break;
      }
    }
    bracketed = Number.isFinite(logMAR);
  }

  if (!Number.isFinite(logMAR)) {
    return { logMAR: NaN, source: 'sweep', nPoints: arr.length, bracketed: false };
  }

  // Round to 2 decimals — matches predictVAfromMTFa convention.
  logMAR = Math.round(logMAR * 100) / 100;

  var snellenDenom = Math.round(20 * Math.pow(10, logMAR));
  var decimal = Math.round(Math.pow(10, -logMAR) * 100) / 100;

  return {
    logMAR: logMAR,
    snellen: '20/' + snellenDenom,
    decimal: decimal,
    source: 'sweep',
    criterion: T,
    nPoints: arr.length,
    bracketed: bracketed,
    _exploratory: true
  };
}
