// src/calibration/interRaterMetrics.js
//
// Round 8.6 — Inter-examiner reliability metrics, anchored on the
// ExaminerBenchmarkSet-v1 trials (PROTOCOL §11/§12).
//
// Coverage :
//   - Per-examiner stats : accuracy, DK rate, mean RT, mean Q, mean
//     confidence, mean cause severity, primary-cause distribution.
//   - Pairwise Cohen's κ on primary-cause agreement.
//   - Fleiss κ on overall multi-rater agreement.
//   - ICC(1) for qualityRating + confidenceRating (one-way random
//     effects, single measure, absolute agreement).
//   - Bland-Altman 95 % limits of agreement on per-image mean Q
//     between examiner pairs.
//
// Anchored on benchmark trials (rows with _benchmarkLabel set). Two
// examiners can be compared meaningfully only when they have responded
// to the SAME _benchmarkLabel — that's why inter-rater reliability
// only makes sense once the benchmark set has been seeded across
// multiple examinerIds.
//
// Public API : window.calibrationInterRater.

(function () {
  'use strict';

  // ─────────────────────────────────────────────────────────────────
  //  Filter helpers
  // ─────────────────────────────────────────────────────────────────
  function _benchmarkRows(rows) {
    if (!rows) return [];
    return rows.filter(function (r) {
      return r && r._benchmarkLabel != null
          && (r.examinerId || r.session)   // need a rater identity
          && !r.technicalExclusion;
    });
  }

  function _examinerKey(r) {
    return r.examinerId || r.session || 'unknown';
  }

  function _meanFinite(arr) {
    var s = 0, n = 0;
    for (var i = 0; i < arr.length; i++) {
      if (Number.isFinite(arr[i])) { s += arr[i]; n++; }
    }
    return n > 0 ? s / n : NaN;
  }

  function _stdFinite(arr) {
    var m = _meanFinite(arr);
    if (!Number.isFinite(m)) return NaN;
    var s = 0, n = 0;
    for (var i = 0; i < arr.length; i++) {
      if (Number.isFinite(arr[i])) { var d = arr[i] - m; s += d * d; n++; }
    }
    return n > 1 ? Math.sqrt(s / (n - 1)) : NaN;
  }

  // ─────────────────────────────────────────────────────────────────
  //  Per-examiner stats (PROTOCOL §12)
  // ─────────────────────────────────────────────────────────────────
  function computePerExaminerStats(rows) {
    var byEx = {};
    rows.forEach(function (r) {
      var k = _examinerKey(r);
      if (!byEx[k]) byEx[k] = {
        n: 0, nBenchmark: 0,
        nCorrectForced: 0, nForced: 0,
        nCorrectPrimary: 0, nPrimary: 0,
        nDontKnow: 0,
        rts: [], qs: [], confs: [], severities: [],
        primaryCauses: {},
        examinerId: k
      };
      var s = byEx[k];
      s.n++;
      if (r._benchmarkLabel) s.nBenchmark++;
      if (typeof r.correctForced === 'boolean') {
        s.nForced++;
        if (r.correctForced) s.nCorrectForced++;
      }
      if (typeof r.correctPrimary === 'boolean') {
        s.nPrimary++;
        if (r.correctPrimary) s.nCorrectPrimary++;
      }
      if (r.abstained === true || r.dontKnow === true || r.response === '?') {
        s.nDontKnow++;
      }
      if (Number.isFinite(r.reactionTimeMs)) s.rts.push(r.reactionTimeMs);
      else if (Number.isFinite(r.rt_ms))     s.rts.push(r.rt_ms);
      if (Number.isFinite(r.qualityRating))     s.qs.push(r.qualityRating);
      if (Number.isFinite(r.confidenceRating))  s.confs.push(r.confidenceRating);
      if (Array.isArray(r.causesRanked)) {
        r.causesRanked.forEach(function (c) {
          if (Number.isFinite(c.severity)) s.severities.push(c.severity);
        });
        var prim = r.causesRanked.find(function (c) { return c.rank === 1; });
        if (prim && prim.cause) {
          s.primaryCauses[prim.cause] = (s.primaryCauses[prim.cause] || 0) + 1;
        }
      } else if (typeof r.primaryCause === 'string' && r.primaryCause) {
        s.primaryCauses[r.primaryCause] = (s.primaryCauses[r.primaryCause] || 0) + 1;
      }
    });
    // Finalise — derive aggregate metrics
    Object.keys(byEx).forEach(function (k) {
      var s = byEx[k];
      s.accuracyForced = s.nForced > 0 ? s.nCorrectForced / s.nForced : NaN;
      s.accuracyPrimary = s.nPrimary > 0 ? s.nCorrectPrimary / s.nPrimary : NaN;
      s.dkRate         = s.n > 0 ? s.nDontKnow / s.n : NaN;
      s.meanRTms       = _meanFinite(s.rts);
      s.meanQ          = _meanFinite(s.qs);
      s.sdQ            = _stdFinite(s.qs);
      s.meanConfidence = _meanFinite(s.confs);
      s.meanSeverity   = _meanFinite(s.severities);
      // free heavy arrays
      delete s.rts; delete s.qs; delete s.confs; delete s.severities;
    });
    return byEx;
  }

  // ─────────────────────────────────────────────────────────────────
  //  Group benchmark rows by (label, examiner)
  // ─────────────────────────────────────────────────────────────────
  function _groupByLabel(rows) {
    var byLabel = {};
    rows.forEach(function (r) {
      var lab = r._benchmarkLabel;
      if (!lab) return;
      var ex  = _examinerKey(r);
      if (!byLabel[lab]) byLabel[lab] = {};
      // Keep the most recent answer per (label, examiner) — re-raters
      // would otherwise inflate agreement counts.
      var existing = byLabel[lab][ex];
      if (!existing || (r.ts && existing.ts && r.ts > existing.ts)) {
        byLabel[lab][ex] = r;
      }
    });
    return byLabel;
  }

  function _primaryCauseOf(r) {
    if (!r) return null;
    if (Array.isArray(r.causesRanked)) {
      var top = r.causesRanked.find(function (c) { return c.rank === 1; }) || r.causesRanked[0];
      if (top && top.cause) return top.cause;
    }
    return (typeof r.primaryCause === 'string' && r.primaryCause) || null;
  }

  // ─────────────────────────────────────────────────────────────────
  //  Cohen's κ (pairwise, categorical)
  // ─────────────────────────────────────────────────────────────────
  function cohenKappa(pairs) {
    // pairs = array of [classA, classB] for the same items, two raters.
    if (!pairs || pairs.length < 2) return { kappa: NaN, n: pairs ? pairs.length : 0 };
    var n = pairs.length;
    var classes = {};
    pairs.forEach(function (p) {
      classes[p[0]] = true; classes[p[1]] = true;
    });
    var classList = Object.keys(classes);
    var agree = 0;
    var marg1 = {}, marg2 = {};
    pairs.forEach(function (p) {
      if (p[0] === p[1]) agree++;
      marg1[p[0]] = (marg1[p[0]] || 0) + 1;
      marg2[p[1]] = (marg2[p[1]] || 0) + 1;
    });
    var po = agree / n;
    var pe = 0;
    classList.forEach(function (c) {
      pe += ((marg1[c] || 0) / n) * ((marg2[c] || 0) / n);
    });
    var kappa = (1 - pe) > 1e-12 ? (po - pe) / (1 - pe) : NaN;
    return { kappa: kappa, po: po, pe: pe, n: n };
  }

  function pairwiseCohenKappa(rows) {
    // For each label with ≥2 raters, build pairs of (raterA, raterB)
    // primary-cause assignments, accumulate per-pair, return per-pair κ.
    var byLabel = _groupByLabel(rows);
    var pairsByPair = {};   // 'rA||rB' → [[cA, cB], ...]
    Object.keys(byLabel).forEach(function (lab) {
      var raters = Object.keys(byLabel[lab]).sort();
      for (var i = 0; i < raters.length; i++) {
        for (var j = i + 1; j < raters.length; j++) {
          var rA = raters[i], rB = raters[j];
          var cA = _primaryCauseOf(byLabel[lab][rA]);
          var cB = _primaryCauseOf(byLabel[lab][rB]);
          if (!cA || !cB) continue;
          var key = rA + '||' + rB;
          if (!pairsByPair[key]) pairsByPair[key] = [];
          pairsByPair[key].push([cA, cB]);
        }
      }
    });
    var out = [];
    Object.keys(pairsByPair).sort().forEach(function (k) {
      var parts = k.split('||');
      var k_ = cohenKappa(pairsByPair[k]);
      out.push({ examinerA: parts[0], examinerB: parts[1],
                 kappa: k_.kappa, po: k_.po, pe: k_.pe, n: k_.n });
    });
    return out;
  }

  // ─────────────────────────────────────────────────────────────────
  //  Fleiss κ (multi-rater agreement)
  //
  //  For each label, n_ij = number of raters that assigned subject i
  //  to category j. Each label can have a different number of raters n_i.
  //  Use the "variable raters" formulation (Fleiss 1971 generalised):
  //    P_i = ( Σ n_ij² − n_i ) / ( n_i (n_i − 1) )
  //    P_bar = (1/N) Σ P_i
  //    p_j = total proportion of class j across all rater-judgements
  //    P_e = Σ p_j²
  //    κ = (P_bar − P_e) / (1 − P_e)
  // ─────────────────────────────────────────────────────────────────
  function fleissKappaFromBenchmark(rows) {
    var byLabel = _groupByLabel(rows);
    var labels = Object.keys(byLabel);
    var classSet = {};
    var perLabel = [];
    var totalRaters = 0;

    labels.forEach(function (lab) {
      var raters = Object.keys(byLabel[lab]);
      var counts = {};
      var n_i = 0;
      raters.forEach(function (rk) {
        var c = _primaryCauseOf(byLabel[lab][rk]);
        if (!c) return;
        counts[c] = (counts[c] || 0) + 1;
        classSet[c] = true;
        n_i++;
      });
      if (n_i >= 2) {
        perLabel.push({ counts: counts, n_i: n_i });
        totalRaters += n_i;
      }
    });

    if (perLabel.length < 2) {
      return { kappa: NaN, N: perLabel.length, K: Object.keys(classSet).length,
               note: 'Need ≥2 benchmark labels with ≥2 raters each.' };
    }

    var N = perLabel.length;
    var classes = Object.keys(classSet);
    var p_j = {};
    classes.forEach(function (c) { p_j[c] = 0; });
    perLabel.forEach(function (e) {
      classes.forEach(function (c) {
        p_j[c] += (e.counts[c] || 0);
      });
    });
    classes.forEach(function (c) { p_j[c] /= totalRaters; });

    var P_sum = 0;
    perLabel.forEach(function (e) {
      var sumSq = 0;
      classes.forEach(function (c) {
        var nij = e.counts[c] || 0;
        sumSq += nij * nij;
      });
      var Pi = e.n_i > 1
        ? (sumSq - e.n_i) / (e.n_i * (e.n_i - 1))
        : 0;
      P_sum += Pi;
    });
    var P_bar = P_sum / N;
    var P_e = 0;
    classes.forEach(function (c) { P_e += p_j[c] * p_j[c]; });
    var kappa = (1 - P_e) > 1e-12 ? (P_bar - P_e) / (1 - P_e) : NaN;
    return { kappa: kappa, N: N, K: classes.length,
             P_bar: P_bar, P_e: P_e, classes: classes };
  }

  // ─────────────────────────────────────────────────────────────────
  //  ICC(1) — one-way random effects, single measure, absolute
  //  agreement. Suited when each subject is rated by the same (or
  //  different) set of raters and we want the proportion of variance
  //  attributable to the subject vs the noise.
  //
  //  Build a balanced matrix : subjects × raters with NaN for missing.
  //  ICC(1) = (MS_between − MS_within) / (MS_between + (k − 1) MS_within)
  // ─────────────────────────────────────────────────────────────────
  function _iccOneWay(field, rows) {
    var byLabel = _groupByLabel(rows);
    var labels = Object.keys(byLabel);
    var allRaters = {};
    labels.forEach(function (lab) {
      Object.keys(byLabel[lab]).forEach(function (r) { allRaters[r] = true; });
    });
    var raters = Object.keys(allRaters).sort();
    if (raters.length < 2) {
      return { icc: NaN, n: 0, k: raters.length, note: '≥2 raters required.' };
    }
    // Build matrix
    var rowsMat = [];
    var grand = 0, count = 0;
    labels.forEach(function (lab) {
      var row = raters.map(function (r) {
        var rec = byLabel[lab][r];
        if (!rec) return NaN;
        var v = rec[field];
        if (Number.isFinite(v)) { grand += v; count++; return v; }
        return NaN;
      });
      // Need ≥2 finite values per subject for ICC to make sense
      var nFin = row.filter(function (x) { return Number.isFinite(x); }).length;
      if (nFin >= 2) rowsMat.push(row);
    });
    if (rowsMat.length < 2) {
      return { icc: NaN, n: rowsMat.length, k: raters.length,
               note: '≥2 subjects with ≥2 finite ratings required.' };
    }
    var nSubjects = rowsMat.length;
    var meanGrand = grand / count;
    // MS_between = 1/(n-1) Σ k_i (mean_i − grand)² where k_i = ratings per subject
    var ssBetween = 0;
    var ssWithin = 0;
    var kSum = 0;
    rowsMat.forEach(function (row) {
      var sumI = 0, kI = 0;
      row.forEach(function (v) { if (Number.isFinite(v)) { sumI += v; kI++; } });
      var meanI = kI > 0 ? sumI / kI : NaN;
      ssBetween += kI * (meanI - meanGrand) * (meanI - meanGrand);
      kSum += kI;
      row.forEach(function (v) {
        if (Number.isFinite(v)) ssWithin += (v - meanI) * (v - meanI);
      });
    });
    var dfB = nSubjects - 1;
    var dfW = kSum - nSubjects;
    if (dfB < 1 || dfW < 1) {
      return { icc: NaN, n: nSubjects, k: raters.length,
               note: 'Insufficient degrees of freedom.' };
    }
    var msB = ssBetween / dfB;
    var msW = ssWithin / dfW;
    var kAvg = kSum / nSubjects;     // average raters per subject
    var icc = (msB - msW) / (msB + (kAvg - 1) * msW);
    return { icc: icc, n: nSubjects, k: raters.length, kAvg: kAvg,
             msBetween: msB, msWithin: msW };
  }

  function iccQualityRating(rows)    { return _iccOneWay('qualityRating',    rows); }
  function iccConfidenceRating(rows) { return _iccOneWay('confidenceRating', rows); }

  // ─────────────────────────────────────────────────────────────────
  //  Bland-Altman 95 % LoA on per-image mean Q (between rater pairs)
  //
  //  Returns the global Bland-Altman across all subject-pairs found.
  // ─────────────────────────────────────────────────────────────────
  function blandAltmanQ(rows) {
    var byLabel = _groupByLabel(rows);
    var diffs = [];
    var means = [];
    Object.keys(byLabel).forEach(function (lab) {
      var raters = Object.keys(byLabel[lab]).sort();
      for (var i = 0; i < raters.length; i++) {
        for (var j = i + 1; j < raters.length; j++) {
          var rA = byLabel[lab][raters[i]];
          var rB = byLabel[lab][raters[j]];
          if (!rA || !rB) continue;
          var qA = rA.qualityRating, qB = rB.qualityRating;
          if (!Number.isFinite(qA) || !Number.isFinite(qB)) continue;
          diffs.push(qA - qB);
          means.push(0.5 * (qA + qB));
        }
      }
    });
    if (diffs.length < 3) {
      return { n: diffs.length, note: 'Need ≥3 paired measurements.' };
    }
    var meanDiff = _meanFinite(diffs);
    var sdDiff = _stdFinite(diffs);
    return {
      n: diffs.length,
      meanDiff: meanDiff,
      sdDiff:   sdDiff,
      LoA_lower: meanDiff - 1.96 * sdDiff,
      LoA_upper: meanDiff + 1.96 * sdDiff,
      // Range of means for plotting purposes
      meanMin: Math.min.apply(null, means),
      meanMax: Math.max.apply(null, means)
    };
  }

  // ─────────────────────────────────────────────────────────────────
  //  Top-level convenience
  // ─────────────────────────────────────────────────────────────────
  function buildInterRaterReport(rows) {
    var bench = _benchmarkRows(rows);
    return {
      perExaminer: computePerExaminerStats(rows),
      benchmarkN:  bench.length,
      cohenPairs:  pairwiseCohenKappa(bench),
      fleiss:      fleissKappaFromBenchmark(bench),
      iccQ:        iccQualityRating(bench),
      iccConf:     iccConfidenceRating(bench),
      blandAltmanQ: blandAltmanQ(bench),
      generatedAt: new Date().toISOString()
    };
  }

  // Public exports
  var g = (typeof window !== 'undefined') ? window : globalThis;
  g.calibrationInterRater = {
    computePerExaminerStats: computePerExaminerStats,
    cohenKappa:              cohenKappa,
    pairwiseCohenKappa:      pairwiseCohenKappa,
    fleissKappaFromBenchmark: fleissKappaFromBenchmark,
    iccQualityRating:        iccQualityRating,
    iccConfidenceRating:     iccConfidenceRating,
    blandAltmanQ:            blandAltmanQ,
    buildInterRaterReport:   buildInterRaterReport
  };
})();
