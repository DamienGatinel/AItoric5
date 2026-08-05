#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '../..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
let failures = 0;
function check(ok, label) {
  if (ok) console.log('PASS  ' + label);
  else { failures += 1; console.error('FAIL  ' + label); }
}

const html = read('index.html');
check(html.includes('value="iol_plane_raybundle" selected') &&
      !html.includes('value="rayslope_full" selected'),
  'fresh UI sessions select IOL-plane ray-bundle');
check(html.includes("method ? method.value : 'iol_plane_raybundle'") &&
      html.includes('aitoric5PropDefaultRaybundleApplied'),
  'DOM-less UI fallback and one-time storage migration use ray-bundle');

const sources = [
  'src/core/simulation.js',
  'src/ui/configBridge.js',
  'src/analysis/hoaImpact.js',
  'src/core/bench.js',
  'src/ui/toricOptimizerTab.js'
].filter(rel => fs.existsSync(path.join(root, rel))).map(read).join('\n');
check(!/\|\| '(?:dai|rayslope_full)'|method\s*=\s*'(?:dai|rayslope_full)'|method\.value : '(?:dai|rayslope_full)'|getSelectVal\('cfgPropagationMethod', '(?:dai|rayslope_full)'\)/.test(sources),
  'simulation, bench, HOA and toric missing-value fallbacks never select Dai/ray-slope');
check((sources.match(/iol_plane_raybundle/g) || []).length > 8,
  'ray-bundle remains wired through all runtime contexts');
const toricUi = read('src/ui/toricOptimizerTab.js');
const appMonolith = read('src/app-monolith.js');
check(appMonolith.includes("var defaultId = 'zeiss_asphina_409m_20d_b_first_best_quality_some_asymmetry'") &&
      appMonolith.includes('ids = [defaultId].concat(ids.filter') &&
      appMonolith.includes('if (si === 0) opt.selected = true'),
  'expanded implant library deterministically selects the neutral Asphina base, never repository index order');
check(toricUi.includes('primaryRecommendation: true') &&
      toricUi.includes('pureZ2Only: true') &&
      toricUi.includes('optimizeToricIOLPlanePureZ2Async') &&
      toricUi.includes('R458_Gatinel_ELP_true_ray_IOL_plane_pure_Z2'),
  'the default transport uses the dedicated audited operative toric engine');
check(toricUi.includes('function _optimizerOPDFromClinicalWavefront') &&
      toricUi.includes('var optimizerOPD = _optimizerOPDFromClinicalWavefront(field.opd)') &&
      toricUi.includes('corneaOPD: optimizerOPD'),
  'transport W=-OPL is explicitly adapted back to the toric optimiser OPD convention');
check(toricUi.includes('delete optimizerOpts.iolBaseOPD') &&
      toricUi.includes('delete optimizerOpts.corneaAstig') &&
      toricUi.includes('optimizerOpts.disableIOLBeamScaling = true') &&
      toricUi.includes('optimizerOpts.enableKPlaneConversionCalibration = false'),
  'Q, clinical anchors and measured base-IOL maps cannot select the toric prescription');
check(!toricUi.includes("operativeCylinderPolicy: 'clinical_corneal_vector_q_anchor'"),
  'the removed Q-anchor policy is not passed by the production UI');
check(toricUi.includes('prepropagatedRayBundle') &&
      toricUi.includes('true-ray bundle recomputed at fixed axial prediction bound'),
  'axial ELP endpoint reruns use the same ray-bundle transport as the centre');

if (failures) process.exit(1);
console.log('AIOLtoric5 ray-bundle default contract OK');
