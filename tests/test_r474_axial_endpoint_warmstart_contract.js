'use strict';

const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const optimizer = fs.readFileSync(path.join(root, 'src/analysis/toricOptimizer.js'), 'utf8');
const axial = fs.readFileSync(path.join(root, 'src/analysis/axialELPUncertainty.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

function assert(ok, message) {
  if (!ok) throw new Error('R474 axial endpoint contract: ' + message);
}

assert(html.includes("window.AIOLTORIC_BUILD = 'R479'"), 'UI build identity is not R479');
assert(html.includes('toricOptimizer.js?v=R474'), 'physical optimizer is not cache-busted');
assert(html.includes('axialELPUncertainty.js?v=R474'), 'axial planner is not cache-busted');
assert(optimizer.includes('var endpointWarmStart = opts.axialELPBoundRun === true'),
  'physical engine does not recognise fixed-ELP endpoint runs');
assert(optimizer.includes('global_rectangular_plus_halton_multibasin_ultrafine_full_PSF_MTF'),
  'central full-global strategy was removed');
assert(optimizer.includes('endpointCentralCandidate'), 'central optimum is not a warm-start control');
assert(optimizer.includes("wholeDomainGuard: endpointWarmStart ? 'deterministic_Halton'"),
  'endpoint whole-domain safety guard is missing');
assert(optimizer.includes("'global_halton_challenge'"),
  'guard does not use the physical metric evaluator');
assert(optimizer.includes('endpointWarmStart ? 192 : 1024'),
  'endpoint and central discovery budgets are not separated');
assert(optimizer.includes('endpointWarmStart ? 2 : 3'),
  'endpoint ultra-fine basin budget is not separated');
assert(axial.includes('pureZ2QuasiMonteCarloSamples: 192'),
  'axial runner does not request the guarded endpoint budget');
assert(axial.includes('pureZ2FineBasins: 3') && axial.includes('pureZ2UltraBasins: 2'),
  'axial runner does not request multi-basin local refinement');
assert(axial.includes("recommendationMode: 'nominal'"), 'endpoint metric is not nominal');
assert(axial.includes('mcPerturbations: [zeroPerturbation()]'),
  'endpoint calculation is not deterministic');

console.log('PASS R474 axial endpoint dual-warm-start + global-guard contract');
