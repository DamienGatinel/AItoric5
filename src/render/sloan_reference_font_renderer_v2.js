/*
 * AIOLSciSloanReferenceFontRendererV2
 * Version : sloanlike_font_outline_v1
 *
 * Audit-mandated AIOLSci-SloanLike font outline renderer (2026-05-02 night).
 *
 * The previous in-house "sloan_like_vector" renderer produced glyphs
 * that were close to but not strictly conformant to the canonical
 * Sloan 1959 design. For publication-grade training data and patent
 * filing the renderer MUST use reference vector outlines.
 *
 * This module loads a Sloan font (TTF/OTF) via opentype.js and
 * rasterises the actual glyph outlines into a Float64 luminance mask
 * compatible with the AIOLSci convolution pipeline.
 *
 * API (factory pattern as specified by external audit) :
 *
 *   const font = await AIOLSciSloanReferenceFontRendererV2.loadFont(url);
 *   const ren = AIOLSciSloanReferenceFontRendererV2.createSloanRenderer(font, {
 *     optotypeGeometryVersion: 'sloanlike_font_outline_v1'
 *   });
 *
 *   const single = ren.renderSloanLetter('C', dxRetMm, fEyeMm, logMAR, opts);
 *   const row    = ren.renderETDRSRow('DKHNO', dxRetMm, fEyeMm, logMAR, opts);
 *
 * Both return a stimulus object with the AIOLSci legacy-compatible
 * shape : { data (Float64, 1=bg, 0=ink), w, h, stimulusKind, nChoices,
 * candidateSet, slotRegions, requestedLogMAR, effectiveLogMAR,
 * optotypeGeometryVersion, renderingPath,
 * templateMatchesStimulusRenderer = true, ... }.
 */

(function (global) {
  'use strict';

  const SLOAN_LETTERS = Object.freeze(['C', 'D', 'H', 'K', 'N', 'O', 'R', 'S', 'V', 'Z']);
  const SLOAN_SET = new Set(SLOAN_LETTERS);
  const DEFAULT_VERSION = 'sloanlike_font_outline_v1';

  // ETDRS standard 5-letter rows (Ferris et al. 1982).
  const ETDRS_ROWS = Object.freeze([
    Object.freeze(['D', 'K', 'H', 'N', 'O']),
    Object.freeze(['H', 'S', 'R', 'C', 'V']),
    Object.freeze(['Z', 'N', 'O', 'K', 'D']),
    Object.freeze(['R', 'K', 'D', 'C', 'S']),
    Object.freeze(['V', 'O', 'H', 'S', 'Z'])
  ]);

  function _assertFinite(x, name) {
    if (!Number.isFinite(x)) throw new Error(name + ' must be finite (got ' + x + ')');
  }
  function _assertPositive(x, name) {
    _assertFinite(x, name);
    if (x <= 0) throw new Error(name + ' must be > 0 (got ' + x + ')');
  }
  function _normalizeLetter(L) {
    L = String(L || '').trim().toUpperCase().charAt(0);
    if (!SLOAN_SET.has(L)) {
      throw new Error('Invalid Sloan letter "' + L + '" — expected one of ' + SLOAN_LETTERS.join(''));
    }
    return L;
  }
  function _normalizeRow(row) {
    if (Array.isArray(row)) return row.map(_normalizeLetter);
    var compact = String(row || '').replace(/\s+/g, '').toUpperCase();
    if (!compact.length) throw new Error('Empty Sloan row');
    return compact.split('').map(_normalizeLetter);
  }

  // logMAR → letter pixel size on the retinal grid.
  function logMARToLetterPx(logMAR, dxRetMm, fEyeMm) {
    _assertFinite(logMAR, 'logMAR');
    _assertPositive(dxRetMm, 'dxRetMm');
    _assertPositive(fEyeMm, 'fEyeMm');
    var marArcMin = Math.pow(10, logMAR);
    var letterArcMin = 5 * marArcMin;
    var letterRad = letterArcMin * Math.PI / (180 * 60);
    var retinalMm = fEyeMm * Math.tan(letterRad);
    return retinalMm / dxRetMm;
  }
  function letterPxToLogMAR(letterPx, dxRetMm, fEyeMm) {
    _assertPositive(letterPx, 'letterPx');
    _assertPositive(dxRetMm, 'dxRetMm');
    _assertPositive(fEyeMm, 'fEyeMm');
    var retinalMm = letterPx * dxRetMm;
    var letterRad = Math.atan(retinalMm / fEyeMm);
    var letterArcMin = letterRad * 180 * 60 / Math.PI;
    return Math.log10(letterArcMin / 5);
  }

  function loadFont(url) {
    if (!global.opentype || typeof global.opentype.load !== 'function') {
      return Promise.reject(new Error('opentype.js is required (load it before this module)'));
    }
    return new Promise(function (resolve, reject) {
      global.opentype.load(url, function (err, font) {
        if (err) reject(err);
        else resolve(font);
      });
    });
  }
  function parseFontFromArrayBuffer(buf) {
    if (!global.opentype || typeof global.opentype.parse !== 'function') {
      throw new Error('opentype.js is required');
    }
    return global.opentype.parse(buf);
  }

  function _glyphBBox(glyph) {
    var bb = glyph.getBoundingBox();
    if (!Number.isFinite(bb.x1) || !Number.isFinite(bb.y1)
        || !Number.isFinite(bb.x2) || !Number.isFinite(bb.y2)) {
      throw new Error('Invalid glyph bbox');
    }
    var w = bb.x2 - bb.x1, h = bb.y2 - bb.y1;
    if (w <= 0 || h <= 0) throw new Error('Empty glyph bbox');
    return { x1: bb.x1, y1: bb.y1, x2: bb.x2, y2: bb.y2,
             width: w, height: h, side: Math.max(w, h) };
  }

  function _traceGlyph(ctx, glyph) {
    var cmds = glyph.path.commands || [];
    ctx.beginPath();
    for (var i = 0; i < cmds.length; i++) {
      var c = cmds[i];
      if      (c.type === 'M') ctx.moveTo(c.x, c.y);
      else if (c.type === 'L') ctx.lineTo(c.x, c.y);
      else if (c.type === 'C') ctx.bezierCurveTo(c.x1, c.y1, c.x2, c.y2, c.x, c.y);
      else if (c.type === 'Q') ctx.quadraticCurveTo(c.x1, c.y1, c.x, c.y);
      else if (c.type === 'Z') ctx.closePath();
    }
    ctx.fill('evenodd');
  }

  function _drawGlyph(ctx, font, letter, x, y, sizePx, opts) {
    opts = opts || {};
    var glyph = font.charToGlyph(letter);
    if (!glyph) throw new Error('Missing glyph for ' + letter);
    var bb = _glyphBBox(glyph);
    var scale = sizePx / bb.side;
    var drawW = bb.width * scale;
    var drawH = bb.height * scale;
    var dx = x + (sizePx - drawW) / 2;
    var dy = y + (sizePx - drawH) / 2;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, sizePx, sizePx);
    ctx.clip();
    ctx.fillStyle = opts.ink || '#000';
    // Font coords are y-up, canvas y-down → flip after translate.
    ctx.translate(dx, dy + drawH);
    ctx.scale(scale, -scale);
    ctx.translate(-bb.x1, -bb.y1);
    _traceGlyph(ctx, glyph);
    ctx.restore();
  }

  function _makeCanvas(w, h) {
    if (typeof document !== 'undefined' && document.createElement) {
      var c = document.createElement('canvas');
      c.width = Math.max(1, Math.ceil(w));
      c.height = Math.max(1, Math.ceil(h));
      return c;
    }
    if (typeof OffscreenCanvas !== 'undefined') {
      return new OffscreenCanvas(Math.max(1, Math.ceil(w)), Math.max(1, Math.ceil(h)));
    }
    throw new Error('No canvas implementation');
  }

  /*
   * Audit-mandated polarity : luminance, blanc=1, encre=0.
   * (The AIOLSci convolution pipeline expects this convention.)
   */
  function _downsampleToLuminance(canvasHi, outW, outH, ss) {
    var ctx = canvasHi.getContext('2d');
    var imgData = ctx.getImageData(0, 0, canvasHi.width, canvasHi.height).data;
    var hiW = canvasHi.width;
    var lum = new Float64Array(outW * outH);
    var darkness = new Float64Array(outW * outH);
    for (var y = 0; y < outH; y++) {
      for (var x = 0; x < outW; x++) {
        var sum = 0;
        for (var yy = 0; yy < ss; yy++) {
          var py = y * ss + yy;
          for (var xx = 0; xx < ss; xx++) {
            var px = x * ss + xx;
            var idx = 4 * (py * hiW + px);
            sum += imgData[idx + 3] / 255;   // alpha = "ink fraction"
          }
        }
        var ink = sum / (ss * ss);
        if (ink < 0) ink = 0; if (ink > 1) ink = 1;
        var i = y * outW + x;
        lum[i] = 1 - ink;       // 1 = bg (white), 0 = ink (black)
        darkness[i] = ink;      // mirror : 0 = bg, 1 = ink
      }
    }
    return { data: lum, maskDarkness: darkness };
  }

  function _renderSingle(font, letter, dxRetMm, fEyeMm, logMAR, opts) {
    opts = opts || {};
    letter = _normalizeLetter(letter);
    var requestedLetterPx = logMARToLetterPx(logMAR, dxRetMm, fEyeMm);
    if (requestedLetterPx <= 0) throw new Error('Non-positive letter size from logMAR');
    var ss = Math.max(1, Math.floor(opts.supersample || 4));
    var paddingLW = Number.isFinite(opts.paddingLetterWidth) ? opts.paddingLetterWidth : 0.5;
    var letterPx = requestedLetterPx;
    var padPx = Math.max(0, Math.ceil(paddingLW * letterPx));
    var outW = Math.max(1, Math.ceil(letterPx + 2 * padPx));
    var outH = outW;
    var hi = _makeCanvas(outW * ss, outH * ss);
    var hctx = hi.getContext('2d');
    hctx.clearRect(0, 0, hi.width, hi.height);
    _drawGlyph(hctx, font, letter, padPx * ss, padPx * ss, letterPx * ss,
               { ink: opts.ink || '#000' });
    var rasterized = _downsampleToLuminance(hi, outW, outH, ss);
    var effectiveLogMAR = letterPxToLogMAR(letterPx, dxRetMm, fEyeMm);
    return {
      // legacy-compatible payload
      data:               rasterized.data,
      maskDarkness:       rasterized.maskDarkness,
      w:                  outW,
      h:                  outH,
      W:                  outW,
      H:                  outH,
      width:              outW,
      height:             outH,
      // protocol metadata
      stimulusKind:       'sloan',
      kind:               'sloan',
      taskType:           'letter',
      responseType:       'letter',
      target:             letter,
      trueLetter:         letter,
      rowText:            letter,
      slotIndex:          0,
      nDisplayed:         1,
      kLine:              1,
      candidateSet:       SLOAN_LETTERS.slice(),
      nChoices:           10,
      slotRegions:        [{ slotIndex: 0, letter: letter,
                              x0: padPx, y0: padPx,
                              x1: padPx + Math.round(letterPx) - 1,
                              y1: padPx + Math.round(letterPx) - 1 }],
      // sizing
      dxRetMm:            dxRetMm,
      fEyeMm:             fEyeMm,
      requestedLogMAR:    logMAR,
      effectiveLogMAR:    effectiveLogMAR,
      requestedLetterPx:  requestedLetterPx,
      actualLetterPx:     letterPx,
      // Compat aliases for templateObserver geometric-slot logic.
      letterPx:           letterPx,
      letterHpx:          letterPx,
      sloanGeometric:     true,
      sizeQuantizationErrorLogMAR: effectiveLogMAR - logMAR,
      // rendering provenance
      renderingPath:               'sloanlike_font_outline',
      renderingVersion:            opts.optotypeGeometryVersion || DEFAULT_VERSION,
      optotypeGeometryVersion:     opts.optotypeGeometryVersion || DEFAULT_VERSION,
      templateRenderingPath:       'sloanlike_font_outline',
      templateMatchesStimulusRenderer: true,
      // Audit 2026-05-02 — surface font identification for downstream
      // publication-grade eligibility checks (isRowEligibleForPublicationFit).
      fontFamily:                  opts.fontFamily   || null,
      fontDesigner:                opts.fontDesigner || null,
      supersample:                 ss,
      paddingPx:                   padPx
    };
  }

  function _renderRow(font, letters, dxRetMm, fEyeMm, logMAR, opts) {
    opts = opts || {};
    letters = _normalizeRow(letters);
    var n = letters.length;
    if (n < 1) throw new Error('Empty row');
    var requestedLetterPx = logMARToLetterPx(logMAR, dxRetMm, fEyeMm);
    var letterPx = requestedLetterPx;
    var ss = Math.max(1, Math.floor(opts.supersample || 4));
    var gapLW = Number.isFinite(opts.gapLetterWidth) ? opts.gapLetterWidth : 1.0;
    var paddingLW = Number.isFinite(opts.paddingLetterWidth) ? opts.paddingLetterWidth : 0.5;
    var gapPx = gapLW * letterPx;
    var padPx = Math.max(0, Math.ceil(paddingLW * letterPx));
    var rowFloatW = n * letterPx + (n - 1) * gapPx;
    var outW = Math.max(1, Math.ceil(rowFloatW + 2 * padPx));
    var outH = Math.max(1, Math.ceil(letterPx + 2 * padPx));
    var hi = _makeCanvas(outW * ss, outH * ss);
    var hctx = hi.getContext('2d');
    hctx.clearRect(0, 0, hi.width, hi.height);
    var slots = [];
    for (var i = 0; i < n; i++) {
      var x = padPx + i * (letterPx + gapPx);
      var y = padPx;
      slots.push({
        slotIndex: i,
        letter:    letters[i],
        x0:        Math.round(x),
        y0:        Math.round(y),
        x1:        Math.round(x + letterPx) - 1,
        y1:        Math.round(y + letterPx) - 1
      });
      _drawGlyph(hctx, font, letters[i],
                 x * ss, y * ss, letterPx * ss,
                 { ink: opts.ink || '#000' });
    }
    var rasterized = _downsampleToLuminance(hi, outW, outH, ss);
    var effectiveLogMAR = letterPxToLogMAR(letterPx, dxRetMm, fEyeMm);
    return {
      data:               rasterized.data,
      maskDarkness:       rasterized.maskDarkness,
      w:                  outW,
      h:                  outH,
      W:                  outW,
      H:                  outH,
      width:              outW,
      height:             outH,
      stimulusKind:       opts.stimulusKind || 'etdrs',
      kind:               opts.stimulusKind || 'etdrs',
      taskType:           'letter',
      responseType:       'letter',
      target:             letters.join(''),
      trueLetters:        letters.slice(),
      rowText:            letters.join(''),
      // Audit 2026-05-02 (post-audit external #2 follow-up) — emit
      // trueETDRSRow explicitly so roi.js doesn't fall back to '' on
      // ETDRS stimuli (which would route to EHONC templates and score
      // 6/10 letters as misses).
      trueETDRSRow:       letters.join(' '),
      etdrsRowIndex:      Number.isInteger(opts.rowIndex) ? opts.rowIndex : null,
      letters:            letters.slice(),
      slotIndex:          Number.isInteger(opts.slotIndex) ? opts.slotIndex : null,
      nDisplayed:         n,
      kLine:              Number.isFinite(opts.kLine) ? opts.kLine : Math.ceil(n * 0.6),
      candidateSet:       SLOAN_LETTERS.slice(),
      nChoices:           10,
      slotRegions:        slots,
      dxRetMm:            dxRetMm,
      fEyeMm:             fEyeMm,
      requestedLogMAR:    logMAR,
      effectiveLogMAR:    effectiveLogMAR,
      requestedLetterPx:  requestedLetterPx,
      actualLetterPx:     letterPx,
      // Compat aliases — templateObserver geometric-slots logic reads
      // either letterPx (V2-style) or letterHpx (legacy). Provide both
      // so the geometric-slot code path (vs connected-components) is
      // taken even on V2 SloanLike stimuli.
      letterPx:           letterPx,
      letterHpx:          letterPx,
      sloanGeometric:     true,
      sizeQuantizationErrorLogMAR: effectiveLogMAR - logMAR,
      gapLetterWidth:     gapLW,
      paddingLetterWidth: paddingLW,
      renderingPath:               'sloanlike_font_outline_row',
      renderingVersion:            opts.optotypeGeometryVersion || DEFAULT_VERSION,
      optotypeGeometryVersion:     opts.optotypeGeometryVersion || DEFAULT_VERSION,
      templateRenderingPath:       'sloanlike_font_outline_row',
      templateMatchesStimulusRenderer: true,
      fontFamily:                  opts.fontFamily   || null,
      fontDesigner:                opts.fontDesigner || null,
      supersample:                 ss,
      paddingPx:                   padPx
    };
  }

  function createSloanRenderer(font, factoryOpts) {
    if (!font || typeof font.charToGlyph !== 'function') {
      throw new Error('createSloanRenderer: invalid font (need opentype.js Font)');
    }
    factoryOpts = factoryOpts || {};
    var version = factoryOpts.optotypeGeometryVersion || DEFAULT_VERSION;
    var fontFamily = (font.names && font.names.fontFamily && font.names.fontFamily.en) || 'unknown';
    var fontDesigner = (font.names && font.names.designer && font.names.designer.en) || 'unknown';
    function _mergeOpts(opts) {
      opts = opts || {};
      if (!opts.optotypeGeometryVersion) opts.optotypeGeometryVersion = version;
      // Audit 2026-05-02 (post-audit external #2 follow-up) — inject font
      // identification into every render call so the returned stimulus
      // object surfaces fontFamily / fontDesigner for downstream audit
      // (calibrationTool row export, isRowEligibleForPublicationFit).
      if (!opts.fontFamily)   opts.fontFamily   = fontFamily;
      if (!opts.fontDesigner) opts.fontDesigner = fontDesigner;
      return opts;
    }
    return {
      version:         version,
      fontFamily:      fontFamily,
      fontDesigner:    fontDesigner,
      renderSloanLetter: function (letter, dxRetMm, fEyeMm, logMAR, opts) {
        return _renderSingle(font, letter, dxRetMm, fEyeMm, logMAR, _mergeOpts(opts));
      },
      renderETDRSRow: function (rowText, dxRetMm, fEyeMm, logMAR, opts) {
        opts = _mergeOpts(opts);
        opts.stimulusKind = 'etdrs';
        // If rowText is an integer, pick the standard ETDRS row.
        if (Number.isInteger(rowText)) {
          var idx = ((rowText % ETDRS_ROWS.length) + ETDRS_ROWS.length) % ETDRS_ROWS.length;
          rowText = ETDRS_ROWS[idx].slice();
        }
        return _renderRow(font, rowText, dxRetMm, fEyeMm, logMAR, opts);
      },
      renderSloanRow: function (lettersInput, dxRetMm, fEyeMm, logMAR, opts) {
        opts = _mergeOpts(opts);
        if (!opts.stimulusKind) opts.stimulusKind = 'sloan_row';
        return _renderRow(font, lettersInput, dxRetMm, fEyeMm, logMAR, opts);
      }
    };
  }

  global.AIOLSciSloanReferenceFontRendererV2 = {
    SLOAN_LETTERS:          SLOAN_LETTERS.slice(),
    ETDRS_ROWS:             ETDRS_ROWS.map(function (r) { return r.slice(); }),
    DEFAULT_VERSION:        DEFAULT_VERSION,
    loadFont:               loadFont,
    parseFontFromArrayBuffer: parseFontFromArrayBuffer,
    createSloanRenderer:    createSloanRenderer,
    logMARToLetterPx:       logMARToLetterPx,
    letterPxToLogMAR:       letterPxToLogMAR
  };
})(typeof window !== 'undefined' ? window : globalThis);
