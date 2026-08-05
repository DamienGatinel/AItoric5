// src/ui/astigLabBoot.js
//
// AstigLab — minimal boot helper.
//
// Round 23 — the previous heavy boot wrapper (synthetic implant injection,
// auto-tab-switch) caused silent failures.  This replacement does ONE thing :
// wire the "Scroll to Physiological IOL orientation" button on the new
// tabPhysOrient tab so the user is led to the existing AIOLSci panel in
// Step ③ Simulation Parameters without any UI reorganisation.
//
// Round r7 — extension :
//   - Élargissement de la détection d'implant : en plus des sources
//     historiques (cases à cocher .implantCompareCheck), on inclut désormais
//     le sélecteur dropdown `cfgSingleImplantSelect`. Ce sélecteur reflète
//     l'implant choisi en mode single-implant ; certaines parties de l'UI
//     (e.g. orientation physiologique, alertes toric) doivent réagir à ses
//     changements même lorsque l'inventaire ne déclenche pas d'événement.
//   - L'API exposée `window.AstigLab.detectCurrentImplant()` renvoie un
//     objet { id, displayName, category, isToric } basé sur :
//       1) la valeur du `cfgSingleImplantSelect` (priorité)
//       2) à défaut, la 1re case `.implantCompareCheck:checked`
//   - Aucun effet de bord sur les flux existants (pas d'injection, pas
//     d'auto-switch d'onglet) — on observe et on dispatche un event custom
//     `astiglab:implantDetected` que les consommateurs peuvent écouter.
//
// All other AIOLSci behaviour is preserved unchanged.

(function () {
  'use strict';
  function onReady(fn) {
    if (typeof document === 'undefined') return;
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', fn);
    } else { fn(); }
  }

  // ─────────────────────────────────────────────────────────────────────────
  //  IMPLANT DETECTION (r7) — read-only, side-effect free
  // ─────────────────────────────────────────────────────────────────────────
  // Heuristique de détection toric depuis le displayName (les implants du
  // registre n'ont pas de flag explicite). On reste tolérant : tout libellé
  // qui contient "toric", "tor ", " t " ou se termine par "T" est considéré
  // toric. La catégorie (monofocal / edof / trifocal) provient du registre.
  function _looksToric(name) {
    if (!name) return false;
    var n = String(name).toLowerCase();
    if (n.indexOf('toric') !== -1) return true;
    if (/\btor\b/.test(n)) return true;
    if (/[\s_\-]t(\d|\b)/.test(n)) return true;       // " T3", "_T2", "-T"
    if (/\btecnis[^a-z]*[a-z]?t\b/.test(n)) return true; // "Tecnis ZCT…"
    return false;
  }

  function _lookupImplantById(id) {
    if (!id) return null;
    try {
      var APP = (typeof window !== 'undefined') ? window.APP : null;
      // 1) APP.appState.pentacam.implants (chargés dans la session)
      if (APP && APP.appState && APP.appState.pentacam &&
          Array.isArray(APP.appState.pentacam.implants)) {
        var arr = APP.appState.pentacam.implants;
        for (var i = 0; i < arr.length; i++) {
          if (arr[i] && arr[i].id === id) return arr[i];
        }
      }
      // 2) Repository statique (métadonnées du registre)
      if (APP && APP.data && APP.data.implantRepository &&
          typeof APP.data.implantRepository.getMetadata === 'function') {
        var meta = APP.data.implantRepository.getMetadata(id);
        if (meta) return { id: id, data: null, displayName: meta.displayName,
                           category: meta.category, color: meta.color };
      }
    } catch (_) {}
    return null;
  }

  function detectCurrentImplant() {
    // Source #1 (priorité) : sélecteur single-implant cfgSingleImplantSelect
    var selId  = null;
    var source = null;
    try {
      var sel = /** @type {HTMLSelectElement|null} */ (
        document.getElementById('cfgSingleImplantSelect'));
      if (sel && sel.value) { selId = sel.value; source = 'cfgSingleImplantSelect'; }
    } catch (_) {}

    // Source #2 (fallback) : 1re case .implantCompareCheck:checked
    if (!selId) {
      try {
        var cb = /** @type {HTMLInputElement|null} */ (
          document.querySelector('.implantCompareCheck:checked'));
        if (cb && cb.value) { selId = cb.value; source = 'implantCompareCheck'; }
      } catch (_) {}
    }

    if (!selId) return null;
    var impl = _lookupImplantById(selId);
    var displayName = impl && impl.displayName ? impl.displayName : selId;
    var category = impl && impl.category ? impl.category : null;
    return {
      id:          selId,
      displayName: displayName,
      category:    category,
      isToric:     _looksToric(displayName) || _looksToric(selId),
      source:      source
    };
  }

  function _emitDetected() {
    try {
      var info = detectCurrentImplant();
      if (!info) return;
      var ev;
      try {
        ev = new CustomEvent('astiglab:implantDetected', { detail: info });
      } catch (_) {
        ev = document.createEvent('CustomEvent');
        ev.initCustomEvent('astiglab:implantDetected', true, false, info);
      }
      document.dispatchEvent(ev);
    } catch (_) {}
  }

  function _wireImplantDetection() {
    // Écoute le sélecteur élargi cfgSingleImplantSelect
    var sel = document.getElementById('cfgSingleImplantSelect');
    if (sel && !sel.dataset.astiglabR7Bound) {
      sel.addEventListener('change', _emitDetected);
      sel.dataset.astiglabR7Bound = '1';
    }
    // Écoute les cases de comparaison (source historique)
    try {
      var cbs = document.querySelectorAll('.implantCompareCheck');
      for (var i = 0; i < cbs.length; i++) {
        var cb = /** @type {HTMLInputElement} */ (cbs[i]);
        if (cb.dataset.astiglabR7Bound) continue;
        cb.addEventListener('change', _emitDetected);
        cb.dataset.astiglabR7Bound = '1';
      }
    } catch (_) {}
    // Émission initiale si un implant est déjà sélectionné au boot
    _emitDetected();
  }

  // Expose une mini API publique
  try {
    if (typeof window !== 'undefined') {
      window.AstigLab = window.AstigLab || {};
      window.AstigLab.detectCurrentImplant = detectCurrentImplant;
    }
  } catch (_) {}

  onReady(function () {
    // (1) Wire the scroll-to-physiological-pose button (round 23 behaviour)
    var btn = document.getElementById('astiglabScrollToPhysPose');
    if (btn) {
      btn.addEventListener('click', function () {
        var tgt = document.getElementById('physPoseBlock')
               || document.getElementById('cfgPhysPosePanel');
        if (!tgt) return;
        // Expand Step ③ if it is collapsed
        var step3 = document.getElementById('wfStep3');
        if (step3 && step3.classList && step3.classList.contains('collapsed')) {
          step3.classList.remove('collapsed');
        }
        try { tgt.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (_) {
          try { tgt.scrollIntoView(); } catch (__) {}
        }
        // Soft highlight pulse
        try {
          tgt.style.transition = 'box-shadow 0.6s ease';
          tgt.style.boxShadow = '0 0 0 4px rgba(15,52,96,0.25)';
          setTimeout(function () { tgt.style.boxShadow = ''; }, 1600);
        } catch (_) {}
      });
    }

    // (2) Wire the r7 implant-detection observer
    _wireImplantDetection();

    // (3) Re-wire après chaque (re)population du select / inventaire
    //     `populateSingleImplantSelector()` et `updateImplantInventory()`
    //     reconstruisent le DOM ; on observe via MutationObserver pour
    //     ré-attacher les listeners sans modifier internalTools.js.
    try {
      var inv = document.getElementById('implantInventory');
      var selWrap = document.getElementById('cfgSingleImplantSelect');
      var mo = new MutationObserver(function () { _wireImplantDetection(); });
      if (inv)     mo.observe(inv,     { childList: true, subtree: true });
      if (selWrap) mo.observe(selWrap, { childList: true });
    } catch (_) {}
  });
})();
