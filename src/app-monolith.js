
// @ts-check
// ╔══════════════════════════════════════════════════════════════════════════╗
// ║  AIOLSCI — Clinical Cornea & IOL Optics Simulator v3                   ║
// ║                                                                        ║
// ║  Architecture (single-file, 6 logical sections, contiguous):            ║
// ║                                                                        ║
// ║  §0  BOOTSTRAP  — Plotly fix, tabs, i18n, progress, feature flags     ║
// ║  §1  CORE       — FFT, math, grid, Zernike, PSF/OTF/MTF, optics      ║
// ║  §2  SOURCES    — Cornea & implant parsers, synthetic cornea          ║
// ║  §3  ANALYSIS   — Simulation, toric, HOA, IOL pose, IOL bench        ║
// ║  §4  UI         — Workflow, plots, rendering, optotypes, reports      ║
// ║  §5  DEMO/DATA  — Example corneas, auto-rotation, Scansys support    ║
// ║                                                                        ║
// ║  Rule: no calculation function touches the DOM.                        ║
// ║  Rule: no rendering function recalculates physics.                     ║
// ╚══════════════════════════════════════════════════════════════════════════╝

// ══════════════════════════════════════════════════════════════════
// TYPED GLOBAL FACADE — suppress @ts-check noise for external libs
// ══════════════════════════════════════════════════════════════════
/** @type {any} */
const APP = window;

/** @type {*} */
const PlotlyLib = APP.Plotly;
/** @type {*} */
const XLSXLib = APP.XLSX;
/** @type {*} */
const JSZipLib = APP.JSZip;
/** @type {*} */
const html2pdfLib = APP.html2pdf;

// ══════════════════════════════════════════════════════════════════
// VOLATILE STATE NAMESPACES — keep caches & UI state organised
// ══════════════════════════════════════════════════════════════════
/**
 * APP.uiState — interactive UI state (selections, toggles, clicked cells)
 * APP.cache   — computation caches (VSOTF, residuals, matrix cells, PSF)
 */
APP.uiState = APP.uiState || {
  selectedSimPose: null,       // current IOL pose delta
  matrixGroupByPupil: false,   // optotype matrix grouping toggle
  matrixCellMap: [],            // Array of {x, y, w, h, resIdx, modeKey, vergence, vergIdx}
  monoClickedCells: new Set(), // Set of "resIdx|modeKey|vergIdx" toggled cells
  matrixDisplayScaleCache: new Map(),
  skippedPupils: null          // pupils skipped during last sim
};
APP.cache = APP.cache || {
  vsotfSupport: new Map(),
  monoResidual: new Map(),
  matrixCell: { optotype: new Map(), psf: new Map() }
};

// ── [PHASE debug] DOM helpers -> src/ui/domHelpers.js (charge tres tot) ──

// ══════════════════════════════════════════════════════════════════
// GLOBAL STATE REGISTRY
// ══════════════════════════════════════════════════════════════════
// All stores live under APP.appState (canonical path).
// Legacy window.*Store aliases are kept by getter/setter for any
// third-party or dynamic code that may still reference them.
//
//  APP.appState.pentacam        – cornea data (shared mutable object)
//  APP.appState.iol             – single-implant data
//  APP.appState.iolBench        – IOL bench analysis
//  APP.appState.toric           – toric parameters
//  APP.appState.hoa             – HOA parameters
//  APP.appState.pose            – pose parameters
//  APP.appState.biometric       – biometric inputs
//  APP.appState.cfg             – runtime configuration
//  APP.appState.tf              – through-focus results
//  APP.appState.optotype        – optotype matrix results
//  APP.appState.psfMatrix       – PSF matrix results
//  APP.appState.opticalMetrics  – optical metrics tab data
//  APP.appState.iolPoseAnalysis – IOL pose analysis results
//  APP.appState.toricBenefit    – toric benefit analysis results
//  APP.appState.hoaImpact       – HOA impact analysis results
//
// Volatile state namespaces:
//  APP.uiState.*  — selectedSimPose, matrixGroupByPupil, matrixCellMap, etc.
//  APP.cache.*    — vsotfSupport, monoResidual, matrixCell
//
// Other globals (not in appState):
//  window.i18n, window.LANG, window.demoData,
//  window.corneaFileQueue, window.implantFileQueue
// ══════════════════════════════════════════════════════════════════

// ══════════════════════════════════════════════════════════════════
// JSDOC TYPE DEFINITIONS — Optical & Application Data Structures
// ══════════════════════════════════════════════════════════════════

/**
 * @typedef {Object} PupilGrid
 * @property {Float64Array} x - 1D sample positions along x (mm), length gridN
 * @property {Float64Array} y - 1D sample positions along y (mm), length gridN
 * @property {Float64Array} X - 2D flattened x-coordinates (mm), length gridN²
 * @property {Float64Array} Y - 2D flattened y-coordinates (mm), length gridN²
 * @property {Uint8Array} mask - Binary pupil mask: 1 = inside pupil, 0 = outside
 * @property {number} gridN - Grid dimension (must be power of 2)
 */

/**
 * @typedef {Object} FFTWorkspace
 * @description Preallocated buffers for 2D FFT operations (avoid GC pressure in hot loops).
 * @property {number} m - Padded grid dimension (gridN × padFactor)
 * @property {Float64Array} re - Real part of complex field, length m²
 * @property {Float64Array} im - Imaginary part of complex field, length m²
 * @property {Float64Array} psf - Point Spread Function buffer, length m²
 * @property {Float64Array} mtf - Modulation Transfer Function buffer, length m²
 * @property {Float64Array} rowR - FFT row scratch (real), length m
 * @property {Float64Array} rowI - FFT row scratch (imag), length m
 * @property {Float64Array} colR - FFT column scratch (real), length m
 * @property {Float64Array} colI - FFT column scratch (imag), length m
 */

/**
 * @typedef {Object} SpectralLine
 * @description One wavelength in a polychromatic simulation.
 * @property {number} nm - Wavelength in nanometers
 * @property {number} weight - Luminous weight (V(λ) × Δλ, normalised)
 * @property {number} dxRetMm - Retinal pixel pitch at this λ (mm/pixel)
 * @property {Object|null} resampPlan - Precomputed bilinear resampling plan to reference λ grid (null if identity)
 */

/**
 * @typedef {Object} OpticsSupport
 * @description Precomputed optical context shared across all vergence steps.
 * @property {boolean} poly - true = polychromatic mode, false = monochromatic
 * @property {number} m - Padded array dimension (gridN × padFactor)
 * @property {number} dxRetMm - Retinal pixel pitch at reference λ (mm/pixel)
 * @property {Float64Array} psfDL - Diffraction-limited PSF (normalised), length m²
 * @property {Object} vsSupport - Precomputed neural CSF weights for VSOTF calculation
 * @property {SpectralLine[]} spectral - Array of spectral lines (1 element if monochromatic)
 */

/**
 * @typedef {Object} RuntimeConfig
 * @description Simulation parameters read from the UI.
 * @property {number} wavelength - Primary wavelength (nm)
 * @property {number} nAir - Refractive index of air
 * @property {number} nCornea - Refractive index of cornea
 * @property {number} nAq - Refractive index of aqueous humor
 * @property {number} fEye - Effective focal length of the eye (mm)
 * @property {number} gridN - Pupil grid dimension (power of 2, e.g. 64, 128, 256)
 * @property {number} padFactor - Zero-padding factor for FFT (typically 4 or 8)
 * @property {number} sign - Wavefront sign convention: +1 or −1
 * @property {number} scale - Wavefront amplitude scale factor
 * @property {string} corneaModel - Cornea model type ('elevation', 'wavefront', etc.)
 * @property {number} vergMin - Through-focus sweep minimum vergence (D, negative = near)
 * @property {number} vergMax - Through-focus sweep maximum vergence (D, 0 = far)
 * @property {number} vergStep - Vergence step size (D)
 * @property {number[]} mtfFreqs - Spatial frequencies for MTF sampling (c/deg)
 * @property {number} primaryFreq - Primary MTF reporting frequency (c/deg)
 * @property {number} mtfaMaxFreq - MTFa integration upper bound (c/deg)
 * @property {number} mtfaStep - MTFa frequency step (c/deg)
 * @property {number} mtfaAngles - Number of meridional angles for MTFa averaging
 * @property {boolean} polyEnabled - Polychromatic simulation enabled
 * @property {number} polyRefWavelengthNm - Reference wavelength for polychromatic (nm)
 * @property {SpectralLine[]} [polySpectrum] - Spectral lines if polyEnabled
 * @property {boolean} sceEnabled - Stiles-Crawford effect enabled
 * @property {number} [sceRho] - SCE ρ parameter (mm⁻²) if enabled
 */

/**
 * @typedef {Object} TFRow
 * @description One row of through-focus data at a specific object vergence.
 * @property {number} vergence - Object vergence (D): 0 = far, negative = near
 * @property {number} strehl - Strehl ratio (0–1): peak PSF intensity / diffraction-limited peak
 * @property {number} vsotf - Visual Strehl OTF (neural-weighted, clipped 0–1)
 * @property {number} mtf20 - MTF at 20 c/deg (mean of sagittal & tangential)
 * @property {number} mtf50 - MTF at 50 c/deg
 * @property {number} mtf100 - MTF at 100 c/deg
 * @property {number} mtfa - MTFa: area under radially-averaged MTF up to 50 c/deg
 * @property {number} [ee10] - Encircled energy within 10 µm radius
 * @property {number} [ee20] - Encircled energy within 20 µm radius
 * @property {number} [halo] - Halo ratio: energy in 25–150 µm annulus / energy in 0–25 µm core
 */

/**
 * @typedef {Object} TFResult
 * @description Complete through-focus sweep result.
 * @property {TFRow[]} tfRows - Array of metrics at each vergence step
 * @property {number} bestIdx - Index of best-focus vergence (peak Strehl)
 * @property {number} distIdx - Index of distance focus (vergence ≈ 0 D)
 */

/**
 * @typedef {Object} OpticalMetrics
 * @description Full optical quality metrics computed from a single PSF.
 * @property {Float64Array} psf - Point Spread Function (m × m)
 * @property {Object} otf - Complex OTF {re, im} arrays
 * @property {Float64Array} mtf - Modulation Transfer Function (m × m)
 * @property {number} dxRetMm - Retinal pixel pitch (mm)
 * @property {number} strehl - Strehl ratio
 * @property {number} vsotf - Visual Strehl OTF
 * @property {number} mtf50 - MTF at 50 c/deg
 * @property {number} mtfa - MTFa (area-under-MTF metric)
 * @property {number} ee10 - Encircled energy at 10 µm
 * @property {number} ee20 - Encircled energy at 20 µm
 * @property {number} ee50 - Encircled energy at 50 µm
 * @property {number} haloRatio_25_150 - Halo metric (annular / core energy)
 */

/**
 * @typedef {Object} IOLPose
 * @description IOL position relative to corneal vertex.
 * @property {number} decXmm - Horizontal decentration (mm), + = temporal (OD)
 * @property {number} decYmm - Vertical decentration (mm), + = superior
 * @property {number} tiltXdeg - Vertical tilt (deg, antero-posterior around horizontal axis)
 * @property {number} tiltYdeg - Horizontal tilt (deg, naso-temporal antero-posterior)
 * @property {number} rotDeg - Axial rotation (deg)
 */

/**
 * @typedef {Object} ResamplingPlan
 * @description Precomputed bilinear interpolation weights for resampling PSFs across wavelengths.
 * @property {number} n - Grid dimension
 * @property {number} sz - Total number of pixels (n²)
 * @property {Int32Array} idx0 - Top-left source indices
 * @property {Int32Array} idx1 - Top-right source indices
 * @property {Int32Array} idx2 - Bottom-left source indices
 * @property {Int32Array} idx3 - Bottom-right source indices
 * @property {Float64Array} w0 - Bilinear weight for idx0
 * @property {Float64Array} w1 - Bilinear weight for idx1
 * @property {Float64Array} w2 - Bilinear weight for idx2
 * @property {Float64Array} w3 - Bilinear weight for idx3
 * @property {Uint8Array} valid - 1 = all 4 source indices in bounds, 0 = out-of-bounds
 */

/**
 * @typedef {Object} VAEstimate
 * @description Predicted visual acuity from MTFa correlation.
 * @property {number} logMAR - Predicted logMAR (lower = better; 0.0 = 20/20)
 * @property {string} snellen - Snellen notation string (e.g. '20/20', '20/40')
 */

// ┌──────────────────────────────────────────────────────────────────────────┐
// │  §0  BOOTSTRAP — Plotly fix, navigation, i18n, console, progress       │
// └──────────────────────────────────────────────────────────────────────────┘

// ============================================================
//  [N5a] PLOTLY WATERMARK MONKEY-PATCH -> src/ui/plotlyPatch.js (3 fonctions).
// ============================================================

// ============================================================
//  [N5a] TAB NAVIGATION -> src/ui/tabs.js (0 fonctions).
// ============================================================

// ============================================================
//  [N5a] I18N SYSTEM -> src/ui/i18n.js (5 fonctions).
// ============================================================

// ============================================================
//  [N5b] UI INTERACTION — sections, reticle, pupil mode -> src/ui/uiInteraction.js (12 fonctions).
// ============================================================

// ============================================================
//  Legacy bindUIEvents() removed — initUIBindings() below is the single
//  source of truth for all event bindings (no inline onclick in HTML).
// ============================================================

// ══════════════════════════════════════════════════════════════════
// INIT UI BINDINGS — Event listeners for static HTML
// ══════════════════════════════════════════════════════════════════
// Converts all inline event handlers (onclick, onchange, oninput)
// from the HTML into addEventListener() calls.
// Called early in DOMContentLoaded to bind all UI events.
//
function initUIBindings() {
  // ── Step P: Splash/Disclaimer ──
  const langSelect = document.getElementById('langSelect');
  if (langSelect) langSelect.addEventListener('change', function() {
    switchLang((/** @type {HTMLSelectElement} */ (this)).value);
  });

  const disclaimerToggle = document.getElementById('disclaimerToggle');
  if (disclaimerToggle) disclaimerToggle.addEventListener('click', function() {
    const body = /** @type {HTMLElement|null} */ (document.getElementById('disclaimerBody'));
    const arrow = (/** @type {HTMLElement} */ ((/** @type {HTMLElement} */ (this)).querySelector('.discArrow')));
    if (!body || !arrow) return;
    const isHidden = body.style.display === 'none';
    body.style.display = isHidden ? 'block' : 'none';
    arrow.textContent = isHidden ? '▾' : '▸';
  });

  // ── Demo button ──
  const btnDemo = document.getElementById('btnDemo');
  if (btnDemo) btnDemo.addEventListener('click', loadDemo);

  // ── R96 (AItoric 2026-05-30) — auto-load default IOL at boot ──
  // The IOL Selection step (#wfStep2) is hidden in the AItoric build, so
  // we silently load the implant library at boot, with Zeiss Asphina 409M
  // 20D B deliberately placed first as the neutral/default base. The user
  // never has to click "Load demo" or upload a wavefront. Every implant goes
  // through the regular addImplantToStore
  // path, so the rest of the pipeline (simulation, Toric Optimizer,
  // through-focus) sees it exactly as if the user had loaded it manually.
  //
  // To restore manual IOL selection :
  //   1. Remove display:none on #wfStep2 in index.html.
  //   2. Expand AITORIC_ALLOWED_IMPLANT_IDS in src/data/implantRepository.js.
  //   3. (Optional) remove this auto-load block — kept it as a fallback is
  //      harmless because addImplantToStore is idempotent.
  (function _r96AutoLoadDefaultIOL() {
    try {
      var repo = APP && APP.data && APP.data.implantRepository;
      if (!repo) return;
      var ids = repo.list();
      if (!ids || !ids.length) {
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[R96 autoLoadIOL] no implant in whitelist — check AITORIC_ALLOWED_IMPLANT_IDS in implantRepository.js');
        }
        return;
      }
      // R447: repository order is not a clinical default. In the expanded
      // library its first entry can be a toric implant, which silently changes
      // both the drawing and the optimiser base phase. Keep the complete
      // library available, but deterministically place the validated neutral
      // Asphina monofocal first because the selector below chooses index 0.
      var defaultId = 'zeiss_asphina_409m_20d_b_first_best_quality_some_asymmetry';
      var defaultIndex = ids.indexOf(defaultId);
      if (defaultIndex >= 0) {
        ids = [defaultId].concat(ids.filter(function (id) { return id !== defaultId; }));
        if (typeof console !== 'undefined' && console.info) {
          console.info('[AIOLtoric5 R455] deterministic replay IOL selected: ' + defaultId + ' (excluded from prescription anchor)');
        }
      } else if (typeof console !== 'undefined' && console.warn) {
        console.warn('[R447 autoLoadIOL] validated Asphina default is absent; refusing to infer a neutral implant from repository order');
      }
      Promise.all(ids.map(function (id) { return decompressB64(repo.loadBase64(id)); }))
        .then(function (jsonTexts) {
          var ps = APP.appState && APP.appState.pentacam;
          if (!ps) return;
          for (var i = 0; i < ids.length; i++) {
            try {
              var meta = repo.getMetadata(ids[i]);
              var implantData = parseImplantJSON(jsonTexts[i]);
              var entry = addImplantToStore(implantData, meta.displayName);
              if (entry) { entry.color = meta.color; entry.category = meta.category; }
              ps.files.push({ name: meta.displayName + '.csv', type: 'implant', status: 'ok' });
            } catch (e) {
              if (typeof console !== 'undefined' && console.warn) {
                console.warn('[R96 autoLoadIOL] skip ' + ids[i] + ': ' + (e && e.message));
              }
            }
          }
          try {
            var radioS = document.getElementById('cfgImplantModeSingle');
            if (radioS) {
              radioS.checked = true;
              if (typeof switchImplantMode === 'function') switchImplantMode('single');
            }
          } catch (_) {}
          try { if (typeof updateImplantInventory === 'function') updateImplantInventory(); } catch (_) {}
          try { if (typeof updateFileInventory   === 'function') updateFileInventory();   } catch (_) {}
          // R96-fix : auto-check the loaded implant's .implantCompareCheck so that
          // countMultiChecked() returns 1 in single mode and the Toric Benefit /
          // HOA Impact launchers (gated by checkReady) become activatable.
          try {
            var firstCb = document.querySelector('.implantCompareCheck');
            if (firstCb) {
              firstCb.checked = true;
              try { firstCb.dispatchEvent(new Event('change', { bubbles: true })); } catch (_) {}
            }
          } catch (_) {}
          // R98c : populate #cfgSingleImplantSelect with the loaded implant's
          // id so that runToricBenefitAnalysis / runHOAImpactAnalysis /
          // zemaxExport / autoRotation can resolve store.implants.find(.id===select.value).
          try {
            var singleSel = document.getElementById('cfgSingleImplantSelect');
            if (singleSel && ps.implants && ps.implants.length > 0) {
              singleSel.innerHTML = '';
              for (var si = 0; si < ps.implants.length; si++) {
                var opt = document.createElement('option');
                opt.value = ps.implants[si].id || '';
                opt.textContent = ps.implants[si].name || ps.implants[si].id || ('Implant ' + (si + 1));
                if (si === 0) opt.selected = true;
                singleSel.appendChild(opt);
              }
              try { singleSel.dispatchEvent(new Event('change', { bubbles: true })); } catch (_) {}
            }
          } catch (_) {}
          try { if (typeof checkReady             === 'function') checkReady();             } catch (_) {}
          if (typeof console !== 'undefined' && console.info) {
            console.info('[R96 autoLoadIOL] loaded ' + ids.length + ' default IOL(s) : ' + ids.join(', '));
          }
        })
        .catch(function (err) {
          if (typeof console !== 'undefined' && console.warn) {
            console.warn('[R96 autoLoadIOL] async error:', err && err.message);
          }
        });
    } catch (e) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[R96 autoLoadIOL] sync error:', e && e.message);
      }
    }
  })();

  // ── Workflow step headers ──
  const wfStepPhdr = document.getElementById('wfStepPhdr');
  if (wfStepPhdr) wfStepPhdr.addEventListener('click', function() { toggleWfStep('wfStepP'); });

  const wfStep1hdr = document.getElementById('wfStep1hdr');
  if (wfStep1hdr) wfStep1hdr.addEventListener('click', function() { toggleWfStep('wfStep1'); });

  const wfStep2hdr = document.getElementById('wfStep2hdr');
  if (wfStep2hdr) wfStep2hdr.addEventListener('click', function() { toggleWfStep('wfStep2'); });

  const wfStep3hdr = document.getElementById('wfStep3hdr');
  if (wfStep3hdr) wfStep3hdr.addEventListener('click', function() { toggleWfStep('wfStep3'); });

  const wfStep4hdr = document.getElementById('wfStep4hdr');
  if (wfStep4hdr) wfStep4hdr.addEventListener('click', function() { toggleWfStep('wfStep4'); });

  const wfStep5hdr = document.getElementById('wfStep5hdr');
  if (wfStep5hdr) wfStep5hdr.addEventListener('click', function() { toggleWfStep('wfStep5'); });

  const wfStep6hdr = document.getElementById('wfStep6hdr');
  if (wfStep6hdr) wfStep6hdr.addEventListener('click', function() { toggleWfStep('wfStep6'); });

  // ── Step 1: Cornea file uploads ──
  const btnToggleCorneaFiles = document.getElementById('btnToggleCorneaFiles');
  if (btnToggleCorneaFiles) btnToggleCorneaFiles.addEventListener('click', function() {
    toggleDropZone('dropZoneCornea');
  });

  const btnClickCorneaFiles = document.getElementById('btnClickCorneaFiles');
  if (btnClickCorneaFiles) btnClickCorneaFiles.addEventListener('click', function() {
    document.getElementById('corneaFileInput').click();
  });

  const btnClickCorneaFolder = document.getElementById('btnClickCorneaFolder');
  if (btnClickCorneaFolder) btnClickCorneaFolder.addEventListener('click', function() {
    document.getElementById('corneaFolderInput').click();
  });

  const btnClickCorneaZip = document.getElementById('btnClickCorneaZip');
  if (btnClickCorneaZip) btnClickCorneaZip.addEventListener('click', function() {
    document.getElementById('corneaZipInput').click();
  });

  const btnLoadSyntheticCornea = document.getElementById('btnLoadSyntheticCornea');
  if (btnLoadSyntheticCornea) btnLoadSyntheticCornea.addEventListener('click', launchLoadSyntheticCornea);

  // ── Step 2: IOL file uploads ──
  const btnToggleImplantFiles = document.getElementById('btnToggleImplantFiles');
  if (btnToggleImplantFiles) btnToggleImplantFiles.addEventListener('click', function() {
    toggleDropZone('dropZoneImplant');
  });

  const btnClickImplantFiles = document.getElementById('btnClickImplantFiles');
  if (btnClickImplantFiles) btnClickImplantFiles.addEventListener('click', function() {
    document.getElementById('implantFileInput').click();
  });

  // ── IOL Bench buttons ──
  const btnIOLBenchRun = document.getElementById('btnIOLBenchRun');
  if (btnIOLBenchRun) btnIOLBenchRun.addEventListener('click', launchIOLBenchAnalysis);
  const btnIOLBenchClose = document.getElementById('btnIOLBenchClose');
  if (btnIOLBenchClose) btnIOLBenchClose.addEventListener('click', closeIOLBench);

  // ── IOL Bench Zemax export button ──
  const btnIOLBenchExportZemax = document.getElementById('btnIOLBenchExportZemax');
  if (btnIOLBenchExportZemax) {
    btnIOLBenchExportZemax.addEventListener('click', function () {
      if (typeof exportIOLBenchForZemax === 'function') {
        exportIOLBenchForZemax();
      } else {
        alert('Zemax export module not loaded.');
      }
    });
  }

  // ── IOL Bench eye-model preset selector ──
  // Presets fill in 'Image dist.' (IOL→retina, mm) and 'Medium n' (aqueous).
  // 'Custom' lets the user keep manually-typed values.
  const IOL_BENCH_EYE_MODELS = {
    custom:       null,  // signal: no auto-fill
    arizona:      { fEye: 19.20, n: 1.337,  label: 'Arizona (Schwiegerling)' },
    iso11979:     { fEye: 18.00, n: 1.336,  label: 'ISO 11979-2 (in-vitro bench)' },
    liou_brennan: { fEye: 19.00, n: 1.336,  label: 'Liou-Brennan' },
    navarro:      { fEye: 19.50, n: 1.336,  label: 'Navarro (wide-field)' },
    gullstrand:   { fEye: 18.50, n: 1.3315, label: 'Gullstrand classical' }
  };
  const selEyeModel = document.getElementById('iolBenchEyeModel');
  if (selEyeModel) {
    selEyeModel.addEventListener('change', function () {
      var preset = IOL_BENCH_EYE_MODELS[selEyeModel.value];
      if (!preset) return;  // 'custom' = leave inputs alone
      var f = document.getElementById('iolBenchFEye');
      var n = document.getElementById('iolBenchNAq');
      if (f) f.value = preset.fEye.toFixed(2);
      if (n) n.value = preset.n.toFixed(3);
    });
  }

  // ── Step 3: Simulation Parameters ──
  const cfgPupilMode = document.getElementById('cfgPupilMode');
  if (cfgPupilMode) cfgPupilMode.addEventListener('change', togglePupilMode);

  const cfgSnellen = document.getElementById('cfgSnellen');
  if (cfgSnellen) cfgSnellen.addEventListener('change', updateAcuityDisplay);

  const cfgPhysPoseEnable = document.getElementById('cfgPhysPoseEnable');
  if (cfgPhysPoseEnable) {
    cfgPhysPoseEnable.addEventListener('change', togglePhysPosePanel);
    // Sync initial visibility state with the checkbox default (now checked)
    if (typeof togglePhysPosePanel === 'function') togglePhysPosePanel();
  }

  const glossaryToggleSpan = document.getElementById('glossaryToggleSpan');
  if (glossaryToggleSpan) glossaryToggleSpan.addEventListener('click', function() {
    const tabs = document.querySelectorAll('#tabBar .tab');
    const contents = document.querySelectorAll('.tab-content');
    tabs.forEach(function(t) {
      const tab = (/** @type {HTMLElement} */ (t));
      tab.classList.toggle('active', tab.dataset.tab === 'tabGlossary');
    });
    contents.forEach(function(t) {
      const content = (/** @type {HTMLElement} */ (t));
      content.classList.toggle('active', content.id === 'tabGlossary');
    });
    const resultsPanel = /** @type {HTMLElement|null} */ (document.getElementById('resultsPanel'));
    if (resultsPanel) resultsPanel.style.display = 'block';
  });

  const cfgPhysPoseMode = document.getElementById('cfgPhysPoseMode');
  if (cfgPhysPoseMode) cfgPhysPoseMode.addEventListener('change', onPhysPoseModeChange);

  // Physical pose input fields (multiple)
  const physPoseFields = [
    'cfgSimPupilDiam', 'cfgSimVergence', 'cfgPhysPoseX', 'cfgPhysPoseY', 'cfgPhysPoseZ',
    'cfgPhysPoseTiltX', 'cfgPhysPoseTiltY', 'cfgPhysPoseTiltZ', 'cfgWhiteToWhiteX', 'cfgWhiteToWhiteY'
  ];
  physPoseFields.forEach(function(fieldId) {
    const el = document.getElementById(fieldId);
    if (el) el.addEventListener('change', function() {
      if (fieldId.startsWith('cfgBiometric')) {
        onBiometricFieldChange();
      } else {
        refreshSimPoseDisplay();
      }
    });
  });

  // Biometric fields
  const biometricFields = [
    'cfgBiometricACD', 'cfgBiometricLT', 'cfgBiometricAL',
    'cfgBiometricKflat', 'cfgBiometricKsteep'
  ];
  biometricFields.forEach(function(fieldId) {
    const el = document.getElementById(fieldId);
    if (el) el.addEventListener('change', onBiometricFieldChange);
  });

  const btnClosePhysPosePanel = document.getElementById('btnClosePhysPosePanel');
  if (btnClosePhysPosePanel) btnClosePhysPosePanel.addEventListener('click', function() {
    const panel = document.getElementById('cfgPhysPosePanel');
    if (panel) panel.style.display = 'none';
  });

  // ── Step 4: Toric Benefit Analysis ──
  const btnToricBenefitWrap = document.getElementById('btnToricBenefitWrap');
  if (btnToricBenefitWrap) btnToricBenefitWrap.addEventListener('click', launchToricBenefitAnalysis);

  const btnToricDetailedReport = document.getElementById('btnToricDetailedReport');
  if (btnToricDetailedReport) btnToricDetailedReport.addEventListener('click', scrollToToricDetailedReport);

  const cfgToricEnable = document.getElementById('cfgToricEnable');
  if (cfgToricEnable) cfgToricEnable.addEventListener('change', onToricEnableChange);

  const cfgAstigFrac = document.getElementById('cfgAstigFrac');
  if (cfgAstigFrac) cfgAstigFrac.addEventListener('input', function() {
    const val = /** @type {HTMLElement|null} */ (document.getElementById('astigFracVal'));
    if (val) val.textContent = (/** @type {HTMLInputElement} */ (this)).value + '%';
    onToricParamsChanged();
  });

  const cfgAxisMisalign = document.getElementById('cfgAxisMisalign');
  if (cfgAxisMisalign) cfgAxisMisalign.addEventListener('input', function() {
    updateAxisReticle();
    onToricParamsChanged();
  });

  const toricRecalcBtnWrap = document.getElementById('toricRecalcBtnWrap');
  if (toricRecalcBtnWrap) toricRecalcBtnWrap.addEventListener('click', runToricBenefitAnalysis);

  const btnCloseToricReport = document.getElementById('btnCloseToricReport');
  if (btnCloseToricReport) btnCloseToricReport.addEventListener('click', closeToricDetailedReport);

  // ── Step 5: HOA Impact ──
  const hoaPreset = document.getElementById('hoaPreset');
  if (hoaPreset) hoaPreset.addEventListener('change', onHOAPresetChange);

  const btnHOAImpactWrap = document.getElementById('btnHOAImpactWrap');
  if (btnHOAImpactWrap) btnHOAImpactWrap.addEventListener('click', launchHOAImpactAnalysis);

  const btnHOADetailedReport = document.getElementById('btnHOADetailedReport');
  if (btnHOADetailedReport) btnHOADetailedReport.addEventListener('click', scrollToHOADetailedReport);

  const cfgHOAEnable = document.getElementById('cfgHOAEnable');
  if (cfgHOAEnable) cfgHOAEnable.addEventListener('change', onHOAEnableChange);

  const hoaRecalcBtnWrap = document.getElementById('hoaRecalcBtnWrap');
  if (hoaRecalcBtnWrap) hoaRecalcBtnWrap.addEventListener('click', runHOAImpactAnalysis);

  const btnCloseHOAReport = document.getElementById('btnCloseHOAReport');
  if (btnCloseHOAReport) btnCloseHOAReport.addEventListener('click', closeHOADetailedReport);

  // ── Step 6: IOL Position Tolerance ──
  const btnIOLPoseWrap = document.getElementById('btnIOLPoseWrap');
  if (btnIOLPoseWrap) btnIOLPoseWrap.addEventListener('click', launchIOLPoseDistanceAnalysis);

  const iolPoseDecX = document.getElementById('iolPoseDecX');
  if (iolPoseDecX) iolPoseDecX.addEventListener('input', function() {
    const val = /** @type {HTMLElement|null} */ (document.getElementById('iolPoseDecXVal'));
    if (val) val.textContent = '±' + parseFloat((/** @type {HTMLInputElement} */ (this)).value).toFixed(2) + ' mm';
  });

  const iolPoseDecY = document.getElementById('iolPoseDecY');
  if (iolPoseDecY) iolPoseDecY.addEventListener('input', function() {
    const val = /** @type {HTMLElement|null} */ (document.getElementById('iolPoseDecYVal'));
    if (val) val.textContent = '±' + parseFloat((/** @type {HTMLInputElement} */ (this)).value).toFixed(2) + ' mm';
  });

  const iolPoseTiltX = document.getElementById('iolPoseTiltX');
  if (iolPoseTiltX) iolPoseTiltX.addEventListener('input', function() {
    const val = /** @type {HTMLElement|null} */ (document.getElementById('iolPoseTiltXVal'));
    if (val) val.textContent = '±' + parseFloat((/** @type {HTMLInputElement} */ (this)).value).toFixed(1) + '°';
  });

  const iolPoseTiltY = document.getElementById('iolPoseTiltY');
  if (iolPoseTiltY) iolPoseTiltY.addEventListener('input', function() {
    const val = /** @type {HTMLElement|null} */ (document.getElementById('iolPoseTiltYVal'));
    if (val) val.textContent = '±' + parseFloat((/** @type {HTMLInputElement} */ (this)).value).toFixed(1) + '°';
  });

  const iolPoseAxial = document.getElementById('iolPoseAxial');
  if (iolPoseAxial) iolPoseAxial.addEventListener('input', function() {
    const val = /** @type {HTMLElement|null} */ (document.getElementById('iolPoseAxialVal'));
    if (val) val.textContent = '±' + parseFloat((/** @type {HTMLInputElement} */ (this)).value).toFixed(2) + ' mm';
  });

  const btnPoseDetailedReport = document.getElementById('btnPoseDetailedReport');
  if (btnPoseDetailedReport) btnPoseDetailedReport.addEventListener('click', scrollToPoseDetailedReport);

  const btnExportPDF = document.getElementById('btnExportPDF');
  if (btnExportPDF) btnExportPDF.addEventListener('click', exportReportPDF);

  const poseRecalcBtnWrap = document.getElementById('poseRecalcBtnWrap');
  if (poseRecalcBtnWrap) poseRecalcBtnWrap.addEventListener('click', launchIOLPoseDistanceAnalysis);

  const btnClosePoseReport = document.getElementById('btnClosePoseReport');
  if (btnClosePoseReport) btnClosePoseReport.addEventListener('click', closePoseDetailedReport);

  // ── Results matrix buttons ──
  const monoSASelect = document.getElementById('monoSASelect');
  if (monoSASelect) monoSASelect.addEventListener('change', clearMatrixCellCache);

  // Neural PSF toggle: clear cache and re-render optotype matrix
  const neuralPSFCb = document.getElementById('cfgNeuralPSF');
  if (neuralPSFCb) neuralPSFCb.addEventListener('change', function() {
    clearMatrixCellCache();
    if (APP.appState.optotype) rerenderOptotypeMatrix();
  });

  // Metric column toggle buttons (Strehl, MTFa, VSOTF)
  document.querySelectorAll('.mat-metric-btn').forEach(function(btn) {
    (/** @type {HTMLElement} */ (btn)).addEventListener('click', function() {
      this.classList.toggle('active');
      if (APP.appState.optotype) rerenderOptotypeMatrix();
    });
  });

  // Metric vergence slider
  var metricSlider = document.getElementById('metricVergSlider');
  if (metricSlider) metricSlider.addEventListener('input', function() {
    var v = parseFloat((/** @type {HTMLInputElement} */ (this)).value);
    var lbl = document.getElementById('metricVergLabel');
    if (lbl) lbl.textContent = (v >= 0 ? '+' : '') + v.toFixed(2) + ' D';
    if (APP.appState.optotype) rerenderOptotypeMatrix();
  });

  const matrixGroupByPupilBtn = document.getElementById('matrixGroupByPupilBtn');
  if (matrixGroupByPupilBtn) matrixGroupByPupilBtn.addEventListener('click', function() {
    toggleMatrixGroupByPupil('optotype');
  });

  const psfGroupByPupilBtn = document.getElementById('psfGroupByPupilBtn');
  if (psfGroupByPupilBtn) psfGroupByPupilBtn.addEventListener('click', function() {
    toggleMatrixGroupByPupil('psf');
  });

  // Optotype matrix mode buttons
  document.querySelectorAll('button[data-matrix="optotype"]').forEach(function(btn) {
    (/** @type {HTMLElement} */ (btn)).addEventListener('click', function() {
      toggleMatrixMode((/** @type {HTMLElement} */ (this)), 'optotype');
    });
  });

  // PSF matrix mode buttons
  document.querySelectorAll('button[data-matrix="psf"]').forEach(function(btn) {
    (/** @type {HTMLElement} */ (btn)).addEventListener('click', function() {
      toggleMatrixMode((/** @type {HTMLElement} */ (this)), 'psf');
    });
  });
}

// ── Section activation helper (used by bindAnalysisSectionUI) ──
function _activateSection(sectionId, checkbox) {
  const section = document.getElementById(sectionId);
  if (!section) return;
  if (checkbox.checked) {
    section.classList.add('active');
    if (!section.classList.contains('open')) toggleSection(sectionId);
  } else {
    section.classList.remove('active');
  }
}

// ============================================================
//  [N5b] ANALYSIS SECTION BINDINGS \(toric / HOA / SA / perfect corne -> src/ui/analysisBindings.js (1 fonctions).
// ============================================================

// ============================================================
//  [N5a] BOOTSTRAP — single entry point -> src/ui/bootstrap.js (1 fonctions).
// ============================================================

// ============================================================
//  [N5a] CONSOLE LOG -> src/ui/console.js (6 fonctions).
// ============================================================

// ============================================================
//  [N5a] PROGRESS -> src/ui/progress.js (7 fonctions).
// ============================================================

// ============================================================
//  [N5a] POLYCHROMATIC CONSTANTS \& UI TOGGLE -> src/ui/polychromaticToggle.js (0 fonctions).
// ============================================================

// ============================================================
//  [PHASE 3a] FFT module moved to src/core/fft.js
//  fft1d, createFFTWorkspace, fft2d, fftshift2d remain accessible
//  as global functions thanks to hoisted function declarations.
// ============================================================

// ============================================================
//  [PHASE 3b] MATH UTILITIES moved to src/core/math.js
//  linspace, bilinearInterp, bilinearInterpSlow, gradient2d, jetColor
//  remain accessible globally (hoisted function declarations).
// ============================================================

// ============================================================
//  [PHASE 3e] OPTICS CORE block moved to src/core/optics.js
//  16 fonctions deplacees (pupil grid, ray-tracing, cornea OPD,
//  implant sampling, PTD fit). Restent accessibles globalement.
// ============================================================

// ============================================================
//  [PHASE 3i] PISTON+TILT + FIXED RETINAL FOCUS + IOL POWER +
//  BENCH HELPERS deplaces vers src/core/bench.js (9 fonctions).
// ============================================================

// ============================================================
//  [PHASE 3h] PERFECT CORNEA helpers + biconic surface moved to
//  src/core/cornea.js (6 fonctions).
//  Les orchestrateurs through-focus (sweepThroughFocus, findTFIndices,
//  simulateResidualCase) restent ici, extractibles plus tard.
// ============================================================


// ── [PHASE 3k] sweepThroughFocus, findTFIndices, simulateResidualCase
// deplaces vers src/core/simulation.js ──




// ============================================================
//  [PHASE 3c] Zernike / corneal OPD block moved to src/core/zernike.js
//  12 fonctions deplacees, restent accessibles globalement.
//  Note : fitZernikeModesOnOPDFinite (plus bas dans ce fichier)
//  est appelee par removeCornealAstigmatismWithUncertainty -> OK grace
//  au hoisting global des function declarations.
// ============================================================

// ============================================================
//  [PHASE 3f] IOL POSE GEOMETRY HELPERS moved to src/core/iolPose.js
//  8 fonctions : deg2rad, matMul3, rotX3/Y3/Z3, normalizeIOLPose,
//  buildIOLPoseMatrix, hasNonZeroIOLPose.
// ============================================================

// ============================================================
//  [PHASE 3g] SYNTHETIC TORIC TERM + TORIC IQ OPTIMIZATION
//  deplaces vers src/core/toric.js (14 fonctions).
//  Inclut fitZernikeModesOnOPDFinite qui etait signalee comme
//  dependance croisee de zernike.js -- maintenant zernike.js <-> toric.js.
// ============================================================

// ============================================================
//  [PHASE 3j] POLYCHROMATIC PIPELINE moved to src/core/polychromatic.js
//  5 fonctions : spectres photopiques et longueurs d'onde de reference.
// ============================================================

// ============================================================
//  [N5a] UI → CONFIG BRIDGE -> src/ui/configBridge.js (7 fonctions).
// ============================================================

// ============================================================
//  [PHASE 3n] PURE CONFIG VALIDATION + orchestrateurs PSF haut-niveau
//  deplaces vers src/core/opticsPipeline.js (19 fonctions).
// ============================================================

// ============================================================
//  [PHASE 4b] PARSER UTILITIES moved to src/io/parserUtils.js
//  4 fonctions : polarToCartesianGrid, polarRadiusToDiopters,
//  createPolarParserHelpers, gridRadiusToDiopters.
// ============================================================

// ============================================================
//  [N5c] CSV PARSERS -> src/ui/exampleEyesUI.js (31 fonctions).
// ============================================================

// ============================================================
//  [N5c] UI LAUNCHERS FOR INTERNAL TOOLS -> src/ui/internalTools.js (0 fonctions).
// ============================================================

// ============================================================
//  [N5c bis] UI LAUNCHERS -> src/ui/internalTools.js (0 fonctions).
// ============================================================


// ============================================================
//  [N5c-bis] UI LAUNCHERS -> src/ui/internalTools.js (66 fonctions).
// ============================================================


// ============================================================
//  [N5c] SCANSYS SUPPORT — elevation -> src/io/scansysSupport.js (9 fonctions).
// ============================================================

// ============================================================
//  [N5c] VISUALIZATION -> src/render/canvas2d.js (11 fonctions).
// ============================================================

// ============================================================
//  DEMO DATA (gzipped + base64)
// ============================================================
// ============================================================
//  [PHASE 2] The 23 DEMO_*_B64 constants have been moved to
//  src/data/demoData.js and are loaded BEFORE this script.
//  They remain accessible by bare name thanks to the shared
//  global lexical environment of classic (non-module) scripts.
// ============================================================

async function decompressB64(b64str) {
  const binary = atob(b64str);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  // 2026-05-10 (REBAKE-1D) — auto-detect format. Legacy demoData.js used
  // gzip+base64 (magic bytes 1F 8B at offset 0). The rebake-1D output
  // produces raw JSON (UTF-8) base64-encoded directly. Branch on the
  // first two bytes : gzipped → decompress ; otherwise → return as-is.
  const isGzip = (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b);
  if (!isGzip) {
    // Raw UTF-8 — no decompression step, just decode the bytes.
    return new TextDecoder().decode(bytes);
  }
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const reader = ds.readable.getReader();
  const chunks = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) { result.set(c, offset); offset += c.length; }
  return new TextDecoder().decode(result);
}

// ── [PHASE 4d] parseImplantJSON deplacee vers src/io/implantParser.js ──


async function loadDemo() {
  const btn = /** @type {HTMLButtonElement|null} */ (document.getElementById('btnDemo'));
  if (!btn) return;
  // If demo already loaded, clear everything and reset
  if (btn.dataset.demoLoaded === '1') {
    resetDemo();
    return;
  }
  btn.disabled = true; btn.textContent = T('loading');
  const ps = APP.appState.pentacam;
  try {
    // Clear any previous cornea data (e.g. OPDScan from a prior upload)
    clearCorneaDataFields();
    // Load first example eye as the default cornea (full quadruplet)
    if (!ps.elevation && EXAMPLE_EYES_DATA && EXAMPLE_EYES_DATA.length > 0) {
      var firstEye = EXAMPLE_EYES_DATA[0];
      if (firstEye.ele && firstEye.bfs && firstEye.cur && firstEye.pac) {
        var texts;
        if (firstEye.ele === 'DEMO') {
          texts = await Promise.all([
            decompressB64(DEMO_PENTACAM_B64), decompressB64(DEMO_BFS_B64),
            decompressB64(DEMO_CUR_B64), decompressB64(DEMO_PAC_B64)
          ]);
        } else {
          texts = await Promise.all([
            decompressB64(firstEye.ele), decompressB64(firstEye.bfs),
            decompressB64(firstEye.cur), decompressB64(firstEye.pac)
          ]);
        }
        ps.instrument = 'pentacam';
        ps.elevation = parsePentacamCSV(texts[0]);
        addGradientsToSurf(ps.elevation.front);
        addGradientsToSurf(ps.elevation.backRelFront);
        ps.files.push({ name: firstEye.l + '_ELE', type: 'elevation', instrument: 'pentacam', status: 'ok' });
        ps.elevationBFS = parseElevationBFS(texts[1]);
        ps.files.push({ name: firstEye.l + '_BFS', type: 'elevation_bfs', instrument: 'pentacam', status: 'ok' });
        ps.curvature = parseCurvatureCSV(texts[2]);
        ps.files.push({ name: firstEye.l + '_CUR', type: 'curvature', instrument: 'pentacam', status: 'ok' });
        ps.pachymetry = parsePachymetryCSV(texts[3]);
        ps.files.push({ name: firstEye.l + '_PAC', type: 'pachymetry', instrument: 'pentacam', status: 'ok' });
        ps.metadata = { sourceFile: 'Example: ' + firstEye.l };
        // Highlight first eye card
        document.querySelectorAll('.example-eye-card').forEach(function(c) {
          const cEl = /** @type {HTMLElement} */ (c);
          cEl.style.borderColor = cEl.dataset.eyeId === firstEye.id ? '#0f3460' : 'transparent';
          cEl.style.background = cEl.dataset.eyeId === firstEye.id ? '#e8edf5' : '';
        });
      } else {
        // Fallback to old B64 demo data
        const [pentacamText, bfsText, curText, pacText] = await Promise.all([
          decompressB64(DEMO_PENTACAM_B64), decompressB64(DEMO_BFS_B64),
          decompressB64(DEMO_CUR_B64), decompressB64(DEMO_PAC_B64),
        ]);
        ps.elevation = parsePentacamCSV(pentacamText);
        ps.files.push({ name: 'demo_ELE.csv', type: 'elevation', status: 'ok' });
        addGradientsToSurf(ps.elevation.front);
        addGradientsToSurf(ps.elevation.backRelFront);
        ps.elevationBFS = parseElevationBFS(bfsText);
        ps.files.push({ name: 'demo_ELE_BFS_8mm.csv', type: 'elevation_bfs', status: 'ok' });
        ps.curvature = parseCurvatureCSV(curText);
        ps.files.push({ name: 'demo_CUR.csv', type: 'curvature', status: 'ok' });
        ps.pachymetry = parsePachymetryCSV(pacText);
        ps.files.push({ name: 'demo_PAC.csv', type: 'pachymetry', status: 'ok' });
      }
    }
    if (!ps.implant && ps.implants.length === 0) {
      // ── Data-driven loading via APP.data.implantRepository ──
      // Tous les implants sont declares dans src/data/implantRepository.js.
      // Pour ajouter un implant : une entree dans le REGISTRY + la constante
      // DEMO_IMPLANT_*_B64 dans demoData.js. RIEN a changer ici.
      //
      // loadBase64(id) est le HOOK unique pour le chiffrement futur :
      // quand on ajoutera AES, seule cette fonction changera, pas ce code-ci.
      const repo = APP.data.implantRepository;
      const implantIds = repo.list();   // deja ordonne : monofocal, edof, trifocal

      // 1. Recupere tous les payloads (synchrone, peut etre async demain)
      const b64Payloads = implantIds.map(function(id) { return repo.loadBase64(id); });

      // 2. Decompresse tous les payloads en parallele
      const jsonTexts = await Promise.all(b64Payloads.map(decompressB64));

      // 3. Parse + ajoute au store dans l'ordre
      for (let i = 0; i < implantIds.length; i++) {
        const id = implantIds[i];
        const meta = repo.getMetadata(id);
        try {
          const implantData = parseImplantJSON(jsonTexts[i]);
          const entry = addImplantToStore(implantData, meta.displayName);
          if (entry) {
            entry.color = meta.color;
            entry.category = meta.category;  // for category grouping in dropdown
          }
          ps.files.push({ name: meta.displayName + '.csv', type: 'implant', status: 'ok' });
        } catch (e) {
          console.warn('[loadDemo] skip ' + id + ': ' + (e && e.message));
        }
      }

      // Default to single implant mode
      var radioS = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgImplantModeSingle'));
      if (radioS) { radioS.checked = true; switchImplantMode('single'); }
    }
    syncLegacyGlobals();
    updateFileInventory();
    // Hide cornea file list — only thumbnails visible for example eyes
    var corneaInvDemo = document.getElementById('corneaInventory');
    if (corneaInvDemo) corneaInvDemo.style.display = 'none';
    updateImplantInventory();
    checkReady();
    // Auto-expand steps 1 and 2 after loading demo data
    ['wfStep1','wfStep2'].forEach(function(sid) {
      var el = document.getElementById(sid);
      if (el) { el.classList.remove('wf-collapsed'); el.classList.add('open'); }
    });
    // Force re-render all example thumbnails (may have been skipped when parent was hidden)
    try {
      initExampleEyes();
      initExampleOPDScan();
      initExampleAnterion();
      initExampleScansys();
      initExampleScansysElev();
      initExampleMS39();
      initExampleMS39Topo();
      initExampleTracey();
    } catch(e) { console.warn('Thumb re-render:', e); }
    btn.textContent = T('demoLoaded');
    btn.style.background = '#6c757d';
    btn.dataset.demoLoaded = '1';
    btn.disabled = false;
    // Tag steps 1 & 2 as demo-loaded (rose style)
    ['wfStep1','wfStep2'].forEach(function(sid) {
      var el = document.getElementById(sid);
      if (el) el.classList.add('wf-demo');
    });
  } catch (err) {
    notifyError('Error: ' + err.message);
    btn.disabled = false; btn.textContent = T('loadDemo');
  }
}

function resetDemo() {
  var btn = document.getElementById('btnDemo');
  var ps = APP.appState.pentacam;
  // Clear cornea data
  ps.elevation = null;
  ps.elevationBFS = null;
  ps.curvature = null;
  ps.pachymetry = null;
  ps.wavefront = null;
  ps.metadata = null;
  ps.instrument = null;
  // Clear implant data
  ps.implant = null;
  ps.implants = [];
  // Clear files
  ps.files = [];
  // Reset UI
  var corneaInv = document.getElementById('corneaInventory');
  if (corneaInv) { corneaInv.innerHTML = ''; corneaInv.style.display = 'none'; }
  var implantInv = document.getElementById('implantInventory');
  if (implantInv) { implantInv.innerHTML = ''; implantInv.style.display = 'none'; }
  // Deselect all example eye cards
  document.querySelectorAll('.example-eye-card').forEach(function(c) {
    const cEl = /** @type {HTMLElement} */ (c);
    cEl.style.borderColor = 'transparent';
    cEl.style.background = '';
  });
  // Hide implant compare toggle
  var ict = document.getElementById('implantCompareToggle');
  if (ict) ict.style.display = 'none';
  // Re-collapse all steps
  ['wfStep1','wfStep2','wfStep3','wfStep4','wfStep5','wfStep6'].forEach(function(sid) {
    var el = document.getElementById(sid);
    if (el) { el.classList.add('wf-collapsed'); el.classList.remove('open','wf-done','wf-demo'); }
  });
  // Hide results panel
  var rp = document.getElementById('resultsPanel');
  if (rp) rp.style.display = 'none';
  // Reset button
  btn.textContent = T('loadDemo');
  btn.style.background = '#f8bbd0';
  btn.dataset.demoLoaded = '';
  btn.disabled = false;
  // Update workflow state
  checkReady();
}

// updateAcuityDisplay() and switchImplantMode('single') are now called from bootstrapApp()

// ── [PHASE 3w] autoRotation.js -> src/analysis/ (6 fonctions) ──

// ── [PHASE 3w] selfTests.js -> src/tests/ (1 fonctions) ──

// ── [PHASE 3w] smokeTests.js -> src/tests/ (1 fonctions) ──

// ── [PHASE 3w] goldenCases.js -> src/tests/ (1 fonctions) ──
