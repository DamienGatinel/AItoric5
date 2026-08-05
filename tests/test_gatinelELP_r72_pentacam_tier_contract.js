// tests/test_gatinelELP_r72_pentacam_tier_contract.js
//
// R72 — contract test for the Gatinel PENTACAM no-AL tier added to
// src/core/gatinelELP.js. Loads the module in a stub-window, calls
// predictPentacam() at several feature levels (P0..P3) and verifies :
//   1. The function exists, exposes the right shape
//   2. ELP is in [2, 8] mm
//   3. The auto router (predict(bio) without AL) falls through to Pentacam
//   4. Each tier uses the right features and the std-output is plausible
//
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');

function loadModule() {
  // Minimal browser-like sandbox to evaluate the IIFE module
  const win = {};
  const glb = {};
  const code = fs.readFileSync(path.join(root, 'src/core/gatinelELP.js'), 'utf8');
  const fn = new Function('window', 'global', code + '\nreturn (typeof gatinelELP !== "undefined") ? gatinelELP : (window.gatinelELP || global.gatinelELP);');
  return fn(win, glb);
}

function assert(cond, msg) { if (!cond) throw new Error(msg); }
function closeTo(a, b, tol, msg) { if (Math.abs(a - b) > tol) throw new Error(msg + ` (|${a}-${b}|=${Math.abs(a-b)} > ${tol})`); }

const g = loadModule();
assert(g, 'gatinelELP must load');
assert(typeof g.predictPentacam === 'function', 'R72 : predictPentacam must be exposed');
assert(g.constants && g.constants.GP_P0, 'R72 : constants.GP_P0 must be exposed');
assert(g.constants.GP_P3.feat.length === 5, 'R72 : P3 must have 5 features');

// ── 1. P0 — K + ACD_int only ────────────────────────────────────────────
var r0 = g.predictPentacam({ K_mean_D: 43.5, ACD_mm: 2.6 });
assert(r0.E_mm >= 2 && r0.E_mm <= 8, 'P0 ELP must be clamped to [2,8] mm, got ' + r0.E_mm);
assert(r0.tier === 'P0',         'Expected tier P0 with only K+ACD, got ' + r0.tier);
assert(r0.model_id === 'gatinel_pentacam_P0', 'P0 model_id wrong : ' + r0.model_id);
assert(r0.sigma_E_mm > 0.3 && r0.sigma_E_mm < 0.5, 'P0 sigma must be ~0.41');
closeTo(r0.E_mm, 4.69, 0.30, 'P0 ELP at typical K+ACD must be near 4.69 mm');

// ── 2. P1 — adds LT ──────────────────────────────────────────────────────
var r1 = g.predictPentacam({ K_mean_D: 43.5, ACD_mm: 2.6, LT_mm: 4.5 });
assert(r1.tier === 'P1', 'Expected tier P1, got ' + r1.tier);
assert(r1.sigma_E_mm < r0.sigma_E_mm + 1e-6, 'P1 σ must be ≤ P0 σ');

// ── 3. P2 — adds WTW ─────────────────────────────────────────────────────
var r2 = g.predictPentacam({ K_mean_D: 43.5, ACD_mm: 2.6, LT_mm: 4.5, WTW_mm: 12.0 });
assert(r2.tier === 'P2', 'Expected tier P2, got ' + r2.tier);

// ── 4. P3 — adds CCT_um ─────────────────────────────────────────────────
var r3 = g.predictPentacam({ K_mean_D: 43.5, ACD_mm: 2.6, LT_mm: 4.5, WTW_mm: 12.0, CCT_um: 548 });
assert(r3.tier === 'P3', 'Expected tier P3, got ' + r3.tier);
assert(r3.E_mm >= 2 && r3.E_mm <= 8, 'P3 ELP clamped');

// ── 5. Auto router : no AL but ACD present → Pentacam tier ───────────────
var rAuto = g.predict({ K_mean_D: 43.5, ACD_mm: 2.6 });
assert(rAuto.source === 'gatinel_pentacam',
  'predict() with no AL but with ACD must route to Pentacam tier (got source=' + rAuto.source + ')');
assert(rAuto.tier === 'P0', 'Auto-routed call with K+ACD only must land on P0');

// ── 6. Auto router : K alone (no AL, no ACD) → explicit error ────────────
var rErr = g.predict({ K_mean_D: 43.5 });
assert(rErr.source === 'gatinel_error', 'predict() with only K (no AL, no ACD) must error');
assert(/AL_mm/.test(rErr.error || ''), 'predict() error must mention AL_mm');

// ── 7. Explicit opts.model='pentacam' is honoured even when AL is present ─
var rForced = g.predict({ AL_mm: 23.5, K_mean_D: 43.5, ACD_mm: 2.6 }, { model: 'pentacam' });
assert(rForced.source === 'gatinel_pentacam',
  'opts.model="pentacam" must force the Pentacam tier even with AL present');

// ── 8. Missing K → R73 routes to K-less tier (no longer an error) ────────
var rNoK = g.predictPentacam({ ACD_mm: 2.6 });
assert(Number.isFinite(rNoK.E_mm),  'R73 : predictPentacam without K should now succeed via K-less tier');
assert(/K0$/.test(rNoK.tier),       'R73 : tier must be K-less when K is missing, got ' + rNoK.tier);
assert(rNoK.K_used === false,       'R73 : K_used must be false when K not provided');

// ── 9. Sanity : ELP is monotonic in ACD_int ─────────────────────────────
var rLowACD = g.predictPentacam({ K_mean_D: 43.5, ACD_mm: 2.0 });
var rHighACD = g.predictPentacam({ K_mean_D: 43.5, ACD_mm: 3.4 });
assert(rHighACD.E_mm > rLowACD.E_mm,
  'Deeper anterior chamber → deeper IOL position : ELP must increase with ACD');

// ── 10. Version bump exposed ─────────────────────────────────────────────
assert(/pentacam/.test(g._version || ''), 'R72 : _version string must mention pentacam');

console.log('test_gatinelELP_r72_pentacam_tier_contract OK');
console.log('  P0 ELP @ K=43.5, ACD=2.6                   = ' + r0.E_mm.toFixed(3) + ' mm (σ=' + r0.sigma_E_mm.toFixed(3) + ')');
console.log('  P1 ELP @ K=43.5, ACD=2.6, LT=4.5           = ' + r1.E_mm.toFixed(3) + ' mm (σ=' + r1.sigma_E_mm.toFixed(3) + ')');
console.log('  P3 ELP @ full Pentacam HR (K+ACD+LT+WTW+CCT)= ' + r3.E_mm.toFixed(3) + ' mm (σ=' + r3.sigma_E_mm.toFixed(3) + ')');
