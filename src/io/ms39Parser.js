// src/io/ms39Parser.js
//
// Parsers MS-39 (CSO / Imagic).
//
// Fonctions :
//   - parseMS39WavefrontCSV(text)  : carte de front d'onde MS-39
//   - parseMS39TopoCSV(text)       : carte topographique MS-39
//
// Extrait de src/app-monolith.js sans modification de code.
// Doit etre charge AVANT src/app-monolith.js.

// ─── parseMS39WavefrontCSV ───

function parseMS39WavefrontCSV(text, filename) {
  var lines = text.split(/\r?\n/).filter(function(l) { return l.trim(); });
  if (lines.length < 2) throw new Error('MS39 wavefront file too short');

  var radiusParts = lines[0].split(';');
  if (!/^Radius/i.test(radiusParts[0].trim())) throw new Error('MS39 wavefront: expected Radius on first line');
  var refRadiusMm = parseFloat(radiusParts[1]);
  if (!isFinite(refRadiusMm) || refRadiusMm <= 0) throw new Error('MS39 wavefront: invalid radius ' + radiusParts[1]);

  var ctCoeffs = {};
  var maxN = 0;
  for (var i = 1; i < lines.length; i++) {
    var parts = lines[i].split(';');
    var match = parts[0].trim().match(/^c\((\d+),\s*([+-]?\d+)\)$/);
    if (!match) continue;
    var n = parseInt(match[1], 10);
    var m = parseInt(match[2], 10);
    var val = parseFloat(parts[1]);
    if (!isFinite(val)) continue;
    var j = n * (n + 1) / 2 + (m + n) / 2;
    ctCoeffs[j] = val;
    if (n > maxN) maxN = n;
  }

  var nCoeffs = Object.keys(ctCoeffs).length;
  if (nCoeffs < 3) throw new Error('MS39 wavefront: too few Zernike coefficients (' + nCoeffs + ')');

  var lower = (filename || '').toLowerCase();
  var isCWF = lower.indexOf('cwf') >= 0;
  var isAWF = lower.indexOf('awf') >= 0;

  var patientName = 'MS39';
  var eye = '';
  var fnBase = (filename || '').replace(/\.csv$/i, '');
  var fnParts = fnBase.split('^').filter(function(s) { return s; });
  if (fnParts.length >= 2) patientName = fnParts[0] + ' ' + fnParts[1];
  var lastPart = fnParts.length ? fnParts[fnParts.length - 1] : '';
  if (/\bOD\b/i.test(lastPart)) eye = 'OD';
  else if (/\bOS\b/i.test(lastPart)) eye = 'OS';

  return {
    id: 'ms39_wf_' + Date.now() + '_' + (function () {
      // B2 (audit 2026-05-06) — derive ID suffix from session PRNG when
      // available so the same import twice produces the same waveform ID
      // (idempotent re-imports). Falls back to Math.random() when the
      // sampler module isn't loaded yet (parsers run very early).
      var ts = (typeof window !== 'undefined') ? window.calibrationTrialSampler : null;
      if (ts && typeof ts.nextRandom === 'function') {
        return ts.nextRandom().toString(36).slice(2, 6);
      }
      return Math.random().toString(36).slice(2, 6);
    })(),
    patientName: patientName,
    eye: eye,
    maxOrder: maxN,
    refPupilMm: refRadiusMm * 2,
    validZoneMm: refRadiusMm * 2,
    ctCoeffs: ctCoeffs,
    opdCoeffs: {},
    ctCount: nCoeffs,
    opdCount: 0,
    usable: nCoeffs >= 3,
    usableReason: '',
    sourceInstrument: 'ms39',
    coeffType: isCWF ? 'corneal' : isAWF ? 'anterior' : 'corneal'
  };
}

// ─── parseMS39TopoCSV ───

function parseMS39TopoCSV(text, filename) {
  var lines = text.split(/\r?\n/);
  var nLines = lines.length;

  var metadata = {};
  for (var i = 0; i < Math.min(nLines, 30); i++) {
    var kv = lines[i].split(';');
    if (kv.length >= 2) {
      var key = kv[0].trim();
      var mval = kv[1].trim();
      if (key === 'Patient_Last_Name') metadata.lastName = mval;
      else if (key === 'Patient_First_Name') metadata.firstName = mval;
      else if (key === 'Patient_ID') metadata.patientId = mval;
      else if (key === 'Exam_Eye') metadata.eye = mval;
      else if (key === 'Exam_Scan_Date') metadata.scanDate = mval;
      else if (key === 'PupilCX') metadata.pupilCX = parseFloat(mval);
      else if (key === 'PupilCY') metadata.pupilCY = parseFloat(mval);
      else if (key === 'PupilR') metadata.pupilR = parseFloat(mval);
      else if (key === 'SimKKf') metadata.simKKf = parseFloat(mval);
      else if (key === 'SimKAxf') metadata.simKAxf = parseFloat(mval);
      else if (key === 'SimKKs') metadata.simKKs = parseFloat(mval);
      else if (key === 'SimKAxs') metadata.simKAxs = parseFloat(mval);
      else if (key === 'Exam_Number_of_Meridians') metadata.nMeridians = parseInt(mval, 10);
    }
  }
  metadata.instrument = 'ms39';
  metadata.sourceFile = filename || 'MS39 Topo';

  var nMeridians = metadata.nMeridians || 256;

  var sectionIdx = {};
  for (var si = 0; si < nLines; si++) {
    var lt = lines[si].trim();
    if (lt === 'Radii [mm]') sectionIdx.radii = si;
    else if (lt === 'ElevationAnterior [mm]') sectionIdx.elevAnt = si;
    else if (lt === 'ElevationPosterior [mm]') sectionIdx.elevPost = si;
    else if (lt === 'SagittalAnterior [mm]') sectionIdx.sagAnt = si;
    else if (lt === 'SagittalPosterior [mm]') sectionIdx.sagPost = si;
    else if (lt === 'TangentialAnterior [mm]') sectionIdx.tanAnt = si;
    else if (lt === 'TangentialPosterior [mm]') sectionIdx.tanPost = si;
    else if (lt === 'RefractiveFrontalPowerAnterior [D]') sectionIdx.refPowAnt = si;
    else if (lt === 'RefractiveFrontalPowerPosterior [D]') sectionIdx.refPowPost = si;
    else if (lt === 'RefractiveEquivalentPower [D]') sectionIdx.tcrp = si;
    else if (lt === 'ElevationStromal [mm]') sectionIdx.stromal = si;
  }

  if (sectionIdx.radii === undefined) throw new Error('MS39 Topo: missing Radii section');
  if (sectionIdx.elevAnt === undefined) throw new Error('MS39 Topo: missing ElevationAnterior section');

  var radiiLine = lines[sectionIdx.radii + 1];
  var radii = radiiLine.split(';').filter(function(s) { return s.trim(); }).map(parseFloat);
  var nRadii = radii.length;

  function parsePolarSection(startLine) {
    var data = [];
    for (var r = 0; r < nRadii; r++) {
      var rowLine = lines[startLine + 1 + r];
      if (!rowLine) { data.push(null); continue; }
      var vals = rowLine.split(';').filter(function(s) { return s.trim(); }).map(parseFloat);
      data.push(vals);
    }
    return data;
  }

  var elevAntPolar = parsePolarSection(sectionIdx.elevAnt);
  var elevPostPolar = sectionIdx.elevPost !== undefined ? parsePolarSection(sectionIdx.elevPost) : null;

  // Polar → Cartesian: grid -6 to +6 mm, step 0.1 mm → 121×121
  var gridHalf = 6.0, gridStep = 0.1;
  var nGrid = Math.round(2 * gridHalf / gridStep) + 1;
  var xArr = new Float64Array(nGrid);
  var yArr = new Float64Array(nGrid);
  for (var gk = 0; gk < nGrid; gk++) {
    xArr[gk] = -gridHalf + gk * gridStep;
    yArr[gk] = -gridHalf + gk * gridStep;
  }

  var angStep = 2 * Math.PI / nMeridians;

  var _ph = createPolarParserHelpers(radii, xArr, yArr, nGrid, angStep);
  var polarToCartesian = _ph.polarToCartesian;
  var radiusToDiopters = _ph.radiusToDiopters;

  var frontZ = polarToCartesian(elevAntPolar);
  var front = attachUniformGridMeta({ x: xArr, y: yArr, z: frontZ, nx: nGrid, ny: nGrid });
  var elevResult = { front: front, backRelFront: null, back: null };

  if (elevPostPolar) {
    var backZ = polarToCartesian(elevPostPolar);
    var back = attachUniformGridMeta({ x: xArr, y: yArr, z: backZ, nx: nGrid, ny: nGrid });
    elevResult.back = back;
    var brf = new Float64Array(nGrid * nGrid);
    for (var bi = 0; bi < brf.length; bi++) {
      brf[bi] = (isFinite(backZ[bi]) && isFinite(frontZ[bi])) ? (backZ[bi] - frontZ[bi]) : NaN;
    }
    elevResult.backRelFront = attachUniformGridMeta({ x: xArr, y: yArr, z: brf, nx: nGrid, ny: nGrid });
  }

  // ── Curvature maps: convert radius of curvature (mm) → diopters ──
  // Sagittal curvature: D = keratometric_index / radius_mm = 337.5 / r
  var curvatureResult = {};

  if (sectionIdx.sagAnt !== undefined) {
    var sagAntPolar = parsePolarSection(sectionIdx.sagAnt);
    var sagAntD = radiusToDiopters(sagAntPolar);
    var sagAntZ = polarToCartesian(sagAntD);
    curvatureResult.sagFront = attachUniformGridMeta({ x: xArr, y: yArr, z: sagAntZ, nx: nGrid, ny: nGrid });
  }
  if (sectionIdx.sagPost !== undefined) {
    var sagPostPolar = parsePolarSection(sectionIdx.sagPost);
    var sagPostD = radiusToDiopters(sagPostPolar);
    var sagPostZ = polarToCartesian(sagPostD);
    curvatureResult.sagBack = attachUniformGridMeta({ x: xArr, y: yArr, z: sagPostZ, nx: nGrid, ny: nGrid });
  }
  if (sectionIdx.tanAnt !== undefined) {
    var tanAntPolar = parsePolarSection(sectionIdx.tanAnt);
    var tanAntD = radiusToDiopters(tanAntPolar);
    var tanAntZ = polarToCartesian(tanAntD);
    curvatureResult.tanFront = attachUniformGridMeta({ x: xArr, y: yArr, z: tanAntZ, nx: nGrid, ny: nGrid });
  }
  if (sectionIdx.tanPost !== undefined) {
    var tanPostPolar = parsePolarSection(sectionIdx.tanPost);
    var tanPostD = radiusToDiopters(tanPostPolar);
    var tanPostZ = polarToCartesian(tanPostD);
    curvatureResult.tanBack = attachUniformGridMeta({ x: xArr, y: yArr, z: tanPostZ, nx: nGrid, ny: nGrid });
  }

  // TCRP: RefractiveEquivalentPower already in diopters
  if (sectionIdx.tcrp !== undefined) {
    var tcrpPolar = parsePolarSection(sectionIdx.tcrp);
    var tcrpZ = polarToCartesian(tcrpPolar);
    curvatureResult.tcrp = attachUniformGridMeta({ x: xArr, y: yArr, z: tcrpZ, nx: nGrid, ny: nGrid });
  }

  // ── Pachymetry from ElevPost − ElevAnt (corneal thickness in mm → µm) ──
  var pachyResult = null;
  if (elevPostPolar && elevAntPolar) {
    // Compute thickness in polar domain: (post_sag - ant_sag) * 1000 → µm
    var pachyPolar = [];
    for (var pi = 0; pi < nRadii; pi++) {
      if (!elevAntPolar[pi] || !elevPostPolar[pi]) { pachyPolar.push(null); continue; }
      var prow = new Array(elevAntPolar[pi].length);
      for (var pj = 0; pj < elevAntPolar[pi].length; pj++) {
        var av = elevAntPolar[pi][pj], pv = elevPostPolar[pi][pj];
        prow[pj] = (isFinite(av) && isFinite(pv)) ? ((pv - av) * 1000) : NaN;
      }
      pachyPolar.push(prow);
    }
    var pachyZ = polarToCartesian(pachyPolar);
    pachyResult = attachUniformGridMeta({ x: xArr, y: yArr, z: pachyZ, nx: nGrid, ny: nGrid });
  }

  // GPT-P0.2 + GPT2-P1.2 (round-4 GPT-5.5, 2026-05-07) — fail-closed
  // elevation validation. Throws ELEVATION_VALIDATOR_UNAVAILABLE if
  // opticsPipeline.js wasn't loaded before this parser, so a wrong
  // load order can no longer silently accept a corrupted topography.
  if (elevResult && elevResult.front) {
    if (typeof validateElevationSurfaceGrid !== 'function') {
      var errVU_ms39 = new Error('MS39 : elevation validator unavailable. '
        + 'opticsPipeline.js must be loaded before ms39Parser.js. '
        + 'Refusing clinical topography import to avoid silent corruption.');
      errVU_ms39.code = 'ELEVATION_VALIDATOR_UNAVAILABLE';
      throw errVU_ms39;
    }
    elevResult.front.source = 'ms39';
    validateElevationSurfaceGrid(elevResult.front, 'MS39 anterior elevation');
    if (elevResult.back) {
      elevResult.back.source = 'ms39';
      validateElevationSurfaceGrid(elevResult.back, 'MS39 posterior elevation');
    }
  }

    // 2026-05-13 — Compute SimK-equivalent K1/K2 and steep/flat axes
  // from anterior elevation grid (axial-K on a 1.5 mm ring, OSA
  // convention). Skipped if the export already ships K1/K2.
  if (elevResult && elevResult.front && typeof simKFromElevation === 'object'
      && simKFromElevation && typeof simKFromElevation.compute === 'function') {
    var _hasK = Number.isFinite(+metadata.K1_D) || Number.isFinite(+metadata.simKKf)
             || Number.isFinite(+metadata.K_flat_D) || Number.isFinite(+metadata.simK_flat_D);
    if (!_hasK) {
      try {
        var _simK = simKFromElevation.compute(elevResult && elevResult.front, { ringRadius_mm: 1.5 });
        if (_simK && _simK.ok) {
          metadata.K1_D            = _simK.K1_D;
          metadata.K2_D            = _simK.K2_D;
          metadata.K_flat_D        = _simK.K_flat_D;
          metadata.K_steep_D       = _simK.K_steep_D;
          metadata.simK_flat_D     = _simK.simK_flat_D;
          metadata.simK_steep_D    = _simK.simK_steep_D;
          metadata.simKKf          = _simK.simKKf;
          metadata.simKKs          = _simK.simKKs;
          metadata.K_mean_D        = _simK.K_mean_D;
          metadata.corneal_cyl_D   = _simK.cyl_D;
          metadata.axis_deg        = _simK.axis_deg;
          metadata.simK_steep_axis = _simK.simK_steep_axis;
          metadata.simKAxs         = _simK.simKAxs;
          metadata.K1_axis_deg     = _simK.K1_axis_deg;
          metadata.K2_axis_deg     = _simK.K2_axis_deg;
          metadata.K_source        = _simK.K_source;
          metadata._simK_diagnostics = {
            method:        _simK.method,
            ringRadius_mm: _simK.ringRadius_mm,
            nValid:        _simK.nValid,
            nFit:          _simK.nFit,
            apexSagSign:   _simK.apexSagSign,
            bfsRadius_mm:  _simK.bfsRadius_mm
          };
        } else if (_simK && !_simK.ok) {
          metadata._simK_diagnostics = { ok: false, reason: _simK.reason };
        }
      } catch (eSimK) {
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[ms39Parser] simKFromElevation failed:', eSimK && eSimK.message);
        }
      }
    }
  }

  // R93 — posterior smoothing + phase-screen warning (parserUtils.js)
  try { maybeSmoothPosterior(elevResult, 'ms39'); } catch (_eS) {}

  return { elevation: elevResult, curvature: curvatureResult, pachymetry: pachyResult, metadata: metadata };
}

