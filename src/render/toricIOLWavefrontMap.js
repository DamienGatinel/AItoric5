// Pure-cylinder transmitted-OPD map for the anterior-segment IOL drawing.
//
// The Toric Optimizer reports a positive-cylinder magnitude at the optical
// IOL plane and the TABO IOL-mark axis.  The drawing must show that same
// corrective phase term, not a generic neutral disc and not an invented
// thick-lens surface.  For a thin cylindrical phase screen:
//
//   W(u,v) = C / 4 * (u^2 - v^2)  [micrometres]
//
// where u is the positive-cylinder / IOL-mark axis and v its perpendicular
// high-power meridian.  C[D] * distance[mm]^2 has units of micrometres.
(function (global) {
  'use strict';

  var DEFAULT_RADIUS_MM = 3.0;
  var TORIC_JET = [[0,'rgb(0,0,131)'],[0.125,'rgb(0,60,170)'],
    [0.25,'rgb(5,255,255)'],[0.375,'rgb(0,255,0)'],
    [0.5,'rgb(128,255,0)'],[0.625,'rgb(255,255,0)'],
    [0.75,'rgb(255,170,0)'],[0.875,'rgb(255,60,0)'],[1,'rgb(128,0,0)']];

  function finite(v) {
    if (typeof v === 'string') v = v.trim().replace(',', '.');
    var n = Number(v);
    return Number.isFinite(n) ? n : NaN;
  }

  function axis180(v) {
    var a = finite(v);
    if (!Number.isFinite(a)) return NaN;
    a %= 180;
    if (a < 0) a += 180;
    return a;
  }

  function resultCandidate(source) {
    if (!source) return null;
    if (source.best) return source.best;
    return source;
  }

  function build(source, opts) {
    opts = opts || {};
    var best = resultCandidate(source);
    var cyl = best && finite(best.cyl_D);
    var axis = best && axis180(best.axis_deg);
    var radius = finite(opts.radius_mm);
    if (!(radius > 0)) radius = DEFAULT_RADIUS_MM;
    if (!(cyl > 0.005) || !Number.isFinite(axis)) return null;

    var a = axis * Math.PI / 180;
    var ca = Math.cos(a), sa = Math.sin(a);
    var maxAbs = cyl * radius * radius / 4;
    var title = 'Toric IOL cylinder OPD · ' + cyl.toFixed(2)
      + ' D @ ' + axis.toFixed(0) + '°';

    return {
      kind: 'pure_toric_cylinder_transmitted_opd',
      cylinder_D: cyl,
      axis_deg: axis,
      high_power_meridian_deg: axis180(axis + 90),
      radius_mm: radius,
      maxAbs: maxAbs,
      cmin: -maxAbs,
      cmax: maxAbs,
      colorscale: TORIC_JET,
      title: title,
      colorbarTitle: 'Toric cyl. OPD (µm)',
      axisConvention: 'positive_cylinder_IOL_mark_axis_TABO',
      source: opts.source || 'APP.appState.toricLastResult.best',
      sample: function (x_mm, y_mm) {
        var x = finite(x_mm), y = finite(y_mm);
        if (!Number.isFinite(x) || !Number.isFinite(y)
            || x * x + y * y > radius * radius + 1e-10) return NaN;
        var u = x * ca + y * sa;
        var v = -x * sa + y * ca;
        return 0.25 * cyl * (u * u - v * v);
      }
    };
  }

  function resolveActive(spec) {
    spec = spec || {};
    if (spec.wavefrontMap) return spec.wavefrontMap;
    var state = null;
    try { state = global.APP && global.APP.appState; } catch (_) {}
    // APP can be a lexical application namespace rather than a property of
    // window in some builds.  The optimizer also publishes stable window
    // aliases for cross-module consumers; accept both routes.
    var result = spec.toricResult
      || (state && state.toricLastResult)
      || global.__AIOLSCI_TORIC_LAST_RESULT_R165
      || global.__AIOLSCI_TORIC_LAST_RESULT_R161
      || global.__AIOLSCI_TORIC_LAST_RESULT_R160
      || global.__AIOLSCI_TORIC_LAST_RESULT_R159
      || global.__AIOLSCI_TORIC_LAST_RESULT_R157
      || global.__AIOLSCI_TORIC_LAST_RESULT_R156B
      || null;
    var radius = finite(spec.iolOpticRadiusMm);
    if (!(radius > 0) && state && state.toricLastSimContext) {
      radius = finite(state.toricLastSimContext.R_iol_mm);
    }
    // The simulation radius can be a pupil/beam radius.  The drawing represents
    // the complete 6-mm optic, so never shrink it below the physical default.
    if (!(radius >= DEFAULT_RADIUS_MM && radius <= 4.0)) radius = DEFAULT_RADIUS_MM;
    return build(result, { radius_mm: radius });
  }

  var api = {
    build: build,
    resolveActive: resolveActive,
    axis180: axis180,
    DEFAULT_RADIUS_MM: DEFAULT_RADIUS_MM
  };
  global.AIOLToricCylinderWavefront = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
