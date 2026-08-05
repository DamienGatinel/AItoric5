// src/core/optics.js
//
// Coeur optique : pupil grid, ray-tracing, cornea OPD, implant sampling, PTD fit.
//
// Fonctions exportees implicitement :
//   - buildPupilGrid(pupilDiam, gridN)
//   - sampleGrid / sampleGridField
//   - addGradientsToSurf / surfaceNormals
//   - refractDirection
//   - buildPosteriorAbsoluteSurface / getPosteriorSurfaceAbs
//   - corneaRaytraceOPL / corneaPhaseScreenOPD
//   - ensureBestWavefrontSelected / getCurrentCorneaResult
//   - sampleImplant
//   - objectVergenceOPD
//   - _buildPTDGeometry / fitPistonTiltDefocus
//
// Dependances externes documentees :
//   - bilinearInterp, gradient2d, linspace  -> src/core/math.js
//   - attachUniformGridMeta, buildIOLPoseMatrix, hasNonZeroIOLPose,
//     corneaWavefrontOPD, evalSyntheticToricAtLocalCoords,
//     pickBestWavefrontEntryForPupil, selectOPDScanEntry
//       -> restent dans src/app-monolith.js (appels runtime, hoisting OK)
//   - APP.appState.pentacam                 -> initialise dans src/app-monolith.js
//
// Doit etre charge APRES math.js et AVANT src/app-monolith.js.
// Extrait sans modification de code.

// ============================================================
//  OPTICS CORE
// ============================================================

/**
 * Create a Cartesian sampling grid over a circular pupil.
 *
 * R153a coordinate contract:
 *   - X / Y and XLocal / YLocal are LOCAL pupil coordinates centred on P.
 *     They are the computational FFT/PSF/Zernike coordinates and retain the
 *     exact clinical pupil diameter.
 *   - XWorld / YWorld are RAW corneal/topographer coordinates centred on V:
 *       XWorld = XLocal + apertureCx, YWorld = YLocal + apertureCy.
 *     They are used only when sampling patient-fixed anatomy (cornea/IOL).
 *
 * Keeping X/Y local protects PSF, FFT, convolution, SCE apodisation and
 * low-order fits from a silent sampling-pitch or origin change.
 *
 * Points outside the pupil radius are masked (mask[i] = 0).
 * @param {number} pupilDiam - Pupil diameter (mm)
 * @param {number} gridN - Grid dimension (power of 2)
 * @param {?Object} apertureOffset - optional raw-grid pupil centre
 *   {cx,cy} or {dx,dy}, in mm, relative to the corneal vertex V.
 * @returns {PupilGrid}
 */
function buildPupilGrid(pupilDiam, gridN, apertureOffset) {
  const r = pupilDiam / 2;
  const x = linspace(-r, r, gridN), y = linspace(-r, r, gridN);
  const N = gridN * gridN;
  const X = new Float64Array(N), Y = new Float64Array(N), mask = new Uint8Array(N);
  for (let iy = 0; iy < gridN; iy++)
    for (let ix = 0; ix < gridN; ix++) {
      const idx = iy * gridN + ix;
      X[idx] = x[ix]; Y[idx] = y[iy];
      mask[idx] = (x[ix] * x[ix] + y[iy] * y[iy] <= r * r) ? 1 : 0;
    }

  const grid = {
    x, y,
    X, Y,
    XLocal: X, YLocal: Y,
    mask, gridN,
    pupilDiamMm: pupilDiam,
    pupilRadiusMm: r,
    computationalFrame: 'pupil_local_centered_R153a',
    worldFrame: 'raw_topographer_grid',
    apertureCx: 0,
    apertureCy: 0,
    apertureSource: 'none',
    apertureClamped: false,
    apertureConsumesApexPupilOffset: false,
    apertureOffsetConsumed: false,
    worldHalfMm: r
  };
  return _applyPupilWorldOffsetToGrid(grid, apertureOffset, r);
}

function _finiteOffsetComponent(obj, a, b) {
  if (!obj) return 0;
  var v = Number(obj[a]);
  if (!Number.isFinite(v) && b) v = Number(obj[b]);
  return Number.isFinite(v) ? v : 0;
}

function _normalisePupilApertureOffset(offset, pupilRadiusMm) {
  var cx = _finiteOffsetComponent(offset, 'cx', 'dx');
  var cy = _finiteOffsetComponent(offset, 'cy', 'dy');
  var maxAbs = Math.max(0, 0.90 * (Number(pupilRadiusMm) || 0));
  var clamped = false;
  if (maxAbs > 0) {
    if (cx >  maxAbs) { cx =  maxAbs; clamped = true; }
    if (cx < -maxAbs) { cx = -maxAbs; clamped = true; }
    if (cy >  maxAbs) { cy =  maxAbs; clamped = true; }
    if (cy < -maxAbs) { cy = -maxAbs; clamped = true; }
  }
  return {
    cx: cx, cy: cy,
    source: (offset && offset.source) || (offset ? 'apertureOffset' : 'none'),
    clamped: clamped,
    provided: !!offset
  };
}

function _pupilWorldOffsetKey(off) {
  off = off || { cx: 0, cy: 0, provided: false, source: 'none' };
  var cx = Number.isFinite(+off.cx) ? +off.cx : 0;
  var cy = Number.isFinite(+off.cy) ? +off.cy : 0;
  var provided = off.provided === true || off.provided === false ? !!off.provided : !!off.source && off.source !== 'none';
  return [cx.toFixed(9), cy.toFixed(9), provided ? 'provided' : 'none'].join('|');
}

function _applyPupilWorldOffsetToGrid(grid, apertureOffset, pupilRadiusMm) {
  if (!grid) return grid;
  var r = Number.isFinite(pupilRadiusMm) ? pupilRadiusMm
        : (Number.isFinite(grid.pupilRadiusMm) ? grid.pupilRadiusMm : 0);
  var off = _normalisePupilApertureOffset(apertureOffset, r);
  grid.apertureCx = off.cx;
  grid.apertureCy = off.cy;
  grid.apertureSource = off.source;
  grid.apertureClamped = off.clamped;
  grid.apertureConsumesApexPupilOffset = !!off.provided;
  grid.apertureOffsetConsumed = !!off.provided;
  grid._apertureWorldOffsetKey = _pupilWorldOffsetKey(off);
  grid.worldHalfMm = r + Math.max(Math.abs(off.cx), Math.abs(off.cy));

  var XLocal = grid.XLocal || grid.X;
  var YLocal = grid.YLocal || grid.Y;
  grid.XLocal = XLocal; grid.YLocal = YLocal;

  var N = grid.gridN * grid.gridN;
  if (off.cx === 0 && off.cy === 0) {
    grid.XWorld = XLocal;
    grid.YWorld = YLocal;
    return grid;
  }
  var Xw = new Float64Array(N), Yw = new Float64Array(N);
  for (var i = 0; i < N; i++) {
    Xw[i] = XLocal[i] + off.cx;
    Yw[i] = YLocal[i] + off.cy;
  }
  grid.XWorld = Xw;
  grid.YWorld = Yw;
  return grid;
}

function _cfgApexPupilOffset(cfg) {
  var o = cfg && cfg.apexPupilOffsetMm;
  if (!o) return null;
  var dx = _finiteOffsetComponent(o, 'dx', 'cx');
  var dy = _finiteOffsetComponent(o, 'dy', 'cy');
  // R179: zero is a valid explicit offset.  Returning null here was harmless
  // when grids were built once, but it let _ensurePupilGridWorld() keep stale
  // XWorld/YWorld after a patient pose or custom aperture centre was reset to
  // zero.  Preserve the explicit cfg source even for 0,0.
  return { cx: dx, cy: dy, source: 'cfg.apexPupilOffsetMm' };
}

function _ensurePupilGridWorld(grid, cfg) {
  if (!grid) return grid;
  var r = grid.pupilRadiusMm || (grid.x ? Math.abs(grid.x[grid.x.length - 1] - grid.x[0]) / 2 : 0);
  var off = _cfgApexPupilOffset(cfg);
  if (off) {
    var norm = _normalisePupilApertureOffset(off, r);
    var key = _pupilWorldOffsetKey(norm);
    if (!grid.XWorld || !grid.YWorld || grid._apertureWorldOffsetKey !== key) {
      return _applyPupilWorldOffsetToGrid(grid, off, r);
    }
    return grid;
  }
  if (!grid.XWorld || !grid.YWorld) return _applyPupilWorldOffsetToGrid(grid, null, r);
  return grid;
}

function _cornealSamplingShiftForGrid(grid, cfg) {
  grid = _ensurePupilGridWorld(grid, cfg);
  var consumed = !!(grid && grid.apertureConsumesApexPupilOffset);
  return {
    X: (grid && grid.XWorld) || (grid && grid.X),
    Y: (grid && grid.YWorld) || (grid && grid.Y),
    dx: (grid && Number.isFinite(grid.apertureCx)) ? grid.apertureCx : 0,
    dy: (grid && Number.isFinite(grid.apertureCy)) ? grid.apertureCy : 0,
    apertureOffsetConsumed: consumed,
    source: (grid && grid.apertureSource) || 'none'
  };
}

function sampleGrid(surf, Xq, Yq, N, out) {
  const dst = out || new Float64Array(N);
  for (let i = 0; i < N; i++)
    dst[i] = bilinearInterp(surf, surf.z, Xq[i], Yq[i]);
  return dst;
}

function sampleGridField(surf, field, Xq, Yq, N, out) {
  const dst = out || new Float64Array(N);
  for (let i = 0; i < N; i++)
    dst[i] = bilinearInterp(surf, field, Xq[i], Yq[i]);
  return dst;
}

function addGradientsToSurf(surf) {
  const g = gradient2d(surf.z, surf.y, surf.x);
  surf.dzdx = g.dzdx;
  surf.dzdy = g.dzdy;
}

function surfaceNormals(dzdx, dzdy, N) {
  // Returns nx, ny, nz arrays (unit normals pointing from medium1 to medium2)
  const nx_ = new Float64Array(N), ny_ = new Float64Array(N), nz = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const a = -dzdx[i], b = -dzdy[i], c = 1.0;
    const len = Math.sqrt(a * a + b * b + c * c);
    nx_[i] = a / len; ny_[i] = b / len; nz[i] = c / len;
  }
  return { nx: nx_, ny: ny_, nz };
}

function refractDirection(iX, iY, iZ, nX, nY, nZ, n1, n2, N) {
  const tX = new Float64Array(N), tY = new Float64Array(N), tZ = new Float64Array(N);
  // R267a — the historic raytrace clamps an invalid direction to a finite
  // vector so legacy callers do not receive NaN.  The new IOL-plane transport
  // must never interpret that clamped vector as a physical ray, therefore keep
  // an explicit per-ray validity mask in addition to the legacy counter.
  const invalidMask = new Uint8Array(N);
  let invalidCount = 0;
  const eta = n1 / n2;
  for (let i = 0; i < N; i++) {
    let nnx = nX[i], nny = nY[i], nnz = nZ[i];
    if (![iX[i], iY[i], iZ[i], nnx, nny, nnz].every(Number.isFinite)) {
      invalidMask[i] = 1; invalidCount++;
      tX[i] = 0; tY[i] = 0; tZ[i] = 1;
      continue;
    }
    let dot = iX[i] * nnx + iY[i] * nny + iZ[i] * nnz;
    if (dot < 0) { nnx = -nnx; nny = -nny; nnz = -nnz; dot = -dot; }
    const inorm = iX[i] * nnx + iY[i] * nny + iZ[i] * nnz;
    const tanX = iX[i] - inorm * nnx;
    const tanY = iY[i] - inorm * nny;
    const tanZ = iZ[i] - inorm * nnz;
    const ttX = eta * tanX, ttY = eta * tanY, ttZ = eta * tanZ;
    const tt2 = ttX * ttX + ttY * ttY + ttZ * ttZ;
    const discr = 1 - tt2;
    if (!Number.isFinite(discr) || discr < 0) {
      invalidMask[i] = 1; invalidCount++;
    }
    const tnorm = Math.sqrt(Math.max(0, Number.isFinite(discr) ? discr : 0));
    const rX = ttX + tnorm * nnx, rY = ttY + tnorm * nny, rZ = ttZ + tnorm * nnz;
    const rLen = Math.sqrt(rX * rX + rY * rY + rZ * rZ);
    if (!Number.isFinite(rLen) || rLen < 1e-12) {
      if (!invalidMask[i]) { invalidMask[i] = 1; invalidCount++; }
      tX[i] = 0; tY[i] = 0; tZ[i] = 1;
      continue;
    }
    tX[i] = rX / rLen; tY[i] = rY / rLen; tZ[i] = rZ / rLen;
  }
  return { x: tX, y: tY, z: tZ, invalidCount: invalidCount, invalidMask: invalidMask };
}

function buildPosteriorAbsoluteSurface(elevation) {
  if (!elevation || !elevation.front || !elevation.backRelFront) return null;
  const front = elevation.front;
  const backRel = elevation.backRelFront;
  if (front.nx !== backRel.nx || front.ny !== backRel.ny) {
    throw new Error('Front / posterior-relative grids are not compatible');
  }
  const z = new Float64Array(front.z.length);
  for (let i = 0; i < z.length; i++) {
    const fv = front.z[i], bv = backRel.z[i];
    z[i] = (Number.isFinite(fv) && Number.isFinite(bv)) ? (fv + bv) : NaN;
  }
  return attachUniformGridMeta({
    x: front.x,
    y: front.y,
    z,
    nx: front.nx,
    ny: front.ny
  });
}

function getPosteriorSurfaceAbs(elevation) {
  if (!elevation) return null;

  if (elevation.back && elevation.back.z) {
    if (!elevation.back.dzdx) addGradientsToSurf(elevation.back);
    return elevation.back;
  }

  if (!elevation._backAbsCache) {
    elevation._backAbsCache = buildPosteriorAbsoluteSurface(elevation);
  }
  if (elevation._backAbsCache && !elevation._backAbsCache.dzdx) {
    addGradientsToSurf(elevation._backAbsCache);
  }
  return elevation._backAbsCache;
}

function _medianFinite(values) {
  var arr = [];
  for (var i = 0; i < values.length; i++) if (Number.isFinite(values[i])) arr.push(values[i]);
  if (!arr.length) return NaN;
  arr.sort(function (a, b) { return a - b; });
  var m = Math.floor(arr.length / 2);
  return (arr.length & 1) ? arr[m] : 0.5 * (arr[m - 1] + arr[m]);
}

function _inferAnteriorSagSign(front) {
  // Some instruments/export modes store apex-frame anterior elevation as a
  // negative sag at the periphery (z(0)≈0, z(r)<0), whereas the optical model
  // in this code uses positive anterior sag (synthetic biconic convention).
  // A sign error swaps OPD flat/steep by 90°; detect only clear apex-frame
  // cases. BFS-departure maps have small median ring elevation and are left
  // untouched.
  if (!front || !front.z || !front.x || !front.y) return { sign: 1, convention: 'unknown' };
  var nx = front.nx || front.x.length;
  var ny = front.ny || front.y.length;
  var samples = [];
  var rMin = 1.25, rMax = 2.75;
  for (var iy = 0; iy < ny; iy++) {
    var yy = front.y[iy];
    for (var ix = 0; ix < nx; ix++) {
      var xx = front.x[ix];
      var r = Math.sqrt(xx*xx + yy*yy);
      if (r < rMin || r > rMax) continue;
      var v = front.z[iy*nx + ix];
      if (Number.isFinite(v)) samples.push(v);
    }
  }
  var med = _medianFinite(samples);
  if (!Number.isFinite(med)) return { sign: 1, convention: 'unknown' };
  if (med < -0.05) return { sign: -1, convention: 'apex_negative_sag', medianRingMm: med };
  if (med >  0.05) return { sign:  1, convention: 'apex_positive_sag', medianRingMm: med };
  return { sign: 1, convention: 'BFS_or_residual_elevation', medianRingMm: med };
}

function _cloneSurfaceSigned(surf, sign, sourceSuffix) {
  if (!surf || !surf.z) return surf;
  var z = new Float64Array(surf.z.length);
  for (var i = 0; i < z.length; i++) z[i] = Number.isFinite(surf.z[i]) ? sign * surf.z[i] : NaN;
  var out = attachUniformGridMeta({
    x: surf.x,
    y: surf.y,
    z: z,
    nx: surf.nx || (surf.x && surf.x.length),
    ny: surf.ny || (surf.y && surf.y.length)
  });
  out.source = (surf.source || '') + (sourceSuffix || '');
  addGradientsToSurf(out);
  return out;
}

function _normaliseElevationApexSag(elevation) {
  if (!elevation || !elevation.front) return { elevation: elevation, sign: 1, convention: 'missing_front' };
  var inf = _inferAnteriorSagSign(elevation.front);
  if (inf.sign !== -1) return { elevation: elevation, sign: 1, convention: inf.convention, medianRingMm: inf.medianRingMm };

  var front = _cloneSurfaceSigned(elevation.front, -1, '|sagSignCorrected');
  // Prefer posterior-relative thickness when available. It is a physical
  // thickness map and must NOT be sign-flipped with anterior sag.
  var out = {
    front: front,
    backRelFront: elevation.backRelFront || null,
    back: null,
    source: elevation.source || elevation.kind || 'elevation',
    _axisAuditSagSignCorrected: true,
    _axisAuditOriginalSagConvention: inf.convention,
    _axisAuditMedianRingMm: inf.medianRingMm
  };
  if (!out.backRelFront && elevation.back) {
    out.back = _cloneSurfaceSigned(elevation.back, -1, '|sagSignCorrected');
  }
  return { elevation: out, sign: -1, convention: inf.convention, medianRingMm: inf.medianRingMm };
}

function corneaRaytraceOPL(grid, elevation, cfg) {
  _ensurePupilGridWorld(grid, cfg);
  const { X, Y, mask, gridN } = grid;
  const Xw = grid.XWorld || X, Yw = grid.YWorld || Y;
  const N = gridN * gridN;

  const normElev = _normaliseElevationApexSag(elevation);
  elevation = normElev.elevation;
  const front = elevation.front;
  const back = getPosteriorSurfaceAbs(elevation);
  if (!front || !back) throw new Error('Missing anterior or posterior corneal surface');

  const z1 = sampleGrid(front, Xw, Yw, N);
  const g1x = sampleGridField(front, front.dzdx, Xw, Yw, N);
  const g1y = sampleGridField(front, front.dzdy, Xw, Yw, N);
  const z2seed = sampleGrid(back, Xw, Yw, N);

  const n1 = surfaceNormals(g1x, g1y, N);

  const iX = new Float64Array(N), iY = new Float64Array(N), iZ = new Float64Array(N);
  for (let i = 0; i < N; i++) iZ[i] = 1.0;

  const tCornea = refractDirection(iX, iY, iZ, n1.nx, n1.ny, n1.nz, cfg.nAir, cfg.nCornea, N);

  const s = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const dz = z2seed[i] - z1[i];
    s[i] = Number.isFinite(dz) ? Math.max(dz / Math.max(tCornea.z[i], 1e-9), 0) : 0;
  }

  const x2 = new Float64Array(N), y2 = new Float64Array(N);
  const z2 = new Float64Array(N);
  const g2x = new Float64Array(N), g2y = new Float64Array(N);

  for (let iter = 0; iter < 4; iter++) {
    for (let i = 0; i < N; i++) {
      x2[i] = Xw[i] + s[i] * tCornea.x[i];
      y2[i] = Yw[i] + s[i] * tCornea.y[i];
    }
    sampleGrid(back, x2, y2, N, z2);
    sampleGridField(back, back.dzdx, x2, y2, N, g2x);
    sampleGridField(back, back.dzdy, x2, y2, N, g2y);

    for (let i = 0; i < N; i++) {
      const f = z1[i] + s[i] * tCornea.z[i] - z2[i];
      let df = tCornea.z[i] - g2x[i] * tCornea.x[i] - g2y[i] * tCornea.y[i];
      if (!Number.isFinite(df) || Math.abs(df) < 1e-10) df = (df < 0 ? -1 : 1) * 1e-10;
      s[i] -= f / df;
    }
  }

  for (let i = 0; i < N; i++) {
    x2[i] = Xw[i] + s[i] * tCornea.x[i];
    y2[i] = Yw[i] + s[i] * tCornea.y[i];
  }
  sampleGrid(back, x2, y2, N, z2);
  sampleGridField(back, back.dzdx, x2, y2, N, g2x);
  sampleGridField(back, back.dzdy, x2, y2, N, g2y);

  const n2 = surfaceNormals(g2x, g2y, N);
  const tAq = refractDirection(tCornea.x, tCornea.y, tCornea.z, n2.nx, n2.ny, n2.nz, cfg.nCornea, cfg.nAq, N);

  let zRefMax = -1e30;
  for (let i = 0; i < N; i++) if (mask[i] && z2[i] > zRefMax) zRefMax = z2[i];
  const zRef = zRefMax + 1.0;

  const opl = new Float64Array(N);
  const pathToPosterior = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    pathToPosterior[i] = cfg.nAir * z1[i] + cfg.nCornea * s[i];
    const s3 = (zRef - z2[i]) / Math.max(tAq.z[i], 1e-9);
    opl[i] = pathToPosterior[i] + cfg.nAq * s3;
  }

  let minR2 = 1e30, centerIdx = 0;
  for (let i = 0; i < N; i++) {
    const r2 = X[i] * X[i] + Y[i] * Y[i];
    if (r2 < minR2) { minR2 = r2; centerIdx = i; }
  }

  var useReferenceSphere = cfg && cfg.corneaModel === 'raytrace-wavefront';
  var paraxialFocusZ = NaN;
  var referenceSphereRadius = NaN;
  var wavefrontReference = 'flat downstream plane';
  const result = new Float64Array(N);

  if (useReferenceSphere) {
    var zCandidates = [];
    for (let i = 0; i < N; i++) {
      if (!mask[i] || !Number.isFinite(x2[i]) || !Number.isFinite(y2[i]) || !Number.isFinite(z2[i])) continue;
      var rLoc = Math.sqrt(X[i]*X[i] + Y[i]*Y[i]);
      if (rLoc < 0.15 || rLoc > 1.25) continue;
      if (Number.isFinite(tAq.x[i]) && Math.abs(tAq.x[i]) > 1e-7) {
        var zx = z2[i] - x2[i] * tAq.z[i] / tAq.x[i];
        if (Number.isFinite(zx) && zx > 1 && zx < 200) zCandidates.push(zx);
      }
      if (Number.isFinite(tAq.y[i]) && Math.abs(tAq.y[i]) > 1e-7) {
        var zy = z2[i] - y2[i] * tAq.z[i] / tAq.y[i];
        if (Number.isFinite(zy) && zy > 1 && zy < 200) zCandidates.push(zy);
      }
    }
    zCandidates.sort(function(a,b){return a-b;});
    if (zCandidates.length) {
      paraxialFocusZ = zCandidates[Math.floor(zCandidates.length/2)];
    }
    if (Number.isFinite(paraxialFocusZ)) {
      var centerDist = Math.sqrt(x2[centerIdx]*x2[centerIdx] + y2[centerIdx]*y2[centerIdx] + (paraxialFocusZ - z2[centerIdx])*(paraxialFocusZ - z2[centerIdx]));
      var centerPath = pathToPosterior[centerIdx] + cfg.nAq * centerDist;
      referenceSphereRadius = centerDist;
      wavefrontReference = 'paraxial-focus reference sphere';
      for (let i = 0; i < N; i++) {
        if (!mask[i] || !Number.isFinite(pathToPosterior[i]) || !Number.isFinite(x2[i]) || !Number.isFinite(y2[i]) || !Number.isFinite(z2[i])) {
          result[i] = NaN;
          continue;
        }
        var dF = Math.sqrt(x2[i]*x2[i] + y2[i]*y2[i] + (paraxialFocusZ - z2[i])*(paraxialFocusZ - z2[i]));
        result[i] = 1000.0 * ((pathToPosterior[i] + cfg.nAq * dF) - centerPath);
      }
    } else {
      useReferenceSphere = false;
    }
  }

  if (!useReferenceSphere) {
    const oplCenter = opl[centerIdx];
    for (let i = 0; i < N; i++) result[i] = 1000.0 * (opl[i] - oplCenter);
  }

  let sumThick = 0, countM = 0, maxShift = 0;
  for (let i = 0; i < N; i++) {
    if (!mask[i]) continue;
    sumThick += z2[i] - z1[i];
    countM++;
    const sh = Math.sqrt((x2[i] - Xw[i]) ** 2 + (y2[i] - Yw[i]) ** 2);
    if (sh > maxShift) maxShift = sh;
  }

  // R267a — per-ray validity mask: the legacy code clamps invalid refractions
  // to a finite direction so no NaN reaches legacy callers. The IOL-plane
  // transport must never treat a clamped vector as a physical ray.
  const rayInvalidMask = new Uint8Array(N);
  let invalidCount = 0;
  for (let i = 0; i < N; i++) {
    const bad = !!((tCornea.invalidMask && tCornea.invalidMask[i])
      || (tAq.invalidMask && tAq.invalidMask[i]));
    rayInvalidMask[i] = bad ? 1 : 0;
    if (bad && mask[i]) invalidCount++;
  }
  const warning = invalidCount > 0
    ? (invalidCount + ' refracted rays were clamped (near-TIR or invalid geometry)')
    : null;

  // R250/R267a — additive, opt-in: expose the physical aqueous ray bundle so the
  // IOL-plane transport can use the TRUE double-surface rays. Flag off →
  // byte-identical return for every legacy caller.
  var _corneaRayBundle = null;
  if (cfg && cfg.returnCorneaRayBundle === true) {
    _corneaRayBundle = {
      x2: x2, y2: y2, z2: z2,
      tAqx: tAq.x, tAqy: tAq.y, tAqz: tAq.z,
      pathToPosterior: pathToPosterior,
      mask: mask,
      invalidMask: rayInvalidMask,
      nAq: cfg.nAq
    };
  }

  return {
    opl_um: result,
    corneaRayBundle: _corneaRayBundle,
    meanThick: countM > 0 ? (sumThick / countM) : NaN,
    maxShift_um: maxShift * 1000,
    wavefrontReference: wavefrontReference,
    paraxialFocusZ_mm: paraxialFocusZ,
    referenceSphereRadius_mm: referenceSphereRadius,
    apexPupilOffsetApplied: { dx: grid.apertureCx || 0, dy: grid.apertureCy || 0 },
    apertureOffsetConsumed: !!grid.apertureConsumesApexPupilOffset,
    warning,
    elevationSagConvention: {
      signApplied: normElev.sign,
      convention: normElev.convention,
      medianRingMm: normElev.medianRingMm
    }
  };
}

function corneaIOLPlaneRayLanding(grid, cfg, d_mm) {
  var root = (typeof APP !== 'undefined' && APP) ? APP
           : (typeof window !== 'undefined' ? window : null);
  var store = root && root.appState ? root.appState.pentacam : null;
  if (!store || !store.elevation) return { ok: false, reason: 'no_elevation' };
  var d = +d_mm;
  // R267a — no anonymous 4.5-mm default and no zero/backward target plane.
  if (!Number.isFinite(d) || d <= 0 || d > 20) {
    return { ok: false, reason: 'invalid_physical_iol_plane_distance', d_mm: d_mm };
  }
  var cfg2 = Object.assign({}, cfg, {
    returnCorneaRayBundle: true,
    corneaModel: (cfg && cfg.corneaModel) || 'raytrace'
  });
  var rt;
  try { rt = corneaRaytraceOPL(grid, store.elevation, cfg2); }
  catch (e) { return { ok: false, reason: 'raytrace_threw:' + (e && e.message) }; }
  var b = rt && rt.corneaRayBundle;
  if (!b || !b.x2 || !b.tAqz) return { ok: false, reason: 'no_bundle' };
  var N = b.x2.length;
  var Xt = new Float64Array(N), Yt = new Float64Array(N), valid = new Uint8Array(N);
  var opl = new Float64Array(N);
  var nAq = Number.isFinite(+b.nAq) ? +b.nAq : (cfg && cfg.nAq) || 1.336;
  var hasPath = b.pathToPosterior && b.pathToPosterior.length === N;
  var nValid = 0, nOutsideMask = 0, nRejectedClamped = 0,
      nRejectedBackward = 0, nRejectedNonFinite = 0;
  var sumX = 0, sumY = 0;
  for (var i = 0; i < N; i++) {
    // R281a — outside-pupil grid nodes are not rejected rays. Keep them in a
    // separate counter so diagnostics report the physical failure rate inside
    // the requested aperture rather than grid padding.
    if (!b.mask[i]) {
      nOutsideMask++;
      valid[i] = 0; Xt[i] = NaN; Yt[i] = NaN; opl[i] = NaN; continue;
    }
    var clamped = !!(b.invalidMask && b.invalidMask[i]);
    if (clamped) nRejectedClamped++;
    var finiteRay = Number.isFinite(b.x2[i]) && Number.isFinite(b.y2[i]) && Number.isFinite(b.z2[i])
      && Number.isFinite(b.tAqx[i]) && Number.isFinite(b.tAqy[i])
      && Number.isFinite(b.tAqz[i]) && b.tAqz[i] > 1e-9;
    if (!finiteRay) nRejectedNonFinite++;
    if (clamped || !finiteRay) {
      valid[i] = 0; Xt[i] = NaN; Yt[i] = NaN; opl[i] = NaN; continue;
    }
    var t = (d - b.z2[i]) / b.tAqz[i];
    // A target behind the posterior cornea must be reached by forward travel.
    if (!Number.isFinite(t) || t < 0) {
      nRejectedBackward++;
      valid[i] = 0; Xt[i] = NaN; Yt[i] = NaN; opl[i] = NaN; continue;
    }
    var xt = b.x2[i] + t * b.tAqx[i];
    var yt = b.y2[i] + t * b.tAqy[i];
    if (!Number.isFinite(xt) || !Number.isFinite(yt)) {
      nRejectedNonFinite++;
      valid[i] = 0; Xt[i] = NaN; Yt[i] = NaN; opl[i] = NaN; continue;
    }
    Xt[i] = xt; Yt[i] = yt;
    if (hasPath && Number.isFinite(b.pathToPosterior[i])) {
      var dirLen = Math.sqrt(b.tAqx[i]*b.tAqx[i] + b.tAqy[i]*b.tAqy[i] + b.tAqz[i]*b.tAqz[i]);
      var seg = t * dirLen;
      opl[i] = 1000 * (b.pathToPosterior[i] + nAq * seg);
    } else { opl[i] = NaN; }
    if (!Number.isFinite(opl[i])) {
      nRejectedNonFinite++;
      valid[i] = 0; Xt[i] = NaN; Yt[i] = NaN; opl[i] = NaN; continue;
    }
    valid[i] = 1; nValid++; sumX += xt; sumY += yt;
  }
  if (nValid < 12) return {
    ok: false, reason: 'insufficient_valid_rays', nValid: nValid,
    diagnostics: { nOutsideMask: nOutsideMask, nRejectedClamped: nRejectedClamped,
      nRejectedBackward: nRejectedBackward, nRejectedNonFinite: nRejectedNonFinite }
  };
  var beamCenterWorld = { x: sumX / nValid, y: sumY / nValid };
  var W_iol = new Float64Array(N);
  var W_cornealBase = new Float64Array(N);
  for (var k = 0; k < N; k++) {
    W_iol[k] = (valid[k] && Number.isFinite(opl[k])) ? -opl[k] : NaN;
    W_cornealBase[k] = (valid[k] && rt.opl_um && Number.isFinite(rt.opl_um[k])) ? -rt.opl_um[k] : NaN;
  }
  var sourceCount = 0;
  for (var q = 0; q < N; q++) if (b.mask[q]) sourceCount++;
  return {
    ok: true,
    Xt: Xt, Yt: Yt, valid: valid,
    opl: W_iol,
    cornealBaseOPD: W_cornealBase,
    d_mm: d,
    nValid: nValid,
    rayCoverage_pct: 100 * nValid / Math.max(1, sourceCount),
    beamCenterWorld_mm: beamCenterWorld,
    sourceApertureCenterWorld_mm: { x: +(grid.apertureCx || 0), y: +(grid.apertureCy || 0) },
    coordinateFrame: 'raw_grid_world_vertex_centred',
    wavefrontConvention: 'clinical_W_equals_minus_OPL',
    trueOPLAtTargetPlane: true,
    diagnostics: {
      nOutsideMask: nOutsideMask,
      nRejectedClamped: nRejectedClamped,
      nRejectedBackward: nRejectedBackward,
      nRejectedNonFinite: nRejectedNonFinite,
      physicalTargetPlaneZ_mm: d
    },
    warning: rt.warning || null
  };
}

function corneaPhaseScreenOPD(grid, elevation, cfg) {
  _ensurePupilGridWorld(grid, cfg);
  const { X, Y, gridN } = grid;
  const N = gridN * gridN;

  const normElev = _normaliseElevationApexSag(elevation);
  elevation = normElev.elevation;
  const front = elevation.front;
  const back = getPosteriorSurfaceAbs(elevation);
  if (!front || !back) throw new Error('Missing anterior or posterior corneal surface');

  // Audit 2026-05-05 (B1.6 — Gemini software audit) — apex vs pupil center.
  //
  // Pentacam (and most topographers) export the elevation map centered on
  // the corneal apex (geometric vertex of the anterior surface). The
  // simulation pupil grid is centered on (0, 0), implicitly assumed to be
  // the entrance pupil center. For patients with non-zero chord α
  // (typical 0.2-0.4 mm temporal + 0.1 mm inferior in OD), the two origins
  // differ. Sampling the cornea map at (X[i], Y[i]) without translation
  // induces artificial coma / astigmatism in the wavefront.
  //
  // R74 convention used here :
  //   apexPupilOffsetMm = { dx, dy } = position of the entrance pupil center
  //     in the RAW corneal-elevation grid frame (Pentacam matrix +X = topographer image right / patient-left,
  //     i.e. +nasal in OD and +temporal in OS ; Y+ = superior).
  //   Do not pass the eye-frame/clinical OS-flipped value here: the corneal
  //   elevation grid itself has not been mirrored.
  //
  // To sample the cornea at the world position corresponding to pupil-grid
  // local coordinate (X[i], Y[i]), we evaluate the cornea at
  //   (X[i] + dx, Y[i] + dy)
  // because the pupil grid local origin corresponds to the world point
  // (dx, dy) in the apex frame.
  //
  // Default {0, 0} = legacy behaviour (apex aligned with pupil center).
  // Runtime auto-fill is provided by poseIntegration.js when a Pentacam
  // pose is available; cfgApexPupilOffsetX/Y remain the manual raw-grid fallback.
  // Distinct from cfg.iolPose.dec{X,Y}mm which represents post-op IOL
  // decentration in the capsular bag (a different physical quantity).
  var shift = _cornealSamplingShiftForGrid(grid, cfg);
  var dx = shift.dx, dy = shift.dy;

  // O-P0.2 + F-P2.1 (Opus follow-up S2.2, 2026-05-06) — when a REAL
  // Pentacam topography is being used AND the offset is exactly (0, 0),
  // warn ONCE per session. Real patients often have a chord α of 0.2–0.4 mm
  // — running with (0, 0) means the simulation is missing the apex-vs-
  // pupil-center decentration entirely. The clinical pilot may be
  // intentional (e.g. a study at the apex) but the surgeon must know.
  //
  // The previous heuristic (`|| elevation.front`) was too permissive :
  // every elevation argument has a `front` field by construction, so
  // synthetic biconic corneas (where (0,0) IS intentional) triggered
  // the same scary warning. Now we require an explicit
  // `source === 'pentacam'` set by the parser. Synthetic corneas don't
  // set `source` and won't fire the warning.
  var sourceTag = (elevation && (elevation.source || elevation.kind)) || '';
  var isPentacamElevation = (sourceTag === 'pentacam')
                         || (elevation && elevation.front && elevation.front.source === 'pentacam');
  if (dx === 0 && dy === 0 && isPentacamElevation) {
    if (typeof console !== 'undefined' && console.warn
        && !corneaPhaseScreenOPD._warnedZeroOffset) {
      console.warn('[corneaPhaseScreenOPD] apex-pupil offset is (0, 0) on an '
                 + 'elevation source — running as if the corneal apex coincides '
                 + 'with the pupil center. For a real patient, set '
                 + 'cfgApexPupilOffsetX/Y to the RAW Pentacam Pupil Center values '
                 + '(+nasal OD / +temporal OS, typically 0.2-0.4 mm) '
                 + 'to avoid silent chord-α coma drift.');
      corneaPhaseScreenOPD._warnedZeroOffset = true;
    }
  }

  // Use the raw-grid world coordinates carried by buildPupilGrid().
  // If the grid already consumed cfg.apexPupilOffsetMm, this avoids the
  // historical double-shift; otherwise _cornealSamplingShiftForGrid() has
  // just materialised XWorld/YWorld from cfg.
  const zf = sampleGrid(front, shift.X, shift.Y, N);
  const zb = sampleGrid(back, shift.X, shift.Y, N);

  const opd = new Float64Array(N);
  for (let i2 = 0; i2 < N; i2++) {
    opd[i2] = 1000.0 * ((cfg.nAir - cfg.nCornea) * zf[i2] + (cfg.nCornea - cfg.nAq) * zb[i2]);
  }
  return {
    opl_um: opd,
    meanThick: NaN,
    maxShift_um: NaN,
    // Audit 2026-05-05 — surface the offset applied for downstream
    // diagnostics. Useful when checking whether a Pentacam-vs-OPDScan
    // discrepancy is explained by the apex-pupil offset.
    apexPupilOffsetApplied: { dx: dx, dy: dy },
    apertureOffsetConsumed: !!shift.apertureOffsetConsumed,
    elevationSagConvention: {
      signApplied: normElev.sign,
      convention: normElev.convention,
      medianRingMm: normElev.medianRingMm
    }
  };
}

// Select the best wavefront entry matching the requested pupil (UI side-effect).
// Must be called BEFORE getCurrentCorneaResult when wavefront source is active.
function ensureBestWavefrontSelected(grid) {
  var store = APP.appState.pentacam;
  if (!store || !store.wavefront) return;
  if (!Array.isArray(store.opdscanEntries) || store.opdscanEntries.length <= 1) return;
  var requestedDiam = Math.abs(grid.x[grid.x.length - 1] - grid.x[0]);
  var bestEntry = pickBestWavefrontEntryForPupil(store.opdscanEntries, requestedDiam);
  if (bestEntry && (!store.selectedWavefrontId || bestEntry.id !== store.selectedWavefrontId)) {
    selectOPDScanEntry(bestEntry.id, false);
  }
}

// Pure routing: returns corneal OPD/OPL for the current source. No UI side-effects.
function getCurrentCorneaResult(grid, cfg) {
  _ensurePupilGridWorld(grid, cfg);
  var store = APP.appState.pentacam;

  if (store && store.wavefront) {
    return corneaWavefrontOPD(grid, cfg);
  }

  if (!store || !store.elevation) {
    throw new Error('No elevation-based corneal data loaded');
  }
  if (cfg.corneaModel === 'raytrace' || cfg.corneaModel === 'raytrace-wavefront') {
    return corneaRaytraceOPL(grid, store.elevation, cfg);
  }
  return corneaPhaseScreenOPD(grid, store.elevation, cfg);
}

// 2026-05-09 — Linear radial interpolation for axisymmetric implants stored
// as a 1-D profile. Returns the OPD value (in microns) at point (x, y) given
// a radial array {r_mm[], z_um[], maxR}. Outside the measured radius → NaN.
//
// The profile is assumed strictly ascending in r (validated at parse time).
// When r is uniformly spaced (the rebake output convention), the lookup is
// O(1) ; otherwise we fall back to a binary search.
function radialInterpAtPoint(implant, x, y) {
  var rad = implant && implant.radial;
  if (!rad) return NaN;
  var r = Math.sqrt(x * x + y * y);
  if (r > rad.maxR) return NaN;
  var arrR = rad.r_mm;
  var arrZ = rad.z_um;
  var n = arrR.length;
  if (n < 2) return NaN;
  // Uniform fast path
  var dr0 = arrR[1] - arrR[0];
  var drN = arrR[n - 1] - arrR[n - 2];
  if (Math.abs(drN - dr0) < 1e-9 && dr0 > 0) {
    var idx = (r - arrR[0]) / dr0;
    if (idx <= 0) return arrZ[0];
    if (idx >= n - 1) return arrZ[n - 1];
    var i0 = idx | 0;
    var t = idx - i0;
    return arrZ[i0] * (1 - t) + arrZ[i0 + 1] * t;
  }
  // Non-uniform fallback (binary search)
  var lo = 0, hi = n - 2;
  while (lo < hi) {
    var mid = (lo + hi + 1) >> 1;
    if (arrR[mid] <= r) lo = mid; else hi = mid - 1;
  }
  var rL = arrR[lo], rR = arrR[lo + 1];
  if (rR === rL) return arrZ[lo];
  var u = (r - rL) / (rR - rL);
  return arrZ[lo] * (1 - u) + arrZ[lo + 1] * u;
}

function sampleImplant(implant, X, Y, N, sign, scale, pose, options) {
  options = options || {};
  var syntheticToric = options.syntheticToric || null;
  var usePose = hasNonZeroIOLPose(pose);
  var useToric = !!(syntheticToric && syntheticToric.enabled);
  // 2026-05-09 — radial 1-D implants : reconstruct directly on the FFT grid
  // via radialInterpAtPoint. No bilinear chain, no resample loss. Behaves
  // identically with respect to pose, toric overlay and sign/scale.
  var radial1d = (implant && implant.sourceKind === 'implant_radial_1d'
                  && implant.radial && implant.radial.r_mm);

  if (!usePose && !useToric) {
    var w0 = new Float64Array(N);
    var outsideCount0 = 0;
    for (var i = 0; i < N; i++) {
      var base0 = radial1d
        ? radialInterpAtPoint(implant, X[i], Y[i])
        : bilinearInterp(implant, implant.w, X[i], Y[i]);
      if (!Number.isFinite(base0)) { w0[i] = NaN; outsideCount0++; continue; }
      w0[i] = sign * scale * base0;
    }
    return w0;
  }

  var w = new Float64Array(N);
  var outsideCount = 0;

  if (!usePose) {
    for (var i = 0; i < N; i++) {
      var base1 = radial1d
        ? radialInterpAtPoint(implant, X[i], Y[i])
        : bilinearInterp(implant, implant.w, X[i], Y[i]);
      if (!Number.isFinite(base1)) { outsideCount++; w[i] = NaN; continue; }
      var val1 = sign * scale * base1;
      if (useToric) val1 += evalSyntheticToricAtLocalCoords(X[i], Y[i], syntheticToric);
      w[i] = val1;
    }
    return w;
  }

  var poseMat = buildIOLPoseMatrix(pose);
  var ex = poseMat.ex, ey = poseMat.ey, ez = poseMat.ez;
  var ez2 = ez[2];

  if (Math.abs(ez2) < 1e-9) {
    for (var i = 0; i < N; i++) w[i] = NaN;
    return w;
  }

  for (var i = 0; i < N; i++) {
    var gx = X[i] - poseMat.decXmm;
    var gy = Y[i] - poseMat.decYmm;
    var gz = -(ez[0] * gx + ez[1] * gy) / ez2;
    var u = gx * ex[0] + gy * ex[1] + gz * ex[2];
    var v = gx * ey[0] + gy * ey[1] + gz * ey[2];
    var base2 = radial1d
      ? radialInterpAtPoint(implant, u, v)
      : bilinearInterp(implant, implant.w, u, v);
    if (!Number.isFinite(base2)) { outsideCount++; w[i] = NaN; continue; }
    var val2 = sign * scale * base2;
    if (useToric) val2 += evalSyntheticToricAtLocalCoords(u, v, syntheticToric);
    w[i] = val2;
  }
  return w;
}

function objectVergenceOPD(X, Y, N, L_D) {
  const opd = new Float64Array(N);
  if (!Number.isFinite(L_D) || Math.abs(L_D) < 1e-15) return opd;

  const s_mm = 1000.0 / Math.abs(L_D);
  const s2 = s_mm * s_mm;

  // Clinical object-vergence convention:
  //   distance = 0 D
  //   near object vergence is negative
  //
  // Paraxial expansion:
  //   OPD ≈ (-L_D / 2) · r²   [µm, with r in mm]
  //
  // Therefore negative near vergence adds positive quadratic OPD,
  // while positive vergence adds negative quadratic OPD.
  const sign = -Math.sign(L_D);

  for (let i = 0; i < N; i++) {
    const r2 = X[i] * X[i] + Y[i] * Y[i];
    opd[i] = sign * 1000.0 * (Math.sqrt(s2 + r2) - s_mm);
  }

  return opd;
}

// ── PTD geometry cache: ATA depends only on (X, Y, mask) ──
var _ptdGeomCache = null; // { key, ATA, colVecs, count, r2 }

function _buildPTDGeometry(X, Y, mask, N) {
  // Build a cache key from grid identity AND mask (count + hash)
  // This prevents iolPowerCentral's sub-mask from reusing full-pupil ATA.
  var mCount = 0, mHash = 0;
  for (var mi = 0; mi < N; mi++) { if (mask[mi]) { mCount++; mHash = (mHash * 31 + mi) | 0; } }
  var key = N + '_' + X[0].toFixed(8) + '_' + X[N-1].toFixed(8) + '_m' + mCount + '_' + mHash;
  if (_ptdGeomCache && _ptdGeomCache.key === key) return _ptdGeomCache;

  var ATA = new Float64Array(16);
  var r2 = new Float64Array(N);
  var count = 0;
  for (var i = 0; i < N; i++) {
    if (!mask[i]) continue;
    count++;
    var x = X[i], y = Y[i], rr = x * x + y * y;
    r2[i] = rr;
    ATA[0]  += 1.0;   ATA[1]  += x;     ATA[2]  += y;     ATA[3]  += rr;
    ATA[4]  += x;     ATA[5]  += x*x;   ATA[6]  += x*y;   ATA[7]  += x*rr;
    ATA[8]  += y;     ATA[9]  += x*y;   ATA[10] += y*y;   ATA[11] += y*rr;
    ATA[12] += rr;    ATA[13] += x*rr;  ATA[14] += y*rr;  ATA[15] += rr*rr;
  }
  _ptdGeomCache = { key: key, ATA: ATA, r2: r2, count: count };
  return _ptdGeomCache;
}

/**
 * Least-squares removal of piston, tip, tilt, and defocus from a wavefront.
 * Fits W(x,y) = a₀ + a₁·x + a₂·y + a₃·(x²+y²) over the masked pupil region.
 * The fitted surface is subtracted to isolate higher-order residual aberrations.
 * @param {Float64Array} W - Input wavefront OPD (µm), length N
 * @param {Float64Array} X - x-coordinates (mm), length N
 * @param {Float64Array} Y - y-coordinates (mm), length N
 * @param {Uint8Array} mask - Pupil mask
 * @param {number} N - Total array length (gridN²)
 * @returns {{fit: Float64Array, coeff: Float64Array, coeffs: Float64Array}} fit = fitted surface, coeff/coeffs = [a₀, a₁, a₂, a₃]
 */
function fitPistonTiltDefocus(W, X, Y, mask, N) {
  // Least squares: W = a0 + a1*X + a2*Y + a3*r²
  //
  // R269 (audit R266 sync, 2026-06-08) — port from AIOLsci R266.
  // Build ATA and ATb on the SAME finite sample set. The previous
  // implementation reused a geometry-only ATA over every masked cell,
  // while ATb skipped NaN wavefront samples. On cropped Pentacam/OPD
  // maps this silently biased the fitted PTD term because the normal
  // equations described different pupils on their left and right sides.
  // PTD removal is data-dependent, so a per-call finite-sample Gram
  // matrix is the safer contract. Pinned by test_r265_ptd_nan_sample_contract.js.
  var ATA = new Float64Array(16);
  var ATb = new Float64Array(4);
  var count = 0;

  for (var i = 0; i < N; i++) {
    if (mask && !mask[i]) continue;
    var wv = W[i];
    if (!Number.isFinite(wv)) continue;
    var x = X[i], y = Y[i], rr = x * x + y * y;

    count++;
    ATA[0]  += 1.0;   ATA[1]  += x;     ATA[2]  += y;     ATA[3]  += rr;
    ATA[4]  += x;     ATA[5]  += x*x;   ATA[6]  += x*y;   ATA[7]  += x*rr;
    ATA[8]  += y;     ATA[9]  += x*y;   ATA[10] += y*y;   ATA[11] += y*rr;
    ATA[12] += rr;    ATA[13] += x*rr;  ATA[14] += y*rr;  ATA[15] += rr*rr;

    ATb[0] += wv;
    ATb[1] += x * wv;
    ATb[2] += y * wv;
    ATb[3] += rr * wv;
  }

  if (count < 4) {
    var zero = new Float64Array(4);
    return { coeff: zero, coeffs: zero, fit: new Float64Array(N) };
  }

  // Augmented matrix [ATA | ATb] — copy ATA so the local normal matrix
  // remains immutable during elimination.
  var M = Array.from({ length: 4 }, function(_, r) {
    var row = new Float64Array(5);
    for (var c = 0; c < 4; c++) row[c] = ATA[r * 4 + c];
    row[4] = ATb[r];
    return row;
  });

  // Gauss elimination with partial pivoting
  for (var col = 0; col < 4; col++) {
    var maxRow = col, maxVal = Math.abs(M[col][col]);
    for (var r = col + 1; r < 4; r++) {
      var v = Math.abs(M[r][col]);
      if (v > maxVal) { maxVal = v; maxRow = r; }
    }
    if (maxVal < 1e-18) { var z4 = new Float64Array(4); return { coeff: z4, coeffs: z4, fit: new Float64Array(N) }; }
    if (maxRow !== col) { var tmp = M[col]; M[col] = M[maxRow]; M[maxRow] = tmp; }
    for (var r = col + 1; r < 4; r++) {
      var f = M[r][col] / M[col][col];
      for (var c = col; c <= 4; c++) M[r][c] -= f * M[col][c];
    }
  }
  var coeff = new Float64Array(4);
  for (var r = 3; r >= 0; r--) {
    var s = M[r][4];
    for (var c = r + 1; c < 4; c++) s -= M[r][c] * coeff[c];
    coeff[r] = Math.abs(M[r][r]) < 1e-18 ? 0 : s / M[r][r];
  }
  var fit = new Float64Array(N);
  for (var i = 0; i < N; i++) {
    var rrFit = X[i] * X[i] + Y[i] * Y[i];
    fit[i] = coeff[0] + coeff[1] * X[i] + coeff[2] * Y[i] + coeff[3] * rrFit;
  }
  return { coeff: coeff, coeffs: coeff, fit: fit };
}

