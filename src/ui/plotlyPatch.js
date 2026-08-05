// src/ui/plotlyPatch.js
//
// Extrait de src/app-monolith.js sans modification.
// 3 fonctions (APP=4, DOM=0).
// Liste : _safePlot, _safeReact, _safePlotResize

// ============================================================
//  PLOTLY WATERMARK MONKEY-PATCH
// ============================================================
//
// GPT12-P1.4 (round-14 GPT-5.5 audit, 2026-05-08) — guard every
// reference to Plotly with a `typeof` check. Round 14 reproduced
// live a `ReferenceError: PlotlyLib is not defined` at bootstrap
// when the bundle loaded without the Plotly CDN — the very
// `if (!PlotlyLib || ...)` line crashed before the graceful-disable
// branch could fire. We resolve a `PlotlySafe` reference once,
// accepting either the project's `PlotlyLib` global OR Plotly's own
// `Plotly` global, and degrade quietly if neither exists.
(function() {
  var PlotlySafe =
      (typeof PlotlyLib !== 'undefined' && PlotlyLib) ? PlotlyLib
    : (typeof Plotly    !== 'undefined' && Plotly)    ? Plotly
    : null;
  if (!PlotlySafe || !PlotlySafe.react || !PlotlySafe.newPlot) {
    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[BOOT] Plotly unavailable — charts will be disabled.');
    }
    if (typeof APP !== 'undefined' && APP) APP._plotlyDisabled = true;
    return;
  }
  // Re-export the resolved reference so subsequent `typeof PlotlyLib`
  // checks succeed in any browser.
  if (typeof window !== 'undefined' && typeof window.PlotlyLib === 'undefined') {
    window.PlotlyLib = PlotlySafe;
  }
  const _react = PlotlySafe.react.bind(PlotlySafe);
  const _newPlot = PlotlySafe.newPlot.bind(PlotlySafe);
  const _isTouchDevice = (typeof window !== 'undefined' && 'ontouchstart' in window)
    || (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0);
  const wmAnnotation = {
    text: '©AIOLsci', xref: 'paper', yref: 'paper',
    x: 0.99, y: 0.01, xanchor: 'right', yanchor: 'bottom',
    showarrow: false, font: { size: 9, color: 'rgba(0,0,0,0.25)' }
  };
  function addWM(layout) {
    if (!layout) layout = {};
    if (!layout.annotations) layout.annotations = [];
    layout.annotations = layout.annotations.filter(a => a.text !== '©AIOLsci');
    layout.annotations.push(wmAnnotation);
    return layout;
  }
  function touchCfg(config) {
    if (!_isTouchDevice) return config;
    if (!config) config = {};
    config.staticPlot = true;
    return config;
  }
  PlotlySafe.react = function(el, data, layout, config) { return _react(el, data, addWM(layout), touchCfg(config)); };
  PlotlySafe.newPlot = function(el, data, layout, config) { return _newPlot(el, data, addWM(layout), touchCfg(config)); };
})();

// -- Safe Plotly wrappers -- no-op when Plotly failed to load --
// GPT12-P1.4 -- resolve PlotlyLib safely on every call so a missing
// global doesn't throw ReferenceError when the wrapper is invoked.
function _resolvePlotlyLib() {
  if (typeof PlotlyLib !== 'undefined' && PlotlyLib) return PlotlyLib;
  if (typeof Plotly    !== 'undefined' && Plotly)    return Plotly;
  return null;
}
function _safePlot() {
  if (typeof APP !== 'undefined' && APP._plotlyDisabled) return Promise.resolve();
  var P = _resolvePlotlyLib();
  if (!P || !P.newPlot) return Promise.resolve();
  return P.newPlot.apply(P, arguments);
}
function _safeReact() {
  if (typeof APP !== 'undefined' && APP._plotlyDisabled) return Promise.resolve();
  var P = _resolvePlotlyLib();
  if (!P || !P.react) return Promise.resolve();
  return P.react.apply(P, arguments);
}
function _safePlotResize(el) {
  if (typeof APP !== 'undefined' && APP._plotlyDisabled) return;
  var P = _resolvePlotlyLib();
  if (!P || !P.Plots || !P.Plots.resize) return;
  try { P.Plots.resize(el); } catch(e) { if (typeof console !== 'undefined' && console.warn) console.warn('[Plotly resize] skipped:', e); }
}
