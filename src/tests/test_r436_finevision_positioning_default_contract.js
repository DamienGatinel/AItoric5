#!/usr/bin/env node
'use strict';

// AIOLtoric may use FineVision as a positioning reference only when neither
// implant identity nor A-constant is supplied. Real caller data must win.

const fs = require('fs');
const path = require('path');

function assert(ok, message) {
  if (!ok) throw new Error(message);
}

function loadGatinel(defaultConfig) {
  const win = { AIOL_IOL_POSITIONING_DEFAULT: defaultConfig };
  const glb = {};
  const code = fs.readFileSync(path.join(__dirname, '../core/gatinelELP.js'), 'utf8');
  const fn = new Function('window', 'global',
    code + '\nreturn window.gatinelELP || global.gatinelELP;');
  return fn(win, glb);
}

const cfg = {
  iol_id: 'physiol_finevision_pod_f',
  label: 'FineVision POD F positioning reference',
  reason: 'Wavefront-only application; manufacturer geometry unavailable.'
};
const g = loadGatinel(cfg);
const bio = {
  AL_mm: 23.5, K_mean_D: 43.0, ACD_mm: 3.2, LT_mm: 4.5,
  WTW_mm: 12.0, CCT_um: 540
};
const assumed = g.predict(bio, { model: 'auto', silent: true });
const explicit = g.predict(bio, {
  model: 'auto', silent: true, iol_id: 'physiol_finevision_pod_f'
});
assert(Math.abs(assumed.E_mm - explicit.E_mm) < 1e-12,
  'configured default does not reproduce explicit FineVision ELP');
assert(assumed.iol_positioning_default && assumed.iol_positioning_default.applied,
  'configured positioning assumption is not disclosed');
assert(assumed.iol_resolved && assumed.iol_resolved.catalog_id === 'physiol_finevision_pod_f',
  'FineVision catalog A-constant was not resolved');
assert(assumed.anatomic_iol && assumed.anatomic_iol.iol_family_prior_id === 'finevision',
  'FineVision anatomical bridge was not selected');

const callerOwned = g.predict(Object.assign({}, bio, { A_const: 118.4 }), {
  model: 'auto', silent: true
});
assert(!callerOwned.iol_positioning_default,
  'host default overrode a caller-supplied A-constant');
assert(callerOwned.iol_resolved && callerOwned.iol_resolved.source === 'bio.A_const',
  'caller A-constant provenance was lost');

const cornea = fs.readFileSync(path.join(__dirname, '../render/corneaVisualization.js'), 'utf8');
const triptych = fs.readFileSync(path.join(__dirname, '../render/anteriorSegmentTriptych.js'), 'utf8');
assert(/Display default:/.test(cornea)
  && /FineVision default/.test(cornea)
  && /not identified as FineVision/.test(cornea),
  'FineVision display assumption is not clearly delimited');
assert(/data-anatomic-iol-disclosure/.test(cornea)
  && /data-anatomic-iol-disclosure/.test(triptych),
  'compact disclosure is not collapsible');
assert(/_cvPurgePlotlyDescendants/.test(cornea)
  && /\.js-plotly-plot/.test(triptych),
  'Plotly WebGL lifecycle purge is missing');

console.log('R436 FineVision positioning-default contract OK');
