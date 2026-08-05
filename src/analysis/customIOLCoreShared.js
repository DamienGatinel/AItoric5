// src/analysis/customIOLTab.js
//
// AIOLcustom — "Custom IOL" tab.
//
// Designs a THEORETICAL PERSONALIZED IOL WAVEFRONT for the loaded cornea:
// starting from the measured corneal wavefront after the same OPDScan
// selection, SIA preprocessing and cornea→IOL transport as the main
// simulation, it optimizes a Zernike pattern — defined on the full 6-mm
// IOL optic, in the OPTIC frame at the PREDICTED IOL pose — so that the
// (cornea + IOL) couple reaches a chosen optical objective:
//
//   · 'far'   : maximize the metric at a single vergence (default 0 D);
//   · 'range' : maximize the MINIMUM of the metric between two vergences
//               (e.g. 0 D and −1.50 D → far↔intermediate depth of field);
//   · 'dof'   : maximize the vergence span where the metric stays above a
//               threshold (through-focus depth-of-focus criterion).
//
// The cost is evaluated on one or two PUPIL DOMAINS (photopic / mesopic).
// The photopic domain is centered on the Pentacam pupil-center measurement
// resolved through the shared PoseResolver/R122 façade. Every optimized pupil
// uses that same replayable centre. Because the IOL
// sits at its PREDICTED pose (decentration/tilt — physiologic baseline ⊕ user
// delta, same resolver as the main simulation), the optimized pattern is
// AUTOMATICALLY positioned on the optic so that it lands under the pupil:
// the basis is evaluated in optic-frame coordinates (u,v) obtained through
// the exact sampleImplant() pose projection. The 6-mm optic is always fully
// defined: outside the mesopic domain the Zernike polynomials (normalized on
// the 6-mm optic) continue smoothly — the peripheral ring / crescent is the
// natural analytic continuation, not an extrapolation artefact.
//
// Mode families:
//   · 'astig_m2': astigmatic modes only, exactly Z(2,±2), Z(4,±2), Z(6,±2);
//   · 'revcyl' : rotationally symmetric modes (m = 0) PLUS the full cylinder
//                family (all Zernike modes of azimuthal frequency |m| = 2);
//   · 'all' : every Zernike mode 2 ≤ n ≤ nMax, including coma; only n < 2
//             (piston/tip/tilt) is excluded.
//
// Metrics: CSF-weighted worst-meridian MTFa (AItoric4 realistic evaluator,
// default), classic radial MTFa, Strehl, VSOTF, or MTF at the configured
// frequency slots. Robustness: dedicated sweeps in decentration X/Y, tilt
// X/Y AND ROTATION (new rotary device) around the predicted pose.
//
// Runtime dependencies (all resolved defensively on window):
//   buildPupilGrid, getCurrentCorneaResult, fitPistonTiltDefocus,
//   sampleImplant conventions, buildIOLPoseMatrix          [core/optics.js,
//                                                           core/iolPose.js]
//   readRuntimeConfig, prepareOpticsSupport, precomputeR2,
//   addVergenceOPDToBuffer, computeOpticalMetricsAtVergence [opticsPipeline]
//   buildSCEApod, psfFromWavefront, …                       [psfMtf.js]
//   createFFTWorkspaceSafe                                  [fft.js]
//   zernikeOSA                                              [zernike.js]
//   maybePropagateCornea                                    [zernikePropagationPipeline]
//   toricEvaluatorFull (CSF-MTFa)                           [AItoric4 port]
//   getEffectivePose / PoseResolver / zeroPose              [distanceRobustness,
//                                                            support/poseResolver]
//   addImplantToStore, attachUniformGridMeta                [render/canvas2d,
//                                                            io/implantParser]
//
// Load AFTER those modules and before bootstrap.js.

(function (root) {
  'use strict';

  var OPTIC_DIAM_MM = 6.0;          // IOL optic is ALWAYS built on 6 mm
  var OPTIC_R_MM = OPTIC_DIAM_MM / 2;
  var FINAL_GRID_N = 257;           // synthesis grid for the exported implant
  var WF_JET = [
    [0.000, 'rgb(0,0,131)'], [0.125, 'rgb(0,60,170)'],
    [0.250, 'rgb(5,255,255)'], [0.375, 'rgb(0,255,0)'],
    [0.500, 'rgb(128,255,0)'], [0.625, 'rgb(255,255,0)'],
    [0.750, 'rgb(255,170,0)'], [0.875, 'rgb(255,60,0)'],
    [1.000, 'rgb(128,0,0)']
  ];

  // One page-wide visual grammar for every Custom-IOL Zernike chart.
  // Colour always means RADIAL ORDER; fill/pattern means SERIES. Keeping those
  // two channels independent prevents the DoF/monofocal comparison from
  // changing the meaning of colours used again in the residual decomposition.
  var ZERNIKE_ORDER_STYLE = root.AIOLCustomZernikeStyle || {
    palette: {
      2: '#2563eb',   // blue
      3: '#d97706',   // amber
      4: '#7c3aed',   // violet
      5: '#db2777',   // rose
      6: '#0f766e',   // teal
      other: '#64748b'
    },
    tints: {
      2: 'rgba(37,99,235,0.040)',
      3: 'rgba(217,119,6,0.045)',
      4: 'rgba(124,58,237,0.040)',
      5: 'rgba(219,39,119,0.035)',
      6: 'rgba(15,118,110,0.040)',
      other: 'rgba(100,116,139,0.035)'
    },
    color: function (n) { return this.palette[n] || this.palette.other; },
    tint: function (n) { return this.tints[n] || this.tints.other; },
    guides: function (modes, xref, labelY) {
      var shapes = [], annotations = [];
      if (!modes || !modes.length) return { shapes: shapes, annotations: annotations };
      var self = this, start = 0;
      function addGroup(a, b, order) {
        shapes.push({
          type: 'rect', xref: xref || 'x', yref: 'paper',
          x0: a - 0.48, x1: b + 0.48, y0: 0, y1: 1,
          fillcolor: self.tint(order), line: { width: 0 }, layer: 'below'
        });
        if (b < modes.length - 1) {
          shapes.push({
            type: 'line', xref: xref || 'x', yref: 'paper',
            x0: b + 0.5, x1: b + 0.5, y0: 0, y1: 1,
            line: { color: '#cbd5e1', width: 1 }, layer: 'above'
          });
        }
        annotations.push({
          xref: xref || 'x', yref: 'paper', x: (a + b) / 2,
          y: Number.isFinite(labelY) ? labelY : 0.96,
          text: '<b>n=' + order + '</b>', showarrow: false,
          bgcolor: 'rgba(255,255,255,0.78)', borderpad: 2,
          font: { size: 9, color: self.color(order) }
        });
      }
      for (var i = 1; i <= modes.length; i++) {
        if (i === modes.length || modes[i].n !== modes[start].n) {
          addGroup(start, i - 1, modes[start].n);
          start = i;
        }
      }
      return { shapes: shapes, annotations: annotations };
    }
  };
  root.AIOLCustomZernikeStyle = ZERNIKE_ORDER_STYLE;

  function _zernikeOrderKeyHtml() {
    var bits = [];
    [2, 3, 4, 5, 6].forEach(function (n) {
      bits.push('<span style="display:inline-flex; align-items:center; gap:4px; white-space:nowrap;">' +
        '<span style="display:inline-block; width:9px; height:9px; border-radius:2px; background:' +
        ZERNIKE_ORDER_STYLE.color(n) + ';"></span>n=' + n + '</span>');
    });
    return '<div id="cioZernikeOrderKey" style="display:flex; flex-wrap:wrap; align-items:center; ' +
      'gap:8px 14px; margin:5px 0 0; color:#475569; font-size:0.78em;">' +
      '<b style="color:#0f3460;">Radial-order colour code</b>' + bits.join('') +
      '<span>— shared by the design, monofocal reference, Δ and residual charts</span></div>';
  }

  // R2 (external audit 2026-07-31, P1-2) — the design cost MUST see exactly
  // what sampleImplant() will deliver: outside the optic there is no lens, so
  // the sample is NaN, not the edge value.
  //
  // R5 (2026-07-31) — the threshold was 5 %, taken from the PSF partial-
  // coverage guard (psfMtf.js / roi.js). That is NOT the gate a designed lens
  // actually meets: the main simulation refuses a pupil outright when
  //     implantCov.pct < 99.5        (hoaImpact.js, "SKIP — implant coverage")
  // i.e. it tolerates only 0.5 % of missing samples, ten times less. A design
  // accepted at 5 % was therefore silently DROPPED from the through-focus and
  // optotype matrices for that pupil. Measured on a 6-mm optic at a decentred
  // pose: 5.5 mm pupil → 98.18 % coverage, accepted by the old designer,
  // skipped by the simulation. The designer now uses the simulation's gate.
  var MAX_OUTSIDE_OPTIC_RATIO = 0.005;
  var SIM_MIN_COVERAGE_PCT = 99.5;      // hoaImpact.js implantCov gate

  // R2 (P2-3) — a coordinate pattern search needs ~2·nVar evaluations per
  // step level and ~6 step levels per seed. Below this floor the search
  // cannot complete a single refinement pass, so the reported optimum would
  // be an artefact of the budget rather than of the optics. This floor is a
  // VIABILITY minimum and is enforced silently.
  var MIN_EVALS_PER_VARIABLE = 25;
  // Empirical convergence point, measured by tools/test_custom_iol_convergence.js
  // on the complete 42-coefficient family (nMax = 8). The figure was re-measured
  // after the least-squares seed was introduced, and it is objective-dependent:
  //
  //   far vision / MTFa   : 0.94979 at 400 evaluations and unchanged through
  //                         6000 — the closed-form pre-compensation is already
  //                         the answer, the search only confirms it.
  //   EDOF range / CSF    : 0.2136 (400) → 0.2362 (1000, +9.6 %) → 0.2369
  //                         (3000, +0.32 %) → 0.2383 (6000, +0.59 %) — a depth
  //                         of field is NOT an RMS-minimisation problem, so the
  //                         refinement genuinely matters here.
  //
  // 70 evaluations per free coefficient (≈3000 for 42 modes) covers the harder
  // EDOF regime with margin; below it the result is usable but explicitly
  // flagged as not converged.
  var CONVERGED_EVALS_PER_VARIABLE = 70;

  // A monofocal comparator is used as a scientific reference, not as a fast
  // preview.  It must therefore reach at least the same empirically measured
  // convergence floor, even when the DoF design itself was launched with only
  // the viability budget.  The single-vergence objective remains much faster
  // per evaluation than a range/DoF objective, but it is not cached or
  // shortcut: _runMonofocalComparison() runs the optimiser again.
  var MONOFOCAL_STREHL_EVALS_PER_VARIABLE = CONVERGED_EVALS_PER_VARIABLE;

  // ── Optic sampling availability (R2, audit P1-2) ───────────────────
  // The designed pattern is delivered as a discrete 6-mm grid, and the
  // simulation reads it through bilinearInterp() (core/math.js), which
  // returns NaN as soon as ANY of the four stencil nodes falls outside the
  // optic disc — i.e. the usable disc is the ideal disc eroded by one cell.
  // The design must therefore use the SAME predicate, not the ideal disc,
  // otherwise the cost is computed on rays the simulation cannot resolve.
  // These helpers replicate _buildImplantGrid()'s geometry exactly.
  var SYNTH_STEP_MM = OPTIC_DIAM_MM / (FINAL_GRID_N - 1);
  function _synthNodeCoord(i) {
    return -OPTIC_R_MM + OPTIC_DIAM_MM * i / (FINAL_GRID_N - 1);
  }
  function _synthNodeInsideOptic(ix, iy) {
    var x = _synthNodeCoord(ix), y = _synthNodeCoord(iy);
    return Math.hypot(x, y) <= OPTIC_R_MM + 1e-12;
  }
  // True iff sampleImplant() will return a finite value at optic-frame (u,v).
  function _opticSampleAvailable(u, v) {
    if (!Number.isFinite(u) || !Number.isFinite(v)) return false;
    var fx = (u + OPTIC_R_MM) / SYNTH_STEP_MM;
    var fy = (v + OPTIC_R_MM) / SYNTH_STEP_MM;
    var ix = Math.floor(fx), iy = Math.floor(fy);
    if (ix < 0 || iy < 0 || ix >= FINAL_GRID_N - 1 || iy >= FINAL_GRID_N - 1) return false;
    return _synthNodeInsideOptic(ix, iy) && _synthNodeInsideOptic(ix + 1, iy)
        && _synthNodeInsideOptic(ix, iy + 1) && _synthNodeInsideOptic(ix + 1, iy + 1);
  }

  function $(id) { return document.getElementById(id); }
  function _num(id, fb) {
    var el = $(id);
    var v = el ? parseFloat(el.value) : NaN;
    return Number.isFinite(v) ? v : fb;
  }
  function _chk(id, fb) {
    var el = $(id);
    return el ? !!el.checked : !!fb;
  }
  function _val(id, fb) {
    var el = $(id);
    return (el && el.value != null && el.value !== '') ? el.value : fb;
  }
  function _esc(s) {
    return String(s == null ? '' : s).replace(/[<>&]/g, function (c) {
      return ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c];
    });
  }
  function _setMsg(el, msg, kind) {
    if (!el) return;
    el.style.display = 'block';
    el.style.color = kind === 'error' ? '#b91c1c' : (kind === 'warn' ? '#92400e' : '#3730a3');
    el.innerHTML = msg;
  }
  function _yield() { return new Promise(function (res) { setTimeout(res, 0); }); }
  function _G(name) {
    if (typeof root[name] === 'function') return root[name];
    try { if (typeof eval(name) === 'function') return eval(name); } catch (_) {}
    return null;
  }

  // ── Cornea / pose context ─────────────────────────────────────────
  function _store() {
    return (typeof APP !== 'undefined' && APP.appState && APP.appState.pentacam) || null;
  }
  function _hasCornea() {
    var s = _store();
    return !!(s && (s.elevation || s.wavefront || (s.metadata && s.metadata.iolBench)));
  }
  function _corneaName() {
    var s = _store();
    if (!s) return null;
    var md = s.metadata || {};
    return md.patientName || md.examName || md.file || md.name || 'cornea';
  }
  function _predictedPose() {
    // Same resolution path as the main simulation status line.
    try {
      var delta = (typeof APP !== 'undefined' && APP.uiState && APP.uiState.selectedSimPose)
        || (typeof zeroPose === 'function' ? zeroPose() : { decXmm: 0, decYmm: 0, rotDeg: 0, tiltXdeg: 0, tiltYdeg: 0 });
      if (typeof PoseResolver === 'object' && PoseResolver
          && typeof PoseResolver.resolveIolPoseForSimulation === 'function') {
        var p = PoseResolver.resolveIolPoseForSimulation(_store(), delta);
        if (p) return p;
      }
      if (typeof getEffectivePose === 'function') return getEffectivePose(delta);
    } catch (_) {}
    return { decXmm: 0, decYmm: 0, rotDeg: 0, tiltXdeg: 0, tiltYdeg: 0 };
  }
  function _pupilCenterRaw() {
    // Same resolution order as every runtime optical caller. The DOM fields
    // are only the manual/raw-grid fallback and may differ from the parsed
    // Pentacam pose when the user deliberately preserved an override.
    try {
      var R = (root && root.PoseResolver) || _G('PoseResolver');
      if (R && typeof R.resolvePatientPosePupilApertureRawGrid === 'function') {
        var p = R.resolvePatientPosePupilApertureRawGrid(_store());
        if (p && Number.isFinite(+p.dx_mm) && Number.isFinite(+p.dy_mm)) {
          return { dx: +p.dx_mm, dy: +p.dy_mm, source: 'PoseResolver' };
        }
      }
    } catch (_) {}
    try {
      var legacy = _G('getR122PupilApertureOffset');
      if (legacy) {
        var off = legacy();
        if (off && Number.isFinite(+off.cx) && Number.isFinite(+off.cy)) {
          return { dx: +off.cx, dy: +off.cy, source: 'R122' };
        }
      }
    } catch (_) {}
    var dx = _num('cfgApexPupilOffsetX', 0);
    var dy = _num('cfgApexPupilOffsetY', 0);
    return { dx: dx, dy: dy, source: 'DOM fallback' };
  }

  function _runtimePropagationSelection() {
    var enabled = true, method = 'iol_plane_raybundle';
    try {
      var pEl = document.getElementById('cfgZernikePropagation');
      if (pEl) enabled = pEl.checked !== false;
      var mEl = document.getElementById('cfgPropagationMethod');
      if (mEl && mEl.value) method = String(mEl.value);
    } catch (_) {}
    return { enabled: enabled, method: enabled ? method : 'off' };
  }

  // ── Design configuration ──────────────────────────────────────────
  function _readDesignCfg() {
    var baseCfg = (typeof readRuntimeConfig === 'function') ? readRuntimeConfig() : null;
    if (!baseCfg) throw new Error('readRuntimeConfig unavailable');
    var cfg = Object.assign({}, baseCfg);
    var gridN = parseInt(_val('cioGridN', '64'), 10);
    if (!(gridN === 64 || gridN === 128 || gridN === 256)) gridN = 64;
    cfg.gridN = gridN;

    var objective = _val('cioObjective', 'far');
    var vergA = _num('cioVergA', 0);
    var vergB = _num('cioVergB', -1.5);
    var pupilPhoto = Math.min(_num('cioPupilPhoto', 3.0), OPTIC_DIAM_MM);
    var pupilMeso = Math.min(_num('cioPupilMeso', 4.5), OPTIC_DIAM_MM);

    var autoCenter = _pupilCenterRaw();
    var photoOverride = _chk('cioPhotoOverride', false);
    var requestedPhotoCx = photoOverride ? _num('cioPhotoCx', autoCenter.dx) : autoCenter.dx;
    var requestedPhotoCy = photoOverride ? _num('cioPhotoCy', autoCenter.dy) : autoCenter.dy;
    var requestedMesoDx = _num('cioMesoShiftX', 0);
    var requestedMesoDy = _num('cioMesoShiftY', 0);
    // The main simulation has one authoritative patient-aperture centre for
    // every pupil. A designer-only photopic override or mesopic shift would
    // optimise a geometry that cannot be replayed after catalogue injection.
    // Refuse it instead of registering a non-reproducible implant. This guard
    // concerns the PUPIL aperture only; IOL decentration and tilt remain fully
    // customisable through the shared pose pipeline.
    if ((photoOverride && (Math.abs(requestedPhotoCx - autoCenter.dx) > 1e-9
                           || Math.abs(requestedPhotoCy - autoCenter.dy) > 1e-9))
        || Math.abs(requestedMesoDx) > 1e-9 || Math.abs(requestedMesoDy) > 1e-9) {
      throw new Error('Custom photopic/mesopic pupil centres are not reproducible by the main simulation. ' +
        'Reset the photopic override and mesopic shift to 0. The designer now uses the same ' +
        'PoseResolver/R122 aperture centre as every simulation pupil.');
    }
    var photoCx = autoCenter.dx;
    var photoCy = autoCenter.dy;

    // R5 (2026-07-31) — explicit choice of the pupil domain(s) the design is
    // optimised on, instead of a checkbox whose effect was ambiguous.
    //   'meso'   : mesopic only            (default — night/large-pupil driven)
    //   'photo'  : photopic only           (bright light, small pupil)
    //   'both'   : both, weighted
    //   'custom' : an explicit list of diameters, equally weighted
    var domainMode = _val('cioDomainMode', 'meso');
    var wPhoto = Math.max(0, _num('cioWeightPhoto', 0.5));
    var wMeso = Math.max(0, _num('cioWeightMeso', 0.5));
    var mesoCenter = {
      dx: photoCx,
      dy: photoCy
    };
    var domainSpecs = [];
    if (domainMode === 'photo') {
      domainSpecs.push({ label: 'photopic', diameterMm: pupilPhoto,
                         center: { dx: photoCx, dy: photoCy }, weight: 1 });
    } else if (domainMode === 'both') {
      domainSpecs.push({ label: 'photopic', diameterMm: pupilPhoto,
                         center: { dx: photoCx, dy: photoCy }, weight: wPhoto });
      domainSpecs.push({ label: 'mesopic', diameterMm: pupilMeso,
                         center: mesoCenter, weight: wMeso });
    } else if (domainMode === 'custom') {
      var raw = String(_val('cioCustomDiams', '') || '');
      var diams = raw.split(/[,;\s]+/).map(function (x) { return parseFloat(String(x).replace(',', '.')); })
        .filter(function (v) { return Number.isFinite(v) && v > 0; });
      if (!diams.length) {
        throw new Error('Custom pupil domains selected but no diameter was entered. ' +
          'Give one or more diameters in mm, e.g. "3.0, 4.5".');
      }
      diams.forEach(function (d) {
        if (d > OPTIC_DIAM_MM) {
          throw new Error('Custom pupil diameter ' + d + ' mm exceeds the ' +
            OPTIC_DIAM_MM + '-mm optic.');
        }
        domainSpecs.push({ label: d.toFixed(2).replace(/0+$/, '').replace(/\.$/, '') + ' mm',
                           diameterMm: d, center: mesoCenter, weight: 1 });
      });
    } else {
      domainMode = 'meso';
      domainSpecs.push({ label: 'mesopic', diameterMm: pupilMeso,
                         center: mesoCenter, weight: 1 });
    }
    // R2 (P2-2) — reject a degenerate weighting instead of silently
    // normalizing by 1 and registering an arbitrary implant.
    var wActive = domainSpecs.reduce(function (a, d) { return a + d.weight; }, 0);
    if (!(wActive > 0)) {
      throw new Error('The selected pupil domains have a total weight of 0. ' +
        'Give at least one of them a strictly positive weight — with all ' +
        'weights at zero every candidate scores the same and the design ' +
        'would be arbitrary.');
    }
    var usePhoto = (domainMode === 'photo' || domainMode === 'both');

    var modeSet = _val('cioModeSet', 'revcyl');
    if (modeSet === 'm2') modeSet = 'revcyl';     // legacy alias
    var metric = _val('cioMetric', 'csfMtfa');
    // The astigmatism-only design is a toric optimization. Its selector must
    // retain meridional information; a radial/mean MTF can hide an oriented
    // residual. The AItoric evaluator's MTFa is the CSF-weighted WORST
    // meridian and is therefore the mandatory clinical objective here.
    if (modeSet === 'astig_m2') metric = 'csfMtfa';
    var nMax = Math.max(2, Math.min(8, parseInt(_val('cioNMax', '6'), 10) || 6));
    var allowDefocus = _chk('cioAllowDefocus', true);
    // R2 (P2-3) — the budget floor scales with the number of free variables:
    // below it the pattern search cannot complete a refinement pass and the
    // "optimum" would be an artefact of the budget.
    var nVar = _buildModeList(modeSet, nMax, allowDefocus).length;
    var askedBudget = Math.max(50, Math.min(20000, parseInt(_val('cioBudget', '400'), 10) || 400));
    var budget = Math.max(askedBudget, MIN_EVALS_PER_VARIABLE * nVar);

    var propagationSelection = _runtimePropagationSelection();
    // Freeze the patient pairing at DESIGN time.  Saving/replaying the result
    // must never pick up whichever cornea happens to be loaded later.
    var pairingIdentity = null, pairingSignature = null;
    try {
      var pairingLib = root.customIOLLibrary;
      if (pairingLib && typeof pairingLib.corneaIdentity === 'function') {
        pairingIdentity = pairingLib.corneaIdentity();
        if (typeof pairingLib.corneaSignature === 'function') {
          pairingSignature = pairingLib.corneaSignature(pairingIdentity);
        }
      }
    } catch (_) {}
    return {
      cfg: cfg,
      objective: objective,                       // 'far' | 'range' | 'dof'
      vergA: vergA,
      vergB: vergB,
      vergStep: Math.max(0.05, _num('cioVergStep', 0.25)),
      threshold: _num('cioThreshold', 0.30),
      dofMargin: Math.max(0, _num('cioDofMargin', 0.75)),
      dofAnchorD: _num('cioDofAnchor', 0),
      metric: metric,                             // csfMtfa forced for astig_m2
      pupilPhoto: pupilPhoto,
      pupilMeso: pupilMeso,
      usePhoto: usePhoto,
      domainMode: domainMode,
      domainSpecs: domainSpecs,
      photoCenter: { dx: photoCx, dy: photoCy },
      mesoShift: { dx: 0, dy: 0 },
      wPhoto: wPhoto,
      wMeso: wMeso,
      modeSet: modeSet,                           // 'astig_m2' | 'revcyl' | 'all'
      nMax: nMax,
      allowDefocus: allowDefocus,
      bound: Math.max(0.1, _num('cioBound', 1.5)),
      nVar: nVar,
      askedBudget: askedBudget,
      budget: budget,
      budgetRaised: budget > askedBudget,
      convergedBudget: CONVERGED_EVALS_PER_VARIABLE * nVar,
      budgetConverged: budget >= CONVERGED_EVALS_PER_VARIABLE * nVar,
      propagationEnabled: propagationSelection.enabled,
      propagationMethod: propagationSelection.method,
      corneaIdentity: pairingIdentity,
      corneaSignature: pairingSignature,
      pose: _predictedPose()
    };
  }

  // ── Zernike mode set ──────────────────────────────────────────────
  // R2 (external audit 2026-07-31, P1-1) — the previous implementation
  // dropped every |m| = 1 mode with the justification "no prism content".
  // That reasoning only holds for n = 1 (tip/tilt), which this loop never
  // generates since it starts at n = 2. The filter was therefore silently
  // removing COMA Z(3,±1), secondary coma Z(5,±1), Z(7,±1) — exactly the
  // asymmetric modes needed to compensate a decentred / tilted optic. The
  // 'all' family is now complete: every OSA mode with 2 ≤ n ≤ nMax.
  //
  //   'astig_m2'                   : exactly Z(2,±2), Z(4,±2), Z(6,±2).
  //   'revcyl' ('m2' legacy alias) : |m| ∈ {0, 2}
  //        rotationally symmetric modes PLUS the full cylinder family.
  //   'all'                        : every mode, 2 ≤ n ≤ nMax, all m.
  //
  // Piston Z(0,0) and tilt Z(1,±1) are never generated (no image-quality
  // content: piston is a constant, tilt is a pure image shift).
  function _buildModeList(modeSet, nMax, allowDefocus) {
    var modes = [];
    if (modeSet === 'astig_m2') {
      [2, 4, 6].forEach(function (n) {
        modes.push({ n: n, m: -2, key: n + ':-2' });
        modes.push({ n: n, m: 2, key: n + ':2' });
      });
      return modes;
    }
    var revcyl = (modeSet === 'revcyl' || modeSet === 'm2');
    for (var n = 2; n <= nMax; n++) {
      for (var m = -n; m <= n; m += 2) {
        if (n === 2 && m === 0 && !allowDefocus) continue;  // optional sphere trim
        if (revcyl && Math.abs(m) !== 0 && Math.abs(m) !== 2) continue;
        modes.push({ n: n, m: m, key: n + ':' + m });
      }
    }
    return modes;
  }

  // Positive-cylinder equivalent of the DESIGNED IMPLANT itself on its full
  // 6-mm optic. IMPORTANT: Z(4,±2), Z(6,±2), ... also contain rho^2.
  // Orthogonality of the complete Zernikes does NOT make those paraxial terms
  // disappear. Extract the rho^2 coefficient of every involved OSA-normalized
  // radial polynomial and add them before converting curvature to dioptres.
  // For the selected family the raw radial factors are respectively
  // R_2^2: +1, R_4^2: -3, R_6^2: +6, before OSA normalization.
  // The primary clinical axis is the positive-cylinder/IOL-mark axis: the
  // LEAST-power meridian of the implant. It is aligned with the steepest
  // corneal meridian. The IOL high-power meridian is 90° away.
  function _implantCylinder(modes, coeffs) {
    function fact(n) { var v = 1; for (var i = 2; i <= n; i++) v *= i; return v; }
    function rho2CoefficientOSA(n) {
      if (n < 2 || (n & 1)) return 0;
      var s = (n - 2) / 2;
      var raw = ((s & 1) ? -1 : 1) * fact(n - s) /
        (fact(s) * fact((n + 2) / 2 - s) * fact((n - 2) / 2 - s));
      return Math.sqrt(2 * (n + 1)) * raw;
    }
    var rho2SinUm = 0, rho2CosUm = 0;
    for (var k = 0; k < modes.length; k++) {
      if (Math.abs(modes[k].m) !== 2) continue;
      var a = (+coeffs[k] || 0) * rho2CoefficientOSA(modes[k].n);
      if (modes[k].m === -2) rho2SinUm += a;
      if (modes[k].m === 2) rho2CosUm += a;
    }
    var R = OPTIC_R_MM;
    var J0 = -2 * rho2CosUm / (R * R);
    var J45 = -2 * rho2SinUm / (R * R);
    var cyl = 2 * Math.hypot(J0, J45);
    if (!(cyl > 1e-12)) return { cylD: 0, alignmentAxisDeg: null,
      leastPowerMeridianDeg: null, highPowerMeridianDeg: null,
      positiveCylinderAxisDeg: null, coefficientDiameterMm: 2 * R,
      rho2Cos_um: rho2CosUm, rho2Sin_um: rho2SinUm };
    var cPlusAxis = 0.5 * Math.atan2(-J45, -J0) * 180 / Math.PI;
    while (cPlusAxis < 0) cPlusAxis += 180;
    while (cPlusAxis >= 180) cPlusAxis -= 180;
    var highPower = cPlusAxis + 90;
    if (highPower >= 180) highPower -= 180;
    return { cylD: cyl, alignmentAxisDeg: cPlusAxis,
      leastPowerMeridianDeg: cPlusAxis, highPowerMeridianDeg: highPower,
      positiveCylinderAxisDeg: cPlusAxis,
      coefficientDiameterMm: 2 * R, rho2Cos_um: rho2CosUm, rho2Sin_um: rho2SinUm };
  }

  function _axisDistanceDeg(a, b) {
    if (!Number.isFinite(+a) || !Number.isFinite(+b)) return NaN;
    var d = Math.abs(((+a - +b) % 180 + 180) % 180);
    return Math.min(d, 180 - d);
  }

  function _clinicalFieldForCylinder(field, convention) {
    if (!field || typeof field.length !== 'number') return null;
    var c = String(convention || '').trim();
    var clinical = c === 'clinical_wavefront_um' || c === 'canonical_opd_um'
      || c === 'clinical_W_equals_minus_OPL';
    var internal = c === 'aiolsci_internal_opd_um'
      || c === 'dai_legacy_eikonal_opd_um' || c === 'geometric_opl_um'
      || c === 'raytrace_opl_um' || c === 'phase_screen_geometric_opl_um';
    if (clinical) return field;
    if (!internal) return null;
    var out = new Float64Array(field.length);
    for (var i = 0; i < field.length; i++) {
      out[i] = Number.isFinite(field[i]) ? -field[i] : NaN;
    }
    return out;
  }

  // Coupled full-Zernike measurement used by AIOLsci/AItoric. For a corneal
  // field it returns the positive-cylinder IOL axis that cancels it. For an
  // implant phase, its wavefront-vector maximum is the IOL's C+/mark axis.
  function _measureCylinderField(field, grid, role, fitMaxOrder) {
    var api = root.toricOptimizer;
    if (!api || typeof api.estimatePositiveCylinderFromOPD !== 'function') return null;
    fitMaxOrder = Number.isFinite(+fitMaxOrder)
      ? Math.max(2, Math.min(8, Math.floor(+fitMaxOrder))) : 8;
    var est = api.estimatePositiveCylinderFromOPD(field, grid, {
      alreadyStripped: true, astigFitMaxOrder: fitMaxOrder,
      zernikeMaxOrder: fitMaxOrder
    });
    if (!est || est.ok === false || !Number.isFinite(+est.cyl_D)) return null;
    var axis = role === 'implant' ? +est.axis_wavefront_max_deg
      : +est.axis_positive_cylinder_deg;
    return {
      cylD: Math.abs(+est.cyl_D), alignmentAxisDeg: Number.isFinite(axis) ? axis : null,
      leastPowerMeridianDeg: Number.isFinite(axis) ? axis : null,
      highPowerMeridianDeg: Number.isFinite(axis) ? (axis + 90) % 180 : null,
      cSin_um: +est.c3_um, cCos_um: +est.c5_um,
      radiusMm: Number.isFinite(+est.pupil_radius_mm) ? +est.pupil_radius_mm : +grid.R_mm,
      fitMethod: est.astig_fit_method || null,
      fitOrder: est.astig_fit_max_order || fitMaxOrder,
      role: role
    };
  }

  function _implantPhaseOnDomain(dom, coeffs) {
    var out = new Float64Array(dom.N);
    for (var i = 0; i < dom.N; i++) out[i] = dom.grid.mask[i] ? 0 : NaN;
    for (var k = 0; k < coeffs.length; k++) {
      var c = +coeffs[k] || 0;
      if (!c) continue;
      var b = dom.basis[k];
      for (var j = 0; j < dom.N; j++) if (dom.grid.mask[j]) out[j] += c * b[j];
    }
    if (dom.outside) {
      for (var q = 0; q < dom.N; q++) if (dom.outside[q]) out[q] = NaN;
    }
    return out;
  }

  // Primary cylinder audit at the ACTUAL transported IOL-plane beam. This is
  // the number comparable with AIOLsci/AItoric and with a toric IOL label.
  // The intrinsic rho² curvature on the 6-mm optic is retained as a separate
  // manufacturing descriptor because a Z(2/4/6,±2) freeform has no unique
  // aperture-independent cylinder.
  function _implantCylinderAudit(domains, modes, coeffs, intrinsic) {
    var fitMaxOrder = 2;
    for (var km = 0; km < modes.length; km++) {
      if (Number.isFinite(+modes[km].n)) fitMaxOrder = Math.max(fitMaxOrder, +modes[km].n);
    }
    fitMaxOrder = Math.min(8, fitMaxOrder);
    var rows = [];
    for (var d = 0; d < domains.length; d++) {
      var dom = domains[d];
      var implant = _measureCylinderField(
        _implantPhaseOnDomain(dom, coeffs), dom.grid, 'implant', fitMaxOrder);
      var cornea = (dom.propInfo && dom.propInfo.transportedCornealAstigmatism)
        || _measureCylinderField(dom.W0, dom.grid, 'cornea', fitMaxOrder);
      var source = dom.propInfo && dom.propInfo.sourceCornealAstigmatism;
      var residualCyl = NaN;
      if (implant && cornea && Number.isFinite(cornea.cSin_um) && Number.isFinite(implant.cSin_um)) {
        var R = cornea.radiusMm || dom.grid.R_mm;
        residualCyl = 4 * Math.sqrt(6) * Math.hypot(
          cornea.cSin_um + implant.cSin_um,
          cornea.cCos_um + implant.cCos_um) / (R * R);
      }
      var measuredMag = source && cornea && source.cylD > 1e-9 ? cornea.cylD / source.cylD : NaN;
      var carrierMag = dom.propInfo && dom.propInfo.astigMagnification;
      rows.push({
        domain: dom.label, weight: dom.weight, pupilDiameterMm: dom.pupilMm,
        iolPlaneRadiusMm: +dom.grid.R_mm, implant: implant, transportedCornea: cornea,
        sourceCornea: source || null, residualCylinderD: residualCyl,
        axisMismatchDeg: implant && cornea
          ? _axisDistanceDeg(implant.alignmentAxisDeg, cornea.alignmentAxisDeg) : NaN,
        measuredCornealToIOLMagnification: measuredMag,
        transportCarrierMagnification: Number.isFinite(+carrierMag) ? +carrierMag : null,
        propagationMethod: dom.propInfo && dom.propInfo.method
      });
    }
    var primary = null;
    rows.forEach(function (r) { if (!primary || r.weight > primary.weight) primary = r; });
    return { primary: primary, domains: rows, fitMaxOrder: fitMaxOrder,
      intrinsicParaxialOnFullOptic: intrinsic };
  }

  // ── Optic-frame geometry (EXACT sampleImplant pose projection) ────
  function _opticFrameCoords(grid, pose) {
    var N = grid.gridN * grid.gridN;
    var X = grid.XWorld || grid.X;
    var Y = grid.YWorld || grid.Y;
    var U = new Float64Array(N), V = new Float64Array(N);
    var hasPose = (typeof hasNonZeroIOLPose === 'function') ? hasNonZeroIOLPose(pose)
      : !!(pose && (pose.decXmm || pose.decYmm || pose.rotDeg || pose.tiltXdeg || pose.tiltYdeg));
    if (!hasPose || typeof buildIOLPoseMatrix !== 'function') {
      for (var i = 0; i < N; i++) { U[i] = X[i]; V[i] = Y[i]; }
      return { U: U, V: V };
    }
    var pm = buildIOLPoseMatrix(pose);
    var ex = pm.ex, ey = pm.ey, ez = pm.ez, ez2 = ez[2];
    if (Math.abs(ez2) < 1e-9) ez2 = 1e-9;
    for (var j = 0; j < N; j++) {
      var gx = X[j] - pm.decXmm;
      var gy = Y[j] - pm.decYmm;
      var gz = -(ez[0] * gx + ez[1] * gy) / ez2;
      U[j] = gx * ex[0] + gy * ex[1] + gz * ex[2];
      V[j] = gx * ey[0] + gy * ey[1] + gz * ey[2];
    }
    return { U: U, V: V };
  }

  // ── R11 — SOURCE-WORLD → TARGET-WORLD ALIGNMENT (ray-bundle path) ──
  //
  // On the 'iol_plane_raybundle' transport the simulation does NOT sum the
  // implant map on the corneal grid. composeCombinedField() (analysis/
  // iolPlaneAstigPhysicalFocusV1.js) builds the target-world coordinates of
  // the transported beam,
  //     XWorldTarget[i] = grid.X[i] + beamCenterWorld.x
  // and RESAMPLES the posed implant map — which sampleImplant() produced on
  // the SOURCE world grid (grid.XWorld / grid.YWorld) — onto them by bilinear
  // interpolation (_alignPosedOPDToTargetWorld → _sampleWorld). A target node
  // whose 2x2 source stencil is incomplete becomes NaN and drops out of the
  // combined mask.
  //
  // Because the resampling is LINEAR, it can be applied to the Zernike basis
  // columns once, at domain preparation, instead of to every candidate: the
  // designer then scores exactly the field the simulation composes, including
  // the one-node erosion the resampling produces at the support boundary. The
  // geometry below is byte-for-byte the one in _regularGridMeta/_sampleWorld.
  function _regularMeta(X, Y, n) {
    if (!X || !Y || X.length !== n * n || Y.length !== n * n || n < 2) return null;
    var x0 = +X[0], y0 = +Y[0], dx = +X[1] - x0, dy = +Y[n] - y0;
    if (![x0, y0, dx, dy].every(Number.isFinite)) return null;
    if (Math.abs(dx) < 1e-12 || Math.abs(dy) < 1e-12) return null;
    var tol = 1e-7 * Math.max(1, Math.abs(x0), Math.abs(y0), Math.abs(dx), Math.abs(dy));
    for (var iy = 0; iy < n; iy++) {
      for (var ix = 0; ix < n; ix++) {
        var k = iy * n + ix;
        if (!Number.isFinite(+X[k]) || !Number.isFinite(+Y[k])
            || Math.abs(+X[k] - (x0 + ix * dx)) > tol
            || Math.abs(+Y[k] - (y0 + iy * dy)) > tol) return null;
      }
    }
    return { x0: x0, y0: y0, dx: dx, dy: dy, n: n };
  }

  function _alignOperator(XWsrc, YWsrc, XLoc, YLoc, n, bcx, bcy) {
    var meta = _regularMeta(XWsrc, YWsrc, n);
    if (!meta) return null;
    var N = n * n;
    var k0 = new Int32Array(N), w = new Float64Array(4 * N), oob = new Uint8Array(N);
    for (var i = 0; i < N; i++) {
      var fx = (XLoc[i] + bcx - meta.x0) / meta.dx;
      var fy = (YLoc[i] + bcy - meta.y0) / meta.dy;
      var ix = Math.floor(fx), iy = Math.floor(fy);
      if (!(ix >= 0 && iy >= 0 && ix < n - 1 && iy < n - 1)) { oob[i] = 1; k0[i] = -1; continue; }
      var tx = fx - ix, ty = fy - iy;
      k0[i] = iy * n + ix;
      w[4 * i]     = (1 - tx) * (1 - ty);
      w[4 * i + 1] = tx * (1 - ty);
      w[4 * i + 2] = (1 - tx) * ty;
      w[4 * i + 3] = tx * ty;
    }
    return { k0: k0, w: w, oob: oob, n: n, meta: meta, bcx: bcx, bcy: bcy };
  }

  // Basis matrix: one Float64Array(N) per mode, evaluated at optic-frame
  // coordinates normalized on the FULL 6-mm optic (R = 3 mm).
  //
  // R2 (external audit 2026-07-31, P1-2) — NO ρ>1 CLAMP. A pupil ray that
  // lands beyond the optic edge sees NO LENS: sampleImplant() returns NaN
  // there (core/optics.js, bilinearInterp out-of-grid), psfFromWavefront()
  // counts it, and the clinical consumers block above 0.5 % of the mask.
  // Clamping to ρ=1 used to score those rays with the optic-edge value,
  // producing a finite, optimistic design score for a configuration whose
  // re-simulation is blocked. We now return an explicit `outside` mask that
  // _composeTotal() turns into NaN — byte-for-byte the same coverage the
  // simulation will see — plus the ratio used to gate the whole design.
  function _basisMatrix(grid, pose, modes, align) {
    var N = grid.gridN * grid.gridN;
    var uv = _opticFrameCoords(grid, pose);
    var zfn = _G('zernikeOSA');
    if (!zfn) throw new Error('zernikeOSA unavailable');
    var out = [];
    var outside = new Uint8Array(N);
    var outsideOptic = 0, maskN = 0;
    for (var k = 0; k < modes.length; k++) out.push(new Float64Array(N));

    // Source-frame evaluation. With an alignment operator the source map must
    // exist on EVERY node — sampleImplant() ignores the pupil mask too — because
    // a target node inside the beam can borrow from a source node outside it.
    var srcOutside = new Uint8Array(N);
    for (var i = 0; i < N; i++) {
      if (!align && !grid.mask[i]) continue;
      var u = uv.U[i], v = uv.V[i];
      // Availability = exactly what sampleImplant() will deliver on the
      // synthesized 6-mm grid (bilinear stencil entirely on the optic).
      if (!_opticSampleAvailable(u, v)) {
        srcOutside[i] = 1;
        continue;                        // basis stays 0; _composeTotal writes NaN
      }
      var rho = Math.hypot(u, v) / OPTIC_R_MM;
      var th = Math.atan2(v, u);
      for (var k2 = 0; k2 < modes.length; k2++) {
        out[k2][i] = zfn(modes[k2].n, modes[k2].m, rho, th);
      }
    }

    if (!align) {
      for (var q = 0; q < N; q++) {
        if (!grid.mask[q]) continue;
        maskN++;
        if (srcOutside[q]) { outside[q] = 1; outsideOptic++; }
      }
      return {
        basis: out, outside: outside,
        outsideOptic: outsideOptic, maskN: maskN,
        outsideRatio: maskN > 0 ? (outsideOptic / maskN) : 0,
        uv: uv, aligned: false
      };
    }

    // Target frame: one bilinear resample per column, plus the availability
    // rule _sampleWorld() enforces (any NaN corner ⇒ NaN).
    var n = grid.gridN;
    var tgt = [];
    for (var kt = 0; kt < modes.length; kt++) tgt.push(new Float64Array(N));
    for (var t = 0; t < N; t++) {
      if (!grid.mask[t]) continue;
      maskN++;
      var kk = align.k0[t];
      if (align.oob[t] || kk < 0) { outside[t] = 1; outsideOptic++; continue; }
      var s0 = kk, s1 = kk + 1, s2 = kk + n, s3 = kk + n + 1;
      if (srcOutside[s0] || srcOutside[s1] || srcOutside[s2] || srcOutside[s3]) {
        outside[t] = 1; outsideOptic++; continue;
      }
      var w0 = align.w[4 * t], w1 = align.w[4 * t + 1],
          w2 = align.w[4 * t + 2], w3 = align.w[4 * t + 3];
      for (var kc = 0; kc < modes.length; kc++) {
        var b = out[kc];
        tgt[kc][t] = w0 * b[s0] + w1 * b[s1] + w2 * b[s2] + w3 * b[s3];
      }
    }
    return {
      basis: tgt, outside: outside,
      outsideOptic: outsideOptic, maskN: maskN,
      outsideRatio: maskN > 0 ? (outsideOptic / maskN) : 0,
      uv: uv, aligned: true
    };
  }

  function _coverageError(label, ratio) {
    return new Error('Optic coverage violated on the ' + label + ' domain: ' +
      (100 * ratio).toFixed(2) + ' % of the pupil falls outside the ' +
      OPTIC_DIAM_MM.toFixed(1) + '-mm optic at the predicted pose, i.e. ' +
      (100 - 100 * ratio).toFixed(2) + ' % coverage. The simulation refuses any ' +
      'pupil below ' + SIM_MIN_COVERAGE_PCT + ' % implant coverage and would ' +
      'silently drop this pupil from the through-focus and optotype matrices. ' +
      'Reduce the pupil diameter, reduce the decentration/tilt, or design on a ' +
      'larger optic.');
  }

  // Physical IOL plane, resolved exactly like the simulation
  // (_r267ResolvePhysicalIOLPlane), with the app's own ACD fallbacks.
  function _resolveIOLPlane(cfg) {
    var d = NaN, src = 'unresolved';
    var planeFn = _G('_r267ResolvePhysicalIOLPlane');
    if (planeFn) {
      try {
        var pl = planeFn(cfg);
        if (pl && pl.ok) { d = pl.ELP_mm; src = pl.source; }
      } catch (e) {}
    }
    if (!Number.isFinite(d)) {
      [['cfg.zernikeACD_mm', cfg && cfg.zernikeACD_mm],
       ['cfg.zernikeACDmm', cfg && cfg.zernikeACDmm]].forEach(function (c) {
        if (!Number.isFinite(d) && Number.isFinite(+c[1]) && +c[1] > 0) {
          d = +c[1]; src = c[0];
        }
      });
    }
    if (!Number.isFinite(d)) {
      var acdEl = (typeof document !== 'undefined') ? document.getElementById('cfgZernikeACD') : null;
      var acdV = acdEl ? parseFloat(acdEl.value) : NaN;
      if (Number.isFinite(acdV) && acdV > 0) { d = acdV; src = 'DOM#cfgZernikeACD'; }
    }
    if (!Number.isFinite(d) || !(d > 0)) return { ok: false, reason: 'physical_iol_plane_unresolved' };
    return { ok: true, ELP_mm: d, source: src };
  }

  // ── Per-domain preparation ────────────────────────────────────────
  function _prepareDomain(label, pupilMm, center, dCfg, modes, weight) {
    var cfg = dCfg.cfg;
    var grid = buildPupilGrid(pupilMm, cfg.gridN, { dx: center.dx, dy: center.dy });
    grid.R_mm = pupilMm / 2;
    var N = cfg.gridN * cfg.gridN;
    var _auditFitMaxOrder = 2;
    for (var _am = 0; _am < modes.length; _am++) {
      if (Number.isFinite(+modes[_am].n)) {
        _auditFitMaxOrder = Math.max(_auditFitMaxOrder, +modes[_am].n);
      }
    }
    _auditFitMaxOrder = Math.min(8, _auditFitMaxOrder);

    // Same corneal-input sequence as Run Simulations: select the smallest
    // usable OPDScan entry that covers this pupil, then apply the planned SIA
    // before any cornea→IOL transport. getCurrentCorneaResult() is deliberately
    // a pure router and does not perform either operation itself.
    var selectWF = _G('ensureBestWavefrontSelected');
    if (selectWF && typeof APP !== 'undefined' && APP.appState) selectWF(grid);
    var corneaRes = getCurrentCorneaResult(grid, cfg);
    var sia = root && root.siaModel;
    if (sia && typeof sia.applySiaToCorneaResultFromDOM === 'function') {
      corneaRes = sia.applySiaToCorneaResultFromDOM(corneaRes, grid, {});
    }
    var W = corneaRes && (corneaRes.opl_um || corneaRes.opd_um || corneaRes.W_um);
    if (!W || typeof W.length !== 'number') {
      throw new Error('Corneal OPD unavailable for the ' + label + ' domain — load a cornea first.');
    }

    // R6 (2026-07-31) — PROPAGATION METHOD CONTRACT.
    //
    // The designer mirrors #cfgPropagationMethod exactly: ray-slope full,
    // true IOL-plane ray-bundle, Dai, or no transport. Unsupported research
    // methods are refused rather than substituted. This block replaced the
    // historical behaviour that always applied Dai whatever the selector.
    //
    // Observed consequence on a real eye running the R428 measured-OPD
    // reference-sphere research path: that path builds its residual against a
    // natural image reference sphere with NO piston/tilt/defocus removal, so
    // the designed lens peaked at −0.65 D in the simulation while the designer
    // reported its peak at 0 D — the scores were simply not comparable.
    //
    // We refuse rather than produce a design the simulation will not reproduce.
    // A dCfg created by the designer is a frozen optical context. Replayers
    // (notably the pose panel) must not silently switch it when the Settings
    // selector changes after synthesis. Legacy/test callers without the two
    // snapshot fields retain the historical DOM lookup.
    var _runtimeProp = _runtimePropagationSelection();
    var _propEnabled = (typeof dCfg.propagationEnabled === 'boolean')
      ? dCfg.propagationEnabled : _runtimeProp.enabled;
    var _propMethod = dCfg.propagationMethod || _runtimeProp.method || 'iol_plane_raybundle';
    if (!_propEnabled) _propMethod = 'off';
    // AItoric5 still exposes getCurrentCorneaResult().opl_um in its historical
    // ray-trace OPL convention. The R462 adapter declares that boundary
    // explicitly; do not trust an older metadata label over the caller's
    // audited convention.
    var _sourceCorneaConvention = dCfg.sourceCorneaConvention
      || (corneaRes && corneaRes.opdConvention)
      || (W && W.opdConvention)
      || (_propMethod === 'iol_plane_raybundle'
        ? 'clinical_wavefront_um' : 'aiolsci_internal_opd_um');
    var _sourceClinicalAudit = _clinicalFieldForCylinder(W, _sourceCorneaConvention);
    var _sourceAstigAudit = _sourceClinicalAudit
      ? _measureCylinderField(_sourceClinicalAudit, grid, 'cornea', _auditFitMaxOrder)
      : null;
    var propInfo = { active: false, blocked: false, method: _propEnabled ? _propMethod : 'off' };
    // Non-null only on the ray-bundle path: the linear source-world →
    // target-world resampling the simulation applies to the posed implant map.
    var _rbAlign = null;

    if (!_propEnabled) {
      // Entrance-plane superposition — nothing to transport.
    } else if (_propMethod === 'rayslope_full') {
      // ── Supported reference: ray-slope full (Zemax-like) ───────────
      // Replicated from simulateResidualCase() so the designer sees exactly
      // the corneal field the simulation will use: same physical IOL plane
      // resolution, same K metadata, same propagator, same tightened
      // IOL-plane mask. This path keeps the low-order content (no PTD
      // stripping inside the propagator), preserving its full low-order field.
      var _prop = _G('propagateCorneaOPDFull')
        || (root.toricOptimizer && root.toricOptimizer.propagateCorneaOPDFull) || null;
      if (!_prop) {
        throw new Error('Propagation method "rayslope_full" is active but ' +
          'toricOptimizer.propagateCorneaOPDFull is not loaded — the designer ' +
          'refuses to fall back to an unpropagated cornea, which would not be ' +
          'what the simulation computes.');
      }
      // Physical IOL plane, resolved by the SAME helper the simulation uses.
      var _plane = _resolveIOLPlane(cfg);
      if (!_plane.ok) {
        throw new Error('Ray-slope full propagation is active but the physical IOL ' +
          'plane could not be resolved (no ELP, no ACD). The simulation would ' +
          'propagate over a distance the designer cannot reproduce — set the ELP / ' +
          'ACD in Settings, then re-run.');
      }
      var _dist = _plane.ELP_mm, _distSrc = _plane.source;
      var _K = { K_mean_D: undefined, K_flat_D: undefined, K_steep_D: undefined, source: undefined };
      var _kFn = _G('_r303ResolveCornealKMetadata');
      if (_kFn) { try { _K = _kFn(cfg) || _K; } catch (e) {} }

      var _rs = _prop(W, grid, _dist, {
        biometry: (cfg && cfg.biometry) || {},
        K_mean_D: _K.K_mean_D, K_flat_D: _K.K_flat_D, K_steep_D: _K.K_steep_D,
        K_source_hint: _K.source,
        mediumRefractiveIndex: (cfg && (cfg.nAq || cfg.n_aq)) || 1.336
      });
      if (!_rs || !_rs.opd || !_rs.mask) {
        throw new Error('Ray-slope full propagation failed on the ' + label +
          ' domain — the designer refuses to score an unpropagated cornea while ' +
          'the simulation propagates.');
      }
      W = _rs.opd;
      grid.mask = _rs.mask;
      if (Number.isFinite(_rs.R_iol_mm)) grid.R_mm = _rs.R_iol_mm;
      propInfo = {
        active: true, method: 'rayslope_full',
        R_iol_mm: _rs.R_iol_mm, ELP_mm: _dist, ELPSource: _distSrc,
        shrinkage_pct: _rs.shrinkage_pct
      };
    } else if (_propMethod === 'iol_plane_raybundle') {
      // ── R11 — IOL-plane ray-bundle (AIOLsci R267 v1), the default ────
      //
      // The simulation does NOT sum cornea + implant on this path. It calls
      // AIOLsciAstigPhysicalFocusV1.composeCombinedField(), which:
      //   1. transports the cornea with the TRUE double-surface ray bundle
      //      (corneaIOLPlaneRayLanding → propagateCorneaOPD_raybundle,
      //      requireTrueRayBundle + requireClinicalWConvention),
      //   2. resamples the posed implant map from the SOURCE world grid onto
      //      the transported beam's target-world coordinates,
      //   3. sums them and removes piston/tilt/defocus ONCE from the sum,
      //   4. publishes that field as the residual (simulation.js: `residual =
      //      _r267PhysicalField.W_um`), swept through focus as usual.
      //
      // The designer reproduces steps 1–3 exactly. Step 1 is done once here;
      // step 2 is folded into the Zernike basis by _alignOperator() (it is
      // linear); step 3 is _composeTotal(), which already removes PTD from the
      // sum. Nothing about the frozen model is re-implemented: the same
      // landing function and the same transport kernel are called.
      //
      // SIGN CONTRACT. getCurrentCorneaResult() returns the canonical AIOLsci
      // internal/eikonal OPD used by implant composition. This transport alone
      // consumes clinical W=-OPL, so convert internal arrays once here; native
      // clinical test/research inputs pass through. The frozen main-simulation
      // composer performs the same declared conversion at its boundary.
      var _tpApi = (root.AIOLsciIOLPlaneTransport
        && root.AIOLsciIOLPlaneTransport.propagateCorneaOPD_raybundle)
        || _G('AIOLsciIOLPlaneTransportPropagate') || null;
      var _landFn = _G('corneaIOLPlaneRayLanding')
        || (root.opticsEngine && root.opticsEngine.corneaIOLPlaneRayLanding) || null;
      if (typeof _tpApi !== 'function') {
        throw new Error('Propagation method "IOL-plane ray-bundle" is active but the ' +
          'transport kernel (AIOLsciIOLPlaneTransport.propagateCorneaOPD_raybundle) is ' +
          'not loaded — the designer refuses to score an unpropagated cornea while the ' +
          'simulation propagates.');
      }
      if (typeof _landFn !== 'function') {
        throw new Error('Propagation method "IOL-plane ray-bundle" is active but the true ' +
          'ray-bundle landing (corneaIOLPlaneRayLanding) is not loaded. This path has no ' +
          'gradient fallback by contract, so the designer refuses rather than score a ' +
          'different physical model.');
      }
      var _planeRB = _resolveIOLPlane(cfg);
      if (!_planeRB.ok) {
        throw new Error('IOL-plane ray-bundle propagation is active but the physical IOL ' +
          'plane could not be resolved (no ELP, no ACD) — set the ELP / ACD in Settings, ' +
          'then re-run.');
      }
      var _landing = null;
      try { _landing = _landFn(grid, cfg, _planeRB.ELP_mm); }
      catch (_eLand) {
        throw new Error('The true ray-bundle landing threw on the ' + label + ' domain: ' +
          String(_eLand && _eLand.message) + '. The simulation would be blocked the same way.');
      }
      if (!_landing || !_landing.ok) {
        throw new Error('The true ray-bundle landing failed on the ' + label + ' domain (' +
          ((_landing && _landing.reason) || 'unknown') + '). The simulation refuses this ' +
          'configuration too (iol_plane_raybundle_failed_closed), so there is nothing ' +
          'meaningful to design against.');
      }
      var _inputConvRB = dCfg.sourceCorneaConvention
        || (corneaRes && corneaRes.opdConvention)
        || (W && W.opdConvention) || 'clinical_wavefront_um';
      var _clinicalRB = _inputConvRB === 'clinical_wavefront_um'
        || _inputConvRB === 'canonical_opd_um'
        || _inputConvRB === 'clinical_W_equals_minus_OPL';
      var _internalRB = _inputConvRB === 'aiolsci_internal_opd_um'
        || _inputConvRB === 'dai_legacy_eikonal_opd_um'
        || _inputConvRB === 'geometric_opl_um'
        || _inputConvRB === 'raytrace_opl_um'
        || _inputConvRB === 'phase_screen_geometric_opl_um';
      if (!_clinicalRB && !_internalRB) {
        throw new Error('Unknown corneal OPD convention for IOL-plane transport: ' + _inputConvRB);
      }
      var _WClinicalRB = W;
      if (_internalRB) {
        _WClinicalRB = new Float64Array(W.length);
        for (var _ciRB = 0; _ciRB < W.length; _ciRB++) {
          _WClinicalRB[_ciRB] = Number.isFinite(W[_ciRB]) ? -W[_ciRB] : NaN;
        }
      }
      propInfo.sourceCornealAstigmatism = _sourceAstigAudit
        || _measureCylinderField(_WClinicalRB, grid, 'cornea', _auditFitMaxOrder);
      var _tr = _tpApi(_WClinicalRB, { X: grid.X, Y: grid.Y, mask: grid.mask },
        _planeRB.ELP_mm, {
          nAq: (cfg && (cfg.nAq || cfg.n_aq)) || 1.336,
          keepInputGrid: true,
          landing: _landing,
          requireTrueRayBundle: true,
          requireClinicalWConvention: true
        });
      if (!_tr || !_tr.ok) {
        throw new Error('IOL-plane ray-bundle transport failed on the ' + label +
          ' domain (' + ((_tr && _tr.reason) || 'unknown') + '). The simulation fails ' +
          'closed on the same condition; the designer refuses to substitute another ' +
          'transport behind your back.');
      }
      if (!_tr.usedRayBundle || !_tr.usedTrueOPL) {
        throw new Error('IOL-plane ray-bundle transport ran WITHOUT the true ray bundle / ' +
          'true target-plane OPL on the ' + label + ' domain. composeCombinedField() ' +
          'refuses exactly this case (fail_closed_transport_without_true_ray_bundle), so ' +
          'the design would not be reproducible.');
      }
      var _bc = _tr.beamCenterWorld_mm || _landing.beamCenterWorld_mm || null;
      if (!_bc || !Number.isFinite(+_bc.x) || !Number.isFinite(+_bc.y)) {
        throw new Error('The transported beam centre in world coordinates is undefined on ' +
          'the ' + label + ' domain — the implant map cannot be placed on the beam, and ' +
          'composeCombinedField() refuses the same case (missing_target_beam_center_world).');
      }
      _rbAlign = _alignOperator(grid.XWorld || grid.X, grid.YWorld || grid.Y,
        grid.X, grid.Y, grid.gridN, +_bc.x, +_bc.y);
      if (!_rbAlign) {
        throw new Error('The source world grid is not regular, so the posed implant map ' +
          'cannot be resampled onto the transported beam the way composeCombinedField() ' +
          'does (source_world_grid_not_regular).');
      }
      W = _tr.opd;
      grid.mask = _tr.mask;
      if (Number.isFinite(_tr.R_iol_mm)) grid.R_mm = _tr.R_iol_mm;
      propInfo = {
        active: true, method: 'iol_plane_raybundle',
        modelVersion: _tr.modelVersion,
        R_iol_mm: _tr.R_iol_mm, R_corneal_mm: _tr.R_corneal_mm,
        ELP_mm: _planeRB.ELP_mm, ELPSource: _planeRB.source,
        shrinkage_pct: _tr.shrinkage_pct,
        beamCenterWorld_mm: { x: +_bc.x, y: +_bc.y },
        rayCoverage_pct: Number.isFinite(+_landing.rayCoverage_pct) ? +_landing.rayCoverage_pct : null,
        astigMagnification: (_tr.carrier && _tr.carrier.astigMagnification) || null,
        sourceCornealAstigmatism: propInfo.sourceCornealAstigmatism || null
      };
    } else if (_propMethod === 'dai') {
      // Optional Dai propagation to the IOL plane (fail-closed contract).
      if (typeof maybePropagateCornea === 'function') {
        var prop = maybePropagateCornea(W, grid);
        if (prop && prop.blocked) {
          throw new Error('Zernike propagation is enabled in Settings but BLOCKED (' +
            (prop.blockedReason || 'unknown') + ') — fix Settings or disable the toggle.');
        }
        if (prop && prop.active) {
          W = prop.opd;
          if (prop.mask) grid.mask = prop.mask;
          if (Number.isFinite(prop.R_iol_mm)) grid.R_mm = prop.R_iol_mm;
          propInfo = { active: true, method: 'dai', R_iol_mm: prop.R_iol_mm };
        }
      }
    } else {
      // The one transport the designer still does not model. 'iol_phase_reference'
      // builds its residual against a natural image reference sphere with NO
      // piston/tilt/defocus removal, so a design made here peaked at 0 D while
      // the simulation measured its peak at −0.65 D on a real eye.
      throw new Error('Propagation method "' + _propMethod + '" is a research path the ' +
        'Custom IOL designer does not model: the simulation rebuilds the focus reference ' +
        'itself (natural image reference sphere, no piston/tilt/defocus removal), so the ' +
        'design score and the simulated score would not describe the same optical system. ' +
        'Set Settings → Propagation method to "★ IOL-plane ray-bundle" (the default) or ' +
        '"Ray-slope full", both of which the designer reproduces exactly. Note this ' +
        'selector is remembered in your browser (localStorage "cfgPropagationMethod"), so ' +
        'it can differ from the app default without you having changed it in this session.');
    }

    var _corneaConvention = dCfg.sourceCorneaConvention
      || (corneaRes && corneaRes.opdConvention)
      || (W && W.opdConvention) || 'aiolsci_internal_opd_um';
    propInfo.corneaOPDConvention = _corneaConvention;
    propInfo.sourceCornealAstigmatism = propInfo.sourceCornealAstigmatism
      || _sourceAstigAudit || null;
    propInfo.plannedSIA = (corneaRes && corneaRes.plannedSIA) || null;
    propInfo.corneaSourceSignature = (corneaRes && corneaRes.corneaSourceSignature)
      || (W && W.corneaSourceSignature) || null;

    // R3 (2026-07-31) — THE CORNEA IS KEPT RAW.
    //
    // The delivered pipeline (simulateResidualCase, core/simulation.js) builds
    //     totalOPD = cornea + implant
    // and only THEN removes piston / tilt / defocus from that SUM
    // (buildResidualFromTotalOPDWithFocusMode). The previous implementation
    // removed PTD from the CORNEA ALONE and then added the pattern, so the
    // residual it scored kept the pattern's own piston/tilt/defocus — terms the
    // simulator subsequently discards.
    //
    // That let the optimizer buy score with a focus term that never survives:
    // on a 1 D astigmatic cornea the Strehl objective reported 0.352 while the
    // app delivered 0.063, because the winning candidate leaned on ~0.24 D of
    // residual defocus. The designer now scores exactly the residual the
    // simulator will evaluate — see _composeTotal().
    var W0 = new Float64Array(N);
    for (var i = 0; i < N; i++) {
      W0[i] = (grid.mask[i] && Number.isFinite(W[i])) ? W[i] : NaN;
    }
    // The ray-bundle kernel returns clinical W=-OPL even when its source was
    // the legacy internal/eikonal array. Other propagation paths retain their
    // input convention and are converted only for this diagnostic fit.
    var _targetAuditConvention = _propMethod === 'iol_plane_raybundle'
      ? 'clinical_wavefront_um' : _corneaConvention;
    var _targetClinicalAudit = _clinicalFieldForCylinder(W0, _targetAuditConvention);
    propInfo.transportedCornealAstigmatism = _targetClinicalAudit
      ? _measureCylinderField(_targetClinicalAudit, grid, 'cornea', _auditFitMaxOrder)
      : null;

    if (dCfg.coverageProbe) {
      var bmProbe = _basisMatrix(grid, dCfg.pose, modes, _rbAlign);
      return {
        label: label, grid: grid, N: N, W0: W0, weight: weight,
        basis: bmProbe.basis, uv: bmProbe.uv, outside: bmProbe.outside,
        align: _rbAlign, aligned: !!bmProbe.aligned,
        outsideOptic: bmProbe.outsideOptic, maskN: bmProbe.maskN,
        outsideRatio: bmProbe.outsideRatio, propInfo: propInfo,
        pupilMm: pupilMm, center: center
      };
    }

    // R463 — use the exact COMMON optical support before constructing any
    // FFT/MTF workspace. composeCombinedField() in AIOLsci removes a target
    // node from its returned mask when the posed implant cannot be sampled at
    // that node. The designer previously left those nodes inside grid.mask and
    // merely wrote NaN into the candidate field later; psfFromWavefront then
    // warned about an unsafe reduced sub-aperture even though the missing edge
    // nodes were deterministic and identical for every candidate. Tightening
    // the mask here makes the optimisation and the production composer use the
    // same support, with no NaN hidden inside the declared pupil.
    var bm = _basisMatrix(grid, dCfg.pose, modes, _rbAlign);
    if (bm.outsideRatio > MAX_OUTSIDE_OPTIC_RATIO) {
      throw _coverageError(label, bm.outsideRatio);
    }
    if (bm.outsideOptic > 0) {
      for (var _ms = 0; _ms < N; _ms++) {
        if (bm.outside[_ms]) {
          grid.mask[_ms] = 0;
          W0[_ms] = NaN;
        }
      }
    }

    // Optical support for the classic metric path.
    var apod = (typeof buildSCEApod === 'function') ? buildSCEApod(grid, cfg) : null;
    var wsFn = _G('createFFTWorkspaceSafe') || _G('createFFTWorkspace');
    var ws = wsFn ? wsFn(cfg.gridN, cfg.padFactor, 'customIOL:' + label) : null;
    var sup = prepareOpticsSupport(grid, cfg, apod, ws);
    var buffers = {
      r2: precomputeR2(grid.X, grid.Y, N),
      W: new Float64Array(N),
      psfPoly: sup.poly ? new Float64Array(sup.m * sup.m) : null,
      tmpResamp: sup.poly ? new Float64Array(sup.m * sup.m) : null
    };

    // AItoric4 CSF evaluator support (worst-meridian CSF-weighted MTFa).
    var tef = root.toricEvaluatorFull || null;
    var tefCfg = null, tefSup = null;
    if (tef && tef._internals && dCfg.metric === 'csfMtfa') {
      tefCfg = Object.assign({}, cfg, {
        wavelength_um: (Number.isFinite(cfg.wavelength) ? cfg.wavelength * 1e-3 : 0.555),
        stripDefocus: false,        // vergence term must NOT be refocused away
        inputAlreadyFocusNormalized: true,
        sceFromCfg: true,
        mtfaMaxCyDeg: 30, mtfaStepCyDeg: 1.0, mtfaAngleStepDeg: 10, mtfaUseCSF: true
      });
      tefSup = tef._internals.buildSupport(grid, tefCfg);
    }

    // R3 — fail fast rather than silently scoring a DIFFERENT metric. Without
    // the AItoric4 evaluator the CSF-weighted path is unavailable, and
    // _metricAtVergence would quietly fall through to plain MTFa: the run would
    // succeed while measuring something the user did not ask for. (_onRun
    // downgrades explicitly, with a visible warning, before reaching here.)
    if (dCfg.metric === 'csfMtfa' && !(tef && tefSup)) {
      throw new Error('The CSF-weighted MTFa metric requires the AItoric4 evaluator ' +
        '(toricEvaluatorFull), which is not loaded. Choose another metric rather than ' +
        'scoring a substitute silently.');
    }

    return {
      label: label, grid: grid, N: N, W0: W0, weight: weight,
      apod: apod, ws: ws, sup: sup, buffers: buffers,
      tef: tef, tefCfg: tefCfg, tefSup: tefSup,
      basis: bm.basis, uv: bm.uv, outside: bm.outside, align: _rbAlign, aligned: !!bm.aligned,
      outsideOptic: bm.outsideOptic, maskN: bm.maskN, outsideRatio: bm.outsideRatio,
      propInfo: propInfo,
      pupilMm: pupilMm, center: center,
      _tmpTotal: new Float64Array(N),
      _tmpVerg: new Float64Array(N)
    };
  }

  // ── Metric evaluation ─────────────────────────────────────────────
  // Build the residual EXACTLY as the delivered pipeline does:
  //   total    = cornea + implant                        (raw sum)
  //   residual = total − PTD(total)                      (focus normalisation)
  // R3 (2026-07-31) — the PTD removal now happens on the SUM, per candidate,
  // like simulateResidualCase(). Any piston / tilt / defocus the pattern
  // carries is therefore discarded during the search too, so the optimizer can
  // no longer win score on a focus term the simulator will strip.
  function _composeTotal(dom, coeffs) {
    var t = dom._tmpTotal, W0 = dom.W0, N = dom.N;
    t.set(W0);
    for (var k = 0; k < coeffs.length; k++) {
      var c = coeffs[k];
      if (!c) continue;
      var b = dom.basis[k];
      for (var i = 0; i < N; i++) t[i] += c * b[i];
    }
    // R2 (P1-2) — no lens beyond the optic edge ⇒ NaN, identical to what
    // sampleImplant() hands the PSF. Kept inside the mask so the coverage
    // guards downstream see the true sub-aperture.
    var out = dom.outside;
    if (out) { for (var j = 0; j < N; j++) if (out[j]) t[j] = NaN; }

    var ptdFn = _G('fitPistonTiltDefocus');
    if (!ptdFn) {
      // Never silently skip the focus normalisation: without it the designer
      // would score a residual the simulator does not evaluate (the R3 defect).
      throw new Error('fitPistonTiltDefocus is unavailable — the focus normalisation ' +
        'that makes the design match the simulation cannot be applied.');
    }
    var ptd = ptdFn(t, dom.grid.X, dom.grid.Y, dom.grid.mask, N);
    var fit = ptd.fit;
    for (var q = 0; q < N; q++) {
      t[q] = (dom.grid.mask[q] && Number.isFinite(t[q])) ? (t[q] - fit[q]) : NaN;
    }
    return t;
  }

  function _metricAtVergence(dom, total, L, dCfg) {
    // R2 (P1-2) — the CSF/AItoric4 path does not surface a NaN ratio of its
    // own, so the optic-coverage contract is enforced here for every metric.
    // The classic path additionally keeps its own psfNanRatio guard below.
    if (dom.outsideRatio > MAX_OUTSIDE_OPTIC_RATIO) return NaN;
    if (dCfg.metric === 'csfMtfa' && dom.tef && dom.tefSup) {
      // The AItoric4 evaluator is monochromatic. When the shared application
      // configuration is polychromatic, build the SAME incoherent spectral PSF
      // as Run Simulations, then apply only AItoric4's directional/CSF readout
      // to the resulting MTF. This keeps spectral physics and LCA identical
      // while preserving the requested worst-meridian objective.
      if (dom.sup && dom.sup.poly) {
        var polyFn = _G('computePolyPSFAtVergence');
        var metricFn = _G('computeMetricsFromPSF');
        var worstFn = dom.tef._internals && dom.tef._internals.worstMeridianMTFa;
        if (!polyFn || !metricFn || !worstFn) {
          throw new Error('Polychromatic CSF MTFa requires the shared spectral PSF/MTF pipeline.');
        }
        var psfPoly = polyFn(total, dom.grid, dCfg.cfg, L, dom.sup,
          dom.ws, dom.apod, dom.buffers);
        if (!psfPoly || (Number.isFinite(psfPoly._nanRatio) && psfPoly._nanRatio > 0.05)) return NaN;
        var shared = metricFn(psfPoly, dom.sup, dCfg.cfg, dom.ws);
        if (!shared || !shared.mtf) return NaN;
        var df = 1 / (dom.sup.m * dom.sup.dxRetMm);
        var mmPerDeg = dom.tefSup.mmPerDeg;
        var mer = worstFn(shared.mtf, dom.sup.m, df, mmPerDeg, dom.tefCfg);
        return mer && Number.isFinite(mer.worst) ? mer.worst : NaN;
      }
      var Wv = dom._tmpVerg;
      addVergenceOPDToBuffer(Wv, total, dom.buffers.r2, dom.N, L);
      var m = dom.tef._internals.opticalMetrics(Wv, dom.grid, dom.tefCfg, dom.tefSup);
      if (!m || m._blocked) return NaN;
      return m.MTFa;   // worst-meridian, CSF-weighted, [0,1]
    }
    // Classic pipeline (piston/tilt kept: identical for every candidate).
    var row = computeOpticalMetricsAtVergence(total, dom.grid, dCfg.cfg, L,
      dom.sup, dom.ws, dom.apod, dom.buffers);
    if (!row) return NaN;
    if (row.psfNanRatio > 0.05) return NaN;
    switch (dCfg.metric) {
      case 'strehl': return row.strehl;
      case 'vsotf': return row.vsotf;
      case 'mtfSlots': {
        var a = row.mtf20, b = row.mtf50, c = row.mtf100, s = 0, n = 0;
        if (Number.isFinite(a)) { s += a; n++; }
        if (Number.isFinite(b)) { s += b; n++; }
        if (Number.isFinite(c)) { s += c; n++; }
        return n ? s / n : NaN;
      }
      case 'mtfa':
      default: return row.mtfa;
    }
  }

  function _vergenceListForObjective(dCfg) {
    if (dCfg.objective === 'far') return [dCfg.vergA];
    var lo = Math.min(dCfg.vergA, dCfg.vergB);
    var hi = Math.max(dCfg.vergA, dCfg.vergB);
    // R2 (P2-1) — the DoF search window margin is now explicit and
    // configurable instead of a hard-coded ±0.75 D.
    if (dCfg.objective === 'dof') {
      var mg = Number.isFinite(dCfg.dofMargin) ? dCfg.dofMargin : 0.75;
      lo -= mg; hi += mg;
    }
    var out = [];
    for (var L = lo; L <= hi + 1e-9; L += dCfg.vergStep) out.push(+L.toFixed(4));
    return out;
  }

  // R2 (external audit 2026-07-31, P2-1) — the previous implementation summed
  // every segment above threshold, so two lobes separated by a sub-threshold
  // valley were reported as one continuous depth of field. A bifocal /
  // discontinuous solution could therefore win an objective whose clinical
  // meaning is "usable vision throughout the range".
  //
  // Report every continuous island. The clinical objective uses only the
  // island containing the configured anchor (0 D by default), so a near-only
  // lobe cannot win while silently abandoning distance vision.
  function _dofSpans(vergs, vals, thr, anchor) {
    anchor = Number.isFinite(anchor) ? anchor : 0;
    var intervals = [];
    for (var i = 1; i < vergs.length; i++) {
      var a = vals[i - 1], b = vals[i];
      var dl = vergs[i] - vergs[i - 1];
      var segLo = NaN, segHi = NaN;
      if (Number.isFinite(a) && Number.isFinite(b) && dl > 0) {
        var aAb = a >= thr, bAb = b >= thr;
        if (aAb && bAb) {
          segLo = vergs[i - 1]; segHi = vergs[i];
        } else if (aAb !== bAb) {
          var f = (thr - a) / (b - a);             // linear crossing
          var xc = vergs[i - 1] + f * dl;
          if (aAb) { segLo = vergs[i - 1]; segHi = xc; }
          else { segLo = xc; segHi = vergs[i]; }
        }
      }
      if (Number.isFinite(segLo) && Number.isFinite(segHi) && segHi > segLo) {
        var last = intervals.length ? intervals[intervals.length - 1] : null;
        if (last && segLo <= last.hi + 1e-9) last.hi = Math.max(last.hi, segHi);
        else intervals.push({ lo: segLo, hi: segHi });
      }
    }
    var cumulative = 0, contiguous = 0, bestLo = NaN, bestHi = NaN;
    var containingAnchor = 0, anchorLo = NaN, anchorHi = NaN;
    intervals.forEach(function (it) {
      var span = it.hi - it.lo;
      cumulative += span;
      if (span > contiguous) { contiguous = span; bestLo = it.lo; bestHi = it.hi; }
      if (anchor >= it.lo - 1e-9 && anchor <= it.hi + 1e-9) {
        containingAnchor = span; anchorLo = it.lo; anchorHi = it.hi;
      }
    });
    return {
      contiguous: contiguous, cumulative: cumulative, islands: intervals.length,
      lo: bestLo, hi: bestHi, containingAnchor: containingAnchor,
      anchor: anchor, anchorLo: anchorLo, anchorHi: anchorHi, intervals: intervals
    };
  }
  // Back-compat shim: the objective value = widest CONTIGUOUS span.
  function _dofSpan(vergs, vals, thr) { return _dofSpans(vergs, vals, thr).contiguous; }

  function _scoreDomain(dom, coeffs, dCfg, vergs) {
    // R2 (P1-2) — a pose that pushes the pupil off the optic yields no score
    // at all, never an optimistic finite one.
    if (dom.outsideRatio > MAX_OUTSIDE_OPTIC_RATIO) {
      return { S: -1, vals: vergs.map(function () { return NaN; }),
               blocked: 'optic_coverage', outsideRatio: dom.outsideRatio };
    }
    var total = _composeTotal(dom, coeffs);
    var vals = new Array(vergs.length);
    for (var i = 0; i < vergs.length; i++) vals[i] = _metricAtVergence(dom, total, vergs[i], dCfg);
    var S, dof = null;
    if (dCfg.objective === 'far') S = vals[0];
    else if (dCfg.objective === 'range') {
      S = Infinity;
      for (var j = 0; j < vals.length; j++) {
        if (!Number.isFinite(vals[j])) { S = NaN; break; }
        if (vals[j] < S) S = vals[j];
      }
    } else {
      dof = _dofSpans(vergs, vals, dCfg.threshold, dCfg.dofAnchorD);
      S = dof.containingAnchor;
    }
    return { S: Number.isFinite(S) ? S : -1, vals: vals, dof: dof };
  }

  // R2 (external audit 2026-07-31, P2-2) — a zero total weight used to be
  // silently replaced by 1, so every candidate scored 0 and an arbitrary
  // implant was still registered. The configuration is now rejected upstream
  // (_readDesignCfg) and defended here as well.
  function _weightSum(domains) {
    var w = 0;
    for (var d = 0; d < domains.length; d++) w += domains[d].weight;
    return w;
  }

  function _scoreCandidate(domains, coeffs, dCfg, vergs) {
    var wSum = _weightSum(domains);
    if (!(wSum > 0)) {
      throw new Error('Invalid pupil-domain weights: the active domains sum to ' +
        wSum + '. Give at least one active domain a strictly positive weight.');
    }
    var S = 0, perDomain = [];
    for (var d2 = 0; d2 < domains.length; d2++) {
      var r = _scoreDomain(domains[d2], coeffs, dCfg, vergs);
      perDomain.push(r);
      S += (domains[d2].weight / wSum) * r.S;
    }
    return { S: S, perDomain: perDomain };
  }

  // ── Least-squares seed (full wavefront pre-compensation) ──────────
  // R3 (2026-07-31) — the search used to start from zero (plus a cylinder-only
  // guess) and had to discover ~1 µm of correction by 0.15-µm steps. With a
  // near-flat objective such as Strehl that is close to blind, and the result
  // was a poor local optimum: on a 1 D astigmatic cornea the Strehl objective
  // only reached 0.21 while simply optimising MTFa reached 0.27.
  //
  // The correct starting point is available in closed form. The delivered
  // residual is  P·(W0 + B·c)  where P removes piston/tilt/defocus, so the
  // coefficients that minimise wavefront RMS solve the linear least-squares
  //     (BᵀB + λI) c = −Bᵀ W0        (columns and target both PTD-projected)
  // summed over the pupil domains with their weights. λ is a small Tikhonov
  // term: the 6-mm normalisation evaluated on a smaller pupil is
  // ill-conditioned by construction (external audit, answer 3), and this is
  // where that conditioning is handled rather than ignored.
  //
  // RMS minimisation is not the final objective, but it is an excellent seed:
  // the metric-specific pattern search then refines from a wavefront that is
  // already nearly corrected instead of from a blank one.
  function _projectOutPTD(field, dom) {
    var N = dom.N;
    var p = (_G('fitPistonTiltDefocus'))(field, dom.grid.X, dom.grid.Y, dom.grid.mask, N);
    var out = new Float64Array(N);
    for (var i = 0; i < N; i++) {
      out[i] = (dom.grid.mask[i] && Number.isFinite(field[i])) ? (field[i] - p.fit[i]) : 0;
    }
    return out;
  }

  // Solve A·x = b for a small symmetric system (Gauss with partial pivoting).
  function _solveSym(A, b, n) {
    var M = [];
    for (var r = 0; r < n; r++) {
      var row = new Float64Array(n + 1);
      for (var c = 0; c < n; c++) row[c] = A[r * n + c];
      row[n] = b[r];
      M.push(row);
    }
    for (var k = 0; k < n; k++) {
      var piv = k, best = Math.abs(M[k][k]);
      for (var r2 = k + 1; r2 < n; r2++) {
        var v = Math.abs(M[r2][k]);
        if (v > best) { best = v; piv = r2; }
      }
      if (best < 1e-14) continue;                 // singular direction → leave 0
      if (piv !== k) { var tmp = M[k]; M[k] = M[piv]; M[piv] = tmp; }
      var d = M[k][k];
      for (var c2 = k; c2 <= n; c2++) M[k][c2] /= d;
      for (var r3 = 0; r3 < n; r3++) {
        if (r3 === k) continue;
        var f = M[r3][k];
        if (!f) continue;
        for (var c3 = k; c3 <= n; c3++) M[r3][c3] -= f * M[k][c3];
      }
    }
    var x = new Float64Array(n);
    for (var i2 = 0; i2 < n; i2++) x[i2] = Number.isFinite(M[i2][n]) ? M[i2][n] : 0;
    return x;
  }

  // Returns { seed, colNorm[] } — colNorm is the PTD-projected norm of each
  // basis column, used to spot directions the focus normalisation annihilates.
  function _lsqSeed(domains, modes, dCfg) {
    var n = modes.length;
    var A = new Float64Array(n * n), b = new Float64Array(n);
    var colNorm = new Float64Array(n);
    var wSum = _weightSum(domains) || 1;

    for (var d = 0; d < domains.length; d++) {
      var dom = domains[d];
      var w = dom.weight / wSum;
      if (!(w > 0)) continue;
      var N = dom.N;
      var Pw = _projectOutPTD(dom.W0, dom);
      var cols = [];
      for (var k = 0; k < n; k++) cols.push(_projectOutPTD(dom.basis[k], dom));
      for (var k1 = 0; k1 < n; k1++) {
        var ck1 = cols[k1];
        var acc = 0;
        for (var i = 0; i < N; i++) {
          if (!dom.grid.mask[i] || (dom.outside && dom.outside[i])) continue;
          acc += ck1[i] * Pw[i];
        }
        b[k1] -= w * acc;                          // b = −Bᵀ W0
        var selfDot = 0;
        for (var k2 = k1; k2 < n; k2++) {
          var ck2 = cols[k2], a = 0;
          for (var j = 0; j < N; j++) {
            if (!dom.grid.mask[j] || (dom.outside && dom.outside[j])) continue;
            a += ck1[j] * ck2[j];
          }
          if (k2 === k1) selfDot = a;
          A[k1 * n + k2] += w * a;
          if (k2 !== k1) A[k2 * n + k1] += w * a;
        }
        // Column strength in PHYSICAL units: RMS wavefront change (µm) per 1 µm
        // of coefficient, on the samples actually scored. Unweighted, and the
        // strongest domain wins — a mode is only "null" if it does nothing
        // anywhere.
        var nEval = 0;
        for (var q = 0; q < N; q++) if (dom.grid.mask[q] && !(dom.outside && dom.outside[q])) nEval++;
        var rmsPerUm = Math.sqrt(Math.max(0, selfDot) / Math.max(1, nEval));
        if (rmsPerUm > colNorm[k1]) colNorm[k1] = rmsPerUm;
      }
    }

    // BOUNDED ridge regression.
    //
    // R5 (2026-07-31) — the Tikhonov term used to be a token λ = trace/n·1e-6,
    // and any coefficient the solution demanded beyond ±bound was simply
    // CLIPPED. On an irregular cornea with 42 modes on a 4.5-mm sub-pupil the
    // normal equations are badly conditioned, the ideal solution asks for
    // coefficients well past the bound, and clipping wrecked the seed: the
    // complete nMax=8 family scored WORSE than nMax=6 (Strehl 0.31 vs 0.42,
    // two coefficients pinned). λ is now raised until the solution fits inside
    // the bound on its own — the seed stays feasible instead of being
    // truncated, which is what ridge regression is for.
    var bound = dCfg.bound;
    var trace = 0;
    for (var t = 0; t < n; t++) trace += A[t * n + t];
    var lam0 = (trace / Math.max(1, n)) * 1e-6;
    var diag0 = new Float64Array(n);
    for (var t2 = 0; t2 < n; t2++) diag0[t2] = A[t2 * n + t2];

    function solveWith(lam) {
      for (var i = 0; i < n; i++) A[i * n + i] = diag0[i] + lam;
      var v = _solveSym(A, b, n);
      var mx = 0;
      for (var j = 0; j < n; j++) {
        if (!Number.isFinite(v[j])) { v[j] = 0; continue; }
        var a = Math.abs(v[j]);
        if (a > mx) mx = a;
      }
      return { x: v, max: mx };
    }

    var attempt = solveWith(lam0);
    var lam = lam0, tries = 0;
    while (attempt.max > bound && tries < 40) {
      lam = (lam > 0 ? lam * 4 : (trace / Math.max(1, n)) * 1e-6) || 1e-12;
      attempt = solveWith(lam);
      tries++;
    }
    var x = attempt.x;
    // Only if even a heavily regularised solution cannot fit (pathological
    // input) do we fall back to clipping — and we say so.
    var clipped = 0;
    for (var i2 = 0; i2 < n; i2++) {
      if (!Number.isFinite(x[i2])) x[i2] = 0;
      if (Math.abs(x[i2]) > bound) clipped++;
      x[i2] = Math.max(-bound, Math.min(bound, x[i2]));
    }

    // R5 — ATTAINABLE CEILING. The least-squares solution is the minimum-RMS
    // correction this mode family can produce, so its residual is the floor no
    // amount of searching can go below for far vision. Reporting it separates
    // the two very different reasons a design can disappoint:
    //   · residual already at the floor  → the MODE FAMILY is the limit
    //     (raise nMax, or switch from revolution+cylinder to complete);
    //   · residual well above the floor  → the SEARCH is the limit
    //     (raise the budget, or the metric is fighting the RMS objective).
    // Measured on the highest-weight domain.
    var ref = domains[0];
    for (var dd = 1; dd < domains.length; dd++) if (domains[dd].weight > ref.weight) ref = domains[dd];
    var capture = null;
    try {
      var Pw0 = _projectOutPTD(ref.W0, ref);
      var resid = new Float64Array(ref.N);
      for (var q = 0; q < ref.N; q++) resid[q] = Pw0[q];
      for (var kk = 0; kk < n; kk++) {
        if (!x[kk]) continue;
        var col = _projectOutPTD(ref.basis[kk], ref);
        for (var qq = 0; qq < ref.N; qq++) resid[qq] += x[kk] * col[qq];
      }
      var sT = 0, sR = 0, nn = 0;
      for (var t3 = 0; t3 < ref.N; t3++) {
        if (!ref.grid.mask[t3] || (ref.outside && ref.outside[t3])) continue;
        if (!Number.isFinite(Pw0[t3])) continue;
        sT += Pw0[t3] * Pw0[t3]; sR += resid[t3] * resid[t3]; nn++;
      }
      if (nn) {
        var rmsT = Math.sqrt(sT / nn), rmsR = Math.sqrt(sR / nn);
        capture = {
          domain: ref.label, pupilMm: ref.pupilMm,
          corneaRmsUm: rmsT, floorRmsUm: rmsR,
          capturedPct: rmsT > 0 ? 100 * (1 - rmsR / rmsT) : 0,
          clippedAtBound: clipped
        };
      }
    } catch (e) { capture = null; }

    return { seed: x, colNorm: colNorm, capture: capture };
  }

  // Modes annihilated by the focus normalisation carry no information: after
  // PTD removal their column is ~0, so moving them cannot change the residual.
  // Z(2,0) is the textbook case — it lies in span{1, r²}, exactly what the
  // simulator strips. Searching them only wastes the evaluation budget.
  //
  // The criterion is ABSOLUTE and physical: a mode is null when moving its
  // coefficient by the whole allowed bound changes the residual by less than
  // NULL_MODE_RMS_UM of RMS wavefront — i.e. far below anything optically
  // meaningful (λ/500). A relative criterion would misfire whenever every
  // column happens to be weak or strong together.
  // 5 nm RMS at the full coefficient bound = λ/111 at 555 nm: a wavefront
  // change that cannot move any image-quality metric (ΔStrehl ~ 3·10⁻³).
  // Measured margins on a tilted, decentred pose: Z(2,0) reaches 2 nm at the
  // bound (3·10⁻¹⁵ at zero tilt, where it is exactly in span{1, r²}), while
  // the weakest genuinely useful mode reaches ~0.5 µm — a factor 250 apart,
  // so the classification is not borderline.
  var NULL_MODE_RMS_UM = 5.0e-3;
  function _nullModeIndices(colNorm, modes, bound) {
    var b = Number.isFinite(bound) && bound > 0 ? bound : 1;
    var out = [];
    for (var k = 0; k < colNorm.length; k++) {
      if (!(colNorm[k] * b > NULL_MODE_RMS_UM)) out.push(k);
    }
    return out;
  }

  // ── Astigmatism seed (cylinder pre-compensation) ──────────────────
  function _astigSeed(dom, modes) {
    try {
      if (typeof fitZernikeModesOnOPD !== 'function') return null;
      var R = dom.grid.R_mm || dom.pupilMm / 2;
      var fit = fitZernikeModesOnOPD(dom.W0, dom.grid.X, dom.grid.Y, dom.grid.mask,
        dom.N, R, [{ n: 2, m: -2 }, { n: 2, m: 2 }]);
      if (!fit) return null;
      var cNeg = null, cPos = null;
      // fitZernikeModesOnOPD returns either an array aligned with modeList
      // or an object keyed 'n:m' — handle both defensively.
      if (Array.isArray(fit)) { cNeg = fit[0]; cPos = fit[1]; }
      else if (fit.coeffs && Array.isArray(fit.coeffs)) { cNeg = fit.coeffs[0]; cPos = fit.coeffs[1]; }
      else { cNeg = fit['2:-2']; cPos = fit['2:2']; }
      if (!Number.isFinite(cNeg) && cNeg && Number.isFinite(cNeg.value)) cNeg = cNeg.value;
      if (!Number.isFinite(cPos) && cPos && Number.isFinite(cPos.value)) cPos = cPos.value;
      if (!Number.isFinite(cNeg) || !Number.isFinite(cPos)) return null;
      // Rescale pupil-normalized coefficients to the 6-mm optic normalization
      // (pure n=2 radial scaling: c_optic = c_pupil · (R_optic/R_pupil)²).
      var s = Math.pow(OPTIC_R_MM / R, 2);
      var seed = new Float64Array(modes.length);
      for (var k = 0; k < modes.length; k++) {
        if (modes[k].n === 2 && modes[k].m === -2) seed[k] = -cNeg * s;
        if (modes[k].n === 2 && modes[k].m === 2) seed[k] = -cPos * s;
      }
      return seed;
    } catch (_) { return null; }
  }

  // Deterministic PRNG (same mulberry32 the toric Monte-Carlo uses) so a run
  // is exactly reproducible — a design that cannot be reproduced cannot be
  // audited.
  function _mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ── Pattern-search optimizer ──────────────────────────────────────
  // Multi-start coordinate pattern search + ITERATED LOCAL SEARCH.
  //
  // R2 (external audit 2026-07-31, P2-3) — the previous version ran its
  // seeds until each step schedule bottomed out and then returned, leaving a
  // large part of the budget unspent (2206 of 3000 evaluations on the 42-mode
  // family) while still 3.7 % short of the reachable optimum. Raising the
  // budget therefore did NOT improve the result: the search was schedule-
  // bound, not budget-bound. A deterministic perturb-and-re-descend phase now
  // consumes the remaining budget, so the objective is monotone in the budget
  // and converges. Every draw comes from a fixed seed: same inputs → same
  // design, byte for byte.
  async function _optimize(domains, modes, dCfg, onProgress) {
    var vergs = _vergenceListForObjective(dCfg);
    var nVar = modes.length;
    var evals = 0;
    var budget = dCfg.budget;
    var bound = dCfg.bound;
    var STEP0 = 0.15, STEP_MIN = 0.005;

    function evalCand(c) {
      evals++;
      return _scoreCandidate(domains, c, dCfg, vergs).S;
    }
    function clampInto(c) {
      for (var i = 0; i < nVar; i++) c[i] = Math.max(-bound, Math.min(bound, c[i]));
      return c;
    }

    var isNull = new Uint8Array(nVar);   // filled by phase 0 below
    var globalBest = null, globalBestS = -Infinity;
    function offer(c, S) {
      if (S > globalBestS) { globalBestS = S; globalBest = Float64Array.from(c); return true; }
      return false;
    }

    // One coordinate descent from `start`, shrinking the step until STEP_MIN
    // or the budget runs out. Returns the local optimum it reached.
    async function descend(start, startS, step0, phaseLabel) {
      var cur = clampInto(Float64Array.from(start));
      var curS = Number.isFinite(startS) ? startS : evalCand(cur);
      offer(cur, curS);
      var step = step0;
      while (step >= STEP_MIN && evals < budget) {
        var improved = false;
        for (var k = 0; k < nVar && evals < budget; k++) {
          if (isNull[k]) continue;          // annihilated by focus normalisation
          for (var dir = -1; dir <= 1 && evals < budget; dir += 2) {
            var cand = Float64Array.from(cur);
            cand[k] = Math.max(-bound, Math.min(bound, cand[k] + dir * step));
            if (cand[k] === cur[k]) continue;
            var Sc = evalCand(cand);
            if (Sc > curS + 1e-9) { cur = cand; curS = Sc; improved = true; break; }
          }
          if ((evals & 7) === 0) {
            if (onProgress) {
              onProgress(Math.min(99, 100 * evals / budget), globalBestS, evals, phaseLabel);
            }
            await _yield();
          }
        }
        offer(cur, curS);
        if (!improved) step *= 0.5;
      }
      return { coeffs: cur, S: curS };
    }

    // ── Phase 0 — closed-form least-squares pre-compensation ────────
    // Start from the coefficients that minimise wavefront RMS; the search then
    // refines them for the actual metric instead of discovering them.
    var lsq = null, nullIdx = [];
    try {
      lsq = _lsqSeed(domains, modes, dCfg);
      nullIdx = _nullModeIndices(lsq.colNorm, modes, dCfg.bound);
    } catch (e) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[customIOLTab] least-squares seed unavailable:', e && e.message);
      }
    }
    // Freeze directions the focus normalisation annihilates (Z(2,0) and any
    // other column that vanishes after PTD removal) — searching them is pure
    // budget waste, and their coefficient is meaningless in the delivered
    // residual.
    nullIdx.forEach(function (k) { isNull[k] = 1; });
    var nFree = nVar - nullIdx.length;

    // ── Phase 1 — informed multi-start ──────────────────────────────
    var seeds = [];
    if (lsq) seeds.push(lsq.seed);
    seeds.push(new Float64Array(nVar));
    var mesoDom = domains[domains.length - 1];
    var aSeed = _astigSeed(mesoDom, modes);
    if (aSeed && !lsq) seeds.push(aSeed);
    if (dCfg.objective !== 'far') {
      // EDOF-leaning seed: a touch of negative primary SA on top of the
      // RMS-optimal correction (depth of field needs controlled aberration,
      // not zero aberration).
      var saSeed = Float64Array.from(lsq ? lsq.seed : (aSeed || new Float64Array(nVar)));
      for (var k0 = 0; k0 < nVar; k0++) if (modes[k0].n === 4 && modes[k0].m === 0) saSeed[k0] -= 0.15;
      seeds.push(saSeed);
    }
    for (var s = 0; s < seeds.length && evals < budget; s++) {
      await descend(seeds[s], NaN, STEP0, 'seed ' + (s + 1) + '/' + seeds.length);
    }

    // ── Phase 2 — iterated local search on the remaining budget ─────
    // Perturb the incumbent, re-descend from a medium step, keep the best.
    // The perturbation amplitude decays, so the phase intensifies rather than
    // wandering. Deterministic seed ⇒ reproducible design.
    var rnd = _mulberry32(0xA101C05);
    var restart = 0;
    while (evals < budget) {
      restart++;
      var amp = 0.12 * Math.pow(0.75, Math.min(restart - 1, 8));   // 0.12 → 0.012 µm
      var trial = Float64Array.from(globalBest);
      // Perturb a random THIRD of the coefficients: enough to leave the basin,
      // little enough to keep the incumbent's structure.
      for (var t = 0; t < nVar; t++) {
        if (isNull[t]) continue;
        if (rnd() < 0.34) trial[t] += (2 * rnd() - 1) * amp;
      }
      var before = globalBestS;
      await descend(trial, NaN, Math.max(STEP_MIN * 4, amp), 'restart ' + restart);
      if (evals >= budget) break;
      // Nothing left to gain and the schedule is exhausted → stop early
      // rather than burn the budget on identical descents.
      if (restart >= 24 && globalBestS <= before + 1e-9) break;
    }

    if (onProgress) onProgress(100, globalBestS, evals, 'done');
    return {
      coeffs: globalBest, score: globalBestS, evals: evals,
      vergs: vergs, restarts: restart,
      nFree: nFree,
      frozenModes: nullIdx.map(function (k) { return modes[k].key; }),
      lsqSeedUsed: !!lsq,
      capture: lsq ? lsq.capture : null,
      saturated: (function () {
        var c = [];
        for (var i = 0; i < nVar; i++) {
          if (Math.abs(Math.abs(globalBest[i]) - bound) < 1e-9) c.push(modes[i].key);
        }
        return c;
      })()
    };
  }

  // ── Final 6-mm implant grid synthesis ─────────────────────────────
  function _buildImplantGrid(modes, coeffs, cfg) {
    var G = FINAL_GRID_N;
    var zfn = _G('zernikeOSA');
    var x = new Float64Array(G), y = new Float64Array(G);
    var half = OPTIC_R_MM;
    for (var i = 0; i < G; i++) { x[i] = -half + (2 * half) * i / (G - 1); y[i] = x[i]; }
    var w = new Float64Array(G * G);
    for (var iy = 0; iy < G; iy++) {
      for (var ix = 0; ix < G; ix++) {
        var idx = iy * G + ix;
        var r = Math.hypot(x[ix], y[iy]);
        if (r > half + 1e-12) { w[idx] = NaN; continue; }
        var rho = Math.min(1, r / half);
        var th = Math.atan2(y[iy], x[ix]);
        var v = 0;
        for (var k = 0; k < modes.length; k++) {
          if (!coeffs[k]) continue;
          v += coeffs[k] * zfn(modes[k].n, modes[k].m, rho, th);
        }
        w[idx] = v;
      }
    }
    var grid = {
      diameter: OPTIC_DIAM_MM, nx: G, ny: G, x: x, y: y, w: w,
      x0: x[0], y0: y[0],
      invDx: (G - 1) / (x[G - 1] - x[0]),
      invDy: (G - 1) / (y[G - 1] - y[0]),
      sourceKind: 'synthetic_wavefront',
      opdConvention: 'canonical_opd_um',
      refWavelengthNm: Number.isFinite(cfg.wavelength) ? cfg.wavelength : 555
    };
    // R2 (external audit 2026-07-31, Q11) — carry an EXPLICIT phase-contract
    // provenance on the synthetic front. implantBench.js imposes these fields
    // itself today, so this is not a blocker; stamping them makes the file
    // self-describing for export and for future consumers that do not.
    grid.iolPhaseContract = {
      representation: 'transmitted_opd',
      units: 'um_opd',
      signAndScaleAlreadyApplied: true,
      lowOrderContent: 'included',
      measurementMedium: 'unknown',
      measurementWavelength_nm: grid.refWavelengthNm,
      sourceLabel: 'aiolcustom_designed_canonical_opd'
    };
    grid.provenance = {
      generator: 'AIOLcustom/customIOLTab',
      contract: 'custom_iol_zernike_on_6mm_optic_v2',
      opticDiameterMm: OPTIC_DIAM_MM,
      zernikeNormalization: 'OSA_unit_circle_on_full_optic',
      frame: 'iol_optic_frame_at_design_pose'
    };
    if (typeof attachUniformGridMeta === 'function') {
      try { grid = attachUniformGridMeta(grid) || grid; } catch (_) {}
    }
    return grid;
  }

  // The freshly designed lens is registered immediately so it can be used
  // without saving, but it is marked PROVISIONAL: saving it to the library
  // replaces this entry instead of adding a second copy of the same design.
  function _registerImplant(gridObj, name) {
    if (typeof addImplantToStore !== 'function') return null;
    var entry = addImplantToStore(gridObj, name);
    if (entry) {
      entry.category = (root.customIOLLibrary && root.customIOLLibrary.CATEGORY) || 'custom_iol';
      if (String(entry.id).indexOf('custom_') !== 0) entry.id = 'custom_' + entry.id;
      entry._customIOLProvisional = true;
    }
    if (entry && entry.data) {
      entry.data.sourceKind = 'synthetic_wavefront';
      entry.data.opdConvention = 'canonical_opd_um';
      entry.data.refWavelengthNm = gridObj.refWavelengthNm;
      entry.data.iolPhaseContract = gridObj.iolPhaseContract;
      entry.data.provenance = gridObj.provenance;
      entry.data.equivalentPositiveCylinder = gridObj.equivalentPositiveCylinder || null;
      entry.data.cylinderAudit = gridObj.cylinderAudit || null;
      entry.data.nativeWavefront = gridObj;
      entry.data.__nativeRaw = gridObj;
    }
    _refreshCatalogueUI();
    return entry;
  }

  function _refreshCatalogueUI() {
    ['updateImplantInventory', 'populateSingleImplantSelector',
     'refreshImplantListUI', 'renderImplantList',
     'updateImplantCheckboxState', 'invalidateOpticalCaches'].forEach(function (fn) {
      try { if (typeof root[fn] === 'function') root[fn](); } catch (_) {}
    });
  }

  // Drop provisional (unsaved) design entries — called once a design has been
  // saved to the library, so the catalogue holds exactly one copy.
  function _dropProvisionalEntries() {
    var store = _store();
    if (!store || !Array.isArray(store.implants)) return 0;
    var before = store.implants.length;
    store.implants = store.implants.filter(function (e) { return !e._customIOLProvisional; });
    var removed = before - store.implants.length;
    if (removed && store.implant && store.implant.customIOLProvisional) store.implant = null;
    return removed;
  }

  // ── Residual readout (R5) ─────────────────────────────────────────
  // "Is there astigmatism left?" answered by measurement rather than by the
  // look of a blurred letter. The scored residual (cornea + pattern, focus-
  // normalised — exactly what the simulator uses) is projected on the OSA
  // Zernike modes over the pupil, and the low-order terms are converted to
  // dioptres with the standard relations (c in µm, R in mm → D):
  //     J0 = −2√6·c(2,2)/R² , J45 = −2√6·c(2,−2)/R² , |cyl| = 2√(J0²+J45²)
  function _residualReport(dom, coeffs) {
    var total = _composeTotal(dom, coeffs);          // focus-normalised residual
    var R = dom.grid.R_mm || (dom.pupilMm / 2);
    var N = dom.N, n = 0, sumSq = 0;
    // A raw mean <W·Z> is only a coefficient on a complete continuous disk.
    // Transported/eroded masks break orthogonality, so fit the five reported
    // modes jointly on the exact finite support used by the PSF.
    var fitFn = _G('fitZernikeModesOnOPD');
    if (!fitFn) return null;
    var reportModes = [
      // Include the complete PTD subspace in the joint solve even though the
      // residual was already focus-normalised. On an asymmetric mask the low
      // and high modes are not orthogonal; omitting PTD would leak the removed
      // plane/focus back into cylinder, coma and SA coefficients.
      { n: 0, m: 0 }, { n: 1, m: -1 }, { n: 1, m: 1 }, { n: 2, m: 0 },
      { n: 2, m: -2 }, { n: 2, m: 2 },
      { n: 4, m: 0 }, { n: 3, m: -1 }, { n: 3, m: 1 }
    ];
    var fit = fitFn(total, dom.grid.X, dom.grid.Y, dom.grid.mask,
      N, R, reportModes);
    if (!fit || fit.ok === false || !fit.coeffs || fit.coeffs.length < reportModes.length) return null;
    var c2m2 = +fit.coeffs[4], c22 = +fit.coeffs[5], c40 = +fit.coeffs[6],
        c3m1 = +fit.coeffs[7], c31 = +fit.coeffs[8];
    if (![c2m2, c22, c40, c3m1, c31].every(Number.isFinite)) return null;
    for (var i = 0; i < N; i++) {
      if (!dom.grid.mask[i] || !Number.isFinite(total[i])) continue;
      n++; sumSq += total[i] * total[i];
    }
    if (!n) return null;
    var J0 = -2 * Math.sqrt(6) * c22 / (R * R);
    var J45 = -2 * Math.sqrt(6) * c2m2 / (R * R);
    var cyl = 2 * Math.hypot(J0, J45);
    var axis = 0.5 * Math.atan2(-J45, -J0) * 180 / Math.PI;
    while (axis < 0) axis += 180;
    while (axis >= 180) axis -= 180;
    return {
      rmsUm: Math.sqrt(sumSq / n),
      cylD: cyl, axisDeg: axis,
      sphericalUm: c40,
      comaUm: Math.hypot(c31, c3m1),
      pupilMm: 2 * R,
      analysisPlane: dom.propInfo && dom.propInfo.active ? 'IOL-plane beam' : 'entrance pupil'
    };
  }

  function _renderResidual(domains, coeffs) {
    var rows = '';
    domains.forEach(function (d) {
      var r = null;
      try { r = _residualReport(d, coeffs); } catch (e) { r = null; }
      if (!r) return;
      var cylFlag = r.cylD >= 0.25 ? ' style="color:#b91c1c; font-weight:700;"' : '';
      rows += '<tr><td style="padding:2px 10px;">' + _esc(d.label) + ' (' + r.pupilMm.toFixed(1) +
        ' mm ' + _esc(r.analysisPlane) + ')</td>' +
        '<td style="padding:2px 10px; text-align:right; font-family:monospace;">' + r.rmsUm.toFixed(3) + ' µm</td>' +
        '<td style="padding:2px 10px; text-align:right; font-family:monospace;"' + cylFlag + '>' +
        r.cylD.toFixed(2) + ' D @ ' + r.axisDeg.toFixed(0) + '°</td>' +
        '<td style="padding:2px 10px; text-align:right; font-family:monospace;">' + r.sphericalUm.toFixed(3) + ' µm</td>' +
        '<td style="padding:2px 10px; text-align:right; font-family:monospace;">' + r.comaUm.toFixed(3) + ' µm</td></tr>';
    });
    if (!rows) return '';
    return '<div style="margin-top:10px;"><b>Residual wavefront after correction</b> ' +
      '<span class="cioHint">— measured on the focus-normalised residual the simulator uses. ' +
      'The dioptric cylinder is a wavefront conversion at the explicitly named analysis plane; ' +
      'it is not silently presented as an entrance-pupil refraction. A value ≥ 0.25 D is flagged.</span>' +
      '<table style="border-collapse:collapse; font-size:0.85em; background:#fff; border:1px solid #e2e8f0; margin-top:4px;">' +
      '<tr style="background:#eef2ff;"><th style="padding:3px 10px; text-align:left;">Domain</th>' +
      '<th style="padding:3px 10px;">RMS</th><th style="padding:3px 10px;">Residual cylinder</th>' +
      '<th style="padding:3px 10px;">Z(4,0)</th><th style="padding:3px 10px;">|coma|</th></tr>' +
      rows + '</table></div>';
  }

  // ── Rendering ─────────────────────────────────────────────────────
  var _last = null;   // { dCfg, modes, coeffs, domains, vergs, entry }

  function _metricLabel(dCfg) {
    switch (dCfg.metric) {
      case 'csfMtfa': return 'CSF-weighted worst-meridian MTFa';
      case 'mtfa': return 'MTFa (radial mean)';
      case 'strehl': return 'Strehl ratio';
      case 'vsotf': return 'VSOTF';
      case 'mtfSlots': return 'MTF @ configured frequencies (mean)';
      default: return dCfg.metric;
    }
  }

  function _monofocalComparisonCfg(dCfg, targetD) {
    var L = Number(targetD);
    if (!Number.isFinite(L)) L = 0;
    L = Math.max(-4, Math.min(1, L));
    var nVar = Number(dCfg && dCfg.nVar);
    if (!(nVar > 0)) {
      try {
        nVar = _buildModeList(dCfg.modeSet, dCfg.nMax, dCfg.allowDefocus).length;
      } catch (_) { nVar = 1; }
    }
    var baselineBudget = Math.max(1, Math.round(Number(dCfg && dCfg.budget) || 1));
    var convergenceBudget = Math.max(
      Math.round(Number(dCfg && dCfg.convergedBudget) || 0),
      MONOFOCAL_STREHL_EVALS_PER_VARIABLE * nVar
    );
    var verifiedBudget = Math.max(baselineBudget, convergenceBudget);
    // Only the clinical objective/readout and the amount of numerical proof
    // change. Cornea, physical transport, IOL pose, pupil domains/weights,
    // modal family, coefficient bounds and sampling remain byte-for-byte
    // comparable.  The final result always comes from the convergence budget;
    // the original design budget is retained for a baseline pass/report.
    return Object.assign({}, dCfg, {
      objective: 'far', vergA: L, vergB: L, metric: 'strehl',
      budget: verifiedBudget,
      monofocalBaselineBudget: baselineBudget,
      monofocalConvergenceBudget: convergenceBudget,
      monofocalBudgetRaised: verifiedBudget > baselineBudget,
      budgetConverged: true
    });
  }

  function _coefficientDelta(designCoeffs, monoCoeffs) {
    var n = Math.max(designCoeffs ? designCoeffs.length : 0,
      monoCoeffs ? monoCoeffs.length : 0);
    var out = new Float64Array(n);
    for (var i = 0; i < n; i++) {
      var a = Number(designCoeffs && designCoeffs[i]);
      var b = Number(monoCoeffs && monoCoeffs[i]);
      out[i] = (Number.isFinite(a) ? a : 0) - (Number.isFinite(b) ? b : 0);
    }
    return out;
  }

  function _monofocalComparisonControlsHtml(dCfg) {
    if (!dCfg || dCfg.objective === 'far') return '';
    return '<div id="cioMonoCompareControls" style="display:flex; flex-wrap:wrap; ' +
      'align-items:center; gap:10px; padding:7px 10px; margin-bottom:2px; ' +
      'border:1px solid #cbd5e1; border-radius:6px; background:#f8fafc; font-size:0.82em;">' +
      '<label style="display:inline-flex; align-items:center; gap:6px; font-weight:600; color:#0f3460;">' +
      '<input type="checkbox" id="cioMonoCompareToggle"> Add a convergence-verified Strehl monofocal reference</label>' +
      '<label>Reference vergence <input type="number" id="cioMonoVergence" value="0.00" ' +
      'step="0.25" min="-4" max="1" style="width:70px;"> D</label>' +
      '<button type="button" id="cioMonoCompareRun" class="cioBtn alt" ' +
      'style="padding:4px 10px; font-size:0.82em;">Compute / update</button>' +
      '<span id="cioMonoCompareMsg" class="cioHint">Same cornea, IOL-plane transport, pose, pupils, ' +
      'mode family and bounds. This is recalculated (not loaded from a cache) at a convergence ' +
      'budget of at least ' + MONOFOCAL_STREHL_EVALS_PER_VARIABLE +
      ' evaluations per free coefficient. The comparison does not modify the designed implant.</span>' +
      '</div>';
  }

  function _signedBarText(values, digits) {
    return values.map(function (v) {
      var x = Number(v);
      if (!Number.isFinite(x)) x = 0;
      return (x >= 0 ? '+' : '') + x.toFixed(digits == null ? 3 : digits);
    });
  }

  function _plotCoeffHistogram(divId, modes, coeffs, comparison) {
    if (typeof Plotly === 'undefined') return;
    var analysisDiameterLabel = 'analysis Ø ' + OPTIC_DIAM_MM.toFixed(2) + ' mm';
    var labels = [], values = [], colors = [], orders = [];
    for (var k = 0; k < modes.length; k++) {
      var md = modes[k], c = Number(coeffs[k]);
      if (!Number.isFinite(c)) c = 0;
      labels.push('Z(' + md.n + ',' + (md.m < 0 ? '−' : '') + Math.abs(md.m) + ')');
      values.push(c);
      orders.push('radial order n=' + md.n);
      colors.push(ZERNIKE_ORDER_STYLE.color(md.n));
    }
    var groupGuides = ZERNIKE_ORDER_STYLE.guides(modes, 'x', 0.94);
    var valueText = _signedBarText(values, 3);
    if (!comparison || !comparison.coeffs) {
      Plotly.react(divId, [{
        type: 'bar', x: labels, y: values,
        width: 0.46, marker: { color: colors }, customdata: orders,
        text: valueText, texttemplate: '%{text}', textposition: 'outside', textangle: -90,
        textfont: { size: 8, color: '#334155' }, cliponaxis: false,
        hovertemplate: '%{x}<br>%{y:+.3f} µm<br>%{customdata}<extra></extra>'
      }], {
        title: { text: 'Zernike decomposition of the Custom IOL — ' +
          analysisDiameterLabel + ' (OSA optic frame)', font: { size: 13 } },
        xaxis: { tickangle: -60, tickfont: { size: 9 }, automargin: true },
        yaxis: {
          title: { text: 'Coefficient (µm)', font: { size: 10 } },
          zeroline: true, zerolinecolor: '#64748b', zerolinewidth: 1.5,
          tickformat: '.2f'
        },
        shapes: groupGuides.shapes, annotations: groupGuides.annotations,
        height: 258, margin: { l: 58, r: 16, t: 58, b: 70 },
        bargap: 0.38, showlegend: false,
        uniformtext: { minsize: 7, mode: 'show' },
        paper_bgcolor: '#fff', plot_bgcolor: '#f8fafc'
      }, { responsive: true, displayModeBar: false });
      return;
    }

    var mono = [], delta = [], paired = [], monoPaired = [], deltaPaired = [], deltaText = [];
    var rawDelta = comparison.delta || _coefficientDelta(values, comparison.coeffs);
    var deltaLim = 0;
    for (var q = 0; q < modes.length; q++) {
      var mv = Number(comparison.coeffs[q]);
      if (!Number.isFinite(mv)) mv = 0;
      var dv = Number(rawDelta[q]);
      if (!Number.isFinite(dv)) dv = values[q] - mv;
      mono.push(mv); delta.push(dv);
      paired.push([mv, dv]); monoPaired.push([values[q], dv]);
      deltaPaired.push([values[q], mv]);
      deltaText.push((dv >= 0 ? '+' : '') + dv.toFixed(3));
      deltaLim = Math.max(deltaLim, Math.abs(dv));
    }
    deltaLim = Math.max(0.01, deltaLim) * 1.55;
    var targetLabel = Number(comparison.targetD).toFixed(2) + ' D';
    var hatch = modes.map(function () { return '/'; });
    var monoText = _signedBarText(mono, 3);
    var traces = [{
      type: 'bar', x: labels, y: values, xaxis: 'x', yaxis: 'y',
      width: 0.28, name: 'DoF design · solid',
      marker: { color: colors }, customdata: paired,
      text: valueText, texttemplate: '%{text}', textposition: 'outside', textangle: -90,
      textfont: { size: 7, color: '#334155' }, cliponaxis: false,
      hovertemplate: '%{x}<br>DoF design: %{y:+.3f} µm<br>Monofocal: %{customdata[0]:+.3f} µm' +
        '<br>Δ DoF − monofocal: %{customdata[1]:+.3f} µm<extra></extra>'
    }, {
      type: 'bar', x: labels, y: mono, xaxis: 'x', yaxis: 'y',
      width: 0.28, name: 'Monofocal @ ' + targetLabel + ' · hatched',
      marker: {
        color: colors, opacity: 0.48,
        line: { color: colors, width: 1 },
        pattern: { shape: hatch, fgcolor: colors, bgcolor: 'rgba(255,255,255,0.35)', size: 7, solidity: 0.28 }
      },
      customdata: monoPaired,
      text: monoText, texttemplate: '%{text}', textposition: 'outside', textangle: -90,
      textfont: { size: 7, color: '#475569' }, cliponaxis: false,
      hovertemplate: '%{x}<br>Monofocal: %{y:+.3f} µm<br>DoF design: %{customdata[0]:+.3f} µm' +
        '<br>Δ DoF − monofocal: %{customdata[1]:+.3f} µm' +
        '<br>Reference: convergence-verified Strehl max @ ' + targetLabel + '<extra></extra>'
    }, {
      type: 'bar', x: labels, y: delta, xaxis: 'x2', yaxis: 'y2',
      name: 'Δ DoF − monofocal', showlegend: false,
      width: 0.42, marker: { color: colors }, text: deltaText,
      texttemplate: '%{text}', textposition: 'outside', textangle: -90,
      textfont: { size: 8, color: '#334155' },
      cliponaxis: false, customdata: deltaPaired,
      hovertemplate: '%{x}<br>Δ DoF − monofocal: %{y:+.3f} µm' +
        '<br>DoF design: %{customdata[0]:+.3f} µm<br>Monofocal: %{customdata[1]:+.3f} µm<extra></extra>'
    }];
    Plotly.react(divId, traces, {
      title: { text: 'Custom IOL Zernike coefficients — DoF vs verified monofocal Strehl @ ' +
        targetLabel + ' — ' + analysisDiameterLabel, font: { size: 13 } },
      barmode: 'group', bargap: 0.34, bargroupgap: 0.10, showlegend: true,
      legend: { orientation: 'h', x: 1, xanchor: 'right', y: 1.07, yanchor: 'top', font: { size: 10 } },
      xaxis: {
        domain: [0, 1], anchor: 'y', showticklabels: false,
        categoryorder: 'array', categoryarray: labels
      },
      yaxis: {
        domain: [0.43, 1], title: { text: 'Coefficient (µm)', font: { size: 10 } },
        zeroline: true, zerolinecolor: '#64748b', zerolinewidth: 1.5, tickformat: '.2f'
      },
      xaxis2: {
        domain: [0, 1], anchor: 'y2', matches: 'x',
        categoryorder: 'array', categoryarray: labels,
        tickangle: -60, tickfont: { size: 9 }, automargin: true
      },
      yaxis2: {
        domain: [0, 0.23], title: { text: 'Δ (µm)', font: { size: 10 } },
        range: [-deltaLim, deltaLim], zeroline: true,
        zerolinecolor: '#64748b', zerolinewidth: 1.2, tickformat: '.2f'
      },
      shapes: groupGuides.shapes,
      annotations: groupGuides.annotations.concat([{
        xref: 'paper', yref: 'paper', x: 0, y: 0.31, xanchor: 'left', showarrow: false,
        text: '<b>Depth-of-focus contribution: Δ DoF − monofocal</b>',
        font: { size: 10, color: '#334155' }
      }]),
      height: 410, margin: { l: 58, r: 16, t: 82, b: 72 },
      uniformtext: { minsize: 7, mode: 'show' },
      paper_bgcolor: '#fff', plot_bgcolor: '#f8fafc'
    }, { responsive: true, displayModeBar: false });
  }

  var _monoComparisonRunning = false;
  var _monoRunToken = 0;

  async function _runMonofocalComparison(enable) {
    var snapshot = _last;
    if (!snapshot || !snapshot.dCfg || snapshot.dCfg.objective === 'far') return;
    var toggle = $('cioMonoCompareToggle');
    var vergEl = $('cioMonoVergence');
    var runBtn = $('cioMonoCompareRun');
    var msg = $('cioMonoCompareMsg');

    if (!enable) {
      _monoRunToken++;
      snapshot.monofocalComparison = null;
      _plotCoeffHistogram('cioCoeffPlot', snapshot.modes, snapshot.coeffs, null);
      if (msg) msg.textContent = 'Monofocal comparison removed. The designed implant is unchanged.';
      try { root.__AIOLCUSTOM_LAST = snapshot; } catch (_) {}
      return;
    }
    if (_monoComparisonRunning) return;

    var monoCfg = _monofocalComparisonCfg(snapshot.dCfg,
      vergEl ? parseFloat(vergEl.value) : 0);
    if (vergEl) vergEl.value = monoCfg.vergA.toFixed(2);
    var token = ++_monoRunToken;
    _monoComparisonRunning = true;
    if (toggle) toggle.disabled = true;
    if (vergEl) vergEl.disabled = true;
    if (runBtn) runBtn.disabled = true;
    var mainBtn = $('cioRunBtn');
    if (mainBtn) mainBtn.disabled = true;
    if (msg) msg.textContent = 'Computing the convergence-verified Strehl monofocal reference at ' +
      monoCfg.vergA.toFixed(2) + ' D — not cached…';
    await _yield();

    try {
      var baselineRes = null;
      var baselineScore = NaN;
      var baselineBudget = monoCfg.monofocalBaselineBudget;
      if (baselineBudget < monoCfg.budget) {
        var baselineCfg = Object.assign({}, monoCfg, { budget: baselineBudget });
        baselineRes = await _optimize(snapshot.domains, snapshot.modes, baselineCfg,
          function (pct, S, evals) {
            if (token !== _monoRunToken || !msg) return;
            msg.textContent = 'Baseline Strehl search — ' + pct.toFixed(0) +
              ' % (' + evals + '/' + baselineBudget + ' evaluations, best Strehl ' +
              (Number.isFinite(S) ? S.toFixed(4) : '…') + ')';
          });
        if (token !== _monoRunToken || _last !== snapshot) return;
        baselineScore = _scoreCandidate(snapshot.domains, baselineRes.coeffs,
          baselineCfg, baselineRes.vergs).S;
      }
      var monoRes = await _optimize(snapshot.domains, snapshot.modes, monoCfg,
        function (pct, S, evals) {
          if (token !== _monoRunToken || !msg) return;
          msg.textContent = 'Verifying the monofocal Strehl optimum — ' + pct.toFixed(0) +
            ' % (' + evals + '/' + monoCfg.budget + ' evaluations, best Strehl ' +
            (Number.isFinite(S) ? S.toFixed(4) : '…') + ')';
        });
      if (token !== _monoRunToken || _last !== snapshot) return;

      var monoScore = _scoreCandidate(snapshot.domains, monoRes.coeffs,
        monoCfg, monoRes.vergs).S;
      var designScoreAtTarget = _scoreCandidate(snapshot.domains, snapshot.coeffs,
        monoCfg, monoRes.vergs).S;
      if (!Number.isFinite(baselineScore)) baselineScore = monoScore;
      var verificationGain = monoScore - baselineScore;
      var maxCoefficientShiftUm = 0;
      if (baselineRes && baselineRes.coeffs) {
        for (var bc = 0; bc < monoRes.coeffs.length; bc++) {
          maxCoefficientShiftUm = Math.max(maxCoefficientShiftUm,
            Math.abs(Number(monoRes.coeffs[bc]) - Number(baselineRes.coeffs[bc])));
        }
      }
      var comparison = {
        targetD: monoCfg.vergA,
        coeffs: Float64Array.from(monoRes.coeffs),
        delta: _coefficientDelta(snapshot.coeffs, monoRes.coeffs),
        monoStrehl: monoScore,
        designStrehl: designScoreAtTarget,
        evals: monoRes.evals,
        budget: monoCfg.budget,
        baselineEvals: baselineRes ? baselineRes.evals : monoRes.evals,
        totalEvals: monoRes.evals + (baselineRes ? baselineRes.evals : 0),
        baselineBudget: baselineBudget,
        baselineStrehl: baselineScore,
        verificationGain: verificationGain,
        maxCoefficientShiftUm: maxCoefficientShiftUm,
        convergenceEvalsPerVariable: MONOFOCAL_STREHL_EVALS_PER_VARIABLE,
        convergenceVerified: true,
        frozenModes: monoRes.frozenModes || []
      };
      snapshot.monofocalComparison = comparison;
      _plotCoeffHistogram('cioCoeffPlot', snapshot.modes, snapshot.coeffs, comparison);
      if (msg) msg.textContent = 'Reference computed at ' + monoCfg.vergA.toFixed(2) +
        ' D — monofocal Strehl ' + monoScore.toFixed(4) +
        ', DoF-design Strehl ' + designScoreAtTarget.toFixed(4) +
        '. Numerical work: ' + (baselineRes ? baselineRes.evals + '-evaluation baseline + ' : '') +
        monoRes.evals + '-evaluation convergence pass' +
        (baselineRes ? ' = ' + (baselineRes.evals + monoRes.evals) + ' evaluations total' : '') +
        ' (verification budget ' + monoCfg.budget + ' = at least ' +
        MONOFOCAL_STREHL_EVALS_PER_VARIABLE + '/free coefficient); gain vs the ' +
        baselineBudget + '-evaluation search ' +
        (verificationGain >= 0 ? '+' : '') + verificationGain.toFixed(5) +
        ' Strehl, max coefficient shift ' + maxCoefficientShiftUm.toFixed(3) +
        ' µm. Recalculated, not cached. Lower bars and labels are Δ DoF − monofocal. ' +
        'The implant itself is unchanged.';
      try { root.__AIOLCUSTOM_LAST = snapshot; } catch (_) {}
    } catch (e) {
      if (token === _monoRunToken) {
        if (toggle) toggle.checked = false;
        if (msg) msg.textContent = 'Monofocal comparison failed: ' + (e && e.message || e);
        _plotCoeffHistogram('cioCoeffPlot', snapshot.modes, snapshot.coeffs, null);
      }
    } finally {
      if (token === _monoRunToken) {
        _monoComparisonRunning = false;
        var toggleNow = $('cioMonoCompareToggle');
        var vergNow = $('cioMonoVergence');
        var runNow = $('cioMonoCompareRun');
        if (toggleNow) toggleNow.disabled = false;
        if (vergNow) vergNow.disabled = false;
        if (runNow) runNow.disabled = false;
        var mainNow = $('cioRunBtn');
        if (mainNow) mainNow.disabled = false;
      }
    }
  }

  function _bindMonofocalComparison() {
    var toggle = $('cioMonoCompareToggle');
    var vergEl = $('cioMonoVergence');
    var runBtn = $('cioMonoCompareRun');
    if (!toggle || toggle._cioMonoBound) return;
    toggle._cioMonoBound = true;
    toggle.addEventListener('change', function () {
      _runMonofocalComparison(toggle.checked);
    });
    if (vergEl) vergEl.addEventListener('change', function () {
      if (toggle.checked) _runMonofocalComparison(true);
    });
    if (runBtn) runBtn.addEventListener('click', function () {
      toggle.checked = true;
      _runMonofocalComparison(true);
    });
  }

  function _plotImplantMap(divId, modes, coeffs, dCfg) {
    if (typeof Plotly === 'undefined') return;
    var G = 161, half = OPTIC_R_MM;
    var zfn = _G('zernikeOSA');
    var xs = [], zs = [], maxAbs = 0;
    for (var i = 0; i < G; i++) xs.push(-half + 2 * half * i / (G - 1));
    for (var iy = 0; iy < G; iy++) {
      var row = [];
      for (var ix = 0; ix < G; ix++) {
        var r = Math.hypot(xs[ix], xs[iy]);
        if (r > half) { row.push(null); continue; }
        var rho = Math.min(1, r / half), th = Math.atan2(xs[iy], xs[ix]);
        var v = 0;
        for (var k = 0; k < modes.length; k++) if (coeffs[k]) v += coeffs[k] * zfn(modes[k].n, modes[k].m, rho, th);
        row.push(v); maxAbs = Math.max(maxAbs, Math.abs(v));
      }
      zs.push(row);
    }

    // Preferred clinical view: reuse the complete Anterior Segment renderer
    // (measured cornea, physical ELP, pupil, VA/PA and patient pose) and replace
    // its generic implant colour field with THIS synthesized transmitted-OPD
    // map.  The 2-D optic-frame heatmap below remains a fail-safe only for a
    // wavefront-only dataset that carries no elevation geometry.
    var renderAnterior = _G('plotCustomIOLAnteriorSegment');
    var host = $(divId);
    if (renderAnterior && host) {
      var wfSpec = {
        x: xs, y: xs, z: zs, nx: G, ny: G,
        maxAbs: Math.max(0.05, maxAbs), colorscale: WF_JET,
        title: 'Custom IOL OPD',
        sample: function (lx, ly) {
          var r = Math.hypot(lx, ly);
          if (r > half) return NaN;
          var rho = Math.min(1, r / half), th = Math.atan2(ly, lx), value = 0;
          for (var kk = 0; kk < modes.length; kk++) {
            if (coeffs[kk]) value += coeffs[kk] * zfn(modes[kk].n, modes[kk].m, rho, th);
          }
          return value;
        }
      };
      try {
        if (typeof APP !== 'undefined' && APP.appState) {
          APP.appState.customIOLAnteriorWavefrontMap = wfSpec;
          APP.appState.customIOLAnteriorWavefrontPose = dCfg.pose || null;
        }
      } catch (_) {}
      var rendered = renderAnterior(host, {
        pose: dCfg.pose,
        wavefrontMap: wfSpec,
        title: 'Measured cornea + personalized IOL wavefront — predicted pose and ELP',
        height: 560
      });
      if (rendered) return;
    }

    // Pupil-domain circles drawn in the OPTIC frame: pupil center in optic
    // frame ≈ (pupilCenterWorld − IOL decentration), rotated by −rotDeg.
    var pose = dCfg.pose;
    function opticXY(cx, cy) {
      var gx = cx - (pose.decXmm || 0), gy = cy - (pose.decYmm || 0);
      var a = -(pose.rotDeg || 0) * Math.PI / 180;
      return { x: gx * Math.cos(a) - gy * Math.sin(a), y: gx * Math.sin(a) + gy * Math.cos(a) };
    }
    function circle(cx, cy, R, color, name) {
      var t = [], px = [], py = [];
      for (var q = 0; q <= 90; q++) t.push(2 * Math.PI * q / 90);
      var c = opticXY(cx, cy);
      t.forEach(function (a) { px.push(c.x + R * Math.cos(a)); py.push(c.y + R * Math.sin(a)); });
      return { x: px, y: py, mode: 'lines', name: name, line: { color: color, width: 2, dash: 'dash' }, hoverinfo: 'name' };
    }
    var data = [{
      z: zs, x: xs, y: xs, type: 'heatmap', colorscale: WF_JET,
      zmin: -Math.max(0.05, maxAbs), zmax: Math.max(0.05, maxAbs),
      colorbar: { title: 'µm', len: 0.8 }, zsmooth: 'best'
    }];
    var meso = { dx: dCfg.photoCenter.dx + dCfg.mesoShift.dx, dy: dCfg.photoCenter.dy + dCfg.mesoShift.dy };
    data.push(circle(meso.dx, meso.dy, dCfg.pupilMeso / 2, '#1d4ed8', 'Mesopic domain (' + dCfg.pupilMeso.toFixed(1) + ' mm)'));
    if (dCfg.usePhoto) data.push(circle(dCfg.photoCenter.dx, dCfg.photoCenter.dy, dCfg.pupilPhoto / 2, '#059669', 'Photopic domain (' + dCfg.pupilPhoto.toFixed(1) + ' mm)'));
    // Wavefront-only fallback: the optic frame's origin IS the IOL centre.
    // Match the 3-D panels' compact white-halo / fuchsia-cross badge.
    data.push({ x: [0], y: [0], type: 'scatter', mode: 'markers',
      marker: { symbol: 'circle', size: 9, color: '#ffffff',
        line: { color: '#ec008c', width: 2 } },
      showlegend: false, hoverinfo: 'skip' });
    var iolCrossArm = 0.12;
    data.push({ type: 'scatter', mode: 'lines',
      x: [-iolCrossArm, iolCrossArm, null, 0, 0],
      y: [0, 0, null, -iolCrossArm, iolCrossArm],
      line: { color: '#ec008c', width: 5 },
      name: 'IOL centre', hovertemplate: 'IOL centre — optic-frame origin<extra></extra>' });
    Plotly.newPlot(divId, data, {
      title: { text: 'Custom IOL wavefront — 6-mm optic (optic frame; dashed = pupil domains at predicted pose)', font: { size: 13 } },
      xaxis: { title: 'x (mm)', scaleanchor: 'y', range: [-3.2, 3.2] },
      yaxis: { title: 'y (mm)', range: [-3.2, 3.2] },
      margin: { t: 40, b: 45, l: 55, r: 10 }, height: 460, showlegend: true,
      legend: { orientation: 'h', y: -0.15 }
    }, { responsive: true });
  }

  function _plotTFCurves(divId, domains, modes, coeffs, dCfg) {
    if (typeof Plotly === 'undefined') return;
    var lo = Math.min(dCfg.vergA, dCfg.vergB, 0) - 1.0;
    var hi = Math.max(dCfg.vergA, dCfg.vergB, 0) + 0.75;
    var vergs = [];
    for (var L = lo; L <= hi + 1e-9; L += Math.max(0.125, dCfg.vergStep / 2)) vergs.push(+L.toFixed(4));
    var zero = new Float64Array(modes.length);
    var traces = [];
    var colors = { photopic: '#059669', mesopic: '#1d4ed8' };
    for (var d = 0; d < domains.length; d++) {
      var dom = domains[d];
      var base = [], opt = [];
      var t0 = _composeTotal(dom, zero);
      for (var i = 0; i < vergs.length; i++) base.push(_metricAtVergence(dom, t0, vergs[i], dCfg));
      var t1 = _composeTotal(dom, coeffs);
      for (var j = 0; j < vergs.length; j++) opt.push(_metricAtVergence(dom, t1, vergs[j], dCfg));
      var col = colors[dom.label] || '#334155';
      traces.push({ x: vergs, y: base, mode: 'lines', name: dom.label + ' — no custom phase correction', line: { color: col, width: 1.5, dash: 'dot' } });
      traces.push({ x: vergs, y: opt, mode: 'lines', name: dom.label + ' — custom IOL', line: { color: col, width: 2.5 } });
    }
    var shapes = [];
    if (dCfg.objective !== 'far') {
      shapes.push({ type: 'rect', x0: Math.min(dCfg.vergA, dCfg.vergB), x1: Math.max(dCfg.vergA, dCfg.vergB), y0: 0, y1: 1, yref: 'paper', fillcolor: 'rgba(99,102,241,0.08)', line: { width: 0 } });
    } else {
      shapes.push({ type: 'line', x0: dCfg.vergA, x1: dCfg.vergA, y0: 0, y1: 1, yref: 'paper', line: { color: '#6366f1', width: 1, dash: 'dash' } });
    }
    if (dCfg.objective === 'dof') {
      shapes.push({ type: 'line', x0: lo, x1: hi, y0: dCfg.threshold, y1: dCfg.threshold, line: { color: '#dc2626', width: 1, dash: 'dash' } });
    }
    Plotly.newPlot(divId, traces, {
      title: { text: 'Through-focus ' + _metricLabel(dCfg), font: { size: 13 } },
      xaxis: { title: 'Object vergence (D)', autorange: 'reversed' },
      yaxis: { title: _metricLabel(dCfg), rangemode: 'tozero' },
      margin: { t: 40, b: 45, l: 55, r: 10 }, height: 380,
      legend: { orientation: 'h', y: -0.2 }, shapes: shapes
    }, { responsive: true });
  }

  function _designCfgAtPhysicalELP(dCfg, elpMm) {
    var p = Object.assign({}, (dCfg.cfg && dCfg.cfg.physicalIOLPlane) || {}, {
      E_mm: elpMm, ELP_mm: elpMm
    });
    var cfg = Object.assign({}, dCfg.cfg, {
      physicalIOLPlane: p,
      ELP_mm: elpMm
    });
    return Object.assign({}, dCfg, { cfg: cfg });
  }

  function _basisAtPerturbedPose(dom, pose, modes) {
    return _basisMatrix(dom.grid, pose, modes, dom.align);
  }

  // ── Robustness (decentration / tilt / rotation / ELP sweeps) ─────
  async function _runRobustness() {
    var msgEl = $('cioRobustMsg');
    if (!_last) { _setMsg(msgEl, 'Run a design first.', 'warn'); return; }
    var dCfg = _last.dCfg, modes = _last.modes, coeffs = _last.coeffs;
    var vergs = _vergenceListForObjective(dCfg);
    var basePose = dCfg.pose;

    var axes = [
      { key: 'rotDeg', label: 'Rotation (°)', max: _num('cioRobRot', 15), step: _num('cioRobRotStep', 5) },
      { key: 'decXmm', label: 'Decentration X (mm)', max: _num('cioRobDec', 0.5), step: _num('cioRobDecStep', 0.25) },
      { key: 'decYmm', label: 'Decentration Y (mm)', max: _num('cioRobDec', 0.5), step: _num('cioRobDecStep', 0.25) },
      { key: 'tiltXdeg', label: 'Tilt V (°)', max: _num('cioRobTilt', 3), step: _num('cioRobTiltStep', 1) },
      { key: 'tiltYdeg', label: 'Tilt H (°)', max: _num('cioRobTilt', 3), step: _num('cioRobTiltStep', 1) }
    ];
    // ELP changes the complete transport (beam radius, centre and target-grid
    // alignment), so each ELP point must rebuild every optical domain.
    var baseELP = NaN;
    if (_last.domains.length && _last.domains.every(function (d) {
      return d.propInfo && d.propInfo.active && Number.isFinite(+d.propInfo.ELP_mm);
    })) {
      baseELP = +_last.domains[0].propInfo.ELP_mm;
      var sameELP = _last.domains.every(function (d) {
        return Math.abs(+d.propInfo.ELP_mm - baseELP) < 1e-9;
      });
      if (sameELP) axes.push({ key: 'ELP_mm', kind: 'elp', label: 'ELP (mm)',
        max: _num('cioRobELP', 0.5), step: _num('cioRobELPStep', 0.25) });
    }
    // A zero amplitude disables an axis.  Keeping it would otherwise create
    // artificial ±step samples because nSide is intentionally at least one.
    axes = axes.filter(function (ax) {
      return Number.isFinite(ax.max) && ax.max > 0 &&
        Number.isFinite(ax.step) && ax.step > 0;
    });
    if (!axes.length) {
      _setMsg(msgEl, 'Set at least one positive robustness amplitude and step.', 'warn');
      return;
    }
    _setMsg(msgEl, 'Robustness sweeps running …', 'info');
    var results = [];
    var totalSteps = 0;
    axes.forEach(function (ax) { totalSteps += 2 * Math.max(1, Math.round(ax.max / Math.max(1e-6, ax.step))) + 1; });
    var done = 0, blockedPts = 0;

    for (var a = 0; a < axes.length; a++) {
      var ax = axes[a];
      var nSide = Math.max(1, Math.round(ax.max / Math.max(1e-6, ax.step)));
      var xs = [], ys = [];
      for (var q = -nSide; q <= nSide; q++) {
        var deltaVal = q * ax.step;
        var pose = Object.assign({}, basePose);
        if (ax.kind !== 'elp') pose[ax.key] = (basePose[ax.key] || 0) + deltaVal;
        // Rebuild the basis at the perturbed pose on every domain, evaluate.
        // R2 (P1-2) — the perturbed pose is subject to the SAME optic-coverage
        // contract as the design: a pose that pushes the pupil off the 6-mm
        // optic is reported as BLOCKED (gap in the curve), never as a finite
        // score obtained by clamping rays to the optic edge.
        var wSum = _weightSum(_last.domains), S = 0, ok = true, blockedHere = false;
        if (ax.kind === 'elp') {
          var elpMm = baseELP + deltaVal;
          if (!(elpMm > 0)) {
            ok = false; blockedHere = true;
          } else {
            try {
              var elpCfg = _designCfgAtPhysicalELP(dCfg, elpMm);
              var elpDomains = elpCfg.domainSpecs.map(function (spec) {
                return _prepareDomain(spec.label, spec.diameterMm, spec.center,
                  elpCfg, modes, spec.weight);
              });
              var er = _scoreCandidate(elpDomains, coeffs, elpCfg, vergs);
              if (er.perDomain.some(function (x) { return !!x.blocked; })) blockedHere = true;
              else S = er.S;
            } catch (e) { ok = false; blockedHere = true; }
          }
        } else {
          for (var d2 = 0; d2 < _last.domains.length; d2++) {
            var dom = _last.domains[d2];
            var savedBasis = dom.basis, savedOutside = dom.outside;
            var savedRatio = dom.outsideRatio, savedCount = dom.outsideOptic;
            try {
              // Preserve the nominal source-world → target-world ray-bundle
              // resampling. Without dom.align the two summed fields describe
              // different physical coordinates.
              var bm = _basisAtPerturbedPose(dom, pose, modes);
              dom.basis = bm.basis; dom.outside = bm.outside;
              dom.outsideRatio = bm.outsideRatio; dom.outsideOptic = bm.outsideOptic;
              if (bm.outsideRatio > MAX_OUTSIDE_OPTIC_RATIO) { blockedHere = true; }
              else {
                var r = _scoreDomain(dom, coeffs, dCfg, vergs);
                if (r.blocked) blockedHere = true;
                else S += (dom.weight / wSum) * r.S;
              }
            } catch (e) { ok = false; }
            dom.basis = savedBasis; dom.outside = savedOutside;
            dom.outsideRatio = savedRatio; dom.outsideOptic = savedCount;
          }
        }
        if (blockedHere) { blockedPts++; ok = false; }
        xs.push(deltaVal);
        ys.push(ok ? S : NaN);
        done++;
        if ((done & 3) === 0) {
          _setMsg(msgEl, 'Robustness sweeps … ' + Math.round(100 * done / totalSteps) + ' %', 'info');
          await _yield();
        }
      }
      results.push({ axis: ax, xs: xs, ys: ys });
    }

    // Plot
    if (typeof Plotly !== 'undefined') {
      var traces = results.map(function (r) {
        return {
          x: r.xs.map(function (v, i) { return v / (r.axis.max || 1); }),
          y: r.ys, mode: 'lines+markers', name: r.axis.label,
          customdata: r.xs,
          hovertemplate: r.axis.label + ' Δ=%{customdata:.2f} → score %{y:.4f}<extra></extra>'
        };
      });
      Plotly.newPlot('cioRobustPlot', traces, {
        title: { text: 'Univariate sensitivity of the custom IOL — one parameter at a time', font: { size: 13 } },
        xaxis: { title: 'Perturbation (fraction of tested range)' },
        yaxis: { title: 'Objective score' },
        margin: { t: 40, b: 45, l: 55, r: 10 }, height: 380,
        legend: { orientation: 'h', y: -0.2 }
      }, { responsive: true });
    }
    // Summary table
    var nominal = _scoreCandidate(_last.domains, coeffs, dCfg, vergs).S;
    var rowsH = '';
    results.forEach(function (r) {
      var worst = Infinity, worstAt = 0, nBlocked = 0;
      for (var i = 0; i < r.ys.length; i++) {
        if (!Number.isFinite(r.ys[i])) { nBlocked++; continue; }
        if (r.ys[i] < worst) { worst = r.ys[i]; worstAt = r.xs[i]; }
      }
      var dropPct = (Number.isFinite(worst) && nominal > 1e-9) ? 100 * (nominal - worst) / nominal : NaN;
      rowsH += '<tr><td style="padding:2px 10px;">' + r.axis.label + '</td>' +
        '<td style="padding:2px 10px; text-align:right;">±' + r.axis.max + '</td>' +
        '<td style="padding:2px 10px; text-align:right;">' + (Number.isFinite(worst) ? worst.toFixed(4) : 'n/a') + '</td>' +
        '<td style="padding:2px 10px; text-align:right;">' + (Number.isFinite(worstAt) ? worstAt.toFixed(2) : '—') + '</td>' +
        '<td style="padding:2px 10px; text-align:right;' + (dropPct > 20 ? ' color:#b91c1c; font-weight:700;' : '') + '">' +
        (Number.isFinite(dropPct) ? dropPct.toFixed(1) + ' %' : 'n/a') + '</td>' +
        '<td style="padding:2px 10px; text-align:right;' + (nBlocked ? ' color:#b91c1c; font-weight:700;' : '') + '">' +
        nBlocked + '</td></tr>';
    });
    $('cioRobustTable').innerHTML =
      '<table style="border-collapse:collapse; font-size:0.85em; background:#fff; border:1px solid #e2e8f0; margin-top:8px;">' +
      '<tr style="background:#eef2ff;"><th style="padding:3px 10px; text-align:left;">Axis</th>' +
      '<th style="padding:3px 10px;">Range</th><th style="padding:3px 10px;">Worst score</th>' +
      '<th style="padding:3px 10px;">at Δ</th><th style="padding:3px 10px;">Drop vs nominal (' + nominal.toFixed(4) + ')</th>' +
      '<th style="padding:3px 10px;" title="Poses whose pupil falls off the 6-mm optic beyond the coverage limit — reported as gaps, never scored.">Blocked (off-optic)</th></tr>' +
      rowsH + '</table>';
    _setMsg(msgEl, 'Univariate sensitivity done — nominal score ' + nominal.toFixed(4) +
      '. This is not a joint Monte-Carlo robustness certificate.' +
      ' Rotation sensitivity is meaningful only for non-rotationally-symmetric patterns.' +
      (blockedPts ? ' <b style="color:#b91c1c;">' + blockedPts + ' pose(s) blocked for off-optic coverage</b> ' +
        '(> ' + (100 * MAX_OUTSIDE_OPTIC_RATIO).toFixed(1) + ' % of the pupil beyond the 6-mm optic) — shown as gaps, not scored.' : ''),
      blockedPts ? 'warn' : 'info');
  }

  // ── Main run ──────────────────────────────────────────────────────
  var _running = false;
  async function _onRun() {
    if (_running || _monoComparisonRunning) return;
    var msgEl = $('cioMsg');
    if (!_hasCornea()) {
      _setMsg(msgEl, 'Load a cornea first (Pentacam import or example eyes), then re-run.', 'error');
      return;
    }
    var dCfg;
    try { dCfg = _readDesignCfg(); } catch (e) {
      _setMsg(msgEl, 'Configuration error: ' + _esc(e.message), 'error');
      return;
    }
    if (dCfg.metric === 'csfMtfa' && !(root.toricEvaluatorFull && root.toricEvaluatorFull._internals)) {
      _setMsg(msgEl, 'AItoric4 evaluator unavailable — the requested CSF-weighted metric cannot be computed. Choose a different metric explicitly.', 'error');
      return;
    }
    var modes = _buildModeList(dCfg.modeSet, dCfg.nMax, dCfg.allowDefocus);
    if (!modes.length) { _setMsg(msgEl, 'Empty mode set.', 'error'); return; }

    _running = true;
    var btn = $('cioRunBtn');
    if (btn) btn.disabled = true;
    _setMsg(msgEl, 'Preparing pupil domains (cornea sampling, supports, basis) …', 'info');
    await _yield();

    try {
      var domains = dCfg.domainSpecs.map(function (spec) {
        return _prepareDomain(spec.label, spec.diameterMm, spec.center, dCfg, modes, spec.weight);
      });

      // R2 (P1-2) — coverage is now a hard gate in _prepareDomain (throws
      // above the limit). Any residual off-optic fraction is still reported,
      // and it is exactly the NaN fraction the simulation will see.
      var covWarn = '';
      domains.forEach(function (d) {
        if (d.outsideOptic > 0) {
          covWarn += ' ⚠ ' + d.label + ': ' + (100 * d.outsideRatio).toFixed(1) +
            ' % of the pupil falls beyond the 6-mm optic edge at the predicted pose ' +
            '(scored as NaN, identical to sampleImplant; limit ' +
            (100 * MAX_OUTSIDE_OPTIC_RATIO).toFixed(1) + ' %).';
        }
      });

      var t0 = performance.now();
      var res = await _optimize(domains, modes, dCfg, function (pct, S, evals) {
        _setMsg(msgEl, 'Optimizing ' + modes.length + ' Zernike modes — ' + pct.toFixed(0) +
          ' % (' + evals + ' evaluations, best score ' + (Number.isFinite(S) ? S.toFixed(4) : '…') + ')', 'info');
      });
      var dt = ((performance.now() - t0) / 1000).toFixed(1);

      // Build + register the implant.
      var gridObj = _buildImplantGrid(modes, res.coeffs, dCfg.cfg);
      var implantCyl = _implantCylinder(modes, res.coeffs);
      var cylinderAudit = _implantCylinderAudit(domains, modes, res.coeffs, implantCyl);
      var primaryCyl = cylinderAudit.primary && cylinderAudit.primary.implant
        ? cylinderAudit.primary.implant : implantCyl;
      gridObj.equivalentPositiveCylinder = primaryCyl;
      gridObj.cylinderAudit = cylinderAudit;
      gridObj.provenance.equivalentPositiveCylinder = primaryCyl;
      gridObj.provenance.cylinderAudit = cylinderAudit;
      var name = 'AIOLcustom ' + (_corneaName() || '') + ' [' + dCfg.objective +
        (dCfg.objective === 'far' ? ' @' + dCfg.vergA + 'D' : ' ' + dCfg.vergA + '→' + dCfg.vergB + 'D') + '].synth';
      var entry = _registerImplant(gridObj, name);

      // Score summary
      var sc = _scoreCandidate(domains, res.coeffs, dCfg, res.vergs);
      var zeroSc = _scoreCandidate(domains, new Float64Array(modes.length), dCfg, res.vergs);

      _last = {
        dCfg: dCfg, modes: modes, coeffs: res.coeffs, domains: domains,
        vergs: res.vergs, entry: entry, evals: res.evals,
        corneaSignature: dCfg.corneaSignature || null,
        scores: { before: zeroSc.S, after: sc.S }
      };
      _last.implantCylinder = implantCyl;
      _last.cylinderAudit = cylinderAudit;
      // Stamp the provisional catalogue entry too: changing Settings after a
      // design must not silently replay it through another optical model.
      try {
        var provisionalRecord = _buildRecordFromLast(name);
        var provisionalContext = {
          recordId: null, name: name, cornea: provisionalRecord.cornea || null,
          corneaSignature: provisionalRecord.cornea && root.customIOLLibrary
            ? root.customIOLLibrary.corneaSignature(provisionalRecord.cornea) : null,
          design: provisionalRecord.design, result: provisionalRecord.result,
          pairingEnforced: true, provisional: true
        };
        gridObj.customIOL = provisionalContext;
        if (entry && entry.data) entry.data.customIOL = provisionalContext;
      } catch (_) {}
      try { root.__AIOLCUSTOM_LAST = _last; } catch (_) {}
      // Hand the fresh design to the interactive positioning panel (step 5).
      // It is a separate module and must never be able to break a synthesis,
      // hence the guard: a failure there is reported inside its own card.
      try {
        if (root.customIOLPosePlay && typeof root.customIOLPosePlay.refresh === 'function') {
          root.customIOLPosePlay.refresh();
        }
      } catch (_) {}
      var poseTxt = 'dec(' + (dCfg.pose.decXmm || 0).toFixed(2) + ', ' + (dCfg.pose.decYmm || 0).toFixed(2) +
        ') mm · tilt(' + (dCfg.pose.tiltXdeg || 0).toFixed(1) + ', ' + (dCfg.pose.tiltYdeg || 0).toFixed(1) +
        ')° · rot ' + (dCfg.pose.rotDeg || 0).toFixed(0) + '°';
      var domTxt = domains.map(function (d) {
        var pi = d.propInfo || {};
        var tag = '';
        if (pi.active && pi.method === 'iol_plane_raybundle') {
          tag = ' [IOL-plane ray-bundle' +
            (Number.isFinite(pi.ELP_mm) ? ', ' + pi.ELP_mm.toFixed(2) + ' mm' : '') +
            (Number.isFinite(pi.R_iol_mm) ? ', beam ⌀ ' + (2 * pi.R_iol_mm).toFixed(2) + ' mm' : '') +
            ']';
        } else if (pi.active && pi.method === 'rayslope_full') {
          tag = ' [ray-slope full → IOL plane' +
            (Number.isFinite(pi.ELP_mm) ? ', ' + pi.ELP_mm.toFixed(2) + ' mm' : '') + ']';
        } else if (pi.active && pi.method === 'dai') {
          tag = ' [Dai → IOL plane]';
        } else if (!pi.active) {
          tag = ' [entrance plane]';
        }
        return d.label + ' ' + d.pupilMm.toFixed(1) + ' mm @ (' + d.center.dx.toFixed(2) + ', ' +
          d.center.dy.toFixed(2) + ')' + tag;
      }).join(' · ');
      var objTxt = dCfg.objective === 'far'
        ? 'maximize ' + _metricLabel(dCfg) + ' at ' + dCfg.vergA + ' D'
        : dCfg.objective === 'range'
          ? 'maximize MIN of ' + _metricLabel(dCfg) + ' on [' + Math.min(dCfg.vergA, dCfg.vergB) + ' ; ' + Math.max(dCfg.vergA, dCfg.vergB) + '] D'
          : 'maximize the CONTIGUOUS vergence span containing ' + dCfg.dofAnchorD +
            ' D with ' + _metricLabel(dCfg) + ' ≥ ' + dCfg.threshold;

      // R2 (P2-1) — expose contiguity: a discontinuous (bifocal-like) result
      // must be visible, not hidden behind a cumulative number.
      var dofTxt = '';
      if (dCfg.objective === 'dof') {
        var parts = [];
        sc.perDomain.forEach(function (r, i) {
          if (!r.dof) return;
          parts.push(domains[i].label + ': anchored contiguous <b>' + r.dof.containingAnchor.toFixed(2) +
            ' D</b>' + (Number.isFinite(r.dof.anchorLo) ? ' [' + r.dof.anchorLo.toFixed(2) + ' ; ' + r.dof.anchorHi.toFixed(2) + ' D]' : '') +
            ' · widest anywhere ' + r.dof.contiguous.toFixed(2) + ' D' +
            ' · cumulative ' + r.dof.cumulative.toFixed(2) + ' D · ' + r.dof.islands + ' island(s)' +
            (r.dof.islands > 1 ? ' <span style="color:#b91c1c; font-weight:700;">— DISCONTINUOUS</span>' : ''));
        });
        if (parts.length) dofTxt = '<br>Depth of focus — ' + parts.join(' · ');
      }
      // R3 — say plainly which directions the focus normalisation annihilates,
      // and that the design score IS the simulated one.
      var frozenTxt = (res.frozenModes && res.frozenModes.length)
        ? '<br><span style="color:#64748b;">Focus-normalised design: the simulator re-references ' +
          'piston/tilt/defocus on the cornea+IOL sum, so ' +
          res.frozenModes.map(function (k) { return 'Z(' + k.replace(':', ',') + ')'; }).join(', ') +
          ' cannot change the result and was frozen. The score below is the one the ' +
          'simulation delivers, not a design-only figure.</span>'
        : '';
      var seedTxt = res.lsqSeedUsed
        ? ' Started from the closed-form least-squares pre-compensation.'
        : ' <span style="color:#92400e;">Least-squares seed unavailable — started from zero.</span>';

      // R5 — why a design is as good as it is, in one line.
      var capTxt = '';
      if (res.capture) {
        var cap = res.capture;
        var limited = cap.capturedPct < 90;
        capTxt = '<br><b>Single-domain RMS cancellation estimate</b> on the ' + _esc(cap.domain) + ' domain (' +
          cap.pupilMm.toFixed(1) + ' mm): the corneal wavefront carries <b>' +
          cap.corneaRmsUm.toFixed(3) + ' µm RMS</b>; this mode family can cancel <b' +
          (limited ? ' style="color:#b91c1c;"' : '') + '>' + cap.capturedPct.toFixed(1) +
          ' %</b> of it, leaving <b>' + cap.floorRmsUm.toFixed(3) + ' µm RMS</b> that ' +
          'the least-squares seed cannot remove on this reference domain. This is not a ceiling ' +
          'for the selected metric or for a weighted multi-domain score. ' +
          (limited
            ? '<span style="color:#b91c1c;">The MODE FAMILY is the limiting factor here — ' +
              'raise nMax, or switch to the complete family (revolution+cylinder cannot ' +
              'correct coma, trefoil or any odd/asymmetric term).</span>'
            : 'The family is not the limiting factor.') +
          (cap.clippedAtBound
            ? ' <span style="color:#b91c1c;">' + cap.clippedAtBound + ' coefficient(s) of the ' +
              'ideal correction exceed the |coeff| bound — raise it.</span>'
            : '');
      }
      if (res.saturated && res.saturated.length) {
        capTxt += '<br><span style="color:#b91c1c;">⚠ ' + res.saturated.length +
          ' coefficient(s) pinned at the ±' + dCfg.bound + ' µm bound (' +
          _esc(res.saturated.slice(0, 6).join(', ')) +
          (res.saturated.length > 6 ? ', …' : '') + ') — the bound is truncating the ' +
          'correction, raise it and re-run.</span>';
      }
      var budgetTxt = 'Search: ' + modes.length + ' free coefficients, ' + res.evals +
        ' evaluations' + (dCfg.budgetRaised
          ? ' (budget raised from ' + dCfg.askedBudget + ' to ' + dCfg.budget + ' = ' +
            MIN_EVALS_PER_VARIABLE + '×' + modes.length + ', the viability floor)'
          : ' (budget ' + dCfg.budget + ')') +
        (res.restarts ? ', ' + res.restarts + ' restart(s)' : '') + ', ' + dt + ' s.';
      // R2 (P2-3) — never present a truncated search as an optimum.
      var convTxt = dCfg.budgetConverged
        ? ''
        : '<br><span style="color:#92400e;">⚠ Budget below the level at which this ' +
          'family was measured to converge (' + dCfg.convergedBudget + ' evaluations = ' +
          CONVERGED_EVALS_PER_VARIABLE + '×' + modes.length + '). The result is a valid ' +
          'local optimum but not a converged one — raise the budget before drawing ' +
          'conclusions from the coefficient values.</span>';

      $('cioResults').style.display = 'block';
      $('cioSummary').innerHTML =
        '<div style="padding:10px 14px; background:#f0fdf4; border:1px solid #86efac; border-radius:8px; font-size:0.88em; line-height:1.6;">' +
        '<b>Custom IOL wavefront designed</b><br>' +
        'Objective: ' + _esc(objTxt) + '<br>' +
        'Pupil domains: ' + _esc(domTxt) + '<br>' +
        'Predicted IOL pose: ' + _esc(poseTxt) + '<br>' +
        (cylinderAudit.primary && cylinderAudit.primary.implant
          ? '<b>Optimized cylinder at the IOL-plane beam (' + _esc(cylinderAudit.primary.domain) +
            '): +' + cylinderAudit.primary.implant.cylD.toFixed(2) + ' D · IOL alignment axis ' +
            cylinderAudit.primary.implant.alignmentAxisDeg.toFixed(0) + '°</b> ' +
            '<span class="cioHint">(least-power meridian of the IOL; align near the steepest corneal meridian' +
            (cylinderAudit.primary.transportedCornea && Number.isFinite(cylinderAudit.primary.transportedCornea.alignmentAxisDeg)
              ? ' ' + cylinderAudit.primary.transportedCornea.alignmentAxisDeg.toFixed(0) + '°' : '') + ').</span><br>' +
            '<span class="cioHint">Transport QC: cornea ' +
            (cylinderAudit.primary.sourceCornea ? cylinderAudit.primary.sourceCornea.cylD.toFixed(2) + ' D entrance → ' : '') +
            (cylinderAudit.primary.transportedCornea ? cylinderAudit.primary.transportedCornea.cylD.toFixed(2) + ' D at IOL plane' : 'unavailable') +
            (Number.isFinite(cylinderAudit.primary.measuredCornealToIOLMagnification)
              ? ' (×' + cylinderAudit.primary.measuredCornealToIOLMagnification.toFixed(3) + ')' : '') +
            (Number.isFinite(cylinderAudit.primary.residualCylinderD)
              ? ' · residual ' + cylinderAudit.primary.residualCylinderD.toFixed(2) + ' D' : '') + '.</span><br>'
          : '') +
        '<span class="cioHint">Intrinsic central/paraxial cylinder from every ρ² term on the full ' +
        implantCyl.coefficientDiameterMm.toFixed(1) + '-mm optic: +' + implantCyl.cylD.toFixed(2) +
        ' D' + (Number.isFinite(implantCyl.alignmentAxisDeg)
          ? ' @ IOL least-power/mark axis ' + implantCyl.alignmentAxisDeg.toFixed(0) + '°' : '') +
        '. This can differ from the beam-equivalent value when Z(4/6,±2) are present.</span><br>' +
        _esc(budgetTxt) + seedTxt + convTxt + capTxt + frozenTxt + '<br>' +
        'Score with no custom phase correction: <b>' + zeroSc.S.toFixed(4) + '</b> → with custom pattern: <b style="color:#166534;">' + sc.S.toFixed(4) + '</b>' +
        dofTxt +
        (entry ? '<br>Implant added to the list as <b>' + _esc(entry.name) + '</b> — it is now available in every analysis tab (simulation, bench, vergence, robustness…).' : '') +
        (covWarn ? '<br><span style="color:#92400e;">' + _esc(covWarn) + '</span>' : '') +
        '</div>';
      $('cioCoeffs').innerHTML = _monofocalComparisonControlsHtml(dCfg) +
        _zernikeOrderKeyHtml() +
        '<div id="cioCoeffPlot"></div>' +
        _renderResidual(domains, res.coeffs);
      _plotCoeffHistogram('cioCoeffPlot', modes, res.coeffs);
      _bindMonofocalComparison();
      _plotImplantMap('cioMapPlot', modes, res.coeffs, dCfg);
      _plotTFCurves('cioTFPlot', domains, modes, res.coeffs, dCfg);
      var rb = $('cioRobustBtn');
      if (rb) rb.disabled = false;
      // Offer to save the design under a user-chosen name, paired with its cornea.
      var snEl = $('cioSaveName');
      if (snEl) snEl.value = _defaultSaveName();
      var smEl = $('cioSaveMsg');
      if (smEl) smEl.style.display = 'none';
      _renderSaveCard();
      _setMsg(msgEl, 'Done. Score ' + zeroSc.S.toFixed(4) + ' → ' + sc.S.toFixed(4) + ' (' + _metricLabel(dCfg) +
        '). Give it a name below to save it in the <b>Custom IOL</b> catalogue category.', 'info');
    } catch (e) {
      _setMsg(msgEl, 'ERROR: ' + _esc(e && e.message || e), 'error');
      if (typeof console !== 'undefined' && console.error) console.error('[customIOLTab]', e);
    } finally {
      _running = false;
      if (btn) btn.disabled = false;
    }
  }

  // ── Custom IOL library (save / load / pairing) ────────────────────
  function _lib() { return root.customIOLLibrary || null; }

  function _defaultSaveName() {
    var L = _lib();
    var idn = L ? L.corneaIdentity() : null;
    var d = _last && _last.dCfg;
    var who = (idn && idn.label ? idn.label : 'cornea') + (idn && idn.eye ? ' ' + idn.eye : '');
    if (!d) return who;
    var obj = d.objective === 'far' ? 'far @' + d.vergA + 'D'
      : d.objective === 'range' ? 'DoF ' + d.vergA + '→' + d.vergB + 'D'
        : 'DoF ≥' + d.threshold;
    return who + ' — ' + obj;
  }

  function _renderSaveCard() {
    var el = $('cioSaveCornea');
    if (!el) return;
    var L = _lib();
    var idn = L ? L.corneaIdentity() : null;
    var nameEl = $('cioSaveName');
    if (nameEl && !nameEl.value) nameEl.value = _defaultSaveName();
    if (!idn) {
      el.innerHTML = '<span style="color:#92400e;">No cornea identity available — the design will be saved without a pairing.</span>';
      return;
    }
    var bits = [];
    if (idn.patient || idn.label) bits.push('<b>' + _esc(idn.patient || idn.label) + '</b>');
    if (idn.eye) bits.push(_esc(String(idn.eye)));
    if (Number.isFinite(idn.K1_D) && Number.isFinite(idn.K2_D)) {
      bits.push('K ' + idn.K1_D.toFixed(2) + '/' + idn.K2_D.toFixed(2) + ' D' +
        (Number.isFinite(idn.axis_deg) ? ' @ ' + idn.axis_deg.toFixed(0) + '°' : ''));
    }
    if (idn.instrument) bits.push(_esc(String(idn.instrument)));
    el.innerHTML = 'Will be paired with: ' + bits.join(' · ') +
      '. The Zernike coefficients, the pupil domains, the predicted pose, the objective and the scores are stored with it.';
  }

  function _buildRecordFromLast(name) {
    if (!_last) throw new Error('Nothing to save — run a design first.');
    var L = _lib();
    var d = _last.dCfg;
    var sc = _last.scores || {};
    return {
      name: name,
      optic: {
        diameterMm: OPTIC_DIAM_MM, gridN: FINAL_GRID_N,
        wavelengthNm: Number.isFinite(d.cfg.wavelength) ? d.cfg.wavelength : 555
      },
      modes: _last.modes,
      coeffs: Array.prototype.slice.call(_last.coeffs),
      cornea: d.corneaIdentity || (L ? L.corneaIdentity() : null),
      design: {
        objective: d.objective, vergA: d.vergA, vergB: d.vergB, vergStep: d.vergStep,
        threshold: d.threshold, dofMargin: d.dofMargin, dofAnchorD: d.dofAnchorD, metric: d.metric,
        metricLabel: _metricLabel(d),
        pupilPhoto: d.pupilPhoto, pupilMeso: d.pupilMeso, usePhoto: d.usePhoto,
        photoCenter: d.photoCenter, mesoShift: d.mesoShift,
        weights: { photopic: d.wPhoto, mesopic: d.wMeso },
        modeSet: d.modeSet, nMax: d.nMax, allowDefocus: d.allowDefocus, bound: d.bound,
        pose: d.pose, gridN: d.cfg.gridN,
        propagationEnabled: d.propagationEnabled,
        propagationMethod: d.propagationMethod,
        budget: d.budget, budgetConverged: d.budgetConverged,
        evaluations: _last.evals || null,
        propagation: (_last.domains || []).map(function (x) {
          var pi = x.propInfo || {};
          return { domain: x.label,
                   pupilDiameterMm: Number.isFinite(+x.pupilMm) ? +x.pupilMm : null,
                   active: !!pi.active, method: pi.method || 'off',
                   ELP_mm: Number.isFinite(pi.ELP_mm) ? pi.ELP_mm : null,
                   R_iol_mm: Number.isFinite(pi.R_iol_mm) ? pi.R_iol_mm : null,
                   corneaOPDConvention: pi.corneaOPDConvention || 'aiolsci_internal_opd_um',
                   corneaSourceSignature: pi.corneaSourceSignature || null,
                   plannedSIA: pi.plannedSIA || null };
        })
      },
      result: {
        scoreBefore: Number.isFinite(sc.before) ? sc.before : null,
        scoreAfter: Number.isFinite(sc.after) ? sc.after : null,
        // The clinical label is the regular-cylinder equivalent measured on
        // the transported IOL-plane beam.  The full-optic paraxial value is a
        // different manufacturing descriptor when higher-order m=2 modes are
        // present and is deliberately stored separately.
        equivalentPositiveCylinder: (_last.cylinderAudit &&
          _last.cylinderAudit.primary && _last.cylinderAudit.primary.implant) ||
          _last.implantCylinder || _implantCylinder(_last.modes, _last.coeffs),
        intrinsicParaxialCylinder: _last.implantCylinder ||
          _implantCylinder(_last.modes, _last.coeffs),
        cylinderAudit: _last.cylinderAudit || null,
        coverage: (_last.domains || []).map(function (x) {
          return { domain: x.label, outsideRatio: x.outsideRatio };
        })
      }
    };
  }

  function _onSaveDesign() {
    var msg = $('cioSaveMsg');
    var L = _lib();
    if (!L) { _setMsg(msg, 'The Custom IOL library module is not loaded.', 'error'); return; }
    if (!_last) { _setMsg(msg, 'Run a design first.', 'error'); return; }
    var nameEl = $('cioSaveName');
    var name = (nameEl && nameEl.value || '').trim() || _defaultSaveName();
    try {
      var out = L.save(_buildRecordFromLast(name));
      _dropProvisionalEntries();          // the saved record replaces the draft
      var mat = L.materialize(out.record);
      _renderLibrary();
      _setMsg(msg, '<b>Saved.</b> “' + _esc(out.record.name) + '” is now in the <b>Custom IOL</b> ' +
        'category of the catalogue' + (mat.alreadyPresent ? ' (already present)' : '') +
        ' — select it as the single implant, or tick it in multi-implant mode to compare it ' +
        'with commercial lenses. All analyses (through-focus, MTF, optotypes, vergence, ' +
        'robustness) accept it like any other lens.' +
        (out.persisted ? '' : ' <span style="color:#92400e;">Browser storage unavailable ' +
          '(' + _esc(out.reason || 'unknown') + ') — the design lives in this session only: ' +
          'use “Export library (JSON)” to keep it.</span>'), out.persisted ? 'info' : 'warn');
    } catch (e) {
      _setMsg(msg, 'Save failed: ' + _esc(e && e.message || e), 'error');
    }
  }

  function _renderPairingWarning() {
    var box = $('cioPairingWarning');
    if (!box) return;
    var L = _lib();
    if (!L) { box.style.display = 'none'; return; }
    var bad = [];
    try { bad = L.mismatchedInCatalogue(); } catch (e) { bad = []; }
    if (!bad.length) { box.style.display = 'none'; box.innerHTML = ''; return; }
    var now = L.corneaIdentity();
    var rows = bad.map(function (b) {
      var dc = b.status.designCornea || {};
      return '<li>“' + _esc(b.record.name) + '” was designed for <b>' +
        _esc((dc.label || 'unknown') + (dc.eye ? ' ' + dc.eye : '')) + '</b></li>';
    }).join('');
    box.style.display = 'block';
    box.innerHTML = '<b>⚠ Custom IOL / cornea mismatch.</b> The cornea currently loaded is <b>' +
      _esc(now ? (now.label + (now.eye ? ' ' + now.eye : '')) : 'unknown') +
      '</b>, but the catalogue contains designed lenses computed for another eye:' +
      '<ul style="margin:4px 0 4px 18px;">' + rows + '</ul>' +
      'They are <b>blocked from clinical materialization and simulation</b>. ' +
      'Load the paired cornea; a cross-eye comparison requires an explicit research override.';
  }

  function _renderLibrary() {
    var host = $('cioLibList');
    if (!host) return;
    var L = _lib();
    if (!L) { host.innerHTML = '<span class="cioHint">Library module not loaded.</span>'; return; }

    var hint = $('cioLibStorageHint');
    if (hint) {
      hint.innerHTML = L.storageAvailable()
        ? 'Saved in this browser · ' + L.count() + ' design(s).'
        : '<span style="color:#92400e;">Browser storage unavailable on this origin — export to JSON to keep your designs.</span>';
    }

    var rows = L.list();
    if (!rows.length) {
      host.innerHTML = '<span class="cioHint">No design saved yet. Run a design, then use “Save &amp; add to catalogue”.</span>';
      _renderPairingWarning();
      return;
    }
    var loadedIds = {};
    L.materializedEntries().forEach(function (e) { loadedIds[e._customIOLRecordId] = e; });

    var html = '<table style="border-collapse:collapse; font-size:0.82em; background:#fff; border:1px solid #e2e8f0; width:100%;">' +
      '<tr style="background:#eef2ff;">' +
      '<th style="padding:4px 8px; text-align:left;">Name</th>' +
      '<th style="padding:4px 8px; text-align:left;">Cornea</th>' +
      '<th style="padding:4px 8px; text-align:left;">Objective</th>' +
      '<th style="padding:4px 8px; text-align:right;">Score</th>' +
      '<th style="padding:4px 8px;">Pairing</th>' +
      '<th style="padding:4px 8px;">Catalogue</th>' +
      '<th style="padding:4px 8px;"></th></tr>';

    rows.forEach(function (r) {
      var st = L.pairingStatus(r);
      var pairTxt = st.state === 'match' ? '<span style="color:#166534;">✓ this cornea</span>'
        : st.state === 'mismatch' ? '<span style="color:#b91c1c; font-weight:700;">≠ other eye</span>'
          : '<span style="color:#64748b;">—</span>';
      var d = r.design || {};
      var objTxt = d.objective === 'far' ? 'far @ ' + d.vergA + ' D'
        : d.objective === 'range' ? 'min on ' + d.vergA + '→' + d.vergB + ' D'
          : d.objective === 'dof' ? 'contiguous ≥ ' + d.threshold : '—';
      var res = r.result || {};
      var scoreTxt = Number.isFinite(res.scoreAfter)
        ? (Number.isFinite(res.scoreBefore) ? res.scoreBefore.toFixed(3) + ' → ' : '') + res.scoreAfter.toFixed(3)
        : '—';
      var loaded = !!loadedIds[r.id];
      var cor = r.cornea || {};
      html += '<tr style="border-top:1px solid #e2e8f0;">' +
        '<td style="padding:4px 8px;"><b>' + _esc(r.name) + '</b><br>' +
        '<span style="color:#64748b;">' + _esc((r.createdAt || '').slice(0, 10)) + ' · ' +
        (r.coeffs || []).length + ' coeff. · ' + _esc(d.modeSet || '') + ' nMax ' + _esc(String(d.nMax || '')) + '</span></td>' +
        '<td style="padding:4px 8px;">' + _esc((cor.label || '—') + (cor.eye ? ' ' + cor.eye : '')) +
        (Number.isFinite(cor.K1_D) && Number.isFinite(cor.K2_D)
          ? '<br><span style="color:#64748b;">K ' + cor.K1_D.toFixed(2) + '/' + cor.K2_D.toFixed(2) + '</span>' : '') + '</td>' +
        '<td style="padding:4px 8px;">' + _esc(objTxt) + '<br><span style="color:#64748b;">' + _esc(d.metricLabel || d.metric || '') + '</span></td>' +
        '<td style="padding:4px 8px; text-align:right; font-family:monospace;">' + scoreTxt + '</td>' +
        '<td style="padding:4px 8px; text-align:center;">' + pairTxt + '</td>' +
        '<td style="padding:4px 8px; text-align:center;">' +
        (loaded ? '<span style="color:#166534;">loaded</span>' : '<span style="color:#64748b;">not loaded</span>') + '</td>' +
        '<td style="padding:4px 8px; white-space:nowrap;">' +
        (loaded
          ? '<button data-cio-unload="' + r.id + '" style="padding:3px 8px; font-size:0.9em; cursor:pointer;">Remove from catalogue</button>'
          : '<button data-cio-load="' + r.id + '" style="padding:3px 8px; font-size:0.9em; cursor:pointer; background:#1d4ed8; color:#fff; border:none; border-radius:4px;">Load into catalogue</button>') +
        ' <button data-cio-del="' + r.id + '" title="Delete this saved design" style="padding:3px 8px; font-size:0.9em; cursor:pointer;">🗑</button>' +
        '</td></tr>';
    });
    html += '</table>';
    host.innerHTML = html;

    host.querySelectorAll('[data-cio-load]').forEach(function (b) {
      b.addEventListener('click', function () {
        try { L.materialize(b.getAttribute('data-cio-load')); _renderLibrary(); }
        catch (e) { alert('Load failed: ' + (e && e.message || e)); }
      });
    });
    host.querySelectorAll('[data-cio-unload]').forEach(function (b) {
      b.addEventListener('click', function () {
        L.unmaterialize(b.getAttribute('data-cio-unload')); _renderLibrary();
      });
    });
    host.querySelectorAll('[data-cio-del]').forEach(function (b) {
      b.addEventListener('click', function () {
        var id = b.getAttribute('data-cio-del');
        var rec = L.get(id);
        if (!rec) return;
        if (!confirm('Delete the saved design “' + rec.name + '”?\nThis cannot be undone (export first if you want to keep it).')) return;
        L.unmaterialize(id); L.remove(id); _renderLibrary();
      });
    });
    _renderPairingWarning();
  }

  function _wireLibraryUI() {
    var L = _lib();
    var saveBtn = $('cioSaveBtn');
    if (saveBtn) saveBtn.addEventListener('click', _onSaveDesign);
    var exp = $('cioLibExportBtn');
    if (exp) exp.addEventListener('click', function () {
      if (!L) return;
      if (!L.count()) { alert('The library is empty — nothing to export.'); return; }
      L.exportToFile();
    });
    var imp = $('cioLibImport');
    if (imp) imp.addEventListener('change', function () {
      var f = imp.files && imp.files[0];
      if (!f || !L) return;
      var rd = new FileReader();
      rd.onload = function () {
        try {
          var r = L.importPayload(JSON.parse(String(rd.result)));
          _renderLibrary();
          alert('Import complete — ' + r.added + ' added, ' + r.updated + ' updated' +
            (r.skipped ? ', ' + r.skipped + ' skipped (invalid)' : '') + '.' +
            (r.persisted ? '' : '\nBrowser storage unavailable: this session only.'));
        } catch (e) {
          alert('Import failed: ' + (e && e.message || e));
        }
        imp.value = '';
      };
      rd.readAsText(f);
    });
    _renderLibrary();
  }

  // ── Context banner ────────────────────────────────────────────────
  function _refreshContext() {
    var el = $('cioContext');
    if (!el) return;
    if (!_hasCornea()) {
      el.innerHTML = '<span style="color:#92400e;">No cornea loaded — import a Pentacam quadruplet or pick an example eye first.</span>';
      return;
    }
    var pose = _predictedPose();
    var pc = _pupilCenterRaw();
    // R6 — surface a propagation method the designer cannot model BEFORE the
    // user spends a run on it.
    var propWarn = '';
    try {
      var pEl = document.getElementById('cfgZernikePropagation');
      var mEl = document.getElementById('cfgPropagationMethod');
      var on = pEl ? pEl.checked !== false : true;
      var meth = (mEl && mEl.value) ? String(mEl.value) : 'iol_plane_raybundle';
      if (on && meth !== 'dai' && meth !== 'rayslope_full' && meth !== 'iol_plane_raybundle') {
        propWarn = '<div style="margin-top:6px; padding:7px 10px; border-radius:5px; ' +
          'background:#fff7ed; border:1px solid #fdba74; color:#7c2d12;">' +
          '<b>⚠ Propagation method “' + _esc(meth) + '” is a research path the designer does ' +
          'not model.</b> It rebuilds the focus reference itself (natural image reference ' +
          'sphere, no piston/tilt/defocus removal), so the design score and the simulated ' +
          'score would not describe the same optical system. Switch Settings → Propagation ' +
          'method to “★ IOL-plane ray-bundle” (the default) or “Ray-slope full” before ' +
          'designing.</div>';
      } else if (on && meth === 'iol_plane_raybundle') {
        propWarn = '<div style="margin-top:6px; font-size:0.95em; color:#166534;">' +
          '✓ IOL-plane ray-bundle (default) — the designer runs the same true double-surface ' +
          'ray landing and the same transport kernel, then resamples the implant map onto the ' +
          'transported beam and removes piston/tilt/defocus once from the sum, exactly like ' +
          'composeCombinedField().</div>';
      } else if (on && meth === 'rayslope_full') {
        propWarn = '<div style="margin-top:6px; font-size:0.95em; color:#166534;">' +
          '✓ Ray-slope full — the designer applies the same corneal ' +
          'transport, physical IOL plane and IOL-plane mask the simulation will use.</div>';
      }
    } catch (e) {}
    el.innerHTML =
      'Cornea: <b>' + _esc(_corneaName()) + '</b> · Pentacam pupil center (raw grid): <b>(' +
      pc.dx.toFixed(3) + ', ' + pc.dy.toFixed(3) + ') mm</b> · predicted IOL pose: dec(' +
      (pose.decXmm || 0).toFixed(2) + ', ' + (pose.decYmm || 0).toFixed(2) + ') mm, tilt(' +
      (pose.tiltXdeg || 0).toFixed(1) + ', ' + (pose.tiltYdeg || 0).toFixed(1) + ')°, rot ' +
      (pose.rotDeg || 0).toFixed(0) + '° <span style="color:#64748b;">(physiologic baseline ⊕ Simulation-Parameters delta — the wavefront pattern is positioned on the optic accordingly)</span>' +
      propWarn;
  }

  // R5 — coverage preview across the pupil diameters the SIMULATION will use.
  // The main run refuses any pupil where the implant covers < 99.5 % of the
  // mask, which is why some diameters silently disappear from the
  // through-focus and optotype matrices. Showing it here, before the design,
  // removes the surprise — and makes clear whether a missing diameter is the
  // designed lens's fault or the cornea's.
  function _simPupilList() {
    var raw = _val('cfgPupils', '');
    var vals = String(raw).split(/[,;\s]+/)
      .map(function (x) { return parseFloat(String(x).replace(',', '.')); })
      .filter(function (v) { return Number.isFinite(v) && v > 0; });
    return vals.length ? vals : [2, 3, 4, 4.5, 5];
  }

  function _coverageAtPupil(diamMm, center, pose, designCfg) {
    // Use the actual selected transport, including the ray-bundle target-world
    // alignment and its bilinear boundary erosion. This is deliberately the
    // same preparation path as the optimizer/simulator, not an entrance-plane
    // geometric proxy.
    var probe = Object.assign({}, designCfg || _readDesignCfg(), {
      pose: pose, coverageProbe: true
    });
    probe.cfg = Object.assign({}, probe.cfg, { gridN: 64 });
    var dom = _prepareDomain('coverage ' + diamMm.toFixed(2) + ' mm', diamMm, center,
      probe, [{ n: 0, m: 0, key: '0:0' }], 1);
    return 100 * (1 - dom.outsideRatio);
  }

  function _renderCoveragePreview() {
    var host = $('cioCoveragePreview');
    if (!host) return;
    if (!_hasCornea()) { host.innerHTML = ''; return; }
    var pose, center, designCfg;
    try {
      designCfg = _readDesignCfg();
      pose = _predictedPose();
      var pc = _pupilCenterRaw();
      center = { dx: pc.dx, dy: pc.dy };
    } catch (e) { host.innerHTML = ''; return; }

    var cells = '';
    var anySkip = false;
    _simPupilList().forEach(function (d) {
      var pct;
      try { pct = _coverageAtPupil(d, center, pose, designCfg); } catch (e) { pct = NaN; }
      var okSim = Number.isFinite(pct) && pct >= SIM_MIN_COVERAGE_PCT;
      if (!okSim) anySkip = true;
      cells += '<td style="padding:2px 10px; text-align:center; ' +
        (okSim ? 'color:#166534;' : 'color:#b91c1c; font-weight:700;') + '">' +
        d.toFixed(1) + ' mm<br><span style="font-size:0.9em;">' +
        (Number.isFinite(pct) ? pct.toFixed(1) + ' %' : '—') + '</span></td>';
    });
    host.innerHTML =
      '<div style="color:#334155;">Designed-lens coverage at the simulation pupils after the selected optical transport (predicted pose) — the run ' +
      'skips any pupil below ' + SIM_MIN_COVERAGE_PCT + ' %:</div>' +
      '<table style="border-collapse:collapse; margin-top:3px; background:#fff; border:1px solid #e2e8f0;"><tr>' +
      cells + '</tr></table>' +
      (anySkip
        ? '<div style="color:#92400e; margin-top:3px;">Red diameters will not appear in the through-focus / optotype matrices for this lens.</div>'
        : '<div style="color:#64748b; margin-top:3px;">All simulation pupils are fully covered by the 6-mm optic. A diameter missing from the matrices therefore comes from the cornea or the commercial lens being compared, not from this design.</div>');
  }

  function _wireObjectiveUI() {
    var sel = $('cioObjective');
    if (!sel) return;
    function upd() {
      var v = sel.value;
      var bWrap = $('cioVergBWrap'), tWrap = $('cioThresholdWrap'), mWrap = $('cioDofMarginWrap'),
          aWrap = $('cioDofAnchorWrap');
      if (bWrap) bWrap.style.display = (v === 'far') ? 'none' : 'inline-flex';
      if (tWrap) tWrap.style.display = (v === 'dof') ? 'inline-flex' : 'none';
      if (mWrap) mWrap.style.display = (v === 'dof') ? 'inline-flex' : 'none';
      if (aWrap) aWrap.style.display = (v === 'dof') ? 'inline-flex' : 'none';
    }
    sel.addEventListener('change', upd);
    upd();
  }

  // R2 (P2-3) — show the number of free coefficients and the budget floor so
  // the user cannot unknowingly run a 42-variable search on 400 evaluations.
  function _wireVarHint() {
    var hint = $('cioVarHint');
    if (!hint) return;
    function upd() {
      var ms = _val('cioModeSet', 'revcyl');
      var nMax = parseInt(_val('cioNMax', '6'), 10) || 6;
      var nVar = _buildModeList(ms, nMax, _chk('cioAllowDefocus', true)).length;
      var floor = MIN_EVALS_PER_VARIABLE * nVar;
      var conv = CONVERGED_EVALS_PER_VARIABLE * nVar;
      var asked = parseInt(_val('cioBudget', '400'), 10) || 400;
      var nMaxEl = $('cioNMax'), defocusEl = $('cioAllowDefocus'), metricEl = $('cioMetric');
      var fixedAstigFamily = ms === 'astig_m2';
      if (nMaxEl) nMaxEl.disabled = fixedAstigFamily;
      if (defocusEl) defocusEl.disabled = fixedAstigFamily;
      if (metricEl) {
        if (fixedAstigFamily) metricEl.value = 'csfMtfa';
        metricEl.disabled = fixedAstigFamily;
      }
      hint.innerHTML = '<b>' + nVar + '</b> free coefficients · viability floor ' + floor +
        (fixedAstigFamily ? ' · fixed set Z(2/4/6,±2)' : '') +
        (asked < floor ? ' <span style="color:#b91c1c; font-weight:700;">(will be raised from ' +
          asked + ')</span>' : '') +
        ' · measured convergence at <b>' + conv + '</b>' +
        (asked < conv && asked >= floor
          ? ' <span style="color:#92400e; font-weight:700;">— current budget is below convergence</span>'
          : '') + '.';
    }
    ['cioModeSet', 'cioNMax', 'cioAllowDefocus', 'cioBudget', 'cioMetric'].forEach(function (id) {
      var el = $(id);
      if (el) el.addEventListener('change', upd);
      if (el && el.tagName === 'INPUT') el.addEventListener('input', upd);
    });
    upd();
  }
  function _wireDomainMode() {
    var sel = $('cioDomainMode');
    if (!sel) return;
    function upd() {
      var v = sel.value;
      var cw = $('cioCustomDiamsWrap');
      if (cw) cw.style.display = (v === 'custom') ? 'inline-flex' : 'none';
      document.querySelectorAll('#tabCustomIOL .cioWeightPhotoWrap, #tabCustomIOL .cioWeightMesoWrap')
        .forEach(function (el) { el.style.display = (v === 'both') ? 'inline-flex' : 'none'; });
      var hint = $('cioDomainHint');
      if (hint) {
        hint.innerHTML = v === 'meso' ? 'The pattern is optimised on the mesopic pupil only.'
          : v === 'photo' ? 'The pattern is optimised on the photopic pupil only.'
            : v === 'both' ? 'Both domains are scored, combined with the weights below.'
              : 'One domain per diameter entered, equally weighted, all centred like the mesopic pupil.';
      }
      _renderCoveragePreview();
    }
    sel.addEventListener('change', upd);
    ['cioPupilMeso', 'cioPupilPhoto', 'cioMesoShiftX', 'cioMesoShiftY', 'cioCustomDiams'].forEach(function (id) {
      var el = $(id);
      if (el) el.addEventListener('change', _renderCoveragePreview);
    });
    upd();
  }

  function _wirePhotoOverride() {
    var cb = $('cioPhotoOverride');
    if (!cb) return;
    function upd() {
      var on = cb.checked;
      ['cioPhotoCx', 'cioPhotoCy'].forEach(function (id) {
        var el = $(id);
        if (el) el.disabled = !on;
      });
      if (on) {
        var auto = _pupilCenterRaw();
        if ($('cioPhotoCx') && $('cioPhotoCx').value === '') $('cioPhotoCx').value = auto.dx.toFixed(3);
        if ($('cioPhotoCy') && $('cioPhotoCy').value === '') $('cioPhotoCy').value = auto.dy.toFixed(3);
      }
    }
    cb.addEventListener('change', upd);
    upd();
  }

  function _bind() {
    if (_bind._done) return;
    if (!$('cioRunBtn')) return;   // markup absent (profile without the tab)
    _bind._done = true;
    $('cioRunBtn').addEventListener('click', _onRun);
    var rb = $('cioRobustBtn');
    if (rb) rb.addEventListener('click', function () { _runRobustness(); });
    _wireObjectiveUI();
    _wireDomainMode();
    _wirePhotoOverride();
    _wireVarHint();
    _wireLibraryUI();
    var tabBtn = document.querySelector('.tab[data-tab="tabCustomIOL"]');
    if (tabBtn && !tabBtn._cioL) {
      tabBtn._cioL = true;
      tabBtn.addEventListener('click', function () {
        setTimeout(function () { _refreshContext(); _renderLibrary(); _renderCoveragePreview(); }, 120);
      });
    }
    document.addEventListener('aiolsci:cornea-changed', function () {
      setTimeout(function () { _refreshContext(); _renderLibrary(); _renderSaveCard(); _renderCoveragePreview(); }, 60);
      _monoRunToken++;
      _monoComparisonRunning = false;
      _last = null;
      var rb2 = $('cioRobustBtn');
      if (rb2) rb2.disabled = true;
      var resEl = $('cioResults');
      if (resEl) resEl.style.display = 'none';
    });
    _refreshContext();
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', _bind);
    else _bind();
  }

  root.customIOLTab = {
    run: _onRun,
    runRobustness: _runRobustness,
    refreshContext: _refreshContext,
    saveDesign: _onSaveDesign,
    refreshLibrary: _renderLibrary,
    buildRecordFromLast: _buildRecordFromLast,
    _internals: {
      buildModeList: _buildModeList,
      basisMatrix: _basisMatrix,
      alignOperator: _alignOperator,
      opticFrameCoords: _opticFrameCoords,
      buildImplantGrid: _buildImplantGrid,
      implantCylinder: _implantCylinder,
      measureCylinderField: _measureCylinderField,
      implantCylinderAudit: _implantCylinderAudit,
      dofSpan: _dofSpan,
      dofSpans: _dofSpans,
      residualReport: _residualReport,
      registerImplant: _registerImplant,
      MAX_OUTSIDE_OPTIC_RATIO: MAX_OUTSIDE_OPTIC_RATIO,
      MIN_EVALS_PER_VARIABLE: MIN_EVALS_PER_VARIABLE,
      CONVERGED_EVALS_PER_VARIABLE: CONVERGED_EVALS_PER_VARIABLE,
      opticSampleAvailable: _opticSampleAvailable,
      lsqSeed: _lsqSeed,
      nullModeIndices: _nullModeIndices,
      vergenceListForObjective: _vergenceListForObjective,
      prepareDomain: _prepareDomain,
      optimize: _optimize,
      scoreCandidate: _scoreCandidate,
      scoreDomain: _scoreDomain,
      metricAtVergence: _metricAtVergence,
      composeTotal: _composeTotal,
      monofocalComparisonCfg: _monofocalComparisonCfg,
      coefficientDelta: _coefficientDelta,
      runMonofocalComparison: _runMonofocalComparison,
      pupilCenterRaw: _pupilCenterRaw,
      readDesignCfg: _readDesignCfg,
      runtimePropagationSelection: _runtimePropagationSelection,
      resolveIOLPlane: _resolveIOLPlane,
      regularMeta: _regularMeta,
      designCfgAtPhysicalELP: _designCfgAtPhysicalELP,
      basisAtPerturbedPose: _basisAtPerturbedPose,
      OPTIC_DIAM_MM: OPTIC_DIAM_MM
    }
  };

})(typeof window !== 'undefined' ? window : globalThis);
