/*
 * AIOLsci Sloan font-based optotype renderer
 * Version: sloanlike_font_outline_v1
 *
 * Provided by external auditor 2026-05-02. Loads a Sloan font (TTF/OTF)
 * via opentype.js and rasterizes the actual glyph outlines into a float
 * mask, with no system font fallback.
 *
 * Requires opentype.js (must be loaded before this file).
 *
 * Usage :
 *   const font = await AIOLSciSloanFontRenderer.loadSloanFont('Sloan.ttf');
 *   const stim = AIOLSciSloanFontRenderer.renderSloanSingle(font, 'C', dxRetMm, fEyeMm, logMAR);
 */

(function (global) {
  'use strict';

  const SLOAN_LETTERS = Object.freeze(['C', 'D', 'H', 'K', 'N', 'O', 'R', 'S', 'V', 'Z']);
  const SLOAN_SET = new Set(SLOAN_LETTERS);

  const DEFAULT_RENDERING_VERSION = 'sloanlike_font_outline_v1';
  const DEFAULT_GEOMETRY_VERSION = 'sloanlike_font_outline_v1';

  function assertFiniteNumber(x, name) {
    if (!Number.isFinite(x)) {
      throw new Error(name + ' must be a finite number');
    }
  }

  function assertSloanLetter(letter) {
    letter = String(letter || '').trim().toUpperCase();
    if (!SLOAN_SET.has(letter)) {
      throw new Error('Invalid Sloan letter: ' + letter + '. Expected one of ' + SLOAN_LETTERS.join(''));
    }
    return letter;
  }

  function normalizeLetters(input) {
    if (Array.isArray(input)) {
      return input.map(assertSloanLetter);
    }

    const compact = String(input || '').replace(/\s+/g, '').toUpperCase();
    if (!compact.length) {
      throw new Error('Empty Sloan row');
    }

    return compact.split('').map(assertSloanLetter);
  }

  function logMARToLetterPx(logMAR, dxRetMm, fEyeMm) {
    assertFiniteNumber(logMAR, 'logMAR');
    assertFiniteNumber(dxRetMm, 'dxRetMm');
    assertFiniteNumber(fEyeMm, 'fEyeMm');

    if (dxRetMm <= 0) throw new Error('dxRetMm must be > 0');
    if (fEyeMm <= 0) throw new Error('fEyeMm must be > 0');

    const marArcMin = Math.pow(10, logMAR);
    const letterArcMin = 5 * marArcMin;
    const letterRad = letterArcMin * Math.PI / (180 * 60);
    const retinalMm = fEyeMm * Math.tan(letterRad);

    return retinalMm / dxRetMm;
  }

  function letterPxToLogMAR(letterPx, dxRetMm, fEyeMm) {
    assertFiniteNumber(letterPx, 'letterPx');
    assertFiniteNumber(dxRetMm, 'dxRetMm');
    assertFiniteNumber(fEyeMm, 'fEyeMm');

    if (letterPx <= 0) throw new Error('letterPx must be > 0');
    if (dxRetMm <= 0) throw new Error('dxRetMm must be > 0');
    if (fEyeMm <= 0) throw new Error('fEyeMm must be > 0');

    const retinalMm = letterPx * dxRetMm;
    const letterRad = Math.atan(retinalMm / fEyeMm);
    const letterArcMin = letterRad * 180 * 60 / Math.PI;
    const marArcMin = letterArcMin / 5;

    return Math.log10(marArcMin);
  }

  function loadSloanFont(url) {
    if (!global.opentype || typeof global.opentype.load !== 'function') {
      throw new Error('opentype.js is required before sloanFontRenderer.js');
    }

    return new Promise(function (resolve, reject) {
      global.opentype.load(url, function (err, font) {
        if (err) reject(err);
        else resolve(font);
      });
    });
  }

  function glyphBBox(glyph) {
    const bb = glyph.getBoundingBox();

    if (
      !Number.isFinite(bb.x1) ||
      !Number.isFinite(bb.y1) ||
      !Number.isFinite(bb.x2) ||
      !Number.isFinite(bb.y2)
    ) {
      throw new Error('Invalid glyph bounding box');
    }

    const w = bb.x2 - bb.x1;
    const h = bb.y2 - bb.y1;

    if (w <= 0 || h <= 0) {
      throw new Error('Empty glyph bounding box');
    }

    return {
      x1: bb.x1,
      y1: bb.y1,
      x2: bb.x2,
      y2: bb.y2,
      width: w,
      height: h,
      side: Math.max(w, h)
    };
  }

  function traceGlyphPath(ctx, glyph) {
    const commands = glyph.path.commands || [];

    ctx.beginPath();

    for (let i = 0; i < commands.length; i++) {
      const c = commands[i];

      if (c.type === 'M') {
        ctx.moveTo(c.x, c.y);
      } else if (c.type === 'L') {
        ctx.lineTo(c.x, c.y);
      } else if (c.type === 'C') {
        ctx.bezierCurveTo(c.x1, c.y1, c.x2, c.y2, c.x, c.y);
      } else if (c.type === 'Q') {
        ctx.quadraticCurveTo(c.x1, c.y1, c.x, c.y);
      } else if (c.type === 'Z') {
        ctx.closePath();
      }
    }

    ctx.fill();
  }

  function drawSloanGlyphFromFont(ctx, font, letter, x, y, sizePx, opts) {
    opts = opts || {};
    letter = assertSloanLetter(letter);

    assertFiniteNumber(x, 'x');
    assertFiniteNumber(y, 'y');
    assertFiniteNumber(sizePx, 'sizePx');

    if (sizePx <= 0) {
      throw new Error('sizePx must be > 0');
    }

    const glyph = font.charToGlyph(letter);
    if (!glyph) {
      throw new Error('Missing glyph for Sloan letter ' + letter);
    }

    const bb = glyphBBox(glyph);
    const scale = sizePx / bb.side;

    const drawW = bb.width * scale;
    const drawH = bb.height * scale;

    const dx = x + (sizePx - drawW) / 2;
    const dy = y + (sizePx - drawH) / 2;

    ctx.save();

    ctx.beginPath();
    ctx.rect(x, y, sizePx, sizePx);
    ctx.clip();

    ctx.fillStyle = opts.ink || '#000';

    ctx.translate(dx, dy + drawH);
    ctx.scale(scale, -scale);
    ctx.translate(-bb.x1, -bb.y1);

    traceGlyphPath(ctx, glyph);

    ctx.restore();

    return {
      letter: letter,
      glyphBBox: bb,
      scale: scale,
      drawWidthPx: drawW,
      drawHeightPx: drawH,
      slotX: x,
      slotY: y,
      slotSizePx: sizePx
    };
  }

  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }

  function downsampleAlphaToMask(canvasHi, outW, outH, ss) {
    const ctx = canvasHi.getContext('2d');
    const hiW = canvasHi.width;
    const hiH = canvasHi.height;

    if (hiW !== outW * ss || hiH !== outH * ss) {
      throw new Error('Invalid supersampled canvas dimensions');
    }

    const img = ctx.getImageData(0, 0, hiW, hiH).data;
    const mask = new Float32Array(outW * outH);

    for (let y = 0; y < outH; y++) {
      for (let x = 0; x < outW; x++) {
        let sum = 0;

        for (let yy = 0; yy < ss; yy++) {
          const py = y * ss + yy;
          for (let xx = 0; xx < ss; xx++) {
            const px = x * ss + xx;
            const idx = 4 * (py * hiW + px);
            sum += img[idx + 3] / 255;
          }
        }

        mask[y * outW + x] = sum / (ss * ss);
      }
    }

    return mask;
  }

  function renderSloanLetter(font, letter, dxRetMm, fEyeMm, logMAR, opts) {
    opts = opts || {};
    letter = assertSloanLetter(letter);

    const requestedLetterPx = logMARToLetterPx(logMAR, dxRetMm, fEyeMm);

    if (requestedLetterPx <= 0) {
      throw new Error('Computed non-positive Sloan letter size');
    }

    const ss = Math.max(1, Math.floor(opts.supersample || 4));
    const paddingLetterWidth = Number.isFinite(opts.paddingLetterWidth) ? opts.paddingLetterWidth : 0.5;

    const letterPx = requestedLetterPx;
    const padPx = Math.max(0, Math.ceil(paddingLetterWidth * letterPx));

    const outW = Math.max(1, Math.ceil(letterPx + 2 * padPx));
    const outH = Math.max(1, Math.ceil(letterPx + 2 * padPx));

    const hiW = outW * ss;
    const hiH = outH * ss;

    const canvasHi = makeCanvas(hiW, hiH);
    const ctxHi = canvasHi.getContext('2d');

    ctxHi.clearRect(0, 0, hiW, hiH);

    const slotXHi = padPx * ss;
    const slotYHi = padPx * ss;
    const letterPxHi = letterPx * ss;

    const drawInfo = drawSloanGlyphFromFont(
      ctxHi,
      font,
      letter,
      slotXHi,
      slotYHi,
      letterPxHi,
      { ink: opts.ink || '#000' }
    );

    const mask = downsampleAlphaToMask(canvasHi, outW, outH, ss);
    const effectiveLogMAR = letterPxToLogMAR(letterPx, dxRetMm, fEyeMm);

    return {
      kind: 'sloan',
      stimulusKind: 'sloan',
      taskType: 'letter',
      responseType: 'letter',

      target: letter,
      rowText: letter,
      slotIndex: 0,
      nDisplayed: 1,
      kLine: 1,

      candidateSet: SLOAN_LETTERS.slice(),
      nChoices: SLOAN_LETTERS.length,

      width: outW,
      height: outH,
      W: outW,
      H: outH,

      data: mask,
      mask: mask,
      image: mask,

      dxRetMm: dxRetMm,
      fEyeMm: fEyeMm,

      requestedLogMAR: logMAR,
      effectiveLogMAR: effectiveLogMAR,
      requestedLetterPx: requestedLetterPx,
      actualLetterPx: letterPx,
      sizeQuantizationErrorLogMAR: effectiveLogMAR - logMAR,

      renderingPath: 'sloanlike_font_outline',
      renderingVersion: opts.renderingVersion || DEFAULT_RENDERING_VERSION,
      optotypeGeometryVersion: opts.optotypeGeometryVersion || DEFAULT_GEOMETRY_VERSION,
      templateRenderingPath: 'sloanlike_font_outline',
      templateMatchesStimulusRenderer: true,

      supersample: ss,
      paddingPx: padPx,
      drawInfo: drawInfo
    };
  }

  function renderSloanRow(font, lettersInput, dxRetMm, fEyeMm, logMAR, opts) {
    opts = opts || {};

    const letters = normalizeLetters(lettersInput);
    const n = letters.length;

    if (n < 1) {
      throw new Error('Sloan row must contain at least one letter');
    }

    const requestedLetterPx = logMARToLetterPx(logMAR, dxRetMm, fEyeMm);
    const letterPx = requestedLetterPx;

    const ss = Math.max(1, Math.floor(opts.supersample || 4));

    const gapLetterWidth = Number.isFinite(opts.gapLetterWidth) ? opts.gapLetterWidth : 1.0;
    const paddingLetterWidth = Number.isFinite(opts.paddingLetterWidth) ? opts.paddingLetterWidth : 0.5;

    const gapPx = gapLetterWidth * letterPx;
    const padPx = Math.max(0, Math.ceil(paddingLetterWidth * letterPx));

    const rowWFloat = n * letterPx + (n - 1) * gapPx;
    const outW = Math.max(1, Math.ceil(rowWFloat + 2 * padPx));
    const outH = Math.max(1, Math.ceil(letterPx + 2 * padPx));

    const hiW = outW * ss;
    const hiH = outH * ss;

    const canvasHi = makeCanvas(hiW, hiH);
    const ctxHi = canvasHi.getContext('2d');

    ctxHi.clearRect(0, 0, hiW, hiH);

    const slots = [];
    const drawInfos = [];

    for (let i = 0; i < n; i++) {
      const x = padPx + i * (letterPx + gapPx);
      const y = padPx;

      slots.push({
        index: i,
        letter: letters[i],
        x: x,
        y: y,
        width: letterPx,
        height: letterPx
      });

      drawInfos.push(
        drawSloanGlyphFromFont(
          ctxHi,
          font,
          letters[i],
          x * ss,
          y * ss,
          letterPx * ss,
          { ink: opts.ink || '#000' }
        )
      );
    }

    const mask = downsampleAlphaToMask(canvasHi, outW, outH, ss);
    const effectiveLogMAR = letterPxToLogMAR(letterPx, dxRetMm, fEyeMm);

    const rowText = letters.join('');

    return {
      kind: opts.kind || 'etdrs',
      stimulusKind: opts.stimulusKind || opts.kind || 'etdrs',
      taskType: 'letter',
      responseType: 'letter',

      target: opts.target || rowText,
      rowText: rowText,
      letters: letters.slice(),
      slotIndex: Number.isInteger(opts.slotIndex) ? opts.slotIndex : null,

      nDisplayed: n,
      kLine: Number.isFinite(opts.kLine) ? opts.kLine : Math.ceil(n * 0.6),

      candidateSet: SLOAN_LETTERS.slice(),
      nChoices: SLOAN_LETTERS.length,

      width: outW,
      height: outH,
      W: outW,
      H: outH,

      data: mask,
      mask: mask,
      image: mask,

      dxRetMm: dxRetMm,
      fEyeMm: fEyeMm,

      requestedLogMAR: logMAR,
      effectiveLogMAR: effectiveLogMAR,
      requestedLetterPx: requestedLetterPx,
      actualLetterPx: letterPx,
      sizeQuantizationErrorLogMAR: effectiveLogMAR - logMAR,

      gapLetterWidth: gapLetterWidth,
      paddingLetterWidth: paddingLetterWidth,
      slots: slots,

      renderingPath: 'sloanlike_font_outline_row',
      renderingVersion: opts.renderingVersion || DEFAULT_RENDERING_VERSION,
      optotypeGeometryVersion: opts.optotypeGeometryVersion || DEFAULT_GEOMETRY_VERSION,
      templateRenderingPath: 'sloanlike_font_outline_row',
      templateMatchesStimulusRenderer: true,

      supersample: ss,
      paddingPx: padPx,
      drawInfos: drawInfos
    };
  }

  function renderETDRSRow(font, rowText, dxRetMm, fEyeMm, logMAR, opts) {
    opts = opts || {};
    opts.kind = 'etdrs';
    opts.stimulusKind = 'etdrs';
    return renderSloanRow(font, rowText, dxRetMm, fEyeMm, logMAR, opts);
  }

  function renderSloanSingle(font, letter, dxRetMm, fEyeMm, logMAR, opts) {
    opts = opts || {};
    opts.kind = 'sloan';
    opts.stimulusKind = 'sloan';
    return renderSloanLetter(font, letter, dxRetMm, fEyeMm, logMAR, opts);
  }

  /*
   * Audit 2026-05-02 — legacy-compatible wrappers.
   *
   * The native font renderer above returns a Float32 mask with polarity
   * 1.0 = ink, 0.0 = background, and uses key names {W, H, width, height}.
   * The downstream AIOLsci pipeline (PSF convolution, observer, IQ
   * metrics) expects a Float64 array with polarity 1.0 = bg, 0.0 = ink,
   * and key names {w, h}.
   *
   * These wrappers convert the output and add the legacy keys, so the
   * font renderer can be plugged into renderPreviewStimulus directly.
   */
  function _toLegacyFormat(stim) {
    if (!stim) return stim;
    var src = stim.data;
    var n = src.length;
    var out = new Float64Array(n);
    for (var i = 0; i < n; i++) {
      // Polarity flip : font renderer alpha (1=ink) → legacy darkness (0=ink).
      // Clamp to [0,1] to be safe.
      var v = src[i];
      if (!Number.isFinite(v)) v = 0;
      if (v < 0) v = 0;
      if (v > 1) v = 1;
      out[i] = 1.0 - v;
    }
    var w = stim.W || stim.width;
    var h = stim.H || stim.height;
    // Build a NEW object preserving all original metadata + adding the
    // legacy keys, so both old and new consumers can read it.
    var legacy = {};
    for (var k in stim) {
      if (Object.prototype.hasOwnProperty.call(stim, k)) legacy[k] = stim[k];
    }
    legacy.data = out;
    legacy.w = w;
    legacy.h = h;
    legacy.width = w;
    legacy.height = h;
    return legacy;
  }

  function renderSloanSingleLegacy(font, letter, dxRetMm, fEyeMm, logMAR, opts) {
    return _toLegacyFormat(renderSloanSingle(font, letter, dxRetMm, fEyeMm, logMAR, opts));
  }
  function renderSloanRowLegacy(font, letters, dxRetMm, fEyeMm, logMAR, opts) {
    return _toLegacyFormat(renderSloanRow(font, letters, dxRetMm, fEyeMm, logMAR, opts));
  }
  function renderETDRSRowLegacy(font, rowText, dxRetMm, fEyeMm, logMAR, opts) {
    return _toLegacyFormat(renderETDRSRow(font, rowText, dxRetMm, fEyeMm, logMAR, opts));
  }

  global.AIOLSciSloanFontRenderer = {
    SLOAN_LETTERS: SLOAN_LETTERS.slice(),

    loadSloanFont: loadSloanFont,

    logMARToLetterPx: logMARToLetterPx,
    letterPxToLogMAR: letterPxToLogMAR,

    drawSloanGlyphFromFont: drawSloanGlyphFromFont,

    renderSloanLetter: renderSloanLetter,
    renderSloanSingle: renderSloanSingle,
    renderSloanRow: renderSloanRow,
    renderETDRSRow: renderETDRSRow,

    // Legacy-compatible wrappers (Float64 + lower-case w/h + inverted polarity)
    renderSloanSingleLegacy: renderSloanSingleLegacy,
    renderSloanRowLegacy:    renderSloanRowLegacy,
    renderETDRSRowLegacy:    renderETDRSRowLegacy
  };

})(typeof window !== 'undefined' ? window : globalThis);
