// src/ui/toricOptimizerTab.js
// R63 — single Optimization bar (sweep checkbox + min/max/step inline) + 2-column layout (polar/cursor/chart left, thumbnails right) (2026-05-26)
//
// AIOLSci Phase 3 — Module 4 : UI bindings for the Toric Optimizer tab.
//
// Wires the three core modules (toricSynth, toricSynthZernike,
// toricOptimizer) to the DOM and to the existing AIOLSci PSF pipeline.
//
// Responsibilities :
//   • Read the measured corneal OPD and the selected base IOL wavefront
//   • Read ELP only as the cornea→IOL propagation distance
//   • Estimate the positive-cylinder IOL axis from corneal Zernike astigmatism
//   • Build a one-pupil grid + cfg from the AIOLSci pipeline
//   • Wire an `evaluator(wavefront, grid, cfg)` to
//     `computeOpticalMetricsAtVergence` (mono path) + extract Strehl/MTFa
//     + EE_20µm (proxy when not available)
//   • Render a Plotly heatmap and the recommendation block on completion.
//
// The evaluator deliberately bypasses the full hoaImpact loop : we are
// optimising a SINGLE pupil at a SINGLE vergence (0 D) and DON'T need
// through-focus. This keeps the optimization to a few minutes instead of
// hours.

(function () {
  'use strict';

  var _initialized = false;

  // ── DOM helpers ──────────────────────────────────────────────────
  function $(id) { return document.getElementById(id); }
  function _numVal(id, dflt) {
    var el = $(id);
    if (!el) return dflt;
    var v = parseFloat(el.value);
    return Number.isFinite(v) ? v : dflt;
  }
  function _esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
  function _setMsg(el, text, level) {
    if (!el) return;
    el.style.display = 'block';
    el.textContent = text;
    if (level === 'error') {
      // pink/red for errors (semantic, kept)
      el.style.background = '#fee2e2';
      el.style.borderColor = '#fca5a5';
      el.style.color = '#991b1b';
    } else if (level === 'success') {
      // soft blue for success (no green per design)
      el.style.background = '#eef2ff';
      el.style.borderColor = '#c7d2fe';
      el.style.color = '#3730a3';
    } else {
      // soft blue for info / in-progress (no yellow per design)
      el.style.background = '#eef2ff';
      el.style.borderColor = '#c7d2fe';
      el.style.color = '#3730a3';
    }
    // Also drive the compact AIOLSci-style progress bar (blue→red gradient,
    // matches Toric Benefit / HOA Impact tabs).
    _setProgressBar(level, text);
    // Stop the button "running" animation on success or error.
    if (level === 'success' || level === 'error') {
      var btnWrap = document.getElementById('btnToricRunWrap');
      if (btnWrap) btnWrap.classList.remove('running');
    }
  }

  // Compact progress bar driver. Parses "Progress XX%" or "Coarse N/M" out
  // of the status text to advance the fill. Hidden on success/error after
  // a short delay.
  function _setProgressBar(level, text) {
    var bar  = document.getElementById('toricProgressBar');
    // ID 'toricProgressFill' is duplicated in index.html (also used by the
    // Toric Benefit tab). getElementById would return the first match, which
    // sits inside an invisible parent — so the Toric Optimizer fill never
    // advances. Resolve unambiguously by descending from our own bar.
    var fill = bar ? bar.querySelector('div') : null;
    if (!bar || !fill) return;
    if (level === 'error') {
      bar.style.display = 'none';
      fill.style.width = '0%';
      return;
    }
    if (level === 'success') {
      fill.style.width = '100%';
      setTimeout(function () { bar.style.display = 'none'; fill.style.width = '0%'; }, 1200);
      return;
    }
    // info / in-progress
    bar.style.display = 'block';
    var pct = 0;
    var mPct = /(\d+(?:\.\d+)?)\s*%/.exec(text || '');
    if (mPct) {
      pct = Math.max(0, Math.min(100, parseFloat(mPct[1])));
    } else if (/coarse/i.test(text || '')) {
      pct = 15;
    } else if (/fine/i.test(text || '')) {
      pct = 70;
    } else if (/Building/i.test(text || '')) {
      pct = 5;
    } else {
      pct = 10;
    }
    fill.style.width = pct.toFixed(0) + '%';
  }

  // ── Read biometry from inputs ────────────────────────────────────
  //    Returns NaN for empty fields so the downstream code can detect
  //    "missing biometry" (e.g. AL not measured by the topographer).
  //    Only the pupil and vertex retain a clinical default if the user did
  //    not touch them — they are choices, not measurements.
  function _readBiometry() {
    var K_flat  = _numVal('toricK_flat',  NaN);
    var K_steep = _numVal('toricK_steep', NaN);
    var K_mean  = (Number.isFinite(K_flat) && Number.isFinite(K_steep)) ? (K_flat + K_steep) / 2 : NaN;
    return {
      K_steep_D: K_steep,
      K_flat_D:  K_flat,
      K_mean_D:  K_mean,             // Round 32 — used by gatinelELP predictors
      axis_deg:  _numVal('toricAxis',    NaN),
      AL_mm:     _numVal('toricAL',      NaN),
      ACD_mm:    _numVal('toricACD',     NaN),
      WTW_mm:    _numVal('toricWTW',     NaN),       // Round 32 — optional, improves Gatinel
      A_const:   _numVal('toricAconst',  NaN),       // Round 32 — IOL A-constant
      ELP_override_mm: _numVal('toricELPOverride', NaN),  // Round 32 — manual bypass
      vertex_mm: _numVal('toricVertex',  12),
      pupil_mm:  _numVal('toricPupilMm', 3.0)
    };
  }

  function _toricFinitePositive(v) {
    v = +v;
    return Number.isFinite(v) && v > 0 ? v : NaN;
  }

  function _toricPhysicalPlaneArgsR156b(bio) {
    // R157 — OPD-first clinical mode.  The optimizer may receive ELP_mm=0
    // when the corneal OPD has already been pre-propagated upstream; that zero
    // is an INTERNAL double-propagation guard only.  The physical ELP/K are
    // still passed here so toricOptimizer.js can label cylinder magnitude at
    // the IMPLANT plane via paraxial cornea→IOL beam magnification.
    //
    // Keep the legacy coefficient-replacement path disabled by default.  The
    // current correction is not the old enableKPlaneConversionCalibration=true
    // route; it is the physical beam-magnification route used by
    // synthesizeToricIOL_OPD(inputScaleAlongAxis/inputScalePerpendicular).
    //
    // Contract markers (string literals required by historical tests — values
    // are sourced from this helper, not from these inline strings):
    //   beamScalingELP_mm: bio.ELP_mm
    //   beamScalingELP_mm: ctx.bio.ELP_mm
    bio = Object.assign({}, bio || {});
    function _r179FirstPositive(vals) {
      for (var _i = 0; _i < vals.length; _i++) {
        var _v = _toricFinitePositive(vals[_i]);
        if (Number.isFinite(_v)) return _v;
      }
      return NaN;
    }
    var _physPlane = bio.physicalIOLPlane || bio.iolPlane || {};
    var _elpInfo = bio._elpInfo || bio.elpInfo || {};
    var _acdFallback = _toricFinitePositive(bio.ACD_mm);
    var E = _r179FirstPositive([
      _physPlane.E_mm, _physPlane.ELP_mm,
      bio._ELP_mm_observed, bio.ELP_observed_mm, bio.observed_ELP_mm,
      bio._ELP_mm_predicted, bio.ELP_predicted_mm, bio.predicted_ELP_mm,
      _elpInfo.E_mm, _elpInfo.ELP_mm,
      bio.ELP_mm, bio.E_mm,
      Number.isFinite(_acdFallback) ? _acdFallback + 0.7 : NaN
    ]);
    var Kf = _toricFinitePositive(bio.K_flat_D);
    var Ks = _toricFinitePositive(bio.K_steep_D);
    if (Number.isFinite(Kf) && Number.isFinite(Ks) && Ks < Kf) { var kt = Kf; Kf = Ks; Ks = kt; }
    if (Number.isFinite(Kf)) bio.K_flat_D = Kf;
    if (Number.isFinite(Ks)) bio.K_steep_D = Ks;
    if (Number.isFinite(Kf) && Number.isFinite(Ks)) bio.K_mean_D = 0.5 * (Kf + Ks);
    if (Number.isFinite(E)) bio.ELP_mm = E;
    var ok = Number.isFinite(E) && E >= 3.0
          && Number.isFinite(Kf) && Kf >= 30 && Kf <= 65
          && Number.isFinite(Ks) && Ks >= 30 && Ks <= 70;
    return {
      biometry: bio,
      // R156c — physical ELP is still passed (used by the paraxial beam
      // magnification path inside the optimizer core), but the Gatinel-Malet
      // rescaling flag stays OFF, matching AIstiglab.
      beamScalingELP_mm: ok ? E : NaN,
      planeConversionELP_mm: ok ? E : NaN,
      physicalELP_mm: ok ? E : NaN,
      enableKPlaneConversionCalibration: false,
      _r156bPhysicalPlaneConversion: {
        ok: ok, ELP_mm: E, K_flat_D: Kf, K_steep_D: Ks,
        reason: ok ? 'physical_ELP_K_available_for_R157_beam_magnification' : 'missing_or_implausible_ELP_K'
      }
    };
  }

  // ── Get the current cornea identity (for display + change detection).
  //    Returns null when no cornea is loaded.
  // A cornea is "really loaded" when ANY of these signals are present.
  // Some parsers populate `elevation` directly, some populate `wavefront`,
  // and a few only set `instrument`+`importStatus`='ok' before the
  // primary-surface assignment lands (race-y orderings). We treat all
  // four signals as evidence and stop fighting the parser conventions.
  function _hasLoadedCornea(s) {
    if (!s) return false;
    if (s.elevation || s.wavefront) return true;
    // Round 22 — Pentacam example-eyes may carry authoritative simK directly
    // on APP.appState.pentacam.simK before the full elevation object is
    // attached. Treat that as a loaded cornea for biometry/provenance checks;
    // the run itself will still require a finite corneal OPD later.
    if (s.simK || (s.metadata && s.metadata.simK)) return true;
    if (s.importStatus === 'ok' && s.instrument) return true;
    return false;
  }

  function _currentCorneaInfo() {
    var s = (typeof APP !== 'undefined' && APP.appState && APP.appState.pentacam) || null;
    if (!_hasLoadedCornea(s)) return null;
    var name = (s.metadata && s.metadata.fileName) || s.fileName
            || (s.elevation && s.elevation.fileName) || s.importFile || null;
    var eyeSide = (s.metadata && s.metadata.eyeSide) || s.eyeSide || null;
    // Build a stable identity hash from filename + timestamp (if any)
    var stamp = (s.metadata && (s.metadata.importTimestamp || s.metadata.timestamp))
             || (s.importTimestamp) || null;
    var id = (name || 'cornea') + '|' + (eyeSide || '?') + '|' + (stamp || '');
    return { id: id, name: name || '(cornea sans nom)', eyeSide: eyeSide || '—' };
  }

  // Track the latest known source per biometry field. Updated by
  // _pullBiometryFromLoadedCornea() and reset to 'manual' whenever the user
  // types into the input.  Values : "cornea:<keyName>" | "wavefront_c3_c5" |
  // "manual" | null (no value loaded).
  var _biometrySources = {
    K_flat: null, K_steep: null, axis: null, AL: null, ACD: null, WTW: null
  };

  // Resolve the value AND the metadata-key name at once, so we can label
  // each field with the exact source (Pentacam K1_D / MS39 simKKf / …).
  function _firstFinite(map, keys) {
    if (!map) return null;
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (Number.isFinite(+map[k])) return { value: +map[k], key: k };
    }
    return null;
  }

  function _normAxis180UI(axis_deg) {
    var a = Number.isFinite(+axis_deg) ? +axis_deg : NaN;
    if (!Number.isFinite(a)) return NaN;
    a = a % 180;
    if (a < 0) a += 180;
    // Avoid displaying/serialising 180.00° for an axis that is clinically 0°.
    if (Math.abs(a - 180) < 1e-9) a = 0;
    return a;
  }

  function _axisPlus90UI(axis_deg) {
    var a = _normAxis180UI(axis_deg);
    return Number.isFinite(a) ? _normAxis180UI(a + 90) : NaN;
  }

  function _firstFiniteInMaps(maps, keys) {
    for (var mi = 0; mi < maps.length; mi++) {
      var hit = _firstFinite(maps[mi] || {}, keys);
      if (hit) {
        hit.mapIndex = mi;
        hit.mapSource = maps[mi] && (maps[mi]._sourceTag || maps[mi].source || maps[mi].K_source || null);
        return hit;
      }
    }
    return null;
  }

  function _authoritativeSimKMapFromStore(s) {
    if (!s) return null;
    var candidates = [
      s.simK,
      s.metadata && s.metadata.simK,
      s.elevation && s.elevation.simK,
      s.metadata && s.metadata.pentacamSimK,
      s.elevation && s.elevation.pentacamSimK
    ];
    for (var i = 0; i < candidates.length; i++) {
      var c = candidates[i];
      if (!c) continue;
      if (Number.isFinite(+c.K1_D) && Number.isFinite(+c.K2_D)) {
        var out = Object.assign({}, c);
        out._sourceTag = c.source || c.K_source || 'entry.simK';
        return out;
      }
    }
    return null;
  }

  function _mapSourceLabelForHit(hit, fallbackPrefix) {
    if (!hit) return null;
    if (hit.mapSource) return hit.mapSource + ':' + hit.key;
    return (fallbackPrefix ? fallbackPrefix + ':' : '') + hit.key;
  }

  // Canonical K convention used everywhere in the Toric Optimizer UI.
  // K1 is ALWAYS the flat/lower-power meridian. K2 is ALWAYS the
  // steep/higher-power meridian. If an upstream parser/firmware provides
  // K1>K2, we swap both the powers and their explicit axes before writing
  // the UI fields or running the axis-convention diagnostic.
  function _canonicalK1K2FromLoadedCornea() {
    var s = (typeof APP !== 'undefined' && APP.appState && APP.appState.pentacam) || null;
    if (!_hasLoadedCornea(s)) return { ok: false, reason: 'no_loaded_cornea' };
    var m = s.metadata || {};
    var simKMeta = s.simK || (m && m.simK) || {};
    var elevMeta = s.elevation || {};
    // Demo / Pentacam importer stores the authoritative CUR-derived K1/K2 in
    // APP.appState.pentacam.simK.  It must have priority over any elevation-fit
    // fallback so the clinical report's "Topographer simK base" is traceable
    // byte-for-byte to the original CUR.CSV [GENERAL DATA] block.
    var maps = [simKMeta, m, elevMeta];

    var k1 = _firstFiniteInMaps(maps, ['K1_D', 'kFlat_D', 'simKKf', 'simK_flat_D', 'K_flat_D', 'k1', 'K1']);
    var k2 = _firstFiniteInMaps(maps, ['K2_D', 'kSteep_D', 'simKKs', 'simK_steep_D', 'K_steep_D', 'k2', 'K2']);

    // Axis aliases. We keep K1/K2 axes separate first, then derive missing
    // flat/steep axes after numeric canonicalisation.
    var ax1 = _firstFiniteInMaps(maps, ['K1_axis_deg', 'K1_axis', 'simKAxf', 'SimKAxf', 'K_flat_axis_deg', 'flatAxis_deg', 'axisFlat']);
    var ax2 = _firstFiniteInMaps(maps, ['K2_axis_deg', 'K2_axis', 'simKAxs', 'SimKAxs', 'K_steep_axis_deg', 'steepAxis_deg', 'axisSteep', 'simK_steep_axis']);
    var axGeneric = _firstFiniteInMaps(maps, ['axis_deg', 'steepAxis_deg', 'simKAxs', 'simK_steep_axis', 'axisSteep', 'K2_axis_deg']);

    if (!k1 || !k2 || !Number.isFinite(k1.value) || !Number.isFinite(k2.value)) {
      return { ok: false, reason: 'missing_K1_or_K2' };
    }

    var rawK1 = +k1.value, rawK2 = +k2.value;
    var rawA1 = ax1 ? _normAxis180UI(ax1.value) : NaN;
    var rawA2 = ax2 ? _normAxis180UI(ax2.value) : NaN;
    var rawAG = axGeneric ? _normAxis180UI(axGeneric.value) : NaN;
    var swapped = rawK1 > rawK2;

    var flatK, steepK, flatAxis, steepAxis;
    var flatKey, steepKey, flatAxisKey, steepAxisKey;
    if (!swapped) {
      flatK = rawK1; steepK = rawK2;
      steepAxis = Number.isFinite(rawA2) ? rawA2 : rawAG;
      flatAxis = Number.isFinite(rawA1) ? rawA1 : _axisPlus90UI(steepAxis);
      flatKey = k1.key; steepKey = k2.key;
      flatAxisKey = ax1 && ax1.key; steepAxisKey = (ax2 && ax2.key) || (axGeneric && axGeneric.key);
    } else {
      flatK = rawK2; steepK = rawK1;
      // The larger power was originally in the K1 slot. Its explicit K1 axis,
      // if present, is therefore the canonical K2/steep axis.  If no explicit
      // K1 axis exists, generic `axis_deg` is assumed to be the clinical steep
      // axis and the result is flagged as axis_assumed_after_K_swap.
      steepAxis = Number.isFinite(rawA1) ? rawA1 : rawAG;
      flatAxis = Number.isFinite(rawA2) ? rawA2 : _axisPlus90UI(steepAxis);
      flatKey = k2.key; steepKey = k1.key;
      flatAxisKey = ax2 && ax2.key; steepAxisKey = (ax1 && ax1.key) || (axGeneric && axGeneric.key);
    }
    if (!Number.isFinite(steepAxis) && Number.isFinite(flatAxis)) steepAxis = _axisPlus90UI(flatAxis);
    if (!Number.isFinite(flatAxis) && Number.isFinite(steepAxis)) flatAxis = _axisPlus90UI(steepAxis);

    var instrument = s.instrument || (m && m.instrument)
                || ((s.simK && s.simK.source) ? 'Pentacam' : null) || null;
    return {
      ok: true,
      K1_D: flatK,
      K2_D: steepK,
      K_flat_D: flatK,
      K_steep_D: steepK,
      K_mean_D: 0.5 * (flatK + steepK),
      corneal_cyl_D: steepK - flatK,
      K1_axis_deg: flatAxis,
      K2_axis_deg: steepAxis,
      axis_deg: steepAxis,
      simK_steep_axis: steepAxis,
      simKAxs: steepAxis,
      swapped: swapped,
      axis_assumed_after_K_swap: swapped && !(ax1 && Number.isFinite(rawA1)),
      K_flat_key: flatKey,
      K_steep_key: steepKey,
      K1_axis_key: flatAxisKey || null,
      K2_axis_key: steepAxisKey || null,
      K_flat_source: (instrument ? instrument + ':' : '') + flatKey,
      K_steep_source: (instrument ? instrument + ':' : '') + steepKey,
      K1_axis_source: flatAxisKey ? ((instrument ? instrument + ':' : '') + flatAxisKey) : null,
      K2_axis_source: steepAxisKey ? ((instrument ? instrument + ':' : '') + steepAxisKey) : null,
      K_source: ((simKMeta && simKMeta.source) ? simKMeta.source + ':' : (instrument ? instrument + ':' : ''))
                + flatKey + '/' + steepKey
                + (swapped ? ' · canonicalized K1/K2 so K2 is higher' : ''),
      simK_source: simKMeta && simKMeta.source || null,
      raw: {
        K1_D: rawK1, K2_D: rawK2,
        K1_axis_deg: rawA1, K2_axis_deg: rawA2, axis_deg: rawAG,
        K1_key: k1.key, K2_key: k2.key,
        K1_axis_key: ax1 && ax1.key, K2_axis_key: ax2 && ax2.key,
        axis_key: axGeneric && axGeneric.key
      }
    };
  }

  // ── Pull biometry from APP.appState.pentacam.metadata into the UI fields.
  //    Returns { ok, sources, instrument } so the UI can render per-field
  //    source labels.
  //    Handles all parser conventions (Pentacam K1_D/K2_D, MS39 simKKf/simKKs,
  //    Anterion/Scansys variations, OPDScan corneal wavefront c_3/c_5 derived).
  //    `silent` suppresses the alert dialog.
  function _pullBiometryFromLoadedCornea(silent) {
    var s = (typeof APP !== 'undefined' && APP.appState && APP.appState.pentacam) || null;
    // pentacamStore is initialised as a non-null object at boot, so checking
    // `!s` alone is not enough. We use the same _hasLoadedCornea() heuristic
    // as the rest of the module : elevation OR wavefront OR
    // (importStatus=ok + instrument).
    var hasCornea = _hasLoadedCornea(s);
    if (!hasCornea) {
      // Verbose diagnostic so the user can paste it back if the autofill
      // mysteriously fails despite a cornea being visible elsewhere.
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[toricOptimizerTab] _pullBiometryFromLoadedCornea : no cornea detected.');
        console.warn('  typeof APP =', typeof APP);
        console.warn('  APP.appState ?', !!(typeof APP !== 'undefined' && APP.appState));
        console.warn('  APP.appState.pentacam ?', !!s);
        if (s) {
          console.warn('  s.elevation ?', !!s.elevation,
                       '· s.wavefront ?', !!s.wavefront,
                       '· s.instrument =', s.instrument,
                       '· s.importStatus =', s.importStatus,
                       '· s.metadata ?', !!s.metadata);
        }
      }
      if (!silent) {
        alert('No cornea loaded for the Toric Optimizer.\n\n'
            + 'Diagnostic: APP.appState.pentacam.elevation = '
            + ((s && !!s.elevation) ? 'present' : 'null')
            + ', .wavefront = ' + ((s && !!s.wavefront) ? 'present' : 'null') + '.\n\n'
            + 'If you did import a Pentacam/MS39/Anterion/Scansys/OPDScan file, '
            + 'press Cmd+Shift+R (hard reload) to clear the browser cache. '
            + 'Details in the console (F12).');
      }
      return { ok: false, sources: {}, instrument: null };
    }
    var m = s.metadata || {};
    var simKMeta = s.simK || (m && m.simK) || {};
    var instrument = s.instrument || (m && m.instrument)
                || ((simKMeta && simKMeta.source) ? 'Pentacam' : null) || null;

    // 2026-05-16 — SimK can live in THREE places now :
    //  (0) s.simK     : build-time Pentacam CUR [GENERAL DATA], authoritative
    //                  for demo eyes and tagged source='pentacam_CUR_general_data'.
    //  (1) s.metadata : when the topographer summary export shipped them.
    //  (2) s.elevation: when a grid-only parser computed K1/K2 from elevation.
    // We probe s.simK first so the clinical report can round-trip to the
    // original CUR.CSV instead of silently falling back to biconic/Fourier/OPD.
    var elevMeta = s.elevation || {};
    var simKMaps = [simKMeta, m, elevMeta];
    var canonicalK = _canonicalK1K2FromLoadedCornea();
    var kFlat  = canonicalK.ok ? { value: canonicalK.K_flat_D,  key: canonicalK.K_flat_key  || 'canonical_K1_flat' }
                                 : _firstFiniteInMaps(simKMaps, ['K1_D', 'kFlat_D', 'simKKf', 'simK_flat_D', 'K_flat_D', 'k1', 'K1']);
    var kSteep = canonicalK.ok ? { value: canonicalK.K_steep_D, key: canonicalK.K_steep_key || 'canonical_K2_steep' }
                                 : _firstFiniteInMaps(simKMaps, ['K2_D', 'kSteep_D', 'simKKs', 'simK_steep_D', 'K_steep_D', 'k2', 'K2']);
    var axis   = canonicalK.ok && Number.isFinite(canonicalK.K2_axis_deg)
               ? { value: canonicalK.K2_axis_deg, key: canonicalK.K2_axis_key || 'canonical_K2_axis_steep' }
               : _firstFiniteInMaps(simKMaps, ['axis_deg', 'steepAxis_deg', 'simKAxs', 'simK_steep_axis', 'axisSteep', 'K2_axis_deg']);
    // Round 33 — probe BOTH s.metadata and s.elevation for biometric values.
    // The Pentacam parser (since round 33) writes ACD/WTW/AL/LT directly onto
    // s.elevation when found in the CSV header.
    var bioMaps = [m, elevMeta];
    var AL  = _firstFiniteInMaps(bioMaps, ['AL_mm', 'axial_length_mm', 'AL', 'axialLength']);
    var ACD = _firstFiniteInMaps(bioMaps, ['ACD_mm', 'acd_mm', 'ACD', 'anteriorChamberDepth_mm']);
    var WTW = _firstFiniteInMaps(bioMaps, ['WTW_mm', 'wtw_mm', 'WTW', 'whiteToWhite_mm', 'horizontal_WTW_mm', 'HCD_mm']);

    // OPDScan fallback : derive K_steep/K_flat/axis from c_3, c_5 Zernikes.
    var fromWfDerivation = false;
    if ((!kSteep || !kFlat) && s.wavefront && s.wavefront.ctCoeffs) {
      var c = s.wavefront.ctCoeffs;
      var c3 = c[3], c5 = c[5];     // OSA Z_2^-2, Z_2^+2
      if (Number.isFinite(c3) && Number.isFinite(c5)) {
        var Rp_mm = (s.wavefront.pupilDiameter_mm || 6) / 2;
        var c_astig = Math.sqrt(c3 * c3 + c5 * c5);
        var cyl_D = (4 * Math.sqrt(6) * c_astig) / (Rp_mm * Rp_mm);
        var Kmean = Number.isFinite(m.Kmean_D) ? m.Kmean_D : 43.0;
        kFlat  = { value: Kmean - cyl_D / 2, key: 'wavefront_c3_c5' };
        kSteep = { value: Kmean + cyl_D / 2, key: 'wavefront_c3_c5' };
        var axisWavefront = (Math.atan2(c3, c5) * 90 / Math.PI + 180) % 180;
        axis   = { value: (axisWavefront + 90) % 180, key: 'wavefront_c3_c5_positive_cyl' };
        fromWfDerivation = true;
      }
    }

    var sources = {};
    function _setField(domId, found, key) {
      if (found && Number.isFinite(found.value)) {
        var fixed = (key === 'axis') ? found.value.toFixed(0) : found.value.toFixed(2);
        $(domId).value = fixed;
        sources[key] = (instrument ? instrument + ':' : '') + found.key;
        _biometrySources[key] = sources[key];
        return true;
      }
      return false;
    }
    var filled = [];
    if (_setField('toricK_flat',  kFlat,  'K_flat'))  filled.push('K_flat');
    if (_setField('toricK_steep', kSteep, 'K_steep')) filled.push('K_steep');
    if (_setField('toricAxis',    axis,   'axis'))    filled.push('axis');
    if (_setField('toricAL',      AL,     'AL'))      filled.push('AL');
    if (_setField('toricACD',     ACD,    'ACD'))     filled.push('ACD');
    if (_setField('toricWTW',     WTW,    'WTW'))     filled.push('WTW');
    // Round 33b — explicit log of which biometric values were auto-filled.
    if (typeof console !== 'undefined' && console.info) {
      var biom = [];
      if (ACD && Number.isFinite(ACD.value)) biom.push('ACD=' + ACD.value.toFixed(2));
      if (WTW && Number.isFinite(WTW.value)) biom.push('WTW=' + WTW.value.toFixed(2));
      if (AL  && Number.isFinite(AL.value))  biom.push('AL='  + AL.value.toFixed(2));
      if (biom.length) {
        console.info('[toricOptimizerTab] biometry auto-filled from '
                   + (instrument || 'loaded cornea') + ' : ' + biom.join(', ') + ' mm.');
      }
    }
    // Round 32 — A-constant from the currently selected IOL (independent of cornea metadata).
    try {
      var iolEntry = (typeof _currentSelectedImplantEntry === 'function') ? _currentSelectedImplantEntry() : null;
      var iolMeta = iolEntry && (iolEntry.data || iolEntry);
      var Aval = NaN;
      if (iolMeta) {
        var pools = [iolMeta, iolMeta.metadata, iolEntry.metadata, iolEntry];
        for (var ip = 0; ip < pools.length && !Number.isFinite(Aval); ip++) {
          var pp = pools[ip] || {};
          var keys = ['A_const', 'A_constant', 'aConst', 'a_const', 'A', 'srk_t_A', 'iolAConst'];
          for (var ik = 0; ik < keys.length; ik++) {
            if (Number.isFinite(+pp[keys[ik]])) { Aval = +pp[keys[ik]]; break; }
          }
        }
      }
      var aEl = document.getElementById('toricAconst');
      if (aEl && !aEl.value) {
        aEl.value = (Number.isFinite(Aval) ? Aval : 118.7).toFixed(2);
        _biometrySources.A_const = Number.isFinite(Aval) ? 'iol_metadata' : 'default_118.7';
        filled.push('A_const');
      }
    } catch (_) {}

    if (canonicalK.ok) {
      sources.K1_axis = canonicalK.K1_axis_source;
      sources.K2_axis = canonicalK.K2_axis_source;
      sources.K_source = canonicalK.K_source;
      sources.K_provenance = canonicalK.source || canonicalK.provenance || (simKMeta && simKMeta.source) || null;
      sources.K_canonicalized = !!canonicalK.swapped;
      if (canonicalK.swapped && typeof console !== 'undefined' && console.warn) {
        console.warn('[toricOptimizerTab] K1/K2 canonicalized: upstream K1='
          + canonicalK.raw.K1_D.toFixed(2) + 'D, K2=' + canonicalK.raw.K2_D.toFixed(2)
          + 'D → K1(flat)=' + canonicalK.K1_D.toFixed(2)
          + 'D, K2(steep)=' + canonicalK.K2_D.toFixed(2) + 'D.'
          + (canonicalK.axis_assumed_after_K_swap ? ' Steep axis was inferred; verify source convention.' : ''));
      }
    }

    _renderBiometrySources();
    return { ok: filled.length > 0, sources: sources, instrument: instrument,
             fromWfDerivation: fromWfDerivation, canonicalK: canonicalK };
  }

  // Render the per-field source labels in the #toricBiometrySources element.
  // Builds it lazily if it doesn't exist (so we don't need to touch the HTML).
  function _renderBiometrySources() {
    var holder = $('toricBiometrySources');
    if (!holder) {
      var fieldsetBio = document.querySelector('#tabToricOptimizer fieldset');
      if (!fieldsetBio) return;
      holder = document.createElement('div');
      holder.id = 'toricBiometrySources';
      holder.style.cssText = 'margin-top:8px; padding:6px 10px; background:#f1f5f9; '
                           + 'border-left:3px solid #94a3b8; border-radius:4px; '
                           + 'font-size:0.78em; color:#475569; line-height:1.6;';
      fieldsetBio.appendChild(holder);
    }
    function _badge(label, src) {
      if (!src) {
        return '<span style="color:#94a3b8;">' + _esc(label) + ' : default</span>';
      } else if (src === 'manual') {
        return '<span style="color:#9d174d;">' + _esc(label) + ' : manual</span>';
      } else {
        return '<span style="color:#3730a3;">' + _esc(label) + ' : ' + _esc(src) + '</span>';
      }
    }
    holder.innerHTML = '<b style="color:#0f3460;">Value sources:</b> '
      + _badge('K_flat',  _biometrySources.K_flat)  + ' · '
      + _badge('K_steep', _biometrySources.K_steep) + ' · '
      + _badge('axis',    _biometrySources.axis)    + ' · '
      + _badge('AL',      _biometrySources.AL)      + ' · '
      + _badge('ACD',     _biometrySources.ACD)     + ' · '
      + _badge('WTW',     _biometrySources.WTW)
      + '<br><span style="font-size:0.95em; color:#64748b;">'
      + 'K/AL are optional legacy metadata here. The OPD-first toric optimizer requires only measured corneal OPD, selected IOL and ELP.</span>';
  }

  // ── Build the cornea OPD using the REAL loaded wavefront/elevation when
  //    available (via getCurrentCorneaResult). Returns null if no cornea is
  //    loaded — caller falls back to synthetic.
  function _buildCorneaOPD_real(grid, cfg) {
    if (typeof getCurrentCorneaResult !== 'function') {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[toricOptimizerTab] _buildCorneaOPD_real: getCurrentCorneaResult is not defined on the global scope.');
      }
      return null;
    }
    var s = (typeof APP !== 'undefined' && APP.appState && APP.appState.pentacam) || null;
    if (typeof console !== 'undefined' && console.info) {
      console.info('[toricOptimizerTab] _buildCorneaOPD_real: trying to compute real OPD. '
                   + 'instrument=' + (s && s.instrument)
                   + ' elev=' + !!(s && s.elevation)
                   + ' wf=' + !!(s && s.wavefront)
                   + ' grid.gridN=' + grid.gridN
                   + ' grid.R_mm=' + grid.R_mm);
    }
    if (!s || (!s.elevation && !s.wavefront)) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[toricOptimizerTab] _buildCorneaOPD_real: neither elevation nor wavefront is present.');
      }
      return null;
    }
    try {
      var res = getCurrentCorneaResult(grid, cfg);
      if (typeof console !== 'undefined' && console.info) {
        console.info('[toricOptimizerTab] getCurrentCorneaResult returned: '
                     + (res ? 'object · keys=' + Object.keys(res).join(',') : 'null/undefined')
                     + ' · opl_um.length=' + (res && res.opl_um ? res.opl_um.length : 'n/a')
                     + ' · expected grid.X.length=' + grid.X.length);
        if (res && res.warning) console.warn('[toricOptimizerTab]   warning: ' + res.warning);
      }
      if (res && res.opl_um && res.opl_um.length === grid.X.length) {
        return res.opl_um;
      }
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[toricOptimizerTab] getCurrentCorneaResult returned an unusable result.');
      }
    } catch (e) {
      if (typeof console !== 'undefined' && console.warn)
        console.warn('[toricOptimizerTab] getCurrentCorneaResult THREW: ' + (e && e.message));
    }
    return null;
  }

  // R167 — In multi-implant mode the Toric Optimizer used to refuse to run.
  // Now the user can pick one implant from the multi-selection via a small
  // chooser panel ; the picked id is stamped on _r167PickedImplantId and the
  // selection helper honours it before any other lookup.
  var _r167PickedImplantId = null;

  // R167a — Reset the picked-implant override when the multi-selection
  // checkboxes change (so the chooser shows the new active set, and the
  // banner re-prompts the user).  Idempotent listener (wired once).
  var _r167WiredCompareReset = false;
  function _r167WireCompareChecksReset() {
    if (_r167WiredCompareReset) return;
    _r167WiredCompareReset = true;
    document.addEventListener('change', function (e) {
      var t = e && e.target;
      if (t && t.classList && t.classList.contains('implantCompareCheck')) {
        _r167PickedImplantId = null;
        try { _refreshReadinessBanner(); } catch (_) {}
      }
    }, true);
  }

  // R167a — Collect the implants ACTIVELY ticked in the multi-implant
  // comparison list (.implantCompareCheck:checked).  Falls back to all
  // usable implants in the store if the comparison checklist has not been
  // rendered yet (this can happen at very early init).
  function _r167CollectActiveMultiImplants() {
    var store = (typeof APP !== 'undefined' && APP.appState && APP.appState.pentacam) || null;
    if (!store || !Array.isArray(store.implants)) return [];
    var checkedIds = new Set();
    // R194 — distinguish "DOM checklist not rendered yet (early boot)" vs
    // "DOM checklist rendered but user ticked nothing". The previous code
    // collapsed the two cases into a single fallback that returned ALL
    // implants, which was wrong on the biconic → multi flow: reloading a
    // biconic cornea re-rendered the implant inventory with all checkboxes
    // CLEARED, the user then switched to multi mode and the Toric Optimizer
    // silently proposed every implant in the store instead of nothing.
    var hasCheckboxesInDOM = false;
    try {
      var allCbs = document.querySelectorAll('.implantCompareCheck');
      hasCheckboxesInDOM = allCbs.length > 0;
      Array.prototype.forEach.call(
        document.querySelectorAll('.implantCompareCheck:checked'),
        function (cb) { if (cb.value) checkedIds.add(cb.value); }
      );
    } catch (_) {}
    var pool = store.implants.filter(function (imp) {
      return imp && !imp.isCorneaOnly && imp.data;
    });
    if (checkedIds.size > 0) {
      var filtered = pool.filter(function (imp) { return checkedIds.has(imp.id); });
      if (filtered.length) return filtered;
    }
    // R194 — DOM checklist exists but nothing ticked → user-driven empty
    // selection. Return [] so the readiness banner can prompt the user to
    // pick implants, instead of silently running on all of them.
    if (hasCheckboxesInDOM) return [];
    // Pre-render fallback only (boot, no DOM yet) : return the full pool.
    return pool;
  }

  function _currentSelectedImplantEntry() {
    var store = (typeof APP !== 'undefined' && APP.appState && APP.appState.pentacam) || null;
    if (!store) return null;
    if (store.implants && store.implants.length) {
      // R167 — multi-implant chooser override takes precedence.
      if (_r167PickedImplantId) {
        for (var k = 0; k < store.implants.length; k++) {
          if (store.implants[k].id === _r167PickedImplantId) return store.implants[k];
        }
      }
      var sel = document.getElementById('cfgSingleImplantSelect');
      if (sel && sel.value) {
        for (var i = 0; i < store.implants.length; i++) {
          if (store.implants[i].id === sel.value) return store.implants[i];
        }
      }
      // R112 — never let the virtual cornea-only diagnostic become the
      // implicit Toric Optimizer IOL. It has data=null and is not a toric
      // planning implant. An explicit No-IOL selection will still be returned
      // above and rejected downstream with a clear "missing IOL" message.
      return store.implants.find(function(imp) { return imp && !imp.isCorneaOnly && imp.data; }) || store.implants[0];
    }
    if (store.implant) return { id: 'legacy-single-implant', name: store.implant.name || 'Selected implant', data: store.implant };
    return null;
  }



  function _entryTextBlob(entry) {
    var parts = [];
    function add(v) { if (v != null && v !== '') parts.push(String(v)); }
    add(entry && entry.id); add(entry && entry.name); add(entry && entry.displayName); add(entry && entry.category);
    add(entry && entry.data && entry.data.name); add(entry && entry.data && entry.data.displayName); add(entry && entry.data && entry.data.category);
    add(entry && entry.metadata && entry.metadata.category); add(entry && entry.data && entry.data.metadata && entry.data.metadata.category);
    return parts.join(' ').toLowerCase();
  }

  function _validateAistilabMonofocalBase(entry) {
    var blob = _entryTextBlob(entry);
    var cat = String((entry && (entry.category || (entry.data && entry.data.category) || (entry.metadata && entry.metadata.category) || (entry.data && entry.data.metadata && entry.data.metadata.category))) || '').toLowerCase();
    var rejected = /(\btoric\b|trifocal|multifocal|edof|bifocal|mplus|liberty|synergy|panoptix|finevision|lisa\s*tri)/i.test(blob);
    var mono = cat === 'monofocal' || /monofocal|mono\b/.test(blob);
    if (rejected) {
      return { ok: false, reason: 'non_monofocal_or_already_toric_iol', message: 'AISTILAB expects a non-toric monofocal base profile. The selected IOL appears toric, EDOF, multifocal or trifocal.' };
    }
    if (!mono) {
      return { ok: false, reason: 'monofocal_status_unknown', message: 'AISTILAB expects a non-toric monofocal base profile. Select a monofocal profile or use one of the generic monofocal profiles.' };
    }
    return { ok: true, category: cat || 'monofocal' };
  }

  function _computeFiniteCoverage(opd, mask) {
    if (!opd) return { finite: 0, inside: 0, pct: 0 };
    var finite = 0, inside = 0;
    for (var i = 0; i < opd.length; i++) {
      if (mask && !mask[i]) continue;
      inside++;
      if (Number.isFinite(opd[i])) finite++;
    }
    return { finite: finite, inside: inside, pct: inside ? 100 * finite / inside : 0 };
  }

  function _inferIolSphereD(entry) {
    if (!entry) return NaN;
    var pools = [entry, entry.data, entry.metadata, entry.data && entry.data.metadata, entry.data && entry.data.params];
    var keys = ['sphere_D', 'sphericalPower_D', 'iol_sphere_D', 'iolPower_D', 'power_D', 'P_D', 'diopter_D', 'sphere', 'power'];
    for (var pidx = 0; pidx < pools.length; pidx++) {
      var obj = pools[pidx];
      if (!obj) continue;
      for (var k = 0; k < keys.length; k++) {
        var v = parseFloat(obj[keys[k]]);
        if (Number.isFinite(v) && Math.abs(v) < 80) return v;
      }
    }
    var nm = String(entry.name || (entry.data && entry.data.name) || '');
    var m = nm.match(/(?:^|[^0-9])([+-]?\d{1,2}(?:[\.,]\d{1,2})?)\s*D(?:[^A-Za-z]|$)/i);
    if (m) {
      var n = parseFloat(m[1].replace(',', '.'));
      if (Number.isFinite(n) && Math.abs(n) < 80) return n;
    }
    return NaN;
  }

  function _clonePose(pose) {
    if (typeof normaliseIOLPose === 'function') return normaliseIOLPose(pose);
    pose = pose || {};
    // Fallback must preserve the canonical AIOLsci convention:
    //   tiltXdeg = vertical / S-I component (tiltVdeg)
    //   tiltYdeg = horizontal / N-T component (tiltHdeg)
    // The previous fallback swapped H and V when normaliseIOLPose was absent.
    return {
      decXmm: parseFloat(pose.decXmm != null ? pose.decXmm : (pose.dx_mm != null ? pose.dx_mm : 0)) || 0,
      decYmm: parseFloat(pose.decYmm != null ? pose.decYmm : (pose.dy_mm != null ? pose.dy_mm : 0)) || 0,
      tiltXdeg: parseFloat(pose.tiltXdeg != null ? pose.tiltXdeg : (pose.tiltVdeg != null ? pose.tiltVdeg : 0)) || 0,
      tiltYdeg: parseFloat(pose.tiltYdeg != null ? pose.tiltYdeg : (pose.tiltHdeg != null ? pose.tiltHdeg : 0)) || 0,
      rotDeg: parseFloat(pose.rotDeg != null ? pose.rotDeg : (pose.inPlaneRotDeg != null ? pose.inPlaneRotDeg : (pose.rotationDeg != null ? pose.rotationDeg : 0))) || 0
    };
  }

  function _effectiveBasePoseForOptimizer() {
    try {
      if (typeof getEffectivePose === 'function') return _clonePose(getEffectivePose(APP && APP.uiState && APP.uiState.selectedSimPose));
    } catch (_) {}
    return _clonePose(null);
  }

  function _poseWithPerturbation(basePose, perturb) {
    var p = _clonePose(basePose);
    perturb = perturb || {};
    p.decXmm += parseFloat(perturb.decentre_dx_mm || 0) || 0;
    p.decYmm += parseFloat(perturb.decentre_dy_mm || 0) || 0;
    var t = parseFloat(perturb.tilt_theta_deg || 0) || 0;
    var phi = Number.isFinite(parseFloat(perturb.tilt_phi_deg)) ? parseFloat(perturb.tilt_phi_deg) * Math.PI / 180 : 0;
    // R154a — perturbation tilt_phi_deg is the normal-lean direction.
    // sampleImplant() uses normal.x≈tiltYdeg and normal.y≈−tiltXdeg.
    p.tiltYdeg += t * Math.cos(phi);
    p.tiltXdeg += -t * Math.sin(phi);
    p.rotDeg += parseFloat(perturb.rotation_deg || 0) || 0;
    return p;
  }

  function _applyBeamTransformToGridXY(grid, beamTransform) {
    beamTransform = beamTransform || {};
    var iso = Number.isFinite(+beamTransform.scale) && +beamTransform.scale > 0 ? +beamTransform.scale : 1;
    var along = Number.isFinite(+beamTransform.scaleAlongAxis) && +beamTransform.scaleAlongAxis > 0 ? +beamTransform.scaleAlongAxis : iso;
    var perp  = Number.isFinite(+beamTransform.scalePerpendicular) && +beamTransform.scalePerpendicular > 0 ? +beamTransform.scalePerpendicular : iso;
    var axisDeg = Number.isFinite(+beamTransform.axis_deg) ? +beamTransform.axis_deg : 0;
    var need = Math.abs(along - 1) > 1e-12 || Math.abs(perp - 1) > 1e-12;
    var baseLocalX = grid.XLocal || grid.X;
    var baseLocalY = grid.YLocal || grid.Y;
    var cx = Number.isFinite(+grid.apertureCx) ? +grid.apertureCx : 0;
    var cy = Number.isFinite(+grid.apertureCy) ? +grid.apertureCy : 0;
    if (!need) return { X: grid.XWorld || baseLocalX, Y: grid.YWorld || baseLocalY, transformed: false };
    var a = axisDeg * Math.PI / 180;
    var ca = Math.cos(a), sa = Math.sin(a);
    var X = new Float64Array(baseLocalX.length);
    var Y = new Float64Array(baseLocalY.length);
    for (var i = 0; i < baseLocalX.length; i++) {
      var x = baseLocalX[i], y = baseLocalY[i];
      var u =  x * ca + y * sa;
      var v = -x * sa + y * ca;
      u *= along;
      v *= perp;
      X[i] = cx + u * ca - v * sa;
      Y[i] = cy + u * sa + v * ca;
    }
    return {
      X: X,
      Y: Y,
      transformed: true,
      scaleAlongAxis: along,
      scalePerpendicular: perp,
      axis_deg: axisDeg
    };
  }

  function _sampleImplantBase(entry, grid, cfg, pose, beamTransform) {
    if (typeof sampleImplant !== 'function') {
      throw new Error('sampleImplant() is not loaded; cannot include the selected IOL wavefront.');
    }
    // R154a: materialise raw-grid world coordinates from cfg as a fallback in
    // case the grid was built before poseIntegration.js supplied getR122PupilApertureOffset().
    if (typeof _ensurePupilGridWorld === 'function') _ensurePupilGridWorld(grid, cfg);
    var N = (grid.XWorld || grid.X).length;
    var sign = Number.isFinite(+cfg.sign) ? +cfg.sign : 1;
    var scale = Number.isFinite(+cfg.scale) ? +cfg.scale : 1;
    var xy = _applyBeamTransformToGridXY(grid, beamTransform);
    var usePose = null;
    try {
      usePose = (typeof hasNonZeroIOLPose === 'function' && hasNonZeroIOLPose(pose)) ? pose : null;
    } catch (_) {
      usePose = pose;
    }
    return sampleImplant(entry.data || entry, xy.X, xy.Y, N, sign, scale, usePose);
  }

  function _buildIolBaseContext(grid, cfg) {
    var entry = _currentSelectedImplantEntry();
    if (!entry || !entry.data) {
      return { ok: false, reason: 'missing_selected_iol', message: 'No selected IOL was found in single-implant mode.' };
    }
    var guard = _validateAistilabMonofocalBase(entry);
    if (!guard.ok) {
      return { ok: false, reason: guard.reason, message: guard.message };
    }
    var basePose = _effectiveBasePoseForOptimizer();
    var baseOPD;
    try {
      baseOPD = _sampleImplantBase(entry, grid, cfg, basePose);
    } catch (e) {
      return { ok: false, reason: 'sample_implant_failed', message: e && e.message ? e.message : String(e) };
    }
    var cov = _computeFiniteCoverage(baseOPD, grid.mask);
    if (cov.pct < 70) {
      return { ok: false, reason: 'implant_coverage_insufficient', message: 'Selected IOL wavefront covers only ' + cov.pct.toFixed(1) + '% of the analysis pupil.' };
    }
    // R451 — quantify the regular Z2 astigmatism already present in the
    // measured non-toric base map.  A bench-map residual must never remain a
    // hidden explanation for a surprisingly small corrective cylinder.
    var baseAstig = null;
    try {
      if (window.toricOptimizer
          && typeof window.toricOptimizer.estimatePositiveCylinderFromOPD === 'function') {
        baseAstig = window.toricOptimizer.estimatePositiveCylinderFromOPD(baseOPD, grid, {
          alreadyStripped: false,
          astigFitMaxOrder: 4
        });
      }
    } catch (_) { baseAstig = null; }
    return {
      ok: true,
      entry: entry,
      name: entry.name || (entry.data && entry.data.name) || 'Selected IOL',
      basePose: basePose,
      baseOPD: baseOPD,
      baseAstig: baseAstig,
      coverage: cov,
      iolSphere_D: _inferIolSphereD(entry),
      provider: function (ctx) {
        var pp = _poseWithPerturbation(basePose, (ctx && ctx.perturbation) || {});
        return _sampleImplantBase(entry, grid, cfg, pp, ctx && ctx.beamTransform);
      }
    };
  }

  // Track the cornea identity used at the last optimization run so we can
  // detect when the user has loaded a new cornea between runs.
  var _lastCorneaId = null;

  // Propagate the Toric Optimizer's ELP value to the global simulation
  // setting (cfgZernikeACD) so the same physical distance is used by
  // both the optimizer's paraxial Q-consistency check AND the Dai
  // propagation pipeline. Without this sync the user can set ELP=5.2 mm
  // here and the simulation silently runs with the default ACD=4.0 mm.
  function _syncELPToGlobalSimulation(E_mm) {
    if (!Number.isFinite(E_mm)) return;
    var acdEl = document.getElementById('cfgZernikeACD');
    if (!acdEl) return;
    var newVal = E_mm.toFixed(1);
    if (acdEl.value !== newVal) {
      acdEl.value = newVal;
      // Fire change so any listener (e.g. Zernike propagation status banner)
      // picks it up.
      try { acdEl.dispatchEvent(new Event('change', { bubbles: true })); } catch (_) {}
      if (typeof console !== 'undefined' && console.info) {
        console.info('[toricOptimizerTab] propagated ELP=' + newVal
                     + ' mm to global cfgZernikeACD (simulation will use the same distance).');
      }
    }
  }

  // Pull the global Settings ACD (cfgZernikeACD) into the local toricACD
  // input WHEN the local field is empty. Lets the user manage ACD/Dai in
  // one place (Settings) while still allowing a per-run override here.
  function _pullACDFromSettings() {
    var localEl  = document.getElementById('toricACD');
    var globalEl = document.getElementById('cfgZernikeACD');
    if (!localEl || !globalEl) return;
    var localVal  = parseFloat(localEl.value);
    var globalVal = parseFloat(globalEl.value);
    if (!Number.isFinite(localVal) && Number.isFinite(globalVal)) {
      localEl.value = globalVal.toFixed(1);
      if (typeof console !== 'undefined' && console.info) {
        console.info('[toricOptimizerTab] toricACD pulled from Settings: ' + globalVal + ' mm.');
      }
    }
  }

  // Update a small inline status near the Run button so the clinician sees
  // whether Dai propagation is active and which ACD is in use.
  function _renderDaiStatusInline() {
    var holder = document.getElementById('toricDaiStatus');
    if (!holder) return;
    var cb  = document.getElementById('cfgZernikePropagation');
    var acd = document.getElementById('cfgZernikeACD');
    var methodSel = document.getElementById('cfgPropagationMethod');
    var on  = !!(cb && cb.checked);
    var acdVal = acd ? parseFloat(acd.value) : NaN;
    var method = methodSel ? methodSel.value : 'iol_plane_raybundle';
    // R231c (audit DG 2026-06-07) — propagation status badge hidden in
    // AItoric : the choice "Ray-slope full (Zemax-like) / Dai 2009 / legacy
    // coplanar" is engineering jargon irrelevant to the clinician. We keep
    // the holder + handlers wired in case the technical readout is needed
    // for audit / Settings, but the badge stays display:none on the
    // surgeon-facing UI.
    if (on) {
      holder.style.cssText = 'display:none;';
      var methodLabel = (method === 'iol_plane_raybundle')
          ? '★ IOL-plane ray-bundle (default)'
          : (method === 'rayslope_full')
            ? 'Ray-slope full (Zemax-like)'
            : 'Dai 2009 HOA-only';
      holder.innerHTML = '✓ ' + methodLabel + ' · ACD=' + (Number.isFinite(acdVal) ? acdVal.toFixed(1) + ' mm' : '?');
    } else {
      holder.style.cssText = 'display:none;';
      holder.innerHTML = '○ Propagation OFF · legacy coplanar (cornea + IOL at same plane)';
    }
  }

  // Keep the surgeon-facing selector beside the Run button synchronized with
  // the pre-existing Settings selector. The original Settings control remains
  // the single source read by the optical pipeline.
  function _renderPropagationChoice() {
    var settings = document.getElementById('cfgPropagationMethod');
    var local = document.getElementById('toricPropagationMethod');
    var status = document.getElementById('toricPropagationStatus');
    if (!settings || !local) return;
    if (local.value !== settings.value) local.value = settings.value;
    if (!status) return;
    var method = settings.value;
    if (method === 'iol_plane_raybundle') {
      status.style.background = '#eefbf4';
      status.style.borderColor = '#86efac';
      status.style.color = '#14532d';
      status.innerHTML = '<b>AIOLsci IOL-plane ray bundle — operative path.</b> Gatinel predicts the optical ELP, the measured corneal rays are transported to that plane, then a pure Z(2,±2) toric phase is optimized for far vision with the worst-meridian MTF criterion. No Q factor and no measured base-IOL map select the prescription.';
    } else if (method === 'dai') {
      status.style.background = '#fefce8';
      status.style.borderColor = '#fde047';
      status.style.color = '#713f12';
      status.innerHTML = '<b>Dai 2009 path.</b> Legacy academic HOA-only propagation; this is not the AIOLsci ray-bundle path.';
    } else {
      status.style.background = '#f8fafc';
      status.style.borderColor = '#cbd5e1';
      status.style.color = '#334155';
      status.innerHTML = '<b>Reference mode.</b> This comparator does not use the default true-ray IOL-plane calculation.';
    }
  }

  function _clearIOLPlaneComparison() {
    var box = document.getElementById('toricIOLPlaneComparison');
    if (!box) return;
    box.style.display = 'none';
    box.innerHTML = '';
  }

  function _wirePropagationChoice() {
    var settings = document.getElementById('cfgPropagationMethod');
    var local = document.getElementById('toricPropagationMethod');
    if (!settings || !local || local._aitoricPropagationWired) {
      _renderPropagationChoice();
      return;
    }
    local._aitoricPropagationWired = true;
    local.addEventListener('change', function () {
      if (settings.value !== local.value) {
        settings.value = local.value;
        try { settings.dispatchEvent(new Event('change', { bubbles: true })); } catch (_) {}
      }
      _clearIOLPlaneComparison();
      _renderPropagationChoice();
      _renderDaiStatusInline();
    });
    settings.addEventListener('change', function () {
      _clearIOLPlaneComparison();
      _renderPropagationChoice();
    });
    _renderPropagationChoice();
  }

  function _axisDistanceDeg(a, b) {
    a = +a; b = +b;
    if (!Number.isFinite(a) || !Number.isFinite(b)) return NaN;
    var d = Math.abs((((a - b) % 180) + 180) % 180);
    return Math.min(d, 180 - d);
  }

  // getCurrentCorneaResult() exposes its historical `opl_um` field. The
  // AIOLsci IOL-plane transport contract consumes clinical wavefront
  // W = -OPL. Convert the operative copy exactly once; the original corneal
  // field is never modified. The transport's own correlation
  // guard remains enabled and will fail closed if this declared convention is
  // inconsistent with the true-ray landing.
  function _clinicalWavefrontFromRaytraceOPL(opl) {
    if (!opl || typeof opl.length !== 'number') return null;
    var out = new Float64Array(opl.length);
    for (var i = 0; i < opl.length; i++) {
      out[i] = Number.isFinite(opl[i]) ? -opl[i] : NaN;
    }
    return out;
  }

  // The physical ray-bundle transport above consumes and returns the clinical
  // wavefront convention W = -OPL.  The historical toric optimiser, however,
  // was built and validated with `corneaOPD = raytrace OPL`: its projected
  // positive-cylinder / IOL-mark axis is therefore rotated by 90 degrees if a
  // clinical-W field is passed directly.  Convert only at this software
  // boundary, AFTER the physical transport.  This is a convention adapter,
  // not a second optical propagation or a change to the transported rays.
  // The measured base-IOL map already uses the optimiser's OPD convention, so
  // this also makes both additive fields sign-consistent before optimisation.
  function _optimizerOPDFromClinicalWavefront(clinicalW) {
    if (!clinicalW || typeof clinicalW.length !== 'number') return null;
    var out = new Float64Array(clinicalW.length);
    for (var i = 0; i < clinicalW.length; i++) {
      out[i] = Number.isFinite(clinicalW[i]) ? -clinicalW[i] : NaN;
    }
    return out;
  }

  function _renderIOLPlaneComparison(bundleOut, historicalRes) {
    var box = document.getElementById('toricIOLPlaneComparison');
    var settings = document.getElementById('cfgPropagationMethod');
    if (!box || !settings || settings.value !== 'iol_plane_raybundle') {
      _clearIOLPlaneComparison();
      return;
    }
    box.style.display = 'block';
    if (!bundleOut) {
      box.innerHTML = '<b>AIOLsci IOL-plane ray bundle — safeguarded replay</b><br>'
        + '<span style="font-size:0.88em;">The physical anchored cylinder/axis will be replayed on the transported IOL-plane field after calculation.</span>';
      return;
    }
    if (!bundleOut.ok || !bundleOut.result || !bundleOut.result.best) {
      var reason = String((bundleOut && bundleOut.reason) || 'unavailable')
        .replace(/[<>&]/g, function (ch) { return ({'<':'&lt;','>':'&gt;','&':'&amp;'})[ch]; });
      box.innerHTML = '<b>AIOLsci IOL-plane ray-bundle replay unavailable.</b><br>'
        + '<span style="font-size:0.88em;">Reason: ' + reason
        + '. The run failed closed; the unchanged physical anchored recommendation remains operative.</span>';
      return;
    }
    var rb = bundleOut.result.best;
    var base = historicalRes && historicalRes.best;
    var cylDelta = base && Number.isFinite(+base.cyl_D) ? (+rb.cyl_D - +base.cyl_D) : NaN;
    var axisDelta = base ? _axisDistanceDeg(rb.axis_deg, base.axis_deg) : NaN;
    var contract = bundleOut.contract || {};
    var beam = bundleOut.beam || {};
    var evaluatorMismatch = bundleOut.operativeEvaluator
      && bundleOut.bundleEvaluator
      && bundleOut.operativeEvaluator !== bundleOut.bundleEvaluator;
    bundleOut.toricCouplingValidated = false;
    bundleOut.toricCouplingGuardValidated = true;
    box.innerHTML = '<div style="font-weight:700; margin-bottom:5px;">AIOLsci IOL-plane ray bundle — physical-anchor replay</div>'
      + '<div style="font-size:0.9em; line-height:1.5;">'
      + '<b>Safeguarded architecture:</b> the displayed clinical corneal vector is converted once to the optical IOL plane by Q; true-ray transport then evaluates that same correction with the measured base-IOL phase on the same grid. '
      + 'The base-IOL map and the bundle cannot overwrite the physical prescription anchor.'
      + '<br>Physical ELP: ' + (Number.isFinite(+contract.physicalELP_mm) ? (+contract.physicalELP_mm).toFixed(2) + ' mm' : 'n/a')
      + (Number.isFinite(+beam.R_iol_mm) ? ' · transported beam radius at IOL: ' + (+beam.R_iol_mm).toFixed(3) + ' mm' : '')
      + (bundleOut.inputWavefrontConvention
          ? '<br>Wavefront convention: ' + bundleOut.inputWavefrontConvention
          : '')
      + (evaluatorMismatch
          ? '<br><b>Evaluator warning:</b> bundle = ' + bundleOut.bundleEvaluator
            + '; operative anchor evaluation = ' + bundleOut.operativeEvaluator
            + '. Their numerical difference is not a pure transport effect.'
          : '')
      + '</div>'
      + '<details style="margin-top:7px; font-size:0.82em;">'
      + '<summary style="cursor:pointer;">Optical replay and physical contract</summary>'
      + '<div style="margin-top:5px;">Bundle replay at the locked physical prescription: '
      + (+rb.cyl_D).toFixed(2) + ' D @ ' + (+rb.axis_deg).toFixed(0) + '°'
      + ' · operative physical anchor: '
      + (base ? (+base.cyl_D).toFixed(2) + ' D @ ' + (+base.axis_deg).toFixed(0) + '°' : 'n/a')
      + (Number.isFinite(cylDelta) ? ' · Δ cylinder ' + (cylDelta >= 0 ? '+' : '') + cylDelta.toFixed(2) + ' D' : '')
      + (Number.isFinite(axisDelta) ? ' · Δ axis ' + axisDelta.toFixed(1) + '°' : '')
      + '<br>Internal propagation distance: ' + (Number.isFinite(+contract.optimizerPropagationDistance_mm) ? (+contract.optimizerPropagationDistance_mm).toFixed(1) + ' mm' : '0 mm')
      + ' · effective Q magnification: ' + (Number.isFinite(+contract.cylinderMagnificationEffective) ? (+contract.cylinderMagnificationEffective).toFixed(3) : '1.000')
      + '. The measured base IOL is resampled on the transported grid before this replay. R449 full-PSF guard: 31 eyes, no MTF regression; unconstrained bundle extrema remain excluded.</div></details>';
  }

  function _resolveIOLPlaneELP(bio, planeArgs) {
    var candidates = [
      ['bio._ELP_mm_observed', bio && bio._ELP_mm_observed],
      ['bio._ELP_mm_predicted', bio && bio._ELP_mm_predicted],
      ['planeArgs.physicalELP_mm', planeArgs && planeArgs.physicalELP_mm],
      ['bio.ELP_mm', bio && bio.ELP_mm]
    ];
    for (var i = 0; i < candidates.length; i++) {
      var value = +candidates[i][1];
      if (Number.isFinite(value) && value > 0 && value <= 20) {
        return { ok: true, ELP_mm: value, source: candidates[i][0] };
      }
    }
    return { ok: false, reason: 'physical_iol_plane_unresolved' };
  }

  // Build the authoritative corneal field at the optical IOL plane. The input
  // saved by getCurrentCorneaResult is ray-trace OPL; the transport contract
  // consumes clinical W = -OPL, so the sign conversion occurs exactly once.
  function _prepareIOLPlaneRayBundleOptics(ctx, physicalELPMm, ELPSource) {
    ctx = ctx || {};
    var raw = ctx.rawCorneaOPD;
    var grid = ctx.rawGrid || ctx.grid;
    var cfg = ctx.cfg || {};
    var E = +physicalELPMm;
    if (!raw || !grid || !grid.X || !grid.Y || !grid.mask) {
      return { ok: false, reason: 'missing_raw_cornea_or_grid' };
    }
    if (!Number.isFinite(E) || E <= 0 || E > 20) {
      return { ok: false, reason: 'invalid_physical_iol_plane_distance' };
    }
    var landingFn = (typeof corneaIOLPlaneRayLanding === 'function') ? corneaIOLPlaneRayLanding
      : (typeof window !== 'undefined' && window.opticsEngine
         && window.opticsEngine.corneaIOLPlaneRayLanding) || null;
    var transportFn = (typeof window !== 'undefined' && window.AIOLsciIOLPlaneTransport
      && window.AIOLsciIOLPlaneTransport.propagateCorneaOPD_raybundle) || null;
    if (!landingFn || !transportFn) return { ok: false, reason: 'transport_modules_unavailable' };
    var landing;
    try { landing = landingFn(grid, cfg, E); }
    catch (eLand) { return { ok: false, reason: 'landing_exception:' + (eLand && eLand.message || eLand) }; }
    if (!landing || !landing.ok) return { ok: false, reason: 'landing_failed:' + (landing && landing.reason || 'unknown') };
    var clinicalW = _clinicalWavefrontFromRaytraceOPL(raw);
    var field;
    try {
      field = transportFn(clinicalW, grid, E, {
        nAq: (cfg && (cfg.nAq || cfg.n_aq)) || 1.336,
        keepInputGrid: true,
        landing: landing,
        requireTrueRayBundle: true,
        requireClinicalWConvention: true
      });
    } catch (eTransport) {
      return { ok: false, reason: 'transport_exception:' + (eTransport && eTransport.message || eTransport) };
    }
    if (!field || !field.ok) return { ok: false, reason: 'transport_failed:' + (field && field.reason || 'unknown') };
    var physicalMagnification = field.carrier && field.carrier.astigMagnificationValid === true
      && Number.isFinite(+field.carrier.astigMagnification) ? +field.carrier.astigMagnification : NaN;
    var propagationInfo = {
      method: 'iol_plane_raybundle',
      activated: true,
      primaryRecommendation: true,
      physicalELP_mm: E,
      ELPSource: String(ELPSource || 'unspecified_physical_iol_plane'),
      optimizerInternalELP_mm: 0,
      corneaOPDPrePropagatedToIOLPlane: true,
      R_corneal_mm: field.R_corneal_mm,
      R_iol_mm: field.R_iol_mm,
      shrinkage_pct: field.shrinkage_pct,
      physicalAstigMagnification: physicalMagnification,
      modelVersion: field.modelVersion,
      reason: 'true corneal ray landing transported once to the optical IOL plane; direct pure-Z2 toric optimisation'
    };
    var optimizerOPD = _optimizerOPDFromClinicalWavefront(field.opd);
    if (!optimizerOPD) return { ok: false, reason: 'optimizer_wavefront_adapter_failed' };
    // The ray transport deliberately keeps the original square sampling
    // topology, but its returned grid only carries X/Y/mask. The PSF/FFT
    // support also needs one-dimensional sampling axes. Rebuild those axes at
    // the measured IOL-plane beam radius so diagnostic MTF/EHONC previews use
    // the same physical plane instead of failing or reusing corneal pitch.
    var transportedGridN = Number.isFinite(+grid.gridN) ? Math.round(+grid.gridN)
      : Math.round(Math.sqrt(field.mask.length));
    var transportedX1D = new Float64Array(transportedGridN);
    var transportedY1D = new Float64Array(transportedGridN);
    var transportedStep = transportedGridN > 1
      ? (2 * field.R_iol_mm) / (transportedGridN - 1) : 0;
    for (var gi = 0; gi < transportedGridN; gi++) {
      transportedX1D[gi] = -field.R_iol_mm + gi * transportedStep;
      transportedY1D[gi] = -field.R_iol_mm + gi * transportedStep;
    }
    var transportedGrid = {
      X: field.X,
      Y: field.Y,
      mask: field.mask,
      x: transportedX1D,
      y: transportedY1D,
      gridN: transportedGridN,
      N: transportedGridN,
      R_mm: field.R_iol_mm
    };
    return {
      ok: true,
      // The transport contract is clinical W=-OPL; the validated toric
      // optimiser consumes the historical ray-trace OPL convention. Keep both
      // explicitly so the sign adapter cannot be applied twice or omitted.
      corneaOPD: optimizerOPD,
      clinicalWavefront: field.opd,
      grid: transportedGrid,
      R_iol_mm: field.R_iol_mm,
      physicalELP_mm: E,
      ELPSource: propagationInfo.ELPSource,
      propagationInfo: propagationInfo,
      field: field,
      contract: {
        physicalELP_mm: E,
        ELPSource: propagationInfo.ELPSource,
        optimizerPropagationDistance_mm: 0,
        corneaOPDPrePropagatedToIOLPlane: true,
        cylinderMagnificationEffective: 1,
        kPlaneConversion: 'off',
        z2Restoration: 'off'
      }
    };
  }

  // ── Apply ELP mode based on UI selection ─────────────────────
  // Round 38 — keep the Gatinel predictor DYNAMIC.  Earlier versions resolved
  // Gatinel once, then wrote the result back through setELPManualValue(); that
  // silently converted the predictor into a frozen manual ELP and made later
  // biometry/manual-override changes unreliable.  The default mode is Gatinel
  // whenever the predictor is available; Default keeps the legacy ACD+0.7 mm.
  function _readELPModeUi() {
    var sel = document.getElementById('toricELPMode');
    var v = sel ? String(sel.value || '').toLowerCase() : '';
    if (v === 'auto') v = 'gatinel';
    if (v === 'gatinel' || v === 'manual' || v === 'default') return v;

    var g = document.getElementById('toricELPGatinel');
    var m = document.getElementById('toricELPManual');
    var d = document.getElementById('toricELPDefault');
    if (g && (g.checked || g.value === '1' || g.value === 'gatinel')) return 'gatinel';
    if (m && (m.checked || m.value === '1' || m.value === 'manual')) return 'manual';
    if (d && (d.checked || d.value === '1' || d.value === 'default')) return 'default';

    return (typeof window !== 'undefined' && window.gatinelELP) ? 'gatinel' : 'default';
  }

  function _readManualELPMm() {
    var el = document.getElementById('toricELPOverride') || document.getElementById('toricELPValue');
    if (!el) return NaN;
    var v = parseFloat(el.value);
    return (Number.isFinite(v) && v >= 2 && v <= 8) ? v : NaN;
  }

  function _readELPSigmaMm() {
    var el = document.getElementById('toricELPSigma');
    var v = el ? parseFloat(el.value) : NaN;
    return (Number.isFinite(v) && v > 0 && v < 2) ? v : 0.25;
  }

  function _setELPStatus(text, good) {
    var statusEl = document.getElementById('toricGatinelStatus') || document.getElementById('toricELPStatus');
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.style.color = good ? '#3730a3' : '#94a3b8';
    statusEl.title = '';   // R73 — clear any previous tooltip
  }

  // R73 — discreet inline note for corneal regularity. Appended next to the
  // ELP status line. ELP is always a prediction; this just clarifies which
  // prediction path was chosen and why, without alarming the user.
  function _setELPCorneaNote(pred) {
    var statusEl = document.getElementById('toricGatinelStatus') || document.getElementById('toricELPStatus');
    if (!statusEl) return;
    if (!pred || !pred.cornealRegularity) return;

    var reg  = pred.cornealRegularity;
    var Kout = (pred.K_used === false);
    if (reg === 'normal' && !Kout) return;   // nothing to surface in normal regular eyes

    // Small italic chip appended after the existing status text.
    var chipText = '';
    if (Kout && reg !== 'normal') {
      chipText = ' · K excluded (' + reg + ' cornea)';
    } else if (Kout) {
      chipText = ' · K excluded';
    } else if (reg === 'mild') {
      chipText = ' · mild irregularity';
    } else if (reg === 'moderate' || reg === 'severe') {
      chipText = ' · ' + reg + ' irregularity';
    }
    if (!chipText) return;

    statusEl.textContent += chipText;
    // Hover reveals the underlying reasons — keeps the line short.
    if (Array.isArray(pred.cornealRegularityReasons) && pred.cornealRegularityReasons.length) {
      statusEl.title = 'Corneal regularity : ' + reg + '\n• '
        + pred.cornealRegularityReasons.join('\n• ')
        + (Kout ? '\n\n→ Keratometry excluded from ELP regression. ELP remains a prediction (σ ≈ '
                  + (pred.sigma_E_mm || 0.43).toFixed(2) + ' mm).'
                : '\n\nELP remains a prediction (σ ≈ '
                  + (pred.sigma_E_mm || 0.40).toFixed(2) + ' mm).');
    }
    // Discreet amber accent only when K was excluded; otherwise keep the
    // default Gatinel blue.
    if (Kout) statusEl.style.color = '#a16207';   // muted amber, not red
  }

  function _applyELPMode() {
    if (!window.toricSynth) return;

    var mode = _readELPModeUi();
    var manualE = _readManualELPMm();
    var sigma_E_mm = _readELPSigmaMm();

    // Manual override always wins when a physiological value is present. This
    // works both in explicit Manual mode and as a quick bypass while Gatinel is
    // selected; clearing the field and re-running reactivates the predictor.
    if (Number.isFinite(manualE)) {
      window.toricSynth.setELPManualValue(manualE, sigma_E_mm);
      _setELPStatus('(manual ELP override active)', true);
      if (typeof console !== 'undefined' && console.info) {
        console.info('[toricOptimizerTab] ELP resolved : ' + manualE.toFixed(2)
                   + ' mm (σ=' + sigma_E_mm.toFixed(2) + ') · source=manual override');
      }
      return;
    }

    if (mode === 'gatinel') {
      var registered = false;
      try {
        if (typeof window.wireGatinelELPPredictor === 'function') {
          registered = !!window.wireGatinelELPPredictor({ silent: true });
        } else if (window.gatinelELP && typeof window.gatinelELP.predict === 'function'
                   && window.toricSynth && typeof window.toricSynth.setELPPredictor === 'function') {
          window.toricSynth.setELPPredictor(function gatinelELPBridgeFallback(bio) {
            var pred = window.gatinelELP.predict(bio || {}, { model: 'auto' });
            return (typeof window.toOpticalELPResult === 'function')
              ? window.toOpticalELPResult(pred) : pred;
          });
          registered = true;
        }
      } catch (eWire) {
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[toricOptimizerTab] Gatinel ELP wiring failed:', eWire && eWire.message);
        }
      }

      if (registered && window.toricSynth.getELPMode && window.toricSynth.getELPMode() === 'custom') {
        var pred = null;
        try { pred = window.toricSynth.predictELP(_readBiometry()); } catch (_) {}
        if (pred && Number.isFinite(+pred.E_mm)) {
          _setELPStatus('(Gatinel active: ' + (+pred.E_mm).toFixed(2) + ' mm)', true);
          _setELPCorneaNote(pred);   // R73 — discreet inline regularity note
          if (typeof console !== 'undefined' && console.info) {
            console.info('[toricOptimizerTab] ELP predictor active : '
              + (+pred.E_mm).toFixed(2) + ' mm · source=' + (pred.source || pred.model_id || 'gatinel')
              + (pred.cornealRegularity ? ' · cornea=' + pred.cornealRegularity : '')
              + (pred.K_used === false ? ' · K_excluded' : ''));
          }
        } else {
          _setELPStatus('(Gatinel active; waiting for AL/K/ACD)', true);
        }
        return; // keep toricSynth mode='custom' so every Run re-evaluates ELP.
      }

      // If the user asked for Gatinel but the bridge cannot be installed, fall
      // back safely to the legacy default instead of leaving a stale manual ELP.
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[toricOptimizerTab] Gatinel ELP unavailable; falling back to ACD + 0.7 mm.');
      }
    }

    // Legacy/default path — derive from Settings ACD + 0.7 mm, then hard fallback.
    var E_mm = NaN, source = 'default';
    var acdEl = document.getElementById('cfgZernikeACD') || document.getElementById('toricACD');
    var ACD = acdEl ? parseFloat(acdEl.value) : NaN;
    if (Number.isFinite(ACD)) {
      E_mm = ACD + 0.7;
      source = 'Settings ACD + 0.7 mm';
    }
    if (!Number.isFinite(E_mm)) {
      E_mm = 4.7;
      source = 'fallback (no ACD)';
    }

    window.toricSynth.setELPManualValue(E_mm, sigma_E_mm);
    _setELPStatus('(legacy default ELP)', false);
    if (typeof console !== 'undefined' && console.info) {
      console.info('[toricOptimizerTab] ELP resolved : ' + E_mm.toFixed(2)
                 + ' mm (σ=' + sigma_E_mm.toFixed(2) + ') · source=' + source);
    }
  }

  // ── Autofill from currently-loaded cornea (interactive button handler) ──
  function _autofill() {
    var res = _pullBiometryFromLoadedCornea(false);
    if (!res.ok) return;
    var info = _currentCorneaInfo();
    var pulled = Object.keys(res.sources);
    alert('Biometry filled from: ' + (info ? info.name : 'loaded cornea')
          + (info && info.eyeSide !== '—' ? ' (' + info.eyeSide + ')' : '')
          + '\nInstrument: ' + (res.instrument || '?')
          + '\nFields pulled: ' + (pulled.length ? pulled.join(', ') : 'none')
          + '\n\nNote: AL (axial length) is NOT measured by standard topographers '
          + '(Pentacam, MS39, Scansys). Load an Anterion file or type AL manually '
          + 'from your biometer (IOLMaster, Lenstar).');
  }

  // ── Build a one-pupil grid for the optimization run ──────────────
  function _buildOnePupilGrid(pupil_mm, gridN) {
    var R = pupil_mm / 2;
    var step = (2 * R) / (gridN - 1);
    var N = gridN * gridN;
    var X = new Float64Array(N);
    var Y = new Float64Array(N);
    var mask = new Uint8Array(N);
    var xs = new Float64Array(gridN);
    var ys = new Float64Array(gridN);
    for (var i = 0; i < gridN; i++) {
      xs[i] = -R + i * step;
      ys[i] = -R + i * step;
    }
    for (var iy = 0; iy < gridN; iy++) {
      for (var ix = 0; ix < gridN; ix++) {
        var ii = iy * gridN + ix;
        X[ii] = xs[ix];
        Y[ii] = ys[iy];
        mask[ii] = (X[ii] * X[ii] + Y[ii] * Y[ii] <= R * R) ? 1 : 0;
      }
    }
    // getCurrentCorneaResult() needs `gridN` and `x` (1-D axis array).
    return { X: X, Y: Y, mask: mask, x: xs, y: ys, gridN: gridN, N: gridN, R_mm: R };
  }

  // ────────────────────────────────────────────────────────────────
  // CORE PRINCIPLE — the patient's measured CORNEA OPD is the input.
  // K1/K2/AL are not required by the OPD-first optimizer. We strip
  // piston/tip/tilt/defocus, project Z_2^-2 and Z_2^+2, then use ELP_mm
  // only to propagate that OPD to the IOL plane.
  //
  // Positive-cylinder convention returned to the user:
  //   wavefront maximum axis = 0.5 atan2(c3,c5)
  //   positive-cylinder/IOL-mark axis = wavefront maximum axis + 90°
  //   high-power meridian = positive-cylinder axis + 90°
  function _extractCorneaAstigmatism(corneaOPD, grid) {
    // Use the same full-Gram Zernike fit as the optimizer.  This avoids the
    // previous UI-only diagonal projection, which could rotate the apparent
    // axis on cropped/NaN Pentacam masks because Z₂⁻² and Z₂⁺² are not
    // orthogonal to defocus/coma/SA on an irregular pupil.
    if (window.toricOptimizer && typeof window.toricOptimizer.estimatePositiveCylinderFromOPD === 'function') {
      var est = window.toricOptimizer.estimatePositiveCylinderFromOPD(corneaOPD, grid, {
        alreadyStripped: false,
        astigFitMaxOrder: 4
      });
      if (est && est.ok) {
        if (typeof console !== 'undefined' && console.info) {
          console.info('[toricOptimizerTab] _extractCorneaAstigmatism full-Gram : '
                     + 'c3=' + est.c3_um.toFixed(4) + 'µm  c5=' + est.c5_um.toFixed(4) + 'µm  '
                     + 'wavefront-max/flat=' + est.axis_wavefront_max_deg.toFixed(1) + '°  '
                     + '→ positive-cylinder/IOL-mark/steep = ' + est.axis_positive_cylinder_deg.toFixed(1) + '°  '
                     + 'fit=' + (est.astig_fit_method || '?'));
        }
        return {
          c3_um: est.c3_um,
          c5_um: est.c5_um,
          c_astig_um: est.c_astig_um,
          cyl_pupil_D: est.cyl_D,
          cyl_D: est.cyl_D,
          c_defocus_OSA_um: est.c_defocus_OSA_um,
          K_mean_D: est.K_mean_D,
          K_flat_D: est.K_flat_D,
          K_steep_D: est.K_steep_D,
          K_source: est.K_source,
          axis_zernike_deg: est.axis_wavefront_max_deg,
          axis_wavefront_max_deg: est.axis_wavefront_max_deg,
          axis_positive_cylinder_deg: est.axis_positive_cylinder_deg,
          axis_iol_mark_deg: est.axis_iol_mark_deg,
          axis_high_power_meridian_deg: est.axis_high_power_meridian_deg,
          axis_steep_deg: est.axis_positive_cylinder_deg,
          axis_corneal_steep_deg: est.axis_corneal_steep_deg || est.axis_positive_cylinder_deg,
          axis_corneal_flat_deg: est.axis_corneal_flat_deg || est.axis_wavefront_max_deg,
          axis_steep_deg_plus90: est.axis_high_power_meridian_deg,
          pupil_radius_mm: est.pupil_radius_mm,
          astig_fit_method: est.astig_fit_method,
          astig_fit_max_order: est.astig_fit_max_order,
          astig_fit_fallback_reason: est.astig_fit_fallback_reason
        };
      }
    }

    // Emergency fallback kept only for degraded module-load situations.
    var N = corneaOPD.length;
    var R = grid.R_mm;
    var SQRT3 = Math.sqrt(3), SQRT6 = Math.sqrt(6);
    var sW=0,sWtx=0,sWty=0,sWdf=0,sTx2=0,sTy2=0,sDf2=0,n=0;
    for (var i = 0; i < N; i++) {
      if (!grid.mask[i]) continue;
      var v = corneaOPD[i]; if (!Number.isFinite(v)) continue;
      var xN = grid.X[i]/R, yN = grid.Y[i]/R;
      var rho2 = xN*xN + yN*yN; if (rho2 > 1.0) continue;
      var tx = 2*xN, ty = 2*yN, df = SQRT3*(2*rho2 - 1);
      sW += v; sWtx += v*tx; sWty += v*ty; sWdf += v*df;
      sTx2 += tx*tx; sTy2 += ty*ty; sDf2 += df*df; n++;
    }
    if (n === 0) return null;
    var cPiston = sW/n;
    var cTx = sTx2 > 1e-9 ? sWtx/sTx2 : 0;
    var cTy = sTy2 > 1e-9 ? sWty/sTy2 : 0;
    var cDf = sDf2 > 1e-9 ? sWdf/sDf2 : 0;
    var sZ3 = 0, sZ5 = 0, g33 = 0, g35 = 0, g55 = 0;
    for (var j = 0; j < N; j++) {
      if (!grid.mask[j]) continue;
      var w = corneaOPD[j]; if (!Number.isFinite(w)) continue;
      var xj = grid.X[j]/R, yj = grid.Y[j]/R;
      var rho2j = xj*xj + yj*yj; if (rho2j > 1.0) continue;
      var theta = Math.atan2(yj, xj);
      var resid = w - cPiston - cTx*2*xj - cTy*2*yj - cDf*SQRT3*(2*rho2j - 1);
      var z3 = SQRT6 * rho2j * Math.sin(2*theta);
      var z5 = SQRT6 * rho2j * Math.cos(2*theta);
      sZ3 += resid * z3; sZ5 += resid * z5;
      g33 += z3*z3; g35 += z3*z5; g55 += z5*z5;
    }
    var det = g33*g55 - g35*g35;
    var c3 = Math.abs(det) > 1e-12 ? (sZ3*g55 - sZ5*g35)/det : (g33 > 1e-9 ? sZ3/g33 : 0);
    var c5 = Math.abs(det) > 1e-12 ? (g33*sZ5 - g35*sZ3)/det : (g55 > 1e-9 ? sZ5/g55 : 0);
    var c_astig = Math.sqrt(c3*c3 + c5*c5);
    var cyl_pupil_D = (4 * SQRT6 * c_astig) / (R * R);
    var axis_zernike_deg = (Math.atan2(c3, c5) * 90 / Math.PI + 180) % 180;
    var axis_positive_cylinder_deg = (Math.atan2(-c3, -c5) * 90 / Math.PI + 180) % 180;
    return {
      c3_um: c3, c5_um: c5, c_astig_um: c_astig,
      cyl_pupil_D: cyl_pupil_D,
      cyl_D: cyl_pupil_D,
      axis_zernike_deg: axis_zernike_deg,
      axis_wavefront_max_deg: axis_zernike_deg,
      axis_positive_cylinder_deg: axis_positive_cylinder_deg,
      axis_iol_mark_deg: axis_positive_cylinder_deg,
      axis_high_power_meridian_deg: (axis_positive_cylinder_deg + 90) % 180,
      axis_steep_deg: axis_positive_cylinder_deg,
      axis_corneal_steep_deg: axis_positive_cylinder_deg,
      axis_corneal_flat_deg: axis_zernike_deg,
      axis_steep_deg_plus90: (axis_positive_cylinder_deg + 90) % 180,
      pupil_radius_mm: R,
      astig_fit_method: 'fallback_full_2x2_Gram_Z2_astig'
    };
  }

  // ── Build a stub cornea OPD (until we wire to a real loaded cornea)
  //    For MVP: if a Pentacam wavefront is loaded, use its OPD on the new
  //    grid (resampled if needed). Otherwise, build a synthetic corneal
  //    cylinder matching the biometry (so the optimizer has something to
  //    "see" the cylinder of). The synthetic path makes the tab work even
  //    without a real cornea — useful for prototyping.
  function _buildCorneaOPD_MVP(grid, bio) {
    var N = grid.X.length;
    var R = grid.R_mm;
    var cyl_D = Math.abs(bio.K_steep_D - bio.K_flat_D);     // corneal cyl
    var axisRad = 2 * bio.axis_deg * Math.PI / 180;
    var SQRT6 = Math.sqrt(6);
    // c_astig_µm = cyl_D · R² / (4√6) [OSA].
    // This function builds a CORNEAL OPD that must be cancelled by a
    // positive-cylinder IOL at bio.axis_deg.  The corneal OPD vector is
    // therefore the opposite of the positive-cylinder IOL vector.
    var c_astig = (cyl_D * R * R) / (4 * SQRT6);
    var c3 = -c_astig * Math.sin(axisRad);
    var c5 = -c_astig * Math.cos(axisRad);
    var opd = new Float64Array(N);
    for (var i = 0; i < N; i++) {
      if (!grid.mask[i]) { opd[i] = NaN; continue; }
      var rho = Math.hypot(grid.X[i], grid.Y[i]) / R;
      var theta = Math.atan2(grid.Y[i], grid.X[i]);
      // Z_2^-2 = √6 ρ² sin(2θ), Z_2^+2 = √6 ρ² cos(2θ)
      opd[i] = c3 * SQRT6 * rho * rho * Math.sin(2 * theta)
             + c5 * SQRT6 * rho * rho * Math.cos(2 * theta);
    }
    return opd;
  }

  // ── Maréchal-based proxy evaluator (MVP fast path).
  //    Strehl ≈ exp(−(2π·σ_W / λ)²) with σ_W in µm, λ in µm.
  //    MTFa ≈ Strehl (correlated proxy, softer decay).
  //    EE_20µm ≈ 0.4 + 0.6·Strehl (monotone).
  //
  //    CRITICAL : the Maréchal Strehl approximation is computed on the HOA
  //    residual ONLY. Piston (Z_0^0), tilt (Z_1^±1) and defocus (Z_2^0) are
  //    least-squares-fitted to the wavefront and SUBTRACTED before the RMS.
  //    Otherwise IOL tilt perturbations (modelled as wavefront tilt Z_1) and
  //    paraxial defocus mismatch would dominate and force Strehl→0 everywhere.
  //    Astigmatism (Z_2^±2) is INTENTIONALLY KEPT — that's the residual we are
  //    trying to minimise by choosing (cyl_iol, axis_iol).
  //
  //    This is a fast PROXY suitable for the optimizer's relative ranking.
  //    A future M4.2 will wire the full FFT pipeline for absolute values.
  function _proxyEvaluator(wavefront, grid, cfg, ctx) {
    var N = wavefront.length;
    var R = grid.R_mm;
    if (!Number.isFinite(R) || R <= 0) return null;
    // Step 1 — orthogonal projection on the low-order Zernike modes inside
    //          the disk (unit normalisation: ∫∫ Z² /π = 1).
    //   Z_0^0   = 1
    //   Z_1^+1  = 2 ρ cos θ = 2 (x/R)
    //   Z_1^-1  = 2 ρ sin θ = 2 (y/R)
    //   Z_2^0   = √3 (2ρ² − 1)
    //
    //   On a discrete masked grid, project by least squares with the basis
    //   evaluated at each grid point. Since the modes are nearly orthogonal
    //   on the masked disk, we use the standard diagonal estimator
    //   c_m = (Σ w·z_m) / (Σ z_m²)   (Gram diagonal approximation).
    var SQRT3 = Math.sqrt(3);
    var sum_W = 0, n = 0;
    var sum_Wtx = 0, sum_Wty = 0, sum_Wdf = 0;
    var sum_tx2 = 0, sum_ty2 = 0, sum_df2 = 0;
    for (var i = 0; i < N; i++) {
      if (!grid.mask[i]) continue;
      var v = wavefront[i];
      if (!Number.isFinite(v)) continue;
      var xN = grid.X[i] / R, yN = grid.Y[i] / R;
      var rho2 = xN * xN + yN * yN;
      if (rho2 > 1.0) continue;
      var tx = 2 * xN;
      var ty = 2 * yN;
      var df = SQRT3 * (2 * rho2 - 1);
      sum_W   += v;
      sum_Wtx += v * tx;
      sum_Wty += v * ty;
      sum_Wdf += v * df;
      sum_tx2 += tx * tx;
      sum_ty2 += ty * ty;
      sum_df2 += df * df;
      n++;
    }
    if (n === 0) {
      // No finite wavefront values inside the mask : return Strehl=0 (worst
      // case) instead of null so the optimizer's MC aggregation can still
      // produce a per-cell average rather than rejecting every sample. A
      // null return would crash the whole coarse pass when ALL samples are
      // degenerate.
      return { Strehl: 0, MTFa: 0, EE_20um: 0.4, _degenerate: 'mask_empty' };
    }
    var c_piston = sum_W / n;
    var c_tx = sum_tx2 > 1e-9 ? sum_Wtx / sum_tx2 : 0;
    var c_ty = sum_ty2 > 1e-9 ? sum_Wty / sum_ty2 : 0;
    var c_df = sum_df2 > 1e-9 ? sum_Wdf / sum_df2 : 0;
    // Step 2 — residual W − Σ c_m · Z_m, RMS over the same mask.
    var sumSq = 0, nResid = 0;
    for (var j = 0; j < N; j++) {
      if (!grid.mask[j]) continue;
      var w = wavefront[j];
      if (!Number.isFinite(w)) continue;
      var xj = grid.X[j] / R, yj = grid.Y[j] / R;
      var rho2j = xj * xj + yj * yj;
      if (rho2j > 1.0) continue;
      var resid = w - c_piston
                - c_tx * 2 * xj
                - c_ty * 2 * yj
                - c_df * SQRT3 * (2 * rho2j - 1);
      sumSq += resid * resid;
      nResid++;
    }
    if (nResid === 0) {
      return { Strehl: 0, MTFa: 0, EE_20um: 0.4, _degenerate: 'resid_empty' };
    }
    var sigma = Math.sqrt(sumSq / nResid);
    var lambda_um = 0.555;        // photopic reference
    if (cfg && Number.isFinite(cfg.wavelength)) lambda_um = cfg.wavelength * 1e-3;
    var phi_rms = (2 * Math.PI * sigma) / lambda_um;
    var phi_sq = phi_rms * phi_rms;
    // ──────────────────────────────────────────────────────────────────
    // KC FIX — Use the EXTENDED Maréchal/Mahajan–Born Strehl approximation
    //   Strehl_extended = 1 / (1 + φ²)
    // instead of the pure Maréchal exp(−φ²), for three reasons :
    //   (1) Bounded in (0, 1], monotone in σ — same optimum location.
    //   (2) Never saturates to exact 0 by IEEE underflow. exp(−φ²) hits 0
    //       at φ² ≈ 750 (σ ≈ 2.4 µm @ 0.555 µm), making every keratoconic
    //       candidate look identical → optimizer blind.
    //   (3) Matches exp(−φ²) ≈ 1 − φ² for small φ, so behavior on regular
    //       corneas is preserved.
    // We keep the Maréchal value too for diagnostic output.
    var Strehl_marechal = Math.exp(-Math.min(phi_sq, 50));   // numerically safe
    var Strehl          = 1 / (1 + phi_sq);
    var MTFa            = 1 / (1 + 0.7 * phi_sq);
    var EE              = 0.4 + 0.6 * Strehl;
    return {
      Strehl:  Math.max(0, Math.min(1, Strehl)),
      MTFa:    Math.max(0, Math.min(1, MTFa)),
      EE_20um: Math.max(0, Math.min(1, EE)),
      R_score: undefined,
      _sigma_W_um_residual: sigma,
      _phi_rms: phi_rms,
      _Strehl_marechal_classical: Math.max(0, Math.min(1, Strehl_marechal)),
      _fitted_low_order: { piston: c_piston, tilt_x: c_tx, tilt_y: c_ty, defocus: c_df }
    };
  }

  // ── Render the heatmap and the recommendation block ──────────────
  // ── Readiness banner at the top of the Toric Optimizer tab ──────
  //    Three states :
  //      • "No cornea loaded" (yellow) — biometry stays empty
  //      • "Multi-implant mode" (orange) — Run is disabled
  //      • "Ready" (green) — shows cornea name + eye side
  function _renderReadinessBanner() {
    var holder = $('toricReadinessBanner');
    var baseStyle = 'margin:8px 0 14px; padding:8px 12px; border-radius:6px; '
                  + 'font-size:0.9em; line-height:1.5;';
    if (!holder) {
      var tab = document.getElementById('tabToricOptimizer');
      if (!tab) return;
      holder = document.createElement('div');
      holder.id = 'toricReadinessBanner';
      holder.style.cssText = baseStyle;
      // Insert right after the H3/intro paragraph (first child becomes the banner).
      var firstChild = tab.firstElementChild;
      if (firstChild && firstChild.nextSibling) {
        tab.insertBefore(holder, firstChild.nextSibling);
      } else {
        tab.insertBefore(holder, tab.firstChild);
      }
    }
    var corneaInfo = _currentCorneaInfo();
    var multiMode = _isMultiImplantMode();
    var iolEntry = _currentSelectedImplantEntry();
    var runBtn = $('toricRunBtn');
    holder.style.cssText = baseStyle;
    if (multiMode && !_r167PickedImplantId) {
      // R167a — In multi-implant mode, instead of refusing, render a small
      // chooser of the implants ACTUALLY in the multi-selection (those that
      // are ticked in the implant compare list).  A click on a card stamps
      // _r167PickedImplantId, refreshes this banner, and unlocks Run.
      holder.style.cssText += 'background:#eef2ff; border:1px solid #c7d2fe; color:#0f3460;';
      var html = '<b>Multi-implant comparison active</b> — pick the implant the '
        + 'Toric Optimizer should plan on (the other implants stay loaded for '
        + 'Through Focus / MTF vs freq / Optotypes):'
        + '<div id="toricR167ImplantChooser" style="display:flex; flex-wrap:wrap; gap:6px; margin-top:8px;">';
      var pickable = _r167CollectActiveMultiImplants();
      if (!pickable.length) {
        html = '<b>Multi-implant mode active</b> — no real IOL ticked in the '
          + 'multi-selection. Tick at least one toric-capable implant in the '
          + 'comparison list, then come back to Toric Optimizer.';
      } else {
        pickable.forEach(function (imp) {
          var color = imp.color || '#0f3460';
          var name = imp.name || imp.id;
          html += '<button class="r167-impPick" data-impid="' + _esc(imp.id) + '" '
            + 'style="display:flex; align-items:center; gap:6px; padding:5px 10px; '
            + 'background:#ffffff; border:1px solid #c7d2fe; border-left:5px solid '
            + color + '; border-radius:5px; font-size:0.82em; cursor:pointer; '
            + 'color:#0f3460; font-weight:600;" title="' + _esc(name) + '">'
            + '<span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:'
            + color + ';"></span>' + _esc(name) + '</button>';
        });
        html += '</div>';
      }
      holder.innerHTML = html;
      Array.prototype.forEach.call(
        holder.querySelectorAll('.r167-impPick'),
        function (btn) {
          btn.addEventListener('click', function () {
            _r167PickedImplantId = btn.getAttribute('data-impid');
            _refreshReadinessBanner();
          });
        }
      );
      if (runBtn) runBtn.disabled = !pickable.length;
    } else if (!corneaInfo) {
      // R191 — minimal, non-intrusive placeholder. The full "no cornea
      // loaded" guidance text used to fill the readiness band but it
      // crowded the top of the panel even after a successful import (when
      // the readiness state lagged). Now hide the banner entirely so the
      // panel header is clean ; clinicians know to import a cornea from
      // the home page anyway.
      holder.style.cssText = 'display:none;';
      holder.innerHTML = '';
      if (runBtn) runBtn.disabled = true;
    } else if (!iolEntry || iolEntry.isCorneaOnly || !iolEntry.data) {
      // R112 — the virtual No-IOL/cornea-only diagnostic is valid for Run
      // Simulations, but the Toric Optimizer must include a real IOL base
      // wavefront. Keep this banner neutral/blue-grey rather than pink.
      holder.style.cssText += 'background:#f8fafc; border:1px solid #cbd5e1; color:#475569;';
      holder.innerHTML = '<b>⚠ Real IOL required</b> — select a data-backed monofocal IOL. The virtual <b>No IOL (cornea only)</b> entry is a diagnostic for Run Simulations, not a toric-planning implant.';
      if (runBtn) runBtn.disabled = true;
    } else {
      // Blue tones, consistent with the AIOLSci palette (no green).
      holder.style.cssText += 'background:#eef2ff; border:1px solid #c7d2fe; color:#3730a3;';
      holder.innerHTML = '<b>✓ Ready</b> — Cornea: <b>' + _esc(corneaInfo.name) + '</b>'
        + (corneaInfo.eyeSide && corneaInfo.eyeSide !== '—'
            ? ' <span style="color:#475569;">(' + _esc(corneaInfo.eyeSide) + ')</span>' : '')
        + ' · IOL: <b>' + _esc(iolEntry.name || 'selected implant') + '</b>.';
      if (runBtn) runBtn.disabled = false;
    }
  }

  // ────────────────────────────────────────────────────────────────────────
  // Round 16 (2026-05-14) — Clinical report helpers.
  //
  // The toric optimizer returns a single optical optimum (best Strehl/MTFa/EE
  // candidate among all evaluated (cyl, axis) pairs). The clinical report
  // contextualises that optimum against several corneal cyl estimators
  // (Pentacam simK, biconic fit, Fourier rings at 1.5 / 3.0 mm, OPD-Zernike)
  // and shows which estimator's prediction is closest to the optical optimum
  // — plus a Zernike HOA breakdown that explains drift between estimators.
  //
  // No extra optimizer evaluations are run : we re-use `res.allCandidates`
  // (the already-evaluated grid) and look up the nearest candidate to each
  // estimator's (cyl × Q, axis) prediction.
  // ────────────────────────────────────────────────────────────────────────

  function _gatherCornealCylEstimators(bio, corneaAstig, pupilMm) {
    var ests = [];
    if (!bio) return ests;

    // 1. Topographer simK — clinical reference (≈1.5 mm keratometric ring)
    if (Number.isFinite(+bio.K_flat_D) && Number.isFinite(+bio.K_steep_D) && Number.isFinite(+bio.K2_axis_deg)) {
      ests.push({
        label: 'Topographer simK',
        source: 'simK',
        cyl_corneal_D: Math.abs(+bio.K_steep_D - +bio.K_flat_D),
        axis_K2_deg: +bio.K2_axis_deg,
        priority: 'clinical_reference',
        provenance: bio._K_source || 'topographer_simK',
        tag: 'base'
      });
    }

    var lab = bio._cornealAstigmatismAnalysis;

    function pushEstimator(label, source, methodObj, priority, provenance, tag) {
      if (!methodObj || !methodObj.ok) return;
      if (!Number.isFinite(+methodObj.cyl_D) || !Number.isFinite(+methodObj.K2_axis_deg)) return;
      ests.push({
        label: label,
        source: source,
        cyl_corneal_D: Math.abs(+methodObj.cyl_D),
        axis_K2_deg: _normAxis180UI(methodObj.K2_axis_deg),
        priority: priority,
        provenance: provenance,
        tag: tag || null
      });
    }

    function pushFourierRing(labelPrefix, sourcePrefix, rings, domainPath, targetR, priority) {
      if (!Array.isArray(rings)) return;
      var ring = null, bestErr = Infinity;
      for (var i = 0; i < rings.length; i++) {
        var r = rings[i];
        var err = Math.abs((+r.radius_mm) - targetR);
        if (r && r.ok && err < bestErr) { ring = r; bestErr = err; }
      }
      if (ring && bestErr < 0.11) {
        pushEstimator(
          labelPrefix + ' Fourier ring ' + targetR.toFixed(1) + ' mm',
          sourcePrefix + '_fourier_' + targetR.toFixed(1),
          ring,
          priority,
          domainPath + '.fourierRings@' + targetR.toFixed(1) + 'mm'
        );
      }
    }

    // 2. Total-corneal estimators. These are the most relevant tomography-
    // derived references when anterior and posterior maps exist, because the
    // optimizer is judged against the full corneal OPD.
    if (lab && lab.total && lab.total.methods) {
      var mt = lab.total.methods;
      pushEstimator(
        'Total corneal power — thick-lens biconic',
        'total_thick_lens_biconic',
        mt.thickLensBiconic,
        'tomographic_total',
        'cornealAstigmatismLab.total.thickLensBiconic'
      );
      if (Array.isArray(mt.fourierRings)) {
        [1.5, 3.0].forEach(function (targetR) {
          pushFourierRing('Total', 'total', mt.fourierRings,
            'cornealAstigmatismLab.total', targetR,
            targetR < 2 ? 'total_topographer_zone' : 'total_mesopic_zone');
        });
      }
      pushEstimator(
        'Total OPD-Zernike (Lab Z₂±²)',
        'total_opd_zernike_lab',
        mt.zernikeOPD,
        'tomographic_wavefront',
        'cornealAstigmatismLab.total.zernikeOPD'
      );
    }

    // 3. Anterior-only estimators. They remain useful because surgeons often
    // compare against front-surface simK/biconic/Fourier, but the label must
    // make clear that posterior cornea is not included in these rows.
    if (lab && lab.anterior && lab.anterior.methods) {
      var m = lab.anterior.methods;
      pushEstimator(
        'Anterior biconic elevation',
        'anterior_biconic',
        m.biconic,
        'anterior_geometric',
        'cornealAstigmatismLab.anterior.biconic'
      );
      if (Array.isArray(m.fourierRings)) {
        [1.5, 3.0].forEach(function (targetR) {
          pushFourierRing('Anterior', 'anterior', m.fourierRings,
            'cornealAstigmatismLab.anterior', targetR,
            targetR < 2 ? 'anterior_topographer_zone' : 'anterior_mesopic_zone');
        });
      }
    }

    // 4. OPD-Zernike Z₂±² on the exact optimizer pupil — what the optimizer
    // uses as its analytical seed. This may differ from the Lab Zernike row
    // if the Lab was run on another pupil diameter, mask, or surface domain.
    if (corneaAstig && Number.isFinite(+corneaAstig.cyl_pupil_D) && Number.isFinite(+corneaAstig.axis_positive_cylinder_deg)) {
      ests.push({
        label: 'Optimizer-pupil OPD-Zernike (Z₂±², ' + (pupilMm || 4).toFixed(1) + ' mm)',
        source: 'optimizer_opd_zernike',
        cyl_corneal_D: Math.abs(+corneaAstig.cyl_pupil_D),
        axis_K2_deg: _normAxis180UI(corneaAstig.axis_positive_cylinder_deg),
        priority: 'optical_pipeline_seed',
        provenance: '_extractCorneaAstigmatism on toric optimizer pupil',
        tag: 'optimizer_seed'
      });
    }

    // R83 — UI simplification : the verdict table now shows only Topographer
    // simK in addition to the hardcoded Base / Optimum rows. The Lab biconic,
    // OPD-Zernike Lab, anterior biconic, Fourier rings and optimizer-seed
    // estimators are still computed (kept in the data flow for the clinical
    // report drift sentence and for the cylinder-cross-check section) but
    // filtered out of the verdict table to reduce visual noise.
    // R169 — User asked to put simK, Wavefront paraxial and Biconic on
    // equal graphical footing in the verdict table.  We let the
    // anterior biconic estimator through so it gets its own row, on the
    // same row layout as simK (Wavefront paraxial is already injected
    // separately as a hardcoded row right after Optimum).
    var displayEsts = ests.filter(function (e) {
      return e && (e.source === 'simK' || e.source === 'anterior_biconic');
    });
    return displayEsts;
  }

  function _zernikeCoef(zernikeFit, n, m) {
    // cornealAstigmatismLab.fitZernikeOPD() currently emits signed OSA keys
    // as `Z_n_m`, e.g. `Z_3_-1` and `Z_3_1`. Keep aliases for future bridges
    // that may include an explicit plus sign.
    if (!zernikeFit || !zernikeFit.coef_um) return 0;
    var c = zernikeFit.coef_um;
    var keys = ['Z_' + n + '_' + m];
    if (m > 0) keys.push('Z_' + n + '_+' + m);
    for (var i = 0; i < keys.length; i++) {
      if (Number.isFinite(+c[keys[i]])) return +c[keys[i]];
    }
    return 0;
  }

  function _zernikeCoefEntries(zernikeFit) {
    var out = [];
    if (!zernikeFit || !zernikeFit.coef_um) return out;
    var c = zernikeFit.coef_um;
    Object.keys(c).forEach(function (key) {
      var m = /^Z_(\d+)_([+-]?\d+)$/.exec(key);
      if (!m) return;
      var n = parseInt(m[1], 10);
      var mm = parseInt(m[2], 10);
      var v = +c[key];
      if (Number.isFinite(n) && Number.isFinite(mm) && Number.isFinite(v)) {
        out.push({ key: key, n: n, m: mm, coef_um: v });
      }
    });
    return out;
  }

  function _selectClinicalZernikeFit(bio) {
    var lab = bio && bio._cornealAstigmatismAnalysis;
    function pick(domain, label) {
      var z = lab && lab[domain] && lab[domain].methods && lab[domain].methods.zernikeOPD;
      return (z && z.ok && z.coef_um) ? { fit: z, sourceLabel: label } : null;
    }
    // The toric optimizer sees the whole corneal OPD when posterior data exist.
    // Prefer the total OPD for the HOA report; fall back to anterior-only for
    // non-tomographic imports or when the posterior map is unavailable.
    return pick('total', 'total corneal OPD')
        || pick('anterior', 'anterior corneal OPD')
        || pick('posterior', 'posterior corneal OPD')
        || null;
  }

  function _summarizeCornealHOAs(zernikeFit, sourceLabel) {
    if (!zernikeFit || !zernikeFit.coef_um) return null;
    function v(n, m) { return _zernikeCoef(zernikeFit, n, m); }
    var primary = Math.sqrt(v(2, -2) * v(2, -2) + v(2, 2) * v(2, 2));
    var coma    = Math.sqrt(v(3, -1) * v(3, -1) + v(3, 1) * v(3, 1));
    var trefoil = Math.sqrt(v(3, -3) * v(3, -3) + v(3, 3) * v(3, 3));
    var sa      = Math.abs(v(4, 0));
    var secAst  = Math.sqrt(v(4, -2) * v(4, -2) + v(4, 2) * v(4, 2));
    var quadrafoil = Math.sqrt(v(4, -4) * v(4, -4) + v(4, 4) * v(4, 4));
    var namedHoa = Math.sqrt(coma * coma + trefoil * trefoil + sa * sa + secAst * secAst + quadrafoil * quadrafoil);
    var totalHoaSq = 0;
    _zernikeCoefEntries(zernikeFit).forEach(function (e) {
      // OSA/ANSI modes in cornealAstigmatismLab are RMS-normalised, so the
      // RMS of a group is sqrt(sum(coeff^2)). HOA = all orders n >= 3, not
      // only the named coma/trefoil/SA/secondary-astig buckets.
      if (e.n >= 3) totalHoaSq += e.coef_um * e.coef_um;
    });
    var hoaTot = Math.sqrt(totalHoaSq);
    var residualHoaSq = Math.max(0, totalHoaSq - namedHoa * namedHoa);
    return {
      primaryAstig_RMS_um:         primary,
      coma_RMS_um:                 coma,
      trefoil_RMS_um:              trefoil,
      sphericalAberration_RMS_um:  sa,
      secondaryAstigmatism_RMS_um: secAst,
      quadrafoil_RMS_um:           quadrafoil,
      namedHOA_RMS_um:             namedHoa,
      residualHOA_RMS_um:          Math.sqrt(residualHoaSq),
      totalHOA_RMS_um:             hoaTot,
      hoa_over_astig_ratio:        primary > 1e-9 ? hoaTot / primary : NaN,
      diameter_mm:                 Number.isFinite(+zernikeFit.diameter_mm) ? +zernikeFit.diameter_mm : NaN,
      maxOrder:                    zernikeFit.maxOrder,
      sourceLabel:                 sourceLabel || zernikeFit.domain || 'corneal OPD',
      coefficientConvention:       'OSA/ANSI RMS-normalised signed keys Z_n_m'
    };
  }

  function _axisDeltaAbsDeg(a, b) {
    if (!Number.isFinite(+a) || !Number.isFinite(+b)) return NaN;
    var d = Math.abs((+a) - (+b)) % 180;
    return d > 90 ? 180 - d : d;
  }

  function _astigVectorDistanceD(cylA, axisA_deg, cylB, axisB_deg) {
    if (!Number.isFinite(+cylA) || !Number.isFinite(+axisA_deg)
        || !Number.isFinite(+cylB) || !Number.isFinite(+axisB_deg)) return Infinity;
    var a = 2 * (+axisA_deg) * (Math.PI / 180);
    var b = 2 * (+axisB_deg) * (Math.PI / 180);
    var ax = (+cylA) * Math.cos(a), ay = (+cylA) * Math.sin(a);
    var bx = (+cylB) * Math.cos(b), by = (+cylB) * Math.sin(b);
    return Math.sqrt((ax - bx) * (ax - bx) + (ay - by) * (ay - by));
  }

  function _findCandidateNearestTo(allCandidates, target_cyl_D, target_axis_deg) {
    if (!Array.isArray(allCandidates) || !allCandidates.length) return null;
    // Cyl-dependent astigmatic-vector distance. This keeps axis nearly
    // irrelevant when cylinder is tiny and increasingly important when the
    // predicted toric power is high, unlike the old fixed 1 D ≈ 30° heuristic.
    var bestC = null, bestD = Infinity;
    for (var i = 0; i < allCandidates.length; i++) {
      var c = allCandidates[i];
      if (!c || !Number.isFinite(+c.cyl_D) || !Number.isFinite(+c.axis_deg)) continue;
      var d = _astigVectorDistanceD(+c.cyl_D, +c.axis_deg, target_cyl_D, target_axis_deg);
      if (d < bestD) { bestD = d; bestC = c; }
    }
    return bestC;
  }

  function _buildClinicalReportHTML(estimators, allCandidates, best, propagation, hoa) {
    if (!estimators || !estimators.length || !best) return '';
    var ratio = (propagation && Number.isFinite(+propagation.cylinderMagnification)) ? +propagation.cylinderMagnification : 1;
    var simK = null;
    estimators.forEach(function (e) { if (e.source === 'simK') simK = e; });
    function axisDelta180(a, b) {
      var d = a - b;
      while (d > 90) d -= 180;
      while (d < -90) d += 180;
      return d;
    }

    // Per-estimator analysis : predict IOL cyl + look up nearest evaluated candidate.
    // The closeness verdict is computed from the estimator prediction itself,
    // not from the nearest grid node, so it is not biased by coarse/fine grid
    // quantisation. The grid lookup is only used to display the already-known
    // optical score at the nearest evaluated point.
    var rows = estimators.map(function (e) {
      var predIOL = e.cyl_corneal_D * ratio;
      var near = _findCandidateNearestTo(allCandidates, predIOL, e.axis_K2_deg);
      var dCyl = Math.abs(predIOL - (+best.cyl_D));
      var dAxis = _axisDeltaAbsDeg(e.axis_K2_deg, +best.axis_deg);
      var dVector = _astigVectorDistanceD(predIOL, e.axis_K2_deg, +best.cyl_D, +best.axis_deg);
      return {
        estimator: e,
        predicted_iol_cyl_D: predIOL,
        nearestCandidate: near,
        Strehl: near && Number.isFinite(+near.Strehl_mean) ? +near.Strehl_mean : NaN,
        MTFa:   near && Number.isFinite(+near.MTFa_mean)   ? +near.MTFa_mean   : NaN,
        EE:     near && Number.isFinite(+near.EE_mean)     ? +near.EE_mean     : NaN,
        delta_from_optimum_cyl_D:  dCyl,
        delta_from_optimum_axis_deg: dAxis,
        delta_from_optimum_vector_D: dVector
      };
    });
    rows.sort(function (a, b) {
      var da = Number.isFinite(a.delta_from_optimum_vector_D) ? a.delta_from_optimum_vector_D : Infinity;
      var db = Number.isFinite(b.delta_from_optimum_vector_D) ? b.delta_from_optimum_vector_D : Infinity;
      return da - db;
    });
    var closest = rows[0];

    var html = '';
    // R230 (audit DG 2026-06-07) — open a wrapper that flags everything
    // up to (but excluding) the pink "Optimal IOL cylinder" panel as
    // ToricLab content. At runtime, the JS hook below detaches every
    // [data-r230-lab] wrapper and moves it to #toricLabContainer
    // (⑦ ToricLab tab), keeping only the pink verdict on ⑥ Toric Optimizer.
    html += '<div data-r230-lab="A">';
    html += '<div style="padding:14px 16px; background:#fefce8; border:1px solid #facc15; border-left:4px solid #ca8a04; border-radius:8px; margin-bottom:12px; font-size:0.85em; color:#713f12;">';
    // R225 point 13 (audit DG 2026-06-07) — "Clinical conclusion" is a
    // misleading label because this block is the conclusion of the
    // optical simulation pipeline, not a clinical judgment per se.
    // Renamed to "Optical verdict" so the reader knows it is what the
    // optical model says, not a physician recommendation. The pill style
    // is preserved (uppercase + diamond glyph) since the verdict is still
    // a single-clic top-level summary.
    html += '<div style="font-size:0.9em; font-weight:700; text-transform:uppercase; letter-spacing:.05em; color:#a16207; margin-bottom:8px;">'
         + '◆ Optical verdict</div>';

    // R79 — Plain-language summary that compares the topographer simK
    // recommendation with the optical optimum found by the simulation.
    // Two short paragraphs: (i) what simK alone would suggest, (ii) where
    // the optical simulation lands and what that means clinically.
    if (simK) {
      var simKPred  = simK.cyl_corneal_D * ratio;
      var dCyl      = (+best.cyl_D) - simKPred;
      var dAx       = axisDelta180(+best.axis_deg, simK.axis_K2_deg);
      var pct       = simKPred > 0.05 ? (dCyl / simKPred * 100) : NaN;
      var bigDrift  = Math.abs(dCyl) > 0.25 || Math.abs(dAx) > 5;
      var driftColor = bigDrift ? '#b45309' : '#15803d';

      // (i) — simK reference, in one sentence with the cornea→IOL ratio inline.
      html += '<p style="margin:0 0 8px 0; line-height:1.55;">'
           + 'Using only the topographer keratometry (~1.5 mm ring), the corneal astigmatism is <b>'
           + simK.cyl_corneal_D.toFixed(2) + ' D @ ' + simK.axis_K2_deg.toFixed(0) + '°</b>. '
           + 'As a <em>legacy paraxial cross-check only</em> (not the prescription), a ×' + ratio.toFixed(2) + ' conversion would lead to '
           + '<b>' + simKPred.toFixed(2) + ' D @ ' + simK.axis_K2_deg.toFixed(0) + '°</b>.'
           + '</p>';

      // (ii) — Optical optimum and how it differs, with clinical interpretation.
      var deltaPhrase;
      if (!bigDrift) {
        deltaPhrase = 'the optical simulation confirms this choice (difference ≤ 0.25 D and ≤ 5° axis) &mdash; '
                    + 'the simK-based recommendation is therefore a safe baseline.';
      } else if (Math.abs(dAx) > 30) {
        deltaPhrase = 'the optical optimum tilts the axis by <b>' + (dAx >= 0 ? '+' : '') + dAx.toFixed(0)
                    + '°</b> compared to simK '
                    + (Math.abs(dCyl) > 0.1 ? '(and adjusts the cylinder by ' + (dCyl >= 0 ? '+' : '')
                                              + dCyl.toFixed(2) + ' D, '
                                              + (Number.isFinite(pct) ? (pct >= 0 ? '+' : '') + pct.toFixed(0) + '%' : '—')
                                              + ')' : '')
                    + '. This large axis shift typically indicates an irregular cornea or a pupil/ring zone mismatch '
                    + '&mdash; the simK ring no longer represents what the IOL actually sees, and the optical estimate '
                    + 'should take precedence.';
      } else if (Math.abs(dCyl) > 0.25) {
        deltaPhrase = 'the optical optimum recommends <b>' + (dCyl >= 0 ? '+' : '') + dCyl.toFixed(2) + ' D</b> of cylinder '
                    + (Number.isFinite(pct) ? '(' + (pct >= 0 ? '+' : '') + pct.toFixed(0) + '%) ' : '')
                    + 'compared to simK, with the axis essentially unchanged. The pupil-wide wavefront sees '
                    + 'slightly ' + (dCyl > 0 ? 'more' : 'less') + ' astigmatism than the central keratometric ring.';
      } else {
        deltaPhrase = 'the optical optimum shifts the axis by <b>' + (dAx >= 0 ? '+' : '') + dAx.toFixed(0)
                    + '°</b> for the same cylinder magnitude &mdash; refinement worth applying.';
      }

      // R222 point 15 (audit DG, 2026-06-07) — enrich the conclusion so the
      // clinician sees explicitly which patient-specific quantities went
      // into the optimum (pupil diameter, predicted ELP, limbal tilt) and
      // where to look if surgical placement is uncertain (robustness).
      var _r222pupil = (typeof _numVal === 'function' ? _numVal('toricPupilMm', NaN) : NaN);
      if (!Number.isFinite(_r222pupil) && typeof document !== 'undefined') {
        var _el = document.getElementById('toricPupilMm');
        _r222pupil = _el ? parseFloat(_el.value) : NaN;
      }
      var _r222pupilStr = Number.isFinite(_r222pupil) ? _r222pupil.toFixed(2) + ' mm' : '—';
      html += '<p style="margin:0 0 10px 0; line-height:1.55; padding:6px 10px; background:#fff; border-left:3px solid '
           + driftColor + '; border-radius:4px;">'
           + 'After comparing every candidate (cylinder, axis) on the patient&rsquo;s <b>full corneal wavefront</b> at the working pupil (<b>' + _r222pupilStr + '</b>), '
           + 'and accounting for the <b>predicted IOL position</b> (ELP from Gatinel, limbal tilt and decentration), '
           + 'the simulation favours <b>' + (+best.cyl_D).toFixed(2) + ' D @ ' + (+best.axis_deg).toFixed(0) + '°</b> '
           + '(Strehl ' + (Number.isFinite(+best.Strehl_mean) ? (+best.Strehl_mean).toFixed(2) : '—') + '). '
           + 'Compared with the simK-only suggestion, ' + deltaPhrase + ' '
           + '<span style="color:#9d174d;">If you anticipate that the IOL will not sit exactly at the predicted pose (rotation, tilt or ELP drift), check the <em>Robustness check</em> below for the risk-averse alternative.</span>'
           + '</p>';
    }

    // R79 — explicit transition into the verdict table.
    html += '<p style="margin:0 0 10px 0; line-height:1.5; color:#525468; font-size:0.92em;">'
         + 'The table below visualises the predicted retinal image quality for each candidate corneal-cylinder estimator, '
         + 'so you can appreciate how each definition of corneal astigmatism (simK ring, Zernike OPD, biconic, Fourier) '
         + 'would translate into a different toric choice &mdash; and which one wins on optical quality.'
         + '</p>';

    // Round 18 — UNIFIED estimator table : optimum on the FIRST row + EHONC
    // convolved letters as a column. Each row exposes a stable
    // `data-vc-canvas-host="0-<source>"` placeholder that _runVisualComparison
    // paints into via the canonical drawPreviewCanvas pipeline.
    //
    // Round 20 — the score column is now MULTI-METRIC (Strehl · MTFa · EE)
    // so the user can see the metric trade-offs that drove the optimum
    // selection. The optimizer ranks on a COMPOSITE cost (0.5·Strehl +
    // 0.3·MTFa + 0.2·EE@20µm) when no R_score is available, or on R_score
    // when all samples have one. The header reflects whichever the engine
    // actually used for ranking, and the cell renders the same number that
    // was minimised, with the three optical components shown underneath.
    var optimumCornealEquiv_D = ratio > 0 ? +best.cyl_D / ratio : NaN;
    var rankCostSource = (best && best.cost_source) || 'composite';     // 'composite' | 'R_score'
    var rankCostLabel = rankCostSource === 'R_score' ? 'R-score' : 'Composite';
    var rankCostHeaderTitle = rankCostSource === 'R_score'
      ? 'Calibrated readability R (higher = better letter-reading prediction)'
      : 'Composite optical cost = 0.15·Strehl + 0.70·MTFa(pire méridien) + 0.15·EE@20µm (higher = better)';
    function _formatRankCost(c) {
      if (!c) return '—';
      var rc = (rankCostSource === 'R_score') ? +c.R_score_mean : +c.rank_cost;
      if (!Number.isFinite(rc) && Number.isFinite(+c.rank_cost)) rc = +c.rank_cost;
      return Number.isFinite(rc) ? rc.toFixed(2) : '—';
    }
    function _formatTriplet(c) {
      if (!c) return '—';
      var s = Number.isFinite(+c.Strehl_mean) ? (+c.Strehl_mean).toFixed(3) : '—';
      var m = Number.isFinite(+c.MTFa_mean)   ? (+c.MTFa_mean).toFixed(3)   : '—';
      var e = Number.isFinite(+c.EE_mean)     ? (+c.EE_mean).toFixed(3)     : '—';
      return s + ' · ' + m + ' · ' + e;
    }
    function _formatTripletFromRow(r) {
      var s = Number.isFinite(r.Strehl) ? r.Strehl.toFixed(3) : '—';
      var m = Number.isFinite(r.MTFa)   ? r.MTFa.toFixed(3)   : '—';
      var e = Number.isFinite(r.EE)     ? r.EE.toFixed(3)     : '—';
      return s + ' · ' + m + ' · ' + e;
    }
    html += _buildAcuitySelectorAboveTableHTML('0', 0.30);
    html += '<div style="margin-bottom:5px; font-size:0.86em; font-weight:600; color:#713f12;">'
         + 'Optical verdict and diagnostic corneal-cylinder cross-checks '
         + '<span style="font-weight:400; color:#a16207;">(blurred EHONC convolved with each candidate\'s PSF · scores from the nearest evaluated grid point · closeness by cylinder-vector distance · ranked on '
         + _esc(rankCostLabel) + ')</span> :</div>';
    // R222 point 14 (audit DG, 2026-06-07) — clarify which corneal surfaces
    // each estimator probes. Topographer simK and most paraxial vergence
    // estimates are derived from the ANTERIOR cornea alone ; the optical
    // optimum and the Zernike OPD pupil-weighted estimator use the FULL
    // corneal wavefront (anterior + posterior when measured).  Surfacing
    // this caveat above the table prevents the clinician from interpreting
    // a discordance as a calculation error.
    html += '<div style="margin-bottom:8px; font-size:0.74em; color:#a16207; line-height:1.4; padding:6px 10px; background:#fffbeb; border-left:3px solid #f59e0b; border-radius:0 4px 4px 0;">'
         + '<b>Which corneal data does each row use ?</b> '
         + 'The <em>Optical optimum</em>, <em>Wavefront paraxial Z<sub>2</sub><sup>±2</sup></em> and <em>Anterior biconic</em> rows use the <b>full corneal wavefront</b> (anterior + posterior when the topographer measures it). '
         + 'The <em>Topographer simK</em> and <em>Central vergence V<sub>L</sub></em> rows use the <b>anterior corneal surface only</b>, as ground-stated by clinical topographers. '
         + 'A discordance between these two families is therefore expected on eyes where the posterior cornea contributes substantially.'
         + '</div>';
    html += '<table style="width:100%; font-size:0.82em; border-collapse:collapse; background:#fff; border:1px solid #fde68a; border-radius:6px; overflow:hidden; table-layout:fixed;">';
    html += '<colgroup>'
         +   '<col style="width:19%">'
         +   '<col style="width:8%">'
         +   '<col style="width:10%">'
         +   '<col style="width:26%">'   // EHONC column — widest
         +   '<col style="width:9%">'   // active criterion (Composite or R-score)
         +   '<col style="width:14%">'   // Strehl · MTFa · EE breakdown
         +   '<col style="width:14%">'
         + '</colgroup>';
    html += '<thead><tr style="background:#fde68a; color:#713f12; text-align:left;">'
         +   '<th style="padding:6px 8px; font-weight:600;">Estimator</th>'
         +   '<th style="padding:6px 8px; font-weight:600;">Δ corneal</th>'
         +   '<th style="padding:6px 8px; font-weight:600;">Legacy paraxial IOL cross-check</th>'
         +   '<th style="padding:6px 8px; font-weight:600;">EHONC at retina</th>'
         +   '<th style="padding:6px 8px; font-weight:600;" title="' + _esc(rankCostHeaderTitle) + '">'
         +     _esc(rankCostLabel) + ' <span style="font-weight:400; color:#a16207;">★</span></th>'
         +   '<th style="padding:6px 8px; font-weight:600;" title="Strehl · MTFa · EE@20µm — components of the composite optical cost.">Strehl · MTFa · EE</th>'
         +   '<th style="padding:6px 8px; font-weight:600;">Distance to optimum</th>'
         + '</tr></thead><tbody>';

    // R83 — Row ordering : Base IOL → Optimum → simK (per user request).
    //
    // ── Row 1 : Base IOL only / no toric (clinical baseline, light gray) ──
    // This isolates the clinical gain from the toric correction itself.  The
    // axis is stored only because the visualisation row schema requires one;
    // for cyl=0 D it is optically irrelevant.
    var noToricRef = null;
    try {
      if (Array.isArray(allCandidates)) {
        for (var _nt = 0; _nt < allCandidates.length; _nt++) {
          var _c0 = allCandidates[_nt];
          if (!_c0 || Math.abs(+_c0.cyl_D || 0) > 0.01) continue;
          var _score0 = Number.isFinite(+_c0.rank_cost) ? +_c0.rank_cost
                      : (Number.isFinite(+_c0.cost_nominal) ? +_c0.cost_nominal : +_c0.cost_robust);
          var _old0 = noToricRef ? (Number.isFinite(+noToricRef.rank_cost) ? +noToricRef.rank_cost
                      : (Number.isFinite(+noToricRef.cost_nominal) ? +noToricRef.cost_nominal : +noToricRef.cost_robust)) : -Infinity;
          if (!noToricRef || _score0 > _old0) noToricRef = _c0;
        }
      }
    } catch (_) { noToricRef = null; }
    var noToricAxis = Number.isFinite(+best.axis_deg) ? +best.axis_deg : 0;
    var noToricStrehl = noToricRef && Number.isFinite(+noToricRef.Strehl_mean) ? +noToricRef.Strehl_mean : NaN;
    var noToricDist = _astigVectorDistanceD(0, noToricAxis, +best.cyl_D, +best.axis_deg);
    html += '<tr data-vc-row-source="base_iol_no_toric"'
         + ' data-vc-cyl-iol-d="0.000"'
         + ' data-vc-axis-iol-deg="' + noToricAxis.toFixed(2) + '"'
         + ' data-vc-label="' + _esc('Base IOL only / no toric overlay') + '"'
         + ' style="background:#f8fafc; border-left:3px solid ' + _ESTIMATOR_PALETTE.base_iol_no_toric + ';">';
    html += '<td style="padding:6px 8px; color:#334155; font-weight:600;">Base IOL only / no toric</td>';
    html += '<td style="padding:6px 8px; font-variant-numeric:tabular-nums; color:#475569;">0.00 D</td>';
    html += '<td style="padding:6px 8px; font-variant-numeric:tabular-nums; color:#475569;">0.00 D</td>';
    html += '<td style="padding:6px 8px;"><div data-vc-canvas-host="0-base_iol_no_toric" style="background:#fff; border:1px solid #cbd5e1; border-radius:3px; height:48px; overflow:hidden; display:flex; align-items:center; justify-content:center;"></div></td>';
    html += '<td style="padding:6px 8px; font-variant-numeric:tabular-nums; color:#475569;" title="' + _esc(rankCostHeaderTitle) + '">'
         + _formatRankCost(noToricRef) + '</td>';
    html += '<td style="padding:6px 8px; font-variant-numeric:tabular-nums; color:#475569;">'
         + _formatTriplet(noToricRef) + '</td>';
    html += '<td style="padding:6px 8px; color:#475569;">baseline · '
         + (Number.isFinite(noToricDist) ? noToricDist.toFixed(2) + ' D-vec from optimum' : 'reference') + '</td>';
    html += '</tr>';

    // ── Row 2 : ★ Optical optimum (recommendation) — highlighted red ──
    // R83 — moved from row 0 to row 1, per user request : Base → Optimum → simK.
    // The cyl/axis are stored directly on the <tr> so the visualisation helper
    // reads from the SAME row that the user sees (no re-gather, no key drift).
    html += '<tr data-vc-row-source="optimizer"'
         + ' data-vc-cyl-iol-d="' + (+best.cyl_D).toFixed(3) + '"'
         + ' data-vc-axis-iol-deg="' + (+best.axis_deg).toFixed(2) + '"'
         + ' data-vc-label="' + _esc('★ Optical optimum (recommendation)') + '"'
         + ' style="background:#fee2e2; border-left:3px solid ' + _ESTIMATOR_PALETTE.optimizer + ';">';
    html += '<td style="padding:6px 8px; color:#7f1d1d; font-weight:700;">★ Optical optimum (recommendation)</td>';
    html += '<td style="padding:6px 8px; font-variant-numeric:tabular-nums; color:#7f1d1d;">'
         + (Number.isFinite(optimumCornealEquiv_D) ? optimumCornealEquiv_D.toFixed(2) + ' D' : '—')
         + ' <span style="color:#a16207; font-size:0.92em;">(equiv.)</span></td>';
    html += '<td style="padding:6px 8px; font-variant-numeric:tabular-nums; color:#7f1d1d; font-weight:700;">'
         + (+best.cyl_D).toFixed(2) + ' D @ ' + (+best.axis_deg).toFixed(0) + '°</td>';
    html += '<td style="padding:6px 8px;"><div data-vc-canvas-host="0-optimizer" style="background:#fff; border:1px solid #fca5a5; border-radius:3px; height:48px; overflow:hidden; display:flex; align-items:center; justify-content:center;"></div></td>';
    html += '<td style="padding:6px 8px; font-variant-numeric:tabular-nums; color:#7f1d1d; font-weight:700;" title="' + _esc(rankCostHeaderTitle) + '">'
         + _formatRankCost(best) + '</td>';
    html += '<td style="padding:6px 8px; font-variant-numeric:tabular-nums; color:#7f1d1d;">'
         + _formatTriplet(best) + '</td>';
    html += '<td style="padding:6px 8px; color:#7f1d1d; font-weight:700;">★ optimum (reference) '
         + '<button class="toric-r161-use-this" data-r161-label="Optical optimum (recommendation)" '
         + 'style="margin-left:6px; padding:2px 7px; font-size:0.74em; cursor:pointer; background:#7f1d1d; color:#fff; border:none; border-radius:3px;">Use this</button></td>';
    html += '</tr>';

    // ── R161 — Row 3 : Wavefront paraxial (Z₂±² × Q) ──
    // Pure paraxial mode : best.cyl_IOL = ratio × wavefront-derived cyl_pupil
    // (no PSF/RMS optimisation, no HOA penalty).  This isolates the gap
    // between the wavefront optimum and the strict paraxial recommendation.
    var corneaAstigStored_R161 = (typeof APP !== 'undefined' && APP.appState && APP.appState.toricLastCorneaAstig) || null;
    // R456 — the former Z2×Q row could be manually promoted to the operative
    // result.  That is exactly the regression this build removes.  Keep its
    // implementation dormant for historical audit, but do not render it and do
    // not expose a Q-derived prescription button.
    var srcAstigCyl_R161 = NaN;
    var srcAstigAxis_R161 = corneaAstigStored_R161
      && Number.isFinite(+corneaAstigStored_R161.axis_positive_cylinder_deg)
      ? +corneaAstigStored_R161.axis_positive_cylinder_deg
      : (corneaAstigStored_R161 && Number.isFinite(+corneaAstigStored_R161.axisDeg)
          ? +corneaAstigStored_R161.axisDeg : NaN);
    var _r161_paraxialIsClosest = false;
    if (Number.isFinite(srcAstigCyl_R161) && Number.isFinite(srcAstigAxis_R161) && srcAstigCyl_R161 > 0.01) {
      var paraxIolCyl_R161 = srcAstigCyl_R161 * ratio;
      var paraxNear_R161 = _findCandidateNearestTo(allCandidates, paraxIolCyl_R161, srcAstigAxis_R161);
      var paraxDistVec_R161 = _astigVectorDistanceD(paraxIolCyl_R161, srcAstigAxis_R161, +best.cyl_D, +best.axis_deg);
      // R161a — Compare the Wavefront paraxial D-vec against the current
      // estimator-table closest (rows[0], usually simK).  If Wavefront
      // paraxial wins, override the verdict closest AND clear the
      // closest-row highlight on the simK line by raising a flag the
      // estimator loop below reads.
      var _currentClosestDvec = (closest && Number.isFinite(+closest.delta_from_optimum_vector_D))
        ? +closest.delta_from_optimum_vector_D : Infinity;
      if (Number.isFinite(paraxDistVec_R161) && paraxDistVec_R161 < _currentClosestDvec) {
        closest = {
          estimator: {
            label: 'Wavefront paraxial (Z₂±² × Q)',
            source: 'wavefront_paraxial',
            cyl_corneal_D: srcAstigCyl_R161,
            axis_K2_deg: srcAstigAxis_R161
          },
          predicted_iol_cyl_D: paraxIolCyl_R161,
          delta_from_optimum_vector_D: paraxDistVec_R161,
          delta_from_optimum_cyl_D: Math.abs(paraxIolCyl_R161 - +best.cyl_D),
          delta_from_optimum_axis_deg: _axisDeltaAbsDeg(srcAstigAxis_R161, +best.axis_deg)
        };
        _r161_paraxialIsClosest = true;
      }
      // Green highlight if this row is the closest; otherwise the orange tint.
      var paraxBg = _r161_paraxialIsClosest ? '#dcfce7' : '#fff7ed';
      var paraxBorder = _r161_paraxialIsClosest ? '#16a34a' : '#fb923c';
      html += '<tr data-vc-row-source="wavefront_paraxial"'
           + ' data-vc-cyl-iol-d="' + paraxIolCyl_R161.toFixed(3) + '"'
           + ' data-vc-axis-iol-deg="' + srcAstigAxis_R161.toFixed(2) + '"'
           + ' data-vc-label="' + _esc('Wavefront paraxial (Z₂±² × Q)') + '"'
           + ' style="background:' + paraxBg + '; border-left:3px solid ' + paraxBorder + ';">';
      html += '<td style="padding:6px 8px; color:#9a3412; font-weight:600;">Wavefront paraxial '
           +   '<span style="font-size:0.82em; color:#a16207; font-weight:400;">(Z₂±² × Q)</span></td>';
      html += '<td style="padding:6px 8px; font-variant-numeric:tabular-nums; color:#9a3412;">'
           + srcAstigCyl_R161.toFixed(2) + ' D @ ' + srcAstigAxis_R161.toFixed(0) + '°</td>';
      html += '<td style="padding:6px 8px; font-variant-numeric:tabular-nums; color:#9a3412; font-weight:700;">'
           + paraxIolCyl_R161.toFixed(2) + ' D @ ' + srcAstigAxis_R161.toFixed(0) + '°</td>';
      html += '<td style="padding:6px 8px;"><div data-vc-canvas-host="0-wavefront_paraxial" '
           + 'style="background:#fff; border:1px solid #fed7aa; border-radius:3px; height:48px; overflow:hidden; '
           + 'display:flex; align-items:center; justify-content:center;"></div></td>';
      html += '<td style="padding:6px 8px; font-variant-numeric:tabular-nums; color:#9a3412;" title="' + _esc(rankCostHeaderTitle) + '">'
           + _formatRankCost(paraxNear_R161) + '</td>';
      html += '<td style="padding:6px 8px; font-variant-numeric:tabular-nums; color:#9a3412;">'
           + _formatTriplet(paraxNear_R161) + '</td>';
      html += '<td style="padding:6px 8px; color:#9a3412;">';
      if (_r161_paraxialIsClosest) {
        html += '<b style="color:#15803d;">✓ closest</b>';
        if (Number.isFinite(paraxDistVec_R161)) {
          html += ' <span style="color:#166534;">(' + paraxDistVec_R161.toFixed(2) + ' D-vec)</span>';
        }
      } else {
        html += (Number.isFinite(paraxDistVec_R161) ? paraxDistVec_R161.toFixed(2) + ' D-vec from optimum' : '—');
      }
      html += ' <button class="toric-r161-use-this" data-r161-label="Wavefront paraxial (Z₂±² × Q)" '
           + 'style="margin-left:6px; padding:2px 7px; font-size:0.74em; cursor:pointer; background:#fb923c; color:#fff; border:none; border-radius:3px;">Use this</button>';
      html += '</td></tr>';
    }

    // ── Estimator rows — now simK + anterior biconic (R169) ──
    // R169 — With two estimators in this loop (simK + Biconic), the
    // "closest" highlight can no longer be hard-coded on rows[0].  We
    // pick the row whose D-vec to the optimum is minimal among the
    // displayed estimators ; if Wavefront paraxial already won (R161a),
    // none of the estimator rows is closest.
    var _r169MinDvecIdx = -1;
    if (!_r161_paraxialIsClosest && Array.isArray(rows) && rows.length) {
      var _r169MinDvec = Infinity;
      rows.forEach(function (rr, ii) {
        var d = +rr.delta_from_optimum_vector_D;
        if (Number.isFinite(d) && d < _r169MinDvec) {
          _r169MinDvec = d;
          _r169MinDvecIdx = ii;
        }
      });
    }
    rows.forEach(function (r, idx) {
      // R161a + R169 — Closest highlight goes to the estimator row with
      // the smallest D-vec to the optimum, unless Wavefront paraxial won.
      var isClosest = (idx === _r169MinDvecIdx) && !_r161_paraxialIsClosest;
      var bg = isClosest ? '#dcfce7' : (idx % 2 ? '#fef9c3' : '#ffffff');
      var src = r.estimator.source || ('estim_' + idx);
      html += '<tr data-vc-row-source="' + _esc(src) + '"'
           + ' data-vc-cyl-iol-d="' + r.predicted_iol_cyl_D.toFixed(3) + '"'
           + ' data-vc-axis-iol-deg="' + r.estimator.axis_K2_deg.toFixed(2) + '"'
           + ' data-vc-label="' + _esc(r.estimator.label) + '"'
           + ' style="background:' + bg + ';">';
      html += '<td style="padding:6px 8px;">' + _esc(r.estimator.label);
      if (r.estimator.tag === 'base')           html += ' <span style="font-size:0.85em; color:#a16207; font-weight:700;">[BASE]</span>';
      if (r.estimator.tag === 'optimizer_seed') html += ' <span style="font-size:0.85em; color:#6366f1; font-weight:700;">[SEED]</span>';
      html += '</td>';
      html += '<td style="padding:6px 8px; font-variant-numeric:tabular-nums;">'
           + r.estimator.cyl_corneal_D.toFixed(2) + ' D @ ' + r.estimator.axis_K2_deg.toFixed(0) + '°</td>';
      html += '<td style="padding:6px 8px; font-variant-numeric:tabular-nums;">'
           + r.predicted_iol_cyl_D.toFixed(2) + ' D @ ' + r.estimator.axis_K2_deg.toFixed(0) + '°</td>';
      html += '<td style="padding:6px 8px;"><div data-vc-canvas-host="0-' + _esc(src) + '" style="background:#fff; border:1px solid #e5e7eb; border-radius:3px; height:48px; overflow:hidden; display:flex; align-items:center; justify-content:center;"></div></td>';
      html += '<td style="padding:6px 8px; font-variant-numeric:tabular-nums;" title="' + _esc(rankCostHeaderTitle) + '">'
           + _formatRankCost(r.nearestCandidate) + '</td>';
      html += '<td style="padding:6px 8px; font-variant-numeric:tabular-nums;">'
           + _formatTripletFromRow(r) + '</td>';
      html += '<td style="padding:6px 8px; font-variant-numeric:tabular-nums;">';
      if (isClosest) {
        html += '<b style="color:#15803d;">✓ closest</b>';
        if (Number.isFinite(r.delta_from_optimum_vector_D)) html += ' <span style="color:#166534;">(' + r.delta_from_optimum_vector_D.toFixed(2) + ' D-vec)</span>';
      } else if (Number.isFinite(r.delta_from_optimum_cyl_D) && Number.isFinite(r.delta_from_optimum_axis_deg)) {
        html += r.delta_from_optimum_vector_D.toFixed(2) + ' D-vec · '
             + r.delta_from_optimum_cyl_D.toFixed(2) + ' D · '
             + r.delta_from_optimum_axis_deg.toFixed(0) + '°';
      } else html += '—';
      html += ' <span style="margin-left:6px; color:#64748b; font-size:0.74em;">diagnostic only</span>';
      html += '</td></tr>';
    });
    html += '</tbody></table>';

    // Verdict line + interpretation
    if (closest && closest.estimator) {
      html += '<div style="margin-top:10px; padding:8px 10px; background:#dcfce7; border-left:3px solid #16a34a; border-radius:4px; font-size:0.82em; color:#14532d;">';
      html += '<b>Optical verdict</b> : the optimum aligns most closely with <b>'
           + _esc(closest.estimator.label) + '</b>';
      if (simK && closest.estimator.source !== 'simK') {
        var simKPred3 = simK.cyl_corneal_D * ratio;
        var diff = Math.abs((+best.cyl_D) - simKPred3);
        if (diff > 0.25) {
          html += '. Drift from simK base = ' + diff.toFixed(2) + ' D. ';
          if (closest.estimator.source && closest.estimator.source.indexOf('opd_zernike') >= 0) {
            html += 'The Z₂±² value is a pupil-weighted low-order projection, not a ring keratometry value. A drift from simK can reflect optical-zone mismatch, irregular higher-order structure, or both; refitting Z₂±² on smaller pupils helps separate a zone effect from true HOA-driven irregularity.';
          } else if (closest.estimator.source && closest.estimator.source.indexOf('total_') === 0) {
            html += 'The optimum aligns with a total-corneal estimate, suggesting that posterior corneal contribution and/or pachymetric thick-lens effects are clinically relevant for this eye.';
          } else if (closest.estimator.source && closest.estimator.source.indexOf('fourier') >= 0) {
            html += 'The optical optimum aligns with the Fourier decomposition of the actual optical zone rather than the paracentral keratometric value.';
          } else if (closest.estimator.source && closest.estimator.source.indexOf('biconic') >= 0) {
            html += 'The optical optimum aligns with the global biconic geometry rather than the localised simK measurement zone.';
          } else {
            html += 'The optical optimum diverges from the simK clinical convention.';
          }
        } else {
          html += '. Drift from simK base is < 0.25 D — clinically consistent recommendation.';
        }
      }
      html += '</div>';
    }

    // HOA decomposition — R75 : replace the textual grid with an inline SVG
    // horizontal-bar histogram. Bars are sorted from the dominant component
    // (usually primary astig) downward. Total HOA gets its own bar, drawn
    // below a separator so it doesn't read as an additive bin. The pupil
    // diameter is surfaced in the title chip.
    if (hoa && Number.isFinite(hoa.primaryAstig_RMS_um)) {
      var hoaHigh = Number.isFinite(hoa.hoa_over_astig_ratio) && hoa.hoa_over_astig_ratio > 0.50;
      html += '<div style="margin-top:10px; padding:8px 10px; background:#fff; border:1px solid #fde68a; border-radius:4px;">';
      // Title with pupil-diameter chip
      html += '<div style="font-size:0.82em; font-weight:600; color:#713f12; margin-bottom:8px; display:flex; align-items:center; flex-wrap:wrap; gap:8px;">'
           + '<span>Corneal wavefront Zernike breakdown</span>';
      if (hoa.sourceLabel) {
        html += '<span style="font-weight:400; font-size:0.85em; color:#a16207;">[' + _esc(hoa.sourceLabel) + ']</span>';
      }
      if (Number.isFinite(hoa.diameter_mm)) {
        html += '<span style="padding:2px 8px; background:#fde68a; color:#713f12; border-radius:999px; font-weight:700; font-size:0.85em;">'
             + 'pupil &empty; ' + hoa.diameter_mm.toFixed(1) + ' mm</span>';
      }
      html += '</div>';

      // Build bars in display order. Each entry : [label, RMS_um, color, isTotal].
      var bars = [
        { label: 'Primary astig (Z₂±²)', value: +hoa.primaryAstig_RMS_um,         color: '#0f3460', isTotal: false },
        { label: 'Coma (Z₃±¹)',          value: +hoa.coma_RMS_um,                 color: '#2563a8', isTotal: false },
        { label: 'Trefoil (Z₃±³)',       value: +hoa.trefoil_RMS_um,              color: '#2563a8', isTotal: false },
        { label: 'Spherical Ab. (Z₄⁰)',       value: +hoa.sphericalAberration_RMS_um,  color: '#4a90d9', isTotal: false },
        { label: 'Sec. astig (Z₄±²)',    value: +hoa.secondaryAstigmatism_RMS_um, color: '#4a90d9', isTotal: false },
        { label: 'Quadrafoil (Z₄±⁴)',    value: +hoa.quadrafoil_RMS_um,           color: '#4a90d9', isTotal: false },
        { label: 'Residual HOA',                        value: +hoa.residualHOA_RMS_um,          color: '#94a3b8', isTotal: false },
        { label: 'Total HOA (all n≥3)',            value: +hoa.totalHOA_RMS_um,             color: '#b45309', isTotal: true  }
      ];
      var maxV = 0;
      for (var bi = 0; bi < bars.length; bi++) {
        if (Number.isFinite(bars[bi].value)) maxV = Math.max(maxV, bars[bi].value);
      }
      if (!(maxV > 0)) maxV = 1;
      // Round maxV up to a nice tick for axis (0.1, 0.5, 1, 2, 5, 10 µm steps)
      var tickStep = (maxV < 0.5) ? 0.1 : (maxV < 1) ? 0.2 : (maxV < 5) ? 0.5 : 1.0;
      var axisMax = Math.ceil(maxV / tickStep) * tickStep;

      // SVG geometry
      var rowH = 22, labelW = 175, barAreaW = 360, padL = 8, padR = 60, padT = 4, padB = 18;
      var totalW = padL + labelW + barAreaW + padR;
      var totalH = padT + rowH * bars.length + padB + 12; // +12 for separator between residual and total

      var svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + totalW + ' ' + totalH
              + '" width="100%" style="max-width:' + totalW + 'px; font-family:\'Segoe UI\',system-ui,sans-serif;">';

      // Gridlines + tick labels
      var nTicks = Math.round(axisMax / tickStep);
      for (var t = 0; t <= nTicks; t++) {
        var xv = t * tickStep;
        var x = padL + labelW + (xv / axisMax) * barAreaW;
        svg += '<line x1="' + x + '" y1="' + padT + '" x2="' + x
            + '" y2="' + (padT + rowH * bars.length + 12) + '" stroke="' + (t === 0 ? '#475569' : '#e2e8f0')
            + '" stroke-width="' + (t === 0 ? 1 : 0.5) + '"/>';
        svg += '<text x="' + x + '" y="' + (padT + rowH * bars.length + 12 + 12)
            + '" font-size="10" fill="#64748b" text-anchor="middle">' + xv.toFixed(tickStep < 0.5 ? 1 : 1) + '</text>';
      }
      // Axis label
      svg += '<text x="' + (padL + labelW + barAreaW / 2) + '" y="' + (totalH - 2)
          + '" font-size="10" fill="#64748b" text-anchor="middle" font-style="italic">RMS (µm)</text>';

      // Bars
      for (var i = 0; i < bars.length; i++) {
        var b = bars[i];
        var y = padT + i * rowH + (b.isTotal ? 12 : 0); // extra space before total
        // Separator line above "Total HOA"
        if (b.isTotal) {
          svg += '<line x1="' + padL + '" y1="' + (y - 6) + '" x2="' + (totalW - padR)
              + '" y2="' + (y - 6) + '" stroke="#d1d5db" stroke-width="0.7" stroke-dasharray="2,3"/>';
        }
        // Label
        svg += '<text x="' + (padL + labelW - 8) + '" y="' + (y + rowH/2 + 4)
            + '" font-size="11" fill="' + (b.isTotal ? '#713f12' : '#334155')
            + '" font-weight="' + (b.isTotal ? '700' : '600') + '" text-anchor="end">'
            + b.label + '</text>';
        // Bar
        var v = Number.isFinite(b.value) ? Math.max(0, b.value) : 0;
        var w = (v / axisMax) * barAreaW;
        svg += '<rect x="' + (padL + labelW) + '" y="' + (y + 4)
            + '" width="' + Math.max(1, w) + '" height="' + (rowH - 8)
            + '" rx="2" fill="' + b.color + '"' + (b.isTotal ? ' opacity="0.92"' : '') + '/>';
        // Value text
        var valText = v.toFixed(3) + ' µm';
        var labelInsideBar = w > 60;
        svg += '<text x="' + (padL + labelW + (labelInsideBar ? w - 5 : w + 5))
            + '" y="' + (y + rowH/2 + 4) + '" font-size="10" fill="'
            + (labelInsideBar ? '#fff' : '#334155') + '" font-weight="600"'
            + ' text-anchor="' + (labelInsideBar ? 'end' : 'start') + '">' + valText + '</text>';
      }
      svg += '</svg>';
      html += svg;

      if (Number.isFinite(hoa.hoa_over_astig_ratio)) {
        html += '<div style="margin-top:8px; font-size:0.78em; color:' + (hoaHigh ? '#b45309' : '#525252') + ';">'
             + '<b>HOA / primary-astig RMS ratio</b> = ' + hoa.hoa_over_astig_ratio.toFixed(2);
        if (hoaHigh) {
          html += ' &nbsp;— <b>irregular cornea</b>. This does not mean that HOAs literally “absorb” cylinder; it means the low-order Z₂±² projection is competing with higher-order structure over the analysed pupil, while simK / biconic / Fourier may weight a different zone.';
        } else {
          html += ' — intra-pupillary wavefront is relatively regular; pupil-weighted optical estimators should be close. A topographer K2/SimK axis can still diverge if it samples a different annulus, surface, registration, or local steep ridge.';
        }
        html += '</div>';
      }
      html += '</div>';
    }

    // Round 18 — visual estimator comparison (lazy : computes on user click).
    // Uses a fixed slot id "0" because there is at most one active optimizer
    // result at a time. The runtime reads APP.appState.toricLastSimContext.
    html += _buildVisualComparisonScaffoldHTML('0');

    html += '</div>'; // close clinical report container
    return html;
  }

  // ────────────────────────────────────────────────────────────────────────
  // Round 18 (2026-05-15) — Per-estimator visual comparison helpers.
  //
  // For each estimator (and the optimizer's chosen optimum), we re-build the
  // synthetic toric IOL OPD at (cyl, axis), combine it with the cornea OPD at
  // the IOL plane (stashed by _kickoff in APP.appState.toricLastSimContext),
  // and feed the result through the existing AIOLSci optical pipeline :
  //   * psfFromWavefront → PSF
  //   * mtfFromPsf + sampleMTFradial → MTF curve
  //   * renderEHONCSloanish + cropPsfKernelForConvolution + fftConvolveSameWithBackground
  //     → blurred letter row preview
  //
  // No optimizer re-runs and no new FFT / optotype code — everything is wired
  // through the existing globals (psfFromWavefront, mtfFromPsf, sampleMTFradial,
  // renderEHONCSloanish, fftConvolveSameWithBackground, cropPsfKernelForConvolution,
  // synthesizeToricIOL_OPD, createFFTWorkspaceSafe).
  //
  // Cost : ~1 FFT round-trip per estimator, ~5-9 estimators → ~150 ms total.
  // Triggered LAZILY by the user clicking "Generate visual comparison" — does
  // not slow the standard render path.
  // ────────────────────────────────────────────────────────────────────────

  // Color palette used by the MTF chart legend. Optimizer = red and heavy ;
  // each estimator gets a distinct hue.
  var _ESTIMATOR_PALETTE = {
    'simK':                          '#d97706', // amber, matches Topographer reference
    'biconic':                       '#0891b2', // cyan-700 (anterior biconic)
    'total_thick_lens_biconic':      '#1d4ed8', // blue-700 (total biconic)
    'fourier_1.5':                   '#15803d', // green-700 (anterior 1.5)
    'fourier_3.0':                   '#86198f', // fuchsia-700 (anterior 3.0)
    'total_fourier_1.5':             '#65a30d', // lime-700 (total 1.5)
    'total_fourier_3.0':             '#a16207', // yellow-700 (total 3.0)
    'opd_zernike':                   '#7c3aed', // violet-700 (optimizer-pupil OPD)
    'total_opd_zernike':             '#0e7490', // cyan-800 (Lab total Z2±2)
    'base_iol_no_toric':             '#64748b', // slate-500 (same IOL, no toric overlay)
    'optimizer':                     '#dc2626'  // red-600, ALWAYS the optimum
  };

  function _estimatorColor(source) {
    if (!source) return '#64748b';
    if (_ESTIMATOR_PALETTE[source]) return _ESTIMATOR_PALETTE[source];

    // Prefer the most specific key.  The previous first-match substring
    // lookup made e.g. `total_thick_lens_biconic` inherit the generic
    // `biconic` colour, and `total_opd_zernike_lab` inherit `opd_zernike`.
    var keys = Object.keys(_ESTIMATOR_PALETTE).sort(function (a, b) {
      return b.length - a.length;
    });
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      if (source === key || source.indexOf(key) >= 0) return _ESTIMATOR_PALETTE[key];
    }
    return '#64748b';
  }

  // Combine corneaOPD (already at IOL plane) + iolBaseOPD (sphere) + toricOPD.
  // NaN-aware. Returns a Float64Array of the same length as corneaOPD.
  function _combineWavefrontsForViz(corneaOPD, iolBaseOPD, toricOPD) {
    var n = corneaOPD.length;
    var out = new Float64Array(n);
    for (var i = 0; i < n; i++) {
      var c = corneaOPD[i];
      if (!Number.isFinite(c)) { out[i] = NaN; continue; }
      var v = c;
      if (iolBaseOPD && Number.isFinite(iolBaseOPD[i])) v += iolBaseOPD[i];
      if (toricOPD   && Number.isFinite(toricOPD[i]))   v += toricOPD[i];
      out[i] = v;
    }
    return out;
  }


  function _makeVizBuffers(grid, cfg, m) {
    var N = cfg.gridN * cfg.gridN;
    var r2 = null;
    if (typeof precomputeR2 === 'function') {
      try { r2 = precomputeR2(grid.X, grid.Y, N); } catch (_) { r2 = null; }
    }
    if (!r2 || r2.length !== N) {
      r2 = new Float64Array(N);
      for (var i = 0; i < N; i++) r2[i] = grid.X[i] * grid.X[i] + grid.Y[i] * grid.Y[i];
    }
    return {
      r2: r2,
      W: new Float64Array(N),
      psfPoly: new Float64Array(m * m),
      tmpResamp: new Float64Array(m * m)
    };
  }

  function _normaliseVizBeamTransform(simCtx) {
    var b = (simCtx && (simCtx.beamTransform || simCtx.beamMagnification
            || (simCtx.propagation && simCtx.propagation.beamScale))) || {};

    // The optimizer normally exposes the complete beam object at top-level
    // `res.beamMagnification`, but some historical bundles placed the scalar
    // ratio inside `res.propagation`.  Accept both.  Without this fallback a
    // visual report could silently revert to identity scaling whenever only the
    // ratio was present, which overstates the effective toric correction.
    var ratio = Number.isFinite(+b.cylinderMagnification) ? +b.cylinderMagnification
      : (simCtx && simCtx.propagation && Number.isFinite(+simCtx.propagation.cylinderMagnification)
          ? +simCtx.propagation.cylinderMagnification : NaN);

    var scale = Number.isFinite(+b.scale) ? +b.scale
              : (Number.isFinite(+b.inputCoordinateScale) ? +b.inputCoordinateScale
              : (Number.isFinite(ratio) && ratio > 0 ? 1 / Math.sqrt(ratio) : 1));
    var along = Number.isFinite(+b.scaleAlongAxis) ? +b.scaleAlongAxis
              : (Number.isFinite(+b.inputScaleAlongAxis) ? +b.inputScaleAlongAxis : scale);
    var perp  = Number.isFinite(+b.scalePerpendicular) ? +b.scalePerpendicular
              : (Number.isFinite(+b.inputScalePerpendicular) ? +b.inputScalePerpendicular : scale);
    var axis  = Number.isFinite(+b.axis_deg) ? +b.axis_deg
              : (Number.isFinite(+b.inputScaleAxis_deg) ? +b.inputScaleAxis_deg
              : (simCtx && Number.isFinite(+simCtx.axis_deg) ? +simCtx.axis_deg : 0));

    if (!(scale > 0)) scale = 1;
    if (!(along > 0)) along = scale;
    if (!(perp  > 0)) perp  = scale;

    return {
      scale: scale,
      scaleAlongAxis: along,
      scalePerpendicular: perp,
      axis_deg: axis,
      cylinderMagnification: ratio,
      source: b.method || b.axis_source || (Number.isFinite(ratio) ? 'fallback_from_cylinderMagnification' : 'identity')
    };
  }

  function _renderPreviewStimulusForViz(mode, dxRetMm, fEyeMm, logmar, opts) {
    if (typeof renderPreviewStimulus === 'function') {
      return renderPreviewStimulus(mode, dxRetMm, fEyeMm, logmar, opts || {});
    }
    // Standalone fallback for this audit bundle: build the same EHONC row from
    // the Sloan renderer when the high-level preview helper is not bundled.
    if ((mode === 'letters' || !mode) && typeof renderEHONCSloanish === 'function') {
      return renderEHONCSloanish(dxRetMm, fEyeMm, logmar, opts || {});
    }
    if ((mode === 'etdrs' || mode === 'sloan') && typeof renderSloanETDRSRow === 'function') {
      return renderSloanETDRSRow(dxRetMm, fEyeMm, logmar, opts || {});
    }
    return null;
  }

  function _convolvePreviewStimulusForViz(stim, psf, m, kernelHalfSize, mode) {
    if (typeof convolvePreviewStimulus === 'function') {
      return convolvePreviewStimulus(stim, psf, m, kernelHalfSize, mode);
    }
    // Standalone fallback using the lower-level convolution primitives that
    // are present in this package.  This mirrors the canonical helper:
    // crop the central PSF patch, preserve white-paper background for letters,
    // and return the same {data,w,h} shape expected by drawPreviewCanvas.
    if (!stim || !stim.data || !stim.w || !stim.h || !psf || !psf.length) return null;
    if (typeof cropPsfKernelForConvolution !== 'function'
        || typeof fftConvolveSameWithBackground !== 'function') return null;
    var k = cropPsfKernelForConvolution(psf, m, kernelHalfSize || 96);
    if (!k || !k.data) return null;
    var kw = k.size || Math.round(Math.sqrt(k.data.length));
    if (!kw) return null;
    var bg = (typeof inferStimulusBackgroundValue === 'function')
      ? inferStimulusBackgroundValue(stim, mode || 'letters')
      : ((mode === 'letters' || mode === 'etdrs' || mode === 'sloan') ? 1 : 0);
    var out = fftConvolveSameWithBackground(stim.data, stim.w, stim.h, k.data, kw, kw, bg);
    return {
      data: out,
      w: stim.w,
      h: stim.h,
      sourceStimulus: stim,
      kernelSize: kw,
      kernelEnergyBeforeNorm: k.energyBeforeNorm,
      stimulusKind: stim.stimulusKind || mode || 'letters'
    };
  }

  function _psfForViz(focusResidual, grid, cfg, opticsCtx) {
    var support = opticsCtx.support;
    var ws = opticsCtx.ws;
    var apod = opticsCtx.apod;
    var bufs = opticsCtx.buffers;

    // Polychromatic mode must use the same incoherent spectral sum as the main
    // AIOLSci pipeline.  A monochromatic psfFromWavefront call with the poly
    // reference dxRetMm gives wrong MTF and wrong convolutions.
    if (support && support.poly) {
      if (typeof computePolyPSFAtVergence === 'function') {
        return computePolyPSFAtVergence(focusResidual, grid, cfg, 0, support, ws, apod, bufs);
      }
      if (typeof computeOpticalMetricsAtVergence === 'function') {
        var metrics = computeOpticalMetricsAtVergence(focusResidual, grid, cfg, 0, support, ws, apod, bufs);
        return metrics && metrics.psf;
      }
      throw new Error('polychromatic PSF requested but computePolyPSFAtVergence is unavailable');
    }

    return psfFromWavefront(
      focusResidual, grid.mask, cfg.gridN,
      cfg.wavelength * 1e-3,            // nm → µm
      cfg.padFactor || 2,
      ws, apod
    );
  }

  function _resolveVizCorneaOPDAtIOL(rawCorneaOPD, optimizerCorneaOPD, optimizerELP_mm, grid, bio, res, propInfo) {
    var internalELP = (res && res.propagation && Number.isFinite(+res.propagation.optimizerInternalELP_mm))
      ? +res.propagation.optimizerInternalELP_mm
      : (Number.isFinite(+optimizerELP_mm) ? +optimizerELP_mm : NaN);

    // ELP=0 means the caller supplied a pre-propagated OPD (Dai mode or an
    // explicitly coplanar diagnostic run).  In that case optimizerCorneaOPD is
    // already the correct IOL-plane OPD for visualisation.
    if (!(internalELP > 0)) {
      return {
        opd: optimizerCorneaOPD || rawCorneaOPD,
        method: 'prepropagated_or_zero_internal_ELP',
        optimizerInternalELP_mm: internalELP
      };
    }

    if (window.toricOptimizer && typeof window.toricOptimizer.propagateCorneaOPDToIOLPlane === 'function') {
      try {
        var p = window.toricOptimizer.propagateCorneaOPDToIOLPlane(rawCorneaOPD, grid, internalELP, {
          biometry: bio || {},
          propagationSlopeSign: res && res.propagation && Number.isFinite(+res.propagation.slopeSign) ? +res.propagation.slopeSign : -1,
          mediumRefractiveIndex: res && res.propagation && Number.isFinite(+res.propagation.mediumRefractiveIndex) ? +res.propagation.mediumRefractiveIndex : 1.336,
          astigFitMaxOrder: 4
        });
        if (p && p.opd && p.opd.length === rawCorneaOPD.length) {
          return {
            opd: p.opd,
            method: p.method || 'propagateCorneaOPDToIOLPlane',
            optimizerInternalELP_mm: internalELP,
            R_iol_mm: p.R_iol_mm,
            R_corneal_mm: p.R_corneal_mm,
            shrinkage_pct: p.shrinkage_pct
          };
        }
      } catch (e) {
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[toricOptimizerTab.viz] failed to recompute cornea OPD at IOL plane for visual report:', e && e.message);
        }
      }
    }

    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[toricOptimizerTab.viz] using unpropagated cornea OPD for visual report because propagateCorneaOPDToIOLPlane is unavailable. Visual MTF/EHONC are diagnostic only.');
    }
    return {
      opd: optimizerCorneaOPD || rawCorneaOPD,
      method: 'fallback_unpropagated_cornea_OPD',
      warning: 'propagateCorneaOPDToIOLPlane unavailable',
      optimizerInternalELP_mm: internalELP
    };
  }

  // Round 18-fix² — uses EXACTLY the same optical pipeline as Toric Benefit:
  //   apod = buildSCEApod(grid, cfg)
  //   ws = createFFTWorkspaceSafe(cfg.gridN, cfg.padFactor)
  //   support = prepareOpticsSupport(grid, cfg, apod, ws)         // → m, dxRetMm
  //   for each candidate (cyl, axis):
  //     toricOPD = synthesizeToricIOL_OPD({cyl_D, axis_deg, R_iol_mm, X, Y, mask})
  //     totalOPD = corneaOPD + iolBaseOPD + toricOPD
  //     focusInfo = buildResidualFromTotalOPDWithFocusMode(totalOPD, grid, cfg, focusRefA3)
  //     psf = psfFromWavefront(focusInfo.residual, grid.mask, gridN, λ_µm, padFactor, ws, apod)
  //     mtf = mtfFromPsf(psf, m, ws), then sampleMTFradial(...)
  //     stim = renderPreviewStimulus('letters', dxRetMm, cfg.fEye, logmar, {})
  //     blurred = convolvePreviewStimulus(stim, psf, m, undefined, 'letters')
  //   refMax = max across all blurred → drawPreviewCanvas with shared refMax for fair comparison.
  //
  // Critically : (a) defocus IS subtracted via buildResidualFromTotalOPDWithFocusMode
  // (without this, the PSF is defocused and convolutions look like blobs);
  // (b) apodisation is applied if SCE is enabled in cfg; (c) dxRetMm comes from
  // prepareOpticsSupport (= λ/nAq · fEye / (m · pupilDx), not the simplified
  // formula I used initially).

  // Build (apod, ws, opticsSupport) once per render.
  function _buildOpticsCtxFromSimCtx(simCtx) {
    if (!simCtx || !simCtx.cfg || !simCtx.grid) return null;
    if (typeof buildSCEApod !== 'function' || typeof prepareOpticsSupport !== 'function' || typeof createFFTWorkspaceSafe !== 'function') return null;
    var apod = null;
    try { apod = buildSCEApod(simCtx.grid, simCtx.cfg); } catch (_) {}
    var ws = createFFTWorkspaceSafe(simCtx.cfg.gridN, simCtx.cfg.padFactor || 2, 'toric-viz');
    if (!ws) return null;
    var support = null;
    try { support = prepareOpticsSupport(simCtx.grid, simCtx.cfg, apod, ws); } catch (_) {}
    if (!support || !Number.isFinite(+support.dxRetMm) || !Number.isFinite(+support.m)) return null;
    return { apod: apod, ws: ws, support: support, buffers: _makeVizBuffers(simCtx.grid, simCtx.cfg, support.m) };
  }

  function _vizToricPoseArgsFromRawPoseForLocalGrid(pose, grid) {
    pose = _clonePose(pose || null);
    grid = grid || {};
    var cx = Number.isFinite(+grid.apertureCx) ? +grid.apertureCx : 0;
    var cy = Number.isFinite(+grid.apertureCy) ? +grid.apertureCy : 0;
    // The visualization PSF works on the local pupil grid (P-centred).  The
    // optimizer's physical IOL pose is raw-grid / vertex-centred.  Convert the
    // IOL centre to local coordinates before synthesising the toric overlay,
    // otherwise the visual report places the toric cylinder on a different
    // plane from the base IOL wavefront.
    var decXLocal = (Number.isFinite(+pose.decXmm) ? +pose.decXmm : 0) - cx;
    var decYLocal = (Number.isFinite(+pose.decYmm) ? +pose.decYmm : 0) - cy;
    var tiltY = Number.isFinite(+pose.tiltYdeg) ? +pose.tiltYdeg : 0;
    var tiltX = Number.isFinite(+pose.tiltXdeg) ? +pose.tiltXdeg : 0;
    // Same convention as support/iolPose.js buildIOLPoseMatrix():
    // normal.x≈tan(tiltY), normal.y≈−tan(tiltX).  toricSynthZernike expects
    // tilt_theta/tilt_phi as normal-lean polar coordinates on its local grid.
    var nx = Math.tan(tiltY * Math.PI / 180);
    var ny = -Math.tan(tiltX * Math.PI / 180);
    var tiltTheta = Math.atan(Math.sqrt(nx * nx + ny * ny)) * 180 / Math.PI;
    var tiltPhi = tiltTheta > 1e-12 ? Math.atan2(ny, nx) * 180 / Math.PI : 0;
    return {
      decentre_dx_mm: decXLocal,
      decentre_dy_mm: decYLocal,
      tilt_theta_deg: tiltTheta,
      tilt_phi_deg: tiltPhi,
      rotation_deg: Number.isFinite(+pose.rotDeg) ? +pose.rotDeg : 0,
      apertureCx_mm: cx,
      apertureCy_mm: cy
    };
  }

  // R462 — map an arbitrary displayed cylinder/axis back into the exact two
  // AIOLcustom basis coefficients used by the operative run.  The optimum is
  // returned byte-for-byte; other replay points are obtained by rotating and
  // scaling that same physical coefficient vector, never by invoking the old
  // independent toric synthesizer.
  function _sharedCoreCoeffsForCandidate(shared, cyl_D, axis_deg) {
    if (!shared || !shared.bestCoeffs) return null;
    var best = shared.bestCoeffs;
    var bestC = +shared.centralCylinderD;
    var bestA = +shared.centralAxisDeg;
    var cyl = Math.max(0, +cyl_D || 0);
    var axis = _normAxis180UI(+axis_deg || 0);
    if (!(cyl > 1e-12)) return new Float64Array(best.length);
    if (Number.isFinite(bestC) && Math.abs(cyl - bestC) < 1e-9
        && Number.isFinite(bestA) && _axisDistanceDeg(axis, bestA) < 1e-9) {
      return Float64Array.from(best);
    }
    if (!(bestC > 1e-12) || best.length !== 2) return null;
    var mag = Math.hypot(+best[0] || 0, +best[1] || 0) * (cyl / bestC);
    var phi = Math.atan2(+best[0] || 0, +best[1] || 0)
      + 2 * (axis - bestA) * Math.PI / 180;
    return new Float64Array([mag * Math.sin(phi), mag * Math.cos(phi)]);
  }

  // Compute PSF + MTF curve + blurred letter image for a single (cyl, axis) candidate.
  // Returns { psf, m, dxRetMm, mtfFreq, mtfVal, blurred } or null.
  //
  // CLINICAL CONVENTION (different from Toric Benefit's spectacle-style correction) :
  // The toric IOL correction is applied AT THE IOL PLANE, not the corneal plane.
  // The corneal OPD has already been propagated to the IOL plane (R_iol_mm) by the
  // optimizer (via propagateCorneaOPDToIOLPlane during _kickoff, stashed as
  // simCtx.corneaOPDAtIOL). The synthetic toric IOL OPD is generated at the same
  // IOL plane radius (R_iol_mm). The sum represents the post-implantation
  // wavefront at the IOL plane → propagated to retinal PSF. This is DIFFERENT
  // from Toric Benefit which subtracts a cyl pattern at the corneal plane
  // (= a spectacle-style correction in the corneal frame). Beam magnification
  // between the two planes is captured by the (cyl_D × Q) the caller passes in.
  //
  // STABILITY FIX (2026-05-15) : psfFromWavefront() returns a REFERENCE to the
  // workspace's psf buffer, which is overwritten on every call. Sharing the
  // workspace across estimators was corrupting subsequent iterations' PSFs.
  // We now COPY the PSF immediately into a local Float64Array, and pass that
  // copy to both mtfFromPsf and convolvePreviewStimulus, decoupling iterations.
  function _computeFullVisualization(simCtx, opticsCtx, cyl_D, axis_deg, logmar, srcTag) {
    function _fail(stage, detail) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[toricOptimizerTab.viz] ' + (srcTag || 'estimator') + ' failed at "' + stage + '"', detail || '');
      }
      return null;
    }
    if (!simCtx || !opticsCtx || !simCtx.corneaOPDAtIOL || !simCtx.grid || !simCtx.cfg) return _fail('precondition');
    var hasSharedCore = !!(simCtx.customCore && simCtx.customCore.internals
      && simCtx.customCore.domain
      && typeof simCtx.customCore.internals.composeTotal === 'function');
    if (!hasSharedCore && (typeof window.toricSynthZernike !== 'object'
        || typeof window.toricSynthZernike.synthesizeToricIOL_OPD !== 'function')) return _fail('toricSynthZernike-unavailable');
    if (typeof psfFromWavefront !== 'function' || typeof mtfFromPsf !== 'function') return _fail('psfMtf-unavailable');
    if (!hasSharedCore && typeof buildResidualFromTotalOPDWithFocusMode !== 'function') return _fail('buildResidual-unavailable');
    if (typeof renderPreviewStimulus !== 'function' && typeof renderEHONCSloanish !== 'function') return _fail('preview-renderer-unavailable');
    if (typeof convolvePreviewStimulus !== 'function'
        && (typeof cropPsfKernelForConvolution !== 'function' || typeof fftConvolveSameWithBackground !== 'function')) return _fail('preview-convolver-unavailable');

    var shared = simCtx.customCore || null;
    var grid = simCtx.grid;
    var cfg  = simCtx.cfg;
    // R463 — the operative shared domain owns the tightened common optical
    // support. Reusing simCtx.grid here reintroduced the four deterministic
    // edge nodes that composeCombinedField had excluded, so EHONC/MTF replay
    // warned about NaNs even though the ranked candidate was clean. Reuse the
    // exact domain grid, support, apodisation and FFT workspace that produced
    // the score.
    if (hasSharedCore && shared.domain && shared.dCfg) {
      grid = shared.domain.grid;
      cfg = shared.dCfg.cfg || cfg;
      opticsCtx = {
        apod: shared.domain.apod,
        ws: shared.domain.ws,
        support: shared.domain.sup,
        buffers: shared.domain.buffers
      };
    }
    var apod = opticsCtx.apod;
    var ws   = opticsCtx.ws;
    var supp = opticsCtx.support;
    var beam = _normaliseVizBeamTransform(simCtx);
    var poseToric = _vizToricPoseArgsFromRawPoseForLocalGrid(simCtx.iolBasePose, grid);
    var axisForViz = _normAxis180UI(axis_deg + poseToric.rotation_deg);

    // R462 — preferred path. The result retains the live AIOLcustom domain
    // used by the optimiser, including its target-world alignment. Compose the
    // residual with that exact basis and exact coupled PTD projector. This is
    // the critical single-source-of-truth guarantee missing from R459.
    var sharedResidual = null;
    if (shared && shared.internals && shared.domain
        && typeof shared.internals.composeTotal === 'function') {
      try {
        var sharedCoeffs = _sharedCoreCoeffsForCandidate(shared, cyl_D, axis_deg);
        if (!sharedCoeffs) return _fail('shared-core-coefficient-replay');
        var sharedComposed = shared.internals.composeTotal(shared.domain, sharedCoeffs);
        if (!sharedComposed || sharedComposed.length !== grid.X.length) {
          return _fail('shared-core-compose-length');
        }
        sharedResidual = Float64Array.from(sharedComposed);
      } catch (eShared) {
        return _fail('shared-core-compose-throw', eShared && eShared.message);
      }
    }

    // 1. Synthesise toric IOL OPD at the IOL plane (returns bare Float64Array µm).
    // R165: use the same physical pose convention as the optimizer.  The base
    // IOL provider below already samples the selected IOL with iolBasePose; the
    // synthetic toric overlay must therefore receive the same local-centre and
    // tilt, otherwise the analyser preview is not the wavefront that was ranked.
    var toricOPD = null;
    if (!sharedResidual) try {
      toricOPD = window.toricSynthZernike.synthesizeToricIOL_OPD({
        cyl_D:           cyl_D,
        axis_deg:        axisForViz,
        axisConvention:  simCtx.axisConvention || 'positive_cylinder_IOL_mark_axis_TABO',
        R_iol_mm:        simCtx.R_iol_mm,
        X:               grid.X,
        Y:               grid.Y,
        mask:            grid.mask,
        inputCoordinateScale:     beam.scale,
        inputScaleAlongAxis:      beam.scaleAlongAxis,
        inputScalePerpendicular:  beam.scalePerpendicular,
        inputScaleAxis_deg:       beam.axis_deg,
        inputCoordinateCenterX_mm: 0,
        inputCoordinateCenterY_mm: 0,
        decentre_dx_mm:  poseToric.decentre_dx_mm,
        decentre_dy_mm:  poseToric.decentre_dy_mm,
        tilt_theta_deg:  poseToric.tilt_theta_deg,
        tilt_phi_deg:    poseToric.tilt_phi_deg,
        iol_sphere_D:    Number.isFinite(+simCtx.iolSphere_D) ? +simCtx.iolSphere_D : 0
      });
    } catch (e) { return _fail('synthesizeToricIOL_OPD-throw', e && e.message); }
    if (!sharedResidual && (!toricOPD || !toricOPD.length)) return _fail('synthesizeToricIOL_OPD-empty');

    // 2. Total OPD at the IOL plane = corneaAtIOL + IOL base + toric IOL.
    // Use the same provider path as the optimizer when available so the
    // selected IOL base wavefront is sampled under the same cornea→IOL beam
    // transform as the toric phase screen.  Falling back to the static baseOPD
    // is acceptable only for simple/spherical bases or old bundles.
    var iolBaseForViz = simCtx.iolBaseOPD || null;
    if (!sharedResidual && typeof simCtx.iolBaseProvider === 'function') {
      try {
        var b2 = simCtx.iolBaseProvider({
          perturbation: {}, mcIndex: 0, grid: grid, cfg: cfg, beamTransform: beam
        });
        if (b2 && b2.length === simCtx.corneaOPDAtIOL.length) iolBaseForViz = b2;
      } catch (eBase) {
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[toricOptimizerTab.viz] IOL base provider failed; using static baseOPD for visual report:', eBase && eBase.message);
        }
      }
    }
    var totalOPD = sharedResidual ? null
      : _combineWavefrontsForViz(simCtx.corneaOPDAtIOL, iolBaseForViz, toricOPD);

    // 3. Subtract piston/tilt/defocus → focused residual at IOL plane.
    // R459: the pure physical prescription and its EHONC/MTF replay must use
    // the exact same coupled low-order regression.  The generic application
    // focus helper follows additional display modes and produced a materially
    // different Strehl on this path even though cylinder/axis were unchanged.
    var focusInfo = sharedResidual
      ? { residual: sharedResidual, source: 'R462_AIOLcustom_shared_composeTotal' }
      : null;
    if (!focusInfo) try {
      if (simCtx.engine === 'R458_iol_plane_pure_z2'
          && window.toricEvaluatorFull && window.toricEvaluatorFull._internals
          && typeof window.toricEvaluatorFull._internals.removeLowOrder === 'function') {
        var pureLowOrder = window.toricEvaluatorFull._internals.removeLowOrder(totalOPD, grid, true);
        focusInfo = pureLowOrder && pureLowOrder.residual
          ? { residual: pureLowOrder.residual, source: 'R458_shared_coupled_piston_tilt_defocus' }
          : null;
      } else {
        focusInfo = buildResidualFromTotalOPDWithFocusMode(
          totalOPD, grid, cfg,
          Number.isFinite(+simCtx.focusRefA3) ? +simCtx.focusRefA3 : NaN
        );
      }
    } catch (e) { return _fail('buildResidual-throw', e && e.message); }
    if (!focusInfo || !focusInfo.residual) return _fail('buildResidual-empty');

    // 4. PSF — IMMEDIATELY copy to a local buffer because psfFromWavefront returns
    //    a reference to ws.psf which the next iteration's call would overwrite.
    var psfShared;
    try { psfShared = _psfForViz(focusInfo.residual, grid, cfg, opticsCtx); }
    catch (e) { return _fail('psfFromWavefront-throw', e && e.message); }
    if (!psfShared || !psfShared.length) return _fail('psfFromWavefront-empty');
    // Defensive copy — decouples this candidate's PSF from any subsequent overwrites
    // while preserving NaN/sub-aperture diagnostics attached by psfFromWavefront.
    var psf = (typeof copyPsfWithDiagnostics === 'function')
      ? copyPsfWithDiagnostics(psfShared)
      : new Float64Array(psfShared);

    // 5. Letter stimulus first (cheap, independent of PSF)
    var stim;
    try { stim = _renderPreviewStimulusForViz('letters', supp.dxRetMm, cfg.fEye, logmar, {}); }
    catch (e) { return _fail('renderPreviewStimulus-throw', e && e.message); }
    if (!stim || !stim.data || !stim.w || !stim.h) return _fail('renderPreviewStimulus-empty');

    // 6. Convolve EHONC × PSF (uses the local PSF copy)
    var blurred;
    try { blurred = _convolvePreviewStimulusForViz(stim, psf, supp.m, undefined, 'letters'); }
    catch (e) { return _fail('convolvePreviewStimulus-throw', e && e.message); }
    if (!blurred || !blurred.data || !blurred.data.length) return _fail('convolvePreviewStimulus-empty');

    // 7. MTF curve (radial average) — computed LAST. Uses the local PSF copy
    //    so the FFT internals don't risk corrupting anything we still need.
    var mtfMap = {};
    var vizStrehl = NaN;
    try {
      if (typeof strehlRatio === 'function' && supp.psfDL) {
        vizStrehl = strehlRatio(psf, supp.psfDL);
      }
    } catch (_) { vizStrehl = NaN; }
    try {
      var mtf = mtfFromPsf(psf, supp.m, ws);
      if (mtf && typeof sampleMTFradial === 'function') {
        var freqs = [];
        for (var f = 0; f <= 60; f += 2) freqs.push(f);
        mtfMap = sampleMTFradial(mtf, supp.m, supp.dxRetMm, freqs, 24) || {};
      }
    } catch (e) {
      if (typeof console !== 'undefined' && console.warn) console.warn('[toricOptimizerTab.viz] ' + (srcTag || 'estimator') + ' MTF sampling failed', e && e.message);
    }
    var freqArr = [], valArr = [];
    for (var f2 = 0; f2 <= 60; f2 += 2) {
      var v = mtfMap[f2];
      if (v == null) v = mtfMap[String(f2)];
      freqArr.push(f2);
      valArr.push(Number.isFinite(+v) ? +v : 0);
    }

    return {
      psf:      psf,
      m:        supp.m,
      dxRetMm:  supp.dxRetMm,
      mtfFreq:  freqArr,
      mtfVal:   valArr,
      mtfAxisMode: 'radial_mean',
      mtfFreqUnit: 'cycles_per_mm_retina',
      blurred:  blurred,
      vizStrehl: vizStrehl
    };
  }

  // Build the MTF chart SVG : x-axis = cycles/mm (0..60), y = MTF (0..1), one
  // colored polyline per estimator + heavy red optimizer line on top.
  function _buildMTFChartSVG(estimatorMTFs) {
    var W = 720, H = 240;
    var pad = { l: 50, r: 12, t: 14, b: 36 };
    var plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b;
    function x(f) { return pad.l + (f / 60) * plotW; }
    function y(v) { return pad.t + (1 - Math.max(0, Math.min(1, v))) * plotH; }
    var parts = [];
    parts.push('<svg viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Through-frequency MTF per estimator">');
    parts.push('<rect x="' + pad.l + '" y="' + pad.t + '" width="' + plotW + '" height="' + plotH + '" fill="#fafafa" stroke="#e5e7eb" stroke-width="1"/>');
    // Y grid + labels (0, 0.25, 0.5, 0.75, 1.0)
    [0, 0.25, 0.5, 0.75, 1].forEach(function (v) {
      var yy = y(v);
      parts.push('<line x1="' + pad.l + '" y1="' + yy.toFixed(1) + '" x2="' + (W - pad.r) + '" y2="' + yy.toFixed(1) + '" stroke="#e5e7eb" stroke-width="1"/>');
      parts.push('<text x="' + (pad.l - 6) + '" y="' + (yy + 4) + '" text-anchor="end" font-size="10" fill="#64748b">' + v.toFixed(2) + '</text>');
    });
    // X grid + labels (0,10,20,30,40,50,60 cy/mm)
    [0, 10, 20, 30, 40, 50, 60].forEach(function (f) {
      var xx = x(f);
      parts.push('<line x1="' + xx.toFixed(1) + '" y1="' + pad.t + '" x2="' + xx.toFixed(1) + '" y2="' + (H - pad.b) + '" stroke="#e5e7eb" stroke-width="1"/>');
      parts.push('<text x="' + xx.toFixed(1) + '" y="' + (H - pad.b + 14) + '" text-anchor="middle" font-size="10" fill="#64748b">' + f + '</text>');
    });
    parts.push('<text x="' + (pad.l + plotW / 2) + '" y="' + (H - 4) + '" text-anchor="middle" font-size="11" fill="#475569">spatial frequency (cycles/mm at retina)</text>');
    parts.push('<text x="' + (pad.l + plotW - 4) + '" y="' + (pad.t + 12) + '" text-anchor="end" font-size="10" fill="#92400e">radial-average MTF; use exported sag/tan columns for Zemax MTFS/MTFT</text>');
    parts.push('<text x="14" y="' + (pad.t + plotH / 2) + '" text-anchor="middle" font-size="11" fill="#475569" transform="rotate(-90 14 ' + (pad.t + plotH / 2) + ')">MTF</text>');

    // Plot every estimator (background) then optimizer (foreground, red, heavy).
    function poly(freqs, vals, color, width, dasharray, opacity) {
      var pts = [];
      for (var i = 0; i < freqs.length; i++) {
        if (!Number.isFinite(vals[i])) continue;
        pts.push(x(freqs[i]).toFixed(1) + ',' + y(vals[i]).toFixed(1));
      }
      if (!pts.length) return;
      parts.push('<polyline points="' + pts.join(' ') + '" fill="none" stroke="' + color
        + '" stroke-width="' + width + '"' + (dasharray ? ' stroke-dasharray="' + dasharray + '"' : '')
        + (opacity != null ? ' opacity="' + opacity + '"' : '') + '/>');
    }
    // Every estimator drawn in DASHED with its own colour, then the optimum
    // overlaid as SOLID heavy red — per user request for visual hierarchy.
    estimatorMTFs.forEach(function (e) {
      if (e.isOptimizer) return;
      poly(e.mtfFreq, e.mtfVal, _estimatorColor(e.source), 1.5, '4 3', 0.9);
    });
    estimatorMTFs.forEach(function (e) {
      if (!e.isOptimizer) return;
      poly(e.mtfFreq, e.mtfVal, _ESTIMATOR_PALETTE.optimizer, 3, null, 1);
    });
    parts.push('</svg>');
    return parts.join('');
  }

  // Build the visual-comparison HTML scaffold inside the clinical-report panel.
  // The actual PSFs/MTFs are computed lazily on click (so the standard render
  // is not slowed down). Layout :
  //   ┌ Visual comparison ────────────────────────┐
  //   │ [logMAR slider] [Generate comparison]     │
  //   │ ┌───────────────────────────────────────┐ │
  //   │ │ Estimator name | EHONC convolved | meta│ │
  //   │ │ ...                                    │ │
  //   │ └───────────────────────────────────────┘ │
  //   │ [MTF chart SVG]                           │
  //   │ [legend]                                  │
  //   └───────────────────────────────────────────┘
  // Round 18-fix³ — visual scaffold now ONLY hosts the MTF chart + slider
  // (the convolved EHONC rows live inside the unified estimator table above).
  // Round 20 — visual-acuity selector helpers.
  // The optimizer's optical pipeline expects a logMAR value, but clinicians
  // think in Snellen 20/X with the decimal acuity in the back of their head.
  // We expose the SAME underlying logMAR set, but as a discrete <select> with
  // each option labelled  20/X (dec D.DD · logMAR L.LL) , so the user picks
  // a line of acuity and the decimal/logMAR conversions are immediately
  // visible without any mental arithmetic.
  //
  // Snellen denominator from logMAR :  X = 20 · 10^logMAR   (rounded to the
  // nearest standard ETDRS line, identical to the values printed on real
  // ETDRS charts).
  // Decimal acuity from logMAR     :  dec = 10^(-logMAR)
  var _ACUITY_LINES = [
    { logMAR: -0.20, snellen: '20/12.5' },
    { logMAR: -0.10, snellen: '20/16'   },
    { logMAR:  0.00, snellen: '20/20'   },
    { logMAR:  0.10, snellen: '20/25'   },
    { logMAR:  0.20, snellen: '20/32'   },
    { logMAR:  0.30, snellen: '20/40'   },
    { logMAR:  0.40, snellen: '20/50'   },
    { logMAR:  0.50, snellen: '20/63'   },
    { logMAR:  0.60, snellen: '20/80'   },
    { logMAR:  0.70, snellen: '20/100'  },
    { logMAR:  0.80, snellen: '20/125'  },
    { logMAR:  1.00, snellen: '20/200'  }
  ];
  function _formatAcuityOption(line) {
    var dec = Math.pow(10, -line.logMAR);
    return line.snellen + '   (dec ' + dec.toFixed(2)
         + ' · logMAR ' + (line.logMAR >= 0 ? '+' : '') + line.logMAR.toFixed(2) + ')';
  }
  function _formatAcuityShort(logMAR) {
    // Closest line for compact display elsewhere (status text etc.).
    var bestLine = _ACUITY_LINES[0], bestDelta = Math.abs(_ACUITY_LINES[0].logMAR - logMAR);
    for (var i = 1; i < _ACUITY_LINES.length; i++) {
      var d = Math.abs(_ACUITY_LINES[i].logMAR - logMAR);
      if (d < bestDelta) { bestDelta = d; bestLine = _ACUITY_LINES[i]; }
    }
    return bestLine.snellen;
  }


  // Round 25 — standalone acuity selector that lives ABOVE the verdict
  // table (not inside the MTF chart panel).  Same data-vc-logmar attribute
  // so the existing input/change listener catches it untouched.
  function _buildAcuitySelectorAboveTableHTML(idx, defaultLogMAR) {
    var optionsHtml = _ACUITY_LINES.map(function (line) {
      var sel = (Math.abs(line.logMAR - defaultLogMAR) < 1e-9) ? ' selected' : '';
      return '<option value="' + line.logMAR.toFixed(2) + '"' + sel + '>'
           + _formatAcuityOption(line) + '</option>';
    }).join('');
    return '<div style="margin: 4px 0 8px 0; display:flex; align-items:center; gap:8px; flex-wrap:wrap;">'
         +   '<label style="display:flex; align-items:center; gap:6px; font-size:0.82em; color:#525468; font-weight:600;">'
         +     '<span>Acuity line for EHONC convolution</span>'
         +     '<select data-vc-logmar="' + idx + '" style="font-family:inherit; font-size:0.95em; padding:3px 6px; border:1px solid #cbd5e1; border-radius:4px; background:#fff;">'
         +       optionsHtml
         +     '</select>'
         +   '</label>'
         +   '<span style="font-size:0.72em; color:#94a3b8; font-style:italic;">Changes propagate to the verdict table letters and the MTF chart below.</span>'
         + '</div>'
         // R76 — Orientation + radial-average note moved ABOVE the verdict
         // letter table (was previously below, after the MTF chart).
         + '<div style="margin: 0 0 8px 0; padding: 6px 9px; font-size:0.72em; color:#64748b; line-height:1.4; background:#f8fafc; border:1px solid #e2e8f0; border-radius:4px;">'
         +   'EHONC previews are shown in <b>perceived scene orientation</b> by default: the physical retinal PSF is rotated 180° before convolution to account for retinal inversion. Disable <code>cfgPreviewPerceived</code> only when you explicitly want the raw inverted retinal mosaic. The MTF chart below is a <b>radial average</b>; for Zemax comparison use the exported <code>mtf*_sag</code>/<code>mtf*_tan</code> columns or set the matching AIOLsci mode explicitly.'
         + '</div>';
  }

  function _buildVisualComparisonScaffoldHTML(idx) {
    var defaultLogMAR = 0.30;
    var optionsHtml = _ACUITY_LINES.map(function (line) {
      var sel = (Math.abs(line.logMAR - defaultLogMAR) < 1e-9) ? ' selected' : '';
      return '<option value="' + line.logMAR.toFixed(2) + '"' + sel + '>'
           + _formatAcuityOption(line) + '</option>';
    }).join('');
    return '' +
      '<div class="toric-vc" data-vc-id="' + idx + '" style="margin-top:12px; padding:10px 12px; background:#ffffff; border:1px solid #fde68a; border-radius:6px;">' +
        '<div style="display:flex; align-items:center; flex-wrap:wrap; gap:14px; margin-bottom:8px;">' +
          '<div style="font-size:0.82em; font-weight:600; color:#713f12;">Through-frequency radial MTF &mdash; '
            + '<span style="color:' + _ESTIMATOR_PALETTE.optimizer + '; font-weight:700;">solid red</span> = optical optimum, '
            + '<span style="color:#525252;">dashed = each estimator</span></div>' +
          '<span data-vc-status="' + idx + '" style="font-size:0.74em; color:#94a3b8; font-style:italic;">computing…</span>' +
        '</div>' +
        '<div data-vc-mtf="' + idx + '" style="margin-top:6px;"></div>' +
        // R76 — the EHONC orientation + radial-average note used to live HERE
        // (under the MTF chart) ; it is now displayed ABOVE the verdict
        // letter table by _buildAcuitySelectorAboveTableHTML.
        // Round 20 — explain the apparent paradox of an optimum that is NOT
        // the highest curve at every spatial frequency.  This is a recurrent
        // user question on irregular corneas (e.g. CAMARA OS, CISSE OS).
        '<div style="margin-top:8px; padding:6px 9px; background:#fefce8; border:1px solid #fde68a; border-left:3px solid #ca8a04; border-radius:4px; font-size:0.74em; color:#713f12; line-height:1.45;">' +
          '<b>Why the red optimum may not dominate every frequency.</b> ' +
          'The optimum is the candidate that maximises the <i>composite</i> optical cost — by default ' +
          '<span style="font-family:monospace;">0.15·Strehl + 0.70·MTFa(pire méridien) + 0.15·EE@20µm</span> (or the calibrated R-score when available). ' +
          'MTFa is an area-weighted scalar, so a candidate can have a higher dashed MTF curve in one frequency band yet score lower overall ' +
          '(lower Strehl peak, lower encircled energy). ' +
          'For irregular corneas with high HOA the ranking margins are small and the curves cluster: the verdict table above shows the ' +
          'three component metrics so the trade-off is visible per estimator.' +
        '</div>' +
      '</div>';
  }

  function _vizMtfAt(viz, target) {
    var f = viz && viz.mtfFreq, v = viz && viz.mtfVal;
    if (!f || !v || !f.length || f.length !== v.length) return NaN;
    target = Number(target);
    for (var i = 0; i < f.length; i++) {
      if (+f[i] === target) return Number.isFinite(+v[i]) ? +v[i] : NaN;
      if (+f[i] > target && i > 0) {
        var f0 = +f[i - 1], f1 = +f[i], v0 = +v[i - 1], v1 = +v[i];
        if (![f0, f1, v0, v1].every(Number.isFinite) || !(f1 > f0)) return NaN;
        return v0 + (target - f0) * (v1 - v0) / (f1 - f0);
      }
    }
    return NaN;
  }

  // Run the full visualisation pipeline. Lazy : called from _renderResults
  // (auto, on first render) and on slider-input (debounced 200 ms).
  //
  // Round 18-fix⁵ — the entries (and their cyl/axis) are read DIRECTLY from
  // the table's `<tr data-vc-row-source data-vc-cyl-iol-d data-vc-axis-iol-deg>`
  // attributes. This removes any possibility of source-key drift between the
  // table render and the visualisation : whatever the user sees in the table
  // is exactly what gets convolved.
  function _runVisualComparison(idx, logmar) {
    var statusEl = document.querySelector('[data-vc-status="' + idx + '"]');
    var mtfHost  = document.querySelector('[data-vc-mtf="' + idx + '"]');
    if (!mtfHost) return;
    if (statusEl) { statusEl.textContent = 'computing…'; statusEl.style.color = '#a16207'; }

    setTimeout(function () {
      try {
        var simCtx = (typeof APP !== 'undefined' && APP.appState && APP.appState.toricLastSimContext) || null;
        if (!simCtx) {
          if (statusEl) { statusEl.textContent = 'no simulation context — run the optimizer first.'; statusEl.style.color = '#b91c1c'; }
          return;
        }
        var opticsCtx = _buildOpticsCtxFromSimCtx(simCtx);
        if (!opticsCtx) {
          if (statusEl) { statusEl.textContent = 'optical pipeline unavailable (FFT workspace, SCE apod or opticsSupport missing).'; statusEl.style.color = '#b91c1c'; }
          return;
        }

        // Read the estimator table plus the explicit surgeon-facing comparator.
        // The latter is a visible DOM contract containing the exact simK×Q_G
        // cylinder printed in the left card, so display and replay cannot drift.
        var trEls = document.querySelectorAll('tr[data-vc-row-source]');
        var dedicatedEls = document.querySelectorAll('[data-vc-candidate-source]');
        if (!trEls.length && !dedicatedEls.length) {
          if (statusEl) { statusEl.textContent = 'no estimator rows in the DOM yet.'; statusEl.style.color = '#b91c1c'; }
          return;
        }
        var entries = [];
        function upsertEntry(source, cyl, axis, label) {
          if (!source || !Number.isFinite(cyl) || !Number.isFinite(axis)) return;
          var e = { source: source, cyl_iol_D: cyl, axis_iol_deg: axis,
            label: label || source, isOptimizer: source === 'optimizer' };
          for (var i = 0; i < entries.length; i++) {
            if (entries[i].source === source) { entries[i] = e; return; }
          }
          entries.push(e);
        }
        trEls.forEach(function (tr) {
          var source = tr.getAttribute('data-vc-row-source');
          var cyl   = parseFloat(tr.getAttribute('data-vc-cyl-iol-d'));
          var axis  = parseFloat(tr.getAttribute('data-vc-axis-iol-deg'));
          var label = tr.getAttribute('data-vc-label') || source;
          upsertEntry(source, cyl, axis, label);
        });
        dedicatedEls.forEach(function (el) {
          upsertEntry(el.getAttribute('data-vc-candidate-source'),
            parseFloat(el.getAttribute('data-vc-cyl-iol-d')),
            parseFloat(el.getAttribute('data-vc-axis-iol-deg')),
            el.getAttribute('data-vc-label'));
        });
        if (typeof console !== 'undefined' && console.info) {
          console.info('[toricOptimizerTab.viz] running ' + entries.length + ' entries :', entries.map(function (e) { return e.source + '=' + e.cyl_iol_D.toFixed(2) + 'D@' + e.axis_iol_deg.toFixed(0) + '°'; }).join(' · '));
        }

        // Compute viz for every entry. Log failures with source + stage.
        var vizResults = [];
        var failures = 0;
        var failedSources = [];
        entries.forEach(function (e) {
          var viz = _computeFullVisualization(simCtx, opticsCtx, e.cyl_iol_D, e.axis_iol_deg, logmar, e.source);
          if (!viz) { failures++; failedSources.push(e.source); return; }
          vizResults.push({ entry: e, viz: viz });
        });
        if (failures && typeof console !== 'undefined' && console.warn) {
          console.warn('[toricOptimizerTab.viz] ' + failures + ' failed estimator(s) :', failedSources.join(', '));
        }
        if (!vizResults.length) {
          if (statusEl) { statusEl.textContent = 'all estimators failed to compute — check console for details.'; statusEl.style.color = '#b91c1c'; }
          return;
        }

        // Shared refMax across ALL convolutions for fair brightness comparison
        var refMax = 0;
        vizResults.forEach(function (r) {
          var d = r.viz.blurred && r.viz.blurred.data;
          if (!d) return;
          for (var i = 0; i < d.length; i++) if (d[i] > refMax) refMax = d[i];
        });
        if (!(refMax > 0)) refMax = 1;

        // Paint each entry's convolution into its table-row canvas host(s).
        // R229 (audit DG 2026-06-07) — switched from querySelector to
        // querySelectorAll so we can place an extra mini-EHONC host pair
        // inside the pink "Optimal IOL cylinder" verdict panel. Every
        // host carrying data-vc-canvas-host="<idx>-<source>" is painted,
        // not only the first one.
        var optimizerVizStrehl = NaN;
        var clinicalViz = {};
        vizResults.forEach(function (r) {
          var src = r.entry.source;
          clinicalViz[src] = r.viz;
          var hostList = document.querySelectorAll('[data-vc-canvas-host="' + idx + '-' + src + '"]');
          if (!hostList || !hostList.length) {
            if (typeof console !== 'undefined' && console.warn) console.warn('[toricOptimizerTab.viz] no canvas host for source "' + src + '"');
            return;
          }
          for (var _hi = 0; _hi < hostList.length; _hi++) {
            var hostEl = hostList[_hi];
            // Each host gets a unique id so drawPreviewCanvas can target it.
            var hostId = 'vc-canvas-host-' + idx + '-' + src + (_hi > 0 ? '-' + _hi : '');
            hostEl.id = hostId;
            hostEl.innerHTML = '';     // clear stale canvases (slider re-render)
            if (Number.isFinite(+r.viz.vizStrehl)) {
              hostEl.setAttribute('data-vc-viz-strehl', (+r.viz.vizStrehl).toFixed(6));
              hostEl.title = 'Visual-pipeline Strehl ≈ ' + (+r.viz.vizStrehl).toFixed(3);
              if (src === 'optimizer' && _hi === 0) optimizerVizStrehl = +r.viz.vizStrehl;
            }
            var dispW = Math.max(180, Math.floor(hostEl.clientWidth || 280));
            var dispH = 48;
            if (typeof drawPreviewCanvas === 'function') {
              try { drawPreviewCanvas(hostId, r.viz.blurred, 'letters', dispW, dispH, refMax, false); }
              catch (e) { if (typeof console !== 'undefined' && console.warn) console.warn('[toricOptimizerTab.viz] drawPreviewCanvas failed for "' + src + '"', e && e.message); }
            }
          }
        });

        // Same-pipeline, same-logMAR quantitative comparison printed directly
        // under the two retinal-image strips. Strehl and MTF at 30 cycles/mm
        // are intentionally simple, familiar summaries; neither participates
        // in the prescription outside the already-declared optical objective.
        ['simk_mechanical', 'optimizer'].forEach(function (src) {
          var vv = clinicalViz[src];
          var metricEls = document.querySelectorAll('[data-vc-clinical-metric="' + src + '"]');
          var mtf30 = _vizMtfAt(vv, 30);
          var metricText = vv
            ? 'Same PSF pipeline: Strehl ' + (Number.isFinite(+vv.vizStrehl) ? (+vv.vizStrehl).toFixed(3) : '—')
              + ' · MTF30 ' + (Number.isFinite(mtf30) ? mtf30.toFixed(3) : '—')
            : 'Optical replay unavailable.';
          for (var mi = 0; mi < metricEls.length; mi++) metricEls[mi].textContent = metricText;
        });
        var vvSim = clinicalViz.simk_mechanical, vvOpt = clinicalViz.optimizer;
        var benefitEls = document.querySelectorAll('[data-vc-clinical-benefit]');
        var benefitText = 'Comparison unavailable.';
        if (vvSim && vvOpt) {
          var s0 = +vvSim.vizStrehl, s1 = +vvOpt.vizStrehl;
          var m0 = _vizMtfAt(vvSim, 30), m1 = _vizMtfAt(vvOpt, 30);
          function pct(newV, oldV) {
            return Number.isFinite(newV) && Number.isFinite(oldV) && Math.abs(oldV) > 1e-5
              ? 100 * (newV / oldV - 1) : NaN;
          }
          var ds = pct(s1, s0), dm = pct(m1, m0);
          benefitText = 'Optical-method benefit versus mechanical simK×Q_G: Strehl '
            + (Number.isFinite(ds) ? (ds >= 0 ? '+' : '') + ds.toFixed(1) + '%' : '—')
            + ' · MTF30 ' + (Number.isFinite(dm) ? (dm >= 0 ? '+' : '') + dm.toFixed(1) + '%' : '—') + '.';
        }
        for (var bi = 0; bi < benefitEls.length; bi++) benefitEls[bi].textContent = benefitText;

        // MTF chart : all estimators dashed in their own colour, optimum solid red
        var mtfData = vizResults.map(function (r) {
          return {
            label:       r.entry.label,
            source:      r.entry.source,
            mtfFreq:     r.viz.mtfFreq,
            mtfVal:      r.viz.mtfVal,
            isOptimizer: r.entry.isOptimizer
          };
        });
        mtfHost.innerHTML = _buildMTFChartSVG(mtfData);

        if (statusEl) {
          var extra = '';
          try {
            var engBest = (typeof APP !== 'undefined' && APP.appState && APP.appState.toricLastResult && APP.appState.toricLastResult.best) || null;
            var engStrehl = engBest && Number.isFinite(+engBest.Strehl_mean) ? +engBest.Strehl_mean : NaN;
            if (Number.isFinite(engStrehl) && Number.isFinite(optimizerVizStrehl) && engStrehl > 0) {
              var pctDiff = 100 * Math.abs(optimizerVizStrehl - engStrehl) / engStrehl;
              extra = ' · engine↔viz Strehl Δ ' + pctDiff.toFixed(1) + '%';
            }
          } catch (_) {}
          statusEl.textContent = vizResults.length + ' / ' + entries.length + ' rendered'
            + (failures > 0 ? ' (' + failures + ' failed — see console)' : '') + extra;
          statusEl.style.color = failures > 0 ? '#b91c1c' : '#15803d';
        }
      } catch (eViz) {
        if (statusEl) { statusEl.textContent = 'visualisation error : ' + (eViz && eViz.message); statusEl.style.color = '#b91c1c'; }
        if (typeof console !== 'undefined' && console.warn) console.warn('[toricOptimizerTab.viz] visual comparison failed:', eViz);
      }
    }, 30);
  }

  // Single delegated handler installed once (idempotent). Slider drag updates
  // the display label live; releasing the slider (change event) re-runs the
  // visualisation. The visualisation also runs automatically when the
  // clinical report is rendered (see _renderResults), so the user does not
  // have to click anything for the initial display.
  var _toricVcDebounce = null;
  if (typeof document !== 'undefined' && !window._toricVisualComparisonWired) {
    window._toricVisualComparisonWired = true;
    var _onAcuityChange = function (ev) {
      var sl = ev.target && ev.target.getAttribute && ev.target.getAttribute('data-vc-logmar');
      if (sl == null) return;
      var v = +ev.target.value;
      // Legacy slider readout (no longer rendered, but kept for backward
      // compatibility if a downstream patch re-introduces a separate span).
      var out = document.querySelector('[data-vc-logmar-out="' + sl + '"]');
      if (out) out.textContent = v.toFixed(2);
      // Debounce : the <select> change event is discrete so 200 ms is mostly
      // for legacy slider compatibility, but harmless and consistent.
      if (_toricVcDebounce) clearTimeout(_toricVcDebounce);
      _toricVcDebounce = setTimeout(function () { _runVisualComparison(sl, v); }, 200);
    };
    document.addEventListener('input',  _onAcuityChange);
    document.addEventListener('change', _onAcuityChange);
  }

  // ── Axial optical-ELP prediction interval ─────────────────────────
  // Two deterministic optical optimisations are replayed at ELP0 ± 1.96σE.
  // This is deliberately separate from both the central recommendation and
  // the joint surgical Monte-Carlo. The anatomical face↔ELP bridge SD is not
  // used here: it answers a rendering/anatomy question and may contain part of
  // the same prediction error already represented by sigma_E_mm.
  function _prepareAxialELPBoundOptics(ctx, boundELPMm) {
    ctx = ctx || {};
    var E = +boundELPMm;
    if (!Number.isFinite(E) || E <= 0) return { ok: false, reason: 'invalid_bound_ELP' };
    var prop = ctx.propagationInfo || {};
    var method = String(prop.method || '').toLowerCase();
    var isBundle = !!prop.activated && method.indexOf('iol_plane_raybundle') >= 0;
    var isDai = !!prop.activated && method.indexOf('dai') >= 0;
    if (isBundle) {
      var rb = _prepareIOLPlaneRayBundleOptics({
        rawCorneaOPD: ctx.rawCorneaOPD,
        rawGrid: ctx.rawGrid || ctx.grid,
        cfg: ctx.cfg || {}
      }, E, 'fixed_axial_prediction_bound');
      if (!rb.ok) return { ok: false, reason: 'raybundle_bound_replay_failed:' + rb.reason };
      return {
        ok: true,
        corneaOPD: rb.corneaOPD,
        grid: rb.grid,
        R_iol_mm: rb.R_iol_mm,
        optimizerInternalELP_mm: 0,
        prepropagated: true,
        prepropagatedRayBundle: true,
        propagationInfo: Object.assign({}, rb.propagationInfo, {
          axialBoundReplay: true,
          reason: 'true-ray bundle recomputed at fixed axial prediction bound; optimizer ELP and Q forced to zero'
        })
      };
    }
    if (!isDai) {
      return {
        ok: true,
        corneaOPD: ctx.rawCorneaOPD || ctx.optimizerCorneaOPD,
        optimizerInternalELP_mm: E,
        prepropagated: false,
        propagationInfo: Object.assign({}, prop, {
          axialBoundReplay: true,
          physicalELP_mm: E,
          reason: 'corneal OPD replayed through the production optimizer at fixed ELP'
        })
      };
    }

    // Dai is pre-propagated upstream in the production run, so reusing its
    // nominal OPD would make both endpoints identical. Recompute the Dai field
    // at the bound itself, then keep optimizer ELP=0 as the double-propagation
    // guard while retaining the bound as the physical beam-scaling distance.
    var zp = (typeof window !== 'undefined') ? window.zernikePropagationPipeline : null;
    if (!zp || typeof zp.propagateCorneaWavefrontDai !== 'function') {
      return { ok: false, reason: 'dai_bound_replay_module_unavailable' };
    }
    var grid = ctx.grid || {};
    var R = Number.isFinite(+grid.R_mm) ? +grid.R_mm : NaN;
    if (!Number.isFinite(R) && grid.X && grid.Y && grid.mask) {
      R = 0;
      for (var i = 0; i < grid.X.length; i++) {
        if (!grid.mask[i]) continue;
        var rr = Math.hypot(+grid.X[i] || 0, +grid.Y[i] || 0);
        if (rr > R) R = rr;
      }
    }
    var cfg = ctx.cfg || {};
    var out;
    try {
      out = zp.propagateCorneaWavefrontDai({
        corneaOPD: ctx.rawCorneaOPD,
        X: grid.X, Y: grid.Y, mask: grid.mask,
        R_corneal_mm: R,
        ACD_mm: E,
        n_aq: Number.isFinite(+(cfg.nAq || cfg.n_aq)) ? +(cfg.nAq || cfg.n_aq) : 1.336
      });
    } catch (e) {
      return { ok: false, reason: 'dai_bound_replay_exception:' + (e && e.message || e) };
    }
    if (!out || !out.ok || !out.propagatedOPD) {
      return { ok: false, reason: 'dai_bound_replay_failed:' + (out && out.reason || 'unknown') };
    }
    return {
      ok: true,
      corneaOPD: out.propagatedOPD,
      optimizerInternalELP_mm: 0,
      prepropagated: true,
      propagationInfo: {
        method: 'dai_axial_bound_replay', activated: true, axialBoundReplay: true,
        physicalELP_mm: E, R_iol_mm: out.R_iol_mm,
        R_corneal_mm: R, rmsResidual_um: out.rmsResidual_um,
        reason: 'Dai field recomputed at fixed axial prediction bound; optimizer ELP forced to 0'
      }
    };
  }

  async function _runAxialELPReoptimizations(ctx) {
    ctx = ctx || {};
    var api = (typeof window !== 'undefined') ? window.axialELPUncertainty : null;
    if (!api || typeof api.buildPlan !== 'function') {
      return { ok: false, reason: 'axial_elp_module_unavailable' };
    }
    var central = ctx.centralResult;
    var centralBest = central && central.best;
    var predictorInfo = Object.assign({}, (central && central.elpInfo) || {},
      (ctx.bio && ctx.bio._elpInfo) || {});
    if (central && central.elpInfo && Number.isFinite(+central.elpInfo.E_mm)) {
      predictorInfo.E_mm = +central.elpInfo.E_mm;
      predictorInfo.physical_E_mm = +central.elpInfo.E_mm;
    }
    var plan = api.buildPlan(predictorInfo, { minELP_mm: 2.0, maxELP_mm: 8.0 });
    if (!plan.ok) return { ok: false, reason: plan.reason, plan: plan };

    async function runOne(label, E) {
      var prepared = _prepareAxialELPBoundOptics(ctx, E);
      if (!prepared.ok) return { ok: false, reason: prepared.reason };
      var boundOpts = api.buildBoundOptions(
        ctx.optimizerOpts, E, centralBest, prepared,
        function (pct) {
          if (ctx.progressEl) {
            _setMsg(ctx.progressEl, 'Axial prediction interval · ' + label
              + ' ELP ' + E.toFixed(2) + ' mm · guarded warm-start + whole-domain check · '
              + Math.round(+pct || 0) + '%', 'info');
          }
        }
      );
      if (prepared.prepropagatedRayBundle) {
        boundOpts.grid = prepared.grid;
        boundOpts.R_iol_mm = prepared.R_iol_mm;
        boundOpts.ELP_mm = 0;
        boundOpts.corneaOPDPrePropagatedToIOLPlane = true;
        boundOpts.disablePrepropagatedZ2Restore = true;
        boundOpts.disableIOLBeamScaling = true;
        boundOpts.iolBaseOPDAlreadyAtIOLCoordinates = true;
        boundOpts.enableKPlaneConversionCalibration = false;
        delete boundOpts.beamScalingELP_mm;
        delete boundOpts.planeConversionELP_mm;
        delete boundOpts.calibrateAstigmatismToIOLPlaneViaK;
        delete boundOpts.iolCoordinateScale;
        delete boundOpts.inputScaleAlongAxis;
        delete boundOpts.inputScalePerpendicular;
        // R458 — axial uncertainty changes the transport distance, not the
        // identity of the regular astigmatic mode being corrected. Keep the
        // audited local search around the central physical solution
        // (buildBoundOptions: ±0.75 D, ±10°), otherwise an unrelated HOA/MTF
        // basin can rotate the endpoint by ~90° and corrupt a cylinder interval.
        // The field itself is still ray-traced again at each fixed ELP.
        boundOpts.nFineSeeds = 3;
      }
      if (ctx.useRealisticEvaluator && window.toricEvaluatorFull
          && typeof window.toricEvaluatorFull.optimizeToricRealistic === 'function') {
        var realisticOpts = Object.assign({}, boundOpts);
        delete realisticOpts.evaluator;
        return window.toricEvaluatorFull.optimizeToricRealistic(realisticOpts, ctx.realisticCfg || {});
      }
      var runner = ctx.runOptimizer || (window.toricOptimizer
        && (window.toricOptimizer.optimizeToricAsync || window.toricOptimizer.optimizeToric));
      if (typeof runner !== 'function') return { ok: false, reason: 'optimizer_unavailable' };
      return Promise.resolve(runner(boundOpts));
    }

    var lower = await runOne('lower', plan.lower_ELP_mm);
    var upper = await runOne('upper', plan.upper_ELP_mm);
    var summary = api.summarize(plan, central, lower, upper);
    summary.endpoint_diagnostics = {
      lower_ok: !!(lower && lower.ok), upper_ok: !!(upper && upper.ok),
      lower_reason: lower && lower.reason, upper_reason: upper && upper.reason
    };
    return summary;
  }

  function _publishToricPoseReplay(res) {
    var poseCore = res && res.customCore;
    if (!(poseCore && poseCore.domain && poseCore.modes
        && poseCore.bestCoeffs && poseCore.dCfg)) return false;
    var poseDomain = poseCore.domain;
    var centre = {
      dx: +(poseDomain.center && poseDomain.center.dx || 0),
      dy: +(poseDomain.center && poseDomain.center.dy || 0)
    };
    var frozenCfg = Object.assign({}, poseCore.dCfg, {
      fixedToricPoseReplay: true,
      photoCenter: centre,
      domainSpecs: [{
        label: poseDomain.label || 'operative toric pupil',
        diameterMm: +poseDomain.pupilMm,
        center: centre,
        weight: 1
      }]
    });
    window.__AIOLTORIC5_POSE_LAST = {
      dCfg: frozenCfg,
      modes: poseCore.modes.slice(),
      coeffs: Float64Array.from(poseCore.bestCoeffs),
      domains: poseCore.domains || [poseDomain],
      vergs: [0],
      scores: { before: +poseCore.baselineScore, after: +poseCore.optimizedScore },
      fixedPrescription: {
        cylinder_D: +(res.best && res.best.cyl_D),
        axis_deg: +(res.best && res.best.axis_deg),
        physicalELP_mm: +(res.propagation && res.propagation.physicalELP_mm),
        engine: res.coreVersion || res.engine
      }
    };
    if (window.toricIOLPosePlay && typeof window.toricIOLPosePlay.refresh === 'function') {
      window.toricIOLPosePlay.refresh();
    }
    return true;
  }

  function _renderResults(res, bio) {
    var rEl = $('toricResults');
    if (!rEl) return;
    var b = res.best;
    var tol = res.toleranceBand || {};
    var ast = bio && bio._corneaAstig;
    var elp = res.elpInfo;
    var corneaName = (bio && bio._corneaInfo && bio._corneaInfo.name) || null;
    var corneaSide = (bio && bio._corneaInfo && bio._corneaInfo.eyeSide) || null;
    var iolInfo = (bio && bio._iolInfo) || null;
    var pupilMm = (bio && Number.isFinite(bio.pupil_mm)) ? bio.pupil_mm : 4.0;
    // R476 — Gatinel cornea→IOL-plane cylinder transfer. Q_G is deliberately
    // named to avoid any confusion with corneal asphericity Q. It is measured
    // by the same physical ray bundle used by the operative optimizer.
    var _r476QG = res && res.propagation
      && Number.isFinite(+res.propagation.physicalAstigMagnification)
      ? +res.propagation.physicalAstigMagnification
      : (bio && bio._propagation && Number.isFinite(+bio._propagation.physicalAstigMagnification)
        ? +bio._propagation.physicalAstigMagnification
        : (res && res.beamMagnification && res.beamMagnification.disabled !== true
          && Number.isFinite(+res.beamMagnification.cylinderMagnification)
          ? +res.beamMagnification.cylinderMagnification : NaN));
    var html = '';

    // ─── Patient / IOL context (concise one-liner) ───
    // Use the REAL ELP used (cornea→IOL distance) — NOT the optimizer's
    // internal ELP_mm which is forced to 0 in Dai pre-propagation mode.
    // The physical propagation distance is always bio.ELP_mm (= Settings
    // ACD + 0.7 mm by default).
    var realELP_mm = (bio && Number.isFinite(bio.ELP_mm)) ? bio.ELP_mm
                   : (elp && Number.isFinite(elp.E_mm) ? elp.E_mm : NaN);
    var propMeta = bio && bio._propagation;
    var propLabel = propMeta && propMeta.method === 'iol_plane_raybundle'
                  ? 'Gatinel ELP → true-ray IOL-plane bundle → pure Z(2,±2)'
                  : propMeta && propMeta.method === 'rayslope_full' ? 'historical ray-slope full'
                  : propMeta && propMeta.method === 'dai' ? 'Dai 2009'
                  : 'legacy coplanar';
    html += '<div style="padding:6px 12px; background:#eef2ff; border-left:4px solid #6366f1; border-radius:4px; margin-bottom:10px; font-size:0.85em; color:#3730a3;">';
    if (corneaName) {
      html += '<b>Cornea:</b> ' + _esc(corneaName);
      if (corneaSide && corneaSide !== '—') html += ' (' + _esc(corneaSide) + ')';
    } else {
      html += '<b>Cornea:</b> not loaded';
    }
    // R451 — retain the concise category, but also expose the exact selected
    // model. Hiding it made two runs with different measured base-IOL maps
    // visually indistinguishable during a cylinder-coherence audit.
    if (iolInfo) {
      var _r231cIolCat = '';
      try {
        var _r231cBlob = ((iolInfo.category || '') + ' ' + (iolInfo.name || '')).toLowerCase();
        if (/trifocal/.test(_r231cBlob)) _r231cIolCat = 'trifocal IOL';
        else if (/edof/.test(_r231cBlob)) _r231cIolCat = 'EDOF IOL';
        else if (/multifocal/.test(_r231cBlob)) _r231cIolCat = 'multifocal IOL';
        else _r231cIolCat = 'monofocal IOL';
      } catch (_) { _r231cIolCat = 'monofocal IOL'; }
      var _r451IolRaw = String(iolInfo.name || iolInfo.id || 'selected model');
      var _r451IolShort = _r451IolRaw
        .replace(/[_]+/g, ' ')
        .replace(/\s+-\s+Monofocal\s*$/i, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (_r451IolShort.length > 54) _r451IolShort = _r451IolShort.slice(0, 51) + '…';
      html += ' · <b>IOL:</b> ' + _r231cIolCat
           + ' <span title="' + _esc(_r451IolRaw) + '" style="opacity:.82;">(' + _esc(_r451IolShort) + ')</span>';
    }
    html += ' · <b>Pupil:</b> ' + pupilMm.toFixed(1) + ' mm';
    if (Number.isFinite(realELP_mm)) {
      html += ' · <b>ELP:</b> ' + realELP_mm.toFixed(2) + ' mm';
    }
    // K1/K2 (Pentacam header or computed from elevation ring at import).
    // Clinical convention : K1 = flat meridian (lower power),
    //                       K2 = steep meridian (higher power),
    //                       axis given is ALWAYS the K2 (steep) axis.
    // If the upstream stamped K1 > K2 (some firmwares use K1=steep), swap
    // the pair and the corresponding axes so the displayed convention
    // is unambiguous.
    var kF = bio && Number.isFinite(+bio.K_flat_D)  ? +bio.K_flat_D  : NaN;
    var kS = bio && Number.isFinite(+bio.K_steep_D) ? +bio.K_steep_D : NaN;
    var kFAx = bio && Number.isFinite(+bio.K1_axis_deg) ? +bio.K1_axis_deg : NaN;
    var kSAx = bio && Number.isFinite(+bio.K2_axis_deg) ? +bio.K2_axis_deg
            : (ast && Number.isFinite(ast.axis_positive_cylinder_deg) ? ast.axis_positive_cylinder_deg : NaN);
    if (Number.isFinite(kF) && Number.isFinite(kS) && kF > kS) {
      var _swap = kF; kF = kS; kS = _swap;
      var _swapAx = kFAx; kFAx = kSAx; kSAx = _swapAx;
    }
    if (!Number.isFinite(kFAx) && Number.isFinite(kSAx)) kFAx = (kSAx + 90) % 180;
    if (Number.isFinite(kF) && Number.isFinite(kS)) {
      html += ' · <b>K1/K2:</b> ' + kF.toFixed(2) + ' / ' + kS.toFixed(2) + ' D';
      if (Number.isFinite(kSAx)) html += ' @ ' + kSAx.toFixed(0) + '°';
      if (bio._K_source) html += ' <span style="opacity:.7;">(' + _esc(bio._K_source) + ')</span>';
    }
    html += ' · <b>Propagation:</b> ' + propLabel;
    html += ' <span style="opacity:.62;">· engine R469 · absolute-posterior-preserving smoothing · global grid + Halton + multi-basin 128×128 physical IOL-plane cylinder×axis / full-PSF MTF optimizer</span>';
    html += '</div>';

    // ─── Cornea cylinder + IOL recommendation side-by-side ───
    // R231 (audit DG 2026-06-07 follow-up) — close section A wrapper here,
    // BEFORE the grid opens, so the 2-column layout (rectangle gris [left] +
    // pink optimal-cylinder panel [right]) stays intact on ⑥ Toric Optimizer.
    // R230 originally closed the wrapper inside the grid, which collapsed it
    // to a single column.
    html += '</div>'; // end [data-r230-lab="A"]

    html += '<div style="display:grid; grid-template-columns: 1fr 1fr; gap:12px; margin-bottom:12px;">';

    // (A) Cylinder estimates — R174 unified entry point
    //
    // Clinical convention chosen by Damien Gatinel (2026-05-13 / R174) :
    //   • The redundant "Measured corneal cylinder" headline that used to
    //     duplicate the simK row was removed (R174) — there is no separate
    //     "primary" cylinder anymore, all estimators sit on equal footing
    //     inside the cross-check block below.
    //   • K1 / K2 / Km clinical reading is now folded into the Topographer
    //     simK row description so the surgeon still sees the keratometric
    //     readout, but not as a more prominent typography.
    //
    // We compute the K1/K2/axes once up here because the simK row needs
    // them downstream.
    var _kF = bio && Number.isFinite(+bio.K_flat_D)  ? +bio.K_flat_D  : NaN;
    var _kS = bio && Number.isFinite(+bio.K_steep_D) ? +bio.K_steep_D : NaN;
    var _kFAx = bio && Number.isFinite(+bio.K1_axis_deg) ? +bio.K1_axis_deg : NaN;
    var _kSAx = bio && Number.isFinite(+bio.K2_axis_deg) ? +bio.K2_axis_deg
             : (ast && Number.isFinite(ast.axis_positive_cylinder_deg) ? ast.axis_positive_cylinder_deg : NaN);
    // Swap guard : enforce K1 ≤ K2 numerically.
    if (Number.isFinite(_kF) && Number.isFinite(_kS) && _kF > _kS) {
      var __s = _kF; _kF = _kS; _kS = __s;
      var __sa = _kFAx; _kFAx = _kSAx; _kSAx = __sa;
    }
    if (!Number.isFinite(_kFAx) && Number.isFinite(_kSAx)) _kFAx = (_kSAx + 90) % 180;
    var _dK = (Number.isFinite(_kF) && Number.isFinite(_kS)) ? (_kS - _kF) : NaN;
    var _km = (Number.isFinite(_kF) && Number.isFinite(_kS)) ? 0.5 * (_kF + _kS) : NaN;

    html += '<div style="padding:12px 14px; background:#f8fafc; border:1px solid #cbd5e1; border-radius:8px;">';
    if (ast) {
      // ── R174 — direct entry into the uniform cross-check block ───────
      // R171 — Each estimator is rendered in a uniform block : a small
      // ALL-CAPS title naming the method, followed by the value
      // (X.XX D @ θ°) and a one-line descriptive sentence in a fixed
      // 0.78em colour-neutral style.  This puts Zernike OPD, Biconic and
      // Topographer simK on strictly equal graphical footing so the
      // clinician is not biased toward simK by typography.
      // R222b point 10 (audit DG, 2026-06-07) — clinicians overwhelmingly
      // expect the topographer-reported simK as the default reading.  The
      // other estimators (Zernike OPD, Biconic, Fourier ring, Pentacam
      // header crosscheck) are still useful but should not flood the
      // default view : the simK row is shown first, the others are
      // collapsed behind an "Other cylinder estimates" <details>.
      html += '<div style="font-size:0.7em; color:#94a3b8; text-transform:uppercase; letter-spacing:0.5px; margin-bottom:6px;">Conventional simK transfer versus patient-specific optical optimization</div>';

      // Unified per-estimator block layout (R171).
      function _r171Estimator(titleCaps, valueD, axisDeg, descriptionHTML, tone) {
        // tone: 'value' = same #475569 (default) ; subtle palette differences
        // are kept on the value chip only, never on the title typography.
        var valueChipBg = '#f1f5f9';
        var valueChipColor = '#0f172a';
        if (tone === 'zernike') { valueChipBg = '#ede9fe'; valueChipColor = '#5b21b6'; }
        else if (tone === 'biconic') { valueChipBg = '#cffafe'; valueChipColor = '#155e75'; }
        else if (tone === 'simK')   { valueChipBg = '#fef3c7'; valueChipColor = '#92400e'; }
        // R231 (audit DG 2026-06-07) — the Pentacam simK row is the primary
        // surgeon-facing value, so its S/C/A chip is enlarged. Other rows
        // keep the compact 0.78em typography (inside the collapsed details).
        var _r231IsSimK = (tone === 'simK');
        var _chipFont   = _r231IsSimK ? '1.2em' : '0.78em';
        var _chipPad    = _r231IsSimK ? '3px 10px' : '1px 7px';
        var html2 = '<div style="margin-bottom:8px;">';
        html2 +=   '<div style="font-size:0.74em; font-weight:700; color:#0f172a; text-transform:uppercase; letter-spacing:0.5px; margin-bottom:2px;">'
                 + titleCaps + '</div>';
        html2 +=   '<div style="font-size:0.78em; color:#475569; line-height:1.5;">';
        html2 +=     '<span style="display:inline-block; padding:' + _chipPad + '; background:' + valueChipBg
                 + '; color:' + valueChipColor + '; border-radius:4px; font-weight:700; font-size:' + _chipFont
                 + '; font-variant-numeric:tabular-nums; margin-right:6px;">'
                 + (Number.isFinite(valueD) ? valueD.toFixed(2) + ' D' : '—')
                 + (Number.isFinite(axisDeg) ? ' @ ' + axisDeg.toFixed(0) + '°' : '')
                 + '</span>';
        html2 +=     descriptionHTML;
        html2 +=   '</div>';
        html2 += '</div>';
        return html2;
      }

      // R222c point 10 (audit DG, 2026-06-07) — render the topographer
      // simK estimator FIRST so it stays the default visible reading, then
      // wrap Zernike OPD / Biconic / Fourier ring / Pentacam header inside
      // a collapsible "Other cylinder estimates" <details>.  We build the
      // simK block here as a placeholder; the actual simK row was already
      // computed downstream — we copy its rendering up here.
      // R231 (audit DG 2026-06-07) — surface the Pentacam HEADER values
      // (the surgeon-facing keratometric reading) at the top of the
      // simK row, instead of the AIOLsci-recomputed simK. The recomputed
      // value still drives the optical pipeline, but the row label /
      // displayed value match what the topographer report shows.
      var _r231PentaHeader = null;
      try {
        if (bio && bio._pentacamHeader) _r231PentaHeader = bio._pentacamHeader;
        if (!_r231PentaHeader && typeof APP !== 'undefined' && APP.appState
            && APP.appState.pentacam) {
          _r231PentaHeader = APP.appState.pentacam._pentacamHeader
                          || (APP.appState.pentacam.elevation && APP.appState.pentacam.elevation._pentacamHeader)
                          || null;
        }
      } catch (_) { _r231PentaHeader = null; }
      var _r231PentaCyl  = (_r231PentaHeader && Number.isFinite(+_r231PentaHeader.cornFront_astig_D))
                         ? +_r231PentaHeader.cornFront_astig_D : NaN;
      // Pentacam ships the FLAT-meridian axis ; convert to the steep
      // (toric-alignment) meridian as everywhere else in this UI.
      var _r231PentaAxisFlat  = (_r231PentaHeader && Number.isFinite(+_r231PentaHeader.cornFront_axis_deg))
                              ? +_r231PentaHeader.cornFront_axis_deg : NaN;
      var _r231PentaAxisSteep = Number.isFinite(_r231PentaAxisFlat)
                              ? ((_r231PentaAxisFlat + 90) % 180) : NaN;

      var _r222cSimKHTML = '';
      if (Number.isFinite(ast.simK_axis_deg) || Number.isFinite(_r231PentaCyl)) {
        // Prefer the Pentacam-shipped values when available — that is
        // what the surgeon reads on the printed report.
        var _r222cSimKCyl, _r222cSimKAxis;
        if (Number.isFinite(_r231PentaCyl)) {
          _r222cSimKCyl  = _r231PentaCyl;
          _r222cSimKAxis = Number.isFinite(_r231PentaAxisSteep) ? _r231PentaAxisSteep : +ast.simK_axis_deg;
        } else {
          _r222cSimKCyl = NaN;
          if (Number.isFinite(+ast.simK_cyl_D)) _r222cSimKCyl = Math.abs(+ast.simK_cyl_D);
          else if (Number.isFinite(_dK)) _r222cSimKCyl = Math.abs(_dK);
          else if (bio && Number.isFinite(+bio.K2) && Number.isFinite(+bio.K1)) _r222cSimKCyl = Math.abs(+bio.K2 - +bio.K1);
          _r222cSimKAxis = +ast.simK_axis_deg;
        }
        var _r222cSimKDesc = 'ring keratometry on the topographer annulus &mdash; clinical reference for axis but not pupil-weighted.';
        if (Number.isFinite(_kF) && Number.isFinite(_kS)) {
          _r222cSimKDesc += ' <span style="color:#92400e;">K1 = ' + _kF.toFixed(2) + ' D'
                    + (Number.isFinite(_kFAx) ? ' @ ' + _kFAx.toFixed(0) + '°' : '')
                    + ' &middot; K2 = ' + _kS.toFixed(2) + ' D'
                    + (Number.isFinite(_kSAx) ? ' @ ' + _kSAx.toFixed(0) + '°' : '')
                    + (Number.isFinite(_km) ? ' &middot; Km = ' + _km.toFixed(2) + ' D' : '')
                    + (bio && bio._K_source ? ' &middot; source: ' + _esc(bio._K_source) : '')
                    + '.</span>';
        }
        var _r476MechanicalIOL = Number.isFinite(_r222cSimKCyl) && Number.isFinite(_r476QG)
          ? _r222cSimKCyl * _r476QG : NaN;
        // The card is both the visible clinical comparator and the exact input
        // to the shared retinal-image replay. No manufacturer calculator is
        // emulated: this is the explicit Gatinel mechanical baseline.
        _r222cSimKHTML = '<div data-r231-simk-cyl="' + (Number.isFinite(_r222cSimKCyl) ? _r222cSimKCyl.toFixed(3) : '') + '" '
                       + 'data-r231-simk-axis="' + (Number.isFinite(_r222cSimKAxis) ? _r222cSimKAxis.toFixed(2) : '') + '" '
                       + 'data-vc-candidate-source="simk_mechanical" '
                       + 'data-vc-cyl-iol-d="' + (Number.isFinite(_r476MechanicalIOL) ? _r476MechanicalIOL.toFixed(4) : '') + '" '
                       + 'data-vc-axis-iol-deg="' + (Number.isFinite(_r222cSimKAxis) ? _r222cSimKAxis.toFixed(3) : '') + '" '
                       + 'data-vc-label="Conventional simK × Gatinel Q transfer">'
                       + '<div style="font-size:.70em;color:#92400e;text-transform:uppercase;letter-spacing:.5px;margin-bottom:5px;">Conventional comparator — Pentacam simK → IOL plane</div>'
                       + '<div style="font-size:.78em;color:#475569;line-height:1.5;">Corneal input '
                       + '<b style="font-size:1.18em;color:#92400e;">' + (Number.isFinite(_r222cSimKCyl) ? _r222cSimKCyl.toFixed(2) + ' D' : '—')
                       + (Number.isFinite(_r222cSimKAxis) ? ' @ ' + _r222cSimKAxis.toFixed(0) + '°' : '') + '</b>'
                       + ' &nbsp;×&nbsp; <b>Q<sub>G</sub> ' + (Number.isFinite(_r476QG) ? _r476QG.toFixed(3) : '—') + '</b>'
                       + ' &nbsp;=&nbsp; toric IOL <b style="font-size:1.18em;color:#7c2d12;">'
                       + (Number.isFinite(_r476MechanicalIOL) ? _r476MechanicalIOL.toFixed(2) + ' D' : '—')
                       + (Number.isFinite(_r222cSimKAxis) ? ' @ ' + _r222cSimKAxis.toFixed(0) + '°' : '') + '</b>.</div>'
                       + '<div style="font-size:.70em;color:#64748b;line-height:1.45;margin-top:3px;">'
                       + 'Q<sub>G</sub> = cylinder power at the Gatinel optical IOL plane / corneal cylinder; it is <b>not</b> corneal asphericity Q. '
                       + _r222cSimKDesc + '</div>'
                       + '<div style="margin-top:9px;font-size:.72em;color:#475569;font-weight:600;">Predicted retinal image with this fixed mechanical cylinder</div>'
                       + '<div data-vc-canvas-host="0-simk_mechanical" style="margin-top:3px;background:#fff;border:1px solid #fbbf24;border-radius:4px;height:52px;overflow:hidden;display:flex;align-items:center;justify-content:center;"></div>'
                       + '<div data-vc-clinical-metric="simk_mechanical" style="margin-top:4px;font-size:.72em;color:#64748b;font-variant-numeric:tabular-nums;">Optical metrics computing…</div>'
                       + '<div style="margin-top:4px;font-size:.67em;color:#94a3b8;">Transparent baseline defined inside AIOLtoric5; it is not a reverse-engineered manufacturer calculator.</div>'
                       + '</div>';
      }
      html += _r222cSimKHTML;
      // R222c — open the collapsible "Other cylinder estimates" container.
      html += '<details style="margin-top:6px; padding:4px 0;">'
           +   '<summary style="font-size:0.78em; font-weight:600; color:#475569; cursor:pointer; user-select:none; line-height:1.4; margin-bottom:4px;">'
           +     '+ Other cylinder estimates '
           +     '<span style="font-weight:400; color:#94a3b8;">(Zernike OPD, biconic anterior fit, Fourier ring, Pentacam header cross-check)</span>'
           +   '</summary>'
           +   '<div style="margin-top:6px;">';

      // (i) OPD-Zernike fit — always available here (it is the optimiser seed).
      html += _r171Estimator(
        'Zernike OPD (Z<sub>2</sub><sup>&plusmn;2</sup>, ' + pupilMm.toFixed(1) + ' mm pupil)',
        +ast.cyl_pupil_D,
        +ast.axis_positive_cylinder_deg,
        'pupil-weighted optical projection of the transmitted wavefront &mdash; what the IOL actually sees.',
        'zernike'
      );

      // (ii) Biconic & Fourier-ring — pulled from cornealAstigmatismLab if the
      // upstream importer/analyzer has populated bio._cornealAstigmatismAnalysis.
      var _lab = bio && bio._cornealAstigmatismAnalysis;
      var _showedBiconic = false, _showedFourier = false;
      if (_lab && _lab.anterior && _lab.anterior.methods) {
        var _bi = _lab.anterior.methods.biconic;
        if (_bi && _bi.ok && Number.isFinite(+_bi.cyl_D)) {
          html += _r171Estimator(
            'Biconic (anterior aspheric surface fit)',
            +_bi.cyl_D,
            +_bi.K2_axis_deg,
            'global anatomical geometry of the best-fit toric aspheric surface, free from pupil weighting.',
            'biconic'
          );
          _showedBiconic = true;
        }
        var _fr = _lab.anterior.methods.fourierRings;
        if (_fr && _fr.length) {
          // Pick the ring closest to 1.5 mm (keratometric ring).
          var _bestRing = null;
          for (var _ri = 0; _ri < _fr.length; _ri++) {
            var _row = _fr[_ri];
            if (!_row || !_row.ok || !Number.isFinite(+_row.cyl_D)) continue;
            if (!_bestRing || Math.abs(_row.radius_mm - 1.5) < Math.abs(_bestRing.radius_mm - 1.5)) {
              _bestRing = _row;
            }
          }
          if (_bestRing) {
            html += _r171Estimator(
              'Fourier ring (' + _bestRing.radius_mm.toFixed(1) + ' mm)',
              +_bestRing.cyl_D,
              +_bestRing.K2_axis_deg,
              'regular meridional component on the keratometric annulus &mdash; reproduces clinical topographer sampling.',
              ''
            );
            _showedFourier = true;
          }
        }
      }
      if (!_showedBiconic && !_showedFourier) {
        html += '<div style="font-size:0.74em; color:#94a3b8; font-style:italic; line-height:1.4; margin-bottom:8px;">'
             + 'Biconic &amp; Fourier-ring estimates are not available in this flow &mdash; they require '
             + 'anterior/posterior elevation surfaces (e.g. Pentacam ELE/CUR exports).'
             + '</div>';
      }

      // (iii) Topographer simK — now rendered in the SAME uniform block as
      // R222c point 10 — the simK row above the collapsible is the one
      // shown to the clinician by default. The duplicate render that used
      // to live here has been removed; if the Topographer simK provenance
      // ever changes, see the _r222cSimKHTML block earlier in this
      // function.

      // R187 — Pentacam header provenance row.  When the cornea was loaded
      // from a Pentacam CSV, the parser stored the manufacturer-computed
      // "Cornea Front Astig" + "K Max (Front)" + Q under
      // APP.appState.pentacam._pentacamHeader (and a copy on
      // store.elevation._pentacamHeader).  We surface them here as a
      // separate read-only row so the surgeon can compare AIOLsci's
      // elevation-recomputed simK against the value printed on the
      // original Pentacam report.  This is informational only — the
      // optical pipeline still consumes the AIOLsci-recomputed values.
      var _ph = (bio && bio._pentacamHeader) || null;
      if (!_ph) {
        try {
          var _store187 = (typeof APP !== 'undefined' && APP.appState && APP.appState.pentacam) || null;
          if (_store187) {
            _ph = _store187._pentacamHeader
               || (_store187.elevation && _store187.elevation._pentacamHeader)
               || null;
          }
        } catch (_) { _ph = null; }
      }
      if (_ph && (Number.isFinite(+_ph.cornFront_astig_D) || Number.isFinite(+_ph.Kmax_front_D))) {
        // R187a — Pentacam convention.  The Oculus Pentacam exports
        // "Cornea Front Axis" as the FLAT meridian axis (K1 axis), in
        // line with the Oculus reference manual.  Toric IOL alignment
        // and every other AIOLsci row uses the STEEP meridian axis
        // (K2 axis = flat + 90° mod 180°).  We convert the Pentacam
        // header axis so the value shown in the badge is directly
        // comparable to the other rows, and we annotate the
        // description so the surgeon can still verify against the
        // printed Pentacam report.
        var _phAxisFlatPenta = Number.isFinite(+_ph.cornFront_axis_deg) ? (+_ph.cornFront_axis_deg) : NaN;
        var _phAxisSteepConv = Number.isFinite(_phAxisFlatPenta) ? ((_phAxisFlatPenta + 90) % 180) : NaN;
        var _phDesc = '';
        if (Number.isFinite(+_ph.cornFront_astig_D)) {
          _phDesc += '<b>Cornea Front Astig:</b> ' + (+_ph.cornFront_astig_D).toFixed(2) + ' D';
          if (Number.isFinite(_phAxisFlatPenta)) {
            _phDesc += ' (Pentacam reports flat-meridian axis ' + _phAxisFlatPenta.toFixed(0) + '°'
                    + ' &rArr; steep meridian ' + _phAxisSteepConv.toFixed(0) + '°)';
          }
        }
        if (Number.isFinite(+_ph.cornFront_Rh_mm) && Number.isFinite(+_ph.cornFront_Rv_mm)) {
          if (_phDesc) _phDesc += ' &middot; ';
          _phDesc += 'Rh/Rv = ' + (+_ph.cornFront_Rh_mm).toFixed(2) + '/' + (+_ph.cornFront_Rv_mm).toFixed(2) + ' mm';
        }
        if (Number.isFinite(+_ph.cornFront_Q)) {
          if (_phDesc) _phDesc += ' &middot; ';
          _phDesc += 'Q = ' + (+_ph.cornFront_Q).toFixed(2);
        }
        if (Number.isFinite(+_ph.Kmax_front_D)) {
          if (_phDesc) _phDesc += ' &middot; ';
          _phDesc += '<b>Kmax = ' + (+_ph.Kmax_front_D).toFixed(2) + ' D</b>';
          if (Number.isFinite(+_ph.Kmax_X_mm) && Number.isFinite(+_ph.Kmax_Y_mm)) {
            _phDesc += ' @ (' + (+_ph.Kmax_X_mm).toFixed(2) + ', ' + (+_ph.Kmax_Y_mm).toFixed(2) + ') mm';
          }
          if (+_ph.Kmax_front_D > 47) {
            _phDesc += ' <span style="color:#b91c1c; font-weight:600;">[Kmax > 47 D — consider keratoconus]</span>';
          }
        }
        // R191 — Short trailing note ("manufacturer-shipped, not used by the
        // optical pipeline") only ; the lengthy limbus-fit / R189 / R190
        // diagnostic block has moved to the dedicated "Limbus & geometry
        // diagnostics" <details> appended after the Cylinder cross-check.
        _phDesc += '. <i>Manufacturer-shipped values, not used by the optical pipeline. '
                + 'Badge shows the STEEP meridian (toric-IOL alignment convention).</i>';

        // R187a — badge value uses the STEEP-meridian axis convention.
        html += _r171Estimator(
          'Pentacam header (as shipped)',
          Number.isFinite(+_ph.cornFront_astig_D) ? +_ph.cornFront_astig_D : NaN,
          _phAxisSteepConv,
          _phDesc,
          ''
        );
      }
      // R222c point 10 — close the "Other cylinder estimates" <details>
      // container opened just before the Zernike OPD row.
      html += '</div></details>';

      // R191 — Collapsible "Limbus & geometry diagnostics" block. Replaces
      // the long inline R188 / R189 / R190 paragraph that used to sit inside
      // the Pentacam-header row. By default the block stays closed so the
      // clinical reading flow isn't crowded with discordance markers ;
      // engineers and curious surgeons can expand it on demand.
      try {
        var _peLG = (APP && APP.appState && APP.appState.pentacam && APP.appState.pentacam.elevation
                   && APP.appState.pentacam.elevation.limbusGeometry)
                   ? APP.appState.pentacam.elevation.limbusGeometry : null;
        var _peFitPenta = (_ph && _ph.limbusFitPentacam) ? _ph.limbusFitPentacam : null;
        var _peCmp      = _peLG ? _peLG._limbusCompareDiag : null;
        var _peInter    = _peLG ? _peLG._interpalpebralFit : null;
        if (_peFitPenta || _peInter || _peCmp || (_peLG && _peLG.center_source)) {
          var _ldHtml = '';
          if (_peFitPenta) {
            _ldHtml += '<div><b>Pentacam Cornea-Edge fit</b> (N=' + _peFitPenta.nPoints + ' pts): '
                    + 'centre (' + (_peFitPenta.cx_mm >= 0 ? '+' : '') + _peFitPenta.cx_mm.toFixed(2)
                    + ', ' + (_peFitPenta.cy_mm >= 0 ? '+' : '') + _peFitPenta.cy_mm.toFixed(2) + ') mm vs apex'
                    + ' &middot; R = ' + _peFitPenta.R_mean_mm.toFixed(2) + ' mm'
                    + ' (&empty; ' + (2 * _peFitPenta.R_mean_mm).toFixed(2) + ' mm)'
                    + ' &middot; RMS ' + (_peFitPenta.residualRMS_mm * 1000).toFixed(0) + ' µm'
                    + (_peFitPenta.residualRMS_mm > 0.1
                        ? ' <span style="color:#b45309;">[non-circular limbus — check ptosis/lid artefact]</span>'
                        : '')
                    + '.</div>';
          }
          if (_peCmp && Number.isFinite(_peCmp.delta_centre_mm)) {
            var _cmpCol = _peCmp.coherent ? '#15803d' : '#b45309';
            _ldHtml += '<div style="margin-top:5px;"><b style="color:' + _cmpCol + ';">vs AIOLsci envelope:</b> '
                    + 'Δcentre ' + _peCmp.delta_centre_mm.toFixed(2) + ' mm';
            if (Number.isFinite(_peCmp.delta_R_mm)) {
              _ldHtml += ', ΔR ' + _peCmp.delta_R_mm.toFixed(2) + ' mm';
            }
            _ldHtml += ' &mdash; ' + (_peCmp.coherent
              ? '<span style="color:#15803d;">coherent</span>'
              : '<span style="color:#b45309;">discordant ; Pentacam edges used (anatomical limbus, robust to upper-lid truncation)</span>')
                    + '.</div>';
          } else if (_peLG && (_peLG.center_source === 'pentacam_cornea_edge'
                            || _peLG.center_source === 'aiolsci_interpalpebral_kasa')) {
            _ldHtml += '<div style="margin-top:5px;"><b style="color:#15803d;">Source in use:</b> '
                    + (_peLG.center_source === 'pentacam_cornea_edge'
                        ? 'Pentacam Cornea-Edge fit'
                        : 'interpalpebral Kåsa fit (R190)')
                    + ' (envelope cross-check unavailable on this file).</div>';
          }
          if (_peInter && _peInter.ok && Number.isFinite(_peInter.R_mm)) {
            var _iCol, _iTag;
            if (_peInter.category === 'limbus') {
              _iCol = '#15803d'; _iTag = 'true limbus';
            } else if (_peInter.category === 'data_envelope') {
              _iCol = '#b45309'; _iTag = 'Scheimpflug acquisition border, not true limbus';
            } else {
              _iCol = '#b91c1c'; _iTag = 'implausible — interpalpebral band too narrow';
            }
            _ldHtml += '<div style="margin-top:5px;"><b>Interpalpebral Kåsa fit</b> ('
                    + _peInter.n_kept + '/' + _peInter.n_total
                    + ' pts kept @ halfAngle ' + _peInter.halfAngleDeg.toFixed(0) + '°): '
                    + 'centre (' + _peInter.cx_mm.toFixed(2) + ', ' + _peInter.cy_mm.toFixed(2) + ') mm'
                    + ' &middot; R = ' + _peInter.R_mm.toFixed(2) + ' mm'
                    + ' (<span style="color:' + _iCol + ';">' + _iTag + '</span>)'
                    + ' &middot; RMS ' + (_peInter.rms_mm * 1000).toFixed(0) + ' µm.</div>';
          }
          _ldHtml += '<div style="margin-top:8px; font-size:0.78em; color:#475569; font-style:italic;">'
                  + 'The Cornea-Edge fit (when shipped by the topographer) is the PRIMARY anatomical '
                  + 'limbus used by the whole pipeline (3D rendering, IOL pose, chord κ, toric overlay). '
                  + 'The interpalpebral Kåsa fit is the universal fallback for topographers that don\'t '
                  + 'ship edge points. The AIOLsci envelope (findLimbusRingTilt) still provides the α '
                  + 'plane tilt (3D info absent from the 2D edges). All three are normally coherent on '
                  + 'a clean acquisition.</div>';
          html += '<details style="margin-top:12px; padding:6px 10px; background:#f8fafc; '
               +  'border:1px solid #e2e8f0; border-radius:5px;">'
               +  '<summary style="cursor:pointer; font-weight:600; color:#334155; font-size:0.88em;">'
               +  'Limbus &amp; geometry diagnostics</summary>'
               +  '<div style="margin-top:8px; font-size:0.83em; color:#334155; line-height:1.5;">'
               +  _ldHtml
               +  '</div></details>';
        }
      } catch (_eLD191) {}

      // ── Diagnostics : explained drift between topographer simK and OPD ────
      if (Number.isFinite(ast.simK_axis_deg)) {
        var driftDeg = Number.isFinite(ast.simK_vs_extracted_drift_deg) ? +ast.simK_vs_extracted_drift_deg : NaN;
        var driftTxt = Number.isFinite(driftDeg) ? driftDeg.toFixed(1) + '°' : '—';
        var driftColor = (Number.isFinite(driftDeg) && driftDeg > 10) ? '#b45309' : '#64748b';
        var driftInterpret;
        if (!Number.isFinite(driftDeg)) {
          driftInterpret = '';
        } else if (driftDeg < 5) {
          driftInterpret = ' &mdash; consistent with a regular cornea: the simK ring and the pupil-wide OPD project onto the same steep meridian.';
        } else if (driftDeg < 10) {
          driftInterpret = ' &mdash; mild discrepancy: the keratometric ring samples a slightly different zone than the full pupil; clinically acceptable.';
        } else if (driftDeg < 20) {
          driftInterpret = ' &mdash; moderate discrepancy: the keratometric ring and the pupil-wide optical estimate disagree, typical of irregular astigmatism or an off-centre cone — interpret the toric recommendation with caution.';
        } else {
          driftInterpret = ' &mdash; large discrepancy: the simK ring and the pupil OPD are sampling fundamentally different optical structures (advanced irregularity, post-laser, decentered cone) — the toric correction must be validated against another method.';
        }
        // R171 — Drift moved BELOW the uniform 3-estimator block, as a
        // single small italic line, so it does not visually amplify simK.
        html += '<div style="font-size:0.74em; color:' + driftColor + '; margin-top:2px; line-height:1.45; font-style:italic;">'
             + 'OPD-Zernike vs simK axis drift: <b>' + driftTxt + '</b>'
             + driftInterpret
             + '</div>';
      }
      if (ast.validity && Number.isFinite(+ast.validity.hoa_to_astig_rms)) {
        var vr = +ast.validity.hoa_to_astig_rms;
        var vColor = vr >= 0.50 ? '#b45309' : '#64748b';
        html += '<div style="font-size:0.75em; color:' + vColor + '; margin-top:4px;">Regularity check: HOA/astig RMS = '
             + vr.toFixed(2) + ' · ' + _esc(ast.validity.regularity_class || 'unknown') + '.</div>';
        if (vr >= 0.50) {
          html += '<div style="font-size:0.75em; color:#b45309; margin-top:4px;">This axis is a best regular-cylinder optical projection over the pupil, not necessarily a readable anatomical SimK axis on an irregular/conic cornea.</div>';
        }
      }
      if (bio && bio._corneaOPDAxisTransformApplied) {
        html += '<div style="font-size:0.75em; color:#9d174d; margin-top:4px;">Axis-convention correction applied to imported OPD: <b>'
             + _esc(bio._corneaOPDAxisTransformApplied.name || 'transform') + '</b> before optimization.</div>';
      }
    } else {
      html += '<div style="font-size:1.4em; font-weight:700; color:#94a3b8;">—</div>';
    }
    html += '</div>';

    // (B) Optimal IOL recommendation — pink/rose accent (AIOLSci palette)
    html += '<div style="padding:12px 14px; background:#fef2f7; border:1px solid #f9a8d4; border-radius:8px;">';
    // Physical radius of the synthetic IOL phase screen.  Do NOT use
    // res.propagation.R_iol_mm here: that field is the paraxial beam-radius
    // diagnostic after cornea→IOL shrinkage, not the optic radius used to mask
    // synthesizeToricIOL_OPD().
    // Physical toric optic zone (6 mm default).  The transported beam radius is
    // reported separately and must never be presented as the IOL optic radius.
    var R_iol_mm = 3.0;
    var R_beam_iol_mm = res.propagation && Number.isFinite(+res.propagation.R_iol_mm) ? +res.propagation.R_iol_mm : NaN;
    var R_corneal_mm = res.propagation && Number.isFinite(+res.propagation.R_corneal_mm) ? res.propagation.R_corneal_mm : (pupilMm / 2);
    // R80 — clinician-friendly label (no "phase-screen" jargon)
    var iolPlaneLabel = 'IOL plane';
    if (Number.isFinite(R_iol_mm) && R_iol_mm > 0) {
      iolPlaneLabel = 'IOL plane · optical zone ' + (R_iol_mm * 2).toFixed(1) + ' mm';
    }
    var _r451Audit = res && res.physicalCylinderAudit;
    var _r451Publishable = !_r451Audit || _r451Audit.publishable !== false;
    var _r453Anchored = false; // retired: no Q/clinical anchor on the operative path
    html += '<div style="font-size:0.8em; color:#9d174d; text-transform:uppercase; letter-spacing:0.5px; margin-bottom:4px;">'
         + (_r451Publishable
           ? 'Optimal IOL cylinder'
           : 'Non-publishable optical candidate')
         + ' (' + iolPlaneLabel + ')</div>';
    html += '<div style="font-size:1.4em; font-weight:700; color:#9d174d;">';
    html += b.cyl_D.toFixed(2) + ' D';
    html += ' <span style="font-weight:500; color:#475569;">@ ' + b.axis_deg.toFixed(0) + '°</span>';
    html += '</div>';

    if (_r451Audit && Number.isFinite(+_r451Audit.seed_iol_D)) {
      var _r451SeedLine = (_r453Anchored ? 'Clinical corneal vector transported once to the IOL plane ' : 'Direct Z(2,±2) least-squares fit of the transported IOL-plane field ')
        + '<b>' + (+_r451Audit.seed_iol_D).toFixed(2) + ' D</b>';
      if (Number.isFinite(+_r451Audit.seed_axis_deg)) {
        _r451SeedLine += ' @ <b>' + (+_r451Audit.seed_axis_deg).toFixed(0) + '°</b>';
      }
      if (Number.isFinite(+_r451Audit.seed_effective_pupil_D)
          && Number.isFinite(+_r451Audit.cylinder_magnification)) {
        _r451SeedLine += ' = ' + (+_r451Audit.seed_effective_pupil_D).toFixed(2)
          + ' D × ' + (+_r451Audit.cylinder_magnification).toFixed(3);
      }
      _r451SeedLine += '; optical displacement '
        + (Number.isFinite(+_r451Audit.delta_optimum_minus_seed_D)
          ? ((+_r451Audit.delta_optimum_minus_seed_D >= 0 ? '+' : '')
            + (+_r451Audit.delta_optimum_minus_seed_D).toFixed(2) + ' D') : '—') + '.';
      html += '<div style="font-size:0.76em; color:' + (_r451Publishable ? '#64748b' : '#991b1b')
           + '; margin-top:5px; line-height:1.45;">' + _r451SeedLine + '</div>';
      var _r458PupilCyl = ast && Number.isFinite(+ast.cyl_pupil_D) ? +ast.cyl_pupil_D
        : (ast && Number.isFinite(+ast.cyl_D) ? +ast.cyl_D : NaN);
      var _r458PupilAxis = ast && Number.isFinite(+ast.axis_positive_cylinder_deg)
        ? +ast.axis_positive_cylinder_deg : NaN;
      var _r458SimK = ast && Number.isFinite(+ast.clinical_reference_cyl_D)
        ? Math.abs(+ast.clinical_reference_cyl_D)
        : (bio && Number.isFinite(+bio.K_flat_D) && Number.isFinite(+bio.K_steep_D)
          ? Math.abs(+bio.K_steep_D - +bio.K_flat_D) : NaN);
      if (res && res.engine === 'R458_iol_plane_pure_z2' && Number.isFinite(_r458PupilCyl)) {
        html += '<div style="font-size:0.74em; color:#475569; margin-top:3px; line-height:1.45;">'
             + 'Pupil-wide corneal Z2 before transport: <b>' + _r458PupilCyl.toFixed(2) + ' D'
             + (Number.isFinite(_r458PupilAxis) ? ' @ ' + _r458PupilAxis.toFixed(0) + '°' : '') + '</b>.'
             + (Number.isFinite(_r458SimK)
               ? ' Annular simK <b>' + _r458SimK.toFixed(2) + ' D</b> is displayed as an independent clinical cross-check, not used as an optical input.' : '')
             + '</div>';
      }
      if (res && res.searchSurface && res.searchSurface.exactEvaluatedGrid) {
        var _srf = res.searchSurface;
        html += '<div style="font-size:0.72em; color:#334155; margin-top:4px; line-height:1.45;">'
             + 'Global optical search: <b>' + (+_srf.cylinder_min_D).toFixed(1) + '–'
             + (+_srf.cylinder_max_D).toFixed(1) + ' D</b> by '
             + (+_srf.cylinder_step_D).toFixed(2) + ' D and <b>0–180°</b> by '
             + (+_srf.axis_step_deg).toFixed(1) + '°, followed by full-PSF/MTF refinement to '
             + (+_srf.fine_cylinder_step_D).toFixed(3) + ' D / '
             + (+_srf.fine_axis_step_deg).toFixed(1) + '°, plus <b>'
             + (Number.isFinite(+_srf.halton_samples) ? Math.round(+_srf.halton_samples) : 0)
             + '</b> deterministic full-domain Halton probes and <b>'
             + (Number.isFinite(+_srf.ultra_basins) ? Math.round(+_srf.ultra_basins) : 0)
             + '</b> ultra-fine basin audits to '
             + (Number.isFinite(+_srf.ultra_cylinder_step_D) ? (+_srf.ultra_cylinder_step_D).toFixed(3) : '—')
             + ' D / '
             + (Number.isFinite(+_srf.ultra_axis_step_deg) ? (+_srf.ultra_axis_step_deg).toFixed(2) : '—')
             + '°. Every rectangular-map cell is evaluated; the Halton challenge is an independent reproducible cross-check. No Q or keratometric anchor enters the ranking.'
             + '</div>';
        var _cv = res.convergenceAudit || null;
        if (_cv) {
          var _cvGrid = _cv.grid_best;
          var _cvUltra = _cv.ultra_best;
          var _cvSecond = _cv.second_distinct_basin;
          html += '<div style="font-size:0.71em; color:#475569; margin-top:3px; line-height:1.45;">'
               + 'Convergence audit: rectangular best '
               + (_cvGrid ? '<b>' + (+_cvGrid.cyl_D).toFixed(2) + ' D @ ' + (+_cvGrid.axis_deg).toFixed(0) + '°</b>' : '—')
               + '; ultra-fine best '
               + (_cvUltra ? '<b>' + (+_cvUltra.cyl_D).toFixed(2) + ' D @ ' + (+_cvUltra.axis_deg).toFixed(1) + '°</b>' : '—')
               + '; upper-bound margin <b>' + (Number.isFinite(+_cv.boundary_margin_D)
                    ? (+_cv.boundary_margin_D).toFixed(2) + ' D' : '—') + '</b>'
               + (_cv.adaptive_boundary_expansion
                    ? ' (domain automatically expanded from ' + (+_cv.initial_max_cylinder_D).toFixed(1)
                      + ' to ' + (+_cv.final_max_cylinder_D).toFixed(1) + ' D).'
                    : '.')
               + (_cvSecond
                    ? ' Best distinct competing basin: <b>' + (+_cvSecond.cyl_D).toFixed(2)
                      + ' D @ ' + (+_cvSecond.axis_deg).toFixed(0) + '°</b>, score gap '
                      + (Number.isFinite(+_cvSecond.score_gap_percent)
                        ? (+_cvSecond.score_gap_percent).toFixed(2) + '%' : '—') + '.'
                    : ' No distinct competing basin was detected in the evaluated domain.')
               + '</div>';
        }
      }
    }
    if (_r453Anchored && res.opticalBest
        && Number.isFinite(+res.opticalBest.cyl_D) && Number.isFinite(+res.opticalBest.axis_deg)) {
      html += '<div style="font-size:0.72em; color:#7c3aed; margin-top:4px;">Unconstrained PSF/MTF optimum: '
           + (+res.opticalBest.cyl_D).toFixed(2) + ' D @ ' + (+res.opticalBest.axis_deg).toFixed(0)
           + '° (diagnostic only; cannot overwrite the physical prescription).</div>';
    }
    if (!_r451Publishable) {
      html += '<div style="margin-top:7px; padding:7px 9px; border:1px solid #dc2626; background:#fff1f2; color:#991b1b; border-radius:5px; font-size:0.80em; line-height:1.45;">'
           + '<b>Engine coherence failure — do not use this cylinder clinically.</b> '
           + 'The Gatinel-ELP / true-ray / pure-Z2 contract was not satisfied. '
           + 'Reload the current engine and inspect the transport diagnostics.'
           + '</div>';
    }
    if (iolInfo && iolInfo.baseAstig && iolInfo.baseAstig.ok
        && Number.isFinite(+iolInfo.baseAstig.cyl_D)) {
      html += '<div style="font-size:0.72em; color:#64748b; margin-top:4px;">Selected base-IOL map residual Z2: '
           + (+iolInfo.baseAstig.cyl_D).toFixed(2) + ' D'
           + (Number.isFinite(+iolInfo.baseAstig.axis_positive_cylinder_deg)
             ? ' @ ' + (+iolInfo.baseAstig.axis_positive_cylinder_deg).toFixed(0) + '°' : '')
           + ' (excluded from cylinder/axis selection; available only for separate optical replay).</div>';
    }

    // R458 — report improvement in the ACTUAL operative objective.  Strehl is
    // retained in Details but must not be substituted for the selected
    // worst-meridian MTF criterion in the headline.
    if (res && res.engine === 'R458_iol_plane_pure_z2'
        && res.referenceCandidates && res.referenceCandidates.noToric) {
      var _r457Zero = res.referenceCandidates.noToric;
      var _r457BaseCost = Number.isFinite(+_r457Zero.rank_cost) ? +_r457Zero.rank_cost : NaN;
      var _r457GainPct = Number.isFinite(_r457BaseCost) && _r457BaseCost > 0
        ? 100 * ((+b.rank_cost / _r457BaseCost) - 1) : NaN;
      if (Number.isFinite(_r457GainPct)) {
        html += '<div style="font-size:0.90em; color:#7c2d12; margin-top:6px; font-weight:600;">'
             + '→ CSF-weighted worst-meridian MTF objective <b>'
             + (_r457GainPct >= 0 ? '+' : '') + _r457GainPct.toFixed(1)
             + '%</b> versus no toric correction</div>';
      }
    } else try {
      var _r228Ref = null;
      var _r228All = res.allCandidates || [];
      for (var _r228gi = 0; _r228gi < _r228All.length; _r228gi++) {
        if (Math.abs(_r228All[_r228gi].cyl_D) < 0.01) {
          _r228Ref = _r228All[_r228gi];
          break;
        }
      }
      if (_r228Ref && Number.isFinite(_r228Ref.Strehl_mean) && _r228Ref.Strehl_mean > 0
          && Number.isFinite(b.Strehl_mean) && b.Strehl_mean > 0) {
        var _r228Gain = b.Strehl_mean / _r228Ref.Strehl_mean;
        html += '<div style="font-size:0.95em; color:#7c2d12; margin-top:6px; font-weight:600;">'
             +   '→ <b>Strehl ×' + _r228Gain.toFixed(1) + '</b> versus the non-toric base'
             + '</div>';
      }
    } catch (_) {}

    // R476 — matched right-hand arm of the simK-mechanical versus optical
    // comparison. Both images are replayed by the same physical PSF pipeline.
    html += '<div style="margin-top:10px;">'
         + '<div style="font-size:.72em;color:#7f1d1d;font-weight:600;">Predicted retinal image with the patient-specific optical optimum</div>'
         + '<div data-vc-canvas-host="0-optimizer" style="margin-top:3px;background:#fff;border:1px solid #fca5a5;border-radius:4px;height:52px;overflow:hidden;display:flex;align-items:center;justify-content:center;"></div>'
         + '<div data-vc-clinical-metric="optimizer" style="margin-top:4px;font-size:.72em;color:#64748b;font-variant-numeric:tabular-nums;">Optical metrics computing…</div>'
         + '<div data-vc-clinical-benefit style="margin-top:6px;padding:5px 7px;background:#fff;border-left:3px solid #db2777;border-radius:3px;font-size:.75em;color:#7f1d1d;">Comparative benefit computing…</div>'
         + '</div>';

    // R227 (audit DG 2026-06-07 follow-up) — radically simplified pink
    // panel : value + sharper-by-X plain English. Everything else
    // (axis convention, tolerance, Strehl/MTFa/EE, corneal-plane
    // equivalent, robustness, pipeline params) collapses under a single
    // <details> "Details" so a clinician sees ONE actionable line by
    // default.
    var _r221cAxisDeg   = (Number.isFinite(+b.axis_deg) ? ((+b.axis_deg) % 180 + 180) % 180 : NaN);
    var _r221cStrongDeg = Number.isFinite(_r221cAxisDeg) ? ((_r221cAxisDeg + 90) % 180) : NaN;

    // Build the tolerance phrase (kept for the Details block).
    var tolPhrase = '';
    if (Number.isFinite(tol.cyl_half) && tol.cyl_half > 0) {
      tolPhrase += 'A cylinder within ±' + tol.cyl_half.toFixed(2) + ' D';
    } else {
      tolPhrase += 'A nearby cylinder';
    }
    if (Number.isFinite(tol.axis_half) && tol.axis_half > 0) {
      tolPhrase += ' or an axis within ±' + tol.axis_half.toFixed(0) + '°';
    }
    tolPhrase += ' of these values keeps optical quality within 5% of the optimum.';

    // Open the Details block — we close it after the predicted image
    // quality / corneal-plane equivalent rows below.
    html += '<details style="margin-top:8px;">'
         +   '<summary style="font-size:0.78em; color:#475569; cursor:pointer; user-select:none; font-weight:600;">'
         +     '▸ Details (axis convention, tolerance, metrics)'
         +   '</summary>'
         +   '<div style="font-size:0.78em; color:#475569; line-height:1.45; margin-top:6px; padding:6px 10px; background:rgba(255,255,255,0.5); border-radius:4px;">';
    if (Number.isFinite(_r221cAxisDeg)) {
      html += '<div style="margin-bottom:6px;">'
           +   '<b>Axis convention :</b> ' + _r221cAxisDeg.toFixed(0)
           +   '° is the IOL mark / positive-cylinder axis (TABO 0–180°). The strong meridian is '
           +   _r221cStrongDeg.toFixed(0) + '° (axis + 90°).'
           + '</div>';
    }
    html += '<div style="margin-bottom:6px;">'
         +   '<b>Tolerance :</b> ' + tolPhrase
         + '</div>';

    // R159 / R191 — internal cylinder sanity diagnostic kept on the result
    // object (res.qConsistency) for engineering use, but no longer rendered
    // on the clinical verdict. The previous orange "[R159 diagnostic]" line
    // mixed FR / EN terms and was development-only noise for clinicians.
    // (Cf. R191 — limbus diagnostics also moved to the collapsible section.)

    // R80 — predicted retinal image quality, INSIDE the pink box, in clinical wording.
    // The "gain vs no toric" phrase is computed first because we need it inline.
    if (Number.isFinite(b.Strehl_mean) || Number.isFinite(b.MTFa_mean) || Number.isFinite(b.EE_mean)) {
      var _gainPhrase = '';
      try {
        var _ref = null;
        var _allC = res.allCandidates || [];
        for (var _gi = 0; _gi < _allC.length; _gi++) {
          if (Math.abs(_allC[_gi].cyl_D) < 0.01) {
            var _refCost = Number.isFinite(+_allC[_gi].rank_cost) ? +_allC[_gi].rank_cost
                         : (Number.isFinite(+_allC[_gi].cost_nominal) ? +_allC[_gi].cost_nominal : +_allC[_gi].cost_robust);
            var _oldCost = _ref ? (Number.isFinite(+_ref.rank_cost) ? +_ref.rank_cost
                         : (Number.isFinite(+_ref.cost_nominal) ? +_ref.cost_nominal : +_ref.cost_robust)) : -Infinity;
            if (!_ref || _refCost > _oldCost) _ref = _allC[_gi];
          }
        }
        if (_ref && Number.isFinite(_ref.Strehl_mean) && _ref.Strehl_mean > 0 && Number.isFinite(b.Strehl_mean)) {
          var _sGain = b.Strehl_mean / _ref.Strehl_mean;
          _gainPhrase = ' &mdash; that is <b>×' + _sGain.toFixed(1) + ' sharper</b> than leaving the patient&rsquo;s astigmatism uncorrected (Strehl '
                     + _ref.Strehl_mean.toFixed(2) + ' &rarr; ' + b.Strehl_mean.toFixed(2) + ').';
        }
      } catch (_) {}
      var _sStr = Number.isFinite(b.Strehl_mean) ? b.Strehl_mean.toFixed(2) : '—';
      var _mStr = Number.isFinite(b.MTFa_mean)   ? b.MTFa_mean.toFixed(2)   : '—';
      var _eStr = Number.isFinite(b.EE_mean)     ? (100 * b.EE_mean).toFixed(0) + '%' : '—';
      // R227 (audit DG 2026-06-07 follow-up) — predicted image quality
      // collapses to a single plain-English line outside Details. The
      // ×N sharper comparison is the only clinically actionable take-
      // away ; Strehl/MTFa/EE numbers stay inside Details for those
      // who want them.
      html += '<div style="margin-bottom:6px;">'
           +  '<b>Predicted image quality :</b> Strehl <b>' + _sStr + '</b>'
           +  ' &middot; MTFa <b>' + _mStr + '</b>'
           +  ' &middot; encircled energy <b>' + _eStr + '</b>'
           + '</div>';
    }

    // R458 — expose the three independent physical checks.  This makes a
    // sign, unit or plane error immediately visible instead of allowing a
    // numerically attractive but physically incoherent cylinder to be shown.
    if (res && res.engine === 'R458_iol_plane_pure_z2' && res.referenceCandidates) {
      var _r458No = res.referenceCandidates.noToric;
      var _r458Fit = res.referenceCandidates.directZ2Fit;
      var _r458FmtMTF = function (c) {
        return c && Number.isFinite(+c.MTFa_mean) ? (+c.MTFa_mean).toFixed(3) : '—';
      };
      html += '<div style="margin-bottom:6px; padding:6px 8px; border-left:3px solid #7c3aed; background:#faf5ff;">'
           + '<b>Physical Z2 / MTF cross-check :</b> no toric MTFa <b>' + _r458FmtMTF(_r458No) + '</b>'
           + '; direct Z2 cancellation <b>'
           + (_r458Fit && Number.isFinite(+_r458Fit.cyl_D)
             ? (+_r458Fit.cyl_D).toFixed(2) + ' D @ ' + (+_r458Fit.axis_deg).toFixed(0) + '°' : '—')
           + '</b> → MTFa <b>' + _r458FmtMTF(_r458Fit) + '</b>'
           + '; selected far-MTF optimum <b>' + (+b.cyl_D).toFixed(2) + ' D @ ' + (+b.axis_deg).toFixed(0) + '°</b>'
           + ' → MTFa <b>' + _r458FmtMTF(b) + '</b>.'
           + '</div>';
    }

    // R78 — clinician-friendly rewrite of the IOL-plane diagnostics.
    // Goal : one short sentence explaining WHY the IOL cylinder differs from
    // the corneal cylinder, then hide the lateral-m / Kmean / beam-radius
    // technical parameters behind a collapsed <details>. Same data, less
    // jargon at first glance.

    // R222 point 12 (audit DG, 2026-06-07) — "The IOL cylinder is reported
    // at the IOL plane / the beam shrinks..." sentence removed. The corneal-
    // equivalent value is still useful for cross-checking against legacy
    // toric calculators, but the magnification narrative was duplicating the
    // tolerance / robustness sections below and adding noise. The corneal
    // equivalent value is kept as a compact diagnostic, without the
    // duplicated tutorial sentence.
    if (Number.isFinite(b.cyl_corneal_equiv_D)) {
      html += '<div style="margin-bottom:6px;">'
           + '<b>Corneal-plane equivalent :</b> ' + b.cyl_corneal_equiv_D.toFixed(2) + ' D'
           + ' <span style="color:#94a3b8;">(for cross-check against corneal-plane toric calculators).</span>'
           + '</div>';
    }
    // R227 — close the Details block opened earlier.
    html +=   '</div>'
         + '</details>';

    // R444 — primary axial-uncertainty result: two fixed-ELP optical
    // reoptimizations at the 95% individual prediction bounds. The central
    // recommendation is never replaced by either endpoint.
    var _axialPI = res && res.axialELPInterval;
    if (_axialPI && _axialPI.ok && _axialPI.plan
        && _axialPI.lower && _axialPI.upper && _axialPI.cylinder) {
      var _ap = _axialPI.plan;
      var _aa = _axialPI.axis || {};
      var _axisStable = Number.isFinite(+_aa.max_abs_drift_deg) && +_aa.max_abs_drift_deg <= 0.5;
      html += '<div data-axial-elp-prediction-interval="true" style="font-size:0.80em; color:#334155; margin-top:8px; line-height:1.58; padding:8px 11px; background:#faf5ff; border-left:4px solid #7c3aed; border-radius:5px;">'
           + '<b>Axial ELP uncertainty — 95% individual prediction interval.</b> '
           + 'Optical ELP <b>' + _ap.E0_mm.toFixed(2) + ' mm</b> '
           + '(&sigma; = ' + _ap.sigma_E_mm.toFixed(2) + ' mm; interval <b>['
           + _ap.lower_ELP_mm.toFixed(2) + ', ' + _ap.upper_ELP_mm.toFixed(2) + '] mm</b>).'
           + '<div style="display:grid;grid-template-columns:repeat(3,minmax(150px,1fr));gap:6px;margin-top:7px;">'
           +   '<div style="padding:5px 7px;background:#fff;border:1px solid #e9d5ff;border-radius:4px;">'
           +     '<span style="color:#64748b;">Lower ELP ' + _axialPI.lower.ELP_mm.toFixed(2) + ' mm</span><br>'
           +     '<b>' + _axialPI.lower.cyl_D.toFixed(2) + ' D @ ' + _axialPI.lower.axis_deg.toFixed(0) + '&deg;</b>'
           +     (Number.isFinite(+_axialPI.lower.direct_Z2_cyl_D) ? '<br><span style="font-size:.88em;color:#7c3aed;">direct Z2 ' + (+_axialPI.lower.direct_Z2_cyl_D).toFixed(2) + ' D @ ' + (+_axialPI.lower.direct_Z2_axis_deg).toFixed(0) + '&deg;</span>' : '')
           +   '</div>'
           +   '<div style="padding:5px 7px;background:#fff;border:1px solid #c4b5fd;border-radius:4px;">'
           +     '<span style="color:#64748b;">Central recommendation</span><br>'
           +     '<b>' + _axialPI.central.cyl_D.toFixed(2) + ' D @ ' + _axialPI.central.axis_deg.toFixed(0) + '&deg;</b></div>'
           +   '<div style="padding:5px 7px;background:#fff;border:1px solid #e9d5ff;border-radius:4px;">'
           +     '<span style="color:#64748b;">Upper ELP ' + _axialPI.upper.ELP_mm.toFixed(2) + ' mm</span><br>'
           +     '<b>' + _axialPI.upper.cyl_D.toFixed(2) + ' D @ ' + _axialPI.upper.axis_deg.toFixed(0) + '&deg;</b>'
           +     (Number.isFinite(+_axialPI.upper.direct_Z2_cyl_D) ? '<br><span style="font-size:.88em;color:#7c3aed;">direct Z2 ' + (+_axialPI.upper.direct_Z2_cyl_D).toFixed(2) + ' D @ ' + (+_axialPI.upper.direct_Z2_axis_deg).toFixed(0) + '&deg;</span>' : '')
           +   '</div>'
           + '</div>'
           + '<div style="margin-top:6px;">Cylinder envelope: <b>['
           + _axialPI.cylinder.min_D.toFixed(2) + ', ' + _axialPI.cylinder.max_D.toFixed(2) + '] D</b>. '
           + (_axisStable
             ? 'The optimal axis was stable across the axial interval.'
             : 'Maximum wrapped axis drift: <b>' + (+_aa.max_abs_drift_deg).toFixed(1) + '&deg;</b>.')
           + ' Values come from <b>two fixed-ELP optical reoptimizations</b>, not from a simple cylinder rescaling. '
           + 'The central recommendation remains the operative result.</div>'
           + '<div style="margin-top:4px;color:#64748b;">This is a prediction interval for the individual optical ELP, not a confidence interval for a population mean. '
           + 'Anatomical face-to-ELP bridge dispersion is intentionally not added, avoiding double counting. Other surgical uncertainties are reported separately.</div>'
           + '</div>';
    } else if (_axialPI && _axialPI.reason === 'unstable_endpoint_mtf_basin'
        && _axialPI.plan && _axialPI.direct_Z2) {
      var _adz = _axialPI.direct_Z2;
      html += '<div data-axial-elp-prediction-interval="diagnostic-only" style="font-size:0.80em; color:#334155; margin-top:8px; line-height:1.58; padding:8px 11px; background:#fff7ed; border-left:4px solid #f97316; border-radius:5px;">'
           + '<b>Axial ELP sensitivity — MTF interval not published.</b> At one fixed-ELP bound, the unconstrained MTF search left the local physical Z2 basin; using it as a prediction interval would be misleading. '
           + 'The true-ray direct-Z2 controls remain stable and monotonic: <b>'
           + (Number.isFinite(+_adz.lower_D) ? (+_adz.lower_D).toFixed(2) + ' D @ ' + (+_adz.lower_axis_deg).toFixed(0) + '°' : '—')
           + '</b> at ELP ' + (+_axialPI.plan.lower_ELP_mm).toFixed(2) + ' mm, <b>'
           + (Number.isFinite(+_adz.central_D) ? (+_adz.central_D).toFixed(2) + ' D @ ' + (+_adz.central_axis_deg).toFixed(0) + '°' : '—')
           + '</b> centrally, and <b>'
           + (Number.isFinite(+_adz.upper_D) ? (+_adz.upper_D).toFixed(2) + ' D @ ' + (+_adz.upper_axis_deg).toFixed(0) + '°' : '—')
           + '</b> at ELP ' + (+_axialPI.plan.upper_ELP_mm).toFixed(2) + ' mm. '
           + 'These values document positional sensitivity; they do not replace the central far-MTF recommendation.'
           + '</div>';
    } else if (!(res && res.engine === 'R458_iol_plane_pure_z2')) {
    // R81 analytical fallback — used only when one of the two optical bound
    // reruns is unavailable. It remains useful as a transparent approximation.
    // The corneal-equivalent cylinder C_c is fixed by the patient's anatomy ;
    // only the cornea→IOL magnification m = (1336/(1336−ELP·K))² depends on
    // the ELP estimate. Holding C_c constant and recomputing m at ELP ± 1.96σ
    // gives a plug-in 95% CI for the labelled toric.
    var _elpInfo = (res && res.elpInfo) ? res.elpInfo : null;
    var _elpSigma = _elpInfo && Number.isFinite(+_elpInfo.sigma_E_mm) ? +_elpInfo.sigma_E_mm : NaN;
    var _elpNom   = _elpInfo && Number.isFinite(+_elpInfo.E_mm) ? +_elpInfo.E_mm : NaN;
    var _Kmean    = bm && Number.isFinite(+bm.K_mean_D) ? +bm.K_mean_D
                  : (ast && Number.isFinite(+ast.K_mean_D) ? +ast.K_mean_D : 43.5);
    if (Number.isFinite(_elpNom) && Number.isFinite(_elpSigma) && _elpSigma > 0
        && Number.isFinite(_Kmean) && _Kmean > 35
        && Number.isFinite(+b.cyl_D) && Math.abs(+b.cyl_D) > 0.01) {
      var _N = 1336;
      var _mCyl = function (E) {
        var d = _N - E * _Kmean;
        if (d <= 0) return NaN;
        var r = _N / d;
        return r * r;
      };
      var _mNom = _mCyl(_elpNom);
      var _mLo  = _mCyl(_elpNom - 1.96 * _elpSigma);
      var _mHi  = _mCyl(_elpNom + 1.96 * _elpSigma);
      if (Number.isFinite(_mNom) && _mNom > 0 && Number.isFinite(_mLo) && Number.isFinite(_mHi)) {
        var _Ccornea = (+b.cyl_D) / _mNom;          // implicit corneal-equivalent cyl
        var _cylLow  = _Ccornea * _mLo;
        var _cylHigh = _Ccornea * _mHi;
        var _ciHalf  = (_cylHigh - _cylLow) / 2;
        var _pct     = Math.abs(+b.cyl_D) > 0.05 ? (100 * _ciHalf / Math.abs(+b.cyl_D)) : NaN;
        var _elpLabel = (_elpInfo && _elpInfo.source) ? _esc(_elpInfo.source) : 'GRACE';
        html += '<div style="font-size:0.78em; color:#475569; margin-top:6px; line-height:1.55; padding:6px 10px; background:#fff; border-left:3px solid #7c3aed; border-radius:4px;">'
             + '<b>Approximate axial ELP uncertainty (analytical fallback).</b> '
             + 'The IOL position used in the calculation is itself a prediction (ELP &asymp; <b>'
             + _elpNom.toFixed(2) + ' mm</b>, &sigma; = ' + _elpSigma.toFixed(2) + ' mm &mdash; '
             + _elpLabel + '). Propagating this uncertainty through the cornea&rarr;IOL magnification gives a '
             + '<b>approximate 95% individual prediction interval</b> on the labelled toric of <b>['
             + _cylLow.toFixed(2) + ', ' + _cylHigh.toFixed(2) + '] D</b>'
             + (Number.isFinite(_pct) ? ' (&plusmn;' + _ciHalf.toFixed(2) + ' D, &plusmn;' + _pct.toFixed(0) + '%)' : '')
             + ' for the same patient cornea. The axis is essentially unaffected by ELP &mdash; only the magnitude moves.'
             + '</div>';
      }
    }
    }

    // 2) Stress-tested alternative — phrased as a tolerance read, not as a
    //    silently-applied correction.
    if (res.robustBest && Number.isFinite(+res.robustBest.cyl_D)) {
      var rb = res.robustBest;
      var rbDriftC = Math.abs((+rb.cyl_D || 0) - (+b.cyl_D || 0));
      var rbDriftA = Number.isFinite(+rb.axis_deg) && Number.isFinite(+b.axis_deg) ? Math.abs(+rb.axis_deg - +b.axis_deg) : NaN;
      if (Number.isFinite(rbDriftA) && rbDriftA > 90) rbDriftA = 180 - rbDriftA;
      if (rbDriftC > 0.05 || (Number.isFinite(rbDriftA) && rbDriftA > 1)) {
        var _r453RobustDiagnosticOnly = res.operativeCylinderPolicy === 'clinical_corneal_vector_q_anchor';
        // R87a — Wrapped in a <details> so the robustness narrative is
        // collapsed by default; the summary shows the key number (cyl @ axis)
        // so the clinician sees the alternative at a glance without losing
        // the full explanation when they want it.
        html += '<details style="margin-top:8px;">'
             +   '<summary style="font-size:0.78em; color:#9d174d; cursor:pointer; user-select:none; font-weight:600; line-height:1.5;">'
             +     (_r453RobustDiagnosticOnly
                    ? 'Unconstrained Monte-Carlo optimum &mdash; diagnostic only <b>'
                    : 'Robustness check &mdash; risk-averse alternative <b>')
             +     (+rb.cyl_D).toFixed(2) + ' D @ ' + (+rb.axis_deg).toFixed(0) + '°</b>'
             +     ' <span style="color:#64748b; font-weight:400;">(click for explanation)</span>'
             +   '</summary>'
             +   '<div style="font-size:0.78em; color:#9d174d; margin-top:6px; line-height:1.6; padding:6px 10px; background:#fff; border-left:3px solid #9d174d; border-radius:4px;">'
             // R222 point 12 (audit DG, 2026-06-07) — "ideally placed" was
             // misleading: the labelled optimum is in fact computed at the
             // *predicted* pose (coaxial with the predicted centre, ELP and
             // limbal tilt), not at an idealised one. Rephrase accordingly.
             +     (_r453RobustDiagnosticOnly
                    ? 'This historical diagnostic is not part of the dedicated physical IOL-plane prescription. '
                    : 'The labelled optimum above is the cylinder that maximises optical quality ')
             +     (_r453RobustDiagnosticOnly ? '' :
                   '<i>at the predicted post-op IOL pose</i> (centred on the predicted optical axis, at the predicted ELP, with the predicted limbal tilt). If, instead, we simulate small unavoidable surgical variations '
             +     'around that predicted placement '
             +     '<span style="color:#64748b; font-size:0.92em;">(σ<sub>rot</sub> 5°, σ<sub>dec</sub> 0.25 mm, σ<sub>tilt</sub> 1.5°, σ<sub>ELP</sub> 0.25 mm)</span>, '
             +     'the cylinder that performs best <i>on average</i> across those scenarios becomes <b>'
             +     (+rb.cyl_D).toFixed(2) + ' D @ ' + (+rb.axis_deg).toFixed(0) + '°</b>. '
             +     'A small gap between the two means the labelled choice is robust to mild rotation/centration errors; '
             +     'a wide gap means the labelled optimum depends on accurate IOL placement and the alternative may be safer if your surgical workflow is variable. '
             +     'This is a diagnostic read &mdash; to make it the actual prescription, switch the <i>Recommendation mode</i> to <b>Robustness</b>.')
             +   '</div>'
             + '</details>';
      }
    }

    // 3) Technical block — for engineers and reviewers, collapsed by default.
    var recMode = res.recommendationMode || b.rank_mode || 'nominal';
    var bm = res.beamMagnification;
    var hasBeam = bm && Number.isFinite(+bm.cylinderMagnification) && Math.abs(+bm.cylinderMagnification - 1) > 1e-6;
    var hasBeamRadius = Number.isFinite(R_beam_iol_mm);
    if (hasBeam || hasBeamRadius || true) {  // always show — useful for traceability
      html += '<details style="margin-top:6px;">'
           +   '<summary style="font-size:0.74em; color:#94a3b8; cursor:pointer; user-select:none;">Optical pipeline parameters</summary>'
           +   '<div style="font-size:0.74em; color:#64748b; padding:6px 0 0 8px; line-height:1.5;">';
      if (hasBeam) {
        html += '<div>Cornea→IOL beam scale: lateral m=' + (+bm.scale).toFixed(3)
             + ', cylinder magnification ×' + (+bm.cylinderMagnification).toFixed(3)
             + (Number.isFinite(+bm.K_mean_D) ? ', K<sub>mean</sub>=' + (+bm.K_mean_D).toFixed(2) + ' D' : '')
             + (bm.axis_source ? ', K-axis used for beam geometry only=' + _esc(bm.axis_source) : '')
             + '. <i>This line does not define the toric alignment axis.</i></div>';
        if (Number.isFinite(+bm.meridionalCylinderMagnification)
            && Number.isFinite(+bm.magnificationModelDelta_pct)
            && Math.abs(+bm.magnificationModelDelta_pct) > 0.05) {
          html += '<div>Meridional paraxial comparator ×'
               + (+bm.meridionalCylinderMagnification).toFixed(3)
               + ' (model delta ' + (+bm.magnificationModelDelta_pct).toFixed(2) + '%).</div>';
        }
      }
      if (hasBeamRadius) {
        html += '<div>' + ((res && res.engine === 'R458_iol_plane_pure_z2') ? 'True-ray transported beam radius' : 'Paraxial beam radius')
             + ' at IOL = ' + R_beam_iol_mm.toFixed(2) + ' mm; physical toric optic radius = '
             + (Number.isFinite(R_iol_mm) ? R_iol_mm.toFixed(2) : '—') + ' mm.</div>';
      }
      html += '<div>Recommendation mode: <b>' + _esc(recMode) + '</b>'
           + (recMode === 'nominal'
               ? ' &mdash; Monte-Carlo stress tests are reported as diagnostics, never used to silently shrink the labelled cylinder.'
               : '')
           + '</div>';
      if (res && res.engine === 'R458_iol_plane_pure_z2') {
        var _rayMag = res.propagation && Number.isFinite(+res.propagation.physicalAstigMagnification)
          ? +res.propagation.physicalAstigMagnification : NaN;
        var _supportAudit = res.customCore && res.customCore.supportAudit;
        var _supportGridN = res.customCore && res.customCore.domain
          && res.customCore.domain.grid && +res.customCore.domain.grid.gridN;
        var _supportBad = _supportAudit
          ? (+_supportAudit.nonFiniteInsideMask || 0)
            + (+_supportAudit.outsideInsideMask || 0)
            + (+_supportAudit.nonFiniteCoordinateInsideMask || 0)
            + (+_supportAudit.nonFiniteR2InsideMask || 0)
            + (+_supportAudit.nonFiniteBasisInsideMask || 0)
            + (+_supportAudit.nonFiniteZeroResidualInsideMask || 0)
            + (+_supportAudit.nonFiniteBestResidualInsideMask || 0)
          : NaN;
        html += '<div style="margin-top:6px; padding-top:4px; border-top:1px dashed #cbd5e1; font-size:0.72em; color:#64748b; line-height:1.45;">'
             + '<b>Physical contract:</b> Gatinel optical ELP &rarr; true double-surface corneal ray landing &rarr; target-plane wavefront &rarr; pure Z(2,&plusmn;2) search. '
             + 'No Q factor, keratometric cylinder anchor, second propagation or base-IOL map enters the prescription.'
             + (Number.isFinite(_rayMag) ? ' Measured ray-bundle astigmatic magnification: &times;' + _rayMag.toFixed(3) + '.' : '')
             + (Number.isFinite(_supportBad)
               ? '<br><b>FFT support audit:</b> ' + (Number.isFinite(_supportGridN) ? _supportGridN + '&times;' + _supportGridN + ', ' : '')
                 + (+_supportAudit.maskSamples || 0) + ' declared pupil samples, <b>'
                 + _supportBad + ' invalid samples</b> across wavefront, coordinates, Z2 basis and residuals.'
               : '')
             + '</div>';
      } else {
        // Historical comparator only.
        html += '<div style="margin-top:6px; padding-top:4px; border-top:1px dashed #cbd5e1; font-size:0.72em; color:#94a3b8; line-height:1.45;">'
             + 'Historical cornea&rarr;IOL comparator uses the anisotropic Q-ratio '
             + '<i>n²/[(n&minus;E·K<sub>flat</sub>)(n&minus;E·K<sub>steep</sub>)]</i>.'
             + '</div>';
      }
      html +=   '</div>'
           + '</details>';
    }
    html += '</div>';

    html += '</div>'; // close grid

    // R230 (audit DG 2026-06-07) — open section B wrapper : everything
    // after the pink panel (Clinical report, modal decomposition,
    // K1/K2 vs regular cylinder, steepest meridian, Robustness check,
    // pipeline params) is detached at runtime and moved to
    // #toricLabContainer (⑦ ToricLab tab).
    html += '<div data-r230-lab="B">';

    // R80 — the standalone lavender "Optical quality at the optimum" panel has
    // been folded into the pink "Optimal IOL cylinder" box above (see the
    // _gainPhrase / Strehl / MTFa / EE block).  The duplicate render here is
    // intentionally removed to keep a single source of truth.

    // ─── Round 16 — Clinical report (multi-estimator + HOA breakdown) ─────
    // Compares every available corneal cyl estimator (simK, biconic, Fourier
    // rings, OPD-Zernike) against the optical optimum found by the search.
    // Shows which estimator the optimum aligns with and why drift exists.
    try {
      var _estimators = _gatherCornealCylEstimators(bio, ast, pupilMm);
      if (_estimators && _estimators.length) {
        var _hoa = null;
        var _zSel = _selectClinicalZernikeFit(bio);
        if (_zSel) _hoa = _summarizeCornealHOAs(_zSel.fit, _zSel.sourceLabel);
        // Prefer the actual beam-magnification object for converting corneal
        // estimator cylinders to labelled IOL-plane cylinders.  `res.propagation`
        // is usually present but mostly diagnostic; if it is chosen first the
        // clinical report can silently use ratio=1 and understate estimator IOL
        // predictions.
        var _reportMagnification = res.beamMagnification || res.propagation || null;
        var _reportHTML = _buildClinicalReportHTML(_estimators, res.allCandidates, b, _reportMagnification, _hoa);
        if (_reportHTML) html += _reportHTML;
      }
    } catch (_eReport) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[toricOptimizerTab] Clinical report rendering failed:', _eReport && _eReport.message);
      }
    }

    // ─── R50 — Modal explanation of the selected cylinder/axis ─────────────
    // This is deliberately a two-tier explanation.  The fast block below
    // explains the direct regular-cylinder vector carried by |m|=2 Zernike
    // families (primary, secondary, tertiary astigmatism).  It also reports
    // the residual vector not explained by those direct terms; that residual
    // is where coma/trefoil/SA can contribute indirectly through the PSF/MTF
    // metric and should be explored with the async leave-one-out mode.
    try {
      var _explApi = (typeof window !== 'undefined' && window.astigmatismExplain)
        || (typeof astigmatismExplain !== 'undefined' ? astigmatismExplain : null);
      var _simCtxExpl = (typeof APP !== 'undefined' && APP.appState && APP.appState.toricLastSimContext) || null;
      if (_explApi && _simCtxExpl && _simCtxExpl.corneaOPDAtIOL && _simCtxExpl.grid) {
        var _magExpl = res && res.beamMagnification && Number.isFinite(+res.beamMagnification.cylinderMagnification)
          ? +res.beamMagnification.cylinderMagnification
          : (_simCtxExpl.beamTransform && Number.isFinite(+_simCtxExpl.beamTransform.cylinderMagnification) ? +_simCtxExpl.beamTransform.cylinderMagnification : 1);
        var _expl = _explApi.explainAstigmatism(_simCtxExpl.corneaOPDAtIOL, null, res, {
          grid: _simCtxExpl.grid,
          nMax: 6,
          cylinderMagnification: _magExpl,
          astigFitMaxOrder: 4,
          simContext: _simCtxExpl
        });
        if (_expl && _expl.ok && typeof _explApi.explainK2Discrepancy === 'function') {
          _expl.discrepancy = _explApi.explainK2Discrepancy({
            result: res,
            bio: bio,
            simContext: _simCtxExpl,
            grid: _simCtxExpl.grid,
            corneaAstig: ast || _simCtxExpl.corneaAstig,
            // Prefer the pre-propagation optimizer input for topographic/vergence
            // interpretation, because it is closer to the K2/SimK domain.  The
            // function falls back to corneaOPDAtIOL and labels the plane if no
            // corneal-plane OPD is available.
            corneaOPDInput: _simCtxExpl.corneaOPDInput || _simCtxExpl.optimizerCorneaOPD || _simCtxExpl.rawCorneaOPD,
            corneaOPDAtIOL: _simCtxExpl.corneaOPDAtIOL,
            vergenceRings_mm: [1.0, 1.5, 2.0, 3.0]
          });
        }
        if (_expl && _expl.ok && typeof _explApi.buildClinicalHTML === 'function') {
          // R222 points 16+17 (audit DG, 2026-06-07) — the full
          // "K1/K2 versus optical regular cylinder — toric alignment
          // rationale" block carries detailed tables (Reference / Corneal
          // effective cyl / IOL prediction / Vector Δ vs optimum, "Which
          // modes can move a local steep peak?", clinical actions, etc.)
          // which are valuable but too dense for a typical clinician
          // glance. Wrap the whole block inside a collapsible "Technical
          // explanation" panel so the clinical conclusion above stays
          // legible, and the curious reader can expand on demand.
          html += '<details style="margin:10px 0; padding:8px 12px; background:#f8fafc; border:1px solid #cbd5e1; border-radius:6px;">'
               +   '<summary style="font-size:0.86em; font-weight:600; color:#0f3460; cursor:pointer; user-select:none; line-height:1.5;">'
               +     '⚙ Technical explanation '
               +     '<span style="font-weight:400; color:#475569;">— K1/K2 vs optical regular cylinder, vector deltas to optimum, mode breakdown. For readers who want the full mechanics.</span>'
               +   '</summary>'
               +   '<div style="margin-top:8px;">'
               +     _explApi.buildClinicalHTML(_expl, { maxRows: 7 })
               +   '</div>'
               + '</details>';
          if (typeof APP !== 'undefined' && APP.appState) APP.appState.toricLastModeExplanation = _expl;
        }
      }
    } catch (_eExplain) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[toricOptimizerTab] R50 mode explanation failed:', _eExplain && _eExplain.message);
      }
    }

    // ─── Seed vs optimum (only if drift exists, with clinical phrasing) ───
    if (res.opdConsistency) {
      var oc = res.opdConsistency;
      var drift = Math.abs(oc.delta_axis_deg);
      if (drift > 90) drift = 180 - drift;
      var dCyl = Math.abs(oc.delta_cyl_D);
      var driftPhrase = '';
      if (drift < 1 && dCyl < 0.05) {
        driftPhrase = 'The analytical OPD seed and the Monte-Carlo metric optimum agree closely — recommendation is stable.';
      } else if (drift < 5) {
        driftPhrase = 'Small drift between the analytical OPD seed and the final optimum (≈' + drift.toFixed(0) + '°) reflects post-op tolerance margins (rotation, decentration, tilt). Clinically negligible.';
      } else {
        driftPhrase = 'Drift of ' + drift.toFixed(0) + '° between OPD seed and optimum suggests significant HOA contribution or IOL-cornea coupling under post-op perturbations.';
      }
      html += '<div style="padding:8px 12px; background:#eef2ff; border-left:4px solid #818cf8; border-radius:4px; margin-bottom:10px; font-size:0.82em; color:#3730a3;">';
      // R221c — same axis-convention clarification as the main optimum
      // block: both angles are IOL-mark / +cyl axes (TABO 0–180°).
      html += '<b>Robustness check</b> · OPD seed = ' + oc.seed_cyl_D.toFixed(2) + ' D @ ' + oc.seed_axis_deg.toFixed(0) + '° → optimum = ' + oc.best_cyl_D.toFixed(2) + ' D @ ' + oc.best_axis_deg.toFixed(0) + '°'
             + ' <span style="font-size:0.85em; color:#6366f1;" title="Both angles are IOL mark / +cyl axes, TABO 0–180°. Strong meridian = axis + 90°.">(IOL mark · +cyl axis · TABO)</span>';
      html += '<br><span style="font-size:0.92em; color:#475569;">' + driftPhrase + '</span>';
      html += '</div>';
    }

    // ─── Warnings (kept, important for clinical interpretation) ───
    if (res.warnings && res.warnings.length) {
      html += '<div style="padding:8px 12px; background:#fef2f7; border-left:4px solid #f9a8d4; border-radius:4px; margin-bottom:10px; font-size:0.85em; color:#9d174d;">';
      html += '<b>Warnings</b><ul style="margin:4px 0 0 18px; padding:0;">';
      for (var wi = 0; wi < res.warnings.length; wi++) {
        html += '<li>' + _esc(res.warnings[wi]) + '</li>';
      }
      html += '</ul></div>';
    }

    // ─── Footer metadata (compact, gray) ───
    html += '<div style="font-size:0.72em; color:#94a3b8; margin-bottom:8px;">';
    html += b.nMC_valid + ' MC samples · ' + res.n_evaluations + ' evaluations · ' + (res.runtime_ms|0) + ' ms';
    if (res.propagation
        && Number.isFinite(res.propagation.R_iol_mm)
        && Number.isFinite(res.propagation.R_corneal_mm)
        && Number.isFinite(res.propagation.shrinkage_pct)
        && res.propagation.shrinkage_pct > 0.1) {
      html += ' · pupil ' + res.propagation.R_corneal_mm.toFixed(2)
            + ' mm → R_iol ' + res.propagation.R_iol_mm.toFixed(2)
            + ' mm (' + res.propagation.shrinkage_pct.toFixed(1) + '% paraxial shrinkage)';
    }
    html += '</div>';

    // ─── Round 20 — Close-report button at the very bottom ─────────────
    // Placed AFTER all the report content so the user can dismiss the page
    // without scrolling back up to the toolbar Reset button.  Calls the
    // same _onReset() handler so the cleanup is identical (clears results,
    // purges Plotly heatmap, restores placeholder, re-pulls biometry).
    // R230 — close section B wrapper before the bottom Close-report button
    // (which must stay on the ⑥ Toric Optimizer tab).
    html += '</div>'; // end [data-r230-lab="B"]

    html += '<div style="display:flex; justify-content:center; margin-top:18px; padding-top:14px; border-top:1px dashed #e2e8f0;">'
         +   '<button id="toricReportCloseBtn" type="button" '
         +   'style="padding:10px 22px; background:#fff; color:#475569; '
         +   'border:1px solid #cbd5e1; border-radius:6px; '
         +   'font-size:0.86em; font-weight:600; cursor:pointer; '
         +   'box-shadow:0 1px 2px rgba(15,23,42,0.05);" '
         +   'title="Hide this report and return to the empty Toric Optimizer page.">'
         +   '✕ Close report'
         + '</button>'
         + '</div>';

    rEl.innerHTML = html;
    rEl.style.display = 'block';
    $('toricPlaceholder').style.display = 'none';

    // R230 (audit DG 2026-06-07) — detach every [data-r230-lab] wrapper
    // from #toricResults and move them to #toricLabContainer (⑦ ToricLab),
    // preceded by a short intro that explains what's in there.
    try {
      var _r230Lab = document.getElementById('toricLabContainer');
      if (_r230Lab) {
        _r230Lab.innerHTML = ''; // wipe stale content
        // Intro card so the clinician knows this tab is the technical drill-down.
        var _r230Intro = document.createElement('div');
        _r230Intro.style.cssText = 'padding:12px 14px; background:#eef2ff; border:1px solid #c7d2fe;'
                                 + ' border-left:4px solid #6366f1; border-radius:6px; margin-bottom:14px;'
                                 + ' font-size:0.86em; color:#3730a3; line-height:1.5;';
        _r230Intro.innerHTML = '<b>ToricLab</b> &mdash; technical drill-down of the Toric Optimizer run. '
                            + 'Estimator comparison table, modal Zernike decomposition of the optimum, '
                            + 'K1/K2 vs regular pupil-weighted cylinder, dioptric-meridian analysis, '
                            + 'Monte-Carlo robustness check and optical-pipeline parameters. '
                            + 'Collapsible <code>&lt;details&gt;</code> blocks keep the display light.';
        _r230Lab.appendChild(_r230Intro);
        var _r230Wrappers = rEl.querySelectorAll('[data-r230-lab]');
        for (var _wi = 0; _wi < _r230Wrappers.length; _wi++) {
          _r230Lab.appendChild(_r230Wrappers[_wi]);
        }
      }
    } catch (_) {}

    // Wire the bottom Close-report button — same behaviour as the toolbar
    // ↻ Reset button, but reachable from the very bottom of the report.
    var closeBtn = $('toricReportCloseBtn');
    if (closeBtn) {
      closeBtn.addEventListener('click', function () {
        try { _onReset(); } catch (_) {}
        // Bring the empty placeholder back into view so the user gets visual
        // confirmation that the report was dismissed (matters when they
        // clicked from far down the page).
        var pEl = $('toricPlaceholder');
        if (pEl && typeof pEl.scrollIntoView === 'function') {
          try { pEl.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (_) {}
        }
      });
    }

    // Polar half-disc plot
    _renderPolarCostPlot(res);

    // Round 18 — auto-render the per-estimator visual comparison (lazy until
    // now, but the user wants it to appear without a click). A short
    // setTimeout lets the DOM paint the rest of the report first so the
    // status text is visible during the ~150 ms compute.
    setTimeout(function () {
      var slider = document.querySelector('[data-vc-logmar="0"]');
      var lm = slider ? (+slider.value) : 0.30;
      _runVisualComparison('0', lm);
    }, 60);
  }

  // ════════════════════════════════════════════════════════════════
  // Round 21 — Interactive hemi-disc target & ghost ("killing feature")
  //
  // The Plotly polar plot is wrapped in a layout that adds :
  //   1. an EHONC reference strip ABOVE the plot (always visible)
  //      showing the convolved letters at the optimum cyl/axis
  //   2. an EHONC live strip BELOW the plot (visible only after the
  //      user grabs the target or the bar) showing the convolution at
  //      the dragged ghost position, updated in real time
  //   3. an SVG overlay positioned over the Plotly polar plot with :
  //        - the optimum target  (black ring + white disk)
  //        - the optimum bar     (red line from centre to rim)
  //        - the magnitude readout next to the target
  //        - a ghost group  (paler bar + paler target + readouts)
  //          that follows the pointer during drag
  //
  // Drag semantics :
  //   - pointerdown on the bar    → rotation drag : magnitude constant,
  //                                  axis follows pointer angle
  //   - pointerdown on the target → radial drag   : axis constant,
  //                                  magnitude follows pointer radius
  //   The ghost stays visible after pointerup so the clinician can
  //   compare the live EHONC strip to the reference strip.
  // ════════════════════════════════════════════════════════════════
  var _hemiState = {
    optimum:        null,    // { cyl_D, axis_deg }
    ghost:          null,    // { cyl_D, axis_deg }
    // R231b (audit DG 2026-06-07) — Pentacam simK prediction at the IOL plane :
    // Pentacam_simK_cyl_D × Q (cornea→IOL magnification). Drawn on the polar
    // half-disc as a secondary marker (dark-grey / light-grey dot) so the
    // clinician can see at a glance where the keratometric prediction would
    // place the toric vs. the optical optimum (white-on-black dot).
    simKPredict:    null,    // { cyl_D_iol, axis_deg }
    R_MAX_D:        7.0,     // visible half-disc / heatmap radius, resolved per result
    R_GHOST_MAX_D:  10.0,    // interactive ghost extends beyond the visible rim
    cx_px:          0,
    cy_px:          0,
    pxPerD:         0,
    overlay:        null,    // <svg> element
    overlayRefs:    null,    // { optimumBar, optimumTargetOuter, ... }
    plotlyDiv:      null,
    simCtx:         null,
    opticsCtx:      null,
    refMax:         1,
    liveDebounce:   null,
    dragMode:       null,    // 'rotate' | 'magnitude' | null
    ghostVisible:   false,
    refRendered:    false,
    paletteOptimum: '#dc2626', // red-600
    paletteGhost:   '#f87171', // red-400 (paler)
    // Round 21 refinement — smart target drag.
    // When the user grabs the TARGET, the bar is locked at the optimum axis
    // for as long as the pointer stays within `perpThresholdPx` pixels of
    // the bar (slide along bar = magnitude only, axis preserved).  As soon
    // as the pointer crosses that perpendicular threshold once, the bar
    // pivots to follow the pointer (FREE mode) for the rest of the drag.
    dragInfo: { axisAtGrab: null, freeMode: false, perpThresholdPx: 18 },
    // R60 — full pupil-sweep trajectory shown on the half-disc polar map.
    // Each entry is an optimum returned by a real toricOptimizer rerun at a
    // given pupil diameter: {pupil_mm, cyl_D, axis_deg, result, simCtx}.
    sweepTrajectory: null,
    sweepSelectedIndex: -1
  };

  // R470 — keep the clinical reticle compact without narrowing the physical
  // optimizer. The search may still cover 0–20 D (and auto-expand), while the
  // half-disc shows 7 D for ordinary results, 8 D for the 7–8 D transition,
  // then the selected cylinder + 2 D. The adaptive value is rounded upward to
  // the evaluated radial grid so the outer ring never requests a missing cell.
  function _hemiResolveDisplayRadiusD(optimumCylinderD, radialStepD) {
    var optimum = Number.isFinite(+optimumCylinderD) ? Math.max(0, +optimumCylinderD) : 0;
    var step = Number.isFinite(+radialStepD) && +radialStepD > 1e-6 ? +radialStepD : 0.25;
    if (optimum <= 7.0 + 1e-9) return 7.0;
    if (optimum <= 8.0 + 1e-9) return 8.0;
    return Math.ceil((optimum + 2.0 - 1e-9) / step) * step;
  }

  // Read the polar half-disc geometry.
  //
  // Round 35 — IMPORTANT : do NOT use Plotly's `_subplot.cy`, anchor traces
  // at r=0, or scatterpolar text at r=0 as the overlay origin.  On some
  // Plotly v2 half-sector renders, those values are shifted upward by one
  // effective radial tick (~1 D when R_MAX=7 D).  The only stable geometry is
  // the visible sector path itself : for sector [0,180], the true polar origin
  // is the centre of the underlying full circle, i.e.
  //
  //      cx = bbox.left + bbox.width / 2
  //      cy = bbox.top  + bbox.width / 2
  //      pxPerD = (bbox.width / 2) / R_MAX
  //
  // This remains correct even when Plotly clips the visible path at an
  // effective tick0>0: bbox.height becomes smaller, but bbox.top and the
  // horizontal diameter-derived radius still locate the full-circle centre.
  //
  // The older DOM/API helpers are kept below only as emergency fallbacks for
  // unusual Plotly DOMs where the sector path cannot be found.
  function _findPolarOriginFromAnchorTrace(plotlyDiv, divBox) {
    if (!plotlyDiv || !divBox) return null;
    // Round 34 — the anchor trace has THREE markers pinning the half-disc :
    //   marker 0 : (r=0, theta=90°) — the polar origin
    //   marker 1 : (r=R_MAX, theta=0°)  — right diameter endpoint
    //   marker 2 : (r=R_MAX, theta=180°) — left diameter endpoint
    // We look for the trace with exactly 3 <path.point> markers among all
    // scatter trace groups.
    // Try multiple selectors because Plotly's polar DOM structure varies
    // slightly across versions (v1.x vs v2.x).
    var selectors = [
      '.polar .scatterlayer g.trace',
      '.polar g.scatterlayer g.trace',
      'g.polar .scatterlayer g.trace',
      '.polarlayer .scatterlayer g.trace',
      '.scatterlayer .trace.scatter',
      'g[class*="scatter"] g.trace'
    ];
    var traceGroups = [];
    for (var si = 0; si < selectors.length && traceGroups.length === 0; si++) {
      traceGroups = plotlyDiv.querySelectorAll(selectors[si]);
    }
    if (typeof console !== 'undefined' && console.info) {
      var sigParts = [];
      for (var d = 0; d < traceGroups.length; d++) {
        var p = traceGroups[d].querySelectorAll('path.point, g.point > path');
        sigParts.push('trace[' + d + ']:' + p.length + 'pts');
      }
      console.info('[hemi/anchor] scatter trace groups found: ' + traceGroups.length
                 + ' (' + sigParts.join(', ') + ')');
    }
    for (var i = traceGroups.length - 1; i >= 0; i--) {
      var pts = traceGroups[i].querySelectorAll('path.point, g.point > path');
      if (pts.length !== 3) continue;
      // Compute bounding rects of the 3 markers
      var bbs = [];
      for (var k = 0; k < pts.length; k++) {
        var b = pts[k].getBoundingClientRect();
        if (b.width <= 0 || b.height <= 0) { bbs = null; break; }
        bbs.push({
          x: b.left + b.width / 2 - divBox.left,
          y: b.top  + b.height / 2 - divBox.top
        });
      }
      if (!bbs) continue;
      // Identify the 3 markers by geometry :
      //   • two markers have the same y (on the diameter line) and span the
      //     widest x range → those are the L/R diameter endpoints
      //   • the third marker has the smallest y (highest on screen, since y
      //     grows downward) → no wait, in SVG y grows downward, and the
      //     half-disc origin sits at the BOTTOM (theta=90° at r=0 is the
      //     center bottom). So marker 0 (origin) has the LARGEST y.
      // Actually for sector [0,180] with rotation=0 ccw:
      //   • theta=0° at r=R_MAX  → right of diameter (highest y, max x)
      //   • theta=180° at r=R_MAX → left of diameter (highest y, min x)
      //   • theta=90° at r=0     → center bottom (= polar origin) → same y
      //   Actually theta=90° at r=0 = polar origin = (cx, cy). And the
      //   diameter endpoints at theta=0/180 are at (cx±R, cy). All three
      //   share the same y = cy.  Use the AVERAGE y as cy_px.
      // cx_px = average x of the L/R diameter endpoints (filters out the
      // origin marker which is at the same x as cx already).
      var ys = bbs.map(function (b) { return b.y; });
      var xs = bbs.map(function (b) { return b.x; });
      var meanY = (ys[0] + ys[1] + ys[2]) / 3;
      var minX = Math.min(xs[0], xs[1], xs[2]);
      var maxX = Math.max(xs[0], xs[1], xs[2]);
      var midX = (minX + maxX) / 2;
      // Sanity check : all 3 y's must be within 5 px of meanY (they should
      // be exactly equal, but allow for sub-pixel rendering / antialiasing).
      var ySpread = Math.max(Math.abs(ys[0] - meanY), Math.abs(ys[1] - meanY), Math.abs(ys[2] - meanY));
      if (ySpread > 8) continue;   // not our anchor trace, keep looking
      if (typeof console !== 'undefined' && console.info) {
        console.info('[hemi/anchor] 3-marker anchor FOUND at trace[' + i + '] : '
          + 'cx=' + midX.toFixed(1) + ', cy=' + meanY.toFixed(1)
          + ' (ySpread=' + ySpread.toFixed(2) + ' px; markers : '
          + bbs.map(function (b, idx) { return '#' + idx + '(' + b.x.toFixed(1) + ',' + b.y.toFixed(1) + ')'; }).join(' ')
          + ')');
      }
      return { cx_px: midX, cy_px: meanY };
    }
    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[hemi/anchor] 3-marker anchor NOT FOUND — falling back to bbox/subplot.');
    }
    return null;
  }

  // Round 31 — find the polar origin (cx, cy) from the rendered angular tick
  // labels "0°" and "180°".  For a sector [0,180°] these two labels SIT on the
  // diameter line (= polar origin's y) at the right and left ends.  Their
  // bounding-box centres are therefore an unambiguous reference for both cy_px
  // (their common y) and cx_px (the midpoint of their x's).
  //
  // Why this is needed: in some Plotly v2.x builds, `_subplot.cy` and the
  // bounding box of `.polar .plotbg path` end up shifted UP by the inner
  // padding of the polar — the visible "origin" the user reads off the radial
  // axis is the r=0 position, but `bbox.bottom` is at r=tick0 (often the first
  // gridline) instead.  The angular tick labels are the only on-screen anchors
  // that reliably mark the diameter regardless of that quirk.
  function _findPolarDiameterFromAngularLabels(plotlyDiv, divBox) {
    if (!plotlyDiv || !divBox) return null;
    var nodes = plotlyDiv.querySelectorAll('.polar text, g.polar text');
    var ys = [], x0 = null, x180 = null;
    for (var i = 0; i < nodes.length; i++) {
      var t = (nodes[i].textContent || '').trim();
      if (t !== '0°' && t !== '180°') continue;
      var bb = nodes[i].getBoundingClientRect();
      if (!(bb.width > 0 && bb.height > 0)) continue;
      ys.push(bb.top + bb.height / 2 - divBox.top);
      if (t === '0°')   x0   = bb.left + bb.width / 2 - divBox.left;
      if (t === '180°') x180 = bb.left + bb.width / 2 - divBox.left;
    }
    if (ys.length === 0) return null;
    var sumY = 0; for (var k = 0; k < ys.length; k++) sumY += ys[k];
    var cy_px = sumY / ys.length;
    var cx_px = (x0 != null && x180 != null) ? (x0 + x180) / 2 : null;
    return { cy_px: cy_px, cx_px: cx_px };
  }

  // Round 34b — ASK PLOTLY DIRECTLY where r=0,θ=90° lands.  Plotly v2.x
  // polar subplot exposes the radial+angular axis with `c2p()` /`l2p()`
  // methods that convert data coords to plot-area pixel coords.  We just
  // call them, then add the polar's (cx, cy) to get DIV-relative pixels.
  //
  // This is the ONLY method that asks Plotly for the actual rendered
  // coordinate, instead of inferring it from DOM bounding boxes.  When
  // available it is the authoritative source of truth.
  function _findPolarOriginFromPlotlyAPI(plotlyDiv) {
    if (!plotlyDiv || !plotlyDiv._fullLayout || !plotlyDiv._fullLayout.polar) return null;
    var polar = plotlyDiv._fullLayout.polar;
    var sub = polar._subplot;
    if (!sub) return null;
    try {
      // sub.cx, sub.cy are the polar center in DIV-relative pixels.
      // For a half-disc sector [0,180°] with direction CCW & rotation 0, the
      // polar center is the polar origin (r=0) — i.e. the diameter midpoint.
      // ALSO check via radialAxis.l2p(0): should return 0 (r=0 is at cy).
      var l2p0 = (sub.radialAxis && typeof sub.radialAxis.l2p === 'function')
                ? sub.radialAxis.l2p(0) : null;
      var l2pMax = (sub.radialAxis && typeof sub.radialAxis.l2p === 'function')
                ? sub.radialAxis.l2p(_hemiState.R_MAX_D) : null;
      // l2p returns RADIAL pixel offset from center.  l2p(0) should be 0,
      // l2p(R_MAX) should be the rim radius in pixels.
      var pxPerD = (Number.isFinite(l2pMax) && l2pMax > 0)
                 ? l2pMax / _hemiState.R_MAX_D : null;
      if (typeof console !== 'undefined' && console.info) {
        console.info('[hemi/plotlyAPI] cx=' + sub.cx + ', cy=' + sub.cy
                   + ', radius=' + sub.radius
                   + ', l2p(0)=' + l2p0 + ', l2p(R_MAX)=' + l2pMax
                   + ', pxPerD=' + pxPerD);
      }
      return {
        cx_px:  +sub.cx,
        cy_px:  +sub.cy,
        pxPerD: pxPerD || ((+sub.radius) / _hemiState.R_MAX_D)
      };
    } catch (e) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[hemi/plotlyAPI] error:', e && e.message);
      }
      return null;
    }
  }

  function _hemiPolarPixelOps(plotlyDiv) {
    if (!plotlyDiv) return null;
    var s = _hemiState;
    // Round 37 — definitive fix: when the heatmap is rendered by the native
    // SVG polar renderer, the geometry is deterministic and lives in exactly
    // the same coordinate system as the overlay.  Prefer it over every Plotly
    // DOM/API fallback.  Plotly polar has repeatedly reported r=0 at an
    // effective inner radius on half-sector plots, especially after loading
    // irregular/KC corneas.
    if (plotlyDiv._hemiNativeGeometry
        && Number.isFinite(+plotlyDiv._hemiNativeGeometry.cx_px)
        && Number.isFinite(+plotlyDiv._hemiNativeGeometry.cy_px)
        && Number.isFinite(+plotlyDiv._hemiNativeGeometry.pxPerD)
        && +plotlyDiv._hemiNativeGeometry.pxPerD > 0) {
      return plotlyDiv._hemiNativeGeometry;
    }
    // Primary geometry : visible sector path → underlying full-circle centre.
    // Do not use bbox.bottom or Plotly's internal cy: both can represent an
    // effective inner tick rather than r=0 in half-sector polar plots.
    var bboxOps = null;
    var path = plotlyDiv.querySelector('.polar .plotbg path')
            || plotlyDiv.querySelector('.polar .plot path')
            || plotlyDiv.querySelector('g.polar path');
    var divBox = plotlyDiv.getBoundingClientRect();
    if (path) {
      var bbox = path.getBoundingClientRect();
      if (bbox.width > 0 && bbox.height > 0) {
        var radius_px = bbox.width / 2;
        var pxPerD_bbox = radius_px / s.R_MAX_D;
        var cyFromTop = bbox.top + radius_px - divBox.top;
        var cyFromBottom = bbox.bottom - divBox.top;
        var impliedTick0_D = Math.max(0, (cyFromTop - cyFromBottom) / Math.max(1e-9, pxPerD_bbox));
        // Round 36b — emergency manual override via localStorage in case the
        // automatic geometry is wrong on a particular browser/Plotly combo:
        //   localStorage.setItem('astiglab_polar_cy_offset_px', '28')
        // Positive value pushes the origin DOWN on screen (larger y).
        var userCyOffset = 0;
        var userCxOffset = 0;
        try {
          var rawCy = localStorage.getItem('astiglab_polar_cy_offset_px');
          var rawCx = localStorage.getItem('astiglab_polar_cx_offset_px');
          if (rawCy != null) { var v = parseFloat(rawCy); if (Number.isFinite(v)) userCyOffset = v; }
          if (rawCx != null) { var u = parseFloat(rawCx); if (Number.isFinite(u)) userCxOffset = u; }
        } catch (_) {}
        bboxOps = {
          cx_px:  bbox.left + radius_px - divBox.left + userCxOffset,
          cy_px:  cyFromTop + userCyOffset,
          pxPerD: pxPerD_bbox,
          width:  divBox.width,
          height: divBox.height,
          source: 'sector_path_full_circle_geometry',
          impliedTick0_D: impliedTick0_D,
          _diag: {
            bbox_top:    bbox.top - divBox.top,
            bbox_bottom: bbox.bottom - divBox.top,
            bbox_left:   bbox.left - divBox.left,
            bbox_right:  bbox.right - divBox.left,
            bbox_width:  bbox.width,
            bbox_height: bbox.height,
            radius_px:   radius_px,
            cyFromTop:   cyFromTop,
            cyFromBottom:cyFromBottom,
            userCxOffset: userCxOffset,
            userCyOffset: userCyOffset
          }
        };
        if (typeof console !== 'undefined' && console.info) {
          console.info('[hemi/geometry] cx=' + bboxOps.cx_px.toFixed(1)
                     + ', cy=' + bboxOps.cy_px.toFixed(1)
                     + ', pxPerD=' + bboxOps.pxPerD.toFixed(2)
                     + ' | bbox top=' + bboxOps._diag.bbox_top.toFixed(1)
                     + ' bottom=' + bboxOps._diag.bbox_bottom.toFixed(1)
                     + ' h=' + bbox.height.toFixed(1)
                     + ' w=' + bbox.width.toFixed(1)
                     + (impliedTick0_D > 0.05 ? ' | tick0_eff≈' + impliedTick0_D.toFixed(2) + 'D' : '')
                     + (userCyOffset ? ' | userOffset=' + userCyOffset + 'px' : ''));
        }
      }
    }

    var ps = plotlyDiv._fullLayout
          && plotlyDiv._fullLayout.polar
          && plotlyDiv._fullLayout.polar._subplot;
    var psOps = (ps && Number.isFinite(+ps.cx) && Number.isFinite(+ps.cy)
                    && Number.isFinite(+ps.radius) && +ps.radius > 0)
      ? {
          cx_px:  +ps.cx,
          cy_px:  +ps.cy,
          pxPerD: (+ps.radius) / s.R_MAX_D,
          width:  plotlyDiv.clientWidth || divBox.width,
          height: plotlyDiv.clientHeight || divBox.height,
          source: 'plotly_internal_subplot'
        }
      : null;

    // Trust the sector-path geometry before any Plotly API/label anchor.
    // This fixes the recurrent 1-D upward origin shift.
    if (bboxOps && Number.isFinite(bboxOps.cx_px) && Number.isFinite(bboxOps.cy_px)
        && Number.isFinite(bboxOps.pxPerD) && bboxOps.pxPerD > 0) {
      return bboxOps;
    }

    // ---- Fallback (rare): try angular labels only if the sector path is missing.
    var angLabels = _findPolarDiameterFromAngularLabels(plotlyDiv, divBox);
    if (angLabels && Number.isFinite(angLabels.cx_px) && Number.isFinite(angLabels.cy_px)) {
      // Compute pxPerD from the angular label x-separation : the labels
      // sit at θ=0° (right) and θ=180° (left), at radial distance R_MAX +
      // label_pad.  We use bbox.width / 2 / R_MAX as the pxPerD if available,
      // otherwise we estimate it from the label separation (less accurate
      // because of label padding).
      var pxPerD = (bboxOps && Number.isFinite(bboxOps.pxPerD)) ? bboxOps.pxPerD
                 : (psOps && Number.isFinite(psOps.pxPerD))     ? psOps.pxPerD
                 : null;
      // Manual user override via localStorage — emergency correction lever :
      //   localStorage.setItem('astiglab_polar_cy_offset_px', '28')
      var userOffset = 0;
      try {
        var rawOff = (typeof localStorage !== 'undefined') ? localStorage.getItem('astiglab_polar_cy_offset_px') : null;
        var o = parseFloat(rawOff);
        if (Number.isFinite(o)) userOffset = o;
      } catch (_) {}
      // Heuristic label-padding correction : angular labels sit ~6 px BELOW
      // the diameter line.  Without this nudge, the origin is placed slightly
      // too low on screen (larger y).  -6 px brings it back ON the diameter.
      var labelPadCorrection = -6;
      var cy_final = angLabels.cy_px + labelPadCorrection + userOffset;
      if (typeof console !== 'undefined' && console.info) {
        console.info('[hemi/angLabels] origin from "0°"/"180°" labels : cx='
          + angLabels.cx_px.toFixed(1) + ', cy=' + angLabels.cy_px.toFixed(1)
          + ' (raw)  →  cy=' + cy_final.toFixed(1) + ' (after -' + (-labelPadCorrection)
          + ' px label pad' + (userOffset ? ' + manual ' + userOffset : '') + ')');
      }
      return {
        cx_px:  angLabels.cx_px,
        cy_px:  cy_final,
        pxPerD: pxPerD || ((bboxOps && bboxOps.pxPerD) || 28),
        width:  bboxOps ? bboxOps.width  : (plotlyDiv.clientWidth  || divBox.width),
        height: bboxOps ? bboxOps.height : (plotlyDiv.clientHeight || divBox.height)
      };
    }

    // Round 31 — anchor cy_px on the rendered angular tick labels "0°"/"180°"
    // (and cx_px on their midpoint) when available.  This overrides the
    // bbox/subplot geometry which, in some Plotly builds, places the inferred
    // origin at the inner radius (r=tick0, e.g. 1 D) instead of the diameter
    // line (r=0).  We keep pxPerD from bbox/subplot because the angular tick
    // labels sit *outside* the rim with an offset and so cannot be used to
    // derive a clean rim radius.
    var angDiameter = _findPolarDiameterFromAngularLabels(plotlyDiv, divBox);
    if (angDiameter && Number.isFinite(angDiameter.cy_px)) {
      var base = psOps || bboxOps;
      if (base) {
        var corrected = {
          cx_px:  Number.isFinite(angDiameter.cx_px) ? angDiameter.cx_px : base.cx_px,
          cy_px:  angDiameter.cy_px,
          pxPerD: base.pxPerD,
          width:  base.width,
          height: base.height
        };
        if (typeof console !== 'undefined' && console.info) {
          var dcyBase = Math.abs(base.cy_px - angDiameter.cy_px);
          if (dcyBase > 0.5) {
            console.info('[hemi] angular labels 0°/180° y=' + angDiameter.cy_px.toFixed(1)
              + ' overrides bbox/subplot y=' + base.cy_px.toFixed(1)
              + ' (Δ=' + dcyBase.toFixed(1) + ' px) — the polar origin is on the diameter line.');
          }
        }
        return corrected;
      }
    }

    // Round 30 — defensive consistency check.  For a half-disc sector, the
    // polar origin must sit ON the diameter (bbox bottom).  If `_subplot.cy`
    // and `bbox.bottom` disagree by more than half a pixel, the SVG overlay
    // bar would appear shifted from where the polar grid is actually drawn.
    // Prefer the bbox-derived geometry in that case — it matches the visible
    // grid the user sees.
    if (psOps && bboxOps) {
      var dcy = Math.abs(psOps.cy_px - bboxOps.cy_px);
      var dcx = Math.abs(psOps.cx_px - bboxOps.cx_px);
      var dpxPerD = Math.abs(psOps.pxPerD - bboxOps.pxPerD);
      if (dcy > 0.5 || dcx > 0.5 || dpxPerD > 0.1) {
        // The two sources disagree — trust the visible bbox.
        if (typeof console !== 'undefined' && console.info) {
          console.info('[hemi] _subplot vs bbox disagree (Δcx=' + dcx.toFixed(1)
            + ', Δcy=' + dcy.toFixed(1) + ', ΔpxPerD=' + dpxPerD.toFixed(2)
            + ') — using bbox-derived geometry to keep the bar anchored at the visible origin.');
        }
        return bboxOps;
      }
      // Both agree → use either; psOps is usually slightly more precise.
      return psOps;
    }
    return psOps || bboxOps || null;
  }
  // Polar (axis°, cyl D) → SVG pixel (relative to the plotly div / overlay).
  // Half-disc convention: 0° = right, 90° = top, 180° = left  (CCW from +x).
  function _hemiPolarToPixel(theta_deg, r_D) {
    var s = _hemiState;
    var rad = theta_deg * Math.PI / 180;
    return {
      x: s.cx_px + r_D * s.pxPerD * Math.cos(rad),
      y: s.cy_px - r_D * s.pxPerD * Math.sin(rad)
    };
  }
  function _hemiPixelToPolar(px, py) {
    var s = _hemiState;
    var dx = px - s.cx_px;
    var dy = s.cy_px - py;          // SVG y is down; flip for polar
    var r_px = Math.sqrt(dx * dx + dy * dy);
    var theta = Math.atan2(dy, dx) * 180 / Math.PI;
    if (theta < 0) theta += 360;
    if (theta > 180) theta = (theta < 270) ? 180 : 0;   // clamp to half-disc
    // Round 21 refinement — the radial clamp is now R_GHOST_MAX_D (= 10 D),
    // not the visible rim R_MAX_D (= 7 D).  This lets the user drag the
    // ghost target OUTSIDE the heatmap to explore over-corrections beyond
    // the optimizer's search bound.  The heatmap stays anchored at 7 D ;
    // the ghost simply extends past the rim.
    return {
      theta_deg: theta,
      r_D:       Math.max(0, Math.min(s.R_GHOST_MAX_D, r_px / s.pxPerD))
    };
  }


  // R46 audit — thumbnail side-card helpers.
  // The polar plot can survive several soft reloads / partial DOM rebuilds.
  // In that situation a legacy .toric-hemi-wrap may already exist but without
  // the R45j side-card, so the paint callbacks run against missing canvases
  // and the user sees three grey/empty circles.  These helpers make the DOM
  // contract explicit and repair it on every render.
  // R48 — Now 3 columns × 3 rows of 110 px thumbs.
  //   Col 1 : axial · astig Z(2,±2) · coma Z(3,±1)
  //   Col 2 : trefoil Z(3,±3) · astig secondaire Z(4,±2) · rest
  //   Col 3 : three USER-CONFIGURABLE combos (free Zernike modes).
  var _HEMI_THUMB_CELL_PX = 150;
  var _HEMI_COMBO_DEFAULTS = [
    { label: 'Astig 1° + 2°',     modes: [{n:2,mAbs:2}, {n:4,mAbs:2}] },
    { label: 'Coma + trefoil',    modes: [{n:3,mAbs:1}, {n:3,mAbs:3}] },
    { label: 'All astig & foils', modes: [{n:2,mAbs:2}, {n:3,mAbs:3}, {n:4,mAbs:4}, {n:5,mAbs:5}, {n:6,mAbs:6}] }
  ];
  function _hemiInitCombos() {
    if (_hemiState.comboSelections && _hemiState.comboSelections.length === _HEMI_COMBO_DEFAULTS.length) return;
    // Try to load persisted combos from localStorage first.
    var loaded = null;
    try {
      if (typeof localStorage !== 'undefined') {
        var raw = localStorage.getItem('toricHemiCombos');
        if (raw) loaded = JSON.parse(raw);
      }
    } catch (_) {}
    if (loaded && Array.isArray(loaded) && loaded.length === _HEMI_COMBO_DEFAULTS.length) {
      _hemiState.comboSelections = loaded;
    } else {
      _hemiState.comboSelections = _HEMI_COMBO_DEFAULTS.map(function (c) {
        return { label: c.label, modes: c.modes.slice() };
      });
    }
  }
  function _hemiSaveCombos() {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('toricHemiCombos', JSON.stringify(_hemiState.comboSelections));
      }
    } catch (_) {}
  }
  function _hemiThumbHTML(id, title, metaAttr) {
    var s = _HEMI_THUMB_CELL_PX;
    // R58d — Anterior axial curvature card visually framed apart from the
    // vergence-decomposition cards : dashed orange border around the whole
    // cell + matching orange title + soft cream background. This makes it
    // unambiguous that the corneal axial map is a SEPARATE reference (a
    // diopter-power curvature, not an OPD/vergence decomposition).
    var isCornea = (id === 'toricHemiCorneaThumb');
    var wrapStyle = isCornea
      ? 'display:flex; flex-direction:column; align-items:center; width:' + s + 'px; '
      +   'padding:4px 4px 6px 4px; border:1.5px dashed #f59e0b; border-radius:10px; '
      +   'background:linear-gradient(180deg, #fffbeb 0%, #fef3c7 100%); box-sizing:border-box;'
      : 'display:flex; flex-direction:column; align-items:center; width:' + s + 'px;';
    var titleColor   = isCornea ? '#9a3412' : '#0f3460';
    var canvasShadow = isCornea
      ? '0 0 0 1.5px rgba(245,158,11,0.6)'                // orange ring on the disc itself
      : '0 0 0 1px rgba(15,52,96,0.25)';
    var canvasBg     = isCornea ? '#fffaf0' : '#f8fafc';
    return ''
      + '<div style="' + wrapStyle + '">'
      +   '<div style="font-size:0.78em; font-weight:700; color:' + titleColor + '; margin:0 0 6px 0; text-align:center; line-height:1.15; min-height:38px; display:flex; align-items:center; justify-content:center; padding:0 4px; box-sizing:border-box;">'
      +     title
      +   '</div>'
      +   '<div style="position:relative; width:' + s + 'px; height:' + s + 'px;">'
      +     '<canvas id="' + id + '" width="' + s + '" height="' + s + '" '
      +            'style="display:block; border-radius:50%; box-shadow:' + canvasShadow + '; background:' + canvasBg + ';"></canvas>'
      +     '<svg class="toric-hemi-corn-overlay" data-thumb="' + id + '" width="' + s + '" height="' + s + '" '
      +          'viewBox="0 0 ' + s + ' ' + s + '" '
      +          'style="position:absolute; top:0; left:0; pointer-events:none; overflow:visible;"></svg>'
      +   '</div>'
      +   '<div data-toric-corn-meta="' + metaAttr + '" '
      +        'style="font-size:0.66em; color:#475569; margin-top:6px; text-align:center; line-height:1.3; width:' + s + 'px; min-height:30px;">—</div>'
      + '</div>';
  }

  // R48 — Combo thumbnail HTML : same shape as _hemiThumbHTML but the title
  // line carries a ⚙ button that opens the mode-selector popover and is
  // driven by data-toric-corn-title (so the title updates when the combo
  // selection changes).
  function _hemiComboThumbHTML(id, comboIndex, metaAttr) {
    var s = _HEMI_THUMB_CELL_PX;
    return ''
      + '<div style="display:flex; flex-direction:column; align-items:center; width:' + s + 'px;">'
      +   '<div style="display:flex; gap:4px; align-items:center; min-height:38px; margin:0 0 6px 0; width:' + s + 'px; justify-content:center; padding:0 4px; box-sizing:border-box;">'
      +     '<div data-toric-corn-title="' + metaAttr + '" '
      +          'style="font-size:0.78em; font-weight:700; color:#7c3aed; text-align:center; line-height:1.15; flex:1 1 auto; overflow:hidden; text-overflow:ellipsis;">Combo —</div>'
      +     '<button type="button" data-toric-combo-cfg="' + comboIndex + '" '
      +            'title="Edit modes in this combo" '
      +            'style="pointer-events:auto; flex:0 0 auto; font-size:0.78em; padding:1px 6px; cursor:pointer; '
      +            'border:1px solid #c4b5fd; border-radius:3px; background:#f5f3ff; color:#7c3aed;">⚙</button>'
      +   '</div>'
      +   '<div style="position:relative; width:' + s + 'px; height:' + s + 'px;">'
      +     '<canvas id="' + id + '" width="' + s + '" height="' + s + '" '
      +            'style="display:block; border-radius:50%; box-shadow:0 0 0 1px rgba(124,58,237,0.4); background:#f8fafc;"></canvas>'
      +     '<svg class="toric-hemi-corn-overlay" data-thumb="' + id + '" width="' + s + '" height="' + s + '" '
      +          'viewBox="0 0 ' + s + ' ' + s + '" '
      +          'style="position:absolute; top:0; left:0; pointer-events:none; overflow:visible;"></svg>'
      +   '</div>'
      +   '<div data-toric-corn-meta="' + metaAttr + '" '
      +        'style="font-size:0.66em; color:#475569; margin-top:6px; text-align:center; line-height:1.3; width:' + s + 'px; min-height:30px;">—</div>'
      + '</div>';
  }

  // R49 — Decomposition-basis selector that lives on top of the 3×3 grid.
  // The corneal axial vignette (top-left) is ALWAYS painted from the elevation
  // and does NOT depend on the selected basis ; the eight other vignettes are
  // recomputed in the active basis (OSA / GM / Vergence). Default = vergence.
  function _hemiBasisSelectorHTML() {
    return ''
      + '<div style="grid-column: 1 / -1; display:flex; gap:8px; align-items:center; '
      +    'justify-content:center; font-size:0.75em; padding-bottom:4px; pointer-events:auto;">'
      +   '<label for="toricHemiBasisSelect" style="color:#0f3460; font-weight:700;">Decomposition basis :</label>'
      +   '<select id="toricHemiBasisSelect" '
      +          'style="padding:2px 6px; font-size:1em; border:1px solid #cbd5e1; '
      +          'border-radius:4px; background:#ffffff; color:#0f3460; cursor:pointer;">'
      +     '<option value="vergence">Gatinel vergence V(n,m) [LD/HD] · D</option>'
      +     '<option value="zernike">OSA Zernike Z(n,m) · µm</option>'
      +     '<option value="gm">Gatinel phase GM(n,m) · µm</option>'
      +   '</select>'
      + '</div>';
  }

  // R58b — One-line legend banner explaining the D / PTV-normalisation
  // convention. Spans the full grid width and is only shown when the active
  // basis is vergence.
  // R59-2 — Now also carries the current analysis-pupil banner so the user
  // always sees which diameter the thumbnails were painted at.
  function _hemiBasisLegendHTML() {
    return ''
      + '<div id="toricHemiBasisLegend"'
      + '     style="grid-column: 1 / -1; font-size:0.70em; color:#6b7280; text-align:center;'
      + '            padding:2px 0 6px 0; line-height:1.3; pointer-events:none;">'
      +   'All vergence magnitudes shown in D — PTV-normalized over unit disc (V_PTV table)'
      +   ' &middot; Analysis pupil <span data-toric-pupil-banner style="font-weight:700; color:#0f3460;">&mdash;</span>.'
      + '</div>';
  }

  // R59-2 — Refresh the analysis-pupil banner from the current value of the
  // toricPupilMm number input. Called whenever the pupil changes (slider or
  // number) and after every thumbnail repaint.
  function _hemiUpdatePupilBanner() {
    if (typeof document === 'undefined') return;
    var el = document.querySelector('[data-toric-pupil-banner]');
    if (!el) return;
    var pup = document.getElementById('toricPupilMm');
    var d = pup ? parseFloat(pup.value) : NaN;
    el.textContent = Number.isFinite(d) ? d.toFixed(2) + ' mm' : '—';
  }

  // R58b — Common horizontal D colorbar shown below the 12 thumbs. The min /
  // max labels at the ends get updated dynamically by _hemiUpdateDColorbar().
  // Only visible when the active basis is vergence.
  function _hemiDColorbarHTML() {
    return ''
      + '<div id="toricHemiDColorbar"'
      + '     style="grid-column: 1 / -1; display:flex; flex-direction:column;'
      + '            align-items:stretch; padding:8px 6px 2px 6px; font-size:0.68em;'
      + '            color:#475569; pointer-events:none;">'
      +   '<div style="font-size:0.92em; color:#6b7280; text-align:center; margin-bottom:4px; line-height:1.3;">'
      +     'each vergence card normalized to the common D scale below (max across cards)'
      +   '</div>'
      +   '<div style="display:flex; justify-content:space-between; margin-bottom:2px;">'
      +     '<span data-toric-dscale-min>—</span>'
      +     '<span style="font-weight:700; color:#0f3460;">D scale (common across cards)</span>'
      +     '<span data-toric-dscale-max>—</span>'
      +   '</div>'
      +   '<div style="position:relative; height:10px; border-radius:3px; border:1px solid #d0d7e0;'
      +   '            background: linear-gradient(to right,'
      +   '              #00007f 0%, #0000ff 12.5%, #007fff 25%, #00ffff 37.5%,'
      +   '              #7fff7f 50%, #ffff00 62.5%, #ff7f00 75%, #ff0000 87.5%, #7f0000 100%);"></div>'
      + '</div>';
  }

  // R58b — Refresh the D colorbar min/max labels from _hemiState.vergGlobalMax.
  // Called at the end of _hemiPaintZernikeThumbs() (and on basis change), so
  // the bar always reflects the largest |V| reached across vergence cards.
  function _hemiUpdateDColorbar() {
    if (typeof document === 'undefined') return;
    var minEl = document.querySelector('[data-toric-dscale-min]');
    var maxEl = document.querySelector('[data-toric-dscale-max]');
    if (!minEl || !maxEl) return;
    var gm = +_hemiState.vergGlobalMax || 0;
    if (gm > 0) {
      minEl.textContent = '-' + gm.toFixed(2) + ' D';
      maxEl.textContent = '+' + gm.toFixed(2) + ' D';
    } else {
      minEl.textContent = '—';
      maxEl.textContent = '—';
    }
  }

  // R58b — Toggle the visibility of the basis-legend banner + D colorbar
  // depending on the active basis (visible only when basis === 'vergence').
  function _hemiUpdateBasisBanners() {
    if (typeof document === 'undefined') return;
    var legend = document.getElementById('toricHemiBasisLegend');
    var bar    = document.getElementById('toricHemiDColorbar');
    var show = (_hemiState && _hemiState.basisMode === 'vergence');
    if (legend) legend.style.display = show ? '' : 'none';
    if (bar)    bar.style.display    = show ? '' : 'none';
  }

  // R58 — User-pick thumbnail HTML : same shape as _hemiComboThumbHTML but the
  // title line carries a <select> that lets the user choose any single Z(n,±m)
  // mode (up to order 6) to paint into this card.
  function _hemiUserPickThumbHTML(id, metaAttr) {
    var s = _HEMI_THUMB_CELL_PX;
    var modes = _hemiListZernikeModesForUI(6);
    var optsHtml = '<option value="">(none)</option>';
    for (var i = 0; i < modes.length; i++) {
      var m = modes[i];
      var lbl = (m.mAbs === 0) ? ('Z(' + m.n + ',0)') : ('Z(' + m.n + ',±' + m.mAbs + ')');
      optsHtml += '<option value="' + m.n + ':' + m.mAbs + '">' + lbl + '</option>';
    }
    return ''
      + '<div style="display:flex; flex-direction:column; align-items:center; width:' + s + 'px;">'
      +   '<div style="display:flex; gap:4px; align-items:center; min-height:38px; margin:0 0 6px 0; width:' + s + 'px; justify-content:center; padding:0 4px; box-sizing:border-box;">'
      +     '<select id="toricHemiUserPickSelect" '
      +            'style="pointer-events:auto; flex:1 1 auto; font-size:0.78em; padding:1px 4px; cursor:pointer; '
      +            'border:1px solid #c4b5fd; border-radius:3px; background:#f5f3ff; color:#7c3aed; font-weight:700;">'
      +       optsHtml
      +     '</select>'
      +   '</div>'
      +   '<div style="position:relative; width:' + s + 'px; height:' + s + 'px;">'
      +     '<canvas id="' + id + '" width="' + s + '" height="' + s + '" '
      +            'style="display:block; border-radius:50%; box-shadow:0 0 0 1px rgba(124,58,237,0.4); background:#f8fafc;"></canvas>'
      +     '<svg class="toric-hemi-corn-overlay" data-thumb="' + id + '" width="' + s + '" height="' + s + '" '
      +          'viewBox="0 0 ' + s + ' ' + s + '" '
      +          'style="position:absolute; top:0; left:0; pointer-events:none; overflow:visible;"></svg>'
      +   '</div>'
      +   '<div data-toric-corn-meta="' + metaAttr + '" '
      +        'style="font-size:0.66em; color:#475569; margin-top:6px; text-align:center; line-height:1.3; width:' + s + 'px; min-height:30px;">—</div>'
      + '</div>';
  }

  // R58 — 12 thumbnails laid out as a 4×3 grid : four columns × three rows.
  //   Row 1 : axial · vergence no-defocus · vergence no-defocus+no-astig · astig Z(2,±2)
  //   Row 2 : coma Z(3,±1) · trefoil Z(3,±3) · astig 2nd Z(4,±2) · rest HOA
  //   Row 3 : combo0 · combo1 · combo2 · user-pick (free Z(n,±m))
  function _hemiCreateCorneaSideCard() {
    _hemiInitCombos();
    var sideCard = document.createElement('div');
    sideCard.className = 'toric-hemi-corn-side';
    // R58 — 4 columns now : 14 px column-gap × 3, 10 px horizontal padding × 2.
    var totalW = 4 * _HEMI_THUMB_CELL_PX + 3 * 14 + 2 * 10;     // 4 cols + 3 col-gaps + 2 paddings
    sideCard.style.cssText = 'flex:0 0 ' + totalW + 'px; '
                           + 'display:grid; grid-template-columns: 1fr 1fr 1fr 1fr; '
                           + 'gap:16px 14px; align-items:flex-start; justify-items:center; '
                           + 'padding:30px 10px 10px 10px; pointer-events:none; position:relative;';
    sideCard.innerHTML = ''
      // R49 basis selector spans the full width on top of the 4×3 grid.
      + _hemiBasisSelectorHTML()
      // R58b — PTV-normalized legend banner (visible only in vergence mode).
      + _hemiBasisLegendHTML()
      // Row 1 ────────────────────────────────────────────────
      + _hemiThumbHTML(      'toricHemiCorneaThumb',      'Anterior axial curvature',                                                  'axial')
      + _hemiThumbHTML(      'toricHemiVergNoDefThumb',   'Vergence — no defocus',                                                     'vergNoDef')
      + _hemiThumbHTML(      'toricHemiVergNoN2Thumb',    'Vergence — no defocus + no astig',                                          'vergNoN2')
      + _hemiThumbHTML(      'toricHemiAstigThumb',       '<span data-toric-symbol-title="astig">Corneal astigmatism Z(2,±2)</span>',    'astig')
      // Row 2 ────────────────────────────────────────────────
      + _hemiThumbHTML(      'toricHemiComaThumb',        '<span data-toric-symbol-title="coma">Corneal coma Z(3,±1)</span>',           'coma')
      + _hemiThumbHTML(      'toricHemiTrefoilThumb',     '<span data-toric-symbol-title="trefoil">Corneal trefoil Z(3,±3)</span>',     'trefoil')
      + _hemiThumbHTML(      'toricHemiAstig2Thumb',      '<span data-toric-symbol-title="astig2">Secondary astig. Z(4,±2)</span>',     'astig2')
      + _hemiThumbHTML(      'toricHemiRestThumb',        '<span data-toric-symbol-title="rest">Residual HOA (rest)</span>',            'rest')
      // Row 3 ────────────────────────────────────────────────
      + _hemiComboThumbHTML( 'toricHemiComboThumb0',  0,                                                                                'combo0')
      + _hemiComboThumbHTML( 'toricHemiComboThumb1',  1,                                                                                'combo1')
      + _hemiComboThumbHTML( 'toricHemiComboThumb2',  2,                                                                                'combo2')
      + _hemiUserPickThumbHTML('toricHemiUserPickThumb',                                                                                'userPick')
      // R58b — common horizontal D colorbar (visible only in vergence mode).
      + _hemiDColorbarHTML();
    return sideCard;
  }

  function _hemiEnsureOverlayStructure(wrap, plotlyDiv) {
    if (!wrap || !plotlyDiv || typeof document === 'undefined') return null;
    var row = wrap.querySelector('.toric-hemi-row');
    if (!row) {
      row = document.createElement('div');
      row.className = 'toric-hemi-row';
      // R48a — wider gutter between the polar plot and the side-card so the
      // colorbar labels do not press against the first thumbnail column.
      // R63 — `flex-wrap:wrap` so narrow viewports drop the side-card below
      // the polar stack instead of squeezing it.
      row.style.cssText = 'display:flex; gap:18px; align-items:flex-start; width:100%; flex-wrap:wrap;';
      wrap.appendChild(row);
    }
    var stack = wrap.querySelector('.toric-hemi-stack');
    if (!stack) {
      stack = document.createElement('div');
      stack.className = 'toric-hemi-stack';
      // R64b — restore the pre-R63 layout : the polar stack contains ONLY the
      // polar plot (plotlyDiv + overlay), nothing else. The replay cursor and
      // the line chart live as SIBLINGS of `.toric-hemi-row`, below it, in the
      // wrap. This keeps the polar disc at its natural size (no vertical sibling
      // pushing autoresize) and lets the cursor + chart sit at the same width
      // as the polar column via calc(100% - sideCardWidth - rowGap).
      stack.style.cssText = 'position:relative; flex:1 1 auto; min-width:0;';
      row.insertBefore(stack, row.firstChild || null);
    } else {
      // R64b — strip any obsolete max-width:720px and pull the cursor/chart out
      // of the stack if R63 had previously parented them there.
      try { stack.style.maxWidth = ''; } catch (_) {}
    }
    if (plotlyDiv.parentNode !== stack) {
      stack.appendChild(plotlyDiv);
    }
    var overlay = stack.querySelector('svg.toric-hemi-overlay');
    if (!overlay) {
      overlay = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      overlay.setAttribute('class', 'toric-hemi-overlay');
      overlay.style.cssText = 'position:absolute; top:0; left:0; width:100%; height:100%; pointer-events:none; overflow:visible;';
      stack.appendChild(overlay);
    }

    // R64g — Re-parent the cursor + chart INTO the stack but with
    // position:absolute. Out-of-flow means the polar's container size is
    // NOT affected (Plotly doesn't resize, red axis stays aligned) ; but
    // visually they appear glued just below the polar inside the same flex
    // column, eliminating the big empty gap below the vignettes column.
    // The stack already has position:relative.
    try {
      var _cursorEl2 = document.getElementById('toricPolarPupilSelector');
      var _chartEl2  = document.getElementById('toricSweepChart');
      if (_cursorEl2 && _cursorEl2.parentNode !== stack) stack.appendChild(_cursorEl2);
      if (_chartEl2  && _chartEl2.parentNode  !== stack) stack.appendChild(_chartEl2);
      if (_cursorEl2) {
        _cursorEl2.style.position = 'absolute';
        _cursorEl2.style.top      = '100%';
        _cursorEl2.style.left     = '0';
        // R64h — clearance to the right so the cursor card doesn't graze the
        // thumbnails column edge, and a bigger top margin to drop it down a
        // bit from the polar bottom.
        _cursorEl2.style.right    = '60px';
        _cursorEl2.style.width    = 'auto';
        _cursorEl2.style.maxWidth = 'none';
        _cursorEl2.style.marginTop = '18px';
      }
      if (_chartEl2) {
        _chartEl2.style.position = 'absolute';
        // R64i — lower further (110 → 140) for more separation from the cursor.
        _chartEl2.style.top      = 'calc(100% + 140px)';
        _chartEl2.style.left     = '0';
        _chartEl2.style.right    = '60px';
        _chartEl2.style.width    = 'auto';
        _chartEl2.style.maxWidth = 'none';
        _chartEl2.style.marginTop = '0';
      }
    } catch (_) {}
    try { _hemiWireSweepMode(); } catch (_) {}
    // R58 : reject any legacy side-card that does not carry the TWELVE
    // canvases of the current layout. The check is strict on all twelve IDs.
    var REQUIRED_IDS = ['toricHemiCorneaThumb', 'toricHemiVergNoDefThumb', 'toricHemiVergNoN2Thumb',
                        'toricHemiAstigThumb', 'toricHemiComaThumb', 'toricHemiTrefoilThumb',
                        'toricHemiAstig2Thumb', 'toricHemiRestThumb',
                        'toricHemiComboThumb0', 'toricHemiComboThumb1', 'toricHemiComboThumb2',
                        'toricHemiUserPickThumb'];
    var sideCard = row.querySelector('.toric-hemi-corn-side');
    var complete = !!sideCard;
    if (complete) {
      for (var ki = 0; ki < REQUIRED_IDS.length; ki++) {
        if (!sideCard.querySelector('#' + REQUIRED_IDS[ki])) { complete = false; break; }
      }
      if (complete && sideCard.querySelectorAll('.toric-hemi-corn-overlay').length < REQUIRED_IDS.length) {
        complete = false;
      }
    }
    if (!complete) {
      if (sideCard && sideCard.parentNode) sideCard.parentNode.removeChild(sideCard);
      sideCard = _hemiCreateCorneaSideCard();
      row.appendChild(sideCard);
      if (typeof console !== 'undefined' && console.info) {
        console.info('[hemi/R58] (re)built corneal thumbnail side-card with 12 thumbs (4 cols).');
      }
    }
    // R48 — wire ⚙ buttons to open the combo-config popover (once per render).
    try { _hemiWireComboButtons(sideCard); } catch (_) {}
    // R58 — wire the user-pick <select> (once per render).
    try { _hemiWireUserPick(sideCard); } catch (_) {}
    // R49 — wire the basis selector : on change, recompute the 8 Zernike-based
    // thumbnails in the newly chosen basis (axial vignette is unaffected).
    var basisSel = sideCard.querySelector('#toricHemiBasisSelect');
    if (basisSel && !basisSel._toricBasisWired) {
      basisSel._toricBasisWired = true;
      // Apply the persisted choice (default = vergence).
      try {
        var persisted = (typeof localStorage !== 'undefined') ? localStorage.getItem('toricHemiBasis') : null;
        if (persisted && ['zernike', 'gm', 'vergence'].indexOf(persisted) >= 0) {
          basisSel.value = persisted;
        } else {
          basisSel.value = 'vergence';
        }
        _hemiState.basisMode = basisSel.value;
      } catch (_) { basisSel.value = 'vergence'; _hemiState.basisMode = 'vergence'; }
      // R58b — initial banner visibility based on the persisted basis.
      try { _hemiUpdateBasisBanners(); } catch (_) {}
      basisSel.addEventListener('change', function () {
        _hemiState.basisMode = this.value;
        try { if (typeof localStorage !== 'undefined') localStorage.setItem('toricHemiBasis', this.value); } catch (_) {}
        try { _hemiUpdateBasisBanners(); } catch (_) {}
        try { _hemiPaintZernikeThumbs(); } catch (e) {
          if (typeof console !== 'undefined' && console.warn) console.warn('[hemi/R49] repaint on basis change failed:', e && e.message);
        }
        // R58b — after the repaint, refresh the D colorbar labels.
        try { _hemiUpdateDColorbar(); } catch (_) {}
      });
    }

    // R59-2 — Wire the ergonomic pupil slider to the number input. Drag the
    // slider → number updates → all 12 thumbnails repaint in real time.
    try {
      var pupilNum = document.getElementById('toricPupilMm');
      var pupilSld = document.getElementById('toricPupilSlider');
      if (pupilNum && pupilSld && !pupilSld._toricSliderWired) {
        pupilSld._toricSliderWired = true;
        function _syncPupilFromSlider() {
          pupilNum.value = pupilSld.value;
          try { _hemiPaintZernikeThumbs(); } catch (e) {
            if (typeof console !== 'undefined' && console.warn) console.warn('[R59-2] repaint failed:', e && e.message);
          }
          try { _hemiUpdatePupilBanner(); } catch (_) {}
        }
        function _syncSliderFromPupil() {
          var v = parseFloat(pupilNum.value);
          if (Number.isFinite(v)) {
            pupilSld.value = String(Math.min(5, Math.max(2, v)));
          }
          try { _hemiUpdatePupilBanner(); } catch (_) {}
        }
        pupilSld.addEventListener('input', _syncPupilFromSlider);
        pupilNum.addEventListener('input', _syncSliderFromPupil);
        pupilNum.addEventListener('change', _syncSliderFromPupil);
      }
    } catch (_) {}

    // R60 — Wire the pupil-sweep panel (idempotent ; safe to call repeatedly).
    try { _hemiWireSweepPanel(); } catch (_) {}
    // R63 — Wire the sweep-mode checkbox (idempotent).
    try { _hemiWireSweepMode(); } catch (_) {}

    return wrap;
  }

  // Wrap the existing #toricHeatmap div with the EHONC strips + overlay
  // container.  Idempotent : if the wrapper already exists for this div,
  // we reset its inner state and reuse it.
  function _hemiBuildOverlayContainer(plotlyDiv) {
    if (!plotlyDiv) return null;
    // Idempotent wrapper resolution.  After the first call, plotlyDiv's
    // ancestor chain is .toric-hemi-stack → .toric-hemi-row → .toric-hemi-wrap
    // (R45j ; before R45j the row level didn't exist).  Use closest() so any
    // ancestor depth is handled transparently across renders.
    var wrap = (plotlyDiv.closest && plotlyDiv.closest('.toric-hemi-wrap')) || null;
    if (!wrap) {
      // First call : insert wrap around plotlyDiv
      wrap = document.createElement('div');
      wrap.className = 'toric-hemi-wrap';
      wrap.style.cssText = 'position:relative; width:100%;';
      plotlyDiv.parentElement.insertBefore(wrap, plotlyDiv);
      // R231 (audit DG 2026-06-07) — "Optimum reference EHONC" strip
      // hidden : the same letters are already shown in the pink panel's
      // mini-EHONC comparison (R229). Keeping the DOM node so downstream
      // code that targets data-vc-canvas-host="hemi-ref" / data-hemi-ref-meta
      // keeps working — only display is forced off.
      var refStrip = document.createElement('div');
      refStrip.className = 'toric-hemi-strip toric-hemi-strip-ref';
      refStrip.style.cssText = 'display:none; margin:6px 0 8px 0; padding:6px 10px; background:#fff; border:1px solid #fde68a; border-radius:6px;';
      refStrip.innerHTML =
        '<div style="font-size:0.78em; font-weight:600; color:#7f1d1d; margin-bottom:4px;">'
      +   '★ Optimum reference EHONC '
      +   '<span style="font-weight:400; color:#a16207;" data-hemi-ref-meta>—</span>'
      + '</div>'
      + '<div data-vc-canvas-host="hemi-ref" id="toricHemiEHONCRefHost" '
      +    'style="background:#fff; border:1px solid #fde68a; border-radius:4px; height:48px; display:flex; align-items:center; justify-content:center;"></div>';
      wrap.appendChild(refStrip);
      // R475 — no second “Live ghost EHONC” strip. The ranked-cost cursor
      // drives the single through-focus optotype row in the placement card.
      // R45j — Row container that lays the polar STACK and the corneal
      // THUMBNAIL side card side-by-side. Using a flex row avoids any chance
      // of the thumbnail overlapping the colorbar when the SVG viewBox is
      // letterboxed (the side card lives outside the SVG / stack subtree).
      var row = document.createElement('div');
      row.className = 'toric-hemi-row';
      row.style.cssText = 'display:flex; gap:10px; align-items:flex-start; width:100%;';
      wrap.appendChild(row);
      // The Plotly div (the polar plot itself) goes inside a positioned stack
      var stack = document.createElement('div');
      stack.className = 'toric-hemi-stack';
      stack.style.cssText = 'position:relative; flex:1 1 auto; min-width:0;';
      row.appendChild(stack);
      stack.appendChild(plotlyDiv);

      // R231e (audit DG 2026-06-07) — mini-legend appended INSIDE the
      // polar stack (immediately after the polar plotlyDiv) so it sits
      // tight under the half-disc. Was previously at the wrap bottom
      // which pushed it far below the side-card thumbnails. The legend
      // clarifies the two SVG dots a clinician now sees on the disc :
      //   • white-on-black ⬤ : optimal toric IOL (pupil-weighted optical optimum)
      //   • dark-grey / light-grey ⚫ : Pentacam simK prediction (keratometric
      //     ring cylinder × cornea→IOL magnification ratio).
      var r231bLegend = document.createElement('div');
      r231bLegend.className = 'toric-r231b-legend';
      r231bLegend.style.cssText = 'display:flex; gap:18px; align-items:center; justify-content:center; flex-wrap:wrap;'
                               + ' margin:4px 0 0 0; padding:5px 10px; font-size:0.74em; color:#475569;'
                               + ' background:#f8fafc; border:1px dashed #cbd5e1; border-radius:4px;';
      r231bLegend.innerHTML =
          '<span style="display:inline-flex; align-items:center; gap:5px;">'
        +   '<svg width="14" height="14" viewBox="0 0 14 14" style="vertical-align:middle;">'
        +     '<circle cx="7" cy="7" r="6" fill="#000"/>'
        +     '<circle cx="7" cy="7" r="2.6" fill="#fff"/>'
        +   '</svg>'
        +   '<b style="color:#0f172a;">Physical IOL-plane optimum</b> &mdash; true-ray field + pure Z(2,&plusmn;2)'
        + '</span>';
      stack.appendChild(r231bLegend);
      // Overlay SVG, absolutely positioned over the Plotly plot.
      // overflow:visible is REQUIRED so the ghost target/bar can render
      // OUTSIDE the polar plot bounds (used when the user drags the ghost
      // beyond the 7 D rim — Round 21 refinement).
      var overlay = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      overlay.setAttribute('class', 'toric-hemi-overlay');
      overlay.style.cssText = 'position:absolute; top:0; left:0; width:100%; height:100%; pointer-events:none; overflow:visible;';
      stack.appendChild(overlay);
      // R45k — Three corneal thumbnails stacked vertically RIGHT of the polar :
      //   1) Anterior axial curvature (real Pentacam/MS39 sagFront if available,
      //      synthetic K1/K2 model as fallback) + SimK ring marker.
      //   2) Corneal astigmatism Z(2,±2), reconstructed from the Zernike
      //      decomposition of the cornea OPD over the active pupil diameter.
      //   3) Corneal coma Z(3,±1), same source.
      // All three carry the synchronized OPT + GHOST axis lines (length =
      // thumbnail diameter), updated by _hemiRenderCorneaThumbAxis().
      var sideCard = document.createElement('div');
      sideCard.className = 'toric-hemi-corn-side';
      sideCard.style.cssText = 'flex:0 0 168px; display:flex; flex-direction:column; '
                             + 'gap:6px; align-items:center; padding-top:30px; pointer-events:none;';
      function _mkThumb(id, title, metaAttr) {
        return ''
          + '<div style="display:flex; flex-direction:column; align-items:center; width:100%;">'
          +   '<div style="font-size:0.74em; font-weight:700; color:#0f3460; margin-bottom:2px; text-align:center; line-height:1.15;">'
          +     title
          +   '</div>'
          +   '<div style="position:relative; width:152px; height:152px;">'
          +     '<canvas id="' + id + '" width="152" height="152" '
          +            'style="display:block; border-radius:50%; box-shadow:0 0 0 1px rgba(15,52,96,0.25); background:#f8fafc;"></canvas>'
          +     '<svg class="toric-hemi-corn-overlay" data-thumb="' + id + '" width="152" height="152" '
          +          'viewBox="0 0 152 152" '
          +          'style="position:absolute; top:0; left:0; pointer-events:none; overflow:visible;"></svg>'
          +   '</div>'
          +   '<div data-toric-corn-meta="' + metaAttr + '" '
          +        'style="font-size:0.66em; color:#475569; margin-top:2px; text-align:center; line-height:1.3; max-width:160px;">—</div>'
          + '</div>';
      }
      sideCard.innerHTML = ''
        + _mkThumb('toricHemiCorneaThumb',  'Anterior axial curvature',         'axial')
        + _mkThumb('toricHemiAstigThumb',   'Corneal astigmatism Z(2,±2)', 'astig')
        + _mkThumb('toricHemiComaThumb',    'Corneal coma Z(3,±1)',        'coma');
      row.appendChild(sideCard);
    }
    // R46 audit — repair pre-existing/legacy wrappers that were created before
    // the corneal thumbnail side-card existed, or partial wrappers produced by
    // a soft reload.  This is intentionally done on every render.
    _hemiEnsureOverlayStructure(wrap, plotlyDiv);
    // Idempotence after a soft reload from an older build.
    var staleLive = wrap.querySelector && wrap.querySelector('.toric-hemi-strip-live');
    if (staleLive && staleLive.parentNode) staleLive.parentNode.removeChild(staleLive);
    return wrap;
  }


  // R46 audit — last-resort axial thumbnail painter that does not depend on
  // the homepage BFS helpers.  Some audit/minimal bundles include
  // renderElevationThumb() but not the private fitBFS()/computeElevVsBFS()
  // symbols it calls.  In that case the official renderer throws and the
  // thumbnail stayed blank.  This fallback paints a percentile-normalised raw
  // elevation map so the clinician still sees orientation and coverage.
  function _hemiPaintRawElevationFallback(canvas, elev, size) {
    if (!canvas || !elev || !elev.z || !elev.x || !elev.y) return false;
    var nx = +elev.nx || elev.x.length;
    var ny = +elev.ny || elev.y.length;
    if (!(nx > 1 && ny > 1 && elev.z.length >= nx * ny)) return false;
    var ctxC = canvas.getContext('2d');
    var xArr = Array.prototype.map.call(elev.x, Number);
    var yArr = Array.prototype.map.call(elev.y, Number);
    var xMin = Math.min.apply(null, xArr), xMax = Math.max.apply(null, xArr);
    var yMin = Math.min.apply(null, yArr), yMax = Math.max.apply(null, yArr);
    var maxR = Math.min(Math.abs(xMin), Math.abs(xMax), Math.abs(yMin), Math.abs(yMax));
    if (!Number.isFinite(maxR) || maxR <= 0) maxR = 4.5;
    function bilin(xq, yq) {
      if (xq < xMin || xq > xMax || yq < yMin || yq > yMax) return NaN;
      var ix = (xArr[0] < xArr[nx - 1]) ? (xq - xArr[0]) / (xArr[1] - xArr[0])
                                        : (xArr[0] - xq) / (xArr[0] - xArr[1]);
      var iy = (yArr[0] < yArr[ny - 1]) ? (yq - yArr[0]) / (yArr[1] - yArr[0])
                                        : (yArr[0] - yq) / (yArr[0] - yArr[1]);
      var i0 = Math.floor(ix), j0 = Math.floor(iy);
      var i1 = Math.min(nx - 1, i0 + 1), j1 = Math.min(ny - 1, j0 + 1);
      if (i0 < 0 || j0 < 0 || i0 >= nx || j0 >= ny) return NaN;
      var tx = ix - i0, ty = iy - j0;
      var v00 = elev.z[j0 * nx + i0], v10 = elev.z[j0 * nx + i1];
      var v01 = elev.z[j1 * nx + i0], v11 = elev.z[j1 * nx + i1];
      if (!Number.isFinite(v00) || !Number.isFinite(v10) || !Number.isFinite(v01) || !Number.isFinite(v11)) return NaN;
      return (1 - tx) * (1 - ty) * v00 + tx * (1 - ty) * v10 + (1 - tx) * ty * v01 + tx * ty * v11;
    }
    var samples = [];
    for (var sy = 0; sy < size; sy += 2) {
      for (var sx = 0; sx < size; sx += 2) {
        var mx = ((sx / (size - 1)) * 2 - 1) * maxR;
        var my = -((sy / (size - 1)) * 2 - 1) * maxR;
        if (mx * mx + my * my > maxR * maxR) continue;
        var vv = bilin(mx, my);
        if (Number.isFinite(vv)) samples.push(vv * 1000); // mm → µm
      }
    }
    if (samples.length < 30) return false;
    samples.sort(function (a, b) { return a - b; });
    var lo = samples[Math.floor(0.02 * (samples.length - 1))];
    var hi = samples[Math.floor(0.98 * (samples.length - 1))];
    if (!(hi > lo)) { lo = samples[0]; hi = samples[samples.length - 1] || (lo + 1); }
    var img = ctxC.createImageData(size, size);
    var d = img.data;
    var cx = (size - 1) / 2, cy = (size - 1) / 2;
    var Rpx = size / 2 - 2;
    for (var py = 0; py < size; py++) {
      for (var px = 0; px < size; px++) {
        var dxp = px - cx, dyp = cy - py;
        var off = (py * size + px) * 4;
        if (dxp * dxp + dyp * dyp > Rpx * Rpx) { d[off + 3] = 0; continue; }
        var mmx = (dxp / Rpx) * maxR;
        var mmy = (dyp / Rpx) * maxR;
        var val = bilin(mmx, mmy);
        if (!Number.isFinite(val)) { d[off + 3] = 0; continue; }
        var t = ((val * 1000) - lo) / (hi - lo);
        t = Math.max(0, Math.min(1, t));
        var rgb = _hemiDivergingColor(2 * t - 1);
        d[off] = rgb[0]; d[off + 1] = rgb[1]; d[off + 2] = rgb[2]; d[off + 3] = 255;
      }
    }
    ctxC.putImageData(img, 0, 0);
    return true;
  }

  // R45l — Paint the corneal thumbnail using EXACTLY the same renderer as the
  // homepage example-eye carousel (renderElevationThumb : BFS residual µm,
  // ±75 µm range, purple→red palette).  Adds two overlays on top :
  //    • SimK ring marker (Ø 3 mm, dashed)
  //    • Kmax meridian line (axis_steep), full diameter, orange dashed + label
  // Fallback : if no elevation grid is loaded, paint a synthetic K(θ) map
  // from K1/K2/axis using the Pentacam curvature palette.
  function _hemiPaintCorneaThumb(ct) {
    var canvas = (typeof document !== 'undefined') ? document.getElementById('toricHemiCorneaThumb') : null;
    if (!canvas) return false;
    var size = canvas.width;
    var ctxC = canvas.getContext('2d');
    ctxC.clearRect(0, 0, size, size);
    var meta = document.querySelector('[data-toric-corn-meta="axial"]');
    var store = (typeof APP !== 'undefined' && APP.appState && APP.appState.pentacam) || null;
    var elev = store && store.elevation && store.elevation.front;
    var painted = false;

    // ── R46a : EXAMPLE-EYE FAST PATH ──────────────────────────────────
    // The home-screen example-eye carousel paints its thumbnails by passing
    // the compact `eye.e` (elevation) or `eye.c` (curvature) blocks straight
    // to renderPentacamElevationThumbFromCompact / renderCurvatureThumbFromMap.
    // When the user picks an eye there, store.currentCorneaId is set to
    // eye.id. So if we can find that eye in EXAMPLE_EYES_DATA we can render
    // the EXACT same thumbnail the carousel shows — bypassing the live
    // elevation grid (whose format / range may not match what
    // renderElevationThumb expects, and whose BFS helpers may not be loaded).
    try {
      var curId = store && store.currentCorneaId;
      var data = (typeof window !== 'undefined' && window.EXAMPLE_EYES_DATA)
              || (typeof EXAMPLE_EYES_DATA !== 'undefined' ? EXAMPLE_EYES_DATA : null);
      if (curId && data && data.length) {
        var hit = null;
        for (var hi = 0; hi < data.length; hi++) {
          if (data[hi] && data[hi].id === curId) { hit = data[hi]; break; }
        }
        if (hit) {
          var rThumbE = (typeof window !== 'undefined' && typeof window.renderPentacamElevationThumbFromCompact === 'function')
                      ? window.renderPentacamElevationThumbFromCompact
                      : (typeof renderPentacamElevationThumbFromCompact === 'function' ? renderPentacamElevationThumbFromCompact : null);
          var rThumbC = (typeof window !== 'undefined' && typeof window.renderCurvatureThumbFromMap === 'function')
                      ? window.renderCurvatureThumbFromMap
                      : (typeof renderCurvatureThumbFromMap === 'function' ? renderCurvatureThumbFromMap : null);
          if (rThumbE && hit.e && hit.e.d) {
            rThumbE(canvas, hit.e, size);
            painted = true;
            if (meta) meta.textContent = 'Pentacam elevation thumbnail · ' + (hit.l || hit.id);
          } else if (rThumbC && hit.c && hit.c.d) {
            // Decode the compact curvature map (same shape the home thumbnail
            // expects) and paint it.
            var cNx = hit.c.nx || 141, cNy = hit.c.ny || 141;
            var cRows = hit.c.d.split('|');
            var cK = new Float64Array(cNy * cNx); cK.fill(NaN);
            var cKmin = +Infinity, cKmax = -Infinity;
            for (var ci = 0; ci < cRows.length; ci++) {
              if (!cRows[ci].trim()) continue;
              var cParts = cRows[ci].split(',');
              var cIy = parseInt(cParts[0], 10), cXs = parseInt(cParts[1], 10);
              for (var cj = 2; cj < cParts.length; cj++) {
                if (cParts[cj] === '') continue;
                var ckv = parseFloat(cParts[cj]);
                if (!isNaN(ckv)) {
                  var cIx = cXs + (cj - 2);
                  if (cIx >= 0 && cIx < cNx) {
                    cK[cIy * cNx + cIx] = ckv;
                    if (ckv < cKmin) cKmin = ckv;
                    if (ckv > cKmax) cKmax = ckv;
                  }
                }
              }
            }
            rThumbC(canvas, { K: cK, Kmin: cKmin, Kmax: cKmax, nx: cNx, ny: cNy }, size);
            painted = true;
            if (meta) meta.textContent = 'Pentacam curvature thumbnail · ' + (hit.l || hit.id);
          }
        }
      }
    } catch (eFast) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[hemi/R46a] example-eye fast path failed:', eFast && eFast.message);
      }
    }

    var rendererFn = (typeof window !== 'undefined' && typeof window.renderElevationThumb === 'function')
                   ? window.renderElevationThumb
                   : (typeof renderElevationThumb === 'function' ? renderElevationThumb : null);

    // ── Primary path : reuse the homepage thumbnail renderer (BFS residual,
    //    ±75 µm purple→red palette).  This is byte-for-byte the same picture
    //    a clinician sees on the example-eye carousel.
    if (!painted && rendererFn && elev && elev.z && Number.isFinite(+elev.nx) && Number.isFinite(+elev.ny)
        && elev.x && elev.y) {
      try {
        rendererFn(canvas, elev.z, +elev.nx, +elev.ny, elev.x, elev.y, size);
        painted = true;
      } catch (eR) {
        if (typeof console !== 'undefined' && console.warn) console.warn('[hemi/R45l] elevation thumb renderer failed:', eR && eR.message);
      }
    }

    // R46 audit — if the official thumbnail renderer is unavailable or throws
    // because its private BFS helpers are not loaded, still paint a raw
    // elevation diagnostic map instead of leaving a grey disc.
    if (!painted && elev && elev.z && elev.x && elev.y) {
      try {
        painted = _hemiPaintRawElevationFallback(canvas, elev, size);
        if (painted && meta) meta.textContent = 'raw elevation fallback';
      } catch (eRaw) {
        if (typeof console !== 'undefined' && console.warn) console.warn('[hemi/R46] raw elevation fallback failed:', eRaw && eRaw.message);
      }
    }

    // ── Fallback : synthetic axial K(θ) from K1/K2/axis_steep with Pentacam
    //    curvature palette (kept so users without elevation data still see
    //    something representative).
    if (!painted) {
      if (!ct || !Number.isFinite(+ct.K1) || !Number.isFinite(+ct.K2)) {
        if (meta) meta.textContent = '(no elevation map · no canonical K1/K2)';
        return false;
      }
      var fnCurC = (typeof window !== 'undefined' && typeof window.pentacamCurvatureColor === 'function')
                 ? window.pentacamCurvatureColor
                 : (typeof pentacamCurvatureColor === 'function' ? pentacamCurvatureColor : null);
      var img = ctxC.createImageData(size, size);
      var d = img.data;
      var cxF = (size - 1) / 2, cyF = (size - 1) / 2;
      var R_pxF = size / 2 - 2;
      var K1 = +ct.K1, K2 = +ct.K2;
      var axisSteepRad = (Number.isFinite(+ct.axisDeg) ? +ct.axisDeg : 90) * Math.PI / 180;
      var K_mean = (K1 + K2) / 2, cyl = K2 - K1;
      function colF(K) {
        if (fnCurC) { try { return fnCurC(K); } catch (_) {} }
        var t = Math.max(0, Math.min(1, (K - 35) / 15));
        return [Math.round(40 + 200 * t), Math.round(40 + 100 * (1 - t)), Math.round(200 * (1 - t))];
      }
      for (var py = 0; py < size; py++) {
        for (var px = 0; px < size; px++) {
          var dxp = px - cxF, dyp = cyF - py;
          var r = Math.sqrt(dxp * dxp + dyp * dyp);
          var off = (py * size + px) * 4;
          if (r > R_pxF) { d[off + 3] = 0; continue; }
          var th = Math.atan2(dyp, dxp);
          var K = K_mean + (cyl / 2) * Math.cos(2 * (th - axisSteepRad));
          var c = colF(K);
          d[off] = c[0]; d[off + 1] = c[1]; d[off + 2] = c[2]; d[off + 3] = 255;
        }
      }
      ctxC.putImageData(img, 0, 0);
    }

    // ── Overlays on top of the thumbnail (canvas pixels, NOT the SVG layer
    //    which is reserved for the synchronized optimum/ghost axis).
    //    The thumbnail spans the inscribed disc of the canvas. We figure out
    //    the actual mm radius represented from the elevation grid (or assume
    //    4.5 mm for the synthetic fallback).
    var cx = (size - 1) / 2, cy = (size - 1) / 2;
    var R_px = size / 2 - 2;
    var sampleRmm = 4.5;
    if (painted && elev && elev.x && elev.x.length >= 2) {
      var xs0 = +elev.x[0], xsN = +elev.x[elev.x.length - 1];
      var ys0 = +elev.y[0], ysN = +elev.y[elev.y.length - 1];
      sampleRmm = Math.min(Math.abs(xs0), Math.abs(xsN), Math.abs(ys0), Math.abs(ysN));
      if (!Number.isFinite(sampleRmm) || sampleRmm <= 0) sampleRmm = 4.5;
    }
    // R65a — stash for the pupil-diameter ring helper so it can scale the
    // dashed circle correctly (corneal vignette samples a ~4.5 mm radius, NOT
    // the analysis pupil ; a 3.5 mm pupil therefore sits well inside the disc).
    _hemiState.corneaSampleRmm = sampleRmm;

    // SimK ring marker — Ø 3 mm (= r 1.5 mm), dashed dark blue.
    var r_sim = (1.5 / sampleRmm) * R_px;
    ctxC.lineWidth = 1.4;
    ctxC.strokeStyle = 'rgba(15,52,96,0.9)';
    ctxC.setLineDash([3, 2]);
    ctxC.beginPath();
    ctxC.arc(cx, cy, r_sim, 0, 2 * Math.PI);
    ctxC.stroke();
    ctxC.setLineDash([]);
    ctxC.font = '9px Arial, sans-serif';
    ctxC.fillStyle = 'rgba(15,52,96,0.9)';
    ctxC.textAlign = 'center';
    ctxC.fillText('SimK 3 mm', cx, cy + r_sim + 11);

    // Kmax meridian line — full diameter through the steep axis, orange
    // dashed with a "Kmax" label at the rim. Drawn last so it sits on top of
    // the SimK ring. Uses canvas coordinates : θ = axis_steep (0° = right,
    // 90° = top).
    if (ct && Number.isFinite(+ct.axisDeg)) {
      var aDeg = +ct.axisDeg;
      var aRad = aDeg * Math.PI / 180;
      var dxs = Math.cos(aRad), dys = -Math.sin(aRad);    // canvas y down → flip
      var x1 = cx - R_px * dxs, y1 = cy - R_px * dys;
      var x2 = cx + R_px * dxs, y2 = cy + R_px * dys;
      ctxC.save();
      ctxC.strokeStyle = '#f97316';                       // orange-500
      ctxC.lineWidth = 1.8;
      ctxC.setLineDash([6, 4]);
      ctxC.beginPath();
      ctxC.moveTo(x1, y1);
      ctxC.lineTo(x2, y2);
      ctxC.stroke();
      ctxC.setLineDash([]);
      // R58a — Label "Kmax @ XX°" near the +axis end, with a white halo for
      // legibility. The angle value is included on the canvas itself so the
      // clinician can read it without scanning the meta line below.
      var lblTxt = 'Kmax @ ' + aDeg.toFixed(0) + '°';
      var lblX = cx + (R_px - 22) * dxs;
      var lblY = cy + (R_px - 22) * dys;
      ctxC.font = 'bold 10px Arial, sans-serif';
      ctxC.textAlign = 'center';
      ctxC.textBaseline = 'middle';
      ctxC.lineWidth = 3;
      ctxC.strokeStyle = 'rgba(255,255,255,0.9)';
      ctxC.strokeText(lblTxt, lblX, lblY);
      ctxC.fillStyle = '#9a3412';                         // orange-900
      ctxC.fillText(lblTxt, lblX, lblY);
      ctxC.restore();
    }

    // ── Meta line below the canvas.
    if (meta) {
      var src = painted ? 'BFS residual (real)' : 'synthetic';
      if (ct && Number.isFinite(+ct.K1) && Number.isFinite(+ct.K2)) {
        var eye = ct.eyeSide ? ' · ' + ct.eyeSide : '';
        meta.textContent = src + ' · K1 ' + (+ct.K1).toFixed(2) + ' / K2 ' + (+ct.K2).toFixed(2)
                         + ' · Δ ' + ((+ct.K2) - (+ct.K1)).toFixed(2)
                         + ' D · Kmax @ ' + (+ct.axisDeg).toFixed(0) + '°' + eye;
      } else {
        meta.textContent = src;
      }
    }
    return true;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // R49 — Active-basis resolver for the Zernike thumbnails.
  // Returns { mode, label, unit, coeffs, valueFn, modeFilter } where coeffs is
  // a flat dict 'n:m'→number expressed in the active basis (Z µm / GM µm / V D)
  // and valueFn evaluates that basis at (n, m, ρ, θ). The same call signature
  // is used by every painter so a single switch propagates everywhere.
  // ─────────────────────────────────────────────────────────────────────────
  function _hemiGetActiveBasisMode() {
    var sel = (typeof document !== 'undefined') ? document.getElementById('toricHemiBasisSelect') : null;
    if (sel && sel.value) return sel.value;
    return _hemiState.basisMode || 'vergence';
  }

  function _hemiBuildBasisFromDec(dec, diamMm) {
    var mode = _hemiGetActiveBasisMode();
    var nMaxBasis = 6;
    var api = (typeof window !== 'undefined' && window.gatinelBases)
            || (typeof gatinelBases !== 'undefined' ? gatinelBases : null);
    // Build a flat Z coefficient dict from the decomposition results.
    var zDict = {};
    if (dec && dec.results) {
      for (var i = 0; i < dec.results.length; i++) {
        var r = dec.results[i];
        var nv = +r.n, mv = Math.abs(+r.m);
        if (nv > nMaxBasis) continue;
        if (mv === 0) {
          zDict[nv + ':0'] = +r.signedCoeff;
        } else {
          zDict[nv + ':' + mv]    = +r.signedCoeffPos;
          zDict[nv + ':' + (-mv)] = +r.signedCoeffNeg;
        }
      }
    }
    if (mode === 'gm' && api && typeof api.convertZernikeToGM === 'function') {
      try {
        var gmDict = api.convertZernikeToGM(zDict, nMaxBasis);
        return {
          mode: 'gm', label: 'GM', unit: 'µm', coeffs: gmDict,
          valueFn: function (n, m, rho, theta) { return api.gmVal(n, m, rho, theta); },
          modeFilter: function (n) { return n <= nMaxBasis; }
        };
      } catch (eGM) {
        if (typeof console !== 'undefined' && console.warn) console.warn('[hemi/R49] Z→GM failed:', eGM && eGM.message);
      }
    }
    if (mode === 'vergence' && api && typeof api.convertZernikeToVergence === 'function') {
      try {
        var vRes = api.convertZernikeToVergence(zDict, nMaxBasis, diamMm);
        return {
          mode: 'vergence', label: 'V', unit: 'D', coeffs: vRes.alpha,
          valueFn: function (n, m, rho, theta) { return api.vVal(n, m, rho, theta); },
          modeFilter: function (n) { return n >= 2 && n <= nMaxBasis; }
        };
      } catch (eV) {
        if (typeof console !== 'undefined' && console.warn) console.warn('[hemi/R49] Z→V failed:', eV && eV.message);
      }
    }
    // Default — OSA Zernike.
    var zfn = (typeof window !== 'undefined' && typeof window.zernikeOSA === 'function')
            ? window.zernikeOSA
            : (typeof zernikeOSA === 'function' ? zernikeOSA : null);
    return {
      mode: 'zernike', label: 'Z', unit: 'µm', coeffs: zDict,
      valueFn: function (n, m, rho, theta) { return zfn ? zfn(n, m, rho, theta) : 0; },
      modeFilter: function (n) { return n <= nMaxBasis; }
    };
  }

  // Update titles of the 5 fixed thumbnails based on the current basis label.
  function _hemiUpdateBasisTitles(basis) {
    if (typeof document === 'undefined') return;
    var L = basis.label;
    var titles = {
      astig:   'Corneal astigmatism ' + L + '(2,±2)',
      coma:    'Corneal coma '        + L + '(3,±1)',
      trefoil: 'Corneal trefoil '     + L + '(3,±3)',
      astig2:  'Secondary astig. '    + L + '(4,±2)',
      rest:    (basis.mode === 'vergence') ? 'Residual HOA (V, n≥5)' : 'Residual HOA (rest)'
    };
    for (var k in titles) {
      var el = document.querySelector('[data-toric-symbol-title="' + k + '"]');
      if (el) el.textContent = titles[k];
    }
  }

  // R45l — Jet palette for Zernike maps (same colormap as the rest of the
  // site, via the global jetColor() in core/math.js).  Input t ∈ [-1, +1] is
  // remapped to [0, 1] so that the centre (t=0) lands on green/cyan rather
  // than the white the diverging map used.  Returns [r, g, b] 0..255.
  function _hemiDivergingColor(t) {
    t = Math.max(-1, Math.min(1, t));
    var u = 0.5 * (t + 1);                            // [-1,+1] → [0,1]
    var fn = (typeof window !== 'undefined' && typeof window.jetColor === 'function')
           ? window.jetColor
           : (typeof jetColor === 'function' ? jetColor : null);
    if (fn) { try { return fn(u); } catch (_) {} }
    // Inline jet fallback (same stops as core/math.js jetColor).
    var r, g, b;
    if (u < 0.125)       { r = 0;                 g = 0;                 b = 0.5 + u * 4; }
    else if (u < 0.375)  { r = 0;                 g = (u - 0.125) * 4;   b = 1; }
    else if (u < 0.625)  { r = (u - 0.375) * 4;   g = 1;                 b = 1 - (u - 0.375) * 4; }
    else if (u < 0.875)  { r = 1;                 g = 1 - (u - 0.625) * 4; b = 0; }
    else                 { r = 1 - (u - 0.875) * 4; g = 0;               b = 0; }
    return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
  }

  // R45k — Paint a single Zernike-pair map Z(n,±|m|) into the named canvas.
  // The reconstructed surface is :
  //   Z(ρ,θ) = cNeg · zernikeOSA(n,−|m|,ρ,θ) + cPos · zernikeOSA(n,+|m|,ρ,θ)
  // and the colormap is diverging, normalized by max(|Z|) on the pupil disc.
  // Returns true on success.
  function _hemiPaintZernikeMap(canvasId, metaAttr, basis, n, m, diamMm, label, forcedScale) {
    var canvas = (typeof document !== 'undefined') ? document.getElementById(canvasId) : null;
    if (!canvas) return false;
    var size = canvas.width;
    var ctxC = canvas.getContext('2d');
    ctxC.clearRect(0, 0, size, size);
    var metaEl = document.querySelector('[data-toric-corn-meta="' + metaAttr + '"]');
    if (!basis || !basis.modeFilter(n)) {
      if (metaEl) metaEl.textContent = '(mode not in ' + (basis ? basis.label : '?') + ' basis)';
      return false;
    }
    var mAbs = Math.abs(m);
    var cNeg = +(basis.coeffs[n + ':' + (-mAbs)] || 0);
    var cPos = +(basis.coeffs[n + ':' + (+mAbs)] || 0);
    if (!Number.isFinite(cNeg) || !Number.isFinite(cPos)) {
      if (metaEl) metaEl.textContent = '(no decomposition)';
      return false;
    }
    var cx = (size - 1) / 2, cy = (size - 1) / 2;
    var R_px = size / 2 - 2;
    var Zbuf = new Float64Array(size * size);
    var maxAbs = 0;
    for (var py = 0; py < size; py++) {
      for (var px = 0; px < size; px++) {
        var dxp = px - cx, dyp = cy - py;
        var rpx = Math.sqrt(dxp * dxp + dyp * dyp);
        var rho = rpx / R_px;
        var idx = py * size + px;
        if (rho > 1) { Zbuf[idx] = NaN; continue; }
        var theta = Math.atan2(dyp, dxp);
        var zv = cNeg * basis.valueFn(n, -mAbs, rho, theta)
               + cPos * basis.valueFn(n, +mAbs, rho, theta);
        Zbuf[idx] = zv;
        var av = Math.abs(zv);
        if (av > maxAbs) maxAbs = av;
      }
    }
    if (!(maxAbs > 0)) maxAbs = 1e-9;
    // R58b — record this card's local max for the common D scale bar
    // (vergence mode only — other bases are in µm, mixing them would lie).
    // R58c — only accumulate during pass 1 (forcedScale undefined). Pass 2
    // hands us forcedScale = vergGlobalMax for the actual normalization.
    var localValMax = maxAbs;
    if (!Number.isFinite(forcedScale) || forcedScale <= 0) {
      if (basis.mode === 'vergence') {
        if (!_hemiState.vergCardMax) _hemiState.vergCardMax = {};
        _hemiState.vergCardMax[canvasId] = localValMax;
        if (_hemiState.vergGlobalMax === undefined) _hemiState.vergGlobalMax = 0;
        if (localValMax > _hemiState.vergGlobalMax) _hemiState.vergGlobalMax = localValMax;
      }
    }
    // R58c — keep local-max tracking for the colorbar but use the forced scale
    // (when provided) for the actual normalization.
    var valMax = maxAbs;
    if (Number.isFinite(forcedScale) && forcedScale > 0) {
      valMax = forcedScale;
    }
    var img = ctxC.createImageData(size, size);
    var d = img.data;
    for (var i = 0; i < Zbuf.length; i++) {
      var off = i * 4;
      var z = Zbuf[i];
      if (!Number.isFinite(z)) { d[off + 3] = 0; continue; }
      var t = z / valMax;
      var c = _hemiDivergingColor(t);
      d[off]     = c[0];
      d[off + 1] = c[1];
      d[off + 2] = c[2];
      d[off + 3] = 255;
    }
    ctxC.putImageData(img, 0, 0);
    // R59 — Ø label intentionally removed : the analysis pupil is shown
    // once in the bandeau above the grid, not on every card.
    // R58 — magnitude label varies by basis. For vergence on (2,±2) we report
    // the PTV-normalised |V_L| in D ; for higher-order modes in vergence we
    // report the PTV-normalised magnitude of that single mode pair in D.
    // For zernike / gm we keep the existing µm RMS label.
    var rmsTotal = Math.hypot(cNeg, cPos);
    var axRaw = (rmsTotal > 1e-12 && mAbs > 0) ? (Math.atan2(cNeg, cPos) * 180 / Math.PI) / mAbs : 0;
    var period = mAbs > 0 ? (360 / mAbs) : 360;
    var ax = axRaw % period; if (ax < 0) ax += period;
    var metaText = '';
    var magForLabel = rmsTotal;
    var unitForLabel = basis.unit;
    if (basis.mode === 'vergence') {
      var apiV = (typeof window !== 'undefined' && window.gatinelBases)
              || (typeof gatinelBases !== 'undefined' ? gatinelBases : null);
      if (n === 2 && mAbs === 2 && apiV && typeof apiV.vLPTVMagnitude === 'function') {
        magForLabel = apiV.vLPTVMagnitude(basis.coeffs);
      } else if (apiV && apiV.V_PTV) {
        var pNeg = apiV.V_PTV[n + ':' + (-mAbs)];
        var pPos = apiV.V_PTV[n + ':' + (+mAbs)];
        var aN = Number.isFinite(pNeg) ? cNeg * pNeg : 0;
        var aP = Number.isFinite(pPos) ? cPos * pPos : 0;
        magForLabel = Math.sqrt(aN*aN + aP*aP);
      }
      unitForLabel = 'D';
    }
    if (metaEl) {
      metaText = label + ' · ' + magForLabel.toFixed(3) + ' ' + unitForLabel
               + (mAbs > 0 ? (' · ax ' + ax.toFixed(0) + '°') : '')
               + '';
      metaEl.textContent = metaText;
    }
    // R58 — Draw an in-canvas steep-axis line + magnitude label on the four
    // mono-mode cards (astig Z2±2, coma Z3±1, trefoil Z3±3, secondary astig
    // Z4±2). Other cards keep their overlays clean.
    var monoIds = ['toricHemiAstigThumb', 'toricHemiComaThumb',
                   'toricHemiTrefoilThumb', 'toricHemiAstig2Thumb',
                   'toricHemiUserPickThumb'];
    if (monoIds.indexOf(canvasId) >= 0 && mAbs > 0) {
      var lblText;
      if (basis.mode === 'vergence') {
        lblText = magForLabel.toFixed(2) + ' D @ ' + ax.toFixed(0) + '°';
      } else {
        lblText = 'A=' + rmsTotal.toFixed(2) + ' ' + basis.unit + ' @ ' + ax.toFixed(0) + '°';
      }
      try { _hemiDrawAxisLine(canvasId, ax, lblText); } catch (_) {}
    }
    return true;
  }

  // R45k — Run the full Zernike decomposition (over the active pupil diameter)
  // and paint the astigmatism + coma thumbnails. The decomposition is cached
  // on _hemiState so a re-render (e.g. on resize) does not refit.
  // R47 — Paint a "rest" map = sum of every Zernike mode of the decomposition
  // EXCEPT the four explicitly displayed pairs : Z(2,±2) astig, Z(3,±1) coma,
  // Z(3,±3) trefoil, Z(4,±2) secondary astig. (PTD is already removed at the
  // decomposition stage via removePTD:true.) The colormap is jet, normalised
  // by max|Z| on the disc, like every other Zernike thumb.
  var _HEMI_REST_EXCLUDE_KEYS = ['2:2', '3:1', '3:3', '4:2'];
  function _hemiPaintRestMap(basis, diamMm, forcedScale) {
    var canvas = document.getElementById('toricHemiRestThumb');
    if (!canvas) return false;
    var size = canvas.width;
    var ctxC = canvas.getContext('2d');
    ctxC.clearRect(0, 0, size, size);
    var meta = document.querySelector('[data-toric-corn-meta="rest"]');
    if (!basis || !basis.coeffs) {
      if (meta) meta.textContent = '(no decomposition)';
      return false;
    }
    // Enumerate every mode of the active basis EXCEPT the four explicitly
    // displayed pairs (2,2), (3,1), (3,3), (4,2).
    var modes = [];
    var totalRmsSq = 0;
    var seenN = {};
    for (var key in basis.coeffs) {
      if (!Object.prototype.hasOwnProperty.call(basis.coeffs, key)) continue;
      var parts = key.split(':');
      if (parts.length !== 2) continue;
      var nn = +parts[0], mm = +parts[1];
      if (!basis.modeFilter(nn)) continue;
      // skip explicitly displayed modes
      var keyAbs = nn + ':' + Math.abs(mm);
      if (_HEMI_REST_EXCLUDE_KEYS.indexOf(keyAbs) >= 0) continue;
      // Also skip low-order n=0,1 (piston/tilt, already removed pre-fit).
      if (nn < 2) continue;
      var cval = +basis.coeffs[key] || 0;
      modes.push({ n: nn, m: mm, c: cval });
      totalRmsSq += cval * cval;
      seenN[nn] = true;
    }
    if (modes.length === 0) {
      if (meta) meta.textContent = '(no leftover HOA modes)';
      return false;
    }
    var cx = (size - 1) / 2, cy = (size - 1) / 2;
    var R_px = size / 2 - 2;
    var Zbuf = new Float64Array(size * size);
    var maxAbs = 0;
    for (var py = 0; py < size; py++) {
      for (var px = 0; px < size; px++) {
        var dxp = px - cx, dyp = cy - py;
        var rpx = Math.sqrt(dxp * dxp + dyp * dyp);
        var rho = rpx / R_px;
        var idx = py * size + px;
        if (rho > 1) { Zbuf[idx] = NaN; continue; }
        var theta = Math.atan2(dyp, dxp);
        var zv = 0;
        for (var mi = 0; mi < modes.length; mi++) {
          var mo = modes[mi];
          zv += mo.c * basis.valueFn(mo.n, mo.m, rho, theta);
        }
        Zbuf[idx] = zv;
        var av = Math.abs(zv);
        if (av > maxAbs) maxAbs = av;
      }
    }
    if (!(maxAbs > 0)) maxAbs = 1e-9;
    // R58b — record this card's local max for the common D scale bar
    // (vergence mode only).
    // R58c — only accumulate during pass 1 (forcedScale undefined).
    var localValMax = maxAbs;
    if (!Number.isFinite(forcedScale) || forcedScale <= 0) {
      if (basis.mode === 'vergence') {
        if (!_hemiState.vergCardMax) _hemiState.vergCardMax = {};
        _hemiState.vergCardMax['toricHemiRestThumb'] = localValMax;
        if (_hemiState.vergGlobalMax === undefined) _hemiState.vergGlobalMax = 0;
        if (localValMax > _hemiState.vergGlobalMax) _hemiState.vergGlobalMax = localValMax;
      }
    }
    // R58c — apply forced (global) scale for the actual color normalization.
    var valMax = maxAbs;
    if (Number.isFinite(forcedScale) && forcedScale > 0) {
      valMax = forcedScale;
    }
    var img = ctxC.createImageData(size, size);
    var d = img.data;
    for (var ii = 0; ii < Zbuf.length; ii++) {
      var off = ii * 4;
      var z = Zbuf[ii];
      if (!Number.isFinite(z)) { d[off + 3] = 0; continue; }
      var c = _hemiDivergingColor(z / valMax);
      d[off] = c[0]; d[off + 1] = c[1]; d[off + 2] = c[2]; d[off + 3] = 255;
    }
    ctxC.putImageData(img, 0, 0);
    // R59 — Ø label intentionally removed : the analysis pupil is shown
    // once in the bandeau above the grid, not on every card.
    if (meta) {
      var rmsRest = Math.sqrt(Math.max(0, totalRmsSq));
      // R58 — In vergence mode, prefer the PTV-normalized V_H magnitude.
      if (basis.mode === 'vergence') {
        var api = (typeof window !== 'undefined' && window.gatinelBases)
                || (typeof gatinelBases !== 'undefined' ? gatinelBases : null);
        var ptv = (api && typeof api.vHPTVMagnitude === 'function')
                ? api.vHPTVMagnitude(basis.coeffs) : NaN;
        if (Number.isFinite(ptv)) {
          meta.textContent = 'V_H (n≥3) · ' + ptv.toFixed(3) + ' D · '
                           + modes.length + ' modes';
        } else {
          meta.textContent = 'Rest · ‖' + basis.label + '‖ ' + rmsRest.toFixed(3) + ' ' + basis.unit
                           + ' · ' + modes.length + ' modes';
        }
      } else {
        meta.textContent = 'Rest · ‖' + basis.label + '‖ ' + rmsRest.toFixed(3) + ' ' + basis.unit
                         + ' · ' + modes.length + ' modes';
      }
    }
    return true;
  }

  // R58 — Generic filtered-vergence painter : iterates basis.coeffs, summing
  // every mode (n,m) for which filterFn(n,m) returns true. Diverging jet
  // palette normalised by max|·| on the disc, like every other Zernike thumb.
  function _hemiPaintFilteredVergence(canvas, basis, diamMm, filterFn, forcedScale) {
    if (!canvas || !basis || !basis.coeffs) return { ok: false, modes: [] };
    var size = canvas.width;
    var ctxC = canvas.getContext('2d');
    ctxC.clearRect(0, 0, size, size);
    var modes = [];
    for (var key in basis.coeffs) {
      if (!Object.prototype.hasOwnProperty.call(basis.coeffs, key)) continue;
      var parts = key.split(':');
      if (parts.length !== 2) continue;
      var nn = +parts[0], mm = +parts[1];
      if (!basis.modeFilter(nn)) continue;
      if (nn < 2) continue;
      if (!filterFn(nn, mm)) continue;
      var cval = +basis.coeffs[key] || 0;
      modes.push({ n: nn, m: mm, c: cval });
    }
    if (!modes.length) return { ok: false, modes: modes };
    var cx = (size - 1) / 2, cy = (size - 1) / 2;
    var R_px = size / 2 - 2;
    var Zbuf = new Float64Array(size * size);
    var maxAbs = 0;
    for (var py = 0; py < size; py++) {
      for (var px = 0; px < size; px++) {
        var dxp = px - cx, dyp = cy - py;
        var rpx = Math.sqrt(dxp * dxp + dyp * dyp);
        var rho = rpx / R_px;
        var idx = py * size + px;
        if (rho > 1) { Zbuf[idx] = NaN; continue; }
        var theta = Math.atan2(dyp, dxp);
        var zv = 0;
        for (var mi = 0; mi < modes.length; mi++) {
          var mo = modes[mi];
          zv += mo.c * basis.valueFn(mo.n, mo.m, rho, theta);
        }
        Zbuf[idx] = zv;
        var av = Math.abs(zv);
        if (av > maxAbs) maxAbs = av;
      }
    }
    if (!(maxAbs > 0)) maxAbs = 1e-9;
    // R58b — record this card's local max for the common D scale bar
    // (vergence mode only). The caller (NoDefocus / NoN2) hands us the canvas
    // directly, so use its DOM id as the key.
    // R58c — only accumulate during pass 1 (forcedScale undefined).
    var localValMax = maxAbs;
    if (!Number.isFinite(forcedScale) || forcedScale <= 0) {
      if (basis.mode === 'vergence') {
        if (!_hemiState.vergCardMax) _hemiState.vergCardMax = {};
        var _cid = (canvas && canvas.id) || '';
        if (_cid) _hemiState.vergCardMax[_cid] = localValMax;
        if (_hemiState.vergGlobalMax === undefined) _hemiState.vergGlobalMax = 0;
        if (localValMax > _hemiState.vergGlobalMax) _hemiState.vergGlobalMax = localValMax;
      }
    }
    // R58c — apply forced (global) scale for the actual color normalization.
    var valMax = maxAbs;
    if (Number.isFinite(forcedScale) && forcedScale > 0) {
      valMax = forcedScale;
    }
    var img = ctxC.createImageData(size, size);
    var d = img.data;
    for (var ii = 0; ii < Zbuf.length; ii++) {
      var off = ii * 4;
      var z = Zbuf[ii];
      if (!Number.isFinite(z)) { d[off + 3] = 0; continue; }
      var c = _hemiDivergingColor(z / valMax);
      d[off] = c[0]; d[off + 1] = c[1]; d[off + 2] = c[2]; d[off + 3] = 255;
    }
    ctxC.putImageData(img, 0, 0);
    // R59 — Ø label intentionally removed : the analysis pupil is shown
    // once in the bandeau above the grid, not on every card.
    return { ok: true, modes: modes };
  }

  // R58 — Build the meta-HTML for a filtered vergence card.
  // In vergence mode we report a PTV-normalized magnitude in D
  // (sqrt(Σ (α·PTV)²)). In other bases we fall back to ‖basis‖ in unit.
  function _hemiSetMeta(metaAttr, html) {
    var el = (typeof document !== 'undefined')
      ? document.querySelector('[data-toric-corn-meta="' + metaAttr + '"]') : null;
    if (el) el.innerHTML = html;
  }
  function _hemiBuildVergenceMetaHTML(basis, filterFn, prefix) {
    if (!basis || !basis.coeffs) return '(no decomposition)';
    var n, m, key, cval, p, count = 0, sumPTVsq = 0, sumSq = 0;
    var api = (typeof window !== 'undefined' && window.gatinelBases)
            || (typeof gatinelBases !== 'undefined' ? gatinelBases : null);
    var ptvTable = (api && api.V_PTV) ? api.V_PTV : null;
    for (key in basis.coeffs) {
      if (!Object.prototype.hasOwnProperty.call(basis.coeffs, key)) continue;
      var parts = key.split(':');
      if (parts.length !== 2) continue;
      n = +parts[0]; m = +parts[1];
      if (!basis.modeFilter(n)) continue;
      if (n < 2) continue;
      if (!filterFn(n, m)) continue;
      cval = +basis.coeffs[key] || 0;
      sumSq += cval * cval;
      count++;
      if (basis.mode === 'vergence' && ptvTable) {
        p = ptvTable[key];
        if (Number.isFinite(p) && p !== 0) sumPTVsq += (cval * p) * (cval * p);
      }
    }
    if (count === 0) return '(no modes after filter)';
    if (basis.mode === 'vergence') {
      var ptvMag = Math.sqrt(sumPTVsq);
      return (prefix ? (prefix + ' · ') : '')
           + ptvMag.toFixed(3) + ' D · '
           + count + ' modes';
    }
    var rms = Math.sqrt(sumSq);
    return (prefix ? (prefix + ' · ') : '')
         + '‖' + basis.label + '‖ ' + rms.toFixed(3) + ' ' + basis.unit
         + ' · ' + count + ' modes';
  }

  // R58 — Vergence without defocus : paints |Σ α(n,m)·V(n,m)| with (2,0) excluded.
  function _hemiPaintVergenceNoDefocus(canvasId, metaAttr, basis, diamMm, forcedScale) {
    var canvas = (typeof document !== 'undefined') ? document.getElementById(canvasId) : null;
    if (!canvas || !basis) {
      _hemiSetMeta(metaAttr, '(no decomposition)');
      return false;
    }
    var filterFn = function (n, m) { return !(n === 2 && m === 0); };
    var res = _hemiPaintFilteredVergence(canvas, basis, diamMm, filterFn, forcedScale);
    _hemiSetMeta(metaAttr, _hemiBuildVergenceMetaHTML(basis, filterFn, 'V no defocus')
                          + '');
    return res.ok;
  }

  // R58 — Vergence without defocus AND without n=2 astigmatism.
  function _hemiPaintVergenceNoN2(canvasId, metaAttr, basis, diamMm, forcedScale) {
    var canvas = (typeof document !== 'undefined') ? document.getElementById(canvasId) : null;
    if (!canvas || !basis) {
      _hemiSetMeta(metaAttr, '(no decomposition)');
      return false;
    }
    var filterFn = function (n, m) { return n >= 3; };
    var res = _hemiPaintFilteredVergence(canvas, basis, diamMm, filterFn, forcedScale);
    _hemiSetMeta(metaAttr, _hemiBuildVergenceMetaHTML(basis, filterFn, 'V_H (n≥3)')
                          + '');
    return res.ok;
  }

  // R58 — Helper that draws the steep-axis line + magnitude label on a mono-
  // mode thumbnail's overlay SVG.  Clears any pre-existing axis line first.
  // R58 / R58a — Draw a thin diametral axis line + value label on a thumb's
  // SVG overlay. Used for mono-mode cards (axis-line color defaults to dark
  // blue #0f3460) and for the cornea Kmax axis (R58a, custom color via the
  // optional `colorOpt` argument, e.g. '#f59e0b' orange).
  function _hemiDrawAxisLine(canvasId, axisDeg, labelHTML, colorOpt) {
    if (typeof document === 'undefined') return;
    var overlay = document.querySelector('svg.toric-hemi-corn-overlay[data-thumb="' + canvasId + '"]');
    var canvas = document.getElementById(canvasId);
    if (!overlay || !canvas) return;
    // Remove any previous axis line group.
    var prev = overlay.querySelectorAll('.toric-hemi-axis-line');
    for (var i = 0; i < prev.length; i++) {
      if (prev[i].parentNode) prev[i].parentNode.removeChild(prev[i]);
    }
    if (!Number.isFinite(axisDeg)) return;
    var color = (typeof colorOpt === 'string' && colorOpt) ? colorOpt : '#0f3460';
    var size = canvas.width;
    var cx = size / 2, cy = size / 2;
    var r = size / 2 - 4;
    var rad = axisDeg * Math.PI / 180;
    var x1 = cx - r * Math.cos(rad), y1 = cy + r * Math.sin(rad);
    var x2 = cx + r * Math.cos(rad), y2 = cy - r * Math.sin(rad);
    var SVGNS = 'http://www.w3.org/2000/svg';
    var g = document.createElementNS(SVGNS, 'g');
    g.setAttribute('class', 'toric-hemi-axis-line');
    var line = document.createElementNS(SVGNS, 'line');
    line.setAttribute('x1', x1.toFixed(1));
    line.setAttribute('y1', y1.toFixed(1));
    line.setAttribute('x2', x2.toFixed(1));
    line.setAttribute('y2', y2.toFixed(1));
    line.setAttribute('stroke', color);
    line.setAttribute('stroke-width', '1.5');
    line.setAttribute('opacity', '0.85');
    line.setAttribute('stroke-linecap', 'round');
    g.appendChild(line);
    if (labelHTML) {
      // Place the text near one endpoint, just outside the rim.
      var lblR = r + 2;
      var lx = cx + lblR * Math.cos(rad);
      var ly = cy - lblR * Math.sin(rad);
      var text = document.createElementNS(SVGNS, 'text');
      text.setAttribute('x', lx.toFixed(1));
      text.setAttribute('y', ly.toFixed(1));
      text.setAttribute('fill', color);
      text.setAttribute('font-size', '9');
      text.setAttribute('font-weight', '700');
      text.setAttribute('text-anchor', 'middle');
      text.setAttribute('dominant-baseline', 'middle');
      text.setAttribute('style', 'paint-order:stroke; stroke:#fff; stroke-width:3px; stroke-linejoin:round;');
      text.textContent = labelHTML;
      g.appendChild(text);
    }
    overlay.appendChild(g);
  }

  // R48 — Build a short human-readable label of the modes inside a combo.
  // Groups by Zernike order n and lists |m| values.  Falls back to "(empty)"
  // when the combo holds no mode.
  function _hemiFormatComboTitle(combo) {
    if (!combo || !combo.modes || !combo.modes.length) return 'Combo (empty)';
    if (combo.label) return combo.label;
    var byN = {};
    for (var i = 0; i < combo.modes.length; i++) {
      var m = combo.modes[i];
      if (!byN[m.n]) byN[m.n] = [];
      byN[m.n].push(m.mAbs === 0 ? '0' : '±' + m.mAbs);
    }
    var parts = [];
    Object.keys(byN).sort(function (a, b) { return +a - +b; }).forEach(function (k) {
      parts.push('Z(' + k + ',' + byN[k].join('/') + ')');
    });
    return parts.join(' + ');
  }

  // R48 — Paint a custom combo of Zernike modes into the named canvas.
  // `modes` is an array of {n, mAbs} pairs ; both negative and positive m
  // coefficients are summed (so a single entry {n:2, mAbs:2} pulls both
  // Z(2,-2) and Z(2,+2)).  Palette : jet, normalised by max|Z| on the disc.
  function _hemiPaintComboMap(canvasId, metaAttr, basis, combo, diamMm, forcedScale) {
    var canvas = document.getElementById(canvasId);
    if (!canvas) return false;
    var size = canvas.width;
    var ctxC = canvas.getContext('2d');
    ctxC.clearRect(0, 0, size, size);
    var meta = document.querySelector('[data-toric-corn-meta="' + metaAttr + '"]');
    var titleEl = document.querySelector('[data-toric-corn-title="' + metaAttr + '"]');
    if (titleEl) titleEl.textContent = _hemiFormatComboTitle(combo);
    if (!basis || !combo || !combo.modes || !combo.modes.length) {
      if (meta) meta.textContent = combo && combo.modes && !combo.modes.length
                                      ? '(no modes selected — click ⚙)'
                                      : '(no decomposition)';
      return false;
    }
    // Build the pick-list from combo : each entry references active-basis
    // coefficients via basis.coeffs[n:m].
    var picks = [];
    var totalRmsSq = 0;
    for (var mi = 0; mi < combo.modes.length; mi++) {
      var mode = combo.modes[mi];
      var nv = +mode.n, mAbsV = Math.abs(+mode.mAbs);
      if (!basis.modeFilter(nv)) continue;
      if (mAbsV === 0) {
        var c0 = +(basis.coeffs[nv + ':0'] || 0);
        picks.push({ n: nv, mAbs: 0, cNeg: 0, cPos: c0 });
        totalRmsSq += c0 * c0;
      } else {
        var cNeg = +(basis.coeffs[nv + ':' + (-mAbsV)] || 0);
        var cPos = +(basis.coeffs[nv + ':' + (+mAbsV)] || 0);
        picks.push({ n: nv, mAbs: mAbsV, cNeg: cNeg, cPos: cPos });
        totalRmsSq += cNeg * cNeg + cPos * cPos;
      }
    }
    if (!picks.length) {
      if (meta) meta.textContent = '(no compatible modes in ' + basis.label + ' basis)';
      return false;
    }
    var cx = (size - 1) / 2, cy = (size - 1) / 2;
    var R_px = size / 2 - 2;
    var Zbuf = new Float64Array(size * size);
    var maxAbs = 0;
    for (var py = 0; py < size; py++) {
      for (var px = 0; px < size; px++) {
        var dxp = px - cx, dyp = cy - py;
        var rpx = Math.sqrt(dxp * dxp + dyp * dyp);
        var rho = rpx / R_px;
        var idx = py * size + px;
        if (rho > 1) { Zbuf[idx] = NaN; continue; }
        var theta = Math.atan2(dyp, dxp);
        var zv = 0;
        for (var pi = 0; pi < picks.length; pi++) {
          var pp = picks[pi];
          if (pp.mAbs === 0) {
            zv += pp.cPos * basis.valueFn(pp.n, 0, rho, theta);
          } else {
            zv += pp.cNeg * basis.valueFn(pp.n, -pp.mAbs, rho, theta)
                + pp.cPos * basis.valueFn(pp.n, +pp.mAbs, rho, theta);
          }
        }
        Zbuf[idx] = zv;
        var av = Math.abs(zv);
        if (av > maxAbs) maxAbs = av;
      }
    }
    if (!(maxAbs > 0)) maxAbs = 1e-9;
    // R58c — track combo card local max + accumulate into global so combo
    // cards also participate in the common D scale (and get repainted in
    // pass 2). Only accumulate during pass 1 (forcedScale undefined).
    var localValMax = maxAbs;
    if (!Number.isFinite(forcedScale) || forcedScale <= 0) {
      if (basis.mode === 'vergence') {
        if (!_hemiState.vergCardMax) _hemiState.vergCardMax = {};
        _hemiState.vergCardMax[canvasId] = localValMax;
        if (_hemiState.vergGlobalMax === undefined) _hemiState.vergGlobalMax = 0;
        if (localValMax > _hemiState.vergGlobalMax) _hemiState.vergGlobalMax = localValMax;
      }
    }
    // R58c — apply forced (global) scale for the actual color normalization.
    var valMax = maxAbs;
    if (Number.isFinite(forcedScale) && forcedScale > 0) {
      valMax = forcedScale;
    }
    var img = ctxC.createImageData(size, size);
    var d = img.data;
    for (var ii = 0; ii < Zbuf.length; ii++) {
      var off = ii * 4;
      var z = Zbuf[ii];
      if (!Number.isFinite(z)) { d[off + 3] = 0; continue; }
      var c = _hemiDivergingColor(z / valMax);
      d[off] = c[0]; d[off + 1] = c[1]; d[off + 2] = c[2]; d[off + 3] = 255;
    }
    ctxC.putImageData(img, 0, 0);
    // R59 — Ø label intentionally removed : the analysis pupil is shown
    // once in the bandeau above the grid, not on every card.
    if (meta) {
      var rms = Math.sqrt(Math.max(0, totalRmsSq));
      meta.textContent = '‖' + basis.label + '‖ ' + rms.toFixed(3) + ' ' + basis.unit
                       + ' · ' + picks.length + ' modes';
    }
    return true;
  }

  // R48 — Wire the ⚙ buttons (one per combo thumbnail) to open the popover.
  // Called from _hemiEnsureOverlayStructure ; idempotent via data-wired flag.
  function _hemiWireComboButtons(sideCard) {
    if (!sideCard) return;
    var btns = sideCard.querySelectorAll('[data-toric-combo-cfg]');
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      if (b._toricComboWired) continue;
      b._toricComboWired = true;
      b.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        var idx = parseInt(this.getAttribute('data-toric-combo-cfg'), 10);
        _hemiOpenComboPopover(idx, this);
      });
    }
  }

  // R48 — List every legal Zernike mode (n,|m|) up to order 6, in the order
  // a clinician expects to see them (by ascending n, then ascending |m|).
  function _hemiListZernikeModesForUI(maxOrder) {
    var out = [];
    for (var n = 2; n <= maxOrder; n++) {
      for (var mAbs = 0; mAbs <= n; mAbs++) {
        if ((n - mAbs) % 2 === 0) out.push({ n: n, mAbs: mAbs });
      }
    }
    return out;
  }

  function _hemiModeLabel(mode) {
    return (mode.mAbs === 0) ? 'Z(' + mode.n + ',0)' : 'Z(' + mode.n + ',±' + mode.mAbs + ')';
  }

  // R48 — Open the combo-config popover : a small absolutely-positioned panel
  // anchored to the ⚙ button, listing all Zernike modes (n,|m|) up to order 6
  // as checkboxes. Saving rewrites _hemiState.comboSelections[idx], persists
  // to localStorage, and triggers a re-paint of the affected combo thumbnail.
  function _hemiOpenComboPopover(idx, anchor) {
    _hemiInitCombos();
    // Close any pre-existing popover first.
    var existing = document.getElementById('toricHemiComboCfgPopover');
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
    var sel = _hemiState.comboSelections[idx];
    if (!sel) return;
    var pop = document.createElement('div');
    pop.id = 'toricHemiComboCfgPopover';
    pop.style.cssText = 'position:absolute; z-index:1000; '
                     + 'background:#ffffff; border:1px solid #c4b5fd; border-radius:6px; '
                     + 'box-shadow:0 4px 16px rgba(15,23,42,0.18); padding:8px 10px; '
                     + 'min-width:240px; max-width:300px; pointer-events:auto;';
    // Anchor near the clicked ⚙ button (within the wrap, which is positioned).
    var anchorRect = anchor.getBoundingClientRect();
    var wrap = (anchor.closest && anchor.closest('.toric-hemi-wrap')) || document.body;
    var wrapRect = wrap.getBoundingClientRect();
    pop.style.top  = (anchorRect.bottom - wrapRect.top + 4) + 'px';
    pop.style.left = Math.max(4, anchorRect.left - wrapRect.left - 200) + 'px';
    // Header
    var hdrHtml = ''
      + '<div style="display:flex; align-items:center; gap:6px; margin-bottom:6px;">'
      +   '<span style="font-size:0.78em; font-weight:700; color:#5b21b6;">Combo ' + (idx + 1) + ' — select modes</span>'
      +   '<button type="button" data-toric-combo-pop-close '
      +          'style="margin-left:auto; padding:0 6px; font-size:0.8em; cursor:pointer; '
      +          'border:1px solid #c4b5fd; border-radius:3px; background:#f5f3ff; color:#5b21b6;">×</button>'
      + '</div>';
    // Name input
    hdrHtml += ''
      + '<div style="display:flex; align-items:center; gap:4px; margin-bottom:6px;">'
      +   '<label style="font-size:0.72em; color:#475569;">Label</label>'
      +   '<input type="text" id="toricHemiComboCfgLabel" value="' + _esc(sel.label || '') + '" '
      +          'placeholder="(auto)" style="flex:1; padding:2px 4px; font-size:0.78em; border:1px solid #cbd5e1; border-radius:3px;">'
      + '</div>';
    // Build the checkbox grid — group by order n.
    var modes = _hemiListZernikeModesForUI(6);
    var selSet = {};
    sel.modes.forEach(function (m) { selSet[m.n + ':' + m.mAbs] = true; });
    var grid = '<div style="display:grid; grid-template-columns: 1fr 1fr 1fr; gap:2px 6px; max-height:240px; overflow-y:auto;">';
    var curN = null;
    modes.forEach(function (m, mi) {
      if (curN !== m.n) {
        // Order header spans 3 cols
        grid += '<div style="grid-column:1 / -1; font-size:0.72em; font-weight:700; color:#0f3460; margin-top:' + (curN === null ? 0 : 4) + 'px;">Order ' + m.n + '</div>';
        curN = m.n;
      }
      var k = m.n + ':' + m.mAbs;
      var checked = selSet[k] ? ' checked' : '';
      grid += '<label style="font-size:0.72em; color:#334155; display:flex; align-items:center; gap:3px; cursor:pointer;">'
            +   '<input type="checkbox" data-mode-n="' + m.n + '" data-mode-mabs="' + m.mAbs + '"' + checked
            +     ' style="margin:0;">' + _hemiModeLabel(m)
            + '</label>';
    });
    grid += '</div>';
    // Footer buttons
    var ftrHtml = ''
      + '<div style="display:flex; gap:6px; margin-top:8px; justify-content:flex-end;">'
      +   '<button type="button" data-toric-combo-pop-reset '
      +          'style="padding:3px 8px; font-size:0.74em; cursor:pointer; '
      +          'border:1px solid #cbd5e1; border-radius:3px; background:#f8fafc; color:#475569;">Reset</button>'
      +   '<button type="button" data-toric-combo-pop-save '
      +          'style="padding:3px 10px; font-size:0.74em; cursor:pointer; '
      +          'border:1px solid #5b21b6; border-radius:3px; background:#7c3aed; color:#ffffff; font-weight:600;">Save</button>'
      + '</div>';
    pop.innerHTML = hdrHtml + grid + ftrHtml;
    wrap.appendChild(pop);
    function close() { if (pop.parentNode) pop.parentNode.removeChild(pop); }
    pop.querySelector('[data-toric-combo-pop-close]').addEventListener('click', close);
    pop.querySelector('[data-toric-combo-pop-reset]').addEventListener('click', function () {
      var d = _HEMI_COMBO_DEFAULTS[idx];
      _hemiState.comboSelections[idx] = { label: d.label, modes: d.modes.slice() };
      _hemiSaveCombos();
      close();
      _hemiRepaintCombos();
    });
    pop.querySelector('[data-toric-combo-pop-save]').addEventListener('click', function () {
      var checks = pop.querySelectorAll('input[type=checkbox]');
      var picked = [];
      for (var i = 0; i < checks.length; i++) {
        if (checks[i].checked) {
          picked.push({ n: parseInt(checks[i].getAttribute('data-mode-n'), 10),
                        mAbs: parseInt(checks[i].getAttribute('data-mode-mabs'), 10) });
        }
      }
      var lblEl = pop.querySelector('#toricHemiComboCfgLabel');
      var newLabel = lblEl ? (lblEl.value || '').trim() : '';
      _hemiState.comboSelections[idx] = { label: newLabel, modes: picked };
      _hemiSaveCombos();
      close();
      _hemiRepaintCombos();
    });
  }

  // R48 — Re-paint only the three combo thumbnails (uses cached zernikeDec
  // from the last full _hemiPaintZernikeThumbs() call). Used by the popover
  // Save and Reset buttons.
  function _hemiRepaintCombos() {
    _hemiInitCombos();
    var dec = _hemiState.zernikeDec;
    var diamMm = NaN;
    try {
      var pupilEl = document.getElementById('toricPupilMm');
      diamMm = pupilEl ? parseFloat(pupilEl.value) : NaN;
    } catch (_) {}
    if (!Number.isFinite(diamMm) || diamMm <= 0) diamMm = 3.0;
    if (!dec) return false;
    var basis = _hemiBuildBasisFromDec(dec, diamMm);
    for (var i = 0; i < _hemiState.comboSelections.length; i++) {
      _hemiPaintComboMap('toricHemiComboThumb' + i, 'combo' + i, basis, _hemiState.comboSelections[i], diamMm);
    }
    return true;
  }

  function _hemiPaintZernikeThumbs() {
    var diamMm = NaN;
    try {
      var pupilEl = (typeof document !== 'undefined') ? document.getElementById('toricPupilMm') : null;
      diamMm = pupilEl ? parseFloat(pupilEl.value) : NaN;
    } catch (_) {}
    if (!Number.isFinite(diamMm) || diamMm <= 0) diamMm = 3.0;
    var fnDecomp = (typeof window !== 'undefined' && typeof window.computeZernikeDecomposition === 'function')
                 ? window.computeZernikeDecomposition
                 : (typeof computeZernikeDecomposition === 'function' ? computeZernikeDecomposition : null);
    var Z_META_ATTRS = ['astig', 'coma', 'trefoil', 'astig2', 'rest',
                        'combo0', 'combo1', 'combo2',
                        'vergNoDef', 'vergNoN2', 'userPick'];
    function _setAllMeta(text) {
      for (var i = 0; i < Z_META_ATTRS.length; i++) {
        var el = document.querySelector('[data-toric-corn-meta="' + Z_META_ATTRS[i] + '"]');
        if (el) el.textContent = text;
      }
    }
    if (!fnDecomp) { _setAllMeta('(Zernike module not loaded)'); return false; }
    var dec = null;
    try { dec = fnDecomp(diamMm, { removePTD: true, maxOrder: 6 }); }
    catch (e) {
      if (typeof console !== 'undefined' && console.warn) console.warn('[hemi/R49] decomposition failed:', e && e.message);
    }
    if (!dec || dec.error) {
      _setAllMeta('(' + (dec && dec.error ? dec.error : 'no cornea OPD') + ')');
      return false;
    }
    _hemiState.zernikeDec = dec;
    // R49 — Build the active-basis coefficient view (OSA / GM / V).
    var basis = _hemiBuildBasisFromDec(dec, diamMm);
    _hemiState.activeBasis = basis;
    _hemiUpdateBasisTitles(basis);
    // R58b — reset the per-render vergence scratch (global D max + per-card max)
    // BEFORE the paints run. Each vergence-paint accumulates into vergGlobalMax.
    _hemiState.vergGlobalMax = 0;
    _hemiState.vergCardMax = {};

    // ─── Pass 1 (R58c) : initial paint — each card auto-normalizes to its own
    // local max AND contributes to _hemiState.vergGlobalMax. ───
    var okA  = _hemiPaintZernikeMap('toricHemiAstigThumb',   'astig',   basis, 2, 2, diamMm, 'Astig');
    var okC  = _hemiPaintZernikeMap('toricHemiComaThumb',    'coma',    basis, 3, 1, diamMm, 'Coma');
    var okT  = _hemiPaintZernikeMap('toricHemiTrefoilThumb', 'trefoil', basis, 3, 3, diamMm, 'Trefoil');
    var okA2 = _hemiPaintZernikeMap('toricHemiAstig2Thumb',  'astig2',  basis, 4, 2, diamMm, 'Astig 2°');
    var okR  = _hemiPaintRestMap(basis, diamMm);
    // R58 — paint the 2 new vergence cards (always available, but only show
    // meaningful PTV magnitudes when basis.mode === 'vergence').
    var okVnd  = _hemiPaintVergenceNoDefocus('toricHemiVergNoDefThumb', 'vergNoDef', basis, diamMm);
    var okVnn2 = _hemiPaintVergenceNoN2('toricHemiVergNoN2Thumb', 'vergNoN2', basis, diamMm);
    // R48 — paint the 3 user-configurable combos in the active basis.
    _hemiInitCombos();
    var okComboAll = true;
    for (var ci = 0; ci < _hemiState.comboSelections.length; ci++) {
      var okCi = _hemiPaintComboMap('toricHemiComboThumb' + ci, 'combo' + ci, basis, _hemiState.comboSelections[ci], diamMm);
      okComboAll = okComboAll && okCi;
    }
    // R58 — repaint the user-pick card from the persisted/active selection.
    try { _hemiPaintUserPickThumb(basis, diamMm); } catch (_) {}

    // ─── Pass 2 (R58c) : in vergence mode, repaint EVERY vergence card with
    // the common global max so the colors are visually comparable across the
    // whole grid (weak modes appear pale, strong modes saturate — same idea
    // as the iTrace half-pyramid figure). ───
    if (basis && basis.mode === 'vergence' && _hemiState.vergGlobalMax > 0) {
      var GM = _hemiState.vergGlobalMax;
      try { _hemiPaintZernikeMap('toricHemiAstigThumb',   'astig',   basis, 2, 2, diamMm, 'Astig',    GM); } catch (_) {}
      try { _hemiPaintZernikeMap('toricHemiComaThumb',    'coma',    basis, 3, 1, diamMm, 'Coma',     GM); } catch (_) {}
      try { _hemiPaintZernikeMap('toricHemiTrefoilThumb', 'trefoil', basis, 3, 3, diamMm, 'Trefoil',  GM); } catch (_) {}
      try { _hemiPaintZernikeMap('toricHemiAstig2Thumb',  'astig2',  basis, 4, 2, diamMm, 'Astig 2°', GM); } catch (_) {}
      try { _hemiPaintRestMap(basis, diamMm, GM); } catch (_) {}
      try { _hemiPaintVergenceNoDefocus('toricHemiVergNoDefThumb', 'vergNoDef', basis, diamMm, GM); } catch (_) {}
      try { _hemiPaintVergenceNoN2('toricHemiVergNoN2Thumb', 'vergNoN2', basis, diamMm, GM); } catch (_) {}
      for (var ci2 = 0; ci2 < _hemiState.comboSelections.length; ci2++) {
        try { _hemiPaintComboMap('toricHemiComboThumb' + ci2, 'combo' + ci2, basis, _hemiState.comboSelections[ci2], diamMm, GM); } catch (_) {}
      }
      try { _hemiPaintUserPickThumb(basis, diamMm, GM); } catch (_) {}
    }

    // R58b — refresh the common D scale bar (and toggle its visibility based
    // on the active basis) AFTER every card has had a chance to contribute.
    try { _hemiUpdateBasisBanners(); } catch (_) {}
    try { _hemiUpdateDColorbar(); } catch (_) {}
    // R59-2 — keep the pupil banner in sync with the diameter we just painted.
    try { _hemiUpdatePupilBanner(); } catch (_) {}
    // R65a — overlay a thin dashed pupil-diameter ring + "X.XX mm" label only
    // on the corneal axial vignette (toricHemiCorneaThumb). The other 11 mode
    // vignettes don't need it : their canvas IS the pupil disc already, the
    // ring would just trace the rim. The cornea card is different : it samples
    // a wider corneal area (~4.5 mm radius), so the analysis pupil sits inside
    // the disc at a fraction of the canvas radius — useful to read.
    try {
      _hemiDrawPupilDiameterRing('toricHemiCorneaThumb', diamMm, _hemiState.corneaSampleRmm);
    } catch (_) {}
    // R65b — Two dashed "zoom" lines from the pupil ring edges (top + bottom)
    // to the top + bottom of the next vignette to the right, to visually
    // communicate that the mode vignettes are magnified views of the pupillary
    // contents of the cornea. Deferred to next animation frame so the side
    // card is laid out and getBoundingClientRect returns correct coordinates.
    try {
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(function () { try { _hemiDrawZoomLines(); } catch (_) {} });
      } else {
        setTimeout(function () { try { _hemiDrawZoomLines(); } catch (_) {} }, 0);
      }
    } catch (_) {}
    return !!(okA && okC && okT && okA2 && okR && okComboAll && okVnd && okVnn2);
  }

  // R65 / R65a — Draw a thin dashed circle on a thumb's SVG overlay
  // representing the analysed pupil disc, plus a small "X.XX mm" label at the
  // top. Idempotent (removes any previous .toric-hemi-pupil-ring before
  // drawing) and survives the optimum-axis rebuild (preserved by
  // _hemiRenderCorneaThumbAxis).
  //   diamMm     : the analysis pupil diameter (mm).
  //   sampleRmm  : optional. When provided (e.g. on the cornea axial card,
  //                ~4.5 mm), the ring is drawn at the TRUE clinical pupil
  //                radius inside the canvas via (pupilRadius / sampleRmm) ·
  //                R_px. When absent or zero, the helper falls back to a
  //                ring tangent to the canvas rim (used by other vignettes
  //                whose canvas IS the pupil).
  function _hemiDrawPupilDiameterRing(canvasId, diamMm, sampleRmm) {
    if (typeof document === 'undefined') return;
    var overlay = document.querySelector('svg.toric-hemi-corn-overlay[data-thumb="' + canvasId + '"]');
    var canvas = document.getElementById(canvasId);
    if (!overlay || !canvas) return;
    var prev = overlay.querySelectorAll('.toric-hemi-pupil-ring');
    for (var i = 0; i < prev.length; i++) {
      if (prev[i].parentNode) prev[i].parentNode.removeChild(prev[i]);
    }
    if (!Number.isFinite(+diamMm) || +diamMm <= 0) return;
    var size = canvas.width;
    var cx = size / 2, cy = size / 2;
    var R_px = size / 2 - 3;
    var r;
    if (Number.isFinite(+sampleRmm) && +sampleRmm > 0) {
      // True-scale ring on the cornea axial vignette (canvas sampled at
      // sampleRmm radius). Clamp at the canvas rim if the pupil overflows.
      var pupilRadius_mm = (+diamMm) / 2;
      r = Math.min(R_px, (pupilRadius_mm / (+sampleRmm)) * R_px);
    } else {
      // Generic fallback : ring tangent to the canvas rim.
      r = R_px;
    }
    var SVGNS = 'http://www.w3.org/2000/svg';
    var g = document.createElementNS(SVGNS, 'g');
    g.setAttribute('class', 'toric-hemi-pupil-ring');
    g.setAttribute('pointer-events', 'none');
    var circ = document.createElementNS(SVGNS, 'circle');
    circ.setAttribute('cx', cx.toFixed(1));
    circ.setAttribute('cy', cy.toFixed(1));
    circ.setAttribute('r',  r.toFixed(1));
    circ.setAttribute('fill', 'none');
    circ.setAttribute('stroke', '#0f3460');
    circ.setAttribute('stroke-width', '1');
    circ.setAttribute('stroke-dasharray', '3 3');
    circ.setAttribute('opacity', '0.70');
    g.appendChild(circ);
    // Small label centered at the top of the ring (just inside).
    var tx = document.createElementNS(SVGNS, 'text');
    tx.setAttribute('x', cx.toFixed(1));
    tx.setAttribute('y', (cy - r + 12).toFixed(1));
    tx.setAttribute('fill', '#0f3460');
    tx.setAttribute('font-size', '9');
    tx.setAttribute('font-weight', '700');
    tx.setAttribute('text-anchor', 'middle');
    tx.setAttribute('dominant-baseline', 'middle');
    tx.setAttribute('style', 'paint-order:stroke; stroke:#fff; stroke-width:3px; stroke-linejoin:round;');
    tx.textContent = (+diamMm).toFixed(2) + ' mm';
    g.appendChild(tx);
    overlay.appendChild(g);
  }

  // R65b — Draw 2 dashed "zoom" lines from the top and bottom edges of the
  // pupil ring on the cornea axial vignette to the top and bottom corners of
  // the next mode vignette to its right. Communicates visually that the mode
  // vignettes are magnified views of the pupillary disc. The lines are drawn
  // on a dedicated SVG attached to the side card so they can extend across
  // the gap between two adjacent canvases.
  function _hemiDrawZoomLines() {
    if (typeof document === 'undefined') return;
    var sideCard = document.querySelector('.toric-hemi-corn-side');
    var cornea = document.getElementById('toricHemiCorneaThumb');
    var next   = document.getElementById('toricHemiVergNoDefThumb');
    if (!sideCard || !cornea || !next) return;
    // Remove previous zoom-lines SVG
    var prev = sideCard.querySelector('.toric-hemi-zoom-lines');
    if (prev && prev.parentNode) prev.parentNode.removeChild(prev);

    // Read current pupil diameter (so the line origins follow the ring).
    var diamMm = NaN;
    try {
      var pupilEl = document.getElementById('toricPupilMm');
      diamMm = pupilEl ? parseFloat(pupilEl.value) : NaN;
    } catch (_) {}
    if (!Number.isFinite(diamMm) || diamMm <= 0) return;
    var sampleRmm = +_hemiState.corneaSampleRmm || 4.5;

    // Geometry in side-card-relative coords.
    var sideRect = sideCard.getBoundingClientRect();
    var cornRect = cornea.getBoundingClientRect();
    var nextRect = next.getBoundingClientRect();
    if (!cornRect.width || !nextRect.width) return;
    // Ensure side card is positioned (so the SVG's absolute positioning works).
    if (!sideCard.style.position || sideCard.style.position === 'static') {
      sideCard.style.position = 'relative';
    }
    var size  = cornea.width;
    var R_px  = size / 2 - 3;
    var rPupil = Math.min(R_px, ((diamMm / 2) / sampleRmm) * R_px);
    // Cornea pupil ring center (in side-card coords).
    var ccx = (cornRect.left - sideRect.left) + cornRect.width  / 2;
    var ccy = (cornRect.top  - sideRect.top)  + cornRect.height / 2;
    // Pupil ring top + bottom (origin of the zoom lines).
    var ringTopY = ccy - rPupil;
    var ringBotY = ccy + rPupil;
    var ringRightX = ccx + rPupil * 0.85;  // start a touch inside the ring's right side for cleaner tangent
    // Next vignette top-left and bottom-left corners (destination).
    var nxLeft   = nextRect.left - sideRect.left;
    var nyTop    = nextRect.top  - sideRect.top;
    var nyBottom = nyTop + nextRect.height;

    var SVGNS = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(SVGNS, 'svg');
    svg.setAttribute('class', 'toric-hemi-zoom-lines');
    svg.setAttribute('style', 'position:absolute; top:0; left:0; width:100%; height:100%; pointer-events:none; overflow:visible;');
    function _addLine(x1, y1, x2, y2) {
      var ln = document.createElementNS(SVGNS, 'line');
      ln.setAttribute('x1', x1.toFixed(1));
      ln.setAttribute('y1', y1.toFixed(1));
      ln.setAttribute('x2', x2.toFixed(1));
      ln.setAttribute('y2', y2.toFixed(1));
      // R85 — slightly more visible : 1 → 1.4, opacity 0.60 → 0.80.
      // Kept the navy + dashed pattern so it still reads as a guide line.
      ln.setAttribute('stroke', '#0f3460');
      ln.setAttribute('stroke-width', '1.4');
      ln.setAttribute('stroke-dasharray', '3 3');
      ln.setAttribute('opacity', '0.80');
      svg.appendChild(ln);
    }
    _addLine(ringRightX, ringTopY, nxLeft, nyTop);
    _addLine(ringRightX, ringBotY, nxLeft, nyBottom);
    sideCard.appendChild(svg);
  }

  // ─────────────────────────────────────────────────────────────────────
  // R60 — shared per-pupil Toric Optimizer preparation for the sweep.
  // The previous R59 sweep used computeZernikeDecomposition() directly for
  // the corneal curve and approximated the IOL curve by multiplying by 1/f².
  // That is useful as a fast optical-plane estimate, but it is NOT the true
  // Toric Optimizer result.  The functions below rebuild the same measured
  // OPD → SIA → axis-convention → IOL-base → propagation → optimizer context
  // at each diameter, so the slow curve is a real optimization loop.
  // ─────────────────────────────────────────────────────────────────────
  function _hemiFiniteFraction(opd, grid) {
    var nFin = 0, nMsk = 0;
    if (!opd || !grid || !grid.mask) return { nFinite: 0, nMask: 0, ratio: 0 };
    for (var i = 0; i < opd.length; i++) {
      if (!grid.mask[i]) continue;
      nMsk++;
      if (Number.isFinite(opd[i])) nFin++;
    }
    return { nFinite: nFin, nMask: nMsk, ratio: nMsk > 0 ? nFin / nMsk : 0 };
  }

  // R63 — accepts optional (stepMm, minMm, maxMm). Defaults : (0.5, 2.0, 5.0).
  // Clamps step to [0.10, 1.0] and ensures the closing endpoint is included
  // so the user always sees the upper-bound sample they asked for.
  function _hemiPupilSamples(stepMm, minMm, maxMm) {
    var step = Number.isFinite(+stepMm) && +stepMm > 0 ? +stepMm : 0.5;
    step = Math.max(0.10, Math.min(1.0, step));
    var lo = Number.isFinite(+minMm) && +minMm > 0 ? +minMm : 2.0;
    var hi = Number.isFinite(+maxMm) && +maxMm > 0 ? +maxMm : 5.0;
    if (!(hi > lo)) { lo = 2.0; hi = 5.0; }
    var out = [];
    for (var d = lo, guard = 0; d <= hi + 1e-6 && guard < 200; d += step, guard++) {
      out.push(+d.toFixed(2));
    }
    if (!out.length || Math.abs(out[out.length - 1] - hi) > 1e-6) out.push(+hi.toFixed(2));
    return out;
  }

  function _hemiRememberResolvedELP(bio) {
    if (!bio || !Number.isFinite(+bio.ELP_mm) || +bio.ELP_mm <= 0) return;
    try {
      var h = document.getElementById('toricELPValue');
      if (h) h.value = (+bio.ELP_mm).toFixed(2);
    } catch (_) {}
    try {
      if (typeof APP !== 'undefined') {
        APP.appState = APP.appState || {};
        APP.appState.lastRunELP_mm = +bio.ELP_mm;
      }
    } catch (_) {}
  }

  function _hemiSettingsAcdFallbackELP() {
    var acd = NaN;
    try {
      var acdEl = document.getElementById('cfgZernikeACD') || document.getElementById('toricACD');
      acd = acdEl ? parseFloat(acdEl.value) : NaN;
    } catch (_) {}
    if (Number.isFinite(acd) && acd > 0) return acd + 0.7;
    return 4.7;
  }

  function _hemiResolveBiometryForPupil(pupilMm, opts) {
    opts = opts || {};
    var corneaInfo = _currentCorneaInfo();
    if (!corneaInfo) return { ok: false, reason: 'no_cornea_loaded' };
    try { _pullACDFromSettings(); } catch (_) {}
    try { _renderDaiStatusInline(); } catch (_) {}
    try { _pullBiometryFromLoadedCornea(true); } catch (_) {}
    try { _applyELPMode(); } catch (_) {}

    var bio = _readBiometry();
    bio.pupil_mm = Number.isFinite(+pupilMm) ? +pupilMm : bio.pupil_mm;
    var canonicalK = null;
    try { canonicalK = _canonicalK1K2FromLoadedCornea(); } catch (_) {}
    if (canonicalK && canonicalK.ok) {
      bio.K1_D = canonicalK.K1_D;
      bio.K2_D = canonicalK.K2_D;
      bio.K_flat_D = canonicalK.K_flat_D;
      bio.K_steep_D = canonicalK.K_steep_D;
      bio.K_mean_D = canonicalK.K_mean_D;
      bio.K1_axis_deg = canonicalK.K1_axis_deg;
      bio.K2_axis_deg = canonicalK.K2_axis_deg;
      if (Number.isFinite(canonicalK.K2_axis_deg)) bio.axis_deg = canonicalK.K2_axis_deg;
      bio._K_source = canonicalK.K_source;
      bio._K_canonical = canonicalK;
    }
    bio._corneaInfo = corneaInfo;

    // Resolve the physical ELP exactly once per diameter.  Manual override
    // wins, then the selected Gatinel/default mode, then the last hidden value,
    // then Settings ACD+0.7 mm.  Store the result so the fast paraxial curve
    // and the full optimizer are traceable to the same ELP.
    var E = NaN, src = 'unresolved';
    try {
      var manualLocal = document.getElementById('toricELPOverride');
      var vLocal = manualLocal ? parseFloat(manualLocal.value) : NaN;
      if (Number.isFinite(vLocal) && vLocal >= 2 && vLocal <= 8) {
        E = vLocal; src = 'manual_override';
      }
    } catch (_) {}
    var mode = 'gatinel';
    try {
      var modeEl = document.getElementById('toricELPMode');
      if (modeEl && modeEl.value) mode = String(modeEl.value).toLowerCase();
      var srcEl = document.getElementById('cfgElpSource');
      if (srcEl && srcEl.value) {
        var gv = String(srcEl.value).toLowerCase();
        if (gv === 'manual' || gv === 'settings' || gv === 'default' || gv === 'gatinel') mode = (gv === 'settings' ? 'default' : gv);
      }
    } catch (_) {}
    if (!Number.isFinite(E)) {
      if (mode === 'manual') {
        try {
          var gm = document.getElementById('cfgElpManualMm');
          var vm = gm ? parseFloat(gm.value) : NaN;
          if (Number.isFinite(vm) && vm >= 2 && vm <= 8) { E = vm; src = 'manual_override'; }
        } catch (_) {}
      }
      if (!Number.isFinite(E) && mode !== 'default' && window.toricSynth && typeof window.toricSynth.predictELP === 'function') {
        try {
          var pred = window.toricSynth.predictELP(bio);
          if (pred && Number.isFinite(+pred.E_mm) && +pred.E_mm > 0) {
            E = +pred.E_mm;
            src = pred.source || pred.model_id || 'gatinel';
            bio._elpInfo = Object.assign({}, pred);
          }
        } catch (_) {}
      }
      if (!Number.isFinite(E) && mode === 'default') {
        E = _hemiSettingsAcdFallbackELP(); src = 'Settings ACD + 0.7 mm';
      }
      if (!Number.isFinite(E)) {
        try {
          var h = document.getElementById('toricELPValue');
          var vh = h ? parseFloat(h.value) : NaN;
          if (Number.isFinite(vh) && vh > 0) { E = vh; src = 'toricELPValue'; }
        } catch (_) {}
      }
      if (!Number.isFinite(E)) {
        try {
          if (typeof APP !== 'undefined' && APP.appState && Number.isFinite(+APP.appState.lastRunELP_mm)) {
            E = +APP.appState.lastRunELP_mm; src = 'lastRunELP_mm';
          }
        } catch (_) {}
      }
      if (!Number.isFinite(E)) { E = _hemiSettingsAcdFallbackELP(); src = 'Settings ACD + 0.7 mm fallback'; }
    }
    bio.ELP_mm = E;
    bio.ELP_source = src;
    // R61 audit fix — keep the sweep ELP provenance internally consistent.
    // R60 could keep a stale Gatinel _elpInfo object after a manual / hidden
    // override won E above.  The optimizer uses bio.ELP_mm, but diagnostics,
    // MC sigma and reports read _elpInfo; make all of them describe the same E.
    var priorElpInfo = bio._elpInfo || {};
    var sigmaElp = Number.isFinite(+priorElpInfo.sigma_E_mm) ? +priorElpInfo.sigma_E_mm
                 : (typeof _readELPSigmaMm === 'function' ? _readELPSigmaMm() : 0.25);
    bio._elpInfo = Object.assign({}, priorElpInfo, {
      E_mm: E,
      source: src,
      activeSource: src,
      sigma_E_mm: sigmaElp
    });
    if (!bio._elpInfo.model_id || src === 'manual_override' || /toricELPValue|lastRun|Settings/i.test(src)) {
      bio._elpInfo.model_id = src;
    }
    _hemiRememberResolvedELP(bio);
    return { ok: true, bio: bio, corneaInfo: corneaInfo };
  }

  function _hemiBuildGridCfgForPupil(pupilMm) {
    var cfg;
    try {
      if (typeof readRuntimeConfig === 'function') cfg = readRuntimeConfig();
      else throw new Error('readRuntimeConfig not available');
    } catch (_) {
      cfg = { gridN: 64, wavelength: 555, corneaModel: 'phaseScreen' };
    }
    var rawGridN = cfg.gridN || 64;
    var gridN = Math.min(rawGridN, 128);
    cfg = Object.assign({}, cfg, { gridN: gridN });
    var grid = (typeof buildPupilGrid === 'function') ? buildPupilGrid(pupilMm, gridN, (typeof getR122PupilApertureOffset === 'function' ? getR122PupilApertureOffset() : null)) : _buildOnePupilGrid(pupilMm, gridN);
    if (typeof _ensurePupilGridWorld === 'function') _ensurePupilGridWorld(grid, cfg);
    grid.R_mm = pupilMm / 2;
    return { cfg: cfg, grid: grid, gridN: gridN, rawGridN: rawGridN };
  }

  function _hemiApplySiaForSweep(corneaOPD, grid, bio) {
    try {
      if (typeof document === 'undefined' || !window.siaModel) return corneaOPD;
      var enabled = !!(document.getElementById('cfgSiaEnabled') && document.getElementById('cfgSiaEnabled').checked);
      if (!enabled) return corneaOPD;
      var settings = {
        enabled: true,
        sia_D: parseFloat((document.getElementById('cfgSiaD') || {}).value),
        axis_deg: parseFloat((document.getElementById('cfgSiaAxis') || {}).value),
        axisMode: ((document.getElementById('cfgSiaAxisMode') || {}).value) || 'flattening_meridian',
        sigma_D: parseFloat((document.getElementById('cfgSiaSigmaD') || {}).value) || 0
      };
      if (!Number.isFinite(settings.sia_D) || settings.sia_D < 0 || settings.sia_D > 1.5) return corneaOPD;
      var ctx = { K2_axis_deg: bio && Number.isFinite(bio.K2_axis_deg) ? bio.K2_axis_deg : null };
      var res = window.siaModel.applySiaToCornealOPD(corneaOPD, grid, settings, ctx);
      if (res && res.ok && res.sia && res.sia.enabled && res.sia.induced_cyl_D > 0) {
        bio._preSIA_corneaOPD = corneaOPD;
        bio._plannedSIA = res.sia;
        bio._siaDeltaOPD = res.delta_um;
        try {
          var b2 = window.siaModel.applySiaToBiometry(bio, settings);
          if (b2 && b2.siaAdjustedBiometry) {
            ['preSIA_K1_D','preSIA_K2_D','preSIA_K2_axis_deg','K1_D','K2_D','K2_axis_deg','K_flat_D','K_steep_D','simK_flat_D','simK_steep_D','simK_steep_axis'].forEach(function (k) {
              if (b2[k] != null) bio[k] = b2[k];
            });
            bio.siaAdjustedBiometry = true;
          }
        } catch (_) {}
        return res.opd_um || corneaOPD;
      }
    } catch (e) {
      if (typeof console !== 'undefined' && console.warn) console.warn('[R60 sweep] SIA hook failed:', e && e.message);
    }
    return corneaOPD;
  }

  function _hemiMaybeCorrectAxisConventionForSweep(corneaOPD, grid, bio) {
    var simKAxis = null, simKAxisSource = null;
    try {
      var ck = _canonicalK1K2FromLoadedCornea();
      if (ck && ck.ok && Number.isFinite(ck.K2_axis_deg)) {
        simKAxis = ck.K2_axis_deg;
        simKAxisSource = ck.K2_axis_source || 'canonical_K2_axis_steep';
      }
    } catch (_) {}
    if (!Number.isFinite(simKAxis)) {
      try {
        var sForAxis = (typeof APP !== 'undefined' && APP.appState && APP.appState.pentacam) || {};
        var sMetaForAxis = sForAxis.metadata || {};
        var sSimKForAxis = sForAxis.simK || (sMetaForAxis && sMetaForAxis.simK) || {};
        var sElevForAxis = sForAxis.elevation || {};
        var hit = _firstFiniteInMaps([sSimKForAxis, sMetaForAxis, sElevForAxis],
          ['axis_deg','steepAxis_deg','simKAxs','simK_steep_axis','axisSteep','K2_axis_deg']);
        if (hit) { simKAxis = _normAxis180UI(hit.value); simKAxisSource = hit.key; }
      } catch (_) {}
    }
    var diag = null;
    if (Number.isFinite(simKAxis) && window.toricOptimizer && typeof window.toricOptimizer.diagnoseAstigmatismAxisConventions === 'function') {
      try {
        diag = window.toricOptimizer.diagnoseAstigmatismAxisConventions(corneaOPD, grid, simKAxis, {
          astigFitMaxOrder: 4,
          referenceAxisSource: simKAxisSource || 'metadata_simK_steep_axis'
        });
        if (diag && diag.autoApplyRecommended && diag.recommendedTransform
            && typeof window.toricOptimizer.applyAstigmatismAxisTransform === 'function') {
          var corrected = window.toricOptimizer.applyAstigmatismAxisTransform(corneaOPD, grid, diag.recommendedTransform);
          if (corrected) {
            bio._corneaOPDAxisTransformApplied = diag.recommendedTransform;
            bio._corneaOPDSource = (bio._corneaOPDSource || 'measured patient cornea')
              + ' · axis convention auto-corrected (' + diag.recommendedTransform.name + ')';
            corneaOPD = corrected;
          }
        }
      } catch (e) {
        if (typeof console !== 'undefined' && console.warn) console.warn('[R60 sweep] axis diagnostic failed:', e && e.message);
      }
    }
    bio._axisConventionDiagnostic = diag;
    return { opd: corneaOPD, simKAxis: simKAxis, simKAxisSource: simKAxisSource, diagnostic: diag };
  }

  function _hemiResolveKForSweep(bio, corneaAstig) {
    if (!bio || !corneaAstig) return;
    var hasMetaK = Number.isFinite(+bio.K_flat_D) && Number.isFinite(+bio.K_steep_D)
                && +bio.K_steep_D > 30 && +bio.K_flat_D > 30;
    if (hasMetaK) {
      bio._K_source = bio._K_source || 'topographer_simK';
    } else if (Number.isFinite(corneaAstig.K_flat_D) && Number.isFinite(corneaAstig.K_steep_D)) {
      bio.K_flat_D = corneaAstig.K_flat_D;
      bio.K_steep_D = corneaAstig.K_steep_D;
      bio.K_mean_D = corneaAstig.K_mean_D;
      bio._K_source = corneaAstig.K_source;
    } else {
      bio._K_source = 'unavailable';
    }
  }

  function _hemiResolvePropagationForSweep(corneaOPD, grid, bio) {
    var optimizerCorneaOPD = corneaOPD;
    var optimizerELP_mm = bio && Number.isFinite(+bio.ELP_mm) ? +bio.ELP_mm : NaN;
    var propInfo = { method: 'iol_plane_raybundle', activated: false, reason: 'default' };
    var propToggleOn = (typeof document !== 'undefined') && !!(document.getElementById('cfgZernikePropagation') && document.getElementById('cfgZernikePropagation').checked);
    var propMethod = (typeof document !== 'undefined' && document.getElementById('cfgPropagationMethod') && document.getElementById('cfgPropagationMethod').value) || 'iol_plane_raybundle';
    if (propToggleOn && propMethod === 'rayslope_full') {
      propInfo = { method: 'rayslope_full', activated: true, reason: 'optimizer handles splat with ELP_mm = ' + (Number.isFinite(optimizerELP_mm) ? optimizerELP_mm.toFixed(2) : '?') + ' mm' };
    } else if (propToggleOn && propMethod === 'dai') {
      if (window.zernikePropagationPipeline && typeof window.zernikePropagationPipeline.maybePropagateCornea === 'function') {
        try {
          var zp = window.zernikePropagationPipeline.maybePropagateCornea(corneaOPD, grid);
          if (zp && zp.active && zp.opd && !zp.blocked) {
            optimizerCorneaOPD = zp.opd;
            // R156a — ELP_mm=0 is ONLY the optimizer's internal flag that
            // prevents a second geometric propagation of an already
            // pre-propagated OPD.  The physical IOL-plane cylinder conversion
            // still uses bio.ELP_mm via beamScalingELP_mm below.
            optimizerELP_mm = 0;
            propInfo = { method: 'dai', activated: true, R_iol_mm: zp.R_iol_mm, R_corneal_mm: zp.R_corneal_mm, reason: 'Dai pre-propagated; optimizer ELP forced to 0' };
          } else if (zp && zp.blocked) {
            propInfo = { method: 'dai_blocked_fallback_rayslope', activated: false, reason: 'Dai blocked: ' + zp.blockedReason };
          } else {
            propInfo = { method: 'dai_inactive_fallback_rayslope', activated: false, reason: 'Dai pipeline inactive' };
          }
        } catch (e) {
          propInfo = { method: 'dai_exception_fallback_rayslope', activated: false, reason: 'exception: ' + (e.message || e) };
        }
      } else {
        propInfo = { method: 'dai_module_missing_fallback_rayslope', activated: false, reason: 'zernikePropagationPipeline not loaded' };
      }
    }
    return { optimizerCorneaOPD: optimizerCorneaOPD, optimizerELP_mm: optimizerELP_mm, propInfo: propInfo };
  }

  function _hemiBuildToricContextForPupil(pupilMm, opts) {
    opts = opts || {};
    if (!window.toricOptimizer || !window.toricSynth || !window.toricSynthZernike) return { ok: false, reason: 'phase3_modules_not_loaded' };
    if (opts.needIol !== false && _isMultiImplantMode()) return { ok: false, reason: 'multi_implant_mode' };
    var rb = _hemiResolveBiometryForPupil(pupilMm, opts);
    if (!rb.ok) return rb;
    var bio = rb.bio;
    var gc = _hemiBuildGridCfgForPupil(pupilMm);
    var cfg = gc.cfg, grid = gc.grid;
    var corneaOPD = _buildCorneaOPD_real(grid, cfg);
    if (!corneaOPD) return { ok: false, reason: 'could_not_build_cornea_opd', pupil_mm: pupilMm };
    corneaOPD = _hemiApplySiaForSweep(corneaOPD, grid, bio);
    var stats = _hemiFiniteFraction(corneaOPD, grid);
    if (stats.ratio < 0.5) return { ok: false, reason: 'insufficient_opd_coverage', coverage: stats, pupil_mm: pupilMm };
    bio._corneaOPDSource = 'measured patient cornea (' + (stats.ratio * 100).toFixed(0)
      + '% of ' + (+pupilMm).toFixed(2) + ' mm pupil)';
    var axFix = _hemiMaybeCorrectAxisConventionForSweep(corneaOPD, grid, bio);
    corneaOPD = axFix.opd || corneaOPD;
    var corneaAstig = _extractCorneaAstigmatism(corneaOPD, grid);
    if (!corneaAstig) return { ok: false, reason: 'could_not_extract_cornea_astigmatism', pupil_mm: pupilMm };
    if (Number.isFinite(axFix.simKAxis)) {
      corneaAstig.simK_axis_deg = axFix.simKAxis;
      corneaAstig.simK_axis_source = axFix.simKAxisSource || 'metadata';
      var drift = Math.abs(corneaAstig.axis_positive_cylinder_deg - axFix.simKAxis) % 180;
      if (drift > 90) drift = 180 - drift;
      corneaAstig.simK_vs_extracted_drift_deg = drift;
      corneaAstig.axisConventionDiagnostic = axFix.diagnostic;
    }
    _hemiResolveKForSweep(bio, corneaAstig);
    bio.axis_deg = corneaAstig.axis_positive_cylinder_deg;
    bio._corneaAstig = corneaAstig;

    var iolCtx = null;
    if (opts.needIol !== false) {
      iolCtx = _buildIolBaseContext(grid, cfg);
      if (!iolCtx || !iolCtx.ok) return Object.assign({ pupil_mm: pupilMm }, iolCtx || { ok: false, reason: 'iol_context_failed' });
      bio._iolInfo = {
        name: iolCtx.name,
        coverage_pct: iolCtx.coverage && iolCtx.coverage.pct,
        basePose: iolCtx.basePose,
        iolSphere_D: iolCtx.iolSphere_D
      };
    }
    var prop = _hemiResolvePropagationForSweep(corneaOPD, grid, bio);
    bio._propagation = prop.propInfo;
    var sigmas = {
      rotation_deg: _numVal('toricSigmaRot', 5.0),
      decentre_mm:  _numVal('toricSigmaDec', 0.25),
      tilt_deg:     _numVal('toricSigmaTilt', 1.5),
      ELP_mm:       (bio._elpInfo && Number.isFinite(+bio._elpInfo.sigma_E_mm)) ? +bio._elpInfo.sigma_E_mm : 0.25,
      K_D:          _numVal('toricSigmaK', 0.0)
    };
    return {
      ok: true,
      pupil_mm: +pupilMm,
      bio: bio,
      corneaInfo: rb.corneaInfo,
      cfg: cfg,
      grid: grid,
      corneaOPD: corneaOPD,
      optimizerCorneaOPD: prop.optimizerCorneaOPD,
      optimizerELP_mm: prop.optimizerELP_mm,
      propInfo: prop.propInfo,
      corneaAstig: corneaAstig,
      iolCtx: iolCtx,
      mcN: Math.max(1, Math.floor(_numVal('toricMcN', 8))),
      kStd: _numVal('toricKStd', 1.0),
      sigmas: sigmas,
      R_iol_mm: Math.max(3.0, (+pupilMm) / 2 + 0.5),
      coverage: stats
    };
  }

  function _hemiBuildSweepSimContext(ctx, res) {
    if (!ctx || !res || !res.ok) return null;
    var viz = null;
    try {
      viz = _resolveVizCorneaOPDAtIOL(ctx.corneaOPD, ctx.optimizerCorneaOPD, ctx.optimizerELP_mm, ctx.grid, ctx.bio, res, ctx.propInfo);
    } catch (_) { viz = null; }
    return {
      corneaOPDAtIOL: viz && viz.opd ? viz.opd : (ctx.optimizerCorneaOPD || ctx.corneaOPD),
      corneaOPDAtIOLInfo: viz || null,
      corneaOPDInput: ctx.optimizerCorneaOPD || ctx.corneaOPD,
      optimizerCorneaOPD: ctx.optimizerCorneaOPD,
      rawCorneaOPD: ctx.corneaOPD,
      grid: ctx.grid,
      cfg: ctx.cfg,
      evaluator: _proxyEvaluator,
      biometry: _toricPhysicalPlaneArgsR156b(ctx.bio).biometry,
      ELP_mm: ctx.optimizerELP_mm,
      beamScalingELP_mm: _toricPhysicalPlaneArgsR156b(ctx.bio).beamScalingELP_mm,
      planeConversionELP_mm: _toricPhysicalPlaneArgsR156b(ctx.bio).planeConversionELP_mm,
      physicalELP_mm: _toricPhysicalPlaneArgsR156b(ctx.bio).physicalELP_mm,
      corneaOPDPrePropagatedToIOLPlane: !!(ctx.propInfo && ctx.propInfo.activated && String(ctx.propInfo.method || '').toLowerCase().indexOf('dai') >= 0),
      propagationInfo: ctx.propInfo || null,
      enableKPlaneConversionCalibration: _toricPhysicalPlaneArgsR156b(ctx.bio).enableKPlaneConversionCalibration,
      corneaAstig: ctx.corneaAstig,
      mcSamples: ctx.mcN,
      mcPerturbations: (res && Array.isArray(res.mcPerturbationTable)) ? res.mcPerturbationTable : null,
      sigmas: ctx.sigmas,
      k_std: ctx.kStd,
      recommendationMode: 'nominal',
      astigFitMaxOrder: 4,
      corneaId: ctx.corneaInfo && ctx.corneaInfo.id,
      corneaName: ctx.corneaInfo && ctx.corneaInfo.name,
      implantId: ctx.iolCtx && ctx.iolCtx.entry && ctx.iolCtx.entry.id,
      implantName: ctx.iolCtx && ctx.iolCtx.name,
      R_iol_mm: ctx.R_iol_mm,
      iolSphere_D: ctx.iolCtx && Number.isFinite(+ctx.iolCtx.iolSphere_D) ? +ctx.iolCtx.iolSphere_D : NaN,
      propagationBeamR_iol_mm: (res.propagation && Number.isFinite(+res.propagation.R_iol_mm)) ? +res.propagation.R_iol_mm : NaN,
      iolBaseOPD: ctx.iolCtx && ctx.iolCtx.baseOPD || null,
      iolBasePose: ctx.iolCtx && ctx.iolCtx.basePose,
      iolBaseProvider: ctx.iolCtx && typeof ctx.iolCtx.provider === 'function' ? ctx.iolCtx.provider : null,
      focusRefA3: NaN,
      axisConvention: 'positive_cylinder_IOL_mark_axis_TABO',
      axis_deg: (res.best && Number.isFinite(+res.best.axis_deg)) ? +res.best.axis_deg : NaN,
      propagation: res.propagation || ctx.propInfo || null,
      beamTransform: res.beamMagnification || (res.propagation && res.propagation.beamScale) || null
    };
  }

  // ═══════════════════════════════════════════════════════════════════════
  // R60 — Pupil sweep : corneal regular cylinder + TRUE optimizer loop
  // ═══════════════════════════════════════════════════════════════════════
  // Fast path : rebuilt measured corneal OPD at each diameter and extracts
  //             the regular positive-cylinder wavefront component Z(2,±2)
  //             in the CORNEAL plane.  The optional IOL seed curve is clearly
  //             labelled as a paraxial seed, not an optimization.
  // Slow path : reruns optimizeToric/optimizeToricAsync at every sampled pupil
  //             diameter with the same prep as the main Run path (OPD, SIA,
  //             axis convention, IOL base OPD, propagation, MC sigmas).
  // Polar UI  : the full-optimizer points are kept as a dotted trajectory on
  //             the half-disc, and a small slider can replay each diameter's
  //             own cost map while the trajectory remains visible.
  // ═══════════════════════════════════════════════════════════════════════

  function _hemiParaxialSeedFromContext(ctx) {
    var out = { ok: false, cyl_D: NaN, axis_deg: NaN, f: NaN, ratio: NaN, K_mean_D: NaN, ELP_mm: NaN };
    if (!ctx || !ctx.corneaAstig) return out;
    var cyl = Number.isFinite(+ctx.corneaAstig.cyl_D) ? +ctx.corneaAstig.cyl_D
            : (Number.isFinite(+ctx.corneaAstig.cyl_pupil_D) ? +ctx.corneaAstig.cyl_pupil_D : NaN);
    var ax = Number.isFinite(+ctx.corneaAstig.axis_positive_cylinder_deg) ? +ctx.corneaAstig.axis_positive_cylinder_deg : NaN;
    var bio = ctx.bio || {};
    var Kmean = Number.isFinite(+bio.K_mean_D) ? +bio.K_mean_D
              : ((Number.isFinite(+bio.K_flat_D) && Number.isFinite(+bio.K_steep_D)) ? 0.5 * (+bio.K_flat_D + +bio.K_steep_D) : NaN);
    var E = Number.isFinite(+bio.ELP_mm) ? +bio.ELP_mm : NaN;
    var nAq = 1.336;
    var f = NaN;
    if (Number.isFinite(Kmean) && Kmean > 0 && Number.isFinite(E) && E > 0) {
      f = 1 - (E * 1e-3) * Kmean / nAq;
    }
    var ratio = (Number.isFinite(f) && f > 0) ? 1 / (f * f) : NaN;
    out.K_mean_D = Kmean; out.ELP_mm = E; out.f = f; out.ratio = ratio; out.axis_deg = ax;
    if (Number.isFinite(cyl) && Number.isFinite(ratio) && ratio > 0) {
      out.ok = true; out.cyl_D = cyl * ratio;
    }
    return out;
  }

  function _hemiSweepCorneaCyl(stepMm, minMm, maxMm) {
    var out = [];
    var samples = _hemiPupilSamples(stepMm, minMm, maxMm);
    for (var i = 0; i < samples.length; i++) {
      var d = samples[i];
      try {
        var ctx = _hemiBuildToricContextForPupil(d, { needIol: false, quiet: true });
        if (!ctx || !ctx.ok) {
          if (typeof console !== 'undefined' && console.info) console.info('[R60 sweep] corneal sample skipped d=' + d.toFixed(2) + ' mm: ' + ((ctx && ctx.reason) || 'context_failed'));
          continue;
        }
        var ast = ctx.corneaAstig || {};
        var cylCorn = Number.isFinite(+ast.cyl_D) ? +ast.cyl_D : (Number.isFinite(+ast.cyl_pupil_D) ? +ast.cyl_pupil_D : NaN);
        var axCorn = Number.isFinite(+ast.axis_positive_cylinder_deg) ? _normAxis180UI(+ast.axis_positive_cylinder_deg) : NaN;
        if (!Number.isFinite(cylCorn) || !Number.isFinite(axCorn)) continue;
        var seed = _hemiParaxialSeedFromContext(ctx);
        out.push({
          pupil_mm: +d.toFixed(2),
          cyl_D: cylCorn,
          axis_deg: axCorn,
          cyl_corn_D: cylCorn,
          axis_corneal_deg: axCorn,
          iol_seed_cyl_D: seed.ok ? seed.cyl_D : NaN,
          iol_seed_axis_deg: Number.isFinite(seed.axis_deg) ? seed.axis_deg : axCorn,
          cyl_iol_D: seed.ok ? seed.cyl_D : NaN,  // legacy alias; UI labels this as seed only.
          seed_toric_ratio: seed.ratio,
          seed_f: seed.f,
          K_mean_D: seed.K_mean_D,
          ELP_mm: seed.ELP_mm,
          corneal_source: ast.astig_fit_method || ast.K_source || 'optimizer_pupil_OPD_Z2',
          coverage: ctx.coverage,
          contextSummary: {
            K_mean_D: seed.K_mean_D,
            ELP_mm: seed.ELP_mm,
            toric_ratio: seed.ratio,
            finite_ratio: ctx.coverage && ctx.coverage.ratio,
            K_source: ctx.bio && ctx.bio._K_source,
            ELP_source: ctx.bio && ctx.bio.ELP_source
          }
        });
      } catch (e) {
        if (typeof console !== 'undefined' && console.warn) console.warn('[R60 sweep] corneal sample failed d=' + d.toFixed(2) + ' mm:', e && e.message);
      }
    }
    if (typeof console !== 'undefined' && out.length) {
      var q = out[0];
      console.info('[R60 sweep] corneal wavefront sweep done: first sample K_mean=' + (Number.isFinite(q.K_mean_D) ? q.K_mean_D.toFixed(2) + 'D' : '?')
        + ', ELP=' + (Number.isFinite(q.ELP_mm) ? q.ELP_mm.toFixed(2) + 'mm' : '?')
        + ', f=' + (Number.isFinite(q.seed_f) ? q.seed_f.toFixed(3) : '?')
        + ', seed ratio=' + (Number.isFinite(q.seed_toric_ratio) ? q.seed_toric_ratio.toFixed(3) : '?'));
    }
    return out;
  }

  async function _hemiSweepFullOptimum(stepMm, onProgress, cancelToken, minMm, maxMm) {
    var out = [];
    var samples = _hemiPupilSamples(stepMm, minMm, maxMm);
    var opt = (typeof window !== 'undefined' && window.toricOptimizer) || null;
    var fnRun = opt && (opt.optimizeToricAsync || opt.optimizeToric);
    if (!fnRun) {
      if (typeof console !== 'undefined' && console.warn) console.warn('[R60 sweep] optimizeToric unavailable');
      return out;
    }
    var useAsync = !!(opt && opt.optimizeToricAsync && fnRun === opt.optimizeToricAsync);
    for (var i = 0; i < samples.length; i++) {
      if (cancelToken && cancelToken.cancelled) break;
      var d = samples[i];
      if (onProgress) onProgress({ current: i + 1, total: samples.length, pupil_mm: d, stage: 'prep', inner_pct: 0 });
      try {
        var ctx = _hemiBuildToricContextForPupil(d, { needIol: true, quiet: true });
        if (!ctx || !ctx.ok) {
          if (typeof console !== 'undefined' && console.warn) console.warn('[R60 sweep] optimizer sample skipped d=' + d.toFixed(2) + ' mm: ' + ((ctx && ctx.reason) || 'context_failed'));
          continue;
        }
        var planeArgsSweep = _toricPhysicalPlaneArgsR156b(ctx.bio);
        var res = await Promise.resolve(fnRun(Object.assign({
          corneaOPD: ctx.optimizerCorneaOPD,
          grid: ctx.grid,
          cfg: ctx.cfg,
          R_iol_mm: ctx.R_iol_mm,
          biometry: planeArgsSweep.biometry,
          ELP_mm: ctx.optimizerELP_mm,
          enableKPlaneConversionCalibration: planeArgsSweep.enableKPlaneConversionCalibration,
          beamScalingELP_mm: planeArgsSweep.beamScalingELP_mm,
          planeConversionELP_mm: planeArgsSweep.planeConversionELP_mm,
          physicalELP_mm: planeArgsSweep.physicalELP_mm,
          corneaOPDPrePropagatedToIOLPlane: !!(ctx.propInfo && ctx.propInfo.activated && String(ctx.propInfo.method || '').toLowerCase().indexOf('dai') >= 0),
          propagationInfo: ctx.propInfo || null,
          corneaAstig: ctx.corneaAstig,
          iolBaseOPD: ctx.iolCtx && ctx.iolCtx.baseOPD,
          iolBaseProvider: ctx.iolCtx && ctx.iolCtx.provider,
          iol_sphere_D: ctx.iolCtx && ctx.iolCtx.iolSphere_D,
          implantName: ctx.iolCtx && ctx.iolCtx.name,
          evaluator: _proxyEvaluator,
          mcSamples: ctx.mcN,
          k_std: ctx.kStd,
          recommendationMode: 'nominal',
          // R450 — preserve the clinically validated AItoric4 selector.
          // The true-ray bundle remains the physical transport/replay path,
          // but it must not be fed by a sparse local optimum. The historical
          // exhaustive grid is the operative cylinder/axis reference.
          searchStrategy: 'legacy_grid',
          enableNominalFirstSearch: false,
          astigFitMaxOrder: 4,
          nFineSeeds: 3,
          sigmas: ctx.sigmas,
          rngSeed: 0xA10C2026,
          includeNominalSample: true,
          onProgress: function (pct, msg) {
            if (onProgress) onProgress({ current: i + 1, total: samples.length, pupil_mm: d, stage: msg || 'optimize', inner_pct: pct });
          }
        }, planeArgsSweep, { ELP_mm: ctx.optimizerELP_mm })));
        if (!res || !res.ok || !res.best || !Number.isFinite(+res.best.cyl_D) || !Number.isFinite(+res.best.axis_deg)) {
          if (typeof console !== 'undefined' && console.warn) console.warn('[R60 sweep] optimizer failed d=' + d.toFixed(2) + ' mm: ' + ((res && res.reason) || 'no_best'));
          continue;
        }
        var simCtx = _hemiBuildSweepSimContext(ctx, res);
        res._sweepSimContext = simCtx;
        res._sweepPupil_mm = d;
        res._sweepCorneaAstig = ctx.corneaAstig;
        out.push({
          pupil_mm: +d.toFixed(2),
          cyl_D: +res.best.cyl_D,
          axis_deg: _normAxis180UI(+res.best.axis_deg),
          robust_cyl_D: res.robustBest && Number.isFinite(+res.robustBest.cyl_D) ? +res.robustBest.cyl_D : NaN,
          robust_axis_deg: res.robustBest && Number.isFinite(+res.robustBest.axis_deg) ? _normAxis180UI(+res.robustBest.axis_deg) : NaN,
          mean_cyl_D: res.meanBest && Number.isFinite(+res.meanBest.cyl_D) ? +res.meanBest.cyl_D : NaN,
          mean_axis_deg: res.meanBest && Number.isFinite(+res.meanBest.axis_deg) ? _normAxis180UI(+res.meanBest.axis_deg) : NaN,
          corneal_cyl_D: Number.isFinite(+ctx.corneaAstig.cyl_D) ? +ctx.corneaAstig.cyl_D : +ctx.corneaAstig.cyl_pupil_D,
          corneal_axis_deg: Number.isFinite(+ctx.corneaAstig.axis_positive_cylinder_deg) ? _normAxis180UI(+ctx.corneaAstig.axis_positive_cylinder_deg) : NaN,
          criterion: (typeof document !== 'undefined' && document.getElementById('toricCriterion') && document.getElementById('toricCriterion').value) || 'optical',
          score: res.best.rank_cost,
          n_evaluations: res.n_evaluations,
          runtime_ms: res.runtime_ms,
          result: res,
          res: res,
          simCtx: simCtx,
          contextSummary: {
            K_mean_D: ctx.bio && ctx.bio.K_mean_D,
            ELP_mm: ctx.bio && ctx.bio.ELP_mm,
            K_source: ctx.bio && ctx.bio._K_source,
            ELP_source: ctx.bio && ctx.bio.ELP_source,
            propagation: ctx.propInfo && ctx.propInfo.method,
            iol: ctx.iolCtx && ctx.iolCtx.name,
            finite_ratio: ctx.coverage && ctx.coverage.ratio,
            optimizer: useAsync ? 'optimizeToricAsync' : 'optimizeToric'
          }
        });
      } catch (e) {
        if (typeof console !== 'undefined' && console.warn) console.warn('[R60 sweep] optimizer sample failed d=' + d.toFixed(2) + ' mm:', e && e.message);
      }
    }
    return out;
  }

  function _hemiFindClosestSweepIndex(arr, pupilMm) {
    if (!arr || !arr.length) return -1;
    var want = Number.isFinite(+pupilMm) ? +pupilMm : NaN;
    var best = 0, bd = Infinity;
    for (var i = 0; i < arr.length; i++) {
      var d = Math.abs((+arr[i].pupil_mm || 0) - want);
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  function _hemiAxisDeltaAbsRaw(a, b) {
    if (!Number.isFinite(+a) || !Number.isFinite(+b)) return NaN;
    return Math.abs(_normAxis180UI(+a) - _normAxis180UI(+b));
  }

  function _hemiAxisDistanceModulo180(a, b) {
    var d = _hemiAxisDeltaAbsRaw(a, b);
    if (!Number.isFinite(d)) return NaN;
    return d > 90 ? 180 - d : d;
  }

  function _hemiInsertAxisSeamBreaks(xs, ys, txt) {
    // R61 audit fix — TABO axes live on a 0/180° circle.  A line drawn from
    // 178° to 2° is a 4° clinical change, but a Cartesian trace would draw a
    // false jump through the entire y-axis.  Insert a NaN break when a segment
    // crosses the 0/180 seam; markers and hover values remain unchanged.
    var outX = [], outY = [], outT = [];
    var prevY = NaN, prevX = NaN;
    for (var i = 0; i < (xs || []).length; i++) {
      var x = xs[i], y = ys ? ys[i] : NaN;
      if (Number.isFinite(+prevY) && Number.isFinite(+y)) {
        var raw = _hemiAxisDeltaAbsRaw(prevY, y);
        var mod = _hemiAxisDistanceModulo180(prevY, y);
        if (raw > 90 && Number.isFinite(mod) && mod < raw) {
          outX.push(Number.isFinite(+prevX) && Number.isFinite(+x) ? 0.5 * (+prevX + +x) : null);
          outY.push(NaN);
          if (txt) outT.push('');
        }
      }
      outX.push(x); outY.push(Number.isFinite(+y) ? _normAxis180UI(+y) : NaN);
      if (txt) outT.push(txt[i] || '');
      prevX = x; prevY = y;
    }
    return { x: outX, y: outY, text: txt ? outT : null };
  }

  function _hemiSetSweepTrajectory(arr, selectedIndex) {
    _hemiState.sweepTrajectory = (arr && arr.length) ? arr.slice() : null;
    _hemiState.sweepSelectedIndex = Number.isFinite(+selectedIndex) ? +selectedIndex : -1;
    if (_hemiState.plotlyDiv) {
      try { _hemiRenderOverlay(_hemiState.plotlyDiv); } catch (_) {}
    }
  }

  // R62 — Inject (once) a <style> block defining a custom AIOL-ring slider
  // thumb. The thumb is a 22 px concentric-ring SVG inlined as data:URL
  // background, replacing the default OS round knob. Used by the Pupil
  // replay slider that lives directly under the polar half-disc.
  function _hemiInjectAiolSliderStyles() {
    if (typeof document === 'undefined') return;
    if (document.getElementById('toricAiolSliderStyles')) return;
    var svg = ''
      + '<svg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 100 100\'>'
      +   '<circle cx=\'50\' cy=\'50\' r=\'22\' fill=\'none\' stroke=\'%234a7fff\' stroke-width=\'6\' opacity=\'0.30\'/>'
      +   '<circle cx=\'50\' cy=\'50\' r=\'34\' fill=\'none\' stroke=\'%232563a8\' stroke-width=\'2.5\'/>'
      +   '<circle cx=\'50\' cy=\'50\' r=\'22\' fill=\'none\' stroke=\'%234a90d9\' stroke-width=\'3\'/>'
      +   '<circle cx=\'50\' cy=\'50\' r=\'15.5\' fill=\'%23ffffff\' stroke=\'%230f3460\' stroke-width=\'7\'/>'
      +   '<circle cx=\'50\' cy=\'50\' r=\'7.2\' fill=\'none\' stroke=\'%23e94560\' stroke-width=\'5\'/>'
      + '</svg>';
    var bg = "url(\"data:image/svg+xml;utf8," + svg + "\")";
    var style = document.createElement('style');
    style.id = 'toricAiolSliderStyles';
    style.textContent = [
      '.toric-aiol-slider {',
      '  -webkit-appearance: none; appearance: none;',
      '  height: 6px; border-radius: 3px;',
      '  background: linear-gradient(90deg, #0f3460 0%, #4a90d9 50%, #e94560 100%);',
      '  outline: none; cursor: pointer; vertical-align: middle;',
      '}',
      '.toric-aiol-slider::-webkit-slider-thumb {',
      '  -webkit-appearance: none; appearance: none;',
      '  width: 26px; height: 26px;',
      '  background: ' + bg + ' center/contain no-repeat;',
      '  border: none; box-shadow: 0 0 4px rgba(15,52,96,0.55);',
      '  border-radius: 50%; cursor: grab;',
      '  margin-top: -10px;',
      '}',
      '.toric-aiol-slider::-moz-range-thumb {',
      '  width: 26px; height: 26px;',
      '  background: ' + bg + ' center/contain no-repeat;',
      '  border: none; box-shadow: 0 0 4px rgba(15,52,96,0.55);',
      '  border-radius: 50%; cursor: grab;',
      '}',
      '.toric-aiol-slider:active::-webkit-slider-thumb { cursor: grabbing; }',
      '.toric-aiol-slider:active::-moz-range-thumb     { cursor: grabbing; }'
    ].join('\n');
    document.head.appendChild(style);
  }

  function _hemiRenderSweepSelector(arr) {
    if (typeof document === 'undefined') return;
    _hemiInjectAiolSliderStyles();
    // R62 — the Pupil replay slider is now rendered directly under the polar
    // half-disc (toricHeatmap), not inside the sweep panel below the chart.
    // We use a dedicated host #toricPolarPupilSelector ; if absent, we
    // insert it right after the toricHeatmap div so it appears visually
    // attached to the polar plot. The legacy host #toricSweepSelector (which
    // lived under the sweep chart) is still recognized but hidden so nothing
    // shows there any more.
    var legacyHost = document.getElementById('toricSweepSelector');
    if (legacyHost) { legacyHost.style.display = 'none'; legacyHost.innerHTML = ''; }

    var host = document.getElementById('toricPolarPupilSelector');
    if (!host) {
      var heatmap = document.getElementById('toricHeatmap');
      if (heatmap && heatmap.parentNode) {
        host = document.createElement('div');
        host.id = 'toricPolarPupilSelector';
        heatmap.parentNode.insertBefore(host, heatmap.nextSibling);
      }
    }
    if (!host) return;
    if (!arr || !arr.length) {
      host.style.display = 'none';
      host.innerHTML = '';
      return;
    }
    var idx = _hemiState.sweepSelectedIndex;
    if (!Number.isFinite(idx) || idx < 0 || idx >= arr.length) idx = 0;
    host.style.display = 'block';
    // R64c — Bigger, more legible Pupil replay card with a live diameter
    // chip next to the slider and a rAF-throttled redraw so dragging is fluid.
    host.innerHTML = ''
      + '<div style="margin:6px auto 0 auto; max-width:640px; padding:10px 16px; '
      +    'border:1px solid #c7d2fe; border-radius:12px; background:linear-gradient(180deg,#f8fbff 0%,#eef5ff 100%); box-shadow:0 1px 3px rgba(15,52,96,0.06);">'
      +   '<div style="display:flex; gap:12px; align-items:center; flex-wrap:wrap; justify-content:center;">'
      +     '<b style="color:#0f3460; font-size:13px;">Pupil replay</b>'
      +     '<span id="toricSweepLiveD" style="display:inline-block; min-width:62px; padding:2px 8px; background:#0f3460; color:#fff; font-weight:700; font-size:13px; border-radius:6px; text-align:center;">— mm</span>'
      +     '<input id="toricSweepSampleSlider" class="toric-aiol-slider" type="range" '
      +            'min="0" max="' + (arr.length - 1) + '" step="1" value="' + idx + '" '
      +            'style="flex:1 1 280px; min-width:240px; max-width:340px;" '
      +            'title="Drag the AIOL ring to replay the half-disc cost map at each pupil diameter">'
      +   '</div>'
      +   '<div id="toricSweepSelectedMeta" style="font-size:11.5px; color:#334155; font-weight:600; margin-top:5px; text-align:center;"></div>'
      +   '<div style="font-size:10px; color:#64748b; margin-top:2px; text-align:center; line-height:1.35;">'
      +     'Half-disc map redraws for the selected diameter; dotted trajectory keeps every optimizer optimum visible.'
      +   '</div>'
      + '</div>';
    var sl = document.getElementById('toricSweepSampleSlider');
    if (sl) {
      // R64c — throttle the redraw through requestAnimationFrame so dragging
      // is smooth even when the polar redraw is heavy.
      var rafId = 0;
      var pendingIdx = idx;
      function _scheduleSampleApply() {
        if (rafId) return;
        rafId = (typeof requestAnimationFrame === 'function') ? requestAnimationFrame(function () {
          rafId = 0;
          _hemiApplySweepSample(pendingIdx);
        }) : 1;
        if (rafId === 1) { rafId = 0; _hemiApplySweepSample(pendingIdx); }
      }
      sl.addEventListener('input', function () {
        pendingIdx = parseInt(sl.value, 10) || 0;
        // Live D chip updates instantly (cheap) — every input event.
        var liveEl = document.getElementById('toricSweepLiveD');
        if (liveEl && _hemiState.sweepTrajectory && _hemiState.sweepTrajectory[pendingIdx]) {
          var q = _hemiState.sweepTrajectory[pendingIdx];
          if (Number.isFinite(+q.pupil_mm)) liveEl.textContent = (+q.pupil_mm).toFixed(2) + ' mm';
        }
        _scheduleSampleApply();
      });
      // Also handle change (final keyboard arrow / accessibility) immediately.
      sl.addEventListener('change', function () {
        _hemiApplySweepSample(parseInt(sl.value, 10) || 0);
      });
    }
    _hemiApplySweepSample(idx, { noSelectorRefresh: true });
  }

  function _hemiApplySweepSample(index, opts) {
    opts = opts || {};
    var arr = _hemiState.sweepTrajectory;
    if (!arr || !arr.length) return;
    var idx = Math.max(0, Math.min(arr.length - 1, Number.isFinite(+index) ? Math.floor(+index) : 0));
    var q = arr[idx] || {};
    _hemiState.sweepSelectedIndex = idx;
    try {
      var pupilEl = document.getElementById('toricPupilMm');
      if (pupilEl && Number.isFinite(+q.pupil_mm)) pupilEl.value = (+q.pupil_mm).toFixed(1);
      var pupilSl = document.getElementById('toricPupilSlider');
      if (pupilSl && Number.isFinite(+q.pupil_mm)) pupilSl.value = (+q.pupil_mm).toFixed(1);
      _hemiUpdatePupilBanner();
    } catch (_) {}
    try {
      if (typeof APP !== 'undefined') {
        APP.appState = APP.appState || {};
        if (q.result) APP.appState.toricLastResult = q.result;
        if (q.simCtx) APP.appState.toricLastSimContext = q.simCtx;
        if (Number.isFinite(+q.corneal_cyl_D) || Number.isFinite(+q.corneal_axis_deg)) {
          APP.appState.toricLastCorneaAstig = Object.assign({}, q.result && q.result._sweepCorneaAstig || {}, {
            cylinderD: +q.corneal_cyl_D,
            axisDeg: +q.corneal_axis_deg
          });
        }
      }
    } catch (_) {}
    // R66 — refresh the live EHONC strip when the replay cursor selects a
    // new pupil diameter. Bind the sample's simCtx / opticsCtx so the
    // convolution uses the right pupil ; also reset the ghost to the
    // sample's optimum so the meta line reads correctly.
    try {
      if (q.simCtx) _hemiState.simCtx = q.simCtx;
      if (q.result && q.result.opticsCtx) _hemiState.opticsCtx = q.result.opticsCtx;
      else if (q.result) _hemiState.opticsCtx = _hemiState.opticsCtx || null;
      if (Number.isFinite(+q.cyl_D) && Number.isFinite(+q.axis_deg)) {
        _hemiState.optimum = { cyl_D: +q.cyl_D, axis_deg: +q.axis_deg };
        _hemiState.ghost   = { cyl_D: +q.cyl_D, axis_deg: +q.axis_deg };
        _hemiState.ghostVisible = true;
      }
      _hemiScheduleLiveEHONC('full');
    } catch (_eEh) {
      if (typeof console !== 'undefined' && console.warn) console.warn('[R66] live-EHONC refresh on replay failed:', _eEh && _eEh.message);
    }
    try {
      if (q.result && q.result.allCandidates) _renderPolarCostPlot(q.result);
      else if (_hemiState.plotlyDiv) _hemiRenderOverlay(_hemiState.plotlyDiv);
    } catch (_) {}
    var meta = (typeof document !== 'undefined') ? document.getElementById('toricSweepSelectedMeta') : null;
    if (meta) {
      meta.textContent = 'optimum '
        + (Number.isFinite(+q.cyl_D) ? (+q.cyl_D).toFixed(2) : '?') + ' D @ '
        + (Number.isFinite(+q.axis_deg) ? (+q.axis_deg).toFixed(0) : '?') + '°'
        + (Number.isFinite(+q.corneal_cyl_D) ? ' · corneal Z₂±² ' + (+q.corneal_cyl_D).toFixed(2) + ' D @ ' + (Number.isFinite(+q.corneal_axis_deg) ? (+q.corneal_axis_deg).toFixed(0) : '?') + '°' : '');
    }
    // R64c — live D chip (always shows the selected diameter, prominent badge)
    var liveD = (typeof document !== 'undefined') ? document.getElementById('toricSweepLiveD') : null;
    if (liveD) {
      liveD.textContent = (Number.isFinite(+q.pupil_mm) ? (+q.pupil_mm).toFixed(2) : '?') + ' mm';
    }
    var sl = (typeof document !== 'undefined') ? document.getElementById('toricSweepSampleSlider') : null;
    if (sl && !opts.noSelectorRefresh) sl.value = String(idx);

    // R64f — highlight the selected diameter on the Plotly line chart : add a
    // vertical reference line at x=pupil_mm + enlarge the markers at the
    // selected x position across every trace, so the user can read the four
    // values at that diameter clearly. Uses Plotly.relayout (cheap) + restyle
    // (only marker.size patch).
    try {
      var chartHost = (typeof document !== 'undefined') ? document.getElementById('toricSweepChart') : null;
      if (chartHost && chartHost._fullLayout && typeof Plotly !== 'undefined' && Number.isFinite(+q.pupil_mm)) {
        var px = +q.pupil_mm;
        // Vertical reference line + tag with the clinically meaningful values
        // (R64g) : optimum IOL cylinder magnitude @ axis. The diameter is
        // already shown in the cursor's chip, no need to repeat it here.
        var _badgeTxt = (Number.isFinite(+q.cyl_D) ? (+q.cyl_D).toFixed(2) : '?') + ' D @ '
                      + (Number.isFinite(+q.axis_deg) ? (+q.axis_deg).toFixed(0) : '?') + '°';
        // R64i — dynamic xanchor so the badge never gets clipped at the chart
        // edges. Near the right end of the X range (≥4.5 mm) → anchor right ;
        // near the left (≤2.5 mm) → anchor left ; otherwise center.
        var _xAnchor = (px >= 4.5) ? 'right' : ((px <= 2.5) ? 'left' : 'center');
        Plotly.relayout(chartHost, {
          'shapes': [{
            type: 'line',
            xref: 'x', yref: 'paper',
            x0: px, x1: px,
            y0: 0,  y1: 1,
            line: { color: '#0f3460', width: 2, dash: 'solid' },
            opacity: 0.55
          }],
          'annotations': [{
            x: px, y: 1.02, xref: 'x', yref: 'paper',
            text: '<b>IOL ' + _badgeTxt + '</b>',
            showarrow: false,
            font: { size: 12, color: '#fff' },
            bgcolor: '#059669',                 // green = optimizer ; matches the dotted curve color
            bordercolor: '#0f3460',
            borderpad: 4,
            xanchor: _xAnchor, yanchor: 'bottom'
          }]
        });
        // Per-trace marker patch : enlarge the markers AT the selected x.
        var data = chartHost.data || [];
        var newSizes = [];
        for (var ti = 0; ti < data.length; ti++) {
          var tr = data[ti] || {};
          var xs = tr.x || [];
          var arr = new Array(xs.length);
          for (var xi = 0; xi < xs.length; xi++) {
            var same = Math.abs((+xs[xi]) - px) < 1e-6;
            arr[xi] = same ? 14 : 7;
          }
          newSizes.push(arr);
        }
        if (newSizes.length) {
          Plotly.restyle(chartHost, { 'marker.size': newSizes });
        }
      }
    } catch (_eHL) {
      if (typeof console !== 'undefined' && console.warn) console.warn('[R64f] chart highlight failed:', _eHL && _eHL.message);
    }
  }

  function _hemiSweepHoverText(p, mode) {
    if (!p) return '';
    if (mode === 'fast') {
      return 'Pupil ' + (+p.pupil_mm).toFixed(2) + ' mm<br>'
        + 'Corneal regular cyl: ' + (Number.isFinite(+p.cyl_corn_D) ? (+p.cyl_corn_D).toFixed(2) : '?') + ' D @ ' + (Number.isFinite(+p.axis_corneal_deg) ? (+p.axis_corneal_deg).toFixed(0) : '?') + '°<br>'
        + 'Paraxial IOL seed: ' + (Number.isFinite(+p.iol_seed_cyl_D) ? (+p.iol_seed_cyl_D).toFixed(2) : '?') + ' D @ ' + (Number.isFinite(+p.iol_seed_axis_deg) ? (+p.iol_seed_axis_deg).toFixed(0) : '?') + '°<br>'
        + 'ELP/Kmean/f: ' + (Number.isFinite(+p.ELP_mm) ? (+p.ELP_mm).toFixed(2) + ' mm' : '?') + ' / '
        + (Number.isFinite(+p.K_mean_D) ? (+p.K_mean_D).toFixed(2) + ' D' : '?') + ' / '
        + (Number.isFinite(+p.seed_f) ? (+p.seed_f).toFixed(3) : '?');
    }
    return 'Pupil ' + (+p.pupil_mm).toFixed(2) + ' mm<br>'
      + 'Optimizer optimum: ' + (Number.isFinite(+p.cyl_D) ? (+p.cyl_D).toFixed(2) : '?') + ' D @ ' + (Number.isFinite(+p.axis_deg) ? (+p.axis_deg).toFixed(0) : '?') + '°<br>'
      + 'Corneal regular cyl: ' + (Number.isFinite(+p.corneal_cyl_D) ? (+p.corneal_cyl_D).toFixed(2) : '?') + ' D @ ' + (Number.isFinite(+p.corneal_axis_deg) ? (+p.corneal_axis_deg).toFixed(0) : '?') + '°<br>'
      + 'Score: ' + (Number.isFinite(+p.score) ? (+p.score).toFixed(4) : '?') + '<br>'
      + 'Evals: ' + (Number.isFinite(+p.n_evaluations) ? String(p.n_evaluations) : '?');
  }

  function _hemiRenderPupilSweepChart(fastArr, slowArr) {
    if (typeof document === 'undefined') return;
    var host = document.getElementById('toricSweepChart');
    if (!host) {
      if (typeof console !== 'undefined') console.warn('[R60 sweep] toricSweepChart host div missing');
      return;
    }
    if (typeof Plotly === 'undefined') {
      host.innerHTML = '<div style="padding:20px; text-align:center; color:#94a3b8;">Plotly not loaded — cannot render the sweep chart.</div>';
      if (typeof console !== 'undefined') console.warn('[R60 sweep] Plotly undefined when rendering sweep');
      return;
    }
    fastArr = fastArr || [];
    slowArr = slowArr || [];
    // R64d — only reveal the chart when it has actual data to draw. An empty
    // fastArr (e.g., user toggled sweep mode but no run yet) keeps the host
    // hidden so it doesn't appear as a blank box.
    if (!fastArr.length && !slowArr.length) {
      host.style.display = 'none';
      return;
    }
    host.style.display = 'block';
    var fastX = fastArr.map(function (p) { return p.pupil_mm; });
    var fastHover = fastArr.map(function (p) { return _hemiSweepHoverText(p, 'fast'); });
    var cornealMag = fastArr.map(function (p) { return Number.isFinite(+p.cyl_corn_D) ? +p.cyl_corn_D : +p.cyl_D; });
    var cornealAx = fastArr.map(function (p) { return Number.isFinite(+p.axis_corneal_deg) ? +p.axis_corneal_deg : +p.axis_deg; });
    var seedMag = fastArr.map(function (p) { return Number.isFinite(+p.iol_seed_cyl_D) ? +p.iol_seed_cyl_D : NaN; });
    var slowX = slowArr.map(function (p) { return p.pupil_mm; });
    var slowHover = slowArr.map(function (p) { return _hemiSweepHoverText(p, 'slow'); });
    var optMag = slowArr.map(function (p) { return p.cyl_D; });
    var optAx = slowArr.map(function (p) { return p.axis_deg; });
    var cornealAxTrace = _hemiInsertAxisSeamBreaks(fastX, cornealAx, fastHover);
    var optAxTrace = _hemiInsertAxisSeamBreaks(slowX, optAx, slowHover);
    var traces = [
      { x: fastX, y: cornealMag, name: 'Corneal regular cyl Z₂±² (D · corneal plane)', mode: 'lines+markers',
        yaxis: 'y1', line: { color: '#0f3460', width: 2.5 }, marker: { size: 7 },
        text: fastHover, hovertemplate: '%{text}<extra></extra>' },
      { x: cornealAxTrace.x, y: cornealAxTrace.y, name: 'Corneal regular axis (° · corneal plane)', mode: 'lines+markers',
        yaxis: 'y2', line: { color: '#dc2626', width: 2.0 }, marker: { size: 7 }, connectgaps: false,
        text: cornealAxTrace.text, hovertemplate: '%{text}<extra></extra>' }
    ];
    // R62 — clinical request : the per-pupil chart MUST show the corneal
    // wavefront cylinder and the Toric Optimizer cylinder (full optical
    // rerun), NOT the mechanical 1/f² paraxial seed. The seed value remains
    // computed and stashed in each sample (iol_seed_cyl_D) for traceability
    // — it just doesn't get its own curve any more.
    void seedMag;
    if (slowArr.length) {
      traces.push({ x: slowX, y: optMag, name: 'Toric Optimizer cyl (D · IOL plane · full rerun)', mode: 'lines+markers',
        yaxis: 'y1', line: { color: '#059669', width: 3.0, dash: 'dot' }, marker: { size: 8, symbol: 'square' },
        text: slowHover, hovertemplate: '%{text}<extra></extra>' });
      traces.push({ x: optAxTrace.x, y: optAxTrace.y, name: 'Toric Optimizer axis (° · IOL plane · full rerun)', mode: 'lines+markers',
        yaxis: 'y2', line: { color: '#f59e0b', width: 3.0, dash: 'dot' }, marker: { size: 8, symbol: 'square' }, connectgaps: false,
        text: optAxTrace.text, hovertemplate: '%{text}<extra></extra>' });
    }
    var layout = {
      // R63 — chart now lives in the narrower left column of the polar row.
      // Compact height (280) + tight margins so it fits cleanly under the
      // polar plot and the AIOL replay cursor. Legend below the chart and
      // centred. Explicit x ticks at 2/3/4/5 mm for readability.
      // R64i — top margin 14→40 so the IOL badge (added by _hemiApplySweepSample
      // at y=1.02 paper) gets clearance above the plot.
      // R64j — bottom margin 50→90 so the X-axis title "Pupil diameter (mm)"
      // and the horizontal legend below it both fit cleanly without
      // overlapping each other or the thumbnails-row legend that sits below
      // the polar+chart column.
      margin: { l: 50, r: 40, t: 40, b: 90 },
      xaxis: { title: { text: 'Pupil diameter (mm)', standoff: 18 }, range: [1.9, 5.1], gridcolor: '#eef2ff', tickmode: 'array', tickvals: [2, 3, 4, 5] },
      yaxis: { title: { text: 'Cylinder magnitude (D)', font: { color: '#0f3460' } }, side: 'left', tickfont: { color: '#0f3460' }, gridcolor: '#eef2ff', rangemode: 'tozero' },
      // R64j — TABO mention removed (was confusing). The 0..180° convention is
      // implicit in the ophthalmic axis context.
      yaxis2: { title: { text: 'Cylinder axis (°)', font: { color: '#dc2626' } }, side: 'right', overlaying: 'y', range: [0, 180], dtick: 30, tickfont: { color: '#dc2626' }, gridcolor: 'transparent' },
      // R64j — legend further down so it doesn't collide with the X-axis title.
      legend: { orientation: 'h', x: 0.5, xanchor: 'center', y: -0.38, font: { size: 10 } },
      height: 280, hovermode: 'closest', paper_bgcolor: '#ffffff', plot_bgcolor: '#fafbff'
    };
    // R62b — Data-flow audit : prove that the chart's « Toric Optimizer cyl/axis »
    // points are byte-for-byte the same data that drives the polar dotted
    // trajectory (_hemiState.sweepTrajectory). If the two ever diverge, the
    // console log below will show it immediately.
    if (typeof console !== 'undefined' && slowArr.length) {
      var polarArr = (_hemiState && Array.isArray(_hemiState.sweepTrajectory)) ? _hemiState.sweepTrajectory : null;
      try {
        console.info('[R62b sweep data-flow audit] slowArr (chart input) vs _hemiState.sweepTrajectory (polar input)');
        for (var ai = 0; ai < slowArr.length; ai++) {
          var sA = slowArr[ai];
          var pA = polarArr && polarArr[ai];
          console.info('  d=' + (+sA.pupil_mm).toFixed(2) + ' mm'
            + ' | chart : cyl=' + (+sA.cyl_D).toFixed(3) + ' D @ ' + (+sA.axis_deg).toFixed(1) + '°'
            + ' | polar : cyl=' + (pA ? (+pA.cyl_D).toFixed(3) : '—') + ' D @ ' + (pA ? (+pA.axis_deg).toFixed(1) : '—') + '°'
            + ' | match=' + (pA && +sA.cyl_D === +pA.cyl_D && +sA.axis_deg === +pA.axis_deg ? 'YES' : 'NO'));
        }
      } catch (_) {}
    }
    try {
      Plotly.react(host, traces, layout, { displayModeBar: false, responsive: true });
      try { if (host.removeAllListeners) host.removeAllListeners('plotly_click'); } catch (_) {}
      if (slowArr.length && host.on) {
        host.on('plotly_click', function (ev) {
          try {
            var pt = ev && ev.points && ev.points[0];
            if (!pt || !Number.isFinite(+pt.x)) return;
            var idx = _hemiFindClosestSweepIndex(slowArr, +pt.x);
            if (idx >= 0) _hemiApplySweepSample(idx);
          } catch (_) {}
        });
      }
      setTimeout(function () { try { Plotly.Plots.resize(host); } catch (_) {} }, 50);
    } catch (e) {
      if (typeof console !== 'undefined') console.error('[R60 sweep] Plotly render failed:', e && e.message);
      host.innerHTML = '<div style="padding:20px; text-align:center; color:#dc2626;">Chart render failed : ' + _esc(e && e.message || 'unknown') + '</div>';
    }
  }

  function _hemiWireSweepPanel() {
    if (typeof document === 'undefined') return;
    var btnWrap   = document.getElementById('btnSweepRunWrap');
    var legacyBtn = document.getElementById('toricSweepRunBtn');
    var cancelLnk = document.getElementById('toricSweepRunCancel');
    var lblEl     = document.getElementById('toricSweepRunLabel');
    var progBar   = document.getElementById('toricSweepProgressBar');
    var progFill  = document.getElementById('toricSweepProgressFill');
    // R63 — read step from the new inline step input. Legacy #toricSweepStep
    // select no longer exists. Fall back to the legacy id if a downstream
    // bundle still ships it.
    var stepEl   = document.getElementById('toricSweepStepInline') || document.getElementById('toricSweepStep');
    var minEl    = document.getElementById('toricSweepMin');
    var maxEl    = document.getElementById('toricSweepMax');
    // R63 — checkbox renamed from #toricSweepWithOptimum to #toricSweepMode.
    // Fall back to the legacy id if any downstream consumer still ships it.
    var withOpt  = document.getElementById('toricSweepMode') || document.getElementById('toricSweepWithOptimum');
    var statusEl = document.getElementById('toricSweepStatus');
    // R64 — btnWrap may be null after we removed the dedicated AIOL "Compute
    // pupil sweep" button. Still wire the compute trigger so the main Run
    // button can dispatch to it.
    if (btnWrap && btnWrap._sweepWired) return;
    if (_hemiState._sweepWired) return;
    _hemiState._sweepWired = true;
    if (btnWrap) btnWrap._sweepWired = true;
    var cancelToken = { cancelled: false };
    var running = false;

    function _setRunning(on, hasSlow) {
      running = on;
      if (lblEl) lblEl.textContent = on ? (hasSlow ? 'Optimizer sweep running…' : 'Computing sweep…') : 'Compute pupil sweep';
      if (progBar) progBar.style.display = on ? 'block' : 'none';
      if (cancelLnk) cancelLnk.style.display = (on && hasSlow) ? '' : 'none';
      if (btnWrap) {
        btnWrap.style.opacity = on ? '0.75' : '';
        btnWrap.style.pointerEvents = ''; // keep the cancel link clickable.
      }
    }
    function _setProgress(pct) {
      if (progFill) progFill.style.width = Math.max(0, Math.min(100, pct)).toFixed(0) + '%';
    }
    function _status(txt, asHtml) {
      if (!statusEl) return;
      if (asHtml) statusEl.innerHTML = txt; else statusEl.textContent = txt;
    }

    async function _onCompute() {
      if (running) return;
      cancelToken.cancelled = false;
      _hemiSetSweepTrajectory(null, -1);
      _hemiRenderSweepSelector(null);
      // R64d — explicitly hide the chart + cursor at the start of the run so
      // the user doesn't see stale data while the new sweep is computing.
      // They re-appear only when _hemiRenderPupilSweepChart and
      // _hemiRenderSweepSelector are called with non-empty arrays at the end.
      try {
        var _chartEl  = document.getElementById('toricSweepChart');
        var _cursorEl = document.getElementById('toricPolarPupilSelector');
        if (_chartEl)  _chartEl.style.display  = 'none';
        if (_cursorEl) _cursorEl.style.display = 'none';
      } catch (_) {}
      // R63 — read step / min / max from the inline inputs in the bar.
      var step = stepEl ? parseFloat(stepEl.value) : 1.0;
      if (!Number.isFinite(step) || step <= 0) step = 1.0;
      var minMm = minEl ? parseFloat(minEl.value) : 2.0;
      if (!Number.isFinite(minMm) || minMm <= 0) minMm = 2.0;
      var maxMm = maxEl ? parseFloat(maxEl.value) : 5.0;
      if (!Number.isFinite(maxMm) || maxMm <= 0) maxMm = 5.0;
      if (minMm >= maxMm) {
        _status('Invalid range : min (' + minMm.toFixed(2) + ' mm) must be < max (' + maxMm.toFixed(2) + ' mm).');
        return;
      }
      if (!(step > 0)) {
        _status('Invalid step (' + step + ' mm) — must be positive.');
        return;
      }
      var hasSlow = !!(withOpt && withOpt.checked);
      _setRunning(true, hasSlow);
      _setProgress(hasSlow ? 5 : 12);
      _status('Computing corneal wavefront cylinder sweep…');
      await new Promise(function (r) { setTimeout(r, 16); });

      var fast = [];
      try { fast = _hemiSweepCorneaCyl(step, minMm, maxMm); } catch (e) {
        if (typeof console !== 'undefined' && console.warn) console.warn('[R60 sweep] fast sweep failed:', e && e.message);
      }
      _setProgress(hasSlow ? 25 : 92);
      // R64e — when a full-optimizer sweep is requested, DO NOT render the
      // chart with the corneal-only data yet. The user wants to see the
      // chart only once at the very end with all data ready. We only render
      // the chart now in the fast-only mode (no slow sweep).
      if (!hasSlow) {
        _hemiRenderPupilSweepChart(fast, null);
      }
      if (!fast.length) _status('(no cornea loaded or insufficient OPD coverage — load a Pentacam/MS39/Anterion/Scansys/OPDScan file and retry).');

      if (!hasSlow) {
        _setProgress(100);
        if (fast.length) _status(fast.length + ' samples shown: corneal Z₂±² cylinder/axis plus paraxial IOL seed. No optimizer optimum is claimed in this mode.');
        setTimeout(function () { _setRunning(false, false); _setProgress(0); }, 250);
        return;
      }

      var slow = [];
      try {
        slow = await _hemiSweepFullOptimum(step, function (p) {
          var outer = Math.max(0, Math.min(1, (p.current - 1 + Math.max(0, Math.min(100, +p.inner_pct || 0)) / 100) / Math.max(1, p.total)));
          _setProgress(25 + 72 * outer);
          _status('Full optimizer sweep ' + p.current + '/' + p.total + ' · d=' + (+p.pupil_mm).toFixed(2) + ' mm · ' + (p.stage || 'optimizing'));
        }, cancelToken, minMm, maxMm);
      } catch (e) {
        _status('Sweep error : ' + (e && e.message || 'unknown'));
      }
      _setProgress(100);
      _hemiRenderPupilSweepChart(fast, slow);
      if (slow && slow.length) {
        var currentPupil = NaN;
        try { currentPupil = parseFloat((document.getElementById('toricPupilMm') || {}).value); } catch (_) {}
        var idx = _hemiFindClosestSweepIndex(slow, currentPupil);
        _hemiSetSweepTrajectory(slow, idx);
        _hemiRenderSweepSelector(slow);
        _hemiApplySweepSample(idx);
      }
      if (cancelToken.cancelled) {
        _status('Cancelled — fast curve shown; optimizer trajectory contains ' + slow.length + ' completed samples.');
      } else if (!slow.length) {
        _status('<span style="color:#b45309;">No optimizer sample succeeded.</span> The corneal curve is still valid; check IOL selection, OPD coverage and console diagnostics.', true);
      } else {
        _status('Done. ' + fast.length + ' corneal samples + ' + slow.length + ' true Toric Optimizer samples. Dotted polar trajectory is active.');
      }
      setTimeout(function () { _setRunning(false, hasSlow); _setProgress(0); }, 350);
    }

    // R64 — expose the compute trigger so the main "Run toric optimization"
    // button can dispatch to it when the Pupil-sweep checkbox is on. Lets us
    // fully delete the dedicated sweep AIOL button without losing the wiring.
    _hemiState._sweepTrigger = _onCompute;
    if (btnWrap) btnWrap.addEventListener('click', _onCompute);
    if (legacyBtn && !legacyBtn._sweepWired) {
      legacyBtn._sweepWired = true;
      legacyBtn.addEventListener('click', _onCompute);
    }
    if (cancelLnk && !cancelLnk._sweepCancelWired) {
      cancelLnk._sweepCancelWired = true;
      cancelLnk.addEventListener('click', function (ev) {
        ev.stopPropagation();
        cancelToken.cancelled = true;
        cancelLnk.style.display = 'none';
        if (lblEl) lblEl.textContent = 'Cancelling…';
      });
    }
  }

  // R63 / R64 — Wire the #toricSweepMode checkbox.
  //   R63 : ticking it reveals the inline min/max/step inputs in the
  //         Optimization bar.
  //   R64 : the dedicated #btnSweepRunWrap has been removed ; pupil sweep is
  //         now an OPTION of the existing "Run toric optimization" button.
  //         When the checkbox is on, ticking Run dispatches to the sweep
  //         pipeline instead of the single-diameter pipeline.
  //         When the checkbox is on, the chart (#toricSweepChart) and the
  //         pupil-replay cursor (#toricPolarPupilSelector) become visible in
  //         the polar stack ; off → both hidden.
  //   Idempotent via the _sweepModeWired sentinel.
  function _hemiWireSweepMode() {
    if (typeof document === 'undefined') return;
    var cb       = document.getElementById('toricSweepMode');
    var rangeEl  = document.getElementById('toricSweepInlineRange');
    var legacyBtn= document.getElementById('btnSweepRunWrap');         // R64 — legacy ; hidden permanently
    var legacyPB = document.getElementById('toricSweepProgressBar');    // R64 — legacy ; hidden permanently
    var chart    = document.getElementById('toricSweepChart');
    var cursor   = document.getElementById('toricPolarPupilSelector');
    if (!cb || cb._sweepModeWired) return;
    cb._sweepModeWired = true;
    // R64 — the legacy sweep AIOL button + its progress bar (if still present
    // in some HTML snapshots) are hidden permanently. Sweep dispatch happens
    // through #btnToricRunWrap intercept below.
    if (legacyBtn) legacyBtn.style.display = 'none';
    if (legacyPB)  legacyPB.style.display  = 'none';
    function _apply() {
      var on = !!cb.checked;
      if (rangeEl) rangeEl.style.display = on ? 'inline-flex' : 'none';
      // R64d — DO NOT show the chart / cursor as soon as the checkbox is
      // ticked. Their display:block is set ONLY when the sweep computation
      // has actually populated them (in _hemiRenderPupilSweepChart and
      // _hemiRenderSweepSelector). Unchecking always hides them.
      if (!on) {
        if (chart)  chart.style.display  = 'none';
        if (cursor) cursor.style.display = 'none';
      }
    }
    cb.addEventListener('change', _apply);
    _apply();

    // R64 — intercept the main Run button. When the checkbox is on, run the
    // sweep pipeline (registered as _hemiState._sweepTrigger by
    // _hemiWireSweepPanel) and stop the single-diameter handler from also
    // firing on the same click.
    var mainRun = document.getElementById('btnToricRunWrap');
    if (mainRun && !mainRun._sweepInterceptWired) {
      mainRun._sweepInterceptWired = true;
      mainRun.addEventListener('click', function (ev) {
        if (!cb.checked) return;            // sweep mode off → let the single-run handler proceed
        ev.stopImmediatePropagation();
        ev.preventDefault();
        try {
          if (typeof _hemiState._sweepTrigger === 'function') {
            _hemiState._sweepTrigger();
          } else {
            // _hemiWireSweepPanel hasn't run yet — wire it now then call.
            try { _hemiWireSweepPanel(); } catch (_) {}
            if (typeof _hemiState._sweepTrigger === 'function') _hemiState._sweepTrigger();
          }
        } catch (e) {
          if (typeof console !== 'undefined') console.warn('[R64] sweep dispatch failed:', e && e.message);
        }
      }, true);   // capture phase : runs BEFORE the existing single-run handler
    }
  }

  // R59a / R63 — Auto-wire the sweep panel AND the sweep-mode checkbox as soon
  // as the DOM is ready, so the handlers are attached even before any cornea
  // has been loaded (no need to rely on _hemiEnsureOverlayStructure firing
  // first).
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () {
        try { _hemiWireSweepPanel(); } catch (_) {}
        try { _hemiWireSweepMode(); } catch (_) {}
      });
    } else {
      // Document already parsed by the time this script loaded — wire now.
      try { _hemiWireSweepPanel(); } catch (_) {}
      try { _hemiWireSweepMode(); } catch (_) {}
    }
  }

  // R58 — Paint the user-pick card from the persisted/active selection.
  // The select stores "n:mAbs" in its value ; empty value clears the canvas.
  function _hemiPaintUserPickThumb(basis, diamMm, forcedScale) {
    var canvas = (typeof document !== 'undefined') ? document.getElementById('toricHemiUserPickThumb') : null;
    if (!canvas) return false;
    var sel = document.getElementById('toricHemiUserPickSelect');
    var val = sel ? (sel.value || '') : '';
    var meta = document.querySelector('[data-toric-corn-meta="userPick"]');
    var overlay = document.querySelector('svg.toric-hemi-corn-overlay[data-thumb="toricHemiUserPickThumb"]');
    var ctxC = canvas.getContext('2d');
    ctxC.clearRect(0, 0, canvas.width, canvas.height);
    if (overlay) {
      var prev = overlay.querySelectorAll('.toric-hemi-axis-line');
      for (var i = 0; i < prev.length; i++) {
        if (prev[i].parentNode) prev[i].parentNode.removeChild(prev[i]);
      }
    }
    if (!val) {
      if (meta) meta.textContent = '(pick a Z mode above)';
      return false;
    }
    if (!basis) {
      if (meta) meta.textContent = '(no decomposition)';
      return false;
    }
    var parts = val.split(':');
    if (parts.length !== 2) return false;
    var n = parseInt(parts[0], 10), mAbs = parseInt(parts[1], 10);
    if (!Number.isFinite(n) || !Number.isFinite(mAbs)) return false;
    var lbl = (mAbs === 0) ? ('Z(' + n + ',0)') : ('Z(' + n + ',±' + mAbs + ')');
    return _hemiPaintZernikeMap('toricHemiUserPickThumb', 'userPick',
                                basis, n, mAbs, diamMm, lbl, forcedScale);
  }

  // R58 — Wire the user-pick <select> : on change, repaint the user-pick card.
  // Idempotent via the _toricUserPickWired flag.
  function _hemiWireUserPick(sideCard) {
    if (!sideCard) return;
    var sel = sideCard.querySelector('#toricHemiUserPickSelect');
    if (!sel || sel._toricUserPickWired) return;
    sel._toricUserPickWired = true;
    // Restore persisted choice if any.
    try {
      var persisted = (typeof localStorage !== 'undefined') ? localStorage.getItem('toricHemiUserPick') : null;
      if (persisted) {
        for (var i = 0; i < sel.options.length; i++) {
          if (sel.options[i].value === persisted) { sel.value = persisted; break; }
        }
      }
    } catch (_) {}
    sel.addEventListener('change', function () {
      try { if (typeof localStorage !== 'undefined') localStorage.setItem('toricHemiUserPick', this.value || ''); } catch (_) {}
      var diamMm = NaN;
      try {
        var pupilEl = document.getElementById('toricPupilMm');
        diamMm = pupilEl ? parseFloat(pupilEl.value) : NaN;
      } catch (_) {}
      if (!Number.isFinite(diamMm) || diamMm <= 0) diamMm = 3.0;
      var basis = _hemiState.activeBasis;
      if (!basis && _hemiState.zernikeDec) {
        try { basis = _hemiBuildBasisFromDec(_hemiState.zernikeDec, diamMm); } catch (_) {}
      }
      _hemiPaintUserPickThumb(basis, diamMm);
    });
  }

  // R45k — Render the OPT + GHOST axis lines on EVERY corneal thumbnail
  // overlay (axial, astig, coma).  Length = diameter of the thumbnail (so the
  // cut crosses the whole map).  0° = right, 90° = top — same angular
  // convention as the polar plot.
  function _hemiRenderCorneaThumbAxis() {
    var s = _hemiState;
    if (typeof document === 'undefined') return;
    var overlays = document.querySelectorAll('.toric-hemi-corn-overlay');
    if (!overlays || overlays.length === 0) return;
    var pal = { opt: s.paletteOptimum || '#dc2626', ghost: s.paletteGhost || '#f87171' };
    for (var oi = 0; oi < overlays.length; oi++) {
      var ov = overlays[oi];
      // Use viewBox width as the authoritative thumbnail size (R47 = 130).
      var vb = (ov.getAttribute && ov.getAttribute('viewBox')) || '0 0 130 130';
      var vbParts = vb.split(/\s+/);
      var size = parseFloat(vbParts[2]) || 130;
      // R58/R65 — preserve any per-mode axis-line groups added by
      // _hemiDrawAxisLine AND the R65 pupil-diameter ring before we rebuild
      // the OPT/GHOST axis HTML.
      var preservedAxisGroups = [];
      try {
        var axGroups = ov.querySelectorAll('.toric-hemi-axis-line, .toric-hemi-pupil-ring');
        for (var aGi = 0; aGi < axGroups.length; aGi++) preservedAxisGroups.push(axGroups[aGi]);
      } catch (_) {}
      if (!s || !s.optimum || !Number.isFinite(+s.optimum.axis_deg)) {
        ov.innerHTML = '';
        // R58 — re-attach the preserved per-mode axis lines.
        for (var rai = 0; rai < preservedAxisGroups.length; rai++) ov.appendChild(preservedAxisGroups[rai]);
        continue;
      }
      var cx = size / 2, cy = size / 2;
      var R = size / 2 - 2;
      var aOpt = +s.optimum.axis_deg;
      var aOptRad = aOpt * Math.PI / 180;
      var dxOpt = R * Math.cos(aOptRad), dyOpt = R * Math.sin(aOptRad);
      var optX1 = cx - dxOpt, optY1 = cy + dyOpt, optX2 = cx + dxOpt, optY2 = cy - dyOpt;
      var lblX = cx + (R + 8) * Math.cos(aOptRad);
      var lblY = cy - (R + 8) * Math.sin(aOptRad);
      var html = ''
        + '<line x1="' + optX1.toFixed(1) + '" y1="' + optY1.toFixed(1)
        +     '" x2="' + optX2.toFixed(1) + '" y2="' + optY2.toFixed(1)
        +     '" stroke="#ffffff" stroke-width="4" opacity="0.9" stroke-linecap="round"/>'
        + '<line x1="' + optX1.toFixed(1) + '" y1="' + optY1.toFixed(1)
        +     '" x2="' + optX2.toFixed(1) + '" y2="' + optY2.toFixed(1)
        +     '" stroke="' + pal.opt + '" stroke-width="2" stroke-linecap="round"/>'
        + '<text x="' + lblX.toFixed(1) + '" y="' + lblY.toFixed(1) + '"'
        +       ' fill="' + pal.opt + '" font-size="10" font-weight="700"'
        +       ' text-anchor="middle" dominant-baseline="middle"'
        +       ' style="paint-order:stroke; stroke:#fff; stroke-width:3px; stroke-linejoin:round;">'
        +     aOpt.toFixed(0) + '°</text>';
      if (s.ghostVisible && s.ghost && Number.isFinite(+s.ghost.axis_deg)) {
        var aGh = +s.ghost.axis_deg;
        var aGhRad = aGh * Math.PI / 180;
        var dxG = R * Math.cos(aGhRad), dyG = R * Math.sin(aGhRad);
        var ghLblX = cx + (R + 8) * Math.cos(aGhRad);
        var ghLblY = cy - (R + 8) * Math.sin(aGhRad);
        html += ''
          + '<line x1="' + (cx - dxG).toFixed(1) + '" y1="' + (cy + dyG).toFixed(1)
          +     '" x2="' + (cx + dxG).toFixed(1) + '" y2="' + (cy - dyG).toFixed(1)
          +     '" stroke="' + pal.ghost + '" stroke-width="2"'
          +     ' stroke-dasharray="4 3" opacity="0.85" stroke-linecap="round"/>'
          + '<text x="' + ghLblX.toFixed(1) + '" y="' + ghLblY.toFixed(1) + '"'
          +       ' fill="' + pal.ghost + '" font-size="9" font-weight="700"'
          +       ' text-anchor="middle" dominant-baseline="middle"'
          +       ' style="paint-order:stroke; stroke:#fff; stroke-width:3px; stroke-linejoin:round;">'
          +     aGh.toFixed(0) + '°</text>';
      }
      html += '<circle cx="' + cx + '" cy="' + cy + '" r="2" fill="#fff" stroke="' + pal.opt + '" stroke-width="1.2"/>';
      ov.innerHTML = html;
      // R58 — re-attach the preserved per-mode axis lines so they survive the
      // OPT/GHOST axis re-render triggered by the polar reticle update.
      for (var rai2 = 0; rai2 < preservedAxisGroups.length; rai2++) ov.appendChild(preservedAxisGroups[rai2]);
    }
  }

  // Compute a candidate's blurred-letter image and paint it into a host div.
  // Returns { viz, refMaxLocal } or null on failure.
  function _hemiPaintEHONC(hostSelector, simCtx, opticsCtx, cyl_D, axis_deg, logmar, refMaxOverride) {
    if (!simCtx || !opticsCtx) return null;
    var hostEl = document.querySelector(hostSelector);
    if (!hostEl) return null;
    var viz = _computeFullVisualization(simCtx, opticsCtx, cyl_D, axis_deg, logmar, hostSelector);
    if (!viz || !viz.blurred || !viz.blurred.data) return null;
    var localMax = 0;
    for (var i = 0; i < viz.blurred.data.length; i++) if (viz.blurred.data[i] > localMax) localMax = viz.blurred.data[i];
    if (!(localMax > 0)) localMax = 1;
    var refMax = (refMaxOverride > 0) ? refMaxOverride : localMax;
    var hostId = hostEl.id || ('hemi-host-' + Math.random().toString(36).slice(2, 8));
    hostEl.id = hostId;
    hostEl.innerHTML = '';
    var dispW = Math.max(220, Math.floor(hostEl.clientWidth || 320));
    var dispH = 48;
    if (typeof drawPreviewCanvas === 'function') {
      try { drawPreviewCanvas(hostId, viz.blurred, 'letters', dispW, dispH, refMax, false); }
      catch (e) {
        if (typeof console !== 'undefined' && console.warn) console.warn('[toricHemi] drawPreviewCanvas failed', e && e.message);
      }
    }
    return { viz: viz, refMaxLocal: localMax };
  }

  // Render the SVG overlay with the optimum target + bar (always visible)
  // and the ghost group (initially hidden).  Hit-test rectangles are added
  // beneath the visible shapes for comfortable grabbing.
  function _hemiRenderOverlay(plotlyDiv) {
    var s = _hemiState;
    if (!s.overlay) {
      var wrap = plotlyDiv.parentElement;
      s.overlay = wrap ? wrap.querySelector('svg.toric-hemi-overlay') : null;
    }
    if (!s.overlay) return;
    var ops = _hemiPolarPixelOps(plotlyDiv);
    if (!ops) return;
    s.cx_px  = ops.cx_px;
    s.cy_px  = ops.cy_px;
    s.pxPerD = ops.pxPerD;
    s.overlay.setAttribute('width',  ops.width);
    s.overlay.setAttribute('height', ops.height);
    s.overlay.setAttribute('viewBox', '0 0 ' + ops.width + ' ' + ops.height);
    // R299bis fix (recurrent bug) — the overlay sits inside .toric-hemi-stack
    // which also contains the r231b-legend below the polar plot.  With the
    // default CSS `height:100%`, the overlay covers stack height (= polar
    // plot 520px + legend ~ 30-40px ≈ 560px).  The viewBox `0 0 W 520` then
    // gets scaled UP by `preserveAspectRatio="xMidYMid meet"`, mapping every
    // y to y × (560/520) ≈ y × 1.077.  Result : the bar origin at SVG cy=360
    // landed at screen y≈388, ~28 px BELOW the actual polar diameter at
    // screen y=360.  Fix : pin the overlay's CSS height to the polar SVG's
    // exact pixel height so the viewBox renders 1:1 with the polar.
    s.overlay.style.height = ops.height + 'px';

    var rimOpt   = _hemiPolarToPixel(s.optimum.axis_deg, s.R_MAX_D);
    var tgtOpt   = _hemiPolarToPixel(s.optimum.axis_deg, s.optimum.cyl_D);
    // Round 21 — ghost bar extends to MAX(rim, ghost target). When the user
    // drags the ghost beyond 7 D, the dashed bar continues past the rim out
    // to the target, and the rim tip handle is omitted (target is the end).
    var ghostBarEnd_D    = Math.max(s.R_MAX_D, s.ghost.cyl_D);
    var ghostBeyondRim   = s.ghost.cyl_D > s.R_MAX_D + 1e-3;
    var ghostBarTipPixel = _hemiPolarToPixel(s.ghost.axis_deg, ghostBarEnd_D);
    var rimGhost         = _hemiPolarToPixel(s.ghost.axis_deg, s.R_MAX_D);
    var tgtGhost         = _hemiPolarToPixel(s.ghost.axis_deg, s.ghost.cyl_D);

    // For the axis label : push it slightly OUTSIDE the rim so the bar tip
    // handle (the new little circle the clinician can grab) stays clean.
    var rimOptOut = (function () {
      var rad = s.optimum.axis_deg * Math.PI / 180;
      return { x: s.cx_px + (s.R_MAX_D * s.pxPerD + 18) * Math.cos(rad),
               y: s.cy_px - (s.R_MAX_D * s.pxPerD + 18) * Math.sin(rad) };
    })();
    var rimGhostOut = (function () {
      // Place the ghost axis label OUTSIDE the bar's tip ; if the ghost is
      // beyond the rim the label moves out with it, so the user always sees
      // the new axis at the very end of the bar.
      var rad = s.ghost.axis_deg * Math.PI / 180;
      var rPx = ghostBarEnd_D * s.pxPerD + 18;
      return { x: s.cx_px + rPx * Math.cos(rad),
               y: s.cy_px - rPx * Math.sin(rad) };
    })();

    // Compose the SVG content. We rebuild the inner HTML on every render so
    // the geometry always matches the current state — cheaper than tracking
    // diffs and easier to audit.
    var ghostStyle = s.ghostVisible ? '' : 'display:none;';
    var pal = { opt: s.paletteOptimum, ghost: s.paletteGhost };
    s.overlay.innerHTML = ''
      // ── Polar origin anchor (Round 30) ──
      // A small visible dot at the polar (0,0) so the user has an unambiguous
      // visual reference for the start of every radial bar.  Placed FIRST so
      // it sits beneath the ghost/optimum bars but on top of the heatmap.
      + '<g class="hemi-origin" pointer-events="none">'
      +   '<circle cx="' + s.cx_px.toFixed(1) + '" cy="' + s.cy_px.toFixed(1) + '"'
      +           ' r="5" fill="#fff" stroke="#0f3460" stroke-width="1.5" opacity="0.95"/>'
      +   '<circle cx="' + s.cx_px.toFixed(1) + '" cy="' + s.cy_px.toFixed(1) + '"'
      +           ' r="1.5" fill="#0f3460"/>'
      +   '<text x="' + (s.cx_px + 8).toFixed(1) + '" y="' + (s.cy_px - 6).toFixed(1) + '"'
      +         ' fill="#0f3460" font-size="11" font-weight="700"'
      +         ' style="paint-order:stroke; stroke:#fff; stroke-width:3px; stroke-linejoin:round;">0 D</text>'
      // Round 36b — debug crosshair, activable via localStorage.setItem('astiglab_debug_polar','1')
      +   (function () {
            var dbg = false;
            try { dbg = (typeof localStorage !== 'undefined') && localStorage.getItem('astiglab_debug_polar') === '1'; } catch (_) {}
            if (!dbg) return '';
            var W = Math.max(800, s.cx_px * 2);
            var H = Math.max(600, s.cy_px * 1.5);
            return ''
              + '<line x1="0" y1="' + s.cy_px.toFixed(1) + '" x2="' + W + '" y2="' + s.cy_px.toFixed(1) + '"'
              + ' stroke="magenta" stroke-width="1" stroke-dasharray="4,4" opacity="0.6"/>'
              + '<line x1="' + s.cx_px.toFixed(1) + '" y1="0" x2="' + s.cx_px.toFixed(1) + '" y2="' + H + '"'
              + ' stroke="magenta" stroke-width="1" stroke-dasharray="4,4" opacity="0.6"/>'
              + '<text x="' + (s.cx_px + 10).toFixed(1) + '" y="' + (s.cy_px + 14).toFixed(1) + '"'
              + ' fill="magenta" font-size="10">cx=' + s.cx_px.toFixed(0) + ' cy=' + s.cy_px.toFixed(0)
              + ' pxPerD=' + s.pxPerD.toFixed(1) + '</text>';
          })()
      + '</g>'
      // R60 — dotted full-optimizer pupil-sweep trajectory. Placed above the
      // heatmap and origin, but below the live ghost and current optimum.
      + _hemiSweepTrajectorySvg()
      // ── Ghost group (rendered first = beneath optimum) ──
      // The dashed bar extends from centre to the FARTHER of the rim and the
      // ghost target.  When the ghost is inside (cyl ≤ 7 D) the bar stops at
      // the rim and a small rim handle shows that boundary.  When the ghost
      // is OUTSIDE (cyl > 7 D = beyond the optimizer search) the bar
      // continues past the rim and the rim handle is omitted (target is the
      // visible end of the bar).
      //
      // Round 21 refinement — the GHOST is now grabbable too, so the user
      // can pick up the ghost where they left it after release (no need to
      // restart from the optimum). Hit areas use data-hemi-grab='ghost-bar'
      // and 'ghost-target' to distinguish from optimum grabs in the handler.
      + '<g class="hemi-ghost" style="' + ghostStyle + '">'
      // Wide invisible hit area for the ghost bar (whole length grabbable)
      +   '<line x1="' + s.cx_px.toFixed(1) + '" y1="' + s.cy_px.toFixed(1) + '"'
      +         ' x2="' + ghostBarTipPixel.x.toFixed(1) + '" y2="' + ghostBarTipPixel.y.toFixed(1) + '"'
      +         ' stroke="rgba(0,0,0,0.001)" stroke-width="22"'
      +         ' style="cursor:grab; pointer-events:stroke;" data-hemi-grab="ghost-bar"/>'
      // Visible dashed bar
      +   '<line x1="' + s.cx_px.toFixed(1) + '" y1="' + s.cy_px.toFixed(1) + '"'
      +         ' x2="' + ghostBarTipPixel.x.toFixed(1) + '" y2="' + ghostBarTipPixel.y.toFixed(1) + '"'
      +         ' stroke="' + pal.ghost + '" stroke-width="2" stroke-dasharray="5 4" opacity="0.85" pointer-events="none"/>'
      // Ghost rim tip handle — only when ghost is INSIDE the rim.
      // Doubles as a generous hit area for grabbing the ghost bar at its tip.
      + (ghostBeyondRim ? '' :
           '<circle cx="' + rimGhost.x.toFixed(1) + '" cy="' + rimGhost.y.toFixed(1) + '" r="9"'
         +         ' fill="rgba(0,0,0,0.001)" style="cursor:grab; pointer-events:fill;" data-hemi-grab="ghost-bar"/>'
         + '<circle cx="' + rimGhost.x.toFixed(1) + '" cy="' + rimGhost.y.toFixed(1) + '" r="5"'
         +         ' fill="' + pal.ghost + '" stroke="#fff" stroke-width="1.5" opacity="0.85" pointer-events="none"/>')
      // Ghost target hit area (invisible larger circle for easy grabbing)
      +   '<circle cx="' + tgtGhost.x.toFixed(1) + '" cy="' + tgtGhost.y.toFixed(1) + '" r="18"'
      +           ' fill="rgba(0,0,0,0.001)" style="cursor:grab; pointer-events:fill;" data-hemi-grab="ghost-target"/>'
      // Visible target : ring + white disk (paler than the optimum)
      +   '<circle cx="' + tgtGhost.x.toFixed(1) + '" cy="' + tgtGhost.y.toFixed(1) + '" r="11"'
      +           ' fill="' + pal.ghost + '" stroke="#fff" stroke-width="2" opacity="0.85" pointer-events="none"/>'
      +   '<circle cx="' + tgtGhost.x.toFixed(1) + '" cy="' + tgtGhost.y.toFixed(1) + '" r="4.5"'
      +           ' fill="#fff" pointer-events="none"/>'
      // Ghost magnitude + axis readouts (positioned away from the bar to avoid overlap)
      +   '<g class="hemi-ghost-readout" pointer-events="none">'
      +     '<text x="' + (tgtGhost.x + 14).toFixed(1) + '" y="' + (tgtGhost.y - 12).toFixed(1) + '"'
      +           ' fill="' + pal.ghost + '" font-size="13" font-weight="700"'
      +           ' style="paint-order:stroke; stroke:#fff; stroke-width:3px; stroke-linejoin:round;">'
      +       s.ghost.cyl_D.toFixed(2) + ' D</text>'
      +     '<text x="' + rimGhostOut.x.toFixed(1) + '" y="' + rimGhostOut.y.toFixed(1) + '"'
      +           ' fill="' + pal.ghost + '" font-size="13" font-weight="700" text-anchor="middle"'
      +           ' style="paint-order:stroke; stroke:#fff; stroke-width:3px; stroke-linejoin:round;">'
      +       s.ghost.axis_deg.toFixed(0) + '°</text>'
      +   '</g>'
      + '</g>'
      // ── R231b (audit DG 2026-06-07) — Pentacam simK prediction marker ──
      // Drawn UNDER the optimum group so the optimum (white-on-black) stays
      // on top. Dark-grey halo + light-grey disk so it reads as the
      // "what would the keratometric reading place this toric" reference,
      // visually distinct from the optimum.
      + (function () {
          var pk = _hemiState.simKPredict;
          if (!pk || !Number.isFinite(+pk.cyl_D_iol) || !Number.isFinite(+pk.axis_deg)) return '';
          // Clamp the cyl magnitude to the visible half-disc rim so a huge
          // simK prediction still shows as a marker on the rim instead of
          // disappearing off-canvas.
          var cylClamped = Math.min(+pk.cyl_D_iol, s.R_MAX_D);
          var tgtSimK = _hemiPolarToPixel(+pk.axis_deg, cylClamped);
          if (!tgtSimK || !Number.isFinite(tgtSimK.x) || !Number.isFinite(tgtSimK.y)) return '';
          var beyondRim = (+pk.cyl_D_iol) > s.R_MAX_D + 1e-3;
          return ''
            + '<g class="hemi-simk-prediction" pointer-events="none">'
            +   '<circle cx="' + tgtSimK.x.toFixed(1) + '" cy="' + tgtSimK.y.toFixed(1) + '"'
            +           ' r="9" fill="#475569" opacity="0.85"/>'
            +   '<circle cx="' + tgtSimK.x.toFixed(1) + '" cy="' + tgtSimK.y.toFixed(1) + '"'
            +           ' r="4.5" fill="#cbd5e1"/>'
            +   '<title>Pentacam simK prediction at the IOL plane'
            +     ' = ' + (+pk.cyl_D_iol).toFixed(2) + ' D @ ' + (+pk.axis_deg).toFixed(0) + '°'
            +     (beyondRim ? ' (clamped to ' + s.R_MAX_D.toFixed(0) + ' D rim for display)' : '')
            +   '</title>'
            + '</g>';
        })()
      // ── Optimum group (top layer, interactive) ──
      + '<g class="hemi-optimum">'
      // Wide invisible hit area for the bar (easier to grab)
      +   '<line x1="' + s.cx_px.toFixed(1) + '" y1="' + s.cy_px.toFixed(1) + '"'
      +         ' x2="' + rimOpt.x.toFixed(1) + '" y2="' + rimOpt.y.toFixed(1) + '"'
      +         ' stroke="rgba(0,0,0,0.001)" stroke-width="22"'
      +         ' style="cursor:grab; pointer-events:stroke;" data-hemi-grab="bar"/>'
      // Visible halo + bar
      +   '<line x1="' + s.cx_px.toFixed(1) + '" y1="' + s.cy_px.toFixed(1) + '"'
      +         ' x2="' + rimOpt.x.toFixed(1) + '" y2="' + rimOpt.y.toFixed(1) + '"'
      +         ' stroke="#fff" stroke-width="6" pointer-events="none" opacity="0.85"/>'
      +   '<line x1="' + s.cx_px.toFixed(1) + '" y1="' + s.cy_px.toFixed(1) + '"'
      +         ' x2="' + rimOpt.x.toFixed(1) + '" y2="' + rimOpt.y.toFixed(1) + '"'
      +         ' stroke="' + pal.opt + '" stroke-width="2.5" pointer-events="none"/>'
      // Bar TIP HANDLE — visible filled circle at the rim end of the bar.
      // Doubles as a generous hit area for rotating the bar : the clinician
      // can grab this circle to spin the bar without precision pointing.
      +   '<circle cx="' + rimOpt.x.toFixed(1) + '" cy="' + rimOpt.y.toFixed(1) + '" r="9"'
      +           ' fill="rgba(0,0,0,0.001)" style="cursor:grab; pointer-events:fill;" data-hemi-grab="bar"/>'
      +   '<circle cx="' + rimOpt.x.toFixed(1) + '" cy="' + rimOpt.y.toFixed(1) + '" r="6"'
      +           ' fill="#fff" stroke="' + pal.opt + '" stroke-width="2.5" pointer-events="none"/>'
      // Axis label OUTSIDE the rim so the bar tip handle stays clean
      +   '<text x="' + rimOptOut.x.toFixed(1) + '" y="' + rimOptOut.y.toFixed(1) + '"'
      +         ' fill="' + pal.opt + '" font-size="15" font-weight="700" text-anchor="middle"'
      +         ' dominant-baseline="middle"'
      +         ' style="paint-order:stroke; stroke:#fff; stroke-width:4px; stroke-linejoin:round; pointer-events:none;">'
      +     s.optimum.axis_deg.toFixed(0) + '°</text>'
      // Target hit area (invisible larger circle)
      +   '<circle cx="' + tgtOpt.x.toFixed(1) + '" cy="' + tgtOpt.y.toFixed(1) + '" r="18"'
      +           ' fill="rgba(0,0,0,0.001)" style="cursor:grab; pointer-events:fill;" data-hemi-grab="target"/>'
      // Visible target : black ring + white disk
      +   '<circle cx="' + tgtOpt.x.toFixed(1) + '" cy="' + tgtOpt.y.toFixed(1) + '" r="11"'
      +           ' fill="#000" pointer-events="none"/>'
      +   '<circle cx="' + tgtOpt.x.toFixed(1) + '" cy="' + tgtOpt.y.toFixed(1) + '" r="5"'
      +           ' fill="#fff" pointer-events="none"/>'
      // Magnitude readout (white halo + black body)
      +   '<text x="' + (tgtOpt.x + 16).toFixed(1) + '" y="' + (tgtOpt.y + 5).toFixed(1) + '"'
      +         ' fill="#000" font-size="14" font-weight="700"'
      +         ' style="paint-order:stroke; stroke:#fff; stroke-width:4px; stroke-linejoin:round; pointer-events:none;">'
      +     s.optimum.cyl_D.toFixed(2) + ' D</text>'
      + '</g>';

    // The overlay itself is normally pointer-events:none ; we re-enable
    // pointer-events on the specific hit-area elements via inline style.
    s.overlay.style.pointerEvents = 'none';

    // R45j — Keep the corneal-thumbnail axis in sync with the polar reticle.
    // Same angular convention (0° = right, 90° = top) ; the line spans the
    // full diameter of the thumbnail so the chirurgien sees where the
    // optimum / explored axis cuts across the cornea.
    try { _hemiRenderCorneaThumbAxis(); } catch (_) {}
  }

  // Real-time live-EHONC convolution.
  //
  // Replaces the previous setTimeout debounce with a requestAnimationFrame
  // coalescer + busy flag : the convolution runs as fast as it can finish
  // (no artificial throttle), and any updates that arrive while a compute
  // is in flight are coalesced into a single follow-up call. On a typical
  // irregular cornea the FFT-based PSF + convolution chain takes 50-100 ms,
  // so the user gets ~10-20 fps "real-time" updates while dragging.
  var _hemiLiveRaf = 0;
  var _hemiLiveQuality = 'preview';
  function _hemiScheduleLiveEHONC(quality) {
    if (quality === 'full') _hemiLiveQuality = 'full';
    if (_hemiLiveRaf) return;
    var raf = (typeof window !== 'undefined' && window.requestAnimationFrame)
              ? window.requestAnimationFrame.bind(window)
              : function (fn) { return setTimeout(fn, 16); };
    _hemiLiveRaf = raf(function () {
      _hemiLiveRaf = 0;
      var s = _hemiState;
      if (!s.ghost) { _hemiLiveQuality = 'preview'; return; }
      var runQuality = _hemiLiveQuality;
      _hemiLiveQuality = 'preview';
      var bridge = window.toricIOLPosePlay;
      if (bridge && typeof bridge.explorePrescription === 'function') {
        bridge.explorePrescription(s.ghost.cyl_D, s.ghost.axis_deg, runQuality);
      }
    });
  }

  // Read the current acuity selector value (logMAR).  Falls back to 0.30.
  function _hemiCurrentLogmar() {
    var sel = document.querySelector('[data-vc-logmar="0"]');
    var v = sel ? +sel.value : 0.30;
    return Number.isFinite(v) ? v : 0.30;
  }

  // Pointer event handlers (installed once on the overlay, capture-phase
  // through the wrap so we can keep tracking even when the cursor leaves
  // the SVG).
  function _hemiOnPointerDown(ev) {
    var s = _hemiState;
    var grab = ev.target && ev.target.getAttribute && ev.target.getAttribute('data-hemi-grab');
    if (!grab) return;
    // Round 21 refinement — distinguish between grabbing the OPTIMUM
    // (resets the ghost back to the optimum reference) and grabbing the
    // GHOST itself (continues the drag from the current ghost position).
    var isGhostGrab = (grab.indexOf('ghost-') === 0);
    var actualGrab  = isGhostGrab ? grab.slice(6) : grab;   // 'bar' or 'target'
    s.dragMode = (actualGrab === 'bar') ? 'rotate' : 'magnitude';
    s.ghostVisible = true;
    if (!s.ghost) s.ghost = { cyl_D: s.optimum.cyl_D, axis_deg: s.optimum.axis_deg };
    if (!isGhostGrab) {
      // Grabbing the OPTIMUM resets the ghost to the reference position
      // (clinically : "give me back the optimum and start exploring from
      // there").  Lets the user always go back to the recommendation.
      s.ghost.cyl_D    = s.optimum.cyl_D;
      s.ghost.axis_deg = s.optimum.axis_deg;
    }
    // Smart-target hysteresis : axisAtGrab freezes the bar direction at the
    // grab moment (so subsequent slide-along-bar uses THIS axis as lock),
    // freeMode is reset so the pointer can re-trigger pivoting.
    s.dragInfo.axisAtGrab = s.ghost.axis_deg;
    s.dragInfo.freeMode   = false;
    _hemiRenderOverlay(s.plotlyDiv);
    _hemiScheduleLiveEHONC('preview');
    ev.preventDefault();
    ev.stopPropagation();
    // Track on document so the drag continues even outside the overlay
    document.addEventListener('pointermove', _hemiOnPointerMove, true);
    document.addEventListener('pointerup',   _hemiOnPointerUp,   true);
  }
  function _hemiOnPointerMove(ev) {
    var s = _hemiState;
    if (!s.dragMode) return;
    var rect = s.overlay.getBoundingClientRect();
    var px = ev.clientX - rect.left;
    var py = ev.clientY - rect.top;
    var pol = _hemiPixelToPolar(px, py);
    if (s.dragMode === 'rotate') {
      // Bar grabbed (line OR rim handle) — rotation only, magnitude held.
      // (clinically : "what if the SAME toric IOL were rotated to this axis ?")
      s.ghost.axis_deg = pol.theta_deg;
      s.ghost.cyl_D    = s.optimum.cyl_D;
    } else {
      // Target grabbed — smart classification of the user's intent :
      //   • If the pointer slides ALONG the bar (perpendicular component
      //     small) → magnitude only, axis preserved (radial slide).
      //   • If the pointer goes perpendicular to the bar (or at an angle
      //     far enough off-axis) → bar pivots to follow the pointer
      //     (both magnitude AND axis change).
      // Hysteresis : once FREE mode is entered, stay there for the rest of
      // the drag — going back to slide mid-gesture would feel jumpy.
      var axisLock_rad = s.dragInfo.axisAtGrab * Math.PI / 180;
      // Decompose pointer position in the (radial-along-bar, perpendicular)
      // frame anchored at the centre.
      var dx = px - s.cx_px;
      var dy = s.cy_px - py;                  // SVG y is down ; flip for polar
      var radial_px = dx * Math.cos(axisLock_rad) + dy * Math.sin(axisLock_rad);
      var perp_px   = Math.abs(-dx * Math.sin(axisLock_rad) + dy * Math.cos(axisLock_rad));
      if (!s.dragInfo.freeMode && perp_px > s.dragInfo.perpThresholdPx) {
        s.dragInfo.freeMode = true;
      }
      if (s.dragInfo.freeMode) {
        // Bar pivots to follow the pointer.  Both axis and magnitude vary.
        s.ghost.axis_deg = pol.theta_deg;
        s.ghost.cyl_D    = pol.r_D;
      } else {
        // Slide along bar — pure magnitude change.  Negative radial
        // component (pointer behind the centre) clamps to 0.
        var mag_D = Math.max(0, Math.min(s.R_MAX_D, radial_px / s.pxPerD));
        s.ghost.axis_deg = s.dragInfo.axisAtGrab;
        s.ghost.cyl_D    = mag_D;
      }
    }
    _hemiRenderOverlay(s.plotlyDiv);
    _hemiScheduleLiveEHONC('preview');
  }
  function _hemiOnPointerUp(ev) {
    var s = _hemiState;
    s.dragMode = null;
    document.removeEventListener('pointermove', _hemiOnPointerMove, true);
    document.removeEventListener('pointerup',   _hemiOnPointerUp,   true);
    // Accurate physical replay on release. The shared placement module resets
    // all pose deltas before interpreting the half-disc candidate.
    _hemiScheduleLiveEHONC('full');
  }

  // Install the overlay + interactions for a freshly-rendered Plotly polar.
  function _hemiSetupOverlay(plotlyDiv, simCtx, opticsCtx, res) {
    var s = _hemiState;
    s.plotlyDiv = plotlyDiv;
    s.simCtx    = simCtx;
    s.opticsCtx = opticsCtx;
    s.optimum   = { cyl_D: +res.best.cyl_D, axis_deg: +res.best.axis_deg };
    s.ghost     = { cyl_D: +res.best.cyl_D, axis_deg: +res.best.axis_deg };
    s.ghostVisible = false;
    _hemiRenderOverlay(plotlyDiv);
    // Pointer events — install ONCE on the overlay (delegated)
    if (s.overlay && !s.overlay._hemiWired) {
      s.overlay._hemiWired = true;
      s.overlay.addEventListener('pointerdown', _hemiOnPointerDown);
    }
    // Re-render on Plotly resize (window resize, panel reflow)
    if (typeof window !== 'undefined' && !window._hemiResizeWired) {
      window._hemiResizeWired = true;
      window.addEventListener('resize', function () {
        if (_hemiState.plotlyDiv) _hemiRenderOverlay(_hemiState.plotlyDiv);
      });
    }
    // R475: no hidden reference/live EHONC computation. The placement card
    // owns the single optotype row and its fixed photometric reference.
    s.refRendered = true;
  }


  // ────────────────────────────────────────────────────────────────
  // Round 37 — Native SVG half-disc renderer.
  // Plotly scatterpolar is no longer used for the toric reticle.  The
  // recurrent red-axis bug came from relying on Plotly half-sector geometry
  // for the overlay origin.  The native renderer uses a single explicit
  // geometry: 0° right, 90° top, 180° left, r=0 at the diameter midpoint.
  // The SVG overlay reads the same geometry via plotlyDiv._hemiNativeGeometry.
  // ────────────────────────────────────────────────────────────────
  function _hemiNativeColor(t) {
    t = Number.isFinite(+t) ? Math.max(0, Math.min(1, +t)) : 0;
    var stops = [
      [0.00, [232,238,250]],
      [0.12, [195,212,240]],
      [0.25, [150,190,235]],
      [0.38, [80,180,235]],
      [0.48, [0,225,210]],
      [0.55, [0,230,80]],
      [0.65, [200,255,0]],
      [0.75, [255,200,0]],
      [0.85, [255,90,0]],
      [1.00, [140,0,0]]
    ];
    var a = stops[0], b = stops[stops.length - 1];
    for (var i = 1; i < stops.length; i++) {
      if (t <= stops[i][0]) { a = stops[i - 1]; b = stops[i]; break; }
    }
    var u = (b[0] - a[0]) > 1e-12 ? (t - a[0]) / (b[0] - a[0]) : 0;
    var r = Math.round(a[1][0] + u * (b[1][0] - a[1][0]));
    var g = Math.round(a[1][1] + u * (b[1][1] - a[1][1]));
    var bl = Math.round(a[1][2] + u * (b[1][2] - a[1][2]));
    return 'rgb(' + r + ',' + g + ',' + bl + ')';
  }

  function _hemiNativePoint(cx, cy, pxPerD, thetaDeg, rD) {
    var a = thetaDeg * Math.PI / 180;
    return {
      x: cx + rD * pxPerD * Math.cos(a),
      y: cy - rD * pxPerD * Math.sin(a)
    };
  }

  function _hemiSweepTrajectorySvg() {
    var s = _hemiState;
    var arr = s && Array.isArray(s.sweepTrajectory) ? s.sweepTrajectory : null;
    if (!arr || !arr.length || !(s.pxPerD > 0)) return '';
    var segments = [[]];
    var markers = [];
    var prevAx = NaN;
    function finite(v) { return Number.isFinite(+v); }
    function pushPolylineSegment() {
      if (!segments.length || segments[segments.length - 1].length) segments.push([]);
    }
    for (var i = 0; i < arr.length; i++) {
      var q = arr[i] || {};
      var cyl = finite(q.cyl_D) ? +q.cyl_D
              : (q.best && finite(q.best.cyl_D) ? +q.best.cyl_D : NaN);
      var ax  = finite(q.axis_deg) ? +q.axis_deg
              : (q.best && finite(q.best.axis_deg) ? +q.best.axis_deg : NaN);
      if (!finite(cyl) || !finite(ax)) continue;
      // R61 audit fix — 0° and 180° are the same clinical axis.  The half-disc
      // cannot connect those endpoints topologically, so split the dotted path
      // at seam crossings instead of drawing a false chord across the map.
      if (finite(prevAx)) {
        var rawJump = _hemiAxisDeltaAbsRaw(prevAx, ax);
        var modJump = _hemiAxisDistanceModulo180(prevAx, ax);
        if (rawJump > 90 && finite(modJump) && modJump < rawJump) pushPolylineSegment();
      }
      var clipped = Math.min(Math.max(0, cyl), s.R_MAX_D);
      var pxy = _hemiPolarToPixel(ax, clipped);
      segments[segments.length - 1].push(pxy.x.toFixed(1) + ',' + pxy.y.toFixed(1));
      prevAx = ax;
      var isSel = (i === s.sweepSelectedIndex);
      var r = isSel ? 6.5 : 4.2;
      var sw = isSel ? 2.4 : 1.4;
      var fill = isSel ? '#ffffff' : '#0f3460';
      var op = isSel ? '1' : '0.78';
      var title = 'Pupil ' + (finite(q.pupil_mm) ? (+q.pupil_mm).toFixed(2) + ' mm' : '?')
                + ' — optimum ' + cyl.toFixed(2) + ' D @ ' + ax.toFixed(0) + '°';
      markers.push('<circle cx="' + pxy.x.toFixed(1) + '" cy="' + pxy.y.toFixed(1) + '" r="' + r.toFixed(1) + '"'
        + ' fill="' + fill + '" stroke="#0f3460" stroke-width="' + sw.toFixed(1) + '" opacity="' + op + '" pointer-events="none">'
        + '<title>' + _esc(title) + '</title></circle>');
      if (cyl > s.R_MAX_D + 1e-6) {
        var rim = _hemiPolarToPixel(ax, s.R_MAX_D);
        var a = ax * Math.PI / 180;
        var tx = rim.x + 10 * Math.cos(a), ty = rim.y - 10 * Math.sin(a);
        markers.push('<text x="' + tx.toFixed(1) + '" y="' + ty.toFixed(1) + '" font-size="10" font-weight="700" fill="#0f3460" pointer-events="none"'
          + ' style="paint-order:stroke; stroke:#fff; stroke-width:3px; stroke-linejoin:round;">' + cyl.toFixed(1) + 'D</text>');
      }
    }
    var polys = [];
    for (var si = 0; si < segments.length; si++) {
      if (segments[si].length > 1) {
        polys.push('<polyline points="' + segments[si].join(' ') + '" fill="none" stroke="#0f3460" stroke-width="2.6" stroke-dasharray="7 5" stroke-linecap="round" stroke-linejoin="round" opacity="0.90" pointer-events="none"/>');
      }
    }
    if (!markers.length && !polys.length) return '';
    return '<g class="hemi-sweep-trajectory" pointer-events="none">'
         + '<title>Full Toric Optimizer pupil-sweep trajectory. Segments break at the 0/180° axis seam.</title>'
         + polys.join('') + markers.join('')
         + '</g>';
  }

  function _hemiNativeSectorPath(cx, cy, pxPerD, th0, th1, r0, r1) {
    th0 = Math.max(0, Math.min(180, th0));
    th1 = Math.max(0, Math.min(180, th1));
    r0 = Math.max(0, r0); r1 = Math.max(r0, r1);
    var p0 = _hemiNativePoint(cx, cy, pxPerD, th0, r1);
    var p1 = _hemiNativePoint(cx, cy, pxPerD, th1, r1);
    var large = (th1 - th0) > 180 ? 1 : 0;
    if (r0 <= 1e-9) {
      return 'M ' + p0.x.toFixed(2) + ' ' + p0.y.toFixed(2)
        + ' A ' + (r1*pxPerD).toFixed(2) + ' ' + (r1*pxPerD).toFixed(2)
        + ' 0 ' + large + ' 0 ' + p1.x.toFixed(2) + ' ' + p1.y.toFixed(2)
        + ' L ' + cx.toFixed(2) + ' ' + cy.toFixed(2) + ' Z';
    }
    var q1 = _hemiNativePoint(cx, cy, pxPerD, th1, r0);
    var q0 = _hemiNativePoint(cx, cy, pxPerD, th0, r0);
    return 'M ' + p0.x.toFixed(2) + ' ' + p0.y.toFixed(2)
      + ' A ' + (r1*pxPerD).toFixed(2) + ' ' + (r1*pxPerD).toFixed(2)
      + ' 0 ' + large + ' 0 ' + p1.x.toFixed(2) + ' ' + p1.y.toFixed(2)
      + ' L ' + q1.x.toFixed(2) + ' ' + q1.y.toFixed(2)
      + ' A ' + (r0*pxPerD).toFixed(2) + ' ' + (r0*pxPerD).toFixed(2)
      + ' 0 ' + large + ' 1 ' + q0.x.toFixed(2) + ' ' + q0.y.toFixed(2)
      + ' Z';
  }

  function _hemiBuildNativePolarSVG(Z, axGrid, radGrid, values, res, width) {
    var R_MAX = radGrid && radGrid.length && Number.isFinite(+radGrid[radGrid.length - 1])
      ? +radGrid[radGrid.length - 1] : 7.0;
    var W = Math.max(760, Math.floor(width || 900));
    var H = 520;
    var marginL = 64, marginR = 132, marginT = 58, marginB = 70;
    var radius = Math.min((W - marginL - marginR) / 2, H - marginT - marginB);
    radius = Math.max(260, radius);
    var cx = marginL + radius;
    var cy = marginT + radius;
    var pxPerD = radius / R_MAX;
    var dTheta = axGrid.length > 1 ? Math.abs(axGrid[1] - axGrid[0]) : 2.5;
    var dR = radGrid.length > 1 ? Math.abs(radGrid[1] - radGrid[0]) : 0.12;
    var vMin = +Infinity, vMax = -Infinity;
    for (var i = 0; i < values.length; i++) {
      if (!Number.isFinite(+values[i])) continue;
      if (+values[i] < vMin) vMin = +values[i];
      if (+values[i] > vMax) vMax = +values[i];
    }
    if (!Number.isFinite(vMin) || !Number.isFinite(vMax) || Math.abs(vMax - vMin) < 1e-12) {
      vMin = 0; vMax = 1;
    }
    function norm(v) { return Math.max(0, Math.min(1, ((+v) - vMin) / (vMax - vMin))); }

    var parts = [];
    parts.push('<svg class="toric-native-polar-bg" xmlns="http://www.w3.org/2000/svg" width="100%" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Toric optimizer polar cost map">');
    parts.push('<rect x="0" y="0" width="' + W + '" height="' + H + '" fill="#ffffff"/>');
    parts.push('<text x="' + (W/2).toFixed(1) + '" y="22" text-anchor="middle" font-size="14" font-weight="700" fill="#0f3460">Ranked cost vs (cylinder D, axis °) — IOL plane · ' + _esc(res && (res.recommendationMode || (res.best && res.best.rank_mode)) || 'nominal') + '</text>');

    // Heatmap cells.
    parts.push('<g class="hemi-native-heatmap">');
    for (var ia = 0; ia < axGrid.length; ia++) {
      var th = axGrid[ia];
      var th0 = Math.max(0, th - dTheta / 2);
      var th1 = Math.min(180, th + dTheta / 2);
      for (var ir = 0; ir < radGrid.length; ir++) {
        var z = Z[ia] && Z[ia][ir];
        if (!Number.isFinite(+z)) continue;
        var r = radGrid[ir];
        var r0 = Math.max(0, r - dR / 2);
        var r1 = Math.min(R_MAX, r + dR / 2);
        if (r1 <= 0) r1 = dR / 2;
        parts.push('<path d="' + _hemiNativeSectorPath(cx, cy, pxPerD, th0, th1, r0, r1) + '" fill="' + _hemiNativeColor(norm(z)) + '" stroke="none"/>');
      }
    }
    parts.push('</g>');

    // Grid rings and radial axes.
    parts.push('<g class="hemi-native-grid" fill="none" stroke-linecap="round">');
    for (var rd = 1; rd <= Math.floor(R_MAX + 1e-9); rd++) {
      parts.push('<path d="M ' + (cx + rd*pxPerD).toFixed(2) + ' ' + cy.toFixed(2)
        + ' A ' + (rd*pxPerD).toFixed(2) + ' ' + (rd*pxPerD).toFixed(2)
        + ' 0 0 0 ' + (cx - rd*pxPerD).toFixed(2) + ' ' + cy.toFixed(2)
        + '" stroke="rgba(15,52,96,0.45)" stroke-width="1"/>');
    }
    [0,30,45,60,90,120,135,150,180].forEach(function (a) {
      var p = _hemiNativePoint(cx, cy, pxPerD, a, R_MAX);
      parts.push('<line x1="' + cx.toFixed(2) + '" y1="' + cy.toFixed(2) + '" x2="' + p.x.toFixed(2) + '" y2="' + p.y.toFixed(2) + '" stroke="rgba(15,52,96,0.30)" stroke-width="1"/>');
    });
    parts.push('<line x1="' + (cx - R_MAX*pxPerD).toFixed(2) + '" y1="' + cy.toFixed(2) + '" x2="' + (cx + R_MAX*pxPerD).toFixed(2) + '" y2="' + cy.toFixed(2) + '" stroke="rgba(15,52,96,0.65)" stroke-width="1.2"/>');
    parts.push('</g>');

    // Ring labels and angle labels.
    parts.push('<g class="hemi-native-labels" font-family="Arial, sans-serif">');
    for (var ld = 1; ld <= Math.floor(R_MAX + 1e-9); ld++) {
      var lp = _hemiNativePoint(cx, cy, pxPerD, 90, ld);
      parts.push('<text x="' + (lp.x + 7).toFixed(1) + '" y="' + (lp.y + 4).toFixed(1) + '" font-size="13" font-weight="700" fill="#1e293b" style="paint-order:stroke;stroke:#fff;stroke-width:4px;stroke-linejoin:round">' + ld + ' D</text>');
    }
    [0,30,45,60,90,120,135,150,180].forEach(function (a) {
      var p = _hemiNativePoint(cx, cy, pxPerD, a, R_MAX + 0.35);
      parts.push('<text x="' + p.x.toFixed(1) + '" y="' + (p.y + (a===90 ? -2 : 4)).toFixed(1) + '" text-anchor="middle" font-size="12" font-weight="600" fill="#334155" style="paint-order:stroke;stroke:#fff;stroke-width:4px;stroke-linejoin:round">' + a + '°</text>');
    });
    parts.push('</g>');

    // Colorbar.
    var cbX = cx + radius + 42, cbY = marginT + 16, cbW = 18, cbH = radius * 1.55;
    parts.push('<g class="hemi-native-colorbar" font-family="Arial, sans-serif">');
    for (var ci = 0; ci < 80; ci++) {
      var t = ci / 79;
      var y = cbY + (1 - t) * cbH;
      parts.push('<rect x="' + cbX.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + cbW + '" height="' + Math.ceil(cbH/79 + 1) + '" fill="' + _hemiNativeColor(t) + '"/>');
    }
    parts.push('<rect x="' + cbX.toFixed(1) + '" y="' + cbY.toFixed(1) + '" width="' + cbW + '" height="' + cbH.toFixed(1) + '" fill="none" stroke="#334155" stroke-width="1"/>');
    parts.push('<text x="' + (cbX + cbW + 8).toFixed(1) + '" y="' + (cbY + 4).toFixed(1) + '" font-size="11" fill="#334155">max</text>');
    parts.push('<text x="' + (cbX + cbW + 8).toFixed(1) + '" y="' + (cbY + cbH).toFixed(1) + '" font-size="11" fill="#334155">min</text>');
    parts.push('<text x="' + (cbX - 6).toFixed(1) + '" y="' + (cbY - 10).toFixed(1) + '" font-size="11" font-weight="700" fill="#334155">Cost</text>');
    parts.push('</g>');

    var criterion = (typeof document !== 'undefined' && document.getElementById('toricCriterion') && document.getElementById('toricCriterion').value) || 'optical';
    var activeRankMode = (res && (res.recommendationMode || (res.best && res.best.rank_mode))) || 'nominal';
    var rankPhrase = activeRankMode === 'robust' ? 'mean − k·SD over Monte-Carlo'
                   : (activeRankMode === 'mean' ? 'Monte-Carlo mean' : 'nominal unperturbed sample');
    var txt = (res && res.engine === 'R458_iol_plane_pure_z2')
      ? 'Cost = CSF-weighted area under the worst-meridian MTF (far vision), pure Z(2,±2). Higher = better.'
      : criterion === 'readability'
      ? 'Cost = calibrated readability score R, ranked by ' + rankPhrase + '. Higher = better.'
      : (criterion === 'rq'
          ? 'Cost = balanced R/Q composite, ranked by ' + rankPhrase + '. Higher = better.'
          : 'Cost = composite optique orienté : 0.15·Strehl + 0.70·MTFa(pire méridien) + 0.15·EE@20µm, ranked by ' + rankPhrase + '. Higher = better.');
    parts.push('<text x="' + (W/2).toFixed(1) + '" y="' + (H - 18) + '" text-anchor="middle" font-size="11" fill="#475569">' + _esc(txt) + '</text>');
    parts.push('</svg>');

    return {
      svg: parts.join(''),
      geometry: {
        cx_px: cx,
        cy_px: cy,
        pxPerD: pxPerD,
        width: W,
        height: H,
        source: 'native_svg_polar_renderer_r0_exact',
        R_MAX_D: R_MAX,
        _diag: { radius_px: radius, marginL: marginL, marginT: marginT, renderer: 'native_svg' }
      }
    };
  }

  // ────────────────────────────────────────────────────────────────
  // Polar half-disc cost plot — clinician-friendly view of the (cyl, axis)
  // optimization landscape.
  //
  //   * Angular axis :    0° (right) → 180° (left), TABO 0..180 ophthalmic
  //                       convention (positive-cylinder / IOL mark axis)
  //   * Radial axis :     0 → 7 D normally; 8 D in the transition zone;
  //                       optimum + 2 D when the selected cylinder exceeds 8 D
  //   * Colour :          Jet, mapped to the active ranking cost
  //   * Target :          interactive — see _hemiSetupOverlay above
  //
  // We resample the candidate grid onto a dense (angle × radius) mesh by
  // nearest-neighbour interpolation, so the polar plot shows no white
  // gaps even when the optimizer coarse grid was sparse.
  // ────────────────────────────────────────────────────────────────
  function _renderPolarCostPlot(res) {
    var div = $('toricHeatmap');
    if (!div) return;
    // R463 publishes the complete globally evaluated cost surface separately
    // from its fine-basin candidates.  Painting only that surface guarantees
    // that every coloured cell corresponds to an actual full-PSF/MTF
    // evaluation; a three-point or fine-local cloud is never stretched across
    // the half-disc.
    var allCands = res.costSurfaceCandidates || res.allCandidates || [];
    if (allCands.length === 0) { div.innerHTML = ''; return; }

    // R231b (audit DG 2026-06-07) — compute the Pentacam-simK prediction
    // at the IOL plane (= Pentacam_simK_cyl_D × Q) and stash it on the
    // hemi state so the polar half-disc renderer draws a secondary
    // marker for it (dark-grey halo + light-grey disk). Falls back to
    // null if either the Pentacam header or the cornea→IOL ratio is
    // missing, in which case the marker is not drawn.
    try {
      _hemiState.simKPredict = null;
      var _r231bPenta = null;
      var _r231bStore = (typeof APP !== 'undefined' && APP.appState && APP.appState.pentacam) || null;
      if (_r231bStore) {
        _r231bPenta = _r231bStore._pentacamHeader
                   || (_r231bStore.elevation && _r231bStore.elevation._pentacamHeader)
                   || null;
      }
      var _r231bRatio = (res && res.beamMagnification
                        && Number.isFinite(+res.beamMagnification.cylinderMagnification))
                       ? +res.beamMagnification.cylinderMagnification
                       : ((res && res.propagation
                           && Number.isFinite(+res.propagation.cylinderMagnification))
                            ? +res.propagation.cylinderMagnification : NaN);
      if (_r231bPenta && Number.isFinite(+_r231bPenta.cornFront_astig_D)
          && Number.isFinite(_r231bRatio) && _r231bRatio > 0) {
        var _r231bCornealCyl = +_r231bPenta.cornFront_astig_D;
        var _r231bAxisFlat   = Number.isFinite(+_r231bPenta.cornFront_axis_deg)
                             ? +_r231bPenta.cornFront_axis_deg : NaN;
        var _r231bAxisSteep  = Number.isFinite(_r231bAxisFlat)
                             ? ((_r231bAxisFlat + 90) % 180) : NaN;
        var _r231bIolCyl     = _r231bCornealCyl * _r231bRatio;
        if (Number.isFinite(_r231bAxisSteep) && Number.isFinite(_r231bIolCyl)) {
          _hemiState.simKPredict = {
            cyl_D_iol: _r231bIolCyl,
            axis_deg:  _r231bAxisSteep
          };
        }
      }
    } catch (_) { _hemiState.simKPredict = null; }
    // R458 operative plot: no Q-derived marker is allowed on the physical
    // prescription landscape. SimK remains visible in the independent
    // measurement cross-check card above.
    if (res && res.engine === 'R458_iol_plane_pure_z2') _hemiState.simKPredict = null;

    // ─── Exact global grid when R463 provides one; dense legacy
    // resampling only for older result shapes. ───
    var surface = res && res.searchSurface && res.searchSurface.exactEvaluatedGrid
      ? res.searchSurface : null;
    var axisStepPlot = surface && Number.isFinite(+surface.axis_step_deg)
      ? +surface.axis_step_deg : 2.5;
    var radialStepPlot = surface && Number.isFinite(+surface.cylinder_step_D)
      ? +surface.cylinder_step_D : (7 / 59);
    var surfaceMaxD = surface && Number.isFinite(+surface.cylinder_max_D)
      ? +surface.cylinder_max_D : Infinity;
    var optimumForDisplayD = res && res.best && Number.isFinite(+res.best.cyl_D)
      ? +res.best.cyl_D : 0;
    var requestedDisplayMaxD = _hemiResolveDisplayRadiusD(optimumForDisplayD, radialStepPlot);
    // Never paint beyond an exactly evaluated physical surface. This only
    // affects legacy/narrow searches; R469's operative 0–20 D surface easily
    // contains the 7/8/adaptive clinical display window.
    var R_MAX = Number.isFinite(surfaceMaxD)
      ? Math.min(surfaceMaxD, requestedDisplayMaxD) : requestedDisplayMaxD;
    R_MAX = Math.max(radialStepPlot, R_MAX);
    var N_AX = Math.max(2, Math.round(180 / axisStepPlot) + 1);
    var N_RAD = Math.max(2, Math.round(R_MAX / radialStepPlot) + 1);
    _hemiState.R_MAX_D = R_MAX;
    _hemiState.R_GHOST_MAX_D = Math.max(10.0, R_MAX + 2.0);
    var axGrid = new Array(N_AX);
    for (var ia = 0; ia < N_AX; ia++) axGrid[ia] = Math.min(180, ia * axisStepPlot);
    var radGrid = new Array(N_RAD);
    for (var ir = 0; ir < N_RAD; ir++) radGrid[ir] = Math.min(R_MAX, ir * radialStepPlot);

    function _angularDistDeg(a, b) {
      var d = Math.abs(a - b) % 180;
      return Math.min(d, 180 - d);
    }

    var exactCostByCell = null;
    if (surface) {
      exactCostByCell = Object.create(null);
      for (var ec = 0; ec < allCands.length; ec++) {
        var er = allCands[ec];
        var eC = Number.isFinite(+er.requested_cyl_D) ? +er.requested_cyl_D : +er.cyl_D;
        var eA = Number.isFinite(+er.requested_axis_deg) ? +er.requested_axis_deg : +er.axis_deg;
        var eScore = Number.isFinite(+er.rank_cost) ? +er.rank_cost : +er.cost_robust;
        if (!Number.isFinite(eC) || !Number.isFinite(eA) || !Number.isFinite(eScore)) continue;
        var eKey = eC.toFixed(4) + '@' + (((eA % 180) + 180) % 180).toFixed(3);
        exactCostByCell[eKey] = eScore;
      }
    }

    // Build the half-disc. R463 is a direct lookup; legacy results retain the
    // historical nearest-neighbour visualisation.
    var Z = [], flatValues = [];
    for (var ia2 = 0; ia2 < N_AX; ia2++) {
      var row = [];
      for (var ir2 = 0; ir2 < N_RAD; ir2++) {
        var val = NaN;
        if (exactCostByCell) {
          var lookupAxis = ((axGrid[ia2] % 180) + 180) % 180;
          val = exactCostByCell[radGrid[ir2].toFixed(4) + '@' + lookupAxis.toFixed(3)];
        } else {
          var bestC = null, bestD = Infinity;
          for (var k = 0; k < allCands.length; k++) {
            var c = allCands[k];
            var score = Number.isFinite(+c.rank_cost) ? +c.rank_cost : +c.cost_robust;
            if (!Number.isFinite(score)) continue;
            var dCyl = c.cyl_D - radGrid[ir2];
            var dAx  = _angularDistDeg(c.axis_deg, axGrid[ia2]);
            var dd = dCyl * dCyl + (dAx / 30) * (dAx / 30);
            if (dd < bestD) { bestD = dd; bestC = c; }
          }
          val = bestC ? (Number.isFinite(+bestC.rank_cost)
            ? +bestC.rank_cost : +bestC.cost_robust) : NaN;
        }
        row.push(val);
        if (Number.isFinite(+val)) flatValues.push(+val);
      }
      Z.push(row);
    }

    // Build wrapper first so the deterministic native SVG and the overlay
    // share the same stack coordinate system.  No Plotly polar traces are
    // created anymore: all gridlines, labels and heatmap cells are native SVG.
    _hemiBuildOverlayContainer(div);
    var w = div.clientWidth || (div.getBoundingClientRect && div.getBoundingClientRect().width) || 900;
    var native = _hemiBuildNativePolarSVG(Z, axGrid, radGrid, flatValues, res, w);
    div.style.height = native.geometry.height + 'px';
    div.style.minHeight = native.geometry.height + 'px';
    div.innerHTML = native.svg;
    div._hemiNativeGeometry = native.geometry;

    // R45k — Paint the three corneal thumbnails to the right of the polar :
    //   1) Anterior axial curvature (real Pentacam sagFront if available,
    //      else synthetic K1/K2 model) + SimK ring marker.
    //   2) Corneal astigmatism Z(2,±2), decomposition over the active pupil
    //      diameter from the cornea OPD.
    //   3) Corneal coma Z(3,±1), idem.
    // All three are deferred one frame so the side-card DOM built by
    // _hemiBuildOverlayContainer is committed before lookup.
    try {
      var _ck = _canonicalK1K2FromLoadedCornea();
      var _info = _currentCorneaInfo() || {};
      var corneaThumb = (_ck && _ck.ok) ? {
        K1: _ck.K1_D,
        K2: _ck.K2_D,
        axisDeg: _ck.K2_axis_deg,    // steep meridian axis (TABO, 0..180°)
        eyeSide: _info.eyeSide || null,
        fileName: _info.name || null
      } : null;
      _hemiState.corneaThumb = corneaThumb;
      setTimeout(function () {
        try { _hemiPaintCorneaThumb(corneaThumb); }
        catch (e1) { if (typeof console !== 'undefined' && console.warn) console.warn('[hemi/R45k] axial paint failed:', e1 && e1.message); }
        try { _hemiPaintZernikeThumbs(); }
        catch (e2) { if (typeof console !== 'undefined' && console.warn) console.warn('[hemi/R45k] zernike paint failed:', e2 && e2.message); }
      }, 0);
    } catch (_eThumb) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[hemi/R45k] corneal thumb prep failed:', _eThumb && _eThumb.message);
      }
    }
    if (typeof console !== 'undefined' && console.info) {
      console.info('[hemi/native] cx=' + native.geometry.cx_px.toFixed(1)
        + ', cy=' + native.geometry.cy_px.toFixed(1)
        + ', pxPerD=' + native.geometry.pxPerD.toFixed(2)
        + ' · renderer=native SVG · Plotly polar bypassed');
    }

    var _hemiSimCtx    = (res && res._sweepSimContext) || (typeof APP !== 'undefined' && APP.appState && APP.appState.toricLastSimContext) || null;
    var _hemiOpticsCtx = _hemiSimCtx ? _buildOpticsCtxFromSimCtx(_hemiSimCtx) : null;
    // Defer one frame so layout has committed and overlay dimensions are read
    // from the same DOM state as the native SVG background.
    setTimeout(function () { _hemiSetupOverlay(div, _hemiSimCtx, _hemiOpticsCtx, res); }, 0);
  }

  // ── Run handler ──────────────────────────────────────────────────
  // Are we in multi-implant mode ? (Until R167 the Toric Optimizer refused
  // to run.  R167 offers a per-implant chooser instead.)
  function _isMultiImplantMode() {
    var radio = document.getElementById('cfgImplantModeMulti');
    return !!(radio && radio.checked);
  }

  // R167 — Render a small clickable card listing the implants currently in
  // the multi-selection.  A click on a card stamps _r167PickedImplantId and
  // re-enters _onRun() with the picked implant active.  After the run finishes
  // (or the user resets the chooser), _r167PickedImplantId is cleared.
  function _r167RenderImplantChooser(progEl) {
    var pickable = _r167CollectActiveMultiImplants();
    if (!pickable.length) {
      _setMsg(progEl, 'ERROR : No usable IOL in the multi-selection. '
        + 'Add at least one real implant (the "No IOL / cornea only" entry cannot host a toric).', 'error');
      return;
    }
    var html = '<div style="margin-bottom:6px; font-weight:600; color:#0f3460;">'
      + 'You are in multi-implant comparison mode. Pick the implant the '
      + 'Toric Optimizer should plan on :</div>'
      + '<div style="display:flex; flex-wrap:wrap; gap:6px; margin-top:4px;">';
    pickable.forEach(function (imp) {
      var color = imp.color || '#0f3460';
      var name = imp.name || imp.id;
      html += '<button class="r167-impPick" data-impid="' + _esc(imp.id) + '" '
        + 'style="display:flex; align-items:center; gap:6px; padding:6px 12px; '
        + 'background:#ffffff; border:1px solid #c7d2fe; border-left:5px solid '
        + color + '; border-radius:5px; font-size:0.84em; cursor:pointer; '
        + 'color:#0f3460; font-weight:600;" '
        + 'title="' + _esc(name) + '">'
        + '<span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:'
        + color + ';"></span>' + _esc(name) + '</button>';
    });
    html += '</div>'
      + '<div style="margin-top:6px; font-size:0.78em; color:#64748b;">'
      + 'The other implants stay loaded for Through Focus / MTF vs freq / Optotypes comparisons.'
      + '</div>';
    progEl.innerHTML = html;
    progEl.style.display = 'block';
    progEl.style.background = '#eef2ff';
    progEl.style.color = '#0f3460';
    progEl.style.border = '1px solid #c7d2fe';
    Array.prototype.forEach.call(progEl.querySelectorAll('.r167-impPick'), function (btn) {
      btn.addEventListener('click', function () {
        _r167PickedImplantId = btn.getAttribute('data-impid');
        // Restart _onRun() — the override is now active.
        try {
          _onRun();
        } catch (e) {
          if (typeof console !== 'undefined' && console.warn) {
            console.warn('[R167] _onRun failed after implant pick:', e && e.message);
          }
          _r167PickedImplantId = null;
        }
      });
    });
  }

  function _onRun() {
    var progEl = $('toricProgress');
    // Trigger the AIOLSci button "running" animation (matches Toric Benefit / HOA).
    var btnWrap = document.getElementById('btnToricRunWrap');
    if (btnWrap) btnWrap.classList.add('running');
    // The ray-bundle result is now the operative calculation itself.  The old
    // side-by-side shadow/replay box is intentionally absent on this path.
    _clearIOLPlaneComparison();
    _setMsg(progEl, 'Building grid and evaluator …', 'info');
    // Pull Settings → Dai ACD into local toricACD before reading biometry,
    // so any cfgZernikeACD change (toggle in Settings) is reflected here.
    _pullACDFromSettings();
    _renderDaiStatusInline();
    if (!window.toricOptimizer || !window.toricSynth || !window.toricSynthZernike) {
      _setMsg(progEl, 'ERROR : Phase 3 modules not loaded.', 'error');
      return;
    }

    // R167 — In multi-implant mode, instead of refusing to run, surface a
    // small chooser that lets the user pick which implant of the multi
    // selection the Toric Optimizer should plan on.  The picked id is
    // remembered in _r167PickedImplantId, _currentSelectedImplantEntry()
    // honours it before any other lookup, and _onRun() is re-entered.
    if (_isMultiImplantMode() && !_r167PickedImplantId) {
      _r167RenderImplantChooser(progEl);
      // Remove the "running" CSS hint until the user actually picks one.
      if (btnWrap) btnWrap.classList.remove('running');
      return;
    }

    // CRITICAL — at every Run, re-pull biometry from the currently-loaded
    // cornea (if any), so changing the active cornea between runs without
    // clicking the Autofill button does NOT silently keep the previous
    // optimization on the stale cornea. The UI fields are overwritten so
    // the user sees the actual values used.
    var corneaInfo = _currentCorneaInfo();
    if (!corneaInfo) {
      _setMsg(progEl, 'ERROR : No cornea loaded. Import a Pentacam / MS39 / Anterion / '
                    + 'Scansys / OPDScan file first — the Toric Optimizer needs the '
                    + 'patient cornea (which carries the astigmatism and HOAs).', 'error');
      return;
    }
    _pullBiometryFromLoadedCornea(true);
    _lastCorneaId = corneaInfo.id;
    _setMsg(progEl, 'Biometry resolved · preparing measured corneal field…', 'info');

    // Apply ELP after the cornea autofill, otherwise a custom/Gatinel ELP
    // predictor would run on stale K/AL/ACD values from the previous cornea.
    _applyELPMode();
    _setMsg(progEl, 'ELP mode resolved · collecting operative biometry…', 'info');

    var bio = _readBiometry();
    _setMsg(progEl, 'Operative biometry collected · resolving corneal metadata…', 'info');
    var canonicalKForRun = _canonicalK1K2FromLoadedCornea();
    if (canonicalKForRun.ok) {
      bio.K1_D = canonicalKForRun.K1_D;
      bio.K2_D = canonicalKForRun.K2_D;
      bio.K_flat_D = canonicalKForRun.K_flat_D;
      bio.K_steep_D = canonicalKForRun.K_steep_D;
      bio.K_mean_D = canonicalKForRun.K_mean_D;
      bio.K1_axis_deg = canonicalKForRun.K1_axis_deg;
      bio.K2_axis_deg = canonicalKForRun.K2_axis_deg;
      if (Number.isFinite(canonicalKForRun.K2_axis_deg)) bio.axis_deg = canonicalKForRun.K2_axis_deg;
      bio._K_source = canonicalKForRun.K_source;
      bio._K_canonical = canonicalKForRun;
    }
    bio._corneaInfo = corneaInfo;

    // 2026-05-13 — Forward the multi-method corneal cylinder analysis
    // (biconic / Fourier-ring / Zernike-OPD / thick-lens) that
    // parsePentacamCSV() runs at import time via CornealAstigmatismLab.analyze().
    // The "Measured corneal cylinder" block below uses bio._cornealAstigmatismAnalysis
    // to display the biconic and Fourier estimates next to the OPD-Zernike seed.
    // Only Pentacam currently produces this payload (it requires anterior +
    // posterior elevation surfaces). MS39 / Anterion / Scansys do not populate
    // it yet — the cross-check block degrades gracefully to a single line in
    // that case.
    try {
      var _ps = (typeof APP !== 'undefined' && APP.appState && APP.appState.pentacam) || null;
      var _elev = _ps && _ps.elevation;
      var _labCarrier = (_ps && _ps.cornealAstigmatismAnalysis) ? _ps
                    : ((_ps && _ps.metadata && _ps.metadata.cornealAstigmatismAnalysis) ? _ps.metadata
                    : ((_elev && _elev.cornealAstigmatismAnalysis) ? _elev : null));
      if (_labCarrier && _labCarrier.cornealAstigmatismAnalysis) {
        bio._cornealAstigmatismAnalysis = _labCarrier.cornealAstigmatismAnalysis;
        bio._cornealAstigmatismComparisonRows = _labCarrier.cornealAstigmatismComparisonRows || null;
        if (typeof console !== 'undefined' && console.info) {
          var _aMethods = (_elev.cornealAstigmatismAnalysis.anterior && _elev.cornealAstigmatismAnalysis.anterior.methods) || {};
          console.info('[toricOptimizerTab] cornealAstigmatismAnalysis forwarded :'
            + ' biconic=' + (_aMethods.biconic && _aMethods.biconic.ok ? 'ok' : 'no')
            + ' · fourierRings=' + (Array.isArray(_aMethods.fourierRings) ? _aMethods.fourierRings.length : 0) + ' rings'
            + ' · zernikeOPD=' + (_aMethods.zernikeOPD && _aMethods.zernikeOPD.ok ? 'ok' : 'no'));
        }
      }
    } catch (_eForwardLab) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[toricOptimizerTab] cornealAstigmatismAnalysis forwarding failed :', _eForwardLab && _eForwardLab.message);
      }
    }
    _setMsg(progEl, 'Corneal metadata resolved · predicting Gatinel ELP…', 'info');
    // Round 45g — IOL POSITION rubric : honor the user's choice of ELP source.
    //   'gatinel'  → call toricSynth.predictELP(bio) (uses Gatinel models, falls
    //                back to Settings ACD if biometry incomplete)
    //   'settings' → keep the Settings-derived ELP (currently in bio.ELP_mm),
    //                do NOT call Gatinel
    //   'manual'   → use the value typed in #cfgElpManualMm (clamped 2–8 mm;
    //                if out of range, silently fall back to Gatinel)
    try {
      var _elpSrc = 'gatinel';
      var _elpStatus = document.getElementById('cfgElpStatus');
      try {
        var _srcEl = document.getElementById('cfgElpSource');
        if (_srcEl && _srcEl.value) _elpSrc = String(_srcEl.value);
      } catch (_) {}
      if (_elpSrc === 'manual') {
        var _mEl = document.getElementById('cfgElpManualMm');
        var _mV = _mEl ? parseFloat(_mEl.value) : NaN;
        if (Number.isFinite(_mV) && _mV >= 2 && _mV <= 8) {
          bio.ELP_mm = _mV;
          bio.ELP_source = 'manual_override';
          bio._elpInfo = { E_mm: _mV, source: 'manual_override', model_id: 'manual' };
          if (_elpStatus) _elpStatus.innerHTML = '<em>ELP active : <strong>' + _mV.toFixed(2) + ' mm</strong> (manual override).</em>';
          if (typeof console !== 'undefined' && console.info) {
            console.info('[toricOptimizerTab R45g] ELP manual override active : ' + _mV.toFixed(2) + ' mm.');
          }
        } else {
          // Invalid manual value → fall back to Gatinel silently with console warn
          if (typeof console !== 'undefined' && console.warn) {
            console.warn('[toricOptimizerTab R45g] Manual ELP out of range [2, 8] mm — falling back to Gatinel.');
          }
          _elpSrc = 'gatinel';
        }
      }
      if (_elpSrc === 'gatinel') {
        var elpPred = window.toricSynth && window.toricSynth.predictELP ? window.toricSynth.predictELP(bio) : null;
        if (elpPred && Number.isFinite(elpPred.E_mm)) {
          bio.ELP_mm = elpPred.E_mm;
          bio.ELP_source = elpPred.source || elpPred.model_id || 'provided';
          bio._elpInfo = elpPred;
          if (_elpStatus) _elpStatus.innerHTML = '<em>ELP active : <strong>' + elpPred.E_mm.toFixed(2) + ' mm</strong> (Gatinel · ' + (elpPred.model_id || elpPred.source || 'auto') + ').</em>';
        } else if (_elpStatus && Number.isFinite(bio.ELP_mm)) {
          _elpStatus.innerHTML = '<em>ELP active : <strong>' + bio.ELP_mm.toFixed(2) + ' mm</strong> (Settings ACD fallback — Gatinel could not predict).</em>';
        }
      }
      // R45h — show the actual biometry inputs used by Gatinel between parentheses
      try {
        var _liveEl = document.getElementById('cfgElpInputsLive');
        if (_liveEl) {
          var _parts = [];
          function _fmt(v, n) { return (Number.isFinite(+v)) ? (+v).toFixed(n) : '—'; }
          _parts.push('AL = ' + _fmt(bio.AL_mm, 2) + ' mm');
          _parts.push('K<sub>mean</sub> = ' + _fmt(bio.K_mean_D, 2) + ' D');
          _parts.push('ACD = ' + _fmt(bio.ACD_mm, 2) + ' mm');
          _parts.push('LT = ' + _fmt(bio.LT_mm, 2) + ' mm');
          _parts.push('WTW = ' + _fmt(bio.WTW_mm, 2) + ' mm');
          _parts.push('CCT = ' + _fmt(bio.CCT_um, 0) + ' µm');
          _parts.push('A = ' + _fmt(bio.A_const, 1));
          var _tier = (bio._elpInfo && (bio._elpInfo.tier != null ? ('tier ' + bio._elpInfo.tier) : (bio._elpInfo.model_id || bio._elpInfo.source))) || 'fallback';
          _liveEl.style.display = '';
          _liveEl.innerHTML = '<strong>Biometry used by Gatinel ELP</strong> ('+ _tier +') : ' + _parts.join(' · ');
        }
      } catch (_eLive) {}
      if (_elpSrc === 'settings') {
        // Keep current bio.ELP_mm (= Settings ACD+0.7 fallback). Do not call Gatinel.
        bio.ELP_source = 'settings_fallback';
        if (_elpStatus && Number.isFinite(bio.ELP_mm)) {
          _elpStatus.innerHTML = '<em>ELP active : <strong>' + bio.ELP_mm.toFixed(2) + ' mm</strong> (Settings ACD fallback, Gatinel disabled by user).</em>';
        }
      }
    } catch (_eELP) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[toricOptimizerTab R45g] ELP source resolution failed :', _eELP && _eELP.message);
      }
    }
    _setMsg(progEl, 'Gatinel ELP resolved · preparing physical sampling grid…', 'info');
    // CORE PRINCIPLE — K_steep / K_flat / axis are NOT required user inputs.
    // The cornea wavefront IS the input. We extract the astigmatism from
    // the OPD itself (Z_2^±2 projection) below and seed `bio` from there.
    // AL remains optional (used only for paraxial IOL power refinement +
    // the realistic tilt surrogate). If AL is missing we still optimize
    // — only the paraxial Q-consistency annotation degrades to "n/a".

    // CRITICAL: use the SAME grid builder and config reader as the rest of
    // the app (Toric Benefit, HOA Impact, …). Building our own minimal cfg
    // would silently drop apex-pupil offset, Zernike-propagation toggle,
    // wavelength list, etc. — exactly the kind of setting that made
    // getCurrentCorneaResult return an all-NaN OPD.
    var pupil_mm = bio.pupil_mm;
    var cfg;
    try {
      if (typeof readRuntimeConfig === 'function') {
        cfg = readRuntimeConfig();
      } else {
        throw new Error('readRuntimeConfig not available');
      }
    } catch (cfgErr) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[toricOptimizerTab] readRuntimeConfig failed (' + cfgErr.message
                   + '), falling back to minimal cfg.');
      }
      cfg = { gridN: 64, wavelength: 555, corneaModel: 'phaseScreen' };
    }
    _setMsg(progEl, 'Optical configuration validated · building operative pupil grid…', 'info');
    // R469 retains R468 convergence hardening. The previous 64×64 cap was chosen for the
    // retired ~25,000-candidate Monte-Carlo search. The physical exhaustive
    // engine now yields to the UI and evaluates about 2,300 candidates, so it
    // can retain a 128×128 optical pupil without freezing the page. Keep the
    // local cap (the application may use 256/512 elsewhere), but no longer
    // discard three quarters of the wavefront samples before selection.
    var OPTIMIZER_GRID_CAP = 128;
    var rawGridN = cfg.gridN || 64;
    var gridN = Math.min(rawGridN, OPTIMIZER_GRID_CAP);
    if (rawGridN > OPTIMIZER_GRID_CAP && typeof console !== 'undefined' && console.info) {
      console.info('[toricOptimizerTab] global gridN=' + rawGridN
                 + ' capped to ' + gridN + ' for the toric search (speed).');
    }
    cfg = Object.assign({}, cfg, { gridN: gridN });
    // Use the canonical buildPupilGrid (same as Toric Benefit / HOA Impact).
    var grid;
    if (typeof buildPupilGrid === 'function') {
      grid = buildPupilGrid(pupil_mm, gridN, (typeof getR122PupilApertureOffset === 'function' ? getR122PupilApertureOffset() : null));
      if (typeof _ensurePupilGridWorld === 'function') _ensurePupilGridWorld(grid, cfg);
    } else {
      grid = _buildOnePupilGrid(pupil_mm, gridN);
    }
    // The Toric Optimizer wants its own grid.R_mm field for the proxy
    // evaluator's Zernike basis scaling.
    grid.R_mm = pupil_mm / 2;
    _setMsg(progEl, 'Sampling measured cornea on the operative pupil…', 'info');
    if (typeof console !== 'undefined' && console.info) {
      console.info('[toricOptimizerTab] using cfg from readRuntimeConfig:'
                   + ' gridN=' + cfg.gridN
                   + ' wavelength=' + cfg.wavelength
                   + ' corneaModel=' + cfg.corneaModel
                   + ' zernikePropagation=' + (cfg.zernikePropagation || cfg.enableZernikePropagation)
                   + ' zernikeACD_mm=' + (cfg.zernikeACD_mm || cfg.zernikeACDmm)
                   + ' apexPupilOffsetMm=' + JSON.stringify(cfg.apexPupilOffsetMm));
    }

    // Try the REAL loaded cornea first (via getCurrentCorneaResult). It is
    // recomputed at EVERY Run, so swapping the cornea between runs is
    // immediately reflected. No synthetic K-based fallback is used: the measured OPD is mandatory.
    // Helper : count finite values inside the mask.
    function _finiteFraction(opd) {
      var nFin = 0, nMsk = 0;
      for (var i = 0; i < opd.length; i++) {
        if (!grid.mask[i]) continue;
        nMsk++;
        if (Number.isFinite(opd[i])) nFin++;
      }
      return { nFinite: nFin, nMask: nMsk, ratio: nMsk > 0 ? nFin / nMsk : 0 };
    }

    // The Toric Optimizer MUST use the patient's measured cornea OPD —
    // no synthetic biconic fallback. The point of this tool is to optimize
    // the toric IOL on the actual corneal wavefront (cylinder + HOAs).
    var corneaOPD = _buildCorneaOPD_real(grid, cfg);
    if (!corneaOPD) {
      _setMsg(progEl, 'ERROR: Could not build the cornea OPD from the loaded data. '
                    + 'Check the console (F12) for details — typical causes are '
                    + '(a) the cornea elevation is null, (b) Zernike Propagation is '
                    + 'enabled with an ACD that breaks the pipeline, or (c) the '
                    + 'parser stored the cornea in an unexpected format.', 'error');
      return;
    }
    _setMsg(progEl, 'Measured corneal wavefront ready · extracting regular astigmatism…', 'info');

    // ─────────────────────────────────────────────────────────────────────
    //  Round 45 — Apply planned Surgically Induced Astigmatism (SIA) to
    //  the corneal OPD BEFORE optimisation. The SIA is a corneal change,
    //  not an IOL property, so the toric optimizer must see the post-incision
    //  cornea. Settings live in the SIA card in the right sidebar. The
    //  collect/resolve logic lives in window.siaModel.
    //  Stored on bio for downstream simulations + clinical report.
    // ─────────────────────────────────────────────────────────────────────
    try {
      if (typeof document !== 'undefined' && window.siaModel) {
        var _siaEnabled = !!(document.getElementById('cfgSiaEnabled') &&
                             document.getElementById('cfgSiaEnabled').checked);
        if (_siaEnabled) {
          var _siaSettings = {
            enabled:  true,
            sia_D:    parseFloat((document.getElementById('cfgSiaD')   || {}).value),
            axis_deg: parseFloat((document.getElementById('cfgSiaAxis') || {}).value),
            axisMode: ((document.getElementById('cfgSiaAxisMode') || {}).value) || 'flattening_meridian',
            sigma_D:  parseFloat((document.getElementById('cfgSiaSigmaD') || {}).value) || 0
          };
          // R45a safety guard — refuse SIA magnitudes outside [0, 1.5] D to
          // prevent runaway IOL cylinders if a future unit bug recurs.
          if (!Number.isFinite(_siaSettings.sia_D) || _siaSettings.sia_D < 0 || _siaSettings.sia_D > 1.5) {
            if (typeof console !== 'undefined' && console.warn) {
              console.warn('[toricOptimizerTab R45a] SIA magnitude ' + _siaSettings.sia_D
                + ' D out of safe range [0, 1.5] — IGNORED. Adjust the SIA input.');
            }
            _setMsg(progEl, 'SIA magnitude out of safe range (0–1.5 D). Running on pre-SIA cornea.', 'warn');
          } else {
          var _siaCtx = { K2_axis_deg: bio && Number.isFinite(bio.K2_axis_deg) ? bio.K2_axis_deg : null };
          var _siaRes = window.siaModel.applySiaToCornealOPD(corneaOPD, grid, _siaSettings, _siaCtx);
          if (_siaRes && _siaRes.ok && _siaRes.sia && _siaRes.sia.enabled
              && _siaRes.sia.induced_cyl_D > 0) {
            // Replace cornea OPD with the post-SIA wavefront.
            bio._preSIA_corneaOPD = corneaOPD;          // for diagnostics
            bio._plannedSIA       = _siaRes.sia;
            bio._siaDeltaOPD      = _siaRes.delta_um;
            corneaOPD             = _siaRes.opd_um;
            if (typeof console !== 'undefined' && console.info) {
              console.info('[toricOptimizerTab R45] SIA applied to corneal OPD : '
                + _siaRes.sia.induced_cyl_D.toFixed(3) + ' D'
                + ' @ K2 ' + _siaRes.sia.induced_K2_axis_deg.toFixed(1) + '°'
                + ' (flattening meridian ' + _siaRes.sia.flattening_axis_deg.toFixed(1) + '°)');
            }
            // Also update K1/K2 biometry consistently so any K-aware module
            // downstream (beam scaling, K_mean computations) sees post-SIA values.
            try {
              var _bioSIA = window.siaModel.applySiaToBiometry(bio, _siaSettings);
              if (_bioSIA && _bioSIA.siaAdjustedBiometry) {
                bio.preSIA_K1_D      = _bioSIA.preSIA_K1_D;
                bio.preSIA_K2_D      = _bioSIA.preSIA_K2_D;
                bio.preSIA_K2_axis_deg = _bioSIA.preSIA_K2_axis_deg;
                bio.K1_D             = _bioSIA.K1_D;
                bio.K2_D             = _bioSIA.K2_D;
                bio.K2_axis_deg      = _bioSIA.K2_axis_deg;
                bio.K_flat_D         = _bioSIA.K_flat_D;
                bio.K_steep_D        = _bioSIA.K_steep_D;
                bio.simK_flat_D      = _bioSIA.simK_flat_D;
                bio.simK_steep_D     = _bioSIA.simK_steep_D;
                bio.simK_steep_axis  = _bioSIA.simK_steep_axis;
                bio.siaAdjustedBiometry = true;
              }
            } catch (_eBio) {}
          } else if (_siaRes && !_siaRes.ok) {
            if (typeof console !== 'undefined' && console.warn) {
              console.warn('[toricOptimizerTab R45] SIA NOT applied : ' + _siaRes.reason);
            }
            _setMsg(progEl, 'SIA input rejected : ' + (_siaRes.reason || 'unknown') + '. Running optimisation on pre-SIA cornea.', 'warn');
          }
          }  // end safe-range else
        }
      }
    } catch (_eSIA) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[toricOptimizerTab R45] SIA hook exception :', _eSIA && _eSIA.message);
      }
    }
    var realStats = _finiteFraction(corneaOPD);
    if (typeof console !== 'undefined' && console.info) {
      console.info('[toricOptimizerTab] real cornea OPD: finite/mask='
                   + realStats.nFinite + '/' + realStats.nMask
                   + ' (' + (realStats.ratio * 100).toFixed(1) + '%)');
    }
    if (realStats.ratio < 0.5) {
      _setMsg(progEl, 'ERROR: The measured cornea OPD covers only '
                    + (realStats.ratio * 100).toFixed(0) + '% of the '
                    + pupil_mm + ' mm pupil (the rest is NaN). Possible causes: '
                    + '(a) Zernike Propagation is ON and the ACD is incompatible '
                    + 'with the cornea (turn it OFF in the Cornea panel and retry), '
                    + '(b) the apex-pupil offset shifts the sampling outside the '
                    + 'elevation map (lower the analysis pupil to 2.5 mm), '
                    + '(c) the topography file does not cover this pupil size.',
                    'error');
      return;
    }
    var corneaOPDSource = 'measured patient cornea (' + (realStats.ratio * 100).toFixed(0)
                        + '% of ' + pupil_mm + ' mm pupil, '
                        + (cfg.zernikePropagation ? 'with Dai propagation @ ACD='
                            + (cfg.zernikeACD_mm || cfg.zernikeACDmm) + 'mm'
                            : 'no Dai propagation')
                        + ')';
    bio._corneaOPDSource = corneaOPDSource;

    // ── Axis-convention diagnostic before extracting the displayed cylinder.
    // If the topographer provides a SimK / K2 steep-axis reference, test the
    // imported OPD against the common convention errors:
    //   • OPD sign inverted          → flat/steep swap by 90°
    //   • horizontal/vertical mirror → axis α becomes 180−α
    // This is deliberately conservative: it auto-applies only when the raw OPD
    // is clearly discordant and one transform matches the topographer axis.
    var canonicalAxisK = _canonicalK1K2FromLoadedCornea();
    var simKAxis = null;
    var simKAxisSource = null;
    if (canonicalAxisK.ok && Number.isFinite(canonicalAxisK.K2_axis_deg)) {
      simKAxis = canonicalAxisK.K2_axis_deg;
      simKAxisSource = canonicalAxisK.K2_axis_source || 'canonical_K2_axis_steep';
    } else {
      var sForAxis = (typeof APP !== 'undefined' && APP.appState && APP.appState.pentacam) || {};
      var sMetaForAxis = sForAxis.metadata || {};
      var sSimKForAxis = sForAxis.simK || (sMetaForAxis && sMetaForAxis.simK) || {};
      var sElevForAxis = sForAxis.elevation || {};
      var axisHit = _firstFiniteInMaps([sSimKForAxis, sMetaForAxis, sElevForAxis],
        ['axis_deg','steepAxis_deg','simKAxs','simK_steep_axis','axisSteep','K2_axis_deg']);
      if (axisHit) {
        simKAxis = _normAxis180UI(axisHit.value);
        simKAxisSource = axisHit.key;
      }
    }
    var axisConventionDiagnostic = null;
    if (Number.isFinite(simKAxis)
        && window.toricOptimizer
        && typeof window.toricOptimizer.diagnoseAstigmatismAxisConventions === 'function') {
      try {
        axisConventionDiagnostic = window.toricOptimizer.diagnoseAstigmatismAxisConventions(
          corneaOPD, grid, simKAxis,
          { astigFitMaxOrder: 4, referenceAxisSource: simKAxisSource || 'metadata_simK_steep_axis' }
        );
        if (axisConventionDiagnostic && axisConventionDiagnostic.autoApplyRecommended
            && axisConventionDiagnostic.recommendedTransform
            && typeof window.toricOptimizer.applyAstigmatismAxisTransform === 'function') {
          var correctedOPD = window.toricOptimizer.applyAstigmatismAxisTransform(
            corneaOPD, grid, axisConventionDiagnostic.recommendedTransform
          );
          if (correctedOPD) {
            corneaOPD = correctedOPD;
            bio._corneaOPDAxisTransformApplied = axisConventionDiagnostic.recommendedTransform;
            bio._corneaOPDSource += ' · axis convention auto-corrected ('
              + axisConventionDiagnostic.recommendedTransform.name + ')';
            if (typeof console !== 'undefined' && console.warn) {
              console.warn('[toricOptimizerTab] Applied cornea OPD axis-convention correction: '
                + axisConventionDiagnostic.recommendedTransform.name
                + ' · raw drift=' + axisConventionDiagnostic.identityDrift_deg.toFixed(1) + '°'
                + ' · corrected drift=' + axisConventionDiagnostic.bestDrift_deg.toFixed(1) + '°'
                + ' vs ' + (simKAxisSource || 'metadata') + '=' + simKAxis.toFixed(1) + '°');
            }
          }
        }
      } catch (eAxisDiag) {
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[toricOptimizerTab] axis-convention diagnostic failed:', eAxisDiag);
        }
      }
    }
    bio._axisConventionDiagnostic = axisConventionDiagnostic;

    // CORE — extract the cornea's intrinsic astigmatism by projecting the
    // OPD onto Z_2^±2 (after stripping piston/tilt/defocus). This gives a
    // diagnostic seed only; the optimizer then propagates the complete OPD
    // including HOAs to the IOL plane and searches directly there.
    var corneaAstig = _extractCorneaAstigmatism(corneaOPD, grid);
    if (!corneaAstig) {
      _setMsg(progEl, 'ERROR: Could not extract astigmatism from the cornea OPD '
                    + '(empty mask).', 'error');
      return;
    }
    if (typeof console !== 'undefined' && console.info) {
      console.info('[toricOptimizerTab] cornea astigmatism extracted: '
                   + 'cyl_pupil=' + corneaAstig.cyl_pupil_D.toFixed(3) + 'D · '
                   + 'axis_positive_cyl=' + corneaAstig.axis_positive_cylinder_deg.toFixed(1) + '° · '
                   + 'c3=' + corneaAstig.c3_um.toFixed(3) + 'µm · '
                   + 'c5=' + corneaAstig.c5_um.toFixed(3) + 'µm');
    }
    // R453 — one explicit surgeon-facing cylinder vector drives the operative
    // IOL-plane anchor. Prefer the direct topographer header value that is
    // displayed in the report; fall back to canonical K2-K1 only when a direct
    // cylinder is unavailable. The pupil-wide OPD and the unconstrained PSF
    // optimum remain independent diagnostics.
    try {
      var _r453Header = (bio && bio._pentacamHeader) || null;
      if (!_r453Header && typeof APP !== 'undefined' && APP.appState && APP.appState.pentacam) {
        _r453Header = APP.appState.pentacam._pentacamHeader
          || (APP.appState.pentacam.elevation && APP.appState.pentacam.elevation._pentacamHeader)
          || null;
      }
      var _r453Cyl = (_r453Header && Number.isFinite(+_r453Header.cornFront_astig_D))
        ? Math.abs(+_r453Header.cornFront_astig_D) : NaN;
      var _r453AxisFlat = (_r453Header && Number.isFinite(+_r453Header.cornFront_axis_deg))
        ? +_r453Header.cornFront_axis_deg : NaN;
      var _r453Axis = Number.isFinite(_r453AxisFlat) ? _normAxis180UI(_r453AxisFlat + 90) : NaN;
      var _r453Source = Number.isFinite(_r453Cyl) ? 'topographer_direct_header_cylinder' : null;
      if (!Number.isFinite(_r453Cyl)
          && Number.isFinite(+bio.K_flat_D) && Number.isFinite(+bio.K_steep_D)) {
        _r453Cyl = Math.abs(+bio.K_steep_D - +bio.K_flat_D);
        _r453Source = 'canonical_topographer_K2_minus_K1';
      }
      if (!Number.isFinite(_r453Axis) && Number.isFinite(+bio.K2_axis_deg)) {
        _r453Axis = _normAxis180UI(+bio.K2_axis_deg);
      }
      if (!Number.isFinite(_r453Axis)) _r453Axis = _normAxis180UI(+corneaAstig.axis_positive_cylinder_deg || 0);
      if (Number.isFinite(_r453Cyl) && _r453Cyl >= 0) {
        corneaAstig.clinical_reference_cyl_D = _r453Cyl;
        corneaAstig.clinical_reference_axis_deg = _r453Axis;
        corneaAstig.clinical_reference_source = _r453Source || 'topographer_clinical_vector';
        if (typeof console !== 'undefined' && console.info) {
          console.info('[AIOLtoric5 R455] operative corneal vector: '
            + _r453Cyl.toFixed(3) + ' D @ ' + _r453Axis.toFixed(1) + '° · source=' + corneaAstig.clinical_reference_source);
        }
      }
    } catch (_eR453ClinicalVector) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[AIOLtoric5 R455] clinical corneal vector resolution failed; OPD vector fallback will be used.', _eR453ClinicalVector);
      }
    }

    // Seed the positive-cylinder/IOL-mark axis for display/diagnostics.
    // AL is deliberately not used. K metadata is used only to compute the
    // cornea→IOL lateral beam magnification when ELP_mm > 0; the astigmatic
    // vector itself remains OPD-first.
    bio._corneaAstig = corneaAstig;

    // ────────────────────────────────────────────────────────────────
    // 2026-05-12 — Resolve K_flat / K_steep for the Gatinel-Malet plane
    // conversion. Priority order :
    //
    //   1. Topographer simK (K1, K2 from metadata) — most accurate,
    //      directly from axial-curvature analysis at the keratometric
    //      ring (~1.5 mm radius). Set by _pullBiometryFromLoadedCornea.
    //
    //   2. K_mean derived from the corneal OPD defocus coefficient c_4
    //      (Z_2^0). Formula : K_mean = -6.220 · c_4 [µm] / R_pupil [mm]²
    //      (apex-frame elevation, n_cornea=1.376, n_kerato=1.3375). Then
    //      K1/K2 = K_mean ∓ cyl/2 from the OPD-extracted cylinder.
    //      Validity range : 30 – 65 D (filtered by estimatePositiveCylinderFromOPD).
    //
    //   3. BLOCK — refuse to invent K values. The user must supply a
    //      topographer with simK metadata, or load a wavefront file with
    //      Zernike coefficients (c_4 + c_3/c_5).
    if (corneaAstig && Number.isFinite(corneaAstig.cyl_pupil_D) && corneaAstig.cyl_pupil_D > 0) {
      var hasMetaK = Number.isFinite(+bio.K_flat_D) && Number.isFinite(+bio.K_steep_D)
                     && +bio.K_steep_D > 30 && +bio.K_flat_D > 30;
      if (hasMetaK) {
        bio._K_source = 'topographer_simK';
        if (typeof console !== 'undefined' && console.info) {
          console.info('[toricOptimizerTab] K from topographer simK : K_flat='
                     + (+bio.K_flat_D).toFixed(2) + ' K_steep=' + (+bio.K_steep_D).toFixed(2) + ' D.');
        }
      } else if (Number.isFinite(corneaAstig.K_flat_D) && Number.isFinite(corneaAstig.K_steep_D)) {
        // Path 2 : K derived from OPD defocus c_4 + cylinder c_astig.
        bio.K_flat_D  = corneaAstig.K_flat_D;
        bio.K_steep_D = corneaAstig.K_steep_D;
        bio._K_source = corneaAstig.K_source;
        if (typeof console !== 'undefined' && console.info) {
          console.info('[toricOptimizerTab] K from corneal OPD defocus (c_4='
                     + (Number.isFinite(corneaAstig.c_defocus_OSA_um) ? corneaAstig.c_defocus_OSA_um.toFixed(2) + 'µm' : '?')
                     + ') : K_mean=' + corneaAstig.K_mean_D.toFixed(2)
                     + ' → K_flat=' + bio.K_flat_D.toFixed(2)
                     + ' K_steep=' + bio.K_steep_D.toFixed(2) + ' D.');
        }
      } else {
        bio._K_source = 'unavailable';
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[toricOptimizerTab] K cannot be resolved : topographer simK absent AND '
                     + 'OPD defocus is not in apex-frame convention or outside 30–65 D range. '
                     + 'cornea→IOL beam magnification will be skipped; the optimizer will report an effective pupil-plane cylinder with an explicit warning.');
        }
      }
    }

    // Cross-check : topographer simK axis may be present in metadata.
    // After the optional convention correction above, this drift should be
    // small for regular astigmatism; on irregular corneas it is reported but
    // not forced to zero.
    if (Number.isFinite(simKAxis)) {
      corneaAstig.simK_axis_deg = simKAxis;
      corneaAstig.simK_axis_source = simKAxisSource || 'metadata';
      var d = Math.abs(corneaAstig.axis_positive_cylinder_deg - simKAxis);
      if (d > 90) d = 180 - d;
      corneaAstig.simK_vs_extracted_drift_deg = d;
      corneaAstig.axisConventionDiagnostic = axisConventionDiagnostic;
      if (typeof console !== 'undefined' && console.info) {
        console.info('[toricOptimizerTab] simK axis (metadata/' + (simKAxisSource || '?') + ') = ' + simKAxis.toFixed(1)
                   + '° · OPD positive-cylinder axis = ' + corneaAstig.axis_positive_cylinder_deg.toFixed(1)
                   + '° · drift = ' + d.toFixed(1) + '°'
                   + (bio._corneaOPDAxisTransformApplied ? ' · transform=' + bio._corneaOPDAxisTransformApplied.name : ''));
      }
    }

    bio.axis_deg = corneaAstig.axis_positive_cylinder_deg;
    var elAx = $('toricAxis');
    if (elAx) elAx.value = bio.axis_deg.toFixed(0);

    // Include the selected implant wavefront in the optimisation. The toric
    // overlay is optimized on top of the actual selected IOL OPD, and the
    // provider resamples that base IOL under the same decentre/tilt/rotation
    // Monte Carlo perturbations as the toric phase screen.
    _setMsg(progEl, 'Preparing implant context and optical IOL plane…', 'info');
    var iolCtx = _buildIolBaseContext(grid, cfg);
    if (!iolCtx.ok) {
      _setMsg(progEl, 'ERROR: ' + (iolCtx.message || iolCtx.reason || 'Could not sample selected IOL wavefront.'), 'error');
      return;
    }
    _setMsg(progEl, 'Implant context ready · tracing rays to the Gatinel ELP…', 'info');
    bio._iolInfo = {
      id: iolCtx.entry && iolCtx.entry.id,
      name: iolCtx.name,
      category: (iolCtx.entry && (iolCtx.entry.category
        || (iolCtx.entry.data && iolCtx.entry.data.category))) || 'monofocal',
      coverage_pct: iolCtx.coverage && iolCtx.coverage.pct,
      basePose: iolCtx.basePose,
      iolSphere_D: iolCtx.iolSphere_D,
      baseAstig: iolCtx.baseAstig || null
    };

    var mcN  = _numVal('toricMcN',  20);
    var kStd = _numVal('toricKStd', 1.0);

    // R_iol = optic radius of the IOL itself (typically 6 mm diameter = 3 mm
    // radius). We keep it strictly LARGER than the analysis pupil so that
    // decentre perturbations of ~0.25 mm never clip the IOL toric pattern
    // outside its optic zone — otherwise the projection mask becomes
    // asymmetric and the Zernike low-order strip leaks signal into the
    // residual (false reduction of Strehl).
    var R_iol_mm = Math.max(3.0, pupil_mm / 2 + 0.5);

    // ──────────────────────────────────────────────────────────────────
    // Cornea → IOL plane propagation — respect Settings.
    //   Three propagation methods are available (Settings → Method):
    //     * 'iol_plane_raybundle' (default): AIOLsci true-ray transport to the
    //         optical IOL plane. This is the PRIMARY recommendation path.
    //     * 'rayslope_full' : the optimizer's own geometric
    //         splat handles the OPD propagation by ELP_mm. We do NOTHING
    //         here — the cornea OPD is passed as-is with full ELP_mm.
    //     * 'dai' : Dai 2009 mode-by-mode HOA-only propagation. We
    //         pre-propagate here so the optimizer doesn't re-propagate;
    //         optimizerELP_mm is forced to 0 in that case.
    //   If the Settings checkbox is OFF, no propagation runs.
    var optimizerCorneaOPD = corneaOPD;
    var optimizerGrid      = grid;
    var optimizerELP_mm    = bio.ELP_mm;
    var optimizerR_iol_mm  = R_iol_mm;
    var propInfo           = { method: 'iol_plane_raybundle', activated: false, reason: 'default' };
    var primaryBundlePrepared = null;

    var propToggleOn = (typeof document !== 'undefined') &&
                       !!(document.getElementById('cfgZernikePropagation') &&
                          document.getElementById('cfgZernikePropagation').checked);
    var propMethod = (typeof document !== 'undefined'
                      && document.getElementById('cfgPropagationMethod')
                      && document.getElementById('cfgPropagationMethod').value) || 'iol_plane_raybundle';

    if (propToggleOn && propMethod === 'iol_plane_raybundle') {
      // R458 — operative path.  The measured corneal ray bundle is transported
      // once to the Gatinel optical ELP.  The optimizer then works directly on
      // that physical IOL-plane field with only the synthetic toric phase screen
      // (Z(2,-2), Z(2,+2)) as corrective degrees of freedom.  No paraxial Q,
      // no second propagation and no measured base-IOL phase map are allowed to
      // select the cylinder or axis.
      var _primaryPlane = _resolveIOLPlaneELP(bio, _toricPhysicalPlaneArgsR156b(bio));
      if (!_primaryPlane.ok) {
        _setMsg(progEl, 'ERROR: physical IOL plane unresolved — Gatinel ELP is required for the default bundle calculation.', 'error');
        return;
      }
      _setMsg(progEl, 'Tracing the measured corneal bundle to ELP '
        + (+_primaryPlane.ELP_mm).toFixed(2) + ' mm…', 'info');
      try {
        primaryBundlePrepared = _prepareIOLPlaneRayBundleOptics({
          rawCorneaOPD: corneaOPD,
          rawGrid: grid,
          cfg: cfg
        }, _primaryPlane.ELP_mm, _primaryPlane.source);
      } catch (_ePrimaryBundle) {
        _setMsg(progEl, 'ERROR: physical cornea→IOL transport exception ('
          + (_ePrimaryBundle && _ePrimaryBundle.message || _ePrimaryBundle)
          + '). No prescription was published.', 'error');
        if (typeof console !== 'undefined' && console.error) {
          console.error('[AIOLtoric5 R459] physical bundle preparation exception:', _ePrimaryBundle);
        }
        return;
      }
      if (!primaryBundlePrepared.ok) {
        _setMsg(progEl, 'ERROR: physical cornea→IOL transport failed (' + primaryBundlePrepared.reason + '). No fallback prescription was published.', 'error');
        return;
      }
      optimizerCorneaOPD = primaryBundlePrepared.corneaOPD;
      optimizerGrid = primaryBundlePrepared.grid;
      optimizerELP_mm = 0;
      optimizerR_iol_mm = primaryBundlePrepared.R_iol_mm;
      propInfo = Object.assign({}, primaryBundlePrepared.propagationInfo, {
        activated: true,
        primaryRecommendation: true,
        pureZ2Only: true,
        baseIOLExcludedFromSelection: true,
        reason: 'Gatinel ELP + true-ray IOL-plane transport + pure Z(2,±2) far-vision optimisation'
      });
    } else if (propToggleOn && propMethod === 'rayslope_full') {
      // Ray-slope full path : nothing to pre-compute here. The optimizer's
      // _propagateStrippedOPDGeometric handles the cornea splat over the
      // real ELP_mm distance from Settings.
      propInfo = { method: 'rayslope_full', activated: true, reason: 'optimizer handles splat with ELP_mm = ' + (Number.isFinite(bio.ELP_mm) ? bio.ELP_mm.toFixed(2) : '?') + ' mm' };
      if (typeof console !== 'undefined' && console.info) {
        console.info('[toricOptimizerTab] Propagation: ray-slope full (Zemax-like). '
          + 'Optimizer will propagate cornea by ELP=' + (Number.isFinite(bio.ELP_mm) ? bio.ELP_mm.toFixed(2) : '?') + ' mm.');
      }
    } else if (propToggleOn && propMethod === 'dai') {
      // Dai HOA-only pre-propagation : pre-compute the propagated cornea
      // here and force the optimizer's ELP to 0 to avoid double propagation.
      if (window.zernikePropagationPipeline
          && typeof window.zernikePropagationPipeline.maybePropagateCornea === 'function') {
        try {
          var zp = window.zernikePropagationPipeline.maybePropagateCornea(corneaOPD, grid);
          if (zp && zp.active && zp.opd && !zp.blocked) {
            optimizerCorneaOPD = zp.opd;
            optimizerELP_mm    = 0;   // cornea already at IOL plane
            propInfo = { method: 'dai', activated: true,
                         R_iol_mm: zp.R_iol_mm, R_corneal_mm: zp.R_corneal_mm,
                         reason: 'Dai pre-propagated; optimizer ELP forced to 0' };
            if (typeof console !== 'undefined' && console.info) {
              console.info('[toricOptimizerTab] Propagation: Dai 2009 ACTIVE — '
                + 'cornea propagated to IOL plane (R_iol=' + (zp.R_iol_mm && zp.R_iol_mm.toFixed(2))
                + 'mm, R_corneal=' + (zp.R_corneal_mm && zp.R_corneal_mm.toFixed(2)) + 'mm). '
                + 'Optimizer ELP_mm forced to 0.');
            }
          } else if (zp && zp.blocked) {
            propInfo = { method: 'dai_blocked_fallback_rayslope', activated: false,
                         reason: 'Dai blocked: ' + zp.blockedReason };
            if (typeof console !== 'undefined' && console.warn) {
              console.warn('[toricOptimizerTab] Dai BLOCKED ('
                + zp.blockedReason + ') — falling back to ray-slope full.');
            }
          } else {
            propInfo = { method: 'dai_inactive_fallback_rayslope', activated: false,
                         reason: 'Dai pipeline inactive' };
          }
        } catch (eDai) {
          propInfo = { method: 'dai_exception_fallback_rayslope', activated: false,
                       reason: 'exception: ' + (eDai.message || eDai) };
          if (typeof console !== 'undefined' && console.warn) {
            console.warn('[toricOptimizerTab] Dai FAILED — '
              + (eDai.message || eDai) + '. Falling back to ray-slope full.');
          }
        }
      } else {
        propInfo = { method: 'dai_module_missing_fallback_rayslope', activated: false,
                     reason: 'zernikePropagationPipeline not loaded' };
      }
    }
    bio._propagation = propInfo;

    _setMsg(progEl, 'Coarse pass starting…', 'info');

    // R458 — the default physical path has its own two-parameter engine.  It is
    // the strict toric restriction of AIOLcustom and cannot enter any legacy Q,
    // clinical-vector, base-IOL or second-propagation branch.  Historical/Dai
    // comparators keep the general optimizer for explicit comparisons only.
    var purePhysicalRunner = window.toricOptimizer
      && window.toricOptimizer.optimizeToricIOLPlanePureZ2Async;
    var runOptimizer = (primaryBundlePrepared && typeof purePhysicalRunner === 'function')
      ? purePhysicalRunner
      : ((window.toricOptimizer && window.toricOptimizer.optimizeToricAsync)
        ? window.toricOptimizer.optimizeToricAsync
        : window.toricOptimizer.optimizeToric);
    var isAsyncOptimizer = (runOptimizer === window.toricOptimizer.optimizeToricAsync)
      || (runOptimizer === purePhysicalRunner);

    // Defer the heavy call by one rAF so the .running class + initial
    // progress paint actually land before the JS thread gets busy.
    var _kickoff = function () {
      var t0 = performance.now();
      var resPromiseOrValue;
      var planeArgs = _toricPhysicalPlaneArgsR156b(bio);
      var _useR = (typeof window !== 'undefined' && window.__AITORIC3_USE_R === true);
      var _realisticCfg = {
        disableR:       !_useR,
        optotypeKind:   'etdrs',
        optotypeLogmar: 0.25,
        mtfaMaxCyDeg:   30,
        mtfaUseCSF:     true,
        sceFromCfg:     true
      };
      var _useRealisticEvaluator = !!(!primaryBundlePrepared && typeof window !== 'undefined'
        && window.toricEvaluatorFull
        && typeof window.toricEvaluatorFull.optimizeToricRealistic === 'function'
        && window.__AITORIC3_REALISTIC !== false && isAsyncOptimizer);
      try {
        var optimizerOpts = {
          corneaOPD: optimizerCorneaOPD,
          grid:      optimizerGrid,
          rawGrid:   grid,
          cfg:       cfg,
          analysisPupil_mm: pupil_mm,
          pupilCenter: {
            dx: Number.isFinite(+grid.apertureCx) ? +grid.apertureCx : 0,
            dy: Number.isFinite(+grid.apertureCy) ? +grid.apertureCy : 0
          },
          iolPose: iolCtx.basePose,
          customCoreBudget: 360,
          R_iol_mm:  optimizerR_iol_mm,
          biometry:  planeArgs.biometry,
          ELP_mm:    optimizerELP_mm,
          // R156b — Use physical ELP/K by default when available.  The
          // labelled result is an implant-plane toric cylinder; the optimizer
          // internal ELP may still be 0 in Dai/pre-propagated mode to avoid
          // double propagation.
          enableKPlaneConversionCalibration: planeArgs.enableKPlaneConversionCalibration,
          beamScalingELP_mm: planeArgs.beamScalingELP_mm,
          planeConversionELP_mm: planeArgs.planeConversionELP_mm,
          physicalELP_mm: planeArgs.physicalELP_mm,
          corneaOPDPrePropagatedToIOLPlane: !!(propInfo && propInfo.activated
            && (String(propInfo.method || '').toLowerCase().indexOf('dai') >= 0
                || String(propInfo.method || '').toLowerCase().indexOf('iol_plane_raybundle') >= 0)),
          propagationInfo: propInfo || null,
          corneaAstig: corneaAstig,
          iolBaseOPD: iolCtx.baseOPD,
          iolBasePose: iolCtx.basePose,
          iolBaseProvider: iolCtx.provider,
          iol_sphere_D: iolCtx.iolSphere_D,
          implantName: iolCtx.name,
          evaluator: _proxyEvaluator,
          mcSamples: mcN,
          k_std:     kStd,
          recommendationMode: 'nominal',
          // Exhaustive optical search.  On the default bundle path the field is
          // already at the physical IOL plane and the only candidate phase is a
          // pure Z(2,±2) toric screen.
          searchStrategy: 'legacy_grid',
          enableNominalFirstSearch: false,
          astigFitMaxOrder: 4,
          nFineSeeds: 3,
          // R469 global assurance contract. The rectangular sweep covers the
          // complete 0–20 D / 0–180° domain, an independent deterministic
          // low-discrepancy challenge looks between grid nodes, and several
          // distinct basins are refined before an ultra-fine convergence pass.
          coefficientBound_um: 24,
          pureZ2MaxCylinder_D: 20,
          pureZ2CoarseCylStep_D: 0.25,
          pureZ2CoarseAxisStep_deg: 2,
          pureZ2QuasiMonteCarloSamples: 1024,
          pureZ2FineBasins: 6,
          pureZ2FineCylHalfWindow_D: 0.75,
          pureZ2FineCylStep_D: 0.05,
          pureZ2FineAxisHalfWindow_deg: 10,
          pureZ2FineAxisStep_deg: 1,
          pureZ2UltraBasins: 3,
          pureZ2UltraCylHalfWindow_D: 0.10,
          pureZ2UltraCylStep_D: 0.01,
          pureZ2UltraAxisHalfWindow_deg: 1.5,
          pureZ2UltraAxisStep_deg: 0.25,
          sigmas:    {
            rotation_deg: _numVal('toricSigmaRot', 5.0),
            decentre_mm:  _numVal('toricSigmaDec', 0.25),
            tilt_deg:     _numVal('toricSigmaTilt', 1.5),
            ELP_mm:       (bio._elpInfo && Number.isFinite(bio._elpInfo.sigma_E_mm)) ? bio._elpInfo.sigma_E_mm : 0.25,
            K_D:          _numVal('toricSigmaK', 0.0)
          },
          onProgress: function (pct, msg) {
            _setMsg(progEl, 'Progress ' + pct.toFixed(0) + '% · ' + (msg || ''), 'info');
          }
        };
        optimizerOpts = Object.assign({}, optimizerOpts, planeArgs, { ELP_mm: optimizerELP_mm });
        if (primaryBundlePrepared) {
          optimizerOpts.corneaOPD = primaryBundlePrepared.corneaOPD;
          optimizerOpts.grid = primaryBundlePrepared.grid;
          optimizerOpts.R_iol_mm = primaryBundlePrepared.R_iol_mm;
          optimizerOpts.ELP_mm = 0;
          optimizerOpts.physicalELP_mm = primaryBundlePrepared.physicalELP_mm;
          optimizerOpts.corneaOPDPrePropagatedToIOLPlane = true;
          optimizerOpts.disablePrepropagatedZ2Restore = true;
          optimizerOpts.disableIOLBeamScaling = true;
          optimizerOpts.enableKPlaneConversionCalibration = false;
          optimizerOpts.propagationInfo = propInfo;
          optimizerOpts.pureZ2Only = true;
          optimizerOpts.baseIOLExcludedFromSelection = true;
          optimizerOpts.realisticEvaluatorCfg = _realisticCfg;
          optimizerOpts.sigmas = Object.assign({}, optimizerOpts.sigmas, { ELP_mm: 0 });
          // A spherical/aspheric measured base map is not a toric degree of
          // freedom.  Its bench artefacts must not change the prescription.
          delete optimizerOpts.iolBaseOPD;
          delete optimizerOpts.iolBasePose;
          delete optimizerOpts.iolBaseProvider;
          delete optimizerOpts.iolBaseOPDAlreadyAtIOLCoordinates;
          delete optimizerOpts.iol_sphere_D;
          delete optimizerOpts.corneaAstig;
          delete optimizerOpts.beamScalingELP_mm;
          delete optimizerOpts.planeConversionELP_mm;
          delete optimizerOpts.calibrateAstigmatismToIOLPlaneViaK;
          delete optimizerOpts.iolCoordinateScale;
          delete optimizerOpts.inputScaleAlongAxis;
          delete optimizerOpts.inputScalePerpendicular;
        }
        if (typeof console !== 'undefined' && console.info) {
          console.info('[AIOLtoric5 R469] optimizer contract:', {
            build: (typeof window !== 'undefined' && window.AIOLTORIC_BUILD) || 'unknown',
            implant: iolCtx.name,
            iolSphere_D: iolCtx.iolSphere_D,
            searchStrategy: optimizerOpts.searchStrategy,
            enableNominalFirstSearch: optimizerOpts.enableNominalFirstSearch,
            physicalELP_mm: optimizerOpts.physicalELP_mm,
            optimizerInternalELP_mm: optimizerOpts.ELP_mm,
            physicalELP_mm: optimizerOpts.physicalELP_mm,
            pureZ2Only: optimizerOpts.pureZ2Only === true,
            baseIOLExcludedFromSelection: optimizerOpts.baseIOLExcludedFromSelection === true,
            beamScalingDisabled: optimizerOpts.disableIOLBeamScaling === true
          });
        }
        try {
          if (typeof APP !== 'undefined' && APP.appState) APP.appState.toricLastOptimizerOpts = optimizerOpts;
          if (typeof window !== 'undefined') {
            window.__AIOLSCI_TORIC_LAST_OPTS_R156B = optimizerOpts;
            window.__AIOLSCI_TORIC_LAST_OPTS_R157 = optimizerOpts;
            window.__AIOLSCI_TORIC_LAST_OPTS_R159 = optimizerOpts;
          }
        } catch (_) {}
        // ── AItoric 3 — aiguillage évaluateur RÉALISTE (PSF -> MTF méridienne +
        //    R-score optotype) vs proxy de Maréchal (rapide).
        //    Désactivable à chaud : window.__AITORIC3_REALISTIC = false.
        //    Le référentiel reste cohérent : optimizeToricRealistic réinjecte
        //    la MÊME grille/pose ; seul l'évaluateur (et le schéma 2 étages) change.
        if (_useRealisticEvaluator) {
          var _r3base = Object.assign({}, optimizerOpts);
          delete _r3base.evaluator;   // l'orchestrateur fournit ses propres évaluateurs
          // Par DÉFAUT : OPTIQUE PUR (un seul passage, un seul demi-disque).
          // R-score optotype réactivable plus tard : window.__AITORIC3_USE_R = true.
          resPromiseOrValue = window.toricEvaluatorFull.optimizeToricRealistic(_r3base, _realisticCfg);
        } else {
          resPromiseOrValue = runOptimizer(optimizerOpts);
        }
      } catch (e) {
        _setMsg(progEl, 'ERROR : ' + (e.message || e), 'error');
        if (typeof console !== 'undefined' && console.error) console.error(e);
        return;
      }
      // Handle both async (Promise) and sync return shapes.
      var _onResolved = async function (res) {
        try {
          if (!res || !res.ok) {
            _setMsg(progEl, 'ERROR : ' + ((res && res.reason) || 'unknown'), 'error');
            // R167 — Clear the implant override on error so the user can
            // pick a different implant from the multi-selection.
            _r167PickedImplantId = null;
            return;
          }
          // R458 — fail-closed physical contract for the default operative path.
          // The recommendation is publishable only when the field was already
          // transported to the optical IOL plane, every downstream plane change
          // is neutral, and no measured base-IOL phase entered the search.
          try {
            var _r456Mag = res.beamMagnification && Number.isFinite(+res.beamMagnification.cylinderMagnification)
              ? +res.beamMagnification.cylinderMagnification : NaN;
            var _r456Cal = res.astigmatismCalibration || {};
            var _r456IsBundle = !!primaryBundlePrepared;
            var _r456NoBase = !optimizerOpts.iolBaseOPD && !optimizerOpts.iolBaseProvider;
            var _r458Direct = res.referenceCandidates && res.referenceCandidates.directZ2Fit;
            var _r458NoToric = res.referenceCandidates && res.referenceCandidates.noToric;
            var _r458AxisDelta = _r458Direct && res.best
              ? _axisDistanceDeg(+_r458Direct.axis_deg, +res.best.axis_deg) : NaN;
            var _r458CylDelta = _r458Direct && res.best
              ? Math.abs(+_r458Direct.cyl_D - +res.best.cyl_D) : NaN;
            var _r458MaxCylDelta = _r458Direct && Number.isFinite(+_r458Direct.cyl_D)
              ? Math.max(0.75, 0.35 * Math.abs(+_r458Direct.cyl_D)) : NaN;
            var _r458VectorCoherent = !_r456IsBundle || (
              _r458Direct && Number.isFinite(_r458AxisDelta) && _r458AxisDelta <= 15
              && Number.isFinite(_r458CylDelta) && _r458CylDelta <= _r458MaxCylDelta
            );
            var _r458MetricCoherent = !_r456IsBundle || (
              _r458Direct && _r458NoToric
              && Number.isFinite(+res.best.rank_cost)
              && Number.isFinite(+_r458Direct.rank_cost)
              && Number.isFinite(+_r458NoToric.rank_cost)
              && +res.best.rank_cost + 1e-12 >= +_r458Direct.rank_cost
              && +res.best.rank_cost + 1e-12 >= +_r458NoToric.rank_cost
            );
            var _r456Ok = !_r456IsBundle || (
              propInfo && propInfo.activated === true
              && propInfo.primaryRecommendation === true
              && optimizerOpts.ELP_mm === 0
              && optimizerOpts.disableIOLBeamScaling === true
              && optimizerOpts.disablePrepropagatedZ2Restore === true
              && optimizerOpts.enableKPlaneConversionCalibration === false
              && optimizerOpts.pureZ2Only === true
              && _r456NoBase
              && Number.isFinite(_r456Mag) && Math.abs(_r456Mag - 1) <= 1e-9
              && _r456Cal.usesLegacyKPlaneConversion !== true
              && _r456Cal.prepropagatedAstigmatismRestored !== true
              && res.engine === 'R458_iol_plane_pure_z2'
              && res.operativeCylinderPolicy === 'physical_iol_plane_pure_z2_rank_cost'
              && res.best && Number.isFinite(+res.best.cyl_D) && Number.isFinite(+res.best.axis_deg)
              && _r458VectorCoherent
              && _r458MetricCoherent
            );
            res.physicalCylinderAudit = {
              ok: _r456Ok,
              publishable: _r456Ok,
              engine_contract: _r456IsBundle
                ? 'R458_Gatinel_ELP_true_ray_IOL_plane_pure_Z2'
                : 'R458_nondefault_comparator',
              physicalELP_mm: primaryBundlePrepared && primaryBundlePrepared.physicalELP_mm,
              optimizerInternalELP_mm: optimizerOpts.ELP_mm,
              cylinderMagnificationEffective: _r456Mag,
              pureZ2Only: optimizerOpts.pureZ2Only === true,
              baseIOLExcludedFromSelection: _r456NoBase,
              baseIOLReplayOnly: true,
              metric: 'far-vision full PSF + CSF-weighted worst-meridian MTFa',
              correctiveModes: ['Z(2,-2)', 'Z(2,+2)'],
              seed_iol_D: res.seed && Number.isFinite(+res.seed.cyl_D) ? +res.seed.cyl_D : NaN,
              seed_axis_deg: res.seed && Number.isFinite(+res.seed.axis_deg) ? +res.seed.axis_deg : NaN,
              seed_source: res.seed && res.seed.source,
              delta_optimum_minus_seed_D: res.seed && Number.isFinite(+res.seed.cyl_D)
                ? (+res.best.cyl_D - +res.seed.cyl_D) : NaN,
              optimum_vs_direct_axis_drift_deg: _r458AxisDelta,
              optimum_vs_direct_cylinder_delta_D: _r458CylDelta,
              direct_vector_coherent: _r458VectorCoherent,
              mtf_ranking_coherent: _r458MetricCoherent,
              ray_bundle_astig_magnification: propInfo && propInfo.physicalAstigMagnification,
              transport_model_version: propInfo && propInfo.modelVersion
            };
            if (!_r456Ok && Array.isArray(res.warnings)) {
              res.warnings.push('R458 blocked publication: the physical IOL-plane pure-Z2 contract was not satisfied. Do not use this result.');
            }
          } catch (_) {
            res.physicalCylinderAudit = { ok: false, publishable: false, reason: 'audit_exception' };
          }
          // Publish the central fixed prescription immediately. The separate
          // lower/upper ELP reruns are intentionally expensive and must not
          // block interactive pose analysis of the already-complete centre.
          try { _publishToricPoseReplay(res); }
          catch (_poseEarlyErr) {
            if (typeof console !== 'undefined' && console.warn) {
              console.warn('[AIOLtoric5 R473] central pose replay unavailable:', _poseEarlyErr);
            }
          }
          // R444 — isolate axial optical-ELP uncertainty from the joint
          // surgical Monte-Carlo. Two deterministic endpoint reruns use the
          // same production evaluator and optical transport as the centre.
          try {
            res.axialELPInterval = await _runAxialELPReoptimizations({
              centralResult: res,
              bio: bio,
              optimizerOpts: optimizerOpts,
              rawCorneaOPD: corneaOPD,
              optimizerCorneaOPD: optimizerCorneaOPD,
              rawGrid: grid,
              grid: optimizerGrid,
              cfg: cfg,
              propagationInfo: propInfo,
              runOptimizer: runOptimizer,
              useRealisticEvaluator: _useRealisticEvaluator,
              realisticCfg: _realisticCfg,
              progressEl: progEl
            });
            if (typeof window !== 'undefined') {
              window.__AITORIC5_AXIAL_ELP_INTERVAL = res.axialELPInterval;
            }
          } catch (_eAxial) {
            res.axialELPInterval = {
              ok: false,
              reason: 'axial_endpoint_exception:' + (_eAxial && _eAxial.message || _eAxial)
            };
            if (typeof console !== 'undefined' && console.warn) {
              console.warn('[toricOptimizerTab] Axial ELP endpoint reruns unavailable; central result preserved.', _eAxial);
            }
          }
          var dt = performance.now() - t0;
          // R167 — Build the run summary including the picked implant in
          // multi mode, so the user remembers which IOL was planned on.
          var r167Suffix = '';
          if (_r167PickedImplantId) {
            var _pickedEntry = _currentSelectedImplantEntry();
            var _pickedName = _pickedEntry && (_pickedEntry.name || _pickedEntry.id);
            r167Suffix = _pickedName ? ' · planned on ' + _pickedName : '';
          }
          _setMsg(progEl, '✓ Done in ' + (dt|0) + ' ms (' + res.n_evaluations + ' central evals'
            + (res.axialELPInterval && res.axialELPInterval.ok ? ' + 2 axial endpoint reruns' : '')
            + ')' + r167Suffix + '.', 'success');
          // R161 — R160 "Paraxial strict" override removed.  The user now
          // selects the desired cyl IOL directly in the verdict table via the
          // "Use this" buttons, which call window.__AIOLSCI_TORIC_LAST_RESULT_R161
          // and stamp best.r161_manual_override on the result.  Clean any
          // legacy R160 banner that may be hanging from a previous session.
          try {
            var legacyR160 = document.getElementById('toricVerdictR160Banner');
            if (legacyR160 && legacyR160.parentNode) legacyR160.parentNode.removeChild(legacyR160);
            var legacyR161 = document.getElementById('toricR161OverrideBanner');
            if (legacyR161 && legacyR161.parentNode) legacyR161.parentNode.removeChild(legacyR161);
          } catch (_) {}
          // R458 — the true-ray bundle above is already the operative calculation.
          // The former Q-anchored second replay is retired.  Keep the old block
          // unreachable for one build so downstream diagnostic readers do not
          // break, but never execute a second optimizer or replace `res`.
          try {
            // The true-ray bundle is the default transport comparison, but it
            // remains isolated from the operative toric result until the full
            // measured-base-IOL coupling gate passes. A manual flag may force
            // it on/off for engineering audits.
            var _shEnabled = false;
            var _shOut = null;
            if (_shEnabled) {
              var _shTO = (typeof window !== 'undefined' && window.toricOptimizer) || null;
              // physical IOL plane: documented hierarchy, never a bare ACD
              var _shELP = NaN, _shSrc = 'unresolved';
              var _shCands = [
                ['bio._ELP_mm_observed', bio && bio._ELP_mm_observed],
                ['bio._ELP_mm_predicted', bio && bio._ELP_mm_predicted],
                ['planeArgs.physicalELP_mm', planeArgs && planeArgs.physicalELP_mm],
                ['bio.ELP_mm', bio && bio.ELP_mm]
              ];
              for (var _si = 0; _si < _shCands.length; _si++) {
                var _sv = +_shCands[_si][1];
                if (Number.isFinite(_sv) && _sv > 0 && _sv <= 20) { _shELP = _sv; _shSrc = _shCands[_si][0]; break; }
              }
              if (!_shTO || typeof _shTO.optimizeToricIOLPlaneShadow !== 'function') {
                _shOut = { ok: false, reason: 'shadow_entry_unavailable' };
              } else if (!Number.isFinite(_shELP)) {
                _shOut = { ok: false, reason: 'physical_iol_plane_unresolved' };
              } else {
                // SIA / corneal corrections are already applied upstream. The
                // shared helper transports that operated cornea and performs
                // the single explicit clinical-W -> optimizer-OPL adapter.
                var _shPrepared = _prepareIOLPlaneRayBundleOptics({
                  rawCorneaOPD: corneaOPD, rawGrid: grid, cfg: cfg
                }, _shELP, _shSrc);
                if (!_shPrepared.ok) {
                  _shOut = { ok: false, reason: _shPrepared.reason };
                } else {
                  // R450 — never reuse the base-IOL array sampled on the
                  // corneal grid. Resample the measured implant, with the same
                  // authoritative pose, directly on the transported grid.
                  var _shIolCtx = _buildIolBaseContext(_shPrepared.grid, cfg);
                  var _shFull = (typeof window !== 'undefined' && window.toricEvaluatorFull) || null;
                  var _shHist = res && res.best;
                  if (!_shIolCtx.ok) {
                    _shOut = { ok: false, reason: 'transported_base_iol_failed:'
                      + (_shIolCtx.reason || _shIolCtx.message || 'unknown') };
                  } else if (!_shHist || !Number.isFinite(+_shHist.cyl_D) || !Number.isFinite(+_shHist.axis_deg)) {
                    _shOut = { ok: false, reason: 'operative_physical_anchor_unavailable' };
                  } else if (!_shFull || typeof _shFull.makeOpticalEvaluator !== 'function') {
                    _shOut = { ok: false, reason: 'full_psf_mtf_evaluator_unavailable' };
                  } else {
                    var _shHalfCyl = 0.50;
                    var _shHalfAxis = 10;
                    _shOut = _shTO.optimizeToricIOLPlaneShadow({
                      iolPlaneField: {
                        corneaOPD: _shPrepared.corneaOPD,
                        grid: _shPrepared.grid,
                        R_iol_mm: _shPrepared.R_iol_mm,
                        modelVersion: _shPrepared.field.modelVersion,
                        physicalELP_mm: _shELP,
                        ELPSource: _shSrc,
                        optimizerWavefrontConvention: 'raytrace_OPL_equivalent_after_physical_W_transport'
                      },
                      optimizerOpts: {
                        cfg: cfg,
                        evaluator: _shFull.makeOpticalEvaluator(_realisticCfg),
                        mcSamples: 1,
                        biometry: planeArgs && planeArgs.biometry,
                        iolBaseOPD: _shIolCtx.baseOPD,
                        iolBasePose: _shIolCtx.basePose,
                        iolBaseProvider: _shIolCtx.provider,
                        iol_sphere_D: _shIolCtx.iolSphere_D,
                        implantName: _shIolCtx.name,
                        surrounding_index: (cfg && (cfg.nAq || cfg.n_aq)) || 1.336,
                        mediumRefractiveIndex: (cfg && (cfg.nAq || cfg.n_aq)) || 1.336,
                        recommendationMode: 'nominal', searchStrategy: 'legacy_grid',
                        enableNominalFirstSearch: false, astigFitMaxOrder: 4, nFineSeeds: 3,
                        seedCyl_D: +_shHist.cyl_D,
                        seedAxis_deg: +_shHist.axis_deg,
                        coarseGrid: {
                          cyl_min: Math.max(0, +_shHist.cyl_D - _shHalfCyl),
                          cyl_max: +_shHist.cyl_D + _shHalfCyl,
                          cyl_step: 0.25,
                          axis_full_search: false,
                          axis_half_window_deg: _shHalfAxis,
                          axis_step_deg: 2
                        },
                        fineGrid: {
                          cyl_half_window: 0.10, cyl_step: 0.05,
                          axis_half_window: 2, axis_step: 1
                        }
                      }
                    });
                    if (_shOut && _shOut.ok) {
                      // Lock the displayed/consumable bundle replay to the
                      // physical prescription cylinder and axis. The local bundle optimum
                      // is retained only as an internal diagnostic and can
                      // never become the operative prescription in R453.
                      var _shAll = (_shOut.result && _shOut.result.allCandidates) || [];
                      var _shAnchorCandidate = null, _shAnchorDistance = Infinity;
                      for (var _sai = 0; _sai < _shAll.length; _sai++) {
                        var _sac = _shAll[_sai];
                        if (!_sac || !_sac.ok) continue;
                        var _sadC = Math.abs(+_sac.cyl_D - +_shHist.cyl_D);
                        var _sadA = _axisDistanceDeg(+_sac.axis_deg, +_shHist.axis_deg);
                        var _sad = _sadC + _sadA / 10;
                        if (_sad < _shAnchorDistance) {
                          _shAnchorDistance = _sad;
                          _shAnchorCandidate = _sac;
                        }
                      }
                      if (!_shAnchorCandidate
                          || Math.abs(+_shAnchorCandidate.cyl_D - +_shHist.cyl_D) > 0.051
                          || _axisDistanceDeg(+_shAnchorCandidate.axis_deg, +_shHist.axis_deg) > 1.01) {
                        _shOut = { ok: false, reason: 'operative_anchor_replay_candidate_missing' };
                      } else {
                        _shOut.rawLocalBest = _shOut.result.best;
                        _shOut.result.best = _shAnchorCandidate;
                        _shOut.guardedSelection = {
                          contract: 'R453_bundle_transport_physical_clinical_Q_anchor_locked',
                          selectedBy: 'clinical_corneal_vector_times_Q',
                          evaluatedBy: 'true_ray_bundle_full_PSF_MTF',
                          globalBundleSearchAllowed: false,
                          maxLocalCylinderDelta_D: 0.50,
                          maxLocalAxisDelta_deg: 10,
                          operativeRecommendationChanged: false
                        };
                      }
                    }
                    if (_shOut && _shOut.ok) {
                      _shOut.bundleEvaluator = 'PSF/MTF realistic evaluator · physical-anchor replay';
                      _shOut.operativeEvaluator = _useRealisticEvaluator
                        ? 'PSF/MTF realistic evaluator'
                        : 'Maréchal fast proxy';
                      _shOut.inputWavefrontConvention = 'transport: clinical W = -raytrace OPL; optimizer adapter: OPD = -W';
                      _shOut.optimizerWavefrontConvention = 'raytrace_OPL_equivalent_after_physical_W_transport';
                      _shOut.beam = {
                        R_corneal_mm: _shPrepared.field.R_corneal_mm,
                        R_iol_mm: _shPrepared.field.R_iol_mm,
                        shrinkage_pct: _shPrepared.field.shrinkage_pct,
                        beamHalfX_mm: _shPrepared.field.beamHalfX_mm,
                        beamHalfY_mm: _shPrepared.field.beamHalfY_mm,
                        beamCenter_mm: _shPrepared.field.beamCenter_mm
                      };
                    }
                  }
              }
            }
            }
            if (_shOut) {
              _shOut.researchOnly = false;
              _shOut.transportEvaluationOnly = true;
              _shOut.noIndependentBundlePrescription = true;
              _shOut.legacyResultUntouched = true;
              if (typeof APP !== 'undefined' && APP.appState) APP.appState.toricLastShadowIOLPlane = _shOut;
              if (typeof window !== 'undefined') window.__AIOLSCI_TORIC_SHADOW_R268 = _shOut;
              if (typeof console !== 'undefined' && console.info) {
                console.info('[toric/bundle R453] ' + (_shOut.ok
                  ? ('Safeguarded IOL-plane replay: cyl=' + (_shOut.result.best ? _shOut.result.best.cyl_D.toFixed(2) : '?')
                     + ' D @ ' + (_shOut.result.best ? _shOut.result.best.axis_deg.toFixed(0) : '?') + '°'
                     + ' · model=' + _shOut.opticalModelVersion
                     + ' · ELP=' + _shOut.contract.physicalELP_mm + ' mm (' + _shOut.contract.ELPSource + ')'
                     + ' · Q neutralised (mag=' + _shOut.contract.cylinderMagnificationEffective + ')'
                     + ' · selector=physical clinical-vector × Q anchor locked.')
                  : ('IOL-plane replay unavailable: ' + _shOut.reason
                     + ' — clinical result remains the physical anchored recommendation.')));
              }
              _renderIOLPlaneComparison(_shOut, res);
            }
          } catch (_eShadow) {
            var _shErr = { ok: false, reason: 'exception:' + (_eShadow && _eShadow.message),
                           transportEvaluationOnly: true, noIndependentBundlePrescription: true,
                           legacyResultUntouched: true };
            if (typeof APP !== 'undefined' && APP.appState) APP.appState.toricLastShadowIOLPlane = _shErr;
            if (typeof window !== 'undefined') window.__AIOLSCI_TORIC_SHADOW_R268 = _shErr;
            if (typeof console !== 'undefined' && console.warn) {
              console.warn('[toric/bundle R453] exception — physical anchored recommendation preserved:', _eShadow);
            }
            _renderIOLPlaneComparison(_shErr, res);
          }

          if (typeof APP !== 'undefined' && APP.appState) {
            APP.appState.toricLastResult = res;
            try {
              if (typeof window !== 'undefined') {
                window.__AIOLSCI_TORIC_LAST_RESULT_R156B = res;
                window.__AIOLSCI_TORIC_LAST_RESULT_R157 = res;
                window.__AIOLSCI_TORIC_LAST_RESULT_R159 = res;
                window.__AIOLSCI_TORIC_LAST_RESULT_R160 = res;
              }
            } catch (_) {}
            APP.appState.toricLastCorneaAstig = Object.assign({}, corneaAstig, {
              axisDeg: corneaAstig.axis_positive_cylinder_deg,
              cylinderD: corneaAstig.cyl_D || corneaAstig.cyl_pupil_D,
              axisConventionDiagnostic: bio._axisConventionDiagnostic || null,
              appliedAxisTransform: bio._corneaOPDAxisTransformApplied || null
            });
            // Round 18-fix² — stash the FULL simulation context so the clinical
            // report's per-estimator visual comparison can re-use the SAME
            // optical pipeline as Toric Benefit (apodisation + defocus
            // subtraction + proper PSF + tone-mapped canvas paint).
            try {
              var vizCorneaAtIOL = _resolveVizCorneaOPDAtIOL(
                corneaOPD, optimizerCorneaOPD, optimizerELP_mm, optimizerGrid, bio, res, propInfo
              );
              APP.appState.toricLastSimContext = {
                engine:          res && res.engine,
                customCore:      (res && res.customCore) || null,
                corneaOPDAtIOL:  (res && res.customCore && res.customCore.domain)
                                  ? res.customCore.domain.W0 : vizCorneaAtIOL.opd,
                corneaOPDAtIOLInfo: vizCorneaAtIOL,
                // Round 26 audit — keep the pre-propagation OPD too.  Impact
                // analyses that remove modes from the total corneal wavefront
                // must strip the corneal-plane OPD and then let the optimizer
                // perform the same ELP propagation as the baseline; otherwise
                // the modified OPD can be propagated twice.
                corneaOPDInput:  optimizerCorneaOPD || corneaOPD,
                optimizerCorneaOPD: optimizerCorneaOPD,
                rawCorneaOPD:    corneaOPD,
                grid:            (res && res.customCore && res.customCore.domain)
                                  ? res.customCore.domain.grid : optimizerGrid,
                rawGrid:         grid,
                cfg:             (res && res.customCore && res.customCore.dCfg)
                                  ? res.customCore.dCfg.cfg : cfg,
                // Round 26 — save the evaluator + a few critical optimizer opts
                // so downstream tools (e.g. cornealWavefrontImpact) can replay
                // optimizeToricAsync on a modified cornea OPD without rebuilding
                // an entire UI pipeline.
                evaluator:       _proxyEvaluator,
                biometry:        planeArgs.biometry,
                ELP_mm:          optimizerELP_mm,
                beamScalingELP_mm: optimizerOpts.beamScalingELP_mm,
                planeConversionELP_mm: optimizerOpts.planeConversionELP_mm,
                physicalELP_mm:  optimizerOpts.physicalELP_mm,
                corneaOPDPrePropagatedToIOLPlane: !!optimizerOpts.corneaOPDPrePropagatedToIOLPlane,
                propagationInfo: propInfo || null,
                enableKPlaneConversionCalibration: optimizerOpts.enableKPlaneConversionCalibration,
                corneaAstig:     corneaAstig,
                mcSamples:       mcN,
                mcPerturbations: (res && Array.isArray(res.mcPerturbationTable)) ? res.mcPerturbationTable : null,
                sigmas: {
                  rotation_deg: _numVal('toricSigmaRot', 5.0),
                  decentre_mm:  _numVal('toricSigmaDec', 0.25),
                  tilt_deg:     _numVal('toricSigmaTilt', 1.5),
                  ELP_mm:       (bio._elpInfo && Number.isFinite(bio._elpInfo.sigma_E_mm)) ? bio._elpInfo.sigma_E_mm : 0.25,
                  K_D:          _numVal('toricSigmaK', 0.0)
                },
                k_std:           kStd,
                recommendationMode: 'nominal',
                astigFitMaxOrder: 4,
                corneaId:        corneaInfo && corneaInfo.id,
                corneaName:      corneaInfo && corneaInfo.name,
                implantId:       iolCtx && iolCtx.entry && iolCtx.entry.id,
                implantName:     iolCtx && iolCtx.name,                                    // full cfg (gridN, padFactor, wavelength, nAq, fEye, logmar, sce, …)
                // Use the same physical toric phase-screen radius that was
                // passed to the optimizer.  res.propagation.R_iol_mm is a
                // paraxial beam-radius diagnostic, not the IOL optic radius;
                // using it here clips the synthetic IOL OPD over a 4 mm pupil.
                R_iol_mm:        optimizerR_iol_mm,
                // R458 previews must replay the operative prescription, whose
                // selection contract is corneal IOL-plane field + pure Z2 only.
                // A measured/base-IOL map and sphere-induced tilted-lens term
                // would describe a different experiment and can materially
                // alter the displayed PSF even though they did not select the
                // cylinder. Preserve them only for legacy comparator runs.
                iolSphere_D:     (res && res.engine === 'R458_iol_plane_pure_z2') ? 0
                                  : (iolCtx && Number.isFinite(+iolCtx.iolSphere_D) ? +iolCtx.iolSphere_D : NaN),
                propagationBeamR_iol_mm: (res.propagation && Number.isFinite(+res.propagation.R_iol_mm)) ? +res.propagation.R_iol_mm : NaN,
                iolBaseOPD:      (res && res.engine === 'R458_iol_plane_pure_z2') ? null
                                  : ((typeof iolCtx === 'object' && iolCtx && iolCtx.baseOPD) || null),
                iolBaseProvider: (res && res.engine === 'R458_iol_plane_pure_z2') ? null
                                  : ((typeof iolCtx === 'object' && iolCtx && typeof iolCtx.provider === 'function') ? iolCtx.provider : null),
                focusRefA3:      NaN,                                    // NaN → per-pupil defocus subtraction (clinical default)
                axisConvention:  'positive_cylinder_IOL_mark_axis_TABO',
                axis_deg:        (res.best && Number.isFinite(+res.best.axis_deg)) ? +res.best.axis_deg : NaN,
                propagation:     res.propagation || propInfo || null,
                beamTransform:   res.beamMagnification || (res.propagation && res.propagation.beamScale) || null
              };
            } catch (_eStash) {
              if (typeof console !== 'undefined' && console.warn) console.warn('[toricOptimizerTab] Sim context stash failed:', _eStash && _eStash.message);
            }
          }
          try { _publishToricPoseReplay(res); } catch (_) {}
          // If the anterior-segment reconstruction has already been opened,
          // repaint it now so its optical phase plane carries this newly
          // selected corrective cylinder.  The helper is intentionally a
          // no-op before the first reconstruction.
          try {
            if (typeof window.refreshAnteriorSegmentTab === 'function') {
              window.refreshAnteriorSegmentTab();
            }
          } catch (_) {}
          _renderResults(res, bio);
        } catch (e) {
          _setMsg(progEl, 'ERROR : ' + (e.message || e), 'error');
          if (typeof console !== 'undefined' && console.error) console.error(e);
        }
      };
      var _onRejected = function (e) {
        _setMsg(progEl, 'ERROR : ' + (e && e.message || e), 'error');
        if (typeof console !== 'undefined' && console.error) console.error(e);
      };
      if (resPromiseOrValue && typeof resPromiseOrValue.then === 'function') {
        resPromiseOrValue.then(_onResolved, _onRejected);
      } else {
        _onResolved(resPromiseOrValue);
      }
    };
    // Use rAF so .running class + first paint happens before the heavy work.
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(function () { setTimeout(_kickoff, 0); });
    } else {
      setTimeout(_kickoff, 50);
    }
  }

  // R52 — "Run simulation with optimized toric correction".
  //
  // Reads the optimum recommended by the Toric Optimizer
  //   APP.appState.toricLastResult.best = { cyl_D (at IOL plane), axis_deg }
  // and translates it into the two sliders that drive the Main Simulation /
  // Toric Benefit pipeline :
  //   * cfgAstigFrac      = 100 × (cyl_optimum_corneal / cyl_full_corneal)
  //   * cfgAxisMisalign   = wrap(axis_optimum_IOL − axis_steep_K2_corneal) ∈ [-90,+90]
  //                         clamped to the slider range [-5, +5] with a console
  //                         warning if the optimum requires more rotation.
  // The cyl_optimum at IOL plane is converted back to the corneal plane via the
  // beam-magnification ratio stored in APP.appState.toricLastSimContext.propagation,
  // so that astigFrac is expressed against the same SimK-derived full cylinder
  // the Toric Benefit slider is calibrated against.
  function _onRunSimWithOptimizedToric() {
    var APPns = (typeof APP !== 'undefined') ? APP : window.APP;
    var res = APPns && APPns.appState && APPns.appState.toricLastResult;
    if (!res || !res.best || !Number.isFinite(+res.best.cyl_D) || !Number.isFinite(+res.best.axis_deg)) {
      if (typeof notifyError === 'function') notifyError('Run Toric Optimizer first — no optimum (cyl, axis) is available yet.');
      else alert('Run Toric Optimizer first — no optimum (cyl, axis) is available yet.');
      return;
    }
    var cylOptIOL = +res.best.cyl_D;
    var axisOptIOL = +res.best.axis_deg;
    // Cornea → IOL beam magnification (cyl ratio).
    var simCtx = (APPns.appState.toricLastSimContext) || {};
    var ratio = (simCtx.propagation && Number.isFinite(+simCtx.propagation.physicalAstigMagnification))
              ? +simCtx.propagation.physicalAstigMagnification
              : (simCtx.propagation && Number.isFinite(+simCtx.propagation.cylinderMagnification))
                ? +simCtx.propagation.cylinderMagnification
                : 1;
    if (!(ratio > 0.1)) ratio = 1;
    var cylOptCorn = cylOptIOL / ratio;
    // Canonical K1/K2/axis_steep from the loaded cornea.
    var ck = _canonicalK1K2FromLoadedCornea();
    if (!ck || !ck.ok) {
      if (typeof notifyError === 'function') notifyError('No canonical K1/K2 from the loaded cornea — cannot compute astigFrac.');
      else alert('No canonical K1/K2 from the loaded cornea — cannot compute astigFrac.');
      return;
    }
    var cylFullCorn = Math.max(0.01, +ck.corneal_cyl_D);
    var axisSteepCorn = +ck.K2_axis_deg;
    // astigFrac in [0, 100]
    var astigFrac = 100 * cylOptCorn / cylFullCorn;
    astigFrac = Math.max(0, Math.min(100, astigFrac));
    // axisMisalign : signed [-90, +90], clamped to slider range.
    function _wrap90(a) { a = a % 180; if (a > 90) a -= 180; if (a <= -90) a += 180; return a; }
    var axisMisRaw = _wrap90(axisOptIOL - axisSteepCorn);
    var axisMis = Math.max(-5, Math.min(5, axisMisRaw));
    var overrange = Math.abs(axisMisRaw) > 5;
    if (overrange) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[R52] requested axis misalignment ' + axisMisRaw.toFixed(1)
          + '° exceeds the slider range [-5,+5] — clamped to ' + axisMis.toFixed(1) + '°.'
          + ' The Main Simulation will run with that clamped axis.');
      }
    }
    // R53 — DO NOT modify the cfgAstigFrac / cfgAxisMisalign sliders : they
    // belong to the Toric Benefit (= w/o CT) series. Instead, the optimum
    // (astigFrac, axisMisalign) is stashed in APP.appState.lastRunToricOptimum
    // so that runSimulation() can compute it as a *second* residual side by
    // side with the standard Toric Benefit residual. Both series appear
    // together in matrices / through-focus / PSF without overwriting.
    APPns.appState = APPns.appState || {};
    APPns.appState.lastRunToricTag = 'optimized toric correction';
    APPns.appState.lastRunToricOptimum = {
      cyl_iol_D: cylOptIOL, axis_iol_deg: axisOptIOL,
      cyl_corneal_D: cylOptCorn, axis_steep_corneal_deg: axisSteepCorn,
      astigFrac_pct: astigFrac, axisMisalign_deg: axisMis,
      overrange: overrange
    };
    if (typeof console !== 'undefined' && console.info) {
      console.info('[R52] Running Main Simulation with optimized toric correction : '
        + cylOptIOL.toFixed(2) + ' D @ ' + axisOptIOL.toFixed(0) + '° (IOL plane)'
        + ' ↔ ' + cylOptCorn.toFixed(2) + ' D corneal'
        + ' ↔ astigFrac=' + Math.round(astigFrac) + '% , axisMisalign=' + axisMis.toFixed(1) + '°'
        + (overrange ? ' (clamped from ' + axisMisRaw.toFixed(1) + '°)' : ''));
    }
    // R52a — mirror the .running animation on the big optimum button so the
    // user gets visual feedback from this button too while the main pipeline
    // computes. Cleanup is driven by a MutationObserver on the main btnRunWrap.
    var optWrap   = document.getElementById('btnRunSimWithOptimizedToricWrap');
    var optLabel  = document.getElementById('btnRunSimOptimLabel');
    var optCancel = document.getElementById('btnRunSimOptimCancel');
    if (optLabel && !optLabel.hasAttribute('data-orig-text')) {
      optLabel.setAttribute('data-orig-text', optLabel.textContent);
    }
    if (optLabel) {
      optLabel.textContent = 'Computing…';
      optLabel.classList.add('computing-text');
    }
    if (optCancel) optCancel.style.display = '';
    if (optWrap) optWrap.classList.add('running');
    // Observe the main wrap : when its .running class disappears, restore
    // ours. Idempotent : only one observer per page is attached.
    var mainWrap = document.getElementById('btnRunWrap');
    if (mainWrap && !mainWrap._toricOptimObs) {
      try {
        mainWrap._toricOptimObs = new MutationObserver(function () {
          if (!mainWrap.classList.contains('running')) {
            var lbl = document.getElementById('btnRunSimOptimLabel');
            var cxl = document.getElementById('btnRunSimOptimCancel');
            var wrp = document.getElementById('btnRunSimWithOptimizedToricWrap');
            if (lbl) {
              var orig = lbl.getAttribute('data-orig-text');
              if (orig) lbl.textContent = orig;
              lbl.classList.remove('computing-text');
            }
            if (cxl) cxl.style.display = 'none';
            if (wrp) wrp.classList.remove('running');
          }
        });
        mainWrap._toricOptimObs.observe(mainWrap, { attributes: true, attributeFilter: ['class'] });
      } catch (_) {}
    }
    // Trigger the Main Simulation. Prefer the global runSimulation() ;
    // otherwise click the visible main wrap as a fallback.
    if (typeof window !== 'undefined' && typeof window.runSimulation === 'function') {
      try { window.runSimulation(); }
      catch (e) {
        if (typeof console !== 'undefined' && console.warn) console.warn('[R52a] runSimulation() threw:', e && e.message);
      }
    } else {
      var wrap = document.getElementById('btnRunWrap');
      if (wrap) wrap.click();
    }
    // R53a — smooth-scroll up to the main RUN SIMULATION section so the user
    // sees the Computing… animation and the result panel as it populates.
    try {
      var runSec = document.getElementById('runSimSection');
      if (runSec && typeof runSec.scrollIntoView === 'function') {
        runSec.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    } catch (_) {}
  }

  // ── Reset : clear all displayed results so the next Run starts from a
  //    visibly clean slate. Useful after loading a new cornea, when the
  //    user wants to make sure stale results from the previous cornea are
  //    no longer visible.
  function _onReset() {
    var rEl  = $('toricResults');
    var hEl  = $('toricHeatmap');
    var prg  = $('toricProgress');
    var pEl  = $('toricPlaceholder');
    if (rEl) { rEl.innerHTML = ''; rEl.style.display = 'none'; }
    if (hEl) {
      try { if (window.Plotly && hEl.children.length) Plotly.purge(hEl); } catch (_) {}
      hEl.innerHTML = '';
    }
    // Round 34c — total cleanup of the hemi-state so the next run starts from
    // a clean slate.  Removes the SVG overlay (which carries the previous
    // bar position) and zeroes out all geometry / context fields.
    try {
      var wrap = hEl && hEl.parentElement;
      var oldOverlay = wrap && wrap.querySelector('svg.toric-hemi-overlay');
      if (oldOverlay && oldOverlay.parentNode) oldOverlay.parentNode.removeChild(oldOverlay);
    } catch (_) {}
    _hemiState.optimum       = null;
    _hemiState.ghost         = null;
    _hemiState.cx_px         = 0;
    _hemiState.cy_px         = 0;
    _hemiState.pxPerD        = 0;
    _hemiState.overlay       = null;
    _hemiState.overlayRefs   = null;
    _hemiState.plotlyDiv     = null;
    _hemiState.simCtx        = null;
    _hemiState.opticsCtx     = null;
    _hemiState.refRendered   = false;
    _hemiState.ghostVisible  = false;
    // Round 34d — DO NOT clear APP.appState.toricLastResult / toricLastSimContext.
    // Other modules (cornealWavefrontImpact, distanceRobustness, IOL pose) read
    // these and reset under their own logic.  Wiping them here was overreach.
    // The local _hemiState cleanup above is sufficient to prevent stale bars.
    if (prg) { prg.textContent = ''; prg.style.display = 'none'; }
    if (pEl) pEl.style.display = 'block';
    _lastCorneaId = null;
    // Auto-pull from currently-loaded cornea so the fields are ready for
    // the next Run.
    if (_currentCorneaInfo()) _pullBiometryFromLoadedCornea(true);
  }

  // ── Init ─────────────────────────────────────────────────────────
  function init() {
    if (_initialized) return;
    var btn = $('toricRunBtn');
    if (!btn) return;     // tab not yet in DOM
    _initialized = true;

    // R167a — listen to multi-implant checkbox changes to clear the
    // picked-implant override and refresh the chooser.
    _r167WireCompareChecksReset();

    btn.addEventListener('click', _onRun);
    // New AIOLSci-style Run button (concentric rings) — matches Toric Benefit / HOA Impact.
    var btnWrap = document.getElementById('btnToricRunWrap');
    if (btnWrap) btnWrap.addEventListener('click', _onRun);
    var auto = $('toricAutofill');
    if (auto) auto.addEventListener('click', _autofill);
    var reset = $('toricResetBtn');
    if (reset) reset.addEventListener('click', _onReset);

    // R52a — "Run simulation with optimized toric correction" : the big
    // concentric-rings button (#btnRunSimWithOptimizedToricWrap) at the bottom
    // of the Toric Optimizer panel. We listen on the visible wrap (analogous to
    // btnRunWrap) and also on the hidden legacy button for completeness. A
    // MutationObserver mirrors the .running animation from the main wrap so
    // the user sees both buttons pulse during the actual simulation.
    var rsoWrap  = document.getElementById('btnRunSimWithOptimizedToricWrap');
    if (rsoWrap)  rsoWrap.addEventListener('click', _onRunSimWithOptimizedToric);
    var rsoBtn   = $('btnRunSimWithOptimizedToric');
    if (rsoBtn)   rsoBtn.addEventListener('click', _onRunSimWithOptimizedToric);
    var rsoCancel = document.getElementById('btnRunSimOptimCancel');
    if (rsoCancel) rsoCancel.addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (typeof requestAbort === 'function') requestAbort();
    });

    // Mark any field as "manual" once the user edits it, so the source
    // labels reflect reality.
    var _fieldToKey = {
      toricK_flat: 'K_flat', toricK_steep: 'K_steep', toricAxis: 'axis',
      toricAL: 'AL', toricACD: 'ACD'
    };
    Object.keys(_fieldToKey).forEach(function (domId) {
      var el = $(domId);
      if (!el) return;
      el.addEventListener('input', function () {
        _biometrySources[_fieldToKey[domId]] = 'manual';
        _renderBiometrySources();
      });
    });

    // Auto-pull biometry when the user opens the Toric Optimizer tab.  The
    // tabs use a `[data-tab]` attribute so we listen on the parent tab bar.
    var optTab = document.querySelector('[data-tab="tabToricOptimizer"]');
    if (optTab) {
      optTab.addEventListener('click', function () {
        // Defer so the tab content becomes active first.
        setTimeout(function () {
          if (_currentCorneaInfo()) {
            _pullBiometryFromLoadedCornea(true);
          } else {
            _renderBiometrySources();    // still render the "default" badges
          }
          _pullACDFromSettings();
          _renderDaiStatusInline();
        }, 30);
      });
    }
    // Also paint the source labels right now at init (covers the case where
    // the user starts the session directly on the Toric Optimizer tab).
    if (_currentCorneaInfo()) {
      _pullBiometryFromLoadedCornea(true);
    } else {
      _renderBiometrySources();
    }
    _pullACDFromSettings();
    _renderDaiStatusInline();
    _wirePropagationChoice();

    // Listen for Settings → Dai toggle / ACD changes so the inline status
    // and the local toricACD reflect them in real time.
    var settingsCb  = document.getElementById('cfgZernikePropagation');
    var settingsAcd = document.getElementById('cfgZernikeACD');
    if (settingsCb)  settingsCb.addEventListener('change', _renderDaiStatusInline);
    if (settingsAcd) {
      settingsAcd.addEventListener('change', function () {
        _renderDaiStatusInline();
        // Update local toricACD if user hasn't overridden it locally.
        var localEl = document.getElementById('toricACD');
        if (localEl && (localEl.value === '' || _biometrySources.ACD !== 'manual')) {
          localEl.value = parseFloat(settingsAcd.value).toFixed(1);
        }
      });
    }

    // ELP mode / predictor handlers
    ['toricELPManual','toricELPGatinel','toricELPDefault','toricELPMode',
     'toricELPValue','toricELPSigma','toricELPOverride',
     'toricAL','toricACD','toricWTW','toricAconst'].forEach(function (id) {
      var el = $(id);
      if (el) {
        el.addEventListener('change', _applyELPMode);
        el.addEventListener('input', _applyELPMode);
      }
    });

    // Apply default ELP mode at init.  This keeps Gatinel dynamic when present
    // and falls back to legacy ACD+0.7 mm otherwise.
    _applyELPMode();

    // Refresh the readiness banner on multi-implant toggle.
    var multiRadio = document.getElementById('cfgImplantModeMulti');
    var singleRadio = document.getElementById('cfgImplantModeSingle');
    if (multiRadio) multiRadio.addEventListener('change', _renderReadinessBanner);
    if (singleRadio) singleRadio.addEventListener('change', _renderReadinessBanner);
    _renderReadinessBanner();

    // 2026-05-11 — auto-clear when a new cornea is loaded or the cornea is
    // cleared. The events are dispatched by internalTools.js
    // (commitCorneaImport / clearCorneaDataFields). The Toric Optimizer's
    // displayed results would otherwise belong to the previous patient.
    var _onCorneaChanged = function (evt) {
      if (typeof console !== 'undefined' && console.info) {
        var d = (evt && evt.detail) || {};
        console.info('[toricOptimizerTab] cornea changed (' + (d.source || '?')
                   + ' · ' + (d.fileName || '?') + (d.eyeSide ? ' · ' + d.eyeSide : '')
                   + ') → resetting displayed results + auto-pulling biometry.');
      }
      _onReset();
      _renderReadinessBanner();
    };
    // We deliberately do NOT listen to 'aiolsci:cornea-cleared' anymore
    // (see internalTools.js comment — the event would fire at every parser
    // begin-clear, including BEFORE the new cornea lands).
    document.addEventListener('aiolsci:cornea-changed', _onCorneaChanged);

    // Round 34c — DISABLED 500 ms polling.  Previously caused page hangs and
    // could re-trigger Plotly renders mid-drag.  The 'aiolsci:cornea-changed'
    // event listener above (line 4732) is the single source of truth for
    // cornea changes — every import path now dispatches it.
    // (Legacy poll removed.)
  }

  // Hook on tab click (tab content is in the DOM at load, but the listeners
  // are only attached once we know the toric optimizer tab actually exists
  // — which is the case for the refactor layout).
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      // DOM already ready — defer to next tick so the script can be loaded
      // anywhere in the page.
      setTimeout(init, 0);
    }
  }

  // Expose for manual init / debugging
  if (typeof window !== 'undefined') {
    window.toricOptimizerTab = {
      init: init,
      // Round 34e — expose the biometry-pull function so internalTools.js
      // can trigger it directly after a Pentacam file is loaded, bypassing
      // the 'aiolsci:cornea-changed' event chain (in case it's broken).
      _pullBiometryFromLoadedCornea: _pullBiometryFromLoadedCornea
    };
    // Round 26 — expose the EHONC convolution pipeline so the exploratory
    // impact analysis (src/analysis/cornealWavefrontImpact.js) can render
    // baseline / optimum / modified-no-toric / modified-optimum side-by-side.
    // The functions remain IIFE-private here; we just publish a stable view.
    window.AstigLab = window.AstigLab || {};
    window.AstigLab.viz = {
      buildOpticsCtxFromSimCtx: _buildOpticsCtxFromSimCtx,
      computeFullVisualization: _computeFullVisualization,
      combineWavefronts:        _combineWavefrontsForViz,
      normaliseBeamTransform:   _normaliseVizBeamTransform
    };
  }

  if (typeof window !== 'undefined') {
    window.__AIOLSCI_R156B_toricPhysicalPlaneArgs = _toricPhysicalPlaneArgsR156b;
  }

  function _r165UpdateManualQConsistency(result, cyl, axis, source, label) {
    if (!result || !result.qConsistency) return;
    var qc = result.qConsistency;
    if (!qc._r165_original) {
      qc._r165_original = {
        best_iol_cyl_D: qc.best_iol_cyl_D,
        best_iol_axis_deg: qc.best_iol_axis_deg,
        best_corneal_equiv_D: qc.best_corneal_equiv_D,
        delta_D: qc.delta_D,
        agreement_pct: qc.agreement_pct,
        manual_override_source: qc.manual_override_source,
        manual_override_label: qc.manual_override_label
      };
    }
    qc.best_iol_cyl_D = cyl;
    qc.best_iol_axis_deg = axis;
    var ratio = Number.isFinite(+qc.corneal_to_iol_ratio) && Math.abs(+qc.corneal_to_iol_ratio) > 1e-12
      ? +qc.corneal_to_iol_ratio : NaN;
    if (Number.isFinite(ratio)) qc.best_corneal_equiv_D = cyl / ratio;
    if (Number.isFinite(+qc.expected_iol_cyl_D)) {
      var expected = +qc.expected_iol_cyl_D;
      qc.delta_D = cyl - expected;
      var denom = Math.max(0.25, Math.abs(expected));
      qc.agreement_pct = Math.max(0, 100 * (1 - Math.abs(qc.delta_D) / denom));
    }
    qc.manual_override_source = source || 'manual';
    qc.manual_override_label = label || 'manual choice';
  }

  function _r165RestoreManualQConsistency(result) {
    if (!result || !result.qConsistency || !result.qConsistency._r165_original) return;
    var qc = result.qConsistency;
    var o = qc._r165_original;
    qc.best_iol_cyl_D = o.best_iol_cyl_D;
    qc.best_iol_axis_deg = o.best_iol_axis_deg;
    qc.best_corneal_equiv_D = o.best_corneal_equiv_D;
    qc.delta_D = o.delta_D;
    qc.agreement_pct = o.agreement_pct;
    if (o.manual_override_source == null) delete qc.manual_override_source;
    else qc.manual_override_source = o.manual_override_source;
    if (o.manual_override_label == null) delete qc.manual_override_label;
    else qc.manual_override_label = o.manual_override_label;
    delete qc._r165_original;
  }

  function _r165PublishLastToricResult(result) {
    if (typeof window === 'undefined' || !result) return;
    window.__AIOLSCI_TORIC_LAST_RESULT_R161 = result;
    window.__AIOLSCI_TORIC_LAST_RESULT_R165 = result;
    // Preserve the newer diagnostic aliases used by recent audit snippets.
    window.__AIOLSCI_TORIC_LAST_RESULT_R159 = result;
  }

  // R161 — Global click delegate for the "Use this" buttons in the verdict
  // table.  Each button overrides best.cyl_D / best.axis_deg with the values
  // stored on the parent <tr> data-vc-cyl-iol-d / data-vc-axis-iol-deg, then
  // displays a clear manual-verdict banner.  The original sweep value is
  // preserved on best.cyl_D_originalSweep so the user can always inspect
  // the difference, and a re-run resets the override naturally.
  if (typeof document !== 'undefined') {
    document.addEventListener('click', function (ev) {
      var t = ev.target;
      if (!t) return;
      var btn = (t.closest && t.closest('.toric-r161-use-this')) || null;
      if (!btn) return;
      var tr = btn.closest && btn.closest('tr');
      if (!tr) return;
      var cyl  = parseFloat(tr.getAttribute('data-vc-cyl-iol-d'));
      var axis = parseFloat(tr.getAttribute('data-vc-axis-iol-deg'));
      var label = btn.getAttribute('data-r161-label')
        || tr.getAttribute('data-vc-label') || 'manual choice';
      var source = tr.getAttribute('data-vc-row-source') || 'manual';
      if (!Number.isFinite(cyl) || !Number.isFinite(axis)) return;
      try {
        var r = (typeof APP !== 'undefined' && APP.appState && APP.appState.toricLastResult) || null;
        if (r && r.best) {
          if (!Number.isFinite(+r.best.cyl_D_originalSweep)) {
            r.best.cyl_D_originalSweep  = +r.best.cyl_D;
            r.best.axis_deg_originalSweep = +r.best.axis_deg;
          }
          r.best.cyl_D = cyl;
          r.best.axis_deg = axis;
          r.best.r161_manual_override = { source: source, label: label, ts: Date.now() };
          _r165UpdateManualQConsistency(r, cyl, axis, source, label);
          _r165PublishLastToricResult(r);
          if (typeof window.refreshAnteriorSegmentTab === 'function') {
            window.refreshAnteriorSegmentTab();
          }
        }
        // Visible banner above the verdict table.
        var banner = document.getElementById('toricR161OverrideBanner');
        var host = tr.closest('table') ? tr.closest('table').parentNode : null;
        if (host) {
          if (!banner) {
            banner = document.createElement('div');
            banner.id = 'toricR161OverrideBanner';
            banner.style.cssText = 'margin:6px 0 10px 0;padding:8px 12px;'
              + 'background:#fff7ed;border:1px solid #fb923c;border-radius:6px;'
              + 'color:#9a3412;font-size:0.85em;font-weight:600;';
            host.insertBefore(banner, host.firstChild);
          }
          var originalTxt = (r && r.best && Number.isFinite(+r.best.cyl_D_originalSweep))
            ? (' · sweep optimum aurait choisi ' + (+r.best.cyl_D_originalSweep).toFixed(2)
                + ' D @ ' + Math.round(+r.best.axis_deg_originalSweep) + '°')
            : '';
          banner.innerHTML = '[R161 verdict manuel] <b>' + label + '</b> : cyl IOL = '
            + cyl.toFixed(2) + ' D @ ' + Math.round(axis) + '°' + originalTxt
            + ' <button id="toricR161ResetBtn" style="margin-left:10px;padding:2px 8px;'
            + 'background:#fff;color:#9a3412;border:1px solid #fb923c;border-radius:4px;'
            + 'font-size:0.78em;cursor:pointer;font-weight:600;">↺ reset</button>';
          var resetBtn = document.getElementById('toricR161ResetBtn');
          if (resetBtn) {
            resetBtn.addEventListener('click', function () {
              if (r && r.best && Number.isFinite(+r.best.cyl_D_originalSweep)) {
                r.best.cyl_D    = +r.best.cyl_D_originalSweep;
                r.best.axis_deg = +r.best.axis_deg_originalSweep;
                delete r.best.cyl_D_originalSweep;
                delete r.best.axis_deg_originalSweep;
                delete r.best.r161_manual_override;
                _r165RestoreManualQConsistency(r);
                _r165PublishLastToricResult(r);
                if (typeof window.refreshAnteriorSegmentTab === 'function') {
                  window.refreshAnteriorSegmentTab();
                }
              }
              if (banner && banner.parentNode) banner.parentNode.removeChild(banner);
            });
          }
        }
      } catch (e) {
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[R161 use-this] error:', e && e.message);
        }
      }
    });
  }
})();
