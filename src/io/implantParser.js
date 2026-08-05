// src/io/implantParser.js
//
// Parsers de cartes de front d'onde d'implants (3 formats).
//
// Fonctions :
//   - parseImplantCSV(text)          : CSV (grille uniforme x, y, W)
//   - xlsxToCSVText(arrayBuffer)     : convertit la 1re feuille XLSX en CSV
//   - parseImplantXLSX(arrayBuffer)  : XLSX (SheetJS) auto-detection feuille
//   - parseImplantJSON(jsonStr)      : JSON (format interne exporte)
//
// Dependances :
//   - XLSXLib (SheetJS)                  : global, charge via vendor/xlsx.full.min.js
//   - validateImportedWavefrontGrid      : reste dans src/app-monolith.js
//   - console.warn                       : builtin
//
// Aucune reference APP.* ou DOM.
// Doit etre charge APRES vendor/xlsx.full.min.js et AVANT src/app-monolith.js.
// Extrait sans modification de code.

// ─── parseImplantCSV + xlsxToCSVText + parseImplantXLSX ───

function parseImplantCSV(text) {
  function parseCsvNumCell(s) {
    var t = String(s == null ? '' : s).trim();
    if (t === '') return NaN;
    var v = Number(t.replace(',', '.'));
    return Number.isFinite(v) ? v : NaN;
  }

  var rawLines = text.split(/\r?\n/).filter(function(l) { return l.trim(); });
  if (!rawLines.length) throw new Error('Empty implant CSV');

  // Detect separator robustly across several early non-empty lines.
  // This handles European CSV well: ';' field separator + ',' decimal separator.
  function detectLikelySeparator(lines) {
    var candidates = [';', ','];
    var best = { sep: ',', bestNumeric: -1, score: -1, width: -1 };
    var maxLines = Math.min(lines.length, 12);
    for (var ci = 0; ci < candidates.length; ci++) {
      var cand = candidates[ci];
      var score = 0, bestNumeric = 0, width = 0;
      for (var li = 0; li < maxLines; li++) {
        var cells = parseDelimitedCSVLine(lines[li], cand);
        if (!cells || cells.length < 2) continue;
        var numeric = 0;
        for (var cj = 0; cj < cells.length; cj++) {
          if (Number.isFinite(parseCsvNumCell(cells[cj]))) numeric++;
        }
        if (numeric >= 2) {
          score += numeric * numeric;
          if (numeric > bestNumeric) bestNumeric = numeric;
          if (cells.length > width) width = cells.length;
        }
      }
      if (bestNumeric > best.bestNumeric ||
          (bestNumeric === best.bestNumeric && score > best.score) ||
          (bestNumeric === best.bestNumeric && score === best.score && width > best.width)) {
        best = { sep: cand, bestNumeric: bestNumeric, score: score, width: width };
      }
    }
    return best.sep;
  }

  var sep = detectLikelySeparator(rawLines);
  var rows = rawLines.map(function(l) { return parseDelimitedCSVLine(l, sep); });

  // Skip optional header row(s): find first row where cell[0] parses as a number > 0.5 (diameter)
  var dataStartRow = 0;
  while (dataStartRow < rows.length) {
    var v = parseCsvNumCell(rows[dataStartRow][0]);
    if (Number.isFinite(v) && v > 0.5) break;
    dataStartRow++;
  }
  if (dataStartRow >= rows.length - 1) {
    throw new Error('Invalid implant CSV: diameter row not found');
  }

  var diameter = parseCsvNumCell(rows[dataStartRow][0]);
  if (!Number.isFinite(diameter) || diameter <= 0) {
    throw new Error('Invalid implant diameter');
  }

  var x = Float64Array.from(rows[dataStartRow].slice(1).map(parseCsvNumCell));
  var ny = rows.length - dataStartRow - 1;
  var nx = x.length;
  if (nx < 8 || ny < 8) throw new Error('Implant grid too small (' + nx + 'x' + ny + ')');

  var y = new Float64Array(ny);
  var w = new Float64Array(nx * ny);

  for (var iy = 0; iy < ny; iy++) {
    y[iy] = parseCsvNumCell(rows[dataStartRow + 1 + iy][0]);
    for (var ix = 0; ix < nx; ix++) {
      w[iy * nx + ix] = parseCsvNumCell(rows[dataStartRow + 1 + iy][ix + 1]);
    }
  }

  // Ensure increasing x
  if (x.length >= 2 && x[1] < x[0]) {
    x = x.slice().reverse();
    for (var iy2 = 0; iy2 < ny; iy2++) {
      var row = w.slice(iy2 * nx, (iy2 + 1) * nx);
      row.reverse();
      w.set(row, iy2 * nx);
    }
  }
  // Ensure increasing y
  if (y.length >= 2 && y[1] < y[0]) {
    y = y.slice().reverse();
    var tmp = new Float64Array(ny * nx);
    for (var iy3 = 0; iy3 < ny; iy3++)
      tmp.set(w.slice((ny - 1 - iy3) * nx, (ny - iy3) * nx), iy3 * nx);
    w.set(tmp);
  }

  // Anti-alias resample if grid is too large (>700 points)
  var maxN = 700;
  if (x.length > maxN) {
    var result = antiAliasResample(x, y, w, nx, ny, maxN, diameter);
    result.refWavelengthNm = WF_REF_LAMBDA_NM_DEFAULT;
    result.sourceKind = 'implant_wavefront';
    /* [log removed] */
    return withIsolatedNodesRepaired(validateImportedWavefrontGrid(result, 'Implant wavefront'), 'Implant wavefront (CSV, rééchantillonné)');
  }

  var grid = attachUniformGridMeta({ x: x, y: y, w: w, nx: nx, ny: ny, diameter: diameter, refWavelengthNm: WF_REF_LAMBDA_NM_DEFAULT, sourceKind: 'implant_wavefront' });
  return withIsolatedNodesRepaired(validateImportedWavefrontGrid(grid, 'Implant wavefront'), 'Implant wavefront (CSV)');
}

// ── Parse XLSX implant wavefront (SheetJS) ──────────────────────
// Expected format (same layout as CSV):
//   Row 0: title string in cell A1 (optional, skipped if non-numeric A1)
//   Row R (first data row): [diameter, x0, x1, x2, ...]
//   Row R+1..end: [y_i, w(i,0), w(i,1), ...]
// Convert XLSX first sheet to CSV text (for OPDScan detection & parsing)
function xlsxToCSVText(arrayBuffer) {
  try {
    // GPT17-P2.3 (round-19) — typeof guard so a missing global doesn't ReferenceError.
    if (typeof XLSXLib === 'undefined' || !XLSXLib) return null;
    const wb = XLSXLib.read(arrayBuffer, { type: 'array', cellDates: false });
    if (!wb.SheetNames.length) return null;
    // Pick first non-empty sheet
    for (const sn of wb.SheetNames) {
      const ws = wb.Sheets[sn];
      const csv = XLSXLib.utils.sheet_to_csv(ws, { FS: ',', RS: '\n' });
      if (csv && csv.trim().length > 10) return csv;
    }
    return null;
  } catch (e) {
    console.warn('xlsxToCSVText failed:', e);
    return null;
  }
}

// Auto-detects which sheet contains the wavefront grid.
function parseImplantXLSX(arrayBuffer) {
  // GPT17-P2.3 (round-19) — typeof guard so a missing global doesn't ReferenceError.
  if (typeof XLSXLib === 'undefined' || !XLSXLib) throw new Error('SheetJS library not loaded');
  const wb = XLSXLib.read(arrayBuffer, { type: 'array', cellDates: false });

  // Find the wavefront sheet: pick largest sheet, or one not named 'Metadata'/'Radial_Profile'
  let sheetName = null;
  let bestSize = 0;
  for (const name of wb.SheetNames) {
    const low = name.toLowerCase();
    if (low === 'metadata' || low === 'radial_profile') continue;
    const ws = wb.Sheets[name];
    const range = XLSXLib.utils.decode_range(ws['!ref'] || 'A1');
    const sz = (range.e.r - range.s.r + 1) * (range.e.c - range.s.c + 1);
    if (sz > bestSize) { bestSize = sz; sheetName = name; }
  }
  if (!sheetName) sheetName = wb.SheetNames[0];

  const ws = wb.Sheets[sheetName];
  const range = XLSXLib.utils.decode_range(ws['!ref']);
  const totalRows = range.e.r - range.s.r + 1;
  const totalCols = range.e.c - range.s.c + 1;
  /* [log removed] */

  // Helper to read cell value
  function cellVal(r, c) {
    const addr = XLSXLib.utils.encode_cell({ r: range.s.r + r, c: range.s.c + c });
    const cell = ws[addr];
    if (!cell) return NaN;
    if (cell.t === 'n') return cell.v;
    if (cell.t === 's') { const n = Number(String(cell.v).trim().replace(',', '.')); return Number.isFinite(n) ? n : NaN; }
    return NaN;
  }

  // Detect header row: skip rows where A column is a string (title row)
  let dataStartRow = 0;
  while (dataStartRow < totalRows) {
    const v = cellVal(dataStartRow, 0);
    if (Number.isFinite(v) && v > 0.5) break; // Found diameter row (diameter > 0.5 mm)
    dataStartRow++;
  }
  if (dataStartRow >= totalRows) throw new Error('Could not find implant data rows in XLSX');

  // Row dataStartRow: [diameter, x0, x1, x2, ...]
  const diameter = cellVal(dataStartRow, 0);
  const nxRaw = totalCols - 1;
  const nyRaw = totalRows - dataStartRow - 1;

  /* [log removed] */

  // Read x coordinates
  const xRaw = new Float64Array(nxRaw);
  for (let c = 0; c < nxRaw; c++) xRaw[c] = cellVal(dataStartRow, c + 1);

  // Read y coordinates and wavefront data
  const yRaw = new Float64Array(nyRaw);
  const wRaw = new Float64Array(nyRaw * nxRaw);
  for (let r = 0; r < nyRaw; r++) {
    yRaw[r] = cellVal(dataStartRow + 1 + r, 0);
    for (let c = 0; c < nxRaw; c++) {
      wRaw[r * nxRaw + c] = cellVal(dataStartRow + 1 + r, c + 1);
    }
  }

  // Ensure increasing x
  let x = xRaw, y = yRaw, w = wRaw, nx = nxRaw, ny = nyRaw;
  if (x.length >= 2 && x[1] < x[0]) {
    x = x.slice().reverse();
    for (let iy = 0; iy < ny; iy++) {
      const row = w.slice(iy * nx, (iy + 1) * nx);
      row.reverse();
      w.set(row, iy * nx);
    }
  }
  // Ensure increasing y
  if (y.length >= 2 && y[1] < y[0]) {
    y = y.slice().reverse();
    const tmp = new Float64Array(ny * nx);
    for (let iy = 0; iy < ny; iy++)
      tmp.set(w.slice((ny - 1 - iy) * nx, (ny - iy) * nx), iy * nx);
    w = tmp;
  }

  // Anti-alias resample if grid too large (same maxN as CSV parser)
  const maxN = 700;
  if (nx > maxN) {
    const result = antiAliasResample(x, y, w, nx, ny, maxN, diameter);
    result.refWavelengthNm = WF_REF_LAMBDA_NM_DEFAULT;
    result.sourceKind = 'implant_wavefront';
    /* [log removed] */
    return withIsolatedNodesRepaired(validateImportedWavefrontGrid(result, 'Implant XLSX wavefront'), 'Implant wavefront (XLSX, rééchantillonné)');
  }

  const grid = attachUniformGridMeta({ x, y, w, nx, ny, diameter, refWavelengthNm: WF_REF_LAMBDA_NM_DEFAULT, sourceKind: 'implant_wavefront' });
  return withIsolatedNodesRepaired(validateImportedWavefrontGrid(grid, 'Implant XLSX wavefront'), 'Implant wavefront (XLSX)');
}


// ─── parseImplantJSON ───
//
// 2026-05-09 — supports two JSON shapes :
//
//   A) "aiolsci_implant_radial_v1" — 1-D radial profile (axisymmetric implants).
//      Storage : a few KB instead of MB ; 2-D field is rebuilt at the FFT grid
//      resolution at sample-time, eliminating any resample chain. See the
//      `parseImplantRadialJSON_v1` helper below.
//
//   B) Legacy 2-D map { x, y, w[, ...] } — kept for back-compat with user
//      uploads and the historical demoData.js base64 strings.
//
// Detection : the radial format declares `format === 'aiolsci_implant_radial_v1'`
// or carries a top-level `radial` object {r_mm[], z_um[]}.

function parseImplantRadialJSON_v1(obj) {
  // Validate radial schema
  var rad = obj.radial || obj;
  if (!rad || !Array.isArray(rad.r_mm) || !Array.isArray(rad.z_um)) {
    throw new Error('Implant radial JSON: missing radial.r_mm / radial.z_um');
  }
  if (rad.r_mm.length !== rad.z_um.length) {
    throw new Error('Implant radial JSON: r_mm.length != z_um.length ('
      + rad.r_mm.length + ' vs ' + rad.z_um.length + ')');
  }
  if (rad.r_mm.length < 8) {
    throw new Error('Implant radial JSON: too few radial samples ('
      + rad.r_mm.length + ' < 8)');
  }
  var diameter = Number(obj.diameter_mm || obj.diameter);
  if (!Number.isFinite(diameter) || diameter <= 0) {
    throw new Error('Implant radial JSON: invalid diameter_mm');
  }
  // Strict ascending r — required for np.interp-style reconstruction
  var r = Float32Array.from(rad.r_mm);
  var z = Float32Array.from(rad.z_um);
  for (var i = 1; i < r.length; i++) {
    if (!(r[i] > r[i - 1])) {
      throw new Error('Implant radial JSON: r_mm must be strictly ascending '
        + '(r[' + i + ']=' + r[i] + ' <= r[' + (i - 1) + ']=' + r[i - 1] + ')');
    }
  }
  var maxR = r[r.length - 1];
  // 2026-05-09 — minimal axes pour valider la grille (nx=ny=2 = sentinelle).
  // Le pipeline lit `data.radial` via reconstructRadialOnGrid au moment du
  // sampleImplant ; les `x,y,w` sont des place-holders pour passer
  // validateImportedWavefrontGrid.
  var grid = {
    x:        Float64Array.from([-diameter / 2, diameter / 2]),
    y:        Float64Array.from([-diameter / 2, diameter / 2]),
    w:        Float64Array.from([0, 0, 0, 0]),
    nx:       2,
    ny:       2,
    diameter: diameter,
    refWavelengthNm: Number(obj.refWavelengthNm || obj.lambdaNm || obj.lambda || WF_REF_LAMBDA_NM_DEFAULT),
    sourceKind: 'implant_radial_1d',
    radial: {
      r_mm:  r,
      z_um:  z,
      maxR:  maxR
    },
    rebakedFormat: obj.format || 'aiolsci_implant_radial_v1',
    rebakedAt:     obj.rebakedAt || null,
    originalNx:    obj.originalNx || null,
    nAcquisitions: obj.nAcquisitions || null
  };
  return attachUniformGridMeta(grid);
}

function parseImplantJSON(jsonStr) {
  const obj = JSON.parse(jsonStr);
  // 2026-05-09 — branche radial 1-D
  if (obj && (obj.format === 'aiolsci_implant_radial_v1'
              || (obj.radial && Array.isArray(obj.radial.r_mm)))) {
    return parseImplantRadialJSON_v1(obj);
  }
  let x = Float64Array.from(obj.x);
  let y = Float64Array.from(obj.y);
  const nx = x.length, ny = y.length;
  const w = new Float64Array(ny * nx);
  // Support both 2D array (w[iy][ix]) and flat array (w[iy*nx+ix]) formats
  if (Array.isArray(obj.w[0])) {
    // 2D array
    for (let iy = 0; iy < ny; iy++)
      for (let ix = 0; ix < nx; ix++)
        w[iy * nx + ix] = obj.w[iy][ix] === null ? NaN : obj.w[iy][ix];
  } else {
    // Flat array
    for (let i = 0; i < ny * nx; i++)
      w[i] = obj.w[i] === null ? NaN : obj.w[i];
  }
  if (x.length >= 2 && x[1] < x[0]) {
    x = x.slice().reverse();
    for (let iy = 0; iy < ny; iy++) {
      const row = w.slice(iy * nx, (iy + 1) * nx);
      row.reverse();
      w.set(row, iy * nx);
    }
  }
  if (y.length >= 2 && y[1] < y[0]) {
    y = y.slice().reverse();
    const tmp = new Float64Array(ny * nx);
    for (let iy = 0; iy < ny; iy++)
      tmp.set(w.slice((ny - 1 - iy) * nx, (ny - iy) * nx), iy * nx);
    w.set(tmp);
  }
  const grid = attachUniformGridMeta({
    x, y, w, nx, ny,
    diameter: Number(obj.diameter),
    refWavelengthNm: Number(obj.refWavelengthNm || obj.lambdaNm || obj.lambda || WF_REF_LAMBDA_NM_DEFAULT),
    sourceKind: 'implant_wavefront'
  });
  return withIsolatedNodesRepaired(validateImportedWavefrontGrid(grid, 'Implant JSON wavefront'), 'Implant wavefront (JSON)');
}
