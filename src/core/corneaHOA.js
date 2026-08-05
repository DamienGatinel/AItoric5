// src/core/corneaHOA.js
//
// Neutralisation des aberrations d'ordre superieur corneennes
// et decomposition Zernike complete.
//
// 6 fonctions :
//   - removeCornealHOA(corneaOPD, X, Y, mask, N, pupilRadiusMm, opts)
//         : neutralise coma, trefoil, SA (selon opts) par soustraction Zernike
//   - removeCornealZernikeModes(corneaOPD, X, Y, mask, N, pupilRadiusMm, modeList, options)
//         : version generique — supprime une liste arbitraire de modes
//   - buildNamedModeList(presetName)
//         : constructions de listes de modes par preset ("hoa", "coma", "sa", etc.)
//   - readHOARecipeFromUI()
//         : lit les checkboxes HOA dans l'UI (document.getElementById)
//   - applyHOARecipeToCornea(corneaOPD, X, Y, mask, N, pupilRadiusMm, recipe)
//         : applique une recette HOA complete a une carte OPD
//   - computeZernikeDecomposition(diamMm, opts)
//         : decomposition Zernike complete d'une carte OPD
//         (utilise APP.appState.pentacam en runtime)
//
// Doit etre charge APRES core/zernike.js (dependance : fitZernikeModesOnOPD)
// et AVANT src/app-monolith.js.
// Extrait sans modification de code.

// ------------------------------------------------------------
//  CORNEAL HOA NEUTRALIZATION
//  comaFraction applies to coma + trefoil (3rd order)
//  saFraction applies to SA if no fixed target is used
//  saFixedValue_um is a TARGET FINAL Z(4,0) coefficient at saFixedPupilDiamMm
// ------------------------------------------------------------
function removeCornealHOA(corneaOPD, X, Y, mask, N, pupilRadiusMm, opts) {
  opts = opts || {};

  const modeDefs = [
    { key: 'comaV',    n: 3, m: -1 },
    { key: 'comaH',    n: 3, m:  1 },
    { key: 'trefoilO', n: 3, m: -3 },
    { key: 'trefoilV', n: 3, m:  3 },
    { key: 'sa',       n: 4, m:  0 }
  ];

  const fit = fitZernikeModesOnOPD(
    corneaOPD, X, Y, mask, N, pupilRadiusMm,
    modeDefs.map(m => ({ n: m.n, m: m.m }))
  );

  const emptyResult = {
    corrected: corneaOPD.slice(),
    hoaRemoved: new Float64Array(N),
    coeffs: { comaV: 0, comaH: 0, trefoilO: 0, trefoilV: 0, sa: 0 },
    removedCoeffs: { comaV: 0, comaH: 0, trefoilO: 0, trefoilV: 0, sa: 0 },
    residualCoeffs: { comaV: 0, comaH: 0, trefoilO: 0, trefoilV: 0, sa: 0 },
    saTargetCoeff: null
  };

  if (!fit.ok) return emptyResult;

  const original = {
    comaV:    fit.coeffs[0],
    comaH:    fit.coeffs[1],
    trefoilO: fit.coeffs[2],
    trefoilV: fit.coeffs[3],
    sa:       fit.coeffs[4]
  };

  const cf = clamp01(opts.comaFraction || 0);
  let sf = clamp01(opts.saFraction || 0);

  const overrideSA =
    Number.isFinite(opts.saFixedValue_um) &&
    Math.abs(opts.saFixedValue_um) > 1e-9;

  let saTargetCoeff = null;
  if (overrideSA) {
    const refR = (opts.saFixedPupilDiamMm || 6) / 2;
    const scaleFactor = Math.pow(pupilRadiusMm / refR, 4);
    saTargetCoeff = opts.saFixedValue_um * scaleFactor;
    sf = 1.0; // ensure SA path active when override is requested
  }

  const removedCoeffs = {
    comaV:    cf * original.comaV,
    comaH:    cf * original.comaH,
    trefoilO: cf * original.trefoilO,
    trefoilV: cf * original.trefoilV,
    sa:       overrideSA ? (original.sa - saTargetCoeff) : (sf * original.sa)
  };

  const residualCoeffs = {
    comaV:    original.comaV - removedCoeffs.comaV,
    comaH:    original.comaH - removedCoeffs.comaH,
    trefoilO: original.trefoilO - removedCoeffs.trefoilO,
    trefoilV: original.trefoilV - removedCoeffs.trefoilV,
    sa:       original.sa - removedCoeffs.sa
  };

  const corrected = corneaOPD.slice();
  const hoaRemoved = new Float64Array(N);

  for (let k = 0; k < fit.nPts; k++) {
    const i = fit.idxs[k];
    const rem =
      removedCoeffs.comaV    * fit.basis[0][k] +
      removedCoeffs.comaH    * fit.basis[1][k] +
      removedCoeffs.trefoilO * fit.basis[2][k] +
      removedCoeffs.trefoilV * fit.basis[3][k] +
      removedCoeffs.sa       * fit.basis[4][k];

    hoaRemoved[i] = rem;
    corrected[i] -= rem;
  }

  return {
    corrected,
    hoaRemoved,
    coeffs: original,               // original fitted corneal coefficients
    removedCoeffs,                  // what was actually removed
    residualCoeffs,                 // final residual corneal coefficients
    saTargetCoeff
  };
}

// ------------------------------------------------------------
//  GENERIC ZERNIKE MODE REMOVAL
// ------------------------------------------------------------
function removeCornealZernikeModes(corneaOPD, X, Y, mask, N, pupilRadiusMm, modeList, options) {
  options = options || {};

  const fit = fitZernikeModesOnOPD(corneaOPD, X, Y, mask, N, pupilRadiusMm, modeList);
  if (!fit.ok) {
    return { corrected: corneaOPD.slice(), removed: new Float64Array(N), coeffs: fit.coeffs };
  }

  const removed = new Float64Array(N);
  const corrected = corneaOPD.slice();
  const nModes = modeList.length;

  for (let k = 0; k < fit.nPts; k++) {
    const i = fit.idxs[k];
    let rem = 0;
    for (let mIdx = 0; mIdx < nModes; mIdx++) {
      rem += fit.coeffs[mIdx] * fit.basis[mIdx][k];
    }
    removed[i] = rem;
    corrected[i] -= rem;
  }

  return { ok: true, corrected, removed, coeffs: fit.coeffs, modeList };
}

// Helper to build specific mode lists by name
function buildNamedModeList(presetName) {
  const allModes = {
    astig: [{ n: 2, m: -2 }, { n: 2, m: 2 }],
    trefoil: [{ n: 3, m: -3 }, { n: 3, m: 3 }],
    coma: [{ n: 3, m: -1 }, { n: 3, m: 1 }],
    sa2: [{ n: 4, m: -2 }, { n: 4, m: 2 }],
    sa: [{ n: 4, m: 0 }],
    quadrafoil: [{ n: 4, m: -4 }, { n: 4, m: 4 }],
    order5: buildZernikeModeList(5, 5),
    order6: buildZernikeModeList(6, 6)
  };

  let result = [];
  const modeNames = Array.isArray(presetName) ? presetName : [presetName];
  for (const name of modeNames) {
    if (allModes[name]) result = result.concat(allModes[name]);
  }
  return result;
}

// ── Read visible HOA preset from UI for unified HOA correction ──
function readHOARecipeFromUI() {
  var preset = (document.getElementById('hoaPreset') || {}).value || 'coma_trefoil';
  var comaFrac = 1.0, saFrac = 0, saFixedValue_um = NaN;

  if (preset === 'coma_trefoil') {
    // Remove coma + trefoil only, SA untouched
    comaFrac = 1.0; saFrac = 0;
  } else if (preset === 'all_but_sa') {
    // Remove coma + trefoil + secondary astig + quadrafoil + order5 + order6, SA untouched
    comaFrac = 1.0; saFrac = 0;
  } else if (preset === 'all_adjust_sa') {
    // Remove everything, adjust SA to target
    comaFrac = 1.0; saFrac = 1.0;
    var v = parseFloat((document.getElementById('hoaSATarget') || {}).value);
    saFixedValue_um = Number.isFinite(v) ? v : 0.28;
  } else if (preset === 'all_perfect') {
    // Remove everything, SA to 0
    comaFrac = 1.0; saFrac = 1.0;
    saFixedValue_um = 0.0;
  } else if (preset === 'custom') {
    // Custom — read actual .hoa-custom-mode checkboxes from the UI
    var customCBs = document.querySelectorAll('.hoa-custom-mode:checked');
    var customModeNames = [];
    for (var ci = 0; ci < customCBs.length; ci++) {
      var cb = /** @type {HTMLElement} */ (customCBs[ci]);
      if (cb.dataset && cb.dataset.mode) {
        customModeNames.push(cb.dataset.mode);
      }
    }
    // Use generic Zernike removal if any modes are selected
    if (customModeNames.length > 0) {
      return {
        preset: 'custom',
        comaFrac: 0, saFrac: 0,
        saFixedValue_um: NaN,
        useGenericRemoval: true,
        customModeNames: customModeNames
      };
    }
    // No checkboxes checked = no HOA correction
    comaFrac = 0; saFrac = 0;
  } else {
    // Unknown preset — fallback to coma_trefoil
    comaFrac = 1.0; saFrac = 0;
  }

  // For 'all_but_sa' and above: use removeCornealZernikeModes with full mode list
  // For 'coma_trefoil': only coma + trefoil
  // For 'custom': handled above with early return
  var useGenericRemoval = (preset === 'all_but_sa' || preset === 'all_adjust_sa' || preset === 'all_perfect');

  return {
    preset: preset,
    comaFrac: comaFrac,
    saFrac: saFrac,
    saFixedValue_um: saFixedValue_um,
    useGenericRemoval: useGenericRemoval
  };
}

// ── Apply HOA recipe to cornea OPD ──
function applyHOARecipeToCornea(corneaOPD, X, Y, mask, N, pupilRadiusMm, recipe) {
  if (recipe.useGenericRemoval) {
    // Full Zernike mode removal via removeCornealZernikeModes
    var modeNames;
    if (recipe.preset === 'custom' && recipe.customModeNames) {
      modeNames = recipe.customModeNames;
    } else if (recipe.preset === 'all_but_sa') {
      modeNames = ['coma', 'trefoil', 'sa2', 'quadrafoil', 'order5', 'order6'];
    } else {
      // all_adjust_sa or all_perfect — remove everything including SA
      modeNames = ['coma', 'trefoil', 'sa', 'sa2', 'quadrafoil', 'order5', 'order6'];
    }
    var modeList = buildNamedModeList(modeNames);
    var result = removeCornealZernikeModes(corneaOPD, X, Y, mask, N, pupilRadiusMm, modeList);
    var corrected = result.corrected;

    // For 'all_adjust_sa': add back SA to target
    if (recipe.preset === 'all_adjust_sa' && Number.isFinite(recipe.saFixedValue_um)) {
      var saModes = [{ n: 4, m: 0 }];
      var saFit = fitZernikeModesOnOPDFinite(corrected, X, Y, mask, N, pupilRadiusMm, saModes);
      if (saFit && saFit.ok) {
        var pupilDiamMm = pupilRadiusMm * 2;
        var coeffAtPupil = recipe.saFixedValue_um * Math.pow(pupilDiamMm / 6.0, 4);
        var addCoeff = coeffAtPupil - saFit.coeffs[0];
        corrected = corrected.slice();
        for (var k = 0; k < saFit.nPts; k++) {
          corrected[saFit.idxs[k]] += addCoeff * saFit.basis[0][k];
        }
      }
    }

    return {
      corrected: corrected,
      hoaRemoved: result.removed,
      coeffs: result.coeffs || {},
      preset: recipe.preset
    };
  }

  // Legacy path: use removeCornealHOA (coma_trefoil or custom)
  var hoaResult = removeCornealHOA(corneaOPD, X, Y, mask, N, pupilRadiusMm, {
    comaFraction: recipe.comaFrac,
    saFraction: recipe.saFrac,
    saFixedValue_um: Number.isFinite(recipe.saFixedValue_um) ? recipe.saFixedValue_um : undefined,
    saFixedPupilDiamMm: 6
  });
  return {
    corrected: hoaResult.corrected,
    hoaRemoved: hoaResult.hoaRemoved,
    coeffs: hoaResult.coeffs,
    preset: recipe.preset
  };
}

// ------------------------------------------------------------
//  FULL CORNEAL OPD ZERNIKE DECOMPOSITION
// ------------------------------------------------------------
function _corneaHOA_domValue(id, dflt) {
  try {
    if (typeof inputEl === 'function') {
      var el0 = inputEl(id);
      if (el0 && el0.value != null) return el0.value;
    }
  } catch (_) {}
  try {
    if (typeof document !== 'undefined') {
      var el = document.getElementById(id);
      if (el && el.value != null) return el.value;
    }
  } catch (_) {}
  return dflt;
}
function _corneaHOA_selectValue(id, dflt) {
  try {
    if (typeof selectEl === 'function') {
      var el0 = selectEl(id);
      if (el0 && el0.value != null) return el0.value;
    }
  } catch (_) {}
  try {
    if (typeof document !== 'undefined') {
      var el = document.getElementById(id);
      if (el && el.value != null) return el.value;
    }
  } catch (_) {}
  return dflt;
}
function _corneaHOA_num(id, dflt) {
  var v = parseFloat(_corneaHOA_domValue(id, dflt));
  return Number.isFinite(v) ? v : dflt;
}
function _corneaHOA_int(id, dflt) {
  var v = parseInt(_corneaHOA_domValue(id, dflt), 10);
  return Number.isFinite(v) ? v : dflt;
}
function _corneaHOA_appState() {
  if (typeof APP !== 'undefined' && APP && APP.appState) return APP.appState;
  if (typeof window !== 'undefined' && window.appState) return window.appState;
  if (typeof globalThis !== 'undefined' && globalThis.appState) return globalThis.appState;
  return null;
}
function computeZernikeDecomposition(diamMm, opts) {
  opts = opts || {};
  const removePTD = (opts.removePTD !== false);
  const maxOrder = Number.isFinite(opts.maxOrder) ? Math.max(0, Math.floor(opts.maxOrder)) : 6;

  const appState = _corneaHOA_appState();
  const store = appState && appState.pentacam;
  if (!store || (!store.elevation && !store.wavefront)) {
    return { error: 'No corneal data loaded (elevation or wavefront)' };
  }

  const cfg = {
    wavelength: _corneaHOA_num('cfgWavelength', 550),
    nAir:      _corneaHOA_num('cfgNair', 1.000),
    nCornea:   _corneaHOA_num('cfgNcornea', 1.376),
    nAq:       _corneaHOA_num('cfgNaq', 1.336),
    fEye:      _corneaHOA_num('cfgFeye', 17.0),
    gridN:     _corneaHOA_int('cfgGridN', 256),
    corneaModel: _corneaHOA_selectValue('cfgCorneaModel', 'total')
  };

  if (!Number.isFinite(diamMm) || diamMm <= 0) {
    return { error: 'Invalid analysis diameter' };
  }

  const radius = diamMm / 2;
  const grid = buildPupilGrid(diamMm, cfg.gridN, (typeof getR122PupilApertureOffset === 'function' ? getR122PupilApertureOffset() : null));
  if (typeof _ensurePupilGridWorld === 'function') _ensurePupilGridWorld(grid, cfg);
  const N = cfg.gridN * cfg.gridN;

  ensureBestWavefrontSelected(grid);
  let corneaOPD = getCurrentCorneaResult(grid, cfg).opl_um;

  let workOPD = corneaOPD.slice();
  let ptd = null;

  if (removePTD) {
    ptd = fitPistonTiltDefocus(corneaOPD, grid.X, grid.Y, grid.mask, N);
    for (let i = 0; i < N; i++) workOPD[i] = corneaOPD[i] - ptd.fit[i];
  }

  const modes = buildZernikeModeList(maxOrder, removePTD ? 2 : 0);
  const fit = fitZernikeModesOnOPD(workOPD, grid.X, grid.Y, grid.mask, N, radius, modes);
  if (!fit.ok) {
    return { error: 'Not enough valid points in pupil for Zernike decomposition' };
  }

  const idxByKey = new Map();
  for (let j = 0; j < modes.length; j++) {
    idxByKey.set(`${modes[j].n}:${modes[j].m}`, j);
  }

  const results = [];
  let totalRmsSq = 0;
  let hoaRmsSq = 0;

  for (let j = 0; j < modes.length; j++) {
    const { n, m } = modes[j];
    if (m < 0) continue;

    if (m === 0) {
      const c = fit.coeffs[j];
      const mag = Math.abs(c);

      results.push({
        name: `Z(${n},0)`,
        n,
        m,
        magnitude: mag,
        signedCoeff: c,
        axis: null,
        rms: mag
      });

      if (n >= 2) totalRmsSq += c * c;
      if (n >= 3) hoaRmsSq += c * c;
    } else {
      const jNeg = idxByKey.get(`${n}:${-m}`);
      const cNeg = fit.coeffs[jNeg];
      const cPos = fit.coeffs[j];
      const mag = Math.hypot(cNeg, cPos);

      const rawAxisDeg = (mag > 1e-12)
        ? (Math.atan2(cNeg, cPos) * 180 / Math.PI) / m
        : 0;

      results.push({
        name: `Z(${n},\u00b1${m})`,
        n,
        m,
        magnitude: mag,
        signedCoeffNeg: cNeg,
        signedCoeffPos: cPos,
        axis: wrapAxisPeriodicDeg(rawAxisDeg, m),
        rms: mag
      });

      if (n >= 2) totalRmsSq += mag * mag;
      if (n >= 3) hoaRmsSq += mag * mag;
    }
  }

  return {
    diamMm,
    nPts: fit.nPts,
    corneaModel: cfg.corneaModel,
    removePTD,
    ptdCoeff: ptd ? Array.from(ptd.coeff) : null,
    results,
    totalRms: Math.sqrt(Math.max(0, totalRmsSq)),
    hoaRms: Math.sqrt(Math.max(0, hoaRmsSq))
  };
}
