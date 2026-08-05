// src/core/cornea.js
//
// Modeles de cornee de reference : cornee "ISO/ANSI perfect" (SA reference)
// et cornee biconique (modele d'oeil de reference).
//
// 6 fonctions :
//   - zernikeZ40OSA(rho, theta)             : mode Zernike Z(4,0) norme OSA
//   - synthesizePerfectCorneaISOOPD(...)     : synthese OPD cornee ISO perfect
//   - biconicSagMm(x, y, Rx, Ry, Qx, Qy)     : sagitta biconique
//   - buildBiconicSurface(...)               : construction surface biconique
//   - buildReferenceBiconicCornea(...)       : cornee de reference biconique
//   - loadReferenceBiconicCornea(...)        : chargement (utilise APP.appState
//                                              et document.getElementById)
//
// Dependances runtime :
//   - APP.appState          : initialise par src/app-monolith.js
//   - document.getElementById : global navigateur
//   - plotCorneaMaps, refreshCorneaInputModeUI, checkReady, console.warn
//     : restent dans src/app-monolith.js
//
// Extrait de src/app-monolith.js sans modification de code.

// ============================================================
//  PERFECT CORNEA (ISO/ANSI SA REFERENCE) HELPERS
// ============================================================

const DEFAULT_ISO_CORNEA_SA_UM_6MM = 0.28;

function zernikeZ40OSA(rho) {
  const rho2 = rho * rho;
  return Math.sqrt(5) * (6 * rho2 * rho2 - 6 * rho2 + 1);
}

function synthesizePerfectCorneaISOOPD(X, Y, mask, N, pupilRadiusMm, opts) {
  opts = opts || {};

  const refDiamMm = Number.isFinite(opts.refDiamMm) ? opts.refDiamMm : 6.0;
  const saRefUm6mm = Number.isFinite(opts.saRefUm6mm) ? opts.saRefUm6mm : DEFAULT_ISO_CORNEA_SA_UM_6MM;

  // 4th-order scaling from 6 mm reference pupil to current pupil
  const coeffAtPupil = saRefUm6mm * Math.pow((2 * pupilRadiusMm) / refDiamMm, 4);

  const opd = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    if (!mask[i]) continue;
    const rho = Math.min(1, Math.hypot(X[i], Y[i]) / pupilRadiusMm);
    opd[i] = coeffAtPupil * zernikeZ40OSA(rho);
  }

  return {
    opd,
    coeffAtPupil,
    saRefUm6mm,
    refDiamMm
  };
}

// ============================================================
//  PERFECT CORNEA MODEL EYE — biconic geometric surface
//  (feature-flagged: INTERNAL_SYNTHETIC_CORNEA)
// ============================================================
function biconicSagMm(x, y, Rx, Ry, Qx, Qy) {
  var cx = 1 / Rx;
  var cy = 1 / Ry;
  var rad = 1 - (1 + Qx) * cx * cx * x * x - (1 + Qy) * cy * cy * y * y;
  if (rad <= 0) return NaN;
  var denom = 1 + Math.sqrt(rad);
  return (cx * x * x + cy * y * y) / denom;
}

function buildBiconicSurface(params) {
  var diameterMm = Number.isFinite(params.diameterMm) ? params.diameterMm : 10.0;
  var gridN      = Number.isFinite(params.gridN)      ? params.gridN      : 141;
  var half = diameterMm / 2;
  var x = linspace(-half, half, gridN);
  var y = linspace(-half, half, gridN);
  var z = new Float64Array(gridN * gridN);
  for (var iy = 0; iy < gridN; iy++) {
    for (var ix = 0; ix < gridN; ix++) {
      var xx = x[ix], yy = y[iy];
      var r = Math.hypot(xx, yy);
      z[iy * gridN + ix] = (r <= half) ? biconicSagMm(xx, yy, params.Rx, params.Ry, params.Qx, params.Qy) : NaN;
    }
  }
  var surf = attachUniformGridMeta({ x: x, y: y, z: z, nx: gridN, ny: gridN });
  addGradientsToSurf(surf);
  return surf;
}

function buildReferenceBiconicCornea(params) {
  params = Object.assign({
    diameterMm:  10.0,
    gridN:       141,
    thicknessMm: 0.55,
    antRx: 7.80,  antRy: 7.80,  antQx: -0.26, antQy: -0.26,
    postRx: 6.40, postRy: 6.40, postQx: -0.24, postQy: -0.24,
    // R119 (audit 3D cornea, ported to AItoric 2026-07-03) — posterior shell model.
    // 'physiologic_pachymetry' (default): posterior = anterior + t(r) with
    //   t(r) = central CCT + peripheralThickeningUmPerMm2 · r²  (µm→mm)
    //   → CCT 550 µm gives ≈ 732 µm at r=5.5 mm, physiologic for a reference
    //   cornea. The legacy geometric construction (central CCT + independent
    //   posterior biconic sag, which produced a non-physiologic ~1.23 mm at
    //   r=5.5 mm with Rpost=6.40) remains available for audit/research via
    //   posteriorShellModel: 'independent_biconic'.
    posteriorShellModel: 'physiologic_pachymetry',
    peripheralThickeningUmPerMm2: 6.0
  }, params || {});

  // Internal guard-rails (valid even if called outside the UI)
  function guardR(name, v) { if (v <= 0 || v > 50) throw new Error('buildReferenceBiconicCornea: ' + name + '=' + v + ' out of range'); return v; }
  function guardQ(name, v) { if (v < -1 || v > 1)  throw new Error('buildReferenceBiconicCornea: ' + name + '=' + v + ' out of range'); return v; }
  guardR('antRx', params.antRx);   guardR('antRy', params.antRy);
  guardR('postRx', params.postRx); guardR('postRy', params.postRy);
  guardQ('antQx', params.antQx);   guardQ('antQy', params.antQy);
  guardQ('postQx', params.postQx); guardQ('postQy', params.postQy);
  if (params.thicknessMm <= 0 || params.thicknessMm > 2) throw new Error('buildReferenceBiconicCornea: invalid thickness ' + params.thicknessMm);

  var front = buildBiconicSurface({
    diameterMm: params.diameterMm, gridN: params.gridN,
    Rx: params.antRx, Ry: params.antRy, Qx: params.antQx, Qy: params.antQy
  });

  var _shellMode = (params.posteriorShellModel === 'independent_biconic')
    ? 'independent_biconic' : 'physiologic_pachymetry';

  var N = front.nx * front.ny;
  var backZ = new Float64Array(N);
  var brfZ = new Float64Array(N);
  var backLocal;
  if (_shellMode === 'physiologic_pachymetry') {
    // R119 — posterior built FROM the anterior surface + physiologic
    // pachymetry profile t(r) = CCT + k·r² (k in µm/mm², r in mm).
    var _kmm = (Number.isFinite(params.peripheralThickeningUmPerMm2)
      ? params.peripheralThickeningUmPerMm2 : 6.0) * 1e-3;   // µm/mm² → mm/mm²
    for (var ip = 0; ip < N; ip++) {
      var fzp = front.z[ip];
      if (!Number.isFinite(fzp)) { backZ[ip] = NaN; brfZ[ip] = NaN; continue; }
      var xi = front.x[ip % front.nx], yi = front.y[(ip / front.nx) | 0];
      var tmm = params.thicknessMm + _kmm * (xi * xi + yi * yi);
      brfZ[ip] = tmm;
      backZ[ip] = fzp + tmm;
    }
    // validation below inspects backLocal-finite samples: mirror the front mask
    backLocal = { z: front.z, nx: front.nx, ny: front.ny };
  } else {
    backLocal = buildBiconicSurface({
      diameterMm: params.diameterMm, gridN: params.gridN,
      Rx: params.postRx, Ry: params.postRy, Qx: params.postQx, Qy: params.postQy
    });
    for (var i = 0; i < N; i++) {
      var bl = backLocal.z[i], fz = front.z[i];
      backZ[i] = Number.isFinite(bl) ? params.thicknessMm + bl : NaN;
      brfZ[i] = (Number.isFinite(backZ[i]) && Number.isFinite(fz)) ? (backZ[i] - fz) : NaN;
    }
  }
  // Post-construction geometric validation: catch extreme parameter combinations
  // that produce non-physical corneas (non-finite samples or dangerously thin zones)
  // NOTE: buildBiconicSurface() sets NaN outside the corneal disc, so on a square
  // grid the finite fraction is ~π/4 ≈ 0.785.  We must validate only against
  // points that lie inside both the front and back corneal zones.
  var insideCount = 0;
  var finiteCount = 0;
  var minThick = Infinity;

  for (var vi = 0; vi < N; vi++) {
    var frontOk = Number.isFinite(front.z[vi]);
    var backOk  = Number.isFinite(backLocal.z[vi]);
    if (!frontOk || !backOk) continue;

    insideCount++;

    var t = brfZ[vi];
    if (!Number.isFinite(t)) continue;
    finiteCount++;
    if (t < minThick) minThick = t;
  }

  if (insideCount < 1000) {
    throw new Error('Synthetic cornea invalid: too few valid corneal samples');
  }

  if (finiteCount < 0.99 * insideCount) {
    throw new Error(
      'Synthetic cornea invalid: too many non-finite thickness samples (' +
      finiteCount + '/' + insideCount + ')'
    );
  }

  if (!(minThick > 0.05)) {
    throw new Error(
      'Synthetic cornea invalid: minimum local thickness ' +
      (minThick * 1000).toFixed(0) + ' µm <= 50 µm'
    );
  }

  var back = attachUniformGridMeta({
    x: front.x.slice(), y: front.y.slice(), nx: front.nx, ny: front.ny, z: backZ
  });
  var backRelFront = attachUniformGridMeta({
    x: front.x.slice(), y: front.y.slice(), nx: front.nx, ny: front.ny, z: brfZ
  });
  addGradientsToSurf(back);
  addGradientsToSurf(backRelFront);

  // Synthetic sagittal curvature maps — same generator for front and back
  // (ensures homogeneous convention across both surfaces)
  var sagFront = (typeof synthesizeSagittalCurvatureMap === 'function')
    ? synthesizeSagittalCurvatureMap(front, +0.3375)
    : null;

  // Synthetic pachymetry (µm)
  var pachyZ = new Float64Array(N);
  for (var pi = 0; pi < N; pi++) {
    pachyZ[pi] = Number.isFinite(brfZ[pi]) ? brfZ[pi] * 1000 : NaN;
  }
  var pachyMap = attachUniformGridMeta({ x: front.x.slice(), y: front.y.slice(), z: pachyZ, nx: front.nx, ny: front.ny });

  // Synthetic posterior sagittal curvature (delta_n = -0.04 for posterior surface in D)
  var sagBack = (typeof synthesizeSagittalCurvatureMap === 'function')
    ? synthesizeSagittalCurvatureMap(back, -0.04)
    : null;

  return {
    synthetic: true,
    kind: 'synthetic_biconic_cornea',
    front: front,
    back: back,
    backRelFront: backRelFront,
    curvature: { sagFront: sagFront, sagBack: sagBack },
    pachymetry: pachyMap,
    centralThicknessUm: params.thicknessMm * 1000,
    metadata: { synthetic: true, label: 'Reference biconic cornea (model eye)', eye: params.eyeSide || 'OD',
                centralThicknessUm: params.thicknessMm * 1000,
                posteriorShellModel: _shellMode,
                peripheralThickeningUmPerMm2: (_shellMode === 'physiologic_pachymetry')
                  ? (Number.isFinite(params.peripheralThickeningUmPerMm2) ? params.peripheralThickeningUmPerMm2 : 6.0)
                  : null }
  };
}

// R158a / R162 — Patient-specific orientation handling for the synthetic
// biconic cornea.  Biconic is a perfectly axisymmetric model eye : any non-
// zero κ/chord/tilt/decentration would be a patient feature that doesn't
// apply.  R158a wrote zeros into the inputs ; R162 makes this reversible
// and restricts the mode select so the user cannot pick a pose mode that
// only makes sense on a real patient cornea (pentacam / biometric).
//
//   _BIC_FIELDS  : every input that holds a patient-specific pose value.
//   _BIC_MODES_DISABLED : pose modes that need a real patient cornea.
//
// Snapshot stored on `window.__AIOLSCI_R162_biconicSnapshot` (resilient to
// hot-reloads of the script).
var _BIC_FIELDS = [
  'cfgPhysAlphaDeg', 'cfgPhysTemporalDecMm',
  'cfgPhysCustTiltH', 'cfgPhysCustTiltV',
  'cfgPhysCustDecX',  'cfgPhysCustDecY',
  'cfgPhysBioChordMu', 'cfgPhysBioChordAlpha',
  'cfgPhysBioLensTilt', 'cfgPhysBioPupilDecMm',
  // R172 — Raw-grid pupil-center offset (X +nasal OD / +temporal OS,
  // Y +superior).  A biconic synthetic cornea has no Pentacam CUR.csv
  // [PUPIL] block to auto-fill from, so the field must be reset to 0,0
  // (concentric with vertex).  Snapshot/restore is automatic.
  'cfgPupilCenterX', 'cfgPupilCenterY',
  // R178a — ELP (Effective Lens Position).  A biconic synthetic cornea
  // has no biometry to feed the Gatinel auto model, so we force the
  // simulation onto a Manual ELP at 4.5 mm (a clinically representative
  // post-op value).  Original Pentacam values are restored on reload.
  'cfgElpSource', 'cfgElpManualMm'
];

// R178a — Non-zero default values written by the biconic reset.  Any
// ID NOT in this map falls back to the default '0'.  These defaults
// are written AFTER the snapshot is taken, so the original Pentacam
// values are restored intact when the user re-loads a measured cornea.
var _BIC_FIELD_OVERRIDES = {
  'cfgElpSource':   'manual',
  'cfgElpManualMm': '4.5'
};
var _BIC_MODES_DISABLED = ['pentacam', 'biometric'];

function _resetPhysicalOrientationFieldsForBiconicR158a() {
  // R162 — Snapshot current input values + active mode BEFORE writing zeros,
  // so we can restore them when the user reloads a real patient cornea.
  try {
    var snapshot = { fields: {}, modeSel: null, modeValue: null };
    for (var i = 0; i < _BIC_FIELDS.length; i++) {
      var el0 = document.getElementById(_BIC_FIELDS[i]);
      if (el0) snapshot.fields[_BIC_FIELDS[i]] = el0.value;
    }
    var modeEl = document.getElementById('cfgPhysPoseMode');
    if (modeEl) {
      snapshot.modeValue = modeEl.value;
      // Remember the previous `disabled` state of every option so we can
      // restore exactly what the user had.
      snapshot.modeSel = Array.prototype.map.call(modeEl.options, function (o) {
        return { value: o.value, disabled: !!o.disabled, hidden: !!o.hidden };
      });
    }
    snapshot.ts = Date.now();
    window.__AIOLSCI_R162_biconicSnapshot = snapshot;
  } catch (_) {}

  // Now zero every patient-specific input — except for fields that have
  // an explicit non-zero default in _BIC_FIELD_OVERRIDES (R178a).
  for (var i = 0; i < _BIC_FIELDS.length; i++) {
    var fid = _BIC_FIELDS[i];
    var el = document.getElementById(fid);
    if (!el) continue;
    var prev = el.value;
    var target = (_BIC_FIELD_OVERRIDES && _BIC_FIELD_OVERRIDES[fid] != null)
      ? _BIC_FIELD_OVERRIDES[fid]
      : '0';
    el.value = target;
    if (prev !== target) {
      try {
        el.dispatchEvent(new Event('input',  { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      } catch (_) {}
    }
  }

  // R178a — Manual ELP input is `disabled` by default in the HTML and
  // is only enabled when ELP source = Manual.  Force-enable it here so
  // the surgeon can edit the 4.5 mm seed value on a biconic surface
  // (no biometry feeds Gatinel auto, so Manual is the only sane mode).
  try {
    var elpManual = document.getElementById('cfgElpManualMm');
    if (elpManual) elpManual.disabled = false;
  } catch (_) {}

  // R162 — Restrict the pose-mode select : a biconic synthetic cornea has no
  // topographer pupillary axis and no patient biometry, so only Population
  // and Custom are meaningful.  We disable the unfit options visually and
  // force the active mode to `custom` (with zeroed inputs).
  try {
    var mEl = document.getElementById('cfgPhysPoseMode');
    if (mEl) {
      for (var j = 0; j < mEl.options.length; j++) {
        var opt = mEl.options[j];
        if (_BIC_MODES_DISABLED.indexOf(opt.value) >= 0) {
          opt.disabled = true;
          opt.dataset._r162DisabledByBiconic = '1';
        }
      }
      // Force a valid selection.
      if (_BIC_MODES_DISABLED.indexOf(mEl.value) >= 0) {
        mEl.value = 'custom';
        try {
          mEl.dispatchEvent(new Event('change', { bubbles: true }));
        } catch (_) {}
      }
    }
  } catch (_) {}

  // Broadcast a pose-changed signal.
  try {
    if (typeof refreshPentacamPoseStatus === 'function') refreshPentacamPoseStatus();
  } catch (_) {}
  try {
    if (typeof refreshAnteriorSegmentTab === 'function') refreshAnteriorSegmentTab();
  } catch (_) {}
}

// R162 — Inverse of the function above.  Called whenever a *measured* cornea
// (Pentacam, MS39, Anterion, Scansys, OPDScan...) is freshly loaded after a
// biconic session.  Re-enables every disabled pose-mode option and restores
// the patient-specific input values that were zeroed out.  Idempotent : if
// no snapshot is stored, the function is a no-op.
function _restorePhysicalOrientationAfterMeasuredCorneaR162() {
  var snap = window.__AIOLSCI_R162_biconicSnapshot;
  if (!snap) return;
  try {
    var mEl = document.getElementById('cfgPhysPoseMode');
    if (mEl) {
      for (var j = 0; j < mEl.options.length; j++) {
        var opt = mEl.options[j];
        if (opt.dataset && opt.dataset._r162DisabledByBiconic === '1') {
          opt.disabled = false;
          delete opt.dataset._r162DisabledByBiconic;
        }
      }
      if (snap.modeValue) {
        mEl.value = snap.modeValue;
        try { mEl.dispatchEvent(new Event('change', { bubbles: true })); } catch (_) {}
      }
    }
    for (var i = 0; i < _BIC_FIELDS.length; i++) {
      var el = document.getElementById(_BIC_FIELDS[i]);
      if (!el || !snap.fields) continue;
      var prevVal = snap.fields[_BIC_FIELDS[i]];
      if (prevVal == null) continue;
      el.value = prevVal;
      try {
        el.dispatchEvent(new Event('input',  { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      } catch (_) {}
    }
  } catch (_) {}
  // Drop the snapshot — restoration completed.
  try { delete window.__AIOLSCI_R162_biconicSnapshot; } catch (_) {
    window.__AIOLSCI_R162_biconicSnapshot = null;
  }
  try {
    if (typeof refreshPentacamPoseStatus === 'function') refreshPentacamPoseStatus();
  } catch (_) {}
  try {
    if (typeof refreshAnteriorSegmentTab === 'function') refreshAnteriorSegmentTab();
  } catch (_) {}
}

// Expose the restore function globally so the parser path (and any other
// "real cornea is now loaded" trigger) can call it without importing.
if (typeof window !== 'undefined') {
  window._restorePhysicalOrientationAfterMeasuredCorneaR162 =
    _restorePhysicalOrientationAfterMeasuredCorneaR162;
}

function loadReferenceBiconicCornea(params) {
  if (!featureEnabled('INTERNAL_SYNTHETIC_CORNEA')) throw new Error('Synthetic cornea feature not enabled');
  clearCorneaDataFields();
  var store = APP.appState.pentacam;
  var cornea = buildReferenceBiconicCornea(params);
  var eyeSide = (params && params.eyeSide) || 'OD';
  store.instrument = 'synthetic';
  store.eyeSide = eyeSide;
  store.elevation = { front: cornea.front, back: cornea.back, backRelFront: cornea.backRelFront };
  store.curvature = cornea.curvature || {};
  store.pachymetry = cornea.pachymetry || null;
  store.metadata = {
    sourceFile: 'Synthetic: Reference biconic cornea (model eye)',
    instrument: 'synthetic', eye: eyeSide, synthetic: true
  };
  store.files.push({
    name: 'synthetic_biconic_cornea_' + eyeSide, type: 'synthetic_cornea',
    instrument: 'synthetic', status: 'ok'
  });
  var modelSel = document.getElementById('cfgCorneaModel');
  if (modelSel) modelSel.value = 'raytrace';
  syncLegacyGlobals();
  updateFileInventory();
  if (typeof refreshCorneaInputModeUI === 'function') refreshCorneaInputModeUI();
  if (typeof checkReady === 'function') checkReady();
  // R158a — zero-out Patient-specific orientation BEFORE plotting so the
  // Anterior Segment tab paints the idealised pose, not a stale patient pose
  // left over from a previous Pentacam load.
  try { _resetPhysicalOrientationFieldsForBiconicR158a(); } catch (e) {
    console.warn('[R158a Synthetic cornea] pose reset:', e && e.message);
  }
  try { plotCorneaMaps(store.elevation); } catch (e) { console.warn('[Synthetic cornea] plotCorneaMaps:', e); }
}
