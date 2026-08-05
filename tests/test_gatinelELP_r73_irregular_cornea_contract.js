// tests/test_gatinelELP_r73_irregular_cornea_contract.js
//
// R73 — contract test for the corneal regularity assessment and the
// automatic routing to K-less Pentacam tiers when the cornea is
// irregular (keratoconus, post-laser, asymmetric topography).
//
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');

function loadModule() {
  const win = {}, glb = {};
  const code = fs.readFileSync(path.join(root, 'src/core/gatinelELP.js'), 'utf8');
  const fn = new Function('window','global', code +
    '\nreturn (typeof gatinelELP !== "undefined") ? gatinelELP : (window.gatinelELP || global.gatinelELP);');
  return fn(win, glb);
}
function assert(c, m) { if (!c) throw new Error(m); }

const g = loadModule();
assert(typeof g.assessCornealRegularity === 'function',
  'R73 : assessCornealRegularity must be exposed');
assert(g.constants && g.constants.GP_P3K0, 'R73 : GP_P3K0 (K-less tier) must be exposed');
assert(/irregularity/.test(g._version || ''), 'R73 : _version must mention irregularity routing');

// ── 1. Normal cornea — K is trusted, regular tiers used ─────────────────
var normal = { K_mean_D: 43.5, K1_D: 43.2, K2_D: 43.8, ACD_mm: 2.6, LT_mm: 4.5, WTW_mm: 12.0, CCT_um: 548 };
var rNorm = g.assessCornealRegularity(normal);
assert(rNorm.regularity === 'normal', 'normal cornea must be classified normal, got ' + rNorm.regularity);
assert(rNorm.K_trustworthy === true, 'K must be trustworthy on normal cornea');
var pNorm = g.predictPentacam(normal);
assert(pNorm.tier === 'P3', 'normal cornea → P3 (K-trusted), got ' + pNorm.tier);
assert(pNorm.K_used === true, 'K_used must be true on normal cornea');
assert(!pNorm.warning, 'no warning on normal cornea, got: ' + pNorm.warning);

// ── 2. Keratoconus — steep K + high asymmetry ─────────────────────────
var KC = { K_mean_D: 49.5, K1_D: 47.0, K2_D: 52.0, Kmax_D: 55.0,
           ACD_mm: 3.2, LT_mm: 4.2, WTW_mm: 11.8, CCT_um: 480, Q_anterior: -0.85 };
var rKC = g.assessCornealRegularity(KC);
assert(rKC.regularity === 'severe', 'KC must be severe, got ' + rKC.regularity);
assert(rKC.K_trustworthy === false, 'KC must distrust K');
assert(rKC.reasons.length >= 2, 'KC must have multiple reasons');
var pKC = g.predictPentacam(KC);
assert(/K0$/.test(pKC.tier), 'KC must route to K-less tier (got ' + pKC.tier + ')');
assert(pKC.K_used === false, 'K_used must be false on KC');
assert(!!pKC.warning, 'KC must emit a warning');
assert(/Irregular cornea/.test(pKC.warning), 'KC warning must mention irregular cornea');

// ── 3. Post-LASIK — flat K, oblate Q ─────────────────────────────────
var postLasik = { K_mean_D: 37.5, K1_D: 37.0, K2_D: 38.0, ACD_mm: 3.5,
                  LT_mm: 4.3, WTW_mm: 12.0, CCT_um: 480, Q_anterior: 0.35 };
var rPL = g.assessCornealRegularity(postLasik);
assert(rPL.K_trustworthy === false, 'post-LASIK must distrust K');
var pPL = g.predictPentacam(postLasik);
assert(/K0$/.test(pPL.tier), 'post-LASIK must route K-less, got ' + pPL.tier);

// ── 4. Declared LVC flag forces K-less regardless of K values ─────────
var declared = { K_mean_D: 43.5, K1_D: 43.5, K2_D: 43.5, ACD_mm: 3.0,
                 LT_mm: 4.5, WTW_mm: 12.0, CCT_um: 548, LVC: 1 };
var rD = g.assessCornealRegularity(declared);
assert(rD.K_trustworthy === false, 'declared LVC must force K distrust');
assert(rD.reasons.some(function(s){ return /surgery/i.test(s); }),
  'declared LVC must surface in reasons');

// ── 5. K_mean missing → K-less branch even on normal-looking cornea ─
var noK = { ACD_mm: 2.6, LT_mm: 4.5, WTW_mm: 12.0, CCT_um: 548 };
var pNoK = g.predictPentacam(noK);
assert(/K0$/.test(pNoK.tier), 'no K → K-less, got ' + pNoK.tier);
assert(pNoK.K_used === false, 'K_used false when K not provided');
assert(/Keratometry not provided/.test(pNoK.warning), 'must explain K is missing');

// ── 6. K-less ladder picks the right tier by features ─────────────────
var L0  = g.predictPentacam({ ACD_mm: 2.6, K_mean_D: 50, K1_D: 50, K2_D: 50 });
assert(L0.tier === 'P0K0', 'P0K0 expected, got ' + L0.tier);
var L1  = g.predictPentacam({ ACD_mm: 2.6, K_mean_D: 50, K1_D: 50, K2_D: 50, LT_mm: 4.5 });
assert(L1.tier === 'P1K0', 'P1K0 expected, got ' + L1.tier);
var L2  = g.predictPentacam({ ACD_mm: 2.6, K_mean_D: 50, K1_D: 50, K2_D: 50, LT_mm: 4.5, WTW_mm: 12 });
assert(L2.tier === 'P2K0', 'P2K0 expected, got ' + L2.tier);
var L3  = g.predictPentacam({ ACD_mm: 2.6, K_mean_D: 50, K1_D: 50, K2_D: 50, LT_mm: 4.5, WTW_mm: 12, CCT_um: 548 });
assert(L3.tier === 'P3K0', 'P3K0 expected, got ' + L3.tier);

// ── 7. ELP values are clamped & plausible ─────────────────────────────
for (var key of ['P0','P1','P2','P3','P0K0','P1K0','P2K0','P3K0']) {
  var c = g.constants['GP_' + key];
  assert(c, 'constants.GP_' + key + ' missing');
}
assert(pNorm.E_mm >= 2 && pNorm.E_mm <= 8, 'pNorm ELP clamped');
assert(pKC.E_mm >= 2 && pKC.E_mm <= 8, 'pKC ELP clamped');

// ── 8. Auto-router (predict) honours regularity assessment when no AL ─
var rAuto = g.predict(KC);
assert(rAuto.source === 'gatinel_pentacam', 'auto-router → Pentacam tier when no AL');
assert(rAuto.cornealRegularity === 'severe', 'auto-router must propagate regularity flag');

console.log('test_gatinelELP_r73_irregular_cornea_contract OK');
console.log('  Normal K=43.5 ACD=2.6      → tier ' + pNorm.tier + '  ELP=' + pNorm.E_mm.toFixed(2) + ' mm (K used)');
console.log('  KC     K=49.5 Kmax=55      → tier ' + pKC.tier   + '  ELP=' + pKC.E_mm.toFixed(2)   + ' mm (K dropped — ' + pKC.cornealRegularity + ')');
console.log('  postLA K=37.5 Q=+0.35      → tier ' + pPL.tier   + '  ELP=' + pPL.E_mm.toFixed(2)   + ' mm (K dropped)');
