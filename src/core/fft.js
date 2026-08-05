// src/core/fft.js
//
// Module FFT autonome (Cooley-Tukey radix-2).
// Quatre fonctions exportees implicitement via declarations top-level :
//   - fft1d(re, im, n, invert)
//   - createFFTWorkspace(gridN, padFactor)
//   - fft2d(re, im, rows, cols, invert, scratch)
//   - fftshift2d(re, im, n)
//
// Pas de dependance externe autre que Math.cos/sin/PI et Float64Array.
// Doit etre charge AVANT src/app-monolith.js dans index.html.
//
// Extrait de src/app-monolith.js sans modification de code.

// ============================================================
//  FFT MODULE — Cooley-Tukey radix-2
// ============================================================
function fft1d(re, im, n, invert) {
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = 2 * Math.PI / len * (invert ? -1 : 1);
    const wR = Math.cos(ang), wI = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cR = 1, cI = 0;
      const half = len >> 1;
      for (let j = 0; j < half; j++) {
        const a = i + j, b = a + half;
        const tR = re[b] * cR - im[b] * cI;
        const tI = re[b] * cI + im[b] * cR;
        re[b] = re[a] - tR; im[b] = im[a] - tI;
        re[a] += tR; im[a] += tI;
        const ncR = cR * wR - cI * wI;
        cI = cR * wI + cI * wR;
        cR = ncR;
      }
    }
  }
  if (invert) { for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; } }
}

/**
 * Allocate reusable FFT workspace buffers for a given grid+padding configuration.
 * All arrays are preallocated once and reused across vergence steps to avoid GC pauses.
 * @param {number} gridN - Pupil grid dimension (power of 2)
 * @param {number} padFactor - Zero-padding multiplier (typically 4 or 8)
 * @returns {FFTWorkspace}
 */
function createFFTWorkspace(gridN, padFactor) {
  const m = gridN * padFactor;
  const size = m * m;
  // O-P0.3 (Opus audit B2.8 / S6 OOM, 2026-05-06) — guard against the
  // tab-killing 8 GB allocation. A single Float64Array(size) at
  // gridN=1024 padFactor=4 = m=4096, size=16.7M, × 8 bytes × 4 buffers
  // = 0.5 GB minimum, easily 8 GB across all the workspace fields when
  // browser GC pressure piles up. The previous code simply called
  // `new Float64Array(size)` and the tab silently crashed (Chrome
  // shows "Aw, Snap!" with no message ; Firefox drops to a blank
  // panel). We now :
  //   1. Refuse upfront if `size` is implausible (> 64 M cells = 2 GB
  //      per buffer, well past safe browser limits).
  //   2. Catch RangeError on each allocation and surface a typed
  //      Error with a `code = 'FFT_WORKSPACE_OOM'` field. The caller
  //      (simulation.js) can handle this via `notifyError` instead of
  //      letting the tab die.
  // Audit 2026-07-03 (R124) — RADIX-2 GUARD. fft1d() is a Cooley-Tukey
  // radix-2 implementation: a padded dimension m = gridN·padFactor that is
  // not a power of two does NOT throw — it silently produces a corrupted
  // spectrum (wrong PSF/MTF downstream, no error surfaced). This was
  // observed live in the Synthesis fork with a 768² bench grid. Refuse
  // upfront with a typed error, like the OOM guard below.
  function _isPow2(v) { return Number.isInteger(v) && v > 0 && (v & (v - 1)) === 0; }
  if (!_isPow2(m)) {
    var msgP2 = '[createFFTWorkspace] gridN=' + gridN + ' padFactor=' + padFactor
              + ' → m=' + m + ' is not a power of two. The radix-2 FFT would '
              + 'silently corrupt the PSF/MTF. Use power-of-two gridN and padFactor '
              + '(e.g. 256×4, 512×2, 512×4, 1024×4).';
    if (typeof console !== 'undefined' && console.error) console.error(msgP2);
    var errP2 = new Error(msgP2);
    errP2.code = 'FFT_WORKSPACE_NOT_POW2';
    errP2.gridN = gridN; errP2.padFactor = padFactor; errP2.m = m;
    throw errP2;
  }
    var MAX_SAFE_SIZE = 64 * 1024 * 1024;       // 64 M cells = 0.5 GB / Float64Array
  if (!Number.isFinite(size) || size <= 0 || size > MAX_SAFE_SIZE) {
    var msg = '[createFFTWorkspace] gridN=' + gridN + ' padFactor=' + padFactor
            + ' → m=' + m + ' size=' + size
            + ' would allocate ' + Math.round(size * 8 * 4 / (1024*1024))
            + ' MB across 4 Float64 buffers — refusing to crash the tab. '
            + 'Reduce gridN (max safe ≈ 1024 with padFactor=4) or padFactor.';
    if (typeof console !== 'undefined' && console.error) console.error(msg);
    var err1 = new Error(msg);
    err1.code = 'FFT_WORKSPACE_OOM';
    err1.gridN = gridN; err1.padFactor = padFactor; err1.size = size;
    throw err1;
  }
  function _alloc(label) {
    try { return new Float64Array(size); }
    catch (e) {
      // Browser threw RangeError — heap is too fragmented for this allocation.
      var omsg = '[createFFTWorkspace] RangeError allocating "' + label
               + '" buffer of ' + size + ' cells (' + Math.round(size * 8 / (1024*1024))
               + ' MB) — the browser ran out of contiguous heap. '
               + 'Reduce gridN/padFactor or close other tabs.';
      if (typeof console !== 'undefined' && console.error) console.error(omsg);
      var err2 = new Error(omsg);
      err2.code = 'FFT_WORKSPACE_OOM';
      err2.cause = e;
      throw err2;
    }
  }
  return {
    m: m,
    re:   _alloc('re'),
    im:   _alloc('im'),
    psf:  _alloc('psf'),
    mtf:  _alloc('mtf'),
    rowR: new Float64Array(m),
    rowI: new Float64Array(m),
    colR: new Float64Array(m),
    colI: new Float64Array(m)
  };
}

// F-P2.3 (Opus follow-up S1.3, 2026-05-06) — convenience wrapper for
// user-facing call sites. Catches FFT_WORKSPACE_OOM and surfaces a
// notifyError ; returns null instead of throwing so callers can early-
// return without try/catch boilerplate. NON-user-facing call sites
// (analysis bench, calibration trial generation, golden tests) should
// keep using createFFTWorkspace directly so the error propagates and
// the developer sees the typed exception.
function createFFTWorkspaceSafe(gridN, padFactor, contextLabel) {
  try {
    return createFFTWorkspace(gridN, padFactor);
  } catch (e) {
    if (e && e.code === 'FFT_WORKSPACE_NOT_POW2') {
      var msg2 = 'Invalid FFT grid'
               + (contextLabel ? ' (' + contextLabel + ')' : '')
               + ': gridN × padFactor must be a power of two (try 256/512/1024 × 2/4).';
      if (typeof notifyError === 'function') notifyError(msg2);
      else if (typeof console !== 'undefined' && console.error) console.error('[createFFTWorkspaceSafe] ' + msg2, e.message);
      return null;
    }
    if (e && e.code === 'FFT_WORKSPACE_OOM') {
      var msg = 'Memory limit reached'
              + (contextLabel ? ' (' + contextLabel + ')' : '')
              + '. Reduce gridN (try 256 or 512) or padFactor and retry.';
      if (typeof notifyError === 'function') {
        notifyError(msg);
      } else if (typeof console !== 'undefined' && console.error) {
        console.error('[createFFTWorkspaceSafe] ' + msg, e.message);
      }
      return null;
    }
    throw e;
  }
}

/**
 * In-place 2D FFT via row-column decomposition (Cooley-Tukey radix-2).
 * @param {Float64Array} re - Real part (m × m, row-major), modified in place
 * @param {Float64Array} im - Imaginary part (m × m), modified in place
 * @param {number} rows - Number of rows
 * @param {number} cols - Number of columns
 * @param {boolean} invert - true = inverse FFT (IFFT), false = forward FFT
 * @param {FFTWorkspace} [scratch] - Optional preallocated scratch buffers
 */
function fft2d(re, im, rows, cols, invert, scratch) {
  const rowR = (scratch && scratch.rowR && scratch.rowR.length >= cols) ? scratch.rowR : new Float64Array(cols);
  const rowI = (scratch && scratch.rowI && scratch.rowI.length >= cols) ? scratch.rowI : new Float64Array(cols);
  for (let r = 0; r < rows; r++) {
    const off = r * cols;
    for (let c = 0; c < cols; c++) { rowR[c] = re[off + c]; rowI[c] = im[off + c]; }
    fft1d(rowR, rowI, cols, invert);
    for (let c = 0; c < cols; c++) { re[off + c] = rowR[c]; im[off + c] = rowI[c]; }
  }
  const colR = (scratch && scratch.colR && scratch.colR.length >= rows) ? scratch.colR : new Float64Array(rows);
  const colI = (scratch && scratch.colI && scratch.colI.length >= rows) ? scratch.colI : new Float64Array(rows);
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) { colR[r] = re[r * cols + c]; colI[r] = im[r * cols + c]; }
    fft1d(colR, colI, rows, invert);
    for (let r = 0; r < rows; r++) { re[r * cols + c] = colR[r]; im[r * cols + c] = colI[r]; }
  }
}

function fftshift2d(re, im, n) {
  const h = n >> 1;
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < h; c++) {
      const i1 = r * n + c, i2 = (r + h) * n + (c + h);
      let t = re[i1]; re[i1] = re[i2]; re[i2] = t;
      t = im[i1]; im[i1] = im[i2]; im[i2] = t;
      const i3 = r * n + (c + h), i4 = (r + h) * n + c;
      t = re[i3]; re[i3] = re[i4]; re[i4] = t;
      t = im[i3]; im[i3] = im[i4]; im[i4] = t;
    }
  }
}

