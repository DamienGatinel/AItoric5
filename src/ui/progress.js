// src/ui/progress.js
//
// Extrait de src/app-monolith.js sans modification.
// 7 fonctions (APP=0, DOM=10).
// Liste : requestAbort, clearAbort, setProgress, setLocalProgress, sleep, enterComputingState, exitComputingState

// ============================================================
//  PROGRESS
// ============================================================
var _abortRequested = false; // global abort flag (shared)

// ── Abort management (concurrent-safe) ──
// Any cancel sets the global flag; clear only resets when NO analysis is running.
function requestAbort() { _abortRequested = true; }

// GPT16-P1.2 (round-18 GPT-5.5 audit, 2026-05-08) — robust to
// missing global flags. Round 18 reproduced live a ReferenceError
// when the audit package loaded without the monolith
// (simRunning / _poseRunning live in app-monolith.js, not in
// support/). The new implementation uses `typeof` guards so a
// missing flag reads as "not running".
function clearAbort() {
  var anyRunning =
       (typeof simRunning      !== 'undefined' && simRunning)
    || (typeof _toricRunning   !== 'undefined' && _toricRunning)
    || (typeof _hoaRunning     !== 'undefined' && _hoaRunning)
    || (typeof _poseRunning    !== 'undefined' && _poseRunning);
  if (!anyRunning) _abortRequested = false;
}

// ── Progress ──
// Main sim uses setProgress (global bar); sub-analyses use setLocalProgress directly.
function setProgress(pct, text) {
  const fill = document.getElementById('progressFill');
  const txt = document.getElementById('progressText');
  if (fill) fill.style.width = pct + '%';
  if (txt) txt.textContent = text || '';
}
function setLocalProgress(barIdOrClass, pct) {
  // Cherche d'abord par ID (retrocompatibilite), puis par classe (barres
  // dupliquees dans plusieurs sections, comme .poseProgressFill).
  var bars = [];
  var byId = document.getElementById(barIdOrClass);
  if (byId) bars.push(byId);
  var byClass = document.getElementsByClassName(barIdOrClass);
  for (var i = 0; i < byClass.length; i++) bars.push(byClass[i]);
  if (bars.length === 0) return;
  var width = Math.min(100, Math.max(0, pct)) + '%';
  var display = pct > 0 && pct < 100 ? '' : 'none';
  for (var j = 0; j < bars.length; j++) {
    bars[j].style.width = width;
    if (bars[j].parentElement) bars[j].parentElement.style.display = display;
  }
}

function sleep(ms) {
  return new Promise(function(resolve, reject) {
    setTimeout(function() {
      if (_abortRequested) reject(new Error('__ABORT__'));
      else resolve();
    }, ms);
  });
}

// ── Run/Cancel UI helpers ──
function enterComputingState(labelId, cancelId, wrapId, computingText) {
  var label = document.getElementById(labelId);
  var cancel = document.getElementById(cancelId);
  var wrap = document.getElementById(wrapId);
  if (label) {
    label.setAttribute('data-orig-text', label.textContent);
    label.textContent = computingText || 'Computing\u2026';
    label.classList.add('computing-text');
    label.style.color = '';
  }
  if (cancel) cancel.style.display = '';
  if (wrap) { wrap.classList.remove('disabled'); wrap.classList.add('running'); }
}
function exitComputingState(labelId, cancelId, wrapId) {
  var label = document.getElementById(labelId);
  var cancel = document.getElementById(cancelId);
  var wrap = document.getElementById(wrapId);
  if (label) {
    var orig = label.getAttribute('data-orig-text');
    if (orig) label.textContent = orig;
    label.classList.remove('computing-text');
    label.style.color = '#0f3460';
  }
  if (cancel) cancel.style.display = 'none';
  if (wrap) wrap.classList.remove('running');
}

