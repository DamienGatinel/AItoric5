// src/analysis/iolPositionDistance.js
//
// Analyse dediee : robustesse de la position IOL en vision de loin.
//
// 2 fonctions — orchestre les calculs optiques sur une grille de poses,
// calcule les metriques distance, et genere les visualisations associees.
//
// Dependances runtime :
//   - APP.appState / APP.uiState
//   - DOM : document, window
//   - Nombreuses fonctions de src/core/, src/analysis/distanceRobustness.js
//     et src/app-monolith.js (via function hoisting global)
//
// Extrait sans modification de code.

// ============================================================
//  DEDICATED DISTANCE-ONLY IOL POSITION ANALYSIS
// ============================================================

function _resolveRobustnessOpticalELP(cfg) {
  var candidates = [];
  try {
    var pp = (typeof getPentacamPoseFromStore === 'function') ? getPentacamPoseFromStore() : null;
    if (pp && Number.isFinite(+pp.ELP_mm)) {
      candidates.push({ value:+pp.ELP_mm, source:pp.elpSource || 'patient pose optical ELP' });
    }
  } catch (_) {}
  var bio = cfg && cfg.biometry || {};
  candidates.push(
    { value:cfg && cfg.physicalIOLPlane && (cfg.physicalIOLPlane.ELP_mm || cfg.physicalIOLPlane.E_mm), source:'runtime physical IOL plane' },
    { value:bio && bio.physicalIOLPlane && (bio.physicalIOLPlane.ELP_mm || bio.physicalIOLPlane.E_mm), source:'biometry physical IOL plane' },
    { value:bio && bio._ELP_mm_predicted, source:'biometry predicted optical ELP' },
    { value:cfg && cfg.ELP_mm, source:'runtime optical ELP' },
    { value:bio && bio.ELP_mm, source:'biometry optical ELP' }
  );
  var domIds = ['toricELPValue','cfgElpManualMm','toricELPOverride'];
  for (var di=0; di<domIds.length; di++) {
    try {
      var el = document.getElementById(domIds[di]);
      if (el) candidates.push({ value:parseFloat(el.value || el.textContent), source:'UI #' + domIds[di] });
    } catch (_) {}
  }
  for (var i=0; i<candidates.length; i++) {
    var v = +candidates[i].value;
    if (Number.isFinite(v) && v >= 2 && v <= 8) return { ok:true, ELP_mm:v, source:candidates[i].source };
  }
  return { ok:false, reason:'optical_elp_unresolved' };
}

function _buildRobustnessRayBundleField(args) {
  var root = (typeof window !== 'undefined') ? window : globalThis;
  var landFn = (typeof corneaIOLPlaneRayLanding === 'function') ? corneaIOLPlaneRayLanding
    : root && root.opticsEngine && root.opticsEngine.corneaIOLPlaneRayLanding;
  var frozen = root && root.AIOLsciAstigPhysicalFocusV1;
  if (typeof landFn !== 'function') return { ok:false, reason:'true_ray_bundle_landing_unavailable' };
  if (!frozen || typeof frozen.composeCombinedField !== 'function') {
    return { ok:false, reason:'iol_plane_combined_field_unavailable' };
  }
  var cacheKey = (+args.ELP_mm).toFixed(4);
  var landing = args.landingCache[cacheKey];
  if (!landing) {
    var rayCfg = Object.assign({}, args.cfg, {
      propagationMethod:'iol_plane_raybundle', propagationEnabled:true,
      physicalIOLPlane:{ ELP_mm:+args.ELP_mm, convention:'optical_principal_plane' },
      ELP_mm:+args.ELP_mm
    });
    landing = landFn(args.grid, rayCfg, +args.ELP_mm);
    args.landingCache[cacheKey] = landing;
  }
  if (!landing || !landing.ok) return { ok:false, reason:'landing_failed:' + (landing && landing.reason) };
  return frozen.composeCombinedField({
    corneaOPD:args.corneaOPD,
    corneaOPDConvention:'raytrace_opl_um',
    grid:args.grid,
    ELP_mm:+args.ELP_mm,
    ELPSource:args.ELPSource,
    landing:landing,
    implantOPD:args.implantOPD,
    implantOPDFrame:'source_world_grid',
    sourcePupilDiameter_mm:args.pupilDiam,
    eyeSide:(typeof getLoadedEyeSide === 'function') ? getLoadedEyeSide() : null,
    nAq:(args.cfg && (args.cfg.nAq || args.cfg.n_aq)) || 1.336,
    wavelength_um:(args.cfg && Number.isFinite(+args.cfg.wavelength)) ? (+args.cfg.wavelength > 10 ? +args.cfg.wavelength/1000 : +args.cfg.wavelength) : 0.555,
    runtimeGates:{ policy:'warn' }
  });
}

async function runIOLPositionDistanceAnalysis() {
  if (typeof isMultiImplantMode === 'function' && isMultiImplantMode()) {
    if (typeof warnMultiImplantMode === 'function') warnMultiImplantMode('IOL Position Robustness');
    else notifyError('IOL Position Robustness requires a single implant.');
    return;
  }
  const btn = document.getElementById('btnIOLPoseWrap');
  try {
    const store = APP.appState.pentacam;
    if (!store || (!store.elevation && !store.wavefront)) { notifyError('No corneal data loaded'); return; }
    const implantSelector = selectEl('cfgSingleImplantSelect');
    let implantEntry = null;
    if (store.implants && store.implants.length > 0) {
      if (implantSelector && implantSelector.value) implantEntry = store.implants.find(imp => imp.id === implantSelector.value);
      if (!implantEntry) implantEntry = store.implants.find(function(imp) { return imp && !imp.isCorneaOnly && imp.data; }) || store.implants[0];
    }
    if (!implantEntry) { notifyError('No implant available. Load an implant first.'); return; }
    if (implantEntry.isCorneaOnly || !implantEntry.data) { notifyError('IOL Position Robustness requires a real IOL. Use Run Simulations for the virtual "No IOL (cornea only)" diagnostic.'); return; }
    const cfg = readRuntimeConfig();
    if (!isPowerOfTwo(cfg.gridN)) { notifyError('Grid N must be a power of 2. Current: ' + cfg.gridN); return; }
    const nPaddedTotal = cfg.gridN * cfg.padFactor;
    if (!isPowerOfTwo(nPaddedTotal)) { notifyError('GridN x padFactor must be a power of 2. Current: ' + nPaddedTotal); return; }
    const pupilDiam = parseFloatSafe(inputEl('iolPosePupilDiam').value, 4.0);
    // Read symmetric ranges from sliders
    const maxDecX = parseFloatSafe(inputEl('iolPoseDecX').value, 0);
    const maxDecY = parseFloatSafe(inputEl('iolPoseDecY').value, 0);
    // UI "Tilt H range" (id=iolPoseTiltX) -> internal tiltYdeg (horizontal naso-temporal)
    // UI "Tilt V range" (id=iolPoseTiltY) -> internal tiltXdeg (vertical sup-inf)
    const maxTiltY = parseFloatSafe(inputEl('iolPoseTiltX').value, 0);
    const maxTiltX = parseFloatSafe(inputEl('iolPoseTiltY').value, 0);
    const maxAxialMm = parseFloatSafe((inputEl('iolPoseAxial') || {}).value, 0.50);
    // Build separated 2D slices plus combined corner/Monte-Carlo cross-terms.
    const deltaPoses = buildPoseGridFromRanges(maxDecX, maxDecY, maxTiltX, maxTiltY, maxAxialMm);
    if (!deltaPoses.length) { notifyError('No pose combinations to compute.'); return; }
    const basePose = buildPhysiologicBaselinePose();
    setLocalProgress('poseProgressFill', 2);
    await sleep(0);
    // R252 (POSE-DEDUP phase 3b-iii, 2026-06-08) — migrate the 3rd pipeline
    // callsite to the R247 PoseResolver façade (same pattern as R249/R251
    // on bench.js and toricBenefit.js). The façade returns { dx_mm, dy_mm }
    // which we re-key to { cx, cy } so buildPupilGrid's contract is
    // unchanged. Legacy direct call kept as a boot-order fallback.
    // Safety net : R248 parity test (91/91 OK) proves the façade output is
    // byte-identical to the legacy on synthetic OD/OS stores.
    var _r252ApOff = null;
    try {
      if (typeof window !== 'undefined' && window.PoseResolver
          && typeof window.PoseResolver.resolvePatientPosePupilApertureRawGrid === 'function') {
        var _r252Store = (typeof APP !== 'undefined' && APP.appState) ? APP.appState.pentacam : null;
        var _r252Resolved = window.PoseResolver.resolvePatientPosePupilApertureRawGrid(_r252Store);
        if (_r252Resolved && Number.isFinite(_r252Resolved.dx_mm) && Number.isFinite(_r252Resolved.dy_mm)) {
          _r252ApOff = { cx: _r252Resolved.dx_mm, cy: _r252Resolved.dy_mm };
        }
      }
    } catch (_eR252) { /* fall through to legacy below */ }
    if (_r252ApOff === null && typeof getR122PupilApertureOffset === 'function') {
      _r252ApOff = getR122PupilApertureOffset();
    }
    const grid = buildPupilGrid(pupilDiam, cfg.gridN, _r252ApOff);
    if (typeof _ensurePupilGridWorld === 'function') _ensurePupilGridWorld(grid, cfg);
    const N = cfg.gridN * cfg.gridN;
    ensureBestWavefrontSelected(grid);
    const corneaResult = getCurrentCorneaResult(grid, cfg);
    if (corneaResult.warning && typeof log === 'function') log('WARNING: ' + corneaResult.warning);
    if (!hasFiniteCornealOPD(corneaResult.opl_um, grid.mask)) { notifyError('Invalid corneal OPD'); return; }
    const syntheticToric = buildSyntheticToricDescriptorFromCurrentCornea(corneaResult.opl_um, grid);
    if (!syntheticToric.ok) { notifyError('Synthetic toric build failed: ' + (syntheticToric.info && syntheticToric.info.error ? syntheticToric.info.error : 'unknown error')); return; }
    const opticalELP = _resolveRobustnessOpticalELP(cfg);
    if (!opticalELP.ok) { notifyError('Optical ELP could not be resolved. Set a valid Gatinel or manual optical ELP before running position robustness.'); return; }
    const opticsWS = createFFTWorkspace(cfg.gridN, cfg.padFactor);
    const landingCache = Object.create(null);
    const rows = [];
    let skippedCount = 0;
    const skippedReasons = {};
    // Reuse buffers across all poses to avoid repeated allocation
    const residual = new Float64Array(N);
    for (let k = 0; k < deltaPoses.length; k++) {
      const deltaPose = deltaPoses[k];
      const pose = getEffectivePose(deltaPose);
      const deltaELPmm = Number.isFinite(+deltaPose.deltaELPmm) ? +deltaPose.deltaELPmm : 0;
      const testedELPmm = opticalELP.ELP_mm + deltaELPmm;
      setLocalProgress('poseProgressFill', 100 * (k + 1) / deltaPoses.length);
      if ((k % 8) === 0) await sleep(0);
      const implantWF = sampleImplant(implantEntry.data, grid.XWorld || grid.X, grid.YWorld || grid.Y, N, cfg.sign, cfg.scale, pose, { syntheticToric: syntheticToric });
      const poseCov = computeFiniteCoverage(implantWF, grid.mask);
      if (poseCov.pct < 99.5) { skippedCount++; continue; }
      const field = _buildRobustnessRayBundleField({
        cfg:cfg, grid:grid, corneaOPD:corneaResult.opl_um, implantOPD:implantWF,
        ELP_mm:testedELPmm, ELPSource:opticalELP.source + (deltaELPmm ? ' + axial robustness shift' : ''),
        landingCache:landingCache, pupilDiam:pupilDiam
      });
      if (!field || !field.ok) {
        skippedCount++;
        const why = (field && field.reason) || 'unknown_ray_bundle_failure';
        skippedReasons[why] = (skippedReasons[why] || 0) + 1;
        continue;
      }
      const fieldGrid = Object.assign({}, grid, {
        X:field.XLocal || field.X, Y:field.YLocal || field.Y, mask:field.mask,
        XWorld:field.XWorld || field.X, YWorld:field.YWorld || field.Y,
        apertureCx:field.beamCenterWorld_mm && field.beamCenterWorld_mm.x,
        apertureCy:field.beamCenterWorld_mm && field.beamCenterWorld_mm.y,
        worldCoordinatesAuthoritative:true, apertureOffsetConsumed:true
      });
      const fieldN = fieldGrid.X.length;
      const fieldFit = fitPistonTiltDefocus(field.W_um, fieldGrid.X, fieldGrid.Y, fieldGrid.mask, fieldN);
      const fieldResidual = fieldN === N ? residual : new Float64Array(fieldN);
      for (let i = 0; i < fieldN; i++) fieldResidual[i] = field.W_um[i] - fieldFit.fit[i];
      const fieldApod = buildSCEApod(fieldGrid, cfg);
      const fieldSupport = prepareOpticsSupport(fieldGrid, cfg, fieldApod, opticsWS);
      const m = computeDistanceMetrics(fieldResidual, fieldGrid, cfg, opticsWS, fieldSupport.psfDL, fieldApod, fieldSupport);
      rows.push({
        deltaDecXmm: deltaPose.decXmm, deltaDecYmm: deltaPose.decYmm,
        deltaTiltXdeg: deltaPose.tiltXdeg, deltaTiltYdeg: deltaPose.tiltYdeg,
        deltaELPmm: deltaELPmm, opticalELPmm: testedELPmm,
        decXmm: pose.decXmm, decYmm: pose.decYmm, rotDeg: pose.rotDeg,
        tiltXdeg: pose.tiltXdeg, tiltYdeg: pose.tiltYdeg,
        strehl: m.strehl, mtf20: m.mtf20, mtf50: m.mtf50, mtf100: m.mtf100, mtfa: m.mtfa, vsotf: m.vsotf,
        ee20: m.ee20, ee50: m.ee50, haloRatio: m.haloRatio_25_150, _tag: deltaPose._tag || 'grid' });
    }
    if (!rows.length) { notifyError('All pose combinations were skipped. The posed pupil probably exits the measured implant map.'); return; }
    const summary = {
      strehl: summariseNumericArray(rows.map(r => r.strehl)),
      mtf50: summariseNumericArray(rows.map(r => r.mtf50)),
      mtfa: summariseNumericArray(rows.map(r => r.mtfa)),
      vsotf: summariseNumericArray(rows.map(r => r.vsotf)),
      ee20: summariseNumericArray(rows.map(r => r.ee20)),
      haloRatio: summariseNumericArray(rows.map(r => r.haloRatio)),
    };
    const nominal = rows.find(function(r) {
      return Math.abs(r.deltaDecXmm || 0) < 1e-6 &&
             Math.abs(r.deltaDecYmm || 0) < 1e-6 &&
             Math.abs(r.deltaTiltXdeg || 0) < 1e-6 &&
             Math.abs(r.deltaTiltYdeg || 0) < 1e-6 &&
             Math.abs(r.deltaELPmm || 0) < 1e-6;
    }) || null;
    const sorted = rows.slice().sort((a, b) => (b.mtf50 - a.mtf50) || (b.strehl - a.strehl));
    const best = sorted[0] || null;
    const worst = sorted[sorted.length - 1] || null;
    APP.appState.iolPoseAnalysis = { pupilDiam, rows, summary, nominal, best, worst,
      skippedCount, skippedReasons, implantName: implantEntry.name, corneaModel: cfg.corneaModel,
      syntheticToric, basePose: basePose, physiologicEnabled: getPhysiologicPoseConfig().enabled,
      nominalOpticalELPmm:opticalELP.ELP_mm, elpSource:opticalELP.source,
      maxAxialMm:maxAxialMm, propagationMethod:'iol_plane_raybundle',
      iolRepresentation:'transmitted_opd_thin_phase_screen_at_optical_elp' };
    renderIOLPoseDistanceSummary(APP.appState.iolPoseAnalysis);
    if (typeof log === 'function') {
      log('IOL position robustness analysis completed.');
      if (syntheticToric.enabled && syntheticToric.info) log('  Synthetic toric added to IOL: ' + syntheticToric.info.implantMag.toFixed(3) + ' um @ ' + syntheticToric.info.designAxisDeg.toFixed(1) + ' deg');
      log('  Valid poses: ' + rows.length + ' / ' + deltaPoses.length);
      if (best) log('  Best pose: ' + formatPoseShort(best) + ' | MTF50=' + best.mtf50.toFixed(4) + ' Strehl=' + best.strehl.toFixed(4));
      if (worst) log('  Worst pose: ' + formatPoseShort(worst) + ' | MTF50=' + worst.mtf50.toFixed(4) + ' Strehl=' + worst.strehl.toFixed(4));
    }
  } catch (err) {
    if (err && err.message === '__ABORT__') {
      // cancelled by user — silent
    } else {
      console.error(err);
      notifyError('IOL position analysis failed: ' + (err && err.message ? err.message : err));
    }
  } finally {
    if (btn) btn.classList.remove('disabled');
  }
}

var _poseRunning = false;
function launchIOLPoseDistanceAnalysis() {
  if (_poseRunning) return;
  _poseRunning = true;
  clearAbort();
  enterComputingState('btnIOLPoseLabel', 'btnIOLPoseCancel', 'btnIOLPoseWrap', 'Computing\u2026');
  // Run analysis (no longer auto-switches to Centration tab — inline summary shows first)
  runIOLPositionDistanceAnalysis().catch(function(err) {
    if (err && err.message === '__ABORT__') { setLocalProgress('poseProgressFill', 0); }
    else throw err;
  }).finally(function() {
    _poseRunning = false; clearAbort();
    exitComputingState('btnIOLPoseLabel', 'btnIOLPoseCancel', 'btnIOLPoseWrap');
  });
}
if (typeof on === 'function') {
  on('btnIOLPoseCancel', 'click', function(e) {
    e.stopPropagation(); if (_poseRunning) requestAbort();
  });
}
