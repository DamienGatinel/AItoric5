// src/ui/bootstrap.js
//
// Extrait de src/app-monolith.js sans modification.
// 1 fonctions (APP=0, DOM=1).
// Liste : bootstrapApp

// ============================================================
//  BOOTSTRAP — single entry point
// ============================================================
function bootstrapApp() {
  initUIBindings();
  bindAnalysisSectionUI();
  applyFeatureFlags();
  drawAxisReticle(0);
  togglePupilMode();
  updateAcuityDisplay();
  renderGlossary();
  switchImplantMode('single');

  // Example eyes
  initExampleEyes();
  initExampleOPDScan();
  initExampleAnterion();
  initExampleScansys();
  initExampleScansysElev();
  initExampleMS39();
  initExampleMS39Topo();
  initExampleTracey();

  // TF toolbar (extracted from IIFE, now global)
  setupTFToolbar();
}

document.addEventListener('DOMContentLoaded', bootstrapApp);

