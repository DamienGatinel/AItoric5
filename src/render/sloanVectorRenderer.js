/*
 * AIOLsci Sloan vector optotype renderer
 * Version: sloan-vector-5x5-v1
 *
 * Provided by external auditor 2026-05-02. Analytical 5×5 Sloan-compatible
 * reconstruction. For publication-grade "true Sloan", use the font-based
 * renderer (sloanFontRenderer.js) loaded against a licensed/certified
 * Sloan outline file.
 *
 * Important:
 * - This renderer does NOT use a system font.
 * - Coordinates are normalized on a 5×5 optotype grid.
 * - Stroke width is one unit = 1/5 of letter height.
 * - For publication-grade "true Sloan", replace/validate these contours
 *   against licensed/certified Sloan outlines.
 */

(function (global) {
  'use strict';

  const SLOAN_LETTERS = Object.freeze(['C', 'D', 'H', 'K', 'N', 'O', 'R', 'S', 'V', 'Z']);

  const SLOAN_RENDERER_VERSION = 'sloan-vector-5x5-v2-filled';

  function isSloanLetter(ch) {
    return SLOAN_LETTERS.indexOf(String(ch).toUpperCase()) >= 0;
  }

  function assertSloanLetter(ch) {
    const L = String(ch || '').toUpperCase();
    if (!isSloanLetter(L)) {
      throw new Error('Invalid Sloan letter: ' + ch + '. Expected one of ' + SLOAN_LETTERS.join(''));
    }
    return L;
  }

  function getCanvas(width, height) {
    if (typeof document !== 'undefined' && document.createElement) {
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.ceil(width));
      c.height = Math.max(1, Math.ceil(height));
      return c;
    }
    if (typeof OffscreenCanvas !== 'undefined') {
      return new OffscreenCanvas(Math.max(1, Math.ceil(width)), Math.max(1, Math.ceil(height)));
    }
    throw new Error('No Canvas implementation available.');
  }

  function withStrokeStyle(ctx, fn) {
    ctx.save();
    ctx.lineWidth = 1.0;
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    ctx.strokeStyle = '#000';
    ctx.fillStyle = '#000';
    fn();
    ctx.restore();
  }

  function strokePolyline(ctx, pts, lineJoin) {
    ctx.save();
    ctx.lineWidth = 1.0;
    ctx.lineCap = 'butt';
    ctx.lineJoin = lineJoin || 'miter';
    ctx.strokeStyle = '#000';

    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(pts[i][0], pts[i][1]);
    }
    ctx.stroke();

    ctx.restore();
  }

  /*
   * Audit v2 (2026-05-02 evening) — fillThickLine.
   *
   * Replaces strokePolyline for letter constructions to avoid
   * antialiasing mismatches between stroked (H, K, N, V, Z) and
   * filled (C, D, O, R, S) letters. With all letters drawn from
   * filled paths, joints are crisp and consistent.
   *
   * Draws a filled rectangle of the given thickness along the segment
   * (x1, y1) → (x2, y2). The rectangle is rendered as a quadrilateral
   * with corners offset perpendicular to the segment direction by
   * thickness / 2.
   */
  function fillThickLine(ctx, x1, y1, x2, y2, thickness, extend) {
    extend = extend || 0;     // extend each end by `extend` units along the segment
    const dx = x2 - x1, dy = y2 - y1;
    const L = Math.hypot(dx, dy);
    if (L < 1e-9) return;
    const ux = dx / L, uy = dy / L;       // unit along
    const nx = -uy, ny = ux;              // unit perpendicular
    const t = thickness / 2;
    // Optionally extend endpoints slightly to ensure overlap at joints.
    const ax = x1 - ux * extend, ay = y1 - uy * extend;
    const bx = x2 + ux * extend, by = y2 + uy * extend;
    ctx.beginPath();
    ctx.moveTo(ax - nx * t, ay - ny * t);
    ctx.lineTo(bx - nx * t, by - ny * t);
    ctx.lineTo(bx + nx * t, by + ny * t);
    ctx.lineTo(ax + nx * t, ay + ny * t);
    ctx.closePath();
    ctx.fill();
  }

  function fillEvenOdd(ctx, drawPath) {
    ctx.beginPath();
    drawPath(ctx);
    if (typeof ctx.fill === 'function') {
      try {
        ctx.fill('evenodd');
      } catch (e) {
        ctx.fill();
      }
    } else {
      ctx.fill();
    }
  }

  function drawRing(ctx, gapRight) {
    /*
     * Outer circle diameter = 5 units.
     * Inner circle diameter = 3 units.
     * Stroke thickness = 1 unit.
     *
     * For C, remove a 1-unit-high right aperture.
     */
    ctx.save();
    ctx.fillStyle = '#000';

    fillEvenOdd(ctx, function (p) {
      p.arc(2.5, 2.5, 2.5, 0, Math.PI * 2, false);
      p.arc(2.5, 2.5, 1.5, 0, Math.PI * 2, true);
    });

    if (gapRight) {
      ctx.clearRect(2.45, 2.0, 2.65, 1.0);
    }

    ctx.restore();
  }

  function drawD(ctx) {
    ctx.save();
    ctx.fillStyle = '#000';

    fillEvenOdd(ctx, function (p) {
      // Outer contour
      p.moveTo(0, 0);
      p.lineTo(2.55, 0);
      p.bezierCurveTo(4.25, 0, 5, 1.15, 5, 2.5);
      p.bezierCurveTo(5, 3.85, 4.25, 5, 2.55, 5);
      p.lineTo(0, 5);
      p.closePath();

      // Inner counter
      p.moveTo(1, 1);
      p.lineTo(2.45, 1);
      p.bezierCurveTo(3.45, 1, 4, 1.75, 4, 2.5);
      p.bezierCurveTo(4, 3.25, 3.45, 4, 2.45, 4);
      p.lineTo(1, 4);
      p.closePath();
    });

    ctx.restore();
  }

  function drawR(ctx) {
    ctx.save();
    ctx.fillStyle = '#000';

    fillEvenOdd(ctx, function (p) {
      // Outer combined stem + bowl + leg
      p.moveTo(0, 0);
      p.lineTo(2.75, 0);
      p.bezierCurveTo(4.25, 0, 5, 0.75, 5, 1.85);
      p.bezierCurveTo(5, 2.75, 4.45, 3.25, 3.45, 3.35);
      p.lineTo(5, 5);
      p.lineTo(3.65, 5);
      p.lineTo(1, 3.2);
      p.lineTo(1, 5);
      p.lineTo(0, 5);
      p.closePath();

      // Inner bowl counter
      p.moveTo(1, 1);
      p.lineTo(2.65, 1);
      p.bezierCurveTo(3.55, 1, 4, 1.35, 4, 1.9);
      p.bezierCurveTo(4, 2.45, 3.55, 2.8, 2.65, 2.8);
      p.lineTo(1, 2.8);
      p.closePath();
    });

    ctx.restore();
  }

  function drawS(ctx) {
    /*
     * Geometric 5×5 Sloan-like S.
     * For publication-grade AIOLSci-SloanLike, replace this outline by a certified
     * Sloan contour and keep the same 0..5 coordinate normalization.
     */
    ctx.save();
    ctx.lineWidth = 1.0;
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#000';

    ctx.beginPath();
    ctx.moveTo(4.45, 0.75);
    ctx.bezierCurveTo(3.65, 0.20, 1.20, 0.20, 0.75, 1.35);
    ctx.bezierCurveTo(0.35, 2.35, 1.45, 2.55, 2.55, 2.55);
    ctx.bezierCurveTo(3.95, 2.55, 4.55, 3.05, 4.25, 3.95);
    ctx.bezierCurveTo(3.85, 5.05, 1.35, 5.00, 0.55, 4.25);
    ctx.stroke();

    ctx.restore();
  }

  function drawSloanGlyph5x5(ctx, letter) {
    const L = assertSloanLetter(letter);

    ctx.save();
    ctx.fillStyle = '#000';
    ctx.strokeStyle = '#000';

    switch (L) {
      case 'C':
        drawRing(ctx, true);
        break;

      case 'O':
        drawRing(ctx, false);
        break;

      case 'D':
        drawD(ctx);
        break;

      case 'H':
        // 3 fillRects : 2 verticals (1u wide) + middle bar (1u tall).
        // Middle bar overlaps the verticals at x=[0,1] and x=[4,5] for
        // crisp joins.
        ctx.fillRect(0, 0, 1, 5);          // left vertical
        ctx.fillRect(4, 0, 1, 5);          // right vertical
        ctx.fillRect(0, 2, 5, 1);          // middle bar (full width, overlaps verts)
        break;

      case 'K':
        // Vertical bar + 2 diagonals as thick lines starting at the
        // bar's right edge (x=1) and meeting at midpoint (1, 2.5).
        // `extend=0.4` makes the diagonals slightly overshoot the bar
        // so the join is crisp without anti-aliased seams.
        ctx.fillRect(0, 0, 1, 5);
        fillThickLine(ctx, 1, 2.5, 5, 0,   1, 0.0);  // upper diag → top-right
        fillThickLine(ctx, 1, 2.5, 5, 5,   1, 0.0);  // lower diag → bottom-right
        break;

      case 'N':
        // 2 verticals as fillRects + diagonal as filled thick line.
        // Diagonal goes from inner-top of left vert (1, 0) to
        // inner-bottom of right vert (4, 5). With extend=0.0 it joins
        // exactly at the vertical edges.
        ctx.fillRect(0, 0, 1, 5);
        ctx.fillRect(4, 0, 1, 5);
        fillThickLine(ctx, 0.5, 0, 4.5, 5, 1, 0.0);
        break;

      case 'R':
        drawR(ctx);
        break;

      case 'S':
        drawS(ctx);
        break;

      case 'V':
        // 2 thick diagonals meeting at (2.5, 5). Slight extend at the
        // top to ensure clean cap, slight extend at the bottom for
        // perfect apex join.
        fillThickLine(ctx, 0.5, 0, 2.5, 5, 1, 0.05);
        fillThickLine(ctx, 4.5, 0, 2.5, 5, 1, 0.05);
        break;

      case 'Z':
        // 3 fillRects : top horizontal, bottom horizontal, plus the
        // diagonal as a thick line. Diagonal endpoints at the inner
        // corners of the horizontals so joins are clean.
        ctx.fillRect(0, 0, 5, 1);
        ctx.fillRect(0, 4, 5, 1);
        fillThickLine(ctx, 4.5, 1, 0.5, 4, 1, 0.0);
        break;

      default:
        throw new Error('Unsupported Sloan letter: ' + L);
    }

    ctx.restore();
  }

  function drawGrid5x5(ctx) {
    ctx.save();
    ctx.lineWidth = 0.025;
    ctx.strokeStyle = 'rgba(255,0,0,0.35)';
    for (let i = 0; i <= 5; i++) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i, 5);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(0, i);
      ctx.lineTo(5, i);
      ctx.stroke();
    }
    ctx.restore();
  }

  function renderSloanLetter(letter, letterPx, opts) {
    opts = opts || {};

    const L = assertSloanLetter(letter);
    const oversample = Math.max(1, opts.oversample || 4);
    const padUnits = Number.isFinite(opts.padUnits) ? opts.padUnits : 0;
    const debugGrid = !!opts.debugGrid;

    if (!Number.isFinite(letterPx) || letterPx <= 0) {
      throw new Error('Invalid letterPx: ' + letterPx);
    }

    const scale = letterPx / 5;
    const W = Math.ceil((5 + 2 * padUnits) * scale * oversample);
    const H = W;

    const hi = getCanvas(W, H);
    const hctx = hi.getContext('2d');

    hctx.save();
    hctx.fillStyle = opts.background || '#fff';
    hctx.fillRect(0, 0, W, H);

    hctx.scale(scale * oversample, scale * oversample);
    hctx.translate(padUnits, padUnits);

    if (debugGrid) drawGrid5x5(hctx);
    drawSloanGlyph5x5(hctx, L);

    hctx.restore();

    if (oversample === 1) {
      return {
        canvas: hi,
        letter: L,
        letterPx: letterPx,
        actualLetterPx: letterPx,
        renderingVersion: SLOAN_RENDERER_VERSION,
        optotypeGeometryVersion: SLOAN_RENDERER_VERSION,
        stimulusKind: 'sloan',
        nChoices: 10,
        candidateSet: SLOAN_LETTERS.slice()
      };
    }

    const loW = Math.ceil((5 + 2 * padUnits) * scale);
    const lo = getCanvas(loW, loW);
    const lctx = lo.getContext('2d');

    lctx.save();
    lctx.imageSmoothingEnabled = true;
    lctx.imageSmoothingQuality = 'high';
    lctx.fillStyle = opts.background || '#fff';
    lctx.fillRect(0, 0, lo.width, lo.height);
    lctx.drawImage(hi, 0, 0, lo.width, lo.height);
    lctx.restore();

    return {
      canvas: lo,
      letter: L,
      letterPx: letterPx,
      actualLetterPx: letterPx,
      renderingVersion: SLOAN_RENDERER_VERSION,
      optotypeGeometryVersion: SLOAN_RENDERER_VERSION,
      stimulusKind: 'sloan',
      nChoices: 10,
      nDisplayed: 1,
      kLine: null,
      candidateSet: SLOAN_LETTERS.slice()
    };
  }

  function renderSloanRow(textOrArray, letterPx, opts) {
    opts = opts || {};

    const letters = Array.isArray(textOrArray)
      ? textOrArray.map(x => assertSloanLetter(x))
      : String(textOrArray || '').replace(/\s+/g, '').split('').map(x => assertSloanLetter(x));

    if (!letters.length) throw new Error('Empty Sloan row.');

    const oversample = Math.max(1, opts.oversample || 4);
    const gapLetterUnits = Number.isFinite(opts.gapLetterUnits) ? opts.gapLetterUnits : 1.0;
    const padUnits = Number.isFinite(opts.padUnits) ? opts.padUnits : 0;

    const scale = letterPx / 5;
    const rowUnitsW = letters.length * 5 + (letters.length - 1) * (5 * gapLetterUnits) + 2 * padUnits;
    const rowUnitsH = 5 + 2 * padUnits;

    const W = Math.ceil(rowUnitsW * scale * oversample);
    const H = Math.ceil(rowUnitsH * scale * oversample);

    const hi = getCanvas(W, H);
    const hctx = hi.getContext('2d');

    hctx.save();
    hctx.fillStyle = opts.background || '#fff';
    hctx.fillRect(0, 0, W, H);

    hctx.scale(scale * oversample, scale * oversample);
    hctx.translate(padUnits, padUnits);

    const slotRegions = [];
    let x = 0;

    for (let i = 0; i < letters.length; i++) {
      hctx.save();
      hctx.translate(x, 0);
      if (opts.debugGrid) drawGrid5x5(hctx);
      drawSloanGlyph5x5(hctx, letters[i]);
      hctx.restore();

      slotRegions.push({
        slotIndex: i,
        letter: letters[i],
        x0Units: x,
        y0Units: 0,
        x1Units: x + 5,
        y1Units: 5
      });

      x += 5 + 5 * gapLetterUnits;
    }

    hctx.restore();

    if (oversample === 1) {
      return {
        canvas: hi,
        letters: letters.slice(),
        rowText: letters.join(''),
        letterPx: letterPx,
        actualLetterPx: letterPx,
        slotRegions: slotRegions,
        renderingVersion: SLOAN_RENDERER_VERSION,
        optotypeGeometryVersion: SLOAN_RENDERER_VERSION,
        stimulusKind: opts.stimulusKind || 'etdrs',
        nChoices: 10,
        nDisplayed: letters.length,
        kLine: Number.isFinite(opts.kLine) ? opts.kLine : Math.ceil(letters.length * 0.6),
        candidateSet: SLOAN_LETTERS.slice()
      };
    }

    const lo = getCanvas(Math.ceil(rowUnitsW * scale), Math.ceil(rowUnitsH * scale));
    const lctx = lo.getContext('2d');

    lctx.save();
    lctx.imageSmoothingEnabled = true;
    lctx.imageSmoothingQuality = 'high';
    lctx.fillStyle = opts.background || '#fff';
    lctx.fillRect(0, 0, lo.width, lo.height);
    lctx.drawImage(hi, 0, 0, lo.width, lo.height);
    lctx.restore();

    const pxSlotRegions = slotRegions.map(r => ({
      slotIndex: r.slotIndex,
      letter: r.letter,
      x0: Math.round((padUnits + r.x0Units) * scale),
      y0: Math.round((padUnits + r.y0Units) * scale),
      x1: Math.round((padUnits + r.x1Units) * scale) - 1,
      y1: Math.round((padUnits + r.y1Units) * scale) - 1,
      x0Units: r.x0Units,
      y0Units: r.y0Units,
      x1Units: r.x1Units,
      y1Units: r.y1Units
    }));

    return {
      canvas: lo,
      letters: letters.slice(),
      rowText: letters.join(''),
      letterPx: letterPx,
      actualLetterPx: letterPx,
      slotRegions: pxSlotRegions,
      renderingVersion: SLOAN_RENDERER_VERSION,
      optotypeGeometryVersion: SLOAN_RENDERER_VERSION,
      stimulusKind: opts.stimulusKind || 'etdrs',
      nChoices: 10,
      nDisplayed: letters.length,
      kLine: Number.isFinite(opts.kLine) ? opts.kLine : Math.ceil(letters.length * 0.6),
      candidateSet: SLOAN_LETTERS.slice()
    };
  }

  function letterPxFromLogMAR(logMAR, pxPerDegree) {
    /*
     * MAR = 10^logMAR arcmin.
     * Standard optotype height = 5 × MAR.
     * letter angle in degrees = 5 × MAR / 60.
     */
    if (!Number.isFinite(logMAR)) throw new Error('Invalid logMAR: ' + logMAR);
    if (!Number.isFinite(pxPerDegree) || pxPerDegree <= 0) {
      throw new Error('Invalid pxPerDegree: ' + pxPerDegree);
    }

    const marArcMin = Math.pow(10, logMAR);
    const letterDeg = (5 * marArcMin) / 60;
    return letterDeg * pxPerDegree;
  }

  function effectiveLogMARFromLetterPx(letterPx, pxPerDegree) {
    if (!Number.isFinite(letterPx) || letterPx <= 0) throw new Error('Invalid letterPx');
    if (!Number.isFinite(pxPerDegree) || pxPerDegree <= 0) throw new Error('Invalid pxPerDegree');

    const letterDeg = letterPx / pxPerDegree;
    const marArcMin = (letterDeg * 60) / 5;
    return Math.log10(marArcMin);
  }

  function renderSloanLetterLogMAR(letter, logMAR, pxPerDegree, opts) {
    const requestedLetterPx = letterPxFromLogMAR(logMAR, pxPerDegree);
    const out = renderSloanLetter(letter, requestedLetterPx, opts);

    out.requestedLogMAR = logMAR;
    out.effectiveLogMAR = effectiveLogMARFromLetterPx(out.actualLetterPx, pxPerDegree);
    out.requestedLetterPx = requestedLetterPx;
    out.sizeQuantizationErrorPx = out.actualLetterPx - requestedLetterPx;

    return out;
  }

  function renderSloanRowLogMAR(rowText, logMAR, pxPerDegree, opts) {
    const requestedLetterPx = letterPxFromLogMAR(logMAR, pxPerDegree);
    const out = renderSloanRow(rowText, requestedLetterPx, opts);

    out.requestedLogMAR = logMAR;
    out.effectiveLogMAR = effectiveLogMARFromLetterPx(out.actualLetterPx, pxPerDegree);
    out.requestedLetterPx = requestedLetterPx;
    out.sizeQuantizationErrorPx = out.actualLetterPx - requestedLetterPx;

    return out;
  }

  global.AIOLSCI_SLOAN_VECTOR = {
    SLOAN_LETTERS,
    SLOAN_RENDERER_VERSION,
    isSloanLetter,
    drawSloanGlyph5x5,
    renderSloanLetter,
    renderSloanRow,
    renderSloanLetterLogMAR,
    renderSloanRowLogMAR,
    letterPxFromLogMAR,
    effectiveLogMARFromLetterPx
  };

})(typeof window !== 'undefined' ? window : globalThis);
