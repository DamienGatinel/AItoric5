// src/analysis/toricBenefit.js
//
// TORIC BENEFIT ANALYSIS - analyse clinique extraite de src/app-monolith.js.
// 12 fonctions.
//
// Refs APP : ['APP.appState', 'APP.uiState']... (2 total)
// Refs DOM : ['document.createElement', 'document.getElementById', 'document.querySelector']... (4 total)
//
// Extrait sans modification de code.

// ============================================================
//  TORIC BENEFIT ANALYSIS
// ============================================================
// ============================================================
// TORIC BENEFIT ANALYSIS - EXTRACTED SUB-FUNCTIONS
// ============================================================

function buildToricTFPlotTraces(tfBase, tfToric) {
  var tfData = [
    {
      name: 'Uncorrected - MTF50',
      x: tfBase.tfRows.map(r => r.vergence),
      y: tfBase.tfRows.map(r => r.mtf50),
      type: 'scatter',
      mode: 'lines',
      line: { color: '#ff7f0e', width: 2, dash: 'dash' }
    },
    {
      name: 'w/o corneal toricity - MTF50',
      x: tfToric.tfRows.map(r => r.vergence),
      y: tfToric.tfRows.map(r => r.mtf50),
      type: 'scatter',
      mode: 'lines+markers',
      line: { color: '#2ca02c', width: 2 },
      marker: { symbol: 'triangle-up', size: 6, color: '#2ca02c' },
      text: tfToric.tfRows.map(() => 'T')
    },
    {
      name: 'Uncorrected - Strehl',
      x: tfBase.tfRows.map(r => r.vergence),
      y: tfBase.tfRows.map(r => r.strehl),
      type: 'scatter',
      mode: 'lines',
      line: { color: '#ff7f0e', width: 1.5, dash: 'dot' }
    },
    {
      name: 'w/o corneal toricity - Strehl',
      x: tfToric.tfRows.map(r => r.vergence),
      y: tfToric.tfRows.map(r => r.strehl),
      type: 'scatter',
      mode: 'lines+markers',
      line: { color: '#2ca02c', width: 1.5, dash: 'dash' },
      marker: { symbol: 'triangle-up', size: 5, color: '#2ca02c' }
    }
  ];

  var tfLayout = {
    title: 'Through-Focus Comparison: Uncorrected vs Toric',
    xaxis: { title: 'Object vergence (D)', autorange: 'reversed' },
    yaxis: { title: 'Value' },
    hovermode: 'closest',
    margin: { l: 60, r: 40, t: 40, b: 40 }
  };

  return { data: tfData, layout: tfLayout };
}

function computeToricAnalysisMetrics(tfBase, tfToric) {
  var dof50_base = depthOfFocus(tfBase.tfRows, 'mtf50', 0.5);
  var dof80_base = depthOfFocus(tfBase.tfRows, 'mtf50', 0.8);
  var auc50_base = tfAUC(tfBase.tfRows, 'mtf50');
  var dof50_toric = depthOfFocus(tfToric.tfRows, 'mtf50', 0.5);
  var dof80_toric = depthOfFocus(tfToric.tfRows, 'mtf50', 0.8);
  var auc50_toric = tfAUC(tfToric.tfRows, 'mtf50');

  var strehlBase = tfBase.tfRows[tfBase.distIdx].strehl;
  var strehlToric = tfToric.tfRows[tfToric.distIdx].strehl;
  var strehlGain = strehlToric - strehlBase;
  var strehlGainPct = (strehlGain / strehlBase) * 100;

  return {
    dof50_base: dof50_base, dof80_base: dof80_base, auc50_base: auc50_base,
    dof50_toric: dof50_toric, dof80_toric: dof80_toric, auc50_toric: auc50_toric,
    strehlBase: strehlBase, strehlToric: strehlToric, strehlGain: strehlGain, strehlGainPct: strehlGainPct
  };
}

function buildToricMetricsTableHTML(vaBase, vaToric, linesGained, metrics) {
  var vaGainColor = linesGained >= 1.0 ? '#10b981' : linesGained >= 0.5 ? '#d97706' : '#6b7280';
  var metricsHtml = `
    <table style="width:100%; border-collapse:collapse; font-size:0.9em; margin-bottom:16px;">
      <thead style="background:#e8e8e8;">
        <tr style="border:1px solid #ccc;">
          <th style="padding:8px; text-align:left; border:1px solid #ccc;">Metric</th>
          <th style="padding:8px; text-align:center; border:1px solid #ccc;">Uncorrected</th>
          <th style="padding:8px; text-align:center; border:1px solid #ccc;">Toric</th>
          <th style="padding:8px; text-align:center; border:1px solid #ccc;">Gain/Change</th>
        </tr>
      </thead>
      <tbody>
        <tr style="border:1px solid #ccc; background:#f0f7ff;">
          <td style="padding:8px; border:1px solid #ccc;"><strong>Estimated VA</strong></td>
          <td style="padding:8px; text-align:center; border:1px solid #ccc;">${vaBase.snellen} (${vaBase.logMAR.toFixed(2)} logMAR)</td>
          <td style="padding:8px; text-align:center; border:1px solid #ccc;">${vaToric.snellen} (${vaToric.logMAR.toFixed(2)} logMAR)</td>
          <td style="padding:8px; text-align:center; border:1px solid #ccc; font-weight:600; color:${vaGainColor};">${linesGained >= 0 ? '+' : ''}${linesGained.toFixed(1)} line${Math.abs(linesGained) !== 1 ? 's' : ''}</td>
        </tr>
        <tr style="border:1px solid #ccc;">
          <td style="padding:8px; border:1px solid #ccc;"><strong>Distance Strehl</strong></td>
          <td style="padding:8px; text-align:center; border:1px solid #ccc;">${metrics.strehlBase.toFixed(4)}</td>
          <td style="padding:8px; text-align:center; border:1px solid #ccc;">${metrics.strehlToric.toFixed(4)}</td>
          <td style="padding:8px; text-align:center; border:1px solid #ccc; color:${metrics.strehlGain > 0 ? '#10b981' : '#ef4444'};">${metrics.strehlGain > 0 ? '+' : ''}${metrics.strehlGain.toFixed(4)} (${metrics.strehlGainPct > 0 ? '+' : ''}${metrics.strehlGainPct.toFixed(1)}%)</td>
        </tr>
        <tr style="border:1px solid #ccc;">
          <td style="padding:8px; border:1px solid #ccc;"><strong>DOF 50% (MTF50)</strong></td>
          <td style="padding:8px; text-align:center; border:1px solid #ccc;">${metrics.dof50_base.toFixed(2)} D</td>
          <td style="padding:8px; text-align:center; border:1px solid #ccc;">${metrics.dof50_toric.toFixed(2)} D</td>
          <td style="padding:8px; text-align:center; border:1px solid #ccc;">${(metrics.dof50_toric - metrics.dof50_base).toFixed(2)} D</td>
        </tr>
        <tr style="border:1px solid #ccc;">
          <td style="padding:8px; border:1px solid #ccc;"><strong>DOF 80% (MTF50)</strong></td>
          <td style="padding:8px; text-align:center; border:1px solid #ccc;">${metrics.dof80_base.toFixed(2)} D</td>
          <td style="padding:8px; text-align:center; border:1px solid #ccc;">${metrics.dof80_toric.toFixed(2)} D</td>
          <td style="padding:8px; text-align:center; border:1px solid #ccc;">${(metrics.dof80_toric - metrics.dof80_base).toFixed(2)} D</td>
        </tr>
        <tr style="border:1px solid #ccc;">
          <td style="padding:8px; border:1px solid #ccc;"><strong>AUC (MTF50)</strong></td>
          <td style="padding:8px; text-align:center; border:1px solid #ccc;">${metrics.auc50_base.toFixed(4)}</td>
          <td style="padding:8px; text-align:center; border:1px solid #ccc;">${metrics.auc50_toric.toFixed(4)}</td>
          <td style="padding:8px; text-align:center; border:1px solid #ccc;">${(metrics.auc50_toric - metrics.auc50_base).toFixed(4)}</td>
        </tr>
      </tbody>
    </table>
  `;
  return metricsHtml;
}

function buildToricConclusionHTML(astigCylD, linesGained, steepAxisDeg, correctionFrac, axisMisalign, astigRMS, vaBase, vaToric, metrics) {
  var cylAboveThreshold = astigCylD >= 0.75;
  var conclusion, concColor;
  if (cylAboveThreshold && linesGained >= 1.0) {
    conclusion = 'Corneal astigmatism is above 0.75 D. With toric correction, the predicted gain is <strong>' + (linesGained >= 0 ? '+' : '') + linesGained.toFixed(1) + ' line' + (Math.abs(linesGained) !== 1 ? 's' : '') + '</strong> of visual acuity.';
    concColor = '#10b981';
  } else if (cylAboveThreshold && linesGained >= 0.5) {
    conclusion = 'Corneal astigmatism is above 0.75 D. With toric correction, the predicted gain is <strong>' + (linesGained >= 0 ? '+' : '') + linesGained.toFixed(1) + ' line' + (Math.abs(linesGained) !== 1 ? 's' : '') + '</strong>, which is less than 1 full line. Other factors (patient expectations, HOA profile) may influence the clinical relevance of this correction.';
    concColor = '#d97706';
  } else if (!cylAboveThreshold) {
    conclusion = 'Corneal astigmatism is below 0.75 D (' + astigCylD.toFixed(2) + ' D). The predicted VA gain with toric correction is <strong>' + (linesGained >= 0 ? '+' : '') + linesGained.toFixed(1) + ' line' + (Math.abs(linesGained) !== 1 ? 's' : '') + '</strong>.';
    concColor = '#6b7280';
  } else {
    conclusion = 'Despite ' + astigCylD.toFixed(2) + ' D of corneal cylinder, the predicted VA gain with toric correction is only <strong>' + (linesGained >= 0 ? '+' : '') + linesGained.toFixed(1) + ' line' + (Math.abs(linesGained) !== 1 ? 's' : '') + '</strong>. Higher-order aberrations or other factors may limit the optical benefit.';
    concColor = '#d97706';
  }

  var axisText = Number.isFinite(steepAxisDeg) ? ' @ <strong>' + steepAxisDeg.toFixed(0) + '°</strong> (steep axis)' : '';
  var reportHtml = `
    <p><strong>Toric Benefit Analysis</strong></p>
    <p>Corneal astigmatism: <strong>${astigCylD.toFixed(2)} D</strong> (Z2±2 RMS = ${astigRMS.toFixed(3)} µm)${axisText}.</p>
    <p>Correction: ${(correctionFrac * 100).toFixed(0)}% cylinder correction, ${axisMisalign.toFixed(1)}° axis misalignment.</p>
    <p><strong>Estimated VA:</strong> ${vaBase.snellen} \u2192 ${vaToric.snellen} (<strong>${linesGained >= 0 ? '+' : ''}${linesGained.toFixed(1)} line${Math.abs(linesGained) !== 1 ? 's' : ''}</strong>).</p>
    <p><strong>Distance Strehl:</strong> ${metrics.strehlBase.toFixed(4)} \u2192 ${metrics.strehlToric.toFixed(4)} (${metrics.strehlGain > 0 ? '+' : ''}${metrics.strehlGainPct.toFixed(1)}%).</p>
    <p style="margin-top:12px;padding:10px 14px;border-radius:6px;border-left:4px solid ${concColor};background:${concColor}11;"><strong style="color:${concColor};">Conclusion:</strong> ${conclusion}</p>
  `;
  return { reportHtml: reportHtml, conclusion: conclusion, concColor: concColor };
}

function updateToricInlineSummary(vaBase, vaToric, linesGained, vaGainColor, strehlBase, strehlToric, strehlGainPct, astigCylD, steepAxisDeg) {
  var inlineSummary = /** @type {HTMLElement|null} */ (document.getElementById('toricInlineSummary'));
  var inlineReport = /** @type {HTMLElement|null} */ (document.getElementById('toricInlineReport'));
  if (inlineSummary && inlineReport) {
    var vaGainSign = linesGained >= 0 ? '+' : '';
    var vaGainTxt = vaGainSign + linesGained.toFixed(1) + ' line' + (Math.abs(linesGained) !== 1 ? 's' : '');
    var strehlGainSign = strehlBase > 0 ? (strehlToric - strehlBase > 0 ? '+' : '') : '+';
    var inlineHtml = '<div style="font-weight:700; color:#0f3460; margin-bottom:6px;">Summary</div>';
    inlineHtml += '<div><strong>Uncorrected:</strong> VA ' + vaBase.snellen + ' (' + vaBase.logMAR.toFixed(2) + ' logMAR), Strehl ' + strehlBase.toFixed(3) + '</div>';
    inlineHtml += '<div><strong>Toric:</strong> VA ' + vaToric.snellen + ' (' + vaToric.logMAR.toFixed(2) + ' logMAR), Strehl ' + strehlToric.toFixed(3) + '</div>';
    inlineHtml += '<div style="margin-top:6px; padding:6px 10px; border-radius:5px; border-left:3px solid ' + vaGainColor + '; background:' + vaGainColor + '11;">';
    inlineHtml += '<strong>VA gain:</strong> <span style="color:' + vaGainColor + '; font-weight:700;">' + vaGainTxt + '</span>';
    inlineHtml += ' &nbsp;|&nbsp; <strong>Strehl:</strong> ' + strehlGainSign + (strehlToric - strehlBase).toFixed(3) + ' (' + strehlGainPct.toFixed(1) + '%)';
    inlineHtml += '</div>';
    inlineHtml += '<div style="margin-top:4px; font-size:0.9em; color:#666;">Cylinder <span style="color:#888;">(at corneal plane)</span>: ' + astigCylD.toFixed(2) + ' D' + (Number.isFinite(steepAxisDeg) ? ' @ ' + steepAxisDeg.toFixed(0) + '° steep' : '') + '</div>';
    (/** @type {HTMLElement} */ (inlineReport)).innerHTML = inlineHtml;
    (/** @type {HTMLElement} */ (inlineSummary)).style.display = 'block';
  }
}

async function runToricBenefitAnalysis() {
  if (isMultiImplantMode()) { warnMultiImplantMode('Toric Benefit Analysis'); return; }
  const store = APP.appState.pentacam;
  if (!store || (!store.elevation && !store.wavefront)) {
    notifyError('No corneal data loaded');
    return;
  }

  const axisMisalign = parseFloatSafe(inputEl('toricAxisMisalign').value, 0);
  const correctionFrac = parseFloatSafe(inputEl('toricCorrectionFrac').value, 100) / 100;
  const pupilDiam = parseFloatSafe(inputEl('toricPupilDiam').value, 4.0);

  // Get config from main UI (unified via readRuntimeConfig)
  const cfg = readRuntimeConfig();

  // Get implant (use single implant mode)
  const implantSelector = selectEl('cfgSingleImplantSelect');
  let implantData = null;
  if (store.implants && store.implants.length > 0) {
    if (implantSelector && implantSelector.value) {
      implantData = store.implants.find(imp => imp.id === implantSelector.value);
    }
    if (!implantData) implantData = store.implants[0];
  }
  if (!implantData) {
    notifyError('No implant available. Load an implant first.');
    return;
  }

  var focusRefA3 = NaN;
  var focusRefInfo = null;

  if (fixedDefocusEnabled(cfg)) {
    try {
      focusRefInfo = estimateBaselineReferenceDefocusA3(implantData, cfg);
      focusRefA3 = focusRefInfo.a3;
      log(
        '[TORIC] Fixed retinal focus plane: reference pupil ' +
        focusRefInfo.pupilMm.toFixed(1) + ' mm, a3=' +
        focusRefInfo.a3.toFixed(4) + ' µm/mm²'
      );
    } catch (e) {
      focusRefA3 = NaN;
      log('[TORIC] WARNING: fixed-defocus mode disabled — ' + (e && e.message ? e.message : e));
    }
  }

  setLocalProgress('toricProgressFill', 5);
  await sleep(0);

  const grid = buildPupilGrid(pupilDiam, cfg.gridN);
  const N = cfg.gridN * cfg.gridN;

  // Build cornea OPD
  ensureBestWavefrontSelected(grid);
  let corneaResult = getCurrentCorneaResult(grid, cfg);
  if (window.siaModel && typeof window.siaModel.applySiaToCorneaResultFromDOM === 'function') {
    corneaResult = window.siaModel.applySiaToCorneaResultFromDOM(corneaResult, grid, {});
  }
  if (corneaResult.warning) log('WARNING: ' + corneaResult.warning);
  if (!hasFiniteCornealOPD(corneaResult.opl_um, grid.mask)) {
    notifyError('Invalid corneal OPD');
    return;
  }

  // Sample implant (with optional IOL pose from step 6)
  const simPoseEff = getEffectivePose(APP.uiState.selectedSimPose);
  const simPose = hasNonZeroIOLPose(simPoseEff) ? simPoseEff : null;
  const implantWF = sampleImplant(implantData.data, grid.X, grid.Y, N, cfg.sign, cfg.scale, simPose);
  var toricImplantCov = computeFiniteCoverage(implantWF, grid.mask);
  if (toricImplantCov.pct < 99.5) {
    notifyError('Implant coverage insufficient for this pupil: ' + toricImplantCov.pct.toFixed(1) + '% (' + toricImplantCov.finite + '/' + toricImplantCov.inside + ' valid points)');
    return;
  }

  // Base case: uncorrected.  Route through the canonical residual-case
  // simulator so Toric Benefit uses the same cornea→IOL propagation, tighter
  // mask, SCE apodisation, PSF support and polychromatic path as Run
  // Simulations.  The old code built cornea+IOL directly on the original
  // grid, which could make Toric Benefit previews disagree with Toric
  // Optimizer and Run Simulations when propagation was enabled.
  setLocalProgress('toricProgressFill', 10);
  const toricApod = buildSCEApod(grid, cfg);
  const toricWS = createFFTWorkspace(cfg.gridN, cfg.padFactor);
  const opticsSupport = prepareOpticsSupport(grid, cfg, toricApod, toricWS);
  const nPadded = opticsSupport.m;
  const dxRetMm = opticsSupport.dxRetMm;
  const psfDL = opticsSupport.psfDL;

  const vergences = [];
  for (let v = cfg.vergMax; v >= cfg.vergMin - 0.5 * cfg.vergStep; v -= cfg.vergStep)
    vergences.push(Math.round(v * 100) / 100);

  const vergCache = null;

  const simBase = await simulateResidualCase(
    corneaResult.opl_um, implantWF, grid, cfg, vergences, vergCache,
    psfDL, dxRetMm, nPadded, null, toricWS, toricApod, opticsSupport, focusRefA3
  );
  if (!simBase || simBase.blocked) {
    notifyError('Toric Benefit blocked by cornea→IOL propagation: ' + (simBase && simBase.blockedReason ? simBase.blockedReason : 'unknown'));
    return;
  }
  const residual_base = simBase.residual;
  const tfBase = { tfRows: simBase.tfRows, bestIdx: simBase.bestIdx, distIdx: simBase.distIdx };

  // Toric-corrected case: remove corneal Z2±2 at the cornea plane, THEN route
  // that corrected cornea through the same simulator as the base case.
  setLocalProgress('toricProgressFill', 50);
  const astigResult = removeCornealAstigmatismWithUncertainty(
    corneaResult.opl_um, grid.X, grid.Y, grid.mask, N, pupilDiam / 2, correctionFrac, 0, axisMisalign
  );
  const simToric = await simulateResidualCase(
    astigResult.corrected, implantWF, grid, cfg, vergences, vergCache,
    psfDL, dxRetMm, nPadded, null, toricWS, toricApod, opticsSupport, focusRefA3
  );
  if (!simToric || simToric.blocked) {
    notifyError('Toric-corrected case blocked by cornea→IOL propagation: ' + (simToric && simToric.blockedReason ? simToric.blockedReason : 'unknown'));
    return;
  }
  const residual_toric = simToric.residual;
  const tfToric = { tfRows: simToric.tfRows, bestIdx: simToric.bestIdx, distIdx: simToric.distIdx };

  const gridBase = simBase.gridUsed || grid;
  const gridToric = simToric.gridUsed || grid;
  const supportBase = simBase.opticsSupportUsed || opticsSupport;
  const supportToric = simToric.opticsSupportUsed || opticsSupport;
  const apodBase = simBase.apodUsed || toricApod;
  const apodToric = simToric.apodUsed || toricApod;
  const nPaddedBase = simBase.nPaddedUsed || nPadded;
  const nPaddedToric = simToric.nPaddedUsed || nPadded;
  const dxRetMmBase = simBase.dxRetMmUsed || dxRetMm;
  const dxRetMmToric = simToric.dxRetMmUsed || dxRetMm;

  setLocalProgress('toricProgressFill', 90);
  await sleep(0);

  // Show results area
  var toricArea = /** @type {HTMLElement|null} */ (document.getElementById('toricResultsArea'));
  if (toricArea) toricArea.style.display = 'block';

  // Compute astigmatism RMS
  let astigSumSq = 0, astigN = 0;
  for (let i = 0; i < N; i++) if (grid.mask[i]) { astigSumSq += astigResult.astig[i] * astigResult.astig[i]; astigN++; }
  const astigRMS = Math.sqrt(astigSumSq / (astigN || 1));

  // Convert astigmatism Zernike coefficients to clinical cylinder in diopters
  // Cylinder (D) = 4√6 × mag / r² where mag = √(c_{-2}² + c_{+2}²), r = pupil radius in mm
  const astigMagUm = astigResult.astigInfo ? astigResult.astigInfo.originalMag : Math.hypot(astigResult.coeffs ? astigResult.coeffs[0] : 0, astigResult.coeffs ? astigResult.coeffs[1] : 0);
  const astigCylD = 4 * Math.sqrt(6) * astigMagUm / (pupilDiam / 2 * pupilDiam / 2);
  const astigAxisDeg = astigResult.astigInfo ? astigResult.astigInfo.originalAxisDeg : NaN;

  // Distance focus indices
  const distIdx_base = tfBase.distIdx;
  const distIdx_toric = tfToric.distIdx;

  // Compute VA from MTFa at distance focus for both cases
  const vaBase = predictVAfromMTFa(tfBase.tfRows[distIdx_base].mtfa);
  const vaToric = predictVAfromMTFa(tfToric.tfRows[distIdx_toric].mtfa);
  const logMARgain = vaBase.logMAR - vaToric.logMAR; // positive = improvement
  const linesGained = logMARgain / 0.10; // 1 line = 0.1 logMAR

  // Plot through-focus — toric = solid, uncorrected = dashed
  const tfPlot = buildToricTFPlotTraces(tfBase, tfToric);
  _safePlot('toricTFPlot', tfPlot.data, tfPlot.layout, { responsive: true });

  // Compute metrics
  const metrics = computeToricAnalysisMetrics(tfBase, tfToric);

  // PSF and optotype rendering at distance focus — unified pipeline
  const _toricBufsBase = {
    r2: precomputeR2(gridBase.X, gridBase.Y, N), W: new Float64Array(N),
    psfPoly: new Float64Array(nPaddedBase * nPaddedBase), tmpResamp: new Float64Array(nPaddedBase * nPaddedBase)
  };
  const _toricBufsToric = {
    r2: precomputeR2(gridToric.X, gridToric.Y, N), W: new Float64Array(N),
    psfPoly: new Float64Array(nPaddedToric * nPaddedToric), tmpResamp: new Float64Array(nPaddedToric * nPaddedToric)
  };
  const psfDist_base = computePSFAtVergenceCopy(residual_base, gridBase, cfg, vergences[distIdx_base], supportBase, toricWS, apodBase, _toricBufsBase);
  const psfDist_toric = computePSFAtVergenceCopy(residual_toric, gridToric, cfg, vergences[distIdx_toric], supportToric, toricWS, apodToric, _toricBufsToric);

  // Vergence-aware PSF providers (used by near/intermediate previews)
  const psfProviderBase = makePreviewPSFProvider(residual_base, gridBase, cfg, supportBase, toricWS, apodBase);
  const psfProviderToric = makePreviewPSFProvider(residual_toric, gridToric, cfg, supportToric, toricWS, apodToric);

  // Draw PSFs and optical previews (detailed tab).  The display label remains
  // "retinal" for the PSF itself; optotype previews are perceived-orientation
  // unless #cfgPreviewPerceived is explicitly disabled.
  const canvW = 200, canvH = 200;
  drawPSFCanvas('toricPSFBase', psfDist_base, nPaddedBase, dxRetMmBase, canvW, canvH);
  drawPSFCanvas('toricPSFToric', psfDist_toric, nPaddedToric, dxRetMmToric, canvW, canvH);

  // Unified optical preview (FFT pipeline, shared scale) — supports multi-stimulus
  var _toricPreviewMode = (document.getElementById('cfgPreviewStimulus') || {}).value || 'letters';
  var _toricPreviewOn = (typeof shouldRenderPreview === 'function')
    ? shouldRenderPreview()
    : (_toricPreviewMode !== 'off');
  if (_toricPreviewOn) {
    drawPairedPreview(
      'toricOptotypeBase', 'toricOptotypeToric',
      psfDist_base, psfDist_toric, nPaddedBase, cfg, dxRetMmBase,
      _toricPreviewMode, canvW, canvH,
      psfProviderBase, psfProviderToric, 0.0,
      { mB: nPaddedToric, dxRetMmB: dxRetMmToric }
    );
    drawPairedPreview(
      'toricInlineOptBase', 'toricInlineOptToric',
      psfDist_base, psfDist_toric, nPaddedBase, cfg, dxRetMmBase,
      _toricPreviewMode, 100, 100,
      psfProviderBase, psfProviderToric, 0.0,
      { mB: nPaddedToric, dxRetMmB: dxRetMmToric }
    );
  } else {
    ['toricOptotypeBase','toricOptotypeToric','toricInlineOptBase','toricInlineOptToric'].forEach(function(id) {
      var el = document.getElementById(id); if (el) el.innerHTML = '<span style="color:#aaa;font-size:0.8em;">Preview off</span>';
    });
  }

  // Metrics table
  const vaGainColor = linesGained >= 1.0 ? '#10b981' : linesGained >= 0.5 ? '#d97706' : '#6b7280';
  const metricsHtml = buildToricMetricsTableHTML(vaBase, vaToric, linesGained, metrics);
  (/** @type {HTMLElement} */ (mustGetEl('toricMetricsTable'))).innerHTML = metricsHtml;

  // Generate report — neutral conclusion (no recommendation)
  const steepAxisDeg = Number.isFinite(astigAxisDeg) ? ((astigAxisDeg + 90) % 180) : NaN;
  const toricReportData = buildToricConclusionHTML(astigCylD, linesGained, steepAxisDeg, correctionFrac, axisMisalign, astigRMS, vaBase, vaToric, metrics);
  (/** @type {HTMLElement} */ (mustGetEl('toricReport'))).innerHTML = toricReportData.reportHtml;
  const conclusion = toricReportData.conclusion;
  const concColor = toricReportData.concColor;

  // Populate inline compact summary in step 4 box
  updateToricInlineSummary(vaBase, vaToric, linesGained, vaGainColor, metrics.strehlBase, metrics.strehlToric, metrics.strehlGainPct, astigCylD, steepAxisDeg);

  // Store results for Gatinel Report
  APP.appState.toricBenefit = {
    implantName: implantData.name, pupilDiam: pupilDiam,
    astigCylD: astigCylD, astigAxisDeg: astigAxisDeg, steepAxisDeg: steepAxisDeg,
    correctionFrac: correctionFrac, axisMisalign: axisMisalign,
    vaBase: vaBase, vaToric: vaToric, linesGained: linesGained,
    strehlBase: metrics.strehlBase, strehlToric: metrics.strehlToric, strehlGainPct: metrics.strehlGainPct,
    dof50_base: metrics.dof50_base, dof50_toric: metrics.dof50_toric,
    auc50_base: metrics.auc50_base, auc50_toric: metrics.auc50_toric,
    conclusion: conclusion, concColor: concColor
  };

  // ─────── STASH CONTEXT FOR OPT-IN MAX-OPT-Q TRIGGER ───────
  // The user can now opt into running the Toric Tolerance analysis via a
  // dedicated button in the inline summary (see _initToricToleranceTrigger). We keep
  // the heavy Min-WF-RMS context around so the button doesn't need to recompute it.
  APP.appState.toricBenefit = APP.appState.toricBenefit || {};
  APP.appState.toricBenefit._lastCtx = {
    corneaOPD: corneaResult.opl_um, implantWF: implantWF, grid: gridBase, rawGrid: grid, N: N,
    cfg: cfg, pupilDiam: pupilDiam,
    opticsSupport: supportBase, sharedWS: toricWS, apod: apodBase,
    vergences: vergences, vergCache: vergCache, psfDL: simBase.psfDLUsed || psfDL,
    dxRetMm: dxRetMmBase, nPadded: nPaddedBase,
    dxRetMmToric: dxRetMmToric, nPaddedToric: nPaddedToric,
    tfBase: tfBase,
    residual_base: residual_base, vaBase: vaBase, vaToric: vaToric,
    strehlBaseRef: metrics.strehlBase, strehlToricRef: metrics.strehlToric,
    linesGainedRef: linesGained,
    focusRefA3: focusRefA3,
    focusRefInfo: focusRefInfo,
    // Recommended (nominal) toric pose — used by the Toric Tolerance analysis
    nominalAstigCylD: astigCylD,            // corneal-plane cylinder magnitude (D)
    nominalAstigAxisDeg: astigAxisDeg,      // Zernike astig axis (= internal convention used by toric basis)
    nominalSteepAxisDeg: steepAxisDeg       // axis displayed to clinicians (steep meridian)
  };
  // Reset any previous Tolerance compact result / detailed panel
  var _mqCompact = document.getElementById('toricToleranceCompactResult');
  if (_mqCompact) _mqCompact.innerHTML = '';
  var _mqDetailedPanel = document.getElementById('toricToleranceComparePanel');
  if (_mqDetailedPanel) _mqDetailedPanel.style.display = 'none';
  // Install the opt-in Tolerance trigger button (visible only if pupil is 3.0 or 4.5 mm)
  _initToricToleranceTrigger(pupilDiam);
  // Initialize Use-this radio from current cfgToricMode + attach confirm handler (once)
  _initToricUseThisBinding();

  setLocalProgress('toricProgressFill', 100);
  // Scroll to inline summary in step 4
  var inlineSumEl = /** @type {HTMLElement|null} */ (document.getElementById('toricInlineSummary'));
  if (inlineSumEl) setTimeout(function() { inlineSumEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }, 120);
  await new Promise(requestAnimationFrame);
  setLocalProgress('toricProgressFill', 0);
}

/**
 * Install the "Run toric tolerance" opt-in trigger button inside the inline
 * Toric Benefit summary (step 4 body). Only visible for pupils 3.0 and 4.5 mm.
 * Idempotent: reuses the existing button if present and updates its visibility.
 */
function _initToricToleranceTrigger(pupilDiam) {
  // R99 (AItoric 2026-05-30) : the cylinder × misalignment tolerance heatmap
  // is now produced inside the AItoric Optimizer (step 5 of the workflow),
  // which already explores the full (cyl, axis) phase space with pupil
  // sweep + robust alternative. Showing the same kind of tolerance widget
  // inside Toric Benefit duplicates the analysis and clutters the report.
  // We short-circuit the trigger creation when the AItoric flag is set in
  // index.html ; AIOLsci behavior is unchanged.
  if (typeof window !== 'undefined' && window.IS_AITORIC === true) return;
  console.log('[TORIC Tolerance] _initToricToleranceTrigger called with pupil=', pupilDiam);
  var inlineSum = /** @type {HTMLElement|null} */ (document.getElementById('toricInlineSummary'));
  if (!inlineSum) { console.warn('[TORIC Tolerance] toricInlineSummary not found'); return; }

  // Always remove any existing wrap from previous runs and re-create to avoid stale DOM.
  var staleWrap = document.getElementById('toricToleranceTriggerWrap');
  if (staleWrap && staleWrap.parentNode) {
    console.log('[TORIC Tolerance] removing stale wrap from previous run');
    staleWrap.parentNode.removeChild(staleWrap);
  }

  var wrap = document.createElement('div');
  {
    wrap.id = 'toricToleranceTriggerWrap';
    wrap.style.cssText = 'margin-top:10px; padding:12px 14px; background:#f0f6ff; border:1px dashed #b6cff5; border-radius:6px;';
    wrap.innerHTML =
      '<div style="font-size:0.82em; color:#0f3460; line-height:1.55; margin-bottom:8px;">' +
      '<strong>Toric cylinder &amp; orientation tolerance.</strong> The Min-WF-RMS calculation above yields the ' +
      '<strong>recommended corneal astigmatism to compensate</strong> — i.e. the cylinder magnitude and steep axis you ' +
      'would enter in a toric IOL calculator (PEARL DGS, Barrett, Kane, Holladay). In real life the available cylinder magnitudes ' +
      'are quantized (IOL companies offer T1, T2, T3… in steps of <strong>0.75 D at the IOL plane ≈ 0.5 D at the corneal plane</strong>) ' +
      'and the surgeon\u2019s axis alignment is never perfect. This analysis maps how the retinal image quality (Strehl) ' +
      'degrades when the implanted cylinder <strong>differs by ±ΔC</strong> from the recommended magnitude and/or is ' +
      '<strong>misaligned by ±Δθ</strong> from the recommended axis. The output is a (cylinder × misalignment) heat map plus ' +
      'the maximum error that still preserves the toric benefit (vs an equivalent non-toric IOL of the same model). ' +
      'Works only at 3.0 or 4.5 mm pupil. Takes about 10–30 s.' +
      '</div>' +

      // ─── Sliders ───
      '<div style="display:grid; grid-template-columns:1fr 1fr; gap:6px 14px; align-items:start; margin:8px 0 10px 0;">' +
        '<div>' +
          '<label style="font-size:0.8em; font-weight:600; color:#0f3460;">ΔC range (corneal plane) ' +
            '<span id="toricTolDCVal" style="color:#0f3460;">±1.0 D</span>' +
          '</label>' +
          '<input type="range" id="toricTolDC" min="0.5" max="3.0" step="0.5" value="1.0" style="width:100%;accent-color:#0f3460;">' +
          '<div style="font-size:0.7em; color:#666; margin-top:2px;">Step 0.5 D ≈ one toric IOL grade (T<sub>n</sub> → T<sub>n±1</sub>, ~0.75 D at IOL plane).</div>' +
        '</div>' +
        '<div>' +
          '<label style="font-size:0.8em; font-weight:600; color:#0f3460;">Δθ range (misalignment from recommended axis) ' +
            '<span id="toricTolDAxisVal" style="color:#0f3460;">±5°</span>' +
          '</label>' +
          '<input type="range" id="toricTolDAxis" min="2" max="20" step="1" value="5" style="width:100%;accent-color:#0f3460;">' +
          '<div style="font-size:0.7em; color:#666; margin-top:2px;">Δθ measured against the Min-WF-RMS recommended axis (zero = perfect alignment).</div>' +
        '</div>' +
      '</div>' +

      '<div style="display:flex; gap:14px; align-items:center; flex-wrap:wrap;">' +
      '<div id="btnToricRunToleranceWrap" class="secondary-run-wrap" style="display:inline-flex; align-items:center; gap:6px; cursor:pointer;" onclick="window._onToricToleranceTriggerClick && window._onToricToleranceTriggerClick(event);">' +
      '<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg" style="width:42px;height:42px;">' +
      '<circle class="aiol-glow" cx="50" cy="50" r="22" fill="none" stroke="#4a7fff" stroke-width="6" filter="url(#aiolGlow)" opacity="0.3"/>' +
      '<circle class="aiol-ring3" cx="50" cy="50" r="34" fill="none" stroke="#2563a8" stroke-width="1.3"/>' +
      '<circle class="aiol-ring1" cx="50" cy="50" r="22" fill="none" stroke="#4a90d9" stroke-width="1.8"/>' +
      '<circle class="aiol-main" cx="50" cy="50" r="15.5" fill="none" stroke="#0f3460" stroke-width="5"/>' +
      '<circle class="aiol-core" cx="50" cy="50" r="7.2" fill="none" stroke="url(#aiolCoreGrad)" stroke-width="4"/>' +
      '</svg>' +
      '<div class="secondary-label-area">' +
      '<span id="btnToricRunToleranceLabel" style="font-size:0.82em; font-weight:600; color:#0f3460; white-space:nowrap;">Run toric cyl &amp; orientation tolerance</span>' +
      '</div>' +
      '</div>' +
      '<div id="toricToleranceProgressBar" class="local-progress-bar" style="display:none; flex:1; max-width:160px; height:4px; background:#e8edf3; border-radius:2px; overflow:hidden;">' +
      '<div id="toricToleranceProgressFill" style="width:0%; height:100%; background:linear-gradient(90deg,#0f3460,#4a7fff); border-radius:2px; transition:width 0.15s linear;"></div>' +
      '</div>' +
      '<span id="btnToricRunToleranceStatus" style="font-size:0.76em; color:#0f3460;"></span>' +
      '</div>' +
      '<div id="toricToleranceCompactResult" style="margin-top:12px;"></div>';
    inlineSum.appendChild(wrap);

    // Wire slider value badges
    var _dcSlider = document.getElementById('toricTolDC');
    var _dcVal    = document.getElementById('toricTolDCVal');
    if (_dcSlider && _dcVal) {
      _dcSlider.addEventListener('input', function() {
        _dcVal.textContent = '±' + parseFloat(_dcSlider.value).toFixed(1) + ' D';
      });
    }
    var _daSlider = document.getElementById('toricTolDAxis');
    var _daVal    = document.getElementById('toricTolDAxisVal');
    if (_daSlider && _daVal) {
      _daSlider.addEventListener('input', function() {
        _daVal.textContent = '±' + parseInt(_daSlider.value, 10) + '°';
      });
    }
  }

  var pupilOK = (Math.abs(pupilDiam - 3.0) < 0.01 || Math.abs(pupilDiam - 4.5) < 0.01);
  wrap.style.display = pupilOK ? 'block' : 'none';

  var btnWrap = /** @type {HTMLElement|null} */ (document.getElementById('btnToricRunToleranceWrap'));
  console.log('[TORIC Tolerance] trigger button element:', btnWrap, '| pupil=', pupilDiam, '| visible=', pupilOK);

  // Install a globally-accessible click handler that the inline onclick references.
  // Using a global (rather than a closure passed to addEventListener) makes the wiring
  // immune to stale DOM nodes, duplicate IDs, and cache issues — the inline onclick
  // attribute is always present on every freshly rendered wrap.
  window._onToricToleranceTriggerClick = async function(ev) {
    try {
      console.log('[TORIC Tolerance] button clicked', ev && ev.type);
      var bw = document.getElementById('btnToricRunToleranceWrap');
      if (!bw) { console.warn('[TORIC Tolerance] click handler: btnWrap not found'); return; }
      if (bw.dataset.running === '1') { console.log('[TORIC Tolerance] already running, ignoring'); return; }
      var ctx = APP.appState.toricBenefit && APP.appState.toricBenefit._lastCtx;
      if (!ctx) { if (typeof notifyError === 'function') notifyError('Run the Toric Benefit Analysis first.'); return; }
      var statusEl = document.getElementById('btnToricRunToleranceStatus');
      var progressBar = document.getElementById('toricToleranceProgressBar');
      var progressFill = document.getElementById('toricToleranceProgressFill');
      bw.dataset.running = '1';
      bw.classList.add('running');
      bw.style.pointerEvents = 'none';
      if (progressBar) progressBar.style.display = 'block';
      if (progressFill) progressFill.style.width = '0%';
      if (statusEl) { statusEl.textContent = ''; statusEl.style.color = '#7c2d12'; }
      // Yield one frame so the progress bar is visible before we start crunching
      await new Promise(function(r) { requestAnimationFrame(function() { r(null); }); });
      try {
        // Read slider values (fall back to defaults if widgets not yet wired)
        var dcEl = document.getElementById('toricTolDC');
        var daEl = document.getElementById('toricTolDAxis');
        var dcRange = dcEl ? parseFloat(/** @type {HTMLInputElement} */ (dcEl).value) : 1.0;
        var daRange = daEl ? parseFloat(/** @type {HTMLInputElement} */ (daEl).value) : 5.0;
        await _runToricToleranceAnalysis(ctx, { dCRangeD: dcRange, dAxisRangeDeg: daRange });
        if (progressFill) progressFill.style.width = '100%';
        if (statusEl) { statusEl.textContent = '✓ Done'; statusEl.style.color = '#16a34a'; }
      } catch (e) {
        if (statusEl) { statusEl.textContent = '✗ Error: ' + (e && e.message ? e.message : e); statusEl.style.color = '#dc2626'; }
        if (typeof log === 'function') log('[TORIC Tolerance] ERROR: ' + (e && e.stack ? e.stack : e));
      } finally {
        bw.dataset.running = '0';
        bw.classList.remove('running');
        bw.style.pointerEvents = 'auto';
        setTimeout(function() {
          if (progressBar && bw.dataset.running !== '1') progressBar.style.display = 'none';
        }, 1500);
      }
    } catch (outer) {
      console.error('[TORIC Tolerance] click handler crashed:', outer);
    }
  };
}

/**
 * Toric cylinder & orientation TOLERANCE analysis (replaces the old Max-Optical-Quality
 * search). For the recommended Min-WF-RMS toric pose (C0, θ0), this routine sweeps a
 * (Δaxis × Δcyl) grid around (0,0), recomputes Strehl at each cell with the SAME selected
 * IOL, and produces:
 *   1) a heat map of Strehl (Δaxis × Δcyl) — center = nominal pose;
 *   2) the maximum axis misalignment alone (with C = C0) that still preserves the toric
 *      benefit over the uncorrected eye;
 *   3) the maximum cylinder error alone (with θ = θ0) that still preserves the benefit;
 *   4) a coupled (Δaxis, Δcyl) loss-of-benefit contour shown on the heat map.
 *
 * "Loss of benefit" is defined as Strehl falling back to the uncorrected (non-toric)
 * value (`args.strehlBaseRef`) — i.e. the toric IOL would no longer outperform a
 * non-toric IOL of the same model.
 *
 * `opts = { dCRangeD, dAxisRangeDeg }` come from the user sliders.
 */
async function _runToricToleranceAnalysis(args, opts) {
  opts = opts || {};
  var dCRangeD     = Number.isFinite(opts.dCRangeD)      ? opts.dCRangeD      : 1.0;  // ±D corneal plane
  var dAxisRangeDeg = Number.isFinite(opts.dAxisRangeDeg) ? opts.dAxisRangeDeg : 5.0;  // ±deg

  var panel = /** @type {HTMLElement|null} */ (document.getElementById('toricToleranceComparePanel'));
  var unavailableEl = /** @type {HTMLElement|null} */ (document.getElementById('toricToleranceUnavailable'));
  var contentEl = /** @type {HTMLElement|null} */ (document.getElementById('toricToleranceContent'));
  var pupilBadge = /** @type {HTMLElement|null} */ (document.getElementById('toricTolerancePupilBadge'));
  if (!panel || !unavailableEl || !contentEl) return;
  panel.style.display = 'block';

  var _pup = args.pupilDiam;
  if (pupilBadge) pupilBadge.textContent = 'Pupil ' + _pup.toFixed(1) + ' mm';

  // Gate: only pupils 3.0 and 4.5 mm (same gating as the previous Max-OQ analysis)
  if (!(Math.abs(_pup - 3.0) < 0.01 || Math.abs(_pup - 4.5) < 0.01)) {
    unavailableEl.style.display = 'block';
    contentEl.style.display = 'none';
    log('[TORIC Tolerance] Skipped — pupil ' + _pup.toFixed(1) + ' mm (only 3.0 / 4.5 mm supported)');
    return;
  }
  unavailableEl.style.display = 'none';
  contentEl.style.display = 'block';

  // Recommended corneal astigmatism to compensate (output of the Min-WF-RMS Toric Benefit step)
  var C0_D     = Number(args.nominalAstigCylD);              // cylinder to compensate at corneal plane (D)
  var theta0   = Number(args.nominalAstigAxisDeg);           // internal Zernike axis convention
  var theta0Steep = Number(args.nominalSteepAxisDeg);        // displayed steep meridian
  if (!Number.isFinite(C0_D) || !Number.isFinite(theta0) || C0_D <= 0) {
    contentEl.innerHTML = '<div style="padding:10px; color:#92400e;">The corneal astigmatism to compensate is not available — re-run the Toric Benefit analysis above first.</div>';
    return;
  }

  var pupilRadiusMm = _pup / 2;
  var C0_um = toricCylinderDToUm(C0_D, pupilRadiusMm);

  // Build the toric basis once (Z(2,±2) on this grid)
  var basis = precomputeToricBasisMaps(args.grid.X, args.grid.Y, args.grid.mask, args.N, pupilRadiusMm);

  // Scratch buffers reused for all tolerance-grid cells.
  var tolBufs = {
    r2: precomputeR2(args.grid.X, args.grid.Y, args.N),
    W: new Float64Array(args.N),
    psfPoly: new Float64Array(args.nPadded * args.nPadded),
    tmpResamp: new Float64Array(args.nPadded * args.nPadded)
  };

  // Helper: full pipeline at a given (C_D, axis_deg) → Strehl ratio.
  // Uses the SAME focus convention as the main simulation:
  //   - legacy: remove PTD per pupil
  //   - fixed: freeze defocus from reference pupil, re-fit piston/tilt only
  //
  // Also uses computeOpticalMetricsAtVergence so mono/poly/SCE stay consistent.
  function strehlAt(C_D_local, axisDeg_local) {
    var C_um_local = toricCylinderDToUm(C_D_local, pupilRadiusMm);
    var coeffs = toricPolarToCoeffs(C_um_local, axisDeg_local);

    var totalOPD = new Float64Array(args.N);

    for (var i = 0; i < args.N; i++) {
      if (!args.grid.mask[i]) {
        totalOPD[i] = 0;
        continue;
      }

      totalOPD[i] =
        args.corneaOPD[i]
        - (coeffs.cNeg * basis.zNeg[i] + coeffs.cPos * basis.zPos[i])
        + args.implantWF[i];
    }

    var focus = buildResidualFromTotalOPDWithFocusMode(
      totalOPD,
      args.grid,
      args.cfg,
      args.focusRefA3
    );

    var metrics = computeOpticalMetricsAtVergence(
      focus.residual,
      args.grid,
      args.cfg,
      0.0,
      args.opticsSupport,
      args.sharedWS,
      args.apod,
      tolBufs
    );

    return Number.isFinite(metrics.strehl) ? metrics.strehl : NaN;
  }

  // ── Build the (Δaxis × Δcyl) grid ──
  // Cylinder axis: 2 × dAxisRangeDeg span, step = 1° (wider) or 0.5° (narrow)
  // Cylinder magnitude: 2 × dCRangeD span, step = 0.25 D so the user-asked 0.5-D
  // grade boundaries (and tighter intermediate values) are sampled.
  var nAxis = Math.max(7, Math.round(2 * dAxisRangeDeg / 1) + 1);  // 1° pitch
  if (nAxis > 25) nAxis = 25;
  var nCyl  = Math.max(5, Math.round(2 * dCRangeD / 0.25) + 1);    // 0.25 D pitch
  if (nCyl > 17) nCyl = 17;

  var axisVals = new Float64Array(nAxis);
  var cylVals  = new Float64Array(nCyl);
  for (var ia = 0; ia < nAxis; ia++) axisVals[ia] = -dAxisRangeDeg + (2 * dAxisRangeDeg) * (ia / (nAxis - 1));
  for (var ic = 0; ic < nCyl; ic++)  cylVals[ic]  = -dCRangeD     + (2 * dCRangeD)     * (ic / (nCyl  - 1));

  // ── Sweep ──
  log('[TORIC Tolerance] Sweep grid: ' + nAxis + ' × ' + nCyl + ' = ' + (nAxis * nCyl) + ' candidates around C0=' + C0_D.toFixed(2) + ' D @ ' + theta0Steep.toFixed(0) + '° steep');
  var _mqFill = /** @type {HTMLElement|null} */ (document.getElementById('toricToleranceProgressFill'));
  if (_mqFill) _mqFill.style.width = '2%';

  // Strehl matrix [iCyl][iAxis] for plotly
  var strehlGrid = [];
  for (var rci = 0; rci < nCyl; rci++) {
    strehlGrid.push(new Array(nAxis).fill(0));
  }

  var totalIter = nAxis * nCyl;
  var iter = 0;
  for (var rci2 = 0; rci2 < nCyl; rci2++) {
    var C_D_test = C0_D + cylVals[rci2];
    if (C_D_test < 0) C_D_test = 0;
    for (var rai = 0; rai < nAxis; rai++) {
      var axis_test = theta0 + axisVals[rai];
      strehlGrid[rci2][rai] = strehlAt(C_D_test, axis_test);
      iter++;
      if ((iter & 7) === 0) {
        if (_mqFill) _mqFill.style.width = (2 + 78 * (iter / totalIter)).toFixed(1) + '%';
        await new Promise(function(r) { requestAnimationFrame(function() { r(null); }); });
      }
    }
  }
  if (_mqFill) _mqFill.style.width = '85%';

  // Reference values
  var strehlNominal = strehlAt(C0_D, theta0);     // (0,0) — should match args.strehlToricRef closely
  var strehlNonToric = args.strehlBaseRef;        // uncorrected (non-toric) reference

  // ── Zero-benefit thresholds (axis-only and cyl-only) ──
  // Walk outward from (0,0) along each axis until Strehl drops to strehlNonToric.
  // Linear interpolation between the two bracketing samples.
  function findThresholdAxisOnly(direction /* +1 or -1 */) {
    // Walk along the row at C = C0 (cyl index closest to 0)
    var iC0 = Math.round((nCyl - 1) / 2);
    var prevSt = strehlNominal, prevAx = 0;
    for (var k = 1; k < nAxis; k++) {
      var ai = (direction > 0) ? Math.min(nAxis - 1, Math.round((nAxis - 1) / 2) + k)
                               : Math.max(0,         Math.round((nAxis - 1) / 2) - k);
      var st = strehlGrid[iC0][ai];
      var ax = axisVals[ai];
      if (st <= strehlNonToric) {
        var t = (prevSt - strehlNonToric) / Math.max(1e-9, prevSt - st);
        return prevAx + (ax - prevAx) * t;
      }
      prevSt = st; prevAx = ax;
      if ((direction > 0 && ai === nAxis - 1) || (direction < 0 && ai === 0)) break;
    }
    return null; // benefit preserved across the whole sampled range
  }

  function findThresholdCylOnly(direction /* +1 or -1 */) {
    var iA0 = Math.round((nAxis - 1) / 2);
    var prevSt = strehlNominal, prevC = 0;
    for (var k = 1; k < nCyl; k++) {
      var ci = (direction > 0) ? Math.min(nCyl - 1, Math.round((nCyl - 1) / 2) + k)
                               : Math.max(0,        Math.round((nCyl - 1) / 2) - k);
      var st = strehlGrid[ci][iA0];
      var c  = cylVals[ci];
      if (st <= strehlNonToric) {
        var t = (prevSt - strehlNonToric) / Math.max(1e-9, prevSt - st);
        return prevC + (c - prevC) * t;
      }
      prevSt = st; prevC = c;
      if ((direction > 0 && ci === nCyl - 1) || (direction < 0 && ci === 0)) break;
    }
    return null;
  }

  var axisPos = findThresholdAxisOnly(+1);
  var axisNeg = findThresholdAxisOnly(-1);
  var cylPos  = findThresholdCylOnly(+1);
  var cylNeg  = findThresholdCylOnly(-1);

  // Symmetric "worst-side" magnitudes (most clinically meaningful)
  function absOrInf(x) { return (x === null || !Number.isFinite(x)) ? Infinity : Math.abs(x); }
  var axisLossDeg = Math.min(absOrInf(axisPos), absOrInf(axisNeg));
  var cylLossD    = Math.min(absOrInf(cylPos),  absOrInf(cylNeg));

  // ── Plotly heat map ──
  // Axis convention requested: cylinder magnitude on X (abscissa), misalignment on Y (ordinate).
  // Internally strehlGrid is indexed as strehlGrid[iCyl][iAxis]; Plotly expects z[iY][iX] so we
  // transpose into strehlGridT[iAxis][iCyl] where iY=iAxis and iX=iCyl.
  if (_mqFill) _mqFill.style.width = '92%';
  var strehlGridT = [];
  for (var ty = 0; ty < nAxis; ty++) {
    var row = new Array(nCyl);
    for (var tx = 0; tx < nCyl; tx++) row[tx] = strehlGrid[tx][ty];
    strehlGridT.push(row);
  }
  // Absolute cylinder values to show on X (ΔC added to the corneal-plane astigmatism to compensate)
  var cylAbsVals = new Array(nCyl);
  for (var cxi = 0; cxi < nCyl; cxi++) cylAbsVals[cxi] = C0_D + cylVals[cxi];

  var heatmapTrace = {
    z: strehlGridT,
    x: cylAbsVals,
    y: Array.from(axisVals),
    type: 'heatmap',
    colorscale: 'Viridis',
    zmin: Math.min(strehlNonToric, 0),
    zmax: Math.max(strehlNominal, strehlNonToric) * 1.05,
    colorbar: { title: 'Strehl', titleside: 'right', thickness: 14 },
    hovertemplate: 'Cyl to compensate = %{x:.2f} D<br>Misalignment = %{y:+.1f}°<br>Strehl = %{z:.3f}<extra></extra>'
  };
  // Iso-contour at the "loss of benefit" level (Strehl == non-toric reference)
  var contourTrace = {
    z: strehlGridT,
    x: cylAbsVals,
    y: Array.from(axisVals),
    type: 'contour',
    contours: {
      coloring: 'lines',
      start: strehlNonToric, end: strehlNonToric, size: 0.0001,
      showlabels: true, labelfont: { size: 10, color: '#dc2626' }
    },
    line: { color: '#dc2626', width: 2, dash: 'dash' },
    showscale: false,
    hoverinfo: 'skip',
    name: 'Loss-of-benefit'
  };
  // Marker at the recommended astigmatism (C0, 0°) — labelled with the exact values
  var recommendedLabel = C0_D.toFixed(2) + ' D @ ' + theta0Steep.toFixed(0) + '° steep';
  var nominalMarker = {
    x: [C0_D], y: [0],
    type: 'scatter', mode: 'markers+text',
    marker: { color: '#fff', line: { color: '#000', width: 2 }, size: 13, symbol: 'cross' },
    text: ['★ ' + recommendedLabel], textposition: 'top right',
    textfont: { size: 11, color: '#000', family: 'Arial Black' },
    hovertemplate: 'Recommended astigmatism correction (enter in toric calculator)<br>Cyl = ' + C0_D.toFixed(2) + ' D @ ' + theta0Steep.toFixed(0) + '° steep<br>Strehl = ' + strehlNominal.toFixed(3) + '<extra></extra>',
    showlegend: false
  };

  var heatLayout = {
    title: {
      text: 'Toric tolerance — recommended <b>' + recommendedLabel + '</b> (Strehl ' + strehlNominal.toFixed(3) + ')',
      font: { size: 14 }
    },
    xaxis: {
      title: 'Corneal-plane cylinder to compensate (D) — enter in toric IOL calculator',
      zeroline: true, zerolinecolor: '#888',
      dtick: 0.25,           // graduate the X axis in 0.25 D steps
      tickformat: '.2f'
    },
    yaxis: {
      title: 'Misalignment from recommended axis ' + theta0Steep.toFixed(0) + '° (degrees)',
      zeroline: true, zerolinecolor: '#888',
      dtick: 1
    },
    margin: { l: 70, r: 20, t: 60, b: 60 },
    height: 460,
    annotations: [{
      x: C0_D, y: 0, xref: 'x', yref: 'y',
      text: 'Recommended:<br><b>' + recommendedLabel + '</b>',
      showarrow: true, arrowhead: 2, arrowsize: 1, arrowwidth: 1.4, arrowcolor: '#000',
      ax: 60, ay: -40,
      font: { size: 11, color: '#000' },
      bgcolor: 'rgba(255,255,255,0.85)', bordercolor: '#000', borderwidth: 1, borderpad: 3
    }]
  };
  _safePlot('toricTolHeatmap', [heatmapTrace, contourTrace, nominalMarker], heatLayout, { responsive: true });

  // ── Summary text in the detailed panel ──
  function fmtThr(v, unit) {
    if (v === Infinity || !Number.isFinite(v)) {
      return '> ' + (unit === '°' ? dAxisRangeDeg.toFixed(0) : dCRangeD.toFixed(1)) + unit + ' (benefit preserved across the sampled range)';
    }
    return '±' + v.toFixed(unit === '°' ? 1 : 2) + ' ' + unit;
  }
  var summaryHtml =
    '<div style="font-weight:700; color:#0f3460; margin-bottom:6px;">Tolerance summary</div>' +
    '<div><strong>Corneal astigmatism to compensate</strong> (value to enter in your toric IOL calculator): <strong>' + C0_D.toFixed(2) + ' D @ ' + theta0Steep.toFixed(0) + '° steep</strong> — Strehl at recommended pose = ' + strehlNominal.toFixed(3) + '</div>' +
    '<div><strong>Non-toric reference</strong> (uncorrected astigmatism, same IOL without cylinder): Strehl = ' + strehlNonToric.toFixed(3) + '</div>' +
    '<div style="margin-top:6px; padding:6px 8px; background:#f8fafc; border-left:3px solid #0f3460; border-radius:4px;">' +
      '<div><strong>Maximum axis misalignment alone</strong> (C held at recommended value): ' + fmtThr(axisLossDeg, '°') + '</div>' +
      '<div><strong>Maximum cylinder error alone</strong> (axis held at recommended value): ' + fmtThr(cylLossD, ' D') + '</div>' +
      '<div style="margin-top:4px; font-size:0.92em; color:#555;">Beyond these thresholds the toric IOL no longer outperforms a non-toric IOL of the same model. The dashed red contour on the heat map shows the same threshold for coupled (Δaxis, ΔC) errors.</div>' +
    '</div>';
  (/** @type {HTMLElement} */ (mustGetEl('toricToleranceSummary'))).innerHTML = summaryHtml;

  // Stash for downstream / Gatinel report
  APP.appState.toricBenefit = APP.appState.toricBenefit || {};
  APP.appState.toricBenefit.tolerance = {
    nominal: { C_D: C0_D, axisDeg_internal: theta0, axisDeg_steep: theta0Steep, strehl: strehlNominal },
    nonToricStrehl: strehlNonToric,
    grid: { axisVals: Array.from(axisVals), cylVals: Array.from(cylVals), strehl: strehlGrid },
    thresholds: { axisLossDeg: axisLossDeg, cylLossD: cylLossD, axisPos: axisPos, axisNeg: axisNeg, cylPos: cylPos, cylNeg: cylNeg },
    sliderRanges: { dCRangeD: dCRangeD, dAxisRangeDeg: dAxisRangeDeg }
  };

  // ── Compact result inside the inline summary ──
  var compactEl = document.getElementById('toricToleranceCompactResult');
  if (compactEl) {
    var axisTxt = (axisLossDeg === Infinity)
      ? '> ±' + dAxisRangeDeg.toFixed(0) + '° (no loss within the sampled range)'
      : '±' + axisLossDeg.toFixed(1) + '°';
    var cylTxt = (cylLossD === Infinity)
      ? '> ±' + dCRangeD.toFixed(1) + ' D (no loss within the sampled range)'
      : '±' + cylLossD.toFixed(2) + ' D';

    // Robustness verdict
    var robustColor, robustTitle, robustBody;
    var safeAxisDeg = 5; // typical IOL implant accuracy
    var safeCylD = 0.5;  // one IOL grade
    if (axisLossDeg >= safeAxisDeg && cylLossD >= safeCylD) {
      robustColor = '#16a34a';
      robustTitle = 'Robust toric pose';
      robustBody  = 'The recommended toric pose tolerates at least ±' + safeAxisDeg + '° of misalignment AND ±' + safeCylD.toFixed(2) + ' D of cylinder error before losing its benefit over a non-toric IOL. Comfortable safety margin for routine implantation.';
    } else if (axisLossDeg >= 3 && cylLossD >= 0.25) {
      robustColor = '#0284c7';
      robustTitle = 'Moderate tolerance';
      robustBody  = 'The toric pose tolerates moderate alignment / power errors but the safety margin is narrower than ideal — emphasize accurate axis marking and choose the closest IOL grade.';
    } else {
      robustColor = '#dc2626';
      robustTitle = 'Tight tolerance — high sensitivity';
      robustBody  = 'Small alignment or magnitude errors are enough to wipe out the toric benefit. Reconsider the toric indication, or invest in maximally accurate axis marking and cylinder grade selection.';
    }

    compactEl.innerHTML =
      '<div style="padding:8px 10px; background:#fff; border-left:3px solid #0f3460; border-radius:4px; font-size:0.8em; line-height:1.55; color:#333;">' +
        '<div style="font-weight:700; color:#0f3460; margin-bottom:4px;">Toric cyl &amp; orientation tolerance</div>' +
        '<div style="font-size:0.92em; color:#666; margin-bottom:3px;">Same selected IOL as Min-WF-RMS — only the implanted cylinder magnitude and the rotational alignment vary.</div>' +
        '<div><strong>Astigmatism to compensate</strong> (enter in toric calculator): ' + C0_D.toFixed(2) + ' D @ ' + theta0Steep.toFixed(0) + '° steep — Strehl ' + strehlNominal.toFixed(3) + ' (vs non-toric ' + strehlNonToric.toFixed(3) + ')</div>' +
        '<div style="margin-top:3px;"><strong>Max axis error alone</strong>: ' + axisTxt + '</div>' +
        '<div><strong>Max cylinder error alone</strong>: ' + cylTxt + '</div>' +
        '<div style="margin-top:5px; padding:5px 8px; border-radius:4px; border-left:2px solid ' + robustColor + '; background:' + robustColor + '11;">' +
          '<strong style="color:' + robustColor + ';">' + robustTitle + '</strong>' +
          '<br><span style="font-size:0.92em; color:#555;">' + robustBody + '</span>' +
        '</div>' +
        '<div style="margin-top:4px; font-size:0.92em; color:#888;">See the <em>Detailed report</em> for the full Δaxis × ΔC heat map and the loss-of-benefit contour.</div>' +
      '</div>';
  }

  if (_mqFill) _mqFill.style.width = '100%';
  log('[TORIC Tolerance] Done — axis tol ' + (axisLossDeg === Infinity ? '>range' : '±' + axisLossDeg.toFixed(1) + '°') + ', cyl tol ' + (cylLossD === Infinity ? '>range' : '±' + cylLossD.toFixed(2) + ' D'));
}

// Backwards-compatible alias kept so any stale callers don't crash — delegates to
// the new Toric Tolerance analysis with default slider values.
async function _runToricMaxIQComparison(args) {
  return _runToricToleranceAnalysis(args, { dCRangeD: 1.0, dAxisRangeDeg: 5.0 });
}

/**
 * Max-IQ / Min-WF-RMS radio binding — RETIRED alongside Max-Optical-Quality.
 * Kept as a no-op stub so legacy call sites don't crash.
 */
function _initToricUseThisBinding() { /* no-op */ }

function scrollToToricDetailedReport() {
  // Activate the Toric Benefit tab in the lower results panel
  var tabBtn = /** @type {HTMLElement} */ (document.querySelector('[data-tab="tabToricBenefit"]'));
  if (tabBtn) tabBtn.click();
  // Scroll to the toric results area
  var area = /** @type {HTMLElement|null} */ (document.getElementById('toricResultsArea'));
  if (area) {
    (/** @type {HTMLElement} */ (area)).style.display = 'block';
    setTimeout(function() { (/** @type {HTMLElement} */ (area)).scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 100);
  }
}

function closeToricDetailedReport() {
  var area = /** @type {HTMLElement|null} */ (document.getElementById('toricResultsArea'));
  if (area) area.style.display = 'none';
  // Scroll back to step 4 box
  var step4 = /** @type {HTMLElement|null} */ (document.getElementById('wfStep4'));
  if (step4) setTimeout(function() { step4.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 100);
}

