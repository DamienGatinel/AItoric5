// src/analysis/distanceRobustness.js
//
// Analyse de robustesse de la pose IOL pour la vision de loin.
//
// 47 fonctions couvrant :
//   - calcul des metriques distance (computeDistanceMetrics)
//   - statistiques (percentile, summariseNumericArray, mulberry32 PRNG)
//   - manipulation de pose (zeroPose, addPose, formatPoseShort, buildPoseGridFromRanges)
//   - labels anatomiques (nasal/temporal, horizontal/vertical)
//   - pose physiologique (buildPhysiologicBaselinePose, biometric fields)
//   - rendu canvas (drawPoseLineChart, drawPoseHeatmap, drawPoseMCHistogram)
//   - tables et sections HTML (buildMetricsRowHtml, buildPoseMainTableHTML,
//     _buildPCAxisSection, buildPoseConclusionHTML)
//   - presets et interactions (applyPosePreset, updateSimPoseFromCustom)
//
// Dependances runtime :
//   - APP.appState, APP.uiState
//   - document.getElementById, window.devicePixelRatio
//   - Nombreuses fonctions restant dans src/app-monolith.js
//
// Module de fonctionnalite complete (calcul + rendu + UI). A considerer pour
// obfuscation partielle si on veut proteger le calcul de robustesse sans
// impacter le rendu graphique.
//
// Extrait de src/app-monolith.js sans modification de code.

// ============================================================
//  DISTANCE-ONLY ROBUSTNESS HELPERS
// ============================================================

function computeDistanceMetrics(residual, grid, cfg, opticsWS, psfDL, apod, opticsSupport) {
  const N = cfg.gridN * cfg.gridN;
  // If opticsSupport is provided, delegate to the unified pipeline (mono or poly)
  if (opticsSupport) {
    var buffers = {
      r2: precomputeR2(grid.X, grid.Y, N),
      W: new Float64Array(N),
      psfPoly: opticsSupport.poly ? new Float64Array(opticsSupport.m * opticsSupport.m) : null,
      tmpResamp: opticsSupport.poly ? new Float64Array(opticsSupport.m * opticsSupport.m) : null
    };
    return computeOpticalMetricsAtVergence(residual, grid, cfg, 0, opticsSupport, opticsWS, apod, buffers);
  }
  // Legacy fallback: monochromatic standalone (kept for backward compat).
  // R362 audit: even this path must use the retinal-scale dispatcher; otherwise
  // v2 mode silently falls back to the historical (λ/nAq)*fEye formula.
  const pupilDx = grid.x[1] - grid.x[0];
  const nPadded = cfg.gridN * cfg.padFactor;
  const dxRetMm = (typeof computeRetinalPixelPitchMm === 'function')
    ? computeRetinalPixelPitchMm(cfg.wavelength, nPadded, pupilDx, cfg)
    : (((cfg.wavelength * 1e-6) / cfg.nAq) * cfg.fEye / (nPadded * pupilDx));
  const wavelengthUm = cfg.wavelength * 1e-3;
  const _scale = (typeof resolveRetinalScale === 'function') ? resolveRetinalScale(cfg) : null;
  const _fAngular = (_scale && Number.isFinite(+_scale.fAngularMm)) ? +_scale.fAngularMm : cfg.fEye;
  const vsSupport = getVSOTFSupport(psfDL, nPadded, dxRetMm, _fAngular, null);
  const psf = psfFromWavefront(residual, grid.mask, cfg.gridN, wavelengthUm, cfg.padFactor, opticsWS, apod);
  const otf = otfFromPsf(psf, nPadded, opticsWS);
  const vsotf = vsotfFromOtf(otf.re, otf.im, vsSupport);
  const mtf = mtfFromOtf(otf.re, otf.im, nPadded, opticsWS);
  const mtfXY = sampleMTFmeanXY(mtf, nPadded, dxRetMm, cfg.mtfFreqs, cfg);
  const mtfRad = sampleMTFradial(mtf, nPadded, dxRetMm, cfg.mtfFreqs, cfg.mtfrAngles || 64);
  const mtfa = sampleMTFa(mtf, nPadded, dxRetMm, cfg.mtfaMaxFreq || 50, cfg.mtfaStep || 5, cfg.mtfaAngles || 32);
  const strehl = strehlRatio(psf, psfDL);
  return {
    psf, mtf, dxRetMm, strehl,
    vsotf: vsotf.clipped, vsotfRaw: vsotf.raw, logVsotf: vsotf.log,
    mtf20: mtfXY[cfg.mtfFreqs[0]], mtf50: mtfXY[cfg.mtfFreqs[1]], mtf100: mtfXY[cfg.mtfFreqs[2]],
    mtfr20: mtfRad[cfg.mtfFreqs[0]], mtfr50: mtfRad[cfg.mtfFreqs[1]], mtfr100: mtfRad[cfg.mtfFreqs[2]],
    mtfa,
    ee10: encircledEnergy(psf, nPadded, dxRetMm, 10),
    ee20: encircledEnergy(psf, nPadded, dxRetMm, 20),
    ee50: encircledEnergy(psf, nPadded, dxRetMm, 50),
    haloRatio_25_150: haloRatio(psf, nPadded, dxRetMm, 25, 150),
  };
}

function percentile(sorted, p) {
  if (!sorted || sorted.length === 0) return NaN;
  if (sorted.length === 1) return sorted[0];
  const x = (sorted.length - 1) * p;
  const i0 = Math.floor(x), i1 = Math.min(sorted.length - 1, i0 + 1);
  return sorted[i0] * (1 - (x - i0)) + sorted[i1] * (x - i0);
}

function summariseNumericArray(values) {
  const arr = values.filter(Number.isFinite).slice().sort((a, b) => a - b);
  if (!arr.length) return null;
  const mean = arr.reduce((s, v) => s + v, 0) / arr.length;
  const variance = arr.reduce((s, v) => s + (v - mean) * (v - mean), 0) / arr.length;
  return { n: arr.length, mean, sd: Math.sqrt(variance), min: arr[0], p10: percentile(arr, 0.10), p25: percentile(arr, 0.25), p50: percentile(arr, 0.50), p75: percentile(arr, 0.75), p90: percentile(arr, 0.90), max: arr[arr.length - 1] };
}




// Deterministic seeded PRNG (Mulberry32) for reproducible Monte Carlo
function mulberry32(seed) {
  return function() {
    var t = seed += 0x6D2B79F5;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildPoseGridFromRanges(maxDecX, maxDecY, maxTiltX, maxTiltY, maxAxialMm) {
  // Auto-compute step sizes: aim for ~11 steps per axis (including 0)
  function makeSymRange(maxVal, preferredStep) {
    if (maxVal < 1e-9) return [0];
    var step = preferredStep;
    // Adjust step to get 7-15 steps per side
    var nSteps = Math.round(maxVal / step);
    if (nSteps < 3) step = maxVal / 4;
    if (nSteps > 12) step = maxVal / 8;
    var vals = [0];
    for (var v = step; v <= maxVal + 1e-9; v += step) {
      var rv = Math.round(v * 1000) / 1000;
      if (rv > 0) { vals.push(rv); vals.push(-rv); }
    }
    return vals.sort(function(a,b){ return a - b; });
  }

  var decXs = makeSymRange(maxDecX, 0.10);
  var decYs = makeSymRange(maxDecY, 0.10);
  var tiltXs = makeSymRange(maxTiltX, 1.0);
  var tiltYs = makeSymRange(maxTiltY, 1.0);
  var axialDs = makeSymRange(Number.isFinite(+maxAxialMm) ? +maxAxialMm : 0, 0.10);

  var seen = {};
  var poses = [];
  function pushPoseCandidate(dx, dy, tx, ty, dz, tag) {
    dz = Number.isFinite(+dz) ? +dz : 0;
    var key = dx.toFixed(4) + '|' + dy.toFixed(4) + '|' + tx.toFixed(4) + '|' + ty.toFixed(4)
      + '|' + dz.toFixed(4);
    if (seen[key]) return;
    seen[key] = true;
    poses.push({ decXmm: dx, decYmm: dy, rotDeg: 0, tiltXdeg: tx, tiltYdeg: ty,
      deltaELPmm: dz, _tag: tag || 'grid' });
  }

  // Nominal
  pushPoseCandidate(0, 0, 0, 0, 0, 'nominal');

  // 2D tilt grid (dec = 0)
  for (var ti = 0; ti < tiltXs.length; ti++) {
    for (var tj = 0; tj < tiltYs.length; tj++) {
      pushPoseCandidate(0, 0, tiltXs[ti], tiltYs[tj], 0, 'tilt2d');
    }
  }

  // 2D decentration grid (tilt = 0)
  for (var di = 0; di < decXs.length; di++) {
    for (var dj = 0; dj < decYs.length; dj++) {
      pushPoseCandidate(decXs[di], decYs[dj], 0, 0, 0, 'dec2d');
    }
  }

  // Independent axial section through the nominal optical ELP.  It is kept
  // separate from the 4-D lateral Monte-Carlo so the requested ± range stays
  // interpretable and does not multiply runtime combinatorially.
  for (var zi = 0; zi < axialDs.length; zi++) {
    pushPoseCandidate(0, 0, 0, 0, axialDs[zi], 'axial1d');
  }

  // ── Option A: combined 3-level grid (corners of 4D domain) ──
  var hasTilt = (maxTiltX > 1e-9 || maxTiltY > 1e-9);
  var hasDec  = (maxDecX > 1e-9 || maxDecY > 1e-9);
  if (hasTilt && hasDec) {
    var comboTX = [0], comboTY = [0], comboDX = [0], comboDY = [0];
    if (maxTiltX > 1e-9) { comboTX = [-maxTiltX, 0, maxTiltX]; }
    if (maxTiltY > 1e-9) { comboTY = [-maxTiltY, 0, maxTiltY]; }
    if (maxDecX > 1e-9)  { comboDX = [-maxDecX, 0, maxDecX]; }
    if (maxDecY > 1e-9)  { comboDY = [-maxDecY, 0, maxDecY]; }
    for (var a = 0; a < comboTX.length; a++)
      for (var b = 0; b < comboTY.length; b++)
        for (var c = 0; c < comboDX.length; c++)
          for (var d = 0; d < comboDY.length; d++)
            pushPoseCandidate(comboDX[c], comboDY[d], comboTX[a], comboTY[b], 0, 'combo');
  }

  // ── Option C: Monte Carlo sampling in 4D (deterministic, seeded PRNG) ──
  if (hasTilt && hasDec) {
    var nMC = 120;
    var rand = mulberry32(123456);
    for (var mi = 0; mi < nMC; mi++) {
      var rTX = maxTiltX > 1e-9 ? (rand() * 2 - 1) * maxTiltX : 0;
      var rTY = maxTiltY > 1e-9 ? (rand() * 2 - 1) * maxTiltY : 0;
      var rDX = maxDecX > 1e-9 ? (rand() * 2 - 1) * maxDecX : 0;
      var rDY = maxDecY > 1e-9 ? (rand() * 2 - 1) * maxDecY : 0;
      // Round to avoid too many near-duplicates
      rTX = Math.round(rTX * 100) / 100;
      rTY = Math.round(rTY * 100) / 100;
      rDX = Math.round(rDX * 1000) / 1000;
      rDY = Math.round(rDY * 1000) / 1000;
      pushPoseCandidate(rDX, rDY, rTX, rTY, 0, 'mc');
    }
  }

  return poses;
}




function fmtNum(v, digits) { return Number.isFinite(v) ? Number(v).toFixed(digits) : '\u2014'; }

function canonicalEyeSide(side) {
  var s = String(side || '').trim().toUpperCase();
  if (s === 'OD' || s === 'R' || s === 'RIGHT' || s === 'RE') return 'OD';
  if (s === 'OS' || s === 'OG' || s === 'L' || s === 'LEFT' || s === 'LE') return 'OS';
  return null;
}

function getLoadedEyeSide() {
  var store = null;
  try {
    store = (typeof APP !== 'undefined' && APP.appState && APP.appState.pentacam) ? APP.appState.pentacam
          : ((typeof window !== 'undefined' && window.appState && window.appState.pentacam) ? window.appState.pentacam
          : ((typeof window !== 'undefined' && window.pentacamStore) ? window.pentacamStore : null));
  } catch (_) {}
  if (!store) return null;
  return canonicalEyeSide(store.eyeSide)
      || canonicalEyeSide(store.elevation && store.elevation.eyeSide)
      || canonicalEyeSide(store.elevation && store.elevation.pupillaryAxis && store.elevation.pupillaryAxis.eyeSide);
}

function decXAnatomicalLabel(xmm) {
  // R151g raw-grid convention: Pentacam matrix +X is topographer image right
  // / patient-left. Therefore raw −X is temporal in OD, raw +X is temporal in OS.
  if (!Number.isFinite(xmm) || Math.abs(xmm) < 0.001) return '';
  var side = getLoadedEyeSide();
  if (!side) return '';
  if (side === 'OD') return xmm < 0 ? ' (temporal)' : ' (nasal)';
  return xmm > 0 ? ' (temporal)' : ' (nasal)';
}

function decYAnatomicalLabel(ymm) {
  if (!Number.isFinite(ymm) || Math.abs(ymm) < 0.001) return '';
  return ymm > 0 ? ' (superior)' : ' (inferior)';
}

function temporalSignXForEye() {
  var side = getLoadedEyeSide();
  if (side === 'OD') return -1;   // raw −X = temporal
  if (side === 'OS') return +1;   // raw +X = temporal
  return 0;
}

function tiltHorizontalAnatomicalLabel(tyDeg) {
  // IMPORTANT:
  // Dans ce moteur, le tilt horizontal nasal-temporal est porté par tiltYdeg,
  // pas par tiltXdeg.  buildIOLPoseMatrix() maps tiltYdeg to the lateral
  // component of the IOL normal.  A temporal-positive normal means the
  // temporal edge of the plane is posterior.
  if (!Number.isFinite(tyDeg) || Math.abs(tyDeg) < 0.01) return '';
  var sx = temporalSignXForEye();
  if (!sx) return '';
  return (sx * tyDeg > 0) ? ' (temporal post.)' : ' (nasal post.)';
}

function tiltVerticalAnatomicalLabel(txDeg) {
  // buildIOLPoseMatrix() maps normal.y≈-tiltXdeg.  Therefore negative
  // tiltXdeg means the normal leans superiorly and the superior edge is
  // posterior; positive tiltXdeg means inferior posterior.
  if (!Number.isFinite(txDeg) || Math.abs(txDeg) < 0.01) return '';
  return txDeg < 0 ? ' (superior post.)' : ' (inferior post.)';
}

function formatPoseShort(p) {
  if (!p) return '\u2014';
  var parts = [];
  parts.push('\u0394x=' + fmtNum(p.decXmm,2) + ' mm' + decXAnatomicalLabel(p.decXmm));
  parts.push('\u0394y=' + fmtNum(p.decYmm,2) + ' mm' + decYAnatomicalLabel(p.decYmm));
  parts.push('tiltH=' + fmtNum(p.tiltYdeg,1) + '\u00b0' + tiltHorizontalAnatomicalLabel(p.tiltYdeg));
  parts.push('tiltV=' + fmtNum(p.tiltXdeg,1) + '\u00b0' + tiltVerticalAnatomicalLabel(p.tiltXdeg));
  if (Number.isFinite(p.deltaELPmm) && (Math.abs(p.deltaELPmm) > 1e-6 || p._tag === 'axial1d')) {
    parts.push('\u0394ELP=' + fmtNum(p.deltaELPmm,2) + ' mm');
  }
  return parts.join(', ');
}

function zeroPose() {
  return { decXmm: 0, decYmm: 0, rotDeg: 0, tiltXdeg: 0, tiltYdeg: 0, deltaELPmm: 0 };
}

function addPose(a, b) {
  a = a || zeroPose();
  b = b || zeroPose();
  return {
    decXmm: (a.decXmm || 0) + (b.decXmm || 0),
    decYmm: (a.decYmm || 0) + (b.decYmm || 0),
    rotDeg: (a.rotDeg || 0) + (b.rotDeg || 0),
    tiltXdeg: (a.tiltXdeg || 0) + (b.tiltXdeg || 0),
    tiltYdeg: (a.tiltYdeg || 0) + (b.tiltYdeg || 0),
    deltaELPmm: (a.deltaELPmm || 0) + (b.deltaELPmm || 0)
  };
}

function togglePhysPosePanel() {
  var on = false;
  var el = document.getElementById('cfgPhysPoseEnable');
  if (el) on = !!el.checked;
  var panel = document.getElementById('cfgPhysPosePanel');
  if (panel) panel.style.display = on ? '' : 'none';
  var diagrams = document.getElementById('physPoseDiagrams');
  if (diagrams) diagrams.style.display = on ? '' : 'none';

  /* ── Auto-adjust tilt slider ranges in IOL Position Tolerance ── */
  var sliderTiltH = document.getElementById('iolPoseTiltX');
  var sliderTiltV = document.getElementById('iolPoseTiltY');
  var spanTiltH   = document.getElementById('iolPoseTiltXVal');
  var spanTiltV   = document.getElementById('iolPoseTiltYVal');
  if (sliderTiltH && sliderTiltV) {
    if (on) {
      /* Baseline enabled: small perturbations around physiological ~5°.
         Clinical studies show in-bag IOL tilt variability is ≈ ±2° */
      sliderTiltH.value = '2.0';
      sliderTiltV.value = '2.0';
    } else {
      /* Baseline disabled: allow wider exploration.
         Horizontal: up to 7° (covers physiological ~5° + margin).
         Vertical: ±3° (no physiological offset in vertical axis) */
      sliderTiltH.value = '7.0';
      sliderTiltV.value = '3.0';
    }
    if (spanTiltH) spanTiltH.textContent = '±' + parseFloat(sliderTiltH.value).toFixed(1) + '°';
    if (spanTiltV) spanTiltV.textContent = '±' + parseFloat(sliderTiltV.value).toFixed(1) + '°';
  }

  refreshSimPoseDisplay();
  notifyPhysPoseChanged('physiologic-pose-enable');
}

/* --- Safe parseFloat that doesn't corrupt zero values or decimal commas --- */
function parseFloatSafe(val, fallback) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : fallback;
  var s = String(val == null ? '' : val).trim();
  if (s.indexOf(',') >= 0 && s.indexOf('.') < 0) s = s.replace(',', '.');
  var v = parseFloat(s);
  return Number.isFinite(v) ? v : fallback;
}

function notifyPhysPoseChanged(reason) {
  try {
    if (typeof window !== 'undefined' && typeof window.invalidateOpticalCaches === 'function') {
      window.invalidateOpticalCaches(reason || 'physiologic-iol-pose');
    } else if (typeof document !== 'undefined' && typeof CustomEvent === 'function') {
      document.dispatchEvent(new CustomEvent('aiolsci:optics-config-changed', {
        detail: { reason: reason || 'physiologic-iol-pose' }
      }));
    }
  } catch (_) {}
}

function getPhysiologicPoseConfig() {
  var elEnable = inputEl('cfgPhysPoseEnable');
  var elMode   = selectEl('cfgPhysPoseMode');
  var elMax    = inputEl('cfgPhysMaxTiltDeg');
  var mode     = elMode ? elMode.value : 'population';

  return {
    enabled: !!(elEnable && elEnable.checked),
    mode: mode,
    maxTotalTiltDeg: Math.max(4, parseFloatSafe(elMax ? elMax.value : '10', 10))
  };
}

/* --- Panel switching for physiological pose modes --- */
function onPhysPoseModeChange() {
  var mode = (document.getElementById('cfgPhysPoseMode') || {}).value || 'population';
  var pop  = /** @type {HTMLElement|null} */ (document.getElementById('cfgPhysPosePopPanel'));
  var bio  = /** @type {HTMLElement|null} */ (document.getElementById('cfgPhysPoseBioPanel'));
  var cust = /** @type {HTMLElement|null} */ (document.getElementById('cfgPhysPoseCustPanel'));
  var pent = /** @type {HTMLElement|null} */ (document.getElementById('cfgPhysPosePentacamPanel'));
  if (pop)  pop.style.display  = (mode === 'population') ? '' : 'none';
  if (bio)  bio.style.display  = (mode === 'biometric')  ? '' : 'none';
  if (cust) cust.style.display = (mode === 'custom')     ? '' : 'none';
  if (pent) pent.style.display = (mode === 'pentacam')   ? '' : 'none';
  if (mode === 'pentacam' && typeof refreshPentacamPoseStatus === 'function') {
    refreshPentacamPoseStatus();
  }
  refreshSimPoseDisplay();
  notifyPhysPoseChanged('physiologic-pose-mode');
}


function _r164LimbusRingTiltHVFromPose(ringTilt, pose) {
  // R164b — Pentacam patient-specific IOL plane should follow the fitted
  // limbus/capsular-bag plane when it is available and quality-approved.
  // κ remains exposed diagnostically and used as fallback only.  Components
  // returned here are eye-frame normal-lean H/V values:
  //   h > 0 normal leans temporally; v > 0 normal leans superiorly.
  if (!ringTilt) return null;
  var n = ringTilt.normal_eye || ringTilt.normalEye || ringTilt.normal
       || (pose && (pose.ringTiltNormal_eye || pose.ringTiltNormalEye || pose.ringTiltNormal));
  if (n && Number.isFinite(+n.x) && Number.isFinite(+n.y) && Number.isFinite(+n.z) && Math.abs(+n.z) > 1e-9) {
    return {
      h: Math.atan2(+n.x, +n.z) * 180 / Math.PI,
      v: Math.atan2(+n.y, +n.z) * 180 / Math.PI,
      source: 'limbus_ring_plane_normal'
    };
  }
  var a = Number(ringTilt.alpha_deg != null ? ringTilt.alpha_deg : (pose && pose.ringTiltAlpha_deg));
  var ax = Number(ringTilt.alpha_axis_deg != null ? ringTilt.alpha_axis_deg
                  : (ringTilt.axis_deg != null ? ringTilt.axis_deg : (pose && pose.ringTiltAxis_deg)));
  if (Number.isFinite(a) && Number.isFinite(ax)) {
    var r = ax * Math.PI / 180;
    // alpha_axis_deg is a plane-gradient / rise direction.  The normal leans
    // in the opposite lateral direction.
    return {
      h: -a * Math.cos(r),
      v: -a * Math.sin(r),
      source: 'limbus_ring_plane_gradient_to_normal'
    };
  }
  return null;
}

/* --- Round 44 (2026-05-23) — Patient-specific (Pentacam) mode helpers --- */
//
// Reads APP.appState.pentacam.elevation.pupillaryAxis (κ + axis, eye-frame)
// and the current biometry (ACD, AL, K_mean, LT, WTW, A_const) to compute :
//   ELP via window.gatinelELP.predict (with SIMPLE Tier 1/2/3 fallback when
//   LT/WTW/CCT are missing — degrades gracefully per Gatinel SIMPLE design).
//   decTemporal_mm = ELP × sin(κ) × cos(axis_rad)
//   tiltTemporal_deg = κ × cos(axis_rad)
// Returns null if pupillaryAxis is unavailable. Caller falls back to Population.
function getPentacamPoseFromStore() {
  try {
    // Round 44d (2026-05-23) — robust store access with diagnostic logs.
    // CRITICAL : in AIOLSci the global APP is just `const APP = window;`, so
    // APP.appState === window.appState (NOT window.APP.appState). Earlier
    // R44d versions read the wrong path and got `pose=null` even though the
    // store was correctly populated. R44e (2026-05-23) uses window.appState
    // and falls back to window.pentacamStore (the same shared mutable object).
    var elev = null;
    try {
      elev = (window.appState && window.appState.pentacam
              && window.appState.pentacam.elevation) || null;
    } catch (eS1) {}
    if (!elev) {
      try {
        elev = (window.pentacamStore && window.pentacamStore.elevation) || null;
      } catch (eS2) {}
    }
    if (!elev) {
      return null;  // expected before first Pentacam load
    }
    var storeEyeSide = null;
    try {
      storeEyeSide = canonicalEyeSide(window.appState && window.appState.pentacam && window.appState.pentacam.eyeSide)
                  || canonicalEyeSide(window.pentacamStore && window.pentacamStore.eyeSide);
    } catch (_) {}
    var pa = elev.pupillaryAxis || null;
    var lg = elev.limbusGeometry || null;
    var poseEyeSide = canonicalEyeSide(pa && pa.eyeSide) || canonicalEyeSide(elev.eyeSide) || storeEyeSide;
    if (!pa || !pa.ok) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[getPentacamPoseFromStore R44d] elevation present but pupillaryAxis missing/not-ok :',
                     pa, '(elevation keys :', Object.keys(elev || {}).join(','), ')');
      }
      return null;
    }
    // Gather biometry for ELP prediction (still needed for ACD reference,
    // even though the IOL position now uses limbus coordinates rather than
    // ELP·sin(κ)).
    var bio = null;
    try {
      // R44e — APP = window, so APP.appState.biometry === window.appState.biometry
      bio = (window.appState && window.appState.biometry) || null;
    } catch (_) {}
    var AL = (bio && Number.isFinite(bio.AL_mm)) ? bio.AL_mm
             : parseFloatSafe((document.getElementById('cfgAL') || {}).value, NaN);
    var K  = (bio && Number.isFinite(bio.K_mean_D)) ? bio.K_mean_D
             : (pa.R_used_mm ? (1000 * 0.3375 / pa.R_used_mm) : NaN);
    var ACD = (bio && Number.isFinite(bio.ACD_mm)) ? bio.ACD_mm
              : pa.ACD_used_mm;
    var LT = (bio && Number.isFinite(bio.LT_mm)) ? bio.LT_mm : undefined;
    var WTW = (bio && Number.isFinite(bio.WTW_mm)) ? bio.WTW_mm : undefined;
    var CCT = (bio && Number.isFinite(bio.CCT_um)) ? bio.CCT_um : undefined;
    var Aconst = (bio && Number.isFinite(bio.A_const)) ? bio.A_const : 118.7;
    var ELP_mm = NaN;
    var elpSource = 'not computed';
    if (Number.isFinite(AL) && Number.isFinite(K) && Number.isFinite(ACD)) {
      var bioForELP = { AL_mm: AL, K_mean_D: K, ACD_mm: ACD, A_const: Aconst };
      if (Number.isFinite(LT))  bioForELP.LT_mm = LT;
      if (Number.isFinite(WTW)) bioForELP.WTW_mm = WTW;
      if (Number.isFinite(CCT)) bioForELP.CCT_um = CCT;
      if (typeof window.gatinelELP === 'object' && window.gatinelELP
          && typeof window.gatinelELP.predict === 'function') {
        try {
          var elpRaw = window.gatinelELP.predict(bioForELP, { model: 'auto' });
          var elp = (typeof window.toOpticalELPResult === 'function')
            ? window.toOpticalELPResult(elpRaw) : elpRaw;
          if (elp && Number.isFinite(elp.E_mm)) {
            ELP_mm = elp.E_mm;
            elpSource = (elp.model_id || elp.source || 'gatinelELP') + ' · optical principal plane';
          }
        } catch (eELP) {}
      }
      if (!Number.isFinite(ELP_mm)) {
        ELP_mm = ACD + 0.7;
        elpSource = 'ACD+0.7 fallback';
      }
    }
    // ---- Round 44b/R164b : IOL POSITION = LIMBUS CENTER,
    //      IOL TILT = LIMBUS/CAPSULAR-BAG PLANE when quality-approved ----
    // The capsular bag is centred on the corneal limbus, not on the pupillary
    // axis.  Its axial plane is therefore represented by the fitted limbus
    // ring when that fit is valid; κ remains the fallback and diagnostic
    // pupillary-axis tilt.  Values below are eye-frame H/V normal-lean
    // components (+H temporal, +V superior) until converted to raw-grid pose
    // by buildPhysiologicBaselinePose()/support iolPose.
    var DEG2RAD = Math.PI / 180;
    var kappaTemporalTiltDeg = pa.kappa_deg * Math.cos(pa.kappa_axis_deg * DEG2RAD);
    var kappaVerticalTiltDeg = pa.kappa_deg * Math.sin(pa.kappa_axis_deg * DEG2RAD);
    var temporalTiltDeg = kappaTemporalTiltDeg;
    var verticalTiltDeg = kappaVerticalTiltDeg;
    var tiltSource = 'kappa_pupillary_axis_fallback';
    var temporalDecMm, decY_mm, posSource;
    if (lg && lg.center_mm && Number.isFinite(lg.center_mm.x) && Number.isFinite(lg.center_mm.y)) {
      temporalDecMm = lg.center_mm.x;    // eye-frame +X = TEMPORAL
      decY_mm       = lg.center_mm.y;
      posSource     = 'limbus_center';
    } else {
      // Fallback : legacy ELP·sin(κ) (pre-Round-44b model). Used if the
      // limbus center extraction failed (e.g. masked ELE grid).
      if (Number.isFinite(ELP_mm)) {
        var d_total = ELP_mm * Math.sin(pa.kappa_deg * DEG2RAD);
        temporalDecMm = d_total * Math.cos(pa.kappa_axis_deg * DEG2RAD);
        decY_mm       = d_total * Math.sin(pa.kappa_axis_deg * DEG2RAD);
        posSource = 'ELP·sin(κ) fallback (no limbus center)';
      } else {
        return { ok: false, reason: 'limbus center & ELP both unavailable' };
      }
    }
    var ringTilt = (lg && lg.ring_tilt && lg.ring_tilt.ok) ? lg.ring_tilt : null;
    var ringHV = _r164LimbusRingTiltHVFromPose(ringTilt, null);
    if (ringHV) {
      temporalTiltDeg = ringHV.h;
      verticalTiltDeg = ringHV.v;
      tiltSource = ringHV.source;
    }
    return {
      ok: true,
      kappa_deg: pa.kappa_deg,
      kappa_axis_deg: pa.kappa_axis_deg,
      kappaTemporalTiltDeg: kappaTemporalTiltDeg,
      kappaVerticalTiltDeg: kappaVerticalTiltDeg,
      temporalTiltDeg: temporalTiltDeg,
      verticalTiltDeg: verticalTiltDeg,
      tiltSource: tiltSource,
      temporalDecMm: temporalDecMm,
      decYmm: decY_mm,
      ELP_mm: ELP_mm,
      elpSource: elpSource,
      eyeSide: poseEyeSide || null,
      method: pa.method,
      chord_mm: pa.chord_mm,
      pupilOffset_eye_mm: pa.pupilOffset_eye_mm || null,
      pupilOffset_grid_mm: pa.pupilOffset_grid_mm || null,
      cornealCrossing_eye_mm: pa.corneal_crossing_mm || null,
      cornealCrossing_grid_mm: pa.corneal_crossing_grid_mm || null,
      R_used_mm: pa.R_used_mm,
      ACD_used_mm: pa.ACD_used_mm,
      // Round 44b cross-check fields
      limbusCenter_eye_mm: lg ? lg.center_mm : null,
      limbusOffsetChord_mm: lg ? lg.offset_chord_mm : null,
      limbusOffsetAxis_deg: lg ? lg.offset_axis_deg : null,
      limbusBboxWidth_mm: lg ? lg.width_mm : null,
      limbusBboxHeight_mm: lg ? lg.height_mm : null,
      // R191 — propagate the authoritative limbus radius (R189 = Pentacam
      // Cornea-Edge fit when shipped, R190 = interpalpebral Kåsa otherwise,
      // findLimbusRingTilt envelope as last resort). All 3D renderers (Eye
      // Globe, Anterior Segment, IOL placement) and the toric overlay now
      // pick this up via pose.limbusRadius_mm instead of reconstructing it
      // from the lid-truncated bbox.
      limbusRadius_mm: (lg && Number.isFinite(lg.R_mean_mm)) ? lg.R_mean_mm : null,
      limbusSource:    lg ? (lg.center_source || null) : null,
      ringTiltAlpha_deg: ringTilt ? ringTilt.alpha_deg : null,
      ringTiltAxis_deg: ringTilt ? ringTilt.alpha_axis_deg : null,
      ringTiltNormal_eye: ringTilt ? (ringTilt.normal_eye || null) : null,
      ringTiltGradient_eye: ringTilt ? (ringTilt.gradient || null) : null,
      ringTiltRMS_mm: ringTilt ? ringTilt.rms_residual_mm : null,
      positionSource: posSource,
      bioForELP: Number.isFinite(ELP_mm) ? {
        AL_mm: AL, K_mean_D: K, ACD_mm: ACD, A_const: Aconst,
        LT_mm: LT, WTW_mm: WTW, CCT_um: CCT
      } : null
    };
  } catch (e) {
    return null;
  }
}

function refreshPentacamPoseStatus() {
  var statusEl = document.getElementById('cfgPhysPosePentacamStatus');
  var noteEl   = document.getElementById('cfgPhysPosePentacamFallbackNote');
  if (!statusEl) {
    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[refreshPentacamPoseStatus R44d] #cfgPhysPosePentacamStatus element not found — panel HTML missing?');
    }
    return;
  }
  // Diagnostic : also probe the raw store so we can tell the user WHY the
  // pose is null when it's null. R44e — read window.appState (NOT
  // window.APP.appState) because in AIOLSci `const APP = window`.
  var diag = {
    hasAppState:        !!window.appState,
    hasPentacam:        !!(window.appState && window.appState.pentacam),
    hasElevation:       !!(window.appState && window.appState.pentacam && window.appState.pentacam.elevation),
    hasPupillaryAxis:   !!(window.appState && window.appState.pentacam && window.appState.pentacam.elevation
                            && window.appState.pentacam.elevation.pupillaryAxis),
    hasLimbusGeometry:  !!(window.appState && window.appState.pentacam && window.appState.pentacam.elevation
                            && window.appState.pentacam.elevation.limbusGeometry),
    fallback_pentacamStore: !!window.pentacamStore
  };
  var p = getPentacamPoseFromStore();
  if (typeof console !== 'undefined' && console.info) {
    console.info('[refreshPentacamPoseStatus R44d] called : pose=' + (p ? (p.ok ? 'OK' : 'incomplete (' + p.reason + ')') : 'null')
                 + ', store : ' + JSON.stringify(diag));
  }
  if (!p) {
    if (!diag.hasElevation) {
      statusEl.innerHTML = '<em>Load a Pentacam CSV to populate this panel.</em>';
    } else if (!diag.hasPupillaryAxis) {
      statusEl.innerHTML = '<em>Pentacam loaded but pupillary axis not computed. Required inputs : pupil offset (XPupil/YPupil), ACD, and K. Check console for missing fields.</em>';
    } else {
      statusEl.innerHTML = '<em>Pentacam loaded and κ computed, but pose composition failed. See console for diagnostics.</em>';
    }
    if (noteEl) noteEl.style.display = 'none';
    return;
  }
  if (!p.ok) {
    statusEl.innerHTML = '<em>Pentacam &kappa; available but ' + (p.reason || 'biometry incomplete') + '.</em><br/>'
      + 'Falling back to Population defaults (5&deg; / 0.25 mm) until biometry is filled.';
    if (noteEl) {
      noteEl.style.display = '';
      noteEl.innerHTML = 'Need : AL, K, ACD (plus optionally LT/WTW/CCT for refined ELP).';
    }
    return;
  }

  // R154a — keep the Custom fields synchronised for transparency, but do not
  // force the active pose mode during routine status refreshes. This requires
  // support/poseIntegration.js to be loaded by index.html.
  try {
    if (typeof applyPentacamPoseToPhysPose === 'function') {
      applyPentacamPoseToPhysPose({ mirrorOnly: true, forceMode: false });
    }
  } catch (_) {}

  // R74 — Plain-English clinical narrative. Targeted at the average surgeon
  // who has heard of angle κ and wants to understand what the simulation
  // accounts for, without being buried in convention notes.
  var sideName, sideAbbr, dirX, dirXneg;
  var poseSide = canonicalEyeSide(p.eyeSide);
  if (poseSide === 'OD') {
    sideName = 'Right eye'; sideAbbr = 'OD';
    dirX = 'temporal'; dirXneg = 'nasal';
  } else if (poseSide === 'OS') {
    sideName = 'Left eye';  sideAbbr = 'OS';
    dirX = 'temporal'; dirXneg = 'nasal';
  } else {
    sideName = 'Eye'; sideAbbr = '?';
    dirX = 'horizontal (+)'; dirXneg = 'horizontal (−)';
  }
  // Convert eye-frame X (temporal+) signed values to anatomical phrasing.
  function fmtMm(v) { return Number.isFinite(v) ? Math.abs(v).toFixed(2) : '—'; }
  function fmtDeg(v) { return Number.isFinite(v) ? Math.abs(v).toFixed(1) : '—'; }
  function dirOfX(v)   { return v >= 0 ? dirX : dirXneg; }
  function dirOfY(v)   { return v >= 0 ? 'superior' : 'inferior'; }

  // Pupil center in eye-frame : recovered from chord α + κ axis.
  // chord_mm = pupil offset chord (this is the patient's chord α).
  var pupilX = null, pupilY = null;
  if (Number.isFinite(p.chord_mm) && Number.isFinite(p.kappa_axis_deg)) {
    pupilX = p.chord_mm * Math.cos(p.kappa_axis_deg * Math.PI / 180);
    pupilY = p.chord_mm * Math.sin(p.kappa_axis_deg * Math.PI / 180);
  }

  // R138 — Patient-specific orientation rendered as a clean value list.
  // Style aligned with the rest of the app (navy #0f3460 headings, slate
  // labels, monospace values). No purple. One row per parameter, with the
  // parenthetical clinical definition kept short.
  function _row(label, hint, value) {
    return '<div style="display:flex; justify-content:space-between; gap:14px; '
         + 'padding:4px 0; border-bottom:1px dashed #cbd5e1; font-size:0.85em;">'
         + '<span style="color:#475569;">' + label
         + (hint ? ' <span style="color:#94a3b8; font-size:0.92em;">(' + hint + ')</span>' : '')
         + '</span>'
         + '<span style="font-weight:600; color:#0f172a; font-family:\'SF Mono\',Menlo,Consolas,monospace;">'
         + value + '</span>'
         + '</div>';
  }
  function _val2(v, unit) {
    return Number.isFinite(v)
      ? (Math.abs(v) < 1e-4 ? '0' : v.toFixed(2)) + (unit ? ' ' + unit : '')
      : '—';
  }
  function _val3(v, unit) {
    return Number.isFinite(v)
      ? (Math.abs(v) < 1e-4 ? '0' : v.toFixed(3)) + (unit ? ' ' + unit : '')
      : '—';
  }
  function _vec(x, y, isX) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return '—';
    var sx = Math.abs(x).toFixed(2) + ' ' + (x >= 0 ? dirX : dirXneg);
    var sy = Math.abs(y).toFixed(2) + ' ' + (y >= 0 ? 'sup.' : 'inf.');
    return sx + ' · ' + sy;
  }

  var html = '';
  html += '<div style="font-weight:600; color:#0f3460; margin-bottom:8px;">'
       + 'Patient-specific orientation &mdash; ' + sideName + ' (' + sideAbbr + ')</div>';

  html += '<div style="margin-bottom:6px;">';

  // κ (angle entre PA et VA)
  html += _row('Angle &kappa;',
               'pupillary axis vs visual axis',
               Number.isFinite(p.kappa_deg)
                 ? p.kappa_deg.toFixed(1) + '&deg; @ ' + fmtDeg(p.kappa_axis_deg) + '&deg;'
                 : '—');

  // chord α (distance pupille → vertex)
  html += _row('Chord &alpha;',
               'pupil centre &rarr; vertex',
               _val2(p.chord_mm, 'mm'));

  // chord μ (distance limbe → vertex)
  html += _row('Chord &mu;',
               'limbus centre &rarr; vertex',
               _val2(p.limbusOffsetChord_mm, 'mm'));

  // Pupil offset (eye-frame X/Y) with anatomical direction
  html += _row('Pupil centre vs vertex',
               'eye frame',
               _vec(pupilX, pupilY, true));

  // Limbus offset (eye-frame X/Y)
  if (p.limbusCenter_eye_mm) {
    html += _row('Limbus centre vs vertex',
                 'eye frame',
                 _vec(p.limbusCenter_eye_mm.x, p.limbusCenter_eye_mm.y, true));
  }

  // Modeled IOL decentration (the values fed to sampleImplant)
  html += _row('IOL decentration modeled',
               'capsular bag &asymp; limbus',
               _vec(p.temporalDecMm, p.decYmm, true));

  // Tilt components in clinical phrasing
  if (Number.isFinite(p.temporalTiltDeg) && Number.isFinite(p.verticalTiltDeg)) {
    var tH = Math.abs(p.temporalTiltDeg).toFixed(1) + '&deg; '
           + (p.temporalTiltDeg >= 0 ? dirX : dirXneg);
    var tV = Math.abs(p.verticalTiltDeg).toFixed(1) + '&deg; '
           + (p.verticalTiltDeg >= 0 ? 'sup.' : 'inf.');
    html += _row('IOL tilt modeled',
                 'horizontal &middot; vertical',
                 tH + ' · ' + tV);
  }

  // ELP (Gatinel-predicted, or fallback explicitly labelled)
  if (Number.isFinite(p.ELP_mm)) {
    var elpSrc = p.elpSource || '';
    var elpLbl = /gatinel/i.test(elpSrc) ? 'Gatinel predicted'
               : /acd\+0\.7/i.test(elpSrc) ? 'ACD + 0.7 mm fallback'
               : (elpSrc || 'unknown source');
    html += _row('ELP',
                 elpLbl,
                 p.ELP_mm.toFixed(2) + ' mm');
  }

  html += '</div>';

  // R139b — Petit texte explicatif sous la liste : rappelle ce que représentent
  // ces paramètres et invite l'utilisateur à cliquer sur « Run anterior segment
  // reconstruction » pour la scène 3D détaillée.
  html += '<div style="margin-top:8px; padding:8px 10px; background:#f8fafc; border-left:3px solid #0f3460; '
       + 'border-radius:0 4px 4px 0; font-size:0.8em; color:#475569; line-height:1.5;">'
       + 'These values describe the patient‑specific geometry that drives the IOL pose used by the '
       + 'simulator: the &kappa; angle separates the pupillary axis from the visual axis, the chords '
       + '&alpha; and &mu; locate the pupil and limbus centres relative to the corneal vertex, and the '
       + 'modeled IOL decentration / tilt follow from those measurements. '
       + 'Click <strong style="color:#0f3460;">Run anterior segment reconstruction</strong> in the '
       + 'IOL&nbsp;ORIENTATION block for the full 3D scene (cornea, chamber, iris, IOL) and the eye‑globe view.'
       + '</div>';

  // ── Geometric cross-check (collapsed by default, neutral colors) ─────
  if (p.ringTiltAlpha_deg != null) {
    var diff = Math.abs(p.ringTiltAlpha_deg - p.kappa_deg);
    var diffColor = (diff < 1.5) ? '#059669' : (diff < 3.0) ? '#d97706' : '#dc2626';
    var diffMsg = (diff < 1.5) ? 'good agreement &mdash; consistent eye-rotation hypothesis'
                : (diff < 3.0) ? 'moderate disagreement &mdash; irregular cornea or eccentric pupil'
                               : 'large disagreement &mdash; check data quality';
    html += '<details style="margin-top:8px;">'
         +   '<summary style="font-size:0.8em; color:#0f3460; cursor:pointer; user-select:none; font-weight:600;">'
         +     'Geometric cross-check &mdash; limbus ring tilt vs &kappa;</summary>'
         +   '<div style="font-size:0.8em; color:#334155; padding:6px 0 0 8px; line-height:1.5;">'
         +     'Limbus ring tilt &alpha;<sub>ring</sub> = <strong>' + p.ringTiltAlpha_deg.toFixed(2) + '&deg;</strong> '
         +     '@ axis ' + p.ringTiltAxis_deg.toFixed(1) + '&deg; (plane-fit RMS '
         +     p.ringTiltRMS_mm.toFixed(3) + ' mm). '
         +     '<span style="color:' + diffColor + ';">|&alpha;<sub>ring</sub> &minus; &kappa;| = <strong>'
         +     diff.toFixed(2) + '&deg;</strong> &mdash; ' + diffMsg + '.</span>'
         +   '</div>'
         + '</details>';
  }

  statusEl.innerHTML = html;
  if (noteEl) noteEl.style.display = 'none';
}

function inferKappaFromChordAlpha(chordAlphaMm, RcorneaMm, ACDmm) {
  // Round 44i audit fix — chord-α is an angular separation between the
  // pupillary/optical axis and the visual axis.  The correct spherical
  // denominator is R - ACD, not R.  If ACD is unavailable, keep the legacy
  // R denominator as an explicit fallback rather than silently mixing models.
  var chord = Math.abs(parseFloatSafe(chordAlphaMm, NaN));
  var R = parseFloatSafe(RcorneaMm, NaN);
  var ACD = parseFloatSafe(ACDmm, NaN);
  if (!Number.isFinite(chord) || !Number.isFinite(R) || R <= 0) {
    return { ok: false, deg: 0, denominator_mm: NaN, source: 'invalid_inputs' };
  }
  var denom = R;
  var source = 'legacy_chord_over_R_fallback_no_ACD';
  if (Number.isFinite(ACD) && ACD > 0 && ACD < R - 0.25) {
    denom = R - ACD;
    source = 'spherical_kappa_chord_over_R_minus_ACD';
  }
  return {
    ok: true,
    deg: Math.atan(chord / denom) * (180 / Math.PI),
    denominator_mm: denom,
    source: source
  };
}

/* --- Biometric: infer tilt & decentration from patient measurements --- */
function onBiometricFieldChange() {
  var chordMu    = parseFloatSafe((document.getElementById('cfgPhysBioChordMu') || {}).value, 0.25);
  var chordAlpha = parseFloatSafe((document.getElementById('cfgPhysBioChordAlpha') || {}).value, 0.45);
  var lensTilt   = parseFloatSafe((document.getElementById('cfgPhysBioLensTilt') || {}).value, NaN);
  var Rcornea    = parseFloatSafe((document.getElementById('cfgPhysBioRcornea') || {}).value, 7.8);
  var ACDbio     = parseFloatSafe((document.getElementById('cfgPhysBioACD') || {}).value, NaN);

  // Infer tilt: use lens tilt if explicitly measured (including 0°), otherwise
  // compute κ ≈ atan(chordα / (Rcornea - ACD)).
  var inferredTilt, inferredSource = 'measured_lens_tilt';
  if (Number.isFinite(lensTilt)) {
    inferredTilt = lensTilt;
  } else {
    var inf = inferKappaFromChordAlpha(chordAlpha, Rcornea, ACDbio);
    inferredTilt = inf.deg;
    inferredSource = inf.source;
  }
  // Decentration = chord mu directly (Simpson et al. 2026: IOL dec ≈ chord mu postop)
  var inferredDec = chordMu;

  // Update summary
  var sumEl = document.getElementById('cfgPhysBioSummary');
  if (sumEl) {
    sumEl.innerHTML = '&rarr; Inferred tilt: ' + inferredTilt.toFixed(1) + '\u00b0'
      + ' | Decentration: ' + inferredDec.toFixed(2) + ' mm temporal'
      + (inferredSource && inferredSource !== 'measured_lens_tilt'
          ? ' <span style="color:#777;">(' + inferredSource.replace(/_/g, ' ') + ')</span>'
          : '');
  }
  refreshSimPoseDisplay();
  notifyPhysPoseChanged('physiologic-biometric-pose');
}

function buildPhysiologicBaselinePose() {
  var cfg = getPhysiologicPoseConfig();
  if (!cfg.enabled) return zeroPose();

  var sx = temporalSignXForEye();
  if (!sx) return zeroPose(); // eye side unknown -> no side-aware baseline

  var temporalTiltDeg = 5.0;
  var temporalDecMm   = 0.25;
  var verticalTiltDeg = 0;
  var decYmm          = 0;

  if (cfg.mode === 'population') {
    // ① Population defaults
    var elAlpha = inputEl('cfgPhysAlphaDeg');
    var elDec   = inputEl('cfgPhysTemporalDecMm');
    temporalTiltDeg = parseFloatSafe(elAlpha ? elAlpha.value : '5', 5);
    temporalDecMm   = parseFloatSafe(elDec ? elDec.value : '0.25', 0.25);
  } else if (cfg.mode === 'biometric') {
    // ② Biometric: infer from patient data
    var chordMu    = parseFloatSafe((document.getElementById('cfgPhysBioChordMu') || {}).value, 0.25);
    var chordAlpha = parseFloatSafe((document.getElementById('cfgPhysBioChordAlpha') || {}).value, 0.45);
    var lensTilt   = parseFloatSafe((document.getElementById('cfgPhysBioLensTilt') || {}).value, NaN);
    var Rcornea    = parseFloatSafe((document.getElementById('cfgPhysBioRcornea') || {}).value, 7.8);
    var ACDbio     = parseFloatSafe((document.getElementById('cfgPhysBioACD') || {}).value, NaN);

    if (Number.isFinite(lensTilt)) {
      temporalTiltDeg = lensTilt;
    } else {
      var infBio = inferKappaFromChordAlpha(chordAlpha, Rcornea, ACDbio);
      temporalTiltDeg = infBio.deg;
    }
    temporalDecMm = chordMu;
  } else if (cfg.mode === 'custom') {
    // ③ Custom: free entry (already side-aware values)
    var tH = parseFloatSafe((document.getElementById('cfgPhysCustTiltH') || {}).value, 0);
    var tV = parseFloatSafe((document.getElementById('cfgPhysCustTiltV') || {}).value, 0);
    var dX = parseFloatSafe((document.getElementById('cfgPhysCustDecX') || {}).value, 0);
    var dY = parseFloatSafe((document.getElementById('cfgPhysCustDecY') || {}).value, 0);
    // Custom mode: inputs are expressed in anatomical terms (temporal+/superior+),
    // then converted to the internal eye-side-aware sign convention via sx.
    return {
      decXmm: sx * dX,
      decYmm: dY,
      rotDeg: 0,
      tiltXdeg: -tV,
      tiltYdeg: sx * tH
    };
  } else if (cfg.mode === 'pentacam') {
    // ④ Patient-specific (Pentacam) — Round 44 (2026-05-23)
    // Read κ + axis from APP.appState.pentacam.elevation.pupillaryAxis (computed
    // by pentacamParser at import) and compose ELP × sin(κ) decentration + κ
    // tilt. Inputs are eye-frame (+X = TEMPORAL) — caller converts via sx
    // below the if-chain. Falls back to Population defaults if unavailable.
    var p = (typeof getPentacamPoseFromStore === 'function') ? getPentacamPoseFromStore() : null;
    if (p && p.ok) {
      temporalTiltDeg = p.temporalTiltDeg;
      temporalDecMm   = p.temporalDecMm;
      verticalTiltDeg = p.verticalTiltDeg;
      decYmm          = p.decYmm;
    } else {
      // Fallback to Population defaults if Pentacam data unavailable / biometry
      // incomplete. The UI panel shows a fallback notice in this case.
      var elAlphaP = inputEl('cfgPhysAlphaDeg');
      var elDecP   = inputEl('cfgPhysTemporalDecMm');
      temporalTiltDeg = parseFloatSafe(elAlphaP ? elAlphaP.value : '5', 5);
      temporalDecMm   = parseFloatSafe(elDecP ? elDecP.value : '0.25', 0.25);
    }
  }

  // IMPORTANT:
  // Horizontal naso-temporal AP tilt is internally tiltYdeg.
  // tiltYdeg follows the lateral component of the IOL normal in the raw grid.
  // Temporal posterior / temporal normal lean:
  //   OD (−X = temporal) => tiltY < 0
  //   OS (+X = temporal) => tiltY > 0
  return {
    decXmm: sx * temporalDecMm,
    decYmm: decYmm,
    rotDeg: 0,
    tiltXdeg: -verticalTiltDeg,
    tiltYdeg: sx * temporalTiltDeg
  };
}

function clampPoseToClinicalRange(p) {
  var q = Object.assign({}, p || zeroPose());
  var lim = getPhysiologicPoseConfig().maxTotalTiltDeg || 10;
  var tx = Number(q.tiltXdeg || 0);
  var ty = Number(q.tiltYdeg || 0);
  // R287 audit: maxTotalTiltDeg is a norm limit, not an independent H/V box.
  // Component-wise clipping allowed 10°+10° = 14.1° total tilt. Preserve the
  // direction and clamp the vector magnitude.
  var mag = Math.hypot(tx, ty);
  if (Number.isFinite(mag) && mag > lim && mag > 1e-12) {
    tx *= lim / mag;
    ty *= lim / mag;
  }
  q.tiltXdeg = Number.isFinite(tx) ? tx : 0;
  q.tiltYdeg = Number.isFinite(ty) ? ty : 0;
  return q;
}

function _isIolOnlyBenchActiveForPoseR216a() {
  try {
    var s = (typeof APP !== 'undefined' && APP.appState && APP.appState.pentacam) || null;
    return !!(s && s.metadata && s.metadata.iolBench === true);
  } catch (_) { return false; }
}

function getEffectivePose(deltaPose) {
  // R216a — IOL-only bench is a coaxial bench by definition.  Do not trust
  // editable UI fields after load: even if the user later changes population
  // or custom pose inputs, the runtime pose consumed by sampleImplant() remains
  // zero while metadata.iolBench is active.
  if (_isIolOnlyBenchActiveForPoseR216a()) return zeroPose();
  return clampPoseToClinicalRange(addPose(buildPhysiologicBaselinePose(), deltaPose || zeroPose()));
}

function refreshSimPoseDisplay() {
  var disp = document.getElementById('simPoseDisplay');
  if (!disp) return;

  var delta = APP.uiState.selectedSimPose || zeroPose();
  // R248 (POSE-DEDUP phase 3a, 2026-06-08) — UI status-line refresh,
  // NOT the numerical pipeline. Use the R247 façade so the same delegation
  // path is exercised end-to-end. Falls back to the local function when
  // the façade module is not yet loaded (early boot).
  var total = (typeof PoseResolver === 'object' && PoseResolver
                && typeof PoseResolver.resolveIolPoseForSimulation === 'function')
                ? PoseResolver.resolveIolPoseForSimulation(
                    (typeof APP !== 'undefined' && APP.appState ? APP.appState.pentacam : null),
                    delta)
                : getEffectivePose(delta);
  if (!total) total = getEffectivePose(delta);  // R248 façade never throws back null normally
  var cfg = getPhysiologicPoseConfig();

  if (cfg.enabled) {
    disp.innerHTML =
      '<strong>Active total pose for simulation:</strong> ' + formatPoseShort(total) +
      ' <span style="color:#666;">(delta around physiological baseline)</span>';
  } else {
    disp.innerHTML =
      '<strong>Active pose for simulation:</strong> ' + formatPoseShort(total);
  }
}

function buildMetricsRowHtml(label, obj) {
  if (!obj) return '<tr><td style="padding:4px 8px;">' + label + '</td><td colspan="6" style="padding:4px 8px;color:#999;">\u2014</td></tr>';
  return '<tr><td style="padding:4px 8px; font-weight:600;">' + label + '</td>'
    + '<td style="padding:4px 8px; text-align:center;">' + fmtNum(obj.strehl,4) + '</td>'
    + '<td style="padding:4px 8px; text-align:center;">' + fmtNum(obj.mtf50,4) + '</td>'
    + '<td style="padding:4px 8px; text-align:center;">' + fmtNum(obj.mtfa,4) + '</td>'
    + '<td style="padding:4px 8px; text-align:center;">' + fmtNum(obj.vsotf,4) + '</td>'
    + '<td style="padding:4px 8px; text-align:center;">' + fmtNum(obj.ee20,4) + '</td>'
    + '<td style="padding:4px 8px; text-align:center;">' + fmtNum(obj.haloRatio,4) + '</td></tr>';
}

// ── Mini chart helper for IOL pose results ──
// Utility: initialize a canvas for HiDPI drawing, with fallback if layout not ready
function initCanvasForDrawing(/** @type {HTMLCanvasElement} */ cvs, fallbackW, fallbackH) {
  var dpr = window.devicePixelRatio || 1;
  var rect = cvs.getBoundingClientRect();
  var W = Math.round(rect.width) || cvs.clientWidth || fallbackW || 400;
  var H = Math.round(rect.height) || cvs.clientHeight || fallbackH || 300;
  cvs.width = W * dpr; cvs.height = H * dpr;
  var ctx = cvs.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, W, H);
  return { ctx: ctx, W: W, H: H, dpr: dpr };
}

function drawPoseLineChart(canvasId, series, xLabel, yLabel, title) {
  // series = [ { label, color, points: [{x, y}] }, ... ]
  const cvs = document.getElementById(canvasId);
  if (!cvs) return;
  const { ctx, W, H } = initCanvasForDrawing(cvs, 300, 220);

  const pad = { l: 52, r: 50, t: 26, b: 46 };
  const pw = W - pad.l - pad.r, ph = H - pad.t - pad.b;

  // compute bounds
  let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
  for (const s of series) for (const p of s.points) {
    if (p.x < xMin) xMin = p.x; if (p.x > xMax) xMax = p.x;
    if (p.y < yMin) yMin = p.y; if (p.y > yMax) yMax = p.y;
  }
  if (xMin === xMax) { xMin -= 1; xMax += 1; }
  const yRange = yMax - yMin;
  yMin -= yRange * 0.08; yMax += yRange * 0.08;
  if (yMin === yMax) { yMin -= 0.01; yMax += 0.01; }

  function tx(v) { return pad.l + (v - xMin) / (xMax - xMin) * pw; }
  function ty(v) { return pad.t + (1 - (v - yMin) / (yMax - yMin)) * ph; }

  // grid lines
  ctx.strokeStyle = '#e8ecf0'; ctx.lineWidth = 0.7;
  const nTicksY = 5;
  for (let i = 0; i <= nTicksY; i++) {
    const yv = yMin + (yMax - yMin) * i / nTicksY;
    const py = ty(yv);
    ctx.beginPath(); ctx.moveTo(pad.l, py); ctx.lineTo(pad.l + pw, py); ctx.stroke();
    ctx.fillStyle = '#778'; ctx.font = '10px sans-serif'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    ctx.fillText(yv.toFixed(3), pad.l - 5, py);
  }
  const nTicksX = Math.min(series.reduce((m, s) => Math.max(m, s.points.length), 0), 8);
  for (let i = 0; i <= nTicksX; i++) {
    const xv = xMin + (xMax - xMin) * i / nTicksX;
    const px = tx(xv);
    ctx.beginPath(); ctx.moveTo(px, pad.t); ctx.lineTo(px, pad.t + ph); ctx.stroke();
    ctx.fillStyle = '#778'; ctx.font = '10px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    ctx.fillText(xv.toFixed(1), px, pad.t + ph + 4);
  }

  // axes
  ctx.strokeStyle = '#bcc3ce'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(pad.l, pad.t); ctx.lineTo(pad.l, pad.t + ph); ctx.lineTo(pad.l + pw, pad.t + ph); ctx.stroke();

  // draw series
  for (const s of series) {
    if (s.points.length < 2) continue;
    const sorted = s.points.slice().sort((a, b) => a.x - b.x);
    ctx.strokeStyle = s.color; ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i < sorted.length; i++) {
      const px = tx(sorted[i].x), py = ty(sorted[i].y);
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.stroke();
    // dots
    ctx.fillStyle = s.color;
    for (const p of sorted) {
      ctx.beginPath(); ctx.arc(tx(p.x), ty(p.y), 3, 0, 2 * Math.PI); ctx.fill();
    }
  }

  // title
  ctx.fillStyle = '#1a2a3a'; ctx.font = 'bold 11px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  ctx.fillText(title, pad.l + pw / 2, 4);

  // axis labels
  ctx.fillStyle = '#556'; ctx.font = '10px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
  ctx.fillText(xLabel, pad.l + pw / 2, H - 6);
  ctx.save(); ctx.translate(12, pad.t + ph / 2); ctx.rotate(-Math.PI / 2);
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(yLabel, 0, 0); ctx.restore();

  // end-of-line labels (placed at last data point of each series)
  ctx.font = 'bold 10px sans-serif'; ctx.textBaseline = 'middle';
  var labelYPositions = [];
  for (const s of series) {
    if (s.points.length < 1) continue;
    const sorted = s.points.slice().sort((a, b) => a.x - b.x);
    const last = sorted[sorted.length - 1];
    var ly = ty(last.y);
    // avoid overlapping labels: nudge vertically if too close to an existing label
    for (var li = 0; li < labelYPositions.length; li++) {
      if (Math.abs(ly - labelYPositions[li]) < 13) {
        ly = labelYPositions[li] + (ly >= labelYPositions[li] ? 13 : -13);
      }
    }
    labelYPositions.push(ly);
    var lx = tx(last.x) + 6;
    // draw a small line from the last point to the label
    ctx.strokeStyle = s.color; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(tx(last.x) + 4, ty(last.y)); ctx.lineTo(lx - 2, ly); ctx.stroke();
    // background for readability
    var tw = ctx.measureText(s.label).width;
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.fillRect(lx - 2, ly - 7, tw + 4, 14);
    ctx.fillStyle = s.color;
    ctx.fillText(s.label, lx, ly);
  }
}

// ── 2D heatmap for pose robustness (green=good, red=bad) ──
function drawPoseHeatmap(canvasId, rows, xKey, yKey, metricKey, opts) {
  opts = opts || {};
  var cvs = document.getElementById(canvasId);
  if (!cvs) return;
  var _c = initCanvasForDrawing(cvs, 400, 300);
  var ctx = _c.ctx, W = _c.W, H = _c.H;

  // Extract unique sorted axis values
  var xSet = {}, ySet = {};
  for (var i = 0; i < rows.length; i++) {
    xSet[rows[i][xKey].toFixed(6)] = rows[i][xKey];
    ySet[rows[i][yKey].toFixed(6)] = rows[i][yKey];
  }
  var xs = Object.values(xSet).sort(function(a,b){return a-b;});
  var ys = Object.values(ySet).sort(function(a,b){return a-b;});
  if (xs.length < 2 || ys.length < 2) return;

  // Build 2D lookup
  var lookup = {};
  for (var i = 0; i < rows.length; i++) {
    var key = rows[i][xKey].toFixed(6) + '|' + rows[i][yKey].toFixed(6);
    lookup[key] = rows[i][metricKey];
  }

  // Determine value range
  var vals = Object.values(lookup).filter(Number.isFinite);
  if (!vals.length) return;
  var vMin = Math.min.apply(null, vals);
  var vMax = Math.max.apply(null, vals);
  if (vMax - vMin < 1e-9) { vMin -= 0.001; vMax += 0.001; }

  // Find best cell (max for MTFa/MTF50/Strehl)
  var bestVal = -Infinity, bestXi = 0, bestYi = 0;
  for (var yi = 0; yi < ys.length; yi++) {
    for (var xi = 0; xi < xs.length; xi++) {
      var key = xs[xi].toFixed(6) + '|' + ys[yi].toFixed(6);
      var v = lookup[key];
      if (Number.isFinite(v) && v > bestVal) { bestVal = v; bestXi = xi; bestYi = yi; }
    }
  }

  var pad = { l: 50, r: 60, t: 28, b: 46 };
  var pw = W - pad.l - pad.r, ph = H - pad.t - pad.b;
  var cellW = pw / xs.length, cellH = ph / ys.length;

  // Colorscale: red (bad/low) → yellow → green (good/high)
  function valToColor(v) {
    if (!Number.isFinite(v)) return 'rgba(200,200,200,0.3)';
    var t = (v - vMin) / (vMax - vMin);
    if (t < 0) t = 0; if (t > 1) t = 1;
    // 0=red, 0.5=yellow, 1=green
    var r, g, b;
    if (t < 0.5) {
      var f = t / 0.5;
      r = Math.round(220 - 30 * f); g = Math.round(60 + 190 * f); b = Math.round(50 + 10 * f);
    } else {
      var f = (t - 0.5) / 0.5;
      r = Math.round(190 - 150 * f); g = Math.round(250 - 50 * f); b = Math.round(60 + 40 * f);
    }
    return 'rgb(' + r + ',' + g + ',' + b + ')';
  }

  // Draw cells
  for (var yi = 0; yi < ys.length; yi++) {
    for (var xi = 0; xi < xs.length; xi++) {
      var key = xs[xi].toFixed(6) + '|' + ys[yi].toFixed(6);
      var v = lookup[key];
      var cx = pad.l + xi * cellW, cy = pad.t + (ys.length - 1 - yi) * cellH;
      ctx.fillStyle = valToColor(v);
      ctx.fillRect(cx, cy, cellW + 0.5, cellH + 0.5);
      // Value label inside cell if large enough
      if (cellW > 28 && cellH > 18 && Number.isFinite(v)) {
        ctx.fillStyle = 'rgba(0,0,0,0.6)';
        ctx.font = (cellW > 42 ? '10' : '8') + 'px sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(v.toFixed(3), cx + cellW / 2, cy + cellH / 2);
      }
    }
  }

  // Mark best cell with a star
  var bx = pad.l + bestXi * cellW + cellW / 2;
  var by = pad.t + (ys.length - 1 - bestYi) * cellH + cellH / 2;
  ctx.fillStyle = '#fff'; ctx.strokeStyle = '#000'; ctx.lineWidth = 1.5;
  ctx.font = 'bold 14px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.strokeText('\u2605', bx, by); ctx.fillText('\u2605', bx, by);

  // Axes
  ctx.strokeStyle = '#aab'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(pad.l, pad.t); ctx.lineTo(pad.l, pad.t + ph); ctx.lineTo(pad.l + pw, pad.t + ph); ctx.stroke();

  // X tick labels
  ctx.fillStyle = '#556'; ctx.font = '10px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  var xSkip = Math.max(1, Math.floor(xs.length / 8));
  for (var xi = 0; xi < xs.length; xi += xSkip) {
    var px = pad.l + xi * cellW + cellW / 2;
    ctx.fillText(xs[xi].toFixed(xKey.indexOf('deg') >= 0 ? 1 : 2), px, pad.t + ph + 4);
  }

  // Y tick labels
  ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  var ySkip = Math.max(1, Math.floor(ys.length / 8));
  for (var yi = 0; yi < ys.length; yi += ySkip) {
    var py = pad.t + (ys.length - 1 - yi) * cellH + cellH / 2;
    ctx.fillText(ys[yi].toFixed(yKey.indexOf('deg') >= 0 ? 1 : 2), pad.l - 5, py);
  }

  // Title
  ctx.fillStyle = '#1a2a3a'; ctx.font = 'bold 11px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  ctx.fillText(opts.title || '', pad.l + pw / 2, 4);

  // Axis labels
  ctx.fillStyle = '#556'; ctx.font = '10px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
  ctx.fillText(opts.xLabel || '', pad.l + pw / 2, H - 6);
  ctx.save(); ctx.translate(10, pad.t + ph / 2); ctx.rotate(-Math.PI / 2);
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(opts.yLabel || '', 0, 0); ctx.restore();

  // Color legend
  var legX = pad.l + pw + 8, legY = pad.t + 4, legW = 14, legH = ph - 8;
  for (var li = 0; li < legH; li++) {
    var t = 1 - li / legH; // top = high = green
    var lv = vMin + (vMax - vMin) * t;
    ctx.fillStyle = valToColor(lv);
    ctx.fillRect(legX, legY + li, legW, 1.5);
  }
  ctx.strokeStyle = '#ccc'; ctx.lineWidth = 0.5;
  ctx.strokeRect(legX, legY, legW, legH);
  ctx.fillStyle = '#556'; ctx.font = '9px sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
  ctx.fillText(vMax.toFixed(3), legX + legW + 3, legY);
  ctx.textBaseline = 'bottom';
  ctx.fillText(vMin.toFixed(3), legX + legW + 3, legY + legH);
}

// ── Monte Carlo histogram for combined tilt+decentration ──
function drawPoseMCHistogram(canvasId, rows, metricKey, nominalRow) {
  var cvs = document.getElementById(canvasId);
  if (!cvs) return;
  var vals = rows.map(function(r){ return r[metricKey]; }).filter(Number.isFinite);
  if (vals.length < 3) return;
  vals.sort(function(a,b){ return a - b; });
  var _c = initCanvasForDrawing(cvs, 400, 260);
  var ctx = _c.ctx, W = _c.W, H = _c.H;
  ctx.clearRect(0, 0, W, H);

  var pad = { l: 52, r: 16, t: 28, b: 46 };
  var pw = W - pad.l - pad.r, ph = H - pad.t - pad.b;

  // Histogram bins
  var vMin = vals[0], vMax = vals[vals.length - 1];
  if (vMax - vMin < 1e-9) { vMin -= 0.001; vMax += 0.001; }
  var nBins = Math.min(25, Math.max(8, Math.round(Math.sqrt(vals.length))));
  var binW = (vMax - vMin) / nBins;
  var bins = [];
  for (var b = 0; b < nBins; b++) bins.push({ lo: vMin + b * binW, hi: vMin + (b+1) * binW, count: 0 });
  for (var vi = 0; vi < vals.length; vi++) {
    var bi = Math.min(nBins - 1, Math.floor((vals[vi] - vMin) / binW));
    bins[bi].count++;
  }
  var maxCount = 0;
  for (var b = 0; b < nBins; b++) if (bins[b].count > maxCount) maxCount = bins[b].count;
  if (maxCount === 0) maxCount = 1;

  // Percentiles
  var p10 = vals[Math.floor(vals.length * 0.10)];
  var p50 = vals[Math.floor(vals.length * 0.50)];
  var nomVal = nominalRow ? nominalRow[metricKey] : NaN;

  // Color per bin: green=high mtfa, red=low
  function binColor(midVal) {
    var t = (midVal - vMin) / (vMax - vMin);
    if (t < 0) t = 0; if (t > 1) t = 1;
    var r, g, bl;
    if (t < 0.5) { var f = t / 0.5; r = Math.round(220 - 30*f); g = Math.round(80 + 170*f); bl = 60; }
    else { var f = (t - 0.5) / 0.5; r = Math.round(190 - 150*f); g = Math.round(250 - 50*f); bl = Math.round(60 + 40*f); }
    return 'rgb(' + r + ',' + g + ',' + bl + ')';
  }

  // Draw bars
  var barGap = 1;
  var barW = (pw - barGap * (nBins - 1)) / nBins;
  for (var b = 0; b < nBins; b++) {
    var barH = (bins[b].count / maxCount) * ph;
    var bx = pad.l + b * (barW + barGap);
    var by = pad.t + ph - barH;
    ctx.fillStyle = binColor((bins[b].lo + bins[b].hi) / 2);
    ctx.fillRect(bx, by, barW, barH);
    ctx.strokeStyle = 'rgba(0,0,0,0.15)'; ctx.lineWidth = 0.5;
    ctx.strokeRect(bx, by, barW, barH);
  }

  // Vertical lines for p10, p50, nominal
  function drawVLine(val, color, label, yOff) {
    if (!Number.isFinite(val)) return;
    var px = pad.l + ((val - vMin) / (vMax - vMin)) * pw;
    ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.setLineDash([5, 3]);
    ctx.beginPath(); ctx.moveTo(px, pad.t); ctx.lineTo(px, pad.t + ph); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = color; ctx.font = 'bold 10px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    ctx.fillText(label + ' = ' + val.toFixed(3), px, pad.t + (yOff || 0) - 2);
  }
  drawVLine(p10, '#b71c1c', 'p10', 16);
  drawVLine(p50, '#1565c0', 'p50', 4);
  drawVLine(nomVal, '#2e7d32', 'Nominal', 28);

  // Axes
  ctx.strokeStyle = '#bcc3ce'; ctx.lineWidth = 1; ctx.setLineDash([]);
  ctx.beginPath(); ctx.moveTo(pad.l, pad.t); ctx.lineTo(pad.l, pad.t + ph); ctx.lineTo(pad.l + pw, pad.t + ph); ctx.stroke();

  // X ticks
  ctx.fillStyle = '#778'; ctx.font = '10px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  var nxt = Math.min(8, nBins);
  for (var i = 0; i <= nxt; i++) {
    var xv = vMin + (vMax - vMin) * i / nxt;
    var px = pad.l + (i / nxt) * pw;
    ctx.fillText(xv.toFixed(3), px, pad.t + ph + 4);
  }
  // Y ticks (count)
  ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  for (var j = 0; j <= 4; j++) {
    var yv = Math.round(maxCount * j / 4);
    var py = pad.t + ph - (yv / maxCount) * ph;
    ctx.fillText('' + yv, pad.l - 5, py);
  }

  // Title and labels
  ctx.fillStyle = '#1a2a3a'; ctx.font = 'bold 11px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  ctx.fillText('Combined 4D distribution (MTFa)', pad.l + pw / 2, 4);
  ctx.fillStyle = '#556'; ctx.font = '10px sans-serif'; ctx.textBaseline = 'bottom';
  ctx.fillText('MTFa', pad.l + pw / 2, H - 6);
  ctx.save(); ctx.translate(12, pad.t + ph / 2); ctx.rotate(-Math.PI / 2);
  ctx.textBaseline = 'alphabetic'; ctx.fillText('Count', 0, 0); ctx.restore();
}

function _poseRowAxisValue(row, paramKey) {
  // R284 audit: when a physiologic baseline is active, rows carry both
  //   total pose fields   decXmm/tiltYdeg/...
  //   sweep-delta fields  deltaDecXmm/deltaTiltYdeg/...
  // Cross-section charts and safety-zone summaries are labelled as Δ values,
  // so filtering must use the delta fields when present.  Filtering on the
  // total pose silently dropped every 1D chart as soon as the baseline was
  // non-zero (e.g. a −5° temporal OD baseline makes every dec-only row look
  // like it has non-zero tilt).
  var deltaKey = null;
  if (paramKey === 'decXmm') deltaKey = 'deltaDecXmm';
  else if (paramKey === 'decYmm') deltaKey = 'deltaDecYmm';
  else if (paramKey === 'tiltXdeg') deltaKey = 'deltaTiltXdeg';
  else if (paramKey === 'tiltYdeg') deltaKey = 'deltaTiltYdeg';
  else if (paramKey === 'rotDeg') deltaKey = 'deltaRotDeg';
  else if (paramKey === 'elpMm') deltaKey = 'deltaELPmm';
  if (deltaKey && Number.isFinite(row[deltaKey])) return row[deltaKey];
  return row[paramKey];
}

function extractPoseSeries1D(rows, paramKey, metricKey) {
  // Group rows by paramKey value where all other pose deltas are 0.
  const otherKeys = ['decXmm','decYmm','rotDeg','tiltXdeg','tiltYdeg','elpMm'].filter(k => k !== paramKey);
  const filtered = rows.filter(r => otherKeys.every(k => Math.abs(_poseRowAxisValue(r, k) || 0) < 1e-6));
  const map = {};
  for (const r of filtered) {
    const xv = _poseRowAxisValue(r, paramKey);
    if (!Number.isFinite(xv)) continue;
    if (!map[xv] || r[metricKey] > map[xv]) map[xv] = r[metricKey];
  }
  return Object.keys(map).map(k => ({ x: parseFloat(k), y: map[k] })).sort((a, b) => a.x - b.x);
}

/** Estimate VA line change from MTFa ratio */
function poseEstimateVALineChange(mtfaTest, mtfaRef) {
  if (!Number.isFinite(mtfaTest) || !Number.isFinite(mtfaRef) || mtfaRef <= 0 || mtfaTest <= 0) return NaN;
  var logMARdelta = -0.63 * Math.log(mtfaTest / mtfaRef);
  return logMARdelta / 0.1;
}

/** Format VA lines change as human-readable text */
function poseFmtVALines(vaLines) {
  if (!Number.isFinite(vaLines)) return '';
  var abs = Math.abs(vaLines);
  if (abs < 0.3) return 'no clinically significant VA change';
  var txt = abs < 0.8 ? '~0.5' : abs < 1.3 ? '~1' : abs < 1.8 ? '~1.5' : abs < 2.3 ? '~2' : '>' + Math.floor(abs);
  if (vaLines > 0) return txt + ' line' + (abs >= 1.3 ? 's' : '') + ' of VA loss';
  else return txt + ' line' + (abs >= 1.3 ? 's' : '') + ' of VA gain';
}

/** Format VA lines change as short text */
function poseFmtVALinesShort(vaLines) {
  if (!Number.isFinite(vaLines)) return '';
  var abs = Math.abs(vaLines);
  if (abs < 0.3) return 'negligible impact on VA';
  var txt = abs < 0.8 ? '~0.5 line' : abs < 1.3 ? '~1 line' : abs < 1.8 ? '~1.5 lines' : abs < 2.3 ? '~2 lines' : '>' + Math.floor(abs) + ' lines';
  return txt;
}

/** Build the main metrics summary table HTML */
function buildPoseMainTableHTML(store) {
  var s = store.summary || {};
  var toric = store.syntheticToric || { enabled: false, info: {} };
  var nominal = store.nominal;
  var median = { strehl: s.strehl ? s.strehl.p50 : NaN, mtf50: s.mtf50 ? s.mtf50.p50 : NaN, mtfa: s.mtfa ? s.mtfa.p50 : NaN, vsotf: s.vsotf ? s.vsotf.p50 : NaN, ee20: s.ee20 ? s.ee20.p50 : NaN, haloRatio: s.haloRatio ? s.haloRatio.p50 : NaN };
  var conservative = { strehl: s.strehl ? s.strehl.p10 : NaN, mtf50: s.mtf50 ? s.mtf50.p10 : NaN, mtfa: s.mtfa ? s.mtfa.p10 : NaN, vsotf: s.vsotf ? s.vsotf.p10 : NaN, ee20: s.ee20 ? s.ee20.p10 : NaN, haloRatio: s.haloRatio ? s.haloRatio.p90 : NaN };
  var axisDeltaDeg = (toric.enabled && Number.isFinite(toric.info.designAxisDeg) && Number.isFinite(toric.info.originalAxisDeg)) ? (toric.info.designAxisDeg - toric.info.originalAxisDeg) : NaN;
  var toricHtml = toric.enabled
    ? '<div style="margin:8px 0 10px 0; padding:8px 10px; background:#f7fbff; border:1px solid #d7e6f5; border-radius:8px; font-size:0.83em; color:#345;">'
      + '<div style="font-weight:600; color:#0f3460; margin-bottom:2px;">Synthetic toric added to the implant</div>'
      + '<div>Corneal astig fit: ' + fmtNum(toric.info.originalMag,3) + ' µm @ ' + fmtNum(toric.info.originalAxisDeg,1) + '°</div>'
      + '<div>Implant toric added: ' + fmtNum(toric.info.implantMag,3) + ' µm @ ' + fmtNum(toric.info.designAxisDeg,1) + '°</div>'
      + '<div>Settings: correction ' + fmtNum((toric.info.requestedFraction || 0) * 100,0) + '%, axis offset ' + fmtNum(axisDeltaDeg,1) + '°, residual cyl uncertainty ' + fmtNum(toric.info.cylinderUncertaintyD,2) + ' D</div>'
      + '</div>'
    : '<div style="margin:8px 0 10px 0; padding:8px 10px; background:#fbfbfb; border:1px solid #e7e7e7; border-radius:8px; font-size:0.83em; color:#666;">Synthetic toric disabled. Analysis uses the measured implant wavefront only.</div>';

  return '<div style="padding:10px 12px; border:1px solid #e4e7ec; border-radius:10px; background:#fcfdff; margin-top:10px;">'
    + '<div style="display:flex; justify-content:space-between; gap:10px; flex-wrap:wrap; align-items:center; margin-bottom:4px;">'
    + '<div style="font-weight:700; color:#0f3460;">IOL position robustness — distance only</div>'
    + '<div style="font-size:0.82em; color:#666;">' + store.rows.length + ' valid poses · ' + (store.skippedCount || 0) + ' skipped</div></div>'
    + '<div style="font-size:0.82em; color:#666; margin-bottom:2px;">Implant: ' + (store.implantName || '—') + ' · pupil ' + fmtNum(store.pupilDiam,1) + ' mm · cornea model ' + (store.corneaModel || '—') + (getLoadedEyeSide() ? ' · ' + getLoadedEyeSide() : '') + '</div>'
    + (Number.isFinite(store.nominalOpticalELPmm)
      ? '<div style="font-size:0.80em;color:#475569;margin-bottom:2px;">Nominal optical ELP: <strong>'
        + fmtNum(store.nominalOpticalELPmm,2) + ' mm</strong> from the anterior corneal vertex'
        + (store.elpSource ? ' · ' + store.elpSource : '')
        + ' · axial sweep ' + (Number.isFinite(store.maxAxialMm) ? '±' + fmtNum(store.maxAxialMm,2) + ' mm' : '—') + '.</div>' : '')
    + (store.physiologicEnabled && store.basePose ? '<div style="font-size:0.78em; color:#666; margin-bottom:4px;">Physiological baseline: ' + formatPoseShort(store.basePose) + '</div>' : '')
    + '<div style="font-size:0.75em; color:#999; margin-bottom:2px;">Reference frame: anterior corneal vertex. ΔX = horizontal decentration' + (getLoadedEyeSide() === 'OD' ? ' (−X = temporal, +X = nasal)' : getLoadedEyeSide() === 'OS' ? ' (+X = temporal, −X = nasal)' : '') + ', ΔY = vertical (+Y = superior), ΔELP = axial shift of the optical IOL phase plane.</div>'
    + toricHtml
    + '<table style="width:100%; border-collapse:collapse; font-size:0.84em; margin-top:6px;"><thead><tr style="background:#f6f8fb; color:#445;">'
    + '<th style="padding:5px 8px; text-align:left; border-bottom:1px solid #e4e7ec;">Scenario</th>'
    + '<th style="padding:5px 8px; text-align:center; border-bottom:1px solid #e4e7ec;">Strehl</th>'
    + '<th style="padding:5px 8px; text-align:center; border-bottom:1px solid #e4e7ec;">MTF50</th>'
    + '<th style="padding:5px 8px; text-align:center; border-bottom:1px solid #e4e7ec;">MTFa</th>'
    + '<th style="padding:5px 8px; text-align:center; border-bottom:1px solid #e4e7ec;">VSOTF</th>'
    + '<th style="padding:5px 8px; text-align:center; border-bottom:1px solid #e4e7ec;">EE20</th>'
    + '<th style="padding:5px 8px; text-align:center; border-bottom:1px solid #e4e7ec;">Halo ratio</th></tr></thead><tbody>'
    + buildMetricsRowHtml(store.physiologicEnabled ? 'Baseline' : 'Nominal', nominal)
    + buildMetricsRowHtml('Median', median)
    + buildMetricsRowHtml('Conservative (p10)', conservative)
    + buildMetricsRowHtml('Best predicted position', store.best)
    + buildMetricsRowHtml('Worst predicted position', store.worst)
    + '</tbody></table>'
    + '<div style="display:grid; grid-template-columns:1fr 1fr; gap:10px; margin-top:10px;">'
    + '<div style="padding:8px 10px; border:1px solid #e8edf3; border-radius:8px; background:#fff;"><div style="font-size:0.82em; font-weight:700; color:#2e7d32; margin-bottom:4px;">Best predicted position</div><div style="font-size:0.82em; color:#444;">' + formatPoseShort(store.best) + '</div></div>'
    + '<div style="padding:8px 10px; border:1px solid #e8edf3; border-radius:8px; background:#fff;"><div style="font-size:0.82em; font-weight:700; color:#b71c1c; margin-bottom:4px;">Worst predicted position</div><div style="font-size:0.82em; color:#444;">' + formatPoseShort(store.worst) + '</div></div>'
    + '</div>'
    + '<div id="iolPoseChartsGrid" style="margin-top:12px;"></div>'
    + '<div id="iolPoseConclusionDiv" style="margin-top:12px; padding:10px 12px; border:1px solid #c7d2e0; border-radius:8px; background:#f8fafe;"></div>'
    + '</div>';
}

/** Prepare chart data: heatmaps, Monte Carlo, and 1D line charts */
function preparePoseChartData(rows, store) {
  var eyeSide = getLoadedEyeSide();
  var htmlParts = [];

  // ── Separate rows into tilt-grid and dec-grid ──
  var tiltRows = rows.filter(function(r) {
    var dx = Number.isFinite(r.deltaDecXmm) ? r.deltaDecXmm : r.decXmm;
    var dy = Number.isFinite(r.deltaDecYmm) ? r.deltaDecYmm : r.decYmm;
    var dz = Number.isFinite(r.deltaELPmm) ? r.deltaELPmm : 0;
    return Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001 && Math.abs(dz) < 0.001;
  });
  var decRows = rows.filter(function(r) {
    var tx = Number.isFinite(r.deltaTiltXdeg) ? r.deltaTiltXdeg : r.tiltXdeg;
    var ty = Number.isFinite(r.deltaTiltYdeg) ? r.deltaTiltYdeg : r.tiltYdeg;
    var dz = Number.isFinite(r.deltaELPmm) ? r.deltaELPmm : 0;
    return Math.abs(tx) < 0.01 && Math.abs(ty) < 0.01 && Math.abs(dz) < 0.001;
  });

  var hasTilt2D = false, hasDec2D = false;
  var tiltXvals = {}, tiltYvals = {}, decXvals = {}, decYvals = {};
  for (var i = 0; i < tiltRows.length; i++) {
    tiltXvals[_poseRowAxisValue(tiltRows[i], 'tiltXdeg').toFixed(4)] = 1;
    tiltYvals[_poseRowAxisValue(tiltRows[i], 'tiltYdeg').toFixed(4)] = 1;
  }
  for (var i = 0; i < decRows.length; i++) {
    decXvals[_poseRowAxisValue(decRows[i], 'decXmm').toFixed(4)] = 1;
    decYvals[_poseRowAxisValue(decRows[i], 'decYmm').toFixed(4)] = 1;
  }
  hasTilt2D = Object.keys(tiltXvals).length >= 2 && Object.keys(tiltYvals).length >= 2;
  hasDec2D = Object.keys(decXvals).length >= 2 && Object.keys(decYvals).length >= 2;

  // ── Identify combined (combo+mc) rows ──
  var comboMcRows = rows.filter(function(r) { return r._tag === 'combo' || r._tag === 'mc'; });
  var hasComboMC = comboMcRows.length > 5;

  // ── 2D Heatmaps ──
  if (hasTilt2D || hasDec2D) {
    htmlParts.push('<div style="font-weight:600; color:#0f3460; font-size:0.86em; margin-bottom:6px;">Separated performance maps (MTFa) — ★ = best position</div>');
    htmlParts.push('<div style="display:grid; grid-template-columns:' + (hasTilt2D && hasDec2D ? '1fr 1fr' : '1fr') + '; gap:10px; margin-bottom:10px;">');
    if (hasTilt2D) {
      htmlParts.push('<canvas id="iolPoseHeatmapTilt" style="width:100%;height:300px;border:1px solid #e0e6ef;border-radius:8px;background:#fff;"></canvas>');
    }
    if (hasDec2D) {
      htmlParts.push('<canvas id="iolPoseHeatmapDec" style="width:100%;height:300px;border:1px solid #e0e6ef;border-radius:8px;background:#fff;"></canvas>');
    }
    htmlParts.push('</div>');
  }

  // ── Combined 4D analysis: Monte Carlo histogram ──
  if (hasComboMC) {
    htmlParts.push('<div style="font-weight:600; color:#0f3460; font-size:0.86em; margin:10px 0 6px 0;">Combined tilt + decentration analysis (Monte Carlo + corners)</div>');
    htmlParts.push('<div style="display:grid; grid-template-columns:1fr 1fr; gap:10px; margin-bottom:10px;">');
    htmlParts.push('<canvas id="iolPoseMCHistogram" style="width:100%;height:260px;border:1px solid #e0e6ef;border-radius:8px;background:#fff;"></canvas>');
    // Combined worst-case summary box
    var comboSorted = comboMcRows.slice().sort(function(a,b){ return a.mtfa - b.mtfa; });
    var comboBest = comboSorted[comboSorted.length - 1];
    var comboWorst = comboSorted[0];
    var comboMTFas = comboMcRows.map(function(r){ return r.mtfa; }).filter(Number.isFinite).sort(function(a,b){return a-b;});
    var comboP10 = comboMTFas[Math.floor(comboMTFas.length * 0.1)] || NaN;
    var comboP50 = comboMTFas[Math.floor(comboMTFas.length * 0.5)] || NaN;
    var nomMTFa = store.nominal ? store.nominal.mtfa : NaN;
    // R238 (audit DG point P36, 2026-06-08) — reformulated the 4D statistics
    // block in clinician prose : 2-3 sentences instead of 4 bullet points
    // labelled with technical metric names. Same underlying numbers
    // (comboMcRows.length / comboP50 / comboP10 / comboWorst / nomMTFa / VA
    // lines via the −0.63·ln(MTFa/nom)/0.1 conversion) — only the framing
    // around them has changed. Worst-case best-case pose strings still
    // available via the formatPoseShort() helper.
    htmlParts.push('<div style="padding:10px 12px; border:1px solid #e0e6ef; border-radius:8px; background:#fff; font-size:0.83em; color:#333; line-height:1.55;">');
    htmlParts.push('<div style="font-weight:700; color:#0f3460; margin-bottom:6px;">Position robustness summary</div>');
    var phraseParts = [];
    phraseParts.push('On <strong>' + comboMcRows.length + '</strong> simulated post-op realisations '
                     + '(decentration sampled within the ΔX/ΔY ranges set above, tilt within the H/V ranges)');
    if (Number.isFinite(comboP50)) {
      var medianStr = 'the median predicted retinal image quality is <strong>MTFa = '
                      + comboP50.toFixed(3) + '</strong>';
      if (Number.isFinite(nomMTFa) && nomMTFa > 0) {
        medianStr += ' (' + (comboP50 >= nomMTFa ? '+' : '') + ((comboP50-nomMTFa)/nomMTFa*100).toFixed(1)
                  + '% vs the nominal pose)';
      }
      phraseParts.push(medianStr);
    }
    htmlParts.push('<div style="margin-bottom:6px;">' + phraseParts.join(', ') + '.</div>');
    if (Number.isFinite(comboP10) && Number.isFinite(nomMTFa) && nomMTFa > 0) {
      var p10VALines = -0.63 * Math.log(comboP10 / nomMTFa) / 0.1;
      var p10Word = (Math.abs(p10VALines) < 0.3) ? 'negligible' : (Math.abs(p10VALines) < 1.3) ? 'borderline' : 'relevant';
      htmlParts.push('<div style="margin-bottom:6px;">The conservative <strong>10<sup>th</sup>-percentile case</strong> '
                     + '(MTFa = ' + comboP10.toFixed(3) + ') loses about <strong>'
                     + Math.abs(p10VALines).toFixed(1) + ' VA line' + (Math.abs(p10VALines) >= 1.5 ? 's' : '')
                     + '</strong> versus the nominal pose — clinically ' + p10Word + '.</div>');
    } else if (Number.isFinite(comboP10)) {
      htmlParts.push('<div style="margin-bottom:6px;">The conservative <strong>10<sup>th</sup>-percentile case</strong> has MTFa = '
                     + comboP10.toFixed(3) + '.</div>');
    }
    if (comboWorst && Number.isFinite(nomMTFa) && nomMTFa > 0) {
      var wVA = -0.63 * Math.log(comboWorst.mtfa / nomMTFa) / 0.1;
      var wColor = (Math.abs(wVA) < 0.3) ? '#2e7d32' : (Math.abs(wVA) < 1.3) ? '#e65100' : '#b71c1c';
      var wWord  = (Math.abs(wVA) < 0.3) ? 'negligible'
                 : (Math.abs(wVA) < 1.3) ? 'borderline' : 'clinically relevant';
      htmlParts.push('<div style="margin-bottom:4px; color:' + wColor + '; font-weight:600;">'
                     + 'The worst-case misalignment combination (' + formatPoseShort(comboWorst)
                     + ') sits about <strong>' + Math.abs(wVA).toFixed(1) + ' VA line'
                     + (Math.abs(wVA) >= 1.5 ? 's' : '') + '</strong> below the nominal — ' + wWord + '.</div>');
    } else if (comboWorst) {
      htmlParts.push('<div style="margin-bottom:4px;">Worst-case combination at '
                     + formatPoseShort(comboWorst) + ' (MTFa = ' + comboWorst.mtfa.toFixed(3) + ').</div>');
    }
    htmlParts.push('</div>');
    htmlParts.push('</div>');
  }

  // ── 1D line charts ──
  var chartDefs = [];
  var decXMTFa = extractPoseSeries1D(rows, 'decXmm', 'mtfa');
  var decXMTF50 = extractPoseSeries1D(rows, 'decXmm', 'mtf50');
  if (decXMTFa.length >= 2 || decXMTF50.length >= 2) {
    var decXLabel = eyeSide === 'OD' ? 'ΔX (mm) ← temporal | nasal →' : eyeSide === 'OS' ? 'ΔX (mm) ← nasal | temporal →' : 'ΔX (mm)';
    chartDefs.push({ id: 'iolPoseChartDecX', series: [], xLabel: decXLabel, title: 'ΔX cross-section' + (eyeSide ? ' (' + eyeSide + ')' : '') });
    if (decXMTFa.length >= 2) chartDefs[chartDefs.length-1].series.push({ label: 'MTFa', color: '#1565c0', points: decXMTFa });
    if (decXMTF50.length >= 2) chartDefs[chartDefs.length-1].series.push({ label: 'MTF50', color: '#e65100', points: decXMTF50 });
  }
  var decYMTFa = extractPoseSeries1D(rows, 'decYmm', 'mtfa');
  var decYMTF50 = extractPoseSeries1D(rows, 'decYmm', 'mtf50');
  if (decYMTFa.length >= 2 || decYMTF50.length >= 2) {
    chartDefs.push({ id: 'iolPoseChartDecY', series: [], xLabel: 'ΔY (mm) ← inf | sup →', title: 'ΔY cross-section' });
    if (decYMTFa.length >= 2) chartDefs[chartDefs.length-1].series.push({ label: 'MTFa', color: '#1565c0', points: decYMTFa });
    if (decYMTF50.length >= 2) chartDefs[chartDefs.length-1].series.push({ label: 'MTF50', color: '#e65100', points: decYMTF50 });
  }
  var tiltXMTFa = extractPoseSeries1D(rows, 'tiltXdeg', 'mtfa');
  var tiltXMTF50 = extractPoseSeries1D(rows, 'tiltXdeg', 'mtf50');
  if (tiltXMTFa.length >= 2 || tiltXMTF50.length >= 2) {
    var tvLabel = 'Tilt V (°) ← sup post | inf post →';
    chartDefs.push({ id: 'iolPoseChartTiltX', series: [], xLabel: tvLabel, title: 'Tilt V cross-section' });
    if (tiltXMTFa.length >= 2) chartDefs[chartDefs.length-1].series.push({ label: 'MTFa', color: '#1565c0', points: tiltXMTFa });
    if (tiltXMTF50.length >= 2) chartDefs[chartDefs.length-1].series.push({ label: 'MTF50', color: '#e65100', points: tiltXMTF50 });
  }
  var tiltYMTFa = extractPoseSeries1D(rows, 'tiltYdeg', 'mtfa');
  var tiltYMTF50 = extractPoseSeries1D(rows, 'tiltYdeg', 'mtf50');
  if (tiltYMTFa.length >= 2 || tiltYMTF50.length >= 2) {
    var thLabel = eyeSide === 'OD'
      ? 'Tilt H (°) ← temporal post | nasal post →'
      : (eyeSide === 'OS' ? 'Tilt H (°) ← nasal post | temporal post →' : 'Tilt H (°)');
    chartDefs.push({ id: 'iolPoseChartTiltY', series: [], xLabel: thLabel, title: 'Tilt H cross-section' + (eyeSide ? ' (' + eyeSide + ')' : '') });
    if (tiltYMTFa.length >= 2) chartDefs[chartDefs.length-1].series.push({ label: 'MTFa', color: '#1565c0', points: tiltYMTFa });
    if (tiltYMTF50.length >= 2) chartDefs[chartDefs.length-1].series.push({ label: 'MTF50', color: '#e65100', points: tiltYMTF50 });
  }
  var axialMTFa = extractPoseSeries1D(rows, 'elpMm', 'mtfa');
  var axialMTF50 = extractPoseSeries1D(rows, 'elpMm', 'mtf50');
  if (axialMTFa.length >= 2 || axialMTF50.length >= 2) {
    chartDefs.push({ id: 'iolPoseChartAxial', series: [],
      xLabel: '\u0394 optical ELP (mm) \u2190 anterior | posterior \u2192',
      title: 'Axial IOL-plane robustness' });
    if (axialMTFa.length >= 2) chartDefs[chartDefs.length-1].series.push({ label: 'MTFa', color: '#1565c0', points: axialMTFa });
    if (axialMTF50.length >= 2) chartDefs[chartDefs.length-1].series.push({ label: 'MTF50', color: '#e65100', points: axialMTF50 });
  }

  if (chartDefs.length > 0) {
    htmlParts.push('<details open style="margin-top:4px;"><summary style="font-size:0.82em; color:#556; cursor:pointer; font-weight:600;">Cross-section profiles (1D)</summary>');
    var nCharts = chartDefs.length;
    htmlParts.push('<div style="display:grid; grid-template-columns:repeat(' + nCharts + ', 1fr); gap:6px; margin-top:6px; overflow-x:auto;">');
    for (var ci = 0; ci < nCharts; ci++) {
      htmlParts.push('<canvas id="' + chartDefs[ci].id + '" style="width:100%;height:220px;border:1px solid #e8edf3;border-radius:8px;background:#fff;"></canvas>');
    }
    htmlParts.push('</div></details>');
  }

  return {
    tiltRows: tiltRows,
    decRows: decRows,
    hasTilt2D: hasTilt2D,
    hasDec2D: hasDec2D,
    comboMcRows: comboMcRows,
    hasComboMC: hasComboMC,
    chartDefs: chartDefs,
    html: htmlParts.join('')
  };
}

/** Render canvas charts (deferred with double-rAF) */
function renderPoseCanvasCharts(chartData, rows, store) {
  requestAnimationFrame(function() { requestAnimationFrame(function() {
    var useDelta = rows.length > 0 && Number.isFinite(rows[0].deltaTiltXdeg);
    if (chartData.hasTilt2D) {
      drawPoseHeatmap('iolPoseHeatmapTilt', chartData.tiltRows,
        useDelta ? 'deltaTiltXdeg' : 'tiltXdeg',
        useDelta ? 'deltaTiltYdeg' : 'tiltYdeg',
        'mtfa', {
        title: 'Tilt tolerance map (MTFa)',
        xLabel: useDelta ? 'Δ Tilt V (°)' : 'Tilt V (°)',
        yLabel: useDelta ? 'Δ Tilt H (°)' : 'Tilt H (°)'
      });
    }
    if (chartData.hasDec2D) {
      drawPoseHeatmap('iolPoseHeatmapDec', chartData.decRows,
        useDelta ? 'deltaDecXmm' : 'decXmm',
        useDelta ? 'deltaDecYmm' : 'decYmm',
        'mtfa', {
        title: 'Decentration tolerance map (MTFa)', xLabel: 'ΔX (mm)', yLabel: 'ΔY (mm)'
      });
    }
    if (chartData.hasComboMC) {
      drawPoseMCHistogram('iolPoseMCHistogram', chartData.comboMcRows, 'mtfa', store.nominal);
    }
    for (var ci = 0; ci < chartData.chartDefs.length; ci++) {
      drawPoseLineChart(chartData.chartDefs[ci].id, chartData.chartDefs[ci].series, chartData.chartDefs[ci].xLabel, 'MTF', chartData.chartDefs[ci].title);
    }
  }); });
}

/** Build conclusion HTML and return verdict data */
/**
 * Build one axis section (tilt or decentration) for pose conclusion.
 * @param {object} cfg
 * @param {string} cfg.label - e.g. 'Tilt V', 'Δ Tilt H', 'Decentration ΔX'
 * @param {string} cfg.desc - anatomical description
 * @param {number} cfg.minVal - explored range min
 * @param {number} cfg.maxVal - explored range max
 * @param {number} cfg.decimals - 1 for tilt, 2 for dec
 * @param {object|null} cfg.worstRow - worst-case row (has .mtfa)
 * @param {number} cfg.nomS - nominal MTFa
 * @param {function} cfg.axisValFn - function(row) returning axis value for display
 * @param {string} [cfg.anatomSuffix] - optional suffix from decXAnatomicalLabel etc.
 * @param {string} cfg.goodMsg - message when tolerance is excellent
 * @param {string} cfg.okMsg - message when clinically acceptable
 * @param {string} cfg.badMsg - message when clinically relevant
 */
function _buildPCAxisSection(cfg) {
  var lines = [];
  lines.push('<div style="background:#fff; border:1px solid #e0e6ef; padding:8px 12px; border-radius:5px; margin-bottom:6px;">');
  lines.push('<div style="font-weight:600; color:#445; font-size:0.84em; margin-bottom:3px;">' + cfg.label + ' (range tested: ' + fmtNum(cfg.minVal, cfg.decimals) + (cfg.decimals === 1 ? '°' : '') + ' to ' + fmtNum(cfg.maxVal, cfg.decimals) + (cfg.decimals === 1 ? '°' : ' mm') + ')</div>');
  lines.push('<p style="font-size:0.82em; color:#555; margin:0 0 3px 0;">' + cfg.desc + '</p>');
  if (cfg.worstRow && Number.isFinite(cfg.nomS)) {
    var drop = ((cfg.worstRow.mtfa - cfg.nomS) / cfg.nomS * 100);
    var va = poseEstimateVALineChange(cfg.worstRow.mtfa, cfg.nomS);
    var vaTxt = poseFmtVALinesShort(va);
    var color = Math.abs(va) >= 1.3 ? '#b71c1c' : Math.abs(va) >= 0.3 ? '#e65100' : '#2e7d32';
    var valStr = fmtNum(cfg.axisValFn(cfg.worstRow), cfg.decimals);
    var unit = cfg.decimals === 1 ? '°' : ' mm';
    lines.push('<p style="font-size:0.83em; color:#333; margin:0;"><strong>Worst case</strong> at ' + cfg.label.replace(/^Δ /, '') + ' = ' + valStr + unit + (cfg.anatomSuffix || '') + ' : MTFa drops to ' + fmtNum(cfg.worstRow.mtfa, 4) + ' (<span style="color:' + color + ';font-weight:600;">' + fmtNum(Math.abs(drop), 1) + '% loss</span> vs reference'
      + (vaTxt ? ', i.e. <strong>' + vaTxt + '</strong> of theoretical VA loss' : '') + ').'
      + (Math.abs(va) < 0.3 ? ' <span style="color:#2e7d32;">' + cfg.goodMsg + '</span>' : Math.abs(va) < 1.3 ? ' ' + cfg.okMsg : ' ' + cfg.badMsg) + '</p>');
  }
  lines.push('</div>');
  return lines.join('');
}

/**
 * Compute safe-zone thresholds and scenario counts for pose verdict.
 * @param {Array} rows
 * @param {number} nomS
 * @param {object} accessors - { tiltX, tiltY, decX, decY } getter functions
 * @returns {object}
 */
function _computePCSafeZones(rows, nomS, accessors) {
  function _vaLossAt(mtfa) {
    var v = poseEstimateVALineChange(mtfa, nomS);
    return Number.isFinite(v) ? v : Infinity;
  }
  var VA_HALF_LINE = 0.5;
  var VA_ONE_LINE  = 1.0;
  var safeMaxTiltHalf = 0, safeMaxDecHalf = 0;
  var safeMaxTiltOne  = 0, safeMaxDecOne  = 0;
  var oneLine_tilt = NaN, oneLine_dec = NaN;

  if (Number.isFinite(nomS) && nomS > 0) {
    for (var ti = 0; ti <= 10; ti += 0.5) {
      var worstAtTilt = Infinity;
      for (var ri = 0; ri < rows.length; ri++) {
        var r = rows[ri];
        if (Math.abs(accessors.decX(r)) > 0.001 || Math.abs(accessors.decY(r)) > 0.001) continue;
        // R284 audit: the global tilt safe-zone must be conservative over
        // BOTH independent tilt axes.  The previous code examined only
        // tiltXdeg while forcing tiltYdeg≈0, so a design sensitive to
        // horizontal H tilt could still report "safe tilts up to ±N°".
        var absTilt = Math.max(Math.abs(accessors.tiltX(r)), Math.abs(accessors.tiltY(r)));
        if (Math.abs(absTilt - ti) < 0.01 && Number.isFinite(r.mtfa)) {
          worstAtTilt = Math.min(worstAtTilt, r.mtfa);
        }
      }
      if (worstAtTilt < Infinity) {
        var vaLoss = _vaLossAt(worstAtTilt);
        if (vaLoss <= VA_HALF_LINE) safeMaxTiltHalf = ti;
        if (vaLoss <= VA_ONE_LINE)  safeMaxTiltOne  = ti;
        if (vaLoss > VA_ONE_LINE && !Number.isFinite(oneLine_tilt)) oneLine_tilt = ti;
      }
    }
    for (var di = 0; di <= 2; di += 0.05) {
      var worstAtDec = Infinity;
      for (var ri2 = 0; ri2 < rows.length; ri2++) {
        var r2 = rows[ri2];
        if (Math.abs(accessors.tiltX(r2)) > 0.01 || Math.abs(accessors.tiltY(r2)) > 0.01) continue;
        var absDec = Math.max(Math.abs(accessors.decX(r2)), Math.abs(accessors.decY(r2)));
        if (Math.abs(absDec - di) < 0.01 && Number.isFinite(r2.mtfa)) {
          worstAtDec = Math.min(worstAtDec, r2.mtfa);
        }
      }
      if (worstAtDec < Infinity) {
        var vaLoss2 = _vaLossAt(worstAtDec);
        if (vaLoss2 <= VA_HALF_LINE) safeMaxDecHalf = di;
        if (vaLoss2 <= VA_ONE_LINE)  safeMaxDecOne  = di;
        if (vaLoss2 > VA_ONE_LINE && !Number.isFinite(oneLine_dec)) oneLine_dec = di;
      }
    }
  }

  // Count safe & negligible scenarios
  var nSafe = 0, nNegligible = 0, nTotal = rows.length;
  if (Number.isFinite(nomS) && nomS > 0) {
    for (var ri3 = 0; ri3 < rows.length; ri3++) {
      var vaLossR = _vaLossAt(rows[ri3].mtfa);
      if (vaLossR <= VA_ONE_LINE) nSafe++;
      if (vaLossR <= VA_HALF_LINE) nNegligible++;
    }
  }

  return {
    safeMaxTiltHalf: safeMaxTiltHalf, safeMaxDecHalf: safeMaxDecHalf,
    safeMaxTiltOne: safeMaxTiltOne, safeMaxDecOne: safeMaxDecOne,
    oneLine_tilt: oneLine_tilt, oneLine_dec: oneLine_dec,
    nSafe: nSafe, nNegligible: nNegligible, nTotal: nTotal,
    safePct: nTotal > 0 ? Math.round(nSafe / nTotal * 100) : 0,
    negligiblePct: nTotal > 0 ? Math.round(nNegligible / nTotal * 100) : 0
  };
}

/**
 * Build the verdict + safe-zone HTML block for pose conclusion.
 * @param {object} sz - safe zones object from _computePCSafeZones
 * @param {number} nomS
 * @param {object|null} worstP
 * @returns {object} { html, verdictBg, verdictBorder, verdictIcon, verdictTitle }
 */
function _buildPCVerdictBlock(sz, nomS, worstP) {
  var overallWorstVA = worstP && Number.isFinite(worstP.mtfa) && Number.isFinite(nomS) ? Math.abs(poseEstimateVALineChange(worstP.mtfa, nomS)) : NaN;
  var unsafePct = 100 - sz.safePct;
  var verdictBg, verdictBorder, verdictIcon, verdictTitle;
  if (sz.safePct === 100 || (Number.isFinite(overallWorstVA) && overallWorstVA < 0.3)) {
    verdictBg = '#e8f5e9'; verdictBorder = '#2e7d32'; verdictIcon = '✅'; verdictTitle = 'Excellent positional robustness';
  } else if (unsafePct < 5) {
    verdictBg = '#e8f5e9'; verdictBorder = '#2e7d32'; verdictIcon = '✅'; verdictTitle = 'Very good positional robustness';
  } else if (unsafePct < 10) {
    verdictBg = '#e8f5e9'; verdictBorder = '#2e7d32'; verdictIcon = '✅'; verdictTitle = 'Good positional robustness';
  } else if (unsafePct < 20) {
    verdictBg = '#fffde7'; verdictBorder = '#f9a825'; verdictIcon = 'ℹ️'; verdictTitle = 'Moderate position sensitivity (' + unsafePct + '% of scenarios beyond 1-line threshold)';
  } else {
    verdictBg = '#fff3e0'; verdictBorder = '#e65100'; verdictIcon = '⚠️'; verdictTitle = 'Significant position sensitivity — precise centring recommended (' + unsafePct + '% of scenarios affected)';
  }
  if (!Number.isFinite(overallWorstVA) && sz.nTotal === 0) {
    verdictBg = '#f5f5f5'; verdictBorder = '#999'; verdictIcon = ''; verdictTitle = 'Positional robustness';
  }

  var lines = [];
  lines.push('<div style="background:' + verdictBg + '; border-left:4px solid ' + verdictBorder + '; padding:10px 14px; border-radius:5px; margin:10px 0 8px 0;">');
  lines.push('<div style="font-weight:700; color:' + verdictBorder + '; font-size:0.9em; margin-bottom:6px;">' + verdictIcon + ' ' + verdictTitle + '</div>');

  // A. Safe zone
  var safeOneParts = [];
  if (sz.safeMaxTiltOne > 0) safeOneParts.push('tilts up to <strong>±' + fmtNum(sz.safeMaxTiltOne, 1) + '°</strong>');
  if (sz.safeMaxDecOne > 0) safeOneParts.push('decentrations up to <strong>±' + fmtNum(sz.safeMaxDecOne, 2) + ' mm</strong>');
  if (safeOneParts.length > 0) {
    lines.push('<p style="font-size:0.84em; color:#333; margin:0 0 6px 0;">'
      + '<strong style="color:#2e7d32;">No clinically significant VA loss</strong> is predicted for '
      + safeOneParts.join(' and ') + ' (each acting independently). '
      + 'This covers <strong>' + sz.safePct + '% of the ' + sz.nTotal + ' simulated configurations</strong>.</p>');
  }
  if (sz.negligiblePct > 50 && sz.negligiblePct < sz.safePct) {
    var neglParts = [];
    if (sz.safeMaxTiltHalf > 0) neglParts.push('±' + fmtNum(sz.safeMaxTiltHalf, 1) + '° tilt');
    if (sz.safeMaxDecHalf > 0) neglParts.push('±' + fmtNum(sz.safeMaxDecHalf, 2) + ' mm decentration');
    if (neglParts.length > 0) {
      lines.push('<p style="font-size:0.82em; color:#555; margin:0 0 6px 0;">'
        + 'Within ' + neglParts.join(' / ') + ', the impact is negligible (< 0.5 line): this applies to <strong>' + sz.negligiblePct + '%</strong> of tested scenarios.</p>');
    }
  }

  // B. 1-line threshold
  var hasOneLineThreshold = Number.isFinite(sz.oneLine_tilt) || Number.isFinite(sz.oneLine_dec);
  if (hasOneLineThreshold) {
    var threshParts = [];
    if (Number.isFinite(sz.oneLine_tilt)) threshParts.push('a tilt ≥ ' + fmtNum(sz.oneLine_tilt, 1) + '°');
    if (Number.isFinite(sz.oneLine_dec))  threshParts.push('a decentration ≥ ' + fmtNum(sz.oneLine_dec, 2) + ' mm');
    var oneLinePct = sz.nTotal > 0 ? Math.round((sz.nTotal - sz.nSafe) / sz.nTotal * 100) : 0;
    if (oneLinePct <= 10) {
      lines.push('<p style="font-size:0.84em; color:#333; margin:0 0 6px 0;">'
        + 'A loss of <strong>1 VA line</strong> would only occur beyond '
        + threshParts.join(' or ') + ' (acting alone) — '
        + (oneLinePct === 0 ? 'no simulated configuration reaches this threshold.'
           : 'this represents only <strong>' + oneLinePct + '%</strong> of the ' + sz.nTotal + ' simulated configurations.')
        + '</p>');
    } else {
      lines.push('<p style="font-size:0.84em; color:#333; margin:0 0 6px 0;">'
        + 'A predicted loss of <strong>1 VA line</strong> is reached from '
        + threshParts.join(' or ') + ' (acting alone), '
        + 'affecting <strong>' + oneLinePct + '%</strong> of the ' + sz.nTotal + ' simulated configurations.</p>');
    }
    // Literature context
    lines.push('<p style="font-size:0.82em; color:#555; margin:0 0 4px 0;">'
      + '<em>Clinical context:</em> published studies report that in uncomplicated cataract surgery with in-the-bag IOL placement, '
      + 'tilt values typically range from 2° to 5° (physiological angle α) with a standard deviation of ~1–2° '
      + '(Rosales & Marcos, <em>JCRS</em> 2006; de Castro et al., <em>IOVS</em> 2007), '
      + 'and decentrations average 0.2–0.4 mm (SD ~0.15 mm) (Crnej et al., <em>JCRS</em> 2018; Holladay et al., <em>JRS</em> 2006). ');
    if (Number.isFinite(sz.oneLine_tilt) && sz.oneLine_tilt >= 6) {
      lines.push('A tilt of ' + fmtNum(sz.oneLine_tilt, 1) + '° beyond the physiological baseline is well outside the normal postoperative distribution (> 2–3 SD), making this scenario very unlikely in routine practice.');
    } else if (Number.isFinite(sz.oneLine_dec) && sz.oneLine_dec >= 0.6) {
      lines.push('A decentration of ' + fmtNum(sz.oneLine_dec, 2) + ' mm exceeds 2–3 SD of the normal postoperative distribution, making this scenario very unlikely in routine surgery.');
    } else {
      lines.push('The thresholds identified above fall within or near the tails of these distributions.');
    }
    lines.push('</p>');
  } else if (Number.isFinite(overallWorstVA) && overallWorstVA < 1.0) {
    lines.push('<p style="font-size:0.84em; color:#2e7d32; margin:0 0 6px 0; font-weight:600;">'
      + 'Across the entire tested range, no configuration reaches a predicted loss of 1 VA line. '
      + 'This IOL shows excellent tolerance to positioning variations.</p>');
  }

  lines.push('</div>');

  return {
    html: lines.join(''),
    verdictBg: verdictBg,
    verdictBorder: verdictBorder,
    verdictIcon: verdictIcon,
    verdictTitle: verdictTitle,
    overallWorstVA: overallWorstVA
  };
}

/**
 * Bind click/change events on the dynamically-generated pose selector.
 * Called after conclusionDiv.innerHTML is set.
 */
function _bindPoseSelectorEvents(container) {
  // Preset buttons — delegated click on parent
  container.addEventListener('click', function(e) {
    var btn = /** @type {HTMLElement} */ (e.target.closest('.posePresetBtn'));
    if (btn && btn.dataset.preset) applyPosePreset(btn.dataset.preset);
  });
  // Custom pose inputs — delegated change
  container.addEventListener('change', function(e) {
    if ((/** @type {HTMLElement} */ (e.target)).classList.contains('simPoseInput')) updateSimPoseFromCustom();
  });
}

/**
 * Build the pose selector UI HTML for the conclusion panel.
 * @param {object} store
 * @param {object|null} bestP
 * @param {object|null} worstP
 * @returns {string} HTML
 */
function _buildPCPoseSelectorHTML(store, bestP, worstP) {
  var lines = [];
  lines.push('<div style="margin-top:10px; padding-top:8px; border-top:1px dashed #dfe3ea;">');
  lines.push('<div style="font-weight:600; color:#0f3460; font-size:0.85em; margin-bottom:6px;">Apply a specific IOL pose to the main simulation</div>');
  lines.push('<p style="font-size:0.78em; color:#666; margin:0 0 8px 0;">Select a pose below. It will be used when you click <em>Run simulation</em> at the bottom of the page.</p>');
  lines.push('<div style="display:flex; flex-wrap:wrap; gap:6px; margin-bottom:8px;">');
  lines.push('<button data-preset="nominal" class="posePresetBtn" style="padding:4px 10px; border:1px solid #d0d7e0; border-radius:4px; background:#fff; font-size:0.82em; cursor:pointer;">'
    + (APP.appState.iolPoseAnalysis && APP.appState.iolPoseAnalysis.physiologicEnabled ? 'Baseline' : 'Nominal (no tilt/dec)')
    + '</button>');
  if (bestP) lines.push('<button data-preset="best" class="posePresetBtn" style="padding:4px 10px; border:1px solid #2e7d32; border-radius:4px; background:#e8f5e9; font-size:0.82em; cursor:pointer; color:#2e7d32;">Best predicted position</button>');
  if (worstP) lines.push('<button data-preset="worst" class="posePresetBtn" style="padding:4px 10px; border:1px solid #b71c1c; border-radius:4px; background:#fce4ec; font-size:0.82em; cursor:pointer; color:#b71c1c;">Worst predicted position</button>');
  lines.push('<button data-preset="custom" class="posePresetBtn" style="padding:4px 10px; border:1px solid #0f3460; border-radius:4px; background:#eef2fa; font-size:0.82em; cursor:pointer; color:#0f3460;">Custom</button>');
  lines.push('</div>');
  lines.push('<div id="customPoseControls" style="display:none; padding:8px; border:1px solid #d0d7e0; border-radius:6px; background:#fafbfd;">');
  lines.push('<div style="display:grid; grid-template-columns:repeat(2,1fr); gap:6px;">');
  lines.push('<div><label style="font-size:0.78em; font-weight:600; color:#555;">Tilt H (°)</label><input type="number" id="simPoseTiltH" value="0" min="-5" max="5" step="0.5" style="width:100%; padding:3px 6px; border:1px solid #d0d7e0; border-radius:4px; font-size:0.85em;" class="simPoseInput"></div>');
  lines.push('<div><label style="font-size:0.78em; font-weight:600; color:#555;">Tilt V (°)</label><input type="number" id="simPoseTiltV" value="0" min="-5" max="5" step="0.5" style="width:100%; padding:3px 6px; border:1px solid #d0d7e0; border-radius:4px; font-size:0.85em;" class="simPoseInput"></div>');
  lines.push('<div><label style="font-size:0.78em; font-weight:600; color:#555;">ΔX (mm)</label><input type="number" id="simPoseDecX" value="0" min="-1" max="1" step="0.05" style="width:100%; padding:3px 6px; border:1px solid #d0d7e0; border-radius:4px; font-size:0.85em;" class="simPoseInput"></div>');
  lines.push('<div><label style="font-size:0.78em; font-weight:600; color:#555;">ΔY (mm)</label><input type="number" id="simPoseDecY" value="0" min="-1" max="1" step="0.05" style="width:100%; padding:3px 6px; border:1px solid #d0d7e0; border-radius:4px; font-size:0.85em;" class="simPoseInput"></div>');
  lines.push('</div></div>');
  lines.push('<div id="simPoseDisplay" style="margin-top:6px; padding:4px 8px; background:#eef2fa; border-radius:4px; font-size:0.8em; color:#0f3460;"><strong>Active pose for simulation:</strong> —</div>');
  lines.push('</div>');
  return lines.join('');
}

function buildPoseConclusionHTML(store, rows, nominal, median, conservative) {
  var nomS = nominal ? nominal.mtfa : NaN;
  var nomStrehl = nominal ? nominal.strehl : NaN;
  var nomMTF50 = nominal ? nominal.mtf50 : NaN;
  var medS = median.mtfa;
  var consS = conservative.mtfa;
  var bestP = store.best;
  var worstP = store.worst;
  var lines = [];

  lines.push('<details style="margin-bottom:10px; padding:8px 12px; background:#f7f9fc; border:1px solid #e0e6ef; border-radius:6px;">');
  lines.push('<summary style="font-size:0.8em; font-weight:600; color:#556; cursor:pointer;">What are Strehl ratio and MTFa?</summary>');
  lines.push('<p style="font-size:0.78em; color:#555; margin:6px 0 2px 0; line-height:1.5;"><strong>Strehl ratio</strong> compares the peak intensity of the eye\u2019s point spread function (PSF) to that of an optically perfect eye. A value of 1.0 means diffraction-limited (perfect); typical pseudophakic eyes range from 0.01 to 0.3 depending on aberrations and pupil size. Higher is better.</p>');
  lines.push('<p style="font-size:0.78em; color:#555; margin:2px 0 0 0; line-height:1.5;"><strong>MTFa</strong> (area under the MTF, or Modulation Transfer Function area) summarises overall contrast transfer across spatial frequencies up to 50 c/deg. It reflects how well the eye preserves detail and contrast at all scales. Higher MTFa means sharper retinal images and better predicted visual acuity.</p>');
  lines.push('</details>');
  lines.push('<div style="font-weight:700; color:#0f3460; margin-bottom:8px; font-size:0.95em;">Clinical interpretation</div>');

  // ── Delta-aware accessors ──
  var _useDeltaConc = rows.length > 0 && Number.isFinite(rows[0].deltaTiltXdeg);
  function _cTiltX(r) { return _useDeltaConc ? r.deltaTiltXdeg : r.tiltXdeg; }
  function _cTiltY(r) { return _useDeltaConc ? r.deltaTiltYdeg : r.tiltYdeg; }
  function _cDecX(r)  { return _useDeltaConc ? r.deltaDecXmm  : r.decXmm; }
  function _cDecY(r)  { return _useDeltaConc ? r.deltaDecYmm  : r.decYmm; }

  // ── Determine explored ranges ──
  var minTiltX = Infinity, maxTiltX = -Infinity;
  var minTiltY = Infinity, maxTiltY = -Infinity;
  var minDecX = Infinity, maxDecX = -Infinity;
  var minDecY = Infinity, maxDecY = -Infinity;
  for (var ri = 0; ri < rows.length; ri++) {
    var r = rows[ri];
    var tx = _cTiltX(r), ty = _cTiltY(r), dx = _cDecX(r), dy = _cDecY(r);
    if (tx < minTiltX) minTiltX = tx;
    if (tx > maxTiltX) maxTiltX = tx;
    if (ty < minTiltY) minTiltY = ty;
    if (ty > maxTiltY) maxTiltY = ty;
    if (dx < minDecX) minDecX = dx;
    if (dx > maxDecX) maxDecX = dx;
    if (dy < minDecY) minDecY = dy;
    if (dy > maxDecY) maxDecY = dy;
  }

  // ── Helper: find worst-case along a single axis ──
  function worstAlongAxis(axisGetter, otherAxes) {
    var worstRow = null;
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      var skip = false;
      for (var oi = 0; oi < otherAxes.length; oi++) {
        var oVal = otherAxes[oi].getter(r);
        var oThresh = otherAxes[oi].thresh;
        if (Math.abs(oVal) > oThresh) { skip = true; break; }
      }
      if (skip) continue;
      if (!Number.isFinite(r.mtfa)) continue;
      if (!worstRow || r.mtfa < worstRow.mtfa) worstRow = r;
    }
    return worstRow;
  }

  var refTitle = store.physiologicEnabled
    ? '⚛ Reference: physiological baseline position'
    : '⚛ Reference: nominal position (centred on corneal vertex, no tilt)';
  var refText = store.physiologicEnabled
    ? ('This is the physiological baseline used in the main simulation'
        + (store.basePose ? ' (' + formatPoseShort(store.basePose) + ')' : '')
        + '. All variations below are compared to this baseline.')
    : 'This is the baseline: the IOL is perfectly centred with no tilt, as modelled in the main simulation. All variations below are compared to this reference.';
  var refOutcomeLabel = store.physiologicEnabled
    ? 'physiological baseline'
    : 'nominal position';

  // ── 1. Reference: baseline / nominal position ──
  lines.push('<div style="background:#eef2fa; border-left:3px solid #0f3460; padding:8px 12px; border-radius:5px; margin-bottom:8px;">');
  lines.push('<div style="font-weight:600; color:#0f3460; font-size:0.86em; margin-bottom:4px;">' + refTitle + '</div>');
  if (nominal && Number.isFinite(nomS)) {
    lines.push('<p style="font-size:0.83em; color:#333; margin:0;">MTFa = <strong>' + fmtNum(nomS,4) + '</strong>, MTF50 = <strong>' + fmtNum(nomMTF50,4) + '</strong>, Strehl = <strong>' + fmtNum(nomStrehl,4) + '</strong>. ' + refText + '</p>');
  }
  lines.push('</div>');

  // ── 2. Statistical summary: Median & Conservative ──
  lines.push('<div style="background:#f4f7fc; border-left:3px solid #4a6fa5; padding:8px 12px; border-radius:5px; margin-bottom:8px;">');
  lines.push('<div style="font-weight:600; color:#3a5a8a; font-size:0.86em; margin-bottom:4px;">📊 Statistical summary across all ' + rows.length + ' tested positions</div>');
  if (Number.isFinite(medS) && Number.isFinite(nomS)) {
    var medDelta = ((medS - nomS) / nomS * 100);
    var medVA = poseEstimateVALineChange(medS, nomS);
    var medVATxt = poseFmtVALines(medVA);
    lines.push('<p style="font-size:0.83em; color:#333; margin:2px 0 4px 0;"><strong>Median (p50)</strong> : MTFa = ' + fmtNum(medS,4) + ' (' + (medDelta >= 0 ? '+' : '') + fmtNum(medDelta,1) + '% vs reference). The median represents the "typical" outcome: half the tested positions perform better, half perform worse. '
      + (medVATxt ? 'In practice, this translates to <strong>' + medVATxt + '</strong> compared to the ' + refOutcomeLabel + '.' : '') + '</p>');
  }
  if (Number.isFinite(consS) && Number.isFinite(nomS)) {
    var consDelta = ((consS - nomS) / nomS * 100);
    var consVA = poseEstimateVALineChange(consS, nomS);
    var consVATxt = poseFmtVALines(consVA);
    lines.push('<p style="font-size:0.83em; color:#333; margin:2px 0 4px 0;"><strong>Conservative estimate (p10)</strong> : MTFa = ' + fmtNum(consS,4) + ' (' + (consDelta >= 0 ? '+' : '') + fmtNum(consDelta,1) + '% vs reference). The 10th percentile means that <strong>90% of the tested positions perform at least this well</strong>. This is a "worst realistic case" : '
      + (consVATxt ? 'it corresponds to <strong>' + consVATxt + '</strong>.' : 'the impact on VA remains clinically minor.') + '</p>');
  }
  lines.push('</div>');

  // ── 2-bis. Off-centre improvement callout (Round 39 — 2026-05-22) ──
  //
  // When the BEST tested pose is significantly off-centre AND clearly beats
  // the reference (≥ 5% MTFa gain), surface a clinical note explaining that
  // the cornea probably has intrinsic decentred aberrations (chord-α coma,
  // asymmetric astigmatism, post-LASIK) that the IOL could partially
  // compensate.  This is a DIAGNOSTIC finding, not a surgical recommendation
  // — the surgeon should NOT intentionally decentre the implant.
  if (bestP && Number.isFinite(bestP.mtfa) && Number.isFinite(nomS) && nomS > 0) {
    var bestDeltaPct = (bestP.mtfa - nomS) / nomS * 100;
    var bestDx = Number.isFinite(bestP.deltaDecXmm) ? bestP.deltaDecXmm : (bestP.decXmm || 0);
    var bestDy = Number.isFinite(bestP.deltaDecYmm) ? bestP.deltaDecYmm : (bestP.decYmm || 0);
    var bestTx = Number.isFinite(bestP.deltaTiltXdeg) ? bestP.deltaTiltXdeg : (bestP.tiltXdeg || 0);
    var bestTy = Number.isFinite(bestP.deltaTiltYdeg) ? bestP.deltaTiltYdeg : (bestP.tiltYdeg || 0);
    var bestRadialMm = Math.sqrt(bestDx*bestDx + bestDy*bestDy);
    var bestTiltMag  = Math.sqrt(bestTx*bestTx + bestTy*bestTy);
    var isOffCentre  = (bestRadialMm > 0.05) || (bestTiltMag > 0.5);
    var GAIN_THRESHOLD_PCT = 5.0;
    if (bestDeltaPct >= GAIN_THRESHOLD_PCT && isOffCentre) {
      var bestVA = poseEstimateVALineChange(bestP.mtfa, nomS);
      var bestVATxt = poseFmtVALines(bestVA);
      // Suggest most likely cause based on shape of the displacement.
      var causeHint = '';
      if (bestRadialMm > 0.05 && bestTiltMag <= 0.5) {
        causeHint = 'a decentred corneal apex (chord-&alpha; effect, common in healthy eyes and after refractive surgery)';
      } else if (bestRadialMm <= 0.05 && bestTiltMag > 0.5) {
        causeHint = 'an oblique corneal astigmatism component or sub-clinical tilt of the corneal axis';
      } else {
        causeHint = 'a combination of decentred apex and asymmetric astigmatism';
      }
      // Direction qualifier for the displacement vector
      var dxLabel = bestDx >= 0 ? '+X raw (nasal OD / temporal OS)' : '-X raw (temporal OD / nasal OS)';
      var dyLabel = bestDy >= 0 ? '+Y (superior)' : '-Y (inferior)';
      var poseLabel = [];
      if (Math.abs(bestDx) > 0.01) poseLabel.push('ΔX = ' + fmtNum(bestDx, 2) + ' mm ' + dxLabel);
      if (Math.abs(bestDy) > 0.01) poseLabel.push('ΔY = ' + fmtNum(bestDy, 2) + ' mm ' + dyLabel);
      if (Math.abs(bestTx) > 0.1)  poseLabel.push('Tilt V = ' + fmtNum(bestTx, 1) + '°');
      if (Math.abs(bestTy) > 0.1)  poseLabel.push('Tilt H = ' + fmtNum(bestTy, 1) + '°');
      lines.push('<div style="background:#fff7ed; border-left:3px solid #c2410c; padding:8px 12px; border-radius:5px; margin-bottom:8px;">');
      lines.push('<div style="font-weight:600; color:#9a3412; font-size:0.86em; margin-bottom:4px;">💡 Off-centre position improves performance</div>');
      lines.push('<p style="font-size:0.83em; color:#3f3f46; margin:0 0 4px 0;">The best tested pose is <strong>not</strong> the centred reference — moving the IOL to <strong>' + poseLabel.join(', ') + '</strong> raises MTFa by <strong>+' + fmtNum(bestDeltaPct,1) + '%</strong>' + (bestVATxt ? ' (' + bestVATxt + ')' : '') + '.</p>');
      lines.push('<p style="font-size:0.78em; color:#7c2d12; margin:4px 0 0 0; line-height:1.4;">This suggests ' + causeHint + '. The toric IOL could partially compensate when positioned off the geometric centre. <strong>Diagnostic note only</strong> — do NOT intentionally decentre the implant surgically (the capsular bag governs final pose). This finding indicates the patient has aberrations beyond pure regular astigmatism and may benefit from a customised toric design.</p>');
      lines.push('</div>');
    }
  }

  // ── 3. Axis-by-axis breakdown ──
  lines.push('<div style="font-weight:600; color:#0f3460; font-size:0.88em; margin:10px 0 6px 0;">🔍 Axis-by-axis analysis</div>');

  // -- Tilt V (internal: tiltXdeg) --
  var hasTiltX = (maxTiltX - minTiltX) > 0.01;
  if (hasTiltX) {
    var worstTiltX = worstAlongAxis(_cTiltX, [{ getter: _cTiltY, thresh: 0.01 }, { getter: _cDecX, thresh: 0.001 }, { getter: _cDecY, thresh: 0.001 }]);
    lines.push(_buildPCAxisSection({
      label: _useDeltaConc ? 'Δ Tilt V' : 'Tilt V', decimals: 1,
      desc: 'Vertical tilt: antero-posterior rotation around the horizontal axis (superior–inferior).',
      minVal: minTiltX, maxVal: maxTiltX, worstRow: worstTiltX, nomS: nomS, axisValFn: _cTiltX,
      goodMsg: 'The IOL tolerates this tilt range very well.', okMsg: 'This remains clinically acceptable.', badMsg: 'This tilt magnitude could be clinically relevant.'
    }));
  }

  // -- Tilt H (internal: tiltYdeg) --
  var hasTiltY = (maxTiltY - minTiltY) > 0.01;
  if (hasTiltY) {
    var worstTiltY = worstAlongAxis(_cTiltY, [{ getter: _cTiltX, thresh: 0.01 }, { getter: _cDecX, thresh: 0.001 }, { getter: _cDecY, thresh: 0.001 }]);
    lines.push(_buildPCAxisSection({
      label: _useDeltaConc ? 'Δ Tilt H' : 'Tilt H', decimals: 1,
      desc: 'Horizontal tilt: naso–temporal antero-posterior rotation.'
        + (getLoadedEyeSide() === 'OS'
           ? ' For OS: positive = temporal posterior, negative = nasal posterior.'
           : (getLoadedEyeSide() === 'OD'
              ? ' For OD: negative = temporal posterior, positive = nasal posterior.'
              : ' Temporal posterior is the typical physiological orientation.')),
      minVal: minTiltY, maxVal: maxTiltY, worstRow: worstTiltY, nomS: nomS, axisValFn: _cTiltY,
      goodMsg: 'The IOL tolerates this tilt range very well.', okMsg: 'This remains clinically acceptable.', badMsg: 'This tilt magnitude could be clinically relevant.'
    }));
  }

  // -- Decentration X --
  var hasDecX = (maxDecX - minDecX) > 0.001;
  if (hasDecX) {
    var worstDecX = worstAlongAxis(_cDecX, [{ getter: _cTiltX, thresh: 0.01 }, { getter: _cTiltY, thresh: 0.01 }, { getter: _cDecY, thresh: 0.001 }]);
    var eyeSideLocal = getLoadedEyeSide();
    lines.push(_buildPCAxisSection({
      label: 'Decentration ΔX', decimals: 2,
      desc: 'Horizontal shift of the IOL relative to the corneal vertex in the raw-grid frame.' + (eyeSideLocal === 'OD' ? ' For this OD eye: +ΔX = nasal, −ΔX = temporal.' : eyeSideLocal === 'OS' ? ' For this OS eye: +ΔX = temporal, −ΔX = nasal.' : ''),
      minVal: minDecX, maxVal: maxDecX, worstRow: worstDecX, nomS: nomS, axisValFn: _cDecX,
      anatomSuffix: worstDecX ? decXAnatomicalLabel(_cDecX(worstDecX)) : '',
      goodMsg: 'Excellent horizontal tolerance.', okMsg: 'Clinically acceptable decentration tolerance.', badMsg: 'A decentration of this magnitude could degrade vision.'
    }));
  }

  // -- Decentration Y --
  var hasDecY = (maxDecY - minDecY) > 0.001;
  if (hasDecY) {
    var worstDecY = worstAlongAxis(_cDecY, [{ getter: _cTiltX, thresh: 0.01 }, { getter: _cTiltY, thresh: 0.01 }, { getter: _cDecX, thresh: 0.001 }]);
    lines.push(_buildPCAxisSection({
      label: 'Decentration ΔY', decimals: 2,
      desc: 'Vertical shift of the IOL. +ΔY = superior, −ΔY = inferior.',
      minVal: minDecY, maxVal: maxDecY, worstRow: worstDecY, nomS: nomS, axisValFn: _cDecY,
      anatomSuffix: worstDecY ? decYAnatomicalLabel(_cDecY(worstDecY)) : '',
      goodMsg: 'Excellent vertical tolerance.', okMsg: 'Clinically acceptable vertical tolerance.', badMsg: 'A vertical decentration of this magnitude could degrade vision.'
    }));
  }

  // ── 4. Overall verdict (delegated) ──
  var accessors = { tiltX: _cTiltX, tiltY: _cTiltY, decX: _cDecX, decY: _cDecY };
  var sz = _computePCSafeZones(rows, nomS, accessors);
  var verdict = _buildPCVerdictBlock(sz, nomS, worstP);
  lines.push(verdict.html);

  // ── Convention notes ──
  var eyeSide = getLoadedEyeSide();
  lines.push('<details style="margin-top:6px;"><summary style="font-size:0.78em; color:#888; cursor:pointer;">Convention notes</summary>');
  lines.push('<p style="font-size:0.76em; color:#666; margin:4px 0 2px 0;"><strong>Horizontal tilt (tiltH)</strong>: Nasal–temporal AP tilt (internally tiltYdeg). Temporal posterior is the typical physiological orientation. <strong>Vertical tilt (tiltV)</strong>: Superior–inferior AP tilt (internally tiltXdeg).</p>');
  if (eyeSide) {
    lines.push('<p style="font-size:0.76em; color:#666; margin:2px 0 0 0;"><strong>ΔX (' + eyeSide + ')</strong>: '
      + (eyeSide === 'OD' ? '+ΔX = nasal, −ΔX = temporal.' : '+ΔX = temporal, −ΔX = nasal.')
      + ' <strong>ΔY</strong>: +ΔY = superior, −ΔY = inferior.</p>');
  }
  lines.push('<p style="font-size:0.76em; color:#666; margin:2px 0 0 0;"><strong>VA approximation</strong>: logMAR change ≈ −0.63 × ln(MTFa<sub>test</sub>/MTFa<sub>ref</sub>). 1 VA line = 0.1 logMAR.</p>');
  lines.push('</details>');

  // ── Pose selector (delegated) ──
  lines.push(_buildPCPoseSelectorHTML(store, bestP, worstP));

  return {
    html: lines.join(''),
    verdictBorder: verdict.verdictBorder,
    verdictIcon: verdict.verdictIcon,
    verdictTitle: verdict.verdictTitle,
    safeMaxTiltOne: sz.safeMaxTiltOne,
    safeMaxDecOne: sz.safeMaxDecOne,
    safePct: sz.safePct,
    nTotal: sz.nTotal,
    overallWorstVA: verdict.overallWorstVA,
    nomS: nomS,
    nomStrehl: nomStrehl
  };
}

/** Update inline summary in step 6 config panel */
function updatePoseInlineSummary(store, nominal, conclusionResult) {
  var poseInlineSummary = document.getElementById('poseInlineSummary');
  var poseInlineReport = document.getElementById('poseInlineReport');
  if (!poseInlineSummary || !poseInlineReport) return;

  var verdictBorder = conclusionResult.verdictBorder;
  var verdictIcon = conclusionResult.verdictIcon;
  var verdictTitle = conclusionResult.verdictTitle;
  var safeMaxTiltOne = conclusionResult.safeMaxTiltOne;
  var safeMaxDecOne = conclusionResult.safeMaxDecOne;
  var safePct = conclusionResult.safePct;
  var nTotal = conclusionResult.nTotal;
  var overallWorstVA = conclusionResult.overallWorstVA;
  var nomS = conclusionResult.nomS;
  var nomStrehl = conclusionResult.nomStrehl;

  var pInl = '<div style="font-weight:700; color:' + verdictBorder + '; margin-bottom:6px;">' + verdictIcon + ' ' + verdictTitle + '</div>';
  // Safe zone text
  var safeOneParts2 = [];
  if (safeMaxTiltOne > 0) safeOneParts2.push('tilts up to ±' + fmtNum(safeMaxTiltOne,1) + '°');
  if (safeMaxDecOne > 0) safeOneParts2.push('decentrations up to ±' + fmtNum(safeMaxDecOne,2) + ' mm');
  if (safeOneParts2.length > 0) {
    pInl += '<div>No clinically significant VA loss predicted for ' + safeOneParts2.join(' and ') + ' (each acting independently). '
      + 'This covers <strong>' + safePct + '% of the ' + nTotal + ' simulated configurations</strong>.</div>';
  }
  if (Number.isFinite(overallWorstVA) && overallWorstVA < 1.0) {
    pInl += '<div style="margin-top:4px; color:#2e7d32; font-weight:600;">Across the entire tested range, no configuration reaches a predicted loss of 1 VA line. This IOL shows excellent tolerance to positioning variations.</div>';
  }
  // Reference
  var posRefLabel = store.physiologicEnabled ? 'Physiological baseline' : 'Nominal centration';
  pInl += '<div style="margin-top:6px; padding:6px 10px; border-radius:5px; border-left:3px solid #0f3460; background:#0f346011;">';
  pInl += '<strong>Reference:</strong> ' + posRefLabel;
  if (nominal && Number.isFinite(nomS)) pInl += ' — MTFa ' + fmtNum(nomS,4) + ', Strehl ' + fmtNum(nomStrehl,4);
  pInl += '</div>';
  // Best predicted position
  if (store.best) {
    pInl += '<div style="margin-top:4px; font-size:0.9em;"><strong>Best predicted position:</strong> ' + formatPoseShort(store.best) + ' — MTFa ' + fmtNum(store.best.mtfa,4) + ', Strehl ' + fmtNum(store.best.strehl,4) + '</div>';
  }
  poseInlineReport.innerHTML = pInl;
  poseInlineSummary.style.display = 'block';
}

/**
 * Render the IOL positional tolerance analysis results.
 * Displays summary metrics table, 2D heatmaps (tilt/decentration tolerance maps),
 * Monte Carlo histogram, 1D cross-section profiles, clinical interpretation with
 * axis-by-axis worst-case analysis, overall verdict, and pose selector controls.
 *
 * @param {Object} store - IOL pose analysis store (rows, summary, nominal, best, worst, etc.)
 */
function renderIOLPoseDistanceSummary(store) {
  var tabEl = document.getElementById('poseSummaryContent');
  var el = tabEl || document.getElementById('iolPoseSummary');
  if (!el) return;
  var poseArea = document.getElementById('poseResultsArea');
  if (poseArea) poseArea.style.display = 'block';

  // 1. Build & inject main table
  el.innerHTML = buildPoseMainTableHTML(store);

  // 2. Prepare chart data + inject chart HTML
  var chartsGrid = document.getElementById('iolPoseChartsGrid');
  var chartData = preparePoseChartData(store.rows, store);
  chartsGrid.innerHTML = chartData.html;

  // 3. Render canvas charts (deferred)
  renderPoseCanvasCharts(chartData, store.rows, store);

  // 4. Build & inject conclusion
  var s = store.summary || {};
  var nominal = store.nominal;
  var median = { strehl: s.strehl ? s.strehl.p50 : NaN, mtf50: s.mtf50 ? s.mtf50.p50 : NaN, mtfa: s.mtfa ? s.mtfa.p50 : NaN, vsotf: s.vsotf ? s.vsotf.p50 : NaN, ee20: s.ee20 ? s.ee20.p50 : NaN, haloRatio: s.haloRatio ? s.haloRatio.p50 : NaN };
  var conservative = { strehl: s.strehl ? s.strehl.p10 : NaN, mtf50: s.mtf50 ? s.mtf50.p10 : NaN, mtfa: s.mtfa ? s.mtfa.p10 : NaN, vsotf: s.vsotf ? s.vsotf.p10 : NaN, ee20: s.ee20 ? s.ee20.p10 : NaN, haloRatio: s.haloRatio ? s.haloRatio.p90 : NaN };
  var result = null;
  var conclusionDiv = document.getElementById('iolPoseConclusionDiv');
  if (conclusionDiv) {
    result = buildPoseConclusionHTML(store, store.rows, nominal, median, conservative);
    conclusionDiv.innerHTML = result.html;
    _bindPoseSelectorEvents(conclusionDiv);
    refreshSimPoseDisplay();
  }

  // 5. Update config panel + inline summary
  var configEl = document.getElementById('iolPoseSummary');
  if (configEl && tabEl) configEl.innerHTML = '';
  if (result) updatePoseInlineSummary(store, nominal, result);
}


// ── Selected pose for main simulation (now a DELTA around physiological baseline) ──
// R270 audit hardening: tolerate standalone/audit harness loading before APP.uiState exists.
if (typeof APP !== 'undefined') {
  APP.uiState = APP.uiState || {};
  APP.uiState.selectedSimPose = APP.uiState.selectedSimPose || zeroPose();
}

// Safe delta extraction: avoids || fallback that double-counts baseline when delta=0
function pickPresetDelta(row, deltaKey, totalKey) {
  if (row && Number.isFinite(row[deltaKey])) return row[deltaKey];
  // If baseline is active and no delta field exists, return 0 to avoid
  // falling back to the total (effective) value which already includes baseline.
  if (getPhysiologicPoseConfig().enabled) return 0;
  return (row && Number.isFinite(row[totalKey])) ? row[totalKey] : 0;
}

function applyPosePreset(which) {
  var store = APP.appState.iolPoseAnalysis;
  var deltaPose = zeroPose();
  var customCtrl = document.getElementById('customPoseControls');
  if (customCtrl) customCtrl.style.display = 'none';

  if (which === 'best' && store && store.best) {
    deltaPose = {
      decXmm:   pickPresetDelta(store.best, 'deltaDecXmm',   'decXmm'),
      decYmm:   pickPresetDelta(store.best, 'deltaDecYmm',   'decYmm'),
      rotDeg:   0,
      tiltXdeg: pickPresetDelta(store.best, 'deltaTiltXdeg', 'tiltXdeg'),
      tiltYdeg: pickPresetDelta(store.best, 'deltaTiltYdeg', 'tiltYdeg'),
      deltaELPmm: pickPresetDelta(store.best, 'deltaELPmm', 'deltaELPmm')
    };
  } else if (which === 'worst' && store && store.worst) {
    deltaPose = {
      decXmm:   pickPresetDelta(store.worst, 'deltaDecXmm',   'decXmm'),
      decYmm:   pickPresetDelta(store.worst, 'deltaDecYmm',   'decYmm'),
      rotDeg:   0,
      tiltXdeg: pickPresetDelta(store.worst, 'deltaTiltXdeg', 'tiltXdeg'),
      tiltYdeg: pickPresetDelta(store.worst, 'deltaTiltYdeg', 'tiltYdeg'),
      deltaELPmm: pickPresetDelta(store.worst, 'deltaELPmm', 'deltaELPmm')
    };
  } else if (which === 'custom') {
    if (customCtrl) customCtrl.style.display = '';
    updateSimPoseFromCustom();
    return;
  }

  APP.uiState.selectedSimPose = deltaPose;
  refreshSimPoseDisplay();
  notifyPhysPoseChanged('simulation-pose-preset');
}

function updateSimPoseFromCustom() {
  // UI "Tilt H" -> internal tiltYdeg (horizontal naso-temporal)
  // UI "Tilt V" -> internal tiltXdeg (vertical sup-inf)
  var tH = parseFloatSafe(inputEl('simPoseTiltH').value, 0);
  var tV = parseFloatSafe(inputEl('simPoseTiltV').value, 0);
  var dx = parseFloatSafe(inputEl('simPoseDecX').value, 0);
  var dy = parseFloatSafe(inputEl('simPoseDecY').value, 0);

  tH = Math.max(-5, Math.min(5, tH));
  tV = Math.max(-5, Math.min(5, tV));
  dx = Math.max(-1, Math.min(1, dx));
  dy = Math.max(-1, Math.min(1, dy));

  APP.uiState.selectedSimPose = {
    decXmm: dx,
    decYmm: dy,
    rotDeg: 0,
    tiltXdeg: tV,    // Tilt V -> tiltXdeg
    tiltYdeg: tH,    // Tilt H -> tiltYdeg
    deltaELPmm: 0
  };

  refreshSimPoseDisplay();
  notifyPhysPoseChanged('simulation-pose-custom');
}

function wirePhysPoseInputInvalidationR74() {
  if (typeof document === 'undefined') return;
  var ids = [
    'cfgPhysAlphaDeg', 'cfgPhysTemporalDecMm', 'cfgPhysMaxTiltDeg',
    'cfgPhysBioChordMu', 'cfgPhysBioChordAlpha', 'cfgPhysBioLensTilt',
    'cfgPhysBioACD', 'cfgPhysBioPupilDecMm', 'cfgPhysBioRcornea',
    'cfgPhysCustTiltH', 'cfgPhysCustTiltV', 'cfgPhysCustDecX', 'cfgPhysCustDecY'
  ];
  ids.forEach(function(id) {
    var el = document.getElementById(id);
    if (!el || el._aiolsciR74PoseBound) return;
    el._aiolsciR74PoseBound = true;
    var handler = function() {
      if (id.indexOf('cfgPhysBio') === 0) {
        try { onBiometricFieldChange(); } catch (_) { refreshSimPoseDisplay(); }
      } else {
        refreshSimPoseDisplay();
      }
      if (id === 'cfgPhysAlphaDeg' || id === 'cfgPhysTemporalDecMm' || id === 'cfgPhysMaxTiltDeg') {
        try { refreshPentacamPoseStatus(); } catch (_) {}
      }
      notifyPhysPoseChanged('physiologic-pose-field:' + id);
    };
    el.addEventListener('input', handler);
    el.addEventListener('change', handler);
  });
}
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wirePhysPoseInputInvalidationR74);
  else setTimeout(wirePhysPoseInputInvalidationR74, 0);
}

// Round 44d (2026-05-23) — explicit window exports for the Pentacam pose
// helpers, so the pentacamParser can call them reliably regardless of script
// load order or scope.
if (typeof window !== 'undefined') {
  try {
    window.getPentacamPoseFromStore = getPentacamPoseFromStore;
    window.refreshPentacamPoseStatus = refreshPentacamPoseStatus;
    window.onPhysPoseModeChange = onPhysPoseModeChange;
    // Override the legacy support/iolPose.js implementation explicitly.
    // This is the side-aware, Pentacam-aware pose resolver used by all Round 44
    // simulations.
    window.getEffectivePose = getEffectivePose;
    window.buildPhysiologicBaselinePose = buildPhysiologicBaselinePose;
    window.inferKappaFromChordAlpha = inferKappaFromChordAlpha;
    window.wirePhysPoseInputInvalidationR74 = wirePhysPoseInputInvalidationR74;
  } catch (_) {}
}
