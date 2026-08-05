// src/io/pentacamParser.js
//
// Parser CSV Pentacam (Oculus).
//
// Fonctions :
//   - normalizePentacamMarker(s)  : normalisation des marqueurs de section
//   - parsePentacamCSV(text, filenameHint) : parsing du fichier CSV exporte par Pentacam
//
// Note : parsePentacamMatrix (format matriciel Pentacam) reste pour l'instant
// dans src/app-monolith.js, pres des parsers de cartes corneennes. Elle sera
// rapatriee ici lors d'une phase ulterieure quand on extraira cornea maps.
//
// Aucune dependance sur APP.*, DOM, ou autres modules.
// Doit etre charge AVANT src/app-monolith.js.
// Extrait sans modification de code.

function normalizePentacamMarker(s) {
  return s.replace(/\s+/g, ' ').trim().toUpperCase();
}

// B9 (audit 2026-05-06) — extract pupil-center → corneal-apex offset
// from a Pentacam CSV header. The Pentacam CSV matrix coordinate system anchors
// elevation/curvature to the corneal apex, but the optical pupil sits
// off-axis by typically 0.2–0.5 mm (the chord-α phenomenon). When this
// offset is known we can auto-populate cfgApexPupilOffsetX/Y so the
// HOA simulation samples the cornea at the right point.
//
// Round 39 (2026-05-22) — the canonical source in CUR.CSV is the
// [PUPIL] block, located AFTER the curvature matrices (around line
// 750–760 in OCULUS exports), with labels:
//
//   [PUPIL];
//   Pupil Dia;<mm>;
//   XPupil;<µm>;       (NB: micrometers, NOT mm — divide by 1000)
//   YPupil;<µm>;
//
// We also keep the legacy header patterns ("Pupil X [mm]", etc.) for
// backward compatibility with older exports / scripted CSVs.  Scan is
// extended to ~1500 lines so the [PUPIL] block is reached, and a unit
// auto-detect divides by 1000 when |value| > 1.5 (Pentacam µm).
//
// Returns null if not found (NEVER throws — autopopulate is a nice-to-
// have, not a hard requirement). Also returns pupilDiamMm when found.
function _extractPupilOffset(lines) {
  var maxScan = Math.min(lines.length, 1500);
  var X_PATTERNS = [
    /^XPUPIL\b/i,                        // CUR.CSV [PUPIL] block — Round 39
    /^PUPIL[_\s]+X\b/i,
    /^PUPIL[_\s]+CENTER[_\s]+X\b/i,
    /^PUPILLE[_\s]+X\b/i,
    /^X[_\s]+PUPIL\b/i,
    /^PUPIL[_\s]+X[_\s]+\[MM\]/i
  ];
  var Y_PATTERNS = [
    /^YPUPIL\b/i,                        // CUR.CSV [PUPIL] block — Round 39
    /^PUPIL[_\s]+Y\b/i,
    /^PUPIL[_\s]+CENTER[_\s]+Y\b/i,
    /^PUPILLE[_\s]+Y\b/i,
    /^Y[_\s]+PUPIL\b/i,
    /^PUPIL[_\s]+Y[_\s]+\[MM\]/i
  ];
  // Pupil diameter label in CUR.CSV [PUPIL] block — Round 39
  var DIA_PATTERNS = [
    /^PUPIL[_\s]+DIA\b/i,
    /^PUPIL[_\s]+DIAMETER\b/i,
    /^PUPIL[_\s]+DIA[_\s]+\[MM\]/i
  ];
  function _matchAny(label, patterns) {
    var u = label.replace(/\s+/g, ' ').trim().toUpperCase();
    for (var i = 0; i < patterns.length; i++) {
      if (patterns[i].test(u)) return true;
    }
    return false;
  }
  function _parseValue(s) {
    if (s == null) return null;
    var v = parseFloat(String(s).replace(',', '.'));
    return Number.isFinite(v) ? v : null;
  }
  // Round 39 — Pentacam writes XPupil/YPupil in MICROMETERS in the
  // [PUPIL] block (typical values ±50 to ±500). Legacy headers may use
  // millimetres (typical |v| < 1.5). Auto-detect by magnitude: if the
  // raw value exceeds 1.5 we assume µm and divide by 1000.
  function _toMm(v) {
    if (v == null || !Number.isFinite(v)) return null;
    return (Math.abs(v) > 1.5) ? (v / 1000.0) : v;
  }
  var dx = null, dy = null, dia = null;
  for (var i = 0; i < maxScan; i++) {
    var cols = lines[i].split(';');
    if (!cols || cols.length < 2) continue;
    var label = cols[0] || '';
    if (dx === null && _matchAny(label, X_PATTERNS)) {
      dx = _toMm(_parseValue(cols[1]));
    }
    if (dy === null && _matchAny(label, Y_PATTERNS)) {
      dy = _toMm(_parseValue(cols[1]));
    }
    if (dia === null && _matchAny(label, DIA_PATTERNS)) {
      // Pupil Dia is already in mm in every Pentacam export we have seen.
      dia = _parseValue(cols[1]);
    }
    if (dx !== null && dy !== null && dia !== null) break;
  }
  // Sanity bounds : a chord α offset > 1.5 mm is non-physiological and
  // very likely a parser misfire (e.g. parsing a curvature value as an
  // offset). Refuse to surface implausible values.
  if (dx === null || dy === null) return null;
  if (Math.abs(dx) > 1.5 || Math.abs(dy) > 1.5) return null;
  return {
    dx: dx,
    dy: dy,
    pupilDiamMm: (dia != null && Number.isFinite(dia) && dia >= 0.5 && dia <= 10) ? dia : null,
    source: 'pentacam_cur_PUPIL_block'
  };
}

// Round 41 (2026-05-22) — extract eye laterality from the Pentacam CSV.
// The OCULUS export carries the laterality as a labelled row inside the
// patient header block, typically:
//   Eye;OD;        (English / French)
//   Eye;OS;
//   Auge;OD;       (German firmware)
//   Auge;OS;
//   Oeil;OD;       (older French firmware)
//   Oeil;OS;
// The row is located ~line 866 in ELE.csv, ~line 302 in ELE_BFS_8mm.csv,
// so we scan up to 1500 lines (matching _extractPupilOffset). We also
// fall back to the filename pattern _OD_ or _OS_ when the inside label
// is absent (some anonymisation scripts strip the patient header).
//
// Returns 'OD' | 'OS' | null. Accepts common OD/OS synonyms.
function _canonicalPentacamEyeSide(side) {
  var u = String(side || '').replace(/\s+/g, ' ').trim().toUpperCase();
  if (!u) return null;
  var compact = u.replace(/[^A-Z]/g, '');
  // OD / OS are the internal canonical values. Accept the common clinical,
  // French and German aliases, including RE/LE and OG, so laterality is not
  // lost before κ / limbus geometry is computed.
  if (/^(OD|R|RE)$/.test(compact) || /RIGHT|DROIT|RECHTS/.test(compact)) return 'OD';
  if (/^(OS|OG|L|LE)$/.test(compact) || /LEFT|GAUCHE|LINKS/.test(compact)) return 'OS';
  return null;
}
function _sideFromFilenameHint(filenameHint) {
  if (!filenameHint) return null;
  var f = String(filenameHint).toUpperCase();
  // Token-ish matches only. Single R/L are intentionally not accepted from
  // filenames because they create too many false positives in anonymised names.
  if (/(^|[^A-Z])(OD|RE|RIGHT|DROIT|RECHTS)([^A-Z]|$)/.test(f)) return 'OD';
  if (/(^|[^A-Z])(OS|OG|LE|LEFT|GAUCHE|LINKS)([^A-Z]|$)/.test(f)) return 'OS';
  return null;
}
function _extractEyeSideFromText(text, filenameHint) {
  if (!text && !filenameHint) return null;
  return _extractEyeSide(text ? text.split(/\r?\n/) : [], filenameHint);
}
function _extractEyeSide(lines, filenameHint) {
  var maxScan = Math.min((lines && lines.length) || 0, 1500);
  var LABEL = /^(EYE|AUGE|OEIL|ŒIL)\b/;          // also matches "Œil"
  function _normalise(s) {
    return String(s || '').replace(/\s+/g, ' ').trim().toUpperCase();
  }
  // 1. Scan the file for an Eye/Auge/Oeil label.
  for (var i = 0; i < maxScan; i++) {
    var cols = String(lines[i] || '').split(';');
    if (!cols || cols.length < 2) continue;
    var label = _normalise(cols[0]);
    if (LABEL.test(label)) {
      var side = _canonicalPentacamEyeSide(cols[1]);
      if (side) return side;
    }
  }
  // 2. Fallback to filename hint (_OD_, _OS_, _RE_, _LE_, etc. as tokens).
  return _sideFromFilenameHint(filenameHint);
}

// Round 33 — extract biometric values (ACD, WTW, AL) from the Pentacam CSV
// header.  Pentacam writes these in the [GENERAL DATA] / [Basic Data] section
// with labels that vary by firmware/locale.  We scan the first ~150 lines and
// accept multiple aliases for each value.  Never throws — missing fields just
// stay null and the user can fill them manually.
//
// Round 33b — exposed as window.extractPentacamBiometryFromText so the file
// import flow can extract biometry from ANY Pentacam file (CUR, PAC, BFS,
// ELE) — the GENERAL DATA block is typically only present in CUR.CSV.
function extractPentacamBiometryFromText(text) {
  if (!text || typeof text !== 'string') return { ACD_mm: null, WTW_mm: null, AL_mm: null, LT_mm: null };
  return _extractBiometry(text.split(/\r?\n/));
}
function _extractBiometry(lines) {
  // Round 33c — Pentacam OCULUS writes [GENERAL DATA] and [GENERAL DATA 2]
  // blocks AFTER the 142×142 elevation/curvature matrices, typically between
  // lines 700 and 1200. We must scan the WHOLE file (Pentacam files are
  // ~1300-2500 lines total). Cap at 5000 to stay safe on huge exports.
  // Split each line by any of ; , or tab — Pentacam locales differ.
  var maxScan = Math.min(lines.length, 5000);
  function parseVal(s) {
    if (s == null) return null;
    // Strip units, parentheses, brackets, "+" prefix.
    var t = String(s).replace(/\[.*?\]|\(.*?\)|mm/gi, '').trim();
    var v = parseFloat(t.replace(',', '.'));
    return Number.isFinite(v) ? v : null;
  }
  function clean(label) {
    return String(label || '').replace(/[ ]/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase();
  }
  function splitRow(line) {
    if (!line) return [];
    // Detect delimiter from this line: ; > , > tab.
    if (line.indexOf(';') >= 0) return line.split(';');
    if (line.indexOf('\t') >= 0) return line.split('\t');
    if (line.indexOf(',') >= 0) return line.split(',');
    return [line];
  }
  // Patterns for each biometric value.  Tolerant to bracketed units,
  // missing-unit variants, and English/French/German locale labels.
  // The pattern can match either ANYWHERE in the label (using .test) and the
  // value will be the next non-empty numeric cell.
  var ACD_PATTERNS = [
    /^ACD$/, /^ACD\s*[\[\(]/, /^ACD\s*MM/,
    /^ACD\s*OPT/,
    /^AC\s*DEPTH/,
    /^ANTERIOR\s*CHAMBER\s*DEPTH/,
    /^ANTERIOR\s*CHAMBER/,
    // Pentacam OCULUS native label : "Chamber Height" in [GENERAL DATA] block.
    // This is the anterior-chamber depth measured from corneal endothelium to
    // anterior lens surface. Used as ACD for ELP prediction.
    /^CHAMBER\s*HEIGHT$/, /^CHAMBER\s*HEIGHT\s*[\[\(]/,
    /VORDERKAMMER\s*TIEFE/, /^TIEFE\s*VK/, /VKT\b/,
    /^PROFONDEUR.*CHAMBRE/, /CHAMBRE\s*ANT/
  ];
  var WTW_PATTERNS = [
    /^WTW\b/, /^WTW\s*[\[\(]/,
    /^WHITE\s*TO\s*WHITE/, /^W2W\b/,
    /^HORIZONTAL\s*DIAMETER/,
    /^CORNEA\s*DIAMETER\s*HORIZONTAL/,
    // Pentacam OCULUS native labels.
    /^HWTW\b/, /^HWTW\s*[\[\(]/,           // "HWTW;11.8;" in [GENERAL DATA 2]
    /^MAX\.\s*DIAMETER$/, /^MAX\s*DIAMETER$/,  // "Max. Diameter;11.89;" in [GENERAL DATA]
    /^HORN[a-zäöü]+\s*DURCHMESSER/,
    /^DIAMETRE\s*HORIZONTAL/, /DIAM[ÈE]TRE.*COR/
  ];
  var AL_PATTERNS = [
    /^AL\b/, /^AL\s*[\[\(]/,
    /^AXIAL\s*LENGTH/,
    // Pentacam-AXL native label : "AXL Axial Length [mm];22.924;"
    /^AXL\s*AXIAL\s*LENGTH/, /^AXL\b/,
    /^ACHSL[ÄA]NGE/,
    /^LONGUEUR\s*AXIALE/
  ];
  var LT_PATTERNS = [
    /^LT\b/, /^LT\s*[\[\(]/,
    /^LENS\s*THICKNESS/,
    /^LINSENDICKE/,
    /^EPAISSEUR\s*CRISTALLIN/
  ];
  // R187 — Pentacam header fields previously ignored.  These come from
  // the [GENERAL DATA] block written by Pentacam itself and describe
  // the topographer's own calculation of corneal astigmatism, Kmax and
  // asphericity.  We keep AIOLsci's elevation-recomputed simK as the
  // single source of truth for the optical pipeline, but we now expose
  // these "as-shipped" Pentacam values too so the surgeon can compare
  // them with the report they saw at consultation.
  // R245 (audit pack PENTACAM-LOC, 2026-06-08) — add FR/DE locale variants for
  // every Pentacam header field extracted by R187. European clinics often work
  // on French- or German-language Pentacam exports, in which case the original
  // EN-only patterns silently failed to match and we lost the manufacturer-
  // shipped FrontAstig / Kmax / Rh / Rv / Q values. The new variants mirror the
  // FR/DE labels already in use for ACD (VORDERKAMMER / CHAMBRE) and WTW
  // (HORN…DURCHMESSER / DIAMETRE) higher up. When the exact FR/DE wording was
  // not certain, a permissive fallback (e.g. /HORNHAUT.+VORDER.+RADIUS/) is
  // included so the field is still picked up.  TODO: confirm exact wording
  // against a FR and a DE Pentacam export when available.
  var FRONT_RH_PATTERNS    = [
    /^CORNEA\s*FRONT\s*RH$/, /^FRONT\s*RH$/,
    // FR : "Cornée face antérieure Rh" / "Rh face antérieure"
    /^CORN[ÉE]E?\s*(FACE\s*)?ANT[ÉE]RIEURE?\s*RH$/, /^RH\s*(FACE\s*)?ANT[ÉE]RIEURE?$/,
    // DE : "Hornhaut Vorderseite Rh" / "Rh Hornhaut Vorderseite"
    /^HORNHAUT\s*VORDERSEITE\s*RH$/, /^RH\s*HORNHAUT\s*VORDERSEITE$/,
    // Permissive fallback when wording differs slightly.
    /CORN[ÉE]E?.+ANT.+RH\b/, /HORNHAUT.+VORDER.+RH\b/
  ];
  var FRONT_RV_PATTERNS    = [
    /^CORNEA\s*FRONT\s*RV$/, /^FRONT\s*RV$/,
    /^CORN[ÉE]E?\s*(FACE\s*)?ANT[ÉE]RIEURE?\s*RV$/, /^RV\s*(FACE\s*)?ANT[ÉE]RIEURE?$/,
    /^HORNHAUT\s*VORDERSEITE\s*RV$/, /^RV\s*HORNHAUT\s*VORDERSEITE$/,
    /CORN[ÉE]E?.+ANT.+RV\b/, /HORNHAUT.+VORDER.+RV\b/
  ];
  var FRONT_AXIS_PATTERNS  = [
    /^CORNEA\s*FRONT\s*AXIS$/, /^FRONT\s*AXIS$/,
    // FR : "Cornée face antérieure axe" / "Axe cornée antérieure"
    /^CORN[ÉE]E?\s*(FACE\s*)?ANT[ÉE]RIEURE?\s*AXE$/, /^AXE\s*CORN[ÉE]E?\s*ANT[ÉE]RIEURE?$/,
    // DE : "Hornhaut Vorderseite Achse" / "Achse Hornhaut Vorderseite"
    /^HORNHAUT\s*VORDERSEITE\s*ACHSE$/, /^ACHSE\s*HORNHAUT\s*VORDERSEITE$/,
    /CORN[ÉE]E?.+ANT.+AXE\b/, /HORNHAUT.+VORDER.+ACHSE\b/
  ];
  var FRONT_ASTIG_PATTERNS = [
    /^CORNEA\s*FRONT\s*ASTIG$/, /^FRONT\s*ASTIG$/,
    // FR : "Cornée face antérieure astigmatisme" / "Astigmatisme cornée antérieure"
    /^CORN[ÉE]E?\s*(FACE\s*)?ANT[ÉE]RIEURE?\s*ASTIGMATISME$/,
    /^ASTIGMATISME\s*CORN[ÉE]E?\s*ANT[ÉE]RIEURE?$/,
    // DE : "Hornhaut Vorderseite Astigmatismus" / "Astigmatismus Hornhaut Vorderseite"
    /^HORNHAUT\s*VORDERSEITE\s*ASTIGMATISMUS$/, /^ASTIGMATISMUS\s*HORNHAUT\s*VORDERSEITE$/,
    /CORN[ÉE]E?.+ANT.+ASTIG/, /HORNHAUT.+VORDER.+ASTIG/
  ];
  var FRONT_Q_PATTERNS     = [
    /^CORNEA\s*FRONT\s*EXZ$/, /^FRONT\s*EXZ$/, /^Q\s*-?\s*VAL/,
    // FR/DE : "Q" alone is the same in all locales ; "Excentricité" (FR) and
    // "Exzentrizität" (DE) appear too.
    /^Q\b/,
    /^EXCENTRICIT[ÉE]\s*(FACE\s*)?ANT[ÉE]RIEURE?$/,
    /^EXZENTRIZIT[ÄA]T\s*VORDERSEITE$/,
    /CORN[ÉE]E?.+ANT.+EXC/, /HORNHAUT.+VORDER.+EXZ/
  ];
  var KMAX_PATTERNS        = [
    /^K\s*MAX\s*\(?FRONT/, /^KMAX\s*\(?FRONT/, /^K\s*MAX$/,
    // FR/DE : "K max" is most often the literal "K max" in all three
    // languages.  Accept the verbose forms too.
    /^K\s*MAX\s*\(?\s*FACE\s*ANT[ÉE]RIEURE?/,
    /^K\s*MAX\s*\(?\s*VORDERSEITE/,
    /^K\s*MAX\s*ANT[ÉE]RIEURE?$/, /^K\s*MAX\s*VORDERSEITE$/
  ];
  var KMAX_X_PATTERNS      = [
    /^K\s*MAX\s*X\s*\(?FRONT/, /^KMAX\s*X/,
    /^K\s*MAX\s*X\s*\(?\s*FACE\s*ANT[ÉE]RIEURE?/,
    /^K\s*MAX\s*X\s*\(?\s*VORDERSEITE/
  ];
  var KMAX_Y_PATTERNS      = [
    /^K\s*MAX\s*Y\s*\(?FRONT/, /^KMAX\s*Y/,
    /^K\s*MAX\s*Y\s*\(?\s*FACE\s*ANT[ÉE]RIEURE?/,
    /^K\s*MAX\s*Y\s*\(?\s*VORDERSEITE/
  ];
  function matchAny(label, patterns) {
    var u = clean(label);
    if (!u) return false;
    for (var i = 0; i < patterns.length; i++) if (patterns[i].test(u)) return true;
    return false;
  }
  // Find the first numeric cell AFTER the label cell. The value may be in the
  // adjacent cell, or 2-3 cells later (Pentacam sometimes pads with empty
  // cells for column alignment).
  function findValueAfter(cols, idx) {
    for (var j = idx + 1; j < Math.min(cols.length, idx + 6); j++) {
      var v = parseVal(cols[j]);
      if (v != null) return v;
    }
    return null;
  }
  // Round 34c — fast pre-filter to avoid running regex on every cell of
  // every line.  Pentacam matrix lines start with a numeric value (e.g.
  // "7.000;...") or with "FRONT/BACK/TANGENTIAL...".  Metadata lines start
  // with an alphabetic label.  We skip lines whose first non-empty cell
  // looks like a number — that drops ~95% of the cells before regex.
  var acd = null, wtw = null, al = null, lt = null;
  // R187 — Pentacam header corneal fields (informational, never overrides
  // AIOLsci's elevation-recomputed simK).
  var frontRh = null, frontRv = null, frontAxis = null, frontAstig = null, frontQ = null;
  var kmaxFront = null, kmaxX = null, kmaxY = null;
  // R188 — Cornea-Edge points (Pentacam-shipped, ~28 points each side, µm vs apex).
  // Used to corroborate the AIOLsci-recomputed limbus fit (findLimbusRingTilt).
  // Graceful fallback: other topographers (MS39, Anterion, Scansys) don't export
  // these so the arrays simply stay empty and the verdict falls back on the
  // recomputed limbus only.
  var edgeLeft  = [];  // [{x_mm, y_mm}, …] image-frame, X < 0 (image-left side)
  var edgeRight = [];  // [{x_mm, y_mm}, …] image-frame, X > 0 (image-right side)
  var edgeMode  = null;  // 'left' | 'right' | null  — active collection state
  var hits = [];
  for (var i = 0; i < maxScan; i++) {
    var line = lines[i];
    if (!line || line.length < 3) { if (edgeMode) edgeMode = null; continue; }
    // R188 — when we're inside a Cornea-Edge data section, collect the (x,y)
    // pairs in µm BEFORE the fast-rejection on leading digit/sign (those very
    // lines are the data lines we want to keep).
    if (edgeMode) {
      var ecols = line.indexOf(';') >= 0 ? line.split(';')
                : (line.indexOf('\t') >= 0 ? line.split('\t')
                : (line.indexOf(',') >= 0 ? line.split(',') : [line]));
      if (ecols.length >= 2) {
        var exRaw = String(ecols[0] || '').replace(',', '.').trim();
        var eyRaw = String(ecols[1] || '').replace(',', '.').trim();
        var ex = parseFloat(exRaw);
        var ey = parseFloat(eyRaw);
        if (Number.isFinite(ex) && Number.isFinite(ey) && exRaw !== '' && eyRaw !== '') {
          var pt = { x_mm: ex / 1000, y_mm: ey / 1000 };
          if (edgeMode === 'left')  edgeLeft.push(pt);
          else if (edgeMode === 'right') edgeRight.push(pt);
          continue;
        }
      }
      // Non-numeric or empty leading cells → section ended; fall through so
      // the line can still be parsed as a normal metadata row.
      edgeMode = null;
    }
    // Fast rejection : if the line starts with a digit, '-', or '.', it's
    // almost certainly a matrix row → skip.
    var firstCh = line.charCodeAt(0);
    if ((firstCh >= 48 && firstCh <= 57) || firstCh === 45 || firstCh === 46) continue;
    // Also fast-reject lines that are mostly empty (lots of consecutive ';')
    // — Pentacam pads matrix rows with empties.
    if (line.indexOf(';;;;;;;;;;') >= 0) continue;
    var cols = splitRow(line);
    // Only test col 0 as the label cell — Pentacam metadata is consistently
    // "Label;value;..." format.  This is 100× faster than testing every cell.
    var label = cols[0];
    if (!label) continue;
    if (acd === null && matchAny(label, ACD_PATTERNS)) {
      var v = findValueAfter(cols, 0);
      if (v != null) { acd = v; hits.push('ACD@line' + i + ':"' + clean(label) + '"=' + v); }
    }
    if (wtw === null && matchAny(label, WTW_PATTERNS)) {
      var v2 = findValueAfter(cols, 0);
      if (v2 != null) { wtw = v2; hits.push('WTW@line' + i + ':"' + clean(label) + '"=' + v2); }
    }
    if (al  === null && matchAny(label, AL_PATTERNS)) {
      var v3 = findValueAfter(cols, 0);
      if (v3 != null) { al  = v3; hits.push('AL@line'  + i + ':"' + clean(label) + '"=' + v3); }
    }
    if (lt  === null && matchAny(label, LT_PATTERNS)) {
      var v4 = findValueAfter(cols, 0);
      if (v4 != null) { lt  = v4; hits.push('LT@line'  + i + ':"' + clean(label) + '"=' + v4); }
    }
    // R187 — corneal header fields (single-shot, breaks once all picked up).
    if (frontRh    === null && matchAny(label, FRONT_RH_PATTERNS))    { var rh = findValueAfter(cols, 0); if (rh != null) { frontRh = rh; hits.push('Rh@line' + i + '=' + rh); } }
    if (frontRv    === null && matchAny(label, FRONT_RV_PATTERNS))    { var rv = findValueAfter(cols, 0); if (rv != null) { frontRv = rv; hits.push('Rv@line' + i + '=' + rv); } }
    if (frontAxis  === null && matchAny(label, FRONT_AXIS_PATTERNS))  { var ax = findValueAfter(cols, 0); if (ax != null) { frontAxis = ax; hits.push('FrontAxis@line' + i + '=' + ax); } }
    if (frontAstig === null && matchAny(label, FRONT_ASTIG_PATTERNS)) { var as = findValueAfter(cols, 0); if (as != null) { frontAstig = as; hits.push('FrontAstig@line' + i + '=' + as); } }
    if (frontQ     === null && matchAny(label, FRONT_Q_PATTERNS))     { var qv = findValueAfter(cols, 0); if (qv != null) { frontQ = qv; hits.push('FrontQ@line' + i + '=' + qv); } }
    if (kmaxFront  === null && matchAny(label, KMAX_PATTERNS))        { var km = findValueAfter(cols, 0); if (km != null) { kmaxFront = km; hits.push('Kmax@line' + i + '=' + km); } }
    if (kmaxX      === null && matchAny(label, KMAX_X_PATTERNS))      { var kx = findValueAfter(cols, 0); if (kx != null) { kmaxX = kx; hits.push('KmaxX@line' + i + '=' + kx); } }
    if (kmaxY      === null && matchAny(label, KMAX_Y_PATTERNS))      { var ky = findValueAfter(cols, 0); if (ky != null) { kmaxY = ky; hits.push('KmaxY@line' + i + '=' + ky); } }
    // R188 — detect Cornea-Edge section header lines. The Pentacam exports
    // two adjacent sections, one for each lateral side of the cornea:
    //   "Left Cornea-Edge X (related to Apex, [µm]);Left Cornea-Edge Y (...);"
    //   "Right Cornea-Edge X (related to Apex, [µm]);Right Cornea-Edge Y (...);"
    // followed by ~28 numeric (x,y) pairs in µm, then a tail of blank rows.
    // We arm `edgeMode` here ; the actual collection happens at the top of the
    // next iteration (see R188 block above).
    var labelStr = String(label || '');
    if (/CORNEA[ \-]?EDGE\s*X/i.test(labelStr)) {
      var labTrim = labelStr.replace(/^\s+/, '').toUpperCase();
      if (labTrim.indexOf('LEFT')  === 0) { edgeMode = 'left';  hits.push('EdgeLeft@line'  + i); }
      else if (labTrim.indexOf('RIGHT') === 0) { edgeMode = 'right'; hits.push('EdgeRight@line' + i); }
      else edgeMode = null;
    }
  }
  // Physiological sanity bounds — refuse implausible values that are almost
  // certainly a parser misfire (e.g. CCT µm parsed as AL mm).
  if (acd !== null && (acd < 1.5 || acd > 6.0)) acd = null;
  if (wtw !== null && (wtw < 9.0 || wtw > 14.5)) wtw = null;
  if (al  !== null && (al  < 18  || al  > 35  )) al  = null;
  if (lt  !== null && (lt  < 2.5 || lt  > 7.0 )) lt  = null;
  // R187 — sanity bounds for corneal header fields.
  if (frontRh    !== null && (frontRh < 5.5 || frontRh > 10)) frontRh = null;
  if (frontRv    !== null && (frontRv < 5.5 || frontRv > 10)) frontRv = null;
  if (frontAxis  !== null && (frontAxis < 0 || frontAxis > 180)) frontAxis = null;
  if (frontAstig !== null && (frontAstig < 0 || frontAstig > 15)) frontAstig = null;
  if (frontQ     !== null && (frontQ < -2 || frontQ > 1.5)) frontQ = null;
  if (kmaxFront  !== null && (kmaxFront < 30 || kmaxFront > 90)) kmaxFront = null;
  if (kmaxX      !== null && (kmaxX < -6 || kmaxX > 6)) kmaxX = null;
  if (kmaxY      !== null && (kmaxY < -6 || kmaxY > 6)) kmaxY = null;
  // R188 — algebraic circle fit (Kåsa, mean-centred for numerical stability)
  // on the combined Left+Right Cornea-Edge points. The returned (cx, cy, R)
  // describe the limbus in image-frame mm relative to the corneal apex.
  // Used as a cross-check against AIOLsci's recomputed limbus (findLimbusRingTilt).
  function _fitCircleKasaLocal(pts) {
    // Cornea-Edge is treated as a trusted anatomical limbus source only when
    // enough points are present to constrain a robust, exported edge fit.
    // The documentation and UI contract require N >= 12; six points can fit a
    // plausible algebraic circle but are too sparse for clinical arbitration.
    if (!pts || pts.length < 12) return null;
    var n = pts.length, i;
    var mx = 0, my = 0;
    for (i = 0; i < n; i++) { mx += pts[i].x_mm; my += pts[i].y_mm; }
    mx /= n; my /= n;
    var Suu=0, Svv=0, Suv=0, Suuu=0, Svvv=0, Suuv=0, Suvv=0;
    for (i = 0; i < n; i++) {
      var u = pts[i].x_mm - mx, v = pts[i].y_mm - my;
      Suu  += u*u;      Svv  += v*v;      Suv += u*v;
      Suuu += u*u*u;    Svvv += v*v*v;
      Suuv += u*u*v;    Suvv += u*v*v;
    }
    var rhs1 = (Suuu + Suvv) / 2;
    var rhs2 = (Svvv + Suuv) / 2;
    var det = Suu*Svv - Suv*Suv;
    if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
    var uc = (Svv*rhs1 - Suv*rhs2) / det;
    var vc = (Suu*rhs2 - Suv*rhs1) / det;
    var cx = uc + mx, cy = vc + my;
    var R = Math.sqrt(uc*uc + vc*vc + (Suu + Svv)/n);
    var sumRes2 = 0, maxRes = 0;
    for (i = 0; i < n; i++) {
      var dx = pts[i].x_mm - cx, dy = pts[i].y_mm - cy;
      var r  = Math.sqrt(dx*dx + dy*dy);
      var resI = r - R;
      sumRes2 += resI*resI;
      var ar = Math.abs(resI);
      if (ar > maxRes) maxRes = ar;
    }
    return {
      cx_mm:           cx,
      cy_mm:           cy,
      R_mean_mm:       R,
      nPoints:         n,
      residualRMS_mm:  Math.sqrt(sumRes2 / n),
      residualMax_mm:  maxRes
    };
  }
  var allEdgePoints = edgeLeft.concat(edgeRight);
  var limbusFitPentacam = _fitCircleKasaLocal(allEdgePoints);
  // Sanity: a plausible limbus radius is 5.0 – 7.5 mm. Outside that window we
  // assume the parser misfired (e.g. a weird scan or a non-Pentacam file with
  // a coincidentally-named section) and drop the fit.
  if (limbusFitPentacam && (limbusFitPentacam.R_mean_mm < 4.5 || limbusFitPentacam.R_mean_mm > 8.5)) {
    limbusFitPentacam = null;
  }
  // R385 (audit Shimon OD 2022-10-25) — sanity check on the CENTRE too.
  // Some Pentacam exports leave "Cornea Center Pos X/Y (related to apex, [mm])"
  // EMPTY.  When that happens, the Left/Right Cornea-Edge µm values that were
  // stored in the image-sensor frame (not apex-relative, despite the section
  // label claiming so) are read verbatim by the parser and yield an absurd
  // limbus centre at 200+ mm off the apex.  The (cx, cy) sanity band chosen
  // here is 8 mm — comfortably larger than any anatomically plausible
  // decentration between corneal apex and limbus centre (typically < 1 mm),
  // yet small enough to catch the 200-mm-scale corruption unambiguously.
  // We also log the rejected fit at INFO so the operator sees why the parser
  // fell back to the interpalpebral Kasa fit downstream.
  if (limbusFitPentacam
      && (Math.abs(limbusFitPentacam.cx_mm) > 8 || Math.abs(limbusFitPentacam.cy_mm) > 8)) {
    if (typeof console !== 'undefined' && console.info) {
      console.info('[pentacamParser R385] Pentacam Cornea-Edge fit rejected — centre '
        + '(' + limbusFitPentacam.cx_mm.toFixed(1) + ', '
        + limbusFitPentacam.cy_mm.toFixed(1) + ') mm is > 8 mm from apex '
        + '(likely "Cornea Center Pos X/Y (related to apex, [mm])" empty '
        + 'in the CSV header — µm coords are in image-sensor frame, '
        + 'not apex-relative). Falling back to interpalpebral Kasa fit.');
    }
    hits.push('LimbusFitPentacam: REJECTED_R385 cx=' + limbusFitPentacam.cx_mm.toFixed(3)
            + ' cy=' + limbusFitPentacam.cy_mm.toFixed(3));
    limbusFitPentacam = null;
  }
  if (limbusFitPentacam) {
    hits.push('LimbusFitPentacam: cx=' + limbusFitPentacam.cx_mm.toFixed(3)
            + ' cy=' + limbusFitPentacam.cy_mm.toFixed(3)
            + ' R=' + limbusFitPentacam.R_mean_mm.toFixed(3)
            + ' N=' + limbusFitPentacam.nPoints);
  }
  return {
    ACD_mm: acd, WTW_mm: wtw, AL_mm: al, LT_mm: lt,
    // R187 — Pentacam header fields exposed as informational provenance.
    pentacamHeader: {
      cornFront_Rh_mm:    frontRh,
      cornFront_Rv_mm:    frontRv,
      cornFront_axis_deg: frontAxis,
      cornFront_astig_D:  frontAstig,
      cornFront_Q:        frontQ,
      Kmax_front_D:       kmaxFront,
      Kmax_X_mm:          kmaxX,
      Kmax_Y_mm:          kmaxY,
      // R188 — Cornea-Edge points + algebraic circle fit (limbus cross-check).
      // Absent on topographers that don't ship these (MS39, Anterion, Scansys).
      corneaEdge_left_mm:   edgeLeft.length  ? edgeLeft.slice()  : null,
      corneaEdge_right_mm:  edgeRight.length ? edgeRight.slice() : null,
      limbusFitPentacam:    limbusFitPentacam
    },
    _hits: hits
  };
}

function parsePentacamCSV(text, filenameHint) {
  // Round 36 — timing instrumentation, helps identify which step freezes
  // the UI on KC or partial-NaN topographies.
  var _tParseStart = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  function _tnow() { return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(); }
  function _logStep(label, t0) {
    var dt = _tnow() - t0;
    if (dt > 50 && typeof console !== 'undefined' && console.info) {
      console.info('[pentacamParser] ' + label + ' : ' + dt.toFixed(0) + ' ms'
                 + (dt > 1000 ? ' ⚠ SLOW' : ''));
    }
  }
  const lines = text.split(/\r?\n/);
  const markers = {};
  const markerIndices = []; // ordered list of all marker line indices for section boundary detection
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].split(';')[0] || '';
    const m = normalizePentacamMarker(raw);
    if (m === 'FRONT [MM]' || m === 'FRONT') { markers.front_mm = i; markerIndices.push(i); }
    else if (m === 'BACK [MM]' || m === 'BACK') { markers.back_mm = i; markerIndices.push(i); }
    else if (m.startsWith('BACK RELATED TO FRONT') || m === 'BACK REL. FRONT [MM]') { markers.back_rel_front_mm = i; markerIndices.push(i); }
  }
  if (markers.front_mm === undefined || markers.back_rel_front_mm === undefined)
    throw new Error("Pentacam CSV: sections FRONT / BACK related to FRONT not found.");
  markerIndices.sort((a, b) => a - b);

  // Determine section end: next marker or EOF, with fallback max 142
  function sectionEnd(startIdx) {
    for (const mi of markerIndices) { if (mi > startIdx) return mi; }
    return Math.min(startIdx + 142, lines.length);
  }

  function parseSection(startIdx) {
    const endIdx = sectionEnd(startIdx);
    const rows = [];
    for (let i = startIdx; i < endIdx; i++) {
      const row = lines[i].split(';');
      if (row.length <= 1 && !row[0].trim()) break; // empty line = section end
      rows.push(row);
    }
    if (rows.length < 2) throw new Error('Pentacam CSV: section at line ' + startIdx + ' has no data rows.');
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
    return attachUniformGridMeta({ x: xArr, y: yArr, z: data, nx, ny, units: 'mm', z_units: 'mm' });
  }

  var _t0 = _tnow();
  const front = parseSection(markers.front_mm);
  const backRelFront = parseSection(markers.back_rel_front_mm);
  let back = null;
  if (markers.back_mm !== undefined) back = parseSection(markers.back_mm);
  _logStep('parseSection × 2-3', _t0);

  // B9 (audit 2026-05-06) — best-effort apex→pupil offset extraction.
  // Returns null when the export doesn't carry the field, in which case
  // the UI keeps the manual cfgApexPupilOffsetX/Y inputs unchanged.
  const pupilOffset = _extractPupilOffset(lines);
  // Round 33 — biometric values (ACD, WTW, AL, LT) for the ELP predictor.
  const biometry = _extractBiometry(lines);
  // Round 41 — eye laterality (OD/OS) auto-detection so the apex→pupil
  // offset autofill in internalTools.js can run without manual eye-side
  // selection. Falls back to filename hint if the inside label is absent.
  const eyeSide = _extractEyeSide(lines, filenameHint);

  // F-P2.1 (Opus follow-up S2.2, 2026-05-06) — stamp `source='pentacam'`
  // on each surface so optics.js can distinguish a real Pentacam
  // topography from a synthetic biconic cornea (where (0, 0) apex
  // offset is intentional and should not trigger the chord-µ warning).
  if (front)        front.source        = 'pentacam';
  if (backRelFront) backRelFront.source = 'pentacam';
  if (back)         back.source         = 'pentacam';

  // GPT-P0.2 (round-3) + GPT2-P1.2 (round-4 GPT-5.5 audit, 2026-05-07) —
  // validate elevation coverage. Throws ELEVATION_PARTIAL_NAN if the
  // anterior surface has > 5 % NaN cells, before the cornea is fed
  // into the simulation.
  //
  // Round 4 made the validator dependency FAIL-CLOSED. Previously the
  // call was guarded by `typeof === 'function'` so a wrong load order
  // would silently accept a corrupted topography map. Now we throw
  // ELEVATION_VALIDATOR_UNAVAILABLE, which the caller must catch (and
  // notifyError) — the surgeon will see an actionable error instead
  // of a fake numeric score on a corrupted file.
  if (typeof validateElevationSurfaceGrid !== 'function') {
    var errVU = new Error('Pentacam : elevation validator unavailable. '
      + 'opticsPipeline.js must be loaded before pentacamParser.js. '
      + 'Refusing clinical topography import to avoid silent corruption.');
    errVU.code = 'ELEVATION_VALIDATOR_UNAVAILABLE';
    throw errVU;
  }
  var _tV = _tnow();
  if (front)        validateElevationSurfaceGrid(front,        'Pentacam anterior elevation');
  if (back)         validateElevationSurfaceGrid(back,         'Pentacam posterior elevation');
  _logStep('validateElevationSurfaceGrid', _tV);
  // backRelFront is NOT validated separately — it's a derived surface
  // that inherits NaN from front + back.

  // 2026-05-13 — Compute SimK-equivalent K1/K2 and steep/flat axes
  // directly from the anterior elevation grid (axial-K on a 1.5 mm
  // ring, OSA convention). Pentacam grid-only exports (.CSV CUR/ELE)
  // do NOT ship the SimK header fields, so downstream code that
  // expects K1_D / K2_D / simK_steep_axis would otherwise get
  // undefined and fall back to a less accurate OPD-defocus synthesis.
  // The same anterior elevation that drives the OPD is now also the
  // source of keratometry — single source of truth.
  var simK = null;
  if (front && typeof simKFromElevation === 'object'
      && simKFromElevation && typeof simKFromElevation.compute === 'function') {
    var _tSK = _tnow();
    try {
      simK = simKFromElevation.compute(front, { ringRadius_mm: 1.5 });
    } catch (eSimK) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[pentacamParser] simKFromElevation failed:', eSimK && eSimK.message);
      }
    }
    _logStep('simKFromElevation.compute', _tSK);
  }

  var out = { front: front, backRelFront: backRelFront, back: back,
              pupilOffset: pupilOffset, eyeSide: eyeSide, source: 'pentacam' };
  // Round 33 — biometric fields (auto-fill the Toric Optimizer biometry panel
  // when these values are present in the Pentacam export header).  Each may
  // be null if the corresponding label was not found or was implausible.
  if (biometry.ACD_mm != null) {
    out.ACD_mm = biometry.ACD_mm;
    // Pentacam "Chamber Height" is an internal ACD (endothelium → anterior
    // crystalline lens).  Publish the semantic with the number so optical ELP
    // and iris-plane consumers can convert it explicitly instead of guessing.
    out.ACDSemantic = 'endothelium_to_anterior_lens';
  }
  if (biometry.WTW_mm != null) out.WTW_mm = biometry.WTW_mm;
  if (biometry.AL_mm  != null) out.AL_mm  = biometry.AL_mm;
  if (biometry.LT_mm  != null) out.LT_mm  = biometry.LT_mm;
  // R187 — propagate Pentacam header corneal fields (simK / Kmax / Rh /
  // Rv / Q) so downstream UI can show « as-shipped by Pentacam » next to
  // AIOLsci's elevation-recomputed values.  These NEVER feed the optical
  // pipeline ; they are informational provenance only.
  if (biometry.pentacamHeader) {
    out._pentacamHeader = biometry.pentacamHeader;
  }
  // Round 33b — visible diagnostic so the user can see what was extracted.
  if (typeof console !== 'undefined' && console.info) {
    var bioParts = [];
    if (biometry.ACD_mm != null) bioParts.push('ACD=' + biometry.ACD_mm.toFixed(2) + ' mm');
    if (biometry.WTW_mm != null) bioParts.push('WTW=' + biometry.WTW_mm.toFixed(2) + ' mm');
    if (biometry.AL_mm  != null) bioParts.push('AL='  + biometry.AL_mm.toFixed(2)  + ' mm');
    if (biometry.LT_mm  != null) bioParts.push('LT='  + biometry.LT_mm.toFixed(2)  + ' mm');
    if (bioParts.length) {
      console.info('[pentacamParser] biometry extracted from CSV header : ' + bioParts.join(', '));
    } else {
      console.info('[pentacamParser] no biometry fields (ACD/WTW/AL/LT) found in CSV header.');
    }
    // R187 — also log Pentacam header corneal values when present.
    var ph = biometry.pentacamHeader || {};
    var phParts = [];
    if (ph.cornFront_astig_D != null) phParts.push('FrontAstig=' + ph.cornFront_astig_D.toFixed(2) + ' D @ ' + (ph.cornFront_axis_deg != null ? ph.cornFront_axis_deg.toFixed(0) + '°' : '?'));
    if (ph.Kmax_front_D != null) phParts.push('Kmax=' + ph.Kmax_front_D.toFixed(2) + ' D'
        + (ph.Kmax_X_mm != null && ph.Kmax_Y_mm != null ? ' @ (' + ph.Kmax_X_mm.toFixed(2) + ',' + ph.Kmax_Y_mm.toFixed(2) + ')' : ''));
    if (ph.cornFront_Q != null) phParts.push('Q=' + ph.cornFront_Q.toFixed(2));
    if (phParts.length) {
      console.info('[pentacamParser R187] Pentacam header corneal values : ' + phParts.join(' · '));
    }
  }
  if (simK && simK.ok) {
    out.K1_D            = simK.K1_D;
    out.K2_D            = simK.K2_D;
    out.K_flat_D        = simK.K_flat_D;
    out.K_steep_D       = simK.K_steep_D;
    out.simK_flat_D     = simK.simK_flat_D;
    out.simK_steep_D    = simK.simK_steep_D;
    out.simKKf          = simK.simKKf;
    out.simKKs          = simK.simKKs;
    out.K_mean_D        = simK.K_mean_D;
    out.corneal_cyl_D   = simK.cyl_D;
    out.axis_deg        = simK.axis_deg;        // steep / IOL-mark axis
    out.simK_steep_axis = simK.simK_steep_axis;
    out.simKAxs         = simK.simKAxs;
    out.K1_axis_deg     = simK.K1_axis_deg;
    out.K2_axis_deg     = simK.K2_axis_deg;
    out.K_source        = simK.K_source;
    out._simK_diagnostics = {
      method:        simK.method,
      ringRadius_mm: simK.ringRadius_mm,
      nValid:        simK.nValid,
      nFit:          simK.nFit,
      apexSagSign:   simK.apexSagSign,
      bfsRadius_mm:  simK.bfsRadius_mm
    };
  } else if (simK && !simK.ok) {
    out._simK_diagnostics = { ok: false, reason: simK.reason };
  }

  // 2026-05-13 (Round 13) — Corneal Astigmatism Lab : multi-method
  // comparison (biconic, Fourier, Zernike, thick-lens). Runs alongside
  // simKFromElevation (which stays as the single primary K source for
  // backward compatibility). The Lab adds out.cornealAstigmatismAnalysis
  // + out.comparisonRows so the surgeon UI can show a multi-method
  // concordance panel.
  //
  // Round 37 — performance instrumentation + fast default for KC corneas.
  // The biconic LM fits in the Lab can take 5-30 s on keratoconic topographies
  // with many NaN cells.  By default we run a fast Lab pass that skips biconic
  // LM fits but keeps quadratic/Fourier/Zernike diagnostics. Full biconic mode
  // remains available via :
  //   localStorage.setItem('astiglab_lab_mode', 'full')
  // Full skip remains available via :
  //   localStorage.setItem('astiglab_skip_lab', '1')
  // The standard SimK-from-elevation path (above) always runs and is enough
  // for the toric optimizer.  The Lab only adds the multi-method comparison
  // panel + pentacamLike_K* fields, which are not strictly needed.
  var lab = null;
  var _skipLab = false;
  var _labMode = 'fast';
  try {
    if (typeof localStorage !== 'undefined') {
      _skipLab = (localStorage.getItem('astiglab_skip_lab') === '1');
      _labMode = String(localStorage.getItem('astiglab_lab_mode') || 'fast').toLowerCase();
      if (_labMode === 'off' || _labMode === 'skip') _skipLab = true;
      if (_labMode !== 'full') _labMode = 'fast';
    }
  } catch (_) {}
  if (_skipLab) {
    if (typeof console !== 'undefined' && console.info) {
      console.info('[pentacamParser] CornealAstigmatismLab.analyze SKIPPED (localStorage astiglab_skip_lab=1).');
    }
  } else if (front && typeof CornealAstigmatismLab === 'object'
      && CornealAstigmatismLab && typeof CornealAstigmatismLab.analyze === 'function') {
    var _tLabStart = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    try {
      function _adaptSurface(s, name) {
        if (!s) return null;
        return {
          x: s.x, y: s.y, z: s.z, nx: s.nx, ny: s.ny,
          units: 'mm', name: name
        };
      }
      lab = CornealAstigmatismLab.analyze({
        front:        _adaptSurface(front,        'front'),
        back:         _adaptSurface(back,         'back'),
        backRelFront: _adaptSurface(backRelFront, 'backRelFront'),
        opts: { biconicZoneRadius_mm: 1.5, quadraticZoneRadius_mm: 1.5,
                zernikeDiameter_mm: 6.0,
                fourierRings_mm: [1.0, 1.5, 2.0, 3.0],
                analysisMode: _labMode,
                skipBiconic: _labMode !== 'full',
                lmMaxIterations: _labMode === 'full' ? 60 : 0 }
      });
      var _dtLab = ((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()) - _tLabStart;
      if (typeof console !== 'undefined' && console.info) {
        console.info('[pentacamParser] CornealAstigmatismLab.analyze (' + _labMode + ') done in ' + _dtLab.toFixed(0) + ' ms.'
          + (_dtLab > 2000 ? ' (slow — set localStorage.astiglab_lab_mode=fast or astiglab_skip_lab=1 to skip biconic LM fits)' : ''));
      }
    } catch (eLab) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[pentacamParser] CornealAstigmatismLab.analyze failed:', eLab && eLab.message);
      }
    }
  }
  if (lab && lab.ok) {
    out.cornealAstigmatismAnalysis = lab;
    out.cornealAstigmatismComparisonRows = lab.comparisonRows;
    // Expose Pentacam-like anterior biconic K's so the UI cartouche has
    // the apex-centered values (closer to CUR header) on top of the
    // simKFromElevation annulus values (already in out.K1_D / K2_D).
    var bx = lab.anterior && lab.anterior.methods && lab.anterior.methods.biconic;
    if (bx && bx.ok) {
      out.pentacamLike_K1_D       = bx.K1_D;
      out.pentacamLike_K2_D       = bx.K2_D;
      out.pentacamLike_K1_axis_deg = bx.K1_axis_deg;
      out.pentacamLike_K2_axis_deg = bx.K2_axis_deg;
      out.pentacamLike_Rh_mm       = bx.Rflat_mm || bx.Rflat;
      out.pentacamLike_Rv_mm       = bx.Rsteep_mm || bx.Rsteep;
    }
  }
  // ============================================================
  //  Round 44 (2026-05-23) — Pupillary axis & angle kappa from Pentacam
  // ============================================================
  // The IOL sits in the capsular bag aligned with the OPTICAL AXIS, but
  // Pentacam acquisition is anchored on the VISUAL AXIS (vertex (0,0)
  // in the elevation grid). The angle κ between optical and visual axes
  // causes an apparent IOL decentration ≈ ELP·sin(κ) and tilt ≈ κ
  // relative to the VA. We compute κ here so the "Physiological IOL
  // orientation → Patient-specific (Pentacam)" mode can use real data
  // instead of population defaults (5°, 0.25 mm).
  //
  // κ depends on : front (ELE grid), pupilOffset (chord-α), K_mean (R),
  // ACD (pupil depth), eyeSide (OD/OS sign convention).
  //
  // NB : we do NOT compute ELP here (it depends on the IOL A-constant
  // chosen by the user at simulation time). The downstream consumer
  // (support/iolPose.js mode='pentacam') will call gatinelELP.predict
  // with the runtime biometry + A_const, then compose decentration =
  // ELP·sin(κ) using out.pupillaryAxis.
  if (front && pupilOffset && Number.isFinite(biometry.ACD_mm)
      && typeof pupillaryAxis === 'object' && pupillaryAxis
      && typeof pupillaryAxis.computeFullGeometryFromBiometry === 'function') {
    var K_mean_for_kappa = (simK && simK.ok && Number.isFinite(simK.K_mean_D))
      ? simK.K_mean_D
      : null;
    if (K_mean_for_kappa != null) {
      var _tKappa = _tnow();
      try {
        // Round 44b — full geometry : κ_pupillary + limbus center + limbus
        // ring tilt. The IOL pose uses the limbus center for position
        // (capsular bag is centered on limbus, not on pupillary axis) and
        // κ_pupillary for tilt magnitude. α_ring is a cross-check against κ.
        var geom = pupillaryAxis.computeFullGeometryFromBiometry({
          front:       front,
          pupilOffset: pupilOffset,
          K_mean_D:    K_mean_for_kappa,
          ACD_mm:      biometry.ACD_mm,
          eyeSide:     eyeSide,
          nKerato:     1.3375
        });
        if (geom && geom.kappa && geom.kappa.ok) {
          out.pupillaryAxis = geom.kappa;
          if (geom.limbus) out.limbusGeometry = geom.limbus;
          if (typeof console !== 'undefined' && console.info) {
            var msg = '[pentacamParser R44b] full geometry computed :'
              + ' κ=' + geom.kappa.kappa_deg.toFixed(2) + '°'
              + ' @ ' + geom.kappa.kappa_axis_deg.toFixed(1) + '°'
              + ', method=' + geom.kappa.method
              + ', eyeSide=' + (eyeSide || 'unknown');
            if (geom.limbus) {
              msg += '\n  limbus center @ (' + geom.limbus.center_mm.x.toFixed(3)
                  + ', ' + geom.limbus.center_mm.y.toFixed(3) + ') mm eye-frame,'
                  + ' chord=' + geom.limbus.offset_chord_mm.toFixed(3) + ' mm'
                  + (geom.limbus.center_mm.signFlippedForOD ? ' [OD X-flipped]' : '');
              if (geom.limbus.ring_tilt && geom.limbus.ring_tilt.ok) {
                msg += '\n  limbus ring tilt α=' + geom.limbus.ring_tilt.alpha_deg.toFixed(2) + '°'
                    + ' @ ' + geom.limbus.ring_tilt.alpha_axis_deg.toFixed(1) + '° eye-frame'
                    + ' (cross-check vs κ : |α-κ|=' + Math.abs(geom.limbus.ring_tilt.alpha_deg - geom.kappa.kappa_deg).toFixed(2) + '°)';
              }
            }
            console.info(msg);
          }
        } else {
          // R75-AIstiglab — Robustness against multi-eye demo flow that loads
          // a primary (with ACD) followed by a secondary (no ACD). Without
          // this fallback, the secondary parse clobbers the primary's
          // pupillaryAxis on the shared store. We preserve the previous
          // parse's geometry if eyeSide matches.
          var _preservedFromPrev = false;
          try {
            var _prevStores = [
              (typeof window !== 'undefined' && window.appState && window.appState.pentacam) ? window.appState.pentacam : null,
              (typeof window !== 'undefined' && window.pentacamStore) ? window.pentacamStore : null
            ];
            for (var _ip = 0; _ip < _prevStores.length; _ip++) {
              var _ps = _prevStores[_ip];
              if (_ps && _ps.elevation && _ps.elevation.pupillaryAxis && _ps.elevation.pupillaryAxis.ok
                  && (!eyeSide || !_ps.elevation.eyeSide || _ps.elevation.eyeSide === eyeSide)) {
                out.pupillaryAxis = _ps.elevation.pupillaryAxis;
                if (_ps.elevation.limbusGeometry) out.limbusGeometry = _ps.elevation.limbusGeometry;
                _preservedFromPrev = true;
                if (typeof console !== 'undefined' && console.info) {
                  console.info('[pentacamParser R75-AIstiglab] geometry skipped in this CSV (no ACD) but preserved from previous parse on '
                             + (eyeSide || 'unknown eye') + ' : κ=' + out.pupillaryAxis.kappa_deg.toFixed(2) + '°');
                }
                break;
              }
            }
          } catch (_eP) {}
          if (!_preservedFromPrev) {
            out._pupillaryAxis_diagnostics = { ok: false, reason: (geom && geom.kappa && geom.kappa.reason) || 'unknown' };
            if (typeof console !== 'undefined' && console.warn) {
              console.warn('[pentacamParser R44b] pupillaryAxis not computed : ' + ((geom && geom.kappa && geom.kappa.reason) || 'unknown reason'));
            }
          }
        }
      } catch (eKa) {
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[pentacamParser R44b] geometry exception:', eKa && eKa.message);
        }
      }
      _logStep('pupillaryAxis.computeFullGeometryFromBiometry', _tKappa);
    } else {
      if (typeof console !== 'undefined' && console.info) {
        console.info('[pentacamParser R44b] geometry skipped : K_mean unavailable.');
      }
    }
  } else {
    // R75-AIstiglab-bis — Even when ACD/pupilOffset is missing entirely
    // (outer-else branch), preserve pupillaryAxis + limbusGeometry from a
    // previous parse on the same eye. This is the dominant failure mode
    // for the multi-CSV demo workflow where the first file carries ACD
    // and the second is a stripped re-export without biometry.
    var _reasons2 = [];
    if (!front) _reasons2.push('no front grid');
    if (!pupilOffset) _reasons2.push('no pupil offset');
    if (!Number.isFinite(biometry.ACD_mm)) _reasons2.push('no ACD');
    if (typeof pupillaryAxis !== 'object' || !pupillaryAxis) _reasons2.push('pupillaryAxis module not loaded');
    var _preservedFromPrev2 = false;
    try {
      var _prevStores2 = [
        (typeof window !== 'undefined' && window.appState && window.appState.pentacam) ? window.appState.pentacam : null,
        (typeof window !== 'undefined' && window.pentacamStore) ? window.pentacamStore : null
      ];
      for (var _ip2 = 0; _ip2 < _prevStores2.length; _ip2++) {
        var _ps2 = _prevStores2[_ip2];
        if (_ps2 && _ps2.elevation && _ps2.elevation.pupillaryAxis && _ps2.elevation.pupillaryAxis.ok
            && (!eyeSide || !_ps2.elevation.eyeSide || _ps2.elevation.eyeSide === eyeSide)) {
          out.pupillaryAxis = _ps2.elevation.pupillaryAxis;
          if (_ps2.elevation.limbusGeometry) out.limbusGeometry = _ps2.elevation.limbusGeometry;
          _preservedFromPrev2 = true;
          if (typeof console !== 'undefined' && console.info) {
            console.info('[pentacamParser R75-AIstiglab-bis] outer-else (' + _reasons2.join(', ')
                       + ') but pupillaryAxis preserved from previous parse on '
                       + (eyeSide || 'unknown eye') + ' : κ='
                       + out.pupillaryAxis.kappa_deg.toFixed(2) + '°');
          }
          break;
        }
      }
    } catch (_eP2) {}
    if (!_preservedFromPrev2 && typeof console !== 'undefined' && console.info) {
      console.info('[pentacamParser R44b] geometry skipped : ' + _reasons2.join(', ') + '.');
    }
  }

  // R190 — Interpalpebral Kasa fallback fit on the elevation envelope.
  // Always computed when a front grid is available, regardless of whether
  // Pentacam shipped Cornea-Edge points. Two uses :
  //
  //   (a) If Pentacam Cornea-Edge points are MISSING (e.g. other topographer
  //       or stripped Pentacam export), R190 is the PREFERRED fallback
  //       because it filters out lid-truncated points and extrapolates the
  //       superior/inferior arcs from the visible interpalpebral band.
  //   (b) If Pentacam Cornea-Edge points ARE present, R190 is still useful
  //       as a third cross-check : we expose it in the diagnostics.
  //
  // PLAUSIBILITY MARKER:
  //   On Pentacam the elevation envelope only reaches Ø ≈ 10 mm (Scheimpflug
  //   reconstruction limit) so R190 finds R ≈ 5 mm = data envelope, NOT the
  //   true limbus at Ø ≈ 12 mm. We flag this via `category` field :
  //     'limbus'        if R_mm ∈ [5.5, 7.5] — likely the true anatomical limbus
  //     'data_envelope' if R_mm ∈ [4.0, 5.5] — likely the Scheimpflug acquisition border
  //     'implausible'   otherwise
  //   Other topographers (MS39, Anterion, Scansys) often reconstruct out to
  //   the limbus itself and will land in the 'limbus' band.
  try {
    if (front && typeof pupillaryAxis === 'object' && pupillaryAxis
        && typeof pupillaryAxis.findLimbusCircleInterpalpebral === 'function') {
      var _r190 = pupillaryAxis.findLimbusCircleInterpalpebral(front, { halfAngleDeg: 45, minBoundaryPts: 16 });
      if (_r190 && _r190.ok) {
        // R245 (audit pack LIMBUS-WTW, 2026-06-08) — when a Pentacam WTW
        // measurement is available, validate the recomputed limbus radius
        // against |2R − WTW| < 1.5 mm BEFORE falling back to the fixed
        // [5.5, 7.5] mm range. This avoids two systematic miscategorisations
        // visible on the audit cohort :
        //   • patient with WTW ≈ 11.0 mm  →  R ≈ 5.5 mm is anatomically
        //     correct, but was tagged 'data_envelope' (just at the edge).
        //   • patient with WTW ≈ 13.0 mm  →  R ≈ 6.5 mm is correct, but a
        //     12-mm-WTW reference would have called R = 6.0 mm 'correct'.
        // The WTW-aware check uses the per-eye anatomy ; the fixed range is
        // kept as a fallback only when WTW is missing (other topographers).
        var _r245WTW = null;
        try {
          var _r245WTWcand = (typeof biometry === 'object' && biometry) ? biometry.WTW_mm : null;
          if (typeof _r245WTWcand === 'number' && Number.isFinite(_r245WTWcand)) _r245WTW = _r245WTWcand;
        } catch (_eR245W) {}
        var _r190Category;
        if (_r245WTW !== null) {
          var _r245DeltaWTW = Math.abs(2 * _r190.R_mm - _r245WTW);
          if (_r245DeltaWTW < 1.5)                          _r190Category = 'limbus';
          else if (_r190.R_mm >= 4.0 && _r190.R_mm < 5.5)   _r190Category = 'data_envelope';
          else                                              _r190Category = 'implausible';
          _r190.wtw_mm_used      = _r245WTW;
          _r190.delta_2R_WTW_mm  = _r245DeltaWTW;
        } else {
          if (_r190.R_mm >= 5.5 && _r190.R_mm <= 7.5)      _r190Category = 'limbus';
          else if (_r190.R_mm >= 4.0 && _r190.R_mm < 5.5)  _r190Category = 'data_envelope';
          else                                              _r190Category = 'implausible';
        }
        _r190.category = _r190Category;
        // Stash on the parser output so R189 can pick it up below (and so
        // the verdict UI can show the third estimate).
        if (!out._r190Diag) out._r190Diag = {};
        out._r190Diag = _r190;
        if (typeof console !== 'undefined' && console.info) {
          console.info('[pentacamParser R190] interpalpebral Kasa fit : '
            + 'centre (' + _r190.cx_mm.toFixed(3) + ', ' + _r190.cy_mm.toFixed(3) + ') mm, '
            + 'R=' + _r190.R_mm.toFixed(3) + ' mm, '
            + 'N=' + _r190.n_kept + '/' + _r190.n_total + ' kept @ halfAngle ' + _r190.halfAngleDeg.toFixed(0) + '°, '
            + 'RMS=' + (_r190.rms_mm*1000).toFixed(0) + ' µm, '
            + 'category=' + _r190Category);
        }
      } else if (_r190 && typeof console !== 'undefined' && console.warn) {
        console.warn('[pentacamParser R190] interpalpebral Kasa fit failed : ' + _r190.reason);
      }
    }
  } catch (_eR190) {
    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[pentacamParser R190] interpalpebral Kasa fit exception :', _eR190 && _eR190.message);
    }
  }

  // R189 — When Pentacam shipped Cornea-Edge points, we treat the algebraic
  // limbus fit (R188) as AUTHORITATIVE for centre and radius because :
  //
  //   • Pentacam Cornea-Edge points come from the Scheimpflug photographs and
  //     capture the TRUE ANATOMICAL LIMBUS even when the upper lid partially
  //     covers it.
  //   • The AIOLsci recomputed limbus (findLimbusRingTilt) only sees the bord
  //     of the elevation grid (finite_mask_boundary). On most Pentacam scans
  //     the reconstructed elevation only reaches Ø ≈ 10 mm — well short of
  //     the real limbus at Ø ≈ 12 mm — and the upper-lid coverage truncates
  //     the upper half, biasing the centroid downward.
  //
  // Strategy :
  //   • Override out.limbusGeometry.center_mm and R_mean_mm with the Pentacam
  //     fit (after image-frame → eye-frame X-flip for OD).
  //   • Keep the AIOLsci α tilt (alpha_deg, alpha_axis_deg) untouched because
  //     Pentacam Cornea-Edge points are 2D (no z) and cannot estimate the
  //     limbal plane tilt.
  //   • Record the previous AIOLsci values in _aiolsciEnvelopeFallback so the
  //     UI / verdict can show the discrepancy and the diagnostics survive.
  //   • Also produce a stub out.limbusGeometry when none existed (K-less ELE
  //     case) so downstream code that just needs centre + R works.
  //
  // Topographers that DON'T ship Cornea-Edge points (MS39, Anterion, Scansys)
  // fall through this block untouched : out.limbusGeometry stays whatever
  // findLimbusRingTilt produced.
  try {
    var _r189Side  = _canonicalPentacamEyeSide(eyeSide);
    var _r189Flip  = (_r189Side === 'OD') ? -1 : 1;  // image-frame → eye-frame X-flip
    var _r189Fit   = (out._pentacamHeader && out._pentacamHeader.limbusFitPentacam)
                   ? out._pentacamHeader.limbusFitPentacam : null;
    var _r189Source = 'pentacam_cornea_edge';
    // R190 — when Pentacam Cornea-Edge points are absent but the
    // interpalpebral Kasa fit is plausible (true-limbus category), use it
    // as a second-best source instead of the lid-truncated envelope.
    if (!_r189Fit && out._r190Diag && out._r190Diag.ok && out._r190Diag.category === 'limbus') {
      var _r190 = out._r190Diag;
      _r189Fit = {
        cx_mm:          _r190.cx_mm,
        cy_mm:          _r190.cy_mm,
        R_mean_mm:      _r190.R_mm,
        nPoints:        _r190.n_kept,
        residualRMS_mm: _r190.rms_mm
      };
      _r189Source = 'aiolsci_interpalpebral_kasa';
      if (typeof console !== 'undefined' && console.info) {
        console.info('[pentacamParser R190→R189] Pentacam Cornea-Edge absent ; using interpalpebral Kasa fit as limbus source.');
      }
    }
    if (_r189Fit && Number.isFinite(_r189Fit.R_mean_mm)
        && Number.isFinite(_r189Fit.cx_mm) && Number.isFinite(_r189Fit.cy_mm)) {
      var _r189CxEye = _r189Flip * _r189Fit.cx_mm;
      var _r189CyEye = _r189Fit.cy_mm;
      var _r189Chord = Math.sqrt(_r189CxEye * _r189CxEye + _r189CyEye * _r189CyEye);
      var _r189AxisDeg = Math.atan2(_r189CyEye, _r189CxEye) * 180 / Math.PI;
      if (_r189AxisDeg < 0) _r189AxisDeg += 360;

      // Capture the AIOLsci envelope fallback for diagnostics + UI compare.
      var _r189Aiolsci = null;
      if (out.limbusGeometry) {
        _r189Aiolsci = {
          center_mm: out.limbusGeometry.center_mm
                   ? { x: out.limbusGeometry.center_mm.x, y: out.limbusGeometry.center_mm.y }
                   : null,
          offset_chord_mm: out.limbusGeometry.offset_chord_mm,
          offset_axis_deg: out.limbusGeometry.offset_axis_deg
        };
        if (out.limbusGeometry.ring_tilt && out.limbusGeometry.ring_tilt.ok
            && Number.isFinite(out.limbusGeometry.ring_tilt.boundary_radius_mean_mm)) {
          _r189Aiolsci.R_mean_mm = out.limbusGeometry.ring_tilt.boundary_radius_mean_mm;
          _r189Aiolsci.ring_rms_residual_mm = out.limbusGeometry.ring_tilt.rms_residual_mm;
          _r189Aiolsci.ring_n_pts = out.limbusGeometry.ring_tilt.n_boundary_points;
          _r189Aiolsci.method = out.limbusGeometry.ring_tilt.method;
        }
      }

      // Build the new (preferred) limbus geometry. Keep the existing ring_tilt
      // for α / plane info — only the centroid + radius are replaced.
      if (!out.limbusGeometry) out.limbusGeometry = {};
      out.limbusGeometry.center_mm = {
        x: _r189CxEye,
        y: _r189CyEye,
        signFlippedForOD: (_r189Flip < 0)
      };
      out.limbusGeometry.offset_chord_mm = _r189Chord;
      out.limbusGeometry.offset_axis_deg = _r189AxisDeg;
      out.limbusGeometry.R_mean_mm       = _r189Fit.R_mean_mm;
      out.limbusGeometry.center_source   = _r189Source;
      out.limbusGeometry.center_n_pts    = _r189Fit.nPoints;
      out.limbusGeometry.center_rms_mm   = _r189Fit.residualRMS_mm;
      out.limbusGeometry._aiolsciEnvelopeFallback = _r189Aiolsci;
      // R190 — keep the interpalpebral diagnostic on the limbusGeometry
      // record so the verdict UI can show it as a third estimate.
      if (out._r190Diag) out.limbusGeometry._interpalpebralFit = out._r190Diag;

      // Diagnostic compare (in image-frame for clarity — same values both
      // sides since we are pre-flip; eye-frame would differ by sign of X).
      if (_r189Aiolsci && _r189Aiolsci.center_mm) {
        // Re-compare in the SAME frame: AIOLsci center_mm is already eye-frame.
        var _r189dCenter = Math.sqrt(
          Math.pow(_r189Aiolsci.center_mm.x - _r189CxEye, 2) +
          Math.pow(_r189Aiolsci.center_mm.y - _r189CyEye, 2)
        );
        var _r189dR = Number.isFinite(_r189Aiolsci.R_mean_mm)
                    ? Math.abs(_r189Aiolsci.R_mean_mm - _r189Fit.R_mean_mm) : NaN;
        var _r189Coherent = (_r189dCenter < 0.30 && (!Number.isFinite(_r189dR) || _r189dR < 0.30));
        out.limbusGeometry._limbusCompareDiag = {
          delta_centre_mm: _r189dCenter,
          delta_R_mm:      _r189dR,
          coherent:        _r189Coherent,
          note: _r189Coherent
            ? 'AIOLsci envelope and Pentacam Cornea-Edge agree.'
            : 'AIOLsci envelope and Pentacam Cornea-Edge disagree — Pentacam wins '
              + '(envelope is biased by lid coverage / acquisition radius).'
        };
        if (typeof console !== 'undefined' && console.info) {
          console.info('[pentacamParser R189] limbus cross-check : '
            + 'Δcentre=' + _r189dCenter.toFixed(2) + ' mm, '
            + (Number.isFinite(_r189dR) ? 'ΔR=' + _r189dR.toFixed(2) + ' mm' : 'ΔR=n/a')
            + (_r189Coherent ? ' (coherent)' : ' (DISCORDANT — using Pentacam edges)'));
        }
      }
      if (typeof console !== 'undefined' && console.info) {
        console.info('[pentacamParser R189] limbus centre/R sourced from Pentacam Cornea-Edge fit : '
          + 'centre (' + _r189CxEye.toFixed(3) + ', ' + _r189CyEye.toFixed(3) + ') mm eye-frame, '
          + 'R=' + _r189Fit.R_mean_mm.toFixed(3) + ' mm, N=' + _r189Fit.nPoints + ' edge points.');
      }
    }
  } catch (_eR189) {
    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[pentacamParser R189] limbus prefer-Pentacam fusion failed :', _eR189 && _eR189.message);
    }
  }

  // Round 36 — total parse time
  var _dtTotal = _tnow() - _tParseStart;
  if (typeof console !== 'undefined' && console.info) {
    console.info('[pentacamParser] parsePentacamCSV TOTAL : ' + _dtTotal.toFixed(0) + ' ms'
      + (_dtTotal > 3000
         ? ' ⚠⚠ PAGE FREEZE — set localStorage.astiglab_skip_lab=1 to skip the slow Lab analysis.'
         : ''));
  }
  // R75-AIstiglab — Auto-refresh of the IOL ORIENTATION clinical status panel
  // after every parse. AIstiglab's demo flow doesn't always go through
  // applyPentacamPupilCenterToUI (which has its own chained calls), so we
  // schedule the refresh from the parser itself. We use 3 progressively-
  // delayed calls so the refresh fires AFTER the caller has assigned
  // ps.elevation = parsePentacamCSV(...) (microtask, post-settle, post-render).
  // On AIOLsci this is redundant with applyPentacamPupilCenterToUI but harmless,
  // and it keeps the parser identical across the AIOLsci → AIstiglab sync.
  try {
    if (typeof window !== 'undefined' && typeof window.refreshPentacamPoseStatus === 'function') {
      setTimeout(function () { try { window.refreshPentacamPoseStatus(); } catch (_) {} }, 0);
      setTimeout(function () { try { window.refreshPentacamPoseStatus(); } catch (_) {} }, 150);
      setTimeout(function () { try { window.refreshPentacamPoseStatus(); } catch (_) {} }, 500);
    }
  } catch (_eR) {}
  // R93 — posterior smoothing + phase-screen warning (parserUtils.js)
  try { maybeSmoothPosterior(out, 'pentacam'); } catch (_eS) {}
  return out;
}

// Round 43 (2026-05-22) — global helper to autofill the pupil-center and
// eye-side UI inputs from a parsed Pentacam elevation record. Called from
// BOTH _processPentacamFile (drag/drop and file picker) AND from loadDemo()
// (the "Load demo cornea" button + example eye cards) — both code paths
// build APP.appState.pentacam.elevation via parsePentacamCSV but only the
// first one used to autofill, leaving the demo path silent.
//
// Inputs targeted (writes to ALL FOUR to bypass any bridge race) :
//   #cfgApexPupilOffsetX  /  #cfgApexPupilOffsetY   (canonical, read by pipeline)
//   #cfgPupilCenterX      /  #cfgPupilCenterY       (new prominent UI, Round 40)
// R74 frame contract: the UI fields cfgApexPupilOffset{X,Y} and
// cfgPupilCenter{X,Y} feed corneaPhaseScreenOPD(), which samples the raw
// elevation grid. They must therefore stay in the raw topographer/grid frame
// (Pentacam CSV matrix +X = topographer image right / patient-left: +nasal OD, +temporal OS).
//
// We also compute and store the eye-frame value (+X = temporal for both eyes)
// for κ/limbus/pose diagnostics, but we do NOT write that eye-frame value into
// the corneal sampling fields. This prevents an OD/OS mirror bug in the clinical diagnostics.
// Idempotent: only overwrites when the input is still zero (user-typed values
// are preserved).
function applyPentacamPupilCenterToUI(elevation, fileNameHint) {
  try {
    if (!elevation) return false;
    var po = elevation.pupilOffset || null;
    var sideParser = _canonicalPentacamEyeSide(elevation.eyeSide || null);
    var sideFile = _sideFromFilenameHint(fileNameHint);
    var sideStore = null;
    try {
      var st = (typeof APP !== 'undefined' && APP.appState && APP.appState.pentacam) ? APP.appState.pentacam
             : ((typeof window !== 'undefined' && window.appState && window.appState.pentacam) ? window.appState.pentacam
             : ((typeof window !== 'undefined' && window.pentacamStore) ? window.pentacamStore : null));
      sideStore = (st && st.eyeSide) || null;
    } catch (_) {}
    var eyeSide = sideParser || sideFile || _canonicalPentacamEyeSide(sideStore) || null;
    // Promote eyeSide onto the canonical store so the rest of the app sees it.
    try {
      var st2 = (typeof APP !== 'undefined' && APP.appState && APP.appState.pentacam) ? APP.appState.pentacam
              : ((typeof window !== 'undefined' && window.appState && window.appState.pentacam) ? window.appState.pentacam
              : ((typeof window !== 'undefined' && window.pentacamStore) ? window.pentacamStore : null));
      if (eyeSide) elevation.eyeSide = eyeSide;
      if (eyeSide && st2 && !st2.eyeSide) st2.eyeSide = eyeSide;
    } catch (_) {}
    // Safety net for legacy callers that still invoke parsePentacamCSV(text)
    // without filenameHint, then pass filename later to this helper.  In that
    // case κ/limbus may have been computed with unknown laterality.  Recompute
    // once with the now-known OD/OS so eye-frame axes cannot be labelled OS
    // while retaining OD-like geometry.
    try {
      var paSide = _canonicalPentacamEyeSide(elevation.pupillaryAxis && elevation.pupillaryAxis.eyeSide);
      if (eyeSide && paSide !== eyeSide
          && elevation.front && elevation.pupilOffset
          && Number.isFinite(+elevation.K_mean_D) && Number.isFinite(+elevation.ACD_mm)
          && typeof pupillaryAxis === 'object' && pupillaryAxis
          && typeof pupillaryAxis.computeFullGeometryFromBiometry === 'function') {
        var geom2 = pupillaryAxis.computeFullGeometryFromBiometry({
          front: elevation.front,
          pupilOffset: elevation.pupilOffset,
          K_mean_D: +elevation.K_mean_D,
          ACD_mm: +elevation.ACD_mm,
          eyeSide: eyeSide,
          nKerato: 1.3375
        });
        if (geom2 && geom2.kappa && geom2.kappa.ok) {
          elevation.pupillaryAxis = geom2.kappa;
          if (geom2.limbus) elevation.limbusGeometry = geom2.limbus;
        }
      }
    } catch (_eRegeom) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[Pentacam R151b] laterality-aware geometry recompute failed:', _eRegeom && _eRegeom.message);
      }
    }
    if (!po) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[Pentacam R43] applyPentacamPupilCenterToUI — no pupilOffset on elevation, nothing to autofill.');
      }
      return false;
    }
    var hasEyeSide = !!eyeSide;
    var isOS = (eyeSide === 'OS');
    var isOD = (eyeSide === 'OD');
    // Raw grid frame: used by corneaPhaseScreenOPD() for off-axis sampling.
    // R75 audit fix: this value is valid even when laterality is unknown,
    // because the elevation grid itself is not mirrored.  Laterality is only
    // required to derive eye-frame diagnostics (+X = temporal).
    var dxGrid = po.dx;
    var dyGrid = po.dy;
    // Eye frame: useful for clinical/pose diagnostics only (+X = temporal).
    // Pentacam CSV matrix X behaves as examiner screen-right / patient-left:
    // OD: raw +X = nasal, so temporal eye X = -raw X.
    // OS: raw +X = temporal, so temporal eye X =  raw X.
    var dxEye = isOD ? -po.dx : po.dx;
    var dyEye = po.dy;
    try {
      elevation.pupilOffset_grid_mm = { dx: dxGrid, dy: dyGrid, source: po.source || 'pentacam' };
      elevation.pupilOffset_eye_mm  = { dx: dxEye,  dy: dyEye,  signFlippedForOD: isOD, eyeSideKnown: hasEyeSide };
      if (elevation.pupilOffsetPending) delete elevation.pupilOffsetPending;
    } catch (_) {}
    function _isZeroish(v) {
      if (v == null || v === '') return true;
      var n = parseFloat(String(v).replace(',', '.'));
      return Number.isFinite(n) && Math.abs(n) < 1e-6;
    }
    function _markAuto(el, val) {
      try {
        if (el && el.dataset) {
          el.dataset.aiolsciPupilAuto = 'pentacam';
          el.dataset.aiolsciPupilAutoValue = String(val);
        }
      } catch (_) {}
    }
    function _wasAuto(el) {
      try { return !!(el && el.dataset && el.dataset.aiolsciPupilAuto === 'pentacam'); } catch (_) { return false; }
    }
    function _writeIfAutoOrZero(id, val) {
      var el = (typeof document !== 'undefined') ? document.getElementById(id) : null;
      if (!el || !Number.isFinite(+val)) return false;
      // R75 audit fix: update values that were previously auto-filled by a
      // prior cornea, but still preserve genuinely user-entered overrides.
      if (!_isZeroish(el.value) && !_wasAuto(el)) return false;
      el.value = (+val).toFixed(3);
      _markAuto(el, val);
      try { el.dispatchEvent(new Event('change', { bubbles: true })); } catch (_) {}
      try { el.dispatchEvent(new Event('input',  { bubbles: true })); } catch (_) {}
      return true;
    }
    var wroteAny = false;
    wroteAny = _writeIfAutoOrZero('cfgApexPupilOffsetX', dxGrid) || wroteAny;
    wroteAny = _writeIfAutoOrZero('cfgApexPupilOffsetY', dyGrid) || wroteAny;
    wroteAny = _writeIfAutoOrZero('cfgPupilCenterX',     dxGrid) || wroteAny;
    wroteAny = _writeIfAutoOrZero('cfgPupilCenterY',     dyGrid) || wroteAny;
    try {
      if (wroteAny && typeof window !== 'undefined' && typeof window.invalidateOpticalCaches === 'function') {
        window.invalidateOpticalCaches('pentacam-pupil-center-autofill', { eyeSide: eyeSide, dxGrid: dxGrid, dyGrid: dyGrid, dxEye: dxEye, dyEye: dyEye });
      }
    } catch (_) {}
    // Round 44 (2026-05-23) — auto-select the 'pentacam' physiological pose
    // mode when a Pentacam record has produced a usable pupillaryAxis, and
    // ALWAYS refresh the panel display on every Pentacam load (whether
    // first cornea or subsequent change). The auto-switch only fires when
    // the user hasn't picked another mode (we don't override Custom / Biometric).
    //
    // Round 44d (2026-05-23) — fix two bugs reported in field testing :
    //   (1) First load : refresh ran before the panel transitioned from
    //       display:none, leaving the placeholder text visible. We now call
    //       refresh AFTER a 0ms timeout to let the DOM settle.
    //   (2) Cornea change : if mode was already 'pentacam' from a previous
    //       load, the auto-switch branch never fired, so refresh never ran.
    //       We now refresh UNCONDITIONALLY when pupillaryAxis is present.
    try {
      var paOK = elevation && elevation.pupillaryAxis && elevation.pupillaryAxis.ok;
      var paEyeSideKnown = !!(hasEyeSide || (elevation && elevation.pupillaryAxis && elevation.pupillaryAxis.eyeSide));
      if (paOK && typeof document !== 'undefined') {
        var elMode = document.getElementById('cfgPhysPoseMode');
        if (elMode && elMode.value === 'population' && paEyeSideKnown) {
          elMode.value = 'pentacam';
          try { elMode.dispatchEvent(new Event('change', { bubbles: true })); } catch (_) {}
          if (typeof console !== 'undefined' && console.info) {
            console.info('[Pentacam R75] Physiological IOL orientation mode auto-switched to "Patient-specific (Pentacam)".');
          }
        } else if (elMode && elMode.value === 'population' && !paEyeSideKnown) {
          if (typeof console !== 'undefined' && console.warn) {
            console.warn('[Pentacam R75] Patient-specific IOL pose was not auto-selected because OD/OS laterality is unknown. Raw corneal sampling offset is still applied.');
          }
        }
        // R45b (2026-05-23) — DO NOT auto-enable the master toggle. Auto-enabling
        // changed the optimiser baseline silently and produced apparently-broken
        // IOL cylinders (smaller than the corneal cylinder) for users who used
        // to run with the panel OFF. We only auto-switch the dropdown mode if
        // the user explicitly enabled the panel themselves.
        // Previously this block would: elEnable.checked = true; — REMOVED.
        // R44d : unconditional refresh (handles both first load and cornea
        // change). setTimeout 0 ensures DOM/store transitions are settled.
        if (typeof window.refreshPentacamPoseStatus === 'function') {
          try {
            window.refreshPentacamPoseStatus();           // immediate
          } catch (_) {}
          setTimeout(function () {
            try { window.refreshPentacamPoseStatus(); } catch (_) {}   // post-settle
          }, 0);
          setTimeout(function () {
            try { window.refreshPentacamPoseStatus(); } catch (_) {}   // post-render
          }, 100);
        }
      }
    } catch (_) {}
    if (typeof console !== 'undefined' && console.info) {
      console.info('[Pentacam R75] applyPentacamPupilCenterToUI : eyeSide=' + (eyeSide || 'unknown')
        + ', grid dx=' + dxGrid.toFixed(3) + ' mm, dy=' + dyGrid.toFixed(3) + ' mm'
        + (hasEyeSide ? (', eye-frame dx=' + dxEye.toFixed(3) + ' mm, dy=' + dyEye.toFixed(3) + ' mm') : ', eye-frame pending')
        + (isOS ? ' [OS eye-frame X preserved for diagnostics]' : (hasEyeSide ? ' [OD eye-frame X flipped for diagnostics]' : ' [raw-grid autofill; no OD/OS needed for corneal sampling]'))
        + ' — wroteAny=' + (!!wroteAny));
    }
    return !!wroteAny;
  } catch (e) {
    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[Pentacam R43] applyPentacamPupilCenterToUI failed:', e && e.message);
    }
    return false;
  }
}
if (typeof window !== 'undefined') {
  window.applyPentacamPupilCenterToUI = applyPentacamPupilCenterToUI;
}
