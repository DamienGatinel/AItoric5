// src/ui/console.js
//
// Extrait de src/app-monolith.js sans modification.
// 6 fonctions (APP=0, DOM=3).
// Liste : log, _showToast, _dismissToast, notifyError, notifyWarning, notifyInfo

// ============================================================
//  CONSOLE LOG
// ============================================================
const consoleEl = (/** @type {HTMLElement} */ (document.getElementById('consoleOut')));
function log(msg) { consoleEl.textContent += msg + '\n'; consoleEl.scrollTop = consoleEl.scrollHeight; }

// ── User-facing notification system (toast-based) ──
// Levels: 'error' (red, 8s), 'warning' (amber, 6s), 'info' (blue, 4s)
function _showToast(msg, level, durationMs) {
  var container = /** @type {HTMLElement|null} */ (document.getElementById('aiolToastContainer'));
  if (!container) { console.warn('[TOAST] No container'); alert(msg); return; }
  var icons = { error: '\u26d4', warning: '\u26a0\ufe0f', info: '\u2139\ufe0f' };
  var el = document.createElement('div');
  el.className = 'aiol-toast toast-' + level;
  el.innerHTML = '<span class="toast-icon">' + (icons[level] || '') + '</span>'
    + '<span class="toast-body"></span>'
    + '<button class="toast-close" aria-label="Close">\u00d7</button>';
  (/** @type {HTMLElement} */ (el.querySelector('.toast-body'))).textContent = msg;
  var timer = setTimeout(function() { _dismissToast(el); }, durationMs);
  (/** @type {HTMLElement} */ (el.querySelector('.toast-close'))).onclick = function() { clearTimeout(timer); _dismissToast(el); };
  container.appendChild(el);
  while (container.children.length > 5) container.removeChild(container.firstChild);
}
function _dismissToast(el) {
  if (!el || !el.parentNode) return;
  el.classList.add('toast-exit');
  setTimeout(function() { if (el.parentNode) el.parentNode.removeChild(el); }, 320);
}
function notifyError(msg) {
  log('[ERROR] ' + msg);
  _showToast(msg, 'error', 8000);
}
function notifyWarning(msg) {
  log('[WARN] ' + msg);
  _showToast(msg, 'warning', 6000);
}
function notifyInfo(msg) {
  log('[INFO] ' + msg);
  _showToast(msg, 'info', 4000);
}

// ============================================================
//  HTML ESCAPING (RQ-P1-06 — audit Round 16)
// ============================================================
// Centralised defensive helpers for any UI code that does string→DOM
// interpolation via `innerHTML`. Audit Round 16 reproduced an XSS surface
// via a hostile filename like `'><img src=x onerror=alert(1)>` injected
// into the file-inventory `innerHTML`. Defining them here (console.js is
// loaded very early in index.html) guarantees availability for all
// downstream UI helpers (internalTools, calibrationTool, etc.).
//
// Best practice : prefer `textContent` over `innerHTML` whenever you
// inject untrusted data. Use these helpers only when `innerHTML` is the
// only option (e.g. template strings that mix safe markup + user input).
function escapeHtml(s) {
  if (s == null) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
function escapeAttr(s) {
  // Strict version for HTML attributes : prevents both quote-escape AND
  // tag-injection patterns. Identical to escapeHtml for safety — attribute
  // injection requires neutralising the same five chars.
  return escapeHtml(s);
}
// Expose on window for legacy non-module callers that do `if (typeof
// escapeHtml === 'function')` and for global access in inline event
// handlers.
if (typeof window !== 'undefined') {
  window.escapeHtml = escapeHtml;
  window.escapeAttr = escapeAttr;
}

