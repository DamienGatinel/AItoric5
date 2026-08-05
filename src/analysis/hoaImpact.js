// src/analysis/hoaImpact.js
//
// HOA IMPACT ANALYSIS - analyse clinique extraite de src/app-monolith.js.
// 19 fonctions.
//
// Refs APP : ['APP.appState', 'APP.uiState']... (2 total)
// Refs DOM : ['document.createElement', 'document.getElementById', 'document.querySelector']... (4 total)
//
// Extrait sans modification de code.

// ============================================================
//  HOA IMPACT ANALYSIS
// ============================================================
// ============================================================
// HOA IMPACT ANALYSIS - EXTRACTED SUB-FUNCTIONS
// ============================================================

function buildHOATFPlotTraces(tfBase, tfRemoved) {
  var tfData = [
    {
      name: 'With HOA - MTF50',
      x: tfBase.tfRows.map(r => r.vergence),
      y: tfBase.tfRows.map(r => r.mtf50),
      type: 'scatter',
      mode: 'lines',
      line: { color: '#ef4444', width: 2 }
    },
    {
      name: 'HOA Removed - MTF50',
      x: tfRemoved.tfRows.map(r => r.vergence),
      y: tfRemoved.tfRows.map(r => r.mtf50),
      type: 'scatter',
      mode: 'lines',
      line: { color: '#10b981', width: 2, dash: 'dash' }
    },
    {
      name: 'With HOA - Strehl',
      x: tfBase.tfRows.map(r => r.vergence),
      y: tfBase.tfRows.map(r => r.strehl),
      type: 'scatter',
      mode: 'lines',
      line: { color: '#ef4444', width: 1.5, dash: 'dot' }
    },
    {
      name: 'HOA Removed - Strehl',
      x: tfRemoved.tfRows.map(r => r.vergence),
      y: tfRemoved.tfRows.map(r => r.strehl),
      type: 'scatter',
      mode: 'lines',
      line: { color: '#10b981', width: 1.5, dash: 'dashdot' }
    }
  ];

  var tfLayout = {
    title: 'Through-Focus: Impact of HOA',
    xaxis: { title: 'Object vergence (D)', autorange: 'reversed' },
    yaxis: { title: 'Value' },
    hovermode: 'closest',
    margin: { l: 60, r: 40, t: 40, b: 40 }
  };

  return { data: tfData, layout: tfLayout };
}

function computeHOAAnalysisMetrics(tfBase, tfRemoved) {
  var distIdx_base = tfBase.distIdx;
  var distIdx_removed = tfRemoved.distIdx;

  var dof50_base = depthOfFocus(tfBase.tfRows, 'mtf50', 0.5);
  var dof80_base = depthOfFocus(tfBase.tfRows, 'mtf50', 0.8);
  var auc50_base = tfAUC(tfBase.tfRows, 'mtf50');
  var dof50_removed = depthOfFocus(tfRemoved.tfRows, 'mtf50', 0.5);
  var dof80_removed = depthOfFocus(tfRemoved.tfRows, 'mtf50', 0.8);
  var auc50_removed = tfAUC(tfRemoved.tfRows, 'mtf50');

  var strehlBase = tfBase.tfRows[distIdx_base].strehl;
  var strehlRemoved = tfRemoved.tfRows[distIdx_removed].strehl;
  var hoaPenaltyAbs = Math.max(0, strehlRemoved - strehlBase);
  var hoaPenaltyPct = strehlRemoved > 1e-8 ? 100 * hoaPenaltyAbs / strehlRemoved : 0;
  var strehlLoss = strehlBase - strehlRemoved;
  var strehlGainAbs = strehlRemoved - strehlBase;
  var strehlGainPct = strehlBase > 1e-8 ? (strehlGainAbs / strehlBase) * 100 : (strehlGainAbs > 0.001 ? 999 : 0);
  var strehlLossPct = Math.abs((strehlLoss / (strehlRemoved || 1e-8)) * 100);

  return {
    distIdx_base: distIdx_base, distIdx_removed: distIdx_removed,
    dof50_base: dof50_base, dof80_base: dof80_base, auc50_base: auc50_base,
    dof50_removed: dof50_removed, dof80_removed: dof80_removed, auc50_removed: auc50_removed,
    strehlBase: strehlBase, strehlRemoved: strehlRemoved,
    hoaPenaltyAbs: hoaPenaltyAbs, hoaPenaltyPct: hoaPenaltyPct,
    strehlLoss: strehlLoss, strehlGainAbs: strehlGainAbs, strehlGainPct: strehlGainPct, strehlLossPct: strehlLossPct
  };
}

function buildHOAMetricsTableHTML(metrics) {
  var metricsHtml = `
    <table style="width:100%; border-collapse:collapse; font-size:0.9em; margin-bottom:16px;">
      <thead style="background:#e8e8e8;">
        <tr style="border:1px solid #ccc;">
          <th style="padding:8px; text-align:left; border:1px solid #ccc;">Metric</th>
          <th style="padding:8px; text-align:center; border:1px solid #ccc;">With HOA</th>
          <th style="padding:8px; text-align:center; border:1px solid #ccc;">HOA Removed</th>
          <th style="padding:8px; text-align:center; border:1px solid #ccc;">Loss from HOA</th>
        </tr>
      </thead>
      <tbody>
        <tr style="border:1px solid #ccc;">
          <td style="padding:8px; border:1px solid #ccc;"><strong>Distance Strehl</strong></td>
          <td style="padding:8px; text-align:center; border:1px solid #ccc;">${metrics.strehlBase.toFixed(4)}</td>
          <td style="padding:8px; text-align:center; border:1px solid #ccc;">${metrics.strehlRemoved.toFixed(4)}</td>
          <td style="padding:8px; text-align:center; border:1px solid #ccc; color:${metrics.hoaPenaltyAbs > 0.001 ? '#ef4444' : '#666'};">${metrics.hoaPenaltyAbs.toFixed(4)} (${metrics.hoaPenaltyPct.toFixed(1)}%)</td>
        </tr>
        <tr style="border:1px solid #ccc;">
          <td style="padding:8px; border:1px solid #ccc;"><strong>DOF 50% (MTF50)</strong></td>
          <td style="padding:8px; text-align:center; border:1px solid #ccc;">${metrics.dof50_base.toFixed(2)} D</td>
          <td style="padding:8px; text-align:center; border:1px solid #ccc;">${metrics.dof50_removed.toFixed(2)} D</td>
          <td style="padding:8px; text-align:center; border:1px solid #ccc;">${(metrics.dof50_base - metrics.dof50_removed).toFixed(2)} D</td>
        </tr>
        <tr style="border:1px solid #ccc;">
          <td style="padding:8px; border:1px solid #ccc;"><strong>DOF 80% (MTF50)</strong></td>
          <td style="padding:8px; text-align:center; border:1px solid #ccc;">${metrics.dof80_base.toFixed(2)} D</td>
          <td style="padding:8px; text-align:center; border:1px solid #ccc;">${metrics.dof80_removed.toFixed(2)} D</td>
          <td style="padding:8px; text-align:center; border:1px solid #ccc;">${(metrics.dof80_base - metrics.dof80_removed).toFixed(2)} D</td>
        </tr>
        <tr style="border:1px solid #ccc;">
          <td style="padding:8px; border:1px solid #ccc;"><strong>AUC (MTF50)</strong></td>
          <td style="padding:8px; text-align:center; border:1px solid #ccc;">${metrics.auc50_base.toFixed(4)}</td>
          <td style="padding:8px; text-align:center; border:1px solid #ccc;">${metrics.auc50_removed.toFixed(4)}</td>
          <td style="padding:8px; text-align:center; border:1px solid #ccc;">${(metrics.auc50_base - metrics.auc50_removed).toFixed(4)}</td>
        </tr>
      </tbody>
    </table>
  `;
  return metricsHtml;
}

function buildHOAConclusionHTML(metrics, modeList) {
  var hoaGainLevel = metrics.strehlGainPct > 50 ? 'major' : metrics.strehlGainPct > 15 ? 'moderate' : metrics.strehlGainPct > 3 ? 'modest' : 'minimal';
  var conclusionText;
  if (metrics.strehlGainPct > 50) {
    conclusionText = 'Removing these HOA produces a <strong>major improvement</strong> in optical quality. The selected aberrations substantially degrade the retinal image and play a dominant role in limiting visual performance for this cornea.';
  } else if (metrics.strehlGainPct > 15) {
    conclusionText = 'Removing these HOA yields a <strong>clinically meaningful improvement</strong>. The selected aberrations noticeably degrade contrast and image sharpness, especially in demanding visual conditions (low contrast, mesopic lighting).';
  } else if (metrics.strehlGainPct > 3) {
    conclusionText = 'Removing these HOA produces a <strong>modest improvement</strong>. The selected aberrations have a measurable but limited effect on optical quality.';
  } else {
    conclusionText = 'Removing these HOA produces <strong>little or no improvement</strong>. The selected aberrations play a negligible role in this cornea\u2019s optical performance.';
  }
  var reportHtml = `
    <p><strong>Higher-Order Aberrations (HOA) Impact Analysis</strong></p>
    <p>Selected modes: ${modeList.map(m => 'Z(' + m.n + ',' + m.m + ')').join(', ')}</p>
    <p>Removing these aberrations from the corneal wavefront produces the following change in optical quality:</p>
    <p><strong>Distance Strehl Ratio:</strong> ${metrics.strehlBase.toFixed(4)} (with HOA) \u2192 ${metrics.strehlRemoved.toFixed(4)} (HOA removed), a <strong>+${metrics.strehlGainPct.toFixed(1)}%</strong> relative gain.</p>
    <p><strong>Depth of Focus (MTF50):</strong> ${metrics.dof50_base.toFixed(2)} D (with HOA) vs ${metrics.dof50_removed.toFixed(2)} D (HOA removed).</p>
    <p><strong>Conclusion:</strong> ${conclusionText}</p>
  `;
  return { reportHtml: reportHtml, hoaGainLevel: hoaGainLevel, conclusionText: conclusionText };
}

function updateHOAInlineSummary(metrics, modeList, tfBase, tfRemoved, distIdx_base, distIdx_removed) {
  var vaBaseHOA = predictVAfromMTFa(tfBase.tfRows[distIdx_base].mtfa);
  var vaRemovedHOA = predictVAfromMTFa(tfRemoved.tfRows[distIdx_removed].mtfa);
  var hoaInlineSummary = /** @type {HTMLElement|null} */ (document.getElementById('hoaInlineSummary'));
  var hoaInlineReport = /** @type {HTMLElement|null} */ (document.getElementById('hoaInlineReport'));
  if (hoaInlineSummary && hoaInlineReport) {
    var modeStr = modeList.map(function(m) { return 'Z(' + m.n + ',' + m.m + ')'; }).join(', ');
    var hInl = '<div style="font-weight:700; color:#0f3460; margin-bottom:6px;">HOA Impact Summary</div>';
    hInl += '<div style="font-size:0.9em; color:#555; margin-bottom:4px;">Selected modes: ' + modeStr + '</div>';
    hInl += '<div><strong>With HOA:</strong> Strehl ' + metrics.strehlBase.toFixed(4) + ', VA ' + vaBaseHOA.snellen + ' (' + vaBaseHOA.logMAR.toFixed(2) + ' logMAR)</div>';
    hInl += '<div><strong>HOA Removed:</strong> Strehl ' + metrics.strehlRemoved.toFixed(4) + ', VA ' + vaRemovedHOA.snellen + ' (' + vaRemovedHOA.logMAR.toFixed(2) + ' logMAR)</div>';
    var gainColor = metrics.strehlGainPct > 50 ? '#dc2626' : metrics.strehlGainPct > 15 ? '#d97706' : metrics.strehlGainPct > 3 ? '#2563eb' : '#6b7280';
    hInl += '<div style="margin-top:6px; padding:6px 10px; border-radius:5px; border-left:3px solid ' + gainColor + '; background:' + gainColor + '11;">';
    hInl += '<strong>Strehl gain from HOA removal:</strong> <span style="color:' + gainColor + '; font-weight:700;">+' + metrics.strehlGainPct.toFixed(1) + '%</span>';
    hInl += ' &nbsp;|&nbsp; <strong>DOF (MTF50):</strong> ' + metrics.dof50_base.toFixed(2) + ' D \u2192 ' + metrics.dof50_removed.toFixed(2) + ' D';
    hInl += '</div>';
    var inlineConcl = metrics.strehlGainPct > 50 ? 'Major HOA impact — removing them dramatically improves optical quality.'
      : metrics.strehlGainPct > 15 ? 'Clinically meaningful HOA impact — removal noticeably improves image contrast.'
      : metrics.strehlGainPct > 3 ? 'Modest HOA impact — measurable but limited effect on optical quality.'
      : 'Minimal HOA impact — these aberrations play a negligible role for this cornea.';
    hInl += '<div style="margin-top:4px; font-size:0.9em;"><strong>Conclusion:</strong> ' + inlineConcl + '</div>';
    (/** @type {HTMLElement} */ (hoaInlineReport)).innerHTML = hInl;
    (/** @type {HTMLElement} */ (hoaInlineSummary)).style.display = 'block';
    return { vaBaseHOA: vaBaseHOA, vaRemovedHOA: vaRemovedHOA };
  }
  return { vaBaseHOA: null, vaRemovedHOA: null };
}

async function runHOAImpactAnalysis() {
  if (isMultiImplantMode()) { warnMultiImplantMode('HOA Impact Analysis'); return; }
  const store = APP.appState.pentacam;
  if (!store || (!store.elevation && !store.wavefront)) {
    notifyError('No corneal data loaded');
    return;
  }

  const pupilEl = /** @type {HTMLInputElement|null} */ (document.getElementById('hoaPupilDiam'));
  const pupilDiam = parseFloatSafe(pupilEl ? pupilEl.value : '4.0', 4.0);
  const toricEl = /** @type {HTMLInputElement|null} */ (document.getElementById('hoaToricFirst'));
  const toricFirst = toricEl ? toricEl.checked : false;

  // Use the unified HOA recipe from main pipeline
  const hoaRecipe = readHOARecipeFromUI();

  // Get config from main UI (unified via readRuntimeConfig)
  const cfg = readRuntimeConfig();

  // Get implant
  const implantSelector = selectEl('cfgSingleImplantSelect');
  let implantData = null;
  if (store.implants && store.implants.length > 0) {
    if (implantSelector && implantSelector.value) {
      implantData = store.implants.find(imp => imp.id === implantSelector.value);
    }
    if (!implantData) implantData = store.implants.find(function(imp) { return imp && !imp.isCorneaOnly && imp.data; }) || store.implants[0];
  }
  if (!implantData) {
    notifyError('No implant available. Load an implant first.');
    return;
  }

  // R108 (audit cornea-only, 2026-05-31) — the standalone HOA Impact
  // analysis must detect the virtual "No IOL (cornea only)" implant and
  // avoid dereferencing implantData.data (null), running the IOL coverage
  // check (would always pass at 0.0%), or computing the baseline defocus
  // (would throw on null implant data). Cornea-only context is then
  // propagated to every simulateResidualCase call via the cfg clone helper.
  var _hoaCorneaOnly = !!(implantData && implantData.isCorneaOnly);

  var focusRefA3 = NaN;
  var focusRefInfo = null;

  if (fixedDefocusEnabled(cfg) && !_hoaCorneaOnly) {
    try {
      focusRefInfo = estimateBaselineReferenceDefocusA3(implantData, cfg);
      focusRefA3 = focusRefInfo.a3;
      log(
        '[HOA] Fixed retinal focus plane: reference pupil ' +
        focusRefInfo.pupilMm.toFixed(1) + ' mm, a3=' +
        focusRefInfo.a3.toFixed(4) + ' µm/mm²'
      );
    } catch (e) {
      focusRefA3 = NaN;
      log('[HOA] WARNING: fixed-defocus mode disabled — ' + (e && e.message ? e.message : e));
    }
  } else if (_hoaCorneaOnly) {
    log('[HOA] Cornea-only diagnostic — IOL phase suppressed, per-pupil defocus refit.');
  }

  setLocalProgress('hoaProgressFill', 5);
  await sleep(0);

  const grid = buildPupilGrid(pupilDiam, cfg.gridN, (typeof getR122PupilApertureOffset === 'function' ? getR122PupilApertureOffset() : null));
  if (typeof _ensurePupilGridWorld === 'function') _ensurePupilGridWorld(grid, cfg);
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
  // R108 — short-circuit sampleImplant and the coverage check for the
  // virtual "No IOL (cornea only)" entry (data=null would throw and the
  // coverage check would always fail at 0%).
  const simPoseEff = getEffectivePose(APP.uiState.selectedSimPose);
  const simPose = hasNonZeroIOLPose(simPoseEff) ? simPoseEff : null;
  let implantWF;
  if (_hoaCorneaOnly) {
    implantWF = new Float64Array(N); // zero IOL phase — diagnostic only
  } else {
    implantWF = sampleImplant(implantData.data, grid.XWorld || grid.X, grid.YWorld || grid.Y, N, cfg.sign, cfg.scale, simPose);
    var hoaImplantCov = computeFiniteCoverage(implantWF, grid.mask);
    // R298 — A VOID IN THE POSED IOL MAP, DESCRIBED AT ITS SOURCE.
    //
    // The 99.5 % coverage check below and the v1 topology guard disagree about
    // what is acceptable: a compact void of ~0.2 mm passes the percentage test
    // on a fine grid and is still fatal downstream, because it is an INTERIOR
    // hole. This says so where the map is built, and — decisively — re-samples
    // WITHOUT the pose, so the console distinguishes a defect in the map itself
    // from a region the pose pushes off the map. Diagnostic only: it changes no
    // decision, so the clinical default path is untouched.
    try {
      var _r298n = 0, _r298 = { x0: 1e9, x1: -1e9, y0: 1e9, y1: -1e9 };
      var _r298g = Math.round(Math.sqrt(N));
      for (var _r298i = 0; _r298i < N; _r298i++) {
        if (!grid.mask[_r298i] || Number.isFinite(implantWF[_r298i])) continue;
        _r298n++;
        var _rx = _r298i % _r298g, _ry = (_r298i - _rx) / _r298g;
        if (_rx < _r298.x0) _r298.x0 = _rx; if (_rx > _r298.x1) _r298.x1 = _rx;
        if (_ry < _r298.y0) _r298.y0 = _ry; if (_ry > _r298.y1) _r298.y1 = _ry;
      }
      if (_r298n > 0 && typeof console !== 'undefined' && console.warn
          && !runSimulation._r298Warned) {
        var _r298NoPose = null;
        if (simPose) {
          var _wf0 = sampleImplant(implantData.data, grid.XWorld || grid.X,
            grid.YWorld || grid.Y, N, cfg.sign, cfg.scale, null);
          _r298NoPose = 0;
          for (var _j = 0; _j < N; _j++)
            if (grid.mask[_j] && !Number.isFinite(_wf0[_j])) _r298NoPose++;
        }
        var _mmpp = (grid.X && N > 1) ? Math.abs(grid.X[1] - grid.X[0]) : NaN;
        console.warn('[R298 AIOLsci] la carte IOL posée comporte des nœuds sans données'
          + '\n  nœuds invalides dans la pupille : ' + _r298n + ' / ' + hoaImplantCov.inside
          + '  (' + (100 * _r298n / hoaImplantCov.inside).toFixed(2) + ' %)'
          + '\n  emprise (indices grille)        : x ' + _r298.x0 + '→' + _r298.x1
          + ', y ' + _r298.y0 + '→' + _r298.y1
          + (Number.isFinite(_mmpp)
              ? '  ≈ ' + ((_r298.x1 - _r298.x0 + 1) * _mmpp).toFixed(3) + ' × '
                + ((_r298.y1 - _r298.y0 + 1) * _mmpp).toFixed(3) + ' mm' : '')
          + '\n  pose appliquée                  : ' + (simPose ? JSON.stringify(simPose) : 'aucune')
          + (simPose
              ? '\n  sans la pose                    : ' + _r298NoPose + ' nœud(s) invalide(s) → '
                + (_r298NoPose === 0
                    ? 'CAUSÉ PAR LA POSE (la carte est complète sans elle)'
                    : (_r298NoPose >= _r298n
                        ? 'DÉFAUT DE LA CARTE elle-même (la pose n\'y est pour rien)'
                        : 'les deux : ' + _r298NoPose + ' de carte, ' + (_r298n - _r298NoPose) + ' de pose'))
              : '\n  → aucune pose : le vide vient de la carte elle-même.')
          + '\n  Le contrôle de couverture ci-dessous raisonne en pourcentage ; le modèle v1, '
          + 'lui, refuse tout TROU INTÉRIEUR, si petit soit-il.');
        runSimulation._r298Warned = true;
      }
    } catch (_e298) {}
    if (hoaImplantCov.pct < 99.5) {
      notifyError('Implant coverage insufficient for this pupil: ' + hoaImplantCov.pct.toFixed(1) + '% (' + hoaImplantCov.finite + '/' + hoaImplantCov.inside + ' valid points)');
      return;
    }
  }

  // R108 — helper that returns a cfg clone carrying the cornea-only
  // contract for delegated branches (toric, HOA-removed, perfect-cornea).
  // The caller's cfg is never mutated. When the diagnostic is OFF the
  // original cfg reference is returned so we don't pay the clone cost.
  function _simCfgForResidualBranch() {
    if (_hoaCorneaOnly) {
      return Object.assign({}, cfg, { _corneaOnlyImplant: true });
    }
    return cfg;
  }

  // Optionally apply toric correction first
  let baseCorneaOPD = corneaResult.opl_um;
  if (toricFirst) {
    setLocalProgress('hoaProgressFill', 15);
    const astigResult = removeCornealAstigmatismWithUncertainty(
      corneaResult.opl_um, grid.X, grid.Y, grid.mask, N, pupilDiam / 2, 1.0, 0, 0
    );
    baseCorneaOPD = astigResult.corrected;
  }

  // Base case: with HOA present.  Use the canonical residual-case simulator
  // so this tab honours the same cornea→IOL propagation method, mask, SCE and
  // polychromatic support as Run Simulations and the Toric Optimizer visual
  // layer.
  setLocalProgress('hoaProgressFill', 25);
  const hoaApod = buildSCEApod(grid, cfg);
  const hoaWS = createFFTWorkspace(cfg.gridN, cfg.padFactor);
  const opticsSupport = prepareOpticsSupport(grid, cfg, hoaApod, hoaWS);
  const nPadded = opticsSupport.m;
  const dxRetMm = opticsSupport.dxRetMm;
  const psfDL = opticsSupport.psfDL;

  const vergences = [];
  for (let v = cfg.vergMax; v >= cfg.vergMin - 0.5 * cfg.vergStep; v -= cfg.vergStep)
    vergences.push(Math.round(v * 100) / 100);

  const vergCache = null;

  const simBase = await simulateResidualCase(
    baseCorneaOPD, implantWF, grid, _simCfgForResidualBranch(), vergences, vergCache,
    psfDL, dxRetMm, nPadded, null, hoaWS, hoaApod, opticsSupport, focusRefA3
  );
  if (!simBase || simBase.blocked) {
    notifyError('HOA Benefit blocked by cornea→IOL propagation: ' + (simBase && simBase.blockedReason ? simBase.blockedReason : 'unknown'));
    return;
  }
  const residual_base = simBase.residual;
  const tfBase = { tfRows: simBase.tfRows, bestIdx: simBase.bestIdx, distIdx: simBase.distIdx };

  // HOA-removed case — remove HOA at the cornea plane, then propagate the
  // corrected cornea exactly like the base case.
  setLocalProgress('hoaProgressFill', 50);
  const hoaResult = applyHOARecipeToCornea(baseCorneaOPD, grid.X, grid.Y, grid.mask, N, pupilDiam / 2, hoaRecipe);
  let correctedOPD = hoaResult.corrected;

  const simRemoved = await simulateResidualCase(
    correctedOPD, implantWF, grid, _simCfgForResidualBranch(), vergences, vergCache,
    psfDL, dxRetMm, nPadded, null, hoaWS, hoaApod, opticsSupport, focusRefA3
  );
  if (!simRemoved || simRemoved.blocked) {
    notifyError('HOA-removed case blocked by cornea→IOL propagation: ' + (simRemoved && simRemoved.blockedReason ? simRemoved.blockedReason : 'unknown'));
    return;
  }
  const residual_removed = simRemoved.residual;
  const tfRemoved = { tfRows: simRemoved.tfRows, bestIdx: simRemoved.bestIdx, distIdx: simRemoved.distIdx };

  const gridBase = simBase.gridUsed || grid;
  const gridRemoved = simRemoved.gridUsed || grid;
  const supportBase = simBase.opticsSupportUsed || opticsSupport;
  const supportRemoved = simRemoved.opticsSupportUsed || opticsSupport;
  const apodBase = simBase.apodUsed || hoaApod;
  const apodRemoved = simRemoved.apodUsed || hoaApod;
  const nPaddedBase = simBase.nPaddedUsed || nPadded;
  const nPaddedRemoved = simRemoved.nPaddedUsed || nPadded;
  const dxRetMmBase = simBase.dxRetMmUsed || dxRetMm;
  const dxRetMmRemoved = simRemoved.dxRetMmUsed || dxRetMm;

  setLocalProgress('hoaProgressFill', 90);
  await sleep(0);

  // Show results area
  var hoaArea = /** @type {HTMLElement|null} */ (document.getElementById('hoaResultsArea'));
  if (hoaArea) hoaArea.style.display = 'block';

  // Plot through-focus — with HOA = solid, HOA removed = dashed
  const tfPlot = buildHOATFPlotTraces(tfBase, tfRemoved);
  _safePlot('hoaTFPlot', tfPlot.data, tfPlot.layout, { responsive: true });

  // Compute metrics
  const metrics = computeHOAAnalysisMetrics(tfBase, tfRemoved);

  // Metrics table
  const metricsHtml = buildHOAMetricsTableHTML(metrics);
  (/** @type {HTMLElement} */ (mustGetEl('hoaMetricsTable'))).innerHTML = metricsHtml;

  // PSF and optotype rendering — unified pipeline
  const _hoaBufsBase = {
    r2: precomputeR2(gridBase.X, gridBase.Y, N), W: new Float64Array(N),
    psfPoly: new Float64Array(nPaddedBase * nPaddedBase), tmpResamp: new Float64Array(nPaddedBase * nPaddedBase)
  };
  const _hoaBufsRemoved = {
    r2: precomputeR2(gridRemoved.X, gridRemoved.Y, N), W: new Float64Array(N),
    psfPoly: new Float64Array(nPaddedRemoved * nPaddedRemoved), tmpResamp: new Float64Array(nPaddedRemoved * nPaddedRemoved)
  };
  const psfDist_base = computePSFAtVergenceCopy(residual_base, gridBase, cfg, vergences[metrics.distIdx_base], supportBase, hoaWS, apodBase, _hoaBufsBase);
  const psfDist_removed = computePSFAtVergenceCopy(residual_removed, gridRemoved, cfg, vergences[metrics.distIdx_removed], supportRemoved, hoaWS, apodRemoved, _hoaBufsRemoved);

  // Vergence-aware PSF providers (used by near/intermediate previews)
  const psfProviderBase = makePreviewPSFProvider(residual_base, gridBase, cfg, supportBase, hoaWS, apodBase);
  const psfProviderRemoved = makePreviewPSFProvider(residual_removed, gridRemoved, cfg, supportRemoved, hoaWS, apodRemoved);

  // Draw PSFs and optical previews (detailed tab)
  const canvW = 200, canvH = 200;
  drawPSFCanvas('hoaPSFWith', psfDist_base, nPaddedBase, dxRetMmBase, canvW, canvH);
  drawPSFCanvas('hoaPSFRemoved', psfDist_removed, nPaddedRemoved, dxRetMmRemoved, canvW, canvH);

  // Unified optical preview (FFT pipeline, shared scale) — supports multi-stimulus
  var _hoaPreviewMode = (document.getElementById('cfgPreviewStimulus') || {}).value || 'letters';
  var _hoaPreviewOn = (typeof shouldRenderPreview === 'function')
    ? shouldRenderPreview()
    : (_hoaPreviewMode !== 'off');
  if (_hoaPreviewOn) {
    drawPairedPreview(
      'hoaOptotypeWith', 'hoaOptotypeRemoved',
      psfDist_base, psfDist_removed, nPaddedBase, cfg, dxRetMmBase,
      _hoaPreviewMode, canvW, canvH,
      psfProviderBase, psfProviderRemoved, 0.0,
      { mB: nPaddedRemoved, dxRetMmB: dxRetMmRemoved }
    );
    drawPairedPreview(
      'hoaInlineOptWith', 'hoaInlineOptRemoved',
      psfDist_base, psfDist_removed, nPaddedBase, cfg, dxRetMmBase,
      _hoaPreviewMode, 100, 100,
      psfProviderBase, psfProviderRemoved, 0.0,
      { mB: nPaddedRemoved, dxRetMmB: dxRetMmRemoved }
    );
  } else {
    ['hoaOptotypeWith','hoaOptotypeRemoved','hoaInlineOptWith','hoaInlineOptRemoved'].forEach(function(id) {
      var el = document.getElementById(id); if (el) el.innerHTML = '<span style="color:#aaa;font-size:0.8em;">Preview off</span>';
    });
  }

  // Build modeList from hoaRecipe for report generation
  var modeList;
  if (hoaRecipe.useGenericRemoval) {
    var modeNames;
    if (hoaRecipe.preset === 'custom' && hoaRecipe.customModeNames) {
      modeNames = hoaRecipe.customModeNames;
    } else if (hoaRecipe.preset === 'all_but_sa') {
      modeNames = ['coma', 'trefoil', 'sa2', 'quadrafoil', 'order5', 'order6'];
    } else {
      modeNames = ['coma', 'trefoil', 'sa', 'sa2', 'quadrafoil', 'order5', 'order6'];
    }
    modeList = buildNamedModeList(modeNames);
  } else {
    modeList = [{ n: 1, m: 1 }, { n: 1, m: -1 }, { n: 3, m: 1 }, { n: 3, m: -1 }];
  }

  // Generate report — express results as gain from removing HOA
  const hoaReportData = buildHOAConclusionHTML(metrics, modeList);
  (/** @type {HTMLElement} */ (mustGetEl('hoaReport'))).innerHTML = hoaReportData.reportHtml;
  const hoaGainLevel = hoaReportData.hoaGainLevel;

  // Populate inline compact summary in step 5 box
  const hoaVAData = updateHOAInlineSummary(metrics, modeList, tfBase, tfRemoved, metrics.distIdx_base, metrics.distIdx_removed);

  // Store results for Gatinel Report
  var hoaLinesLost = (hoaVAData.vaBaseHOA.logMAR - hoaVAData.vaRemovedHOA.logMAR) / 0.10; // positive = HOA cost lines
  var preset = hoaRecipe.preset;
  APP.appState.hoaImpact = {
    implantName: implantData.name, pupilDiam: pupilDiam, preset: preset,
    modeLabels: modeList.map(function(m) { return 'Z(' + m.n + ',' + m.m + ')'; }).join(', '),
    strehlBase: metrics.strehlBase, strehlRemoved: metrics.strehlRemoved, strehlLossPct: metrics.strehlLossPct,
    dof50_base: metrics.dof50_base, dof50_removed: metrics.dof50_removed,
    auc50_base: metrics.auc50_base, auc50_removed: metrics.auc50_removed,
    vaBase: hoaVAData.vaBaseHOA, vaRemoved: hoaVAData.vaRemovedHOA, linesLost: hoaLinesLost,
    impactLevel: hoaGainLevel
  };

  setLocalProgress('hoaProgressFill', 100);
  // Scroll to inline summary in step 5
  var hoaInlEl = /** @type {HTMLElement|null} */ (document.getElementById('hoaInlineSummary'));
  if (hoaInlEl) setTimeout(function() { hoaInlEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }, 120);
  await new Promise(requestAnimationFrame);
  setLocalProgress('hoaProgressFill', 0);
}

function scrollToHOADetailedReport() {
  // Activate the HOA Impact tab in the lower results panel
  var tabBtn = /** @type {HTMLElement} */ (document.querySelector('[data-tab="tabHOAImpact"]'));
  if (tabBtn) tabBtn.click();
  var area = /** @type {HTMLElement|null} */ (document.getElementById('hoaResultsArea'));
  if (area) {
    area.style.display = 'block';
    setTimeout(function() { area.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 100);
  }
}

function closeHOADetailedReport() {
  var area = /** @type {HTMLElement|null} */ (document.getElementById('hoaResultsArea'));
  if (area) area.style.display = 'none';
  var step5 = /** @type {HTMLElement|null} */ (document.getElementById('wfStep5'));
  if (step5) setTimeout(function() { step5.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 100);
}

function scrollToPoseDetailedReport() {
  // Activate the Centration tab in the lower results panel
  var tabBtn = /** @type {HTMLElement} */ (document.querySelector('[data-tab="tabCentration"]'));
  if (tabBtn) tabBtn.click();
  const resultsPanel = document.getElementById('resultsPanel');
  if (resultsPanel) resultsPanel.style.display = 'block';
  var area = /** @type {HTMLElement|null} */ (document.getElementById('poseResultsArea'));
  if (area) {
    area.style.display = 'block';
    setTimeout(function() { area.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 100);
  }
}

function closePoseDetailedReport() {
  var area = /** @type {HTMLElement|null} */ (document.getElementById('poseResultsArea'));
  if (area) area.style.display = 'none';
  var step6 = /** @type {HTMLElement|null} */ (document.getElementById('wfStep6'));
  if (step6) setTimeout(function() { step6.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 100);
}

// Helper to draw PSF on canvas (zoomed to central ~100µm)
function drawPSFCanvas(elementId, psf, m, dxRetMm, w, h) {
  const container = document.getElementById(elementId);
  if (!container) return;
  const canvas = /** @type {HTMLCanvasElement} */ (document.createElement('canvas'));
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');

  const mid = Math.floor(m / 2);
  // Zoom to central 100µm radius
  const radiusMm = 0.05; // 50µm radius = 100µm diameter
  const halfSpan = Math.ceil(radiusMm / dxRetMm);
  const span = Math.min(halfSpan * 2, m);
  const i0 = Math.max(0, mid - halfSpan);
  const i1 = Math.min(m, mid + halfSpan);

  // Find max in zoomed region
  let maxVal = 0;
  for (let i = i0; i < i1; i++) {
    for (let j = i0; j < i1; j++) {
      maxVal = Math.max(maxVal, psf[i * m + j]);
    }
  }
  maxVal = Math.max(maxVal, 1e-10);

  // Use log scale for better visualization (jet colormap, matching main PSF panels)
  const logMax = Math.log10(maxVal);
  const logMin = logMax - 3; // 3 orders of magnitude

  const imgData = ctx.createImageData(w, h);
  const data = imgData.data;
  for (let iy = 0; iy < h; iy++) {
    for (let ix = 0; ix < w; ix++) {
      const psf_i = i0 + Math.floor(((iy / h) * (i1 - i0)));
      const psf_j = i0 + Math.floor(((ix / w) * (i1 - i0)));
      const rawVal = psf[psf_i * m + psf_j];
      const logVal = rawVal > 0 ? Math.log10(rawVal) : logMin;
      const t = Math.max(0, Math.min(1, (logVal - logMin) / (logMax - logMin)));
      const rgb = jetColor(t);
      const idx = (iy * w + ix) * 4;
      data[idx] = rgb[0];
      data[idx + 1] = rgb[1];
      data[idx + 2] = rgb[2];
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(imgData, 0, 0);

  // Add scale bar
  const scaleBarUm = 20;
  const scaleBarPx = (scaleBarUm * 1e-3 / dxRetMm) / (i1 - i0) * w;
  ctx.fillStyle = 'rgba(255,255,255,0.7)';
  ctx.fillRect(8, h - 20, scaleBarPx + 50, 16);
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(10, h - 10);
  ctx.lineTo(10 + scaleBarPx, h - 10);
  ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.font = '10px sans-serif';
  ctx.fillText(scaleBarUm + ' µm', 12 + scaleBarPx, h - 6);

  container.innerHTML = '';
  container.appendChild(canvas);
}

// ── Read all simulation parameters from UI ──
// Returns a plain context object with no DOM references.
function readSimulationUI(cfg) {
  // Pupil mode
  var pupilModeEl = /** @type {HTMLSelectElement|null} */ (document.getElementById('cfgPupilMode'));
  var pupilMode = pupilModeEl ? pupilModeEl.value : 'all';
  var pupils;

  if (pupilMode === 'single') {
    var singleEl = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgSinglePupil'));
    pupils = parsePupilListText(singleEl ? singleEl.value : '4.0', [4.0]);
  } else if (pupilMode === 'custom') {
    var customEl = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgCustomPupil'));
    pupils = parsePupilListText(customEl ? customEl.value : '3.0, 4.5', [3.0, 4.5]);
  } else {
    var pupilsEl = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgPupils'));
    pupils = parsePupilListText(pupilsEl ? pupilsEl.value : '3.0', [3.0]);
  }

  // Toric correction
  var astigCheckEl = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgToricEnable'));
  var compareAstig = astigCheckEl ? astigCheckEl.checked : false;
  var astigFracEl = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgAstigFrac'));
  var astigFrac = astigFracEl ? parseInt(astigFracEl.value) / 100 : 0;
  var axisMisalignEl = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgAxisMisalign'));
  var axisMisalignDeg = parseFloatSafe(axisMisalignEl ? axisMisalignEl.value : '0', 0);
  // Toric strategy is fixed to Min-WF-RMS (Zernike astig fit) since Max-IQ
  // has been retired in favour of the Toric Tolerance analysis.
  var toricMode = 'minRMS';

  // HOA correction
  var hoaCheckEl = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgHOAEnable'));
  var compareHOA = hoaCheckEl ? hoaCheckEl.checked : false;
  var hoaRecipe = compareHOA ? readHOARecipeFromUI() : null;

  // Perfect synthetic comparator cornea
  var perfCornealEl = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgComparePerfectCornea'));
  var comparePerfectCornea = perfCornealEl ? perfCornealEl.checked : false;
  var perfectCorneaSA = (function() {
    var saEl = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgPerfectCorneaSA'));
    var v = saEl ? parseFloat(saEl.value) : NaN;
    return Number.isFinite(v) ? v : DEFAULT_ISO_CORNEA_SA_UM_6MM;
  })();

  // Effective flags (perfect cornea triggers toric and HOA branches)
  var effectiveCompareHOA = compareHOA || comparePerfectCornea;
  var effectiveCompareAstig = compareAstig || effectiveCompareHOA;

  // Build implant list (single or multi-compare)
  var isImplantCompare = APP.appState.pentacam.implantCompareMode
    && APP.appState.pentacam.implants.length >= 2;
  var implantList;
  if (isImplantCompare) {
    var checkedIds = new Set();
    document.querySelectorAll('.implantCompareCheck:checked').forEach(cb => {
      var input = /** @type {HTMLInputElement} */ (cb);
      checkedIds.add(input.value);
    });
    var selectedImplants = APP.appState.pentacam.implants.filter(imp => checkedIds.has(imp.id));
    // R105d — propagate isCorneaOnly so the virtual "No IOL (cornea only)"
    // implant routes correctly downstream (otherwise data=null causes
    // sampleImplant to fail and the entry is silently skipped from the
    // results).
    implantList = selectedImplants.map(imp => ({
      id: imp.id, name: imp.name, color: imp.color, data: imp.data,
      isCorneaOnly: !!imp.isCorneaOnly, category: imp.category
    }));
  } else {
    var checkedCb = document.querySelector('.implantCompareCheck:checked');
    var selId = checkedCb ? (/** @type {HTMLInputElement} */ (checkedCb)).value : selectEl('cfgSingleImplantSelect').value;
    var selImp = APP.appState.pentacam.implants.find(imp => imp.id === selId);
    if (selImp) {
      implantList = [{ id: selImp.id, name: selImp.name, color: selImp.color, data: selImp.data,
        isCorneaOnly: !!selImp.isCorneaOnly, category: selImp.category }];
    } else {
      // R112 — if the selector is unavailable/stale, prefer a data-backed
      // real IOL. Only fall back to the virtual No-IOL diagnostic when it is
      // genuinely the only available entry.
      var fallback = APP.appState.pentacam.implants.find(function(imp) { return imp && !imp.isCorneaOnly && imp.data; })
        || APP.appState.pentacam.implants[0]
        || null;
      implantList = [{ id: fallback ? fallback.id : 'single', name: fallback ? fallback.name : 'Implant',
        color: fallback ? fallback.color : IMPLANT_COLORS[0],
        data: fallback ? fallback.data : APP.appState.pentacam.implant,
        isCorneaOnly: !!(fallback && fallback.isCorneaOnly),
        category: fallback ? fallback.category : undefined }];
    }
  }

  // Always read the "Outputs to compute" selector (applies to both single and multi)
  var compareOutputs = 'all';
  var outSel = /** @type {HTMLSelectElement|null} */ (document.getElementById('cfgCompareOutputs'));
  if (outSel) compareOutputs = outSel.value;

  // Override pupil list in multi-implant compare mode
  if (isImplantCompare) {
    var pupilSel = /** @type {HTMLSelectElement|null} */ (document.getElementById('cfgComparePupilMode'));
    if (pupilSel) {
      var pv = pupilSel.value;
      if (pv === 'single3') { pupils.length = 0; pupils.push(3.0); }
      else if (pv === 'single4') { pupils.length = 0; pupils.push(4.0); }
      else if (pv === 'single45') { pupils.length = 0; pupils.push(4.5); }
      else if (pv === 'single5') { pupils.length = 0; pupils.push(5.0); }
      else if (pv === 'small') { pupils.length = 0; pupils.push(2.0, 3.0); }
      else if (pv === 'medium') { pupils.length = 0; pupils.push(3.0, 4.0); }
      else if (pv === 'large') { pupils.length = 0; pupils.push(4.0, 5.0); }
    }
  }

  return {
    pupils: pupils,
    compareAstig: compareAstig, astigFrac: astigFrac, axisMisalignDeg: axisMisalignDeg, toricMode: toricMode,
    compareHOA: compareHOA, hoaRecipe: hoaRecipe,
    comparePerfectCornea: comparePerfectCornea, perfectCorneaSA: perfectCorneaSA,
    effectiveCompareHOA: effectiveCompareHOA,
    effectiveCompareAstig: effectiveCompareAstig,
    isImplantCompare: isImplantCompare, implantList: implantList,
    compareOutputs: compareOutputs
  };
}

// ── Render simulation outputs: plots, matrices, report ──
async function renderSimulationOutputs(allResults, cfg, skippedPupils, opts) {
  var isImplantCompare = opts.isImplantCompare;
  var compareOutputs = opts.compareOutputs;
  var effectiveCompareAstig = opts.effectiveCompareAstig;
  var effectiveCompareHOA = opts.effectiveCompareHOA;
  var comparePerfectCornea = opts.comparePerfectCornea;

  setProgress(90, 'Generating plots...');
  await sleep(0);

  // Determine which outputs to render
  // In single-implant mode, render all outputs regardless of selector (legacy behaviour),
  // UNLESS user explicitly chose optotype_distance (skip heavy TF/PSF rendering).
  var _singleFull = !isImplantCompare && compareOutputs !== 'optotype_distance' && compareOutputs !== 'optotype_only';
  var doOptotype = _singleFull || compareOutputs === 'all' || compareOutputs === 'optotype' || compareOutputs === 'optotype_only' || compareOutputs === 'optotype_distance';
  var doPSF = _singleFull || compareOutputs === 'all' || compareOutputs === 'psf';
  var doTF = _singleFull || (compareOutputs !== 'optotype_only' && compareOutputs !== 'optotype_distance');
  var doMetrics = _singleFull || compareOutputs === 'all' || compareOutputs === 'metrics';

  // Auto-switch to the relevant tab BEFORE rendering plots so the container is visible
  var autoTab = 'tabMatrix';
  if (compareOutputs !== 'all' && (isImplantCompare || compareOutputs === 'optotype_distance' || compareOutputs === 'optotype_only')) {
    if (compareOutputs === 'tf') autoTab = 'tabTF';
    else if (compareOutputs === 'optotype' || compareOutputs === 'optotype_only' || compareOutputs === 'optotype_distance') autoTab = 'tabMatrix';
    else if (compareOutputs === 'psf') autoTab = 'tabPSFMatrix';
    else if (compareOutputs === 'metrics') autoTab = 'tabMetrics';
  }
  document.querySelectorAll('#tabBar .tab').forEach(function(t) {
    var elem = /** @type {HTMLElement} */ (t);
    elem.classList.toggle('active', (/** @type {HTMLElement} */ (elem)).dataset.tab === autoTab);
  });
  document.querySelectorAll('.tab-content').forEach(function(t) {
    var elem = /** @type {HTMLElement} */ (t);
    elem.classList.toggle('active', elem.id === autoTab);
  });

  // Through-focus plots
  APP.uiState.skippedPupils = skippedPupils;
  if (doTF) {
    plotThroughFocus(allResults, cfg, effectiveCompareAstig, effectiveCompareHOA, comparePerfectCornea, isImplantCompare);
  } else {
    // MTFa is computed systematically (cost ~3%), so the TF data is always
    // available in `allResults[i].tfRows`. Even when we skip the heavy
    // through-focus plot rendering (optotype_only / optotype_distance modes),
    // we publish APP.appState.tf so the Reading TF chart can still pull
    // MTFa curves and combine them with the readability data.
    var _hasToric_ot   = (effectiveCompareAstig || effectiveCompareHOA || comparePerfectCornea) && allResults.some(function(r){ return r && r.toric; });
    var _hasHOA_ot     = (effectiveCompareHOA || comparePerfectCornea) && allResults.some(function(r){ return r && r.hoa; });
    var _hasPerfect_ot = comparePerfectCornea && allResults.some(function(r){ return r && r.perfect; });
    var _toricEn_ot    = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgToricEnable'));
    APP.appState.tf = {
      results: allResults,
      cfg: cfg,
      hasToric: _hasToric_ot,
      hasHOA: _hasHOA_ot,
      hasPerfect: _hasPerfect_ot,
      implantCompare: !!isImplantCompare,
      compareAstigChecked: !!(_toricEn_ot && _toricEn_ot.checked)
    };
    APP.allResultsCache = allResults;
  }

  // Wavefront maps
  plotWavefrontMaps(allResults, cfg);

  // Optotype matrix
  if (doOptotype) {
    setProgress(95, 'Optotype matrix...');
    await sleep(0);
    await plotOptotypeMatrix(allResults, cfg, effectiveCompareAstig, effectiveCompareHOA, comparePerfectCornea, isImplantCompare, compareOutputs === 'optotype_distance');
  }

  // PSF matrix
  if (doPSF) {
    setProgress(97, 'PSF matrix...');
    await sleep(0);
    await plotPSFMatrix(allResults, cfg, effectiveCompareAstig, effectiveCompareHOA, comparePerfectCornea, isImplantCompare);
  }

  if (doMetrics) {
    setProgress(98, 'Computing metrics...');
    await sleep(0);
    await plotOpticalMetricsTab(allResults, cfg, isImplantCompare);
  }

  // Cornea maps
  plotCorneaMaps(pentacamData || null);

  setProgress(100, T('completed'));
  log('═══════════════════════════════════════════════');
  log('  ' + T('completed'));
  log('═══════════════════════════════════════════════');

  // Scroll to results
  var resultsEl = /** @type {HTMLElement|null} */ (document.getElementById('resultsPanel'));
  if (resultsEl) {
    setTimeout(function() { resultsEl.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 100);
  }

  // Generate report
  generateReport();
}

/**
 * Main simulation entry point. For each pupil diameter × implant combination:
 *   1. Builds pupil grid and samples corneal + implant wavefronts
 *   2. Optionally applies toric correction and/or HOA removal
 *   3. Removes piston/tilt/defocus to get residual aberration wavefront
 *   4. Sweeps through focus computing PSF → MTF → Strehl → VSOTF → MTFa at each vergence
 *   5. Stores results and delegates rendering to renderSimulationOutputs()
 */
/**
 * Log simulation header to the console panel.
 * @param {object} cfg - runtime config
 * @param {object} ui  - result of readSimulationUI
 */
function _simLogHeader(cfg, ui) {
  log('═══════════════════════════════════════════════');
  log('  ' + T('simTitle'));
  log('═══════════════════════════════════════════════');
  log('  ' + T('corneaModelLabel') + ' : ' + cfg.corneaModel);
  log('  ' + T('pupilsLabel') + ' : ' + ui.pupils.join(', ') + ' mm');
  log('  ' + T('grid') + ' : ' + cfg.gridN + ' × ' + cfg.gridN + ', pad ×' + cfg.padFactor);
  if (APP.uiState.selectedSimPose && hasNonZeroIOLPose(APP.uiState.selectedSimPose)) {
    log('  \u25b8 IOL pose : ' + formatPoseShort(APP.uiState.selectedSimPose));
  }
  if (ui.effectiveCompareAstig) log('  \u25b8 ' + T('toricCompare') + ' : ' + (ui.astigFrac * 100).toFixed(0) + '% ' + T('correction'));
  if (ui.effectiveCompareAstig) log('  \u25b8 Toric strategy : Min-WF-RMS (Z2±2 subtraction baseline)');
  if (ui.comparePerfectCornea) {
    log('  \u25b8 Perfect cornea reference : Z(4,0) = ' + ui.perfectCorneaSA.toFixed(2) + ' µm @ 6 mm');
  }
  log('');
  if (APP.appState.pentacam.wavefront) {
    var wf = APP.appState.pentacam.wavefront;
    log('  \u25b8 OPDScan wavefront : ' + (wf.patientName || '') + ' \u2014 ' + formatEyeLabel(wf.eye) + ' \u2014 order ' + wf.maxOrder + ' @ ' + wf.refPupilMm.toFixed(1) + ' mm');
  }
  if (cfg.polyEnabled) {
    log('  \u25b8 Polychromatic mode: ' + cfg.polySpectrum.length + ' wavelengths, ref=' + cfg.polyRefWavelengthNm + ' nm');
    log('    Spectrum: ' + cfg.polySpectrum.map(function(s) { return s.nm + 'nm (' + (s.weight * 100).toFixed(0) + '%)'; }).join(', '));
  } else {
    log('  \u25b8 Monochromatic mode: ' + cfg.wavelength + ' nm');
  }
  if (ui.isImplantCompare) {
    log('  \u25b8 Multi-implant comparison: ' + ui.implantList.map(function(i) { return i.name; }).join(', '));
    log('  \u25b8 Compare pupils: ' + ui.pupils.join(', ') + ' mm | Outputs: ' + ui.compareOutputs);
  }
}

/**
 * R108 — return the right cfg for a delegated residual-case branch (toric,
 * HOA-removed, perfect-cornea). When the per-implant cornea-only flag is
 * carried on the ctx, we return a cfg clone with the `_corneaOnlyImplant`
 * flag set so simulateResidualCase keeps zero IOL OPD + per-pupil refit.
 * Otherwise the caller's cfg is returned untouched.
 */
function _simCfgForResidualBranch(ctx) {
  if (ctx && ctx.isCorneaOnly) {
    return Object.assign({}, ctx.cfg, { _corneaOnlyImplant: true });
  }
  return ctx ? ctx.cfg : null;
}

/**
 * Run toric-corrected comparison for one pupil.
 * @param {object} ctx - { corneaOPD, wi, grid, N, cfg, vergences, vergCache, psfDL, dxRetMm, nPadded, sharedWS, sceApod, opticsSupport, astigFrac, axisMisalignDeg, pupil, isCorneaOnly }
 * @returns {Promise<object|null>} toric result to attach, or null
 */
async function _simRunToricCase(ctx) {
  // Correct at the CORNEA plane first, then route the corrected cornea through
  // the same propagation + focus + PSF pipeline as the base simulation.  The
  // previous implementation combined corrected-cornea + IOL directly on the
  // original grid, bypassing ray-slope / Dai propagation whenever the base
  // simulation had enabled it.
  var astigResult = removeCornealAstigmatismWithUncertainty(ctx.corneaOPD, ctx.grid.X, ctx.grid.Y, ctx.grid.mask, ctx.N, ctx.pupil / 2, ctx.astigFrac, 0, ctx.axisMisalignDeg);
  var sim = await simulateResidualCase(
    astigResult.corrected, ctx.wi, ctx.grid, _simCfgForResidualBranch(ctx), ctx.vergences, ctx.vergCache,
    ctx.psfDL, ctx.dxRetMm, ctx.nPadded, null, ctx.sharedWS, ctx.sceApod, ctx.opticsSupport,
    ctx.focusRefA3
  );
  if (!sim || sim.blocked) {
    log('    ── [TORIC] skipped — propagated optical pipeline blocked' + (sim && sim.blockedReason ? ' (' + sim.blockedReason + ')' : ''));
    return sim || null;
  }
  var tfRows_t = sim.tfRows, bestIdx_t = sim.bestIdx, distIdx_t = sim.distIdx;

  var astigSumSq = 0, astigN = 0;
  for (var j = 0; j < ctx.N; j++) if (ctx.grid.mask[j]) { astigSumSq += astigResult.astig[j] * astigResult.astig[j]; astigN++; }
  var astigRMS = Math.sqrt(astigSumSq / (astigN || 1));

  log('    ── ' + T('toricAstigRMS') + ' = ' + astigRMS.toFixed(3) + ' µm');
  if (astigResult.astigInfo.originalMag) {
    log('    ── [TORIC] Original astig: ' + astigResult.astigInfo.originalMag.toFixed(3) + ' µm @ ' + astigResult.astigInfo.originalAxisDeg.toFixed(1) + '°');
    log('    ── [TORIC] Removal: ' + astigResult.astigInfo.removalMag.toFixed(3) + ' µm @ ' + astigResult.astigInfo.correctedAxisDeg.toFixed(1) + '°');
  }
  log('    ── ' + T('toricDistFocus') + ' (' + tfRows_t[distIdx_t].vergence.toFixed(2) + ' D) : Strehl=' + tfRows_t[distIdx_t].strehl.toFixed(4) + ', MTF50=' + tfRows_t[distIdx_t].mtf50.toFixed(4));
  log('    ── ' + T('toricBestFocus') + ' (' + tfRows_t[bestIdx_t].vergence.toFixed(2) + ' D) : Strehl=' + tfRows_t[bestIdx_t].strehl.toFixed(4) + ', MTF50=' + tfRows_t[bestIdx_t].mtf50.toFixed(4));

  return {
    residual: sim.residual, tfRows: tfRows_t, bestIdx: bestIdx_t, distIdx: distIdx_t,
    corneaOPD: astigResult.corrected, corneaOPDUsed: sim.corneaOPDUsed,
    astigRemoved: astigResult.astig, astigRMS: astigRMS,
    focusInfo: sim.focusInfo, grid: sim.gridUsed || ctx.grid, mask: sim.maskUsed || ctx.grid.mask,
    zernikeProp: sim.zernikeProp, opticsSupport: sim.opticsSupportUsed,
    psfDL: sim.psfDLUsed, dxRetMm: sim.dxRetMmUsed, nPadded: sim.nPaddedUsed,
    // R109 — propagate cornea-only contract to per-mode CSV metadata.
    isCorneaOnly: !!ctx.isCorneaOnly,
    effectiveDefocusMode: sim.effectiveDefocusMode
  };
}

/**
 * Max-Optical-Quality toric case — RETIRED.
 * Superseded by the opt-in Toric Tolerance analysis (see _runToricToleranceAnalysis).
 * Kept as a no-op stub so legacy callers don't explode.
 */
async function _simRunToricMaxIQCase(/* ctx */) {
  return null;
}

/**
 * Run HOA-corrected comparison for one pupil.
 * @param {object} ctx - { baseCorneaOPD, wi, grid, N, cfg, vergences, vergCache, psfDL, dxRetMm, nPadded, sharedWS, sceApod, opticsSupport, hoaRecipe, pupil }
 * @returns {Promise<object|null>} HOA result to attach
 */
async function _simRunHOACase(ctx) {
  var _hoaRecipeEff = ctx.hoaRecipe || readHOARecipeFromUI();
  var hoaResult = applyHOARecipeToCornea(ctx.baseCorneaOPD, ctx.grid.X, ctx.grid.Y, ctx.grid.mask, ctx.N, ctx.pupil / 2, _hoaRecipeEff);
  var sim = await simulateResidualCase(
    hoaResult.corrected, ctx.wi, ctx.grid, _simCfgForResidualBranch(ctx), ctx.vergences, ctx.vergCache,
    ctx.psfDL, ctx.dxRetMm, ctx.nPadded, null, ctx.sharedWS, ctx.sceApod, ctx.opticsSupport,
    ctx.focusRefA3
  );
  if (!sim || sim.blocked) {
    log('    ── [HOA] skipped — propagated optical pipeline blocked' + (sim && sim.blockedReason ? ' (' + sim.blockedReason + ')' : ''));
    return sim || null;
  }
  var tfRows_h = sim.tfRows, bestIdx_h = sim.bestIdx, distIdx_h = sim.distIdx;

  log('    ── [HOA] preset=' + _hoaRecipeEff.preset + ', comaFrac=' + _hoaRecipeEff.comaFrac + ', saFrac=' + _hoaRecipeEff.saFrac);
  log('    ── [HOA] Best focus (' + tfRows_h[bestIdx_h].vergence.toFixed(2) + ' D) : Strehl=' + tfRows_h[bestIdx_h].strehl.toFixed(4) + ', MTF50=' + tfRows_h[bestIdx_h].mtf50.toFixed(4));

  return {
    residual: sim.residual, tfRows: tfRows_h, bestIdx: bestIdx_h, distIdx: distIdx_h,
    corneaOPD: hoaResult.corrected, corneaOPDUsed: sim.corneaOPDUsed,
    hoaRemoved: hoaResult.hoaRemoved, coeffs: hoaResult.coeffs,
    focusInfo: sim.focusInfo, grid: sim.gridUsed || ctx.grid, mask: sim.maskUsed || ctx.grid.mask,
    zernikeProp: sim.zernikeProp, opticsSupport: sim.opticsSupportUsed,
    psfDL: sim.psfDLUsed, dxRetMm: sim.dxRetMmUsed, nPadded: sim.nPaddedUsed,
    // R109 — propagate cornea-only contract to per-mode CSV metadata.
    isCorneaOnly: !!ctx.isCorneaOnly,
    effectiveDefocusMode: sim.effectiveDefocusMode
  };
}

/**
 * Run perfect-cornea (ISO SA) comparison for one pupil.
 * @param {object} ctx - { wi, grid, N, cfg, vergences, vergCache, psfDL, dxRetMm, nPadded, sharedWS, sceApod, opticsSupport, perfectCorneaSA, pupil }
 * @returns {Promise<object|null>} perfect result to attach
 */
async function _simRunPerfectCase(ctx) {
  var perfectRef = synthesizePerfectCorneaISOOPD(
    ctx.grid.X, ctx.grid.Y, ctx.grid.mask, ctx.N, ctx.pupil / 2,
    { saRefUm6mm: ctx.perfectCorneaSA, refDiamMm: 6.0 }
  );
  var perfectSim = await simulateResidualCase(
    perfectRef.opd, ctx.wi, ctx.grid, _simCfgForResidualBranch(ctx), ctx.vergences, ctx.vergCache,
    ctx.psfDL, ctx.dxRetMm, ctx.nPadded, null, ctx.sharedWS, ctx.sceApod, ctx.opticsSupport,
    ctx.focusRefA3
  );
  // R109 — guard against fail-closed propagation: never dereference
  // perfectSim.tfRows[...] if the run was blocked.
  if (!perfectSim || perfectSim.blocked) {
    log('    -- [PERFECT] skipped — propagated optical pipeline blocked'
        + (perfectSim && perfectSim.blockedReason ? ' (' + perfectSim.blockedReason + ')' : ''));
    return perfectSim || null;
  }

  log('    -- [PERFECT] Reference cornea: only Z(4,0) = ' + perfectRef.saRefUm6mm.toFixed(3) + ' µm @ 6 mm (' + perfectRef.coeffAtPupil.toFixed(3) + ' µm at ' + ctx.pupil.toFixed(1) + ' mm)');
  log('    -- [PERFECT] Distance focus (' + perfectSim.tfRows[perfectSim.distIdx].vergence.toFixed(2) + ' D) : Strehl=' + perfectSim.tfRows[perfectSim.distIdx].strehl.toFixed(4) + ', MTF50=' + perfectSim.tfRows[perfectSim.distIdx].mtf50.toFixed(4));
  log('    -- [PERFECT] Best focus (' + perfectSim.tfRows[perfectSim.bestIdx].vergence.toFixed(2) + ' D) : Strehl=' + perfectSim.tfRows[perfectSim.bestIdx].strehl.toFixed(4) + ', MTF50=' + perfectSim.tfRows[perfectSim.bestIdx].mtf50.toFixed(4));

  return {
    residual: perfectSim.residual, tfRows: perfectSim.tfRows,
    bestIdx: perfectSim.bestIdx, distIdx: perfectSim.distIdx,
    corneaOPD: perfectRef.opd, coeffs: { sa: perfectRef.coeffAtPupil },
    saRefUm6mm: perfectRef.saRefUm6mm, refDiamMm: perfectRef.refDiamMm,
    focusInfo: perfectSim.focusInfo,
    grid: perfectSim.gridUsed || ctx.grid, mask: perfectSim.maskUsed || ctx.grid.mask,
    zernikeProp: perfectSim.zernikeProp, opticsSupport: perfectSim.opticsSupportUsed,
    psfDL: perfectSim.psfDLUsed, dxRetMm: perfectSim.dxRetMmUsed, nPadded: perfectSim.nPaddedUsed,
    // R109 — propagate cornea-only contract to per-mode CSV metadata.
    isCorneaOnly: !!ctx.isCorneaOnly,
    effectiveDefocusMode: perfectSim.effectiveDefocusMode
  };
}

async function runSimulation() {
  if (simRunning) return;
  simRunning = true;
  clearAbort();

  clearMatrixCellCache();
  const btn = /** @type {HTMLInputElement|null} */ (document.getElementById('btnRun'));
  const wrap = /** @type {HTMLElement|null} */ (document.getElementById('btnRunWrap'));
  enterComputingState('btnRunLabel', 'btnRunCancel', 'btnRunWrap', 'Computing\u2026');
  consoleEl.textContent = '';
  (/** @type {HTMLElement} */ (mustGetEl('resultsPanel'))).style.display = 'block';

  let cfg;
  try {
    cfg = readRuntimeConfig();
  } catch (e) {
    notifyError(e.message); btn.disabled = false; simRunning = false; exitComputingState('btnRunLabel', 'btnRunCancel', 'btnRunWrap'); return;
  }

  // ── Read all UI parameters into a plain context ──
  const ui = readSimulationUI(cfg);
  const pupils = ui.pupils;
  const astigFrac = ui.astigFrac;
  const axisMisalignDeg = ui.axisMisalignDeg;
  const hoaRecipe = ui.hoaRecipe;
  const comparePerfectCornea = ui.comparePerfectCornea;
  const perfectCorneaSA = ui.perfectCorneaSA;
  const effectiveCompareHOA = ui.effectiveCompareHOA;
  const effectiveCompareAstig = ui.effectiveCompareAstig;
  const isImplantCompare = ui.isImplantCompare;
  const implantList = ui.implantList;
  const compareOutputs = ui.compareOutputs;

  try {

  // ── Log simulation header (delegated) ──
  _simLogHeader(cfg, ui);

  const allResults = [];
  const skippedPupils = [];
  const totalSteps = pupils.length * implantList.length;
  let stepCount = 0;
  const _N = cfg.gridN * cfg.gridN;
  const _totalOPDBuf = new Float64Array(_N);
  // (_residualBuf removed — each pupil now allocates its own residual array)

  // ─────────────────────────────────────────────────────────────────────
  //   Incremental cache : reuse per-implant×pupil results when the
  //   "context signature" is unchanged. The signature captures every
  //   non-implant input that affects the result (cornea source,
  //   toggles, HOA recipe, vergence range, grid resolution…).
  //   When the user adds/removes implants in multi-mode without
  //   touching anything else, only the new (implantId, pupilMm) pairs
  //   are computed. See APP.appState.simCache for the store.
  // ─────────────────────────────────────────────────────────────────────
  function _hashFloat32(arr) {
    if (!arr || !arr.length) return 'null';
    // Fast 32-bit FNV-ish hash on a stride-sampled view (cheap, deterministic).
    var h = 2166136261 >>> 0;
    var step = Math.max(1, Math.floor(arr.length / 256));
    for (var i = 0; i < arr.length; i += step) {
      var v = arr[i];
      if (!Number.isFinite(v)) v = 0;
      // Encode the float bits via Float32Array view tricks
      var b = (Math.imul(Math.round(v * 1e6) | 0, 16777619) ^ h) >>> 0;
      h = b;
    }
    return ('00000000' + h.toString(16)).slice(-8) + '_' + arr.length;
  }
  // Audit A6.1 — robust hash that walks INTO objects to find numeric
  // arrays, instead of returning 'null' silently when fed a wrapper.
  // Previously _hashFloat32(_ps.elevation) returned 'null' because
  // _ps.elevation is an object containing { back: Float32Array, front:
  // Float32Array, … } rather than a flat array. Two genuinely different
  // corneas could then share the same context signature.
  function _hashElevationObject(obj) {
    if (!obj) return 'null';
    if (obj.length != null && typeof obj[0] === 'number') return _hashFloat32(obj);
    var parts = [];
    Object.keys(obj).sort().forEach(function (k) {
      var v = obj[k];
      if (v && v.length != null && typeof v[0] === 'number') {
        parts.push(k + ':' + _hashFloat32(v));
      } else if (v && typeof v === 'object') {
        // Recurse one level — captures wavefront.opd, .x, .y typical layouts.
        Object.keys(v).sort().forEach(function (k2) {
          var v2 = v[k2];
          if (v2 && v2.length != null && typeof v2[0] === 'number') {
            parts.push(k + '.' + k2 + ':' + _hashFloat32(v2));
          }
        });
      }
    });
    return parts.length ? parts.join('|') : 'empty_obj';
  }
  // Cornea source signature : we identify the cornea by which dataset is
  // active, plus a deep hash of the underlying elevation/wavefront.
  var _ps = APP.pentacamStore || {};
  var _corneaSig = JSON.stringify({
    instrument: _ps.instrument || null,
    corneaId: _ps.currentCorneaId || null,
    wavefrontId: _ps.selectedWavefrontId || null,
    // Audit A6.1 — deep hash so two distinct corneas never collide.
    elevHash: _hashElevationObject(_ps.elevation),
    wfHash:   _hashElevationObject(_ps.wavefront)
  });
  // R110 — cache signature must follow the same fallback ladder as the optical
  // pipeline. In the extracted audit pack readRuntimeConfig() is outside the
  // bundle; if it does not copy a DOM field into cfg, the cache still has to
  // invalidate when the user changes propagation, ACD/ELP or focus mode.
  function _domVal(id, fallback) {
    try {
      var el = (typeof document !== 'undefined' && document.getElementById) ? document.getElementById(id) : null;
      return el && el.value != null && el.value !== '' ? el.value : fallback;
    } catch (_) { return fallback; }
  }
  function _domChecked(id, fallback) {
    try {
      var el = (typeof document !== 'undefined' && document.getElementById) ? document.getElementById(id) : null;
      return el ? el.checked !== false : fallback;
    } catch (_) { return fallback; }
  }
  function _domNum(id, fallback) {
    var v = parseFloat(_domVal(id, ''));
    return Number.isFinite(v) ? v : fallback;
  }
  var _bioSig = cfg.biometry || {};
  var _ctxSig = JSON.stringify({
    cornea: _corneaSig,
    // Audit A6.1 — read the canonical config keys (`wavelength`,
    // `polyEnabled`) AND the legacy aliases (`lambda`, `polychromatic`)
    // used elsewhere in the codebase. Either is captured ; missing both
    // surfaces as 'undef' rather than silently falling through.
    wavelength: cfg.wavelength != null ? cfg.wavelength : (cfg.lambda != null ? cfg.lambda : 'undef'),
    gridN: cfg.gridN, padFactor: cfg.padFactor,
    fEye: cfg.fEye != null ? cfg.fEye : 'undef',
    nAir: cfg.nAir != null ? cfg.nAir : 'undef',
    nCornea: cfg.nCornea != null ? cfg.nCornea : 'undef',
    nAq: cfg.nAq != null ? cfg.nAq : 'undef',
    vergMin: cfg.vergMin, vergMax: cfg.vergMax, vergStep: cfg.vergStep,
    mtfaMin: cfg.mtfaMinFreqDisplay, mtfaMax: cfg.mtfaMaxFreqDisplay,
    sce: !!cfg.sceEnabled, sceRho: cfg.sceRho != null ? cfg.sceRho : 0,
    poly: !!(cfg.polyEnabled || cfg.polychromatic),
    polyRefWavelengthNm: cfg.polyRefWavelengthNm != null ? cfg.polyRefWavelengthNm : 'undef',
    // R112 — full polychromatic cache identity. Changing the spectrum preset
    // or chromatic focus-shift table changes the computed PSF/MTF and must
    // invalidate cached through-focus rows.
    polyPreset: cfg.polyPreset || 'undef',
    polySpectrum: Array.isArray(cfg.polySpectrum)
      ? cfg.polySpectrum.map(function(line) {
          return [Number(line && line.nm) || 0, Number(line && line.weight) || 0];
        })
      : 'undef',
    polyShiftByNm: (function(m) {
      try {
        if (!m) return 'undef';
        if (m instanceof Map) return Array.from(m.entries()).sort(function(a,b){ return (+a[0]) - (+b[0]); });
        if (typeof m === 'object') return Object.keys(m).sort().map(function(k){ return [k, m[k]]; });
      } catch (_) {}
      return 'undef';
    })(cfg.polyShiftByNm),
    mtfUnits: cfg.mtfUnits || null,
    mtfSTMode: cfg.mtfSTMode || null,
    sign: cfg.sign, scale: cfg.scale,
    toric: !!effectiveCompareAstig,
    hoa: !!effectiveCompareHOA,
    perfect: !!comparePerfectCornea,
    astigFrac: astigFrac, axisMisalignDeg: axisMisalignDeg,
    hoaRecipe: hoaRecipe, perfectCorneaSA: perfectCorneaSA,
    iolPoseDelta: APP.uiState.selectedSimPose || null,
    effectiveIolPose: (typeof getEffectivePose === 'function') ? getEffectivePose(APP.uiState.selectedSimPose || null) : (APP.uiState.selectedSimPose || null),
    apexPupilOffsetMm: cfg.apexPupilOffsetMm || null,
    // R154a — include the live R122 bridge value in the cache identity.
    // In browser runtime this comes from poseIntegration.js; in extracted
    // tests it may be absent, in which case cfg.apexPupilOffsetMm above is
    // still the manual/static fallback.
    r122PupilApertureOffset: (typeof getR122PupilApertureOffset === 'function') ? getR122PupilApertureOffset() : null,
    plannedSIA: (typeof window !== 'undefined' && typeof window.collectSiaSettingsFromDOM === 'function') ? window.collectSiaSettingsFromDOM() : null,
    // R109/R110 — pipeline-critical settings that change the computed OPD/PSF/MTF.
    // The fallback ladder reads cfg first, then DOM, so a headless test or
    // an extracted-module path still invalidates the cache when the user
    // changes propagation, ACD/ELP or focus mode.
    propagationEnabled: _domChecked('cfgZernikePropagation',
      cfg.propagationEnabled != null ? cfg.propagationEnabled !== false
      : (cfg.zernikePropagationEnabled != null ? cfg.zernikePropagationEnabled !== false : true)),
    propagationMethod: _domVal('cfgPropagationMethod', cfg.propagationMethod || cfg.zernikePropagationMethod || 'iol_plane_raybundle'),
    zernikeACD_mm: cfg.zernikeACD_mm != null ? cfg.zernikeACD_mm
      : (cfg.zernikeACDmm != null ? cfg.zernikeACDmm : _domNum('cfgZernikeACD', 'undef')),
    ACD_mm: cfg.ACD_mm != null ? cfg.ACD_mm : (_bioSig.ACD_mm != null ? _bioSig.ACD_mm : _domNum('cfgZernikeACD', 'undef')),
    ELP_mm: cfg.ELP_mm != null ? cfg.ELP_mm : (_bioSig.ELP_mm != null ? _bioSig.ELP_mm : 'undef'),
    E_mm: _bioSig.E_mm != null ? _bioSig.E_mm : 'undef',
    defocusMode: cfg.defocusMode || _domVal('cfgDefocusMode', 'perPupil'),
    defocusRefPupil: cfg.defocusRefPupil != null ? cfg.defocusRefPupil
      : (cfg.defocusRefPupilMm != null ? cfg.defocusRefPupilMm : _domNum('cfgDefocusRefPupil', 'undef')),
    legacyGlobalCorneaOnly: (typeof window !== 'undefined' && window.AIOLSCI_CORNEA_ONLY === true),
    // Only `optotype_distance` truly changes the simulation (narrow ±0.5 D
    // vergence sweep). Every other compareOutputs value uses the full
    // vergMin..vergMax range, so they share the same per-implant×pupil
    // results — just different rendering. Keep the cache valid across
    // those switches.
    narrowVergence: compareOutputs === 'optotype_distance'
  });

  if (!APP.appState.simCache || APP.appState.simCache.signature !== _ctxSig) {
    APP.appState.simCache = { signature: _ctxSig, entries: {} };
    log('  ▸ Sim cache: new context — full compute for all implant×pupil pairs');
  } else {
    var _cachedKeys = Object.keys(APP.appState.simCache.entries);
    log('  ▸ Sim cache: context unchanged — ' + _cachedKeys.length + ' cached entries available');
  }

  for (const currentImplant of implantList) {

    if (isImplantCompare) {
      log(`\n  ◆ Implant: ${currentImplant.name}`);
    }

    var focusRefInfo = null;
    var focusRefA3 = NaN;

    // R105 — the virtual "No IOL (cornea only)" implant skips the baseline
    // defocus fit entirely. simulateResidualCase will run in per-pupil
    // auto-refocus mode for this implant (see R104c local cfg override),
    // so a frozen reference a3 would be meaningless and could produce
    // NaN-saturated PSFs downstream.
    var _r105IsCorneaOnly = !!(currentImplant && currentImplant.isCorneaOnly);

    if (fixedDefocusEnabled(cfg) && !_r105IsCorneaOnly) {
      try {
        focusRefInfo = estimateBaselineReferenceDefocusA3(currentImplant, cfg);
        focusRefA3 = focusRefInfo.a3;

        log(
          '  ▸ Fixed retinal focus plane: defocus fitted at pupil ' +
          focusRefInfo.pupilMm.toFixed(1) + ' mm, a3=' +
          focusRefInfo.a3.toFixed(4) + ' µm/mm²' +
          ' (~' + focusRefInfo.approxPowerD.toFixed(3) + ' D paraxial)'
        );

        if (focusRefInfo.warning) {
          log('    WARNING at reference pupil: ' + focusRefInfo.warning);
        }
      } catch (e) {
        focusRefInfo = null;
        focusRefA3 = NaN;
        log('  WARNING: fixed-defocus mode disabled for this implant — ' + (e && e.message ? e.message : e));
      }
    } else if (_r105IsCorneaOnly) {
      log('  ▸ No IOL (cornea only) — per-pupil defocus refit (cornea\'s own focal plane).');
    }

  for (let pi = 0; pi < pupils.length; pi++) {
    const pupil = pupils[pi];
    stepCount++;
    setProgress((stepCount / totalSteps) * 100, `${currentImplant.name} — ${T('pupil')} ${pupil.toFixed(1)} mm...`);
    await sleep(0);

    // ── Cache lookup : if this (implant, pupil) was computed under the same
    //    context signature, reuse the entry verbatim. This is the win that
    //    makes incremental implant-list edits instant.
    var _cacheKey = currentImplant.id + '|' + pupil.toFixed(2);
    var _cachedEntry = APP.appState.simCache.entries[_cacheKey];
    if (_cachedEntry) {
      log(`  ${T('pupil')} ${pupil.toFixed(1)} mm — ✓ cached (${currentImplant.name})`);
      // Refresh the implant identity in case the user renamed/recolored it,
      // but keep all the heavy numerical fields untouched.
      _cachedEntry.implantId = currentImplant.id;
      _cachedEntry.implantName = currentImplant.name;
      _cachedEntry.implantColor = currentImplant.color;
      allResults.push(_cachedEntry);
      continue;
    }

    try {
      log(`  ${T('pupil')} ${pupil.toFixed(1)} mm ...`);
      const grid = buildPupilGrid(pupil, cfg.gridN, (typeof getR122PupilApertureOffset === 'function' ? getR122PupilApertureOffset() : null));
      if (typeof _ensurePupilGridWorld === 'function') _ensurePupilGridWorld(grid, cfg);
      const N = cfg.gridN * cfg.gridN;

      // Implant wavefront (with optional IOL pose from step 6)
      // R105 — for the virtual "No IOL (cornea only)" implant, bypass
      // sampleImplant and use a zero-OPD wavefront so totalOPD = corneaOPD.
      // The IOL pose is irrelevant in this branch.
      const simPoseEff = getEffectivePose(APP.uiState.selectedSimPose);
      const simPose = hasNonZeroIOLPose(simPoseEff) ? simPoseEff : null;
      let wi;
      if (_r105IsCorneaOnly) {
        wi = new Float64Array(N); // all zeros — implant contribution suppressed
      } else {
        wi = sampleImplant(currentImplant.data, grid.XWorld || grid.X, grid.YWorld || grid.Y, N, cfg.sign, cfg.scale, simPose);
        const implantCov = computeFiniteCoverage(wi, grid.mask);
        if (implantCov.pct < 99.5) {
          log(`    SKIP — implant coverage ${implantCov.pct.toFixed(1)}% in pupil ${pupil.toFixed(1)} mm (${implantCov.finite}/${implantCov.inside} valid)`);
          skippedPupils.push({ pupil, implant: currentImplant.name, reason: 'implant_coverage', coveragePct: implantCov.pct });
          continue;
        }
      }

      // Cornea OPD (routes to OPDScan wavefront, raytrace, or phase screen)
      ensureBestWavefrontSelected(grid);
      let corneaResult = getCurrentCorneaResult(grid, cfg);
      if (window.siaModel && typeof window.siaModel.applySiaToCorneaResultFromDOM === 'function') {
        corneaResult = window.siaModel.applySiaToCorneaResultFromDOM(corneaResult, grid, {});
      }

      // Check for warnings and invalid corneal OPD
      if (corneaResult.warning) {
        log('    WARNING: ' + corneaResult.warning);
      }
      if (!hasFiniteCornealOPD(corneaResult.opl_um, grid.mask)) {
        log('    SKIP — invalid corneal OPD for pupil ' + pupil.toFixed(1) + ' mm');
        skippedPupils.push({ pupil, implant: currentImplant.name, reason: 'cornea' });
        continue;
      }

      // Round 22 audit — base Run Simulations now uses the same canonical
      // residual-case backend as Toric Benefit and HOA Benefit.  The previous
      // base path reimplemented only the legacy Zernike propagation and then
      // called sweepThroughFocus() directly; it therefore bypassed the
      // ray-slope-full / Zemax-like branch and could disagree with the other
      // tabs under the same settings.
      const nPadded0 = cfg.gridN * cfg.padFactor;
      const sharedWS = createFFTWorkspace(cfg.gridN, cfg.padFactor);
      const sceApod0 = buildSCEApod(grid, cfg);
      const opticsSupport0 = prepareOpticsSupport(grid, cfg, sceApod0, sharedWS);
      const psfDL0 = opticsSupport0.psfDL;
      const dxRetMm0 = opticsSupport0.dxRetMm;

      const vergences = [];
      if (compareOutputs === 'optotype_distance') {
        var _distStep = cfg.vergStep;
        for (let v = 0.5; v >= -0.5 - 0.5 * _distStep; v -= _distStep)
          vergences.push(Math.round(v * 100) / 100);
      } else {
        for (let v = cfg.vergMax; v >= cfg.vergMin - 0.5 * cfg.vergStep; v -= cfg.vergStep)
          vergences.push(Math.round(v * 100) / 100);
      }
      const vergCache = null;

      // R105 — pass a cloned cfg with the per-implant cornea-only flag when
      // the current implant is the virtual "No IOL (cornea only)" entry.
      // simulateResidualCase will then bypass the IOL phase and force a
      // per-pupil defocus refit on this clone (caller's cfg untouched).
      const _simCfg = _r105IsCorneaOnly
        ? Object.assign({}, cfg, { _corneaOnlyImplant: true })
        : cfg;
      const simBase = await simulateResidualCase(
        corneaResult.opl_um, wi, grid, _simCfg, vergences, vergCache,
        psfDL0, dxRetMm0, nPadded0,
        async (vi, L) => {
          if (vi % 10 === 0) {
            setProgress(((stepCount - 1 + vi / vergences.length) / totalSteps) * 100,
              currentImplant.name + ' — Pupil ' + pupil.toFixed(1) + ' mm — vergence ' + L.toFixed(2) + ' D');
            await sleep(0);
          }
        },
        sharedWS, sceApod0, opticsSupport0, focusRefA3
      );
      if (!simBase || simBase.blocked) {
        log('    SKIP — propagated optical pipeline blocked for pupil ' + pupil.toFixed(1) + ' mm'
          + (simBase && simBase.blockedReason ? ' (' + simBase.blockedReason + ')' : ''));
        skippedPupils.push({
          pupil, implant: currentImplant.name,
          reason: 'propagated_optical_pipeline_blocked',
          zernikeReason: simBase && simBase.blockedReason,
          zernikePropBlocked: simBase && simBase.zernikePropBlocked
        });
        continue;
      }
      // R110b — only skip when tfRows is truly empty AND we cannot recover
      // any row from the sweep. The R110 strict guard was wrongly skipping
      // valid runs whose distIdx/bestIdx points to a NaN row (cornea-only
      // or far defocus). Be permissive: as long as some rows exist, let the
      // renderer pick the best available indices downstream.
      if (!Array.isArray(simBase.tfRows) || simBase.tfRows.length === 0) {
        log('    SKIP — no through-focus rows produced for pupil ' + pupil.toFixed(1) + ' mm');
        skippedPupils.push({ pupil, implant: currentImplant.name, reason: 'empty_through_focus' });
        continue;
      }

      const residual = simBase.residual;
      const coeff = simBase.coeff || [NaN, NaN, NaN, NaN];
      const focusFit = { coeff: coeff, residual: residual, focusInfo: simBase.focusInfo };
      const tfRows = simBase.tfRows;
      const bestIdx = simBase.bestIdx;
      const distIdx = simBase.distIdx;
      const _gridUsed = simBase.gridUsed || grid;
      const _zpInfo = simBase.zernikeProp || null;
      const sceApod = simBase.apodUsed || sceApod0;
      const opticsSupport = simBase.opticsSupportUsed || opticsSupport0;
      const psfDL = simBase.psfDLUsed || psfDL0;
      const dxRetMm = Number.isFinite(+simBase.dxRetMmUsed) ? +simBase.dxRetMmUsed : dxRetMm0;
      const nPadded = Number.isFinite(+simBase.nPaddedUsed) ? +simBase.nPaddedUsed : nPadded0;

      if (Number.isFinite(corneaResult.meanThick)) log(`    ── ${T('corneaThick')} = ${corneaResult.meanThick.toFixed(4)} mm`);
      log(`    ── Piston=${coeff[0].toFixed(2)} µm, TiltX=${coeff[1].toFixed(3)}, TiltY=${coeff[2].toFixed(3)}, Defocus=${coeff[3].toFixed(3)} µm/mm²`);
      if (focusFit.focusInfo && focusFit.focusInfo.fixed) {
        log(
          '    ── Fixed-focus diagnostic: native pupil defocus=' +
          focusFit.focusInfo.nativeA3.toFixed(4) + ' µm/mm², ref=' +
          focusFit.focusInfo.refA3.toFixed(4) + ' µm/mm², Δ≈' +
          focusFit.focusInfo.approxDeltaD.toFixed(3) + ' D'
        );
      }
      log(`    ── ${T('distanceFocus')} (${tfRows[distIdx].vergence.toFixed(2)} D) : Strehl=${tfRows[distIdx].strehl.toFixed(4)}, MTF50=${tfRows[distIdx].mtf50.toFixed(4)}`);
      log(`    ── ${T('bestFocus')} (${tfRows[bestIdx].vergence.toFixed(2)} D) : Strehl=${tfRows[bestIdx].strehl.toFixed(4)}, MTF50=${tfRows[bestIdx].mtf50.toFixed(4)}`);
      log(`    ── TF MTFa(${mtfaRangeLabel(cfg)}) @ distance = ${tfRows[distIdx].mtfa.toFixed(4)}`);
      log(`    ── TF MTFa(${mtfaRangeLabel(cfg)}) @ best    = ${tfRows[bestIdx].mtfa.toFixed(4)}`);
      log(`    ── ${T('retinalSampling')} = ${(dxRetMm * 1000).toFixed(3)} µm/pixel`);

      // ── Clinical metrics ──
      const dof50 = depthOfFocus(tfRows, 'mtf50', 0.5);
      const dof80 = depthOfFocus(tfRows, 'mtf50', 0.8);
      const auc50 = tfAUC(tfRows, 'mtf50');
      log(`    ── DOF (MTF@50, 50%peak) = ${dof50.toFixed(2)} D`);
      log(`    ── DOF (MTF@50, 80%peak) = ${dof80.toFixed(2)} D`);
      log(`    ── AUC (MTF@50) = ${auc50.toFixed(4)}`);

      // PSF at distance focus for encircled energy / halo — unified pipeline
      const _distBufs = {
        r2: precomputeR2(_gridUsed.X, _gridUsed.Y, N), W: new Float64Array(N),
        psfPoly: new Float64Array(nPadded * nPadded), tmpResamp: new Float64Array(nPadded * nPadded)
      };
      const _distMetrics = computeOpticalMetricsAtVergence(residual, _gridUsed, cfg, vergences[distIdx], opticsSupport, sharedWS, sceApod, _distBufs);
      const psfDist = _distMetrics.psf;
      const ee10 = _distMetrics.ee10;
      const ee20 = _distMetrics.ee20;
      const ee50 = _distMetrics.ee50;
      const hr = haloRatio(psfDist, nPadded, dxRetMm, 10, 60);
      const _mtfRadLog = { s0: _distMetrics.mtfr20, s1: _distMetrics.mtfr50, s2: _distMetrics.mtfr100 };
      log(`    ── EE (10/20/50µm) = ${ee10.toFixed(3)} / ${ee20.toFixed(3)} / ${ee50.toFixed(3)}`);
      log(`    ── Halo ratio (10–60µm) = ${hr.toFixed(3)}`);
      var _uLbl = cfg.mtfUnits === 'cydeg' ? 'c/deg' : 'c/mm';
      var _fd = cfg.mtfFreqsDisplay || [20, 50, 100];
      log(`    ── Radial MTF @${_fd[0]}/${_fd[1]}/${_fd[2]} ${_uLbl} = ${_mtfRadLog.s0.toFixed(4)} / ${_mtfRadLog.s1.toFixed(4)} / ${_mtfRadLog.s2.toFixed(4)}`);
      // Principal meridians (true S/T mean diagnostic)
      if (cfg.mtfSTMode === 'axesXY') {
        log(`    ── MTF S/T mode: Axes X/Y (Zemax convention, no meridian detection)`);
      } else {
        var _mer = _distMetrics.meridians;
        if (_mer) {
          if (_mer.isotropic) {
            log(`    ── Principal meridians: MTF quasi-isotropic (max/min @ probe ≈ ${_mer.ratio.toFixed(3)}) — S/T = axis-aligned fallback`);
          } else {
            log(`    ── Principal meridians: θ_T=${_mer.thetaTdeg.toFixed(1)}°, θ_S=${_mer.thetaSdeg.toFixed(1)}°, anisotropy max/min @ probe = ${_mer.ratio.toFixed(3)}`);
          }
        }
      }
      log('');

      allResults.push({
        pupil, grid: _gridUsed, residual, corneaOPD: corneaResult.opl_um, implantOPD: wi,
        tfRows, bestIdx, distIdx, dxRetMm, psfDL, coeff, mask: _gridUsed.mask, cfg,
        focusInfo: focusFit.focusInfo,
        focusReference: focusRefInfo,
        zernikeProp: _zpInfo,     // R109 — carries method/provenance metadata even when propagation is inactive
        // R109 — propagate the cornea-only contract through to the base result
        // so CSV/Zemax exports can stamp `is_cornea_only` and the effective
        // defocus mode without inspecting the implant entry separately.
        isCorneaOnly: _r105IsCorneaOnly || !!simBase.isCorneaOnly,
        hasImplantOPD: simBase.hasImplantOPD,
        hasImplantOPD_raw: simBase.hasImplantOPD_raw,
        effectiveDefocusMode: simBase.effectiveDefocusMode,
        implantId: currentImplant.id, implantName: currentImplant.name, implantColor: currentImplant.color,
      });

      // ── Toric-corrected version (delegated) ──
      if (effectiveCompareAstig) {
        allResults[allResults.length - 1].toric = await _simRunToricCase({
          corneaOPD: corneaResult.opl_um, wi: wi, grid: grid, N: N, cfg: cfg,
          vergences: vergences, vergCache: vergCache, psfDL: psfDL, dxRetMm: dxRetMm,
          nPadded: nPadded, sharedWS: sharedWS, sceApod: sceApod, opticsSupport: opticsSupport,
          astigFrac: astigFrac, axisMisalignDeg: axisMisalignDeg, pupil: pupil,
          focusRefA3: focusRefA3,
          // R108 — propagate cornea-only contract to the toric branch
          isCorneaOnly: _r105IsCorneaOnly
        });

        // Toric Max-Optical-Quality branch retired — replaced by the opt-in
        // Toric Tolerance analysis. See _runToricToleranceAnalysis.
      }

      // ── R53 — Optimized toric correction (second residual) ──
      // When the Toric Optimizer has produced an optimum that the user has
      // applied via the "Run simulation with optimized toric correction" big
      // button, APP.appState.lastRunToricOptimum carries the equivalent
      // (astigFrac %, axisMisalign °) pair. We compute a SECOND toric residual
      // with those parameters so the matrix / through-focus / PSF panels show
      // both series side by side without overwriting the standard Toric
      // Benefit run.
      try {
        var _optim = (typeof APP !== 'undefined' && APP.appState && APP.appState.lastRunToricOptimum) || null;
        if (_optim && Number.isFinite(+_optim.astigFrac_pct) && Number.isFinite(+_optim.axisMisalign_deg)) {
          var _optAstigFrac = Math.max(0, Math.min(100, +_optim.astigFrac_pct)) / 100;
          var _optAxisMis   = +_optim.axisMisalign_deg;
          // Only compute if the optimum differs significantly from the standard
          // Toric Benefit values currently in the sliders — otherwise the two
          // series would be identical and just waste compute time.
          var _benefitFrac = +astigFrac;
          var _benefitAxis = +axisMisalignDeg;
          var _identical = Math.abs(_optAstigFrac - _benefitFrac) < 1e-3
                        && Math.abs(_optAxisMis - _benefitAxis) < 1e-2;
          if (!_identical) {
            allResults[allResults.length - 1].optimToric = await _simRunToricCase({
              corneaOPD: corneaResult.opl_um, wi: wi, grid: grid, N: N, cfg: cfg,
              vergences: vergences, vergCache: vergCache, psfDL: psfDL, dxRetMm: dxRetMm,
              nPadded: nPadded, sharedWS: sharedWS, sceApod: sceApod, opticsSupport: opticsSupport,
              astigFrac: _optAstigFrac, axisMisalignDeg: _optAxisMis, pupil: pupil,
              focusRefA3: focusRefA3,
              // R108 — propagate cornea-only contract to the optimToric branch
              isCorneaOnly: _r105IsCorneaOnly
            });
            if (allResults[allResults.length - 1].optimToric) {
              allResults[allResults.length - 1].optimToric._appliedParams = {
                cyl_iol_D: _optim.cyl_iol_D,
                axis_iol_deg: _optim.axis_iol_deg,
                astigFrac_pct: _optim.astigFrac_pct,
                axisMisalign_deg: _optim.axisMisalign_deg
              };
            }
          }
        }
      } catch (_eOpt) {
        if (typeof console !== 'undefined' && console.warn) console.warn('[R53] optimToric branch failed:', _eOpt && _eOpt.message);
      }

      // ── HOA-corrected version (delegated) ──
      if (effectiveCompareHOA) {
        var _hoaBaseOPD =
          (effectiveCompareAstig && allResults[allResults.length - 1].toric)
            ? allResults[allResults.length - 1].toric.corneaOPD
            : corneaResult.opl_um;
        allResults[allResults.length - 1].hoa = await _simRunHOACase({
          baseCorneaOPD: _hoaBaseOPD, wi: wi, grid: grid, N: N, cfg: cfg,
          vergences: vergences, vergCache: vergCache, psfDL: psfDL, dxRetMm: dxRetMm,
          nPadded: nPadded, sharedWS: sharedWS, sceApod: sceApod, opticsSupport: opticsSupport,
          hoaRecipe: hoaRecipe, pupil: pupil,
          focusRefA3: focusRefA3,
          // R108 — propagate cornea-only contract to the HOA-removed branch
          isCorneaOnly: _r105IsCorneaOnly
        });
      }
      // ── Perfect cornea reference (delegated) ──
      if (comparePerfectCornea) {
        allResults[allResults.length - 1].perfect = await _simRunPerfectCase({
          wi: wi, grid: grid, N: N, cfg: cfg,
          vergences: vergences, vergCache: vergCache, psfDL: psfDL, dxRetMm: dxRetMm,
          nPadded: nPadded, sharedWS: sharedWS, sceApod: sceApod, opticsSupport: opticsSupport,
          perfectCorneaSA: perfectCorneaSA, pupil: pupil,
          focusRefA3: focusRefA3,
          // R108 — propagate cornea-only contract to the perfect-cornea branch
          isCorneaOnly: _r105IsCorneaOnly
        });
      }

      // ── Store the freshly-built entry in the incremental cache so the
      //    next run with the same context can reuse it instantly.
      try {
        APP.appState.simCache.entries[_cacheKey] = allResults[allResults.length - 1];
      } catch (eCache) { /* non-fatal */ }

    } catch (err) {
      log(`    ERROR: ${err.message}`);
    }
  } // end pupil loop

  } // end implant loop

  // ── Render all outputs ──
  await renderSimulationOutputs(allResults, cfg, skippedPupils, {
    isImplantCompare: isImplantCompare,
    compareOutputs: compareOutputs,
    effectiveCompareAstig: effectiveCompareAstig,
    effectiveCompareHOA: effectiveCompareHOA,
    comparePerfectCornea: comparePerfectCornea
  });

  } catch (err) {
    if (err && err.message === '__ABORT__') {
      log('⚠ Simulation cancelled by user.');
      setProgress(0, '');
    } else {
      log(`FATAL ERROR: ${err.message}`);
      console.error(err);
    }
  } finally {
    btn.disabled = false;
    exitComputingState('btnRunLabel', 'btnRunCancel', 'btnRunWrap');
    simRunning = false;
    clearAbort();
  }
}

// │  §4  UI — Workflow, rendering, plots, optotypes, reports               │
// │                                                                        │
// │  DOM-dependent code. Reads results from analysis, renders to screen.   │
// │  Functions: plotThroughFocus, plotOpticalMetricsTab, plotCorneaMaps,    │
// │  plotOptotypeMatrix, plotPSFMatrix, renderIOLBenchResults,             │
// │  renderIOLPoseDistanceSummary, exportReportPDF, file upload handlers   │
// └──────────────────────────────────────────────────────────────────────────┘
