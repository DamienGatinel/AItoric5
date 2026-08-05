// src/io/opdscanParser.js
//
// Parser CSV OPDScan (Nidek / Marco OPD-Scan III).
//
// Fonctions :
//   - parseDelimitedCSVLine(line, sep)  : tokenisation d'une ligne CSV (helpers)
//   - parseMaybeNumber(v)               : conversion texte -> nombre tolerante (helpers)
//   - parseOPDScanCSV(text)             : parsing du fichier CSV exporte par OPD-Scan
//
// Les deux helpers sont places ici car OPDScan est le principal consommateur,
// mais pourraient etre rapatries dans parserUtils.js si d'autres parsers les utilisent.
//
// Extrait de src/app-monolith.js sans modification de code.
// Doit etre charge AVANT src/app-monolith.js.

// ─── parseDelimitedCSVLine ───
// GPT17-P1.3 (round-19) — moved to src/io/parserUtils.js.
// parserUtils.js is loaded BEFORE opdscanParser.js / implantParser.js
// in the dependency chain, so the symbol resolves globally. We keep
// no local definition here ; the function lives in parserUtils.js.

// ─── parseMaybeNumber ───

function parseMaybeNumber(s) {
  if (s === null || s === undefined) return null;
  const t = String(s).trim();
  if (t === '' || t.toLowerCase() === 'na' || t === '-') return null;
  const v = Number(t);
  return isFinite(v) ? v : null;
}

// ─── parseOPDScanCSV ───

// NOTE 2026-05-13 — simKFromElevation NOT wired here: parseOPDScanCSV
// returns a list of {ctCoeffs, opdCoeffs} Zernike-domain entries, not an
// anterior elevation grid {x,y,z,nx,ny}. SimK computation would require
// reconstructing the elevation grid from CT Zernike coefficients first.
// Downstream consumers must call simKFromElevation.compute() themselves
// after reconstructing the grid via reconstructZernikeOnGrid().
function parseOPDScanCSV(csvText, filename) {
  const lines = csvText.split(/\r?\n/);
  if (lines.length < 2) return { entries: [] };

  const headers = parseDelimitedCSVLine(lines[0], ',');
  // dbg('[parseOPDScanCSV] headers:', headers.length, 'columns');

  // Find key column indices
  const iPatID = pickField(headers, 'PatID');
  const iName  = pickField(headers, 'Name');
  const iEye   = pickField(headers, 'Eye');
  const iZOrder = pickField(headers, 'Zernike_order');
  const iCTzone = pickField(headers, 'CTzone');
  const iCTWFvalid = pickField(headers, 'CTWFvalidZone');

  // dbg('[parseOPDScanCSV] key columns:', { iPatID, iName, iEye, iZOrder, iCTzone, iCTWFvalid });

  // Find CT coefficient columns (CTc00, CTc01, ...)
  const ctColMap = {};  // j → column index
  const opdColMap = {}; // j → column index
  for (let h = 0; h < headers.length; h++) {
    const hdr = headers[h].trim();
    const ctMatch = hdr.match(/^CTc(\d{2})$/i);
    if (ctMatch) {
      ctColMap[parseInt(ctMatch[1], 10)] = h;
    }
    const opdMatch = hdr.match(/^OPDc(\d{2})$/i);
    if (opdMatch) {
      opdColMap[parseInt(opdMatch[1], 10)] = h;
    }
  }

  const ctIndices = Object.keys(ctColMap).map(Number).sort((a, b) => a - b);
  const opdIndices = Object.keys(opdColMap).map(Number).sort((a, b) => a - b);
  // dbg('[parseOPDScanCSV] CT coeffs found:', ctIndices.length, 'OPD coeffs found:', opdIndices.length);

  const entries = [];

  for (let row = 1; row < lines.length; row++) {
    const line = lines[row].trim();
    if (!line) continue;
    const fields = parseDelimitedCSVLine(line, ',');

    const patID = iPatID >= 0 ? (fields[iPatID] || '').trim() : '';
    const name  = iName >= 0 ? (fields[iName] || '').trim() : '';
    const eye   = iEye >= 0 ? (fields[iEye] || '').trim() : '';
    const zOrder = iZOrder >= 0 ? parseMaybeNumber(fields[iZOrder]) : null;
    const ctZone = iCTzone >= 0 ? parseMaybeNumber(fields[iCTzone]) : null;

    // Extract CT Zernike coefficients
    const ctCoeffs = {};
    let ctCount = 0;
    for (const j of ctIndices) {
      const val = parseMaybeNumber(fields[ctColMap[j]]);
      if (val !== null) {
        ctCoeffs[j] = val;  // values in µm
        ctCount++;
      }
    }

    // Extract OPD Zernike coefficients
    const opdCoeffs = {};
    let opdCount = 0;
    for (const j of opdIndices) {
      const val = parseMaybeNumber(fields[opdColMap[j]]);
      if (val !== null) {
        opdCoeffs[j] = val;
        opdCount++;
      }
    }

    // Determine max Zernike order
    let maxOrder = zOrder;
    if (!maxOrder || !isFinite(maxOrder)) {
      const maxJ = Math.max(...Object.keys(ctCoeffs).map(Number), 0);
      maxOrder = inferZernikeOrderFromTermCount(maxJ + 1);
    }

    // Reference pupil diameter + vendor valid zone
    const refPupilMm = (ctZone && isFinite(ctZone)) ? ctZone : 6.0;
    const validZoneMm = (iCTWFvalid >= 0) ? parseMaybeNumber(fields[iCTWFvalid]) : null;

    // Require contiguous CT Zernike prefix up to at least order 6 when available
    const requiredOrder = Math.min(6, maxOrder);
    const usable = hasContiguousZernikePrefix(ctCoeffs, maxOrder, requiredOrder);
    const usableReason = usable ? '' : ('Missing contiguous CT Zernike coefficients up to order ' + requiredOrder);

    const entry = {
      id: 'opd_' + row + '_' + (eye || 'x'),
      patientName: normalizePatientName(name),
      patId: patID,
      eye: eye,
      maxOrder: maxOrder,
      refPupilMm: refPupilMm,
      validZoneMm: validZoneMm,
      requiredOrder: requiredOrder,
      ctCoeffs: ctCoeffs,
      opdCoeffs: opdCoeffs,
      ctCount: ctCount,
      opdCount: opdCount,
      usable: usable,
      usableReason: usableReason
    };

    entries.push(entry);
    // dbg parseOPDScanCSV Row
  }

  return { entries: entries };
}

