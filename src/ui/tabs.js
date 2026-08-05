// src/ui/tabs.js
//
// Extrait de src/app-monolith.js sans modification.
// 0 fonctions (APP=1, DOM=3).
// Liste : (aucune fonction nommee)

// ============================================================
//  TAB NAVIGATION
// ============================================================

// R202 (AItoric) — when the user navigates to one of the visible tabs other
// than the AItoric Optimizer (tabToricOptimizer), the bulky Toric-related
// workflow panels (wfStep4 = Toric Benefit Analysis, wfStep5 = Corneal HOA
// Impact / AItoric Optimizer) should hide so the active tab content gets
// the visual focus.  Otherwise the Toric Optimizer "summary" stays glued
// to the top of the page and the user perceives it as repeated on every
// tab. We toggle a CSS-friendly inline style ; the panels keep their DOM
// identity so the rest of the app continues to address them by id.
function _r202SetWfStepsVisibilityForTab(dataTab) {
  var ids = ['wfStep4', 'wfStep5'];
  var hideThem = (dataTab !== 'tabToricOptimizer');
  for (var i = 0; i < ids.length; i++) {
    var el = document.getElementById(ids[i]);
    if (el) el.style.display = hideThem ? 'none' : '';
  }
}

// R223 (audit DG, 2026-06-07) — fix "switch back to a calculated tab shows
// nothing / no highlight" bug. When the user clicks back on the Cornea or
// Anterior Segment tab after visiting another, two pathologies must be
// addressed :
//   1. Plotly plots embedded in a previously hidden (display:none) tab
//      lose their layout dimensions ; just toggling .active back to the
//      tab-content reveals the wrappers but the inner SVG/canvas
//      collapses to 0×0. Plotly.Plots.resize() restores them, but only
//      if the plot instance survived. If the DOM was wiped (by a
//      programmatic Run on a sibling tab) we need to re-render the whole
//      module.
//   2. The .tab button highlight depends on the .active class being set
//      on the clicked tab. The tabBar click handler below does that, but
//      programmatic switches in internalTools.js / hoaImpact.js can
//      clobber it by activating an .astiglab-hidden legacy tab — see
//      _r223NormalizeActiveTabAfterRun() for the recovery path.
function _r223EnsureTabContent(dataTab) {
  try {
    if (dataTab === 'tabCornea') {
      var c = document.getElementById('corneaContainer');
      var pd = (typeof APP !== 'undefined' && APP.appState && APP.appState.pentacam
                  && APP.appState.pentacam.elevation)
                 ? APP.appState.pentacam.elevation : null;
      if (c && pd && typeof plotCorneaMaps === 'function'
          && (!c.children.length || c.children.length < 2)) {
        plotCorneaMaps(pd);
      }
    } else if (dataTab === 'tabAnteriorSegment') {
      var c2 = document.getElementById('anteriorSegmentContainer');
      if (c2 && !c2.children.length && typeof plotAnteriorSegment === 'function') {
        plotAnteriorSegment();
      }
    } else if (dataTab === 'tabWF') {
      // R227 (audit DG 2026-06-07) — populate the Wavefront tab with the
      // Zernike toolbar + results panel (rose-styled verdict card). The
      // toolbar is idempotent : re-rendering wipes #wfContainer first so
      // any cornea change is reflected automatically.
      var cw = document.getElementById('wfContainer');
      if (cw && typeof plotWavefrontTab === 'function') {
        plotWavefrontTab(cw);
      }
    }
  } catch (_) {}
}

// R223 — if a programmatic Run activated a hidden legacy tab (tabToricBenefit,
// tabHOAImpact, tabMatrix, tabPSFMatrix, tabTF, tabMetrics...), the visible
// tab bar loses its highlight entirely. Detect that situation on every
// click and snap the highlight back to one of the visible workflow tabs
// (default = the tab whose .tab-content is currently .active among the
// AItoric-visible set).
function _r223NormalizeActiveTabAfterRun() {
  try {
    var hidden = { tabToricBenefit:1, tabHOAImpact:1, tabMatrix:1, tabPSFMatrix:1,
                   tabTF:1, tabMetrics:1, tabReadingTF:1, tabMTFvsFreq:1,
                   tabCalibration:1, tabReport:1, tabPhysOrient:1, tabWF:1,
                   tabCentration:1 };
    var visible = ['tabCornea','tabWF','tabAnteriorSegment','tabToricOptimizer','tabToricLab'];
    var activeTab = document.querySelector('#tabBar .tab.active');
    var activeId  = activeTab ? (activeTab.dataset.tab || '') : '';
    // Already a visible tab → nothing to do.
    if (activeId && !hidden[activeId] && visible.indexOf(activeId) !== -1) return;
    // Find which visible tab-content is currently shown.
    var fallback = 'tabCornea';
    for (var i = 0; i < visible.length; i++) {
      var tc = document.getElementById(visible[i]);
      if (tc && tc.classList.contains('active')) { fallback = visible[i]; break; }
    }
    document.querySelectorAll('#tabBar .tab').forEach(function(t) {
      var el = /** @type {HTMLElement} */ (t);
      el.classList.toggle('active', el.dataset.tab === fallback);
    });
  } catch (_) {}
}

on('tabBar', 'click', e => {
  const tab = /** @type {HTMLElement|null} */ (
    /** @type {HTMLElement} */ (e.target).closest('.tab')
  );
  if (!tab) return;

  // R203 (AItoric) — « nav-only » tabs (navSimCornea, navSimParams) only
  // scroll the page back to the corresponding workflow step ; they don't
  // own a tab-content. Their inline onclick has already done the scroll,
  // so we just bail out here to leave the currently-active tab unchanged.
  var dataTab = tab.dataset.tab || '';
  if (dataTab === 'navSimCornea' || dataTab === 'navSimParams') return;

  document.querySelectorAll('.tab').forEach(t => {
    (/** @type {HTMLElement} */ (t)).classList.remove('active');
  });
  document.querySelectorAll('.tab-content').forEach(t => {
    (/** @type {HTMLElement} */ (t)).classList.remove('active');
  });

  tab.classList.add('active');

  const tabContent = /** @type {HTMLElement|null} */ (
    document.getElementById(dataTab)
  );
  if (!tabContent) return;

  tabContent.classList.add('active');

  // R223a (audit DG 2026-06-07, follow-up) — defensive : the user reported
  // that after running Toric Optimizer, clicking ② Cornea or ④ Anterior
  // Segment still displays the Toric Optimizer content. The class-based
  // hide/show via .tab-content.active depends on CSS specificity ; a stray
  // inline display:block (from any helper that ever touched these nodes)
  // would override it silently. Belt-and-braces : we set inline display on
  // every visible tab-content (block for the active one, none for the
  // others) so the visual state is unambiguous.
  try {
    var _r223Visible = ['tabCornea', 'tabWF', 'tabAnteriorSegment', 'tabToricOptimizer', 'tabToricLab'];
    for (var _i = 0; _i < _r223Visible.length; _i++) {
      var _tc = document.getElementById(_r223Visible[_i]);
      if (_tc) _tc.style.display = (_r223Visible[_i] === dataTab) ? 'block' : 'none';
    }
  } catch (_) {}

  // R223c (audit DG 2026-06-07, third pass) — the HTML claims Toric
  // Optimizer panels (toricProgress, toricResults, toricHeatmap, the
  // EHONC live strip, the 12-thumbnail side-card, the decomposition basis
  // selector, etc.) live inside #tabToricOptimizer, but DevTools shows
  // they all end up as DIRECT CHILDREN of #resultsPanel at runtime. We
  // can't easily fix the reparenting (it happens during boot through a
  // legacy AIOLsci pathway that AItoric inherits). So : when leaving the
  // Toric Optimizer tab, hard-hide every direct child of #resultsPanel
  // that is not the tab bar and not a .tab-content (those are managed by
  // the active-class CSS rule above). Restore them when coming back.
  try {
    var _r223cPanel = document.getElementById('resultsPanel');
    if (_r223cPanel) {
      var _r223cIsToric = (dataTab === 'tabToricOptimizer');
      var _r223cChildren = _r223cPanel.children;
      for (var _k = 0; _k < _r223cChildren.length; _k++) {
        var _ce = /** @type {HTMLElement} */ (_r223cChildren[_k]);
        if (!_ce) continue;
        // Always-visible chrome
        if (_ce.id === 'tabBar') continue;
        // The .tab-content elements are governed by their own display logic
        // and by the R223a inline-display loop above.
        if (_ce.classList && _ce.classList.contains('tab-content')) continue;
        if (_r223cIsToric) {
          if (_ce.dataset.r223cHidden === '1') {
            _ce.style.display = '';
            delete _ce.dataset.r223cHidden;
          }
        } else {
          _ce.style.display = 'none';
          _ce.dataset.r223cHidden = '1';
        }
      }
    }
  } catch (_) {}

  // R202 — collapse the heavy Toric workflow panels on non-Toric tabs.
  try { _r202SetWfStepsVisibilityForTab(dataTab); } catch (_) {}

  // R223 — make sure the calculated tabs (Cornea, Anterior Segment) actually
  // show their content when the user comes back to them. plotCorneaMaps and
  // plotAnteriorSegment are cheap when the data is cached, and the helper
  // is a no-op if the container is already populated.
  try { _r223EnsureTabContent(dataTab); } catch (_) {}

  if (tab.dataset.tab === 'tabReport' && APP.appState.tf) {
    generateReport();
  }

  requestAnimationFrame(function() {
    tabContent.querySelectorAll('.js-plotly-plot').forEach(function(p) {
      _safePlotResize(/** @type {HTMLElement} */ (p));
    });
  });
});

// R223 — listen for clicks anywhere on the page : after a Run button is
// fired (Toric Benefit / HOA Impact), the visible tab bar can lose its
// highlight because the Run code activates a legacy hidden tab. We snap
// the highlight back so the user always sees which visible tab is current.
document.addEventListener('click', function() {
  // Defer one tick so any synchronous tab-class manipulation from the Run
  // handlers has already happened before we normalize.
  setTimeout(_r223NormalizeActiveTabAfterRun, 0);
}, true);

// R202 — at boot, the default active tab is tabCornea, so we apply the
// initial hide so the user doesn't see the Toric summary before any click.
document.addEventListener('DOMContentLoaded', function() {
  var defaultTab = document.querySelector('#tabBar .tab.active');
  if (defaultTab) {
    try { _r202SetWfStepsVisibilityForTab(defaultTab.dataset.tab || ''); } catch (_) {}
  } else {
    try { _r202SetWfStepsVisibilityForTab('tabCornea'); } catch (_) {}
  }
});

