// src/analysis/mainSimulation.js
//
// MAIN SIMULATION - analyse clinique extraite de src/app-monolith.js.
// 1 fonctions.
//
// Refs APP : []... (0 total)
// Refs DOM : []... (0 total)
//
// Extrait sans modification de code.

// ============================================================
//  MAIN SIMULATION
// ============================================================
let simRunning = false;

// ── [N3] isPowerOfTwo deplacee vers src/core/utils.js (globale hoistee) ──

on('btnRunWrap', 'click', function(e) {
  // Only the cancel link triggers abort; the main wrap starts the sim
  if (simRunning) return; // clicks on wrap during running do nothing (cancel is via link)
  // R100 (AItoric 2026-05-30) — when running under AItoric, the main button
  // is the "AItoric Optimizer" launcher. Clicking it activates the hidden
  // tabToricOptimizer tab content instead of starting the legacy main
  // simulation pipeline. AIOLsci behaviour is unchanged.
  if (typeof window !== 'undefined' && window.IS_AITORIC === true) {
    try {
      var tabBtn = document.querySelector('[data-tab=tabToricOptimizer]');
      if (tabBtn) {
        tabBtn.click();
        var panel = document.getElementById('tabToricOptimizer');
        if (panel && panel.scrollIntoView) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    } catch (_) {}
    return;
  }
  // R52a — a plain "Run simulation" click clears any optimized-toric tag set
  // by the Toric Optimizer button, so the next run shows "w/o corneal toricity"
  // (Toric Benefit semantics) rather than "Optimized".
  try {
    if (typeof APP !== 'undefined' && APP.appState) APP.appState.lastRunToricTag = null;
  } catch (_) {}
  runSimulation();
});
on('btnRunCancel', 'click', function(e) {
  e.stopPropagation();
  if (simRunning) requestAbort();
});

// Toric / HOA / preset bindings are centralized in initUIBindings() and bindAnalysisSectionUI()

// ── Lightweight vergence helpers ──
// precomputeR2, addVergenceOPDToBuffer, addVergenceOnlyInPlace
// are defined in POLYCHROMATIC PIPELINE section above

