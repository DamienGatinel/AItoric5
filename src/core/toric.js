// src/core/toric.js
//
// Module Toric : description synthetique d'un terme torique ajoute a l'implant,
// et optimisation IQ (Image Quality) torique — recherche du meilleur compromis
// magnitude/axe pour corriger l'astigmatisme cornéen.
//
// 14 fonctions dont wrapAxis180Deg, fitZernikeModesOnOPDFinite (wrapper safe-finite
// autour de fitZernikeModesOnOPD), buildSyntheticToricDescriptorFromCornea,
// evalSyntheticToricAtLocalCoords, precomputeToricBasisMaps, scoreToricCandidate*,
// robustScoreToricCandidate, etc.
//
// Note sur fitZernikeModesOnOPDFinite :
//   Cette fonction vivait dans la section SYNTHETIC TORIC TERM avant extraction.
//   C'est un wrapper d'une ligne autour de fitZernikeModesOnOPD (qui est dans
//   src/core/zernike.js). En deplacant le bloc toric ici, la dependance croisee
//   signalee dans zernike.js devient zernike.js <-> toric.js (toujours safe via
//   function hoisting global).
//
// Dependances runtime :
//   - core/math.js       : (aucune directe, indirecte par d'autres)
//   - core/zernike.js    : clamp01, fitZernikeModesOnOPD
//   - core/psfMtf.js     : psfFromWavefront, otfFromPsf, mtfFromOtf, vsotfFromOtf,
//                          sampleMTFa, encircledEnergy
//   - core/optics.js     : fitPistonTiltDefocus
//   - app-monolith.js    : rand01, randNormal, mean, optimizeToricCornea
//
// UI : 2 acces a document.getElementById (readFirstNumericInput, readFirstCheckbox)
// pour lire quelques champs optionnels. Acceptable en l'etat.
//
// Extrait de src/app-monolith.js sans modification de code.

// ============================================================
//  SYNTHETIC TORIC TERM TO ADD TO THE IMPLANT
// ============================================================

function wrapAxis180Deg(deg) {
  if (!Number.isFinite(deg)) return NaN;
  let a = deg % 180;
  if (a < 0) a += 180;
  return a;
}

function fitZernikeModesOnOPDFinite(opd, X, Y, mask, N, pupilRadiusMm, modeList) {
  const finiteMask = new Uint8Array(N);
  for (let i = 0; i < N; i++) finiteMask[i] = (mask[i] && Number.isFinite(opd[i])) ? 1 : 0;
  return fitZernikeModesOnOPD(opd, X, Y, finiteMask, N, pupilRadiusMm, modeList);
}

function buildSyntheticToricDescriptorFromCornea(
  corneaOPD, X, Y, mask, N, pupilRadiusMm, fraction, cylinderUncertaintyD, axisMisalignDeg
) {
  const modes = [{ n: 2, m: -2 }, { n: 2, m: 2 }];
  const fit = fitZernikeModesOnOPDFinite(corneaOPD, X, Y, mask, N, pupilRadiusMm, modes);
  if (!fit.ok) {
    return { ok: false, enabled: false, refRadiusMm: pupilRadiusMm, cNeg: 0, cPos: 0, info: { error: 'Z(2,±2) fit failed' } };
  }
  const corneaNeg = fit.coeffs[0];
  const corneaPos = fit.coeffs[1];
  const mag = Math.hypot(corneaNeg, corneaPos);
  const axisRad = 0.5 * Math.atan2(corneaNeg, corneaPos);
  const sqrt6 = Math.sqrt(6);
  const residualCoeffUm = Math.max(0, Number(cylinderUncertaintyD) || 0) * pupilRadiusMm * pupilRadiusMm / (4 * sqrt6);
  const requestedRemovalMag = clamp01(fraction) * mag;
  const removalMag = Math.max(0, requestedRemovalMag - residualCoeffUm);
  const designAxisRad = axisRad + ((Number(axisMisalignDeg) || 0) * Math.PI / 180);
  const remNeg = removalMag * Math.sin(2 * designAxisRad);
  const remPos = removalMag * Math.cos(2 * designAxisRad);
  return {
    ok: true, enabled: removalMag > 1e-12, refRadiusMm: pupilRadiusMm,
    cNeg: -remNeg, cPos: -remPos,
    info: {
      corneaCoeffNeg: corneaNeg, corneaCoeffPos: corneaPos,
      originalMag: mag, originalAxisDeg: wrapAxis180Deg(axisRad * 180 / Math.PI),
      requestedFraction: clamp01(fraction), cylinderUncertaintyD: Math.max(0, Number(cylinderUncertaintyD) || 0),
      residualCoeffUm, removalMag,
      designAxisDeg: wrapAxis180Deg(designAxisRad * 180 / Math.PI),
      implantCoeffNeg: -remNeg, implantCoeffPos: -remPos, implantMag: removalMag
    }
  };
}

function evalSyntheticToricAtLocalCoords(u, v, toric) {
  if (!toric || !toric.enabled) return 0;
  const R = toric.refRadiusMm;
  if (!(R > 0)) return 0;
  const invR2 = 1 / (R * R);
  const sqrt6 = Math.sqrt(6);
  const zNeg = sqrt6 * (2 * u * v) * invR2;
  const zPos = sqrt6 * (u * u - v * v) * invR2;
  return toric.cNeg * zNeg + toric.cPos * zPos;
}

function readFirstNumericInput(ids, fallback) {
  for (const id of ids) {
    const el = document.getElementById(id);
    if (!el) continue;
    const v = parseFloat(el.value);
    if (Number.isFinite(v)) return v;
  }
  return fallback;
}

function readFirstCheckbox(ids, fallback) {
  for (const id of ids) {
    const el = document.getElementById(id);
    if (el && typeof el.checked === 'boolean') return !!el.checked;
  }
  return !!fallback;
}

function getIOLPoseToricSettingsFromUI() {
  return {
    enabled: readFirstCheckbox(['iolPoseUseSyntheticToric'], true),
    correctionPct: readFirstNumericInput(['iolPoseToricFrac', 'toricCorrectionFrac', 'cfgAstigFrac'], 100),
    axisMisalignDeg: readFirstNumericInput(['iolPoseToricAxisMisalign', 'toricAxisMisalign', 'cfgAxisMisalign'], 0),
    cylinderUncertaintyD: readFirstNumericInput(['iolPoseToricResidualD'], 0)
  };
}

function buildSyntheticToricDescriptorFromCurrentCornea(corneaOPD, grid) {
  const N = grid.gridN * grid.gridN;
  const settings = getIOLPoseToricSettingsFromUI();
  const pupilRadiusMm = Math.max(Math.abs(grid.x[0]), Math.abs(grid.x[grid.x.length - 1]));
  if (!settings.enabled) {
    return { ok: true, enabled: false, refRadiusMm: pupilRadiusMm, cNeg: 0, cPos: 0, info: { disabled: true, requestedFraction: 0, cylinderUncertaintyD: 0 } };
  }
  return buildSyntheticToricDescriptorFromCornea(
    corneaOPD, grid.X, grid.Y, grid.mask, N, pupilRadiusMm,
    (settings.correctionPct || 0) / 100, settings.cylinderUncertaintyD || 0, settings.axisMisalignDeg || 0
  );
}


// Build a synthetic toric descriptor directly from the last AstigLab/Toric
// Optimizer result.  This is the descriptor that should be used by the IOL
// Position Robustness test in AISTILAB: the tested optical object is the
// monofocal base profile PLUS the cylinder/axis that the optimizer selected at
// the IOL plane.  Do not rebuild this descriptor from the corneal Zernike fit:
// that would test a different toric power and convention.
function buildSyntheticToricDescriptorFromLastToricOptimizer(grid, opts) {
  opts = opts || {};
  if (!grid || !grid.x || !grid.X || !grid.mask) {
    return { ok: false, enabled: false, info: { error: 'missing_grid' } };
  }
  var app = (typeof APP !== 'undefined' && APP && APP.appState) ? APP.appState : null;
  var last = app && app.toricLastResult;
  var sim  = app && app.toricLastSimContext;
  var best = last && last.best;
  if (!best || !Number.isFinite(+best.cyl_D) || !Number.isFinite(+best.axis_deg)) {
    return {
      ok: false,
      enabled: false,
      info: {
        error: 'missing_toric_optimizer_best',
        message: 'Run AstigLab / Toric Optimizer first; IOL Position Robustness must use the optimized IOL-plane toric overlay.'
      }
    };
  }

  var requireFresh = !!opts.requireFreshContext;
  var warnings = [];
  if (requireFresh) {
    if (!sim) {
      return { ok: false, enabled: false, info: { error: 'missing_toric_optimizer_context', message: 'The last optimizer context is missing; rerun AstigLab before IOL Position Robustness.' } };
    }
    if (opts.currentCorneaId && sim.corneaId && String(opts.currentCorneaId) !== String(sim.corneaId)) {
      return { ok: false, enabled: false, info: { error: 'stale_toric_optimizer_cornea', message: 'The loaded cornea differs from the cornea used by the last AstigLab run; rerun AstigLab first.', currentCorneaId: opts.currentCorneaId, optimizedCorneaId: sim.corneaId } };
    }
    if (opts.currentImplantId && sim.implantId && String(opts.currentImplantId) !== String(sim.implantId)) {
      return { ok: false, enabled: false, info: { error: 'stale_toric_optimizer_implant', message: 'The selected monofocal profile differs from the IOL used by the last AstigLab run; rerun AstigLab first.', currentImplantId: opts.currentImplantId, optimizedImplantId: sim.implantId } };
    }
    if (!sim.corneaId) warnings.push('optimizer_context_has_no_corneaId');
    if (!sim.implantId) warnings.push('optimizer_context_has_no_implantId');
  }

  var x0 = grid.x[0], xN = grid.x[grid.x.length - 1];
  var pupilRadiusMm = Math.max(Math.abs(x0), Math.abs(xN));
  var R_iol = (sim && Number.isFinite(+sim.R_iol_mm) && +sim.R_iol_mm > 0) ? +sim.R_iol_mm : pupilRadiusMm;
  var cyl_D = Math.max(0, +best.cyl_D || 0);
  var axis_deg = wrapAxis180Deg(+best.axis_deg || 0);
  var SQRT6 = Math.sqrt(6);
  var synthNS = (typeof window !== 'undefined' && window.toricSynthZernike)
    ? window.toricSynthZernike
    : (typeof global !== 'undefined' ? global.toricSynthZernike : null);
  var c = (synthNS && typeof synthNS.cylDtoCoefUm === 'function')
    ? synthNS.cylDtoCoefUm(cyl_D, R_iol)
    : (cyl_D * R_iol * R_iol) / (4 * SQRT6);
  var th = axis_deg * Math.PI / 180;
  var cNeg = c * Math.sin(2 * th);
  var cPos = c * Math.cos(2 * th);
  var enabled = cyl_D > 1e-9 && Math.hypot(cNeg, cPos) > 1e-12;
  var beamTransform = sim && (sim.beamTransform || (sim.propagation && sim.propagation.beamScale) || null);
  var iolSphereD = sim && Number.isFinite(+sim.iolSphere_D) ? +sim.iolSphere_D
    : (sim && sim.biometry && sim.biometry._iolInfo && Number.isFinite(+sim.biometry._iolInfo.iolSphere_D) ? +sim.biometry._iolInfo.iolSphere_D : NaN);

  return {
    ok: true,
    enabled: enabled,
    refRadiusMm: R_iol,
    cNeg: enabled ? cNeg : 0,
    cPos: enabled ? cPos : 0,
    beamTransform: beamTransform || null,
    info: {
      source: 'toric_optimizer_best_iol_plane',
      testedCylinder_D: cyl_D,
      testedAxis_deg: axis_deg,
      cylinderPlane: 'iol',
      axisConvention: 'positive_cylinder_IOL_mark_axis_TABO',
      R_iol_mm: R_iol,
      pupilRadiusMm: pupilRadiusMm,
      implantCoeffNeg: enabled ? cNeg : 0,
      implantCoeffPos: enabled ? cPos : 0,
      implantMag: enabled ? Math.hypot(cNeg, cPos) : 0,
      designAxisDeg: axis_deg,
      requestedFraction: 1.0,
      cylinderUncertaintyD: 0,
      beamTransform: beamTransform || null,
      optimizerRecommendationMode: last && last.recommendationMode,
      optimizerBestCost: best && best.rank_cost,
      iolSphere_D: iolSphereD,
      warnings: warnings
    }
  };
}

// ============================================================
//  TORIC IQ OPTIMIZATION — Max Optical Quality (robust)
// ============================================================
// Searches the corneal cylinder (magnitude C in µm of Z(2,±2), axis θ in deg)
// that maximizes a composite optical quality metric at distance focus, under
// Monte-Carlo perturbations of (C, θ). All calculations happen AT THE CORNEAL
// PLANE — the recommended cylinder is the "corneal equivalent" that a clinical
// toric calculator (PEARL DGS/Barrett/Kane/Holladay) converts to the IOL cylinder.
//
// Two strategies are exposed:
//   - 'MinWfRMS' (baseline)    : subtract the Zernike fit coefficients directly.
//     Minimizes L2 of wavefront, may NOT maximize visual quality.
//   - 'MaxOptQ'  (this module) : grid-search + local refine over (C, θ) to
//     maximize mean(score) − λ·std(score) across MC perturbations.

// Pre-sample Z(2,−2) and Z(2,+2) basis maps once per pupil grid.
// These never change during optimization, only the (cNeg, cPos) coefficients do.
function precomputeToricBasisMaps(X, Y, mask, N, pupilRadiusMm) {
  const zNeg = new Float64Array(N);   // Z(2,-2) = sqrt(6)·(2·x·y)/R²
  const zPos = new Float64Array(N);   // Z(2,+2) = sqrt(6)·(x²-y²)/R²
  const sqrt6 = Math.sqrt(6);
  const invR2 = 1 / (pupilRadiusMm * pupilRadiusMm);
  for (let i = 0; i < N; i++) {
    if (!mask[i]) continue;
    const x = X[i], y = Y[i];
    zNeg[i] = sqrt6 * (2 * x * y) * invR2;
    zPos[i] = sqrt6 * (x * x - y * y) * invR2;
  }
  return { zNeg, zPos, refRadiusMm: pupilRadiusMm };
}

// Convert (magnitude µm, axis deg) → (cNeg, cPos) coefficients.
// Corneal cylinder convention: axis in [0, 180°), angle of the flat meridian.
function toricPolarToCoeffs(magnitudeUm, axisDeg) {
  const a = axisDeg * Math.PI / 180;
  return {
    cNeg: magnitudeUm * Math.sin(2 * a),
    cPos: magnitudeUm * Math.cos(2 * a)
  };
}

// Convert Zernike coeff magnitude (µm) at pupil radius R (mm) → clinical cylinder (D)
// Formula: for Z(2,±2), the quadratic OPD a·sqrt(6)·(x²-y²)/R² = (a·sqrt(6)/R²)·(x²-y²)
// produces a cylinder of optical power ΔD = 4·sqrt(6)·a / R²  (in D, with R in mm, a in µm)
function toricUmToCylinderD(magnitudeUm, pupilRadiusMm) {
  return (4 * Math.sqrt(6) * magnitudeUm) / (pupilRadiusMm * pupilRadiusMm);
}
function toricCylinderDToUm(cylD, pupilRadiusMm) {
  return (cylD * pupilRadiusMm * pupilRadiusMm) / (4 * Math.sqrt(6));
}

// Single-point score of a (C, θ) candidate at distance focus.
// Pipeline: cornea − correction + implant → fit piston/tilt/defocus → PSF → metrics.
function scoreToricCandidate_singlePoint(
  corneaOPD, implantOPD, basis, magnitudeUm, axisDeg,
  grid, cfg, support, sharedWS, apod, weights
) {
  const N = cfg.gridN * cfg.gridN;
  const { cNeg, cPos } = toricPolarToCoeffs(magnitudeUm, axisDeg);

  // Build corrected cornea: cornea − (cNeg·zNeg + cPos·zPos)
  const totalOPD = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    if (!grid.mask[i]) { totalOPD[i] = 0; continue; }
    totalOPD[i] = corneaOPD[i] - (cNeg * basis.zNeg[i] + cPos * basis.zPos[i]) + implantOPD[i];
  }

  // Remove piston/tilt/defocus → residual at distance focus
  const fit = fitPistonTiltDefocus(totalOPD, grid.X, grid.Y, grid.mask, N);
  const residual = new Float64Array(N);
  for (let i = 0; i < N; i++) residual[i] = totalOPD[i] - fit.fit[i];

  // Compute PSF, OTF, MTF at vergence 0 (distance focus after PTD correction)
  const wlUm = cfg.wavelength * 1e-3;
  const psf = psfFromWavefront(residual, grid.mask, cfg.gridN, wlUm, cfg.padFactor, sharedWS, apod);
  const m = support.m;
  const otf = otfFromPsf(psf, m, sharedWS);
  const vs = vsotfFromOtf(otf.re, otf.im, support.vsSupport);
  const mtf = mtfFromOtf(otf.re, otf.im, m, sharedWS);
  const mtfa = sampleMTFa(mtf, m, support.dxRetMm, cfg.mtfaMaxFreq || 50, cfg.mtfaStep || 5, cfg.mtfaAngles || 32);
  const ee20 = encircledEnergy(psf, m, support.dxRetMm, 20);

  // Normalize each metric to [0, ~1] and compute composite score
  // VSOTF: raw value is typically 0–1 already (normalized to diffraction limit)
  // MTFa:  typical range 0–0.4 for clinical eyes → renorm to 0–1 by *2.5 clamped
  // EE20:  typical 0.3–0.95 → use as is
  const vsotfNorm = Math.max(0, Math.min(1, vs.clipped || 0));
  const mtfaNorm  = Math.max(0, Math.min(1, (Number.isFinite(mtfa) ? mtfa : 0) * 2.5));
  const ee20Norm  = Math.max(0, Math.min(1, Number.isFinite(ee20) ? ee20 : 0));

  const score = weights.vsotf * vsotfNorm +
                weights.mtfa  * mtfaNorm  +
                weights.ee20  * ee20Norm;

  return {
    score: score,
    vsotf: vsotfNorm, mtfa: mtfaNorm, ee20: ee20Norm,
    vsotfRaw: vs.clipped, mtfaRaw: mtfa, ee20Raw: ee20
  };
}

// Monte-Carlo robust score of a (C₀, θ₀) candidate.
// Tirage N_MC perturbations (δC, δθ) autour du nominal et renvoie moyenne et écart-type.
// Uses a seeded PRNG for reproducibility.
function robustScoreToricCandidate(
  corneaOPD, implantOPD, basis, C0_um, theta0_deg,
  grid, cfg, support, sharedWS, apod, weights, mcOpts
) {
  const N_MC = (mcOpts && mcOpts.N) || 30;
  const sigmaAxis = (mcOpts && Number.isFinite(mcOpts.sigmaAxisDeg)) ? mcOpts.sigmaAxisDeg : 3;
  const sigmaCfrac = (mcOpts && Number.isFinite(mcOpts.sigmaCfrac)) ? mcOpts.sigmaCfrac : 0.05;
  const lambda = (mcOpts && Number.isFinite(mcOpts.lambda)) ? mcOpts.lambda : 1.0;
  const seed = (mcOpts && mcOpts.seed) || 1;

  // Seeded PRNG (Mulberry32) for deterministic MC across reruns
  let s = (seed >>> 0) || 1;
  function rand01() { s |= 0; s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }
  function randNormal() { // Box-Muller
    let u = 0, v = 0;
    while (u === 0) u = rand01();
    while (v === 0) v = rand01();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  const scores = new Float64Array(N_MC);
  let sum = 0, sumSq = 0;
  for (let k = 0; k < N_MC; k++) {
    const dC = randNormal() * sigmaCfrac * C0_um;
    const dTheta = randNormal() * sigmaAxis;
    const C_k = Math.max(0, C0_um + dC);
    const theta_k = theta0_deg + dTheta;
    const r = scoreToricCandidate_singlePoint(
      corneaOPD, implantOPD, basis, C_k, theta_k,
      grid, cfg, support, sharedWS, apod, weights
    );
    scores[k] = r.score;
    sum += r.score;
    sumSq += r.score * r.score;
  }
  const mean = sum / N_MC;
  const variance = Math.max(0, sumSq / N_MC - mean * mean);
  const std = Math.sqrt(variance);
  return {
    mean: mean,
    std: std,
    objective: mean - lambda * std,
    samples: scores,
    N: N_MC
  };
}

// Two-stage optimization: coarse grid scan + local refine.
// Parameters (C, θ) are searched around the Zernike-fit baseline (C_ref, θ_ref).
// Returns optimal candidate, baseline (Min-WF-RMS), and full score map for plotting.
async function optimizeToricCornea(
  corneaOPD, implantOPD, grid, cfg, support, sharedWS, apod, opts, progressCb
) {
  opts = opts || {};
  const N = cfg.gridN * cfg.gridN;
  const pupilRadiusMm = Math.max(Math.abs(grid.x[0]), Math.abs(grid.x[grid.x.length - 1]));
  const basis = precomputeToricBasisMaps(grid.X, grid.Y, grid.mask, N, pupilRadiusMm);

  // Baseline: Zernike fit on the cornea (Min-WF-RMS)
  const modes = [{ n: 2, m: -2 }, { n: 2, m: 2 }];
  const fit = fitZernikeModesOnOPDFinite(corneaOPD, grid.X, grid.Y, grid.mask, N, pupilRadiusMm, modes);
  const cNegRef = fit.ok ? fit.coeffs[0] : 0;
  const cPosRef = fit.ok ? fit.coeffs[1] : 0;
  const C_ref_um = Math.hypot(cNegRef, cPosRef);
  const theta_ref_rad = 0.5 * Math.atan2(cNegRef, cPosRef);
  const theta_ref_deg = wrapAxis180Deg(theta_ref_rad * 180 / Math.PI);

  const weights = {
    vsotf: (opts.wVsotf !== undefined) ? opts.wVsotf : 0.4,
    mtfa:  (opts.wMtfa  !== undefined) ? opts.wMtfa  : 0.4,
    ee20:  (opts.wEE20  !== undefined) ? opts.wEE20  : 0.2
  };
  const mcOpts = {
    N:            opts.mcN || 30,
    sigmaAxisDeg: (opts.sigmaAxisDeg !== undefined) ? opts.sigmaAxisDeg : 3,
    sigmaCfrac:   (opts.sigmaCfrac   !== undefined) ? opts.sigmaCfrac   : 0.05,
    lambda:       (opts.lambda       !== undefined) ? opts.lambda       : 1.0,
    seed:         opts.seed || 42
  };

  // Stage 1: coarse grid scan (FAST — single-point scoring, not MC).
  //   Deterministic score on each (C, θ) node → huge speedup (30× vs MC grid).
  //   Robustness (Monte Carlo) is applied ONLY to the final optimum and baseline below.
  // C ∈ [0, 2·C_ref] × 8 steps (default) — coarse localization, then stage-2 refines.
  // θ ∈ [0°, 180°) × 18 steps (10° pitch) — still finer than most irregular astigmatism structure.
  const C_max = (C_ref_um > 1e-6) ? 2 * C_ref_um : toricCylinderDToUm(1.5, pupilRadiusMm);
  const nC = opts.gridNC || 8;
  const nT = opts.gridNT || 18;
  const gridC = new Float64Array(nC);
  const gridT = new Float64Array(nT);
  for (let i = 0; i < nC; i++) gridC[i] = C_max * (i / (nC - 1));
  for (let i = 0; i < nT; i++) gridT[i] = 180 * i / nT;

  const scoreMap = new Float64Array(nC * nT);
  const stdMap   = new Float64Array(nC * nT); // unused in fast mode — filled with 0
  const meanMap  = new Float64Array(nC * nT); // == scoreMap in fast mode

  let bestObj = -Infinity, bestCi = 0, bestTi = 0;
  const totalIter = nC * nT;
  let iter = 0;
  const YIELD_EVERY = 4; // yield to UI every 4 evaluations for a smooth progress bar
  for (let ci = 0; ci < nC; ci++) {
    for (let ti = 0; ti < nT; ti++) {
      const C = gridC[ci], T = gridT[ti];
      const r = scoreToricCandidate_singlePoint(corneaOPD, implantOPD, basis, C, T, grid, cfg, support, sharedWS, apod, weights);
      scoreMap[ci * nT + ti] = r.score;
      meanMap [ci * nT + ti] = r.score;
      if (r.score > bestObj) { bestObj = r.score; bestCi = ci; bestTi = ti; }
      iter++;
      if (progressCb && (iter % YIELD_EVERY === 0)) await progressCb(iter, totalIter, 'stage1');
    }
  }

  // Stage 2: local refinement around (gridC[bestCi], gridT[bestTi]) — also single-point.
  const C_star0 = gridC[bestCi];
  const T_star0 = gridT[bestTi];
  const C_half = Math.max(1e-4, 0.1 * Math.max(C_star0, C_ref_um));
  const T_half = 2.5;  // ±2.5° refinement window
  const refineN = 5;
  let refinedBestObj = bestObj;
  let C_star = C_star0, T_star = T_star0;
  for (let ci = 0; ci < refineN; ci++) {
    for (let ti = 0; ti < refineN; ti++) {
      const C = Math.max(0, C_star0 + C_half * (2 * ci / (refineN - 1) - 1));
      const T = T_star0 + T_half * (2 * ti / (refineN - 1) - 1);
      const r = scoreToricCandidate_singlePoint(corneaOPD, implantOPD, basis, C, T, grid, cfg, support, sharedWS, apod, weights);
      if (r.score > refinedBestObj) {
        refinedBestObj = r.score;
        C_star = C; T_star = T;
      }
    }
    if (progressCb) await progressCb(totalIter + (ci + 1) * refineN, totalIter + refineN * refineN, 'stage2');
  }

  // Endpoint Monte Carlo: evaluate robustness ONLY for the final optimum and the Min-WF-RMS
  // baseline. This keeps the reported `objective = mean − λ·std` meaningful while avoiding
  // a 30× cost multiplier on the full grid.
  if (progressCb) await progressCb(totalIter + refineN * refineN, totalIter + refineN * refineN + 2, 'mc-endpoints');
  const finalMC = robustScoreToricCandidate(corneaOPD, implantOPD, basis, C_star, T_star, grid, cfg, support, sharedWS, apod, weights, mcOpts);
  const refMean = finalMC.mean, refStd = finalMC.std;
  const finalObjective = finalMC.objective;
  const baseline = robustScoreToricCandidate(corneaOPD, implantOPD, basis, C_ref_um, theta_ref_deg, grid, cfg, support, sharedWS, apod, weights, mcOpts);

  return {
    baseline: {
      C_um:    C_ref_um,
      C_D:     toricUmToCylinderD(C_ref_um, pupilRadiusMm),
      axisDeg: theta_ref_deg,
      mean:    baseline.mean,
      std:     baseline.std,
      objective: baseline.objective
    },
    optimal: {
      C_um:    C_star,
      C_D:     toricUmToCylinderD(C_star, pupilRadiusMm),
      axisDeg: wrapAxis180Deg(T_star),
      mean:    refMean,
      std:     refStd,
      objective: finalObjective
    },
    scoreMap: {
      gridC: Array.from(gridC),
      gridT: Array.from(gridT),
      nC: nC, nT: nT,
      objective: Array.from(scoreMap),
      mean: Array.from(meanMap),
      std:  Array.from(stdMap),
      gridC_D: Array.from(gridC).map(c => toricUmToCylinderD(c, pupilRadiusMm))
    },
    params: { weights, mcOpts, pupilRadiusMm },
    _basis: basis
  };
}


// ┌──────────────────────────────────────────────────────────────────────────┐

