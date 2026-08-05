// src/config/features.js
//
// Registre centralise des feature flags et des profils de build.
//
// OBJECTIF
//   Permettre de produire plusieurs variantes du logiciel (interne, commercial
//   basique, commercial premium, validation ingenieur, etc.) en activant ou
//   desactivant des modules d'analyse et des options d'UI.
//
// UTILISATION EN RUNTIME
//   if (featureEnabled('ANALYSIS_TORIC_BENEFIT')) {
//     runToricBenefitAnalysis();
//   }
//
// UTILISATION EN HTML
//   Ajouter `data-feature="KEY"` sur un element : il sera retire au boot si
//   la feature est desactivee. Ex:
//     <button data-feature="ANALYSIS_HOA_IMPACT" onclick="runHoaImpact()">HOA</button>
//
// CHOIX DU PROFIL
//   Le profil courant peut etre force AVANT le chargement de ce script via :
//     window.APP_BUILD_PROFILE = 'commercial-premium';
//
//   Si le script build_monolith.py est lance avec --profile X, il injecte
//   cette ligne au debut du bundle.
//
//   Par defaut : 'internal' (dev).
//
// API EXPOSEE SUR LE GLOBAL
//   window.APP_BUILD_PROFILE  : string (le profil actif)
//   window.APP_FEATURES       : object (les flags de ce profil, frozen)
//   window.BUILD_PROFILE      : alias (compatibilite ancien code)
//   window.FEATURE_FLAGS      : alias (compatibilite ancien code)
//   window.featureEnabled(k)  : shortcut fonction
//   window.applyFeatureFlags(): parcourt le DOM, retire [data-feature="X"]
//                               quand X est desactive. A appeler apres le boot.
//
// Doit etre charge TRES TOT (juste apres ui/splash.js et domHelpers.js).

(function () {
  "use strict";

  // ───────────────────────────────────────────────────────────────────────
  //  Definition des profils
  // ───────────────────────────────────────────────────────────────────────
  //
  // Chaque profil est un sur-ensemble/sous-ensemble des features.
  // 'internal' contient tout ; les autres sont des projections.

  var FLAGS_BY_PROFILE = {
    // ── Dev / Anthropic / R&D ──
    //   Tout est active. Profil par defaut en developpement.
    'internal': {
      INTERNAL_IOL_BENCH:               true,
      INTERNAL_SYNTHETIC_CORNEA:        true,
      INTERNAL_DEMO_EXTRAS:             true,
      ANALYSIS_TORIC_BENEFIT:           true,
      ANALYSIS_HOA_IMPACT:              true,
      ANALYSIS_IOL_POSITION_ROBUSTNESS: true,
      ANALYSIS_OPTICAL_METRICS_TAB:     true,
      UI_NIGHT_DRIVING_PREVIEW:         true,
      UI_MULTI_STIMULUS:                true,
      UI_EXTENDED_OPTOTYPES:            true,
      UI_DISTANCE_AWARE_CHARTS:         true,
      REPORT_PDF_EXPORT:                true,
      IMPLANT_TIER:                     'full'  // 'full' | 'monofocal_only' | 'demo_only'
    },

    // ── Commercial entry-level ──
    //   Fonctionnalites de base : simu mono-implant, optotypes simples,
    //   analyses toric limitees. Pas d'interne.
    'commercial-basic': {
      INTERNAL_IOL_BENCH:               false,
      INTERNAL_SYNTHETIC_CORNEA:        false,
      INTERNAL_DEMO_EXTRAS:             false,
      ANALYSIS_TORIC_BENEFIT:           true,
      ANALYSIS_HOA_IMPACT:              false,
      ANALYSIS_IOL_POSITION_ROBUSTNESS: false,
      ANALYSIS_OPTICAL_METRICS_TAB:     true,
      UI_NIGHT_DRIVING_PREVIEW:         true,
      UI_MULTI_STIMULUS:                false,
      UI_EXTENDED_OPTOTYPES:            false,
      UI_DISTANCE_AWARE_CHARTS:         false,
      REPORT_PDF_EXPORT:                true,
      IMPLANT_TIER:                     'full'
    },

    // ── Commercial premium ──
    //   Tout du commercial basic + analyses HOA + robustesse pose.
    'commercial-premium': {
      INTERNAL_IOL_BENCH:               false,
      INTERNAL_SYNTHETIC_CORNEA:        false,
      INTERNAL_DEMO_EXTRAS:             false,
      ANALYSIS_TORIC_BENEFIT:           true,
      ANALYSIS_HOA_IMPACT:              true,
      ANALYSIS_IOL_POSITION_ROBUSTNESS: true,
      ANALYSIS_OPTICAL_METRICS_TAB:     true,
      UI_NIGHT_DRIVING_PREVIEW:         true,
      UI_MULTI_STIMULUS:                true,
      UI_EXTENDED_OPTOTYPES:            true,
      UI_DISTANCE_AWARE_CHARTS:         true,
      REPORT_PDF_EXPORT:                true,
      IMPLANT_TIER:                     'full'
    },

    // ── Build "validation ingenieur" ──
    //   Minimum strict necessaire pour valider les calculs optiques vs Zemax.
    //   Pas d'analyses business, UI reduite, rapport basique.
    'validation': {
      INTERNAL_IOL_BENCH:               false,
      INTERNAL_SYNTHETIC_CORNEA:        false,
      INTERNAL_DEMO_EXTRAS:             false,
      ANALYSIS_TORIC_BENEFIT:           false,
      ANALYSIS_HOA_IMPACT:              false,
      ANALYSIS_IOL_POSITION_ROBUSTNESS: false,
      ANALYSIS_OPTICAL_METRICS_TAB:     true,
      UI_NIGHT_DRIVING_PREVIEW:         false,
      UI_MULTI_STIMULUS:                false,
      UI_EXTENDED_OPTOTYPES:            false,
      UI_DISTANCE_AWARE_CHARTS:         false,
      REPORT_PDF_EXPORT:                false,
      IMPLANT_TIER:                     'demo_only',
      CALIBRATION_PUBLICATION_MODE:     false
    },

    // ── Build "publication / brevet" ──
    //   Audit 2026-05-02 (post-audit external pass 4) — profil strict
    //   pour l'entrainement publication-grade. Active CALIBRATION_PUBLICATION_MODE
    //   qui force startSession a verifier le renderer AIOLSci-SloanLike,
    //   l'examiner ID et la readiness avant de demarrer une session, et
    //   force tous les fits de production a utiliser isRowEligibleForPublicationFit.
    //   Stimuli autorises : sloan + etdrs uniquement (la font ne contient
    //   pas le glyph E donc EHONC/letters n'est pas publication-grade).
    'publication': {
      INTERNAL_IOL_BENCH:               false,
      INTERNAL_SYNTHETIC_CORNEA:        false,
      INTERNAL_DEMO_EXTRAS:             false,
      ANALYSIS_TORIC_BENEFIT:           true,
      ANALYSIS_HOA_IMPACT:              true,
      ANALYSIS_IOL_POSITION_ROBUSTNESS: false,
      ANALYSIS_OPTICAL_METRICS_TAB:     true,
      UI_NIGHT_DRIVING_PREVIEW:         false,
      UI_MULTI_STIMULUS:                true,
      UI_EXTENDED_OPTOTYPES:            true,
      UI_DISTANCE_AWARE_CHARTS:         true,
      REPORT_PDF_EXPORT:                true,
      IMPLANT_TIER:                     'full',
      CALIBRATION_PUBLICATION_MODE:     true
    }
  };

  // ───────────────────────────────────────────────────────────────────────
  //  Resolution du profil actif
  // ───────────────────────────────────────────────────────────────────────

  var g = (typeof window !== "undefined") ? window : globalThis;

  // Ordre de resolution :
  //   1. window.APP_BUILD_PROFILE (injecte par build_monolith.py --profile)
  //   2. 'internal' par defaut
  // Audit 2026-05-02 (post-audit external pass 4) — pour le profil
  // 'publication' un fallback silencieux serait catastrophique
  // (l'app dirait 'publication' au build mais activerait les flags
  // 'internal' au runtime). Si la string contient 'publication' et
  // que FLAGS_BY_PROFILE['publication'] n'existe pas, on throw.
  // Pour les autres profils inconnus, fallback gracieux sur 'internal'
  // avec warning (compat dev).
  var profile = g.APP_BUILD_PROFILE || 'internal';
  if (!FLAGS_BY_PROFILE[profile]) {
    if (profile === 'publication' || String(profile).indexOf('publication') >= 0) {
      throw new Error('[features] CRITICAL : Unknown publication profile "' + profile
                      + '". Refusing to fall back silently — publication build must abort.');
    }
    console.warn('[features] Profil inconnu : "' + profile + '", fallback sur "internal"');
    profile = 'internal';
  }

  var flags = Object.freeze(Object.assign({}, FLAGS_BY_PROFILE[profile]));

  // ───────────────────────────────────────────────────────────────────────
  //  Exposition globale (API publique)
  // ───────────────────────────────────────────────────────────────────────

  g.APP_BUILD_PROFILE = profile;
  g.APP_FEATURES = flags;

  // Retrocompatibilite : certains anciens modules utilisent BUILD_PROFILE /
  // FEATURE_FLAGS en reference directe.
  g.BUILD_PROFILE = profile;
  g.FEATURE_FLAGS = flags;

  g.featureEnabled = function (key) {
    return !!flags[key];
  };

  g.applyFeatureFlags = function () {
    if (typeof document === "undefined") return;
    document.querySelectorAll('[data-feature]').forEach(function (el) {
      var key = el.getAttribute('data-feature');
      if (!flags[key]) {
        try { el.remove(); } catch (_e) { /* pas de support remove, on ignore */ }
      }
    });
  };

  // Log discret au boot pour tracabilite
  if (typeof console !== "undefined" && console.info) {
    console.info('[features] Profil actif : "' + profile + '"');
  }
})();
