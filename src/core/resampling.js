// src/core/resampling.js
//
// Audit A6.5 — moved here from src/render/canvas2d.js so that the
// optics core (src/core/opticsPipeline.js) and the headless test
// runner (src/tests/selfTests.js) do NOT depend on the render/UI
// layer for grid uniformity checks and resampling. The functions are
// pure : no DOM, no canvas, no APP state.
//
// Public symbols (declared on `window` for the no-bundler runtime) :
//   axisIsUniform(axis, tolerancePct=1)   — true if axis is uniformly spaced
//   resampleToUniformGrid(data)           — bilinear resample of a 2-D grid
//                                           onto a regular axis set
//
// Dependencies : `linspace` (src/core/math.js), so this file MUST be
// loaded after src/core/math.js and BEFORE any consumer
// (src/core/opticsPipeline.js, src/render/canvas2d.js, src/tests/*).

// ── Test that an axis is uniformly spaced (within ± tolerancePct %) ──
function axisIsUniform(axis, tolerancePct) {
  if (!axis || axis.length < 2) return true;
  if (tolerancePct == null) tolerancePct = 1.0;
  var d0 = axis[1] - axis[0];
  if (!Number.isFinite(d0) || d0 <= 0) return false;
  for (var i = 2; i < axis.length; i++) {
    var d = axis[i] - axis[i - 1];
    if (!Number.isFinite(d) || d <= 0) return false;
    if (Math.abs(d - d0) / Math.abs(d0) > tolerancePct / 100) return false;
  }
  return true;
}

// ── Resample a 2-D wavefront grid onto a regular axis set ──
// Input : { x: [...], y: [...], w: [...], nx, ny, ... } where w is the
// flat row-major data of size nx*ny on a possibly non-uniform (x, y).
// Output : same object with x, y, w replaced by uniform versions, and
//          a `_resampled = true` flag.
function resampleToUniformGrid(data) {
  var nx = data.nx || data.x.length;
  var ny = data.ny || data.y.length;
  var oldX = data.x, oldY = data.y, oldW = data.w;

  // Build new uniform axes spanning the same range
  var newX = linspace(oldX[0], oldX[nx - 1], nx);
  var newY = linspace(oldY[0], oldY[ny - 1], ny);
  var newW = new Float64Array(nx * ny);

  // Binary search: find index i such that axis[i] <= val < axis[i+1]
  function findBracket(axis, n, val) {
    var lo = 0, hi = n - 2;
    while (lo < hi) {
      var mid = (lo + hi + 1) >> 1;
      if (axis[mid] <= val) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  // Bilinear resampling from non-uniform → uniform using real coordinates
  for (var jy = 0; jy < ny; jy++) {
    var yq = newY[jy];
    var iy0, wy;
    if (yq <= oldY[0]) { iy0 = 0; wy = 0; }
    else if (yq >= oldY[ny - 1]) { iy0 = ny - 2; wy = 1; }
    else { iy0 = findBracket(oldY, ny, yq); wy = (yq - oldY[iy0]) / (oldY[iy0 + 1] - oldY[iy0]); }
    var iy1 = iy0 + 1;

    for (var jx = 0; jx < nx; jx++) {
      var xq = newX[jx];
      var ix0, wx;
      if (xq <= oldX[0]) { ix0 = 0; wx = 0; }
      else if (xq >= oldX[nx - 1]) { ix0 = nx - 2; wx = 1; }
      else { ix0 = findBracket(oldX, nx, xq); wx = (xq - oldX[ix0]) / (oldX[ix0 + 1] - oldX[ix0]); }
      var ix1 = ix0 + 1;

      var v00 = oldW[iy0 * nx + ix0];
      var v10 = oldW[iy0 * nx + ix1];
      var v01 = oldW[iy1 * nx + ix0];
      var v11 = oldW[iy1 * nx + ix1];

      if (!Number.isFinite(v00) || !Number.isFinite(v10) || !Number.isFinite(v01) || !Number.isFinite(v11)) {
        newW[jy * nx + jx] = NaN;
      } else {
        newW[jy * nx + jx] = v00 * (1 - wx) * (1 - wy) + v10 * wx * (1 - wy) + v01 * (1 - wx) * wy + v11 * wx * wy;
      }
    }
  }

  data.x = newX;
  data.y = newY;
  data.w = newW;
  data.nx = nx;
  data.ny = ny;
  data._resampled = true;
  return data;
}
