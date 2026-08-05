// src/core/utils.js
//
// Helpers pures partages par les modules de src/core/.
//
// Les fonctions ici sont completement autonomes (Math + types natifs
// uniquement). Ce module est un prerequis pour que src/core/ puisse etre
// obfusque comme bloc sans dependre de code externe.
//
// 5 fonctions :
//   - bilinearSample2D(data, n, x, y)     : interpolation bilineaire grille carree
//   - attachUniformGridMeta(grid)          : attache x0, y0, dx, dy, invDx, invDy
//                                             a un objet grille, pour interp O(1)
//   - chromaticFocusShiftD(lambdaNm, cfg)  : lookup du shift de focus chromatique
//                                             dans une Map cfg.polyShiftByNm
//   - isPowerOfTwo(n)                      : test puissance de 2 (FFT-friendly)
//   - parseFloatSafe(val, fallback)        : parseFloat that returns fallback on
//                                             non-finite (used by UI input readers)
//
// Doit etre charge AVANT les autres modules de src/core/.

// ─── Interpolation bilineaire sur grille carree n x n ───
// x, y sont des coordonnees flottantes en unites de pixels (0..n-1).
// Renvoie NaN si (x, y) tombe hors de la grille.
function bilinearSample2D(data, n, x, y) {
  const ix = Math.floor(x), iy = Math.floor(y);
  if (ix < 0 || iy < 0 || ix >= n - 1 || iy >= n - 1) return NaN;
  const tx = x - ix, ty = y - iy;
  const z00 = data[iy * n + ix];
  const z10 = data[iy * n + ix + 1];
  const z01 = data[(iy + 1) * n + ix];
  const z11 = data[(iy + 1) * n + ix + 1];
  return z00 * (1 - tx) * (1 - ty)
       + z10 * tx * (1 - ty)
       + z01 * (1 - tx) * ty
       + z11 * tx * ty;
}

// ─── Attache les meta donnees d'une grille uniforme ───
// Pour une grille {x: [...], y: [...]} supposee uniforme, precompute x0, y0,
// dx, dy et leurs inverses. Ca rend l'interpolation O(1) ensuite.
function attachUniformGridMeta(grid) {
  if (grid.x.length >= 2) {
    grid.x0 = grid.x[0]; grid.y0 = grid.y[0];
    grid.dx = grid.x[1] - grid.x[0]; grid.dy = grid.y[1] - grid.y[0];
    grid.invDx = 1.0 / grid.dx; grid.invDy = 1.0 / grid.dy;
  }
  return grid;
}

// ─── Shift de focus chromatique depuis la config polychromatique ───
// cfg.polyShiftByNm est une Map<nm_rounded, shiftD> construite en amont.
// Renvoie 0 si mode mono ou nm inconnue.
function chromaticFocusShiftD(lambdaNm, cfg) {
  if (!cfg.polyEnabled || !cfg.polyShiftByNm) return 0;
  return cfg.polyShiftByNm.get(Math.round(lambdaNm)) || 0;
}

// ─── Test puissance de 2 (contrainte FFT radix-2) ───
function isPowerOfTwo(n) {
  return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;
}

// ─── parseFloat safe (GPT-P1.5 round-3 audit, 2026-05-07) ───
// Returns `fallback` (undefined-safe) when the input is non-finite ;
// preserves zero values (the audit flagged that `parseFloat(val) || 0`
// would corrupt legitimate zeros). Used by every UI input reader
// (configBridge, internalTools) ; the function existed in
// `analysis/distanceRobustness.js` but that file is not always loaded
// before the readers, producing a `ReferenceError` on real flows.
// Defining it here in `core/utils.js` (loaded very early, before any
// UI module) makes the package self-sufficient.
function parseFloatSafe(val, fallback) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : fallback;
  var s = String(val == null ? '' : val).trim();
  // R287 audit: UI users commonly type French/EU decimal commas. Native
  // parseFloat('0,25') returns 0, silently cancelling small decentrations,
  // chord-alpha values and biometric distances.  Normalize the simple
  // decimal-comma case here because this helper is the shared UI reader.
  if (s.indexOf(',') >= 0 && s.indexOf('.') < 0) s = s.replace(',', '.');
  var v = parseFloat(s);
  return Number.isFinite(v) ? v : fallback;
}
