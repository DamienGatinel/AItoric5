'use strict';

// R453 — fail closed if the operative toric selector drifts away from the
// clinical corneal-vector × Q contract. The IOL-plane bundle remains a
// forward transport/replay and cannot replace this cylinder/axis anchor.
const fs = require('fs');
const path = require('path');

const ROOT = process.argv[2] || path.resolve(__dirname, '..');
const ui = fs.readFileSync(path.join(ROOT, 'src/ui/toricOptimizerTab.js'), 'utf8');
const core = fs.readFileSync(path.join(ROOT, 'src/analysis/toricOptimizer.js'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

function assert(ok, message) {
  if (!ok) throw new Error('R450 contract failed: ' + message);
  console.log('PASS ' + message);
}

const mainStart = ui.indexOf('var optimizerOpts = {', ui.indexOf('function _kickoff'));
const mainEnd = ui.indexOf('sigmas:', mainStart);
assert(mainStart >= 0 && mainEnd > mainStart, 'main optimizer block found');
const main = ui.slice(mainStart, mainEnd);
assert(main.includes("searchStrategy: 'legacy_grid'"), 'operative selector uses exhaustive legacy_grid');
assert(main.includes('enableNominalFirstSearch: false'), 'operative selector disables nominal-first local search');
assert(main.includes('nFineSeeds: 3'), 'operative selector restores AItoric4 fine-seed count');

const replayStart = ui.indexOf('optimizerOpts: {', ui.indexOf('R453 safeguarded IOL-plane replay'));
const replayEnd = ui.indexOf('coarseGrid:', replayStart);
assert(replayStart >= 0 && replayEnd > replayStart, 'bundle replay optimizer block found');
const replay = ui.slice(replayStart, replayEnd);
assert(replay.includes("searchStrategy: 'legacy_grid'"), 'bundle anchor replay uses deterministic exhaustive contract');
assert(replay.includes('enableNominalFirstSearch: false'), 'bundle replay cannot revive local seeded selector');

assert(ui.includes('R453_bundle_transport_physical_clinical_Q_anchor_locked'), 'R453 runtime lock marker present');
assert(ui.includes("selectedBy: 'clinical_corneal_vector_times_Q'"), 'reported physical selector provenance is explicit');
assert(html.includes('src/ui/toricOptimizerTab.js?v=R455'), 'browser UI cache-buster points to R455');
assert(html.includes('src/analysis/toricOptimizer.js?v=R455'), 'browser numerical-core cache-buster points to R455');
assert(html.includes('src/analysis/toricEvaluatorFull.js?v=R455'), 'browser full-evaluator cache-buster points to R455');
assert(html.includes('src/app-monolith.js?v=R455'), 'browser app bootstrap cache-buster points to R455');
assert(html.includes('AIOLtoric5 · R455 · clinical vector × Q · bundle · Asphina replay'), 'visible R455 prescription/replay badge is present');
assert(ui.includes("operativeCylinderPolicy: 'clinical_corneal_vector_q_anchor'"), 'operative cylinder is explicitly anchored to clinical corneal vector × Q');
assert(core.includes("operativeCylinderPolicy !== 'clinical_corneal_vector_q_anchor'"), 'core implements the R453 base-IOL-independent anchor');

console.log('R453 physical selector contract: all checks passed.');
