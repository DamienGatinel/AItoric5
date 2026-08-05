// src/ui/calibrationTool.js
//
// P3 audit — Human calibration tool for the readability score.
//
// Presents random letter sub-images extracted from the optotype matrix
// cells in a 5-AFC (forced-choice E/H/O/N/C) task. Records the response
// alongside all the algorithmic features (template margin, phaseBad,
// ghost, contrast reserve, topology) so the score can later be calibrated
// to actual human recognition performance via logistic regression.
//
// Storage : localStorage key 'aiolsci_calibration_responses_v1'
// Each response row contains :
//   { id, ts, vraie_lettre, response, correct, rt_ms,
//     pTrue, margin, contrastReserve, phaseBad, ghostSharp,
//     ghostBroad, topologyError, vergence, pupil, implantId,
//     logmar, fcrit, scoreFinal, scoreLegacy, recognitionScore }
//
// Exports :
//   window.calibrationTool.openTab()       — show the tab
//   window.calibrationTool.exportCSV()     — download all responses
//   window.calibrationTool.clearAll()      — reset (with confirmation)

(function () {
  "use strict";

  var LETTERS = ["E", "H", "O", "N", "C"];
  var STORAGE_KEY = "aiolsci_calibration_responses_v1";
  var SESSION_KEY = "aiolsci_calibration_session_v1";

  // ── B2 (audit 2026-05-06) — session-deterministic randomness ──
  // Every Math.random() call inside calibrationTool used to read from the
  // global non-seeded PRNG, defeating the session-replay contract that
  // trialSampler.js installed. Routing decisions, shuffle steps, ETDRS
  // n-per-cell choices and ID generation all need to be reproducible
  // given the same examinerId/sessionId pair, otherwise we cannot
  // re-run a clinical session bit-identically for audit purposes.
  //
  // _sessionRnd / _sessionRndInt prefer the trialSampler stream when it
  // has been loaded (and ideally seeded via setSessionSeed) ; fall back
  // to Math.random() during early bootstrap when the sampler module
  // hasn't initialised yet (pre-DOMContentLoaded paths).
  function _sessionRnd() {
    var ts = (typeof window !== 'undefined') ? window.calibrationTrialSampler : null;
    return (ts && typeof ts.nextRandom === 'function') ? ts.nextRandom() : Math.random();
  }
  function _sessionRndInt(n) {
    var ts = (typeof window !== 'undefined') ? window.calibrationTrialSampler : null;
    if (ts && typeof ts.nextInt === 'function') return ts.nextInt(n);
    return Math.floor(Math.random() * n) | 0;
  }
  // Suffix used in ID generation — 6 base36 chars from the session stream.
  function _sessionRndSuffix(len) {
    var n = (typeof len === 'number' && len > 0) ? Math.min(len, 10) : 6;
    var s = '';
    for (var i = 0; i < n; i++) {
      // Each digit picks one of 36 base36 chars deterministically.
      s += '0123456789abcdefghijklmnopqrstuvwxyz'.charAt(_sessionRndInt(36));
    }
    return s;
  }

  // ── Audit-required schema versioning (round 1) ─────────────────────
  // Each calibration row stamps these tags so post-hoc analysis can
  // filter mixed-version data instead of training a single model on
  // heterogeneous schemas. Bump the relevant constant whenever a
  // breaking change is introduced.
  // Round 8.1 — schema bumped to v6. Reasons :
  //   • New 4-variable architecture R_AFC / U / C_Q / E (Round 8 spec)
  //   • Don't know now triggers a forcedChoice secondary question
  //     (instead of being treated as silent failure)
  //   • New fields per row : forcedChoice, abstained, confidenceRating,
  //     failureMode, causesRanked, confusionCandidates, technicalExclusion,
  //     displayedImageHash, randomSeed, trialSource, renderingVersion,
  //     protocolVersion
  //   • Round 7.2 vectorised optotypes → renderingVersion bump
  //   • Round 7.3 heuristic/calibrated separation → scoring version bump
  // Old rows (v3..v5) remain LOADABLE — _classifyTrial drops them from the
  // v6 fits because they lack forcedChoice/abstained, but they stay in
  // localStorage so the user can re-export them or downgrade if needed.
  var SCORING_VERSION         = 'R12_Q6_2026-04-30';
  var FEATURE_SCHEMA_VERSION  = 'feature_v6';
  var OBSERVER_VERSION        = 'observer_template_v12';
  var QUALITY_SCHEMA_VERSION  = 'quality_v6';
  var RENDERING_VERSION       = 'optotype_render_v2';   // post Round 7.2 vectorial Sloan
  var PROTOCOL_VERSION        = 'RQ-training-v1.0';     // first version of the new flow

  // Closed taxonomy of perceptual causes — must match PROTOCOL §6.
  // Single source of truth for the cause picker UI and the E-model.
  var CAUSE_TAXONOMY = [
    { id: 'contrast_low',              label: 'Contraste trop faible',
      definition: 'lettre trop pâle, pas dédoublée' },
    { id: 'blur_edge_loss',            label: 'Flou / perte de bords',
      definition: 'contours mous, barres effacées' },
    { id: 'ghost_sharp',               label: 'Ghosting net / dédoublement',
      definition: 'copie nette ou barre parasite' },
    { id: 'halo_veil',                 label: 'Halo / voile diffus',
      definition: 'halo large ou voile lumineux' },
    { id: 'phase_abnormal',            label: 'Phase anormale / opposition de contraste',
      definition: 'inversion locale ou contours trompeurs' },
    { id: 'shape_distortion',          label: 'Déformation / asymétrie',
      definition: 'étirement, cisaillement, astigmatisme' },
    { id: 'topology_ambiguity',        label: 'Ambiguïté topologique',
      definition: 'O/C, E/H, H/N, trou fermé/ouvert' },
    { id: 'background_or_ink_leakage', label: 'Fond non homogène / fuite d’encre',
      definition: 'fond / encre parasite' },
    { id: 'resolution_aliasing',       label: 'Résolution / pixellisation',
      definition: 'limitation échantillonnage (alerte technique)' },
    { id: 'no_defect',                 label: 'Aucun défaut perceptible',
      definition: 'image lue sans gêne ni artefact ; échantillon "OK" explicite (audit P1).' },
    { id: 'other',                     label: 'Autre',
      definition: 'champ texte court' }
  ];

  var FAILURE_MODES = [
    { id: 'no_failure',                label: 'Pas d’échec — réponse claire et confiante (échantillon OK explicite)' },
    { id: 'invisible',                 label: 'Image trop faible / presque invisible' },
    { id: 'visible_but_blurred',       label: 'Image visible mais trop floue' },
    { id: 'visible_but_ambiguous',     label: 'Image visible mais ambiguë entre plusieurs réponses' },
    { id: 'visible_but_doubled',       label: 'Image visible mais dédoublée ou parasitée' },
    { id: 'low_confidence',            label: 'Réponse possible mais confiance insuffisante' },
    { id: 'technical_or_attention',    label: 'Incident technique / attention / fatigue' }
  ];

  // ── Round 4.2.3 — sign constraints (projected gradient) ───────────
  // Each feature has a clinically expected sign. After every gradient
  // step (logistic R-fit) or after the closed-form solve (ridge Q-fit),
  // we clamp coefficients with the wrong sign to 0. This stops the
  // model from learning that a ghost improves recognition or that a
  // halo improves perceived quality, which would happen with small
  // datasets due to colinearity and per-stim sample limits.
  //   '+' = expected positive coef
  //   '-' = expected negative coef
  //   undefined = unconstrained
  var SIGN_CONSTRAINTS_R = {
    pTrue:              '+',
    margin:             '+',
    contrastReserve:    '+',
    contrastLogReserve: '+',
    phaseBad:           '-',
    ghostSharp:         '-',
    ghostBroad:         '-',
    topologyError:      '-'
  };
  var SIGN_CONSTRAINTS_Q = {
    edgeRetention:          '+',
    sharpnessCap:           '+',
    contrastCap:            '+',
    psfCropCap:             '+',
    absoluteStrokeContrast: '+',
    ghostBroad:             '-',
    ghostSharp:             '-',
    phaseBad:               '-',
    inkLeakage:             '-',
    bgInhomogeneity:        '-',
    strokeInhomogeneity:    '-',
    anisotropyExcess:       '-',
    bgFarDispersion:        '-'
  };
  function _applySignConstraints(weights, features, table) {
    if (!table) return;
    for (var k = 0; k < features.length; k++) {
      var sign = table[features[k]];
      if (!sign) continue;
      var idx = k + 1;     // weights[0] = intercept
      if (sign === '+' && weights[idx] < 0) weights[idx] = 0;
      if (sign === '-' && weights[idx] > 0) weights[idx] = 0;
    }
  }

  var trialQueue = [];
  var currentTrial = null;
  var trialStartTs = 0;
  var sessionId = null;

  // ─────────────────────────────────────────────────────────────────────
  //   Storage
  // ─────────────────────────────────────────────────────────────────────

  // P3.2 — robust storage with localStorage primary + in-memory fallback.
  // The protected monolith loads via Blob URL, which creates an opaque
  // origin and may wipe localStorage on reload. We keep an in-memory
  // mirror of all responses + auto-save the WHOLE log to a JSON file
  // that the user can later re-import. This is the canonical safety net.
  var inMemoryRows = null;       // canonical mirror, survives if localStorage fails
  var lastSaveTs   = null;
  var lastSaveErr  = null;

  function _storageDiag() {
    try {
      var test = '__aiolsci_test__';
      localStorage.setItem(test, '1');
      localStorage.removeItem(test);
      return { ok: true };
    } catch (e) { return { ok: false, error: String(e) }; }
  }

  function loadAllResponses() {
    if (inMemoryRows) return inMemoryRows;
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      inMemoryRows = raw ? JSON.parse(raw) : [];
    } catch (e) {
      inMemoryRows = [];
      lastSaveErr = String(e);
    }
    return inMemoryRows;
  }

  function saveAllResponses(rows) {
    inMemoryRows = rows;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(rows));
      lastSaveTs = new Date();
      lastSaveErr = null;
    } catch (e) {
      lastSaveErr = String(e);
      console.warn("[calibration] localStorage failed:", e);
    }
  }

  function appendResponse(row) {
    var all = loadAllResponses();
    all.push(row);
    saveAllResponses(all);
    return all.length;
  }

  /** Download the whole response log as a JSON file (canonical safety net). */
  function saveSessionToFile() {
    var rows = loadAllResponses();
    // Audit A7.2 — enrich the JSON export with audit-grade metadata so
    // the auditor can verify (a) the build profile, (b) which versions
    // produced the rows, (c) the eligibility breakdown of the dataset.
    var nEligible = 0, nExcluded = 0, nTechExcluded = 0, nKindExcluded = 0;
    var perStimulusKind = {};
    // Audit 2026-05-02 (post-audit external pass 5) — extended eligibility
    // breakdown: official vs publication, plus reason-by-reason exclusion.
    var officialEligibleRows = 0;
    var publicationEligibleRows = 0;
    var templateMismatchRows = 0;
    var nonSloanLikeRendererRows = 0;
    var badFontFamilyRows = 0;
    var badGeometryVersionRows = 0;
    var examinerSet = {}, sessionModeSet = {}, buildProfileSet = {};
    rows.forEach(function (r) {
      if (!r) return;
      if (r.calibrationEligible !== false) nEligible++;
      if (r.calibrationEligible === false) nExcluded++;
      if (r.technicalExclusion === true)   nTechExcluded++;
      if (r.excludeFromTraining === true ||
          (typeof _isStimKindExcludedFromTraining === 'function'
           && _isStimKindExcludedFromTraining(r.stimulusKind))) nKindExcluded++;
      var sk = r.stimulusKind || '_unknown';
      perStimulusKind[sk] = (perStimulusKind[sk] || 0) + 1;
      // Per-row publication-fit reasons.
      if (typeof isRowEligibleForOfficialFit === 'function'
          && isRowEligibleForOfficialFit(r))     officialEligibleRows++;
      if (typeof isRowEligibleForPublicationFit === 'function'
          && isRowEligibleForPublicationFit(r))  publicationEligibleRows++;
      if (r.templateMatchesStimulusRenderer !== true) templateMismatchRows++;
      var rp = String(r.renderingPath || r.stimulusRenderingPath || '');
      if (rp !== 'sloanlike_font_outline' && rp !== 'sloanlike_font_outline_row')
        nonSloanLikeRendererRows++;
      if (r.fontFamily !== 'AIOLSci-SloanLike') badFontFamilyRows++;
      var gv = String(r.optotypeGeometryVersion || '');
      if (gv !== 'sloanlike_font_outline_v1' && gv !== 'sloanlike_font_outline_row_v1')
        badGeometryVersionRows++;
      if (r.examinerId)         examinerSet[String(r.examinerId)] = 1;
      if (r.sessionMode)        sessionModeSet[String(r.sessionMode)] = 1;
      if (r.buildProfileAtTrial) buildProfileSet[String(r.buildProfileAtTrial)] = 1;
    });
    var payload = {
      version:                'aiolsci_calibration_v2_audit_grade',
      exportedAt:             new Date().toISOString(),
      sessionId:              ensureSession(),
      total:                  rows.length,
      // Audit A7.2 — eligibility breakdown for the auditor.
      eligibility: {
        eligible:                  nEligible,
        excluded_calibrationFalse: nExcluded,
        excluded_technical:        nTechExcluded,
        excluded_byStimKind:       nKindExcluded,
        // Audit 2026-05-02 (post-audit external pass 5).
        officialEligibleRows:        officialEligibleRows,
        publicationEligibleRows:     publicationEligibleRows,
        templateMismatchRows:        templateMismatchRows,
        nonSloanLikeRendererRows:    nonSloanLikeRendererRows,
        badFontFamilyRows:           badFontFamilyRows,
        badGeometryVersionRows:      badGeometryVersionRows
      },
      examinerIds:    Object.keys(examinerSet),
      sessionModes:   Object.keys(sessionModeSet),
      buildProfiles:  Object.keys(buildProfileSet),
      perStimulusKind:        perStimulusKind,
      // Codebase versions — let the auditor cross-reference.
      protocolVersion:        (typeof PROTOCOL_VERSION         !== 'undefined') ? PROTOCOL_VERSION         : null,
      scoringVersion:         (typeof SCORING_VERSION          !== 'undefined') ? SCORING_VERSION          : null,
      featureSchemaVersion:   (typeof FEATURE_SCHEMA_VERSION   !== 'undefined') ? FEATURE_SCHEMA_VERSION   : null,
      observerVersion:        (typeof OBSERVER_VERSION         !== 'undefined') ? OBSERVER_VERSION         : null,
      qualitySchemaVersion:   (typeof QUALITY_SCHEMA_VERSION   !== 'undefined') ? QUALITY_SCHEMA_VERSION   : null,
      renderingVersion:       (typeof RENDERING_VERSION        !== 'undefined') ? RENDERING_VERSION        : null,
      // Build profile — internal/validation/commercial-basic/commercial-premium
      buildProfile:           (typeof window !== 'undefined' && window.APP_BUILD_PROFILE) || 'unknown',
      // Benchmark canonical reference (audit P3.6)
      benchmarkCanonical:     (typeof window !== 'undefined'
                               && window.calibrationTrialSampler
                               && window.calibrationTrialSampler.BENCHMARK_CANONICAL_REF_V1) || null,
      // Stimulus kinds excluded from training (audit A7.1)
      excludeFromTrainingKinds: Object.keys(_STIMKIND_EXCLUDE_FROM_TRAINING),
      // Audit responses note (so the auditor knows which round produced this build)
      auditCycle: 'paquet_A7_post_audit_round_7',
      rows:                   rows
    };
    var blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'aiolsci_calibration_' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.json';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
  }

  /** Import a previously-saved JSON file and MERGE rows by id (no duplicates). */
  function loadSessionFromFile(file, onDone) {
    if (!file) { if (onDone) onDone({ ok: false, msg: 'No file' }); return; }
    var reader = new FileReader();
    reader.onload = function (e) {
      try {
        var data = JSON.parse(e.target.result);
        var imported = Array.isArray(data) ? data : (data.rows || []);
        if (!Array.isArray(imported)) {
          if (onDone) onDone({ ok: false, msg: 'Invalid file (no rows)' });
          return;
        }
        var existing = loadAllResponses();
        var seen = {};
        existing.forEach(function (r) { if (r && r.id) seen[r.id] = 1; });
        var added = 0;
        imported.forEach(function (r) {
          if (r && r.id && !seen[r.id]) {
            existing.push(r);
            seen[r.id] = 1;
            added++;
          }
        });
        saveAllResponses(existing);
        if (onDone) onDone({ ok: true, added: added, total: existing.length });
      } catch (err) {
        if (onDone) onDone({ ok: false, msg: String(err) });
      }
    };
    reader.readAsText(file);
  }

  function _genSessionId() {
    // B2 — Date.now() seeds entropy, _sessionRndSuffix derives the random
    // tail from the trialSampler PRNG (when seeded ; falls back to
    // Math.random() during early bootstrap).
    return Date.now().toString(36) + "_" + _sessionRndSuffix(6);
  }

  function ensureSession() {
    if (sessionId) return sessionId;
    try {
      sessionId = localStorage.getItem(SESSION_KEY) || _genSessionId();
      localStorage.setItem(SESSION_KEY, sessionId);
    } catch (e) {
      sessionId = _genSessionId();
    }
    return sessionId;
  }

  // ─────────────────────────────────────────────────────────────────────
  //   Trial generation — extract per-letter sub-images from matrix cells
  // ─────────────────────────────────────────────────────────────────────

  function _cellPupilMm(c) {
    if (c.ckBase && Number.isFinite(c.ckBase.pupil)) return c.ckBase.pupil;
    if (Number.isFinite(c.pupilR)) return c.pupilR * 2;
    return NaN;
  }

  /**
   * Build a queue of trials by sampling cells from the optotype matrix and
   * splitting each strip into 5 per-letter sub-images.
   */
  /**
   * Stimulus-aware trial generation.
   *
   * Supports :
   *   • EHONC strip (5-AFC E/H/O/N/C, one trial per letter slot)
   *   • Landolt C (4-AFC orientation)
   *   • Tumbling E (4-AFC orientation)
   *   • Sloan single letter (5-AFC EHONC reduced)
   *
   * Sampling :
   *   - All cells from all implants × pupils × vergences pooled
   *   - Filtered to "near-threshold" zone (mean letter P ∈ [0.22, 0.95])
   *     for EHONC, or score ∈ [10, 90] for non-letter stimuli
   *   - Stratified shuffle → balanced across pupils & vergences
   *   - Per-cell : up to 5 trials for EHONC, 1 trial for single-letter
   */
  function buildTrialQueue(maxTrials, opts) {
    opts = opts || {};
    maxTrials = maxTrials || 60;
    var trials = [];
    if (typeof APP === 'undefined' || !APP.uiState ||
        !APP.uiState.matrixCellMap || !APP.uiState.matrixCellMap.length) {
      return trials;
    }
    var allCells = APP.uiState.matrixCellMap.filter(function (c) {
      return c.subCanvas && c._iq;
    });
    if (!allCells.length) return trials;

    // Pool by stimulus type. EHONC and ETDRS are now both handled by the
    // generalized templateObserver (different candidate alphabets), so we
    // separate them by stimulusKind to avoid double-counting.
    var lettersCells = allCells.filter(function (c) {
      return c._iq.stimulusKind === 'letters'
          && Array.isArray(c._iq.templatePsPerLetter)
          && c._iq.templatePsPerLetter.length === 5;
    });
    var etdrsCells = allCells.filter(function (c) {
      return c._iq.stimulusKind === 'etdrs'
          && c.letter && typeof c.letter.trueETDRSRow === 'string';
    });
    var otherCells = allCells.filter(function (c) {
      var k = c._iq.stimulusKind;
      return k && k !== 'letters' && k !== 'etdrs'
          && k !== 'night' && k !== 'nightDriving';
    });

    function shuffle(a) {
      for (var i = a.length - 1; i > 0; i--) {
        // B2 — Fisher-Yates shuffle on the session PRNG so the same
        // trial set is reproduced bit-identically given the session seed.
        var j = _sessionRndInt(i + 1);
        var t = a[i]; a[i] = a[j]; a[j] = t;
      }
      return a;
    }

    // ─────────────────────────────────────────────────────────────────
    //   Per-stim trial pools — generated independently so that the
    //   distribution across stim types depends on a ROUND-ROBIN merge
    //   (below), not on the order the loops happen to hit maxTrials.
    //   Previous bug : EHONC ran first, ate all slots, ETDRS / Sloan /
    //   orientation got 0 trials when EHONC had many cells.
    // ─────────────────────────────────────────────────────────────────
    var poolLetters = [], poolEtdrs = [], poolSloan = [],
        poolTumbE   = [], poolLandC = [];

    // ── EHONC trials (per-letter 5-AFC) ───────────────────────────────
    shuffle(lettersCells);
    for (var ci = 0; ci < lettersCells.length; ci++) {
      var cell = lettersCells[ci];
      var iq = cell._iq;
      var meanP = 0;
      for (var pp = 0; pp < iq.templatePsPerLetter.length; pp++) {
        meanP += iq.templatePsPerLetter[pp];
      }
      meanP /= iq.templatePsPerLetter.length;
      // Keep informative cases only
      if (meanP < 0.22 || meanP > 0.95) continue;
      // Pick 1-2 random letters per cell (diversifies across cells rather
      // than over-sampling one cell). B2 — session PRNG.
      var nPerCell = (_sessionRnd() < 0.5) ? 1 : 2;
      var slots = shuffle([0, 1, 2, 3, 4]).slice(0, nPerCell);
      var trueLetters = ["E", "H", "O", "N", "C"];
      slots.forEach(function (slot) {
        poolLetters.push({
          stimulusKind: 'letters',
          nChoices: 5,
          choices: ["E", "H", "O", "N", "C"],
          cell: cell,
          slot: slot,
          trueLetter: trueLetters[slot],
          trueAnswer: trueLetters[slot],
          iq: iq,
          pTrue:           iq.templatePsPerLetter[slot],
          margin:          (iq.templateMargins || [])[slot],
          topologyError:   1 - ((iq.templateTopologyPerLetter || [])[slot] || 1),
          contrastReserve: iq.contrastCap,
          phaseBad:        iq.phaseBad,
          ghostSharp:      iq.ghostSharp,
          ghostBroad:      iq.ghostBroad,
          recognitionScore: iq.recognitionScore,
          scoreFinal:      iq.score,
          scoreLegacy:     iq.scoreWeightedLegacy,
          vergence:        cell.vergence,
          pupil:           _cellPupilMm(cell),
          implantId:       cell.ckBase ? cell.ckBase.impId : null,
          logmar:          iq.logmar,
          fcrit:           iq.acuity ? iq.acuity.fcrit : NaN
        });
      });
    }

    // ── ETDRS row trials (per-letter Sloan 10-AFC) ────────────────────
    var SLOAN_CHOICES = ['C', 'D', 'H', 'K', 'N', 'O', 'R', 'S', 'V', 'Z'];
    shuffle(etdrsCells);
    for (var ei = 0; ei < etdrsCells.length; ei++) {
      var ec = etdrsCells[ei];
      var eiq = ec._iq;
      // Informative-range filter — use per-letter recognition probability
      // (template observer) like EHONC, NOT iq.score (which is gated by
      // caps and can read 8-30 even on visually-clean cells). Previous
      // filter was letting through very-blurry cells.
      var hasTplObsE = Array.isArray(eiq.templatePsPerLetter)
                    && eiq.templatePsPerLetter.length === 5;
      if (hasTplObsE) {
        var meanPE = 0;
        for (var ppe = 0; ppe < eiq.templatePsPerLetter.length; ppe++) {
          meanPE += eiq.templatePsPerLetter[ppe];
        }
        meanPE /= eiq.templatePsPerLetter.length;
        // Sloan is 10-AFC : chance = 0.10. Informative range ≈ [0.13, 0.95]
        if (meanPE < 0.13 || meanPE > 0.95) continue;
      } else {
        // Fallback: skip if no template observer output (rare)
        continue;
      }
      var rowText = (ec.letter.trueETDRSRow || '').replace(/\s+/g, '').toUpperCase();
      if (rowText.length !== 5) continue;
      // Pick 1-2 random slots per cell to diversify. B2 — session PRNG.
      var nPerCellE = (_sessionRnd() < 0.5) ? 1 : 2;
      var slotsE = shuffle([0, 1, 2, 3, 4]).slice(0, nPerCellE);
      slotsE.forEach(function (slot) {
        var letter = rowText.charAt(slot);
        if (SLOAN_CHOICES.indexOf(letter) < 0) return;
        // ETDRS now goes through the generalized templateObserver, so we have
        // per-letter probabilities + margins + topology — same richness as EHONC.
        var hasTplObs = Array.isArray(eiq.templatePsPerLetter)
                     && eiq.templatePsPerLetter.length === 5;
        poolEtdrs.push({
          stimulusKind: 'etdrs',
          nChoices: SLOAN_CHOICES.length,   // 10-AFC Sloan alphabet
          choices: SLOAN_CHOICES,
          cell: ec,
          slot: slot,
          trueLetter: letter,
          trueAnswer: letter,
          iq: eiq,
          pTrue:           hasTplObs ? eiq.templatePsPerLetter[slot] : NaN,
          margin:          hasTplObs ? (eiq.templateMargins || [])[slot] : NaN,
          topologyError:   hasTplObs ? 1 - ((eiq.templateTopologyPerLetter || [])[slot] || 1) : NaN,
          contrastReserve: eiq.contrastCap,
          phaseBad:        eiq.phaseBad,
          ghostSharp:      eiq.ghostSharp,
          ghostBroad:      eiq.ghostBroad,
          recognitionScore: eiq.recognitionScore,
          scoreFinal:      eiq.score,
          scoreLegacy:     eiq.scoreWeightedLegacy,
          vergence:        ec.vergence,
          pupil:           _cellPupilMm(ec),
          implantId:       ec.ckBase ? ec.ckBase.impId : null,
          logmar:          eiq.logmar,
          fcrit:           eiq.acuity ? eiq.acuity.fcrit : NaN,
          etdrsRow:        rowText
        });
      });
    }

    // ── Single-letter / Landolt / Tumbling E trials ───────────────────
    // For these, we don't have per-letter probs — we present the entire
    // cell sub-canvas and ask the user to identify the letter or
    // orientation. The stimulus "trueAnswer" comes from the letter render.
    shuffle(otherCells);
    for (var oi = 0; oi < otherCells.length; oi++) {
      var c2 = otherCells[oi];
      var iq2 = c2._iq;
      var kind = iq2.stimulusKind;
      // Per-letter probability filter (template observer single-letter
      // output) — chance baseline depends on AFC : Sloan = 10-AFC (chance
      // 0.10), Tumbling E / Landolt C = 4-AFC (chance 0.25). We pick a
      // floor slightly above chance so trials are informative.
      var hasTplObsSL = Array.isArray(iq2.templatePsPerLetter)
                     && iq2.templatePsPerLetter.length === 1;
      if (hasTplObsSL) {
        var p1 = iq2.templatePsPerLetter[0];
        var minP = (kind === 'sloan') ? 0.13 : 0.30;     // ≈ chance + 3%
        if (p1 < minP || p1 > 0.95) continue;
      } else {
        // Fallback for very old cells without observer
        if (Number.isFinite(iq2.score) && (iq2.score < 10 || iq2.score > 95)) continue;
      }
      var trueAnswer = null, choices = null;
      var trueLetter = (c2.letter && c2.letter.trueLetter) || '?';
      var targetPool = null;
      if (kind === 'sloan') {
        trueAnswer = (typeof trueLetter === 'string' && trueLetter !== '?') ? trueLetter : 'C';
        choices = ['C', 'D', 'H', 'K', 'N', 'O', 'R', 'S', 'V', 'Z'];
        targetPool = poolSloan;
      } else if (kind === 'tumblingE') {
        var m = /-(right|left|up|down)/.exec(trueLetter || '');
        trueAnswer = m ? m[1] : 'right';
        choices = ['right', 'left', 'up', 'down'];
        targetPool = poolTumbE;
      } else if (kind === 'landoltC') {
        var m2 = /-(right|left|up|down)/.exec(trueLetter || '');
        trueAnswer = m2 ? m2[1] : 'right';
        choices = ['right', 'left', 'up', 'down'];
        targetPool = poolLandC;
      } else {
        continue;  // skip gratings, etdrs, reading panels
      }
      // All single-stimulus kinds (Sloan, Tumbling E, Landolt C) now go
      // through their respective observer (letter-template or orientation),
      // so they have margin/topology/pTrue features for the regression.
      targetPool.push({
        stimulusKind: kind,
        nChoices: choices.length,
        choices: choices,
        cell: c2,
        slot: -1,        // whole-cell display
        trueLetter: trueLetter,
        trueAnswer: trueAnswer,
        iq: iq2,
        pTrue:           hasTplObsSL ? iq2.templatePsPerLetter[0] : NaN,
        margin:          hasTplObsSL ? (iq2.templateMargins || [])[0] : NaN,
        topologyError:   hasTplObsSL ? 1 - ((iq2.templateTopologyPerLetter || [])[0] || 1) : NaN,
        contrastReserve: iq2.contrastCap,
        phaseBad:        iq2.phaseBad,
        ghostSharp:      iq2.ghostSharp,
        ghostBroad:      iq2.ghostBroad,
        recognitionScore: iq2.recognitionScore,
        scoreFinal:      iq2.score,
        scoreLegacy:     iq2.scoreWeightedLegacy,
        vergence:        c2.vergence,
        pupil:           _cellPupilMm(c2),
        implantId:       c2.ckBase ? c2.ckBase.impId : null,
        logmar:          iq2.logmar,
        fcrit:           iq2.acuity ? iq2.acuity.fcrit : NaN
      });
    }

    // ─────────────────────────────────────────────────────────────────
    //   Pool merge :
    //   - If opts.stimulusKind is set, draw ONLY from that pool — used
    //     to deepen training on a single stim type ("Calibrate on:" UI).
    //   - Otherwise, round-robin across all pools so the 5 stim types
    //     contribute fairly to a mixed session (no single pool eats
    //     all slots).
    // ─────────────────────────────────────────────────────────────────
    shuffle(poolLetters); shuffle(poolEtdrs); shuffle(poolSloan);
    shuffle(poolTumbE);   shuffle(poolLandC);
    var poolByKind = {
      letters:   poolLetters,
      etdrs:     poolEtdrs,
      sloan:     poolSloan,
      tumblingE: poolTumbE,
      landoltC:  poolLandC
    };
    var poolSizes = {};
    Object.keys(poolByKind).forEach(function (k) { poolSizes[k] = poolByKind[k].length; });

    if (opts.stimulusKind && poolByKind[opts.stimulusKind]) {
      // Focused session : drain the chosen pool first
      var p = poolByKind[opts.stimulusKind];
      while (trials.length < maxTrials && p.length) {
        trials.push(p.shift());
      }
    } else {
      // Mixed session : round-robin across all pools
      var pools = [poolLetters, poolEtdrs, poolSloan, poolTumbE, poolLandC];
      while (trials.length < maxTrials) {
        var added = 0;
        for (var pi = 0; pi < pools.length; pi++) {
          if (trials.length >= maxTrials) break;
          if (pools[pi].length) {
            trials.push(pools[pi].shift());
            added++;
          }
        }
        if (!added) break;   // all pools empty
      }
    }
    // Diagnostic — useful when the user reports few trials of a given stim
    if (typeof console !== 'undefined' && console.info) {
      var byKind = trials.reduce(function (acc, t) {
        acc[t.stimulusKind] = (acc[t.stimulusKind] || 0) + 1;
        return acc;
      }, {});
      console.info('[calibration] Pool sizes (filtered on "' + (opts.stimulusKind || 'all') + '") :',
                   poolSizes,
                   '/ Trials selected:', byKind, '/ requested:', maxTrials);
    }
    return shuffle(trials);
  }

  // ─────────────────────────────────────────────────────────────────────
  //   Sub-image extraction (display the cropped letter, not the strip)
  // ─────────────────────────────────────────────────────────────────────

  /**
   * P3.1 fix : crop the letter at its TRUE region (computed by the template
   * observer via column-darkness segmentation), not 5 equal slices.
   * The regions[] array stores per-letter bounding boxes in the same
   * coordinate system as the subCanvas (both come from the strip render).
   */
  function _extractLetterCanvas(cell, slot) {
    if (!cell.subCanvas) return null;
    var src = cell.subCanvas;
    var srcW = src.width, srcH = src.height;
    if (!Number.isFinite(srcW) || !Number.isFinite(srcH) || srcW < 5 || srcH < 5) return null;

    // ── 1. Determine the number of letters in the strip ──────────────
    // Prefer templatePsPerLetter (canonical), fall back to 5 (EHONC).
    var iq = cell._iq || {};
    var nLetters = 5;
    if (Array.isArray(iq.templatePsPerLetter) && iq.templatePsPerLetter.length >= 1) {
      nLetters = iq.templatePsPerLetter.length;
    }
    var slotIdx = (Number.isFinite(slot) && slot >= 0 && slot < nLetters) ? slot : 0;

    // ── 2. Even-split baseline (always valid, mathematical) ──────────
    // This is the SOLID floor : any glyph kerning / segmentation issue
    // can corrupt regions[], but slotW = srcW/n is rock-solid.
    var slotW = srcW / nLetters;
    var x0 = Math.floor(slotIdx * slotW);
    var x1 = Math.min(srcW - 1, Math.floor((slotIdx + 1) * slotW) - 1);

    // ── 3. Refine with templateObs.regions[] only if plausible ───────
    // Audit fix : reject regions that don't look like a single ISO letter.
    // For an ISO 8596 Sloan strip with gap = letterPx, one letter has
    // regionW = letterPx ≈ 0.5 × slotW. A region covering two letters has
    // regionW ≈ 1.5 × slotW. We require the region to be ≤ 0.85 × slotW
    // (well below 2 letters) AND ≥ 0.20 × slotW (well above noise).
    // We also require monotonicity : regions[k+1].x0 > regions[k].x1
    // (no overlap), otherwise the segmentation is broken row-wide.
    var regions = iq.templateObs && iq.templateObs.regions;
    var regionsLookSane = false;
    if (Array.isArray(regions) && regions.length >= nLetters) {
      regionsLookSane = true;
      for (var rk = 0; rk < nLetters; rk++) {
        var r = regions[rk];
        if (!r || !Number.isFinite(r.x0) || !Number.isFinite(r.x1) || r.x1 <= r.x0) {
          regionsLookSane = false; break;
        }
        if (rk > 0 && regions[rk].x0 <= regions[rk - 1].x1) {
          regionsLookSane = false; break;   // overlapping → broken segmentation
        }
        var rw = r.x1 - r.x0;
        if (rw < slotW * 0.20 || rw > slotW * 0.85) {
          regionsLookSane = false; break;   // wrong scale
        }
      }
    }
    if (regionsLookSane) {
      var regionW = regions[slotIdx].x1 - regions[slotIdx].x0;
      var pad = Math.max(2, Math.round(regionW * 0.20));
      x0 = Math.max(0, regions[slotIdx].x0 - pad);
      x1 = Math.min(srcW - 1, regions[slotIdx].x1 + pad);
    }
    // else : keep the even-split — regions are implausible (legacy DejaVu
    // rendering, broken segmentation, or overlapping bounds).

    // ── 4. Final width check + drawImage ─────────────────────────────
    var w = x1 - x0 + 1;
    if (w < 4) {
      // Hard floor : enforce a minimum slice centred on the slot. Even
      // for a tiny strip this gives at least 4 px to draw.
      var cx = Math.round((slotIdx + 0.5) * slotW);
      x0 = Math.max(0, cx - 2);
      x1 = Math.min(srcW - 1, cx + 2);
      w  = x1 - x0 + 1;
      if (w < 4) return null;   // truly impossible (microscopic strip)
    }

    // Audit diagnostic — log the crop geometry once per trial so any
    // residual "two-letter crop" report can be debugged without guesswork.
    if (typeof console !== 'undefined' && console.info) {
      // Surface the renderer path so we can detect when the legacy
      // DejaVu Sans renderer was used by mistake (which produces irregular
      // letter widths and breaks any geometric crop assumption).
      var rPath = (cell._iq && cell._iq.renderingPath) || (cell.letter && cell.letter.renderingPath) || '?';
      var sloanGeom = !!(cell._iq && cell._iq.canonicalSloanGeometric);
      var hasFn = (typeof window !== 'undefined')
        && (typeof window.renderEHONCSloanish === 'function')
        && (typeof window.renderSloanRow === 'function');
      console.info('[calibration:crop] slot=' + slotIdx
        + ' nLetters=' + nLetters
        + ' srcW=' + srcW + ' srcH=' + srcH
        + ' slotW=' + slotW.toFixed(1)
        + ' x0=' + x0 + ' x1=' + x1 + ' w=' + w
        + ' src=' + (regionsLookSane ? 'regions' : 'evenSplit')
        + ' renderingPath=' + rPath
        + ' sloanGeom=' + sloanGeom
        + ' fnAvail=' + hasFn);
    }

    var c = document.createElement('canvas');
    c.width = 200; c.height = 200;
    var ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    // Aspect-preserving fit
    var srcAR = w / srcH;
    var dstAR = c.width / c.height;
    var dw, dh;
    if (srcAR > dstAR) { dw = c.width; dh = dw / srcAR; }
    else                { dh = c.height; dw = dh * srcAR; }
    var dx = (c.width - dw) / 2, dy = (c.height - dh) / 2;
    try {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(src, x0, 0, w, srcH, dx, dy, dw, dh);
    } catch (e) {
      return null;
    }
    return c;
  }

  // ─────────────────────────────────────────────────────────────────────
  //   UI
  // ─────────────────────────────────────────────────────────────────────

  function renderCalibrationTab() {
    var container = document.getElementById('plotCalibration');
    if (!container) {
      console.warn('[calibration] plotCalibration container not found');
      return;
    }
    console.info('[calibration] renderCalibrationTab() — building UI');
    container.innerHTML = '';
    ensureSession();

    // Audit (2026-05-02) — defensive auto-unlock. If the user navigates
    // back to the Calibration tab with no active trial in flight, the
    // dropdowns must be unlocked even if a previous attempt left
    // sessionLocked=true. This avoids the "stale lock" UX bug where
    // dropdowns appear disabled with no obvious way to recover.
    if (sessionLocked && !currentTrial && (!trialQueue || trialQueue.length === 0)
        && (!Number.isFinite(sessionRemaining) || sessionRemaining <= 0)) {
      _resetSessionLock();
    }

    // Always show the toggle banner FIRST (whether or not a model exists)
    try {
      _renderToggleBanner(container);
      console.info('[calibration] toggle banner rendered (state ON?', getCalibrationToggle(), ', model?', !!loadModel(), ')');
    } catch (e) {
      console.error('[calibration] _renderToggleBanner crashed:', e);
    }

    var allRows = loadAllResponses();
    var stats = computeStats(allRows);

    // Header — counts + actions
    var header = document.createElement('div');
    header.style.cssText = 'padding:12px;background:#fafafa;border:1px solid #e5e7eb;border-radius:6px;margin-bottom:14px;display:flex;flex-wrap:wrap;align-items:center;gap:14px;font-size:0.85em;';
    // Progress towards the recommended scientific sample sizes
    var thr200 = Math.min(100, Math.round(allRows.length / 200 * 100));
    var thr500 = Math.min(100, Math.round(allRows.length / 500 * 100));
    var thr2000 = Math.min(100, Math.round(allRows.length / 2000 * 100));
    var diag = _storageDiag();
    var saveStr = lastSaveTs
      ? 'last save: ' + lastSaveTs.toLocaleTimeString()
      : 'no save yet';
    if (lastSaveErr) saveStr = '⚠ ' + saveStr;
    header.innerHTML =
      '<div><b>Session :</b> <span style="color:#0f3460;font-family:monospace;">' + (sessionId || '—') + '</span></div>' +
      '<div><b>Total trials :</b> <span style="color:#0f3460;">' + allRows.length + '</span></div>' +
      '<div><b>Acc top-1 :</b> <span style="color:#0f3460;">' + (stats.n ? (100 * stats.acc).toFixed(1) + '%' : '—') + '</span></div>' +
      '<div style="font-size:0.78em;color:#64748b;">' +
        '200 (' + thr200 + '%) · 500 (' + thr500 + '%) · 2000 (' + thr2000 + '%)' +
      '</div>' +
      '<div style="font-size:0.72em;color:' + (diag.ok ? '#94a3b8' : '#dc2626') + ';">' +
        (diag.ok ? '✓ localStorage ok · ' + saveStr : '⚠ localStorage unavailable — use Save / Load JSON') +
      '</div>' +
      // Audit 2026-05-02 (post-audit external pass 4) — examiner ID and
      // session mode controls for grouped CV and publication eligibility.
      '<input id="calExaminerId" type="text" placeholder="Examiner ID (required for publi)" style="padding:5px 8px;border:1px solid #cbd5e1;border-radius:5px;font-size:0.85em;margin-left:auto;width:170px;" title="Identifiant examinateur — utilisé pour la cross-validation grouped et obligatoire en mode publication">' +
      '<select id="calSessionMode" style="padding:5px 8px;border:1px solid #cbd5e1;border-radius:5px;font-size:0.85em;" title="Mode de session : pilot_internal pour debug, official_internal pour fits internes, publication pour training final publi/brevet">' +
        '<option value="pilot_internal" selected>pilot_internal</option>' +
        '<option value="official_internal">official_internal</option>' +
        '<option value="publication">publication</option>' +
      '</select>' +
      '<select id="calStimFilter" style="padding:5px 8px;border:1px solid #cbd5e1;border-radius:5px;font-size:0.85em;" title="Restrict the session to a single stimulus type — useful to deepen training on EHONC, ETDRS, Sloan, Tumbling E or Landolt C">' +
        '<option value="all" selected>All stimuli (mixed)</option>' +
        '<option value="letters">EHONC only</option>' +
        '<option value="etdrs">ETDRS only</option>' +
        '<option value="sloan">Sloan single only</option>' +
        '<option value="tumblingE">Tumbling E only</option>' +
        '<option value="landoltC">Landolt C only</option>' +
      '</select>' +
      '<select id="calSessionSize" style="padding:5px 8px;border:1px solid #cbd5e1;border-radius:5px;font-size:0.85em;">' +
        '<option value="30">30 trials</option>' +
        '<option value="60" selected>60 trials</option>' +
        '<option value="120">120 trials</option>' +
        '<option value="240">240 trials</option>' +
      '</select>' +
      '<button id="calStartSession" style="padding:6px 14px;background:#0f3460;color:#fff;border:none;border-radius:5px;font-size:0.9em;font-weight:600;cursor:pointer;">▶ Start trial</button>' +
      '<button id="calFitModel" style="padding:5px 12px;background:#0ea5e9;color:#fff;border:none;border-radius:5px;font-size:0.85em;cursor:pointer;font-weight:600;" title="Fit a logistic regression for READABILITY (chance-aware AFC) ; needs ≥30 rows with all features.">📊 Fit R-model</button>' +
      '<button id="calFitQModel" style="padding:5px 12px;background:#15803d;color:#fff;border:none;border-radius:5px;font-size:0.85em;cursor:pointer;font-weight:600;" title="Fit a ridge regression for QUALITY on human 1-5 ratings ; needs ≥20 rated rows.">📊 Fit Q-model</button>' +
      // Round 8.5 — U-model + E-model buttons
      '<button id="calFitUModel" style="padding:5px 12px;background:#7f77dd;color:#fff;border:none;border-radius:5px;font-size:0.85em;cursor:pointer;font-weight:600;" title="Fit a logistic regression for UNCERTAINTY / abstention ; target = primaryResponse === \'?\'. Needs ≥25 rows with all features.">📊 Fit U-model</button>' +
      '<button id="calFitEModel" style="padding:5px 12px;background:#b45309;color:#fff;border:none;border-radius:5px;font-size:0.85em;cursor:pointer;font-weight:600;" title="Fit a 1-vs-rest multiclass classifier for the perceptual CAUSE (E-model) ; target = causesRanked[0]. Needs ≥10 rows per class.">📊 Fit E-model</button>' +
      // Round 8.6 — inter-examiner reliability report
      '<button id="calInterRater" style="padding:5px 12px;background:#0891b2;color:#fff;border:none;border-radius:5px;font-size:0.85em;cursor:pointer;font-weight:600;" title="Inter-examiner reliability report on the ExaminerBenchmarkSet-v1 trials : Cohen κ, Fleiss κ, ICC, Bland-Altman. Need ≥2 examinerIds.">🎯 Inter-rater report</button>' +
      // Round 8.7.A — Source toggle (matrix / smart-sampler) + Round 8.7.B store-image
      '<label style="display:flex;align-items:center;gap:5px;font-size:0.78em;color:#0f3460;padding:4px 8px;background:#fff;border:1px solid #cbd5e1;border-radius:5px;cursor:pointer;" title="Calibration trial source. Matrix = pull from optotype matrix cells (legacy). Smart-sampler = generate on-the-fly from cornea+IOL library with 25/40/20/10/5 design.">' +
        'Source: ' +
        '<select id="calSource" style="padding:1px 4px;border:1px solid #cbd5e1;border-radius:3px;font-size:0.78em;background:#fff;cursor:pointer;">' +
          '<option value="sampler" selected>smart-sampler</option>' +
          '<option value="matrix">matrix (legacy)</option>' +
        '</select>' +
      '</label>' +
      '<label style="display:flex;align-items:center;gap:5px;font-size:0.78em;color:#0f3460;padding:4px 8px;background:#fff;border:1px solid #cbd5e1;border-radius:5px;cursor:pointer;" title="When ON, capture each shown stimulus + convolved image as base64 PNG snapshots (~5-15 KB each). Inflates localStorage but enables image-level review and reproducibility audit.">' +
        '<input type="checkbox" id="calStoreImages" style="cursor:pointer;"> Store images' +
      '</label>' +
      '<button id="calReviewTrials" style="padding:5px 12px;background:#475569;color:#fff;border:none;border-radius:5px;font-size:0.85em;cursor:pointer;font-weight:600;" title="Review past trials with thumbnails (when stored), filters by examiner / source / benchmark. Read-only.">🔍 Review trials</button>' +
      // Round 8.7.E — language flag toggle (calibration UI only)
      '<label style="display:flex;align-items:center;gap:5px;font-size:0.78em;color:#0f3460;padding:4px 8px;background:#fff;border:1px solid #cbd5e1;border-radius:5px;cursor:pointer;" title="Calibration UI language. Defaults to English. The rest of the application stays in English.">' +
        '<select id="calLang" style="padding:1px 4px;border:1px solid #cbd5e1;border-radius:3px;font-size:0.85em;background:#fff;cursor:pointer;">' +
          '<option value="en">🇬🇧 EN</option>' +
          '<option value="fr">🇫🇷 FR</option>' +
        '</select>' +
      '</label>' +
      // Round 7.1.E — DK handling toggle
      // Audit N.4 — DEPRECATED but kept for backward-compat with legacy
      // sessions. The CANONICAL path is now Fit R_AFC / Fit R_clin
      // (calibrationTool.fitRAfc / fitRClin) which use explicit target
      // functions instead of this toggle. The toggle below still drives
      // the legacy fitLogisticRegression path for sessions that haven't
      // migrated. A console warning fires whenever the toggle is read.
      '<label style="display:flex;align-items:center;gap:5px;font-size:0.78em;color:#94a3b8;padding:4px 8px;background:#f8fafc;border:1px dashed #cbd5e1;border-radius:5px;cursor:pointer;opacity:0.85;" title="LEGACY (deprecated since audit P3.1). New code should use Fit R_AFC / Fit R_clin which take explicit targets ; this toggle only affects the legacy fitLogisticRegression path.">' +
        '🕰 DK (legacy): ' +
        '<select id="calDKMode" style="padding:1px 4px;border:1px solid #cbd5e1;border-radius:3px;font-size:0.78em;background:#fff;cursor:pointer;color:#64748b;">' +
          '<option value="clinical">Clinical (DK=y0)</option>' +
          '<option value="forced-choice">Forced-choice (drop DK)</option>' +
        '</select>' +
      '</label>' +
      '<button id="calSaveJson" style="padding:5px 12px;background:#fff;border:1px solid #cbd5e1;border-radius:5px;font-size:0.85em;cursor:pointer;" title="Download all responses as a JSON safety-net file (independent of localStorage)">💾 Save JSON</button>' +
      '<label for="calLoadJson" style="padding:5px 12px;background:#fff;border:1px solid #cbd5e1;border-radius:5px;font-size:0.85em;cursor:pointer;" title="Re-import a previously-saved JSON to merge with current data">📁 Load JSON</label>' +
      '<input type="file" id="calLoadJson" accept=".json" style="display:none;">' +
      '<button id="calExportCsv" style="padding:5px 12px;background:#fff;border:1px solid #cbd5e1;border-radius:5px;font-size:0.85em;cursor:pointer;">⤓ Export CSV</button>' +
      '<button id="calClearAll" style="padding:5px 12px;background:#fff;border:1px solid #fca5a5;color:#dc2626;border-radius:5px;font-size:0.85em;cursor:pointer;">⌫ Clear all</button>';
    container.appendChild(header);

    // Audit 2026-05-03 — environment metadata panel (display + viewing).
    // Inserted between the header and the trial area so it is visible
    // before each session starts and persists across reloads via
    // localStorage (key: aiolsci_env_metadata_v1).
    try {
      container.appendChild(_renderEnvMetaPanel());
      _wireEnvMetaPersist();
    } catch (eEnv) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[calibration] env metadata panel failed to mount:', eEnv);
      }
    }

    // Trial area
    var trialArea = document.createElement('div');
    trialArea.id = 'calTrialArea';
    trialArea.style.cssText = 'min-height:340px;padding:20px;background:white;border:1px solid #e5e7eb;border-radius:8px;text-align:center;';
    trialArea.innerHTML = '<div style="color:#94a3b8;padding-top:80px;">Click "▶ Start trial" to begin a calibration session.<br><br>You will be shown letter samples at random and asked to identify them (5-AFC : E / H / O / N / C).<br>Run the Optotype Matrix on at least one implant first.</div>';
    container.appendChild(trialArea);

    // Per-letter accuracy breakdown
    if (stats.n) {
      var breakdown = document.createElement('div');
      breakdown.style.cssText = 'margin-top:14px;padding:10px 14px;background:#f8fafc;border:1px solid #e5e7eb;border-radius:6px;font-size:0.78em;';
      breakdown.innerHTML = '<b>Per-letter accuracy</b> (' + stats.n + ' trials)<br>' +
        LETTERS.map(function(L) {
          var s = stats.perLetter[L] || { n: 0, correct: 0 };
          var acc = s.n ? (100 * s.correct / s.n).toFixed(0) + '%' : '—';
          return '<span style="display:inline-block;margin:6px 12px 0 0;">' + L + ' : <b>' + acc + '</b> (' + s.n + ')</span>';
        }).join('');
      container.appendChild(breakdown);

      var confusionTitle = document.createElement('div');
      confusionTitle.style.cssText = 'margin-top:14px;font-size:0.82em;font-weight:600;color:#0f3460;';
      confusionTitle.textContent = 'Confusion matrix (rows = true, cols = response)';
      container.appendChild(confusionTitle);
      container.appendChild(_buildConfusionTable(stats.confusion));
    }

    // Wire buttons
    document.getElementById('calStartSession').addEventListener('click', startSession);
    document.getElementById('calFitModel').addEventListener('click', fitAndDisplay);
    document.getElementById('calFitQModel').addEventListener('click', fitAndDisplayQuality);
    // Round 8.5 — U + E model buttons
    var uBtn = document.getElementById('calFitUModel');
    if (uBtn) uBtn.addEventListener('click', fitAndDisplayUncertainty);
    var eBtn = document.getElementById('calFitEModel');
    if (eBtn) eBtn.addEventListener('click', fitAndDisplayCauses);
    // Round 8.6 — inter-examiner reliability button
    var irBtn = document.getElementById('calInterRater');
    if (irBtn) irBtn.addEventListener('click', _displayInterRaterReport);
    // Round 8.7.A — Source toggle
    var srcSel = document.getElementById('calSource');
    if (srcSel) {
      srcSel.value = getCalSource();
      srcSel.addEventListener('change', function () { setCalSource(srcSel.value); });
    }
    // Round 8.7.B — Store-images toggle
    var stImg = document.getElementById('calStoreImages');
    if (stImg) {
      stImg.checked = getStoreImages();
      stImg.addEventListener('change', function () { setStoreImages(stImg.checked); });
    }
    // Round 8.7.C — Review trials button
    var revBtn = document.getElementById('calReviewTrials');
    if (revBtn) revBtn.addEventListener('click', _displayTrialReview);
    // Round 8.7.E — Language toggle (EN / FR)
    var langSel = document.getElementById('calLang');
    if (langSel) {
      langSel.value = getCalLang();
      langSel.addEventListener('change', function () {
        setCalLang(langSel.value);
        // Re-render the trial area if a trial is in progress so the
        // current step picks up the new language without restart.
        if (currentTrial) {
          // B4 (audit 2026-05-06) — log render failures instead of swallow.
          // _renderCurrentTrial throwing means the trial UI was never
          // updated ; the user might unknowingly answer based on a stale
          // canvas. Better a noisy console than a silent miscount.
          try { _renderCurrentTrial(); } catch (e) {
            if (typeof console !== 'undefined' && console.warn) {
              console.warn('[calibration] _renderCurrentTrial failed:', e && e.message);
            }
          }
        }
      });
    }
    // Round 7.1.E — DK mode select
    var dkSel = document.getElementById('calDKMode');
    if (dkSel) {
      dkSel.value = getDontKnowMode();
      dkSel.addEventListener('change', function () {
        setDontKnowMode(dkSel.value);
        try { _renderTrialBreakdown(); } catch (e) {
      // B4 (audit 2026-05-06) — log breakdown render failures.
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[calibration] _renderTrialBreakdown failed:', e && e.message);
      }
    }
      });
    }
    document.getElementById('calExportCsv').addEventListener('click', exportCSV);
    document.getElementById('calSaveJson').addEventListener('click', saveSessionToFile);
    document.getElementById('calLoadJson').addEventListener('change', function (evt) {
      var file = evt.target.files && evt.target.files[0];
      if (!file) return;
      console.info('[calibration/auto-fit] upload started, file size =',
                   (file.size/1024/1024).toFixed(1), 'MB');
      loadSessionFromFile(file, function (res) {
        console.info('[calibration/auto-fit] loadSessionFromFile result :',
                     res.ok ? ('+' + res.added + ' rows merged, total=' + res.total) : ('ERROR: ' + res.msg));
        if (res.ok) {
          // 2026-05-10 (Phase RQ-D) — AUTO-FIT on upload.
          // Previously the user had to click "📊 Fit R-model" manually
          // after upload, so Calibrated mode would silently fall back to
          // Heuristic until the fit ran. Now : as soon as we have rows,
          // we trigger fitAndDisplay() (R model) AND fitAndDisplayQuality()
          // (Q model), save them, then reapply weights so the matrix
          // immediately reflects the new calibration.
          var fitMsg = '';
          var fitR_ok = false, fitQ_ok = false;
          try {
            var rBundle = fitAndDisplayRAfc();
            fitR_ok = !!rBundle && (!!rBundle.globalModel
                       || (rBundle.stimModels && Object.keys(rBundle.stimModels).length > 0));
            if (fitR_ok) {
              var rN = rBundle.globalModel ? rBundle.globalModel.n : 0;
              var rPS = rBundle.stimModels ? Object.keys(rBundle.stimModels).length : 0;
              fitMsg += '\n  · R model : global=' + (rBundle.globalModel ? 'OK ('+rN+' rows)' : '—')
                     + ', per-stim=' + rPS;
            } else {
              fitMsg += '\n  · R model : FAILED (insufficient eligible rows)';
            }
          } catch (eR) {
            fitMsg += '\n  · R model : ERROR — ' + (eR && eR.message);
          }
          try {
            var qBundle = (typeof fitAllStimuliQuality === 'function')
              ? fitAllStimuliQuality(loadAllResponses(), undefined, _currentFitOpts())
              : null;
            fitQ_ok = !!qBundle && (!!qBundle.globalModel
                       || (qBundle.stimModels && Object.keys(qBundle.stimModels).length > 0));
            if (qBundle && typeof saveQualityModel === 'function' && fitQ_ok) {
              saveQualityModel(qBundle);
            }
            if (fitQ_ok) {
              fitMsg += '\n  · Q model : OK (' + (qBundle.globalModel ? qBundle.globalModel.n+' rated rows' : 'per-stim only') + ')';
            } else {
              fitMsg += '\n  · Q model : not enough rated rows (need quality 1-5 ratings)';
            }
          } catch (eQ) {
            fitMsg += '\n  · Q model : ERROR — ' + (eQ && eQ.message);
          }
          alert('Loaded successfully.\n+' + res.added + ' new rows merged.\nTotal now: ' + res.total
                + '\n\nAuto-fit :' + fitMsg
                + (fitR_ok
                    ? '\n\n✓ Calibrated mode now active — matrix will refresh.'
                    : '\n\n⚠ No usable R model — Calibrated mode will fall back to Heuristic.'));
          renderCalibrationTab();
          // Refresh the matrix + Reading-TF using the new model(s).
          if (fitR_ok || fitQ_ok) {
            try {
              // Diagnostic: inspect a sample cached cell BEFORE and AFTER reapply
              var _diag = (typeof window !== 'undefined' && window.APP
                           && window.APP.cache && window.APP.cache.matrixCell
                           && window.APP.cache.matrixCell.optotype) || null;
              var _sample = null;
              if (_diag) {
                for (var _e of _diag.values()) {
                  if (_e && _e._iq) { _sample = _e._iq; break; }
                }
              }
              if (_sample) {
                console.info('[calibration/auto-fit] sample cell BEFORE reapply :',
                  'scoreStatus=' + _sample.scoreStatus,
                  ', score=' + _sample.score,
                  ', scoreHeur=' + _sample.scoreHeuristic,
                  ', scoreCal=' + _sample.scoreCalibrated,
                  ', hasFeats=' + (_sample.pTrue!=null && _sample.margin!=null));
              } else {
                console.warn('[calibration/auto-fit] NO cached matrix cells found —'
                  + ' did you run Optotype Matrix before uploading ?');
              }

              // 2026-05-10 (Phase RQ-G) — force the calibration toggle ON so
              // the user immediately SEES calibrated values after upload.
              // Without this, the toggle stays at its previous state
              // (often Heuristic), and the calibrated branch never runs
              // even though the model is now available.
              try { setCalibrationToggle(true); } catch (eT) {}

              if (typeof window !== 'undefined'
                  && typeof window._reapplyReadabilityWeightsEverywhere === 'function') {
                window._reapplyReadabilityWeightsEverywhere();
              }

              if (_sample) {
                console.info('[calibration/auto-fit] sample cell AFTER reapply :',
                  'scoreStatus=' + _sample.scoreStatus,
                  ', score=' + _sample.score,
                  ', scoreHeur=' + _sample.scoreHeuristic,
                  ', scoreCal=' + _sample.scoreCalibrated,
                  ', scoreSource=' + _sample.scoreSource);
              }

              // Render toggle banners (they should now show "ON" state)
              if (typeof _renderAllToggleBanners === 'function') _renderAllToggleBanners();
              if (typeof rerenderOptotypeMatrix === 'function') rerenderOptotypeMatrix();
              if (typeof renderReadingTFTab === 'function') renderReadingTFTab();
            } catch (eRR) {
              if (typeof console !== 'undefined' && console.warn) {
                console.warn('[calibration/auto-fit] refresh failed:', eRR && eRR.message);
              }
            }
          }
        } else {
          alert('Load failed: ' + res.msg);
        }
        evt.target.value = '';
      });
    });
    document.getElementById('calClearAll').addEventListener('click', function () {
      if (!confirm('Delete all calibration responses ? This cannot be undone.\n\nIf you want to keep them, click "💾 Save JSON" first.')) return;
      saveAllResponses([]);
      sessionId = null;
      try { localStorage.removeItem(SESSION_KEY); } catch (e) {}
      renderCalibrationTab();
    });

    // Round 4.4 — show the trial-breakdown widget so the user knows
    // what's actually fit-eligible in the current JSON before clicking
    // any Fit button.
    try { _renderTrialBreakdown(); } catch (e) {
      // B4 (audit 2026-05-06) — log breakdown render failures.
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[calibration] _renderTrialBreakdown failed:', e && e.message);
      }
    }

    // Display the previously-fitted model if any (so user remembers state)
    var prevModel = loadModel();
    if (prevModel && prevModel.coefs) {
      _renderModelResults(prevModel);
    } else {
      console.info('[calibration] No saved model in localStorage. Fit one to see the toggle activate.');
    }
    // Toggle banner is already rendered at the top of the tab
    // (via _renderToggleBanner called earlier) — no need to re-call here.
  }

  /**
   * Render the toggle banner at the top of a container. Handles 3 states :
   *   - no model    : "Fit a model first" hint
   *   - model OFF   : yellow banner with "Apply to matrix" button
   *   - model ON    : green banner with "Switch back to heuristic" button
   *
   * Used in both the Calibration tab and the Matrix tab toolbar.
   * Always rebuilds the DOM to reflect the current state.
   */
  function _renderToggleBanner(container) {
    if (!container) return;
    // Each container has its own banner instance (class-based discovery,
    // no ID collision between calibration tab + matrix toolbar slots).
    var prev = container.querySelector('.calToggleBox');
    if (prev) prev.remove();

    var model = loadModel();
    var on = getCalibrationToggle();

    var div = document.createElement('div');
    div.className = 'calToggleBox';

    // A model is "available" if it's either:
    //   - a flat model with .coefs (legacy v1/v2)
    //   - a per-stim bundle with .stimModels and at least one sub-model
    //     OR a fallback globalModel
    var bundleHasAny = model && (
      (model.globalModel && model.globalModel.coefs) ||
      (model.stimModels && Object.keys(model.stimModels).length > 0)
    );
    var hasModel = !!(model && (model.coefs || bundleHasAny));

    if (!hasModel) {
      // No model yet — neutral banner with hint
      div.style.cssText = 'margin-bottom:14px;padding:12px 14px;background:#f8fafc;'
        + 'border:1px solid #e2e8f0;border-radius:6px;font-size:0.85em;color:#64748b;'
        + 'display:flex;align-items:center;gap:12px;flex-wrap:wrap;';
      div.innerHTML =
        '<b>Calibrated scoring</b> &middot; '
        + 'No model fitted yet. Run trials and click <b>📊 Fit R-model</b> to enable.';
      container.appendChild(div);
      return;
    }

    div.style.cssText = 'margin-bottom:14px;padding:12px 14px;background:'
      + (on ? '#dcfce7' : '#fef9c3')
      + ';border:1px solid ' + (on ? '#86efac' : '#fcd34d')
      + ';border-radius:6px;font-size:0.88em;display:flex;align-items:center;gap:14px;flex-wrap:wrap;';

    var label = on
      ? '<b style="color:#15803d;">🟢 Calibrated score is ACTIVE on the matrix</b>'
      : '<b style="color:#92400e;">⚪ Calibrated score is OFF — matrix shows heuristic v9</b>';
    // Bundle (per-stim models) vs flat model — choose a representative summary
    var nTot, logLossTot;
    if (model.stimModels) {
      nTot = (model.globalModel ? model.globalModel.n : 0);
      var stimSummary = Object.keys(model.stimModels).map(function (k) {
        return k + '(' + model.stimModels[k].n + ')';
      }).join(', ');
      logLossTot = model.globalModel ? model.globalModel.logLoss.toFixed(3) : '—';
      var meta = ' &nbsp;·&nbsp; <span style="color:#64748b;font-size:0.92em;">Bundle: '
        + 'global ' + nTot + ' rows, log-loss ' + logLossTot
        + (stimSummary ? ' · per-stim: ' + stimSummary : '')
        + ', fitted ' + (model.fittedAt ? model.fittedAt.slice(0, 10) : '—')
        + '</span>';
    } else {
      var meta = ' &nbsp;·&nbsp; <span style="color:#64748b;font-size:0.92em;">Model: '
        + model.n + ' rows, log-loss '
        + (Number.isFinite(model.logLoss) ? model.logLoss.toFixed(3) : '—')
        + ', fitted ' + (model.fittedAt ? model.fittedAt.slice(0, 10) : '—') + '</span>';
    }
    var btnText = on ? '◯ Switch back to heuristic' : '● Apply to matrix';
    var btnStyle = on
      ? 'padding:6px 14px;background:#fff;color:#15803d;border:1px solid #86efac;border-radius:5px;font-size:0.85em;cursor:pointer;font-weight:600;'
      : 'padding:6px 14px;background:#0ea5e9;color:#fff;border:none;border-radius:5px;font-size:0.85em;cursor:pointer;font-weight:600;';
    div.innerHTML = label + meta +
      '<button class="calToggleBtn" style="margin-left:auto;' + btnStyle + '">' + btnText + '</button>';

    container.appendChild(div);

    div.querySelector('.calToggleBtn').addEventListener('click', function () {
      var newState = !getCalibrationToggle();
      setCalibrationToggle(newState);
      console.info('[calibration] Toggle → ' + (newState ? 'ON (calibrated)' : 'OFF (heuristic)'));

      // Counters to verify the override fired on cells
      var nCalibrated = 0, nFallback = 0;
      try {
        if (APP && APP.cache && APP.cache.matrixCell && APP.cache.matrixCell.optotype) {
          for (var entry of APP.cache.matrixCell.optotype.values()) {
            if (entry && entry._iq) {
              if (newState && entry._iq.scoreSource === 'calibrated') nCalibrated++;
              else nFallback++;
            }
          }
        }
      } catch (e) {}

      // Re-render every toggle banner instance (calibration tab + matrix
      // toolbar) with the new state — they all share the same DOM id.
      _renderAllToggleBanners();

      // Trigger matrix rescore — try every plausible global hook
      var fn = window._reapplyReadabilityWeightsEverywhere
            || (typeof _reapplyReadabilityWeightsEverywhere === 'function'
                ? _reapplyReadabilityWeightsEverywhere : null);
      if (fn) {
        try { fn(); console.info('[calibration] _reapplyReadabilityWeightsEverywhere() called'); }
        catch (e) { console.warn('Re-apply failed:', e); }
      } else {
        console.warn('[calibration] _reapplyReadabilityWeightsEverywhere not found in scope. Forcing direct rerender.');
        // Manual fallback : re-apply weights + force matrix redraw
        try {
          if (APP && APP.cache && APP.cache.matrixCell && APP.cache.matrixCell.optotype
              && typeof applyReadabilityWeights === 'function') {
            for (var entry2 of APP.cache.matrixCell.optotype.values()) {
              if (entry2 && entry2._iq) {
                applyReadabilityWeights(entry2._iq);
                entry2._iqScore = Number.isFinite(entry2._iq.score) ? entry2._iq.score : null;
              }
            }
          }
          if (typeof rerenderOptotypeMatrix === 'function'
              && APP.appState && APP.appState.optotype) {
            rerenderOptotypeMatrix();
          }
        } catch (e) { console.warn('Manual fallback failed:', e); }
      }
      // Always force a final rerender to be sure the badges refresh
      setTimeout(function () {
        if (typeof rerenderOptotypeMatrix === 'function'
            && APP && APP.appState && APP.appState.optotype) {
          try { rerenderOptotypeMatrix(); } catch (e) {}
        }
      }, 50);

      // Re-render the dedicated Reading TF tab
      if (typeof renderReadingTFTab === 'function') {
        try { renderReadingTFTab(); } catch (e) {}
      }

      // Visible feedback with counts
      var feedback = document.createElement('div');
      feedback.style.cssText = 'position:fixed;top:20px;right:20px;z-index:99999;'
        + 'padding:10px 16px;background:' + (newState ? '#15803d' : '#92400e')
        + ';color:white;border-radius:6px;font-size:0.85em;font-weight:600;'
        + 'box-shadow:0 4px 12px rgba(0,0,0,0.2);max-width:340px;';
      feedback.innerHTML = (newState
        ? '🟢 Matrix re-scored with calibrated model'
        : '⚪ Matrix back to heuristic v9')
        + '<br><span style="font-weight:400;font-size:0.85em;opacity:0.9;">'
        + 'Switch to Optotype Matrix tab to see updated scores.</span>';
      document.body.appendChild(feedback);
      setTimeout(function () { feedback.style.opacity = '0'; feedback.style.transition = 'opacity 0.6s'; }, 2500);
      setTimeout(function () { feedback.remove(); }, 3200);
    });
  }

  function _buildConfusionTable(confusion) {
    var tbl = document.createElement('table');
    tbl.style.cssText = 'border-collapse:collapse;font-size:0.78em;margin-top:6px;';
    var header = '<tr><th></th>' + LETTERS.map(function(L) {
      return '<th style="padding:4px 10px;border:1px solid #e5e7eb;color:#475569;">' + L + '</th>';
    }).join('') + '</tr>';
    var body = LETTERS.map(function(trueL) {
      var row = '<th style="padding:4px 10px;border:1px solid #e5e7eb;color:#475569;text-align:right;">' + trueL + '</th>';
      var rowTotal = 0;
      LETTERS.forEach(function(R) {
        rowTotal += (confusion[trueL] && confusion[trueL][R]) || 0;
      });
      LETTERS.forEach(function(respL) {
        var n = (confusion[trueL] && confusion[trueL][respL]) || 0;
        var pct = rowTotal ? (n / rowTotal) : 0;
        var bg = trueL === respL
          ? 'rgba(15,52,96,' + (0.2 + 0.6 * pct) + ')'
          : 'rgba(220,38,38,' + (0.2 + 0.6 * pct) + ')';
        var color = pct > 0.4 ? '#fff' : '#1f2937';
        row += '<td style="padding:4px 10px;border:1px solid #e5e7eb;text-align:center;background:' + (n ? bg : 'white') + ';color:' + color + ';">' + (n || '·') + '</td>';
      });
      return '<tr>' + row + '</tr>';
    }).join('');
    tbl.innerHTML = header + body;
    return tbl;
  }

  function computeStats(rows) {
    var stats = { n: rows.length, acc: 0, perLetter: {}, confusion: {} };
    LETTERS.forEach(function(L) {
      stats.perLetter[L] = { n: 0, correct: 0 };
      stats.confusion[L] = {};
      LETTERS.forEach(function(R) { stats.confusion[L][R] = 0; });
    });
    var correct = 0;
    rows.forEach(function(r) {
      var t = r.vraie_lettre, resp = r.response;
      if (LETTERS.indexOf(t) < 0 || LETTERS.indexOf(resp) < 0) return;
      stats.perLetter[t].n++;
      stats.confusion[t][resp]++;
      if (r.correct) {
        stats.perLetter[t].correct++;
        correct++;
      }
    });
    stats.acc = stats.n ? correct / stats.n : 0;
    return stats;
  }

  // ─────────────────────────────────────────────────────────────────────
  //   Trial flow
  // ─────────────────────────────────────────────────────────────────────

  // Round 8.7.E.2 — session-scoped state. Captured at startSession()
  // and frozen until the session ends, so the user can't accidentally
  // change the stimulus type mid-session. The dropdown is also disabled
  // visually during the session.
  var sessionStimFilter = null;       // null = all stims allowed
  var sessionStimFilterLabel = '';    // human-readable label of the lock
  var sessionRemaining     = 0;       // smart-sampler trials still to run
  var sessionLocked        = false;   // dropdown lock state

  function _lockSessionDropdowns(lock) {
    sessionLocked = !!lock;
    var stimEl = document.getElementById('calStimFilter');
    var sizeEl = document.getElementById('calSessionSize');
    if (stimEl) {
      stimEl.disabled = !!lock;
      stimEl.style.opacity = lock ? '0.55' : '1';
      stimEl.style.cursor  = lock ? 'not-allowed' : 'pointer';
      stimEl.title = lock
        ? 'Locked for the current session — finish or reset to change.'
        : 'Restrict the session to a single stimulus type.';
    }
    if (sizeEl) {
      sizeEl.disabled = !!lock;
      sizeEl.style.opacity = lock ? '0.55' : '1';
    }
    var startBtn = document.getElementById('calStartSession');
    if (startBtn) {
      startBtn.textContent = lock ? '⏹ Stop session' : '▶ Start trial';
      startBtn.style.background = lock ? '#b45309' : '#0f3460';
    }
  }

  function _resetSessionLock() {
    sessionStimFilter = null;
    sessionStimFilterLabel = '';
    sessionRemaining = 0;
    _lockSessionDropdowns(false);
  }

  function _stopSession() {
    // User clicked "Stop session" mid-flight. Drop the queue + clear
    // sampler counter + unlock dropdowns. Already-recorded trials stay.
    trialQueue = [];
    _resetSessionLock();
    _showAreaMessage('Session stopped — already-recorded trials are kept. '
      + 'Click "Start trial" to begin a new session.');
  }

  // Audit 2026-05-02 (post-audit external pass 4) — robust detector for
  // publication mode. NOT dependent on a UI element being present : the
  // build profile drives the mode automatically, with manual UI override
  // as a secondary path.
  function isPublicationSessionRequested() {
    if (typeof window === 'undefined') return false;
    if (window.APP_BUILD_PROFILE === 'publication') return true;
    if (window.APP_FEATURES && window.APP_FEATURES.CALIBRATION_PUBLICATION_MODE === true) return true;
    var modeEl = (typeof document !== 'undefined') ? document.getElementById('calSessionMode') : null;
    if (modeEl && String(modeEl.value || '') === 'publication') return true;
    var startBtn = (typeof document !== 'undefined') ? document.getElementById('calStartSession') : null;
    if (startBtn && startBtn.getAttribute('data-publication-mode') === 'true') return true;
    return false;
  }

  function _currentSessionMode() {
    if (isPublicationSessionRequested()) return 'publication';
    var modeEl = (typeof document !== 'undefined') ? document.getElementById('calSessionMode') : null;
    if (modeEl) {
      var v = String(modeEl.value || '').trim();
      if (v) return v;
    }
    return 'pilot_internal';
  }

  function getExaminerId() {
    if (typeof document === 'undefined') return null;
    var el = document.getElementById('calExaminerId');
    var v = el ? String(el.value || '').trim() : '';
    if (!v && typeof window !== 'undefined' && window.APP && window.APP.uiState) {
      v = String(window.APP.uiState.examinerId || '').trim();
    }
    return v || null;
  }

  // ───────────────────────────────────────────────────────────────────
  //  Environment metadata (audit 2026-05-03)
  //  Capture display + viewing conditions for every row :
  //    - screenDiagonalInches      (user-declared)
  //    - screenBrightnessPercent   (user-declared, OS slider 0-100)
  //    - viewingDistanceCm         (user-declared, eye-to-screen)
  //    - ambientLight              (low/normal/bright)
  //    - screenModel               (free-text model identifier)
  //    - devicePixelRatio          (auto-detected from browser)
  //    - screenWidthCSS / Height   (auto-detected, CSS pixels)
  //    - screenColorDepth          (auto-detected)
  //    - userAgent                 (auto-detected)
  //
  //  Browsers do NOT expose absolute screen luminance (no Web API).
  //  These fields are intended for traceability and filtering, NOT
  //  for photometric calibration. For publication-grade collection,
  //  external photometer + chinrest + standardized monitor are still
  //  required. See MEMO §8 for the integration roadmap.
  // ───────────────────────────────────────────────────────────────────
  var ENV_META_KEY = 'aiolsci_env_metadata_v1';

  function getEnvMetadata() {
    var auto = (typeof window !== 'undefined') ? {
      devicePixelRatio:  Number(window.devicePixelRatio) || 1,
      screenWidthCSS:    (window.screen && window.screen.width)      || null,
      screenHeightCSS:   (window.screen && window.screen.height)     || null,
      screenColorDepth:  (window.screen && window.screen.colorDepth) || null,
      userAgent:         (typeof navigator !== 'undefined' && navigator.userAgent) || null
    } : {};

    var declared = {
      screenDiagonalInches:    null,
      screenBrightnessPercent: null,
      viewingDistanceCm:       null,
      ambientLight:            null,
      screenModel:             null
    };

    // Read from DOM inputs first
    if (typeof document !== 'undefined') {
      var dEl = document.getElementById('calEnvDiagonal');
      var bEl = document.getElementById('calEnvBrightness');
      var vEl = document.getElementById('calEnvDistance');
      var aEl = document.getElementById('calEnvAmbient');
      var mEl = document.getElementById('calEnvModel');
      if (dEl && dEl.value !== '') {
        var dn = parseFloat(dEl.value);
        if (Number.isFinite(dn)) declared.screenDiagonalInches = dn;
      }
      if (bEl && bEl.value !== '') {
        var bn = parseFloat(bEl.value);
        if (Number.isFinite(bn)) declared.screenBrightnessPercent = bn;
      }
      if (vEl && vEl.value !== '') {
        var vn = parseFloat(vEl.value);
        if (Number.isFinite(vn)) declared.viewingDistanceCm = vn;
      }
      if (aEl && aEl.value) declared.ambientLight = String(aEl.value);
      if (mEl && mEl.value) declared.screenModel  = String(mEl.value).trim() || null;
    }

    // Fallback to localStorage for any missing field
    try {
      var raw = (typeof localStorage !== 'undefined') ? localStorage.getItem(ENV_META_KEY) : null;
      if (raw) {
        var stored = JSON.parse(raw);
        Object.keys(declared).forEach(function (k) {
          if (declared[k] == null && stored && stored[k] != null) declared[k] = stored[k];
        });
      }
    } catch (e) { /* ignore */ }

    var out = {};
    Object.keys(auto).forEach(function (k) { out[k] = auto[k]; });
    Object.keys(declared).forEach(function (k) { out[k] = declared[k]; });
    return out;
  }

  function _persistEnvMetadata() {
    try {
      if (typeof localStorage === 'undefined') return;
      var meta = getEnvMetadata();
      var declared = {
        screenDiagonalInches:    meta.screenDiagonalInches,
        screenBrightnessPercent: meta.screenBrightnessPercent,
        viewingDistanceCm:       meta.viewingDistanceCm,
        ambientLight:            meta.ambientLight,
        screenModel:             meta.screenModel
      };
      localStorage.setItem(ENV_META_KEY, JSON.stringify(declared));
    } catch (e) { /* ignore */ }
  }

  function _renderEnvMetaPanel() {
    var stored = {};
    try {
      var raw = (typeof localStorage !== 'undefined') ? localStorage.getItem(ENV_META_KEY) : null;
      if (raw) stored = JSON.parse(raw) || {};
    } catch (e) { stored = {}; }

    var d = (stored.screenDiagonalInches    != null) ? stored.screenDiagonalInches    : '';
    var b = (stored.screenBrightnessPercent != null) ? stored.screenBrightnessPercent : '';
    var v = (stored.viewingDistanceCm       != null) ? stored.viewingDistanceCm       : '';
    var a = (stored.ambientLight            != null) ? stored.ambientLight            : 'normal';
    var m = (stored.screenModel             != null) ? String(stored.screenModel)     : '';
    var mEsc = m.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

    var panel = document.createElement('div');
    panel.id = 'calEnvMetaPanel';
    panel.style.cssText = 'margin:8px 0 10px 0;padding:8px 12px;background:#f0f9ff;'
      + 'border:1px solid #bae6fd;border-radius:6px;font-size:0.78em;'
      + 'display:flex;flex-wrap:wrap;align-items:center;gap:10px;';
    panel.innerHTML =
      '<span style="font-weight:600;color:#0369a1;" title="Display and viewing condition metadata, captured per row for traceability. NOT a photometric calibration substitute.">Display &amp; viewing :</span>' +
      '<label title="Display diagonal in inches (e.g. 14 for MacBook Pro 14, 27 for a desktop monitor). Used for resolution traceability." style="display:flex;align-items:center;gap:4px;">' +
        'Diag (in) <input id="calEnvDiagonal" type="number" min="5" max="60" step="0.1" value="' + d + '" style="width:55px;padding:3px 5px;border:1px solid #bae6fd;border-radius:4px;font-size:0.95em;">' +
      '</label>' +
      '<label title="OS brightness slider position, 0 to 100 percent. On Mac : System Settings > Displays > Brightness." style="display:flex;align-items:center;gap:4px;">' +
        'Brightness (%) <input id="calEnvBrightness" type="number" min="0" max="100" step="1" value="' + b + '" style="width:55px;padding:3px 5px;border:1px solid #bae6fd;border-radius:4px;font-size:0.95em;">' +
      '</label>' +
      '<label title="Eye-to-screen distance in centimeters. Use a fixed setup (chair distance, chinrest) to keep this constant across trials." style="display:flex;align-items:center;gap:4px;">' +
        'Distance (cm) <input id="calEnvDistance" type="number" min="20" max="500" step="1" value="' + v + '" style="width:55px;padding:3px 5px;border:1px solid #bae6fd;border-radius:4px;font-size:0.95em;">' +
      '</label>' +
      '<label title="Ambient lighting in the room (qualitative). low = dim, normal = office, bright = daylight on the screen." style="display:flex;align-items:center;gap:4px;">' +
        'Ambient ' +
        '<select id="calEnvAmbient" style="padding:3px 5px;border:1px solid #bae6fd;border-radius:4px;font-size:0.95em;">' +
          '<option value="low"'    + (a === 'low'    ? ' selected' : '') + '>low (dim room)</option>' +
          '<option value="normal"' + (a === 'normal' ? ' selected' : '') + '>normal (office)</option>' +
          '<option value="bright"' + (a === 'bright' ? ' selected' : '') + '>bright (daylight)</option>' +
        '</select>' +
      '</label>' +
      '<label title="Free-text screen identifier (e.g. MacBook Pro 14 M3 2024, Dell U2723QE). Helps cross-comparing sessions and identifying photometric outliers." style="display:flex;align-items:center;gap:4px;flex:1;min-width:180px;">' +
        'Model <input id="calEnvModel" type="text" placeholder="e.g. MacBook Pro 14 M3 2024" value="' + mEsc + '" style="flex:1;min-width:120px;padding:3px 5px;border:1px solid #bae6fd;border-radius:4px;font-size:0.95em;">' +
      '</label>';
    return panel;
  }

  function _wireEnvMetaPersist() {
    if (typeof document === 'undefined') return;
    ['calEnvDiagonal', 'calEnvBrightness', 'calEnvDistance', 'calEnvAmbient', 'calEnvModel'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) {
        el.addEventListener('change', _persistEnvMetadata);
        el.addEventListener('blur',   _persistEnvMetadata);
      }
    });
  }

  function startSession() {
    // Round 8.7.E.2 — if a session is currently running, the same button
    // becomes "Stop session". Allow user to abort cleanly.
    if (sessionLocked) { _stopSession(); return; }

    // Audit 2026-05-02 (post-audit external pass 4) — publication gate
    // driven by APP_BUILD_PROFILE / CALIBRATION_PUBLICATION_MODE flag.
    // No longer depends on an absent UI element. Three things must be
    // true to lock a publication session :
    //   1. AIOLSci-SloanLike renderer fully loaded and family-checked
    //   2. checkReadyForTraining() returns ready === true
    //   3. examinerId is present
    if (isPublicationSessionRequested()) {
      try {
        var ready = window.SLOAN_REF_RENDERER
                 && window.AIOLSCI_SLOAN_RENDERER === 'font'
                 && window.SLOAN_REF_RENDERER.fontFamily === 'AIOLSci-SloanLike';
        if (!ready) {
          var msg = 'Publication-grade calibration requires the AIOLSci-SloanLike '
                  + 'renderer to be fully loaded.\n\n'
                  + 'Current state:\n'
                  + '  APP_BUILD_PROFILE      = ' + window.APP_BUILD_PROFILE + '\n'
                  + '  AIOLSCI_SLOAN_RENDERER = ' + window.AIOLSCI_SLOAN_RENDERER + '\n'
                  + '  SLOAN_REF_RENDERER     = ' + (window.SLOAN_REF_RENDERER ? 'present' : 'absent') + '\n'
                  + '  fontFamily             = '
                  + (window.SLOAN_REF_RENDERER ? window.SLOAN_REF_RENDERER.fontFamily : 'n/a') + '\n\n'
                  + 'Wait a few seconds and retry, or rebuild with a valid '
                  + 'assets/fonts/AIOLSci-SloanLike.otf and reload.';
          if (typeof alert === 'function') alert(msg);
          if (typeof console !== 'undefined' && console.error) console.error(msg);
          return;
        }

        // checkReadyForTraining() must report ready = true, OR the user
        // has not configured cornea / IOL / benchmark — block.
        if (typeof checkReadyForTraining === 'function') {
          var readiness;
          try { readiness = checkReadyForTraining(); } catch (e) { readiness = null; }
          if (!readiness || readiness.ready !== true) {
            var blockers = (readiness && readiness.blockers) || ['unknown readiness failure'];
            var rmsg = 'Publication training is not ready.\n\nBlockers:\n'
                     + blockers.map(function (b) { return '  - ' + b; }).join('\n');
            if (typeof alert === 'function') alert(rmsg);
            if (typeof console !== 'undefined' && console.error) console.error(rmsg);
            return;
          }
        }

        // Examiner ID is mandatory in publication mode (drives CV grouped folds).
        var examinerId = getExaminerId();
        if (!examinerId) {
          var emsg = 'Publication session requires a non-empty examinerId.\n\n'
                   + 'Add an Examiner ID in the calibration panel (input id="calExaminerId") '
                   + 'before starting a publication-grade session.';
          if (typeof alert === 'function') alert(emsg);
          if (typeof console !== 'undefined' && console.error) console.error(emsg);
          return;
        }

        // Audit 2026-05-02 (post-audit external pass 5) — force smart-sampler
        // in publication mode. The matrix path doesn't propagate the full
        // audit fields (templateMatchesStimulusRenderer, fontFamily, etc.)
        // and would silently leak unaudited rows into the publication fit.
        try {
          if (typeof setCalSource === 'function') {
            setCalSource('sampler');
            var srcSel = document.getElementById('calSource');
            if (srcSel) {
              srcSel.value = 'sampler';
              srcSel.disabled = true;
              srcSel.title = 'Locked to smart-sampler in publication mode';
            }
          }
        } catch (eSrc) {}

        if (typeof console !== 'undefined' && console.info) {
          console.info('[AIOLSci] Publication session locked. Renderer: '
            + window.SLOAN_REF_RENDERER.fontFamily
            + ' (designer: ' + window.SLOAN_REF_RENDERER.fontDesigner + ')'
            + ' Examiner: ' + examinerId
            + ' Source: smart-sampler (forced)');
        }
      } catch (e) {
        if (typeof alert === 'function') {
          alert('Publication renderer pre-flight check failed: ' + (e && e.message || e));
        }
        return;
      }
    }

    var sizeEl = document.getElementById('calSessionSize');
    var size = sizeEl ? parseInt(sizeEl.value, 10) : 60;
    if (!Number.isFinite(size) || size < 5) size = 60;
    var stimEl = document.getElementById('calStimFilter');
    var stimFilter = stimEl ? stimEl.value : 'all';
    var stimFilterLabel = stimEl
      ? stimEl.options[stimEl.selectedIndex].text
      : 'All stimuli (mixed)';
    if (stimFilter === 'all') stimFilter = null;

    // Audit 2026-05-02 (post-audit external pass 4) — in publication mode,
    // restrict stimuli to sloan + etdrs. Reason : the AIOLSci-SloanLike
    // font does NOT contain glyph 'E' (only C D H K N O R S V Z), so the
    // EHONC / letters path would route to the analytical vector renderer
    // and the templates would mismatch the V2 stimulus. Landolt and
    // Tumbling E observers are also pilot-grade for now. Sloan + ETDRS
    // is the only path with both stimulus AND template via the V2
    // SloanLike font outline.
    if (isPublicationSessionRequested()) {
      var allowedPubKinds = { sloan: 1, etdrs: 1 };
      if (stimFilter && !allowedPubKinds[stimFilter]) {
        var fmsg = 'Publication mode restricts stimuli to "sloan" and "etdrs" only.\n\n'
                 + 'Selected filter: "' + stimFilter + '" is not publication-eligible '
                 + '(EHONC/letters needs glyph E which AIOLSci-SloanLike does not contain ; '
                 + 'Landolt/Tumbling E observers are not yet calibrated to publication-grade).';
        if (typeof alert === 'function') alert(fmsg);
        if (typeof console !== 'undefined' && console.error) console.error(fmsg);
        return;
      }
      if (!stimFilter) {
        // If "all" was selected in publication mode, restrict to sloan+etdrs mix.
        stimFilter       = 'sloan_or_etdrs';
        stimFilterLabel  = 'Sloan + ETDRS (publication)';
      }
    }

    // Round 8.7.E.2 — lock the choices for the duration of this session.
    sessionStimFilter      = stimFilter;
    sessionStimFilterLabel = stimFilterLabel;
    sessionRemaining       = size;

    // Smart-sampler path : skip buildTrialQueue (which depends on the
    // matrix cells), use sessionRemaining as the trial budget.
    if (getCalSource() === 'sampler') {
      // Audit P0.4 (2026-05-02) — pre-flight guard now validates the
      // ACTUAL library that the smart-sampler will draw from, not just
      // the existence of a parent registry. This catches the case where
      // APP.appState.pentacam.implants exists but contains entries the
      // generator can't sample (missing data.x/data.y/data.w grid).
      var nReal = 0;
      var hasCornea = false;
      var libIolCount = 0;
      var libCorneaCount = 0;
      try {
        // Build the same library the generator will use, to count usable
        // IOLs after `_noiol` is excluded (matches the runtime pool).
        if (typeof buildLibrary === 'function') {
          var preLib = buildLibrary({});
          if (preLib && Array.isArray(preLib.iols)) {
            for (var li = 0; li < preLib.iols.length; li++) {
              var entry = preLib.iols[li];
              if (entry && entry.id !== '_noiol' && entry._ref) libIolCount++;
            }
          }
          if (preLib && Array.isArray(preLib.corneas)) {
            libCorneaCount = preLib.corneas.length;
          }
        }
        // Fallback : if buildLibrary isn't reachable, walk APP state.
        if (typeof APP !== 'undefined' && APP.appState) {
          var implantList = null;
          if (APP.appState.pentacam && Array.isArray(APP.appState.pentacam.implants)) {
            implantList = APP.appState.pentacam.implants;
          } else if (Array.isArray(APP.appState.implants)) {
            implantList = APP.appState.implants;   // legacy fallback
          }
          if (Array.isArray(implantList)) {
            for (var ii = 0; ii < implantList.length; ii++) {
              if (implantList[ii]) nReal++;
            }
          }
          hasCornea = !!(APP.appState.pentacam
            && (APP.appState.pentacam.elevation || APP.appState.pentacam.wavefront));
        }
      } catch (e) {}
      // Truth check uses BOTH the library count (preferred) and the
      // raw APP state count, so the guard fires if either is empty.
      if (libCorneaCount > 0) hasCornea = true;
      if (libIolCount > 0)    nReal = libIolCount;
      if (!hasCornea) {
        alert('⚠ Smart-sampler : aucune cornée chargée.\n\n'
            + 'Chargez d\'abord une cornée (onglet Cornea Loader / Pentacam Import) '
            + 'avant de lancer une session de calibration.');
        return;
      }
      if (nReal === 0) {
        alert('⚠ Smart-sampler : aucun IOL chargé.\n\n'
            + 'Chaque essai doit être convolution d\'un optotype avec UNE combinaison '
            + 'cornée + IOL tirée au hasard. Sans IOL, tous les essais seraient '
            + '"cornée seule" et ne calibreraient rien sur les implants.\n\n'
            + 'Allez dans l\'onglet IOL Library / Optotype Matrix et importez '
            + 'au moins 1 implant (3-5 recommandés pour une vraie variabilité), '
            + 'puis revenez ici lancer la session.');
        return;
      }
      _lockSessionDropdowns(true);
      nextTrial();
      return;
    }
    trialQueue = buildTrialQueue(size, { stimulusKind: stimFilter });
    if (!trialQueue.length) {
      // Diagnostic — count what stims are actually present in the matrix
      var skInMatrix = {};
      if (APP.uiState && APP.uiState.matrixCellMap) {
        APP.uiState.matrixCellMap.forEach(function (c) {
          if (c && c._iq && c.subCanvas) {
            var sk = c._iq.stimulusKind || 'unknown';
            skInMatrix[sk] = (skInMatrix[sk] || 0) + 1;
          }
        });
      }
      var skList = Object.keys(skInMatrix).map(function (k) {
        return k + ' (' + skInMatrix[k] + ')';
      }).join(', ') || '(empty — Optotype Matrix has not been run)';
      var stimMsg = '';
      if (stimFilter) {
        if (!skInMatrix[stimFilter]) {
          stimMsg = '\n⚠ Le matrix ne contient PAS de cellules "' + stimFilter + '".\n\n'
            + 'Cellules dispos : ' + skList + '\n\n'
            + 'Pour générer des trials "' + stimFilter + '" :\n'
            + '  1. Onglet "Optotype Matrix"\n'
            + '  2. Sélecteur "Stimulus" → choisir "' + stimFilter + '"\n'
            + '     (Sloan single letter / Tumbling E / Landolt C / EHONC / ETDRS row)\n'
            + '  3. Run pour ré-rendre la matrice\n'
            + '  4. Revenir ici et lancer la session\n\n'
            + 'OU pick "All stimuli" pour utiliser ce qui est dispo.';
        } else {
          stimMsg = '\n⚠ ' + skInMatrix[stimFilter] + ' cellules "' + stimFilter + '"'
            + ' présentes mais aucune ne passe les filtres informatifs (probabilité '
            + 'au-dessus du hasard mais < 0.95).\n'
            + 'Essaie une autre cornée / pupille / défocus.';
        }
      } else {
        stimMsg = '\nMatrix dispos : ' + skList + '\n\n'
          + 'Run "Optotype Matrix" first with at least one implant.';
      }
      // Matrix path failed → don't lock anything, restore state.
      _resetSessionLock();
      alert('No suitable matrix cells found.' + stimMsg);
      return;
    }
    // Matrix path succeeded → lock the dropdowns for the queue duration.
    _lockSessionDropdowns(true);
    nextTrial();
  }

  // ─────────────────────────────────────────────────────────────────
  //  Round 8.7.A — Smart-sampler integration.
  //
  //  When the global toggle aiolsci_calSource = 'sampler' is on, every
  //  call to nextTrial() generates a brand new trial via the on-the-fly
  //  stimulus generator (R8.2) + trial sampler (R8.4) instead of dequeuing
  //  from the matrix-cell trialQueue. The matrix flow is unchanged.
  //
  //  How a generated trial is shaped to match the matrix-cell consumer :
  //    - convolved Float64Array → HTMLCanvasElement (subCanvas) via _floatArrToCanvas
  //    - we build a "fake cell" so _wholeCellCanvas / _extractLetterCanvas
  //      keep working without a special case
  //    - the params.seed and the 3 hashes from generateTrial() are
  //      surfaced on currentTrial so _recordResponse can persist them.
  // ─────────────────────────────────────────────────────────────────
  var SAMPLER_MODE_KEY = 'aiolsci_calSource';
  // Audit fix — when localStorage is unavailable (e.g. blob:null sandbox),
  // localStorage.getItem throws SecurityError and we used to silently fall
  // back, overriding the UI dropdown choice. Keep an in-memory copy so the
  // runtime honours the most recent user selection even when persistence
  // is denied.
  //
  // Audit 2026-05-03 — default is now 'sampler', not 'matrix'. Reason :
  // the matrix-legacy path takes whatever it can pull from the pre-computed
  // optotype matrix (typically 5-15 informative cells), so a session
  // configured for 60 trials in the UI ended at 8-12 trials in practice
  // because trialQueue ran out. The smart-sampler generates trials on the
  // fly from the cornea + IOL library and honours Session Size strictly,
  // which is what the user expects. Matrix mode is still selectable via
  // the dropdown for backward compatibility with old workflows.
  var _calSourceMemory = 'sampler';
  function getCalSource() {
    try {
      var v = localStorage.getItem(SAMPLER_MODE_KEY);
      if (v === 'sampler' || v === 'matrix') {
        _calSourceMemory = v;
        return v;
      }
    } catch (e) {}
    return _calSourceMemory;   // memory fallback (works in blob:null context)
  }
  function setCalSource(mode) {
    if (mode !== 'sampler' && mode !== 'matrix') return;
    _calSourceMemory = mode;
    try { localStorage.setItem(SAMPLER_MODE_KEY, mode); } catch (e) {}
  }

  // ─────────────────────────────────────────────────────────────────
  //  Round 8.7.B — Optional image storage (base64 PNG).
  //
  //  When the "Store images" toggle is on, each trial row carries
  //  base64-encoded PNG snapshots of the displayed stimulus + the
  //  convolved image (= what the rater actually saw). Resized to a
  //  capped MAX_STORE_PX to keep storage costs reasonable.
  //
  //  Cost order of magnitude :
  //    - 64×64 PNG ≈ 1 KB compressed   → 200 trials = 200 KB
  //    - 128×128 PNG ≈ 4 KB            → 200 trials = 800 KB
  //    - 256×256 PNG ≈ 15 KB           → 200 trials = 3 MB
  //  localStorage typical quota = 5 MB, so 128×128 is the safe default.
  // ─────────────────────────────────────────────────────────────────
  var STORE_IMAGES_KEY = 'aiolsci_storeImages';
  var MAX_STORE_PX = 128;

  // ─────────────────────────────────────────────────────────────────
  //  Round 8.7.E — i18n EN / FR for the calibration UI only
  //
  //  Toggle persisted in localStorage 'aiolsci_calLang' ∈ {en, fr}.
  //  Default = en. The user-facing strings of the 6-step flow + the
  //  CAUSE_TAXONOMY + FAILURE_MODES are routed through _t(key, ...).
  //  All other AIOLsci panels remain English-only.
  // ─────────────────────────────────────────────────────────────────
  var CAL_LANG_KEY = 'aiolsci_calLang';
  // Audit fix — same memory-fallback pattern as getCalSource/getStoreImages
  // so blob:null sandbox doesn't silently revert to default 'en'.
  var _calLangMemory = 'en';
  function getCalLang() {
    try {
      var v = localStorage.getItem(CAL_LANG_KEY);
      if (v === 'fr' || v === 'en') {
        _calLangMemory = v;
        return v;
      }
    } catch (e) {}
    return _calLangMemory;
  }
  function setCalLang(lang) {
    if (lang !== 'fr' && lang !== 'en') return;
    _calLangMemory = lang;
    try { localStorage.setItem(CAL_LANG_KEY, lang); } catch (e) {}
  }

  // Translation table. Keys are short verbs / phrases ; falls back to
  // the EN value if a key is missing for the requested lang.
  var I18N = {
    en: {
      // Q1 prompts
      'q1.letter':           'Which letter do you see ?',
      'q1.sloan':            'Which Sloan letter do you see ?',
      'q1.tumblingE':        'Where does the E open ?',
      'q1.landoltC':         'Where is the gap of the C ?',
      'q1.default':          'Identify the stimulus.',
      'q1.afcHint':          '{n}-AFC · or "Don\'t know"',
      'q1.dontKnow':         "Don't know",
      'q1.trialsLeft':       'Trials left :',
      'q1.stimulus':         'Stimulus :',
      // Q2 forced choice
      'q2.prompt':           'Even if you are very uncertain, what is your best forced choice ?',
      'q2.hint':             'No "Don\'t know" here — pick the option that looks most likely.',
      'q2.technical':        'Stimulus not displayed / technical incident',
      // Q3 confidence
      'q3.prompt':           'How confident are you in your answer ?',
      'q3.hint':             '0 = none · 1 = very low · 2 = uncertain · 3 = fairly confident · 4 = very confident',
      'q3.titles':           ['No confidence', 'Very low', 'Uncertain', 'Fairly confident', 'Very confident'],
      // Q4 quality
      'q4.prompt':           'Image comfort — assuming you could read this letter, how clean / pleasant did it look ?',
      'q4.hintHtml':         '1 = very disturbing (halo, ghost, ringing) · 2 · 3 · 4 · 5 = clean &amp; comfortable<br><i>Rate the comfort, not the readability — readability is captured separately.</i>',
      'q4.titles':           ['Very disturbing', 'Disturbing', 'Acceptable', 'Comfortable', 'Excellent'],
      'q4.skip':             'Skip',
      // Q5A failure mode (REWORDED — Round 8.7.E)
      'q5a.promptDk':        'What did you perceive ? (since you could not answer spontaneously)',
      'q5a.promptOther':     'What did you perceive ?',
      'q5a.hint':            'Pick the option that best describes WHAT YOU PERCEIVED, not why visually.',
      // Q5B causes
      'q5b.prompt':          'Visual cause(s) — primary + up to 2 secondary',
      'q5b.hint':            'The primary cause cannot be picked again as secondary.',
      'q5b.colPrimary':      'Primary cause',
      'q5b.colSecondary':    'Secondary (max 2)',
      'q5b.severity':        'severity',
      'q5b.primarySev':      'Primary severity : ',
      'q5b.sevLight':        '1 (light)',
      'q5b.sevModerate':     '2 (moderate)',
      'q5b.sevSevere':       '3 (severe)',
      'q5b.done':            '✓ Done',
      'q5b.skip':            'Skip',
      // Failure-mode labels (id → label)
      'fm.no_failure':             'No failure — clear and confident answer (explicit OK)',
      'fm.invisible':              'Image too faint / nearly invisible',
      'fm.visible_but_blurred':    'Visible but too blurry',
      'fm.visible_but_ambiguous':  'Visible but ambiguous between options',
      'fm.visible_but_doubled':    'Visible but doubled or contaminated',
      'fm.low_confidence':         'Could answer but not confidently',
      'fm.technical_or_attention': 'Technical incident / attention / fatigue',
      // Cause taxonomy labels
      'cause.contrast_low':                'Low contrast',
      'cause.blur_edge_loss':              'Blur / edge loss',
      'cause.ghost_sharp':                 'Sharp ghost / doubling',
      'cause.halo_veil':                   'Halo / diffuse veil',
      'cause.phase_abnormal':              'Abnormal phase / contrast inversion',
      'cause.shape_distortion':            'Shape distortion / asymmetry',
      'cause.topology_ambiguity':          'Topology ambiguity',
      'cause.background_or_ink_leakage':   'Background heterogeneity / ink leakage',
      'cause.resolution_aliasing':         'Resolution / pixelation',
      'cause.no_defect':                   'No perceivable defect',
      'cause.other':                       'Other',
      // Cause definitions
      'def.contrast_low':                'letter too pale, no doubling',
      'def.blur_edge_loss':              'soft contours, erased strokes',
      'def.ghost_sharp':                 'sharp duplicate or parasitic stroke',
      'def.halo_veil':                   'large halo or luminous veil',
      'def.phase_abnormal':              'local inversion / misleading edges',
      'def.shape_distortion':            'stretched, sheared, astigmatic',
      'def.topology_ambiguity':          'O/C, E/H, H/N, hole closed/open',
      'def.background_or_ink_leakage':   'background or ink contamination',
      'def.resolution_aliasing':         'sampling limit / aliasing (technical alert)',
      'def.no_defect':                   'image read without discomfort or artefact ; explicit OK sample',
      'def.other':                       'short free-text'
    },
    fr: {
      'q1.letter':           'Quelle lettre voyez-vous ?',
      'q1.sloan':            'Quelle lettre Sloan voyez-vous ?',
      'q1.tumblingE':        'Dans quelle direction pointe le E ?',
      'q1.landoltC':         'Où se trouve l\'ouverture du C ?',
      'q1.default':          'Identifiez le stimulus.',
      'q1.afcHint':          '{n}-AFC · ou "Je ne sais pas"',
      'q1.dontKnow':         'Je ne sais pas',
      'q1.trialsLeft':       'Essais restants :',
      'q1.stimulus':         'Stimulus :',
      'q2.prompt':           'Même si vous êtes très incertain, quel est votre meilleur choix forcé ?',
      'q2.hint':             'Pas de "Je ne sais pas" ici — choisissez l\'option la plus probable.',
      'q2.technical':        'Stimulus non affiché / incident technique',
      'q3.prompt':           'Quelle est votre confiance dans votre réponse ?',
      'q3.hint':             '0 = aucune · 1 = très faible · 2 = incertain · 3 = assez confiant · 4 = très confiant',
      'q3.titles':           ['Aucune confiance', 'Très faible', 'Incertain', 'Assez confiant', 'Très confiant'],
      'q4.prompt':           'Confort d\'image — en supposant que vous puissiez la lire, à quel point la lettre semblait-elle propre / agréable ?',
      'q4.hintHtml':         '1 = très perturbante (halo, ghost, ringing) · 2 · 3 · 4 · 5 = propre &amp; confortable<br><i>Notez le confort, pas la lisibilité — la lisibilité est mesurée séparément.</i>',
      'q4.titles':           ['Très perturbante', 'Mauvaise', 'Acceptable', 'Bonne', 'Excellente'],
      'q4.skip':             'Passer',
      'q5a.promptDk':        'Qu\'avez-vous perçu ? (puisque vous n\'avez pas pu répondre spontanément)',
      'q5a.promptOther':     'Qu\'avez-vous perçu ?',
      'q5a.hint':            'Choisissez ce qui décrit le mieux CE QUE VOUS AVEZ PERÇU, pas la cause visuelle.',
      'q5b.prompt':          'Cause(s) visuelle(s) — principale + jusqu\'à 2 secondaires',
      'q5b.hint':            'La cause principale ne peut pas être reprise en secondaire.',
      'q5b.colPrimary':      'Cause principale',
      'q5b.colSecondary':    'Secondaire (max 2)',
      'q5b.severity':        'sévérité',
      'q5b.primarySev':      'Sévérité principale : ',
      'q5b.sevLight':        '1 (légère)',
      'q5b.sevModerate':     '2 (modérée)',
      'q5b.sevSevere':       '3 (sévère)',
      'q5b.done':            '✓ Terminer',
      'q5b.skip':            'Passer',
      'fm.no_failure':             'Pas d’échec — réponse claire et confiante (échantillon OK explicite)',
      'fm.invisible':              'Image trop faible / presque invisible',
      'fm.visible_but_blurred':    'Image visible mais trop floue',
      'fm.visible_but_ambiguous':  'Image visible mais ambiguë entre plusieurs réponses',
      'fm.visible_but_doubled':    'Image visible mais dédoublée ou parasitée',
      'fm.low_confidence':         'Réponse possible mais confiance insuffisante',
      'fm.technical_or_attention': 'Incident technique / attention / fatigue',
      'cause.contrast_low':                'Contraste trop faible',
      'cause.blur_edge_loss':              'Flou / perte de bords',
      'cause.ghost_sharp':                 'Ghosting net / dédoublement',
      'cause.halo_veil':                   'Halo / voile diffus',
      'cause.phase_abnormal':              'Phase anormale / opposition de contraste',
      'cause.shape_distortion':            'Déformation / asymétrie',
      'cause.topology_ambiguity':          'Ambiguïté topologique',
      'cause.background_or_ink_leakage':   'Fond non homogène / fuite d\'encre',
      'cause.resolution_aliasing':         'Résolution / pixellisation',
      'cause.no_defect':                   'Aucun défaut perceptible',
      'cause.other':                       'Autre',
      'def.contrast_low':                'lettre trop pâle, pas dédoublée',
      'def.blur_edge_loss':              'contours mous, barres effacées',
      'def.ghost_sharp':                 'copie nette ou barre parasite',
      'def.halo_veil':                   'halo large ou voile lumineux',
      'def.phase_abnormal':              'inversion locale ou contours trompeurs',
      'def.shape_distortion':            'étirement, cisaillement, astigmatisme',
      'def.topology_ambiguity':          'O/C, E/H, H/N, trou fermé/ouvert',
      'def.background_or_ink_leakage':   'fond / encre parasite',
      'def.resolution_aliasing':         'limitation échantillonnage (alerte technique)',
      'def.no_defect':                   'image lue sans gêne ni artefact ; échantillon "OK" explicite',
      'def.other':                       'champ texte court'
    }
  };

  function _t(key, vars) {
    var lang = getCalLang();
    var dict = I18N[lang] || I18N.en;
    var v = (key in dict) ? dict[key] : (I18N.en[key] != null ? I18N.en[key] : key);
    if (vars && typeof v === 'string') {
      Object.keys(vars).forEach(function (k) {
        v = v.replace(new RegExp('\\{' + k + '\\}', 'g'), String(vars[k]));
      });
    }
    return v;
  }

  // Audit fix — memory fallback for blob:null sandbox.
  var _storeImagesMemory = false;
  function getStoreImages() {
    try {
      var v = localStorage.getItem(STORE_IMAGES_KEY);
      if (v === '1' || v === '0') {
        _storeImagesMemory = (v === '1');
        return _storeImagesMemory;
      }
    } catch (e) {}
    return _storeImagesMemory;
  }
  function setStoreImages(on) {
    _storeImagesMemory = !!on;
    try { localStorage.setItem(STORE_IMAGES_KEY, on ? '1' : '0'); } catch (e) {}
  }

  /**
   * Convert any HTMLCanvasElement to a base64 PNG, optionally downscaled
   * to fit within MAX_STORE_PX×MAX_STORE_PX while preserving aspect ratio.
   * Returns null if canvas is unusable.
   */
  function _canvasToStoredPng(srcCanvas) {
    if (!srcCanvas || !srcCanvas.width || !srcCanvas.height) return null;
    if (typeof document === 'undefined') return null;
    var sw = srcCanvas.width, sh = srcCanvas.height;
    var scale = Math.min(1, MAX_STORE_PX / Math.max(sw, sh));
    var dw = Math.max(1, Math.round(sw * scale));
    var dh = Math.max(1, Math.round(sh * scale));
    var out = document.createElement('canvas');
    out.width = dw; out.height = dh;
    var ctx = out.getContext('2d');
    if (!ctx) return null;
    try {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(srcCanvas, 0, 0, sw, sh, 0, 0, dw, dh);
      return out.toDataURL('image/png');
    } catch (e) {
      return null;
    }
  }

  /** Capture a {idealPng, convolvedPng} pair from a currentTrial when
   *  the global toggle is on AND we have the canvases. Returns null
   *  when storing is disabled. */
  function _captureTrialImages(trial) {
    if (!getStoreImages() || !trial) return null;
    var idealPng = null, convolvedPng = null;
    // Preferred path : the smart-sampler trial carries .stim and .conv ;
    // fall back to the cell.subCanvas (matrix path).
    if (trial._generated && trial.cell && trial.cell.subCanvas) {
      // For the on-the-fly path the subCanvas IS the convolved image.
      convolvedPng = _canvasToStoredPng(trial.cell.subCanvas);
    } else if (trial.cell && trial.cell.subCanvas) {
      convolvedPng = _canvasToStoredPng(trial.cell.subCanvas);
    }
    if (!convolvedPng) return null;
    return { convolvedPng: convolvedPng, idealPng: idealPng,
             storedAt: 'localStorage', maxPx: MAX_STORE_PX };
  }

  function _floatArrToCanvas(conv) {
    if (!conv || !conv.data || !conv.w || !conv.h) return null;
    if (typeof document === 'undefined') return null;
    var c = document.createElement('canvas');
    c.width = conv.w; c.height = conv.h;
    var ctx = c.getContext('2d');
    if (!ctx) return null;
    var img = ctx.createImageData(conv.w, conv.h);
    for (var i = 0; i < conv.data.length; i++) {
      var v = conv.data[i];
      if (!Number.isFinite(v)) v = 1.0;
      var b = Math.max(0, Math.min(255, Math.round(v * 255)));
      img.data[i * 4]     = b;
      img.data[i * 4 + 1] = b;
      img.data[i * 4 + 2] = b;
      img.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return c;
  }

  function _buildCurrentTrialFromGenerated(t, draw) {
    if (!t || !t.params) return null;
    var subCanvas = _floatArrToCanvas(t.conv);
    var fakeCell = {
      subCanvas:    subCanvas,
      _iq:          t.iq,
      ckBase:       { impId: t.params.iolId, pupil: t.params.pupilMm },
      pupil:        t.params.pupilMm,
      vergence:     t.params.defocusD,
      modeKey:      'base',
      letter:       {
        kind:        t.params.stimulusKind,
        // For ETDRS the rendering metadata travels on the stim object
        trueETDRSRow: t.stim && t.stim.trueETDRSRow,
        etdrsRowIndex: t.stim && t.stim.etdrsRowIndex
      }
    };

    // Per-stimulus AFC choices + slot logic
    var choices = t.candidateSet.slice();
    var trueAns = t.target;
    var slot = 0;

    // For 'letters' (EHONC 5-letter row) the matrix flow picks ONE slot per
    // trial. We mirror that : pick a random slot if the stim is a row.
    if (t.params.stimulusKind === 'letters'
        && t.iq && Array.isArray(t.iq.templatePsPerLetter)
        && t.iq.templatePsPerLetter.length === 5) {
      slot = Math.floor(((t.params.seed >>> 0) ^ 0x55) % 5);
      var trueRow = ['E', 'H', 'O', 'N', 'C'];
      trueAns = trueRow[slot];
    }
    // ETDRS — single-letter path (audit 2026-05-03).
    // Since the new etdrs pipeline renders one letter (nDisplayed=1), the
    // slot is always 0 and the true answer is the single letter the sampler
    // picked. The legacy 5-letter row path is preserved as a fallback for
    // any leftover trial generated by older code.
    if (t.params.stimulusKind === 'etdrs') {
      if (t.stim && Array.isArray(t.stim.trueLetters) && t.stim.trueLetters.length === 1) {
        slot = 0;
        trueAns = t.stim.trueLetters[0];
      } else if (t.stim && Array.isArray(t.stim.trueLetters) && t.stim.trueLetters.length === 5) {
        // Legacy 5-letter-row path (kept for backward compatibility with
        // sessions / test fixtures that still build full rows).
        slot = Math.floor(((t.params.seed >>> 0) ^ 0xAA) % 5);
        trueAns = t.stim.trueLetters[slot];
      } else if (typeof t.target === 'string' && t.target.length === 1) {
        // Sampler-side target (single letter) when stim.trueLetters not yet set.
        slot = 0;
        trueAns = t.target;
      }
    }

    var iq = t.iq || {};
    var pTrue = (iq.templatePsPerLetter && iq.templatePsPerLetter[slot] != null)
                  ? iq.templatePsPerLetter[slot] : NaN;
    var margin = (iq.templateMargins && iq.templateMargins[slot] != null)
                  ? iq.templateMargins[slot] : NaN;
    var topo = (iq.templateTopologyPerLetter && iq.templateTopologyPerLetter[slot] != null)
                ? iq.templateTopologyPerLetter[slot] : 1.0;

    return {
      stimulusKind: t.params.stimulusKind,
      nChoices:     t.nChoices,
      choices:      choices,
      cell:         fakeCell,
      slot:         slot,
      trueLetter:   trueAns,
      trueAnswer:   trueAns,
      iq:           iq,
      pTrue:            pTrue,
      margin:           margin,
      topologyError:    1 - topo,
      contrastReserve:  iq.contrastCap,
      phaseBad:         iq.phaseBad,
      ghostSharp:       iq.ghostSharp,
      ghostBroad:       iq.ghostBroad,
      recognitionScore: iq.recognitionScore,
      scoreFinal:       iq.score,
      scoreLegacy:      iq.scoreHeuristic,
      // Bench / sampler context
      vergence:    t.params.defocusD,
      pupil:       t.params.pupilMm,
      implantId:   t.params.iolId,
      logmar:      t.params.logmar,
      fcrit:       30 / Math.pow(10, t.params.logmar || 0),
      // Round 8.7 — sampler-specific metadata propagated to the row
      _source:           draw.source,
      _params:           t.params,                // for retest replay
      _benchmarkLabel:   t.params._benchmarkLabel    || null,
      _benchmarkCategory: t.params._benchmarkCategory || null,
      randomSeed:        t.params.seed >>> 0,
      displayedImageHash: t.displayedImageHash,    // FNV-1a quickHash
      psfHash:           t.psfHash,                // FNV-1a quickHash
      // Audit P3.5 — full SHA-256 (filled async ; benchmark/retest only).
      stimSha256:        t.stimSha256 || null,
      convSha256:        t.convSha256 || null,
      psfSha256:         t.psfSha256  || null,
      sha256Pending:     !!(t._sha256Promise && !t.stimSha256),
      // Audit P3.3 + P3.4 — propagate rendering audit fields onto the row.
      renderingPath:        t.renderingPath,
      requestedLogMAR:      t.requestedLogMAR,
      effectiveLogMAR:      t.effectiveLogMAR,
      requestedLetterPx:    t.requestedLetterPx,
      actualLetterPx:       t.actualLetterPx,
      sizeQuantizationError: t.sizeQuantizationError,
      letterSizeWarning:    t.letterSizeWarning,
      calibrationEligible:  t.calibrationEligible,
      // Audit 2026-05-02 (post-audit external pass 3) — propagate the
      // renderer/template provenance fields onto the trial. Without these,
      // appendResponse exports null on the smart-sampler path even though
      // they ARE computed in stimulusGenerator. Fallback chain : trial
      // attribute → iq attribute → stim attribute → null.
      templateMatchesStimulusRenderer:
            (t.templateMatchesStimulusRenderer === true
          || t.templateMatchesStimulusRenderer === false)
            ? t.templateMatchesStimulusRenderer
            : ((iq.templateMatchesStimulusRenderer === true
             || iq.templateMatchesStimulusRenderer === false)
              ? iq.templateMatchesStimulusRenderer : null),
      templateRenderingPath: t.templateRenderingPath
                          || iq.templateRenderingPath
                          || null,
      stimulusRenderingPath: t.stimulusRenderingPath
                          || iq.stimulusRenderingPath
                          || t.renderingPath
                          || null,
      rendererUsed:         t.rendererUsed
                          || iq.rendererUsed
                          || null,
      fontFamily:           t.fontFamily
                          || (t.stim && t.stim.fontFamily)
                          || null,
      optotypeGeometryVersion:
                            t.optotypeGeometryVersion
                          || (t.stim && t.stim.optotypeGeometryVersion)
                          || null,
      iqCalibrationEligible: iq.calibrationEligible !== false,
      // Audit P0.15 — toric / HOA correction status (already on t).
      toricRequested: t.toricRequested,
      toricApplied:   t.toricApplied,
      toricError:     t.toricError,
      hoaRequested:   t.hoaRequested,
      hoaApplied:     t.hoaApplied,
      hoaError:       t.hoaError,
      // Audit P3.4 — when the legacy renderer is used DURING a locked
      // calibration session, auto-flag technicalExclusion so the row is
      // dropped from all R/Q/U/E fits. The trial is still recorded for
      // diagnostics but never trains a model.
      technicalExclusion: (sessionLocked && t.calibrationEligible === false) || false,
      _generated:        true     // disambiguate from matrix cells
    };
  }

  function _samplerNextTrial() {
    if (typeof window === 'undefined') return null;
    if (!window.calibrationStimulusGenerator
     || !window.calibrationTrialSampler) {
      return null;
    }
    var lib;
    try { lib = window.calibrationStimulusGenerator.buildLibrary(); }
    catch (e) { return null; }
    if (!lib || !lib.corneas || !lib.corneas.length) return null;

    var history = loadAllResponses();
    var rModel = (typeof loadModel === 'function') ? loadModel() : null;

    // Round 8.7.E.2 — read the session-locked stim filter (frozen at
    // startSession). When a session is NOT in progress (rare path —
    // user calls _samplerNextTrial directly) we read the dropdown, but
    // during a session sessionStimFilter is the source of truth.
    var stimFilter = null;
    if (sessionLocked) {
      stimFilter = sessionStimFilter;   // null when "all" was chosen
    } else {
      try {
        var stimEl = document.getElementById('calStimFilter');
        var v = stimEl ? stimEl.value : null;
        if (v && v !== 'all') stimFilter = v;
      } catch (e) {}
    }

    // Audit 2026-05-02 (post-audit external pass 5) — in publication mode,
    // pass allowedStimulusKinds = ['sloan','etdrs'] as a hard whitelist.
    // The sampler honors it strictly (stratified, adaptive, benchmark all
    // filtered before any other logic). The legacy "sloan_or_etdrs" pseudo-
    // string filter that was silently ignored is no longer used.
    var samplerOpts = { stimulusKind: stimFilter };
    if (typeof isPublicationSessionRequested === 'function'
        && isPublicationSessionRequested()) {
      samplerOpts.allowedStimulusKinds = ['sloan', 'etdrs'];
      // Audit 2026-05-02 (post-audit external pass 6 — P1-2) — restrict
      // the retest pool to publication-grade rows belonging to THIS
      // examiner. Otherwise an old internal session could leak into the
      // publication dataset via the retest stream.
      samplerOpts.publicationRetest = true;
      samplerOpts.publicationExaminerId = (typeof getExaminerId === 'function')
                                            ? getExaminerId() : null;
      // If stimFilter was the pseudo "sloan_or_etdrs" sentinel, drop it
      // and let allowedStimulusKinds drive the choice.
      if (stimFilter === 'sloan_or_etdrs' || !stimFilter) {
        samplerOpts.stimulusKind = null;
      }
    }
    var draw;
    try {
      draw = window.calibrationTrialSampler.sampleNextParams(lib, history, rModel,
                                                              samplerOpts);
    } catch (e) { return null; }
    if (!draw) return null;

    var trial;
    try { trial = window.calibrationStimulusGenerator.generateTrial(draw.params); }
    catch (e) {
      if (typeof console !== 'undefined') console.warn('[smart sampler] generateTrial failed:', e);
      return null;
    }
    if (!trial) return null;
    // Audit P3.5 — for benchmark/retest trials, kick off SHA-256 in the
    // background. Hashes are attached to currentTrial when ready ; if the
    // user submits before completion, the row carries `sha256Pending=true`
    // and the hashes are filled in by appendResponse below.
    var needsFullHash = (draw.source === 'benchmark') || (draw.source === 'retest');
    if (needsFullHash
        && window.calibrationStimulusGenerator
        && window.calibrationStimulusGenerator.computeFullHashes) {
      try {
        trial._sha256Promise = window.calibrationStimulusGenerator
                                .computeFullHashes(trial)
                                .then(function (h) {
                                  trial.stimSha256 = h.stimSha256;
                                  trial.convSha256 = h.convSha256;
                                  trial.psfSha256  = h.psfSha256;
                                  return h;
                                })
                                .catch(function (e) {
                                  trial._sha256Error = (e && e.message) || String(e);
                                  return null;
                                });
      } catch (e) { /* non-fatal */ }
    }
    // Audit P3.4 — guard : in a locked calibration session the legacy
    // typographic renderer (DejaVu Sans path) is forbidden. We do NOT
    // skip the trial (the user still sees something) but we flag it so
    // it never feeds the training pipeline. The underlying flag is set
    // in _buildCurrentTrialFromGenerated below.
    if (sessionLocked && trial.calibrationEligible === false) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[calibration] trial flagged technicalExclusion : '
                   + 'renderingPath="' + trial.renderingPath + '" — legacy '
                   + 'typographic renderer is not allowed inside a locked '
                   + 'calibration session (audit P3.4).');
      }
    }
    return _buildCurrentTrialFromGenerated(trial, draw);
  }

  function nextTrial() {
    // Smart-sampler mode short-circuits the queue.
    // Round 8.7.E.2 — session counter governs the budget : when
    // sessionRemaining drops to 0 we end the session (auto-save + unlock).
    if (getCalSource() === 'sampler' && sessionLocked) {
      if (sessionRemaining <= 0) {
        // Budget exhausted — end the session like the matrix path does.
        _resetSessionLock();
        var totalSampler = loadAllResponses().length;
        var savedOkS = false;
        try { saveSessionToFile(); savedOkS = true; } catch (e) {}
        _showAreaMessage(
          '✓ Session complete.<br>' +
          '<span style="color:#94a3b8;">Total responses : ' + totalSampler + '</span><br><br>' +
          (savedOkS
            ? '<span style="color:#15803d;">💾 Safety-net JSON downloaded automatically.</span>'
            : '<span style="color:#dc2626;">⚠ Auto-download failed.</span>')
        );
        renderCalibrationTab();
        return;
      }
      // Audit 2026-05-03 — show a "Computing..." indicator BEFORE running
      // the (potentially slow) sampler. On hard configurations the PSF
      // convolution can take 10-30 s and without feedback the user thinks
      // the UI is frozen. Defer the actual compute via requestAnimationFrame
      // + setTimeout so the browser gets a chance to paint the indicator
      // before the synchronous compute starts.
      var indicatorId = _showComputingIndicator();
      var raf = (typeof window !== 'undefined' && window.requestAnimationFrame)
              ? window.requestAnimationFrame
              : function (cb) { return setTimeout(cb, 16); };
      raf(function () {
        setTimeout(function () {
          var built;
          try { built = _samplerNextTrial(); }
          catch (eSamp) {
            _clearComputingIndicator(indicatorId);
            _resetSessionLock();
            _showAreaMessage('⚠ Smart sampler error : ' + (eSamp && eSamp.message ? eSamp.message : eSamp));
            return;
          }
          _clearComputingIndicator(indicatorId);
          if (built) {
            sessionRemaining--;
            currentTrial = built;
            trialStartTs = performance.now();
            _renderCurrentTrial();
            return;
          }
          _resetSessionLock();
          _showAreaMessage('⚠ Smart sampler could not generate a trial. '
            + 'Make sure a cornea is loaded and at least one IOL is available.');
        }, 0);
      });
      return;
    }
    if (!trialQueue.length) {
      // End of matrix-cell session — also unlock.
      _resetSessionLock();
      // P3.2 — automatic JSON download at end of every session.
      // This is the canonical persistence layer (localStorage may be
      // wiped on protected-monolith reload due to Blob URL opaque origin).
      var total = loadAllResponses().length;
      var savedOk = false;
      try { saveSessionToFile(); savedOk = true; } catch (e) {}
      _showAreaMessage(
        '✓ Session complete.<br>' +
        '<span style="color:#94a3b8;">Total responses : ' + total + '</span><br><br>' +
        (savedOk
          ? '<span style="color:#15803d;">💾 Safety-net JSON downloaded automatically.</span><br>' +
            '<span style="color:#94a3b8;font-size:0.78em;margin-top:8px;display:inline-block;">' +
            'Check your Downloads folder. Keep the file ; you can re-import it next time via 📁 Load JSON.' +
            '</span>'
          : '<button id="calAutoSave" style="padding:8px 18px;background:#0f3460;color:#fff;border:none;border-radius:6px;font-size:0.9em;font-weight:600;cursor:pointer;">💾 Download safety-net JSON now</button><br>' +
            '<span style="color:#dc2626;font-size:0.78em;margin-top:8px;display:inline-block;">' +
            '⚠ Auto-download failed — click the button above to save manually.</span>')
      );
      var btn = document.getElementById('calAutoSave');
      if (btn) btn.addEventListener('click', saveSessionToFile);
      renderCalibrationTab();
      return;
    }
    currentTrial = trialQueue.shift();
    trialStartTs = performance.now();
    // Audit 2026-05-03 — also defer matrix-mode render via the indicator
    // path. Matrix trials are pre-built so usually fast, but the per-letter
    // crop + canvas extraction can still take 1-3 s on big strips.
    var indicatorIdM = _showComputingIndicator();
    var rafM = (typeof window !== 'undefined' && window.requestAnimationFrame)
             ? window.requestAnimationFrame
             : function (cb) { return setTimeout(cb, 16); };
    rafM(function () {
      setTimeout(function () {
        _clearComputingIndicator(indicatorIdM);
        try { _renderCurrentTrial(); }
        catch (eR) {
          _showAreaMessage('⚠ Render error : ' + (eR && eR.message ? eR.message : eR));
        }
      }, 0);
    });
  }

  function _renderCurrentTrial() {
    var area = document.getElementById('calTrialArea');
    if (!area || !currentTrial) return;
    area.innerHTML = '';

    var canvasContainer = document.createElement('div');
    canvasContainer.style.cssText = 'margin:0 auto 16px auto;display:flex;justify-content:center;';
    var canvas;
    var extractionPath = 'unknown';
    if (currentTrial.stimulusKind === 'letters' || currentTrial.stimulusKind === 'etdrs') {
      // Per-letter crop from the strip. For 'letters' (EHONC) we have
      // templateObs.regions ; for 'etdrs' we fall back to even split.
      canvas = _extractLetterCanvas(currentTrial.cell, currentTrial.slot);
      extractionPath = 'per_letter_crop';
    } else {
      // Single-letter / Landolt / Tumbling E : present whole sub-canvas
      canvas = _wholeCellCanvas(currentTrial.cell);
      extractionPath = 'whole_cell';
    }
    // Audit fix — NEVER show the whole row : that would let the examinee
    // see the 4 non-target letters and break the AFC isolation contract.
    // If _extractLetterCanvas returned null despite its 3 internal
    // fallbacks (regions → even-split → centred-min-slice), it means
    // subCanvas is truly absent or microscopic — log the diagnostic and
    // skip the trial as technicalExclusion.
    if (!canvas && (currentTrial.stimulusKind === 'letters' || currentTrial.stimulusKind === 'etdrs')) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[calibration] per-letter crop failed for slot ' + currentTrial.slot
                   + ' / kind=' + currentTrial.stimulusKind
                   + ' — trial will be marked technicalExclusion. Diagnostic :',
                   {
                     hasSubCanvas:   !!(currentTrial.cell && currentTrial.cell.subCanvas),
                     subCanvasW:     currentTrial.cell && currentTrial.cell.subCanvas && currentTrial.cell.subCanvas.width,
                     subCanvasH:     currentTrial.cell && currentTrial.cell.subCanvas && currentTrial.cell.subCanvas.height,
                     hasIq:          !!(currentTrial.cell && currentTrial.cell._iq),
                     hasTemplateObs: !!(currentTrial.cell && currentTrial.cell._iq && currentTrial.cell._iq.templateObs),
                     hasRegions:     !!(currentTrial.cell && currentTrial.cell._iq && currentTrial.cell._iq.templateObs && currentTrial.cell._iq.templateObs.regions),
                     slot:           currentTrial.slot
                   });
      }
      // canvas stays null → falls through to "Image not displayable" UI below.
      extractionPath = 'extraction_failed_isolated_required';
    }
    if (canvas) {
      canvas.style.cssText = 'width:180px;height:180px;border:1px solid #cbd5e1;background:white;';
      canvasContainer.appendChild(canvas);
    } else {
      // Last-resort message — keep it visible but actionable.
      canvasContainer.style.cssText += 'flex-direction:column;align-items:center;color:#dc2626;font-size:0.85em;';
      canvasContainer.innerHTML =
        '<div style="font-weight:600;margin-bottom:6px;">⚠ Image not displayable for this trial</div>' +
        '<div style="font-size:0.78em;color:#94a3b8;">extractionPath=' + extractionPath +
        ' · stim=' + (currentTrial.stimulusKind || '?') +
        ' · slot=' + currentTrial.slot + '</div>' +
        '<button id="calSkipBadTrial" style="margin-top:8px;padding:5px 12px;background:#dc2626;color:#fff;border:none;border-radius:4px;font-size:0.82em;cursor:pointer;">Skip this trial (mark technicalExclusion)</button>';
      // Hook the skip button after the area is appended.
      setTimeout(function () {
        var btn = document.getElementById('calSkipBadTrial');
        if (btn) btn.addEventListener('click', function () {
          if (currentTrial) {
            currentTrial.technicalExclusion = true;
            currentTrial.calibrationEligible = false;
            currentTrial._displayFailure = 'image_not_displayable';
          }
          // Skip → next trial without recording a response.
          currentTrial = null;
          setTimeout(nextTrial, 60);
        });
      }, 0);
    }
    area.appendChild(canvasContainer);

    // Stimulus-specific prompt — Round 8.7.E i18n
    var promptText;
    var btnLabels;
    var k = currentTrial.stimulusKind;
    if (k === 'letters')        promptText = _t('q1.letter');
    else if (k === 'etdrs')     promptText = _t('q1.sloan');
    else if (k === 'sloan')     promptText = _t('q1.sloan');
    else if (k === 'tumblingE') promptText = _t('q1.tumblingE');
    else if (k === 'landoltC')  promptText = _t('q1.landoltC');
    else                        promptText = _t('q1.default');
    btnLabels = currentTrial.choices;

    var prompt = document.createElement('div');
    prompt.setAttribute('data-cal-afc-prompt', '1');     // UI cleanup tag
    prompt.style.cssText = 'font-size:0.95em;margin-bottom:3px;color:#475569;font-weight:600;';
    prompt.textContent = promptText;
    area.appendChild(prompt);

    var subPrompt = document.createElement('div');
    subPrompt.setAttribute('data-cal-afc-subprompt', '1');   // UI cleanup tag
    subPrompt.style.cssText = 'font-size:0.74em;margin-bottom:6px;color:#94a3b8;';
    subPrompt.textContent = _t('q1.afcHint', { n: currentTrial.choices.length });
    area.appendChild(subPrompt);

    var btnRow = document.createElement('div');
    btnRow.setAttribute('data-cal-afc-row', '1');
    btnRow.style.cssText = 'display:flex;gap:8px;justify-content:center;flex-wrap:wrap;';
    btnLabels.forEach(function(L) {
      var btn = document.createElement('button');
      btn.textContent = L;
      // Round 8.7.E — compact buttons (44 px instead of 60)
      var sz = (L.length <= 2) ? 44 : 40;
      var fs = (L.length <= 2) ? '1.2em' : '0.85em';
      btn.style.cssText = 'min-width:' + sz + 'px;height:' + sz + 'px;padding:0 8px;font-size:' + fs + ';font-weight:600;background:#fff;border:2px solid #cbd5e1;border-radius:6px;cursor:pointer;color:#0f3460;';
      btn.addEventListener('mouseover', function() { btn.style.background = '#dbeafe'; btn.style.borderColor = '#0f3460'; });
      btn.addEventListener('mouseout',  function() { btn.style.background = '#fff'; btn.style.borderColor = '#cbd5e1'; });
      btn.addEventListener('click', function() { _recordResponse(L); });
      btnRow.appendChild(btn);
    });
    var dunno = document.createElement('button');
    dunno.textContent = _t('q1.dontKnow');
    dunno.style.cssText = 'padding:6px 12px;font-size:0.82em;background:#fff;border:1px solid #cbd5e1;border-radius:5px;cursor:pointer;color:#64748b;margin-left:10px;align-self:center;';
    dunno.addEventListener('click', function() { _recordResponse('?'); });
    btnRow.appendChild(dunno);
    area.appendChild(btnRow);

    // Trial context (helpful, not biasing — just stimulus type & total left)
    var counter = document.createElement('div');
    counter.setAttribute('data-cal-counter', '1');   // UI cleanup tag
    counter.style.cssText = 'margin-top:8px;font-size:0.74em;color:#94a3b8;';
    // Round 8.7.E.2 — show the locked-in filter when a session is running.
    var leftCount = (getCalSource() === 'sampler' && sessionLocked)
      ? sessionRemaining
      : trialQueue.length;
    var lockTag = (sessionLocked && sessionStimFilter)
      ? '   ·   🔒 ' + sessionStimFilterLabel
      : '';
    counter.textContent =
      _t('q1.trialsLeft') + ' ' + leftCount +
      '   ·   ' + _t('q1.stimulus') + ' ' + (k || 'letters') +
      '   ·   ' + (currentTrial.choices.length) + '-AFC'
      + lockTag;
    area.appendChild(counter);

    // Audit transparency — for the smart-sampler path, surface the actual
    // optical parameters drawn for this trial so the rater (and auditor)
    // can confirm that variability across trials really comes from the
    // implant + defocus + pupil sampling, and not from a stuck single
    // configuration. Hidden when params aren't available (matrix path).
    if (currentTrial._params && getCalSource() === 'sampler') {
      var p = currentTrial._params;
      var paramsBar = document.createElement('div');
      paramsBar.setAttribute('data-cal-counter', '1');   // share cleanup tag
      // Audit (2026-05-02) — color-code benchmark trials distinctly from
      // patient-specific trials so the examiner can immediately tell when
      // the optotype is rendered with the synthetic canonical reference
      // (perfect prolate + emmetropic monofocal) vs the loaded patient
      // cornea + sampled IOL. ~25 % of trials are benchmark by design,
      // for cross-examiner reproducibility (Cohen κ, ICC).
      var isBenchmark = !!(p._canonicalRef || (p.corneaId && /benchmark/i.test(p.corneaId))
                         || (p.corneaLabel && /benchmark/i.test(p.corneaLabel)));
      var barBg     = isBenchmark ? '#fef3c7' : '#f1f5f9';   // amber vs slate
      var barBorder = isBenchmark ? '#f59e0b' : '#e2e8f0';
      var barColor  = isBenchmark ? '#92400e' : '#64748b';
      paramsBar.style.cssText =
        'margin-top:4px;font-size:0.70em;color:' + barColor + ';'
        + 'font-family:monospace;background:' + barBg + ';'
        + 'border:1px solid ' + barBorder + ';border-radius:4px;'
        + 'padding:3px 8px;display:inline-block;';
      var iolStr     = (p.iolId === '_noiol') ? 'no IOL' : (p.iolLabel || p.iolId || '?');
      var corneaStr  = (p.corneaLabel || p.corneaId || '?');
      var defocStr   = Number.isFinite(p.defocusD) ? (p.defocusD >= 0 ? '+' : '') + p.defocusD.toFixed(2) + 'D' : '?';
      var pupilStr   = Number.isFinite(p.pupilMm) ? p.pupilMm.toFixed(1) + 'mm' : '?';
      var logmarStr  = Number.isFinite(p.logmar)  ? p.logmar.toFixed(2) + ' logMAR' : '?';
      var corrTags   = [];
      if (p.toricCorrection) corrTags.push('toric✓');
      if (p.hoaCorrection)   corrTags.push('HOA✓');
      var corrStr = corrTags.length ? ' · ' + corrTags.join(' ') : '';
      var prefix = isBenchmark ? '🎯 BENCHMARK · ' : '🔬 ';
      paramsBar.textContent =
        prefix + corneaStr
        + ' · ' + iolStr
        + ' · pupil ' + pupilStr
        + ' · defoc ' + defocStr
        + ' · ' + logmarStr
        + corrStr;
      area.appendChild(paramsBar);
      if (isBenchmark) {
        // Add a tiny helper line so the examiner understands what they
        // are seeing (canonical synthetic optics, not patient-specific).
        var help = document.createElement('div');
        help.setAttribute('data-cal-counter', '1');
        help.style.cssText =
          'margin-top:2px;font-size:0.65em;color:#92400e;'
          + 'font-style:italic;max-width:600px;';
        help.textContent =
          'Canonical reference image (perfect prolate cornea + emmetropic '
          + 'monofocal IOL, deterministic). Shown to ALL examiners for '
          + 'inter-rater reliability (Cohen κ, ICC). ~25% of trials.';
        area.appendChild(help);
      }
    }
  }

  /** Render the whole subCanvas for non-strip stimuli (single letter,
   *  Landolt, Tumbling E). */
  function _wholeCellCanvas(cell) {
    if (!cell.subCanvas) return null;
    var src = cell.subCanvas;
    var c = document.createElement('canvas');
    c.width = 240; c.height = 240;
    var ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    var srcAR = src.width / src.height;
    var dw, dh;
    if (srcAR > 1) { dw = c.width; dh = dw / srcAR; }
    else            { dh = c.height; dw = dh * srcAR; }
    var dx = (c.width - dw) / 2, dy = (c.height - dh) / 2;
    try {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(src, 0, 0, src.width, src.height, dx, dy, dw, dh);
    } catch (e) { return null; }
    return c;
  }

  function _recordResponse(response) {
    if (!currentTrial) return;
    var rt = performance.now() - trialStartTs;
    var trueAns = currentTrial.trueAnswer || currentTrial.trueLetter;
    // Build the row but DON'T persist yet — we still need the quality
    // rating (1-5) which the user provides on the next sub-screen.
    // Q-score features are extracted from the cell's iq object so we
    // can train a calibrated quality model later (option 3).
    // Audit 2026-05-02 (post-audit external pass 3) — robust iqRef
    // resolution. Matrix path puts iq at cell._iq, smart-sampler path
    // attaches it at currentTrial.iq directly. Try every known location.
    var iqRef =
         (currentTrial.cell && currentTrial.cell._iq)
      || currentTrial.iq
      || currentTrial._iq
      || {};
    var row = {
      id: Date.now().toString(36) + '_' + _sessionRndSuffix(4),
      ts: new Date().toISOString(),
      session: ensureSession(),
      // Audit round 1.1 + Round 8.1 — schema version stamps
      scoringVersion:        SCORING_VERSION,
      featureSchemaVersion:  FEATURE_SCHEMA_VERSION,
      observerVersion:       OBSERVER_VERSION,
      qualitySchemaVersion:  QUALITY_SCHEMA_VERSION,
      renderingVersion:      RENDERING_VERSION,
      protocolVersion:       PROTOCOL_VERSION,
      // Round 8.1 — trial source tag (benchmark | stratified | adaptive |
      // retest | control | manual). Defaults to 'manual' when the trial
      // is launched from the matrix-cell click ; the on-the-fly generator
      // (R8.2) will override this.
      trialSource:           currentTrial._source || 'manual',
      // Audit N.1 — stimulusKind is a hard requirement for downstream R/Q
      // scoring. If the matrix-cell path didn't tag it, we mark the row
      // as ineligible for calibration (still recorded for diagnostics).
      stimulusKind: currentTrial.stimulusKind || null,
      // Audit N.2 — strict nChoices : no silent fallback. If the matrix
      // path didn't carry it (legacy cells), derive from stimulusKind via
      // the canonical table ; if BOTH are missing, set NaN and mark the
      // row not calibration-eligible.
      nChoices: (function () {
        var n = currentTrial.nChoices;
        if (Number.isFinite(n) && n >= 2) return n;
        var sk = currentTrial.stimulusKind;
        if (sk && Object.prototype.hasOwnProperty.call(_STIMKIND_TO_NCHOICES, sk)) {
          return _STIMKIND_TO_NCHOICES[sk];
        }
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[calibration] row missing nChoices and stimulusKind unknown — '
                     + 'flagging calibrationEligible=false (audit N.2).');
        }
        return NaN;
      })(),
      vraie_lettre: currentTrial.trueLetter,
      trueAnswer: trueAns,
      response: response,
      correct: response === trueAns,
      dontKnow: response === '?',                    // audit P0-4 flag
      rt_ms: Math.round(rt),
      pTrue: currentTrial.pTrue,
      margin: currentTrial.margin,
      topologyError: currentTrial.topologyError,
      contrastReserve: currentTrial.contrastReserve,    // legacy alias (= contrastCap)
      phaseBad: currentTrial.phaseBad,
      ghostSharp: currentTrial.ghostSharp,
      ghostBroad: currentTrial.ghostBroad,
      recognitionScore: currentTrial.recognitionScore,
      // Audit round 1.2 — anti-leakage : keep heuristic and displayed
      // scores as separate columns. Training MUST use the heuristic ones,
      // not whatever was on screen at trial time (which can be calibrated).
      scoreHeuristic:               Number.isFinite(iqRef.scoreHeuristic) ? iqRef.scoreHeuristic : currentTrial.scoreFinal,
      scoreCalibratedAtTrial:       Number.isFinite(iqRef.scoreCalibrated) ? iqRef.scoreCalibrated : null,
      scoreDisplayedAtTrial:        Number.isFinite(iqRef.score) ? iqRef.score : currentTrial.scoreFinal,
      scoreSourceAtTrial:           iqRef.scoreSource || 'heuristic',
      // UX1 (audit 2026-05-06) — unified scoreStatus enum. The legacy
      // scoreSourceAtTrial column above is preserved for any downstream
      // consumer; scoreStatusAtTrial is the new authoritative provenance
      // column, with closed enum values defined in src/metrics/scoreStatus.js.
      scoreStatusAtTrial:           iqRef.scoreStatus
                                  || (window.scoreStatusHelpers
                                      ? window.scoreStatusHelpers.deriveFromIq(iqRef)
                                      : 'unknown'),
      scoreLegacy: currentTrial.scoreLegacy,
      // Legacy alias for backward-compatible CSV consumers — = scoreHeuristic
      scoreFinal: Number.isFinite(iqRef.scoreHeuristic) ? iqRef.scoreHeuristic : currentTrial.scoreFinal,
      vergence: currentTrial.vergence,
      pupil: currentTrial.pupil,
      implantId: currentTrial.implantId,
      logmar: currentTrial.logmar,
      fcrit: currentTrial.fcrit,
      // Round 8.7.E — surface the smart-sampler axes at row level so
      // CSV exports + breakdown widget can filter on them directly,
      // without having to dig into nested _params.
      corneaId:        (currentTrial._params && currentTrial._params.corneaId)        || null,
      toricCorrection: currentTrial._params ? !!currentTrial._params.toricCorrection : null,
      hoaCorrection:   currentTrial._params ? !!currentTrial._params.hoaCorrection   : null,
      // ── Q-score v1 + features for v2/v3 calibration ─────────────────
      qualityScoreHeuristic:           Number.isFinite(iqRef.qualityScoreHeuristic) ? iqRef.qualityScoreHeuristic : null,
      qualityScoreCalibratedAtTrial:   Number.isFinite(iqRef.qualityScoreCalibrated) ? iqRef.qualityScoreCalibrated : null,
      qualityScoreDisplayedAtTrial:    Number.isFinite(iqRef.qualityScore) ? iqRef.qualityScore : null,
      qualityScoreSourceAtTrial:       iqRef.qualityScoreSource || 'heuristic',
      // Legacy alias — = qualityScoreHeuristic (anti-leakage)
      qualityScore: Number.isFinite(iqRef.qualityScoreHeuristic) ? iqRef.qualityScoreHeuristic : (Number.isFinite(iqRef.qualityScore) ? iqRef.qualityScore : null),
      artifactCap:  Number.isFinite(iqRef.artifactCap)  ? iqRef.artifactCap  : null,
      contrastCap:  Number.isFinite(iqRef.contrastCap)  ? iqRef.contrastCap  : null,
      marginCap:    Number.isFinite(iqRef.marginCap)    ? iqRef.marginCap    : null,
      psfCropCap:   Number.isFinite(iqRef.psfCropCap)   ? iqRef.psfCropCap   : null,
      // ── Additional Q-score features (audit P1-§7 recommendation) ───
      // These are perceptually-relevant signals not redundant with caps.
      // Used by fitQualityRegression to predict the human 1-5 rating.
      inkLeakage:           Number.isFinite(iqRef.inkLeakage)            ? iqRef.inkLeakage            : null,
      bgInhomogeneity:      Number.isFinite(iqRef.bgInhomogeneity)       ? iqRef.bgInhomogeneity       : null,
      strokeInhomogeneity:  Number.isFinite(iqRef.strokeInhomogeneity)   ? iqRef.strokeInhomogeneity   : null,
      anisotropyExcess:     Number.isFinite(iqRef.anisotropyExcess)      ? iqRef.anisotropyExcess      : null,
      bgFarDispersion:      Number.isFinite(iqRef.bgFarDispersion)       ? iqRef.bgFarDispersion       : null,
      absoluteStrokeContrast: Number.isFinite(iqRef.absoluteStrokeContrast) ? iqRef.absoluteStrokeContrast : null,
      // Audit round 1.4 — cleaner regression feature than contrastCap
      contrastLogReserve:   Number.isFinite(iqRef.contrastLogReserve)    ? iqRef.contrastLogReserve    : null,
      contrastThresholdUsed:Number.isFinite(iqRef.contrastThresholdUsed) ? iqRef.contrastThresholdUsed : null,
      // Audit round 1 — additional Q-score features (sharpness etc.)
      sharpnessCap:         Number.isFinite(iqRef.sharpnessCap)          ? iqRef.sharpnessCap          : null,
      edgeRetention:        Number.isFinite(iqRef.edgeRetention)         ? iqRef.edgeRetention         : null,
      phaseGood:            Number.isFinite(iqRef.phaseGood)             ? iqRef.phaseGood             : null,
      templateMinMargin:    Number.isFinite(iqRef.templateMinMargin)     ? iqRef.templateMinMargin     : null,
      templateMeanMargin:   Number.isFinite(iqRef.templateMeanMargin)    ? iqRef.templateMeanMargin    : null,
      qualityRating: null,           // filled in by _askQualityRating()
      // ── Quality CAUSES — filled in by _askQualityCauses after a
      //    1-4 rating. Skipped for rating=5 (no defect to label).
      //    Round 2.2 audit refinement :
      //      primaryCause : single dominant cause (radio)
      //      cause* booleans : multi-select secondaries
      //    The two are independent so analysis can use either.
      //    LEGACY shape preserved for back-compat with v3..v5 consumers.
      primaryCause:      null,            // 'fuzzy'|'smear'|'contrast'|'ghost'|'halo'|'ambiguous'|'other'|null
      causeFuzzyEdges:   false,
      causeSmear:        false,
      causeContrastLow:  false,
      causeGhosting:     false,
      causeHalo:         false,
      causeAmbiguous:    false,
      causeOther:        false,
      // ─────────────────────────────────────────────────────────────────
      //  Round 8.1 — new v6 fields (PROTOCOL-Round-8 §7).
      //  All default to null until the new flow (R8.3) sets them.
      // ─────────────────────────────────────────────────────────────────
      // Q1 / Q2 — primary + forced choice
      primaryResponse:    response,         // raw spontaneous answer ('?' = DK)
      forcedChoice:       null,             // filled by _askForcedChoice() if DK
      correctPrimary:     response === trueAns,
      correctForced:      null,             // filled when forcedChoice provided
      abstained:          response === '?', // boolean — drives U-model target
      // Q3 — confidence on a 0-4 ordinal scale
      confidenceRating:   null,             // 0..4
      // Q4 — qualityRating already exists above ; we add the cQ target
      cQTarget:           null,             // = (qualityRating - 1) / 4
      // Q5A — failure mode (cognitive)
      failureMode:        null,             // see FAILURE_MODES taxonomy
      confusionCandidates: null,            // optional array of letters/orientations
      // Q5B — causes ranked (PROTOCOL §6 + §18)
      // Each entry: { rank: 1|2|3, cause: id from CAUSE_TAXONOMY, severity: 1..3, subtype: string|null }
      // primaryCause id MUST NOT appear in secondary entries (rank > 1).
      causesRanked:       null,             // null | array
      // Reproducibility / patent — image and PSF identity (Round 8.2 + 8.7).
      displayedImageHash: currentTrial.displayedImageHash || null,
      psfHash:            currentTrial.psfHash || null,
      randomSeed:         Number.isFinite(currentTrial.randomSeed) ? currentTrial.randomSeed : null,
      // Round 8.7.B — optional captured image (base64 PNG, downscaled).
      storedImages:       _captureTrialImages(currentTrial),
      // Round 8.7 — smart-sampler provenance.
      //   _source ∈ {benchmark, stratified, adaptive, retest, control, manual}
      //   _params is the full params object for retest replay
      //   _benchmarkLabel / _benchmarkCategory enable inter-rater grouping
      _params:            currentTrial._params      || null,
      _benchmarkLabel:    currentTrial._benchmarkLabel    || null,
      _benchmarkCategory: currentTrial._benchmarkCategory || null,
      // Audit P3.3 + P3.4 — rendering audit fields (forwarded from
      // generated trials ; null on legacy matrix-cell rows).
      renderingPath:        currentTrial.renderingPath        || null,
      requestedLogMAR:      Number.isFinite(currentTrial.requestedLogMAR)      ? currentTrial.requestedLogMAR      : null,
      effectiveLogMAR:      Number.isFinite(currentTrial.effectiveLogMAR)      ? currentTrial.effectiveLogMAR      : null,
      requestedLetterPx:    Number.isFinite(currentTrial.requestedLetterPx)    ? currentTrial.requestedLetterPx    : null,
      actualLetterPx:       Number.isFinite(currentTrial.actualLetterPx)       ? currentTrial.actualLetterPx       : null,
      sizeQuantizationError: Number.isFinite(currentTrial.sizeQuantizationError) ? currentTrial.sizeQuantizationError : null,
      letterSizeWarning:    currentTrial.letterSizeWarning    || null,
      // Audit 2026-05-02 (post-audit external pass 3) — full renderer/template
      // provenance fields exported at row level (not buried in _iq).
      // Resolution order : currentTrial → iqRef → null.
      templateMatchesStimulusRenderer: (function () {
        if (currentTrial.templateMatchesStimulusRenderer === true) return true;
        if (currentTrial.templateMatchesStimulusRenderer === false) return false;
        if (iqRef.templateMatchesStimulusRenderer === true) return true;
        if (iqRef.templateMatchesStimulusRenderer === false) return false;
        return null;
      })(),
      // Audit 2026-05-02 (post-audit external pass 4) — capture examiner ID,
      // session mode and build profile on every row, so cross-validation
      // grouped by examiner actually has data and the publication eligibility
      // filter can verify provenance.
      examinerId:           getExaminerId(),
      sessionMode:          _currentSessionMode(),
      buildProfileAtTrial:  (typeof window !== 'undefined' && window.APP_BUILD_PROFILE) || null,
      // Audit 2026-05-03 — environment metadata (display + viewing).
      // Captured per row from the calEnvMetaPanel (user-declared) plus
      // browser-detected fields (devicePixelRatio, screen size, UA).
      // Browsers cannot expose absolute screen luminance ; for
      // publication-grade collection these MUST be supplemented by an
      // external photometer + chinrest. See MEMO §8.
      env:                  (function () {
        try {
          var em = getEnvMetadata();
          return {
            screenDiagonalInches:    Number.isFinite(em.screenDiagonalInches)    ? em.screenDiagonalInches    : null,
            screenBrightnessPercent: Number.isFinite(em.screenBrightnessPercent) ? em.screenBrightnessPercent : null,
            viewingDistanceCm:       Number.isFinite(em.viewingDistanceCm)       ? em.viewingDistanceCm       : null,
            ambientLight:            em.ambientLight                              || null,
            screenModel:             em.screenModel                               || null,
            devicePixelRatio:        Number.isFinite(em.devicePixelRatio)        ? em.devicePixelRatio        : null,
            screenWidthCSS:          em.screenWidthCSS                            || null,
            screenHeightCSS:         em.screenHeightCSS                           || null,
            screenColorDepth:        em.screenColorDepth                          || null,
            userAgent:               em.userAgent                                 || null
          };
        } catch (eEnv) { return null; }
      })(),
      templateRenderingPath: currentTrial.templateRenderingPath
                          || iqRef.templateRenderingPath
                          || null,
      stimulusRenderingPath: currentTrial.stimulusRenderingPath
                          || iqRef.stimulusRenderingPath
                          || currentTrial.renderingPath
                          || iqRef.renderingPath
                          || null,
      rendererUsed:          currentTrial.rendererUsed
                          || iqRef.rendererUsed
                          || null,
      fontFamily:            currentTrial.fontFamily
                          || iqRef.fontFamily
                          || (currentTrial.cell && currentTrial.cell._stim && currentTrial.cell._stim.fontFamily)
                          || null,
      optotypeGeometryVersion: currentTrial.optotypeGeometryVersion
                          || iqRef.optotypeGeometryVersion
                          || (currentTrial.cell && currentTrial.cell._stim && currentTrial.cell._stim.optotypeGeometryVersion)
                          || null,
      // Audit P3.5 — full SHA-256 (filled async ; benchmark/retest only).
      stimSha256:        currentTrial.stimSha256 || null,
      convSha256:        currentTrial.convSha256 || null,
      psfSha256:         currentTrial.psfSha256  || null,
      // Audit P3.6 — canonical benchmark reference (null on patient trials).
      benchmarkCanonicalRef:     currentTrial.benchmarkCanonicalRef     || null,
      benchmarkCanonicalVersion: currentTrial.benchmarkCanonicalVersion || null,
      // Audit P0.15 — toric/HOA correction status.
      toricRequested: !!currentTrial.toricRequested,
      toricApplied:   !!currentTrial.toricApplied,
      toricError:     currentTrial.toricError || null,
      hoaRequested:   !!currentTrial.hoaRequested,
      hoaApplied:     !!currentTrial.hoaApplied,
      hoaError:       currentTrial.hoaError || null,
      // Audit N.1 + N.2 + A5.4 — calibrationEligible reflects ALL hard contracts:
      //   stimulusKind known, nChoices finite ≥ 2, renderingPath non-legacy,
      //   stimulus actually rendered, iq.calibrationEligible !== false.
      //   If any is false, downstream fits treat the row as informational
      //   only (never train on it).
      calibrationEligible: (function () {
        // Generated trials carry their own flag (P3.4 + A5.4).
        if (currentTrial.calibrationEligible === false) return false;
        // Audit A5.4 — also honour the iq-level eligibility (template
        // observer failure, missing nChoices in iq, etc.).
        // Audit 2026-05-02 (post-audit external pass 3) — iqRef must
        // resolve from cell._iq, currentTrial.iq, OR currentTrial._iq
        // (depending on path). Same lookup as the row builder above.
        if (iqRef.calibrationEligible === false) return false;
        if (currentTrial.iqCalibrationEligible === false) return false;
        // Audit 2026-05-02 (post-audit external pass 3) — hard gate on
        // the renderer/template match flag. A trial where the templates
        // were built with a different renderer than the stimulus must
        // NOT enter the model.
        if (iqRef.templateMatchesStimulusRenderer === false) return false;
        if (currentTrial.templateMatchesStimulusRenderer === false) return false;
        // Strict checks for both matrix-cell and generated rows.
        if (!currentTrial.stimulusKind) return false;
        var n = currentTrial.nChoices;
        if (!Number.isFinite(n) || n < 2) {
          // Try the canonical lookup before giving up.
          if (!Object.prototype.hasOwnProperty.call(_STIMKIND_TO_NCHOICES, currentTrial.stimulusKind)) {
            return false;
          }
        }
        return true;
      })(),
      iqMetricWarning: currentTrial.iqMetricWarning || null,
      // Audit A7.1 — explicit exclude-from-training flag for stimulus
      // kinds whose observer is not yet validated. The fit functions
      // honour this flag in addition to calibrationEligible /
      // technicalExclusion. Even a perfectly recorded landoltC_8afc_iso
      // trial is dropped from R/Q/U/E training while the observer is
      // tuned (audit A8.1).
      excludeFromTraining: _isStimKindExcludedFromTraining(currentTrial.stimulusKind),
      // Technical exclusion (e.g. stimulus_not_displayed) — separated from
      // perceptive failure, NEVER counted as recognition failure.
      // Audit N.1+N.2 — also auto-set if calibrationEligible is false in a
      // locked session (the row is recorded but never trains a model).
      technicalExclusion: (sessionLocked && currentTrial.calibrationEligible === false) || false
    };
    // Round 8.3 — new 6-step flow.
    //   Q1 done (this function).
    //   Q2 if Don't know → forced choice secondary, else skip to Q3.
    //   Q3 confidence 0..4
    //   Q4 quality rating 1..5  (existing function, slightly adapted)
    //   Q5A failure mode (cognitive) — only if needs explanation
    //   Q5B causes ranked (perceptive)  — only if needs explanation
    if (row.primaryResponse === '?') {
      _askForcedChoice(row);
    } else {
      _askConfidence(row);
    }
  }

  // ─────────────────────────────────────────────────────────────────
  //  Q2 — Forced choice secondary (only when Q1 was "Don't know")
  //
  //  Spec PROTOCOL §3 + §4 :
  //    "Même si vous êtes très incertain, quel est votre meilleur
  //     choix forcé ?"
  //    Same buttons as Q1 minus Don't know, plus a single
  //    "Stimulus not displayed / technical incident" escape that
  //    flags the trial as technicalExclusion (excluded from fits,
  //    NOT counted as a recognition failure).
  // ─────────────────────────────────────────────────────────────────
  function _askForcedChoice(pendingRow) {
    var area = document.getElementById('calTrialArea');
    if (!area) {
      // Headless / unexpected — skip to confidence with no forced choice.
      _askConfidence(pendingRow);
      return;
    }

    // Remove any prior AFC button row (Q1) so the prompt is unambiguous.
    Array.prototype.slice.call(area.querySelectorAll('[data-cal-afc-row]'))
      .forEach(function(n){ n.parentNode && n.parentNode.removeChild(n); });

    var controls = document.createElement('div');
    controls.setAttribute('data-cal-forced-row', '1');
    controls.style.cssText = 'margin-top:10px;text-align:center;';

    var prompt = document.createElement('div');
    prompt.style.cssText = 'font-size:0.9em;margin-bottom:3px;color:#475569;font-weight:600;';
    prompt.textContent = _t('q2.prompt');
    controls.appendChild(prompt);

    var subPrompt = document.createElement('div');
    subPrompt.style.cssText = 'font-size:0.74em;margin-bottom:6px;color:#94a3b8;';
    subPrompt.textContent = _t('q2.hint');
    controls.appendChild(subPrompt);

    var btnRow = document.createElement('div');
    btnRow.style.cssText = 'display:flex;gap:8px;justify-content:center;flex-wrap:wrap;';
    var trueAns = currentTrial.trueAnswer || currentTrial.trueLetter;
    var labels  = (currentTrial && currentTrial.choices) || [];
    labels.forEach(function (L) {
      var b = document.createElement('button');
      b.textContent = L;
      var sz = (L.length <= 2) ? 44 : 40;
      var fs = (L.length <= 2) ? '1.2em' : '0.85em';
      b.style.cssText = 'min-width:' + sz + 'px;height:' + sz + 'px;padding:0 8px;font-size:' + fs + ';font-weight:600;background:#fff;border:2px solid #fbbf24;border-radius:6px;cursor:pointer;color:#92400e;';
      b.addEventListener('mouseover', function() { b.style.background = '#fef3c7'; });
      b.addEventListener('mouseout',  function() { b.style.background = '#fff'; });
      b.addEventListener('click', function () {
        pendingRow.forcedChoice  = L;
        pendingRow.correctForced = (L === trueAns);
        _askConfidence(pendingRow);
      });
      btnRow.appendChild(b);
    });

    // Technical incident escape — excludes the trial entirely, NOT a
    // recognition failure. Spec PROTOCOL §4 (Q2 wording).
    var techBtn = document.createElement('button');
    techBtn.textContent = _t('q2.technical');
    techBtn.style.cssText = 'margin-left:10px;padding:6px 12px;font-size:0.78em;background:#fff;border:1px solid #cbd5e1;border-radius:5px;cursor:pointer;color:#64748b;';
    techBtn.addEventListener('click', function () {
      pendingRow.forcedChoice       = null;
      pendingRow.correctForced      = null;
      pendingRow.technicalExclusion = true;
      // Skip Q3..Q5 — finalize with the technical flag set ; the fit /
      // breakdown widget filters on technicalExclusion so this row will
      // show up under "dropped (technical)".
      appendResponse(pendingRow);
      currentTrial = null;
      setTimeout(nextTrial, 60);
    });
    btnRow.appendChild(techBtn);

    controls.appendChild(btnRow);
    area.appendChild(controls);
  }

  // ─────────────────────────────────────────────────────────────────
  //  Q3 — Confidence on a 0..4 ordinal scale
  //
  //  Spec PROTOCOL §4 :
  //    0 = aucune confiance · 1 = très faible · 2 = incertain
  //    3 = assez confiant   · 4 = très confiant
  //  Stored ordinally (no implicit interval assumption).
  // ─────────────────────────────────────────────────────────────────
  function _askConfidence(pendingRow) {
    var area = document.getElementById('calTrialArea');
    if (!area) {
      _askQualityRating(pendingRow);
      return;
    }
    // UI fix — clean up any previous Q3 confidence row (defensive against
    // double calls), Q2 forced-choice, and Q4 rating that would be stale.
    Array.prototype.slice.call(area.querySelectorAll(
      '[data-cal-confidence-row], [data-cal-forced-row], [data-cal-rating-row]'
    )).forEach(function (n) {
      if (n.parentNode) n.parentNode.removeChild(n);
    });

    var controls = document.createElement('div');
    controls.setAttribute('data-cal-confidence-row', '1');
    controls.style.cssText = 'margin-top:10px;text-align:center;';

    var prompt = document.createElement('div');
    prompt.style.cssText = 'font-size:0.9em;margin-bottom:3px;color:#475569;font-weight:600;';
    prompt.textContent = _t('q3.prompt');
    controls.appendChild(prompt);

    var subPrompt = document.createElement('div');
    subPrompt.style.cssText = 'font-size:0.72em;margin-bottom:6px;color:#94a3b8;';
    subPrompt.textContent = _t('q3.hint');
    controls.appendChild(subPrompt);

    var btnRow = document.createElement('div');
    btnRow.style.cssText = 'display:flex;gap:6px;justify-content:center;flex-wrap:wrap;';
    var labels = ['0', '1', '2', '3', '4'];
    var titles = _t('q3.titles');
    var colors = ['#dc2626', '#f97316', '#eab308', '#65a30d', '#15803d'];
    labels.forEach(function (lab, idx) {
      var b = document.createElement('button');
      b.textContent = lab;
      b.title = titles[idx];
      b.style.cssText = 'min-width:40px;height:40px;font-size:1.1em;font-weight:700;border:2px solid '
                      + colors[idx] + ';border-radius:6px;cursor:pointer;background:#fff;color:'
                      + colors[idx] + ';';
      b.addEventListener('mouseover', function() { b.style.background = colors[idx]; b.style.color = '#fff'; });
      b.addEventListener('mouseout',  function() { b.style.background = '#fff';      b.style.color = colors[idx]; });
      b.addEventListener('click', function () {
        pendingRow.confidenceRating = idx;
        _askQualityRating(pendingRow);
      });
      btnRow.appendChild(b);
    });
    controls.appendChild(btnRow);
    area.appendChild(controls);
  }

  // ─────────────────────────────────────────────────────────────────────
  //   Quality rating (1-5) — collected after every recognition response
  //   so we can train a calibrated quality model in parallel with
  //   readability. 1 = très mauvaise, 5 = excellente.
  // ─────────────────────────────────────────────────────────────────────
  function _askQualityRating(pendingRow) {
    var area = document.getElementById('calTrialArea');
    if (!area) {
      // Headless / unexpected path : finalize without rating.
      appendResponse(pendingRow);
      currentTrial = null;
      setTimeout(nextTrial, 80);
      return;
    }
    // UI fix — remove any previously rendered Q4 rating block (defensive,
    // covers the case where the user re-clicks a confidence button).
    // Also clean up Q3 confidence + Q2 forced-choice rows AND the AFC
    // question prompt + subprompt + counter that became stale once the
    // examinee answered. Without this, Q4 would render under the AFC
    // question and the rater would see two prompts at once.
    Array.prototype.slice.call(area.querySelectorAll(
      '[data-cal-rating-row], [data-cal-confidence-row], [data-cal-forced-row],'
      + '[data-cal-afc-prompt], [data-cal-afc-subprompt], [data-cal-counter]'
    )).forEach(function (n) {
      if (n.parentNode) n.parentNode.removeChild(n);
    });
    // Replace the AFC controls with the rating prompt, but keep the
    // letter image visible so the rater is judging the same stimulus.
    var controls = document.createElement('div');
    controls.setAttribute('data-cal-rating-row', '1');
    controls.style.cssText = 'margin-top:10px;text-align:center;';

    // Round 7.1.C — Auditor-aligned wording (2026-04-30, priority 5).
    //
    // The Q-model is defined as a quality FACTOR conditional on R :
    //   Q = R × C_Q, with C_Q ∈ [0, 1].
    //
    // For the calibration to match this definition, the rater must answer
    // "how clean / comfortable was this letter, GIVEN that you could
    // recognise it" — NOT "how high is the global quality of the image
    // including readability". Otherwise C_Q absorbs readability twice.
    //
    // Hence the explicit "assuming you could read it" framing below.
    var prompt = document.createElement('div');
    prompt.style.cssText = 'font-size:0.9em;margin-bottom:3px;color:#475569;font-weight:600;';
    prompt.textContent = _t('q4.prompt');
    controls.appendChild(prompt);

    var subPrompt = document.createElement('div');
    subPrompt.style.cssText = 'font-size:0.72em;margin-bottom:6px;color:#94a3b8;line-height:1.35;';
    subPrompt.innerHTML = _t('q4.hintHtml');
    controls.appendChild(subPrompt);

    var btnRow = document.createElement('div');
    btnRow.style.cssText = 'display:flex;gap:6px;justify-content:center;flex-wrap:wrap;';
    // Heat-map colour for ratings : red (1) → green (5).
    var ratingColors = ['#dc2626', '#f97316', '#eab308', '#65a30d', '#15803d'];
    var qTitles = _t('q4.titles');
    [1, 2, 3, 4, 5].forEach(function (rating) {
      var b = document.createElement('button');
      b.textContent = String(rating);
      b.title = qTitles[rating - 1];
      b.style.cssText = 'min-width:40px;height:40px;font-size:1.1em;font-weight:700;border:2px solid ' + ratingColors[rating - 1] + ';border-radius:6px;cursor:pointer;background:#fff;color:' + ratingColors[rating - 1] + ';';
      b.addEventListener('mouseover', function() { b.style.background = ratingColors[rating - 1]; b.style.color = '#fff'; });
      b.addEventListener('mouseout',  function() { b.style.background = '#fff'; b.style.color = ratingColors[rating - 1]; });
      b.addEventListener('click', function () {
        pendingRow.qualityRating = rating;
        // Round 8.3 — also store the C_Q target on a 0..1 scale.
        pendingRow.cQTarget = (rating - 1) / 4;
        // Round 8.3 routing — use the new failure-mode + ranked-causes
        // flow, which itself decides whether to skip the explanation
        // step (sample-positive case for facile/excellent trials).
        _routeAfterQualityRating(pendingRow);
      });
      btnRow.appendChild(b);
    });
    var skip = document.createElement('button');
    skip.textContent = _t('q4.skip');
    skip.style.cssText = 'padding:6px 12px;font-size:0.82em;background:#fff;border:1px solid #cbd5e1;border-radius:5px;cursor:pointer;color:#64748b;margin-left:10px;align-self:center;';
    skip.title = _t('q4.skip');
    skip.addEventListener('click', function () {
      pendingRow.qualityRating = null;
      appendResponse(pendingRow);
      currentTrial = null;
      setTimeout(nextTrial, 60);
    });
    btnRow.appendChild(skip);
    controls.appendChild(btnRow);

    // Append the controls (the letter image is already in `area`).
    // Remove any prior AFC button row to avoid double prompts.
    var prev = area.querySelector('[data-cal-afc-row]');
    if (prev) prev.remove();
    area.appendChild(controls);
  }

  // ─────────────────────────────────────────────────────────────────────
  //   Quality CAUSES (multi-select) — collected after a 1-4 rating
  //   to label which defects the rater perceived. These help :
  //     1. Validate the heuristic features (does ghostBroad rise when
  //        the rater checks "ghosting" ?)
  //     2. Build defect-specific Q sub-models in v4 calibration
  //     3. Provide interpretability ("Q=42 because of ghost + halo")
  // ─────────────────────────────────────────────────────────────────────
  function _askQualityCauses(pendingRow) {
    var area = document.getElementById('calTrialArea');
    if (!area) {
      // Headless fallback — save without causes
      appendResponse(pendingRow);
      currentTrial = null;
      setTimeout(nextTrial, 80);
      return;
    }
    // Remove the rating buttons so only the cause UI is visible
    var prev = area.querySelector('[data-cal-rating-row]');
    if (prev) prev.remove();
    var prev2 = area.querySelector('[data-cal-cause-row]');
    if (prev2) prev2.remove();

    var controls = document.createElement('div');
    controls.setAttribute('data-cal-cause-row', '1');
    controls.style.cssText = 'margin-top:10px;text-align:center;';

    var prompt = document.createElement('div');
    prompt.style.cssText = 'font-size:0.95em;margin-bottom:4px;color:#475569;';
    prompt.textContent = 'Cause principale du défaut perçu ?';
    controls.appendChild(prompt);

    var subPrompt = document.createElement('div');
    subPrompt.style.cssText = 'font-size:0.74em;margin-bottom:10px;color:#94a3b8;';
    subPrompt.textContent = 'Une seule (radio). Cause(s) secondaire(s) ci-dessous.';
    controls.appendChild(subPrompt);

    // Cause definitions shared between primary radio + secondary checkboxes
    var CAUSES = [
      { key: 'fuzzy',      field: 'causeFuzzyEdges',  label: 'Bords flous',      hint: 'Lettre nette mais bords adoucis / pas de tranchants' },
      { key: 'smear',      field: 'causeSmear',       label: 'Smear',            hint: 'Bavure ou traînée le long des traits' },
      { key: 'contrast',   field: 'causeContrastLow', label: 'Contraste réduit', hint: 'Lettre fade / grisée / peu marquée' },
      { key: 'ghost',      field: 'causeGhosting',    label: 'Ghosting',         hint: 'Dédoublement, image fantôme décalée' },
      { key: 'halo',       field: 'causeHalo',        label: 'Halo',             hint: 'Lueur diffuse autour des traits' },
      { key: 'ambiguous',  field: 'causeAmbiguous',   label: 'Ambigu',           hint: 'Pas de cause unique identifiable' },
      { key: 'other',      field: 'causeOther',       label: 'Autre',            hint: 'Défaut non listé' }
    ];

    // ── Primary cause (radio buttons) ────────────────────────────────
    var primGrid = document.createElement('div');
    primGrid.style.cssText = 'display:flex;gap:6px;justify-content:center;flex-wrap:wrap;margin-bottom:14px;';
    var radioName = 'cal-primary-' + Date.now();
    CAUSES.forEach(function (cause) {
      var lbl = document.createElement('label');
      lbl.style.cssText = 'display:flex;align-items:center;gap:5px;padding:6px 10px;'
        + 'background:#fff;border:2px solid #cbd5e1;border-radius:6px;'
        + 'font-size:0.84em;cursor:pointer;user-select:none;color:#0f3460;'
        + 'transition:all 0.12s;';
      lbl.title = cause.hint;
      var rb = document.createElement('input');
      rb.type = 'radio';
      rb.name = radioName;
      rb.value = cause.key;
      rb.style.cursor = 'pointer';
      rb.addEventListener('change', function () {
        // Visual update : highlight selected radio, reset others
        primGrid.querySelectorAll('label').forEach(function (l) {
          l.style.background = '#fff';
          l.style.borderColor = '#cbd5e1';
        });
        lbl.style.background = '#dcfce7';
        lbl.style.borderColor = '#15803d';
        pendingRow.primaryCause = cause.key;
      });
      lbl.appendChild(rb);
      var span = document.createElement('span');
      span.textContent = cause.label;
      lbl.appendChild(span);
      primGrid.appendChild(lbl);
    });
    controls.appendChild(primGrid);

    // ── Secondary causes (checkboxes, multi-select) ──────────────────
    var sec = document.createElement('div');
    sec.style.cssText = 'font-size:0.84em;color:#475569;margin-bottom:6px;';
    sec.textContent = 'Causes secondaires éventuelles :';
    controls.appendChild(sec);

    var grid = document.createElement('div');
    grid.style.cssText = 'display:flex;gap:6px;justify-content:center;flex-wrap:wrap;margin-bottom:14px;';
    var checkboxes = {};
    // Skip 'ambiguous' and 'other' from secondary checkboxes (only meaningful as primary)
    CAUSES.filter(function (c) { return c.key !== 'ambiguous' && c.key !== 'other'; }).forEach(function (cause) {
      var lbl = document.createElement('label');
      lbl.style.cssText = 'display:flex;align-items:center;gap:5px;padding:5px 9px;'
        + 'background:#fff;border:2px solid #cbd5e1;border-radius:6px;'
        + 'font-size:0.82em;cursor:pointer;user-select:none;color:#0f3460;'
        + 'transition:all 0.12s;';
      lbl.title = cause.hint;
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.style.cursor = 'pointer';
      cb.addEventListener('change', function () {
        if (cb.checked) {
          lbl.style.background = '#dbeafe';
          lbl.style.borderColor = '#0f3460';
        } else {
          lbl.style.background = '#fff';
          lbl.style.borderColor = '#cbd5e1';
        }
      });
      lbl.appendChild(cb);
      var span = document.createElement('span');
      span.textContent = cause.label;
      lbl.appendChild(span);
      grid.appendChild(lbl);
      checkboxes[cause.field] = cb;
    });
    controls.appendChild(grid);

    var btnRow = document.createElement('div');
    btnRow.style.cssText = 'display:flex;gap:10px;justify-content:center;';

    var validate = document.createElement('button');
    validate.textContent = '✓ Valider';
    validate.style.cssText = 'padding:8px 18px;font-size:0.92em;font-weight:600;'
      + 'background:#0f3460;color:#fff;border:none;border-radius:6px;cursor:pointer;';
    validate.addEventListener('click', function () {
      Object.keys(checkboxes).forEach(function (field) {
        pendingRow[field] = !!checkboxes[field].checked;
      });
      // primaryCause already set by radio change handler. Mirror primary
      // into the corresponding secondary boolean for analysis convenience.
      if (pendingRow.primaryCause) {
        var primDef = CAUSES.filter(function (c) { return c.key === pendingRow.primaryCause; })[0];
        if (primDef && primDef.field) pendingRow[primDef.field] = true;
      }
      appendResponse(pendingRow);
      currentTrial = null;
      setTimeout(nextTrial, 60);
    });
    btnRow.appendChild(validate);

    var skip = document.createElement('button');
    skip.textContent = 'Skip';
    skip.style.cssText = 'padding:8px 14px;font-size:0.9em;background:#fff;'
      + 'border:1px solid #cbd5e1;border-radius:6px;cursor:pointer;color:#64748b;';
    skip.title = 'Pas de cause identifiée — toutes restent par défaut';
    skip.addEventListener('click', function () {
      appendResponse(pendingRow);
      currentTrial = null;
      setTimeout(nextTrial, 60);
    });
    btnRow.appendChild(skip);

    controls.appendChild(btnRow);
    area.appendChild(controls);
  }

  // ─────────────────────────────────────────────────────────────────
  //  Round 8.3 — explanation-step routing
  //
  //  Spec PROTOCOL §5 — when to ask for an explanation :
  //    100 % : DK / incorrectForced / confidence ≤ 1 / Q ≤ 2
  //     30 % : confidence == 2  OR  Q == 3
  //   5–10 % : confidence high AND Q high (positive sample)
  //
  //  The positive sample is critical : without it the model only sees
  //  negative-cause labels and can't distinguish "no degradation".
  // ─────────────────────────────────────────────────────────────────
  function _shouldAskExplanation(pendingRow) {
    var dk     = pendingRow.primaryResponse === '?' || pendingRow.abstained === true;
    var wrong  = pendingRow.correctForced === false
              || (pendingRow.correctForced == null && pendingRow.correctPrimary === false);
    var conf   = Number.isFinite(pendingRow.confidenceRating) ? pendingRow.confidenceRating : null;
    var q      = Number.isFinite(pendingRow.qualityRating)    ? pendingRow.qualityRating    : null;

    if (dk)                                  return true;          // 100 %
    if (wrong)                               return true;          // 100 %
    if (conf != null && conf <= 1)           return true;          // 100 %
    if (q != null && q <= 2)                 return true;          // 100 %
    if ((conf != null && conf === 2) ||
        (q != null && q === 3))              return _sessionRnd() < 0.30;
    // Sample-positive : a slice of the easy/excellent trials so the
    // E-model knows what "no defect" looks like.
    return _sessionRnd() < 0.07;
  }

  function _routeAfterQualityRating(pendingRow) {
    // Audit diagnostic — surface the routing decision so we can trace
    // a stuck trial back to a specific phase transition.
    if (typeof console !== 'undefined' && console.info) {
      console.info('[calibration:flow] Q4 done — q=' + pendingRow.qualityRating
        + ' primary=' + pendingRow.primaryResponse
        + ' correct=' + pendingRow.correctPrimary
        + ' → routing decision pending');
    }
    if (_shouldAskExplanation(pendingRow)) {
      if (typeof console !== 'undefined' && console.info) {
        console.info('[calibration:flow] → Q5A failureMode panel will be shown');
      }
      // Audit P1 — flag the row as "explanation required". The cause
      // panel uses this flag to make primaryCause mandatory and hide the
      // skip button. Set TRUE only for the deterministic 100 % branches
      // (DK, wrong, conf ≤ 1, Q ≤ 2) — the stochastic branches stay
      // optional ("explanation requested but not strictly required").
      var dk     = pendingRow.primaryResponse === '?' || pendingRow.abstained === true;
      var wrong  = pendingRow.correctForced === false
                || (pendingRow.correctForced == null && pendingRow.correctPrimary === false);
      var conf   = Number.isFinite(pendingRow.confidenceRating) ? pendingRow.confidenceRating : null;
      var q      = Number.isFinite(pendingRow.qualityRating)    ? pendingRow.qualityRating    : null;
      pendingRow.explanationRequired = dk || wrong
                                    || (conf != null && conf <= 1)
                                    || (q != null && q <= 2);
      _askFailureMode(pendingRow);
    } else {
      // Skip Q5 — facile / excellent trial (positive sample skipped).
      if (typeof console !== 'undefined' && console.info) {
        console.info('[calibration:flow] → skip Q5 (facile/excellent), advance to next trial');
      }
      appendResponse(pendingRow);
      currentTrial = null;
      setTimeout(nextTrial, 60);
    }
  }

  // ─────────────────────────────────────────────────────────────────
  //  Q5A — Failure mode (cognitive)
  //
  //  Spec PROTOCOL §4 Q5A — six exclusive options describing what
  //  happened cognitively (NOT visual causes ; those come at Q5B).
  // ─────────────────────────────────────────────────────────────────
  function _askFailureMode(pendingRow) {
    var area = document.getElementById('calTrialArea');
    if (!area) {
      appendResponse(pendingRow);
      currentTrial = null;
      setTimeout(nextTrial, 80);
      return;
    }
    // UI fix — clean up any previous Q5A failure-mode block (defensive
    // against double calls), the Q4 rating row, and the Q5B causes row
    // if a stale one is hanging around.
    Array.prototype.slice.call(area.querySelectorAll(
      '[data-cal-failuremode-row], [data-cal-rating-row], [data-cal-causes-row]'
    )).forEach(function (n) {
      if (n.parentNode) n.parentNode.removeChild(n);
    });

    var controls = document.createElement('div');
    controls.setAttribute('data-cal-failuremode-row', '1');
    controls.style.cssText = 'margin-top:10px;text-align:center;';

    var prompt = document.createElement('div');
    prompt.style.cssText = 'font-size:0.9em;margin-bottom:3px;color:#475569;font-weight:600;';
    prompt.textContent = pendingRow.primaryResponse === '?'
      ? _t('q5a.promptDk')
      : _t('q5a.promptOther');
    controls.appendChild(prompt);

    var subPrompt = document.createElement('div');
    subPrompt.style.cssText = 'font-size:0.72em;margin-bottom:6px;color:#94a3b8;';
    subPrompt.textContent = _t('q5a.hint');
    controls.appendChild(subPrompt);

    var grid = document.createElement('div');
    grid.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:6px;max-width:680px;margin:0 auto;';
    FAILURE_MODES.forEach(function (fm) {
      var b = document.createElement('button');
      b.textContent = _t('fm.' + fm.id);
      b.style.cssText = 'padding:6px 10px;font-size:0.82em;background:#fff;border:2px solid #cbd5e1;'
                      + 'border-radius:5px;cursor:pointer;color:#0f3460;text-align:left;';
      b.addEventListener('mouseover', function() { b.style.background = '#dbeafe'; b.style.borderColor = '#0f3460'; });
      b.addEventListener('mouseout',  function() { b.style.background = '#fff';    b.style.borderColor = '#cbd5e1'; });
      b.addEventListener('click', function () {
        pendingRow.failureMode = fm.id;
        // technical_or_attention → no visual cause to label, finalize.
        // Audit P0.2 : auto-set technicalExclusion so the row is filtered
        // out of all R/Q/U/E fits and CV downstream.
        if (fm.id === 'technical_or_attention') {
          pendingRow.technicalExclusion = true;
          appendResponse(pendingRow);
          currentTrial = null;
          setTimeout(nextTrial, 60);
        } else if (fm.id === 'no_failure') {
          // Audit P1 — explicit "OK" sample : no visual defect to label.
          // Auto-set primaryCause = no_defect with severity 0, then finalize.
          pendingRow.primaryCause       = 'no_defect';
          pendingRow.primaryCauseSeverity = 0;
          pendingRow.causesRanked       = [{ rank: 1, cause: 'no_defect', severity: 0, subtype: null }];
          appendResponse(pendingRow);
          currentTrial = null;
          setTimeout(nextTrial, 60);
        } else {
          _askCausesRanked(pendingRow);
        }
      });
      grid.appendChild(b);
    });
    controls.appendChild(grid);
    area.appendChild(controls);
  }

  // ─────────────────────────────────────────────────────────────────
  //  Q5B — Causes ranked (perceptive)
  //
  //  Spec PROTOCOL §4 Q5B + §6 (taxonomy) + §18 (anti-redundancy):
  //    • primaryCause  — single radio choice in CAUSE_TAXONOMY
  //    • secondary 1-2 — multi-checkbox, MUST exclude primary
  //    • severity 1-3 per chosen cause
  //  Stored as:
  //    causesRanked: [
  //      { rank:1, cause:'ghost_sharp',         severity:3, subtype:null },
  //      { rank:2, cause:'topology_ambiguity',  severity:2, subtype:null },
  //      { rank:3, cause:'contrast_low',        severity:1, subtype:null }
  //    ]
  // ─────────────────────────────────────────────────────────────────
  function _askCausesRanked(pendingRow) {
    var area = document.getElementById('calTrialArea');
    if (!area) {
      appendResponse(pendingRow);
      currentTrial = null;
      setTimeout(nextTrial, 80);
      return;
    }
    // UI fix — clean up Q5A failure-mode AND any stale Q5B causes row.
    Array.prototype.slice.call(area.querySelectorAll(
      '[data-cal-failuremode-row], [data-cal-causes-row]'
    )).forEach(function (n) {
      if (n.parentNode) n.parentNode.removeChild(n);
    });

    var controls = document.createElement('div');
    controls.setAttribute('data-cal-causes-row', '1');
    controls.style.cssText = 'margin-top:6px;text-align:center;position:relative;';

    // UX fix — header row : prompt + hint + Done button, all sticky at the
    // top so the user can validate without scrolling down through the
    // 11 cause options. The Done button + skip live in topActionRow ;
    // they share the same controlling logic as the bottom row (which
    // is removed in this layout).
    var topHeader = document.createElement('div');
    topHeader.style.cssText = 'position:sticky;top:0;z-index:10;background:linear-gradient(to bottom,#fff 80%,rgba(255,255,255,0));padding-bottom:6px;';
    var prompt = document.createElement('div');
    prompt.style.cssText = 'font-size:0.88em;margin-bottom:1px;color:#475569;font-weight:600;';
    prompt.textContent = _t('q5b.prompt');
    topHeader.appendChild(prompt);

    var subPrompt = document.createElement('div');
    subPrompt.style.cssText = 'font-size:0.7em;margin-bottom:3px;color:#94a3b8;';
    subPrompt.textContent = _t('q5b.hint');
    topHeader.appendChild(subPrompt);

    // Top action row : Done button visible from the start.
    var topActionRow = document.createElement('div');
    topActionRow.style.cssText = 'display:flex;gap:10px;justify-content:center;margin:4px 0;';
    var topDoneBtn = document.createElement('button');
    topDoneBtn.textContent = _t('q5b.done');
    topDoneBtn.style.cssText = 'padding:5px 14px;font-size:0.86em;background:#0f3460;color:#fff;border:none;border-radius:5px;cursor:pointer;font-weight:600;';
    topActionRow.appendChild(topDoneBtn);
    var topSkipBtn = document.createElement('button');
    topSkipBtn.textContent = _t('q5b.skip');
    topSkipBtn.style.cssText = 'padding:5px 12px;font-size:0.80em;background:#fff;border:1px solid #cbd5e1;border-radius:5px;cursor:pointer;color:#64748b;';
    topActionRow.appendChild(topSkipBtn);
    topHeader.appendChild(topActionRow);

    controls.appendChild(topHeader);

    // Layout : two columns. Left = primary radio. Right = secondary checkboxes (live-filtered).
    var twoCols = document.createElement('div');
    twoCols.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:10px;max-width:780px;margin:0 auto 4px;text-align:left;';

    var leftCol  = document.createElement('div');
    var rightCol = document.createElement('div');
    leftCol.innerHTML  = '<div style="font-weight:600;color:#0f3460;margin-bottom:1px;font-size:0.82em;">' + _t('q5b.colPrimary') + '</div>';
    rightCol.innerHTML = '<div style="font-weight:600;color:#0f3460;margin-bottom:1px;font-size:0.82em;">' + _t('q5b.colSecondary') + '</div>';

    var radioName = 'cal-primary-cause-' + Date.now();
    var primarySelected = null;
    var secondarySelected = {};   // id → { checkbox, severity }
    // Audit P1 — track explicit click order for secondary causes
    // (the previous implementation relied on Object.keys() insertion
    // order, which is engine-dependent and methodologically fragile).
    var secondaryOrder = [];

    var radioElements = {};
    var checkboxElements = {};

    // Audit P1 — explanationRequired ⇒ primaryCause mandatory.
    // The 'skip' button is hidden and 'done' stays disabled until a
    // primary cause is selected. Other paths (technical_or_attention,
    // no_failure) bypass this panel entirely upstream in _askFailureMode.
    var explanationRequired = !!(pendingRow && pendingRow.explanationRequired);

    // Forward declarations — set after the controls below are created.
    var doneBtnRef = null;
    var skipBtnRef = null;
    var otherTextWrapRef = null;
    function _refreshGate() {
      if (otherTextWrapRef) {
        var needsOther = (primarySelected === 'other')
                       || (secondaryOrder.indexOf('other') >= 0);
        otherTextWrapRef.style.display = needsOther ? 'block' : 'none';
      }
      var disabled = explanationRequired && !primarySelected;
      if (doneBtnRef) {
        doneBtnRef.disabled = disabled;
        doneBtnRef.style.opacity = disabled ? '0.55' : '1';
        doneBtnRef.style.cursor  = disabled ? 'not-allowed' : 'pointer';
      }
      // UX fix — sync the top action row state too.
      if (typeof topDoneBtn !== 'undefined' && topDoneBtn) {
        topDoneBtn.disabled = disabled;
        topDoneBtn.style.opacity = disabled ? '0.55' : '1';
        topDoneBtn.style.cursor  = disabled ? 'not-allowed' : 'pointer';
      }
      if (typeof topSkipBtn !== 'undefined' && topSkipBtn) {
        topSkipBtn.style.display = explanationRequired ? 'none' : 'inline-block';
      }
    }

    CAUSE_TAXONOMY.forEach(function (c) {
      // Round 8.7.E — i18n via _t('cause.id') + _t('def.id')
      var lab = _t('cause.' + c.id);
      var def = _t('def.' + c.id);
      // Left — primary radio (compact : single-line label, definition
      // available as tooltip via title attribute — saves ~50% vertical space)
      var lblP = document.createElement('label');
      lblP.style.cssText = 'display:flex;align-items:center;gap:6px;padding:2px 6px;'
                         + 'background:#fff;border:1px solid #e5e7eb;border-radius:4px;'
                         + 'font-size:0.78em;line-height:1.25;cursor:pointer;margin-bottom:1px;';
      lblP.title = lab + ' — ' + def;
      var rb = document.createElement('input');
      rb.type = 'radio';
      rb.name = radioName;
      rb.value = c.id;
      lblP.appendChild(rb);
      var spanP = document.createElement('span');
      spanP.innerHTML = '<b>' + lab + '</b>';
      lblP.appendChild(spanP);
      leftCol.appendChild(lblP);
      radioElements[c.id] = rb;

      rb.addEventListener('change', function () {
        if (rb.checked) {
          primarySelected = c.id;
          // Disable+uncheck the same id in secondaries
          if (checkboxElements[c.id]) {
            checkboxElements[c.id].cb.checked = false;
            checkboxElements[c.id].cb.disabled = true;
            delete secondarySelected[c.id];
            // Keep secondaryOrder in sync (audit P1)
            secondaryOrder = secondaryOrder.filter(function (x) { return x !== c.id; });
            checkboxElements[c.id].label.style.opacity = 0.4;
          }
          // Re-enable previously primary (if any)
          Object.keys(checkboxElements).forEach(function (id) {
            if (id !== c.id) {
              checkboxElements[id].cb.disabled = (Object.keys(secondarySelected).length >= 2 && !checkboxElements[id].cb.checked);
              checkboxElements[id].label.style.opacity = checkboxElements[id].cb.disabled ? 0.4 : 1.0;
            }
          });
        }
        _refreshGate();
      });

      // Right — secondary checkbox + severity slider (compact)
      var lblS = document.createElement('label');
      lblS.style.cssText = 'display:flex;align-items:center;gap:6px;padding:2px 6px;'
                         + 'background:#fff;border:1px solid #e5e7eb;border-radius:4px;'
                         + 'font-size:0.78em;line-height:1.25;cursor:pointer;margin-bottom:1px;transition:opacity 0.15s;';
      lblS.title = lab + ' — ' + def;
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = c.id;
      lblS.appendChild(cb);
      var spanS = document.createElement('span');
      spanS.style.flex = '1';
      spanS.innerHTML = '<b>' + lab + '</b>';
      var sevWrap = document.createElement('span');
      sevWrap.style.cssText = 'display:none;margin-left:6px;font-size:0.78em;color:#475569;';
      sevWrap.innerHTML = ' ' + _t('q5b.severity') + ' ';
      var sevSel = document.createElement('select');
      sevSel.style.cssText = 'padding:1px 4px;font-size:0.85em;';
      sevSel.innerHTML = '<option value="1">1</option><option value="2" selected>2</option><option value="3">3</option>';
      sevWrap.appendChild(sevSel);
      spanS.appendChild(sevWrap);
      lblS.appendChild(spanS);
      rightCol.appendChild(lblS);
      checkboxElements[c.id] = { cb: cb, label: lblS, sev: sevSel, sevWrap: sevWrap };

      cb.addEventListener('change', function () {
        if (cb.checked) {
          if (Object.keys(secondarySelected).length >= 2) {
            cb.checked = false;
            return;
          }
          secondarySelected[c.id] = { sev: sevSel };
          // Audit P1 — record click order explicitly.
          if (secondaryOrder.indexOf(c.id) < 0) secondaryOrder.push(c.id);
          sevWrap.style.display = 'inline';
          // If ≥2 secondaries selected, disable the rest.
          if (Object.keys(secondarySelected).length >= 2) {
            Object.keys(checkboxElements).forEach(function (id) {
              if (!secondarySelected[id] && id !== primarySelected) {
                checkboxElements[id].cb.disabled = true;
                checkboxElements[id].label.style.opacity = 0.4;
              }
            });
          }
        } else {
          delete secondarySelected[c.id];
          // Audit P1 — keep secondaryOrder in sync.
          secondaryOrder = secondaryOrder.filter(function (x) { return x !== c.id; });
          sevWrap.style.display = 'none';
          // Re-enable everyone (except primary) since we now have <2.
          Object.keys(checkboxElements).forEach(function (id) {
            if (id !== primarySelected) {
              checkboxElements[id].cb.disabled = false;
              checkboxElements[id].label.style.opacity = 1.0;
            }
          });
        }
        _refreshGate();
      });
    });

    twoCols.appendChild(leftCol);
    twoCols.appendChild(rightCol);
    controls.appendChild(twoCols);

    // Primary severity
    var primSevLine = document.createElement('div');
    primSevLine.style.cssText = 'margin:3px 0;font-size:0.8em;color:#475569;';
    primSevLine.innerHTML = _t('q5b.primarySev');
    var primSev = document.createElement('select');
    primSev.style.cssText = 'padding:2px 6px;font-size:0.82em;';
    primSev.innerHTML = '<option value="1">' + _t('q5b.sevLight') + '</option>'
                     + '<option value="2" selected>' + _t('q5b.sevModerate') + '</option>'
                     + '<option value="3">' + _t('q5b.sevSevere') + '</option>';
    primSevLine.appendChild(primSev);
    controls.appendChild(primSevLine);

    // Audit P1 — otherText input, shown only when "other" is selected as
    // primary or as one of the secondaries. Free text, ≤100 chars.
    var otherTextWrap = document.createElement('div');
    otherTextWrap.style.cssText = 'display:none;margin:3px auto;font-size:0.78em;color:#475569;text-align:left;max-width:780px;';
    var otherTextLabel = document.createElement('label');
    otherTextLabel.textContent = (getCalLang && getCalLang() === 'fr')
      ? 'Détail "Autre" (≤ 100 car.) : '
      : '"Other" detail (≤ 100 chars): ';
    otherTextLabel.style.cssText = 'display:inline-block;margin-right:6px;font-weight:500;';
    var otherTextInput = document.createElement('input');
    otherTextInput.type = 'text';
    otherTextInput.maxLength = 100;
    otherTextInput.style.cssText = 'width:60%;max-width:480px;padding:3px 6px;font-size:0.82em;border:1px solid #cbd5e1;border-radius:4px;';
    otherTextWrap.appendChild(otherTextLabel);
    otherTextWrap.appendChild(otherTextInput);
    controls.appendChild(otherTextWrap);
    otherTextWrapRef = otherTextWrap;

    // Done / Skip buttons
    var actionRow = document.createElement('div');
    actionRow.style.cssText = 'display:flex;gap:10px;justify-content:center;margin-top:4px;';

    var doneBtn = document.createElement('button');
    doneBtn.textContent = _t('q5b.done');
    doneBtn.style.cssText = 'padding:6px 16px;font-size:0.88em;background:#0f3460;color:#fff;border:none;border-radius:5px;cursor:pointer;font-weight:600;';
    doneBtnRef = doneBtn;
    // UX fix — top button delegates to the bottom one to share the
    // gate logic + side-effects.
    topDoneBtn.addEventListener('click', function () { doneBtn.click(); });
    topSkipBtn.addEventListener('click', function () {
      // Mirror the skip click ; the actual skip handler is set on the
      // bottom skipBtn below, but we also handle the case where the
      // bottom skip is hidden (explanationRequired).
      if (explanationRequired) return;   // skip blocked when explanation needed
      pendingRow.causesRanked = null;
      appendResponse(pendingRow);
      currentTrial = null;
      setTimeout(nextTrial, 60);
    });
    doneBtn.addEventListener('click', function () {
      // Audit P1 — re-check the gate at click time (defence in depth).
      if (explanationRequired && !primarySelected) {
        return;  // _refreshGate also keeps it disabled, but be safe
      }
      var ranked = [];
      if (primarySelected) {
        ranked.push({ rank: 1, cause: primarySelected, severity: parseInt(primSev.value, 10), subtype: null });
      }
      // Audit P1 — iterate using secondaryOrder (click order), not Object.keys.
      secondaryOrder.forEach(function (id, idx) {
        if (!secondarySelected[id]) return;  // safety
        ranked.push({
          rank: idx + 2,
          cause: id,
          severity: parseInt(secondarySelected[id].sev.value, 10),
          subtype: null
        });
      });
      pendingRow.causesRanked = ranked.length ? ranked : null;
      // Audit P1 — store secondaryCause1 / secondaryCause2 explicitly,
      // in click order, so consumers don't have to parse causesRanked.
      pendingRow.secondaryCause1 = secondaryOrder[0] || null;
      pendingRow.secondaryCause2 = secondaryOrder[1] || null;
      // Audit P1 — otherText capture when 'other' was picked anywhere.
      var needsOther = (primarySelected === 'other')
                    || (secondaryOrder.indexOf('other') >= 0);
      pendingRow.otherText = needsOther ? (otherTextInput.value || '').trim().slice(0, 100) : null;
      // Also fill the legacy primaryCause field for back-compat with v3-v5
      // consumers (the breakdown widget + old fits still read it).
      pendingRow.primaryCause = primarySelected || null;
      // And the legacy boolean flags (any cause picked = true)
      var legacyMap = {
        'blur_edge_loss': 'causeFuzzyEdges',
        'background_or_ink_leakage': 'causeSmear',
        'contrast_low': 'causeContrastLow',
        'ghost_sharp':  'causeGhosting',
        'halo_veil':    'causeHalo',
        'topology_ambiguity': 'causeAmbiguous',
        'other':        'causeOther'
      };
      ranked.forEach(function (r) {
        var legKey = legacyMap[r.cause];
        if (legKey && pendingRow.hasOwnProperty(legKey)) pendingRow[legKey] = true;
      });
      appendResponse(pendingRow);
      currentTrial = null;
      setTimeout(nextTrial, 60);
    });
    actionRow.appendChild(doneBtn);

    var skipBtn = document.createElement('button');
    skipBtn.textContent = _t('q5b.skip');
    skipBtn.style.cssText = 'padding:6px 12px;font-size:0.82em;background:#fff;border:1px solid #cbd5e1;border-radius:5px;cursor:pointer;color:#64748b;';
    skipBtnRef = skipBtn;
    // Audit P1 — when explanationRequired (DK row, error, low Q,
    // low confidence), the auditor mandates that primaryCause MUST
    // be filled. We hide the skip button entirely in that case.
    // Other paths (no_failure, technical_or_attention) bypass this
    // panel upstream in _askFailureMode.
    if (explanationRequired) {
      skipBtn.style.display = 'none';
    }
    skipBtn.addEventListener('click', function () {
      pendingRow.causesRanked = null;
      appendResponse(pendingRow);
      currentTrial = null;
      setTimeout(nextTrial, 60);
    });
    actionRow.appendChild(skipBtn);

    // Initial gate refresh (sets doneBtn disabled state).
    _refreshGate();

    controls.appendChild(actionRow);
    area.appendChild(controls);
  }

  function _showAreaMessage(htmlMsg) {
    var area = document.getElementById('calTrialArea');
    if (area) area.innerHTML = '<div style="color:#64748b;padding-top:60px;text-align:center;">' + htmlMsg + '</div>';
  }

  // Audit 2026-05-03 — computing indicator shown in the trial area while the
  // sampler runs the (potentially slow) PSF + convolution + IQ compute. On
  // hard configurations (large pupil + large defocus + ETDRS row) this can
  // take up to ~30 s ; without an indicator the user thinks the UI is frozen.
  //
  // Visual design : reuse the AIOLSci logo (concentric rings around a central
  // disc, modeled after the splash screen at index.html line 59). Adapted
  // for a light background by switching strokes from white to navy (#0f3460)
  // and pulsing the central disc with the existing logoRingPulse pattern.
  //
  // Returns the interval id so the caller can clearInterval() if needed
  // (otherwise the indicator self-clears on next innerHTML overwrite).
  function _showComputingIndicator() {
    var area = document.getElementById('calTrialArea');
    if (!area) return null;
    area.innerHTML =
      '<div id="calComputingPanel" style="text-align:center;padding-top:30px;color:#0f3460;">' +
        '<svg viewBox="0 0 600 600" style="width:120px;height:120px;display:block;margin:0 auto;" xmlns="http://www.w3.org/2000/svg">' +
          '<g style="transform-origin:300px 300px;">' +
            // Outer rings (faint, large radii, pulse with delays)
            '<circle cx="300" cy="300" r="290" stroke="#0f3460" stroke-opacity="0.04" stroke-width="3" fill="none" style="animation:calLogoPulse 3s ease-in-out 1.6s infinite;transform-origin:300px 300px;"/>' +
            '<circle cx="300" cy="300" r="265" stroke="#0f3460" stroke-opacity="0.05" stroke-width="3" fill="none" style="animation:calLogoPulse 3s ease-in-out 1.4s infinite;transform-origin:300px 300px;"/>' +
            '<circle cx="300" cy="300" r="240" stroke="#0f3460" stroke-opacity="0.06" stroke-width="3" fill="none" style="animation:calLogoPulse 3s ease-in-out 1.2s infinite;transform-origin:300px 300px;"/>' +
            '<circle cx="300" cy="300" r="215" stroke="#0f3460" stroke-opacity="0.08" stroke-width="3" fill="none" style="animation:calLogoPulse 3s ease-in-out 1.0s infinite;transform-origin:300px 300px;"/>' +
            '<circle cx="300" cy="300" r="190" stroke="#0f3460" stroke-opacity="0.12" stroke-width="3" fill="none" style="animation:calLogoPulse 3s ease-in-out 0.8s infinite;transform-origin:300px 300px;"/>' +
            '<circle cx="300" cy="300" r="165" stroke="#0f3460" stroke-opacity="0.18" stroke-width="3" fill="none" style="animation:calLogoPulse 3s ease-in-out 0.6s infinite;transform-origin:300px 300px;"/>' +
            '<circle cx="300" cy="300" r="140" stroke="#0f3460" stroke-opacity="0.28" stroke-width="3" fill="none" style="animation:calLogoPulse 3s ease-in-out 0.4s infinite;transform-origin:300px 300px;"/>' +
            '<circle cx="300" cy="300" r="115" stroke="#0f3460" stroke-opacity="0.45" stroke-width="3" fill="none" style="animation:calLogoPulse 3s ease-in-out 0.2s infinite;transform-origin:300px 300px;"/>' +
            // Solid central disc (navy ring)
            '<circle cx="300" cy="300" r="80" stroke="#0f3460" stroke-width="20" fill="none" style="animation:calLogoPulse 3s ease-in-out infinite;transform-origin:300px 300px;"/>' +
            // Inner accent (theme blue-mauve) — matches splash screen
            '<circle cx="300" cy="300" r="38" stroke="#7F95D1" stroke-width="18" fill="none" style="animation:calLogoPulse 3s ease-in-out 0.1s infinite;transform-origin:300px 300px;"/>' +
          '</g>' +
        '</svg>' +
        '<div style="margin-top:14px;font-size:0.95em;font-weight:600;color:#0f3460;">Computing PSF and convolved image...</div>' +
        '<div style="margin-top:6px;font-size:0.82em;color:#64748b;">Elapsed : <span id="calComputingElapsed">0.0</span> s</div>' +
        '<div style="margin-top:12px;font-size:0.72em;color:#94a3b8;max-width:380px;margin-left:auto;margin-right:auto;line-height:1.4;">' +
          'Hard configurations (large pupil and defocus, ETDRS rows) can take up to 30 s. The UI is not frozen.' +
        '</div>' +
      '</div>' +
      '<style>' +
        '@keyframes calLogoPulse {' +
          '0% { transform: scale(0.94); opacity: 0.5; }' +
          '50% { transform: scale(1.06); opacity: 1; }' +
          '100% { transform: scale(0.94); opacity: 0.5; }' +
        '}' +
      '</style>';
    var startTs = (typeof performance !== 'undefined') ? performance.now() : Date.now();
    var intervalId = setInterval(function () {
      if (!document.getElementById('calComputingPanel')) {
        clearInterval(intervalId);
        return;
      }
      var ee = document.getElementById('calComputingElapsed');
      if (ee) {
        var now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
        ee.textContent = ((now - startTs) / 1000).toFixed(1);
      }
    }, 100);
    return intervalId;
  }

  function _clearComputingIndicator(intervalId) {
    if (intervalId) {
      try { clearInterval(intervalId); } catch (e) { /* */ }
    }
  }

  // ─────────────────────────────────────────────────────────────────────
  //   CSV export
  // ─────────────────────────────────────────────────────────────────────

  function exportCSV() {
    // Audit 2026-05-02 (post-audit external pass 4) — disable CSV export
    // in publication mode. The CSV format does not (and cannot easily)
    // carry the full audit trail required for publication training data
    // (templateMatchesStimulusRenderer, fontFamily, optotypeGeometryVersion,
    // SHA-256 hashes, examinerId, sessionMode, etc.). Use the JSON export
    // for publication.
    if (typeof isPublicationSessionRequested === 'function' && isPublicationSessionRequested()) {
      var msg = 'CSV export is disabled in publication mode.\n\n'
              + 'Publication training data requires the full audit trail '
              + '(templateMatchesStimulusRenderer, fontFamily, geometry version, '
              + 'SHA-256 hashes, examinerId, sessionMode). Use the JSON export instead.';
      if (typeof alert === 'function') alert(msg);
      if (typeof console !== 'undefined' && console.warn) console.warn('[exportCSV] ' + msg);
      return;
    }
    var rows = loadAllResponses();
    if (!rows.length) { alert('No responses to export yet.'); return; }
    var cols = ['id','ts','session',
                // Round 1.1 — schema versioning
                'scoringVersion','featureSchemaVersion','observerVersion','qualitySchemaVersion',
                'stimulusKind','nChoices','vraie_lettre','trueAnswer',
                'response','correct','dontKnow','rt_ms',
                'pTrue','margin','topologyError','contrastReserve','phaseBad',
                'ghostSharp','ghostBroad','recognitionScore',
                // Round 1.2 — anti-leakage : keep heuristic separate from displayed
                'scoreFinal','scoreHeuristic','scoreCalibratedAtTrial',
                'scoreDisplayedAtTrial','scoreSourceAtTrial',
                // UX1 (audit 2026-05-06) — unified scoreStatus enum
                'scoreStatusAtTrial',
                'scoreLegacy',
                'vergence','pupil','implantId','logmar','fcrit',
                // Q-score features + subjective rating
                'qualityScore','qualityScoreHeuristic','qualityScoreCalibratedAtTrial',
                'qualityScoreDisplayedAtTrial','qualityScoreSourceAtTrial',
                'artifactCap','contrastCap','marginCap','psfCropCap',
                'inkLeakage','bgInhomogeneity','strokeInhomogeneity',
                'anisotropyExcess','bgFarDispersion','absoluteStrokeContrast',
                // Round 1.4 — log-reserve and other extra features
                'contrastLogReserve','contrastThresholdUsed',
                'sharpnessCap','edgeRetention','phaseGood',
                'templateMinMargin','templateMeanMargin',
                'qualityRating',
                // Round 2.2 — primary cause (radio) + secondaries (multi)
                'primaryCause',
                'causeFuzzyEdges','causeSmear','causeContrastLow',
                'causeGhosting','causeHalo','causeAmbiguous','causeOther'];
    var lines = [cols.join(',')];
    rows.forEach(function(r) {
      lines.push(cols.map(function(c) {
        var v = r[c];
        if (v == null || (typeof v === 'number' && !Number.isFinite(v))) return '';
        if (typeof v === 'string') return '"' + v.replace(/"/g, '""') + '"';
        if (typeof v === 'boolean') return v ? '1' : '0';
        if (typeof v === 'number') return v.toFixed(4);
        return v;
      }).join(','));
    });
    var blob = new Blob([lines.join('\n')], { type: 'text/csv' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'aiolsci_calibration_' + new Date().toISOString().slice(0, 10) + '.csv';
    a.click();
    setTimeout(function() { URL.revokeObjectURL(url); }, 5000);
  }

  // ─────────────────────────────────────────────────────────────────────
  //   Hook : auto-render when the user clicks the Calibration tab
  // ─────────────────────────────────────────────────────────────────────

  /**
   * Re-render every existing toggle banner (calibration tab AND matrix
   * tab toolbar). Called after a click or fit so all instances stay in sync.
   */
  // ─────────────────────────────────────────────────────────────────────
  //   Compact "Score: [Heuristic | Calibrated]" button group used on the
  //   matrix toolbar and the Reading TF toolbar. Drives the same global
  //   toggle as the Calibration-tab banner — clicking on any instance
  //   propagates to all the others. Calibrated is disabled when no
  //   model is fitted.
  // ─────────────────────────────────────────────────────────────────────
  function _renderToggleButtonGroup(container) {
    if (!container) return;
    var prev = container.querySelector('.calToggleBtnGroup');
    if (prev) prev.remove();

    var model = loadModel();
    var on = getCalibrationToggle();
    // Detect both flat models (v1/v2) and per-stim bundles (v3)
    var bundleHasAny = model && (
      (model.globalModel && model.globalModel.coefs) ||
      (model.stimModels && Object.keys(model.stimModels).length > 0)
    );
    var hasModel = !!(model && (model.coefs || bundleHasAny));

    var div = document.createElement('div');
    div.className = 'calToggleBtnGroup';
    div.style.cssText = 'display:inline-flex; align-items:center; gap:4px; flex-wrap:wrap;';

    // 2026-05-10 (Phase RQ-C) — "Show score" checkbox at the head of the
    // toggle group. Binds to the existing cfgPreviewShowMetrics checkbox
    // (which controls badge visibility in the matrix renderer at
    // nightDrivingScene.js line 1271-1272). Checked by default. Toggling
    // it triggers a matrix re-render so badges appear/disappear instantly.
    var _showSync = document.getElementById('cfgPreviewShowMetrics');
    var showLabel = document.createElement('label');
    showLabel.style.cssText = 'font-size:0.78em; color:#0f3460; cursor:pointer; user-select:none; display:inline-flex; align-items:center; gap:3px; margin-right:8px; padding:2px 6px; border:1px solid #cbd5e1; border-radius:4px; background:#fff;';
    showLabel.title = 'Show or hide the R and Q score badges on each matrix cell. Visibility only — the values themselves are computed regardless.';
    var showCb = document.createElement('input');
    showCb.type = 'checkbox';
    showCb.checked = !_showSync || !!_showSync.checked;     // default ON
    showCb.style.cssText = 'margin:0; vertical-align:middle;';
    showCb.addEventListener('change', function () {
      // Mirror to the canonical source-of-truth checkbox.
      if (_showSync) {
        _showSync.checked = showCb.checked;
        // Fire a change event so any other listener is notified.
        try { _showSync.dispatchEvent(new Event('change', { bubbles: true })); } catch (e) {}
      }
      // Mirror to ALL other Show-score checkboxes (matrix + reading-TF + calibration banner)
      var others = document.querySelectorAll('.calToggleBtnGroup input[type="checkbox"][data-showScoreToggle="1"]');
      others.forEach(function (cb) { if (cb !== showCb) cb.checked = showCb.checked; });
      // Trigger a matrix redraw so badges appear/disappear immediately.
      if (typeof rerenderOptotypeMatrix === 'function'
          && APP && APP.appState && APP.appState.optotype) {
        try { rerenderOptotypeMatrix(); } catch (e) {}
      }
      if (typeof window !== 'undefined' && typeof window.renderReadingTFTab === 'function') {
        try { window.renderReadingTFTab(); } catch (e) {}
      }
    });
    showCb.setAttribute('data-showScoreToggle', '1');
    showLabel.appendChild(showCb);
    var showTxt = document.createElement('span');
    showTxt.textContent = ' Show scores';
    showTxt.style.cssText = 'font-weight:600;';
    showLabel.appendChild(showTxt);
    div.appendChild(showLabel);

    var label = document.createElement('span');
    label.style.cssText = 'font-size:0.78em; font-weight:600; color:#555; margin-right:4px;';
    label.textContent = 'Score:';
    div.appendChild(label);

    var btnH = document.createElement('button');
    btnH.type = 'button';
    btnH.className = 'tf-btn';
    if (!on || !hasModel) btnH.classList.add('active');
    btnH.textContent = 'Heuristic';
    btnH.title = 'Heuristic v9 score (templateObserver, no calibration)';
    div.appendChild(btnH);

    var btnC = document.createElement('button');
    btnC.type = 'button';
    btnC.className = 'tf-btn';
    if (on && hasModel) btnC.classList.add('active');
    btnC.textContent = 'Calibrated';
    if (!hasModel) {
      btnC.disabled = true;
      btnC.style.opacity = '0.4';
      btnC.style.cursor = 'not-allowed';
      btnC.title = 'No calibrated model — fit one in the Calibration tab first';
    } else {
      // Bundle vs flat model
      var modelInfo;
      if (model.stimModels) {
        var stimList = Object.keys(model.stimModels).join(', ');
        var globN = model.globalModel ? model.globalModel.n : 0;
        modelInfo = 'Per-stim bundle (global ' + globN + ' rows';
        if (stimList) modelInfo += ' + stims: ' + stimList;
        modelInfo += ')';
      } else {
        modelInfo = 'Calibrated model: ' + model.n + ' rows · log-loss '
          + (Number.isFinite(model.logLoss) ? model.logLoss.toFixed(3) : '—');
      }
      btnC.title = modelInfo + (model.fittedAt ? ' · fitted ' + model.fittedAt.slice(0, 10) : '');
    }
    div.appendChild(btnC);

    // 2026-05-10 (Phase RQ-J) — model status indicator + Clear button.
    // Shows the user where the Calibrated values come from at a glance,
    // and provides a one-click reset that wipes both R and Q models +
    // raw responses, reverting to a pristine "no calibration" state.
    var sep = document.createElement('span');
    sep.style.cssText = 'display:inline-block; width:1px; height:18px; background:#cbd5e1; margin:0 6px;';
    div.appendChild(sep);

    var modelInfoSpan = document.createElement('span');
    modelInfoSpan.style.cssText = 'font-size:0.74em; color:#475569; line-height:1.3;';
    var summary = calibrationModelSummary();
    if (summary) {
      var bits = [];
      if (summary.hasR) {
        bits.push('<span style="color:#15803d;">●</span> R-model'
          + (summary.rN ? ' (' + summary.rN + ' rows)' : '')
          + (summary.rStims && summary.rStims.length ? ' [' + summary.rStims.length + ' stims]' : ''));
      }
      if (summary.hasQ) {
        bits.push('<span style="color:#15803d;">●</span> Q-model'
          + (summary.qN ? ' (' + summary.qN + ' rated)' : ''));
      }
      modelInfoSpan.innerHTML = bits.join(' · ');
    } else {
      modelInfoSpan.innerHTML = '<span style="color:#94a3b8;">○ No calibration model — Calibrated = Heuristic fallback</span>';
    }
    modelInfoSpan.title = summary
      ? 'A calibrated R and/or Q model is currently loaded. Clear to revert to pure heuristic mode and force re-upload of a new JSON.'
      : 'No calibration model loaded. Upload an aiolsci_calibration_*.json file in the Calibration tab to fit one.';
    div.appendChild(modelInfoSpan);

    if (summary) {
      var btnClear = document.createElement('button');
      btnClear.type = 'button';
      btnClear.className = 'tf-btn';
      btnClear.textContent = '🗑 Clear';
      btnClear.style.cssText = 'font-size:0.75em; padding:2px 8px; margin-left:6px;';
      btnClear.title = 'Wipe the current R + Q calibration models and the raw response set. The toggle will revert to Heuristic and you will need to upload a new calibration JSON to re-enable Calibrated mode.';
      btnClear.addEventListener('click', function () {
        if (!confirm('Clear the loaded calibration model(s) ?\n\n'
                   + 'This wipes both R and Q models and the raw responses from localStorage and memory. '
                   + 'The Calibrated toggle reverts to Heuristic.\n\n'
                   + 'To recover, upload a new aiolsci_calibration_*.json file in the Calibration tab.')) return;
        var res = clearAllCalibrationModels();
        console.info('[calibration] Clear model — dropped :', res.droppedKeys.join(', ') || '(nothing)');
        // Re-render the banner so the status indicator updates
        _renderAllToggleBanners();
        // Reapply weights so the matrix reflects the heuristic fallback everywhere
        try {
          if (typeof window._reapplyReadabilityWeightsEverywhere === 'function') {
            window._reapplyReadabilityWeightsEverywhere();
          }
        } catch (e) {}
        if (typeof rerenderOptotypeMatrix === 'function'
            && APP && APP.appState && APP.appState.optotype) {
          try { rerenderOptotypeMatrix(); } catch (e) {}
        }
        if (typeof window !== 'undefined' && typeof window.renderReadingTFTab === 'function') {
          try { window.renderReadingTFTab(); } catch (e) {}
        }
      });
      div.appendChild(btnClear);
    }

    container.appendChild(div);

    function _switchTo(newOn) {
      if (newOn === getCalibrationToggle()) return;     // no-op if already in that state
      if (newOn && !hasModel) return;                   // no model → can't switch on
      setCalibrationToggle(newOn);
      _renderAllToggleBanners();
      // GPT-5.5 audit S1-03 (G-P0.3, 2026-05-06) — the compact toggle path
      // used to ONLY call _reapplyReadabilityWeightsEverywhere, with no
      // manual fallback when that hook wasn't available. If the hook was
      // missing (e.g. analysisBindings.js not yet loaded), the matrix
      // cells kept their stale _iq.score values from the previous toggle
      // state — the surgeon clicked "Calibrated" but the numbers stayed
      // heuristic. Now we mirror the main banner's behaviour : try the
      // hook first, then fall back to a direct cache rescore.
      var rescored = false;
      try {
        var fn = window._reapplyReadabilityWeightsEverywhere
              || (typeof _reapplyReadabilityWeightsEverywhere === 'function'
                  ? _reapplyReadabilityWeightsEverywhere : null);
        if (fn) {
          fn();
          rescored = true;
        }
      } catch (e) {
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[calibration] _switchTo: re-apply hook threw:', e && e.message);
        }
      }
      // Manual fallback when the hook is unavailable (G-P0.3) — iterate
      // the matrix cell cache and re-run applyReadabilityWeights on every
      // _iq, then refresh the cached _iqScore so badges read the new value.
      if (!rescored) {
        try {
          if (APP && APP.cache && APP.cache.matrixCell && APP.cache.matrixCell.optotype
              && typeof applyReadabilityWeights === 'function') {
            for (var entry3 of APP.cache.matrixCell.optotype.values()) {
              if (entry3 && entry3._iq) {
                applyReadabilityWeights(entry3._iq);
                entry3._iqScore = Number.isFinite(entry3._iq.score) ? entry3._iq.score : null;
              }
            }
            if (typeof console !== 'undefined' && console.info) {
              console.info('[calibration] _switchTo: manual cache rescore (hook unavailable)');
            }
          }
        } catch (e) {
          if (typeof console !== 'undefined' && console.warn) {
            console.warn('[calibration] _switchTo: manual fallback failed:', e && e.message);
          }
        }
      }
      // Force a final matrix redraw (defensive — _reapply already does this)
      setTimeout(function () {
        if (typeof rerenderOptotypeMatrix === 'function'
            && APP && APP.appState && APP.appState.optotype) {
          try { rerenderOptotypeMatrix(); } catch (e) {}
        }
        if (typeof window !== 'undefined' && typeof window.renderReadingTFTab === 'function') {
          try { window.renderReadingTFTab(); } catch (e) {}
        }
      }, 30);
    }
    btnH.addEventListener('click', function () { _switchTo(false); });
    btnC.addEventListener('click', function () { _switchTo(true); });
  }

  function _renderAllToggleBanners() {
    // Matrix toolbar slot — compact button group (was: yellow banner)
    var matSlot = document.getElementById('calToggleSlotMatrix');
    if (matSlot) _renderToggleButtonGroup(matSlot);
    // Reading TF toolbar slot — compact button group
    var rtfSlot = document.getElementById('calToggleSlotReadingTF');
    if (rtfSlot) _renderToggleButtonGroup(rtfSlot);
    // Calibration tab : pinned at top of plotCalibration container —
    // keeps the full banner with model details / row count / log-loss
    var calCont = document.getElementById('plotCalibration');
    if (calCont) {
      _renderToggleBanner(calCont);
      var b = calCont.querySelector('.calToggleBox');
      if (b && calCont.firstChild !== b) calCont.insertBefore(b, calCont.firstChild);
    }
  }

  /** Inject a toggle slot into the optotype matrix toolbar (idempotent).
   *  Renders the compact button group (Heuristic/Calibrated). */
  function _injectMatrixToolbarToggle() {
    var toolbar = document.getElementById('matrixToolbar');
    if (!toolbar) return;
    if (document.getElementById('calToggleSlotMatrix')) return;
    var slot = document.createElement('div');
    slot.id = 'calToggleSlotMatrix';
    slot.style.cssText = 'flex-basis:100%;margin-top:6px;';
    toolbar.appendChild(slot);
    _renderToggleButtonGroup(slot);
  }

  function _bindTab() {
    var tab = document.querySelector('[data-tab="tabCalibration"]');
    if (tab && !tab._calBound) {
      tab._calBound = true;
      tab.addEventListener('click', function () { setTimeout(renderCalibrationTab, 60); });
    }
    // Inject the toggle into the matrix toolbar too
    var matTab = document.querySelector('[data-tab="tabMatrix"]');
    if (matTab && !matTab._calBoundM) {
      matTab._calBoundM = true;
      matTab.addEventListener('click', function () { setTimeout(_injectMatrixToolbarToggle, 80); });
    }
    // Reading TF tab : render the compact button group in its dedicated slot
    var rtfTab = document.querySelector('[data-tab="tabReadingTF"]');
    if (rtfTab && !rtfTab._calBoundR) {
      rtfTab._calBoundR = true;
      rtfTab.addEventListener('click', function () {
        setTimeout(function () {
          var slot = document.getElementById('calToggleSlotReadingTF');
          if (slot) _renderToggleButtonGroup(slot);
        }, 80);
      });
    }
    // Try once on load (in case the matrix toolbar is already visible)
    setTimeout(_injectMatrixToolbarToggle, 500);
    setTimeout(function () {
      var rtfSlot = document.getElementById('calToggleSlotReadingTF');
      if (rtfSlot) _renderToggleButtonGroup(rtfSlot);
    }, 500);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _bindTab);
  } else {
    setTimeout(_bindTab, 200);
  }

  // ─────────────────────────────────────────────────────────────────────
  //   P3.3 — In-browser logistic regression
  // ─────────────────────────────────────────────────────────────────────

  var MODEL_KEY = 'aiolsci_calibration_model_v1';

  // Audit P3.1 — explicit dual storage of R-model targets.
  //   MODEL_KEY_AFC  : trained on targetRAfc(row) — psychometric n-AFC
  //                    (forced-choice secondary informs the target ; DK
  //                    rows whose forced answer is correct → 1).
  //   MODEL_KEY_CLIN : trained on targetRClin(row) — clinical conservative
  //                    (DK rows are 0 regardless of forced choice).
  //   MODEL_KEY      : LEGACY toggle-driven model (kept for backward-compat
  //                    with already-trained models ; new fits should use
  //                    the AFC / Clin slots).
  var MODEL_KEY_AFC  = 'aiolsci_calibration_model_RAFC_v1';
  var MODEL_KEY_CLIN = 'aiolsci_calibration_model_RCLIN_v1';

  // Audit P3.1 — explicit target functions, replacing the implicit
  // _prepXY logic that depended on the DK_MODE toggle.
  //
  // Spec from the audit report :
  //   R_AFC :  non-DK correct      → 1
  //            non-DK wrong        → 0
  //            DK + forced correct → 1
  //            DK + forced wrong   → 0
  //
  //   R_clin : non-DK correct      → 1
  //            non-DK wrong        → 0
  //            DK + forced correct → 0      (clinical conservative)
  //            DK + forced wrong   → 0
  //
  // Returns null when the row carries no usable signal (no primary
  // response, no forced choice).
  function targetRAfc(r) {
    if (!r) return null;
    var dk = (r.abstained === true) || (r.primaryResponse === '?')
          || (r.dontKnow === true);
    if (dk) {
      // DK rows : the answer comes from Q2 (forced choice).
      if (typeof r.correctForced === 'boolean') return r.correctForced ? 1 : 0;
      return null;  // missing forced choice → unusable for R_AFC
    }
    // Non-DK rows : primary spontaneous answer is the AFC ground truth.
    if (typeof r.correctPrimary === 'boolean') return r.correctPrimary ? 1 : 0;
    if (typeof r.correct === 'boolean')       return r.correct ? 1 : 0;
    return null;
  }

  function targetRClin(r) {
    if (!r) return null;
    var dk = (r.abstained === true) || (r.primaryResponse === '?')
          || (r.dontKnow === true);
    if (dk) return 0;  // DK = could-not-recognise in the clinical view.
    if (typeof r.correctPrimary === 'boolean') return r.correctPrimary ? 1 : 0;
    if (typeof r.correct === 'boolean')       return r.correct ? 1 : 0;
    return null;
  }

  /** Z-score standardisation per feature (skip NaN). */
  // Audit 2026-05-02 (post-audit external pass 4) — single source of
  // truth for resolving an opts.eligibilityFn parameter.
  function _eligibilityFromOpts(opts) {
    if (opts && typeof opts.eligibilityFn === 'function') return opts.eligibilityFn;
    return isRowEligibleForOfficialFit;
  }

  // Audit 2026-05-02 (post-audit external pass 6 — P0-3) — central helper
  // for building fit options. Forces publication-grade eligibility filter
  // and stimulus whitelist when the session/build is in publication mode.
  // Use this in EVERY fitAndDisplay* and fit* UI button so we don't have
  // to remember the conditional in 6 different places.
  function _publicationFitOpts(extra) {
    return Object.assign({
      eligibilityFn:        isRowEligibleForPublicationFit,
      allowedStimulusKinds: ['sloan', 'etdrs'],
      eligibilityMode:      'publication',
      // Audit 2026-05-05 (B1.3 — Claude Opus software review) — force
      // drop of redundant pTrue feature in publication fits to avoid
      // multi-collinearity with margin at low EPV. See fitAllStimuli.
      dropRedundantR:       true
    }, extra || {});
  }
  function _currentFitOpts(extra) {
    if (typeof isPublicationSessionRequested === 'function'
        && isPublicationSessionRequested()) {
      return _publicationFitOpts(extra);
    }
    return Object.assign({ eligibilityMode: 'official' }, extra || {});
  }

  function _standardize(rows, features, eligibilityFn) {
    eligibilityFn = (typeof eligibilityFn === 'function')
                      ? eligibilityFn
                      : isRowEligibleForOfficialFit;
    var stats = {};
    features.forEach(function (f) {
      var vals = [];
      for (var i = 0; i < rows.length; i++) {
        // Audit P0.1 + P0.2 (2026-05-02) — feature mean/std must be
        // computed on EXACTLY the same row subset as the fit, otherwise
        // the scaling is contaminated by rows that are later excluded.
        // Audit pass 4 — eligibility is now injectable so publication
        // fits use the strict filter.
        if (!eligibilityFn(rows[i])) continue;
        var v = rows[i][f];
        if (Number.isFinite(v)) vals.push(v);
      }
      if (!vals.length) { stats[f] = { mean: 0, std: 1, n: 0 }; return; }
      var mean = vals.reduce(function (a, b) { return a + b; }, 0) / vals.length;
      var ss = 0;
      for (var k = 0; k < vals.length; k++) ss += (vals[k] - mean) * (vals[k] - mean);
      var std = Math.sqrt(ss / Math.max(1, vals.length - 1));
      stats[f] = { mean: mean, std: Math.max(std, 1e-6), n: vals.length };
    });
    return stats;
  }

  // Round 7.1.E — Don't know handling toggle.
  //
  // The auditor (2026-04-30) recommends two clean modes:
  //   * forced-choice strict — exclude Don't know rows from BOTH the fit
  //     and the CV. Defensible for psychometric AFC analysis.
  //   * clinical realistic  — keep Don't know as y=0 ("could not recognise").
  //     This is the historical behaviour (Round 4.1.3).
  //
  // The toggle is read from localStorage key 'aiolsci_dk_mode'. Default
  // is 'clinical' to preserve historical behaviour ; the calibration UI
  // exposes a switch to flip it. The fit / CV functions read this to
  // decide whether to drop or keep Don't know rows.
  var DK_MODE_KEY = 'aiolsci_dk_mode';
  // Audit N.4 — fire one deprecation warning per session when the legacy
  // toggle is consulted. New code should use targetRAfc / targetRClin
  // and fitRAfc / fitRClin instead.
  var _dkModeWarningFired = false;
  function getDontKnowMode() {
    if (!_dkModeWarningFired) {
      _dkModeWarningFired = true;
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[calibration] DK_MODE toggle is LEGACY (audit P3.1 / N.4). '
                   + 'New fits should use calibrationTool.fitRAfc(rows, R_FEATURES) '
                   + 'or calibrationTool.fitRClin(rows, R_FEATURES) which take '
                   + 'explicit targetRAfc/targetRClin functions.');
      }
    }
    try {
      var v = localStorage.getItem(DK_MODE_KEY);
      if (v === 'forced-choice' || v === 'clinical') return v;
    } catch (e) {}
    return 'clinical';
  }
  function setDontKnowMode(mode) {
    if (mode !== 'forced-choice' && mode !== 'clinical') return;
    try { localStorage.setItem(DK_MODE_KEY, mode); } catch (e) {}
  }
  function isDontKnowRow(r) {
    return !!r && (r.response === '?' || r.dontKnow === true);
  }

  /** Build X (standardised) and y (0/1), dropping rows with any NaN feature. */
  function _prepXY(rows, features, stats) {
    // Audit P0-3 :
    //   - extract per-row p0 = 1/nChoices for chance-aware logistic
    //     regression  (4-AFC → 0.25, 5-AFC → 0.20, 10-AFC → 0.10)
    //
    // Round 7.1.E — Don't know handling depends on getDontKnowMode():
    //   forced-choice → DK rows skipped entirely (psychometric AFC view)
    //   clinical      → DK kept as y=0 (Round 4.1.3 historical behaviour)
    var dkMode = getDontKnowMode();
    var X = [], y = [], p0 = [], dropped = 0, dontKnowCount = 0, dontKnowDropped = 0, techExcluded = 0, ineligible = 0, excludedKind = 0;
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      // Audit P0.2 — exclude rows flagged as technical incidents from any fit.
      if (r && r.technicalExclusion) { techExcluded++; continue; }
      // Audit N.1+N.2 — exclude rows flagged calibrationEligible=false.
      if (r && r.calibrationEligible === false) { ineligible++; continue; }
      // Audit A7.1 — exclude stimulus kinds flagged for training.
      if (r && (r.excludeFromTraining === true
                || _isStimKindExcludedFromTraining(r.stimulusKind))) {
        excludedKind++;
        continue;
      }
      // Audit 2026-05-06 (S1.4 — Claude Opus software audit) — close the
      // legacy gap : `_prepXY` previously did not filter on
      // templateMatchesStimulusRenderer, while the newer `_prepXYWithTarget`
      // (called via fitLogisticRegressionWithTarget) routes through
      // isRowEligibleForOfficialFit which DOES filter it. Result : models
      // trained via fitAllStimuli (legacy path) could include rows where
      // the renderer-template family was unverified, contaminating the
      // pilot model bundle.
      //
      // Fix : reject rows where templateMatchesStimulusRenderer is `false`
      // or `null` (matches the publication-grade filter at line 6481-6483).
      if (r && (r.templateMatchesStimulusRenderer === false
                || r.templateMatchesStimulusRenderer == null)) {
        ineligible++;
        continue;
      }
      if (typeof r.correct !== 'boolean' && typeof r.correct !== 'number') {
        dropped++; continue;
      }
      // Drop DK rows in forced-choice mode (audit recommendation).
      if (dkMode === 'forced-choice' && isDontKnowRow(r)) {
        dontKnowDropped++; continue;
      }
      var feats = new Array(features.length);
      var ok = true;
      for (var j = 0; j < features.length; j++) {
        var v = r[features[j]];
        if (!Number.isFinite(v)) { ok = false; break; }
        feats[j] = (v - stats[features[j]].mean) / stats[features[j]].std;
      }
      if (!ok) { dropped++; continue; }
      X.push(feats);
      // Round 8.5 — prefer the v6 forced-choice target (correctForced)
      // when available ; this is the cleaner R_AFC target. Fall back to
      // the legacy `correct` field for pre-v6 rows or when the user
      // didn't go through the forced-choice secondary (ie non-DK trials,
      // where correctForced stays null and `correct` carries the truth).
      var yVal;
      if (typeof r.correctForced === 'boolean') {
        yVal = r.correctForced ? 1 : 0;
      } else {
        yVal = r.correct ? 1 : 0;
      }
      y.push(yVal);
      if (r.response === '?' || r.dontKnow === true) dontKnowCount++;
      // Chance-baseline p0: prefer the row's nChoices, fallback to a
      // sensible default when missing (older rows)
      var nC = Number.isFinite(r.nChoices) && r.nChoices > 1
        ? r.nChoices
        : (r.stimulusKind === 'tumblingE' || r.stimulusKind === 'landoltC' ? 4
            : (r.stimulusKind === 'sloan' || r.stimulusKind === 'etdrs' ? 10 : 5));
      p0.push(1.0 / nC);
    }
    return {
      X: X, y: y, p0: p0,
      dropped: dropped,
      dontKnowCount: dontKnowCount,
      dontKnowDropped: dontKnowDropped,
      dkMode: dkMode
    };
  }

  /**
   * Logistic regression by full-batch gradient descent with L2 regularisation.
   * Standardises features internally, returns coefficients in standardised
   * space + the standardisation stats (so we can apply them later).
   */
  function fitLogisticRegression(rows, features, opts) {
    opts = opts || {};
    if (!rows || !rows.length) return null;
    // Optional pre-filter by stimulus kind (audit P1-§7 per-stim models)
    var fitRows = rows;
    if (opts.stimulusKind) {
      var sk = opts.stimulusKind;
      fitRows = rows.filter(function (r) { return r.stimulusKind === sk; });
      if (!fitRows.length) {
        return { error: 'No rows for stimulusKind=' + sk };
      }
    }
    var stats = _standardize(fitRows, features);
    var prep = _prepXY(fitRows, features, stats);
    var minRows = Number.isFinite(opts.minRows) ? opts.minRows : 30;
    if (prep.X.length < minRows) {
      return { error: 'Need ≥ ' + minRows + ' rows with all features ; have only ' + prep.X.length
        + (opts.stimulusKind ? ' for ' + opts.stimulusKind : '') };
    }
    var nF = features.length;
    var w = new Array(nF + 1).fill(0);  // index 0 = intercept
    var lr = opts.learningRate || 0.05;
    var iters = opts.iterations || 3000;
    var l2 = opts.l2 || 0.001;

    // Audit P0-3 — chance-aware logistic regression :
    //   p_i  = p0_i + (1 - p0_i) · σ(z_i)
    //   d(loss)/dz = σ · (p - y) / p     (derivation in audit response)
    // This makes the model honest about the AFC chance baseline and
    // lets us mix 4-AFC / 5-AFC / 10-AFC tasks in one fit without
    // imposing the same implicit floor on all.
    for (var it = 0; it < iters; it++) {
      var grad = new Array(nF + 1).fill(0);
      for (var i = 0; i < prep.X.length; i++) {
        var z = w[0];
        for (var j = 0; j < nF; j++) z += w[j + 1] * prep.X[i][j];
        var sigma = 1 / (1 + Math.exp(-z));
        var p0i = prep.p0[i];
        var p = p0i + (1 - p0i) * sigma;
        // Numerical guard
        if (p < 1e-9) p = 1e-9;
        var err = sigma * (p - prep.y[i]) / p;
        grad[0] += err;
        for (var k = 0; k < nF; k++) grad[k + 1] += err * prep.X[i][k];
      }
      // L2 (skip intercept)
      for (var k2 = 1; k2 <= nF; k2++) grad[k2] += l2 * w[k2];
      var n = prep.X.length;
      for (var k3 = 0; k3 <= nF; k3++) w[k3] -= lr * grad[k3] / n;
      // Round 4.2.3 — projected gradient : clamp wrong-sign coefs to 0
      _applySignConstraints(w, features, SIGN_CONSTRAINTS_R);
    }

    // Training metrics — also chance-aware
    var correct = 0, logLoss = 0;
    for (var ii = 0; ii < prep.X.length; ii++) {
      var zz = w[0];
      for (var jj = 0; jj < nF; jj++) zz += w[jj + 1] * prep.X[ii][jj];
      var sigma2 = 1 / (1 + Math.exp(-zz));
      var p0ii = prep.p0[ii];
      var pp = p0ii + (1 - p0ii) * sigma2;
      var pred = pp >= 0.5 ? 1 : 0;
      if (pred === prep.y[ii]) correct++;
      logLoss += -(prep.y[ii] * Math.log(Math.max(pp, 1e-9))
                + (1 - prep.y[ii]) * Math.log(Math.max(1 - pp, 1e-9)));
    }

    var coefs = {};
    for (var ci = 0; ci < nF; ci++) coefs[features[ci]] = w[ci + 1];

    return {
      version: 'aiolsci_logistic_v2_chance_aware',
      chanceAware: true,                  // marker for predictWithModel
      stimulusKind: opts.stimulusKind || null,    // tag for per-stim routing
      intercept: w[0],
      coefs: coefs,
      standardization: stats,
      n: prep.X.length,
      dropped: prep.dropped,
      dontKnowCount: prep.dontKnowCount || 0,
      accuracy: correct / prep.X.length,
      logLoss: logLoss / prep.X.length,
      features: features.slice(),
      fittedAt: new Date().toISOString()
    };
  }

  // ─────────────────────────────────────────────────────────────────────
  //  Audit P3.1 — fit with EXPLICIT target function (no DK_MODE toggle).
  //
  //  Same machinery as fitLogisticRegression, but:
  //    - the y vector is computed from `targetFn(row)` (returns 0/1 or null)
  //    - rows where targetFn returns null are dropped (cleanly tracked)
  //    - the model carries a `targetName` tag so downstream consumers
  //      can never confuse R_AFC with R_clin
  //
  //  Wrappers fitRAfc / fitRClin below use this directly.
  // ─────────────────────────────────────────────────────────────────────
  function _prepXYWithTarget(rows, features, stats, targetFn, targetName, eligibilityFn) {
    eligibilityFn = (typeof eligibilityFn === 'function')
                      ? eligibilityFn
                      : isRowEligibleForOfficialFit;
    var X = [], y = [], p0 = [], dropped = 0, techExcluded = 0, targetMissing = 0, ineligible = 0, excludedKind = 0;
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      // Audit 2026-05-02 (post-audit external pass 4) — single eligibility
      // gate covers all the legacy cases (technicalExclusion, calibrationEligible,
      // excludeFromTraining, stimkind ban) AND the publication-strict checks
      // (templateMatchesStimulusRenderer, fontFamily, geometryVersion, renderingPath).
      if (!eligibilityFn(r)) { ineligible++; continue; }
      var yVal = targetFn(r);
      if (yVal !== 0 && yVal !== 1) { targetMissing++; continue; }
      var feats = new Array(features.length);
      var ok = true;
      for (var j = 0; j < features.length; j++) {
        var v = r[features[j]];
        if (!Number.isFinite(v)) { ok = false; break; }
        feats[j] = (v - stats[features[j]].mean) / stats[features[j]].std;
      }
      if (!ok) { dropped++; continue; }
      X.push(feats);
      y.push(yVal);
      // Chance-aware floor : 1 / nChoices (audit P0.5 strict).
      var nC = Number.isFinite(r.nChoices) && r.nChoices >= 2 ? r.nChoices : NaN;
      p0.push(Number.isFinite(nC) ? (1 / nC) : NaN);
    }
    return {
      X: X, y: y, p0: p0,
      dropped: dropped,
      techExcluded: techExcluded,
      targetMissing: targetMissing,
      targetName: targetName
    };
  }

  function fitLogisticRegressionWithTarget(rows, features, targetFn, targetName, opts) {
    opts = opts || {};
    if (!rows || !rows.length) return null;
    // Audit 2026-05-02 (post-audit external pass 4) — eligibilityFn is now
    // injectable so publication fits use isRowEligibleForPublicationFit.
    var eligibilityFn = _eligibilityFromOpts(opts);
    var fitRows = rows;
    if (opts.stimulusKind) {
      var sk = opts.stimulusKind;
      fitRows = rows.filter(function (r) { return r.stimulusKind === sk; });
      if (!fitRows.length) return { error: 'No rows for stimulusKind=' + sk };
    }
    var stats = _standardize(fitRows, features, eligibilityFn);
    var prep = _prepXYWithTarget(fitRows, features, stats, targetFn, targetName, eligibilityFn);
    var minRows = Number.isFinite(opts.minRows) ? opts.minRows : 30;
    if (prep.X.length < minRows) {
      return { error: 'Need ≥ ' + minRows + ' usable rows for ' + targetName
        + ' ; have only ' + prep.X.length };
    }
    // Refuse to fit if any p0 is non-finite (missing nChoices) — audit P0.5.
    for (var pi = 0; pi < prep.p0.length; pi++) {
      if (!Number.isFinite(prep.p0[pi])) {
        return { error: 'Row ' + pi + ' has missing/invalid nChoices ; refusing to fit ' + targetName };
      }
    }
    var nF = features.length;
    var w = new Array(nF + 1).fill(0);
    var lr = opts.learningRate || 0.05;
    var iters = opts.iterations || 3000;
    var l2 = opts.l2 || 0.001;
    for (var it = 0; it < iters; it++) {
      var grad = new Array(nF + 1).fill(0);
      for (var i = 0; i < prep.X.length; i++) {
        var z = w[0];
        for (var j = 0; j < nF; j++) z += w[j + 1] * prep.X[i][j];
        var sigma = 1 / (1 + Math.exp(-z));
        var p0i = prep.p0[i];
        var p = p0i + (1 - p0i) * sigma;
        if (p < 1e-9) p = 1e-9;
        var err = sigma * (p - prep.y[i]) / p;
        grad[0] += err;
        for (var k = 0; k < nF; k++) grad[k + 1] += err * prep.X[i][k];
      }
      for (var k2 = 1; k2 <= nF; k2++) grad[k2] += l2 * w[k2];
      var n = prep.X.length;
      for (var k3 = 0; k3 <= nF; k3++) w[k3] -= lr * grad[k3] / n;
      _applySignConstraints(w, features, SIGN_CONSTRAINTS_R);
    }
    var correct = 0, logLoss = 0;
    for (var ii = 0; ii < prep.X.length; ii++) {
      var zz = w[0];
      for (var jj = 0; jj < nF; jj++) zz += w[jj + 1] * prep.X[ii][jj];
      var sigma2 = 1 / (1 + Math.exp(-zz));
      var p0ii = prep.p0[ii];
      var pp = p0ii + (1 - p0ii) * sigma2;
      var pred = pp >= 0.5 ? 1 : 0;
      if (pred === prep.y[ii]) correct++;
      logLoss += -(prep.y[ii] * Math.log(Math.max(pp, 1e-9))
                + (1 - prep.y[ii]) * Math.log(Math.max(1 - pp, 1e-9)));
    }
    var coefs = {};
    for (var ci = 0; ci < nF; ci++) coefs[features[ci]] = w[ci + 1];
    return {
      version:      'aiolsci_logistic_v3_explicit_target',
      targetName:   targetName,
      chanceAware:  true,
      stimulusKind: opts.stimulusKind || null,
      intercept:    w[0],
      coefs:        coefs,
      standardization: stats,
      n:            prep.X.length,
      dropped:      prep.dropped,
      techExcluded: prep.techExcluded,
      targetMissing: prep.targetMissing,
      accuracy:     correct / prep.X.length,
      logLoss:      logLoss / prep.X.length,
      features:     features.slice(),
      fittedAt:     new Date().toISOString()
    };
  }

  // Audit P3.1 — explicit named wrappers.
  function fitRAfc(rows, features, opts) {
    return fitLogisticRegressionWithTarget(rows, features, targetRAfc, 'R_AFC', opts);
  }
  function fitRClin(rows, features, opts) {
    return fitLogisticRegressionWithTarget(rows, features, targetRClin, 'R_clin', opts);
  }

  // Audit 2026-05-02 (post-audit external pass 4) — publication-grade
  // wrappers. Force isRowEligibleForPublicationFit as the eligibility
  // gate so only rows with templateMatchesStimulusRenderer === true,
  // fontFamily === 'AIOLSci-SloanLike' and matching renderingPath enter
  // the production fit. Use these (not fitRAfc/fitRClin/...) for any
  // model that ships in the publication or patent submission.
  function fitPublicationRAfc(rows, features, opts) {
    var pubOpts = Object.assign({}, opts || {}, { eligibilityFn: isRowEligibleForPublicationFit });
    return fitLogisticRegressionWithTarget(rows, features, targetRAfc, 'R_AFC_pub', pubOpts);
  }
  function fitPublicationRClin(rows, features, opts) {
    var pubOpts = Object.assign({}, opts || {}, { eligibilityFn: isRowEligibleForPublicationFit });
    return fitLogisticRegressionWithTarget(rows, features, targetRClin, 'R_clin_pub', pubOpts);
  }
  function fitPublicationQuality(rows, features, opts) {
    // Audit 2026-05-02 (post-audit external pass 8 — P1-2) — return the
    // full per-stim bundle (fitAllStimuliQuality) instead of the global
    // ridge alone (fitQualityRegression). This matches what the UI button
    // does and what the auditor expects in a publication-grade Q model :
    // a global model + per-stim sub-models for sloan and etdrs, each
    // with cross-validation.
    if (typeof fitAllStimuliQuality !== 'function') return { error: 'fitAllStimuliQuality not loaded' };
    var pubOpts = Object.assign({}, opts || {}, {
      eligibilityFn:        isRowEligibleForPublicationFit,
      allowedStimulusKinds: ['sloan', 'etdrs'],
      eligibilityMode:      'publication'
    });
    return fitAllStimuliQuality(rows, features, pubOpts);
  }
  function fitPublicationUncertainty(rows, features, opts) {
    // Audit 2026-05-02 (post-audit external pass 5) — fitUncertaintyModel
    // doesn't exist ; the actual U/abstention regression is fitAbstentionRegression.
    if (typeof fitAbstentionRegression !== 'function') return { error: 'fitAbstentionRegression not loaded' };
    var pubOpts = Object.assign({}, opts || {}, { eligibilityFn: isRowEligibleForPublicationFit });
    return fitAbstentionRegression(rows, features, pubOpts);
  }
  function fitPublicationCause(rows, features, opts) {
    if (typeof fitCauseClassifier !== 'function') return { error: 'fitCauseClassifier not loaded' };
    var pubOpts = Object.assign({}, opts || {}, { eligibilityFn: isRowEligibleForPublicationFit });
    return fitCauseClassifier(rows, features, pubOpts);
  }
  function vaSweepPublicationFromTrials(trials, opts) {
    if (typeof vaSweepFromTrials !== 'function') return { error: 'vaSweepFromTrials not loaded' };
    var pubOpts = Object.assign({}, opts || {}, { eligibilityFn: isRowEligibleForPublicationFit });
    return vaSweepFromTrials(trials, pubOpts);
  }

  // ─────────────────────────────────────────────────────────────────────
  //   Round 3.1 — Group K-fold cross-validation helpers (audit P1-§5)
  //
  //   Standard "shuffle-split" CV is unsafe here because rows within the
  //   same matrix cell (same implant × pupil × vergence × stim) share the
  //   same PSF — letters drawn from one cell are correlated. We group by
  //   that compound key and put entire groups into the same fold.
  // ─────────────────────────────────────────────────────────────────────
  // Audit A8.3 (2026-05-02) — configurable group dimension.
  //
  //   compound  → [session × implant × vergence × pupil × stim]   (default, most conservative)
  //   examiner  → r.examinerId   (cross-examiner generalisation)
  //   iol       → r.implantId    (cross-IOL generalisation)
  //   session   → r.session      (cross-session generalisation)
  //   stim      → r.stimulusKind (cross-stimulus generalisation)
  //
  // For the publication, run CV with groupBy='examiner' to demonstrate
  // that the model generalises across raters, then with 'iol' for
  // cross-implant generalisation.
  function rowGroupKey(r, dimension) {
    if (!dimension || dimension === 'compound') {
      return [
        r.session || 's',
        r.implantId || 'imp',
        Number.isFinite(r.vergence) ? r.vergence.toFixed(2) : 'v',
        Number.isFinite(r.pupil) ? r.pupil.toFixed(1) : 'p',
        r.stimulusKind || 'stim'
      ].join('|');
    }
    if (dimension === 'examiner') return r.examinerId || 'exam_unknown';
    if (dimension === 'iol')      return r.implantId  || 'iol_unknown';
    if (dimension === 'session')  return r.session    || 'sess_unknown';
    if (dimension === 'stim')     return r.stimulusKind || 'stim_unknown';
    return 'group_default';
  }

  function makeGroupFolds(rows, k, dimension, opts) {
    k = k || 5;
    opts = opts || {};
    var groups = {};
    rows.forEach(function (r) {
      var g = rowGroupKey(r, dimension);
      if (!groups[g]) groups[g] = [];
      groups[g].push(r);
    });
    var keys = Object.keys(groups);

    // Audit 2026-05-05 (B1.5 — Claude Opus software review) — stratified
    // group K-fold.
    //
    // Previous behaviour : keys were sorted by hash and assigned
    // round-robin (`folds[idx % k]`). With small N, one fold could end
    // up with 0 positives → logloss undefined, Brier infinite, AUC NaN.
    // The fit silently succeeded ; the CV silently died.
    //
    // New behaviour : sort groups by their **majority outcome** then by
    // hash, and assign round-robin. This guarantees that positives and
    // negatives are interleaved across folds. With k=5 and a 30/70 class
    // split, every fold is now guaranteed to have ≥ 1 positive and ≥ 1
    // negative as long as N ≥ 5 × max(class_count_minority/k, 1).
    //
    // Provide opts.targetFn(row) → 0/1 to enable stratification.
    // When opts.targetFn is absent, falls back to legacy hash-sort behaviour.
    function _hashKey(s) {
      var h = 0;
      for (var i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
      return h;
    }
    if (typeof opts.targetFn === 'function') {
      // Stratified path : compute majority outcome per group.
      var majByGroup = {};
      keys.forEach(function (g) {
        var pos = 0, neg = 0;
        groups[g].forEach(function (r) {
          var t = opts.targetFn(r);
          if (t === 1) pos++; else if (t === 0) neg++;
        });
        majByGroup[g] = (pos > neg) ? 1 : (neg > pos) ? 0 : -1;  // -1 = tie
      });
      // Sort : primary by majority class, secondary by hash. This puts
      // all positives groups together, all negatives together, all ties
      // together — and the round-robin then interleaves them across folds.
      keys.sort(function (a, b) {
        var ma = majByGroup[a], mb = majByGroup[b];
        if (ma !== mb) return ma - mb;
        return _hashKey(a) - _hashKey(b);
      });
    } else {
      // Legacy : hash-sort (deterministic but not stratified).
      keys.sort(function (a, b) { return _hashKey(a) - _hashKey(b); });
    }

    var folds = [];
    for (var f = 0; f < k; f++) folds.push([]);
    keys.forEach(function (g, idx) {
      folds[idx % k] = folds[idx % k].concat(groups[g]);
    });

    // Audit 2026-05-05 — sanity check : with stratification active, every
    // fold should have ≥1 of each class (when both classes are present
    // in the global dataset). Emit a one-time warning if a fold ended
    // up with 0 of one class — the CV log-loss / Brier on that fold
    // will be NaN.
    if (typeof opts.targetFn === 'function' && typeof console !== 'undefined' && console.warn) {
      var totalPos = 0, totalNeg = 0;
      rows.forEach(function (r) {
        var t = opts.targetFn(r);
        if (t === 1) totalPos++; else if (t === 0) totalNeg++;
      });
      if (totalPos > 0 && totalNeg > 0) {
        for (var ff = 0; ff < k; ff++) {
          var fp = 0, fn = 0;
          folds[ff].forEach(function (r) {
            var t = opts.targetFn(r);
            if (t === 1) fp++; else if (t === 0) fn++;
          });
          if (fp === 0 || fn === 0) {
            console.warn('[calibration] fold ' + ff + ' has degenerate class '
              + 'balance (pos=' + fp + ', neg=' + fn + '). CV metrics on '
              + 'this fold will be NaN. Consider a smaller k or more '
              + 'training data.');
          }
        }
      }
    }
    return folds;
  }

  /** Cross-validate a logistic regression model. Returns aggregated
   *  metrics over k folds, plus the number of folds that actually fit
   *  (some may fail with too-few rows). */
  function crossValidateLogistic(rows, features, opts) {
    opts = opts || {};
    var k = opts.kFolds || 5;
    // Audit A8.3 — opts.groupBy ∈ {'compound', 'examiner', 'iol', 'session', 'stim'}.
    // Default 'compound' preserves the legacy behaviour. For publication
    // CV reports, run additional passes with 'examiner' and 'iol' to
    // demonstrate cross-rater and cross-implant generalisation.
    var groupBy = opts.groupBy || 'compound';
    var folds = makeGroupFolds(rows, k, groupBy);

    var nGroups = (function () {
      var s = {};
      rows.forEach(function (r) { s[rowGroupKey(r, groupBy)] = 1; });
      return Object.keys(s).length;
    })();
    var nSessions = (function () {
      var s = {};
      rows.forEach(function (r) { if (r.session) s[r.session] = 1; });
      return Object.keys(s).length;
    })();

    // Round 4.1.3 audit fix — keep "Don't know" responses in the CV
    // metrics, consistent with their inclusion in the fit. Excluding
    // them here while including them at fit time inflated the apparent
    // CV performance. We track the count separately for diagnostics.
    //
    // Round 7.1.E — Honour the global DK mode (forced-choice excludes DK
    // from CV too, clinical keeps them as y=0). The fit and CV must use
    // the SAME convention or CV metrics become misleading again.
    var dkMode = getDontKnowMode();
    var allP = [], allY = [], allDK = [], foldsOk = 0, foldsErr = [];
    var dontKnowCount = 0, dontKnowDropped = 0;
    for (var fi = 0; fi < folds.length; fi++) {
      var test = folds[fi];
      var train = [];
      for (var fj = 0; fj < folds.length; fj++) if (fj !== fi) train = train.concat(folds[fj]);

      // Disable the version filter at this level — caller already filtered
      var m = fitLogisticRegression(train, features, {
        allowAnyVersion: true,
        minRows: opts.foldMinRows || 20
      });
      if (!m || m.error) { foldsErr.push(m && m.error); continue; }
      foldsOk++;

      // Predict on test rows. DK handling matches the fit's mode.
      for (var ti = 0; ti < test.length; ti++) {
        var r = test[ti];
        // Audit P0.1 (2026-05-02) — unified eligibility gate (was only
        // checking r.technicalExclusion, allowing Landolt 8-AFC ISO and
        // calibrationEligible=false rows to pollute CV metrics).
        if (!isRowEligibleForOfficialFit(r)) continue;
        var isDK = (r.response === '?' || r.dontKnow === true);
        if (dkMode === 'forced-choice' && isDK) { dontKnowDropped++; continue; }
        var feat = {};
        var ok = true;
        for (var fk = 0; fk < features.length; fk++) {
          var v = r[features[fk]];
          if (!Number.isFinite(v)) { ok = false; break; }
          feat[features[fk]] = v;
        }
        if (!ok) continue;
        var nC = Number.isFinite(r.nChoices) && r.nChoices > 1 ? r.nChoices : 5;
        var p = predictWithModel(m, feat, nC);
        if (!Number.isFinite(p)) continue;
        allP.push(p);
        // Audit P0.4 — use the SAME target as the fit (_prepXY).
        // Prefer correctForced when available, fall back to correct.
        var yTrue;
        if (typeof r.correctForced === 'boolean') {
          yTrue = r.correctForced ? 1 : 0;
        } else {
          yTrue = r.correct ? 1 : 0;
        }
        allY.push(yTrue);
        allDK.push(isDK ? 1 : 0);
        if (isDK) dontKnowCount++;
      }
    }

    if (!allP.length) return { error: 'No CV predictions', foldsOk: foldsOk, foldsErr: foldsErr, nGroups: nGroups };

    // Aggregate metrics
    var n = allP.length;
    var sumLL = 0, sumBrier = 0, correct = 0;
    // Forced-choice subset (excluding Don't know) for a clean AFC metric
    var sumLL_fc = 0, sumBrier_fc = 0, correct_fc = 0, n_fc = 0;
    for (var i = 0; i < n; i++) {
      var pi = Math.max(1e-9, Math.min(1 - 1e-9, allP[i]));
      var yi = allY[i];
      var ll = -(yi * Math.log(pi) + (1 - yi) * Math.log(1 - pi));
      var br = (allP[i] - yi) * (allP[i] - yi);
      var ok = ((allP[i] >= 0.5 ? 1 : 0) === yi) ? 1 : 0;
      sumLL    += ll;
      sumBrier += br;
      correct  += ok;
      if (!allDK[i]) {
        sumLL_fc    += ll;
        sumBrier_fc += br;
        correct_fc  += ok;
        n_fc++;
      }
    }
    // Calibration slope/intercept : logistic regression of y on logit(p)
    // (one-feature logistic, closed-form via Newton would be fine but a
    // simple gradient descent suffices given small dataset).
    var calSlope = 1.0, calIntercept = 0.0;
    (function () {
      var x = allP.map(function (pp) { return Math.log(Math.max(1e-9, pp) / Math.max(1e-9, 1 - pp)); });
      var w0 = 0, w1 = 1;     // start at perfect calibration
      var lr = 0.05;
      for (var it = 0; it < 200; it++) {
        var g0 = 0, g1 = 0;
        for (var ii = 0; ii < n; ii++) {
          var z = w0 + w1 * x[ii];
          var pp = 1 / (1 + Math.exp(-z));
          var err = pp - allY[ii];
          g0 += err;
          g1 += err * x[ii];
        }
        w0 -= lr * g0 / n;
        w1 -= lr * g1 / n;
      }
      calIntercept = w0;
      calSlope = w1;
    })();

    // Audit A8.3 (2026-05-02) — Reliability (calibration) curve.
    //
    // Hosmer-Lemeshow style binning : split predicted probabilities into
    // 10 equal-width bins (0-0.1, 0.1-0.2, ... 0.9-1.0). For each bin,
    // report (predMean, obsMean, count). A perfectly calibrated model
    // has predMean ≈ obsMean for every bin → points fall on y=x diagonal.
    //
    // Hosmer-Lemeshow chi-square statistic :
    //     H = Σ_bin [ (O - E)² / (E · (1 - E/n_bin)) ]
    // with O = observed positives in bin, E = expected = sum(p) in bin,
    // n_bin = bin count. Compared to χ²(8) for 10 bins (df = bins - 2).
    var nBins = 10;
    var binSumP = new Float64Array(nBins);
    var binSumY = new Float64Array(nBins);
    var binCount = new Int32Array(nBins);
    for (var ri = 0; ri < n; ri++) {
      var pri = allP[ri];
      var b = Math.floor(pri * nBins);
      if (b < 0) b = 0;
      if (b >= nBins) b = nBins - 1;
      binSumP[b] += pri;
      binSumY[b] += allY[ri];
      binCount[b]++;
    }
    var reliabilityCurve = [];
    var hlChiSq = 0;
    for (var bi = 0; bi < nBins; bi++) {
      var nb = binCount[bi];
      if (nb < 1) continue;
      var pMean = binSumP[bi] / nb;
      var yMean = binSumY[bi] / nb;
      reliabilityCurve.push({
        binIndex: bi,
        binLow: bi / nBins,
        binHigh: (bi + 1) / nBins,
        predMean: pMean,
        obsMean: yMean,
        count: nb
      });
      // HL contribution. Skip bins where pMean is at the [0,1] boundary
      // (denominator → 0).
      if (pMean > 0.001 && pMean < 0.999) {
        var O = binSumY[bi];
        var E = binSumP[bi];
        var denom = E * (1 - pMean);
        if (denom > 1e-9) hlChiSq += (O - E) * (O - E) / denom;
      }
    }

    return {
      n: n,
      kFolds: k,
      groupBy: groupBy,                          // audit A8.3
      foldsOk: foldsOk,
      foldsErr: foldsErr,
      nGroups: nGroups,
      nSessions: nSessions,
      cvLogLoss: sumLL / n,
      cvBrier: sumBrier / n,
      cvAccuracy: correct / n,
      cvCalibrationSlope: calSlope,
      cvCalibrationIntercept: calIntercept,
      // Audit A8.3 — reliability curve (decile binning) + Hosmer-Lemeshow
      reliabilityCurve: reliabilityCurve,
      hosmerLemeshowChiSq: hlChiSq,
      hosmerLemeshowDf: Math.max(1, reliabilityCurve.length - 2),
      // Round 4.1.3 — forced-choice-only sub-metrics (excl. Don't know)
      cvDontKnowCount: dontKnowCount,
      cvForcedChoice: n_fc > 0 ? {
        n: n_fc,
        cvLogLoss: sumLL_fc / n_fc,
        cvBrier: sumBrier_fc / n_fc,
        cvAccuracy: correct_fc / n_fc
      } : null
    };
  }

  // ─────────────────────────────────────────────────────────────────
  //  Audit P0.2 (2026-05-02 PM) — TARGET-SPECIFIC cross-validation.
  //
  //  The legacy crossValidateLogistic() above uses fitLogisticRegression()
  //  + _prepXY which depend on the global DK_MODE convention. For
  //  publication-grade reports we MUST use the same explicit target as
  //  the fitted model (targetRAfc or targetRClin) so the metrics actually
  //  describe the model that's being deployed.
  //
  //  This function calls fitLogisticRegressionWithTarget for each fold
  //  (training a model with the explicit target), then evaluates the
  //  fold's test set using the SAME target. No DK_MODE legacy path.
  //
  //  Usage :
  //    var cv = crossValidateLogisticWithTarget(rows, features,
  //                targetRAfc, 'R_AFC', { kFolds: 5, groupBy: 'examiner' });
  //    console.log(cv.cvLogLoss, cv.cvBrier, cv.cvAccuracy);
  // ─────────────────────────────────────────────────────────────────
  function crossValidateLogisticWithTarget(rows, features, targetFn, targetName, opts) {
    opts = opts || {};
    var k = opts.kFolds || 5;
    var groupBy = opts.groupBy || 'compound';
    // Audit 2026-05-02 (post-audit external pass 3) — INJECTABLE eligibility
    // function. Defaults to the official-fit gate but publication-grade
    // callers pass isRowEligibleForPublicationFit so the strict filter
    // (fontFamily, geometryVersion, templateMatch) is actually enforced.
    var eligibleFn = (typeof opts.eligibilityFn === 'function')
                       ? opts.eligibilityFn
                       : isRowEligibleForOfficialFit;
    // Pre-filter to eligible rows so folds don't waste capacity on
    // rows that will be dropped at fit time.
    var eligible = rows.filter(eligibleFn);
    if (!eligible.length) {
      return { error: 'no_eligible_rows', nInput: rows.length,
               eligibilityName: (eligibleFn === isRowEligibleForPublicationFit
                                  ? 'publication' : 'official') };
    }
    var folds = makeGroupFolds(eligible, k, groupBy);
    var nGroups = (function () {
      var s = {};
      eligible.forEach(function (r) { s[rowGroupKey(r, groupBy)] = 1; });
      return Object.keys(s).length;
    })();
    var nSessions = (function () {
      var s = {};
      eligible.forEach(function (r) { if (r.session) s[r.session] = 1; });
      return Object.keys(s).length;
    })();

    var allP = [], allY = [], foldsOk = 0, foldsErr = [];
    for (var fi = 0; fi < folds.length; fi++) {
      var test = folds[fi];
      var train = [];
      for (var fj = 0; fj < folds.length; fj++) if (fj !== fi) train = train.concat(folds[fj]);

      var m = fitLogisticRegressionWithTarget(train, features, targetFn, targetName, {
        minRows: opts.foldMinRows || 20
      });
      if (!m || m.error) { foldsErr.push(m && m.error); continue; }
      foldsOk++;

      // Test predictions with the SAME target as training.
      for (var ti = 0; ti < test.length; ti++) {
        var r = test[ti];
        if (!eligibleFn(r)) continue;
        var feat = {};
        var ok = true;
        for (var fk = 0; fk < features.length; fk++) {
          var v = r[features[fk]];
          if (!Number.isFinite(v)) { ok = false; break; }
          feat[features[fk]] = v;
        }
        if (!ok) continue;
        var nC = Number.isFinite(r.nChoices) && r.nChoices > 1 ? r.nChoices : NaN;
        if (!Number.isFinite(nC)) continue;   // strict P0.5 — no fallback
        var p = predictWithModel(m, feat, nC);
        if (!Number.isFinite(p)) continue;
        var yTrue = targetFn(r);
        if (!Number.isFinite(yTrue)) continue;
        allP.push(p);
        allY.push(yTrue);
      }
    }

    if (!allP.length) {
      return { error: 'no_predictions', foldsOk: foldsOk, foldsErr: foldsErr,
               nGroups: nGroups, targetName: targetName };
    }

    var n = allP.length;
    var sumLL = 0, sumBrier = 0, correct = 0;
    for (var i = 0; i < n; i++) {
      var pi = Math.max(1e-9, Math.min(1 - 1e-9, allP[i]));
      var yi = allY[i];
      sumLL    += -(yi * Math.log(pi) + (1 - yi) * Math.log(1 - pi));
      sumBrier += (allP[i] - yi) * (allP[i] - yi);
      correct  += ((allP[i] >= 0.5 ? 1 : 0) === yi) ? 1 : 0;
    }

    // Calibration slope/intercept (one-feature logistic on logit(p))
    var calSlope = 1.0, calIntercept = 0.0;
    (function () {
      var x = allP.map(function (pp) { return Math.log(Math.max(1e-9, pp) / Math.max(1e-9, 1 - pp)); });
      var w0 = 0, w1 = 1;
      var lr = 0.05;
      for (var it = 0; it < 200; it++) {
        var g0 = 0, g1 = 0;
        for (var ii = 0; ii < n; ii++) {
          var z = w0 + w1 * x[ii];
          var pp = 1 / (1 + Math.exp(-z));
          var err = pp - allY[ii];
          g0 += err;
          g1 += err * x[ii];
        }
        w0 -= lr * g0 / n;
        w1 -= lr * g1 / n;
      }
      calIntercept = w0;
      calSlope = w1;
    })();

    // Reliability curve (decile binning) + Hosmer-Lemeshow
    var nBins = 10;
    var binSumP = new Float64Array(nBins);
    var binSumY = new Float64Array(nBins);
    var binCount = new Int32Array(nBins);
    for (var ri = 0; ri < n; ri++) {
      var pri = allP[ri];
      var b = Math.floor(pri * nBins);
      if (b < 0) b = 0;
      if (b >= nBins) b = nBins - 1;
      binSumP[b] += pri;
      binSumY[b] += allY[ri];
      binCount[b]++;
    }
    var reliabilityCurve = [];
    var hlChiSq = 0;
    for (var bi = 0; bi < nBins; bi++) {
      var nb = binCount[bi];
      if (nb < 1) continue;
      var pMean = binSumP[bi] / nb;
      var yMean = binSumY[bi] / nb;
      reliabilityCurve.push({
        binIndex: bi, binLow: bi / nBins, binHigh: (bi + 1) / nBins,
        predMean: pMean, obsMean: yMean, count: nb
      });
      if (pMean > 0.001 && pMean < 0.999) {
        var O = binSumY[bi];
        var E = binSumP[bi];
        var denom = E * (1 - pMean);
        if (denom > 1e-9) hlChiSq += (O - E) * (O - E) / denom;
      }
    }

    return {
      version:       'aiolsci_cv_target_v1',
      targetName:    targetName,
      n:             n,
      kFolds:        k,
      groupBy:       groupBy,
      foldsOk:       foldsOk,
      foldsErr:      foldsErr,
      nGroups:       nGroups,
      nSessions:     nSessions,
      cvLogLoss:     sumLL / n,
      cvBrier:       sumBrier / n,
      cvAccuracy:    correct / n,
      cvCalibrationSlope:     calSlope,
      cvCalibrationIntercept: calIntercept,
      reliabilityCurve:    reliabilityCurve,
      hosmerLemeshowChiSq: hlChiSq,
      hosmerLemeshowDf:    Math.max(1, reliabilityCurve.length - 2)
    };
  }

  // ─────────────────────────────────────────────────────────────────
  //  Audit A8.3 + P0.2 (2026-05-02) — Publication-grade CV report.
  //
  //  Runs target-specific cross-validation under MULTIPLE grouping
  //  schemes and bundles the results into one manuscript-ready report.
  //  The default target is R_AFC (the model the calibration tool fits
  //  by default) — pass opts.targetFn / opts.targetName to use R_clin
  //  or any other custom target.
  // ─────────────────────────────────────────────────────────────────
  function crossValidatePublicationGrade(rows, features, opts) {
    opts = opts || {};
    var k = opts.kFolds || 5;
    var dimensions = opts.dimensions || ['compound', 'examiner', 'iol', 'session', 'stim'];
    // Audit P0.2 — default to R_AFC target (the deployed model). Caller
    // can override with opts.targetFn + opts.targetName for R_clin.
    var targetFn   = opts.targetFn   || targetRAfc;
    var targetName = opts.targetName || 'R_AFC';
    // Audit 2026-05-02 (post-audit external pass 3) — publication-grade
    // CV MUST use the strict eligibility filter (not the official-fit
    // gate). This rejects rows where fontFamily/optotypeGeometryVersion
    // don't match AIOLSci-SloanLike or where templateMatchesStimulusRenderer
    // is null/false. Caller can override with opts.eligibilityFn for
    // diagnostic runs.
    var eligibilityFn = opts.eligibilityFn || isRowEligibleForPublicationFit;
    var report = {
      version:    'aiolsci_cv_pub_v3_strict',
      targetName: targetName,
      timestamp:  new Date().toISOString(),
      kFolds:     k,
      nRowsTotal: rows.length,
      eligibilityFn: (eligibilityFn === isRowEligibleForPublicationFit
                      ? 'isRowEligibleForPublicationFit'
                      : (eligibilityFn === isRowEligibleForOfficialFit
                          ? 'isRowEligibleForOfficialFit'
                          : 'custom')),
      nRowsEligible: rows.filter(eligibilityFn).length,
      perGrouping: {}
    };
    dimensions.forEach(function (dim) {
      try {
        var cv = crossValidateLogisticWithTarget(rows, features, targetFn, targetName,
                                                 { kFolds: k, groupBy: dim,
                                                   eligibilityFn: eligibilityFn });
        report.perGrouping[dim] = cv;
      } catch (e) {
        report.perGrouping[dim] = { error: (e && e.message) || String(e) };
      }
    });
    report.summary = {};
    var keys = ['n', 'nGroups', 'cvLogLoss', 'cvBrier', 'cvAccuracy',
                'cvCalibrationSlope', 'cvCalibrationIntercept',
                'hosmerLemeshowChiSq'];
    keys.forEach(function (k0) {
      report.summary[k0] = {};
      dimensions.forEach(function (d) {
        var cv = report.perGrouping[d];
        report.summary[k0][d] = (cv && Number.isFinite(cv[k0])) ? cv[k0] : null;
      });
    });
    return report;
  }

  /** Cross-validate the Q-score ridge regression. */
  function crossValidateQuality(rows, features, opts) {
    opts = opts || {};
    var k = opts.kFolds || 5;
    // Audit 2026-05-02 (post-audit external pass 6 — P0-3) — eligibilityFn injectable.
    var eligibilityFn = _eligibilityFromOpts(opts);
    var folds = makeGroupFolds(rows, k);

    var allPred = [], allY = [], foldsOk = 0, foldsErr = [];
    for (var fi = 0; fi < folds.length; fi++) {
      var test = folds[fi];
      var train = [];
      for (var fj = 0; fj < folds.length; fj++) if (fj !== fi) train = train.concat(folds[fj]);

      var m = fitQualityRegression(train, features, Object.assign({}, opts, {
        allowAnyVersion: true,
        minRows: opts.foldMinRows || 15
      }));
      if (!m || m.error) { foldsErr.push(m && m.error); continue; }
      foldsOk++;

      for (var ti = 0; ti < test.length; ti++) {
        var r = test[ti];
        if (!eligibilityFn(r)) continue;
        if (!Number.isFinite(r.qualityRating)) continue;
        var feat = {};
        var ok = true;
        for (var fk = 0; fk < features.length; fk++) {
          var v = r[features[fk]];
          if (!Number.isFinite(v)) { ok = false; break; }
          feat[features[fk]] = v;
        }
        if (!ok) continue;
        // Predict factor (z = intercept + sum coef × standardised(feat))
        var z = m.intercept;
        var ok2 = true;
        m.features.forEach(function (f) {
          var s = m.standardization[f];
          if (!s) { ok2 = false; return; }
          z += m.coefs[f] * ((feat[f] - s.mean) / s.std);
        });
        if (!ok2) continue;
        var pred = z;
        if (pred < 0) pred = 0;
        if (pred > 1) pred = 1;
        allPred.push(pred);
        allY.push((r.qualityRating - 1) / 4);
      }
    }

    if (!allPred.length) return { error: 'No Q-CV predictions', foldsOk: foldsOk, foldsErr: foldsErr };

    var n = allPred.length;
    var sse = 0, sst = 0, ymean = 0;
    for (var i = 0; i < n; i++) ymean += allY[i];
    ymean /= n;
    for (var ii = 0; ii < n; ii++) {
      sse += (allPred[ii] - allY[ii]) * (allPred[ii] - allY[ii]);
      sst += (allY[ii] - ymean) * (allY[ii] - ymean);
    }
    return {
      n: n,
      kFolds: k,
      foldsOk: foldsOk,
      foldsErr: foldsErr,
      cvRmse: Math.sqrt(sse / n),       // on (rating-1)/4 ∈ [0,1] scale
      cvR2:   sst > 1e-9 ? 1 - sse / sst : NaN
    };
  }

  // ─────────────────────────────────────────────────────────────────────
  //   Per-stimulus calibration models (audit P1-§7)
  //
  //   Returns a "model bundle" :
  //   {
  //     version: 'aiolsci_logistic_v3_per_stim',
  //     chanceAware: true,
  //     globalModel: { ...flat model fitted on ALL stim rows },
  //     stimModels: { letters: {...}, etdrs: {...}, sloan: {...},
  //                   tumblingE: {...}, landoltC: {...} },
  //     stimErrors: { stimKind: 'reason' }   // for stims with too few rows
  //   }
  //   predictCalibratedScore picks the stim-specific model when available
  //   and falls back to globalModel otherwise.
  // ─────────────────────────────────────────────────────────────────────
  function fitAllStimuli(rows, features, opts) {
    opts = opts || {};
    // Round 4.2.1 — pTrue added (raw template-observer probability for
    // the true letter) for richer regression. contrastReserve is kept
    // for backward-compatibility with legacy rows. contrastLogReserve
    // is available but only present in feature_v3 rows; the prepXY drop
    // logic auto-handles missing features.
    //
    // Audit 2026-05-05 (B1.3 — Claude Opus software review) — pTrue
    // and margin are mathematically near-redundant : pTrue is the
    // softmax of the same similarity vector whose top-2 difference
    // is margin. With β=6.0 and clean stimuli, their correlation is
    // typically r > 0.85. At 7 features and ~111 trials (~7 EPV), this
    // multi-collinearity is at the boundary of unbiased coefficients.
    //
    // Opus recommends dropping pTrue and keeping margin (more
    // interpretable for clinicians). We expose this as an opt-in flag
    // to avoid invalidating existing models trained with both :
    //   opts.dropRedundantR === true → use 6 features (no pTrue)
    //   default                       → use 7 features (legacy, with pTrue)
    //
    // For publication-grade fits, opts.dropRedundantR is forced true
    // by the publication-fit wrappers (see fitPublicationRAfc and
    // fitPublicationRClin).
    if (opts.dropRedundantR === true) {
      features = features || ['margin', 'contrastReserve', 'phaseBad',
                              'ghostSharp', 'ghostBroad', 'topologyError'];
    } else {
      features = features || ['pTrue', 'margin', 'contrastReserve', 'phaseBad',
                              'ghostSharp', 'ghostBroad', 'topologyError'];
    }
    var perStimMin = Number.isFinite(opts.perStimMinRows) ? opts.perStimMinRows : 50;
    var globalMin  = Number.isFinite(opts.minRows) ? opts.minRows : 30;
    // Round 2.4 — smart per-stim version filter.
    //
    //   Most of the audit changes (topology shrinkage, Q-score formula,
    //   anti-leakage) do NOT affect the regression features used by the
    //   R-model. They only changed how pTrue is COMPUTED — but pTrue
    //   itself isn't a model feature, just a sub-product. The features
    //   the model uses (margin, contrastReserve, phaseBad, ghost*,
    //   topologyError) were stored identically across script versions.
    //
    //   The ONE genuinely poisoned subset is pre-v3 Tumbling E rows —
    //   the vertical opening labels (up/down) were swapped before
    //   round 2.3. So we exclude those specifically and keep the rest.
    //
    //   Override : opts.strictSchemaVersion=true → fall back to the strict
    //   featureSchemaVersion='feature_v3' filter. opts.allowAnyVersion=true
    //   → keep everything (debug only).
    var beforeFilter = rows.length;
    var droppedTumbE = 0;
    if (opts.strictSchemaVersion) {
      rows = rows.filter(function (r) {
        return r.featureSchemaVersion === FEATURE_SCHEMA_VERSION;
      });
    } else if (!opts.allowAnyVersion) {
      rows = rows.filter(function (r) {
        if (r.stimulusKind === 'tumblingE'
            && r.featureSchemaVersion !== FEATURE_SCHEMA_VERSION) {
          droppedTumbE++;
          return false;
        }
        return true;
      });
    }
    if (typeof console !== 'undefined' && console.info) {
      var modeLbl = opts.allowAnyVersion ? 'ALL (debug)'
                  : opts.strictSchemaVersion ? 'STRICT v3'
                  : 'SMART (drop pre-v3 tumblingE)';
      console.info('[calibration] R-fit filter (' + modeLbl + ') : '
        + rows.length + ' / ' + beforeFilter + ' rows kept'
        + (droppedTumbE ? ' · dropped ' + droppedTumbE + ' pre-v3 tumblingE rows' : ''));
    }

    var bundle = {
      version: 'aiolsci_logistic_v3_per_stim',
      chanceAware: true,
      globalModel: null,
      stimModels: {},
      stimErrors: {},
      features: features.slice(),
      fittedAt: new Date().toISOString()
    };

    // Always fit a global model as fallback
    var globalModel = fitLogisticRegression(rows, features, { minRows: globalMin });
    if (globalModel && !globalModel.error) {
      bundle.globalModel = globalModel;
      // Round 3.1 — attach CV metrics on the global model
      if (opts.cv !== false) {
        try {
          var cv = crossValidateLogistic(rows, features, { kFolds: opts.kFolds || 5 });
          if (cv && !cv.error) {
            globalModel.cvLogLoss = cv.cvLogLoss;
            globalModel.cvBrier = cv.cvBrier;
            globalModel.cvAccuracy = cv.cvAccuracy;
            globalModel.cvCalibrationSlope = cv.cvCalibrationSlope;
            globalModel.cvCalibrationIntercept = cv.cvCalibrationIntercept;
            globalModel.cvN = cv.n;
            globalModel.cvFoldsOk = cv.foldsOk;
            globalModel.cvNGroups = cv.nGroups;
            globalModel.cvNSessions = cv.nSessions;
            globalModel.cvDontKnowCount = cv.cvDontKnowCount;
            globalModel.cvForcedChoice   = cv.cvForcedChoice;
          }
        } catch (e) { /* CV is optional, never fatal */ }
      }
    } else if (globalModel && globalModel.error) {
      bundle.stimErrors._global = globalModel.error;
    }

    // Fit per-stimulus models when each has enough data
    var stimKinds = ['letters', 'etdrs', 'sloan', 'tumblingE', 'landoltC'];
    stimKinds.forEach(function (sk) {
      var m = fitLogisticRegression(rows, features, {
        stimulusKind: sk,
        minRows: perStimMin
      });
      if (m && !m.error) {
        bundle.stimModels[sk] = m;
        // CV per-stim
        if (opts.cv !== false) {
          try {
            var stimRows = rows.filter(function (r) { return r.stimulusKind === sk; });
            var cv2 = crossValidateLogistic(stimRows, features, { kFolds: opts.kFolds || 5 });
            if (cv2 && !cv2.error) {
              m.cvLogLoss = cv2.cvLogLoss;
              m.cvBrier = cv2.cvBrier;
              m.cvAccuracy = cv2.cvAccuracy;
              m.cvCalibrationSlope = cv2.cvCalibrationSlope;
              m.cvCalibrationIntercept = cv2.cvCalibrationIntercept;
              m.cvN = cv2.n;
              m.cvFoldsOk = cv2.foldsOk;
              m.cvNGroups = cv2.nGroups;
              m.cvDontKnowCount = cv2.cvDontKnowCount;
              m.cvForcedChoice  = cv2.cvForcedChoice;
            }
          } catch (e) { /* */ }
        }
      } else if (m && m.error) {
        bundle.stimErrors[sk] = m.error;
      }
    });

    return bundle;
  }

  // In-memory model — authoritative when localStorage is blocked
  // (Blob URL "blob:null/..." opaque origin denies localStorage access).
  var _modelInMemory = null;
  // Audit P3.1 — separate in-memory caches for the AFC / Clin slots.
  var _modelAfcInMemory  = null;
  var _modelClinInMemory = null;

  function saveModel(model) {
    _modelInMemory = model;     // always set in-memory (works regardless of storage)
    try { localStorage.setItem(MODEL_KEY, JSON.stringify(model)); }
    catch (e) { /* silent — in-memory is authoritative */ }
  }
  function loadModel() {
    // Audit A4.4 — prefer the R_AFC model (canonical) over the legacy
    // DK_MODE-driven model when both exist. Calls to loadModel() from
    // imageQuality.js and the prediction path will therefore now use
    // the R_AFC slot automatically.
    var afc = loadModelAfc();
    if (afc) return afc;
    if (_modelInMemory) return _modelInMemory;
    try {
      var raw = localStorage.getItem(MODEL_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        // RQ-P1-05 — validate before caching.
        var vr = validateModelBundle(parsed);
        if (!vr.ok) {
          if (typeof console !== 'undefined' && console.warn) {
            console.warn('[calibration] loadModel REFUSED — invalid bundle :',
                         vr.errors.join(' · '));
          }
          return null;
        }
        _modelInMemory = parsed;
        return _modelInMemory;
      }
      return null;
    } catch (e) { return null; }
  }
  // Audit A4.4 — explicit accessor for callers that want the LEGACY
  // (DK_MODE-driven) model only ; rare, normally for diagnostics.
  function loadModelLegacy() {
    if (_modelInMemory) return _modelInMemory;
    try {
      var raw = localStorage.getItem(MODEL_KEY);
      if (raw) { _modelInMemory = JSON.parse(raw); return _modelInMemory; }
      return null;
    } catch (e) { return null; }
  }

  // Audit P3.1 — explicit save/load for AFC and Clin slots.
  function saveModelAfc(model) {
    _modelAfcInMemory = model;
    try { localStorage.setItem(MODEL_KEY_AFC, JSON.stringify(model)); }
    catch (e) {}
  }
  function loadModelAfc() {
    if (_modelAfcInMemory) return _modelAfcInMemory;
    try {
      var raw = localStorage.getItem(MODEL_KEY_AFC);
      if (raw) {
        var parsed = JSON.parse(raw);
        // 2026-05-11 (Phase RQ-P1-05 — audit Round 16) — validate before caching.
        // A persisted bundle with std=0 or other structural defects must be
        // refused at load time, not silently propagated to predictCalibratedScore.
        var vr = validateModelBundle(parsed);
        if (!vr.ok) {
          if (typeof console !== 'undefined' && console.warn) {
            console.warn('[calibration] loadModelAfc REFUSED — invalid bundle :',
                         vr.errors.join(' · '));
          }
          return null;       // treat as no-model
        }
        _modelAfcInMemory = parsed;
        return _modelAfcInMemory;
      }
      return null;
    } catch (e) { return null; }
  }
  function saveModelClin(model) {
    _modelClinInMemory = model;
    try { localStorage.setItem(MODEL_KEY_CLIN, JSON.stringify(model)); }
    catch (e) {}
  }
  function loadModelClin() {
    if (_modelClinInMemory) return _modelClinInMemory;
    try {
      var raw = localStorage.getItem(MODEL_KEY_CLIN);
      if (raw) {
        var parsed = JSON.parse(raw);
        // RQ-P1-05 — validate before caching.
        var vr = validateModelBundle(parsed);
        if (!vr.ok) {
          if (typeof console !== 'undefined' && console.warn) {
            console.warn('[calibration] loadModelClin REFUSED — invalid bundle :',
                         vr.errors.join(' · '));
          }
          return null;
        }
        _modelClinInMemory = parsed;
        return _modelClinInMemory;
      }
      return null;
    } catch (e) { return null; }
  }

  // ─────────────────────────────────────────────────────────────────────
  //   Quality-score (Q-score) regression — audit P1-§7
  //
  //   Target  : qTarget = (qualityRating - 1) / 4  ∈ [0, 1]   (1=poor … 5=excellent)
  //   Method  : ridge regression (closed-form on standardised features) so
  //             the fit is deterministic, fast, and tolerant to small N.
  //   Features: ghostBroad, ghostSharp, phaseBad, inkLeakage,
  //             bgInhomogeneity, strokeInhomogeneity, anisotropyExcess,
  //             bgFarDispersion, contrastCap, psfCropCap, absoluteStrokeContrast
  //   Stored separately from the readability model :
  //     QMODEL_KEY in localStorage, _qModelInMemory in-RAM authority.
  // ─────────────────────────────────────────────────────────────────────
  var QMODEL_KEY = 'aiolsci_quality_model_v1';
  var _qModelInMemory = null;

  function saveQualityModel(qm) {
    _qModelInMemory = qm;
    try { localStorage.setItem(QMODEL_KEY, JSON.stringify(qm)); }
    catch (e) { /* silent */ }
  }
  function loadQualityModel() {
    if (_qModelInMemory) return _qModelInMemory;
    try {
      var raw = localStorage.getItem(QMODEL_KEY);
      if (raw) { _qModelInMemory = JSON.parse(raw); return _qModelInMemory; }
      return null;
    } catch (e) { return null; }
  }

  /**
   * 2026-05-10 (Phase RQ-J) — Centralised cleanup of every calibration
   * model + raw responses, both in localStorage and in-RAM. After this
   * call, `loadModel()` returns null, `loadQualityModel()` returns null,
   * and `loadAllResponses()` returns [].
   * Used by the "Clear model" button in the matrix toolbar so the user
   * can reset to a pristine state without rebooting the page.
   */
  function clearAllCalibrationModels() {
    var ksDropped = [];
    var keys = [MODEL_KEY, MODEL_KEY_AFC, MODEL_KEY_CLIN, QMODEL_KEY, STORAGE_KEY];
    keys.forEach(function (k) {
      try {
        if (localStorage.getItem(k) != null) {
          localStorage.removeItem(k);
          ksDropped.push(k);
        }
      } catch (e) {}
    });
    // In-memory caches
    _modelInMemory     = null;
    _modelAfcInMemory  = null;
    _modelClinInMemory = null;
    _qModelInMemory    = null;
    inMemoryRows       = [];
    // Toggle reverts to Heuristic (no model to back Calibrated)
    try { setCalibrationToggle(false); } catch (e) {}
    if (typeof console !== 'undefined' && console.info) {
      console.info('[calibration] clearAllCalibrationModels — wiped keys :',
                   ksDropped.join(', ') || '(none)');
    }
    return { droppedKeys: ksDropped };
  }

  /**
   * 2026-05-10 (Phase RQ-J) — Lightweight summary of the currently-loaded
   * R + Q models. Returns null when nothing is loaded ; otherwise an
   * object with row counts, fitted dates and per-stim availability.
   * Used by the status indicator next to the toggle.
   */
  function calibrationModelSummary() {
    var r = loadModel();
    var q = loadQualityModel();
    if (!r && !q) return null;
    var out = { hasR: !!r, hasQ: !!q };
    if (r) {
      out.rN     = r.globalModel ? r.globalModel.n : (r.n || null);
      out.rStims = r.stimModels ? Object.keys(r.stimModels) : [];
      out.rDate  = r.fittedAt || null;
    }
    if (q) {
      out.qN     = q.globalModel ? q.globalModel.n : (q.n || null);
      out.qStims = q.stimModels ? Object.keys(q.stimModels) : [];
      out.qDate  = q.fittedAt || null;
    }
    return out;
  }

  /** Default feature set for the Q-score model.
   *  Round 4.2.2 audit fix — edgeRetention and sharpnessCap added.
   *  These were the strongest correlates with subjective quality
   *  ratings in the JSON inspection, and were missing from v3.
   *  bgFarDispersion removed from defaults (frequently NaN on
   *  Tumbling E rows; can be re-added once data is cleaner). */
  var Q_FEATURES = [
    'edgeRetention', 'sharpnessCap',
    'ghostBroad', 'ghostSharp', 'phaseBad',
    'inkLeakage', 'bgInhomogeneity', 'strokeInhomogeneity',
    'anisotropyExcess',
    'contrastCap', 'psfCropCap', 'absoluteStrokeContrast'
  ];

  /** Build (X, y) for the Q-score fit — only keep rows with a finite
   *  qualityRating AND all features finite. */
  function _qPrepXY(rows, features, stats, eligibilityFn) {
    eligibilityFn = (typeof eligibilityFn === 'function')
                      ? eligibilityFn
                      : isRowEligibleForOfficialFit;
    var X = [], y = [], dropped = 0, techExcluded = 0;
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      // Audit 2026-05-02 (post-audit external pass 4) — unified eligibility
      // gate, injectable for publication mode (use isRowEligibleForPublicationFit).
      if (!eligibilityFn(r)) { techExcluded++; continue; }
      if (!Number.isFinite(r.qualityRating)) { dropped++; continue; }
      if (r.qualityRating < 1 || r.qualityRating > 5) { dropped++; continue; }
      var feats = new Array(features.length);
      var ok = true;
      for (var j = 0; j < features.length; j++) {
        var v = r[features[j]];
        if (!Number.isFinite(v)) { ok = false; break; }
        feats[j] = (v - stats[features[j]].mean) / stats[features[j]].std;
      }
      if (!ok) { dropped++; continue; }
      X.push(feats);
      y.push((r.qualityRating - 1) / 4);
    }
    return { X: X, y: y, dropped: dropped };
  }

  /** Solve a small symmetric positive-definite linear system A·w = b by
   *  Cholesky decomposition. n × n where n = nFeatures + 1. */
  function _solveCholesky(A, b) {
    var n = A.length;
    var L = [];
    for (var i = 0; i < n; i++) L.push(new Array(n).fill(0));
    for (var i2 = 0; i2 < n; i2++) {
      for (var j2 = 0; j2 <= i2; j2++) {
        var s = 0;
        for (var k = 0; k < j2; k++) s += L[i2][k] * L[j2][k];
        if (i2 === j2) {
          var diag = A[i2][i2] - s;
          if (diag <= 0) return null;             // not SPD
          L[i2][j2] = Math.sqrt(diag);
        } else {
          L[i2][j2] = (A[i2][j2] - s) / L[j2][j2];
        }
      }
    }
    var z = new Array(n).fill(0);
    for (var i3 = 0; i3 < n; i3++) {
      var ss = b[i3];
      for (var k2 = 0; k2 < i3; k2++) ss -= L[i3][k2] * z[k2];
      z[i3] = ss / L[i3][i3];
    }
    var w = new Array(n).fill(0);
    for (var i4 = n - 1; i4 >= 0; i4--) {
      var ss2 = z[i4];
      for (var k3 = i4 + 1; k3 < n; k3++) ss2 -= L[k3][i4] * w[k3];
      w[i4] = ss2 / L[i4][i4];
    }
    return w;
  }

  /** Closed-form ridge regression on standardised features.
   *  X is N×nF (already standardised), y is N. We add a bias column.
   *  Returns { intercept, coefs[], standardization, nFeatures }. */
  function fitQualityRegression(rows, features, opts) {
    opts = opts || {};
    features = features || Q_FEATURES;
    // Audit 2026-05-02 (post-audit external pass 4) — eligibilityFn injectable
    var eligibilityFn = _eligibilityFromOpts(opts);
    // Optional per-stimulus filter (audit P1-§7 — same as R-model)
    var fitRows = rows;
    if (opts.stimulusKind) {
      var sk = opts.stimulusKind;
      fitRows = rows.filter(function (r) { return r.stimulusKind === sk; });
      if (!fitRows.length) {
        return { error: 'No rows for stimulusKind=' + sk };
      }
    }
    var stats = _standardize(fitRows, features, eligibilityFn);
    var prep = _qPrepXY(fitRows, features, stats, eligibilityFn);
    var minRows = Number.isFinite(opts.minRows) ? opts.minRows : 20;
    if (prep.X.length < minRows) {
      return { error: 'Need ≥ ' + minRows + ' rated rows ; have only ' + prep.X.length
        + (opts.stimulusKind ? ' for ' + opts.stimulusKind : '') };
    }
    var nF = features.length;
    var l2 = Number.isFinite(opts.l2) ? opts.l2 : 0.1;

    // Build augmented (X | 1) → A = (XᵀX + λI), b = Xᵀy
    var n = prep.X.length;
    var dim = nF + 1;                 // +1 for intercept
    var A = [];
    for (var ii = 0; ii < dim; ii++) A.push(new Array(dim).fill(0));
    var b = new Array(dim).fill(0);
    for (var iRow = 0; iRow < n; iRow++) {
      var x = prep.X[iRow];
      var yv = prep.y[iRow];
      // Intercept row
      A[0][0] += 1;
      for (var j = 0; j < nF; j++) {
        A[0][j + 1] += x[j];
        A[j + 1][0] += x[j];
        for (var k = 0; k < nF; k++) A[j + 1][k + 1] += x[j] * x[k];
      }
      b[0] += yv;
      for (var j2 = 0; j2 < nF; j2++) b[j2 + 1] += x[j2] * yv;
    }
    // L2 regularisation (skip intercept)
    for (var rr = 1; rr < dim; rr++) A[rr][rr] += l2;

    var w = _solveCholesky(A, b);
    if (!w) return { error: 'Solver failed (matrix not SPD — likely duplicate features)' };

    // Round 4.2.3 — sign constraints applied post-solve. We then refit
    // the intercept by recomputing the y-mean residual to keep the
    // training metrics consistent (a more elegant approach would be a
    // QP solver but is overkill for the small dim here).
    _applySignConstraints(w, features, SIGN_CONSTRAINTS_Q);
    // Re-fit intercept: w[0] = mean(y) - mean(coef·standardised_x)
    // Standardised features have mean 0, so this reduces to mean(y).
    var ymean0 = 0;
    for (var iy = 0; iy < n; iy++) ymean0 += prep.y[iy];
    ymean0 /= n;
    w[0] = ymean0;

    // Compute training metrics
    var sse = 0, sst = 0;
    var ymean = ymean0;
    for (var i6 = 0; i6 < n; i6++) {
      var pred = w[0];
      for (var j3 = 0; j3 < nF; j3++) pred += w[j3 + 1] * prep.X[i6][j3];
      var resid = prep.y[i6] - pred;
      sse += resid * resid;
      sst += (prep.y[i6] - ymean) * (prep.y[i6] - ymean);
    }
    var rmse = Math.sqrt(sse / n);
    var r2 = sst > 1e-9 ? 1 - sse / sst : NaN;

    var coefs = {};
    for (var ci = 0; ci < nF; ci++) coefs[features[ci]] = w[ci + 1];

    return {
      // Audit P4β.3 — Q-model version bumped to v2 to reflect that with
      // imageQuality.js audit N.3 the Q computed at runtime is now
      // R_final × cQ (clipped). The TARGET on which this Q-model was
      // trained is still the historical (qualityRating-1)/4 cQ-target,
      // so the Q-model coefficients themselves are unchanged. Only the
      // CONSUMPTION at runtime changed (Q is now derived from R_final
      // instead of scoreCalibrated). The 'qModelTarget' field below
      // documents which path the Q output is meant for, so a future
      // re-fit on R_final-anchored data can be tagged differently.
      version: 'aiolsci_quality_ridge_v2_audit_P4beta',
      kind: 'quality',
      qModelTarget: 'cQ_factor_legacy',     // (rating-1)/4 ∈ [0,1] cQ-factor
      consumesAt: 'R_final',                // runtime : Q = R_final × cQ (audit N.3)
      stimulusKind: opts.stimulusKind || null,
      intercept: w[0],
      coefs: coefs,
      standardization: stats,
      l2: l2,
      n: n,
      dropped: prep.dropped,
      rmse: rmse,           // on (rating-1)/4 ∈ [0,1] scale
      r2: r2,
      features: features.slice(),
      fittedAt: new Date().toISOString()
    };
  }

  /** Per-stimulus Q-model bundle (audit P1-§7) — mirrors fitAllStimuli. */
  function fitAllStimuliQuality(rows, features, opts) {
    opts = opts || {};
    features = features || Q_FEATURES;
    var perStimMin = Number.isFinite(opts.perStimMinRows) ? opts.perStimMinRows : 30;
    var globalMin  = Number.isFinite(opts.minRows) ? opts.minRows : 20;
    // Round 2.4 — smart per-stim filter for Q-fit.
    //
    //   Only Tumbling E rows are genuinely poisoned by the pre-v3
    //   vertical-inversion bug; for the Q-model, the qualityRating
    //   itself is fine (the human saw an image and rated it), but the
    //   image labelled "up" was actually opens-down. So a "ghost"
    //   defect labelled on a "true=up" trial is associated with the
    //   wrong orientation. Skip these.
    //
    //   Otherwise we keep all rows that have a qualityRating + features.
    //   _qPrepXY drops rows missing the rating or any feature anyway,
    //   so legacy rows without (e.g.) inkLeakage are excluded by the
    //   feature-completeness check rather than by version.
    var beforeFilter = rows.length;
    var droppedTumbE = 0;
    if (opts.strictSchemaVersion) {
      rows = rows.filter(function (r) {
        return r.qualitySchemaVersion === QUALITY_SCHEMA_VERSION
            && r.featureSchemaVersion === FEATURE_SCHEMA_VERSION;
      });
    } else if (!opts.allowAnyVersion) {
      rows = rows.filter(function (r) {
        if (r.stimulusKind === 'tumblingE'
            && r.featureSchemaVersion !== FEATURE_SCHEMA_VERSION) {
          droppedTumbE++;
          return false;
        }
        return true;
      });
    }
    if (typeof console !== 'undefined' && console.info) {
      var modeLbl = opts.allowAnyVersion ? 'ALL (debug)'
                  : opts.strictSchemaVersion ? 'STRICT v3'
                  : 'SMART (drop pre-v3 tumblingE)';
      console.info('[calibration] Q-fit filter (' + modeLbl + ') : '
        + rows.length + ' / ' + beforeFilter + ' rows kept'
        + (droppedTumbE ? ' · dropped ' + droppedTumbE + ' pre-v3 tumblingE rows' : ''));
    }

    var bundle = {
      version: 'aiolsci_quality_ridge_v2_per_stim',
      kind: 'quality',
      globalModel: null,
      stimModels: {},
      stimErrors: {},
      features: features.slice(),
      fittedAt: new Date().toISOString()
    };

    // Audit 2026-05-02 (post-audit external pass 6 — P0-3) — propagate opts
    // (eligibilityFn + allowedStimulusKinds) to both Q fit and CV.
    var globalModel = fitQualityRegression(rows, features,
      Object.assign({}, opts, { minRows: globalMin }));
    if (globalModel && !globalModel.error) {
      bundle.globalModel = globalModel;
      // Round 3.1 — CV on Q-global
      if (opts.cv !== false) {
        try {
          var cv = crossValidateQuality(rows, features,
            Object.assign({}, opts, { kFolds: opts.kFolds || 5 }));
          if (cv && !cv.error) {
            globalModel.cvRmse = cv.cvRmse;
            globalModel.cvR2 = cv.cvR2;
            globalModel.cvN = cv.n;
            globalModel.cvFoldsOk = cv.foldsOk;
          }
        } catch (e) { /* */ }
      }
    } else if (globalModel && globalModel.error) {
      bundle.stimErrors._global = globalModel.error;
    }

    // Audit 2026-05-02 (post-audit external pass 6 — P0-3) — restrict
    // per-stim Q models to opts.allowedStimulusKinds when set.
    var stimKinds;
    if (opts.allowedStimulusKinds && Array.isArray(opts.allowedStimulusKinds)
        && opts.allowedStimulusKinds.length) {
      stimKinds = opts.allowedStimulusKinds.slice();
    } else {
      stimKinds = ['letters', 'etdrs', 'sloan', 'tumblingE', 'landoltC'];
    }
    stimKinds.forEach(function (sk) {
      var m = fitQualityRegression(rows, features,
        Object.assign({}, opts, { stimulusKind: sk, minRows: perStimMin }));
      if (m && !m.error) {
        bundle.stimModels[sk] = m;
        // CV per-stim Q-model
        if (opts.cv !== false) {
          try {
            var stimRows = rows.filter(function (r) { return r.stimulusKind === sk; });
            var cv2 = crossValidateQuality(stimRows, features,
              Object.assign({}, opts, { kFolds: opts.kFolds || 5 }));
            if (cv2 && !cv2.error) {
              m.cvRmse = cv2.cvRmse;
              m.cvR2 = cv2.cvR2;
              m.cvN = cv2.n;
              m.cvFoldsOk = cv2.foldsOk;
            }
          } catch (e) { /* */ }
        }
      } else if (m && m.error) {
        bundle.stimErrors[sk] = m.error;
      }
    });

    bundle.eligibilityMode = (typeof opts.eligibilityFn === 'function'
                              && opts.eligibilityFn === isRowEligibleForPublicationFit)
                              ? 'publication' : 'official';
    bundle.nRowsInput               = (rows && rows.length) || 0;
    bundle.nRowsOfficialEligible    = rows ? rows.filter(isRowEligibleForOfficialFit).length : 0;
    bundle.nRowsPublicationEligible = rows ? rows.filter(isRowEligibleForPublicationFit).length : 0;
    return bundle;
  }

  // ─────────────────────────────────────────────────────────────────
  //  Round 8.5 — U-model (uncertainty / abstention)
  //
  //  Target  : abstained = (primaryResponse === '?')
  //  Inputs  : margin, contrast, ghost, blur, topology, reactionTime,
  //            confidenceRating  (when present in the trial row)
  //  Output  : P(don't know | features) — plain logistic regression,
  //            no chance correction (abstention is not an AFC choice).
  //
  //  The model is intentionally simple : a flat (non-per-stim) logistic
  //  with the standard L2 + sign constraints. Per-stim refinement is a
  //  v1.1 task — abstention behaviour is largely stim-independent.
  // ─────────────────────────────────────────────────────────────────
  // Audit P0.3 — U_FEATURES is the IMAGE-ONLY predictive set.
  //   - reactionTimeMs (not stored ; rows carry rt_ms)  → REMOVED.
  //   - confidenceRating (human posterior — methodological leak when
  //     used to predict U from optical features alone) → REMOVED.
  // Both are kept available for post-hoc behaviour analysis through
  // U_FEATURES_BEHAVIOR (declared below) which must NOT be used to
  // predict U from a simulated image — it is for descriptive analysis
  // of EXISTING examiner data only.
  var U_FEATURES = [
    'margin',
    'contrastLogReserve',
    'ghostSharp',
    'ghostBroad',
    'phaseBad',
    'edgeRetention',
    'topologyError',
    'sharpnessCap'
  ];

  // Post-hoc behaviour-augmented set — descriptive only, never predictive.
  // Includes rt_ms (correct field name) and confidenceRating.
  var U_FEATURES_BEHAVIOR = U_FEATURES.concat(['rt_ms', 'confidenceRating']);

  // Sign constraints — clinical expectations on the U-target:
  //   Higher margin / contrast / sharpness / edge retention
  //     → LOWER abstention probability (negative logistic coefficient).
  //   Higher ghost / phase / topology error / reaction time
  //     → HIGHER abstention probability (positive logistic coefficient).
  // Behaviour-set constraints (rt_ms +, confidenceRating −) apply only
  // when the caller explicitly opts into U_FEATURES_BEHAVIOR.
  var SIGN_CONSTRAINTS_U = {
    margin:             '-',
    contrastLogReserve: '-',
    edgeRetention:      '-',
    sharpnessCap:       '-',
    confidenceRating:   '-',
    ghostSharp:         '+',
    ghostBroad:         '+',
    phaseBad:           '+',
    topologyError:      '+',
    rt_ms:              '+'
  };

  /** Build (X, y) for the U-fit ; drops rows with any missing feature. */
  function _uPrepXY(rows, features, stats) {
    var X = [], y = [], dropped = 0, techExcluded = 0;
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      // Audit P0.1+P0.3 (2026-05-02) — unified eligibility gate. Was
      // only checking r.technicalExclusion ; now also excludes
      // calibrationEligible=false, excludeFromTraining=true and the
      // training-excluded stim kinds (Landolt 8-AFC ISO).
      if (!isRowEligibleForOfficialFit(r)) { techExcluded++; continue; }
      // Need an explicit `abstained` boolean (v6) or fall back to
      // `dontKnow` / response === '?' for pre-v6 rows.
      var ab;
      if (typeof r.abstained === 'boolean')      ab = r.abstained;
      else if (typeof r.dontKnow === 'boolean')  ab = r.dontKnow;
      else if (r.response === '?')               ab = true;
      else                                       ab = false;
      var feats = new Array(features.length);
      var ok = true;
      for (var j = 0; j < features.length; j++) {
        var v = r[features[j]];
        if (!Number.isFinite(v)) { ok = false; break; }
        feats[j] = (v - stats[features[j]].mean) / stats[features[j]].std;
      }
      if (!ok) { dropped++; continue; }
      X.push(feats);
      y.push(ab ? 1 : 0);
    }
    return { X: X, y: y, dropped: dropped };
  }

  /**
   * Plain logistic regression (no chance correction) for the U-model.
   * Reuses the same gradient-descent skeleton as fitLogisticRegression,
   * minus the chance-aware p_i = p0 + (1-p0)·σ(z) correction.
   */
  function fitAbstentionRegression(rows, features, opts) {
    opts = opts || {};
    if (!rows || !rows.length) return null;
    features = features || U_FEATURES;
    var minRows = Number.isFinite(opts.minRows) ? opts.minRows : 25;
    // Audit 2026-05-02 (post-audit external pass 5) — eligibilityFn is now
    // injectable so fitPublicationUncertainty can pass isRowEligibleForPublicationFit.
    var eligibilityFn = _eligibilityFromOpts(opts);

    var fitRows = rows.filter(eligibilityFn);
    if (!fitRows.length) {
      return { error: 'no_eligible_rows', nInput: rows.length, nEligible: 0 };
    }

    // Compute feature stats (mean, std) for standardisation — on filtered rows only.
    var stats = {};
    features.forEach(function (f) {
      var sum = 0, n = 0;
      fitRows.forEach(function (r) {
        var v = r[f];
        if (Number.isFinite(v)) { sum += v; n++; }
      });
      var mean = n > 0 ? sum / n : 0;
      var sumSq = 0, m = 0;
      fitRows.forEach(function (r) {
        var v = r[f];
        if (Number.isFinite(v)) { sumSq += (v - mean) * (v - mean); m++; }
      });
      var std = m > 1 ? Math.sqrt(sumSq / (m - 1)) : 1;
      if (!(std > 1e-12)) std = 1;
      stats[f] = { mean: mean, std: std };
    });

    // Use fitRows for prep too — _uPrepXY would re-filter (same predicate),
    // but passing the already-filtered set is cleaner and avoids double work.
    var prep = _uPrepXY(fitRows, features, stats);
    var n = prep.X.length;
    if (n < minRows) {
      return { error: 'too_few_rows: ' + n + ' < minRows=' + minRows };
    }
    // Class balance — guard against degenerate (all-y=0 or all-y=1).
    var sumY = 0;
    for (var iy = 0; iy < n; iy++) sumY += prep.y[iy];
    if (sumY === 0 || sumY === n) {
      return { error: 'degenerate_class: y constant', n: n, sumY: sumY };
    }

    var nF = features.length;
    var w = new Array(nF + 1).fill(0);   // [intercept, β1..βF]
    var lr = 0.05, lambda = 0.01;
    var nIter = 800;

    for (var it = 0; it < nIter; it++) {
      var grad = new Array(nF + 1).fill(0);
      for (var ii = 0; ii < n; ii++) {
        var xi = prep.X[ii];
        var yi = prep.y[ii];
        var z = w[0];
        for (var k = 0; k < nF; k++) z += w[k + 1] * xi[k];
        var p = 1 / (1 + Math.exp(-z));
        var err = (p - yi);
        grad[0] += err;
        for (var kk = 0; kk < nF; kk++) grad[kk + 1] += err * xi[kk];
      }
      // L2 regularisation on the betas (NOT the intercept).
      for (var l = 1; l <= nF; l++) grad[l] += lambda * w[l];
      for (var ll = 0; ll <= nF; ll++) w[ll] -= (lr / n) * grad[ll];
      // Project onto sign constraints after each step (Round 4.2.3 trick).
      _applySignConstraints(w, features, SIGN_CONSTRAINTS_U);
    }

    // Compute training metrics.
    var correct = 0, logLoss = 0;
    for (var im = 0; im < n; im++) {
      var xim = prep.X[im];
      var ym = prep.y[im];
      var zm = w[0];
      for (var kp = 0; kp < nF; kp++) zm += w[kp + 1] * xim[kp];
      var pm = 1 / (1 + Math.exp(-zm));
      var pred = pm >= 0.5 ? 1 : 0;
      if (pred === ym) correct++;
      var pc = Math.max(1e-9, Math.min(1 - 1e-9, pm));
      logLoss += -(ym * Math.log(pc) + (1 - ym) * Math.log(1 - pc));
    }
    var coefs = {};
    features.forEach(function (f, idx) { coefs[f] = w[idx + 1]; });

    return {
      kind:            'U',
      version:         'aiolsci_U_v2_eligfn',
      intercept:       w[0],
      coefs:           coefs,
      features:        features.slice(),
      standardization: stats,
      n:               n,
      sumY:            sumY,
      accuracy:        correct / n,
      logLoss:         logLoss / n,
      // Audit 2026-05-02 (post-audit external pass 8 — P1-1) — explicit
      // traceability so the auditor can verify which row subset trained
      // this model (publication vs official).
      eligibilityMode: opts.eligibilityMode
                       || (eligibilityFn === isRowEligibleForPublicationFit
                           ? 'publication' : 'official'),
      nInput:          rows.length,
      nEligible:       fitRows.length,
      fittedAt:        new Date().toISOString()
    };
  }

  /** Predict P(don't know) for a given feature vector — companion to U-fit. */
  function predictAbstention(uModel, featuresObj) {
    if (!uModel || !uModel.coefs || !uModel.standardization) return NaN;
    var z = uModel.intercept;
    for (var i = 0; i < uModel.features.length; i++) {
      var f = uModel.features[i];
      var v = featuresObj[f];
      if (!Number.isFinite(v)) return NaN;
      var s = uModel.standardization[f];
      if (!s) return NaN;
      z += uModel.coefs[f] * (v - s.mean) / s.std;
    }
    return 1 / (1 + Math.exp(-z));
  }

  // ─────────────────────────────────────────────────────────────────
  //  Round 8.5 — E-model (perceptive cause)
  //
  //  Target  : primaryCause from causesRanked[0].cause (v6) or the
  //            legacy primaryCause field (v3..v5 string).
  //  Output  : multiclass classifier with one-vs-rest logistic for
  //            each cause id in CAUSE_TAXONOMY.
  //
  //  v1 caveat — small JSONs (~200 rows) cannot reliably train 10-class
  //  models. Fits per cause are reported alongside their support count
  //  so the user knows which classes have enough data. We tolerate
  //  classes with too few positives (returns degenerate flag).
  // ─────────────────────────────────────────────────────────────────
  var E_FEATURES = [
    'edgeRetention', 'sharpnessCap',
    'contrastLogReserve', 'absoluteStrokeContrast',
    'ghostSharp', 'ghostBroad',
    'phaseBad', 'phaseGood',
    'topologyError',
    'inkLeakage', 'bgInhomogeneity', 'strokeInhomogeneity',
    'anisotropyExcess'
  ];

  /** Get the primary cause for a row, normalised to a CAUSE_TAXONOMY id. */
  function _rowPrimaryCause(r) {
    if (!r) return null;
    if (Array.isArray(r.causesRanked) && r.causesRanked.length) {
      var top = r.causesRanked.find(function (c) { return c.rank === 1; })
              || r.causesRanked[0];
      if (top && top.cause) return top.cause;
    }
    // Audit 2026-05-02 (post-audit external pass 8 — P1-3) — also accept
    // `primaryCause` directly when it's already a canonical taxonomy id
    // (typical case for external imports / non-UI data injection). The
    // legacy free-string mapping below stays as a fallback for very old
    // v3..v5 rows.
    if (typeof r.primaryCause === 'string') {
      var canonicalIds = (typeof CAUSE_TAXONOMY !== 'undefined' && Array.isArray(CAUSE_TAXONOMY))
                          ? CAUSE_TAXONOMY.map(function (c) { return c.id; }) : [];
      if (canonicalIds.indexOf(r.primaryCause) >= 0) return r.primaryCause;
    }
    // Legacy v3..v5 fallback : `primaryCause` was a free-string. Map the
    // closest taxonomy id where possible.
    var legacyMap = {
      'fuzzy':     'blur_edge_loss',
      'smear':     'background_or_ink_leakage',
      'contrast':  'contrast_low',
      'ghost':     'ghost_sharp',
      'halo':      'halo_veil',
      'ambiguous': 'topology_ambiguity',
      'other':     'other'
    };
    if (typeof r.primaryCause === 'string' && legacyMap[r.primaryCause]) {
      return legacyMap[r.primaryCause];
    }
    return null;
  }

  /**
   * One-vs-rest multiclass classifier on primaryCause.
   * Returns a bundle { classes, models: { causeId: logistic-fit }, support }.
   */
  function fitCauseClassifier(rows, features, opts) {
    opts = opts || {};
    features = features || E_FEATURES;
    // Audit 2026-05-02 (post-audit external pass 6 — P0-3) — eligibilityFn injectable.
    var eligibilityFn = _eligibilityFromOpts(opts);
    var perClassMin = Number.isFinite(opts.perClassMin) ? opts.perClassMin : 10;
    var causes = CAUSE_TAXONOMY.map(function (c) { return c.id; });
    var support = {};
    causes.forEach(function (c) { support[c] = 0; });
    rows.forEach(function (r) {
      if (!eligibilityFn(r)) return;
      var c = _rowPrimaryCause(r);
      if (c && support.hasOwnProperty(c)) support[c]++;
    });

    // Audit 2026-05-02 (post-audit external pass 7 — P0-1) — pre-filter rows
    // with the SAME eligibilityFn used for the support count, BEFORE building
    // the fake one-vs-rest dataset. Otherwise the support is publication-only
    // (since the support loop above already filters) but the model is fitted
    // on the full row set including non-publication entries.
    var eligibleRows = rows.filter(eligibilityFn);

    var bundle = {
      kind:     'E',
      version:  'aiolsci_E_v2_eligfn',
      classes:  causes.slice(),
      features: features.slice(),
      models:   {},
      support:  support,
      errors:   {},
      fittedAt: new Date().toISOString(),
      eligibilityMode: (eligibilityFn === isRowEligibleForPublicationFit)
                        ? 'publication' : 'official',
      nInput:    rows.length,
      nEligible: eligibleRows.length,
      n:         eligibleRows.length     // back-compat with consumers reading bundle.n
    };

    causes.forEach(function (c) {
      if (support[c] < perClassMin) {
        bundle.errors[c] = 'too_few_positives: ' + support[c] + ' < ' + perClassMin;
        return;
      }
      // Build a 1-vs-rest synthetic row set : same features, target =
      // (primaryCause === c). Reuse fitAbstentionRegression's machinery
      // by faking abstained=label. fakeRows MUST be drawn from eligibleRows
      // (not the raw rows) so the fit only sees publication-eligible data
      // when called with eligibilityFn=isRowEligibleForPublicationFit.
      var fakeRows = eligibleRows.map(function (r) {
        var copy = Object.assign({}, r);
        copy.abstained = (_rowPrimaryCause(r) === c);
        return copy;
      });
      // Audit pass 7 — propagate eligibilityFn explicitly so
      // fitAbstentionRegression's internal filter stays consistent
      // (defense in depth).
      var m = fitAbstentionRegression(fakeRows, features, Object.assign({}, opts, {
        minRows:       perClassMin,
        eligibilityFn: eligibilityFn
      }));
      if (m && !m.error) {
        m.kind = 'E:' + c;
        bundle.models[c] = m;
      } else {
        bundle.errors[c] = (m && m.error) || 'fit_failed';
      }
    });
    return bundle;
  }

  /** Predict P(cause | features) for each cause in the taxonomy. Returns
   *  a normalised distribution {cause: p, ...} that sums to 1. */
  function predictCauseDistribution(eBundle, featuresObj) {
    if (!eBundle || !eBundle.models) return null;
    var raw = {};
    var sum = 0;
    Object.keys(eBundle.models).forEach(function (c) {
      var p = predictAbstention(eBundle.models[c], featuresObj);
      if (Number.isFinite(p)) {
        raw[c] = p;
        sum += p;
      }
    });
    if (sum <= 0) return null;
    var out = {};
    Object.keys(raw).forEach(function (c) { out[c] = raw[c] / sum; });
    return out;
  }

  /** Round 2.1 audit refactor — Q-model now predicts a quality FACTOR
   *  C_Q ∈ [0, 1], and Q-score is computed as Q = R × C_Q where R is
   *  the prevailing R-score (calibrated if available, else heuristic).
   *  Two consequences :
   *    1. Q ≤ R holds analytically for the calibrated branch too —
   *       no more post-hoc Math.min(Q, R).
   *    2. The Q-model now learns "given the readability, how much extra
   *       perceptual quality does the image carry ?", which is the
   *       audit's clinical definition of Q.
   *
   *  predictQualityFactor returns C_Q (or NaN if features are missing).
   *  predictQualityScore returns R × C_Q (0–100), routing R automatically.
   */
  function predictQualityFactor(iq, qModel, opts) {
    if (!iq || !qModel) return NaN;
    opts = opts || {};
    // GPT11-P0.1 (round-13 GPT-5.5 audit, 2026-05-08) — Q-invariant.
    // Round 13 reproduced live a hazardous combination :
    //   iq.qScoreStatus = 'blocked_unvalidated_optics_mode'
    //   iq.Q            = 71.39
    // because predictQualityFactor() lacked the hard-block / poly-on-
    // mono guards that predictQualityScore() already had. The result
    // was that applyReadabilityWeights() saw a finite cQ and picked
    // it for iq.cQ → finite iq.Q despite the blocked Q domain.
    //
    // We now apply the SAME guards here so cQ is NaN whenever the
    // Q model isn't applicable. The diagnostic-only override
    // `opts.ignoreEligibilityForDiagnostics` and `opts.allowPolyOnMonoModel`
    // mirror predictQualityScore for consistency.
    if (!opts.ignoreEligibilityForDiagnostics) {
      // Hard-block on iq state.
      if (typeof iq.scoreStatus === 'string' && /^blocked_/.test(iq.scoreStatus)) return NaN;
      if (iq.calibrationEligible === false) return NaN;
      if (iq.metaError) return NaN;
      // Poly-on-mono guard — the model wasn't trained on poly.
      if (!opts.allowPolyOnMonoModel
          && (iq.opticsMode === 'poly' || iq.polyEnabled === true)
          && (!qModel.opticsMode || qModel.opticsMode === 'mono_543nm')) {
        try {
          var _SS_qf = (typeof window !== 'undefined') ? window.SCORE_STATUS : null;
          if (_SS_qf && _SS_qf.BLOCKED_UNVALIDATED_OPTICS_MODE) {
            iq.qScoreStatus = _SS_qf.BLOCKED_UNVALIDATED_OPTICS_MODE;
          } else {
            iq.qScoreStatus = 'blocked_unvalidated_optics_mode';
          }
        } catch (_e) {}
        return NaN;
      }
    }
    // No cross-stim global fallback (round 1.3)
    if (qModel.stimModels) {
      var sk = iq.stimulusKind || 'letters';
      var sub = qModel.stimModels[sk];
      if (!sub || !sub.coefs) return NaN;
      qModel = sub;
    }
    if (!qModel.coefs) return NaN;
    var z = qModel.intercept;
    var ok = true;
    qModel.features.forEach(function (f) {
      var v = iq[f];
      if (!Number.isFinite(v)) { ok = false; return; }
      var s = qModel.standardization[f];
      if (!s) { ok = false; return; }
      var zv = (v - s.mean) / s.std;
      z += qModel.coefs[f] * zv;
    });
    if (!ok) return NaN;
    // qTarget ∈ [0,1] in training (= (rating-1)/4). Clamp.
    var c = z;
    if (c < 0) c = 0;
    if (c > 1) c = 1;
    return c;
  }

  function predictQualityScore(iq, qModel, rOverride, opts) {
    // Audit 2026-05-05 (external Claude Opus review) — provenance.
    // The previous implementation silently picked R from a fallback
    // chain (calibrated → heuristic → score) without flagging the
    // source. Q = R · cQ then carried the silent substitution into
    // the export with no provenance tag. New : tag iq._lastQRSource
    // for every call so downstream auditors can verify which R fed Q.
    opts = opts || {};
    if (!iq) return NaN;

    // GPT6-P1.4 (round-8 GPT-5.5 audit, 2026-05-08) — hard-block guard
    // mirroring predictCalibratedScore. GPT round-8 reproduced live
    // that calling the public calibrationTool.predictQualityScore on
    // an iq with scoreStatus = 'blocked_observer_failed' returned
    // Q = 64. The `applyReadabilityWeights` exit invariant catches
    // this on the main pipeline, but any direct API call (inspectors,
    // exports, analytics scripts) bypassed the guard. The fix mirrors
    // the predictCalibratedScore round-3/round-4 hard-block.
    if (!opts.ignoreEligibilityForDiagnostics) {
      var statusBlockedQ = typeof iq.scoreStatus === 'string'
                        && /^blocked_/.test(iq.scoreStatus);
      var _ssH_q = (typeof window !== 'undefined') ? window.scoreStatusHelpers : null;
      var hasHardBlockQ = iq.calibrationEligible === false
                       || iq.metaError
                       || statusBlockedQ
                       || (_ssH_q && _ssH_q.isBlocked && _ssH_q.isBlocked(iq.scoreStatus));
      if (hasHardBlockQ) {
        try { iq._lastQRSource = 'blocked_r_unavailable'; } catch (e) {}
        try {
          var _SS_q = (typeof window !== 'undefined') ? window.SCORE_STATUS : null;
          if (_SS_q) iq.qScoreStatus = _SS_q.BLOCKED_DEGENERATE;
        } catch (e) {}
        return NaN;
      }
    }

    // GPT8-P1.3 (round-10 GPT-5.5 audit, 2026-05-08) — symmetric
    // poly-on-mono guard. predictCalibratedScore (R) refuses to apply
    // a mono_543nm model on a polychromatic simulation, but
    // predictQualityScore (Q) was missing the same guard. GPT round
    // 10 reproduced live that calling
    //   predictQualityScore({ polyEnabled:true, opticsMode:'poly', ... },
    //                       { opticsMode:'mono_543nm', stimModels:{...} })
    // returned a finite Q (72) instead of NaN. Q is a derived quality
    // score, NOT independent of R's domain ; if R is invalid because
    // the model wasn't trained on poly, Q must be invalid too.
    if (!opts.ignoreEligibilityForDiagnostics
        && !opts.allowPolyOnMonoModel
        && (iq.opticsMode === 'poly' || iq.polyEnabled === true)
        && qModel
        && (!qModel.opticsMode || qModel.opticsMode === 'mono_543nm')) {
      try { iq._lastQRSource = 'blocked_unvalidated_optics_mode'; } catch (e) {}
      try {
        var _SS_qOM = (typeof window !== 'undefined') ? window.SCORE_STATUS : null;
        if (_SS_qOM && _SS_qOM.BLOCKED_UNVALIDATED_OPTICS_MODE) {
          iq.qScoreStatus = _SS_qOM.BLOCKED_UNVALIDATED_OPTICS_MODE;
        } else {
          iq.qScoreStatus = 'blocked_unvalidated_optics_mode';
        }
      } catch (e) {}
      return NaN;
    }

    var strict = (opts.strictRSource === true);   // strict mode for publication
    var cQ = predictQualityFactor(iq, qModel);
    if (!Number.isFinite(cQ)) return NaN;
    var r, src;
    if (Number.isFinite(rOverride)) {
      r = rOverride; src = 'rOverride';
    } else if (strict && opts.requireCalibrated) {
      // Strict path : refuse to compute Q if calibrated R isn't available.
      // GPT10-P1.1 (round-12 GPT-5.5 audit, 2026-05-08) — even in strict
      // mode the R fed to Q must be the FINAL POST-CAP value (the
      // round-9 contract), not the raw scoreCalibrated. Round 12
      // reproduced live `predictQualityScore(iq, qModel, undefined,
      // {strictRSource:true, requireCalibrated:true})` returning Q=72
      // for a cell with technicalCap.factor=0.5 (R_final=45),
      // identical to the explicit raw diagnostic path. The strict
      // branch now uses the same source-of-truth helper as the
      // default branch ; raw is only used when opts.useRawCalibratedR
      // is explicitly true.
      var _ssH_strict = (typeof window !== 'undefined') ? window.scoreStatusHelpers : null;
      var rStrictFinal = NaN;
      if (!opts.useRawCalibratedR) {
        if (_ssH_strict && _ssH_strict.getFinalRScore) {
          rStrictFinal = _ssH_strict.getFinalRScore(iq, 'calibrated');
        } else if (Number.isFinite(iq.R_final)) {
          rStrictFinal = iq.R_final;
        } else if (Number.isFinite(iq.score)
                   && typeof iq.scoreSource === 'string'
                   && iq.scoreSource.indexOf('calibrated') === 0) {
          rStrictFinal = iq.score;
        }
      }
      if (Number.isFinite(rStrictFinal)) {
        r = rStrictFinal;
        src = (iq.technicalCap && iq.technicalCap.ok === false)
          ? 'calibrated+technicalCap_strict'
          : 'calibrated_strict';
      } else if (Number.isFinite(iq.scoreCalibrated)) {
        // Either useRawCalibratedR is set, or no post-cap value exists
        // (e.g. iq.score not yet written). Use raw as a last resort.
        r = iq.scoreCalibrated;
        src = opts.useRawCalibratedR ? 'calibrated_raw_strict' : 'calibrated_strict';
      } else {
        try { iq._lastQRSource = 'calibrated_unavailable_strict'; } catch (e) {}
        // GPT-5.5 audit S1-02 (G-P0.2, 2026-05-06) — Q-score MUST NOT mutate
        // the R-score provenance (iq.scoreStatus). Q is a derived score
        // with its own provenance ; write iq.qScoreStatus instead so the
        // matrix UI can show two separate badges (R + Q) when they diverge.
        try {
          var _ssH = (typeof window !== 'undefined') ? window.scoreStatusHelpers : null;
          if (_ssH && _ssH.fromLegacyString) iq.qScoreStatus = _ssH.fromLegacyString('calibrated_unavailable_strict');
        } catch (e) {}
        return NaN;
      }
    // GPT9-P1.3 (round-11 GPT-5.5 audit, 2026-05-08) — Q must be
    // computed from the FINAL post-cap R (iq.R_final / iq.score), not
    // the raw scoreCalibrated. Round 11 reproduced live :
    //   iq.scoreCalibrated=90, technicalCap.factor=0.5, R_final=45
    //   → predictQualityScore returned Q=72 (90×0.8) instead of 36
    //     (45×0.8) — twice the clinical Q.
    // Priority order :
    //   1. iq.R_final  (alias the pipeline writes after capping)
    //   2. iq.score    (the post-cap value when scoreSource starts
    //                   with 'calibrated', i.e. the pipeline's
    //                   chosen R)
    //   3. iq.scoreCalibrated (raw, only if no capped value exists)
    //   4. iq.scoreHeuristic
    //   5. iq.score_legacy
    // An `opts.useRawCalibratedR` escape hatch preserves the legacy
    // behaviour for diagnostic-only scripts that explicitly want the
    // pre-cap calibrated value.
    } else if (!opts.useRawCalibratedR && Number.isFinite(iq.R_final)) {
      r = iq.R_final; src = 'R_final';
    } else if (!opts.useRawCalibratedR
               && Number.isFinite(iq.score)
               && typeof iq.scoreSource === 'string'
               && iq.scoreSource.indexOf('calibrated') === 0) {
      r = iq.score;
      src = (iq.scoreSource === 'calibrated+technicalCap')
        ? 'calibrated+technicalCap'
        : 'calibrated';
    } else if (Number.isFinite(iq.scoreCalibrated)) {
      r = iq.scoreCalibrated;
      src = opts.useRawCalibratedR ? 'calibrated_raw' : 'calibrated';
    } else if (Number.isFinite(iq.scoreHeuristic)) {
      r = iq.scoreHeuristic; src = 'heuristic_fallback';
    } else if (Number.isFinite(iq.score)) {
      r = iq.score; src = 'score_legacy';
    } else {
      try { iq._lastQRSource = 'r_unavailable'; } catch (e) {}
      // G-P0.2 — Q-only provenance.
      try {
        var _ssH2 = (typeof window !== 'undefined') ? window.scoreStatusHelpers : null;
        if (_ssH2 && _ssH2.fromLegacyString) iq.qScoreStatus = _ssH2.fromLegacyString('r_unavailable');
      } catch (e) {}
      return NaN;
    }
    try { iq._lastQRSource = src; } catch (e) {}
    // G-P0.2 — propagate the resolved src to iq.qScoreStatus (NOT
    // iq.scoreStatus). The original UX1 code wrote to iq.scoreStatus,
    // which polluted the R-score provenance whenever Q was computed.
    // GPT-5.5 audit observed that this could cause iq.score to be
    // heuristic while iq.scoreStatus said CALIBRATED.
    try {
      var _ssH3 = (typeof window !== 'undefined') ? window.scoreStatusHelpers : null;
      if (_ssH3 && _ssH3.fromLegacyString) {
        var _mapped = _ssH3.fromLegacyString(src);
        if (_mapped && _mapped !== window.SCORE_STATUS.UNKNOWN) {
          iq.qScoreStatus = _mapped;
        }
      }
    } catch (e) {}
    // Also expose qRSource (the R input that fed Q) so CSV / tooltips
    // can show "Q = R(calibrated) × cQ" or "Q = R(heuristic_fallback) × cQ".
    try { iq.qRSource = src; } catch (e) {}
    var q = r * cQ;
    if (q < 0)   q = 0;
    if (q > 100) q = 100;
    return q;
  }

  /** Apply a fitted model to a row. Returns P(correct).
   *  When the model was fitted chance-aware (audit P0-3), pass the
   *  observation's nChoices so the per-task baseline is honoured.
   *  For legacy (non-chance-aware) models, nChoices is ignored. */
  function predictWithModel(model, featuresObj, nChoices) {
    if (!model || !model.coefs) return NaN;
    var z = model.intercept;
    var ok = true;
    model.features.forEach(function (f) {
      var v = featuresObj[f];
      if (!Number.isFinite(v)) { ok = false; return; }
      var s = model.standardization[f];
      if (!s) { ok = false; return; }
      var zv = (v - s.mean) / s.std;
      z += model.coefs[f] * zv;
    });
    if (!ok) return NaN;
    var sigma = 1 / (1 + Math.exp(-z));
    if (model.chanceAware && Number.isFinite(nChoices) && nChoices > 1) {
      var p0 = 1 / nChoices;
      return p0 + (1 - p0) * sigma;
    }
    return sigma;
  }

  // ─────────────────────────────────────────────────────────────────────
  //   P3.4 — Apply calibrated model to matrix scores
  //   Toggle state stored in localStorage. When ON, applyReadabilityWeights
  //   replaces iq.score with the calibrated prediction.
  // ─────────────────────────────────────────────────────────────────────
  var TOGGLE_KEY = 'aiolsci_calibration_toggle_v1';
  // In-memory fallback : authoritative when localStorage silently fails
  // (Blob URL opaque origin can drop writes without throwing).
  var _toggleInMemory = null;   // null = "not set yet, read from storage"

  function getCalibrationToggle() {
    if (_toggleInMemory != null) return _toggleInMemory;
    try {
      var v = localStorage.getItem(TOGGLE_KEY);
      _toggleInMemory = (v === '1');
      return _toggleInMemory;
    } catch (e) {
      _toggleInMemory = false;
      return false;
    }
  }
  function setCalibrationToggle(on) {
    _toggleInMemory = !!on;       // authoritative
    try { localStorage.setItem(TOGGLE_KEY, on ? '1' : '0'); }
    catch (e) { /* localStorage not available — memory fallback used */ }
  }

  /**
   * Build a feature vector from an iq object for a given letter slot.
   * For single-letter stimuli, slot=0. For multi-letter (EHONC, ETDRS),
   * slot ∈ [0, 4] selects the per-letter margin/topology.
   */
  function _featuresFromIq(iq, slot) {
    var s = (slot != null) ? slot : 0;
    var margin = (iq.templateMargins && iq.templateMargins[s] != null)
                  ? iq.templateMargins[s] : NaN;
    var topo   = (iq.templateTopologyPerLetter && iq.templateTopologyPerLetter[s] != null)
                  ? iq.templateTopologyPerLetter[s] : 1.0;
    // Round 4.2.1 audit fix — expose pTrue (raw template probability for
    // the true letter) and contrastLogReserve as additional features.
    var pTrue  = (iq.templatePsPerLetter && iq.templatePsPerLetter[s] != null)
                  ? iq.templatePsPerLetter[s] : NaN;
    // Round 7.3.B — also expose RAW features so a future v5 model can
    // train on them without going through heuristic transforms.
    //   contrastReserve          (legacy)  = iq.contrastCap
    //                                       = 0.10 + 0.90 · saturated(reserve)
    //                                       — heuristic monotone transform
    //   absoluteStrokeContrast   (raw)     = the actual measured contrast
    //   topologyError            (legacy)  = 1 − topology      (sign convention)
    //   topologyRaw              (raw)     = templateTopology[s] ∈ [0, 1]
    //
    // Old fitted models (R10/R11) keep working with the legacy keys ;
    // future v5+ models can opt into the raw versions.
    return {
      pTrue:                  pTrue,
      margin:                 margin,
      topologyError:          1 - topo,
      topologyRaw:            topo,
      contrastReserve:        iq.contrastCap,             // legacy (capped)
      contrastLogReserve:     iq.contrastLogReserve,      // round 1.4 feature
      absoluteStrokeContrast: iq.absoluteStrokeContrast,  // round 7.3 raw
      phaseBad:               iq.phaseBad,
      ghostSharp:             iq.ghostSharp,
      ghostBroad:             iq.ghostBroad
    };
  }

  /**
   * Predict a calibrated cell score from an iq object using the saved model.
   *   - Multi-letter cell (length > 1) : per-letter prediction → lineScoreKofN
   *     with chance correction (k = ⌈0.6·n⌉, nChoices from iq).
   *   - Single-letter cell : direct chance-corrected probability.
   *   - No template observer features : returns NaN (caller falls back to heuristic).
   */
  // Audit P0.5 — Strict nChoices resolver.
  // 1. If iq.nChoices is finite ≥ 2, use it (canonical source).
  // 2. Else, infer from iq.stimulusKind via the canonical mapping below.
  // 3. Else, return NaN (no silent fallback).
  // The mapping mirrors PROTOCOL §3 (n-AFC table in METHODOLOGY.md).
  var _STIMKIND_TO_NCHOICES = {
    sloan:                  10,
    letters:                 5,
    etdrs:                  10,
    tumblingE:               4,
    // Audit P3.2 — explicit Landolt variants.
    landoltC:                4,    // legacy alias for landoltC_4afc_custom
    landoltC_4afc:           4,    // legacy alias
    landoltC_4afc_custom:    4,
    landoltC_8afc:           8,    // legacy alias
    landoltC_8afc_iso:       8
  };

  // Audit A7.1 — stimulus kinds NOT eligible for the official training
  // pipeline. The current Landolt 8-AFC ISO observer scores ~0.2 on
  // pristine images (close to chance 1/8), so the model would learn
  // "Landolt ISO clean ≈ unreadable" — false. Until the orientation
  // observer is tuned for 8-AFC (audit A8.1), trials with these kinds
  // are flagged excludeFromTraining=true and dropped from R/Q/U/E fits.
  // They remain VISIBLE in the UI for diagnostic purposes.
  // Audit P0.4 (2026-05-02 PM) — Landolt 8-AFC ISO exclusion LIFTED.
  //
  // Previously excluded because the orientation observer gave pTrue ≈ 0.20
  // on clean images (near chance 1/8). Audit A8.1 (mean-template centering
  // + adaptive β) raised pTrue to ≈ 0.99 on clean 8-AFC images, verified
  // externally. The kind is now eligible for official R / Q / U / E fits
  // alongside the other Sloan-family stimuli.
  //
  // Should regression be detected (e.g., post-fix changes to the observer
  // dropping pTrue back below ~0.85 on clean images), restore the entry
  // 'landoltC_8afc_iso': true to re-exclude until re-tuning is done.
  var _STIMKIND_EXCLUDE_FROM_TRAINING = {
    // Empty by default. All Sloan-family stimuli (sloan single, EHONC,
    // ETDRS, Tumbling-E, Landolt 4-AFC custom, Landolt 8-AFC ISO) are
    // now eligible for training after the A8.1 / Sloan-geometry fixes.
  };

  function _isStimKindExcludedFromTraining(stimulusKind) {
    return !!(_STIMKIND_EXCLUDE_FROM_TRAINING[stimulusKind]);
  }

  // ─────────────────────────────────────────────────────────────────
  //  Audit P0.1 (2026-05-02) — UNIFIED ELIGIBILITY GATE.
  //
  //  Single source of truth for "should this row be used in any official
  //  R / Q / U / E fit ?". Previously, the four prep functions
  //  (_prepXYWithTarget, _qPrepXY, _uPrepXY, E-model causal prep) and
  //  cross-validation each had slightly different filters — some
  //  checked only technicalExclusion, others added calibrationEligible
  //  + excludeFromTraining + stimKind. The drift meant Landolt 8-AFC
  //  rows or technical-exclusion rows could leak into Q/U/E fits and
  //  contaminate the standardisation.
  //
  //  Use isRowEligibleForOfficialFit(r) EVERYWHERE :
  //    - feature/target prep (R_AFC, R_clin, Q, U, E)
  //    - feature standardisation (mean/std on filtered rows ONLY)
  //    - cross-validation
  //    - support counts in model reports
  //    - any export of "rows used to fit model X"
  // ─────────────────────────────────────────────────────────────────
  function isRowEligibleForOfficialFit(r) {
    if (!r) return false;
    if (r.technicalExclusion === true) return false;
    if (r.calibrationEligible === false) return false;
    if (r.excludeFromTraining === true) return false;
    if (_isStimKindExcludedFromTraining(r.stimulusKind)) return false;
    // Audit 2026-05-02 (post-audit external #4) — templateMatchesStimulusRenderer
    // becomes a HARD GATE for official fits. A pilot-grade row with
    // stimulus rendered via V2 SloanLike but templates built via the
    // analytical vector path (or vice-versa) MUST NOT enter the model.
    //
    // Audit 2026-05-05 (external GPT-5.5 review) — also reject `null`. A
    // null value means the renderer family check was not computed (legacy
    // rows pre-audit P4β.1, or rows where the templateObserver returned
    // null altogether). Accepting them silently pollutes the official fit
    // because we cannot prove the templates match the stimulus. Pilot
    // sessions can override via opts.allowMissingProvenance, but the
    // default behaviour is strict.
    if (r.templateMatchesStimulusRenderer === false) return false;
    if (r.templateMatchesStimulusRenderer == null) return false;
    return true;
  }

  // Audit 2026-05-02 (post-audit external #5) — STRICT publication-grade
  // eligibility. Used for the production refit that ships in the publi /
  // patent submission. Adds on top of the official-fit gate :
  //    - renderingPath must be sloanlike_font_outline*
  //    - optotypeGeometryVersion must be sloanlike_font_outline_v1
  //    - fontFamily must be exactly 'AIOLSci-SloanLike'
  //    - templateMatchesStimulusRenderer must be strictly TRUE (not null)
  // Pilot-grade rows (analytical vector or legacy) are EXCLUDED from
  // publication fits even if they pass isRowEligibleForOfficialFit.
  function isRowEligibleForPublicationFit(r) {
    if (!r) return false;
    if (!isRowEligibleForOfficialFit(r)) return false;
    // Audit 2026-05-02 (post-audit external pass 6) — STRICT publication
    // gate. Each condition catches a real failure mode :
    //   • calibrationEligible !== true : trial didn't pass the per-row
    //     contract (renderer mismatch, missing nChoices, etc.).
    //   • stimulusKind not in {sloan, etdrs} : EHONC, Landolt, Tumbling-E
    //     are not rendered via the AIOLSci-SloanLike font (font has only
    //     CDHKNORSVZ glyphs).
    //   • sessionMode != 'publication' or buildProfileAtTrial != 'publication':
    //     a row from an old internal session can't slip into the production
    //     publication fit even if its other fields look right.
    //   • examinerId empty : grouped CV would collapse to a single fold.
    if (r.calibrationEligible !== true) return false;
    if (r.templateMatchesStimulusRenderer !== true) return false;
    var sk = String(r.stimulusKind || '');
    if (sk !== 'sloan' && sk !== 'etdrs') return false;
    var rp = String(r.renderingPath || r.stimulusRenderingPath || '');
    if (rp !== 'sloanlike_font_outline'
     && rp !== 'sloanlike_font_outline_row') return false;
    var gv = String(r.optotypeGeometryVersion || '');
    if (gv !== 'sloanlike_font_outline_v1'
     && gv !== 'sloanlike_font_outline_row_v1') return false;
    if (r.fontFamily !== 'AIOLSci-SloanLike') return false;
    if (String(r.sessionMode || '') !== 'publication') return false;
    if (String(r.buildProfileAtTrial || '') !== 'publication') return false;
    if (!String(r.examinerId || '').trim()) return false;
    // Audit 2026-05-02 (post-audit external pass 7 — P0-2) — nChoices is
    // MANDATORY in publication mode, and must equal 10 (Sloan/ETDRS use
    // the same 10-letter alphabet CDHKNORSVZ). The previous condition
    // `if (Number.isFinite(r.nChoices) && r.nChoices !== 10) return false`
    // accepted rows where nChoices was missing (NaN/undefined). That
    // would let an old incomplete row enter Q/U/E/VA fits silently
    // even though R would refuse it later for missing p0.
    if (!Number.isFinite(r.nChoices) || r.nChoices !== 10) return false;
    return true;
  }

  // Audit 2026-05-02 (post-audit external pass 3) — async runtime check
  // that the AIOLSci-SloanLike font renderer is fully loaded and that its
  // family-name matches exactly. Resolves to the renderer object on
  // success, rejects with a typed error otherwise.
  // Use this BEFORE startSession() in publication mode to block the user
  // from collecting unfilterable training data.
  function assertPublicationRendererReady() {
    if (typeof window === 'undefined') {
      return Promise.reject(new Error('no_window'));
    }
    var pre = window.AIOLSCI_SLOAN_READY
              ? Promise.resolve(window.AIOLSCI_SLOAN_READY)
              : Promise.resolve();
    return pre.then(function () {
      if (!window.SLOAN_REF_RENDERER) {
        throw new Error('SLOAN_REF_RENDERER not initialized — font load probably failed');
      }
      if (window.AIOLSCI_SLOAN_RENDERER !== 'font') {
        throw new Error('Active renderer is "' + window.AIOLSCI_SLOAN_RENDERER
                        + '" — publication mode requires "font"');
      }
      if (window.SLOAN_REF_RENDERER.fontFamily !== 'AIOLSci-SloanLike') {
        throw new Error('Loaded font family is "' + window.SLOAN_REF_RENDERER.fontFamily
                        + '" — publication mode requires exactly "AIOLSci-SloanLike"');
      }
      return window.SLOAN_REF_RENDERER;
    });
  }
  function _resolveNChoices(iq) {
    if (!iq) return NaN;
    if (Number.isFinite(iq.nChoices) && iq.nChoices >= 2) return iq.nChoices;
    if (iq.stimulusKind && Object.prototype.hasOwnProperty.call(_STIMKIND_TO_NCHOICES, iq.stimulusKind)) {
      return _STIMKIND_TO_NCHOICES[iq.stimulusKind];
    }
    return NaN;
  }

  // GPT17-P1.2 (round-19 GPT-5.5 audit, 2026-05-08) — model-bundle
  // schema validation. Round 19 flagged that the package accepted
  // any object with the right shape as a calibrated model (no
  // version check, no opticsMode check, no feature-list check, no
  // stdev > 0, no finite coefs). Risks : a stale or corrupted
  // bundle in localStorage, a model trained with a different
  // renderer / feature schema, or an injected model.
  //
  // `validateModelBundle(model, opts)` returns `{ ok, errors[], warnings[] }`.
  // Required structural checks :
  //   * model is an object
  //   * model.features is a non-empty array of strings
  //   * model.standardization[f] exists for every feature, with
  //     std > 0
  //   * model.coefs[f] is finite for every feature
  //   * model.intercept is finite (or absent → treated as 0)
  // Optional manifest checks (warnings, not errors) :
  //   * version, opticsMode, fittedAt, n
  // The function is exposed via `window.calibrationTool.validateModelBundle`
  // so tests can call it directly. `predictCalibratedScore` and
  // `predictQualityFactor` use it internally and return NaN with
  // BLOCKED_NO_MODEL on structural failure.
  function validateModelBundle(model, opts) {
    opts = opts || {};
    var errors = [], warnings = [];
    if (!model || typeof model !== 'object') {
      return { ok: false, errors: ['model is null or not an object'], warnings: warnings };
    }
    // Structural : a leaf model has features + standardization + coefs.
    if (model.features !== undefined) {
      if (!Array.isArray(model.features) || model.features.length === 0) {
        errors.push('model.features must be a non-empty array');
      } else {
        if (!model.standardization || typeof model.standardization !== 'object') {
          errors.push('model.standardization missing');
        }
        if (!model.coefs || typeof model.coefs !== 'object') {
          errors.push('model.coefs missing');
        }
        if (model.standardization && model.coefs) {
          for (var i = 0; i < model.features.length; i++) {
            var f = model.features[i];
            if (typeof f !== 'string' || !f) {
              errors.push('model.features[' + i + '] is not a non-empty string');
              continue;
            }
            var s = model.standardization[f];
            if (!s || typeof s !== 'object') {
              errors.push('model.standardization[' + JSON.stringify(f) + '] missing');
              continue;
            }
            if (!Number.isFinite(s.mean)) {
              errors.push('model.standardization[' + JSON.stringify(f) + '].mean not finite');
            }
            if (!Number.isFinite(s.std) || s.std <= 0) {
              errors.push('model.standardization[' + JSON.stringify(f) + '].std must be > 0 finite');
            }
            var c = model.coefs[f];
            if (!Number.isFinite(c)) {
              errors.push('model.coefs[' + JSON.stringify(f) + '] not finite');
            }
          }
        }
      }
      if (model.intercept !== undefined && !Number.isFinite(model.intercept)) {
        errors.push('model.intercept not finite');
      }
    }
    // Manifest checks (downgraded to warnings — production builds
    // should harden these to errors via opts.strictManifest).
    if (!model.version)              warnings.push('model.version missing');
    if (!model.fittedAt)             warnings.push('model.fittedAt missing');
    if (model.opticsMode === undefined) warnings.push('model.opticsMode missing');
    if (opts.expectedOpticsMode && model.opticsMode
        && model.opticsMode !== opts.expectedOpticsMode) {
      errors.push('model.opticsMode mismatch (got ' + model.opticsMode
                + ', expected ' + opts.expectedOpticsMode + ')');
    }
    if (opts.strictManifest) {
      // Promote manifest warnings to errors for clinical builds.
      while (warnings.length) errors.push(warnings.shift());
    }
    // 2026-05-11 (Phase RQ-P1-05 — audit Round 16 P1-05) — RECURSIVE VALIDATION.
    //
    // Bundles produced by `fitAllStimuli*` carry a `globalModel` and a
    // `stimModels` map (per-stimulus sub-models). Audit Round 16 reproduced
    // live that a bad sub-model (e.g. `stimModels.letters.standardization.pTrue.std = 0`)
    // passed validateModelBundle({ok: true}) because the function only
    // inspected the LEAF that happened to be the root. We now recurse into
    // both globalModel and every stimModels[k] so the full bundle is checked.
    function _validateLeaf(leafModel, prefix) {
      if (!leafModel) return;
      var leafRes = validateModelBundle(leafModel, opts);
      for (var li = 0; li < leafRes.errors.length; li++) {
        errors.push(prefix + leafRes.errors[li]);
      }
      // Warnings preserved on the bundle level — not promoted to leaf-level
      // unless strictManifest is set.
      for (var lj = 0; lj < leafRes.warnings.length; lj++) {
        warnings.push(prefix + leafRes.warnings[lj]);
      }
    }
    if (model.globalModel && typeof model.globalModel === 'object') {
      _validateLeaf(model.globalModel, 'globalModel.');
    }
    if (model.stimModels && typeof model.stimModels === 'object') {
      var stimKeys = Object.keys(model.stimModels);
      for (var sk = 0; sk < stimKeys.length; sk++) {
        var stimName = stimKeys[sk];
        _validateLeaf(model.stimModels[stimName], 'stimModels[' + JSON.stringify(stimName) + '].');
      }
      if (stimKeys.length === 0 && !model.globalModel && model.features === undefined) {
        errors.push('bundle has neither features (leaf) nor globalModel nor any stimModels');
      }
    }
    return { ok: errors.length === 0, errors: errors, warnings: warnings };
  }

  function predictCalibratedScore(iq, model, opts) {
    // Audit 2026-05-06 (S1.1 — Opus + GPT-5.5 software audit) — opts arg
    // added to control the per-stim → global fallback. Pass
    // { allowGlobalFallback: true } to use the global model when no
    // per-stim model exists. Default = strict, refuse to fall back.
    opts = opts || {};
    if (!iq || !model) return NaN;

    // GPT-P0.1 (round-3 GPT-5.5 audit, 2026-05-07) — HARD BLOCK guard.
    //
    // GPT reproduced live the most dangerous wrong-answer path :
    //
    //   const iq = {
    //     scoreStatus: SS.BLOCKED_OBSERVER_FAILED,
    //     calibrationEligible: false,
    //     templatePsPerLetter: [0.8, 0.8, 0.8, 0.8, 0.8],   // synthetic finite probs
    //     templateMargins:    [0.5, 0.5, 0.5, 0.5, 0.5],   // synthetic finite margins
    //     templateMatchesStimulusRenderer: true,
    //     ...
    //   };
    //   predictCalibratedScore(iq, model)  →  95.26
    //   iq.scoreStatus                      →  'calibrated'    ← WRONG
    //
    // The function happily computed a calibrated score from synthetic
    // template features that the upstream pipeline had ALREADY rejected
    // as invalid (template observer failed, IQ marked non-eligible).
    // Result : the surgeon could see a clean 95/100 calibrated number
    // on a cell whose underlying observer crashed and produced no real
    // recognition data.
    //
    // Fix : refuse to predict from an IQ that the upstream pipeline has
    // already flagged as blocked or non-eligible. Callers that
    // deliberately want to bypass the gate (e.g. internal diagnostics
    // or model fit) must pass opts.ignoreEligibilityForDiagnostics.
    var _ssH_pre = (typeof window !== 'undefined') ? window.scoreStatusHelpers : null;
    // Hoisted from below so the GPT5-P1.2 poly guard (which fires
    // BEFORE the GPT2-P1.3 hard-block check) can stamp the
    // BLOCKED_UNVALIDATED_OPTICS_MODE status.
    var _SS_pcsEarly = (typeof window !== 'undefined' && window.SCORE_STATUS) || null;

    // GPT5-P1.2 (round-7 GPT-5.5 audit, 2026-05-07) — polychromatic
    // optics-mode guard. The R/Q/U/E calibration models were trained
    // on monochromatic 543-nm trials (see 06_KNOWN_LIMITATIONS.md
    // §poly). Applying the same coefficients to a polychromatic
    // simulation extrapolates the model out of its training domain.
    // We mark the cell BLOCKED_UNVALIDATED_OPTICS_MODE rather than
    // surface a calibrated score with hidden invalidity. Caller can
    // bypass via opts.allowPolyOnMonoModel for diagnostics.
    if (!opts.ignoreEligibilityForDiagnostics
        && !opts.allowPolyOnMonoModel
        && (iq.opticsMode === 'poly' || iq.polyEnabled === true)
        && (!model.opticsMode || model.opticsMode === 'mono_543nm')) {
      if (typeof console !== 'undefined' && console.info
          && !predictCalibratedScore._warnedPolyOnMono) {
        console.info('[calibration] refusing calibrated score : the loaded '
          + 'model was trained on monochromatic 543 nm but the current '
          + 'simulation runs polychromatic. Pass opts.allowPolyOnMonoModel '
          + 'to override (diagnostics only).');
        predictCalibratedScore._warnedPolyOnMono = true;
      }
      try {
        if (_ssH_pre && _ssH_pre.setScoreStatusIfMoreSevere && _SS_pcsEarly) {
          _ssH_pre.setScoreStatusIfMoreSevere(iq, _SS_pcsEarly.BLOCKED_UNVALIDATED_OPTICS_MODE);
        } else if (_SS_pcsEarly) {
          iq.scoreStatus = _SS_pcsEarly.BLOCKED_UNVALIDATED_OPTICS_MODE;
        }
      } catch (e) {}
      return NaN;
    }

    if (!opts.ignoreEligibilityForDiagnostics) {
      // GPT2-P1.3 (round-4 GPT-5.5 audit, 2026-05-07) — helper-independent
      // hard-block check via string-prefix regex. The previous round only
      // checked isBlocked(...) through scoreStatusHelpers ; if the helper
      // module hadn't loaded yet AND calibrationEligible was accidentally
      // true, predictCalibratedScore returned a finite score on a cell
      // whose scoreStatus was already 'blocked_observer_failed'. The
      // canonical enum prefix `blocked_` is now treated as a hard block
      // even before helpers load, closing the load-order vulnerability.
      //
      // 2026-05-10 (Phase RQ-F) — EXCEPTION FOR CAL_ONLY BLOCKS.
      // The blocked_calibrated_unavailable / blocked_no_model family is
      // a *prior* probe failure (the cell tried calibration before a
      // model was available). It is NOT an upstream observer/PSF block.
      // When a fresh model is then loaded and the cell is re-evaluated,
      // we MUST allow the prediction to proceed — otherwise the stale
      // status from the first probe sticks and the cell never gets a
      // calibrated value. Real upstream blocks (observer_failed,
      // psf_partial_coverage, timeout, …) still hard-block here.
      var CAL_ONLY_BLOCKED_RE_PCS = /^(blocked_no_model|blocked_no_per_stim_model|blocked_unvalidated_optics_mode|blocked_calibration_disabled|blocked_calibrated_unavailable)$/;
      var statusBlockedString = typeof iq.scoreStatus === 'string'
                              && /^blocked_/.test(iq.scoreStatus);
      var statusIsCalOnly = typeof iq.scoreStatus === 'string'
                         && CAL_ONLY_BLOCKED_RE_PCS.test(iq.scoreStatus);
      var hasHardBlock =
            !statusIsCalOnly
         && (
              iq.calibrationEligible === false
           || iq.metaError
           || statusBlockedString
           || (_ssH_pre && _ssH_pre.isBlocked && _ssH_pre.isBlocked(iq.scoreStatus))
         );
      if (hasHardBlock) {
        if (typeof console !== 'undefined' && console.info
            && !predictCalibratedScore._warnedHardBlock) {
          console.info('[predictCalibratedScore] refusing to predict on a '
                     + 'pre-blocked IQ (calibrationEligible=' + iq.calibrationEligible
                     + ', scoreStatus=' + iq.scoreStatus
                     + ', metaError=' + (iq.metaError || 'none') + ').');
          predictCalibratedScore._warnedHardBlock = true;
        }
        // Do not stamp a new status — preserve the upstream cause.
        return NaN;
      }
    }

    // G-P1.3 (GPT-5.5 audit 2026-05-06) — declare the SS handles up-front
    // so each early return below can stamp a specific BLOCKED_* status.
    // Previously these branches just returned NaN, leaving the surgeon
    // with a generic "—" instead of a cell-specific cause (renderer
    // mismatch vs degenerate observer vs missing nChoices etc.).
    var _SS_pcsTop  = (typeof window !== 'undefined' && window.SCORE_STATUS) || null;
    var _ssH_pcs    = (typeof window !== 'undefined') ? window.scoreStatusHelpers : null;
    function _setBlockingStatus(blockingValue) {
      if (!_SS_pcsTop) return;
      if (_ssH_pcs && _ssH_pcs.setScoreStatusIfMoreSevere) {
        _ssH_pcs.setScoreStatusIfMoreSevere(iq, blockingValue);
      } else {
        try { iq.scoreStatus = blockingValue; } catch (e) {}
      }
    }
    // Audit 2026-05-03 — refuse to score cells with template/stimulus
    // renderer mismatch. The N.5 / audit-external-#1 gate flags cells where
    // the template observer used different renderer than the rendered
    // stimulus, which makes pTrue / margin meaningless (often below chance).
    // Without this guard, the calibrated prediction extrapolates outside
    // its training distribution and saturates the sigmoid to ~1.0, giving
    // the user a falsely confident "99 %" reading on a cell that the
    // template observer literally cannot read. Same gate as is already
    // applied at training time (calibrationEligible criterion).
    if (iq.templateMatchesStimulusRenderer === false) {
      if (typeof console !== 'undefined' && console.info
          && !predictCalibratedScore._warnedRendererMismatch) {
        console.info('[calibration] cell with templateMatchesStimulusRenderer=false '
          + 'detected — refusing calibrated score (audit N.5). The cell will fall '
          + 'back to the heuristic display. Affects EHONC / letters cells when '
          + 'the AIOLSci-SloanLike font does not contain the glyph "E".');
        predictCalibratedScore._warnedRendererMismatch = true;
      }
      // G-P1.3 — surface the renderer mismatch in scoreStatus.
      if (_SS_pcsTop) _setBlockingStatus(_SS_pcsTop.BLOCKED_RENDERER_MISMATCH);
      return NaN;
    }
    // Audit 2026-05-06 (S1.2 — Opus + GPT-5.5 software audit) — also reject
    // null. The training-side gate (isRowEligibleForOfficialFit) rejects
    // both `false` AND `null` since the Vague-1 fix. The prediction-side
    // gate previously only rejected `false`, creating an asymmetry : a
    // row whose templateMatchesStimulusRenderer was null (e.g., orientation
    // observer when reference renderingPath is unknown — see
    // templateObserver.js:1195) would be excluded from training but
    // accepted at prediction time. New : reject null too.
    if (iq.templateMatchesStimulusRenderer == null) {
      if (typeof console !== 'undefined' && console.info
          && !predictCalibratedScore._warnedRendererMissing) {
        console.info('[calibration] cell with templateMatchesStimulusRenderer=null '
          + 'detected — refusing calibrated score (audit S1.2). The cell will fall '
          + 'back to the heuristic display. This typically indicates an orientation '
          + 'observer (Tumbling-E, Landolt-C) where the reference renderingPath was '
          + 'not propagated through the rendering chain.');
        predictCalibratedScore._warnedRendererMissing = true;
      }
      // O-P1.2 (Opus audit S1.2.b, 2026-05-06) — distinguish "renderer
      // mismatch" from "observer missing path". `false` means the
      // observer DID receive a path and it differs from the stimulus.
      // `null` means the orientation observer never saw a path (the
      // pipeline didn't propagate it), which is an internal bug to
      // fix, not a renderer issue. Surfacing the right cause makes the
      // tooltip actionable instead of misleading.
      if (_SS_pcsTop) _setBlockingStatus(_SS_pcsTop.BLOCKED_OBSERVER_MISSING_PATH);
      return NaN;
    }
    // Audit 2026-05-04 — refuse to score cells where the template observer
    // produced degenerate output (uniform softmax at chance level). This
    // happens in the matrix iq pipeline for an unknown reason (templateMatch
    // is true, dimensions match, font is correct, yet pTrue exactly equals
    // 1/nChoices and templateMargins are 0). Without this guard the model
    // saturates to ~99 % on cells where the template observer literally
    // cannot read anything, producing falsely-confident readability values.
    // Detection : pTrue values per letter are within 1e-4 of 1/nChoices AND
    // all margins are within 1e-4 of 0.
    var _psList = iq.templatePsPerLetter;
    var _nChoicesGuard = (Number.isFinite(iq.nChoices) && iq.nChoices >= 2)
                          ? iq.nChoices : NaN;
    if (Array.isArray(_psList) && _psList.length && Number.isFinite(_nChoicesGuard)) {
      var _chance = 1 / _nChoicesGuard;
      var _allChance = true;
      for (var _ip = 0; _ip < _psList.length; _ip++) {
        if (!Number.isFinite(_psList[_ip])
            || Math.abs(_psList[_ip] - _chance) > 1e-4) {
          _allChance = false;
          break;
        }
      }
      var _margList = iq.templateMargins;
      var _allZeroMargin = Array.isArray(_margList) && _margList.length
        ? _margList.every(function (m) { return Number.isFinite(m) && Math.abs(m) < 1e-4; })
        : false;
      if (_allChance && _allZeroMargin) {
        if (typeof console !== 'undefined' && console.info
            && !predictCalibratedScore._warnedDegenerateMatching) {
          console.info('[calibration] cell with degenerate template matching '
            + '(pTrue == chance, margins == 0) — refusing calibrated score. '
            + 'This typically affects matrix-rendered cells where the template '
            + 'observer pipeline produces uniform softmax. Calibration session '
            + 'cells (smart-sampler) are NOT affected. The cell will fall back '
            + 'to the heuristic display.');
          predictCalibratedScore._warnedDegenerateMatching = true;
        }
        // G-P1.3 — degenerate template observer output → BLOCKED_DEGENERATE.
        if (_SS_pcsTop) _setBlockingStatus(_SS_pcsTop.BLOCKED_DEGENERATE);
        return NaN;
      }
    }
    // Per-stimulus model bundle. Audit round 1.3 + 2026-05-03 update :
    //   Strict per-stim selection when a per-stim model exists (publication
    //   mode behaviour). When the requested stim has no per-stim model AND
    //   a global model is available in the bundle, fall back to global with
    //   a console warning. This avoids the pilot-mode dead end where every
    //   stim has too few trials for per-stim training (≤14) so stimModels
    //   is empty and predictCalibratedScore returns NaN for everything.
    //   In pilot mode the global fallback is the correct behaviour ; in
    //   publication mode the user is expected to have ≥50 trials per stim
    //   so the strict path is taken.
    // UX1 (audit 2026-05-06) — unified status enum, used at every exit point
    // below. Keeping the legacy iq._calibratedFallback writes for
    // backwards-compat ; iq.scoreStatus is the new authoritative field.
    var _SS_pcs = (typeof window !== 'undefined' && window.SCORE_STATUS) || null;
    if (model.stimModels) {
      var sk = iq.stimulusKind || 'letters';
      var sub = model.stimModels[sk];
      if (sub && sub.coefs) {
        model = sub;
        try { iq._calibratedFallback = null; } catch (e) {}
        // UX1 — sub-model resolved : tentatively CALIBRATED. The actual
        // score may still come back NaN below (degenerate features) — in
        // that case the caller (imageQuality.js) overrides this status.
        // GPT-P1.4 — go through the monotone helper so an upstream
        // BLOCKED_* (which the GPT-P0.1 hard-block normally catches
        // before we get here) can never be downgraded to CALIBRATED.
        try {
          if (_ssH_pcs && _ssH_pcs.setScoreStatusIfMoreSevere && _SS_pcs) {
            _ssH_pcs.setScoreStatusIfMoreSevere(iq, _SS_pcs.CALIBRATED);
          } else if (_SS_pcs) { iq.scoreStatus = _SS_pcs.CALIBRATED; }
        } catch (e) {}
      } else if (model.globalModel && model.globalModel.coefs) {
        // Audit 2026-05-06 (S1.1 — Opus + GPT-5.5 software audit) — STRICT.
        //
        // Previous behaviour : silently fell back to globalModel and only
        // emitted one console.info per session per stim. This let the
        // saturation case slip through — a 10-AFC Sloan-trained global
        // model applied to 5-AFC EHONC trials produces R ≈ 0.99 across
        // all cells because EHONC has a higher chance baseline (1/5) and
        // bigger margins for the same physical SNR. The surgeon would see
        // « 99 / 99 / 99 » in the EHONC matrix and believe everything is
        // perfect.
        //
        // New behaviour : require an explicit opts.allowGlobalFallback
        // === true to use the global model. Default = NaN, surfaces as
        // « not calibrated » in the UI. The caller can opt in for pilot
        // mode where global is the intended path.
        //
        // The iq._calibratedFallback tag is set so downstream UI can
        // surface a « Sloan-trained model on EHONC » red badge when
        // allowGlobalFallback is true.
        var allowGlobal = !!(opts && opts.allowGlobalFallback === true);
        if (!allowGlobal) {
          if (typeof console !== 'undefined' && console.info) {
            if (!predictCalibratedScore._warnedNoFallback) {
              predictCalibratedScore._warnedNoFallback = {};
            }
            if (!predictCalibratedScore._warnedNoFallback[sk]) {
              console.info('[calibration] no per-stim model for "' + sk
                + '" — REFUSING calibrated score (audit S1.1 strict). '
                + 'Pass opts.allowGlobalFallback=true to enable the global '
                + 'fallback. The cell will display « not calibrated ».');
              predictCalibratedScore._warnedNoFallback[sk] = true;
            }
          }
          try { iq._calibratedFallback = 'no_per_stim_model'; } catch (e) {}
          // UX1 — strict path : per-stim model required but missing.
          // GPT-P1.4 — monotone helper.
          try {
            if (_ssH_pcs && _ssH_pcs.setScoreStatusIfMoreSevere && _SS_pcs) {
              _ssH_pcs.setScoreStatusIfMoreSevere(iq, _SS_pcs.BLOCKED_NO_PER_STIM_MODEL);
            } else if (_SS_pcs) { iq.scoreStatus = _SS_pcs.BLOCKED_NO_PER_STIM_MODEL; }
          } catch (e) {}
          return NaN;
        }
        if (typeof console !== 'undefined' && console.info) {
          if (!predictCalibratedScore._warnedFallback) {
            predictCalibratedScore._warnedFallback = {};
          }
          if (!predictCalibratedScore._warnedFallback[sk]) {
            console.info('[calibration] no per-stim model for "' + sk
              + '" — falling back to global model (opt-in via '
              + 'allowGlobalFallback). UI must surface this as a pilot-grade '
              + 'badge.');
            predictCalibratedScore._warnedFallback[sk] = true;
          }
        }
        try { iq._calibratedFallback = 'global'; } catch (e) {}
        // UX1 — opt-in pilot path : score will be numeric but trained on a
        // different stimulusKind. Most-specific status that survives the
        // imageQuality.js calibToggleOn branch (preserved by guard there).
        // GPT-P1.4 — monotone helper.
        try {
          if (_ssH_pcs && _ssH_pcs.setScoreStatusIfMoreSevere && _SS_pcs) {
            _ssH_pcs.setScoreStatusIfMoreSevere(iq, _SS_pcs.CALIBRATED_GLOBAL_FALLBACK);
          } else if (_SS_pcs) { iq.scoreStatus = _SS_pcs.CALIBRATED_GLOBAL_FALLBACK; }
        } catch (e) {}
        model = model.globalModel;
      } else {
        try { iq._calibratedFallback = 'no_model'; } catch (e) {}
        // UX1 — neither per-stim nor global model available.
        // GPT-P1.4 — monotone helper.
        try {
          if (_ssH_pcs && _ssH_pcs.setScoreStatusIfMoreSevere && _SS_pcs) {
            _ssH_pcs.setScoreStatusIfMoreSevere(iq, _SS_pcs.BLOCKED_NO_MODEL);
          } else if (_SS_pcs) { iq.scoreStatus = _SS_pcs.BLOCKED_NO_MODEL; }
        } catch (e) {}
        return NaN;
      }
    } else if (model.globalModel && model.globalModel.coefs) {
      // Bundle has globalModel but no stimModels container at all (older
      // bundle format).
      //
      // GPT16-P1.1 (round-18 GPT-5.5 audit, 2026-05-08) — refuse to
      // unwrap silently. Round 18 reproduced live a clinical hazard :
      // a legacy `{globalModel:{coefs}}` bundle (no stimModels
      // container) was unwrapped into the per-stim path and applied
      // to EHONC/5-AFC, producing y=0.997 with no scoreStatus or
      // fallback flag. The known-limitations doc explicitly states
      // that the global model can saturate to R≈1.0 on EHONC.
      // Treat this as an implicit BLOCKED_NO_PER_STIM_MODEL unless
      // `opts.allowGlobalFallback === true`. When the caller does
      // opt-in, write CALIBRATED_GLOBAL_FALLBACK + the explicit
      // `legacy_global` provenance tag.
      if (!opts.allowGlobalFallback) {
        try {
          iq._calibratedFallback = 'legacy_global_only_refused';
          if (_setBlockingStatus && _SS_pcsTop && _SS_pcsTop.BLOCKED_NO_PER_STIM_MODEL) {
            _setBlockingStatus(_SS_pcsTop.BLOCKED_NO_PER_STIM_MODEL);
          } else if (_SS_pcs) {
            iq.scoreStatus = _SS_pcs.BLOCKED_NO_PER_STIM_MODEL;
          }
        } catch (e) {}
        return NaN;
      }
      // Opt-in path : explicit allowGlobalFallback. Tag provenance.
      try {
        iq._calibratedFallback = 'legacy_global';
        if (_ssH_pcs && _ssH_pcs.setScoreStatusIfMoreSevere
            && _SS_pcs && _SS_pcs.CALIBRATED_GLOBAL_FALLBACK) {
          _ssH_pcs.setScoreStatusIfMoreSevere(iq, _SS_pcs.CALIBRATED_GLOBAL_FALLBACK);
        } else if (_SS_pcs && _SS_pcs.CALIBRATED_GLOBAL_FALLBACK) {
          iq.scoreStatus = _SS_pcs.CALIBRATED_GLOBAL_FALLBACK;
        }
      } catch (e) {}
      model = model.globalModel;
    }
    if (!model.coefs) return NaN;
    var psPerLetter = iq.templatePsPerLetter;
    if (!Array.isArray(psPerLetter) || !psPerLetter.length) return NaN;
    var nLetters = psPerLetter.length;
    // Audit P0.5 — nChoices must come from iq.nChoices or be derivable from
    // iq.stimulusKind. The previous fallback (nLetters >= 5 ? 5 : 4) was
    // wrong for ETDRS rows of 5 letters where nChoices = 10, not 5.
    var nChoices = _resolveNChoices(iq);
    if (!Number.isFinite(nChoices) || nChoices < 2) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[predictCalibratedScore] nChoices missing or invalid for stimulusKind="' +
                     (iq.stimulusKind || '?') + '" — refusing to predict.');
      }
      // G-P1.3 — missing/invalid nChoices → BLOCKED_DEGENERATE.
      if (_SS_pcsTop) _setBlockingStatus(_SS_pcsTop.BLOCKED_DEGENERATE);
      return NaN;
    }
    var p0 = 1 / nChoices;

    if (nLetters > 1) {
      // Multi-letter: per-letter prediction → line score k-of-n.
      // For chance-aware models, predictWithModel already returns
      // P(correct) = p0 + (1-p0)·σ(z), so feed it directly to
      // lineScoreKofN which then chance-corrects the line as a whole.
      var perLetterPs = new Array(nLetters);
      for (var i = 0; i < nLetters; i++) {
        var feat = _featuresFromIq(iq, i);
        var p = predictWithModel(model, feat, nChoices);
        perLetterPs[i] = Number.isFinite(p) ? p : NaN;
      }
      var k = Number.isFinite(iq.kLine) ? iq.kLine : Math.ceil(0.6 * nLetters);
      if (typeof lineScoreKofN === 'function') {
        return lineScoreKofN(perLetterPs, k, nChoices);
      }
      // Fallback: average prediction
      var sum = 0, n = 0;
      for (var jj = 0; jj < perLetterPs.length; jj++) {
        if (Number.isFinite(perLetterPs[jj])) { sum += perLetterPs[jj]; n++; }
      }
      if (!n) return NaN;
      var pmean = sum / n;
      return 100 * Math.max(0, (pmean - p0) / (1 - p0));
    }

    // Single-letter: chance-corrected probability
    var feat0 = _featuresFromIq(iq, 0);
    var p1 = predictWithModel(model, feat0, nChoices);
    if (!Number.isFinite(p1)) return NaN;
    var corrected = (p1 - p0) / (1 - p0);
    if (corrected < 0) corrected = 0;
    if (corrected > 1) corrected = 1;
    return 100 * corrected;
  }

  // ─────────────────────────────────────────────────────────────────────
  //   Round 4.4 — Trial-filter breakdown
  //
  //   Walk the raw JSON trial list and report HOW MANY trials are kept /
  //   dropped for each fit (R and Q), and WHY. Mirrors the actual filters
  //   used inside fitAllStimuli / fitAllStimuliQuality + the per-feature
  //   missing-value drop done by _prepXY / _qPrepXY at fit time. Lets the
  //   user decide whether the current JSON is enough for a fit, or if a
  //   targeted calibration session is needed.
  // ─────────────────────────────────────────────────────────────────────
  var R_FEATURES_FOR_BREAKDOWN = ['pTrue', 'margin', 'contrastReserve',
    'phaseBad', 'ghostSharp', 'ghostBroad', 'topologyError'];

  /**
   * Inspect a single trial and return either {ok:true} (kept) or
   * {ok:false, reason:'…'} (dropped). The reasons are deliberately
   * coarse-grained — one line per row in the breakdown widget.
   * `kind` is 'R' or 'Q' to switch the feature set.
   */
  function _classifyTrial(r, kind) {
    if (!r) return { ok: false, reason: 'empty_row' };
    if (kind === 'R') {
      // R-fit needs a response (Don't know is a valid response, treated
      // as y=0 in the fit). We tolerate it but still need response present.
      if (r.response == null) {
        return { ok: false, reason: 'no_response' };
      }
      // Pre-Round-2.3 Tumbling-E rows had vertical labels swapped → drop.
      if (r.stimulusKind === 'tumblingE'
          && r.featureSchemaVersion !== FEATURE_SCHEMA_VERSION) {
        return { ok: false, reason: 'pre_v4_tumblingE' };
      }
      // Per-row feature completeness — same logic as _prepXY.
      // Single-letter trials store features at top level; multi-letter
      // trials store them under templateFeatures[i] but the fit aggregates
      // them via _featuresFromIq, so we only require pTrue / margin to be
      // computable. As a conservative proxy, require pTrue OR
      // templatePsPerLetter to be present, plus margin.
      var hasPTrue = Number.isFinite(r.pTrue)
        || (Array.isArray(r.templatePsPerLetter) && r.templatePsPerLetter.length);
      if (!hasPTrue) return { ok: false, reason: 'missing_pTrue' };
      if (!Number.isFinite(r.margin)) return { ok: false, reason: 'missing_margin' };
      return { ok: true, reason: null };
    }
    // Q-fit
    if (!Number.isFinite(r.qualityRating) || r.qualityRating < 1 || r.qualityRating > 5) {
      return { ok: false, reason: 'no_qualityRating' };
    }
    if (r.stimulusKind === 'tumblingE'
        && r.featureSchemaVersion !== FEATURE_SCHEMA_VERSION) {
      return { ok: false, reason: 'pre_v4_tumblingE' };
    }
    // Q-features must all be finite (matches _qPrepXY).
    for (var i = 0; i < Q_FEATURES.length; i++) {
      var f = Q_FEATURES[i];
      if (!Number.isFinite(r[f])) {
        return { ok: false, reason: 'missing_' + f };
      }
    }
    return { ok: true, reason: null };
  }

  /**
   * Classify every trial in `rows` for the given fit kind.
   * Returns {
   *   total, kept, dropped,
   *   droppedByReason: { reason: count, ... },
   *   keptByStim:      { stimulusKind: count, ... },
   *   droppedByStim:   { stimulusKind: count, ... },
   *   schemaVersionsR: { 'feature_v4': count, ... }    // for R-fit
   *   schemaVersionsQ: { 'quality_v5': count, ... }    // for Q-fit
   * }
   */
  function classifyTrialsForFit(rows, kind) {
    var out = {
      total: rows.length, kept: 0, dropped: 0,
      droppedByReason: {}, keptByStim: {}, droppedByStim: {},
      schemaVersions: {}
    };
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      var c = _classifyTrial(r, kind);
      var sk = (r && r.stimulusKind) || 'unknown';
      if (c.ok) {
        out.kept++;
        out.keptByStim[sk] = (out.keptByStim[sk] || 0) + 1;
      } else {
        out.dropped++;
        out.droppedByStim[sk] = (out.droppedByStim[sk] || 0) + 1;
        out.droppedByReason[c.reason] = (out.droppedByReason[c.reason] || 0) + 1;
      }
      var ver = (kind === 'Q')
        ? (r && r.qualitySchemaVersion) || 'no_version'
        : (r && r.featureSchemaVersion) || 'no_version';
      out.schemaVersions[ver] = (out.schemaVersions[ver] || 0) + 1;
    }
    return out;
  }

  /** Build the HTML for one side (R or Q) of the breakdown widget. */
  function _trialBreakdownHtmlSide(report, label, currentSchemaVersion) {
    if (!report) return '';
    var pct = report.total > 0 ? (100 * report.kept / report.total).toFixed(1) : '—';
    var color = report.kept >= 50 ? '#15803d' : (report.kept >= 30 ? '#b45309' : '#b91c1c');
    var html = '<div style="flex:1;min-width:240px;">'
      + '<div style="font-weight:600;color:#0f3460;margin-bottom:4px;">' + label + '</div>'
      + '<div style="font-size:1.05em;color:' + color + ';font-weight:700;">'
      + report.kept + ' / ' + report.total
      + ' <span style="color:#64748b;font-weight:400;font-size:0.85em;">(' + pct + '% retenus)</span>'
      + '</div>';

    // Drop reasons table
    var reasons = Object.keys(report.droppedByReason);
    if (reasons.length) {
      reasons.sort(function (a, b) { return report.droppedByReason[b] - report.droppedByReason[a]; });
      html += '<table style="margin-top:6px;font-size:0.78em;border-collapse:collapse;">';
      reasons.forEach(function (rr) {
        html += '<tr>'
          + '<td style="padding:1px 10px 1px 0;color:#64748b;">' + rr + '</td>'
          + '<td style="padding:1px 0;text-align:right;font-family:monospace;color:#b45309;font-weight:600;">'
          + report.droppedByReason[rr] + '</td></tr>';
      });
      html += '</table>';
    } else {
      html += '<div style="margin-top:6px;font-size:0.78em;color:#64748b;font-style:italic;">'
            + 'Aucun rejet.</div>';
    }

    // Per-stim retained counts
    var stims = Object.keys(report.keptByStim);
    if (stims.length) {
      stims.sort();
      html += '<div style="margin-top:8px;font-size:0.76em;color:#475569;">'
            + '<b>Retenus par stim :</b> '
            + stims.map(function (s) {
                return s + ' ' + report.keptByStim[s];
              }).join(' · ')
            + '</div>';
    }

    // Schema-version breakdown
    var vers = Object.keys(report.schemaVersions);
    if (vers.length) {
      html += '<div style="margin-top:4px;font-size:0.74em;color:#94a3b8;">'
            + '<b>Versions :</b> '
            + vers.map(function (v) {
                var marker = (v === currentSchemaVersion) ? ' ✓' : '';
                return v + ' ' + report.schemaVersions[v] + marker;
              }).join(' · ')
            + '</div>';
    }

    html += '</div>';
    return html;
  }

  /**
   * Render (or refresh) the trial-breakdown panel above the fit results.
   * Idempotent — replaces an existing #calTrialBreakdown if present.
   * Anchored to #plotCalibration so it's visible whenever the user opens
   * the Calibration tab.
   */
  function _renderTrialBreakdown() {
    var anchor = document.getElementById('plotCalibration');
    if (!anchor) return;
    var existing = document.getElementById('calTrialBreakdown');
    if (existing) existing.remove();

    var rows = (typeof loadAllResponses === 'function') ? loadAllResponses() : [];
    var div = document.createElement('div');
    div.id = 'calTrialBreakdown';
    div.style.cssText = 'margin-top:14px;padding:12px 14px;background:#fffbeb;'
      + 'border:1px solid #fcd34d;border-radius:6px;font-size:0.85em;';

    if (!rows.length) {
      div.innerHTML = '<b style="color:#92400e;">Trial breakdown</b><br>'
        + '<span style="color:#64748b;">Aucune réponse stockée pour le moment.</span>';
      anchor.appendChild(div);
      return;
    }

    var rReport = classifyTrialsForFit(rows, 'R');
    var qReport = classifyTrialsForFit(rows, 'Q');

    var html = '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">'
      + '<strong style="color:#0f3460;">Trial breakdown</strong>'
      + '<span style="color:#64748b;font-size:0.82em;">'
      + rows.length + ' réponses · schéma cible '
      + FEATURE_SCHEMA_VERSION + ' / ' + QUALITY_SCHEMA_VERSION
      + '</span></div>';
    html += '<div style="display:flex;gap:24px;flex-wrap:wrap;">'
          +   _trialBreakdownHtmlSide(rReport, 'R-fit (logistic, recognition)', FEATURE_SCHEMA_VERSION)
          +   _trialBreakdownHtmlSide(qReport, 'Q-fit (ridge, quality factor)', QUALITY_SCHEMA_VERSION)
          + '</div>';
    html += '<div style="margin-top:8px;font-size:0.74em;color:#64748b;">'
          + 'Les essais Tumbling E pré-' + FEATURE_SCHEMA_VERSION
          + ' sont écartés (inversion verticale corrigée Round 2.3). '
          + 'Les essais sans pTrue/margin sont écartés du R-fit. '
          + 'Les essais sans qualityRating ou sans features Q (edgeRetention, sharpnessCap…) '
          + 'sont écartés du Q-fit. Le filtrage est trial-par-trial — '
          + 'pas tout-ou-rien sur le JSON.</div>';

    div.innerHTML = html;
    anchor.appendChild(div);
  }

  /** Fit on current responses, render results in the calibration tab.
   *  Audit P1-§7 — fits per-stimulus models + a global fallback. */
  // Audit A7.3 — pre-flight check before starting an official training
  // session. Returns { ready: boolean, blockers: [...], warnings: [...] }
  // so the UI can disable the Start Session button when blockers are
  // present, and surface warnings when something is sub-optimal but
  // not strictly disqualifying.
  //
  // Hard blockers (ready=false) :
  //   - no cornea loaded in APP state
  //   - no IOL catalogue loaded
  //   - benchmark canonical reference not registered
  //   - examiner identity missing on the global APP / UI
  //
  // Soft warnings (ready may still be true) :
  //   - build profile === 'internal' (R&D features active)
  //   - DK_MODE legacy still 'forced-choice' (user chose old fit path)
  //   - no R_AFC model saved yet (first session is fine, but flag it)
  //   - calibration session would include kinds excluded from training
  //     (informational : the kinds are still recorded for diagnostics)
  function checkReadyForTraining() {
    var blockers = [];
    var warnings = [];
    // Cornea
    var hasCornea = false;
    try {
      hasCornea = !!(typeof APP !== 'undefined'
                  && APP.pentacamStore
                  && (APP.pentacamStore.currentCorneaId
                      || APP.pentacamStore.elevation));
    } catch (e) {}
    if (!hasCornea) blockers.push('no_cornea_loaded');
    // IOL catalogue
    // Audit 2026-05-02 (post-audit external pass 5) — check the same
    // library the smart-sampler will draw from, not a stale APP.implantRepository
    // path that may not match the runtime catalog. Cascade :
    //   1. buildLibrary({}).iols (canonical sampler input)
    //   2. APP.appState.pentacam.implants
    //   3. APP.data.implantRepository
    //   4. APP.implantRepository (legacy fallback)
    var iolCount = 0;
    try {
      if (typeof window !== 'undefined' && window.calibrationStimulusGenerator
          && typeof window.calibrationStimulusGenerator.buildLibrary === 'function') {
        var lib = window.calibrationStimulusGenerator.buildLibrary({});
        if (lib && Array.isArray(lib.iols)) {
          for (var li = 0; li < lib.iols.length; li++) {
            var entry = lib.iols[li];
            if (entry && entry.id !== '_noiol' && entry._ref) iolCount++;
          }
        }
      }
    } catch (e) {}
    if (iolCount === 0) {
      try {
        var implants = (typeof APP !== 'undefined' && APP.appState
                       && APP.appState.pentacam && APP.appState.pentacam.implants)
                    || (typeof APP !== 'undefined' && APP.appState && APP.appState.implants)
                    || (typeof APP !== 'undefined' && APP.data && APP.data.implantRepository)
                    || (typeof APP !== 'undefined' && APP.implantRepository)
                    || null;
        if (implants && typeof implants === 'object') {
          if (Array.isArray(implants)) {
            iolCount = implants.length;
          } else {
            iolCount = Object.keys(implants).length;
          }
        }
      } catch (e2) {}
    }
    if (iolCount === 0) blockers.push('no_iol_catalogue');
    // Benchmark canonical
    var hasBench = !!(typeof window !== 'undefined'
                   && window.calibrationTrialSampler
                   && window.calibrationTrialSampler.BENCHMARK_CANONICAL_REF_V1);
    if (!hasBench) blockers.push('no_canonical_benchmark');
    // Examiner identity
    var examinerId = null;
    try {
      examinerId = (typeof APP !== 'undefined' && APP.uiState && APP.uiState.examinerId)
                || (typeof document !== 'undefined'
                    && document.getElementById('calExaminerId')
                    && document.getElementById('calExaminerId').value)
                || null;
    } catch (e) {}
    if (!examinerId) blockers.push('no_examiner_id');
    // Build profile
    var profile = (typeof window !== 'undefined' && window.APP_BUILD_PROFILE)
                 ? window.APP_BUILD_PROFILE : 'unknown';
    if (profile === 'internal') {
      warnings.push('profile_is_internal_rnd_features_active');
    }
    // DK_MODE legacy on forced-choice
    if (typeof getDontKnowMode === 'function' && getDontKnowMode() !== 'clinical') {
      warnings.push('dk_mode_legacy_forced_choice_active');
    }
    // R_AFC model presence
    var hasAfc = !!(typeof loadModelAfc === 'function' && loadModelAfc());
    if (!hasAfc) warnings.push('no_R_AFC_model_yet_first_session');
    // Excluded-from-training kinds in current calStimFilter
    try {
      if (typeof document !== 'undefined') {
        var sel = document.getElementById('calStimFilter');
        if (sel && _isStimKindExcludedFromTraining(sel.value)) {
          warnings.push('selected_stimulus_kind_is_excluded_from_training:' + sel.value);
        }
      }
    } catch (e) {}
    return {
      ready:    blockers.length === 0,
      blockers: blockers,
      warnings: warnings,
      profile:  profile,
      examinerId: examinerId
    };
  }

  // Audit A4.4 — fit the R_AFC model and persist it under MODEL_KEY_AFC.
  // Mirrors the structure of fitAllStimuli but uses
  // fitLogisticRegressionWithTarget(targetRAfc) for every fit.
  // Returns the same shape as fitAllStimuli for UI compatibility.
  function fitAllStimuliWithTarget(rows, features, targetFn, targetName, opts) {
    opts = opts || {};
    features = features || ['pTrue', 'margin', 'contrastReserve', 'phaseBad',
                            'ghostSharp', 'ghostBroad', 'topologyError'];
    var perStimMin = Number.isFinite(opts.perStimMinRows) ? opts.perStimMinRows : 50;
    var globalMin  = Number.isFinite(opts.minRows) ? opts.minRows : 30;
    var bundle = {
      version:      'aiolsci_logistic_v3_per_stim_explicit_target',
      targetName:   targetName,
      chanceAware:  true,
      globalModel:  null,
      stimModels:   {},
      stimErrors:   {},
      features:     features.slice(),
      fittedAt:     new Date().toISOString()
    };
    // Audit 2026-05-02 (post-audit external pass 5) — propagate the FULL
    // opts (including eligibilityFn) so publication fits don't silently
    // fall back to the official-fit gate.
    var globalModel = fitLogisticRegressionWithTarget(rows, features, targetFn, targetName,
      Object.assign({}, opts, { minRows: globalMin }));
    if (globalModel && !globalModel.error) {
      bundle.globalModel = globalModel;
    } else if (globalModel && globalModel.error) {
      bundle.stimErrors._global = globalModel.error;
    }
    // Audit 2026-05-02 (post-audit external pass 5) — restrict per-stim
    // models to opts.allowedStimulusKinds when set (publication mode).
    var stimKinds;
    if (opts.allowedStimulusKinds && Array.isArray(opts.allowedStimulusKinds)
        && opts.allowedStimulusKinds.length) {
      stimKinds = opts.allowedStimulusKinds.slice();
    } else {
      stimKinds = ['letters', 'etdrs', 'sloan', 'tumblingE',
                   'landoltC', 'landoltC_4afc_custom', 'landoltC_8afc_iso'];
    }
    stimKinds.forEach(function (sk) {
      var perStimOpts = Object.assign({}, opts, { stimulusKind: sk, minRows: perStimMin });
      var m = fitLogisticRegressionWithTarget(rows, features, targetFn, targetName, perStimOpts);
      if (m && !m.error) bundle.stimModels[sk] = m;
      else if (m && m.error) bundle.stimErrors[sk] = m.error;
    });
    bundle.eligibilityMode = (typeof opts.eligibilityFn === 'function'
                              && opts.eligibilityFn === isRowEligibleForPublicationFit)
                              ? 'publication' : 'official';
    bundle.nRowsInput              = rows.length;
    bundle.nRowsOfficialEligible   = rows.filter(isRowEligibleForOfficialFit).length;
    bundle.nRowsPublicationEligible= rows.filter(isRowEligibleForPublicationFit).length;
    return bundle;
  }

  function fitAndDisplayRAfc() {
    var rows = loadAllResponses();
    var features = ['pTrue', 'margin', 'contrastReserve', 'phaseBad',
                    'ghostSharp', 'ghostBroad', 'topologyError'];
    console.info('[calibration] Fit R_AFC model called — rows in storage :', rows.length);
    // Audit 2026-05-02 (post-audit external pass 6 — P0-3) — use the unified
    // _currentFitOpts() so publication-mode propagation is identical across
    // all fit UI buttons (RAfc, RClin, Q, U, E).
    var fitOpts = _currentFitOpts();
    var bundle = fitAllStimuliWithTarget(rows, features, targetRAfc, 'R_AFC', fitOpts);
    var hasAny = !!bundle.globalModel || Object.keys(bundle.stimModels).length > 0;
    if (hasAny) {
      saveModelAfc(bundle);
      // Also keep legacy slot in sync so consumers that don't know about
      // the AFC slot still see a recent model.
      saveModel(bundle);
    }
    return bundle;
  }

  function fitAndDisplayRClin() {
    var rows = loadAllResponses();
    var features = ['pTrue', 'margin', 'contrastReserve', 'phaseBad',
                    'ghostSharp', 'ghostBroad', 'topologyError'];
    console.info('[calibration] Fit R_clin model called — rows in storage :', rows.length);
    // Audit 2026-05-02 (post-audit external pass 6 — P0-3) — honour publication mode.
    var bundle = fitAllStimuliWithTarget(rows, features, targetRClin, 'R_clin', _currentFitOpts());
    var hasAny = !!bundle.globalModel || Object.keys(bundle.stimModels).length > 0;
    if (hasAny) saveModelClin(bundle);
    return bundle;
  }

  function fitAndDisplay() {
    // Audit A4.4 — the historic UI button now routes to the R_AFC fit
    // by default. The legacy DK_MODE-driven path is still callable via
    // fitAndDisplayLegacy() below for back-compat.
    if (typeof console !== 'undefined' && console.info) {
      console.info('[calibration] fitAndDisplay() now defaults to R_AFC ; '
                 + 'use calibrationTool.fitAndDisplayLegacy() for the old '
                 + 'DK_MODE-driven path (deprecated).');
    }
    var bundle = fitAndDisplayRAfc();
    // Render results — reuse the existing display logic by delegating to
    // _renderFitResultsBundle when present ; otherwise just log.
    var anchor = (typeof document !== 'undefined')
      ? document.getElementById('plotCalibration') : null;
    var existing = anchor && document.getElementById('calModelResults');
    if (existing) existing.remove();
    var div = (typeof document !== 'undefined')
      ? document.createElement('div') : null;
    if (div) {
      div.id = 'calModelResults';
      div.style.cssText = 'margin-top:14px;padding:10px;background:#f0fdf4;border:1px solid #86efac;border-radius:6px;font-size:0.85em;color:#166534;';
      div.innerHTML = '<b>✓ R_AFC model fitted</b> (audit A4.4)<br>'
                    + 'global : ' + (bundle.globalModel ? 'OK ('+ bundle.globalModel.n +' rows)' : '—')
                    + '<br>per-stim : '
                    + Object.keys(bundle.stimModels).map(function (k) {
                        return k + '=' + bundle.stimModels[k].n;
                      }).join(' · ');
      if (anchor) anchor.appendChild(div);
    }
    return bundle;
  }

  // Audit A4.4 — kept under an explicit name for diagnostics only.
  function fitAndDisplayLegacy() {
    var rows = loadAllResponses();
    // Round 4.2.1 — pTrue added for richer regression
    var features = ['pTrue', 'margin', 'contrastReserve', 'phaseBad',
                    'ghostSharp', 'ghostBroad', 'topologyError'];

    console.warn('[calibration] fitAndDisplayLegacy() : DK_MODE-driven path. '
               + 'Audit P3.1/N.4/A4.4 — prefer fitAndDisplayRAfc() for '
               + 'official calibration.');
    console.info('[calibration] Fit model called — rows in storage :', rows.length);
    var perStimulus = {};
    rows.forEach(function (r) {
      var k = r.stimulusKind || 'letters';
      perStimulus[k] = (perStimulus[k] || 0) + 1;
    });
    console.info('[calibration] Stimulus breakdown :', perStimulus);

    // Round 4.4 — refresh the trial-breakdown widget BEFORE fitting so the
    // user sees what the fit will be running on (and what was dropped).
    try { _renderTrialBreakdown(); } catch (e) {
      // B4 (audit 2026-05-06) — log breakdown render failures.
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[calibration] _renderTrialBreakdown failed:', e && e.message);
      }
    }

    var bundle = fitAllStimuli(rows, features);

    var anchor = document.getElementById('plotCalibration');
    var existing = document.getElementById('calModelResults');
    if (existing) existing.remove();
    var div = document.createElement('div');
    div.id = 'calModelResults';

    var hasAny = !!bundle.globalModel || Object.keys(bundle.stimModels).length > 0;
    if (!hasAny) {
      div.style.cssText = 'margin-top:14px;padding:14px;background:#fef9c3;border:1px solid #fcd34d;border-radius:6px;font-size:0.88em;color:#92400e;';
      var stimList = Object.keys(perStimulus).map(function(k){ return k + ' : ' + perStimulus[k]; }).join(' · ');
      var errs = Object.keys(bundle.stimErrors).map(function(k){ return k + ' : ' + bundle.stimErrors[k]; }).join('<br>');
      div.innerHTML =
        '<b>⚠ No model could be fitted</b><br><br>' +
        '<b>Diagnostic</b> :<br>' +
        '• Total responses : ' + rows.length + '<br>' +
        '• Stimulus breakdown : ' + stimList + '<br><br>' +
        '<b>Errors</b><br>' + errs + '<br><br>' +
        'Global model needs ≥30 rows with all features ; per-stim models need ≥50.';
    } else {
      saveModel(bundle);
      console.info('[calibration] Fit ok — bundle :', bundle);
      _renderModelResults(bundle);
      _renderAllToggleBanners();
      if (anchor) {
        var newPanel = document.getElementById('calModelResults');
        if (newPanel) newPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
      return;
    }
    if (anchor) {
      anchor.appendChild(div);
      div.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  function _renderModelResults(model) {
    var anchor = document.getElementById('plotCalibration');
    if (!anchor) return;
    var existing = document.getElementById('calModelResults');
    if (existing) existing.remove();

    var div = document.createElement('div');
    div.id = 'calModelResults';
    div.style.cssText = 'margin-top:14px;padding:12px 14px;background:#f0f9ff;border:1px solid #7dd3fc;border-radius:6px;font-size:0.85em;';

    // Helper to render a single flat model's result table (with CV row)
    function _flatModelHtml(m, label) {
      if (!m || !m.coefs) {
        return '<div style="color:#94a3b8;font-style:italic;">' + label + ' : no model</div>';
      }
      var coefRows = m.features.map(function (f) {
        var v = m.coefs[f];
        var sign = v > 0 ? '+' : '';
        var color = v > 0 ? '#15803d' : (v < 0 ? '#b91c1c' : '#64748b');
        return '<tr>' +
          '<td style="padding:2px 10px 2px 0;color:#475569;">' + f + '</td>' +
          '<td style="padding:2px 0;text-align:right;font-family:monospace;color:' + color + ';font-weight:600;">' + sign + v.toFixed(3) + '</td>' +
          '</tr>';
      }).join('');
      // Round 3.1 + 4.1.3 — CV metrics with forced-choice subset shown separately
      var cvLine = '';
      if (Number.isFinite(m.cvLogLoss)) {
        cvLine = '<div style="margin:2px 0 4px 16px;font-size:0.78em;color:#475569;">'
          + '<b style="color:#0f3460;">CV all (Don\'t know = wrong) :</b>'
          + ' log-loss ' + m.cvLogLoss.toFixed(3)
          + ' · Brier ' + (Number.isFinite(m.cvBrier) ? m.cvBrier.toFixed(3) : '—')
          + ' · acc ' + (Number.isFinite(m.cvAccuracy) ? (100*m.cvAccuracy).toFixed(1)+'%' : '—')
          + ' · cal slope ' + (Number.isFinite(m.cvCalibrationSlope) ? m.cvCalibrationSlope.toFixed(2) : '—')
          + ' · n=' + (m.cvN || '?')
          + (m.cvDontKnowCount ? ' (' + m.cvDontKnowCount + ' DK)' : '')
          + ' · ' + (m.cvFoldsOk || 0) + '/5 folds'
          + (m.cvNGroups ? ' · ' + m.cvNGroups + ' groups' : '')
          + '</div>';
        // Forced-choice-only (audit P0-4 cohérence) — usually slightly better metrics
        if (m.cvForcedChoice && Number.isFinite(m.cvForcedChoice.cvLogLoss)) {
          cvLine += '<div style="margin:2px 0 6px 16px;font-size:0.76em;color:#64748b;">'
            + '<b>CV forced-choice only (Don\'t know excluded) :</b>'
            + ' log-loss ' + m.cvForcedChoice.cvLogLoss.toFixed(3)
            + ' · Brier ' + m.cvForcedChoice.cvBrier.toFixed(3)
            + ' · acc ' + (100*m.cvForcedChoice.cvAccuracy).toFixed(1) + '%'
            + ' · n=' + m.cvForcedChoice.n
            + '</div>';
        }
      }
      return '<div style="margin-bottom:6px;">' +
        '<b style="color:#0f3460;">' + label + '</b> · ' +
        '<span style="color:#64748b;">' + m.n + ' rows · train acc ' + (100 * m.accuracy).toFixed(1) + '% · train log-loss ' + m.logLoss.toFixed(3) + '</span>' +
        '</div>' +
        cvLine +
        '<table style="border-collapse:collapse;font-size:0.82em;margin:0 0 10px 16px;">' +
          '<tr><td style="padding:2px 10px 2px 0;color:#475569;">intercept</td>' +
            '<td style="padding:2px 0;text-align:right;font-family:monospace;font-weight:600;color:#0f3460;">' +
            (m.intercept >= 0 ? '+' : '') + m.intercept.toFixed(3) + '</td></tr>' +
          coefRows +
        '</table>';
    }

    // Bundle (audit P1-§7) : show per-stim breakdown + global fallback
    if (model.stimModels) {
      var html = '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">' +
        '<strong style="color:#0f3460;">📊 Per-stimulus calibration models</strong>' +
        '<span style="color:#64748b;font-size:0.85em;">v3 — chance-aware, per-stim</span>' +
        '</div>';
      // Global first (fallback for unknown stims)
      html += _flatModelHtml(model.globalModel, 'Global (fallback)');
      // Then per-stim
      var stimOrder = ['letters', 'etdrs', 'sloan', 'tumblingE', 'landoltC'];
      stimOrder.forEach(function (sk) {
        if (model.stimModels[sk]) {
          html += _flatModelHtml(model.stimModels[sk], 'Stim ' + sk);
        } else if (model.stimErrors[sk]) {
          html += '<div style="color:#94a3b8;font-style:italic;margin-bottom:6px;">' +
            'Stim <b>' + sk + '</b> : ' + model.stimErrors[sk] + '</div>';
        }
      });
      html += '<div style="margin-top:8px;font-size:0.78em;color:#64748b;">' +
        'predictCalibratedScore picks the stim-specific model when available, ' +
        'else falls back to the global model. Coefficients are in standardised space.' +
        '</div>';
      div.innerHTML = html;
      anchor.appendChild(div);
      return;
    }

    // Legacy flat model (v1, v2)
    div.innerHTML = '<div style="margin-bottom:8px;"><strong style="color:#0f3460;">📊 Logistic regression results</strong></div>' +
                    _flatModelHtml(model, 'Model');
    anchor.appendChild(div);
  }

  // ─────────────────────────────────────────────────────────────────────
  //   Q-score fit & display (audit P1-§7)
  // ─────────────────────────────────────────────────────────────────────
  function fitAndDisplayQuality() {
    var rows = loadAllResponses();
    var qRated = rows.filter(function (r) {
      return Number.isFinite(r.qualityRating) && r.qualityRating >= 1 && r.qualityRating <= 5;
    });
    console.info('[calibration] Fit Q-model called — rows in storage :',
                 rows.length, 'rated :', qRated.length);

    // Round 4.4 — refresh the trial-breakdown widget BEFORE fitting.
    try { _renderTrialBreakdown(); } catch (e) {
      // B4 (audit 2026-05-06) — log breakdown render failures.
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[calibration] _renderTrialBreakdown failed:', e && e.message);
      }
    }

    // Audit 2026-05-02 (post-audit external pass 6 — P0-3) — propagate
    // publication mode to the Q-model fit.
    var bundle = fitAllStimuliQuality(rows, undefined, _currentFitOpts());

    var anchor = document.getElementById('plotCalibration');
    var existing = document.getElementById('calQModelResults');
    if (existing) existing.remove();
    var div = document.createElement('div');
    div.id = 'calQModelResults';

    var hasAny = !!bundle.globalModel || Object.keys(bundle.stimModels).length > 0;
    if (!hasAny) {
      div.style.cssText = 'margin-top:14px;padding:14px;background:#fef9c3;border:1px solid #fcd34d;border-radius:6px;font-size:0.88em;color:#92400e;';
      var errs = Object.keys(bundle.stimErrors).map(function(k){ return k + ' : ' + bundle.stimErrors[k]; }).join('<br>');
      div.innerHTML =
        '<b>⚠ No Q-model could be fitted</b><br><br>' +
        '<b>Diagnostic</b> :<br>' +
        '• Total responses : ' + rows.length + '<br>' +
        '• With a 1-5 quality rating : <b>' + qRated.length + '</b><br><br>' +
        '<b>Errors</b><br>' + errs + '<br><br>' +
        'Global Q-model needs ≥20 rated rows ; per-stim Q-models need ≥30. Rate more trials in calibration.';
    } else {
      saveQualityModel(bundle);
      console.info('[calibration] Q-model fit ok — bundle :', bundle);
      _renderQModelResults(bundle);
      _renderAllToggleBanners();
      try {
        var fn = window._reapplyReadabilityWeightsEverywhere;
        if (typeof fn === 'function') fn();
      } catch (e) { /* non-fatal */ }
      if (anchor) {
        var newPanel = document.getElementById('calQModelResults');
        if (newPanel) newPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
      return;
    }
    if (anchor) {
      anchor.appendChild(div);
      div.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  function _renderQModelResults(model) {
    var anchor = document.getElementById('plotCalibration');
    if (!anchor) return;
    var existing = document.getElementById('calQModelResults');
    if (existing) existing.remove();

    var div = document.createElement('div');
    div.id = 'calQModelResults';
    div.style.cssText = 'margin-top:14px;padding:12px 14px;background:#f0fdf4;border:1px solid #86efac;border-radius:6px;font-size:0.85em;';

    function _flatQHtml(m, label) {
      if (!m || !m.coefs) {
        return '<div style="color:#94a3b8;font-style:italic;">' + label + ' : no model</div>';
      }
      var coefRows = m.features.map(function (f) {
        var v = m.coefs[f];
        var sign = v >= 0 ? '+' : '';
        var color = v > 0 ? '#15803d' : v < 0 ? '#b91c1c' : '#475569';
        return '<tr>' +
          '<td style="padding:2px 10px 2px 0;color:#475569;">' + f + '</td>' +
          '<td style="padding:2px 0;text-align:right;font-family:monospace;font-weight:600;color:' + color + ';">' + sign + v.toFixed(3) + '</td>' +
          '</tr>';
      }).join('');
      // Round 3.1 — CV metrics for Q-model
      var cvLine = '';
      if (Number.isFinite(m.cvRmse)) {
        cvLine = '<div style="margin:2px 0 4px 16px;font-size:0.78em;color:#475569;">'
          + '<b style="color:#15803d;">CV (5-fold grouped) :</b>'
          + ' RMSE ' + m.cvRmse.toFixed(3)
          + ' · R² ' + (Number.isFinite(m.cvR2) ? m.cvR2.toFixed(3) : '—')
          + ' · n=' + (m.cvN || '?')
          + ' · ' + (m.cvFoldsOk || 0) + '/5 folds'
          + '</div>';
      }
      return '<div style="margin-bottom:6px;">' +
        '<b style="color:#15803d;">' + label + '</b> · ' +
        '<span style="color:#64748b;">' + m.n + ' rated · train RMSE ' + m.rmse.toFixed(3) + ' · train R² ' + (Number.isFinite(m.r2) ? m.r2.toFixed(3) : '—') + '</span>' +
        '</div>' +
        cvLine +
        '<table style="border-collapse:collapse;font-size:0.78em;margin:0 0 10px 16px;">' +
          '<tr><td style="padding:2px 10px 2px 0;color:#475569;">intercept</td>' +
            '<td style="padding:2px 0;text-align:right;font-family:monospace;font-weight:600;color:#0f3460;">' +
            (m.intercept >= 0 ? '+' : '') + m.intercept.toFixed(3) + '</td></tr>' +
          coefRows +
        '</table>';
    }

    if (model.stimModels) {
      var html = '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">' +
        '<strong style="color:#15803d;">📊 Per-stimulus Q-score models</strong>' +
        '<span style="color:#64748b;font-size:0.85em;">v2 — ridge per-stim, target = (rating−1)/4</span>' +
        '</div>';
      html += _flatQHtml(model.globalModel, 'Global (fallback)');
      var stimOrder = ['letters', 'etdrs', 'sloan', 'tumblingE', 'landoltC'];
      stimOrder.forEach(function (sk) {
        if (model.stimModels[sk]) {
          html += _flatQHtml(model.stimModels[sk], 'Stim ' + sk);
        } else if (model.stimErrors[sk]) {
          html += '<div style="color:#94a3b8;font-style:italic;margin-bottom:6px;">' +
            'Stim <b>' + sk + '</b> : ' + model.stimErrors[sk] + '</div>';
        }
      });
      html += '<div style="margin-top:8px;font-size:0.78em;color:#64748b;">' +
        '<b>Green</b> = feature increases predicted quality, <b>red</b> = decreases. ' +
        'predictQualityScore picks the stim-specific Q-model when available, else falls back to the global Q-model.' +
        '</div>';
      div.innerHTML = html;
      anchor.appendChild(div);
      return;
    }

    // Legacy flat Q-model
    div.innerHTML = '<div style="margin-bottom:8px;"><strong style="color:#15803d;">📊 Q-score ridge regression results</strong></div>' +
                    _flatQHtml(model, 'Q-model');
    anchor.appendChild(div);
  }

  // ─────────────────────────────────────────────────────────────────
  //  Round 8.5 — U-model fit & display
  // ─────────────────────────────────────────────────────────────────
  function fitAndDisplayUncertainty() {
    var rows = loadAllResponses();
    try { _renderTrialBreakdown(); } catch (e) {
      // B4 (audit 2026-05-06) — log breakdown render failures.
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[calibration] _renderTrialBreakdown failed:', e && e.message);
      }
    }
    // Audit 2026-05-02 (post-audit external pass 6 — P0-3).
    var u = fitAbstentionRegression(rows, U_FEATURES, _currentFitOpts({ minRows: 25 }));
    _renderUModelResults(u, rows);
    try {
      if (u && !u.error) {
        localStorage.setItem('aiolsci_uModel_v1', JSON.stringify(u));
      }
    } catch (e) { /* localStorage may be full / disabled */ }
  }

  function _renderUModelResults(u, rows) {
    var anchor = document.getElementById('plotCalibration');
    if (!anchor) return;
    var existing = document.getElementById('calUModelResults');
    if (existing) existing.remove();
    var div = document.createElement('div');
    div.id = 'calUModelResults';
    div.style.cssText = 'margin-top:14px;padding:12px 14px;background:#eef2ff;border:1px solid #c7d2fe;border-radius:6px;font-size:0.85em;';
    if (!u || u.error) {
      div.innerHTML = '<b>⚠ U-model fit failed</b><br>'
        + '<span style="color:#64748b;">' + (u && u.error ? u.error : 'no result')
        + '</span><br><span style="color:#94a3b8;font-size:0.85em;">'
        + 'Need ≥25 rows with all U-features finite ('
        + U_FEATURES.join(', ') + ') and at least one abstained=true and one =false.</span>';
    } else {
      var coefRows = u.features.map(function (f) {
        var v = u.coefs[f];
        var sign = v > 0 ? '+' : '';
        var color = v > 0 ? '#b91c1c' : (v < 0 ? '#15803d' : '#64748b');
        return '<tr><td style="padding:2px 10px 2px 0;color:#475569;">' + f + '</td>'
             + '<td style="padding:2px 0;text-align:right;font-family:monospace;color:'
             + color + ';font-weight:600;">' + sign + v.toFixed(3) + '</td></tr>';
      }).join('');
      div.innerHTML = '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">'
        + '<strong style="color:#3730a3;">📊 U-model — abstention probability</strong>'
        + '<span style="color:#64748b;font-size:0.85em;">' + u.version + '</span></div>'
        + '<div style="margin-bottom:6px;color:#64748b;">'
        + 'n=' + u.n + ' · positives=' + u.sumY + '/' + u.n
        + ' · train acc=' + (100 * u.accuracy).toFixed(1) + '%'
        + ' · train log-loss=' + u.logLoss.toFixed(3)
        + '</div>'
        + '<table style="border-collapse:collapse;font-size:0.82em;margin:0 0 8px 16px;">'
        + '<tr><td style="padding:2px 10px 2px 0;color:#475569;">intercept</td>'
        + '<td style="padding:2px 0;text-align:right;font-family:monospace;font-weight:600;color:#3730a3;">'
        + (u.intercept >= 0 ? '+' : '') + u.intercept.toFixed(3) + '</td></tr>'
        + coefRows
        + '</table>'
        + '<div style="font-size:0.78em;color:#64748b;">Sign convention : negative coefficient = lower abstention probability for higher feature value.</div>';
    }
    anchor.appendChild(div);
  }

  // ─────────────────────────────────────────────────────────────────
  //  Round 8.5 — E-model fit & display
  // ─────────────────────────────────────────────────────────────────
  function fitAndDisplayCauses() {
    var rows = loadAllResponses();
    try { _renderTrialBreakdown(); } catch (e) {
      // B4 (audit 2026-05-06) — log breakdown render failures.
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[calibration] _renderTrialBreakdown failed:', e && e.message);
      }
    }
    // Audit 2026-05-02 (post-audit external pass 6 — P0-3).
    var e = fitCauseClassifier(rows, E_FEATURES, _currentFitOpts({ perClassMin: 10 }));
    _renderEModelResults(e);
    try {
      if (e && Object.keys(e.models).length) {
        localStorage.setItem('aiolsci_eModel_v1', JSON.stringify(e));
      }
    } catch (ex) { /* */ }
  }

  function _renderEModelResults(e) {
    var anchor = document.getElementById('plotCalibration');
    if (!anchor) return;
    var existing = document.getElementById('calEModelResults');
    if (existing) existing.remove();
    var div = document.createElement('div');
    div.id = 'calEModelResults';
    div.style.cssText = 'margin-top:14px;padding:12px 14px;background:#fff7ed;border:1px solid #fdba74;border-radius:6px;font-size:0.85em;';
    if (!e || !e.classes) {
      div.innerHTML = '<b>⚠ E-model fit failed (no result)</b>';
      anchor.appendChild(div); return;
    }
    var html = '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">'
      + '<strong style="color:#9a3412;">📊 E-model — perceptive cause classifier</strong>'
      + '<span style="color:#64748b;font-size:0.85em;">' + e.version + ' · n=' + e.n + '</span></div>'
      + '<table style="width:100%;border-collapse:collapse;font-size:0.82em;">'
      + '<thead><tr style="background:#fef3c7;">'
      + '<th style="padding:4px 8px;text-align:left;border:1px solid #fbbf24;">Cause</th>'
      + '<th style="padding:4px 8px;text-align:right;border:1px solid #fbbf24;">Support</th>'
      + '<th style="padding:4px 8px;text-align:right;border:1px solid #fbbf24;">Train acc</th>'
      + '<th style="padding:4px 8px;text-align:right;border:1px solid #fbbf24;">Status</th>'
      + '</tr></thead><tbody>';
    e.classes.forEach(function (c) {
      var sup = e.support[c] || 0;
      var m = e.models[c];
      var err = e.errors[c];
      var acc = m && Number.isFinite(m.accuracy) ? (100 * m.accuracy).toFixed(1) + '%' : '—';
      var status = m && !err ? '<span style="color:#15803d;">✓ trained</span>'
                              : '<span style="color:#b45309;">' + (err || 'skipped') + '</span>';
      html += '<tr><td style="padding:4px 8px;border:1px solid #fde68a;color:#475569;font-family:monospace;">' + c + '</td>'
            + '<td style="padding:4px 8px;text-align:right;border:1px solid #fde68a;">' + sup + '</td>'
            + '<td style="padding:4px 8px;text-align:right;border:1px solid #fde68a;font-family:monospace;">' + acc + '</td>'
            + '<td style="padding:4px 8px;text-align:right;border:1px solid #fde68a;">' + status + '</td></tr>';
    });
    html += '</tbody></table>'
         + '<div style="margin-top:6px;font-size:0.78em;color:#64748b;">'
         + 'One-vs-rest logistic per cause. Need ≥10 positives per class to fit. '
         + 'Use predictCauseDistribution(e, features) for inference (returns normalised distribution).'
         + '</div>';
    div.innerHTML = html;
    anchor.appendChild(div);
  }

  // ─────────────────────────────────────────────────────────────────
  //  Round 8.6 — Inter-examiner reliability report renderer
  // ─────────────────────────────────────────────────────────────────
  function _displayInterRaterReport() {
    var anchor = document.getElementById('plotCalibration');
    if (!anchor) return;
    var existing = document.getElementById('calInterRaterResults');
    if (existing) existing.remove();

    var div = document.createElement('div');
    div.id = 'calInterRaterResults';
    div.style.cssText = 'margin-top:14px;padding:12px 14px;background:#ecfeff;border:1px solid #67e8f9;border-radius:6px;font-size:0.85em;';

    if (typeof calibrationInterRater === 'undefined') {
      div.innerHTML = '<b>⚠ Inter-rater module not loaded.</b>';
      anchor.appendChild(div); return;
    }
    var rows = loadAllResponses();
    var report = calibrationInterRater.buildInterRaterReport(rows);

    var examiners = Object.keys(report.perExaminer);
    var html = '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">'
      + '<strong style="color:#0e7490;">🎯 Inter-examiner reliability — ExaminerBenchmarkSet-v1</strong>'
      + '<span style="color:#64748b;font-size:0.82em;">examiners : ' + examiners.length
      + ' · benchmark trials : ' + report.benchmarkN + '</span></div>';

    if (examiners.length === 0) {
      html += '<div style="color:#64748b;font-style:italic;">No data yet.</div>';
      div.innerHTML = html; anchor.appendChild(div); return;
    }

    // Per-examiner table
    html += '<div style="font-weight:600;color:#0f3460;margin-bottom:4px;">Per-examiner stats</div>';
    html += '<table style="width:100%;border-collapse:collapse;font-size:0.82em;margin-bottom:14px;">';
    html += '<thead><tr style="background:#cffafe;">'
         + '<th style="padding:4px 8px;text-align:left;border:1px solid #67e8f9;">Examiner</th>'
         + '<th style="padding:4px 8px;text-align:right;border:1px solid #67e8f9;">n</th>'
         + '<th style="padding:4px 8px;text-align:right;border:1px solid #67e8f9;">benchmark</th>'
         + '<th style="padding:4px 8px;text-align:right;border:1px solid #67e8f9;">acc forced</th>'
         + '<th style="padding:4px 8px;text-align:right;border:1px solid #67e8f9;">DK rate</th>'
         + '<th style="padding:4px 8px;text-align:right;border:1px solid #67e8f9;">⌀ Q</th>'
         + '<th style="padding:4px 8px;text-align:right;border:1px solid #67e8f9;">⌀ conf</th>'
         + '<th style="padding:4px 8px;text-align:right;border:1px solid #67e8f9;">⌀ RT (ms)</th>'
         + '</tr></thead><tbody>';
    examiners.forEach(function (k) {
      var s = report.perExaminer[k];
      function fmtPct(v) { return Number.isFinite(v) ? (100*v).toFixed(1) + '%' : '—'; }
      function fmtNum(v, d) { return Number.isFinite(v) ? v.toFixed(d || 2) : '—'; }
      html += '<tr><td style="padding:4px 8px;border:1px solid #cffafe;font-family:monospace;color:#475569;">' + k + '</td>'
           + '<td style="padding:4px 8px;text-align:right;border:1px solid #cffafe;">' + s.n + '</td>'
           + '<td style="padding:4px 8px;text-align:right;border:1px solid #cffafe;">' + s.nBenchmark + '</td>'
           + '<td style="padding:4px 8px;text-align:right;border:1px solid #cffafe;">' + fmtPct(s.accuracyForced) + '</td>'
           + '<td style="padding:4px 8px;text-align:right;border:1px solid #cffafe;">' + fmtPct(s.dkRate) + '</td>'
           + '<td style="padding:4px 8px;text-align:right;border:1px solid #cffafe;">' + fmtNum(s.meanQ) + '</td>'
           + '<td style="padding:4px 8px;text-align:right;border:1px solid #cffafe;">' + fmtNum(s.meanConfidence) + '</td>'
           + '<td style="padding:4px 8px;text-align:right;border:1px solid #cffafe;">' + fmtNum(s.meanRTms, 0) + '</td></tr>';
    });
    html += '</tbody></table>';

    // Inter-rater agreement
    if (examiners.length < 2) {
      html += '<div style="color:#64748b;font-style:italic;">Need ≥2 examinerId / sessionIds with overlapping benchmark trials to compute agreement metrics.</div>';
      div.innerHTML = html; anchor.appendChild(div); return;
    }

    function fmtKappa(k) {
      if (!Number.isFinite(k)) return '—';
      var col = k >= 0.81 ? '#15803d' : k >= 0.61 ? '#65a30d' : k >= 0.41 ? '#b45309' : '#b91c1c';
      var lbl = k >= 0.81 ? 'almost perfect' : k >= 0.61 ? 'substantial' : k >= 0.41 ? 'moderate' : k >= 0.21 ? 'fair' : 'slight/none';
      return '<span style="color:' + col + ';font-weight:600;">' + k.toFixed(3) + '</span> '
           + '<span style="color:#64748b;font-size:0.82em;">(' + lbl + ')</span>';
    }

    // Fleiss κ
    html += '<div style="font-weight:600;color:#0f3460;margin-bottom:4px;">Fleiss κ — primaryCause agreement (multi-rater)</div>';
    if (report.fleiss.note) {
      html += '<div style="color:#64748b;font-style:italic;margin-bottom:10px;">' + report.fleiss.note + '</div>';
    } else {
      html += '<div style="margin-bottom:10px;">κ = ' + fmtKappa(report.fleiss.kappa)
           + ' · N=' + report.fleiss.N + ' subjects · K=' + report.fleiss.K + ' classes</div>';
    }

    // Pairwise Cohen κ
    if (report.cohenPairs.length) {
      html += '<div style="font-weight:600;color:#0f3460;margin-bottom:4px;">Pairwise Cohen κ — primaryCause</div>';
      html += '<table style="border-collapse:collapse;font-size:0.82em;margin-bottom:10px;">'
           + '<thead><tr style="background:#cffafe;">'
           + '<th style="padding:4px 8px;text-align:left;border:1px solid #67e8f9;">Examiner A</th>'
           + '<th style="padding:4px 8px;text-align:left;border:1px solid #67e8f9;">Examiner B</th>'
           + '<th style="padding:4px 8px;text-align:right;border:1px solid #67e8f9;">n</th>'
           + '<th style="padding:4px 8px;text-align:right;border:1px solid #67e8f9;">κ</th>'
           + '</tr></thead><tbody>';
      report.cohenPairs.forEach(function (p) {
        html += '<tr><td style="padding:4px 8px;border:1px solid #cffafe;font-family:monospace;">' + p.examinerA + '</td>'
             + '<td style="padding:4px 8px;border:1px solid #cffafe;font-family:monospace;">' + p.examinerB + '</td>'
             + '<td style="padding:4px 8px;text-align:right;border:1px solid #cffafe;">' + p.n + '</td>'
             + '<td style="padding:4px 8px;text-align:right;border:1px solid #cffafe;">' + fmtKappa(p.kappa) + '</td></tr>';
      });
      html += '</tbody></table>';
    }

    // ICCs
    function fmtIcc(r, label) {
      if (r.note) return '<div style="margin-bottom:6px;color:#64748b;"><b>' + label + '</b> : ' + r.note + '</div>';
      var v = r.icc;
      var col = v >= 0.75 ? '#15803d' : v >= 0.50 ? '#b45309' : '#b91c1c';
      return '<div style="margin-bottom:6px;"><b style="color:#0f3460;">' + label + '</b> : '
        + '<span style="color:' + col + ';font-weight:600;">ICC(1) = ' + v.toFixed(3) + '</span>'
        + ' · n=' + r.n + ' subjects · k=' + r.k + ' raters'
        + (Number.isFinite(r.kAvg) ? ' (avg ' + r.kAvg.toFixed(1) + '/subject)' : '')
        + '</div>';
    }
    html += '<div style="font-weight:600;color:#0f3460;margin-bottom:4px;">ICC(1) — one-way random effects</div>';
    html += fmtIcc(report.iccQ,    'qualityRating');
    html += fmtIcc(report.iccConf, 'confidenceRating');

    // Bland-Altman
    html += '<div style="font-weight:600;color:#0f3460;margin:8px 0 4px;">Bland-Altman — paired Q ratings</div>';
    if (report.blandAltmanQ.note) {
      html += '<div style="color:#64748b;font-style:italic;">' + report.blandAltmanQ.note + '</div>';
    } else {
      var ba = report.blandAltmanQ;
      html += '<div>n=' + ba.n + ' pairs · meanDiff=' + ba.meanDiff.toFixed(3)
           + ' · sdDiff=' + ba.sdDiff.toFixed(3)
           + ' · 95% LoA=[' + ba.LoA_lower.toFixed(2) + ', ' + ba.LoA_upper.toFixed(2) + ']</div>';
    }

    html += '<div style="margin-top:12px;font-size:0.78em;color:#64748b;">'
         + 'κ thresholds (Landis & Koch 1977): &lt;0 none · 0–0.20 slight · 0.21–0.40 fair · 0.41–0.60 moderate · 0.61–0.80 substantial · &gt;0.80 almost perfect.'
         + ' ICC thresholds : &lt;0.5 poor · 0.5–0.75 moderate · 0.75–0.9 good · &gt;0.9 excellent.'
         + '</div>';

    div.innerHTML = html;
    anchor.appendChild(div);
  }

  // ─────────────────────────────────────────────────────────────────
  //  Round 8.7.C — Trial review panel
  //
  //  Read-only panel that lists past trials (most recent first) with :
  //    - thumbnail (when storedImages.convolvedPng present)
  //    - source tag, benchmark label, examiner, ts
  //    - response, forcedChoice, correctForced, qualityRating, confidence
  //    - failure mode, primary cause from causesRanked
  //  Filters : examiner / source / benchmarkLabel / errors-only / DK-only.
  // ─────────────────────────────────────────────────────────────────
  function _displayTrialReview() {
    var anchor = document.getElementById('plotCalibration');
    if (!anchor) return;
    var existing = document.getElementById('calTrialReview');
    if (existing) existing.remove();

    var rows = loadAllResponses().slice().reverse();   // newest first

    var div = document.createElement('div');
    div.id = 'calTrialReview';
    div.style.cssText = 'margin-top:14px;padding:12px 14px;background:#f1f5f9;border:1px solid #94a3b8;border-radius:6px;font-size:0.85em;';

    if (!rows.length) {
      div.innerHTML = '<b style="color:#475569;">🔍 Trial review</b> — no trials yet.';
      anchor.appendChild(div); return;
    }

    // Build filter dropdowns from row metadata
    var examiners = {}, sources = {}, benchLabels = {};
    rows.forEach(function (r) {
      examiners[r.examinerId || r.session || 'unknown'] = true;
      sources[r._source || (r.trialSource || 'manual')] = true;
      if (r._benchmarkLabel) benchLabels[r._benchmarkLabel] = true;
    });

    function _opt(v) { return '<option value="' + String(v).replace(/"/g, '&quot;') + '">' + v + '</option>'; }

    var html = '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">'
      + '<strong style="color:#475569;">🔍 Trial review</strong>'
      + '<span style="color:#64748b;font-size:0.82em;">' + rows.length + ' trials</span>'
      + '</div>';

    html += '<div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:10px;font-size:0.78em;">'
      + 'Examiner <select id="rvExaminer" style="padding:2px 6px;"><option value="">(all)</option>'
      + Object.keys(examiners).sort().map(_opt).join('') + '</select>'
      + ' Source <select id="rvSource" style="padding:2px 6px;"><option value="">(all)</option>'
      + Object.keys(sources).sort().map(_opt).join('') + '</select>'
      + ' Bench <select id="rvBench" style="padding:2px 6px;"><option value="">(all)</option>'
      + Object.keys(benchLabels).sort().map(_opt).join('') + '</select>'
      + ' <label><input type="checkbox" id="rvErrOnly"> errors only</label>'
      + ' <label><input type="checkbox" id="rvDkOnly"> DK only</label>'
      + ' <label><input type="checkbox" id="rvImgOnly"> with image</label>'
      + ' <button id="rvApply" style="padding:3px 10px;background:#0f3460;color:#fff;border:none;border-radius:4px;cursor:pointer;">Apply</button>'
      + '</div>';

    html += '<div id="rvList" style="max-height:520px;overflow-y:auto;border:1px solid #cbd5e1;border-radius:5px;background:#fff;"></div>';

    div.innerHTML = html;
    anchor.appendChild(div);

    function _renderList() {
      var list = document.getElementById('rvList');
      if (!list) return;
      var fEx = document.getElementById('rvExaminer').value;
      var fSr = document.getElementById('rvSource').value;
      var fBk = document.getElementById('rvBench').value;
      var fErr = document.getElementById('rvErrOnly').checked;
      var fDk  = document.getElementById('rvDkOnly').checked;
      var fImg = document.getElementById('rvImgOnly').checked;
      var filtered = rows.filter(function (r) {
        var ex = r.examinerId || r.session || 'unknown';
        var sr = r._source || r.trialSource || 'manual';
        if (fEx && fEx !== ex) return false;
        if (fSr && fSr !== sr) return false;
        if (fBk && fBk !== r._benchmarkLabel) return false;
        if (fErr) {
          var wrong = (r.correctForced === false)
                    || (r.correctForced == null && r.correctPrimary === false);
          if (!wrong) return false;
        }
        if (fDk) {
          var dk = r.abstained === true || r.dontKnow === true || r.response === '?';
          if (!dk) return false;
        }
        if (fImg) {
          if (!(r.storedImages && r.storedImages.convolvedPng)) return false;
        }
        return true;
      });
      if (!filtered.length) {
        list.innerHTML = '<div style="padding:12px;color:#64748b;font-style:italic;">No matching trials.</div>';
        return;
      }
      var html2 = '<table style="width:100%;border-collapse:collapse;font-size:0.78em;">'
        + '<thead><tr style="background:#e2e8f0;position:sticky;top:0;">'
        + '<th style="padding:4px 8px;border:1px solid #cbd5e1;">img</th>'
        + '<th style="padding:4px 8px;border:1px solid #cbd5e1;text-align:left;">ts</th>'
        + '<th style="padding:4px 8px;border:1px solid #cbd5e1;text-align:left;">examiner</th>'
        + '<th style="padding:4px 8px;border:1px solid #cbd5e1;text-align:left;">source</th>'
        + '<th style="padding:4px 8px;border:1px solid #cbd5e1;text-align:left;">stim</th>'
        + '<th style="padding:4px 8px;border:1px solid #cbd5e1;">target</th>'
        + '<th style="padding:4px 8px;border:1px solid #cbd5e1;">response</th>'
        + '<th style="padding:4px 8px;border:1px solid #cbd5e1;">forced</th>'
        + '<th style="padding:4px 8px;border:1px solid #cbd5e1;">conf</th>'
        + '<th style="padding:4px 8px;border:1px solid #cbd5e1;">Q</th>'
        + '<th style="padding:4px 8px;border:1px solid #cbd5e1;text-align:left;">primary cause</th>'
        + '</tr></thead><tbody>';
      // Cap to 200 rows for performance
      filtered.slice(0, 200).forEach(function (r) {
        var thumb = (r.storedImages && r.storedImages.convolvedPng)
          ? '<img src="' + r.storedImages.convolvedPng + '" style="width:48px;height:auto;background:#fff;border:1px solid #cbd5e1;">'
          : '<span style="color:#94a3b8;">—</span>';
        var ts = r.ts ? r.ts.replace('T', ' ').slice(0, 19) : '';
        var ex = r.examinerId || r.session || 'unknown';
        var sr = r._source || r.trialSource || 'manual';
        var stim = (r.stimulusKind || '?')
                 + (r._benchmarkLabel ? ' · <i>' + r._benchmarkLabel + '</i>' : '');
        var target = r.trueAnswer || r.vraie_lettre || '';
        var resp = r.primaryResponse != null ? r.primaryResponse : (r.response || '');
        var forced = r.forcedChoice != null ? r.forcedChoice : '—';
        var correctClass = '';
        if (r.correctForced === true || r.correctPrimary === true) correctClass = 'color:#15803d;';
        else if (r.correctForced === false || r.correctPrimary === false) correctClass = 'color:#b91c1c;';
        var conf = Number.isFinite(r.confidenceRating) ? r.confidenceRating : '—';
        var q = Number.isFinite(r.qualityRating) ? r.qualityRating : '—';
        var prim = '';
        if (Array.isArray(r.causesRanked) && r.causesRanked.length) {
          var top = r.causesRanked.find(function (c) { return c.rank === 1; }) || r.causesRanked[0];
          if (top) prim = top.cause + (top.severity ? ' (sev ' + top.severity + ')' : '');
        } else if (typeof r.primaryCause === 'string') {
          prim = r.primaryCause;
        }
        html2 += '<tr>'
          + '<td style="padding:3px;border:1px solid #e2e8f0;text-align:center;">' + thumb + '</td>'
          + '<td style="padding:3px 6px;border:1px solid #e2e8f0;font-family:monospace;font-size:0.85em;">' + ts + '</td>'
          + '<td style="padding:3px 6px;border:1px solid #e2e8f0;font-family:monospace;">' + ex + '</td>'
          + '<td style="padding:3px 6px;border:1px solid #e2e8f0;color:#64748b;">' + sr + '</td>'
          + '<td style="padding:3px 6px;border:1px solid #e2e8f0;">' + stim + '</td>'
          + '<td style="padding:3px 6px;border:1px solid #e2e8f0;text-align:center;font-weight:600;">' + target + '</td>'
          + '<td style="padding:3px 6px;border:1px solid #e2e8f0;text-align:center;' + correctClass + '">' + resp + '</td>'
          + '<td style="padding:3px 6px;border:1px solid #e2e8f0;text-align:center;">' + forced + '</td>'
          + '<td style="padding:3px 6px;border:1px solid #e2e8f0;text-align:center;">' + conf + '</td>'
          + '<td style="padding:3px 6px;border:1px solid #e2e8f0;text-align:center;">' + q + '</td>'
          + '<td style="padding:3px 6px;border:1px solid #e2e8f0;color:#475569;font-size:0.82em;">' + prim + '</td>'
          + '</tr>';
      });
      html2 += '</tbody></table>';
      if (filtered.length > 200) {
        html2 += '<div style="padding:6px;color:#64748b;font-style:italic;text-align:center;">'
              + '(showing 200 of ' + filtered.length + ' filtered trials)</div>';
      }
      list.innerHTML = html2;
    }

    document.getElementById('rvApply').addEventListener('click', _renderList);
    _renderList();
  }

  // ─────────────────────────────────────────────────────────────────────
  //  Audit P3.7 — VA sweep with monotonic R(logMAR) curve.
  //
  //  Replaces the legacy `predictedLogMARFromReading` (first-crossing on
  //  noisy curve) with :
  //    1. wide grid logMAR ∈ [-0.3 … 1.2] step 0.1
  //    2. refinement step 0.05 around the threshold of interest
  //    3. monotonicisation : R is non-increasing with logMAR
  //    4. interpolated thresholds R50 / R60 / R70 (logMAR at which R
  //       crosses 0.5 / 0.6 / 0.7 — chance-corrected)
  //    5. simple bootstrap-style uncertainty interval (caller supplies
  //       repeats, we resample with replacement on the input points)
  //
  //  Inputs : array of { logmar, R } points (R ∈ [0, 1] post chance-corr)
  //  Output : { monotone:[{logmar,R}], thresholds:{R50,R60,R70}, ci:{...} }
  // ─────────────────────────────────────────────────────────────────────

  // Pool-Adjacent-Violators algorithm — projects a sequence onto the
  // monotone-non-increasing cone (sorted by logmar ascending).
  // Returns a NEW array ; input is not mutated.
  function _pavaNonIncreasing(points) {
    // Audit P0.3 (2026-05-02 PM) — function name kept for back-compat
    // but the actual constraint enforced is now NON-DECREASING : higher
    // logMAR (= larger letter angular size) must give R ≥ smaller logMAR.
    // Previous implementation was psychophysically INVERTED — it treated
    // larger letters as harder, which is the opposite of what happens in
    // any acuity chart.
    //
    // logMAR convention :
    //   logMAR -0.1 = 20/16  (small letters, harder)
    //   logMAR  0.0 = 20/20  (normal)
    //   logMAR  0.3 = 20/40  (twice as large, easier)
    //   logMAR  1.0 = 20/200 (very large, very easy)
    //
    // So sorted by logmar ASCENDING, R should be NON-DECREASING.
    var sorted = points.slice().sort(function (a, b) { return a.logmar - b.logmar; });
    var levels = sorted.map(function (p) { return { logmar: p.logmar, R: p.R, w: 1 }; });
    var changed = true;
    while (changed) {
      changed = false;
      for (var i = 0; i < levels.length - 1; i++) {
        if (levels[i].R > levels[i + 1].R) {
          // Violation : R should NOT decrease as logmar increases. Pool
          // adjacent into a weighted average (PAVA).
          var w1 = levels[i].w, w2 = levels[i + 1].w;
          var Rpool = (levels[i].R * w1 + levels[i + 1].R * w2) / (w1 + w2);
          // Replace both with one pooled point at the midpoint logmar.
          levels[i] = {
            logmar: (levels[i].logmar * w1 + levels[i + 1].logmar * w2) / (w1 + w2),
            R: Rpool,
            w: w1 + w2
          };
          levels.splice(i + 1, 1);
          changed = true;
          break;
        }
      }
    }
    // Expand back to one point per original logmar by interpolation.
    var out = sorted.map(function (orig) {
      var R = _interpAt(levels, orig.logmar);
      return { logmar: orig.logmar, R: R };
    });
    return out;
  }

  function _interpAt(levels, logmar) {
    if (!levels.length) return NaN;
    if (logmar <= levels[0].logmar) return levels[0].R;
    if (logmar >= levels[levels.length - 1].logmar) return levels[levels.length - 1].R;
    for (var i = 0; i < levels.length - 1; i++) {
      var a = levels[i], b = levels[i + 1];
      if (logmar >= a.logmar && logmar <= b.logmar) {
        var t = (logmar - a.logmar) / (b.logmar - a.logmar);
        return a.R + t * (b.R - a.R);
      }
    }
    return levels[levels.length - 1].R;
  }

  // Find the logmar at which the monotone curve crosses Rtarget (linear).
  // Audit P0.3 (2026-05-02 PM) — curve is non-DECREASING (not non-increasing
  // as the previous version assumed), so we cross Rtarget when a.R <= Rtarget
  // <= b.R (R climbs as logmar increases).
  function _crossingLogmar(monotone, Rtarget) {
    var sorted = monotone.slice().sort(function (a, b) { return a.logmar - b.logmar; });
    for (var i = 0; i < sorted.length - 1; i++) {
      var a = sorted[i], b = sorted[i + 1];
      // Non-decreasing curve : R climbs from a (smaller logmar) to b
      // (larger logmar). We cross Rtarget when a.R <= Rtarget <= b.R.
      if (a.R <= Rtarget && b.R >= Rtarget) {
        if (a.R === b.R) return a.logmar;
        var t = (Rtarget - a.R) / (b.R - a.R);
        return a.logmar + t * (b.logmar - a.logmar);
      }
    }
    // Never crossed — return NaN so the caller knows the threshold is
    // outside the swept range.
    return NaN;
  }

  // ─────────────────────────────────────────────────────────────────
  //  Audit A8.2 (2026-05-02) — Multi-optotype VA sweep from trials.
  //
  //  Publication-grade VA curve construction. Takes a LIST of trials
  //  (each with { logmar, correct, stimulusKind, ... }) and :
  //    1. groups by logmar (with optional per-vergence sub-grouping)
  //    2. averages R per group (multi-optotype averaging)
  //    3. weights groups by their support count
  //    4. passes weighted points to PAVA → monotone curve
  //    5. computes R50 / R60 / R70 thresholds with bootstrap CI
  //    6. returns per-vergence curves when opts.byVergence is true
  //
  //  Each trial must have :
  //    - logmar (finite)
  //    - One of : correctForced (bool) | correct (bool/0-1) | rScore (0..1 or 0..100)
  //    - Eligibility flags honoured via isRowEligibleForOfficialFit
  //
  //  Optional per-trial fields :
  //    - vergence (D)             — split by vergence if opts.byVergence=true
  //    - stimulusKind (string)    — split by kind if opts.byKind=true
  //    - examinerId (string)      — for multi-rater publications
  //
  //  Usage in DevTools console :
  //    var rep = calibration.vaSweepFromTrials(loadAllResponses(),
  //                  { thresholds:[0.5,0.6,0.7], bootstrapN:200,
  //                    byVergence:true, byKind:false });
  //    console.log(JSON.stringify(rep.global.thresholds, null, 2));
  // ─────────────────────────────────────────────────────────────────
  function vaSweepFromTrials(trials, opts) {
    opts = opts || {};
    if (!Array.isArray(trials) || !trials.length) {
      return { error: 'No trials' };
    }

    // Pull the R value out of a trial in a uniform way :
    // - prefer correctForced (bool)
    // - else correct (bool / 0..1)
    // - else rScore in 0..1 (or 0..100, normalised below)
    function _rOf(r) {
      if (!r) return NaN;
      if (typeof r.correctForced === 'boolean') return r.correctForced ? 1 : 0;
      if (typeof r.correct === 'boolean')       return r.correct ? 1 : 0;
      if (Number.isFinite(r.correct))           return r.correct >= 0.5 ? 1 : 0;
      if (Number.isFinite(r.rScore)) {
        return r.rScore > 1.0 ? r.rScore / 100 : r.rScore;
      }
      return NaN;
    }

    // Audit 2026-05-02 (post-audit external pass 6 — P0-3) — eligibilityFn injectable.
    var eligibilityFn = _eligibilityFromOpts(opts);
    // Filter to eligibility-passing rows with finite logmar + finite R.
    var eligible = [];
    var dropped = { ineligible: 0, badLogmar: 0, badR: 0 };
    for (var i = 0; i < trials.length; i++) {
      var t = trials[i];
      if (!eligibilityFn(t)) { dropped.ineligible++; continue; }
      if (!Number.isFinite(t.logmar))      { dropped.badLogmar++; continue; }
      var rv = _rOf(t);
      if (!Number.isFinite(rv))            { dropped.badR++; continue; }
      eligible.push({
        logmar: t.logmar,
        R: rv,
        vergence: Number.isFinite(t.vergence) ? t.vergence : null,
        stimulusKind: t.stimulusKind || 'unknown',
        examinerId: t.examinerId || null
      });
    }

    function _aggregateAndSweep(rows) {
      // Group by logmar (rounded to 2 decimals to handle floating noise).
      var byLogmar = {};
      rows.forEach(function (r) {
        var k = r.logmar.toFixed(2);
        if (!byLogmar[k]) byLogmar[k] = { logmar: parseFloat(k), R: 0, n: 0 };
        byLogmar[k].R += r.R;
        byLogmar[k].n += 1;
      });
      var points = [];
      Object.keys(byLogmar).forEach(function (k) {
        var b = byLogmar[k];
        if (b.n > 0) points.push({ logmar: b.logmar, R: b.R / b.n, n: b.n });
      });
      if (!points.length) return { error: 'No valid logmar bins' };
      var sweep = vaSweepFromPoints(points, opts);
      sweep.nLogmars = points.length;
      sweep.nTrialsTotal = rows.length;
      sweep.perLogmar = points;
      return sweep;
    }

    var report = {
      version: 'aiolsci_va_multi_optotype_v1',
      timestamp: new Date().toISOString(),
      nTrialsInput: trials.length,
      nTrialsEligible: eligible.length,
      dropped: dropped,
      thresholds: opts.thresholds || [0.5, 0.6, 0.7],
      bootstrapN: Number.isFinite(opts.bootstrapN) ? opts.bootstrapN : 0,
      global: _aggregateAndSweep(eligible)
    };

    // Optional : split by vergence (defocus) — produces one VA curve
    // per defocus level, the publication-grade through-focus chart.
    if (opts.byVergence) {
      var byV = {};
      eligible.forEach(function (r) {
        if (r.vergence == null) return;
        var k = r.vergence.toFixed(2);
        if (!byV[k]) byV[k] = [];
        byV[k].push(r);
      });
      report.byVergence = {};
      Object.keys(byV).forEach(function (k) {
        report.byVergence[k] = _aggregateAndSweep(byV[k]);
      });
    }

    // Optional : split by stimulusKind (cross-protocol robustness).
    if (opts.byKind) {
      var byK = {};
      eligible.forEach(function (r) {
        var kk = r.stimulusKind || 'unknown';
        if (!byK[kk]) byK[kk] = [];
        byK[kk].push(r);
      });
      report.byKind = {};
      Object.keys(byK).forEach(function (kk) {
        report.byKind[kk] = _aggregateAndSweep(byK[kk]);
      });
    }

    return report;
  }

  /**
   * VA sweep from a list of (logmar, R) points.
   *   points : [{ logmar, R }, …]   (R ∈ [0, 1] chance-corrected)
   *   opts.thresholds : array of R targets, default [0.5, 0.6, 0.7]
   *   opts.bootstrapN : number of bootstrap resamples for CI, default 0 (off)
   * Returns { monotone, thresholds: {R50,R60,R70}, ci: {…} | null }.
   */
  function vaSweepFromPoints(points, opts) {
    opts = opts || {};
    if (!points || !points.length) {
      return { error: 'No input points' };
    }
    var monotone = _pavaNonIncreasing(points);
    var Rtargets = opts.thresholds || [0.5, 0.6, 0.7];
    var thresholds = {};
    Rtargets.forEach(function (Rt) {
      var key = 'R' + Math.round(Rt * 100);
      thresholds[key] = _crossingLogmar(monotone, Rt);
    });
    var ci = null;
    var nBoot = Number.isFinite(opts.bootstrapN) ? opts.bootstrapN : 0;
    if (nBoot > 0) {
      var samples = {};
      Rtargets.forEach(function (Rt) {
        samples['R' + Math.round(Rt * 100)] = [];
      });
      for (var b = 0; b < nBoot; b++) {
        var resampled = [];
        for (var k = 0; k < points.length; k++) {
          // B2 — bootstrap CI uses session PRNG so the same data + seed
          // always produces the same confidence intervals (audit replay).
          var idx = _sessionRndInt(points.length);
          resampled.push(points[idx]);
        }
        var mono_b = _pavaNonIncreasing(resampled);
        Rtargets.forEach(function (Rt) {
          var v = _crossingLogmar(mono_b, Rt);
          if (Number.isFinite(v)) samples['R' + Math.round(Rt * 100)].push(v);
        });
      }
      ci = {};
      Object.keys(samples).forEach(function (k) {
        var arr = samples[k].slice().sort(function (a, b) { return a - b; });
        if (!arr.length) { ci[k] = null; return; }
        ci[k] = {
          ci95Low:  arr[Math.floor(arr.length * 0.025)],
          ci95High: arr[Math.floor(arr.length * 0.975)],
          n:        arr.length
        };
      });
    }
    return {
      monotone:   monotone,
      thresholds: thresholds,
      ci:         ci,
      version:    'aiolsci_va_sweep_monotone_v1'
    };
  }

  /**
   * Build the canonical VA sweep grid : wide pass [-0.3 … 1.2] step 0.1
   * plus optional fine refinement around an estimated threshold
   * (step 0.05 over [thr ± 0.2]).
   */
  function vaSweepGrid(opts) {
    opts = opts || {};
    var lo = Number.isFinite(opts.lo) ? opts.lo : -0.3;
    var hi = Number.isFinite(opts.hi) ? opts.hi :  1.2;
    var coarseStep = Number.isFinite(opts.coarseStep) ? opts.coarseStep : 0.1;
    var fineStep   = Number.isFinite(opts.fineStep)   ? opts.fineStep   : 0.05;
    var thrEst     = Number.isFinite(opts.thresholdEstimate) ? opts.thresholdEstimate : null;
    var grid = [];
    for (var v = lo; v <= hi + 1e-9; v += coarseStep) {
      grid.push(Math.round(v * 100) / 100);
    }
    if (thrEst != null) {
      var fineLo = thrEst - 0.2, fineHi = thrEst + 0.2;
      for (var v2 = fineLo; v2 <= fineHi + 1e-9; v2 += fineStep) {
        var rv = Math.round(v2 * 100) / 100;
        if (grid.indexOf(rv) < 0) grid.push(rv);
      }
    }
    return grid.sort(function (a, b) { return a - b; });
  }

  var g = (typeof window !== 'undefined') ? window : globalThis;
  g.calibrationTool = {
    openTab: renderCalibrationTab,
    exportCSV: exportCSV,
    saveSessionToFile: saveSessionToFile,
    clearAll: function () {
      saveAllResponses([]);
      sessionId = null;
      try { localStorage.removeItem(SESSION_KEY); } catch (e) {}
    },
    loadAllResponses: loadAllResponses,
    computeStats: computeStats,
    fitLogisticRegression: fitLogisticRegression,
    fitAllStimuli: fitAllStimuli,
    crossValidateLogistic: crossValidateLogistic,
    crossValidateLogisticWithTarget: crossValidateLogisticWithTarget, // audit P0.2 (2026-05-02 PM)
    crossValidatePublicationGrade: crossValidatePublicationGrade,   // audit A8.3 + P0.2
    isRowEligibleForOfficialFit:     isRowEligibleForOfficialFit,    // audit P0.1
    isRowEligibleForPublicationFit:  isRowEligibleForPublicationFit, // audit 2026-05-02 (post-audit external pass 3)
    assertPublicationRendererReady:  assertPublicationRendererReady, // ditto
    isPublicationSessionRequested:   isPublicationSessionRequested,  // audit 2026-05-02 (post-audit external pass 4)
    getExaminerId:                   getExaminerId,                  // ditto
    getEnvMetadata:                  getEnvMetadata,                  // audit 2026-05-03 — display+viewing metadata
    fitPublicationRAfc:              fitPublicationRAfc,             // ditto
    fitPublicationRClin:             fitPublicationRClin,            // ditto
    fitPublicationQuality:           fitPublicationQuality,          // ditto
    fitPublicationUncertainty:       fitPublicationUncertainty,      // ditto
    fitPublicationCause:             fitPublicationCause,            // audit pass 5
    vaSweepPublicationFromTrials:    vaSweepPublicationFromTrials,   // audit pass 5
    vaSweepFromTrials: vaSweepFromTrials,                           // audit A8.2
    targetRAfc: targetRAfc,                                         // audit P3.1
    targetRClin: targetRClin,                                       // audit P3.1
    crossValidateQuality: crossValidateQuality,
    rowGroupKey: rowGroupKey,
    makeGroupFolds: makeGroupFolds,
    predictWithModel: predictWithModel,
    predictCalibratedScore: predictCalibratedScore,
    validateModelBundle: validateModelBundle,
    saveModel: saveModel,
    loadModel: loadModel,
    // Audit P3.1 + A4.4 — explicit R_AFC / R_clin separation.
    targetRAfc:                     targetRAfc,
    targetRClin:                    targetRClin,
    fitLogisticRegressionWithTarget: fitLogisticRegressionWithTarget,
    fitAllStimuliWithTarget:        fitAllStimuliWithTarget,
    fitRAfc:                        fitRAfc,
    fitRClin:                       fitRClin,
    fitAndDisplayRAfc:              fitAndDisplayRAfc,
    fitAndDisplayRClin:             fitAndDisplayRClin,
    fitAndDisplayLegacy:            fitAndDisplayLegacy,
    // Audit A7.3 — pre-flight readiness check.
    checkReadyForTraining:          checkReadyForTraining,
    isStimKindExcludedFromTraining: _isStimKindExcludedFromTraining,
    saveModelAfc:                   saveModelAfc,
    loadModelAfc:                   loadModelAfc,
    loadModelLegacy:                loadModelLegacy,
    saveModelClin:                  saveModelClin,
    loadModelClin:                  loadModelClin,
    // Audit P3.7 — VA sweep monotone multi-logMAR.
    vaSweepFromPoints:              vaSweepFromPoints,
    vaSweepGrid:                    vaSweepGrid,
    fitAndDisplay: fitAndDisplay,
    // ── Q-score (audit P1-§7) ───────────────────────────────────────
    fitQualityRegression: fitQualityRegression,
    fitAllStimuliQuality: fitAllStimuliQuality,
    predictQualityFactor: predictQualityFactor,
    predictQualityScore: predictQualityScore,
    saveQualityModel: saveQualityModel,
    loadQualityModel: loadQualityModel,
    // 2026-05-10 (Phase RQ-J) — model lifecycle helpers
    clearAllCalibrationModels: clearAllCalibrationModels,
    calibrationModelSummary:   calibrationModelSummary,
    fitAndDisplayQuality: function () { return fitAndDisplayQuality(); },
    Q_FEATURES: Q_FEATURES,
    getCalibrationToggle: getCalibrationToggle,
    setCalibrationToggle: setCalibrationToggle,
    // Round 4.4 — JSON trial-filter breakdown
    classifyTrialsForFit: classifyTrialsForFit,
    renderTrialBreakdown: _renderTrialBreakdown,
    // Round 7.1.E — Don't know handling toggle
    getDontKnowMode: getDontKnowMode,
    setDontKnowMode: setDontKnowMode,
    // Round 8.1 — schema v6 constants exposed for diagnostics + audit
    SCORING_VERSION:        SCORING_VERSION,
    FEATURE_SCHEMA_VERSION: FEATURE_SCHEMA_VERSION,
    OBSERVER_VERSION:       OBSERVER_VERSION,
    QUALITY_SCHEMA_VERSION: QUALITY_SCHEMA_VERSION,
    RENDERING_VERSION:      RENDERING_VERSION,
    PROTOCOL_VERSION:       PROTOCOL_VERSION,
    CAUSE_TAXONOMY:         CAUSE_TAXONOMY,
    FAILURE_MODES:          FAILURE_MODES,
    // Round 8.5 — U-model (uncertainty / abstention)
    U_FEATURES:             U_FEATURES,
    U_FEATURES_BEHAVIOR:    U_FEATURES_BEHAVIOR,
    SIGN_CONSTRAINTS_U:     SIGN_CONSTRAINTS_U,
    fitAbstentionRegression: fitAbstentionRegression,
    predictAbstention:       predictAbstention,
    fitAndDisplayUncertainty: fitAndDisplayUncertainty,
    // Round 8.5 — E-model (cause classifier)
    E_FEATURES:              E_FEATURES,
    fitCauseClassifier:      fitCauseClassifier,
    predictCauseDistribution: predictCauseDistribution,
    fitAndDisplayCauses:     fitAndDisplayCauses,
    // Round 8.6 — inter-examiner reliability
    displayInterRaterReport: _displayInterRaterReport,
    // Round 8.7 — production-ready calibration
    getCalSource:          getCalSource,
    setCalSource:          setCalSource,
    getStoreImages:        getStoreImages,
    setStoreImages:        setStoreImages,
    displayTrialReview:    _displayTrialReview,
    // Round 8.7.E — i18n
    getCalLang:            getCalLang,
    setCalLang:            setCalLang,
    t:                     _t
  };
})();
