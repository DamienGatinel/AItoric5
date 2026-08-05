// src/calibration/stimulusGenerator.js
//
// Round 8.2 — On-the-fly calibration stimulus generator.
//
// Goal : produce ONE convolved optotype image without running the full
// through-focus simulation pipeline. The user (calibration session) wants
// to draw a random configuration (cornea + IOL + pupil + defocus + toric
// or HOA correction + optotype + logmar) and see the convolved image
// in ~50-100 ms instead of the multi-second TF sweep.
//
// Architecture :
//
//   buildLibrary()         → snapshot of available choices given the
//                            current APP state (loaded cornea + implants).
//   sampleTrialParams(...) → seeded RNG draws a (cornea, iol, pupil,
//                            defocus, corrections, stim, logmar).
//   generateTrial(params)  → builds the residual wavefront, computes PSF
//                            at the chosen vergence (cached), renders the
//                            chosen optotype, convolves, hashes the image.
//                            Returns the full trial bundle for the
//                            calibration UI to display + record.
//
// PSF cache key : sha-of(corneaId, iolId, pupil, defocus, toric, hoa).
// The cache is in-memory on the APP namespace and survives across trials
// in the same session — repeated draws of the same tuple are O(1) after
// the first generation.
//
// Public API exposed on window.calibrationStimulusGenerator.

(function () {
  'use strict';

  // ─────────────────────────────────────────────────────────────────
  //  RNG — seeded deterministic for reproducibility (image hashing).
  //  Mulberry32 — simple 32-bit PRNG, good enough for our purposes.
  // ─────────────────────────────────────────────────────────────────
  function _mulberry32(seed) {
    var s = seed >>> 0;
    return function () {
      s = (s + 0x6D2B79F5) >>> 0;
      var t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function _newSeed() {
    // F-P1.1 (Opus follow-up S1.6, 2026-05-06) — return the session
    // PRNG draw as-is. The previous v1.6 implementation XORed it with
    // Date.now() under the (incorrect) reasoning that "Date.now()
    // preserves day-to-day novelty". The session PRNG is itself a
    // PRNG — it returns a different number on every call by
    // construction. XORing with Date.now() reintroduced wall-clock
    // dependence and broke the replay contract : two replays of
    // setSessionSeed(42) produced *different* _newSeed() values
    // because Date.now() differed.
    //
    // Now : the PRNG draw alone gives within-session novelty AND
    // cross-replay determinism, exactly as the clinical-pilot audit
    // trail requires.
    //
    // 32-bit unsigned ; not cryptographic, fine for trial reproducibility.
    var ts = (typeof window !== 'undefined') ? window.calibrationTrialSampler : null;
    if (ts && typeof ts.nextUint32 === 'function') {
      return ts.nextUint32() >>> 0;
    }
    // Bootstrap fallback — sampler not loaded yet. Math.random() was
    // the original defect ; Date.now() alone is the safer bootstrap
    // fallback. Day-to-day uniqueness is preserved (ms resolution),
    // and inside a single bootstrap window successive calls return
    // values that differ by the elapsed milliseconds.
    return (Date.now() & 0xFFFFFFFF) >>> 0;
  }

  function _pickRandom(rng, list) {
    if (!list || !list.length) return null;
    return list[Math.floor(rng() * list.length)];
  }

  function _pickWithBounds(rng, lo, hi, step) {
    if (!Number.isFinite(step) || step <= 0) {
      return lo + rng() * (hi - lo);
    }
    var n = Math.floor((hi - lo) / step) + 1;
    return lo + step * Math.floor(rng() * n);
  }

  // ─────────────────────────────────────────────────────────────────
  //  Cheap content hash (FNV-1a 32-bit) — for deduplication / row
  //  identity. NOT cryptographic. Stored as 8-char hex.
  // ─────────────────────────────────────────────────────────────────
  function _hashFloat64Array(arr) {
    var h = 2166136261;
    if (!arr || !arr.length) return '00000000';
    // Sample at most 4096 evenly spaced values to keep the hash O(1) for
    // huge images. For 256x256=65536 pixels this skips 16 of every 17.
    var step = Math.max(1, Math.floor(arr.length / 4096));
    for (var i = 0; i < arr.length; i += step) {
      // Quantise to int32 to make the hash insensitive to float noise
      // smaller than 1e-6 (which can come from FFT roundoff).
      var v = Math.round(arr[i] * 1e6) | 0;
      h ^= v & 0xff;
      h = Math.imul(h, 16777619) >>> 0;
      h ^= (v >>> 8) & 0xff;
      h = Math.imul(h, 16777619) >>> 0;
      h ^= (v >>> 16) & 0xff;
      h = Math.imul(h, 16777619) >>> 0;
      h ^= (v >>> 24) & 0xff;
      h = Math.imul(h, 16777619) >>> 0;
    }
    var hex = h.toString(16);
    while (hex.length < 8) hex = '0' + hex;
    return hex;
  }

  // ─────────────────────────────────────────────────────────────────
  //  Audit P3.5 — full SHA-256 hashing for benchmark / retest rows.
  //
  //  The FNV-1a quickHash above samples the array (1 of every ~17 floats)
  //  and quantises to 1e-6 — fine as a content-identity heuristic but
  //  too weak for a benchmark / publication / patent-grade record.
  //
  //  This helper canonicalises the Float64Array as 32-bit signed integers
  //  (×1e9 to capture 9 decimal digits, well below typical FFT roundoff)
  //  and runs SHA-256 via the Web Crypto API.
  //
  //  Returns a Promise<string> hex digest. Call only when needed (the
  //  computation is O(N) and async ; not enabled on every trial).
  // ─────────────────────────────────────────────────────────────────
  function _sha256OfFloat64Array(arr) {
    if (typeof crypto === 'undefined' || !crypto.subtle || !crypto.subtle.digest) {
      return Promise.reject(new Error('Web Crypto unavailable'));
    }
    if (!arr || !arr.length) return Promise.resolve('00');
    var n = arr.length;
    // Audit 2026-05-05 (external Claude Opus review) — int32 overflow.
    // Previous : Math.round(v * 1e9) | 0 — `| 0` truncates to int32, so
    // values with |v| > 2.147 overflow silently and the SHA is computed
    // on the wrong int32. PSF arrays normalised to peak=1 are fine, but
    // OPD/wavefront arrays in microns can hit values of several units.
    // Two arrays differing only in a high-magnitude tail would then be
    // SHA-equivalent.
    //
    // Fix : hash the raw IEEE-754 Float64 bytes directly. This is the
    // bit-reproducible option and removes the magnitude limit. NaN is
    // canonicalised to 0 before hashing so two arrays that differ only
    // in NaN positions still hash differently from a clean array (the
    // canonical 0 differs from NaN bytes).
    var f64 = new Float64Array(n);
    for (var j = 0; j < n; j++) {
      var vv = arr[j];
      f64[j] = Number.isFinite(vv) ? vv : 0;
    }
    var bytes = new Uint8Array(f64.buffer, f64.byteOffset, f64.byteLength);
    return crypto.subtle.digest('SHA-256', bytes).then(function (buf) {
      var out = new Uint8Array(buf);
      var hex = '';
      for (var i = 0; i < out.length; i++) {
        var h = out[i].toString(16);
        if (h.length < 2) h = '0' + h;
        hex += h;
      }
      return hex;
    });
  }

  /**
   * Compute the full SHA-256 hashes of a generated trial. Use this for
   * benchmark and retest trials, where bit-for-bit identity proof is
   * required (audit P3.5).
   *
   * Returns Promise<{ stimSha256, convSha256, psfSha256 }>.
   */
  function computeFullHashes(trial) {
    if (!trial) return Promise.reject(new Error('No trial'));
    var stimData = trial.stim && trial.stim.data;
    var convData = trial.conv && trial.conv.data;
    var psfData  = trial.psf;
    return Promise.all([
      stimData ? _sha256OfFloat64Array(stimData) : Promise.resolve(null),
      convData ? _sha256OfFloat64Array(convData) : Promise.resolve(null),
      psfData  ? _sha256OfFloat64Array(psfData)  : Promise.resolve(null)
    ]).then(function (hs) {
      return {
        stimSha256: hs[0],         // ideal image
        convSha256: hs[1],         // displayed (convolved) image
        psfSha256:  hs[2]
      };
    });
  }

  // Audit P0 — Hash of the runtime optical config, so a PSF cached under
  // one (gridN, padFactor, wavelength, polychromatic, fEye, SCE, sign,
  // scale) cannot be reused under another. This was a silent stale-cache
  // bug : changing the runtime config mid-session reused obsolete PSFs.
  function _opticsConfigHash(cfg) {
    if (!cfg || typeof cfg !== 'object') return 'cfg_null';
    var parts = [
      'gN' + (Number.isFinite(cfg.gridN) ? cfg.gridN : '?'),
      'pF' + (Number.isFinite(cfg.padFactor) ? cfg.padFactor : '?'),
      'wl' + (Number.isFinite(cfg.wavelength) ? Math.round(cfg.wavelength) : '?'),
      'po' + (cfg.polyEnabled ? '1' : '0'),
      'fE' + (Number.isFinite(cfg.fEye) ? cfg.fEye.toFixed(2) : '?'),
      'sce' + (cfg.sceEnabled ? '1' : '0'),
      'rho' + (Number.isFinite(cfg.sceRho) ? cfg.sceRho.toFixed(3) : '0'),
      'sg' + (Number.isFinite(cfg.sign) ? cfg.sign : '?'),
      'sc' + (Number.isFinite(cfg.scale) ? cfg.scale.toFixed(3) : '?')
    ];
    return parts.join(',');
  }

  function _paramsCacheKey(p, cfg) {
    // Deterministic key from the parameters that affect the PSF.
    // Optotype size / kind do NOT enter the PSF cache — they only
    // affect the convolution stage.
    // Audit P0 — opticsConfigHash now part of the key.
    // Audit P3 (defensive) — tolerate missing pupil/defocus instead of
    // throwing on `.toFixed of undefined` ; this was a hidden bug
    // exposed by partial-params calls in the dev console.
    var pupTag = (p && Number.isFinite(p.pupilMm))  ? p.pupilMm.toFixed(2)  : '_pup';
    var defTag = (p && Number.isFinite(p.defocusD)) ? p.defocusD.toFixed(3) : '_def';
    return [
      (p && p.corneaId)   || '_',
      (p && p.iolId)      || '_noiol',
      pupTag,
      defTag,
      (p && p.toricCorrection) ? 'T1' : 'T0',
      (p && p.hoaCorrection)   ? 'H1' : 'H0',
      _opticsConfigHash(cfg)
    ].join('|');
  }

  // ─────────────────────────────────────────────────────────────────
  //  Library — snapshot of what the current APP state offers.
  // ─────────────────────────────────────────────────────────────────
  /**
   * Default sampling grid for calibration trials. Tuned so the typical
   * trial covers a clinically realistic operating point :
   *   pupil   2 to 5 mm in 1 mm steps
   *   defocus -3 to +1 D (object vergence) in 0.25 D steps
   *   logmar  −0.1 to +1.0 in 0.1 steps (matches predicted-VA grid)
   */
  var DEFAULT_GRIDS = {
    pupils:        [2.0, 3.0, 4.0, 5.0],
    defocusD:      _arange(-3.0, 1.0, 0.25),
    logmars:       [-0.1, 0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.7, 1.0],
    stimulusKinds: ['sloan', 'letters', 'etdrs', 'tumblingE', 'landoltC'],
    correctionsToric: [false, true],
    correctionsHoa:   [false, true]
  };

  function _arange(lo, hi, step) {
    var out = [];
    for (var v = lo; v <= hi + 1e-9; v += step) out.push(+v.toFixed(3));
    return out;
  }

  /**
   * Snapshot the available cornea + implant choices from APP.
   * Returns a library object that sampleTrialParams can draw from.
   */
  function buildLibrary(opts) {
    opts = opts || {};
    var lib = {
      corneas: [],
      iols:    [],
      pupils:        opts.pupils        || DEFAULT_GRIDS.pupils,
      defocusD:      opts.defocusD      || DEFAULT_GRIDS.defocusD,
      logmars:       opts.logmars       || DEFAULT_GRIDS.logmars,
      stimulusKinds: opts.stimulusKinds || DEFAULT_GRIDS.stimulusKinds,
      correctionsToric: opts.correctionsToric || DEFAULT_GRIDS.correctionsToric,
      correctionsHoa:   opts.correctionsHoa   || DEFAULT_GRIDS.correctionsHoa
    };

    // Cornea — for now we only know about THE currently-loaded cornea.
    // A future extension can expose multiple corneas via a registry.
    if (typeof APP !== 'undefined' && APP.appState && APP.appState.pentacam
        && (APP.appState.pentacam.elevation || APP.appState.pentacam.wavefront)) {
      var p = APP.appState.pentacam;
      var label = (p.metadata && (p.metadata.label || p.metadata.sourceFile))
                  || p.instrument || 'cornea';
      lib.corneas.push({
        id:          p.metadata && (p.metadata.label || p.instrument) || 'currentCornea',
        label:       String(label),
        eye:         p.eyeSide || (p.metadata && p.metadata.eye) || 'OD',
        instrument:  p.instrument || 'unknown',
        // Reference held by id ; resolveCornea() does the actual sampling
        // when the trial is generated. We deliberately don't snapshot the
        // grid here because the pupil is sampled per trial.
        _ref:        'APP.appState.pentacam'
      });
    }

    // IOLs — read the currently loaded implants.
    // Audit fix — implants live under APP.appState.pentacam.implants
    // (per src/analysis/hoaImpact.js, src/analysis/iolPositionDistance.js).
    // The previous APP.appState.implants path was wrong : the array was
    // never found, lib.iols stayed empty (only `_noiol`), and every
    // smart-sampler trial degenerated to "cornea only".
    var implantList = null;
    if (typeof APP !== 'undefined' && APP.appState) {
      if (APP.appState.pentacam && Array.isArray(APP.appState.pentacam.implants)) {
        implantList = APP.appState.pentacam.implants;
      } else if (Array.isArray(APP.appState.implants)) {
        implantList = APP.appState.implants;   // legacy fallback
      }
    }
    if (Array.isArray(implantList)) {
      implantList.forEach(function (imp) {
        if (!imp) return;
        lib.iols.push({
          id:    imp.id || imp.name || ('iol_' + lib.iols.length),
          label: imp.name || imp.filename || imp.id || 'IOL',
          color: imp.color || null,
          _ref:  imp
        });
      });
    }
    // The "no IOL" choice is always allowed — useful to generate
    // cornea-only stimuli for the U-model and confound-control.
    lib.iols.unshift({ id: '_noiol', label: 'No IOL (cornea only)', _ref: null });

    return lib;
  }

  // ─────────────────────────────────────────────────────────────────
  //  Sampling
  // ─────────────────────────────────────────────────────────────────

  /**
   * Sample a random trial parameter set from the library.
   * Constraints : if there's no cornea loaded, returns null.
   */
  function sampleTrialParams(library, opts) {
    opts = opts || {};
    if (!library || !library.corneas || !library.corneas.length) {
      return null;
    }
    var seed = Number.isFinite(opts.seed) ? (opts.seed >>> 0) : _newSeed();
    var rng = _mulberry32(seed);

    var cornea = _pickRandom(rng, library.corneas);
    var iol    = _pickRandom(rng, library.iols);
    var pupil  = _pickRandom(rng, library.pupils);
    var defoc  = _pickRandom(rng, library.defocusD);
    var stim   = opts.stimulusKind || _pickRandom(rng, library.stimulusKinds);
    var logmar = opts.logmar != null
                  ? +opts.logmar
                  : _pickRandom(rng, library.logmars);
    var toric  = _pickRandom(rng, library.correctionsToric);
    var hoa    = _pickRandom(rng, library.correctionsHoa);

    return {
      corneaId:        cornea.id,
      corneaLabel:     cornea.label,
      iolId:           iol.id,
      iolLabel:        iol.label,
      pupilMm:         pupil,
      defocusD:        defoc,
      stimulusKind:    stim,
      logmar:          logmar,
      toricCorrection: !!toric,
      hoaCorrection:   !!hoa,
      seed:            seed,
      _corneaRef:      cornea._ref,
      _iolRef:         iol._ref
    };
  }

  // ─────────────────────────────────────────────────────────────────
  //  PSF cache + computation
  // ─────────────────────────────────────────────────────────────────
  function _ensureCache() {
    if (typeof APP === 'undefined') return null;
    if (!APP.cache)                  APP.cache = {};
    if (!APP.cache.calibStimulus)   APP.cache.calibStimulus = {
      psfByKey: Object.create(null),
      hits: 0, misses: 0
    };
    return APP.cache.calibStimulus;
  }

  /**
   * Build the residual wavefront + compute the PSF at the requested
   * vergence. Cached by paramsCacheKey(params).
   */
  function _buildOrLoadPSF(params, cfg) {
    var cache = _ensureCache();
    var key = _paramsCacheKey(params, cfg);
    if (cache && cache.psfByKey[key]) {
      cache.hits++;
      return cache.psfByKey[key];
    }
    if (cache) cache.misses++;

    // Build pupil grid at the requested pupil size.
    var grid = buildPupilGrid(params.pupilMm, cfg.gridN);
    var N = cfg.gridN * cfg.gridN;

    // Audit P3.6 — for benchmark trials, bypass the patient-cornea path
    // and use a SYNTHETIC canonical cornea (zero residual OPD relative
    // to the eye-model reference sphere). The IOL is also forced to a
    // canonical "emmetropic monofocal" (zero OPD on the pupil grid).
    // This guarantees that two examiners running the same benchmark
    // label see bit-for-bit identical images regardless of which patient
    // cornea is loaded into the app.
    var corneaOPD;
    var implantOPD;
    if (params._canonicalRef) {
      corneaOPD  = new Float64Array(N);   // canonical cornea : zero residual OPD
      implantOPD = new Float64Array(N);   // canonical IOL    : zero OPD
    } else {
      // Cornea OPD (patient-loaded).
      var corneaRes = getCurrentCorneaResult(grid, cfg);
      if (window.siaModel && typeof window.siaModel.applySiaToCorneaResultFromDOM === 'function') {
        corneaRes = window.siaModel.applySiaToCorneaResultFromDOM(corneaRes, grid, {});
      }
      corneaOPD = corneaRes.opl_um;
      // Implant OPD (or zero if no IOL).
      implantOPD = new Float64Array(N);
      if (params._iolRef && params._iolRef.data
          && Array.isArray(params._iolRef.data.x)
          && Array.isArray(params._iolRef.data.y)
          && params._iolRef.data.w) {
        var sign  = Number.isFinite(cfg.sign)  ? cfg.sign  : 1;
        var scale = Number.isFinite(cfg.scale) ? cfg.scale : 1;
        implantOPD = sampleImplant(params._iolRef.data, grid.X, grid.Y, N,
                                   sign, scale, null, null);
      }
    }

    var totalOPD = new Float64Array(N);
    for (var i = 0; i < N; i++) {
      var c = corneaOPD[i], r = implantOPD[i];
      totalOPD[i] = (Number.isFinite(c) ? c : 0) + (Number.isFinite(r) ? r : 0);
    }

    // Toric / HOA corrections — for v1 we approximate by fitting the
    // requested mode out of the wavefront before the focus fit. The full
    // pipeline has dedicated paths (toricBenefit.js, hoaImpact.js) ; here
    // we lean on those when available.
    //
    // Audit P0.15 — silent fall-through hid the case where the correction
    // was REQUESTED but not actually APPLIED (helper missing, math error,
    // residual undefined). We now record the three states explicitly :
    //   *Requested  — boolean intent from params
    //   *Applied    — true iff the residual was actually replaced
    //   *Error      — the error message if the helper threw
    // These will be propagated onto the trial row by generateTrial().
    var corrected = totalOPD;
    var toricRequested = !!params.toricCorrection;
    var toricApplied   = false;
    var toricError     = null;
    if (toricRequested) {
      if (typeof removeAstigmatismFromOPD === 'function') {
        try {
          var ast = removeAstigmatismFromOPD(corrected, grid.X, grid.Y, grid.mask, N, params.pupilMm / 2);
          if (ast && ast.residual) {
            corrected = ast.residual;
            toricApplied = true;
          } else {
            toricError = 'no_residual_returned';
          }
        } catch (e) {
          toricError = (e && e.message) ? e.message : String(e);
        }
      } else {
        toricError = 'helper_unavailable';
      }
    }
    var hoaRequested = !!params.hoaCorrection;
    var hoaApplied   = false;
    var hoaError     = null;
    if (hoaRequested) {
      if (typeof removeCornealHOA === 'function') {
        try {
          var hoa = removeCornealHOA(corrected, grid.X, grid.Y, grid.mask, N, params.pupilMm / 2, {});
          if (hoa && hoa.residual) {
            corrected = hoa.residual;
            hoaApplied = true;
          } else {
            hoaError = 'no_residual_returned';
          }
        } catch (e) {
          hoaError = (e && e.message) ? e.message : String(e);
        }
      } else {
        hoaError = 'helper_unavailable';
      }
    }

    // Strip piston/tilt/defocus the way the bench does.
    var focusFit = buildResidualFromTotalOPDWithFocusMode(corrected, grid, cfg, null);
    var residual = focusFit.residual;

    // Compute optical support + PSF at the trial defocus.
    // We use a small fresh workspace + opticsSupport ; in v1 we don't
    // attempt to reuse the simulation's shared workspace because the
    // pupil size varies per trial.
    var ws   = createFFTWorkspace(cfg.gridN, cfg.padFactor);
    var apod = (typeof buildSCEApod === 'function'
                && typeof collectSCEConfigFromUI === 'function')
              ? buildSCEApod(grid, collectSCEConfigFromUI())
              : null;
    var support = prepareOpticsSupport(grid, cfg, apod, ws);
    var bufs = {
      r2: precomputeR2(grid.X, grid.Y, N),
      W:  new Float64Array(N),
      psfPoly:  new Float64Array(support.m * support.m),
      tmpResamp: new Float64Array(support.m * support.m)
    };

    var metrics = computeOpticalMetricsAtVergence(residual, grid, cfg,
                                                  params.defocusD,
                                                  support, ws, apod, bufs);

    var bundle = {
      // GPT6-P1.1 (round-8 GPT-5.5 audit, 2026-05-08) — preserve PSF
      // diagnostics across the calibration trial generator's bundle
      // copy. The previous metrics.psf.slice() dropped _nanRatio so
      // every calibration trial was scored without the
      // BLOCKED_PSF_PARTIAL_COVERAGE guard, even when the cornea was
      // partially corrupted.
      psf:     (typeof copyPsfWithDiagnostics === 'function')
                 ? copyPsfWithDiagnostics(metrics.psf)
                 : metrics.psf.slice(),         // own copy — survives cache lifetime
      m:       support.m,
      dxRetMm: metrics.dxRetMm,
      mtfa:    metrics.mtfa,
      strehl:  metrics.strehl,
      key:     key,
      // Audit P0.15 — correction status (requested vs actually applied)
      toricRequested: toricRequested,
      toricApplied:   toricApplied,
      toricError:     toricError,
      hoaRequested:   hoaRequested,
      hoaApplied:     hoaApplied,
      hoaError:       hoaError
    };
    if (cache) cache.psfByKey[key] = bundle;
    return bundle;
  }

  // ─────────────────────────────────────────────────────────────────
  //  Optotype rendering + convolution + hashing
  // ─────────────────────────────────────────────────────────────────
  function _stimChoicesFor(stimulusKind) {
    switch (stimulusKind) {
      case 'sloan':     return { nChoices: 10, set: ['C','D','H','K','N','O','R','S','V','Z'] };
      case 'letters':   return { nChoices: 5,  set: ['E','H','O','N','C'] };
      case 'etdrs':     return { nChoices: 10, set: ['C','D','H','K','N','O','R','S','V','Z'] };
      case 'tumblingE': return { nChoices: 4,  set: ['up','right','down','left'] };
      // Audit P3.2 — explicit Landolt variants. landoltC stays as legacy
      // alias for landoltC_4afc_custom to keep older sessions readable.
      case 'landoltC':              // legacy alias
      case 'landoltC_4afc_custom':
        return { nChoices: 4, set: ['up','right','down','left'] };
      case 'landoltC_8afc_iso':
        return {
          nChoices: 8,
          set: ['up','up-right','right','down-right','down','down-left','left','up-left']
        };
      default:
        // Audit P1 (2026-05-02 evening) — REMOVED silent fallback to
        // EHONC/5-AFC for unknown stimulusKind. Previously an unknown
        // kind would be silently scored as if it were an EHONC row,
        // producing meaningless data labelled as letters. Now we
        // throw so the caller cannot accidentally feed an untyped
        // stimulus into the official pipeline.
        throw new Error('_stimChoicesFor: unknown stimulusKind="' + stimulusKind
          + '". Valid kinds : sloan, letters, etdrs, tumblingE, '
          + 'landoltC, landoltC_4afc_custom, landoltC_8afc_iso.');
    }
  }

  /**
   * Resolve the optotype "target" to draw + the candidate set, given the
   * stimulus kind and a seeded RNG. For multi-letter stims (etdrs) the
   * row is picked from the seed.
   */
  function _resolveTarget(stimulusKind, rng) {
    var c = _stimChoicesFor(stimulusKind);
    if (stimulusKind === 'etdrs') {
      // Audit 2026-05-03 — single-letter etdrs path.
      // Previously the etdrs case rendered a full 5-letter row (903x183 px)
      // and convolved it with the PSF before cropping one letter for display.
      // That captured lateral crowding (the slight light-spread from
      // neighboring letters) which is a real optical phenomenon on a
      // multi-letter chart, BUT the AIOLSci UI only shows ONE letter per
      // trial. The patient never sees the neighbors, so the crowding
      // physics is not perceptually present. Convolving the full row was
      // both physically inconsistent with the display AND ~7-10x slower
      // than convolving a single letter.
      //
      // The new etdrs path picks ONE letter from the Sloan 10-AFC alphabet
      // and renders it as a single-letter "row" (length-1 array passed to
      // renderETDRSRow). The optotype geometry, font, and renderer chain
      // are unchanged — only the row width drops from 5 to 1 letter. This
      // keeps the etdrs label and 10-AFC answer panel intact while making
      // the compute equivalent to sloan single-letter trials in perf.
      //
      // If multi-letter chart-reading simulation is ever needed (whole
      // ETDRS line presented, examiner reads across), reintroduce a
      // separate stimulusKind 'etdrs_row' rather than reverting this.
      var letter = c.set[Math.floor(rng() * c.set.length)];
      return { target: letter,
               targetMeta: { letter: letter, letters: [letter] },
               candidateSet: c.set, nChoices: c.nChoices,
               nDisplayed: 1 };
    }
    if (stimulusKind === 'tumblingE'
        || stimulusKind === 'landoltC'
        || stimulusKind === 'landoltC_4afc_custom'
        || stimulusKind === 'landoltC_8afc_iso') {
      var orient = c.set[Math.floor(rng() * c.set.length)];
      return { target: orient,
               targetMeta: { orientation: orient },
               candidateSet: c.set, nChoices: c.nChoices,
               nDisplayed: 1 };
    }
    if (stimulusKind === 'letters') {
      // EHONC is a fixed-row 5-AFC ; the target letter is one of the row.
      return { target: 'EHONC',
               targetMeta: { fixedRow: 'EHONC' },
               candidateSet: c.set, nChoices: c.nChoices,
               nDisplayed: 5 };
    }
    // Default = single Sloan letter
    var lett = c.set[Math.floor(rng() * c.set.length)];
    return { target: lett,
             targetMeta: { letter: lett },
             candidateSet: c.set, nChoices: c.nChoices,
             nDisplayed: 1 };
  }

  /**
   * Generate one calibration trial : convolved image + metadata + hashes.
   *
   * @param {Object} params from sampleTrialParams (with _corneaRef/_iolRef)
   * @param {{cfg?: Object}} [opts]
   * @returns {Object|null}
   */
  function generateTrial(params, opts) {
    opts = opts || {};
    if (!params) return null;
    // Audit P3 (defensive) — validate required params explicitly so the
    // failure mode is a clear error message, not a cryptic
    // "Cannot read .toFixed of undefined" inside the PSF builder.
    var missing = [];
    if (!params.stimulusKind)                missing.push('stimulusKind');
    if (!Number.isFinite(params.pupilMm))    missing.push('pupilMm');
    if (!Number.isFinite(params.defocusD))   missing.push('defocusD');
    if (!Number.isFinite(params.logmar))     missing.push('logmar');
    if (params.seed == null)                 missing.push('seed');
    if (missing.length) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[stimulusGenerator] generateTrial : missing required params : '
                   + missing.join(', ') + ' — refusing to generate. '
                   + 'Use sampleTrialParams(library) to build a complete params bundle, '
                   + 'or pass the full set { corneaId, iolId, stimulusKind, pupilMm, '
                   + 'defocusD, logmar, seed, toricCorrection, hoaCorrection } yourself.');
      }
      return null;
    }
    var cfg = opts.cfg
            || (typeof collectRuntimeConfigFromUI === 'function'
                  ? collectRuntimeConfigFromUI()
                  : null);
    if (!cfg || !Number.isFinite(cfg.gridN)) return null;

    // PSF (cached by params key).
    var psfBundle;
    try {
      psfBundle = _buildOrLoadPSF(params, cfg);
    } catch (e) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[stimulusGenerator] PSF computation failed:', e);
      }
      return null;
    }

    // Optotype : seeded selection so the same params.seed always picks
    // the same target letter / orientation / row.
    var rng = _mulberry32(params.seed >>> 0);
    var tgt = _resolveTarget(params.stimulusKind, rng);

    // Render stimulus with the new vectorial pipeline (Round 7.2).
    var stimOpts = {};
    if (tgt.targetMeta.letter)      stimOpts.letter      = tgt.targetMeta.letter;
    if (tgt.targetMeta.orientation) stimOpts.orientation = tgt.targetMeta.orientation;
    if (tgt.targetMeta.rowIndex != null) stimOpts.rowIndex = tgt.targetMeta.rowIndex;
    // Audit 2026-05-03 — propagate explicit letters array so the etdrs
    // renderer can produce variable-length rows (1 to N letters). Used by
    // the new single-letter etdrs path (nDisplayed === 1).
    if (Array.isArray(tgt.targetMeta.letters) && tgt.targetMeta.letters.length) {
      stimOpts.letters = tgt.targetMeta.letters.slice();
    }
    var stim = renderPreviewStimulus(params.stimulusKind, psfBundle.dxRetMm,
                                     cfg.fEye, params.logmar, stimOpts);
    if (!stim) return null;

    // Audit N.1 — enrich the stim object with explicit protocol fields so
    // computeConvolvedImageQuality can chance-correct correctly without
    // any silent fallback. These are READ by roi.js / imageQuality.js.
    stim.stimulusKind = params.stimulusKind;
    stim.kind         = params.stimulusKind;          // legacy alias
    stim.candidateSet = tgt.candidateSet;
    stim.nChoices     = tgt.nChoices;
    stim.nDisplayed   = tgt.nDisplayed;
    stim.target       = tgt.target;
    // kLine = recognition threshold for line-based stimuli (ETDRS / EHONC).
    // Default : 60% of displayed letters (ceil) ; single-letter is always 1.
    stim.kLine        = (tgt.nDisplayed > 1)
                       ? Math.ceil(tgt.nDisplayed * 0.6)
                       : 1;

    // Audit P3.3 — tracking of rendering path + actual sizing.
    // The vectorial path rounds the unit size to integer pixels then
    // scales to a 5×5 unit grid, so the actual letter height in px can
    // differ from the requested logMAR target. We record both so the
    // auditor / analyst can quantify quantisation error.
    var requestedLetterArcmin = 5 * Math.pow(10, params.logmar);
    var requestedLetterMm     = cfg.fEye * Math.tan(requestedLetterArcmin / 60 * Math.PI / 180);
    var requestedLetterPx     = requestedLetterMm / psfBundle.dxRetMm;
    // Audit 2026-05-02 (post-audit external #4) — prefer stim.actualLetterPx
    // (set by the V2 AIOLSci-SloanLike renderer with exact post-rasterization
    // measurement) over the legacy stim.letterHpx, and only fall back to the
    // rough h - 2*padding estimate for the analytical/legacy path. Using the
    // rough estimate for a V2 stimulus introduces a sizeQuantizationErrorLogMAR
    // bias that is too coarse for publication-grade calibration.
    var actualLetterPx;
    if (stim && Number.isFinite(stim.actualLetterPx) && stim.actualLetterPx > 0) {
      actualLetterPx = stim.actualLetterPx;
    } else if (stim && Number.isFinite(stim.letterHpx) && stim.letterHpx > 0) {
      actualLetterPx = stim.letterHpx;
    } else if (stim && Number.isFinite(stim.h) && stim.h > 0) {
      actualLetterPx = Math.max(1, stim.h - 48);  // pilot-grade fallback ≈ h - 2*padding
    } else {
      actualLetterPx = NaN;
    }
    var effectiveLogMAR = (Number.isFinite(actualLetterPx) && actualLetterPx > 0)
        ? Math.log10( (Math.atan2(actualLetterPx * psfBundle.dxRetMm, cfg.fEye) * 180 / Math.PI * 60) / 5 )
        : NaN;
    // renderingPath : derived from the optotype object's 'origin' tag if
    // present (vectorial Sloan / ISO Landolt / Tumbling E set it on the
    // returned struct). Falls back to 'unknown' when the renderer didn't
    // advertise itself — in calibration mode that is treated as legacy.
    var renderingPath;
    if (stim && stim.renderingPath) {
      // Audit A4.3 — first priority : the renderer self-tagged. All
      // vectorial renderers now set stim.renderingPath explicitly.
      renderingPath = stim.renderingPath;
    } else if (stim && stim.landoltVariant) {
      renderingPath = stim.landoltVariant;             // landoltC_4afc_custom or landoltC_8afc_iso
    } else if (params.stimulusKind === 'sloan' && typeof renderSloanLetter === 'function') {
      renderingPath = 'sloan_vector_iso';
    } else if (params.stimulusKind === 'etdrs' && typeof renderSloanETDRSRow === 'function') {
      renderingPath = 'etdrs_sloan_vector';
    } else if (params.stimulusKind === 'letters' && typeof renderEHONCSloanish === 'function') {
      // Audit A4.3 — explicit branch for EHONC vectoriel.
      renderingPath = 'letters_ehonc_vector';
    } else if (params.stimulusKind === 'tumblingE') {
      renderingPath = 'tumblingE_iso';
    } else {
      renderingPath = 'legacy_font_fallback';
    }
    var letterSizeWarning = (typeof _letterSizeWarning === 'function')
                          ? _letterSizeWarning(actualLetterPx)
                          : null;

    // Convolve.
    var conv = convolvePreviewStimulus(stim, psfBundle.psf, psfBundle.m,
                                       undefined, params.stimulusKind);

    // iq (recognition + Q + technicalCap...) for the stored row.
    var qualityMode = (typeof isNightLikeStimulus === 'function'
                       && isNightLikeStimulus(params.stimulusKind))
                      ? 'night' : 'letters';
    var iq = computeConvolvedImageQuality(stim, conv, qualityMode);

    // Hashes — stim + convolved + psf.
    var stimHash = _hashFloat64Array(stim.data);
    var convHash = _hashFloat64Array(conv.data);
    var psfHash  = _hashFloat64Array(psfBundle.psf);

    return {
      params:       params,
      stim:         stim,
      conv:         conv,
      iq:           iq,
      psf:          psfBundle.psf,
      psfM:         psfBundle.m,
      dxRetMm:      psfBundle.dxRetMm,
      target:       tgt.target,
      candidateSet: tgt.candidateSet,
      nChoices:     tgt.nChoices,
      nDisplayed:   tgt.nDisplayed,
      stimHash:           stimHash,
      displayedImageHash: convHash,
      psfHash:            psfHash,
      mtfa:   psfBundle.mtfa,
      strehl: psfBundle.strehl,
      // Audit P0.15 — propagate the requested-vs-applied status of toric
      // and HOA corrections so the calibration row records the truth.
      toricRequested: psfBundle.toricRequested,
      toricApplied:   psfBundle.toricApplied,
      toricError:     psfBundle.toricError,
      hoaRequested:   psfBundle.hoaRequested,
      hoaApplied:     psfBundle.hoaApplied,
      hoaError:       psfBundle.hoaError,
      // Audit P3.3 — rendering audit fields (path + sizing accuracy).
      renderingPath:        renderingPath,
      requestedLogMAR:      params.logmar,
      effectiveLogMAR:      effectiveLogMAR,
      requestedLetterPx:    Number.isFinite(requestedLetterPx) ? Math.round(requestedLetterPx * 100) / 100 : NaN,
      actualLetterPx:       actualLetterPx,
      sizeQuantizationError: (Number.isFinite(actualLetterPx) && Number.isFinite(requestedLetterPx))
                              ? actualLetterPx - requestedLetterPx : NaN,
      letterSizeWarning:    letterSizeWarning,
      // Audit P3.4 + A5.4 + post-audit-external-2026-05-02 #4 — calibrationEligible combines :
      //   - renderingPath ≠ legacy_font_fallback (audit P3.4)
      //   - iq.calibrationEligible !== false      (audit A5.4)
      //   - iq.templateMatchesStimulusRenderer !== false  ← NEW HARD GATE
      //   - tgt.nChoices is finite ≥ 2            (audit A5.4)
      //   - tgt.candidateSet is non-empty array
      // The templateMatchesStimulusRenderer gate prevents a stimulus
      // rendered via V2 SloanLike font from being scored against
      // analytical-vector templates (which would mis-attribute typographic
      // mismatch to optical defect — see post-audit external #1).
      calibrationEligible:  (renderingPath !== 'legacy_font_fallback')
                          && (!iq || iq.calibrationEligible !== false)
                          && (!iq || iq.templateMatchesStimulusRenderer !== false)
                          && Number.isFinite(tgt.nChoices) && tgt.nChoices >= 2
                          && Array.isArray(tgt.candidateSet)
                          && tgt.candidateSet.length >= 2,
      iqCalibrationEligible:    (iq && iq.calibrationEligible) !== false,
      iqMetricWarning:          (iq && iq.metricWarning) || null,
      // Audit post-audit-external-2026-05-02 — surface the renderer/template
      // provenance fields onto the trial so calibrationTool.js can export
      // them at the row level (not just buried inside _iq) for auditor JSON.
      templateMatchesStimulusRenderer:
            (iq && (iq.templateMatchesStimulusRenderer === true
                 || iq.templateMatchesStimulusRenderer === false))
            ? iq.templateMatchesStimulusRenderer : null,
      templateRenderingPath:    (iq && iq.templateRenderingPath) || null,
      stimulusRenderingPath:    (iq && iq.stimulusRenderingPath) || renderingPath,
      rendererUsed:             (iq && iq.rendererUsed) || null,
      fontFamily:
            (stim && stim.fontFamily) ||
            (typeof window !== 'undefined' && window.SLOAN_REF_RENDERER
              ? window.SLOAN_REF_RENDERER.fontFamily : null),
      optotypeGeometryVersion:  (stim && stim.optotypeGeometryVersion) || null,
      // Audit P3.6 — surface the canonical-cornea flag onto the trial.
      benchmarkCanonicalRef:     params._canonicalRef     || null,
      benchmarkCanonicalVersion: params._canonicalVersion || null
    };
  }

  /**
   * Cache stats for diagnostics (rendered in the Calibration panel).
   */
  function getCacheStats() {
    var c = _ensureCache();
    if (!c) return null;
    return {
      hits: c.hits,
      misses: c.misses,
      size: Object.keys(c.psfByKey).length
    };
  }

  function clearCache() {
    var c = _ensureCache();
    if (!c) return;
    c.psfByKey = Object.create(null);
    c.hits = 0; c.misses = 0;
  }

  // ─────────────────────────────────────────────────────────────────
  //  Public exports
  // ─────────────────────────────────────────────────────────────────
  var g = (typeof window !== 'undefined') ? window : globalThis;
  g.calibrationStimulusGenerator = {
    buildLibrary:      buildLibrary,
    sampleTrialParams: sampleTrialParams,
    generateTrial:     generateTrial,
    getCacheStats:     getCacheStats,
    clearCache:        clearCache,
    DEFAULT_GRIDS:     DEFAULT_GRIDS,
    _hashFloat64Array: _hashFloat64Array,  // exposed for tests
    // Audit P3.5 — full SHA-256 hashes for benchmark / retest rows.
    computeFullHashes:  computeFullHashes,
    _sha256OfFloat64Array: _sha256OfFloat64Array
  };
})();
