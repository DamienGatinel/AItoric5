'use strict';

// Static non-regression contract for the R470 application build. The physical
// optimizer remains R469; R470 changes only the clinical hemi-disc viewport.
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..', '..');
const optimizer = fs.readFileSync(path.join(root, 'src', 'analysis', 'toricOptimizer.js'), 'utf8');
const ui = fs.readFileSync(path.join(root, 'src', 'ui', 'toricOptimizerTab.js'), 'utf8');
const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

function assert(ok, message) {
  if (!ok) throw new Error('R470 global-search contract: ' + message);
}

assert(index.includes("window.AIOLTORIC_BUILD = 'R479'"), 'build identity is not R479');
assert(index.includes('src/ui/toricOptimizerTab.js?v=R470'), 'R470 UI is not cache-busted');
assert(index.includes('src/io/parserUtils.js?v=R469'), 'validated R469 posterior parser was displaced');
assert(ui.includes('pureZ2MaxCylinder_D: 20'), '0–20 D operative magnitude domain is missing');
assert(ui.includes('pureZ2CoarseAxisStep_deg: 2'), '2-degree global axis mesh is missing');
assert(ui.includes('pureZ2QuasiMonteCarloSamples: 1024'), 'Halton challenge is missing');
assert(ui.includes('pureZ2FineBasins: 6'), 'six-basin refinement is missing');
assert(ui.includes('pureZ2UltraCylStep_D: 0.01'), '0.01-D convergence audit is missing');
assert(ui.includes('pureZ2UltraAxisStep_deg: 0.25'), '0.25-degree convergence audit is missing');
assert(optimizer.includes("'global_halton_challenge'"), 'low-discrepancy full-domain evaluator is missing');
assert(optimizer.includes("'ultra_metric_refinement'"), 'ultra-fine basin evaluator is missing');
assert(optimizer.includes("'global_surface_boundary_extension'"), 'automatic boundary expansion is missing');
assert(optimizer.includes('second_distinct_basin'), 'competing-basin audit is missing');
assert(optimizer.includes("searchStrategy: 'global_rectangular_plus_halton_multibasin_ultrafine_full_PSF_MTF'"),
  'operative result does not identify the R469 strategy');
assert(!/Math\.random\s*\(/.test(optimizer.slice(optimizer.indexOf('async function optimizeToricIOLPlanePureZ2Async'),
  optimizer.indexOf('// ── R458 — deprecated standalone implementation'))),
  'operative R469 search must remain exactly reproducible');

console.log('PASS R470 app / R469 global cylinder×axis search contract');
