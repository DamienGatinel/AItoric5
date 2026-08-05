#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const optimizerPath = path.join(ROOT, 'src/analysis/toricOptimizer.js');
const uiPath = path.join(ROOT, 'src/ui/toricOptimizerTab.js');
const corePath = path.join(ROOT, 'src/analysis/customIOLCoreShared.js');
const evaluatorPath = path.join(ROOT, 'src/analysis/toricEvaluatorFull.js');
const indexPath = path.join(ROOT, 'index.html');
const optimizer = fs.readFileSync(optimizerPath, 'utf8');
const ui = fs.readFileSync(uiPath, 'utf8');
const core = fs.readFileSync(corePath, 'utf8');
const evaluator = fs.readFileSync(evaluatorPath, 'utf8');
const index = fs.readFileSync(indexPath, 'utf8');

let failed = 0;
function check(name, ok) {
  if (ok) console.log('  PASS  ' + name);
  else { console.error('  FAIL  ' + name); failed++; }
}

console.log('[R467] exhaustive AIOLcustom shared-core toric contract');
check('build identity is R479', /AIOLTORIC_BUILD\s*=\s*'R479'/.test(index));
check('shared core is loaded after the realistic evaluator',
  index.indexOf('toricEvaluatorFull.js?v=R467') < index.indexOf('customIOLCoreShared.js?v=R467'));
check('operative adapter calls the shared domain preparation',
  /core\.prepareDomain\('toric/.test(optimizer));
check('operative adapter evaluates every candidate with the shared full optical metric',
  /core\.scoreCandidate\(domains, c, dCfg, \[0\]\)/.test(optimizer));
check('operative basis has exactly the two primary astigmatism modes',
  /\{ n: 2, m: -2, key: '2:-2'/.test(optimizer)
    && /\{ n: 2, m:\s+2, key: '2:2'/.test(optimizer));
check('AItoric historical OPL convention is declared explicitly',
  /sourceCorneaConvention:\s*'raytrace_opl_um'/.test(optimizer));
check('shared core honours the caller-declared corneal convention',
  core.includes('dCfg.sourceCorneaConvention'));
check('clinical IOL mark axis conversion is explicit and unique',
  /positiveCylinderAxisDeg \+ 90/.test(optimizer));
check('preview composes the exact shared residual',
  /shared\.internals\.composeTotal\(shared\.domain, sharedCoeffs\)/.test(ui));
check('shared preview bypasses the independent toric synthesizer',
  /if \(!sharedResidual\) try \{\s*toricOPD = window\.toricSynthZernike/.test(ui));
check('simulation context retains the operative shared domain',
  /customCore:\s+\(res && res\.customCore\)/.test(ui));
check('legacy Q calibration is forbidden on the shared path',
  /forbidden_q_on_shared_core_path/.test(optimizer));
check('operative optical grid is retained at 128x128',
  /OPTIMIZER_GRID_CAP\s*=\s*128/.test(ui));
check('shared core declares its residual already focus-normalized',
  /inputAlreadyFocusNormalized:\s*true/.test(core));
check('realistic evaluator does not remove low orders twice',
  /cfg\.inputAlreadyFocusNormalized\s*\?\s*\{\s*residual:\s*totalOPD/.test(evaluator));

[optimizerPath, uiPath, corePath, evaluatorPath].forEach((file) => {
  const r = cp.spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  check('syntax ' + path.relative(ROOT, file), r.status === 0);
  if (r.status !== 0 && r.stderr) console.error(r.stderr.trim());
});

check('global cylinder-axis surface is retained for the polar map',
  /costSurfaceCandidates:\s*coarseResults/.test(optimizer));
check('fine metric refinement is distinct from the global cost surface',
  /fine_metric_refinement/.test(optimizer) && /global_surface/.test(optimizer));
if (failed) process.exit(1);
console.log('ALL R467 CONTRACT TESTS PASSED');
