#!/usr/bin/env node
'use strict';
// R265 — Public gatinelELP.predict() routing contract.
// Guards the K-less Pentacam tiers and the documented auto-selection ladder.

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..', '..');
global.window = global;
vm.runInThisContext(fs.readFileSync(path.join(root, 'src/core/gatinelELP.js'), 'utf8'), {
  filename: 'src/core/gatinelELP.js'
});

let nOK = 0, nFAIL = 0;
function check(cond, label, detail) {
  if (cond) { nOK++; console.log('OK   ' + label); }
  else { nFAIL++; console.error('FAIL ' + label + (detail ? ' — ' + detail : '')); }
}

check(typeof gatinelELP === 'object' && typeof gatinelELP.predict === 'function',
      'gatinelELP.predict is exported');

const p0 = gatinelELP.predict({ ACD_mm: 3.20 }, { model: 'pentacam' });
check(p0 && /^gatinel_pentacam_/.test(p0.model_id),
      'explicit Pentacam model reaches K-less tier without K_mean_D',
      p0 && JSON.stringify(p0));
check(p0 && p0.K_used === false,
      'explicit Pentacam K-less tier reports K_used=false',
      p0 && JSON.stringify(p0));

const p1 = gatinelELP.predict({ ACD_mm: 3.20 }, { model: 'auto' });
check(p1 && /^gatinel_pentacam_/.test(p1.model_id),
      'auto with ACD but no AL routes to Pentacam tier',
      p1 && JSON.stringify(p1));

const p2 = gatinelELP.predict({ AL_mm: 23.5, K_mean_D: 43.0, A_const: 118.7 }, {});
check(p2 && p2.model_id === 'gatinel_basic_a_agnostic',
      'auto with AL+K and no ACD/P selects Basic, not Simple',
      p2 && JSON.stringify(p2));

const p3 = gatinelELP.predict({ AL_mm: 23.5, K_mean_D: 43.0, A_const: 118.7, P_iol_D: 20.0 }, {});
check(p3 && p3.model_id === 'gatinel_aware_A_const',
      'auto with AL+K+A_const+P and no ACD selects Aware',
      p3 && JSON.stringify(p3));

const p4 = gatinelELP.predict({ AL_mm: 23.5, K_mean_D: 43.0, A_const: 118.7, ACD_mm: 3.20 }, {});
check(p4 && p4.model_id === 'gatinel_neural_v4',
      'auto with AL+K+ACD selects Neural',
      p4 && JSON.stringify(p4));

console.log('OK   : ' + nOK);
console.log('FAIL : ' + nFAIL);
if (nFAIL) process.exit(1);
console.log('R265 gatinel predict routing contract OK');
