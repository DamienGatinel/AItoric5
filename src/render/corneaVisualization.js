// src/render/corneaVisualization.js
//
// Extrait de src/app-monolith.js sans modification.
// 7 fonctions (APP=1, DOM=16).

// ============================================================
//  CORNEA VISUALIZATION
// ============================================================
/**
 * R151g coordinate contract.
 *
 * 1) Raw cornea/topographer grid: Pentacam CSV matrix +X =
 *    topographer image/en-face screen-right = patient-left (nasal for OD,
 *    temporal for OS), +Y = superior. This frame is preserved
 *    for optical sampling and for the Cornea-tab diagnostic maps.
 * 2) Patient pose / eye-frame values: +X = TEMPORAL for both OD and OS,
 *    +Y = superior. These values remain the contract for κ, limbus centre,
 *    tilt vectors and IOL decentration.
 * 3) Professional Anterior Segment / Eye Globe / Front View displays use the
 *    examiner-facing en-face frame. The Pentacam matrix X is already this
 *    horizontal display axis, so raw→display is identity. OD and OS keep their
 *    real mirror anatomy: OD has T left/N right; OS has N left/T right.
 * 4) Plane tilt axes used by this renderer are gradient/rise directions: a tilt
 *    vector (tx, ty) is rendered as Δz = x·sin(tx) + y·sin(ty).
 */
function _cvEyeSideCanonical(side) {
  var s = (side == null) ? '' : String(side).trim().toUpperCase();
  if (s === 'OD' || s === 'R' || s === 'RIGHT' || s === 'RE') return 'OD';
  if (s === 'OS' || s === 'OG' || s === 'L' || s === 'LEFT' || s === 'LE') return 'OS';
  return '';
}
function _cvIsOS(side) { return _cvEyeSideCanonical(side) === 'OS'; }
function _cvIsOD(side) { return _cvEyeSideCanonical(side) === 'OD'; }

// En-face clinical display used by the professional anterior-segment figures.
// Raw Pentacam matrix +X is already topographer image-right / patient-left.
// Do not mirror it again at the rendering boundary.
function _cvXRawToEnFaceDisplay(x) { return x; }
function _cvXEnFaceDisplayToRaw(x) { return x; }

// Eye-frame pose values are temporal-positive. In an examiner-facing display,
// temporal is screen-left for OD and screen-right for OS.
function _cvXEyeToEnFaceDisplayForSide(x, side) {
  side = _cvEyeSideCanonical(side);
  if (side === 'OD') return -x;
  if (side === 'OS') return x;
  return x;
}
function _cvXVectorEyeToEnFaceDisplayForSide(x, side) {
  return _cvXEyeToEnFaceDisplayForSide(x, side);
}
function _cvTemporalEnFaceDisplaySignForSide(side) {
  side = _cvEyeSideCanonical(side);
  if (side === 'OD') return -1;
  if (side === 'OS') return +1;
  return +1;
}
function _cvCardinalXLabelsForSide(side) {
  side = _cvEyeSideCanonical(side);
  if (side === 'OD') return { pos: 'N', neg: 'T' };
  if (side === 'OS') return { pos: 'T', neg: 'N' };
  return { pos: '+X', neg: '−X' };
}
function _cvRawGridXAxisTitleForSide(side) {
  side = _cvEyeSideCanonical(side);
  if (side === 'OD') return 'X raw grid (mm) — temporal ← | → nasal';
  if (side === 'OS') return 'X raw grid (mm) — nasal ← | → temporal';
  return 'X raw grid (mm)';
}
function _cvEnFaceXAxisTitleForSide(side) {
  side = _cvEyeSideCanonical(side);
  if (side === 'OD') return 'X en-face (mm) — temporal ← | → nasal';
  if (side === 'OS') return 'X en-face (mm) — nasal ← | → temporal';
  return 'X en-face (mm)';
}
function _cvFiniteXY(obj, xKey, yKey) {
  if (!obj) return null;
  var x = Number(obj[xKey || 'x']);
  var y = Number(obj[yKey || 'y']);
  return (Number.isFinite(x) && Number.isFinite(y)) ? { x: x, y: y } : null;
}
function _cvPupilPointEyeFromPose(pose) {
  var p = _cvFiniteXY(pose && pose.pupilOffset_eye_mm, 'dx', 'dy');
  if (p) { p.source = 'pupilOffset_eye_mm'; return p; }
  var chord = Number(pose && pose.chord_mm);
  var axis = Number(pose && pose.kappa_axis_deg);
  if (Number.isFinite(chord) && Number.isFinite(axis)) {
    var r = axis * Math.PI / 180;
    return { x: chord * Math.cos(r), y: chord * Math.sin(r), source: 'chord_mm × kappa_axis_deg' };
  }
  return { x: 0, y: 0, source: 'zero' };
}
function _cvKappaCrossingEyeFromPose(pose, pupilEye) {
  var k = _cvFiniteXY(pose && pose.cornealCrossing_eye_mm, 'x', 'y')
       || _cvFiniteXY(pose && pose.corneal_crossing_mm, 'x', 'y');
  if (k) { k.source = 'cornealCrossing_eye_mm'; return k; }
  pupilEye = pupilEye || _cvPupilPointEyeFromPose(pose);
  var scale = 1.25;
  var R = Number(pose && pose.R_used_mm);
  var ACD = Number(pose && pose.ACD_used_mm);
  if (Number.isFinite(R) && Number.isFinite(ACD) && ACD > 0 && ACD < R - 0.25) {
    scale = R / (R - ACD);
    if (scale < 1.05) scale = 1.05;
    if (scale > 2.50) scale = 2.50;
  }
  return { x: scale * pupilEye.x, y: scale * pupilEye.y, source: 'sphere-scaled pupilOffset' };
}
function _cvExplicitTiltNormalEyeFromPose(pose) {
  if (!pose) return null;
  var h = Number(pose.temporalTiltDeg);
  var v = Number(pose.verticalTiltDeg);
  if (Number.isFinite(h) || Number.isFinite(v)) {
    return {
      hDeg: Number.isFinite(h) ? h : 0,
      vDeg: Number.isFinite(v) ? v : 0,
      source: (pose.tiltSource || pose.renderPoseMode || 'pose') + ' H/V normal components'
    };
  }
  return null;
}
function _cvResolveTiltNormalEyeFromPose(pose) {
  // R151g — single source of truth for the visible pose: when the pose object
  // already exposes clinical H/V components (temporalTiltDeg/verticalTiltDeg),
  // use them first. These components are what distanceRobustness/sampleImplant
  // use for the effective pose, and they are also what the Custom/Population/
  // Biometric UI edits. Keeping ringTilt first made Custom appear ignored and
  // could make a strong temporal κ look nasal if the limbus-ring fit disagreed.
  var explicit = _cvExplicitTiltNormalEyeFromPose(pose);
  if (explicit) return explicit;

  var n = pose && (pose.ringTiltNormal_eye || pose.ringTiltNormalEye || pose.limbusRingNormal_eye);
  if (n && Number.isFinite(+n.x) && Number.isFinite(+n.y) && Number.isFinite(+n.z) && Math.abs(+n.z) > 1e-9) {
    return {
      hDeg: Math.atan2(+n.x, +n.z) * 180 / Math.PI,
      vDeg: Math.atan2(+n.y, +n.z) * 180 / Math.PI,
      source: 'ringTilt normal fallback'
    };
  }
  if (pose && Number.isFinite(pose.ringTiltAlpha_deg) && Number.isFinite(pose.ringTiltAxis_deg)) {
    var ar = pose.ringTiltAxis_deg * Math.PI / 180;
    // ringTiltAxis is a plane-gradient/rise axis. A plane normal leans in
    // the opposite lateral direction. Work in normal components here, then
    // convert normal→scene-rise at the rendering boundary.
    return {
      hDeg: -pose.ringTiltAlpha_deg * Math.cos(ar),
      vDeg: -pose.ringTiltAlpha_deg * Math.sin(ar),
      source: 'ringTilt gradient→normal fallback'
    };
  }
  if (pose && Number.isFinite(pose.kappa_deg) && Number.isFinite(pose.kappa_axis_deg)) {
    var kr = pose.kappa_axis_deg * Math.PI / 180;
    return {
      hDeg: pose.kappa_deg * Math.cos(kr),
      vDeg: pose.kappa_deg * Math.sin(kr),
      source: 'kappa normal fallback'
    };
  }
  return { hDeg: 0, vDeg: 0, source: 'none' };
}
function _cvSceneRiseRadFromTiltNormalEye(tilt, side) {
  tilt = tilt || { hDeg: 0, vDeg: 0 };
  // Scene Z rises toward the anterior segment.  For a plane normal n, the
  // rendered plane equation is z = −n_x·x − n_y·y, then X is mirrored into
  // the examiner-facing display when needed.
  var hRiseEyeRad = -(Number(tilt.hDeg) || 0) * Math.PI / 180;
  var vRiseRad    = -(Number(tilt.vDeg) || 0) * Math.PI / 180;
  return {
    hRad: _cvXVectorEyeToEnFaceDisplayForSide(hRiseEyeRad, side),
    vRad: vRiseRad
  };
}

function _cvNumFromEl(id, dflt) {
  if (typeof document === 'undefined') return dflt == null ? NaN : dflt;
  var el = document.getElementById(id);
  if (!el) return dflt == null ? NaN : dflt;
  var v = Number(el.value);
  return Number.isFinite(v) ? v : (dflt == null ? NaN : dflt);
}
function _cvActivePoseMode() {
  try {
    var el = document.getElementById('cfgPhysPoseMode');
    return el && el.value ? String(el.value).toLowerCase() : 'pentacam';
  } catch (_) {}
  return 'pentacam';
}
function _cvLoadedEyeSideFallback() {
  try {
    var p = (typeof getPentacamPoseFromStore === 'function') ? getPentacamPoseFromStore() : null;
    if (p && p.ok === true) {
      var ps = _cvEyeSideCanonical(p.eyeSide);
      if (ps) return ps;
    }
  } catch (_) {}
  try {
    var st = (typeof APP !== 'undefined' && APP && APP.appState && APP.appState.pentacam)
      ? APP.appState.pentacam
      : ((typeof window !== 'undefined' && window.appState && window.appState.pentacam)
          ? window.appState.pentacam
          : ((typeof window !== 'undefined' && window.pentacamStore) ? window.pentacamStore : null));
    var ss = _cvEyeSideCanonical(st && (st.eyeSide || (st.elevation && st.elevation.eyeSide)));
    if (ss) return ss;
  } catch (_) {}
  return 'OD';
}
function _cvEstimateELPmmForRender(base) {
  if (base && Number.isFinite(base.ELP_mm)) return base.ELP_mm;
  var cfg = _cvNumFromEl('cfgELP', NaN);
  if (Number.isFinite(cfg) && cfg > 0) return cfg;
  var acd = _cvNumFromEl('toricACD', NaN);
  if (Number.isFinite(acd) && acd > 0) return acd + 0.7;
  return 4.2;
}
function _cvEscapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>\"]/g, function (c) {
    return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '\"':'&quot;' }[c];
  });
}
function _cvSelectedImplantDescriptor() {
  var store = null, bio = null, entry = null, select = null;
  try {
    store = (typeof APP !== 'undefined' && APP && APP.appState)
      ? APP.appState.pentacam : null;
    bio = (typeof APP !== 'undefined' && APP && APP.appState)
      ? APP.appState.biometry : null;
    select = document.getElementById('cfgSingleImplantSelect');
    var selectedId = select && select.value;
    var list = store && Array.isArray(store.implants) ? store.implants : [];
    if (selectedId) entry = list.find(function (item) { return item && item.id === selectedId; }) || null;
    if (!entry) entry = list.find(function (item) { return item && !item.isCorneaOnly && item.data; }) || null;
  } catch (_) {}
  var values = [];
  function add(v) { if (v != null && String(v).trim()) values.push(String(v).trim()); }
  if (entry) {
    add(entry.id); add(entry.name); add(entry.label); add(entry.family); add(entry.model);
    if (entry.metadata) {
      add(entry.metadata.model); add(entry.metadata.name); add(entry.metadata.iolModel);
      add(entry.metadata.implantModel); add(entry.metadata.manufacturer);
    }
  }
  if (bio) {
    add(bio.iol_id); add(bio.iol_name); add(bio.iol_family); add(bio.IOL_model);
    add(bio.implantModel); add(bio._iolInfo && bio._iolInfo.id);
    add(bio._iolInfo && bio._iolInfo.family);
  }
  try {
    if (select && select.selectedOptions && select.selectedOptions[0]) {
      add(select.selectedOptions[0].textContent);
    }
  } catch (_) {}
  return {
    id: values.length ? values[0] : '',
    name: values.join(' · '),
    display: (entry && (entry.label || entry.name || entry.model || entry.id))
      || (values.length ? values[0] : 'IOL family not identified')
  };
}
function _cvPositioningDefaultConfig() {
  try {
    var cfg = (typeof window !== 'undefined')
      ? window.AIOL_IOL_POSITIONING_DEFAULT : null;
    if (cfg && cfg.iol_id) return cfg;
  } catch (_) {}
  return null;
}
function _cvPurgePlotlyDescendants(container) {
  if (!container) return;
  var P = null;
  try {
    P = (typeof PlotlyLib !== 'undefined' && PlotlyLib)
      ? PlotlyLib : ((typeof Plotly !== 'undefined' && Plotly) ? Plotly : null);
  } catch (_) {}
  if (!P || typeof P.purge !== 'function') return;
  var plots = [];
  try {
    if (container.classList && container.classList.contains('js-plotly-plot')) plots.push(container);
    var descendants = container.querySelectorAll
      ? container.querySelectorAll('.js-plotly-plot') : [];
    for (var i = 0; i < descendants.length; i++) plots.push(descendants[i]);
  } catch (_) {}
  plots.forEach(function (plot) {
    try { P.purge(plot); } catch (_) {}
  });
}
function _cvResolveAnatomicIOLForRender(pose, opticalELPMm, override) {
  if (override && override.ok) return override;
  if (pose && pose.anatomic_iol && pose.anatomic_iol.ok
      && pose.anatomic_iol.anatomy_is_patient_measurement === true) {
    return pose.anatomic_iol;
  }
  var g = null;
  try { g = (typeof window !== 'undefined') ? window.gatinelELP : null; } catch (_) {}
  if (!g || typeof g.estimateAnatomicIOLPosition !== 'function'
      || !Number.isFinite(+opticalELPMm)) return null;
  var descriptor = _cvSelectedImplantDescriptor();
  var source = String((pose && pose.elpSource) || '').toLowerCase();
  var isGatinel = /gatinel|basic|neural|aware|simple/.test(source);
  if (pose && pose.anatomic_iol && pose.anatomic_iol.ok
      && pose.anatomic_iol.mapping_mode === 'gatinel_model_convention') isGatinel = true;
  var bio = null;
  try { bio = APP && APP.appState && APP.appState.biometry; } catch (_) {}
  var input = {
    E_mm_optical: +opticalELPMm,
    sigma_E_mm: pose && pose.sigma_E_mm,
    CCT_um: bio && bio.CCT_um,
    CCT_mm: bio && bio.CCT_mm,
    iol_id: descriptor.id,
    iol_name: descriptor.name
  };
  if (isGatinel) input.E_mm_model = +opticalELPMm;
  try {
    var out = g.estimateAnatomicIOLPosition(input, {
      mappingMode: isGatinel ? 'gatinel_model_convention' : 'generic_principal_plane',
      iol_id: descriptor.id,
      iol_name: descriptor.name
    });
    var positioningDefault = _cvPositioningDefaultConfig();
    if (out && out.ok && positioningDefault
        && out.iol_family_match_status !== 'family_specific') {
      var defaultInput = {};
      for (var inputKey in input) {
        if (Object.prototype.hasOwnProperty.call(input, inputKey)) defaultInput[inputKey] = input[inputKey];
      }
      defaultInput.E_mm_model = +opticalELPMm;
      defaultInput.iol_id = positioningDefault.iol_id;
      defaultInput.iol_name = positioningDefault.iol_name || positioningDefault.label;
      var defaultOut = g.estimateAnatomicIOLPosition(defaultInput, {
        mappingMode: 'gatinel_model_convention',
        iol_id: positioningDefault.iol_id,
        iol_name: positioningDefault.iol_name || positioningDefault.label
      });
      if (defaultOut && defaultOut.ok) {
        out = defaultOut;
        out.render_default_assumption = {
          applied: true,
          label: positioningDefault.label || positioningDefault.iol_name || positioningDefault.iol_id,
          iol_id: positioningDefault.iol_id,
          reason: positioningDefault.reason || 'Implant family/geometry unavailable.'
        };
      }
    }
    if (out && out.ok) out.render_iol_descriptor = descriptor;
    return out;
  } catch (_) {}
  return null;
}
function _cvBuildAnatomicIOLDisclosure(anatomicIOL, opticalELPMm) {
  if (!anatomicIOL || !anatomicIOL.ok) {
    return '<b style="color:#7c2d12;">Anatomical IOL not resolved:</b> only the optical ELP phase plane is shown.';
  }
  function f(v, d) { return Number.isFinite(+v) ? (+v).toFixed(d == null ? 2 : d) : '—'; }
  var bridge = +anatomicIOL.anterior_surface_minus_optical_ELP_mm;
  var sigma = +anatomicIOL.sigma_anterior_surface_minus_optical_ELP_mm;
  if (!Number.isFinite(bridge) && Number.isFinite(+opticalELPMm)) {
    bridge = +anatomicIOL.anterior_IOL_surface_from_vertex_mm - +opticalELPMm;
  }
  if (!Number.isFinite(sigma)) sigma = +anatomicIOL.sigma_optical_to_anterior_surface_mm;
  var priorLabel = anatomicIOL.iol_family_prior_label
    || (anatomicIOL.mapping_mode === 'generic_principal_plane'
      ? 'generic FineVision/MX60 principal-plane prior' : 'unidentified IOL family');
  var n = +anatomicIOL.iol_family_prior_n_eyes;
  var generic = anatomicIOL.iol_family_match_status === 'generic_fallback';
  var descriptor = anatomicIOL.render_iol_descriptor && anatomicIOL.render_iol_descriptor.display;
  var defaultAssumption = anatomicIOL.render_default_assumption;
  var identity = !defaultAssumption && descriptor && descriptor !== 'IOL family not identified'
    ? _cvEscapeHtml(descriptor) + ' &rarr; ' : '';
  var defaultDisclosure = defaultAssumption
    ? '<b style="color:#9a3412;">Display default: ' + _cvEscapeHtml(defaultAssumption.label)
      + ' anterior-face positioning prior.</b> This positions only the estimated axial envelope; '
      + 'the selected/custom/toric wavefront remains at the optical ELP and is not identified as FineVision. '
    : '';
  return '<b style="color:#0f3460;">Optical plane:</b> ELP ' + f(opticalELPMm, 2) + ' mm, used exactly for OPD/ray tracing. '
    + '<b style="color:#0e7490;">Estimated anatomical envelope:</b> anterior face '
    + f(anatomicIOL.anterior_IOL_surface_from_vertex_mm, 2) + ' mm; nominal thickness '
    + f(anatomicIOL.IOL_thickness_prior_mm, 2) + ' mm. '
    + identity + _cvEscapeHtml(priorLabel) + (Number.isFinite(n) ? ' (n=' + n + ')' : '') + ': face &minus; ELP = '
    + (bridge >= 0 ? '+' : '') + f(bridge, 3) + ' &plusmn; ' + f(sigma, 3) + ' mm (population SD). '
    + defaultDisclosure
    + (generic ? '<b style="color:#9a3412;">Family unknown: broad multi-family prior.</b> ' : '')
    + 'Orange dashed limits show an approximate 95% individual bridge range. '
    + '<b>Research estimate, not a postoperative measurement and not an exact implant geometry.</b>';
}
function _cvBuildAnatomicIOLDetails(anatomicIOL, opticalELPMm) {
  var assumed = anatomicIOL && anatomicIOL.render_default_assumption;
  var summary = assumed
    ? 'Optical ELP and anatomical IOL estimate — FineVision default'
    : 'Optical ELP and anatomical IOL estimate';
  return '<details data-anatomic-iol-disclosure="true" style="margin-top:6px;border:1px solid #bae6fd;border-radius:5px;background:#f0f9ff;">'
    + '<summary style="cursor:pointer;padding:6px 9px;color:#0f3460;font-weight:650;">'
    + summary + '</summary>'
    + '<div style="padding:0 9px 8px 9px;line-height:1.45;">'
    + _cvBuildAnatomicIOLDisclosure(anatomicIOL, opticalELPMm) + '</div></details>';
}
function _cvBiometricLensTiltDeg() {
  var lensTilt = _cvNumFromEl('cfgPhysBioLensTilt', NaN);
  if (Number.isFinite(lensTilt)) return lensTilt;
  var chordAlphaMm = _cvNumFromEl('cfgPhysBioChordAlpha', 0.45);
  var rCorneaMm = Math.max(1, _cvNumFromEl('cfgPhysBioRcornea', 7.8));
  var acdMm = _cvNumFromEl('cfgPhysBioACD', NaN);
  var denom = (Number.isFinite(acdMm) && acdMm > 0 && acdMm < rCorneaMm - 0.25)
    ? (rCorneaMm - acdMm) : rCorneaMm;
  return Math.atan(Math.abs(chordAlphaMm) / denom) * 180 / Math.PI;
}
function _cvWithFiniteOverride(target, key, value) {
  if (Number.isFinite(value)) target[key] = value;
}
function _cvClearTopographerTiltOnManualPose(pose) {
  // Manual/population/biometric render poses may inherit a Pentacam object for
  // context. Never let inherited ringTilt/κ override the active UI tilt.
  if (!pose) return pose;
  pose.ring_tilt = null;
  pose.ringTilt = null;
  pose.ringTiltAlpha_deg = null;
  pose.ringTiltAxis_deg = null;
  pose.ringTiltNormal_eye = null;
  pose.ringTiltNormalEye = null;
  pose.ringTiltGradient_eye = null;
  return pose;
}
function _cvFinalizeUiPoseForRender(pose, mode) {
  if (!pose) return pose;
  mode = mode || pose.renderPoseMode || 'ui';
  // A non-Pentacam mode is an explicit UI pose. Do not let stale Pentacam
  // limbus/ring/κ fields silently override Tilt H/V or Dec X/Y in the scene.
  pose.ring_tilt = null;
  pose.ringTilt = null;
  pose.ringTiltNormal_eye = null;
  pose.ringTiltNormalEye = null;
  pose.limbusRingNormal_eye = null;
  pose.ringTiltAlpha_deg = null;
  pose.ringTiltAxis_deg = null;
  pose.ringTiltGradient_eye = null;
  pose.kappa_deg = null;
  pose.kappa_axis_deg = null;
  pose.chord_mm = null;
  pose.pupilOffset_eye_mm = null;
  pose.pupilOffset_grid_mm = null;
  pose.cornealCrossing_eye_mm = null;
  pose.cornealCrossing_grid_mm = null;
  var tx = Number(pose.temporalDecMm);
  var dy = Number(pose.decYmm);
  if (Number.isFinite(tx) || Number.isFinite(dy)) {
    tx = Number.isFinite(tx) ? tx : 0;
    dy = Number.isFinite(dy) ? dy : 0;
    pose.limbusCenter_eye_mm = { x: tx, y: dy, source: mode + '_ui_pose' };
    pose.limbusOffsetChord_mm = Math.hypot(tx, dy);
    var ax = Math.atan2(dy, tx) * 180 / Math.PI;
    if (ax < 0) ax += 360;
    pose.limbusOffsetAxis_deg = ax;
  }
  pose.tiltSource = pose.tiltSource || (mode + '_ui_pose');
  return pose;
}
function _cvResolveRenderPose() {
  try {
    var en = document.getElementById('cfgPhysPoseEnable');
    if (en && en.checked === false) return null;
  } catch (_) {}
  var base = null;
  try {
    if (typeof getPentacamPoseFromStore === 'function') {
      var p = getPentacamPoseFromStore();
      if (p && p.ok === true) base = p;
    }
  } catch (_) {}
  var side = _cvEyeSideCanonical(base && base.eyeSide) || _cvLoadedEyeSideFallback();
  var mode = _cvActivePoseMode();
  if (mode === 'pentacam' || mode === 'patient' || mode === 'patient-specific') {
    if (base) {
      base.renderPoseMode = 'pentacam';
      return base;
    }
    return null;
  }
  var pose = Object.assign({}, base || {});
  pose.ok = true;
  pose.eyeSide = side;
  pose.ELP_mm = _cvEstimateELPmmForRender(base);
  pose.elpSource = (base && base.elpSource) || 'UI / fallback';
  pose.renderPoseMode = mode;
  if (mode === 'custom') {
    pose.temporalTiltDeg = _cvNumFromEl('cfgPhysCustTiltH', 0);
    pose.verticalTiltDeg = _cvNumFromEl('cfgPhysCustTiltV', 0);
    pose.temporalDecMm   = _cvNumFromEl('cfgPhysCustDecX', 0);
    pose.decYmm          = _cvNumFromEl('cfgPhysCustDecY', 0);
    pose.positionSource  = 'custom free entry';
    pose.tiltSource      = 'custom free entry';
    return _cvFinalizeUiPoseForRender(pose, 'custom');
  }
  if (mode === 'population') {
    pose.temporalTiltDeg = _cvNumFromEl('cfgPhysAlphaDeg', 5.0);
    pose.verticalTiltDeg = 0;
    pose.temporalDecMm   = _cvNumFromEl('cfgPhysTemporalDecMm', 0.25);
    pose.decYmm          = 0;
    pose.positionSource  = 'population';
    pose.tiltSource      = 'population';
    return _cvFinalizeUiPoseForRender(pose, 'population');
  }
  if (mode === 'biometric') {
    pose.temporalTiltDeg = _cvBiometricLensTiltDeg();
    pose.verticalTiltDeg = 0;
    pose.temporalDecMm   = _cvNumFromEl('cfgPhysBioChordMu', 0.25) - _cvNumFromEl('cfgPhysBioPupilDecMm', 0);
    pose.decYmm          = 0;
    pose.positionSource  = 'biometric';
    pose.tiltSource      = 'biometric';
    return _cvFinalizeUiPoseForRender(pose, 'biometric');
  }
  if (base) {
    base.renderPoseMode = 'pentacam';
    return base;
  }
  return null;
}
/**
 * Build the Zernike analysis toolbar DOM element for cornea maps.
 * @param {HTMLElement} container - parent to append to
 * @returns {void}
 */
function _buildCMZernikeToolbar(container) {
  var zernikeSection = document.createElement('div');
  zernikeSection.style.backgroundColor = '#f8f9fa';
  zernikeSection.style.border = '1px solid #e4e7ec';
  zernikeSection.style.borderRadius = '8px';
  zernikeSection.style.padding = '14px';
  zernikeSection.style.marginBottom = '16px';

  var zernikeTitle = document.createElement('h3');
  zernikeTitle.textContent = 'Total corneal wavefront \u2014 Zernike coefficients';
  zernikeTitle.style.marginTop = '0';
  zernikeTitle.style.marginBottom = '12px';
  zernikeTitle.style.fontSize = '1.05em';
  zernikeTitle.style.fontWeight = '700';
  zernikeTitle.style.color = '#0f3460';
  zernikeSection.appendChild(zernikeTitle);

  // R113 \u2014 clarify the convention: fit on total corneal OPD/OPL at the
  // corneal plane, NOT propagated to the IOL plane, NOT with any IOL phase.
  var zernikeHint = document.createElement('div');
  zernikeHint.textContent = 'Fits corneal Zernike coefficients before IOL OPD. Default uses a clinical refractive wavefront reference sphere; legacy flat-plane raytrace is kept only for audit.';
  zernikeHint.style.cssText = 'font-size:0.82em;color:#64748b;margin:-6px 0 12px 0;line-height:1.35;';
  zernikeSection.appendChild(zernikeHint);

  var zerkToolbar = document.createElement('div');
  zerkToolbar.style.display = 'flex';
  zerkToolbar.style.gap = '12px';
  zerkToolbar.style.alignItems = 'center';
  zerkToolbar.style.flexWrap = 'wrap';
  zerkToolbar.style.marginBottom = '12px';

  var diamLabel = document.createElement('label');
  diamLabel.textContent = 'Corneal-plane diameter:';
  diamLabel.style.fontSize = '0.9em';
  diamLabel.style.fontWeight = '500';
  diamLabel.style.color = '#333';

  var diamSelect = document.createElement('select');
  diamSelect.id = 'zernikeDiameter';
  diamSelect.style.padding = '6px 10px';
  diamSelect.style.borderRadius = '4px';
  diamSelect.style.border = '1px solid #ccc';
  diamSelect.style.fontSize = '0.9em';
  diamSelect.style.backgroundColor = '#fff';
  [3, 4, 5, 6, 7, 8].forEach(function(d) {
    var opt = document.createElement('option');
    opt.value = d;
    opt.textContent = d + ' mm';
    if (d === 6) opt.selected = true;
    diamSelect.appendChild(opt);
  });

  // R113 — max Zernike order selector (default n ≤ 10).
  var orderLabel = document.createElement('label');
  orderLabel.textContent = 'Max Zernike order:';
  orderLabel.style.fontSize = '0.9em';
  orderLabel.style.fontWeight = '500';
  orderLabel.style.color = '#333';

  var orderSelect = document.createElement('select');
  orderSelect.id = 'zernikeMaxOrder';
  orderSelect.style.padding = '6px 10px';
  orderSelect.style.borderRadius = '4px';
  orderSelect.style.border = '1px solid #ccc';
  orderSelect.style.fontSize = '0.9em';
  orderSelect.style.backgroundColor = '#fff';
  // R116b — default reduced to n ≤ 6. The clinically informative HOA range
  // is mostly contained in orders 3-6 (coma, trefoil, primary SA, secondary
  // astig, quadrafoil, secondary coma/trefoil, pentafoil, secondary SA,
  // tertiary astig, secondary quadrafoil, hexafoil). Going higher tends to
  // amplify discretisation noise on real cornea grids without adding much
  // clinical signal. Users can still go up to n ≤ 10 when needed.
  [4, 5, 6, 7, 8, 9, 10].forEach(function(n) {
    var opt = document.createElement('option');
    opt.value = n;
    opt.textContent = 'n ≤ ' + n;
    if (n === 6) opt.selected = true;
    orderSelect.appendChild(opt);
  });


  // R115 — choose the wavefront object to fit. Default is the clinically
  // comparable emergent corneal wavefront referenced to a paraxial-focus
  // sphere. The legacy full raytrace-to-plane mode is retained for propagation
  // audits but should not be compared to the usual +0.20…+0.30 µm clinical SA.
  var modelLabel = document.createElement('label');
  modelLabel.textContent = 'Wavefront model:';
  modelLabel.style.fontSize = '0.9em';
  modelLabel.style.fontWeight = '500';
  modelLabel.style.color = '#333';

  var modelSelect = document.createElement('select');
  modelSelect.id = 'zernikeWavefrontModel';
  modelSelect.style.padding = '6px 10px';
  modelSelect.style.borderRadius = '4px';
  modelSelect.style.border = '1px solid #ccc';
  modelSelect.style.fontSize = '0.9em';
  modelSelect.style.backgroundColor = '#fff';
  [
    { value: 'raytrace-wavefront', label: 'Clinical refractive wavefront' },
    { value: 'phase-screen',       label: 'Phase-screen height OPD' },
    { value: 'raytrace',           label: 'Raytrace to flat plane (audit)' }
  ].forEach(function(o) {
    var opt = document.createElement('option');
    opt.value = o.value;
    opt.textContent = o.label;
    if (o.value === 'raytrace-wavefront') opt.selected = true;
    modelSelect.appendChild(opt);
  });

  var btnCompute = document.createElement('button');
  btnCompute.id = 'zernikeComputeBtn';
  btnCompute.style.padding = '0';
  btnCompute.style.width = '48px';
  btnCompute.style.height = '48px';
  btnCompute.style.border = 'none';
  btnCompute.style.borderRadius = '6px';
  btnCompute.style.backgroundColor = '#fff';
  btnCompute.style.cursor = 'pointer';
  btnCompute.style.display = 'flex';
  btnCompute.style.alignItems = 'center';
  btnCompute.style.justifyContent = 'center';
  btnCompute.style.transition = 'all 0.2s';
  btnCompute.style.boxShadow = '0 1px 3px rgba(0,0,0,0.1)';
  btnCompute.title = 'Compute total corneal wavefront Zernike coefficients';

  var svgBtn = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svgBtn.setAttribute('width', '48');
  svgBtn.setAttribute('height', '48');
  svgBtn.setAttribute('viewBox', '0 0 100 100');
  svgBtn.setAttribute('style', 'pointer-events: none;');

  var _mkC = function(r, sw, cls) {
    var c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    c.setAttribute('cx', '50'); c.setAttribute('cy', '50');
    c.setAttribute('r', r); c.setAttribute('fill', 'none');
    c.setAttribute('stroke', '#0f3460'); c.setAttribute('stroke-width', sw);
    c.setAttribute('class', cls);
    return c;
  };
  svgBtn.appendChild(_mkC('46', '0.8', 'aiol-ring5'));
  svgBtn.appendChild(_mkC('40', '0.8', 'aiol-ring4'));
  svgBtn.appendChild(_mkC('34', '1', 'aiol-ring3'));
  svgBtn.appendChild(_mkC('28', '1.2', 'aiol-ring2'));
  svgBtn.appendChild(_mkC('22', '1.5', 'aiol-ring1'));
  svgBtn.appendChild(_mkC('15.5', '5', 'aiol-main'));

  var coreC = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  coreC.setAttribute('cx', '50'); coreC.setAttribute('cy', '50');
  coreC.setAttribute('r', '7.2'); coreC.setAttribute('fill', 'none');
  coreC.setAttribute('stroke', '#7F95D1'); coreC.setAttribute('stroke-width', '3.5');
  coreC.setAttribute('class', 'aiol-core');
  svgBtn.appendChild(coreC);
  btnCompute.appendChild(svgBtn);

  // R116 — explicit caption next to the AIOL-ring SVG button so users
  // don't have to guess what the concentric circles do.
  var computeCaption = document.createElement('span');
  computeCaption.textContent = 'Compute Zernike coefficients';
  computeCaption.style.cssText = 'font-size:0.9em;font-weight:600;color:#0f3460;margin-left:6px;cursor:pointer;user-select:none;';
  computeCaption.addEventListener('click', function() { btnCompute.click(); });

  zerkToolbar.appendChild(diamLabel);
  zerkToolbar.appendChild(diamSelect);
  zerkToolbar.appendChild(orderLabel);
  zerkToolbar.appendChild(orderSelect);
  zerkToolbar.appendChild(modelLabel);
  zerkToolbar.appendChild(modelSelect);
  zerkToolbar.appendChild(btnCompute);
  zerkToolbar.appendChild(computeCaption);

  // R5.6 — Export Cornea for Zemax (Grid Sag of anterior surface + optional
  // OSA Zernike + README). Operates on APP.appState.pentacam.elevation.front.
  // Pushed to the right by margin-left:auto so it sits opposite the Compute btn.
  var btnZemax = document.createElement('button');
  btnZemax.id = 'btnCorneaExportZemax';
  btnZemax.type = 'button';
  btnZemax.title = 'Export the anterior cornea as a Zemax Grid Sag bundle '
                 + '(ZIP : cornea_anterior_grid_sag.dat + Zernike + README) — '
                 + 'for cross-validation with Zemax OpticStudio (Arizona Eye Model).';
  btnZemax.textContent = '⤓ Cornea → Zemax';
  btnZemax.style.cssText = 'margin-left:auto;padding:8px 14px;background:#0f3460;'
                         + 'color:#fff;border:none;border-radius:5px;font-size:0.85em;'
                         + 'font-weight:600;cursor:pointer;';
  btnZemax.addEventListener('click', function () {
    try {
      if (typeof exportCorneaForZemax === 'function') {
        exportCorneaForZemax();
      } else if (window.io && window.io.zemaxExport
              && typeof window.io.zemaxExport.exportCorneaForZemax === 'function') {
        window.io.zemaxExport.exportCorneaForZemax();
      } else {
        alert('Cornea Zemax export module not loaded.');
      }
    } catch (e) {
      console.error('[Cornea Zemax export] failed:', e);
      alert('Cornea Zemax export failed: ' + (e && e.message ? e.message : e));
    }
  });
  zerkToolbar.appendChild(btnZemax);

  zernikeSection.appendChild(zerkToolbar);

  var zernikeResultsDiv = document.createElement('div');
  zernikeResultsDiv.id = 'zernikeResultsDiv';
  zernikeResultsDiv.style.overflowX = 'auto';
  zernikeSection.appendChild(zernikeResultsDiv);

  container.appendChild(zernikeSection);

  btnCompute.addEventListener('click', async function() {
    var diam = parseFloat(diamSelect.value);
    var maxOrder = parseInt(orderSelect.value || '10', 10);
    btnCompute.disabled = true;
    btnCompute.classList.add('running');
    try {
      // R113 — primary path uses the new total corneal wavefront Zernike
      // module, which fits on the reconstructed OPD/OPL at the corneal plane
      // (no IOL phase, no propagation). Fallback to legacy decomposition
      // when the new module isn't loaded (older bundles).
      var result;
      if (typeof computeTotalCornealWavefrontZernike === 'function') {
        result = computeTotalCornealWavefrontZernike({
          diameterMm: diam,
          maxOrder: maxOrder,
          corneaModel: modelSelect.value
        });
        if (!result || result.error || result.ok === false) {
          zernikeResultsDiv.innerHTML = '<p style="color:#b91c1c;font-weight:600;">' + ((result && result.error) || 'Zernike fit failed') + '</p>';
        } else {
          displayTotalCornealWavefrontZernikeResults(zernikeResultsDiv, result);
        }
      } else if (typeof computeZernikeDecomposition === 'function') {
        result = computeZernikeDecomposition(diam);
        if (result.error) zernikeResultsDiv.innerHTML = '<p style="color:red;font-weight:500;">' + result.error + '</p>';
        else displayZernikeResults(zernikeResultsDiv, result);
      } else {
        zernikeResultsDiv.innerHTML = '<p style="color:#b91c1c;font-weight:600;">No corneal Zernike computation module is loaded.</p>';
      }
    } catch (e) {
      zernikeResultsDiv.innerHTML = '<p style="color:red;font-weight:500;">Error: ' + (e && e.message ? e.message : e) + '</p>';
    } finally {
      btnCompute.disabled = false;
      btnCompute.classList.remove('running');
    }
  });
}

/**
 * Return cornea-map colorscale definitions.
 * @returns {object} { ELEV, CUR, PACHY, JET }
 */
function _getCMColorscales() {
  return {
    ELEV: [
      [0.000,'rgb(128,0,128)'],[0.083,'rgb(89,0,204)'],[0.167,'rgb(13,0,230)'],
      [0.250,'rgb(0,77,255)'],[0.333,'rgb(0,191,255)'],[0.417,'rgb(0,255,230)'],
      [0.500,'rgb(26,230,0)'],[0.583,'rgb(255,255,0)'],[0.667,'rgb(255,204,0)'],
      [0.750,'rgb(255,115,0)'],[0.833,'rgb(230,26,0)'],[0.917,'rgb(179,0,0)'],
      [1.000,'rgb(115,0,26)']
    ],
    CUR: [
      [0.000,'rgb(217,0,217)'],[0.050,'rgb(166,0,230)'],[0.100,'rgb(115,0,204)'],
      [0.150,'rgb(51,0,179)'],[0.200,'rgb(0,0,153)'],[0.225,'rgb(0,38,204)'],
      [0.275,'rgb(0,89,242)'],[0.325,'rgb(0,140,255)'],[0.375,'rgb(0,204,255)'],
      [0.400,'rgb(0,255,255)'],[0.425,'rgb(0,255,204)'],[0.450,'rgb(51,255,128)'],
      [0.475,'rgb(128,255,51)'],[0.500,'rgb(179,255,0)'],[0.525,'rgb(255,255,0)'],
      [0.550,'rgb(255,230,0)'],[0.575,'rgb(255,179,0)'],[0.600,'rgb(255,115,0)'],
      [0.650,'rgb(255,51,0)'],[0.700,'rgb(230,0,0)'],[0.800,'rgb(166,0,0)'],
      [0.900,'rgb(115,0,0)'],[1.000,'rgb(77,0,0)']
    ],
    PACHY: [
      [0.000,'rgb(230,26,26)'],[0.067,'rgb(255,89,0)'],[0.133,'rgb(255,153,0)'],
      [0.200,'rgb(255,230,0)'],[0.267,'rgb(204,255,0)'],[0.333,'rgb(89,255,26)'],
      [0.400,'rgb(0,230,115)'],[0.467,'rgb(0,255,217)'],[0.533,'rgb(0,217,255)'],
      [0.600,'rgb(0,140,255)'],[0.667,'rgb(0,51,242)'],[0.733,'rgb(0,0,191)'],
      [0.800,'rgb(26,0,153)'],[0.867,'rgb(89,0,166)'],[0.933,'rgb(140,0,191)'],
      [1.000,'rgb(191,0,217)']
    ],
    JET: [[0,'rgb(0,0,131)'],[0.125,'rgb(0,60,170)'],[0.25,'rgb(5,255,255)'],
      [0.375,'rgb(0,255,0)'],[0.5,'rgb(128,255,0)'],[0.625,'rgb(255,255,0)'],
      [0.75,'rgb(255,170,0)'],[0.875,'rgb(255,60,0)'],[1,'rgb(128,0,0)']]
  };
}

/**
 * Plot elevation vs BFS maps section.
 * @param {HTMLElement} container
 * @param {object} store - pentacamStore
 * @param {object} pentacamData
 * @param {object} front - pentacamData.front
 * @param {object} elevOpts
 * @param {object} helpers - { addSection, makeMapDiv, plotHeatmap }
 * @returns {{ frontResid: Float64Array|null, backResid: Float64Array|null }}
 */
function _plotCMElevation(container, store, pentacamData, front, elevOpts, helpers) {
  var frontResid = null, backResid = null;
  var backRel = pentacamData.backRelFront;

  if (store && store.elevationBFS) {
    var bfs = store.elevationBFS;
    var bfsDiam = bfs.zoneMm || bfs.coverageMm || '?';
    var row = helpers.addSection((T('corneaElevationTitle') || 'Corneal Elevation Maps') +
      ' (BFS ' + bfsDiam + 'mm \u2014 R_ant=' + (bfs.radiusFront ? bfs.radiusFront.toFixed(2) : '?') + ' mm, R_post=' + (bfs.radiusBack ? bfs.radiusBack.toFixed(2) : '?') + ' mm)');
    frontResid = bfs.frontBFS.z;
    helpers.plotHeatmap(helpers.makeMapDiv(row), bfs.frontBFS.z, bfs.frontBFS.x, bfs.frontBFS.y,
      bfs.frontBFS.nx, bfs.frontBFS.ny,
      T('anteriorElevBFS') || 'Anterior elevation vs BFS (\u00b5m)', '\u00b5m', elevOpts);
    backResid = bfs.backBFS.z;
    helpers.plotHeatmap(helpers.makeMapDiv(row), bfs.backBFS.z, bfs.backBFS.x, bfs.backBFS.y,
      bfs.backBFS.nx, bfs.backBFS.ny,
      T('posteriorElevBFS') || 'Posterior elevation vs BFS (\u00b5m)', '\u00b5m', elevOpts);
  } else {
    var backAbsZ = null;
    if (backRel && backRel.z) {
      backAbsZ = new Float64Array(front.nx * front.ny);
      for (var i = 0; i < front.nx * front.ny; i++) {
        var fv = front.z[i], bv = backRel.z[i];
        backAbsZ[i] = (Number.isFinite(fv) && Number.isFinite(bv)) ? fv + bv : NaN;
      }
    } else if (pentacamData.back && pentacamData.back.z) {
      backAbsZ = pentacamData.back.z;
    }
    var sphereFront = fitBFS(front.x, front.y, front.z, front.nx, front.ny, 4.0);
    var sphereBack = backAbsZ ? fitBFS(front.x, front.y, backAbsZ, front.nx, front.ny, 4.0) : null;
    frontResid = sphereFront ? computeElevVsBFS(front.x, front.y, front.z, front.nx, front.ny, sphereFront) : null;
    backResid = (sphereBack && backAbsZ) ? computeElevVsBFS(front.x, front.y, backAbsZ, front.nx, front.ny, sphereBack) : null;

    var rFront = sphereFront ? sphereFront.radius.toFixed(2) : '?';
    var rBack = sphereBack ? sphereBack.radius.toFixed(2) : '?';
    var row2 = helpers.addSection((T('corneaElevationTitle') || 'Corneal Elevation Maps') +
      ' (BFS computed \u2014 R_ant=' + rFront + ' mm, R_post=' + rBack + ' mm)');
    if (frontResid)
      helpers.plotHeatmap(helpers.makeMapDiv(row2), frontResid, front.x, front.y, front.nx, front.ny,
        T('anteriorElevBFS') || 'Anterior elevation vs BFS (\u00b5m)', '\u00b5m', elevOpts);
    if (backResid)
      helpers.plotHeatmap(helpers.makeMapDiv(row2), backResid, front.x, front.y, front.nx, front.ny,
        T('posteriorElevBFS') || 'Posterior elevation vs BFS (\u00b5m)', '\u00b5m', elevOpts);
  }
  return { frontResid: frontResid, backResid: backResid };
}

/**
 * Plot curvature maps section.
 * @param {object} store - pentacamStore
 * @param {object} curFrontOpts
 * @param {object} curBackOpts
 * @param {object} helpers - { addSection, makeMapDiv, plotHeatmap }
 */
// R226 point 3 (audit DG 2026-06-07) — accept optional pachymetry + pachyOpts
// so the TCRP card and the Pachymetry card share the same horizontal row.
// The clinician's eye now scans `TCRP → Pachymetry` left-to-right instead
// of having to scroll past three separate full-width rows. Calling sites
// that omit the new args keep the legacy behaviour (TCRP only).
function _plotCMCurvature(store, curFrontOpts, curBackOpts, helpers,
                          pachymetryMap, pachyOpts) {
  if (!store || !store.curvature) return;
  var cur = store.curvature;

  var rowSag = helpers.addSection('Curvature \u2014 Sagittal / Axial (D)');
  if (cur.sagFront)
    helpers.plotHeatmap(helpers.makeMapDiv(rowSag), cur.sagFront.z, cur.sagFront.x, cur.sagFront.y,
      cur.sagFront.nx, cur.sagFront.ny, 'Sagittal anterior (D)', 'D', curFrontOpts);
  if (cur.sagBack)
    helpers.plotHeatmap(helpers.makeMapDiv(rowSag), cur.sagBack.z, cur.sagBack.x, cur.sagBack.y,
      cur.sagBack.nx, cur.sagBack.ny, 'Sagittal posterior (D)', 'D', curBackOpts);

  if (cur.tanFront || cur.tanBack) {
    var rowTan = helpers.addSection('Curvature \u2014 Tangential (D)');
    if (cur.tanFront)
      helpers.plotHeatmap(helpers.makeMapDiv(rowTan), cur.tanFront.z, cur.tanFront.x, cur.tanFront.y,
        cur.tanFront.nx, cur.tanFront.ny, 'Tangential anterior (D)', 'D', curFrontOpts);
    if (cur.tanBack)
      helpers.plotHeatmap(helpers.makeMapDiv(rowTan), cur.tanBack.z, cur.tanBack.x, cur.tanBack.y,
        cur.tanBack.nx, cur.tanBack.ny, 'Tangential posterior (D)', 'D', curBackOpts);
  }

  if (cur.tcrp) {
    // R226 point 3 — TCRP and Pachymetry now share the same row. Header
    // wording adjusted only when pachymetry is actually plotted so the
    // legacy single-card section keeps its original label otherwise.
    var _r226HasPachy = !!(pachymetryMap && pachymetryMap.z);
    var rowTCRP = helpers.addSection(_r226HasPachy
      ? 'Total Corneal Refractive Power & Pachymetry'
      : 'Total Corneal Refractive Power (D)');
    helpers.plotHeatmap(helpers.makeMapDiv(rowTCRP), cur.tcrp.z, cur.tcrp.x, cur.tcrp.y,
      cur.tcrp.nx, cur.tcrp.ny, 'TCRP (D)', 'D', curFrontOpts);
    if (_r226HasPachy) {
      helpers.plotHeatmap(helpers.makeMapDiv(rowTCRP),
        pachymetryMap.z, pachymetryMap.x, pachymetryMap.y,
        pachymetryMap.nx, pachymetryMap.ny,
        'Corneal thickness (µm)', 'µm', pachyOpts);
    }
  } else if (pachymetryMap && pachymetryMap.z) {
    // R226 point 3 — fallback : if TCRP is missing (rare) but pachymetry
    // exists, still render the pachymetry card under its own header so it
    // isn't lost in the layout shuffle.
    var rowPacOnly = helpers.addSection('Pachymetry (µm)');
    helpers.plotHeatmap(helpers.makeMapDiv(rowPacOnly),
      pachymetryMap.z, pachymetryMap.x, pachymetryMap.y,
      pachymetryMap.nx, pachymetryMap.ny,
      'Corneal thickness (µm)', 'µm', pachyOpts);
  }
}

function plotCorneaMaps(pentacamData) {
  // R204 (AItoric) — reveal resultsPanel as soon as plotCorneaMaps is invoked
  // so the Cornea tab content is actually visible after loading a cornea.
  // (AIOLsci R116d does the same on its side ; AItoric never had this hook.)
  try {
    var _resPanel = document.getElementById('resultsPanel');
    if (_resPanel && _resPanel.style.display === 'none') {
      _resPanel.style.display = 'block';
    }
  } catch (_) {}
  const container = /** @type {HTMLElement} */ (document.getElementById('corneaContainer'));
  container.innerHTML = '';
  const store = APP.appState.pentacam;
  // R162 — Whenever a measured cornea is plotted (Pentacam, MS39, Anterion,
  // Scansys, OPDScan, demo example...), restore the patient-specific pose
  // inputs + the pose-mode select if they were zeroed/disabled by a previous
  // biconic load.  The restore function is a no-op if no biconic snapshot is
  // present, so it is safe to call on every cornea load.
  try {
    if (store && store.instrument && store.instrument !== 'synthetic'
        && typeof window !== 'undefined'
        && typeof window._restorePhysicalOrientationAfterMeasuredCorneaR162 === 'function') {
      window._restorePhysicalOrientationAfterMeasuredCorneaR162();
    }
  } catch (_) {}
  const mapEyeSide = _cvEyeSideCanonical((pentacamData && pentacamData.eyeSide)
    || (pentacamData && pentacamData.metadata && (pentacamData.metadata.eye || pentacamData.metadata.eyeSide))
    || (store && store.eyeSide) || '');

  if (store && store.wavefront && (store.instrument === 'opdscan' || store.instrument === 'scansys_wf' || store.instrument === 'tracey' || (store.instrument === 'ms39' && !store.elevation))) {
    plotOPDScanCorneaSummary(container);
    return;
  }

  // R227 (audit DG 2026-06-07) — the Zernike toolbar (Total corneal
  // wavefront + Compute Zernike coefficients + ⤓ Cornea→Zemax) has
  // moved to the Wavefront tab so the Cornea tab stays focused on raw
  // topographer maps (axial, tangential, elevation, TCRP, pachymetry).
  // See plotWavefrontTab() below — it is called on the Wavefront tab
  // switch through the tabs.js R223 helper.

  var frameHint = document.createElement('div');
  frameHint.style.cssText = 'font-size:0.78em;color:#64748b;margin:-6px 0 10px 0;line-height:1.35;';
  frameHint.textContent = 'Corneal maps are shown in the raw topographer grid ('
    + _cvRawGridXAxisTitleForSide(mapEyeSide)
    + '). The Anterior Segment tab uses an examiner-facing clinical en-face display (OD: T left/N right; OS: N left/T right).';
  container.appendChild(frameHint);

  // ── Colorscales (delegated) ──
  var _cs = _getCMColorscales();

  const front = pentacamData.front;
  const backRel = pentacamData.backRelFront;

  // Helper: flat Float64Array -> 2D array for Plotly, clipped to circular radius
  function toPlotlyZ(z, x, y, nx, ny, clipR) {
    const out = [];
    for (let iy = 0; iy < ny; iy++) {
      const r = [];
      for (let ix = 0; ix < nx; ix++) {
        const xv = x[ix], yv = y[iy];
        if (clipR && Math.hypot(xv, yv) > clipR) { r.push(null); continue; }
        const v = z[iy * nx + ix];
        r.push(Number.isFinite(v) ? v : null);
      }
      out.push(r);
    }
    return out;
  }

  // Heatmap plotter with configurable colorscale and bounds
  // opts: { colorscale, zmin, zmax, zmid, symmetric }
  function plotHeatmap(divEl, z, x, y, nx, ny, titleText, unit, opts) {
    opts = opts || {};
    const z2d = toPlotlyZ(z, x, y, nx, ny, 5.5);
    const vals = z2d.flat().filter(v => v !== null);
    if (vals.length === 0) { divEl.textContent = 'No data'; return; }
    const vMin = Math.min(...vals), vMax = Math.max(...vals);
    let zmin = opts.zmin, zmax = opts.zmax;
    if (opts.symmetric) {
      const absMax = Math.max(Math.abs(vMin), Math.abs(vMax));
      if (zmin === undefined) zmin = -absMax;
      if (zmax === undefined) zmax = absMax;
    } else {
      if (zmin === undefined) zmin = vMin;
      if (zmax === undefined) zmax = vMax;
    }
    _safePlot(divEl, [{
      type: 'heatmap', x: Array.from(x), y: Array.from(y), z: z2d,
      colorscale: opts.colorscale || _cs.JET,
      zmin, zmax, zmid: opts.zmid,
      hovertemplate: `x=%{x:.2f} mm<br>y=%{y:.2f} mm<br>${unit}=%{z:.1f}<extra></extra>`,
      colorbar: { title: unit }
    }], {
      title: titleText,
      xaxis: { title: (opts.xAxisTitle || _cvRawGridXAxisTitleForSide(mapEyeSide)), scaleanchor: 'y', range: [-6, 6] },
      yaxis: { title: 'mm', range: [-6, 6] },
      height: 450, width: 480, margin: { t: 40, b: 40, l: 50, r: 20 },
    });
  }

  function makeMapDiv(parentRow) {
    const d = document.createElement('div');
    d.style.flex = '1'; d.style.minWidth = '400px';
    parentRow.appendChild(d);
    return d;
  }

  function addSection(titleText) {
    const h = document.createElement('h3');
    h.textContent = titleText;
    h.style.marginTop = '20px';
    container.appendChild(h);
    const row = document.createElement('div');
    row.style.display = 'flex'; row.style.gap = '16px'; row.style.flexWrap = 'wrap';
    container.appendChild(row);
    return row;
  }

  // ── Plotting options ──
  const elevOpts = { colorscale: _cs.ELEV, zmin: -75, zmax: 75, zmid: 0, symmetric: true };
  const curFrontOpts = { colorscale: _cs.CUR, zmin: 30, zmax: 60 };
  const curBackOpts = { colorscale: _cs.CUR };
  const pachyOpts = { colorscale: _cs.PACHY, zmin: 450, zmax: 750 };

  var _helpers = { addSection: addSection, makeMapDiv: makeMapDiv, plotHeatmap: plotHeatmap };

  // ── R118b — Need the elevation residuals (vs BFS) for the 3D scene's
  // surface colouring. Compute them WITHOUT plotting yet, so we can put
  // the 3D scene FIRST in the panel.
  // We re-run the same logic _plotCMElevation uses internally to produce
  // frontResid / backResid (without inserting any DOM).
  var frontResid = null, backResid = null;
  if (store && store.elevationBFS) {
    frontResid = store.elevationBFS.frontBFS.z;
    backResid  = store.elevationBFS.backBFS.z;
  } else {
    var backAbsZ_pre = null;
    if (pentacamData.backRelFront && pentacamData.backRelFront.z) {
      backAbsZ_pre = new Float64Array(front.nx * front.ny);
      for (var ip = 0; ip < front.nx * front.ny; ip++) {
        var fvp = front.z[ip], bvp = pentacamData.backRelFront.z[ip];
        backAbsZ_pre[ip] = (Number.isFinite(fvp) && Number.isFinite(bvp)) ? fvp + bvp : NaN;
      }
    }
    var sphereF = fitBFS(front.x, front.y, front.z, front.nx, front.ny, 4.0);
    var sphereB = backAbsZ_pre ? fitBFS(front.x, front.y, backAbsZ_pre, front.nx, front.ny, 4.0) : null;
    frontResid = sphereF ? computeElevVsBFS(front.x, front.y, front.z, front.nx, front.ny, sphereF) : null;
    backResid  = (sphereB && backAbsZ_pre)
      ? computeElevVsBFS(front.x, front.y, backAbsZ_pre, front.nx, front.ny, sphereB) : null;
  }

  // R120 — the 3D anatomical reconstruction has been moved to its own
  // « Anterior Segment » tab triggered by the user via the « Run anterior
  // segment reconstruction » button in the IOL ORIENTATION block. The
  // Cornea tab now focuses on the diagnostic colour maps only.
  // The pentacamData and residuals computed above are stashed so the
  // Anterior Segment tab can re-use them without re-parsing on click.
  try {
    if (typeof APP !== 'undefined' && APP.appState) {
      APP.appState._lastAnteriorSegmentInputs = {
        pentacamData: pentacamData,
        frontResid: frontResid,
        backResid: backResid,
        ts: Date.now()
      };
    }
  } catch (_) {}

  // R140 / R144 — Déclencher le helper centralisé : si l'Anterior Segment
  // a déjà été rendu une fois, il sera repeint avec la nouvelle cornée.
  try {
    if (typeof refreshAnteriorSegmentTab === 'function') refreshAnteriorSegmentTab();
  } catch (_) {}

  // ── ELEVATION vs BFS (delegated) ──
  _plotCMElevation(container, store, pentacamData, front, elevOpts, _helpers);

  // ── CURVATURE MAPS (delegated) ──
  // R226 point 3 (audit DG 2026-06-07) — pass the pachymetry map +
  // pachyOpts into _plotCMCurvature so the Pachymetry card is rendered
  // on the same row as TCRP, immediately to its right.
  _plotCMCurvature(store, curFrontOpts, curBackOpts, _helpers,
    store && store.pachymetry, pachyOpts);
}

// ============================================================
//  R120 — ANTERIOR SEGMENT TAB
//  Renders the patient-specific 3D anatomical scene together with a
//  clinical narrative caption, triggered by the « Run anterior segment
//  reconstruction » button placed in the IOL ORIENTATION block.
// ============================================================

// Build a clinical narrative caption that mirrors the read-only block
// of the IOL ORIENTATION panel, but adapts to the actual values
// (topographer / OCT / biometry / manual entries).
function _buildAnteriorSegmentCaption(pose) {
  // R120b — neutral grey container, no violet, with navy accent (#0f3460)
  // matching the rest of the « Run toric analysis » UI family.
  if (!pose) {
    return '<div style="background:#f8fafc;border:1px solid #e2e8f0;border-left:3px solid #64748b;'
         + 'border-radius:4px;padding:12px 16px;font-size:0.9em;color:#475569;line-height:1.5;'
         + 'max-width:1100px;margin:0 auto 18px auto;">'
         + '<strong style="color:#0f172a;">No patient-specific orientation available.</strong> '
         + 'Load a Pentacam exam (or fill the Custom pose) to drive the 3D reconstruction.</div>';
  }
  var eyeSideRaw = pose.eyeSide || '';
  var eyeSide = _cvEyeSideCanonical(eyeSideRaw);
  var sideName = (eyeSide === 'OS') ? 'Left eye'
               : (eyeSide === 'OD') ? 'Right eye' : 'Eye';
  var sideAbbr = eyeSide || (eyeSideRaw || '?');

  function fmt(v, d) {
    return Number.isFinite(v) ? Math.abs(v).toFixed(d == null ? 2 : d) : '—';
  }
  // All pose X values displayed in this caption are eye-frame values
  // (+X = temporal for both eyes); do not invert labels for OS here.
  function dirOfX(v) { return v >= 0 ? 'temporal' : 'nasal'; }
  function dirOfY(v) { return v >= 0 ? 'superior' : 'inferior'; }

  var kappa_deg = pose.kappa_deg;
  var kappa_axis = pose.kappa_axis_deg;
  var tilt_h = pose.temporalTiltDeg;
  var tilt_v = pose.verticalTiltDeg;
  var chord_alpha = pose.chord_mm;            // V → P
  var chord_mu = pose.limbusOffsetChord_mm;   // V → L
  var pupilX = (Number.isFinite(chord_alpha) && Number.isFinite(kappa_axis))
    ? chord_alpha * Math.cos(kappa_axis * Math.PI / 180) : null;
  var pupilY = (Number.isFinite(chord_alpha) && Number.isFinite(kappa_axis))
    ? chord_alpha * Math.sin(kappa_axis * Math.PI / 180) : null;
  var limbusX = (pose.limbusCenter_eye_mm && Number.isFinite(pose.limbusCenter_eye_mm.x))
    ? pose.limbusCenter_eye_mm.x : null;
  var limbusY = (pose.limbusCenter_eye_mm && Number.isFinite(pose.limbusCenter_eye_mm.y))
    ? pose.limbusCenter_eye_mm.y : null;
  var captionELPMm = _cvEstimateELPmmForRender(pose);
  var anatomicForCaption = Number.isFinite(captionELPMm)
    ? _cvResolveAnatomicIOLForRender(pose, captionELPMm) : null;

  var html = ''
    + '<div style="background:#f8fafc;border:1px solid #e2e8f0;border-left:4px solid #0f3460;'
    + 'border-radius:6px;padding:14px 18px;font-size:0.92em;color:#334155;line-height:1.65;'
    + 'max-width:1100px;margin:0 auto 18px auto;">'
    + '<div style="font-weight:700;font-size:1.05em;color:#0f3460;margin-bottom:8px;">'
    +   'Patient-specific orientation &mdash; ' + sideName + ' (' + sideAbbr + ')'
    + '</div>'
    + '<p style="margin:0 0 8px 0;color:#475569;">The IOL wavefront is a thin optical phase plane at the predicted <strong>optical ELP</strong>. The translucent cyan implant is a separate <strong>anatomical estimate</strong>, not a measured position or exact manufacturer geometry.</p>'
    + '<p style="margin:0 0 10px 0;padding:8px 10px;border:1px solid #bae6fd;border-radius:5px;background:#f0f9ff;color:#334155;font-size:0.88em;line-height:1.55;">'
    + _cvBuildAnatomicIOLDisclosure(anatomicForCaption, captionELPMm) + '</p>';

  // κ paragraph
  if (Number.isFinite(kappa_deg) && Number.isFinite(kappa_axis)) {
    html += '<p style="margin:0 0 6px 0;">'
      + 'This patient&rsquo;s <strong>angle &kappa;</strong> is <strong>'
      + fmt(kappa_deg, 1) + '&deg;</strong> on the '
      + fmt(kappa_axis, 1) + '&deg; meridian. '
      + 'The simulation tilts the IOL by '
      + '<strong>' + fmt(tilt_h, 1) + '&deg; ' + dirOfX(tilt_h) + '</strong> and '
      + '<strong>' + fmt(tilt_v, 1) + '&deg; ' + dirOfY(tilt_v) + '</strong> '
      + 'relative to the visual axis.</p>';
  }

  // chord α / μ
  if (Number.isFinite(chord_alpha) || Number.isFinite(chord_mu)) {
    html += '<p style="margin:0 0 6px 0;">';
    if (Number.isFinite(chord_alpha)) {
      html += 'The <strong>pupil centre</strong> sits <strong>' + fmt(chord_alpha, 2) + ' mm</strong> '
            + 'from the visual axis (<em>chord &alpha;</em>)';
    }
    if (Number.isFinite(chord_mu)) {
      html += (Number.isFinite(chord_alpha) ? ', and the ' : 'The ')
            + '<strong>limbus centre</strong> &mdash; on which the capsular bag is centred &mdash; '
            + 'sits <strong>' + fmt(chord_mu, 2) + ' mm</strong> from the visual axis (<em>chord &mu;</em>)';
    }
    html += '.</p>';
  }

  // P vs V and L vs V
  if (Number.isFinite(pupilX) && Number.isFinite(pupilY)) {
    html += '<p style="margin:0 0 6px 0;">'
      + 'Pupil centre vs vertex: <strong>' + fmt(pupilX, 2) + ' mm ' + dirOfX(pupilX)
      + '</strong>, ' + fmt(pupilY, 2) + ' mm ' + dirOfY(pupilY) + '.';
    if (Number.isFinite(limbusX) && Number.isFinite(limbusY)) {
      html += ' Limbus centre vs vertex: <strong>' + fmt(limbusX, 2) + ' mm ' + dirOfX(limbusX)
            + '</strong>, ' + fmt(limbusY, 2) + ' mm ' + dirOfY(limbusY) + '.';
    }
    html += '</p>';
  }

  // IOL decentration summary
  if (Number.isFinite(pose.temporalDecMm) && Number.isFinite(pose.decYmm)) {
    html += '<p style="margin:8px 0 0 0;padding-top:8px;border-top:1px dashed #cbd5e1;font-weight:600;color:#0f3460;">'
      + '&rarr; Modelled IOL decentration: <strong>'
      + fmt(pose.temporalDecMm, 2) + ' mm ' + dirOfX(pose.temporalDecMm) + '</strong>, <strong>'
      + fmt(pose.decYmm, 2) + ' mm ' + dirOfY(pose.decYmm) + '</strong>. '
      + 'These values are applied to every simulation that follows.'
      + '</p>';
  }

  // ELP source
  if (Number.isFinite(pose.ELP_mm)) {
    html += '<p style="margin:6px 0 0 0;font-size:0.85em;color:#64748b;font-style:italic;">'
      + 'Optical ELP = ' + fmt(pose.ELP_mm, 2) + ' mm from the anterior corneal vertex ('
      + (pose.elpSource || 'unknown source') + '). '
      + '&kappa; from pupillary axis vs visual axis. OD/OS sign convention applied automatically.'
      + '</p>';
  }

  html += '</div>';
  return html;
}

// ============================================================
//  R142 — Resolve the scalar field painted on the 3D anterior /
//  posterior corneal surfaces. Returns { frontColor, backColor, colorMode }
//  and, for axial/tangential maps, the native normalized curvature maps.
//  The resampled arrays preserve backwards compatibility with existing tests;
//  the native maps let plot3DCorneaIOL sample the same data source used by the
//  2-D Cornea tab when the curvature grid does not match the elevation grid.
// ============================================================
function _resolveAnteriorSurfaceMaps(mode, cached, store) {
  var pData = cached && cached.pentacamData;
  var front = pData && pData.front;
  if (!front) return { frontColor: null, backColor: null, colorMode: 'elevation', diagnostics: { error: 'no front surface' } };

  var nx = front.nx, ny = front.ny;
  var fx = front.x, fy = front.y;

  // Default = elevation (the residuals already match the front grid).
  if (mode !== 'axial' && mode !== 'tangential') {
    return {
      frontColor: cached.frontResid || null,
      backColor:  cached.backResid  || null,
      colorMode:  'elevation',
      diagnostics: { mode: 'elevation', source: 'BFS residuals' }
    };
  }

  // R166 — runtime resolver, not only unit-test resolver.
  // The Cornea tab 2-D maps can work while the Anterior Segment 3-D overlay
  // fails if the 3-D path receives a different store instance, a nested z
  // matrix, numeric strings, a radius grid in cm/m/mm, or a curvature object
  // under an instrument-specific alias.  Normalise all of those before Plotly
  // sees `surfacecolor`.
  function _num(v) {
    if (v == null || v === '') return NaN;
    if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
    if (typeof v === 'string') {
      var n = Number(v.replace(',', '.'));
      return Number.isFinite(n) ? n : NaN;
    }
    var q = Number(v);
    return Number.isFinite(q) ? q : NaN;
  }
  function _fieldStatsFlat(z) {
    if (!z) return { n: 0, min: NaN, max: NaN, median: NaN };
    var vals = [];
    for (var i = 0; i < z.length; i++) {
      var v = _num(z[i]);
      if (Number.isFinite(v)) vals.push(v);
    }
    if (!vals.length) return { n: 0, min: NaN, max: NaN, median: NaN };
    vals.sort(function(a,b){ return a-b; });
    return { n: vals.length, min: vals[0], max: vals[vals.length-1], median: vals[Math.floor(vals.length/2)] };
  }
  function _axisFromMeta(field, n, key) {
    var arr = field && field[key];
    if (arr && arr.length === n) {
      var out = new Float64Array(n);
      for (var i = 0; i < n; i++) out[i] = _num(arr[i]);
      return out;
    }
    var lo = _num(field && (field[key + '0'] != null ? field[key + '0'] : field[key + 'Min']));
    var hi = _num(field && (field[key + '1'] != null ? field[key + '1'] : field[key + 'Max']));
    var d  = _num(field && (field['d' + key.toUpperCase()] != null ? field['d' + key.toUpperCase()] : field['d' + key]));
    if (Number.isFinite(lo) && Number.isFinite(d) && n > 1) {
      var a = new Float64Array(n);
      for (var j = 0; j < n; j++) a[j] = lo + j * d;
      return a;
    }
    if (Number.isFinite(lo) && Number.isFinite(hi) && n > 1) {
      var b = new Float64Array(n);
      for (var k = 0; k < n; k++) b[k] = lo + (hi - lo) * k / (n - 1);
      return b;
    }
    return null;
  }
  function _flattenZ(zRaw, nx0, ny0) {
    if (!zRaw) return null;
    if (Array.isArray(zRaw) && Array.isArray(zRaw[0])) {
      ny0 = ny0 || zRaw.length;
      nx0 = nx0 || (zRaw[0] ? zRaw[0].length : 0);
      var flat2 = new Float64Array(nx0 * ny0);
      for (var iy = 0; iy < ny0; iy++) {
        var row = zRaw[iy] || [];
        for (var ix = 0; ix < nx0; ix++) flat2[iy * nx0 + ix] = _num(row[ix]);
      }
      return { z: flat2, nx: nx0, ny: ny0, note: 'nested z flattened' };
    }
    var len = zRaw.length || 0;
    if (!nx0 || !ny0) {
      var n2 = Math.round(Math.sqrt(len));
      if (n2 * n2 === len) { nx0 = nx0 || n2; ny0 = ny0 || n2; }
    }
    if (!nx0 || !ny0 || nx0 * ny0 !== len) return null;
    var flat = new Float64Array(len);
    for (var i = 0; i < len; i++) flat[i] = _num(zRaw[i]);
    return { z: flat, nx: nx0, ny: ny0, note: (ArrayBuffer.isView(zRaw) ? 'typed flat z' : 'flat z coerced') };
  }
  function _normaliseGridShape(field, label) {
    if (!field) return null;
    var zRaw = field.z || field.Z || field.values || field.data || field.map || null;
    var nx0 = Number.isFinite(+field.nx) ? +field.nx : (Number.isFinite(+field.width) ? +field.width : null);
    var ny0 = Number.isFinite(+field.ny) ? +field.ny : (Number.isFinite(+field.height) ? +field.height : null);
    var fz = _flattenZ(zRaw, nx0, ny0);
    if (!fz) return null;
    nx0 = fz.nx; ny0 = fz.ny;
    var x0 = _axisFromMeta(field, nx0, 'x');
    var y0 = _axisFromMeta(field, ny0, 'y');
    if (!x0 || !y0) return null;
    var z = fz.z;
    var note = [label || 'field', fz.note];
    // Normalise axis orientation so interpolation and same-grid checks behave
    // identically for Pentacam, MS39 and Anterion imports.
    if (x0.length >= 2 && x0[1] < x0[0]) {
      var xr = new Float64Array(nx0);
      for (var xri = 0; xri < nx0; xri++) xr[xri] = x0[nx0 - 1 - xri];
      var zx = new Float64Array(nx0 * ny0);
      for (var yx = 0; yx < ny0; yx++) for (var xx = 0; xx < nx0; xx++) zx[yx * nx0 + xx] = z[yx * nx0 + (nx0 - 1 - xx)];
      x0 = xr; z = zx; note.push('x reversed');
    }
    if (y0.length >= 2 && y0[1] < y0[0]) {
      var yr = new Float64Array(ny0);
      for (var yri = 0; yri < ny0; yri++) yr[yri] = y0[ny0 - 1 - yri];
      var zy = new Float64Array(nx0 * ny0);
      for (var yy = 0; yy < ny0; yy++) zy.set(z.slice((ny0 - 1 - yy) * nx0, (ny0 - yy) * nx0), yy * nx0);
      y0 = yr; z = zy; note.push('y reversed');
    }
    return { x: x0, y: y0, z: z, nx: nx0, ny: ny0, _r166_note: note.join('; ') };
  }
  function _cloneFieldWithZ(field, z, note) {
    if (!field || !z) return null;
    return { x: field.x, y: field.y, z: z, nx: field.nx, ny: field.ny,
             _r166_note: [field._r166_note || '', note || ''].filter(Boolean).join('; ') };
  }
  function _normaliseCurvatureUnits(field, surface) {
    field = _normaliseGridShape(field, surface);
    if (!field || !field.z) return null;
    var st = _fieldStatsFlat(field.z);
    if (!st.n) return field;

    // R166 — decide units from non-zero finite values.  Many real runtime
    // stores keep zero sentinels for pixels outside the measurement disc.  The
    // previous `st.min > 0` guard made one zero enough to block radius→D
    // conversion, which is exactly the uniform violet 3-D failure mode.
    var vals = [];
    for (var vi = 0; vi < field.z.length; vi++) {
      var vv = _num(field.z[vi]);
      if (Number.isFinite(vv) && Math.abs(vv) > 1e-8) vals.push(vv);
    }
    if (!vals.length) return field;
    vals.sort(function(a,b){ return a-b; });
    var medRaw = vals[Math.floor(vals.length / 2)];
    var med = Math.abs(medRaw);
    var nD = 0, nRadiusMm = 0, nRadiusCm = 0, nRadiusM = 0;
    for (var ci = 0; ci < vals.length; ci++) {
      var qv = vals[ci];
      if (surface === 'front') {
        if (qv > 20 && qv < 90) nD++;
      } else {
        if (qv < -2 && qv > -25) nD++;
      }
      if (qv > 1.5 && qv < 20) nRadiusMm++;
      if (qv > 0.15 && qv < 2.0) nRadiusCm++;
      if (qv > 0.0015 && qv < 0.020) nRadiusM++;
    }
    var alreadyD = nD / vals.length >= 0.20 || ((surface === 'front')
      ? (medRaw > 20 && medRaw < 90)
      : (medRaw < -2 && medRaw > -25));

    function _sanitizeD(note) {
      var zClean = new Float64Array(field.z.length);
      var changed = false;
      for (var si = 0; si < field.z.length; si++) {
        var sv = _num(field.z[si]);
        if (Number.isFinite(sv) && Math.abs(sv) > 1e-8) zClean[si] = sv;
        else { zClean[si] = NaN; changed = true; }
      }
      return changed ? _cloneFieldWithZ(field, zClean, note) : _cloneFieldWithZ(field, field.z, note);
    }

    if (alreadyD) return _sanitizeD('diopters; zero/blank sentinels sanitized');

    var radiusScale = null;
    if (nRadiusMm / vals.length >= 0.20 || (med > 1.5 && med < 20)) radiusScale = 1;       // mm
    else if (nRadiusCm / vals.length >= 0.20 || (med > 0.15 && med < 2.0)) radiusScale = 10; // cm → mm
    else if (nRadiusM / vals.length >= 0.20 || (med > 0.0015 && med < 0.020)) radiusScale = 1000; // m → mm

    if (radiusScale) {
      var deltaN = surface === 'back' ? -0.04 : 0.3375;
      var zD = new Float64Array(field.z.length);
      for (var i = 0; i < field.z.length; i++) {
        var r = _num(field.z[i]) * radiusScale;
        zD[i] = (Number.isFinite(r) && Math.abs(r) > 1e-8) ? (deltaN * 1000) / r : NaN;
      }
      return _cloneFieldWithZ(field, zD, 'radius×' + radiusScale + 'mm → diopters; zero/blank sentinels sanitized');
    }

    // Posterior maps are sometimes exported as a positive magnitude in D.
    // The 2-D UI may still show a reasonable scale dynamically, but the 3-D
    // fixed posterior scale expects negative posterior power.
    if (surface === 'back' && medRaw > 2 && medRaw < 25) {
      var zNeg = new Float64Array(field.z.length);
      for (var j = 0; j < field.z.length; j++) {
        var q = _num(field.z[j]);
        zNeg[j] = (Number.isFinite(q) && Math.abs(q) > 1e-8) ? -Math.abs(q) : NaN;
      }
      return _cloneFieldWithZ(field, zNeg, 'positive posterior D magnitude → negative D; zero/blank sentinels sanitized');
    }
    return _sanitizeD('unclassified numeric curvature; passed through with zero/blank sentinels sanitized');
  }

  function _pick(obj, keys) {
    if (!obj) return null;
    for (var i = 0; i < keys.length; i++) if (obj[keys[i]]) return obj[keys[i]];
    return null;
  }
  function _curvatureCandidates() {
    var out = [];
    function add(c, name) { if (c && out.indexOf(c) < 0) { c._r166_source_name = name; out.push(c); } }
    add(store && store.curvature, 'store.curvature');
    add(store && store.elevation && store.elevation.curvature, 'store.elevation.curvature');
    add(pData && pData.curvature, 'pentacamData.curvature');
    add(cached && cached.curvature, 'cached.curvature');
    try { add(APP && APP.appState && APP.appState.pentacam && APP.appState.pentacam.curvature, 'APP.appState.pentacam.curvature'); } catch (_) {}
    try { add(window && window.appState && window.appState.pentacam && window.appState.pentacam.curvature, 'window.appState.pentacam.curvature'); } catch (_) {}
    try { add(window && window.pentacamStore && window.pentacamStore.curvature, 'window.pentacamStore.curvature'); } catch (_) {}
    return out;
  }
  var frontKeys = mode === 'axial'
    ? ['sagFront','axialFront','frontAxial','sagittalFront','anteriorAxial','antAxial','frontSag']
    : ['tanFront','tangentialFront','frontTangential','anteriorTangential','antTangential','frontTan'];
  var backKeys = mode === 'axial'
    ? ['sagBack','axialBack','backAxial','sagittalBack','posteriorAxial','postAxial','backSag']
    : ['tanBack','tangentialBack','backTangential','posteriorTangential','postTangential','backTan'];
  var srcFront = null, srcBack = null, curSource = null;
  var cands = _curvatureCandidates();
  for (var ci = 0; ci < cands.length; ci++) {
    srcFront = srcFront || _pick(cands[ci], frontKeys);
    srcBack  = srcBack  || _pick(cands[ci], backKeys);
    if (srcFront || srcBack) { curSource = cands[ci]._r166_source_name || ('candidate#' + ci); break; }
  }

  srcFront = _normaliseCurvatureUnits(srcFront, 'front');
  srcBack  = _normaliseCurvatureUnits(srcBack,  'back');

  function _nearestFinite(field, ix0, iy0, maxRadiusPx) {
    if (!field || !field.z || !field.nx || !field.ny) return NaN;
    var sn = field.nx, sm = field.ny;
    ix0 = Math.max(0, Math.min(sn - 1, Math.round(ix0)));
    iy0 = Math.max(0, Math.min(sm - 1, Math.round(iy0)));
    for (var rr = 0; rr <= maxRadiusPx; rr++) {
      for (var dy0 = -rr; dy0 <= rr; dy0++) {
        for (var dx0 = -rr; dx0 <= rr; dx0++) {
          if (Math.max(Math.abs(dx0), Math.abs(dy0)) !== rr) continue;
          var ix = ix0 + dx0, iy = iy0 + dy0;
          if (ix < 0 || iy < 0 || ix >= sn || iy >= sm) continue;
          var v = _num(field.z[iy * sn + ix]);
          if (Number.isFinite(v)) return v;
        }
      }
    }
    return NaN;
  }
  function _sample(field, xq, yq) {
    if (!field || !field.z || !field.x || !field.y) return NaN;
    var sx = field.x, sy = field.y, sn = field.nx, sm = field.ny;
    var x0 = sx[0], y0 = sy[0];
    var dx = (sx[sn - 1] - x0) / (sn - 1);
    var dy = (sy[sm - 1] - y0) / (sm - 1);
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || dx === 0 || dy === 0) return NaN;
    var fxq = (xq - x0) / dx, fyq = (yq - y0) / dy;
    var ix = Math.floor(fxq), iy = Math.floor(fyq);
    if (ix < 0 || iy < 0 || ix >= sn - 1 || iy >= sm - 1) return _nearestFinite(field, fxq, fyq, 8);
    var tx = fxq - ix, ty = fyq - iy;
    var k = iy * sn + ix;
    var v00 = _num(field.z[k]), v10 = _num(field.z[k + 1]);
    var v01 = _num(field.z[k + sn]), v11 = _num(field.z[k + sn + 1]);
    var w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty);
    var w01 = (1 - tx) * ty,       w11 = tx * ty;
    var sum = 0, wsum = 0;
    if (Number.isFinite(v00)) { sum += w00 * v00; wsum += w00; }
    if (Number.isFinite(v10)) { sum += w10 * v10; wsum += w10; }
    if (Number.isFinite(v01)) { sum += w01 * v01; wsum += w01; }
    if (Number.isFinite(v11)) { sum += w11 * v11; wsum += w11; }
    if (wsum > 0) return sum / wsum;
    return _nearestFinite(field, fxq, fyq, 6);
  }
  function _sameGrid(src) {
    if (!src || src.nx !== nx || src.ny !== ny) return false;
    var eps = 1e-4;
    return Math.abs(src.x[0] - fx[0]) < eps
        && Math.abs(src.y[0] - fy[0]) < eps
        && Math.abs(src.x[src.nx - 1] - fx[nx - 1]) < eps
        && Math.abs(src.y[src.ny - 1] - fy[ny - 1]) < eps;
  }
  function _resample(src) {
    if (!src) return null;
    var out = new Float64Array(nx * ny);
    if (_sameGrid(src)) {
      for (var k = 0; k < nx * ny; k++) out[k] = _num(src.z[k]);
      return out;
    }
    for (var iy = 0; iy < ny; iy++) for (var ix = 0; ix < nx; ix++) out[iy * nx + ix] = _sample(src, fx[ix], fy[iy]);
    return out;
  }
  function _stats(a) {
    if (!a) return null;
    var mn = Infinity, mx = -Infinity, n = 0;
    for (var i = 0; i < a.length; i++) {
      var v = _num(a[i]);
      if (Number.isFinite(v)) { if (v < mn) mn = v; if (v > mx) mx = v; n++; }
    }
    return { n: n, min: Number.isFinite(mn) ? mn : null, max: Number.isFinite(mx) ? mx : null,
             median: (function(){ var vals=[]; for (var j=0;j<a.length;j++){ var q=_num(a[j]); if(Number.isFinite(q)) vals.push(q); } vals.sort(function(x,y){return x-y;}); return vals.length?vals[Math.floor(vals.length/2)]:null; })() };
  }

  function _surfaceColorMapDescriptor(src, surfaceLabel) {
    if (!src || !src.z || !src.nx || !src.ny) return null;
    return {
      __aiolsciSurfaceColorMap: true,
      version: 'R176',
      mode: mode,
      surface: surfaceLabel,
      source: curSource || null,
      x: src.x || null,
      y: src.y || null,
      z: src.z,
      nx: src.nx,
      ny: src.ny,
      note: src._r166_note || null,
      stats: _fieldStatsFlat(src.z)
    };
  }

  var fc = _resample(srcFront);
  var bc = _resample(srcBack);
  var frontColorMap = _surfaceColorMapDescriptor(srcFront, 'front');
  var backColorMap  = _surfaceColorMapDescriptor(srcBack,  'back');
  var diag = {
    version: 'R176', mode: mode, source: curSource,
    sameGridFront: srcFront ? _sameGrid(srcFront) : null,
    sameGridBack:  srcBack  ? _sameGrid(srcBack)  : null,
    front: _stats(fc), back: _stats(bc),
    sourceFront: srcFront ? _fieldStatsFlat(srcFront.z) : null,
    sourceBack:  srcBack  ? _fieldStatsFlat(srcBack.z)  : null,
    sourceFrontNote: srcFront && srcFront._r166_note || null,
    sourceBackNote:  srcBack  && srcBack._r166_note  || null,
    frontNativeMap: frontColorMap ? { nx: frontColorMap.nx, ny: frontColorMap.ny, note: frontColorMap.note, stats: frontColorMap.stats } : null,
    backNativeMap:  backColorMap  ? { nx: backColorMap.nx,  ny: backColorMap.ny,  note: backColorMap.note,  stats: backColorMap.stats  } : null,
    targetGrid: { nx: nx, ny: ny, xMin: fx[0], xMax: fx[nx - 1], yMin: fy[0], yMax: fy[ny - 1] }
  };
  try {
    if (typeof window !== 'undefined') window.__AIOLSCI_R166_LAST_ANTERIOR_MAPS = diag;
    if (typeof console !== 'undefined' && console.info) console.info('[R176 _resolveAnteriorSurfaceMaps]', diag);
  } catch (_) {}

  return { frontColor: fc, backColor: bc, frontColorMap: frontColorMap, backColorMap: backColorMap, colorMode: mode, diagnostics: diag }; // R176: arrays kept for tests; native maps used by Plotly runtime
}

// ============================================================
//  R141 — Patient-specific corneal map thumbnails for the
//  Anterior Segment tab. Mirrors the maps shown in the Cornea tab
//  (elevation vs BFS + axial curvature, anterior + posterior) so
//  the user can immediately verify which cornea is loaded.
//  R142 — kept as legacy helper but no longer wired in.
// ============================================================
function _renderAnteriorSegmentThumbnails(parent, cached, store) {
  if (!parent || !cached || !cached.pentacamData) return;

  var cs = (typeof _getCMColorscales === 'function') ? _getCMColorscales() : {};
  var jet = cs.CUR || 'Jet';
  var elevCS = cs.ELEV || 'RdBu';

  // -- Layout : title + responsive grid of small heatmaps -------------
  var title = document.createElement('div');
  title.style.cssText = 'font-weight:600; color:#0f3460; font-size:0.95em; '
                      + 'margin:0 0 6px 0; padding-bottom:4px; border-bottom:1px solid #e2e8f0;';
  title.textContent = 'Corneal maps for this exam';
  parent.appendChild(title);

  var hint = document.createElement('div');
  hint.style.cssText = 'font-size:0.78em; color:#64748b; margin:0 0 8px 0; font-style:italic;';
  hint.textContent = 'Elevation vs best-fit sphere (BFS) and axial (sagittal) curvature, '
                   + 'anterior and posterior — same data as the Cornea tab.';
  parent.appendChild(hint);

  var grid = document.createElement('div');
  grid.style.cssText = 'display:grid; grid-template-columns:repeat(auto-fit, minmax(240px, 1fr)); '
                     + 'gap:10px; align-items:start;';
  parent.appendChild(grid);

  // -- Local mini plotHeatmap (square ~ 280 px) -----------------------
  function _miniHeatmap(div, z, x, y, nx, ny, titleText, unit, opts) {
    if (!z || !x || !y || !nx || !ny) {
      div.innerHTML = '<div style="font-size:0.75em;color:#94a3b8;padding:8px;text-align:center;">'
                    + 'No data</div>';
      return;
    }
    opts = opts || {};
    // Flat -> 2D, clip to ~5.5 mm radius
    var z2d = [];
    var hasAny = false;
    for (var iy = 0; iy < ny; iy++) {
      var row = [];
      for (var ix = 0; ix < nx; ix++) {
        var xv = x[ix], yv = y[iy];
        if (Math.hypot(xv, yv) > 5.5) { row.push(null); continue; }
        var v = z[iy * nx + ix];
        if (Number.isFinite(v)) { row.push(v); hasAny = true; } else row.push(null);
      }
      z2d.push(row);
    }
    if (!hasAny) {
      div.innerHTML = '<div style="font-size:0.75em;color:#94a3b8;padding:8px;text-align:center;">'
                    + 'No data</div>';
      return;
    }
    var vals = [];
    for (var iy2 = 0; iy2 < z2d.length; iy2++) {
      for (var ix2 = 0; ix2 < z2d[iy2].length; ix2++) {
        if (z2d[iy2][ix2] !== null) vals.push(z2d[iy2][ix2]);
      }
    }
    var vMin = Math.min.apply(null, vals), vMax = Math.max.apply(null, vals);
    var zmin = opts.zmin, zmax = opts.zmax;
    if (opts.symmetric) {
      var aM = Math.max(Math.abs(vMin), Math.abs(vMax));
      if (zmin === undefined) zmin = -aM;
      if (zmax === undefined) zmax = aM;
    } else {
      if (zmin === undefined) zmin = vMin;
      if (zmax === undefined) zmax = vMax;
    }
    var traces = [{
      type: 'heatmap',
      x: Array.from(x), y: Array.from(y), z: z2d,
      colorscale: opts.colorscale || jet,
      zmin: zmin, zmax: zmax, zmid: opts.zmid,
      hovertemplate: 'x=%{x:.2f} mm<br>y=%{y:.2f} mm<br>' + unit + '=%{z:.1f}<extra></extra>',
      colorbar: { title: unit, thickness: 8, len: 0.85 }
    }];
    var layout = {
      title: { text: titleText, font: { size: 11 } },
      xaxis: { scaleanchor: 'y', range: [-6, 6], showticklabels: false, zeroline: false },
      yaxis: { range: [-6, 6], showticklabels: false, zeroline: false },
      height: 240, margin: { t: 28, b: 8, l: 8, r: 36 },
      autosize: true
    };
    try {
      if (typeof _safePlot === 'function') {
        _safePlot(div, traces, layout, { displayModeBar: false, responsive: true });
      } else if (typeof Plotly !== 'undefined' && Plotly.newPlot) {
        Plotly.newPlot(div, traces, layout, { displayModeBar: false, responsive: true });
      }
    } catch (_) {}
  }

  // -- Data sources ---------------------------------------------------
  var pData = cached.pentacamData;
  var front = pData.front || {};

  // 1) Anterior elevation vs BFS
  var d1 = document.createElement('div'); grid.appendChild(d1);
  _miniHeatmap(d1, cached.frontResid, front.x, front.y, front.nx, front.ny,
               'Anterior elevation vs BFS (µm)', 'µm',
               { colorscale: elevCS, zmin: -75, zmax: 75, zmid: 0, symmetric: true });

  // 2) Posterior elevation vs BFS
  var d2 = document.createElement('div'); grid.appendChild(d2);
  _miniHeatmap(d2, cached.backResid, front.x, front.y, front.nx, front.ny,
               'Posterior elevation vs BFS (µm)', 'µm',
               { colorscale: elevCS, zmin: -75, zmax: 75, zmid: 0, symmetric: true });

  // 3) Anterior axial / sagittal curvature
  var cur = (store && store.curvature) ? store.curvature : null;
  var d3 = document.createElement('div'); grid.appendChild(d3);
  if (cur && cur.sagFront) {
    _miniHeatmap(d3, cur.sagFront.z, cur.sagFront.x, cur.sagFront.y,
                 cur.sagFront.nx, cur.sagFront.ny,
                 'Axial anterior (D)', 'D',
                 { colorscale: jet, zmin: 30, zmax: 60 });
  } else {
    d3.innerHTML = '<div style="font-size:0.75em;color:#94a3b8;padding:30px 8px;text-align:center;">'
                 + 'Anterior axial curvature not available</div>';
  }

  // 4) Posterior axial / sagittal curvature
  var d4 = document.createElement('div'); grid.appendChild(d4);
  if (cur && cur.sagBack) {
    _miniHeatmap(d4, cur.sagBack.z, cur.sagBack.x, cur.sagBack.y,
                 cur.sagBack.nx, cur.sagBack.ny,
                 'Axial posterior (D)', 'D',
                 { colorscale: jet });
  } else {
    d4.innerHTML = '<div style="font-size:0.75em;color:#94a3b8;padding:30px 8px;text-align:center;">'
                 + 'Posterior axial curvature not available</div>';
  }
}

// R144 — Helper global et idempotent : repeint l'Anterior Segment si le tab
// a déjà été rendu au moins une fois (flag _anteriorSegmentRendered).
// Tous les chargeurs de cornée (loadExampleEye, loadDemo, drag-drop Pentacam,
// cornée biconique synthétique, plotCorneaMaps) peuvent l'appeler en fin de
// flot — sans condition — le helper décide lui-même de re-render ou pas.
function refreshAnteriorSegmentTab() {
  try {
    var rendered = (typeof APP !== 'undefined' && APP.appState
                    && APP.appState._anteriorSegmentRendered === true);
    if (!rendered) return;
    var c = document.getElementById('anteriorSegmentContainer');
    if (!c) return;
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(function () {
        try { plotAnteriorSegment(c); } catch (_) {}
      });
    } else {
      plotAnteriorSegment(c);
    }
  } catch (_) {}
}
if (typeof window !== 'undefined') {
  window.refreshAnteriorSegmentTab = refreshAnteriorSegmentTab;
}

// R144 — MutationObserver : à chaque fois que l'utilisateur clique sur le tab
// Anterior Segment et qu'il devient `.active`, on relance plotAnteriorSegment
// pour s'assurer que la scène reflète la cornée CHARGÉE COURANTE. Ce
// MutationObserver est armé au boot une fois pour toute.
(function _installAnteriorSegmentTabObserver() {
  if (typeof document === 'undefined' || !document.addEventListener) return;
  function _arm() {
    var tabEl = document.getElementById('tabAnteriorSegment');
    if (!tabEl || tabEl._r144Observed) return;
    tabEl._r144Observed = true;
    try {
      var mo = new MutationObserver(function (mutations) {
        for (var i = 0; i < mutations.length; i++) {
          var m = mutations[i];
          if (m.type === 'attributes' && m.attributeName === 'class') {
            if (tabEl.classList.contains('active')) {
              // Repeindre uniquement si on a déjà rendu une fois (le clic
              // initial passe encore par « Run anterior segment reconstruction »).
              try { refreshAnteriorSegmentTab(); } catch (_) {}
            }
          }
        }
      });
      mo.observe(tabEl, { attributes: true, attributeFilter: ['class'] });
    } catch (_) {}
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _arm);
  } else {
    _arm();
  }
})();

// R227 (audit DG 2026-06-07) — Wavefront tab content. The Zernike toolbar
// (Total corneal wavefront + Compute Zernike + ⤓ Cornea → Zemax) is built
// here in #wfContainer instead of being part of plotCorneaMaps(). This
// keeps the Cornea tab focused on raw topographer maps and gives the
// Wavefront tab its semantic content : modal reconstruction of the
// total corneal wavefront at the corneal plane.
// The function is idempotent : it wipes #wfContainer first, then rebuilds
// the toolbar. Called by the tabs.js R223 ensure-tab-content hook on
// every switch to ③ Wavefront, so the result reflects the currently
// loaded cornea.
function plotWavefrontTab(container) {
  if (!container) container = document.getElementById('wfContainer');
  if (!container) return;
  container.innerHTML = '';
  // R227 follow-up (audit DG 2026-06-07) — the user explicitly asked for
  // the Zernike-results block to be wrapped in the same pink "verdict"
  // styling as the Toric Optimizer's Optimal IOL cylinder panel, so the
  // clinician's eye finds the same accent color across the calculated
  // tabs. We build a rose-bordered card with the SAME palette
  // (#fef2f7 background, #f9a8d4 border, #9d174d accents) and embed the
  // existing Zernike toolbar + results-div inside it.
  var roseCard = document.createElement('div');
  roseCard.style.cssText = 'padding:14px 16px; background:#fef2f7; border:1px solid #f9a8d4;'
                         + ' border-left:4px solid #9d174d; border-radius:8px;'
                         + ' margin-bottom:14px; box-shadow:0 1px 3px rgba(157,23,77,0.08);';
  var roseHeader = document.createElement('div');
  roseHeader.style.cssText = 'font-size:0.85em; color:#9d174d; text-transform:uppercase;'
                          + ' letter-spacing:0.5px; font-weight:700; margin-bottom:6px;';
  roseHeader.textContent = '★ Total corneal wavefront — Zernike decomposition';
  roseCard.appendChild(roseHeader);
  var roseIntro = document.createElement('div');
  roseIntro.style.cssText = 'font-size:0.82em; color:#6b21a8; line-height:1.5; margin-bottom:10px;';
  roseIntro.innerHTML = 'Modal Zernike fit of the optical path difference at the corneal plane, '
                     + 'before any IOL propagation. Pick analysis diameter and max Zernike order, '
                     + 'then press <b>Compute Zernike coefficients</b>.';
  roseCard.appendChild(roseIntro);
  // Reuse the legacy toolbar builder — it is self-contained
  // (toolbar + Compute button + results div). We append it INSIDE the
  // rose-card host so the toolbar's own inner section (greyish) sits
  // visually nested under the pink verdict header.
  try { _buildCMZernikeToolbar(roseCard); } catch (e) {
    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[plotWavefrontTab] _buildCMZernikeToolbar failed:', e);
    }
  }
  container.appendChild(roseCard);
}

function plotAnteriorSegment(container) {
  if (!container) container = document.getElementById('anteriorSegmentContainer');
  if (!container) return;

  // R143 — Avant de purger le DOM, on demande à Plotly de libérer ses
  // ressources internes pour TOUS les anciens plots du conteneur. Sans ça,
  // Plotly garde un état interne qui empêche les nouvelles surfaces de
  // s'afficher correctement quand on change de cornée.
  try { _cvPurgePlotlyDescendants(container); } catch (_) {}
  container.innerHTML = '';

  // R143 — Lecture DIRECTE du store, plus de cache. Le cache
  // _lastAnteriorSegmentInputs gardait des références figées qui
  // pouvaient pointer vers l'ancienne cornée — d'où l'impression que le
  // 3D ne changeait pas quand on chargeait un autre exam.
  var store = (typeof APP !== 'undefined' && APP.appState && APP.appState.pentacam)
              ? APP.appState.pentacam : null;
  var pentacamData = store && store.elevation;

  if (!pentacamData || !pentacamData.front || !pentacamData.front.z) {
    container.innerHTML = '<div style="text-align:center;padding:50px;color:#64748b;">'
      + '<div style="font-size:1.05em;font-weight:600;color:#0f3460;margin-bottom:10px;">'
      + 'No corneal data loaded</div>'
      + 'Load a Pentacam exam (or click a demo eye) and try again.</div>';
    return;
  }

  // R145 — Toujours recalculer les résidus d'élévation sur LA MÊME grille
  // que pentacamData.front (nx × ny). L'ancienne version utilisait
  // store.elevationBFS.frontBFS.z, mais frontBFS peut avoir un sampling
  // différent (par ex. 71×71 vs 141×141 du front). plot3DCorneaIOL indexe
  // ensuite avec front.nx → out-of-bounds → couleurs uniformément à 0
  // (cornée verte sans relief visible).
  var frontResid = null, backResid = null;
  var front = pentacamData.front;
  var backAbsZ = null;
  if (pentacamData.backRelFront && pentacamData.backRelFront.z) {
    backAbsZ = new Float64Array(front.nx * front.ny);
    for (var ii = 0; ii < front.nx * front.ny; ii++) {
      var fv = front.z[ii], bv = pentacamData.backRelFront.z[ii];
      backAbsZ[ii] = (Number.isFinite(fv) && Number.isFinite(bv)) ? fv + bv : NaN;
    }
  } else if (pentacamData.back && pentacamData.back.z) {
    backAbsZ = pentacamData.back.z;
  }
  if (typeof fitBFS === 'function' && typeof computeElevVsBFS === 'function') {
    try {
      var sphereF = fitBFS(front.x, front.y, front.z, front.nx, front.ny, 4.0);
      var sphereB = backAbsZ ? fitBFS(front.x, front.y, backAbsZ, front.nx, front.ny, 4.0) : null;
      frontResid = sphereF
        ? computeElevVsBFS(front.x, front.y, front.z, front.nx, front.ny, sphereF) : null;
      backResid = (sphereB && backAbsZ)
        ? computeElevVsBFS(front.x, front.y, backAbsZ, front.nx, front.ny, sphereB) : null;
    } catch (e) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[plotAnteriorSegment] BFS recompute failed:', e && e.message);
      }
    }
  }
  // Fallback : si fitBFS n'est pas dispo et que le sampling correspond,
  // on peut quand même utiliser elevationBFS directement.
  if (!frontResid && store.elevationBFS && store.elevationBFS.frontBFS
      && store.elevationBFS.frontBFS.nx === front.nx
      && store.elevationBFS.frontBFS.ny === front.ny) {
    frontResid = store.elevationBFS.frontBFS.z;
  }
  if (!backResid && store.elevationBFS && store.elevationBFS.backBFS
      && store.elevationBFS.backBFS.nx === front.nx
      && store.elevationBFS.backBFS.ny === front.ny) {
    backResid = store.elevationBFS.backBFS.z;
  }

  // Petit wrapper pour conserver la signature aval (resolver / eye-globe).
  var cached = { pentacamData: pentacamData, frontResid: frontResid, backResid: backResid };
  // On synchronise aussi le cache pour les consumers externes éventuels.
  try { if (APP && APP.appState) APP.appState._lastAnteriorSegmentInputs = cached; } catch (_) {}

  // R146/R151g — Debug banner removed from the visible UI in R184 at
  // user's request (the audit it was created to support is now closed).
  // We keep the diagnostic available in the DevTools console for future
  // troubleshooting, but no banner is appended to the Anterior Segment
  // panel anymore.
  try {
    if (typeof console !== 'undefined' && console.info) {
      var srcName = (store.metadata && store.metadata.sourceFile) || '(unknown)';
      var nxv = front.nx, nyv = front.ny;
      var fMinV = Infinity, fMaxV = -Infinity;
      if (frontResid) {
        for (var ki = 0; ki < frontResid.length; ki++) {
          var vv = frontResid[ki];
          if (Number.isFinite(vv)) { if (vv < fMinV) fMinV = vv; if (vv > fMaxV) fMaxV = vv; }
        }
      }
      console.info('[plotAnteriorSegment R184]', {
        ts: new Date().toLocaleTimeString(),
        source: srcName, nx: nxv, ny: nyv,
        frontResidLen: frontResid ? frontResid.length : 0,
        backResidLen: backResid ? backResid.length : 0,
        frontMin: fMinV, frontMax: fMaxV
      });
    }
  } catch (_) {}

  // Pull the pose snapshot.
  var pose = null;
  try {
    pose = _cvResolveRenderPose();
  } catch (_) {}

  // Caption first.
  var captionDiv = document.createElement('div');
  captionDiv.innerHTML = _buildAnteriorSegmentCaption(pose);
  container.appendChild(captionDiv);

  // R180 — Surface map selector REDUCED to Elevation only.  Axial and
  // Tangential overlays are dropped because 9 runtime fixes (R155e/f/g,
  // R156b, R166, R166a, R176) failed to make them paint reliably on
  // the 3-D surfaces.  Elevation works (the BFS residuals are already
  // on the same grid as the front surface, so plot3DCorneaIOL indexes
  // them correctly).  We keep the visible bar as a single-state badge
  // so the user knows what is painted and can be re-extended later if
  // a different rendering strategy is found.
  var currentMapMode = 'elevation';
  try { if (APP && APP.appState) APP.appState._asMapMode = 'elevation'; } catch (_) {}
  var mapBar = document.createElement('div');
  mapBar.style.cssText = 'display:flex; align-items:center; gap:14px; '
                       + 'font-size:0.85em; color:#334155; '
                       + 'margin:0 auto 8px auto; max-width:1100px; '
                       + 'padding:6px 10px; background:#f8fafc; '
                       + 'border:1px solid #e2e8f0; border-radius:6px;';
  mapBar.innerHTML = '<strong style="color:#0f3460;">Surface map :</strong>'
    + '<span style="display:inline-block; padding:2px 10px; background:#dbeafe; '
    +   'color:#1e3a8a; border-radius:4px; font-weight:600;">Elevation vs BFS (ant + post)</span>'
    + '<span style="font-size:0.78em; color:#94a3b8; font-style:italic;">'
    +   'Anterior / posterior elevation residuals against best-fit sphere &mdash; '
    +   'the only overlay that renders reliably in 3-D.</span>';
  container.appendChild(mapBar);

  // One shared three-view reconstruction is used by all AIOL applications.
  // This avoids duplicate anatomical scenes and caps WebGL usage at three
  // contexts while keeping identical nasal/en-face/temporal conventions.
  var globeWrap = document.createElement('div');
  globeWrap.style.cssText = 'width:100%;max-width:1100px;margin:0 auto;';
  container.appendChild(globeWrap);

  function _render3DWithMap(mode) {
    try { _cvPurgePlotlyDescendants(globeWrap); } catch (_) {}
    globeWrap.innerHTML = '';
    globeWrap.__r118bToolbarBuilt = false;
    var rendered = false;
    try {
      var triptychFn = (typeof window !== 'undefined')
        ? window.plotAnteriorSegmentOpticalTriptych : null;
      if (typeof triptychFn === 'function') {
        rendered = !!triptychFn(globeWrap, {
          pose: pose, cached: cached, height: 470
        });
      }
    } catch (e) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[plotAnteriorSegment] optical triptych error: '
          + (e && e.stack ? e.stack : (e && e.message ? e.message : String(e))));
      }
    }
    if (!rendered) {
      globeWrap.innerHTML = '<div role="alert" style="margin:12px;padding:18px;border:1px solid #fecaca;border-radius:6px;background:#fff7f7;color:#991b1b;">Anterior-segment triptych could not be rendered. Reload the application and run the reconstruction again.</div>';
    }
  }
  _render3DWithMap(currentMapMode);

  // R180 — Radio wiring removed : only Elevation remains, no toggle.

  // R140 — On note que la scène a été rendue au moins une fois : à partir
  // de maintenant, plotCorneaMaps déclenche un auto-refresh quand l'utilisateur
  // change de cornée.
  try {
    if (typeof APP !== 'undefined' && APP.appState) {
      APP.appState._anteriorSegmentRendered = true;
    }
  } catch (_) {}
}

// ============================================================
//  R121 / R121b — EYE GLOBE VIEW (full eye)
//  Anatomically anchored: the sclera sphere is computed so that it
//  passes EXACTLY through the patient's limbus ring and reaches the
//  fovea F at the posterior pole (V→F = axial length).  It is
//  TRUNCATED at the limbus plane — only the posterior portion is drawn,
//  the anterior anatomy stays handled by the wireframe cornea + IOL
//  reused from the anterior-segment figure.
//
//  Geometry:
//    Let r_limb = limbus radius (mm), z_limb = sagittal depth at the
//    limbus (negative, mm), AL = axial length (mm).
//    Solving for a sphere with centre (0, 0, z_c) and radius R such that
//    the limbus ring lies on the sphere and F = (0, 0, −AL) is its
//    posterior pole (z_c − R = −AL):
//        R = ( r_limb² + (AL + z_limb)² ) / ( 2 · (AL + z_limb) )
//        z_c = R − AL
//    The sphere is then drawn for θ ∈ [θ_limb, π] where
//        cos θ_limb = (z_limb − z_c) / R
//    ⇒ no part of the sphere shows ABOVE the limbus plane.
// ============================================================
function plotEyeGlobeView(container, pose, pentacamData, frontResidUm, backResidUm, pachymetryMap, opts) {
  if (!container) return;
  container.innerHTML = '';
  // R155f — Allow the caller (plotAnteriorSegment) to inject a surface-color
  // override so the eye-globe view repaints the cornea with the same Elev /
  // Axial / Tangential map as the second figure. opts = { frontColor,
  // backColor, colorMode }. When omitted we fall back to the residuals.
  var _surfaceFrontColor = (opts && opts.frontColor != null) ? opts.frontColor : frontResidUm;
  var _surfaceBackColor  = (opts && opts.backColor  != null) ? opts.backColor  : backResidUm;
  var _surfaceColorMode  = (opts && opts.colorMode)          ? opts.colorMode  : 'elevation';

  // Axial length: try biometry first, then default 23.5 mm.
  var AL_mm = 23.5;
  try {
    var alEl = document.getElementById('toricAL') || document.getElementById('cfgAL');
    var vAL = alEl && Number(alEl.value);
    if (Number.isFinite(vAL) && vAL > 18 && vAL < 32) AL_mm = vAL;
  } catch (_) {}
  try {
    if (window.appState && window.appState.biometry && Number.isFinite(window.appState.biometry.AL_mm)) {
      AL_mm = window.appState.biometry.AL_mm;
    }
  } catch (_) {}

  // R121c — Sclera sphere computed so it passes EXACTLY through the
  // limbus ring and reaches the fovea at the posterior pole.
  var corneaR_mm = (pose && Number.isFinite(pose.R_used_mm) && pose.R_used_mm > 0)
    ? pose.R_used_mm : 7.8;
  var limbusR_mm = 5.8;
  // R191 — prefer the authoritative limbus radius (Pentacam Cornea-Edge fit
  // via R189, interpalpebral Kåsa via R190) which is anatomically correct
  // even under upper-lid truncation. The bbox-based fallback was biased
  // because the elevation envelope only reaches Ø ≈ 10 mm on most Pentacam
  // scans, whereas the true limbus is at Ø ≈ 12 mm.
  if (pose && Number.isFinite(pose.limbusRadius_mm) && pose.limbusRadius_mm > 4 && pose.limbusRadius_mm < 7.5) {
    limbusR_mm = pose.limbusRadius_mm;
  } else if (pose && Number.isFinite(pose.limbusBboxWidth_mm) && Number.isFinite(pose.limbusBboxHeight_mm)) {
    var _lr = (pose.limbusBboxWidth_mm + pose.limbusBboxHeight_mm) / 4;
    if (_lr > 4 && _lr < 7) limbusR_mm = _lr;
  }
  var z_limb_mm = -(corneaR_mm - Math.sqrt(Math.max(0, corneaR_mm * corneaR_mm - limbusR_mm * limbusR_mm)));
  var denom = AL_mm + z_limb_mm;
  var globeR_mm = (denom > 0)
    ? (limbusR_mm * limbusR_mm + denom * denom) / (2 * denom)
    : AL_mm / 2;
  var globeCz_mm = globeR_mm - AL_mm;
  var cosThetaLimb = (z_limb_mm - globeCz_mm) / globeR_mm;
  if (cosThetaLimb > 1)  cosThetaLimb = 1;
  if (cosThetaLimb < -1) cosThetaLimb = -1;
  var theta_limb = Math.acos(cosThetaLimb);

  // ── Build sclera overlay traces in MICROMETRES (Z), millimetres (X/Y) ──
  // (plot3DCorneaIOL uses µm internally for Z; X/Y in mm.)
  var mm = 1000;  // mm → µm for Z
  var globeR_um = globeR_mm * mm;
  var globeCz_um = globeCz_mm * mm;
  var z_limb_um = z_limb_mm * mm;
  var fovea_z_um = -AL_mm * mm;

  var kappaDeg = (pose && Number.isFinite(pose.kappa_deg)) ? pose.kappa_deg : 0;
  var _globeEyeSide = _cvEyeSideCanonical((pose && pose.eyeSide)
    || (pentacamData && (pentacamData.eyeSide || (pentacamData.metadata && pentacamData.metadata.eye))) || '');
  // R151g: the eye-globe view shares the examiner-facing Anterior Segment
  // display. Pose values are eye-frame (+X temporal) and are converted once
  // here before being passed as overlay traces to plot3DCorneaIOL.
  function _globeXEyeToDisplay(x) { return _cvXEyeToEnFaceDisplayForSide(x, _globeEyeSide); }
  function _globeXVectorEyeToDisplay(x) { return _cvXVectorEyeToEnFaceDisplayForSide(x, _globeEyeSide); }

  // Build a coarse sphere wireframe: meridians + parallels.
  var traces = [];
  // ── Build sclera + fovea + extended VA overlay traces ────────────
  // Z values in µm to match plot3DCorneaIOL internal convention.
  var overlayTraces = [];
  var Nmer = 18, Npar = 7, Nseg = 48;
  var sclColor = 'rgba(100,116,139,0.55)';   // slate-500, more visible

  // Sclera meridians (θ ∈ [θ_limb, π]).
  for (var mi = 0; mi < Nmer; mi++) {
    var phi = 2 * Math.PI * mi / Nmer;
    var mx = [], my = [], mz = [];
    for (var s = 0; s <= Nseg; s++) {
      var theta = theta_limb + (Math.PI - theta_limb) * (s / Nseg);
      var sinT = Math.sin(theta), cosT = Math.cos(theta);
      mx.push(globeR_mm * sinT * Math.cos(phi));
      my.push(globeR_mm * sinT * Math.sin(phi));
      mz.push(globeCz_um + globeR_um * cosT);
    }
    overlayTraces.push({
      type: 'scatter3d', mode: 'lines',
      x: mx, y: my, z: mz,
      line: { color: sclColor, width: 1.5 },
      showlegend: false, hoverinfo: 'skip'
    });
  }
  // Sclera parallels (skip the two endpoints — limbus and pole).
  for (var pp = 1; pp < Npar; pp++) {
    var th2 = theta_limb + (Math.PI - theta_limb) * (pp / Npar);
    var rRing_mm = globeR_mm * Math.sin(th2);
    var zRing_um = globeCz_um + globeR_um * Math.cos(th2);
    var px = [], py = [], pz = [];
    for (var sp = 0; sp <= Nseg; sp++) {
      var phi2 = 2 * Math.PI * sp / Nseg;
      px.push(rRing_mm * Math.cos(phi2));
      py.push(rRing_mm * Math.sin(phi2));
      pz.push(zRing_um);
    }
    overlayTraces.push({
      type: 'scatter3d', mode: 'lines',
      x: px, y: py, z: pz,
      line: { color: sclColor, width: 1.5 },
      showlegend: false, hoverinfo: 'skip'
    });
  }
  // Bright limbus ring on the sclera (where sphere meets cornea).
  // R150 — Le ring limbe sur la sclère doit suivre le PLAN LIMBIQUE 3D
  // (tilté selon ringTiltAlpha/ringTiltAxis) sinon il apparaît horizontal
  // et incohérent avec l'IOL et le limbe pointillé (R148/R149).
  var rLimbRing_mm = globeR_mm * Math.sin(theta_limb);
  var zLimbRing_um = globeCz_um + globeR_um * Math.cos(theta_limb);
  // Compute the same anatomical-normal tilt vector as the IOL & limbus dashed
  // circle, then convert normal lean → rendered plane rise exactly once.
  var _limbTiltNormalEye = _cvResolveTiltNormalEyeFromPose(pose);
  var _limbRiseScene = _cvSceneRiseRadFromTiltNormalEye(_limbTiltNormalEye, _globeEyeSide);
  var _limbTiltHrad = _limbRiseScene.hRad;
  var _limbTiltVrad = _limbRiseScene.vRad;
  var _limbCxEye = (pose && pose.limbusCenter_eye_mm && Number.isFinite(pose.limbusCenter_eye_mm.x))
    ? pose.limbusCenter_eye_mm.x
    : ((pose && Number.isFinite(pose.temporalDecMm)) ? pose.temporalDecMm : 0);
  var _limbCy = (pose && pose.limbusCenter_eye_mm && Number.isFinite(pose.limbusCenter_eye_mm.y))
    ? pose.limbusCenter_eye_mm.y
    : ((pose && Number.isFinite(pose.decYmm)) ? pose.decYmm : 0);
  var _limbCx = _globeXEyeToDisplay(_limbCxEye);
  var lxArr = [], lyArr = [], lzArr = [];
  for (var lk = 0; lk <= 96; lk++) {
    var phl = 2 * Math.PI * lk / 96;
    var lxLoc = rLimbRing_mm * Math.cos(phl);
    var lyLoc = rLimbRing_mm * Math.sin(phl);
    var tiltZ_lim_globe = (lxLoc * Math.sin(_limbTiltHrad)
                          + lyLoc * Math.sin(_limbTiltVrad)) * mm;  // mm → µm
    lxArr.push(_limbCx + lxLoc);
    lyArr.push(_limbCy + lyLoc);
    lzArr.push(zLimbRing_um + tiltZ_lim_globe);
  }
  overlayTraces.push({
    type: 'scatter3d', mode: 'lines',
    x: lxArr, y: lyArr, z: lzArr,
    line: { color: '#1e293b', width: 4 },
    name: 'Limbus (Ø ' + (2 * limbusR_mm).toFixed(1) + ' mm)',
    hovertemplate: 'Limbus ring on sclera<extra></extra>'
  });

  // Sclera mesh3d (water-tight, closed at posterior pole).
  var sphX = [], sphY = [], sphZ = [];
  var Nlat = 12, Nlon = 32;
  for (var li = 0; li <= Nlat; li++) {
    var th = theta_limb + (Math.PI - theta_limb) * (li / Nlat);
    for (var lj = 0; lj < Nlon; lj++) {
      var ph = 2 * Math.PI * lj / Nlon;
      sphX.push(globeR_mm * Math.sin(th) * Math.cos(ph));
      sphY.push(globeR_mm * Math.sin(th) * Math.sin(ph));
      sphZ.push(globeCz_um + globeR_um * Math.cos(th));
    }
  }
  var sphI = [], sphJ = [], sphK = [];
  for (var li2 = 0; li2 < Nlat; li2++) {
    for (var lj2 = 0; lj2 < Nlon; lj2++) {
      var a = li2 * Nlon + lj2;
      var b = li2 * Nlon + ((lj2 + 1) % Nlon);
      var c = (li2 + 1) * Nlon + lj2;
      var d = (li2 + 1) * Nlon + ((lj2 + 1) % Nlon);
      sphI.push(a); sphJ.push(b); sphK.push(c);
      sphI.push(b); sphJ.push(d); sphK.push(c);
    }
  }
  overlayTraces.push({
    type: 'mesh3d',
    x: sphX, y: sphY, z: sphZ,
    i: sphI, j: sphJ, k: sphK,
    color: '#cbd5e1', opacity: 0.28,
    flatshading: true,
    name: 'Sclera', showlegend: true,
    hovertemplate: 'Sclera shell<extra></extra>'
  });

  // Visual axis extension — from limbus plane all the way to F.
  // (The anterior segment renderer already draws VA above the cornea.)
  overlayTraces.push({
    type: 'scatter3d', mode: 'lines',
    x: [0, 0], y: [0, 0], z: [0, fovea_z_um],
    line: { color: '#dc2626', width: 5 },
    name: 'Visual axis → F',
    hovertemplate: 'Visual axis<extra></extra>'
  });

  // F (fovea) marker at posterior pole.
  overlayTraces.push({
    type: 'scatter3d', mode: 'markers+text',
    x: [0], y: [0], z: [fovea_z_um],
    marker: { size: 11, color: '#ea580c', line: { color: '#7c2d12', width: 2 }, symbol: 'diamond' },
    text: ['<b>F</b>'], textposition: 'middle right',
    textfont: { size: 14, color: '#7c2d12' },
    name: 'Fovea (F)',
    hovertemplate: 'F<br>fovea — terminus of VA<extra></extra>'
  });

  // ── Layout overrides (extend Z down to F, keep wide aspect on XY) ──
  // X/Y span: ~ ±globeR_mm + a bit of room (cap at 14 mm so the apex
  // detail stays readable when the eye is small).
  var xyHalf = Math.max(7, globeR_mm + 1.2);
  // Z span: from fovea (-AL_mm) to ~ +0.6 mm above cornea apex.
  var zMin_um = fovea_z_um - 1000;   // 1 mm of clearance below F
  var zMax_um = 600;
  var zTickVals = [], zTickText = [];
  for (var mz_ = Math.ceil(zMin_um / 1000); mz_ <= 0; mz_++) {
    // every 2 mm to avoid overcrowding the long axis
    if (mz_ % 2 === 0) {
      zTickVals.push(mz_ * 1000);
      zTickText.push(mz_.toFixed(0));
    }
  }
  // Physical aspect: z_span_mm / x_span_mm.
  var aspectZ_eye = ((zMax_um - zMin_um) / 1000) / (2 * xyHalf);

  var extOpts = {
    extraTraces: overlayTraces,
    skipToolbar: true,
    titleSuffix: '   ·   clinical vertical profile   ·   AL = ' + AL_mm.toFixed(1) + ' mm   ·   R_sclera = '
      + globeR_mm.toFixed(2) + ' mm',
    layoutOverrides: {
      zRange: [zMin_um, zMax_um],
      zTickVals: zTickVals,
      zTickText: zTickText,
      xyRange: [-xyHalf, xyHalf],
      aspectZ: aspectZ_eye,
      camera: {
        // R181 — Eye globe default view tightened to the T-N axis with a
        // shorter eye-distance (1.55 instead of 2.20) so the cornea +
        // anterior segment detail is more readable while keeping F at
        // the posterior pole in frame.  No vertical offset (y=0) so the
        // view sits squarely on the horizontal meridian, matching the
        // "T-N profile" framing surgeons expect when reviewing globe
        // anatomy at slit-lamp level.
        eye: { x: _cvTemporalEnFaceDisplaySignForSide(_globeEyeSide) * 1.55, y: 0, z: 0.08 },
        up: { x: 0, y: 0, z: 1 },
        center: { x: 0, y: 0, z: -0.20 }
      },
      height: 620
    }
  };

  try {
    extOpts.poseOverride = pose || null;
    // R155f — Propagate the surface-color override so the eye-globe figure
    // honours the user's Elev / Axial / Tangential selection.
    extOpts.surfaceColorMode = _surfaceColorMode;
    plot3DCorneaIOL(container, pentacamData, _surfaceFrontColor, _surfaceBackColor, pachymetryMap, extOpts);
  } catch (e) {
    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[plotEyeGlobeView] delegate render error:', e && e.message);
    }
  }
}

if (typeof window !== 'undefined') {
  window.plotEyeGlobeView = plotEyeGlobeView;
}

// ============================================================
//  R123/R151d/R151g — ANTERIOR SEGMENT FRONT VIEW (examiner-facing en-face)
//  2-D projection of the anterior segment looking along the
//  visual axis (vertex normal). Anatomical landmarks:
//    L = limbus (dashed grey ring)
//    V = corneal vertex (orange · centre 0,0)
//    P = pupil centre (orange filled disc, decentred by chord α)
//    K = κ emergence on cornea (navy)
//    Pupil outline (dark orange ring)
//    IOL optic outline (teal, dashed) + haptics at limbus
//    κ axis = line from V to P, dashed orange
//  Cardinals (N/T/S/I), examiner-facing en-face display:
//    S superior at +Y,  I inferior at −Y
//    OD: −X = T, +X = N ; OS: −X = N, +X = T
//    Raw corneal arrays are never changed; only rendered X is flipped.
//  Interaction: scroll-zoom (proportional X/Y, anchored on
//  cursor) ONLY. Pan, drag-pan, lasso, box-zoom are disabled
//  via dragmode:false + a config that hides the modebar.
// ============================================================
function plotAnteriorSegmentFrontView(container, pose) {
  if (!container) return;
  container.innerHTML = '';

  // Determine the patient's eye side.  Pose coordinates are eye-frame
  // (+X temporal); the display is examiner-facing en-face.
  var eyeSide = _cvEyeSideCanonical(pose && pose.eyeSide);
  var sxEye   = _cvTemporalEnFaceDisplaySignForSide(eyeSide);

  // Cornea / limbus radii.
  var corneaR_mm = (pose && Number.isFinite(pose.R_used_mm) && pose.R_used_mm > 0) ? pose.R_used_mm : 7.8;
  var limbusR_mm = 5.8;
  // R191 — prefer the authoritative limbus radius (Pentacam Cornea-Edge fit
  // via R189, interpalpebral Kåsa via R190) which is anatomically correct
  // even under upper-lid truncation. The bbox-based fallback was biased
  // because the elevation envelope only reaches Ø ≈ 10 mm on most Pentacam
  // scans, whereas the true limbus is at Ø ≈ 12 mm.
  if (pose && Number.isFinite(pose.limbusRadius_mm) && pose.limbusRadius_mm > 4 && pose.limbusRadius_mm < 7.5) {
    limbusR_mm = pose.limbusRadius_mm;
  } else if (pose && Number.isFinite(pose.limbusBboxWidth_mm) && Number.isFinite(pose.limbusBboxHeight_mm)) {
    var _lr = (pose.limbusBboxWidth_mm + pose.limbusBboxHeight_mm) / 4;
    if (_lr > 4 && _lr < 7) limbusR_mm = _lr;
  }

  // Pupil position converted from eye-frame (+X temporal) to en-face display.
  var chord_mm   = (pose && Number.isFinite(pose.chord_mm))      ? pose.chord_mm      : 0;
  var kappaDeg   = (pose && Number.isFinite(pose.kappa_deg))     ? pose.kappa_deg     : 0;
  var kappaAxDeg = (pose && Number.isFinite(pose.kappa_axis_deg))? pose.kappa_axis_deg: 0;
  var _pupilEye  = _cvPupilPointEyeFromPose(pose);
  var _kappaEye  = _cvKappaCrossingEyeFromPose(pose, _pupilEye);
  var Px_eye     = _pupilEye.x;
  var Py         = _pupilEye.y;
  var Px         = sxEye * Px_eye;
  var Kx         = sxEye * _kappaEye.x;
  var Ky         = _kappaEye.y;

  // Limbus/capsular-bag centre converted from eye-frame to en-face display.
  // The IOL optic and haptics are centred on L, not on P or V.
  var Lx_eye = 0, Ly = 0;
  if (pose && pose.limbusCenter_eye_mm
      && Number.isFinite(pose.limbusCenter_eye_mm.x)
      && Number.isFinite(pose.limbusCenter_eye_mm.y)) {
    Lx_eye = pose.limbusCenter_eye_mm.x;
    Ly     = pose.limbusCenter_eye_mm.y;
  } else if (pose && Number.isFinite(pose.temporalDecMm) && Number.isFinite(pose.decYmm)) {
    Lx_eye = pose.temporalDecMm;
    Ly     = pose.decYmm;
  }
  var Lx = sxEye * Lx_eye;

  // Pupil diameter from UI (same source plot3DCorneaIOL uses).
  var pupilDiamMm = 3.5;
  try {
    var elPup = document.getElementById('cfgPupilDiamMm') || document.getElementById('pupilDiameter');
    var vPup = elPup && Number(elPup.value);
    if (Number.isFinite(vPup) && vPup > 0) pupilDiamMm = vPup;
  } catch (_) {}
  var pupilR_mm = pupilDiamMm / 2;

  // IOL optic radius (approx 3.0 mm) and haptic length to limbus.
  var iolOpticR_mm = 3.0;

  // ── Build traces (Plotly 2-D, NOT scatter3d) ──────────────
  var traces = [];

  // Filled limbus disc (very light) — softens the view.
  traces.push((function() {
    var Nf = 96, xf = [], yf = [];
    for (var k = 0; k <= Nf; k++) {
      var a = 2 * Math.PI * k / Nf;
      xf.push(Lx + limbusR_mm * Math.cos(a));
      yf.push(Ly + limbusR_mm * Math.sin(a));
    }
    return {
      type: 'scatter', mode: 'lines',
      x: xf, y: yf,
      fill: 'toself', fillcolor: 'rgba(186,230,253,0.18)',
      line: { color: 'rgba(0,0,0,0)' },
      showlegend: false, hoverinfo: 'skip'
    };
  })());

  // Limbus ring (dashed slate). Marker L on the temporal edge so users can
  // tell which side is which without reading the cardinals.
  var Nseg = 96;
  var limbX = [], limbY = [];
  for (var i = 0; i <= Nseg; i++) {
    var th = 2 * Math.PI * i / Nseg;
    limbX.push(Lx + limbusR_mm * Math.cos(th));
    limbY.push(Ly + limbusR_mm * Math.sin(th));
  }
  traces.push({
    type: 'scatter', mode: 'lines',
    x: limbX, y: limbY,
    line: { color: '#475569', width: 2, dash: 'dash' },
    name: 'Limbus (L · Ø ' + (2 * limbusR_mm).toFixed(1) + ' mm)',
    hovertemplate: 'Limbus<br>r = ' + limbusR_mm.toFixed(2) + ' mm<extra></extra>'
  });
  // L marker on the temporal edge: screen −X for OD, screen +X for OS.
  var temporalDisplaySign = _cvTemporalEnFaceDisplaySignForSide(eyeSide);
  traces.push({
    type: 'scatter', mode: 'markers+text',
    x: [Lx + temporalDisplaySign * (limbusR_mm + 0.25)], y: [Ly],
    marker: { size: 1, color: 'rgba(0,0,0,0)' },
    text: ['<b>L</b>'], textposition: temporalDisplaySign > 0 ? 'middle right' : 'middle left',
    textfont: { size: 14, color: '#334155' },
    showlegend: false, hoverinfo: 'skip'
  });

  // IOL optic outline (teal dashed) — centred on the limbus/capsular-bag
  // centre L. Pupil recentring never shifts the implant; L does.
  var iolX = [], iolY = [];
  for (var ii = 0; ii <= Nseg; ii++) {
    var ti = 2 * Math.PI * ii / Nseg;
    iolX.push(Lx + iolOpticR_mm * Math.cos(ti));
    iolY.push(Ly + iolOpticR_mm * Math.sin(ti));
  }
  traces.push({
    type: 'scatter', mode: 'lines',
    x: iolX, y: iolY,
    line: { color: '#0d9488', width: 1.5, dash: 'dot' },
    name: 'IOL optic (Ø ' + (2 * iolOpticR_mm).toFixed(1) + ' mm)',
    hovertemplate: 'IOL optic edge<extra></extra>'
  });
  // Haptics — two thin segments from optic edge to limbus along the
  // horizontal meridian (typical implant orientation, schematic).
  traces.push({
    type: 'scatter', mode: 'lines',
    x: [Lx - limbusR_mm, Lx - iolOpticR_mm, null, Lx + iolOpticR_mm, Lx + limbusR_mm],
    y: [Ly,                 Ly,                 null, Ly,                 Ly],
    line: { color: 'rgba(15,52,96,0.55)', width: 6 },
    name: 'Haptics (schematic)',
    hovertemplate: 'IOL haptic<extra></extra>'
  });

  // Pupil filled disc + dark outline at P.
  var pupX = [], pupY = [];
  for (var pi2 = 0; pi2 <= Nseg; pi2++) {
    var tp = 2 * Math.PI * pi2 / Nseg;
    pupX.push(Px + pupilR_mm * Math.cos(tp));
    pupY.push(Py + pupilR_mm * Math.sin(tp));
  }
  traces.push({
    type: 'scatter', mode: 'lines',
    x: pupX, y: pupY,
    fill: 'toself', fillcolor: 'rgba(15,23,42,0.85)',
    line: { color: '#0c1e3a', width: 1.5 },
    name: 'Pupil (P · Ø ' + pupilDiamMm.toFixed(2) + ' mm)',
    hovertemplate: 'Pupil<br>centre = (' + Px.toFixed(2) + ', ' + Py.toFixed(2) + ') mm<extra></extra>'
  });

  // κ axis — dashed orange line from V through P to K (only if chord is non-trivial).
  if (chord_mm > 0.02) {
    traces.push({
      type: 'scatter', mode: 'lines',
      x: [0, Kx], y: [0, Ky],
      line: { color: '#ea580c', width: 2.5, dash: 'dash' },
      name: 'κ axis (V → P)',
      hovertemplate: 'κ = ' + kappaDeg.toFixed(1) + '°<br>axis = '
        + kappaAxDeg.toFixed(0) + '° (eye frame)<extra></extra>'
    });
  }

  // V marker (orange) at origin.
  traces.push({
    type: 'scatter', mode: 'markers+text',
    x: [0], y: [0],
    marker: { size: 10, color: '#ea580c', line: { color: '#7c2d12', width: 2 }, symbol: 'circle' },
    text: ['<b>V</b>'], textposition: 'top left',
    textfont: { size: 14, color: '#7c2d12' },
    name: 'Vertex (V)',
    hovertemplate: 'Vertex<br>(0, 0) — corneal apex on VA<extra></extra>'
  });

  // P marker label.
  traces.push({
    type: 'scatter', mode: 'markers+text',
    x: [Px], y: [Py],
    marker: { size: 4, color: '#fb923c', line: { color: '#7c2d12', width: 1 }, symbol: 'circle' },
    text: ['<b>P</b>'], textposition: 'top right',
    textfont: { size: 13, color: '#fb923c' },
    name: 'Pupil centre (P)',
    hovertemplate: 'P = pupil centre<br>chord α = ' + chord_mm.toFixed(2) + ' mm<extra></extra>'
  });

  // K marker (navy) — the κ emergence on the cornea.  It must lie on the
  // same anatomical meridian as the pupillary-axis line, not on the opposite
  // nasal/temporal side.  Prefer the ELE/Newton crossing when available;
  // otherwise use a spherical same-side estimate.
  if (chord_mm > 0.02) {
    // R222 (audit DG, 2026-06-07) — K label colour brightened so it stays
    // readable on the dark-themed Anterior Segment background. Marker
    // keeps its navy fill with a white outline ; text becomes cream.
    traces.push({
      type: 'scatter', mode: 'markers+text',
      x: [Kx], y: [Ky],
      marker: { size: 8, color: '#0f3460', line: { color: '#ffffff', width: 2 }, symbol: 'circle' },
      text: ['<b>K</b>'], textposition: 'bottom left',
      textfont: { size: 14, color: '#fde68a' },
      name: 'κ emergence (K)',
      hovertemplate: 'K — where the pupillary axis crosses the cornea<extra></extra>'
    });
  }

  // ── Cardinal annotations (N / T / S / I) ──────────────────
  // Examiner-facing en-face display convention:
  //   OD: +X=N, −X=T ; OS: +X=T, −X=N ; +Y=S ; −Y=I
  var _xLabels = _cvCardinalXLabelsForSide(eyeSide);
  var labelPosX = _xLabels.pos;
  var labelNegX = _xLabels.neg;
  var annotR = 6.8;   // 1 mm outside the limbus
  var cardinalAnnotations = [
    { x:  annotR, y: 0, xref: 'x', yref: 'y', text: '<b>' + labelPosX + '</b>',
      font: { size: 16, color: '#0f3460' }, showarrow: false },
    { x: -annotR, y: 0, xref: 'x', yref: 'y', text: '<b>' + labelNegX + '</b>',
      font: { size: 16, color: '#0f3460' }, showarrow: false },
    { x: 0, y:  annotR, xref: 'x', yref: 'y', text: '<b>S</b>',
      font: { size: 16, color: '#0f3460' }, showarrow: false },
    { x: 0, y: -annotR, xref: 'x', yref: 'y', text: '<b>I</b>',
      font: { size: 16, color: '#0f3460' }, showarrow: false }
  ];
  // κ annotation (only if non-trivial chord).
  if (chord_mm > 0.05 && Number.isFinite(kappaDeg) && kappaDeg > 0.05) {
    cardinalAnnotations.push({
      x: Px / 2 + 0.15, y: Py / 2 + 0.25,
      xref: 'x', yref: 'y',
      text: '<b>κ = ' + kappaDeg.toFixed(1) + '°</b>',
      font: { size: 11, color: '#ea580c' },
      showarrow: false
    });
  }

  // ── Title ─────────────────────────────────────────────────
  var titleStr = 'Anterior segment / optical — front view (clinical en-face)'
    + (eyeSide ? '  ·  ' + eyeSide : '')
    + (Number.isFinite(kappaDeg) ? '  ·  κ = ' + kappaDeg.toFixed(1) + '°' : '')
    + '  ·  chord α = ' + chord_mm.toFixed(2) + ' mm';
  var xAxisClinicalTitle = _cvEnFaceXAxisTitleForSide(eyeSide);

  // ── Layout & interaction lock ─────────────────────────────
  // R180 — Tighter initial range so the pupil disc + chord α / chord µ
  // vectors are visible from the start.  The previous ±7.5 mm window
  // showed the full limbus but the chord vectors (typically 0.2–0.6 mm)
  // were invisible against the limbus circle dominating the frame.
  // R180 — dragmode:'pan' authorises X/Y panning (no rotation since
  // this is a 2-D scene anyway).  Scroll wheel still zooms.
  var layout = {
    title: { text: titleStr, font: { size: 12 } },
    xaxis: {
      title: xAxisClinicalTitle,
      range: [-3, 3],
      dtick: 0.5, tick0: 0,
      gridcolor: 'rgba(15,52,96,0.15)', zerolinecolor: 'rgba(15,52,96,0.4)',
      showgrid: true, showline: true, mirror: true,
      scaleanchor: 'y', scaleratio: 1
    },
    yaxis: {
      title: 'Y (mm)',
      range: [-3, 3],
      dtick: 0.5, tick0: 0,
      gridcolor: 'rgba(15,52,96,0.15)', zerolinecolor: 'rgba(15,52,96,0.4)',
      showgrid: true, showline: true, mirror: true
    },
    annotations: cardinalAnnotations,
    height: 500,
    margin: { t: 50, b: 50, l: 60, r: 30 },
    legend: { orientation: 'h', x: 0, y: -0.15, font: { size: 10 } },
    dragmode: 'pan',
    showlegend: true,
    plot_bgcolor: '#fafbfc'
  };

  var config = {
    scrollZoom: true,
    displaylogo: false,
    modeBarButtonsToRemove: [
      'zoom2d', 'pan2d', 'select2d', 'lasso2d',
      'zoomIn2d', 'zoomOut2d', 'autoScale2d', 'toggleSpikelines'
    ],
    displayModeBar: true,
    showAxisDragHandles: false
  };

  // Plotly may be loaded as PlotlyLib or window.Plotly.
  var Plt = (typeof Plotly !== 'undefined') ? Plotly
          : (typeof window !== 'undefined' && window.Plotly) ? window.Plotly : null;
  if (!Plt) {
    container.innerHTML = '<div style="padding:20px;color:#888;">Plotly is not loaded.</div>';
    return;
  }
  Plt.newPlot(container, traces, layout, config);
}

if (typeof window !== 'undefined') {
  window.plotAnteriorSegmentFrontView = plotAnteriorSegmentFrontView;
}

// Trigger callable from the « Run anterior segment reconstruction » button.
// Shows a brief progress bar (1.5 s) then switches to the Anterior Segment tab
// and renders the figure + caption.
function runAnteriorSegmentReconstruction(triggerEl) {
  // Build / find a transient progress overlay attached to the button area.
  var btnHost = triggerEl && triggerEl.parentNode ? triggerEl.parentNode : document.body;
  var prevId = '_r120ProgressOverlay';
  var old = document.getElementById(prevId);
  if (old) old.remove();

  var overlay = document.createElement('div');
  overlay.id = prevId;
  // R120b — neutral gray container + navy/magenta progress bar to match
  // « Run toric analysis » / « Run HOA impact » style.
  overlay.style.cssText = 'margin-top:10px;padding:8px 12px;background:#f8fafc;border:1px solid #e2e8f0;'
    + 'border-radius:6px;font-size:0.85em;color:#334155;';
  overlay.innerHTML = ''
    + '<div style="display:flex;align-items:center;gap:10px;">'
    +   '<div class="r120-spinner" style="width:14px;height:14px;border:2px solid #cbd5e1;border-top-color:#0f3460;border-radius:50%;animation:spinR120 0.8s linear infinite;"></div>'
    +   '<span style="color:#0f3460;"><strong>Reconstructing anterior segment</strong> &mdash; computing pose, ELP and 3D geometry…</span>'
    + '</div>'
    + '<div style="margin-top:6px;height:4px;background:#e8edf3;border-radius:2px;overflow:hidden;">'
    +   '<div id="_r120Bar" style="height:100%;width:0%;background:linear-gradient(90deg,#0f3460,#e94560);border-radius:2px;transition:width 1.4s ease-out;"></div>'
    + '</div>';
  btnHost.appendChild(overlay);

  // Inject keyframes once.
  if (!document.getElementById('_r120SpinnerKey')) {
    var st = document.createElement('style');
    st.id = '_r120SpinnerKey';
    st.textContent = '@keyframes spinR120 { from { transform: rotate(0); } to { transform: rotate(360deg); } }';
    document.head.appendChild(st);
  }

  // Animate the bar.
  requestAnimationFrame(function() {
    var bar = document.getElementById('_r120Bar');
    if (bar) bar.style.width = '100%';
  });

  // After ~1.5 s, switch to the Anterior Segment tab and render.
  setTimeout(function() {
    try {
      var tab = document.querySelector('[data-tab="tabAnteriorSegment"]');
      if (tab) tab.click();
      // Render once the tab is active.
      requestAnimationFrame(function() {
        plotAnteriorSegment(document.getElementById('anteriorSegmentContainer'));
        if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
      });
    } catch (e) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[runAnteriorSegmentReconstruction] switch error:', e && e.message);
      }
    }
  }, 1500);
}

if (typeof window !== 'undefined') {
  window.plotAnteriorSegment = plotAnteriorSegment;
  window.runAnteriorSegmentReconstruction = runAnteriorSegmentReconstruction;
  window.__AIOLSCI_R156B_resolveAnteriorSurfaceMaps = _resolveAnteriorSurfaceMaps;
  window.__AIOLSCI_R166_resolveAnteriorSurfaceMaps = _resolveAnteriorSurfaceMaps;
  window.__AIOLSCI_R176_resolveAnteriorSurfaceMaps = _resolveAnteriorSurfaceMaps;
}


// ------------------------------------------------------------
//  R113 — TOTAL CORNEAL WAVEFRONT ZERNIKE — display helpers
// ------------------------------------------------------------
// Renders the rich result returned by computeTotalCornealWavefrontZernike():
//   - 4 summary cards (RMS no-piston, HOA RMS, residual after refraction,
//     primary astig in D);
//   - TWO signed horizontal-bar histograms (LOA n≤2 and HOA n≥3) — Toric
//     Optimizer-style — so the (huge) primary astig magnitude doesn't
//     crush the HOA bars. Piston (Z₀⁰) and defocus (Z₂⁰) are excluded;
//     defocus is a refractive offset that scales with the analysis
//     diameter and dwarfs everything else.
//   - a coefficient table (mode, n, m, value µm) without an OSA column;
//   - a CSV download button.
//
// Garde-fou: this view describes the corneal-plane wavefront only.
// No IOL phase, no propagation to the IOL plane.

function _tcwzHtmlEscape(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function _tcwzFmt(value, digits) {
  if (value == null || !Number.isFinite(value)) return '—';
  return Number(value).toFixed(digits == null ? 4 : digits);
}

// Pretty Zernike mode label. Returns plain unicode (e.g. "Z₂⁺²", "Z₃⁻¹").
function _tcwzModeLabelUtf(n, m) {
  var subs = ['₀','₁','₂','₃','₄','₅','₆','₇','₈','₉'];
  var sups = ['⁰','¹','²','³','⁴','⁵','⁶','⁷','⁸','⁹'];
  function toSub(num) {
    var s = ''; var d = String(Math.abs(num)).split('');
    for (var i = 0; i < d.length; i++) s += subs[parseInt(d[i], 10)] || d[i];
    return s;
  }
  function toSup(num) {
    var s = ''; var d = String(Math.abs(num)).split('');
    for (var i = 0; i < d.length; i++) s += sups[parseInt(d[i], 10)] || d[i];
    return s;
  }
  var sign = (m > 0) ? '⁺' : (m < 0 ? '⁻' : '');
  return 'Z' + toSub(n) + sign + toSup(m);
}

// Friendly clinical name shown in tooltips and the table.
function _tcwzFriendlyLabel(n, m) {
  var aM = Math.abs(m);
  if (n === 0 && m === 0) return 'Piston';
  if (n === 1)            return 'Tilt';
  if (n === 2 && m === 0) return 'Defocus';
  if (n === 2 && aM === 2) return 'Primary astigmatism';
  if (n === 3 && aM === 1) return 'Coma';
  if (n === 3 && aM === 3) return 'Trefoil';
  if (n === 4 && m === 0) return 'Spherical aberration';
  if (n === 4 && aM === 2) return 'Secondary astigmatism';
  if (n === 4 && aM === 4) return 'Quadrafoil';
  if (n === 5 && aM === 1) return 'Secondary coma';
  if (n === 5 && aM === 3) return 'Secondary trefoil';
  if (n === 5 && aM === 5) return 'Pentafoil';
  if (n === 6 && m === 0) return 'Secondary SA';
  if (n === 6 && aM === 2) return 'Tertiary astigmatism';
  if (n === 6 && aM === 4) return 'Secondary quadrafoil';
  if (n === 6 && aM === 6) return 'Hexafoil';
  return 'Z(' + n + ',' + m + ')';
}

// Color palette aligned with Toric Optimizer (toricOptimizerTab.js R75).
function _tcwzModeColor(n) {
  if (n <= 2) return '#0f3460'; // navy — LOA dominant (astig)
  if (n === 3) return '#2563a8'; // blue — coma/trefoil
  if (n === 4) return '#4a90d9'; // light blue — SA, sec astig, quadrafoil
  return '#94a3b8';              // slate — higher orders, residual
}

// Build a horizontal signed-bar histogram (Toric Optimizer aesthetic).
// `bars` = [{ n, m, label, friendly, coeff_um }]
// `title` = chart title; `axisLabel` = µm axis caption.
function _tcwzSignedHorizontalBarChart(bars, title, axisLabel) {
  if (!Array.isArray(bars) || bars.length === 0) {
    return '<div style="background:#fff;border:1px solid #e2e8f0;border-radius:6px;padding:14px;font-size:0.82em;color:#64748b;text-align:center;">No coefficients in this group.</div>';
  }
  var amax = bars.reduce(function(a, b) { return Math.max(a, Math.abs(b.coeff_um || 0)); }, 0);
  if (!(amax > 0)) amax = 1e-6;
  // Round up to a "nice" tick (Toric Optimizer convention).
  var tickStep = (amax < 0.05) ? 0.01
              : (amax < 0.1)  ? 0.02
              : (amax < 0.5)  ? 0.05
              : (amax < 1)    ? 0.1
              : (amax < 2)    ? 0.2
              : (amax < 5)    ? 0.5
              : 1.0;
  var axisMax = Math.ceil(amax / tickStep) * tickStep;
  var nTicks = Math.round(axisMax / tickStep);

  var rowH = 22, labelW = 195, halfW = 230, padL = 8, padR = 70, padT = 28, padB = 26;
  var totalW = padL + labelW + 2 * halfW + padR;
  var totalH = padT + rowH * bars.length + padB;
  var centerX = padL + labelW + halfW;

  var svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + totalW + ' ' + totalH
          + '" width="100%" style="max-width:' + totalW + 'px; font-family:\'Segoe UI\',system-ui,sans-serif;background:#fff;border:1px solid #e2e8f0;border-radius:6px;">';

  // Title
  svg += '<text x="' + (padL + 4) + '" y="16" font-size="12" font-weight="700" fill="#0f3460">' + _tcwzHtmlEscape(title) + '</text>';

  // Gridlines + tick labels (both negative and positive sides)
  for (var t = -nTicks; t <= nTicks; t++) {
    var xv = t * tickStep;
    var x = centerX + (xv / axisMax) * halfW;
    var isZero = (t === 0);
    svg += '<line x1="' + x + '" y1="' + padT + '" x2="' + x
        + '" y2="' + (padT + rowH * bars.length) + '" stroke="' + (isZero ? '#475569' : '#e2e8f0')
        + '" stroke-width="' + (isZero ? 1 : 0.5) + '"/>';
    svg += '<text x="' + x + '" y="' + (padT + rowH * bars.length + 12)
        + '" font-size="10" fill="#64748b" text-anchor="middle">'
        + (t === 0 ? '0' : (xv > 0 ? '+' : '') + xv.toFixed(tickStep < 0.1 ? 2 : (tickStep < 1 ? 1 : 0)))
        + '</text>';
  }

  // Axis caption
  svg += '<text x="' + centerX + '" y="' + (totalH - 4)
      + '" font-size="10" fill="#64748b" text-anchor="middle" font-style="italic">'
      + _tcwzHtmlEscape(axisLabel || 'Coefficient (µm), signed') + '</text>';

  // Bars
  for (var i = 0; i < bars.length; i++) {
    var b = bars[i];
    var c = Number(b.coeff_um) || 0;
    var y = padT + i * rowH;
    var color = _tcwzModeColor(b.n);

    // Mode label (left of axis center)
    var labelTxt = b.label + '   ' + b.friendly;
    svg += '<text x="' + (padL + labelW - 8) + '" y="' + (y + rowH/2 + 4)
        + '" font-size="11" fill="#334155" font-weight="600" text-anchor="end">'
        + _tcwzHtmlEscape(labelTxt) + '</text>';

    // Bar from center to ± value
    var w = Math.abs(c) / axisMax * halfW;
    var bx, anchor, valX;
    if (c >= 0) {
      bx = centerX; anchor = 'start'; valX = centerX + w + 4;
    } else {
      bx = centerX - w; anchor = 'end'; valX = centerX - w - 4;
    }
    svg += '<rect x="' + bx + '" y="' + (y + 4) + '" width="' + Math.max(1, w)
        + '" height="' + (rowH - 8) + '" rx="2" fill="' + color + '" opacity="0.92"/>';

    // Value text just outside the bar tip
    var valTxt = (c >= 0 ? '+' : '−') + Math.abs(c).toFixed(3);
    var labelInside = w > 55;
    var vAnchor = labelInside ? (c >= 0 ? 'end' : 'start') : anchor;
    var vFill   = labelInside ? '#fff' : '#334155';
    var vXX     = labelInside ? (c >= 0 ? bx + w - 4 : bx + 4) : valX;
    svg += '<text x="' + vXX + '" y="' + (y + rowH/2 + 4)
        + '" font-size="10" fill="' + vFill + '" font-weight="600"'
        + ' text-anchor="' + vAnchor + '">' + valTxt + '</text>';
  }

  svg += '</svg>';
  return svg;
}

function _tcwzSummaryCard(title, value, unit, hint) {
  return '<div style="flex:1 1 220px;min-width:200px;background:#ffffff;border:1px solid #e2e8f0;border-radius:8px;padding:12px 14px;box-shadow:0 1px 2px rgba(15,23,42,0.04);">'
    + '<div style="font-size:0.78em;color:#64748b;text-transform:uppercase;letter-spacing:0.04em;font-weight:600;margin-bottom:4px;">' + _tcwzHtmlEscape(title) + '</div>'
    + '<div style="font-size:1.25em;color:#0f172a;font-weight:600;">' + _tcwzHtmlEscape(value) + ' <span style="font-size:0.7em;color:#475569;font-weight:500;">' + _tcwzHtmlEscape(unit || '') + '</span></div>'
    + (hint ? '<div style="font-size:0.78em;color:#64748b;margin-top:4px;">' + _tcwzHtmlEscape(hint) + '</div>' : '')
    + '</div>';
}

function displayTotalCornealWavefrontZernikeResults(container, fit) {
  if (!container) return;
  if (!fit || fit.ok === false) {
    container.innerHTML = '<p style="color:#b91c1c;font-weight:600;">' + _tcwzHtmlEscape((fit && fit.error) || 'No fit result') + '</p>';
    return;
  }

  var diam       = Number(fit.diameterMm);
  var maxOrder   = Number(fit.maxOrder);
  // R114 — fix: the module exposes `nPts`, not `nFitPoints`. The previous
  // mis-spell silently showed "—" for the number of fit points even when
  // the fit was perfectly valid.
  var nPts       = Number(fit.nPts != null ? fit.nPts : fit.nFitPoints);
  var rmsNoPist  = Number(fit.rmsNonPiston_um);
  var rmsHOA     = Number(fit.rmsHOA_um);
  var rmsResid   = Number(fit.rmsResidual_um);
  var primaryAst = fit.primaryAstig || {};
  var rows       = Array.isArray(fit.rows) ? fit.rows : [];
  var orderRms   = Array.isArray(fit.orderRms) ? fit.orderRms : [];

  // ── Header / provenance line ──
  var headerHtml = '<div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:6px;padding:10px 14px;margin-bottom:12px;font-size:0.85em;color:#1e3a8a;line-height:1.5;">'
    + '<strong>Total corneal wavefront, corneal plane.</strong> '
    + 'Diameter: <strong>' + _tcwzFmt(diam, 2) + ' mm</strong>. '
    + 'Max radial order: <strong>n ≤ ' + maxOrder + '</strong>. '
    + 'Fit grid points: <strong>' + (Number.isFinite(nPts) ? nPts : '—') + '</strong>. '
    + 'Model: <strong>' + _tcwzHtmlEscape(fit.corneaModel || 'unknown') + '</strong>. '
    + (fit.wavefrontReference ? 'Reference: <strong>' + _tcwzHtmlEscape(fit.wavefrontReference) + '</strong>. ' : '')
    + 'No IOL OPD applied.'
    + '</div>';

  // ── Summary cards ──
  var astigCard;
  if (primaryAst && Number.isFinite(primaryAst.cylinder_D)) {
    astigCard = _tcwzSummaryCard(
      'Primary astigmatism (Z₂±²)',
      _tcwzFmt(Math.abs(primaryAst.cylinder_D), 2),
      'D @ ' + _tcwzFmt(primaryAst.axis_deg, 1) + '°',
      'cyl = 4·√6 · |Z₂±²| / r²'
    );
  } else {
    astigCard = _tcwzSummaryCard('Primary astigmatism (Z₂±²)', '—', '', 'no Z₂±² in fit');
  }

  // R113c — surface the signed primary spherical aberration coefficient
  // (Z₄⁰) on its own card. SA is the most diagnostic single HOA term, and
  // its sign matters clinically (negative SA = under-corrected / hyperprolate,
  // positive SA = positive corneal SA, typical of normal corneas).
  //
  // R114 — wording softened: the +0.20…+0.30 µm "normal cornea" range only
  // applies to averaged clinical populations on real corneas at 6 mm.
  // A synthetic biconic with explicit Q and no posterior compensation can
  // legitimately fall outside this range without being numerically wrong.
  var sa40Row = rows.filter(function(r) { return r.n === 4 && r.m === 0; })[0] || null;
  var sa40Card;
  if (sa40Row && Number.isFinite(sa40Row.coeff_um)) {
    var sa40 = Number(sa40Row.coeff_um);
    var sign = (sa40 >= 0) ? '+' : '−';
    sa40Card = _tcwzSummaryCard(
      'Primary spherical (Z₄⁰)',
      sign + Math.abs(sa40).toFixed(4),
      'µm (signed)',
      (fit.corneaModel === 'raytrace'
        ? 'flat-plane raytrace: propagation diagnostic, not directly comparable to clinical corneal SA'
        : 'clinical corneal SA at 6 mm is commonly about +0.20…+0.30 µm; biconic models may differ')
    );
  } else {
    sa40Card = _tcwzSummaryCard('Primary spherical (Z₄⁰)', '—', '', 'no Z₄⁰ fitted');
  }

  // R114 — Defocus card. The total corneal wavefront naturally carries a
  // very large Z₂⁰ (tens of microns on 6 mm) which is just the corneal
  // refractive power, not an "irregularity". We surface it with its sign
  // AND its dioptric equivalent so the user doesn't read it as HOA.
  // Conversion (OSA): Z₂⁰ (µm) → equivalent defocus in dioptres
  //   D ≈ 4·√3 · Z₂⁰[µm] / R[mm]²   (R = pupil radius)
  //   sign convention: clinical W convention (positive = converging).
  var defocusRow = rows.filter(function(r) { return r.n === 2 && r.m === 0; })[0] || null;
  var defocusCard;
  if (defocusRow && Number.isFinite(defocusRow.coeff_um) && Number.isFinite(diam) && diam > 0) {
    var z20 = Number(defocusRow.coeff_um);
    var Rmm = diam / 2;
    var dioptre = 4 * Math.sqrt(3) * z20 / (Rmm * Rmm);  // µm × 1e-3 mm/µm × 1/mm² = 1/mm (per metre when … see note)
    // Conversion factor: Z₂⁰ in µm = 1e-3 mm. D in 1/m = 1e3·dioptre_mm.
    // Net: D = 4·√3 · (Z₂⁰[µm]) / R[mm]² with the µm→mm and mm⁻¹→m⁻¹ canceling.
    var sign2 = (z20 >= 0) ? '+' : '−';
    defocusCard = _tcwzSummaryCard(
      'Defocus (Z₂⁰)',
      sign2 + Math.abs(z20).toFixed(3),
      'µm  →  ' + (dioptre >= 0 ? '+' : '−') + Math.abs(dioptre).toFixed(2) + ' D eq.',
      'total corneal wavefront carries the corneal power, not an irregularity'
    );
  } else {
    defocusCard = _tcwzSummaryCard('Defocus (Z₂⁰)', '—', '', 'no Z₂⁰ fitted');
  }

  // R114 — fix the misleading hint: the residual reported by the module is
  // the residual AFTER fitting ALL the displayed modes (the modal residual
  // of the OLS fit), not the residual after removing only defocus + astig.
  var cardsHtml = '<div style="display:flex;flex-wrap:wrap;gap:10px;margin-bottom:14px;">'
    + _tcwzSummaryCard('RMS (no piston)', _tcwzFmt(rmsNoPist, 4), 'µm', 'all fitted modes except Z₀⁰')
    + _tcwzSummaryCard('RMS HOA',         _tcwzFmt(rmsHOA, 4),    'µm', 'orders n ≥ 3')
    + _tcwzSummaryCard('Fit residual RMS', _tcwzFmt(rmsResid, 4), 'µm', 'OPD points minus fitted basis (all modes)')
    + defocusCard
    + astigCard
    + sa40Card
    + '</div>';

  // ── Per-order RMS strip ──
  var orderStrip = '';
  if (orderRms.length) {
    orderStrip = '<div style="background:#ffffff;border:1px solid #e2e8f0;border-radius:8px;padding:8px 12px;margin-bottom:14px;display:flex;flex-wrap:wrap;gap:14px;font-size:0.85em;color:#0f172a;">'
      + '<span style="color:#475569;font-weight:600;">Per-order RMS (µm):</span>';
    orderRms.forEach(function(rr) {
      orderStrip += '<span><strong>n=' + rr.n + ':</strong> ' + _tcwzFmt(rr.rms_um, 4) + '</span>';
    });
    orderStrip += '</div>';
  }

  // ── Histograms (LOA + HOA, signed bars, Toric Optimizer aesthetic) ──
  // Exclude piston (Z₀⁰) and defocus (Z₂⁰): defocus is a refractive offset
  // that scales with the analysis diameter and would crush every other bar.
  // Tilts (Z₁±¹) are kept inside the LOA panel for completeness.
  var enrichedRows = rows
    .filter(function(r) { return !(r.n === 0 && r.m === 0) && !(r.n === 2 && r.m === 0); })
    .map(function(r) {
      return {
        n: r.n,
        m: r.m,
        coeff_um: r.coeff_um,
        label: _tcwzModeLabelUtf(r.n, r.m),
        friendly: _tcwzFriendlyLabel(r.n, r.m)
      };
    });

  var loaBars = enrichedRows.filter(function(r) { return r.n <= 2; });
  var hoaBars = enrichedRows.filter(function(r) { return r.n >= 3; });

  var histHtml = ''
    + '<div style="display:grid;grid-template-columns:1fr;gap:14px;margin-bottom:14px;">'
    +   '<div style="overflow-x:auto;">'
    +     _tcwzSignedHorizontalBarChart(
            loaBars,
            'Low-order aberrations (n ≤ 2)  —  piston + defocus excluded',
            'Coefficient (µm), signed'
          )
    +   '</div>'
    +   '<div style="overflow-x:auto;">'
    +     _tcwzSignedHorizontalBarChart(
            hoaBars,
            'Higher-order aberrations (n ≥ 3)',
            'Coefficient (µm), signed'
          )
    +   '</div>'
    + '</div>';

  // ── Coefficient table (no OSA column; Mode label is more readable) ──
  var tableRows = rows.map(function(r, i) {
    var rowBg = (i % 2 === 0) ? '#ffffff' : '#f8fafc';
    var modeLbl = _tcwzModeLabelUtf(r.n, r.m);
    var friendly = _tcwzFriendlyLabel(r.n, r.m);
    return '<tr style="background:' + rowBg + ';border-bottom:1px solid #e4e7ec;">'
      + '<td style="padding:4px 10px;font-family:monospace;font-weight:600;color:#0f3460;">' + _tcwzHtmlEscape(modeLbl) + '</td>'
      + '<td style="padding:4px 10px;color:#334155;">' + _tcwzHtmlEscape(friendly) + '</td>'
      + '<td style="padding:4px 10px;text-align:center;color:#475569;">' + r.n + '</td>'
      + '<td style="padding:4px 10px;text-align:center;color:#475569;">' + r.m + '</td>'
      + '<td style="padding:4px 10px;text-align:right;font-family:monospace;font-weight:600;">' + _tcwzFmt(r.coeff_um, 5) + '</td>'
      + '</tr>';
  }).join('');
  var tableHtml = '<div style="max-height:360px;overflow:auto;border:1px solid #e2e8f0;border-radius:6px;">'
    + '<table style="width:100%;border-collapse:collapse;font-size:0.88em;">'
    + '<thead style="background:#f0f4fa;color:#0f3460;position:sticky;top:0;border-bottom:2px solid #0f3460;">'
    + '<tr>'
    +   '<th style="padding:8px 10px;text-align:left;font-weight:700;">Mode</th>'
    +   '<th style="padding:8px 10px;text-align:left;font-weight:700;">Aberration</th>'
    +   '<th style="padding:8px 10px;text-align:center;font-weight:700;">n</th>'
    +   '<th style="padding:8px 10px;text-align:center;font-weight:700;">m</th>'
    +   '<th style="padding:8px 10px;text-align:right;font-weight:700;">Coeff (µm)</th>'
    + '</tr></thead><tbody>' + tableRows + '</tbody></table></div>';

  // ── CSV download button ──
  var btnHtml = '<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;">'
    + '<button id="tcwzCsvBtn" type="button" style="padding:6px 14px;border-radius:6px;border:1px solid #1d4ed8;background:#1d4ed8;color:white;font-weight:600;cursor:pointer;">Download CSV</button>'
    + '</div>';

  container.innerHTML = headerHtml + cardsHtml + orderStrip + histHtml + tableHtml + btnHtml;

  var btn = container.querySelector('#tcwzCsvBtn');
  if (btn) {
    btn.addEventListener('click', function() {
      try {
        if (typeof downloadTotalCornealWavefrontZernikeCSV === 'function') {
          downloadTotalCornealWavefrontZernikeCSV(fit);
        } else if (typeof buildTotalCornealWavefrontZernikeCSV === 'function') {
          var csv = buildTotalCornealWavefrontZernikeCSV(fit);
          var blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
          var url  = URL.createObjectURL(blob);
          var a = document.createElement('a');
          a.href = url; a.download = 'total_corneal_wavefront_zernike.csv';
          document.body.appendChild(a); a.click(); document.body.removeChild(a);
          URL.revokeObjectURL(url);
        }
      } catch (e) {
        console.error('[R113] CSV download failed:', e);
      }
    });
  }
}

// ------------------------------------------------------------
//  ZERNIKE RESULT DISPLAY
// ------------------------------------------------------------
function displayZernikeResults(container, result) {
  const {
    results, hoaRms, totalRms, diamMm, nPts,
    corneaModel, removePTD, ptdCoeff
  } = result;

  let html = `<div style="font-size:0.9em;margin-bottom:12px;color:#555;">`;
  html += `Pupil diameter: ${diamMm} mm | Valid points: ${nPts} | Model: ${corneaModel} | Total RMS: ${totalRms.toFixed(4)} \u00b5m | HOA RMS: ${hoaRms.toFixed(4)} \u00b5m`;
  html += `</div>`;

  if (removePTD && ptdCoeff) {
    html += `<div style="font-size:0.85em;margin-bottom:10px;color:#444;">`;
    html += `Removed PTD before decomposition: piston=${ptdCoeff[0].toFixed(4)} \u00b5m, tiltX=${ptdCoeff[1].toFixed(4)}, tiltY=${ptdCoeff[2].toFixed(4)}, defocus=${ptdCoeff[3].toFixed(4)} \u00b5m/mm\u00b2`;
    html += `</div>`;
  }

  const rowsToDisplay = removePTD
    ? results.filter(r => !(r.n === 0 || r.n === 1 || (r.n === 2 && r.m === 0)))
    : results;

  const aberrationNames = {
    'Z(0,0)':  'Piston',
    'Z(1,\u00b11)': 'Tilt',
    'Z(2,0)':  'Defocus',
    'Z(2,\u00b12)': 'Astigmatism',
    'Z(3,\u00b11)': 'Coma',
    'Z(3,\u00b13)': 'Trefoil',
    'Z(4,0)':  'Spherical Aberration (SA)',
    'Z(4,\u00b12)': 'Secondary Astigmatism',
    'Z(4,\u00b14)': 'Quadrafoil',
    'Z(5,\u00b11)': 'Secondary Coma',
    'Z(5,\u00b13)': 'Secondary Trefoil',
    'Z(5,\u00b15)': 'Pentafoil',
    'Z(6,0)':  'Secondary SA',
    'Z(6,\u00b12)': 'Tertiary Astigmatism',
    'Z(6,\u00b14)': 'Secondary Quadrafoil',
    'Z(6,\u00b16)': 'Hexafoil'
  };

  html += `<table style="width:100%;border-collapse:collapse;font-size:0.85em;">`;
  html += `<thead style="background:#f0f4fa;border-bottom:2px solid #0f3460;">`;
  html += `<tr style="border-bottom:1px solid #e4e7ec;">`;
  html += `<th style="padding:8px;text-align:left;color:#0f3460;font-weight:700;">Aberration</th>`;
  html += `<th style="padding:8px;text-align:center;color:#0f3460;font-weight:700;">n,m</th>`;
  html += `<th style="padding:8px;text-align:right;color:#0f3460;font-weight:700;">Magnitude (\u00b5m)</th>`;
  html += `<th style="padding:8px;text-align:right;color:#0f3460;font-weight:700;">Axis (\u00b0)</th>`;
  html += `<th style="padding:8px;text-align:right;color:#0f3460;font-weight:700;">RMS (\u00b5m)</th>`;
  html += `</tr></thead><tbody>`;

  rowsToDisplay.forEach((r, idx) => {
    const rowBg = (idx % 2 === 0) ? '#fff' : '#f8f9fa';
    const friendly = aberrationNames[r.name] || r.name;

    html += `<tr style="background:${rowBg};border-bottom:1px solid #e4e7ec;">`;
    html += `<td style="padding:8px;text-align:left;">${friendly}</td>`;
    html += `<td style="padding:8px;text-align:center;font-family:monospace;">${r.name}</td>`;
    html += `<td style="padding:8px;text-align:right;font-weight:600;">${r.magnitude.toFixed(4)}</td>`;
    html += `<td style="padding:8px;text-align:right;">${r.axis === null ? '\u2014' : r.axis.toFixed(1)}</td>`;
    html += `<td style="padding:8px;text-align:right;">${r.rms.toFixed(4)}</td>`;
    html += `</tr>`;
  });

  html += `</tbody></table>`;
  container.innerHTML = html;
}


function plot3DCorneaIOL(container, pentacamData, frontResidUm, backResidUm, pachymetryMap, extOpts) {
  // R121c — `extOpts` (optional): { extraTraces, layoutOverrides, titleSuffix,
  // skipToolbar } lets callers (e.g. plotEyeGlobeView) reuse this anterior-
  // segment renderer and overlay extra geometry (sclera sphere, fovea, …).
  const front = pentacamData.front;
  const backRel = pentacamData.backRelFront;

  // R118b — view-mode selector. Anatomical = physically-scaled axes
  // (1 µm in Z looks like 1 µm in X/Y). Schematic = Z stretched 2× so
  // the cornea optic and IOL appear thicker for teaching.
  // The choice is persisted on the container element so a re-render
  // (e.g. on pupil-size change) preserves the user's preference.
  let viewMode = container.__r118bViewMode || 'anatomical';
  const _skipToolbar = !!(extOpts && extOpts.skipToolbar);
  // Build the toolbar once (unless caller asks to skip).
  if (!_skipToolbar && !container.__r118bToolbarBuilt) {
    const toolbar = document.createElement('div');
    toolbar.style.cssText = 'display:flex;gap:14px;align-items:center;font-size:0.85em;margin:0 0 6px 6px;color:#334155;';
    toolbar.innerHTML = '<strong style="color:#0f3460;">View:</strong>'
      + '<label style="cursor:pointer;"><input type="radio" name="r118bMode" value="anatomical"' + (viewMode === 'anatomical' ? ' checked' : '') + '> Anatomical (physical scale)</label>'
      + '<label style="cursor:pointer;"><input type="radio" name="r118bMode" value="schematic"'  + (viewMode === 'schematic'  ? ' checked' : '') + '> Schematic (Z stretched)</label>';
    toolbar.querySelectorAll('input[name="r118bMode"]').forEach(function(r) {
      r.addEventListener('change', function() {
        container.__r118bViewMode = r.value;
        // Remove the plotted div (next sibling) and re-render.
        const plotDiv = toolbar.nextSibling;
        if (plotDiv && plotDiv.parentNode) plotDiv.parentNode.removeChild(plotDiv);
        plot3DCorneaIOL(container, pentacamData, frontResidUm, backResidUm, pachymetryMap);
      });
    });
    container.appendChild(toolbar);
    container.__r118bToolbarBuilt = true;
  } else if (!_skipToolbar) {
    // Refresh viewMode from existing radios.
    const checked = container.querySelector('input[name="r118bMode"]:checked');
    if (checked) viewMode = checked.value;
  }
  // Each render appends a dedicated plot div sibling to the toolbar.
  const plotDiv = document.createElement('div');
  container.appendChild(plotDiv);

  // R117 — pull patient-specific pose (κ, IOL decentration, IOL tilt, ELP)
  // when available. Falls back to a generic centred IOL for synthetic
  // corneas or when biometry is incomplete. The pose values use the
  // eye-frame convention from the Patient-specific orientation panel
  // (+X = temporal, +Y = superior; OS/OD flip already applied upstream).
  let pose = (extOpts && extOpts.poseOverride) ? extOpts.poseOverride : null;
  if (!pose) {
    try {
      pose = _cvResolveRenderPose();
    } catch (_) {}
  }
  // Keep the anatomical landmarks and the IOL render pose conceptually
  // separate so future positioning tools cannot move the cornea/pupil frame.
  const iolRenderPose = (extOpts && extOpts.iolPoseOverride)
    ? extOpts.iolPoseOverride : pose;

  // Pupil diameter from the simulation UI; used to draw the iris ring.
  let pupilDiamMm = 3.5;
  try {
    const elPup = document.getElementById('cfgPupilDiamMm') || document.getElementById('pupilDiameter');
    const vPup = elPup && Number(elPup.value);
    if (Number.isFinite(vPup) && vPup > 0) pupilDiamMm = vPup;
  } catch (_) {}
  // A panel-local optical replay may intentionally use a pupil different
  // from the page-wide configuration. The explicit caller value therefore
  // has final precedence over the DOM fallback.
  if (extOpts && Number.isFinite(Number(extOpts.pupilDiameterMm))
      && Number(extOpts.pupilDiameterMm) > 0) {
    pupilDiamMm = Number(extOpts.pupilDiameterMm);
  }

  // Jet colorscale
  const JET = [[0,'rgb(0,0,131)'],[0.125,'rgb(0,60,170)'],[0.25,'rgb(5,255,255)'],
    [0.375,'rgb(0,255,0)'],[0.5,'rgb(128,255,0)'],[0.625,'rgb(255,255,0)'],
    [0.75,'rgb(255,170,0)'],[0.875,'rgb(255,60,0)'],[1,'rgb(128,0,0)']];

  // AItoric optical-plane overlay.  This is the transmitted OPD of the
  // corrective cylinder only; it never changes the anatomical IOL envelope.
  const _iolWavefrontMap = extOpts && extOpts.iolWavefrontMap;
  function _sampleIOLWavefrontMap(lx, ly) {
    if (!_iolWavefrontMap) return NaN;
    if (typeof _iolWavefrontMap.sample === 'function') {
      const q = Number(_iolWavefrontMap.sample(lx, ly));
      return Number.isFinite(q) ? q : NaN;
    }
    const mx = _iolWavefrontMap.x, my = _iolWavefrontMap.y;
    const mz = _iolWavefrontMap.z || _iolWavefrontMap.w;
    const nx = Number(_iolWavefrontMap.nx) || (mx && mx.length) || 0;
    const ny = Number(_iolWavefrontMap.ny) || (my && my.length) || 0;
    if (!mx || !my || !mz || nx < 2 || ny < 2) return NaN;
    const x0 = Number(mx[0]), x1 = Number(mx[nx - 1]);
    const y0 = Number(my[0]), y1 = Number(my[ny - 1]);
    const dx = (x1 - x0) / (nx - 1), dy = (y1 - y0) / (ny - 1);
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || dx === 0 || dy === 0) return NaN;
    let fx = (lx - x0) / dx, fy = (ly - y0) / dy;
    if (fx < -1e-9 || fy < -1e-9 || fx > nx - 1 + 1e-9 || fy > ny - 1 + 1e-9) return NaN;
    fx = Math.max(0, Math.min(nx - 1, fx));
    fy = Math.max(0, Math.min(ny - 1, fy));
    const ix = Math.min(nx - 2, Math.floor(fx));
    const iy = Math.min(ny - 2, Math.floor(fy));
    const tx = fx - ix, ty = fy - iy;
    function at(xi, yi) {
      const row = Array.isArray(mz[0]) ? mz[yi] : null;
      const v = Number(row ? row[xi] : mz[yi * nx + xi]);
      return Number.isFinite(v) ? v : NaN;
    }
    const v00 = at(ix, iy), v10 = at(ix + 1, iy);
    const v01 = at(ix, iy + 1), v11 = at(ix + 1, iy + 1);
    if (![v00, v10, v01, v11].every(Number.isFinite)) return NaN;
    return (1 - tx) * (1 - ty) * v00 + tx * (1 - ty) * v10
      + (1 - tx) * ty * v01 + tx * ty * v11;
  }

  // R151d/R151g — display frame for the Anterior Segment tab. Corneal arrays remain
  // raw topographer data for computations; their displayed X is flipped to an
  // examiner-facing en-face frame. Pose values are eye-frame (+X temporal) and
  // are converted side-aware exactly once at the rendering boundary.
  const sceneEyeSide = _cvEyeSideCanonical((pose && pose.eyeSide)
    || pentacamData.eyeSide || (pentacamData.metadata && (pentacamData.metadata.eye || pentacamData.metadata.eyeSide)) || null);
  function _xRawToCorneaDisplay(x) { return _cvXRawToEnFaceDisplay(x); }
  function _xDisplayToCorneaRaw(x) { return _cvXEnFaceDisplayToRaw(x); }
  function _xEyeToCorneaDisplay(x) { return _cvXEyeToEnFaceDisplayForSide(x, sceneEyeSide); }
  function _xVectorEyeToCorneaDisplay(x) { return _cvXVectorEyeToEnFaceDisplayForSide(x, sceneEyeSide); }

  // Subsample to ~60×60 for 3D performance, clip to 5.5mm radius
  const step = Math.max(1, Math.floor(front.nx / 60));
  const clipR = 5.5;
  const xs = [], ys = [];
  for (let i = 0; i < front.nx; i += step) xs.push(_xRawToCorneaDisplay(front.x[i]));
  for (let i = 0; i < front.ny; i += step) ys.push(front.y[i]);

  // R119 — Build the posterior surface used by the 3-D scene through an
  // explicit resolver.  The 3-D drawing must represent the anatomical shell,
  // not blindly add whatever array happens to be named backRelFront.  Prefer
  // a measured pachymetry map when available, then a measured absolute back
  // surface, then the posterior-relative thickness fallback.
  function _surfCompatible(a, b) {
    return !!(a && b && a.x && a.y && b.x && b.y
      && a.nx === b.nx && a.ny === b.ny
      && a.x.length === b.x.length && a.y.length === b.y.length);
  }
  function _finiteInRange(v, lo, hi) { return Number.isFinite(v) && v >= lo && v <= hi; }
  function _buildBackAbsFor3D() {
    const N = front.nx * front.ny;
    const backAbs = new Float64Array(N);
    const thickness = new Float64Array(N);
    let nPachy = 0, nBack = 0, nRel = 0;
    const hasPachy = _surfCompatible(front, pachymetryMap) && pachymetryMap && pachymetryMap.z;
    const hasBackAbs = _surfCompatible(front, pentacamData.back) && pentacamData.back && pentacamData.back.z;
    const hasBackRel = _surfCompatible(front, backRel) && backRel && backRel.z;
    for (let i = 0; i < N; i++) {
      const fz = front.z[i];
      if (!Number.isFinite(fz)) { backAbs[i] = NaN; thickness[i] = NaN; continue; }
      let tMm = NaN;
      if (hasPachy) {
        const pUm = pachymetryMap.z[i];
        if (_finiteInRange(pUm, 250, 1300)) { tMm = pUm / 1000.0; nPachy++; }
      }
      if (!Number.isFinite(tMm) && hasBackAbs) {
        const bz = pentacamData.back.z[i];
        const t = Number.isFinite(bz) ? (bz - fz) : NaN;
        if (_finiteInRange(t, 0.25, 1.50)) { tMm = t; nBack++; }
      }
      if (!Number.isFinite(tMm) && hasBackRel) {
        const br = backRel.z[i];
        if (_finiteInRange(br, 0.25, 1.50)) { tMm = br; nRel++; }
      }
      thickness[i] = tMm;
      backAbs[i] = Number.isFinite(tMm) ? fz + tMm : NaN;
    }
    let source = 'posterior-relative thickness';
    if (nPachy >= Math.max(nBack, nRel) && nPachy > 0) source = 'pachymetry map';
    else if (nBack >= nRel && nBack > 0) source = 'absolute posterior surface';
    const vals = [];
    for (let i = 0; i < thickness.length; i++) if (Number.isFinite(thickness[i])) vals.push(thickness[i]);
    vals.sort(function(a,b){ return a-b; });
    function q(p) { if (!vals.length) return NaN; return vals[Math.min(vals.length - 1, Math.max(0, Math.round(p * (vals.length - 1))))]; }
    return {
      surf: { x: front.x, y: front.y, z: backAbs, nx: front.nx, ny: front.ny },
      thicknessMm: thickness,
      source: source,
      stats: { n: vals.length, min: q(0), p50: q(0.50), p95: q(0.95), max: q(1) }
    };
  }
  const back3D = _buildBackAbsFor3D();
  const backAbsSurf3D = back3D.surf;

  const _colorMode = (extOpts && extOpts.surfaceColorMode) || 'elevation';
  const _colorUnit = (_colorMode === 'elevation') ? 'µm' : 'D';
  const _colorLabel = (_colorMode === 'elevation') ? 'elev vs BFS'
                    : (_colorMode === 'axial')     ? 'axial curvature'
                    : (_colorMode === 'tangential') ? 'tangential curvature'
                    : 'value';
  function _surfaceColorFallback(isBack) {
    if (_colorMode === 'elevation') return 0;
    return isBack ? -7.0 : 45.0;
  }
  function _surfaceColorAt(map, ix0, iy0, isBack) {
    var fallback = _surfaceColorFallback(isBack);
    var nxC = front.nx, nyC = front.ny;
    function _numColor(v) {
      if (v == null || v === '') return NaN;
      if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
      if (typeof v === 'string') {
        var n = Number(v.replace(',', '.'));
        return Number.isFinite(n) ? n : NaN;
      }
      var q = Number(v);
      return Number.isFinite(q) ? q : NaN;
    }
    function ok(v) {
      v = _numColor(v);
      if (!Number.isFinite(v)) return false;
      return !(_colorMode !== 'elevation' && Math.abs(v) < 1e-8);
    }
    function val(v) {
      v = _numColor(v);
      return ok(v) ? v : NaN;
    }
    function _arrayValueAt(arr, ix, iy) {
      if (!arr || !arr.length) return NaN;
      if (ix < 0 || iy < 0 || ix >= nxC || iy >= nyC) return NaN;
      return val(arr[iy * nxC + ix]);
    }
    function _arrayNearest(arr) {
      var v0 = _arrayValueAt(arr, ix0, iy0);
      if (Number.isFinite(v0)) return v0;
      for (var rr = 1; rr <= 8; rr++) {
        for (var dy = -rr; dy <= rr; dy++) {
          for (var dx = -rr; dx <= rr; dx++) {
            if (Math.max(Math.abs(dx), Math.abs(dy)) !== rr) continue;
            var vv = _arrayValueAt(arr, ix0 + dx, iy0 + dy);
            if (Number.isFinite(vv)) return vv;
          }
        }
      }
      return NaN;
    }
    function _nativeMapValueAt(m, fxq, fyq) {
      var nxM = m && Number(m.nx), nyM = m && Number(m.ny);
      var z = m && m.z;
      if (!z || !nxM || !nyM || nxM < 2 || nyM < 2) return NaN;
      function at(ix, iy) {
        if (ix < 0 || iy < 0 || ix >= nxM || iy >= nyM) return NaN;
        return val(z[iy * nxM + ix]);
      }
      function nearest(cx, cy, radius) {
        cx = Math.max(0, Math.min(nxM - 1, Math.round(cx)));
        cy = Math.max(0, Math.min(nyM - 1, Math.round(cy)));
        for (var rr = 0; rr <= radius; rr++) {
          for (var dy = -rr; dy <= rr; dy++) {
            for (var dx = -rr; dx <= rr; dx++) {
              if (Math.max(Math.abs(dx), Math.abs(dy)) !== rr) continue;
              var vv = at(cx + dx, cy + dy);
              if (Number.isFinite(vv)) return vv;
            }
          }
        }
        return NaN;
      }
      var ix = Math.floor(fxq), iy = Math.floor(fyq);
      if (ix < 0 || iy < 0 || ix >= nxM - 1 || iy >= nyM - 1) return nearest(fxq, fyq, 10);
      var tx = fxq - ix, ty = fyq - iy;
      var v00 = at(ix, iy), v10 = at(ix + 1, iy), v01 = at(ix, iy + 1), v11 = at(ix + 1, iy + 1);
      var w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
      var sum = 0, wsum = 0;
      if (Number.isFinite(v00)) { sum += w00 * v00; wsum += w00; }
      if (Number.isFinite(v10)) { sum += w10 * v10; wsum += w10; }
      if (Number.isFinite(v01)) { sum += w01 * v01; wsum += w01; }
      if (Number.isFinite(v11)) { sum += w11 * v11; wsum += w11; }
      if (wsum > 0) return sum / wsum;
      return nearest(fxq, fyq, 8);
    }
    function _nativeMapSample(m) {
      var nxM = m && Number(m.nx), nyM = m && Number(m.ny);
      if (!m || !nxM || !nyM) return NaN;
      var xq = front.x[ix0], yq = front.y[iy0];
      var useCoord = false, fxq = NaN, fyq = NaN;
      if (m.x && m.y && m.x.length === nxM && m.y.length === nyM) {
        var mx0 = _numColor(m.x[0]), mx1 = _numColor(m.x[nxM - 1]);
        var my0 = _numColor(m.y[0]), my1 = _numColor(m.y[nyM - 1]);
        var dxM = (mx1 - mx0) / (nxM - 1);
        var dyM = (my1 - my0) / (nyM - 1);
        var minMX = Math.min(mx0, mx1), maxMX = Math.max(mx0, mx1);
        var minMY = Math.min(my0, my1), maxMY = Math.max(my0, my1);
        var minFX = Math.min(front.x[0], front.x[nxC - 1]), maxFX = Math.max(front.x[0], front.x[nxC - 1]);
        var minFY = Math.min(front.y[0], front.y[nyC - 1]), maxFY = Math.max(front.y[0], front.y[nyC - 1]);
        var ovX = Math.max(0, Math.min(maxMX, maxFX) - Math.max(minMX, minFX));
        var ovY = Math.max(0, Math.min(maxMY, maxFY) - Math.max(minMY, minFY));
        var spanFX = Math.max(1e-9, maxFX - minFX), spanFY = Math.max(1e-9, maxFY - minFY);
        var ctrMX = 0.5 * (minMX + maxMX), ctrMY = 0.5 * (minMY + maxMY);
        var ctrFX = 0.5 * (minFX + maxFX), ctrFY = 0.5 * (minFY + maxFY);
        var spanMX = Math.max(1e-9, maxMX - minMX), spanMY = Math.max(1e-9, maxMY - minMY);
        var spanRatioX = spanMX / spanFX, spanRatioY = spanMY / spanFY;
        var centresCompatible = Math.abs(ctrMX - ctrFX) / spanFX < 0.35
                             && Math.abs(ctrMY - ctrFY) / spanFY < 0.35;
        var spansCompatible = spanRatioX > 0.35 && spanRatioX < 1.75
                           && spanRatioY > 0.35 && spanRatioY < 1.75;
        if (Number.isFinite(dxM) && Number.isFinite(dyM) && dxM !== 0 && dyM !== 0
            && ovX / spanFX > 0.25 && ovY / spanFY > 0.25
            && centresCompatible && spansCompatible) {
          fxq = (xq - mx0) / dxM;
          fyq = (yq - my0) / dyM;
          useCoord = true;
        }
      }
      var v = useCoord ? _nativeMapValueAt(m, fxq, fyq) : NaN;
      if (Number.isFinite(v)) return v;
      // Last-resort but clinically safer than a uniform fallback: if the native
      // curvature axes are not commensurate with the elevation grid, map by
      // normalized matrix coordinates. This mirrors the Cornea-tab heatmap
      // behaviour and prevents Plotly from receiving a constant cmin colour.
      var fxIdx = (nxC > 1) ? ix0 * (nxM - 1) / (nxC - 1) : 0;
      var fyIdx = (nyC > 1) ? iy0 * (nyM - 1) / (nyC - 1) : 0;
      return _nativeMapValueAt(m, fxIdx, fyIdx);
    }

    if (map && map.__aiolsciSurfaceColorMap) {
      var mv = _nativeMapSample(map);
      return Number.isFinite(mv) ? mv : fallback;
    }
    var av = _arrayNearest(map);
    return Number.isFinite(av) ? av : fallback;
  }

  // Build front surface: z = -elevation*1000 (negate for convex-up), color = selected overlay map
  // R192/R193 — outside the circular clip we push NULL for both Z and
  // colour AND keep Plotly connectgaps disabled on the corneal surfaces.
  // R192 only pushed nulls; however the traces still had connectgaps:true,
  // which explicitly tells Plotly to interpolate across those null vertices.
  // That can rebuild a rectangular surface over the full x/y grid and tint it
  // near the middle of JET (green/yellow) around the circular cornea.  The
  // fix is therefore two-part: null outside the anatomical disc, and no gap
  // connection for anterior/posterior corneal surfaces.
  const zFront = [], colorFront = [];
  for (let iy = 0; iy < front.ny; iy += step) {
    const rowZ = [], rowC = [];
    for (let ix = 0; ix < front.nx; ix += step) {
      const xv = front.x[ix], yv = front.y[iy];
      if (Math.hypot(xv, yv) > clipR) { rowZ.push(null); rowC.push(null); continue; }
      const zv = front.z[iy * front.nx + ix];
      rowZ.push(Number.isFinite(zv) ? -zv * 1000 : null); // mm -> µm, negated
      rowC.push(_surfaceColorAt(frontResidUm, ix, iy, false));
    }
    zFront.push(rowZ);
    colorFront.push(rowC);
  }

  // Build back surface from the resolved anatomical posterior surface.
  const zBack = [], colorBack = [];
  for (let iy = 0; iy < front.ny; iy += step) {
    const rowZ = [], rowC = [];
    for (let ix = 0; ix < front.nx; ix += step) {
      const xv = front.x[ix], yv = front.y[iy];
      if (Math.hypot(xv, yv) > clipR) { rowZ.push(null); rowC.push(null); continue; }
      const bv = backAbsSurf3D.z[iy * front.nx + ix];
      rowZ.push(Number.isFinite(bv) ? -bv * 1000 : null);
      rowC.push(_surfaceColorAt(backResidUm, ix, iy, true));
    }
    zBack.push(rowZ);
    colorBack.push(rowC);
  }

  // Color scale bounds. R142/R147 — depending on surfaceColorMode:
  //   'elevation' (default): FIXED symmetric ±75 µm — matches the 2D heatmap
  //     of the Cornea tab. Dynamic min/max was getting blown up by outliers
  //     at the disc edge (saw +435, +665 µm on KC demos) → whole surface
  //     mapped to the centre of the JET scale = uniformly green.
  //   'axial'/'tangential' : P2..P98 percentiles to ignore outliers + sane
  //     defaults (30..60 D anterior, −8..−5 D posterior typical).
  // _colorMode/_colorUnit/_colorLabel are resolved before building the
  // surface arrays because R166 needs them while filling finite colours for
  // Plotly's subsampled surface vertices.
  const fFlat = colorFront.flat().filter(Number.isFinite);
  const bFlat = colorBack.flat().filter(Number.isFinite);
  function _percentile(sorted, p) {
    if (!sorted.length) return NaN;
    var i = Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))));
    return sorted[i];
  }
  let fMin, fMax, bMin, bMax;
  if (_colorMode === 'elevation') {
    // Fixed scale matching the 2D heatmap.
    fMin = -75; fMax = 75;
    bMin = -75; bMax = 75;
  } else {
    // R156b — Fixed scales matching the 2D heatmaps of the Cornea tab :
    //   anterior axial / tangential : 30..60 D (cf. corneaVisualization.js
    //   line 813 `curFrontOpts = { colorscale: _cs.CUR, zmin: 30, zmax: 60 }`)
    //   posterior axial / tangential : -9..-5 D (typical Pentacam range)
    // Using fixed bounds is essential because percentile-based bounds
    // collapsed onto a single colour band when the curvature grid had a
    // narrow valid range (e.g. KC patient with a small valid disc) — exactly
    // the violet/mauve uniform tint reported by the user on R155f.
    fMin = 30;  fMax = 60;
    bMin = -9;  bMax = -5;
  }
  // R156b — diagnostic log on bounds + value counts.
  try {
    if (typeof console !== 'undefined' && console.info) {
      console.info('[R156b plot3DCorneaIOL colour bounds]', {
        mode: _colorMode,
        nFront: fFlat.length, nBack: bFlat.length,
        fMin: fMin, fMax: fMax, bMin: bMin, bMax: bMax
      });
    }
  } catch (_) {}
  try {
    if (typeof window !== 'undefined') {
      window.__AIOLSCI_R166_LAST_AS_PLOT = {
        mode: _colorMode, step: step, clipR: clipR,
        nFrontSurfaceColors: fFlat.length, nBackSurfaceColors: bFlat.length,
        fMin: fMin, fMax: fMax, bMin: bMin, bMax: bMax,
        frontSample: fFlat.slice ? fFlat.slice(0, 8) : [],
        backSample: bFlat.slice ? bFlat.slice(0, 8) : [],
        frontColorSource: frontResidUm && frontResidUm.__aiolsciSurfaceColorMap ? 'native-map' : (frontResidUm ? 'array' : 'fallback'),
        backColorSource:  backResidUm  && backResidUm.__aiolsciSurfaceColorMap  ? 'native-map' : (backResidUm  ? 'array' : 'fallback'),
        cornealConnectGaps: false,
        rectangleGuard: 'R193: null outside clip + connectgaps=false on corneal surfaces'
      };
    }
  } catch (_) {}

  // R118 — sampler for wireframe overlays. Bilinearly interpolates an
  // elevation map at (xq, yq) in mm and returns the Plotly Z value (µm,
  // negated for convex-up). Returns null if outside the clip radius.
  function _sampleSurfMm(surf, isBack, xq, yq) {
    if (Math.hypot(xq, yq) > 5.4) return null;
    const nx = surf.nx, ny = surf.ny;
    const x0 = surf.x[0], y0 = surf.y[0];
    const dx = (surf.x[nx - 1] - x0) / (nx - 1);
    const dy = (surf.y[ny - 1] - y0) / (ny - 1);
    const fx = (xq - x0) / dx, fy = (yq - y0) / dy;
    const ix = Math.floor(fx), iy = Math.floor(fy);
    if (ix < 0 || iy < 0 || ix >= nx - 1 || iy >= ny - 1) return null;
    const tx = fx - ix, ty = fy - iy;
    const k00 = iy * nx + ix;
    const z00 = surf.z[k00], z10 = surf.z[k00 + 1];
    const z01 = surf.z[k00 + nx], z11 = surf.z[k00 + nx + 1];
    if (![z00, z10, z01, z11].every(Number.isFinite)) return null;
    const zFront_mm = (1 - tx) * (1 - ty) * z00 + tx * (1 - ty) * z10
                    + (1 - tx) * ty * z01 + tx * ty * z11;
    if (!isBack) return -zFront_mm * 1000;
    // For the back surface we also need to add the absolute back rel value
    return null; // handled by combined sampler below
  }
  function _sampleBackZ(xq, yq) {
    return _sampleSurfMm(backAbsSurf3D, false, xq, yq);
  }

  // Build wireframe traces for a given surface (anterior/posterior).
  function _buildWireframeTraces(label, isBack, color) {
    const out = [];
    const subtleMesh = !!(extOpts && extOpts.fineCorneaMesh);
    const radii = subtleMesh ? [1.5, 3.0, 4.5] : [1, 2, 3, 4, 5];
    const Ncirc = 96;
    // Concentric circles
    for (const r of radii) {
      const cx = [], cy = [], cz = [];
      let anyValid = false;
      for (let i = 0; i <= Ncirc; i++) {
        const th = 2 * Math.PI * i / Ncirc;
        const xq = r * Math.cos(th), yq = r * Math.sin(th);
        const z = isBack ? _sampleBackZ(xq, yq) : _sampleSurfMm(front, false, xq, yq);
        if (z !== null) { anyValid = true; }
        cx.push(z !== null ? _xRawToCorneaDisplay(xq) : null);
        cy.push(z !== null ? yq : null);
        cz.push(z);
      }
      if (anyValid) {
        out.push({
          type: 'scatter3d', mode: 'lines',
          x: cx, y: cy, z: cz,
          line: { color: color, width: subtleMesh ? 0.7 : 2 },
          showlegend: false,
          hoverinfo: 'skip'
        });
      }
    }
    // Meridians every 22.5° (8 per half)
    const Nrad = 32;
    const rMax = 5.4;
    const meridianCount = subtleMesh ? 6 : 8;
    for (let k = 0; k < meridianCount; k++) {
      const th = k * Math.PI / meridianCount;
      const mx = [], my = [], mz = [];
      let anyValid = false;
      for (let j = -Nrad; j <= Nrad; j++) {
        const r = (j / Nrad) * rMax;
        const xq = r * Math.cos(th), yq = r * Math.sin(th);
        const z = isBack ? _sampleBackZ(xq, yq) : _sampleSurfMm(front, false, xq, yq);
        if (z !== null) { anyValid = true; }
        mx.push(z !== null ? _xRawToCorneaDisplay(xq) : null);
        my.push(z !== null ? yq : null);
        mz.push(z);
      }
      if (anyValid) {
        out.push({
          type: 'scatter3d', mode: 'lines',
          x: mx, y: my, z: mz,
          line: { color: color, width: subtleMesh ? 0.6 : 1.5 },
          showlegend: false,
          hoverinfo: 'skip'
        });
      }
    }
    return out;
  }

  // Optical/anatomical representation contract:
  //   • the IOL OPD is a thin phase screen at the operational optical ELP;
  //   • a separate translucent envelope uses the empirical anatomy bridge;
  //   • the anatomical estimate never replaces or moves the OPD plane.
  function _readBiometryMm(id, fallback) {
    try {
      const el = document.getElementById(id);
      const v = el && Number(el.value);
      if (Number.isFinite(v) && v > 0) return v;
    } catch (_) {}
    return fallback;
  }
  const ELP_mm_real = (iolRenderPose && Number.isFinite(iolRenderPose.ELP_mm))
    ? iolRenderPose.ELP_mm
    : _readBiometryMm('cfgELP', _readBiometryMm('toricACD', 3.5) + 0.7);
  const anatomicIOL = _cvResolveAnatomicIOLForRender(
    iolRenderPose, ELP_mm_real, extOpts && extOpts.anatomicIOLOverride);
  const ANATOMIC_ANTERIOR_mm = anatomicIOL && Number.isFinite(anatomicIOL.anterior_IOL_surface_from_vertex_mm)
    ? anatomicIOL.anterior_IOL_surface_from_vertex_mm : ELP_mm_real;
  const ANATOMIC_THICKNESS_mm = anatomicIOL && Number.isFinite(anatomicIOL.IOL_thickness_prior_mm)
    ? Math.max(0.10, anatomicIOL.IOL_thickness_prior_mm) : 0.775;
  const ANATOMIC_POSTERIOR_mm = anatomicIOL && Number.isFinite(anatomicIOL.posterior_IOL_surface_from_vertex_mm)
    ? anatomicIOL.posterior_IOL_surface_from_vertex_mm
    : ANATOMIC_ANTERIOR_mm + ANATOMIC_THICKNESS_mm;
  const ANATOMIC_BRIDGE_SIGMA_mm = anatomicIOL
    && Number.isFinite(anatomicIOL.sigma_anterior_surface_minus_optical_ELP_mm)
      ? anatomicIOL.sigma_anterior_surface_minus_optical_ELP_mm
      : (anatomicIOL && Number.isFinite(anatomicIOL.sigma_optical_to_anterior_surface_mm)
          ? anatomicIOL.sigma_optical_to_anterior_surface_mm : 0.25);
  const IOL_Z_um      = -ELP_mm_real * 1000;
  const IOL_Z_ANT_um  = -ANATOMIC_ANTERIOR_mm * 1000;
  const IOL_Z_POST_um = -ANATOMIC_POSTERIOR_mm * 1000;
  const IOL_Z_MID_um  = (IOL_Z_ANT_um + IOL_Z_POST_um) / 2;
  const IOL_Z_CI95_ANTERIOR_um = -(ANATOMIC_ANTERIOR_mm - 1.96 * ANATOMIC_BRIDGE_SIGMA_mm) * 1000;
  const IOL_Z_CI95_POSTERIOR_um = -(ANATOMIC_ANTERIOR_mm + 1.96 * ANATOMIC_BRIDGE_SIGMA_mm) * 1000;
  const IRIS_TO_OPTICAL_ELP_GAP_mm = 0.80;
  const PUPIL_mm_real = Math.max(0.5, ELP_mm_real - IRIS_TO_OPTICAL_ELP_GAP_mm);
  const PUPIL_Z_um    = -PUPIL_mm_real * 1000;
  // Sanity: PUPIL_Z_um should be slightly GREATER than IOL_Z_ANT_um
  // (i.e. in front of the IOL ant surface, since Z increases toward cornea).
  // R151g — frame bridge for the 3-D scene. Pose variables are stored in
  // eye-frame (+X temporal); the anterior-segment scene displays them in an
  // examiner-facing en-face frame. Raw corneal sampling remains raw-grid.

  // R118b — the implant is centred on the LIMBUS centre (capsular bag),
  // NOT on the pupil. The pose values and iolDec{X,Y} start as eye-frame
  // coordinates (+X temporal, +Y superior), then are mapped to en-face display.
  const iolDecX_eye  = (iolRenderPose && Number.isFinite(iolRenderPose.temporalDecMm))
    ? iolRenderPose.temporalDecMm : 0;
  const iolDecY      = (iolRenderPose && Number.isFinite(iolRenderPose.decYmm))
    ? iolRenderPose.decYmm : 0;
  const iolDecX      = _xEyeToCorneaDisplay(iolDecX_eye);
  // R148 — Pour la visualisation 3D, on aligne le plan IOL sur le PLAN
  // LIMBIQUE (best-fit 3D du bord de l'élévation antérieure via
  // findLimbusRingTilt → ringTiltAlpha_deg / ringTiltAxis_deg). Ça
  // correspond à l'anatomie réelle (le sac capsulaire repose sur le
  // limbe). Le tilt mesuré par κ (PA vs VA) reste utilisé pour les
  // calculs optiques (sampleImplant), mais pour le rendu 3D le plan
  // limbique est plus représentatif. Fallback sur κ si ringTilt
  // indisponible (limbe non détecté).
  const _iolTiltNormalEye = _cvResolveTiltNormalEyeFromPose(iolRenderPose);
  const _iolTiltSrc = _iolTiltNormalEye.source;
  const _iolRiseScene = _cvSceneRiseRadFromTiltNormalEye(_iolTiltNormalEye, sceneEyeSide);
  const iolTiltX = _iolRiseScene.hRad;
  const iolTiltY = _iolRiseScene.vRad;
  const _neutralIOLDisc = !!(extOpts && extOpts.iolNeutralDisk);

  const iolR = 3.0, iolN = _iolWavefrontMap ? 61 : 30;
  const iolUgrid = linspace(-iolR, iolR, iolN);
  // The phase plane and the anatomy envelope share tilt/decentration, but
  // remain axially independent. Without power-specific geometry, the
  // anatomical faces are deliberately flat rather than invented curves.
  const iolXall = [], iolYall = [], iolZphase = [], iolZant = [], iolZpost = [], colorIOL = [];
  for (let iy = 0; iy < iolN; iy++) {
    const rowX = [], rowY = [], rowZO = [], rowZA = [], rowZP = [], rowC = [];
    for (let ix = 0; ix < iolN; ix++) {
      const lx = iolUgrid[ix], ly = iolUgrid[iy];
      const r2 = lx * lx + ly * ly;
      if (r2 <= iolR * iolR) {
        const tiltZ = (lx * Math.sin(iolTiltX) + ly * Math.sin(iolTiltY)) * 1000;
        const curvAnt  = 0;
        const curvPost = 0;
        rowX.push(iolDecX + lx);
        rowY.push(iolDecY + ly);
        rowZO.push(IOL_Z_um + tiltZ);
        rowZA.push(IOL_Z_ANT_um  + tiltZ + curvAnt);
        rowZP.push(IOL_Z_POST_um + tiltZ + curvPost);
        let wv = _iolWavefrontMap ? _sampleIOLWavefrontMap(lx, ly) : 0;
        if (!_iolWavefrontMap && !_neutralIOLDisc
            && typeof implantData !== 'undefined' && implantData && implantData.w) {
          wv = implantData.invDx
            ? bilinearInterp(implantData, implantData.w, lx, ly)
            : bilinearInterpSlow(implantData.x, implantData.y, implantData.w, lx, ly);
          if (!Number.isFinite(wv)) wv = 0;
        }
        rowC.push(wv);
      } else {
        rowX.push(null); rowY.push(null); rowZO.push(null); rowZA.push(null); rowZP.push(null); rowC.push(null);
      }
    }
    iolXall.push(rowX); iolYall.push(rowY);
    iolZphase.push(rowZO);
    iolZant.push(rowZA); iolZpost.push(rowZP);
    colorIOL.push(rowC);
  }
  const _iolWavefrontLimit = _iolWavefrontMap
    ? Math.max(0.05, Number(_iolWavefrontMap.maxAbs)
      || Number(_iolWavefrontMap.cmax) || 0.05) : 1;
  const _iolWavefrontColorscale = _iolWavefrontMap
    ? (_iolWavefrontMap.colorscale || JET) : null;
  const _iolWavefrontColorTitle = _iolWavefrontMap
    ? (_iolWavefrontMap.colorbarTitle || 'Toric cyl. OPD (µm)') : 'OPD (µm)';

  // R432 — Triptych callers can tune the two optical depth layers without
  // rebuilding geometry. Defaults outside the triptych remain unchanged.
  const _requestedCorneaOpacity = extOpts && Number(extOpts.corneaOpacity);
  const _hideCorneaSurfaces = !!(extOpts && extOpts.hideCorneaSurfaces);
  const _corneaColorscaleFinal = (extOpts && extOpts.corneaColorscale) || JET;
  const _frontCorneaOpacity = Number.isFinite(_requestedCorneaOpacity)
    ? Math.max(0.20, Math.min(0.85, _requestedCorneaOpacity)) : 0.32;
  const _backCorneaOpacity = Number.isFinite(_requestedCorneaOpacity)
    ? Math.max(0.12, Math.min(0.65, _frontCorneaOpacity * 0.66)) : 0.22;
  const _requestedIolOpacity = extOpts && Number(extOpts.iolOpacity);
  const _iolSurfaceOpacity = Number.isFinite(_requestedIolOpacity)
    ? Math.max(0.15, Math.min(0.80, _requestedIolOpacity))
    : (_iolWavefrontMap ? 0.92 : (_neutralIOLDisc ? 0.84 : 0.72));
  const _iolBackOpacity = Number.isFinite(_requestedIolOpacity)
    ? Math.max(0.06, Math.min(0.22, _iolSurfaceOpacity * 0.24)) : 0.14;
  const _iolEdgeOpacity = Number.isFinite(_requestedIolOpacity)
    ? Math.max(0.20, Math.min(0.55, _iolSurfaceOpacity + 0.06)) : 0.55;

  const traces = [
    // R118 — anterior and posterior surfaces in low opacity so the
    // axes (VA, PA) and the IOL/pupil planes remain visible THROUGH
    // the cornea. Wireframe overlays (added below) restore the sense
    // of curvature and orientation.
    {
      type: 'surface', x: xs, y: ys, z: zFront, surfacecolor: colorFront,
      colorscale: _corneaColorscaleFinal, cmin: fMin, cmax: fMax, cauto: false, connectgaps: false,
      opacity: _hideCorneaSurfaces ? 0 : _frontCorneaOpacity,
      showscale: !_hideCorneaSurfaces && !(extOpts && extOpts.hideCorneaColorbars),
      colorbar: { title: 'Ant. (' + _colorUnit + ')', len: 0.26, y: 0.86, x: 1.05 },
      name: 'Anterior',
      hovertemplate: 'Anterior<br>x=%{x:.1f}<br>y=%{y:.1f}<br>' + _colorLabel + '=%{surfacecolor:.1f} ' + _colorUnit + '<extra></extra>',
    },
    {
      type: 'surface', x: xs, y: ys, z: zBack, surfacecolor: colorBack,
      colorscale: _corneaColorscaleFinal, cmin: bMin, cmax: bMax, cauto: false, connectgaps: false,
      opacity: _hideCorneaSurfaces ? 0 : _backCorneaOpacity,
      showscale: !_hideCorneaSurfaces && !(extOpts && extOpts.hideCorneaColorbars)
        && !(extOpts && extOpts.hidePosteriorCorneaColorbar),
      colorbar: { title: 'Post. (' + _colorUnit + ')', len: 0.26, y: 0.50, x: 1.05 },
      name: 'Posterior',
      hovertemplate: 'Posterior<br>x=%{x:.1f}<br>y=%{y:.1f}<br>' + _colorLabel + '=%{surfacecolor:.1f} ' + _colorUnit + '<extra></extra>',
    },
    {
      type: 'surface', x: iolXall, y: iolYall, z: iolZphase, surfacecolor: colorIOL,
      colorscale: _iolWavefrontMap ? _iolWavefrontColorscale
        : (_neutralIOLDisc ? [[0, '#e5e7eb'], [1, '#e5e7eb']] : 'Viridis'),
      cmin: _iolWavefrontMap ? -_iolWavefrontLimit : (_neutralIOLDisc ? -1 : undefined),
      cmax: _iolWavefrontMap ?  _iolWavefrontLimit : (_neutralIOLDisc ? 1 : undefined),
      cauto: !(_iolWavefrontMap || _neutralIOLDisc),
      showscale: _iolWavefrontMap ? !(extOpts && extOpts.hideIOLColorbar)
        : (_neutralIOLDisc ? false : !(extOpts && extOpts.hideIOLColorbar)),
      colorbar: { title: _iolWavefrontColorTitle, len: _iolWavefrontMap ? 0.34 : 0.18,
        y: _iolWavefrontMap ? 0.22 : 0.14, x: 1.05 },
      opacity: _iolSurfaceOpacity,
      name: _iolWavefrontMap ? 'Toric cylinder wavefront at optical ELP'
        : (_neutralIOLDisc ? 'Optical ELP phase plane (neutral)' : 'IOL OPD at optical ELP'),
      hovertemplate: (_iolWavefrontMap
        ? 'Corrective toric cylinder at optical ELP<br>transmitted OPD=%{surfacecolor:.2f} µm'
        : (_neutralIOLDisc ? 'Neutral optical phase plane' : 'IOL thin phase plane'))
        + '<br>x=%{x:.2f} mm<br>y=%{y:.2f} mm<extra></extra>',
    },
    {
      type: 'surface', x: iolXall, y: iolYall, z: iolZant,
      surfacecolor: iolXall.map(function (row) { return row.map(function (v) { return v == null ? null : 0; }); }),
      colorscale: [[0, '#67e8f9'], [1, '#67e8f9']], cmin: -1, cmax: 1, showscale: false,
      opacity: _iolBackOpacity, name: 'Estimated anatomical IOL anterior surface',
      hovertemplate: 'Estimated anatomical anterior IOL surface (research prior, not measured)<extra></extra>',
    },
    {
      type: 'surface', x: iolXall, y: iolYall, z: iolZpost,
      surfacecolor: iolXall.map(function (row) { return row.map(function (v) { return v == null ? null : 0; }); }),
      colorscale: [[0, '#cffafe'], [1, '#cffafe']], cmin: -1, cmax: 1, showscale: false,
      opacity: Math.max(0.05, _iolBackOpacity * 0.72), name: 'Estimated anatomical IOL posterior surface',
      hovertemplate: 'Estimated anatomical posterior IOL surface (generic thickness prior)<extra></extra>',
    },
  ];

  // R118 — wireframe overlays on the corneal surfaces (concentric
  // circles + meridians). Anterior is navy, posterior is slate gray.
  const _fineMesh = !!(extOpts && extOpts.fineCorneaMesh);
  if (!_hideCorneaSurfaces) Array.prototype.push.apply(traces, _buildWireframeTraces('Anterior', false,
    _fineMesh ? 'rgba(15,52,96,0.32)' : 'rgba(15,52,96,0.75)'));
  if (!_hideCorneaSurfaces && !(extOpts && extOpts.frontWireframeOnly)) {
    Array.prototype.push.apply(traces, _buildWireframeTraces('Posterior', true,
      _fineMesh ? 'rgba(71,85,105,0.20)' : 'rgba(75,85,99,0.55)'));
  }

  // R118 — IOL optic equatorial ring + R118b — anterior/posterior edge rings
  // The equatorial ring is the side wall of the optic ; the ant/post rings
  // mark where each surface meets the equator. Together they give the
  // optic a clear 3D footprint.
  {
    const Nring = 96;
    const ringEqX = [], ringEqY = [], ringEqZup = [], ringEqZdn = [];
    const ringOptX = [], ringOptY = [], ringOptZ = [];
    const ringAntX = [], ringAntY = [], ringAntZ = [];
    const ringPostX = [], ringPostY = [], ringPostZ = [];
    const ringCiAnteriorZ = [], ringCiPosteriorZ = [];
    for (let i = 0; i <= Nring; i++) {
      const th = 2 * Math.PI * i / Nring;
      const lx = iolR * Math.cos(th), ly = iolR * Math.sin(th);
      const tiltZ = (lx * Math.sin(iolTiltX) + ly * Math.sin(iolTiltY)) * 1000;
      const curvAnt  = 0;
      const curvPost = 0;
      const xc = iolDecX + lx, yc = iolDecY + ly;
      ringEqX.push(xc);   ringEqY.push(yc);
      ringEqZup.push(IOL_Z_ANT_um + tiltZ + curvAnt);
      ringEqZdn.push(IOL_Z_POST_um + tiltZ + curvPost);
      ringOptX.push(xc);  ringOptY.push(yc);  ringOptZ.push(IOL_Z_um + tiltZ);
      ringAntX.push(xc);  ringAntY.push(yc);  ringAntZ.push(IOL_Z_ANT_um + tiltZ + curvAnt);
      ringPostX.push(xc); ringPostY.push(yc); ringPostZ.push(IOL_Z_POST_um + tiltZ + curvPost);
      ringCiAnteriorZ.push(IOL_Z_CI95_ANTERIOR_um + tiltZ);
      ringCiPosteriorZ.push(IOL_Z_CI95_POSTERIOR_um + tiltZ);
    }
    // Exact optical phase-screen location used by the model.
    traces.push({
      type: 'scatter3d', mode: 'lines',
      x: ringOptX, y: ringOptY, z: ringOptZ,
      line: { color: '#7c3aed', width: 5, dash: 'dash' },
      name: 'Optical ELP phase-plane edge', showlegend: false,
      hovertemplate: 'Optical ELP phase plane (exact simulation location)<extra></extra>'
    });
    // Visible IOL-mark / positive-cylinder axis on the coloured phase screen.
    // A tiny +Z offset prevents z-fighting without changing the represented
    // optical plane at the scale of the anatomical drawing.
    if (_iolWavefrontMap && Number.isFinite(Number(_iolWavefrontMap.axis_deg))) {
      const markAxis = Number(_iolWavefrontMap.axis_deg) * Math.PI / 180;
      const markX = [], markY = [], markZ = [];
      for (const sign of [-1, 1]) {
        const lx = sign * iolR * 0.88 * Math.cos(markAxis);
        const ly = sign * iolR * 0.88 * Math.sin(markAxis);
        const tiltZ = (lx * Math.sin(iolTiltX) + ly * Math.sin(iolTiltY)) * 1000;
        markX.push(iolDecX + lx); markY.push(iolDecY + ly);
        markZ.push(IOL_Z_um + tiltZ + 12);
      }
      traces.push({
        type: 'scatter3d', mode: 'lines+markers',
        x: markX, y: markY, z: markZ,
        line: { color: '#111827', width: 6 },
        marker: { color: '#111827', size: 3 },
        name: 'Toric IOL-mark axis', showlegend: false,
        hovertemplate: 'Positive-cylinder / IOL-mark axis: '
          + Number(_iolWavefrontMap.axis_deg).toFixed(0) + '°<extra></extra>'
      });
    }
    // Anterior edge ring
    traces.push({
      type: 'scatter3d', mode: 'lines',
      x: ringAntX, y: ringAntY, z: ringAntZ,
      line: { color: '#0891b2', width: 4 },
      name: 'Estimated anatomical anterior edge', showlegend: false,
      hovertemplate: 'Nominal estimated anterior IOL edge<extra></extra>'
    });
    // Posterior edge ring
    traces.push({
      type: 'scatter3d', mode: 'lines',
      x: ringPostX, y: ringPostY, z: ringPostZ,
      line: { color: '#0e7490', width: 4 },
      name: 'Estimated anatomical posterior edge', showlegend: false,
      hovertemplate: 'Nominal estimated posterior IOL edge<extra></extra>'
    });
    traces.push({
      type: 'scatter3d', mode: 'lines',
      x: ringAntX, y: ringAntY, z: ringCiAnteriorZ,
      line: { color: '#f59e0b', width: 2, dash: 'dot' },
      name: 'Anatomical bridge 95% anterior limit', showlegend: false,
      hovertemplate: 'Approximate 95% individual bridge limit (research prior)<extra></extra>'
    });
    traces.push({
      type: 'scatter3d', mode: 'lines',
      x: ringAntX, y: ringAntY, z: ringCiPosteriorZ,
      line: { color: '#f59e0b', width: 2, dash: 'dot' },
      name: 'Anatomical bridge 95% posterior limit', showlegend: false,
      hovertemplate: 'Approximate 95% individual bridge limit (research prior)<extra></extra>'
    });
    // R118c — CLOSED equatorial side wall via a triangulated mesh3d
    // cylinder. N vertices on the anterior edge ring (indices 0..N-1)
    // and N vertices on the posterior edge ring (indices N..2N-1). Two
    // triangles per side quad — fully water-tight.
    const Nside = 64;
    const sxArr = [], syArr = [], szArr = [];
    const curvAntEdge  = 0;
    const curvPostEdge = 0;
    for (let i = 0; i < Nside; i++) {
      const th = 2 * Math.PI * i / Nside;
      const lx = iolR * Math.cos(th), ly = iolR * Math.sin(th);
      const tiltZ = (lx * Math.sin(iolTiltX) + ly * Math.sin(iolTiltY)) * 1000;
      // Anterior ring vertex
      sxArr.push(iolDecX + lx);
      syArr.push(iolDecY + ly);
      szArr.push(IOL_Z_ANT_um + tiltZ + curvAntEdge);
    }
    for (let i = 0; i < Nside; i++) {
      const th = 2 * Math.PI * i / Nside;
      const lx = iolR * Math.cos(th), ly = iolR * Math.sin(th);
      const tiltZ = (lx * Math.sin(iolTiltX) + ly * Math.sin(iolTiltY)) * 1000;
      // Posterior ring vertex
      sxArr.push(iolDecX + lx);
      syArr.push(iolDecY + ly);
      szArr.push(IOL_Z_POST_um + tiltZ + curvPostEdge);
    }
    const siArr = [], sjArr = [], skArr = [];
    for (let i = 0; i < Nside; i++) {
      const i0 = i;
      const i1 = (i + 1) % Nside;
      const j0 = Nside + i;
      const j1 = Nside + ((i + 1) % Nside);
      siArr.push(i0); sjArr.push(i1); skArr.push(j0);
      siArr.push(i1); sjArr.push(j1); skArr.push(j0);
    }
    traces.push({
      type: 'mesh3d',
      x: sxArr, y: syArr, z: szArr,
      i: siArr, j: sjArr, k: skArr,
      color: '#22d3ee', opacity: Math.min(0.30, _iolEdgeOpacity),
      flatshading: true,
      name: 'Estimated anatomical IOL envelope edge', showlegend: false,
      hovertemplate: 'Estimated anatomical IOL envelope (research prior)<extra></extra>'
    });
  }

  // ── R118c/d — IOL HAPTICS + LIMBUS CIRCLE ─────────────────────────
  // Haptics: two arms diametrically opposed from the optic equator to
  // the limbus edge, in the IOL mid-plane. R118d — thicker (width 14)
  // and translucent (rgba alpha 0.45) so they read as the wire arms of
  // a real loop haptic rather than a solid bar.
  // Limbus circle: dashed dark grey ring AT THE PUPIL PLANE, of radius
  // limbusR centred on the limbus centre. Passes geometrically through
  // the XY projection of the haptic tips.
  {
    const hapticThetaDeg = 0;     // horizontal haptics for now
    const hapticTh = hapticThetaDeg * Math.PI / 180;
    let limbusCx = iolDecX, limbusCy = iolDecY, limbusR = 5.8;
    if (pose && pose.limbusCenter_eye_mm
        && Number.isFinite(pose.limbusCenter_eye_mm.x)
        && Number.isFinite(pose.limbusCenter_eye_mm.y)) {
      limbusCx = _xEyeToCorneaDisplay(pose.limbusCenter_eye_mm.x);
      limbusCy = pose.limbusCenter_eye_mm.y;
    }
    // R191 — prefer Pentacam Cornea-Edge fit (R189) or interpalpebral
    // Kåsa (R190) radius for the dashed limbus ring at the pupil plane.
    if (pose && Number.isFinite(pose.limbusRadius_mm)
        && pose.limbusRadius_mm > 4 && pose.limbusRadius_mm < 7.5) {
      limbusR = pose.limbusRadius_mm;
    } else if (pose && Number.isFinite(pose.limbusBboxWidth_mm) && Number.isFinite(pose.limbusBboxHeight_mm)) {
      limbusR = 0.5 * (pose.limbusBboxWidth_mm + pose.limbusBboxHeight_mm) / 2;
      if (!Number.isFinite(limbusR) || limbusR < 4 || limbusR > 7) limbusR = 5.8;
    }
    const hapticTipX = [], hapticTipY = [], hapticTipZ = [];
    for (const sign of [+1, -1]) {
      const xStart = iolDecX + sign * iolR * Math.cos(hapticTh);
      const yStart = iolDecY + sign * iolR * Math.sin(hapticTh);
      const xEnd   = limbusCx + sign * limbusR * Math.cos(hapticTh);
      const yEnd   = limbusCy + sign * limbusR * Math.sin(hapticTh);
      // Tilt projection at the haptic root (on the optic edge).
      const tiltZ_root = (sign * iolR * Math.cos(hapticTh) * Math.sin(iolTiltX)
                        + sign * iolR * Math.sin(hapticTh) * Math.sin(iolTiltY)) * 1000;
      const tiltZ_tip  = (sign * limbusR * Math.cos(hapticTh) * Math.sin(iolTiltX)
                        + sign * limbusR * Math.sin(hapticTh) * Math.sin(iolTiltY)) * 1000;
      // Keep the haptic at the IOL MID-PLANE depth (between ant and post),
      // following the tilt. That way it doesn't get hidden behind either
      // surface and reads as «the haptic plane = the lens equator».
      const zStart  = IOL_Z_MID_um + tiltZ_root;
      const zEnd    = IOL_Z_MID_um + tiltZ_tip;
      traces.push({
        type: 'scatter3d', mode: 'lines',
        x: [xStart, xEnd], y: [yStart, yEnd], z: [zStart, zEnd],
        line: { color: 'rgba(30,41,59,0.45)', width: 14 },
        name: sign > 0 ? 'Estimated anatomical haptic' : undefined,
        showlegend: sign > 0,
        hovertemplate: 'Estimated anatomical haptic plane (research prior)<extra></extra>'
      });
      hapticTipX.push(xEnd);
      hapticTipY.push(yEnd);
      hapticTipZ.push(zEnd);
    }
    // Round tips, still soft so the limbus dashed circle reads clearly.
    traces.push({
      type: 'scatter3d', mode: 'markers',
      x: hapticTipX, y: hapticTipY, z: hapticTipZ,
      marker: { size: 7, color: 'rgba(30,41,59,0.55)', symbol: 'circle' },
      showlegend: false, hoverinfo: 'skip'
    });

    // ── R118d / R149 — Limbus dashed circle TILTED in 3D ─────────────────
    // R149 — Le limbe est désormais dessiné TILTÉ selon le tilt du plan
    // limbique (ringTilt) — exactement le même tilt que l'IOL (R148). Ça
    // rend la cohérence visuelle évidente : l'IOL doit être PARALLÈLE au
    // plan limbique, et ces deux disques apparaissent maintenant comme
    // tels dans la scène 3D.
    // Le centre du disque limbique est positionné au plan pupille
    // (PUPIL_Z_um), point central, et chaque point du cercle est translaté
    // verticalement par dx·sin(tiltX) + dy·sin(tiltY) (en µm).
    const Nlimb = 128;
    const lxArr = [], lyArr = [], lzArr = [];
    for (let i = 0; i <= Nlimb; i++) {
      const th = 2 * Math.PI * i / Nlimb;
      const lxLocal = limbusR * Math.cos(th);
      const lyLocal = limbusR * Math.sin(th);
      const tiltZ_lim = (lxLocal * Math.sin(iolTiltX)
                       + lyLocal * Math.sin(iolTiltY)) * 1000;  // mm → µm
      lxArr.push(limbusCx + lxLocal);
      lyArr.push(limbusCy + lyLocal);
      lzArr.push(PUPIL_Z_um + tiltZ_lim);
    }
    traces.push({
      type: 'scatter3d', mode: 'lines',
      x: lxArr, y: lyArr, z: lzArr,
      line: { color: '#475569', width: 4, dash: 'dash' },
      name: 'Limbus plane (Ø ' + (2 * limbusR).toFixed(2) + ' mm, ringTilt)',
      hovertemplate: 'Limbus plane ring<br>R=%{text}<extra></extra>',
      text: lxArr.map(() => limbusR.toFixed(2) + ' mm')
    });
  }

  // R118b — V (vertex) marker on the cornea, along the visual axis.
  // The vertex is the corneal reflex of the patient's fixation light,
  // i.e. the projection of VA on the cornea. Z = 0 (apex of anterior cornea).
  // R121 — V (vertex) now in ORANGE so it's distinct from VA (red line),
  // and so it pairs visually with the P marker (also orange) which sits on
  // the same visual axis chain. K (κ emergence) gets navy in the next pose
  // block — this swaps the previous red/orange assignment.
  traces.push({
    type: 'scatter3d', mode: 'markers+text',
    x: [0], y: [0], z: [40],
    marker: { size: 9, color: '#ea580c', line: { color: '#7c2d12', width: 2 }, symbol: 'circle' },
    text: ['<b>V</b>'], textposition: 'top center',
    textfont: { size: 14, color: '#7c2d12' },
    name: 'Vertex (V)',
    hovertemplate: 'Vertex (V)<br>corneal reflex on VA<extra></extra>'
  });

  // ── R117 — patient-pose overlays ──────────────────────────────────
  // Visual axis (VA): passes through the corneal vertex (0, 0).
  // Pupillary axis (PA): passes through the pupil center, parallel to
  //   VA in this schematic (κ is rendered by the angle between the two
  //   lines via the offset, which is the chord α).
  // Pupil disc: outline circle at the pupil plane (just behind cornea).
  // Limbus center: diamond marker at z=0 from limbusCenter_eye_mm.
  const Z_FRONT_TOP   = 300;                  // µm above apex (visual axis tail)
  const Z_BEHIND_IOL  = IOL_Z_um - 500;       // visual axis tip behind IOL
  const Z_PUPIL_PLANE = PUPIL_Z_um;           // R117b — pupil at real ACD

  // Visual axis
  traces.push({
    type: 'scatter3d', mode: 'lines',
    x: [0, 0], y: [0, 0], z: [Z_FRONT_TOP, Z_BEHIND_IOL],
    line: { color: '#dc2626', width: 6 },
    name: 'Visual axis (VA)',
    hovertemplate: 'Visual axis<extra></extra>'
  });

  // ── R118 — helper to build a filled pupil disc as a mesh3d ────────
  function _buildPupilDiscTrace(cx, cy, cz, rMm, label) {
    const Ndisc = 72;
    const xArr = [cx], yArr = [cy], zArr = [cz];   // index 0 = center
    for (let i = 0; i < Ndisc; i++) {
      const th = 2 * Math.PI * i / Ndisc;
      xArr.push(cx + rMm * Math.cos(th));
      yArr.push(cy + rMm * Math.sin(th));
      zArr.push(cz);
    }
    const iArr = [], jArr = [], kArr = [];
    for (let i = 0; i < Ndisc; i++) {
      iArr.push(0);
      jArr.push(1 + i);
      kArr.push(1 + ((i + 1) % Ndisc));
    }
    return {
      type: 'mesh3d',
      x: xArr, y: yArr, z: zArr,
      i: iArr, j: jArr, k: kArr,
      color: '#111827', opacity: 0.85,
      flatshading: true,
      name: label, showlegend: true,
      hovertemplate: 'Pupil<br>x=%{x:.2f} mm<br>y=%{y:.2f} mm<extra></extra>'
    };
  }
  function _buildPupilRingTrace(cx, cy, cz, rMm) {
    const N = 96;
    const X = [], Y = [], Z = [];
    for (let i = 0; i <= N; i++) {
      const th = 2 * Math.PI * i / N;
      X.push(cx + rMm * Math.cos(th));
      Y.push(cy + rMm * Math.sin(th));
      Z.push(cz);
    }
    return {
      type: 'scatter3d', mode: 'lines',
      x: X, y: Y, z: Z,
      line: { color: '#000000', width: 6 },
      showlegend: false, hoverinfo: 'skip'
    };
  }

  if (pose) {
    // Pupil center: use the measured pupilOffset when available.  κ-axis
    // direction is a fallback only, because irregular corneas can make the
    // corneal crossing and pupil offset meridians differ slightly.
    const _pupilEye3D = _cvPupilPointEyeFromPose(pose);
    const _kappaEye3D = _cvKappaCrossingEyeFromPose(pose, _pupilEye3D);
    const pupilX_eye = _pupilEye3D.x;
    const pupilY = _pupilEye3D.y;
    const pupilX = _xEyeToCorneaDisplay(pupilX_eye);
    const kappaX = _xEyeToCorneaDisplay(_kappaEye3D.x);
    const kappaY = _kappaEye3D.y;

    // R118b — Pupillary axis (PA) thicker and still dashed, so it stands
    // out against the wireframe cornea without losing the dashed semantic
    // (« axis derived from κ, not measured directly »).
    traces.push({
      type: 'scatter3d', mode: 'lines',
      x: [kappaX, pupilX], y: [kappaY, pupilY], z: [40, Z_PUPIL_PLANE],
      line: { color: '#ea580c', width: 7, dash: 'dash' },
      name: 'Pupillary axis (PA)',
      hovertemplate: 'Pupillary axis<extra></extra>'
    });

    // R118b — κ marker (K) where the pupillary axis emerges on the cornea.
    // PA crosses the anterior cornea at K. Use the sampled anterior elevation
    // if possible, else z≈0.
    // R121 — K is now NAVY (#0f3460) so it visually anchors the PA chain
    // (PA is dashed navy variant in the eye-globe view too). This pairs
    // visually with the limbus (L) family, while V/P share the orange.
    const _zK_raw = (typeof _sampleSurfMm === 'function')
      ? _sampleSurfMm(front, false, _xDisplayToCorneaRaw(kappaX), kappaY) : null;
    const zK = (_zK_raw !== null && Number.isFinite(_zK_raw)) ? _zK_raw + 40 : 40;
    traces.push({
      type: 'scatter3d', mode: 'markers+text',
      x: [kappaX], y: [kappaY], z: [zK],
      // R222 (audit DG, 2026-06-07) — the K label was painted in dark
      // navy (#0c1e3a) which is invisible on the dark-themed 3D background
      // of the front-view Anterior Segment. Keep the marker navy (so it
      // still reads on light backgrounds elsewhere), but switch the *text*
      // to a high-contrast cream/white with a navy outline so it stays
      // readable on both backgrounds.
      marker: { size: 9, color: '#0f3460', line: { color: '#ffffff', width: 2 }, symbol: 'circle' },
      text: ['<b>K</b>'], textposition: 'top center',
      textfont: { size: 15, color: '#fde68a' },
      name: 'κ emergence (K)',
      hovertemplate: 'κ emergence (K)<br>PA crosses anterior cornea<extra></extra>'
    });

    // R118b — κ plane: thin, more transparent (4 %), and reaches from
    // just below the cornea down to ~half-way between pupil and IOL so it
    // stays inside the anatomical zone where κ is meaningful.
    const Z_PLANE_TOP = -50;       // µm — just below the corneal apex
    const Z_PLANE_BOT = Z_PUPIL_PLANE + 200;
    traces.push({
      type: 'mesh3d',
      x: [0, 0, pupilX, kappaX],
      y: [0, 0, pupilY, kappaY],
      z: [Z_PLANE_TOP, Z_PLANE_BOT, Z_PLANE_BOT, Z_PLANE_TOP],
      i: [0, 0], j: [1, 2], k: [2, 3],
      color: '#fb923c', opacity: 0.06,
      flatshading: true,
      name: 'κ plane', showlegend: true,
      hovertemplate: 'κ plane (VA × PA)<extra></extra>'
    });

    // Pupil = filled disc + dark contour ring (in the iris plane)
    const pRmm = pupilDiamMm / 2;
    if (!(extOpts && extOpts.pupilOutlineOnly)) {
      traces.push(_buildPupilDiscTrace(pupilX, pupilY, Z_PUPIL_PLANE, pRmm,
        'Pupil (Ø ' + pupilDiamMm.toFixed(2) + ' mm)'));
    }
    traces.push(_buildPupilRingTrace(pupilX, pupilY, Z_PUPIL_PLANE, pRmm));

    // R118b — pupil center marker (P), at the PUPIL plane (was at z=0 before).
    traces.push({
      type: 'scatter3d', mode: 'markers+text',
      x: [pupilX], y: [pupilY], z: [Z_PUPIL_PLANE + 60],
      marker: { size: 7, color: '#fb923c', line: { color: '#7c2d12', width: 2 }, symbol: 'circle' },
      text: ['<b>P</b>'], textposition: 'top center',
      textfont: { size: 13, color: '#7c2d12' },
      name: 'Pupil center (P)',
      hovertemplate: 'Pupil center<br>chord α = %{text}<extra></extra>',
      // Plotly limitation: only one text per marker; override with hover.
      // We separately set hover text via customdata if needed.
    });

    // R118b — limbus center marker (L), also at the PUPIL plane so the
    // user can compare P and L in the same xy-plane (chord μ = |P − L|).
    if (pose.limbusCenter_eye_mm
        && Number.isFinite(pose.limbusCenter_eye_mm.x)
        && Number.isFinite(pose.limbusCenter_eye_mm.y)) {
      traces.push({
        type: 'scatter3d', mode: 'markers+text',
        x: [_xEyeToCorneaDisplay(pose.limbusCenter_eye_mm.x)],
        y: [pose.limbusCenter_eye_mm.y],
        z: [Z_PUPIL_PLANE + 60],
        marker: { size: 8, color: '#7c3aed', line: { color: '#3b0764', width: 2 }, symbol: 'diamond' },
        text: ['<b>L</b>'], textposition: 'bottom center',
        textfont: { size: 13, color: '#3b0764' },
        name: 'Limbus center (L)',
        hovertemplate: 'Limbus center<br>x=%{x:.2f} mm<br>y=%{y:.2f} mm<extra></extra>'
      });
    }

    // Exact optical phase-plane centre — distinct from the anatomical
    // envelope/haptic mid-plane.
    traces.push({
      type: 'scatter3d', mode: 'markers',
      x: [iolDecX], y: [iolDecY], z: [IOL_Z_um + 80],
      marker: { size: 5, color: '#ff1493', line: { color: '#831843', width: 1.5 }, symbol: 'cross' },
      name: 'Optical phase-plane centre',
      hovertemplate: 'Optical phase-plane centre<br>x=%{x:.2f} mm<br>y=%{y:.2f} mm<extra></extra>'
    });
  } else {
    // No pose available — draw a centred pupil disc for context.
    const pRmm = pupilDiamMm / 2;
    if (!(extOpts && extOpts.pupilOutlineOnly)) {
      traces.push(_buildPupilDiscTrace(0, 0, Z_PUPIL_PLANE, pRmm,
        'Pupil (Ø ' + pupilDiamMm.toFixed(2) + ' mm)'));
    }
    traces.push(_buildPupilRingTrace(0, 0, Z_PUPIL_PLANE, pRmm));
  }

  // R117 — title reflects whether the patient pose was applied or not.
  let titleStr = 'Anterior segment / optical — schematic';
  if (pose) {
    const eye = pose.eyeSide || '';
    titleStr += '  —  patient pose'
      + (eye ? ' (' + eye + ')' : '')
      + ' · κ=' + (Number.isFinite(pose.kappa_deg) ? pose.kappa_deg.toFixed(1) + '°' : '—')
      + ' · optical ELP=' + ELP_mm_real.toFixed(2) + ' mm'
      + ' · estimated anterior IOL face=' + ANATOMIC_ANTERIOR_mm.toFixed(2)
      + '±' + ANATOMIC_BRIDGE_SIGMA_mm.toFixed(2) + ' mm (SD)'
      + ' · schematic iris plane=' + PUPIL_mm_real.toFixed(2) + ' mm'
      + ' · dec(eye)=' + iolDecX_eye.toFixed(2) + ',' + iolDecY.toFixed(2) + ' mm'
      + ' · post=' + back3D.source + (Number.isFinite(back3D.stats.p95) ? ' p95 pachy=' + (back3D.stats.p95 * 1000).toFixed(0) + ' µm' : '');
  } else {
    titleStr += '  —  no patient pose (synthetic / no κ)';
  }

  // R151d/R151g — cardinal annotations (N / T / S / I) in examiner-facing en-face:
  // OD: +X=N, −X=T ; OS: +X=T, −X=N. Raw optical data remain untouched.
  const _labelX = _cvCardinalXLabelsForSide(sceneEyeSide);
  const labelXpos = _labelX.pos;
  const labelXneg = _labelX.neg;
  const annotMargin = 6.4;  // mm — just outside the cornea clip radius
  const annotZ = Z_FRONT_TOP;
  const cardinalAnnotations = [
    { x:  annotMargin, y: 0, z: annotZ, text: '<b>' + labelXpos + '</b>', font: { size: 18, color: '#0f3460' }, showarrow: false },
    { x: -annotMargin, y: 0, z: annotZ, text: '<b>' + labelXneg + '</b>', font: { size: 18, color: '#0f3460' }, showarrow: false },
    { x: 0, y:  annotMargin, z: annotZ, text: '<b>S</b>', font: { size: 18, color: '#0f3460' }, showarrow: false },
    { x: 0, y: -annotMargin, z: annotZ, text: '<b>I</b>', font: { size: 18, color: '#0f3460' }, showarrow: false }
  ];

  // Physical aspect ratio. Extend the posterior range far enough to include
  // the inferred IOL envelope and the orange bridge limits, without moving
  // any optical coordinate.
  const zMin_um = Math.min(IOL_Z_um - 800, IOL_Z_POST_um - 300,
    IOL_Z_CI95_POSTERIOR_um - 120);
  const z_span_mm = (600 - zMin_um) / 1000;
  const aspectZ_phys = z_span_mm / 14;
  const aspectZ = (viewMode === 'schematic') ? Math.min(1.0, aspectZ_phys * 2.0) : aspectZ_phys;

  // R118e — explicit ticks on Z in millimetre values (internal data stays
  // in µm so legacy maths is untouched). Compute one tick per mm covering
  // the data range.
  const zTickVals = [], zTickText = [];
  for (let m = Math.ceil(zMin_um / 1000); m <= 0; m++) {
    zTickVals.push(m * 1000);
    zTickText.push(m === 0 ? '0' : (m).toFixed(0));
  }

  // R121c — give callers (plotEyeGlobeView) a chance to overlay extra
  // geometry (sclera sphere, fovea, extended VA/OA), extend the Z range,
  // change the title, etc.
  let _zRangeFinal      = [zMin_um, 600];
  let _zTickValsFinal   = zTickVals;
  let _zTickTextFinal   = zTickText;
  let _xyRangeFinal     = [-7, 7];
  let _aspectZFinal     = aspectZ;
  let _titleFinal       = titleStr + '   ·   view: ' + viewMode + '   ·   frame: clinical en-face';
  let _annotationsFinal = cardinalAnnotations;
  let _paperAnnotationsFinal = [];
  let _heightFinal      = 580;
  let _dragModeFinal    = 'orbit';
  // R151g — default anterior-segment camera: temporal/inferior oblique
  // view with a stable clinical interpretation for both eyes.
  //   • up = (0, 1, 0) keeps superior on top.
  //   • eye.y < 0 means Inferior (I) is closer to the observer and Superior
  //     (S) farther away, as requested clinically.
  //   • eye.x follows the temporal side for each eye, removing OD/OS
  //     ambiguity in the default oblique view.
  var _temporalCamSign = _cvTemporalEnFaceDisplaySignForSide(sceneEyeSide);
  let _cameraFinal      = {
    eye: { x: 1.05 * _temporalCamSign, y: -0.60, z: 1.20 },
    up:  { x: 0,   y: 1,   z: 0   },
    center: { x: 0, y: 0, z: 0 }
  };
  if (extOpts) {
    if (Array.isArray(extOpts.extraTraces)) {
      for (let _ti = 0; _ti < extOpts.extraTraces.length; _ti++) {
        traces.push(extOpts.extraTraces[_ti]);
      }
    }
    const lo = extOpts.layoutOverrides || {};
    if (lo.zRange)      _zRangeFinal     = lo.zRange;
    if (lo.zTickVals)   _zTickValsFinal  = lo.zTickVals;
    if (lo.zTickText)   _zTickTextFinal  = lo.zTickText;
    if (lo.xyRange)     _xyRangeFinal    = lo.xyRange;
    if (Number.isFinite(lo.aspectZ)) _aspectZFinal = lo.aspectZ;
    if (lo.title)       _titleFinal      = lo.title;
    if (lo.annotations) _annotationsFinal = lo.annotations;
    if (lo.paperAnnotations) _paperAnnotationsFinal = lo.paperAnnotations;
    if (Number.isFinite(lo.height)) _heightFinal = lo.height;
    if (lo.dragmode === false || typeof lo.dragmode === 'string') _dragModeFinal = lo.dragmode;
    if (lo.camera) {
      _cameraFinal = {
        eye:    lo.camera.eye    || _cameraFinal.eye,
        up:     lo.camera.up     || _cameraFinal.up,
        center: lo.camera.center || _cameraFinal.center
      };
    }
  }
  if (extOpts && extOpts.titleSuffix) {
    _titleFinal = _titleFinal + extOpts.titleSuffix;
  }
  const _xAxisClinicalTitle3D = _cvEnFaceXAxisTitleForSide(sceneEyeSide);
  const _compactClinicalAxes3D = !!(extOpts && extOpts.compactClinicalAxes);
  const _axisTitleFont3D = _compactClinicalAxes3D
    ? { color: '#64748b', size: 10 } : { color: '#64748b' };
  const _axisTickFont3D = _compactClinicalAxes3D
    ? { color: '#64748b', size: 9 } : { color: '#64748b' };

  // R181 — Lighter axis labels and tick text so they don't fight the
  // bright surfaces / annotations (T / N / S / I cardinals).  We pin
  // color: '#64748b' (slate-500) for ALL three axes' title + tick text
  // and keep the gridlines as subtle navy.
  const _plotCompletion = _safePlot(plotDiv, traces, {
    title: { text: _titleFinal, font: { size: 12 } },
    scene: {
      xaxis: {
        title: { text: _compactClinicalAxes3D ? 'X (mm)' : _xAxisClinicalTitle3D, font: _axisTitleFont3D },
        range: _xyRangeFinal,
        dtick: 1, tick0: 0,
        gridcolor: 'rgba(15,52,96,0.15)', showgrid: true,
        zerolinecolor: 'rgba(15,52,96,0.4)',
        color: '#64748b', tickfont: _axisTickFont3D,
        // R192b — Plotly draws a coloured "wall" rectangle behind each axis
        // by default (rgb(230,244,220) green-tinted on light themes). On a
        // 3D scene viewed from above, the bottom wall appears as a large
        // green/yellow rectangle around the cornea. We disable all three
        // walls so only the data is rendered.
        showbackground: false
      },
      yaxis: {
        title: { text: 'Y (mm)', font: _axisTitleFont3D },
        range: _xyRangeFinal,
        dtick: 1, tick0: 0,
        gridcolor: 'rgba(15,52,96,0.15)', showgrid: true,
        zerolinecolor: 'rgba(15,52,96,0.4)',
        color: '#64748b', tickfont: _axisTickFont3D,
        showbackground: false
      },
      zaxis: {
        // R118e — display in MILLIMETRES (label + tick text), even though
        // internal Z values stay in µm. Major ticks every 1 mm.
        title: { text: _compactClinicalAxes3D ? 'Depth (mm)' : 'Z (mm) — axial depth', font: _axisTitleFont3D },
        range: _zRangeFinal,
        tickmode: 'array',
        tickvals: _zTickValsFinal,
        ticktext: _zTickTextFinal,
        gridcolor: 'rgba(15,52,96,0.15)', showgrid: true,
        zerolinecolor: 'rgba(15,52,96,0.4)',
        color: '#64748b', tickfont: _axisTickFont3D,
        showbackground: false
      },
      aspectmode: 'manual',
      aspectratio: { x: 1, y: 1, z: _aspectZFinal },
      camera: _cameraFinal,
      annotations: _annotationsFinal,
    },
    height: _heightFinal, margin: { t: 50, b: 20, l: 10, r: 80 },
    legend: { orientation: 'h', x: 0, y: -0.05, font: { size: 10 } },
    showlegend: !(extOpts && extOpts.hideLegend),
    annotations: _paperAnnotationsFinal,
    dragmode: _dragModeFinal,
  }, {
    // R117c — re-enable mouse-wheel zoom (R116b had disabled it). With the
    // R117b 5 mm-deep scene (cornea + pupil + IOL at real ELP), zoom is
    // genuinely useful to inspect each plane separately. We keep the
    // Plotly logo hidden and the modebar with zoom/pan available.
    scrollZoom: !(extOpts && extOpts.lockCamera),
    displayModeBar: !(extOpts && extOpts.hideModebar),
    displaylogo: false
  });
  if (extOpts && typeof extOpts.onPlotReady === 'function') {
    const notifyReady = function () {
      try { extOpts.onPlotReady(plotDiv); } catch (e) {
        if (typeof console !== 'undefined' && console.warn) console.warn('[plot3DCorneaIOL onPlotReady]', e && e.message);
      }
    };
    if (_plotCompletion && typeof _plotCompletion.then === 'function') _plotCompletion.then(notifyReady, notifyReady);
    else notifyReady();
  }
  return plotDiv;
}

// Explicit classic-script exports. The shared triptych consumes this small
// rendering API irrespective of how the host bundles top-level declarations.
if (typeof window !== 'undefined') {
  window.plot3DCorneaIOL = plot3DCorneaIOL;
  window._cvResolveRenderPose = _cvResolveRenderPose;
  window._cvEstimateELPmmForRender = _cvEstimateELPmmForRender;
  window._cvEyeSideCanonical = _cvEyeSideCanonical;
  window._cvTemporalEnFaceDisplaySignForSide = _cvTemporalEnFaceDisplaySignForSide;
  window._cvCardinalXLabelsForSide = _cvCardinalXLabelsForSide;
  window._cvPupilPointEyeFromPose = _cvPupilPointEyeFromPose;
  window._cvResolveTiltNormalEyeFromPose = _cvResolveTiltNormalEyeFromPose;
  window._cvResolveAnatomicIOLForRender = _cvResolveAnatomicIOLForRender;
  window._cvBuildAnatomicIOLDisclosure = _cvBuildAnatomicIOLDisclosure;
  window._cvBuildAnatomicIOLDetails = _cvBuildAnatomicIOLDetails;
  window._cvPurgePlotlyDescendants = _cvPurgePlotlyDescendants;
}



// ┌──────────────────────────────────────────────────────────────────────────┐
// │  §5  DEMO & DATA — Example corneas, auto-rotation, Scansys support    │
// └──────────────────────────────────────────────────────────────────────────┘
