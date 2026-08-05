/**
 * src/ui/iqInspector.js
 * ----------------------------------------------------------------------------
 * Interactive IQ inspection panel.
 *
 * Behaviour:
 *   - "🔍 IQ Inspector" toggle button — bottom-right, always visible.
 *   - Click toggle → panel opens/closes.
 *   - Hover over the SCORE BADGE (bottom-right corner of a cell, ~30×15 px) →
 *     small tooltip with all raw metrics. Hovering the rest of the cell does
 *     nothing, so the user can read the letters undisturbed.
 *   - Click on the SCORE BADGE only → loads that cell's metrics into the
 *     panel. Clicking elsewhere on the cell still toggles the monofocal
 *     overlay (handled by _onMatrixCanvasClick), so the two interactions
 *     don't conflict.
 *   - Panel is DRAGGABLE — grab the title bar to move it out of the way.
 *   - 7 sliders (shape match / letter recognition / corr / SSIM / contrast /
 *     edge / smear) mirror the cfgRW_* fields and live-update every cell.
 *
 * Depends on (already loaded by AIOLSci):
 *   applyReadabilityWeights, _reapplyReadabilityWeightsEverywhere,
 *   APP.uiState.matrixCellMap (with cell._iqBadge populated by plots.js).
 */

(function () {
  "use strict";

  var panel = null;
  var toggleBtn = null;
  var currentIq = null;          // Last loaded iq (cell._iq reference)
  var currentLabel = "";

  // Mapping: panel slider key ↔ cfgRW_* DOM id ↔ iq metric key
  // Each entry has either a `group` (header row) or a metric definition.
  // tooltip describes what the raw metric measures.
  var WEIGHT_KEYS = [
    { group: "Recognition (positive)" },
    { key: "shape",       cfgId: "cfgRW_shape",       metricKey: "shapeMatch",            label: "Shape match (CI)",          tooltip: "NCC after histogram-stretching the test. Contrast-invariant." },
    { key: "letterRecog", cfgId: "cfgRW_letterRecog", metricKey: "letterRecog",           label: "Letter recog. OCR",         tooltip: "Multi-threshold IoU between ref letter mask and binarised stretched test. OCR proxy." },
    { key: "topology",    cfgId: "cfgRW_topology",    metricKey: "topologyMatch",         label: "Topology match",            tooltip: "Connected-component ratio. Catches fragmented or fused letters." },
    { key: "corr",        cfgId: "cfgRW_corr",        metricKey: "corr",                  label: "NCC raw",                   tooltip: "Raw Pearson correlation of darkness maps. Sensitive to contrast." },
    { key: "ssim",        cfgId: "cfgRW_ssim",        metricKey: "ssim",                  label: "SSIM",                      tooltip: "Structural similarity (Wang 2004)." },

    { group: "Phase / PTF (positive)" },
    { key: "phase",       cfgId: "cfgRW_phase",       metricKey: "gradCoherence",         label: "Phase coh. (PTF)",          tooltip: "cos(angle) between ref&test gradients. Pure contrast loss → 1, phase chaos → 0." },

    { group: "Sharpness (positive)" },
    { key: "edgeSharp",   cfgId: "cfgRW_edgeSharp",   metricKey: "edgeSharpness",         label: "Edge sharp |∇|",            tooltip: "Mean |∇test| at ref edge pixels. Absolute. Critical for small letters." },
    { key: "laplaSharp",  cfgId: "cfgRW_laplaSharp",  metricKey: "laplacianSharpness",    label: "Lapla. sharp |Δ|",          tooltip: "Mean |Laplacian(test)| at ref edges. Highlights step transitions." },
    { key: "midFreq",     cfgId: "cfgRW_midFreq",     metricKey: "midFreqEnergy",         label: "Mid-freq DoG",              tooltip: "Difference-of-Gaussians at stroke scale. Stroke-band energy." },
    { key: "edge",        cfgId: "cfgRW_edge",        metricKey: "edgeRetention",         label: "Edge ret.",                 tooltip: "Test/ref Sobel ratio over edge zone (legacy)." },

    { group: "Contrast (positive)" },
    { key: "contrast",    cfgId: "cfgRW_contrast",    metricKey: "strokeContrastRetention", label: "Stroke contrast",        tooltip: "Mean stroke darkness test / ref. Reduced by pure contrast loss." },

    { group: "Halo / dispersion (penalty)" },
    { key: "smear",       cfgId: "cfgRW_smear",       metricKey: "inkLeakage",            label: "Ink leakage",               tooltip: "Halo darkness / stroke darkness. Captures ink bleeding outside strokes." },
    { key: "bgDisp",      cfgId: "cfgRW_bgDisp",      metricKey: "bgInhomogeneity",       label: "Bg dispersion",             tooltip: "SD of test in the ring around strokes. Local visual noise." },
    { key: "strokeDisp",  cfgId: "cfgRW_strokeDisp",  metricKey: "strokeInhomogeneity",   label: "Stroke disp.",              tooltip: "SD of test within stroke pixels. High = fragmented letter." },

    { group: "Ghost / doubling (penalty)" },
    { key: "ghostBroad",  cfgId: "cfgRW_ghostBroad",  metricKey: "ghostBroad",            label: "Ghost broad",               tooltip: "Mean autocorrelation across shifts. Mushy ghost (HF lost)." },
    { key: "ghostSharp",  cfgId: "cfgRW_ghostSharp",  metricKey: "ghostSharp",            label: "Ghost sharp",               tooltip: "Peak − mean autocorrelation. Clean duplication (astig-like)." },

    { group: "Asymmetry (penalty)" },
    { key: "aniso",       cfgId: "cfgRW_aniso",       metricKey: "anisotropyIndex",       label: "Anisotropy",                tooltip: "Concentration of test gradient orientations. High = directional blur (coma, axial astig)." },

    { group: "Bg pollution (penalty)" },
    { key: "bgFar",       cfgId: "cfgRW_bgFar",       metricKey: "bgFarDispersion",       label: "Bg-far disp.",              tooltip: "SD of test FAR from strokes. Should be ≈ 0. High = scattered light / glare." }
  ];

  function fmt(v, n) {
    if (!Number.isFinite(v)) return "—";
    return v.toFixed(n != null ? n : 3);
  }

  function ensurePanel() {
    if (panel) return panel;

    // Toggle button (always visible bottom-right)
    toggleBtn = document.createElement("button");
    toggleBtn.id = "iqInspectorToggle";
    toggleBtn.title = "Open IQ Inspector to view raw metrics and tune weights live. " +
                      "Click on a score badge (bottom-right of a cell) to load its values.";
    toggleBtn.textContent = "🔍 IQ Inspector";
    toggleBtn.style.cssText =
      "position:fixed;bottom:14px;right:14px;z-index:9998;" +
      "padding:7px 12px;background:#0f3460;color:#fff;border:none;" +
      "border-radius:6px;font-size:0.78em;font-weight:600;cursor:pointer;" +
      "box-shadow:0 2px 6px rgba(0,0,0,0.25);";
    toggleBtn.addEventListener("click", function () {
      if (panel.style.display === "none") {
        show();
      } else {
        hide();
      }
    });
    document.body.appendChild(toggleBtn);

    // Main panel (initially anchored bottom-right; becomes draggable on first drag)
    panel = document.createElement("div");
    panel.id = "iqInspectorPanel";
    panel.style.cssText =
      "position:fixed;bottom:54px;right:14px;z-index:9999;" +
      "width:360px;background:white;" +
      "border:2px solid #0f3460;border-radius:10px;" +
      "box-shadow:0 6px 24px rgba(0,0,0,0.25);" +
      "font-size:0.82em;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;" +
      "color:#1f2937;display:none;max-height:85vh;overflow:hidden;";

    var sliderRows = WEIGHT_KEYS.map(function (k) {
      if (k.group) {
        return '<tr><td colspan="4" style="padding:6px 0 2px 0;font-size:0.72em;font-weight:700;' +
               'color:#0f3460;background:#e2e8f0;text-transform:uppercase;letter-spacing:0.04em;' +
               'border-radius:3px;padding-left:4px;">' + k.group + '</td></tr>';
      }
      var ttip = k.tooltip ? ' title="' + k.tooltip.replace(/"/g, '&quot;') + '"' : '';
      // Sliders are unbounded numeric inputs (free weights, can be negative).
      // We use a textbox + +/- buttons via step. Range slider would clamp.
      return '' +
        '<tr>' +
        '<td' + ttip + ' style="padding:1px 4px 1px 0;color:#475569;font-size:0.85em;cursor:help;">' + k.label + '</td>' +
        '<td style="padding:1px 4px;text-align:right;font-family:monospace;font-size:0.78em;color:#0f172a;" id="iqI_' + k.key + '_metric">—</td>' +
        '<td style="padding:1px 0 1px 4px;width:80px;">' +
          '<input type="range" min="-1" max="2" step="0.01" id="iqI_' + k.key + '_slider" style="width:100%;">' +
        '</td>' +
        '<td style="padding:1px 0 1px 6px;text-align:right;font-family:monospace;font-size:0.78em;color:#0f3460;font-weight:600;width:34px;" id="iqI_' + k.key + '_wval">—</td>' +
        '</tr>';
    }).join("");

    panel.innerHTML =
      // Drag handle (the title bar)
      '<div id="iqInspectorTitleBar" style="display:flex;justify-content:space-between;align-items:center;' +
        'padding:8px 12px;background:#0f3460;color:#fff;cursor:move;user-select:none;border-radius:8px 8px 0 0;">' +
        '<strong style="font-size:1.0em;">🔍 IQ Inspector <span style="opacity:0.6;font-weight:400;font-size:0.78em;">(drag to move)</span></strong>' +
        '<button id="iqInspectorClose" title="Close" style="background:none;border:none;font-size:1.4em;cursor:pointer;color:#fff;line-height:1;padding:0 4px;">×</button>' +
      '</div>' +
      '<div style="padding:10px 14px 12px 14px;max-height:calc(85vh - 38px);overflow-y:auto;">' +
        '<div id="iqInspectorCell" style="font-size:0.8em;color:#64748b;margin-bottom:8px;font-style:italic;">Hover or click a score badge (bottom-right of a cell) to inspect its metrics.</div>' +
        '<table style="width:100%;border-collapse:collapse;">' +
          '<thead><tr style="border-bottom:1px solid #e5e7eb;">' +
            '<th style="text-align:left;font-size:0.78em;color:#64748b;padding:2px 4px 2px 0;">Metric</th>' +
            '<th style="text-align:right;font-size:0.78em;color:#64748b;padding:2px 4px;">Raw</th>' +
            '<th style="text-align:left;font-size:0.78em;color:#64748b;padding:2px 0 2px 4px;">Weight</th>' +
            '<th style="text-align:right;font-size:0.78em;color:#64748b;padding:2px 0 2px 6px;">Val</th>' +
          '</tr></thead>' +
          '<tbody>' + sliderRows + '</tbody>' +
        '</table>' +
        '<div style="margin-top:10px;padding:8px 10px;background:#fef2f2;border:1px solid #fecaca;border-radius:6px;display:flex;justify-content:space-between;align-items:center;">' +
          '<span style="color:#991b1b;font-size:0.85em;">Score (live):</span>' +
          '<strong id="iqInspectorScore" style="font-size:1.5em;color:#dc2626;">—</strong>' +
        '</div>' +
        '<div style="margin-top:8px;display:flex;gap:6px;">' +
          '<button id="iqInspectorReset" style="flex:1;padding:5px;background:#e2e8f0;border:1px solid #cbd5e1;border-radius:5px;cursor:pointer;font-size:0.78em;">Reset weights</button>' +
          '<button id="iqInspectorApply" style="flex:1;padding:5px;background:#0f3460;color:#fff;border:none;border-radius:5px;cursor:pointer;font-size:0.78em;font-weight:600;">Apply to matrix</button>' +
        '</div>' +
        '<div style="margin-top:6px;font-size:0.7em;color:#94a3b8;line-height:1.35;">' +
          'Sliders mirror the "Readability weights (advanced)" panel. Live updates apply to all cells.<br>' +
          '<b>Shape match</b> & <b>Letter recog.</b> are contrast-invariant: high values mean the letter is recoverable even when the test image is faint.' +
        '</div>' +
      '</div>';

    document.body.appendChild(panel);

    // Wire up controls
    document.getElementById("iqInspectorClose").addEventListener("click", hide);
    document.getElementById("iqInspectorReset").addEventListener("click", resetWeightsToDefaults);
    document.getElementById("iqInspectorApply").addEventListener("click", function () {
      triggerReapplyAll();
      refreshScoreDisplay();
    });

    WEIGHT_KEYS.forEach(function (k) {
      if (!k.key) return;  // group header
      var slider = document.getElementById("iqI_" + k.key + "_slider");
      if (!slider) return;
      slider.addEventListener("input", function () {
        var v = parseFloat(slider.value);
        var cfgEl = document.getElementById(k.cfgId);
        if (cfgEl) {
          cfgEl.value = v.toFixed(2);
          cfgEl.dispatchEvent(new Event("change", { bubbles: true }));
        }
        document.getElementById("iqI_" + k.key + "_wval").textContent = v.toFixed(2);
        triggerReapplyAll();
        refreshScoreDisplay();
      });
    });

    // Make the panel draggable via the title bar
    enableDragging(panel, document.getElementById("iqInspectorTitleBar"));

    return panel;
  }

  // ─────────────────────────────────────────────────────────────────────
  //  Draggable behaviour
  // ─────────────────────────────────────────────────────────────────────
  function enableDragging(target, handle) {
    if (!target || !handle) return;
    var dragging = false, startX = 0, startY = 0, startLeft = 0, startTop = 0;

    handle.addEventListener("mousedown", function (e) {
      // Don't start drag if user clicked the close button
      if (e.target && e.target.id === "iqInspectorClose") return;
      var rect = target.getBoundingClientRect();
      // Switch from bottom/right anchoring to left/top so dragging is unambiguous
      target.style.left   = rect.left + "px";
      target.style.top    = rect.top  + "px";
      target.style.right  = "auto";
      target.style.bottom = "auto";
      dragging = true;
      startX = e.clientX; startY = e.clientY;
      startLeft = rect.left; startTop = rect.top;
      e.preventDefault();
    });

    document.addEventListener("mousemove", function (e) {
      if (!dragging) return;
      var nx = startLeft + (e.clientX - startX);
      var ny = startTop  + (e.clientY - startY);
      // Keep the panel on-screen
      var pw = target.offsetWidth, ph = target.offsetHeight;
      var maxX = window.innerWidth  - 30;
      var maxY = window.innerHeight - 30;
      if (nx < -pw + 30) nx = -pw + 30;
      if (ny < 0) ny = 0;
      if (nx > maxX) nx = maxX;
      if (ny > maxY) ny = maxY;
      target.style.left = nx + "px";
      target.style.top  = ny + "px";
    });

    document.addEventListener("mouseup", function () { dragging = false; });
  }

  function show() {
    ensurePanel();
    panel.style.display = "block";
    syncSlidersFromCfg();
    refreshMetricDisplay();
    refreshScoreDisplay();
  }

  function hide() {
    if (panel) panel.style.display = "none";
  }

  function syncSlidersFromCfg() {
    WEIGHT_KEYS.forEach(function (k) {
      if (!k.key) return;
      var cfg = document.getElementById(k.cfgId);
      if (!cfg) return;
      var v = parseFloat(cfg.value);
      if (!Number.isFinite(v)) v = 0;
      var slider = document.getElementById("iqI_" + k.key + "_slider");
      var wval = document.getElementById("iqI_" + k.key + "_wval");
      if (slider) slider.value = v;
      if (wval) wval.textContent = v.toFixed(2);
    });
  }

  function refreshMetricDisplay() {
    WEIGHT_KEYS.forEach(function (k) {
      if (!k.key) return;
      var el = document.getElementById("iqI_" + k.key + "_metric");
      if (!el) return;
      var v = currentIq ? currentIq[k.metricKey] : null;
      el.textContent = fmt(v, 3);
    });
    var lbl = document.getElementById("iqInspectorCell");
    if (lbl) {
      lbl.textContent = currentIq
        ? (currentLabel || "Cell loaded")
        : "Hover or click a score badge (bottom-right of a cell) to inspect its metrics.";
      lbl.style.color = currentIq ? "#0f3460" : "#64748b";
      lbl.style.fontStyle = currentIq ? "normal" : "italic";
    }
  }

  function refreshScoreDisplay() {
    var disp = document.getElementById("iqInspectorScore");
    if (!disp) return;
    if (!currentIq) { disp.textContent = "—"; return; }
    if (typeof applyReadabilityWeights !== "function") {
      disp.textContent = "—"; return;
    }
    var copy = {};
    Object.keys(currentIq).forEach(function (k) { copy[k] = currentIq[k]; });
    try { applyReadabilityWeights(copy); } catch (e) { /* ignore */ }
    var s = copy.score;
    disp.textContent = Number.isFinite(s) ? s.toFixed(0) : "—";
  }

  function triggerReapplyAll() {
    if (typeof _reapplyReadabilityWeightsEverywhere === "function") {
      try { _reapplyReadabilityWeightsEverywhere(); } catch (e) { /* ignore */ }
    }
  }

  function resetWeightsToDefaults() {
    var defaults = {
      cfgRW_shape:       0.80,
      cfgRW_letterRecog: 0.60,
      cfgRW_topology:    0.20,
      cfgRW_corr:        0.05,
      cfgRW_ssim:        0.05,
      cfgRW_phase:       0.50,
      cfgRW_edgeSharp:   0.05,
      cfgRW_laplaSharp:  0.05,
      cfgRW_midFreq:     0.05,
      cfgRW_edge:        0.05,
      cfgRW_contrast:    0.05,
      cfgRW_smear:       0.25,
      cfgRW_bgDisp:      0.20,
      cfgRW_strokeDisp:  0.15,
      cfgRW_ghostBroad:  0.20,
      cfgRW_ghostSharp:  0.10,
      cfgRW_aniso:       0.15,
      cfgRW_bgFar:       0.10
    };
    Object.keys(defaults).forEach(function (id) {
      var el = document.getElementById(id);
      if (el) {
        el.value = defaults[id].toFixed(2);
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });
    syncSlidersFromCfg();
    triggerReapplyAll();
    refreshScoreDisplay();
  }

  function inspect(iq, label) {
    ensurePanel();
    currentIq = iq || null;
    currentLabel = label || "";
    if (panel.style.display === "none") show();
    syncSlidersFromCfg();
    refreshMetricDisplay();
    refreshScoreDisplay();
  }

  // ─────────────────────────────────────────────────────────────────────
  //  Hover tooltip — small overlay that follows the mouse over a badge
  // ─────────────────────────────────────────────────────────────────────
  var hoverTooltip = null;
  function ensureHoverTooltip() {
    if (hoverTooltip) return hoverTooltip;
    hoverTooltip = document.createElement("div");
    hoverTooltip.style.cssText =
      "position:fixed;z-index:10000;pointer-events:none;" +
      "padding:6px 8px;background:rgba(15,23,42,0.92);color:#fff;" +
      "border-radius:5px;font-family:monospace;font-size:0.72em;" +
      "white-space:pre;display:none;box-shadow:0 2px 8px rgba(0,0,0,0.3);";
    document.body.appendChild(hoverTooltip);
    return hoverTooltip;
  }

  function showHoverTooltip(iq, x, y) {
    var tt = ensureHoverTooltip();
    if (!iq) { tt.style.display = "none"; return; }
    var sub = iq._subscores || {};
    var lines = [
      "── Recognition ──",
      "shape (CI) =" + fmt(iq.shapeMatch,    2),
      "recog OCR  =" + fmt(iq.letterRecog,   2),
      "topology   =" + fmt(iq.topologyMatch, 2),
      "corr (NCC) =" + fmt(iq.corr,          2),
      "ssim       =" + fmt(iq.ssim,          2),
      "── Phase / PTF ──",
      "phase coh  =" + fmt(iq.gradCoherence, 2),
      "phaseGood  =" + fmt(iq.phaseGood,     2),
      "phaseBad   =" + fmt(iq.phaseBad,      2),
      "── Sharpness ──",
      "edge |∇|   =" + fmt(iq.edgeSharpness,      3),
      "lapl |Δ|   =" + fmt(iq.laplacianSharpness, 3),
      "mid freq   =" + fmt(iq.midFreqEnergy,      3),
      "edge ret.  =" + fmt(iq.edgeRetention,      2),
      "── Contrast ──",
      "stroke ctr =" + fmt(iq.strokeContrastRetention, 2),
      "── Penalties ──",
      "ink leak   =" + fmt(iq.inkLeakage,         2),
      "bg disp    =" + fmt(iq.bgInhomogeneity,    3),
      "stroke disp=" + fmt(iq.strokeInhomogeneity, 3),
      "ghost broad=" + fmt(iq.ghostBroad,         2),
      "ghost sharp=" + fmt(iq.ghostSharp,         2),
      "anisotropy =" + fmt(iq.anisotropyIndex,    2),
      "bg-far disp=" + fmt(iq.bgFarDispersion,    3),
      "── Acuity (v9) ──",
      "logMAR     =" + fmt(iq.logmar,    2),
      "fcrit cpd  =" + fmt(iq.acuity ? iq.acuity.fcrit : NaN, 1),
      "letter ′   =" + fmt(iq.letterHeightArcmin, 1) + "  (arcmin)"
    ];

    // ── Phase 2 : per-letter probs from template observer ─────────────
    if (Array.isArray(iq.templatePsPerLetter)) {
      lines.push("── Template observer ──");
      var tletters = ["E", "H", "O", "N", "C"];
      var pStr = iq.templatePsPerLetter.map(function(p, i) {
        return tletters[i] + "=" + (Number.isFinite(p) ? p.toFixed(2) : "—");
      }).join(" ");
      lines.push("p_letter  =" + pStr);
      var mStr = (iq.templateMargins || []).map(function(m, i) {
        return tletters[i] + "=" + (Number.isFinite(m) ? m.toFixed(2) : "—");
      }).join(" ");
      lines.push("margin    =" + mStr);
      lines.push("min margin=" + fmt(iq.templateMinMargin, 2)
               + "   mean=" + fmt(iq.templateMeanMargin, 2));
      // P2 audit fix : per-letter topology (hole count vs expected)
      if (Array.isArray(iq.templateTopologyPerLetter)) {
        var tStr = iq.templateTopologyPerLetter.map(function(t, i) {
          var holes = (iq.templateHolesPerLetter || [])[i];
          var hStr = Number.isFinite(holes) ? "[" + holes + "]" : "";
          return tletters[i] + "=" + (Number.isFinite(t) ? t.toFixed(2) : "—") + hStr;
        }).join(" ");
        lines.push("topology  =" + tStr + "  (score [holes])");
      }
      if (iq.templateConfusions && iq.templateConfusions.length) {
        var cf = iq.templateConfusions.map(function(c) {
          return c.letter + "→" + c.predicted;
        }).join(" ");
        lines.push("confused  =" + cf);
      } else if (iq.templateConfusions) {
        lines.push("confused  = none");
      }
    }

    // ── P0 audit : score broken down into 4 transparent levels ───────
    lines.push(
      "── Final score (v10) ──",
      "Recognition     " + (Number.isFinite(iq.recognitionScore) ? iq.recognitionScore.toFixed(0) : "—") + "/100  (" + (iq.recognitionSource || "—") + ")",
      "× artifact cap   " + fmt(iq.artifactCap, 2) + "   (phase·ghost·topo)",
      "× margin cap     " + fmt(iq.marginCap,  2) + "   (worst-letter margin)",
      "× contrast cap   " + fmt(iq.contrastCap, 2) + "   (CSF reserve)",
      "× psf crop cap   " + fmt(iq.psfCropCap,  2) + "   (PSF energy outside crop)",
      "──",
      "FINAL SCORE     " + (Number.isFinite(iq.score) ? iq.score.toFixed(0) : "—") + "/100"
        + "  " + (function () {
            // UX2 (audit 2026-05-06) — unified status badge replacing the
            // legacy 🟢/⚪ split. Reads the new iq.scoreStatus field with a
            // fallback to deriveFromIq() for cells computed before the
            // emitter migration.
            var helpers = (typeof window !== 'undefined') ? window.scoreStatusHelpers : null;
            if (!helpers) return (iq.scoreSource === 'calibrated' ? "🟢 calibrated" : "⚪ heuristic");
            var st = iq.scoreStatus || helpers.deriveFromIq(iq);
            var sty = helpers.badgeStyle(st);
            return sty.glyph + " " + sty.tooltip;
          })(),
      (iq.scoreHeuristic != null
        ? "Heuristic score " + iq.scoreHeuristic.toFixed(0) + "/100  (for comparison)"
        : ""),
      "Line ≥" + (iq.kLine || 3) + "/" + (Array.isArray(iq.psPerLetter) ? iq.psPerLetter.length : 5)
        + "         " + (Number.isFinite(iq.lineScore3of5) ? iq.lineScore3of5.toFixed(0) : "—") + "/100",
      "Legacy score    " + (Number.isFinite(iq.scoreWeightedLegacy) ? iq.scoreWeightedLegacy.toFixed(0) : "—") + "/100  (debug)",
      "── Composite internals ──",
      "raw bene/pen   " + fmt(sub.rawBenefit, 2) + " / " + fmt(sub.rawPenalty, 2),
      "caps φ/G/T     " + fmt(sub.capPhase, 2) + " · " + fmt(sub.capGhostSharp, 2) + " · " + fmt(sub.capTopology, 2)
    );
    tt.textContent = lines.join("\n");
    tt.style.left = (x + 14) + "px";
    tt.style.top  = (y + 14) + "px";
    tt.style.display = "block";
  }

  function hideHoverTooltip() {
    if (hoverTooltip) hoverTooltip.style.display = "none";
  }

  /**
   * Hover/click tracking on a canvas. `findCellAt(x, y)` should return
   *   { iq: <iq>, label: <text>, onBadge: <bool> }   — when the cursor is
   *   inside a cell. We only show the tooltip / load the panel when
   *   `onBadge` is true, so the badge zone doesn't conflict with the
   *   mono-toggle handler that fires elsewhere on the cell.
   */
  function attachToCanvas(canvas, findCellAt) {
    if (!canvas) return;
    if (canvas._iqInspectorAttached) return;
    canvas._iqInspectorAttached = true;

    function getCanvasXY(evt) {
      var rect = canvas.getBoundingClientRect();
      var sx = canvas.width / rect.width, sy = canvas.height / rect.height;
      return {
        x: (evt.clientX - rect.left) * sx,
        y: (evt.clientY - rect.top) * sy,
        clientX: evt.clientX,
        clientY: evt.clientY
      };
    }

    canvas.addEventListener("mousemove", function (evt) {
      var p = getCanvasXY(evt);
      var hit = findCellAt(p.x, p.y);
      if (hit && hit.onBadge && hit.iq) {
        showHoverTooltip(hit.iq, p.clientX, p.clientY);
        canvas.style.cursor = "help";
      } else {
        hideHoverTooltip();
        canvas.style.cursor = "";
      }
    });
    canvas.addEventListener("mouseleave", function () {
      hideHoverTooltip();
      canvas.style.cursor = "";
    });

    canvas.addEventListener("click", function (evt) {
      var p = getCanvasXY(evt);
      var hit = findCellAt(p.x, p.y);
      if (hit && hit.onBadge && hit.iq) {
        // Stop propagation so the mono-toggle click handler (also on this
        // canvas) does not fire. Both listeners attach to the same canvas;
        // stopImmediatePropagation prevents the other one running.
        evt.stopImmediatePropagation();
        evt.preventDefault();
        inspect(hit.iq, hit.label);
      }
    }, true);  // capture phase: runs BEFORE _onMatrixCanvasClick
  }

  function attachToMainMatrix() {
    var canvas = document.getElementById("canvasMatrix");
    if (!canvas) return false;
    attachToCanvas(canvas, function (cx, cy) {
      if (typeof APP === "undefined" || !APP.uiState || !APP.uiState.matrixCellMap) return null;
      var map = APP.uiState.matrixCellMap;
      for (var i = 0; i < map.length; i++) {
        var c = map[i];
        if (cx >= c.x && cx < c.x + c.w && cy >= c.y && cy < c.y + c.h) {
          // Detect badge zone (with a 2px tolerance for easier targeting)
          var onBadge = false;
          var b = c._iqBadge;
          if (b) {
            var pad = 2;
            onBadge = cx >= b.x - pad && cx <= b.x + b.w + pad &&
                      cy >= b.y - pad && cy <= b.y + b.h + pad;
          }
          var iq = c._iq || c.iq || null;
          if (!iq && c.subCanvas && c.subCanvas._iq) iq = c.subCanvas._iq;
          var label = "Implant " + (c.resIdx != null ? c.resIdx : "?")
                    + " · pupil " + (c.pupil != null ? c.pupil + "mm" : "?")
                    + " · verg " + (c.vergence != null ? c.vergence.toFixed(2) + "D" : "?")
                    + (c.modeKey ? " · " + c.modeKey : "");
          return { iq: iq, label: label, onBadge: onBadge };
        }
      }
      return null;
    });
    return true;
  }

  function tryAttach() {
    if (attachToMainMatrix()) return;
    setTimeout(tryAttach, 1500);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", tryAttach);
  } else {
    setTimeout(tryAttach, 500);
  }

  var g = (typeof window !== "undefined") ? window : globalThis;
  g.iqInspector = {
    show: show,
    hide: hide,
    inspect: inspect,
    attachToCanvas: attachToCanvas,
    attachToMainMatrix: attachToMainMatrix
  };
})();
