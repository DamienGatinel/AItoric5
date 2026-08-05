// src/core/api.js
//
// Facade publique du cœur optique AIOLSci — API unique `APP.opticsEngine`.
//
// OBJECTIF
//   Offrir UN POINT D'ENTREE stable et documente vers toutes les operations
//   optiques (FFT, PSF, MTF, simulation through-focus, optimisation torique,
//   etc.). Tout le code UI ou d'analyse externe devrait passer par cette API
//   plutot que d'appeler directement les fonctions internes de src/core/.
//
// BENEFICE A TERME
//   Cette facade est le POINT D'INDIRECTION unique qui permettra de :
//     1. Obfusquer tout src/core/ comme un bloc, sans casser les appelants.
//     2. Remplacer l'implementation par du code WASM (compile depuis Rust/C++)
//        pour des performances et protection accrues.
//     3. Deplacer le calcul en natif dans un wrapper Tauri (--> protection max).
//     4. Rerouter certains appels vers un serveur distant (mode cloud).
//
//   Dans tous ces cas, les appelants (app-monolith.js, src/analysis/*, etc.)
//   n'auront AUCUN changement a subir : ils continuent d'appeler
//   APP.opticsEngine.X(...) exactement comme avant.
//
// ORDRE DE CHARGEMENT
//   Ce fichier doit etre charge EN DERNIER parmi src/core/*, apres tous les
//   autres modules core/ (les fonctions referencees doivent exister au moment
//   ou la facade est evaluee).

(function () {
  "use strict";

  // ─── Pointeur vers le global ───
  // APP === window dans app-monolith.js. Si APP n'est pas encore defini, on
  // attache directement sur window ; quand app-monolith.js fera
  // `const APP = window`, APP.opticsEngine = window.opticsEngine.
  var g = (typeof window !== "undefined") ? window : globalThis;

  // ═══════════════════════════════════════════════════════════════════════
  //  L'API
  // ═══════════════════════════════════════════════════════════════════════

  var api = {

    // ─── ORCHESTRATEURS HAUT-NIVEAU ───
    // Balaie plusieurs vergences objet, calcule PSF/MTF/metriques a chacune.
    sweepThroughFocus:              sweepThroughFocus,
    // Simule un cas residuel (cornee + implant) sur un balayage through-focus.
    simulateResidualCase:           simulateResidualCase,
    // Trouve l'index "best" (meilleur MTF50) et l'index "distance" (vergence=0)
    findTFIndices:                  findTFIndices,

    // ─── PIPELINE PSF (via opticsPipeline) ───
    computePSFAtVergence:           computePSFAtVergence,
    computePSFAtVergenceCopy:       computePSFAtVergenceCopy,
    computePolyPSFAtVergence:       computePolyPSFAtVergence,
    computeMetricsFromPSF:          computeMetricsFromPSF,
    computeOpticalMetricsAtVergence: computeOpticalMetricsAtVergence,
    prepareOpticsSupport:           prepareOpticsSupport,
    validateRuntimeConfig:          validateRuntimeConfig,

    // ─── OPTIQUE BAS-NIVEAU ───
    buildPupilGrid:                 buildPupilGrid,
    sampleImplant:                  sampleImplant,
    corneaRaytraceOPL:              corneaRaytraceOPL,
    corneaIOLPlaneRayLanding:       corneaIOLPlaneRayLanding,   // AItoric4 — v1 IOL-plane transport
    corneaPhaseScreenOPD:           corneaPhaseScreenOPD,
    fitPistonTiltDefocus:           fitPistonTiltDefocus,
    fitPistonTiltOnly:              fitPistonTiltOnly,
    objectVergenceOPD:              objectVergenceOPD,
    refractDirection:               refractDirection,

    // ─── PSF / OTF / MTF primitives ───
    psfFromWavefront:               psfFromWavefront,
    otfFromPsf:                     otfFromPsf,
    mtfFromOtf:                     mtfFromOtf,
    mtfFromPsf:                     mtfFromPsf,
    vsotfFromOtf:                   vsotfFromOtf,
    buildSCEApod:                   buildSCEApod,

    // ─── FFT ───
    fft1d:                          fft1d,
    fft2d:                          fft2d,
    fftshift2d:                     fftshift2d,
    createFFTWorkspace:             createFFTWorkspace,

    // ─── CONVOLUTION ───
    fftConvolveSame:                fftConvolveSame,
    fftConvolveSameWithBackground:  fftConvolveSameWithBackground,
    fftConvolveSameLinear:          fftConvolveSameLinear,
    fftConvolveSameWithBackgroundLinear: fftConvolveSameWithBackgroundLinear,

    // ─── METRIQUES SCALAIRES ───
    strehlRatio:                    strehlRatio,
    encircledEnergy:                encircledEnergy,
    haloRatio:                      haloRatio,
    computeEEandHalo:               computeEEandHalo,
    predictVAfromMTFa:              predictVAfromMTFa,
    tfAUC:                          tfAUC,
    depthOfFocus:                   depthOfFocus,

    // ─── ECHANTILLONNAGE MTF ───
    sampleMTFa:                     sampleMTFa,
    sampleMTFaxesXY:                sampleMTFaxesXY,
    sampleMTFmeanST:                sampleMTFmeanST,
    sampleMTFmeanXY:                sampleMTFmeanXY,
    sampleMTFradial:                sampleMTFradial,

    // ─── ZERNIKE ───
    buildZernikeModeList:           buildZernikeModeList,
    fitZernikeModesOnOPD:           fitZernikeModesOnOPD,
    zernikeOSA:                     zernikeOSA,
    computeZernikeRadialPolynomial: computeZernikeRadialPolynomial,
    computeZernikeNormalization:    computeZernikeNormalization,
    removeCornealAstigmatismWithUncertainty: removeCornealAstigmatismWithUncertainty,
    removeCornealHOA:               removeCornealHOA,
    removeCornealZernikeModes:      removeCornealZernikeModes,

    // ─── TORIC ───
    buildSyntheticToricDescriptorFromCornea: buildSyntheticToricDescriptorFromCornea,
    evalSyntheticToricAtLocalCoords:         evalSyntheticToricAtLocalCoords,

    // ─── CORNEA ───
    buildBiconicSurface:            buildBiconicSurface,
    buildReferenceBiconicCornea:    buildReferenceBiconicCornea,
    biconicSagMm:                   biconicSagMm,

    // ─── IOL POSE ───
    normalizeIOLPose:               normalizeIOLPose,
    buildIOLPoseMatrix:             buildIOLPoseMatrix,
    hasNonZeroIOLPose:              hasNonZeroIOLPose,

    // ─── BENCH / IOL POWER ───
    iolPowerCentral:                iolPowerCentral,
    iolPowerParabolic:              iolPowerParabolic,
    buildVergenceList:              buildVergenceList,

    // ─── POLYCHROMATIQUE ───
    buildDefaultPhotopicSpectrum543: buildDefaultPhotopicSpectrum543,
    buildFastPhotopicSpectrum543:    buildFastPhotopicSpectrum543,
    normalizeSpectrumLines:          normalizeSpectrumLines,

    // ─── UTILS MATH ───
    bilinearSample2D:               bilinearSample2D,
    attachUniformGridMeta:          attachUniformGridMeta,
    chromaticFocusShiftD:           chromaticFocusShiftD,
    isPowerOfTwo:                   isPowerOfTwo,
    linspace:                       linspace,
    bilinearInterp:                 bilinearInterp,
    gradient2d:                     gradient2d,

    // ─── METADONNEES DE BUILD ───
    version: "1.0.0",
    modules: [
      "utils", "fft", "math", "iolPose", "zernike", "bfs", "corneaHOA",
      "psfMtf", "fftConvolve", "optics", "opticsPipeline", "cornea",
      "bench", "toric", "polychromatic", "simulation"
    ],
    get buildProfile() {
      return (typeof g.APP_BUILD_PROFILE !== "undefined") ? g.APP_BUILD_PROFILE : "internal";
    }
  };

  // ─── Exposition globale ───
  // On attache sur window (= APP dans la convention du projet), de deux manieres :
  //   1. `window.opticsEngine` (acces direct, pour les tests / la console)
  //   2. Si window.APP existe (defini plus tot ou creer maintenant), on ajoute
  //      APP.opticsEngine pour l'usage normal depuis le code applicatif.
  g.opticsEngine = api;
  if (g.APP) {
    g.APP.opticsEngine = api;
  }
  // Si APP est cree plus tard (par `const APP = window` dans app-monolith.js),
  // APP.opticsEngine === window.opticsEngine automatiquement (meme objet).

  if (typeof console !== "undefined" && console.info) {
    console.info(
      "[opticsEngine] ready — " + api.modules.length + " modules, " +
      Object.keys(api).filter(function (k) { return typeof api[k] === "function"; }).length +
      " fonctions publiques"
    );
  }
})();
