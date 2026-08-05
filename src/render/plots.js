// src/render/plots.js
//
// PLOT FUNCTIONS
// Extrait de src/app-monolith.js sans modification.
// 32 fonctions (APP=39, DOM=45).

// ============================================================
//  PLOT FUNCTIONS
// ============================================================
// ── Through-focus store for interactive filtering ──
APP.appState.tf = null;

// ── Helper: read toolbar state for through-focus rendering ──
// ── Single-implant TF palette helpers ──────────────────────────────────
// In single-implant mode we want the different TF MTF frequency curves to
// share the implant's *hue family* (so the chart visually belongs to that
// implant) while staying readable: royal/deep shade for low frequencies,
// mid shade for 50, lighter / slightly shifted shade for 100, etc.
// We purposely do NOT apply this in multi-implant mode — mixing hues
// across implants would be confusing.
function _tfHexToRgb(hex) {
  var m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || '');
  if (!m) return { r: 80, g: 80, b: 80 };
  return { r: parseInt(m[1], 16), g: parseInt(m[2], 16), b: parseInt(m[3], 16) };
}
function _tfRgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  var max = Math.max(r, g, b), min = Math.min(r, g, b);
  var h, s, l = (max + min) / 2;
  if (max === min) {
    h = 0; s = 0;
  } else {
    var d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r)      h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else                h = (r - g) / d + 4;
    h /= 6;
  }
  return { h: h * 360, s: s * 100, l: l * 100 };
}
function _tfHslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360 / 360; s /= 100; l /= 100;
  function hue2rgb(p, q, t) {
    if (t < 0) t += 1; if (t > 1) t -= 1;
    if (t < 1/6) return p + (q - p) * 6 * t;
    if (t < 1/2) return q;
    if (t < 2/3) return p + (q - p) * (2/3 - t) * 6;
    return p;
  }
  var r, g, b;
  if (s === 0) { r = g = b = l; }
  else {
    var q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    var p = 2 * l - q;
    r = hue2rgb(p, q, h + 1/3);
    g = hue2rgb(p, q, h);
    b = hue2rgb(p, q, h - 1/3);
  }
  return { r: Math.round(r * 255), g: Math.round(g * 255), b: Math.round(b * 255) };
}
function _tfRgbToHex(r, g, b) {
  function hh(v) { v = Math.max(0, Math.min(255, v | 0)); var s = v.toString(16); return s.length === 1 ? '0' + s : s; }
  return '#' + hh(r) + hh(g) + hh(b);
}
// Per-frequency (h, s, l) offsets applied to the implant base hue so each
// curve lands on a distinct but related shade.
var _TF_SINGLE_SHADE_OFFSETS = {
  mtf20:  { dh:   0, ds: +12, dl: -22 },  // royal / deep
  mtf50:  { dh:   0, ds:   0, dl:   0 },  // base
  mtf100: { dh:   0, ds: -10, dl: +22 },  // light pastel
  mtfa:   { dh: +22, ds:  +5, dl: -12 },  // neighbouring hue, richer
  strehl: { dh: -28, ds:  -5, dl: +10 },  // neighbour, lighter
  vsotf:  { dh: +40, ds:  -5, dl:  +5 }   // further shift
};
function _tfFreqShadeForImplant(baseColor, freqKey) {
  var off = _TF_SINGLE_SHADE_OFFSETS[freqKey];
  if (!off) return baseColor;
  var rgb = _tfHexToRgb(baseColor);
  var hsl = _tfRgbToHsl(rgb.r, rgb.g, rgb.b);
  // If the base colour is essentially achromatic (grey/black/white) we
  // cannot rotate hue meaningfully — fall back to greyscale lightness steps.
  if (hsl.s < 6) {
    var baseL = hsl.l;
    var greyMap = { mtf20: -22, mtf50: 0, mtf100: +22, mtfa: -12, strehl: +10, vsotf: +5 };
    var dL = (freqKey in greyMap) ? greyMap[freqKey] : 0;
    var gL = Math.max(18, Math.min(82, baseL + dL));
    var rgbG = _tfHslToRgb(0, 0, gL);
    return _tfRgbToHex(rgbG.r, rgbG.g, rgbG.b);
  }
  var h2 = hsl.h + off.dh;
  var s2 = Math.max(18, Math.min(95, hsl.s + off.ds));
  var l2 = Math.max(18, Math.min(82, hsl.l + off.dl));
  var rgb2 = _tfHslToRgb(h2, s2, l2);
  return _tfRgbToHex(rgb2.r, rgb2.g, rgb2.b);
}

function _readTFToolbarState() {
  const activeFreqs = new Set();
  document.querySelectorAll('#tfToolbar .tf-freq.active').forEach(b => activeFreqs.add((/** @type {HTMLElement} */ (b)).dataset.freq));
  const activeModes = new Set();
  document.querySelectorAll('#tfToolbar .tf-mode.active').forEach(b => activeModes.add((/** @type {HTMLElement} */ (b)).dataset.mode));
  const useRadial = !!(document.getElementById('tfRadialToggle') && (/** @type {HTMLElement} */ (document.getElementById('tfRadialToggle'))).classList.contains('active'));
  // R67a \u2014 when active, adds sagittal + tangential curves at each of the
  // three frequencies (mtf{N}_sag and mtf{N}_tan stored in every tfRow since
  // R67). Useful to read the two principal meridians of the MTF ellipse
  // independently, which is what Zemax MTFS / MTFT operands report.
  const useSagTan = !!(document.getElementById('tfSagTanToggle') && (/** @type {HTMLElement} */ (document.getElementById('tfSagTanToggle'))).classList.contains('active'));

  // Use clinical display values from cfg (round numbers in cy/deg mode)
  var _tfCfg = (APP && APP.appState && APP.appState.tf && APP.appState.tf.cfg) || null;
  var _isDeg = _tfCfg && _tfCfg.mtfUnits === 'cydeg';
  var _fd = (_tfCfg && _tfCfg.mtfFreqsDisplay) ? _tfCfg.mtfFreqsDisplay : [20, 50, 100];
  var _mtfaMaxLbl = (_tfCfg && Number.isFinite(_tfCfg.mtfaMaxFreqDisplay))
    ? Math.round(_tfCfg.mtfaMaxFreqDisplay) : 50;
  var _unitLbl = _isDeg ? ' c/deg' : '';   // suffix-only when cy/deg; omit in cy/mm for compactness
  function _lblFreq(prefix, i) { return prefix + ' ' + _fd[i] + _unitLbl; }
  var _mtfaRange = '0\u2013' + _mtfaMaxLbl + (_isDeg ? ' c/deg' : '');

  const freqDefs = [
    { key: 'mtf20',  field: useRadial ? 'mtfr20'  : 'mtf20',  label: useRadial ? _lblFreq('MTFr', 0)  : _lblFreq('MTF', 0),  color: '#1f77b4', multiDash: 'solid' },
    { key: 'mtf50',  field: useRadial ? 'mtfr50'  : 'mtf50',  label: useRadial ? _lblFreq('MTFr', 1)  : _lblFreq('MTF', 1),  color: '#ff7f0e', multiDash: 'dash' },
    { key: 'mtf100', field: useRadial ? 'mtfr100' : 'mtf100', label: useRadial ? _lblFreq('MTFr', 2) : _lblFreq('MTF', 2), color: '#2ca02c', multiDash: 'dot' },
    { key: 'mtfa',   field: 'mtfa',   label: 'MTFa ' + _mtfaRange, color: '#6a1b9a', multiDash: 'longdash' },
    { key: 'strehl', field: 'strehl', label: 'Strehl',   color: '#888', multiDash: 'dashdot' },
    { key: 'vsotf',  field: 'vsotf',  label: 'VSOTF',    color: '#00897b', multiDash: 'longdashdot' },
  ];
  // R67a \u2014 append sag/tan pairs at each frequency when the toggle is on.
  // They follow the same color family as their parent mtf curve but use
  // a lighter shade for sagittal and a darker shade for tangential, with
  // dotted vs solid styling to keep them visually distinct.
  if (useSagTan) {
    freqDefs.push(
      { key: 'mtf20_sag',  field: 'mtf20_sag',  label: _lblFreq('MTF', 0)  + ' sag',  color: '#74a9cf', multiDash: 'solid' },
      { key: 'mtf20_tan',  field: 'mtf20_tan',  label: _lblFreq('MTF', 0)  + ' tan',  color: '#08519c', multiDash: 'dash' },
      { key: 'mtf50_sag',  field: 'mtf50_sag',  label: _lblFreq('MTF', 1)  + ' sag',  color: '#fdae6b', multiDash: 'solid' },
      { key: 'mtf50_tan',  field: 'mtf50_tan',  label: _lblFreq('MTF', 1)  + ' tan',  color: '#a63603', multiDash: 'dash' },
      { key: 'mtf100_sag', field: 'mtf100_sag', label: _lblFreq('MTF', 2) + ' sag',  color: '#74c476', multiDash: 'solid' },
      { key: 'mtf100_tan', field: 'mtf100_tan', label: _lblFreq('MTF', 2) + ' tan',  color: '#006d2c', multiDash: 'dash' }
    );
  }
  const modeDefs = [
    { key: 'base',  src: r => r.tfRows,             suffix: '',            dash: 'solid',        tag: '',      multiWidth: 2.5 },
    { key: 'toric', src: r => r.toric && r.toric.tfRows, suffix: ' — w/o corneal toricity',    dash: 'dash',    tag: '(woCT)',   multiWidth: 1.8 },
    { key: 'optimToric', src: r => r.optimToric && r.optimToric.tfRows, suffix: ' — Optimized toric',  dash: 'longdash', tag: '(Opt)',  multiWidth: 1.8 },
    { key: 'hoa',   src: r => r.hoa && r.hoa.tfRows,     suffix: ' — no HOA', dash: 'longdashdot', tag: '(noH)', multiWidth: 1.3 },
    { key: 'perfect', src: r => r.perfect && r.perfect.tfRows, suffix: ' — Perfect cornea (ISO SA)', dash: 'dot', tag: '(perf)', multiWidth: 1.3 },
  ];

  // R67a — Sag/Tan sub-curves are active by default whenever the toggle is on.
  // They are NOT controlled by the `Freq:` buttons (no per-curve toggle in the
  // toolbar to keep the UI compact). Force their keys into activeFreqs so the
  // render loop picks them up.
  if (useSagTan) {
    activeFreqs.add('mtf20_sag'); activeFreqs.add('mtf20_tan');
    activeFreqs.add('mtf50_sag'); activeFreqs.add('mtf50_tan');
    activeFreqs.add('mtf100_sag'); activeFreqs.add('mtf100_tan');
  }
  return { activeFreqs, activeModes, useRadial, useSagTan, freqDefs, modeDefs };
}

// ── Helper: build explanatory div for through-focus ──
function _buildTFExplanationDiv() {
  const tfExplain = document.createElement('div');
  tfExplain.style.cssText = 'font-size:0.78em;color:#666;line-height:1.5;margin-bottom:10px;padding:8px 12px;background:#f8f9fb;border-radius:6px;border-left:3px solid #1f77b4;';
  // Unit-aware labels using round clinical display values
  var _tfCfg2 = (APP && APP.appState && APP.appState.tf && APP.appState.tf.cfg) || null;
  var _isDeg2 = _tfCfg2 && _tfCfg2.mtfUnits === 'cydeg';
  var _fd2 = (_tfCfg2 && _tfCfg2.mtfFreqsDisplay) ? _tfCfg2.mtfFreqsDisplay : [20, 50, 100];
  var _maxLbl = (_tfCfg2 && Number.isFinite(_tfCfg2.mtfaMaxFreqDisplay)) ? Math.round(_tfCfg2.mtfaMaxFreqDisplay) : 50;
  var _unitLbl = _isDeg2 ? 'c/deg' : 'c/mm';
  tfExplain.innerHTML = '<b>Through-focus MTF</b> plots the optical transfer at a given spatial frequency as a function of object vergence (diopters). '
    + 'Each curve shows how well the eye+IOL system transmits detail at a specific level of fineness: '
    + '<b style="color:#1f77b4;">MTF ' + _fd2[0] + '</b> (' + _fd2[0] + ' ' + _unitLbl + ' \u2248 coarse detail), '
    + '<b style="color:#ff7f0e;">MTF ' + _fd2[1] + '</b> (' + _fd2[1] + ' ' + _unitLbl + ' \u2248 medium detail), '
    + '<b style="color:#2ca02c;">MTF ' + _fd2[2] + '</b> (' + _fd2[2] + ' ' + _unitLbl + ' \u2248 fine detail). '
    + '<b style="color:#6a1b9a;">MTFa</b> is the area under the MTF curve (0\u2013' + _maxLbl + ' ' + _unitLbl + '), summarizing overall contrast transfer. '
    + '<b style="color:#00897b;">VSOTF</b> is an optional neurally weighted OTF metric intended to be closer to perceived quality. '
    + 'A higher peak means sharper vision at that distance; wider peaks indicate greater depth of focus. '
    + 'Dashed curves show toric-corrected <b>(T)</b> and HOA-removed <b>(noH)</b> simulations. '
    + '<span style="color:#999;">Hover over the curve peaks to see exact Far / Intermediate / Near values.</span>';
  return tfExplain;
}

// ── Helper: build warning div if pupils were skipped ──
function _buildTFSkippedPupilsWarning() {
  const _spTF = APP.uiState.skippedPupils;
  if (!_spTF || _spTF.length === 0) return null;

  const skByImp = {};
  for (let si = 0; si < _spTF.length; si++) {
    const sk = _spTF[si];
    const skKey = sk.implant || 'Implant';
    if (!skByImp[skKey]) skByImp[skKey] = [];
    skByImp[skKey].push(sk.pupil.toFixed(1) + ' mm');
  }

  const warnDiv = document.createElement('div');
  warnDiv.style.cssText = 'font-size:0.78em;color:#5d4037;line-height:1.5;margin-bottom:10px;padding:8px 12px;background:#fff8e1;border-radius:6px;border-left:3px solid #f9a825;';
  let warnHtml = '<b style="color:#e65100;">\u26a0 Some pupils were skipped</b> — ';
  warnHtml += 'the IOL wavefront data or the corneal coverage does not extend far enough for these diameters: ';
  for (const wk in skByImp) {
    warnHtml += '<br><span style="font-weight:600;">' + wk + ':</span> ' + skByImp[wk].join(', ');
  }
  warnDiv.innerHTML = warnHtml;
  return warnDiv;
}

// ── Helper: build traces for a single pupil (shared by multi and single paths) ──
function _buildTFTracesForPupil(res, implantIds, implantMap, activeImplants, modeDefs, activeModes, freqDefs, activeFreqs, _findPeaks, _addPeakMarkers, isSingleMode) {
  const traces = [];
  for (const impId of implantIds) {
    if (!activeImplants.has(impId)) continue;
    const pupilRes = res.find(r => r.implantId === impId);
    if (!pupilRes) continue;
    const imp = implantMap[impId];

    for (const md of modeDefs) {
      if (!activeModes.has(md.key)) continue;
      const rows = md.src(pupilRes);
      if (!rows) continue;
      const x = rows.map(r => r.vergence);
      for (const fd of freqDefs) {
        if (!activeFreqs.has(fd.key)) continue;
        const yArr = rows.map(r => r[fd.field]);
        // In single-implant mode, tint each frequency curve with a shade of
        // the implant's hue family so the viewer distinguishes frequencies
        // without loss of the implant's identity. In multi mode we keep the
        // classic imp.color so implants remain the primary colour signal.
        var _curveColor = isSingleMode
          ? _tfFreqShadeForImplant(imp.color, fd.key)
          : imp.color;
        traces.push({
          x, y: yArr,
          name: imp.name + ' — ' + fd.label + md.suffix,
          mode: 'lines',
          line: { color: _curveColor, dash: fd.multiDash, width: md.multiWidth },
          hovertemplate: imp.name + ' ' + fd.label + (md.tag ? ' ' + md.tag : '') + '<br>Vergence: %{x:.2f} D<br>Value: %{y:.3f}<extra></extra>',
          legendgroup: impId,
          showlegend: false,
        });

        if (md.key === 'toric') {
          const tStep = Math.max(1, Math.floor(x.length / 8));
          const tx = [], ty = [], tt = [];
          for (let ti = 0; ti < x.length; ti += tStep) {
            if (Number.isFinite(yArr[ti])) { tx.push(x[ti]); ty.push(yArr[ti]); tt.push('T'); }
          }
          traces.push({
            x: tx, y: ty, text: tt, mode: 'text',
            textfont: { size: 13, color: _curveColor, family: 'sans-serif', weight: 700 },
            showlegend: false, legendgroup: impId, hoverinfo: 'skip',
          });
        }

        _addPeakMarkers(traces, rows, fd.field, _curveColor, md.tag, impId, imp.name + ' ' + fd.label + (md.tag ? ' ' + md.tag : ''));
      }
    }
  }
  return traces;
}

// ── Through-focus fine CSV export ──────────────────────────────────────
// Audit 2026-05-04 — dumps EVERY vergence row computed by sweepThroughFocus
// for all pupils, all implants, and all enabled correction modes. This is
// the raw, point-by-point data used to draw the chart (no smoothing, no
// interpolation). It is the right file to explore notches / discontinuities
// by re-plotting in Excel / Python with finer axis control.
//
// Columns :
//   pupil_mm , implant_id , implant_name , mode , vergence_D ,
//   strehl , vsotf , mtfa ,
//   mtf20 , mtf50 , mtf100 ,
//   mtf20_x , mtf50_x , mtf100_x ,
//   mtf20_y , mtf50_y , mtf100_y ,
//   mtf20_sag , mtf50_sag , mtf100_sag ,
//   mtf20_tan , mtf50_tan , mtf100_tan ,
//   mtfr20 , mtfr50 , mtfr100
//
// 'mode' ∈ { base, toric, hoa, perfect } and rows are kept verbatim from
// tfRows[i] — i.e. one CSV row per vergence step actually computed.
//
// R103 (Benjamin Stern feedback, 2026-05-30) — added explicit X/Y, sag/tan
// columns so the user can compare the meridional MTF independently of the
// radial average. The data is already produced per-vergence by simulation.js
// since R71; this patch just propagates it through the CSV.
function exportThroughFocusFineCSV() {
  var store = (APP && APP.appState && APP.appState.tf) || null;
  if (!store || !Array.isArray(store.results) || store.results.length === 0) {
    alert('No through-focus data available. Run a Through-Focus simulation first.');
    return;
  }
  var cfg = store.cfg || {};
  var stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  var rows = [];
  rows.push('# AIOLSci — Through-focus fine CSV export (raw point-by-point, no smoothing)');
  rows.push('# generated_at=' + stamp);
  rows.push('# vergence_step_D=' + (Number.isFinite(cfg.vergStep) ? cfg.vergStep : '?')
          + '  vergMin=' + (Number.isFinite(cfg.vergMin) ? cfg.vergMin : '?')
          + '  vergMax=' + (Number.isFinite(cfg.vergMax) ? cfg.vergMax : '?'));
  rows.push('# wavelength_nm=' + (Number.isFinite(cfg.wavelength) ? cfg.wavelength : '?')
          + '  polychromatic=' + (cfg.polyEnabled ? 'true' : 'false')
          + '  poly_ref_nm=' + (Number.isFinite(cfg.polyRefWavelengthNm) ? cfg.polyRefWavelengthNm : '?')
          + '  poly_preset=' + (cfg.polyPreset || '?'));
  if (cfg.polyEnabled) {
    // R112 — full polychromatic identity in the metadata so a Zemax-side
    // reviewer can reproduce the spectrum and chromatic focus shifts.
    var _polySpecStr = Array.isArray(cfg.polySpectrum)
      ? cfg.polySpectrum.map(function(line) { return String(line.nm) + ':' + String(line.weight); }).join('|')
      : '?';
    var _polyShiftStr = '?';
    try {
      if (cfg.polyShiftByNm instanceof Map) {
        _polyShiftStr = Array.from(cfg.polyShiftByNm.entries()).sort(function(a,b){ return (+a[0]) - (+b[0]); }).map(function(kv){ return String(kv[0]) + ':' + String(kv[1]); }).join('|');
      } else if (cfg.polyShiftByNm && typeof cfg.polyShiftByNm === 'object') {
        _polyShiftStr = Object.keys(cfg.polyShiftByNm).sort().map(function(k){ return String(k) + ':' + String(cfg.polyShiftByNm[k]); }).join('|');
      }
    } catch (_) {}
    rows.push('# poly_spectrum_nm_weight=' + _polySpecStr);
    rows.push('# poly_focus_shift_D_by_nm=' + _polyShiftStr);
  }
  rows.push('# mtf_freqs_cymm=' + (Array.isArray(cfg.mtfFreqs) ? cfg.mtfFreqs.join('|') : '?'));
  rows.push('# gridN=' + (Number.isFinite(cfg.gridN) ? cfg.gridN : '?')
          + '  padFactor=' + (Number.isFinite(cfg.padFactor) ? cfg.padFactor : '?')
          + '  mtfrAngles=' + (Number.isFinite(cfg.mtfrAngles) ? cfg.mtfrAngles : 64));
  // R108 (audit cornea-only) — extra metadata columns so a Zemax-side
  // reviewer can tell, on each row, what semantics it carries:
  //   is_cornea_only        : 1 if the row is from a cornea-only diagnostic
  //   mtf_axis_mode         : 'st_mean' / 'xy' / 'meridian' / 'radial_only'
  //   mtf_freq_unit         : 'cycles_per_mm_retina' (always, for now)
  //   mtf_tan_deg, mtf_sag_deg, mtf_meridian_ratio
  //   propagation_method    : 'rayslope_full' / 'dai' / 'none'
  //   propagation_distance_mm + _source : the chosen distance and its origin
  //   propagation_has_implant_opd : effective optical flag used by propagation
  //   implant_opd_buffer_present : raw structural flag (zero buffer can be present in cornea-only)
  //   effective_defocus_mode      : 'perPupil' (cornea-only) / 'refPupil' / …
  rows.push('# columns: pupil_mm,implant_id,implant_name,mode,vergence_D,'
          + 'strehl,vsotf,mtfa,mtf20,mtf50,mtf100,'
          + 'mtf20_x,mtf50_x,mtf100_x,mtf20_y,mtf50_y,mtf100_y,'
          + 'mtf20_sag,mtf50_sag,mtf100_sag,mtf20_tan,mtf50_tan,mtf100_tan,'
          + 'mtfr20,mtfr50,mtfr100,'
          + 'is_cornea_only,mtf_axis_mode,mtf_freq_unit,mtf_tan_deg,mtf_sag_deg,mtf_meridian_ratio,'
          + 'propagation_method,propagation_distance_mm,propagation_distance_source,'
          + 'propagation_has_implant_opd,implant_opd_buffer_present,effective_defocus_mode');
  rows.push('pupil_mm,implant_id,implant_name,mode,vergence_D,'
          + 'strehl,vsotf,mtfa,mtf20,mtf50,mtf100,'
          + 'mtf20_x,mtf50_x,mtf100_x,mtf20_y,mtf50_y,mtf100_y,'
          + 'mtf20_sag,mtf50_sag,mtf100_sag,mtf20_tan,mtf50_tan,mtf100_tan,'
          + 'mtfr20,mtfr50,mtfr100,'
          + 'is_cornea_only,mtf_axis_mode,mtf_freq_unit,mtf_tan_deg,mtf_sag_deg,mtf_meridian_ratio,'
          + 'propagation_method,propagation_distance_mm,propagation_distance_source,'
          + 'propagation_has_implant_opd,implant_opd_buffer_present,effective_defocus_mode');

  function _csvNum(v, d) {
    if (!Number.isFinite(v)) return '';
    return v.toFixed(d === undefined ? 6 : d);
  }
  function _csvStr(s) {
    if (s == null) return '';
    var t = String(s);
    if (/[",\n\r]/.test(t)) return '"' + t.replace(/"/g, '""') + '"';
    return t;
  }

  // R109 — each mode owns its own propagation / cornea-only / focus
  // metadata. Exporting only the base result's metadata for every mode
  // made per-mode Zemax comparisons ambiguous.
  var modeDefs = [
    { key: 'base',       src: function(r) { return r.tfRows; },                              owner: function(r) { return r; } },
    { key: 'toric',      src: function(r) { return r.toric      && r.toric.tfRows; },         owner: function(r) { return r.toric; } },
    { key: 'optimToric', src: function(r) { return r.optimToric && r.optimToric.tfRows; },    owner: function(r) { return r.optimToric; } },
    { key: 'hoa',        src: function(r) { return r.hoa        && r.hoa.tfRows; },           owner: function(r) { return r.hoa; } },
    { key: 'perfect',    src: function(r) { return r.perfect    && r.perfect.tfRows; },       owner: function(r) { return r.perfect; } }
  ];

  for (var ri = 0; ri < store.results.length; ri++) {
    var res = store.results[ri];
    var pupilMm = Number(res.pupil);
    for (var mi = 0; mi < modeDefs.length; mi++) {
      var md = modeDefs[mi];
      var tf = md.src(res);
      if (!tf || !tf.length) continue;
      // R109 — metadata belongs to the mode object that produced the tfRows.
      var owner = (typeof md.owner === 'function' && md.owner(res)) || res;
      for (var i = 0; i < tf.length; i++) {
        var t = tf[i];
        rows.push([
          _csvNum(pupilMm, 2),
          _csvStr(res.implantId || ''),
          _csvStr(res.implantName || ''),
          md.key,
          _csvNum(t.vergence, 4),
          _csvNum(t.strehl, 6),
          _csvNum(t.vsotf, 6),
          _csvNum(t.mtfa, 6),
          _csvNum(t.mtf20, 6),
          _csvNum(t.mtf50, 6),
          _csvNum(t.mtf100, 6),
          // R103 — explicit X / Y / sag / tan slices at the same 3 frequencies
          // (data already populated by simulation.js since R71).
          _csvNum(t.mtf20_x, 6),
          _csvNum(t.mtf50_x, 6),
          _csvNum(t.mtf100_x, 6),
          _csvNum(t.mtf20_y, 6),
          _csvNum(t.mtf50_y, 6),
          _csvNum(t.mtf100_y, 6),
          _csvNum(t.mtf20_sag, 6),
          _csvNum(t.mtf50_sag, 6),
          _csvNum(t.mtf100_sag, 6),
          _csvNum(t.mtf20_tan, 6),
          _csvNum(t.mtf50_tan, 6),
          _csvNum(t.mtf100_tan, 6),
          _csvNum(t.mtfr20, 6),
          _csvNum(t.mtfr50, 6),
          _csvNum(t.mtfr100, 6),
          // R108 — per-row Zemax-side metadata. zernikeProp is the cornea-
          // propagation result object attached by simulateResidualCase; on
          // a cornea-only row it carries isCorneaOnly=true.
          (function () {
            var zp = (owner && owner.zernikeProp) || res.zernikeProp || {};
            var isCO = !!(zp.isCorneaOnly) || !!(owner && owner.isCorneaOnly) || !!(res.isCorneaOnly);
            // R110 — keep the effective optical flag and the raw structural
            // flag in separate columns so a Zemax-side reviewer can tell a
            // real IOL from a cornea-only diagnostic carrying a zero buffer.
            var effHasImplantOPD = (zp.hasImplantOPD === true) || (owner && owner.hasImplantOPD === true);
            var rawImplantBufferPresent = (zp.hasImplantOPD_raw === true) || (owner && owner.hasImplantOPD_raw === true);
            return [
              isCO ? '1' : '0',
              _csvStr(t.mtfAxisMode || ''),
              _csvStr(t.mtfFreqUnit || 'cycles_per_mm_retina'),
              _csvNum(t.mtfMeridianTangentialDeg, 4),
              _csvNum(t.mtfMeridianSagittalDeg, 4),
              _csvNum(t.mtfMeridianRatio, 6),
              _csvStr(zp.propagationMethod || zp.method || (zp.propagationEnabled === false ? 'none' : '')),
              _csvNum(zp.propagationDistance_mm, 4),
              _csvStr(zp.propagationDistanceSource || ''),
              effHasImplantOPD ? '1' : '0',
              rawImplantBufferPresent ? '1' : '0',
              isCO ? 'perPupil' : _csvStr((owner && owner.effectiveDefocusMode) || (owner && owner.focusInfo && owner.focusInfo.mode) || (res.focusInfo && res.focusInfo.mode) || '')
            ].join(',');
          })()
        ].join(','));
      }
    }
  }

  var csv = rows.join('\n') + '\n';
  var blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url;
  a.download = 'through_focus_fine_' + stamp + '.csv';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
}

// Expose globally for the toolbar button onclick handler
if (typeof window !== 'undefined') window.exportThroughFocusFineCSV = exportThroughFocusFineCSV;

// ── Helper: collect peak data for table (shared by multi and single paths) ──
function _collectTFPeakData(results, pupil, implantIds, implantMap, activeImplants, modeDefs, activeModes, freqDefs, _findPeaks) {
  const tablePeakData = [];
  for (const impId of implantIds) {
    if (!activeImplants.has(impId)) continue;
    const res = results.find(r => r.pupil === pupil && r.implantId === impId);
    if (!res) continue;
    const imp = implantMap[impId];
    for (const md of modeDefs) {
      if (!activeModes.has(md.key)) continue;
      const rows = md.src(res);
      if (!rows) continue;
      for (const fd of freqDefs) {
        const pks = _findPeaks(rows, fd.field);
        tablePeakData.push({
          impId: impId, impName: imp.name, impColor: imp.color,
          modeKey: md.key, modeTag: md.tag,
          freqKey: fd.key, freqLabel: fd.label,
          farPeak: pks.farPeak, intPeak: pks.intPeak, nearPeak: pks.nearPeak,
        });
      }
    }
  }
  return tablePeakData;
}

// ── Helper: render a single through-focus pupil panel with chart and side table ──
// R173 — Resolve the focusInfo summary for a given pupil out of the TF
// results.  Picks the first finite ΔV across implants for this pupil ;
// if no result carries a "fixed-defocus" focusInfo, returns null.
function _r173FocusInfoForPupil(pupil) {
  try {
    var store = APP && APP.appState && APP.appState.tf;
    if (!store || !Array.isArray(store.results)) return null;
    var refPupil = (store.cfg && Number.isFinite(+store.cfg.defocusRefPupilMm))
      ? +store.cfg.defocusRefPupilMm : 3.0;
    for (var i = 0; i < store.results.length; i++) {
      var r = store.results[i];
      if (!r || Math.abs(r.pupil - pupil) > 1e-6) continue;
      var fi = r.focusInfo;
      if (fi && fi.fixed && Number.isFinite(+fi.approxDeltaD)) {
        return {
          deltaD: +fi.approxDeltaD,
          refPupilMm: refPupil,
          mode: fi.mode || 'refPupil'
        };
      }
    }
    return { deltaD: NaN, refPupilMm: refPupil, mode: 'perPupil' };
  } catch (_) { return null; }
}

// R173 — Shift the x-axis values of every trace by -deltaD so the peak
// at "natural focus" snaps back to 0 D.  Returns a deep-copied trace
// list so the original (unshifted) data stays intact in the store.
function _r173ShiftTracesForAlignment(traces, deltaD) {
  if (!Number.isFinite(deltaD) || Math.abs(deltaD) < 1e-6) return traces;
  return traces.map(function (tr) {
    if (!tr || !Array.isArray(tr.x)) return tr;
    var shifted = tr.x.map(function (v) {
      return (typeof v === 'number' && Number.isFinite(v)) ? v - deltaD : v;
    });
    var out = Object.assign({}, tr, { x: shifted });
    return out;
  });
}

function _renderTFPupilPanel(container, pupil, traces, tablePeakData, title, implantIds, implantMap, activeImplants, freqDefs, activeFreqs, activeModes, hasToric, modeDefs, isSingleMode) {
  const wrapper = document.createElement('div');
  wrapper.style.cssText = 'display:flex;flex-wrap:wrap;align-items:flex-start;gap:12px;margin-bottom:18px;';
  container.appendChild(wrapper);

  const div = document.createElement('div');
  div.style.cssText = 'flex:1 1 65%;min-width:400px;';
  wrapper.appendChild(div);

  // R173 — Pull the focus-info ΔV for this pupil and, when the user has
  // activated the "Align peaks" toggle, shift every trace by ΔV so the
  // natural-focus peak snaps to 0 D.  This affects the display only ;
  // the underlying refPupil simulation data is untouched.
  var _r173FI = _r173FocusInfoForPupil(pupil);
  var _r173AlignActive = !!(typeof window !== 'undefined' && window._tfAlignPeaksR173);
  var _r173ShiftedTraces = (_r173AlignActive && _r173FI && Number.isFinite(_r173FI.deltaD))
    ? _r173ShiftTracesForAlignment(traces, _r173FI.deltaD)
    : traces;

  _safeReact(div, _r173ShiftedTraces, {
    title: title,
    xaxis: { title: T('objectVergence'), autorange: 'reversed' },
    yaxis: { title: T('value'), range: [0, 1] },
    autosize: true,
    height: 450, margin: { t: 50, b: 40, l: 50, r: 20 },
    showlegend: false,
  }, { responsive: true });

  // R173 — ΔV vs reference pupil label, always shown (even at the
  // reference pupil itself where ΔV ≈ 0).  Makes the natural defocus
  // shift between pupils explicit and clinically interpretable.
  if (_r173FI) {
    var label = document.createElement('div');
    label.style.cssText = 'font-size:0.74em; color:#64748b; text-align:center; '
      + 'margin-top:-4px; margin-bottom:6px; font-style:italic; line-height:1.4;';
    if (_r173FI.mode === 'perPupil' || !Number.isFinite(_r173FI.deltaD)) {
      label.innerHTML = '<span style="color:#a16207;">Auto-refocus mode active</span> &mdash; '
        + 'each pupil is independently refocused, peaks artificially aligned.';
    } else {
      var sign = _r173FI.deltaD >= 0 ? '+' : '';
      var tone = Math.abs(_r173FI.deltaD) < 0.05 ? '#15803d'
               : Math.abs(_r173FI.deltaD) < 0.20 ? '#a16207' : '#b91c1c';
      label.innerHTML = '&Delta;V <b style="color:' + tone + ';">'
        + sign + _r173FI.deltaD.toFixed(2) + ' D</b> '
        + 'vs reference pupil <b>' + _r173FI.refPupilMm.toFixed(1) + ' mm</b> &mdash; '
        + 'natural defocus shift at this pupil due to spherical aberration / HOA.'
        + (_r173AlignActive ? ' <span style="color:#0f3460;">[Display shifted to align peaks]</span>' : '');
    }
    div.appendChild(label);
  }

  const sidePanel = document.createElement('div');
  sidePanel.style.cssText = 'flex:0 0 auto;max-width:380px;min-width:200px;display:flex;flex-direction:column;gap:8px;';
  wrapper.appendChild(sidePanel);

  _buildCompactLegend(sidePanel, implantIds, implantMap, activeImplants, freqDefs, activeFreqs, activeModes, hasToric, !isSingleMode);
  _buildMultiTFTable(sidePanel, tablePeakData, freqDefs, activeFreqs, implantIds, implantMap, activeImplants, activeModes, modeDefs);

  return div;
}

// R173 — Build a small toolbar at the top of the TF tab with a single
// toggle that re-aligns every per-pupil curve so their natural-focus
// peak snaps back to 0 D.  The actual simulation still runs in refPupil
// mode ; this is purely a display shortcut for the clinician who wants
// "all pupils on the same focal origin" without losing the underlying
// data.
function _r173BuildAlignPeaksToolbar() {
  var bar = document.createElement('div');
  bar.style.cssText = 'display:flex; align-items:center; gap:10px; margin-bottom:8px; '
    + 'padding:6px 10px; background:#f1f5f9; border:1px solid #cbd5e1; border-radius:5px; font-size:0.78em;';
  var checked = !!(typeof window !== 'undefined' && window._tfAlignPeaksR173);
  bar.innerHTML = '<label style="display:flex; align-items:center; gap:6px; cursor:pointer; color:#0f172a; font-weight:600;">'
    +   '<input type="checkbox" id="tfAlignPeaksToggle"' + (checked ? ' checked' : '') + ' style="cursor:pointer;">'
    +   'Align peaks to 0 D'
    + '</label>'
    + '<span style="color:#64748b; font-style:italic;">'
    +   'Display only &mdash; shifts each curve by &minus;&Delta;V so all pupils share the same focal origin. '
    +   'The simulation still runs in <b>Freeze defocus from reference pupil</b> mode ; ΔV is shown below each chart.'
    + '</span>';
  bar.querySelector('#tfAlignPeaksToggle').addEventListener('change', function (e) {
    if (typeof window !== 'undefined') {
      window._tfAlignPeaksR173 = !!e.target.checked;
    }
    if (typeof renderThroughFocus === 'function') {
      try { renderThroughFocus(); } catch (_) {}
    }
  });
  return bar;
}

function renderThroughFocus() {
  const store = APP.appState.tf;
  if (!store) return;
  const { results, cfg, hasToric, hasHOA, hasPerfect, implantCompare } = store;

  // Read toolbar state
  const { activeFreqs, activeModes, useRadial, freqDefs, modeDefs } = _readTFToolbarState();

  // ── Helpers: find peaks and add markers (need cfg from closure) ──
  function _findPeaks(tfRows, field) {
    var vMin = cfg.vergMin != null ? cfg.vergMin : -5;
    var vMax = cfg.vergMax != null ? cfg.vergMax : 1;
    return pickClinicalPeaksTF(tfRows, field, vMin, vMax);
  }

  function _addPeakMarkers(traces, tfRows, field, color, tag, legendGroup, curveName) {
    var peaks = _findPeaks(tfRows, field);
    var labels = [
      { pk: peaks.farPeak,  lbl: 'Far' },
      { pk: peaks.intPeak,  lbl: 'Intermediate' },
      { pk: peaks.nearPeak, lbl: 'Near' },
    ];
    var mx = [], my = [], mt = [];
    for (var li = 0; li < labels.length; li++) {
      var pk = labels[li].pk;
      if (!pk || !Number.isFinite(pk.value) || pk.value < 0.01) continue;
      mx.push(pk.vergence);
      my.push(pk.value);
      var metricLabel = getThroughFocusFieldLabel(field);
      var hoverTxt = '<b>' + labels[li].lbl + '</b>' + (tag ? ' ' + tag : '') +
        '<br>' + metricLabel + ': <b>' + pk.value.toFixed(3) + '</b>' +
        '<br>Vergence: ' + pk.vergence.toFixed(2) + ' D';
      if (curveName) hoverTxt = '<b>' + curveName + '</b><br>' + hoverTxt;
      mt.push(hoverTxt);
    }
    if (mx.length === 0) return;
    traces.push({
      x: mx, y: my, text: mt,
      mode: 'markers',
      marker: { size: 10, color: color, opacity: 0, line: { width: 0 } },
      hoverinfo: 'text',
      hoverlabel: { bgcolor: color, bordercolor: color, font: { color: '#fff', size: 11 } },
      showlegend: false,
      legendgroup: legendGroup || undefined,
    });
  }

  const container = /** @type {HTMLElement} */ (document.getElementById('plotTF'));
  container.innerHTML = '';

  // Append explanatory text
  container.appendChild(_buildTFExplanationDiv());

  // R173 — Append the Align-peaks toolbar (display-only x-shift).  Shown
  // whether the simulation ran in refPupil mode or perPupil mode ; the
  // ΔV label below each chart adapts accordingly.
  try { container.appendChild(_r173BuildAlignPeaksToolbar()); } catch (_) {}

  // Append warning if pupils were skipped
  const warnDiv = _buildTFSkippedPupilsWarning();
  if (warnDiv) container.appendChild(warnDiv);

  // ── Multi-implant comparison: group by pupil, overlay implants ──
  if (implantCompare) {
    const pupilVals = [...new Set(results.map(r => r.pupil))].sort((a,b) => a - b);
    const implantIds = [];
    const implantMap = {};
    for (const r of results) {
      if (!implantMap[r.implantId]) {
        implantMap[r.implantId] = { name: r.implantName, color: r.implantColor };
        implantIds.push(r.implantId);
      }
    }

    // ── Build implant toggle buttons ──
    const togglesDiv = document.getElementById('tfImplantToggles');
    if (togglesDiv) {
      togglesDiv.style.display = 'flex';
      const existingIds = Array.from(togglesDiv.querySelectorAll('.tf-imp')).map(b => (/** @type {HTMLElement} */ (b)).dataset.impid);
      const needsRebuild = implantIds.length !== existingIds.length || implantIds.some((id,i) => id !== existingIds[i]);
      if (needsRebuild) {
        togglesDiv.innerHTML = '<span style="font-size:0.78em; font-weight:600; color:#555; margin-right:4px;">Implants:</span>';
        for (const impId of implantIds) {
          const imp = implantMap[impId];
          const btn = document.createElement('button');
          btn.className = 'tf-btn tf-imp active';
          btn.dataset.impid = impId;
          btn.style.borderLeft = '5px solid ' + imp.color;
          btn.textContent = imp.name;
          btn.addEventListener('click', function() { btn.classList.toggle('active'); renderThroughFocus(); });
          togglesDiv.appendChild(btn);
        }
      }
    }

    const activeImplants = new Set();
    if (togglesDiv) {
      togglesDiv.querySelectorAll('.tf-imp.active').forEach(b => activeImplants.add((/** @type {HTMLElement} */ (b)).dataset.impid));
    } else {
      implantIds.forEach(id => activeImplants.add(id));
    }

    var _tfPlotDivs = [];
    for (const pupil of pupilVals) {
      // Collect results for this pupil across all implants
      const pupilResults = results.filter(r => r.pupil === pupil);

      // Build traces using shared helper (multi-implant: keep implant hue = colour signal)
      const traces = _buildTFTracesForPupil(pupilResults, implantIds, implantMap, activeImplants, modeDefs, activeModes, freqDefs, activeFreqs, _findPeaks, _addPeakMarkers, false);

      // Collect peak data using shared helper
      const tablePeakData = _collectTFPeakData(results, pupil, implantIds, implantMap, activeImplants, modeDefs, activeModes, freqDefs, _findPeaks);

      // Render pupil panel and collect chart div
      const chartDiv = _renderTFPupilPanel(container, pupil, traces, tablePeakData, 'Through-focus comparison \u2014 ' + pupil.toFixed(1) + ' mm', implantIds, implantMap, activeImplants, freqDefs, activeFreqs, activeModes, hasToric, modeDefs, false);
      _tfPlotDivs.push(chartDiv);

      // v9 Phase B — Readability + letters now live in the dedicated
      // "Reading TF" tab (reliable timing, auto-refresh on both TF & Matrix
      // completion). The inline panel was removed because it rendered
      // before the matrix finished and remained empty.
    }
    // Trigger refresh of the dedicated Reading TF tab once TF data is ready
    if (typeof renderReadingTFTab === 'function') {
      try { renderReadingTFTab(); } catch (e) { console.warn('Reading TF tab refresh error:', e); }
    }
    requestAnimationFrame(function() { _tfPlotDivs.forEach(function(d) { _safePlotResize(d); }); });
    return;
  }

  // Hide implant toggles when in single-implant mode
  var togglesDivSingle = document.getElementById('tfImplantToggles');
  if (togglesDivSingle) { togglesDivSingle.style.display = 'none'; togglesDivSingle.innerHTML = ''; }

  // ── Single implant rendering (harmonized with multi-implant layout) ──
  // Build implantIds / implantMap from the single implant's results
  var singleImplantIds = [];
  var singleImplantMap = {};
  for (const r of results) {
    if (!singleImplantMap[r.implantId]) {
      singleImplantMap[r.implantId] = { name: r.implantName, color: r.implantColor };
      singleImplantIds.push(r.implantId);
    }
  }
  var singleActiveImplants = new Set(singleImplantIds);

  var pupilVals = [...new Set(results.map(r => r.pupil))].sort((a,b) => a - b);
  var _tfSingleDivs = [];

  for (const pupil of pupilVals) {
    // Collect results for this pupil across all implants
    const pupilResults = results.filter(r => r.pupil === pupil);

    // Build traces using shared helper (single-implant: tint each frequency with
    // a shade of the implant's hue — improves distinction between MTF freqs while
    // keeping the chart visually tied to the chosen implant colour).
    const traces = _buildTFTracesForPupil(pupilResults, singleImplantIds, singleImplantMap, singleActiveImplants, modeDefs, activeModes, freqDefs, activeFreqs, _findPeaks, _addPeakMarkers, true);

    // Collect peak data using shared helper
    const tablePeakData = _collectTFPeakData(results, pupil, singleImplantIds, singleImplantMap, singleActiveImplants, modeDefs, activeModes, freqDefs, _findPeaks);

    // Render pupil panel and collect chart div
    const chartDiv = _renderTFPupilPanel(container, pupil, traces, tablePeakData, 'Through-focus \u2014 ' + pupil.toFixed(1) + ' mm', singleImplantIds, singleImplantMap, singleActiveImplants, freqDefs, activeFreqs, activeModes, hasToric, modeDefs, true);
    _tfSingleDivs.push(chartDiv);

    // v9 Phase B — see comment above (single-implant case identical).
  }
  // Trigger refresh of the dedicated Reading TF tab once TF data is ready
  if (typeof renderReadingTFTab === 'function') {
    try { renderReadingTFTab(); } catch (e) { console.warn('Reading TF tab refresh error:', e); }
  }
  requestAnimationFrame(function() { _tfSingleDivs.forEach(function(d) { _safePlotResize(d); }); });
}

// ── SVG line snippet for custom legend ──
function _legendLineSVG(color, dash, widthPx) {
  var w = 24, h = 8, sw = widthPx || 2;
  var dAttr = '';
  if (dash === 'dash') dAttr = ' stroke-dasharray="6,3"';
  else if (dash === 'longdashdot') dAttr = ' stroke-dasharray="8,3,2,3"';
  else if (dash === 'dot') dAttr = ' stroke-dasharray="2,3"';
  else if (dash === 'longdash') dAttr = ' stroke-dasharray="10,4"';
  else if (dash === 'dashdot') dAttr = ' stroke-dasharray="6,3,2,3"';
  return '<svg width="' + w + '" height="' + h + '" style="vertical-align:middle;"><line x1="0" y1="' + (h/2) + '" x2="' + w + '" y2="' + (h/2) + '" stroke="' + color + '" stroke-width="' + sw + '"' + dAttr + '/></svg>';
}

// ── Compact legend for multi-implant TF ──
// Encoding: color=implant, dash=frequency, width=mode (base thick, toric thin+T)
function _buildCompactLegend(wrapper, implantIds, implantMap, activeImplants, freqDefs, activeFreqs, activeModes, hasToric, isMulti) {
  var legDiv = document.createElement('div');
  legDiv.style.cssText = 'font-size:0.65em;line-height:1.6;padding:5px 8px;background:#fafbfc;border:1px solid #e5e7eb;border-radius:5px;';
  wrapper.appendChild(legDiv);

  var showToric = activeModes.has('toric');
  var showHOA = activeModes.has('hoa');
  var showPerfect = activeModes.has('perfect');

  // In single-implant mode we tint the frequency legend lines with the
  // per-freq shade derived from the (unique) implant hue, so the legend
  // matches the plot exactly.
  var _singleImpColor = null;
  if (!isMulti) {
    for (var _si = 0; _si < implantIds.length; _si++) {
      if (activeImplants.has(implantIds[_si])) {
        _singleImpColor = (implantMap[implantIds[_si]] || {}).color || null;
        break;
      }
    }
  }

  var html = '';

  // Section 1: Frequency legend
  html += '<div style="margin-bottom:4px;"><span style="font-weight:700;color:#555;">Frequencies:</span></div>';
  for (var fi = 0; fi < freqDefs.length; fi++) {
    var fd = freqDefs[fi];
    if (!activeFreqs.has(fd.key)) continue;
    var _legColor, _labelColor;
    if (!isMulti && _singleImpColor) {
      _legColor = _tfFreqShadeForImplant(_singleImpColor, fd.key);
      _labelColor = _legColor;
    } else {
      _legColor = '#555';
      _labelColor = '#444';
    }
    html += '<div style="white-space:nowrap;margin-left:4px;">';
    html += _legendLineSVG(_legColor, fd.multiDash, 2) + ' ';
    html += '<span style="color:' + _labelColor + ';font-weight:' + (isMulti ? 'normal' : '600') + ';">' + fd.label + '</span>';
    html += '</div>';
  }

  // Section 2: Implants (color swatches) — only useful in multi mode;
  // in single mode the frequency swatches above already convey the hue.
  if (isMulti) {
    html += '<div style="border-top:1px solid #e5e7eb;margin:4px 0;"></div>';
    html += '<div style="margin-bottom:3px;"><span style="font-weight:700;color:#555;">Implants:</span></div>';
    html += '<div id="_legImplantSwatches"></div>';
  } else {
    html += '<div id="_legImplantSwatches" style="display:none;"></div>';
  }

  // Section 3: Mode encoding (width + markers)
  var modeLines = [];
  if (showToric && hasToric) modeLines.push('Thin line + <b>T</b> = Toric');
  if (showHOA) modeLines.push('Thin line = no HOA');
  if (showPerfect) modeLines.push('Thin line = Perfect cornea');
  if (modeLines.length > 0) {
    html += '<div style="border-top:1px solid #e5e7eb;margin:4px 0;"></div>';
    html += '<div style="color:#888;font-size:0.92em;">' + modeLines.join('<br>') + '</div>';
  }

  legDiv.innerHTML = html;

  // Build implant swatches as DOM elements (so we can attach hover color picker)
  var swatchContainer = legDiv.querySelector('#_legImplantSwatches');
  if (swatchContainer) {
    for (var ii = 0; ii < implantIds.length; ii++) {
      var impId = implantIds[ii];
      if (!activeImplants.has(impId)) continue;
      var imp = implantMap[impId];
      var row = document.createElement('div');
      row.style.cssText = 'white-space:nowrap;margin-left:4px;';
      var swatch = document.createElement('span');
      swatch.style.cssText = 'display:inline-block;width:14px;height:8px;background:' + imp.color + ';border-radius:2px;vertical-align:middle;margin-right:4px;';
      attachColorPickerHover(swatch, impId, imp.color);
      row.appendChild(swatch);
      var nameSpan = document.createElement('span');
      nameSpan.style.cssText = 'color:' + imp.color + ';font-weight:600;';
      nameSpan.textContent = imp.name;
      row.appendChild(nameSpan);
      swatchContainer.appendChild(row);
    }
  }
}

// ── Build summary table for multi-implant TF comparison ──
function _buildMultiTFTable(wrapper, tablePeakData, freqDefs, activeFreqs, implantIds, implantMap, activeImplants, activeModes, modeDefs) {
  if (!tablePeakData.length) return;

  var tableDiv = document.createElement('div');
  tableDiv.style.cssText = 'font-size:0.78em;';

  // Frequency selector
  var selWrap = document.createElement('div');
  selWrap.style.cssText = 'margin-bottom:6px;display:flex;align-items:center;gap:6px;';
  var selLabel = document.createElement('span');
  selLabel.textContent = 'TF peaks for:';
  selLabel.style.cssText = 'font-weight:600;color:#555;font-size:0.92em;';
  selWrap.appendChild(selLabel);
  var sel = document.createElement('select');
  sel.style.cssText = 'font-size:0.92em;padding:2px 6px;border:1px solid #ccc;border-radius:4px;';
  var firstActive = null;
  for (var fi = 0; fi < freqDefs.length; fi++) {
    var opt = document.createElement('option');
    opt.value = freqDefs[fi].key;
    opt.textContent = freqDefs[fi].label;
    if (freqDefs[fi].key === 'mtf50') opt.selected = true;
    sel.appendChild(opt);
    if (!firstActive) firstActive = freqDefs[fi].key;
  }
  // Default to MTF 50 if available
  firstActive = sel.value || firstActive;
  selWrap.appendChild(sel);
  tableDiv.appendChild(selWrap);

  var tblContainer = document.createElement('div');
  tableDiv.appendChild(tblContainer);

  function renderTable(selFreq) {
    // Filter data for selected freq
    var rows = tablePeakData.filter(function(d) { return d.freqKey === selFreq; });
    if (!rows.length) { tblContainer.innerHTML = '<span style="color:#999;">No data</span>'; return; }

    // Find best values per column (far, int, near) for bolding
    var bestFar = -1, bestInt = -1, bestNear = -1;
    for (var ri = 0; ri < rows.length; ri++) {
      if (rows[ri].farPeak && rows[ri].farPeak.value > bestFar) bestFar = rows[ri].farPeak.value;
      if (rows[ri].intPeak && rows[ri].intPeak.value > bestInt) bestInt = rows[ri].intPeak.value;
      if (rows[ri].nearPeak && rows[ri].nearPeak.value > bestNear) bestNear = rows[ri].nearPeak.value;
    }

    var html = '<table style="border-collapse:collapse;width:100%;font-size:0.95em;">';
    html += '<thead><tr style="background:#f0f2f5;">';
    html += '<th style="padding:4px 6px;text-align:left;border-bottom:2px solid #ccc;">Implant</th>';
    html += '<th style="padding:4px 6px;text-align:left;border-bottom:2px solid #ccc;">Mode</th>';
    html += '<th style="padding:4px 4px;text-align:center;border-bottom:2px solid #ccc;">Far</th>';
    html += '<th style="padding:4px 4px;text-align:center;border-bottom:2px solid #ccc;">Inter.</th>';
    html += '<th style="padding:4px 4px;text-align:center;border-bottom:2px solid #ccc;">Near</th>';
    html += '</tr></thead><tbody>';

    var prevImpId = null;
    for (var ri = 0; ri < rows.length; ri++) {
      var d = rows[ri];
      var isNewImp = d.impId !== prevImpId;
      prevImpId = d.impId;
      var borderTop = isNewImp && ri > 0 ? 'border-top:2px solid ' + d.impColor + ';' : '';

      html += '<tr style="' + borderTop + '">';
      // Implant name (only on first row of each implant)
      if (isNewImp) {
        var rowspan = rows.filter(function(r) { return r.impId === d.impId; }).length;
        html += '<td rowspan="' + rowspan + '" style="padding:3px 6px;font-weight:600;border-left:5px solid ' + d.impColor + ';vertical-align:middle;color:' + d.impColor + ';">' + d.impName + '</td>';
      }
      // Mode tag
      var modeLabel = d.modeKey === 'base' ? '\u2014' : d.modeTag;
      html += '<td style="padding:3px 4px;color:#666;">' + modeLabel + '</td>';

      // Far peak
      html += _tfPeakCell(d.farPeak, bestFar);
      // Intermediate peak
      html += _tfPeakCell(d.intPeak, bestInt);
      // Near peak
      html += _tfPeakCell(d.nearPeak, bestNear);

      html += '</tr>';
    }
    html += '</tbody></table>';
    tblContainer.innerHTML = html;
  }

  sel.addEventListener('change', function() { renderTable(sel.value); });
  if (firstActive) renderTable(firstActive);

  wrapper.appendChild(tableDiv);
}

function _tfPeakCell(pk, bestVal) {
  if (!pk || !Number.isFinite(pk.value) || pk.value < 0.005) {
    return '<td style="padding:3px 4px;text-align:center;color:#ccc;">\u2014</td>';
  }
  var isBest = Math.abs(pk.value - bestVal) < 0.005;
  var vTxt = '(' + pk.vergence.toFixed(1) + 'D)';
  var val = pk.value.toFixed(3);
  if (isBest) val = '<b style="color:#065f46;">' + val + '</b>';
  return '<td style="padding:3px 4px;text-align:center;">' + val + ' <span style="font-size:0.82em;color:#999;">' + vTxt + '</span></td>';
}

/**
 * Render Plotly heatmaps of the C × θ score landscape for Toric Max-Optical-Quality results.
 * One panel per (implant, pupil) pair that has a `toricMaxIQ` result. Shows the composite
 * objective (VSOTF + MTFa + EE20, Monte-Carlo robust) as a heatmap, with markers for the
 * Min-WF-RMS baseline (white ×) and the Max-Opt-Q optimum (red ●).
 */
function renderToricMaxIQHeatmaps(results) {
  var container = /** @type {HTMLElement} */ (document.getElementById('toricToleranceHeatmaps'));
  if (!container) return;
  container.innerHTML = '';

  var panels = (results || []).filter(function(r) { return r && r.toricMaxIQ && r.toricMaxIQ.scoreMap; });
  if (!panels.length) { container.style.display = 'none'; return; }
  container.style.display = '';

  // Header + explanation
  var header = document.createElement('div');
  header.style.cssText = 'padding:10px 14px; background:#fff7ed; border:1px solid #fed7aa; border-radius:8px; margin-bottom:12px;';
  header.innerHTML =
    '<div style="font-size:0.95em; font-weight:700; color:#9a3412; margin-bottom:4px;">Toric Max-Optical-Quality — optimization landscape</div>' +
    '<div style="font-size:0.8em; color:#7c2d12; line-height:1.5;">Composite score (VSOTF + MTFa + EE20, Monte-Carlo robust) as a function of corneal cylinder magnitude (D) and axis (°). ' +
    'White × marks the Min-WF-RMS baseline (Zernike fit on cornea); red ● marks the Max-Opt-Q optimum returned by the 2-stage optimizer. ' +
    'Pupils 3.0 / 4.5 mm only. Feed C_optimal into your toric calculator (PEARL DGS/Barrett/Kane/Holladay) for implant-plane conversion.</div>';
  container.appendChild(header);

  panels.forEach(function(res, idx) {
    var sm = res.toricMaxIQ.scoreMap;
    var nC = sm.nC, nT = sm.nT;

    // Reshape objective map [nC × nT] into 2D array for Plotly (row-major: y = C index, x = T index)
    var z = new Array(nC);
    for (var ci = 0; ci < nC; ci++) {
      var row = new Array(nT);
      for (var ti = 0; ti < nT; ti++) row[ti] = sm.objective[ci * nT + ti];
      z[ci] = row;
    }

    var b = res.toricMaxIQ.baseline;
    var o = res.toricMaxIQ.optimal;

    var heatTrace = {
      type: 'heatmap',
      x: sm.gridT,
      y: sm.gridC_D,
      z: z,
      colorscale: 'Viridis',
      colorbar: {
        title: { text: 'Objective<br>(mean − λ·std)', side: 'right', font: { size: 10 } },
        thickness: 14, len: 0.85
      },
      hovertemplate: 'Axis: %{x:.1f}°<br>Cyl: %{y:.3f} D<br>Score: %{z:.4f}<extra></extra>',
      zsmooth: 'best'
    };

    var baselineMarker = {
      type: 'scatter', mode: 'markers+text',
      x: [b.axisDeg], y: [b.C_D],
      marker: { symbol: 'x', color: '#ffffff', size: 14, line: { color: '#000', width: 2 } },
      text: ['baseline'],
      textposition: 'top right',
      textfont: { color: '#ffffff', size: 10, family: 'Arial' },
      hovertemplate: 'Min-WF-RMS baseline<br>C=%{y:.3f} D<br>Axis=%{x:.1f}°<extra></extra>',
      showlegend: false
    };

    var optimumMarker = {
      type: 'scatter', mode: 'markers+text',
      x: [o.axisDeg], y: [o.C_D],
      marker: { symbol: 'circle', color: '#ef4444', size: 13, line: { color: '#fff', width: 2 } },
      text: ['optimum'],
      textposition: 'bottom right',
      textfont: { color: '#fecaca', size: 10, family: 'Arial' },
      hovertemplate: 'Max-Opt-Q optimum<br>C=%{y:.3f} D<br>Axis=%{x:.1f}°<extra></extra>',
      showlegend: false
    };

    var layout = {
      title: {
        text: (res.implantName || 'Implant') + ' — pupil ' + res.pupil.toFixed(1) + ' mm  |  ' +
              'baseline C=' + b.C_D.toFixed(2) + ' D @ ' + b.axisDeg.toFixed(0) + '°  →  ' +
              'optimum C=' + o.C_D.toFixed(2) + ' D @ ' + o.axisDeg.toFixed(0) + '°  ' +
              '(Δobj=' + (o.objective - b.objective >= 0 ? '+' : '') + (o.objective - b.objective).toFixed(4) + ')',
        font: { size: 12 }
      },
      xaxis: { title: { text: 'Axis θ (°)', font: { size: 11 } }, range: [0, 180], dtick: 30 },
      yaxis: { title: { text: 'Corneal cylinder (D)', font: { size: 11 } } },
      margin: { l: 70, r: 70, t: 50, b: 50 },
      height: 340,
      paper_bgcolor: '#fff',
      plot_bgcolor: '#fff'
    };

    var panelDiv = document.createElement('div');
    panelDiv.id = 'toricMaxIQHeatmap_' + idx;
    panelDiv.style.cssText = 'width:100%; margin-bottom:12px; border:1px solid #e4e7ec; border-radius:8px; padding:6px; background:#fff;';
    container.appendChild(panelDiv);

    // GPT13-P2.1 (round-15 GPT-5.5 audit, 2026-05-08) — use _safePlot.
    try {
      if (typeof _safePlot === 'function') {
        _safePlot(panelDiv, [heatTrace, baselineMarker, optimumMarker], layout, { responsive: true, displayModeBar: false });
      } else if (typeof Plotly !== 'undefined' && Plotly && Plotly.newPlot) {
        Plotly.newPlot(panelDiv, [heatTrace, baselineMarker, optimumMarker], layout, { responsive: true, displayModeBar: false });
      } else if (typeof PlotlyLib !== 'undefined' && PlotlyLib && PlotlyLib.newPlot) {
        PlotlyLib.newPlot(panelDiv, [heatTrace, baselineMarker, optimumMarker], layout, { responsive: true, displayModeBar: false });
      } else {
        panelDiv.textContent = 'Heatmap unavailable: Plotly not loaded.';
      }
    } catch (e) {
      panelDiv.textContent = 'Plotly heatmap error: ' + (e && e.message ? e.message : e);
    }
  });
}

function plotThroughFocus(results, cfg, compareMode, hoaMode, perfectMode, implantCompare) {
  // Render Max-IQ heatmap panel (if any result has toricMaxIQ data)
  renderToricMaxIQHeatmaps(results);

  const hasToric = (compareMode || hoaMode || perfectMode) && results.some(r => r.toric);
  const hasOptimToric = results.some(r => r.optimToric);
  const hasHOA = (hoaMode || perfectMode) && results.some(r => r.hoa);
  const hasPerfect = perfectMode && results.some(r => r.perfect);
  var _toricEnEl = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgToricEnable'));
  var compareAstigChecked = _toricEnEl && _toricEnEl.checked;
  APP.appState.tf = { results, cfg, hasToric, hasOptimToric, hasHOA, hasPerfect, implantCompare: !!implantCompare, compareAstigChecked: !!compareAstigChecked };
  APP.allResultsCache = results;

  // Show/hide toolbar and configure available mode buttons
  const toolbar = document.getElementById('tfToolbar');
  toolbar.style.display = '';

  // Update freq button labels using round clinical display values from cfg
  (function _updateTFFreqButtonLabels() {
    var isDeg = cfg && cfg.mtfUnits === 'cydeg';
    var fd = (cfg && cfg.mtfFreqsDisplay) ? cfg.mtfFreqsDisplay : [20, 50, 100];
    var maxLbl = (cfg && Number.isFinite(cfg.mtfaMaxFreqDisplay)) ? Math.round(cfg.mtfaMaxFreqDisplay) : 50;
    var u = isDeg ? 'c/deg' : 'c/mm';
    var b20  = toolbar.querySelector('.tf-freq[data-freq="mtf20"]');
    var b50  = toolbar.querySelector('.tf-freq[data-freq="mtf50"]');
    var b100 = toolbar.querySelector('.tf-freq[data-freq="mtf100"]');
    var bA   = toolbar.querySelector('.tf-freq[data-freq="mtfa"]');
    if (b20)  { b20.textContent  = 'MTF ' + fd[0]; b20.title  = fd[0] + ' ' + u; }
    if (b50)  { b50.textContent  = 'MTF ' + fd[1]; b50.title  = fd[1] + ' ' + u; }
    if (b100) { b100.textContent = 'MTF ' + fd[2]; b100.title = fd[2] + ' ' + u; }
    if (bA) {
      bA.textContent = 'MTFa 0\u2013' + maxLbl;
      bA.title = 'MTFa over 0\u2013' + maxLbl + ' ' + u;
    }
  })();

  // Toric button: show only if data available
  const btnToric = toolbar.querySelector('.tf-mode[data-mode="toric"]');
  btnToric.style.display = hasToric ? '' : 'none';
  if (hasToric) btnToric.classList.add('active');
  else btnToric.classList.remove('active');

  // R152 — Optimized button (Toric Optimizer recommendation): show only if data available
  const btnOptimToric = toolbar.querySelector('.tf-mode[data-mode="optimToric"]');
  if (btnOptimToric) {
    btnOptimToric.style.display = hasOptimToric ? '' : 'none';
    if (hasOptimToric) btnOptimToric.classList.add('active');
    else btnOptimToric.classList.remove('active');
  }

  // HOA button: show only if data available
  const btnHOA = toolbar.querySelector('.tf-mode[data-mode="hoa"]');
  btnHOA.style.display = hasHOA ? '' : 'none';
  if (hasHOA) btnHOA.classList.add('active');
  else btnHOA.classList.remove('active');

    // Perfect button
    const btnPerfect = toolbar.querySelector('.tf-mode[data-mode="perfect"]');
    btnPerfect.style.display = hasPerfect ? '' : 'none';
    if (hasPerfect) btnPerfect.classList.add('active');
    else btnPerfect.classList.remove('active');


  // ALL button: show only if multiple modes
  (/** @type {HTMLElement} */ (document.getElementById('tfShowAll'))).style.display = (hasToric || hasOptimToric || hasHOA || hasPerfect) ? '' : 'none';

  renderThroughFocus();
}

// ── Wire up TF toolbar toggle buttons ──
// (extracted from IIFE so bootstrapApp() can call it)
function setupTFToolbar() {
  const toolbar = document.getElementById('tfToolbar');
  if (!toolbar) return;

  // Frequency buttons: toggle individually
  toolbar.querySelectorAll('.tf-freq').forEach(btn => {
    btn.addEventListener('click', () => {
      btn.classList.toggle('active');
      renderThroughFocus();
    });
  });

  // Mode buttons: toggle individually
  toolbar.querySelectorAll('.tf-mode').forEach(btn => {
    btn.addEventListener('click', () => {
      btn.classList.toggle('active');
      renderThroughFocus();
    });
  });

  // ALL button: activate all visible mode buttons + all freq buttons
  on('tfShowAll', 'click', () => {
    toolbar.querySelectorAll('.tf-freq').forEach(b => b.classList.add('active'));
    toolbar.querySelectorAll('.tf-mode').forEach(b => {
      if ((/** @type {HTMLElement} */ (b)).style.display !== 'none') b.classList.add('active');
    });
    renderThroughFocus();
  });

  // Radial toggle: switches MTF 20/50/100 between XY-mean and radial-mean
  const btnRadial = document.getElementById('tfRadialToggle');
  if (btnRadial) {
    btnRadial.addEventListener('click', () => {
      btnRadial.classList.toggle('active');
      renderThroughFocus();
    });
  }
  // R67a — Sag/Tan toggle : adds 6 extra curves (sag + tan at 20/50/100)
  // for direct comparison to Zemax MTFS / MTFT operands.
  const btnSagTan = document.getElementById('tfSagTanToggle');
  if (btnSagTan) {
    btnSagTan.addEventListener('click', () => {
      btnSagTan.classList.toggle('active');
      renderThroughFocus();
    });
  }
}

function plotWavefrontMaps(results, cfg) {
  const container = document.getElementById('wfContainer');
  container.innerHTML = '';

  // Max pupil determines the largest canvas size; others scale proportionally
  const maxPupil = Math.max(...results.map(r => r.pupil));
  const maxCanvasPx = 240;

  for (const res of results) {
    const gN = res.cfg.gridN;
    const scaledPx = Math.round(maxCanvasPx * res.pupil / maxPupil);

    const title = document.createElement('h3');
    // Phase 2.2 — when Zernike propagation is active, show R_iol next to the
    // entrance-pupil label so the user can read both the requested cornea-plane
    // pupil and the effective IOL-plane pupil (after geometric beam shrinkage,
    // ~13% for typical 43 D / ACD=4 mm in aqueous).
    let _pupilLabel = T('pupil') + ' ' + res.pupil.toFixed(1) + ' mm';
    if (res.zernikeProp && Number.isFinite(res.zernikeProp.R_iol_mm)) {
      _pupilLabel += ' · Dia_IOL = ' + (res.zernikeProp.R_iol_mm * 2).toFixed(2)
        + ' mm (' + res.zernikeProp.shrinkage_pct.toFixed(1) + '%)';
    }
    title.textContent = _pupilLabel;
    title.style.marginTop = '12px';
    container.appendChild(title);
    const row = document.createElement('div');
    row.style.display = 'flex'; row.style.gap = '8px'; row.style.flexWrap = 'wrap';
    row.style.alignItems = 'flex-end';
    container.appendChild(row);

    const maps = [
      { data: res.corneaOPD, label: T('corneaOPD') },
      { data: res.implantOPD, label: T('implantOPD') },
      { data: res.residual, label: T('residualOPD') },
    ];

    if (res.toric)   maps.push({ data: res.toric.corneaOPD,   label: 'Cornea OPD — w/o corneal toricity' });
    if (res.hoa)     maps.push({ data: res.hoa.corneaOPD,     label: 'Cornea OPD — T+HOA' });
    if (res.perfect) maps.push({ data: res.perfect.corneaOPD, label: 'Cornea OPD — Perfect ISO SA' });
    for (const m of maps) {
      let vmax = 0;
      for (let i = 0; i < gN * gN; i++) if (res.mask[i]) { const av = Math.abs(m.data[i]); if (av > vmax) vmax = av; }
      vmax = vmax || 1;
      const maskedData = new Float64Array(gN * gN);
      for (let i = 0; i < gN * gN; i++) maskedData[i] = res.mask[i] ? m.data[i] : NaN;

      const wrap = document.createElement('div');
      wrap.style.textAlign = 'center';
      const lbl = document.createElement('div'); lbl.textContent = m.label; lbl.style.fontSize = '0.85em'; lbl.style.fontWeight = '600';
      const c = document.createElement('canvas');
      c.style.width = scaledPx + 'px';
      c.style.height = scaledPx + 'px';
      c.style.imageRendering = 'pixelated';
      drawImage2DCanvas(c, maskedData, gN, gN, 'jet', -vmax, vmax);
      wrap.appendChild(lbl); wrap.appendChild(c);
      row.appendChild(wrap);
    }
  }
}

// Store for re-rendering optotype matrix with filters
APP.appState.optotype = null;

function toggleMatrixMode(btn, matrixType) {
  btn.classList.toggle('active');
  if (matrixType === 'optotype') rerenderOptotypeMatrix();
  else rerenderPSFMatrix();
}

// Toggle group-by-pupil mode for matrix views
APP.uiState.matrixGroupByPupil = false;
function toggleMatrixGroupByPupil(matrixType) {
  APP.uiState.matrixGroupByPupil = !APP.uiState.matrixGroupByPupil;
  // Update button style for both toolbars
  var btns = document.querySelectorAll('.mat-group-btn');
  btns.forEach(function(b) {
    if (APP.uiState.matrixGroupByPupil) b.classList.add('active');
    else b.classList.remove('active');
  });
  clearMatrixCellCache();
  if (matrixType === 'optotype') rerenderOptotypeMatrix();
  else rerenderPSFMatrix();
}

function getActiveMatrixModes(toolbarId) {
  var modes = new Set();
  document.querySelectorAll('#' + toolbarId + ' .mat-mode.active').forEach(function(b) { modes.add((/** @type {HTMLElement} */ (b)).dataset.mode); });
  return modes;
}

// ── Equivalent distance-monofocal helpers ──
// Default behavior: the clicked surrogate IOL is a *neutral* monofocal targeted
// for distance emmetropia. In the simulator residual space, such an IOL adds only
// paraxial power (absorbed by piston/tilt/defocus fitting), so the displayed blur
// isolates the selected corneal mode.
//
// Optional SA support is kept for future use, but default = 0.00 µm @ 6 mm.
function buildMonofocalIOLWavefront(X, Y, mask, N, pupilRadiusMm, saUm6mm) {
  var coeffAtPupil = saUm6mm * Math.pow((2 * pupilRadiusMm) / 6.0, 4);
  var sqrt5 = Math.sqrt(5);
  var opd = new Float64Array(N);
  for (var i = 0; i < N; i++) {
    if (!mask[i]) continue;
    var rho = Math.min(1, Math.hypot(X[i], Y[i]) / pupilRadiusMm);
    var rho2 = rho * rho;
    opd[i] = coeffAtPupil * sqrt5 * (6 * rho2 * rho2 - 6 * rho2 + 1);
  }
  return opd;
}

function buildEquivalentMonofocalResidual(corneaOPD, X, Y, mask, N, pupilRadiusMm, saUm6mm) {
  if (!corneaOPD) return null;
  var total = new Float64Array(N);
  var useSA = Number.isFinite(saUm6mm) && Math.abs(saUm6mm) > 1e-12 && Number.isFinite(pupilRadiusMm) && pupilRadiusMm > 0;
  var monoWF = useSA ? buildMonofocalIOLWavefront(X, Y, mask, N, pupilRadiusMm, saUm6mm) : null;
  for (var i = 0; i < N; i++) total[i] = corneaOPD[i] + (monoWF ? monoWF[i] : 0);
  var fit = fitPistonTiltDefocus(total, X, Y, mask, N);
  var residual = new Float64Array(N);
  for (var i = 0; i < N; i++) residual[i] = total[i] - fit.fit[i];
  return { residual: residual, coeff: fit.coeff };
}

// ── Cell map / caches for monofocal-equivalent click comparison ──
APP.uiState.matrixCellMap = []; // Array of {x, y, w, h, resIdx, modeKey, vergence, vergIdx}
APP.uiState.monoClickedCells = new Set(); // Set of "resIdx|modeKey|vergIdx" keys for toggled cells
APP.cache.monoResidual = new Map();
APP.uiState.matrixDisplayScaleCache = new Map();

function _monoCellKey(resIdx, modeKey, vergIdx) {
  return resIdx + '|' + modeKey + '|' + vergIdx;
}

function _monoResidualKey(resIdx, modeKey, saUm6) {
  var saKey = Number.isFinite(saUm6) ? saUm6.toFixed(3) : '0.000';
  return resIdx + '|' + modeKey + '|sa=' + saKey;
}

function getEquivalentMonofocalResidualForCell(cell, saUm6) {
  if (!cell || !cell.corneaOPD) return null;
  var rKey = _monoResidualKey(cell.resIdx, cell.modeKey, saUm6);
  if (APP.cache.monoResidual.has(rKey)) return APP.cache.monoResidual.get(rKey);
  var built = buildEquivalentMonofocalResidual(
    cell.corneaOPD,
    cell.gridData.X,
    cell.gridData.Y,
    cell.maskData,
    cell.gN * cell.gN,
    cell.pupilR,
    saUm6
  );
  var residual = built ? built.residual : null;
  if (residual) APP.cache.monoResidual.set(rKey, residual);
  return residual;
}

// Returns the current user-selected IQ metric key for the optotype matrix.
function _matrixIQMetricKey() {
  var el = document.getElementById('matrixIQMetricSelect');
  return (el && el.value) || 'score';
}

/**
 * Given a cell IQ object, return the badge to display for the currently
 * selected metric (or null to skip).
 * Readability score ranges 0..100, others 0..1.
 * For ink leakage, lower is better (colour logic flipped).
 */
function _matrixIQBadgeValue(iq) {
  if (!iq) return null;
  var key = _matrixIQMetricKey();
  var v = iq[key];

  // UX2 (audit 2026-05-06) — when the metric is the final score AND the
  // unified scoreStatus says BLOCKED, surface a "—" badge instead of
  // hiding it. The clinician needs to see *that* the cell is blocked,
  // not silently miss the value. For other metrics (ssim, corr, edge…)
  // the legacy null-on-NaN behaviour is preserved.
  //
  // 2026-05-10 (Phase RQ-A/B) — EXCEPTION : the "calibrated absent"
  // family of blocked_* statuses (blocked_calibrated_unavailable,
  // blocked_no_model, blocked_no_per_stim_model, etc.) does NOT mean
  // the cell is unusable. It means the calibrated branch was empty so
  // we automatically fell back to the heuristic. In that case iq.score
  // carries the heuristic fallback (preserved by RQ-A/B) and we want
  // to DISPLAY that number — not a "—" placeholder. Otherwise the user
  // toggles Calibrated, the R badge disappears even though the
  // underlying value is still available as a heuristic estimate.
  var helpers = (typeof window !== 'undefined') ? window.scoreStatusHelpers : null;
  var status = (helpers && iq.scoreStatus)
                 ? iq.scoreStatus
                 : (helpers ? helpers.deriveFromIq(iq) : null);
  var isBlocked = !!(helpers && status && helpers.isBlocked(status));
  var isFallback = !!(helpers && status && helpers.isFallback(status));
  var CAL_ONLY_BLOCKED_RE = /^(blocked_no_model|blocked_no_per_stim_model|blocked_unvalidated_optics_mode|blocked_calibration_disabled|blocked_calibrated_unavailable)$/;
  var isCalOnlyBlocked = !!(status && CAL_ONLY_BLOCKED_RE.test(status));

  if (key === 'score' && isBlocked && !isCalOnlyBlocked) {
    var sty = helpers.badgeStyle(status);
    return {
      text: '—',
      color: sty.color,
      bgColor: sty.bgColor,
      ringColor: sty.ringColor,
      glyph: sty.glyph,
      key: key,
      scoreStatus: status,
      tooltip: sty.tooltip
    };
  }

  if (!Number.isFinite(v)) return null;

  // Formatting + colour thresholds
  var text, good, mid, higherIsBetter = true;
  if (key === 'score') {
    text = v.toFixed(0);
    good = 80; mid = 60;
  } else if (key === 'inkLeakage' || key === 'haloPenalty') {
    // 0..1, lower = better
    text = v.toFixed(2);
    good = 0.10; mid = 0.25; higherIsBetter = false;
  } else {
    // ssim / corr / contrast / edge / peakRetention — 0..1, higher = better
    text = v.toFixed(2);
    good = 0.80; mid = 0.60;
  }

  var color = '#b91c1c';
  if (higherIsBetter) {
    if (v >= good) color = '#15803d';
    else if (v >= mid) color = '#b45309';
  } else {
    if (v <= good) color = '#15803d';
    else if (v <= mid) color = '#b45309';
  }

  // UX2 — for the score metric, attach status info so the canvas drawer
  // can render a tiny status glyph (●/◐/✕) next to the number, and so
  // hover tooltips can surface the full status label. Other metrics
  // don't carry status info (they're computed regardless of calibration).
  //
  // 2026-05-10 (Phase RQ-I) — The threshold-based colour (green ≥ 80,
  // amber 60-80, red < 60) ALWAYS wins. The score status is conveyed
  // via the glyph (●/◐/✕) and tooltip, not by overriding the number's
  // colour. Earlier behaviour painted Heuristic scores amber even at
  // R=95 (because Heuristic is classified as "fallback" by the helper),
  // which confused the clinician — a near-perfect heuristic R is still
  // good news. Status colouring remains for true BLOCKED states (those
  // already short-circuited to "—" above).
  var out = { text: text, color: color, key: key };
  if (key === 'score' && helpers && status) {
    var sty2 = helpers.badgeStyle(status);
    out.scoreStatus = status;
    out.glyph       = sty2.glyph;
    out.tooltip     = sty2.tooltip;
    // (Color override removed — threshold-based colour always wins.)
  }
  return out;
}

function _matrixIQMetricLabel(key) {
  var isNight = (APP.uiState && APP.uiState.matrixStimulus === 'night');
  var map = {
    score:                    isNight ? 'Night IQ /100' : 'Readability /100',
    ssim:                     'SSIM',
    corr:                     'Shape corr. (NCC)',
    strokeContrastRetention:  'Stroke contrast',
    edgeRetention:            'Edge retention',
    inkLeakage:               'Ink leakage (smear)',
    peakRetention:            'Peak retention',
    haloPenalty:              'Halo penalty'
  };
  return map[key] || key;
}

// Click handler for the optotype matrix canvas — toggles distance-monofocal equivalent
function _onMatrixCanvasClick(evt) {
  var canvas = /** @type {HTMLCanvasElement} */ (document.getElementById('canvasMatrix'));
  if (!canvas || !APP.uiState.matrixCellMap || !APP.appState.optotype) return;
  var rect = canvas.getBoundingClientRect();
  var scaleX = canvas.width / rect.width, scaleY = canvas.height / rect.height;
  var cx = (evt.clientX - rect.left) * scaleX;
  var cy = (evt.clientY - rect.top) * scaleY;

  // Find which cell was clicked
  var cell = null;
  for (var ci = 0; ci < APP.uiState.matrixCellMap.length; ci++) {
    var c = APP.uiState.matrixCellMap[ci];
    if (cx >= c.x && cx < c.x + c.w && cy >= c.y && cy < c.y + c.h) { cell = c; break; }
  }
  if (!cell || !cell.corneaOPD) return; // no mono toggle on perfect row (corneaOPD is null)

  // If the click landed on the IQ score badge (bottom-right corner), do
  // NOT toggle the monofocal equivalent — that area is reserved for the
  // IQ Inspector. We add a small 2 px tolerance.
  var _b = cell._iqBadge;
  if (_b) {
    var _pad = 2;
    if (cx >= _b.x - _pad && cx <= _b.x + _b.w + _pad &&
        cy >= _b.y - _pad && cy <= _b.y + _b.h + _pad) {
      return;
    }
  }

  var key = _monoCellKey(cell.resIdx, cell.modeKey, cell.vergIdx);
  // Toggle: click again to revert
  if (APP.uiState.monoClickedCells.has(key)) {
    APP.uiState.monoClickedCells.delete(key);
  } else {
    APP.uiState.monoClickedCells.add(key);
  }

  // ── In-place redraw of just this one cell ──
  var isMono = APP.uiState.monoClickedCells.has(key);
  var store = APP.appState.optotype;
  var cfg = store.cfg;
  var _monoSASel = /** @type {HTMLSelectElement|null} */ (document.getElementById('monoSASelect'));
  var _monoSAum6 = _monoSASel ? parseFloat(_monoSASel.value) : 0.0;
  var gN = cell.gN, N = gN * gN, m = gN * cfg.padFactor;
  var L = cell.vergence;
  var letter = cell.letter;
  var optCache = APP.cache.matrixCell.optotype;

  // Try cache first (original or mono version, stimulus-aware).
  // NOTE: must use the stimulus *kind* (sloan/etdrs/…) for the suffix to match
  // the one produced by drawRow(); `mode` only carries the coarse tone class.
  var _stimModeClick = (cell.letter && cell.letter.mode) || (APP.uiState && APP.uiState.matrixStimulus) || 'letters';
  var _stimKindClick = (cell.letter && cell.letter.kind) || _stimModeClick;
  var ckSuffix = (isMono ? ('monoeq' + _monoSAum6.toFixed(2)) : '') + '-' + _stimKindClick;
  var ck = cell.ckBase ? matrixCellKey(cell.ckBase.impId, cell.ckBase.pupil, cell.ckBase.mode, L, cfg.logmar + ckSuffix) : null;
  var subCanvas = ck ? optCache.get(ck) : null;

  if (!subCanvas) {
    // Compute the residual for this cell
    var useResidual;
    if (isMono && cell.corneaOPD) {
      useResidual = getEquivalentMonofocalResidualForCell(cell, _monoSAum6) || cell.residualData;
    } else {
      useResidual = cell.residualData;
    }

    // F-P2.3 — surface FFT OOM as user-facing notifyError instead of crash.
    var _clickWS = (typeof createFFTWorkspaceSafe === 'function')
                     ? createFFTWorkspaceSafe(gN, cfg.padFactor, 'matrix click')
                     : createFFTWorkspace(gN, cfg.padFactor);
    if (!_clickWS) return; // OOM — already surfaced via notifyError
    var _clickSupport = prepareOpticsSupport(cell.gridData, cfg, cell.apod, _clickWS);
    var _clickBufs = {
      r2: precomputeR2(cell.gridData.X, cell.gridData.Y, N), W: new Float64Array(N),
      psfPoly: new Float64Array(m * m), tmpResamp: new Float64Array(m * m)
    };
    var psf = computePSFAtVergence(useResidual, cell.gridData, cfg, L, _clickSupport, _clickWS, cell.apod, _clickBufs);
    // Patch v7: background-extended FFT convolution with energy-preserving
    // kernel crop, signed/neural PSF passthrough. See convolvePreviewStimulus.
    var _isNightClick = (_stimModeClick === 'night');
    var _convClick = convolvePreviewStimulus(letter, psf, m, 96, _isNightClick ? 'night' : 'letters');
    var blurred = _convClick.data;
    var bmax = 0;
    for (var i = 0; i < letter.w * letter.h; i++) { var b = blurred[i]; if (b > bmax) bmax = b; }
    var scaleKey = _monoCellKey(cell.resIdx, cell.modeKey, cell.vergIdx);
    var defaultScale = bmax > 0 ? 255 / bmax : 255;
    if (!isMono) APP.uiState.matrixDisplayScaleCache.set(scaleKey, defaultScale);
    // Option A: mono cells auto-normalise on their own bmax for consistent luminance
    var bscale = isMono ? defaultScale : (APP.uiState.matrixDisplayScaleCache.get(scaleKey) || defaultScale);
    subCanvas = /** @type {HTMLCanvasElement} */ (document.createElement('canvas'));
    subCanvas.width = letter.w; subCanvas.height = letter.h;
    var subCtx = subCanvas.getContext('2d');
    var imgData = subCtx.createImageData(letter.w, letter.h);
    for (var i = 0; i < letter.w * letter.h; i++) {
      var _rawCl = Math.max(0, blurred[i]) / (bmax > 0 ? bmax : 1);
      if (_isNightClick) _rawCl = Math.sqrt(_rawCl);
      var v = Math.min(255, Math.round(_rawCl * 255));
      imgData.data[i * 4] = v; imgData.data[i * 4 + 1] = v; imgData.data[i * 4 + 2] = v; imgData.data[i * 4 + 3] = 255;
    }
    subCtx.putImageData(imgData, 0, 0);

    // Compute IQ on the linear arrays for this cell (letters or night)
    try {
      var _iqClickMode = _isNightClick ? 'night' : 'letters';
      // GPT5-P0.1 (round-7 GPT-5.5 audit, 2026-05-07) — pass `_convClick`
      // (the full convolution result) instead of `{ data, w, h }` so
      // `_psfNanRatio` survives to roi.js. Without this, the matrix
      // click on a corrupted-Pentacam cell would compute IQ on a
      // sub-aperture PSF without surfacing BLOCKED_PSF_PARTIAL_COVERAGE.
      var _iqClick = (typeof computeConvolvedImageQuality === 'function')
        ? computeConvolvedImageQuality(letter, _convClick, _iqClickMode)
        : null;
      subCanvas._iqScore = (_iqClick && Number.isFinite(_iqClick.score)) ? _iqClick.score : null;
      subCanvas._iq = _iqClick;
      subCanvas._stimMode = _iqClickMode;
      // Expose l'iq directement sur la cellule pour le IQ Inspector (hover/click)
      if (cell && _iqClick) cell._iq = _iqClick;
    } catch (e) { subCanvas._iqScore = null; }

    if (ck) optCache.set(ck, subCanvas);
  }

  // Draw onto the main canvas in-place
  var ctx = canvas.getContext('2d');
  // Clear cell area first
  ctx.fillStyle = isMono ? '#fff3e0' : (cell.bgColor || '#fff');
  ctx.fillRect(cell.x + 1, cell.y + 1, cell.w - 2, cell.h - 2);
  // Draw the convolved image — aspect-preserving so single-letter stimuli
  // (Sloan / Tumbling E / Landolt C) aren't squashed in wide matrix cells.
  (function drawAspectFit(){
    var dstX = cell.x + 2, dstY = cell.y + 2;
    var dstW = cell.w - 4, dstH = cell.h - 4;
    if (!subCanvas.width || !subCanvas.height) return;
    var srcAR = subCanvas.width / subCanvas.height;
    var dstAR = dstW / dstH;
    var drawW, drawH;
    if (srcAR > dstAR) { drawW = dstW; drawH = drawW / srcAR; }
    else                { drawH = dstH; drawW = drawH * srcAR; }
    var drawX = dstX + (dstW - drawW) / 2;
    var drawY = dstY + (dstH - drawH) / 2;
    ctx.drawImage(subCanvas, drawX, drawY, drawW, drawH);
  })();
  // Label for monofocal cells
  if (isMono) {
    ctx.save();
    ctx.font = 'bold 9px sans-serif';
    ctx.fillStyle = '#e65100';
    ctx.textAlign = 'left';
    ctx.fillText('mono eq', cell.x + 3, cell.y + 10);
    ctx.restore();
  }

  // Readability / IQ badge (bottom-right of the cell) — respects metric selector
  var _showIQC = !document.getElementById('cfgPreviewShowMetrics')
              || !!document.getElementById('cfgPreviewShowMetrics').checked;
  if (_showIQC && subCanvas && subCanvas._iq) {
    var _bC = _matrixIQBadgeValue(subCanvas._iq);
    if (_bC) {
      ctx.save();
      ctx.font = 'bold 10px sans-serif';
      // UX2 — when a status glyph is provided (score metric), prefix it so
      // the clinician sees ●/◐/✕ next to the number. Calibrated cells
      // already carry the highest-confidence colour ; fallback cells get
      // the amber colour from badgeStyle ; blocked cells display "—".
      var _glyph = _bC.glyph || '';
      var _displayText = _glyph ? (_glyph + ' ' + _bC.text) : _bC.text;
      var _wC = ctx.measureText(_displayText).width;
      var _padXC = 3, _bwC = _wC + 2 * _padXC, _bhC = 13.5;
      var _bxC = cell.x + cell.w - _bwC - 3;
      var _byC = cell.y + cell.h - _bhC - 3;
      // Memorise badge bounds on the cell so the IQ Inspector & mono-click
      // handler can detect whether a click landed on the score badge (and
      // therefore should NOT toggle the monofocal equivalent overlay).
      cell._iqBadge = { x: _bxC, y: _byC, w: _bwC, h: _bhC, scoreStatus: _bC.scoreStatus || null };
      // UX2 — tinted background when status carries a non-clean tone, so
      // the cell is visually distinguishable even at a glance. Falls back
      // to the legacy white tooltip-card when no status info is provided.
      ctx.fillStyle = _bC.bgColor || 'rgba(255,255,255,0.88)';
      ctx.strokeStyle = _bC.ringColor || '#e5e7eb';
      ctx.lineWidth = 1;
      if (ctx.roundRect) {
        ctx.beginPath(); ctx.roundRect(_bxC, _byC, _bwC, _bhC, 4); ctx.fill(); ctx.stroke();
      } else {
        ctx.fillRect(_bxC, _byC, _bwC, _bhC);
        ctx.strokeRect(_bxC, _byC, _bwC, _bhC);
      }
      ctx.fillStyle = _bC.color;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(_displayText, _bxC + _bwC / 2, _byC + _bhC / 2 + 0.5);
      ctx.restore();
    }

    // Quality badge (bottom-LEFT) — Q-score v1 (image quality, independent
    // of recognition). Uses the same green/amber/red thresholds as the
    // readability badge for consistent reading. Only drawn when the cell
    // has been (re)scored with the new applyReadabilityWeights.
    // G-P1.1 (GPT-5.5 audit 2026-05-06) — prefer the strict iq.Q
    // (= R_final × cQ post-technicalCap) ; fall back to legacy
    // iq.qualityScore for cells computed before the strict-Q upgrade.
    var _qIQ = subCanvas._iq;
    var _qSrc = (_qIQ && Number.isFinite(_qIQ.Q))
                  ? _qIQ.Q
                  : ((_qIQ && Number.isFinite(_qIQ.qualityScore))
                      ? _qIQ.qualityScore : NaN);
    if (Number.isFinite(_qSrc)) {
      var _qVal = _qSrc;
      var _qText = _qVal.toFixed(0);
      var _qColor = '#b91c1c';
      if (_qVal >= 80) _qColor = '#15803d';
      else if (_qVal >= 60) _qColor = '#b45309';
      ctx.save();
      ctx.font = 'bold 10px sans-serif';
      var _qW = ctx.measureText(_qText).width;
      var _qPadX = 3, _qBw = _qW + 2 * _qPadX, _qBh = 13.5;
      var _qBx = cell.x + 3;
      var _qBy = cell.y + cell.h - _qBh - 3;
      ctx.fillStyle = 'rgba(255,255,255,0.88)';
      ctx.strokeStyle = '#e5e7eb'; ctx.lineWidth = 1;
      if (ctx.roundRect) {
        ctx.beginPath(); ctx.roundRect(_qBx, _qBy, _qBw, _qBh, 4); ctx.fill(); ctx.stroke();
      } else {
        ctx.fillRect(_qBx, _qBy, _qBw, _qBh);
        ctx.strokeRect(_qBx, _qBy, _qBw, _qBh);
      }
      ctx.fillStyle = _qColor;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(_qText, _qBx + _qBw / 2, _qBy + _qBh / 2 + 0.5);
      ctx.restore();
    }

    // Debug overlay : affiche les valeurs brutes de corr/ssim/contrast/edge/smear
    var _debugChk = document.getElementById('cfgPreviewDebugMetrics');
    if (_debugChk && _debugChk.checked) {
      var _dq = subCanvas._iq;
      ctx.save();
      ctx.font = '8px monospace';
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.strokeStyle = '#fb923c'; ctx.lineWidth = 1;
      function _fmt(v) { return Number.isFinite(v) ? v.toFixed(2) : '—'; }
      var lines = [
        'cor=' + _fmt(_dq.corr),
        'ssm=' + _fmt(_dq.ssim),
        'ctr=' + _fmt(_dq.strokeContrastRetention),
        'edg=' + _fmt(_dq.edgeRetention),
        'lk=' + _fmt(_dq.inkLeakage)
      ];
      var _lh = 9;
      var _maxW = 0;
      for (var _li = 0; _li < lines.length; _li++) {
        var _w = ctx.measureText(lines[_li]).width;
        if (_w > _maxW) _maxW = _w;
      }
      var _bw = _maxW + 6, _bh = lines.length * _lh + 4;
      var _bx = cell.x + 3, _by = cell.y + 3;
      ctx.fillRect(_bx, _by, _bw, _bh);
      ctx.strokeRect(_bx, _by, _bw, _bh);
      ctx.fillStyle = '#7c2d12';
      ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      for (var _i = 0; _i < lines.length; _i++) {
        ctx.fillText(lines[_i], _bx + 3, _by + 2 + _i * _lh);
      }
      ctx.restore();
    }
  }
}


