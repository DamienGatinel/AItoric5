// src/render/canvas2d.js
//
// Extrait de src/app-monolith.js sans modification.
// 11 fonctions (APP=12, DOM=6).
// Doit etre charge APRES app-monolith.js pour que APP, PlotlyLib, les fonctions
// appelees soient definies.

// ============================================================
//  VISUALIZATION
// ============================================================
function drawImage2DCanvas(canvasEl, data, w, h, colormap, vmin, vmax) {
  canvasEl.width = w; canvasEl.height = h;
  const ctx = canvasEl.getContext('2d');
  const imgData = ctx.createImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    let v = data[i];
    if (isNaN(v)) { imgData.data[i * 4 + 3] = 0; continue; }
    const t = (v - vmin) / (vmax - vmin);
    let r, g, b;
    if (colormap === 'gray') { r = g = b = Math.round(t * 255); }
    else if (colormap === 'grayInv') { const v2 = Math.round((1 - t) * 255); r = g = b = v2; }
    else { [r, g, b] = jetColor(t); }
    imgData.data[i * 4] = r; imgData.data[i * 4 + 1] = g; imgData.data[i * 4 + 2] = b; imgData.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(imgData, 0, 0);
}


// ============================================================
//  [PHASE 5a] APP.pentacamStore + APP.appState deplaces vers
//  src/state/appState.js (avec les getters/setters de compat).
//  L'etat est initialise AVANT le code applicatif.
// ============================================================


// ── Multi-implant color palette & helpers ──
const IMPLANT_COLORS = ['#2563eb','#16a34a','#9333ea','#e67e22','#0d9488','#dc2626','#6d4c00','#d946ef','#1e40af','#b91c1c','#065f46','#7c3aed','#ca8a04','#475569','#be185d'];
let _implantIdCounter = 0;
function nextImplantId() { return 'imp_' + (++_implantIdCounter); }
function nextImplantColor() {
  var used = (APP.appState.pentacam.implants || []).map(function(imp) { return imp.color; });
  if (used.length === 0) return IMPLANT_COLORS[0];
  // Pick the palette color most distant from all used colors (simple hex distance)
  function hexToRgb(h) {
    var r = parseInt(h.slice(1,3),16), g = parseInt(h.slice(3,5),16), b = parseInt(h.slice(5,7),16);
    return [r, g, b];
  }
  function colorDist(a, b) {
    var ar = hexToRgb(a), br = hexToRgb(b);
    var dr = ar[0]-br[0], dg = ar[1]-br[1], db = ar[2]-br[2];
    return Math.sqrt(dr*dr + dg*dg + db*db);
  }
  var bestColor = IMPLANT_COLORS[0], bestMinDist = -1;
  for (var ci = 0; ci < IMPLANT_COLORS.length; ci++) {
    var c = IMPLANT_COLORS[ci];
    if (used.indexOf(c) >= 0) continue; // skip already used
    var minD = Infinity;
    for (var ui = 0; ui < used.length; ui++) { minD = Math.min(minD, colorDist(c, used[ui])); }
    if (minD > bestMinDist) { bestMinDist = minD; bestColor = c; }
  }
  return bestColor;
}

// ── Implant color picker (hover palette) ──
var COLOR_PICKER_PALETTE = [
  '#e6194b','#3cb44b','#4363d8','#f58231',
  '#911eb4','#42d4f4','#f032e6','#bfef45',
  '#fabed4','#469990','#dcbeff','#9a6324',
  '#800000','#aaffc3','#808000','#000075'
];

/**
 * Change an implant's color everywhere: store, cached results, UI, plots.
 * @param {string} impId - implant id (e.g. 'imp_1')
 * @param {string} newColor - hex color (e.g. '#dc2626')
 */
function changeImplantColor(impId, newColor) {
  var store = APP.appState.pentacam;
  if (!store) return;
  // 1. Update store
  var imp = store.implants.find(function(i) { return i.id === impId; });
  if (imp) imp.color = newColor;
  // 2. Update cached results in tfStore
  if (APP.appState.tf && APP.appState.tf.results) {
    APP.appState.tf.results.forEach(function(r) {
      if (r.implantId === impId) r.implantColor = newColor;
    });
  }
  // 3. Update cached results in optotypeStore
  if (APP.appState.optotype && APP.appState.optotype.results) {
    APP.appState.optotype.results.forEach(function(r) {
      if (r.implantId === impId) r.implantColor = newColor;
    });
  }
  // 4. Re-render implant list UI
  if (typeof updateImplantInventory === 'function') updateImplantInventory();
  // 5. Re-render through-focus plot & legend
  if (typeof renderThroughFocus === 'function') renderThroughFocus();
  // 6. Re-render optotype matrix
  if (typeof rerenderOptotypeMatrix === 'function' && APP.appState.optotype) rerenderOptotypeMatrix();
  // 7. Update implant toggle buttons in toolbar
  document.querySelectorAll('.tf-imp[data-impid="' + impId + '"]').forEach(function(btn) {
    (/** @type {HTMLElement} */ (btn)).style.borderLeftColor = newColor;
  });
  // R158d — Re-render MTF vs freq tab so its multi-implant legend, swatches
  // and curve hues stay in sync with Through Focus when the user picks a new
  // colour from this picker (or from any other picker — they share the same
  // store.implants[].color + tf.results[].implantColor fields).
  try {
    if (window.mtfVsFreqTab && typeof window.mtfVsFreqTab.render === 'function') {
      window.mtfVsFreqTab.render();
    }
  } catch (_) {}
  // Close any open palette
  _closeImplantColorPicker();
}

var _colorPickerTimeout = null;
var _colorPickerEl = null;

function _closeImplantColorPicker() {
  if (_colorPickerEl && _colorPickerEl.parentNode) {
    _colorPickerEl.parentNode.removeChild(_colorPickerEl);
  }
  _colorPickerEl = null;
}

/**
 * Show a hoverable color palette near a swatch element.
 * @param {HTMLElement} anchor - the swatch span triggering the hover
 * @param {string} impId - implant id
 * @param {string} currentColor - current implant color
 */
function showImplantColorPicker(anchor, impId, currentColor) {
  if (_colorPickerTimeout) { clearTimeout(_colorPickerTimeout); _colorPickerTimeout = null; }
  // If already open for this implant, keep it
  if (_colorPickerEl && _colorPickerEl.dataset.impid === impId) return;
  _closeImplantColorPicker();

  var rect = anchor.getBoundingClientRect();
  var popup = document.createElement('div');
  popup.dataset.impid = impId;
  popup.style.cssText = 'position:fixed;z-index:99999;background:#fff;border:1px solid #ccc;border-radius:6px;'
    + 'box-shadow:0 4px 16px rgba(0,0,0,0.18);padding:6px;display:grid;grid-template-columns:repeat(4,1fr);gap:4px;'
    + 'left:' + Math.min(rect.left, window.innerWidth - 160) + 'px;'
    + 'top:' + (rect.bottom + 4) + 'px;';

  for (var ci = 0; ci < COLOR_PICKER_PALETTE.length; ci++) {
    var c = COLOR_PICKER_PALETTE[ci];
    var swatch = document.createElement('div');
    swatch.style.cssText = 'width:24px;height:24px;border-radius:4px;cursor:pointer;background:' + c + ';'
      + 'border:2px solid ' + (c === currentColor ? '#333' : 'transparent') + ';'
      + 'transition:transform 0.1s;';
    swatch.title = c;
    swatch.dataset.color = c;
    swatch.addEventListener('click', (function(color) {
      return function(e) {
        e.stopPropagation();
        changeImplantColor(impId, color);
      };
    })(c));
    swatch.addEventListener('mouseenter', function() { this.style.transform = 'scale(1.2)'; });
    swatch.addEventListener('mouseleave', function() { this.style.transform = ''; });
    popup.appendChild(swatch);
  }

  // Keep popup open while hovering it or the anchor
  popup.addEventListener('mouseenter', function() {
    if (_colorPickerTimeout) { clearTimeout(_colorPickerTimeout); _colorPickerTimeout = null; }
  });
  popup.addEventListener('mouseleave', function() {
    _colorPickerTimeout = setTimeout(_closeImplantColorPicker, 300);
  });

  document.body.appendChild(popup);
  _colorPickerEl = popup;
}

/**
 * Attach hover-to-pick behaviour to a color swatch element.
 * @param {HTMLElement} el - the swatch span
 * @param {string} impId - implant id
 * @param {string} color - current color
 */
function attachColorPickerHover(el, impId, color) {
  el.style.cursor = 'pointer';
  el.title = 'Change colour';
  el.addEventListener('mouseenter', function() {
    if (_colorPickerTimeout) { clearTimeout(_colorPickerTimeout); _colorPickerTimeout = null; }
    showImplantColorPicker(el, impId, color);
  });
  el.addEventListener('mouseleave', function() {
    _colorPickerTimeout = setTimeout(_closeImplantColorPicker, 400);
  });
}

// Close picker on click outside
document.addEventListener('click', function(e) {
  if (_colorPickerEl && !_colorPickerEl.contains(e.target)) _closeImplantColorPicker();
});

// ── Check if an axis is uniform (without throwing) ──
// Audit A6.5 — moved to src/core/resampling.js. The function below is
// kept as a NO-OP stub : if src/core/resampling.js loads first (which
// it does in the canonical order) the global `axisIsUniform` is
// already defined and this re-declaration shadows it identically. If
// for any reason core/resampling.js hasn't loaded yet, this fallback
// prevents a ReferenceError. Function declarations are hoisted, so
// callers can reach either implementation without ordering surprises.
function axisIsUniform_LEGACY_DUPLICATE(axis, tolerancePct) {
  if (!axis || axis.length < 2) return false;
  var d0 = axis[1] - axis[0];
  if (!Number.isFinite(d0) || Math.abs(d0) < 1e-12) return false;
  for (var i = 2; i < axis.length; i++) {
    var d = axis[i] - axis[i - 1];
    if (!Number.isFinite(d) || d <= 0) return false;
    if (Math.abs(d - d0) / Math.abs(d0) > tolerancePct / 100) return false;
  }
  return true;
}

// ── Resample a 2D wavefront grid onto a regular axis set ──
// Audit A6.5 — primary definition moved to src/core/resampling.js so
// the optics core no longer reverse-depends on the render layer. The
// stub below is kept under a renamed name to make the duplicate
// obvious — it is NEVER called as `resampleToUniformGrid` (the core
// version wins by load order). If it's ever called explicitly via the
// _LEGACY_DUPLICATE name, a console.warn would be advisable.
function resampleToUniformGrid_LEGACY_DUPLICATE(data) {
  var nx = data.nx || data.x.length;
  var ny = data.ny || data.y.length;
  var oldX = data.x, oldY = data.y, oldW = data.w;

  // Build new uniform axes spanning the same range
  var newX = linspace(oldX[0], oldX[nx - 1], nx);
  var newY = linspace(oldY[0], oldY[ny - 1], ny);
  var newW = new Float64Array(nx * ny);

  // Binary search: find index i such that axis[i] <= val < axis[i+1]
  function findBracket(axis, n, val) {
    var lo = 0, hi = n - 2;
    while (lo < hi) {
      var mid = (lo + hi + 1) >> 1;
      if (axis[mid] <= val) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  // Bilinear resampling from non-uniform → uniform using real coordinates
  for (var jy = 0; jy < ny; jy++) {
    var yq = newY[jy];
    // Clamp to old axis range
    if (yq <= oldY[0]) { var iy0 = 0, wy = 0; }
    else if (yq >= oldY[ny - 1]) { var iy0 = ny - 2, wy = 1; }
    else { var iy0 = findBracket(oldY, ny, yq), wy = (yq - oldY[iy0]) / (oldY[iy0 + 1] - oldY[iy0]); }
    var iy1 = iy0 + 1;

    for (var jx = 0; jx < nx; jx++) {
      var xq = newX[jx];
      if (xq <= oldX[0]) { var ix0 = 0, wx = 0; }
      else if (xq >= oldX[nx - 1]) { var ix0 = nx - 2, wx = 1; }
      else { var ix0 = findBracket(oldX, nx, xq), wx = (xq - oldX[ix0]) / (oldX[ix0 + 1] - oldX[ix0]); }
      var ix1 = ix0 + 1;

      var v00 = oldW[iy0 * nx + ix0];
      var v10 = oldW[iy0 * nx + ix1];
      var v01 = oldW[iy1 * nx + ix0];
      var v11 = oldW[iy1 * nx + ix1];

      if (!Number.isFinite(v00) || !Number.isFinite(v10) || !Number.isFinite(v01) || !Number.isFinite(v11)) {
        newW[jy * nx + jx] = NaN;
      } else {
        newW[jy * nx + jx] = v00 * (1 - wx) * (1 - wy) + v10 * wx * (1 - wy) + v01 * (1 - wx) * wy + v11 * wx * wy;
      }
    }
  }

  data.x = newX;
  data.y = newY;
  data.w = newW;
  data.nx = nx;
  data.ny = ny;
  data._resampled = true;
  return data;
}

function normalizeAndValidateImplantGrid(data, label) {
  if (!data) throw new Error('Invalid implant data');
  if (!Number.isFinite(data.diameter) || data.diameter <= 0) throw new Error('Invalid implant diameter');

  // 2026-05-09 — bypass des checks de grille 2D pour le format radial 1D.
  // La carte 2D n'existe pas en mémoire (reconstruite à la volée par
  // sampleImplant) ; la validation .x/.y/.w/uniformity ne s'applique pas.
  if (data.sourceKind === 'implant_radial_1d') {
    if (!data.radial || !data.radial.r_mm || !data.radial.z_um) {
      throw new Error('Implant radial 1D : missing radial.r_mm / radial.z_um');
    }
    if (!Number.isFinite(data.refWavelengthNm)) data.refWavelengthNm = WF_REF_LAMBDA_NM_DEFAULT;
    // Compute coverage from radial profile (fraction of finite z_um samples)
    var nFinite = 0, nTot = data.radial.z_um.length;
    for (var i = 0; i < nTot; i++) if (Number.isFinite(data.radial.z_um[i])) nFinite++;
    data.validPct = 100 * nFinite / Math.max(1, nTot);
    return data;
  }

  if (!data.x || !data.y || !data.w) throw new Error('Invalid implant data');
  // Check uniformity before validation — resample if needed
  var needResample = !axisIsUniform(data.x, 1.0) || !axisIsUniform(data.y, 1.0);
  if (needResample) {
    console.warn((label || 'Implant') + ': non-uniform grid detected — resampling to uniform spacing');
    data = resampleToUniformGrid(data);
    data = attachUniformGridMeta(data);   // always recompute dx/dy/invDx/invDy after resampling
  } else if (!Number.isFinite(data.dx) || !Number.isFinite(data.dy) || !Number.isFinite(data.invDx) || !Number.isFinite(data.invDy)) {
    data = attachUniformGridMeta(data);
  }
  if (!Number.isFinite(data.refWavelengthNm)) data.refWavelengthNm = WF_REF_LAMBDA_NM_DEFAULT;
  if (!data.sourceKind) data.sourceKind = 'implant_wavefront';
  return withIsolatedNodesRepaired(validateImportedWavefrontGrid(data, label || 'Implant wavefront'), label || 'Implant wavefront');
}

function addImplantToStore(data, filename) {
  const store = APP.appState.pentacam;
  /* No hard limit on implant count — user can load as many as needed */
  data = normalizeAndValidateImplantGrid(data, filename || 'Implant wavefront');
  const id = nextImplantId();
  const color = nextImplantColor();
  const name = filename.replace(/\.[^.]+$/, '');
  const entry = {
    id, name, color, data, filename, sizeBytes: 0,
    validation: { validPct: Number.isFinite(data.validPct) ? data.validPct : null, refWavelengthNm: data.refWavelengthNm || null }
  };
  // Auto-rotation: infer rotation policy from wavefront symmetry
  if (typeof inferImplantRotationPolicy === 'function') {
    entry.rotationPolicy = inferImplantRotationPolicy(data, filename);
  }
  store.implants.push(entry);
  // Keep legacy single-implant pointer = first implant
  if (!store.implant) store.implant = data;
  return entry;
}


// ============================================================
//  [PHASE 3v] PLOT FUNCTIONS -> src/render/plots.js (32 fonctions).
// ============================================================

// ============================================================
//  [PHASE 3v] NIGHT DRIVING SCENE — DEDICATED ON-DEMAN -> src/render/nightDrivingScene.js (15 fonctions).
// ============================================================

// ── [PHASE 3w] psfMatrix.js -> src/render/ (7 fonctions) ──

// ── [PHASE 3w] bfs.js -> src/core/ (2 fonctions) ──

// ── [PHASE 3w] corneaVisualization.js -> src/render/ (7 fonctions) ──

