// src/state/appState.js
//
// Etat centralise de l'application :
//   - APP.pentacamStore : le store unique pour les donnees de cornee
//     (Pentacam, Anterion, OPDScan, etc.) — cree une fois, puis partage.
//   - APP.appState      : facade canonique pour acceder aux stores
//     (APP.appState.pentacam, APP.appState.tf, etc.)
//   - Getters/setters   : pont bidirectionnel entre APP.appState.X et
//     window.XStore pour le code legacy qui utilise encore window.tfStore,
//     window.optotypeStore, etc.
//
// Ce module doit etre charge AVANT src/app-monolith.js pour que toutes les
// fonctions qui utilisent APP.appState trouvent un objet initialise.
//
// Extrait de src/app-monolith.js (sections FILE LOADING + CENTRALIZED STATE)
// sans modification de code.

// ============================================================
//  FILE LOADING & FLEXIBLE UPLOAD SYSTEM
// ============================================================

// Global store for all cornea data variants (name kept for compatibility)
APP.pentacamStore = {
  instrument: null,      // 'pentacam' | 'anterion' | 'opdscan'
  metadata: null,
  // Topographer-provided K1/K2 summary. Demo Pentacam imports store the
  // authoritative CUR.CSV [GENERAL DATA] simK here when the loader keeps the
  // entry-level field; other loaders may attach the same object to metadata or
  // elevation. Toric Optimizer probes all three, preferring source-tagged CUR.
  simK: null,
  currentCorneaId: null, // id de la cornee/example actuellement chargee (evite re-confirmations si meme cornee re-cliquee)

  elevation: null,
  elevationBFS: null,
  curvature: null,
  pachymetry: null,

  wavefront: null,       // selected OPDScan corneal wavefront
  opdscanEntries: [],    // all patient/eye rows parsed from OPDScan
  selectedWavefrontId: null,
  anterionMaps: null,    // optional raw map registry
  elevationSource: null,
  importDiagnostics: null,

  implant: null,
  implants: [],           // Array of { id, name, color, data, sizeBytes }
  implantCompareMode: false,
  files: []
};

// ============================================================
//  CENTRALIZED STATE — APP.appState
//  Canonical entry point to all application stores.
//  All code now uses APP.appState.X (e.g. APP.appState.pentacam).
//  Legacy window.*Store aliases kept via getter/setter for safety.
// ============================================================
APP.appState = {
  // pentacamStore is the only store initialized as a shared mutable object.
  // Both APP.appState.pentacam and APP.pentacamStore point to the same object.
  pentacam: APP.pentacamStore,
  // ─────────────────────────────────────────────────────────────────────
  //   simCache : incremental simulation cache
  //   Stores per (implantId, pupilMm) the full result entry, keyed under
  //   a "context signature" that captures cornea/Pentacam, toggles
  //   (toric/HOA/perfect), HOA recipe, and the parameters that affect the
  //   result vector (vergence range, grid, wavelengths…).
  //   When the user re-runs after only changing the implant list, entries
  //   with matching (implantId, pupilMm) are reused — no recompute.
  // ─────────────────────────────────────────────────────────────────────
  simCache: {
    signature: null,
    entries: /** @type {Object<string, any>} */ ({})
  }
};

// Stores that are wholesale-replaced: define getter/setter pairs
// so legacy window.XStore reads/writes stay in sync with appState.
(function() {
  var storeNames = [
    'tf', 'optotype', 'psfMatrix', 'opticalMetrics',
    'iolPoseAnalysis', 'toricBenefit', 'hoaImpact',
    'iolBench', 'toric', 'hoa', 'pose', 'iol', 'biometric', 'cfg'
  ];
  storeNames.forEach(function(name) {
    var windowKey = name + 'Store';
    Object.defineProperty(APP.appState, name, {
      get: function() { return window[windowKey]; },
      set: function(v) { window[windowKey] = v; },
      enumerable: true, configurable: true
    });
  });
})();

// R74 — central optical-cache invalidation hook.
// Any control that changes the optical input state (SIA, pupil/apex offset,
// physiologic IOL pose, pose delta) should call this instead of leaving
// stale through-focus / MTF / Toric Benefit rows in APP.appState.simCache.
APP.invalidateOpticalCaches = function(reason, detail) {
  reason = reason || 'optical-config-changed';
  detail = detail || {};
  try {
    if (APP.appState && APP.appState.simCache) {
      APP.appState.simCache = { signature: null, entries: {} };
    }
  } catch (_) {}
  try {
    if (typeof document !== 'undefined' && typeof CustomEvent === 'function') {
      document.dispatchEvent(new CustomEvent('aiolsci:optics-config-changed', {
        detail: Object.assign({ reason: reason }, detail)
      }));
    }
  } catch (_) {}
  try {
    if (typeof console !== 'undefined' && console.info) {
      console.info('[AIOLsci R74] optical caches invalidated: ' + reason);
    }
  } catch (_) {}
};
if (typeof window !== 'undefined') {
  window.invalidateOpticalCaches = APP.invalidateOpticalCaches;
}
