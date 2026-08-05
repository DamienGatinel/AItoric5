// src/core/math.js
//
// Utilitaires mathematiques autonomes.
// Cinq fonctions exportees implicitement via declarations top-level :
//   - linspace(a, b, n)                    -> Float64Array lineairement espace
//   - bilinearInterp(grid, z, xq, yq)      -> interp. bilineaire, grille uniforme O(1)
//   - bilinearInterpSlow(xArr, yArr, z, xq, yq) -> interp. bilineaire, grille non-uniforme
//   - gradient2d(z, y, x)                  -> gradient 2D par differences centrees
//   - jetColor(t)                          -> colormap jet -> [r, g, b]
//
// Pas de dependance externe autre que Math.* et Float64Array.
// Doit etre charge AVANT src/app-monolith.js dans index.html.
//
// Extrait de src/app-monolith.js sans modification de code.

// ============================================================
//  MATH UTILITIES
// ============================================================
function linspace(a, b, n) {
  const arr = new Float64Array(n);
  const step = (b - a) / (n - 1);
  for (let i = 0; i < n; i++) arr[i] = a + i * step;
  return arr;
}

// Fast bilinear interpolation for uniform grids (O(1) index lookup)
function bilinearInterp(grid, zData, xq, yq) {
  // grid must have: x0, y0, invDx, invDy, nx, ny (from attachUniformGridMeta)
  const fx = (xq - grid.x0) * grid.invDx;
  const fy = (yq - grid.y0) * grid.invDy;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  if (ix < 0 || iy < 0 || ix >= grid.nx - 1 || iy >= grid.ny - 1) return NaN;
  const tx = fx - ix;
  const ty = fy - iy;
  const i00 = iy * grid.nx + ix;
  const z00 = zData[i00], z10 = zData[i00 + 1];
  const z01 = zData[i00 + grid.nx], z11 = zData[i00 + grid.nx + 1];
  if (z00 !== z00 || z10 !== z10 || z01 !== z01 || z11 !== z11) return NaN; // NaN check
  return z00 * (1 - tx) * (1 - ty) + z10 * tx * (1 - ty) + z01 * (1 - tx) * ty + z11 * tx * ty;
}

// Legacy fallback for non-uniform grids (used nowhere after refactor, kept for safety)
function bilinearInterpSlow(xArr, yArr, zData, xq, yq) {
  const nx = xArr.length, ny = yArr.length;
  if (xq < xArr[0] || xq > xArr[nx - 1] || yq < yArr[0] || yq > yArr[ny - 1]) return NaN;
  let ix = 0;
  while (ix < nx - 2 && xArr[ix + 1] < xq) ix++;
  let iy = 0;
  while (iy < ny - 2 && yArr[iy + 1] < yq) iy++;
  const x0 = xArr[ix], x1 = xArr[ix + 1], y0 = yArr[iy], y1 = yArr[iy + 1];
  const dx = x1 - x0, dy = y1 - y0;
  if (Math.abs(dx) < 1e-15 || Math.abs(dy) < 1e-15) return zData[iy * nx + ix];
  const tx = (xq - x0) / dx, ty = (yq - y0) / dy;
  const z00 = zData[iy * nx + ix], z10 = zData[iy * nx + ix + 1];
  const z01 = zData[(iy + 1) * nx + ix], z11 = zData[(iy + 1) * nx + ix + 1];
  return z00 * (1 - tx) * (1 - ty) + z10 * tx * (1 - ty) + z01 * (1 - tx) * ty + z11 * tx * ty;
}

function gradient2d(z, y, x) {
  const ny = y.length, nx = x.length;
  const dzdx = new Float64Array(ny * nx);
  const dzdy = new Float64Array(ny * nx);
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const idx = iy * nx + ix;
      if (ix === 0) dzdx[idx] = (z[idx + 1] - z[idx]) / (x[1] - x[0]);
      else if (ix === nx - 1) dzdx[idx] = (z[idx] - z[idx - 1]) / (x[nx - 1] - x[nx - 2]);
      else dzdx[idx] = (z[idx + 1] - z[idx - 1]) / (x[ix + 1] - x[ix - 1]);
      if (iy === 0) dzdy[idx] = (z[(iy + 1) * nx + ix] - z[idx]) / (y[1] - y[0]);
      else if (iy === ny - 1) dzdy[idx] = (z[idx] - z[(iy - 1) * nx + ix]) / (y[ny - 1] - y[ny - 2]);
      else dzdy[idx] = (z[(iy + 1) * nx + ix] - z[(iy - 1) * nx + ix]) / (y[iy + 1] - y[iy - 1]);
    }
  }
  return { dzdx, dzdy };
}

function jetColor(t) {
  t = Math.max(0, Math.min(1, t));
  let r, g, b;
  if (t < 0.125) { r = 0; g = 0; b = 0.5 + t * 4; }
  else if (t < 0.375) { r = 0; g = (t - 0.125) * 4; b = 1; }
  else if (t < 0.625) { r = (t - 0.375) * 4; g = 1; b = 1 - (t - 0.375) * 4; }
  else if (t < 0.875) { r = 1; g = 1 - (t - 0.625) * 4; b = 0; }
  else { r = 1 - (t - 0.875) * 4; g = 0; b = 0; }
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}

// ┌──────────────────────────────────────────────────────────────────────────┐

