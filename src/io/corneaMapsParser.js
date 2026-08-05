// src/io/corneaMapsParser.js
//
// Parsers de cartes corneennes (formats complementaires a Pentacam).
//
// 4 fonctions :
//   - parsePentacamMatrix(text)   : format matriciel Pentacam (elevation / curvature / pachy)
//   - parseElevationBFS(text)     : carte d'elevation (BFS residual)
//   - parseCurvatureCSV(text)     : carte de courbure axiale
//   - parsePachymetryCSV(text)    : carte de pachymetrie
//
// Aucune dependance APP.* ou DOM.
// Doit etre charge AVANT src/app-monolith.js.
// Extrait sans modification de code.

function parsePentacamMatrix(text, startLine, nLines) {
  const lines = text.split(/\r?\n/);
  const rows = [];
  for (let i = startLine; i < Math.min(startLine + nLines, lines.length); i++) {
    rows.push(lines[i].split(';'));
  }
  if (rows.length === 0) throw new Error('No matrix data found');

  const x = rows[0].slice(1).map(v => parseFloat(v.replace(',', '.')));
  const y = rows.slice(1).map(r => parseFloat(r[0].replace(',', '.')));
  const nx = x.length, ny = y.length;
  const data = new Float64Array(ny * nx);

  for (let iy = 0; iy < ny; iy++) {
    const row = rows[iy + 1];
    for (let ix = 0; ix < nx; ix++) {
      const v = row[ix + 1];
      data[iy * nx + ix] = (!v || v === '') ? NaN : parseFloat(v.replace(',', '.'));
    }
  }

  // Ensure increasing axes
  let xArr = Float64Array.from(x), yArr = Float64Array.from(y);
  if (xArr.length >= 2 && xArr[1] < xArr[0]) {
    xArr = xArr.slice().reverse();
    for (let iy = 0; iy < ny; iy++) {
      const row = data.slice(iy * nx, (iy + 1) * nx);
      row.reverse();
      data.set(row, iy * nx);
    }
  }
  if (yArr.length >= 2 && yArr[1] < yArr[0]) {
    yArr = yArr.slice().reverse();
    const tmp = new Float64Array(ny * nx);
    for (let iy = 0; iy < ny; iy++)
      tmp.set(data.slice((ny - 1 - iy) * nx, (ny - iy) * nx), iy * nx);
    data.set(tmp);
  }

  return attachUniformGridMeta({ x: xArr, y: yArr, z: data, nx, ny });
}

// Parse BFS elevation data
function parseElevationBFS(text) {
  const lines = text.split(/\r?\n/);
  const markers = {};
  let zoneMm = null;

  for (let i = 0; i < lines.length; i++) {
    const firstCell = lines[i].split(';')[0].trim();
    if (firstCell.startsWith('ELEVATION RELATIVE BFS FRONT')) {
      markers.frontBFS = i;
      const match = firstCell.match(/(\d+\.?\d*)\s*mm/);
      if (match) zoneMm = parseFloat(match[1]);
    } else if (firstCell.startsWith('ELEVATION RELATIVE BFS BACK')) {
      markers.backBFS = i;
    } else if (firstCell.startsWith('Radius BFS Front')) {
      markers.radiusFrontLine = i;
    } else if (firstCell.startsWith('Radius BFS Back')) {
      markers.radiusBackLine = i;
    }
  }

  if (markers.frontBFS === undefined || markers.backBFS === undefined) {
    throw new Error('BFS elevation file missing required sections');
  }

  // Parse matrices
  const frontBFS = parsePentacamMatrix(text, markers.frontBFS, 142);
  const backBFS = parsePentacamMatrix(text, markers.backBFS, 142);

  // Extract radii from marker lines
  let radiusFront = null, radiusBack = null;
  if (markers.radiusFrontLine !== undefined) {
    const cells = lines[markers.radiusFrontLine].split(';');
    const value = cells.map(v => v.trim()).filter(Boolean).pop();
    radiusFront = value ? parseFloat(value.replace(',', '.')) : null;
  }
  if (markers.radiusBackLine !== undefined) {
    const cells = lines[markers.radiusBackLine].split(';');
    const value = cells.map(v => v.trim()).filter(Boolean).pop();
    radiusBack = value ? parseFloat(value.replace(',', '.')) : null;
  }

  return { frontBFS, backBFS, radiusFront, radiusBack, zoneMm };
}

// Parse curvature data
function parseCurvatureCSV(text) {
  const lines = text.split(/\r?\n/);
  const markers = {};

  for (let i = 0; i < lines.length; i++) {
    const firstCell = lines[i].split(';')[0].trim();
    if (firstCell === 'FRONT' && !markers.sagFront) markers.sagFront = i;
    else if (firstCell === 'BACK' && !markers.sagBack) markers.sagBack = i;
    else if (firstCell.startsWith('TANGENTIAL FRONT')) markers.tanFront = i;
    else if (firstCell.startsWith('TANGENTIAL BACK')) markers.tanBack = i;
    else if (firstCell.startsWith('TOTAL CORNEAL REFRACTIVE POWER')) markers.tcrp = i;
  }

  const result = {};
  // Raw radius grids
  const sagFrontR = markers.sagFront !== undefined ? parsePentacamMatrix(text, markers.sagFront, 142) : null;
  const sagBackR = markers.sagBack !== undefined ? parsePentacamMatrix(text, markers.sagBack, 142) : null;
  const tanFrontR = markers.tanFront !== undefined ? parsePentacamMatrix(text, markers.tanFront, 142) : null;
  const tanBackR = markers.tanBack !== undefined ? parsePentacamMatrix(text, markers.tanBack, 142) : null;

  // Convert radius (mm) to diopters via shared utility
  // Front: deltaN = n_kerato - 1 = 0.3375 ; Back: deltaN = n_aq - n_cornea = -0.04
  result.sagFront = gridRadiusToDiopters(sagFrontR, 0.3375);  // anterior sagittal in D
  result.sagBack = gridRadiusToDiopters(sagBackR, -0.04);       // posterior sagittal in D
  result.tanFront = gridRadiusToDiopters(tanFrontR, 0.3375);    // anterior tangential in D
  result.tanBack = gridRadiusToDiopters(tanBackR, -0.04);        // posterior tangential in D

  // Keep raw radius grids for reference
  result.radiusFront = sagFrontR;
  result.radiusBack = sagBackR;

  // TCRP is already in diopters in the CSV
  if (markers.tcrp !== undefined) {
    result.tcrp = parsePentacamMatrix(text, markers.tcrp, 142);
  }

  return result;
}

// Parse pachymetry data
function parsePachymetryCSV(text) {
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  // Pachymetry is a single matrix starting at line 0
  return parsePentacamMatrix(text, 0, Math.min(142, lines.length));
}
