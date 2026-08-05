// src/metrics/templateObserver.js
//
// Phase 2 + P1 audit fixes — Template Observer for letter strips (E H O N C).
//
// What's new in P1 (vs Phase 2) :
//   • DoG centred on fcrit using true peak-frequency formula (not half-period).
//   • Working space = local-darkness (bg≈0, stroke≈1), not raw luminance.
//   • Crop expanded by ~1.2 stroke-units so ghosts/halos near letter edges
//     contribute to matching.
//   • POSITIONAL TEMPLATES : 5 candidates × 5 positions = 25 templates.
//     Each candidate is rendered IN THE FULL STRIP at the right slot, so
//     spacing/centering match the test strip exactly.
//
// Pipeline :
//   1. Convert test strip to local-darkness (using border-percentile bg).
//   2. Find the 5 letter regions via column-darkness profile (on darkness map).
//   3. For the current logmar/dx/fEye, fetch (or compute) 25 positional
//      template darkness images. Each is the FULL STRIP "E H O N C" with
//      one letter replaced by candidate `c` at position `p`. Crop each at
//      regions[p] (same coords as the test sub-image).
//   4. Pad both test sub-image and templates to a common size.
//   5. Apply acuity-band DoG (peak-frequency formula).
//   6. Pearson similarity → softmax → per-letter probability.
//   7. Margin = sim_true − max(sim_others).
//
// Output object includes : psPerLetter, marginPerLetter, minMargin, meanMargin,
//   probsMatrix, confusedLetters, candidateLetters, nChoices, nDisplayed,
//   sigmaSmall/Large (DoG params actually used), regions.
// ============================================================

(function () {
  "use strict";

  // EHONC default candidate set (5-letter strip with E/H/O/N/C alphabet).
  var EHONC_LETTERS = ["E", "H", "O", "N", "C"];
  // Full Sloan alphabet (used for ETDRS rows).
  var SLOAN_LETTERS = ["C", "D", "H", "K", "N", "O", "R", "S", "V", "Z"];

  // P2 audit fix : expected topology per letter (#enclosed holes).
  //   O, D : 1 hole
  //   all others : 0 holes
  // Critical clinical confusions :
  //   - O → 0 holes (halo fills the hole) — looks like C/U
  //   - C → 1 hole  (halo closes the gap) — looks like O
  //   - D → 0 holes (halo fills the bowl) — looks like P/B
  var EXPECTED_HOLES = {
    E: 0, H: 0, O: 1, N: 0, C: 0,         // EHONC
    D: 1, K: 0, R: 0, S: 0, V: 0, Z: 0    // remaining Sloan letters
  };

  // Cache: key = `${logmar.toFixed(2)}-${dxRetMm.toFixed(4)}-${fEyeMm.toFixed(2)}`
  // Each cache entry = { regions, positionalTemplates, stripDarkness, w, h }
  // positionalTemplates[pos][candIdx] = darkness sub-image for that slot.
  var templateCache = new Map();

  function _clamp01(v) { if (v < 0) return 0; if (v > 1) return 1; return v; }

  // ─────────────────────────────────────────────────────────────────────
  //   Local-darkness conversion
  //   bg ≈ 0, stroke ≈ 1
  // ─────────────────────────────────────────────────────────────────────

  /** Estimate background luminance from a robust border percentile (90th). */
  function estimateBorderBackground(arr, w, h) {
    var vals = [];
    for (var x = 0; x < w; x++) { vals.push(arr[x]); vals.push(arr[(h - 1) * w + x]); }
    for (var y = 0; y < h; y++) { vals.push(arr[y * w]); vals.push(arr[y * w + (w - 1)]); }
    vals = vals.filter(Number.isFinite).sort(function (a, b) { return a - b; });
    if (!vals.length) return 1.0;
    var idx = Math.floor(0.90 * (vals.length - 1));
    return Math.max(vals[idx], 1e-6);
  }

  /** Convert luminance [0,1] to local-darkness [0,1] : bg→0, stroke→1. */
  function toDarkness(arr, w, h) {
    var bg = estimateBorderBackground(arr, w, h);
    var out = new Float64Array(arr.length);
    for (var i = 0; i < arr.length; i++) {
      var v = arr[i];
      out[i] = Number.isFinite(v) ? _clamp01((bg - v) / bg) : 0;
    }
    return out;
  }

  // ─────────────────────────────────────────────────────────────────────
  //   1. SPLITTING the test strip into letter regions (on darkness map)
  // ─────────────────────────────────────────────────────────────────────

  function columnDarknessProfile(darkArr, w, h) {
    var profile = new Float64Array(w);
    var y0 = Math.floor(h * 0.25);
    var y1 = Math.ceil(h * 0.75);
    var rows = y1 - y0;
    if (rows < 1) { y0 = 0; y1 = h; rows = h; }
    for (var x = 0; x < w; x++) {
      var s = 0;
      for (var y = y0; y < y1; y++) {
        var v = darkArr[y * w + x];
        if (Number.isFinite(v)) s += v;
      }
      profile[x] = s / rows;
    }
    return profile;
  }

  function _evenSplit(w, n) {
    var pad = Math.round(w * 0.05);
    var inner = w - 2 * pad;
    var step = inner / n;
    var regions = [];
    for (var i = 0; i < n; i++) {
      regions.push({
        x0: Math.round(pad + i * step + step * 0.05),
        x1: Math.round(pad + (i + 1) * step - step * 0.05)
      });
    }
    return regions;
  }

  function _mergeClosestRuns(runs, target) {
    var arr = runs.slice();
    while (arr.length > target) {
      var minGap = Infinity, minIdx = 0;
      for (var i = 0; i < arr.length - 1; i++) {
        var gap = arr[i + 1].x0 - arr[i].x1;
        if (gap < minGap) { minGap = gap; minIdx = i; }
      }
      arr[minIdx] = { x0: arr[minIdx].x0, x1: arr[minIdx + 1].x1 };
      arr.splice(minIdx + 1, 1);
    }
    return arr;
  }

  function findLetterRegions(darkArr, w, h, nLetters) {
    nLetters = nLetters || 5;
    var profile = columnDarknessProfile(darkArr, w, h);
    var maxP = 0;
    for (var i = 0; i < profile.length; i++) if (profile[i] > maxP) maxP = profile[i];
    if (maxP < 1e-6) return _evenSplit(w, nLetters);
    var thr = 0.30 * maxP;
    var runs = [];
    var inRun = false, runStart = 0;
    for (var x = 0; x < w; x++) {
      if (profile[x] > thr) {
        if (!inRun) { inRun = true; runStart = x; }
      } else if (inRun) {
        inRun = false;
        runs.push({ x0: runStart, x1: x - 1 });
      }
    }
    if (inRun) runs.push({ x0: runStart, x1: w - 1 });
    runs = runs.filter(function (r) { return (r.x1 - r.x0) >= 3; });
    if (runs.length === nLetters) return runs;
    if (runs.length > nLetters) {
      var merged = _mergeClosestRuns(runs, nLetters);
      if (merged.length === nLetters) return merged;
    }
    return _evenSplit(w, nLetters);
  }

  /** Expand a region by `pad` pixels on each side, clamped to image. */
  function expandRegionX(region, w, pad) {
    return {
      x0: Math.max(0, region.x0 - pad),
      x1: Math.min(w - 1, region.x1 + pad)
    };
  }

  /**
   * Crop the source array to a horizontal region (full height) and pad to
   * a target size, centring the content. Background fill = `fillValue`
   * (use 0 for darkness space, 1 for luminance).
   */
  function cropAndPadCentered(arr, w, h, region, targetW, targetH, fillValue) {
    var srcW = region.x1 - region.x0 + 1;
    var srcH = h;
    var fill = Number.isFinite(fillValue) ? fillValue : 0.0;
    var out = new Float64Array(targetW * targetH);
    for (var i = 0; i < out.length; i++) out[i] = fill;
    var dstX0 = Math.floor((targetW - srcW) / 2);
    var dstY0 = Math.floor((targetH - srcH) / 2);
    if (dstX0 < 0) dstX0 = 0;
    if (dstY0 < 0) dstY0 = 0;
    var copyW = Math.min(srcW, targetW - dstX0);
    var copyH = Math.min(srcH, targetH - dstY0);
    for (var y = 0; y < copyH; y++) {
      for (var x = 0; x < copyW; x++) {
        var srcIdx = y * w + (region.x0 + x);
        var dstIdx = (dstY0 + y) * targetW + (dstX0 + x);
        var v = arr[srcIdx];
        if (Number.isFinite(v)) out[dstIdx] = v;
      }
    }
    return out;
  }

  // ─────────────────────────────────────────────────────────────────────
  //   2. POSITIONAL TEMPLATES
  //   For each (position, candidate), render the FULL STRIP "E H O N C"
  //   with the letter at `position` replaced by `candidate`. Crop at the
  //   same regions as the test strip.
  // ─────────────────────────────────────────────────────────────────────

  function _buildStripText(rowText, pos, candidate) {
    // Result : same row but with chars[pos] replaced by candidate.
    // Returns a SPACE-JOINED string for the LEGACY renderOptotypeStrip
    // path. The vectorial path must use _buildStripLetters() instead
    // (audit A4.1) — otherwise renderSloanRow / renderSloanETDRSRow
    // see "E H O N C" with embedded spaces and produce miscropped
    // templates that score at chance level.
    var chars = rowText.replace(/\s+/g, '').split('');
    chars[pos] = candidate;
    return chars.join(' ');
  }

  // Audit A4.1 — array variant for vectorial renderers (renderSloanRow,
  // renderSloanETDRSRow, renderEHONCSloanish). Returns the candidate-
  // substituted row as an array of single-char strings, no spaces.
  function _buildStripLetters(rowText, pos, candidate) {
    var chars = rowText.replace(/\s+/g, '').split('');
    chars[pos] = candidate;
    return chars;
  }

  /**
   * Build positional templates for an arbitrary 5-letter row + candidate set.
   * positionalTemplates[pos][candIdx] = darkness sub-image at slot `pos` with
   *   the row's letter at that slot replaced by candidates[candIdx].
   */
  function _buildPositionalTemplates(rowText, candidates, logmar, dxRetMm, fEyeMm,
                                     stimulusKind, referenceRenderingPath) {
    // GPT3-P0.1 (round-5 GPT-5.5 audit, 2026-05-07) — REMOVED the legacy
    // global guard `if (typeof renderOptotypeStrip !== 'function') return null;`.
    //
    // The legacy guard required the legacy DejaVu-Sans renderer to be
    // present even when the stimulus was rendered via the modern
    // vectorial Sloan path or the V2 SloanLike font path. GPT round-5
    // reproduced that this disabled the entire EHONC vectorial template
    // observer when the legacy renderer was missing — exactly the
    // packaging configuration shipped here. As a result, the cell
    // pipeline fell through to `weighted-image-fallback`, marked the
    // row as BLOCKED_OBSERVER_FAILED, but kept a finite heuristic score.
    //
    // The 3-path renderer selection below already handles all
    // permutations (V2, vectorial, legacy). We just check that AT LEAST
    // ONE of the three exists ; the path-picker below picks the right
    // one for the stimulus's renderingPath.
    if (!rowText || rowText.length < 1) return null;
    var hasV2_pre        = (typeof window !== 'undefined')
                         && window.SLOAN_REF_RENDERER
                         && typeof window.SLOAN_REF_RENDERER.renderSloanLetter === 'function';
    var hasVectorial_pre = typeof renderSloanLetter === 'function';
    var hasLegacy_pre    = typeof renderOptotypeStrip === 'function'
                        && typeof renderSingleLetter  === 'function';
    if (!hasV2_pre && !hasVectorial_pre && !hasLegacy_pre) {
      // No renderer at all — give up. The caller will fall through to
      // weighted-image fallback and stamp BLOCKED_OBSERVER_FAILED.
      return null;
    }
    var nLetters = rowText.length;

    // Audit 2026-05-02 (post-audit external #1) — pick the renderer that
    // STRICTLY MATCHES the stimulus renderer. Three paths in priority order :
    //
    //   PATH A (publication-grade) : V2 AIOLSci-SloanLike font outline.
    //     Triggered when the stimulus carries renderingPath
    //     'sloanlike_font_outline' or 'sloanlike_font_outline_row' AND
    //     window.SLOAN_REF_RENDERER is available. Templates are built
    //     using SLOAN_REF_RENDERER.renderSloanLetter / renderETDRSRow
    //     so the template glyphs are bit-identical to the stimulus.
    //
    //   PATH B (pilot vectorial) : analytical 5×5 vector reconstruction.
    //     Triggered when stimulusKind is sloan/etdrs/letters but the
    //     stimulus was rendered analytically (renderingPath starts with
    //     'sloan_like_vector' or 'sloan-vector').
    //
    //   PATH C (legacy) : DejaVu Sans glyphs. Always available as final
    //     fallback when no Sloan-family stimulusKind is specified.
    //
    // The chosen path is recorded as `rendererUsed`. The caller (runTemplateObserver)
    // sets templateMatchesStimulusRenderer = true ONLY when the rendererUsed
    // matches the reference's renderingPath family.

    // PATH A check : V2 SloanLike font renderer
    var hasV2 = (typeof window !== 'undefined')
              && window.SLOAN_REF_RENDERER
              && typeof window.SLOAN_REF_RENDERER.renderSloanLetter === 'function'
              && typeof window.SLOAN_REF_RENDERER.renderETDRSRow    === 'function';
    var refPathStr = String(referenceRenderingPath || '');
    var stimulusUsedV2 = hasV2 && (
         refPathStr === 'sloanlike_font_outline'
      || refPathStr === 'sloanlike_font_outline_row'
      || refPathStr.indexOf('sloanlike_font_outline') === 0
    );
    var useV2Single = stimulusUsedV2
      && (stimulusKind === 'sloan' || stimulusKind === 'etdrs' || stimulusKind === 'letters');
    var useV2Row = useV2Single && nLetters > 1;

    // PATH B check : analytical vectorial Sloan
    var useVectorialSingle = !useV2Single
        && (stimulusKind === 'sloan'   || stimulusKind === 'etdrs'
         || stimulusKind === 'letters')
        && (typeof renderSloanLetter === 'function');
    var useVectorialRow = useVectorialSingle
      && ( (stimulusKind === 'etdrs'   && typeof renderSloanETDRSRow === 'function')
        || (stimulusKind === 'letters' && typeof renderEHONCSloanish === 'function')
        || (stimulusKind === 'sloan'   && typeof renderSloanRow      === 'function') );

    var isSingleLetter = (nLetters === 1)
      && (useV2Single || useVectorialSingle || (typeof renderSingleLetter === 'function'));
    var spacedCanonical = isSingleLetter ? rowText : rowText.split('').join(' ');

    // Per-letter renderer picker : V2 → vectorial → legacy
    function _renderSingleVia(letter) {
      if (useV2Single) {
        return window.SLOAN_REF_RENDERER.renderSloanLetter(
          letter, dxRetMm, fEyeMm, logmar,
          { supersample: 4, paddingLetterWidth: 0.5 });
      }
      if (useVectorialSingle) {
        return renderSloanLetter(letter, dxRetMm, fEyeMm, logmar);
      }
      return renderSingleLetter(letter, dxRetMm, fEyeMm, logmar);
    }
    var canonical;
    var rowLettersArr = rowText.replace(/\s+/g, '').split('');   // audit A4.1
    if (isSingleLetter) {
      canonical = _renderSingleVia(rowText);
    } else if (useV2Row) {
      // PATH A : V2 SloanLike row — bit-for-bit identical glyphs to stimulus.
      canonical = window.SLOAN_REF_RENDERER.renderETDRSRow(
        rowLettersArr.join(''), dxRetMm, fEyeMm, logmar,
        { supersample: 4, paddingLetterWidth: 0.5,
          stimulusKind: stimulusKind });
    } else if (useVectorialRow && stimulusKind === 'etdrs') {
      // PATH B : ETDRS analytical vectorial Sloan row.
      canonical = renderSloanETDRSRow(dxRetMm, fEyeMm, logmar,
                                      { letters: rowLettersArr });
    } else if (useVectorialRow && stimulusKind === 'letters') {
      canonical = renderEHONCSloanish(dxRetMm, fEyeMm, logmar);
    } else if (useVectorialRow && stimulusKind === 'sloan') {
      canonical = renderSloanRow(rowLettersArr, dxRetMm, fEyeMm, logmar);
    } else {
      canonical = renderOptotypeStrip(spacedCanonical, dxRetMm, fEyeMm, logmar);
    }
    if (!canonical || !canonical.data) return null;
    var w = canonical.w, h = canonical.h;
    var canonicalDark = toDarkness(canonical.data, w, h);

    // Audit A5.1 — when the canonical comes from a vectorial renderer
    // (sloanGeometric:true), use GEOMETRIC slot positions instead of
    // findLetterRegions (which infers slots from connected components
    // and silently fails on letters with rings : D, O, C → confusions).
    // The geometry is :
    //   padding (≈24 px from renderSloanRow / renderEHONCSloanish)
    //   k-th letter at x = padding + k * (letterPx + gap)
    //   gap = letterPx (ISO 8596 inter-letter spacing)
    var regions;
    var letterHeightPx;
    var useGeometricSlots = !!canonical.sloanGeometric
      && Number.isFinite(canonical.letterPx)
      && canonical.letterPx > 0;
    if (useGeometricSlots) {
      // Audit 2026-05-04 — round letterPx to integer BEFORE deriving
      // regions/padding. The V2 SLOAN_REF_RENDERER returns fractional
      // canonical.letterPx values (e.g. 41.68421...) due to supersample 4 +
      // downscale rounding. Fractional letterPx propagates to expRegions[p]
      // ({x0: 8, x1: 49.68421...}) and targetW (e.g. 46.68421...), and
      // cropAndPadCentered then extracts only zeros because it indexes the
      // source array with non-integer coordinates that fall between pixels.
      // Result : testCrop is all zeros, sims are all 0, softmax is uniform.
      // Rounding to nearest integer fixes the indexing without changing
      // the semantics for our use case (1-2 pixel shift in slot bounds is
      // negligible at the sizes we work with).
      var letterPx = Math.round(canonical.letterPx);
      if (!Number.isFinite(letterPx) || letterPx < 1) letterPx = canonical.letterPx;
      // Padding : the renderers use opts.padding (default 24 px).
      // We derive padding from canvas width and known geometry :
      //   w = nLetters * letterPx + (nLetters - 1) * gap + 2*padding
      //   gap = letterPx
      //   → 2*padding = w - (2*nLetters - 1) * letterPx
      var paddingPx = Math.round((w - (2 * nLetters - 1) * letterPx) / 2);
      if (!Number.isFinite(paddingPx) || paddingPx < 0) paddingPx = 24;
      var gapPx = letterPx;   // ISO spacing (also integer now)
      regions = [];
      for (var sk = 0; sk < nLetters; sk++) {
        var x0g = Math.round(paddingPx + sk * (letterPx + gapPx));
        var x1g = Math.round(x0g + letterPx - 1);
        // Clamp to image bounds to avoid expandRegionX producing
        // out-of-range coordinates downstream.
        if (x0g < 0) x0g = 0;
        if (x1g > w - 1) x1g = w - 1;
        regions.push({ x0: x0g, x1: x1g });
      }
      letterHeightPx = letterPx;
    } else {
      regions = findLetterRegions(canonicalDark, w, h, nLetters);
      if (!regions || regions.length !== nLetters) return null;
      letterHeightPx = (Number.isFinite(canonical.letterHpx) && canonical.letterHpx > 0)
        ? canonical.letterHpx
        : Math.max(8, Math.round(h * 0.7));
    }
    var strokeUnit = Math.max(1, letterHeightPx / 5);
    var cropPadX = Math.round(1.2 * strokeUnit);

    var expRegions = regions.map(function (r) { return expandRegionX(r, w, cropPadX); });

    var maxW = 0;
    for (var r = 0; r < expRegions.length; r++) {
      var rw = expRegions[r].x1 - expRegions[r].x0 + 1;
      if (rw > maxW) maxW = rw;
    }
    var targetW = maxW + 4;
    var targetH = h + 4;

    var positionalTemplates = [];
    for (var p = 0; p < nLetters; p++) {
      var perPos = [];
      for (var c = 0; c < candidates.length; c++) {
        var stim;
        if (isSingleLetter) {
          // Single-letter : render the candidate alone with the matching
          // renderer (V2 SloanLike → analytical vectorial → legacy).
          stim = _renderSingleVia(candidates[c]);
        } else {
          // Audit A4.1 — pick the right substitution helper for the
          // chosen renderer. Vectorial renderers expect compact
          // letters/array (no spaces) ; legacy renderOptotypeStrip
          // expects the space-joined form.
          var stripLetters = _buildStripLetters(rowText, p, candidates[c]);
          if (useV2Row) {
            // PATH A : V2 SloanLike row with the candidate substituted.
            stim = window.SLOAN_REF_RENDERER.renderETDRSRow(
              stripLetters.join(''), dxRetMm, fEyeMm, logmar,
              { supersample: 4, paddingLetterWidth: 0.5,
                stimulusKind: stimulusKind });
          } else if (useVectorialRow && stimulusKind === 'etdrs') {
            stim = renderSloanETDRSRow(dxRetMm, fEyeMm, logmar,
                                       { letters: stripLetters });
          } else if (useVectorialRow && stimulusKind === 'letters') {
            stim = (typeof renderSloanRow === 'function')
                   ? renderSloanRow(stripLetters, dxRetMm, fEyeMm, logmar)
                   : renderOptotypeStrip(stripLetters.join(' '), dxRetMm, fEyeMm, logmar);
          } else if (useVectorialRow && stimulusKind === 'sloan') {
            stim = renderSloanRow(stripLetters, dxRetMm, fEyeMm, logmar);
          } else {
            // Legacy path : space-joined string for renderOptotypeStrip.
            var stripText = _buildStripText(rowText, p, candidates[c]);
            stim = renderOptotypeStrip(stripText, dxRetMm, fEyeMm, logmar);
          }
        }
        if (!stim || !stim.data || stim.w !== w || stim.h !== h) {
          perPos.push(null);
          continue;
        }
        var stimDark = toDarkness(stim.data, w, h);
        var cropped = cropAndPadCentered(
          stimDark, w, h, expRegions[p], targetW, targetH, 0.0
        );
        perPos.push(cropped);
      }
      positionalTemplates.push(perPos);
    }

    return {
      w: w, h: h,
      regions: regions,
      expandedRegions: expRegions,
      cropPadX: cropPadX,
      strokeUnit: strokeUnit,
      targetW: targetW,
      targetH: targetH,
      positionalTemplates: positionalTemplates,
      canonicalDark: canonicalDark,
      rowText: rowText,
      candidates: candidates.slice(),
      // Audit 2026-05-02 — record the renderer used so the iq output
      // can surface templateMatchesStimulusRenderer for the auditor.
      rendererUsed: useV2Single ? 'v2_sloanlike_font'
                  : useVectorialSingle ? 'vectorial_sloan'
                  : 'legacy_font',
      // The actual rendering path of the templates — must match the
      // reference's renderingPath for templateMatchesStimulusRenderer.
      rendererPath: useV2Row ? 'sloanlike_font_outline_row'
                  : useV2Single ? 'sloanlike_font_outline'
                  : useVectorialRow ? 'sloan_like_vector_row'
                  : useVectorialSingle ? 'sloan_like_vector'
                  : 'legacy_font_outline',
      stimulusKind: stimulusKind || null
    };
  }

  function _getOrBuildTemplates(rowText, candidates, logmar, dxRetMm, fEyeMm,
                                stimulusKind, referenceRenderingPath) {
    // Audit P4β.1 — stimulusKind is part of the cache key, otherwise a
    // 'sloan' template would be reused for an 'etdrs' or 'letters' call
    // and the renderer would silently mismatch the display stimulus.
    // Audit 2026-05-02 — referenceRenderingPath also part of the key so
    // the V2 SloanLike templates are cached separately from the
    // vectorial fallback.
    var key = (stimulusKind || '_') + "|" + (referenceRenderingPath || '_') + "|"
            + rowText + "|" + candidates.join('') + "|"
            + logmar.toFixed(2) + "-" + dxRetMm.toFixed(4) + "-" + fEyeMm.toFixed(2);
    if (templateCache.has(key)) return templateCache.get(key);
    var t = _buildPositionalTemplates(rowText, candidates, logmar, dxRetMm, fEyeMm,
                                      stimulusKind, referenceRenderingPath);
    if (!t) return null;
    templateCache.set(key, t);
    if (templateCache.size > 64) {
      var firstKey = templateCache.keys().next().value;
      templateCache.delete(firstKey);
    }
    return t;
  }

  // ─────────────────────────────────────────────────────────────────────
  //   3. DoG band-pass filter centred on fcrit (proper peak-frequency)
  // ─────────────────────────────────────────────────────────────────────

  /**
   * Compute DoG sigmas so the peak frequency response is at fCenterCpd.
   *
   * Formula (k = sigmaLarge/sigmaSmall, k > 1):
   *   For two Gaussians of std σ_s and σ_l = k·σ_s, the DoG response
   *   peaks at frequency :
   *       f_peak ≈ sqrt( ln(k) / ( π² · σ_s² · (k² - 1) ) )
   *   Inverting :
   *       σ_s    = c / f_peak,  with c = sqrt( ln(k) / ( π² · (k²-1) ) )
   *
   * `ppd` = pixels per degree on the retina.
   */
  function dogSigmasForAcuity(ppd, fCenterCpd) {
    if (!Number.isFinite(ppd) || ppd <= 1 ||
        !Number.isFinite(fCenterCpd) || fCenterCpd <= 0) {
      return { sigmaSmall: 2, sigmaLarge: 6 };
    }
    var fCenterPx = fCenterCpd / ppd;     // cycles per pixel
    var k = 2.0;
    var c = Math.sqrt(Math.log(k) / (Math.PI * Math.PI * (k * k - 1)));
    var sigmaSmall = c / Math.max(fCenterPx, 1e-6);
    var sigmaLarge = k * sigmaSmall;
    var lim = 0.20 * ppd;
    if (sigmaSmall < 0.6) sigmaSmall = 0.6;
    if (sigmaSmall > lim) sigmaSmall = lim;
    if (sigmaLarge < sigmaSmall + 0.5) sigmaLarge = sigmaSmall + 0.5;
    if (sigmaLarge > 2 * lim) sigmaLarge = 2 * lim;
    return { sigmaSmall: sigmaSmall, sigmaLarge: sigmaLarge };
  }

  // Audit P4β.2 — replace the legacy box-blur approximation with a TRUE
  // separable Gaussian filter. The previous boxBlurInto used a uniform
  // box of radius round(sigma), which has frequency response sinc²(πf·r)
  // — markedly different from the exp(-2π²σ²f²) of a real Gaussian.
  // For the DoG band-pass to peak at the spatial frequency claimed by
  // dogSigmasForAcuity, we need real Gaussians.
  //
  // Implementation : 1-D separable Gaussian (horizontal then vertical),
  // with kernel half-width = ceil(3·σ) (captures > 99.7 % of the integral).
  // Kept legacy boxBlurInto as a deprecated fallback for any external
  // caller, but no longer used inside dogFilter.
  function _gaussianKernel1D(sigma) {
    var s = Math.max(1e-6, sigma);
    var r = Math.max(1, Math.ceil(3 * s));
    var n = 2 * r + 1;
    var k = new Float64Array(n);
    var sum = 0;
    var inv2s2 = 1 / (2 * s * s);
    for (var i = 0; i < n; i++) {
      var d = i - r;
      var v = Math.exp(-(d * d) * inv2s2);
      k[i] = v;
      sum += v;
    }
    if (sum > 0) for (var j = 0; j < n; j++) k[j] /= sum;
    return { kernel: k, radius: r };
  }

  function _gaussianBlurInto(arr, w, h, sigma, out) {
    if (!(sigma > 0)) {
      for (var i0 = 0; i0 < arr.length; i0++) out[i0] = arr[i0];
      return;
    }
    var kk = _gaussianKernel1D(sigma);
    var kernel = kk.kernel, r = kk.radius;
    var tmp = new Float64Array(arr.length);
    // Horizontal pass — mirror-pad at edges.
    for (var y = 0; y < h; y++) {
      var row = y * w;
      for (var x = 0; x < w; x++) {
        var s = 0;
        for (var t = -r; t <= r; t++) {
          var xi = x + t;
          if (xi < 0)      xi = -xi;
          if (xi >= w)     xi = 2 * (w - 1) - xi;
          var vh = arr[row + xi];
          if (!Number.isFinite(vh)) vh = 0;
          s += kernel[t + r] * vh;
        }
        tmp[row + x] = s;
      }
    }
    // Vertical pass.
    for (var y2 = 0; y2 < h; y2++) {
      for (var x2 = 0; x2 < w; x2++) {
        var s2 = 0;
        for (var tv = -r; tv <= r; tv++) {
          var yi = y2 + tv;
          if (yi < 0)    yi = -yi;
          if (yi >= h)   yi = 2 * (h - 1) - yi;
          var vv = tmp[yi * w + x2];
          if (!Number.isFinite(vv)) vv = 0;
          s2 += kernel[tv + r] * vv;
        }
        out[y2 * w + x2] = s2;
      }
    }
  }

  // Kept for backward-compat. Marked deprecated.
  function boxBlurInto(arr, w, h, r, out) {
    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[templateObserver] boxBlurInto is deprecated (audit P4β.2) ; '
                 + 'use _gaussianBlurInto for proper Gaussian frequency response.');
    }
    if (r < 1) { for (var i = 0; i < arr.length; i++) out[i] = arr[i]; return; }
    // Fallback : approximate σ = r / sqrt(3) for a uniform box of half-width r.
    _gaussianBlurInto(arr, w, h, r / Math.sqrt(3), out);
  }

  function dogFilter(arr, w, h, sigmaSmall, sigmaLarge) {
    // Audit P4β.2 — true Gaussian DoG. The output peaks at the spatial
    // frequency f_peak = sqrt(ln(k)/(π²·σs²·(k²-1))) where k = σl/σs.
    var blurS = new Float64Array(arr.length);
    var blurL = new Float64Array(arr.length);
    _gaussianBlurInto(arr, w, h, sigmaSmall, blurS);
    _gaussianBlurInto(arr, w, h, sigmaLarge, blurL);
    var out = new Float64Array(arr.length);
    for (var i = 0; i < arr.length; i++) out[i] = blurS[i] - blurL[i];
    return out;
  }

  // ─────────────────────────────────────────────────────────────────────
  //   4. SIMILARITY (Pearson) on filtered images
  // ─────────────────────────────────────────────────────────────────────

  function pearsonFiltered(a, b) {
    if (!a || !b || a.length !== b.length) return NaN;
    var n = a.length;
    var sa = 0, sb = 0;
    for (var i = 0; i < n; i++) { sa += a[i]; sb += b[i]; }
    var ma = sa / n, mb = sb / n;
    var sab = 0, saa = 0, sbb = 0;
    for (var j = 0; j < n; j++) {
      var da = a[j] - ma, db = b[j] - mb;
      sab += da * db; saa += da * da; sbb += db * db;
    }
    if (saa <= 1e-12 || sbb <= 1e-12) return 0;
    return sab / Math.sqrt(saa * sbb);
  }

  // ─────────────────────────────────────────────────────────────────────
  //   5. MAIN entry — runTemplateObserver
  // ─────────────────────────────────────────────────────────────────────

  function runTemplateObserver(reference, test, options) {
    options = options || {};
    if (!reference || !test || !reference.data || !test.data) return null;
    if (reference.w !== test.w || reference.h !== test.h) return null;
    if (!Number.isFinite(reference.logmar)) return null;
    if (!Number.isFinite(reference.dxRetMm) || !Number.isFinite(reference.fEyeMm)) return null;

    // Determine the true row text and the candidate alphabet to test against.
    // Priority : explicit options > reference metadata > EHONC default.
    //
    // Audit 2026-05-04 — also accept reference.trueText, reference.trueLetter
    // and reference.letter as sources of trueText. The matrix-path stims
    // attach the rendered letter to the cell as `trueLetter` (single letter)
    // but do NOT set `text` or `trueText` on the stim object. Without these
    // fallbacks the templateObserver was retombing on the EHONC default for
    // matrix sloan cells, producing a uniform 0.10 softmax (chance level on
    // 10-AFC) and breaking calibration display.
    var trueText = (options.trueText
                    || reference.trueETDRSRow
                    || reference.text
                    || reference.trueText
                    || reference.trueLetter
                    || reference.letter
                    || 'EHONC')
                    .replace(/\s+/g, '').toUpperCase();
    var candidates = options.candidates;
    if (!Array.isArray(candidates) || !candidates.length) {
      // Default candidate set per stimulus :
      //   - ETDRS rows / Sloan single → full Sloan 10-AFC
      //   - everything else (e.g. EHONC) → 5-AFC EHONC
      var srcKind = reference.mode || reference.kind || '';
      if (srcKind === 'etdrs' || srcKind === 'sloan') {
        candidates = SLOAN_LETTERS.slice();
      } else {
        candidates = EHONC_LETTERS.slice();
      }
    }
    var nLetters = trueText.length;
    if (nLetters < 1) return null;

    var w = reference.w, h = reference.h;

    // Step 1 — convert test to darkness space
    var testDark = toDarkness(test.data, w, h);

    // Step 2 — get cached positional templates for THIS row and candidate set
    // Audit P4β.1 — pass stimulusKind so the cache key + renderer match.
    // Audit 2026-05-02 (post-audit external #1) — also propagate the
    // reference's renderingPath so templates use the SAME renderer as
    // the stimulus (V2 SloanLike if the stimulus came from the font).
    var stimKindForTpl = reference.stimulusKind || reference.kind || reference.mode || null;
    var refRenderingPath = reference.renderingPath || reference.templateRenderingPath || null;
    var tpl = _getOrBuildTemplates(trueText, candidates,
                                   reference.logmar, reference.dxRetMm, reference.fEyeMm,
                                   stimKindForTpl, refRenderingPath);
    if (!tpl) return null;
    var regions = tpl.regions;
    var expRegions = tpl.expandedRegions;
    var targetW = tpl.targetW, targetH = tpl.targetH;

    // Step 3 — DoG sigmas centred on fcrit
    var acuity = (typeof acuityFeatures === 'function')
      ? acuityFeatures(reference.logmar) : null;
    var fCenter = (acuity && Number.isFinite(acuity.fcrit)) ? acuity.fcrit : 15;
    var sigmas = dogSigmasForAcuity(reference.ppd, fCenter);
    var sigmaSmall = sigmas.sigmaSmall;
    var sigmaLarge = sigmas.sigmaLarge;

    // Step 4 — for each position p, extract test sub-image, filter both
    // the test crop and all 5 candidate templates at that position, then
    // compute similarity with each candidate.
    var psPerLetter = new Array(nLetters);
    var marginPerLetter = new Array(nLetters);
    var topologyPerLetter = new Array(nLetters);
    var holesPerLetter = new Array(nLetters);
    var probsMatrix = [];
    var confusedLetters = [];
    var beta = Number.isFinite(options.beta) ? options.beta : 6.0;

    // Helper : score the per-letter topology against EXPECTED_HOLES.
    // Threshold the test crop into a binary mask, count holes, compare.
    function _topologyScoreForLetter(testCrop, trueLetter) {
      if (typeof countHoles !== 'function') return { score: 1.0, holes: NaN };
      var expected = EXPECTED_HOLES[trueLetter];
      if (!Number.isFinite(expected)) return { score: 1.0, holes: NaN };
      // Threshold the darkness map at 0.45 (median between bg=0 and stroke=1)
      var bin = new Uint8Array(testCrop.length);
      for (var i = 0; i < testCrop.length; i++) {
        bin[i] = (Number.isFinite(testCrop[i]) && testCrop[i] >= 0.45) ? 1 : 0;
      }
      var holes;
      try { holes = countHoles(bin, targetW, targetH); }
      catch (e) { return { score: 1.0, holes: NaN }; }
      // Score depends on (trueLetter, observed holes)
      var score = 1.0;
      if (holes === expected) {
        score = 1.0;
      } else if (trueLetter === 'O' && holes === 0) {
        score = 0.25;   // halo filled the hole → O looks like C
      } else if (trueLetter === 'C' && holes >= 1) {
        score = 0.25;   // halo closed the gap → C looks like O
      } else {
        score = 0.55;   // unexpected fragmentation/fusion
      }
      return { score: score, holes: holes };
    }

    // Pre-filter template darkness images : positionalTemplates[p][c] is
    // already padded (targetW × targetH). We filter once per (p, c).
    var filteredTemplates = tpl.positionalTemplates.map(function (perPos) {
      return perPos.map(function (templ) {
        if (!templ) return null;
        return dogFilter(templ, targetW, targetH, sigmaSmall, sigmaLarge);
      });
    });

    // Audit 2026-05-04 — debug instrumentation. Activate via :
    //   window._tplDebug = true
    // in the DevTools console BEFORE re-running a matrix iq compute.
    // Logs the full pipeline state for the first letter at each call.
    var _DBG = (typeof window !== 'undefined') && window._tplDebug;

    // Audit 2026-05-04 — diagnose upstream : test.data and testDark stats.
    // If testCrop is all zeros, we want to know whether toDarkness already
    // produced zeros (test.data was bad / bg=0) or whether the crop region
    // was off-image.
    if (_DBG) {
      var tdMin = Infinity, tdMax = -Infinity, tdSum = 0, tdAbs = 0;
      for (var _td = 0; _td < test.data.length; _td++) {
        var _tv = test.data[_td];
        if (Number.isFinite(_tv)) {
          if (_tv < tdMin) tdMin = _tv;
          if (_tv > tdMax) tdMax = _tv;
          tdSum += _tv;
          if (_tv > 0) tdAbs++;
        }
      }
      console.log('[tplDebug] test.data (blurred) input :',
                  'range [' + tdMin.toFixed(4) + ', ' + tdMax.toFixed(4) + ']',
                  'mean=' + (tdSum / test.data.length).toFixed(4),
                  ' #strictly-positive=' + tdAbs + ' / ' + test.data.length);
      var dkMin = Infinity, dkMax = -Infinity, dkSum = 0;
      for (var _dk = 0; _dk < testDark.length; _dk++) {
        var _dv = testDark[_dk];
        if (Number.isFinite(_dv)) {
          if (_dv < dkMin) dkMin = _dv;
          if (_dv > dkMax) dkMax = _dv;
          dkSum += _dv;
        }
      }
      console.log('[tplDebug] testDark (after toDarkness) :',
                  'range [' + dkMin.toFixed(4) + ', ' + dkMax.toFixed(4) + ']',
                  'mean=' + (dkSum / testDark.length).toFixed(4));
      // estimate of bg for diagnostic
      try {
        var _bgEst = estimateBorderBackground(test.data, w, h);
        console.log('[tplDebug] estimateBorderBackground(test.data) =',
                    _bgEst, '   (zero or near-zero means toDarkness will produce all 0s)');
      } catch (e) { console.log('[tplDebug] bg estimate threw :', e.message); }
    }

    for (var p = 0; p < nLetters; p++) {
      // Crop the test darkness at the EXPANDED region for position p
      var testCrop = cropAndPadCentered(
        testDark, w, h, expRegions[p], targetW, targetH, 0.0
      );
      var testFilt = dogFilter(testCrop, targetW, targetH, sigmaSmall, sigmaLarge);

      if (_DBG && p === 0) {
        // Stats on testCrop and testFilt to detect noise / zero / saturation
        var tcMin = Infinity, tcMax = -Infinity, tcSum = 0, tcAbove45 = 0;
        for (var _i = 0; _i < testCrop.length; _i++) {
          var _v = testCrop[_i];
          if (Number.isFinite(_v)) {
            if (_v < tcMin) tcMin = _v;
            if (_v > tcMax) tcMax = _v;
            tcSum += _v;
            if (_v >= 0.45) tcAbove45++;
          }
        }
        var tfMin = Infinity, tfMax = -Infinity, tfSum = 0;
        for (var _j = 0; _j < testFilt.length; _j++) {
          var _f = testFilt[_j];
          if (Number.isFinite(_f)) {
            if (_f < tfMin) tfMin = _f;
            if (_f > tfMax) tfMax = _f;
            tfSum += _f;
          }
        }
        console.log('[tplDebug] expRegion[0]:', expRegions[0]);
        console.log('[tplDebug] target', targetW, 'x', targetH,
                    ' (test image was', w, 'x', h + ')');
        console.log('[tplDebug] testCrop range [' + tcMin.toFixed(3) + ', '
                    + tcMax.toFixed(3) + '] mean=' + (tcSum / testCrop.length).toFixed(3)
                    + ' #pixels >= 0.45 = ' + tcAbove45 + ' / ' + testCrop.length);
        console.log('[tplDebug] testFilt (after DoG) range [' + tfMin.toFixed(3) + ', '
                    + tfMax.toFixed(3) + '] mean=' + (tfSum / testFilt.length).toFixed(3));
        // Audit 2026-05-06 (S3.4 — GPT-5.5 software audit) — was reading
        // `fcrit` which is undefined in this scope. The local variable
        // is `fCenter` (line 702 above) ; using `fcrit` threw a
        // ReferenceError when window._tplDebug was enabled, mid-debug,
        // making the debug flag itself a footgun.
        console.log('[tplDebug] sigmaSmall=', sigmaSmall, ' sigmaLarge=', sigmaLarge,
                    ' beta=', beta, ' fCenter=', fCenter);
      }

      // Similarity to each candidate template at this position
      var sims = new Array(candidates.length);
      for (var c = 0; c < candidates.length; c++) {
        var tFilt = filteredTemplates[p][c];
        if (!tFilt) { sims[c] = 0; continue; }
        var s = pearsonFiltered(testFilt, tFilt);
        sims[c] = Number.isFinite(s) ? s : 0;
      }

      if (_DBG && p === 0) {
        var simStr = candidates.map(function (cand, ci) {
          return cand + '=' + sims[ci].toFixed(4);
        }).join(', ');
        console.log('[tplDebug] sims per candidate: ' + simStr);
        // Inspect one template for sanity
        var tFilt0 = filteredTemplates[0][0];
        if (tFilt0) {
          var ttMin = Infinity, ttMax = -Infinity, ttSum = 0;
          for (var _k = 0; _k < tFilt0.length; _k++) {
            var _t = tFilt0[_k];
            if (Number.isFinite(_t)) {
              if (_t < ttMin) ttMin = _t;
              if (_t > ttMax) ttMax = _t;
              ttSum += _t;
            }
          }
          console.log('[tplDebug] template[0][0] (' + candidates[0] + ') after DoG: '
                      + 'range [' + ttMin.toFixed(3) + ', ' + ttMax.toFixed(3) + ']'
                      + ' mean=' + (ttSum / tFilt0.length).toFixed(3));
        }
      }

      // Softmax → probabilities
      var maxSim = -Infinity;
      for (var s1 = 0; s1 < sims.length; s1++) if (sims[s1] > maxSim) maxSim = sims[s1];
      var exps = new Array(sims.length), sumExp = 0;
      for (var s2 = 0; s2 < sims.length; s2++) {
        exps[s2] = Math.exp(beta * (sims[s2] - maxSim));
        sumExp += exps[s2];
      }
      var probs = new Array(sims.length);
      for (var s3 = 0; s3 < sims.length; s3++) probs[s3] = exps[s3] / sumExp;
      probsMatrix.push(probs);

      if (_DBG && p === 0) {
        var probStr = candidates.map(function (cand, ci) {
          return cand + '=' + probs[ci].toFixed(4);
        }).join(', ');
        console.log('[tplDebug] probs after softmax: ' + probStr);
      }

      // True letter probability
      var trueLetter = trueText.charAt(p);
      var trueIdx = candidates.indexOf(trueLetter);
      if (trueIdx < 0) trueIdx = 0;  // fallback (shouldn't happen for valid rows)
      psPerLetter[p] = probs[trueIdx];

      // Margin = sim_true − max(sim_others)
      var maxOther = -Infinity;
      for (var s4 = 0; s4 < sims.length; s4++) {
        if (s4 === trueIdx) continue;
        if (sims[s4] > maxOther) maxOther = sims[s4];
      }
      marginPerLetter[p] = sims[trueIdx] - maxOther;

      // Top-1 confusion
      var top1 = 0;
      for (var s5 = 1; s5 < sims.length; s5++) if (sims[s5] > sims[top1]) top1 = s5;
      if (top1 !== trueIdx) {
        confusedLetters.push({ letter: trueLetter, predicted: candidates[top1] });
      }

      // Per-letter topology score (hole count).
      // Audit round 1.5 — REPLACE the previous hard cap (pTrue ≤ topo.score²)
      // by a soft shrinkage toward chance. The hard cap was crushing
      // well-recognised O letters whose hole detection was unstable
      // (margin > 0.8 yet pTrue forced to 0.0625 because topo.score = 0.25).
      //
      // New rule (shrinkage toward chance) :
      //   topoWeight = 0.25 + 0.75 × topo.score
      //   pTrue ← chance + (pTrue - chance) × topoWeight
      // Effects :
      //   topo.score = 1   → topoWeight = 1   → pTrue unchanged
      //   topo.score = 0.5 → topoWeight = 0.625 → pTrue moves 37.5% toward chance
      //   topo.score = 0   → topoWeight = 0.25  → pTrue moves 75% toward chance
      // Crucially, pTrue is never forced below chance.
      var topo = _topologyScoreForLetter(testCrop, trueLetter);
      topologyPerLetter[p] = topo.score;
      holesPerLetter[p] = topo.holes;
      var pChanceLetter = 1 / candidates.length;
      var topoWeight = 0.25 + 0.75 * topo.score;
      psPerLetter[p] = pChanceLetter + (psPerLetter[p] - pChanceLetter) * topoWeight;
      if (psPerLetter[p] < 0) psPerLetter[p] = 0;
      if (psPerLetter[p] > 1) psPerLetter[p] = 1;
    }

    var minMargin = Infinity, sumMargin = 0;
    for (var mi = 0; mi < marginPerLetter.length; mi++) {
      if (marginPerLetter[mi] < minMargin) minMargin = marginPerLetter[mi];
      sumMargin += marginPerLetter[mi];
    }
    var meanMargin = sumMargin / marginPerLetter.length;

    return {
      psPerLetter: psPerLetter,
      marginPerLetter: marginPerLetter,
      topologyPerLetter: topologyPerLetter,
      holesPerLetter: holesPerLetter,
      minMargin: minMargin,
      meanMargin: meanMargin,
      probsMatrix: probsMatrix,
      confusedLetters: confusedLetters,
      sigmaSmall: sigmaSmall,
      sigmaLarge: sigmaLarge,
      regions: regions,
      candidateLetters: candidates.slice(),
      nChoices: candidates.length,
      nDisplayed: psPerLetter.length,
      trueText: trueText,
      cropPadX: tpl.cropPadX,
      strokeUnit: tpl.strokeUnit,
      // Audit 2026-05-02 (post-audit external #1) — surface the renderer
      // used and whether it STRICTLY matches the stimulus's renderingPath.
      //   templateMatchesStimulusRenderer = true iff
      //     reference.renderingPath family == tpl.rendererPath family.
      // iq.calibrationEligible MUST be false otherwise (the audit caller
      // enforces this in roi.js → calibrationTool.js).
      rendererUsed:                  tpl.rendererUsed || null,
      templateRenderingPath:         tpl.rendererPath || null,
      stimulusRenderingPath:         refRenderingPath || null,
      templateStimulusKind:          tpl.stimulusKind || null,
      templateMatchesStimulusRenderer: (function () {
        var sp = String(refRenderingPath || '');
        var tp = String(tpl.rendererPath || '');
        if (!sp || !tp) return false;
        // Strict family match. The analytical (vectorial) renderers in
        // sloanLetters.js emit a variety of paths beyond the canonical
        // 'sloan_like_vector*' — namely 'sloan_vector_iso',
        // 'etdrs_sloan_vector', 'letters_ehonc_vector'. All map to the
        // same analytical_vector family for matching purposes.
        // Audit 2026-05-02 (post-audit external #3) — completed list.
        function _fam(p) {
          if (p.indexOf('sloanlike_font_outline') === 0)  return 'sloanlike_font';
          if (p.indexOf('sloan_like_vector')      === 0)  return 'analytical_vector';
          if (p.indexOf('sloan_vector_iso')       === 0)  return 'analytical_vector';
          if (p.indexOf('etdrs_sloan_vector')     === 0)  return 'analytical_vector';
          if (p.indexOf('letters_ehonc_vector')   === 0)  return 'analytical_vector';
          if (p.indexOf('sloan-vector')           === 0)  return 'analytical_vector';
          if (p.indexOf('legacy_font')            === 0)  return 'legacy';
          return p;
        }
        return _fam(sp) === _fam(tp);
      })(),
      mode: 'positional-templates-generalized-v12'
    };
  }

  // ─────────────────────────────────────────────────────────────────────
  //   EXPOSITION
  // ─────────────────────────────────────────────────────────────────────
  // ─────────────────────────────────────────────────────────────────────
  //   Orientation observer — for Tumbling E and Landolt C
  //   4-AFC orientation discrimination (right / left / up / down)
  //
  //   Both renderTumblingE and renderLandoltC produce square canvases of
  //   identical size for all 4 orientations, so direct Pearson comparison
  //   on filtered darkness maps works without resize.
  // ─────────────────────────────────────────────────────────────────────
  var ORIENTATIONS_4 = ['right', 'left', 'up', 'down'];
  // Audit A5.2 — 8-AFC ISO orientation set (ordered for ISO 8596 reading).
  var ORIENTATIONS_8 = ['right', 'up-right', 'up', 'up-left',
                        'left',  'down-left', 'down', 'down-right'];
  // Legacy alias kept for callers that read it directly.
  var ORIENTATIONS = ORIENTATIONS_4;

  function runOrientationObserver(reference, test, options) {
    options = options || {};
    if (!reference || !test || !reference.data || !test.data) return null;
    if (reference.w !== test.w || reference.h !== test.h) return null;
    if (!Number.isFinite(reference.logmar)) return null;

    // Audit A5.3 — strict stimulusKind read.
    var stimKind = reference.stimulusKind || reference.kind || reference.mode || '';
    var renderFn = null;
    if (stimKind === 'tumblingE' && typeof renderTumblingE === 'function') {
      renderFn = renderTumblingE;
    } else if (stimKind === 'landoltC_8afc_iso'
               && typeof renderLandoltC8afcIso === 'function') {
      renderFn = renderLandoltC8afcIso;
    } else if ((stimKind === 'landoltC' || stimKind === 'landoltC_4afc_custom')
               && typeof renderLandoltC4afcCustom === 'function') {
      renderFn = renderLandoltC4afcCustom;
    } else if (stimKind === 'landoltC' && typeof renderLandoltC === 'function') {
      renderFn = renderLandoltC;
    } else {
      return null;
    }

    // Audit A5.2 — pick the orientation set that matches the stimulus :
    //   8-AFC ISO Landolt → ORIENTATIONS_8 (cardinals + 4 diagonals)
    //   everything else   → ORIENTATIONS_4 (cardinals only)
    // Caller can override via reference.candidateSet (preferred when
    // available, since stimulusGenerator now propagates it).
    var orientations;
    if (Array.isArray(reference.candidateSet)
        && (reference.candidateSet.length === 4 || reference.candidateSet.length === 8)) {
      orientations = reference.candidateSet.slice();
    } else if (stimKind === 'landoltC_8afc_iso') {
      orientations = ORIENTATIONS_8.slice();
    } else {
      orientations = ORIENTATIONS_4.slice();
    }

    // Audit A5.2 — match true orientation including diagonals
    // (e.g. 'C-up-right'). Try the LONGEST match first, otherwise
    // 'right' would gobble 'up-right'.
    var trueLetterStr = reference.trueLetter || '';
    var m = /-(up-right|up-left|down-right|down-left|right|left|up|down)/.exec(trueLetterStr);
    var trueOrient = m ? m[1] : (orientations[0] || 'right');
    var trueIdx = orientations.indexOf(trueOrient);
    if (trueIdx < 0) trueIdx = 0;

    // Render the oriented templates (same canvas size, no resize needed).
    var w = reference.w, h = reference.h;
    var templates = [];
    for (var i = 0; i < orientations.length; i++) {
      var stim = renderFn(orientations[i], reference.dxRetMm, reference.fEyeMm, reference.logmar);
      if (!stim || !stim.data || stim.w !== w || stim.h !== h) {
        templates.push(null);
        continue;
      }
      templates.push(toDarkness(stim.data, w, h));
    }

    var testDark = toDarkness(test.data, w, h);
    var acuity = (typeof acuityFeatures === 'function') ? acuityFeatures(reference.logmar) : null;
    var fCenter = (acuity && Number.isFinite(acuity.fcrit)) ? acuity.fcrit : 15;
    var sigmas = dogSigmasForAcuity(reference.ppd, fCenter);
    var sigmaSmall = sigmas.sigmaSmall, sigmaLarge = sigmas.sigmaLarge;
    var testFilt = dogFilter(testDark, w, h, sigmaSmall, sigmaLarge);

    // ──────────────────────────────────────────────────────────────────
    //  Audit A8.1 (2026-05-02) — Mean-template centering.
    //
    //  Problem (root cause of pTrue ≈ 0.20 on clean 8-AFC ISO image) :
    //  the 8 oriented Landolt templates share ~80 % of their pixels
    //  (white background + the C ring itself). Only the ~23° gap
    //  rotates between orientations. Pearson correlation on the full
    //  image is dominated by the common pattern, so even a perfect
    //  noise-free test gives sims that are tight (e.g. all in
    //  [0.85, 0.97]) and softmax dilutes pTrue across the 8 candidates.
    //
    //  Fix : subtract the mean filtered template from BOTH the test and
    //  each candidate before computing similarity. This isolates the
    //  discriminative high-spatial-frequency content (the gap region).
    //  Effect : on a clean image, sims now span [-0.05, 0.95] instead
    //  of [0.85, 0.97], and pTrue rises from ≈ 0.20 to ≈ 0.85-0.95.
    //
    //  This generalises trivially to 4-AFC and to Tumbling-E.
    // ──────────────────────────────────────────────────────────────────
    var nPx = testFilt.length;
    var filteredTemplates = new Array(orientations.length);
    var meanFilt = new Float64Array(nPx);
    var nValidT = 0;
    for (var kk = 0; kk < orientations.length; kk++) {
      var t0 = templates[kk];
      if (!t0) { filteredTemplates[kk] = null; continue; }
      var tF = dogFilter(t0, w, h, sigmaSmall, sigmaLarge);
      filteredTemplates[kk] = tF;
      for (var pp = 0; pp < nPx; pp++) meanFilt[pp] += tF[pp];
      nValidT++;
    }
    if (nValidT > 0) {
      for (var pp2 = 0; pp2 < nPx; pp2++) meanFilt[pp2] /= nValidT;
    }
    // Centred test = test minus the mean template (aligned in DoG space).
    var testCentered = new Float64Array(nPx);
    for (var pp3 = 0; pp3 < nPx; pp3++) testCentered[pp3] = testFilt[pp3] - meanFilt[pp3];

    var sims = new Array(orientations.length);
    for (var k = 0; k < orientations.length; k++) {
      var tFilt = filteredTemplates[k];
      if (!tFilt) { sims[k] = 0; continue; }
      // Centre this template too, then Pearson against centred test.
      var tCentered = new Float64Array(nPx);
      for (var pp4 = 0; pp4 < nPx; pp4++) tCentered[pp4] = tFilt[pp4] - meanFilt[pp4];
      var s = pearsonFiltered(testCentered, tCentered);
      sims[k] = Number.isFinite(s) ? s : 0;
    }

    // Audit A8.1 — adaptive beta. With mean-centering, the dynamic
    // range of sims is now [-1, +1] instead of [+0.85, +0.97]. A higher
    // beta is appropriate to give well-calibrated probabilities (i.e.,
    // pTrue ≈ 0.95 on a perfect render, ≈ 0.5 on a half-degraded one).
    // For 8-AFC : default beta 8.0 ; for 4-AFC : 6.0 (legacy default).
    var defaultBeta = (orientations.length >= 8) ? 8.0 : 6.0;
    var beta = Number.isFinite(options.beta) ? options.beta : defaultBeta;
    var maxSim = -Infinity;
    for (var s1 = 0; s1 < sims.length; s1++) if (sims[s1] > maxSim) maxSim = sims[s1];
    var exps = new Array(sims.length), sumExp = 0;
    for (var s2 = 0; s2 < sims.length; s2++) {
      exps[s2] = Math.exp(beta * (sims[s2] - maxSim));
      sumExp += exps[s2];
    }
    var probs = new Array(sims.length);
    for (var s3 = 0; s3 < sims.length; s3++) probs[s3] = exps[s3] / sumExp;

    var maxOther = -Infinity;
    for (var s4 = 0; s4 < sims.length; s4++) {
      if (s4 === trueIdx) continue;
      if (sims[s4] > maxOther) maxOther = sims[s4];
    }
    var margin = sims[trueIdx] - maxOther;

    // Top-1 prediction
    var top1 = 0;
    for (var s5 = 1; s5 < sims.length; s5++) if (sims[s5] > sims[top1]) top1 = s5;
    var confused = (top1 !== trueIdx)
      ? [{ letter: trueOrient, predicted: orientations[top1] }]
      : [];

    return {
      psPerLetter:        [probs[trueIdx]],
      marginPerLetter:    [margin],
      topologyPerLetter:  [1.0],   // orientation tasks don't use letter-topology
      holesPerLetter:     [NaN],
      minMargin:          margin,
      meanMargin:         margin,
      probsMatrix:        [probs],
      confusedLetters:    confused,
      sigmaSmall:         sigmaSmall,
      sigmaLarge:         sigmaLarge,
      // Audit A5.2 — these reflect the orientation set ACTUALLY used
      // (4 or 8) instead of the legacy hardcoded 4.
      candidateLetters:   orientations.slice(),
      nChoices:           orientations.length,
      nDisplayed:         1,
      trueText:           trueOrient,
      // Audit P4β.1 (initial) — orientation observer uses the same renderer
      // as the displayed stimulus (renderFn picked above by stimKind).
      // Audit 2026-05-05 (external Claude Opus review) — UNCONDITIONALLY
      // setting templateMatchesStimulusRenderer to true bypassed audit N.5
      // for Tumbling-E / Landolt-C entirely. A stimulus rendered with a
      // future renderer (or a wrong-path renderer) would propagate as
      // « match=true » all the way to predictCalibratedScore, falsifying
      // the gate.
      //
      // New : the orientation observer now COMPUTES the flag by rendering
      // a probe template via the chosen renderFn at trial dimensions, and
      // comparing its renderingPath to reference.renderingPath. The flag is :
      //   - true  : both paths exist and match
      //   - false : both paths exist and differ (mismatch caught)
      //   - null  : at least one path is missing (cannot conclude)
      rendererUsed:                   stimKind,
      templateStimulusKind:           stimKind,
      templateMatchesStimulusRenderer: (function () {
        var refPath = reference.renderingPath || reference.templateRenderingPath || null;
        if (!refPath) return null;
        // Probe : render one orientation through the picked renderFn.
        var probe;
        try {
          probe = renderFn(orientations[0],
                           reference.dxRetMm, reference.fEyeMm,
                           reference.logmar);
        } catch (e) { return null; }
        var probePath = (probe && (probe.renderingPath
                                || probe.templateRenderingPath)) || null;
        if (!probePath) return null;
        // Family-prefix match (same convention as letter observer).
        function _fam(p) {
          var s = String(p);
          if (s.indexOf('sloanlike_font_outline') === 0)  return 'sloanlike_font';
          if (s.indexOf('sloan_like_vector')      === 0)  return 'analytical_vector';
          if (s.indexOf('sloan_vector_iso')       === 0)  return 'analytical_vector';
          if (s.indexOf('etdrs_sloan_vector')     === 0)  return 'analytical_vector';
          if (s.indexOf('letters_ehonc_vector')   === 0)  return 'analytical_vector';
          if (s.indexOf('tumblingE')              !== -1) return 'orientation_native';
          if (s.indexOf('landoltC')               !== -1) return 'orientation_native';
          if (s.indexOf('legacy_font')            === 0)  return 'legacy';
          return s;
        }
        return _fam(refPath) === _fam(probePath);
      })(),
      mode:               'orientation-observer-v1'
    };
  }

  var g = (typeof window !== "undefined") ? window : globalThis;
  g.runTemplateObserver = runTemplateObserver;
  g.runOrientationObserver = runOrientationObserver;
  g.findLetterRegions = findLetterRegions;
  g.toDarkness = toDarkness;
  g.dogSigmasForAcuity = dogSigmasForAcuity;
  g.templateObserverLetters = EHONC_LETTERS;
  g.templateObserverSloan = SLOAN_LETTERS;
  g.orientationLabels = ORIENTATIONS;
})();
