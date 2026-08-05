#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const ui = fs.readFileSync(path.join(root, 'src/ui/toricOptimizerTab.js'), 'utf8');

let failures = 0;
function check(ok, label) {
  if (ok) console.log('PASS  ' + label);
  else {
    failures += 1;
    console.error('FAIL  ' + label);
  }
}

check((html.match(/id="toricPropagationMethod"/g) || []).length === 1,
  'the Toric Optimizer exposes one visible propagation selector');
check(html.includes('value="rayslope_full"') &&
      html.includes('value="dai"') &&
      html.includes('value="iol_plane_raybundle"'),
  'the selector exposes the three saved AItoric4 paths');
check((html.match(/value="iol_plane_raybundle" selected/g) || []).length === 2 &&
      !html.includes('value="rayslope_full" selected'),
  'IOL-plane ray bundle is the fresh-install default in both selectors');
check(!html.includes('value="iol_phase_reference"'),
  'the unvalidated R426 measured-OPD path is excluded');
check((html.match(/id="toricIOLPlaneComparison"/g) || []).length === 1,
  'the ray-bundle result has a dedicated comparison container');
check(html.includes('AIOLsci IOL-plane ray bundle — default transport'),
  'the visible path is explicitly labelled as the default transport');
check(html.includes("method ? method.value : 'iol_plane_raybundle'") &&
      html.includes('aitoric5PropDefaultRaybundleApplied'),
  'DOM-less UI fallback and one-time storage migration use ray-bundle');
check(!/\|\| '(?:dai|rayslope_full)'|method\s*=\s*'(?:dai|rayslope_full)'|method\.value : '(?:dai|rayslope_full)'/.test([
      fs.readFileSync(path.join(root, 'src/core/simulation.js'), 'utf8'),
      fs.readFileSync(path.join(root, 'src/analysis/hoaImpact.js'), 'utf8'),
      ui
    ].join('\n')),
  'simulation, HOA and toric missing-value fallbacks never select Dai/ray-slope');
check(ui.includes('primaryRecommendation: true') &&
      ui.includes('pureZ2Only: true') &&
      ui.includes('optimizeToricIOLPlanePureZ2Async') &&
      ui.includes('R458_Gatinel_ELP_true_ray_IOL_plane_pure_Z2'),
  'the default true-ray transport is the explicit audited prescription path');
check(ui.includes('function _clinicalWavefrontFromRaytraceOPL') &&
      ui.includes('Number.isFinite(opl[i]) ? -opl[i] : NaN'),
  'the saved raytrace OPL is converted once to the AIOLsci clinical W=-OPL convention');
check(ui.includes('requireTrueRayBundle: true') &&
      ui.includes('requireClinicalWConvention: true'),
  'the true-ray and wavefront-sign guards remain fail-closed');
check(ui.includes('_prepareIOLPlaneRayBundleOptics') &&
      ui.includes('requireTrueRayBundle: true') &&
      ui.includes('requireClinicalWConvention: true'),
  'the operative path uses the guarded true-ray transport entry');
check(ui.includes('delete optimizerOpts.iolBaseOPD') &&
      ui.includes('delete optimizerOpts.corneaAstig') &&
      ui.includes('window.toricEvaluatorFull.optimizeToricRealistic'),
  'the full PSF/MTF selector excludes base-IOL phase and clinical Q anchors');
check(ui.includes('prepropagatedRayBundle') &&
      ui.includes('boundOpts.disableIOLBeamScaling = true') &&
      ui.includes('boundOpts.ELP_mm = 0'),
  'axial uncertainty endpoints remain on the bundle path');
check(!ui.includes('autoBridgeOppositeConvention'),
  'no inferred or silent sign fallback was added');
check(ui.includes('settings.value = local.value') &&
      ui.includes("settings.dispatchEvent(new Event('change'"),
  'the visible selector delegates to the pre-existing Settings source');
check(!ui.includes('all_reference_finalists_failed') &&
      !ui.includes('reference-sphere ranking') &&
      !ui.includes('iol_phase_reference'),
  'no R426 ranking or fallback code was introduced');

if (failures) process.exit(1);
console.log('Default safeguarded IOL-plane ray-bundle contract OK');
