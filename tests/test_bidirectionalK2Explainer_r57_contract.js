#!/usr/bin/env node
'use strict';

const astig = require('../src/analysis/astigmatismExplain.js');
globalThis.astigmatismExplain = astig;
const bidi = require('../src/analysis/bidirectionalK2Explainer.js');

const t = bidi.selfTest();
if (!t.ok) {
  console.error('[R57] bidirectionalK2Explainer selfTest FAILED');
  console.error(JSON.stringify(t, null, 2));
  process.exit(1);
}

// Contract checks for clinician-facing semantics: discordant and concordant SimK/K2 axes must
// be flagged even when the optical optimum remains locked to Z2/vergence.
const good = t.good;
if (!good.alignment.optimum_follows_regular_component || !good.reliability.K2_is_reliable_as_toric_axis || !good.comparison || !good.comparison.k2ConcordantWithRegular) {
  console.error('[R57] expected concordant K1/K2 to remain a valid clinical surrogate');
  process.exit(1);
}
if (!/concordant|agree|consistent/i.test(good.clinicalConclusion)) {
  console.error('[R57] concordant clinical conclusion should explicitly state agreement');
  process.exit(1);
}
const bad = t.bad;
if (!bad.alignment.optimum_follows_regular_component) {
  console.error('[R57] expected optimum_follows_regular_component');
  process.exit(1);
}
if (!bad.alignment.simK_discordant_from_regular || !bad.alignment.simK_not_reproduced_in_optical_pupil) {
  console.error('[R57] expected SimK/K2 discordance flags');
  process.exit(1);
}
if (bad.reliability.K2_is_reliable_as_toric_axis) {
  console.error('[R57] discordant K2 should not be labelled reliable as toric axis');
  process.exit(1);
}
if (!/regular|Z₂|intra-pupillary|pupil/i.test(bad.clinicalConclusion)) {
  console.error('[R57] clinical conclusion should explicitly mention regular/pupil-weighted component');
  process.exit(1);
}
console.log('[R57] bidirectionalK2Explainer selfTest OK');
