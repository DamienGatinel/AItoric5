// src/render/extendedOptotypes.js
//
// Rendu de stimuli/optotypes — extrait de src/app-monolith.js sans modification.
// 12 fonctions (APP=0, DOM=2).

// ============================================================
//  EXTENDED OPTOTYPES
// ------------------------------------------------------------
//  - Sloan single letter   (Ferris et al., standardisation)
//  - Tumbling E            (direction discrimination, literacy-free)
//  - Landolt C             (ISO 8596 reference optotype)
//  - ETDRS row             (5 balanced Sloan letters)
//  - Sine grating          (Campbell-Robson style, single frequency)
//  All share the canonical arcmin→px conversion of renderOptotypeStrip,
//  so the angular size (logMAR) is preserved across stimuli and the
//  convolution pipeline remains unchanged.
// ============================================================

// Round 7.1.A — Removed the silent Math.max(20, ...) floor that previously
// inflated tiny logmar letters and falsified the VA prediction at the small
// end of the sweep. The function now returns the EXACT size implied by the
// retinal pitch + logmar formula.
//
// Rationale (audit 2026-04-30, priority 2):
//   "Le clamp de taille minimale [...] est particulièrement problématique
//    pour la VA : si une lettre censée être petite est artificiellement
//    agrandie, la courbe VA devient fausse."
//
// Sub-Nyquist warning: callers can call _letterSizeWarning(returnedPx) to
// get a string flag when the rendered size is too small for the FFT-based
// convolution kernel. The flag is surfaced on iq.warning by
// computeConvolvedImageQuality.
function _letterPxSize(dxRetMm, fEyeMm, logmar) {
  var letterArcmin = 5 * Math.pow(10, logmar);
  var letterHmm = fEyeMm * Math.tan(letterArcmin / 60 * Math.PI / 180);
  // Minimum 1 px to avoid 0×0 canvases (degenerate, would crash the FFT
  // convolver). NO upward floor: if the math gives 3 px, we render 3 px.
  return Math.max(1, Math.round(letterHmm / dxRetMm));
}

function _letterSizeWarning(letterHpx) {
  if (!Number.isFinite(letterHpx)) return null;
  if (letterHpx < 4) return 'tiny_optotype_aliased_' + letterHpx + 'px';
  if (letterHpx < 8) return 'tiny_optotype_subnyquist_' + letterHpx + 'px';
  return null;
}

function renderSingleLetter(letter, dxRetMm, fEyeMm, logmar) {
  if (typeof document === 'undefined') return null;
  var letter1 = (letter || 'E').toUpperCase().charAt(0);
  var letterHpx = _letterPxSize(dxRetMm, fEyeMm, logmar);
  var fontSize = Math.max(12, Math.round(letterHpx * 0.9));
  var padding = 24;
  var cnv = document.createElement('canvas');
  var ctx = cnv.getContext('2d');
  ctx.font = 'bold ' + fontSize + 'px DejaVu Sans, Arial, sans-serif';
  var metrics = ctx.measureText(letter1);
  var w = Math.max(letterHpx + 2 * padding, Math.ceil(metrics.width) + 2 * padding);
  var h = letterHpx + 2 * padding;
  cnv.width = w; cnv.height = h;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#000';
  ctx.font = 'bold ' + fontSize + 'px DejaVu Sans, Arial, sans-serif';
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillText(letter1, Math.round((w - metrics.width) / 2), padding);
  var imgData = ctx.getImageData(0, 0, w, h);
  var arr = new Float64Array(w * h);
  for (var i = 0; i < w * h; i++) arr[i] = imgData.data[i * 4] / 255.0;
  return { data: arr, w: w, h: h, trueLetter: letter1 };
}

/**
 * Tumbling E, orientation ∈ {up, down, left, right}.
 * Drawn as three parallel bars joined by a back bar — ISO-compliant proportions
 * (stroke = 1/5 letter size, gaps = 1/5 letter size).
 */
function renderTumblingE(orientation, dxRetMm, fEyeMm, logmar) {
  orientation = orientation || 'right';
  var s = _letterPxSize(dxRetMm, fEyeMm, logmar);
  var unit = Math.max(1, Math.round(s / 5));
  var letterSz = unit * 5;
  var padding = 24;
  var w = letterSz + 2 * padding;
  var h = letterSz + 2 * padding;
  var arr = new Float64Array(w * h);
  for (var i = 0; i < arr.length; i++) arr[i] = 1.0; // white background

  function fillRect(x0, y0, ww, hh) {
    var x1 = Math.min(w, x0 + ww), y1 = Math.min(h, y0 + hh);
    x0 = Math.max(0, x0); y0 = Math.max(0, y0);
    for (var y = y0; y < y1; y++)
      for (var x = x0; x < x1; x++) arr[y * w + x] = 0.0;
  }

  // Build a canonical "E" (open on the right) then rotate by orientation.
  var ox = padding, oy = padding;
  function drawCanonicalE() {
    fillRect(ox, oy, unit, letterSz);                   // back
    fillRect(ox, oy, letterSz, unit);                   // top
    fillRect(ox, oy + 2 * unit, letterSz, unit);        // middle
    fillRect(ox, oy + 4 * unit, letterSz, unit);        // bottom
  }

  // Easier: draw canonical, then rotate the whole array if needed.
  drawCanonicalE();

  if (orientation === 'right') return { data: arr, w: w, h: h, trueLetter: 'E-right' };

  // Rotate in-place: canonical E "opens right". We rotate 90/180/270.
  function rot(arr2, w2, h2, angle) {
    var out = new Float64Array(arr2.length);
    var nw = w2, nh = h2;
    if (angle === 90 || angle === 270) { nw = h2; nh = w2; }
    for (var y = 0; y < h2; y++) {
      for (var x = 0; x < w2; x++) {
        var sx, sy;
        if (angle === 90)  { sx = y;           sy = w2 - 1 - x; }
        else if (angle === 180) { sx = w2 - 1 - x; sy = h2 - 1 - y; }
        else if (angle === 270) { sx = h2 - 1 - y; sy = x;           }
        else { sx = x; sy = y; }
        out[sy * nw + sx] = arr2[y * w2 + x];
      }
    }
    return { data: out, w: nw, h: nh };
  }

  // Round 2.3 audit fix — vertical orientations were swapped.
  //
  // The rotation formula in `rot()` for angle=90 maps input (x, y) to
  // output (sx=y, sy=w-1-x) — equivalent to a 90° CCW rotation in
  // screen coordinates (y-axis pointing down). Starting from a canonical
  // E that opens RIGHT, this produces an E that opens UP, NOT down.
  //
  // The previous mapping `down=90, up=270` therefore rendered the
  // letters with vertical orientations swapped, while still labelling
  // them "E-up" / "E-down". The internal observer was consistent with
  // itself (templates and test used the same buggy mapping) but the
  // human responses were systematically inverted on the verticals
  // (true=up → response=down, and reverse).
  //
  // Fix : swap the angle assignments so the trueLetter label matches
  // the visual opening direction.
  var angle = 0;
  if (orientation === 'up')    angle = 90;
  if (orientation === 'left')  angle = 180;
  if (orientation === 'down')  angle = 270;

  var r = rot(arr, w, h, angle);
  return { data: r.data, w: r.w, h: r.h, trueLetter: 'E-' + orientation };
}

/**
 * Landolt C — ISO 8596 reference (audited Round 7.2.C, 2026-04-30).
 *
 * Geometry verified against ISO 8596:2017 §5 :
 *   - Outer diameter      = 5 units = letter height   ✓
 *   - Stroke thickness    = 1 unit  (rOuter - rInner) ✓
 *   - Gap angular width   = 72° (= 1/5 of full circle, ie 1u arc length
 *     at the outer radius)                            ✓
 *   - Centre of gap aligned with the requested orientation (0° / 90° /
 *     180° / 270° = right / up / left / down)         ✓
 *
 * 4-AFC : nChoices = 4 (the 4 orthogonal orientations). If a future
 * 8-AFC variant is added (with diagonals), the orientation set and
 * nChoices must be widened accordingly — see WORKPLAN-Round-7 §P3.
 *
 * Gap size = 1/5 letter size, oriented at the requested direction.
 */
function renderLandoltC(orientation, dxRetMm, fEyeMm, logmar) {
  // LEGACY — kept for backward-compat with v1 calibrations.
  // The gap subtends 72° (1/5 of the circumference), which is custom and
  // NOT ISO 8596 standard. New code should call renderLandoltC8afcIso
  // (audit P0.10–P0.11). renderLandoltC4afcCustom is an alias of this
  // function but does explicit 4-orientation validation.
  orientation = orientation || 'right';
  var s = _letterPxSize(dxRetMm, fEyeMm, logmar);
  var unit = Math.max(1, Math.round(s / 5));
  var letterSz = unit * 5;
  var padding = 24;
  var w = letterSz + 2 * padding;
  var h = letterSz + 2 * padding;
  var arr = new Float64Array(w * h);
  for (var i = 0; i < arr.length; i++) arr[i] = 1.0;

  var cx = padding + letterSz / 2, cy = padding + letterSz / 2;
  var rOuter = letterSz / 2, rInner = rOuter - unit;
  var gapHalfDeg = 36;     // CUSTOM 4-AFC : 72° gap (1/5 circumference)

  var dirAngle = { right: 0, up: 90, left: 180, down: 270 }[orientation];
  if (dirAngle == null) dirAngle = 0;

  for (var y = 0; y < h; y++) {
    for (var x = 0; x < w; x++) {
      var dx = x - cx, dy = y - cy;
      var r = Math.sqrt(dx * dx + dy * dy);
      if (r >= rInner && r <= rOuter) {
        var ang = Math.atan2(-dy, dx) * 180 / Math.PI;
        if (ang < 0) ang += 360;
        var d = Math.abs(ang - dirAngle);
        if (d > 180) d = 360 - d;
        if (d > gapHalfDeg) arr[y * w + x] = 0.0;
      }
    }
  }
  return {
    data: arr, w: w, h: h, trueLetter: 'C-' + orientation,
    // Audit P3.2 — track which Landolt variant produced this stimulus.
    landoltVariant: 'landoltC_4afc_custom',
    landoltGapDeg:  72,
    landoltOrientationsCount: 4
  };
}

// Audit P3.2 — explicit 4-AFC custom alias.
function renderLandoltC4afcCustom(orientation, dxRetMm, fEyeMm, logmar) {
  var validOrient = { right: 1, up: 1, left: 1, down: 1 };
  if (!validOrient[orientation]) orientation = 'right';
  return renderLandoltC(orientation, dxRetMm, fEyeMm, logmar);
}

// Audit P3.2 — ISO 8596-style 8-AFC Landolt C.
//   - 8 orientations (cardinal + diagonal) :
//     'right', 'up-right', 'up', 'up-left', 'left', 'down-left',
//     'down', 'down-right'
//   - Gap = 1/5 of OUTER DIAMETER measured as a chord. At rOuter = 2.5 u,
//     the half-angle is asin( (1u/2) / rOuter ) ≈ asin(0.2) ≈ 11.54° ;
//     so the gap subtends ~23.08°, NOT 72°.
//   - Stroke thickness = 1 u (same as cardinal Sloan).
function renderLandoltC8afcIso(orientation, dxRetMm, fEyeMm, logmar) {
  var dirMap = {
    'right':       0,
    'up-right':   45,
    'up':         90,
    'up-left':   135,
    'left':      180,
    'down-left': 225,
    'down':      270,
    'down-right':315
  };
  var dirAngle = dirMap[orientation];
  if (dirAngle == null) { orientation = 'right'; dirAngle = 0; }

  var s = _letterPxSize(dxRetMm, fEyeMm, logmar);
  var unit = Math.max(1, Math.round(s / 5));
  var letterSz = unit * 5;
  var padding = 24;
  var w = letterSz + 2 * padding;
  var h = letterSz + 2 * padding;
  var arr = new Float64Array(w * h);
  for (var i = 0; i < arr.length; i++) arr[i] = 1.0;

  var cx = padding + letterSz / 2, cy = padding + letterSz / 2;
  var rOuter = letterSz / 2, rInner = rOuter - unit;
  // ISO geometry — gap chord = 1 unit, at outer ring rOuter = 2.5 u :
  //   gapHalfDeg = asin( (unit/2) / rOuter ) × 180/π ≈ 11.54°
  var gapHalfDeg = Math.asin( (unit / 2) / rOuter ) * 180 / Math.PI;

  for (var y = 0; y < h; y++) {
    for (var x = 0; x < w; x++) {
      var dx = x - cx, dy = y - cy;
      var r = Math.sqrt(dx * dx + dy * dy);
      if (r >= rInner && r <= rOuter) {
        var ang = Math.atan2(-dy, dx) * 180 / Math.PI;
        if (ang < 0) ang += 360;
        var d = Math.abs(ang - dirAngle);
        if (d > 180) d = 360 - d;
        if (d > gapHalfDeg) arr[y * w + x] = 0.0;
      }
    }
  }
  return {
    data: arr, w: w, h: h, trueLetter: 'C-' + orientation,
    landoltVariant: 'landoltC_8afc_iso',
    landoltGapDeg:  2 * gapHalfDeg,
    landoltOrientationsCount: 8
  };
}

/**
 * ETDRS row index accessor — reads the optional #cfgPreviewETDRSRow selector
 * if present, otherwise falls back to row 0. This keeps the matrix
 * deterministic across cells and re-renders, so differences measured
 * between two implants can only come from the optics, never from a
 * randomly drawn letter row.
 */
function getPreviewETDRSRowIndex() {
  var el = document.getElementById('cfgPreviewETDRSRow');
  var idx = el ? parseInt(el.value, 10) : 0;
  return Number.isFinite(idx) ? idx : 0;
}

/**
 * Balanced ETDRS-style row (5 Sloan letters).
 * Deterministic: the row is chosen by `opts.rowIndex`, else by the UI
 * selector, else defaults to row 0. Never picks a random row — that would
 * corrupt implant-vs-implant comparisons (the difference could come from
 * the letter set rather than from the optics).
 */
function renderETDRSRow(dxRetMm, fEyeMm, logmar, opts) {
  opts = opts || {};
  var rows = [
    'D K H N O',
    'H S R C V',
    'Z N O K D',
    'R K D C S',
    'V O H S Z'
  ];
  var idx = Number.isFinite(opts.rowIndex)
    ? opts.rowIndex
    : getPreviewETDRSRowIndex();
  idx = ((Math.round(idx) % rows.length) + rows.length) % rows.length;

  var stim = renderOptotypeStrip(rows[idx], dxRetMm, fEyeMm, logmar);
  stim.trueETDRSRow = rows[idx];
  stim.etdrsRowIndex = idx;
  return stim;
}

/**
 * Sine-grating: horizontal or vertical alternating bars at the
 * spatial frequency equivalent to the current logmar (5 cycles
 * over the letter height, as for Snellen stroke width).
 */
function renderGrating(orientation, dxRetMm, fEyeMm, logmar) {
  var s = _letterPxSize(dxRetMm, fEyeMm, logmar);
  var padding = 24;
  var w = s * 6 + 2 * padding;
  var h = s + 2 * padding;
  var arr = new Float64Array(w * h);
  // Period = s / 2.5 px (≈ stroke width × 2) → 2.5 cycles per letter height
  var periodPx = Math.max(2, Math.round(s / 2.5));
  for (var y = 0; y < h; y++) {
    for (var x = 0; x < w; x++) {
      var phase;
      if (orientation === 'vertical') phase = (x - padding) / periodPx;
      else                            phase = (y - padding) / periodPx;
      var v = 0.5 + 0.5 * Math.cos(2 * Math.PI * phase);
      // invert so bright = white bg, dark = letter-like minima
      arr[y * w + x] = v;
    }
  }
  // Clear outer padding to pure white
  for (var yy = 0; yy < h; yy++) {
    for (var xx = 0; xx < w; xx++) {
      if (yy < padding || yy >= h - padding || xx < padding || xx >= w - padding) {
        arr[yy * w + xx] = 1.0;
      }
    }
  }
  return { data: arr, w: w, h: h };
}

/**
 * Stimulus factory.
 *
 * Supported kinds:
 *   'letters'    - default EHONC strip (legacy)
 *   'sloan'      - single Sloan letter (default 'E')
 *   'etdrs'      - balanced 5-letter ETDRS row
 *   'tumblingE'  - tumbling E (orientation sampled or 'right')
 *   'landoltC'   - Landolt C (orientation sampled or 'right')
 *   'grating'    - horizontal or vertical sine-grating
 *   'night'      - night point scene (halos)
 *
 * opts = { letter, orientation, gratingOrientation }  (all optional)
 *
 * @returns {{ data: Float64Array, w: number, h: number } | null}
 */
function normalizedSloanLetter(letter) {
  var L = (letter || 'C').toString().toUpperCase().charAt(0);
  var valid = ['C','D','H','K','N','O','R','S','V','Z'];
  return valid.indexOf(L) >= 0 ? L : 'C';
}

function renderPreviewStimulus(kind, dxRetMm, fEyeMm, logmar, opts) {
  opts = opts || {};
  // v9 — wrap rendered stimulus with acuity/sampling metadata so downstream
  // metrics (acuity-aware band-pass, line-score chance correction) can adapt.
  function _enrich(stim) {
    if (!stim) return stim;
    if (Number.isFinite(logmar) && stim.logmar == null) stim.logmar = logmar;
    if (stim.dxRetMm == null) stim.dxRetMm = dxRetMm;
    if (stim.fEyeMm == null) stim.fEyeMm = fEyeMm;
    if (stim.arcminPerPx == null && Number.isFinite(dxRetMm) && Number.isFinite(fEyeMm)) {
      var arcminPerPx = (dxRetMm / fEyeMm) * (180 / Math.PI) * 60;
      stim.arcminPerPx = arcminPerPx;
      stim.ppd = 60 / arcminPerPx;
    }
    if (stim.letterHeightArcmin == null && Number.isFinite(logmar)) {
      stim.letterHeightArcmin = 5 * Math.pow(10, logmar);
    }
    // Audit A5.3 — always tag the stimulus with the kind requested by
    // the caller, so computeConvolvedImageQuality can read
    // reference.stimulusKind without relying on the renderer setting it.
    if (!stim.stimulusKind && kind)            stim.stimulusKind = kind;
    if (!stim.kind && kind)                    stim.kind = kind;
    return stim;
  }
  // Audit 2026-05-03 — Sloan renderer dispatcher with priority chain.
  //
  // Priority :
  //   1. window.SLOAN_REF_RENDERER (V2 reference factory) — publication-grade
  //      AIOLSci-SloanLike outlines from clean-room font, tagged
  //      'sloanlike_font_outline_v1'.
  //   2. window.AIOLSciSloanFontRenderer.renderSloanSingleLegacy (V1 wrapper) —
  //      legacy compatibility path for the same font.
  //   3. Geometric vectorial sloanLetters.js (analytical reconstruction,
  //      tagged 'sloan_like_vector_v1' — pilot-grade only).
  function _useSloanRefV2() {
    return (typeof window !== 'undefined'
      && window.SLOAN_REF_RENDERER
      && typeof window.SLOAN_REF_RENDERER.renderSloanLetter === 'function'
      && typeof window.SLOAN_REF_RENDERER.renderETDRSRow === 'function');
  }
  function _useSloanFont() {
    return (typeof window !== 'undefined'
      && window.AIOLSCI_SLOAN_RENDERER === 'font'
      && window.AIOLSCI_SLOAN_FONT
      && window.AIOLSciSloanFontRenderer
      && typeof window.AIOLSciSloanFontRenderer.renderSloanSingleLegacy === 'function');
  }
  switch (kind) {
    case 'letters':
      // EHONC = E + 4 Sloan letters (HONC). The font path (if active) only
      // covers Sloan letters strictly — for EHONC we keep the geometric
      // path because the AIOLSci-SloanLike font set does NOT include 'E'.
      if (typeof renderSloanRow === 'function'
          && typeof renderEHONCSloanish === 'function') {
        return _enrich(renderEHONCSloanish(dxRetMm, fEyeMm, logmar, opts));
      }
      return _enrich(renderOptotypeStrip('E H O N C', dxRetMm, fEyeMm, logmar));
    case 'sloan':
      // Audit 2026-05-03 — V2 reference renderer first (publication-grade).
      if (_useSloanRefV2()) {
        return _enrich(window.SLOAN_REF_RENDERER.renderSloanLetter(
          normalizedSloanLetter(opts.letter),
          dxRetMm, fEyeMm, logmar,
          { supersample: 4, paddingLetterWidth: 0.5 }
        ));
      }
      // V1 font wrapper (legacy front for same font, still publication-grade).
      if (_useSloanFont()) {
        return _enrich(window.AIOLSciSloanFontRenderer.renderSloanSingleLegacy(
          window.AIOLSCI_SLOAN_FONT,
          normalizedSloanLetter(opts.letter),
          dxRetMm, fEyeMm, logmar,
          { supersample: 4, paddingLetterWidth: 0.5 }
        ));
      }
      // Fallback : analytical Sloan-like (pilot-grade only)
      if (typeof renderSloanLetter === 'function') {
        var fallback = renderSloanLetter(
          normalizedSloanLetter(opts.letter), dxRetMm, fEyeMm, logmar);
        if (fallback) fallback.optotypeGeometryVersion = 'sloan_like_vector_v1';
        return _enrich(fallback);
      }
      return _enrich(renderSingleLetter(normalizedSloanLetter(opts.letter), dxRetMm, fEyeMm, logmar));
    case 'etdrs':
      // Audit 2026-05-03 — V2 reference renderer first.
      if (_useSloanRefV2()) {
        var rowIdxV2 = Number.isFinite(opts.rowIndex) ? opts.rowIndex : 0;
        var rowInputV2 = (Array.isArray(opts.letters) && opts.letters.length)
          ? opts.letters.map(normalizedSloanLetter)
          : rowIdxV2;
        return _enrich(window.SLOAN_REF_RENDERER.renderETDRSRow(
          rowInputV2, dxRetMm, fEyeMm, logmar,
          { supersample: 4, paddingLetterWidth: 0.5, gapLetterWidth: 1.0,
            rowIndex: rowIdxV2 }
        ));
      }
      // V1 font wrapper
      if (_useSloanFont()) {
        var etdrsRows = [
          ['D','K','H','N','O'],
          ['H','S','R','C','V'],
          ['Z','N','O','K','D'],
          ['R','K','D','C','S'],
          ['V','O','H','S','Z']
        ];
        var rowIdx = Number.isFinite(opts.rowIndex) ? opts.rowIndex : 0;
        rowIdx = ((Math.round(rowIdx) % etdrsRows.length) + etdrsRows.length) % etdrsRows.length;
        var rowLetters = (Array.isArray(opts.letters) && opts.letters.length)
          ? opts.letters.map(normalizedSloanLetter)
          : etdrsRows[rowIdx];
        return _enrich(window.AIOLSciSloanFontRenderer.renderETDRSRowLegacy(
          window.AIOLSCI_SLOAN_FONT,
          rowLetters,
          dxRetMm, fEyeMm, logmar,
          { supersample: 4, paddingLetterWidth: 0.5, gapLetterWidth: 1.0 }
        ));
      }
      // Fallback : analytical ETDRS row (pilot-grade only)
      if (typeof renderSloanRow === 'function') {
        var fallbackRow = renderSloanETDRSRow(dxRetMm, fEyeMm, logmar, opts);
        if (fallbackRow) fallbackRow.optotypeGeometryVersion = 'sloan_like_vector_v1';
        return _enrich(fallbackRow);
      }
      return _enrich(renderETDRSRow(dxRetMm, fEyeMm, logmar, opts));
    case 'tumblingE':
      return _enrich(renderTumblingE(opts.orientation || 'right', dxRetMm, fEyeMm, logmar));
    // Audit P3.2 — three Landolt entry points :
    case 'landoltC':                  // legacy alias
    case 'landoltC_4afc_custom':
      return _enrich(renderLandoltC4afcCustom(opts.orientation || 'right', dxRetMm, fEyeMm, logmar));
    case 'landoltC_8afc_iso':
      return _enrich(renderLandoltC8afcIso(opts.orientation || 'right', dxRetMm, fEyeMm, logmar));
    case 'grating':
      return _enrich(renderGrating(opts.gratingOrientation || 'vertical', dxRetMm, fEyeMm, logmar));
    case 'night':
      return _enrich(renderNightPointScene(dxRetMm, fEyeMm));

    case 'nightDriving':
      return _enrich(renderNightDrivingScene(dxRetMm, fEyeMm, opts));

    case 'reading':
      return _enrich(renderReadingPanel(dxRetMm, fEyeMm, logmar, opts));

    case 'nearReading':
      return _enrich(renderNearReadingChart(dxRetMm, fEyeMm,
        Number.isFinite(opts.distanceCm) ? opts.distanceCm : 40, opts));

    case 'intermediateScreen':
      return _enrich(renderIntermediateScreen(dxRetMm, fEyeMm,
        Number.isFinite(opts.distanceCm) ? opts.distanceCm : 65, opts));

    default:
      return null;
  }
}

/**
 * Returns true if the stimulus is a dark-field scene with bright sources
 * (halos, starburst, driving). Drives tone mapping, padding bg, and
 * metric-mode selection.
 */
function isNightLikeStimulus(kind) {
  return kind === 'night' || kind === 'nightDriving';
}

/**
 * Returns true if the stimulus behaves as a letter/optotype (light bg,
 * dark strokes) — used to choose the metrics mode when the caller has
 * only the stimulus kind. The reading panel is classified here because
 * it is dark ink on white paper.
 */
function isLetterLikeStimulus(kind) {
  return kind === 'letters'
      || kind === 'sloan'
      || kind === 'etdrs'
      || kind === 'tumblingE'
      || kind === 'landoltC'
      || kind === 'grating'
      || kind === 'reading'
      || kind === 'nearReading'
      || kind === 'intermediateScreen';
}

/**
 * Convolve a stimulus with a PSF through the FFT pipeline.
 *
 * For physical (unsigned) PSFs the crop is energy-normalised (see
 * cropPsfKernelForConvolution) and the image is padded with the inferred
 * background (white paper for letters / black field for night) so that
 * the effective "paper" extends beyond the canvas — this prevents bleed
 * near the edges and around wide PSF halos.
 *
 * For signed visual / neural PSFs (kernels with negative lobes) the legacy
 * zero-padded convolution is preserved: physical luminance interpretation
 * no longer applies, so the background trick would be misleading.
 */
function convolvePreviewStimulus(stimulus, psf, m, kernelHalfSize, mode) {
  var kernel = cropPsfKernelForConvolution(psf, m, kernelHalfSize || 96);
  var bg = inferStimulusBackgroundValue(stimulus, mode);

  var blurred;

  if (kernel.signedKernel) {
    // Signed visual/neural PSF (band-pass kernel with negative lobes):
    // use the LINEAR (unclamped) convolution path with the same background
    // extension as physical PSFs. The negative lobes carry real contrast
    // information — clipping them to [0,1] before the IQ metrics would
    // destroy band-pass behaviour. Display-side clipping still happens
    // at the 8-bit conversion step.
    // Physical luminance interpretation remains not meaningful in this mode.
    blurred = fftConvolveSameWithBackgroundLinear(
      stimulus.data, stimulus.w, stimulus.h,
      kernel.data, kernel.size, kernel.size,
      bg
    );
  } else {
    blurred = fftConvolveSameWithBackground(
      stimulus.data, stimulus.w, stimulus.h,
      kernel.data, kernel.size, kernel.size,
      bg
    );
  }

  return {
    data: blurred,
    w: stimulus.w,
    h: stimulus.h,
    kernelEnergy: kernel.energyBeforeNorm,
    signedKernel: !!kernel.signedKernel,
    orientationMode: kernel.orientationMode || (typeof previewOrientationMode === 'function' ? previewOrientationMode() : 'perceived_scene_rotate_psf_180'),
    // F-P1.2 (Opus follow-up S1.1 layer B, 2026-05-06) — propagate the
    // PSF coverage diagnostics attached by psfFromWavefront so roi.js
    // can stamp BLOCKED_PARTIAL_COVERAGE on cells whose PSF was
    // computed on a NaN-corrupted sub-aperture. Without this, the
    // _nanRatio attached on the PSF buffer is lost when the buffer is
    // reused for the next vergence and roi.js sees only the convolved
    // image, not the upstream PSF.
    _psfNanRatio: (psf && Number.isFinite(psf._nanRatio)) ? psf._nanRatio : 0,
    _psfNNaN:     (psf && Number.isFinite(psf._nNaN))     ? psf._nNaN     : 0,
    _psfNMask:    (psf && Number.isFinite(psf._nMask))    ? psf._nMask    : 0
  };
}

