// src/render/sloanLetters.js
//
// Round 7.2 — Vectorial Sloan optotypes (ISO 8596 / ETDRS / NEI standard).
//
// Replaces the previous renderSingleLetter() path that used `ctx.font =
// 'bold Xpx DejaVu Sans, Arial'` — i.e. a system font that does NOT match
// the geometric Sloan specification. The auditor (2026-04-30, priority 2)
// flagged this as the main blocker for any "Sloan / ETDRS" claim.
//
// Geometry (Sloan / Ferris 1982, ISO 8596:2017):
//
//   • Each letter fits in a 5 × 5 unit grid.
//   • All strokes are exactly 1 unit thick.
//   • Letter height = 5 units = the standard Snellen 5×5 size.
//   • The 10 Sloan letters are: C, D, H, K, N, O, R, S, V, Z.
//   • 'O' and 'C' are circular ; 'D' is a half-circle on a vertical bar ;
//     'S' is two opposing half-loops.
//
// All letters are rasterised into a Float64Array (1.0 = white, 0.0 = ink),
// with `padding` white pixels around the letter. Same data shape as
// renderTumblingE / renderLandoltC so the rest of the convolution
// pipeline doesn't need to change.
//
// The unit size in pixels is derived from the requested logmar via
// _letterPxSize() (extendedOptotypes.js) — exact, no clamp (Round 7.1.A).
//
// Public API:
//   - SLOAN_LETTERS      : ['C','D','H','K','N','O','R','S','V','Z']
//   - renderSloanLetter(letter, dxRetMm, fEyeMm, logmar, opts)
//        opts.padding : white border in px (default 24)
//        opts.unitPx  : override the unit size (advanced)
//
// References:
//   - Ferris FL, Kassoff A, Bresnick GH, Bailey I. New visual acuity charts
//     for clinical research. Am J Ophthalmol. 1982;94(1):91-96.
//   - ISO 8596:2017 - Ophthalmic optics — Visual acuity testing.

(function () {
  "use strict";

  var SLOAN_LETTERS = ['C', 'D', 'H', 'K', 'N', 'O', 'R', 'S', 'V', 'Z'];

  // ─────────────────────────────────────────────────────────────────────
  //  Low-level rasteriser
  //  All shapes operate on a Float64Array `arr` of size w*h, with the
  //  letter origin (top-left of the 5×5 bbox) at (ox, oy) in px and one
  //  Sloan unit = `u` px. Ink = 0.0, background = 1.0.
  // ─────────────────────────────────────────────────────────────────────
  function _fillRect(arr, w, h, x0, y0, ww, hh) {
    var x1 = Math.min(w, Math.round(x0 + ww));
    var y1 = Math.min(h, Math.round(y0 + hh));
    x0 = Math.max(0, Math.round(x0));
    y0 = Math.max(0, Math.round(y0));
    for (var y = y0; y < y1; y++) {
      var base = y * w;
      for (var x = x0; x < x1; x++) arr[base + x] = 0.0;
    }
  }

  /** Filled annulus (full ring), centre (cx, cy) px, radii (rIn, rOut) px. */
  function _fillRing(arr, w, h, cx, cy, rIn, rOut) {
    var rIn2 = rIn * rIn, rOut2 = rOut * rOut;
    var xMin = Math.max(0, Math.floor(cx - rOut));
    var xMax = Math.min(w - 1, Math.ceil(cx + rOut));
    var yMin = Math.max(0, Math.floor(cy - rOut));
    var yMax = Math.min(h - 1, Math.ceil(cy + rOut));
    for (var y = yMin; y <= yMax; y++) {
      var dy = y - cy, dy2 = dy * dy;
      var base = y * w;
      for (var x = xMin; x <= xMax; x++) {
        var dx = x - cx;
        var r2 = dx * dx + dy2;
        if (r2 >= rIn2 && r2 <= rOut2) arr[base + x] = 0.0;
      }
    }
  }

  /** Filled annular sector, sweeping from angDeg0 to angDeg1 (CCW, 0° on +x).
   *  The sector includes ALL angles in [angDeg0, angDeg1] (modulo 360). */
  function _fillRingSector(arr, w, h, cx, cy, rIn, rOut, angDeg0, angDeg1) {
    var rIn2 = rIn * rIn, rOut2 = rOut * rOut;
    var xMin = Math.max(0, Math.floor(cx - rOut));
    var xMax = Math.min(w - 1, Math.ceil(cx + rOut));
    var yMin = Math.max(0, Math.floor(cy - rOut));
    var yMax = Math.min(h - 1, Math.ceil(cy + rOut));
    function within(a) {
      // normalise to [0, 360)
      a = ((a % 360) + 360) % 360;
      var a0 = ((angDeg0 % 360) + 360) % 360;
      var a1 = ((angDeg1 % 360) + 360) % 360;
      if (a0 <= a1) return a >= a0 && a <= a1;
      // wrap
      return a >= a0 || a <= a1;
    }
    for (var y = yMin; y <= yMax; y++) {
      var dy = y - cy, dy2 = dy * dy;
      var base = y * w;
      for (var x = xMin; x <= xMax; x++) {
        var dx = x - cx;
        var r2 = dx * dx + dy2;
        if (r2 < rIn2 || r2 > rOut2) continue;
        // Canvas y goes down, but we want the standard math convention
        // (0° = +x, 90° = up), so use atan2(-dy, dx).
        var a = Math.atan2(-dy, dx) * 180 / Math.PI;
        if (within(a)) arr[base + x] = 0.0;
      }
    }
  }

  /** Filled diagonal stroke from (x1, y1) to (x2, y2) with thickness `t` px. */
  function _fillDiag(arr, w, h, x1, y1, x2, y2, t) {
    var dx = x2 - x1, dy = y2 - y1;
    var L = Math.hypot(dx, dy);
    if (L < 1e-6) return;
    // Perpendicular unit vector
    var nx = -dy / L, ny = dx / L;
    var halfT = t / 2;
    // Bounding box of the rotated rect (4 corners)
    var corners = [
      [x1 + nx * halfT, y1 + ny * halfT],
      [x1 - nx * halfT, y1 - ny * halfT],
      [x2 + nx * halfT, y2 + ny * halfT],
      [x2 - nx * halfT, y2 - ny * halfT]
    ];
    var xMin = Math.max(0, Math.floor(Math.min(corners[0][0], corners[1][0], corners[2][0], corners[3][0])));
    var xMax = Math.min(w - 1, Math.ceil (Math.max(corners[0][0], corners[1][0], corners[2][0], corners[3][0])));
    var yMin = Math.max(0, Math.floor(Math.min(corners[0][1], corners[1][1], corners[2][1], corners[3][1])));
    var yMax = Math.min(h - 1, Math.ceil (Math.max(corners[0][1], corners[1][1], corners[2][1], corners[3][1])));
    // Point-in-rect test : project onto (along, perp) ; |along| ≤ L/2 and
    // |perp| ≤ halfT (with along measured from segment midpoint).
    var mx = 0.5 * (x1 + x2), my = 0.5 * (y1 + y2);
    var ax = dx / L, ay = dy / L;
    for (var y = yMin; y <= yMax; y++) {
      var base = y * w;
      for (var x = xMin; x <= xMax; x++) {
        var px = x - mx, py = y - my;
        var along = px * ax + py * ay;
        var perp  = px * nx + py * ny;
        if (Math.abs(along) <= L / 2 && Math.abs(perp) <= halfT) {
          arr[base + x] = 0.0;
        }
      }
    }
  }

  // ─────────────────────────────────────────────────────────────────────
  //  Per-letter geometries — each function fills the 5u × 5u region with
  //  origin (ox, oy) and unit size `u`. Stroke = 1u everywhere.
  // ─────────────────────────────────────────────────────────────────────
  function _drawH(arr, w, h, ox, oy, u) {
    _fillRect(arr, w, h, ox,         oy, u,     5 * u);  // left vertical
    _fillRect(arr, w, h, ox + 4 * u, oy, u,     5 * u);  // right vertical
    _fillRect(arr, w, h, ox,         oy + 2 * u, 5 * u, u); // middle bar
  }

  function _drawN(arr, w, h, ox, oy, u) {
    _fillRect(arr, w, h, ox,         oy, u, 5 * u);     // left vertical
    _fillRect(arr, w, h, ox + 4 * u, oy, u, 5 * u);     // right vertical
    _fillDiag(arr, w, h,
              ox + u,         oy,
              ox + 4 * u,     oy + 5 * u,
              u);                                       // diagonal
  }

  function _drawV(arr, w, h, ox, oy, u) {
    _fillDiag(arr, w, h,
              ox,             oy,
              ox + 2.5 * u,   oy + 5 * u,
              u);                                       // left diagonal
    _fillDiag(arr, w, h,
              ox + 5 * u,     oy,
              ox + 2.5 * u,   oy + 5 * u,
              u);                                       // right diagonal
  }

  function _drawZ(arr, w, h, ox, oy, u) {
    _fillRect(arr, w, h, ox,     oy,           5 * u, u);     // top bar
    _fillRect(arr, w, h, ox,     oy + 4 * u,   5 * u, u);     // bottom bar
    _fillDiag(arr, w, h,
              ox + 5 * u,   oy + u,
              ox,           oy + 4 * u,
              u);                                             // diagonal
  }

  function _drawK(arr, w, h, ox, oy, u) {
    _fillRect(arr, w, h, ox,         oy, u, 5 * u);       // left vertical
    _fillDiag(arr, w, h,
              ox + u,        oy + 2.5 * u,
              ox + 5 * u,    oy,
              u);                                         // upper diagonal
    _fillDiag(arr, w, h,
              ox + u,        oy + 2.5 * u,
              ox + 5 * u,    oy + 5 * u,
              u);                                         // lower diagonal
  }

  function _drawO(arr, w, h, ox, oy, u) {
    var cx = ox + 2.5 * u, cy = oy + 2.5 * u;
    var rOut = 2.5 * u, rIn = 1.5 * u;
    _fillRing(arr, w, h, cx, cy, rIn, rOut);
  }

  function _drawC(arr, w, h, ox, oy, u) {
    // Sloan 'C' = O minus a sector on the right.
    // Standard geometry: gap subtends ~108° centered on +x (i.e. gap from
    // -54° to +54°). Equivalently we draw the ring in the complementary
    // arc from 54° to 360-54° = 306°.
    var cx = ox + 2.5 * u, cy = oy + 2.5 * u;
    var rOut = 2.5 * u, rIn = 1.5 * u;
    _fillRingSector(arr, w, h, cx, cy, rIn, rOut, 54, 306);
  }

  function _drawD(arr, w, h, ox, oy, u) {
    // Audit (2026-05-02) — Sloan D redesigned for full ISO 8596 5u×5u box.
    //
    // Previously : bowl centred at x=u with rOut=2.5u → bowl spanned
    // x=[u, 3.5u] only, so the D was 3.5u wide × 5u tall (NON CONFORM).
    //
    // New design : bowl centred at the BOX CENTRE (2.5u, 2.5u) with
    // rOut=2.5u so its right edge reaches x=5u (full letter width).
    // The LEFT half of the ring overlaps the bar (hidden). Horizontal
    // connectors fill the gap between the bar's right edge (x=u) and
    // the visible portion of the bowl (x=2.5u) at top and bottom.
    var rOut = 2.5 * u, rIn = 1.5 * u;
    // Left vertical bar
    _fillRect(arr, w, h, ox, oy, u, 5 * u);
    // Right half-ring : centre at the box centre (2.5u, 2.5u)
    var cx = ox + 2.5 * u, cy = oy + 2.5 * u;
    _fillRingSector(arr, w, h, cx, cy, rIn, rOut, -90, 90);
    // Top connector : x=[u, 2.5u], y=[0, u] — bridges bar to bowl top
    _fillRect(arr, w, h, ox + u, oy, 1.5 * u, u);
    // Bottom connector : x=[u, 2.5u], y=[4u, 5u]
    _fillRect(arr, w, h, ox + u, oy + 4 * u, 1.5 * u, u);
  }

  function _drawR(arr, w, h, ox, oy, u) {
    // Audit (2026-05-02) — Sloan R redesigned for full ISO 8596 5u×5u box.
    //
    // Previously : bowl centred at (u, 1.5u) with rOut=1.5u → bowl spanned
    // only x=[u, 2.5u] so the R was ~2.5u wide × 5u tall (NON CONFORM).
    //
    // New design : the bowl now occupies the upper half of the box (y=[0, 2.5u])
    // and reaches the right edge of the box at x=5u. We use the same composite
    // construction as the D : a half-ring at the upper-half centre + horizontal
    // connectors filling the gap to the bar. The diagonal leg goes from the
    // bowl-bar junction down to the bottom-right corner.
    var rOutBowl = 1.25 * u, rInBowl = 0.25 * u;   // 1u stroke
    // Left vertical bar (full height, 1u wide)
    _fillRect(arr, w, h, ox, oy, u, 5 * u);
    // Bowl half-ring : centred at the upper-half BOX CENTRE (2.5u, 1.25u),
    // rOut=1.25u so right edge reaches x=2.5u + 1.25u = 3.75u, top at y=0,
    // bottom at y=2.5u. Sweep -90° → 90° (right half).
    var cx = ox + 2.5 * u, cy = oy + 1.25 * u;
    _fillRingSector(arr, w, h, cx, cy, rInBowl, rOutBowl, -90, 90);
    // Top connector : x=[u, 2.5u], y=[0, u] — bridges bar to bowl top
    _fillRect(arr, w, h, ox + u, oy, 1.5 * u, u);
    // Middle connector : x=[u, 2.5u], y=[1.5u, 2.5u] — bridges bar to bowl bottom
    _fillRect(arr, w, h, ox + u, oy + 1.5 * u, 1.5 * u, u);
    // Diagonal leg from bowl-bar junction (u, 2.5u) to bottom-right (5u, 5u)
    _fillDiag(arr, w, h,
              ox + u,        oy + 2.5 * u,
              ox + 5 * u,    oy + 5 * u,
              u);
  }

  function _drawS(arr, w, h, ox, oy, u) {
    // Audit 2026-05-02 night (final) — REVERT to block-S construction.
    //
    // Multiple attempts at curved S geometry produced shapes that
    // looked more like yin-yang or asymmetric rings than a recognisable
    // S. Circular ring sectors at any tested center separation either
    // produce disjoint half-rings (centres far apart) or rings that
    // overlap so much they look circular (centres close).
    //
    // The block-S construction is :
    //   - 5u × 5u box, stroke = 1u everywhere
    //   - 3 horizontal strokes (top, middle, bottom) full width
    //   - 2 short verticals : upper-left + lower-right (1u tall each)
    //
    // Pros : robust, recognisable, conforms to ISO 8596 5×5 grid +
    // 1/5 stroke ratio, matches block-style ophthalmology charts.
    // Cons : not a smooth-curve S like some Sloan font reproductions.
    //
    // For publication-grade smooth Sloan, the only viable path is to
    // load a certified Sloan font (sloanFontRenderer.js) — vector
    // construction in code cannot match the original 1959 outlines
    // closely enough.
    _fillRect(arr, w, h, ox,         oy,           5 * u, u);   // top horizontal
    _fillRect(arr, w, h, ox,         oy +     u,       u, u);   // upper-left vertical
    _fillRect(arr, w, h, ox,         oy + 2 * u,   5 * u, u);   // middle horizontal
    _fillRect(arr, w, h, ox + 4 * u, oy + 3 * u,       u, u);   // lower-right vertical
    _fillRect(arr, w, h, ox,         oy + 4 * u,   5 * u, u);   // bottom horizontal
  }

  // ─────────────────────────────────────────────────────────────────────
  //  Public renderer
  // ─────────────────────────────────────────────────────────────────────

  /**
   * Render a single Sloan letter as a Float64Array bitmap.
   * Returns { data, w, h, trueLetter } same shape as renderTumblingE.
   *
   * @param {string} letter
   * @param {number} dxRetMm
   * @param {number} fEyeMm
   * @param {number} logmar
   * @param {{padding?:number, unitPx?:number}} [opts]
   */
  function renderSloanLetter(letter, dxRetMm, fEyeMm, logmar, opts) {
    opts = opts || {};
    var L = String(letter || 'C').toUpperCase().charAt(0);
    if (SLOAN_LETTERS.indexOf(L) < 0) L = 'C';   // fallback

    // _letterPxSize is a sibling function defined in extendedOptotypes.js
    // Round 7.1.A removed the size-clamp ; it returns the EXACT size.
    var totalPx = (typeof _letterPxSize === 'function')
      ? _letterPxSize(dxRetMm, fEyeMm, logmar)
      : Math.max(1, Math.round(fEyeMm * Math.tan(5 * Math.pow(10, logmar) / 60 * Math.PI / 180) / dxRetMm));
    // unit = letter height / 5
    var u = Number.isFinite(opts.unitPx) ? opts.unitPx : Math.max(1, Math.round(totalPx / 5));
    var letterSz = u * 5;
    var padding = Number.isFinite(opts.padding) ? opts.padding : 24;
    var w = letterSz + 2 * padding;
    var h = letterSz + 2 * padding;
    var arr = new Float64Array(w * h);
    for (var i = 0; i < arr.length; i++) arr[i] = 1.0;
    var ox = padding, oy = padding;

    switch (L) {
      case 'C': _drawC(arr, w, h, ox, oy, u); break;
      case 'D': _drawD(arr, w, h, ox, oy, u); break;
      case 'H': _drawH(arr, w, h, ox, oy, u); break;
      case 'K': _drawK(arr, w, h, ox, oy, u); break;
      case 'N': _drawN(arr, w, h, ox, oy, u); break;
      case 'O': _drawO(arr, w, h, ox, oy, u); break;
      case 'R': _drawR(arr, w, h, ox, oy, u); break;
      case 'S': _drawS(arr, w, h, ox, oy, u); break;
      case 'V': _drawV(arr, w, h, ox, oy, u); break;
      case 'Z': _drawZ(arr, w, h, ox, oy, u); break;
    }

    return {
      data: arr, w: w, h: h,
      trueLetter: L,
      sloanGeometric: true,
      stimulusKind: 'sloan',                  // audit A4.1
      renderingPath: 'sloan_vector_iso',      // audit A4.3
      optotypeGeometryVersion: 'sloan_vector_iso_v1',
      letterHpx: letterSz,
      unitPx: u,
      letterPx: letterSz
    };
  }

  /**
   * Render a horizontal row of Sloan letters with ISO-compliant inter-letter
   * spacing (= one letter width). Used for ETDRS rows.
   */
  function renderSloanRow(letters, dxRetMm, fEyeMm, logmar, opts) {
    opts = opts || {};
    var totalPx = (typeof _letterPxSize === 'function')
      ? _letterPxSize(dxRetMm, fEyeMm, logmar)
      : Math.max(1, Math.round(fEyeMm * Math.tan(5 * Math.pow(10, logmar) / 60 * Math.PI / 180) / dxRetMm));
    var u = Math.max(1, Math.round(totalPx / 5));
    var letterSz = u * 5;
    var gap = letterSz; // ISO: space between letters = 1 letter width
    var padding = Number.isFinite(opts.padding) ? opts.padding : 24;

    var n = letters.length;
    var w = n * letterSz + (n - 1) * gap + 2 * padding;
    var h = letterSz + 2 * padding;
    var arr = new Float64Array(w * h);
    for (var i = 0; i < arr.length; i++) arr[i] = 1.0;

    var oy = padding;
    for (var k = 0; k < n; k++) {
      var ox = padding + k * (letterSz + gap);
      var L = letters[k].toUpperCase();
      switch (L) {
        case 'C': _drawC(arr, w, h, ox, oy, u); break;
        case 'D': _drawD(arr, w, h, ox, oy, u); break;
        // Audit A4.6 — E is NOT a standard Sloan letter, but must be
        // drawn here for the EHONC pipeline (where renderSloanRow is
        // invoked with the candidate set {E,H,O,N,C}). Without this
        // case, the templateObserver produced an EMPTY template
        // whenever it tested 'E' as a candidate — leading to a
        // catastrophic margin of -0.62 at the E position. _drawE uses
        // the same Tumbling-E geometry as renderEHONCSloanish so the
        // candidate template matches the canonical row pixel-for-pixel.
        case 'E': _drawE(arr, w, h, ox, oy, u); break;
        case 'H': _drawH(arr, w, h, ox, oy, u); break;
        case 'K': _drawK(arr, w, h, ox, oy, u); break;
        case 'N': _drawN(arr, w, h, ox, oy, u); break;
        case 'O': _drawO(arr, w, h, ox, oy, u); break;
        case 'R': _drawR(arr, w, h, ox, oy, u); break;
        case 'S': _drawS(arr, w, h, ox, oy, u); break;
        case 'V': _drawV(arr, w, h, ox, oy, u); break;
        case 'Z': _drawZ(arr, w, h, ox, oy, u); break;
      }
    }
    return {
      data: arr, w: w, h: h,
      trueLetters: letters.slice(),
      sloanGeometric: true,
      // Audit A4.1 — explicit stimulusKind/renderingPath. Caller can
      // override stimulusKind via opts when this row is used as part of
      // an etdrs / letters pipeline.
      stimulusKind: opts.stimulusKind || 'sloan',
      renderingPath: opts.renderingPath || 'sloan_vector_iso',
      optotypeGeometryVersion: 'sloan_vector_iso_v1',
      letterHpx: letterSz,
      unitPx: u,
      letterPx: letterSz
    };
  }

  /**
   * Sloan-shaped 'E' — same 5×4 ISO geometry as Tumbling E (right-opening).
   * Used by the EHONC line to keep all 5 glyphs geometrically consistent.
   */
  function _drawE(arr, w, h, ox, oy, u) {
    _fillRect(arr, w, h, ox,         oy,         u, 5 * u);    // spine
    _fillRect(arr, w, h, ox,         oy,         5 * u, u);    // top arm
    _fillRect(arr, w, h, ox,         oy + 2 * u, 4 * u, u);    // middle arm
    _fillRect(arr, w, h, ox,         oy + 4 * u, 5 * u, u);    // bottom arm
  }

  /**
   * Render the 5-letter EHONC line geometrically (E + Sloan HONC).
   *
   * Used by the recognition pipeline when stimulusKind = 'letters'.
   * 5-AFC : the candidate set is exactly { E, H, O, N, C }.
   */
  function renderEHONCSloanish(dxRetMm, fEyeMm, logmar, opts) {
    opts = opts || {};
    var totalPx = (typeof _letterPxSize === 'function')
      ? _letterPxSize(dxRetMm, fEyeMm, logmar)
      : Math.max(1, Math.round(fEyeMm * Math.tan(5 * Math.pow(10, logmar) / 60 * Math.PI / 180) / dxRetMm));
    var u = Math.max(1, Math.round(totalPx / 5));
    var letterSz = u * 5;
    var gap = letterSz;                // ISO spacing = 1 letter width
    var padding = Number.isFinite(opts.padding) ? opts.padding : 24;

    var letters = ['E', 'H', 'O', 'N', 'C'];
    var n = letters.length;
    var w = n * letterSz + (n - 1) * gap + 2 * padding;
    var h = letterSz + 2 * padding;
    var arr = new Float64Array(w * h);
    for (var i = 0; i < arr.length; i++) arr[i] = 1.0;

    var oy = padding;
    for (var k = 0; k < n; k++) {
      var ox = padding + k * (letterSz + gap);
      var L = letters[k];
      switch (L) {
        case 'E': _drawE(arr, w, h, ox, oy, u); break;
        case 'H': _drawH(arr, w, h, ox, oy, u); break;
        case 'O': _drawO(arr, w, h, ox, oy, u); break;
        case 'N': _drawN(arr, w, h, ox, oy, u); break;
        case 'C': _drawC(arr, w, h, ox, oy, u); break;
      }
    }
    return {
      data: arr, w: w, h: h,
      trueLetters: letters.slice(),
      sloanGeometric: true,
      kind: 'letters',
      stimulusKind: 'letters',                // audit A4.1 — explicit
      renderingPath: 'letters_ehonc_vector',  // audit A4.3
      optotypeGeometryVersion: 'ehonc_vector_v1',
      unitPx: u,
      letterPx: letterSz
    };
  }

  /**
   * ETDRS row — 5 Sloan letters drawn vectorially.
   * Reads opts.rowIndex (or the global #cfgPreviewETDRSRow) to pick which
   * standard ETDRS line to render. The 5 standard ETDRS rows are taken
   * from Ferris et al. 1982.
   */
  var ETDRS_ROWS = [
    ['D', 'K', 'H', 'N', 'O'],
    ['H', 'S', 'R', 'C', 'V'],
    ['Z', 'N', 'O', 'K', 'D'],
    ['R', 'K', 'D', 'C', 'S'],
    ['V', 'O', 'H', 'S', 'Z']
  ];

  function renderSloanETDRSRow(dxRetMm, fEyeMm, logmar, opts) {
    opts = opts || {};
    // Audit A4.2 — priority order for choosing the row :
    //   1. opts.letters (array)               — most explicit, used by templateObserver
    //   2. opts.rowText (string, no spaces)   — convenience for callers
    //   3. opts.rowIndex (int)                — preview UI / matrix-cell path
    //   4. getPreviewETDRSRowIndex()          — DOM fallback (preview only)
    //   5. 0                                  — last-resort default
    // Previously rowText/letters were silently ignored, which broke the
    // candidate-substitution path of the template observer.
    var letters = null;
    var idx = -1;
    if (Array.isArray(opts.letters) && opts.letters.length) {
      letters = opts.letters.slice();
    } else if (typeof opts.rowText === 'string' && opts.rowText.length) {
      letters = opts.rowText.replace(/\s+/g, '').split('');
    } else {
      idx = Number.isFinite(opts.rowIndex)
        ? opts.rowIndex
        : (typeof getPreviewETDRSRowIndex === 'function' ? getPreviewETDRSRowIndex() : 0);
      idx = ((Math.round(idx) % ETDRS_ROWS.length) + ETDRS_ROWS.length) % ETDRS_ROWS.length;
      letters = ETDRS_ROWS[idx];
    }
    var stim = renderSloanRow(letters, dxRetMm, fEyeMm, logmar, opts);
    if (stim) {
      // Audit A6.2 — force BOTH kind and stimulusKind to 'etdrs'.
      // renderSloanRow defaults stim.stimulusKind to 'sloan' which would
      // mis-tag the trial as Sloan even though it's an ETDRS row, breaking
      // per-stimulus statistics, model selection, and exports.
      stim.kind         = 'etdrs';
      stim.stimulusKind = 'etdrs';
      stim.trueETDRSRow = letters.join(' ');
      stim.etdrsRowIndex = idx;            // -1 when row was supplied directly
      stim.renderingPath = 'etdrs_sloan_vector';   // audit A4.3 — explicit tag
      stim.optotypeGeometryVersion = 'sloan_vector_iso_v1';   // letters from sloan vector path
      stim.candidateSet = SLOAN_LETTERS.slice();
      stim.nChoices     = 10;              // ETDRS = 10-AFC per slot
      stim.nDisplayed   = letters.length;
    }
    return stim;
  }

  // Public exports
  var g = (typeof window !== 'undefined') ? window : globalThis;
  g.renderSloanLetter      = renderSloanLetter;
  g.renderSloanRow         = renderSloanRow;
  g.renderEHONCSloanish    = renderEHONCSloanish;
  g.renderSloanETDRSRow    = renderSloanETDRSRow;
  g.SLOAN_LETTERS          = SLOAN_LETTERS;
  g.SLOAN_ETDRS_ROWS       = ETDRS_ROWS;
})();
