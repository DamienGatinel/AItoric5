// src/ui/configBridge.js
//
// Extrait de src/app-monolith.js sans modification.
// 7 fonctions (APP=0, DOM=10).
// Liste : collectChromaticConfigFromUI, collectSCEConfigFromUI, collectRuntimeConfigFromUI, mtfUnitLabel, mtfFreqDisplayValue, mtfFreqLabel, mtfaRangeLabel

// ============================================================
//  UI → CONFIG BRIDGE
//  These functions read DOM elements and return plain config
//  objects. They are NOT part of the pure optical core.
//  The core only receives validated config objects.
// ============================================================

function collectChromaticConfigFromUI() {
  var polyEnabled = !!(document.getElementById('cfgPolyEnable') || {}).checked;
  var polyPreset = (document.getElementById('cfgPolyPreset') || {}).value || 'photopic5';
  var refEl = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgPolyRefNm'));
  var polyRefWavelengthNm = refEl ? Number(refEl.value) : getDefaultImportedWavefrontRefNm();
  if (!Number.isFinite(polyRefWavelengthNm)) polyRefWavelengthNm = WF_REF_LAMBDA_NM_DEFAULT;
  var polySpectrum = polyPreset === 'photopic3' ? buildFastPhotopicSpectrum543() : buildDefaultPhotopicSpectrum543();
  var shiftEl = /** @type {HTMLTextAreaElement|null} */ (document.getElementById('cfgPolyShiftTable'));
  var polyShiftByNm = parseNmValuePairs(shiftEl ? shiftEl.value : '');
  return { polyEnabled: polyEnabled, polyPreset: polyPreset, polyRefWavelengthNm: polyRefWavelengthNm, polySpectrum: polySpectrum, polyShiftByNm: polyShiftByNm };
}
// Backward-compatible alias
var readChromaticConfig = collectChromaticConfigFromUI;

function collectSCEConfigFromUI() {
  var el = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgSCE'));
  var enabled = el ? el.checked : true;
  var rho = parseFloatSafe((document.getElementById('cfgSCERho') || {}).value, 0.05);
  return { sceEnabled: enabled, sceRho: rho };
}
// Backward-compatible alias
var readSCEConfig = collectSCEConfigFromUI;

/**
 * Read all simulation parameters from the DOM form fields.
 * Returns a plain config object with no DOM references (pure data).
 * Does NOT validate — call validateRuntimeConfig() separately.
 *
 * @returns {RuntimeConfig}
 */
function collectRuntimeConfigFromUI() {
  var getInputVal = function(id, defaultVal) {
    var el = document.getElementById(id);
    return el && el.value ? el.value : (defaultVal || '');
  };
  var getSelectVal = function(id, defaultVal) {
    var el = document.getElementById(id);
    return el && el.value ? el.value : (defaultVal || '');
  };
  var cfg = {
    wavelength: parseFloat(getInputVal('cfgWavelength', '550')),
    nAir: parseFloat(getInputVal('cfgNair', '1.0')),
    nCornea: parseFloat(getInputVal('cfgNcornea', '1.376')),
    nAq: parseFloat(getInputVal('cfgNaq', '1.336')),
    fEye: parseFloat(getInputVal('cfgFeye', '22.5')),
    gridN: parseInt(getInputVal('cfgGridN', '256'), 10),
    padFactor: parseInt(getInputVal('cfgPad', '4'), 10),
    sign: parseInt(getInputVal('cfgSign', '1'), 10),
    scale: parseFloat(getInputVal('cfgScale', '1.0')),
    corneaModel: getSelectVal('cfgCorneaModel', 'ellipsoid'),
    vergMin: parseFloat(getInputVal('cfgVergMin', '-3.0')),
    vergMax: parseFloat(getInputVal('cfgVergMax', '3.0')),
    vergStep: parseFloat(getInputVal('cfgVergStep', '0.1')),
    defocusMode: getSelectVal('cfgDefocusMode', 'refPupil'),
    defocusRefPupilMm: parseFloat(getInputVal('cfgDefocusRefPupil', '3.0')),
    snellen: getInputVal('cfgSnellen', 'auto'),
    mtfFreqs: [20, 50, 100],
    primaryFreq: 50,
    mtfaMaxFreq: 50,
    mtfaStep: 5,
    mtfaAngles: 32,
    // Audit 2026-05-04 — bumped from 32 → 64 to attenuate angular-sampling
    // notches on through-focus curves of strongly anisotropic IOLs (multi-
    // focal / EDOF). Cost is negligible (radial averaging is hors-FFT) ;
    // the change does not impact Strehl, MTFa, or VSOTF.
    mtfrAngles: 64,
    mtfUnits: (function(){
      try {
        var r = document.querySelector('input[name="cfgMtfUnits"]:checked');
        return (r && r.value === 'cydeg') ? 'cydeg' : 'cymm';
      } catch(e) { return 'cymm'; }
    })(),
    mtfSTMode: (function(){
      try {
        var r = document.querySelector('input[name="cfgMtfSTMode"]:checked');
        return (r && r.value === 'axesXY') ? 'axesXY' : 'principal';
      } catch(e) { return 'principal'; }
    })(),
    // Round 4.3 — when true, sweepThroughFocus stores a copy of the PSF
    // on each tfRow so the Reading-TF VA-threshold sweep can reuse them
    // without recomputing the optical pipeline. Toggled by the
    // "Cache PSFs" checkbox on the Reading TF toolbar OR by selecting the
    // R69 dropdown option "Through-focus + MTF vs freq curves". Off by
    // default because each PSF copy is m·m floats (~512 KB at m=256, up to
    // ~8 MB at m=1024 with padFactor=2 ; ~30 vergences typical → 60-240 MB).
    cacheTfPsfs: (function(){
      try {
        // R69 — the dropdown option 'tf_freq_curves' OR 'all' enables the
        // PSF cache so the MTF vs freq tab can read tfRow.psf without
        // recomputing the whole pipeline.
        var sel = document.getElementById('cfgCompareOutputs');
        if (sel && (sel.value === 'tf_freq_curves' || sel.value === 'all')) return true;
        var cb = document.getElementById('readingTFCachePSFs');
        return !!(cb && cb.checked);
      } catch(e) { return false; }
    })(),
    // Audit 2026-05-05 (B1.6 — Gemini software audit) — apex vs pupil center.
    //
    // Position of the entrance pupil center in the corneal-apex reference
    // frame (mm). Used by corneaPhaseScreenOPD to translate sampling
    // coordinates from the Pentacam-apex-centered elevation map onto the
    // pupil-centered simulation grid.
    //
    // R74 convention : RAW corneal-elevation grid frame.
    //   dx > 0 = pupil center is temporal of apex in OD, nasal of apex in OS
    //            (Pentacam patient-right +X; the elevation grid is not mirrored)
    //   dy > 0 = pupil center is superior of apex
    //   default {0, 0} = legacy behaviour (apex aligned with pupil center)
    //
    // Future : auto-fill from Pentacam CSV "Pupil Center X / Y" field.
    // Read from optional UI inputs cfgApexPupilOffsetX / cfgApexPupilOffsetY ;
    // if absent, defaults to 0/0 → no breaking change.
    //
    // Distinct from cfg.iolPose.dec{X,Y}mm (post-op IOL decentration in
    // capsular bag) and from chord α (foveal offset → IOL tilt). All three
    // can coexist in a single simulation.
    apexPupilOffsetMm: (function(){
      try {
        var dx = parseFloat(getInputVal('cfgApexPupilOffsetX', '0'));
        var dy = parseFloat(getInputVal('cfgApexPupilOffsetY', '0'));
        return {
          dx: Number.isFinite(dx) ? dx : 0,
          dy: Number.isFinite(dy) ? dy : 0
        };
      } catch(e) { return { dx: 0, dy: 0 }; }
    })()
  };
  if (cfg.defocusMode !== 'refPupil') cfg.defocusMode = 'perPupil';

  if (!Number.isFinite(cfg.defocusRefPupilMm) || cfg.defocusRefPupilMm <= 0) {
    cfg.defocusRefPupilMm = 3.0;
  }
  // MTF units: internal sampling is always done in cy/mm (the Fourier grid is
  // naturally cy/mm because dxRetMm is retinal mm). Slots mtf20/mtf50/mtf100
  // are OPAQUE SCHEMA LABELS: they mean "low / mid / high frequency slot" and
  // their meaning depends on cfg.mtfUnits:
  //   - cy/mm  mode: slots represent 20 / 50 / 100 cy/mm
  //   - cy/deg mode: slots represent 10 / 30 / 60 cy/deg (round clinical values)
  //     which get converted to their cy/mm equivalents for the FFT sampler.
  // The display labels in the UI/plots/exports show the RAW clinical values
  // (20/50/100 or 10/30/60) with the correct unit suffix.
  // Conversion factor (cy/mm)/(cy/deg) = 1 / (mm per degree on retina).
  // retinalMmPerDegree(fEye) = fEye · tan(1°) ≈ 0.3927 mm/deg at f=22.5 mm,
  // so cymmPerCydeg ≈ 2.546 cy/mm per cy/deg. A previous version used the
  // reciprocal (fEye·π/180) which is mm/deg — that was wrong by ~6.5×.
  var _mmPerDeg_cfg = retinalMmPerDegree(cfg.fEye);
  cfg.mmPerDegRetina = _mmPerDeg_cfg;
  cfg.cymmPerCydeg = (Number.isFinite(_mmPerDeg_cfg) && _mmPerDeg_cfg > 0)
    ? (1.0 / _mmPerDeg_cfg)
    : (180.0 / (Math.PI * cfg.fEye));
  if (cfg.mtfUnits === 'cydeg') {
    // Clinical slots in cy/deg (round values)
    cfg.mtfFreqsDisplay    = [10, 30, 60];
    cfg.primaryFreqDisplay = 30;
    cfg.mtfaMaxFreqDisplay = 60;
    cfg.mtfaStepDisplay    = 5;
    // Convert cy/deg → cy/mm for the internal FFT samplers
    cfg.mtfFreqs    = cfg.mtfFreqsDisplay.map(function(f){ return f * cfg.cymmPerCydeg; });
    cfg.primaryFreq = cfg.primaryFreqDisplay * cfg.cymmPerCydeg;
    cfg.mtfaMaxFreq = cfg.mtfaMaxFreqDisplay * cfg.cymmPerCydeg;
    cfg.mtfaStep    = cfg.mtfaStepDisplay    * cfg.cymmPerCydeg;
  } else {
    cfg.mtfFreqsDisplay    = cfg.mtfFreqs.slice();   // [20, 50, 100] cy/mm
    cfg.primaryFreqDisplay = cfg.primaryFreq;
    cfg.mtfaMaxFreqDisplay = cfg.mtfaMaxFreq;
    cfg.mtfaStepDisplay    = cfg.mtfaStep;
  }
  cfg.logmar = snellenToLogmar(cfg.snellen);
  Object.assign(cfg, collectSCEConfigFromUI());
  Object.assign(cfg, collectChromaticConfigFromUI());
  return cfg;
}

// ── MTF unit display helpers (cy/mm <-> cy/deg) ──
// All internal MTF sampling is done in cy/mm. These helpers convert ONLY for display
// (axes, legends, table headers, CSV/PDF labels). cfg.mtfUnits is set in readSimulationUI.
function mtfUnitLabel(cfg) {
  return (cfg && cfg.mtfUnits === 'cydeg') ? 'cy/deg' : 'cy/mm';
}
function mtfFreqDisplayValue(fCymm, cfg) {
  if (cfg && cfg.mtfUnits === 'cydeg') {
    var k = cfg.cymmPerCydeg || (1.0 / retinalMmPerDegree(cfg.fEye));
    if (!Number.isFinite(k) || k <= 0) return fCymm;
    return fCymm / k;
  }
  return fCymm;
}
function mtfFreqLabel(fCymm, cfg) {
  var v = mtfFreqDisplayValue(fCymm, cfg);
  var u = mtfUnitLabel(cfg);
  // round: 1 decimal for cy/deg (since they’re fractional), integer for cy/mm
  var rounded = (cfg && cfg.mtfUnits === 'cydeg')
    ? (Math.round(v * 10) / 10)
    : Math.round(v);
  return rounded + ' ' + u;
}
function mtfaRangeLabel(cfg) {
  var u = mtfUnitLabel(cfg);
  var maxD = (cfg && Number.isFinite(cfg.mtfaMaxFreqDisplay)) ? Math.round(cfg.mtfaMaxFreqDisplay) : Math.round((cfg && cfg.mtfaMaxFreq) || 50);
  return '0–' + maxD + ' ' + u;
}

// ── Pure chromatic helper (no DOM) ──
// ── [N3] chromaticFocusShiftD deplacee vers src/core/utils.js (globale hoistee) ──

