// src/render/readabilityVsMtfChart.js
//
// READABILITY vs MTF THROUGH-FOCUS CHART
// Combines MTFa (from TF rows) and per-cell readability (from matrix cells)
// with mini letter images (subCanvases from matrix cell cache) along the
// readability curve.
//
// Data sources :
//   APP.appState.tf.results[i].tfRows[]  — dense vergence MTF curve
//   APP.uiState.matrixCellMap[]          — sparse vergence readability per pupil
//   APP.cache.matrixCell.optotype        — cached letter sub-canvases
//
// Exports : window.renderReadabilityVsMtfPanel(container, pupil, results, cfg, implantMap)

(function () {
  "use strict";

  // ─────────────────────────────────────────────────────────────────────
  //   Helpers
  // ─────────────────────────────────────────────────────────────────────

  /** Color palette for implant overlay. */
  var IMPLANT_COLORS = [
    '#185FA5', '#D85A30', '#1D9E75', '#7F77DD',
    '#B45309', '#C2410C', '#0E7490', '#7E22CE'
  ];

  function _colorFor(idx) {
    return IMPLANT_COLORS[idx % IMPLANT_COLORS.length];
  }

  /** Clinical colour code for a 0..100 readability score, matching the
   *  optotype-matrix badge convention (score >= 80 green, >= 60 amber,
   *  else red). Falls back to a neutral grey when the score is NaN. */
  function _scoreColor(score) {
    if (!Number.isFinite(score)) return '#94a3b8';
    if (score >= 80) return '#15803d';   // green  : high readability
    if (score >= 60) return '#b45309';   // amber  : marginal
    return '#b91c1c';                    // red    : poor readability
  }

  /** Find the indices into matrixCellMap for a given (implant, pupil).
   *  The matrix cell stores pupil via cell.ckBase.pupil (not cell.pupil),
   *  with cell.pupilR (radius) as fallback. */
  function _cellPupilMm(c) {
    if (c.ckBase && Number.isFinite(c.ckBase.pupil)) return c.ckBase.pupil;
    if (Number.isFinite(c.pupil)) return c.pupil;
    if (Number.isFinite(c.pupilR)) return c.pupilR * 2;
    return NaN;
  }
  function _cellImplantId(c) {
    return (c.ckBase && c.ckBase.impId) ? c.ckBase.impId : null;
  }
  /**
   * Find cells matching (pupil, implantId). Match implant by string id via
   * cell.ckBase.impId — NOT by numeric index, because the per-pupil-filtered
   * idx differs from the global resIdx (this was a bug where only pupil 2mm
   * matched by accident at idx=0).
   * implantId can be null → match all implants for that pupil.
   */
  function _matrixCellsFor(pupil, implantId) {
    if (typeof APP === 'undefined' || !APP.uiState || !APP.uiState.matrixCellMap) return [];
    var pupTol = 0.10;
    var cells = [];
    for (var i = 0; i < APP.uiState.matrixCellMap.length; i++) {
      var c = APP.uiState.matrixCellMap[i];
      var cp = _cellPupilMm(c);
      if (!Number.isFinite(cp) || Math.abs(cp - pupil) > pupTol) continue;
      if (implantId != null) {
        var cid = _cellImplantId(c);
        if (cid !== implantId) continue;
      }
      cells.push(c);
    }
    return cells;
  }

  /** Convert a matrix subCanvas into a small data URL (resized down).
   *  When `borderColor` is provided, draws a thin colored border around
   *  the white background — used to carry the IMPLANT identity on
   *  multi-implant Reading TF charts.
   *  `scores` is an optional object:
   *    { readabilityScore: "73",   readabilityColor: "#15803d",
   *      qualityScore:     "84",   qualityColor:     "#b45309" }
   *  Convention follows the optotype matrix:
   *    - bottom-RIGHT = readability (green/amber/red by clinical thresh.)
   *    - bottom-LEFT  = quality
   *  The border carries the implant identity, the digit colours carry the
   *  score quality — they are intentionally different sources.
   *  Both labels can be undefined; only the provided ones are drawn. */
  function _canvasToDataUrl(srcCanvas, targetW, targetH, borderColor, scores) {
    if (!srcCanvas || !srcCanvas.width || !srcCanvas.height) return null;
    var c = document.createElement('canvas');
    c.width = targetW; c.height = targetH;
    var ctx = c.getContext('2d');
    if (!ctx) return null;
    // White background then draw scaled
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetW, targetH);
    // Aspect-preserving fit (leave 2 px inset when a border is drawn so
    // the optotype doesn't kiss the colored frame)
    var pad = borderColor ? 2 : 0;
    var srcAR = srcCanvas.width / srcCanvas.height;
    var availW = targetW - 2 * pad, availH = targetH - 2 * pad;
    var dstAR = availW / availH;
    var dw, dh;
    if (srcAR > dstAR) { dw = availW; dh = dw / srcAR; }
    else                { dh = availH; dw = dh * srcAR; }
    var dx = pad + (availW - dw) / 2, dy = pad + (availH - dh) / 2;
    try { ctx.drawImage(srcCanvas, dx, dy, dw, dh); }
    catch (e) { return null; }
    if (borderColor) {
      ctx.lineWidth = 2;
      ctx.strokeStyle = borderColor;
      // Inset by 1 px so the stroke stays inside the canvas bounds.
      ctx.strokeRect(1, 1, targetW - 2, targetH - 2);
    }
    // Score badges with a thin white halo so they stay readable against
    // a dim optotype. Digit colours are decoupled from the border:
    //   bottom-RIGHT = readability (green/amber/red by score)
    //   bottom-LEFT  = quality     (green/amber/red by score)
    // Defaults to dark grey if no per-score colour is provided.
    if (scores) {
      ctx.font = 'bold 12px sans-serif';
      ctx.textBaseline = 'bottom';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(255,255,255,0.95)';
      var bottomY = targetH - 3;
      if (scores.readabilityScore) {
        ctx.textAlign = 'right';
        var rx = targetW - 4;
        ctx.strokeText(scores.readabilityScore, rx, bottomY);
        ctx.fillStyle = scores.readabilityColor || '#374151';
        ctx.fillText(scores.readabilityScore, rx, bottomY);
      }
      if (scores.qualityScore) {
        ctx.textAlign = 'left';
        var lx = 4;
        ctx.strokeText(scores.qualityScore, lx, bottomY);
        ctx.fillStyle = scores.qualityColor || '#374151';
        ctx.fillText(scores.qualityScore, lx, bottomY);
      }
    }
    try { return c.toDataURL('image/png'); }
    catch (e) { return null; }
  }

  // ─────────────────────────────────────────────────────────────────────
  //   Read current toolbar state (correction mode + implant filter)
  // ─────────────────────────────────────────────────────────────────────
  function _selectedMode() {
    var btn = document.querySelector('#readingTFFilters .rtf-mode.active');
    return (btn && btn.getAttribute('data-mode')) || 'base';
  }
  /** 'heuristic' (default) or 'calibrated'. Driven by the GLOBAL
   *  calibration toggle (the same banner that controls the matrix), so
   *  the two views stay in sync — no local Heuristic/Calibrated buttons.
   *
   *  GPT10-P2.2 (round-12 GPT-5.5 audit, 2026-05-08) — the previous
   *  comment said "Falls back to heuristic per-cell when
   *  scoreCalibrated is NaN", but the runtime is STRICT in both
   *  Reading-TF and VA paths : in calibrated chart mode, cells where
   *  scoreCalibrated is NaN are emitted as gaps (Plotly breaks the
   *  line at NaN) rather than silently substituting heuristic. The
   *  legend tracks the eligibility ratio so the surgeon sees that
   *  some cells are missing.
   */
  function _selectedScoreSource() {
    try {
      if (typeof window !== 'undefined' && window.calibrationTool
          && typeof window.calibrationTool.getCalibrationToggle === 'function'
          && window.calibrationTool.getCalibrationToggle()) {
        return 'calibrated';
      }
    } catch (e) { /* fall through */ }
    return 'heuristic';
  }
  /** True when at least one matrix cell carries a calibrated score —
   *  used to enable/disable the "Calibrated" button. */
  function _calibratedAvailable() {
    if (!(APP && APP.uiState && APP.uiState.matrixCellMap)) return false;
    var cells = APP.uiState.matrixCellMap;
    for (var i = 0; i < cells.length; i++) {
      var iq = cells[i] && cells[i]._iq;
      if (iq && Number.isFinite(iq.scoreCalibrated)) return true;
    }
    return false;
  }
  function _isImplantEnabled(implantId) {
    if (!implantId) return true;
    var box = document.querySelector('#readingTFImplantToggles input[data-impid="' + cssEscape(implantId) + '"]');
    if (!box) return true; // toolbar not built yet → don't filter
    return !!box.checked;
  }
  function cssEscape(s) {
    // Minimal CSS attribute-selector escape for ids that may contain dots/spaces.
    return String(s).replace(/(["\\])/g, '\\$1');
  }

  /** Pick the tfRows for the requested correction mode.
   *
   *  Audit 2026-05-06 (S1.10 — GPT-5.5 software audit) — STRICT mode.
   *  Previous behaviour : silently fell back to result.tfRows (base mode)
   *  when an explicit mode (toric, hoa, perfect) had no tfRows. The MTFa
   *  curve from base would then be plotted on a panel labelled « Toric »
   *  without any warning, while the matrix cells (filtered by
   *  selectedMode) genuinely came from the requested mode → mismatched
   *  comparison.
   *
   *  New behaviour : when an explicit mode is requested but its tfRows
   *  are missing, return null (caller must surface « mode data
   *  unavailable »). Only mode === 'base' or undefined falls back to
   *  result.tfRows.
   *
   *  Convention : caller may opt into legacy fallback via
   *  opts.allowBaseFallback === true.
   */
  function _tfRowsForMode(result, mode, opts) {
    if (!result) return null;
    opts = opts || {};
    if (mode === 'toric') {
      if (result.toric && result.toric.tfRows) return result.toric.tfRows;
      if (opts.allowBaseFallback) return result.tfRows || null;
      return null;
    }
    if (mode === 'hoa') {
      if (result.hoa && result.hoa.tfRows) return result.hoa.tfRows;
      if (opts.allowBaseFallback) return result.tfRows || null;
      return null;
    }
    if (mode === 'perfect') {
      if (result.perfect && result.perfect.tfRows) return result.perfect.tfRows;
      if (opts.allowBaseFallback) return result.tfRows || null;
      return null;
    }
    // mode === 'base' or undefined → return base
    return result.tfRows || null;
  }

  // ─────────────────────────────────────────────────────────────────────
  //   Main : renderReadabilityVsMtfPanel
  // ─────────────────────────────────────────────────────────────────────

  function renderReadabilityVsMtfPanel(container, pupil, results, cfg, implantMap) {
    var wrapper = document.createElement('div');
    wrapper.style.cssText = 'border:1px solid #e5e7eb;border-radius:6px;padding:12px;margin-bottom:18px;background:#fafafa;';
    container.appendChild(wrapper);

    var titleDiv = document.createElement('div');
    titleDiv.style.cssText = 'font-size:0.85em;font-weight:600;color:#0f3460;margin-bottom:8px;';
    titleDiv.textContent = 'Readability vs MTF — pupil ' + pupil.toFixed(1) + ' mm';
    wrapper.appendChild(titleDiv);

    var chartDiv = document.createElement('div');
    chartDiv.style.cssText = 'width:100%;min-height:380px;';
    wrapper.appendChild(chartDiv);

    var traces = [];
    var layoutImages = [];
    var anyImplant = false;
    var allXs = [];

    var pupilResults = (results || []).filter(function (r) {
      return r && Math.abs(r.pupil - pupil) < 0.10;
    });

    // Debug — log what we found, helpful when curves don't appear
    if (typeof console !== 'undefined' && console.info) {
      var totalCells = (APP && APP.uiState && APP.uiState.matrixCellMap)
        ? APP.uiState.matrixCellMap.length : 0;
      // Distinct pupils in the matrix
      var distinctPupils = new Set();
      if (APP && APP.uiState && APP.uiState.matrixCellMap) {
        APP.uiState.matrixCellMap.forEach(function(c) {
          var p = _cellPupilMm(c);
          if (Number.isFinite(p)) distinctPupils.add(parseFloat(p.toFixed(2)));
        });
      }
      var distinctImpIds = new Set();
      if (APP && APP.uiState && APP.uiState.matrixCellMap) {
        APP.uiState.matrixCellMap.forEach(function(c) {
          var iid = _cellImplantId(c);
          if (iid) distinctImpIds.add(iid);
        });
      }
      var resultIds = pupilResults.map(function(r){ return r.implantId; });
      console.info('[readabilityVsMtfPanel] pupil=' + pupil.toFixed(2)
        + ' pupilResults=' + pupilResults.length
        + ' totalMatrixCells=' + totalCells
        + ' matrixDistinctPupils=' + JSON.stringify(Array.from(distinctPupils).sort())
        + ' matrixImpIds=' + JSON.stringify(Array.from(distinctImpIds))
        + ' resultImpIds=' + JSON.stringify(resultIds));
    }

    var anyReadabilityCurve = false;
    var anyMtfCurve = false;

    var selectedMode = _selectedMode();
    var scoreSource  = _selectedScoreSource();   // 'heuristic' | 'calibrated'

    pupilResults.forEach(function (result, idx) {
      var implantId = result.implantId;
      // Honour the implant checkboxes — skip implants the user has unchecked.
      if (!_isImplantEnabled(implantId)) return;
      anyImplant = true;
      var implant = implantMap && implantMap[implantId];
      var implantName = (result.implantName || (implant && implant.name) || ('Implant ' + (idx + 1)));
      var implantColor = (implant && implant.color) || _colorFor(idx);
      // v9.3 — Per-implant colour for BOTH metrics so multi-implant charts
      // stay readable. MTFa = dotted, Readability = solid: shape carries
      // the metric identity, colour carries the implant identity.
      var COLOR_MTF  = implantColor;
      var COLOR_READ = implantColor;

      // ── MTFa from tfRows (dense) ────────────────────────────────────
      // The MTFa source depends on the selected correction mode (Std,
      // Toric, T+HOA, Perfect) — falls back to base if the mode isn't
      // available on this entry.
      var modeRows = _tfRowsForMode(result, selectedMode);

      // Round 3.2 audit follow-up — predicted VA through-focus.
      // Uses the published predictVAfromMTFa(mtfa) lookup table
      // (Alarcon et al. / Ruiz-Alcocer et al.) → logMAR estimate at
      // each vergence. Renders on a SECONDARY y-axis (reversed) so
      // small logMAR (= better VA) plots at the top, alongside the
      // R-score curve. Off by default (legendonly).
      var showVA = true;
      try {
        var _vaCb = document.getElementById('readingTFShowVA');
        if (_vaCb && typeof _vaCb.checked === 'boolean') showVA = _vaCb.checked;
      } catch (e) { showVA = false; }
      if (modeRows && modeRows.length && typeof predictVAfromMTFa === 'function') {
        // Trace 1 — Alarcon reference (mono-feature, MTFa-only baseline)
        var xsVA = modeRows.map(function (r) { return r.vergence; });
        var ysAlarcon = modeRows.map(function (r) {
          var v = predictVAfromMTFa(r.mtfa);
          return (v && Number.isFinite(v.logMAR)) ? v.logMAR : NaN;
        });
        traces.push({
          x: xsVA, y: ysAlarcon,
          name: implantName + ' — VA Alarcon (MTFa-only ref)',
          mode: 'lines',
          line: { color: COLOR_MTF, width: 1.4, dash: 'dot' },
          yaxis: 'y2',
          hovertemplate: implantName + ' Alarcon ref<br>Vergence: %{x:.2f} D<br>logMAR ≈ %{y:.2f}<extra></extra>',
          legendgroup: 'g' + idx,
          showlegend: true,
          visible: showVA ? true : 'legendonly'
        });

        // Audit 2026-05-06 (S1.9 — GPT-5.5 software audit) — DEAD CODE
        // REMOVED. The previous VA_AIOLSCI block was placed BEFORE
        // `var cells = _matrixCellsFor(...)` (declared further down at
        // line ~420). Due to JavaScript `var` hoisting, `cells` was
        // `undefined` at this point ; the guard `cells && cells.length`
        // was always false, so the trace was never drawn. Moved below
        // (after the cells filtering completes) to make it actually
        // reachable.

        // Round 4.3 — VA threshold sweep (audit-recommended P2 metric).
        // VA(D) = logMAR such that R(D, logMAR) = criterion. Computed
        // out-of-band by the "VA threshold sweep" button which stores
        // the result on result._vaSweep.{curve, criterion, ...}.
        if (result._vaSweep && result._vaSweep.curve && result._vaSweep.curve.length) {
          var sw = result._vaSweep;
          var xsTh = [], ysTh = [], hovers = [];
          for (var iSw = 0; iSw < sw.curve.length; iSw++) {
            var pt = sw.curve[iSw];
            if (Number.isFinite(pt.predictedLogMAR)) {
              xsTh.push(pt.vergence);
              ysTh.push(pt.predictedLogMAR);
              hovers.push(pt.bracketed ? '' : ' (clamped)');
            }
          }
          if (xsTh.length) {
            traces.push({
              x: xsTh, y: ysTh,
              name: implantName + ' — VA threshold sweep (R=' + sw.criterion + ')',
              mode: 'lines+markers',
              line: { color: COLOR_READ, width: 2.5, dash: 'solid' },
              marker: { color: COLOR_READ, size: 8, symbol: 'star' },
              yaxis: 'y2',
              customdata: hovers,
              hovertemplate: implantName + ' VA threshold (R=' + sw.criterion + ')'
                + '<br>Vergence: %{x:.2f} D<br>logMAR = %{y:.2f}%{customdata}<extra></extra>',
              legendgroup: 'g' + idx,
              showlegend: true,
              visible: showVA ? true : 'legendonly'
            });
          }
        }
      }
      // Visibility honours the "Show MTFa" toggle on the Reading TF tab.
      // If the checkbox is unchecked, the trace is added with visible:'legendonly'
      // so the user can re-enable it from Plotly's legend without re-rendering.
      var showMtfa = true;
      try {
        var _cb = document.getElementById('readingTFShowMTFa');
        if (_cb && typeof _cb.checked === 'boolean') showMtfa = _cb.checked;
      } catch (e) { /* default true */ }
      if (modeRows && modeRows.length) {
        anyMtfCurve = true;
        var xs = modeRows.map(function (r) { return r.vergence; });
        var ys = modeRows.map(function (r) {
          return Number.isFinite(r.mtfa) ? Math.max(0, Math.min(1, r.mtfa)) : NaN;
        });
        for (var k = 0; k < xs.length; k++) allXs.push(xs[k]);
        traces.push({
          x: xs, y: ys,
          name: implantName + ' — MTFa',
          mode: 'lines',
          line: { color: COLOR_MTF, width: 1.8, dash: 'dot' },
          hovertemplate: implantName + ' MTFa<br>Vergence: %{x:.2f} D<br>MTFa: %{y:.3f}<extra></extra>',
          legendgroup: 'g' + idx,
          showlegend: true,
          visible: showMtfa ? true : 'legendonly'
        });
      }

      // ── Readability from matrix cells (sparse, has letter images) ───
      var cells = _matrixCellsFor(pupil, implantId);
      // 1) Filter by the selected correction mode. Cells carry
      //    modeKey: 'base' | 'toric' | 'hoa' | 'perfect'.
      cells = cells.filter(function (c) { return c.modeKey === selectedMode; });
      // 2) Single stimulus kind — when the user enables several stimuli
      //    (EHONC + Sloan + ETDRS + …), every vergence column appears
      //    once per kind. Without this filter the readability trace would
      //    visit each (vergence, kind) combination and draw a zig-zag.
      var firstStimKind = null;
      for (var _ck = 0; _ck < cells.length; _ck++) {
        if (cells[_ck].letter && cells[_ck].letter.kind) { firstStimKind = cells[_ck].letter.kind; break; }
      }
      if (firstStimKind) {
        cells = cells.filter(function (c) {
          return (c.letter && c.letter.kind) === firstStimKind;
        });
      }
      // 3) De-duplicate by vergence (keep first occurrence) — defensive
      var _seenV = Object.create(null);
      cells = cells.filter(function (c) {
        var k = (Math.round(c.vergence * 1000) / 1000).toString();
        if (_seenV[k]) return false;
        _seenV[k] = true;
        return true;
      });

      // Audit 2026-05-06 (S1.9 — GPT-5.5 software audit) — VA_AIOLSCI
      // trace, MOVED HERE from above (was dead code due to var hoisting).
      // VA_AIOLSCI is the multi-feature, Q-aware novel metric : it
      // combines per-cell MTFa (from tfRows aligned by vergence), an
      // R-score, and a Q-factor.
      //
      // G-P1.2 (GPT-5.5 audit 2026-05-06) — the previous version forced
      // iq.scoreHeuristic as the R input regardless of the toggle, then
      // labelled the curve "VA AIOLSCI (multi-feature)" without telling
      // the surgeon which R was used. In strict-calibrated mode this
      // could surface as a "calibrated dashboard" curve secretly fed by
      // heuristic R. Fix : honour the active scoreSource, fall through
      // to NaN when calibrated R is unavailable in strict mode, and
      // expose the source in the legend label.
      if (typeof predictVA_AIOLSCI === 'function' && cells && cells.length) {
        var tfMap = {};
        modeRows.forEach(function (r) { tfMap[r.vergence.toFixed(3)] = r.mtfa; });
        var xsAi = [], ysAi = [];
        var nVAcal = 0, nVAheu = 0, nVAna = 0;
        var nQcal = 0, nQheu = 0, nQassumed = 0;
        cells.forEach(function (cell) {
          var iq = cell._iq;
          if (!iq) return;
          var mtfaCell = tfMap[cell.vergence.toFixed(3)];
          if (!Number.isFinite(mtfaCell)) return;
          // GPT10-P1.2 (round-12 GPT-5.5 audit, 2026-05-08) — pick the
          // Q factor by the SAME provenance as R. Round 12 flagged
          // that the previous code preferred qualityFactorCalibrated
          // even when the chart's active source is heuristic, mixing
          // R=heuristic with Q=calibrated and silently labelling only
          // R. We now select by `scoreSource`, fall back to derive
          // from the matching qualityScore/scoreScale ratio, and
          // expose `qF=assumed` as a separate counter (no silent
          // qF=1.0).
          // GPT11-P1.3 + GPT12-P1.3 (rounds 13/14 GPT-5.5 audit) —
          // strict Q-blocked policy. Round 13 added a guard against
          // consuming qualityFactorCalibrated when qScoreStatus is
          // blocked_*. Round 14 flagged that the round-13 fallback
          // (qF=1.0 with `assumed_q_blocked` tag) was still
          // optimistic : it visually matched a perfect-quality
          // assumption, while the actual clinical signal was that
          // the Q model couldn't apply. The new policy :
          //   • prefer qualityFactorHeuristic (or the heuristic
          //     ratio) as a documented fallback ;
          //   • only use qF=1.0 if NEITHER calibrated nor heuristic
          //     Q-factor is available.
          var _qBlocked_va = (typeof iq.qScoreStatus === 'string'
                              && /^blocked_/.test(iq.qScoreStatus));
          var qF = NaN;
          var qSrc = 'unavailable';
          if (scoreSource === 'calibrated') {
            if (!_qBlocked_va && Number.isFinite(iq.qualityFactorCalibrated)) {
              qF = iq.qualityFactorCalibrated; qSrc = 'calibrated'; nQcal++;
            } else if (!_qBlocked_va && Number.isFinite(iq.qualityScoreCalibrated)
                    && Number.isFinite(iq.scoreCalibrated) && iq.scoreCalibrated > 0) {
              qF = Math.min(1, iq.qualityScoreCalibrated / iq.scoreCalibrated);
              qSrc = 'calibrated'; nQcal++;
            } else if (_qBlocked_va && Number.isFinite(iq.qualityFactorHeuristic)) {
              // Q-domain blocked → fall back to heuristic with
              // explicit tag instead of qF=1.0.
              qF = iq.qualityFactorHeuristic;
              qSrc = 'heuristic_q_fallback_q_blocked';
              nQheu++;
            } else if (_qBlocked_va && Number.isFinite(iq.qualityScoreHeuristic)
                    && Number.isFinite(iq.scoreHeuristic) && iq.scoreHeuristic > 0) {
              qF = Math.min(1, iq.qualityScoreHeuristic / iq.scoreHeuristic);
              qSrc = 'heuristic_q_fallback_q_blocked';
              nQheu++;
            } else {
              qF = 1.0; qSrc = _qBlocked_va ? 'assumed_q_blocked' : 'assumed';
              nQassumed++;
            }
          } else {
            // heuristic mode — match Q provenance to R provenance.
            if (Number.isFinite(iq.qualityFactorHeuristic)) {
              qF = iq.qualityFactorHeuristic; qSrc = 'heuristic'; nQheu++;
            } else if (Number.isFinite(iq.qualityScoreHeuristic)
                    && Number.isFinite(iq.scoreHeuristic) && iq.scoreHeuristic > 0) {
              qF = Math.min(1, iq.qualityScoreHeuristic / iq.scoreHeuristic);
              qSrc = 'heuristic'; nQheu++;
            } else {
              qF = 1.0; qSrc = 'assumed'; nQassumed++;
            }
          }
          // Surface the per-cell Q provenance for downstream tooltips
          // and CSV exports — never silently assume 1.0 again.
          try { iq._lastVAQfSource = qSrc; } catch (_e) {}
          // G-P1.2 + GPT9-P1.1 (round-11 GPT-5.5 audit, 2026-05-08) —
          // pick R according to the active toggle, using the FINAL
          // post-cap value (iq.score) NOT iq.scoreCalibrated raw.
          // Round 11 reproduced live a cell with scoreCalibrated=90
          // and technicalCap.factor=0.5 producing rForVA=90 → VA
          // computed from a R that's twice the clinical R_final=45.
          // We delegate to scoreStatusHelpers.getFinalRScore which
          // implements the canonical contract.
          var rForVA = NaN;
          var _ssH_va = (typeof window !== 'undefined') ? window.scoreStatusHelpers
            : (typeof scoreStatusHelpers !== 'undefined') ? scoreStatusHelpers
            : null;
          if (_ssH_va && _ssH_va.getFinalRScore) {
            rForVA = _ssH_va.getFinalRScore(iq, scoreSource);
            if (Number.isFinite(rForVA)) {
              if (scoreSource === 'calibrated') nVAcal++; else nVAheu++;
            } else {
              nVAna++;
              return;
            }
          } else {
            // Helper unavailable — emergency fallback : compute the
            // capped score locally (mirror imageQuality.js formula).
            if (scoreSource === 'calibrated') {
              if (Number.isFinite(iq.scoreCalibrated)) {
                var _f = (iq.technicalCap && Number.isFinite(iq.technicalCap.factor))
                  ? iq.technicalCap.factor : 1;
                rForVA = Math.max(0, Math.min(100, iq.scoreCalibrated * _f));
                nVAcal++;
              } else { nVAna++; return; }
            } else {
              if (Number.isFinite(iq.scoreHeuristic)) { rForVA = iq.scoreHeuristic; nVAheu++; }
              else { nVAna++; return; }
            }
          }
          var pred = predictVA_AIOLSCI({
            mtfa: mtfaCell,
            rScore: rForVA,
            qFactor: qF
          });
          if (pred && Number.isFinite(pred.logMAR)) {
            xsAi.push(cell.vergence);
            ysAi.push(pred.logMAR);
          }
        });
        if (xsAi.length) {
          // G-P1.2 + GPT10-P1.2 — surface BOTH R and Q provenance in
          // the curve label. Round 12 flagged that the previous label
          // surfaced only R, so a chart with R=heuristic + Q=calibrated
          // (or Q=assumed=1.0) was indistinguishable from a fully-
          // heuristic curve. We now emit "R=…, Q=…" with the count of
          // assumed cells when relevant.
          var qLabel;
          if (nQassumed > 0 && (nQcal + nQheu) === 0) {
            qLabel = 'Q=assumed';
          } else if (nQassumed > 0) {
            qLabel = (nQcal > 0 ? 'Q=calibrated' : 'Q=heuristic')
                   + ' (' + nQassumed + ' assumed)';
          } else if (nQcal > 0 && nQheu === 0) {
            qLabel = 'Q=calibrated';
          } else if (nQheu > 0 && nQcal === 0) {
            qLabel = 'Q=heuristic';
          } else {
            qLabel = 'Q=mixed';
          }
          var vaSrcLabel = (scoreSource === 'calibrated')
            ? 'R=calibrated · ' + nVAcal + '/' + (nVAcal + nVAna) + ' eligible, ' + qLabel
            : 'R=heuristic, ' + qLabel;
          traces.push({
            x: xsAi, y: ysAi,
            name: implantName + ' — VA AIOLSCI (' + vaSrcLabel + ')',
            mode: 'lines+markers',
            line: { color: COLOR_READ, width: 2, dash: 'dashdot' },
            marker: { color: COLOR_READ, size: 6, symbol: 'diamond' },
            yaxis: 'y2',
            hovertemplate: implantName + ' VA AIOLSCI<br>Vergence: %{x:.2f} D<br>logMAR ≈ %{y:.2f}<br>' + vaSrcLabel + '<extra></extra>',
            legendgroup: 'g' + idx,
            showlegend: true,
            visible: showVA ? true : 'legendonly'
          });
        }
      }

      if (cells.length) {
        anyReadabilityCurve = true;
        // Sort by vergence DESCENDING so it draws coherently with reversed x-axis
        cells.sort(function (a, b) { return b.vergence - a.vergence; });

        // Audit P0-2 fix: use scoreHeuristic (final capped score) instead
        // of lineScore3of5 (raw line recognition without caps). The
        // earlier code mislabelled the curve as "Readability ≥3/5" while
        // it was actually showing pure recognition. We now show the
        // final score (with all caps) by default, and add an OPTIONAL
        // secondary trace for the raw line-recognition probability so
        // power users can see the gap between recognition and final.
        var rxs = [], rys = [];        // primary curve (final score)
        var rxsR = [], rysR = [];      // secondary: raw lineScore3of5
        // Audit 2026-05-06 (S1.3 — Opus + GPT-5.5 software audit) — STRICT
        // calibrated mode.
        //
        // Previous behaviour : when scoreSource === 'calibrated' but
        // iq.scoreCalibrated was NaN, the curve silently fell back to
        // iq.scoreHeuristic, then to iq.score, while the legend label
        // remained « Readability (calibrated) ». A clinician toggling
        // « Calibrated » would see a curve labelled calibrated that
        // contained heuristic-derived points, with no flag.
        //
        // New behaviour : in calibrated mode, points where
        // scoreCalibrated is unavailable are emitted as NaN — Plotly
        // breaks the line at NaN, leaving a visible gap. Heuristic mode
        // keeps the legacy fallback. The number of points with each
        // status is tracked so the legend can surface coverage.
        var nCalibrated = 0, nHeuristicFallback = 0, nUnavailable = 0;
        // GPT9-P0.1 (round-11 GPT-5.5 audit, 2026-05-08) — read R via
        // getFinalRScore so the chart shows the FINAL post-cap value
        // (matching the hover label "final w/ caps") instead of the
        // raw scoreCalibrated. Round 11 reproduced live a y=0.90 plot
        // for a cell where R_final=0.45 (technicalCap.factor=0.5).
        var _ssH_chart = (typeof window !== 'undefined') ? window.scoreStatusHelpers
          : (typeof scoreStatusHelpers !== 'undefined') ? scoreStatusHelpers
          : null;
        cells.forEach(function (cell) {
          var iq = cell._iq;
          var s, sR;
          if (iq) {
            if (scoreSource === 'calibrated') {
              // Strict path : do NOT fall back to heuristic.
              var rFinalCal = (_ssH_chart && _ssH_chart.getFinalRScore)
                ? _ssH_chart.getFinalRScore(iq, 'calibrated')
                : (Number.isFinite(iq.scoreCalibrated)
                    ? Math.max(0, Math.min(100, iq.scoreCalibrated *
                        ((iq.technicalCap && Number.isFinite(iq.technicalCap.factor))
                          ? iq.technicalCap.factor : 1)))
                    : NaN);
              if (Number.isFinite(rFinalCal)) {
                s = rFinalCal / 100;
                nCalibrated++;
              } else {
                s = NaN;
                nUnavailable++;
              }
            } else {
              // Heuristic path : same source-of-truth helper, falls
              // back to iq.score (which the pipeline already capped).
              var rFinalHeu = (_ssH_chart && _ssH_chart.getFinalRScore)
                ? _ssH_chart.getFinalRScore(iq, 'heuristic')
                : (Number.isFinite(iq.scoreHeuristic) ? iq.scoreHeuristic
                  : (Number.isFinite(iq.score) ? iq.score : NaN));
              if (Number.isFinite(rFinalHeu)) {
                s = rFinalHeu / 100;
                nHeuristicFallback++;
              } else {
                s = NaN;
                nUnavailable++;
              }
            }
            // Round 1.6 — prefer the generic lineScoreKofN, fall back to legacy
            sR = Number.isFinite(iq.lineScoreKofN) ? iq.lineScoreKofN / 100
              : (Number.isFinite(iq.lineScore3of5) ? iq.lineScore3of5 / 100 : NaN);
          } else {
            s = NaN;
            sR = NaN;
            nUnavailable++;
          }
          rxs.push(cell.vergence);
          rys.push(s);
          rxsR.push(cell.vergence);
          rysR.push(sR);
        });

        // Audit S1.3 — surface coverage in the legend label.
        var srcLabel;
        if (scoreSource === 'calibrated') {
          if (nUnavailable > 0) {
            srcLabel = 'calibrated · ' + nCalibrated + '/' +
                       (nCalibrated + nUnavailable) + ' eligible';
          } else {
            srcLabel = 'calibrated';
          }
        } else {
          srcLabel = 'heuristic';
        }
        traces.push({
          x: rxs, y: rys,
          name: implantName + ' — Readability (' + srcLabel + ')',
          mode: 'lines+markers',
          line: { color: COLOR_READ, width: 3 },
          marker: { color: COLOR_READ, size: 7, symbol: 'circle' },
          hovertemplate: implantName + ' Readability (' + srcLabel + ', final w/ caps)<br>Vergence: %{x:.2f} D<br>Score: %{y:.2f}<extra></extra>',
          legendgroup: 'g' + idx,
          showlegend: true
        });
        // Secondary trace: raw recognition (line ≥k/n), no caps. Off by
        // default in the legend, user can click to enable. Useful to see
        // how much the artefact/contrast caps drag down the final score.
        // Round 1.6 — generic ≥k/n label (e.g. ≥3/5 for EHONC,
        // ≥3/5 for Sloan, ≥1/1 for orientation).
        var firstIQ = cells[0] && cells[0]._iq;
        var kn = (firstIQ && Number.isFinite(firstIQ.lineCriterionK) && Number.isFinite(firstIQ.lineCriterionN))
          ? '≥' + firstIQ.lineCriterionK + '/' + firstIQ.lineCriterionN
          : '≥k/n';
        traces.push({
          x: rxsR, y: rysR,
          name: implantName + ' — Recognition ' + kn + ' (raw)',
          mode: 'lines',
          line: { color: COLOR_READ, width: 1.5, dash: 'longdash' },
          opacity: 0.7,
          hovertemplate: implantName + ' Raw recognition (no caps)<br>Vergence: %{x:.2f} D<br>P(' + kn + '): %{y:.2f}<extra></extra>',
          legendgroup: 'g' + idx,
          showlegend: true,
          visible: 'legendonly'
        });

        // ── Letter image annotations near the readability curve ──────
        // Thumbnails sit close to their data point (small offset above)
        // with a per-implant stagger to reduce overlap. We accept that
        // overlap can still happen when implants have similar scores at
        // the same vergence — the user prefers proximity over guarantees.
        // Score (0-100, readability) is drawn in the BOTTOM-RIGHT corner
        // (matching the optotype matrix convention). The bottom-LEFT
        // corner is reserved for the future Q-score (image quality).
        var SIZE_X = 0.42;  // 1.5× the v9.2 baseline
        var SIZE_Y = 0.15;  // 1.5× the v9.2 baseline
        var ROW_GAP = SIZE_Y + 0.02;  // small per-implant vertical stagger
        var stemX = [], stemY = [];
        var stride = Math.max(1, Math.floor(cells.length / 6));
        for (var ci = 0; ci < cells.length; ci += stride) {
          var cell = cells[ci];
          var subCanvas = cell.subCanvas;
          if (!subCanvas) continue;
          var yPos = rys[ci];
          if (!Number.isFinite(yPos)) continue;
          var score100 = yPos * 100;
          var scoreLabel = String(Math.round(score100));
          // Q-score (image quality, independent of recognition) lands in
          // the bottom-LEFT badge.
          // G-P1.1 (GPT-5.5 audit 2026-05-06) — prefer the strict
          // post-technicalCap iq.Q over the legacy uncapped iq.qualityScore.
          // Fall back to qualityScore for cells computed before the strict-Q
          // migration (round 4.2.4 / N.3 backwards-compat).
          var _iqCell = cell._iq;
          var qVal = (_iqCell && Number.isFinite(_iqCell.Q))
            ? _iqCell.Q
            : ((_iqCell && Number.isFinite(_iqCell.qualityScore))
                ? _iqCell.qualityScore : null);
          var qLabel = (qVal != null) ? String(Math.round(qVal)) : null;
          // Convention :
          //   border  = implant identity (curve colour)
          //   digits  = score-based colour (green/amber/red)
          // This keeps the two information channels visually separate and
          // matches the user's expectation that border = "which implant"
          // and digit colour = "how good is the score".
          var dataUrl = _canvasToDataUrl(subCanvas, 84, 48, implantColor, {
            readabilityScore: scoreLabel,
            readabilityColor: _scoreColor(score100),
            qualityScore: qLabel,
            qualityColor: (qVal != null) ? _scoreColor(qVal) : null
          });
          if (!dataUrl) continue;
          // Anchor close to the curve, with a small offset above it so
          // the line and markers stay visible. Stagger per implant so
          // multiple curves don't collide on the same data point.
          var baseY = yPos + 0.02;
          var imgY = Math.min(0.97 - SIZE_Y, baseY + idx * ROW_GAP);
          layoutImages.push({
            source: dataUrl,
            x: cell.vergence,
            y: imgY,
            xref: 'x', yref: 'y',
            xanchor: 'center', yanchor: 'bottom',
            sizex: SIZE_X, sizey: SIZE_Y,
            opacity: 0.97,
            layer: 'above'
          });
          // Vertical stem from the data point UP to the thumbnail base
          stemX.push(cell.vergence, cell.vergence, null);
          stemY.push(yPos, imgY, null);
        }
        if (stemX.length) {
          traces.push({
            x: stemX, y: stemY,
            mode: 'lines',
            line: { color: COLOR_READ, width: 1, dash: 'dot' },
            opacity: 0.55,
            hoverinfo: 'skip',
            showlegend: false
          });
        }
      }
    });

    if (!anyImplant) {
      chartDiv.textContent = 'No through-focus data found for pupil ' + pupil.toFixed(1) + ' mm';
      return wrapper;
    }

    // (Clinical threshold removed — was an arbitrary 62.5% line, no
    //  derived clinical meaning; users found it confusing.)

    var layout = {
      xaxis: { title: 'Vergence (D)', autorange: 'reversed' },
      yaxis: { title: 'Score (0–1) · MTFa', range: [0, 1] },
      // Round 3.2 — secondary y-axis for predicted-VA logMAR curve
      // Reversed so small logMAR (= better VA) plots toward the top,
      // visually aligned with high R-score on the primary axis.
      yaxis2: {
        title: 'Predicted VA (logMAR)',
        overlaying: 'y',
        side: 'right',
        range: [1.0, -0.2],     // -0.2 = better than 20/12 ; 1.0 = 20/200
        tickvals: [-0.1, 0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.7, 1.0],
        showgrid: false
      },
      autosize: true,
      height: 420,
      margin: { t: 10, b: 80, l: 50, r: 60 },
      images: layoutImages,
      showlegend: true,
      legend: {
        orientation: 'h',
        x: 0,
        y: -0.18,
        font: { size: 11 },
        bgcolor: 'rgba(255,255,255,0)',
        bordercolor: 'rgba(0,0,0,0)'
      }
    };

    // GPT13-P2.1 (round-15 GPT-5.5 audit, 2026-05-08) — use the
    // safe wrapper so a missing Plotly global (or a project-named
    // PlotlyLib instead of Plotly) doesn't silently skip the chart.
    try {
      if (typeof _safeReact === 'function') {
        _safeReact(chartDiv, traces, layout, { responsive: true });
      } else if (typeof Plotly !== 'undefined') {
        Plotly.react(chartDiv, traces, layout, { responsive: true });
      } else if (typeof PlotlyLib !== 'undefined' && PlotlyLib && PlotlyLib.react) {
        PlotlyLib.react(chartDiv, traces, layout, { responsive: true });
      } else {
        chartDiv.textContent = 'Chart unavailable: Plotly not loaded.';
      }
    } catch (e) {
      chartDiv.textContent = 'Chart error: ' + (e && e.message ? e.message : e);
    }

    // Per-panel diagnostic — tells the user what's missing for this pupil.
    // Plotly's native legend (orientation:'h', y:-0.18) renders the line
    // styles automatically, so we only show clinical context here.
    var diag = document.createElement('div');
    diag.style.cssText = 'margin-top:6px;font-size:0.74em;color:#94a3b8;';
    var msgs = [];
    if (!anyMtfCurve)         msgs.push('⚠ pas de courbe MTFa (lance Through-Focus pour cette pupille)');
    if (!anyReadabilityCurve) msgs.push('⚠ pas de readability/lettres (lance Optotype Matrix pour cette pupille)');
    if (anyMtfCurve && anyReadabilityCurve) {
      msgs.push('Letter samples = real convolved cells from optotype matrix');
    }
    diag.innerHTML = msgs.join(' · ');
    wrapper.appendChild(diag);

    return wrapper;
  }

  // ─────────────────────────────────────────────────────────────────────
  //   Tab orchestrator — renders one panel per pupil into the tab container
  // ─────────────────────────────────────────────────────────────────────
  function renderReadingTFTab() {
    var container = document.getElementById('plotReadingTF');
    var statusEl  = document.getElementById('readingTFStatus');
    if (!container) return;
    container.innerHTML = '';

    if (typeof APP === 'undefined' || !APP.appState) {
      if (statusEl) statusEl.textContent = 'No simulation data yet.';
      return;
    }
    var tf = APP.appState.tf;
    var hasMatrix = !!(APP.uiState && APP.uiState.matrixCellMap && APP.uiState.matrixCellMap.length);
    var hasTF = !!(tf && tf.results && tf.results.length);

    if (!hasMatrix && !hasTF) {
      if (statusEl) statusEl.innerHTML = 'No data — run <b>Optotype Matrix</b> + <b>Through-Focus</b>, then click Refresh.';
      return;
    }

    var pupilSet = new Set();
    if (hasTF) tf.results.forEach(function (r) { if (Number.isFinite(r.pupil)) pupilSet.add(r.pupil); });
    if (hasMatrix) {
      APP.uiState.matrixCellMap.forEach(function (c) {
        var p = _cellPupilMm(c);
        if (Number.isFinite(p)) pupilSet.add(parseFloat(p.toFixed(2)));
      });
    }
    var pupils = Array.from(pupilSet).sort(function (a, b) { return a - b; });
    if (!pupils.length) {
      if (statusEl) statusEl.textContent = 'No pupil data found in either Matrix or TF results.';
      return;
    }

    // Build implant map (from TF if available, else dummy)
    var implantMap = {};
    if (hasTF) {
      tf.results.forEach(function (r) {
        if (!implantMap[r.implantId]) {
          implantMap[r.implantId] = { name: r.implantName, color: r.implantColor };
        }
      });
    }
    var resultsForChart = hasTF ? tf.results : [];

    // Populate / refresh the correction-mode + implant filters
    _populateFilters(resultsForChart, implantMap);

    // For each pupil, render a panel
    pupils.forEach(function (p) {
      renderReadabilityVsMtfPanel(container, p, resultsForChart, tf ? tf.cfg : {}, implantMap);
    });

    if (statusEl) {
      statusEl.innerHTML =
        '✓ ' + pupils.length + ' pupil(s) rendered &middot; '
        + 'Matrix cells: ' + (hasMatrix ? APP.uiState.matrixCellMap.length : 0) + ' &middot; '
        + 'TF results: ' + (hasTF ? tf.results.length : 0);
    }
  }

  // ─────────────────────────────────────────────────────────────────────
  //   Toolbar : enable only the correction modes that have data, and
  //   build per-implant checkboxes (color-coded, default checked).
  // ─────────────────────────────────────────────────────────────────────
  function _populateFilters(results, implantMap) {
    var filters = document.getElementById('readingTFFilters');
    if (!filters) return;
    filters.style.display = 'flex';

    // 1) Correction modes — show all four buttons but disable+grey the
    //    ones that have no data on any result. R152 — add optimToric.
    var hasMode = { base: false, toric: false, optimToric: false, hoa: false, perfect: false };
    (results || []).forEach(function (r) {
      if (!r) return;
      if (r.tfRows && r.tfRows.length) hasMode.base = true;
      if (r.toric && r.toric.tfRows && r.toric.tfRows.length) hasMode.toric = true;
      if (r.optimToric && r.optimToric.tfRows && r.optimToric.tfRows.length) hasMode.optimToric = true;
      if (r.hoa && r.hoa.tfRows && r.hoa.tfRows.length) hasMode.hoa = true;
      if (r.perfect && r.perfect.tfRows && r.perfect.tfRows.length) hasMode.perfect = true;
    });
    // Also peek at the matrixCellMap to see which modes are present in cells.
    if (APP && APP.uiState && APP.uiState.matrixCellMap) {
      APP.uiState.matrixCellMap.forEach(function (c) {
        if (c && c.modeKey && hasMode.hasOwnProperty(c.modeKey)) hasMode[c.modeKey] = true;
      });
    }
    var modeBtns = filters.querySelectorAll('.rtf-mode');
    var anyActive = false;
    modeBtns.forEach(function (b) {
      var m = b.getAttribute('data-mode');
      if (hasMode[m]) {
        b.disabled = false;
        b.style.opacity = '1';
        b.style.cursor = 'pointer';
        if (b.classList.contains('active')) anyActive = true;
      } else {
        b.disabled = true;
        b.style.opacity = '0.35';
        b.style.cursor = 'not-allowed';
        b.classList.remove('active');
      }
    });
    // If the previously active mode is no longer available, fall back to base.
    if (!anyActive) {
      var fallback = filters.querySelector('.rtf-mode[data-mode="base"]');
      if (fallback && !fallback.disabled) fallback.classList.add('active');
    }
    // Bind click handlers for Mode (Std/Toric/HOA/Perfect) — idempotent
    if (!filters._rtfModeBound) {
      filters._rtfModeBound = true;
      filters.addEventListener('click', function (e) {
        var t = e.target;
        if (t && t.classList && t.classList.contains('rtf-mode') && !t.disabled) {
          modeBtns.forEach(function (b) { b.classList.remove('active'); });
          t.classList.add('active');
          renderReadingTFTab();
        }
      });
    }

    // (Score source is driven by the global calibration toggle banner,
    //  so no local Heuristic/Calibrated buttons here. _calibratedAvailable
    //  is still consulted by the chart code at render time.)

    // 2) Implant checkboxes (only in multi-implant mode)
    var togglesEl = document.getElementById('readingTFImplantToggles');
    if (!togglesEl) return;
    var implantIds = Object.keys(implantMap || {});
    if (implantIds.length <= 1) {
      togglesEl.style.display = 'none';
      togglesEl.innerHTML = '';
      return;
    }
    togglesEl.style.display = 'flex';
    // Preserve previously-checked state when re-populating
    var prevState = {};
    togglesEl.querySelectorAll('input[type=checkbox]').forEach(function (cb) {
      var id = cb.getAttribute('data-impid');
      if (id) prevState[id] = cb.checked;
    });
    togglesEl.innerHTML = '';
    var label = document.createElement('span');
    label.style.cssText = 'font-size:0.78em; font-weight:600; color:#555; margin-right:4px;';
    label.textContent = 'Implants:';
    togglesEl.appendChild(label);
    implantIds.forEach(function (id) {
      var info = implantMap[id] || {};
      var color = info.color || '#888';
      var name = info.name || id;
      var wrap = document.createElement('label');
      wrap.style.cssText = 'display:flex; align-items:center; gap:4px; padding:2px 8px; border-left:3px solid ' + color + '; background:#fff; border-radius:4px; font-size:0.78em; cursor:pointer; user-select:none;';
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.setAttribute('data-impid', id);
      cb.checked = (id in prevState) ? prevState[id] : true;
      cb.style.cursor = 'pointer';
      cb.addEventListener('change', renderReadingTFTab);
      wrap.appendChild(cb);
      var span = document.createElement('span');
      span.textContent = name;
      span.style.color = color;
      span.style.fontWeight = '600';
      wrap.appendChild(span);
      togglesEl.appendChild(wrap);
    });
  }

  // ─────────────────────────────────────────────────────────────────────
  //   Round 4.3 — VA threshold sweep runner
  // ─────────────────────────────────────────────────────────────────────
  /**
   * Walk APP.appState.tf.results, and for each result whose tfRows carry
   * a cached PSF, run computePredictedVAThroughFocus and stash the result
   * on result._vaSweep. Then trigger a re-render so the new trace appears.
   *
   * If no result has cached PSFs, surface a banner asking the user to tick
   * "Cache PSFs" on the toolbar and re-run Through-Focus.
   */
  async function _runVAThresholdSweep() {
    var statusEl = document.getElementById('readingTFStatus');
    if (!(typeof APP !== 'undefined' && APP.appState && APP.appState.tf
          && APP.appState.tf.results && APP.appState.tf.results.length)) {
      if (statusEl) statusEl.innerHTML = '⚠ No Through-Focus results — run a TF simulation first.';
      return;
    }
    if (typeof computePredictedVAThroughFocus !== 'function') {
      if (statusEl) statusEl.innerHTML = '⚠ VA-threshold sweep helper missing (computePredictedVAThroughFocus).';
      return;
    }

    var tf  = APP.appState.tf;
    var cfg = tf.cfg || {};

    // Collect results that actually have cached PSFs we can reuse.
    var withPsfs = [];
    var withoutPsfs = 0;
    for (var i = 0; i < tf.results.length; i++) {
      var r = tf.results[i];
      if (!r || !r.tfRows || !r.tfRows.length) continue;
      var anyPsf = false;
      for (var j = 0; j < r.tfRows.length; j++) {
        if (r.tfRows[j] && r.tfRows[j].psf) { anyPsf = true; break; }
      }
      if (anyPsf) withPsfs.push(r);
      else        withoutPsfs++;
    }

    if (!withPsfs.length) {
      if (statusEl) {
        statusEl.innerHTML = '⚠ No cached PSFs found on tfRows. '
          + 'Tick <b>Cache PSFs</b> on the toolbar and re-run Through-Focus, '
          + 'then click <b>VA threshold sweep</b> again.';
      }
      return;
    }

    // Read the criterion from a UI input if present, default to 50.
    var criterion = 50;
    try {
      var critEl = document.getElementById('readingTFVACriterion');
      if (critEl && Number.isFinite(parseFloat(critEl.value))) {
        criterion = parseFloat(critEl.value);
      }
    } catch (e) { /* keep default */ }

    // Pick the optotype kind from the first matrix cell that carries one
    // (so we sweep with the same stimulus the user is working with).
    var stimulusKind = 'sloan';
    try {
      if (APP.uiState && APP.uiState.matrixCellMap) {
        for (var c = 0; c < APP.uiState.matrixCellMap.length; c++) {
          var mc = APP.uiState.matrixCellMap[c];
          if (mc && mc.letter && mc.letter.kind) { stimulusKind = mc.letter.kind; break; }
        }
      }
    } catch (e) { /* keep default */ }

    // Sweep each result. Each run reuses its own tfRows[*].psf.
    var totalRuns = withPsfs.length;
    var startedAt = Date.now();
    for (var k = 0; k < withPsfs.length; k++) {
      var res = withPsfs[k];
      if (statusEl) {
        statusEl.innerHTML = 'VA threshold sweep ' + (k + 1) + '/' + totalRuns
          + ' — ' + (res.implantName || res.implantId || 'implant')
          + ' @ pupil ' + (Number.isFinite(res.pupil) ? res.pupil.toFixed(2) : '?') + ' mm…';
      }
      // Build a vergence list from tfRows (drop any rows without psf).
      var vergences = [];
      var psfMap = {};
      var firstRowWithPsf = null;
      for (var rr = 0; rr < res.tfRows.length; rr++) {
        var row = res.tfRows[rr];
        if (!row || !row.psf) continue;
        vergences.push(row.vergence);
        psfMap[row.vergence.toFixed(4)] = row.psf;
        if (!firstRowWithPsf) firstRowWithPsf = row;
      }
      if (!firstRowWithPsf || !vergences.length) continue;

      // GPT5-P1.1 (round-7 GPT-5.5 audit, 2026-05-07) — VA threshold
      // sweep now honours the active R-source toggle. The previous
      // hard-coded `scoreSource: 'heuristic'` produced a sweep curve
      // that secretly used heuristic R while the rest of the dashboard
      // displayed calibrated values — a clinical provenance error on
      // a logMAR threshold. Read from the same `_selectedScoreSource()`
      // the main Reading-TF curve already uses.
      var _vaScoreSource = (typeof _selectedScoreSource === 'function')
                             ? _selectedScoreSource()
                             : 'heuristic';
      // psfProvider closes over psfMap — O(1) lookup per L.
      var spec = {
        psfProvider: (function (mapRef) {
          return function (L) {
            var key = L.toFixed(4);
            return mapRef[key] || null;
          };
        })(psfMap),
        m: firstRowWithPsf.m,
        dxRetMm: firstRowWithPsf.dxRetMm,
        cfg: { fEye: cfg.fEye },
        vergences: vergences,
        stimulusKind: stimulusKind,
        criterion: criterion,
        scoreSource: _vaScoreSource
      };

      try {
        var sweep = await computePredictedVAThroughFocus(spec);
        if (sweep) {
          res._vaSweep = sweep;
        }
      } catch (e) {
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[VA threshold sweep] failed for', res.implantId, e);
        }
      }
      // Yield to UI between implants/pupils so the spinner can paint.
      await new Promise(function (resolve) { setTimeout(resolve, 0); });
    }

    var dt = ((Date.now() - startedAt) / 1000).toFixed(1);
    if (statusEl) {
      var note = (withoutPsfs > 0)
        ? ' (' + withoutPsfs + ' result(s) skipped — no cached PSFs)' : '';
      statusEl.innerHTML = '✓ VA threshold sweep done in ' + dt + ' s · '
        + 'criterion R=' + criterion + ' · ' + withPsfs.length + ' result(s) updated' + note;
    }

    // Re-render the panels so the new trace appears.
    renderReadingTFTab();
  }

  function _bindReadingTF() {
    var btn = document.getElementById('readingTFRefresh');
    if (btn && !btn._rtfBound) {
      btn._rtfBound = true;
      btn.addEventListener('click', renderReadingTFTab);
    }
    var btnVA = document.getElementById('readingTFVASweep');
    if (btnVA && !btnVA._rtfBound) {
      btnVA._rtfBound = true;
      btnVA.addEventListener('click', function () {
        // Fire-and-forget; runner handles its own status messages.
        try { _runVAThresholdSweep(); }
        catch (e) {
          var st = document.getElementById('readingTFStatus');
          if (st) st.innerHTML = '⚠ VA threshold sweep failed: '
            + (e && e.message ? e.message : e);
        }
      });
    }
    // Auto-render when the user clicks the tab
    var tab = document.querySelector('[data-tab="tabReadingTF"]');
    if (tab && !tab._rtfBound) {
      tab._rtfBound = true;
      tab.addEventListener('click', function () {
        // Render after the tab content becomes visible
        setTimeout(renderReadingTFTab, 60);
      });
    }
    // "Show MTFa" toggle — re-render the panels when toggled.
    var cb = document.getElementById('readingTFShowMTFa');
    if (cb && !cb._rtfBound) {
      cb._rtfBound = true;
      cb.addEventListener('change', renderReadingTFTab);
    }
    // Round 3.2 — "Show predicted VA" toggle
    var cbVA = document.getElementById('readingTFShowVA');
    if (cbVA && !cbVA._rtfBound) {
      cbVA._rtfBound = true;
      cbVA.addEventListener('change', renderReadingTFTab);
    }
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _bindReadingTF);
  } else {
    setTimeout(_bindReadingTF, 200);
  }

  // ─────────────────────────────────────────────────────────────────────
  //   EXPOSITION
  // ─────────────────────────────────────────────────────────────────────
  var g = (typeof window !== "undefined") ? window : globalThis;
  g.renderReadabilityVsMtfPanel = renderReadabilityVsMtfPanel;
  g.renderReadingTFTab = renderReadingTFTab;
})();
