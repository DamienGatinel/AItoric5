// src/core/bfs.js
//
// Extrait de src/app-monolith.js sans modification.
// 2 fonctions (APP=0, DOM=0).

// ============================================================
//  BFS HELPER FUNCTIONS
// ============================================================
function fitBFS(x, y, z, nx, ny, fitRadiusMm) {
  // Fit sphere to elevation data within fitRadiusMm using least-squares
  // x^2+y^2+z^2 + ax + by + cz + d = 0
  // Returns {cx, cy, cz, radius}
  let ATA = [[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]];
  let ATb = [0,0,0,0];
  let n = 0;
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const zv = z[iy * nx + ix];
      const xv = x[ix], yv = y[iy];
      if (!Number.isFinite(zv)) continue;
      if (Math.hypot(xv, yv) > fitRadiusMm) continue;
      const row = [xv, yv, zv, 1];
      const target = -(xv*xv + yv*yv + zv*zv);
      for (let i = 0; i < 4; i++) {
        ATb[i] += row[i] * target;
        for (let j = 0; j < 4; j++) ATA[i][j] += row[i] * row[j];
      }
      n++;
    }
  }
  if (n < 8) return null;
  // Solve 4x4 via Gaussian elimination
  const M = ATA.map((r,i) => [...r, ATb[i]]);
  for (let col = 0; col < 4; col++) {
    let maxRow = col;
    for (let r = col+1; r < 4; r++) if (Math.abs(M[r][col]) > Math.abs(M[maxRow][col])) maxRow = r;
    [M[col], M[maxRow]] = [M[maxRow], M[col]];
    if (Math.abs(M[col][col]) < 1e-15) return null;
    for (let r = col+1; r < 4; r++) {
      const f = M[r][col] / M[col][col];
      for (let c = col; c < 5; c++) M[r][c] -= f * M[col][c];
    }
  }
  const sol = [0,0,0,0];
  for (let i = 3; i >= 0; i--) {
    sol[i] = M[i][4];
    for (let j = i+1; j < 4; j++) sol[i] -= M[i][j] * sol[j];
    sol[i] /= M[i][i];
  }
  const cx = -sol[0]/2, cy = -sol[1]/2, cz = -sol[2]/2;
  const R2 = cx*cx + cy*cy + cz*cz - sol[3];
  return R2 > 0 ? {cx, cy, cz, radius: Math.sqrt(R2)} : null;
}

function computeElevVsBFS(x, y, z, nx, ny, sphere) {
  // Returns Float64Array of (sphere_sag - z) in µm
  const result = new Float64Array(ny * nx);
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const idx = iy * nx + ix;
      const zv = z[idx];
      if (!Number.isFinite(zv)) { result[idx] = NaN; continue; }
      const rr2 = (x[ix]-sphere.cx)**2 + (y[iy]-sphere.cy)**2;
      const inside = sphere.radius**2 - rr2;
      if (inside < 0) { result[idx] = NaN; continue; }
      const sphSag = sphere.cz - Math.sqrt(inside);
      result[idx] = (sphSag - zv) * 1000; // mm to µm
    }
  }
  return result;
}

