// src/analysis/zemaxComparison.js
// R67 — audit helpers for reproducible AIOLsci ↔ Zemax/OpticStudio comparison.
// Pure helpers: no DOM dependency. Load after psfMtf.js/simulation.js when used in browser.
(function (root) {
  'use strict';

  function _finite(v) { return Number.isFinite(+v) ? +v : NaN; }
  function _csvCell(v) {
    if (v == null) return '';
    if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
    var s = String(v);
    if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }
  function _join(row) { return row.map(_csvCell).join(','); }

  function retinalMmPerDegreeLocal(fEyeMm) {
    var f = _finite(fEyeMm);
    if (!(f > 0)) f = 17.0;
    return f * Math.tan(Math.PI / 180);
  }

  function freqCpmmToCyclesPerDegree(freqCpmm, fEyeMm) {
    return _finite(freqCpmm) * retinalMmPerDegreeLocal(fEyeMm);
  }

  // 30 cycles/degree is the conventional 20/20 reference for a high-contrast
  // grating/letter-stroke equivalent. This is an approximate interpretability
  // helper, not a replacement for the EHONC/R-score pipeline.
  function cyclesPerDegreeToSnellenDenominator(cpd) {
    cpd = _finite(cpd);
    return (cpd > 0) ? 20 * (30 / cpd) : NaN;
  }

  function describeFrequency(freqCpmm, fEyeMm) {
    var cpd = freqCpmmToCyclesPerDegree(freqCpmm, fEyeMm);
    var den = cyclesPerDegreeToSnellenDenominator(cpd);
    return {
      freq_cpmm_retina: _finite(freqCpmm),
      fEye_mm: _finite(fEyeMm),
      retinal_mm_per_degree: retinalMmPerDegreeLocal(fEyeMm),
      cycles_per_degree: cpd,
      approximate_snellen: Number.isFinite(den) ? ('20/' + den.toFixed(0)) : ''
    };
  }

  function _rowField(row, key) {
    return row && Object.prototype.hasOwnProperty.call(row, key) ? row[key] : NaN;
  }

  function buildZemaxThroughFocusCSV(tfRows, cfg, meta) {
    cfg = cfg || {};
    meta = meta || {};
    var freqs = Array.isArray(cfg.mtfFreqs) && cfg.mtfFreqs.length ? cfg.mtfFreqs.slice(0, 3) : [20, 50, 100];
    while (freqs.length < 3) freqs.push(NaN);
    var fEye = _finite(cfg.fEye || meta.fEye_mm || 17.0);
    var header = [
      'vergence_D',
      'strehl', 'mtfa', 'ee20',
      'mtf_axis_mode', 'mtf_freq_unit',
      'mtf_tan_deg', 'mtf_sag_deg', 'mtf_meridian_ratio',
      'mtf' + freqs[0] + '_selected', 'mtf' + freqs[0] + '_x', 'mtf' + freqs[0] + '_y', 'mtf' + freqs[0] + '_sag', 'mtf' + freqs[0] + '_tan', 'mtf' + freqs[0] + '_radial',
      'mtf' + freqs[1] + '_selected', 'mtf' + freqs[1] + '_x', 'mtf' + freqs[1] + '_y', 'mtf' + freqs[1] + '_sag', 'mtf' + freqs[1] + '_tan', 'mtf' + freqs[1] + '_radial',
      'mtf' + freqs[2] + '_selected', 'mtf' + freqs[2] + '_x', 'mtf' + freqs[2] + '_y', 'mtf' + freqs[2] + '_sag', 'mtf' + freqs[2] + '_tan', 'mtf' + freqs[2] + '_radial',
      'dxRetMm', 'gridN', 'padFactor', 'wavelength_nm', 'nAq', 'fEye_mm',
      'propagation_method', 'propagation_distance_mm', 'propagation_distance_source',
      'zemax_note'
    ];
    var lines = [];
    lines.push('# AIOLsci R67 Zemax/OpticStudio MTF audit export');
    lines.push('# Units: MTF frequencies are cycles/mm at retina/image plane. For Zemax, compare mtf*_sag to MTFS and mtf*_tan to MTFT only after matching pupil, wavelength, field, focus convention, sampling, propagation plane and coordinate signs.');
    var f50 = describeFrequency(50, fEye);
    lines.push('# 50 cy/mm example: ' + f50.cycles_per_degree.toFixed(3) + ' cycles/deg at fEye=' + fEye.toFixed(3) + ' mm, approx ' + f50.approximate_snellen + ' high-contrast equivalent.');
    lines.push(_join(header));
    (tfRows || []).forEach(function (row) {
      var vals = [
        _rowField(row, 'vergence'),
        _rowField(row, 'strehl'), _rowField(row, 'mtfa'), _rowField(row, 'ee20'),
        row.mtfAxisMode || meta.mtfAxisMode || '', row.mtfFreqUnit || 'cycles_per_mm_retina',
        _rowField(row, 'mtfMeridianTangentialDeg'), _rowField(row, 'mtfMeridianSagittalDeg'), _rowField(row, 'mtfMeridianRatio')
      ];
      freqs.forEach(function (f) {
        vals.push(
          _rowField(row, 'mtf' + f),
          _rowField(row, 'mtf' + f + '_x'),
          _rowField(row, 'mtf' + f + '_y'),
          _rowField(row, 'mtf' + f + '_sag'),
          _rowField(row, 'mtf' + f + '_tan'),
          _rowField(row, 'mtf' + f + '_radial')
        );
      });
      vals.push(
        _rowField(row, 'dxRetMm'),
        cfg.gridN || meta.gridN || '',
        cfg.padFactor || meta.padFactor || '',
        cfg.wavelength || meta.wavelength_nm || '',
        cfg.nAq || cfg.n_aq || meta.nAq || '',
        fEye,
        (meta.zernikeProp && meta.zernikeProp.method) || meta.propagation_method || '',
        (meta.zernikeProp && meta.zernikeProp.propagationDistance_mm) || meta.propagation_distance_mm || '',
        (meta.zernikeProp && meta.zernikeProp.propagationDistanceSource) || meta.propagation_distance_source || '',
        'Do not compare radial-average chart to Zemax MTFS/MTFT; use explicit sag/tan columns.'
      );
      lines.push(_join(vals));
    });
    return lines.join('\n');
  }

  root.zemaxComparison = {
    retinalMmPerDegree: retinalMmPerDegreeLocal,
    freqCpmmToCyclesPerDegree: freqCpmmToCyclesPerDegree,
    cyclesPerDegreeToSnellenDenominator: cyclesPerDegreeToSnellenDenominator,
    describeFrequency: describeFrequency,
    buildZemaxThroughFocusCSV: buildZemaxThroughFocusCSV
  };
})(typeof window !== 'undefined' ? window : globalThis);
