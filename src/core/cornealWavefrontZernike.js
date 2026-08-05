// src/core/cornealWavefrontZernike.js
//
// R113 — Total corneal wavefront Zernike fit in the corneal plane.
// This module is intentionally cornea-plane only: it reconstructs the current
// corneal OPD/OPL with getCurrentCorneaResult(grid, cfg), then fits OSA/ANSI
// Zernike coefficients on that OPD.  It never propagates the cornea to the
// IOL plane and never adds an IOL OPD.
//
// Public API:
//   computeTotalCornealWavefrontZernike({ diameterMm, maxOrder, cfg, gridN })
//   buildTotalCornealWavefrontZernikeCSV(fit)
//   downloadTotalCornealWavefrontZernikeCSV(fit)

(function(root) {
  'use strict';

  function _tcwzFinite(v) { return Number.isFinite(Number(v)); }

  function _tcwzClamp(v, lo, hi, fallback) {
    v = Number(v);
    if (!Number.isFinite(v)) v = fallback;
    return Math.max(lo, Math.min(hi, v));
  }

  function _tcwzRoundOrder(v) {
    v = Math.round(Number(v));
    if (!Number.isFinite(v)) v = 10;
    return Math.max(0, Math.min(10, v));
  }

  function _tcwzReadInputNumber(id, fallback) {
    try {
      var el = root.document && root.document.getElementById(id);
      if (!el) return fallback;
      var v = Number(el.value);
      return Number.isFinite(v) ? v : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function _tcwzDefaultCfg() {
    return {
      nAir: 1.0,
      nCornea: 1.376,
      nAq: 1.336,
      gridN: 256,
      // R115 — default for Zernike reporting is the clinically comparable
      // emergent corneal wavefront referenced to a paraxial-focus sphere.
      // The older 'raytrace' mode reports OPL to a flat downstream plane and
      // overstates Z(4,0) for clinical corneal-SA reporting.
      corneaModel: 'raytrace-wavefront',
      apexPupilOffsetMm: { dx: 0, dy: 0 }
    };
  }

  function _tcwzResolveCfg(opts) {
    opts = opts || {};
    var cfg = _tcwzDefaultCfg();

    if (opts.cfg && typeof opts.cfg === 'object') {
      Object.assign(cfg, opts.cfg);
    } else if (typeof root.collectRuntimeConfigFromUI === 'function') {
      try { Object.assign(cfg, root.collectRuntimeConfigFromUI()); } catch (e) {}
    } else if (typeof collectRuntimeConfigFromUI === 'function') {
      try { Object.assign(cfg, collectRuntimeConfigFromUI()); } catch (e2) {}
    }

    if (!cfg.apexPupilOffsetMm) {
      cfg.apexPupilOffsetMm = {
        dx: _tcwzReadInputNumber('cfgApexPupilOffsetX', 0),
        dy: _tcwzReadInputNumber('cfgApexPupilOffsetY', 0)
      };
    }
    if (!Number.isFinite(Number(cfg.nAir))) cfg.nAir = 1.0;
    if (!Number.isFinite(Number(cfg.nCornea))) cfg.nCornea = 1.376;
    if (!Number.isFinite(Number(cfg.nAq))) cfg.nAq = 1.336;
    if (!Number.isFinite(Number(cfg.gridN)) || Number(cfg.gridN) < 32) cfg.gridN = 256;

    // R115 — the Zernike panel has its own corneal-wavefront semantics.
    // Do not silently inherit the simulation pipeline's 'raytrace' flat-plane
    // mode, because that mode includes an arbitrary planar propagation term
    // and is not comparable with the clinical Z(4,0) values used for IOL
    // asphericity discussions. Explicit opts/cfg still win.
    var explicitModel = opts.corneaModel || opts.wavefrontModel || (opts.cfg && opts.cfg.corneaModel);
    if (explicitModel) {
      cfg.corneaModel = explicitModel;
    } else {
      cfg.corneaModel = 'raytrace-wavefront';
    }
    return cfg;
  }

  function _tcwzModeName(n, m) {
    return 'Z(' + n + ',' + (m > 0 ? '+' : '') + m + ')';
  }

  function _tcwzModeLabel(n, m) {
    if (m === 0) return 'Z' + n + '0';
    return 'Z' + n + (m < 0 ? '-' : '+') + Math.abs(m);
  }

  function _tcwzFriendlyName(n, m) {
    var key = n + ',' + Math.abs(m);
    var map = {
      '0,0': 'Piston',
      '1,1': 'Tilt',
      '2,0': 'Defocus',
      '2,2': 'Primary astigmatism',
      '3,1': 'Coma',
      '3,3': 'Trefoil',
      '4,0': 'Primary spherical aberration',
      '4,2': 'Secondary astigmatism',
      '4,4': 'Quadrafoil',
      '5,1': 'Secondary coma',
      '5,3': 'Secondary trefoil',
      '5,5': 'Pentafoil',
      '6,0': 'Secondary spherical aberration',
      '6,2': 'Tertiary astigmatism',
      '6,4': 'Secondary quadrafoil',
      '6,6': 'Hexafoil',
      '7,1': 'Tertiary coma',
      '7,3': 'Tertiary trefoil',
      '8,0': 'Tertiary spherical aberration',
      '8,2': 'Quaternary astigmatism',
      '10,0': 'Higher spherical aberration'
    };
    var base = map[key] || ('Order ' + n + ', |m|=' + Math.abs(m));
    if (m < 0) return base + ' · sin';
    if (m > 0) return base + ' · cos';
    return base;
  }

  function _tcwzRms(rows, predicate) {
    var s = 0;
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (predicate && !predicate(r)) continue;
      if (!Number.isFinite(r.coeff_um)) continue;
      s += r.coeff_um * r.coeff_um;
    }
    return Math.sqrt(s);
  }

  function _tcwzOrderRms(rows) {
    var out = [];
    var map = {};
    rows.forEach(function(r) {
      if (!map[r.n]) map[r.n] = 0;
      if (Number.isFinite(r.coeff_um)) map[r.n] += r.coeff_um * r.coeff_um;
    });
    Object.keys(map).sort(function(a, b) { return Number(a) - Number(b); }).forEach(function(n) {
      out.push({ n: Number(n), rms_um: Math.sqrt(map[n]) });
    });
    return out;
  }

  function _tcwzBuildPairs(rows) {
    var by = {};
    rows.forEach(function(r) { by[r.n + ',' + r.m] = r; });
    var pairs = [];
    rows.forEach(function(r) {
      if (r.m <= 0) return;
      var neg = by[r.n + ',' + (-r.m)];
      if (!neg) return;
      var cNeg = neg.coeff_um;
      var cPos = r.coeff_um;
      var mag = Math.hypot(cNeg, cPos);
      var axis = (Math.atan2(cNeg, cPos) * 180 / Math.PI) / Math.abs(r.m);
      var period = 360 / Math.abs(r.m);
      axis = ((axis % period) + period) % period;
      pairs.push({
        n: r.n,
        absM: Math.abs(r.m),
        label: 'Z(' + r.n + ',±' + Math.abs(r.m) + ')',
        magnitude_um: mag,
        axis_deg: axis,
        period_deg: period,
        coeff_sin_um: cNeg,
        coeff_cos_um: cPos
      });
    });
    pairs.sort(function(a, b) { return b.magnitude_um - a.magnitude_um; });
    return pairs;
  }

  function _tcwzCoverage(grid, opd) {
    var inMask = 0, finite = 0;
    for (var i = 0; i < grid.mask.length; i++) {
      if (!grid.mask[i]) continue;
      inMask++;
      if (Number.isFinite(opd[i])) finite++;
    }
    return {
      nMask: inMask,
      nFinite: finite,
      finiteFraction: inMask > 0 ? finite / inMask : 0
    };
  }

  // ──────────────────────────────────────────────────────────────────────
  //  R114 — Input wavefront convention resolver
  // ──────────────────────────────────────────────────────────────────────
  // Routes the sign flip W = -OPL ONLY for AIOLsci's internal geometric
  // OPL paths. Native clinical wavefront sources are kept as-is.
  // ──────────────────────────────────────────────────────────────────────
  function _tcwzResolveInputWavefrontConvention(corneaResult, cfg) {
    var instrument = null, source = null;
    try {
      var store = root.APP && root.APP.appState && root.APP.appState.pentacam;
      if (store) {
        instrument = store.instrument || null;
        source = (store.metadata && store.metadata.sourceFile) || null;
      }
    } catch (eStore) {}

    // Strongest signal: the cornea result advertises its OPL convention.
    var oplConv = corneaResult && (corneaResult.oplConvention || corneaResult.convention) || null;

    // Rule book — clinical wavefront natives (no flip needed).
    var nativeWavefront = (
      instrument === 'opdscan' ||
      instrument === 'scansys_wf' ||
      instrument === 'tracey' ||
      (instrument === 'ms39' && (corneaResult && corneaResult.fromWavefront)) ||
      (oplConv && /clinical_wavefront|w_minus_opl_external|aberrometer/.test(oplConv))
    );

    var appliedSign = nativeWavefront ? +1 : -1;

    var inputConv  = nativeWavefront
      ? 'clinical_wavefront_native (W convention from instrument export)'
      : 'aiolsci_internal_geometric_opl (corneaRaytraceOPL / corneaPhaseScreenOPD)';
    var outputConv = 'clinical_wavefront W = -OPL (Calossi 2007 / Mahajan 1991 / ASCRS)';
    var rule = nativeWavefront
      ? 'native clinical wavefront → appliedSign = +1 (passthrough)'
      : 'internal geometric OPL → appliedSign = -1 (flip to clinical wavefront)';

    return {
      appliedSign: appliedSign,
      inputWavefrontConvention: inputConv,
      outputWavefrontConvention: outputConv,
      wavefrontSignRule: rule,
      instrument: instrument,
      sourceFile: source,
      oplConvention: oplConv
    };
  }

  function _tcwzConvertToClinicalWavefront(opdRaw, appliedSign) {
    var out = new Float64Array(opdRaw.length);
    if (appliedSign === +1) {
      for (var i = 0; i < opdRaw.length; i++) {
        out[i] = Number.isFinite(opdRaw[i]) ? opdRaw[i] : opdRaw[i];
      }
    } else {
      for (var j = 0; j < opdRaw.length; j++) {
        out[j] = Number.isFinite(opdRaw[j]) ? -opdRaw[j] : opdRaw[j];
      }
    }
    return out;
  }

  function computeTotalCornealWavefrontZernike(opts) {
    opts = opts || {};
    var diameterMm = _tcwzClamp(opts.diameterMm, 3.0, 8.0, 6.0);
    var maxOrder = _tcwzRoundOrder(opts.maxOrder == null ? 10 : opts.maxOrder);
    var cfg = _tcwzResolveCfg(opts);
    var gridN = Math.round(Number(opts.gridN || cfg.gridN || 256));
    if (!Number.isFinite(gridN) || gridN < 64) gridN = 256;

    if (typeof root.buildPupilGrid !== 'function' && typeof buildPupilGrid !== 'function') {
      return { ok: false, error: 'buildPupilGrid() is not loaded.' };
    }
    if (typeof root.getCurrentCorneaResult !== 'function' && typeof getCurrentCorneaResult !== 'function') {
      return { ok: false, error: 'getCurrentCorneaResult() is not loaded.' };
    }
    if (typeof root.buildZernikeModeList !== 'function' && typeof buildZernikeModeList !== 'function') {
      return { ok: false, error: 'buildZernikeModeList() is not loaded.' };
    }
    if (typeof root.fitZernikeModesOnOPD !== 'function' && typeof fitZernikeModesOnOPD !== 'function') {
      return { ok: false, error: 'fitZernikeModesOnOPD() is not loaded.' };
    }

    var _buildPupilGrid = root.buildPupilGrid || buildPupilGrid;
    var _getCurrentCorneaResult = root.getCurrentCorneaResult || getCurrentCorneaResult;
    var _buildZernikeModeList = root.buildZernikeModeList || buildZernikeModeList;
    var _fitZernikeModesOnOPD = root.fitZernikeModesOnOPD || fitZernikeModesOnOPD;

    var grid = _buildPupilGrid(diameterMm, gridN);
    try {
      if (typeof root.ensureBestWavefrontSelected === 'function') root.ensureBestWavefrontSelected(grid);
      else if (typeof ensureBestWavefrontSelected === 'function') ensureBestWavefrontSelected(grid);
    } catch (e0) {}

    var corneaResult;
    try {
      corneaResult = _getCurrentCorneaResult(grid, cfg);
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }

    var opdRaw = corneaResult && (corneaResult.opl_um || corneaResult.opd_um || corneaResult.opd);
    if (!opdRaw || opdRaw.length !== grid.X.length) {
      return { ok: false, error: 'No corneal OPD/OPL array returned for the selected diameter.' };
    }

    // R114 — CONVENTION BRIDGE: route the sign based on the INPUT source.
    //
    // AIOLsci internal paths (corneaRaytraceOPL / corneaPhaseScreenOPD)
    // return a geometric OPL relative to a reference plane past the
    // posterior surface. For a converging cornea this OPL DECREASES with
    // ρ², so a direct Zernike fit returns NEGATIVE radial coefficients —
    // the opposite of the clinical literature (Calossi 2007 / Mahajan 1991
    // / Wang & Koch 2003 / ASCRS) which uses the wavefront convention
    // W = −OPL. For these paths we apply appliedSign = −1.
    //
    // Native clinical wavefront sources (OPDScan, Tracey, MS39 wavefront,
    // aberrometer exports) are ALREADY in the clinical wavefront
    // convention. Applying −1 to them would artificially flip a correctly-
    // oriented wavefront. For these paths we apply appliedSign = +1.
    //
    // Resolution rules (R114): cornea-result tags / store.instrument /
    // corneaResult.oplConvention. The applied sign and the full audit
    // trail are exposed in the result and the CSV.
    var convMeta = _tcwzResolveInputWavefrontConvention(corneaResult, cfg);
    var opd = _tcwzConvertToClinicalWavefront(opdRaw, convMeta.appliedSign);

    var coverage = _tcwzCoverage(grid, opd);
    if (coverage.nFinite < Math.max(80, _buildZernikeModeList(maxOrder, 0).length * 3)) {
      return {
        ok: false,
        error: 'Insufficient finite corneal OPD samples inside ' + diameterMm.toFixed(1) + ' mm zone (' + coverage.nFinite + '/' + coverage.nMask + ').'
      };
    }

    var modeList = _buildZernikeModeList(maxOrder, 0);
    var fit = _fitZernikeModesOnOPD(opd, grid.X, grid.Y, grid.mask, grid.X.length, diameterMm / 2, modeList);
    if (!fit || !fit.ok) {
      return {
        ok: false,
        error: 'Zernike fit failed at diameter ' + diameterMm.toFixed(1) + ' mm, order ' + maxOrder + '.'
      };
    }

    var rows = [];
    for (var i = 0; i < modeList.length; i++) {
      var mode = modeList[i];
      var coeff = Number(fit.coeffs[i]);
      rows.push({
        n: mode.n,
        m: mode.m,
        name: _tcwzModeName(mode.n, mode.m),
        label: _tcwzModeLabel(mode.n, mode.m),
        friendlyName: _tcwzFriendlyName(mode.n, mode.m),
        coeff_um: coeff,
        abs_um: Math.abs(coeff),
        order: mode.n,
        termIndex: i
      });
    }

    var pairRows = _tcwzBuildPairs(rows);
    var astigPair = pairRows.filter(function(p) { return p.n === 2 && p.absM === 2; })[0] || null;
    var astigCylD = astigPair ? (4 * Math.sqrt(6) * astigPair.magnitude_um / Math.pow(diameterMm / 2, 2)) : NaN;

    var store = root.APP && root.APP.appState && root.APP.appState.pentacam ? root.APP.appState.pentacam : null;
    var sourceLabel = 'cornea';
    if (store) {
      sourceLabel = (store.metadata && store.metadata.sourceFile) || store.instrument || sourceLabel;
    }

    return {
      ok: true,
      type: 'total_corneal_wavefront_zernike',
      plane: 'corneal_plane',
      convention: 'OSA/ANSI normalized Zernike; coefficients in microns; clinical wavefront convention W = -OPL (Calossi 2007 / Mahajan 1991 / ASCRS); fitted on total corneal wavefront before any IOL propagation',
      inputWavefrontConvention: convMeta.inputWavefrontConvention,
      outputWavefrontConvention: convMeta.outputWavefrontConvention,
      wavefrontSignMeta: {
        appliedSign: convMeta.appliedSign,
        rule: convMeta.wavefrontSignRule,
        instrument: convMeta.instrument,
        sourceFile: convMeta.sourceFile,
        oplConvention: convMeta.oplConvention
      },
      diameterMm: diameterMm,
      radiusMm: diameterMm / 2,
      maxOrder: maxOrder,
      gridN: gridN,
      nPts: fit.nPts,
      nMask: coverage.nMask,
      finiteFraction: coverage.finiteFraction,
      corneaModel: cfg.corneaModel || 'unknown',
      wavefrontReference: corneaResult.wavefrontReference || (cfg.corneaModel === 'raytrace' ? 'flat downstream plane' : 'corneal OPD plane'),
      paraxialFocusZ_mm: corneaResult.paraxialFocusZ_mm,
      referenceSphereRadius_mm: corneaResult.referenceSphereRadius_mm,
      sourceLabel: sourceLabel,
      rows: rows,
      pairRows: pairRows,
      orderRms: _tcwzOrderRms(rows),
      rmsAllIncludingPiston_um: _tcwzRms(rows),
      rmsNonPiston_um: _tcwzRms(rows, function(r) { return !(r.n === 0 && r.m === 0); }),
      rmsLowOrderNoPiston_um: _tcwzRms(rows, function(r) { return r.n > 0 && r.n <= 2; }),
      rmsHOA_um: _tcwzRms(rows, function(r) { return r.n >= 3; }),
      rmsResidual_um: Number.isFinite(fit.rmsResidual_um) ? fit.rmsResidual_um : NaN,
      pvResidual_um: Number.isFinite(fit.pvResidual_um) ? fit.pvResidual_um : NaN,
      meanResidual_um: Number.isFinite(fit.meanResidual_um) ? fit.meanResidual_um : NaN,
      primaryAstig: astigPair ? {
        coeffRms_um: astigPair.magnitude_um,
        cylinder_D: astigCylD,
        axis_deg: astigPair.axis_deg,
        coeff_sin_um: astigPair.coeff_sin_um,
        coeff_cos_um: astigPair.coeff_cos_um
      } : null,
      corneaResultMeta: {
        warning: corneaResult.warning || null,
        meanThick: corneaResult.meanThick,
        maxShift_um: corneaResult.maxShift_um,
        apexPupilOffsetApplied: corneaResult.apexPupilOffsetApplied || (cfg.apexPupilOffsetMm || null),
        elevationSagConvention: corneaResult.elevationSagConvention || null
      }
    };
  }

  function _tcwzCsvEscape(v) {
    if (v == null) return '';
    var s = String(v);
    if (/[",\n;]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function buildTotalCornealWavefrontZernikeCSV(fit) {
    if (!fit || !fit.ok) return '';
    var lines = [];
    lines.push('# AIOLsci total corneal wavefront Zernike fit');
    lines.push('# plane=corneal');
    lines.push('# convention=' + fit.convention);
    lines.push('# input_wavefront_convention=' + (fit.inputWavefrontConvention || ''));
    lines.push('# output_wavefront_convention=' + (fit.outputWavefrontConvention || ''));
    lines.push('# wavefront_sign_applied=' + (fit.wavefrontSignMeta ? fit.wavefrontSignMeta.appliedSign : ''));
    lines.push('# wavefront_sign_rule=' + (fit.wavefrontSignMeta ? fit.wavefrontSignMeta.rule : ''));
    lines.push('# diameter_mm=' + fit.diameterMm);
    lines.push('# max_order=' + fit.maxOrder);
    lines.push('# cornea_model=' + fit.corneaModel);
    lines.push('# wavefront_reference=' + _tcwzCsvEscape(fit.wavefrontReference || ''));
    lines.push('# paraxial_focus_z_mm=' + (fit.paraxialFocusZ_mm == null ? '' : fit.paraxialFocusZ_mm));
    lines.push('# reference_sphere_radius_mm=' + (fit.referenceSphereRadius_mm == null ? '' : fit.referenceSphereRadius_mm));
    lines.push('# source=' + _tcwzCsvEscape(fit.sourceLabel));
    lines.push('# rms_non_piston_um=' + fit.rmsNonPiston_um);
    lines.push('# rms_hoa_um=' + fit.rmsHOA_um);
    lines.push('# rms_fit_residual_um=' + fit.rmsResidual_um);
    lines.push('n;m;name;friendly_name;coefficient_um;abs_um');
    fit.rows.forEach(function(r) {
      lines.push([
        r.n,
        r.m,
        r.name,
        _tcwzCsvEscape(r.friendlyName),
        Number.isFinite(r.coeff_um) ? r.coeff_um.toPrecision(12) : '',
        Number.isFinite(r.abs_um) ? r.abs_um.toPrecision(12) : ''
      ].join(';'));
    });
    return lines.join('\n') + '\n';
  }

  function downloadTotalCornealWavefrontZernikeCSV(fit) {
    var csv = buildTotalCornealWavefrontZernikeCSV(fit);
    if (!csv) return false;
    var name = 'corneal_wavefront_zernike_order' + fit.maxOrder + '_D' + String(fit.diameterMm).replace('.', 'p') + 'mm.csv';
    try {
      var blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      setTimeout(function() { URL.revokeObjectURL(url); a.remove(); }, 0);
      return true;
    } catch (e) {
      return false;
    }
  }

  // R113d — wrap to expose the last result on window for in-page diagnostics
  // and log the fit residual at INFO level. Cheap, useful when comparing
  // simulated vs Pentacam corneas.
  var _origCompute = computeTotalCornealWavefrontZernike;
  function _computeWithDiag(opts) {
    var res = _origCompute(opts);
    try {
      root._lastTcwzFit = res;
      if (res && res.ok && typeof console !== 'undefined' && console.info) {
        console.info(
          '[R115] total corneal wavefront fit @ ' + res.diameterMm + ' mm, n≤' + res.maxOrder
          + ' — residual RMS = ' + (Number.isFinite(res.rmsResidual_um) ? res.rmsResidual_um.toExponential(2) : 'n/a') + ' µm'
          + ' · model=' + (res.corneaModel || 'unknown')
          + ' · reference=' + (res.wavefrontReference || 'n/a')
          + ' · Z₂⁰=' + (res.rows[4] && res.rows[4].coeff_um != null ? res.rows[4].coeff_um.toFixed(3) : 'n/a')
          + ' µm, Z₄⁰=' + (function(){ var r = res.rows.find && res.rows.find(function(rr){ return rr.n===4 && rr.m===0; }); return r ? r.coeff_um.toFixed(4) : 'n/a'; })() + ' µm'
        );
      }
    } catch (e) {}
    return res;
  }
  root.computeTotalCornealWavefrontZernike = _computeWithDiag;
  root.buildTotalCornealWavefrontZernikeCSV = buildTotalCornealWavefrontZernikeCSV;
  root.downloadTotalCornealWavefrontZernikeCSV = downloadTotalCornealWavefrontZernikeCSV;

  if (typeof module === 'object' && module.exports) {
    module.exports = {
      computeTotalCornealWavefrontZernike: computeTotalCornealWavefrontZernike,
      buildTotalCornealWavefrontZernikeCSV: buildTotalCornealWavefrontZernikeCSV
    };
  }
})(typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : this));
