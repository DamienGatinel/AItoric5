#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const axial = require('../analysis/axialELPUncertainty.js');

function assert(ok, message) { if (!ok) throw new Error(message); }
function close(actual, expected, tolerance, message) {
  assert(Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance,
    message + ': expected ' + expected + ', got ' + actual);
}

const plan = axial.buildPlan({ E_mm: 4.7, sigma_E_mm: 0.25, source: 'GRACE' });
assert(plan.ok, 'valid ELP plan rejected');
close(plan.lower_ELP_mm, 4.7 - axial.Z95 * 0.25, 1e-12, 'lower ELP bound wrong');
close(plan.upper_ELP_mm, 4.7 + axial.Z95 * 0.25, 1e-12, 'upper ELP bound wrong');
assert(plan.interval_kind === 'individual_prediction_interval', 'interval mislabeled');
assert(plan.uses_anatomic_bridge_sigma === false, 'anatomical bridge sigma must not be folded into optical ELP sigma');

const prepared = { corneaOPD: new Float64Array([0, 0]), optimizerInternalELP_mm: 0,
  prepropagated: true, propagationInfo: { method: 'dai_axial_bound' } };
const boundOpts = axial.buildBoundOptions({ biometry: { K_flat_D: 42, K_steep_D: 44 } },
  plan.lower_ELP_mm, { cyl_D: 2.3, axis_deg: 1 }, prepared);
close(boundOpts.physicalELP_mm, plan.lower_ELP_mm, 1e-12, 'physical bound ELP lost');
close(boundOpts.beamScalingELP_mm, plan.lower_ELP_mm, 1e-12, 'beam-scaling bound ELP lost');
close(boundOpts.ELP_mm, 0, 1e-12, 'pre-propagated bound must retain internal zero');
assert(boundOpts.mcSamples === 1 && boundOpts.sigmas.ELP_mm === 0,
  'bound rerun is not deterministic');
assert(boundOpts.seedCyl_D === 2.3 && boundOpts.seedAxis_deg === 1,
  'central optimum was not used as local-search seed');

const central = { ok: true, best: { cyl_D: 2.30, axis_deg: 1 } };
const lower = { ok: true, best: { cyl_D: 2.20, axis_deg: 179 }, n_evaluations: 100 };
const upper = { ok: true, best: { cyl_D: 2.45, axis_deg: 3 }, n_evaluations: 100 };
const summary = axial.summarize(plan, central, lower, upper);
assert(summary.ok, 'valid axial reruns were not summarized');
close(summary.cylinder.min_D, 2.20, 1e-12, 'cylinder minimum wrong');
close(summary.cylinder.max_D, 2.45, 1e-12, 'cylinder maximum wrong');
close(summary.axis.lower_delta_deg, -2, 1e-12, 'wrapped lower-axis delta wrong');
close(summary.axis.upper_delta_deg, 2, 1e-12, 'upper-axis delta wrong');
assert(summary.central_recommendation_unchanged === true,
  'axial analysis must not replace central recommendation');

const tabSource = fs.readFileSync(path.join(__dirname, '../ui/toricOptimizerTab.js'), 'utf8');
assert(/_runAxialELPReoptimizations/.test(tabSource), 'UI does not launch axial bound reruns');
assert(/two fixed-ELP optical reoptimizations/.test(tabSource), 'clinical explanation missing');
assert(/individual prediction interval/i.test(tabSource), 'prediction-interval terminology missing');
assert(!/sigma_TILP_mm[^\n]*sigmas\.ELP_mm/.test(tabSource),
  'anatomical and optical uncertainty appear to be conflated');

console.log('AIOLtoric axial ELP prediction-interval contract OK');
