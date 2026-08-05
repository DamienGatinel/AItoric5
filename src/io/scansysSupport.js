// src/io/scansysSupport.js
//
// Extrait de src/app-monolith.js sans modification.
// 9 fonctions (APP=0, DOM=0).
// Doit etre charge APRES app-monolith.js pour que APP, PlotlyLib, les fonctions
// appelees soient definies.

// ============================================================
//  SCANSYS SUPPORT — elevation & wavefront XLSX parsers
// ============================================================

function readFirstSheetRowsXLSX(arrayBuffer) {
  // GPT17-P2.3 (round-19) — typeof guard so a missing global doesn't ReferenceError.
  if (typeof XLSXLib === 'undefined' || !XLSXLib) throw new Error('SheetJS library not loaded');
  const wb = XLSXLib.read(arrayBuffer, { type: 'array', cellDates: true, raw: true });
  if (!wb.SheetNames.length) throw new Error('Empty workbook');
  const sheetName = wb.SheetNames[0];
  const ws = wb.Sheets[sheetName];
  const rows = XLSXLib.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, blankrows: false });
  return { wb, ws, sheetName, rows };
}

function scansysToNumber(v) {
  if (v === null || v === undefined) return NaN;
  const s = String(v).trim();
  if (!s) return NaN;
  return Number(s.replace(',', '.'));
}

function flattenFirstColumnLines(rows) {
  const lines = [];
  for (const row of rows || []) {
    if (!row || !row.length) { lines.push(''); continue; }
    const v = row[0];
    lines.push(v === null || v === undefined ? '' : String(v));
  }
  return lines;
}

// ── [PHASE 4e] parseScansysGridSection -> src/io/scansysParser.js ──


function findScansysVertexIndex(frontGrid, backGrid) {
  let bestIdx = -1;
  let bestR2 = 1e30;
  for (let iy = 0; iy < frontGrid.ny; iy++) {
    for (let ix = 0; ix < frontGrid.nx; ix++) {
      const idx = iy * frontGrid.nx + ix;
      const fv = frontGrid.z[idx];
      const bv = backGrid.z[idx];
      if (!Number.isFinite(fv) || !Number.isFinite(bv)) continue;
      const r2 = frontGrid.x[ix] * frontGrid.x[ix] + frontGrid.y[iy] * frontGrid.y[iy];
      if (r2 < bestR2) {
        bestR2 = r2;
        bestIdx = idx;
      }
    }
  }
  if (bestIdx < 0) throw new Error('Could not find a finite Scansys vertex sample');
  return bestIdx;
}

function convertScansysRawToElevation(frontRaw, backRaw) {
  if (frontRaw.nx !== backRaw.nx || frontRaw.ny !== backRaw.ny) {
    throw new Error('Scansys front/back grids are not compatible');
  }

  const vtxIdx = findScansysVertexIndex(frontRaw, backRaw);
  const refFront = frontRaw.z[vtxIdx];

  const zFront = new Float64Array(frontRaw.z.length);
  const zBackAbs = new Float64Array(frontRaw.z.length);
  const zBackRel = new Float64Array(frontRaw.z.length);

  for (let i = 0; i < zFront.length; i++) {
    const f = frontRaw.z[i];
    const b = backRaw.z[i];
    zFront[i] = Number.isFinite(f) ? (refFront - f) : NaN;
    zBackAbs[i] = Number.isFinite(b) ? (refFront - b) : NaN;
    zBackRel[i] = (Number.isFinite(f) && Number.isFinite(b)) ? (f - b) : NaN;
  }

  return {
    front: attachUniformGridMeta({ x: frontRaw.x, y: frontRaw.y, z: zFront, nx: frontRaw.nx, ny: frontRaw.ny }),
    back: attachUniformGridMeta({ x: backRaw.x, y: backRaw.y, z: zBackAbs, nx: backRaw.nx, ny: backRaw.ny }),
    backRelFront: attachUniformGridMeta({ x: frontRaw.x, y: frontRaw.y, z: zBackRel, nx: frontRaw.nx, ny: frontRaw.ny }),
    refFrontRawMm: refFront,
    centralThicknessUm: Number.isFinite(zBackRel[vtxIdx]) ? zBackRel[vtxIdx] * 1000 : NaN
  };
}

// Synthesize a sagittal curvature map (in D) from an elevation surface.
// deltaN: refractive index difference across the surface (e.g. 0.3375 for anterior, -0.04 for posterior).
// Returns a grid with z values in diopters, or null if input is invalid.
function synthesizeSagittalCurvatureMap(surface, deltaN) {
  if (!surface) return null;

  const nx = surface.nx, ny = surface.ny;
  const out = new Float64Array(nx * ny);
  const z = surface.z;

  // --- Step 1: Gaussian-smooth elevation (7x7, sigma~2 steps) ---
  const smooth = new Float64Array(nx * ny);
  const kR = 3; // half-size
  const sigma2 = 2 * 2; // sigma = 2 grid steps
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      let wsum = 0, vsum = 0;
      for (let ky = -kR; ky <= kR; ky++) {
        const jy = iy + ky;
        if (jy < 0 || jy >= ny) continue;
        for (let kx = -kR; kx <= kR; kx++) {
          const jx = ix + kx;
          if (jx < 0 || jx >= nx) continue;
          const sv = z[jy * nx + jx];
          if (!Number.isFinite(sv)) continue;
          const w = Math.exp(-(kx * kx + ky * ky) / sigma2);
          wsum += w;
          vsum += w * sv;
        }
      }
      smooth[iy * nx + ix] = wsum > 0 ? vsum / wsum : NaN;
    }
  }

  // --- Step 2: find center = closest grid point to (0,0) ---
  // Use ORIGINAL (unsmoothed) z0 to avoid vertex shift from smoothing
  let ix0 = 0, iy0 = 0, bestR2 = 1e30;
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const r2 = surface.x[ix] * surface.x[ix] + surface.y[iy] * surface.y[iy];
      if (r2 < bestR2) { bestR2 = r2; ix0 = ix; iy0 = iy; }
    }
  }

  const z0 = z[iy0 * nx + ix0];
  const sphere = fitBFS(surface.x, surface.y, z, nx, ny, 4.0);
  const centerPower = (sphere && Number.isFinite(sphere.radius) && Math.abs(sphere.radius) > 1e-9)
    ? (deltaN * 1000) / sphere.radius
    : NaN;

  // --- Step 3: compute axial curvature from smoothed elevation ---
  // Blend BFS power (center) and sagitta formula (periphery)
  const rInner = 1.0; // below: pure BFS
  const rOuter = 2.0; // above: pure formula
  const rInner2 = rInner * rInner;
  const rOuter2 = rOuter * rOuter;

  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const idx = iy * nx + ix;
      const zv = smooth[idx];
      if (!Number.isFinite(zv)) { out[idx] = NaN; continue; }

      const dx = surface.x[ix] - surface.x[ix0];
      const dy = surface.y[iy] - surface.y[iy0];
      const r2 = dx * dx + dy * dy;

      if (r2 < rInner2) {
        out[idx] = centerPower;
        continue;
      }

      const s2 = zv - z0;
      if (s2 < 1e-6) {
        out[idx] = centerPower;
        continue;
      }

      const R = (r2 + s2 * s2) / (2 * s2);
      const formulaPower = (Number.isFinite(R) && Math.abs(R) > 1e-9) ? (deltaN * 1000) / R : NaN;

      if (r2 >= rOuter2 || !Number.isFinite(centerPower)) {
        out[idx] = formulaPower;
      } else {
        // Smooth blend between BFS and formula in transition zone
        const r = Math.sqrt(r2);
        const blend = (r - rInner) / (rOuter - rInner);
        out[idx] = Number.isFinite(formulaPower)
          ? centerPower * (1 - blend) + formulaPower * blend
          : centerPower;
      }
    }
  }

  return attachUniformGridMeta({ x: surface.x, y: surface.y, z: out, nx, ny });
}

// ── [PHASE 4e] parseFilenameDateTimeStamp -> src/io/scansysParser.js ──


function looksLikeScansysElevationXLSX(arrayBuffer) {
  try {
    const rows = readFirstSheetRowsXLSX(arrayBuffer).rows;
    const lines = flattenFirstColumnLines(rows).map(s => String(s || '').trim());
    const hasFront = lines.some(s => /^CRNF;/i.test(s));
    const hasBack  = lines.some(s => /^CRNB;/i.test(s));
    return hasFront && hasBack;
  } catch (e) {
    return false;
  }
}

// ── [PHASE 4e] parseScansysElevationXLSX -> src/io/scansysParser.js ──


// ── [PHASE 4e] parseScansysZernikeHeader -> src/io/scansysParser.js ──


function looksLikeScansysWavefrontXLSX(arrayBuffer) {
  try {
    const parsed = readFirstSheetRowsXLSX(arrayBuffer);
    if (!parsed.rows || !parsed.rows.length) return false;
    const headers = (parsed.rows[0] || []).map(v => v === null || v === undefined ? '' : String(v).trim());
    const hasEye = headers.indexOf('Eye Type') >= 0;
    const hasOrder = headers.indexOf('AberrationOrder') >= 0;
    let zCount = 0;
    for (let i = 0; i < headers.length; i++) if (parseScansysZernikeHeader(headers[i])) zCount++;
    return hasEye && hasOrder && zCount >= 10;
  } catch (e) {
    return false;
  }
}

function inferScansysRefPupilMm(rowObj) {
  // Primary: 'dia.' column carries the reference diameter
  var d = Number(rowObj['dia.']);
  if (Number.isFinite(d) && d >= 1 && d <= 12) return d;
  // Fallback: 'Aberration' column (older format)
  var v = Number(rowObj['Aberration']);
  if (Number.isFinite(v) && v >= 2 && v <= 8) return v;
  return 4.0;
}

// ── [PHASE 4e] parseScansysWavefrontXLSX -> src/io/scansysParser.js ──



// ============================================================
//  [PHASE 3r] MAIN SIMULATION deplace vers
//  src/analysis/mainSimulation.js (1 fonctions).
// ============================================================

// ============================================================
//  [PHASE 3r] TORIC BENEFIT ANALYSIS deplace vers
//  src/analysis/toricBenefit.js (12 fonctions).
// ============================================================

// ============================================================
//  [PHASE 3r] HOA IMPACT ANALYSIS deplace vers
//  src/analysis/hoaImpact.js (19 fonctions).
// ============================================================

// ============================================================
//  [PHASE 3v] OPTICAL METRICS TAB -> src/analysis/opticalMetricsTab.js (49 fonctions).
// ============================================================

// ── [PHASE 3w] glossary.js -> src/data/ (1 fonctions) ──

// ============================================================
//  [PHASE 3u] OPTOTYPE RENDERING -> src/render/optotypeRender.js (1 fonctions).
// ============================================================

// ============================================================
//  [PHASE 3m] FFT convolution helpers + kernel helpers
//  deplaces vers src/core/fftConvolve.js (10 fonctions).
// ============================================================

// ============================================================
//  [PHASE 3u] UNIFIED OPTICAL PREVIEW — Letters -> src/render/unifiedPreview.js (2 fonctions).
// ============================================================

// ============================================================
//  [PHASE 3u] CLINICAL PREVIEW STIMULI — NIGHT DRIVING -> src/render/clinicalStimuli.js (8 fonctions).
// ============================================================

// ============================================================
//  [PHASE 3u] DISTANCE-AWARE CHARTS — Near reading -> src/render/distanceCharts.js (4 fonctions).
// ============================================================

// ============================================================
//  [PHASE 3u] EXTENDED OPTOTYPES -> src/render/extendedOptotypes.js (12 fonctions).
// ============================================================

// ============================================================
//  [PHASE 3s] block 'imageQuality.js' moved to src/metrics/ (23 fonctions).
// ============================================================

// ============================================================
//  [PHASE 3s] block 'roi.js' moved to src/metrics/ (10 fonctions).
// ============================================================

// ============================================================
//  [PHASE 3s] block 'letterRecognition.js' moved to src/metrics/ (4 fonctions).
// ============================================================

// ============================================================
//  [PHASE 3s] block 'nightScene.js' moved to src/metrics/ (4 fonctions).
// ============================================================

// ============================================================
//  [PHASE 3s] block 'psfDiagnostic.js' moved to src/metrics/ (2 fonctions).
// ============================================================

// ============================================================
//  [PHASE 3s] block 'throughFocusReadability.js' moved to src/metrics/ (5 fonctions).
// ============================================================

// ============================================================
//  [PHASE 3s] block 'contrastThreshold.js' moved to src/metrics/ (2 fonctions).
// ============================================================

// ============================================================
//  [PHASE 3s] block 'orientationRecognition.js' moved to src/metrics/ (2 fonctions).
// ============================================================

// ============================================================
//  [PHASE 3t] DISPLAY-ONLY NORMALISATION -> src/metrics/displayNormalization.js (4 fonctions).
// ============================================================

// ============================================================
//  [PHASE 3t] MULTI-STIMULUS PREVIEW -> src/metrics/multiStimulus.js (11 fonctions).
// ============================================================

// ============================================================
//  [PHASE 3t] IMAGE-QUALITY SUMMARY TABLE -> src/metrics/summaryTable.js (3 fonctions).
// ============================================================

