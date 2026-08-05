// src/analysis/mtfVsFreqTab.js
//
// R68 — "MTF vs freq" tab.
//
// Renders a through-frequency MTF chart at a fixed focus (object vergence
// controlled by the toolbar slider). Six curves are available :
//   - radial average MTF
//   - sagittal-meridian MTF
//   - tangential-meridian MTF
//   - axis-aligned X cut
//   - axis-aligned Y cut
//   - diffraction-limit MTF (DL, flat wavefront on the same pupil)
//
// Dual x-axis : cycles/mm at retina (primary) + cycles/degree (overlay).
// The c/mm <-> c/deg mapping uses fEye = 17.0 mm by default — see the
// toolbar footer note in index.html.
//
// Public API : window.mtfVsFreqTab.{ render, recomputeAtVergence,
//                                    handleSliderInput, exportCSV }
//
// Data flow :
//   1. read APP.appState.tf (latest sweep results from plots.js)
//   2. find the result/tfRow at the requested vergence
//   3. if row.psf is cached (cfg.cacheTfPsfs), build MTF from it. If
//      the PSF was not cached, the tab refuses to synthesize a different path.
//   4. sampleMTFcurve on that MTF + computeDiffractionLimitMTF for the
//      reference, render via Plotly.
//
// Cache-bust : index.html includes ?v=R71.
(function () {
  'use strict';

  // ── Curve styling — matches the toolbar button border colors ──
  var CURVE_COLORS = {
    radial: '#0f3460',
    sag:    '#1f77b4',
    tan:    '#d62728',
    x:      '#2ca02c',
    y:      '#ff7f0e',
    DL:     '#888888'
  };
  var CURVE_LABELS = {
    radial: 'Radial avg',
    sag:    'Sagittal',
    tan:    'Tangential',
    x:      'X axis',
    y:      'Y axis',
    DL:     'Diffraction limit'
  };

  // ── Internal state ──
  var _state = {
    activeCurves: { radial: true, sag: true, tan: true, x: false, y: false, DL: true },
    scaleMode: 'cpmm',          // R182 — 'cpmm' | 'cpdeg' (dual mode removed: only one axis ever displayed legibly)
    showClinicalMarkers: true,  // R71 Snellen + radial cutoff markers
    vergence_D: 0.0,
    fEye_mm: 17.0,
    lastSample: null,           // { freq, radial, sag, tan, x, y } from sampleMTFcurve
    lastDL: null,               // { freq, dl }
    lastMetrics: null,          // R71 scalar curve metrics / cutoffs / AUCs
    lastCurveMeta: null,        // R71 selected mode, pupil, actual vergence, DL mode
    rafPending: false,          // rAF throttling for slider drag
    initialized: false,
    // R70b — pupil selection across multi-pupil tf.results
    pupilIdx: 0,                // selected index into tf.results
    pupilSelected: null         // selected pupil diameter (mm) for display
  };

  // c/mm at retina → c/deg : freq_cpdeg = freq_cpmm × mm/deg.
  // R71 keeps the historical function name cpmmPerCpdeg for compatibility,
  // but the physical quantity returned is mm/degree on the retina.
  function retinalMmPerDegLocal(fEye_mm) {
    return fEye_mm * Math.tan(Math.PI / 180);   // ≈ 0.2967 mm/deg for fEye=17 mm
  }
  function cpmmPerCpdeg(fEye_mm) {
    return retinalMmPerDegLocal(fEye_mm);
  }
  function cpmmToCpdeg(freqCpmm, fEye_mm) {
    return freqCpmm * retinalMmPerDegLocal(fEye_mm);
  }
  function cpdegToCpmm(freqCpdeg, fEye_mm) {
    var mmPerDeg = retinalMmPerDegLocal(fEye_mm);
    return (Number.isFinite(mmPerDeg) && mmPerDeg > 0) ? (freqCpdeg / mmPerDeg) : NaN;
  }
  function fmtMetric(v, d) {
    return Number.isFinite(+v) ? (+v).toFixed(Number.isFinite(+d) ? +d : 3) : '—';
  }
  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] || c;
    });
  }

  // ── Read latest simulation result ──
  // Returns { res, tfRow, mode, cfg, opticsSupport, grid, apod }
  // or null if no usable simulation is available.
  // R70b — pupilIdx is selected via the toolbar pupil selector; we clamp it
  // to the available range each time the tab is rendered, so a single-pupil
  // run still works without the user picking anything.
  function _pickLatestResult(vergence_D) {
    var APPns = (typeof APP !== 'undefined') ? APP : (typeof window !== 'undefined' ? window.APP : null);
    if (!APPns || !APPns.appState || !APPns.appState.tf) return null;
    var tf = APPns.appState.tf;
    if (!tf.results || !tf.results.length) return null;
    var cfg = tf.cfg || {};

    // R70b — clamp pupilIdx to the available results
    var idx = _state.pupilIdx;
    if (!Number.isFinite(+idx) || idx < 0 || idx >= tf.results.length) idx = 0;
    var res = tf.results[idx];
    if (!res) return null;
    _state.pupilSelected = Number.isFinite(+res.pupil) ? +res.pupil : null;

    // Prefer the dominant correction mode actually computed :
    //   optimToric → toric → hoa → perfect → base
    var modes = [
      { key: 'optimToric', rows: res.optimToric && res.optimToric.tfRows },
      { key: 'toric',      rows: res.toric      && res.toric.tfRows },
      { key: 'hoa',        rows: res.hoa        && res.hoa.tfRows },
      { key: 'perfect',    rows: res.perfect    && res.perfect.tfRows },
      { key: 'base',       rows: res.tfRows }
    ];
    var chosen = null;
    for (var i = 0; i < modes.length; i++) {
      if (modes[i].rows && modes[i].rows.length) { chosen = modes[i]; break; }
    }
    if (!chosen) return null;

    // Find the row at the requested vergence (nearest finite-distance row).
    var rows = chosen.rows;
    var bestIdx = 0, bestErr = Infinity;
    for (var k = 0; k < rows.length; k++) {
      var v = rows[k].vergence;
      if (!Number.isFinite(v)) continue;
      var err = Math.abs(v - vergence_D);
      if (err < bestErr) { bestErr = err; bestIdx = k; }
    }
    return {
      res: res,
      tfRow: rows[bestIdx],
      mode: chosen.key,
      cfg: cfg,
      rowIdx: bestIdx,
      vergenceActual: rows[bestIdx].vergence,
      pupil: _state.pupilSelected
    };
  }

  // ── Build the MTF for a given vergence ──
  // Strategy : if the simulation cached the PSF (cfg.cacheTfPsfs true), we
  // recompute MTF on the fly via mtfFromPsf — instant. Otherwise, R71 refuses
  // to synthesize a second optical path and shows an explicit cache warning.
  function _computeCurveAtVergence(vergence_D) {
    var pick = _pickLatestResult(vergence_D);
    if (!pick) return null;
    var row = pick.tfRow;
    var cfg = pick.cfg || {};
    var fEye = (cfg && Number.isFinite(+cfg.fEye)) ? +cfg.fEye : _state.fEye_mm;
    _state.fEye_mm = fEye;

    if (!row || !row.psf || !Number.isFinite(+row.dxRetMm) || !Number.isFinite(+row.m)) {
      // PSF was not cached. Surface a clean placeholder rather than wrong data.
      return {
        sample: null,
        dl: null,
        metrics: null,
        diagnostic: 'no_cached_psf',
        vergenceActual: pick.vergenceActual,
        mode: pick.mode,
        pupil: pick.pupil,
        cfg: cfg
      };
    }

    var psf = row.psf;
    var m   = +row.m;
    var dx  = +row.dxRetMm;

    // 1) MTF from cached PSF (fast — single FFT, same primitive as the
    // through-focus pipeline).
    var mtf = mtfFromPsf(psf, m, null);

    // 2) Through-frequency sampling. R71 clamps internally to the finite FFT
    // Nyquist if freqMax is too optimistic.
    var freqMax = Number.isFinite(+cfg.mtfVsFreqMaxCpmm) ? +cfg.mtfVsFreqMaxCpmm : 100;
    if (cfg && Array.isArray(cfg.mtfFreqs) && cfg.mtfFreqs.length) {
      var fmax = 0;
      for (var i = 0; i < cfg.mtfFreqs.length; i++) {
        if (cfg.mtfFreqs[i] > fmax) fmax = cfg.mtfFreqs[i];
      }
      if (fmax > 0) freqMax = Math.max(freqMax, fmax);
    }
    var sample = sampleMTFcurve(mtf, m, dx, {
      nSamples: Number.isFinite(+cfg.mtfVsFreqSamples) ? +cfg.mtfVsFreqSamples : 96,
      freqMin: 0,
      freqMax: freqMax,
      nAngles: Number.isFinite(+cfg.mtfrAngles) ? +cfg.mtfrAngles : 64,
      probeFreq: Number.isFinite(+cfg.mtfProbeFreq) ? +cfg.mtfProbeFreq : 30,
      isotropyTol: Number.isFinite(+cfg.mtfIsotropyTol) ? +cfg.mtfIsotropyTol : 1.05,
      lowSignal: Number.isFinite(+cfg.mtfLowSignal) ? +cfg.mtfLowSignal : 0.03
    });

    // 3) Diffraction limit on the same circular pupil signature. This is the
    // strict, unapodized DL; if the eye simulation uses Stiles-Crawford, the
    // DL is an upper-bound reference, not a same-apod efficiency baseline.
    var pupilMm = Number.isFinite(+pick.pupil) ? +pick.pupil
      : (Number.isFinite(+cfg.pupilDiamMm) ? +cfg.pupilDiamMm : NaN);
    var gridN = (cfg && +cfg.gridN) || 128;
    var padFactor = (cfg && +cfg.padFactor) || (m / gridN) || 2;
    var wavelength_um = (cfg && +cfg.wavelength) ? (+cfg.wavelength * 1e-3) : 0.555;
    var freqKey = sample.freq.length + ':'
      + sample.freq[0].toPrecision(10) + ':'
      + sample.freq[sample.freq.length - 1].toPrecision(10);
    var dlMode = 'strict_unapodized';
    var dlKey = [
      'R71', dlMode, gridN, padFactor, m,
      dx.toPrecision(12), freqKey,
      Number.isFinite(pupilMm) ? pupilMm.toPrecision(6) : 'pupil?',
      wavelength_um.toPrecision(8)
    ].join('|');
    if (!_computeCurveAtVergence._dlCache) _computeCurveAtVergence._dlCache = {};
    var dl = _computeCurveAtVergence._dlCache[dlKey];
    if (!dl) {
      var grid = _buildCircularPupilGridForDL(gridN, pupilMm);
      dl = computeDiffractionLimitMTF(grid, wavelength_um, dx, sample.freq,
                                      gridN, padFactor, null, null);
      dl._meta = {
        mode: dlMode,
        pupil_mm: Number.isFinite(pupilMm) ? pupilMm : NaN,
        wavelength_um: wavelength_um,
        gridN: gridN,
        padFactor: padFactor,
        m: m,
        dxRetMm: dx
      };
      _computeCurveAtVergence._dlCache[dlKey] = dl;
    }

    var aucHigh = Math.min(60, sample.freq[sample.freq.length - 1]);
    var metrics = (typeof computeMTFcurveMetrics === 'function')
      ? computeMTFcurveMetrics(sample, dl, {
          aucLow: 0,
          aucHigh: Number.isFinite(+cfg.mtfVsFreqAucHighCpmm) ? +cfg.mtfVsFreqAucHighCpmm : aucHigh,
          astigProbeFreq: Number.isFinite(+cfg.mtfVsFreqAstigProbeCpmm) ? +cfg.mtfVsFreqAstigProbeCpmm : 30,
          thresholds: [0.5, 0.1, 0.03]
        })
      : null;

    return {
      sample: sample,
      dl: dl,
      metrics: metrics,
      diagnostic: null,
      vergenceActual: pick.vergenceActual,
      mode: pick.mode,
      pupil: pupilMm,
      cfg: cfg,
      dlMode: dlMode,
      // R163 — surface the implant name for the single-implant banner.
      implantName: pick.res && pick.res.implantName,
      implantColor: pick.res && pick.res.implantColor
    };
  }

  // Local mini-helper : build a circular pupil grid that matches what
  // psfFromWavefront expects (only .mask is read for a flat wavefront).
  // Keeps this module decoupled from src/core/grid.js.
  function _buildCircularPupilGridForDL(gridN, pupilMm) {
    var N = gridN * gridN;
    var mask = new Uint8Array(N);
    var X = new Float64Array(N);
    var Y = new Float64Array(N);
    var c = (gridN - 1) / 2;
    var rmax = c;
    var radiusMm = Number.isFinite(+pupilMm) && +pupilMm > 0 ? (+pupilMm / 2) : 1;
    for (var iy = 0; iy < gridN; iy++) {
      for (var ix = 0; ix < gridN; ix++) {
        var idx = iy * gridN + ix;
        var nx = (ix - c) / rmax;
        var ny = (iy - c) / rmax;
        // Physical pupil coordinates are useful for future same-apod DL.
        // The strict R71 DL still passes apod=null, so only mask is used.
        X[idx] = nx * radiusMm;
        Y[idx] = ny * radiusMm;
        mask[idx] = (nx * nx + ny * ny <= 1.0) ? 1 : 0;
      }
    }
    return { X: X, Y: Y, mask: mask };
  }

  // ── Plotly trace builder ──
  function _buildTraces(sample, dl) {
    var traces = [];
    var xUnit = (_state.scaleMode === 'cpdeg') ? 'c/deg' : 'c/mm';
    var pushCurve = function (key, x, y, dashed) {
      if (!_state.activeCurves[key]) return;
      if (!x || !y) return;
      traces.push({
        type: 'scatter',
        mode: 'lines',
        name: CURVE_LABELS[key],
        x: x,
        y: y,
        line: {
          color: CURVE_COLORS[key],
          width: (key === 'DL') ? 2 : 2,
          dash: dashed ? 'dash' : 'solid'
        },
        hovertemplate: CURVE_LABELS[key] + ': %{y:.3f}<br>%{x:.1f} ' + xUnit + '<extra></extra>'
      });
    };
    if (sample) {
      pushCurve('radial', sample.freq, sample.radial, false);
      pushCurve('sag',    sample.freq, sample.sag,    false);
      pushCurve('tan',    sample.freq, sample.tan,    false);
      pushCurve('x',      sample.freq, sample.x,      false);
      pushCurve('y',      sample.freq, sample.y,      false);
    }
    if (dl) {
      pushCurve('DL', dl.freq, dl.dl, true);
    }
    return traces;
  }

  // R70a — _buildLayout now receives freqMaxCpmm explicitly (always in c/mm,
  // independent of the cpdeg remap) so the cpdeg-only axis range is computed
  // from the c/mm max — not from the already-remapped sample.freq, which used
  // to double-multiply by k and clip the axis at ~8.8 c/deg.
  function _buildLayout(sample, freqMaxCpmm) {
    var fEye = _state.fEye_mm;
    var freqMax = Number.isFinite(+freqMaxCpmm) ? +freqMaxCpmm : 100;
    var k = cpmmPerCpdeg(fEye);   // historical name; value = mm/degree

    // c/mm range
    var x1Range = [0, freqMax];
    // c/deg range — kept perfectly aligned with x1 so the two axes overlay
    var x2Range = [0, freqMax * k];

    // R70b — derive pupil chip for the title
    var pupChip = '';
    var ps = _state.pupilSelected;
    // R273 — appends, in small type, the anatomical iris aperture and the
    // ray-bundle footprint at the IOL plane. The displayed value itself stays
    // the corneal-plane equivalent entrance pupil.
    if (Number.isFinite(+ps)) pupChip = '  •  pupil ' + (+ps).toFixed(2) + ' mm' + ((typeof window!=='undefined'&&window.AIOLsciPupilAnnotation)?(window.AIOLsciPupilAnnotation.annotateText(+ps)||''):'');

    var layout = {
      autosize: true,
      height: 520,
      margin: { t: 50, b: 70, l: 60, r: 30 },
      title: {
        text: 'MTF vs spatial frequency — vergence = ' + _state.vergence_D.toFixed(2) + ' D' + pupChip,
        font: { size: 14 }
      },
      yaxis: {
        title: 'MTF (modulus)',
        range: [0, 1],
        gridcolor: '#e4e7ec'
      },
      legend: { orientation: 'h', y: -0.22, x: 0.5, xanchor: 'center' },
      hovermode: 'x unified',
      plot_bgcolor: '#ffffff',
      paper_bgcolor: '#ffffff'
    };

    if (_state.scaleMode === 'cpmm') {
      layout.xaxis = { title: 'Spatial frequency (cycles/mm at retina)', range: x1Range, gridcolor: '#e4e7ec' };
    } else if (_state.scaleMode === 'cpdeg') {
      layout.xaxis = { title: 'Spatial frequency (cycles/deg, fEye=' + fEye.toFixed(1) + ' mm)', range: x2Range, gridcolor: '#e4e7ec' };
      // Re-map all x values to c/deg for cpdeg-only mode
    } else {
      // dual mode
      layout.xaxis  = {
        title: 'Spatial frequency (cycles/mm at retina)',
        range: x1Range,
        gridcolor: '#e4e7ec',
        side: 'bottom'
      };
      layout.xaxis2 = {
        title: 'Spatial frequency (cycles/deg, fEye=' + fEye.toFixed(1) + ' mm)',
        range: x2Range,
        overlaying: 'x',
        side: 'top',
        showgrid: false
      };
    }
    return layout;
  }


  function _xForCpmm(freqCpmm) {
    return (_state.scaleMode === 'cpdeg') ? cpmmToCpdeg(freqCpmm, _state.fEye_mm) : freqCpmm;
  }

  function _addVerticalMarker(layout, x, label, dash, opacity) {
    if (!Number.isFinite(+x)) return;
    if (!layout.shapes) layout.shapes = [];
    if (!layout.annotations) layout.annotations = [];
    var range = layout.xaxis && layout.xaxis.range ? layout.xaxis.range : [0, Infinity];
    if (x < range[0] || x > range[1]) return;
    layout.shapes.push({
      type: 'line', xref: 'x', yref: 'paper', x0: x, x1: x, y0: 0, y1: 1,
      line: { width: 1, dash: dash || 'dot', color: 'rgba(71,85,105,' + (opacity || 0.45) + ')' }
    });
    layout.annotations.push({
      x: x, y: 1.01, xref: 'x', yref: 'paper', text: label,
      showarrow: false, yanchor: 'bottom', font: { size: 10, color: '#475569' }, textangle: -90
    });
  }

  function _augmentLayoutWithMarkers(layout, metrics) {
    if (!layout || !_state.showClinicalMarkers) return layout;
    var fEye = _state.fEye_mm;
    // Snellen-orientation frequencies in cycles/degree. They are not used for
    // scoring; they are clinical landmarks on the x-axis.
    var snellen = [
      { cpd: 15, label: '20/40' },
      { cpd: 30, label: '20/20' },
      { cpd: 60, label: '20/10' }
    ];
    for (var i = 0; i < snellen.length; i++) {
      var xS = (_state.scaleMode === 'cpdeg') ? snellen[i].cpd : cpdegToCpmm(snellen[i].cpd, fEye);
      _addVerticalMarker(layout, xS, snellen[i].label, 'dot', 0.32);
    }
    if (metrics) {
      _addVerticalMarker(layout, _xForCpmm(metrics.f_radial_at_0p5), 'f@0.5', 'dash', 0.50);
      _addVerticalMarker(layout, _xForCpmm(metrics.f_radial_at_0p1), 'f@0.1', 'dash', 0.50);
      _addVerticalMarker(layout, _xForCpmm(metrics.f_radial_at_0p03), 'f@0.03', 'dashdot', 0.42);
    }
    return layout;
  }

  function _renderMetricsPanel(curve) {
    var plotDiv = document.getElementById('mtfVsFreqPlot');
    if (!plotDiv) return;
    var panel = document.getElementById('mtfVsFreqMetrics');
    if (!panel) {
      panel = document.createElement('div');
      panel.id = 'mtfVsFreqMetrics';
      plotDiv.parentNode && plotDiv.parentNode.insertBefore(panel, plotDiv.nextSibling);
    }
    if (!curve || !curve.sample || !curve.metrics) {
      panel.innerHTML = '';
      panel.style.display = 'none';
      return;
    }
    var m = curve.metrics;
    var aucLabel = 'AUC ' + fmtMetric(m.aucLowCpmm, 0) + '–' + fmtMetric(m.aucHighCpmm, 0) + ' c/mm';
    var cpdegHigh = cpmmToCpdeg(m.aucHighCpmm, _state.fEye_mm);
    var cutoff05 = m.f_radial_at_0p5;
    var cutoff10 = m.f_radial_at_0p1;
    var cutoff03 = m.f_radial_at_0p03;
    var chip = function (label, value, title) {
      return '<span title="' + escapeHtml(title || '') + '" style="display:inline-flex;gap:4px;align-items:baseline;padding:4px 8px;border-radius:999px;background:#f8fafc;border:1px solid #e2e8f0;color:#0f172a;font-size:0.78em;">'
        + '<b style="color:#334155;">' + escapeHtml(label) + '</b> '
        + '<span style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">' + escapeHtml(value) + '</span></span>';
    };
    var warn = '';
    if (Number.isFinite(m.freqMaxRequestedCpmm) && Number.isFinite(m.freqMaxUsedCpmm)
        && m.freqMaxUsedCpmm + 1e-6 < m.freqMaxRequestedCpmm) {
      warn = '<div style="margin-top:6px;color:#b45309;font-size:0.78em;">Requested frequency span was clipped to the FFT support: '
        + fmtMetric(m.freqMaxUsedCpmm, 1) + ' / ' + fmtMetric(m.freqMaxRequestedCpmm, 1) + ' c/mm.</div>';
    }
    // R71-2 — When we kept the previous chart because the new selection has
    // no cached PSF, show a discreet inline hint rather than the orange banner
    // that used to clobber the plot.
    var staleHint = '';
    if (curve && curve.diagnostic === 'no_cached_psf_stale') {
      staleHint = '<div style="margin-top:6px;color:#92400e;background:#fff7ed;border:1px solid #fed7aa;'
        + 'padding:6px 10px;border-radius:6px;font-size:0.78em;">'
        + 'Showing the last successful render. The current pupil/vergence selection has no cached PSF — '
        + 're-run the simulation with <b>Outputs to compute = Through-focus + MTF vs freq curves</b> to refresh.'
        + '</div>';
    }
    panel.style.display = '';
    panel.style.cssText = 'margin:8px 0 14px 0;padding:10px 12px;border:1px solid #e2e8f0;border-radius:8px;background:#fff;line-height:1.55;';
    panel.innerHTML = '<div style="font-weight:700;color:#0f3460;margin-bottom:6px;font-size:0.86em;">Through-frequency scalar metrics</div>'
      + '<div style="display:flex;flex-wrap:wrap;gap:6px;">'
      + chip(aucLabel + ' radial', fmtMetric(m.auc_radial, 3), 'Trapezoidal area under radial MTF, not normalized')
      + chip('mean radial', fmtMetric(m.mean_radial, 3), 'AUC divided by frequency span')
      + chip('MTF-area ratio vs DL', fmtMetric(m.mtfAreaRatioRadialDL, 3), 'Radial AUC divided by strict diffraction-limit AUC over the same band')
      + chip('f@0.5', fmtMetric(cutoff05, 1) + ' c/mm', 'Radial MTF half-modulation cutoff')
      + chip('f@0.1', fmtMetric(cutoff10, 1) + ' c/mm', 'Radial MTF 0.1 cutoff')
      + chip('f@0.03', fmtMetric(cutoff03, 1) + ' c/mm', 'Radial MTF noise-floor cutoff')
      + chip('AI@' + fmtMetric(m.astigProbeFreqCpmm, 0), fmtMetric(m.astigIndex, 3), '(sag − tan)/(sag + tan) at the probe frequency')
      + chip('meridian ratio', fmtMetric(m.meridianRatio, 2), 'Principal-meridian max/min ratio at detection probe')
      + chip('AUC high', fmtMetric(cpdegHigh, 1) + ' c/deg', 'Same upper AUC limit expressed in cycles/degree using chart fEye')
      + '</div>'
      + '<div style="margin-top:6px;color:#64748b;font-size:0.76em;">DL mode: strict flat wavefront without Stiles–Crawford apodization. If SCE is enabled in the eye simulation, the ratio vs DL is an upper-bound efficiency, not a same-apod ratio.</div>'
      + warn
      + staleHint;
  }

  // R158c — Persistent set of implant ids the user has turned OFF in the
  // multi-implant MTF view.  We never store the active set : if a fresh run
  // brings a new implant id, it defaults to ON.
  _state.mtfMultiDisabled = _state.mtfMultiDisabled || new Set();

  // R158d — Build the implant legend card that EXACTLY mimics the Through
  // Focus legend (cf. _buildCompactLegend in src/render/plots.js, l700+) :
  //   - Card with light grey background, 1 px border, rounded corners
  //   - "Implants:" title row in grey
  //   - One row per implant : flat 14×8 px coloured swatch + name in colour
  //   - Hover the swatch → 4-column colour palette via attachColorPickerHover
  //     (the global picker is shared with Through Focus, so changing a colour
  //     here propagates to TF, optotypes and the MTF curve hue at the next
  //     render).
  //   - Click anywhere on the row (except the swatch) → toggle on/off.
  //     Disabled rows fade to 0.35 opacity + name strikethrough.
  function _buildMtfImplantToggles(entries) {
    var bar = document.getElementById('mtfVsFreqImplantToggles');
    if (!bar) return false;
    if (!entries || entries.length <= 1) {
      bar.style.display = 'none';
      bar.innerHTML = '';
      return false;
    }
    bar.style.cssText = 'display:flex;flex-direction:column;'
      + 'background:#fafbfc;border:1px solid #e5e7eb;border-radius:5px;'
      + 'padding:5px 8px;font-size:0.78em;line-height:1.6;gap:0;min-width:180px;';
    bar.innerHTML =
      '<div style="margin-bottom:3px;"><span style="font-weight:700;color:#555;">Implants:</span></div>'
      + '<div id="_mtfvfLegImplantRows"></div>';
    var rowsHost = bar.querySelector('#_mtfvfLegImplantRows');
    entries.forEach(function (e) {
      var isDisabled = _state.mtfMultiDisabled.has(e.implantId);
      var row = document.createElement('div');
      row.style.cssText = 'white-space:nowrap;margin-left:4px;'
        + 'opacity:' + (isDisabled ? '0.35' : '1') + ';'
        + 'transition:opacity 0.15s;';
      var swatch = document.createElement('span');
      swatch.style.cssText = 'display:inline-block;width:14px;height:8px;'
        + 'background:' + (e.implantColor || '#888') + ';'
        + 'border-radius:2px;vertical-align:middle;margin-right:4px;';
      if (typeof attachColorPickerHover === 'function') {
        // Re-use the global TF colour picker. attachColorPickerHover wires
        // hover -> showImplantColorPicker -> changeImplantColor.  The latter
        // refreshes Through Focus by design ; we extend it below so the
        // MTF vs freq view repaints too.
        attachColorPickerHover(swatch, e.implantId, e.implantColor || '#888');
      }
      row.appendChild(swatch);
      var nameSpan = document.createElement('span');
      nameSpan.style.cssText = 'color:' + (e.implantColor || '#444')
        + ';font-weight:600;cursor:pointer;'
        + 'text-decoration:' + (isDisabled ? 'line-through' : 'none') + ';';
      nameSpan.textContent = e.implantName || ('Implant ' + e.implantId);
      nameSpan.title = isDisabled ? 'Click to enable' : 'Click to hide';
      nameSpan.addEventListener('click', function (ev) {
        ev.stopPropagation();
        if (_state.mtfMultiDisabled.has(e.implantId)) {
          _state.mtfMultiDisabled.delete(e.implantId);
        } else {
          _state.mtfMultiDisabled.add(e.implantId);
        }
        render();
      });
      row.appendChild(nameSpan);
      rowsHost.appendChild(row);
    });
    bar.style.display = 'flex';
    return true;
  }

  // R158b — Compact metrics table for the multi-implant radial-only view.
  // Each implant gets one row : name + 3 key scalars (mean radial MTF,
  // f@0.5, f@0.1 c/mm). Single-implant rich panel is unchanged.
  function _renderMultiImplantMetricsPanel(perImplant, cfg) {
    var plotDiv = document.getElementById('mtfVsFreqPlot');
    if (!plotDiv) return;
    var panel = document.getElementById('mtfVsFreqMetrics');
    if (!panel) {
      panel = document.createElement('div');
      panel.id = 'mtfVsFreqMetrics';
      plotDiv.parentNode && plotDiv.parentNode.insertBefore(panel, plotDiv.nextSibling);
    }
    var rows = '<tr><th style="text-align:left;padding:4px 8px;">Implant</th>'
      + '<th style="padding:4px 8px;">mean radial</th>'
      + '<th style="padding:4px 8px;">f@0.5 (c/mm)</th>'
      + '<th style="padding:4px 8px;">f@0.1 (c/mm)</th></tr>';
    var any = false;
    for (var i = 0; i < perImplant.length; i++) {
      var c = perImplant[i];
      if (!c || !c.sample) continue;
      any = true;
      var s = c.sample;
      // Compute mean radial + cutoffs locally (no dependency on metrics helper).
      var sumR = 0, nR = 0;
      for (var j = 0; j < s.radial.length; j++) {
        if (Number.isFinite(s.radial[j])) { sumR += s.radial[j]; nR++; }
      }
      var meanR = nR > 0 ? sumR / nR : NaN;
      function _cutoff(level) {
        for (var k = s.radial.length - 1; k >= 0; k--) {
          if (Number.isFinite(s.radial[k]) && s.radial[k] >= level) return s.freq[k];
        }
        return NaN;
      }
      var f05 = _cutoff(0.5), f01 = _cutoff(0.1);
      var swatch = c.entry.implantColor
        ? '<span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:' + c.entry.implantColor + ';margin-right:6px;"></span>'
        : '';
      function _fmt(v) { return Number.isFinite(v) ? (+v).toFixed(2) : '—'; }
      rows += '<tr>'
        + '<td style="padding:4px 8px;">' + swatch + escapeHtml(c.entry.implantName) + '</td>'
        + '<td style="padding:4px 8px;text-align:right;font-family:ui-monospace,monospace;">' + _fmt(meanR) + '</td>'
        + '<td style="padding:4px 8px;text-align:right;font-family:ui-monospace,monospace;">' + _fmt(f05) + '</td>'
        + '<td style="padding:4px 8px;text-align:right;font-family:ui-monospace,monospace;">' + _fmt(f01) + '</td>'
        + '</tr>';
    }
    if (!any) { panel.style.display = 'none'; panel.innerHTML = ''; return; }
    panel.style.display = '';
    panel.style.cssText = 'margin:8px 0 14px 0;padding:10px 12px;border:1px solid #e2e8f0;border-radius:8px;background:#fff;line-height:1.45;';
    panel.innerHTML = '<div style="font-weight:700;color:#0f3460;margin-bottom:6px;font-size:0.86em;">'
      + 'R158b · Per-implant radial MTF summary</div>'
      + '<table style="border-collapse:collapse;font-size:0.82em;width:100%;">' + rows + '</table>'
      + '<div style="margin-top:6px;color:#64748b;font-size:0.74em;">Diffraction limit, sag/tan/x/y and the rich metric chips are omitted in the multi-implant view; switch to a single-implant run for the full per-curve breakdown.</div>';
  }

  // R158b — Collect ALL implant results at the currently selected pupil.
  // In multi-implant compare mode, APP.appState.tf.results is an array with
  // one entry per (pupil, implant) couple.  The legacy _pickLatestResult()
  // returns a single entry indexed by _state.pupilIdx, which means in
  // multi-implant runs the MTF vs freq tab was painting the FIRST implant
  // only.  This helper returns every (implant, tfRow) pair available at the
  // selected pupil so _renderInto can stack one radial-MTF curve per implant.
  function _pickAllImplantResultsAtPupil(vergence_D) {
    var APPns = (typeof APP !== 'undefined') ? APP : (typeof window !== 'undefined' ? window.APP : null);
    if (!APPns || !APPns.appState || !APPns.appState.tf) return null;
    var tf = APPns.appState.tf;
    if (!tf.results || !tf.results.length) return null;
    var cfg = tf.cfg || {};

    // Find the pupil of the entry currently selected, then collect all
    // entries that share this pupil.
    var idx = _state.pupilIdx;
    if (!Number.isFinite(+idx) || idx < 0 || idx >= tf.results.length) idx = 0;
    var anchor = tf.results[idx];
    if (!anchor) return null;
    var targetPupil = Number.isFinite(+anchor.pupil) ? +anchor.pupil : null;
    _state.pupilSelected = targetPupil;

    var entries = [];
    for (var i = 0; i < tf.results.length; i++) {
      var r = tf.results[i];
      var sameP = (targetPupil == null) || (Math.abs((+r.pupil) - targetPupil) < 1e-6);
      if (!sameP) continue;
      // Pick the dominant correction-mode tfRows on this entry.
      var modes = [
        { key: 'optimToric', rows: r.optimToric && r.optimToric.tfRows },
        { key: 'toric',      rows: r.toric      && r.toric.tfRows      },
        { key: 'hoa',        rows: r.hoa        && r.hoa.tfRows        },
        { key: 'perfect',    rows: r.perfect    && r.perfect.tfRows    },
        { key: 'base',       rows: r.tfRows                            }
      ];
      var chosen = null;
      for (var m = 0; m < modes.length; m++) {
        if (modes[m].rows && modes[m].rows.length) { chosen = modes[m]; break; }
      }
      if (!chosen) continue;
      var rows = chosen.rows;
      // Find the row at the requested vergence.
      var bestIdx = 0, bestErr = Infinity;
      for (var k = 0; k < rows.length; k++) {
        var v = rows[k].vergence;
        if (!Number.isFinite(v)) continue;
        var err = Math.abs(v - vergence_D);
        if (err < bestErr) { bestErr = err; bestIdx = k; }
      }
      entries.push({
        implantId: r.implantId || ('implant_' + i),
        implantName: r.implantName || ('Implant ' + (i + 1)),
        implantColor: r.implantColor || null,
        res: r,
        tfRow: rows[bestIdx],
        mode: chosen.key,
        rowIdx: bestIdx,
        vergenceActual: rows[bestIdx].vergence,
        pupil: targetPupil
      });
    }
    return { entries: entries, cfg: cfg, pupil: targetPupil };
  }

  // R158b — Build the radial-MTF + DL curve for ONE implant entry.
  // This is a slim variant of _computeCurveAtVergence that takes a pre-picked
  // entry instead of looking one up by pupilIdx, so we can loop over implants.
  function _computeRadialCurveForEntry(entry, cfg) {
    if (!entry || !entry.tfRow) return null;
    var row = entry.tfRow;
    var fEye = (cfg && Number.isFinite(+cfg.fEye)) ? +cfg.fEye : _state.fEye_mm;
    if (!row.psf || !Number.isFinite(+row.dxRetMm) || !Number.isFinite(+row.m)) {
      return { entry: entry, sample: null, dl: null, diagnostic: 'no_cached_psf', fEye: fEye };
    }
    var psf = row.psf, m = +row.m, dx = +row.dxRetMm;
    var mtf = mtfFromPsf(psf, m, null);
    var freqMax = Number.isFinite(+cfg.mtfVsFreqMaxCpmm) ? +cfg.mtfVsFreqMaxCpmm : 100;
    if (cfg && Array.isArray(cfg.mtfFreqs) && cfg.mtfFreqs.length) {
      var fmax = 0;
      for (var i = 0; i < cfg.mtfFreqs.length; i++) {
        if (cfg.mtfFreqs[i] > fmax) fmax = cfg.mtfFreqs[i];
      }
      if (fmax > 0) freqMax = Math.max(freqMax, fmax);
    }
    var sample = sampleMTFcurve(mtf, m, dx, {
      nSamples: Number.isFinite(+cfg.mtfVsFreqSamples) ? +cfg.mtfVsFreqSamples : 96,
      freqMin: 0, freqMax: freqMax,
      nAngles: Number.isFinite(+cfg.mtfrAngles) ? +cfg.mtfrAngles : 64,
      probeFreq: Number.isFinite(+cfg.mtfProbeFreq) ? +cfg.mtfProbeFreq : 30,
      isotropyTol: Number.isFinite(+cfg.mtfIsotropyTol) ? +cfg.mtfIsotropyTol : 1.05,
      lowSignal: Number.isFinite(+cfg.mtfLowSignal) ? +cfg.mtfLowSignal : 0.03
    });
    return { entry: entry, sample: sample, fEye: fEye, dx: dx, m: m };
  }

  function _renderInto(divId) {
    var plotDiv = document.getElementById(divId);
    if (!plotDiv) return;
    var placeholder = document.getElementById('mtfVsFreqPlaceholder');

    // R158b — When the latest run includes a multi-implant comparison
    // (tf.implantCompare === true) and the pupil has more than one implant
    // result, paint the radial MTF for EVERY implant instead of just the
    // first.  Single-implant runs fall through to the historical single-curve
    // render path below to preserve the rich sag/tan/x/y/DL display.
    var APPns = (typeof APP !== 'undefined') ? APP : (typeof window !== 'undefined' ? window.APP : null);
    var tfStore = APPns && APPns.appState && APPns.appState.tf;
    var isMultiImplant = !!(tfStore && tfStore.implantCompare);

    if (isMultiImplant) {
      var bucket = _pickAllImplantResultsAtPupil(_state.vergence_D);
      if (bucket && bucket.entries && bucket.entries.length > 1) {
        // R158c — render the implant toggle bar and filter out disabled ones.
        _buildMtfImplantToggles(bucket.entries);
        var visibleEntries = bucket.entries.filter(function (e) {
          return !_state.mtfMultiDisabled.has(e.implantId);
        });
        var perImplant = [];
        for (var i = 0; i < visibleEntries.length; i++) {
          perImplant.push(_computeRadialCurveForEntry(visibleEntries[i], bucket.cfg));
        }
        // If at least one implant has a cached PSF, render the multi-curve view.
        var anyOk = perImplant.some(function (c) { return c && c.sample; });
        if (anyOk) {
          if (placeholder) placeholder.style.display = 'none';
          var traces = [];
          var freqMaxCpmm = 0;
          for (var j = 0; j < perImplant.length; j++) {
            var c = perImplant[j];
            if (!c || !c.sample) continue;
            var s = c.sample;
            var fLast = s.freq[s.freq.length - 1];
            if (fLast > freqMaxCpmm) freqMaxCpmm = fLast;
            var xVals = s.freq;
            if (_state.scaleMode === 'cpdeg') {
              var k = cpmmPerCpdeg(c.fEye || _state.fEye_mm);
              xVals = s.freq.map(function (f) { return f * k; });
            }
            traces.push({
              type: 'scatter', mode: 'lines',
              x: xVals, y: s.radial,
              name: c.entry.implantName + ' · radial',
              line: { color: c.entry.implantColor || undefined, width: 2.4 },
              hovertemplate: '<b>' + c.entry.implantName + '</b><br>'
                + 'freq=%{x:.1f}<br>MTF=%{y:.3f}<extra></extra>'
            });
          }
          // Keep the first valid curve's sample/dl in lastSample so CSV export
          // still works (exports the focused implant — radial only).
          var first = perImplant.find(function (c) { return c && c.sample; });
          if (first) {
            _state.lastSample = first.sample;
            _state.lastDL = null; // multi-implant view does not paint a single DL
            _state.lastMetrics = null;
            _state.lastCurveMeta = {
              vergenceActual: first.entry.vergenceActual,
              requestedVergence: _state.vergence_D,
              mode: 'multi_implant_radial_only',
              pupil: bucket.pupil,
              dlMode: 'omitted_in_multi_implant_view'
            };
          }
          var layoutM = _buildLayout({ freq: traces[0] ? traces[0].x : [0, freqMaxCpmm] }, freqMaxCpmm);
          if (layoutM && layoutM.title && layoutM.title.text) {
            layoutM.title.text = 'MTF vs frequency · ' + bucket.entries.length + ' implants · pupil = '
              + (Number.isFinite(bucket.pupil) ? bucket.pupil.toFixed(2) : '?') + ' mm';
          }
          if (typeof Plotly !== 'undefined') {
            Plotly.react(plotDiv, traces, layoutM, { responsive: true, displaylogo: false });
          }
          // R163 — Hide the single-implant banner in multi-implant mode :
          // the implant toggle bar already conveys identity per row.
          try {
            var soloBanner = document.getElementById('mtfVsFreqSingleImplantBanner');
            if (soloBanner) soloBanner.style.display = 'none';
          } catch (_) {}
          // Metrics panel: list per-implant scalars in a compact table.
          _renderMultiImplantMetricsPanel(perImplant, bucket.cfg);
          return;
        }
      }
    }

    var curve = _computeCurveAtVergence(_state.vergence_D);
    if (!curve || (!curve.sample && curve.diagnostic !== 'no_cached_psf')) {
      // No simulation
      plotDiv.innerHTML = '';
      if (placeholder) placeholder.style.display = '';
      _renderMetricsPanel(null);
      return;
    }
    if (curve.diagnostic === 'no_cached_psf') {
      // R69 — We have a sim but PSFs were not cached (cfg.cacheTfPsfs false).
      // R71-2 — If a previous successful render is still in _state.lastSample,
      // we keep that chart on screen instead of replacing it with the orange
      // banner. The user already saw curves once; clobbering them with the
      // warning every time a re-render is triggered would lose context. The
      // metrics panel surfaces a small "stale data" hint instead.
      if (_state.lastSample) {
        if (placeholder) placeholder.style.display = 'none';
        // Don't touch plotDiv — the previous Plotly chart stays visible.
        _renderMetricsPanel({
          sample: _state.lastSample,
          dl:     _state.lastDL,
          metrics: _state.lastMetrics,
          vergenceActual: _state.lastCurveMeta && _state.lastCurveMeta.vergenceActual,
          mode:   _state.lastCurveMeta && _state.lastCurveMeta.mode,
          pupil:  _state.lastCurveMeta && _state.lastCurveMeta.pupil,
          dlMode: _state.lastCurveMeta && _state.lastCurveMeta.dlMode,
          diagnostic: 'no_cached_psf_stale' // hint for the metrics panel
        });
        return;
      }
      // First-time entry into this tab with no cached PSFs : explicit guidance.
      plotDiv.innerHTML = '<div style="padding:18px; color:#b45309; font-size:0.9em; line-height:1.6; background:#fff7ed; border:1px solid #fed7aa; border-radius:6px;">'
        + '<b>MTF vs frequency curves need the cached PSF of the last simulation.</b><br>'
        + 'To enable, set <b>Settings → Outputs to compute</b> to '
        + '<b>"Through-focus + MTF vs freq curves"</b> (or "All outputs"), then re-run the simulation.'
        + '<br><span style="font-size:0.85em; color:#92400e;">Cache cost ≈ 60–240 MB RAM depending on the simulation grid (m) and number of vergences.</span>'
        + '</div>';
      if (placeholder) placeholder.style.display = 'none';
      _renderMetricsPanel(null);
      return;
    }
    if (placeholder) placeholder.style.display = 'none';

    _state.lastSample = curve.sample;
    _state.lastDL     = curve.dl;
    _state.lastMetrics = curve.metrics || null;
    _state.lastCurveMeta = {
      vergenceActual: curve.vergenceActual,
      requestedVergence: _state.vergence_D,
      mode: curve.mode,
      pupil: curve.pupil,
      dlMode: curve.dlMode || (curve.dl && curve.dl._meta && curve.dl._meta.mode) || 'strict_unapodized'
    };

    // R70a — capture c/mm freqMax BEFORE the remap, so the layout knows the
    // true freq extent regardless of the active scale mode.
    var freqMaxCpmm = (curve.sample && curve.sample.freq && curve.sample.freq.length)
      ? curve.sample.freq[curve.sample.freq.length - 1]
      : 100;

    // For cpdeg-only mode we must remap x to c/deg
    var sampleForPlot = curve.sample;
    var dlForPlot = curve.dl;
    if (_state.scaleMode === 'cpdeg' && sampleForPlot) {
      var k = cpmmPerCpdeg(_state.fEye_mm);
      var remap = function(arr) {
        var out = new Array(arr.length);
        for (var i = 0; i < arr.length; i++) out[i] = arr[i] * k;
        return out;
      };
      sampleForPlot = {
        freq: remap(curve.sample.freq),
        radial: curve.sample.radial, sag: curve.sample.sag, tan: curve.sample.tan,
        x: curve.sample.x, y: curve.sample.y,
        meridianTangentialDeg: curve.sample.meridianTangentialDeg,
        meridianSagittalDeg: curve.sample.meridianSagittalDeg,
        meridianRatio: curve.sample.meridianRatio,
        meridianIsotropic: curve.sample.meridianIsotropic
      };
      if (curve.dl) {
        dlForPlot = { freq: remap(curve.dl.freq), dl: curve.dl.dl };
      }
    }

    var traces = _buildTraces(sampleForPlot, dlForPlot);
    var layout = _buildLayout(sampleForPlot, freqMaxCpmm);
    layout = _augmentLayoutWithMarkers(layout, curve.metrics);
    // R163 — In single-implant mode, surface the implant name in the Plotly
    // title so the chart and any export carry the implant identity.
    if (curve && curve.implantName && layout && layout.title) {
      var oldTitle = (typeof layout.title === 'object' && layout.title.text)
        ? layout.title.text : (typeof layout.title === 'string' ? layout.title : '');
      var pupTxt = Number.isFinite(+curve.pupil) ? ' · pupil ' + (+curve.pupil).toFixed(2) + ' mm' : '';
      var newTitle = curve.implantName + pupTxt + (oldTitle ? '  ·  ' + oldTitle : '');
      if (typeof layout.title === 'object') layout.title.text = newTitle;
      else layout.title = newTitle;
    }

    if (typeof Plotly !== 'undefined') {
      Plotly.react(plotDiv, traces, layout, { responsive: true, displaylogo: false });
    }
    // R163 — Above-chart banner with implant chip (colored dot + name).  Only
    // visible when an implant is loaded ; multi-implant mode already has its
    // own toggle bar so we hide the banner there.
    try {
      var banner = document.getElementById('mtfVsFreqSingleImplantBanner');
      if (!banner) {
        banner = document.createElement('div');
        banner.id = 'mtfVsFreqSingleImplantBanner';
        banner.style.cssText = 'margin:0 0 8px 0;padding:6px 10px;background:#f8fafc;'
          + 'border:1px solid #e2e8f0;border-radius:6px;font-size:0.85em;'
          + 'color:#0f3460;display:none;align-items:center;gap:8px;font-weight:600;';
        if (plotDiv.parentNode) {
          plotDiv.parentNode.insertBefore(banner, plotDiv);
        }
      }
      if (curve && curve.implantName) {
        var color = curve.implantColor || '#0f3460';
        banner.style.display = 'flex';
        banner.innerHTML = '<span style="display:inline-block;width:12px;height:12px;'
          + 'border-radius:50%;background:' + color + ';"></span>'
          + '<span>Implant : <b>' + escapeHtml(curve.implantName) + '</b></span>'
          + (Number.isFinite(+curve.pupil)
              ? '<span style="color:#64748b;font-weight:500;font-size:0.92em;">'
                + ' · pupil ' + (+curve.pupil).toFixed(2) + ' mm</span>'
              : '');
      } else {
        banner.style.display = 'none';
      }
    } catch (_) {}
    _renderMetricsPanel(curve);
  }

  // ── Public API ──

  function render() {
    _renderInto('mtfVsFreqPlot');
  }

  function recomputeAtVergence(verg_D) {
    if (Number.isFinite(+verg_D)) _state.vergence_D = +verg_D;
    render();
  }

  // rAF-throttled slider input handler — keeps the UI smooth during drag.
  function handleSliderInput(rawValue) {
    var v = parseFloat(rawValue);
    if (!Number.isFinite(v)) return;
    _state.vergence_D = v;
    var chip = document.getElementById('mtfVsFreqVergChip');
    if (chip) chip.textContent = v.toFixed(2) + ' D';
    if (_state.rafPending) return;
    _state.rafPending = true;
    requestAnimationFrame(function () {
      _state.rafPending = false;
      render();
    });
  }

  // CSV download with curve samples + R71 scalar metrics.
  function exportCSV() {
    if (!_state.lastSample) {
      alert('Run a simulation first, then open the MTF vs freq tab.');
      return;
    }
    var s = _state.lastSample;
    var dl = _state.lastDL;
    var m = _state.lastMetrics;
    var meta = _state.lastCurveMeta || {};
    var rows = [];
    rows.push('# AIOLSci — MTF vs frequency (R71)');
    rows.push('# requested_vergence_D=' + _state.vergence_D.toFixed(3));
    rows.push('# actual_vergence_D=' + (Number.isFinite(+meta.vergenceActual) ? (+meta.vergenceActual).toFixed(3) : ''));
    rows.push('# mode=' + (meta.mode || ''));
    rows.push('# pupil_mm=' + (Number.isFinite(+meta.pupil) ? (+meta.pupil).toFixed(3) : ''));
    rows.push('# fEye_mm=' + _state.fEye_mm.toFixed(3));
    rows.push('# mm_per_degree=' + retinalMmPerDegLocal(_state.fEye_mm).toFixed(6));
    rows.push('# dl_mode=' + (meta.dlMode || 'strict_unapodized'));
    if (m) {
      rows.push('# auc_low_cpmm=' + fmtMetric(m.aucLowCpmm, 6));
      rows.push('# auc_high_cpmm=' + fmtMetric(m.aucHighCpmm, 6));
      rows.push('# auc_radial=' + fmtMetric(m.auc_radial, 8));
      rows.push('# auc_dl=' + fmtMetric(m.auc_dl, 8));
      rows.push('# mtf_area_ratio_radial_dl=' + fmtMetric(m.mtfAreaRatioRadialDL, 8));
      rows.push('# cutoff_radial_mtf_0p5_cpmm=' + fmtMetric(m.f_radial_at_0p5, 8));
      rows.push('# cutoff_radial_mtf_0p1_cpmm=' + fmtMetric(m.f_radial_at_0p1, 8));
      rows.push('# cutoff_radial_mtf_0p03_cpmm=' + fmtMetric(m.f_radial_at_0p03, 8));
      rows.push('# astig_probe_cpmm=' + fmtMetric(m.astigProbeFreqCpmm, 8));
      rows.push('# astig_index_sag_minus_tan_over_sum=' + fmtMetric(m.astigIndex, 8));
      rows.push('# mtf_meridian_tan_deg=' + fmtMetric(m.meridianTangentialDeg, 8));
      rows.push('# mtf_meridian_sag_deg=' + fmtMetric(m.meridianSagittalDeg, 8));
      rows.push('# nyquist_cpmm=' + fmtMetric(m.nyquistCpmm, 8));
    }
    rows.push('freq_cpmm,freq_cpdeg,radial,sag,tan,x,y,DL,eye_over_DL');
    var n = s.freq.length;
    for (var i = 0; i < n; i++) {
      var dlv = (dl && Number.isFinite(dl.dl[i])) ? dl.dl[i] : NaN;
      var ratio = (Number.isFinite(s.radial[i]) && Number.isFinite(dlv) && dlv > 1e-12) ? (s.radial[i] / dlv) : NaN;
      var line = [
        s.freq[i].toFixed(4),
        cpmmToCpdeg(s.freq[i], _state.fEye_mm).toFixed(4),
        Number.isFinite(s.radial[i]) ? s.radial[i].toFixed(6) : '',
        Number.isFinite(s.sag[i])    ? s.sag[i].toFixed(6)    : '',
        Number.isFinite(s.tan[i])    ? s.tan[i].toFixed(6)    : '',
        Number.isFinite(s.x[i])      ? s.x[i].toFixed(6)      : '',
        Number.isFinite(s.y[i])      ? s.y[i].toFixed(6)      : '',
        Number.isFinite(dlv)         ? dlv.toFixed(6)         : '',
        Number.isFinite(ratio)       ? ratio.toFixed(6)       : ''
      ].join(',');
      rows.push(line);
    }
    var stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    var csv = rows.join('\n') + '\n';
    var blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'mtf_vs_freq_R71_' + stamp + '.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  // R70b / R177 — refresh the pupil selector based on the current tf.results.
  //
  // R177 fix : tf.results is a flat list of (implant × pupil) entries, so
  // multiple entries share the same pupil value when multi-implant compare
  // is active.  The previous build emitted ONE button per entry, which
  // produced visible duplicates like  2.00 / 3.00 / 4.00 / 4.50 / 5.00 ×
  // (number of implants).  We now deduplicate by pupil value before
  // building the buttons.  We also add a prev / next toggle pair (◀ / ▶)
  // so the clinician can cycle through pupils with one click, similar to
  // the vergence prev / next controls.
  function _refreshPupilSelector() {
    var bar = document.getElementById('mtfVsFreqPupilButtons');
    if (!bar) return;
    var APPns = (typeof APP !== 'undefined') ? APP : (typeof window !== 'undefined' ? window.APP : null);
    var tf = APPns && APPns.appState && APPns.appState.tf;
    var results = (tf && tf.results) ? tf.results : [];

    // Build the deduplicated sorted list of pupil diameters.
    var seen = Object.create(null);
    var uniquePupils = [];
    for (var ri = 0; ri < results.length; ri++) {
      var pv = +results[ri].pupil;
      if (!Number.isFinite(pv)) continue;
      var key = pv.toFixed(3);
      if (seen[key]) continue;
      seen[key] = true;
      uniquePupils.push(pv);
    }
    uniquePupils.sort(function (a, b) { return a - b; });

    // Clamp pupilIdx to the available range (re-mapped onto results[]).
    if (!Number.isFinite(+_state.pupilIdx) || _state.pupilIdx < 0 || _state.pupilIdx >= results.length) {
      _state.pupilIdx = 0;
    }

    bar.innerHTML = '';
    if (uniquePupils.length <= 1) {
      var chip = document.createElement('span');
      chip.style.cssText = 'font-size:0.78em; color:#64748b;';
      chip.textContent = uniquePupils.length === 1 ? uniquePupils[0].toFixed(2) + ' mm' : '—';
      bar.appendChild(chip);
      return;
    }

    // Resolve the index in uniquePupils that matches the currently selected
    // pupil so the active class lands on the right button.
    var currentPupil = results[_state.pupilIdx] && Number.isFinite(+results[_state.pupilIdx].pupil)
      ? +results[_state.pupilIdx].pupil : uniquePupils[0];
    var currentUniqueIdx = uniquePupils.indexOf(currentPupil);
    if (currentUniqueIdx < 0) {
      // Fallback to the nearest unique pupil.
      var bestErr = Infinity;
      currentUniqueIdx = 0;
      for (var u0 = 0; u0 < uniquePupils.length; u0++) {
        var er = Math.abs(uniquePupils[u0] - currentPupil);
        if (er < bestErr) { bestErr = er; currentUniqueIdx = u0; }
      }
    }

    // Prev (◀) toggle
    var prev = document.createElement('button');
    prev.className = 'tf-btn mtfvf-pupil-cycle';
    prev.setAttribute('data-cycle', 'prev');
    prev.textContent = '◀';
    prev.title = 'Previous pupil';
    prev.style.cssText = 'min-width:28px; padding:2px 6px;';
    bar.appendChild(prev);

    // One button per UNIQUE pupil value.
    for (var u = 0; u < uniquePupils.length; u++) {
      var pp = uniquePupils[u];
      var btn = document.createElement('button');
      btn.className = 'tf-btn mtfvf-pupil' + (u === currentUniqueIdx ? ' active' : '');
      btn.setAttribute('data-pupil-mm', pp.toFixed(3));
      btn.textContent = pp.toFixed(2) + ' mm';
      btn.title = 'Use the simulation result for pupil ' + pp.toFixed(2) + ' mm';
      bar.appendChild(btn);
    }

    // Next (▶) toggle
    var next = document.createElement('button');
    next.className = 'tf-btn mtfvf-pupil-cycle';
    next.setAttribute('data-cycle', 'next');
    next.textContent = '▶';
    next.title = 'Next pupil';
    next.style.cssText = 'min-width:28px; padding:2px 6px;';
    bar.appendChild(next);
  }

  // R177 — helper used by both direct click and ◀ / ▶ cycle : given a
  // pupil value, find the first tf.results entry whose .pupil matches
  // and stamp its index on _state.pupilIdx.  Multi-implant compare
  // downstream rebuilds the per-implant entry list from this anchor.
  function _r177SetPupilByValue(pupilMm) {
    var APPns = (typeof APP !== 'undefined') ? APP : (typeof window !== 'undefined' ? window.APP : null);
    var tf = APPns && APPns.appState && APPns.appState.tf;
    var results = (tf && tf.results) ? tf.results : [];
    if (!results.length || !Number.isFinite(pupilMm)) return;
    var bestIdx = 0, bestErr = Infinity;
    for (var i = 0; i < results.length; i++) {
      var err = Math.abs((+results[i].pupil) - pupilMm);
      if (err < bestErr) { bestErr = err; bestIdx = i; }
    }
    _state.pupilIdx = bestIdx;
    _state.pupilSelected = pupilMm;
  }

  function _r177CyclePupil(direction) {
    var APPns = (typeof APP !== 'undefined') ? APP : (typeof window !== 'undefined' ? window.APP : null);
    var tf = APPns && APPns.appState && APPns.appState.tf;
    var results = (tf && tf.results) ? tf.results : [];
    var seen = Object.create(null);
    var uniquePupils = [];
    for (var ri = 0; ri < results.length; ri++) {
      var pv = +results[ri].pupil;
      if (!Number.isFinite(pv)) continue;
      var key = pv.toFixed(3);
      if (seen[key]) continue;
      seen[key] = true;
      uniquePupils.push(pv);
    }
    uniquePupils.sort(function (a, b) { return a - b; });
    if (uniquePupils.length < 2) return;
    var currentPupil = results[_state.pupilIdx] && Number.isFinite(+results[_state.pupilIdx].pupil)
      ? +results[_state.pupilIdx].pupil : uniquePupils[0];
    var idx = uniquePupils.indexOf(currentPupil);
    if (idx < 0) idx = 0;
    idx = (direction === 'next')
      ? (idx + 1) % uniquePupils.length
      : (idx - 1 + uniquePupils.length) % uniquePupils.length;
    _r177SetPupilByValue(uniquePupils[idx]);
  }

  // ── Wire-up on first tab activation ──
  function _wireToolbar() {
    if (_state.initialized) return;
    _state.initialized = true;

    // Curve toggles
    document.querySelectorAll('.mtfvf-curve').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var key = btn.getAttribute('data-curve');
        if (!key) return;
        var isActive = btn.classList.toggle('active');
        _state.activeCurves[key] = isActive;
        render();
      });
    });

    // Scale switcher
    document.querySelectorAll('.mtfvf-scale').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var s = btn.getAttribute('data-scale');
        if (!s) return;
        document.querySelectorAll('.mtfvf-scale').forEach(function (b) {
          b.classList.toggle('active', b === btn);
        });
        _state.scaleMode = s;
        render();
      });
    });

    // Slider
    var slider = document.getElementById('mtfVsFreqVergSlider');
    if (slider) {
      slider.addEventListener('input', function () { handleSliderInput(slider.value); });
    }

    // Reset to 0 D button
    var zeroBtn = document.getElementById('mtfVsFreqVergZero');
    if (zeroBtn) {
      zeroBtn.addEventListener('click', function () {
        if (slider) slider.value = '0';
        handleSliderInput(0);
      });
    }

    // CSV export
    var csvBtn = document.getElementById('mtfVsFreqExportCSV');
    if (csvBtn) csvBtn.addEventListener('click', exportCSV);

    // R70b / R177 — pupil selector (event delegation so we don't need to
    // re-wire when _refreshPupilSelector rebuilds the buttons).  R177
    // adds : (a) data-pupil-mm key instead of data-pupil-idx, since the
    // toolbar now lists DEDUPLICATED pupil values, and (b) ◀ / ▶ cycle
    // buttons that walk through unique pupils.
    var pupBar = document.getElementById('mtfVsFreqPupilButtons');
    if (pupBar) {
      pupBar.addEventListener('click', function (e) {
        var t = e.target && e.target.closest && e.target.closest('button');
        if (!t) return;
        if (t.classList.contains('mtfvf-pupil-cycle')) {
          _r177CyclePupil(t.getAttribute('data-cycle'));
          _refreshPupilSelector();
          render();
          return;
        }
        if (t.classList.contains('mtfvf-pupil')) {
          var pMm = parseFloat(t.getAttribute('data-pupil-mm'));
          if (!Number.isFinite(pMm)) return;
          _r177SetPupilByValue(pMm);
          pupBar.querySelectorAll('.mtfvf-pupil').forEach(function (b) {
            b.classList.toggle('active', b === t);
          });
          render();
        }
      });
    }
  }

  // Activation hook : listen on the global tab bar — when the user clicks
  // the "MTF vs freq" tab, wire toolbar (once) and render.
  function _onTabActivated() {
    var toolbar = document.getElementById('mtfVsFreqToolbar');
    if (toolbar) toolbar.style.display = '';
    _wireToolbar();
    _refreshPupilSelector(); // R70b — populate buttons from tf.results
    render();
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', function () {
      var bar = document.getElementById('tabBar');
      if (!bar) return;
      bar.addEventListener('click', function (e) {
        var tab = e.target && e.target.closest && e.target.closest('.tab');
        if (!tab) return;
        if (tab.dataset && tab.dataset.tab === 'tabMTFvsFreq') {
          // Defer one frame so .tab-content.active is set before we render.
          requestAnimationFrame(_onTabActivated);
        }
      });
    });
  }

  // Expose the public API
  if (typeof window !== 'undefined') {
    window.mtfVsFreqTab = {
      render: render,
      recomputeAtVergence: recomputeAtVergence,
      handleSliderInput: handleSliderInput,
      exportCSV: exportCSV,
      refreshPupilSelector: _refreshPupilSelector, // R70b
      getLastMetrics: function(){ return _state.lastMetrics; },
      _state: _state
    };
  }
})();
