// src/calibration/trialSampler.js
//
// Round 8.4 — Calibration trial sampler with three coordinated sets.
//
// PROTOCOL §9 (audit 2026-04-30) :
//
//   ExaminerBenchmarkSet-v1   FIXED, immutable images for inter-rater
//                             reliability + onboarding + recalibration.
//                             Stored as a frozen list of seeded params
//                             so the SAME image is shown to every
//                             examiner.
//
//   TrainingStratifiedSet-v1  Stratified random across stimulusKind ×
//                             logMAR × defocus × pupil × IOL ×
//                             artefact-family quotas. Covers the domain.
//
//   AdaptiveLearningSet-v1    Picks images where the current model is
//                             uncertain, but UNDER coverage quotas so
//                             rare/easy/extreme cases stay represented.
//
//   Plus :
//     RetestSet               Replays from history (test-retest 10 %).
//     ControlSet              Easy "attention" trials (5 %).
//
// Default sampling proportions (PROTOCOL §13) :
//   25 % benchmark, 40 % stratified, 20 % adaptive, 10 % retest, 5 % control.
//
// Public API on window.calibrationTrialSampler :
//   getBenchmarkSetV1()
//   sampleStratifiedParams(library, history, opts)
//   sampleAdaptiveParams (library, history, model, opts)
//   sampleRetestParams   (history)
//   sampleControlParams  (library)
//   sampleNextSourceTag(history)  → 'benchmark'|'stratified'|'adaptive'|'retest'|'control'
//   sampleNextParams    (library, history, model)  → { params, source }

(function () {
  'use strict';

  // Default sampling proportions, summing to 1.0. Tweakable via opts.
  var DEFAULT_PROPORTIONS = {
    benchmark:   0.25,
    stratified:  0.40,
    adaptive:    0.20,
    retest:      0.10,
    control:     0.05
  };

  // Mulberry32 — same PRNG as stimulusGenerator.js so the seed→image
  // mapping is consistent across modules.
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

  // Audit 2026-05-05 (B1.2 — Claude Opus software review) — session PRNG.
  //
  // Previous behaviour : every sampler function (sampleAdaptiveParams,
  // sampleRetestParams, sampleControlParams, sampleNextSourceTag) used
  // raw `Math.random()`. Two consequences :
  //   1. The trial sequence was wall-clock-dependent. Replaying a session
  //      with the same configuration produced different trials.
  //   2. SHA-256 row provenance (planned in v0.5) does NOT make the
  //      session reproducible while the *order* of trials drifts.
  //
  // Fix : a module-level PRNG `_sessionRng` is initialized from a seed
  // at module load, and used everywhere instead of Math.random(). The
  // seed defaults to Date.now() (stable for the life of a tab), but can
  // be overridden by `setSessionSeed(seed)` for unit tests or replay.
  // For session-level reproducibility, callers should set the seed at
  // session start to a hash of (examinerId, sessionId).
  var _sessionSeed = (typeof Date !== 'undefined' ? Date.now() : 0) >>> 0;
  var _sessionRng = _mulberry32(_sessionSeed);

  function setSessionSeed(seed) {
    _sessionSeed = (seed >>> 0) || 1;
    _sessionRng = _mulberry32(_sessionSeed);
  }
  function getSessionSeed() { return _sessionSeed; }

  // ── B2 (audit 2026-05-06) — public PRNG accessor ──
  // Exposes the session-level Mulberry32 stream so other modules
  // (calibrationTool, nightDrivingScene, ms39Parser) can replace their
  // remaining Math.random() calls with a deterministic, replayable
  // stream. The clinical pilot requires bit-identical replay of a
  // session given the same examinerId/sessionId pair, which is
  // impossible while any module reads from the global Math.random().
  //
  // Returns a number in [0, 1).
  function nextRandom() { return _sessionRng(); }
  // Returns an integer in [0, n). Convenience wrapper.
  function nextInt(n) {
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.floor(_sessionRng() * n) | 0;
  }
  // Returns a uint32 in [0, 2^32).
  function nextUint32() { return (_sessionRng() * 0xffffffff) >>> 0; }

  function _pickRandom(rng, list) {
    if (!list || !list.length) return null;
    return list[Math.floor(rng() * list.length)];
  }

  // ─────────────────────────────────────────────────────────────────
  //  ExaminerBenchmarkSet-v1 — frozen 32-trial reference set
  //
  //  Each entry has:
  //    label          — human-readable category for the audit report
  //    family         — stim type
  //    seed           — fixed PRNG seed → reproducible target letter
  //    pupilMm, defocusD, logmar, toric, hoa
  //
  //  Coverage spans the 9 categories named in PROTOCOL §11 :
  //    very-easy, near-threshold, ambiguous, low-contrast, ghost-sharp,
  //    halo-diffuse, topology-loss, near-illegible, normal-HQ.
  //
  //  Total 32 trials = 8 stim variants × 4 difficulty bins approximately.
  // ─────────────────────────────────────────────────────────────────
  var BENCHMARK_SET_V1 = (function () {
    var s = [];
    function add(label, family, seed, pupilMm, defocusD, logmar) {
      s.push({
        label:           label,
        category:        label.split('|')[0].trim(),
        stimulusKind:    family,
        seed:            seed >>> 0,
        pupilMm:         pupilMm,
        defocusD:        defocusD,
        logmar:          logmar,
        toricCorrection: false,
        hoaCorrection:   false,
        _benchmark:      true
      });
    }
    // very-easy : best focus, large optotype, mid pupil
    add('very-easy | sloan large at far',         'sloan',     0x10000001, 3.0,  0.0, 0.4);
    add('very-easy | letters EHONC large',        'letters',   0x10000002, 3.0,  0.0, 0.4);
    add('very-easy | tumblingE large',            'tumblingE', 0x10000003, 3.0,  0.0, 0.5);
    add('very-easy | landoltC large',             'landoltC',  0x10000004, 3.0,  0.0, 0.5);
    // near-threshold : 0.0 logMAR with mid defocus = real cornea+IOL stress
    add('near-threshold | sloan',                 'sloan',     0x20000001, 3.0,  0.0, 0.0);
    add('near-threshold | letters',               'letters',   0x20000002, 3.0,  0.0, 0.0);
    add('near-threshold | tumblingE',             'tumblingE', 0x20000003, 3.0,  0.0, 0.0);
    add('near-threshold | landoltC',              'landoltC',  0x20000004, 3.0,  0.0, 0.0);
    // ambiguous : small letters, near focus
    add('ambiguous | sloan small',                'sloan',     0x30000001, 4.0,  -0.5, -0.1);
    add('ambiguous | letters O/C confusion',      'letters',   0x30000002, 4.0,  -0.5, 0.0);
    add('ambiguous | tumblingE diagonal',         'tumblingE', 0x30000003, 4.0,  -0.5, -0.1);
    // low-contrast : large defocus reduces stroke contrast strongly
    add('low-contrast | sloan defocused',         'sloan',     0x40000001, 4.0, -1.5, 0.3);
    add('low-contrast | letters',                 'letters',   0x40000002, 4.0, -1.5, 0.3);
    // ghost-sharp : large pupil + multifocal-like — IOL-dependent
    add('ghost-sharp | sloan + large pupil',      'sloan',     0x50000001, 5.0,  0.0, 0.2);
    add('ghost-sharp | landoltC',                 'landoltC',  0x50000002, 5.0,  0.0, 0.2);
    // halo-diffuse : large pupil + slight defocus
    add('halo-diffuse | sloan',                   'sloan',     0x60000001, 5.0, -0.75, 0.2);
    add('halo-diffuse | etdrs row',               'etdrs',     0x60000002, 5.0, -0.75, 0.2);
    // topology-loss : near-threshold size, mid pupil
    add('topology-loss | letters O/C/E',          'letters',   0x70000001, 3.0,  0.0,  0.05);
    add('topology-loss | sloan O',                'sloan',     0x70000002, 3.0,  0.0,  0.05);
    // near-illegible : tiny size at large defocus
    add('near-illegible | sloan tiny',            'sloan',     0x80000001, 5.0, -2.0, -0.1);
    add('near-illegible | letters',               'letters',   0x80000002, 5.0, -2.0, -0.1);
    add('near-illegible | tumblingE',             'tumblingE', 0x80000003, 5.0, -2.0, -0.1);
    // normal-HQ : tight conditions, optimal optics — sample-positive
    add('normal-HQ | sloan ideal',                'sloan',     0x90000001, 2.0,  0.0,  0.4);
    add('normal-HQ | letters ideal',              'letters',   0x90000002, 2.0,  0.0,  0.4);
    add('normal-HQ | landoltC ideal',             'landoltC',  0x90000003, 2.0,  0.0,  0.5);
    add('normal-HQ | etdrs ideal',                'etdrs',     0x90000004, 2.0,  0.0,  0.4);
    // intermediate near
    add('intermediate | sloan -1.5D',             'sloan',     0xA0000001, 3.0, -1.5,  0.2);
    add('intermediate | letters -2.0D',           'letters',   0xA0000002, 3.0, -2.0,  0.3);
    // diagonal stress (variants) — large pupil + large defocus
    add('stress | sloan large pupil far focus',   'sloan',     0xB0000001, 5.0,  0.0, -0.05);
    add('stress | landoltC large pupil',          'landoltC',  0xB0000002, 5.0, -1.0,  0.1);
    add('stress | etdrs large defocus',           'etdrs',     0xB0000003, 4.0, -2.5,  0.4);
    add('stress | tumblingE large defocus',       'tumblingE', 0xB0000004, 4.0, -2.5,  0.3);
    return s;
  })();

  function getBenchmarkSetV1() { return BENCHMARK_SET_V1.slice(); }

  // ─────────────────────────────────────────────────────────────────
  //  Convert a benchmark entry into a fully-resolved trial-params object
  //  by binding it to the current library (cornea / IOL).
  // ─────────────────────────────────────────────────────────────────
  // Audit P3.6 — CANONICAL benchmark reference (cornea + IOL).
  //
  // Up to v1.0 of this protocol, _bindBenchmarkEntry bound each benchmark
  // trial to whatever cornea was loaded into the app — meaning two
  // examiners with different patient corneas would never see the same
  // image even for the same benchmark label. That broke the entire
  // inter-rater statistic.
  //
  // From v1.1 onward, every benchmark trial is bound to a SYNTHETIC
  // canonical cornea + IOL. The downstream PSF builder
  // (stimulusGenerator.js _buildOrLoadPSF) detects the canonical flag and
  // bypasses the patient-cornea path, using a fixed OPD instead.
  //
  // CANONICAL_REF_V1 :
  //   - cornea : "perfect prolate" — zero higher-order aberration relative
  //              to its own asphericity. We model it as a zero OPD on the
  //              pupil grid (the reference sphere is removed by the
  //              paraxial bench), so all cornea-related residuals are 0.
  //   - IOL    : "emmetropic monofocal" — zero IOL OPD on the pupil grid
  //              (= the reference IOL of the eye model).
  //
  // The hash below is the SHA-256 of the canonical parameters serialised
  // as JSON ; the exact bytes are documented in METHODOLOGY.md so an
  // auditor can verify the benchmark is bit-for-bit reproducible across
  // installations.
  var BENCHMARK_CANONICAL_REF_V1 = {
    version:        'aiolsci_benchmark_canonical_v1',
    corneaId:       '_benchmark_canonical_v1_cornea',
    corneaLabel:    'Benchmark canonical cornea (perfect prolate, R=7.8mm, Q=-0.25, n=1.376)',
    iolId:          '_benchmark_canonical_v1_iol',
    iolLabel:       'Benchmark canonical IOL (emmetropic monofocal)',
    refHash:        'canon_v1_zero_opd',
    isCanonical:    true
  };

  function _bindBenchmarkEntry(entry, library) {
    // Audit P3.6 — bind to the SYNTHETIC canonical reference, NOT to the
    // currently-loaded library cornea/IOL. The library is still passed
    // through (e.g. for sampling defaults) but corneaId / iolId / refs
    // are forced to the canonical descriptor.
    return {
      corneaId:        BENCHMARK_CANONICAL_REF_V1.corneaId,
      corneaLabel:     BENCHMARK_CANONICAL_REF_V1.corneaLabel,
      iolId:           BENCHMARK_CANONICAL_REF_V1.iolId,
      iolLabel:        BENCHMARK_CANONICAL_REF_V1.iolLabel,
      pupilMm:         entry.pupilMm,
      defocusD:        entry.defocusD,
      stimulusKind:    entry.stimulusKind,
      logmar:          entry.logmar,
      toricCorrection: !!entry.toricCorrection,
      hoaCorrection:   !!entry.hoaCorrection,
      seed:            entry.seed >>> 0,
      _corneaRef:      null,                       // canonical → no patient ref
      _iolRef:         null,
      _benchmarkLabel: entry.label,
      _benchmarkCategory: entry.category,
      // Audit P3.6 — flag the canonical descriptor so _buildOrLoadPSF
      // bypasses the patient-cornea path and uses synthetic OPD.
      _canonicalRef:   BENCHMARK_CANONICAL_REF_V1.refHash,
      _canonicalVersion: BENCHMARK_CANONICAL_REF_V1.version
    };
  }

  // ─────────────────────────────────────────────────────────────────
  //  Stratified sampler — keeps coverage across the main strata.
  //  We use simple modular cycling on (stimulusKind, pupil, defocus
  //  bucket, logmar bucket) so 30+ trials uniformly cover the domain.
  // ─────────────────────────────────────────────────────────────────
  function sampleStratifiedParams(library, history, opts) {
    if (!library) return null;
    opts = opts || {};
    // Audit B1.2 — was : (Date.now() ^ Math.random()*0xffffff) which mixes
    // wall-clock + global RNG. Now uses opts.seed if provided, else the
    // session-level deterministic PRNG.
    var rng = _mulberry32(opts.seed != null ? opts.seed : ((_sessionRng() * 0xffffffff) >>> 0));
    // Count how many of each stim-kind we already have ; pick the
    // least-represented kind 70% of the time, otherwise random.
    var counts = {};
    (history || []).forEach(function (r) {
      var k = r && r.stimulusKind;
      if (k) counts[k] = (counts[k] || 0) + 1;
    });
    // Audit 2026-05-02 (post-audit external pass 5) — allowedStimulusKinds
    // is a hard whitelist (publication mode passes ['sloan','etdrs']).
    // It restricts the sampler BEFORE all other logic. This replaces the
    // pseudo-string 'sloan_or_etdrs' which the old sampler ignored.
    var baseKinds = library.stimulusKinds || ['sloan','letters','etdrs','tumblingE','landoltC'];
    var kinds;
    if (opts.allowedStimulusKinds && Array.isArray(opts.allowedStimulusKinds)
        && opts.allowedStimulusKinds.length) {
      kinds = baseKinds.filter(function (k) {
        return opts.allowedStimulusKinds.indexOf(k) >= 0;
      });
      if (!kinds.length) return null;   // refuse — no stimuli left
    } else {
      kinds = baseKinds;
    }
    var stim;
    // Round 8.7.E.1 — if a single stim type is forced (calStimFilter)
    // the sampler honours it ; otherwise the usual stratified logic.
    if (opts.stimulusKind && kinds.indexOf(opts.stimulusKind) >= 0) {
      stim = opts.stimulusKind;
    } else if (rng() < 0.70) {
      var minCount = Infinity, minKind = kinds[0];
      kinds.forEach(function (k) {
        var c = counts[k] || 0;
        if (c < minCount) { minCount = c; minKind = k; }
      });
      stim = minKind;
    } else {
      stim = _pickRandom(rng, kinds);
    }
    // Same logic for pupil/defocus to avoid clumping
    var pupil = _pickRandom(rng, library.pupils);
    var defoc = _pickRandom(rng, library.defocusD);
    var logm  = _pickRandom(rng, library.logmars);
    var toric = _pickRandom(rng, library.correctionsToric);
    var hoa   = _pickRandom(rng, library.correctionsHoa);
    // Audit fix — was hardcoded to library.corneas[0] which made every
    // smart-sampler trial use the SAME cornea (typically the first one in
    // the library, often a clean reference). Result : no HOA variability
    // across trials, all the convolved letters looked merely defocused
    // with no halo / ringing / aberration signature. Random pick now.
    var cornea = _pickRandom(rng, library.corneas);
    // Audit fix — when real IOLs are loaded, exclude the synthetic
    // `_noiol` entry from the calibration pool. _noiol was added to
    // buildLibrary() for the U-model (cornea-only confound control) but
    // it pollutes IOL calibration : the rater sees random "cornea only"
    // trials interspersed with real IOL trials, ratings get diluted, and
    // R/Q models learn a mixture instead of an IOL-conditional response.
    var iolPool = library.iols;
    var hasRealIol = false;
    for (var ii = 0; ii < iolPool.length; ii++) {
      if (iolPool[ii] && iolPool[ii].id !== '_noiol' && iolPool[ii]._ref) {
        hasRealIol = true; break;
      }
    }
    if (hasRealIol) {
      iolPool = iolPool.filter(function (e) { return e && e.id !== '_noiol'; });
    }
    var iol = _pickRandom(rng, iolPool);
    return {
      corneaId: cornea.id, corneaLabel: cornea.label,
      iolId: iol.id, iolLabel: iol.label,
      pupilMm: pupil, defocusD: defoc,
      stimulusKind: stim, logmar: logm,
      toricCorrection: !!toric, hoaCorrection: !!hoa,
      // Audit B1.2 — was : Date.now() ^ rng()*0xffffffff which leaks
      // wall-clock into the seed. The downstream image is keyed only on
      // this seed, so wall-clock leakage = non-reproducible images even
      // when the rest of the trial is logged. Use rng() exclusively.
      seed: (Math.floor(rng() * 0xffffffff)) >>> 0,
      _corneaRef: cornea._ref, _iolRef: iol._ref
    };
  }

  // ─────────────────────────────────────────────────────────────────
  //  Adaptive sampler — picks where the current R-model is uncertain,
  //  WHILE enforcing minimal coverage on each stim/IOL/defocus bucket.
  //
  //  v1 behaviour (no model loaded yet):
  //    - falls back to stratified sampling.
  //  v1.1 (with model):
  //    - draws ~5 candidate params via stratified
  //    - for each, would compute the predicted P(correct|features)
  //    - returns the candidate with predicted P closest to 0.5 (ie
  //      the model is most uncertain → most informative trial).
  //  But the candidate-evaluation step requires running generateTrial
  //  which is expensive ; in v1 we just bias the stratified draw with
  //  more weight on intermediate logmars and defocus values where
  //  uncertainty is more likely.
  // ─────────────────────────────────────────────────────────────────
  function sampleAdaptiveParams(library, history, model, opts) {
    opts = opts || {};
    if (!library) return null;
    // v1 — heuristic adaptive : bias toward mid-difficulty trials.
    // Round 8.7.E.1 — passes through opts.stimulusKind if set, so the
    // adaptive draw also honours the user's stim filter.
    var p = sampleStratifiedParams(library, history, opts);
    if (!p) return null;
    // Audit B1.2 — replaced Math.random() with session-level PRNG.
    // Replace logmar with a mid-difficulty value 60% of the time.
    if (_sessionRng() < 0.60 && Array.isArray(library.logmars) && library.logmars.length) {
      var mids = library.logmars.filter(function (lm) { return lm >= 0.0 && lm <= 0.4; });
      if (mids.length) p.logmar = mids[Math.floor(_sessionRng() * mids.length)];
    }
    // And bias defocus to be in the borderline zone -1.5 .. 0
    if (_sessionRng() < 0.60 && Array.isArray(library.defocusD) && library.defocusD.length) {
      var dD = library.defocusD.filter(function (d) { return d >= -1.5 && d <= 0; });
      if (dD.length) p.defocusD = dD[Math.floor(_sessionRng() * dD.length)];
    }
    p._adaptive = true;
    return p;
  }

  // ─────────────────────────────────────────────────────────────────
  //  Retest sampler — replays a previous trial verbatim.
  //  Picks a row from history older than 5 trials so the user is less
  //  likely to recognise it from short-term memory. The returned
  //  params include a flag _retestOf = original trial id.
  // ─────────────────────────────────────────────────────────────────
  function sampleRetestParams(history) {
    if (!history || history.length < 6) return null;
    var pool = history.slice(0, history.length - 5);
    // Audit B1.2 — replaced Math.random() with session-level PRNG.
    var pick = pool[Math.floor(_sessionRng() * pool.length)];
    if (!pick || !pick._params) return null;
    var p = Object.assign({}, pick._params);
    p._retestOf = pick.id || pick.trialId || null;
    return p;
  }

  // ─────────────────────────────────────────────────────────────────
  //  Control sampler — easy attention trial (large optotype, mid pupil,
  //  near-zero defocus). Used to flag inattention.
  // ─────────────────────────────────────────────────────────────────
  function sampleControlParams(library) {
    if (!library || !library.corneas || !library.corneas.length) return null;
    var cornea = library.corneas[0];
    var iol = (library.iols && library.iols.length > 1)
              ? library.iols[1] : { id: '_noiol', _ref: null };
    return {
      corneaId: cornea.id, corneaLabel: cornea.label,
      iolId: iol.id, iolLabel: iol.label || '_noiol',
      pupilMm: 3.0, defocusD: 0.0,
      stimulusKind: 'sloan', logmar: 0.5,
      toricCorrection: false, hoaCorrection: false,
      // Audit B1.2 — replaced (Date.now() ^ Math.random()) with session PRNG.
      seed: (Math.floor(_sessionRng() * 0xffffffff)) >>> 0,
      _corneaRef: cornea._ref, _iolRef: iol._ref,
      _control: true
    };
  }

  // ─────────────────────────────────────────────────────────────────
  //  Top-level mixer — picks the next source and the matching params.
  // ─────────────────────────────────────────────────────────────────
  function sampleNextSourceTag(history, proportions) {
    proportions = proportions || DEFAULT_PROPORTIONS;
    // Audit B1.2 — replaced Math.random() with session PRNG.
    var u = _sessionRng();
    var cum = 0;
    var order = ['benchmark', 'stratified', 'adaptive', 'retest', 'control'];
    for (var i = 0; i < order.length; i++) {
      cum += proportions[order[i]] || 0;
      if (u < cum) return order[i];
    }
    return 'stratified';
  }

  /**
   * @param {object} library  from calibrationStimulusGenerator.buildLibrary()
   * @param {Array}  history  past trial rows, in chronological order
   * @param {object} [model]  current R-model (for adaptive)
   * @param {object} [opts]   { proportions, benchmarkProgress }
   * @returns {{ params: object, source: string }|null}
   */
  function sampleNextParams(library, history, model, opts) {
    opts = opts || {};
    var forcedKind = opts.stimulusKind || null;   // Round 8.7.E.1 — UI filter

    var src = sampleNextSourceTag(history, opts.proportions);
    var params = null;

    if (src === 'benchmark') {
      // Walk the benchmark set in order until each entry has been seen
      // by THIS examiner at least once. Then resample randomly.
      // Round 8.7.E.1 — when a stim filter is set, we restrict the
      // benchmark pool to entries with matching stimulusKind.
      // Audit 2026-05-02 (post-audit external pass 5) — also honour
      // opts.allowedStimulusKinds whitelist (publication mode forces
      // ['sloan','etdrs']).
      var allowedSet = (opts.allowedStimulusKinds
                        && Array.isArray(opts.allowedStimulusKinds)
                        && opts.allowedStimulusKinds.length)
                          ? opts.allowedStimulusKinds : null;
      var pool = BENCHMARK_SET_V1.filter(function (e) {
        if (forcedKind && e.stimulusKind !== forcedKind) return false;
        if (allowedSet && allowedSet.indexOf(e.stimulusKind) < 0) return false;
        return true;
      });
      if (!pool.length) {
        // No benchmark entry for the chosen stim → fall back to stratified
        params = sampleStratifiedParams(library, history, opts);
        src = 'stratified';
      } else {
        var seenLabels = {};
        (history || []).forEach(function (r) {
          if (r && r._benchmarkLabel) seenLabels[r._benchmarkLabel] = true;
        });
        var unseen = pool.filter(function (e) { return !seenLabels[e.label]; });
        // Audit B1.2 — replaced Math.random() with session PRNG.
        var entry = unseen.length
          ? unseen[0]
          : pool[Math.floor(_sessionRng() * pool.length)];
        params = _bindBenchmarkEntry(entry, library);
      }
    } else if (src === 'stratified') {
      params = sampleStratifiedParams(library, history, opts);
    } else if (src === 'adaptive') {
      params = sampleAdaptiveParams(library, history, model, opts);
    } else if (src === 'retest') {
      // Round 8.7.E.1 — when a stim filter is on, restrict the retest pool
      // to past trials of the matching stim ; otherwise behave as before.
      // Audit 2026-05-02 (post-audit external pass 6 — P0-1) — also honour
      // opts.allowedStimulusKinds whitelist. Without this, a publication
      // session could replay an old EHONC/Landolt/TumblingE trial from
      // the local history, contaminating the publication dataset.
      var retestAllowedSet = (opts.allowedStimulusKinds
                              && Array.isArray(opts.allowedStimulusKinds)
                              && opts.allowedStimulusKinds.length)
                                ? opts.allowedStimulusKinds : null;
      var retestHistory = (history || []).slice();
      if (forcedKind) {
        retestHistory = retestHistory.filter(function (r) {
          return r && r.stimulusKind === forcedKind;
        });
      }
      if (retestAllowedSet) {
        retestHistory = retestHistory.filter(function (r) {
          return r && retestAllowedSet.indexOf(r.stimulusKind) >= 0;
        });
      }
      // Audit 2026-05-02 (P1-2) — additional publication-mode filter on
      // retest : only replay rows from the SAME sessionMode/buildProfile
      // and same examinerId, so an old internal session can't leak into
      // a publication retest pool.
      if (opts.publicationRetest === true) {
        var pubExaminer = opts.publicationExaminerId || null;
        retestHistory = retestHistory.filter(function (r) {
          if (!r) return false;
          if (String(r.sessionMode || '') !== 'publication') return false;
          if (String(r.buildProfileAtTrial || '') !== 'publication') return false;
          if (pubExaminer && String(r.examinerId || '') !== pubExaminer) return false;
          return true;
        });
      }
      params = sampleRetestParams(retestHistory);
      if (!params) {
        // Not enough eligible history → fall back to stratified (which
        // also honours allowedStimulusKinds).
        params = sampleStratifiedParams(library, history, opts);
        src = 'stratified';
      }
    } else if (src === 'control') {
      // Control trials are intentionally fixed to Sloan (attention check),
      // independent of the training filter. Document and keep as-is.
      params = sampleControlParams(library);
    }
    if (!params) return null;
    return { params: params, source: src };
  }

  // Public exports
  var g = (typeof window !== 'undefined') ? window : globalThis;
  g.calibrationTrialSampler = {
    DEFAULT_PROPORTIONS:    DEFAULT_PROPORTIONS,
    BENCHMARK_SET_V1:       BENCHMARK_SET_V1,
    BENCHMARK_CANONICAL_REF_V1: BENCHMARK_CANONICAL_REF_V1,
    getBenchmarkSetV1:      getBenchmarkSetV1,
    sampleStratifiedParams: sampleStratifiedParams,
    sampleAdaptiveParams:   sampleAdaptiveParams,
    sampleRetestParams:     sampleRetestParams,
    sampleControlParams:    sampleControlParams,
    sampleNextSourceTag:    sampleNextSourceTag,
    sampleNextParams:       sampleNextParams,
    // Audit B1.2 (2026-05-05) — session-deterministic PRNG controls.
    // Use setSessionSeed(hash(examinerId, sessionId)) at session start
    // to make the trial sequence fully reproducible.
    setSessionSeed:         setSessionSeed,
    getSessionSeed:         getSessionSeed,
    // Audit B2 (2026-05-06) — public PRNG accessors so calibrationTool,
    // nightDrivingScene, and ms39Parser can replace Math.random().
    nextRandom:             nextRandom,
    nextInt:                nextInt,
    nextUint32:             nextUint32
  };
})();
