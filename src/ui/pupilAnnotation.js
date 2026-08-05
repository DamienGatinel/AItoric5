'use strict';
// ============================================================================
//  pupilAnnotation.js — R273: runtime bridge between the app state and
//  core/pupilGeometry.js, plus the compact strings shown next to a pupil
//  diameter in the optotype / TF-MTF / metric cards.
//
//  Contract:
//    * the diameter displayed by the app is, and remains, the EQUIVALENT
//      ENTRANCE PUPIL AT THE CORNEAL PLANE (the explicit model-plane
//      aperture consumed by buildPupilGrid);
//    * the annotation adds, in small type, the ANATOMICAL IRIS APERTURE
//      (paraxial estimate) and the RAY-BUNDLE FOOTPRINT AT THE IOL PLANE;
//    * it never changes any computation. Purely additive display.
//    * it never throws: on missing biometry it returns an empty string.
//
//  The semantic of an imported device value must be stored explicitly. A
//  Pentacam Scheimpflug-derived pupil may be anatomical, whereas an image-based
//  pupillometer reports an entrance pupil. This module never guesses from the
//  device name alone and never applies the conversion twice.
// ============================================================================
(function () {

  var SNAPSHOT_CONTRACT = 'R275_result_pupil_geometry_v1';
  var SNAPSHOT_MATCH_TOL_MM = 0.03;

  function _num(v) {
    if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return NaN;
    return Number.isFinite(+v) ? +v : NaN;
  }
  function _firstFinite() {
    for (var i = 0; i < arguments.length; i++) { var v = _num(arguments[i]); if (Number.isFinite(v)) return v; }
    return NaN;
  }
  function _str(v) { return v == null ? '' : String(v); }
  function _eyeSide(v) {
    var s = _str(v).trim().toUpperCase();
    if (/^(OD|R|RE|RIGHT|DROIT|RECHTS)$/.test(s)) return 'OD';
    if (/^(OS|OG|L|LE|LEFT|GAUCHE|LINKS)$/.test(s)) return 'OS';
    return null;
  }
  function _axis180(a) {
    a = _num(a); return Number.isFinite(a) ? ((a % 180) + 180) % 180 : null;
  }
  function _geometryToClinicalEyeFrame(g, side) {
    if (!g || !g.iolPlaneBeam) return g;
    var B = g.iolPlaneBeam, raw = /raw_grid|image/.test(_str(B.axisFrame).toLowerCase());
    if (!raw) return g;
    if (!side) {
      // Fail closed: an axis stored in the raw topographer frame must never be
      // displayed as if it were a clinical OD/OS axis when laterality is absent.
      if (Number.isFinite(_num(B.axis_deg))) B.axis_deg_raw = _num(B.axis_deg);
      B.axis_deg = null;
      B.axisFrame = 'raw_grid_axis_hidden_laterality_unresolved';
      B.axisDisplayWarning = 'laterality_required_for_clinical_axis';
      return g;
    }
    var sx = side === 'OD' ? -1 : 1;
    if (Number.isFinite(_num(B.axis_deg)) && sx < 0) B.axis_deg = _axis180(180 - _num(B.axis_deg));
    if (B.centerWorld_mm && Number.isFinite(_num(B.centerWorld_mm.x))) B.centerWorld_mm.x *= sx;
    if (B.centerRelativeToIOL_mm && Number.isFinite(_num(B.centerRelativeToIOL_mm.x))) {
      B.centerRelativeToIOL_mm.x *= sx;
      B.centerRelativeToIOL_mm.resultant = Math.hypot(B.centerRelativeToIOL_mm.x, B.centerRelativeToIOL_mm.y);
    }
    B.axisFrame = 'clinical_eye_frame_temporal_positive';
    B.eyeSide = side;
    return g;
  }
  function _PG() {
    return (typeof window !== 'undefined' && window.AIOLsciPupilGeometry)
      || (typeof globalThis !== 'undefined' && globalThis.AIOLsciPupilGeometry) || null;
  }
  function _app() {
    return (typeof APP !== 'undefined' && APP && APP.appState) ? APP.appState
      : ((typeof window !== 'undefined' && window.APP && window.APP.appState) ? window.APP.appState : null);
  }
  function _domNum(id) {
    try {
      var el = document.getElementById(id);
      if (!el) return NaN;
      return _num(parseFloat(el.value != null ? el.value : el.textContent));
    } catch (_e) { return NaN; }
  }

  // ---- gather what the app knows, defensively ------------------------------
  function collectContext(opts) {
    opts = opts || {};
    var st = _app() || {};
    var result = opts.result || opts.rootResult || null;
    var pen = st.pentacam || {};
    var elev = pen.elevation || {};
    var bio = opts.biometry || (result && result.biometry) || st.biometry || st.toricLastBiometry || {};
    var snap = result && result.pupilGeometry;
    var ctx = { cornea: {}, depths: {}, warnings: [], result: result, snapshot: snap || null };
    ctx.eyeSide = _eyeSide(opts.eyeSide
      || (snap && snap.eyeSideAtRun)
      || (result && (result.eyeSide || result.eye))
      || bio.eyeSide || bio.eye || elev.eyeSide || elev.eye || pen.eyeSide || pen.eye);

    // Corneal powers.  In AIOLsci, K_flat/K_steep are common aliases; the
    // axis is the axis carrying the first (usually flat) power.
    var k1 = _firstFinite(bio.K_flat_D, bio.K1_D, elev.K_flat_D, elev.K1_D, _domNum('toricK1'));
    var k2 = _firstFinite(bio.K_steep_D, bio.K2_D, elev.K_steep_D, elev.K2_D, _domNum('toricK2'));
    var K = _firstFinite(bio.K_mean_D, elev.K_mean_D,
      (Number.isFinite(k1) && Number.isFinite(k2)) ? 0.5 * (k1 + k2) : NaN);
    ctx.cornea.K_mean_D = K;
    ctx.cornea.K1_D = k1;
    ctx.cornea.K2_D = k2;
    ctx.cornea.axis_deg = _firstFinite(bio.K_flat_axis_deg, bio.K1_axis_deg,
      elev.K_flat_axis_deg, elev.K1_axis_deg, bio.axis_deg);
    ctx.cornea.powerAxisSemantic = 'axis_of_K1_or_flat_power';

    // ACD semantics are source-dependent.  Pentacam internal chamber height is
    // endothelium→anterior lens; optical biometer/manual ACD is normally
    // front-vertex/epithelium→anterior lens. Never add CCT without provenance.
    var acd = NaN, acdSem = null, acdSource = null;
    if (Number.isFinite(_num(opts.ACD_mm))) {
      acd = _num(opts.ACD_mm); acdSem = opts.ACDSemantic || null; acdSource = 'caller';
    } else if (Number.isFinite(_num(bio.ACD_mm))) {
      acd = _num(bio.ACD_mm);
      acdSem = bio.ACDSemantic || bio._ACDSemantic || null;
      if (!acdSem) {
        var inst = (_str(bio.instrument) + ' ' + _str(bio.source)).toLowerCase();
        acdSem = /pentacam/.test(inst) ? 'endothelium_to_anterior_lens' : 'front_vertex_to_anterior_lens';
      }
      acdSource = 'biometry';
    } else if (Number.isFinite(_num(elev.ACD_mm))) {
      acd = _num(elev.ACD_mm);
      acdSem = elev.ACDSemantic || 'endothelium_to_anterior_lens';
      acdSource = 'pentacam_elevation';
    } else {
      acd = _domNum('toricACD');
      if (Number.isFinite(acd)) { acdSem = 'front_vertex_to_anterior_lens'; acdSource = 'manual_biometry_UI'; }
    }
    ctx.depths.ACD_mm = acd;
    ctx.depths.ACDSemantic = acdSem || 'unknown';
    ctx.depths.ACDSource = acdSource;
    var cct = _firstFinite(opts.CCT_um, bio.CCT_um, elev.CCT_um, _domNum('toricCCT'));
    ctx.depths.CCT_um = cct;
    if (ctx.depths.ACDSemantic === 'unknown' && Number.isFinite(acd))
      ctx.warnings.push('ACD semantic unknown: anatomical iris estimate disabled');

    // Physical IOL plane: prefer the actual result/field used by the simulation,
    // then the physical pose hierarchy, then manual/fallback values.
    var field = opts.field || (result && result.shadowIOLPlaneField) || null;
    var elp = _firstFinite(
      opts.ELP_mm,
      snap && snap.physicalELP_mm,
      field && field.pose && field.pose.ELP_mm,
      field && field.targetPlane && field.targetPlane.z_mm,
      result && result.zernikeProp && result.zernikeProp.physicalELP_mm,
      bio.physicalIOLPlane && bio.physicalIOLPlane.E_mm,
      bio._ELP_mm_observed,
      bio._ELP_mm_predicted,
      bio.ELP_mm,
      _domNum('cfgElpManualMm')
    );
    var elpSource = Number.isFinite(_num(opts.ELP_mm)) ? 'caller'
      : (snap && Number.isFinite(_num(snap.physicalELP_mm))) ? 'result_pupilGeometry_snapshot'
      : (field && field.pose && Number.isFinite(_num(field.pose.ELP_mm))) ? 'result_field_pose'
      : (result && result.zernikeProp && Number.isFinite(_num(result.zernikeProp.physicalELP_mm))) ? 'result_physical_ELP'
      : (bio.physicalIOLPlane && Number.isFinite(_num(bio.physicalIOLPlane.E_mm))) ? 'physicalIOLPlane'
      : Number.isFinite(_num(bio._ELP_mm_observed)) ? 'observed'
      : Number.isFinite(_num(bio._ELP_mm_predicted)) ? 'predicted'
      : Number.isFinite(_num(bio.ELP_mm)) ? 'biometry_ELP'
      : Number.isFinite(_domNum('cfgElpManualMm')) ? 'manual_UI' : null;
    if (!Number.isFinite(elp) && Number.isFinite(acd)) {
      var dFront = acd;
      if (acdSem === 'endothelium_to_anterior_lens') dFront += Number.isFinite(cct) ? cct / 1000 : 0.545;
      elp = dFront + 0.7; elpSource = 'documented_ACD_plus_0p7_fallback';
    }
    ctx.depths.ELP_mm = elp;
    ctx.depths.ELPSource = elpSource;
    ctx.field = field;
    return ctx;
  }

  // ---- the true ray-bundle landing, when a transported run is available ----
  function _landingFromField(f, requestedPupilMm, requestedELPMm) {
    if (!f || typeof f !== 'object') return null;
    var Xt = f.landingXt || (f.landing && f.landing.Xt) || null;
    var Yt = f.landingYt || (f.landing && f.landing.Yt) || null;
    var valid = f.landingValid || (f.landing && f.landing.valid) || null;
    if (!Xt || !Yt || Xt.length !== Yt.length) return null;
    var p = _firstFinite(f.sourcePupilDiameter_mm, f.pupilDiameterCorneal_mm,
      f.sourcePupil && f.sourcePupil.diameter_mm, f.pupil_mm);
    var e = _firstFinite(f.planeDepth_mm, f.ELP_mm, f.pose && f.pose.ELP_mm,
      f.targetPlane && f.targetPlane.z_mm);
    // A global last-field is usable only if it is self-describing and matches
    // the requested row. This prevents one pupil's landing from being displayed
    // on every row of a multi-pupil report.
    if (!Number.isFinite(p) || !Number.isFinite(e)) return null;
    if (Number.isFinite(_num(requestedPupilMm)) && Math.abs(p - _num(requestedPupilMm)) > 0.03) return null;
    if (Number.isFinite(_num(requestedELPMm)) && Math.abs(e - _num(requestedELPMm)) > 0.03) return null;
    return {
      Xt: Xt, Yt: Yt, valid: valid,
      sourcePupilDiameter_mm: p, planeDepth_mm: e,
      axisFrame: f.axisFrame || f.targetWorldFrame || 'raw_grid_world_vertex_centred'
    };
  }

  function validateResultSnapshot(snap, expected) {
    expected = expected || {};
    if (!snap || typeof snap !== 'object') return { ok:false, reason:'missing_snapshot' };
    if (snap.contract !== SNAPSHOT_CONTRACT) return { ok:false, reason:'wrong_snapshot_contract' };
    var p = _num(snap.sourcePupilDiameter_mm), e = _num(snap.physicalELP_mm);
    if (!(p > 0)) return { ok:false, reason:'invalid_snapshot_pupil' };
    if (!(e > 0)) return { ok:false, reason:'invalid_snapshot_ELP' };
    if (!snap.opticalModelVersion || typeof snap.opticalModelVersion !== 'string')
      return { ok:false, reason:'missing_snapshot_model_version' };
    var B = snap.iolPlaneBeam;
    if (!B || B.authoritative !== true) return { ok:false, reason:'beam_not_authoritative' };
    var d = _num(B.diameterEq_mm), maj = _num(B.major_mm), min = _num(B.minor_mm);
    if (!(d > 0) || !(maj > 0) || !(min > 0) || maj + 1e-12 < min)
      return { ok:false, reason:'invalid_snapshot_beam_diameters' };
    if (!B.centerWorld_mm || !Number.isFinite(_num(B.centerWorld_mm.x))
        || !Number.isFinite(_num(B.centerWorld_mm.y)))
      return { ok:false, reason:'invalid_snapshot_beam_center' };
    if (!B.axisFrame || typeof B.axisFrame !== 'string')
      return { ok:false, reason:'missing_snapshot_axis_frame' };
    if (Number.isFinite(_num(expected.pupil_mm))
        && Math.abs(p - _num(expected.pupil_mm)) > SNAPSHOT_MATCH_TOL_MM)
      return { ok:false, reason:'snapshot_pupil_mismatch' };
    if (Number.isFinite(_num(expected.ELP_mm))
        && Math.abs(e - _num(expected.ELP_mm)) > SNAPSHOT_MATCH_TOL_MM)
      return { ok:false, reason:'snapshot_ELP_mismatch' };
    if (expected.modelVersion && snap.opticalModelVersion !== expected.modelVersion)
      return { ok:false, reason:'snapshot_model_mismatch' };
    if (expected.poseId && snap.poseId && snap.poseId !== expected.poseId)
      return { ok:false, reason:'snapshot_pose_mismatch' };
    return { ok:true, pupil_mm:p, ELP_mm:e };
  }

  // R275 — a per-result snapshot, when it matches the row being annotated, is
  // the authoritative source for the IOL-plane beam: it was computed at run
  // time from the field that produced this very result. Matching on both the
  // source aperture and the plane depth is what prevents a 3 mm beam from
  // being shown on a 5 mm row.
  function snapshotBeam(result, requestedPupilMm, requestedELPMm, opts) {
    opts = opts || {};
    var snap = result && result.pupilGeometry;
    var expectedModel = opts.expectedModelVersion
      || (result && result.opticalModelVersion) || null;
    var v = validateResultSnapshot(snap, {
      pupil_mm: requestedPupilMm,
      ELP_mm: requestedELPMm,
      modelVersion: expectedModel,
      poseId: opts.expectedPoseId || null
    });
    if (!v.ok) return null;
    var B = JSON.parse(JSON.stringify(snap.iolPlaneBeam));
    B.fromResultSnapshot = true;
    B.opticalModelVersion = snap.opticalModelVersion;
    B.eyeSideAtRun = _eyeSide(snap.eyeSideAtRun);
    B.poseId = snap.poseId || null;
    B.runId = snap.runId || null;
    return B;
  }


  function lastLanding(requestedPupilMm, requestedELPMm, explicitResult) {
    try {
      var st = _app() || {};
      var sh = (typeof window !== 'undefined' && window.__AIOLSCI_TORIC_SHADOW_R268) || null;
      var candidates = [
        explicitResult && explicitResult.shadowIOLPlaneField,
        st.toricLastResult && st.toricLastResult.shadowIOLPlaneField,
        sh && sh.ok && sh.field,
        st.lastIOLPlaneField
      ];
      for (var i = 0; i < candidates.length; i++) {
        var L = _landingFromField(candidates[i], requestedPupilMm, requestedELPMm);
        if (L) return L;
      }
      return null;
    } catch (_e) { return null; }
  }

  // ---- R274b — documented device-semantic policy ---------------------------
  // The SIMULATION pupil (typed or swept in the app) is by contract the
  // equivalent entrance pupil at the corneal plane; that is a model statement,
  // not a device claim, and it is handled above.
  //
  // For a pupil value IMPORTED from a device, the semantic must be declared.
  // Determination on file for this deployment:
  //   Pentacam — the exports used here carry the front-camera (topography)
  //   pupil, i.e. an ENTRANCE pupil. Declared by D. Gatinel, 25/07/2026.
  //   OCULUS documentation for the exact CSV field has not been obtained, so
  //   this remains a declared policy, not a verified specification: any other
  //   instrument stays 'unknown' (anatomical estimate disabled) until declared.
  var DEVICE_PUPIL_SEMANTIC_POLICY = {
    pentacam: {
      semantic: 'entrance_pupil',
      declaredBy: 'D. Gatinel',
      declaredOn: '2026-07-25',
      basis: 'front-camera / topography pupil in the exports in use',
      verifiedAgainstVendorDoc: false
    }
  };
  function deviceSemantic(deviceName) {
    var k = String(deviceName || '').trim().toLowerCase();
    var hit = null;
    Object.keys(DEVICE_PUPIL_SEMANTIC_POLICY).forEach(function (name) {
      if (k.indexOf(name) >= 0) hit = DEVICE_PUPIL_SEMANTIC_POLICY[name];
    });
    return hit || { semantic: 'unknown', declaredBy: null,
                    basis: 'no declared policy for this device' };
  }

  // ---- main API ------------------------------------------------------------
  // opts: { pupil_mm, semantic, source, landing, iolCenterWorld_mm }
  function geometry(opts) {
    opts = opts || {};
    var PG = _PG();
    if (!PG) return null;
    var D = _num(opts.pupil_mm);
    if (!Number.isFinite(D) || D <= 0) return null;
    var ctx = collectContext(opts);
    var st = _app() || {};
    var measurement = opts.measurement || st.pupilMeasurement || {};
    var source = opts.source || measurement.source || 'simulation_pupil_at_cornea';
    var semantic = opts.semantic || measurement.semantic || null;
    if (!semantic) {
      semantic = source === 'simulation_pupil_at_cornea'
        ? 'entrance_pupil'
        : deviceSemantic(source).semantic;
    }
    var result = opts.result || opts.rootResult || null;
    var snapBeam = snapshotBeam(result, D, ctx.depths.ELP_mm, {
      expectedModelVersion: result && result.opticalModelVersion,
      expectedPoseId: opts.poseId || null
    });
    // When an explicit result is supplied, never fall through to another
    // global result. Its own field may be used; otherwise return an estimate or
    // no beam. Global landing lookup is opt-in for legacy diagnostic screens.
    var landing = null;
    if (!snapBeam) {
      if (opts.landing) landing = opts.landing;
      else if (result) landing = _landingFromField(result.shadowIOLPlaneField, D, ctx.depths.ELP_mm);
      else if (opts.allowGlobalLanding === true) landing = lastLanding(D, ctx.depths.ELP_mm, null);
    }
    var iolCenter = opts.iolCenterWorld_mm || null;
    try {
      var geom = PG.computePupilGeometry({
        input: {
          diameter_mm: D,
          source: source,
          semantic: semantic,
          illumination: opts.illumination || measurement.illumination || null
        },
        cornea: ctx.cornea,
        depths: ctx.depths,
        landing: landing,
        iol: iolCenter ? { centerWorld_mm: iolCenter } : null,
        nAq: Number.isFinite(_num(opts.nAq)) ? _num(opts.nAq) : 1.336
      });
      if (snapBeam && geom) {
        // graft the run's own beam, keeping any decentration the caller asked for
        var prevRel = geom.iolPlaneBeam && geom.iolPlaneBeam.centerRelativeToIOL_mm;
        geom.iolPlaneBeam = snapBeam;
        if (prevRel) geom.iolPlaneBeam.centerRelativeToIOL_mm = prevRel;
        else if (iolCenter && snapBeam.centerWorld_mm) {
          var ddx = _num(snapBeam.centerWorld_mm.x) - _num(iolCenter.x);
          var ddy = _num(snapBeam.centerWorld_mm.y) - _num(iolCenter.y);
          if (Number.isFinite(ddx) && Number.isFinite(ddy))
            geom.iolPlaneBeam.centerRelativeToIOL_mm = { x: ddx, y: ddy, resultant: Math.hypot(ddx, ddy) };
        }
      }
      // R276b — laterality discipline. For a RESULT-SNAPSHOT beam the axis may
      // only be converted with the laterality OF THE RUN (or one the caller
      // states explicitly). Falling back to the currently-loaded eye would make
      // a persisted report change its axis when the other eye is opened — the
      // exact defect R276a reported. When the run laterality is unknown, the
      // clinical axis is WITHHELD rather than guessed.
      if (snapBeam) {
        var sideAtRun = _eyeSide(opts.eyeSide) || _eyeSide(snapBeam.eyeSideAtRun);
        if (!sideAtRun) {
          if (geom && geom.iolPlaneBeam) {
            // keep the raw-grid measurement available (diagnostics, later
            // re-derivation once the laterality is known) but never present it
            // as a clinical axis.
            if (Number.isFinite(_num(geom.iolPlaneBeam.axis_deg)))
              geom.iolPlaneBeam.axis_deg_raw = _num(geom.iolPlaneBeam.axis_deg);
            geom.iolPlaneBeam.axis_deg = null;
            geom.iolPlaneBeam.axisWithheld = 'run_laterality_unknown';
            if (geom.iolPlaneBeam.centerRelativeToIOL_mm) {
              // the x sign of an offset is also laterality-dependent
              geom.iolPlaneBeam.centerRelativeToIOL_mm = null;
              geom.iolPlaneBeam.offsetWithheld = 'run_laterality_unknown';
            }
            (geom.warnings || (geom.warnings = [])).push(
              'run laterality unknown: clinical axis and beam-to-IOL offset withheld');
          }
          return geom;
        }
        return _geometryToClinicalEyeFrame(geom, sideAtRun);
      }
      return _geometryToClinicalEyeFrame(geom, _eyeSide(opts.eyeSide) || ctx.eyeSide);
    } catch (_e) { return null; }
  }

  // Compact string for a card caption, e.g.
  //   "iris ~4,28 mm · faisceau IOL 4,29 mm"
  // Returns '' when biometry is insufficient — the caller can concatenate
  // unconditionally.
  function annotate(pupil_mm, opts) {
    opts = opts || {};
    var PG = _PG();
    var g = geometry(Object.assign({ pupil_mm: pupil_mm }, opts));
    if (!g || !PG) return '';
    var s = PG.formatAnnotation(g, {
      lang: opts.lang || 'fr',
      decimals: Number.isFinite(+opts.decimals) ? +opts.decimals : 2,
      withPrincipal: opts.withPrincipal,
      includeEstimatedBeam: opts.includeEstimatedBeam === true
    });
    return s || '';
  }

  // Same, wrapped for direct HTML insertion in small grey type.
  function annotateHTML(pupil_mm, opts) {
    var s = annotate(pupil_mm, opts);
    if (!s) return '';
    var style = (opts && opts.style)
      || 'font-size:0.78em; color:#64748b; font-weight:400; margin-left:4px;';
    return '<span class="aiolsci-pupil-annotation" style="' + style + '" title="'
      + 'Diamètre affiché = pupille d\'entrée équivalente au plan cornéen (ce que mesure la clinique). '
      + 'iris = ouverture irienne anatomique, estimation paraxiale. '
      + 'faisceau IOL = empreinte réelle du faisceau au plan de l\'implant.'
      + '">(' + s + ')</span>';
  }

  // Plain-text suffix for plot titles / canvas captions.
  function annotateText(pupil_mm, opts) {
    var s = annotate(pupil_mm, opts);
    return s ? ' (' + s + ')' : '';
  }

  // Full advanced block (diagnostics panels and exports).
  function detailLines(pupil_mm, opts) {
    var g = geometry(Object.assign({ pupil_mm: pupil_mm }, opts || {}));
    if (!g) return [];
    var L = [], A = g.anatomicalIris, B = g.iolPlaneBeam, C = g.cornealEquivalent;
    function f(v, d) { return Number.isFinite(+v) ? (+v).toFixed(d == null ? 2 : d) : '—'; }
    L.push(['Pupille utilisée par le modèle (entrée équivalente, plan cornéen)', f(C && C.diameterEq_mm) + ' mm']);
    if (A) L.push(['Ouverture irienne anatomique ' + (A.method === 'measured' ? '(mesurée)' : '(estimation paraxiale)'),
      f(A.diameterEq_mm) + ' mm' + (Number.isFinite(A.planeDepth_mm) ? ' · plan iris ' + f(A.planeDepth_mm) + ' mm' : '')]);
    if (B) {
      L.push(['Empreinte du faisceau au plan IOL' + (B.authoritative ? '' : ' (estimation paraxiale)'),
        f(B.diameterEq_mm) + ' mm équivalent']);
      if (Number.isFinite(B.major_mm)) L.push(['  diamètres principaux',
        f(B.major_mm) + ' × ' + f(B.minor_mm) + ' mm'
        + (Number.isFinite(B.axis_deg) ? ' @ ' + f(B.axis_deg, 0) + '°' : '')
        + ' · ellipticité ' + f(B.ellipticityRatio, 3)]);
      if (B.centerRelativeToIOL_mm) L.push(['  décentrement faisceau/IOL',
        f(B.centerRelativeToIOL_mm.resultant) + ' mm (x ' + f(B.centerRelativeToIOL_mm.x)
        + ', y ' + f(B.centerRelativeToIOL_mm.y) + ')']);
      if (Number.isFinite(B.planeDepth_mm)) L.push(['  plan IOL', f(B.planeDepth_mm) + ' mm']);
      L.push(['  méthode', B.method]);
    }
    (g.warnings || []).forEach(function (w) { L.push(['⚠', w]); });
    return L;
  }

  var API = {
    CONTRACT: 'R274_pupil_annotation_v2',
    collectContext: collectContext,
    validateResultSnapshot: validateResultSnapshot,
    snapshotBeam: snapshotBeam,
    DEVICE_PUPIL_SEMANTIC_POLICY: DEVICE_PUPIL_SEMANTIC_POLICY,
    deviceSemantic: deviceSemantic,
    lastLanding: lastLanding,
    geometry: geometry,
    annotate: annotate,
    annotateHTML: annotateHTML,
    annotateText: annotateText,
    detailLines: detailLines
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (typeof window !== 'undefined') window.AIOLsciPupilAnnotation = API;
  if (typeof globalThis !== 'undefined') globalThis.AIOLsciPupilAnnotation = API;
})();
