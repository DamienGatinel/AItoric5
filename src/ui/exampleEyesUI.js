// src/ui/exampleEyesUI.js
//
// Extrait de src/app-monolith.js sans modification.
// 31 fonctions (APP=17, DOM=74).
// Doit etre charge APRES app-monolith.js pour que APP, PlotlyLib, les fonctions
// appelees soient definies.

// ============================================================
//  CSV PARSERS
// ============================================================
// ── [PHASE 4c] Pentacam parser deplace vers src/io/pentacamParser.js ──


// ============================================================
//  [PHASE 4a] EXAMPLE_*_DATA (8 arrays, ~9.17 MB) deplacees vers
//  src/data/exampleEyesData.js. Restent accessibles globalement
//  car declarees en var au niveau top.
// ============================================================




// Decoder for compact eye format
function decodeCompactEye(eye) {
  if (!eye.f || !eye.b) throw new Error('Invalid compact eye data');
  
  function decodeSection(section) {
    const nx = section.nx, ny = section.ny;
    if (nx !== 141 || ny !== 141) throw new Error('Expected 141x141 grid');
    
    // Parse compact format: rows separated by |, each row: iy,xStart,v1,v2,...
    const rowStrs = section.d.split('|');
    const z = new Float64Array(ny * nx);
    z.fill(NaN);
    
    for (let rowStr of rowStrs) {
      if (!rowStr.trim()) continue;
      const parts = rowStr.split(',');
      const iy = parseInt(parts[0]);
      const xStart = parseInt(parts[1]);
      if (isNaN(iy) || isNaN(xStart)) continue;
      
      for (let i = 2; i < parts.length; i++) {
        const v = parts[i];
        if (v === '') continue;
        const val = parseFloat(v);
        if (!isNaN(val)) {
          const ix = xStart + (i - 2);
          if (ix >= 0 && ix < nx) {
            z[iy * nx + ix] = val; // microns (0.1µm precision)
          }
        }
      }
    }
    
    // Create coordinate arrays: -7.0 to 7.0 mm in 0.1 mm steps (141 points)
    const x = new Float64Array(nx);
    const y = new Float64Array(ny);
    for (let i = 0; i < nx; i++) x[i] = -7.0 + i * 0.1;
    for (let i = 0; i < ny; i++) y[i] = -7.0 + i * 0.1;
    
    const grid = { x, y, z, nx, ny };
    return attachUniformGridMeta(grid);
  }
  
  const front = decodeSection(eye.f);
  const backRelFront = decodeSection(eye.b);

  // Decode pre-computed curvature map if present
  var curvatureMap = null;
  if (eye.c && eye.c.d) {
    var cNx = eye.c.nx || 141, cNy = eye.c.ny || 141;
    var cRows = eye.c.d.split('|');
    var cK = new Float64Array(cNy * cNx);
    cK.fill(NaN);
    var cKmin = 1e9, cKmax = -1e9;
    for (var ci = 0; ci < cRows.length; ci++) {
      if (!cRows[ci].trim()) continue;
      var cParts = cRows[ci].split(',');
      var cIy = parseInt(cParts[0]);
      var cXs = parseInt(cParts[1]);
      if (isNaN(cIy) || isNaN(cXs)) continue;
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
    // Compute K_center (average within r<0.5mm)
    var kcSum = 0, kcCnt = 0;
    for (var kiy = 0; kiy < cNy; kiy++) {
      for (var kix = 0; kix < cNx; kix++) {
        var kkv = cK[kiy * cNx + kix];
        if (isNaN(kkv)) continue;
        var kxx = -7.0 + kix * 0.1, kyy = -7.0 + kiy * 0.1;
        if (Math.sqrt(kxx*kxx + kyy*kyy) <= 0.5) { kcSum += kkv; kcCnt++; }
      }
    }
    curvatureMap = { K: cK, Kmin: cKmin, Kmax: cKmax, K_center: kcCnt > 0 ? kcSum/kcCnt : NaN, nx: cNx, ny: cNy };
  }

  return { front, backRelFront, back: null, curvatureMap: curvatureMap };
}

// ── Sagittal (axial) curvature from elevation via gradient ──
// K_sag = (n_k-1) * sqrt(p²+q²) / (r * sqrt(1+p²+q²))
// where p=dz/dx, q=dz/dy (slopes in mm/mm), r=distance from apex
// Returns {K: Float64Array, Kmin, Kmax, K_center, nx, ny}
// Pentacam-style colormap (jet variant): purple → blue → cyan → green → yellow → orange → red → dark
// Pentacam standard curvature color scale (fixed, absolute K in diopters)
var PENTACAM_CUR_STOPS = [
  [10.0, 128,0,128], [15.0, 160,32,160], [20.0, 140,20,140], [25.0, 110,10,130],
  [30.0, 80,0,120], [31.0, 60,0,140], [32.0, 50,0,170], [33.0, 30,0,200],
  [34.0, 0,0,210], [35.0, 0,20,220], [36.0, 0,50,230], [37.0, 0,80,230],
  [38.0, 0,110,230], [39.0, 0,150,240], [40.0, 0,190,240], [41.0, 0,210,210],
  [42.0, 0,200,120], [43.0, 80,220,0], [44.0, 160,230,0], [45.0, 230,230,0],
  [46.0, 245,220,0], [48.0, 240,180,0], [50.0, 235,140,0], [55.0, 220,100,0],
  [60.0, 210,60,0], [65.0, 200,30,0], [70.0, 190,0,0], [75.0, 170,0,0],
  [80.0, 150,10,10], [85.0, 130,15,15], [90.0, 110,20,20]
];
function pentacamCurvatureColor(K) {
  var stops = PENTACAM_CUR_STOPS;
  if (K <= stops[0][0]) return [stops[0][1], stops[0][2], stops[0][3]];
  if (K >= stops[stops.length-1][0]) return [stops[stops.length-1][1], stops[stops.length-1][2], stops[stops.length-1][3]];
  for (var i = 0; i < stops.length - 1; i++) {
    if (K >= stops[i][0] && K <= stops[i+1][0]) {
      var t = (K - stops[i][0]) / (stops[i+1][0] - stops[i][0]);
      return [
        Math.round(stops[i][1] + t * (stops[i+1][1] - stops[i][1])),
        Math.round(stops[i][2] + t * (stops[i+1][2] - stops[i][2])),
        Math.round(stops[i][3] + t * (stops[i+1][3] - stops[i][3]))
      ];
    }
  }
  return [128, 128, 128];
}


// Show enlarged curvature map in a popup overlay
function showEnlargedCurvatureMap(eyeId) {
  var existing = document.getElementById('sagMapOverlay');
  if (existing) existing.remove();

  var eyeData = EXAMPLE_EYES_DATA.find(function(e) { return e.id === eyeId; });
  if (!eyeData) return;

  // Decode curvature map from compact 'c' section
  var cm = null;
  if (eyeData.c && eyeData.c.d) {
    var cNx = eyeData.c.nx || 141, cNy = eyeData.c.ny || 141;
    var cRows = eyeData.c.d.split('|');
    var cK = new Float64Array(cNy * cNx); cK.fill(NaN);
    var cKmin = 1e9, cKmax = -1e9;
    for (var ci = 0; ci < cRows.length; ci++) {
      if (!cRows[ci].trim()) continue;
      var cParts = cRows[ci].split(',');
      var cIy = parseInt(cParts[0]), cXs = parseInt(cParts[1]);
      for (var cj = 2; cj < cParts.length; cj++) {
        if (cParts[cj] === '') continue;
        var ckv = parseFloat(cParts[cj]);
        if (!isNaN(ckv)) {
          var cIx = cXs + (cj - 2);
          if (cIx >= 0 && cIx < cNx) { cK[cIy * cNx + cIx] = ckv; if (ckv < cKmin) cKmin = ckv; if (ckv > cKmax) cKmax = ckv; }
        }
      }
    }
    var kcSum = 0, kcCnt = 0;
    for (var kiy = 0; kiy < cNy; kiy++) for (var kix = 0; kix < cNx; kix++) {
      var kkv = cK[kiy*cNx+kix]; if (isNaN(kkv)) continue;
      var kxx = -7+kix*0.1, kyy = -7+kiy*0.1;
      if (Math.sqrt(kxx*kxx+kyy*kyy) <= 0.5) { kcSum += kkv; kcCnt++; }
    }
    cm = { K: cK, Kmin: cKmin, Kmax: cKmax, K_center: kcCnt > 0 ? kcSum/kcCnt : NaN, nx: cNx, ny: cNy };
  }
  if (!cm) return;

  // Create overlay
  var overlay = document.createElement('div');
  overlay.id = 'sagMapOverlay';
  overlay.style.cssText = 'position:fixed;top:0;left:0;width:100vw;height:100vh;background:rgba(0,0,0,0.55);z-index:10000;display:flex;align-items:center;justify-content:center;';
  overlay.addEventListener('click', function(ev) { if (ev.target === overlay) overlay.remove(); });

  var panel = document.createElement('div');
  panel.style.cssText = 'background:#fff;border-radius:12px;padding:20px;box-shadow:0 8px 32px rgba(0,0,0,0.3);max-width:400px;text-align:center;position:relative;';

  // Close button
  var closeBtn = document.createElement('div');
  closeBtn.textContent = '\u00d7';
  closeBtn.style.cssText = 'position:absolute;top:8px;right:12px;font-size:1.5em;cursor:pointer;color:#888;line-height:1;';
  closeBtn.onclick = function() { overlay.remove(); };
  panel.appendChild(closeBtn);

  // Title
  var title = document.createElement('div');
  title.style.cssText = 'font-weight:700;font-size:1.1em;color:#0f3460;margin-bottom:8px;';
  title.textContent = eyeData.l + ' — Sagittal Curvature';
  panel.appendChild(title);

  // Large canvas
  var canvas = document.createElement('canvas');
  canvas.style.cssText = 'border-radius:50%;display:block;margin:0 auto;';
  panel.appendChild(canvas);
  renderCurvatureThumbFromMap(canvas, cm, 280);

  // Stats
  var stats = document.createElement('div');
  stats.style.cssText = 'margin-top:10px;font-size:0.82em;color:#555;display:flex;justify-content:center;gap:16px;';
  stats.innerHTML =
    '<span><b>Kmin:</b> ' + cm.Kmin.toFixed(2) + ' D</span>' +
    '<span><b>Kmax:</b> ' + cm.Kmax.toFixed(2) + ' D</span>' +
    '<span><b>K center:</b> ' + cm.K_center.toFixed(2) + ' D</span>' +
    '<span><b>\u0394K:</b> ' + (cm.Kmax - cm.Kmin).toFixed(2) + ' D</span>';
  panel.appendChild(stats);

  // "Use this eye" button
  var btn = document.createElement('button');
  btn.textContent = 'Use this cornea';
  btn.style.cssText = 'margin-top:12px;padding:8px 24px;border:none;border-radius:6px;background:#0f3460;color:#fff;font-weight:600;cursor:pointer;font-size:0.9em;';
  btn.onclick = function() { loadExampleEye(eyeId); overlay.remove(); };
  panel.appendChild(btn);

  overlay.appendChild(panel);
  document.body.appendChild(overlay);
}

// ── Enlarged wavefront map overlay (OPDScan, Scansys, Tracey) ──
function showEnlargedWavefrontMap(eyeId, dataArray, loadFn, accentColor) {
  var existing = document.getElementById('sagMapOverlay');
  if (existing) existing.remove();
  if (!dataArray) return;
  var eyeData = dataArray.find(function(e) { return e.id === eyeId; });
  if (!eyeData || !eyeData.ct) return;
  accentColor = accentColor || '#065f46';

  var overlay = document.createElement('div');
  overlay.id = 'sagMapOverlay';
  overlay.style.cssText = 'position:fixed;top:0;left:0;width:100vw;height:100vh;background:rgba(0,0,0,0.55);z-index:10000;display:flex;align-items:center;justify-content:center;';
  overlay.addEventListener('click', function(ev) { if (ev.target === overlay) overlay.remove(); });

  var panel = document.createElement('div');
  panel.style.cssText = 'background:#fff;border-radius:12px;padding:20px;box-shadow:0 8px 32px rgba(0,0,0,0.3);max-width:400px;text-align:center;position:relative;';

  var closeBtn = document.createElement('div');
  closeBtn.textContent = '\u00d7';
  closeBtn.style.cssText = 'position:absolute;top:8px;right:12px;font-size:1.5em;cursor:pointer;color:#888;line-height:1;';
  closeBtn.onclick = function() { overlay.remove(); };
  panel.appendChild(closeBtn);

  var title = document.createElement('div');
  title.style.cssText = 'font-weight:700;font-size:1.1em;color:' + accentColor + ';margin-bottom:8px;';
  title.textContent = eyeData.l + ' — Corneal Wavefront';
  panel.appendChild(title);

  var canvas = document.createElement('canvas');
  canvas.style.cssText = 'border-radius:50%;display:block;margin:0 auto;';
  panel.appendChild(canvas);
  renderWavefrontThumb(canvas, eyeData.ct, eyeData.refPupilMm || 7, eyeData.maxOrder || 8, 280);

  // Compute RMS and key Zernike stats
  var ct = eyeData.ct;
  var rmsHO = 0, sa = 0, comaH = 0, comaV = 0, trefoil = 0;
  // SA = index 12 (Z40), coma = 7,8 (Z3±1), trefoil = 6,9 (Z3±3)
  for (var k in ct) {
    var ki = parseInt(k), cv = ct[k];
    if (ki >= 6) rmsHO += cv * cv; // HOA starts at index 6 (order 3+)
    if (ki === 12) sa = cv;
    if (ki === 7) comaV = cv;
    if (ki === 8) comaH = cv;
    if (ki === 6) trefoil += Math.abs(cv);
    if (ki === 9) trefoil += Math.abs(cv);
  }
  rmsHO = Math.sqrt(rmsHO);
  var comaTotal = Math.sqrt(comaH * comaH + comaV * comaV);

  var stats = document.createElement('div');
  stats.style.cssText = 'margin-top:10px;font-size:0.82em;color:#555;display:flex;justify-content:center;gap:16px;flex-wrap:wrap;';
  stats.innerHTML =
    '<span><b>RMS HOA:</b> ' + rmsHO.toFixed(3) + ' \u00b5m</span>' +
    '<span><b>SA:</b> ' + sa.toFixed(3) + ' \u00b5m</span>' +
    '<span><b>Coma:</b> ' + comaTotal.toFixed(3) + ' \u00b5m</span>' +
    '<span><b>Pupil:</b> ' + (eyeData.refPupilMm || 7) + ' mm</span>';
  panel.appendChild(stats);

  if (loadFn) {
    var btn = document.createElement('button');
    btn.textContent = 'Use this cornea';
    btn.style.cssText = 'margin-top:12px;padding:8px 24px;border:none;border-radius:6px;background:' + accentColor + ';color:#fff;font-weight:600;cursor:pointer;font-size:0.9em;';
    btn.onclick = function() { loadFn(eyeId); overlay.remove(); };
    panel.appendChild(btn);
  }

  overlay.appendChild(panel);
  document.body.appendChild(overlay);
}

// ── Enlarged curvature map overlay (generic for Anterion, ScansysElev) ──
function showEnlargedCurvatureMapGeneric(eyeId, dataArray, loadFn, accentColor, titleSuffix, renderFn) {
  var existing = document.getElementById('sagMapOverlay');
  if (existing) existing.remove();
  if (!dataArray) return;
  var eyeData = dataArray.find(function(e) { return e.id === eyeId; });
  if (!eyeData || !eyeData.c || !eyeData.c.d) return;
  accentColor = accentColor || '#0f3460';
  titleSuffix = titleSuffix || 'Sagittal Curvature';

  var cNx = eyeData.c.nx || 141, cNy = eyeData.c.ny || 141;
  var cRows = eyeData.c.d.split('|');
  var cK = new Float64Array(cNy * cNx); cK.fill(NaN);
  var cKmin = 1e9, cKmax = -1e9;
  for (var ci = 0; ci < cRows.length; ci++) {
    if (!cRows[ci].trim()) continue;
    var cParts = cRows[ci].split(',');
    var cIy = parseInt(cParts[0]), cXs = parseInt(cParts[1]);
    for (var cj = 2; cj < cParts.length; cj++) {
      if (cParts[cj] === '') continue;
      var ckv = parseFloat(cParts[cj]);
      if (!isNaN(ckv)) {
        var cIx = cXs + (cj - 2);
        if (cIx >= 0 && cIx < cNx) { cK[cIy * cNx + cIx] = ckv; if (ckv < cKmin) cKmin = ckv; if (ckv > cKmax) cKmax = ckv; }
      }
    }
  }
  var kcSum = 0, kcCnt = 0;
  var step = eyeData.c.step || 0.1, origin = eyeData.c.origin || -7;
  for (var kiy = 0; kiy < cNy; kiy++) for (var kix = 0; kix < cNx; kix++) {
    var kkv = cK[kiy*cNx+kix]; if (isNaN(kkv)) continue;
    var kxx = origin + kix * step, kyy = origin + kiy * step;
    if (Math.sqrt(kxx*kxx+kyy*kyy) <= 0.5) { kcSum += kkv; kcCnt++; }
  }
  var cm = { K: cK, Kmin: cKmin, Kmax: cKmax, K_center: kcCnt > 0 ? kcSum/kcCnt : NaN, nx: cNx, ny: cNy };

  var overlay = document.createElement('div');
  overlay.id = 'sagMapOverlay';
  overlay.style.cssText = 'position:fixed;top:0;left:0;width:100vw;height:100vh;background:rgba(0,0,0,0.55);z-index:10000;display:flex;align-items:center;justify-content:center;';
  overlay.addEventListener('click', function(ev) { if (ev.target === overlay) overlay.remove(); });

  var panel = document.createElement('div');
  panel.style.cssText = 'background:#fff;border-radius:12px;padding:20px;box-shadow:0 8px 32px rgba(0,0,0,0.3);max-width:400px;text-align:center;position:relative;';

  var closeBtn = document.createElement('div');
  closeBtn.textContent = '\u00d7';
  closeBtn.style.cssText = 'position:absolute;top:8px;right:12px;font-size:1.5em;cursor:pointer;color:#888;line-height:1;';
  closeBtn.onclick = function() { overlay.remove(); };
  panel.appendChild(closeBtn);

  var titleEl = document.createElement('div');
  titleEl.style.cssText = 'font-weight:700;font-size:1.1em;color:' + accentColor + ';margin-bottom:8px;';
  titleEl.textContent = eyeData.l + ' — ' + titleSuffix;
  panel.appendChild(titleEl);

  var canvas = document.createElement('canvas');
  canvas.style.cssText = 'border-radius:50%;display:block;margin:0 auto;';
  panel.appendChild(canvas);
  if (renderFn) {
    renderFn(canvas, { K: cm.K, nx: cm.nx, ny: cm.ny, step: step, origin: origin }, 280);
  } else {
    renderCurvatureThumbFromMap(canvas, cm, 280);
  }

  var stats = document.createElement('div');
  stats.style.cssText = 'margin-top:10px;font-size:0.82em;color:#555;display:flex;justify-content:center;gap:16px;';
  stats.innerHTML =
    '<span><b>Kmin:</b> ' + cm.Kmin.toFixed(2) + ' D</span>' +
    '<span><b>Kmax:</b> ' + cm.Kmax.toFixed(2) + ' D</span>' +
    (isNaN(cm.K_center) ? '' : '<span><b>K center:</b> ' + cm.K_center.toFixed(2) + ' D</span>') +
    '<span><b>\u0394K:</b> ' + (cm.Kmax - cm.Kmin).toFixed(2) + ' D</span>';
  panel.appendChild(stats);

  if (loadFn) {
    var btn = document.createElement('button');
    btn.textContent = 'Use this cornea';
    btn.style.cssText = 'margin-top:12px;padding:8px 24px;border:none;border-radius:6px;background:' + accentColor + ';color:#fff;font-weight:600;cursor:pointer;font-size:0.9em;';
    btn.onclick = function() { loadFn(eyeId); overlay.remove(); };
    panel.appendChild(btn);
  }

  overlay.appendChild(panel);
  document.body.appendChild(overlay);
}

// Load example eye into simulator
async function loadExampleEye(eyeId) {
  var eyeData = EXAMPLE_EYES_DATA.find(function(e) { return e.id === eyeId; });
  if (!eyeData) return;

  // Ask confirmation if simulation results exist
  var confirmed = await confirmCorneaChange(eyeId);
  if (confirmed === 'same') {
    if (typeof notifyInfo === 'function') notifyInfo('This cornea is already loaded.');
    return;
  }
  if (!confirmed) return;

  // Highlight selected card immediately
  document.querySelectorAll('.example-eye-card').forEach(function(c) {
    const card = (/** @type {HTMLElement} */ (c));
    card.style.borderColor = card.dataset.eyeId === eyeId ? '#0f3460' : 'transparent';
    card.style.background = card.dataset.eyeId === eyeId ? '#e8edf5' : '';
  });

  try {
    // Clear existing cornea data (keep implants)
    clearCorneaDataFields();
    var store = APP.appState.pentacam;
    store.currentCorneaId = eyeId;
    store.metadata = { sourceFile: 'Example: ' + eyeData.l };
    store.eyeSide = eyeData.eye || null;

    // 2026-05-13 — When the demo entry carries a pre-computed `simK` block
    // (Pentacam-reported Cornea Front Rh/Rv/Axis from the CUR.CSV [GENERAL DATA]
    // section, captured at import time by tools/import_pentacam_demo.js), use
    // it as the AUTHORITATIVE K source. This way the Toric Optimizer shows the
    // exact values the topographer print-out would show, instead of values
    // recomputed from the elevation grid by simKFromElevation. Both should
    // agree closely; the entry value wins when there is a small disagreement
    // (e.g. ring-fit vs full 6 mm Zernike).
    //
    // _pullBiometryFromLoadedCornea() probes `metadata` BEFORE `elevation`,
    // so writing K1_D / K2_D / K2_axis_deg here ensures the simK is picked up.
    if (eyeData.simK) {
      var sk = eyeData.simK;
      if (Number.isFinite(sk.K1_D))        { store.metadata.K1_D       = sk.K1_D;
                                             store.metadata.K_flat_D   = sk.K1_D; }
      if (Number.isFinite(sk.K2_D))        { store.metadata.K2_D       = sk.K2_D;
                                             store.metadata.K_steep_D  = sk.K2_D; }
      if (Number.isFinite(sk.K_mean_D))      store.metadata.K_mean_D     = sk.K_mean_D;
      if (Number.isFinite(sk.cyl_D))         store.metadata.corneal_cyl_D = sk.cyl_D;
      if (Number.isFinite(sk.K1_axis_deg))   store.metadata.K1_axis_deg = sk.K1_axis_deg;
      if (Number.isFinite(sk.K2_axis_deg)) { store.metadata.K2_axis_deg = sk.K2_axis_deg;
                                             store.metadata.axis_deg    = sk.K2_axis_deg; }
      store.metadata._K_source = sk.source || 'pentacam_CUR_general_data';
      // Preserve raw Pentacam values for traceability / future re-interpretation.
      if (sk.raw) store.metadata._pentacamRaw = sk.raw;
    }

    // OPDScan wavefront example (Zernike coefficients, no elevation)
    if (eyeData.type === 'opdscan' && eyeData.opdscan) {
      var od = eyeData.opdscan;
      var ctCoeffsObj = {};
      for (var ck in od.ctCoeffs) ctCoeffsObj[parseInt(ck)] = od.ctCoeffs[ck];
      var ctCount = Object.keys(ctCoeffsObj).length;
      var entry = {
        id: 'example_' + eyeData.id,
        patientName: od.patientName || eyeData.patient || eyeData.l,
        patId: '',
        eye: od.eye || eyeData.eye || '',
        maxOrder: od.maxOrder || 8,
        refPupilMm: od.refPupilMm || 7.0,
        validZoneMm: od.validZoneMm || 7.0,
        requiredOrder: Math.min(6, od.maxOrder || 8),
        ctCoeffs: ctCoeffsObj,
        opdCoeffs: {},
        ctCount: ctCount,
        opdCount: 0,
        usable: true,
        usableReason: ''
      };
      store.opdscanEntries = [entry];
      store.selectedWavefrontId = entry.id;
      store.wavefront = {
        patientName: entry.patientName,
        eye: entry.eye,
        maxOrder: entry.maxOrder,
        refPupilMm: entry.refPupilMm,
        validZoneMm: entry.validZoneMm,
        requiredOrder: entry.requiredOrder,
        ctCount: entry.ctCount,
        opdCount: 0,
        ctCoeffs: entry.ctCoeffs,
        opdCoeffs: {},
        coeffSource: 'ct',
        usableReason: ''
      };
      store.instrument = 'opdscan';
      store.files.push({ name: eyeData.l + '_OPDScan', type: 'wavefront', instrument: 'opdscan', status: 'ok' });
      refreshCorneaInputModeUI();
      renderOPDScanSelectionUI();
    }
    // Full quadruplet with gzip+base64 CSV data (like loadDemo)
    else if (eyeData.ele && eyeData.bfs && eyeData.cur && eyeData.pac) {
      store.instrument = 'pentacam';
      // Special case: Normal demo eye uses existing DEMO_*_B64 constants
      var texts;
      if (eyeData.ele === 'DEMO') {
        texts = await Promise.all([
          decompressB64(DEMO_PENTACAM_B64),
          decompressB64(DEMO_BFS_B64),
          decompressB64(DEMO_CUR_B64),
          decompressB64(DEMO_PAC_B64)
        ]);
      } else {
        texts = await Promise.all([
          decompressB64(eyeData.ele),
          decompressB64(eyeData.bfs),
          decompressB64(eyeData.cur),
          decompressB64(eyeData.pac)
        ]);
      }
      store.elevation = parsePentacamCSV(texts[0]);
      addGradientsToSurf(store.elevation.front);
      addGradientsToSurf(store.elevation.backRelFront);
      store.files.push({ name: eyeData.l + '_ELE', type: 'elevation', instrument: 'pentacam', status: 'ok' });

      store.elevationBFS = parseElevationBFS(texts[1]);
      store.files.push({ name: eyeData.l + '_BFS', type: 'elevation_bfs', instrument: 'pentacam', status: 'ok' });

      store.curvature = parseCurvatureCSV(texts[2]);
      store.files.push({ name: eyeData.l + '_CUR', type: 'curvature', instrument: 'pentacam', status: 'ok' });

      store.pachymetry = parsePachymetryCSV(texts[3]);
      store.files.push({ name: eyeData.l + '_PAC', type: 'pachymetry', instrument: 'pentacam', status: 'ok' });
    } else if (eyeData.f && eyeData.b) {
      // Fallback: compact elevation-only data (old format)
      store.instrument = 'pentacam';
      var elevation = decodeCompactEye(eyeData);
      store.elevation = elevation;
      addGradientsToSurf(store.elevation.front);
      addGradientsToSurf(store.elevation.backRelFront);
      store.files.push({ name: eyeData.l + '_ELE', type: 'elevation', instrument: 'pentacam', status: 'ok' });
    }

    syncLegacyGlobals();
    updateFileInventory();
    // Hide cornea file list for example eyes — user wants only thumbnails visible
    var corneaInv = document.getElementById('corneaInventory');
    if (corneaInv) corneaInv.style.display = 'none';
    checkReady();

    // R205 (AItoric) — port of AIOLsci R144 : repeindre les onglets dépendant
    // de la cornée AVEC les nouvelles données. loadExampleEye n'appelait pas
    // plotCorneaMaps, donc l'onglet Cornea restait vide et l'auto-refresh de
    // l'Anterior Segment ne se déclenchait jamais sur changement de démo.
    try { if (typeof plotCorneaMaps === 'function') plotCorneaMaps(store.elevation); } catch (_) {}
    try { if (typeof refreshAnteriorSegmentTab === 'function') refreshAnteriorSegmentTab(); } catch (_) {}
  } catch (e) {
    // B6 (audit 2026-05-06) — surface the failure in the UI, not just
    // the console. Otherwise the user clicks a card and nothing visible
    // happens — they think the app froze.
    console.error('Failed to load example eye:', e);
    if (typeof notifyError === 'function') {
      notifyError('Failed to load example eye: ' + (e && e.message ? e.message : e));
    }
  }
}

// Render an elevation thumbnail from a compact `e` field {nx, ny, d}.
// Values in d are residual elevation vs BFS in µm. Same ELEV_SCALE as the main
// elevation map (purple→red), fixed range ±75 µm. Round circular crop.
function renderPentacamElevationThumbFromCompact(canvasEl, eObj, size) {
  if (!size) size = 64;
  canvasEl.width = size;
  canvasEl.height = size;
  var ctx = canvasEl.getContext('2d');
  var imageData = ctx.createImageData(size, size);
  var d = imageData.data;

  var nx = eObj.nx || 141, ny = eObj.ny || 141;
  var Z = new Float64Array(ny * nx); Z.fill(NaN);
  var rows = eObj.d.split('|');
  for (var ri = 0; ri < rows.length; ri++) {
    if (!rows[ri]) continue;
    var parts = rows[ri].split(',');
    var iy = parseInt(parts[0]), xs = parseInt(parts[1]);
    for (var pj = 2; pj < parts.length; pj++) {
      if (parts[pj] === '') continue;
      var v = parseFloat(parts[pj]);
      if (!isNaN(v)) {
        var ix = xs + (pj - 2);
        if (ix >= 0 && ix < nx) Z[iy * nx + ix] = v;
      }
    }
  }

  // ELEV_SCALE — same stops as plotCorneaMaps and renderElevationThumb
  var elevStops = [
    {t:0.000, r:128, g:0,   b:128}, {t:0.083, r:89,  g:0,   b:204},
    {t:0.167, r:13,  g:0,   b:230}, {t:0.250, r:0,   g:77,  b:255},
    {t:0.333, r:0,   g:191, b:255}, {t:0.417, r:0,   g:255, b:230},
    {t:0.500, r:26,  g:230, b:0  }, {t:0.583, r:255, g:255, b:0  },
    {t:0.667, r:255, g:204, b:0  }, {t:0.750, r:255, g:115, b:0  },
    {t:0.833, r:230, g:26,  b:0  }, {t:0.917, r:179, g:0,   b:0  },
    {t:1.000, r:115, g:0,   b:26 }
  ];
  var zMin = -75, zRange = 150;

  // Map pixel → grid index. Source grid spans -7..+7 mm (Pentacam standard);
  // we render the inscribed disc only so the thumbnail looks circular.
  var halfNx = (nx - 1) / 2, halfNy = (ny - 1) / 2;
  for (var py = 0; py < size; py++) {
    for (var px = 0; px < size; px++) {
      var u = (px / (size - 1)) * 2 - 1;
      var v2 = (py / (size - 1)) * 2 - 1;
      var off = (py * size + px) * 4;
      if (u * u + v2 * v2 > 1) { d[off + 3] = 0; continue; }

      // Bilinear interpolation in grid coordinates (u→ix, -v→iy so superior at top)
      var fix = halfNx + u * halfNx;
      var fiy = halfNy + v2 * halfNy;
      var ix0 = Math.floor(fix), iy0 = Math.floor(fiy);
      var rv = NaN;
      if (ix0 >= 0 && ix0 + 1 < nx && iy0 >= 0 && iy0 + 1 < ny) {
        var z00 = Z[iy0 * nx + ix0],     z01 = Z[iy0 * nx + ix0 + 1];
        var z10 = Z[(iy0 + 1) * nx + ix0], z11 = Z[(iy0 + 1) * nx + ix0 + 1];
        var fx = fix - ix0, fy = fiy - iy0;
        if (Number.isFinite(z00) && Number.isFinite(z01) && Number.isFinite(z10) && Number.isFinite(z11)) {
          rv = z00 * (1 - fx) * (1 - fy) + z01 * fx * (1 - fy) + z10 * (1 - fx) * fy + z11 * fx * fy;
        } else {
          var nix = Math.round(fix), niy = Math.round(fiy);
          if (nix >= 0 && nix < nx && niy >= 0 && niy < ny) rv = Z[niy * nx + nix];
        }
      }
      if (!Number.isFinite(rv)) { d[off + 3] = 0; continue; }

      var t = (rv - zMin) / zRange;
      if (t < 0) t = 0; if (t > 1) t = 1;
      var ei = elevStops.length - 2;
      for (var ek = 1; ek < elevStops.length; ek++) {
        if (elevStops[ek].t >= t) { ei = ek - 1; break; }
      }
      var s0 = elevStops[ei], s1 = elevStops[ei + 1];
      var sf = (s1.t > s0.t) ? (t - s0.t) / (s1.t - s0.t) : 0;
      d[off]     = Math.round(s0.r + (s1.r - s0.r) * sf);
      d[off + 1] = Math.round(s0.g + (s1.g - s0.g) * sf);
      d[off + 2] = Math.round(s0.b + (s1.b - s0.b) * sf);
      d[off + 3] = 255;
    }
  }
  ctx.putImageData(imageData, 0, 0);
}

// Initialize example eyes UI
function initExampleEyes() {
  var pentacamGrid = document.getElementById('exampleEyesGrid');
  if (!EXAMPLE_EYES_DATA) return;
  if (pentacamGrid) pentacamGrid.innerHTML = '';

  EXAMPLE_EYES_DATA.forEach(function(eye) {
    // Only handle Pentacam entries; OPDScan entries are in EXAMPLE_OPDSCAN_DATA
    if (eye.type === 'opdscan') return;
    var container = pentacamGrid;
    if (!container) return;

    var card = document.createElement('div');
    card.className = 'example-eye-card';
    card.dataset.eyeId = eye.id;
    card.style.cssText = 'cursor:pointer;border:2px solid transparent;border-radius:8px;padding:4px;text-align:center;width:80px;transition:all 0.2s;';

    // 2026-05-13 — Native browser tooltip showing patient + Pentacam SimK
    // (K1/K2/Δ/axes) so a clinician can pick a cornea by profile at a glance,
    // BEFORE clicking. Pulled from eye.simK (populated by
    // tools/import_pentacam_demo.js from the CUR.CSV [GENERAL DATA] block).
    var _ttp = [];
    if (eye.l)       _ttp.push(eye.l);
    if (eye.patient) _ttp.push('Patient: ' + eye.patient);
    if (eye.eye)     _ttp.push('Eye: ' + eye.eye);
    if (eye.simK && Number.isFinite(eye.simK.K1_D) && Number.isFinite(eye.simK.K2_D)) {
      var _sk = eye.simK;
      _ttp.push('K1 (flat) = '  + _sk.K1_D.toFixed(2) + ' D'
        + (Number.isFinite(_sk.K1_axis_deg) ? ' @ ' + _sk.K1_axis_deg.toFixed(0) + '°' : ''));
      _ttp.push('K2 (steep) = ' + _sk.K2_D.toFixed(2) + ' D'
        + (Number.isFinite(_sk.K2_axis_deg) ? ' @ ' + _sk.K2_axis_deg.toFixed(0) + '°' : ''));
      if (Number.isFinite(_sk.cyl_D)) {
        _ttp.push('Δ = ' + _sk.cyl_D.toFixed(2) + ' D'
          + (Number.isFinite(_sk.K2_axis_deg) ? ' @ ' + _sk.K2_axis_deg.toFixed(0) + '°' : ''));
      }
    }
    if (_ttp.length) card.title = _ttp.join('\n');

    var canvas = document.createElement('canvas');
    canvas.id = 'thumbEye_' + eye.id;
    canvas.width = 64;
    canvas.height = 64;
    canvas.style.cssText = 'border-radius:50%;display:block;margin:0 auto;';

    var label = document.createElement('div');
    label.style.cssText = 'font-size:0.72em;margin-top:3px;color:#555;font-weight:500;';
    label.textContent = eye.l;

    card.appendChild(canvas);
    card.appendChild(label);

    // Single click = select eye; double-click = enlarge curvature map
    card.addEventListener('click', function() { loadExampleEye(eye.id); });
    card.addEventListener('dblclick', function(ev) { ev.preventDefault(); showEnlargedCurvatureMap(eye.id); });

    container.appendChild(card);

    // Render Pentacam thumbnail — prefer elevation (`e`) when present, fallback to curvature (`c`)
    try {
      if (eye.e && eye.e.d) {
        renderPentacamElevationThumbFromCompact(canvas, eye.e, 64);
      } else if (eye.c && eye.c.d) {
        // Decode compact curvature map
        var cNx = eye.c.nx || 141, cNy = eye.c.ny || 141;
        var cRows = eye.c.d.split('|');
        var cK = new Float64Array(cNy * cNx); cK.fill(NaN);
        var cKmin = 1e9, cKmax = -1e9;
        for (var ci = 0; ci < cRows.length; ci++) {
          if (!cRows[ci].trim()) continue;
          var cParts = cRows[ci].split(',');
          var cIy = parseInt(cParts[0]), cXs = parseInt(cParts[1]);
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
        renderCurvatureThumbFromMap(canvas, { K: cK, Kmin: cKmin, Kmax: cKmax, nx: cNx, ny: cNy }, 64);
      }
    } catch (e) {
      console.error('Failed to render thumbnail for', eye.id, e);
    }
  });
}

// ── OPDScan Example Eyes ──
function renderWavefrontThumb(canvasEl, ctCoeffs, refPupilMm, maxOrder, size) {
  if (!size) size = 64;
  canvasEl.width = size;
  canvasEl.height = size;
  var ctx = canvasEl.getContext('2d');
  var imageData = ctx.createImageData(size, size);
  var d = imageData.data;
  var R = refPupilMm / 2; // radius in mm

  // Reconstruct wavefront on grid
  var wfMin = 1e9, wfMax = -1e9;
  var wfVals = new Float64Array(size * size);
  wfVals.fill(NaN);

  for (var py = 0; py < size; py++) {
    for (var px = 0; px < size; px++) {
      var xn = ((px / (size - 1)) * 2 - 1); // normalized [-1,1]
      var yn = -((py / (size - 1)) * 2 - 1); // negate for superior at top
      var rn = Math.sqrt(xn * xn + yn * yn);
      if (rn > 1.0) continue;
      var theta = Math.atan2(yn, xn);
      var wf = 0;
      var idx = 0;
      for (var n = 0; n <= maxOrder; n++) {
        for (var m = -n; m <= n; m += 2) {
          var cval = ctCoeffs[String(idx)];
          if (cval && cval !== 0) {
            // Skip piston/tilt/defocus (indices 0,1,2,3,4,5 = orders 0,1,2 low)
            // Actually include all for wavefront visualization
            wf += cval * zernikeOSA(n, m, rn, theta);
          }
          idx++;
        }
      }
      wfVals[py * size + px] = wf;
      if (wf < wfMin) wfMin = wf;
      if (wf > wfMax) wfMax = wf;
    }
  }

  var wfRange = Math.max(wfMax - wfMin, 0.01);
  for (var i = 0; i < size * size; i++) {
    var off = i * 4;
    if (isNaN(wfVals[i])) { d[off + 3] = 0; continue; }
    var t = (wfVals[i] - wfMin) / wfRange;
    var c = jetColor(t);
    d[off] = c[0]; d[off + 1] = c[1]; d[off + 2] = c[2]; d[off + 3] = 255;
  }
  ctx.putImageData(imageData, 0, 0);
}

function initExampleOPDScan() {
  var container = document.getElementById('exampleOPDGrid');
  if (!container || !EXAMPLE_OPDSCAN_DATA || EXAMPLE_OPDSCAN_DATA.length === 0) return;
  container.innerHTML = '';

  EXAMPLE_OPDSCAN_DATA.forEach(function(eye) {
    var card = document.createElement('div');
    card.className = 'example-eye-card';
    card.dataset.eyeId = eye.id;
    card.style.cssText = 'cursor:pointer;border:2px solid transparent;border-radius:8px;padding:4px;text-align:center;width:80px;transition:all 0.2s;';

    var canvas = document.createElement('canvas');
    canvas.id = 'thumbEye_' + eye.id;
    canvas.width = 64;
    canvas.height = 64;
    canvas.style.cssText = 'border-radius:50%;display:block;margin:0 auto;';

    var label = document.createElement('div');
    label.style.cssText = 'font-size:0.72em;margin-top:3px;color:#555;font-weight:500;';
    label.textContent = eye.l;

    card.appendChild(canvas);
    card.appendChild(label);
    card.addEventListener('click', function() { loadExampleOPDScanEye(eye.id); });
    card.addEventListener('dblclick', function(ev) { ev.preventDefault(); showEnlargedWavefrontMap(eye.id, EXAMPLE_OPDSCAN_DATA, loadExampleOPDScanEye, '#065f46'); });
    container.appendChild(card);

    // Render wavefront thumbnail
    try {
      renderWavefrontThumb(canvas, eye.ct, eye.refPupilMm, eye.maxOrder, 64);
    } catch (e) {
      console.error('Failed to render OPDScan thumbnail for', eye.id, e);
    }
  });
}

async function loadExampleOPDScanEye(eyeId) {
  var eyeData = EXAMPLE_OPDSCAN_DATA.find(function(e) { return e.id === eyeId; });
  if (!eyeData) return;

  var confirmed = await confirmCorneaChange(eyeId);
  if (confirmed === 'same') {
    if (typeof notifyInfo === 'function') notifyInfo('This cornea is already loaded.');
    return;
  }
  if (!confirmed) return;

  // Highlight
  document.querySelectorAll('.example-eye-card').forEach(function(c) {
    const card = (/** @type {HTMLElement} */ (c));
    card.style.borderColor = card.dataset.eyeId === eyeId ? '#065f46' : 'transparent';
    card.style.background = card.dataset.eyeId === eyeId ? '#ecfdf5' : '';
  });

  try {
    clearCorneaDataFields();
    var store = APP.appState.pentacam;
    store.currentCorneaId = eyeId;
    store.eyeSide = eyeData.eye || null;

    // Build ctCoeffs as expected by the wavefront system (integer-keyed)
    var ctCoeffs = {};
    for (var k in eyeData.ct) {
      if (eyeData.ct.hasOwnProperty(k)) {
        ctCoeffs[parseInt(k)] = eyeData.ct[k];
      }
    }

    // Build entry like parseOPDScanCSV does
    var entry = {
      id: eyeData.id,
      patientName: eyeData.patient,
      eye: eyeData.eye,
      maxOrder: eyeData.maxOrder,
      refPupilMm: eyeData.refPupilMm,
      validZoneMm: eyeData.validZoneMm,
      requiredOrder: Math.min(6, eyeData.maxOrder),
      ctCoeffs: ctCoeffs,
      opdCoeffs: {},
      ctCount: Object.keys(ctCoeffs).length,
      opdCount: 0,
      usable: true
    };

    store.opdscanEntries = [entry];
    store.instrument = 'opdscan';
    store.metadata = { sourceFile: 'Example: ' + eyeData.l };
    store.files.push({ name: eyeData.l + '_OPDScan', type: 'opdscan_wavefront', instrument: 'opdscan', status: 'ok' });

    // Select it (builds store.wavefront)
    selectOPDScanEntry(entry.id, false);
    syncLegacyGlobals();
    updateFileInventory();
    // Hide cornea file list for example eyes
    var corneaInv = document.getElementById('corneaInventory');
    if (corneaInv) corneaInv.style.display = 'none';
    checkReady();
  } catch (e) {
    // B6 (audit 2026-05-06) — surface failure in UI.
    console.error('Failed to load OPDScan example eye:', e);
    if (typeof notifyError === 'function') {
      notifyError('Failed to load OPDScan example eye: ' + (e && e.message ? e.message : e));
    }
  }
}

// ── Anterion Example Eyes ──
function initExampleAnterion() {
  var container = document.getElementById('exampleAnterionGrid');
  if (!container || !EXAMPLE_ANTERION_DATA || EXAMPLE_ANTERION_DATA.length === 0) return;
  container.innerHTML = '';

  EXAMPLE_ANTERION_DATA.forEach(function(eye) {
    var card = document.createElement('div');
    card.className = 'example-eye-card';
    card.dataset.eyeId = eye.id;
    card.style.cssText = 'cursor:pointer;border:2px solid transparent;border-radius:8px;padding:4px;text-align:center;width:80px;transition:all 0.2s;';

    var canvas = document.createElement('canvas');
    canvas.id = 'thumbEye_' + eye.id;
    canvas.width = 64;
    canvas.height = 64;
    canvas.style.cssText = 'border-radius:50%;display:block;margin:0 auto;';

    var label = document.createElement('div');
    label.style.cssText = 'font-size:0.72em;margin-top:3px;color:#555;font-weight:500;';
    label.textContent = eye.l;

    card.appendChild(canvas);
    card.appendChild(label);
    card.addEventListener('click', function() { loadExampleAnterionEye(eye.id); });
    card.addEventListener('dblclick', function(ev) { ev.preventDefault(); showEnlargedCurvatureMapGeneric(eye.id, EXAMPLE_ANTERION_DATA, loadExampleAnterionEye, '#0369a1', 'Sagittal Curvature', renderAnterionCurvatureThumb); });
    container.appendChild(card);

    // Render curvature thumbnail (Anterion curvature is in diopters, use Pentacam color scale)
    try {
      if (eye.c && eye.c.d) {
        var cNx = eye.c.nx, cNy = eye.c.ny;
        var cRows = eye.c.d.split('|');
        var cK = new Float64Array(cNy * cNx); cK.fill(NaN);
        var cKmin = 1e9, cKmax = -1e9;
        for (var ci = 0; ci < cRows.length; ci++) {
          if (!cRows[ci].trim()) continue;
          var cParts = cRows[ci].split(',');
          var cIy = parseInt(cParts[0]), cXs = parseInt(cParts[1]);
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
        // Anterion grid: typically -4.0 to 4.0mm; honor per-eye step/origin when provided
        var _cStep = (eye.c && typeof eye.c.step === 'number') ? eye.c.step : 0.05;
        var _cOrigin = (eye.c && typeof eye.c.origin === 'number') ? eye.c.origin : -4.0;
        renderAnterionCurvatureThumb(canvas, { K: cK, nx: cNx, ny: cNy, step: _cStep, origin: _cOrigin }, 64);
      }
    } catch (e) {
      console.error('Failed to render Anterion thumbnail for', eye.id, e);
    }
  });
}

function renderAnterionCurvatureThumb(canvasEl, cm, size) {
  if (!size) size = 64;
  canvasEl.width = size;
  canvasEl.height = size;
  var maxR = 4.0; // Anterion goes to ±4mm
  var ctx = canvasEl.getContext('2d');
  var imageData = ctx.createImageData(size, size);
  var d = imageData.data;
  var nx = cm.nx, ny = cm.ny;
  var step = cm.step || 0.05;
  var origin = cm.origin || -4.0;

  for (var py = 0; py < size; py++) {
    for (var px = 0; px < size; px++) {
      var mm_x = ((px / (size - 1)) * 2 - 1) * maxR;
      var mm_y = -((py / (size - 1)) * 2 - 1) * maxR;
      var r_mm = Math.sqrt(mm_x * mm_x + mm_y * mm_y);
      var off = (py * size + px) * 4;
      if (r_mm > maxR) { d[off + 3] = 0; continue; }

      var fix = (mm_x - origin) / step;
      var fiy = (mm_y - origin) / step;
      var ix0 = Math.floor(fix), iy0 = Math.floor(fiy);

      var kv = NaN;
      if (ix0 >= 0 && ix0 + 1 < nx && iy0 >= 0 && iy0 + 1 < ny) {
        var k00 = cm.K[iy0 * nx + ix0], k01 = cm.K[iy0 * nx + ix0 + 1];
        var k10 = cm.K[(iy0+1) * nx + ix0], k11 = cm.K[(iy0+1) * nx + ix0 + 1];
        var fx = fix - ix0, fy = fiy - iy0;
        if (!isNaN(k00) && !isNaN(k01) && !isNaN(k10) && !isNaN(k11)) {
          kv = k00*(1-fx)*(1-fy) + k01*fx*(1-fy) + k10*(1-fx)*fy + k11*fx*fy;
        } else {
          var nix = Math.round(fix), niy = Math.round(fiy);
          if (nix >= 0 && nix < nx && niy >= 0 && niy < ny) kv = cm.K[niy * nx + nix];
        }
      }

      if (isNaN(kv)) { d[off + 3] = 0; continue; }
      var c = pentacamCurvatureColor(kv);
      d[off] = c[0]; d[off + 1] = c[1]; d[off + 2] = c[2]; d[off + 3] = 255;
    }
  }
  ctx.putImageData(imageData, 0, 0);
}

function renderElevationThumb(canvasEl, Z, nx, ny, xArr, yArr, size) {
  // Uses the same BFS algorithm as plotCorneaMaps: fitBFS + computeElevVsBFS
  // Z = raw elevation (refFront - sag) in mm, xArr/yArr = coordinate arrays
  if (!size) size = 64;
  canvasEl.width = size;
  canvasEl.height = size;
  var ctx = canvasEl.getContext('2d');
  var imageData = ctx.createImageData(size, size);
  var d = imageData.data;

  var xNum = xArr.map(Number), yNum = yArr.map(Number);
  var x0 = xNum[0], x1 = xNum[xNum.length - 1];
  var y0 = yNum[0], y1 = yNum[yNum.length - 1];
  var maxR = Math.min(Math.abs(x0), Math.abs(x1), Math.abs(y0), Math.abs(y1));

  // === Exact same BFS as cornea tab: fitBFS with 4mm radius ===
  var sphere = fitBFS(xNum, yNum, Z, nx, ny, 4.0);
  if (!sphere) { ctx.putImageData(imageData, 0, 0); return; }

  // === computeElevVsBFS: residual = (sphereSag - z) * 1000 in µm ===
  var residGrid = computeElevVsBFS(xNum, yNum, Z, nx, ny, sphere);

  // Fixed symmetric range ±75 µm, same as elevOpts in plotCorneaMaps
  var zMin = -75, zMax = 75;
  var zRange = 150;

  // ELEV_SCALE from plotCorneaMaps: 13 stops, purple→blue→cyan→green→yellow→orange→red
  var elevStops = [
    {t:0.000, r:128, g:0,   b:128},
    {t:0.083, r:89,  g:0,   b:204},
    {t:0.167, r:13,  g:0,   b:230},
    {t:0.250, r:0,   g:77,  b:255},
    {t:0.333, r:0,   g:191, b:255},
    {t:0.417, r:0,   g:255, b:230},
    {t:0.500, r:26,  g:230, b:0},
    {t:0.583, r:255, g:255, b:0},
    {t:0.667, r:255, g:204, b:0},
    {t:0.750, r:255, g:115, b:0},
    {t:0.833, r:230, g:26,  b:0},
    {t:0.917, r:179, g:0,   b:0},
    {t:1.000, r:115, g:0,   b:26}
  ];

  for (var py = 0; py < size; py++) {
    for (var px = 0; px < size; px++) {
      var mm_x = ((px / (size - 1)) * 2 - 1) * maxR;
      var mm_y = -((py / (size - 1)) * 2 - 1) * maxR;
      var r_mm = Math.sqrt(mm_x * mm_x + mm_y * mm_y);
      var off = (py * size + px) * 4;
      if (r_mm > maxR) { d[off + 3] = 0; continue; }

      // Interpolate from residGrid
      var fix = (mm_x - x0) / (x1 - x0) * (nx - 1);
      var fiy = (mm_y - y0) / (y1 - y0) * (ny - 1);
      var ix0g = Math.floor(fix), iy0g = Math.floor(fiy);

      var rv = NaN;
      if (ix0g >= 0 && ix0g + 1 < nx && iy0g >= 0 && iy0g + 1 < ny) {
        var r00 = residGrid[iy0g * nx + ix0g], r01 = residGrid[iy0g * nx + ix0g + 1];
        var r10 = residGrid[(iy0g + 1) * nx + ix0g], r11 = residGrid[(iy0g + 1) * nx + ix0g + 1];
        var fx = fix - ix0g, fy = fiy - iy0g;
        if (Number.isFinite(r00) && Number.isFinite(r01) && Number.isFinite(r10) && Number.isFinite(r11)) {
          rv = r00 * (1 - fx) * (1 - fy) + r01 * fx * (1 - fy) + r10 * (1 - fx) * fy + r11 * fx * fy;
        } else {
          var nix = Math.round(fix), niy = Math.round(fiy);
          if (nix >= 0 && nix < nx && niy >= 0 && niy < ny) rv = residGrid[niy * nx + nix];
        }
      }

      if (!Number.isFinite(rv)) { d[off + 3] = 0; continue; }

      var t = (rv - zMin) / zRange;
      if (t < 0) t = 0; if (t > 1) t = 1;
      // Interpolate ELEV_SCALE
      var ei = 0;
      for (var ek = 1; ek < elevStops.length; ek++) {
        if (elevStops[ek].t >= t) { ei = ek - 1; break; }
      }
      if (t >= 1) ei = elevStops.length - 2;
      var e0 = elevStops[ei], e1 = elevStops[ei + 1];
      var ef = (e1.t > e0.t) ? (t - e0.t) / (e1.t - e0.t) : 0;
      var r = Math.round(e0.r + (e1.r - e0.r) * ef);
      var g = Math.round(e0.g + (e1.g - e0.g) * ef);
      var b = Math.round(e0.b + (e1.b - e0.b) * ef);
      d[off] = r; d[off + 1] = g; d[off + 2] = b; d[off + 3] = 255;
    }
  }
  ctx.putImageData(imageData, 0, 0);
}

async function loadExampleAnterionEye(eyeId) {
  var eyeData = EXAMPLE_ANTERION_DATA.find(function(e) { return e.id === eyeId; });
  if (!eyeData) return;

  var confirmed = await confirmCorneaChange(eyeId);
  if (confirmed === 'same') {
    if (typeof notifyInfo === 'function') notifyInfo('This cornea is already loaded.');
    return;
  }
  if (!confirmed) return;

  // Highlight
  document.querySelectorAll('.example-eye-card').forEach(function(c) {
    const card = (/** @type {HTMLElement} */ (c));
    card.style.borderColor = card.dataset.eyeId === eyeId ? '#1e40af' : 'transparent';
    card.style.background = card.dataset.eyeId === eyeId ? '#eff6ff' : '';
  });

  try {
    clearCorneaDataFields();
    var store = APP.appState.pentacam;
    store.currentCorneaId = eyeId;
    store.eyeSide = eyeData.eye || null;
    var csvText = await decompressB64(eyeData.csv);
    var ant = parseAnterionCSV(csvText);
    store.instrument = 'anterion';
    store.elevation = ant.elevation;
    if (store.elevation && store.elevation.front) addGradientsToSurf(store.elevation.front);
    if (store.elevation && store.elevation.backRelFront) addGradientsToSurf(store.elevation.backRelFront);
    store.elevationBFS = ant.elevationBFS || null;
    store.curvature = ant.curvature || null;
    store.pachymetry = ant.pachymetry || null;
    store.importDiagnostics = store.importDiagnostics || {};
    store.importDiagnostics.anterion = ant.diagnostics || null;
    store.elevationSource = ant.elevationSource || 'none';

    if (ant.diagnostics && ant.diagnostics.warning) {
      console.warn('[Anterion example]', ant.diagnostics.warning);
    }
    store.metadata = { sourceFile: 'Example: ' + eyeData.l };
    store.files.push({ name: eyeData.l, type: 'anterion_bundle', instrument: 'anterion', status: 'ok' });
    syncLegacyGlobals();
    updateFileInventory();
    var corneaInv = document.getElementById('corneaInventory');
    if (corneaInv) corneaInv.style.display = 'none';
    checkReady();
  } catch (e) {
    // B6 (audit 2026-05-06) — surface failure in UI.
    console.error('Failed to load Anterion example eye:', e);
    if (typeof notifyError === 'function') {
      notifyError('Failed to load Anterion example eye: ' + (e && e.message ? e.message : e));
    }
  }
}

// ── Scansys Example Eyes (wavefront) ──
function initExampleScansys() {
  var container = document.getElementById('exampleScansysGrid');
  if (!container || typeof EXAMPLE_SCANSYS_DATA === 'undefined' || EXAMPLE_SCANSYS_DATA.length === 0) return;
  container.innerHTML = '';

  EXAMPLE_SCANSYS_DATA.forEach(function(eye) {
    var card = document.createElement('div');
    card.className = 'example-eye-card';
    card.dataset.eyeId = eye.id;
    card.style.cssText = 'cursor:pointer;border:2px solid transparent;border-radius:8px;padding:4px;text-align:center;width:80px;transition:all 0.2s;';

    var canvas = document.createElement('canvas');
    canvas.id = 'thumbEye_' + eye.id;
    canvas.width = 64;
    canvas.height = 64;
    canvas.style.cssText = 'border-radius:50%;display:block;margin:0 auto;';

    var label = document.createElement('div');
    label.style.cssText = 'font-size:0.72em;margin-top:3px;color:#555;font-weight:500;';
    label.textContent = eye.l;

    card.appendChild(canvas);
    card.appendChild(label);
    card.addEventListener('click', function() { loadExampleScansysEye(eye.id); });
    card.addEventListener('dblclick', function(ev) { ev.preventDefault(); showEnlargedWavefrontMap(eye.id, EXAMPLE_SCANSYS_DATA, loadExampleScansysEye, '#7c3aed'); });
    container.appendChild(card);

    // Render wavefront OPD thumbnail (reuse renderWavefrontThumb)
    try {
      renderWavefrontThumb(canvas, eye.ct, eye.refPupilMm, eye.maxOrder, 64);
    } catch (e) {
      console.error('Failed to render Scansys thumbnail for', eye.id, e);
    }
  });
}

async function loadExampleScansysEye(eyeId) {
  var eyeData = EXAMPLE_SCANSYS_DATA.find(function(e) { return e.id === eyeId; });
  if (!eyeData) return;

  var confirmed = await confirmCorneaChange(eyeId);
  if (confirmed === 'same') {
    if (typeof notifyInfo === 'function') notifyInfo('This cornea is already loaded.');
    return;
  }
  if (!confirmed) return;

  // Highlight
  document.querySelectorAll('.example-eye-card').forEach(function(c) {
    const card = (/** @type {HTMLElement} */ (c));
    card.style.borderColor = card.dataset.eyeId === eyeId ? '#7c3aed' : 'transparent';
    card.style.background = card.dataset.eyeId === eyeId ? '#f5f3ff' : '';
  });

  try {
    clearCorneaDataFields();
    var store = APP.appState.pentacam;
    store.currentCorneaId = eyeId;
    store.eyeSide = eyeData.eye || null;

    // Build ctCoeffs (integer-keyed)
    var ctCoeffs = {};
    for (var k in eyeData.ct) {
      if (eyeData.ct.hasOwnProperty(k)) {
        ctCoeffs[parseInt(k)] = eyeData.ct[k];
      }
    }

    // Build entry like parseScansysWavefrontXLSX does
    var entry = {
      id: eyeData.id,
      patientName: eyeData.patient || '',
      eye: eyeData.eye,
      maxOrder: eyeData.maxOrder,
      refPupilMm: eyeData.refPupilMm,
      validZoneMm: eyeData.refPupilMm,
      requiredOrder: Math.min(6, eyeData.maxOrder),
      ctCoeffs: ctCoeffs,
      opdCoeffs: {},
      ctCount: Object.keys(ctCoeffs).length,
      opdCount: 0,
      usable: true,
      sourceInstrument: 'scansys'
    };

    store.opdscanEntries = [entry];
    store.instrument = 'scansys_wf';
    store.metadata = { sourceFile: 'Example: ' + eyeData.l };
    store.files.push({ name: eyeData.l + '_Scansys', type: 'scansys_wavefront', instrument: 'scansys_wf', status: 'ok' });

    // Select it (builds store.wavefront)
    selectOPDScanEntry(entry.id, false);
    syncLegacyGlobals();
    updateFileInventory();
    // Hide cornea file list for example eyes
    var corneaInv = document.getElementById('corneaInventory');
    if (corneaInv) corneaInv.style.display = 'none';
    checkReady();
  } catch (e) {
    // B6 (audit 2026-05-06) — surface failure in UI.
    console.error('Failed to load Scansys example eye:', e);
    if (typeof notifyError === 'function') {
      notifyError('Failed to load Scansys example eye: ' + (e && e.message ? e.message : e));
    }
  }
}

// ── MS39 Example Eyes (corneal wavefront) ──
function initExampleMS39() {
  var container = document.getElementById('exampleMS39Grid');
  if (!container || typeof EXAMPLE_MS39_DATA === 'undefined' || EXAMPLE_MS39_DATA.length === 0) return;
  container.innerHTML = '';

  EXAMPLE_MS39_DATA.forEach(function(eye) {
    var card = document.createElement('div');
    card.className = 'example-eye-card';
    card.dataset.eyeId = eye.id;
    card.style.cssText = 'cursor:pointer;border:2px solid transparent;border-radius:8px;padding:4px;text-align:center;width:80px;transition:all 0.2s;';

    var canvas = document.createElement('canvas');
    canvas.id = 'thumbEye_' + eye.id;
    canvas.width = 64;
    canvas.height = 64;
    canvas.style.cssText = 'border-radius:50%;display:block;margin:0 auto;';

    var label = document.createElement('div');
    label.style.cssText = 'font-size:0.72em;margin-top:3px;color:#555;font-weight:500;';
    label.textContent = eye.l;

    card.appendChild(canvas);
    card.appendChild(label);
    card.addEventListener('click', function() { loadExampleMS39Eye(eye.id); });
    card.addEventListener('dblclick', function(ev) { ev.preventDefault(); showEnlargedWavefrontMap(eye.id, EXAMPLE_MS39_DATA, loadExampleMS39Eye, '#059669'); });
    container.appendChild(card);

    try {
      renderWavefrontThumb(canvas, eye.ct, eye.refPupilMm, eye.maxOrder, 64);
    } catch (e) {
      console.error('Failed to render MS39 thumbnail for', eye.id, e);
    }
  });
}

async function loadExampleMS39Eye(eyeId) {
  var eyeData = EXAMPLE_MS39_DATA.find(function(e) { return e.id === eyeId; });
  if (!eyeData) return;

  var confirmed = await confirmCorneaChange(eyeId);
  if (confirmed === 'same') {
    if (typeof notifyInfo === 'function') notifyInfo('This cornea is already loaded.');
    return;
  }
  if (!confirmed) return;

  document.querySelectorAll('.example-eye-card').forEach(function(c) {
    const card = (/** @type {HTMLElement} */ (c));
    card.style.borderColor = card.dataset.eyeId === eyeId ? '#059669' : 'transparent';
    card.style.background = card.dataset.eyeId === eyeId ? '#ecfdf5' : '';
  });

  try {
    clearCorneaDataFields();
    var store = APP.appState.pentacam;
    store.currentCorneaId = eyeId;
    store.eyeSide = eyeData.eye || null;

    var ctCoeffs = {};
    for (var k in eyeData.ct) {
      if (eyeData.ct.hasOwnProperty(k)) {
        ctCoeffs[parseInt(k)] = eyeData.ct[k];
      }
    }

    var entry = {
      id: eyeData.id,
      patientName: eyeData.patient || '',
      eye: eyeData.eye,
      maxOrder: eyeData.maxOrder,
      refPupilMm: eyeData.refPupilMm,
      validZoneMm: eyeData.refPupilMm,
      requiredOrder: Math.min(6, eyeData.maxOrder),
      ctCoeffs: ctCoeffs,
      opdCoeffs: {},
      ctCount: Object.keys(ctCoeffs).length,
      opdCount: 0,
      usable: true,
      sourceInstrument: 'ms39'
    };

    store.opdscanEntries = [entry];
    store.instrument = 'ms39';
    store.metadata = { sourceFile: 'Example: ' + eyeData.l };
    store.files.push({ name: eyeData.l + '_MS39', type: 'ms39_wavefront', instrument: 'ms39', status: 'ok' });

    selectOPDScanEntry(entry.id, false);
    syncLegacyGlobals();
    updateFileInventory();
    var corneaInv = document.getElementById('corneaInventory');
    if (corneaInv) corneaInv.style.display = 'none';
    checkReady();
  } catch (e) {
    // B6 (audit 2026-05-06) — surface failure in UI.
    console.error('Failed to load MS39 example eye:', e);
    if (typeof notifyError === 'function') {
      notifyError('Failed to load MS39 example eye: ' + (e && e.message ? e.message : e));
    }
  }
}

function initExampleMS39Topo() {
  var container = document.getElementById('exampleMS39TopoGrid');
  if (!container || typeof EXAMPLE_MS39_TOPO_DATA === 'undefined' || EXAMPLE_MS39_TOPO_DATA.length === 0) return;
  container.innerHTML = '';

  EXAMPLE_MS39_TOPO_DATA.forEach(function(eye) {
    var card = document.createElement('div');
    card.className = 'example-eye-card';
    card.dataset.eyeId = eye.id;
    card.style.cssText = 'cursor:pointer;border:2px solid transparent;border-radius:8px;padding:4px;text-align:center;width:80px;transition:all 0.2s;';

    var canvas = document.createElement('canvas');
    canvas.id = 'thumbEye_' + eye.id;
    canvas.width = 64;
    canvas.height = 64;
    canvas.style.cssText = 'border-radius:50%;display:block;margin:0 auto;';

    var label = document.createElement('div');
    label.style.cssText = 'font-size:0.72em;margin-top:3px;color:#555;font-weight:500;';
    label.textContent = eye.l;

    card.appendChild(canvas);
    card.appendChild(label);
    card.addEventListener('click', function() { loadExampleMS39TopoEye(eye.id); });
    container.appendChild(card);

    // Render curvature thumbnail
    try {
      if (eye.type === 'polar' && eye.pSA) {
        // Polar entry: quick polar→Cartesian for thumbnail (small 41×41 grid)
        var tRadii = eye.radii.split(',').map(parseFloat);
        var tNRadii = tRadii.length, tNMer = eye.nMer || 256;
        var tRows = eye.pSA.split('|');
        var tPolar = [];
        for (var ti = 0; ti < tRows.length; ti++) {
          var tv = tRows[ti].split(',');
          var tRow = [];
          for (var tj = 0; tj < tv.length; tj++) {
            var s = tv[tj].trim();
            var rv = (s === '') ? NaN : parseFloat(s);
            tRow.push((isFinite(rv) && Math.abs(rv) > 0.01) ? (337.5 / rv) : NaN);
          }
          tPolar.push(tRow);
        }
        var tNx = 41, tHalf = 5.0, tStep = 2 * tHalf / (tNx - 1);
        var tK = new Float64Array(tNx * tNx); tK.fill(NaN);
        var tAngStep = 2 * Math.PI / tNMer;
        var tKmin = 1e9, tKmax = -1e9;
        for (var tiy = 0; tiy < tNx; tiy++) {
          var tyy = -tHalf + tiy * tStep;
          for (var tix = 0; tix < tNx; tix++) {
            var txx = -tHalf + tix * tStep;
            var tr = Math.sqrt(txx*txx + tyy*tyy);
            if (tr > tRadii[tNRadii-1]+0.001) continue;
            var ri = 0;
            while (ri < tNRadii-1 && tRadii[ri+1] < tr) ri++;
            if (ri >= tNRadii-1) ri = tNRadii-2;
            var ttr = (tRadii[ri+1]>tRadii[ri]+1e-12) ? Math.max(0,Math.min(1,(tr-tRadii[ri])/(tRadii[ri+1]-tRadii[ri]))) : 0;
            var tth = Math.atan2(tyy,txx); if (tth<0) tth+=2*Math.PI;
            var tai = tth/tAngStep, ta0=Math.floor(tai)%tNMer, ta1=(ta0+1)%tNMer, tta=tai-Math.floor(tai);
            var r0=tPolar[ri], r1=tPolar[ri+1];
            if(!r0||!r1) continue;
            var v00=r0[ta0],v01=r0[ta1],v10=r1[ta0],v11=r1[ta1];
            if(isFinite(v00)&&isFinite(v01)&&isFinite(v10)&&isFinite(v11)){
              var kv=v00*(1-ttr)*(1-tta)+v01*(1-ttr)*tta+v10*ttr*(1-tta)+v11*ttr*tta;
              tK[tiy*tNx+tix]=kv;
              if(kv<tKmin) tKmin=kv; if(kv>tKmax) tKmax=kv;
            }
          }
        }
        renderAnterionCurvatureThumb(canvas, { K: tK, nx: tNx, ny: tNx, step: tStep, origin: -tHalf }, 64);
      } else if (eye.c && eye.c.d) {
        // Legacy compact curvature entry
        var cNx = eye.c.nx, cNy = eye.c.ny;
        var cRows = eye.c.d.split('|');
        var cK = new Float64Array(cNy * cNx); cK.fill(NaN);
        var cKmin = 1e9, cKmax = -1e9;
        for (var ci = 0; ci < cRows.length; ci++) {
          if (!cRows[ci].trim()) continue;
          var cParts = cRows[ci].split(',');
          var cIy = parseInt(cParts[0]), cXs = parseInt(cParts[1]);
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
        renderAnterionCurvatureThumb(canvas, { K: cK, nx: cNx, ny: cNy, step: 0.25, origin: -5.0 }, 64);
      }
    } catch (e) {
      console.error('Failed to render MS39 Topo thumbnail for', eye.id, e);
    }
  });
}

async function loadExampleMS39TopoEye(eyeId) {
  var eyeData = EXAMPLE_MS39_TOPO_DATA.find(function(e) { return e.id === eyeId; });
  if (!eyeData) return;

  var confirmed = await confirmCorneaChange(eyeId);
  if (confirmed === 'same') {
    if (typeof notifyInfo === 'function') notifyInfo('This cornea is already loaded.');
    return;
  }
  if (!confirmed) return;

  // Clear previous cornea data, switch to MS39
  clearCorneaDataFields();
  APP.appState.pentacam.currentCorneaId = eyeId;
  APP.appState.pentacam.instrument = 'ms39';
  APP.appState.pentacam.metadata = {
    lastName: eyeData.patient.split(' ')[0],
    firstName: eyeData.patient.split(' ')[1] || '',
    eye: eyeData.eye,
    sourceFile: 'Demo MS39 Topo',
    instrument: 'ms39'
  };

  // Helper: decode compact grid data string → Float64Array
  function decodeCompactGrid(compactObj) {
    var gNx = compactObj.nx, gNy = compactObj.ny;
    var z = new Float64Array(gNy * gNx); z.fill(NaN);
    var rows = compactObj.d.split('|');
    for (var ci = 0; ci < rows.length; ci++) {
      if (!rows[ci].trim()) continue;
      var parts = rows[ci].split(',');
      var iy = parseInt(parts[0]), xs = parseInt(parts[1]);
      for (var cj = 2; cj < parts.length; cj++) {
        if (parts[cj] === '') continue;
        var v = parseFloat(parts[cj]);
        if (!isNaN(v)) {
          var ix = xs + (cj - 2);
          if (ix >= 0 && ix < gNx) z[iy * gNx + ix] = v;
        }
      }
    }
    return z;
  }

  var front, backSurf, sagFront;

  if (eyeData.type === 'polar' && eyeData.pEA && eyeData.pEP) {
    // ── Polar-data entry: exact same pipeline as parseMS39TopoCSV ──
    var radii = eyeData.radii.split(',').map(parseFloat);
    var nRadii = radii.length;
    var nMeridians = eyeData.nMer || 256;

    // Decode polar section from pipe-separated rows
    function decodePolarSection(str) {
      var rows = str.split('|');
      var data = [];
      for (var ri = 0; ri < rows.length; ri++) {
        var vals = rows[ri].split(',');
        var row = [];
        for (var ci = 0; ci < vals.length; ci++) {
          var s = vals[ci].trim();
          row.push(s === '' ? NaN : parseFloat(s));
        }
        data.push(row);
      }
      return data;
    }

    // Cartesian grid: ±6mm, step 0.1mm → 121×121 (same as real parser)
    var gridHalf = 6.0, gridStep = 0.1;
    var nGrid = Math.round(2 * gridHalf / gridStep) + 1;
    var xArr = new Float64Array(nGrid);
    var yArr = new Float64Array(nGrid);
    for (var gk = 0; gk < nGrid; gk++) {
      xArr[gk] = -gridHalf + gk * gridStep;
      yArr[gk] = -gridHalf + gk * gridStep;
    }
    var angStep = 2 * Math.PI / nMeridians;

    var _ph = createPolarParserHelpers(radii, xArr, yArr, nGrid, angStep);
    var polarToCartesian = _ph.polarToCartesian;
    var radiusToDiopters = _ph.radiusToDiopters;

    var elevAntPolar = decodePolarSection(eyeData.pEA);
    var elevPostPolar = decodePolarSection(eyeData.pEP);
    var sagAntPolar = decodePolarSection(eyeData.pSA);

    // Elevation surfaces (identical to parseMS39TopoCSV)
    var frontZ = polarToCartesian(elevAntPolar);
    front = attachUniformGridMeta({ x: xArr, y: yArr, z: frontZ, nx: nGrid, ny: nGrid });

    var backZ = polarToCartesian(elevPostPolar);
    backSurf = attachUniformGridMeta({ x: xArr, y: yArr, z: backZ, nx: nGrid, ny: nGrid });

    var brfZ = new Float64Array(nGrid * nGrid);
    for (var bi = 0; bi < brfZ.length; bi++) {
      brfZ[bi] = (isFinite(backZ[bi]) && isFinite(frontZ[bi])) ? (backZ[bi] - frontZ[bi]) : NaN;
    }
    var backRelFront = attachUniformGridMeta({ x: xArr, y: yArr, z: brfZ, nx: nGrid, ny: nGrid });

    // Curvature (identical to parseMS39TopoCSV)
    var sagAntD = radiusToDiopters(sagAntPolar);
    var sagAntZ = polarToCartesian(sagAntD);
    sagFront = attachUniformGridMeta({ x: xArr, y: yArr, z: sagAntZ, nx: nGrid, ny: nGrid });

    if (typeof addGradientsToSurf === 'function') {
      addGradientsToSurf(front);
      addGradientsToSurf(backSurf);
      addGradientsToSurf(backRelFront);
    }

    APP.appState.pentacam.elevation = { front: front, backRelFront: backRelFront, back: backSurf };
    APP.appState.pentacam.curvature = { sagFront: sagFront };

  } else {
    // ── Legacy curvature-only entry (41×41, ±5mm) ──
    var nGrid = eyeData.nx || 41;
    var gridHalf = 5.0;
    var step = 2 * gridHalf / (nGrid - 1);
    var xArr = new Float64Array(nGrid);
    var yArr = new Float64Array(nGrid);
    for (var gi = 0; gi < nGrid; gi++) {
      xArr[gi] = -gridHalf + gi * step;
      yArr[gi] = -gridHalf + gi * step;
    }

    var sagZ = decodeCompactGrid(eyeData.c);
    sagFront = attachUniformGridMeta({ x: xArr, y: yArr, z: sagZ, nx: nGrid, ny: nGrid });

    var elevFrontZ = new Float64Array(nGrid * nGrid); elevFrontZ.fill(NaN);
    var elevBackZ  = new Float64Array(nGrid * nGrid); elevBackZ.fill(NaN);
    var Rpost = 6.4, CCT = 0.54;
    for (var iy = 0; iy < nGrid; iy++) {
      for (var ix = 0; ix < nGrid; ix++) {
        var idx = iy * nGrid + ix;
        var dval = sagZ[idx];
        var xx = xArr[ix], yy = yArr[iy];
        var rr = xx * xx + yy * yy;
        if (isFinite(dval) && dval > 1) {
          var Rant = 337.5 / dval;
          elevFrontZ[idx] = rr / (2 * Rant);
        }
        elevBackZ[idx] = rr / (2 * Rpost) + CCT;
      }
    }
    front    = attachUniformGridMeta({ x: xArr, y: yArr, z: elevFrontZ, nx: nGrid, ny: nGrid });
    backSurf = attachUniformGridMeta({ x: xArr, y: yArr, z: elevBackZ,  nx: nGrid, ny: nGrid });
    if (typeof addGradientsToSurf === 'function') {
      addGradientsToSurf(front);
      addGradientsToSurf(backSurf);
    }

    APP.appState.pentacam.elevation = { front: front, backRelFront: null, back: backSurf };
    APP.appState.pentacam.curvature = { sagFront: sagFront };
  }

  syncLegacyGlobals();
  updateFileInventory();
  refreshCorneaInputModeUI();
  checkReady();

  try { plotCorneaMaps(APP.appState.pentacam.elevation); } catch (e) { console.warn('[MS39 Topo Demo] plotCorneaMaps error:', e); }

  // Highlight selected card (global selector to deselect all other instruments too)
  document.querySelectorAll('.example-eye-card').forEach(function(c) {
    const card = (/** @type {HTMLElement} */ (c));
    card.style.borderColor = card.dataset.eyeId === eyeId ? '#059669' : 'transparent';
    card.style.background = card.dataset.eyeId === eyeId ? '#ecfdf5' : '';
  });
}

// ── Tracey Example Eyes ──
function initExampleTracey() {
  var container = document.getElementById('exampleTraceyGrid');
  if (!container || typeof EXAMPLE_TRACEY_DATA === 'undefined' || EXAMPLE_TRACEY_DATA.length === 0) return;
  container.innerHTML = '';

  EXAMPLE_TRACEY_DATA.forEach(function(eye) {
    var card = document.createElement('div');
    card.className = 'example-eye-card';
    card.dataset.eyeId = eye.id;
    card.style.cssText = 'cursor:pointer;border:2px solid transparent;border-radius:8px;padding:4px;text-align:center;width:80px;transition:all 0.2s;';

    var canvas = document.createElement('canvas');
    canvas.id = 'thumbEye_' + eye.id;
    canvas.width = 64;
    canvas.height = 64;
    canvas.style.cssText = 'border-radius:50%;display:block;margin:0 auto;';

    var label = document.createElement('div');
    label.style.cssText = 'font-size:0.72em;margin-top:3px;color:#555;font-weight:500;';
    label.textContent = eye.l;

    card.appendChild(canvas);
    card.appendChild(label);
    card.addEventListener('click', function() { loadExampleTraceyEye(eye.id); });
    card.addEventListener('dblclick', function(ev) { ev.preventDefault(); showEnlargedWavefrontMap(eye.id, EXAMPLE_TRACEY_DATA, loadExampleTraceyEye, '#b45309'); });
    container.appendChild(card);

    try {
      renderWavefrontThumb(canvas, eye.ct, eye.refPupilMm, eye.maxOrder, 64);
    } catch (e) {
      console.error('Failed to render Tracey thumbnail for', eye.id, e);
    }
  });
}

async function loadExampleTraceyEye(eyeId) {
  var eyeData = EXAMPLE_TRACEY_DATA.find(function(e) { return e.id === eyeId; });
  if (!eyeData) return;

  var confirmed = await confirmCorneaChange(eyeId);
  if (confirmed === 'same') {
    if (typeof notifyInfo === 'function') notifyInfo('This cornea is already loaded.');
    return;
  }
  if (!confirmed) return;

  // Highlight
  document.querySelectorAll('.example-eye-card').forEach(function(c) {
    const card = (/** @type {HTMLElement} */ (c));
    card.style.borderColor = card.dataset.eyeId === eyeId ? '#b45309' : 'transparent';
    card.style.background = card.dataset.eyeId === eyeId ? '#fffbeb' : '';
  });

  try {
    clearCorneaDataFields();
    var store = APP.appState.pentacam;
    store.currentCorneaId = eyeId;
    store.eyeSide = eyeData.eye || null;

    var ctCoeffs = {};
    for (var k in eyeData.ct) {
      if (eyeData.ct.hasOwnProperty(k)) {
        ctCoeffs[parseInt(k)] = eyeData.ct[k];
      }
    }

    var entry = {
      id: eyeData.id,
      patientName: eyeData.patient || '',
      eye: eyeData.eye,
      maxOrder: eyeData.maxOrder,
      refPupilMm: eyeData.refPupilMm,
      validZoneMm: eyeData.validZoneMm || eyeData.refPupilMm,
      requiredOrder: Math.min(6, eyeData.maxOrder),
      ctCoeffs: ctCoeffs,
      opdCoeffs: {},
      ctCount: Object.keys(ctCoeffs).length,
      opdCount: 0,
      usable: true,
      sourceInstrument: 'tracey'
    };

    store.opdscanEntries = [entry];
    store.instrument = 'tracey';
    store.metadata = { sourceFile: 'Example: ' + eyeData.l };
    store.files.push({ name: eyeData.l + '_Tracey', type: 'tracey_wavefront', instrument: 'tracey', status: 'ok' });

    selectOPDScanEntry(entry.id, false);
    syncLegacyGlobals();
    updateFileInventory();
    var corneaInv = document.getElementById('corneaInventory');
    if (corneaInv) corneaInv.style.display = 'none';
    checkReady();
  } catch (e) {
    // B6 (audit 2026-05-06) — surface failure in UI.
    console.error('Failed to load Tracey example eye:', e);
    if (typeof notifyError === 'function') {
      notifyError('Failed to load Tracey example eye: ' + (e && e.message ? e.message : e));
    }
  }
}

// ── Scansys Elevation Examples ──
function decodeCompactScansysGrid(encodedStr, xs, ys, nx, ny) {
  // Decode compact format: rows separated by |
  // Each row: iy,startIx,val1,val2,...
  var Z = new Float64Array(ny * nx);
  Z.fill(NaN);
  var parts = encodedStr.split('|');
  for (var p = 0; p < parts.length; p++) {
    if (!parts[p]) continue;
    var cols = parts[p].split(',');
    var iy = parseInt(cols[0]);
    var startIx = parseInt(cols[1]);
    for (var c = 2; c < cols.length; c++) {
      var ix = startIx + (c - 2);
      if (ix >= nx || iy >= ny) continue;
      var v = cols[c] === '' ? NaN : parseFloat(cols[c]);
      Z[iy * nx + ix] = v;
    }
  }
  return Z;
}

function buildScansysElevationFromCompact(eye) {
  var nx = eye.nx, ny = eye.ny;
  var xs = eye.xs, ys = eye.ys;

  // Decode raw sagittal heights
  var sagFront = decodeCompactScansysGrid(eye.front, xs, ys, nx, ny);
  var sagBack  = decodeCompactScansysGrid(eye.back, xs, ys, nx, ny);

  // Find vertex (maximum of front sag = center of cornea)
  var vtxIdx = 0, vtxVal = -1e30;
  for (var i = 0; i < sagFront.length; i++) {
    if (Number.isFinite(sagFront[i]) && sagFront[i] > vtxVal) { vtxVal = sagFront[i]; vtxIdx = i; }
  }
  var refFront = vtxVal;

  // Convert to elevation: front = refFront - sag, back abs = refFront - sagBack, backRel = sagFront - sagBack
  var zFront = new Float64Array(nx * ny);
  var zBackAbs = new Float64Array(nx * ny);
  var zBackRel = new Float64Array(nx * ny);
  for (var i = 0; i < zFront.length; i++) {
    var f = sagFront[i], b = sagBack[i];
    zFront[i] = Number.isFinite(f) ? (refFront - f) : NaN;
    zBackAbs[i] = Number.isFinite(b) ? (refFront - b) : NaN;
    zBackRel[i] = (Number.isFinite(f) && Number.isFinite(b)) ? (f - b) : NaN;
  }

  var x = xs.map(Number);
  var y = ys.map(Number);

  return {
    front: attachUniformGridMeta({ x: x, y: y, z: zFront, nx: nx, ny: ny }),
    back: attachUniformGridMeta({ x: x, y: y, z: zBackAbs, nx: nx, ny: ny }),
    backRelFront: attachUniformGridMeta({ x: x, y: y, z: zBackRel, nx: nx, ny: ny }),
    refFrontRawMm: refFront,
    centralThicknessUm: Number.isFinite(zBackRel[vtxIdx]) ? zBackRel[vtxIdx] * 1000 : NaN
  };
}

function initExampleScansysElev() {
  var container = document.getElementById('exampleScansysElevGrid');
  if (!container || typeof EXAMPLE_SCANSYS_ELEV_DATA === 'undefined' || EXAMPLE_SCANSYS_ELEV_DATA.length === 0) return;
  container.innerHTML = '';

  EXAMPLE_SCANSYS_ELEV_DATA.forEach(function(eye) {
    var card = document.createElement('div');
    card.className = 'example-eye-card';
    card.dataset.eyeId = eye.id;
    card.style.cssText = 'cursor:pointer;border:2px solid transparent;border-radius:8px;padding:4px;text-align:center;width:80px;transition:all 0.2s;';

    var canvas = document.createElement('canvas');
    canvas.id = 'thumbEye_' + eye.id;
    canvas.width = 64;
    canvas.height = 64;
    canvas.style.cssText = 'border-radius:50%;display:block;margin:0 auto;';

    var label = document.createElement('div');
    label.style.cssText = 'font-size:0.72em;margin-top:3px;color:#555;font-weight:500;';
    label.textContent = eye.l;

    card.appendChild(canvas);
    card.appendChild(label);
    card.addEventListener('click', function() { loadExampleScansysElevEye(eye.id); });
    card.addEventListener('dblclick', function(ev) { ev.preventDefault(); showEnlargedCurvatureMapGeneric(eye.id, EXAMPLE_SCANSYS_ELEV_DATA, loadExampleScansysElevEye, '#7c3aed', 'Curvature', renderAnterionCurvatureThumb); });
    container.appendChild(card);

    // Render thumbnail from curvature or elevation data
    try {
      if (eye.c && eye.c.d) {
        var cNx = eye.c.nx, cNy = eye.c.ny;
        var cRows = eye.c.d.split('|');
        var cK = new Float64Array(cNy * cNx); cK.fill(NaN);
        for (var ci = 0; ci < cRows.length; ci++) {
          if (!cRows[ci].trim()) continue;
          var cParts = cRows[ci].split(',');
          var cIy = parseInt(cParts[0]), cXs = parseInt(cParts[1]);
          for (var cj = 2; cj < cParts.length; cj++) {
            if (cParts[cj] === '') continue;
            var ckv = parseFloat(cParts[cj]);
            if (!isNaN(ckv)) { var cIx = cXs + (cj - 2); if (cIx >= 0 && cIx < cNx) cK[cIy * cNx + cIx] = ckv; }
          }
        }
        renderAnterionCurvatureThumb(canvas, { K: cK, nx: cNx, ny: cNy, step: 0.2, origin: -6.0 }, 64);
      } else if (eye.front) {
        // Fallback: render front elevation as thumbnail (same transform as buildScansysElevationFromCompact)
        var eNx = eye.nx, eNy = eye.ny;
        var sagF = decodeCompactScansysGrid(eye.front, eye.xs, eye.ys, eNx, eNy);
        // Convert sag to elevation: find vertex (max sag), then elev = refFront - sag
        var refF = -1e30;
        for (var si = 0; si < sagF.length; si++) {
          if (Number.isFinite(sagF[si]) && sagF[si] > refF) refF = sagF[si];
        }
        var eZ = new Float64Array(sagF.length);
        for (var si = 0; si < sagF.length; si++) {
          eZ[si] = Number.isFinite(sagF[si]) ? (refF - sagF[si]) : NaN;
        }
        renderElevationThumb(canvas, eZ, eNx, eNy, eye.xs, eye.ys, 64);
      }
    } catch (e) {
      console.error('Failed to render Scansys elevation thumbnail for', eye.id, e);
    }
  });
}

async function loadExampleScansysElevEye(eyeId) {
  var eyeData = EXAMPLE_SCANSYS_ELEV_DATA.find(function(e) { return e.id === eyeId; });
  if (!eyeData) return;

  var confirmed = await confirmCorneaChange(eyeId);
  if (confirmed === 'same') {
    if (typeof notifyInfo === 'function') notifyInfo('This cornea is already loaded.');
    return;
  }
  if (!confirmed) return;

  // Highlight
  document.querySelectorAll('.example-eye-card').forEach(function(c) {
    const card = (/** @type {HTMLElement} */ (c));
    card.style.borderColor = card.dataset.eyeId === eyeId ? '#7c3aed' : 'transparent';
    card.style.background = card.dataset.eyeId === eyeId ? '#f5f3ff' : '';
  });

  try {
    clearCorneaDataFields();
    var store = APP.appState.pentacam;
    store.currentCorneaId = eyeId;

    // Reconstruct elevation from compact data
    var elevation = buildScansysElevationFromCompact(eyeData);
    store.instrument = 'scansys';
    store.elevation = elevation;
    store.elevationBFS = null;
    store.metadata = { sourceFile: 'Example: Scansys ' + eyeData.l };

    addGradientsToSurf(store.elevation.front);
    addGradientsToSurf(store.elevation.back);

    // Synthesize curvature maps (same as parseScansysElevationXLSX does)
    if (typeof APP.synthesizeSagittalCurvatureMap === 'function') {
      store.curvature = {
        sagFront: APP.synthesizeSagittalCurvatureMap(elevation.front, 0.3375),
        sagBack:  APP.synthesizeSagittalCurvatureMap(elevation.back, -0.04),
        tanFront: null, tanBack: null, tcrp: null,
        radiusFront: null, radiusBack: null
      };
    } else {
      store.curvature = null;
    }
    store.pachymetry = null;

    store.files.push({ name: 'Scansys_' + eyeData.l, type: 'scansys_elevation', instrument: 'scansys', status: 'ok' });

    syncLegacyGlobals();
    updateFileInventory();
    var corneaInv = document.getElementById('corneaInventory');
    if (corneaInv) corneaInv.style.display = 'none';
    checkReady();
    try { plotCorneaMaps(store.elevation); } catch (e) {}
  } catch (e) {
    console.error('Failed to load Scansys elevation example:', e);
  }
}


// Render curvature thumbnail directly from pre-computed K map (no gradient computation)
function renderCurvatureThumbFromMap(canvasEl, cm, size) {
  if (!size) size = 64;
  canvasEl.width = size;
  canvasEl.height = size;
  var maxR = 4.5;
  var ctx = canvasEl.getContext('2d');
  var Krange = Math.max(cm.Kmax - cm.Kmin, 0.5);
  var imageData = ctx.createImageData(size, size);
  var d = imageData.data;
  var nx = cm.nx, ny = cm.ny;

  for (var py = 0; py < size; py++) {
    for (var px = 0; px < size; px++) {
      var mm_x = ((px / (size - 1)) * 2 - 1) * maxR;
      var mm_y = -((py / (size - 1)) * 2 - 1) * maxR; // negate: superior at top
      var r_mm = Math.sqrt(mm_x * mm_x + mm_y * mm_y);
      var off = (py * size + px) * 4;
      if (r_mm > maxR) { d[off + 3] = 0; continue; }

      // Map mm to grid index
      var fix = (mm_x + 7.0) / 0.1;
      var fiy = (mm_y + 7.0) / 0.1;
      var ix0 = Math.floor(fix), iy0 = Math.floor(fiy);
      var ix1 = ix0 + 1, iy1 = iy0 + 1;

      var kv = NaN;
      if (ix0 >= 0 && ix1 < nx && iy0 >= 0 && iy1 < ny) {
        var k00 = cm.K[iy0 * nx + ix0], k01 = cm.K[iy0 * nx + ix1];
        var k10 = cm.K[iy1 * nx + ix0], k11 = cm.K[iy1 * nx + ix1];
        var fx = fix - ix0, fy = fiy - iy0;
        if (!isNaN(k00) && !isNaN(k01) && !isNaN(k10) && !isNaN(k11)) {
          kv = k00 * (1 - fx) * (1 - fy) + k01 * fx * (1 - fy) + k10 * (1 - fx) * fy + k11 * fx * fy;
        } else {
          var nix = Math.round(fix), niy = Math.round(fiy);
          if (nix >= 0 && nix < nx && niy >= 0 && niy < ny) kv = cm.K[niy * nx + nix];
        }
      }

      if (isNaN(kv)) { d[off + 3] = 0; continue; }
      var c = pentacamCurvatureColor(kv);
      d[off] = c[0]; d[off + 1] = c[1]; d[off + 2] = c[2]; d[off + 3] = 255;
    }
  }
  ctx.putImageData(imageData, 0, 0);
  canvasEl._sagStats = { Kmin: cm.Kmin, Kmax: cm.Kmax, K_center: cm.K_center };
}

// ── [PHASE 4d] parseImplantCSV + xlsxToCSVText + parseImplantXLSX deplaces vers src/io/implantParser.js ──


// ── [N3] attachUniformGridMeta deplacee vers src/core/utils.js (globale hoistee) ──

function antiAliasResample(x, y, w, nx, ny, targetN, diameter) {
  // Filtre gaussien 2D séparable avant sous-échantillonnage
  const step = Math.max(1, Math.ceil((nx - 1) / (targetN - 1)));
  const sigma = step / 2.0;  // sigma en pixels pour couper à la Nyquist du sous-échantillonnage
  const krad = Math.ceil(3 * sigma);

  // Construire le noyau 1D
  const ksize = 2 * krad + 1;
  const kernel = new Float64Array(ksize);
  let ksum = 0;
  for (let i = 0; i < ksize; i++) {
    const d = i - krad;
    kernel[i] = Math.exp(-0.5 * (d / sigma) * (d / sigma));
    ksum += kernel[i];
  }
  for (let i = 0; i < ksize; i++) kernel[i] /= ksum;

  // Passe horizontale
  const tmp = new Float64Array(ny * nx);
  const wgt = new Float64Array(ny * nx);
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      let s = 0, sw = 0;
      for (let k = -krad; k <= krad; k++) {
        const jx = ix + k;
        if (jx < 0 || jx >= nx) continue;
        const v = w[iy * nx + jx];
        if (isNaN(v)) continue;
        const kv = kernel[k + krad];
        s += v * kv;
        sw += kv;
      }
      tmp[iy * nx + ix] = sw > 0.01 ? s / sw : NaN;
      wgt[iy * nx + ix] = sw;
    }
  }
  // Passe verticale
  const filtered = new Float64Array(ny * nx);
  for (let ix = 0; ix < nx; ix++) {
    for (let iy = 0; iy < ny; iy++) {
      let s = 0, sw = 0;
      for (let k = -krad; k <= krad; k++) {
        const jy = iy + k;
        if (jy < 0 || jy >= ny) continue;
        const v = tmp[jy * nx + ix];
        if (isNaN(v)) continue;
        const kv = kernel[k + krad];
        s += v * kv;
        sw += kv;
      }
      filtered[iy * nx + ix] = sw > 0.01 ? s / sw : NaN;
    }
  }

  // Sous-échantillonner
  const nxs = Math.floor((nx - 1) / step) + 1;
  const nys = Math.floor((ny - 1) / step) + 1;
  const xs = new Float64Array(nxs), ys = new Float64Array(nys);
  const ws = new Float64Array(nys * nxs);
  for (let i = 0; i < nxs; i++) xs[i] = x[i * step];
  for (let i = 0; i < nys; i++) ys[i] = y[i * step];
  for (let iy = 0; iy < nys; iy++)
    for (let ix = 0; ix < nxs; ix++) {
      const orig = filtered[iy * step * nx + ix * step];
      ws[iy * nxs + ix] = isNaN(w[iy * step * nx + ix * step]) ? NaN : orig;
    }
  return attachUniformGridMeta({ x: xs, y: ys, w: ws, nx: nxs, ny: nys, diameter });
}

// │  §3  ANALYSIS — Simulation, toric, HOA, IOL pose, IOL bench            │
// │                                                                        │
// │  Each analysis module: reads config, runs computation, returns results. │
// │  Functions: runSimulation, runToricBenefitAnalysis,                     │
// │  runHOAImpactAnalysis, runIOLPositionDistanceAnalysis,                  │
// │  analyzeImplantOnly (IOL bench), computeDistanceMetrics,               │
// │  sweepThroughFocus wrappers, pose grid builders                        │
// └──────────────────────────────────────────────────────────────────────────┘

// ============================================================
//  [PHASE 3o] DISTANCE-ONLY ROBUSTNESS HELPERS deplace vers
//  src/analysis/distanceRobustness.js (47 fonctions, ~85 kB).
// ============================================================

// ============================================================
//  [PHASE 3p] DEDICATED DISTANCE-ONLY IOL POSITION ANALYSIS
//  deplace vers src/analysis/iolPositionDistance.js (2 fonctions).
// ============================================================

// ============================================================
//  [PHASE 3l] CORNEAL HOA block + computeZernikeDecomposition
//  moved to src/core/corneaHOA.js (6 fonctions).
// ============================================================



// ============================================================
//  [PHASE 3d] PSF/MTF/metrics block moved to src/core/psfMtf.js
//  23 fonctions deplacees : psfFromWavefront, otfFromPsf,
//  mtfFromOtf, mtfFromPsf, sampleMTF*, strehlRatio, MTFa,
//  encircledEnergy, haloRatio, VSOTF, predictVAfromMTFa, etc.
//  Toutes restent accessibles globalement (function hoisting).
// ============================================================


// ── Depth of Focus from through-focus curve ──
function computeDOF(tfRows, field, threshold) {
  // field: 'mtf50', 'mtfa', etc.
  // threshold: e.g. 0.05 or 0.1
  if (!tfRows || tfRows.length === 0) return { dof: NaN, rangeMin: NaN, rangeMax: NaN };

  var above = [];
  for (var i = 0; i < tfRows.length; i++) {
    if (Number.isFinite(tfRows[i][field]) && tfRows[i][field] >= threshold) {
      above.push(tfRows[i].vergence);
    }
  }
  if (above.length === 0) return { dof: 0, rangeMin: NaN, rangeMax: NaN };

  var rangeMin = Math.min.apply(null, above);
  var rangeMax = Math.max.apply(null, above);
  return {
    dof: Math.abs(rangeMax - rangeMin),
    rangeMin: rangeMin,
    rangeMax: rangeMax
  };
}

// ── Extract key metrics at specific vergence points ──
function extractMetricsAtVergence(tfRows, targetV) {
  if (!tfRows || tfRows.length === 0) return null;
  // Find closest vergence
  var bestIdx = 0, bestDist = Infinity;
  for (var i = 0; i < tfRows.length; i++) {
    var d = Math.abs(tfRows[i].vergence - targetV);
    if (d < bestDist) { bestDist = d; bestIdx = i; }
  }
  return tfRows[bestIdx];
}


// ============================================================
//  [PHASE 3q] IMPLANT-ONLY BENCH ANALYSIS deplace vers
//  src/analysis/implantBench.js (5 fonctions).
// ============================================================

