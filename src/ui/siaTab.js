// src/ui/siaTab.js
//
// Round 45 (2026-05-23) — Lightweight UI bindings for the SIA card.
//
// Responsibilities :
//   • Live-update the SIA summary line (#siaSummary) when user types/changes
//     any of the SIA inputs (#cfgSiaD, #cfgSiaAxis, #cfgSiaAxisMode, #cfgSiaEnabled).
//   • Wire the "↓ Estimate from width" button to estimateSiaMagnitudeFromIncision.
//   • Expose window.collectSiaSettingsFromDOM() so other modules
//     (Distance Robustness, HOA Impact, Toric Benefit, Run Simulation) can
//     read the same settings without each implementing their own DOM reader.
//
// Depends on src/core/siaModel.js being loaded first.

(function () {
  'use strict';

  function _val(id) {
    var el = (typeof document !== 'undefined') ? document.getElementById(id) : null;
    return el ? el.value : '';
  }
  function _chk(id) {
    var el = (typeof document !== 'undefined') ? document.getElementById(id) : null;
    return !!(el && el.checked);
  }

  function collectSiaSettingsFromDOM() {
    return {
      enabled:  _chk('cfgSiaEnabled'),
      mode:     'manual_flattening',
      sia_D:    parseFloat(_val('cfgSiaD')),
      axis_deg: parseFloat(_val('cfgSiaAxis')),
      axisMode: _val('cfgSiaAxisMode') || 'flattening_meridian',
      sigma_D:  parseFloat(_val('cfgSiaSigmaD')) || 0
    };
  }

  function _notifySiaChanged() {
    try {
      if (typeof window !== 'undefined' && typeof window.invalidateOpticalCaches === 'function') {
        window.invalidateOpticalCaches('sia-settings');
      } else if (typeof document !== 'undefined' && typeof CustomEvent === 'function') {
        document.dispatchEvent(new CustomEvent('aiolsci:optics-config-changed', {
          detail: { reason: 'sia-settings' }
        }));
      }
    } catch (_) {}
  }

  function refreshSiaSummary() {
    if (typeof document === 'undefined' || !window.siaModel) return;
    var summary = document.getElementById('siaSummary');
    if (!summary) return;
    var settings = collectSiaSettingsFromDOM();
    if (!settings.enabled) { summary.style.display = 'none'; return; }
    var sia = window.siaModel.resolveSIA(settings, {});
    summary.style.display = '';
    if (!sia.ok) {
      summary.innerHTML = '<span style="color:#dc2626;">&#9888; ' + sia.reason + '</span>';
      summary.style.color = '#dc2626';
      summary.style.background = '#fef2f2';
      return;
    }
    summary.style.color = '#1e3a8a';
    summary.style.background = '#eff6ff';
    summary.innerHTML = '<strong>Flattening meridian</strong> : ' + sia.flattening_axis_deg.toFixed(0) + '°'
      + '  &nbsp;→&nbsp;  <strong>Induced K2 vector</strong> : '
      + sia.induced_cyl_D.toFixed(2) + ' D @ ' + sia.induced_K2_axis_deg.toFixed(0) + '°';
  }

  function _onPriorClick() {
    if (!window.siaModel) return;
    var width = parseFloat(_val('cfgSiaWidthMm')) || 2.2;
    var prior = window.siaModel.estimateSiaMagnitudeFromIncision({
      width_mm: width, architecture: 'clear_corneal'
    });
    var inp = (typeof document !== 'undefined') ? document.getElementById('cfgSiaD') : null;
    if (inp) {
      inp.value = prior.sia_D.toFixed(2);
      try { inp.dispatchEvent(new Event('input', { bubbles: true })); } catch (_) {}
      try { inp.dispatchEvent(new Event('change', { bubbles: true })); } catch (_) {}
    }
    refreshSiaSummary();
    if (typeof console !== 'undefined' && console.info) {
      console.info('[siaTab R45] Heuristic prior applied : SIA = ' + prior.sia_D.toFixed(2)
        + ' D (width ' + width + ' mm, ' + prior.architecture + '). '
        + prior.source);
    }
  }

  function _bindListeners() {
    if (typeof document === 'undefined') return;
    var ids = ['cfgSiaEnabled', 'cfgSiaD', 'cfgSiaAxis', 'cfgSiaAxisMode',
               'cfgSiaSigmaD', 'cfgSiaWidthMm'];
    for (var i = 0; i < ids.length; i++) {
      var el = document.getElementById(ids[i]);
      if (!el) continue;
      el.addEventListener('input', function(){ refreshSiaSummary(); _notifySiaChanged(); });
      el.addEventListener('change', function(){ refreshSiaSummary(); _notifySiaChanged(); });
    }
    var btn = document.getElementById('btnSiaPriorFill');
    if (btn) btn.addEventListener('click', _onPriorClick);
  }

  // Public exposure
  if (typeof window !== 'undefined') {
    window.collectSiaSettingsFromDOM = collectSiaSettingsFromDOM;
    window.refreshSiaSummary = refreshSiaSummary;
  }
  // Init when DOM is ready
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () {
        _bindListeners();
        refreshSiaSummary();
      });
    } else {
      _bindListeners();
      refreshSiaSummary();
    }
  }
})();
