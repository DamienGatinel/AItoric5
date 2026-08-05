/* ============================================================================
 * AIOLtoric5 — INTERACTIVE POSITIONING ROBUSTNESS ("pose play")
 * ----------------------------------------------------------------------------
 * A visual, hands-on replay of the operative pure-Z2 toric result. The pupil
 * stays fixed on the vertex frame; the already-optimized toric implant is
 * moved, tilted and rotated under it, and everything the eye would
 * see is recomputed: the residual wavefront inside the pupil, its Zernike
 * decomposition and RMS, a shared interactive through-focus optotype row, the through-frequency MTF
 * and the through-focus MTF.
 *
 * DESIGN NOTES — why it is built this way
 *
 * 1. THE IMPLANT IS SAMPLED, NOT RE-EXPANDED. Re-evaluating the Zernike basis
 *    at every pose costs (nModes x gridN^2) polynomial evaluations, which is
 *    tens of milliseconds and would make the panel stutter. Instead the design
 *    is synthesized ONCE onto its 6-mm optic grid (_buildImplantGrid, 257x257)
 *    and then read back through the PRODUCTION sampler, sampleImplant(), at
 *    every pose. That is both ~40x cheaper and strictly more faithful: it is
 *    literally the array the simulation builds, with the same bilinear
 *    interpolation and the same NaN outside the optic edge.
 *
 * 2. THE CORNEAL SIDE IS PREPARED ONCE PER PUPIL. _prepareDomain() resolves the
 *    cornea, the propagation transport, the FFT workspace, the apodisation and
 *    the optical support. None of that depends on the IOL pose, so it is done
 *    once per pupil diameter and reused across poses.
 *
 * 3. THE COMPOSITION CONTRACT IS THE SIMULATOR'S. total = cornea + implant,
 *    then piston/tilt/defocus removed from the SUM — never from the cornea
 *    alone. On the ray-bundle transport the implant map is additionally
 *    resampled onto the transported beam through the alignment operator the
 *    domain carries (dom.align), exactly as composeCombinedField() does.
 *
 * 4. COVERAGE IS NOT PAPERED OVER. When a pose pushes more than 0.5 % of the
 *    pupil off the 6-mm optic, the simulation SKIPS that pupil entirely. The
 *    panel says so and greys the metrics out rather than showing an optimistic
 *    number computed on a sub-aperture the app would refuse.
 *
 * 5. PREVIEW QUALITY IS DECLARED. While a control is being dragged the panel
 *    runs a coarser vergence grid and a shorter letter row so it can keep up
 *    with the pointer; the figures are labelled "preview". On release it
 *    recomputes at full quality. A number that is approximate always says so.
 * ==========================================================================*/
(function () {
  'use strict';

  var root = (typeof window !== 'undefined') ? window
    : (typeof globalThis !== 'undefined' ? globalThis : this);

  // ── Geometry of the display ───────────────────────────────────────
  var PLAY_HALF_MM = 5.5;      // half-width of the main figure, mm (vertex frame)
  var DISP_N = 181;            // display grid for the implant wavefront
  var RETICLE_R_MM = 5.0;      // radius of the graduated ring
  var TICK_MINOR_MM = 0.16;    // 10 deg tick length
  var TICK_MAJOR_MM = 0.34;    // 30 deg tick length
  var MAIN_PX = 470;           // plotted width of the main figure, px
  var OPTIC_R_MM = 3.0;

  // Coverage contract, identical to the designer and to hoaImpact's implantCov.
  var MAX_OUTSIDE_RATIO = 0.005;

  // ── Historical AIOL colour scale ──────────────────────────────────
  // Keep the same JET ramp used by the other wavefront/map views.  The OPD
  // bounds remain symmetric around zero; only the established colour coding
  // is restored here (blue → cyan → green → yellow → red).
  var WF_JET = [
    [0.000, 'rgb(0,0,131)'],
    [0.125, 'rgb(0,60,170)'],
    [0.250, 'rgb(5,255,255)'],
    [0.375, 'rgb(0,255,0)'],
    [0.500, 'rgb(128,255,0)'],
    [0.625, 'rgb(255,255,0)'],
    [0.750, 'rgb(255,170,0)'],
    [0.875, 'rgb(255,60,0)'],
    [1.000, 'rgb(128,0,0)']
  ];

  // Corneal-map palettes. Elevation and tangential curvature retain the Cornea
  // tab ranges. The axial replay is deliberately more discriminating: 35–50 D
  // with 80% of the chromatic ramp allocated to the physiological 39–47 D
  // interval, so regular astigmatic meridians remain legible in the 3-D scene.
  var CM_ELEV = [
    [0.000,'rgb(128,0,128)'],[0.083,'rgb(89,0,204)'],[0.167,'rgb(13,0,230)'],
    [0.250,'rgb(0,77,255)'],[0.333,'rgb(0,191,255)'],[0.417,'rgb(0,255,230)'],
    [0.500,'rgb(26,230,0)'],[0.583,'rgb(255,255,0)'],[0.667,'rgb(255,204,0)'],
    [0.750,'rgb(255,115,0)'],[0.833,'rgb(230,26,0)'],[0.917,'rgb(179,0,0)'],
    [1.000,'rgb(115,0,26)']
  ];
  var CM_CUR = [
    [0.000,'rgb(217,0,217)'],[0.050,'rgb(166,0,230)'],[0.100,'rgb(115,0,204)'],
    [0.150,'rgb(51,0,179)'],[0.200,'rgb(0,0,153)'],[0.225,'rgb(0,38,204)'],
    [0.275,'rgb(0,89,242)'],[0.325,'rgb(0,140,255)'],[0.375,'rgb(0,204,255)'],
    [0.400,'rgb(0,255,255)'],[0.425,'rgb(0,255,204)'],[0.450,'rgb(51,255,128)'],
    [0.475,'rgb(128,255,51)'],[0.500,'rgb(179,255,0)'],[0.525,'rgb(255,255,0)'],
    [0.550,'rgb(255,230,0)'],[0.575,'rgb(255,179,0)'],[0.600,'rgb(255,115,0)'],
    [0.650,'rgb(255,51,0)'],[0.700,'rgb(230,0,0)'],[0.800,'rgb(166,0,0)'],
    [0.900,'rgb(115,0,0)'],[1.000,'rgb(77,0,0)']
  ];
  var CORNEA_MAP_SPECS = {
    elevation: { mode: 'elevation', label: 'Anterior elevation vs BFS', shortLabel: 'elevation',
      unit: 'µm', zmin: -75, zmax: 75, zmid: 0, palette: 'ELEV' },
    axial: { mode: 'axial', label: 'Anterior axial curvature', shortLabel: 'axial curvature',
      unit: 'D', zmin: 35, zmax: 50, palette: 'CUR_AXIAL_PHYSIO' },
    tangential: { mode: 'tangential', label: 'Anterior tangential curvature', shortLabel: 'tangential curvature',
      unit: 'D', zmin: 30, zmax: 60, palette: 'CUR' }
  };

  // Shared page-wide Zernike palette. customIOLTab is loaded first in the
  // application and owns the canonical definition; this fallback only keeps
  // the residual chart readable in an isolated/module test.
  var ZERNIKE_ORDER_STYLE = root.AIOLCustomZernikeStyle || {
    palette: { 2: '#2563eb', 3: '#d97706', 4: '#7c3aed', 5: '#db2777', 6: '#0f766e', other: '#64748b' },
    color: function (n) { return this.palette[n] || this.palette.other; },
    guides: function () { return { shapes: [], annotations: [] }; }
  };

  function $(id) { return (typeof document !== 'undefined') ? document.getElementById(id) : null; }
  function _num(id, fb) { var e = $(id); var v = e ? parseFloat(e.value) : NaN; return Number.isFinite(v) ? v : fb; }
  function _G(name) {
    if (typeof root[name] === 'function') return root[name];
    try { if (typeof eval(name) === 'function') return eval(name); } catch (_) {}
    return null;
  }
  function _T() { return (root.customIOLTab && root.customIOLTab._internals) || null; }
  function _lastDesign() { return root.__AIOLTORIC5_POSE_LAST || null; }
  function _Plot() { return root.Plotly || root.PlotlyLib || null; }

  function _esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  // ── Module state ──────────────────────────────────────────────────
  var S = {
    ctx: null,             // prepared context (cornea + optic map + domain)
    delta: { decXmm: 0, decYmm: 0, tiltXdeg: 0, tiltYdeg: 0, rotDeg: 0 },
    pupilMm: 3.5,
    logmar: 0.3,
    corneaOn: true,
    corneaMapMode: 'axial',
    corneaAlpha: 0.35,
    raf: 0,
    pendingQuality: null,
    busy: false,
    lastEval: null,
    mainGeom: null,
    sharedWavefrontLimitUm: null,
    lastResidualScale: null,
    nominalLetterRefMax: null,
    // Display-only 3-D camera. It never changes the physical pose, the ray
    // bundle, the cylinder or any image-quality metric. Plotly's uirevision
    // keeps a trackpad orbit stable while the optical maps are recomputed.
    viewYawDeg: 0,
    cameraEye: null,
    mainPlotDiv: null,
    // The residual is a conventional en-face map by default. Its optional
    // 3-D view is a separate OPD relief (never a corneal/anatomical scene).
    residual3D: false,
    residualCameraEye: null,
    // When non-null, the shared optotype row replays the ranked-cost cursor at
    // the centred predicted pose. Pose controls clear this state explicitly.
    rankedCursor: null
  };

  // ══════════════════════════════════════════════════════════════════
  //  CONTEXT — everything that does not depend on the IOL pose
  // ══════════════════════════════════════════════════════════════════

  function _zeroPose() {
    return { decXmm: 0, decYmm: 0, rotDeg: 0, tiltXdeg: 0, tiltYdeg: 0 };
  }

  /**
   * The patient pupil-aperture centre, in the RAW topographer frame.
   *
   * There is exactly one authoritative resolution order in this app
   * (PoseResolver → R122 → DOM fallback) and the designer owns it. Reading the
   * DOM fields directly here would silently disagree with the pupil the design
   * was optimised on the moment a parsed Pentacam pose differs from a stale
   * manual override — so the designer's resolver is used, and the local
   * fallback exists only for the node tests, where no DOM is present.
   */
  function _pupilCentre() {
    // A pose replay belongs to the exact pupil domain used by the operative
    // optimization. Freeze that centre with the result; do not let a later UI
    // edit move the aperture underneath a fixed prescription.
    var frozen = _lastDesign();
    var fd = frozen && frozen.domains && frozen.domains[0];
    if (fd && fd.center && Number.isFinite(+fd.center.dx) && Number.isFinite(+fd.center.dy)) {
      return { dx: +fd.center.dx, dy: +fd.center.dy, source: 'frozen toric optimization' };
    }
    var T = _T();
    if (T && typeof T.pupilCenterRaw === 'function') {
      try {
        var p = T.pupilCenterRaw();
        if (p && Number.isFinite(+p.dx) && Number.isFinite(+p.dy)) {
          return { dx: +p.dx, dy: +p.dy, source: p.source || 'designer' };
        }
      } catch (_) {}
    }
    return { dx: _num('cfgApexPupilOffsetX', 0), dy: _num('cfgApexPupilOffsetY', 0), source: 'DOM fallback' };
  }

  function _eyeSide() {
    try {
      var st = APP && APP.appState && APP.appState.pentacam;
      var md = st && st.metadata || {};
      var side = String(md.eye || md.side || md.eyeSide || '').toUpperCase();
      return side === 'OD' || side === 'OS' ? side : null;
    } catch (_) { return null; }
  }

  function _siaContractKey(s) {
    if (!s || s.enabled !== true || !(+s.induced_cyl_D > 0)) return 'off';
    return [(+s.induced_cyl_D).toFixed(6),
      Number.isFinite(+s.induced_K2_axis_deg) ? (+s.induced_K2_axis_deg).toFixed(6) : 'na',
      Number.isFinite(+s.sigma_D) ? (+s.sigma_D).toFixed(6) : '0'].join('|');
  }

  /**
   * Build (or rebuild) the pose-independent context.
   * Throws with a human-readable reason; the caller shows it in the panel.
   */
  function _buildContext(pupilMm) {
    var T = _T();
    if (!T) throw new Error('The shared physical IOL-plane core is not loaded.');
    var last = _lastDesign();
    if (!last || !last.modes || !last.coeffs || !last.dCfg) {
      throw new Error('No toric result in memory. Run the Toric Optimizer first — ' +
        'this panel replays that fixed prescription under a moving implant; it never reoptimizes it.');
    }

    var dCfg = last.dCfg;
    var cfg = dCfg.cfg;
    var centre = _pupilCentre();

    // This panel is a replay of the optimization, not a new prescription. Refuse
    // a changed patient aperture, cornea, propagation method or physical IOL
    // plane rather than silently mixing a frozen implant with a new context.
    var expectedCentre = dCfg.photoCenter || (dCfg.domainSpecs && dCfg.domainSpecs[0]
      && dCfg.domainSpecs[0].center) || null;
    if (expectedCentre && (Math.abs(centre.dx - expectedCentre.dx) > 1e-9
        || Math.abs(centre.dy - expectedCentre.dy) > 1e-9)) {
      throw new Error('The patient pupil centre changed after optimization. Re-run the Toric Optimizer before using the positioning panel.');
    }
    if (dCfg.fixedToricPoseReplay !== true
        && typeof T.runtimePropagationSelection === 'function') {
      var nowProp = T.runtimePropagationSelection();
      var expectedMethod = dCfg.propagationEnabled === false ? 'off' : dCfg.propagationMethod;
      if (nowProp.method !== expectedMethod || nowProp.enabled !== (dCfg.propagationEnabled !== false)) {
        throw new Error('The cornea→IOL propagation setting changed after optimization (' +
          expectedMethod + ' → ' + nowProp.method + '). Re-run the Toric Optimizer.');
      }
    }
    try {
      var L = root.customIOLLibrary;
      var expectedSig = last.corneaSignature || dCfg.corneaSignature || null;
      if (expectedSig && L && typeof L.corneaIdentity === 'function'
          && typeof L.corneaSignature === 'function') {
        var nowSig = L.corneaSignature(L.corneaIdentity());
        if (!nowSig || nowSig !== expectedSig) {
          throw new Error('A different cornea is loaded. Re-run the Toric Optimizer for this cornea.');
        }
      } else if (expectedSig) {
        throw new Error('The cornea pairing cannot be verified. The positioning replay is blocked.');
      }
    } catch (pairErr) {
      if (pairErr && /cornea|pairing/i.test(pairErr.message || '')) throw pairErr;
      throw new Error('The cornea pairing cannot be verified. The positioning replay is blocked.');
    }
    if (dCfg.fixedToricPoseReplay !== true
        && dCfg.propagationEnabled !== false && typeof T.resolveIOLPlane === 'function'
        && typeof readRuntimeConfig === 'function') {
      var expectedPlane = null;
      if (last.domains && last.domains.length && last.domains[0].propInfo
          && Number.isFinite(+last.domains[0].propInfo.ELP_mm)) {
        expectedPlane = +last.domains[0].propInfo.ELP_mm;
      } else {
        var frozenPlane = T.resolveIOLPlane(cfg);
        if (frozenPlane && frozenPlane.ok) expectedPlane = +frozenPlane.ELP_mm;
      }
      if (Number.isFinite(expectedPlane)) {
        var livePlane = T.resolveIOLPlane(readRuntimeConfig());
        if (!livePlane || !livePlane.ok || Math.abs(+livePlane.ELP_mm - expectedPlane) > 1e-6) {
          throw new Error('The physical IOL plane (ELP) changed after optimization. Re-run the Toric Optimizer.');
        }
      }
    }

    // The 6-mm optic map, synthesized exactly as the saved/registered implant.
    var gridObj = T.buildImplantGrid(last.modes, last.coeffs, cfg);

    // Corneal side. Prepared at the NOMINAL (zero) pose so a decentred design
    // cannot make the preparation itself fail the coverage gate — the pose
    // dependent coverage is measured per pose below, where it belongs.
    var prepCfg = Object.assign({}, dCfg, { pose: _zeroPose() });
    var dom = T.prepareDomain('play', pupilMm, centre, prepCfg,
      [{ n: 0, m: 0, key: '0:0' }], 1.0);
    if (last.domains && last.domains.length) {
      var nominalInfo = last.domains[0].propInfo || {};
      var replayInfo = dom.propInfo || {};
      if (_siaContractKey(nominalInfo.plannedSIA) !== _siaContractKey(replayInfo.plannedSIA)) {
        throw new Error('The planned SIA changed after optimization. Re-run the Toric Optimizer.');
      }
      var matchedNominal = null;
      for (var nd = 0; nd < last.domains.length; nd++) {
        if (Number.isFinite(+last.domains[nd].pupilMm)
            && Math.abs(+last.domains[nd].pupilMm - pupilMm) <= 0.02) {
          matchedNominal = last.domains[nd]; break;
        }
      }
      var expectedSource = matchedNominal && matchedNominal.propInfo
        && matchedNominal.propInfo.corneaSourceSignature;
      if (expectedSource && expectedSource !== replayInfo.corneaSourceSignature) {
        throw new Error('The selected corneal wavefront source changed after optimization. Re-run the Toric Optimizer.');
      }
    }

    // Display grid for the main figure, in WORLD (vertex) coordinates.
    var dN = DISP_N, dNN = dN * dN;
    var DX = new Float64Array(dNN), DY = new Float64Array(dNN), dAx = new Float64Array(dN);
    for (var i = 0; i < dN; i++) dAx[i] = -PLAY_HALF_MM + (2 * PLAY_HALF_MM) * i / (dN - 1);
    for (var iy = 0; iy < dN; iy++) {
      for (var ix = 0; ix < dN; ix++) {
        DX[iy * dN + ix] = dAx[ix]; DY[iy * dN + ix] = dAx[iy];
      }
    }

    var anatomyPose = null;
    try {
      var resolveRenderPose = _G('_cvResolveRenderPose');
      if (resolveRenderPose) anatomyPose = resolveRenderPose();
    } catch (_) {}
    var eyeSide = _eyeSide() || (anatomyPose && anatomyPose.eyeSide)
      || (dCfg.pose && dCfg.pose.eyeSide) || null;

    return {
      dCfg: dCfg, cfg: cfg, modes: last.modes, coeffs: last.coeffs,
      basePose: dCfg.pose || _zeroPose(),
      fixedPrescription: last.fixedPrescription || null,
      gridObj: gridObj, dom: dom, centre: centre, pupilMm: pupilMm,
      anatomyPose: anatomyPose, eyeSide: eyeSide,
      disp: { n: dN, N: dNN, X: DX, Y: DY, axis: dAx },
      corneaName: (last.entry && last.entry.name) || null
    };
  }

  // ══════════════════════════════════════════════════════════════════
  //  PER-POSE EVALUATION
  // ══════════════════════════════════════════════════════════════════

  function _effectivePose(ctx) {
    var b = ctx.basePose || _zeroPose(), d = S.delta;
    return {
      decXmm: (b.decXmm || 0) + d.decXmm,
      decYmm: (b.decYmm || 0) + d.decYmm,
      tiltXdeg: (b.tiltXdeg || 0) + d.tiltXdeg,
      tiltYdeg: (b.tiltYdeg || 0) + d.tiltYdeg,
      rotDeg: (b.rotDeg || 0) + d.rotDeg
    };
  }

  function _normViewDeg(v) {
    v = Number(v) || 0;
    while (v > 180) v -= 360;
    while (v <= -180) v += 360;
    return Math.round(v * 1000) / 1000;
  }

  function _clampViewYaw(v) {
    v = Number(v) || 0;
    return Math.max(-65, Math.min(65, Math.round(v * 1000) / 1000));
  }

  function _cameraEyeForYaw(yawDeg) {
    // Same convention as the middle Anterior Segment Reconstruction view:
    // yaw 0 is en-face (+Z), and left/right orbit around the anatomical Y axis.
    var a = _clampViewYaw(yawDeg) * Math.PI / 180;
    var r = 1.85;
    return { x: r * Math.sin(a), y: 0, z: r * Math.cos(a) };
  }

  // Raw topographer coordinates -> rotated display coordinates.
  function _rawToView(x, y, deg) {
    var a = (Number(deg) || 0) * Math.PI / 180;
    var c = Math.cos(a), s = Math.sin(a);
    return { x: c * x - s * y, y: s * x + c * y };
  }

  // Rotated display coordinates -> raw topographer coordinates. This inverse
  // map is used to resample numerical fields without rotating labels/canvas.
  function _viewToRaw(x, y, deg) {
    var a = (Number(deg) || 0) * Math.PI / 180;
    var c = Math.cos(a), s = Math.sin(a);
    return { x: c * x + s * y, y: -s * x + c * y };
  }

  function _rotatePath(path, deg) {
    var x = [], y = [];
    path = path || { x: [], y: [] };
    for (var i = 0; i < path.x.length; i++) {
      if (!Number.isFinite(+path.x[i]) || !Number.isFinite(+path.y[i])) {
        x.push(NaN); y.push(NaN); continue;
      }
      var p = _rawToView(+path.x[i], +path.y[i], deg);
      x.push(p.x); y.push(p.y);
    }
    return { x: x, y: y };
  }

  function _displayQuery(d, deg) {
    if (!(Math.abs(Number(deg) || 0) > 1e-12)) return { X: d.X, Y: d.Y };
    var X = new Float64Array(d.N), Y = new Float64Array(d.N);
    for (var i = 0; i < d.N; i++) {
      var p = _viewToRaw(d.X[i], d.Y[i], deg);
      X[i] = p.x; Y[i] = p.y;
    }
    return { X: X, Y: Y };
  }

  /**
   * The posed implant OPD on the domain grid, in the frame the simulation
   * composes in. On the ray-bundle transport the map is sampled on the SOURCE
   * world grid (exactly like sampleImplant in hoaImpact) and then resampled
   * onto the transported beam through the alignment operator the domain
   * carries — the same two steps composeCombinedField() performs.
   */
  function _implantFieldAtPose(ctx, pose) {
    var dom = ctx.dom, N = dom.N;
    var sample = _G('sampleImplant');
    if (!sample) throw new Error('sampleImplant() is not loaded.');
    var hasPose = _G('hasNonZeroIOLPose');
    var usePose = hasPose ? (hasPose(pose) ? pose : null) : pose;

    var XW = dom.grid.XWorld || dom.grid.X;
    var YW = dom.grid.YWorld || dom.grid.Y;
    var src = sample(ctx.gridObj, XW, YW, N, 1, 1, usePose);
    if (!dom.align) return src;

    var n = dom.grid.gridN, A = dom.align, out = new Float64Array(N);
    for (var i = 0; i < N; i++) {
      var k = A.k0[i];
      if (A.oob[i] || k < 0) { out[i] = NaN; continue; }
      var a = src[k], b = src[k + 1], c = src[k + n], d = src[k + n + 1];
      if (!(Number.isFinite(a) && Number.isFinite(b) && Number.isFinite(c) && Number.isFinite(d))) {
        out[i] = NaN; continue;
      }
      out[i] = A.w[4 * i] * a + A.w[4 * i + 1] * b + A.w[4 * i + 2] * c + A.w[4 * i + 3] * d;
    }
    return out;
  }

  // Exact thin-phase pure-Z2 cylinder used by the operative AIOLcustom core.
  // C is the positive cylinder in the IOL plane; its clinical axis is the
  // power/mark axis used throughout AIOLtoric5. No empirical cylinder
  // rescaling or keratometric anchoring is introduced.
  function _coeffsForPrescription(ctx, cylD, axisDeg) {
    var C = Math.max(0, Number(cylD) || 0);
    var a = ((Number(axisDeg) || 0) - 90) * Math.PI / 180;
    var magUm = C * OPTIC_R_MM * OPTIC_R_MM / (4 * Math.sqrt(6));
    var out = new Float64Array(ctx.modes.length);
    for (var i = 0; i < ctx.modes.length; i++) {
      var m = ctx.modes[i];
      if (m.n === 2 && m.m === -2) out[i] = magUm * Math.sin(2 * a);
      else if (m.n === 2 && m.m === 2) out[i] = magUm * Math.cos(2 * a);
    }
    return out;
  }

  function _gridForPrescription(ctx, cylD, axisDeg) {
    var T = _T();
    if (!T || typeof T.buildImplantGrid !== 'function') {
      throw new Error('The shared pure-Z2 implant-grid builder is unavailable.');
    }
    return T.buildImplantGrid(ctx.modes, _coeffsForPrescription(ctx, cylD, axisDeg), ctx.cfg);
  }

  function _evaluateWithGrid(ctx, gridObj, pose, quality) {
    var saved = ctx.gridObj;
    ctx.gridObj = gridObj;
    try { return _evaluate(ctx, pose, quality); }
    finally { ctx.gridObj = saved; }
  }

  /**
   * total = cornea + implant, then piston/tilt/defocus removed from the SUM.
   * Identical contract to _composeTotal() in the designer and to
   * buildResidualFromTotalOPDWithFocusMode() in the simulator.
   */
  function _totalFromField(dom, field) {
    var N = dom.N, t = new Float64Array(N), mask = dom.grid.mask;
    var nMask = 0, nOff = 0;
    for (var i = 0; i < N; i++) {
      if (!mask[i]) { t[i] = NaN; continue; }
      nMask++;
      var w0 = dom.W0[i], fv = field[i];
      if (!Number.isFinite(w0) || !Number.isFinite(fv)) { t[i] = NaN; nOff++; continue; }
      t[i] = w0 + fv;
    }
    var ptdFn = _G('fitPistonTiltDefocus');
    if (!ptdFn) throw new Error('fitPistonTiltDefocus is unavailable.');
    var ptd = ptdFn(t, dom.grid.X, dom.grid.Y, mask, N);
    var fit = ptd.fit;
    for (var q = 0; q < N; q++) {
      t[q] = (mask[q] && Number.isFinite(t[q])) ? (t[q] - fit[q]) : NaN;
    }
    return { total: t, maskN: nMask, offN: nOff, outsideRatio: nMask ? nOff / nMask : 1 };
  }

  function _rmsOnMask(field, mask, N) {
    var s = 0, n = 0;
    for (var i = 0; i < N; i++) {
      if (!mask[i] || !Number.isFinite(field[i])) continue;
      s += field[i] * field[i]; n++;
    }
    return n ? Math.sqrt(s / n) : NaN;
  }

  // Letter columns — the SAME clinical range as the Through-focus optotypes
  // tab (_ndsBuildMatrixVergences: +0.5 D down to -4.0 D, step 0.5), so the two
  // views can be read against each other without mental arithmetic. Preview
  // keeps the SAME ten clinical columns and reduces only numerical sampling
  // density; alternating columns must never disappear during a hemi-disc drag.
  var LETTER_FULL = [0.5, 0.0, -0.5, -1.0, -1.5, -2.0, -2.5, -3.0, -3.5, -4.0];

  function _letterVergences(quality) {
    return LETTER_FULL.slice();
  }

  function _vergenceList(ctx, quality) {
    var d = ctx.dCfg;
    // The sweep must COVER the letter columns: a letter whose vergence is not
    // on the grid gets no PSF and its cell renders empty. Taking the union
    // rather than a separate pass also means one FFT per vergence serves the
    // curve and the letters at once.
    var lo = Math.min(d.vergA, d.vergB, 0, LETTER_FULL[LETTER_FULL.length - 1]) - 0.5;
    var hi = Math.max(d.vergA, d.vergB, 0, LETTER_FULL[0]) + 0.5;
    // The preview grid is deliberately coarse: at ~11 ms of FFT per vergence
    // a 0.25 D step costs a third of a second per frame, which the pointer
    // outruns. 0.5 D keeps the drag responsive; the release pass refines it.
    var step = (quality === 'full') ? 0.125 : 0.5;
    // ANCHORED ON 0 D, not on the upper bound. The through-frequency MTF and
    // every letter column are read off the 0 D row; a grid that merely spans
    // zero without landing on it silently drops both. Walking outward from 0
    // also keeps the preview and full grids nested, so the two never disagree
    // about which vergence a column belongs to.
    var out = [], v;
    for (v = 0; v <= hi + 1e-9; v += step) out.push(Math.round(v * 1000) / 1000);
    out.reverse();
    for (v = -step; v >= lo - 1e-9; v -= step) out.push(Math.round(v * 1000) / 1000);
    return out;
  }

  var MTF_FREQS_CPMM = (function () {
    var a = [];
    for (var f = 5; f <= 100; f += 5) a.push(f);
    return a;
  })();
  // Selectable through-focus slices. 50 cy/mm is the clinical default; the
  // other samples and MTFa/Strehl are computed from the same per-vergence PSF,
  // so changing the selector never launches a proxy or a second simulation.
  var TF_FREQ_OPTIONS = [10, 20, 30, 40, 50, 60, 80, 100];

  /**
   * One full evaluation at a given pose. Returns everything the panel draws.
   * `quality` is 'preview' (coarse, drag rate) or 'full'.
   */
  function _evaluate(ctx, pose, quality) {
    var dom = ctx.dom, cfg = ctx.cfg;
    var field = _implantFieldAtPose(ctx, pose);
    var comp = _totalFromField(dom, field);
    var blocked = comp.outsideRatio > MAX_OUTSIDE_RATIO;

    var out = {
      quality: quality, pose: pose, total: comp.total,
      outsideRatio: comp.outsideRatio, blocked: blocked,
      rmsUm: _rmsOnMask(comp.total, dom.grid.mask, dom.N),
      tf: null, mtfCurve: null, letters: null, zern: null, refraction: null
    };

    if (blocked) return out;

    var metricsFn = _G('computeOpticalMetricsAtVergence');
    var radial = _G('sampleMTFradial');
    if (!metricsFn) throw new Error('computeOpticalMetricsAtVergence() is not loaded.');

    var vergs = _vergenceList(ctx, quality);
    var letterV = _letterVergences(quality);
    var wantLetter = {};
    letterV.forEach(function (v) { wantLetter[v.toFixed(3)] = true; });

    var tf = { verg: [], strehl: [], mtfa: [], mtf50: [], byFreq: {} };
    TF_FREQ_OPTIONS.forEach(function (f) { tf.byFreq[String(f)] = []; });
    var psfAt = {};
    var mtfAtZero = null, bestIdx = -1, bestStrehl = -Infinity;

    for (var i = 0; i < vergs.length; i++) {
      var L = vergs[i];
      var row = metricsFn(comp.total, dom.grid, cfg, L, dom.sup, dom.ws, dom.apod, dom.buffers);
      if (!row) continue;
      var bad = row.psfNanRatio > 0.05;
      tf.verg.push(L);
      tf.strehl.push(bad ? NaN : row.strehl);
      tf.mtfa.push(bad ? NaN : row.mtfa);
      tf.mtf50.push(bad ? NaN : row.mtf50);
      var tfSample = null;
      if (!bad && radial) {
        try { tfSample = radial(row.mtf, dom.sup.m, row.dxRetMm, TF_FREQ_OPTIONS, 64); }
        catch (_) { tfSample = null; }
      }
      TF_FREQ_OPTIONS.forEach(function (f) {
        var value = tfSample ? tfSample[f] : NaN;
        if (!Number.isFinite(value) && f === 20) value = row.mtf20;
        if (!Number.isFinite(value) && f === 50) value = row.mtf50;
        if (!Number.isFinite(value) && f === 100) value = row.mtf100;
        tf.byFreq[String(f)].push(bad ? NaN : value);
      });
      if (!bad && row.strehl > bestStrehl) { bestStrehl = row.strehl; bestIdx = tf.verg.length - 1; }
      if (Math.abs(L) < 1e-9 && !bad && radial) {
        var s = radial(row.mtf, dom.sup.m, row.dxRetMm, MTF_FREQS_CPMM, 64);
        mtfAtZero = MTF_FREQS_CPMM.map(function (f) { return s[f]; });
      }
      // The PSF buffer is reused by the pipeline, so copy the columns we keep.
      if (wantLetter[L.toFixed(3)] && !bad && row.psf) {
        psfAt[L.toFixed(3)] = { psf: Float64Array.from(row.psf), dxRetMm: row.dxRetMm };
      }
    }
    out.tf = tf;
    out.bestIdx = bestIdx;
    out.mtfCurve = mtfAtZero ? { freq: MTF_FREQS_CPMM, mtf: mtfAtZero } : null;
    out.letters = _renderLetterRow(ctx, letterV, psfAt, quality);
    out.zern = _decompose(ctx, comp.total);
    out.refraction = _residualSpectacleRefraction(ctx, out, 12);
    return out;
  }

  // ── Zernike decomposition of the residual ─────────────────────────
  function _decompose(ctx, total) {
    var fit = _G('fitZernikeModesOnOPDFinite');
    if (!fit) return null;
    var dom = ctx.dom;
    var modes = [];
    for (var n = 2; n <= 6; n++) {
      for (var m = -n; m <= n; m += 2) modes.push({ n: n, m: m });
    }
    var R = Number.isFinite(dom.grid.R_mm) && dom.grid.R_mm > 0
      ? dom.grid.R_mm : (dom.grid.pupilRadiusMm || ctx.pupilMm / 2);
    var r = null;
    try { r = fit(total, dom.grid.X, dom.grid.Y, dom.grid.mask, dom.N, R, modes); } catch (e) { return null; }
    if (!r || !r.ok) return null;
    var hoa = 0;
    for (var k = 0; k < modes.length; k++) {
      if (modes[k].n >= 3) hoa += r.coeffs[k] * r.coeffs[k];
    }
    return { modes: modes, coeffs: r.coeffs, refRadiusMm: R, hoaRmsUm: Math.sqrt(hoa) };
  }

  function _normAxis180(a) {
    a = Number(a);
    if (!Number.isFinite(a)) return NaN;
    a %= 180;
    if (a < 0) a += 180;
    return a >= 179.999999999 ? 0 : a;
  }

  function _corneaToSpectaclePower(powerD, vertexMm) {
    var d = (Number.isFinite(+vertexMm) ? +vertexMm : 12) * 1e-3;
    var den = 1 + d * powerD;
    return Math.abs(den) > 1e-12 ? powerD / den : NaN;
  }

  /**
   * Best regular sphero-cylinder projection of the focus-normalised residual.
   *
   * The residual is fitted on the true IOL-plane beam.  Its astigmatic power is
   * brought back to the corneal source frame with the measured ray-bundle
   * carrier magnification (or the measured beam-radius squared ratio when the
   * carrier audit is unavailable).  The two principal CORRECTIVE powers are
   * then vertexed separately to 12 mm before being transposed to minus
   * cylinder.  This is essential: vertexing sphere and cylinder as independent
   * scalars is not exact for a mixed sphero-cylinder.
   *
   * PTD focus normalisation fixes the corneal-plane spherical equivalent to
   * zero.  Therefore this reports residual astigmatic refraction, not the
   * absolute postoperative spherical refraction of an unspecified base IOL.
   */
  function _residualSpectacleRefraction(ctx, ev, vertexMm) {
    var z = ev && ev.zern;
    if (!z || !z.modes || !z.coeffs || !(z.refRadiusMm > 0)) return null;
    var c2m2 = NaN, c22 = NaN;
    for (var i = 0; i < z.modes.length; i++) {
      if (z.modes[i].n !== 2) continue;
      if (z.modes[i].m === -2) c2m2 = +z.coeffs[i];
      if (z.modes[i].m === 2) c22 = +z.coeffs[i];
    }
    if (!Number.isFinite(c2m2) || !Number.isFinite(c22)) return null;

    var R = +z.refRadiusMm;
    var cylIOL = 4 * Math.sqrt(6) * Math.hypot(c2m2, c22) / (R * R);
    var pi = ctx && ctx.dom && ctx.dom.propInfo || {};
    var mag = NaN, magSource = null;
    if (Number.isFinite(+pi.astigMagnification) && +pi.astigMagnification > 0) {
      mag = +pi.astigMagnification;
      magSource = 'measured ray-bundle astigmatism carrier';
    } else if (Number.isFinite(+pi.R_corneal_mm) && Number.isFinite(+pi.R_iol_mm)
        && +pi.R_corneal_mm > 0 && +pi.R_iol_mm > 0) {
      mag = Math.pow(+pi.R_corneal_mm / +pi.R_iol_mm, 2);
      magSource = 'measured ray-bundle radius² geometry';
    } else if (!pi.active || pi.method === 'off') {
      mag = 1;
      magSource = 'same-plane field';
    }
    if (!(mag > 0) || !Number.isFinite(mag)) return null;

    var cylCorneal = cylIOL / mag;
    // For clinical W, this is the lower-power meridian of the residual eye,
    // hence the axis of the corrective MINUS-cylinder prescription.
    var axisMinus = _normAxis180(Math.atan2(c2m2, c22) * 90 / Math.PI);

    // Focus-normalised eye powers are −C/2 and +C/2.  The corrective powers
    // are their opposites: +C/2 on the least-power eye meridian (the minus-cyl
    // axis), and −C/2 on the perpendicular meridian.
    var axisPowerCorneal = 0.5 * cylCorneal;
    var perpendicularPowerCorneal = -0.5 * cylCorneal;
    var axisPowerSpectacle = _corneaToSpectaclePower(axisPowerCorneal, vertexMm);
    var perpendicularPowerSpectacle = _corneaToSpectaclePower(perpendicularPowerCorneal, vertexMm);
    if (!Number.isFinite(axisPowerSpectacle) || !Number.isFinite(perpendicularPowerSpectacle)) return null;
    var sphere = axisPowerSpectacle;
    var cylinder = perpendicularPowerSpectacle - axisPowerSpectacle;
    if (Math.abs(cylinder) < 1e-10) cylinder = 0;

    return {
      sphere_D: sphere,
      cylinder_D: cylinder,
      // Below 0.05 D the fitted direction is numerically defined but not
      // clinically meaningful; suppress the axis rather than display noise.
      axis_deg: Math.abs(cylinder) >= 0.05 ? axisMinus : null,
      sphericalEquivalent_D: sphere + 0.5 * cylinder,
      vertexDistance_mm: Number.isFinite(+vertexMm) ? +vertexMm : 12,
      cornealEquivalentCylinder_D: cylCorneal,
      iolPlaneCylinder_D: cylIOL,
      astigmatismCarrierMagnification: mag,
      astigmatismCarrierSource: magSource,
      convention: 'minus_cylinder_axis_is_least_power_meridian_of_residual_eye',
      reference: 'focus_normalised_regular_Z2_projection_of_cornea_plus_fixed_toric_IOL'
    };
  }

  // ── Through-focus optotype row ────────────────────────────────────
  function _renderLetterRow(ctx, letterV, psfAt, quality) {
    var stimFn = _G('renderPreviewStimulus');
    var convFn = _G('convolvePreviewStimulus');
    if (!stimFn || !convFn) return null;
    var cfg = ctx.cfg, dom = ctx.dom;
    var fEye = Number.isFinite(cfg.fEye) ? cfg.fEye : 17.0;
    var logmar = Number.isFinite(S.logmar) ? S.logmar : 0.3;
    var half = (quality === 'full') ? 96 : 48;
    var cells = [], refMax = 0;
    for (var i = 0; i < letterV.length; i++) {
      var key = letterV[i].toFixed(3);
      var e = psfAt[key];
      if (!e) { cells.push({ verg: letterV[i], conv: null }); continue; }
      var stim = null, conv = null;
      try {
        stim = stimFn('letters', e.dxRetMm, fEye, logmar, {});
        conv = stim ? convFn(stim, e.psf, dom.sup.m, half, 'letters') : null;
      } catch (_) { conv = null; }
      if (conv && conv.data) {
        for (var q = 0; q < conv.data.length; q++) if (conv.data[q] > refMax) refMax = conv.data[q];
      }
      cells.push({ verg: letterV[i], conv: conv });
    }
    return { cells: cells, refMax: refMax || 1e-10, logmar: logmar };
  }

  // ══════════════════════════════════════════════════════════════════
  //  FIGURES
  // ══════════════════════════════════════════════════════════════════

  function _symLimit(values, floorUm) {
    var mx = 0;
    for (var i = 0; i < values.length; i++) {
      var v = values[i];
      if (Number.isFinite(v) && Math.abs(v) > mx) mx = Math.abs(v);
    }
    return Math.max(mx, floorUm || 0.05);
  }

  function _to2D(flat, n) {
    var z = [];
    for (var iy = 0; iy < n; iy++) {
      var rowArr = new Array(n);
      for (var ix = 0; ix < n; ix++) {
        var v = flat[iy * n + ix];
        rowArr[ix] = Number.isFinite(v) ? v : null;
      }
      z.push(rowArr);
    }
    return z;
  }

  /**
   * Measured anterior-cornea overlays, in the raw topographer frame.  The
   * selector reuses the same measured grids as the Cornea tab. Elevation stays
   * at −75…+75 µm and tangential curvature at 30…60 D; axial curvature uses the
   * clinically expanded 35…50 D / 39…47 D palette requested for astigmatism.
   */
  var AXIAL_ALIASES = ['sagFront', 'axialFront', 'frontAxial', 'sagittalFront',
    'anteriorAxial', 'antAxial', 'frontSag'];
  var TANGENTIAL_ALIASES = ['tanFront', 'tangentialFront', 'frontTangential',
    'anteriorTangential', 'antTangential', 'frontTan'];

  function _corneaSpec(mode) {
    return CORNEA_MAP_SPECS[mode] || CORNEA_MAP_SPECS.axial;
  }

  function _corneaColorscale(spec) {
    spec = (typeof spec === 'string') ? _corneaSpec(spec) : (spec || _corneaSpec('axial'));
    var paletteKey = spec.palette === 'CUR_AXIAL_PHYSIO' ? 'CUR' : spec.palette;
    var base = null;
    var get = _G('_getCMColorscales');
    if (get) {
      try {
        var scales = get();
        if (scales && scales[paletteKey]) base = scales[paletteKey];
      } catch (_) {}
    }
    if (!base) base = paletteKey === 'ELEV' ? CM_ELEV : CM_CUR;
    if (spec.palette !== 'CUR_AXIAL_PHYSIO') return base;

    // Re-parameterise the established curvature colours without inventing a
    // new hue convention. On the 35–50 D physical axis: 39 D maps to colour
    // coordinate 0.10, 43 D to 0.50 and 47 D to 0.90. Consequently 39–47 D
    // receives 80% of the palette while the two outlying tails remain visible.
    return base.map(function (stop) {
      var u = Math.max(0, Math.min(1, Number(stop[0]) || 0));
      var t;
      if (u <= 0.10) t = (4 / 15) * (u / 0.10);
      else if (u <= 0.90) t = (4 / 15) + (8 / 15) * ((u - 0.10) / 0.80);
      else t = (12 / 15) + (3 / 15) * ((u - 0.90) / 0.10);
      return [Math.max(0, Math.min(1, t)), stop[1]];
    });
  }

  function _axisNumber(v) {
    if (typeof v === 'string') v = v.trim().replace(',', '.');
    var n = Number(v);
    return Number.isFinite(n) ? n : NaN;
  }

  // Plotly layout images require positive numeric sizes. Real instrument
  // stores sometimes retain axes as decimal-comma strings, or the native
  // curvature descriptor contains placeholder NaNs while the resampled front
  // elevation grid carries the valid millimetres. Normalise and validate the
  // whole axis before it reaches either the rasteriser or Plotly.
  function _normaliseAxis(axis, n) {
    if (!axis || axis.length !== n || n < 2) return null;
    var out = new Float64Array(n), ascending = null, strict = true;
    var finite = [], directionScore = 0;
    for (var i = 0; i < n; i++) {
      out[i] = _axisNumber(axis[i]);
      if (Number.isFinite(out[i])) finite.push({ i: i, v: out[i] });
      else strict = false;
      if (i) {
        var d = out[i] - out[i - 1];
        if (!Number.isFinite(d) || Math.abs(d) < 1e-12) {
          strict = false;
        } else {
          directionScore += d > 0 ? 1 : -1;
          var up = d > 0;
          if (ascending === null) ascending = up;
          else if (ascending !== up) strict = false;
        }
      }
    }
    if (strict && ascending !== null) return out;

    // Several real Pentacam/example-eye descriptors contain one duplicated or
    // blank coordinate even though z is a complete rectangular raster (for
    // example 142 × 141 with 20 022 samples). The Cornea renderer tolerates
    // that descriptor; rejecting it only here made the overlay disappear.
    // These maps are uniform by contract, so reconstruct the axis from its
    // finite physical extent and the majority direction. This keeps the exact
    // node count, orientation and vertex frame without inventing any optical
    // data or stretching z independently.
    if (finite.length < 2) return null;
    var lo = Infinity, hi = -Infinity;
    for (var j = 0; j < finite.length; j++) {
      if (finite[j].v < lo) lo = finite[j].v;
      if (finite[j].v > hi) hi = finite[j].v;
    }
    if (!(hi > lo) || !Number.isFinite(lo) || !Number.isFinite(hi)) return null;
    var asc = directionScore !== 0
      ? directionScore > 0
      : finite[finite.length - 1].v >= finite[0].v;
    var step = (hi - lo) / (n - 1);
    if (!(step > 0) || !Number.isFinite(step)) return null;
    for (var k = 0; k < n; k++) out[k] = asc ? lo + k * step : hi - k * step;
    return out;
  }

  function _axisGeometry(axis, n) {
    var a = _normaliseAxis(axis, n);
    if (!a) return null;
    var lo = Math.min(a[0], a[n - 1]), hi = Math.max(a[0], a[n - 1]);
    var steps = [];
    for (var i = 1; i < n; i++) steps.push(Math.abs(a[i] - a[i - 1]));
    steps.sort(function (p, q) { return p - q; });
    var step = steps[steps.length >> 1];
    if (!(hi > lo) || !(step > 0) || !Number.isFinite(step)) return null;
    return { axis: a, min: lo, max: hi, step: step,
      edgeMin: lo - step / 2, edgeMax: hi + step / 2 };
  }

  /**
   * A usable curvature map needs values AND the millimetres they sit on.
   *
   * This used to accept a grid without x/y axes. The anterior-segment
   * resolver returns its descriptor as `{x: src.x || null, y: src.y || null,
   * z, nx, ny}` — and when the curvature has been RESAMPLED onto the front
   * elevation grid, those axes come back null. The lookup therefore reported
   * "found", the rasteriser then refused it for want of axes, and the layer
   * vanished with nothing said. Requiring the axes here makes the two agree;
   * _corneaLookup() supplies the front-grid axes for exactly that case, which
   * is legitimate because that is the grid the map was resampled onto.
   */
  function _isCurvGrid(g) {
    return !!(g && g.z && g.x && g.y && g.nx > 1 && g.ny > 1
      && g.x.length === g.nx && g.y.length === g.ny
      && g.z.length === g.nx * g.ny
      && _axisGeometry(g.x, g.nx) && _axisGeometry(g.y, g.ny));
  }

  function _withAxes(map, front) {
    if (!map || !map.z) return null;
    var mx = _normaliseAxis(map.x, map.nx), my = _normaliseAxis(map.y, map.ny);
    if (mx && my) {
      // Preserve identity for already-clean numeric axes; several callers keep
      // descriptors as stable references. Clone only when coercion was needed.
      var clean = true;
      for (var i = 0; i < map.nx && clean; i++) clean = typeof map.x[i] === 'number' && map.x[i] === mx[i];
      for (var j = 0; j < map.ny && clean; j++) clean = typeof map.y[j] === 'number' && map.y[j] === my[j];
      if (clean) return map;
      return Object.assign({}, map, { x: mx, y: my, _axesFrom: 'normalised native axes' });
    }
    if (!front) return null;
    var fx = _normaliseAxis(front.x, map.nx), fy = _normaliseAxis(front.y, map.ny);
    if (!fx || !fy) return null;
    return Object.assign({}, map, { x: fx, y: fy,
      _axesFrom: 'front elevation grid' });
  }

  function _gridDescriptorDiag(g) {
    if (!g) return 'null descriptor';
    var z = g.z || g.Z || g.values || g.data || g.map || null;
    var nested = Array.isArray(z) && Array.isArray(z[0]);
    return 'nx=' + String(g.nx == null ? g.width : g.nx) +
      ', ny=' + String(g.ny == null ? g.height : g.ny) +
      ', x=' + String(g.x && g.x.length) + ', y=' + String(g.y && g.y.length) +
      ', z=' + String(z && z.length) + (nested ? ' rows (nested)' : '');
  }

  /**
   * Locate the anterior axial-curvature grid, and SAY what was found.
   *
   * The overlay silently not appearing is worse than it being absent: the user
   * cannot tell a missing map from a broken layer. So the lookup reports its
   * outcome, and the panel prints it. The named aliases come first (instrument
   * exports disagree on the key); if none matches, every key of the curvature
   * bag is scanned for a grid whose median value looks like anterior corneal
   * power — 30 to 60 D — which is what actually identifies the map.
   */
  function _corneaLookupLegacyAxial() {
    var store = (typeof APP !== 'undefined' && APP.appState && APP.appState.pentacam)
      ? APP.appState.pentacam : null;
    if (!store) return { grid: null, reason: 'no cornea loaded' };

    // 1. THE APP'S OWN RESOLVER — the one the Anterior Segment vignettes and
    //    the 3-D surface colouring use. It knows the instrument aliases, it
    //    converts a radius grid (mm / cm / m) into dioptres, it repairs nested
    //    or string-typed matrices, and it resamples onto the front elevation
    //    grid. Reimplementing any of that here would be a second, weaker copy
    //    that drifts — which is exactly why the layer was coming up empty.
    // The renderer intentionally publishes this resolver under revisioned
    // public aliases.  Depending on whether the application is opened from
    // index.source.html or from the bundled index.html, the unversioned
    // function declaration is not necessarily a property of `window`.
    // Looking up only `_resolveAnteriorSurfaceMaps` therefore made the Cornea
    // tab work while this panel skipped the very same axial map.
    var resolve = _G('_resolveAnteriorSurfaceMaps')
      || _G('__AIOLSCI_R176_resolveAnteriorSurfaceMaps')
      || _G('__AIOLSCI_R166_resolveAnteriorSurfaceMaps')
      || _G('__AIOLSCI_R156B_resolveAnteriorSurfaceMaps');
    var resolverError = null, resolverIssue = null;
    if (resolve && store.elevation && store.elevation.front) {
      try {
        var res = resolve('axial', { pentacamData: store.elevation }, store);
        // The descriptor is resampled onto the front elevation grid, so when it
        // carries no axes of its own, those are the axes it belongs to.
        var rawResolved = res && res.frontColorMap;
        var m = _withAxes(rawResolved, store.elevation.front);
        if (_isCurvGrid(m)) {
          return { grid: m, key: 'anterior-segment resolver' +
            (m.source ? ' → ' + m.source : '') +
            (m._axesFrom ? ' [axes from the ' + m._axesFrom + ']' : ''),
            stats: m.stats || null, reason: null, via: 'resolver' };
        }
        resolverIssue = 'anterior-segment resolver returned an unusable map (' +
          _gridDescriptorDiag(rawResolved) + ')';
      } catch (eResolve) { resolverError = String(eResolve && eResolve.message || eResolve); }
    }

    // 2. Direct named aliases on the curvature block.
    var cur = store.curvature || (store.maps && store.maps.curvature) || null;
    if (!cur) {
      return { grid: null, reason: (resolverError ? 'anterior-segment resolver failed (' +
        resolverError + '); ' : '') + 'this cornea carries no curvature block and the ' +
        'anterior-segment resolver found no axial map — the axial map comes from the ' +
        'Pentacam CURVATURE export, so an eye loaded from elevation or wavefront alone ' +
        'has none', via: 'none' };
    }
    var i, g;
    for (i = 0; i < AXIAL_ALIASES.length; i++) {
      g = _withAxes(cur[AXIAL_ALIASES[i]], store.elevation && store.elevation.front);
      if (_isCurvGrid(g)) return { grid: g, key: AXIAL_ALIASES[i], reason: null, via: 'alias' };
    }

    // 3. Last resort: it is the VALUE that identifies anterior corneal power,
    //    not the key. Scan for a grid whose median sits in 30–60 D.
    var keys = Object.keys(cur), cand = [];
    for (i = 0; i < keys.length; i++) {
      g = _withAxes(cur[keys[i]], store.elevation && store.elevation.front);
      if (!_isCurvGrid(g)) continue;
      var vals = [];
      for (var k = 0; k < g.z.length; k += Math.max(1, Math.floor(g.z.length / 400))) {
        if (Number.isFinite(g.z[k])) vals.push(g.z[k]);
      }
      // Enough samples to make the median meaningful, but never more than the
      // grid actually has — a coarse map is still a map.
      if (vals.length < Math.min(20, g.z.length)) continue;
      vals.sort(function (a, b) { return a - b; });
      var med = vals[vals.length >> 1];
      if (med >= 30 && med <= 60) {
        return { grid: g, key: keys[i] + ' (matched by value range)', reason: null, via: 'range' };
      }
      cand.push(keys[i] + '≈' + med.toFixed(1));
    }
    return { grid: null, reason: (resolverError ? 'anterior-segment resolver failed (' +
      resolverError + '); ' : (resolverIssue ? resolverIssue + '; ' : '')) +
      'a curvature block exists but no anterior axial map in it — keys: ' +
      (keys.length ? keys.join(', ') : '(none)') +
      (cand.length ? ' · median values ' + cand.join(', ') : ''), via: 'none' };
  }

  function _corneaLookup(mode) {
    var spec = _corneaSpec(mode || S.corneaMapMode);
    var store = (typeof APP !== 'undefined' && APP.appState && APP.appState.pentacam)
      ? APP.appState.pentacam : null;
    if (!store) return { grid: null, reason: 'no cornea loaded', spec: spec, via: 'none' };
    var front = store.elevation && store.elevation.front;

    // Elevation is exactly the anterior BFS residual displayed by Cornea.  If
    // the imported file did not carry a precomputed BFS block, execute the
    // same fitBFS/computeElevVsBFS path and the same 4-mm fitting radius used by
    // plotCorneaMaps().
    if (spec.mode === 'elevation') {
      var bfsMap = store.elevationBFS && store.elevationBFS.frontBFS;
      var eg = _withAxes(bfsMap, front);
      if (_isCurvGrid(eg)) return { grid: eg, key: 'elevationBFS.frontBFS',
        reason: null, via: 'Cornea-tab BFS map', spec: spec };
      var fit = _G('fitBFS'), residual = _G('computeElevVsBFS');
      if (front && front.z && fit && residual) {
        try {
          var sphere = fit(front.x, front.y, front.z, front.nx, front.ny, 4.0);
          var z = sphere ? residual(front.x, front.y, front.z, front.nx, front.ny, sphere) : null;
          eg = _withAxes(z ? { x: front.x, y: front.y, z: z, nx: front.nx, ny: front.ny } : null, front);
          if (_isCurvGrid(eg)) return { grid: eg, key: 'computed anterior BFS residual (4-mm fit)',
            reason: null, via: 'Cornea-tab BFS computation', spec: spec };
        } catch (eBfs) {
          return { grid: null, reason: 'anterior BFS computation failed (' +
            String(eBfs && eBfs.message || eBfs) + ')', spec: spec, via: 'none' };
        }
      }
      return { grid: null, reason: 'no anterior elevation/BFS grid is available',
        spec: spec, via: 'none' };
    }

    // Curvature uses the same resolver as the Cornea/Anterior Segment views.
    // It normalises radii/units and resamples to the measured anterior grid.
    var resolve = _G('_resolveAnteriorSurfaceMaps')
      || _G('__AIOLSCI_R176_resolveAnteriorSurfaceMaps')
      || _G('__AIOLSCI_R166_resolveAnteriorSurfaceMaps')
      || _G('__AIOLSCI_R156B_resolveAnteriorSurfaceMaps');
    var issue = null;
    if (resolve && front) {
      try {
        var res = resolve(spec.mode, { pentacamData: store.elevation }, store);
        var resolved = _withAxes(res && res.frontColorMap, front);
        if (_isCurvGrid(resolved)) return { grid: resolved,
          key: 'anterior-segment resolver' + (resolved.source ? ' → ' + resolved.source : ''),
          reason: null, via: 'resolver', stats: resolved.stats || null, spec: spec };
        issue = 'the anterior-segment resolver returned no usable ' + spec.shortLabel + ' map';
      } catch (eResolve) {
        issue = 'the anterior-segment resolver failed (' + String(eResolve && eResolve.message || eResolve) + ')';
      }
    }

    var cur = store.curvature || (store.maps && store.maps.curvature) || null;
    var aliases = spec.mode === 'tangential' ? TANGENTIAL_ALIASES : AXIAL_ALIASES;
    if (cur) {
      for (var i = 0; i < aliases.length; i++) {
        var g = _withAxes(cur[aliases[i]], front);
        if (_isCurvGrid(g)) return { grid: g, key: aliases[i], reason: null,
          via: 'Cornea-tab curvature block', spec: spec };
      }
    }

    // Only axial curvature has a safe value-range fallback.  A 30–60 D
    // heuristic cannot distinguish a tangential map from an axial one.
    if (spec.mode === 'axial') {
      var legacy = _corneaLookupLegacyAxial();
      if (legacy && legacy.grid) {
        legacy.spec = spec;
        return legacy;
      }
      if (!issue && legacy) issue = legacy.reason;
    }
    return { grid: null, reason: issue || ('no measured anterior ' + spec.shortLabel +
      ' map is available in the Cornea tab'), spec: spec, via: 'none' };
  }

  function _corneaGrid(mode) { return _corneaLookup(mode).grid; }

  // ── The corneal layer ─────────────────────────────────────────────
  //
  // Rendering uses a genuine Plotly heatmap trace in the SAME x/y data frame
  // as the implant wavefront.  The former layout-image path depended on a
  // canvas data URL and Plotly's image-size validation; under file:// that
  // layer could disappear even though the curvature grid was valid.  Keeping
  // the cornea as numerical data removes that browser-dependent failure mode
  // and guarantees vertex-centred millimetre registration.  The raster helper
  // remains below as a pure diagnostic/back-compatibility accessor.

  function _parseRGB(str) {
    var m = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(String(str));
    return m ? [+m[1], +m[2], +m[3]] : [0, 0, 0];
  }

  function _sampleStops(stops, t) {
    if (!stops || !stops.length) return [0, 0, 0];
    t = Math.max(0, Math.min(1, t));
    for (var i = 1; i < stops.length; i++) {
      if (t <= stops[i][0] || i === stops.length - 1) {
        var p0 = stops[i - 1][0], p1 = stops[i][0];
        var c0 = _parseRGB(stops[i - 1][1]), c1 = _parseRGB(stops[i][1]);
        var f = (p1 > p0) ? (t - p0) / (p1 - p0) : 0;
        f = Math.max(0, Math.min(1, f));
        return [Math.round(c0[0] + f * (c1[0] - c0[0])),
                Math.round(c0[1] + f * (c1[1] - c0[1])),
                Math.round(c0[2] + f * (c1[2] - c0[2]))];
      }
    }
    return _parseRGB(stops[stops.length - 1][1]);
  }

  /**
   * Rasterise a curvature grid. Pure: no DOM, no Plotly.
   * Row 0 of the output is the TOP of the image (largest world y) and column 0
   * is the LEFT (smallest world x), irrespective of the source-axis direction.
   * Nodes outside the clip radius, or non-finite, are fully transparent.
   */
  function _corneaPixels(grid, zmin, zmax, clipR, colorscale) {
    grid = _withAxes(grid, null);
    if (!_isCurvGrid(grid)) return null;
    var nx = grid.nx, ny = grid.ny;
    var stops = colorscale || WF_JET;
    var rgba = new Uint8ClampedArray(nx * ny * 4);
    var span = (zmax - zmin) || 1, nOpaque = 0;
    var xAsc = +grid.x[nx - 1] >= +grid.x[0];
    var yAsc = +grid.y[ny - 1] >= +grid.y[0];
    for (var iy = 0; iy < ny; iy++) {
      var srcRow = yAsc ? (ny - 1 - iy) : iy;
      for (var ix = 0; ix < nx; ix++) {
        var srcCol = xAsc ? ix : (nx - 1 - ix);
        var o = (iy * nx + ix) * 4;
        var v = _axisNumber(grid.z[srcRow * nx + srcCol]);
        var rr = Math.hypot(_axisNumber(grid.x[srcCol]), _axisNumber(grid.y[srcRow]));
        if (!Number.isFinite(v) || rr > clipR) { rgba[o + 3] = 0; continue; }
        var c = _sampleStops(stops, (v - zmin) / span);
        rgba[o] = c[0]; rgba[o + 1] = c[1]; rgba[o + 2] = c[2]; rgba[o + 3] = 255;
        nOpaque++;
      }
    }
    return { w: nx, h: ny, rgba: rgba, nOpaque: nOpaque };
  }

  function _corneaRange(grid, clipR, mode) {
    grid = _withAxes(grid, null);
    if (!_isCurvGrid(grid)) return null;
    var kept = [];
    for (var iy = 0; iy < grid.ny; iy++) {
      for (var ix = 0; ix < grid.nx; ix++) {
        var v = _axisNumber(grid.z[iy * grid.nx + ix]);
        if (Number.isFinite(v) && Math.hypot(_axisNumber(grid.x[ix]), _axisNumber(grid.y[iy])) <= clipR) kept.push(v);
      }
    }
    if (kept.length < 12) return null;
    kept.sort(function (a, b) { return a - b; });
    var lo = kept[Math.floor(0.02 * (kept.length - 1))];
    var hi = kept[Math.floor(0.98 * (kept.length - 1))];
    // Deliberately fixed: visual comparison with the Cornea tab must never be
    // changed by a local auto-range in this overlay.
    var spec = _corneaSpec(mode || S.corneaMapMode);
    return { zmin: spec.zmin, zmax: spec.zmax, zmid: spec.zmid,
      autoRanged: false, p02: lo, p98: hi, spec: spec };
  }

  /**
   * Build the axial-curvature overlay as a Plotly heatmap trace.
   *
   * x and y are normalised to increasing millimetres and z is reordered with
   * them, so an instrument that stores either axis backwards cannot mirror the
   * cornea or leave Plotly to infer a negative image extent.  Values outside
   * the displayed corneal disc remain transparent (`null`).
   */
  function _axisBracket(axis, q) {
    if (!axis || axis.length < 2 || q < axis[0] || q > axis[axis.length - 1]) return null;
    var lo = 0, hi = axis.length - 1;
    while (hi - lo > 1) {
      var mid = (lo + hi) >> 1;
      if (axis[mid] <= q) lo = mid; else hi = mid;
    }
    var span = axis[hi] - axis[lo];
    return span > 0 ? { i: lo, t: (q - axis[lo]) / span } : null;
  }

  function _bilinearMatrix(x, y, z, qx, qy) {
    var bx = _axisBracket(x, qx), by = _axisBracket(y, qy);
    if (!bx || !by) return null;
    var a = z[by.i][bx.i], b = z[by.i][bx.i + 1];
    var c = z[by.i + 1][bx.i], d = z[by.i + 1][bx.i + 1];
    if (![a, b, c, d].every(Number.isFinite)) return null;
    return (1 - bx.t) * (1 - by.t) * a + bx.t * (1 - by.t) * b
      + (1 - bx.t) * by.t * c + bx.t * by.t * d;
  }

  function _corneaTraceResult(viewDeg, targetAxis) {
    if (!S.corneaOn) return { status: 'disabled', code: 'overlay_disabled', value: null };
    var lookup = _corneaLookup(S.corneaMapMode);
    var g = lookup.grid;
    if (!_isCurvGrid(g)) return { status: 'unavailable', code: 'invalid_curvature_grid',
      message: lookup.reason || 'corneal map or axes unavailable', value: null };
    var spec = lookup.spec || _corneaSpec(S.corneaMapMode);
    var rng = _corneaRange(g, PLAY_HALF_MM, spec.mode);
    if (!rng) return { status: 'unavailable', code: 'insufficient_curvature_support',
      message: 'fewer than 12 finite corneal-map samples inside the displayed field', value: null };

    var nx = g.nx, ny = g.ny;
    var xForward = _axisNumber(g.x[nx - 1]) >= _axisNumber(g.x[0]);
    var yForward = _axisNumber(g.y[ny - 1]) >= _axisNumber(g.y[0]);
    var x = new Array(nx), y = new Array(ny), z = new Array(ny), nVisible = 0;
    var ix, iy;
    for (ix = 0; ix < nx; ix++) {
      var sx = xForward ? ix : (nx - 1 - ix);
      x[ix] = _axisNumber(g.x[sx]);
    }
    for (iy = 0; iy < ny; iy++) {
      var sy = yForward ? iy : (ny - 1 - iy);
      y[iy] = _axisNumber(g.y[sy]);
      var row = new Array(nx);
      for (ix = 0; ix < nx; ix++) {
        var sx2 = xForward ? ix : (nx - 1 - ix);
        var v = _axisNumber(g.z[sy * nx + sx2]);
        if (Number.isFinite(v) && Math.hypot(x[ix], y[iy]) <= PLAY_HALF_MM) {
          row[ix] = v;
          nVisible++;
        } else {
          row[ix] = null;
        }
      }
      z[iy] = row;
    }
    if (nVisible < 12) return { status: 'unavailable', code: 'empty_cornea_trace',
      message: 'the corneal overlay contains fewer than 12 visible samples', value: null };

    // Rotate the numerical map itself, not the containing DOM element. Thus
    // the two colour bars and all text stay upright while cornea, IOL map and
    // ISNT landmarks move together in one explicitly rotated display frame.
    if (Math.abs(Number(viewDeg) || 0) > 1e-12 && targetAxis && targetAxis.length > 1) {
      var tx = Array.from(targetAxis), ty = Array.from(targetAxis), rz = new Array(ty.length);
      var rVisible = 0;
      for (var ry = 0; ry < ty.length; ry++) {
        var rr = new Array(tx.length);
        for (var rx = 0; rx < tx.length; rx++) {
          var raw = _viewToRaw(tx[rx], ty[ry], viewDeg);
          var rv = Math.hypot(raw.x, raw.y) <= PLAY_HALF_MM
            ? _bilinearMatrix(x, y, z, raw.x, raw.y) : null;
          rr[rx] = Number.isFinite(rv) ? rv : null;
          if (Number.isFinite(rv)) rVisible++;
        }
        rz[ry] = rr;
      }
      if (rVisible >= 12) { x = tx; y = ty; z = rz; nVisible = rVisible; }
    }

    var trace = {
      type: 'heatmap', x: x, y: y, z: z,
      colorscale: _corneaColorscale(spec), zmin: rng.zmin, zmax: rng.zmax,
      zsmooth: 'best', connectgaps: false,
      opacity: S.corneaAlpha, showscale: true,
      colorbar: { title: { text: 'Cornea<br>' + spec.unit, side: 'right' },
        thickness: 10, len: 0.68, x: 1.17, xpad: 2,
        tickfont: { size: 9 }, outlinewidth: 0.5 },
      name: spec.label, showlegend: false,
      hovertemplate: 'x %{x:.2f} mm<br>y %{y:.2f} mm<br>%{z:.2f} ' + spec.unit +
        '<extra>' + spec.label.toLowerCase() + '</extra>'
    };
    if (Number.isFinite(spec.zmid)) trace.zmid = spec.zmid;
    return {
      status: 'ok', code: 'ok',
      value: trace,
      range: rng,
      spec: spec,
      diagnostics: { via: lookup.via, key: lookup.key, visibleSamples: nVisible,
        displayRotationDeg: Number(viewDeg) || 0 }
    };
  }

  function _corneaImageResult() {
    if (!S.corneaOn) return { status: 'disabled', code: 'overlay_disabled', value: null };
    var lookup = _corneaLookup(S.corneaMapMode);
    var g = lookup.grid;
    if (!_isCurvGrid(g)) return { status: 'unavailable', code: 'invalid_curvature_grid',
      message: lookup.reason || 'corneal map or axes unavailable', value: null };
    var spec = lookup.spec || _corneaSpec(S.corneaMapMode);
    var rng = _corneaRange(g, PLAY_HALF_MM, spec.mode);
    if (!rng) return { status: 'unavailable', code: 'insufficient_curvature_support',
      message: 'fewer than 12 finite curvature samples inside the displayed field', value: null };
    var px = _corneaPixels(g, rng.zmin, rng.zmax, PLAY_HALF_MM, _corneaColorscale(spec));
    if (!px || px.nOpaque < 12) return { status: 'unavailable', code: 'empty_curvature_raster',
      message: 'the curvature raster contains fewer than 12 visible pixels', value: null };
    if (typeof document === 'undefined' || !document.createElement) {
      return { status: 'unavailable', code: 'canvas_unavailable',
        message: 'browser canvas API unavailable', value: null };
    }
    var url;
    try {
      var cv = document.createElement('canvas');
      cv.width = px.w; cv.height = px.h;
      var g2 = cv.getContext('2d');
      if (!g2) throw new Error('2-D canvas context unavailable');
      var im = g2.createImageData(px.w, px.h);
      im.data.set(px.rgba);
      g2.putImageData(im, 0, 0);
      url = cv.toDataURL('image/png');
    } catch (eCanvas) {
      return { status: 'error', code: 'canvas_rasterization_failed',
        message: String(eCanvas && eCanvas.message || eCanvas), value: null };
    }
    // Cell centres -> outer edges, so the image lands on the millimetres the
    // grid actually describes.
    var nx = g.nx, ny = g.ny;
    var xGeom = _axisGeometry(g.x, nx), yGeom = _axisGeometry(g.y, ny);
    if (!xGeom || !yGeom) {
      return { status: 'error', code: 'invalid_layout_image_axes',
        message: 'curvature axes could not be converted to finite millimetres', value: null };
    }
    var xmin = xGeom.edgeMin, xmax = xGeom.edgeMax;
    var ymin = yGeom.edgeMin, ymax = yGeom.edgeMax;
    var image = {
      source: url, xref: 'x', yref: 'y',
      x: xmin, y: ymax, sizex: (xmax - xmin), sizey: (ymax - ymin),
      xanchor: 'left', yanchor: 'top',
      sizing: 'stretch', layer: 'above', opacity: S.corneaAlpha,
      _autoRanged: false, _zmin: rng.zmin, _zmax: rng.zmax,
      _mapMode: spec.mode, _unit: spec.unit
    };
    if (!(image.sizex > 0) || !(image.sizey > 0)) {
      return { status: 'error', code: 'nonpositive_layout_image_size',
        message: 'computed layout image size is not positive', value: null,
        diagnostics: { sizex: image.sizex, sizey: image.sizey } };
    }
    return { status: 'ok', code: 'ok', value: image, range: rng, spec: spec,
      diagnostics: { via: lookup.via, key: lookup.key, opaquePixels: px.nOpaque } };
  }

  // Back-compatible test/debug accessor. Rendering uses the structured result
  // above so a requested optional layer can never fail as an unexplained null.
  function _corneaImage() { return _corneaImageResult().value; }


  // 360 deg reticle, ticks every 10 deg, labels every 30 deg, dashed cross.
  function _reticleTraces(viewDeg) {
    var rx = [], ry = [], tx = [], ty = [], ann = [];
    var i, a, R = RETICLE_R_MM;
    for (i = 0; i <= 360; i++) {
      a = (i + (Number(viewDeg) || 0)) * Math.PI / 180;
      rx.push(R * Math.cos(a)); ry.push(R * Math.sin(a));
    }
    for (i = 0; i < 360; i += 10) {
      a = (i + (Number(viewDeg) || 0)) * Math.PI / 180;
      var len = (i % 30 === 0) ? TICK_MAJOR_MM : TICK_MINOR_MM;
      tx.push(R * Math.cos(a), (R - len) * Math.cos(a), NaN);
      ty.push(R * Math.sin(a), (R - len) * Math.sin(a), NaN);
      if (i % 30 === 0) {
        ann.push({
          x: (R + 0.34) * Math.cos(a), y: (R + 0.34) * Math.sin(a),
          text: String(i) + '°', showarrow: false,
          font: { size: 9, color: '#475569' }, xanchor: 'center', yanchor: 'middle'
        });
      }
    }
    var traces = [
      { type: 'scatter', mode: 'lines', x: rx, y: ry, hoverinfo: 'skip', showlegend: false,
        line: { color: '#64748b', width: 1 } },
      { type: 'scatter', mode: 'lines', x: tx, y: ty, hoverinfo: 'skip', showlegend: false,
        line: { color: '#64748b', width: 1 } },
      // Dashed cross through the VERTEX: the reticle's degrees and both maps
      // are referenced to this origin, so the cross is the frame, not decoration.
      (function () {
        var cross = _rotatePath({ x: [-R, R, NaN, 0, 0], y: [0, 0, NaN, -R, R] }, viewDeg);
        return { type: 'scatter', mode: 'lines', x: cross.x, y: cross.y,
        hoverinfo: 'skip', showlegend: false,
        line: { color: '#334155', width: 1, dash: 'dot' } };
      })()
    ];
    return { traces: traces, annotations: ann };
  }

  function _circle(cx, cy, r, nPts) {
    var x = [], y = [];
    for (var i = 0; i <= (nPts || 180); i++) {
      var a = 2 * Math.PI * i / (nPts || 180);
      x.push(cx + r * Math.cos(a)); y.push(cy + r * Math.sin(a));
    }
    return { x: x, y: y };
  }

  // Optic rim projected through the pose: a circle of radius 3 mm in the optic
  // frame, mapped back to world coordinates (an ellipse under tilt).
  function _opticRimWorld(pose) {
    var build = _G('buildIOLPoseMatrix');
    var hasPose = _G('hasNonZeroIOLPose');
    if (!build || !hasPose || !hasPose(pose)) {
      return _circle(pose.decXmm || 0, pose.decYmm || 0, OPTIC_R_MM, 180);
    }
    var pm = build(pose), ex = pm.ex, ey = pm.ey;
    var x = [], y = [];
    for (var i = 0; i <= 180; i++) {
      var a = 2 * Math.PI * i / 180;
      var u = OPTIC_R_MM * Math.cos(a), v = OPTIC_R_MM * Math.sin(a);
      x.push(pm.decXmm + u * ex[0] + v * ey[0]);
      y.push(pm.decYmm + u * ex[1] + v * ey[1]);
    }
    return { x: x, y: y };
  }

  // Convert the numerical pipeline's RAW-grid pose into the eye-frame fields
  // consumed by the shared Anterior Segment renderer. The patient's anatomy
  // is copied once and remains fixed; only the IOL-specific decentration,
  // tilt and in-plane rotation come from the interactive pose.
  function _anteriorPoseFromRaw(ctx, pose) {
    ctx = ctx || {};
    pose = pose || _zeroPose();
    var anatomy = Object.assign({}, ctx.anatomyPose || {});
    var side = String(ctx.eyeSide || anatomy.eyeSide || _eyeSide() || '').toUpperCase();
    var rawToTemporal = side === 'OD' ? -1 : 1;
    anatomy.eyeSide = side || anatomy.eyeSide || null;
    anatomy.temporalDecMm = rawToTemporal * (Number(pose.decXmm) || 0);
    anatomy.decYmm = Number(pose.decYmm) || 0;
    anatomy.temporalTiltDeg = rawToTemporal * (Number(pose.tiltYdeg) || 0);
    anatomy.verticalTiltDeg = -(Number(pose.tiltXdeg) || 0);
    anatomy.rotDeg = Number(pose.rotDeg) || 0;
    anatomy.iolRotationDeg = anatomy.rotDeg;
    anatomy.tiltSource = 'Fixed toric IOL positioning replay';
    anatomy.positionSource = 'Fixed toric IOL positioning replay';

    // The aperture is a patient landmark, not an IOL landmark: freeze it at
    // the exact PoseResolver/R122 centre used by the optical evaluation.
    if (ctx.centre) {
      anatomy.pupilOffset_eye_mm = {
        dx: rawToTemporal * (Number(ctx.centre.dx) || 0),
        dy: Number(ctx.centre.dy) || 0,
        source: 'fixed PoseResolver/R122 aperture centre'
      };
    }

    // If the anatomical renderer supplied no measured limbus centre, freeze a
    // fallback at the DESIGNED pose. Never derive L from the moving pose.
    if (!(anatomy.limbusCenter_eye_mm
        && Number.isFinite(Number(anatomy.limbusCenter_eye_mm.x))
        && Number.isFinite(Number(anatomy.limbusCenter_eye_mm.y)))) {
      var base = ctx.basePose || _zeroPose();
      anatomy.limbusCenter_eye_mm = {
        x: rawToTemporal * (Number(base.decXmm) || 0),
        y: Number(base.decYmm) || 0,
        source: 'fixed optimized-pose limbus reference'
      };
    }
    var elp = Number(ctx.dom && ctx.dom.propInfo && ctx.dom.propInfo.ELP_mm);
    if (Number.isFinite(elp)) anatomy.ELP_mm = elp;
    return anatomy;
  }

  function _sampleMovingOpticGrid(grid, u, v) {
    var interp = _G('bilinearInterp');
    if (interp) return interp(grid, grid.w, u, v);
    if (!grid || !grid.w || !(grid.nx > 1) || !(grid.ny > 1)) return NaN;
    var fx = (u - grid.x0) * grid.invDx;
    var fy = (v - grid.y0) * grid.invDy;
    if (fx < 0 || fy < 0 || fx > grid.nx - 1 || fy > grid.ny - 1) return NaN;
    var ix = Math.min(grid.nx - 2, Math.floor(fx));
    var iy = Math.min(grid.ny - 2, Math.floor(fy));
    var tx = fx - ix, ty = fy - iy, k = iy * grid.nx + ix;
    var a = grid.w[k], b = grid.w[k + 1], c = grid.w[k + grid.nx], d = grid.w[k + grid.nx + 1];
    if (![a, b, c, d].every(Number.isFinite)) return NaN;
    return (1 - tx) * (1 - ty) * a + tx * (1 - ty) * b
      + (1 - tx) * ty * c + tx * ty * d;
  }

  // plot3DCorneaIOL positions and tilts the physical surface. Its sampler is
  // expressed in the surface's local XY coordinates, so only the in-plane
  // rotation remains to be applied to the OPD pattern here. The transform is
  // exactly buildIOLPoseMatrix/sampleImplant's Rz inverse projection.
  function _movingWavefrontSpec(ctx, pose, limitUm) {
    var a = (Number(pose && pose.rotDeg) || 0) * Math.PI / 180;
    var ca = Math.cos(a), sa = Math.sin(a), grid = ctx.gridObj;
    var fp = ctx && ctx.fixedPrescription;
    var axis = fp && Number.isFinite(+fp.axis_deg)
      ? _normAxis180(+fp.axis_deg + (Number(pose && pose.rotDeg) || 0)) : NaN;
    return {
      maxAbs: Math.max(0.05, Number(limitUm) || 0),
      colorscale: WF_JET,
      title: 'Pure toric IOL OPD',
      colorbarTitle: 'Toric cyl. OPD (µm)',
      cylinder_D: fp && Number.isFinite(+fp.cylinder_D) ? +fp.cylinder_D : NaN,
      axis_deg: axis,
      sample: function (lx, ly) {
        var u = ca * lx + sa * ly;
        var v = -sa * lx + ca * ly;
        return _sampleMovingOpticGrid(grid, u, v);
      }
    };
  }

  function _zLine(n, z) {
    var out = new Array(n);
    for (var i = 0; i < n; i++) out[i] = z;
    return out;
  }

  function _reticle3D(zPlane) {
    var rx = [], ry = [], rz = [], tx = [], ty = [], tz = [];
    var lx = [], ly = [], lz = [], labels = [];
    var R = RETICLE_R_MM;
    for (var i = 0; i <= 360; i++) {
      var a = i * Math.PI / 180;
      rx.push(R * Math.cos(a)); ry.push(R * Math.sin(a)); rz.push(zPlane);
    }
    for (var d = 0; d < 360; d += 10) {
      var aa = d * Math.PI / 180;
      var len = d % 30 === 0 ? TICK_MAJOR_MM : TICK_MINOR_MM;
      tx.push(R * Math.cos(aa), (R - len) * Math.cos(aa), NaN);
      ty.push(R * Math.sin(aa), (R - len) * Math.sin(aa), NaN);
      tz.push(zPlane, zPlane, NaN);
      if (d % 30 === 0) {
        lx.push((R + 0.32) * Math.cos(aa));
        ly.push((R + 0.32) * Math.sin(aa));
        lz.push(zPlane); labels.push(String(d) + '°');
      }
    }
    return [
      { type: 'scatter3d', mode: 'lines', x: rx, y: ry, z: rz,
        hoverinfo: 'skip', showlegend: false, line: { color: '#64748b', width: 3 } },
      { type: 'scatter3d', mode: 'lines', x: tx, y: ty, z: tz,
        hoverinfo: 'skip', showlegend: false, line: { color: '#64748b', width: 2 } },
      { type: 'scatter3d', mode: 'text', x: lx, y: ly, z: lz, text: labels,
        textfont: { size: 9, color: '#475569' }, hoverinfo: 'skip', showlegend: false },
      { type: 'scatter3d', mode: 'lines', x: [-R, R, NaN, 0, 0],
        y: [0, 0, NaN, -R, R], z: _zLine(5, zPlane), hoverinfo: 'skip',
        showlegend: false, line: { color: '#334155', width: 2, dash: 'dot' } }
    ];
  }

  function _wire3DCamera(div) {
    if (!div || div._cio3DCameraWired || typeof div.on !== 'function') return;
    div._cio3DCameraWired = true;
    div.on('plotly_relayout', function (ev) {
      ev = ev || {};
      var cam = ev['scene.camera'];
      var eye = cam && cam.eye ? cam.eye : null;
      if (!eye && Number.isFinite(+ev['scene.camera.eye.x'])) {
        eye = { x: +ev['scene.camera.eye.x'], y: +ev['scene.camera.eye.y'], z: +ev['scene.camera.eye.z'] };
      }
      if (!eye || !Number.isFinite(+eye.x) || !Number.isFinite(+eye.y) || !Number.isFinite(+eye.z)) return;
      S.cameraEye = { x: +eye.x, y: +eye.y, z: +eye.z };
      var yaw = Math.atan2(+eye.x, +eye.z) * 180 / Math.PI;
      while (yaw > 180) yaw -= 360;
      while (yaw <= -180) yaw += 360;
      S.viewYawDeg = _clampViewYaw(yaw);
      _syncViewControls();
    });
  }

  // Reuse the exact measured-corneal inputs prepared by the Anterior Segment
  // renderer. Reconstructing an unrelated coloured plane here was the source
  // of the former pseudo-3-D display.
  function _cachedAnteriorInputs() {
    var app = null;
    try {
      if (typeof APP !== 'undefined' && APP && APP.appState) app = APP;
    } catch (_) {}
    if (!app && root.appState) app = root;
    if (!app && root.APP && root.APP.appState) app = root.APP;
    var store = app && app.appState && app.appState.pentacam;
    var pentacamData = store && store.elevation;
    if (!pentacamData || !pentacamData.front || !pentacamData.front.z) return null;
    try {
      var prior = app.appState._lastAnteriorSegmentInputs;
      if (prior && prior.pentacamData && prior.pentacamData.front === pentacamData.front) {
        return { store: store, pentacamData: prior.pentacamData,
          frontResid: prior.frontResid, backResid: prior.backResid };
      }
    } catch (_) {}
    var front = pentacamData.front;
    var frontResid = null, backResid = null, backAbsZ = null;
    if (pentacamData.backRelFront && pentacamData.backRelFront.z) {
      backAbsZ = new Float64Array(front.nx * front.ny);
      for (var i = 0; i < backAbsZ.length; i++) {
        var f = front.z[i], b = pentacamData.backRelFront.z[i];
        backAbsZ[i] = (Number.isFinite(f) && Number.isFinite(b)) ? f + b : NaN;
      }
    } else if (pentacamData.back && pentacamData.back.z) backAbsZ = pentacamData.back.z;
    var fit = _G('fitBFS'), residual = _G('computeElevVsBFS');
    if (fit && residual) {
      try {
        var sf = fit(front.x, front.y, front.z, front.nx, front.ny, 4.0);
        var sb = backAbsZ ? fit(front.x, front.y, backAbsZ, front.nx, front.ny, 4.0) : null;
        frontResid = sf ? residual(front.x, front.y, front.z, front.nx, front.ny, sf) : null;
        backResid = (sb && backAbsZ)
          ? residual(front.x, front.y, backAbsZ, front.nx, front.ny, sb) : null;
      } catch (_) {}
    }
    if (!frontResid && store.elevationBFS && store.elevationBFS.frontBFS) {
      frontResid = store.elevationBFS.frontBFS.z;
    }
    if (!backResid && store.elevationBFS && store.elevationBFS.backBFS) {
      backResid = store.elevationBFS.backBFS.z;
    }
    return { store: store, pentacamData: pentacamData,
      frontResid: frontResid, backResid: backResid };
  }

  function _purgePlotChildren(container) {
    if (!container) return;
    try {
      if (typeof root._cvPurgePlotlyDescendants === 'function') {
        root._cvPurgePlotlyDescendants(container);
      } else {
        var P = _Plot();
        var old = container.querySelectorAll ? container.querySelectorAll('.js-plotly-plot') : [];
        if (P && typeof P.purge === 'function') {
          for (var i = 0; i < old.length; i++) P.purge(old[i]);
        }
      }
    } catch (_) {}
    container.innerHTML = '';
  }

  function _plotMain(ctx, pose, ev) {
    var div = $('cioPlayMain'); if (!div) return;
    var render = root.plotToricIOLAnteriorSegment || root.plotAnteriorSegmentOpticalTriptych;
    var cached = _cachedAnteriorInputs();
    if (typeof render !== 'function') {
      div.innerHTML = '<div style="padding:12px;color:#b91c1c;font-size:.82em;">' +
        'The shared AIOLcustom anterior-segment renderer is unavailable in this build.</div>';
      return;
    }
    var lim = _symLimit(ctx.gridObj && ctx.gridObj.w, 0.1);
    S.sharedWavefrontLimitUm = lim;
    var anatomyPose = _anteriorPoseFromRaw(ctx, pose);
    var wavefront = _movingWavefrontSpec(ctx, pose, lim);
    var frontColor = cached && cached.frontResid, backColor = cached && cached.backResid;
    var corneaColorAvailable = !!frontColor;
    if (S.corneaMapMode !== 'elevation') {
      frontColor = null;
      var lookup = _corneaLookup(S.corneaMapMode);
      if (lookup && lookup.grid) {
        frontColor = Object.assign({ __aiolsciSurfaceColorMap: true }, lookup.grid);
      }
      backColor = null;
      corneaColorAvailable = !!frontColor;
    }
    S.mainGeom = { pxPerMm: (MAIN_PX - 72) / (2 * PLAY_HALF_MM) };
    var rendered = false;
    try {
      rendered = render(div, {
        compactSingleView: true,
        cached: cached,
        pose: anatomyPose,
        viewTitle: 'En-face view — fixed anatomy, movable toric IOL' +
          (ev && ev.quality === 'preview' ? ' · preview' : ''),
        surfaceColorMode: S.corneaMapMode,
        corneaColorscale: _corneaColorscale(_corneaSpec(S.corneaMapMode)),
        frontColorMap: frontColor,
        backColorMap: backColor,
        wavefrontMap: wavefront,
        pupilDiameterMm: ctx.pupilMm,
        corneaOpacity: Math.max(0.20, Math.min(0.85, S.corneaAlpha)),
        iolOpacity: 0.56,
        hideCorneaSurfaces: !S.corneaOn,
        hideCorneaColorbars: !S.corneaOn || !corneaColorAvailable,
        onPlotReady: function (plotDiv) {
          S.mainPlotDiv = plotDiv;
        },
        height: MAIN_PX
      });
    } catch (_) { rendered = false; }
    if (!rendered) {
      div.innerHTML = '<div style="padding:12px;color:#b91c1c;font-size:.82em;">' +
        'Measured anterior-segment geometry could not be resolved from the current corneal import.</div>';
    }
  }

  function _niceCeilPositive(v) {
    if (!(v > 0) || !Number.isFinite(v)) return 0.02;
    var p = Math.pow(10, Math.floor(Math.log(v) / Math.LN10));
    var f = v / p;
    var nice = f <= 1 ? 1 : (f <= 2 ? 2 : (f <= 2.5 ? 2.5 : (f <= 5 ? 5 : 10)));
    return nice * p;
  }

  /**
   * Robust pose-by-pose residual display range.  99.5 % of finite pupil
   * samples determine the useful contrast; an isolated edge sample cannot
   * flatten the whole map.  When the maximum is close to that percentile it
   * is included as well.  The result is rounded upward to stable 1/2/2.5/5
   * engineering steps and remains symmetric about zero.
   */
  function _adaptiveResidualScale(field, mask) {
    var a = [];
    if (field) {
      for (var i = 0; i < field.length; i++) {
        if (mask && !mask[i]) continue;
        var v = Math.abs(Number(field[i]));
        if (Number.isFinite(v)) a.push(v);
      }
    }
    if (!a.length) return { limitUm: 0.02, p995Um: 0, maxUm: 0,
      clippedCount: 0, clippedPct: 0, n: 0 };
    a.sort(function (x, y) { return x - y; });
    var p995 = a[Math.floor(0.995 * (a.length - 1))];
    var max = a[a.length - 1];
    var raw = Math.max(0.02, p995 * 1.05);
    if (max <= raw * 1.5) raw = Math.max(raw, max * 1.01);
    var lim = _niceCeilPositive(raw);
    var clipped = 0;
    for (var j = 0; j < a.length; j++) if (a[j] > lim) clipped++;
    return { limitUm: lim, p995Um: p995, maxUm: max,
      clippedCount: clipped, clippedPct: 100 * clipped / a.length, n: a.length };
  }

  function _plotResidual(ctx, ev) {
    var P = _Plot(); if (!P) return;
    var div = $('cioPlayResid'); if (!div) return;
    var dom = ctx.dom, n = dom.grid.gridN;
    // Same physical scale as the pupil drawn in the main figure, so the map
    // reads as that disc lifted out and set down beside it.
    var pxPerMm = (S.mainGeom && S.mainGeom.pxPerMm) || 55;
    var half = (dom.grid.pupilRadiusMm || ctx.pupilMm / 2) * 1.06;
    var side = Math.round(2 * half * pxPerMm);

    if (ev.blocked || !ev.total) {
      P.react(div, [], {
        title: { text: 'Residual — pupil blocked at this pose', font: { size: 12 } },
        xaxis: { visible: false }, yaxis: { visible: false },
        autosize: true, height: 222,
        annotations: [{ x: 0.5, y: 0.5, xref: 'paper', yref: 'paper', showarrow: false,
          text: 'The implant covers only ' + (100 - 100 * ev.outsideRatio).toFixed(2) +
            ' % of this pupil.<br>The simulation refuses below 99.5 %.',
          font: { size: 11, color: '#b91c1c' } }],
        margin: { l: 10, r: 10, t: 34, b: 10 }
      }, { responsive: true, displayModeBar: false });
      return;
    }

    var rScale = _adaptiveResidualScale(ev.total, dom.grid.mask);
    var lim = rScale.limitUm;
    S.lastResidualScale = rScale;
    var ax = Array.from(dom.grid.x);
    var yAx = Array.from(dom.grid.y);
    var field2D = _to2D(ev.total, n);
    var traces = [];
    var pupR = dom.grid.pupilRadiusMm || ctx.pupilMm / 2;
    var c = _circle(0, 0, pupR, 180);
    if (S.residual3D) {
      traces.push({ type: 'surface', x: ax, y: yAx, z: field2D,
        surfacecolor: field2D, colorscale: WF_JET, cmin: -lim, cmax: lim,
        connectgaps: false, showscale: true,
        colorbar: { title: { text: 'Residual<br>µm', side: 'right' }, thickness: 10, len: 0.76 },
        hovertemplate: 'x %{x:.2f} mm<br>y %{y:.2f} mm<br>residual %{z:.3f} µm<extra></extra>' });
      traces.push({ type: 'scatter3d', mode: 'lines', x: c.x, y: c.y,
        z: _zLine(c.x.length, 1.04 * lim), hoverinfo: 'skip', showlegend: false,
        line: { color: '#0f172a', width: 4, dash: 'dot' } });
      var residualEye = S.residualCameraEye || { x: 1.35, y: -1.15, z: 0.95 };
      var rendered3D = P.react(div, traces, {
        title: { text: 'Residual OPD relief — RMS ' +
          (Number.isFinite(ev.rmsUm) ? ev.rmsUm.toFixed(3) : '?') + ' µm · adaptive ±' +
          lim.toFixed(lim < 0.1 ? 3 : 2) + ' µm', font: { size: 12 } },
        scene: {
          xaxis: { range: [-half, half], title: 'x (mm)', showbackground: false },
          yaxis: { range: [-half, half], title: 'y (mm)', showbackground: false },
          zaxis: { range: [-1.12 * lim, 1.12 * lim], title: 'Residual OPD (µm)', showbackground: false },
          aspectmode: 'manual', aspectratio: { x: 1, y: 1, z: 0.38 },
          camera: { eye: residualEye, up: { x: 0, y: 0, z: 1 } },
          dragmode: 'orbit', uirevision: 'AIOLtoric5-R478-residual-camera'
        },
        autosize: true, height: 222, margin: { l: 2, r: 44, t: 36, b: 2 },
        paper_bgcolor: '#fff', uirevision: 'AIOLtoric5-R478-residual-camera'
      }, { responsive: true, displayModeBar: false, scrollZoom: false, doubleClick: false });
      var wireResidual = function () { _wireResidualCamera(div); };
      if (rendered3D && typeof rendered3D.then === 'function') rendered3D.then(wireResidual);
      else wireResidual();
      return;
    }
    traces.push({ type: 'heatmap', x: ax, y: yAx, z: field2D,
      colorscale: WF_JET, zmin: -lim, zmax: lim, zsmooth: 'best',
      colorbar: { title: { text: 'Residual<br>µm', side: 'right' }, thickness: 10, len: 0.8 },
      hovertemplate: '%{z:.3f} µm<extra>residual</extra>' });
    traces.push({ type: 'scatter', mode: 'lines', x: c.x, y: c.y, hoverinfo: 'skip',
      showlegend: false, line: { color: '#0f172a', width: 2, dash: 'dot' } });

    P.react(div, traces, {
      title: { text: 'Residual — RMS ' +
        (Number.isFinite(ev.rmsUm) ? ev.rmsUm.toFixed(3) : '?') + ' µm · adaptive ±' +
        lim.toFixed(lim < 0.1 ? 3 : 2) + ' µm', font: { size: 12 } },
      xaxis: { range: [-half, half], zeroline: false, constrain: 'domain', title: { text: 'mm', font: { size: 10 } } },
      yaxis: { range: [-half, half], zeroline: false, scaleanchor: 'x', scaleratio: 1 },
      autosize: true, height: 222,
      margin: { l: 34, r: 48, t: 34, b: 28 },
      paper_bgcolor: '#fff', plot_bgcolor: '#f8fafc',
      annotations: rScale.clippedCount ? [{ x: 0.5, y: -0.17, xref: 'paper', yref: 'paper',
        showarrow: false, text: 'robust p99.5 scale · ' + rScale.clippedPct.toFixed(2) +
          ' % edge samples clipped', font: { size: 9, color: '#64748b' } }] : []
    }, { responsive: true, displayModeBar: false });
  }

  function _wireResidualCamera(div) {
    if (!div || div._cioResidualCameraWired || typeof div.on !== 'function') return;
    div._cioResidualCameraWired = true;
    div.on('plotly_relayout', function (ev) {
      ev = ev || {};
      var cam = ev['scene.camera'];
      var eye = cam && cam.eye ? cam.eye : null;
      if (!eye && Number.isFinite(+ev['scene.camera.eye.x'])) {
        eye = { x: +ev['scene.camera.eye.x'], y: +ev['scene.camera.eye.y'], z: +ev['scene.camera.eye.z'] };
      }
      if (eye && Number.isFinite(+eye.x) && Number.isFinite(+eye.y) && Number.isFinite(+eye.z)) {
        S.residualCameraEye = { x: +eye.x, y: +eye.y, z: +eye.z };
      }
    });
  }

  function _plotZernike(ctx, ev) {
    var P = _Plot(); if (!P) return;
    var div = $('cioPlayZern'); if (!div) return;
    if (!ev.zern) {
      div.innerHTML = '<div style="padding:10px; color:#b45309; font-size:0.84em;">' +
        'Zernike decomposition unavailable for this pose/support.</div>';
      return;
    }
    var labels = [], vals = [], colors = [], orders = [];
    for (var k = 0; k < ev.zern.modes.length; k++) {
      var md = ev.zern.modes[k];
      labels.push('Z(' + md.n + ',' + (md.m < 0 ? '−' : '') + Math.abs(md.m) + ')');
      vals.push(ev.zern.coeffs[k]);
      colors.push(ZERNIKE_ORDER_STYLE.color(md.n));
      orders.push('radial order n=' + md.n);
    }
    var groupGuides = ZERNIKE_ORDER_STYLE.guides(ev.zern.modes, 'x', 0.93);
    var analysisDiameterMm = 2 * ev.zern.refRadiusMm;
    var valueText = vals.map(function (v) {
      var x = Number(v); if (!Number.isFinite(x)) x = 0;
      return (x >= 0 ? '+' : '') + x.toFixed(3);
    });
    P.react(div, [{
      type: 'bar', x: labels, y: vals, width: 0.46,
      marker: { color: colors }, customdata: orders,
      text: valueText, texttemplate: '%{text}', textposition: 'outside', textangle: -90,
      textfont: { size: 7, color: '#334155' }, cliponaxis: false,
      hovertemplate: '%{x}: %{y:+.4f} µm<br>%{customdata}<extra></extra>'
    }], {
      title: { text: 'Residual Zernike decomposition — analysis Ø ' +
        analysisDiameterMm.toFixed(2) + ' mm · RMS ' +
        (Number.isFinite(ev.rmsUm) ? ev.rmsUm.toFixed(3) : '?') + ' µm · HOA RMS ' +
        ev.zern.hoaRmsUm.toFixed(3) + ' µm', font: { size: 12 } },
      xaxis: {
        tickangle: -60, tickfont: { size: 8 },
        categoryorder: 'array', categoryarray: labels, automargin: true
      },
      yaxis: { title: { text: 'µm', font: { size: 10 } }, zeroline: true, zerolinecolor: '#94a3b8' },
      shapes: groupGuides.shapes, annotations: groupGuides.annotations,
      bargap: 0.38, height: 222, margin: { l: 42, r: 8, t: 54, b: 52 },
      uniformtext: { minsize: 7, mode: 'show' },
      paper_bgcolor: '#fff', plot_bgcolor: '#f8fafc'
    }, { responsive: true, displayModeBar: false });
  }

  function _plotMTF(ctx, ev) {
    var P = _Plot(); if (!P) return;
    var div = $('cioPlayMTF'); if (!div) return;
    if (!ev.mtfCurve) {
      P.react(div, [], { title: { text: 'Through-frequency MTF — unavailable at this pose', font: { size: 12 } },
        height: 208, margin: { l: 42, r: 8, t: 34, b: 38 } }, { responsive: true, displayModeBar: false });
      return;
    }
    P.react(div, [{
      type: 'scatter', mode: 'lines', x: ev.mtfCurve.freq, y: ev.mtfCurve.mtf,
      line: { color: '#b91c1c', width: 2 }, name: 'radial MTF @ 0 D',
      hovertemplate: '%{x} c/mm → %{y:.3f}<extra></extra>'
    }], {
      title: { text: 'Through-frequency MTF at 0 D' +
        (ev.quality === 'preview' ? '  · preview' : ''), font: { size: 12 } },
      xaxis: { title: { text: 'spatial frequency (cycles/mm at the retina)', font: { size: 10 } } },
      yaxis: { title: { text: 'MTF', font: { size: 10 } }, range: [0, 1] },
      height: 208, margin: { l: 42, r: 8, t: 34, b: 38 }, showlegend: false,
      paper_bgcolor: '#fff', plot_bgcolor: '#f8fafc'
    }, { responsive: true, displayModeBar: false });
  }

  function _plotTF(ctx, ev) {
    var P = _Plot(); if (!P) return;
    var div = $('cioPlayTF'); if (!div) return;
    if (!ev.tf) {
      P.react(div, [], { title: { text: 'Through-focus — unavailable at this pose', font: { size: 12 } },
        height: 208, margin: { l: 42, r: 8, t: 34, b: 38 } }, { responsive: true, displayModeBar: false });
      return;
    }
    var selector = $('cioPlayTFMetric');
    var key = selector ? selector.value : '50';
    var label = '', values = [], color = '#2563eb';
    if (key === 'mtfa') { label = 'MTFa'; values = ev.tf.mtfa; color = '#059669'; }
    else if (key === 'strehl') { label = 'Strehl'; values = ev.tf.strehl; color = '#7c3aed'; }
    else {
      label = 'MTF ' + key + ' cy/mm';
      values = ev.tf.byFreq && ev.tf.byFreq[key] ? ev.tf.byFreq[key]
        : (key === '50' ? ev.tf.mtf50 : []);
    }
    var traces = [
      { type: 'scatter', mode: 'lines+markers', x: ev.tf.verg, y: values, name: label,
        line: { color: color, width: 2.4 }, marker: { size: 4 },
        hovertemplate: '%{x:.2f} D → %{y:.3f}<extra>' + label + '</extra>' }
    ];
    P.react(div, traces, {
      title: { text: label + ' through focus' + (ev.quality === 'preview' ? '  · preview' : ''), font: { size: 12 } },
      xaxis: { title: { text: 'vergence (D)', font: { size: 10 } }, autorange: 'reversed' },
      yaxis: { title: { text: label, font: { size: 10 } }, rangemode: 'tozero' },
      height: 208, margin: { l: 42, r: 8, t: 34, b: 38 },
      showlegend: false,
      paper_bgcolor: '#fff', plot_bgcolor: '#f8fafc'
    }, { responsive: true, displayModeBar: false });
  }

  function _drawLetters(ctx, ev, sourceMeta) {
    var host = $('cioPlayLetters'); if (!host) return;
    if (ev.blocked) {
      host.innerHTML = '<div style="padding:10px; color:#b91c1c; font-size:0.86em;">' +
        'Optotypes not computed: the implant covers only ' +
        (100 - 100 * ev.outsideRatio).toFixed(2) +
        ' % of this pupil, below the 99.5 % the simulation requires.</div>';
      return;
    }
    var draw = _G('drawPreviewCanvas');

    // GEOMETRY IS FIXED BY THE FULL COLUMN SET, NEVER BY WHAT WAS COMPUTED.
    //
    // Preview and full quality now render the same ten clinical columns. Only
    // the internal vergence/FFT sampling density changes, so the row remains a
    // single stable visual object while the hemi-disc pointer moves.
    var byVerg = {};
    (ev.letters ? ev.letters.cells : []).forEach(function (c) {
      byVerg[c.verg.toFixed(3)] = c;
    });
    var cols = LETTER_FULL;
    var avail = Math.max(340, (host.clientWidth || 900) - 8);
    var cellW = Math.max(64, Math.floor(avail / cols.length) - 7);
    var cellH = Math.max(32, Math.round(cellW * 0.32));

    var sourceHtml = sourceMeta && sourceMeta.mode === 'ranked'
      ? '<div id="cioPlayLettersSource" style="margin:0 0 4px;padding:3px 7px;border-left:3px solid #dc2626;background:#fff7ed;color:#9a3412;font-size:.74em;">' +
        '<b>Ranked-cost cursor replay</b> · centred predicted pose · pure Z(2,±2) ' +
        Number(sourceMeta.cylD).toFixed(2) + ' D @ ' + Number(sourceMeta.axisDeg).toFixed(0) + '°' +
        (ev.quality === 'preview' ? ' · preview' : ' · full quality') + '</div>'
      : '<div id="cioPlayLettersSource" style="margin:0 0 4px;padding:3px 7px;border-left:3px solid #2563eb;background:#eff6ff;color:#1e40af;font-size:.74em;">' +
        '<b>Fixed optimized prescription</b> · current physical pose' +
        (ev.quality === 'preview' ? ' · preview' : ' · full quality') + '</div>';
    var html = sourceHtml + '<table style="border-collapse:collapse; table-layout:fixed; width:100%;"><tr>';
    cols.forEach(function (v) {
      html += '<td style="width:' + (100 / cols.length) + '%; text-align:center; ' +
        'font-size:0.72em; color:#475569; padding:0 3px;">' +
        (v > 0 ? '+' : '') + v.toFixed(2) + ' D</td>';
    });
    html += '</tr><tr>';
    cols.forEach(function (v, i) {
      var has = !!(byVerg[v.toFixed(3)] && byVerg[v.toFixed(3)].conv);
      html += '<td style="padding:0 3px;"><div id="cioPlayLet' + i +
        '" style="width:' + cellW + 'px; height:' + cellH + 'px; background:#fff; ' +
        'border:1px solid #e2e8f0; display:flex; align-items:center; justify-content:center; ' +
        'color:#cbd5e1; font-size:0.9em;">' + (has ? '' : '–') + '</div></td>';
    });
    html += '</tr></table>';
    host.innerHTML = html;
    if (!draw || !ev.letters) {
      host.insertAdjacentHTML('beforeend', '<div style="color:#b45309; font-size:0.78em; margin-top:4px;">' +
        'Optotype renderer unavailable; no image-quality inference should be made from the empty cells.</div>');
      return;
    }
    var fixedRefMax = Number.isFinite(S.nominalLetterRefMax) && S.nominalLetterRefMax > 0
      ? S.nominalLetterRefMax : ev.letters.refMax;
    cols.forEach(function (v, i) {
      var c = byVerg[v.toFixed(3)];
      if (!c || !c.conv) return;
      try { draw('cioPlayLet' + i, c.conv, 'letters', cellW, cellH, fixedRefMax, false); }
      catch (eDraw) {
        var cell = $('cioPlayLet' + i);
        if (cell) cell.textContent = 'render error';
      }
    });
  }

  function _hasPoseDelta() {
    var d = S.delta;
    return Math.abs(d.decXmm) > 1e-12 || Math.abs(d.decYmm) > 1e-12
      || Math.abs(d.tiltXdeg) > 1e-12 || Math.abs(d.tiltYdeg) > 1e-12
      || Math.abs(d.rotDeg) > 1e-12;
  }

  function _enterPoseMode() {
    S.rankedCursor = null;
  }

  function _renderRankedCursorOptotypes(quality) {
    if (!S.ctx || !S.rankedCursor) return;
    var c = S.rankedCursor, ev;
    try {
      var grid = _gridForPrescription(S.ctx, c.cylD, c.axisDeg);
      ev = _evaluateWithGrid(S.ctx, grid, S.ctx.basePose || _zeroPose(), quality || 'preview');
      _drawLetters(S.ctx, ev, { mode: 'ranked', cylD: c.cylD, axisDeg: c.axisDeg });
    } catch (e) {
      var host = $('cioPlayLetters');
      if (host) host.innerHTML = '<div style="padding:7px;color:#b91c1c;">Ranked-cost optotype replay failed: ' +
        _esc(e && e.message || e) + '</div>';
    }
  }

  // Public bridge used by the half-disc. Taking control of cylinder/axis means
  // a nominally centred IOL by definition, so all physical pose deltas are
  // reset before the candidate is replayed. Only the optotype row follows the
  // candidate; the operative recommendation and all frozen inputs stay intact.
  function explorePrescription(cylD, axisDeg, quality) {
    cylD = Number(cylD); axisDeg = Number(axisDeg);
    if (!(cylD >= 0) || !Number.isFinite(axisDeg)) return false;
    S.rankedCursor = { cylD: cylD, axisDeg: ((axisDeg % 180) + 180) % 180 };
    if (_hasPoseDelta()) {
      S.delta = { decXmm: 0, decYmm: 0, tiltXdeg: 0, tiltYdeg: 0, rotDeg: 0 };
      _syncControls();
      _scheduleGeometry();
      // This pass refreshes maps/readout at the centred pose and, because the
      // ranked cursor remains active, finishes with the requested optotypes.
      _schedule(quality === 'full' ? 'full' : 'preview');
    } else {
      _renderRankedCursorOptotypes(quality === 'full' ? 'full' : 'preview');
    }
    return true;
  }


  function _renderReadout(ctx, pose, ev) {
    var el = $('cioPlayReadout'); if (!el) return;
    var d = S.delta;
    var cov = (100 - 100 * ev.outsideRatio);
    var best = (ev.tf && ev.bestIdx >= 0)
      ? { v: ev.tf.verg[ev.bestIdx], s: ev.tf.strehl[ev.bestIdx] } : null;
    var fp = ctx.fixedPrescription;
    var rx = ev.refraction;
    function signedD(v) {
      if (!Number.isFinite(+v)) return '—';
      v = Math.abs(+v) < 0.005 ? 0 : +v;
      return (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(2);
    }
    var rxTxt = rx
      ? '<div id="cioPlayResidualRx" title="Best regular Z(2,±2) projection of the focus-normalised combined cornea + fixed toric IOL. The two principal powers are vertexed independently to 12 mm. This is not an absolute postoperative spherical-refraction prediction without the base-IOL spherical power." ' +
        'style="margin-top:7px;padding:8px 10px;border:1px solid #93c5fd;border-left:4px solid #2563eb;border-radius:6px;background:#eff6ff;line-height:1.35;">' +
        '<div style="font-size:.78em;letter-spacing:.035em;text-transform:uppercase;color:#475569;font-weight:700;">Estimated residual spectacle refraction · 12 mm</div>' +
        '<div style="color:#1d4ed8;font-weight:800;font-size:1.22em;margin-top:2px;">' +
        signedD(rx.sphere_D) + ' ' + signedD(rx.cylinder_D) +
        (Number.isFinite(rx.axis_deg) ? ' × ' + rx.axis_deg.toFixed(0) + '°' : ' · axis —') +
        '</div><div style="color:#64748b;font-size:0.78em;margin-top:2px;">minus cylinder · SE ' +
        signedD(rx.sphericalEquivalent_D) + ' D · axis = least-power residual-eye meridian</div></div>'
      : (!ev.blocked
        ? '<br><span style="color:#b45309;font-size:0.80em;">Residual spectacle refraction unavailable: the IOL-plane astigmatism carrier could not be resolved.</span>'
        : '');
    var fixedTxt = fp && Number.isFinite(+fp.cylinder_D) && Number.isFinite(+fp.axis_deg)
      ? '<b>Fixed prescription</b> ' + (+fp.cylinder_D).toFixed(2) + ' D @ ' +
        (+fp.axis_deg).toFixed(1) + '° <span style="color:#64748b;">(never reoptimized)</span><br>'
      : '';
    el.innerHTML =
      fixedTxt +
      '<span style="font-family:ui-monospace,monospace; font-size:0.84em;">' +
      'pose &nbsp;dec(' + pose.decXmm.toFixed(2) + ', ' + pose.decYmm.toFixed(2) + ') mm' +
      ' &nbsp;tilt(' + pose.tiltXdeg.toFixed(1) + ', ' + pose.tiltYdeg.toFixed(1) + ')°' +
      ' &nbsp;rot ' + pose.rotDeg.toFixed(1) + '°' +
      '</span>' +
      ' &nbsp;<span style="color:#64748b; font-size:0.82em;">(Δ from the optimized pose: ' +
      d.decXmm.toFixed(2) + ', ' + d.decYmm.toFixed(2) + ' mm · ' +
      d.tiltXdeg.toFixed(1) + ', ' + d.tiltYdeg.toFixed(1) + '° · ' +
      d.rotDeg.toFixed(1) + '°)</span><br>' +
      '<b>Coverage</b> ' + '<span style="color:' + (ev.blocked ? '#b91c1c' : '#166534') + '; font-weight:700;">' +
      cov.toFixed(2) + ' %</span>' +
      (ev.blocked ? ' — <span style="color:#b91c1c;">the simulation would SKIP this pupil (&lt; 99.5 %)</span>' : '') +
      ' &nbsp;·&nbsp; <b>Residual RMS</b> ' +
      (Number.isFinite(ev.rmsUm) ? ev.rmsUm.toFixed(3) + ' µm' : '—') +
      (best ? ' &nbsp;·&nbsp; <b>Peak Strehl</b> ' + best.s.toFixed(3) +
        ' at ' + best.v.toFixed(2) + ' D' : '') +
      rxTxt +
      (ev.quality === 'preview'
        ? ' &nbsp;<span style="color:#92400e;">● preview — coarse vergence grid, release the control for full quality</span>'
        : '');
  }

  // ══════════════════════════════════════════════════════════════════
  //  SCHEDULING — geometry every frame, optics coalesced
  // ══════════════════════════════════════════════════════════════════

  function _renderAll(quality) {
    if (!S.ctx) return;
    var ctx = S.ctx, pose = _effectivePose(ctx);
    var ev;
    try {
      ev = _evaluate(ctx, pose, quality);
    } catch (e) {
      var msg = $('cioPlayMsg');
      if (msg) msg.innerHTML = '<span style="color:#b91c1c;">' + _esc(e.message) + '</span>';
      return;
    }
    S.lastEval = ev;
    if (quality === 'full' && ev.letters && Number.isFinite(ev.letters.refMax)
        && !(Number.isFinite(S.nominalLetterRefMax) && S.nominalLetterRefMax > 0)) {
      S.nominalLetterRefMax = ev.letters.refMax;
    }
    _plotMain(ctx, pose, ev);
    _plotResidual(ctx, ev);
    _plotZernike(ctx, ev);
    _plotMTF(ctx, ev);
    _plotTF(ctx, ev);
    if (S.rankedCursor) _renderRankedCursorOptotypes(quality);
    else _drawLetters(ctx, ev);
    _renderReadout(ctx, pose, ev);
  }

  function _schedule(quality) {
    // A pending full-quality pass is never downgraded by a later preview
    // request: the last thing the user did was release a control.
    S.pendingQuality = (quality === 'full' || S.pendingQuality === 'full') ? 'full' : 'preview';
    if (S.raf) return;
    S.raf = (root.requestAnimationFrame || function (f) { return setTimeout(f, 16); })(function () {
      S.raf = 0;
      var q = S.pendingQuality || 'preview';
      S.pendingQuality = null;
      _renderAll(q);
    });
  }

  // Geometry-only refresh: instant, no optics. Used while dragging so the
  // wavefront tracks the pointer even if the metrics lag one frame behind.
  function _scheduleGeometry() {
    if (!S.ctx) return;
    try { _plotMain(S.ctx, _effectivePose(S.ctx), S.lastEval || { quality: 'preview' }); }
    catch (ePlot) {
      var msg = $('cioPlayMsg');
      if (msg) msg.innerHTML = '<span style="color:#b91c1c;">Geometry preview failed: ' +
        _esc(ePlot && ePlot.message || ePlot) + '</span>';
    }
  }

  // ══════════════════════════════════════════════════════════════════
  //  CONTROLS
  // ══════════════════════════════════════════════════════════════════

  /**
   * TWO-DIMENSIONAL DRAG PADS.
   *
   * A decentration is one vector, not two numbers, and the same is true of a
   * tilt. Two crossed sliders forced the user to decompose the gesture; a pad
   * lets them place the handle where they mean it and reads (x, y) straight off
   * its position. The pad is square and its axes are equal, so the handle's
   * position IS the vector, at the same scale in both directions.
   *
   * The pointer is captured on press, so the drag survives leaving the pad and
   * the value simply clamps at the border. Arrow keys give a fine step for the
   * cases where a surgeon wants exactly 0.25 mm, and 0 / double-click recentre.
   */
  var PADS = [
    { pad: 'cioPlayDecPad', handle: 'cioPlayDecHandle',
      kx: 'decXmm', ky: 'decYmm', max: 1.5, dp: 2, unit: ' mm', step: 0.01,
      outX: 'cioPlayDecXv', outY: 'cioPlayDecYv' },
    { pad: 'cioPlayTiltPad', handle: 'cioPlayTiltHandle',
      kx: 'tiltXdeg', ky: 'tiltYdeg', max: 10, dp: 1, unit: '°', step: 0.1,
      outX: 'cioPlayTiltXv', outY: 'cioPlayTiltYv' }
  ];

  function _fmt(v, dp, unit) { return (v >= 0 ? '+' : '') + v.toFixed(dp) + unit; }

  /**
   * Pad fraction (0..1 from the pad's top-left) -> optical vector.
   * Screen y grows downward and the optical frame's y grows upward, so the
   * vertical axis is negated exactly here, once, where it can be tested.
   */
  function _padValue(fx, fy, max) {
    fx = Math.max(0, Math.min(1, fx));
    fy = Math.max(0, Math.min(1, fy));
    return { x: (2 * fx - 1) * max, y: -(2 * fy - 1) * max };
  }

  function _syncControls() {
    PADS.forEach(function (p) {
      var vx = S.delta[p.kx], vy = S.delta[p.ky];
      var h = $(p.handle);
      if (h) {
        h.style.left = (50 + 50 * vx / p.max) + '%';
        h.style.top = (50 - 50 * vy / p.max) + '%';
      }
      var ox = $(p.outX), oy = $(p.outY);
      if (ox) ox.textContent = _fmt(vx, p.dp, p.unit);
      if (oy) oy.textContent = _fmt(vy, p.dp, p.unit);
    });
    var rot = $('cioPlayRot');
    if (rot) rot.value = String(S.delta.rotDeg);
    var rv = $('cioPlayRotv');
    if (rv) rv.textContent = _fmt(S.delta.rotDeg, 1, '°');
  }

  function _syncViewControls() {
    var slider = $('cioViewRot');
    if (slider) slider.value = String(S.viewYawDeg);
    var out = $('cioViewRotv');
    if (out) out.textContent = (S.viewYawDeg > 0 ? '+' : '') + S.viewYawDeg.toFixed(0) + '°';
  }

  function _setViewRotation(v) {
    S.viewYawDeg = _clampViewYaw(v);
    S.cameraEye = _cameraEyeForYaw(S.viewYawDeg);
    _syncViewControls();
    var P = _Plot(), div = S.mainPlotDiv || ($('cioPlayMain') && $('cioPlayMain').querySelector
      ? $('cioPlayMain').querySelector('.js-plotly-plot') : null);
    if (P && div && div.data && typeof P.relayout === 'function') {
      P.relayout(div, { 'scene.camera.eye': S.cameraEye,
        'scene.camera.up': { x: 0, y: 1, z: 0 },
        'scene.camera.center': { x: 0, y: 0, z: -0.08 } });
    } else {
      _scheduleGeometry();
    }
  }

  function _setPad(p, vx, vy, quality) {
    _enterPoseMode();
    S.delta[p.kx] = Math.max(-p.max, Math.min(p.max, Math.round(vx * 1000) / 1000));
    S.delta[p.ky] = Math.max(-p.max, Math.min(p.max, Math.round(vy * 1000) / 1000));
    _syncControls();
    _scheduleGeometry();
    _schedule(quality);
  }

  function _wirePad(p) {
    var pad = $(p.pad);
    if (!pad || pad._cioWired) return;
    pad._cioWired = true;
    var dragging = false;

    function fromPointer(ev, quality) {
      var r = pad.getBoundingClientRect();
      if (!r.width || !r.height) return;
      var v = _padValue((ev.clientX - r.left) / r.width,
                        (ev.clientY - r.top) / r.height, p.max);
      _setPad(p, v.x, v.y, quality);
    }

    pad.addEventListener('pointerdown', function (ev) {
      dragging = true;
      try { pad.setPointerCapture(ev.pointerId); } catch (_) {}
      try { pad.focus(); } catch (_) {}
      fromPointer(ev, 'preview');
      ev.preventDefault();
    });
    pad.addEventListener('pointermove', function (ev) {
      if (dragging) fromPointer(ev, 'preview');
    });
    function end(ev) {
      if (!dragging) return;
      dragging = false;
      try { pad.releasePointerCapture(ev.pointerId); } catch (_) {}
      _schedule('full');
    }
    pad.addEventListener('pointerup', end);
    pad.addEventListener('pointercancel', end);
    pad.addEventListener('dblclick', function () { _setPad(p, 0, 0, 'full'); });
    pad.addEventListener('keydown', function (ev) {
      var s = ev.shiftKey ? p.step * 10 : p.step;
      var vx = S.delta[p.kx], vy = S.delta[p.ky], used = true;
      if (ev.key === 'ArrowLeft') vx -= s;
      else if (ev.key === 'ArrowRight') vx += s;
      else if (ev.key === 'ArrowUp') vy += s;
      else if (ev.key === 'ArrowDown') vy -= s;
      else if (ev.key === '0') { vx = 0; vy = 0; }
      else used = false;
      if (!used) return;
      ev.preventDefault();
      _setPad(p, vx, vy, 'full');
    });
  }

  function _wire() {
    PADS.forEach(_wirePad);

    var rotEl = $('cioPlayRot');
    if (rotEl && !rotEl._cioWired) {
      rotEl._cioWired = true;
      rotEl.addEventListener('input', function () {
        _enterPoseMode();
        var v = parseFloat(rotEl.value);
        S.delta.rotDeg = Number.isFinite(v) ? v : 0;
        _syncControls();
        _scheduleGeometry();
        _schedule('preview');
      });
      rotEl.addEventListener('change', function () { _schedule('full'); });
    }

    var rotCW = $('cioPlayRotCW'), rotCCW = $('cioPlayRotCCW');
    function bumpRot(delta) {
      _enterPoseMode();
      S.delta.rotDeg = Math.max(-30, Math.min(30,
        Math.round((S.delta.rotDeg + delta) * 100) / 100));
      _syncControls();
      _scheduleGeometry();
      _schedule('full');
    }
    if (rotCW && !rotCW._cioWired) { rotCW._cioWired = true; rotCW.addEventListener('click', function () { bumpRot(_rotationButtonDelta('cw')); }); }
    if (rotCCW && !rotCCW._cioWired) { rotCCW._cioWired = true; rotCCW.addEventListener('click', function () { bumpRot(_rotationButtonDelta('ccw')); }); }

    var reset = $('cioPlayReset');
    if (reset && !reset._cioWired) {
      reset._cioWired = true;
      reset.addEventListener('click', function () {
        _enterPoseMode();
        S.delta = { decXmm: 0, decYmm: 0, tiltXdeg: 0, tiltYdeg: 0, rotDeg: 0 };
        _syncControls();
        _schedule('full');
      });
    }

    // Camera orbit is intentionally isolated from physical implant rotation:
    // it changes only the 3-D viewpoint and cannot alter any optical metric.
    var view = $('cioViewRot');
    if (view && !view._cioWired) {
      view._cioWired = true;
      view.addEventListener('input', function () { _setViewRotation(parseFloat(view.value)); });
    }
    var viewCW = $('cioViewCW'), viewCCW = $('cioViewCCW'), viewReset = $('cioViewReset');
    if (viewCW && !viewCW._cioWired) {
      viewCW._cioWired = true;
      viewCW.addEventListener('click', function () { _setViewRotation(S.viewYawDeg + 5); });
    }
    if (viewCCW && !viewCCW._cioWired) {
      viewCCW._cioWired = true;
      viewCCW.addEventListener('click', function () { _setViewRotation(S.viewYawDeg - 5); });
    }
    if (viewReset && !viewReset._cioWired) {
      viewReset._cioWired = true;
      viewReset.addEventListener('click', function () { _setViewRotation(0); });
    }

    var residual3D = $('cioPlayResidual3D');
    var residualReset = $('cioPlayResidual3DReset');
    function syncResidualMode() {
      if (residualReset) residualReset.disabled = !S.residual3D;
      if (residualReset) residualReset.style.opacity = S.residual3D ? '1' : '.45';
    }
    if (residual3D && !residual3D._cioWired) {
      residual3D._cioWired = true;
      S.residual3D = !!residual3D.checked;
      residual3D.addEventListener('change', function () {
        S.residual3D = !!residual3D.checked;
        if (S.residual3D && !S.residualCameraEye) {
          S.residualCameraEye = { x: 1.35, y: -1.15, z: 0.95 };
        }
        syncResidualMode();
        if (S.ctx && S.lastEval) _plotResidual(S.ctx, S.lastEval);
      });
    }
    if (residualReset && !residualReset._cioWired) {
      residualReset._cioWired = true;
      residualReset.addEventListener('click', function () {
        S.residualCameraEye = { x: 1.35, y: -1.15, z: 0.95 };
        if (S.ctx && S.lastEval) _plotResidual(S.ctx, S.lastEval);
      });
    }
    syncResidualMode();

    // Cornea-tab overlay: exact anterior elevation/axial/tangential source and
    // exact Cornea-tab colour range, independently from the IOL OPD scale.
    var cOn = $('cioPlayCornea');
    if (cOn && !cOn._cioWired) {
      cOn._cioWired = true;
      S.corneaOn = cOn.checked !== false;
      cOn.addEventListener('change', function () {
        S.corneaOn = cOn.checked !== false;
        _scheduleGeometry();
      });
    }
    var cMap = $('cioPlayCorneaMap');
    if (cMap && !cMap._cioWired) {
      cMap._cioWired = true;
      if (CORNEA_MAP_SPECS[cMap.value]) S.corneaMapMode = cMap.value;
      cMap.addEventListener('change', function () {
        S.corneaMapMode = CORNEA_MAP_SPECS[cMap.value] ? cMap.value : 'axial';
        _scheduleGeometry();
      });
    }
    var cAl = $('cioPlayCorneaAlpha');
    if (cAl && !cAl._cioWired) {
      cAl._cioWired = true;
      var a0 = parseFloat(cAl.value);
      if (Number.isFinite(a0)) S.corneaAlpha = a0 / 100;
      cAl.addEventListener('input', function () {
        var a = parseFloat(cAl.value);
        S.corneaAlpha = Number.isFinite(a) ? a / 100 : 0.35;
        var lab = $('cioPlayCorneaAlphav');
        if (lab) lab.textContent = Math.round(100 * S.corneaAlpha) + ' %';
        _scheduleGeometry();
      });
    }

    var pup = $('cioPlayPupil');
    if (pup && !pup._cioWired) {
      pup._cioWired = true;
      pup.addEventListener('change', function () {
        var v = parseFloat(pup.value);
        if (!Number.isFinite(v) || v < 1.5 || v > 6.5) return;
        S.pupilMm = v;
        _rebuild();
      });
    }

    var lm = $('cioPlayLogmar');
    if (lm && !lm._cioWired) {
      lm._cioWired = true;
      lm.addEventListener('change', function () {
        var v = parseFloat(lm.value);
        S.logmar = Number.isFinite(v) ? v : 0.3;
        _schedule('full');
      });
    }

    var tfMetric = $('cioPlayTFMetric');
    if (tfMetric && !tfMetric._cioWired) {
      tfMetric._cioWired = true;
      tfMetric.addEventListener('change', function () {
        if (S.ctx && S.lastEval) _plotTF(S.ctx, S.lastEval);
      });
    }

    var btn = $('cioPlayBuildBtn');
    if (btn && !btn._cioWired) { btn._cioWired = true; btn.addEventListener('click', _rebuild); }
  }

  function _rebuild() {
    var msg = $('cioPlayMsg');
    var host = $('cioPlayBody');
    try {
      S.ctx = _buildContext(S.pupilMm);
      S.rankedCursor = null;
      S.nominalLetterRefMax = null;
      S.sharedWavefrontLimitUm = null;
      if (host) host.style.display = '';
      if (msg) {
        var pi = S.ctx.dom.propInfo || {};
        msg.innerHTML = '<span style="color:#166534;">Ready — pupil ' +
          S.pupilMm.toFixed(2) + ' mm, transport ' + _esc(pi.method || 'off') +
          (Number.isFinite(pi.R_iol_mm) ? ', beam ⌀ ' + (2 * pi.R_iol_mm).toFixed(2) + ' mm' : '') +
          '. The patient aperture is fixed at (' + S.ctx.centre.dx.toFixed(2) + ', ' +
          S.ctx.centre.dy.toFixed(2) + ') mm in the vertex frame; the implant moves. ' +
          'The main 3-D panel reuses the measured Anterior Segment anatomy; the toric wavefront is a flat phase plane at the optical ELP, with OPD encoded only by colour. The residual has its own optional 3-D OPD-relief view.</span>';
      }
      _syncControls();
      _syncViewControls();
      _schedule('full');
    } catch (e) {
      S.ctx = null;
      if (host) host.style.display = 'none';
      if (msg) msg.innerHTML = '<span style="color:#b91c1c;">' + _esc(e.message) + '</span>';
    }
  }

  function init() {
    _wire();
    var pup = $('cioPlayPupil');
    if (pup) { var v = parseFloat(pup.value); if (Number.isFinite(v)) S.pupilMm = v; }
    _syncControls();
    _syncViewControls();
  }

  function refresh() {
    // Called after a new fixed toric prescription is optimized.
    if (_lastDesign()) _rebuild();
  }

  function _rotationButtonDelta(kind) {
    return kind === 'cw' ? -1 : (kind === 'ccw' ? 1 : 0);
  }

  root.toricIOLPosePlay = {
    init: init,
    refresh: refresh,
    rebuild: _rebuild,
    explorePrescription: explorePrescription,
    _internals: {
      buildContext: _buildContext,
      implantFieldAtPose: _implantFieldAtPose,
      totalFromField: _totalFromField,
      evaluate: _evaluate,
      evaluateWithGrid: _evaluateWithGrid,
      coeffsForPrescription: _coeffsForPrescription,
      gridForPrescription: _gridForPrescription,
      decompose: _decompose,
      opticRimWorld: _opticRimWorld,
      anteriorPoseFromRaw: _anteriorPoseFromRaw,
      movingWavefrontSpec: _movingWavefrontSpec,
      cachedAnteriorInputs: _cachedAnteriorInputs,
      padValue: _padValue,
      letterVergences: _letterVergences,
      LETTER_FULL: LETTER_FULL,
      corneaImage: _corneaImage,
      corneaImageResult: _corneaImageResult,
      corneaTraceResult: _corneaTraceResult,
      corneaPixels: _corneaPixels,
      corneaRange: _corneaRange,
      corneaSpec: _corneaSpec,
      corneaColorscale: _corneaColorscale,
      sampleStops: _sampleStops,
      corneaLookup: _corneaLookup,
      isCurvGrid: _isCurvGrid,
      withAxes: _withAxes,
      axisGeometry: _axisGeometry,
      PADS: PADS,
      reticleTraces: _reticleTraces,
      rawToView: _rawToView,
      viewToRaw: _viewToRaw,
      rotatePath: _rotatePath,
      displayQuery: _displayQuery,
      normViewDeg: _normViewDeg,
      clampViewYaw: _clampViewYaw,
      cameraEyeForYaw: _cameraEyeForYaw,
      reticle3D: _reticle3D,
      bilinearMatrix: _bilinearMatrix,
      symLimit: _symLimit,
      adaptiveResidualScale: _adaptiveResidualScale,
      niceCeilPositive: _niceCeilPositive,
      residualSpectacleRefraction: _residualSpectacleRefraction,
      corneaToSpectaclePower: _corneaToSpectaclePower,
      normAxis180: _normAxis180,
      vergenceList: _vergenceList,
      TF_FREQ_OPTIONS: TF_FREQ_OPTIONS,
      WF_JET: WF_JET,
      CM_ELEV: CM_ELEV,
      CM_CUR: CM_CUR,
      CORNEA_MAP_SPECS: CORNEA_MAP_SPECS,
      rotationButtonDelta: _rotationButtonDelta,
      MAX_OUTSIDE_RATIO: MAX_OUTSIDE_RATIO,
      state: S
    }
  };

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      setTimeout(init, 0);
    }
  }
})();
