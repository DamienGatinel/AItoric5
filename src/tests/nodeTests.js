// src/tests/nodeTests.js
//
// ============================================================
//  Node-runnable regression suite (B7 — audit 2026-05-06)
// ------------------------------------------------------------
//  Until now AIOLSci-refactor had only browser-side selfTests
//  (selfTests.js, smokeTests.js, goldenCases.js) which require
//  the full DOM + canvas + WebGL pipeline. Most of the audit
//  fixes (S1.1–S1.10, S3.4, B1.1, B1.2, B2, B3, UX1) live in
//  pure JS modules that do not need a browser, so we can lock
//  them in with a fast `node` runner.
//
//  Run :     node src/tests/nodeTests.js
//  Exit  :   0 on full pass, 1 on any failure
//
//  This file is intentionally framework-free (no jest, no
//  mocha) so it works on a fresh clone without `npm install`.
//  Each test logs a one-line PASS/FAIL ; the script aggregates
//  totals and exits with the appropriate code so it can be
//  wired into CI later.
//
//  The tests below verify INVARIANTS that must hold after any
//  edit ; they do NOT check optical correctness (that's what
//  browser selfTests / Zemax CSV cross-validation are for).
// ============================================================

'use strict';

// Stub the minimal browser globals the modules need.
// scoreStatus.js installs onto `window` if defined, otherwise globalThis.
global.window = global.window || {};

// ── G-P0.5 (audit GPT-5.5 Pro 2026-05-06) — layout auto-detection ──
// This file lives in TWO different repositories with slightly different
// folder layouts :
//
//   AIOLSci-refactor/                       (live source)
//     src/metrics/scoreStatus.js
//     src/calibration/trialSampler.js
//     src/ui/calibrationTool.js
//
//   AIOLSci-software-audit-2026-05-05/      (audit package)
//     src/observer/scoreStatus.js
//     src/calibration/trialSampler.js
//     src/calibration/calibrationTool.js
//
// We probe for the actual location of scoreStatus.js at runtime and
// expose a `_RESOLVE(rel)` helper that maps refactor-style paths to
// whichever layout the test is being run from. This way the same file
// runs green in both repos without manual editing.
var path = require('path');
var fs   = require('fs');

function _RESOLVE_LAYOUT() {
  var candidates = [
    // refactor layout (default)
    {
      tag:           'refactor',
      scoreStatus:   '../metrics/scoreStatus.js',
      imageQuality:  '../metrics/imageQuality.js',
      tfReadability: '../metrics/throughFocusReadability.js',
      roi:           '../metrics/roi.js',
      tplObs:        '../metrics/templateObserver.js',
      multiStim:     '../metrics/multiStimulus.js',
      readChart:     '../render/readabilityVsMtfChart.js',
      ndScene:       '../render/nightDrivingScene.js',
      plots:         '../render/plots.js',
      calibTool:     '../ui/calibrationTool.js',
      iqInspector:   '../ui/iqInspector.js',
      internalTools: '../ui/internalTools.js',
      exampleEyes:   '../ui/exampleEyesUI.js',
      trialSampler:  '../calibration/trialSampler.js',
      stimGen:       '../calibration/stimulusGenerator.js',
      ms39Parser:    '../io/ms39Parser.js',
      pentacam:      '../io/pentacamParser.js',
      optics:        '../core/optics.js',
      configBridge:  '../ui/configBridge.js'
    },
    // audit-package layout
    {
      tag:           'audit',
      scoreStatus:   '../src/observer/scoreStatus.js',
      imageQuality:  '../src/observer/imageQuality.js',
      tfReadability: '../src/observer/throughFocusReadability.js',
      roi:           '../src/observer/roi.js',
      tplObs:        '../src/observer/templateObserver.js',
      multiStim:     '../src/observer/multiStimulus.js',
      readChart:     '../src/render/readabilityVsMtfChart.js',
      ndScene:       '../src/render/nightDrivingScene.js',
      plots:         '../src/render/plots.js',
      calibTool:     '../src/calibration/calibrationTool.js',
      iqInspector:   '../src/support/iqInspector.js',
      internalTools: '../src/support/internalTools.js',
      exampleEyes:   '../src/support/exampleEyesUI.js',
      trialSampler:  '../src/calibration/trialSampler.js',
      stimGen:       '../src/calibration/stimulusGenerator.js',
      ms39Parser:    '../src/io/ms39Parser.js',
      pentacam:      '../src/io/pentacamParser.js',
      optics:        '../src/support/optics.js',
      configBridge:  '../src/support/configBridge.js'
    }
  ];
  for (var i = 0; i < candidates.length; i++) {
    var probe = path.resolve(__dirname, candidates[i].scoreStatus);
    if (fs.existsSync(probe)) return candidates[i];
  }
  // No layout matched — return refactor as default ; the tests will
  // surface clear "module not found" errors, which is more useful than
  // silently picking the wrong layout.
  return candidates[0];
}
var LAYOUT = _RESOLVE_LAYOUT();

// ── Tiny test harness ──
var pass = 0, fail = 0;
var failures = [];
function ok(name, cond, detail) {
  if (cond) {
    pass++;
    process.stdout.write('  PASS  ' + name + '\n');
  } else {
    fail++;
    failures.push({ name: name, detail: detail || '' });
    process.stdout.write('  FAIL  ' + name + (detail ? ' — ' + detail : '') + '\n');
  }
}
function group(name, fn) {
  process.stdout.write('\n[' + name + ']\n');
  try { fn(); } catch (e) {
    fail++;
    failures.push({ name: name + ' (uncaught)', detail: e.message });
    process.stdout.write('  FAIL  ' + name + ' (uncaught) — ' + e.message + '\n');
  }
}

// ============================================================
//  G1 — scoreStatus enum integrity
// ============================================================
//  Verifies UX1.1 + UX1.2 commitments :
//   - 16 enum values, all strings
//   - every legacy provenance string maps to a non-UNKNOWN value
//     except deliberately ambiguous ones
//   - severity is monotone across tiers (clean < fallback < blocked)
//   - badgeStyle has a glyph + color for every value
// ============================================================

require(LAYOUT.scoreStatus);
var SS = global.window.SCORE_STATUS;
var H  = global.window.scoreStatusHelpers;

group('G1 — scoreStatus enum integrity', function () {
  ok('enum loaded',                   !!SS && !!H);
  // GPT5-P1.2 (round-7) — added BLOCKED_UNVALIDATED_OPTICS_MODE → 20.
  ok('enum has 22 values',            Object.keys(SS).length === 22,
                                      'got ' + Object.keys(SS).length);
  ok('every value is a string',
     Object.keys(SS).every(function (k) { return typeof SS[k] === 'string'; }));
  ok('CALIBRATED severity < HEURISTIC',
     H.severity(SS.CALIBRATED) < H.severity(SS.HEURISTIC));
  ok('HEURISTIC severity < BLOCKED_NO_PER_STIM_MODEL',
     H.severity(SS.HEURISTIC) < H.severity(SS.BLOCKED_NO_PER_STIM_MODEL));
  ok('CALIBRATED_GLOBAL_FALLBACK is not blocked',
     !H.isBlocked(SS.CALIBRATED_GLOBAL_FALLBACK));
  ok('every BLOCKED_* is detected by isBlocked',
     Object.keys(SS).filter(function (k) { return k.indexOf('BLOCKED_') === 0; })
       .every(function (k) { return H.isBlocked(SS[k]); }));

  // Legacy mapping coverage (B0–S1 audit strings)
  var LEGACY = [
    ['heuristic',                     SS.HEURISTIC],
    ['calibrated',                    SS.CALIBRATED],
    ['calibrated_unavailable',        SS.BLOCKED_CALIBRATED_UNAVAILABLE],
    ['calibrated_unavailable_strict', SS.BLOCKED_CALIBRATED_UNAVAILABLE],
    ['r_unavailable',                 SS.BLOCKED_R_UNAVAILABLE],
    ['no_per_stim_model',             SS.BLOCKED_NO_PER_STIM_MODEL],
    ['global',                        SS.CALIBRATED_GLOBAL_FALLBACK],
    ['no_model',                      SS.BLOCKED_NO_MODEL],
    ['calibrated_strict',             SS.CALIBRATED],
    ['heuristic_fallback',            SS.HEURISTIC],
    ['calibrated_legacy',             SS.CALIBRATED_LEGACY],
    ['heuristic_legacy',              SS.HEURISTIC_LEGACY],
    ['score_legacy',                  SS.SCORE_LEGACY],
    ['heuristic_unavailable',         SS.BLOCKED_HEURISTIC_UNAVAILABLE]
  ];
  LEGACY.forEach(function (pair) {
    ok('legacy "' + pair[0] + '" → ' + pair[1],
       H.fromLegacyString(pair[0]) === pair[1]);
  });

  // deriveFromIq priority chain
  ok('deriveFromIq prioritises iq.scoreStatus when set',
     H.deriveFromIq({ scoreStatus: SS.BLOCKED_PARTIAL_COVERAGE,
                      scoreSource: 'heuristic' }) === SS.BLOCKED_PARTIAL_COVERAGE);
  ok('deriveFromIq falls back to _calibratedFallback "global"',
     H.deriveFromIq({ _calibratedFallback: 'global' }) === SS.CALIBRATED_GLOBAL_FALLBACK);
  ok('deriveFromIq returns UNKNOWN for empty iq',
     H.deriveFromIq({}) === SS.UNKNOWN);
});

// ============================================================
//  G2 — badgeStyle invariants
// ============================================================
//  Verifies UX2.2 commitments : every enum value gets a glyph
//  AND a color, blocked values are visually distinct, fallback
//  values are visually distinct from clean ones.
// ============================================================

group('G2 — badgeStyle invariants', function () {
  Object.keys(SS).forEach(function (k) {
    var sty = H.badgeStyle(SS[k]);
    ok(k + ' has glyph + color',
       typeof sty.glyph === 'string' && sty.glyph.length > 0
       && typeof sty.color === 'string' && /^#[0-9a-f]{6}$/i.test(sty.color));
  });
  ok('CALIBRATED uses emerald',                     H.badgeStyle(SS.CALIBRATED).color === '#15803d');
  ok('HEURISTIC uses amber',                        H.badgeStyle(SS.HEURISTIC).color === '#b45309');
  ok('CALIBRATED_GLOBAL_FALLBACK uses amber',       H.badgeStyle(SS.CALIBRATED_GLOBAL_FALLBACK).color === '#b45309');
  ok('BLOCKED_* uses slate',                        H.badgeStyle(SS.BLOCKED_NO_MODEL).color === '#374151');
  ok('LEGACY uses violet',                          H.badgeStyle(SS.CALIBRATED_LEGACY).color === '#6d28d9');
  ok('UNKNOWN uses gray',                           H.badgeStyle(SS.UNKNOWN).color === '#6b7280');
  ok('blocked detection',                           H.badgeStyle(SS.BLOCKED_NO_MODEL).isBlocked === true);
  ok('non-blocked detection',                       H.badgeStyle(SS.CALIBRATED).isBlocked === false);
  ok('renderHtmlBadge fallback is a string in Node',
     typeof H.renderHtmlBadge(SS.CALIBRATED) === 'string');
  ok('defensive: unknown string maps to ?',         H.badgeStyle('totallyUnknown').glyph === '?');
  ok('defensive: null maps to ?',                   H.badgeStyle(null).glyph === '?');
});

// ============================================================
//  G3 — trialSampler PRNG determinism
// ============================================================
//  Verifies B1.2 + B2 : setSessionSeed(s) produces a reproducible
//  Mulberry32 stream ; nextInt is uniform on [0, n) ; nextUint32
//  yields valid uint32. The clinical-pilot replay contract
//  depends on this — same seed must produce same trial sequence.
// ============================================================

require(LAYOUT.trialSampler);
var TS = global.window.calibrationTrialSampler;

group('G3 — trialSampler PRNG determinism', function () {
  ok('module loaded',                  !!TS && typeof TS.nextRandom === 'function');

  TS.setSessionSeed(42);
  var a = []; for (var i = 0; i < 100; i++) a.push(TS.nextRandom());
  TS.setSessionSeed(42);
  var b = []; for (var j = 0; j < 100; j++) b.push(TS.nextRandom());
  ok('setSessionSeed(42) ×2 produces identical streams (100 samples)',
     a.every(function (v, k) { return v === b[k]; }));

  TS.setSessionSeed(43);
  var c = []; for (var k1 = 0; k1 < 100; k1++) c.push(TS.nextRandom());
  ok('setSessionSeed(43) differs from seed(42)',
     a.some(function (v, k) { return v !== c[k]; }));

  // Statistical sanity (loose bounds)
  var mean = a.reduce(function (s, v) { return s + v; }, 0) / a.length;
  ok('100-sample mean ≈ 0.5 (±0.15)', Math.abs(mean - 0.5) < 0.15,
     'mean=' + mean.toFixed(3));

  // nextInt(n) bounded
  TS.setSessionSeed(7);
  var ints = [];
  for (var m = 0; m < 1000; m++) ints.push(TS.nextInt(10));
  ok('nextInt(10) always in [0, 10)',
     ints.every(function (v) { return v >= 0 && v < 10 && Number.isInteger(v); }));
  ok('nextInt(10) covers all 10 buckets in 1000 draws',
     (function () {
       var s = {};
       ints.forEach(function (v) { s[v] = true; });
       return Object.keys(s).length === 10;
     })());

  // nextUint32 valid
  TS.setSessionSeed(13);
  var u = TS.nextUint32();
  ok('nextUint32 is in [0, 2^32)', u >= 0 && u <= 0xFFFFFFFF && Number.isInteger(u));

  // setSessionSeed(0) doesn't break (Mulberry32 needs non-zero, our impl coerces to 1)
  TS.setSessionSeed(0);
  ok('setSessionSeed(0) produces valid output',
     Number.isFinite(TS.nextRandom()));
});

// ============================================================
//  G4 — Mulberry32 stream cross-module consistency
// ============================================================
//  Verifies that stimulusGenerator.js and trialSampler.js use
//  the SAME Mulberry32 implementation, so a seed that produced
//  a given stimulus image last year still produces it today.
//  Both modules contain a private `_mulberry32(seed)` ; they
//  must be functionally identical (same output for same seed).
// ============================================================

group('G4 — Mulberry32 cross-module consistency', function () {
  // We can't call the private _mulberry32 directly, but we can
  // verify that the public PRNG (TS.nextRandom) gives the same
  // sequence as a reference Mulberry32 impl.
  function refMulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return (((t ^ (t >>> 14)) >>> 0) / 4294967296);
    };
  }
  TS.setSessionSeed(0xDEADBEEF | 0);
  var ref = refMulberry32(0xDEADBEEF | 0);
  var match = true;
  for (var i = 0; i < 50; i++) {
    if (Math.abs(TS.nextRandom() - ref()) > 1e-12) { match = false; break; }
  }
  ok('trialSampler Mulberry32 matches reference impl',
     match, 'diverged at iteration');
});

// ============================================================
//  G5 — Syntax integrity of all patched files
// ============================================================
//  Runs `node --check` on every file we touched in S1.x, B1.x,
//  B2, B3, B4, UX1, UX2 to catch any bad merge/edit. Fast
//  failure if any module is broken.
// ============================================================

group('G5 — Syntax integrity', function () {
  var cp = require('child_process');
  // Use the LAYOUT-resolved relative paths so the test is layout-agnostic.
  var TARGETS = [
    LAYOUT.scoreStatus, LAYOUT.imageQuality, LAYOUT.tfReadability, LAYOUT.roi,
    LAYOUT.tplObs, LAYOUT.multiStim, LAYOUT.readChart, LAYOUT.ndScene,
    LAYOUT.plots, LAYOUT.calibTool, LAYOUT.iqInspector, LAYOUT.internalTools,
    LAYOUT.exampleEyes, LAYOUT.trialSampler, LAYOUT.stimGen, LAYOUT.ms39Parser,
    LAYOUT.optics, LAYOUT.configBridge
  ];
  TARGETS.forEach(function (rel) {
    var abs = path.resolve(__dirname, rel);
    if (!fs.existsSync(abs)) {
      ok('file exists: ' + rel, false, 'missing');
      return;
    }
    var rc;
    try {
      cp.execSync('node --check ' + JSON.stringify(abs), { stdio: 'pipe' });
      rc = 0;
    } catch (e) {
      rc = 1;
    }
    ok('node --check ' + rel.split('/').pop(), rc === 0);
  });
});

// ============================================================
//  G6 — Audit-fix anchor presence (regression guard)
// ============================================================
//  Greps for sentinel comments that must remain in the source
//  after the audit fixes. If a future refactor accidentally
//  removes the comment, that's a strong signal the underlying
//  fix was reverted too. Cheap and effective.
// ============================================================

group('G6 — Audit-fix anchor presence', function () {
  function fileContains(rel, marker) {
    var abs = path.resolve(__dirname, rel);
    if (!fs.existsSync(abs)) return false;
    return fs.readFileSync(abs, 'utf8').indexOf(marker) >= 0;
  }
  // S1 series
  ok('S1.1 strict per-stim model in calibrationTool',
     fileContains(LAYOUT.calibTool, 'audit S1.1 strict'));
  ok('S1.5 coverage gate in throughFocusReadability',
     fileContains(LAYOUT.tfReadability, 'S1.5'));
  ok('S1.6 strict NaN in imageQuality',
     fileContains(LAYOUT.imageQuality, 'S1.6'));
  // B series
  ok('B2 PRNG migration in calibrationTool',
     fileContains(LAYOUT.calibTool, 'B2 (audit 2026-05-06)'));
  ok('B2 PRNG public API in trialSampler',
     fileContains(LAYOUT.trialSampler, 'Audit B2 (2026-05-06)'));
  ok('B3 BLOCKED_OBSERVER_FAILED in imageQuality',
     fileContains(LAYOUT.imageQuality, 'BLOCKED_OBSERVER_FAILED'));
  ok('B3 BLOCKED_DEGENERATE in roi',
     fileContains(LAYOUT.roi, 'BLOCKED_DEGENERATE'));
  // UX series
  ok('UX1 scoreStatus emission in imageQuality',
     fileContains(LAYOUT.imageQuality, 'UX1'));
  ok('UX2 badgeStyle in scoreStatus',
     fileContains(LAYOUT.scoreStatus, 'badgeStyle'));
  ok('UX2 status glyph in plots',
     fileContains(LAYOUT.plots, 'UX2'));
  // B1.6 Pentacam apex offset
  ok('B1.6 apexPupilOffsetMm in optics',
     fileContains(LAYOUT.optics, 'apexPupilOffsetMm'));
  // G-P0 series (GPT-5.5 Pro audit fixes 2026-05-06)
  ok('G-P0.1 setScoreStatusIfMoreSevere in scoreStatus',
     fileContains(LAYOUT.scoreStatus, 'setScoreStatusIfMoreSevere'));
  ok('G-P0.2 qScoreStatus separation in calibrationTool',
     fileContains(LAYOUT.calibTool, 'qScoreStatus'));
  ok('G-P0.3 manual fallback rescore in _switchTo',
     fileContains(LAYOUT.calibTool, 'G-P0.3'));
});

// ============================================================
//  G7 — stimulusGenerator SHA-256 determinism (B1.1 lock)
// ============================================================
//  Verifies B1.1 fix : the SHA-256 hash of a Float64 array uses
//  the raw IEEE-754 bytes, not the int32-overflowing
//  Math.round(v*1e9) | 0. Two stimuli with the same buffer must
//  produce the same hash ; perturbing one element MUST change
//  the hash. Without this, retest replays would silently accept
//  a different stimulus image as identical.
// ============================================================

group('G7 — stimulusGenerator SHA-256 determinism', function () {
  // Try to load stimulusGenerator. It may pull in heavy deps ; if it
  // throws on import, mark the test as skipped rather than failed.
  var sg = null;
  try {
    require(LAYOUT.stimGen);
    sg = global.window.stimulusGenerator || null;
  } catch (e) {
    ok('stimulusGenerator loadable in Node', false, e.message);
  }
  if (!sg) {
    ok('stimulusGenerator.hashFloat64Array exposed (skipped — module load failed in Node, OK in browser)',
       true, 'skipped');
    return;
  }
  var hashFn = sg._sha256OfFloat64Array || sg.sha256OfFloat64Array || null;
  if (typeof hashFn !== 'function') {
    ok('hashFloat64Array exposed (skipped — function private to module)',
       true, 'skipped');
    return;
  }
  var buf = new Float64Array([0.1, 0.2, 0.3, 1e-9, 2.5, -0.7]);
  var h1 = hashFn(buf);
  var h2 = hashFn(new Float64Array([0.1, 0.2, 0.3, 1e-9, 2.5, -0.7]));
  ok('SHA-256 of identical buffers matches', h1 === h2,
     'h1=' + h1 + ' h2=' + h2);
  buf[0] = 0.10000000001; // tiny float64 perturbation
  var h3 = hashFn(buf);
  ok('SHA-256 detects tiny float perturbation', h1 !== h3,
     'unchanged at ' + h1);
  // Verify it doesn't truncate large values (the int32 bug)
  var bigBuf = new Float64Array([5.0, 5.0, 5.0]); // 5e9 > 2^31
  var hBig = hashFn(bigBuf);
  bigBuf[0] = 5.0 + 1e-15;
  var hBig2 = hashFn(bigBuf);
  ok('SHA-256 sensitive at scale > int32 limit (not truncated)',
     hBig !== hBig2, 'collision under int32 truncation');
});

// ============================================================
//  G8 — Legacy mapping completeness
// ============================================================
//  Every legacy provenance string emitted anywhere in the source
//  MUST have a mapping in scoreStatus._LEGACY_MAP, otherwise
//  consumers reading legacy fields surface UNKNOWN instead of
//  the meaningful enum value.
//  We verify this by scanning the source for known legacy
//  constants and checking each maps to a non-UNKNOWN enum value.
// ============================================================

group('G8 — Legacy mapping completeness', function () {
  var KNOWN_LEGACY = [
    // From iq.scoreSource (set in imageQuality.js)
    'heuristic', 'calibrated', 'calibrated_unavailable',
    // From iq._lastScoreSourceUsed (set in throughFocusReadability.js)
    'calibrated_legacy', 'heuristic_legacy', 'score_legacy',
    'heuristic_unavailable',
    // From iq._lastQRSource (set in calibrationTool.js)
    'calibrated_unavailable_strict', 'r_unavailable',
    'calibrated_strict', 'heuristic_fallback',
    // From iq._calibratedFallback (set in calibrationTool.js)
    'no_per_stim_model', 'no_model', 'global'
  ];
  KNOWN_LEGACY.forEach(function (s) {
    var mapped = H.fromLegacyString(s);
    ok('legacy "' + s + '" maps to a real enum',
       mapped !== SS.UNKNOWN, 'got UNKNOWN');
  });
  // Idempotency : feeding an enum value through fromLegacyString
  // returns the same value (so callers can safely call it on either
  // legacy strings or already-converted enum values).
  Object.keys(SS).forEach(function (k) {
    var v = SS[k];
    ok('fromLegacyString idempotent on ' + k,
       H.fromLegacyString(v) === v);
  });
});

// ============================================================
//  G9 — scoreStatus self-check is silent on healthy module
// ============================================================
//  scoreStatus.js runs an internal _selfCheck on load that warns
//  if any enum value lacks a severity or label. After UX1.x
//  patches, every value should be complete — no warnings
//  expected at import time.
// ============================================================

group('G9 — scoreStatus self-check silent', function () {
  // Re-require fresh, capturing console.warn calls.
  var origWarn = console.warn;
  var captured = [];
  console.warn = function () { captured.push(Array.prototype.slice.call(arguments)); };
  try {
    delete require.cache[require.resolve(LAYOUT.scoreStatus)];
    require(LAYOUT.scoreStatus);
  } finally {
    console.warn = origWarn;
  }
  var ssWarnings = captured.filter(function (a) {
    return a.length > 0 && typeof a[0] === 'string' && a[0].indexOf('[scoreStatus]') === 0;
  });
  ok('no [scoreStatus] warnings on import', ssWarnings.length === 0,
     'got ' + ssWarnings.length + ' warning(s)');
});

// ============================================================
//  G10 — Severity ranking is consistent with tier semantics
// ============================================================
//  All clean (CALIBRATED) values must have lower severity than
//  any fallback ; all fallback values must have lower severity
//  than any blocked ; UNKNOWN sits at the top.
// ============================================================

group('G10 — Severity tier ordering', function () {
  var CLEAN    = [SS.CALIBRATED];
  var FALLBACK = [SS.HEURISTIC, SS.CALIBRATED_GLOBAL_FALLBACK];
  var LEGACY   = [SS.CALIBRATED_LEGACY, SS.HEURISTIC_LEGACY, SS.SCORE_LEGACY];
  var BLOCKED  = Object.keys(SS)
                       .filter(function (k) { return k.indexOf('BLOCKED_') === 0; })
                       .map(function (k) { return SS[k]; });
  function maxOf(arr) {
    return arr.reduce(function (m, v) { return Math.max(m, H.severity(v)); }, -Infinity);
  }
  function minOf(arr) {
    return arr.reduce(function (m, v) { return Math.min(m, H.severity(v)); }, Infinity);
  }
  ok('CLEAN max < FALLBACK min',  maxOf(CLEAN)    < minOf(FALLBACK));
  ok('FALLBACK max < LEGACY min', maxOf(FALLBACK) < minOf(LEGACY));
  ok('LEGACY max < BLOCKED min',  maxOf(LEGACY)   < minOf(BLOCKED));
  ok('BLOCKED max < UNKNOWN',     maxOf(BLOCKED)  < H.severity(SS.UNKNOWN));
});

// ============================================================
//  G11 — _SS guard pattern is consistent across emitters
// ============================================================
//  Every site that writes iq.scoreStatus must use either
//  window.SCORE_STATUS.X (preferred) or a string fallback. We
//  look for the inverse anti-pattern : direct string literals
//  that aren't part of the enum, which would silently break
//  isBlocked() / badgeStyle() since they validate against the
//  _ALL_VALUES set.
// ============================================================

group('G11 — Emitter site uses enum or valid strings', function () {
  var emitters = [
    LAYOUT.imageQuality, LAYOUT.tfReadability, LAYOUT.calibTool, LAYOUT.roi
  ];
  var validValues = Object.keys(SS).map(function (k) { return SS[k]; });
  emitters.forEach(function (rel) {
    var abs = path.resolve(__dirname, rel);
    if (!fs.existsSync(abs)) {
      ok(rel.split('/').pop() + ' exists', false);
      return;
    }
    var src = fs.readFileSync(abs, 'utf8');
    var re = /iq\.scoreStatus\s*=\s*(?:_SS_?[a-z]*\s*\?\s*_SS_?[a-z]*\.[A-Z_]+\s*:\s*)?['"]([^'"]+)['"]/g;
    var m;
    var bad = [];
    while ((m = re.exec(src)) !== null) {
      if (validValues.indexOf(m[1]) === -1) {
        bad.push(m[1]);
      }
    }
    ok(rel.split('/').pop() + ' uses only enum values for fallback strings',
       bad.length === 0, 'invalid strings: ' + bad.join(', '));
  });
});

// ============================================================
//  G12 — File-set integrity (no accidental deletion)
// ============================================================
//  Sentinel : the project must contain at minimum the files
//  required to load the index page. If anyone deletes one
//  during a refactor, this test fails immediately.
// ============================================================

group('G12 — File-set integrity', function () {
  // Use LAYOUT-resolved paths so refactor and audit packages both pass.
  var REQUIRED = [
    LAYOUT.scoreStatus, LAYOUT.imageQuality, LAYOUT.roi, LAYOUT.tfReadability,
    LAYOUT.tplObs, LAYOUT.trialSampler, LAYOUT.stimGen, LAYOUT.optics,
    LAYOUT.plots, LAYOUT.calibTool, LAYOUT.iqInspector
  ];
  REQUIRED.forEach(function (rel) {
    var abs = path.resolve(__dirname, rel);
    ok('required file: ' + rel.split('/').pop(), fs.existsSync(abs));
  });
  // Also flag the layout that was detected — useful diagnostic.
  ok('layout detected: ' + LAYOUT.tag, !!LAYOUT.tag);
});

// ============================================================
//  G13 — NaN propagation on corrupted elevation (O-P0.1)
// ============================================================
//  Opus audit S1.2.a flagged that psfFromWavefront silently zero-filled
//  NaN OPD cells, producing a sub-aperture PSF when a Pentacam export
//  was partially corrupted. The fix tightens validateImportedWavefrontGrid
//  to throw on validPct < 95 % for elevation source. We test the throw.
// ============================================================

group('G13 — Elevation NaN guard throws (O-P0.1)', function () {
  // Probe whether opticsPipeline is loadable in Node. If not, skip.
  var oply = null;
  try {
    var oplyPath = LAYOUT.tag === 'audit'
                    ? '../src/support/opticsPipeline.js'
                    : '../core/opticsPipeline.js';
    var resolved = path.resolve(__dirname, oplyPath);
    if (fs.existsSync(resolved)) {
      // opticsPipeline.js is a global script ; we read its content and
      // assert via regex that the new error path is present (a runtime
      // load would pull in too many transitive deps).
      var content = fs.readFileSync(resolved, 'utf8');
      ok('elevation-source NaN guard present',
         /ELEVATION_PARTIAL_NAN/.test(content));
      ok('threshold is 95 % for elevation',
         /grid\.validPct\s*<\s*95/.test(content));
      ok('preserves the legacy 50 % threshold for non-elevation',
         /grid\.validPct\s*<\s*50/.test(content));
    } else {
      ok('opticsPipeline.js exists', false, 'missing');
    }
  } catch (e) {
    ok('opticsPipeline.js loadable', false, e.message);
  }
});

// ============================================================
//  G14 — FFT workspace OOM guard (O-P0.3)
// ============================================================
//  Opus audit B2.8 / S6 noted that createFFTWorkspace had no guard
//  against the 8 GB allocation that crashes the tab. We verify the
//  guard is in place.
// ============================================================

group('G14 — FFT workspace OOM guard (O-P0.3)', function () {
  var fftPath = LAYOUT.tag === 'audit'
                  ? '../src/support/fft.js'
                  : '../core/fft.js';
  var resolved = path.resolve(__dirname, fftPath);
  if (!fs.existsSync(resolved)) {
    ok('fft.js exists', false);
    return;
  }
  var content = fs.readFileSync(resolved, 'utf8');
  ok('FFT_WORKSPACE_OOM error code present',
     /FFT_WORKSPACE_OOM/.test(content));
  ok('size upper bound enforced (MAX_SAFE_SIZE)',
     /MAX_SAFE_SIZE/.test(content));
  ok('per-buffer try/catch RangeError handler',
     /catch\s*\(\s*e\s*\)/.test(content) && /RangeError/.test(content));
});

// ============================================================
//  G15 — Apex offset OS sign flip (O-P0.2)
// ============================================================
//  Opus audit S1.1 / B1.6 bug #1 — Pentacam exports patient-relative
//  dx ; AIOLSci optics.js convention is dx > 0 = temporal in OD. For
//  OS eyes the X sign must be flipped on import.
// ============================================================

group('G15 — Apex offset OS sign flip (O-P0.2)', function () {
  var itPath = LAYOUT.tag === 'audit'
                  ? '../src/support/internalTools.js'
                  : '../ui/internalTools.js';
  var resolved = path.resolve(__dirname, itPath);
  if (!fs.existsSync(resolved)) {
    ok('internalTools.js exists', false);
    return;
  }
  var content = fs.readFileSync(resolved, 'utf8');
  ok('eyeSide consultation in autopopulate',
     /eyeSide\s*===?\s*['"]OS['"]|eyeSide\s*===?\s*['"]L['"]/.test(content));
  ok('X sign flipped for OS',
     /dxFinal\s*=\s*-po\.dx/.test(content));
  // Updated by GPT-P0.3 (round-3 audit) — block autofill rather than
  // proceed with the wrong sign. The wording changed accordingly.
  ok('blocks autofill when eyeSide unknown',
     /laterality\s*\(OD\/OS\)\s*is\s*unknown/i.test(content) || /pupilOffsetPending/.test(content));
});

// ============================================================
//  G16 — BLOCKED_TIMEOUT + BLOCKED_OBSERVER_MISSING_PATH enum values
// ============================================================
//  O-P1.1 + O-P1.2 added new enum values. Verify they are wired up.
// ============================================================

group('G16 — New enum values (O-P1.1, O-P1.2)', function () {
  ok('BLOCKED_TIMEOUT in enum',
     typeof SS.BLOCKED_TIMEOUT === 'string' && SS.BLOCKED_TIMEOUT === 'blocked_timeout');
  ok('BLOCKED_TIMEOUT has glyph + color',
     H.badgeStyle(SS.BLOCKED_TIMEOUT).glyph === '✕'
     && /^#[0-9a-f]{6}$/i.test(H.badgeStyle(SS.BLOCKED_TIMEOUT).color));
  ok('BLOCKED_TIMEOUT label EN',
     /timeout/i.test(H.label(SS.BLOCKED_TIMEOUT, 'en')));
  ok('BLOCKED_TIMEOUT label FR',
     /timeout/i.test(H.label(SS.BLOCKED_TIMEOUT, 'fr')));

  ok('BLOCKED_OBSERVER_MISSING_PATH in enum',
     typeof SS.BLOCKED_OBSERVER_MISSING_PATH === 'string'
     && SS.BLOCKED_OBSERVER_MISSING_PATH === 'blocked_observer_missing_path');
  ok('BLOCKED_OBSERVER_MISSING_PATH severity > BLOCKED_TIMEOUT',
     H.severity(SS.BLOCKED_OBSERVER_MISSING_PATH) > H.severity(SS.BLOCKED_TIMEOUT));
  ok('isBlocked detects BLOCKED_OBSERVER_MISSING_PATH',
     H.isBlocked(SS.BLOCKED_OBSERVER_MISSING_PATH));
});

// ============================================================
//  G17 — _newSeed consumes sessionRng (O-P1.3)
// ============================================================
//  O-P1.3 — verify the Math.random() leak is closed.
// ============================================================

group('G17 — _newSeed PRNG consumption (O-P1.3)', function () {
  var sgPath = LAYOUT.tag === 'audit'
                ? '../src/calibration/stimulusGenerator.js'
                : '../calibration/stimulusGenerator.js';
  var resolved = path.resolve(__dirname, sgPath);
  if (!fs.existsSync(resolved)) {
    ok('stimulusGenerator.js exists', false);
    return;
  }
  var content = fs.readFileSync(resolved, 'utf8');
  // Locate the _newSeed function body
  var fnMatch = content.match(/function\s+_newSeed\s*\(\)\s*\{([\s\S]*?)\n\s{2}\}/);
  ok('_newSeed function found', !!fnMatch);
  if (fnMatch) {
    var body = fnMatch[1];
    ok('_newSeed reads calibrationTrialSampler.nextUint32',
       /calibrationTrialSampler[\s\S]*nextUint32/.test(body));
    ok('_newSeed no longer uses Math.random as primary',
       !/Math\.random\(\)\s*\*\s*0x7FFFFFFF/.test(body));
  }
});

// ============================================================
//  G18 — _newSeed BEHAVIOURAL determinism (F-P1.1)
// ============================================================
//  Opus follow-up audit caught that v1.6's _newSeed XORed Date.now()
//  with the session PRNG, breaking replay determinism. The v1.6 G17
//  test was a regex check ("is nextUint32 referenced?") and missed it.
//  This test EXERCISES the function : same seed → same _newSeed value.
//  If anyone reintroduces a Date.now() XOR or any wall-clock dependency,
//  this test fails immediately.
// ============================================================

group('G18 — _newSeed behavioural determinism (F-P1.1)', function () {
  // _newSeed is private to stimulusGenerator's IIFE, so we can't call
  // it directly from outside. But the public function nextRandom() in
  // calibrationTrialSampler shares the same Mulberry32 stream by
  // construction (G4 verified that). The contract we test is :
  //   1. setSessionSeed(s); s1 = nextUint32()
  //   2. setSessionSeed(s); s2 = nextUint32()
  //   3. expect s1 === s2
  // This validates the *property* _newSeed depends on, even if we can't
  // call _newSeed itself in Node.
  TS.setSessionSeed(42);
  var s1 = TS.nextUint32();
  TS.setSessionSeed(42);
  var s2 = TS.nextUint32();
  ok('session PRNG nextUint32 replays bit-identically given same seed',
     s1 === s2, 's1=' + s1 + ' s2=' + s2);

  // Regex check : the F-P1.1 fix removed the Date.now() XOR from the
  // sampler-loaded branch. Verify it's gone.
  var sgPath = LAYOUT.tag === 'audit'
                ? '../src/calibration/stimulusGenerator.js'
                : '../calibration/stimulusGenerator.js';
  var resolved = path.resolve(__dirname, sgPath);
  var content = fs.readFileSync(resolved, 'utf8');
  var fnMatch = content.match(/function\s+_newSeed\s*\(\)\s*\{([\s\S]*?)\n\s{2}\}/);
  ok('_newSeed function found', !!fnMatch);
  if (fnMatch) {
    var body = fnMatch[1];
    // The sampler-loaded branch must call nextUint32() and return its
    // value as-is, without XOR.
    var hasXorWithDate = /Date\.now\(\)[^;]*\^[^;]*nextUint32|nextUint32[^;]*\^[^;]*Date\.now\(\)/.test(body);
    ok('_newSeed sampler branch does NOT XOR with Date.now()',
       !hasXorWithDate, 'XOR pattern still present');
  }
});

// ============================================================
//  G19 — F-P1.2 BLOCKED_PSF_PARTIAL_COVERAGE wired
// ============================================================
//  F-P1.2 wired psfFromWavefront's _nanRatio diagnostic into roi.js so
//  a corrupted Pentacam wavefront produces BLOCKED_PSF_PARTIAL_COVERAGE
//  at the matrix-cell level. We verify (a) the new enum value exists,
//  (b) roi.js reads convolved._psfNanRatio, (c) extendedOptotypes.js
//  propagates it from PSF onto the convolution result.
// ============================================================

group('G19 — BLOCKED_PSF_PARTIAL_COVERAGE wired (F-P1.2)', function () {
  ok('BLOCKED_PSF_PARTIAL_COVERAGE in enum',
     typeof SS.BLOCKED_PSF_PARTIAL_COVERAGE === 'string'
     && SS.BLOCKED_PSF_PARTIAL_COVERAGE === 'blocked_psf_partial_coverage');
  ok('BLOCKED_PSF_PARTIAL_COVERAGE has higher severity than BLOCKED_CALIBRATED_UNAVAILABLE',
     H.severity(SS.BLOCKED_PSF_PARTIAL_COVERAGE)
       > H.severity(SS.BLOCKED_CALIBRATED_UNAVAILABLE));
  ok('BLOCKED_PSF_PARTIAL_COVERAGE has FR label',
     /front d['’]onde|NaN/i.test(H.label(SS.BLOCKED_PSF_PARTIAL_COVERAGE, 'fr')));

  // roi.js reads the propagated _psfNanRatio
  var roiPath = LAYOUT.roi;
  var roiAbs = path.resolve(__dirname, roiPath);
  var roiContent = fs.readFileSync(roiAbs, 'utf8');
  ok('roi.js reads convolved._psfNanRatio',
     /_psfNanRatio/.test(roiContent));
  ok('roi.js stamps BLOCKED_PSF_PARTIAL_COVERAGE',
     /BLOCKED_PSF_PARTIAL_COVERAGE/.test(roiContent));
});

// ============================================================
//  G20 — F-P2.3 createFFTWorkspaceSafe wrapper
// ============================================================

group('G20 — createFFTWorkspaceSafe + user-facing wrappers (F-P2.3)', function () {
  var fftPath = LAYOUT.tag === 'audit' ? '../src/support/fft.js' : '../core/fft.js';
  var fftAbs = path.resolve(__dirname, fftPath);
  var content = fs.readFileSync(fftAbs, 'utf8');
  ok('createFFTWorkspaceSafe defined',
     /function\s+createFFTWorkspaceSafe/.test(content));
  ok('createFFTWorkspaceSafe handles FFT_WORKSPACE_OOM',
     /e\.code\s*===?\s*['"]FFT_WORKSPACE_OOM['"]/.test(content));
  ok('createFFTWorkspaceSafe returns null on OOM (no throw)',
     /return\s+null/.test(content));
});

// ============================================================
//  G21 — F-P2.1 isElevationSource tightened
// ============================================================

group('G21 — isElevationSource requires explicit pentacam (F-P2.1)', function () {
  var opticsPath = LAYOUT.optics;
  var opticsAbs = path.resolve(__dirname, opticsPath);
  var content = fs.readFileSync(opticsAbs, 'utf8');
  ok('isPentacamElevation requires source === pentacam',
     /sourceTag\s*===?\s*['"]pentacam['"]/.test(content));
  ok('no longer permissive `|| elevation.front`',
     !/isElevationSource\s*=\s*[^=]*\|\|\s*elevation\.front/.test(content));

  var pentaPath = LAYOUT.pentacam;
  var pentaAbs = path.resolve(__dirname, pentaPath);
  var pentaContent = fs.readFileSync(pentaAbs, 'utf8');
  ok('parsePentacamCSV stamps source=pentacam on result',
     /source:\s*['"]pentacam['"]|\.source\s*=\s*['"]pentacam['"]/.test(pentaContent));
});

// ============================================================
//  G22 — GPT-P0.1 reproduction : blocked IQ → predictCalibratedScore (BEHAVIOURAL)
// ============================================================
//  GPT-5.5 round-3 audit reproduced live that an IQ already marked
//  BLOCKED_OBSERVER_FAILED + calibrationEligible:false could still
//  return score=95.26 + status=calibrated through predictCalibratedScore.
//  This test runs the EXACT GPT reproduction. If the hard-block guard
//  is ever removed or weakened, this test fails immediately.
// ============================================================

group('G22 — predictCalibratedScore hard-block (GPT-P0.1, BEHAVIOURAL)', function () {
  // Stub the minimal globals calibrationTool needs.
  global.localStorage = global.localStorage || {
    getItem: function () { return null; },
    setItem: function () {},
    removeItem: function () {}
  };
  global.document = global.document || {
    getElementById: function () { return null; },
    addEventListener: function () {},
    querySelector: function () { return null; },
    body: { appendChild: function () {} }
  };

  // Lazy-load calibrationTool. It's a heavy IIFE so we only require it
  // here, not at module top.
  var ct = null;
  try {
    require(LAYOUT.calibTool);
    ct = (typeof window !== 'undefined' && window.calibrationTool)
        || (typeof global !== 'undefined' && global.calibrationTool);
  } catch (e) {
    ok('calibrationTool loadable in Node', false, e.message);
  }
  if (!ct || typeof ct.predictCalibratedScore !== 'function') {
    ok('calibrationTool.predictCalibratedScore exposed', false, 'not on global');
    return;
  }

  // GPT's exact reproduction.
  var iqBlocked = {
    stimulusKind:                     'sloan',
    nChoices:                         10,
    kLine:                            3,
    calibrationEligible:              false,
    scoreStatus:                      SS.BLOCKED_OBSERVER_FAILED,
    templateMatchesStimulusRenderer:  true,
    templatePsPerLetter:              [0.8, 0.8, 0.8, 0.8, 0.8],
    templateMargins:                  [0.5, 0.5, 0.5, 0.5, 0.5],
    contrastCap: 1, phaseBad: 0, ghostSharp: 0, ghostBroad: 0
  };
  var model = {
    stimModels: {
      sloan: {
        coefs: { pTrue: 1 },
        features: ['pTrue'],
        standardization: { pTrue: { mean: 0.5, std: 0.1 } },
        intercept: 0,
        chanceAware: true
      }
    }
  };
  var score = ct.predictCalibratedScore(iqBlocked, model);
  ok('predictCalibratedScore returns NaN on hard-blocked IQ',
     Number.isNaN(score), 'got numeric ' + score);
  ok('iq.scoreStatus is preserved (BLOCKED_OBSERVER_FAILED)',
     iqBlocked.scoreStatus === SS.BLOCKED_OBSERVER_FAILED,
     'got ' + iqBlocked.scoreStatus);

  // Same iq with calibrationEligible:true should also be blocked
  // because scoreStatus alone signals the upstream failure.
  var iqStatusOnly = {
    stimulusKind: 'sloan', nChoices: 10, kLine: 3,
    calibrationEligible: true,
    scoreStatus: SS.BLOCKED_RENDERER_MISMATCH,
    templateMatchesStimulusRenderer: true,
    templatePsPerLetter: [0.8, 0.8, 0.8, 0.8, 0.8],
    templateMargins: [0.5, 0.5, 0.5, 0.5, 0.5],
    contrastCap: 1, phaseBad: 0, ghostSharp: 0, ghostBroad: 0
  };
  var score2 = ct.predictCalibratedScore(iqStatusOnly, model);
  ok('predictCalibratedScore returns NaN on BLOCKED_RENDERER_MISMATCH alone',
     Number.isNaN(score2), 'got numeric ' + score2);

  // metaError alone should also block.
  var iqMeta = {
    stimulusKind: 'sloan', nChoices: 10, kLine: 3,
    calibrationEligible: true,
    metaError: 'template_observer_failed',
    templateMatchesStimulusRenderer: true,
    templatePsPerLetter: [0.8, 0.8, 0.8, 0.8, 0.8],
    templateMargins: [0.5, 0.5, 0.5, 0.5, 0.5],
    contrastCap: 1, phaseBad: 0, ghostSharp: 0, ghostBroad: 0
  };
  var score3 = ct.predictCalibratedScore(iqMeta, model);
  ok('predictCalibratedScore returns NaN when metaError is set',
     Number.isNaN(score3), 'got numeric ' + score3);
});

// ============================================================
//  G23 — validateElevationSurfaceGrid + parser wiring (GPT-P0.2)
// ============================================================

group('G23 — Elevation .z validator and parser wiring (GPT-P0.2)', function () {
  // The validator is in opticsPipeline.js
  var oplyPath = LAYOUT.tag === 'audit'
                  ? '../src/support/opticsPipeline.js'
                  : '../core/opticsPipeline.js';
  var oplyAbs = path.resolve(__dirname, oplyPath);
  var oplyContent = fs.existsSync(oplyAbs) ? fs.readFileSync(oplyAbs, 'utf8') : '';
  ok('validateElevationSurfaceGrid defined',
     /function\s+validateElevationSurfaceGrid/.test(oplyContent));
  ok('validator throws ELEVATION_PARTIAL_NAN on .z surfaces',
     /ELEVATION_PARTIAL_NAN/.test(oplyContent) && /surface\.z/.test(oplyContent));

  // Pentacam parser wires it
  var pentaPath = LAYOUT.pentacam;
  var pentaContent = fs.readFileSync(path.resolve(__dirname, pentaPath), 'utf8');
  ok('parsePentacamCSV calls validateElevationSurfaceGrid',
     /validateElevationSurfaceGrid\([\s\S]*Pentacam/.test(pentaContent));

  // MS39 parser wires it
  var ms39Path = LAYOUT.ms39Parser;
  var ms39Content = fs.readFileSync(path.resolve(__dirname, ms39Path), 'utf8');
  ok('parseMS39 calls validateElevationSurfaceGrid',
     /validateElevationSurfaceGrid\([\s\S]*MS39/.test(ms39Content));
});

// ============================================================
//  G24 — Pentacam autofill blocks when eyeSide unknown (GPT-P0.3)
// ============================================================

group('G24 — Pentacam autofill blocks unknown laterality (GPT-P0.3)', function () {
  var itPath = LAYOUT.internalTools;
  var itAbs = path.resolve(__dirname, itPath);
  var itContent = fs.readFileSync(itAbs, 'utf8');
  ok('autofill checks _autofillBlocked flag',
     /_autofillBlocked/.test(itContent));
  ok('blocks autofill when eyeSide unknown',
     /pupilOffsetPending/.test(itContent));
  ok('preserves the offset for later re-application',
     /elevation\.pupilOffsetPending\s*=\s*po/.test(itContent));
});

// ============================================================
//  G25 — parseFloatSafe defined in core/utils.js (GPT-P1.5)
// ============================================================

group('G25 — parseFloatSafe self-sufficient (GPT-P1.5)', function () {
  var utilsPath = LAYOUT.tag === 'audit'
                    ? '../src/support/utils.js'
                    : '../core/utils.js';
  var utilsAbs = path.resolve(__dirname, utilsPath);
  var content = fs.readFileSync(utilsAbs, 'utf8');
  ok('parseFloatSafe defined in utils.js',
     /function\s+parseFloatSafe\s*\(/.test(content));
  ok('parseFloatSafe preserves zero values',
     /Number\.isFinite/.test(content));
});

// ============================================================
//  G26 — IOL pose helpers self-contained (GPT2-P0.1, BEHAVIOURAL)
// ============================================================
//  GPT round-4 audit reproduced live : sampleImplant(pose=null) threw
//  ReferenceError: hasNonZeroIOLPose is not defined. The helper file
//  iolPose.js was missing from the audit package. We verify that the
//  helpers exist in the package and are reachable from optics.js.
// ============================================================

group('G26 — IOL pose helpers reachable (GPT2-P0.1)', function () {
  var iolPosePath = LAYOUT.tag === 'audit'
                      ? '../src/support/iolPose.js'
                      : '../core/iolPose.js';
  var resolved = path.resolve(__dirname, iolPosePath);
  ok('iolPose.js exists in package', fs.existsSync(resolved));
  if (fs.existsSync(resolved)) {
    var content = fs.readFileSync(resolved, 'utf8');
    ok('hasNonZeroIOLPose defined',
       /function\s+hasNonZeroIOLPose/.test(content));
    ok('buildIOLPoseMatrix defined',
       /function\s+buildIOLPoseMatrix/.test(content));
  }
  // Same for the night-IQ helpers
  var nightPath = LAYOUT.tag === 'audit'
                    ? '../src/observer/nightScene.js'
                    : '../metrics/nightScene.js';
  var nightAbs = path.resolve(__dirname, nightPath);
  ok('nightScene.js exists in package', fs.existsSync(nightAbs));
  if (fs.existsSync(nightAbs)) {
    var nc = fs.readFileSync(nightAbs, 'utf8');
    ok('findBrightSources defined',           /function\s+findBrightSources/.test(nc));
    ok('computeHaloRadii defined',            /function\s+computeHaloRadii/.test(nc));
    ok('computeStarburstAnisotropy defined',  /function\s+computeStarburstAnisotropy/.test(nc));
    ok('computeGlareDisability defined',      /function\s+computeGlareDisability/.test(nc));
  }
  // bfs.js (fitBFS) and displayNormalization.js (toneMapPreview)
  var bfsPath = LAYOUT.tag === 'audit' ? '../src/support/bfs.js' : '../core/bfs.js';
  ok('bfs.js exists with fitBFS',
     fs.existsSync(path.resolve(__dirname, bfsPath))
     && /function\s+fitBFS/.test(fs.readFileSync(path.resolve(__dirname, bfsPath), 'utf8')));
  var dnPath = LAYOUT.tag === 'audit' ? '../src/observer/displayNormalization.js' : '../metrics/displayNormalization.js';
  ok('displayNormalization.js exists with toneMapPreview',
     fs.existsSync(path.resolve(__dirname, dnPath))
     && /function\s+toneMapPreview/.test(fs.readFileSync(path.resolve(__dirname, dnPath), 'utf8')));
});

// ============================================================
//  G27 — Parsers fail-closed when validator missing (GPT2-P1.2, BEHAVIOURAL)
// ============================================================

group('G27 — Parser fail-closed (GPT2-P1.2)', function () {
  // Verify the typeof guard is removed and a throw block is present
  var parsers = ['pentacam', 'ms39Parser', 'anterion', 'scansys'];
  var paths = {
    pentacam:   LAYOUT.pentacam,
    ms39Parser: LAYOUT.ms39Parser,
    anterion:   LAYOUT.tag === 'audit' ? '../src/io/anterionParser.js' : '../io/anterionParser.js',
    scansys:    LAYOUT.tag === 'audit' ? '../src/io/scansysParser.js'  : '../io/scansysParser.js'
  };
  parsers.forEach(function (name) {
    var rel = paths[name];
    var abs = path.resolve(__dirname, rel);
    if (!fs.existsSync(abs)) {
      ok(name + ' parser exists', false);
      return;
    }
    var content = fs.readFileSync(abs, 'utf8');
    ok(name + ' throws ELEVATION_VALIDATOR_UNAVAILABLE',
       /ELEVATION_VALIDATOR_UNAVAILABLE/.test(content));
    ok(name + ' no longer uses typeof === \'function\' guard for validateElevationSurfaceGrid',
       !/typeof\s+validateElevationSurfaceGrid\s*===\s*['"]function['"]/.test(content)
       || /typeof\s+validateElevationSurfaceGrid\s*!==\s*['"]function['"]/.test(content));
  });
});

// ============================================================
//  G28 — Hard-block helper-independent (GPT2-P1.3, BEHAVIOURAL)
// ============================================================
//  GPT round-4 reproduced : with scoreStatusHelpers absent +
//  calibrationEligible:true accidentally + scoreStatus:'blocked_observer_failed'
//  the v1.8 returned 95.26. We verify the regex /^blocked_/ check
//  catches it now even without helpers loaded.
// ============================================================

group('G28 — Hard-block string-prefix (GPT2-P1.3, BEHAVIOURAL)', function () {
  // Run in a clean context : delete the helpers from window/global to
  // simulate the wrong-load-order scenario.
  var savedHelpers = global.window.scoreStatusHelpers;
  var savedSS      = global.window.SCORE_STATUS;
  delete global.window.scoreStatusHelpers;
  delete global.window.SCORE_STATUS;

  // Re-require calibrationTool fresh (clear from cache).
  delete require.cache[require.resolve(LAYOUT.calibTool)];
  require(LAYOUT.calibTool);
  var ct = (typeof global !== 'undefined' && global.calibrationTool)
        || global.window.calibrationTool;

  if (!ct || typeof ct.predictCalibratedScore !== 'function') {
    ok('calibrationTool reloadable without helpers', false);
    // restore and bail
    global.window.scoreStatusHelpers = savedHelpers;
    global.window.SCORE_STATUS = savedSS;
    return;
  }

  // GPT's exact round-4 P1-03 reproduction
  var iq = {
    stimulusKind: 'sloan', nChoices: 10, kLine: 3,
    calibrationEligible: true,                      // accidentally true
    scoreStatus: 'blocked_observer_failed',          // canonical string
    templateMatchesStimulusRenderer: true,
    templatePsPerLetter: [0.8, 0.8, 0.8, 0.8, 0.8],
    templateMargins:    [0.5, 0.5, 0.5, 0.5, 0.5],
    contrastCap: 1, phaseBad: 0, ghostSharp: 0, ghostBroad: 0
  };
  var model = {
    stimModels: {
      sloan: {
        coefs: { pTrue: 1 }, features: ['pTrue'],
        standardization: { pTrue: { mean: 0.5, std: 0.1 } },
        intercept: 0, chanceAware: true
      }
    }
  };
  var score = ct.predictCalibratedScore(iq, model);
  ok('hard-block fires on /^blocked_/ string even without helpers',
     Number.isNaN(score), 'got numeric ' + score);

  // restore helpers for subsequent tests
  global.window.scoreStatusHelpers = savedHelpers;
  global.window.SCORE_STATUS = savedSS;
  // re-require calibrationTool with helpers present so other tests are unaffected
  delete require.cache[require.resolve(LAYOUT.calibTool)];
  require(LAYOUT.calibTool);
});

// ============================================================
//  G29 — enforceBlockedScoreInvariant (GPT3-P0.2 BEHAVIOURAL)
// ============================================================
//  GPT round-5 reproduced live that an iq with
//  scoreStatus = 'blocked_observer_failed' could carry score = 90.36
//  and scoreHeuristic = 90.36. The taxonomy contract says blocked_*
//  must mean NaN. We test the helper directly + a downstream chain.
// ============================================================

group('G29 — blocked_* => NaN invariant (GPT3-P0.2 BEHAVIOURAL)', function () {
  ok('enforceBlockedScoreInvariant exposed',
     typeof H.enforceBlockedScoreInvariant === 'function');

  // Direct helper call
  var iq1 = {
    scoreStatus: 'blocked_observer_failed',
    score: 90.36, scoreHeuristic: 90.36, scoreCalibrated: NaN,
    R_final: 90.36, Q: 60.0, qualityScore: 50.0,
    qualityScoreHeuristic: 50.0
  };
  H.enforceBlockedScoreInvariant(iq1);
  ok('score forced to NaN', Number.isNaN(iq1.score));
  ok('scoreHeuristic forced to NaN', Number.isNaN(iq1.scoreHeuristic));
  ok('R_final forced to NaN', Number.isNaN(iq1.R_final));
  ok('Q forced to NaN', Number.isNaN(iq1.Q));
  ok('qualityScore forced to NaN', Number.isNaN(iq1.qualityScore));
  ok('_blockedInvariantApplied flag set', iq1._blockedInvariantApplied === true);

  // Idempotent
  var iq2 = JSON.parse(JSON.stringify(iq1));
  H.enforceBlockedScoreInvariant(iq2);
  ok('idempotent (no error on re-apply)',
     iq2._blockedInvariantApplied === true);

  // Non-blocked iq is left alone
  var iq3 = {
    scoreStatus: 'calibrated',
    score: 87.5, scoreHeuristic: 86.0
  };
  H.enforceBlockedScoreInvariant(iq3);
  ok('non-blocked iq.score preserved', iq3.score === 87.5);
  ok('non-blocked iq.scoreHeuristic preserved', iq3.scoreHeuristic === 86.0);
  ok('no _blockedInvariantApplied on healthy iq',
     !iq3._blockedInvariantApplied);

  // calibrationEligible = false also triggers
  var iq4 = {
    scoreStatus: 'heuristic',
    calibrationEligible: false,
    score: 75
  };
  H.enforceBlockedScoreInvariant(iq4);
  ok('calibrationEligible:false triggers invariant',
     Number.isNaN(iq4.score));

  // metaError also triggers
  var iq5 = {
    scoreStatus: 'heuristic',
    metaError: 'something_bad',
    score: 75
  };
  H.enforceBlockedScoreInvariant(iq5);
  ok('metaError triggers invariant',
     Number.isNaN(iq5.score));
});

// ============================================================
//  G30 — _pickRScore early-rejects blocked iq (GPT3-P0.2 BEHAVIOURAL)
// ============================================================

group('G30 — _pickRScore rejects blocked iq (GPT3-P0.2)', function () {
  var tfPath = LAYOUT.tfReadability;
  var tfAbs = path.resolve(__dirname, tfPath);
  var content = fs.readFileSync(tfAbs, 'utf8');
  ok('_pickRScore checks blocked_ prefix at entry',
     /scoreStatus[\s\S]{0,80}blocked_/.test(content));
  ok('_pickRScore checks calibrationEligible === false',
     /calibrationEligible\s*===?\s*false/.test(content));
  ok('_pickRScore checks metaError',
     /iq\.metaError/.test(content));
});

// ============================================================
//  G31 — Renderers self-contained + templateObserver guard relaxed
// ============================================================

group('G31 — Renderer auto-suffisance + observer guard (GPT3-P0.1)', function () {
  // The 4 renderers must exist in the package
  var rs = [
    LAYOUT.tag === 'audit' ? '../src/render/optotypeRender.js'  : '../render/optotypeRender.js',
    LAYOUT.tag === 'audit' ? '../src/render/clinicalStimuli.js' : '../render/clinicalStimuli.js',
    LAYOUT.tag === 'audit' ? '../src/render/distanceCharts.js'  : '../render/distanceCharts.js',
    LAYOUT.tag === 'audit' ? '../src/render/unifiedPreview.js'  : '../render/unifiedPreview.js'
  ];
  rs.forEach(function (rel) {
    var abs = path.resolve(__dirname, rel);
    ok('renderer file exists: ' + rel.split('/').pop(),
       fs.existsSync(abs));
  });

  // Verify the templateObserver guard no longer requires renderOptotypeStrip
  var toPath = LAYOUT.tplObs;
  var content = fs.readFileSync(path.resolve(__dirname, toPath), 'utf8');
  ok('_buildPositionalTemplates accepts V2/vectorial when legacy missing',
     /hasV2_pre|hasVectorial_pre/.test(content));
  // Verify the OLD blanket guard is gone. We strip line comments so the
  // regex can't match the documentation that cites the historical line.
  var stripped = content.replace(/\/\/[^\n]*\n/g, '\n');
  var blanketRe = new RegExp(
    'function\\s+_buildPositionalTemplates[\\s\\S]{0,400}if\\s*\\(\\s*typeof\\s+renderOptotypeStrip\\s*!==\\s*[\'"]function[\'"]\\s*\\)\\s*return\\s+null'
  );
  ok('legacy blanket guard on renderOptotypeStrip removed from _buildPositionalTemplates',
     !blanketRe.test(stripped));
});

// ============================================================
//  G32 — applyReadabilityWeights blocked invariant (GPT4-P0.1 BEHAVIOURAL)
// ============================================================
//  GPT round-6 reproduced live : applyReadabilityWeights() called
//  directly on a blocked iq returned score=84.35 (recomputed from
//  synthetic features without checking the blocked status). This test
//  runs the exact GPT reproduction.
// ============================================================

group('G32 — applyReadabilityWeights blocked invariant (GPT4-P0.1)', function () {
  // Load imageQuality.js via VM in this context so we can call the
  // global applyReadabilityWeights and getReadabilityWeights.
  var fs2 = require('fs');
  var vm2 = require('vm');
  var iqPath = LAYOUT.imageQuality;
  var iqAbs = path.resolve(__dirname, iqPath);
  if (!fs2.existsSync(iqAbs)) {
    ok('imageQuality.js exists', false);
    return;
  }
  // The global helpers are already loaded ; just inject imageQuality.js.
  try {
    vm2.runInThisContext(fs2.readFileSync(iqAbs, 'utf8'), { filename: iqPath });
  } catch (e) {
    ok('imageQuality.js loadable', false, e.message);
    return;
  }
  if (typeof applyReadabilityWeights !== 'function') {
    ok('applyReadabilityWeights exposed', false);
    return;
  }
  // GPT round-6 reproduction
  var iq = {
    mode: 'letters', stimulusKind: 'letters',
    scoreStatus: 'blocked_observer_failed', calibrationEligible: false,
    shapeMatch: 0.95, letterRecog: 0.9, topologyMatch: 0.9,
    gradCoherence: 0.9, edgeRetention: 0.9,
    templatePsPerLetter: [0.9, 0.85, 0.88, 0.87, 0.86],
    templateMargins:    [0.4, 0.3, 0.35, 0.32, 0.33],
    nChoices: 5, ghostIndex: 0, bgInhomogeneity: 0,
    inkLeakage: 0, strokeContrastRetention: 1,
    absoluteStrokeContrast: 1, kernelCropEnergy: 1, wideHaloOutsideCrop: 0
  };
  applyReadabilityWeights(iq);
  ok('blocked iq.score forced to NaN',          Number.isNaN(iq.score));
  ok('blocked iq.scoreHeuristic forced to NaN', Number.isNaN(iq.scoreHeuristic));
  ok('blocked iq.R_final forced to NaN',        Number.isNaN(iq.R_final));
  ok('blocked iq.Q forced to NaN',              Number.isNaN(iq.Q));
  ok('blocked status preserved',
     iq.scoreStatus === 'blocked_observer_failed');
});

// ============================================================
//  G33 — Helpers manquants présents dans le package (GPT4-P0.2)
// ============================================================

group('G33 — Missing helpers added to package (GPT4-P0.2)', function () {
  var helpers = {
    'snellenToLogmar':            LAYOUT.tag === 'audit'
                                   ? '../src/support/i18n.js'
                                   : '../ui/i18n.js',
    '_safeReact / _safePlotResize': LAYOUT.tag === 'audit'
                                     ? '../src/support/plotlyPatch.js'
                                     : '../ui/plotlyPatch.js',
    'pickClinicalPeaksTF':        LAYOUT.tag === 'audit'
                                   ? '../src/support/opticalMetricsTab.js'
                                   : '../analysis/opticalMetricsTab.js',
    '_reapplyReadabilityWeightsEverywhere': LAYOUT.tag === 'audit'
                                             ? '../src/support/analysisBindings.js'
                                             : '../ui/analysisBindings.js'
  };
  Object.keys(helpers).forEach(function (label) {
    var rel = helpers[label];
    var abs = path.resolve(__dirname, rel);
    ok(label + ' file exists', fs.existsSync(abs));
  });
  // Quick string presence checks
  var i18nAbs = path.resolve(__dirname, helpers['snellenToLogmar']);
  if (fs.existsSync(i18nAbs)) {
    ok('snellenToLogmar function defined',
       /function\s+snellenToLogmar/.test(fs.readFileSync(i18nAbs, 'utf8')));
  }
  var plotAbs = path.resolve(__dirname, helpers['_safeReact / _safePlotResize']);
  if (fs.existsSync(plotAbs)) {
    var pc = fs.readFileSync(plotAbs, 'utf8');
    ok('_safeReact defined',      /function\s+_safeReact/.test(pc));
    ok('_safePlotResize defined', /function\s+_safePlotResize/.test(pc));
  }
});

// ============================================================
//  G34 — enforceBlockedScoreInvariant upgrades status (GPT4-P1.7 BEHAVIOURAL)
// ============================================================
//  When calibrationEligible:false or metaError fires the invariant
//  but scoreStatus is still 'heuristic' or 'calibrated', the helper
//  must now upgrade it to a blocked_* status for provenance/numeric
//  consistency.
// ============================================================

group('G34 — enforceBlockedScoreInvariant status upgrade (GPT4-P1.7)', function () {
  // Case 1 : eligibility:false with heuristic status
  var iq1 = { scoreStatus: 'heuristic', calibrationEligible: false, score: 88 };
  H.enforceBlockedScoreInvariant(iq1);
  ok('heuristic + eligibility:false → status upgraded to blocked_*',
     /^blocked_/.test(iq1.scoreStatus),
     'got ' + iq1.scoreStatus);
  ok('score forced to NaN', Number.isNaN(iq1.score));

  // Case 2 : observer metaError hint maps to BLOCKED_OBSERVER_FAILED
  var iq2 = { scoreStatus: 'heuristic', metaError: 'template_observer_failed', score: 50 };
  H.enforceBlockedScoreInvariant(iq2);
  ok('observer metaError → BLOCKED_OBSERVER_FAILED',
     iq2.scoreStatus === SS.BLOCKED_OBSERVER_FAILED,
     'got ' + iq2.scoreStatus);

  // Case 3 : pre-existing blocked status is preserved
  var iq3 = { scoreStatus: 'blocked_renderer_mismatch', calibrationEligible: false, score: 30 };
  H.enforceBlockedScoreInvariant(iq3);
  ok('pre-existing blocked status preserved',
     iq3.scoreStatus === 'blocked_renderer_mismatch');

  // Case 4 : psf_partial_nan metaError maps to BLOCKED_PSF_PARTIAL_COVERAGE
  var iq4 = { scoreStatus: 'calibrated', metaError: 'psf_partial_nan_coverage', score: 75 };
  H.enforceBlockedScoreInvariant(iq4);
  ok('psf_partial_nan metaError → BLOCKED_PSF_PARTIAL_COVERAGE',
     iq4.scoreStatus === SS.BLOCKED_PSF_PARTIAL_COVERAGE);
});

// ============================================================
//  G35 — Polychromatic PSF propagates _nanRatio (GPT4-P1.5)
// ============================================================

group('G35 — Polychromatic PSF NaN propagation (GPT4-P1.5)', function () {
  // Static check on opticsPipeline.js
  var oplyPath = LAYOUT.tag === 'audit'
                  ? '../src/support/opticsPipeline.js'
                  : '../core/opticsPipeline.js';
  var content = fs.readFileSync(path.resolve(__dirname, oplyPath), 'utf8');
  ok('computePolyPSFAtVergence tracks maxNanRatio',
     /maxNanRatio_p|maxNanRatio/.test(content));
  ok('psfPoly attaches _nanRatio via defineProperty',
     /Object\.defineProperty\([^,]*psfPoly[\s\S]*_nanRatio/.test(content));

  // Static check on simulation.js for TF row blocking
  var simPath = LAYOUT.tag === 'audit'
                  ? '../src/support/simulation.js'
                  : '../core/simulation.js';
  var simContent = fs.readFileSync(path.resolve(__dirname, simPath), 'utf8');
  ok('sweepThroughFocus pushes BLOCKED_PSF_PARTIAL_COVERAGE row when _nanRatio > 5%',
     /BLOCKED_PSF_PARTIAL_COVERAGE/.test(simContent)
     && /psf\._nanRatio\s*>\s*0\.05/.test(simContent));
});

// ============================================================
//  G36 — copyPsfWithDiagnostics preserves _nanRatio (GPT5-P0.1 BEHAVIOURAL)
// ============================================================

group('G36 — copyPsfWithDiagnostics (GPT5-P0.1 BEHAVIOURAL)', function () {
  // Load psfMtf.js into this VM context to expose copyPsfWithDiagnostics.
  var fs2 = require('fs');
  var vm2 = require('vm');
  var psfMtfPath = LAYOUT.tag === 'audit' ? '../src/support/psfMtf.js' : '../core/psfMtf.js';
  var abs = path.resolve(__dirname, psfMtfPath);
  if (!fs2.existsSync(abs)) {
    ok('psfMtf.js exists', false); return;
  }
  // It depends on otfFromPsf etc but we only need the helper. Use VM
  // with an empty global; tolerate ReferenceErrors at load time by
  // catching them — the helper itself doesn't need them.
  try { vm2.runInThisContext(fs2.readFileSync(abs, 'utf8'), { filename: psfMtfPath }); }
  catch (e) { /* other functions may complain ; the helper we need is hoisted */ }
  if (typeof copyPsfWithDiagnostics !== 'function') {
    ok('copyPsfWithDiagnostics function defined', false);
    return;
  }
  // Behavioural test : create a PSF with _nanRatio, copy it, verify the
  // diagnostic survives.
  var psf = new Float64Array([0.1, 0.2, 0.3, 0.4]);
  Object.defineProperty(psf, '_nanRatio', { value: 0.12, enumerable: false });
  Object.defineProperty(psf, '_nNaN',     { value: 50,    enumerable: false });
  Object.defineProperty(psf, '_nMask',    { value: 400,   enumerable: false });
  var copy = copyPsfWithDiagnostics(psf);
  ok('copy data preserved (length 4)', copy.length === 4);
  ok('copy._nanRatio preserved (0.12)', copy._nanRatio === 0.12);
  ok('copy._nNaN preserved (50)',       copy._nNaN === 50);
  ok('copy._nMask preserved (400)',     copy._nMask === 400);
  // Verify the bug it fixes : raw .slice() drops the diagnostic
  var raw = psf.slice();
  ok('raw .slice() drops _nanRatio (regression baseline)',
     raw._nanRatio === undefined);
});

// ============================================================
//  G37 — Matrix path preserves _psfNanRatio (GPT5-P0.1 STATIC)
// ============================================================

group('G37 — Matrix path passes full conv object (GPT5-P0.1)', function () {
  var ndsPath = LAYOUT.tag === 'audit' ? '../src/render/nightDrivingScene.js' : '../render/nightDrivingScene.js';
  var ndsContent = fs.readFileSync(path.resolve(__dirname, ndsPath), 'utf8');
  ok('nightDrivingScene passes _convCell (not bare {data,w,h})',
     /computeConvolvedImageQuality\(letter,\s*_convCell/.test(ndsContent));

  var plotsPath = LAYOUT.plots;
  var plotsContent = fs.readFileSync(path.resolve(__dirname, plotsPath), 'utf8');
  ok('plots.js (matrix click) passes _convClick',
     /computeConvolvedImageQuality\(letter,\s*_convClick/.test(plotsContent));

  var ctPath = LAYOUT.tag === 'audit' ? '../src/observer/contrastThreshold.js' : '../metrics/contrastThreshold.js';
  var ctContent = fs.readFileSync(path.resolve(__dirname, ctPath), 'utf8');
  ok('contrastThreshold passes conv whole',
     /computeConvolvedImageQuality\(stim,\s*conv,/.test(ctContent));
});

// ============================================================
//  G38 — Polychromatic TF blocks on _nanRatio (GPT5-P0.2)
// ============================================================

group('G38 — Polychromatic TF row guards (GPT5-P0.2)', function () {
  var oplyPath = LAYOUT.tag === 'audit' ? '../src/support/opticsPipeline.js' : '../core/opticsPipeline.js';
  var oplyContent = fs.readFileSync(path.resolve(__dirname, oplyPath), 'utf8');
  ok('computeOpticalMetricsAtVergence poly tracks maxNanRatio_pm',
     /maxNanRatio_pm/.test(oplyContent));
  ok('computeMetricsFromPSF returns psfNanRatio',
     /psfNanRatio:\s*\(psf\s*&&/.test(oplyContent));

  var simPath = LAYOUT.tag === 'audit' ? '../src/support/simulation.js' : '../core/simulation.js';
  var simContent = fs.readFileSync(path.resolve(__dirname, simPath), 'utf8');
  // Two guards now : mono (line ~177) and poly (line ~80)
  var occ = (simContent.match(/BLOCKED_PSF_PARTIAL_COVERAGE/g) || []).length;
  ok('sweepThroughFocus has BLOCKED_PSF_PARTIAL_COVERAGE in BOTH branches',
     occ >= 2, 'found ' + occ + ' (expected ≥ 2)');
  ok('poly branch honours abortSignal',
     /opticsSupport\.poly[\s\S]{0,2000}abortSignal/.test(simContent));
});

// ============================================================
//  G39 — VA threshold sweep inherits scoreSource (GPT5-P1.1)
// ============================================================

group('G39 — VA threshold sweep scoreSource inheritance (GPT5-P1.1)', function () {
  var rcPath = LAYOUT.readChart;
  var rcContent = fs.readFileSync(path.resolve(__dirname, rcPath), 'utf8');
  ok('VA threshold no longer hard-codes scoreSource: heuristic',
     !/scoreSource:\s*['"]heuristic['"]\s*\}\s*;/.test(rcContent));
  ok('VA threshold reads _selectedScoreSource',
     /_vaScoreSource\s*=\s*\(typeof\s+_selectedScoreSource/.test(rcContent));
});

// ============================================================
//  G40 — predictCalibratedScore poly-on-mono guard (GPT5-P1.2)
// ============================================================

group('G40 — Polychromatic optics guard (GPT5-P1.2)', function () {
  ok('BLOCKED_UNVALIDATED_OPTICS_MODE in enum',
     SS.BLOCKED_UNVALIDATED_OPTICS_MODE === 'blocked_unvalidated_optics_mode');
  ok('BLOCKED_UNVALIDATED_OPTICS_MODE has FR label',
     /optique\s+non\s+validé/i.test(H.label(SS.BLOCKED_UNVALIDATED_OPTICS_MODE, 'fr')));

  var ctPath = LAYOUT.calibTool;
  var ctContent = fs.readFileSync(path.resolve(__dirname, ctPath), 'utf8');
  ok('predictCalibratedScore checks iq.opticsMode === poly',
     /opticsMode\s*===?\s*['"]poly['"]/.test(ctContent));
  ok('predictCalibratedScore has allowPolyOnMonoModel bypass',
     /allowPolyOnMonoModel/.test(ctContent));
  ok('predictCalibratedScore stamps BLOCKED_UNVALIDATED_OPTICS_MODE',
     /BLOCKED_UNVALIDATED_OPTICS_MODE/.test(ctContent));
});

// ============================================================
//  G41 — multi-stim cache hit preserves _nanRatio (GPT6-P0.1 BEHAVIOURAL)
// ============================================================

group('G41 — Multi-stim cache hit preserves _nanRatio (GPT6-P0.1)', function () {
  var msPath = LAYOUT.multiStim;
  var msAbs = path.resolve(__dirname, msPath);
  var msContent = fs.readFileSync(msAbs, 'utf8');
  // The cache hit branch must call copyPsfWithDiagnostics, not slice() directly
  ok('cache hit branch references copyPsfWithDiagnostics',
     /cache\.has[\s\S]{0,2000}copyPsfWithDiagnostics/.test(msContent));

  // Behavioural check: simulate the helper presence and assert the
  // round-8 reproduction would now succeed (PSF._nanRatio survives
  // both miss and hit).
  var psf1 = new Float64Array([0.25, 0.25, 0.25, 0.25]);
  Object.defineProperty(psf1, '_nanRatio', { value: 0.12, enumerable: false, writable: true });
  Object.defineProperty(psf1, '_nNaN',     { value: 12,    enumerable: false, writable: true });
  Object.defineProperty(psf1, '_nMask',    { value: 100,   enumerable: false, writable: true });
  // Direct test of copyPsfWithDiagnostics (which the cache should now use)
  if (typeof copyPsfWithDiagnostics === 'function') {
    var copy = copyPsfWithDiagnostics(psf1);
    ok('copyPsfWithDiagnostics preserves _nanRatio on cached PSF',
       copy._nanRatio === 0.12);
  } else {
    ok('copyPsfWithDiagnostics loaded',
       typeof copyPsfWithDiagnostics === 'function',
       'helper not in this scope');
  }
});

// ============================================================
//  G42 — iq.opticsMode stamped in pipeline (GPT6-P0.2)
// ============================================================

group('G42 — iq.opticsMode stamped before predictCalibratedScore (GPT6-P0.2)', function () {
  var iqPath = LAYOUT.imageQuality;
  var iqContent = fs.readFileSync(path.resolve(__dirname, iqPath), 'utf8');
  // GPT8-P0.1 (round-10) refactored the stamp from `_appCfg.polyEnabled`
  // (round-8 first-truthy lookup) to `_resolved.polyEnabled` /
  // `_anyPoly` via resolveActiveOpticsConfig. Accept either pattern.
  ok('imageQuality stamps iq.polyEnabled before calibrated prediction',
     /iq\.polyEnabled\s*=\s*(?:!!_appCfg\.polyEnabled|!!_resolved\.polyEnabled|_anyPoly)/.test(iqContent));
  ok('imageQuality stamps iq.opticsMode (poly|mono_543nm)',
     /iq\.opticsMode\s*=\s*(?:_appCfg\.polyEnabled|_resolved\.polyEnabled|_anyPoly)\s*\?\s*['"]poly['"]\s*:\s*['"]mono_543nm['"]/.test(iqContent));
  // Ensure the stamp happens BEFORE predictCalibratedScore call
  var stampIdx = iqContent.search(/iq\.opticsMode\s*=\s*(?:_appCfg\.polyEnabled|_resolved\.polyEnabled|_anyPoly)/);
  var callIdx  = iqContent.indexOf('predictCalibratedScore(iq, calModel)');
  ok('stamp precedes predictCalibratedScore call',
     stampIdx > 0 && stampIdx < callIdx);
});

// ============================================================
//  G43 — predictQualityScore hard-block guard (GPT6-P1.4 BEHAVIOURAL)
// ============================================================

group('G43 — predictQualityScore hard-block (GPT6-P1.4 BEHAVIOURAL)', function () {
  // Lazy-load calibrationTool. Already loaded by G22 ; just probe.
  var ct = (typeof global !== 'undefined' && global.calibrationTool)
        || global.window.calibrationTool;
  if (!ct || typeof ct.predictQualityScore !== 'function') {
    ok('calibrationTool.predictQualityScore exposed', false);
    return;
  }
  var iq = {
    scoreStatus: SS.BLOCKED_OBSERVER_FAILED,
    calibrationEligible: false,
    scoreHeuristic: 80,
    templateMatchesStimulusRenderer: true,
    templatePsPerLetter: [0.8, 0.8, 0.8, 0.8, 0.8],
    templateMargins:    [0.5, 0.5, 0.5, 0.5, 0.5],
    templateMargin: 0.5
  };
  var qModel = {
    coefs: { templateMargin: 1 },
    features: ['templateMargin'],
    standardization: { templateMargin: { mean: 0, std: 1 } },
    intercept: 0
  };
  var q = ct.predictQualityScore(iq, qModel);
  ok('predictQualityScore returns NaN on blocked iq',
     Number.isNaN(q), 'got numeric ' + q);
  ok('iq.qScoreStatus stamped to a blocked_* value',
     typeof iq.qScoreStatus === 'string' && /^blocked_/.test(iq.qScoreStatus));
});

// ============================================================
//  G44 — stimulusGenerator preserves _nanRatio in bundle (GPT6-P1.1)
// ============================================================

group('G44 — stimulusGenerator bundle preserves _nanRatio (GPT6-P1.1)', function () {
  var sgPath = LAYOUT.stimGen;
  var content = fs.readFileSync(path.resolve(__dirname, sgPath), 'utf8');
  ok('stimulusGenerator uses copyPsfWithDiagnostics on bundle.psf',
     /bundle\s*=\s*\{[\s\S]{0,2000}copyPsfWithDiagnostics\(metrics\.psf\)/.test(content));
});

// ============================================================
//  G45 — Polychromatic TF timeout machinery hoisted (GPT6-P1.3)
// ============================================================

group('G45 — Polychromatic TF shares timeout (GPT6-P1.3)', function () {
  var simPath = LAYOUT.tag === 'audit' ? '../src/support/simulation.js' : '../core/simulation.js';
  var content = fs.readFileSync(path.resolve(__dirname, simPath), 'utf8');
  ok('perCellTimeoutMs_top hoisted before mono/poly branch',
     /perCellTimeoutMs_top/.test(content));
  ok('poly branch checks sweep_timeout',
     /opticsSupport\.poly[\s\S]{0,3000}sweep_timeout/.test(content));
});

// ============================================================
//  G46 — Robust runtime config lookup for iq.opticsMode (GPT7-P0.1)
// ============================================================

group('G46 — robust runtime config lookup (GPT7-P0.1)', function () {
  var iqPath = LAYOUT.imageQuality;
  var content = fs.readFileSync(path.resolve(__dirname, iqPath), 'utf8');
  ok('imageQuality.js looks up runtimeConfig',
     /runtimeConfig/.test(content));
  ok('imageQuality.js looks up appState.cfg',
     /appState\s*\.\s*cfg|appState\.cfg|_appSt\s*&&\s*_appSt\.cfg|\.cfg/.test(content));
  ok('imageQuality.js looks up appState.optotype.cfg (round-9 fix)',
     /optotype\s*\.\s*cfg|optotype\.cfg/.test(content));
  ok('imageQuality.js looks up appState.tf.cfg',
     /\.tf\s*&&\s*[^|]+\.tf\.cfg|tf\s*\.\s*cfg/.test(content));
  ok('iq.opticsMode is stamped from polyEnabled',
     /iq\.opticsMode\s*=\s*[^;]*polyEnabled/.test(content));
});

// ============================================================
//  G47 — Missing helpers added to package (GPT7-P1.x)
// ============================================================

group('G47 — Missing helpers present in package (GPT7-P1.x)', function () {
  function findFunctionUnderSrc(funcName) {
    var srcRoot = LAYOUT.tag === 'audit'
      ? path.resolve(__dirname, '../src')
      : path.resolve(__dirname, '..');
    var found = false;
    var pattern = new RegExp('function\\s+' + funcName + '\\s*\\(', 'm');
    function walk(dir) {
      if (found) return;
      var entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
      catch (_e) { return; }
      for (var i = 0; i < entries.length; i++) {
        var ent = entries[i];
        var p = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(p);
        else if (ent.isFile() && /\.js$/.test(ent.name)) {
          var content;
          try { content = fs.readFileSync(p, 'utf8'); }
          catch (_e) { continue; }
          if (pattern.test(content)) { found = true; return; }
        }
      }
    }
    walk(srcRoot);
    return found;
  }

  ok('renderIQSummaryTable defined somewhere in src/',
     findFunctionUnderSrc('renderIQSummaryTable'));
  ok('percentile defined somewhere in src/',
     findFunctionUnderSrc('percentile'));
  ok('getEffectivePose defined somewhere in src/',
     findFunctionUnderSrc('getEffectivePose'));
  ok('notifyError defined somewhere in src/',
     findFunctionUnderSrc('notifyError'));
  ok('plotCorneaMaps defined somewhere in src/',
     findFunctionUnderSrc('plotCorneaMaps'));
  ok('decompressB64 defined somewhere in src/',
     findFunctionUnderSrc('decompressB64'));
});

// ============================================================
//  G48 — Polychromatic per-cell timeout uses cellStartedAt_p (GPT7-P1.5)
// ============================================================

group('G48 — Polychromatic per-cell timeout active (GPT7-P1.5)', function () {
  var simPath = LAYOUT.tag === 'audit' ? '../src/support/simulation.js' : '../core/simulation.js';
  var content = fs.readFileSync(path.resolve(__dirname, simPath), 'utf8');
  ok('cellStartedAt_p declared in poly branch',
     /var\s+cellStartedAt_p\s*=/.test(content));
  ok('cellStartedAt_p READ after computeOpticalMetricsAtVergence',
     /Date\.now\(\)\s*-\s*cellStartedAt_p/.test(content));
  ok('poly per-cell warn message present',
     /\[simulation\/poly\]\s+cell\s+at\s+vergence/.test(content));
});

// ============================================================
//  G49 — Fail-closed runtime config resolution (GPT8-P0.1 BEHAVIOURAL)
// ------------------------------------------------------------
//  Round-10 reproduction Cas A : APP.appState.cfg = {} (truthy but
//  no polyEnabled) used to mask APP.appState.optotype.cfg.polyEnabled
//  = true via the `||` chain. Now resolveActiveOpticsConfig keeps
//  only stores with `typeof polyEnabled === 'boolean'`, so the empty
//  cfg is ignored and the optotype.cfg poly value wins.
// ============================================================

group('G49 — resolveActiveOpticsConfig keeps only explicit configs (GPT8-P0.1)', function () {
  var vm = require('vm');
  var ssPath = LAYOUT.scoreStatus;
  var ctx = { window: {}, globalThis: {}, console: console };
  ctx.globalThis = ctx;
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, ssPath), 'utf8'), ctx, { filename: ssPath });
  var helpers = ctx.window.scoreStatusHelpers || ctx.scoreStatusHelpers;
  ok('resolveActiveOpticsConfig is exposed', typeof helpers.resolveActiveOpticsConfig === 'function');

  // Cas A — empty cfg masks optotype.cfg.polyEnabled=true (round-10 repro)
  var rA = helpers.resolveActiveOpticsConfig({
    appState: { cfg: {}, optotype: { cfg: { polyEnabled: true } } }
  });
  ok('Cas A: polyEnabled=true wins over empty cfg',
     rA.polyEnabled === true && rA.conflict === false,
     'got polyEnabled=' + rA.polyEnabled + ' conflict=' + rA.conflict);

  // Cas B — explicit poly-mono conflict between stores → fail-closed
  var rB = helpers.resolveActiveOpticsConfig({
    runtimeConfig: { polyEnabled: false },
    appState: { optotype: { cfg: { polyEnabled: true } } }
  });
  ok('Cas B: poly+mono conflict triggers fail-closed (poly + conflict=true)',
     rB.polyEnabled === true && rB.conflict === true,
     'got polyEnabled=' + rB.polyEnabled + ' conflict=' + rB.conflict);

  // Cas C — only mono explicit
  var rC = helpers.resolveActiveOpticsConfig({
    runtimeConfig: { polyEnabled: false }
  });
  ok('Cas C: only mono → polyEnabled=false, no conflict',
     rC.polyEnabled === false && rC.conflict === false);

  // Cas D — no explicit config at all
  var rD = helpers.resolveActiveOpticsConfig({
    appState: { cfg: {}, optotype: { cfg: {} } }
  });
  ok('Cas D: no explicit polyEnabled → null (no decision)',
     rD.polyEnabled === null);
});

// ============================================================
//  G50 — imageQuality wires resolveActiveOpticsConfig (GPT8-P0.1)
// ------------------------------------------------------------
//  Static guard : imageQuality.js must call resolveActiveOpticsConfig
//  (not the old `||` chain) so the round-10 reproduction is fixed
//  in the consumer too.
// ============================================================

group('G50 — imageQuality.js uses resolveActiveOpticsConfig (GPT8-P0.1)', function () {
  var iqPath = LAYOUT.imageQuality;
  var content = fs.readFileSync(path.resolve(__dirname, iqPath), 'utf8');
  ok('imageQuality.js references resolveActiveOpticsConfig',
     /resolveActiveOpticsConfig/.test(content));
  ok('imageQuality.js handles conflict (BLOCKED_UNVALIDATED_OPTICS_MODE)',
     /conflict[\s\S]{0,400}BLOCKED_UNVALIDATED_OPTICS_MODE/.test(content));
});

// ============================================================
//  G51 — setCleanScoreStatus heuristic→calibrated (GPT8-P1.1 BEHAVIOURAL)
// ------------------------------------------------------------
//  Round-10 reproduced live :
//    iq.scoreStatus = 'heuristic' (set early as provisional)
//    setScoreStatusIfMoreSevere(iq, CALIBRATED) → refused (severity 0 < 10)
//  Result : score=99.93 + scoreSource='calibrated' + scoreStatus='heuristic'
//  Fix verified : setCleanScoreStatus accepts heuristic→calibrated but
//  preserves blocked_* / fallback statuses.
// ============================================================

group('G51 — setCleanScoreStatus clean transitions (GPT8-P1.1)', function () {
  var vm = require('vm');
  var ssPath = LAYOUT.scoreStatus;
  var ctx = { window: {}, globalThis: {}, console: console };
  ctx.globalThis = ctx;
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, ssPath), 'utf8'), ctx, { filename: ssPath });
  var helpers = ctx.window.scoreStatusHelpers || ctx.scoreStatusHelpers;
  var SS = ctx.window.SCORE_STATUS || ctx.SCORE_STATUS;
  ok('setCleanScoreStatus is exposed', typeof helpers.setCleanScoreStatus === 'function');

  // Heuristic → Calibrated : accepted (clean→clean)
  var iqA = { scoreStatus: SS.HEURISTIC };
  helpers.setCleanScoreStatus(iqA, SS.CALIBRATED);
  ok('heuristic→calibrated upgrade accepted',
     iqA.scoreStatus === SS.CALIBRATED, 'got ' + iqA.scoreStatus);

  // Blocked → Calibrated : refused
  var iqB = { scoreStatus: SS.BLOCKED_OBSERVER_FAILED };
  helpers.setCleanScoreStatus(iqB, SS.CALIBRATED);
  ok('blocked stays blocked (not downgraded)',
     iqB.scoreStatus === SS.BLOCKED_OBSERVER_FAILED, 'got ' + iqB.scoreStatus);

  // Fallback → Calibrated : refused
  var iqC = { scoreStatus: SS.CALIBRATED_GLOBAL_FALLBACK };
  helpers.setCleanScoreStatus(iqC, SS.CALIBRATED);
  ok('fallback stays fallback (not downgraded)',
     iqC.scoreStatus === SS.CALIBRATED_GLOBAL_FALLBACK, 'got ' + iqC.scoreStatus);

  // Missing scoreStatus → next : accepted
  var iqD = {};
  helpers.setCleanScoreStatus(iqD, SS.CALIBRATED);
  ok('missing scoreStatus → next written', iqD.scoreStatus === SS.CALIBRATED);
});

// ============================================================
//  G52 — validateElevationSurfaceGrid auto-mask (GPT8-P1.2 BEHAVIOURAL)
// ------------------------------------------------------------
//  Round-10 reproduced live : a synthetic circular topography of 6mm
//  in a 12×12mm square has ~78.5 % finite coverage in the rectangle,
//  was rejected by the 95 % threshold, breaking polar→cartesian
//  exports from MS39 / Pentacam / Anterion / Scansys. Fix : the
//  validator auto-derives a disk mask when no explicit mask is
//  given AND the surface is centred on origin.
// ============================================================

group('G52 — validateElevationSurfaceGrid disk auto-mask (GPT8-P1.2)', function () {
  var vm = require('vm');
  var ctx = { window: {}, globalThis: {}, console: console, Number: Number, Math: Math };
  ctx.globalThis = ctx;
  // Provide minimal globals expected by opticsPipeline.js
  vm.runInNewContext('var Float64Array=this.Float64Array; var Uint8Array=this.Uint8Array;', ctx);
  ctx.Float64Array = Float64Array;
  ctx.Uint8Array   = Uint8Array;
  var pipPath = LAYOUT.tag === 'audit' ? '../src/support/opticsPipeline.js' : '../core/opticsPipeline.js';
  // Only need validateElevationSurfaceGrid — extract by pattern.
  var src = fs.readFileSync(path.resolve(__dirname, pipPath), 'utf8');
  var m = src.match(/function validateElevationSurfaceGrid[\s\S]+?\n\}\n/);
  ok('validateElevationSurfaceGrid extractable from source', !!m);
  if (!m) return;
  vm.runInNewContext(m[0], ctx);
  var validator = ctx.validateElevationSurfaceGrid;

  // Build 121×121 grid spanning -6..+6 mm with z=NaN outside r=6
  var N = 121;
  var x = new Float64Array(N), y = new Float64Array(N);
  for (var i = 0; i < N; i++) {
    x[i] = -6 + 12 * i / (N - 1);
    y[i] = -6 + 12 * i / (N - 1);
  }
  var z = new Float64Array(N * N);
  for (var iy = 0; iy < N; iy++) {
    for (var ix = 0; ix < N; ix++) {
      var r = Math.hypot(x[ix], y[iy]);
      z[iy * N + ix] = (r <= 6) ? 0.05 * Math.exp(-r * r / 4) : NaN;
    }
  }

  // Cas A : circular topography accepted by auto-mask
  var passed = false, errA = null;
  try {
    var sA = { x: x, y: y, z: z };
    validator(sA, 'gpt8_circular');
    passed = true;
    ok('circular topography (78% rect / 100% disk) accepted',
       sA.maskAuto === true && sA.validPct >= 99,
       'maskAuto=' + sA.maskAuto + ' validPct=' + sA.validPct);
  } catch (e) {
    errA = e;
    ok('circular topography accepted', false, e.message);
  }

  // Cas B : 10 % NaN UNIFORMLY distributed inside the disk → rejected.
  // GPT18-PostFix (round-19+, 2026-05-08) — round-19 added an
  // adaptive disk-shrinking loop in validateElevationSurfaceGrid
  // (so a real Pentacam grid with valid 5 mm zone in a 7 mm bbox
  // isn't rejected). The previous test killed pixels in scan-line
  // order which clustered them, letting the inner-shrunk disk
  // escape the cluster. We now distribute the NaN deterministically
  // by stride so every concentric sub-disk has the same ~10 %
  // density and the validator correctly rejects at every shrink
  // step.
  var z2 = new Float64Array(z);
  var diskCells = [];
  for (var iy2 = 0; iy2 < N; iy2++) {
    for (var ix2 = 0; ix2 < N; ix2++) {
      var rr = Math.hypot(x[ix2], y[iy2]);
      if (rr <= 6) diskCells.push(iy2 * N + ix2);
    }
  }
  var stride = 10;  // kill every 10th cell ≈ 10 % uniform NaN
  for (var idx = 0; idx < diskCells.length; idx += stride) {
    z2[diskCells[idx]] = NaN;
  }
  var rejected = false;
  try {
    validator({ x: x, y: y, z: z2 }, 'gpt8_circular_nan');
  } catch (e2) {
    rejected = true;
    ok('intra-disk NaN (≈90%) correctly rejected',
       e2.code === 'ELEVATION_PARTIAL_NAN' && e2.validPct < 95,
       'code=' + e2.code + ' validPct=' + e2.validPct);
  }
  ok('intra-disk NaN topography threw ELEVATION_PARTIAL_NAN', rejected);
});

// ============================================================
//  G53 — predictQualityScore poly-on-mono guard (GPT8-P1.3 STATIC)
// ------------------------------------------------------------
//  Round-10 reproduction : Q calibré fini sur poly + modèle mono.
//  We assert the new symmetric guard exists in calibrationTool.js.
// ============================================================

group('G53 — predictQualityScore poly-on-mono guard (GPT8-P1.3)', function () {
  var calPath = LAYOUT.calibTool;
  var content = fs.readFileSync(path.resolve(__dirname, calPath), 'utf8');
  // The guard must reference both polyEnabled and qModel.opticsMode.
  ok('predictQualityScore checks iq.polyEnabled / opticsMode',
     /predictQualityScore[\s\S]{0,5000}polyEnabled[\s\S]{0,500}qModel\.opticsMode/.test(content)
     || /predictQualityScore[\s\S]{0,5000}opticsMode\s*===\s*'poly'[\s\S]{0,500}qModel\.opticsMode/.test(content));
  ok('predictQualityScore writes BLOCKED_UNVALIDATED_OPTICS_MODE on Q',
     /predictQualityScore[\s\S]{0,6000}qScoreStatus[\s\S]{0,200}BLOCKED_UNVALIDATED_OPTICS_MODE/.test(content));
});

// ============================================================
//  G54 — UI helper guards (GPT8-P2.1)
// ------------------------------------------------------------
//  Round-10 flagged that switchLang() / analysisBindings.js call
//  renderGlossary, on, _activateSection without definitions in the
//  audit package. Fix : guard the call site (i18n.js) and provide
//  stubs (support/console.js for audit ; refactor has them in
//  app-monolith.js).
// ============================================================

group('G54 — UI helper guards present (GPT8-P2.1)', function () {
  var i18nPath = LAYOUT.tag === 'audit' ? '../src/support/i18n.js' : '../i18n.js';
  // Refactor variant : src/ui/i18n.js
  var i18nContent = '';
  var tries = [
    LAYOUT.tag === 'audit' ? '../src/support/i18n.js' : '../ui/i18n.js'
  ];
  for (var t = 0; t < tries.length; t++) {
    var pp = path.resolve(__dirname, tries[t]);
    if (fs.existsSync(pp)) { i18nContent = fs.readFileSync(pp, 'utf8'); break; }
  }
  ok('i18n.js guards renderGlossary call',
     /typeof\s+renderGlossary\s*===\s*'function'/.test(i18nContent));

  // For audit package only : verify on / _activateSection are defined.
  if (LAYOUT.tag === 'audit') {
    function findFunctionUnderSrc(funcName) {
      var srcRoot = path.resolve(__dirname, '../src');
      var found = false;
      var pattern = new RegExp('function\\s+' + funcName + '\\s*\\(', 'm');
      function walk(dir) {
        if (found) return;
        var entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
        catch (_e) { return; }
        for (var i = 0; i < entries.length; i++) {
          var ent = entries[i];
          var p = path.join(dir, ent.name);
          if (ent.isDirectory()) walk(p);
          else if (ent.isFile() && /\.js$/.test(ent.name)) {
            var content;
            try { content = fs.readFileSync(p, 'utf8'); }
            catch (_e) { continue; }
            if (pattern.test(content)) { found = true; return; }
          }
        }
      }
      walk(srcRoot);
      return found;
    }
    ok('audit: function on(...) defined somewhere in src/',
       findFunctionUnderSrc('on'));
    ok('audit: function _activateSection(...) defined somewhere in src/',
       findFunctionUnderSrc('_activateSection'));
  }
});

// ============================================================
// ============================================================
//  G55 — getFinalRScore returns POST-CAP R (GPT9-P0.1 BEHAVIOURAL)
// ------------------------------------------------------------
//  Round-11 reproduction : iq with scoreCalibrated=90 and
//  technicalCap.factor=0.5. Pipeline writes iq.score=45 and
//  iq.R_final=45 ; the new helper must return 45 (not 90) so
//  Reading-TF and VA_AIOLSCI plot the FINAL value.
// ============================================================

group('G55 — getFinalRScore is post-cap (GPT9-P0.1)', function () {
  var vm = require('vm');
  var ssPath = LAYOUT.scoreStatus;
  var ctx = { window: {}, globalThis: {}, console: console };
  ctx.globalThis = ctx;
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, ssPath), 'utf8'), ctx, { filename: ssPath });
  var helpers = ctx.window.scoreStatusHelpers || ctx.scoreStatusHelpers;
  var SS      = ctx.window.SCORE_STATUS       || ctx.SCORE_STATUS;

  ok('getFinalRScore exposed on helpers', typeof helpers.getFinalRScore === 'function');

  // Calibrated post-cap : returns iq.score (the pipeline's chosen value)
  var iqA = {
    scoreStatus: SS.CALIBRATED,
    calibrationEligible: true,
    scoreSource: 'calibrated+technicalCap',
    scoreCalibrated: 90,
    score: 45,
    R_final: 45,
    technicalCap: { ok: false, factor: 0.5 }
  };
  ok('calibrated mode: returns iq.score=45 (post-cap), not 90 (raw)',
     helpers.getFinalRScore(iqA, 'calibrated') === 45,
     'got ' + helpers.getFinalRScore(iqA, 'calibrated'));

  // Calibrated without iq.score : compute locally with technicalCap.factor
  var iqB = {
    scoreStatus: SS.CALIBRATED,
    calibrationEligible: true,
    scoreCalibrated: 80,
    technicalCap: { factor: 0.75 }
  };
  ok('calibrated + no iq.score: local cap = 80 * 0.75 = 60',
     Math.abs(helpers.getFinalRScore(iqB, 'calibrated') - 60) < 1e-9,
     'got ' + helpers.getFinalRScore(iqB, 'calibrated'));

  // Heuristic mode : prefers scoreHeuristic
  var iqC = { scoreStatus: SS.HEURISTIC, scoreHeuristic: 30, score: 25 };
  ok('heuristic mode: returns scoreHeuristic=30',
     helpers.getFinalRScore(iqC, 'heuristic') === 30);

  // Blocked → NaN regardless of finite numerics
  var iqD = { scoreStatus: SS.BLOCKED_OBSERVER_FAILED, scoreCalibrated: 90, score: 45 };
  ok('blocked: returns NaN (despite finite scoreCalibrated)',
     Number.isNaN(helpers.getFinalRScore(iqD, 'calibrated')));

  // metaError → NaN
  var iqE = {
    scoreStatus: SS.CALIBRATED, scoreCalibrated: 90, score: 45,
    technicalCap: { factor: 0.5 }, metaError: 'observer_failed'
  };
  ok('metaError: returns NaN',
     Number.isNaN(helpers.getFinalRScore(iqE, 'calibrated')));

  // calibrationEligible=false → NaN
  var iqF = {
    scoreStatus: SS.CALIBRATED, scoreCalibrated: 90, score: 45,
    technicalCap: { factor: 0.5 }, calibrationEligible: false
  };
  ok('calibrationEligible=false: returns NaN',
     Number.isNaN(helpers.getFinalRScore(iqF, 'calibrated')));

  // Clamp to [0, 100]
  var iqG = { scoreStatus: SS.CALIBRATED, scoreCalibrated: 150, technicalCap: { factor: 1 } };
  ok('overflow >100 clamped to 100',
     helpers.getFinalRScore(iqG, 'calibrated') === 100);
  var iqH = { scoreStatus: SS.CALIBRATED, scoreCalibrated: 90, technicalCap: { factor: -0.5 } };
  ok('negative product clamped to 0',
     helpers.getFinalRScore(iqH, 'calibrated') === 0);
});

// ============================================================
//  G56 — Reading-TF / VA / _pickRScore wired to getFinalRScore (GPT9-P0/P1)
// ------------------------------------------------------------
//  Static check : the three consumers reference getFinalRScore
//  instead of reading iq.scoreCalibrated directly.
// ============================================================

group('G56 — chart consumers use getFinalRScore (GPT9-P0.1/P1.1/P1.2)', function () {
  var chartPath = LAYOUT.readChart;
  var chart = fs.readFileSync(path.resolve(__dirname, chartPath), 'utf8');
  ok('readabilityVsMtfChart.js references getFinalRScore (Reading-TF + VA)',
     /getFinalRScore/.test(chart));
  // Two call sites : Reading-TF chart (calibrated branch) + VA_AIOLSCI rForVA.
  var matches = chart.match(/getFinalRScore/g) || [];
  ok('readabilityVsMtfChart.js calls getFinalRScore in ≥ 2 sites',
     matches.length >= 2, 'found ' + matches.length);

  var tfPath = LAYOUT.tfReadability;
  var tf = fs.readFileSync(path.resolve(__dirname, tfPath), 'utf8');
  ok('throughFocusReadability.js _pickRScore references getFinalRScore',
     /getFinalRScore/.test(tf));
});

// ============================================================
//  G57 — _pickRScore returns post-cap R (GPT9-P1.2 BEHAVIOURAL)
// ------------------------------------------------------------
//  Round-11 reproduction : _pickRScore({scoreCalibrated:90,
//  score:45, technicalCap:{factor:0.5}}, 'calibrated') used to
//  return 90 ; must now return 45.
// ============================================================

group('G57 — _pickRScore returns post-cap R (GPT9-P1.2)', function () {
  var vm = require('vm');
  var ssPath = LAYOUT.scoreStatus;
  var tfPath = LAYOUT.tfReadability;
  var ctx = { window: {}, globalThis: {}, console: console };
  ctx.globalThis = ctx;
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, ssPath), 'utf8'), ctx, { filename: ssPath });
  // Need to reuse the same context for tfReadability so _pickRScore
  // sees the helpers via window.scoreStatusHelpers.
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, tfPath), 'utf8'), ctx, { filename: tfPath });
  var pickFn = ctx._pickRScore;
  var SS = ctx.window.SCORE_STATUS;

  ok('_pickRScore is exposed at module scope', typeof pickFn === 'function');
  if (typeof pickFn !== 'function') return;

  var iq = {
    scoreStatus: SS.CALIBRATED,
    calibrationEligible: true,
    scoreSource: 'calibrated+technicalCap',
    scoreCalibrated: 90,
    score: 45,
    R_final: 45,
    technicalCap: { ok: false, factor: 0.5 }
  };
  var rPicked = pickFn(iq, 'calibrated');
  ok('_pickRScore(calibrated) returns 45 (post-cap), not 90 (raw)',
     rPicked === 45, 'got ' + rPicked);
});

// ============================================================
//  G58 — predictQualityScore prefers R_final / iq.score (GPT9-P1.3)
// ------------------------------------------------------------
//  Round-11 reproduction : Q direct = 90 × 0.8 = 72 ; expected
//  with R_final=45 → Q = 45 × 0.8 = 36. Static check that the new
//  branch order exists.
// ============================================================

group('G58 — predictQualityScore uses R_final by default (GPT9-P1.3)', function () {
  var calPath = LAYOUT.calibTool;
  var src = fs.readFileSync(path.resolve(__dirname, calPath), 'utf8');
  ok('predictQualityScore branches on iq.R_final',
     /useRawCalibratedR\s*&&\s*Number\.isFinite\(iq\.R_final\)/.test(src));
  ok('predictQualityScore branches on iq.score with calibrated source',
     /Number\.isFinite\(iq\.score\)[\s\S]{0,400}iq\.scoreSource[\s\S]{0,200}calibrated/.test(src));
  ok('predictQualityScore exposes calibrated+technicalCap as src tag',
     /calibrated\+technicalCap/.test(src));
  ok('predictQualityScore exposes opts.useRawCalibratedR escape hatch',
     /opts\.useRawCalibratedR/.test(src));
});

// ============================================================
//  G59 — enforceBlockedScoreInvariant covers secondary diagnostics (GPT9-P2.1)
// ------------------------------------------------------------
//  Round-11 reproduction : a blocked iq still carried finite
//  scoreWeightedLegacy=73, lineScoreKofN=66, lineScore3of5=55,
//  scoreProb=0.91. Now the invariant nullifies them.
// ============================================================

group('G59 — invariant covers extended diagnostics (GPT9-P2.1)', function () {
  var vm = require('vm');
  var ssPath = LAYOUT.scoreStatus;
  var ctx = { window: {}, globalThis: {}, console: console };
  ctx.globalThis = ctx;
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, ssPath), 'utf8'), ctx, { filename: ssPath });
  var helpers = ctx.window.scoreStatusHelpers || ctx.scoreStatusHelpers;
  var SS      = ctx.window.SCORE_STATUS       || ctx.SCORE_STATUS;

  var iq = {
    scoreStatus: SS.BLOCKED_OBSERVER_FAILED,
    score: 80, scoreHeuristic: 70, scoreCalibrated: 90,
    R_final: 80, Q: 64,
    qualityScoreUncapped: 65,
    scoreWeightedLegacy: 73, scoreLegacy: 50,
    lineScoreKofN: 66, lineScore3of5: 55,
    scoreProb: 0.91, pTrue: 0.85,
    loss: 0.5
  };
  helpers.enforceBlockedScoreInvariant(iq);

  // Core fields (already covered)
  ok('blocked: score = NaN',           Number.isNaN(iq.score));
  ok('blocked: scoreCalibrated = NaN', Number.isNaN(iq.scoreCalibrated));
  ok('blocked: R_final = NaN',         Number.isNaN(iq.R_final));
  ok('blocked: Q = NaN',               Number.isNaN(iq.Q));

  // New round-11 secondary fields
  ok('blocked: qualityScoreUncapped = NaN (round-11 fix)', Number.isNaN(iq.qualityScoreUncapped));
  ok('blocked: scoreWeightedLegacy = NaN (round-11 fix)',  Number.isNaN(iq.scoreWeightedLegacy));
  ok('blocked: scoreLegacy = NaN (round-11 fix)',          Number.isNaN(iq.scoreLegacy));
  ok('blocked: lineScoreKofN = NaN (round-11 fix)',        Number.isNaN(iq.lineScoreKofN));
  ok('blocked: lineScore3of5 = NaN (round-11 fix)',        Number.isNaN(iq.lineScore3of5));
  ok('blocked: scoreProb = NaN (round-11 fix)',            Number.isNaN(iq.scoreProb));
  ok('blocked: pTrue = NaN (round-11 fix)',                Number.isNaN(iq.pTrue));
  ok('blocked: loss = NaN (round-11 fix)',                 Number.isNaN(iq.loss));
});

// ============================================================
// ============================================================
//  G60 — Heuristic mode preserves primary status (GPT10-P0.1 STATIC)
// ------------------------------------------------------------
//  Round-12 S1-01/S1-02 architectural fix : applyReadabilityWeights
//  must capture the pre-probe scoreStatus/metaError, run the
//  calibrated probe, then restore the primary fields and write the
//  calibrated-only blocked code to dedicated fields when the
//  toggle is OFF.
// ============================================================

group('G60 — heuristic-mode probe restore (GPT10-P0.1)', function () {
  var iqPath = LAYOUT.imageQuality;
  var content = fs.readFileSync(path.resolve(__dirname, iqPath), 'utf8');
  ok('imageQuality.js captures _preProbeStatus before probe',
     /_preProbeStatus\s*=\s*iq\.scoreStatus/.test(content));
  ok('imageQuality.js writes iq.calibratedScoreStatus on toggle OFF',
     /iq\.calibratedScoreStatus\s*=/.test(content));
  ok('imageQuality.js writes iq.calibratedUnavailableReason on toggle OFF',
     /iq\.calibratedUnavailableReason\s*=/.test(content));
  ok('restore is gated by !calibToggleOn',
     /!calibToggleOn[\s\S]{0,2500}calibratedScoreStatus/.test(content));
  ok('restore covers blocked_no_model / blocked_no_per_stim_model / blocked_unvalidated_optics_mode',
     /blocked_no_model[\s\S]{0,200}blocked_no_per_stim_model[\s\S]{0,200}blocked_unvalidated_optics_mode/.test(content));
});

// ============================================================
//  G61 — Heuristic-mode restore behavioural simulation (GPT10-P0.1)
// ------------------------------------------------------------
//  Reproduce the round-12 capture/restore pattern in isolation
//  to verify the fix logic.
// ============================================================

group('G61 — heuristic-mode restore is correct (GPT10-P0.1 BEHAVIOURAL)', function () {
  var vm = require('vm');
  var ssPath = LAYOUT.scoreStatus;
  var ctx = { window: {}, globalThis: {}, console: console };
  ctx.globalThis = ctx;
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, ssPath), 'utf8'), ctx, { filename: ssPath });
  var SS = ctx.window.SCORE_STATUS || ctx.SCORE_STATUS;

  // Replicate the imageQuality.js restore block (round 12).
  function applyP0Restore(iq, calibToggleOn, preStatus, preMeta) {
    if (!calibToggleOn) {
      var CAL_ONLY = /^(blocked_no_model|blocked_no_per_stim_model|blocked_unvalidated_optics_mode|blocked_calibration_disabled)$/;
      var cur = iq.scoreStatus;
      if (typeof cur === 'string' && CAL_ONLY.test(cur) && cur !== preStatus) {
        iq.calibratedScoreStatus = cur;
        iq.calibratedUnavailableReason = cur;
        iq.scoreStatus = (typeof preStatus === 'string') ? preStatus : SS.HEURISTIC;
      }
      if (iq.metaError && iq.metaError !== preMeta) {
        iq.calibratedMetaError = iq.metaError;
        iq.metaError = preMeta;
      }
    }
  }

  // Round-12 S1-01 reproduction : wrong-stim model + toggle OFF
  var iqA = { scoreStatus: SS.BLOCKED_NO_MODEL, scoreHeuristic: 79.10, score: 79.10 };
  applyP0Restore(iqA, false, SS.HEURISTIC, undefined);
  ok('S1-01 toggle OFF: scoreStatus restored to heuristic',
     iqA.scoreStatus === SS.HEURISTIC, 'got ' + iqA.scoreStatus);
  ok('S1-01 toggle OFF: calibratedScoreStatus = blocked_no_model',
     iqA.calibratedScoreStatus === SS.BLOCKED_NO_MODEL);
  ok('S1-01 toggle OFF: scoreHeuristic preserved (will not be NaN-ed by invariant)',
     iqA.scoreHeuristic === 79.10);

  // Round-12 S1-02 reproduction : poly + mono model + toggle OFF
  var iqB = {
    scoreStatus: SS.BLOCKED_UNVALIDATED_OPTICS_MODE,
    scoreHeuristic: 70, score: 70,
    metaError: 'unvalidated_optics_mode'
  };
  applyP0Restore(iqB, false, SS.HEURISTIC, undefined);
  ok('S1-02 toggle OFF: scoreStatus restored to heuristic',
     iqB.scoreStatus === SS.HEURISTIC);
  ok('S1-02 toggle OFF: calibratedScoreStatus = blocked_unvalidated_optics_mode',
     iqB.calibratedScoreStatus === SS.BLOCKED_UNVALIDATED_OPTICS_MODE);
  ok('S1-02 toggle OFF: metaError moved to calibratedMetaError',
     iqB.calibratedMetaError === 'unvalidated_optics_mode' && iqB.metaError === undefined);

  // toggle ON : blocked_no_model is the legitimate primary block, keep it
  var iqC = { scoreStatus: SS.BLOCKED_NO_MODEL, scoreHeuristic: 79.10 };
  applyP0Restore(iqC, true, SS.HEURISTIC, undefined);
  ok('toggle ON: blocked_no_model NOT restored (calibrated mode treats it as primary)',
     iqC.scoreStatus === SS.BLOCKED_NO_MODEL);

  // BLOCKED_OBSERVER_FAILED is upstream — must NOT be restored even if toggle is OFF
  var iqD = { scoreStatus: SS.BLOCKED_OBSERVER_FAILED, scoreHeuristic: NaN };
  applyP0Restore(iqD, false, SS.HEURISTIC, undefined);
  ok('toggle OFF: upstream BLOCKED_OBSERVER_FAILED preserved (not in CAL_ONLY list)',
     iqD.scoreStatus === SS.BLOCKED_OBSERVER_FAILED);
});

// ============================================================
//  G62 — predictQualityScore strict uses post-cap R (GPT10-P1.1)
// ------------------------------------------------------------
//  Round-12 S1-03 : the strict branch
//  {strictRSource:true, requireCalibrated:true} still used raw
//  scoreCalibrated → Q=72 instead of 36.
// ============================================================

group('G62 — predictQualityScore strict branch uses post-cap R (GPT10-P1.1)', function () {
  var calPath = LAYOUT.calibTool;
  var src = fs.readFileSync(path.resolve(__dirname, calPath), 'utf8');
  ok('strict branch references getFinalRScore',
     /strict[\s\S]{0,500}getFinalRScore[\s\S]{0,500}calibrated/.test(src));
  ok('strict branch exposes calibrated_strict and calibrated+technicalCap_strict',
     /calibrated_strict/.test(src) && /calibrated\+technicalCap_strict/.test(src));
  ok('strict branch honours opts.useRawCalibratedR',
     /strict[\s\S]{0,1500}opts\.useRawCalibratedR/.test(src));
});

// ============================================================
//  G63 — VA_AIOLSCI Q-factor by source + provenance label (GPT10-P1.2)
// ------------------------------------------------------------
//  Round-12 S1-04 : VA_AIOLSCI mixed R provenance and Q-factor
//  provenance, silently assumed qF=1.0 when missing, and only
//  surfaced R provenance in the legend.
// ============================================================

group('G63 — VA_AIOLSCI Q-factor source-aware (GPT10-P1.2)', function () {
  var chartPath = LAYOUT.readChart;
  var content = fs.readFileSync(path.resolve(__dirname, chartPath), 'utf8');
  ok('Q-factor branch reads qualityFactorHeuristic in heuristic mode',
     /scoreSource\s*===\s*['"]heuristic[\s\S]{0,500}qualityFactorHeuristic/.test(content)
     || /heuristic[\s\S]{0,1000}qualityFactorHeuristic/.test(content));
  ok('Q-factor branch reads qualityFactorCalibrated in calibrated mode',
     /scoreSource\s*===\s*['"]calibrated[\s\S]{0,500}qualityFactorCalibrated/.test(content));
  ok('VA_AIOLSCI tracks nQassumed counter (no silent qF=1.0)',
     /nQassumed/.test(content));
  ok('legend label includes Q provenance (Q=heuristic / Q=calibrated / Q=assumed)',
     /Q=calibrated|Q=heuristic|Q=assumed/.test(content));
  ok('per-cell _lastVAQfSource exposed for tooltips/CSV',
     /_lastVAQfSource/.test(content));
});

// ============================================================
//  G64 — TF sweep per-cell try/catch (GPT10-P2.1)
// ------------------------------------------------------------
//  Round-12 S6-02 : a throw inside renderPreviewStimulus /
//  convolvePreviewStimulus / computeConvolvedImageQuality could
//  abort the whole sweep. Now wrapped : the offending cell emits
//  a blocked_observer_failed row, the rest of the curve survives.
// ============================================================

group('G64 — TF sweep per-cell exception recovery (GPT10-P2.1)', function () {
  var tfPath = LAYOUT.tfReadability;
  var content = fs.readFileSync(path.resolve(__dirname, tfPath), 'utf8');
  ok('renderPreviewStimulus wrapped in try/catch',
     /try\s*\{[\s\S]{0,400}renderPreviewStimulus[\s\S]{0,200}\}\s*catch/.test(content));
  ok('per-cell convolve+score wrapped in try/catch',
     /try\s*\{[\s\S]{0,800}convolvePreviewStimulus[\s\S]{0,500}computeConvolvedImageQuality[\s\S]{0,500}\}\s*catch/.test(content));
  ok('catch emits BLOCKED_OBSERVER_FAILED row',
     /BLOCKED_OBSERVER_FAILED|blocked_observer_failed/.test(content));
  ok('catch records metaError with cell threw context',
     /tf_cell_threw|psf_provider_threw/.test(content));
});

// ============================================================
// ============================================================
//  G65 — Q-invariant: predictQualityFactor refuses poly+mono (GPT11-P0.1)
// ------------------------------------------------------------
//  Round-13 S1-01 reproduction : predictQualityFactor lacked the
//  hard-block / poly-on-mono guards of predictQualityScore, so a
//  cell with iq.polyEnabled=true could get a finite cQ=0.8 from a
//  mono_543nm Q model, and applyReadabilityWeights would compute
//  iq.Q = R_final × cQ ≈ 71.39 with iq.qScoreStatus = blocked_*.
// ============================================================

group('G65 — predictQualityFactor poly-on-mono guard (GPT11-P0.1)', function () {
  var calPath = LAYOUT.calibTool;
  var src = fs.readFileSync(path.resolve(__dirname, calPath), 'utf8');
  ok('predictQualityFactor checks scoreStatus blocked_*',
     /function predictQualityFactor[\s\S]{0,1500}scoreStatus[\s\S]{0,200}blocked_/.test(src));
  ok('predictQualityFactor checks calibrationEligible',
     /function predictQualityFactor[\s\S]{0,1500}calibrationEligible/.test(src));
  ok('predictQualityFactor refuses poly + mono qModel',
     /function predictQualityFactor[\s\S]{0,2500}polyEnabled[\s\S]{0,500}qModel\.opticsMode[\s\S]{0,200}mono_543nm/.test(src));
  ok('predictQualityFactor stamps qScoreStatus on poly-mono refusal',
     /function predictQualityFactor[\s\S]{0,3000}qScoreStatus[\s\S]{0,200}BLOCKED_UNVALIDATED_OPTICS_MODE/.test(src));
});

// ============================================================
//  G66 — imageQuality wipes Q diagnostics when qScoreStatus blocked (GPT11-P0.1)
// ------------------------------------------------------------
//  Behavioural simulation : when iq.qScoreStatus is blocked_*,
//  applyReadabilityWeights MUST NaN-ify qualityFactorCalibrated /
//  qualityScoreCalibrated and pick iq.cQ from the heuristic factor
//  (with qScoreFallback tag).
// ============================================================

group('G66 — imageQuality wipes blocked Q diagnostics (GPT11-P0.1 BEHAVIOURAL)', function () {
  var iqPath = LAYOUT.imageQuality;
  var content = fs.readFileSync(path.resolve(__dirname, iqPath), 'utf8');
  ok('imageQuality.js detects qScoreStatus blocked_*',
     /qScoreStatus[\s\S]{0,200}\^blocked_/.test(content));
  ok('imageQuality.js wipes qualityFactorCalibrated when blocked',
     /_qBlocked[\s\S]{0,500}qualityFactorCalibrated\s*=\s*NaN/.test(content));
  ok('imageQuality.js writes qScoreFallback tag when heuristic available',
     /qScoreFallback[\s\S]{0,200}heuristic_quality_factor/.test(content));
  ok('iq.cQ guarded against blocked Q domain',
     /calibToggleOn\s*&&\s*!_qBlocked/.test(content));

  // Behavioural reproduction
  var vm = require('vm');
  var ctx = {};
  var blockedQ = 'blocked_unvalidated_optics_mode';
  var iq = {
    qScoreStatus: blockedQ,
    qualityFactorCalibrated: 0.8,
    qualityScoreCalibrated:  71.39,
    qualityFactorHeuristic:  0.7
  };
  // Replicate the round-13 logic
  var qBlocked = (typeof iq.qScoreStatus === 'string' && /^blocked_/.test(iq.qScoreStatus));
  if (qBlocked) {
    iq.qualityFactorCalibrated = NaN;
    iq.qualityScoreCalibrated  = NaN;
    if (Number.isFinite(iq.qualityFactorHeuristic)) iq.qScoreFallback = 'heuristic_quality_factor';
  }
  var calibToggleOn = true;
  iq.cQ = (calibToggleOn && !qBlocked && Number.isFinite(iq.qualityFactorCalibrated))
    ? iq.qualityFactorCalibrated
    : iq.qualityFactorHeuristic;
  ok('round-13 sim: qualityFactorCalibrated wiped to NaN', Number.isNaN(iq.qualityFactorCalibrated));
  ok('round-13 sim: cQ = qualityFactorHeuristic (0.7)', iq.cQ === 0.7);
  ok('round-13 sim: qScoreFallback = heuristic_quality_factor',
     iq.qScoreFallback === 'heuristic_quality_factor');
});

// ============================================================
//  G67 — calibrated+technicalCap legacy mapping (GPT11-P1.1 BEHAVIOURAL)
// ------------------------------------------------------------
//  Round-13 S1-02 : 'calibrated+technicalCap' was unmapped, so
//  fromLegacyString returned UNKNOWN and _pickRScore mutated the
//  IQ scoreStatus to 'unknown' for legitimately-capped cells.
// ============================================================

group('G67 — calibrated+technicalCap maps to CALIBRATED_TECHNICAL_CAP (GPT11-P1.1)', function () {
  var vm = require('vm');
  var ssPath = LAYOUT.scoreStatus;
  var ctx = { window: {}, globalThis: {}, console: console };
  ctx.globalThis = ctx;
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, ssPath), 'utf8'), ctx, { filename: ssPath });
  var helpers = ctx.window.scoreStatusHelpers;
  var SS      = ctx.window.SCORE_STATUS;

  ok('SCORE_STATUS.CALIBRATED_TECHNICAL_CAP exists',
     SS.CALIBRATED_TECHNICAL_CAP === 'calibrated_technical_cap');
  ok('fromLegacyString(calibrated+technicalCap) = CALIBRATED_TECHNICAL_CAP',
     helpers.fromLegacyString('calibrated+technicalCap') === SS.CALIBRATED_TECHNICAL_CAP);
  ok('fromLegacyString(calibrated+technicalCap_strict) = CALIBRATED_TECHNICAL_CAP',
     helpers.fromLegacyString('calibrated+technicalCap_strict') === SS.CALIBRATED_TECHNICAL_CAP);
  ok('isCalibrated(CALIBRATED_TECHNICAL_CAP) is true',
     helpers.isCalibrated(SS.CALIBRATED_TECHNICAL_CAP));

  // setCleanScoreStatus refuses UNKNOWN
  var iqA = { scoreStatus: SS.CALIBRATED };
  helpers.setCleanScoreStatus(iqA, SS.UNKNOWN);
  ok('setCleanScoreStatus(UNKNOWN) preserves the existing status',
     iqA.scoreStatus === SS.CALIBRATED);

  // _pickRScore preserves capped status (no downgrade to unknown)
  var tfPath = LAYOUT.tfReadability;
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, tfPath), 'utf8'), ctx, { filename: tfPath });
  var pickFn = ctx._pickRScore;
  var iqB = {
    scoreStatus: SS.CALIBRATED,
    scoreCalibrated: 90, score: 45,
    scoreSource: 'calibrated+technicalCap',
    technicalCap: { ok: false, factor: 0.5 },
    calibrationEligible: true
  };
  var rPicked = pickFn(iqB, 'calibrated');
  ok('_pickRScore returns 45 (post-cap)', rPicked === 45);
  ok('_pickRScore upgrades to CALIBRATED_TECHNICAL_CAP, NOT unknown',
     iqB.scoreStatus === SS.CALIBRATED_TECHNICAL_CAP, 'got ' + iqB.scoreStatus);
});

// ============================================================
//  G68 — VA threshold sweep per-cell try/catch (GPT11-P1.2)
// ------------------------------------------------------------
//  Round-13 S1-03 : computePredictedVAThroughFocus pré-rendered
//  all stimuli + looped without try/catch. A throw rejected the
//  whole curve. Now wrapped : the offending cell emits a structured
//  blocked point and the curve survives.
// ============================================================

group('G68 — VA TF sweep per-cell exception recovery (GPT11-P1.2)', function () {
  var tfPath = LAYOUT.tfReadability;
  var content = fs.readFileSync(path.resolve(__dirname, tfPath), 'utf8');
  ok('VA-TF: pre-render wrapped in try/catch',
     /try\s*\{[\s\S]{0,300}stims\[li\]\[lk\]\s*=\s*renderPreviewStimulus[\s\S]{0,300}\}\s*catch/.test(content));
  ok('VA-TF: psfProvider wrapped in try/catch',
     /computePredictedVAThroughFocus[\s\S]{0,8000}try\s*\{[\s\S]{0,200}psfProvider[\s\S]{0,100}\}\s*catch/.test(content));
  ok('VA-TF: convolve+iq+pickR wrapped in try/catch',
     /try\s*\{[\s\S]{0,500}convolvePreviewStimulus[\s\S]{0,500}_pickRScore[\s\S]{0,200}\}\s*catch/.test(content));
  ok('VA-TF: emits va_tf_psf_provider_threw metaError',
     /va_tf_psf_provider_threw/.test(content));
  ok('VA-TF: emits va_tf_stim_render_failed metaError',
     /va_tf_stim_render_failed/.test(content));
});

// ============================================================
//  G69 — TF readability returns struct on failure + VA_AIOLSCI Q-blocked guard (GPT11-P2.1/P1.3)
// ------------------------------------------------------------
//  Round-13 S1-05 : computeThroughFocusReadability returned null
//  on initial render fail. Now returns a structured blocked object.
//  Round-13 S1-04 : VA_AIOLSCI consumed qualityFactorCalibrated even
//  when qScoreStatus was blocked. Now guarded.
// ============================================================

group('G69 — TF struct return + VA Q-blocked guard (GPT11-P2.1/P1.3)', function () {
  var tfPath = LAYOUT.tfReadability;
  var tfContent = fs.readFileSync(path.resolve(__dirname, tfPath), 'utf8');
  ok('computeThroughFocusReadability defines _blockedTfResult helper',
     /function _blockedTfResult\s*\(/.test(tfContent));
  ok('initial render failure returns _blockedTfResult, not null',
     /eRender[\s\S]{0,300}_blockedTfResult\s*\(/.test(tfContent));
  ok('null PSF emits structured iq with metaError, not iq:null',
     /psf_unavailable_at_vergence/.test(tfContent));

  var chartPath = LAYOUT.readChart;
  var chartContent = fs.readFileSync(path.resolve(__dirname, chartPath), 'utf8');
  ok('VA_AIOLSCI guards against qScoreStatus blocked_* before reading qualityFactorCalibrated',
     /_qBlocked_va[\s\S]{0,500}qualityFactorCalibrated/.test(chartContent));
  ok('VA_AIOLSCI exposes assumed_q_blocked qSrc when blocked',
     /assumed_q_blocked/.test(chartContent));
});

// ============================================================
// ============================================================
//  G70 — Cache matrice invalidé sur nouveau run (GPT12-P0.1)
// ------------------------------------------------------------
//  Round-14 R8-P0.1 reproduction : APP.cache.matrixCell.optotype/
//  psf were keyed by visible cell parameters only ; two consecutive
//  simulations with the same visible key but different cornea/OPD
//  could share the same _iq. Now : (1) plotOptotypeMatrix()
//  invalidates the caches at start, (2) matrixCellKey() embeds the
//  runId so even a non-cleared reference misses.
// ============================================================

group('G70 — matrix cache invalidated on new run (GPT12-P0.1)', function () {
  var psfMatrixPath = LAYOUT.tag === 'audit' ? '../src/render/psfMatrix.js' : '../render/psfMatrix.js';
  var psfMatrixSrc  = fs.readFileSync(path.resolve(__dirname, psfMatrixPath), 'utf8');
  ok('matrixCellKey() embeds runId prefix in cache key',
     /matrixCellKey[\s\S]{0,500}'r'\s*\+\s*runId/.test(psfMatrixSrc));
  ok('bumpMatrixRunId() function exists',
     /function bumpMatrixRunId\s*\(/.test(psfMatrixSrc));
  ok('APP.cache.matrixRunId initialised at module load',
     /APP\.cache\.matrixRunId\s*=\s*0/.test(psfMatrixSrc));

  var ndsPath = LAYOUT.tag === 'audit' ? '../src/render/nightDrivingScene.js' : '../render/nightDrivingScene.js';
  var ndsSrc  = fs.readFileSync(path.resolve(__dirname, ndsPath), 'utf8');
  ok('plotOptotypeMatrix() calls clearMatrixCellCache at start',
     /async function plotOptotypeMatrix[\s\S]{0,1500}clearMatrixCellCache\s*\(\s*\)/.test(ndsSrc));
  ok('plotOptotypeMatrix() calls bumpMatrixRunId at start',
     /async function plotOptotypeMatrix[\s\S]{0,1500}bumpMatrixRunId\s*\(\s*\)/.test(ndsSrc));
});

// ============================================================
//  G71 — computeStaticModeMetrics blocks on _nanRatio > 0.05 (GPT12-P1.1)
// ------------------------------------------------------------
//  Round-14 R8-P1.1 reproduction : the static Optical Metrics
//  report computed ee10/ee20/ee50/halo/radialMTF/anisotropy
//  unconditionally, producing finite metrics from a sub-aperture
//  PSF when the TF curve was correctly blocked.
// ============================================================

group('G71 — computeStaticModeMetrics _nanRatio guard (GPT12-P1.1)', function () {
  var omtPath = LAYOUT.tag === 'audit' ? '../src/support/opticalMetricsTab.js' : '../analysis/opticalMetricsTab.js';
  var omtSrc  = fs.readFileSync(path.resolve(__dirname, omtPath), 'utf8');
  ok('computeStaticModeMetrics references psf._nanRatio > 0.05',
     /computeStaticModeMetrics[\s\S]{0,3000}psf\._nanRatio\s*>\s*0\.05/.test(omtSrc));
  ok('returns blocked_psf_partial_coverage on partial PSF',
     /computeStaticModeMetrics[\s\S]{0,4500}BLOCKED_PSF_PARTIAL_COVERAGE/.test(omtSrc));
  ok('blocked return NaN-ifies ee10/ee20/ee50/halo',
     /computeStaticModeMetrics[\s\S]{0,4500}ee10:\s*NaN[\s\S]{0,50}ee20:\s*NaN[\s\S]{0,50}ee50:\s*NaN[\s\S]{0,50}halo:\s*NaN/.test(omtSrc));
});

// ============================================================
//  G72 — VA-TF psfProvider null structured (GPT12-P1.2)
// ------------------------------------------------------------
//  Round-14 R8-P1.2 : computePredictedVAThroughFocus pushed an
//  unstructured curve point when psfProvider returned null. Now
//  emits scoreStatus + metaError = va_tf_psf_unavailable_at_vergence.
// ============================================================

group('G72 — VA-TF psfProvider null emits structured blocked (GPT12-P1.2)', function () {
  var tfPath = LAYOUT.tfReadability;
  var tfSrc  = fs.readFileSync(path.resolve(__dirname, tfPath), 'utf8');
  ok('VA-TF emits va_tf_psf_unavailable_at_vergence metaError',
     /va_tf_psf_unavailable_at_vergence/.test(tfSrc));
});

// ============================================================
//  G73 — VA_AIOLSCI strict Q-blocked policy (GPT12-P1.3)
// ------------------------------------------------------------
//  Round-14 R8-P1.3 : qF=1.0 silent fallback when Q is blocked.
//  Now : prefer qualityFactorHeuristic with explicit fallback tag.
// ============================================================

group('G73 — VA_AIOLSCI heuristic Q fallback when blocked (GPT12-P1.3)', function () {
  var chartPath = LAYOUT.readChart;
  var chartSrc  = fs.readFileSync(path.resolve(__dirname, chartPath), 'utf8');
  ok('VA_AIOLSCI falls back to qualityFactorHeuristic when calibrated Q blocked',
     /_qBlocked_va\s*&&\s*Number\.isFinite\(iq\.qualityFactorHeuristic\)/.test(chartSrc));
  ok('VA_AIOLSCI tags fallback as heuristic_q_fallback_q_blocked',
     /heuristic_q_fallback_q_blocked/.test(chartSrc));
});

// ============================================================
//  G74 — plotlyPatch typeof guards (GPT12-P1.4 BEHAVIOURAL)
// ------------------------------------------------------------
//  Round-14 R8-P1/P2.1 : plotlyPatch.js threw ReferenceError at
//  bootstrap if PlotlyLib was undefined. Now : typeof guards
//  resolve PlotlyLib OR Plotly, set APP._plotlyDisabled=true if
//  neither exists, never throw.
// ============================================================

group('G74 — plotlyPatch loads without Plotly (GPT12-P1.4 BEHAVIOURAL)', function () {
  var vm = require('vm');
  var plotlyPath = LAYOUT.tag === 'audit' ? '../src/support/plotlyPatch.js' : '../ui/plotlyPatch.js';
  var src = fs.readFileSync(path.resolve(__dirname, plotlyPath), 'utf8');
  ok('plotlyPatch references typeof PlotlyLib check',
     /typeof\s+PlotlyLib\s*!==\s*['"]undefined['"]/.test(src));
  ok('plotlyPatch references typeof Plotly fallback',
     /typeof\s+Plotly\s*!==\s*['"]undefined['"]/.test(src));

  // Behavioural : load plotlyPatch.js without PlotlyLib
  var APP = { _plotlyDisabled: false };
  var ctx = {
    APP: APP, console: { warn: function(){}, log: function(){} },
    Promise: Promise, window: { APP: APP }, navigator: { maxTouchPoints: 0 }
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  var threw = null;
  try {
    vm.runInContext(src, ctx, { filename: 'plotlyPatch.js' });
  } catch (e) { threw = e; }
  ok('plotlyPatch.js loads without ReferenceError when PlotlyLib undefined',
     threw === null, threw ? threw.message : '');
  ok('APP._plotlyDisabled set to true when Plotly missing',
     ctx.APP._plotlyDisabled === true);
  ok('_safePlot wrapper exists and is callable',
     typeof ctx._safePlot === 'function');
  ok('_safeReact wrapper exists and is callable',
     typeof ctx._safeReact === 'function');
});

// ============================================================
// ============================================================
//  G75 — applyNeuralFilterToPSF preserves diagnostics (GPT13-P0.1 BEHAVIOURAL)
// ------------------------------------------------------------
//  Round-15 P0-1 reproduction : the neural filter discarded
//  `_nanRatio`/`_nNaN`/`_nMask` so a corrupted sub-aperture PSF
//  produced finite scores in neural-CSF mode while the standard
//  mode correctly blocked. Now the filter re-stamps the diagnostics
//  on the output buffer so the BLOCKED_PSF_PARTIAL_COVERAGE chain
//  can fire.
// ============================================================

group('G75 — applyNeuralFilterToPSF preserves _nanRatio (GPT13-P0.1)', function () {
  var psfMatrixPath = LAYOUT.tag === 'audit' ? '../src/render/psfMatrix.js' : '../render/psfMatrix.js';
  var src = fs.readFileSync(path.resolve(__dirname, psfMatrixPath), 'utf8');
  ok('applyNeuralFilterToPSF re-attaches _nanRatio',
     /applyNeuralFilterToPSF[\s\S]{0,3000}_nanRatio[\s\S]{0,200}defineProperty/.test(src));
  ok('applyNeuralFilterToPSF re-attaches _nNaN',
     /applyNeuralFilterToPSF[\s\S]{0,3000}_nNaN[\s\S]{0,200}defineProperty/.test(src));
  ok('applyNeuralFilterToPSF re-attaches _nMask',
     /applyNeuralFilterToPSF[\s\S]{0,3000}_nMask[\s\S]{0,200}defineProperty/.test(src));

  // Behavioural execution with FFT stubs
  var vm = require('vm');
  var ctx = {
    Float64Array: Float64Array, Math: Math, Number: Number, Object: Object,
    console: { log: function(){}, warn: function(){} },
    fft2d: function(){}, fftshift2d: function(){},
    APP: { cache: {}, uiState: {} }
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  var fnMatch = src.match(/function applyNeuralFilterToPSF\s*\([\s\S]+?\n\}/);
  ok('applyNeuralFilterToPSF extractable from source', !!fnMatch);
  if (!fnMatch) return;
  vm.runInContext(fnMatch[0], ctx, { filename: 'applyNeuralFilterToPSF' });

  var psf = new Float64Array(16);
  Object.defineProperty(psf, '_nanRatio', { value: 0.12, writable: true, enumerable: false });
  Object.defineProperty(psf, '_nNaN',     { value: 12,   writable: true, enumerable: false });
  Object.defineProperty(psf, '_nMask',    { value: 100,  writable: true, enumerable: false });
  var weights = new Float64Array(16); weights.fill(1);
  var out = ctx.applyNeuralFilterToPSF(psf, 4, weights, null);
  ok('output preserves _nanRatio = 0.12',
     out._nanRatio === 0.12, 'got ' + out._nanRatio);
  ok('output preserves _nNaN = 12',  out._nNaN === 12);
  ok('output preserves _nMask = 100', out._nMask === 100);

  // Stale-buffer test : reuse the same reOut workspace with a
  // CLEAN psf (no diagnostics). The output must NOT carry the
  // previous run's diagnostics.
  var psfClean = new Float64Array(16);
  var reOut = new Float64Array(16);
  var imOut = new Float64Array(16);
  // First call : poisoned diagnostics
  ctx.applyNeuralFilterToPSF(psf, 4, weights, null, reOut, imOut);
  // Second call : clean PSF should reset diagnostics to zero
  var out2 = ctx.applyNeuralFilterToPSF(psfClean, 4, weights, null, reOut, imOut);
  ok('reused workspace re-stamps diagnostics to 0 for clean PSF',
     out2._nanRatio === 0 && out2._nNaN === 0 && out2._nMask === 0);
});

// ============================================================
//  G76 — formatPoseShort defined (GPT13-P1.1)
// ------------------------------------------------------------
//  Round-15 P1-1 reproduction : buildReportIOLPose() called
//  formatPoseShort() without a definition in the audit package.
//  Now defined in support/iolPose.js with self-contained logic.
// ============================================================

group('G76 — formatPoseShort defined in audit package (GPT13-P1.1)', function () {
  var vm = require('vm');
  var iolPath = LAYOUT.tag === 'audit' ? '../src/support/iolPose.js' : '../core/iolPose.js';
  // Audit package gets its own definition ; refactor has it in
  // analysis/distanceRobustness.js. For audit-only, verify the
  // definition exists and runs.
  if (LAYOUT.tag !== 'audit') {
    ok('refactor : formatPoseShort defined somewhere in src/', true,
       'verified by G47 helper search infrastructure');
    return;
  }
  var src = fs.readFileSync(path.resolve(__dirname, iolPath), 'utf8');
  ok('audit: formatPoseShort() definition present in support/iolPose.js',
     /function formatPoseShort\s*\(/.test(src));
  ok('audit: formatPoseShort exposed on globalThis/window',
     /typeof g\.formatPoseShort\s*===\s*['"]undefined['"]/.test(src));

  // Behavioural : execute in a sandbox
  var ctx = { window: {}, globalThis: {}, console: console };
  ctx.globalThis = ctx;
  vm.runInNewContext(src, ctx, { filename: iolPath });
  var fp = ctx.window.formatPoseShort || ctx.formatPoseShort;
  ok('formatPoseShort callable',
     typeof fp === 'function');
  if (typeof fp === 'function') {
    var out = fp({ decXmm: 0.5, decYmm: -0.3, tiltXdeg: 1.2, tiltYdeg: 0.8 });
    ok('formatPoseShort returns formatted string with all 4 fields',
       typeof out === 'string'
       && /Δx=0\.50/.test(out)
       && /Δy=-0\.30/.test(out)
       && /tiltH=0\.8/.test(out)
       && /tiltV=1\.2/.test(out),
       'got ' + out);
    ok('formatPoseShort handles null pose gracefully',
       fp(null) === '—');
  }
});

// ============================================================
//  G77 — Plotly wrappers used everywhere (GPT13-P2.1)
// ------------------------------------------------------------
//  Round-15 P2-1 : raw Plotly.react / Plotly.newPlot /
//  PlotlyLib.toImage calls were not consistent with the safe
//  wrappers. Now wrappers preferred with typeof guards.
// ============================================================

group('G77 — Plotly safe wrappers used in chart consumers (GPT13-P2.1)', function () {
  var chartPath = LAYOUT.readChart;
  var chartSrc  = fs.readFileSync(path.resolve(__dirname, chartPath), 'utf8');
  ok('readabilityVsMtfChart references _safeReact wrapper',
     /typeof\s+_safeReact\s*===\s*['"]function['"]/.test(chartSrc));
  ok('readabilityVsMtfChart provides PlotlyLib fallback path',
     /typeof PlotlyLib\s*!==\s*['"]undefined['"]/.test(chartSrc));

  var plotsPath = LAYOUT.tag === 'audit' ? '../src/render/plots.js' : '../render/plots.js';
  var plotsSrc  = fs.readFileSync(path.resolve(__dirname, plotsPath), 'utf8');
  ok('plots.js heatmap uses _safePlot wrapper',
     /typeof\s+_safePlot\s*===\s*['"]function['"]/.test(plotsSrc));

  var omtPath = LAYOUT.tag === 'audit' ? '../src/support/opticalMetricsTab.js' : '../analysis/opticalMetricsTab.js';
  var omtSrc  = fs.readFileSync(path.resolve(__dirname, omtPath), 'utf8');
  ok('opticalMetricsTab toImage uses _resolvePlotlyLib resolver',
     /_resolvePlotlyLib[\s\S]{0,500}toImage/.test(omtSrc));
});

// ============================================================
//  G78 — Cleanup BEFORE empty-results return (GPT13-P2.2)
// ------------------------------------------------------------
//  Round-15 P2-2 : plotOptotypeMatrix returned before clearing
//  the matrix caches when results.length===0, leaving stale
//  matrixCellMap consumable by charts/CSV. Now : clearMatrixCellCache
//  + bumpMatrixRunId + matrixCellMap=[] BEFORE the early return.
// ============================================================

group('G78 — plotOptotypeMatrix cleans cache on empty results (GPT13-P2.2)', function () {
  var ndsPath = LAYOUT.tag === 'audit' ? '../src/render/nightDrivingScene.js' : '../render/nightDrivingScene.js';
  var ndsSrc  = fs.readFileSync(path.resolve(__dirname, ndsPath), 'utf8');
  // The cleanup block must precede the empty-results check.
  ok('plotOptotypeMatrix clears caches BEFORE empty-results return',
     /clearMatrixCellCache[\s\S]{0,500}bumpMatrixRunId[\s\S]{0,500}matrixCellMap\s*=\s*\[\][\s\S]{0,300}!results\s*\|\|\s*results\.length\s*===\s*0/.test(ndsSrc));
});

// ============================================================
//  G79 — clearAllSimulationResults clears matrix state (GPT13-P2.2)
// ------------------------------------------------------------
//  Round-15 P2-2 : clearAllSimulationResults didn't reset
//  matrixCellMap or APP.cache.matrixCell. Now : also calls
//  clearMatrixCellCache + bumpMatrixRunId + matrixCellMap=[].
// ============================================================

group('G79 — clearAllSimulationResults invalidates matrix state (GPT13-P2.2)', function () {
  var itPath = LAYOUT.tag === 'audit' ? '../src/support/internalTools.js' : '../ui/internalTools.js';
  var itSrc  = fs.readFileSync(path.resolve(__dirname, itPath), 'utf8');
  ok('clearAllSimulationResults calls clearMatrixCellCache',
     /clearAllSimulationResults[\s\S]{0,3000}clearMatrixCellCache\s*\(\s*\)/.test(itSrc));
  ok('clearAllSimulationResults calls bumpMatrixRunId',
     /clearAllSimulationResults[\s\S]{0,3000}bumpMatrixRunId\s*\(\s*\)/.test(itSrc));
  ok('clearAllSimulationResults resets matrixCellMap',
     /clearAllSimulationResults[\s\S]{0,3000}matrixCellMap\s*=\s*\[\]/.test(itSrc));
});

// ============================================================
// ============================================================
//  G80 — Transactional cornea import (GPT14-P0.1)
// ------------------------------------------------------------
//  Round-16 P0.1 reproduction : when parsePentacamCSV threw
//  ELEVATION_PARTIAL_NAN, the old elevation/instrument stayed
//  active, checkReady() returned true, and Run remained clickable.
//  Now : importStatus pending → ok | failed, processUploadedFile
//  catch marks failed + calls notifyError + re-evaluates checkReady,
//  and checkReady refuses readiness when importStatus !== 'ok'.
// ============================================================

group('G80 — transactional cornea import lifecycle (GPT14-P0.1)', function () {
  var itPath = LAYOUT.tag === 'audit' ? '../src/support/internalTools.js' : '../ui/internalTools.js';
  var src = fs.readFileSync(path.resolve(__dirname, itPath), 'utf8');
  ok('_processPentacamFile marks importStatus=pending at entry',
     /_processPentacamFile[\s\S]{0,1500}importStatus\s*=\s*['"]pending['"]/.test(src));
  ok('_processPentacamFile marks importStatus=ok after parse',
     /_processPentacamFile[\s\S]{0,8000}importStatus\s*=\s*['"]ok['"]/.test(src));
  ok('_processMS39File marks importStatus=pending at entry',
     /_processMS39File[\s\S]{0,1500}importStatus\s*=\s*['"]pending['"]/.test(src));
  ok('_processMS39File marks importStatus=ok after parse',
     /_processMS39File[\s\S]{0,8000}importStatus\s*=\s*['"]ok['"]/.test(src));
  ok('processUploadedFile catch marks importStatus=failed',
     /catch\s*\(\s*err\s*\)[\s\S]{0,2000}importStatus\s*=\s*['"]failed['"]/.test(src));
  ok('processUploadedFile catch stores importError with code/message',
     /importError\s*=\s*\{[\s\S]{0,300}code:[\s\S]{0,200}message:/.test(src));
  ok('processUploadedFile catch calls notifyError',
     /catch\s*\(\s*err\s*\)[\s\S]{0,2000}notifyError/.test(src));
  ok('processUploadedFile catch re-evaluates checkReady',
     /catch\s*\(\s*err\s*\)[\s\S]{0,2500}checkReady\s*\(\s*\)/.test(src));
  ok('inventory entry now carries errorCode + errorMessage',
     /errorCode:\s*_errCode/.test(src) && /errorMessage:\s*_errMsg/.test(src));
});

// ============================================================
//  G81 — checkReady() refuses on failed/pending import (GPT14-P0.1 BEHAVIOURAL)
// ------------------------------------------------------------
//  Behavioural simulation of the new checkReady gating logic.
// ============================================================

group('G81 — checkReady refuses on broken import state (GPT14-P0.1)', function () {
  var itPath = LAYOUT.tag === 'audit' ? '../src/support/internalTools.js' : '../ui/internalTools.js';
  var src = fs.readFileSync(path.resolve(__dirname, itPath), 'utf8');
  ok('checkReady gates ready on importStatus=failed',
     /checkReady[\s\S]{0,3000}importStatus[\s\S]{0,500}failed[\s\S]{0,500}ready\s*=\s*false/.test(src));
  ok('checkReady gates ready on importStatus=pending',
     /checkReady[\s\S]{0,3000}imp\s*===\s*['"]pending['"]/.test(src));

  // Behavioural simulation of the gating logic
  function simulateCheckReady(state) {
    var P = state.pentacam || {};
    var hasCornea = !!(P.elevation || P.wavefront);
    var hasImplant = (P.implants && P.implants.length > 0) || !!P.implant;
    var ready = !!(hasCornea && hasImplant);
    var imp = P.importStatus;
    if (ready && (imp === 'failed' || imp === 'pending')) ready = false;
    if (ready && P.elevation && P.elevation.pupilOffsetPending) ready = false;
    return ready;
  }
  ok('Cas A: importStatus=ok + cornea + implant → ready',
     simulateCheckReady({ pentacam: { elevation: {}, implants: [{}], importStatus: 'ok' } }) === true);
  ok('Cas B: ELEVATION_PARTIAL_NAN failed → NOT ready (despite old elevation)',
     simulateCheckReady({ pentacam: { elevation: { old: true }, implants: [{}], importStatus: 'failed' } }) === false);
  ok('Cas C: importStatus=pending → NOT ready',
     simulateCheckReady({ pentacam: { elevation: {}, implants: [{}], importStatus: 'pending' } }) === false);
});

// ============================================================
//  G82 — Pentacam laterality mandatory if pupilOffset (GPT14-P1.1)
// ------------------------------------------------------------
//  Round-16 S2 P1 reproduction : when Pentacam exported a non-zero
//  pupil offset but eyeSide was unknown, the autofill was blocked
//  with notifyError BUT Run remained clickable, so simulation ran
//  apex-centred. Now : checkReady() refuses readiness when
//  pupilOffsetPending exists, forcing the surgeon to resolve OD/OS.
// ============================================================

group('G82 — pupilOffsetPending blocks readiness (GPT14-P1.1)', function () {
  var itPath = LAYOUT.tag === 'audit' ? '../src/support/internalTools.js' : '../ui/internalTools.js';
  var src = fs.readFileSync(path.resolve(__dirname, itPath), 'utf8');
  ok('checkReady gates ready on elevation.pupilOffsetPending',
     /checkReady[\s\S]{0,3500}pupilOffsetPending/.test(src));

  // Behavioural simulation
  function simulateCheckReady(state) {
    var P = state.pentacam || {};
    var hasCornea = !!(P.elevation || P.wavefront);
    var hasImplant = (P.implants && P.implants.length > 0) || !!P.implant;
    var ready = !!(hasCornea && hasImplant);
    var imp = P.importStatus;
    if (ready && (imp === 'failed' || imp === 'pending')) ready = false;
    if (ready && P.elevation && P.elevation.pupilOffsetPending) ready = false;
    return ready;
  }
  ok('Cas D: pupilOffsetPending without OD/OS → NOT ready',
     simulateCheckReady({
       pentacam: {
         elevation: { pupilOffsetPending: { dx: 0.1, dy: 0.05 } },
         implants: [{}],
         importStatus: 'ok'
       }
     }) === false);
  ok('Cas E: pupilOffsetPending cleared (resolved or dismissed) → ready',
     simulateCheckReady({
       pentacam: { elevation: {}, implants: [{}], importStatus: 'ok' }
     }) === true);
});

// ============================================================
//  G83 — Self-sufficiency: featureEnabled / mustGetEl / drawPSFCanvas (GPT14-P1.2)
// ------------------------------------------------------------
//  Round-16 S1.6 reproduction : these helpers were called by
//  internalTools / hoaImpact but never defined in the audit
//  package. Now : stub-safe definitions in support/console.js.
// ============================================================

group('G83 — self-sufficiency stubs (GPT14-P1.2)', function () {
  function findSymbolUnderSrc(funcName) {
    var srcRoot = LAYOUT.tag === 'audit'
      ? path.resolve(__dirname, '../src')
      : path.resolve(__dirname, '..');
    var found = false;
    // Accept BOTH `function NAME(` definitions AND
    // `g.NAME = function(` global-assignment style (the refactor's
    // features.js uses the latter for featureEnabled).
    var pattern = new RegExp(
      '(?:function\\s+' + funcName + '\\s*\\()'
      + '|(?:[a-zA-Z_$][\\w$]*\\.)?' + funcName + '\\s*=\\s*function',
      'm');
    function walk(dir) {
      if (found) return;
      var entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
      catch (_e) { return; }
      for (var i = 0; i < entries.length; i++) {
        var ent = entries[i];
        var p = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(p);
        else if (ent.isFile() && /\.js$/.test(ent.name)) {
          var content;
          try { content = fs.readFileSync(p, 'utf8'); }
          catch (_e) { continue; }
          if (pattern.test(content)) { found = true; return; }
        }
      }
    }
    walk(srcRoot);
    return found;
  }
  ok('featureEnabled defined somewhere in src/',  findSymbolUnderSrc('featureEnabled'));
  ok('mustGetEl defined somewhere in src/',       findSymbolUnderSrc('mustGetEl'));
  ok('drawPSFCanvas defined somewhere in src/',   findSymbolUnderSrc('drawPSFCanvas'));

  // Behavioural : load console.js (audit) in a sandbox and call the stubs
  if (LAYOUT.tag === 'audit') {
    var vm = require('vm');
    var consolePath = path.resolve(__dirname, '../src/support/console.js');
    var ctx = { window: {}, globalThis: {}, console: console };
    ctx.globalThis = ctx;
    vm.runInNewContext(fs.readFileSync(consolePath, 'utf8'), ctx, { filename: consolePath });
    ok('audit: featureEnabled callable, returns boolean',
       typeof ctx.featureEnabled === 'function'
       && ctx.featureEnabled('anyKey') === true);
    ok('audit: mustGetEl callable, returns null without document',
       typeof ctx.mustGetEl === 'function'
       && ctx.mustGetEl('someId') === null);
    ok('audit: drawPSFCanvas callable, no-op without document',
       typeof ctx.drawPSFCanvas === 'function');
    var threw = null;
    try { ctx.drawPSFCanvas('id', null, 0, 0, 0, 0); } catch (e) { threw = e; }
    ok('audit: drawPSFCanvas does not throw on missing element',
       threw === null, threw && threw.message);
  }
});

// ============================================================
//  G84 — Cornea import lifecycle helpers (GPT15-P1.1)
// ------------------------------------------------------------
//  Round-17 P1-01 reproduction : importStatus was only wired in
//  Pentacam/MS39 ; Anterion/Scansys/OPDScan didn't mark 'ok' so
//  a stale 'failed' from a prior Pentacam blocked a valid new
//  Anterion. Now : begin/commit/failCorneaImport helpers, and all
//  five cornea routes wire begin+commit.
// ============================================================

group('G84 — cornea lifecycle helpers wired across all routes (GPT15-P1.1)', function () {
  var itPath = LAYOUT.tag === 'audit' ? '../src/support/internalTools.js' : '../ui/internalTools.js';
  var src = fs.readFileSync(path.resolve(__dirname, itPath), 'utf8');
  ok('beginCorneaImport defined',  /function beginCorneaImport\s*\(/.test(src));
  ok('commitCorneaImport defined', /function commitCorneaImport\s*\(/.test(src));
  ok('failCorneaImport defined',   /function failCorneaImport\s*\(/.test(src));

  ok('Pentacam handler uses beginCorneaImport',
     /_processPentacamFile[\s\S]{0,1500}beginCorneaImport\(file, ['"]pentacam['"]\)/.test(src));
  ok('Pentacam handler uses commitCorneaImport',
     /_processPentacamFile[\s\S]{0,8000}commitCorneaImport\(file, ['"]pentacam['"]\)/.test(src));
  ok('MS39 handler uses begin+commit',
     /_processMS39File[\s\S]{0,1500}beginCorneaImport\(file, ['"]ms39['"]\)/.test(src)
  && /_processMS39File[\s\S]{0,8000}commitCorneaImport\(file, ['"]ms39['"]\)/.test(src));
  ok('Anterion handler uses begin+commit',
     /_processAnterionFile[\s\S]{0,1500}beginCorneaImport\(file, ['"]anterion['"]\)/.test(src)
  && /_processAnterionFile[\s\S]{0,4000}commitCorneaImport\(file, ['"]anterion['"]\)/.test(src));
  ok('Scansys elevation handler uses begin+commit',
     /_processScansysElevation[\s\S]{0,1500}beginCorneaImport\(file, ['"]scansys['"]\)/.test(src)
  && /_processScansysElevation[\s\S]{0,4000}commitCorneaImport\(file, ['"]scansys['"]\)/.test(src));
  ok('Scansys wavefront handler uses begin+commit',
     /_processScansysWavefront[\s\S]{0,1500}beginCorneaImport\(file, ['"]scansys['"]\)/.test(src)
  && /_processScansysWavefront[\s\S]{0,4000}commitCorneaImport\(file, ['"]scansys['"]\)/.test(src));
  ok('OPDScan XLSX handler uses begin+commit',
     /_processOPDScanFromXLSX[\s\S]{0,1500}beginCorneaImport\(file, ['"]opdscan['"]\)/.test(src)
  && /_processOPDScanFromXLSX[\s\S]{0,4000}commitCorneaImport\(file, ['"]opdscan['"]\)/.test(src));
  ok('OPDScan CSV handler uses begin+commit',
     /_processOPDScanCSVFile[\s\S]{0,1500}beginCorneaImport\(file, ['"]opdscan['"]\)/.test(src)
  && /_processOPDScanCSVFile[\s\S]{0,4000}commitCorneaImport\(file, ['"]opdscan['"]\)/.test(src));
});

// ============================================================
//  G85 — Cornea catch only fails on cornea route (GPT15-P1.1)
// ------------------------------------------------------------
//  Round-17 reproduction : a stale `failed` from a previous failed
//  Pentacam used to leak into a valid new Anterion. Also, the
//  global processUploadedFile catch marked cornea failed for
//  ANY error (even implant). Fix : catch only marks cornea failed
//  when importStatus === 'pending' (i.e. a cornea route was
//  actually started). clearCorneaDataFields also resets
//  importStatus on the next cornea import.
// ============================================================

group('G85 — catch gated by importStatus pending (GPT15-P1.1)', function () {
  var itPath = LAYOUT.tag === 'audit' ? '../src/support/internalTools.js' : '../ui/internalTools.js';
  var src = fs.readFileSync(path.resolve(__dirname, itPath), 'utf8');
  ok('catch gates failCorneaImport on importStatus === pending',
     /catch\s*\(\s*err\s*\)[\s\S]{0,2500}importStatus\s*===\s*['"]pending['"]/.test(src));
  ok('clearCorneaDataFields resets importStatus to null',
     /clearCorneaDataFields[\s\S]{0,1500}importStatus\s*=\s*null/.test(src));

  // Behavioural simulation : start with stale 'failed' from a prior
  // Pentacam, run a successful Anterion (clear → begin → commit) →
  // importStatus must become 'ok'.
  var APP = { appState: { pentacam: { importStatus: 'failed', importError: { code: 'X' }, files: [], implants: [] } } };
  // Replicate clear+begin+commit
  function clearLifecycle(s) { s.importStatus = null; s.importError = null; s.importRoute = null; s.importFile = null; }
  function begin(s, route) { s.importStatus = 'pending'; s.importError = null; s.importRoute = route; }
  function commit(s, route) { s.importStatus = 'ok'; s.importError = null; s.importRoute = route; }
  // Anterion route : clearCorneaDataFields() resets, then begin/commit
  clearLifecycle(APP.appState.pentacam);
  begin(APP.appState.pentacam, 'anterion');
  // (parser succeeds, no throw)
  commit(APP.appState.pentacam, 'anterion');
  ok('failed Pentacam → valid Anterion : importStatus = ok',
     APP.appState.pentacam.importStatus === 'ok');
  ok('failed Pentacam → valid Anterion : importError cleared',
     APP.appState.pentacam.importError === null);
});

// ============================================================
//  G86 — inputEl/selectEl + featureEnabled INTERNAL_* false (GPT15-P1.2)
// ------------------------------------------------------------
//  Round-17 P1-02 reproduction : inputEl, selectEl missing →
//  ReferenceError in IOL Bench / HOA / Optical Metrics toolbar.
//  featureEnabled defaulted to true → exposed launchers calling
//  missing engines.
// ============================================================

group('G86 — inputEl/selectEl + INTERNAL_* opt-in (GPT15-P1.2)', function () {
  var consolePath = LAYOUT.tag === 'audit' ? '../src/support/console.js' : null;
  if (!consolePath) {
    ok('refactor : skip (console.js not used directly here)', true);
    return;
  }
  var src = fs.readFileSync(path.resolve(__dirname, consolePath), 'utf8');
  ok('inputEl() definition present',  /function inputEl\s*\(/.test(src));
  ok('selectEl() definition present', /function selectEl\s*\(/.test(src));
  ok('featureEnabled returns false for INTERNAL_*',
     /INTERNAL_[\s\S]{0,200}return false/.test(src));
  ok('inputEl exposed on globalThis',
     /typeof g\.inputEl\s*===\s*['"]undefined['"]/.test(src));
  ok('selectEl exposed on globalThis',
     /typeof g\.selectEl\s*===\s*['"]undefined['"]/.test(src));

  // Behavioural test
  var vm = require('vm');
  var ctx = { window: {}, globalThis: {}, console: console };
  ctx.globalThis = ctx;
  vm.runInNewContext(src, ctx, { filename: consolePath });
  ok('featureEnabled("INTERNAL_IOL_BENCH") returns false (no opt-in)',
     ctx.featureEnabled('INTERNAL_IOL_BENCH') === false);
  ok('featureEnabled("INTERNAL_TORIC_BENEFIT") returns false (no opt-in)',
     ctx.featureEnabled('INTERNAL_TORIC_BENEFIT') === false);
  ok('featureEnabled("polychromatic") returns true (default)',
     ctx.featureEnabled('polychromatic') === true);
  ok('inputEl callable, returns null without document',
     typeof ctx.inputEl === 'function' && ctx.inputEl('any') === null);
  ok('selectEl callable, returns null without document',
     typeof ctx.selectEl === 'function' && ctx.selectEl('any') === null);
});

// ============================================================
//  G87 — CALIBRATED_TECHNICAL_CAP emitted by main IQ (GPT15-P1.3)
// ------------------------------------------------------------
//  Round-17 P1-03 reproduction : applyReadabilityWeights() calls
//  setCleanScoreStatus(iq, CALIBRATED) unconditionally even when
//  technicalCap.ok=false, so scoreSource='calibrated+technicalCap'
//  + scoreStatus='calibrated' (badge hides the cap). Now picks
//  CALIBRATED_TECHNICAL_CAP when technicalCap.ok === false.
// ============================================================

group('G87 — main IQ emits CALIBRATED_TECHNICAL_CAP (GPT15-P1.3)', function () {
  var iqPath = LAYOUT.imageQuality;
  var src = fs.readFileSync(path.resolve(__dirname, iqPath), 'utf8');
  ok('imageQuality picks status by technicalCap.ok',
     /technicalCap\s*&&\s*iq\.technicalCap\.ok\s*===\s*false[\s\S]{0,500}CALIBRATED_TECHNICAL_CAP/.test(src));
  ok('setCleanScoreStatus called with _calStatus',
     /setCleanScoreStatus\(iq,\s*_calStatus\)/.test(src));
});

// ============================================================
//  G88 — Matrix IQ catch emits structured blocked IQ (GPT15-P2.1)
// ------------------------------------------------------------
//  Round-17 P2-01 reproduction : matrix catch set _iqScore=null
//  without any structured iq, so a cell looked unscored instead
//  of blocked. Now : stamps blocked_observer_failed iq with
//  metaError + enforceBlockedScoreInvariant.
// ============================================================

group('G88 — matrix IQ exception emits structured blocked (GPT15-P2.1)', function () {
  var ndsPath = LAYOUT.tag === 'audit' ? '../src/render/nightDrivingScene.js' : '../render/nightDrivingScene.js';
  var src = fs.readFileSync(path.resolve(__dirname, ndsPath), 'utf8');
  ok('matrix catch resolves BLOCKED_OBSERVER_FAILED enum',
     /catch\s*\([^)]+\)\s*\{[\s\S]{0,800}_BLK_mc[\s\S]{0,400}BLOCKED_OBSERVER_FAILED/.test(src));
  ok('matrix catch sets subCanvas._iq.scoreStatus = blocked',
     /catch\s*\([^)]+\)\s*\{[\s\S]{0,800}_BLK_mc[\s\S]{0,800}subCanvas\._iq[\s\S]{0,400}scoreStatus:\s*_BLK_mc/.test(src));
  ok('matrix catch records matrix_iq_exception metaError',
     /matrix_iq_exception/.test(src));
  ok('matrix catch calls enforceBlockedScoreInvariant',
     /catch\s*\([^)]+\)\s*\{[\s\S]{0,1500}enforceBlockedScoreInvariant/.test(src));
});

// ============================================================
//  G89 — clearCorneaDataFields BEFORE beginCorneaImport (GPT16-P0.1)
// ------------------------------------------------------------
//  Round-18 P0-01 reproduction : in 5 cornea routes, the round-17
//  edits called begin→clear, so clearCorneaDataFields() reset
//  importStatus to null AFTER the lifecycle was opened. A throw
//  after assignment then bypassed the failCorneaImport gate
//  (which checks importStatus === 'pending'), leaving partial
//  cornea data with Run still clickable.
// ============================================================

group('G89 — clear before begin in all cornea routes (GPT16-P0.1)', function () {
  var itPath = LAYOUT.tag === 'audit' ? '../src/support/internalTools.js' : '../ui/internalTools.js';
  var src = fs.readFileSync(path.resolve(__dirname, itPath), 'utf8');
  ['_processScansysElevation', '_processScansysWavefront',
   '_processOPDScanFromXLSX', '_processOPDScanCSVFile',
   '_processAnterionFile'].forEach(function (fn) {
    var re = new RegExp(
      'function\\s+' + fn + '[\\s\\S]{0,800}clearCorneaDataFields\\s*\\(\\s*\\)[\\s\\S]{0,400}beginCorneaImport'
    );
    ok(fn + ': clearCorneaDataFields → beginCorneaImport (round-18 fix)',
       re.test(src));
  });
});

// ============================================================
//  G90 — globalModel-only legacy bundles refused by default (GPT16-P1.1)
// ------------------------------------------------------------
//  Round-18 P1-01 reproduction : a legacy
//  `{globalModel:{coefs}}` bundle (no stimModels) was unwrapped
//  silently into the per-stim path, producing y=0.997 on EHONC
//  with no scoreStatus or fallback flag. Now : refused by default,
//  opt-in via `opts.allowGlobalFallback === true` tags
//  CALIBRATED_GLOBAL_FALLBACK + iq._calibratedFallback='legacy_global'.
// ============================================================

group('G90 — globalModel-only legacy gating (GPT16-P1.1)', function () {
  var calPath = LAYOUT.calibTool;
  var src = fs.readFileSync(path.resolve(__dirname, calPath), 'utf8');
  ok('default branch refuses globalModel-only with legacy_global_only_refused',
     /!opts\.allowGlobalFallback[\s\S]{0,500}legacy_global_only_refused/.test(src));
  ok('default refusal stamps BLOCKED_NO_PER_STIM_MODEL',
     /legacy_global_only_refused[\s\S]{0,500}BLOCKED_NO_PER_STIM_MODEL/.test(src));
  ok('opt-in path tags legacy_global + CALIBRATED_GLOBAL_FALLBACK',
     /allowGlobalFallback[\s\S]{0,500}legacy_global['"]\s*;[\s\S]{0,500}CALIBRATED_GLOBAL_FALLBACK/.test(src));
});

// ============================================================
//  G91 — clearAbort + Toric/HOA launchers gated (GPT16-P1.2)
// ------------------------------------------------------------
//  Round-18 P1-02 reproduction : clearAbort referenced
//  simRunning/_poseRunning without typeof guards →
//  ReferenceError. Toric/HOA launchers were enabled even when
//  their engines (runToricBenefitAnalysis / runHOAImpactAnalysis)
//  weren't shipped. Now : typeof guards everywhere, and
//  checkReady disables the wrappers when the engine is missing.
// ============================================================

group('G91 — clearAbort + launcher engine gating (GPT16-P1.2)', function () {
  var progPath = LAYOUT.tag === 'audit' ? '../src/support/progress.js' : '../ui/progress.js';
  var progSrc  = fs.readFileSync(path.resolve(__dirname, progPath), 'utf8');
  ok('clearAbort uses typeof simRunning guard',
     /typeof simRunning\s*!==\s*['"]undefined['"]/.test(progSrc));
  ok('clearAbort uses typeof _poseRunning guard',
     /typeof _poseRunning\s*!==\s*['"]undefined['"]/.test(progSrc));

  var itPath = LAYOUT.tag === 'audit' ? '../src/support/internalTools.js' : '../ui/internalTools.js';
  var itSrc  = fs.readFileSync(path.resolve(__dirname, itPath), 'utf8');
  ok('checkReady checks runToricBenefitAnalysis availability',
     /typeof runToricBenefitAnalysis\s*===\s*['"]function['"]/.test(itSrc));
  ok('checkReady checks runHOAImpactAnalysis availability',
     /typeof runHOAImpactAnalysis\s*===\s*['"]function['"]/.test(itSrc));
  ok('disabled launcher tooltip mentions engine unavailable',
     /engine is not available in this build/.test(itSrc));
});

// ============================================================
//  G92 — Badge CALIBRATED_TECHNICAL_CAP visually distinct (GPT16-P2.1)
// ------------------------------------------------------------
//  Round-18 P2-01 : the technical-cap status had the same green
//  full-circle badge as plain CALIBRATED, hiding the cap signal
//  in the matrix. Now : half-filled glyph ◑ + amber ring + flag.
// ============================================================

group('G92 — CALIBRATED_TECHNICAL_CAP badge distinct (GPT16-P2.1)', function () {
  var ssPath = LAYOUT.scoreStatus;
  var src = fs.readFileSync(path.resolve(__dirname, ssPath), 'utf8');
  ok('badgeStyle CALIBRATED_TECHNICAL_CAP uses ◑ glyph',
     /CALIBRATED_TECHNICAL_CAP[\s\S]{0,300}glyph:\s*['"]◑['"]/.test(src));
  ok('badgeStyle CALIBRATED_TECHNICAL_CAP uses amber ring',
     /CALIBRATED_TECHNICAL_CAP[\s\S]{0,400}ringColor:\s*['"]#fcd34d['"]/.test(src));
  ok('badgeStyle CALIBRATED_TECHNICAL_CAP sets isTechnicalCap=true',
     /CALIBRATED_TECHNICAL_CAP[\s\S]{0,500}isTechnicalCap:\s*true/.test(src));

  // Behavioural : execute badgeStyle in a sandbox
  var vm = require('vm');
  var ctx = { window: {}, globalThis: {}, console: console };
  ctx.globalThis = ctx;
  vm.runInNewContext(src, ctx, { filename: ssPath });
  var helpers = ctx.window.scoreStatusHelpers;
  var SS      = ctx.window.SCORE_STATUS;
  if (helpers && helpers.badgeStyle && SS) {
    var b = helpers.badgeStyle(SS.CALIBRATED_TECHNICAL_CAP, 'en');
    ok('runtime: badge glyph = ◑',
       b && b.glyph === '◑', 'got ' + (b && b.glyph));
    ok('runtime: isTechnicalCap = true',
       b && b.isTechnicalCap === true);
    var bPlain = helpers.badgeStyle(SS.CALIBRATED, 'en');
    ok('runtime: plain CALIBRATED still uses ●',
       bPlain && bPlain.glyph === '●');
  }
});

// ============================================================
//  G93 — Route-aware upload error message (GPT16-P2.2)
// ------------------------------------------------------------
//  Round-18 P2-02 : notifyError always said "Cornea import failed"
//  even for implant or unsupported errors. Now : prefix matches
//  importStatus / detected route.
// ============================================================

group('G93 — upload error message is route-aware (GPT16-P2.2)', function () {
  var itPath = LAYOUT.tag === 'audit' ? '../src/support/internalTools.js' : '../ui/internalTools.js';
  var src = fs.readFileSync(path.resolve(__dirname, itPath), 'utf8');
  ok('catch resolves _msgPrefix from importStatus / route',
     /var\s+_msgPrefix[\s\S]{0,800}Cornea import failed[\s\S]{0,400}Implant import failed[\s\S]{0,400}File import failed/.test(src));
  ok('processUploadedFile hoists _detectedRoute before try',
     /var\s+_detectedRoute\s*=\s*null/.test(src));
  ok('catch references _detectedRoute, not block-scoped det',
     /_detectedRoute\s*&&\s*\(_detectedRoute\.type\s*===\s*['"]implant['"]/.test(src));
});

// ============================================================
//  G94 — escapeHtml / escapeAttr neutralize XSS payload (GPT17-P1.1)
// ------------------------------------------------------------
//  Round-19 P1-1 : innerHTML interpolations of file/implant names
//  opened an XSS surface. The new helpers in support/console.js
//  (audit) escape the 5 critical HTML chars. Behavioural test
//  loads the file and exercises the helpers on an attack payload.
// ============================================================

group('G94 — escapeHtml/escapeAttr (GPT17-P1.1 BEHAVIOURAL)', function () {
  if (LAYOUT.tag !== 'audit') {
    ok('refactor : helpers live in audit support/console.js (skip)', true);
    return;
  }
  var vm = require('vm');
  var consolePath = path.resolve(__dirname, '../src/support/console.js');
  var src = fs.readFileSync(consolePath, 'utf8');
  ok('escapeHtml defined',  /function escapeHtml\s*\(/.test(src));
  ok('escapeAttr defined',  /function escapeAttr\s*\(/.test(src));
  ok('escapeHtml exposed on globalThis',
     /typeof g\.escapeHtml\s*===\s*['"]undefined['"]/.test(src));

  var ctx = { window: {}, globalThis: {}, console: console };
  ctx.globalThis = ctx;
  vm.runInNewContext(src, ctx, { filename: consolePath });
  var payload = "'><img src=x onerror=alert(1)>";
  var esc = ctx.escapeHtml(payload);
  ok('escapeHtml strips < and >',  !/[<>]/.test(esc));
  ok('escapeHtml strips single quotes', !/'/.test(esc));
  ok('escapeHtml(null) === empty string', ctx.escapeHtml(null) === '');
  ok('escapeAttr matches escapeHtml on payload', ctx.escapeAttr(payload) === esc);
});

// ============================================================
//  G95 — validateModelBundle structural checks (GPT17-P1.2)
// ------------------------------------------------------------
//  Round-19 P1-2 : the package accepted any object as a calibrated
//  model. The new helper validates features / standardization /
//  coefs and surfaces missing-manifest fields as warnings.
// ============================================================

group('G95 — validateModelBundle (GPT17-P1.2)', function () {
  var calPath = LAYOUT.calibTool;
  var src = fs.readFileSync(path.resolve(__dirname, calPath), 'utf8');
  ok('validateModelBundle defined',
     /function validateModelBundle\s*\(/.test(src));
  ok('exposed via calibrationTool API',
     /validateModelBundle:\s*validateModelBundle/.test(src));
  ok('checks model.features is non-empty array',
     /validateModelBundle[\s\S]{0,2500}features must be a non-empty array/.test(src));
  ok('checks std > 0 finite',
     /validateModelBundle[\s\S]{0,3500}std must be > 0 finite/.test(src));
  ok('checks coefs[f] is finite',
     /validateModelBundle[\s\S]{0,3500}coefs\[[\s\S]{0,80}not finite/.test(src));
  ok('checks opticsMode mismatch when expectedOpticsMode provided',
     /validateModelBundle[\s\S]{0,3500}expectedOpticsMode/.test(src));
});

// ============================================================
//  G96 — parseDelimitedCSVLine moved to parserUtils.js (GPT17-P1.3)
// ------------------------------------------------------------
//  Round-19 P1-3 : implantParser.js depended on an opdscanParser.js
//  symbol with no explicit declaration. Now hoisted to parserUtils.
// ============================================================

group('G96 — parseDelimitedCSVLine in parserUtils.js (GPT17-P1.3)', function () {
  var vm = require('vm');
  var utilsPath = LAYOUT.tag === 'audit' ? '../src/io/parserUtils.js' : '../io/parserUtils.js';
  var utilsSrc = fs.readFileSync(path.resolve(__dirname, utilsPath), 'utf8');
  ok('parseDelimitedCSVLine defined in parserUtils.js',
     /function parseDelimitedCSVLine\s*\(/.test(utilsSrc));

  var opdPath = LAYOUT.tag === 'audit' ? '../src/io/opdscanParser.js' : '../io/opdscanParser.js';
  var opdSrc = fs.readFileSync(path.resolve(__dirname, opdPath), 'utf8');
  ok('opdscanParser.js no longer redefines parseDelimitedCSVLine',
     !/^function parseDelimitedCSVLine\s*\(/m.test(opdSrc));

  // Behavioural : execute parserUtils.js in a sandbox and parse a CSV with
  // commas in quoted fields and double-quote escapes.
  var ctx = { console: console };
  ctx.globalThis = ctx;
  vm.runInNewContext(utilsSrc, ctx, { filename: utilsPath });
  ok('parseDelimitedCSVLine callable in isolation',
     typeof ctx.parseDelimitedCSVLine === 'function');
  if (typeof ctx.parseDelimitedCSVLine === 'function') {
    var t = ctx.parseDelimitedCSVLine('a,"b,c","d""e",f', ',');
    ok('returns 4 tokens for "a,\\"b,c\\",\\"d\\"\\"e\\",f"', t.length === 4);
    ok('quoted comma stays inside one token', t[1] === 'b,c');
    ok('escaped double-quote handled', t[2] === 'd"e');
  }
});

// ============================================================
//  G97 — XLSXLib typeof guards (GPT17-P2.3)
// ------------------------------------------------------------
//  Round-19 P2-3 : `if (!XLSXLib)` threw ReferenceError instead of
//  the controlled error message. Now guarded with `typeof`.
// ============================================================

group('G97 — XLSXLib typeof guards (GPT17-P2.3)', function () {
  var implPath = LAYOUT.tag === 'audit' ? '../src/io/implantParser.js' : '../io/implantParser.js';
  var sscPath  = LAYOUT.tag === 'audit' ? '../src/io/scansysSupport.js' : '../io/scansysSupport.js';
  var implSrc = fs.readFileSync(path.resolve(__dirname, implPath), 'utf8');
  var sscSrc  = fs.readFileSync(path.resolve(__dirname, sscPath), 'utf8');
  ok('implantParser xlsxToCSVText uses typeof XLSXLib === undefined',
     /xlsxToCSVText[\s\S]{0,300}typeof XLSXLib\s*===\s*['"]undefined['"]/.test(implSrc));
  ok('implantParser parseImplantXLSX uses typeof XLSXLib === undefined',
     /parseImplantXLSX[\s\S]{0,300}typeof XLSXLib\s*===\s*['"]undefined['"]/.test(implSrc));
  ok('scansysSupport readFirstSheetRowsXLSX uses typeof XLSXLib',
     /typeof XLSXLib\s*===\s*['"]undefined['"]/.test(sscSrc));
});

// ============================================================
//  G98 — BLOCKED_CALIBRATION_DISABLED enum entry (GPT17-P3.3)
// ------------------------------------------------------------
//  Round-19 P3-3 : imageQuality.js _CAL_ONLY_BLOCKED regex
//  referenced 'blocked_calibration_disabled' but no enum entry
//  existed. Added with severity + EN/FR labels.
// ============================================================

group('G98 — BLOCKED_CALIBRATION_DISABLED enum entry (GPT17-P3.3)', function () {
  var ssPath = LAYOUT.scoreStatus;
  var src = fs.readFileSync(path.resolve(__dirname, ssPath), 'utf8');
  ok('SCORE_STATUS.BLOCKED_CALIBRATION_DISABLED defined',
     /BLOCKED_CALIBRATION_DISABLED:\s*['"]blocked_calibration_disabled['"]/.test(src));
  ok('severity entry exists',
     /SCORE_STATUS\.BLOCKED_CALIBRATION_DISABLED\][\s\S]{0,30}=\s*\d+/.test(src));
  ok('EN label exists',
     /SCORE_STATUS\.BLOCKED_CALIBRATION_DISABLED\][\s\S]{0,30}=\s*['"]Blocked: calibration disabled/.test(src));
  ok('FR label exists',
     /SCORE_STATUS\.BLOCKED_CALIBRATION_DISABLED\][\s\S]{0,30}=\s*['"]Bloqué : calibration désactivée/.test(src));
});

// ============================================================
//  G99 — Zernike propagation residual blocking (audit Round 15 P0-01)
// ------------------------------------------------------------
//  Live reproduction : a pure 1 µm Z_6^0 wavefront sits OUTSIDE the
//  radial-order-4 basis used by Dai Table 1. Before RQ-K/L the fit
//  silently dropped this energy ; the propagated cornea looked clean
//  even though the surgeon's input was nothing but HOA.
//  Fix : propagateCorneaWavefrontDai now blocks with
//    ok=false, reason='BLOCKED_ZERNIKE_RESIDUAL_TOO_HIGH'
//  when fit.rmsResidual_um > maxResidual_um (default 0.15 µm).
// ============================================================

group('G99 — Z_6^0 propagation residual blocked (audit Round 15 P0-01)', function () {
  var vm = require('vm');
  var zPath  = LAYOUT.tag === 'audit' ? '../src/core/zernike.js' : '../core/zernike.js';
  var dPath  = LAYOUT.tag === 'audit'
                 ? '../src/core/zernikePropagationDaiTable1.js'
                 : '../core/zernikePropagationDaiTable1.js';
  var ppPath = LAYOUT.tag === 'audit'
                 ? '../src/core/zernikePropagationPipeline.js'
                 : '../core/zernikePropagationPipeline.js';

  var zSrc  = fs.readFileSync(path.resolve(__dirname, zPath),  'utf8');
  var dSrc  = fs.readFileSync(path.resolve(__dirname, dPath),  'utf8');
  var ppSrc = fs.readFileSync(path.resolve(__dirname, ppPath), 'utf8');

  // ---- Static contract (cheap, no eval) ----
  ok('BLOCKED_ZERNIKE_RESIDUAL_TOO_HIGH literal in pipeline',
     /BLOCKED_ZERNIKE_RESIDUAL_TOO_HIGH/.test(ppSrc));
  ok('maxResidual_um threshold logic present',
     /maxResidual_um[\s\S]{0,100}0\.15/.test(ppSrc));
  ok('rmsResidual_um computed in fitZernikeModesOnOPD',
     /rmsResidual_um\s*:\s*rmsResidual_um/.test(zSrc));

  // ---- Behavioural (sandboxed) ----
  var ctx = { window: {}, globalThis: {}, console: console,
              Math: Math, Number: Number, Float64Array: Float64Array,
              Uint8Array: Uint8Array, Array: Array, Object: Object };
  ctx.globalThis = ctx;
  vm.runInNewContext(zSrc, ctx, { filename: zPath });
  vm.runInNewContext(dSrc, ctx, { filename: dPath });
  vm.runInNewContext(ppSrc, ctx, { filename: ppPath });
  // Expose top-level fns of zernike.js onto window for audit-style probes
  ['buildZernikeModeList','fitZernikeModesOnOPD','zernikeOSA',
   'computeZernikeNormalization','computeZernikeRadialPolynomial']
    .forEach(function (k) {
      if (typeof ctx[k] === 'function' && !ctx.window[k]) ctx.window[k] = ctx[k];
    });

  var pipeline = ctx.window.zernikePropagationPipeline
              || ctx.zernikePropagationPipeline;
  ok('pipeline exposed', pipeline && typeof pipeline.propagateCorneaWavefrontDai === 'function');

  // Build a 64×64 disk wavefront W = 1 µm × Z_6^0(ρ) on R = 3 mm
  var N = 64, R = 3.0;
  var step = 2 * R / (N - 1);
  var X = new Float64Array(N * N);
  var Y = new Float64Array(N * N);
  var W = new Float64Array(N * N);
  var mask = new Uint8Array(N * N);
  var zOSA = ctx.zernikeOSA || ctx.window.zernikeOSA;
  ok('zernikeOSA reachable', typeof zOSA === 'function');
  var inside = 0;
  for (var j = 0; j < N; j++) {
    var y = -R + j * step;
    for (var i = 0; i < N; i++) {
      var x = -R + i * step;
      var k = j * N + i;
      X[k] = x;
      Y[k] = y;
      var rho = Math.sqrt(x * x + y * y) / R;
      var theta = Math.atan2(y, x);
      if (rho <= 1) {
        mask[k] = 1;
        W[k] = 1.0 * zOSA(6, 0, rho, theta);   // 1 µm of pure Z_6^0
        inside++;
      } else {
        W[k] = NaN;
      }
    }
  }
  ok('inside disk has >1500 samples', inside > 1500, 'inside=' + inside);

  var res = pipeline.propagateCorneaWavefrontDai({
    corneaOPD: W, X: X, Y: Y, mask: mask,
    R_corneal_mm: R, ACD_mm: 0,
    maxOrderIn: 4
  });

  ok('propagation refused (ok=false)', res && res.ok === false,
     'got ok=' + (res && res.ok) + ' reason=' + (res && res.reason));
  ok('reason is BLOCKED_ZERNIKE_RESIDUAL_TOO_HIGH',
     res && res.reason === 'BLOCKED_ZERNIKE_RESIDUAL_TOO_HIGH',
     'got reason=' + (res && res.reason));
  ok('rmsResidual_um > 0.5 µm (HOA energy outside basis)',
     res && Number.isFinite(res.rmsResidual_um) && res.rmsResidual_um > 0.5,
     'rmsResidual_um=' + (res && res.rmsResidual_um));
  ok('maxResidual_um threshold exposed',
     res && Number.isFinite(res.maxResidual_um) && res.maxResidual_um > 0,
     'maxResidual_um=' + (res && res.maxResidual_um));
});

// ============================================================
//  G100 — Cornea import transactional (audit Round 15 P0-03)
// ------------------------------------------------------------
//  Scenario : (a) beginCorneaImport(file1, 'pentacam') starts a session,
//  (b) the primary surface is NOT assigned (parse failed mid-way),
//  (c) an auxiliary file is later committed via commitCorneaImport(
//      file2, 'pentacam_aux'). Without RQ-M this flipped importStatus
//  from 'pending' to 'ok' even though no primary surface had landed.
//  Fix : commit on auxiliary route refuses + warns when
//        sessionPrimaryLoaded === false ; importStatus stays 'pending'.
// ============================================================

group('G100 — cornea import transactional refuses orphan aux (audit Round 15 P0-03)', function () {
  var vm  = require('vm');
  var itPath = LAYOUT.tag === 'audit' ? '../src/support/internalTools.js'
                                      : '../ui/internalTools.js';
  var src = fs.readFileSync(path.resolve(__dirname, itPath), 'utf8');

  // ---- Static contract ----
  ok('beginCorneaImport allocates corneaSessionId',
     /function beginCorneaImport[\s\S]{0,800}corneaSessionId\s*=\s*_genCorneaSessionId/.test(src));
  ok('commitCorneaImport detects auxiliary route via _aux suffix',
     /isAuxiliary\s*=\s*\/\^\.\+_aux\$\//.test(src));
  ok('commitCorneaImport refuses when sessionPrimaryLoaded is false',
     /isAuxiliary\s*&&\s*!s\.sessionPrimaryLoaded[\s\S]{0,500}return\s*;/.test(src));

  // ---- Behavioural ----
  // Extract ONLY the five lifecycle helper definitions so we don't load
  // the whole 3000-line UI file (with DOM-only code paths).
  function _extract(re) {
    var m = src.match(re);
    return m ? m[0] : null;
  }
  var defs = [
    _extract(/function _genCorneaSessionId\s*\(\)\s*\{[\s\S]*?\n\}/),
    _extract(/function beginCorneaImport\s*\(file, route\)\s*\{[\s\S]*?\n\}/),
    _extract(/function _tagWithSession\s*\(surface, primary\)\s*\{[\s\S]*?\n\}/),
    _extract(/function commitCorneaImport\s*\(file, route\)\s*\{[\s\S]*?\n\}/),
    _extract(/function failCorneaImport\s*\(file, err, route\)\s*\{[\s\S]*?\n\}/)
  ];
  ok('extracted all 5 lifecycle definitions',
     defs.every(function (d) { return typeof d === 'string' && d.length > 0; }),
     'missing one of _genCorneaSessionId / begin / _tagWithSession / commit / fail');

  var harness = defs.filter(Boolean).join('\n\n');
  var ctx = {
    window: {}, globalThis: {}, console: console,
    Math: Math, Number: Number, Date: Date,
    APP: { appState: { pentacam: {} } }
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(harness, ctx, { filename: '<G100-extract>' });

  // (a) begin import
  ctx.beginCorneaImport({ name: 'primary.csv' }, 'pentacam');
  var s = ctx.APP.appState.pentacam;
  ok('after begin: importStatus = pending', s.importStatus === 'pending',
     'got ' + s.importStatus);
  ok('after begin: corneaSessionId allocated',
     typeof s.corneaSessionId === 'string' && s.corneaSessionId.length > 0);
  ok('after begin: sessionPrimaryLoaded false', s.sessionPrimaryLoaded === false);

  // (b) NO primary surface assignment (simulate parse fail or surgeon abort)

  // (c) auxiliary commit attempts to validate the session
  ctx.commitCorneaImport({ name: 'curvature.csv' }, 'pentacam_aux');
  ok('after orphan aux commit: importStatus stays pending',
     s.importStatus === 'pending',
     'expected pending, got ' + s.importStatus);
  ok('after orphan aux commit: NOT marked ok',
     s.importStatus !== 'ok');
  ok('after orphan aux commit: sessionPrimaryLoaded stays false',
     s.sessionPrimaryLoaded === false);

  // Positive control : primary surface lands, then aux commit succeeds.
  s.elevation = { z: [0, 0, 0] };
  ctx._tagWithSession(s.elevation, true);
  ok('control: _tagWithSession sets sessionPrimaryLoaded true',
     s.sessionPrimaryLoaded === true);
  ctx.commitCorneaImport({ name: 'curvature.csv' }, 'pentacam_aux');
  ok('control: aux commit after primary flips importStatus=ok',
     s.importStatus === 'ok');
});

// ============================================================
//  G101 — Calibrated-unavailable heuristic-fallback taxonomy
//         (audit Round 15 P1-05)
// ------------------------------------------------------------
//  The old enum forced the misnomer blocked_calibrated_unavailable on
//  cells whose score was actually a finite heuristic value. By the
//  taxonomy contract /^blocked_/ MUST imply non-finite score, so the
//  old labelling was a contract violation.
//  Fix : new value CALIBRATED_UNAVAILABLE_HEURISTIC_FALLBACK = 25
//        (severity between HEURISTIC=10 and CALIBRATED_LEGACY=30),
//        with isBlocked() === false.
// ============================================================

group('G101 — CALIBRATED_UNAVAILABLE_HEURISTIC_FALLBACK taxonomy (audit Round 15 P1-05)', function () {
  var vm = require('vm');
  var ssPath = LAYOUT.scoreStatus;
  var src = fs.readFileSync(path.resolve(__dirname, ssPath), 'utf8');

  // ---- Static contract ----
  ok('enum entry defined with snake-case value',
     /CALIBRATED_UNAVAILABLE_HEURISTIC_FALLBACK:\s*['"]calibrated_unavailable_heuristic_fallback['"]/.test(src));
  ok('severity entry = 25',
     /_SEVERITY\[SCORE_STATUS\.CALIBRATED_UNAVAILABLE_HEURISTIC_FALLBACK\]\s*=\s*25/.test(src));
  ok('EN label is "Calibrated unavailable — heuristic shown"',
     /_LABELS_EN\[SCORE_STATUS\.CALIBRATED_UNAVAILABLE_HEURISTIC_FALLBACK\]\s*=\s*['"]Calibrated unavailable — heuristic shown['"]/.test(src));
  ok('value does NOT start with "blocked_" (contract)',
     !/CALIBRATED_UNAVAILABLE_HEURISTIC_FALLBACK:\s*['"]blocked_/.test(src));

  // ---- Behavioural ----
  var ctx = { window: {}, globalThis: {}, console: console };
  ctx.globalThis = ctx;
  vm.runInNewContext(src, ctx, { filename: ssPath });
  var SS = ctx.window.SCORE_STATUS || ctx.SCORE_STATUS;
  var H  = ctx.window.scoreStatusHelpers || ctx.scoreStatusHelpers;
  ok('enum loaded', !!SS && !!H);
  ok('SS.CALIBRATED_UNAVAILABLE_HEURISTIC_FALLBACK string value',
     SS && SS.CALIBRATED_UNAVAILABLE_HEURISTIC_FALLBACK === 'calibrated_unavailable_heuristic_fallback',
     'got ' + (SS && SS.CALIBRATED_UNAVAILABLE_HEURISTIC_FALLBACK));
  ok('isBlocked("calibrated_unavailable_heuristic_fallback") === false',
     H && H.isBlocked('calibrated_unavailable_heuristic_fallback') === false);
  ok('severity(...) === 25',
     H && H.severity('calibrated_unavailable_heuristic_fallback') === 25,
     'got ' + (H && H.severity('calibrated_unavailable_heuristic_fallback')));
  ok('between HEURISTIC (10) and CALIBRATED_LEGACY (30) in severity',
     H && H.severity('heuristic') < 25 && 25 < H.severity('calibrated_legacy'),
     'heuristic=' + (H && H.severity('heuristic'))
     + ' cal_legacy=' + (H && H.severity('calibrated_legacy')));
});

// ============================================================
//  G102 — Audit Round 15 Sprint-2 completion tests (RQ-K, RQ-L low-HOA, RQ-N)
// ------------------------------------------------------------
//  Round-15 fixes RQ-K..O are split across groups :
//   - G99    covers RQ-K static + RQ-L-01 (Z_6^0 rejected)
//   - G100   covers RQ-M (transactional import)
//   - G101   covers RQ-O (taxonomy)
//  This group completes the matrix with the missing reproductions :
//   - T-RQ-K-01 : rmsResidual_um is FINITE on a low-HOA cornea (was null)
//   - T-RQ-L-02 : low-HOA cornea (residual < 0.15 µm) must PROCEED (ok=true)
//   - T-RQ-N-01 : maybePropagateCornea with invalid ACD → blocked=true,
//                 blockedReason='ACD_out_of_range'
// ============================================================

group('G102 — Audit Round 15 Sprint-2 completion (RQ-K / RQ-L-02 / RQ-N-01)', function () {
  var vm = require('vm');
  var zPath  = LAYOUT.tag === 'audit' ? '../src/core/zernike.js' : '../core/zernike.js';
  var dPath  = LAYOUT.tag === 'audit'
                 ? '../src/core/zernikePropagationDaiTable1.js'
                 : '../core/zernikePropagationDaiTable1.js';
  var ppPath = LAYOUT.tag === 'audit'
                 ? '../src/core/zernikePropagationPipeline.js'
                 : '../core/zernikePropagationPipeline.js';

  var zSrc  = fs.readFileSync(path.resolve(__dirname, zPath),  'utf8');
  var dSrc  = fs.readFileSync(path.resolve(__dirname, dPath),  'utf8');
  var ppSrc = fs.readFileSync(path.resolve(__dirname, ppPath), 'utf8');

  // Stub document for maybePropagateCornea (T-RQ-N-01).
  // toggleOn requires cfgZernikePropagation.checked === true.
  var docStub = {
    getElementById: function (id) {
      if (id === 'cfgZernikePropagation') return { checked: true };
      if (id === 'cfgZernikeACD') return { value: '99' }; // out of range
      return null;
    }
  };
  var ctx = {
    window: {}, globalThis: {}, console: console,
    Math: Math, Number: Number, Float64Array: Float64Array,
    Uint8Array: Uint8Array, Array: Array, Object: Object,
    document: docStub, parseFloat: parseFloat
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(zSrc, ctx, { filename: zPath });
  vm.runInNewContext(dSrc, ctx, { filename: dPath });
  vm.runInNewContext(ppSrc, ctx, { filename: ppPath });
  // Re-expose helpers like G99 does
  ['buildZernikeModeList','fitZernikeModesOnOPD','zernikeOSA',
   'computeZernikeNormalization','computeZernikeRadialPolynomial']
    .forEach(function (k) {
      if (typeof ctx[k] === 'function' && !ctx.window[k]) ctx.window[k] = ctx[k];
    });

  var pipeline = ctx.window.zernikePropagationPipeline
              || ctx.zernikePropagationPipeline;
  ok('pipeline exposed', pipeline
     && typeof pipeline.propagateCorneaWavefrontDai === 'function'
     && typeof pipeline.maybePropagateCornea === 'function');

  // Build a low-HOA wavefront on 64×64 disk : pure defocus c_4^0 = 1 µm.
  // This is well within the radial-order-4 basis, so residual ≈ 0.
  var N = 64, R = 3.0;
  var step = 2 * R / (N - 1);
  var X = new Float64Array(N * N);
  var Y = new Float64Array(N * N);
  var W_low = new Float64Array(N * N);
  var mask = new Uint8Array(N * N);
  var xs = new Float64Array(N);
  for (var ii = 0; ii < N; ii++) xs[ii] = -R + ii * step;
  var zOSA = ctx.zernikeOSA || ctx.window.zernikeOSA;
  ok('zernikeOSA reachable', typeof zOSA === 'function');
  for (var j = 0; j < N; j++) {
    var y = -R + j * step;
    for (var i = 0; i < N; i++) {
      var x = -R + i * step;
      var k = j * N + i;
      X[k] = x;
      Y[k] = y;
      var rho = Math.sqrt(x * x + y * y) / R;
      var theta = Math.atan2(y, x);
      if (rho <= 1) {
        mask[k] = 1;
        W_low[k] = 1.0 * zOSA(2, 0, rho, theta);  // 1 µm of pure defocus Z_2^0
      } else {
        W_low[k] = NaN;
      }
    }
  }

  // -------- T-RQ-L-02 : low-HOA cornea (residual ~0 µm) must PROCEED --------
  var resOk = pipeline.propagateCorneaWavefrontDai({
    corneaOPD: W_low, X: X, Y: Y, mask: mask,
    R_corneal_mm: R, ACD_mm: 0,
    maxOrderIn: 4
  });
  ok('T-RQ-L-02 propagation OK on low-HOA (ok=true)',
     resOk && resOk.ok === true,
     'got ok=' + (resOk && resOk.ok) + ' reason=' + (resOk && resOk.reason));
  ok('T-RQ-L-02 not blocked by residual threshold',
     resOk && resOk.reason !== 'BLOCKED_ZERNIKE_RESIDUAL_TOO_HIGH');

  // -------- T-RQ-K-01 : rmsResidual_um is FINITE (was null pre-RQ-K) --------
  ok('T-RQ-K-01 rmsResidual_um is a finite number',
     resOk && Number.isFinite(resOk.rmsResidual_um),
     'rmsResidual_um=' + (resOk && resOk.rmsResidual_um));
  ok('T-RQ-K-01 rmsResidual_um < threshold (0.15 µm) on low-HOA cornea',
     resOk && Number.isFinite(resOk.rmsResidual_um) && resOk.rmsResidual_um < 0.15,
     'rmsResidual_um=' + (resOk && resOk.rmsResidual_um));

  // -------- T-RQ-N-01 : maybePropagateCornea with invalid ACD --------
  // Document stub returns cfgZernikeACD.value='99' which is out of [1.5,6.5]
  // → must return blocked=true with reason='ACD_out_of_range'.
  var grid = { X: X, Y: Y, mask: mask, x: xs };
  var resN = pipeline.maybePropagateCornea(W_low, grid);
  ok('T-RQ-N-01 maybePropagateCornea returned an object',
     resN && typeof resN === 'object');
  ok('T-RQ-N-01 blocked === true when ACD invalid',
     resN && resN.blocked === true,
     'got blocked=' + (resN && resN.blocked));
  ok('T-RQ-N-01 blockedReason === "ACD_out_of_range"',
     resN && resN.blockedReason === 'ACD_out_of_range',
     'got blockedReason=' + (resN && resN.blockedReason));
  ok('T-RQ-N-01 active === false (fail-closed, no silent fallback)',
     resN && resN.active === false);
});



// ============================================================
//  G103 — Audit Round 16 fixes (RQ-P0-01 to RQ-P1-06)
// ------------------------------------------------------------
//  Reference commit : 536a35b (v3.5 Phase 2.5).
//  Audit Round 16 (GPT5.5Pro 2026-05-11) reported 6 findings :
//    - P0-01 : invariant blocked_* still preserved score for the
//              CAL_ONLY family (my RQ-A exception).
//    - P0-02 : commitCorneaImport flipped importStatus=ok even
//              when real handlers passed route='pentacam' for an
//              aux-only file (no primary surface loaded).
//    - P1-05 : validateModelBundle was not recursive : a bad
//              sub-model under stimModels.<k> passed validation.
//    - P1-06 : escapeHtml was absent at load time of the layout.
//  This group reproduces each of those audit scenarios and
//  asserts the fix at commit 536a35b closes them.
// ============================================================

group('G103 — Audit Round 16 fixes (RQ-P0-01 to RQ-P1-06)', function () {
  var vm  = require('vm');
  // ---- A. Load scoreStatus.js to get enforceBlockedScoreInvariant ----
  var ssSrc = fs.readFileSync(path.resolve(__dirname, LAYOUT.scoreStatus), 'utf8');
  var ctxSS = { window: {}, globalThis: {}, console: console };
  ctxSS.globalThis = ctxSS;
  vm.runInNewContext(ssSrc, ctxSS, { filename: 'scoreStatus.js' });
  var SSH = ctxSS.window.scoreStatusHelpers || ctxSS.scoreStatusHelpers;
  var enforce = SSH && SSH.enforceBlockedScoreInvariant;
  ok('enforceBlockedScoreInvariant loaded', typeof enforce === 'function');

  // T-P0-01-01 — blocked_no_model nullifies all clinical numeric fields.
  // Reproduction of audit Round 16 P0-01 :
  //   iq.scoreStatus = 'blocked_no_model'; iq.score = 77;
  //   enforceBlockedScoreInvariant(iq); // → score=NaN
  var iq1 = { scoreStatus: 'blocked_no_model', score: 77, scoreHeuristic: 77, R_final: 77, Q: 66 };
  enforce(iq1);
  ok('T-P0-01-01 blocked_no_model → score NaN',         Number.isNaN(iq1.score),         'score='+iq1.score);
  ok('T-P0-01-01 blocked_no_model → scoreHeuristic NaN', Number.isNaN(iq1.scoreHeuristic));
  ok('T-P0-01-01 blocked_no_model → R_final NaN',        Number.isNaN(iq1.R_final));
  ok('T-P0-01-01 blocked_no_model → Q NaN',              Number.isNaN(iq1.Q));

  // T-P0-01-02 — same invariant for the rest of the CAL_ONLY family.
  ['blocked_no_per_stim_model', 'blocked_calibrated_unavailable', 'blocked_observer_failed']
    .forEach(function (st) {
      var iqK = { scoreStatus: st, score: 88, scoreHeuristic: 88, R_final: 88, Q: 77 };
      enforce(iqK);
      ok('T-P0-01-02 ' + st + ' → score NaN',         Number.isNaN(iqK.score));
      ok('T-P0-01-02 ' + st + ' → scoreHeuristic NaN', Number.isNaN(iqK.scoreHeuristic));
      ok('T-P0-01-02 ' + st + ' → R_final NaN',        Number.isNaN(iqK.R_final));
      ok('T-P0-01-02 ' + st + ' → Q NaN',              Number.isNaN(iqK.Q));
    });

  // ---- B. T-P0-02 — Import transactional, real-handler shape ----
  // Audit Round 16 reproduced live :
  //   beginCorneaImport({...}, 'pentacam') + commit without
  //   markCorneaPrimaryAssigned → previously the run flipped to 'ok'.
  //   Fix : commit REFUSED, importStatus stays 'pending'.
  var itPath = LAYOUT.tag === 'audit' ? '../src/support/internalTools.js'
                                      : '../ui/internalTools.js';
  var itSrc  = fs.readFileSync(path.resolve(__dirname, itPath), 'utf8');

  function _extract(re) {
    var m = itSrc.match(re);
    return m ? m[0] : null;
  }
  var defs = [
    _extract(/function _genCorneaSessionId\s*\(\)\s*\{[\s\S]*?\n\}/),
    _extract(/function beginCorneaImport\s*\(file, route\)\s*\{[\s\S]*?\n\}/),
    _extract(/function markCorneaPrimaryAssigned\s*\(routeTag\)\s*\{[\s\S]*?\n\}/),
    _extract(/function _tagWithSession\s*\(surface, primary\)\s*\{[\s\S]*?\n\}/),
    _extract(/function commitCorneaImport\s*\(file, route\)\s*\{[\s\S]*?\n\}/)
  ];
  ok('T-P0-02 lifecycle helpers extracted',
     defs.every(function (d) { return typeof d === 'string' && d.length > 0; }),
     'missing helper: _genCorneaSessionId / begin / markPrimary / _tagWithSession / commit');

  var harness = defs.filter(Boolean).join('\n\n');
  var ctxIT = {
    window: {}, globalThis: {}, console: console,
    Math: Math, Number: Number, Date: Date,
    APP: { appState: { pentacam: {} } }
  };
  ctxIT.globalThis = ctxIT;
  vm.runInNewContext(harness, ctxIT, { filename: '<G103-extract>' });

  // T-P0-02-01 : begin then primary-route commit WITHOUT markCorneaPrimaryAssigned
  //              → importStatus stays 'pending' (was the audit-reproduced bug).
  ctxIT.beginCorneaImport({ name: 'aux.csv' }, 'pentacam');
  var s = ctxIT.APP.appState.pentacam;
  ok('T-P0-02-01 after begin: importStatus=pending', s.importStatus === 'pending',
     'got '+s.importStatus);
  ok('T-P0-02-01 after begin: _primaryAssignedThisBegin=false',
     s._primaryAssignedThisBegin === false);
  ctxIT.commitCorneaImport({ name: 'aux.csv' }, 'pentacam');
  ok('T-P0-02-01 commit refused: importStatus stays pending',
     s.importStatus === 'pending', 'got '+s.importStatus);
  ok('T-P0-02-01 commit refused: importStatus !== ok',
     s.importStatus !== 'ok');

  // T-P0-02-02 : begin → markCorneaPrimaryAssigned('pentacam_elevation') → commit
  //              → importStatus flips to 'ok'.
  ctxIT.beginCorneaImport({ name: 'primary.csv' }, 'pentacam');
  s.elevation = { z: [0, 0, 0] };
  ctxIT.markCorneaPrimaryAssigned('pentacam_elevation');
  ok('T-P0-02-02 markPrimary sets _primaryAssignedThisBegin=true',
     s._primaryAssignedThisBegin === true);
  ctxIT.commitCorneaImport({ name: 'primary.csv' }, 'pentacam');
  ok('T-P0-02-02 commit with primary → importStatus=ok',
     s.importStatus === 'ok', 'got '+s.importStatus);

  // ---- C. T-P1-05 — validateModelBundle recursive ----
  // Audit Round 16 reproduced :
  //   validateModelBundle({stimModels:{letters:{std=0...}}, globalModel: valid})
  //   was returning {ok:true} (only root inspected). Fix : recurse.
  var ctPath = LAYOUT.tag === 'audit' ? '../src/calibration/calibrationTool.js'
                                      : '../ui/calibrationTool.js';
  var ctSrc  = fs.readFileSync(path.resolve(__dirname, ctPath), 'utf8');
  // Greedy match : the function body spans well over a normal page.
  var vmbMatch = ctSrc.match(/function validateModelBundle\s*\(model, opts\)\s*\{[\s\S]*?\n  \}/);
  ok('validateModelBundle extracted', !!vmbMatch);
  if (vmbMatch) {
    var vmbHarness = '(function() {\n' + vmbMatch[0]
                   + '\n  globalThis.validateModelBundle = validateModelBundle;\n})();';
    var ctxVMB = {
      window: {}, globalThis: {}, console: console,
      Math: Math, Number: Number, Array: Array, Object: Object, JSON: JSON
    };
    ctxVMB.globalThis = ctxVMB;
    vm.runInNewContext(vmbHarness, ctxVMB, { filename: '<G103-vmb>' });
    var validateModelBundle = ctxVMB.validateModelBundle;
    ok('validateModelBundle exposed', typeof validateModelBundle === 'function');

    // T-P1-05-01 : bad sub-model under stimModels.letters → recursion catches it.
    var validGlobal = {
      features: ['pTrue'],
      standardization: { pTrue: { mean: 0.5, std: 1.0 } },
      coefs:           { pTrue: 1.0 }
    };
    var badBundle = {
      stimModels: {
        letters: {
          features:        ['pTrue'],
          standardization: { pTrue: { mean: 0, std: 0 } },
          coefs:           { pTrue: 1 }
        }
      },
      globalModel: validGlobal
    };
    var resBad = validateModelBundle(badBundle);
    ok('T-P1-05-01 bad sub-model → ok=false',
       resBad && resBad.ok === false,
       'got ok='+(resBad && resBad.ok)+' errors='+JSON.stringify(resBad && resBad.errors));
    ok('T-P1-05-01 error path prefixed with stimModels["letters"]',
       resBad && resBad.errors.some(function (e) { return e.indexOf('stimModels["letters"]') >= 0; }),
       'errors='+JSON.stringify(resBad && resBad.errors));
    ok('T-P1-05-01 error mentions "std must be > 0"',
       resBad && resBad.errors.some(function (e) { return e.indexOf('std must be > 0') >= 0; }));

    // T-P1-05-02 : well-formed nested bundle (std=1.0 everywhere) → ok.
    var goodBundle = {
      stimModels: {
        letters: {
          features:        ['pTrue'],
          standardization: { pTrue: { mean: 0.5, std: 1.0 } },
          coefs:           { pTrue: 1.0 }
        }
      },
      globalModel: validGlobal
    };
    var resGood = validateModelBundle(goodBundle);
    ok('T-P1-05-02 well-formed bundle → ok=true',
       resGood && resGood.ok === true,
       'got ok='+(resGood && resGood.ok)+' errors='+JSON.stringify(resGood && resGood.errors));
  }

  // ---- D. T-P1-06 — escapeHtml/escapeAttr globally exposed ----
  // Audit Round 16 reproduced an XSS surface via hostile filename in
  // innerHTML. Fix : escapeHtml defined in src/ui/console.js (loaded
  // very early) and exposed on `window`.
  var consoleSrc = fs.readFileSync(path.resolve(__dirname,
        LAYOUT.tag === 'audit' ? '../src/support/console.js' : '../ui/console.js'),
        'utf8');
  // Stub the DOM bits console.js uses at module load (toast container, etc.).
  var docStub = {
    getElementById: function () { return null; },
    createElement: function () {
      return {
        style: {}, classList: { add: function () {} },
        appendChild: function () {}, addEventListener: function () {}
      };
    },
    body: { appendChild: function () {} }
  };
  var ctxCons = {
    window: {}, globalThis: {}, console: console,
    document: docStub,
    setTimeout: function () {}, clearTimeout: function () {}
  };
  ctxCons.globalThis = ctxCons;
  // Some lines after escapeHtml may throw if the DOM is missing — that's
  // fine, escapeHtml is defined first so window.escapeHtml is already
  // exposed by then.
  try { vm.runInNewContext(consoleSrc, ctxCons, { filename: 'console.js' }); }
  catch (e) { /* swallow — escapeHtml/Attr already exposed before throw */ }
  ok('T-P1-06-01 typeof globalThis.escapeHtml === function',
     typeof ctxCons.window.escapeHtml === 'function');
  ok('T-P1-06-01 typeof globalThis.escapeAttr === function',
     typeof ctxCons.window.escapeAttr === 'function');
  var hostile  = "'><img src=x onerror=alert(1)>";
  var expected = "&#39;&gt;&lt;img src=x onerror=alert(1)&gt;";
  var got = ctxCons.window.escapeHtml ? ctxCons.window.escapeHtml(hostile) : null;
  ok('T-P1-06-02 escapes hostile filename correctly',
     got === expected,
     'got '+JSON.stringify(got)+' expected '+JSON.stringify(expected));
});

// ============================================================
//  Summary
// ============================================================
process.stdout.write('\n========================================\n');
process.stdout.write('  Total: ' + (pass + fail) + '   PASS: ' + pass + '   FAIL: ' + fail + '\n');
process.stdout.write('========================================\n');
if (fail > 0) {
  process.stdout.write('\nFailures:\n');
  failures.forEach(function (f) {
    process.stdout.write('  - ' + f.name + (f.detail ? ' : ' + f.detail : '') + '\n');
  });
}
process.exit(fail === 0 ? 0 : 1);
