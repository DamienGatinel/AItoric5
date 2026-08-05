// src/ui/domHelpers.js
//
// Helpers DOM de base : getElement typed wrappers, event binding.
// Doit etre charge TRES TOT car utilise par plusieurs modules qui font du binding
// au niveau top (src/analysis/mainSimulation.js, iolPositionDistance.js).
//
// Extrait de src/app-monolith.js sans modification de code.

// ══════════════════════════════════════════════════════════════════
// TYPED DOM HELPERS — eliminate @ts-check getElementById noise
// ══════════════════════════════════════════════════════════════════

/**
 * @template {HTMLElement} T
 * @param {string} id
 * @returns {T}
 */
function mustGetEl(id) {
  const el = document.getElementById(id);
  if (!el) throw new Error('Missing DOM element #' + id);
  return /** @type {T} */ (el);
}

/** @param {string} id @returns {HTMLInputElement} */
function inputEl(id) { return /** @type {HTMLInputElement} */ (mustGetEl(id)); }
/** @param {string} id @returns {HTMLSelectElement} */
function selectEl(id) { return /** @type {HTMLSelectElement} */ (mustGetEl(id)); }
/** @param {string} id @returns {HTMLCanvasElement} */
function canvasEl(id) { return /** @type {HTMLCanvasElement} */ (mustGetEl(id)); }

/**
 * @param {string|HTMLElement} target
 * @param {string} evt
 * @param {(ev: Event) => void} handler
 */
function on(target, evt, handler) {
  const el = typeof target === 'string' ? document.getElementById(target) : target;
  if (!el) {
    console.warn('[bind] missing element:', target);
    return;
  }
  el.addEventListener(evt, handler);
}

