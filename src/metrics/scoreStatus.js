// src/metrics/scoreStatus.js
//
// ============================================================
//  Unified score-status taxonomy (UX1)
// ------------------------------------------------------------
//  Audit context (Opus 4.7 + GPT-5.5 Pro, software audit
//  v1.2, 2026-05-05) flagged that iq.score / iq.scoreCalibrated /
//  iq.scoreHeuristic / iq.qualityScore can each end up NaN, 0 or
//  a heuristic substitute via several disjoint code paths, and
//  that the existing provenance tags are scattered across four
//  different fields (iq.scoreSource, iq._lastScoreSourceUsed,
//  iq._lastQRSource, iq._calibratedFallback) with overlapping
//  string vocabularies. This makes it impossible for a clinician
//  reading a Through-Focus Reading curve to know *why* a given
//  cell shows a value (or no value).
//
//  This module defines the single source of truth for that
//  provenance: a closed enum SCORE_STATUS, a severity ranking,
//  and helpers to map legacy strings onto the enum during the
//  transition. It is intentionally side-effect-free and can be
//  loaded before any consumer.
//
//  Design constraints :
//   - Pure global script (no ES modules) — matches the project's
//     existing src/metrics/*.js style.
//   - Backwards-compatible : the legacy fields are NOT removed.
//     Consumers can read iq.scoreStatus when present and fall
//     back to the legacy strings until every site is migrated.
//   - Closed enum : any new state MUST be declared here. This
//     prevents the proliferation of ad-hoc strings that motivated
//     the audit finding.
// ============================================================

(function () {
  'use strict';

  // ------------------------------------------------------------
  //  Enum values
  // ------------------------------------------------------------
  //  Tier 1 — successful evaluations (value is a real number)
  //  Tier 2 — fallback evaluations (value is a real number, but
  //           obtained via a degraded path; clinician should be
  //           warned)
  //  Tier 3 — blocked evaluations (value is NaN; downstream UI
  //           must show "—" or equivalent, never a number)
  //  Tier 4 — legacy / unmigrated paths (kept for backwards
  //           compatibility while we move every emitter onto the
  //           enum; eventually removed)
  //  Tier 5 — unknown / not yet evaluated
  // ------------------------------------------------------------

  var SCORE_STATUS = Object.freeze({
    // Tier 1 — clean
    CALIBRATED:                     'calibrated',
    HEURISTIC:                      'heuristic',

    // Tier 1bis — clean but technically capped (round-13 GPT11-P1.1).
    // The pipeline produced a calibrated score but technicalCap.factor
    // < 1 was applied (PSF crop too tight, contrast cap, etc.). Same
    // numerical confidence as CALIBRATED, but the surgeon should know
    // that the score is technically penalised.
    CALIBRATED_TECHNICAL_CAP:       'calibrated_technical_cap',

    // Tier 2 — fallback (still produces a numeric value)
    CALIBRATED_GLOBAL_FALLBACK:     'calibrated_global_fallback',

    // Tier 3 — blocked (value MUST be NaN)
    BLOCKED_RENDERER_MISMATCH:      'blocked_renderer_mismatch',
    BLOCKED_NO_PER_STIM_MODEL:      'blocked_no_per_stim_model',
    BLOCKED_NO_MODEL:               'blocked_no_model',
    BLOCKED_DEGENERATE:             'blocked_degenerate',
    BLOCKED_OBSERVER_FAILED:        'blocked_observer_failed',
    BLOCKED_PARTIAL_COVERAGE:       'blocked_partial_coverage',
    BLOCKED_CALIBRATED_UNAVAILABLE: 'blocked_calibrated_unavailable',
    BLOCKED_HEURISTIC_UNAVAILABLE:  'blocked_heuristic_unavailable',
    BLOCKED_R_UNAVAILABLE:          'blocked_r_unavailable',
    BLOCKED_TIMEOUT:                'blocked_timeout',
    BLOCKED_OBSERVER_MISSING_PATH:  'blocked_observer_missing_path',
    BLOCKED_PSF_PARTIAL_COVERAGE:   'blocked_psf_partial_coverage',
    BLOCKED_UNVALIDATED_OPTICS_MODE: 'blocked_unvalidated_optics_mode',
    // GPT17-P3.3 (round-19 GPT-5.5 audit, 2026-05-08) — added so the
    // `_CAL_ONLY_BLOCKED` regex in imageQuality.js (which already
    // includes 'blocked_calibration_disabled') has a corresponding
    // enum entry. Round 19 flagged the dangling reference.
    BLOCKED_CALIBRATION_DISABLED:    'blocked_calibration_disabled',

    // 2026-05-11 (Phase RQ-L / RQ-N — audit Round 15 P0-01 / P1-04)
    // BLOCKED_ZERNIKE_RESIDUAL_TOO_HIGH : the cornea OPD has energy
    //   outside the radial-order-4 basis exceeding the clinical
    //   threshold (default 0.15 µm RMS). The propagation cannot safely
    //   approximate this map with Dai Table 1.
    // BLOCKED_ZERNIKE_PROPAGATION_FAILED : the propagation toggle is ON
    //   but the pipeline failed for some other reason (ACD invalid,
    //   helpers missing, runtime exception, …). Fail-closed instead of
    //   silently using the legacy non-propagated wavefront.
    BLOCKED_ZERNIKE_RESIDUAL_TOO_HIGH:  'blocked_zernike_residual_too_high',
    BLOCKED_ZERNIKE_PROPAGATION_FAILED: 'blocked_zernike_propagation_failed',

    // 2026-05-11 (Phase RQ-O — audit Round 15 P1-05)
    // Replaces the misnomer `blocked_calibrated_unavailable` for cells
    // where a calibrated value is genuinely unavailable BUT the heuristic
    // value is finite and used as fallback. By taxonomy this is NOT a
    // blocked state (score is numeric and clinically usable), so the
    // status string does not start with `blocked_`. Severity 25 places
    // it between HEURISTIC (10) and the fallback tier.
    CALIBRATED_UNAVAILABLE_HEURISTIC_FALLBACK: 'calibrated_unavailable_heuristic_fallback',

    // Tier 4 — legacy paths (to be migrated)
    CALIBRATED_LEGACY:              'calibrated_legacy',
    HEURISTIC_LEGACY:               'heuristic_legacy',
    SCORE_LEGACY:                   'score_legacy',

    // Tier 5 — unknown
    UNKNOWN:                        'unknown'
  });

  // Quick reverse-set for O(1) membership testing.
  var _ALL_VALUES = Object.create(null);
  Object.keys(SCORE_STATUS).forEach(function (k) {
    _ALL_VALUES[SCORE_STATUS[k]] = true;
  });

  // ------------------------------------------------------------
  //  Severity ranking
  // ------------------------------------------------------------
  //  Lower = better. UI can sort cells by severity to surface the
  //  worst-affected stimuli first. Numeric gaps between tiers are
  //  intentional (allows future intermediate states).
  // ------------------------------------------------------------

  var _SEVERITY = Object.create(null);
  _SEVERITY[SCORE_STATUS.CALIBRATED]                     = 0;
  _SEVERITY[SCORE_STATUS.CALIBRATED_TECHNICAL_CAP]       = 5;
  _SEVERITY[SCORE_STATUS.HEURISTIC]                      = 10;
  _SEVERITY[SCORE_STATUS.CALIBRATED_GLOBAL_FALLBACK]     = 20;
  _SEVERITY[SCORE_STATUS.CALIBRATED_LEGACY]              = 30;
  _SEVERITY[SCORE_STATUS.HEURISTIC_LEGACY]               = 31;
  _SEVERITY[SCORE_STATUS.SCORE_LEGACY]                   = 32;
  _SEVERITY[SCORE_STATUS.BLOCKED_PARTIAL_COVERAGE]       = 50;
  _SEVERITY[SCORE_STATUS.BLOCKED_NO_PER_STIM_MODEL]      = 60;
  _SEVERITY[SCORE_STATUS.BLOCKED_NO_MODEL]               = 61;
  _SEVERITY[SCORE_STATUS.BLOCKED_DEGENERATE]             = 62;
  _SEVERITY[SCORE_STATUS.BLOCKED_OBSERVER_FAILED]        = 63;
  _SEVERITY[SCORE_STATUS.BLOCKED_CALIBRATED_UNAVAILABLE] = 70;
  _SEVERITY[SCORE_STATUS.BLOCKED_HEURISTIC_UNAVAILABLE]  = 71;
  _SEVERITY[SCORE_STATUS.BLOCKED_R_UNAVAILABLE]          = 72;
  _SEVERITY[SCORE_STATUS.BLOCKED_TIMEOUT]                = 75;
  _SEVERITY[SCORE_STATUS.BLOCKED_OBSERVER_MISSING_PATH]  = 78;
  // F-P1.2 — PSF NaN coverage is severe : the wavefront itself is
  // corrupted. Above CALIBRATED_UNAVAILABLE (70) and TIMEOUT (75) so
  // that a corrupted Pentacam takes priority over generic
  // calibration-unavailable messaging.
  _SEVERITY[SCORE_STATUS.BLOCKED_PSF_PARTIAL_COVERAGE]   = 79;
  _SEVERITY[SCORE_STATUS.BLOCKED_UNVALIDATED_OPTICS_MODE] = 77;
  _SEVERITY[SCORE_STATUS.BLOCKED_CALIBRATION_DISABLED]    = 76;
  _SEVERITY[SCORE_STATUS.BLOCKED_RENDERER_MISMATCH]      = 80;
  // 2026-05-11 — Zernike propagation refusal codes.
  _SEVERITY[SCORE_STATUS.BLOCKED_ZERNIKE_RESIDUAL_TOO_HIGH]  = 82;
  _SEVERITY[SCORE_STATUS.BLOCKED_ZERNIKE_PROPAGATION_FAILED] = 83;
  // 2026-05-11 — calibrated-unavailable-fallback : numeric value valid,
  // severity between HEURISTIC (10) and the legacy tier.
  _SEVERITY[SCORE_STATUS.CALIBRATED_UNAVAILABLE_HEURISTIC_FALLBACK] = 25;
  _SEVERITY[SCORE_STATUS.UNKNOWN]                        = 99;

  // ------------------------------------------------------------
  //  Human-readable labels (en + fr)
  // ------------------------------------------------------------
  //  Used by UI badges and the CSV "scoreStatusLabel" column.
  //  Keep short — these appear inline in tooltips.
  // ------------------------------------------------------------

  var _LABELS_EN = Object.create(null);
  _LABELS_EN[SCORE_STATUS.CALIBRATED]                     = 'Calibrated';
  _LABELS_EN[SCORE_STATUS.CALIBRATED_TECHNICAL_CAP]       = 'Calibrated (technical cap applied)';
  _LABELS_EN[SCORE_STATUS.HEURISTIC]                      = 'Heuristic';
  _LABELS_EN[SCORE_STATUS.CALIBRATED_GLOBAL_FALLBACK]     = 'Calibrated (global fallback)';
  _LABELS_EN[SCORE_STATUS.BLOCKED_RENDERER_MISMATCH]      = 'Blocked: renderer family mismatch';
  _LABELS_EN[SCORE_STATUS.BLOCKED_NO_PER_STIM_MODEL]      = 'Blocked: no per-stim model';
  _LABELS_EN[SCORE_STATUS.BLOCKED_NO_MODEL]               = 'Blocked: no calibration model';
  _LABELS_EN[SCORE_STATUS.BLOCKED_DEGENERATE]             = 'Blocked: degenerate stimulus';
  _LABELS_EN[SCORE_STATUS.BLOCKED_OBSERVER_FAILED]        = 'Blocked: observer failed';
  _LABELS_EN[SCORE_STATUS.BLOCKED_PARTIAL_COVERAGE]       = 'Blocked: partial coverage (<80 %)';
  _LABELS_EN[SCORE_STATUS.BLOCKED_CALIBRATED_UNAVAILABLE] = 'Blocked: calibrated unavailable';
  _LABELS_EN[SCORE_STATUS.BLOCKED_HEURISTIC_UNAVAILABLE]  = 'Blocked: heuristic unavailable';
  _LABELS_EN[SCORE_STATUS.BLOCKED_R_UNAVAILABLE]          = 'Blocked: R-score unavailable';
  _LABELS_EN[SCORE_STATUS.BLOCKED_TIMEOUT]                = 'Blocked: simulation timeout';
  _LABELS_EN[SCORE_STATUS.BLOCKED_OBSERVER_MISSING_PATH]  = 'Blocked: observer rendering path missing';
  _LABELS_EN[SCORE_STATUS.BLOCKED_PSF_PARTIAL_COVERAGE]   = 'Blocked: corrupted wavefront (NaN cells)';
  _LABELS_EN[SCORE_STATUS.BLOCKED_UNVALIDATED_OPTICS_MODE] = 'Blocked: optics mode not validated for this calibration';
  _LABELS_EN[SCORE_STATUS.BLOCKED_CALIBRATION_DISABLED]    = 'Blocked: calibration disabled for this run';
  _LABELS_EN[SCORE_STATUS.BLOCKED_ZERNIKE_RESIDUAL_TOO_HIGH]  = 'Blocked: Zernike fit residual too high';
  _LABELS_EN[SCORE_STATUS.BLOCKED_ZERNIKE_PROPAGATION_FAILED] = 'Blocked: Zernike propagation failed';
  _LABELS_EN[SCORE_STATUS.CALIBRATED_UNAVAILABLE_HEURISTIC_FALLBACK] = 'Calibrated unavailable — heuristic shown';
  _LABELS_EN[SCORE_STATUS.CALIBRATED_LEGACY]              = 'Calibrated (legacy path)';
  _LABELS_EN[SCORE_STATUS.HEURISTIC_LEGACY]               = 'Heuristic (legacy path)';
  _LABELS_EN[SCORE_STATUS.SCORE_LEGACY]                   = 'Legacy score';
  _LABELS_EN[SCORE_STATUS.UNKNOWN]                        = 'Unknown';

  var _LABELS_FR = Object.create(null);
  _LABELS_FR[SCORE_STATUS.CALIBRATED]                     = 'Calibré';
  _LABELS_FR[SCORE_STATUS.CALIBRATED_TECHNICAL_CAP]       = 'Calibré (cap technique appliqué)';
  _LABELS_FR[SCORE_STATUS.HEURISTIC]                      = 'Heuristique';
  _LABELS_FR[SCORE_STATUS.CALIBRATED_GLOBAL_FALLBACK]     = 'Calibré (modèle global)';
  _LABELS_FR[SCORE_STATUS.BLOCKED_RENDERER_MISMATCH]      = 'Bloqué : renderer incohérent';
  _LABELS_FR[SCORE_STATUS.BLOCKED_NO_PER_STIM_MODEL]      = 'Bloqué : pas de modèle par-stim';
  _LABELS_FR[SCORE_STATUS.BLOCKED_NO_MODEL]               = 'Bloqué : pas de modèle de calibration';
  _LABELS_FR[SCORE_STATUS.BLOCKED_DEGENERATE]             = 'Bloqué : stimulus dégénéré';
  _LABELS_FR[SCORE_STATUS.BLOCKED_OBSERVER_FAILED]        = 'Bloqué : observateur échoué';
  _LABELS_FR[SCORE_STATUS.BLOCKED_PARTIAL_COVERAGE]       = 'Bloqué : couverture partielle (< 80 %)';
  _LABELS_FR[SCORE_STATUS.BLOCKED_CALIBRATED_UNAVAILABLE] = 'Bloqué : calibré indisponible';
  _LABELS_FR[SCORE_STATUS.BLOCKED_HEURISTIC_UNAVAILABLE]  = 'Bloqué : heuristique indisponible';
  _LABELS_FR[SCORE_STATUS.BLOCKED_R_UNAVAILABLE]          = 'Bloqué : R indisponible';
  _LABELS_FR[SCORE_STATUS.BLOCKED_TIMEOUT]                = 'Bloqué : timeout simulation';
  _LABELS_FR[SCORE_STATUS.BLOCKED_OBSERVER_MISSING_PATH]  = 'Bloqué : observateur sans chemin de rendu';
  _LABELS_FR[SCORE_STATUS.BLOCKED_PSF_PARTIAL_COVERAGE]   = 'Bloqué : front d\'onde corrompu (cellules NaN)';
  _LABELS_FR[SCORE_STATUS.BLOCKED_UNVALIDATED_OPTICS_MODE] = 'Bloqué : mode optique non validé pour cette calibration';
  _LABELS_FR[SCORE_STATUS.BLOCKED_CALIBRATION_DISABLED]    = 'Bloqué : calibration désactivée pour cette session';
  // RQ-P1-04 (audit Round 16) — missing FR labels for 3 statuses added in Phase 2.4
  _LABELS_FR[SCORE_STATUS.BLOCKED_ZERNIKE_RESIDUAL_TOO_HIGH]  = 'Bloqué : résidu Zernike trop élevé';
  _LABELS_FR[SCORE_STATUS.BLOCKED_ZERNIKE_PROPAGATION_FAILED] = 'Bloqué : propagation Zernike échouée';
  _LABELS_FR[SCORE_STATUS.CALIBRATED_UNAVAILABLE_HEURISTIC_FALLBACK] = 'Calibré indisponible — heuristique affichée';
  _LABELS_FR[SCORE_STATUS.CALIBRATED_LEGACY]              = 'Calibré (chemin legacy)';
  _LABELS_FR[SCORE_STATUS.HEURISTIC_LEGACY]               = 'Heuristique (chemin legacy)';
  _LABELS_FR[SCORE_STATUS.SCORE_LEGACY]                   = 'Score legacy';
  _LABELS_FR[SCORE_STATUS.UNKNOWN]                        = 'Inconnu';

  // ------------------------------------------------------------
  //  Predicates
  // ------------------------------------------------------------

  function isValid(s) {
    return typeof s === 'string' && _ALL_VALUES[s] === true;
  }

  function isBlocked(s) {
    return typeof s === 'string' && s.indexOf('blocked_') === 0;
  }

  function isCalibrated(s) {
    return s === SCORE_STATUS.CALIBRATED
        || s === SCORE_STATUS.CALIBRATED_TECHNICAL_CAP   // GPT11-P1.1
        || s === SCORE_STATUS.CALIBRATED_GLOBAL_FALLBACK
        || s === SCORE_STATUS.CALIBRATED_LEGACY;
  }

  function isHeuristic(s) {
    return s === SCORE_STATUS.HEURISTIC
        || s === SCORE_STATUS.HEURISTIC_LEGACY;
  }

  function isFallback(s) {
    // Any non-clean source where a numeric value still came out.
    return s === SCORE_STATUS.CALIBRATED_GLOBAL_FALLBACK
        || s === SCORE_STATUS.HEURISTIC
        || s === SCORE_STATUS.HEURISTIC_LEGACY
        || s === SCORE_STATUS.CALIBRATED_LEGACY
        || s === SCORE_STATUS.SCORE_LEGACY;
  }

  function isLegacy(s) {
    return typeof s === 'string' && /_legacy$/.test(s);
  }

  function severity(s) {
    var v = _SEVERITY[s];
    return (typeof v === 'number') ? v : 99;
  }

  function label(s, lang) {
    var dict = (lang === 'fr') ? _LABELS_FR : _LABELS_EN;
    return dict[s] || (lang === 'fr' ? 'Inconnu' : 'Unknown');
  }

  // ------------------------------------------------------------
  //  Legacy-string mapping
  // ------------------------------------------------------------
  //  Used by consumers that still read iq.scoreSource / iq._last*
  //  and want to surface a normalized status without waiting for
  //  every emitter to be migrated.
  //
  //  The mapping is intentionally conservative: any unrecognised
  //  legacy string returns UNKNOWN rather than guessing.
  // ------------------------------------------------------------

  var _LEGACY_MAP = Object.create(null);
  // From iq.scoreSource :
  _LEGACY_MAP['heuristic']                     = SCORE_STATUS.HEURISTIC;
  _LEGACY_MAP['calibrated']                    = SCORE_STATUS.CALIBRATED;
  _LEGACY_MAP['calibrated_unavailable']        = SCORE_STATUS.BLOCKED_CALIBRATED_UNAVAILABLE;
  // From iq._lastScoreSourceUsed :
  _LEGACY_MAP['heuristic_unavailable']         = SCORE_STATUS.BLOCKED_HEURISTIC_UNAVAILABLE;
  _LEGACY_MAP['calibrated_legacy']             = SCORE_STATUS.CALIBRATED_LEGACY;
  _LEGACY_MAP['heuristic_legacy']              = SCORE_STATUS.HEURISTIC_LEGACY;
  _LEGACY_MAP['score_legacy']                  = SCORE_STATUS.SCORE_LEGACY;
  // From iq._lastQRSource :
  _LEGACY_MAP['calibrated_unavailable_strict'] = SCORE_STATUS.BLOCKED_CALIBRATED_UNAVAILABLE;
  _LEGACY_MAP['r_unavailable']                 = SCORE_STATUS.BLOCKED_R_UNAVAILABLE;
  _LEGACY_MAP['calibrated_strict']             = SCORE_STATUS.CALIBRATED;
  _LEGACY_MAP['heuristic_fallback']            = SCORE_STATUS.HEURISTIC;
  // GPT11-P1.1 (round-13 GPT-5.5 audit, 2026-05-08) — technicalCap
  // legacy tags. _pickRScore writes 'calibrated+technicalCap' /
  // 'calibrated+technicalCap_strict' when the cell is calibrated AND
  // technicalCap.factor < 1. Without these mappings, fromLegacyString
  // returned UNKNOWN, which _tagSrcAndStatus → setCleanScoreStatus
  // wrote over the legitimate 'calibrated' status, dropping
  // provenance information for clinical traceability.
  _LEGACY_MAP['calibrated+technicalCap']        = SCORE_STATUS.CALIBRATED_TECHNICAL_CAP;
  _LEGACY_MAP['calibrated+technicalCap_strict'] = SCORE_STATUS.CALIBRATED_TECHNICAL_CAP;
  _LEGACY_MAP['calibrated_raw_strict']          = SCORE_STATUS.CALIBRATED; // raw R but Q diagnostic
  _LEGACY_MAP['rOverride']                     = SCORE_STATUS.UNKNOWN; // explicit override, status indeterminate
  // From iq._calibratedFallback :
  _LEGACY_MAP['no_per_stim_model']             = SCORE_STATUS.BLOCKED_NO_PER_STIM_MODEL;
  _LEGACY_MAP['no_model']                      = SCORE_STATUS.BLOCKED_NO_MODEL;
  _LEGACY_MAP['global']                        = SCORE_STATUS.CALIBRATED_GLOBAL_FALLBACK;

  function fromLegacyString(s) {
    if (typeof s !== 'string' || s.length === 0) return SCORE_STATUS.UNKNOWN;
    if (_ALL_VALUES[s] === true) return s;        // already an enum value
    var mapped = _LEGACY_MAP[s];
    return mapped || SCORE_STATUS.UNKNOWN;
  }

  // ------------------------------------------------------------
  //  Severity-monotone setter (audit GPT-5.5 Pro 2026-05-06, G-P0.1)
  // ------------------------------------------------------------
  //  GPT-5.5 audit S1-01: imageQuality.js used to assign
  //  `iq.scoreStatus = HEURISTIC` unconditionally early in the
  //  pipeline, then later branches tried to "preserve" the more
  //  specific BLOCKED_OBSERVER_FAILED / BLOCKED_DEGENERATE statuses
  //  — but those had already been overwritten. Result: a renderer
  //  mismatch or observer failure could surface as plain HEURISTIC
  //  in the UI, exactly the silent-substitution path the audit
  //  was meant to eliminate.
  //
  //  This helper enforces severity monotonicity at every write site.
  //  A status is only written if its severity is HIGHER than the one
  //  already on the iq object — i.e. blocked > legacy > fallback >
  //  clean. Use in place of direct iq.scoreStatus = X assignments
  //  in any code path that runs after the upstream may have flagged
  //  a more specific failure.
  //
  //  Returns the resulting status (whether it was changed or not).
  // ------------------------------------------------------------

  function setScoreStatusIfMoreSevere(iq, candidate) {
    if (!iq) return candidate;
    var current = (typeof iq.scoreStatus === 'string') ? iq.scoreStatus : null;
    if (!current || !_ALL_VALUES[current]) {
      // No prior status (or invalid) — accept candidate.
      iq.scoreStatus = candidate;
      return candidate;
    }
    if (severity(candidate) > severity(current)) {
      iq.scoreStatus = candidate;
      return candidate;
    }
    // Current is at least as severe as candidate — leave it alone.
    return current;
  }

  // Inverse helper: force the status to a given value, even if a more
  // severe one is currently set. Use SPARINGLY — only at well-defined
  // transition points (e.g. when a confirmed CALIBRATED computation
  // succeeded and you have evidence it overrides any earlier transient
  // BLOCKED_*). Most call sites should prefer setScoreStatusIfMoreSevere.
  function setScoreStatusForce(iq, next) {
    if (!iq) return next;
    iq.scoreStatus = next;
    return next;
  }

  // ------------------------------------------------------------
  //  GPT8-P1.1 (round-10 GPT-5.5 audit, 2026-05-08) — clean→clean
  //  transition helper.
  //
  //  Round 10 reproduced live :
  //    score = 99.93, scoreSource = 'calibrated', scoreCalibrated finite,
  //    scoreStatus = 'heuristic'   ← contradiction
  //
  //  Cause : applyReadabilityWeights() stamps HEURISTIC at the start
  //  (severity 10) and tries to upgrade to CALIBRATED (severity 0) at
  //  the end via setScoreStatusIfMoreSevere. The monotone helper
  //  refuses the transition because severity(CALIBRATED) <
  //  severity(HEURISTIC).
  //
  //  setCleanScoreStatus solves the clean→clean case without breaking
  //  the blocked-preservation contract :
  //    • if current is blocked_*  → leave it (severity ≥ 50)
  //    • if current is a fallback (CALIBRATED_GLOBAL_FALLBACK,
  //      CALIBRATION_DISABLED, etc.) → leave it (severity 10–32)
  //    • if current is HEURISTIC (a provisional clean status set
  //      before the calibrated branch ran) → upgrade to next
  //    • if current is missing/invalid → write next
  //  Use this at the well-defined transition point where you have
  //  a confirmed clean status (CALIBRATED, HEURISTIC) to write.
  // ------------------------------------------------------------
  function setCleanScoreStatus(iq, next) {
    if (!iq) return next;
    // GPT11-P1.1 (round-13 GPT-5.5 audit, 2026-05-08) — refuse
    // UNKNOWN as a downgrade target. fromLegacyString returns UNKNOWN
    // when a tag isn't mapped (round 13 reproduced this with
    // 'calibrated+technicalCap'), and setCleanScoreStatus used to
    // accept UNKNOWN over a CALIBRATED status. Even after extending
    // _LEGACY_MAP, defending here prevents future legacy-tag drift.
    if (next === SCORE_STATUS.UNKNOWN || next === 'unknown') {
      return iq.scoreStatus;
    }
    var current = (typeof iq.scoreStatus === 'string') ? iq.scoreStatus : null;
    if (!current || !_ALL_VALUES[current]) {
      iq.scoreStatus = next;
      return next;
    }
    // Block transitions FROM a blocked status — never downgrade a
    // blocked_* to a clean status.
    if (isBlocked(current)) return current;
    // Preserve true fallback / legacy markers : these encode that
    // some non-canonical path produced a number, and the surgeon
    // needs to see that signal.  HEURISTIC alone is NOT in this
    // bucket — it's the provisional clean status that
    // applyReadabilityWeights writes at the start, and that the
    // calibrated branch is allowed to upgrade. (The legacy
    // isFallback() helper lumps HEURISTIC with CALIBRATED_GLOBAL_
    // FALLBACK et al. for severity ranking ; here we only protect
    // the genuine fallback codes.)
    if (current === SCORE_STATUS.CALIBRATED_GLOBAL_FALLBACK) return current;
    if (current === SCORE_STATUS.CALIBRATED_LEGACY)         return current;
    if (current === SCORE_STATUS.HEURISTIC_LEGACY)          return current;
    if (current === SCORE_STATUS.SCORE_LEGACY)              return current;
    // Otherwise (HEURISTIC, CALIBRATED, _LEGACY etc.) → write next.
    iq.scoreStatus = next;
    return next;
  }

  // ------------------------------------------------------------
  //  GPT9-P0.1 (round-11 GPT-5.5 audit, 2026-05-08) — single source
  //  of truth for the FINAL R-score on the 0..100 scale.
  //
  //  Round 11 reproduced live :
  //    iq.scoreCalibrated  = 90     (raw model output)
  //    iq.technicalCap.factor = 0.5 (artefact / contrast / margin penalty)
  //    iq.score            = 45     (post-cap, pipeline definition)
  //    iq.R_final          = 45     (alias used downstream)
  //  But Reading-TF chart, VA_AIOLSCI curve and `_pickRScore` were
  //  reading `iq.scoreCalibrated` directly (90), so a cell penalised
  //  for poor optics quality looked like 0.90 readability instead of
  //  the clinically-correct 0.45.
  //
  //  The pipeline contract (imageQuality.js calibrated-success branch)
  //  is :
  //    var calFinal = iq.scoreCalibrated * iq.technicalCap.factor;
  //    iq.score = clamp(calFinal, 0, 100);
  //    iq.scoreSource = ok ? 'calibrated' : 'calibrated+technicalCap';
  //  ...later...
  //    iq.R_final = iq.score;
  //
  //  getFinalRScore centralises the read so every consumer (charts,
  //  TF sweeps, exports, Q-score) sees the same R. Behaviour :
  //    • blocked / metaError / calibrationEligible:false → NaN
  //    • mode 'calibrated' :
  //        - iq.scoreCalibrated must be finite, OR NaN.
  //        - if iq.score is finite AND iq.scoreSource starts with
  //          'calibrated' → return iq.score (already capped) ;
  //        - else compute scoreCalibrated × (technicalCap.factor || 1)
  //          and clamp to [0, 100].
  //    • mode 'heuristic' : prefer iq.scoreHeuristic, fall back to
  //      iq.score.
  //    • else : NaN.
  // ------------------------------------------------------------
  function getFinalRScore(iq, scoreSource) {
    if (!iq) return NaN;
    if (typeof iq.scoreStatus === 'string' && /^blocked_/.test(iq.scoreStatus)) return NaN;
    if (iq.calibrationEligible === false) return NaN;
    if (iq.metaError) return NaN;

    if (scoreSource === 'calibrated') {
      if (!Number.isFinite(iq.scoreCalibrated)) return NaN;
      // Pipeline already produced the post-cap final ? Trust it.
      if (typeof iq.scoreSource === 'string'
          && iq.scoreSource.indexOf('calibrated') === 0
          && Number.isFinite(iq.score)) {
        return iq.score;
      }
      // Otherwise, compute locally with the same formula.
      var f = (iq.technicalCap && Number.isFinite(iq.technicalCap.factor))
        ? iq.technicalCap.factor : 1;
      var v = iq.scoreCalibrated * f;
      if (v < 0)   v = 0;
      if (v > 100) v = 100;
      return v;
    }

    if (scoreSource === 'heuristic') {
      if (Number.isFinite(iq.scoreHeuristic)) return iq.scoreHeuristic;
      if (Number.isFinite(iq.score))          return iq.score;
      return NaN;
    }

    // Unknown / missing source → fall back to the pipeline's
    // chosen iq.score if it exists.
    if (Number.isFinite(iq.score)) return iq.score;
    return NaN;
  }

  // ------------------------------------------------------------
  //  GPT8-P0.1 (round-10 GPT-5.5 audit, 2026-05-08) — fail-closed
  //  resolution of the active optics config.
  //
  //  The round-9 fix replaced `APP.runtimeConfig || APP.appState.cfg`
  //  with a 5-location `||` chain. Round 10 reproduced that this
  //  still picks the FIRST TRUTHY object even if it is empty or
  //  obsolete. Live reproduction :
  //    APP.appState.cfg = {}
  //    APP.appState.optotype.cfg.polyEnabled = true
  //    → _appCfg = {} (empty, no polyEnabled)
  //    → iq.polyEnabled = false (!{}.polyEnabled === true)
  //    → poly-on-mono guard fail-open → score 99.93
  //
  //  resolveActiveOpticsConfig(app) :
  //    • collects EVERY known config store ;
  //    • keeps only those with `typeof polyEnabled === 'boolean'` ;
  //    • returns { polyEnabled, conflict, sources } where
  //        - polyEnabled = true  if any keeper has polyEnabled=true ;
  //        - conflict    = true  if both true and false coexist ;
  //        - polyEnabled = null  if none of the keepers carries it.
  //  In case of conflict, the caller should treat the IQ as poly AND
  //  block the score with BLOCKED_UNVALIDATED_OPTICS_MODE — the only
  //  fail-closed answer when the runtime config is ambiguous.
  // ------------------------------------------------------------
  function resolveActiveOpticsConfig(app) {
    var result = { polyEnabled: null, conflict: false, sources: [] };
    if (!app) return result;
    var st = app.appState || null;
    var candidates = [
      { tag: 'runtimeConfig',    cfg: app.runtimeConfig },
      { tag: 'appState.cfg',     cfg: st && st.cfg },
      { tag: 'optotype.cfg',     cfg: st && st.optotype  && st.optotype.cfg },
      { tag: 'tf.cfg',           cfg: st && st.tf        && st.tf.cfg },
      { tag: 'psfMatrix.cfg',    cfg: st && st.psfMatrix && st.psfMatrix.cfg }
    ];
    var explicit = [];
    for (var i = 0; i < candidates.length; i++) {
      var c = candidates[i];
      if (c.cfg && typeof c.cfg.polyEnabled === 'boolean') {
        explicit.push(c);
      }
    }
    if (!explicit.length) return result;
    var anyPoly = false, anyMono = false;
    for (var j = 0; j < explicit.length; j++) {
      if (explicit[j].cfg.polyEnabled === true)  anyPoly = true;
      if (explicit[j].cfg.polyEnabled === false) anyMono = true;
      result.sources.push(explicit[j].tag);
    }
    if (anyPoly && anyMono) {
      // Ambiguous — fail closed (treat as poly so the mono model is
      // refused by the downstream guard).
      result.polyEnabled = true;
      result.conflict    = true;
    } else {
      result.polyEnabled = anyPoly;
      result.conflict    = false;
    }
    return result;
  }

  // ------------------------------------------------------------
  //  GPT3-P0.2 (round-5 GPT-5.5 audit, 2026-05-07) — output invariant
  //
  //  The taxonomy contract states that any `blocked_*` status MUST
  //  correspond to `NaN` numeric outputs (score, scoreHeuristic, etc.).
  //  GPT round-5 reproduced live a violation : an iq with
  //  scoreStatus = blocked_observer_failed could still carry score =
  //  90.36 and scoreHeuristic = 90.36, because individual emitters
  //  stamped the status without nulling the numeric fields.
  //
  //  enforceBlockedScoreInvariant scans an iq and forces every numeric
  //  score to NaN when the status is blocked OR when calibrationEligible
  //  is explicitly false OR when metaError is set. Idempotent — safe to
  //  call multiple times.
  //
  //  This is a CORRECTNESS contract enforcer, not a UX hint. It must be
  //  invoked at the END of every iq-producing function (computeConvolved
  //  ImageQuality, _pickRScore, predictCalibratedScore guards, etc.) so
  //  the contradiction "blocked status + finite score" can never reach
  //  the surgeon's eyes or the CSV export.
  // ------------------------------------------------------------

  function enforceBlockedScoreInvariant(iq) {
    if (!iq || typeof iq !== 'object') return iq;
    var blockedString = typeof iq.scoreStatus === 'string'
                     && /^blocked_/.test(iq.scoreStatus);
    if (!blockedString
        && iq.calibrationEligible !== false
        && !iq.metaError) {
      return iq;  // not blocked — leave numeric fields alone
    }
    // GPT4-P1.7 (round-6 GPT-5.5 audit, 2026-05-07) — when the
    // invariant fires because of calibrationEligible/metaError but
    // the existing scoreStatus is still a "clean" or "fallback" tag
    // (heuristic, calibrated, etc.), upgrade it to a blocked_*
    // status. Otherwise the iq carries contradictory provenance :
    // numeric fields are NaN but scoreStatus says "heuristic", which
    // breaks UX badge logic and severity-based sorting.
    if (!blockedString) {
      // Map metaError to a specific blocked_* when possible ; fall
      // back to BLOCKED_DEGENERATE for the generic ineligibility case.
      var nextBlocked = SCORE_STATUS.BLOCKED_DEGENERATE;
      if (typeof iq.metaError === 'string') {
        if (/observer|template/i.test(iq.metaError))     nextBlocked = SCORE_STATUS.BLOCKED_OBSERVER_FAILED;
        else if (/renderer|mismatch/i.test(iq.metaError)) nextBlocked = SCORE_STATUS.BLOCKED_RENDERER_MISMATCH;
        else if (/psf.*nan|partial.*cover/i.test(iq.metaError)) nextBlocked = SCORE_STATUS.BLOCKED_PSF_PARTIAL_COVERAGE;
        else if (/timeout/i.test(iq.metaError))           nextBlocked = SCORE_STATUS.BLOCKED_TIMEOUT;
        else if (/nChoices|degenerate/i.test(iq.metaError)) nextBlocked = SCORE_STATUS.BLOCKED_DEGENERATE;
      }
      iq.scoreStatus = nextBlocked;
    }
    // Force every numeric score field to NaN. This is the
    // "blocked_* => value MUST be NaN" enforcement.
    //
    // GPT4-P0.1 (round-6 GPT-5.5 audit, 2026-05-07) — assign NaN
    // explicitly even when the field doesn't yet exist on the iq
    // object, so consumer code that reads iq.score with the
    // expectation of a finite number sees an explicit NaN rather
    // than `undefined`. The audit's reproduction expected
    // `Number.isNaN(iq.score) === true` — `undefined` would have
    // failed that contract.
    //
    // The CORE_BLOCKED_FIELDS list is the surface every clinical
    // consumer reads (matrix UI, CSV, Reading-TF chart, iqInspector).
    // We force NaN on these regardless of prior existence. Secondary
    // diagnostic fields are NaN-ified only if they were already
    // finite (preserves the "no inventing fields" principle).
    //
    // 2026-05-11 (Phase RQ-P0-01 — audit Round 16 P0-01) — STRICT INVARIANT.
    //
    // The Round 15 RQ-A exception (CAL_ONLY family preserved score /
    // scoreHeuristic / R_final / Q) was identified as a CONTRACT
    // VIOLATION : the taxonomy says `blocked_*` ⇒ score MUST be NaN,
    // but my exception left a finite score under `blocked_no_model`,
    // `blocked_no_per_stim_model`, etc. — exactly the kind of
    // self-inconsistency the audit's reproduction caught.
    //
    // New rule : every status starting with `blocked_` nullifies all
    // clinical numeric fields, without exception.
    //
    // For the "calibrated unavailable but heuristic available" case,
    // applyReadabilityWeights now uses the non-blocked status
    // `CALIBRATED_UNAVAILABLE_HEURISTIC_FALLBACK` (RQ-O, severity 25).
    // That status does NOT start with `blocked_`, so this invariant
    // doesn't fire on it — the score stays finite. The taxonomy is
    // now self-consistent.
    var CORE_BLOCKED_FIELDS = [
      'score', 'scoreHeuristic', 'scoreCalibrated', 'R_final', 'Q'
    ];
    for (var c = 0; c < CORE_BLOCKED_FIELDS.length; c++) {
      iq[CORE_BLOCKED_FIELDS[c]] = NaN;
    }
    // RQ-P0-01 — secondary fields also strictly nullified for every blocked_*.
    var SECONDARY_FIELDS = [
      'qualityScore', 'qualityScoreHeuristic', 'qualityScoreCalibrated',
      'recognitionScore', 'lineCriterionScore',
      // GPT9-P2.1 (round-11 GPT-5.5 audit, 2026-05-08) — extend the
      // invariant to legacy / debug numeric fields that were still
      // consumed by iqInspector (`Line ≥k/n`, `Legacy score`) and
      // the Reading-TF raw recognition trace.
      'qualityScoreUncapped',
      'scoreWeightedLegacy', 'scoreLegacy',
      'lineScoreKofN', 'lineScore3of5',
      'scoreProb', 'pTrue',
      'loss'
    ];
    for (var i = 0; i < SECONDARY_FIELDS.length; i++) {
      var k = SECONDARY_FIELDS[i];
      if (Object.prototype.hasOwnProperty.call(iq, k)
          && Number.isFinite(iq[k])) {
        iq[k] = NaN;
      }
    }
    // Mark explicitly so consumers can audit who applied the invariant.
    iq._blockedInvariantApplied = true;
    return iq;
  }

  // ------------------------------------------------------------
  //  Convenience: derive a status from an iq object using the
  //  legacy fields, in the priority order :
  //     iq.scoreStatus  >  iq._lastQRSource  >  iq._calibratedFallback
  //                     >  iq._lastScoreSourceUsed  >  iq.scoreSource
  //  Returns UNKNOWN if none are set.
  // ------------------------------------------------------------

  function deriveFromIq(iq) {
    if (!iq || typeof iq !== 'object') return SCORE_STATUS.UNKNOWN;
    if (typeof iq.scoreStatus === 'string' && _ALL_VALUES[iq.scoreStatus] === true) {
      return iq.scoreStatus;
    }
    var candidates = [
      iq._lastQRSource,
      iq._calibratedFallback,
      iq._lastScoreSourceUsed,
      iq.scoreSource
    ];
    for (var i = 0; i < candidates.length; i++) {
      var c = candidates[i];
      if (typeof c === 'string' && c.length > 0) {
        var mapped = fromLegacyString(c);
        if (mapped !== SCORE_STATUS.UNKNOWN) return mapped;
      }
    }
    return SCORE_STATUS.UNKNOWN;
  }

  // ------------------------------------------------------------
  //  Self-check (dev-only, runs once at load)
  // ------------------------------------------------------------
  //  Validates that every enum value has a severity AND a label.
  //  If any are missing, log a single console.warn — never throw.
  // ------------------------------------------------------------

  (function _selfCheck() {
    try {
      var missing = [];
      Object.keys(SCORE_STATUS).forEach(function (k) {
        var v = SCORE_STATUS[k];
        if (typeof _SEVERITY[v] !== 'number') missing.push(v + ' [severity]');
        if (typeof _LABELS_EN[v] !== 'string') missing.push(v + ' [label_en]');
        if (typeof _LABELS_FR[v] !== 'string') missing.push(v + ' [label_fr]');
      });
      if (missing.length > 0 && typeof console !== 'undefined' && console.warn) {
        console.warn('[scoreStatus] missing entries:', missing.join(', '));
      }
    } catch (e) { /* ignore */ }
  })();

  // ------------------------------------------------------------
  //  Badge styling
  // ------------------------------------------------------------
  //  Returns a uniform { glyph, color, bgColor, ringColor, isBlocked,
  //  isFallback, tooltip } object that any UI surface (canvas matrix,
  //  HTML inspector, Reading-TF chart legend) can consume so styling
  //  stays consistent. The clinician sees the same colour-coded badge
  //  in every place a score is shown.
  //
  //  Colour palette (Tailwind-ish, keep saturation moderate so the
  //  numbers below the badge stay readable on white):
  //    Tier 1 CALIBRATED                  emerald  #15803d / #d1fae5
  //    Tier 2 HEURISTIC                   amber    #b45309 / #fef3c7
  //           CALIBRATED_GLOBAL_FALLBACK  amber    same
  //    Tier 3 BLOCKED_*                   slate    #6b7280 / #f3f4f6
  //                                       (the cell shows "—" not a number)
  //    Tier 4 *_LEGACY                    violet   #6d28d9 / #ede9fe
  //                                       (deprecated path — surface visibly)
  //    Tier 5 UNKNOWN                     gray     #9ca3af / #f9fafb
  //
  //  Glyphs are single-char so they fit in a 12 px badge corner.
  //    ●  calibrated (filled disk = "trust")
  //    ◐  fallback   (half-filled = "partial")
  //    ✕  blocked    (cross         = "no value")
  //    L  legacy     (letter        = "deprecated path")
  //    ?  unknown
  // ------------------------------------------------------------

  function badgeStyle(status, lang) {
    var s = (typeof status === 'string' && _ALL_VALUES[status] === true)
            ? status
            : SCORE_STATUS.UNKNOWN;
    var tooltip = label(s, lang || 'en');
    // GPT16-P2.1 (round-18 GPT-5.5 audit, 2026-05-08) — distinct
    // visual for CALIBRATED_TECHNICAL_CAP. Round 18 flagged that
    // the round-13/17 status was rendered identically to plain
    // CALIBRATED in the matrix badge, hiding the technical cap from
    // the surgeon in compact views. We give it a half-filled glyph
    // (◑) and an amber ring, while keeping the green base so the
    // surgeon still sees "calibrated trust".
    if (s === SCORE_STATUS.CALIBRATED_TECHNICAL_CAP) {
      return {
        glyph: '◑', color: '#15803d', bgColor: '#fef3c7', ringColor: '#fcd34d',
        isBlocked: false, isFallback: false, isLegacy: false,
        isTechnicalCap: true,
        tooltip: tooltip
      };
    }
    if (isCalibrated(s) && s !== SCORE_STATUS.CALIBRATED_GLOBAL_FALLBACK
                       && s !== SCORE_STATUS.CALIBRATED_LEGACY) {
      return {
        glyph: '●', color: '#15803d', bgColor: '#d1fae5', ringColor: '#86efac',
        isBlocked: false, isFallback: false, isLegacy: false,
        tooltip: tooltip
      };
    }
    if (s === SCORE_STATUS.HEURISTIC || s === SCORE_STATUS.CALIBRATED_GLOBAL_FALLBACK) {
      return {
        glyph: '◐', color: '#b45309', bgColor: '#fef3c7', ringColor: '#fcd34d',
        isBlocked: false, isFallback: true, isLegacy: false,
        tooltip: tooltip
      };
    }
    if (isBlocked(s)) {
      return {
        glyph: '✕', color: '#374151', bgColor: '#f3f4f6', ringColor: '#9ca3af',
        isBlocked: true, isFallback: false, isLegacy: false,
        tooltip: tooltip
      };
    }
    if (isLegacy(s)) {
      return {
        glyph: 'L', color: '#6d28d9', bgColor: '#ede9fe', ringColor: '#c4b5fd',
        isBlocked: false, isFallback: true, isLegacy: true,
        tooltip: tooltip
      };
    }
    // UNKNOWN
    return {
      glyph: '?', color: '#6b7280', bgColor: '#f9fafb', ringColor: '#d1d5db',
      isBlocked: false, isFallback: false, isLegacy: false,
      tooltip: tooltip
    };
  }

  // ------------------------------------------------------------
  //  HTML badge rendering (DOM-safe)
  // ------------------------------------------------------------
  //  Returns a small <span> element ready to insert next to a score.
  //  Used by iqInspector and any HTML tooltip. For canvas-rendered
  //  matrix cells, callers should read badgeStyle() directly and
  //  draw with ctx.fillText.
  //
  //  Output is intentionally minimal HTML (single span with inline
  //  style) so it works in every UI surface without depending on
  //  external CSS classes.
  // ------------------------------------------------------------

  function renderHtmlBadge(status, opts) {
    opts = opts || {};
    var st = badgeStyle(status, opts.lang);
    var span;
    if (typeof document !== 'undefined') {
      span = document.createElement('span');
    } else {
      // Fallback : when called outside a browser, return a plain string.
      return '[' + st.glyph + ' ' + st.tooltip + ']';
    }
    span.textContent = opts.compact ? st.glyph : (st.glyph + ' ' + st.tooltip);
    span.title = st.tooltip;
    span.setAttribute('data-score-status', status);
    span.style.cssText = [
      'display:inline-block',
      'padding:1px 6px',
      'border-radius:3px',
      'font-size:0.78em',
      'font-weight:600',
      'line-height:1.4',
      'background:' + st.bgColor,
      'color:' + st.color,
      'border:1px solid ' + st.ringColor,
      'vertical-align:middle',
      'white-space:nowrap'
    ].join(';');
    return span;
  }

  // ------------------------------------------------------------
  //  Public API (global)
  // ------------------------------------------------------------

  var api = {
    SCORE_STATUS:        SCORE_STATUS,
    isValid:             isValid,
    isBlocked:           isBlocked,
    isCalibrated:        isCalibrated,
    isHeuristic:         isHeuristic,
    isFallback:          isFallback,
    isLegacy:            isLegacy,
    severity:            severity,
    label:               label,
    fromLegacyString:           fromLegacyString,
    deriveFromIq:               deriveFromIq,
    badgeStyle:                 badgeStyle,
    renderHtmlBadge:            renderHtmlBadge,
    setScoreStatusIfMoreSevere:    setScoreStatusIfMoreSevere,
    setScoreStatusForce:           setScoreStatusForce,
    setCleanScoreStatus:           setCleanScoreStatus,
    resolveActiveOpticsConfig:     resolveActiveOpticsConfig,
    getFinalRScore:                getFinalRScore,
    enforceBlockedScoreInvariant:  enforceBlockedScoreInvariant
  };

  if (typeof window !== 'undefined') {
    window.SCORE_STATUS       = SCORE_STATUS;
    window.scoreStatusHelpers = api;
  }
  if (typeof globalThis !== 'undefined') {
    globalThis.SCORE_STATUS       = SCORE_STATUS;
    globalThis.scoreStatusHelpers = api;
  }
})();
