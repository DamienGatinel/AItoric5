// ============================================================
//  R183 — Global PNG / Copy export buttons on every figure
// ============================================================
//  Attaches a small "💾 PNG" + "📋 Copy" button pair to every
//  computed figure (Plotly graphs + key canvases) so the surgeon
//  can save the picture as PNG or paste it directly into
//  PowerPoint / Keynote / Word.
//
//  Detection : MutationObserver watches the document for new
//  `.js-plotly-plot` containers (Plotly graphs auto-render with
//  this class) and for the named canvases used by the optotype
//  matrix, PSF matrix and Night Driving preview.
//
//  Clipboard support : navigator.clipboard.write +
//  ClipboardItem({'image/png': blob}).  When the browser does
//  not expose the API (e.g. Safari pre-13.4) the Copy button
//  silently falls back to a "⚠" flash.
//
//  Idempotent : every target carries a `_r183AttachedExport`
//  marker so re-renders do not spawn duplicate button pairs.
//
//  Does NOT touch the PSF / FFT / convolution kernels or any
//  numerical pipeline.  Visual overlay only.
// ============================================================

(function () {
  'use strict';

  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  var BUTTON_HOLDER_CLASS = 'r183-export-holder';

  // ── Helpers ─────────────────────────────────────────────
  function _r183MakeButton(label, title, onClick) {
    var b = document.createElement('button');
    b.textContent = label;
    b.title = title;
    b.style.cssText = 'background:rgba(255,255,255,0.94); '
      + 'border:1px solid #cbd5e1; border-radius:4px; '
      + 'padding:2px 7px; font-size:0.7em; cursor:pointer; '
      + 'color:#0f3460; font-weight:600; line-height:1.3; '
      + 'box-shadow:0 1px 2px rgba(15,23,42,0.06); '
      + 'transition:background 120ms ease;';
    b.addEventListener('mouseenter', function () {
      b.style.background = 'rgba(241,245,249,1)';
    });
    b.addEventListener('mouseleave', function () {
      b.style.background = 'rgba(255,255,255,0.94)';
    });
    b.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      try { onClick(); } catch (_) {}
    });
    return b;
  }

  function _r183Sanitize(name) {
    return String(name || 'AIOLsci_figure')
      .replace(/[^a-zA-Z0-9_\-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 80) || 'AIOLsci_figure';
  }

  function _r183GetPlotlyTitle(el) {
    try {
      // Plotly stores the title in the layout (preferred) and also
      // renders it inside a `.gtitle` <text> node.
      if (el && el.layout && el.layout.title) {
        var t = el.layout.title.text || el.layout.title;
        if (typeof t === 'string' && t.trim()) return t.trim();
      }
      var ttl = el && el.querySelector && el.querySelector('.gtitle');
      if (ttl && ttl.textContent) return ttl.textContent.trim();
    } catch (_) {}
    return 'AIOLsci_figure';
  }

  function _r183Flash(btn, txt, kind) {
    var orig = btn.dataset.origLabel || btn.textContent;
    btn.dataset.origLabel = orig;
    btn.textContent = txt;
    btn.style.color = kind === 'ok' ? '#15803d'
                    : kind === 'err' ? '#b91c1c' : '#0f3460';
    setTimeout(function () {
      btn.textContent = btn.dataset.origLabel;
      btn.style.color = '#0f3460';
    }, 1200);
  }

  function _r183DownloadBlob(blob, filename) {
    if (!blob) return;
    try {
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
    } catch (_) {}
  }

  function _r183CopyBlob(blob, btn) {
    if (!blob) { _r183Flash(btn, '⚠', 'err'); return; }
    if (!navigator || !navigator.clipboard || !navigator.clipboard.write
        || typeof ClipboardItem === 'undefined') {
      _r183Flash(btn, '⚠', 'err');
      return;
    }
    try {
      var item = new ClipboardItem({ 'image/png': blob });
      navigator.clipboard.write([item]).then(function () {
        _r183Flash(btn, '✓ Copied', 'ok');
      }).catch(function () {
        _r183Flash(btn, '⚠', 'err');
      });
    } catch (_) {
      _r183Flash(btn, '⚠', 'err');
    }
  }

  // ── Blob producers ──────────────────────────────────────
  function _r183BlobFromPlotly(el, cb) {
    if (typeof Plotly === 'undefined' || !Plotly.toImage) { cb(null); return; }
    try {
      Plotly.toImage(el, { format: 'png', scale: 2 }).then(function (dataUrl) {
        fetch(dataUrl).then(function (r) { return r.blob(); })
          .then(cb).catch(function () { cb(null); });
      }).catch(function () { cb(null); });
    } catch (_) { cb(null); }
  }

  function _r183BlobFromCanvas(canvas, cb) {
    if (!canvas || !canvas.toBlob) { cb(null); return; }
    try { canvas.toBlob(function (blob) { cb(blob); }, 'image/png'); }
    catch (_) { cb(null); }
  }

  // ── Attach buttons to a Plotly figure ───────────────────
  function _r183AttachToPlotly(plotEl) {
    if (!plotEl || plotEl._r183AttachedExport) return;
    // Skip tiny embedded sparklines / mini-plots that would be unreadable.
    var box = plotEl.getBoundingClientRect();
    if (box && (box.width < 180 || box.height < 120)) return;
    plotEl._r183AttachedExport = true;

    var prevPos = getComputedStyle(plotEl).position;
    if (prevPos === 'static' || !prevPos) plotEl.style.position = 'relative';

    var holder = document.createElement('div');
    holder.className = BUTTON_HOLDER_CLASS;
    holder.style.cssText = 'position:absolute; top:6px; right:6px; '
      + 'display:flex; gap:4px; z-index:50; pointer-events:auto;';
    holder.dataset.kind = 'plotly';

    var btnPng = _r183MakeButton('💾 PNG', 'Download this figure as PNG', function () {
      _r183BlobFromPlotly(plotEl, function (blob) {
        if (!blob) { _r183Flash(btnPng, '⚠', 'err'); return; }
        _r183DownloadBlob(blob, _r183Sanitize(_r183GetPlotlyTitle(plotEl)) + '.png');
      });
    });

    var btnCopy = _r183MakeButton('📋 Copy', 'Copy figure to clipboard (paste in PowerPoint, Word, etc.)', function () {
      _r183BlobFromPlotly(plotEl, function (blob) {
        _r183CopyBlob(blob, btnCopy);
      });
    });

    holder.appendChild(btnPng);
    holder.appendChild(btnCopy);
    plotEl.appendChild(holder);
  }

  // ── Attach buttons to a named canvas ────────────────────
  function _r183AttachToCanvas(canvas) {
    if (!canvas || canvas._r183AttachedExport) return;
    var box = canvas.getBoundingClientRect();
    if (box && (box.width < 180 || box.height < 120)) return;
    canvas._r183AttachedExport = true;

    var wrap = canvas.parentElement;
    if (!wrap) return;

    var prevPos = getComputedStyle(wrap).position;
    if (prevPos === 'static' || !prevPos) wrap.style.position = 'relative';

    if (wrap.querySelector('.' + BUTTON_HOLDER_CLASS + '[data-canvas-id="'
        + (canvas.id || '') + '"]')) return;

    var holder = document.createElement('div');
    holder.className = BUTTON_HOLDER_CLASS;
    holder.dataset.kind = 'canvas';
    holder.dataset.canvasId = canvas.id || '';
    holder.style.cssText = 'position:absolute; top:6px; right:6px; '
      + 'display:flex; gap:4px; z-index:50; pointer-events:auto;';

    var baseName = canvas.id || 'AIOLsci_canvas';
    var btnPng = _r183MakeButton('💾 PNG', 'Download this canvas as PNG', function () {
      _r183BlobFromCanvas(canvas, function (blob) {
        if (!blob) { _r183Flash(btnPng, '⚠', 'err'); return; }
        _r183DownloadBlob(blob, _r183Sanitize(baseName) + '.png');
      });
    });

    var btnCopy = _r183MakeButton('📋 Copy', 'Copy canvas to clipboard (paste in PowerPoint, Word, etc.)', function () {
      _r183BlobFromCanvas(canvas, function (blob) {
        _r183CopyBlob(blob, btnCopy);
      });
    });

    holder.appendChild(btnPng);
    holder.appendChild(btnCopy);
    wrap.appendChild(holder);
  }

  // ── Scanner + observer ──────────────────────────────────
  // Canvas allow-list : matrix optotype, PSF matrix, Night Driving
  // preview, and any other canvas big enough.  We do NOT attach
  // to the off-screen helper canvases (axisReticle, ndPreview at
  // width 2 px etc.) — the size guard in _r183AttachToCanvas
  // takes care of that.
  var CANVAS_IDS = [
    'canvasMatrix',
    'canvasPSFMatrix',
    'ndPreviewCanvas'
  ];

  function _r183Scan() {
    try {
      var plotEls = document.querySelectorAll('.js-plotly-plot');
      for (var i = 0; i < plotEls.length; i++) _r183AttachToPlotly(plotEls[i]);
    } catch (_) {}
    try {
      for (var c = 0; c < CANVAS_IDS.length; c++) {
        var el = document.getElementById(CANVAS_IDS[c]);
        if (el) _r183AttachToCanvas(el);
      }
    } catch (_) {}
  }

  // Coalesce mutation bursts (Plotly re-renders are heavy).
  var _scheduled = null;
  function _r183Schedule() {
    if (_scheduled) return;
    _scheduled = setTimeout(function () {
      _scheduled = null;
      _r183Scan();
    }, 120);
  }

  function _r183Init() {
    _r183Scan();
    try {
      var observer = new MutationObserver(_r183Schedule);
      observer.observe(document.body, { childList: true, subtree: true });
    } catch (_) {}
    // Also re-scan whenever Plotly fires its post-render redraw event,
    // which signals that traces have been swapped (cf. heatmap repaints).
    document.addEventListener('plotly_afterplot', _r183Schedule, true);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _r183Init);
  } else {
    _r183Init();
  }

  // Public hook : callers that purge a Plotly container manually can
  // request an immediate re-scan to re-attach the buttons.
  window._r183ExportButtons = { scan: _r183Scan, rescan: _r183Schedule };
})();
