// src/io/scansysParser.js
//
// Parsers Scansys (CSO) — formats XLSX elevation et wavefront.
//
// 5 fonctions :
//   - parseScansysGridSection(...)
//   - parseFilenameDateTimeStamp(filename)
//   - parseScansysElevationXLSX(arrayBuffer)
//   - parseScansysZernikeHeader(...)
//   - parseScansysWavefrontXLSX(arrayBuffer)
//
// Dependance : XLSXLib (vendor/xlsx.full.min.js).
//
// Extrait de src/app-monolith.js sans modification de code.
// Doit etre charge AVANT src/app-monolith.js.

// ─── parseScansysGridSection ───

function parseScansysGridSection(lines, startIdx, expectedTag) {
  const header = String(lines[startIdx] || '').trim();
  const parts = header.split(';');
  const tag = (parts[0] || '').trim().toUpperCase();
  if (expectedTag && tag !== expectedTag.toUpperCase()) {
    throw new Error('Unexpected Scansys section tag: ' + tag + ', expected ' + expectedTag);
  }

  const xVals = parts.slice(1).filter(v => String(v).trim() !== '').map(scansysToNumber);
  const nx = xVals.length;
  const yVals = [];
  const rowsData = [];

  let i = startIdx + 1;
  while (i < lines.length) {
    const line = String(lines[i] || '').trim();
    if (!line) { i++; continue; }
    if (/^CRN[FB]\b/i.test(line)) break;

    const p = line.split(';');
    const y = scansysToNumber(p[0]);
    if (!Number.isFinite(y)) break;

    const row = new Float64Array(nx);
    for (let ix = 0; ix < nx; ix++) {
      const vv = p[ix + 1];
      row[ix] = (vv === '' || vv === null || vv === undefined) ? NaN : scansysToNumber(vv);
    }
    yVals.push(y);
    rowsData.push(row);
    i++;
  }

  const ny = yVals.length;
  const z = new Float64Array(nx * ny);
  for (let iy = 0; iy < ny; iy++) z.set(rowsData[iy], iy * nx);

  let x = Float64Array.from(xVals);
  let y = Float64Array.from(yVals);

  if (x.length >= 2 && x[1] < x[0]) {
    x = x.slice().reverse();
    for (let iy = 0; iy < ny; iy++) {
      const row = z.slice(iy * nx, (iy + 1) * nx);
      row.reverse();
      z.set(row, iy * nx);
    }
  }

  if (y.length >= 2 && y[1] < y[0]) {
    y = y.slice().reverse();
    const tmp = new Float64Array(nx * ny);
    for (let iy = 0; iy < ny; iy++) {
      tmp.set(z.slice((ny - 1 - iy) * nx, (ny - iy) * nx), iy * nx);
    }
    z.set(tmp);
  }

  return {
    nextIdx: i,
    tag: tag,
    grid: attachUniformGridMeta({ x, y, z, nx, ny })
  };
}

// ─── parseFilenameDateTimeStamp ───

function parseFilenameDateTimeStamp(filename) {
  const m = String(filename || '').match(/_(\d{8})_(\d{6})(?:\.[^.]+)?$/);
  if (!m) return null;
  const d = m[1], t = m[2];
  const iso = d.slice(0,4) + '-' + d.slice(4,6) + '-' + d.slice(6,8) +
    'T' + t.slice(0,2) + ':' + t.slice(2,4) + ':' + t.slice(4,6);
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

// ─── parseScansysElevationXLSX ───

function parseScansysElevationXLSX(arrayBuffer, filename) {
  const parsed = readFirstSheetRowsXLSX(arrayBuffer);
  const lines = flattenFirstColumnLines(parsed.rows);

  let iFront = -1, iBack = -1;
  for (let i = 0; i < lines.length; i++) {
    const s = String(lines[i] || '').trim().toUpperCase();
    if (s.startsWith('CRNF;')) iFront = i;
    else if (s.startsWith('CRNB;')) iBack = i;
  }
  if (iFront < 0 || iBack < 0) {
    throw new Error('Scansys elevation workbook must contain CRNF and CRNB sections');
  }

  const frontRaw = parseScansysGridSection(lines, iFront, 'CRNF').grid;
  const backRaw  = parseScansysGridSection(lines, iBack,  'CRNB').grid;
  const elevation = convertScansysRawToElevation(frontRaw, backRaw);

  // GPT-P0.2 + GPT2-P1.2 (round-4 GPT-5.5, 2026-05-07) — fail-closed
  // elevation validation.
  if (elevation && elevation.front) {
    if (typeof validateElevationSurfaceGrid !== 'function') {
      var errVU_sc = new Error('Scansys : elevation validator unavailable. '
        + 'opticsPipeline.js must be loaded before scansysParser.js. '
        + 'Refusing clinical topography import to avoid silent corruption.');
      errVU_sc.code = 'ELEVATION_VALIDATOR_UNAVAILABLE';
      throw errVU_sc;
    }
    elevation.front.source = 'scansys';
    validateElevationSurfaceGrid(elevation.front, 'Scansys anterior elevation');
    if (elevation.back) {
      elevation.back.source = 'scansys';
      validateElevationSurfaceGrid(elevation.back, 'Scansys posterior elevation');
    }
  }

  var out = {
    instrument: 'scansys',
    metadata: {
      sourceFile: filename,
      sheetName: parsed.sheetName,
      examTimeMs: parseFilenameDateTimeStamp(filename),
      centralThicknessUm: elevation.centralThicknessUm,
      notes: 'Scansys raw sagittal heights converted to centered anterior/posterior surfaces (mm)'
    },
    elevation: {
      front: elevation.front,
      back: elevation.back,
      backRelFront: elevation.backRelFront
    },
    elevationBFS: null,
    curvature: {
      sagFront: synthesizeSagittalCurvatureMap(elevation.front, 0.3375),
      sagBack:  synthesizeSagittalCurvatureMap(elevation.back,  -0.04),
      tanFront: null,
      tanBack: null,
      tcrp: null,
      radiusFront: null,
      radiusBack: null
    },
    pachymetry: null
  };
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
          console.warn('[scansysParser] simKFromElevation failed:', eSimK && eSimK.message);
        }
      }
    }
  }

  // R93 — posterior smoothing + phase-screen warning (parserUtils.js)
  try { maybeSmoothPosterior(out.elevation, 'scansys'); } catch (_eS) {}

  return out;
}

// ─── parseScansysZernikeHeader ───

function parseScansysZernikeHeader(header) {
  if (header === null || header === undefined) return null;
  const s = String(header).trim();
  const m = s.match(/^Z([\u2080\u2081\u2082\u2083\u2084\u2085\u2086\u2087\u2088\u20890-9]+)([\u207B\u2212-]?[\u2070\u00B9\u00B2\u00B3\u2074\u2075\u2076\u2077\u2078\u20790-9]+)$/);
  if (!m) return null;

  const subMap = { '\u2080':'0','\u2081':'1','\u2082':'2','\u2083':'3','\u2084':'4','\u2085':'5','\u2086':'6','\u2087':'7','\u2088':'8','\u2089':'9' };
  const supMap = { '\u2070':'0','\u00B9':'1','\u00B2':'2','\u00B3':'3','\u2074':'4','\u2075':'5','\u2076':'6','\u2077':'7','\u2078':'8','\u2079':'9','\u207B':'-','\u2212':'-' };

  function tr(str, map) {
    return String(str).split('').map(ch => map[ch] || ch).join('');
  }

  const n = Number(tr(m[1], subMap));
  const mm = Number(tr(m[2], supMap));
  return (Number.isFinite(n) && Number.isFinite(mm)) ? { n, m: mm } : null;
}

// ─── parseScansysWavefrontXLSX ───

function parseScansysWavefrontXLSX(arrayBuffer, filename) {
  const parsed = readFirstSheetRowsXLSX(arrayBuffer);
  if (!parsed.rows.length) return { entries: [] };

  const headers = parsed.rows[0] || [];
  const dataRows = parsed.rows.slice(1).filter(r => r && r.some(v => v !== null && v !== undefined && String(v).trim() !== ''));

  const zCols = [];
  for (let c = 0; c < headers.length; c++) {
    const mode = parseScansysZernikeHeader(headers[c]);
    if (mode) zCols.push({ col: c, mode });
  }

  const entries = [];
  for (let r = 0; r < dataRows.length; r++) {
    const row = dataRows[r];
    const rowObj = {};
    for (let c = 0; c < headers.length; c++) rowObj[String(headers[c] || '').trim()] = row[c];

    const maxOrder = Number(rowObj['AberrationOrder']);
    if (!Number.isFinite(maxOrder) || maxOrder < 1) continue;

    const modes = buildZernikeModeList(maxOrder, 0);
    const modeToJ = {};
    for (let j = 0; j < modes.length; j++) modeToJ[modes[j].n + ',' + modes[j].m] = j;

    const ctCoeffs = {};
    let ctCount = 0;
    for (const zc of zCols) {
      const key = zc.mode.n + ',' + zc.mode.m;
      const j = modeToJ[key];
      if (!Number.isFinite(j)) continue;
      const val = scansysToNumber(row[zc.col]);
      if (Number.isFinite(val)) {
        ctCoeffs[j] = val;
        ctCount++;
      }
    }

    const requiredOrder = Math.min(6, maxOrder);
    const usable = hasContiguousZernikePrefix(ctCoeffs, maxOrder, requiredOrder);
    const eye = rowObj['Eye Type'] || '';
    const pid = rowObj['PID'];
    const timeVal = rowObj['Time'];
    const examTimeMs = (timeVal instanceof Date) ? timeVal.getTime() : Date.parse(String(timeVal || ''));

    entries.push({
      id: 'scansys_wf_' + r + '_' + String(eye || 'x').toLowerCase(),
      patientName: pid ? ('PID ' + pid) : 'Scansys',
      patId: pid || '',
      eye: eye,
      maxOrder: maxOrder,
      refPupilMm: inferScansysRefPupilMm(rowObj),
      validZoneMm: inferScansysRefPupilMm(rowObj),
      requiredOrder: requiredOrder,
      ctCoeffs: ctCoeffs,
      opdCoeffs: {},
      ctCount: ctCount,
      opdCount: 0,
      usable: usable,
      usableReason: usable ? '' : ('Missing contiguous Zernike coefficients up to order ' + requiredOrder),
      sourceInstrument: 'scansys',
      sourceFile: filename,
      examTimeMs: Number.isFinite(examTimeMs) ? examTimeMs : null,
      quality: rowObj['Quality Specification'] || ''
    });
  }

  return { entries };
}

