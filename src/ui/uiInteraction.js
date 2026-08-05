// src/ui/uiInteraction.js
//
// Extrait de src/app-monolith.js sans modification.
// 12 fonctions.
// Contient des bindings event top-level (on(...), document.addEventListener, etc.) :
// doit etre charge APRES app-monolith.js pour que APP, PlotlyLib, les fonctions
// appelees soient definies.

// ============================================================
//  UI INTERACTION — sections, reticle, pupil mode
// ============================================================
function toggleWfStep(id) {
  var el = document.getElementById(id);
  if (!el || el.classList.contains('wf-locked')) return;
  el.classList.toggle('wf-collapsed');
  el.classList.toggle('open');
}

function toggleDropZone(id) {
  var el = document.getElementById(id);
  if (!el) return;
  el.style.display = el.style.display === 'none' ? '' : 'none';
}

// Step 4: Toric checkbox/params logic
function onToricEnableChange() {
  var cb = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgToricEnable'));
  /** @type {HTMLElement} */ (document.getElementById('toricSettingsPanel')).style.display = cb && cb.checked ? '' : 'none';
  var notice = /** @type {HTMLElement|null} */ (document.getElementById('toricParamsNotice'));
  if (!cb || !cb.checked || !notice) return;
  notice.style.display = 'none';
}
function onToricParamsChanged() {
  var notice = /** @type {HTMLElement|null} */ (document.getElementById('toricParamsNotice'));
  if (notice) notice.style.display = '';
  // Sync overlay slider values to hidden dedicated analysis inputs
  var frac = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgAstigFrac'));
  var axis = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgAxisMisalign'));
  var hiddenFrac = /** @type {HTMLInputElement|null} */ (document.getElementById('toricCorrectionFrac'));
  var hiddenAxis = /** @type {HTMLInputElement|null} */ (document.getElementById('toricAxisMisalign'));
  if (frac && hiddenFrac) hiddenFrac.value = frac.value;
  if (axis && hiddenAxis) hiddenAxis.value = axis.value;
  // Update axis label
  var lbl = /** @type {HTMLElement|null} */ (document.getElementById('axisAngleLabel'));
  if (lbl && axis) lbl.textContent = parseFloat(axis.value).toFixed(1) + '°';
}

// Step 5: HOA preset/checkbox logic
function onHOAPresetChange() {
  var sel = /** @type {HTMLSelectElement|null} */ (document.getElementById('hoaPreset'));
  if (!sel) return;
  var val = sel.value;
  var customDiv = /** @type {HTMLElement|null} */ (document.getElementById('hoaCustomGroupsDiv'));
  var saTargetDiv = /** @type {HTMLElement|null} */ (document.getElementById('hoaSATargetDiv'));
  if (customDiv) customDiv.style.display = val === 'custom' ? 'block' : 'none';
  if (saTargetDiv) saTargetDiv.style.display = val === 'all_adjust_sa' ? 'flex' : 'none';
}
function onHOAEnableChange() {
  // checkbox just controls whether overlay is added to main simulation
  // preset above is shared by both overlay and dedicated analysis
}

function updateWorkflowSteps() {
  var store = APP.appState.pentacam;
  var hasCornea = !!(store && (store.elevation || store.wavefront));
  var hasImplant = !!(store && (store.implants.length > 0 || store.implant));
  var dataReady = hasCornea && hasImplant;

  // Steps 1 & 2 are always unlocked
  var s1 = document.getElementById('wfStep1');
  var s2 = document.getElementById('wfStep2');
  if (s1) { s1.classList.toggle('wf-done', hasCornea); }
  if (s2) { s2.classList.toggle('wf-done', hasImplant); }

  // Steps 3-6 require both cornea and IOL
  ['wfStep3','wfStep4','wfStep5','wfStep6'].forEach(function(sid) {
    var el = document.getElementById(sid);
    if (el) el.classList.toggle('wf-locked', !dataReady);
  });
}

function toggleSection(id) {
  const el = /** @type {HTMLElement|null} */ (document.getElementById(id));
  if (!el) return;
  const body = /** @type {HTMLElement|null} */ (el.querySelector('.cfg-section-body'));
  el.classList.toggle('open');
  if (body) body.style.display = el.classList.contains('open') ? 'block' : 'none';
}

function parsePupilListText(text, fallback) {
  var raw = String(text || '');
  var matches = raw.match(/\d+(?:[.,]\d+)?/g) || [];
  var vals = matches
    .map(function(s) { return parseFloat(s.replace(',', '.')); })
    .filter(function(v) { return Number.isFinite(v) && v >= 1.0 && v <= 8.0; })
    .map(function(v) { return Math.round(v * 100) / 100; });

  vals = Array.from(new Set(vals)).sort(function(a, b) { return a - b; });
  return vals.length ? vals : fallback.slice();
}

// R204 (AItoric) — Pupil diameter is now Single OR Sweep only. In Sweep mode
// the user picks Min, Max, Step (mm) ; the canonical list consumed downstream
// (#cfgPupils) is auto-rebuilt from these three inputs.
function _r204RebuildSweepList() {
  var elPupils = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgPupils'));
  var elMin   = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgPupilSweepMin'));
  var elMax   = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgPupilSweepMax'));
  var elStep  = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgPupilSweepStep'));
  var elPrev  = /** @type {HTMLElement|null} */ (document.getElementById('cfgPupilSweepPreview'));
  if (!elPupils || !elMin || !elMax || !elStep) return;

  var min = parseFloat(elMin.value);
  var max = parseFloat(elMax.value);
  var step = parseFloat(elStep.value);
  if (!Number.isFinite(min) || !Number.isFinite(max) || !Number.isFinite(step)) return;
  if (min > max) { var tmp = min; min = max; max = tmp; }
  if (step <= 0) step = 0.5;

  var vals = [];
  for (var v = min; v <= max + 1e-6; v += step) {
    vals.push(Math.round(v * 100) / 100);
  }
  // Cap at 12 values to keep runtime sane.
  if (vals.length > 12) vals = vals.slice(0, 12);
  elPupils.value = vals.map(function(x){ return x.toFixed(1); }).join(', ');

  if (elPrev) {
    if (vals.length) {
      elPrev.style.display = '';
      elPrev.textContent = vals.length + ' diameters : ' + elPupils.value + ' mm';
    } else {
      elPrev.style.display = 'none';
    }
  }
}

function togglePupilMode() {
  const modeSel = /** @type {HTMLSelectElement|null} */ (document.getElementById('cfgPupilMode'));
  if (!modeSel) return;

  const mode = modeSel.value;
  const singleWrap = /** @type {HTMLElement|null} */ (document.getElementById('cfgPupilSingleWrap'));
  const sweepWrap  = /** @type {HTMLElement|null} */ (document.getElementById('cfgPupilSweepWrap'));
  const sweepPrev  = /** @type {HTMLElement|null} */ (document.getElementById('cfgPupilSweepPreview'));
  const elPupils   = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgPupils'));
  const elSingle   = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgSinglePupil'));

  if (mode === 'single') {
    if (singleWrap) singleWrap.style.display = 'inline-flex';
    if (sweepWrap)  sweepWrap.style.display  = 'none';
    if (sweepPrev)  sweepPrev.style.display  = 'none';
    // In single mode, #cfgPupils is left untouched ; downstream code reads
    // #cfgSinglePupil first when mode === 'single'.
    if (elPupils && elSingle && elSingle.value) {
      elPupils.value = String(elSingle.value);
    }
  } else { // 'all' (sweep) — or any other legacy value falls through to sweep
    if (singleWrap) singleWrap.style.display = 'none';
    if (sweepWrap)  sweepWrap.style.display  = 'inline-flex';
    _r204RebuildSweepList();
  }
}

// R204 — wire live updates of Min/Max/Step + cfgSinglePupil number input.
document.addEventListener('DOMContentLoaded', function() {
  var ids = ['cfgPupilSweepMin', 'cfgPupilSweepMax', 'cfgPupilSweepStep'];
  ids.forEach(function(id) {
    var el = document.getElementById(id);
    if (el) el.addEventListener('input', _r204RebuildSweepList);
  });
  var singleEl = document.getElementById('cfgSinglePupil');
  if (singleEl) {
    singleEl.addEventListener('input', function() {
      var elPupils = document.getElementById('cfgPupils');
      var modeSel = document.getElementById('cfgPupilMode');
      if (elPupils && modeSel && modeSel.value === 'single' && singleEl.value) {
        elPupils.value = String(singleEl.value);
      }
    });
  }
});

function drawAxisReticle(angleDeg) {
  const c = /** @type {HTMLCanvasElement|null} */ (document.getElementById('axisReticle'));
  if (!c) return;
  const ctx = c.getContext('2d');
  const w = c.width || c.clientWidth || 0;
  const h = c.height || c.clientHeight || 0;
  const cx = w / 2, cy = h / 2;
  const r = Math.max(0, Math.min(w, h) / 2 - 6);
  if (r <= 0) return;
  ctx.clearRect(0, 0, w, h);

  // Outer circle
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, 2*Math.PI);
  ctx.strokeStyle = '#ccc'; ctx.lineWidth = 1.5; ctx.stroke();

  // Tick marks at 1° intervals (exaggerated: 1° real = 36° visual)
  const visualScale = 36; // 5° real → 180° visual = full semicircle
  for (let d = -5; d <= 5; d += 1) {
    const aRad = (d * visualScale) * Math.PI / 180 - Math.PI/2;
    const inner = d % 5 === 0 ? r - 12 : (d % 1 === 0 ? r - 7 : r - 4);
    ctx.beginPath();
    ctx.moveTo(cx + inner * Math.cos(aRad), cy + inner * Math.sin(aRad));
    ctx.lineTo(cx + r * Math.cos(aRad), cy + r * Math.sin(aRad));
    ctx.strokeStyle = d === 0 ? '#0f3460' : '#aaa';
    ctx.lineWidth = d === 0 ? 2 : 1;
    ctx.stroke();
    if (d % 5 === 0 || d % 1 === 0) {
      const lr = r + 1;
      // Labels at ±5 and 0
      if (d === -5 || d === 0 || d === 5) {
        ctx.fillStyle = '#666'; ctx.font = '9px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        const lx = cx + (r + 10) * Math.cos(aRad), ly = cy + (r + 10) * Math.sin(aRad);
        ctx.fillText((d > 0 ? '+' : '') + d + '°', lx, ly);
      }
    }
  }

  // Needle
  const needleRad = (angleDeg * visualScale) * Math.PI / 180 - Math.PI/2;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + (r - 4) * Math.cos(needleRad), cy + (r - 4) * Math.sin(needleRad));
  ctx.strokeStyle = '#e94560'; ctx.lineWidth = 2.5; ctx.lineCap = 'round'; ctx.stroke();

  // Center dot
  ctx.beginPath(); ctx.arc(cx, cy, 3, 0, 2*Math.PI);
  ctx.fillStyle = '#e94560'; ctx.fill();

  // Update label
  const lbl = document.getElementById('axisAngleLabel');
  if (lbl) lbl.textContent = parseFloat(angleDeg).toFixed(1) + '°';
}

function updateAxisReticle() {
  const axisEl = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgAxisMisalign'));
  const v = parseFloatSafe(axisEl ? axisEl.value : '0', 0);
  drawAxisReticle(v);
}

// ============================================================
