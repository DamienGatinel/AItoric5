// src/metrics/throughFocusReadability.js
//
// Extrait de src/app-monolith.js sans modification de code.
// 5 fonctions, refs APP=0, DOM=0.
//
// Liste : _interpCurveAt, _trapezoidalAUC, _dofAboveThreshold, _makeVergenceList, computeThroughFocusReadability

// ============================================================
//  6E — THROUGH-FOCUS READABILITY CURVE
// ------------------------------------------------------------
//  Sweep the object vergence (e.g. 0 → −3 D), compute a readability
//  score at each step, and derive useful summary metrics:
//    far / intermediate / near scores, AUC over the sweep, and the
//    "depth of readable focus" = total dioptric range where score ≥ 70.
//  This is closer to the clinical question for EDOF / multifocal
//  IOLs than a single on-axis score.
// ============================================================

/** Linear interpolation of a {L, score} curve at target vergence vT. */
function _interpCurveAt(curve, vT) {
  if (!curve || !curve.length) return NaN;
  if (curve.length === 1) return curve[0].score;
  // Sort a copy by L ascending
  var arr = curve.slice().sort(function(a, b) { return a.L - b.L; });
  if (vT <= arr[0].L) return arr[0].score;
  if (vT >= arr[arr.length - 1].L) return arr[arr.length - 1].score;
  for (var i = 1; i < arr.length; i++) {
    if (arr[i].L >= vT) {
      var a = arr[i - 1], b = arr[i];
      var t = (vT - a.L) / (b.L - a.L);
      if (!Number.isFinite(a.score) || !Number.isFinite(b.score)) return NaN;
      return a.score * (1 - t) + b.score * t;
    }
  }
  return arr[arr.length - 1].score;
}

/** Trapezoidal integral of score over L. Returns score·D units. */
function _trapezoidalAUC(curve) {
  if (!curve || curve.length < 2) return NaN;
  var arr = curve.slice().sort(function(a, b) { return a.L - b.L; });
  var s = 0;
  for (var i = 1; i < arr.length; i++) {
    var a = arr[i - 1], b = arr[i];
    if (!Number.isFinite(a.score) || !Number.isFinite(b.score)) continue;
    s += 0.5 * (a.score + b.score) * (b.L - a.L);
  }
  return s;
}

/**
 * Total dioptric range over which the interpolated score ≥ threshold.
 * This finds all root-crossings of (score − threshold) = 0 and sums
 * the widths of the above-threshold segments — robust to multi-lobe
 * curves that EDOF / multifocal IOLs produce.
 */
function _dofAboveThreshold(curve, threshold) {
  if (!curve || curve.length < 2) return 0;
  var arr = curve.slice().sort(function(a, b) { return a.L - b.L; });
  var total = 0;
  for (var i = 1; i < arr.length; i++) {
    var a = arr[i - 1], b = arr[i];
    if (!Number.isFinite(a.score) || !Number.isFinite(b.score)) continue;
    var da = a.score - threshold;
    var db = b.score - threshold;
    var L0 = a.L, L1 = b.L;
    var aboveA = da >= 0, aboveB = db >= 0;
    if (aboveA && aboveB) { total += (L1 - L0); continue; }
    if (!aboveA && !aboveB) continue;
    // Crossing inside segment
    var frac = da / (da - db); // linear root
    if (aboveA) total += (L0 + frac * (L1 - L0) - L0);
    else total += (L1 - (L0 + frac * (L1 - L0)));
  }
  return total;
}

/**
 * Build an equidistant vergence sequence from [min, max] with given step.
 * Always includes both endpoints.
 */
function _makeVergenceList(vMin, vMax, stepD) {
  stepD = Math.max(1e-3, Math.abs(stepD || 0.2));
  var lo = Math.min(vMin, vMax), hi = Math.max(vMin, vMax);
  var out = [];
  for (var v = lo; v <= hi + 1e-9; v += stepD) out.push(+v.toFixed(4));
  if (out[out.length - 1] < hi - 1e-9) out.push(hi);
  return out;
}

/**
 * Compute a through-focus readability curve.
 *
 * @param {{
 *   psfProvider: function(number): Float64Array,  // L → PSF (m×m)
 *   m: number,
 *   cfg: {fEye:number,logmar:number},
 *   dxRetMm: number,
 *   stimulusKind?: string,   // default 'sloan'
 *   letter?: string,         // default 'E'
 *   vergenceMin?: number,    // default -3
 *   vergenceMax?: number,    // default 0
 *   stepD?: number,          // default 0.2
 *   vergences?: number[],    // explicit list overrides range/step
 *   dofThreshold?: number    // default 70
 * }} spec
 * @returns {{
 *   curve: Array<{L:number,score:number,iq:object|null}>,
 *   farScore:number, interScore:number, nearScore:number,
 *   peakScore:number, peakVergence:number,
 *   AUC:number, DoF:number, dofThreshold:number
 * }|null}
 */
function computeThroughFocusReadability(spec) {
  if (!spec || typeof spec.psfProvider !== 'function') return null;
  var m = spec.m, cfg = spec.cfg, dxRetMm = spec.dxRetMm;
  if (!m || !cfg || !Number.isFinite(dxRetMm)) return null;

  var stimulusKind = spec.stimulusKind || 'sloan';
  var letter = normalizedSloanLetter(spec.letter || 'C');
  var dofThreshold = Number.isFinite(spec.dofThreshold) ? spec.dofThreshold : 70;

  var vList = (spec.vergences && spec.vergences.length)
    ? spec.vergences.slice()
    : _makeVergenceList(
        Number.isFinite(spec.vergenceMin) ? spec.vergenceMin : -3,
        Number.isFinite(spec.vergenceMax) ? spec.vergenceMax :  0,
        Number.isFinite(spec.stepD)       ? spec.stepD       :  0.2
      );

  // GPT11-P2.1 (round-13 GPT-5.5 audit, 2026-05-08) — return a
  // structured blocked object instead of null when the initial
  // stimulus render fails. Round 13 flagged that consumers can't
  // distinguish "no curve" from "blocked curve" when the function
  // returns null.
  var _SS_tfReturn = (typeof window !== 'undefined') ? window.SCORE_STATUS
    : (typeof globalThis !== 'undefined') ? globalThis.SCORE_STATUS : null;
  var _BLK_OBS_tfReturn = (_SS_tfReturn && _SS_tfReturn.BLOCKED_OBSERVER_FAILED)
    || 'blocked_observer_failed';
  function _blockedTfResult(reason) {
    return {
      curve: [{ L: NaN, score: NaN,
                iq: { scoreStatus: _BLK_OBS_tfReturn, metaError: reason, score: NaN } }],
      farScore: NaN, interScore: NaN, nearScore: NaN,
      peakScore: NaN, peakVergence: NaN,
      AUC: NaN, DoF: NaN,
      dofThreshold: dofThreshold,
      stimulusKind: stimulusKind, letter: letter,
      scoreStatus: _BLK_OBS_tfReturn,
      metaError: reason
    };
  }

  // Render stimulus once — it does not depend on L.
  var stim;
  try {
    stim = renderPreviewStimulus(stimulusKind, dxRetMm, cfg.fEye, cfg.logmar, { letter: letter });
  } catch (eRender) {
    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[TF/computeThroughFocusReadability] renderPreviewStimulus threw : ' + eRender.message);
    }
    return _blockedTfResult('render_stimulus_threw: ' + eRender.message);
  }
  if (!stim) return _blockedTfResult('render_stimulus_failed');

  var curve = [];
  var peakScore = -Infinity, peakVergence = NaN;

  // GPT10-P2.1 (round-12 GPT-5.5 audit, 2026-05-08) — per-cell
  // exception recovery. Round 12 flagged that a throw inside
  // psfProvider / convolvePreviewStimulus / computeConvolvedImageQuality
  // would abort the entire TF sweep instead of emitting a structured
  // blocked row for that cell. We now wrap each cell so the curve
  // survives partial failures, with a `metaError` and
  // `BLOCKED_OBSERVER_FAILED` status on the offending point.
  var _SS_tf = (typeof window !== 'undefined') ? window.SCORE_STATUS
    : (typeof globalThis !== 'undefined') ? globalThis.SCORE_STATUS : null;
  var _BLOCKED_OBSERVER = (_SS_tf && _SS_tf.BLOCKED_OBSERVER_FAILED) || 'blocked_observer_failed';
  var _BLOCKED_DEGEN    = (_SS_tf && _SS_tf.BLOCKED_DEGENERATE)     || 'blocked_degenerate';
  for (var i = 0; i < vList.length; i++) {
    var L = vList[i];
    var psf;
    try {
      psf = spec.psfProvider(L);
    } catch (ePsf) {
      curve.push({
        L: L, score: NaN,
        iq: { scoreStatus: _BLOCKED_OBSERVER, metaError: 'psf_provider_threw: ' + ePsf.message, score: NaN }
      });
      continue;
    }
    if (!psf) {
      // GPT11-P2.1 (round-13 GPT-5.5 audit, 2026-05-08) — emit a
      // structured iq instead of null so consumers can distinguish
      // "no PSF available at this vergence" from "no curve".
      curve.push({
        L: L, score: NaN,
        iq: { scoreStatus: _BLOCKED_OBSERVER,
              metaError: 'psf_unavailable_at_vergence',
              score: NaN }
      });
      continue;
    }
    var conv, iq, s;
    try {
      conv = convolvePreviewStimulus(stim, psf, m, undefined, stimulusKind);
      iq   = computeConvolvedImageQuality(stim, conv, isNightLikeStimulus(stimulusKind) ? 'night' : 'letters');
      s    = (iq && Number.isFinite(iq.score)) ? iq.score : NaN;
    } catch (eCell) {
      if (typeof console !== 'undefined' && console.warn) {
        if (!computeThroughFocusReadability._warnedSlowCells) computeThroughFocusReadability._warnedSlowCells = 0;
        if (computeThroughFocusReadability._warnedSlowCells < 3) {
          console.warn('[TF/computeThroughFocusReadability] cell at L=' + L.toFixed(2)
                     + ' threw : ' + eCell.message);
          computeThroughFocusReadability._warnedSlowCells++;
        }
      }
      curve.push({
        L: L, score: NaN,
        iq: { scoreStatus: _BLOCKED_OBSERVER,
              metaError: 'tf_cell_threw: ' + eCell.message,
              score: NaN, scoreHeuristic: NaN, scoreCalibrated: NaN }
      });
      continue;
    }
    curve.push({ L: L, score: s, iq: iq });
    if (Number.isFinite(s) && s > peakScore) { peakScore = s; peakVergence = L; }
  }

  var farScore   = _interpCurveAt(curve,  0.0);
  var interScore = _interpCurveAt(curve, -1.5);
  var nearScore  = _interpCurveAt(curve, -3.0);
  var AUC        = _trapezoidalAUC(curve);
  var DoF        = _dofAboveThreshold(curve, dofThreshold);

  return {
    curve: curve,
    farScore: farScore,
    interScore: interScore,
    nearScore: nearScore,
    peakScore: Number.isFinite(peakScore) ? peakScore : NaN,
    peakVergence: Number.isFinite(peakVergence) ? peakVergence : NaN,
    AUC: AUC,
    DoF: DoF,
    dofThreshold: dofThreshold,
    stimulusKind: stimulusKind,
    letter: letter
  };
}

// ============================================================
//  6F — THROUGH-FOCUS PREDICTED VA  (Round 4.3, audit P2)
// ------------------------------------------------------------
//  Sweep-based VA prediction:
//      VA(D) = logMAR such that R(D, logMAR) = T
//
//  At each object vergence L we render the optotype at several logmar
//  sizes, convolve with the PSF(L), score the convolved image with
//  computeConvolvedImageQuality, and call predictedLogMARFromReading
//  to interpolate the threshold logmar.
//
//  This is the audit-recommended replacement for the formula-based
//  predictVA_AIOLSCI: it does not bake in (β_M, β_R, α) and instead
//  mirrors the clinical psychometric procedure.
// ============================================================

/**
 * Default logmar grid for the VA-threshold sweep — mirrors the y2-axis
 * tick values on the Reading-TF chart so the curves line up visually.
 * Range covers 20/12 (-0.1) to 20/200 (+1.0).
 */
var DEFAULT_VA_LOGMARS = [-0.1, 0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.7, 1.0];

// ── UX1 (audit 2026-05-06) — unified scoreStatus enum ──
// Helper: every legacy `_lastScoreSourceUsed` write also updates
// iq.scoreStatus via the legacy → enum mapping, so downstream consumers
// (CSV, badges, UI) only need to read iq.scoreStatus.
//
// GPT-P1.4 (round-3 GPT-5.5 audit, 2026-05-07) — go through the
// severity-monotone helper so a clean tag (e.g. CALIBRATED, HEURISTIC)
// cannot overwrite a more-severe upstream BLOCKED_*. Without this, a
// _pickRScore call on a cell whose template observer crashed would
// downgrade BLOCKED_OBSERVER_FAILED → HEURISTIC just because the
// fallback chain produced a finite number.
function _tagSrcAndStatus(iq, legacySrc) {
  if (!iq) return;
  try { iq._lastScoreSourceUsed = legacySrc; } catch (e) {}
  try {
    var helpers = (typeof window !== 'undefined') ? window.scoreStatusHelpers
      : (typeof globalThis !== 'undefined') ? globalThis.scoreStatusHelpers
      : null;
    if (!helpers || typeof helpers.fromLegacyString !== 'function') return;
    var next = helpers.fromLegacyString(legacySrc);
    // GPT11-P1.1 (round-13 GPT-5.5 audit, 2026-05-08) — never write
    // UNKNOWN over an existing clean status. fromLegacyString
    // returns UNKNOWN for unmapped tags (round 13 reproduced this
    // for 'calibrated+technicalCap' before _LEGACY_MAP was extended).
    var SS = (typeof window !== 'undefined') ? window.SCORE_STATUS
      : (typeof globalThis !== 'undefined') ? globalThis.SCORE_STATUS : null;
    if (next === 'unknown' || (SS && next === SS.UNKNOWN)) return;
    // GPT8-P1.1 (round-10 GPT-5.5 audit, 2026-05-08) — clean→clean
    // transition. _pickRScore reaches this path with the FINAL chosen
    // source (e.g. 'calibrated') after the function has decided which
    // value to return. Using setScoreStatusIfMoreSevere here was wrong
    // : it refused to upgrade the provisional HEURISTIC tag to the
    // confirmed CALIBRATED tag because severity(CALIBRATED) <
    // severity(HEURISTIC). setCleanScoreStatus preserves blocked_* /
    // fallback statuses but allows the clean→clean upgrade.
    if (helpers.setCleanScoreStatus) {
      helpers.setCleanScoreStatus(iq, next);
    } else if (helpers.setScoreStatusIfMoreSevere) {
      helpers.setScoreStatusIfMoreSevere(iq, next);
    } else if (!helpers.isBlocked || !helpers.isBlocked(iq.scoreStatus)) {
      iq.scoreStatus = next;
    }
  } catch (e) { /* never throw from a tagging path */ }
}

/**
 * Pick the readability score from an iq object on the 0..100 scale.
 *
 * Audit 2026-05-05 (external Claude Opus review) — STRICT MODE.
 * The previous implementation silently fell back from calibrated to
 * heuristic when scoreCalibrated was NaN, which means the UI toggle
 * « Calibrated » could display heuristic-derived numbers without any
 * flag. This was a clinical-confidence blocker : a surgeon toggling
 * « Calibrated » trusted the values shown were calibrated.
 *
 * New behaviour :
 *   - When scoreSource === 'calibrated' AND scoreCalibrated is NaN,
 *     return NaN (callers must display "not calibrated").
 *   - When scoreSource === 'heuristic', return scoreHeuristic only.
 *   - When scoreSource is unspecified or null, fall back to legacy
 *     chain (calibrated → heuristic → score) to preserve old call
 *     sites that don't request a specific source.
 *   - The actual source used is tagged on the returned value via a
 *     side-channel : if iq is mutable, iq._lastScoreSourceUsed is set
 *     so callers can audit.
 */
function _pickRScore(iq, scoreSource) {
  if (!iq) return NaN;
  // GPT3-P0.2 (round-5 GPT-5.5 audit, 2026-05-07) — early-return when
  // the iq is already flagged as blocked. Without this, the function
  // happily returned `iq.scoreHeuristic` from a cell whose
  // scoreStatus = 'blocked_observer_failed' (the GPT round-5
  // reproduction). The clinical contract is that a blocked status
  // means NO valid R-score, regardless of which numeric field
  // happens to be finite.
  if (typeof iq.scoreStatus === 'string' && /^blocked_/.test(iq.scoreStatus)) {
    _tagSrcAndStatus(iq, 'heuristic_unavailable');
    return NaN;
  }
  if (iq.calibrationEligible === false || iq.metaError) {
    _tagSrcAndStatus(iq, 'heuristic_unavailable');
    return NaN;
  }
  // GPT9-P1.2 (round-11 GPT-5.5 audit, 2026-05-08) — return the FINAL
  // post-cap R-score, not the raw scoreCalibrated. Round 11
  // reproduced live `_pickRScore({scoreCalibrated:90, score:45,
  // technicalCap:{factor:0.5}}, 'calibrated')` returning 90 — twice
  // the clinical R_final. The fix delegates to the canonical
  // `getFinalRScore` helper which applies the same formula as
  // imageQuality.js (`scoreCalibrated * technicalCap.factor`,
  // clamped to [0, 100]), or trusts iq.score if the pipeline already
  // produced the final value.
  var _ssH_pick = (typeof window !== 'undefined') ? window.scoreStatusHelpers
    : (typeof globalThis !== 'undefined') ? globalThis.scoreStatusHelpers
    : null;
  if (scoreSource === 'calibrated') {
    if (Number.isFinite(iq.scoreCalibrated)) {
      var rPicked = (_ssH_pick && _ssH_pick.getFinalRScore)
        ? _ssH_pick.getFinalRScore(iq, 'calibrated')
        : (function () {
            // Local fallback : same formula as imageQuality.js.
            var f = (iq.technicalCap && Number.isFinite(iq.technicalCap.factor))
              ? iq.technicalCap.factor : 1;
            var v = iq.scoreCalibrated * f;
            if (v < 0)   v = 0;
            if (v > 100) v = 100;
            return v;
          }());
      if (Number.isFinite(rPicked)) {
        // Tag with the appropriate source (capped vs raw) so the
        // hover badge can distinguish.
        var legacyTag = (iq.technicalCap && iq.technicalCap.ok === false)
          ? 'calibrated+technicalCap'
          : 'calibrated';
        _tagSrcAndStatus(iq, legacyTag);
        return rPicked;
      }
    }
    _tagSrcAndStatus(iq, 'calibrated_unavailable');
    return NaN;
  }
  if (scoreSource === 'heuristic') {
    if (Number.isFinite(iq.scoreHeuristic)) {
      _tagSrcAndStatus(iq, 'heuristic');
      return iq.scoreHeuristic;
    }
    if (Number.isFinite(iq.score)) {
      _tagSrcAndStatus(iq, 'score_legacy');
      return iq.score;
    }
    _tagSrcAndStatus(iq, 'heuristic_unavailable');
    return NaN;
  }
  // F-P2.2 (Opus follow-up S2.3, 2026-05-06) — legacy fallback removed.
  // Previously, callers that did not pass `scoreSource` got a silent
  // calibrated → heuristic → score chain. Today's only caller passes
  // scoreSource explicitly, but a future caller dropping the argument
  // would silently return calibrated values while the global toggle
  // said "Heuristic". We now refuse with NaN + a console.warn so the
  // missing-argument bug is visible.
  if (typeof console !== 'undefined' && console.warn) {
    if (!_pickRScore._warnedNoSource) _pickRScore._warnedNoSource = 0;
    if (_pickRScore._warnedNoSource < 3) {
      console.warn('[_pickRScore] called without scoreSource — refusing to '
                 + 'pick a default. Pass "calibrated" or "heuristic" explicitly. '
                 + 'Returning NaN.');
      _pickRScore._warnedNoSource++;
    }
  }
  _tagSrcAndStatus(iq, 'heuristic_unavailable');
  return NaN;
}

/**
 * Compute a through-focus PREDICTED VA curve via inner logmar sweep.
 *
 * @param {{
 *   psfProvider: function(number): (Float64Array|null),  // L → PSF (m×m)
 *   m: number,
 *   dxRetMm: number,
 *   cfg: {fEye:number},
 *   vergences: number[],
 *   logmars?: number[],         // default DEFAULT_VA_LOGMARS
 *   stimulusKind?: string,      // default 'sloan'
 *   letter?: string,            // default 'C'
 *   criterion?: number,         // 0..100, default 50
 *   scoreSource?: string,       // 'heuristic' (default) | 'calibrated'
 *   progressCb?: function(i,n,L,logmar): Promise<void>|void
 * }} spec
 *
 * @returns {{
 *   curve: Array<{
 *     vergence:number, predictedLogMAR:number, snellen:string,
 *     decimal:number, bracketed:boolean,
 *     points: Array<{logmar:number, rScore:number}>
 *   }>,
 *   criterion:number, logmars:number[], stimulusKind:string, scoreSource:string
 * }|null}
 */
async function computePredictedVAThroughFocus(spec) {
  if (!spec || typeof spec.psfProvider !== 'function') return null;
  if (!spec.vergences || !spec.vergences.length) return null;
  var m = spec.m, dxRetMm = spec.dxRetMm, cfg = spec.cfg;
  if (!m || !cfg || !Number.isFinite(dxRetMm)) return null;

  var stimulusKind = spec.stimulusKind || 'sloan';
  // Audit A8.2 (2026-05-02) — multi-optotype averaging.
  //
  // For publication-grade VA curves we MUST average across multiple
  // letter identities at each logmar level (matching ISO 8596 acuity
  // protocols which use 5+ different letters per row). A single-letter
  // sweep biases the VA toward whatever optical artefact happens to
  // affect that one letter (e.g. letter 'O' is more sensitive to halo,
  // 'C' to gap closure). Averaging breaks this bias.
  //
  // spec.letters : array of letters to average over (default = the
  //   classical Sloan 10 for stimulusKind 'sloan' / 'etdrs', a single
  //   ['C'] for non-letter stimuli).
  // spec.letter  : back-compat single-letter alias (still honoured).
  var letters;
  if (Array.isArray(spec.letters) && spec.letters.length) {
    letters = spec.letters.slice();
  } else if (spec.letter) {
    letters = [spec.letter];
  } else if (stimulusKind === 'sloan' || stimulusKind === 'etdrs') {
    // Sloan 10 — the ISO 8596 alphabet
    letters = ['C', 'D', 'H', 'K', 'N', 'O', 'R', 'S', 'V', 'Z'];
  } else if (stimulusKind === 'tumblingE' || stimulusKind === 'landoltC_4afc_custom'
             || stimulusKind === 'landoltC') {
    letters = ['right', 'up', 'left', 'down'];
  } else if (stimulusKind === 'landoltC_8afc_iso') {
    letters = ['right', 'up-right', 'up', 'up-left',
               'left',  'down-left', 'down', 'down-right'];
  } else {
    letters = ['C'];
  }
  if (typeof normalizedSloanLetter === 'function'
      && (stimulusKind === 'sloan' || stimulusKind === 'etdrs')) {
    letters = letters.map(function (l) { return normalizedSloanLetter(l); });
  }
  var criterion = Number.isFinite(spec.criterion) ? spec.criterion : 50;
  var scoreSource = spec.scoreSource || 'heuristic';

  var logmars = (spec.logmars && spec.logmars.length)
    ? spec.logmars.slice()
    : DEFAULT_VA_LOGMARS.slice();

  // Pre-render every (logmar × letter) combination — rendering does not
  // depend on the vergence, only on the optotype size + letter.
  // stims[li][lk] = stimulus for logmars[li] and letters[lk].
  //
  // GPT11-P1.2 (round-13 GPT-5.5 audit, 2026-05-08) — wrap each
  // pre-render in try/catch. A throw in renderPreviewStimulus used
  // to reject the entire VA threshold sweep (round 13 reproduction).
  // Now a renderer failure leaves stims[li][lk] = null and the
  // downstream loop emits a structured blocked point for that cell
  // instead of aborting the curve.
  var stims = new Array(logmars.length);
  for (var li = 0; li < logmars.length; li++) {
    stims[li] = new Array(letters.length);
    for (var lk = 0; lk < letters.length; lk++) {
      var optKey = (stimulusKind === 'tumblingE' || stimulusKind === 'landoltC_4afc_custom'
                    || stimulusKind === 'landoltC' || stimulusKind === 'landoltC_8afc_iso')
                   ? 'orientation' : 'letter';
      var renderOpts = {};
      renderOpts[optKey] = letters[lk];
      try {
        stims[li][lk] = renderPreviewStimulus(stimulusKind, dxRetMm, cfg.fEye,
                                              logmars[li], renderOpts);
      } catch (eRender) {
        if (typeof console !== 'undefined' && console.warn) {
          if (!computePredictedVAThroughFocus._warnedRenderFails) computePredictedVAThroughFocus._warnedRenderFails = 0;
          if (computePredictedVAThroughFocus._warnedRenderFails < 3) {
            console.warn('[VA-TF] renderPreviewStimulus threw at logmar='
                       + logmars[li].toFixed(2) + ' letter=' + letters[lk]
                       + ' : ' + eRender.message);
            computePredictedVAThroughFocus._warnedRenderFails++;
          }
        }
        stims[li][lk] = null;
      }
    }
  }

  var nightLike = (typeof isNightLikeStimulus === 'function')
    ? isNightLikeStimulus(stimulusKind)
    : false;
  var qualityMode = nightLike ? 'night' : 'letters';

  var curve = [];
  var totalSteps = spec.vergences.length * logmars.length;
  var stepIdx = 0;

  // GPT11-P1.2 (round-13 GPT-5.5 audit, 2026-05-08) — per-cell
  // exception recovery for the VA threshold sweep. Round 13 flagged
  // that a throw inside psfProvider / convolvePreviewStimulus /
  // computeConvolvedImageQuality / _pickRScore would reject the
  // entire curve. We now wrap each stage and emit blocked points
  // where appropriate.
  var _SS_va = (typeof window !== 'undefined') ? window.SCORE_STATUS
    : (typeof globalThis !== 'undefined') ? globalThis.SCORE_STATUS : null;
  var _BLK_OBS_va = (_SS_va && _SS_va.BLOCKED_OBSERVER_FAILED) || 'blocked_observer_failed';

  for (var vi = 0; vi < spec.vergences.length; vi++) {
    var L = spec.vergences[vi];
    var psf;
    try {
      psf = spec.psfProvider(L);
    } catch (ePsf_va) {
      curve.push({
        vergence: L, predictedLogMAR: NaN, snellen: 'N/A', decimal: NaN,
        bracketed: false, points: [],
        scoreStatus: _BLK_OBS_va,
        metaError: 'va_tf_psf_provider_threw: ' + ePsf_va.message
      });
      continue;
    }
    if (!psf) {
      // GPT12-P1.2 (round-14 GPT-5.5 audit, 2026-05-08) — emit a
      // structured blocked point when the PSF provider returns null
      // for a vergence (no PSF cached, sparse provider). Round 14
      // flagged that an unstructured curve gap broke traceability
      // for CSV exports and clinical UI.
      curve.push({
        vergence: L, predictedLogMAR: NaN, snellen: 'N/A', decimal: NaN,
        bracketed: false, points: [],
        scoreStatus: _BLK_OBS_va,
        metaError:   'va_tf_psf_unavailable_at_vergence'
      });
      continue;
    }

    var points = [];
    for (var lj = 0; lj < logmars.length; lj++) {
      var stimSet = stims[lj];
      if (!stimSet || !stimSet.length) {
        points.push({ logmar: logmars[lj], rScore: NaN, nLetters: 0,
                      scoreStatus: _BLK_OBS_va, metaError: 'va_tf_stim_render_failed' });
        continue;
      }
      // Audit A8.2 — average R across all rendered letters at this logmar.
      // The letters were pre-rendered above (one per spec.letters[]).
      var rSum = 0, rCount = 0;
      var rIndividual = [];
      var nLettersThrew = 0;
      for (var lk = 0; lk < stimSet.length; lk++) {
        var stim = stimSet[lk];
        if (!stim) continue;
        var conv, iq, r;
        try {
          conv = convolvePreviewStimulus(stim, psf, m, undefined, stimulusKind);
          iq   = computeConvolvedImageQuality(stim, conv, qualityMode);
          r    = _pickRScore(iq, scoreSource);
        } catch (eCell_va) {
          nLettersThrew++;
          if (typeof console !== 'undefined' && console.warn) {
            if (!computePredictedVAThroughFocus._warnedCellFails) computePredictedVAThroughFocus._warnedCellFails = 0;
            if (computePredictedVAThroughFocus._warnedCellFails < 3) {
              console.warn('[VA-TF] cell L=' + L.toFixed(2) + ' logmar='
                         + logmars[lj].toFixed(2) + ' letter=' + letters[lk]
                         + ' threw : ' + eCell_va.message);
              computePredictedVAThroughFocus._warnedCellFails++;
            }
          }
          continue;
        }
        if (Number.isFinite(r)) {
          rSum += r;
          rCount++;
          rIndividual.push({ letter: letters[lk], r: r });
        }
      }
      // Audit 2026-05-06 (S1.5 — Opus + GPT-5.5 software audit) — coverage
      // gate. Previous behaviour : averaged over the surviving subset
      // without flagging partial coverage. A point computed over 1/10
      // letters was indistinguishable from a point computed over 10/10.
      // New : require ≥ 80 % coverage for the mean to be considered
      // reliable. Below threshold, expose `rScore = NaN` (the curve gets
      // a gap) but keep `rMean_partial` for diagnostic. The
      // `coverageStatus` field lets downstream consumers (chart,
      // VA-threshold sweep) decide how to treat partial points.
      var nExpected = stimSet.length;
      var rMean = (rCount > 0) ? rSum / rCount : NaN;
      var coverageRatio = nExpected > 0 ? (rCount / nExpected) : 0;
      var COVERAGE_MIN = 0.80;
      var coverageOK = coverageRatio >= COVERAGE_MIN;
      // UX1 — point-level scoreStatus. For aggregated points (multiple
      // letters), partial coverage is the dominant fault — surface it via
      // the unified enum so the chart and CSV can flag the point uniformly.
      var _SS_local = (typeof window !== 'undefined' && window.SCORE_STATUS) || null;
      var pointScoreStatus;
      if (coverageOK) {
        pointScoreStatus = _SS_local ? _SS_local.UNKNOWN : 'unknown';
        // (UX1.5+ : derive from per-letter iq.scoreStatus once we propagate
        //  it on rIndividual ; for now only partial-coverage is tagged.)
      } else {
        pointScoreStatus = _SS_local ? _SS_local.BLOCKED_PARTIAL_COVERAGE
                                     : 'blocked_partial_coverage';
      }
      points.push({
        logmar:        logmars[lj],
        rScore:        coverageOK ? rMean : NaN,
        rMean_partial: rMean,                   // always emitted
        nLetters:      rCount,
        nExpected:     nExpected,
        coverage:      coverageRatio,
        coverageStatus:    coverageOK ? 'ok' : (rCount === 0 ? 'no_data' : 'partial'),
        pointScoreStatus:  pointScoreStatus,
        rPerLetter:    rIndividual    // for diagnostic / per-letter inspection
      });

      stepIdx++;
      if (typeof spec.progressCb === 'function') {
        try { await spec.progressCb(stepIdx, totalSteps, L, logmars[lj]); }
        catch (e) { /* ignore */ }
      }
    }

    // Audit A6.4 — primary path : monotone PAVA sweep with R50/R60/R70.
    // Falls back to the legacy first-crossing predictor (now tagged
    // 'exploratory') if the monotone helper isn't loaded. Both outputs
    // are kept on the curve point so consumers can compare ; the
    // 'predictedLogMAR' field aliases the monotone result when
    // available, otherwise the exploratory one.
    var monoOut = null;
    if (typeof window !== 'undefined'
        && window.calibrationTool
        && typeof window.calibrationTool.vaSweepFromPoints === 'function') {
      // Convert rScore (0..100) → R (0..1) for vaSweepFromPoints.
      var pts01 = points
        .filter(function (pt) { return Number.isFinite(pt.rScore); })
        .map(function (pt) { return { logmar: pt.logmar, R: pt.rScore / 100 }; });
      // Use criterion as one of the requested thresholds, plus the
      // canonical R50/R60/R70 trio.
      var critR = (Number.isFinite(criterion) && criterion > 1)
                  ? criterion / 100 : 0.6;
      var thresholds = [0.5, 0.6, 0.7];
      if (thresholds.indexOf(critR) < 0) thresholds.push(critR);
      try {
        monoOut = window.calibrationTool.vaSweepFromPoints(pts01, {
          thresholds: thresholds,
          bootstrapN: 0   // turn on for IC if desired
        });
      } catch (e) { monoOut = null; }
    }

    var legacyPred = (typeof predictedLogMARFromReading === 'function')
      ? predictedLogMARFromReading(points, criterion)
      : { logMAR: NaN };

    // Pick the monotone-PAVA result when available (publication-grade),
    // else fall back to the legacy first-crossing (marked exploratory).
    var monoLogMAR = NaN;
    if (monoOut && monoOut.thresholds) {
      // Closest threshold to criterion.
      var critR2 = (Number.isFinite(criterion) && criterion > 1) ? criterion / 100 : 0.6;
      var thrKey = 'R' + Math.round(critR2 * 100);
      if (Number.isFinite(monoOut.thresholds[thrKey])) {
        monoLogMAR = monoOut.thresholds[thrKey];
      }
    }
    var primaryLogMAR = Number.isFinite(monoLogMAR) ? monoLogMAR : legacyPred.logMAR;
    var pathTag = Number.isFinite(monoLogMAR) ? 'va_r_sweep_monotone'
                                              : 'va_first_crossing_exploratory';

    curve.push({
      vergence: L,
      predictedLogMAR: primaryLogMAR,
      predictedLogMAR_path: pathTag,
      // Audit A6.4 — expose both paths for the auditor / analyst.
      predictedLogMAR_monotone:    monoLogMAR,
      predictedLogMAR_exploratory: legacyPred.logMAR,
      monotoneThresholds: monoOut ? monoOut.thresholds : null,
      monotoneCurve:      monoOut ? monoOut.monotone   : null,
      snellen: legacyPred.snellen || 'N/A',
      decimal: Number.isFinite(legacyPred.decimal) ? legacyPred.decimal : NaN,
      bracketed: !!legacyPred.bracketed,
      points: points
    });
  }

  return {
    curve: curve,
    criterion: criterion,
    logmars: logmars,
    stimulusKind: stimulusKind,
    scoreSource: scoreSource,
    // Audit A6.4 — version stamp so consumers know which VA path was used.
    vaPipelineVersion: 'aiolsci_va_through_focus_v2_monotone_primary'
  };
}

