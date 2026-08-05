#!/usr/bin/env node
'use strict';

const exp = require('../src/analysis/astigmatismExplain.js');

const t = exp.selfTest();
if (!t.ok) {
  console.error('[R50] astigmatismExplain selfTest FAILED');
  console.error(JSON.stringify(t, null, 2));
  process.exit(1);
}
console.log('[R50] astigmatismExplain selfTest OK');
