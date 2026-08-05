// src/io/parserUtils.js
//
// Utilitaires partages par les parsers CSV/XLSX d'instruments
// (MS39, Anterion, parsers polaires, etc.).
//
// 4 fonctions pures :
//   - polarToCartesianGrid(...)       : reechantillonne une carte polaire en grille cartesienne
//   - polarRadiusToDiopters(...)      : convertit rayon (mm) -> dioptries (deltaN=0.3375 par defaut)
//   - createPolarParserHelpers(...)   : factory de helpers pour un parser polaire
//   - gridRadiusToDiopters(grid, dN)  : conversion pour grille cartesienne
//
// Aucune dependance externe (Math.* + Float64Array).
// Doit etre charge AVANT src/app-monolith.js.
// Extrait de src/app-monolith.js sans modification de code.

// ============================================================
//  PARSER UTILITIES (shared by MS39, Anterion, polar parsers)
// ============================================================

// GPT17-P1.3 (round-19 GPT-5.5 audit, 2026-05-08) — CSV/DSV
// tokenizer with proper quote handling, hoisted from opdscanParser.js
// because implantParser.js (a primary clinical-flow file) depends
// on it. Round 19 reproduced live a `ReferenceError:
// parseDelimitedCSVLine is not defined` when implantParser was
// loaded without opdscanParser. The function is now in
// parserUtils.js (loaded earlier in the dependency chain) and
// opdscanParser.js keeps a thin wrapper for backwards compat.
function parseDelimitedCSVLine(line, sep) {
  sep = sep || ',';
  var result = [];
  var current = '';
  var inQuotes = false;
  for (var i = 0; i < line.length; i++) {
    var ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === sep) {
        result.push(current);
        current = '';
      } else {
        current += ch;
      }
    }
  }
  result.push(current);
  return result;
}

// Interpolate a polar (r, theta) dataset onto a Cartesian (x, y) grid.
// polarData: 2D array [radialIndex][meridianIndex], radii: Float64Array,
// xArr/yArr: Cartesian axis arrays, nGrid: grid dimension, angStep: radian step.
function polarToCartesianGrid(polarData, radii, xArr, yArr, nGrid, angStep) {
  var nRadii = radii.length;
  var nMeridians = Math.round(2 * Math.PI / angStep);
  var z = new Float64Array(nGrid * nGrid);
  z.fill(NaN);
  for (var iy = 0; iy < nGrid; iy++) {
    var yy = yArr[iy];
    for (var ix = 0; ix < nGrid; ix++) {
      var xx = xArr[ix];
      var r = Math.sqrt(xx * xx + yy * yy);
      if (r > radii[nRadii - 1] + 0.001) continue;
      var rIdx = 0;
      while (rIdx < nRadii - 1 && radii[rIdx + 1] < r) rIdx++;
      if (rIdx >= nRadii - 1) rIdx = nRadii - 2;
      var r0 = radii[rIdx], r1 = radii[rIdx + 1];
      var tr = (r1 > r0 + 1e-12) ? Math.max(0, Math.min(1, (r - r0) / (r1 - r0))) : 0;
      var theta = Math.atan2(yy, xx);
      if (theta < 0) theta += 2 * Math.PI;
      var aIdx = theta / angStep;
      var a0 = Math.floor(aIdx) % nMeridians;
      var a1 = (a0 + 1) % nMeridians;
      var ta = aIdx - Math.floor(aIdx);
      var row0 = polarData[rIdx], row1 = polarData[rIdx + 1];
      if (!row0 || !row1) continue;
      if (a0 >= row0.length || a1 >= row0.length || a0 >= row1.length || a1 >= row1.length) continue;
      var v00 = row0[a0], v01 = row0[a1];
      var v10 = row1[a0], v11 = row1[a1];
      if (!isFinite(v00) || !isFinite(v01) || !isFinite(v10) || !isFinite(v11)) continue;
      z[iy * nGrid + ix] = v00 * (1 - tr) * (1 - ta) + v01 * (1 - tr) * ta +
                            v10 * tr * (1 - ta) + v11 * tr * ta;
    }
  }
  return z;
}

// Convert polar radius-of-curvature (mm) array to polar diopters (keratometric).
function polarRadiusToDiopters(polarData) {
  var nKerat = 337.5;
  var dPolar = [];
  for (var ri = 0; ri < polarData.length; ri++) {
    if (!polarData[ri]) { dPolar.push(null); continue; }
    var row = new Array(polarData[ri].length);
    for (var ci = 0; ci < polarData[ri].length; ci++) {
      var rv = polarData[ri][ci];
      row[ci] = (isFinite(rv) && Math.abs(rv) > 0.01) ? (nKerat / rv) : NaN;
    }
    dPolar.push(row);
  }
  return dPolar;
}

// Factory: creates bound parser helpers for a given polar grid setup.
// Eliminates repeated local definitions of polarToCartesian / radiusToDiopters
// across individual parser functions.
function createPolarParserHelpers(radii, xArr, yArr, nGrid, angStep) {
  return {
    polarToCartesian: function(polarData) {
      return polarToCartesianGrid(polarData, radii, xArr, yArr, nGrid, angStep);
    },
    radiusToDiopters: function(polarData) {
      return polarRadiusToDiopters(polarData);
    }
  };
}

// Convert a uniform Cartesian grid of radii (mm) to diopters: D = deltaN * 1000 / r.
// Works on grid objects with .z / .x / .y / .nx / .ny properties.
function gridRadiusToDiopters(grid, deltaN) {
  if (!grid) return null;
  var zD = new Float64Array(grid.z.length);
  for (var i = 0; i < grid.z.length; i++) {
    var r = grid.z[i];
    zD[i] = (Number.isFinite(r) && Math.abs(r) > 1e-8) ? (deltaN * 1000) / r : NaN;
  }
  return attachUniformGridMeta({ x: grid.x, y: grid.y, z: zD, nx: grid.nx, ny: grid.ny });
}

// ============================================================
//  R93 — POSTERIOR CORNEA SMOOTHING (real-data noise reduction)
// ============================================================
// Pentacam Scheimpflug imaging is intrinsically ~2× noisier on the
// posterior surface than on the anterior. The optical contribution
// of the posterior is dampened by Δn = 0.040 (cornea→aqueous) vs
// Δn = 0.376 (air→cornea), but its high-frequency measurement noise
// still leaks into the wavefront and shows up as extra HOA that
// Zemax's spline-cubic Grid Sag reconstruction smooths out.
//
// This module applies an isotropic 2D Gaussian filter to
// `backRelFront` (the posterior surface stored relative to the
// anterior) BEFORE the optical pipeline consumes it. Synthetic
// analytic surfaces (biconic Arizona via internalTools) are
// unaffected — they don't go through these parsers. On real
// Pentacam/MS39/Anterion/Scansys/OPDScan data, the convolution
// is shape-preserving for the low-frequency content (defocus,
// astigmatism, primary spherical) while removing pixel-level
// noise that does not represent real anatomy.
//
// Default σ = 100 µm = 1 grid step on the standard 121×121 grid.
// Configurable via localStorage keys:
//   aiolsci_smooth_posterior          = '0' to disable (default ON)
//   aiolsci_smooth_posterior_sigma_um = number in [0, 500], default 100
//
// Anterior is intentionally NOT smoothed. Its noise level is lower
// (Δn coefficient is 9× larger so any smoothing would visibly
// change the topo, and the measurement SNR is better).
function _readPosteriorSmoothingSettings() {
  var enabled = true;
  var sigmaUm = 100;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      var sE = window.localStorage.getItem('aiolsci_smooth_posterior');
      if (sE === '0' || sE === 'false' || sE === 'off') enabled = false;
      var sS = window.localStorage.getItem('aiolsci_smooth_posterior_sigma_um');
      if (sS != null && sS !== '') {
        var v = parseFloat(sS);
        if (Number.isFinite(v) && v >= 0 && v <= 500) sigmaUm = v;
      }
    }
  } catch (_) {}
  return { enabled: enabled, sigmaUm: sigmaUm };
}

// Separable 2D Gaussian convolution on a regular grid. NaN-tolerant
// (each output node renormalizes by the sum of weights of finite
// neighbours, so isolated NaN holes are filled but boundary NaN
// regions stay NaN). Returns a new Float64Array of same length.
function gaussianSmooth2D(z, nx, ny, sigmaPx) {
  if (!(sigmaPx > 0) || !z) return z;
  var kernelRadius = Math.max(2, Math.ceil(3 * sigmaPx));
  var twoSig2 = 2 * sigmaPx * sigmaPx;
  var K = 2 * kernelRadius + 1;
  var kernel = new Float64Array(K);
  var kSum = 0;
  for (var k = -kernelRadius; k <= kernelRadius; k++) {
    kernel[k + kernelRadius] = Math.exp(-(k * k) / twoSig2);
    kSum += kernel[k + kernelRadius];
  }
  for (var ki = 0; ki < K; ki++) kernel[ki] /= kSum;

  var tmp = new Float64Array(nx * ny);
  var out = new Float64Array(nx * ny);

  // Pass 1 : convolve along X (rows)
  for (var iy = 0; iy < ny; iy++) {
    var rowOff = iy * nx;
    for (var ix = 0; ix < nx; ix++) {
      var acc = 0, w = 0;
      for (var kk = -kernelRadius; kk <= kernelRadius; kk++) {
        var jx = ix + kk;
        if (jx < 0 || jx >= nx) continue;
        var v = z[rowOff + jx];
        if (!Number.isFinite(v)) continue;
        var kw = kernel[kk + kernelRadius];
        acc += kw * v;
        w   += kw;
      }
      tmp[rowOff + ix] = w > 0 ? acc / w : NaN;
    }
  }
  // Pass 2 : convolve along Y (cols)
  for (var iyB = 0; iyB < ny; iyB++) {
    var rowOffB = iyB * nx;
    for (var ixB = 0; ixB < nx; ixB++) {
      var accB = 0, wB = 0;
      for (var kkB = -kernelRadius; kkB <= kernelRadius; kkB++) {
        var jy = iyB + kkB;
        if (jy < 0 || jy >= ny) continue;
        var vB = tmp[jy * nx + ixB];
        if (!Number.isFinite(vB)) continue;
        var kwB = kernel[kkB + kernelRadius];
        accB += kwB * vB;
        wB   += kwB;
      }
      out[rowOffB + ixB] = wB > 0 ? accB / wB : NaN;
    }
  }
  return out;
}

// Fit z(x,y) = a0 + ax*x + ay*y + axx*x² + axy*x*y + ayy*y² on the
// actual finite support. Posterior smoothing may remove spatial noise, but it
// must not rewrite the carrier curvature: axx/axy/ayy contain the low-order
// posterior sphere and astigmatism that drive a toric-IOL prescription.
function _fitPosteriorQuadraticTrend(z, surf, validReference) {
  if (!z || !surf || !surf.x || !surf.y || !surf.nx || !surf.ny) return null;
  var nCoef = 6, A = new Float64Array(nCoef * nCoef), b = new Float64Array(nCoef);
  var n = 0;
  for (var iy = 0; iy < surf.ny; iy++) {
    var y = +surf.y[iy];
    if (!Number.isFinite(y)) continue;
    for (var ix = 0; ix < surf.nx; ix++) {
      var idx = iy * surf.nx + ix;
      if (validReference && !Number.isFinite(validReference[idx])) continue;
      var value = +z[idx], x = +surf.x[ix];
      if (!Number.isFinite(value) || !Number.isFinite(x)) continue;
      // Preserve the optical zone, not the sparsely sampled far periphery.
      // All supported analysis pupils are <= 6 mm, hence a 3-mm radius.
      if (x*x + y*y > 9.0000001) continue;
      var q = [1, x, y, x*x, x*y, y*y];
      for (var r = 0; r < nCoef; r++) {
        b[r] += q[r] * value;
        for (var c = 0; c < nCoef; c++) A[r*nCoef + c] += q[r] * q[c];
      }
      n++;
    }
  }
  if (n < 24) return null;
  // Small dense Gaussian elimination with partial pivoting.
  for (var k = 0; k < nCoef; k++) {
    var pivot = k, best = Math.abs(A[k*nCoef + k]);
    for (var rr = k + 1; rr < nCoef; rr++) {
      var av = Math.abs(A[rr*nCoef + k]);
      if (av > best) { best = av; pivot = rr; }
    }
    if (!(best > 1e-12)) return null;
    if (pivot !== k) {
      for (var cc = k; cc < nCoef; cc++) {
        var tmp = A[k*nCoef + cc]; A[k*nCoef + cc] = A[pivot*nCoef + cc]; A[pivot*nCoef + cc] = tmp;
      }
      var tb = b[k]; b[k] = b[pivot]; b[pivot] = tb;
    }
    var diag = A[k*nCoef + k];
    for (var r2 = k + 1; r2 < nCoef; r2++) {
      var f = A[r2*nCoef + k] / diag;
      if (!Number.isFinite(f) || Math.abs(f) < 1e-30) continue;
      A[r2*nCoef + k] = 0;
      for (var c2 = k + 1; c2 < nCoef; c2++) A[r2*nCoef + c2] -= f * A[k*nCoef + c2];
      b[r2] -= f * b[k];
    }
  }
  var coeff = new Float64Array(nCoef);
  for (var i = nCoef - 1; i >= 0; i--) {
    var rhs = b[i];
    for (var j = i + 1; j < nCoef; j++) rhs -= A[i*nCoef + j] * coeff[j];
    coeff[i] = rhs / A[i*nCoef + i];
  }
  return { coeff: coeff, n: n };
}

function _posteriorQuadraticValue(coeff, x, y) {
  return coeff[0] + coeff[1]*x + coeff[2]*y
    + coeff[3]*x*x + coeff[4]*x*y + coeff[5]*y*y;
}

// Smooth only the residual around the measured quadratic carrier, then apply
// a final finite-mask correction so a least-squares re-fit recovers the exact
// original carrier despite NaN holes and boundary renormalisation.
function gaussianSmooth2DPreserveQuadratic(z, surf, sigmaPx) {
  var original = _fitPosteriorQuadraticTrend(z, surf, null);
  if (!original) return gaussianSmooth2D(z, surf.nx, surf.ny, sigmaPx);
  var residual = new Float64Array(z.length);
  for (var iy = 0; iy < surf.ny; iy++) for (var ix = 0; ix < surf.nx; ix++) {
    var idx = iy * surf.nx + ix, v = +z[idx];
    residual[idx] = Number.isFinite(v)
      ? v - _posteriorQuadraticValue(original.coeff, +surf.x[ix], +surf.y[iy]) : NaN;
  }
  var smoothResidual = gaussianSmooth2D(residual, surf.nx, surf.ny, sigmaPx);
  var out = new Float64Array(z.length);
  for (var iy2 = 0; iy2 < surf.ny; iy2++) for (var ix2 = 0; ix2 < surf.nx; ix2++) {
    var id2 = iy2 * surf.nx + ix2, rv = +smoothResidual[id2];
    // Preserve the measured support exactly. Filling NaN holes changes which
    // rays enter the Zernike fit and was the hidden cylinder shift.
    out[id2] = Number.isFinite(+z[id2]) && Number.isFinite(rv)
      ? rv + _posteriorQuadraticValue(original.coeff, +surf.x[ix2], +surf.y[iy2]) : NaN;
  }
  var after = _fitPosteriorQuadraticTrend(out, surf, z);
  if (after) {
    var delta = new Float64Array(6);
    for (var c = 0; c < 6; c++) delta[c] = original.coeff[c] - after.coeff[c];
    for (var iy3 = 0; iy3 < surf.ny; iy3++) for (var ix3 = 0; ix3 < surf.nx; ix3++) {
      var id3 = iy3 * surf.nx + ix3;
      if (Number.isFinite(out[id3])) out[id3] += _posteriorQuadraticValue(delta, +surf.x[ix3], +surf.y[iy3]);
    }
  }
  return out;
}

// Apply the R93 posterior smoothing to the parsed elevation bundle.
// Mutates out.backRelFront and out.back in place. Also raises a
// console warning (R93-A) when cfgCorneaModel = 'phase_screen' is
// active simultaneously with a real-cornea load — the phase-screen
// thin-lens approximation drops the cornea CCT propagation and is
// the largest single source of disagreement with Zemax sequential
// ray-tracing on real eyes.
function maybeSmoothPosterior(out, instrument) {
  if (!out || !out.backRelFront) return;
  var brf = out.backRelFront;
  if (!brf.z || !brf.nx || !brf.ny) return;

  var s = _readPosteriorSmoothingSettings();
  if (s.enabled && s.sigmaUm > 0) {
    var dxMm = 0.1;
    if (brf.x && brf.x.length >= 2) {
      var step = Math.abs(brf.x[1] - brf.x[0]);
      if (step > 1e-6) dxMm = step;
    }
    var sigmaMm = s.sigmaUm / 1000.0;
    var sigmaPx = sigmaMm / dxMm;
    if (sigmaPx >= 0.5) {
      var hasAbsoluteBack = !!(out.back && out.back.z && out.back.nx && out.back.ny);
      var carrier = hasAbsoluteBack ? out.back : brf;
      var smoothedZ = gaussianSmooth2DPreserveQuadratic(carrier.z, carrier, sigmaPx);
      var smoothMeta = { sigmaUm: s.sigmaUm, sigmaPx: sigmaPx,
        lowOrderPreserved: 'least_squares_quadratic_on_original_finite_support',
        sourceSurface: hasAbsoluteBack ? 'authoritative_absolute_posterior' : 'posterior_relative_to_front',
        instrument: instrument || 'unknown' };
      if (hasAbsoluteBack) {
        // Pentacam can export BOTH an authoritative absolute posterior grid
        // and a separately referenced back-relative-to-front map. They are
        // not generally related by back = front + backRelFront. Smooth the
        // surface consumed by ray tracing and copy only its high-frequency
        // delta to the companion relative map.
        out.back = Object.assign({}, out.back, { z: smoothedZ, _R93smoothed: smoothMeta });
        var adjustedBrf = new Float64Array(brf.z.length);
        for (var i = 0; i < adjustedBrf.length; i++) {
          var bv = +brf.z[i], rawAbs = +carrier.z[i], smAbs = +smoothedZ[i];
          adjustedBrf[i] = Number.isFinite(bv) && Number.isFinite(rawAbs) && Number.isFinite(smAbs)
            ? bv + (smAbs - rawAbs) : bv;
        }
        out.backRelFront = Object.assign({}, brf, { z: adjustedBrf, _R93smoothed: smoothMeta });
      } else {
        out.backRelFront = Object.assign({}, brf, { z: smoothedZ, _R93smoothed: smoothMeta });
        if (out.front && out.front.z && smoothedZ.length === out.front.z.length) {
          var newBackZ = new Float64Array(smoothedZ.length);
          for (var j = 0; j < smoothedZ.length; j++) {
            newBackZ[j] = Number.isFinite(out.front.z[j]) && Number.isFinite(smoothedZ[j])
              ? out.front.z[j] + smoothedZ[j] : NaN;
          }
          out.back = Object.assign({}, brf, { z: newBackZ, _R93smoothed: smoothMeta });
        }
      }
      if (typeof console !== 'undefined' && console.info) {
        console.info('[R93 smoothPosterior] Gaussian σ=' + s.sigmaUm.toFixed(0)
          + ' µm (' + sigmaPx.toFixed(2) + ' px) applied to backRelFront on '
          + (instrument || 'unknown') + ' cornea.');
      }
    }
  }

  // R93-A — warn if the user is running phase-screen with a real cornea.
  try {
    if (typeof document !== 'undefined') {
      var modelEl = document.getElementById('cfgCorneaModel');
      if (modelEl && modelEl.value === 'phase_screen' && typeof console !== 'undefined' && console.warn) {
        console.warn('[R93 corneaModel] Phase-screen mode is active with real-cornea data ('
          + (instrument || 'unknown')
          + '). The thin-lens phase-screen approximation skips axial CCT propagation and refraction at the posterior interface, which can shift MTF peak by ~10 % vs Zemax sequential ray-tracing. Consider switching to Raytrace (Settings → Advanced → Cornea model).');
      }
    }
  } catch (_) {}
}
