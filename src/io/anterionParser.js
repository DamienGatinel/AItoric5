// src/io/anterionParser.js
//
// Parser Anterion (Heidelberg Engineering).
//
// 4 fonctions :
//   - parseAnterionNumber(raw)                : parse d'une cellule numerique
//   - parseAnterionAxisCell(raw)              : parse d'une cellule d'axe
//   - parseAnterionMapSection(lines, start)   : parse d'une section de carte
//   - parseAnterionCSV(text)                  : entry point
//
// Extrait de src/app-monolith.js sans modification de code.
// Doit etre charge AVANT src/app-monolith.js.

// ─── parseAnterionNumber ───

function parseAnterionNumber(v) {
  if (v === null || v === undefined) return NaN;
  const s = String(v).trim();
  if (!s || s.toLowerCase() === 'na') return NaN;
  return Number(s.replace(',', '.'));
}

// ─── parseAnterionAxisCell ───

function parseAnterionAxisCell(cell, axisName) {
  const s = String(cell).trim();
  const m = s.match(new RegExp(`\\[${axisName}=\\s*([+-]?\\d+(?:\\.\\d+)?)\\]`));
  return m ? Number(m[1]) : NaN;
}

// ─── parseAnterionMapSection ───

function parseAnterionMapSection(lines, startIdx) {
  const title = lines[startIdx].split(',').slice(1).join(',').trim();
  const meta = { title };
  let i = startIdx + 1;

  while (i < lines.length && !lines[i].startsWith(',[x=')) {
    const parts = lines[i].split(',');
    const key = (parts[0] || '').trim();
    const val = parts.slice(1).join(',').trim();
    if (key) meta[key] = val;
    i++;
  }

  if (i >= lines.length) {
    throw new Error(`Anterion map header not found for: ${title}`);
  }

  const header = lines[i].split(',');
  const xVals = [];
  for (let c = 1; c < header.length; c++) {
    const xv = parseAnterionAxisCell(header[c], 'x');
    if (Number.isFinite(xv)) xVals.push(xv);
  }
  i++;

  const yVals = [];
  const rows = [];
  while (i < lines.length && lines[i].startsWith('[y=')) {
    const parts = lines[i].split(',');
    const yv = parseAnterionAxisCell(parts[0], 'y');
    if (!Number.isFinite(yv)) break;

    yVals.push(yv);
    rows.push(parts.slice(1, 1 + xVals.length).map(parseAnterionNumber));
    i++;
  }

  // Anterion exports rows from y=+4 to y=-4 (top-to-bottom in image coords),
  // but the actual cornea orientation has superior/inferior inverted.
  // Flip rows vertically so y goes from -4 to +4 (anatomical convention).
  yVals.reverse();
  rows.reverse();

  const nx = xVals.length;
  const ny = yVals.length;
  const z = new Float64Array(nx * ny);

  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      z[iy * nx + ix] = rows[iy][ix];
    }
  }

  return {
    nextIdx: i,
    map: {
      meta,
      grid: attachUniformGridMeta({
        x: Float64Array.from(xVals),
        y: Float64Array.from(yVals),
        z,
        nx,
        ny
      })
    }
  };
}

// ─── parseAnterionCSV ───

function parseAnterionCSV(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim() !== '');
  const metadata = {};
  let i = 0;

  if (lines.length && lines[0].trim() === '[Examination details]') {
    i = 1;
    while (i < lines.length && !lines[i].startsWith('[Map],')) {
      const parts = lines[i].split(',');
      const key = (parts[0] || '').trim();
      const val = parts.slice(1).join(',').trim();
      if (key) metadata[key] = val;
      i++;
    }
  }

  const maps = {};

  while (i < lines.length) {
    if (!lines[i].startsWith('[Map],')) {
      i++;
      continue;
    }
    const parsed = parseAnterionMapSection(lines, i);
    maps[parsed.map.meta.title] = parsed.map;
    i = parsed.nextIdx;
  }

  // Log all map titles found for debugging
  const mapTitles = Object.keys(maps);
  /* [log removed] */

  // Try exact names first, then fuzzy match for variations
  function findMap(exact, ...keywords) {
    if (maps[exact]) return maps[exact].grid;
    // Fuzzy: find map whose title contains all keywords (case-insensitive)
    for (const title of mapTitles) {
      const low = title.toLowerCase();
      if (keywords.every(k => low.includes(k.toLowerCase()))) return maps[title].grid;
    }
    return null;
  }

  const antFrontRaw = findMap('Anterior raw elevation', 'anterior', 'raw', 'elevation');
  const postRaw = findMap('Posterior raw elevation', 'posterior', 'raw', 'elevation');
  const antFrontBFS = findMap('Anterior elevation (BFS)', 'anterior', 'elevation', 'bfs');
  const postBFS = findMap('Posterior elevation (BFS)', 'posterior', 'elevation', 'bfs');
  const pachyGrid = maps['Pachymetry']?.grid || null;

  let elevation = null;
  let elevationSource = 'none';
  let diagnostics = {
    hasRawFront: !!antFrontRaw,
    hasRawBack: !!postRaw,
    hasPachymetry: !!pachyGrid,
    opticalReady: false,
    rawVsPachy: null,
    warning: null
  };

  if (antFrontRaw && postRaw) {
    const rawBundle = buildAbsoluteSurfaceBundleFromRawUm(
      antFrontRaw,
      postRaw,
      pachyGrid,
      'Anterion'
    );

    elevation = {
      front: rawBundle.front,
      back: rawBundle.back,
      backRelFront: rawBundle.backRelFront
    };
    elevationSource = 'raw';
    diagnostics.opticalReady = true;
    diagnostics.rawVsPachy = rawBundle.qc;
  } else {
    if (antFrontBFS || postBFS) {
      elevationSource = 'bfs_display_only';
      diagnostics.warning =
        'Raw anterior/posterior elevation missing: BFS maps kept for display only, optical simulation disabled.';
      console.warn(
        'Anterion: BFS residual maps loaded for display only; optical simulation disabled until raw elevations are available.'
      );
    }
  }
  /* [log removed] */

  const elevationBFS =
    (antFrontBFS || postBFS) ? {
      frontBFS: antFrontBFS || null,
      backBFS: postBFS || null,
      radiusFront: parseAnterionNumber(maps[mapTitles.find(t => t.toLowerCase().includes('anterior') && t.toLowerCase().includes('bfs'))]?.meta['Reference surface radius']),
      radiusBack: parseAnterionNumber(maps[mapTitles.find(t => t.toLowerCase().includes('posterior') && t.toLowerCase().includes('bfs'))]?.meta['Reference surface radius']),
      zoneMm: null,
      coverageMm: elevation ? Math.abs(elevation.front.x[elevation.front.x.length - 1] - elevation.front.x[0]) : null
    } : null;

  const curvature =
    (
      maps['Anterior axial curvature'] ||
      maps['Posterior axial curvature'] ||
      maps['Anterior tangential curvature'] ||
      maps['Posterior tangential curvature'] ||
      maps['Total corneal power']
    ) ? {
      sagFront: maps['Anterior axial curvature']?.grid || null,
      sagBack: maps['Posterior axial curvature']?.grid || null,
      tanFront: maps['Anterior tangential curvature']?.grid || null,
      tanBack: maps['Posterior tangential curvature']?.grid || null,
      tcrp: maps['Total corneal power']?.grid || null,
      radiusFront: null,
      radiusBack: null
    } : null;

  const pachymetry = maps['Pachymetry']?.grid || null;

  // GPT-P0.2 + GPT2-P1.2 (round-4 GPT-5.5, 2026-05-07) — fail-closed
  // elevation validation.
  if (elevation && elevation.front) {
    if (typeof validateElevationSurfaceGrid !== 'function') {
      var errVU_ant = new Error('Anterion : elevation validator unavailable. '
        + 'opticsPipeline.js must be loaded before anterionParser.js. '
        + 'Refusing clinical topography import to avoid silent corruption.');
      errVU_ant.code = 'ELEVATION_VALIDATOR_UNAVAILABLE';
      throw errVU_ant;
    }
    elevation.front.source = 'anterion';
    validateElevationSurfaceGrid(elevation.front, 'Anterion anterior elevation');
    if (elevation.back) {
      elevation.back.source = 'anterion';
      validateElevationSurfaceGrid(elevation.back, 'Anterion posterior elevation');
    }
  }

  var out = {
    instrument: 'anterion',
    metadata: metadata,
    elevation: elevation,
    elevationBFS: elevationBFS,
    curvature: curvature,
    pachymetry: pachymetry,
    maps: maps,
    diagnostics: diagnostics,
    elevationSource: elevationSource
  };
  if (out.metadata == null) out.metadata = {};
  // 2026-05-13 — Compute SimK-equivalent K1/K2 and steep/flat axes
  // from anterior elevation grid (axial-K on a 1.5 mm ring, OSA
  // convention). Skipped if the export already ships K1/K2.
  if (elevation && elevation.front && typeof simKFromElevation === 'object'
      && simKFromElevation && typeof simKFromElevation.compute === 'function') {
    var _hasK = Number.isFinite(+out.metadata.K1_D) || Number.isFinite(+out.metadata.simKKf)
             || Number.isFinite(+out.metadata.K_flat_D) || Number.isFinite(+out.metadata.simK_flat_D);
    if (!_hasK) {
      try {
        var _simK = simKFromElevation.compute(elevation && elevation.front, { ringRadius_mm: 1.5 });
        if (_simK && _simK.ok) {
          out.metadata.K1_D            = _simK.K1_D;
          out.metadata.K2_D            = _simK.K2_D;
          out.metadata.K_flat_D        = _simK.K_flat_D;
          out.metadata.K_steep_D       = _simK.K_steep_D;
          out.metadata.simK_flat_D     = _simK.simK_flat_D;
          out.metadata.simK_steep_D    = _simK.simK_steep_D;
          out.metadata.simKKf          = _simK.simKKf;
          out.metadata.simKKs          = _simK.simKKs;
          out.metadata.K_mean_D        = _simK.K_mean_D;
          out.metadata.corneal_cyl_D   = _simK.cyl_D;
          out.metadata.axis_deg        = _simK.axis_deg;
          out.metadata.simK_steep_axis = _simK.simK_steep_axis;
          out.metadata.simKAxs         = _simK.simKAxs;
          out.metadata.K1_axis_deg     = _simK.K1_axis_deg;
          out.metadata.K2_axis_deg     = _simK.K2_axis_deg;
          out.metadata.K_source        = _simK.K_source;
          out.metadata._simK_diagnostics = {
            method:        _simK.method,
            ringRadius_mm: _simK.ringRadius_mm,
            nValid:        _simK.nValid,
            nFit:          _simK.nFit,
            apexSagSign:   _simK.apexSagSign,
            bfsRadius_mm:  _simK.bfsRadius_mm
          };
        } else if (_simK && !_simK.ok) {
          out.metadata._simK_diagnostics = { ok: false, reason: _simK.reason };
        }
      } catch (eSimK) {
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[anterionParser] simKFromElevation failed:', eSimK && eSimK.message);
        }
      }
    }
  }

  // R93 — posterior smoothing + phase-screen warning (parserUtils.js)
  try { maybeSmoothPosterior(out.elevation, 'anterion'); } catch (_eS) {}

  return out;
}

