// src/analysis/autoRotation.js
//
// Extrait de src/app-monolith.js sans modification.
// 6 fonctions (APP=4, DOM=7).

// ============================================================
//  AUTO-ROTATION POLICY FOR IMPLANTS
//  - Default: rotation OFF (axisymmetric implant assumed)
//  - Auto-enable only for explicitly asymmetric or measured-toric implants
//  - Does NOT turn on rotation for plain "toric" names, because
//    toricity is often synthetic and axis error is handled separately.
// ============================================================

function _lowerImplantText(v) {
  return String(v == null ? '' : v).toLowerCase();
}

function inferImplantRotationPolicy(data, filename) {
  data = data || {};
  var fname = String(filename || '');
  var text = [
    fname, data.name, data.model, data.family, data.design,
    data.opticDesign, data.notes, data.comment
  ].map(_lowerImplantText).join(' ');

  var symmetry = _lowerImplantText(data.opticSymmetry || data.symmetry || '');
  var design = _lowerImplantText(data.opticDesign || data.design || '');
  var explicitRotList = String(data.rotationListDeg || data.rotListDeg || '0,-3,3');

  // 1) Explicit metadata overrides everything
  if (data.rotationRelevant === true || data.rotationallyAsymmetric === true ||
      data.isMeasuredToric === true || data.measuredToric === true ||
      symmetry === 'asymmetric' || design === 'asymmetric') {
    return { enabled: true, rotListDeg: explicitRotList, reason: 'explicit metadata' };
  }
  if (data.rotationRelevant === false || data.rotationallyAsymmetric === false ||
      symmetry === 'axisymmetric') {
    return { enabled: false, rotListDeg: '0', reason: 'explicit axisymmetric' };
  }

  // 2) Filename tags: [ROT], [ASYM], [MEASURED-TORIC], [NOROT], etc.
  if (/\[(?:rot|asym|asymmetric|measured[-_ ]?toric|true[-_ ]?toric)\]/i.test(fname)) {
    return { enabled: true, rotListDeg: explicitRotList, reason: 'filename tag' };
  }
  if (/\[(?:no[-_ ]?rot|norot|axisym|axisymmetric)\]/i.test(fname)) {
    return { enabled: false, rotListDeg: '0', reason: 'filename tag' };
  }

  // 3) Conservative heuristic: only strong asymmetry words
  if (/\b(asymmetric|segment(?:ed)?|sector(?:ial)?|orientation[- ]specific|non[- ]axisymmetric)\b/.test(text)) {
    return { enabled: true, rotListDeg: explicitRotList, reason: 'name heuristic' };
  }

  // Default: axisymmetric, no rotation
  return { enabled: false, rotListDeg: '0', reason: 'default axisymmetric' };
}

function refreshAllImplantRotationPolicies() {
  var store = APP.appState.pentacam;
  if (!store || !Array.isArray(store.implants)) return;
  for (var i = 0; i < store.implants.length; i++) {
    var entry = store.implants[i];
    entry.rotationPolicy = inferImplantRotationPolicy(entry.data, entry.filename || entry.name || '');
  }
}

function getSelectedImplantEntrySafe() {
  var store = APP.appState.pentacam;
  if (!store || !Array.isArray(store.implants) || store.implants.length === 0) return null;
  var sel = document.getElementById('cfgSingleImplantSelect');
  if (sel && sel.value) {
    var hit = store.implants.find(function(imp) { return imp.id === sel.value; });
    if (hit) return hit;
  }
  return store.implants[0] || null;
}

function ensureIOLPoseAutoRotationNote() {
  var note = document.getElementById('iolPoseAutoRotationNote');
  if (note) return note;
  var rotInput = document.getElementById('iolPoseRot');
  if (!rotInput || !rotInput.parentNode) return null;
  note = document.createElement('div');
  note.id = 'iolPoseAutoRotationNote';
  note.style.cssText = 'margin-top:4px; font-size:0.78em; color:#667;';
  rotInput.parentNode.insertBefore(note, rotInput.nextSibling);
  return note;
}

function syncAutoRotationForCurrentImplant() {
  refreshAllImplantRotationPolicies();
  var entry = getSelectedImplantEntrySafe();
  var rotInput = /** @type {HTMLInputElement|null} */ (document.getElementById('iolPoseRot'));
  if (!rotInput) return;

  var policy = (entry && entry.rotationPolicy)
    ? entry.rotationPolicy
    : { enabled: false, rotListDeg: '0', reason: 'no implant selected' };

  rotInput.value = policy.enabled ? (policy.rotListDeg || '0,-3,3') : '0';
  rotInput.dataset.autoEnabled = policy.enabled ? '1' : '0';
  rotInput.dataset.autoReason = policy.reason || '';

  if (!policy.enabled && APP.uiState.selectedSimPose) {
    APP.uiState.selectedSimPose.rotDeg = 0;
  }

  var note = ensureIOLPoseAutoRotationNote();
  if (note) {
    note.textContent = policy.enabled
      ? 'Rotation auto-enabled for ' + (entry && entry.name ? entry.name : 'implant') + ': ' + rotInput.value + '\u00b0. Reason: ' + policy.reason + '.'
      : '';
  }

  var runLbl = document.getElementById('btnIOLPoseLabel');
  if (runLbl) {
    runLbl.title = policy.enabled
      ? 'Rotation included: ' + rotInput.value + '\u00b0 (' + policy.reason + ')'
      : 'Rotation disabled for this implant.';
  }
}

// Auto-rotation wrappers merged into original functions (addImplantToStore,
// populateSingleImplantSelector, updateImplantInventory) — no late wrapping needed.

// Hook single-implant dropdown
(function attachAutoRotationListener() {
  var sel = document.getElementById('cfgSingleImplantSelect');
  if (!sel || sel._autoRotationListenerAttached) return;
  sel.addEventListener('change', function() { syncAutoRotationForCurrentImplant(); });
  sel._autoRotationListenerAttached = true;
})();

// Initial sync
setTimeout(function() { syncAutoRotationForCurrentImplant(); }, 0);

