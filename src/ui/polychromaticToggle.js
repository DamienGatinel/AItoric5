// src/ui/polychromaticToggle.js
//
// Extrait de src/app-monolith.js sans modification.
// 0 fonctions (APP=0, DOM=2).
// Liste : (aucune fonction nommee)

// ============================================================
//  POLYCHROMATIC CONSTANTS & UI TOGGLE
// ============================================================
const WF_REF_LAMBDA_NM_DEFAULT = 543;

// ── [PHASE N1] BUILD PROFILE & FEATURE FLAGS deplaces vers src/config/features.js ──
//   BUILD_PROFILE, FEATURE_FLAGS, featureEnabled(), applyFeatureFlags()
//   sont maintenant exposes globalement par src/config/features.js, charge
//   tres tot (juste apres domHelpers.js). API identique, profil configurable
//   via build_monolith.py --profile.

(function() {
  var cb = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgPolyEnable'));
  var panel = /** @type {HTMLElement|null} */ (document.getElementById('cfgPolyPanel'));
  function syncPolyPanel() {
    if (panel) panel.style.display = (cb && cb.checked) ? '' : 'none';
  }
  if (cb) cb.addEventListener('change', syncPolyPanel);
  syncPolyPanel();
})();


// ┌──────────────────────────────────────────────────────────────────────────┐
// │  §1  CORE — FFT, math utilities, grid, Zernike, PSF/OTF/MTF, metrics  │
// │                                                                        │
// │  Pure computation — NO DOM access in this section.                     │
// │  Functions: fft1d, fft2d, linspace, bilinearInterp, gradient2d,        │
// │  buildPupilGrid, fitPistonTiltDefocus, psfFromWavefront, otfFromPsf,   │
// │  mtfFromOtf, sampleMTFa, vsotfFromOtf, strehlRatio, encircledEnergy,  │
// │  haloRatio, prepareOpticsSupport, computeOpticalMetricsAtVergence,     │
// │  sweepThroughFocus, Zernike basis, mode fitting, astigmatism removal   │
// └──────────────────────────────────────────────────────────────────────────┘

