#!/usr/bin/env node
'use strict';

const assert = require('assert');
global.window = global;
window.toricSynthZernike = require('../src/core/toricSynthZernike.js');
const toric = require('../src/analysis/toricOptimizer.js');

const SQRT6 = Math.sqrt(6);

function axisDistance(a, b) {
  let d = Math.abs((((a % 180) + 180) % 180) - (((b % 180) + 180) % 180));
  return d > 90 ? 180 - d : d;
}

function makeGrid(n, radiusMm) {
  const X = new Float64Array(n * n);
  const Y = new Float64Array(n * n);
  const mask = new Uint8Array(n * n);
  const step = 2 * radiusMm / (n - 1);
  for (let iy = 0; iy < n; iy++) for (let ix = 0; ix < n; ix++) {
    const i = iy * n + ix;
    X[i] = -radiusMm + ix * step;
    Y[i] = -radiusMm + iy * step;
    mask[i] = X[i] * X[i] + Y[i] * Y[i] <= radiusMm * radiusMm ? 1 : 0;
  }
  return { X, Y, mask, gridN: n, N: n, R_mm: radiusMm };
}

function makeCornea(grid, cylD, axisDeg) {
  const out = new Float64Array(grid.X.length);
  const a = axisDeg * Math.PI / 180;
  const c = cylD * grid.R_mm * grid.R_mm / (4 * SQRT6);
  const c3 = -c * Math.sin(2 * a);
  const c5 = -c * Math.cos(2 * a);
  for (let i = 0; i < out.length; i++) {
    if (!grid.mask[i]) { out[i] = NaN; continue; }
    const x = grid.X[i] / grid.R_mm;
    const y = grid.Y[i] / grid.R_mm;
    const r2 = x * x + y * y;
    const r = Math.sqrt(r2);
    const t = Math.atan2(y, x);
    out[i] = c3 * SQRT6 * r2 * Math.sin(2 * t)
           + c5 * SQRT6 * r2 * Math.cos(2 * t)
           + 0.13 * Math.sqrt(8) * (3 * r2 - 2) * r * Math.cos(t - 0.6)
           + 0.09 * Math.sqrt(8) * r * r2 * Math.cos(3 * t + 0.4)
           + 0.11 * Math.sqrt(5) * (6 * r2 * r2 - 6 * r2 + 1);
  }
  return out;
}

function makeEvaluator(counter) {
  return function (wavefront, grid) {
    counter.evaluatorCalls++;
    let sum = 0, n = 0;
    for (let i = 0; i < wavefront.length; i++) {
      if (!grid.mask[i] || !Number.isFinite(wavefront[i])) continue;
      sum += wavefront[i] * wavefront[i];
      n++;
    }
    if (!n) return null;
    const rms = Math.sqrt(sum / n);
    const q = Math.exp(-Math.pow(2 * Math.PI * rms / 0.555, 2));
    return { Strehl: q, MTFa: q, EE_20um: q };
  };
}

function run(strategy, mcSamples) {
  const grid = makeGrid(24, 3);
  const cornea = makeCornea(grid, 2.25, 73);
  const counter = { evaluatorCalls: 0, providerCalls: 0 };
  const result = toric.optimizeToric({
    corneaOPD: cornea,
    grid,
    R_iol_mm: 3,
    ELP_mm: 0,
    evaluator: makeEvaluator(counter),
    iolBaseProvider: function () { counter.providerCalls++; return null; },
    mcSamples,
    rngSeed: 20260801,
    recommendationMode: 'nominal',
    searchStrategy: strategy,
    nFineSeeds: strategy === 'legacy_grid' ? 3 : 2,
    sigmas: { rotation_deg: 2, decentre_mm: 0.05, tilt_deg: 0, ELP_mm: 0, K_D: 0 }
  });
  assert(result && result.ok, strategy + ' search should succeed');
  return { result, counter, grid, cornea };
}

async function main() {
  const legacy = run('legacy_grid', 8);
  const accelerated = run('seeded_guarded', 8);

  assert(Math.abs(accelerated.result.best.cyl_D - legacy.result.best.cyl_D) <= 0.05,
    'accelerated cylinder must match exhaustive search within one 0.05 D refinement step');
  assert(axisDistance(accelerated.result.best.axis_deg, legacy.result.best.axis_deg) <= 1.01,
    'accelerated axis must match exhaustive search within one 1° refinement step');
  assert(accelerated.result.searchStrategy === 'seeded_guarded_nominal_then_mc_local',
    'nominal MC runs must use nominal-first search plus local full-MC verification');
  assert(accelerated.result.searchDiagnostics && accelerated.result.searchDiagnostics.fallbackToLegacy === false,
    'the representative case must converge without safety fallback');
  assert(accelerated.result.n_evaluations < 0.25 * legacy.result.n_evaluations,
    'accelerated search must use at least four times fewer sample evaluations');
  assert(accelerated.counter.providerCalls === 9,
    'base-IOL provider must be cached once for nominal search plus once per 8-sample verification perturbation');
  assert(accelerated.counter.evaluatorCalls === accelerated.result.n_evaluations,
    'reported evaluation count must equal physical evaluator calls');

  const syncOne = run('seeded_guarded', 1);
  const asyncCounter = { evaluatorCalls: 0, providerCalls: 0 };
  const asyncResult = await toric.optimizeToricAsync({
    corneaOPD: syncOne.cornea,
    grid: syncOne.grid,
    R_iol_mm: 3,
    ELP_mm: 0,
    evaluator: makeEvaluator(asyncCounter),
    iolBaseProvider: function () { asyncCounter.providerCalls++; return null; },
    mcSamples: 1,
    recommendationMode: 'nominal',
    searchStrategy: 'seeded_guarded',
    nFineSeeds: 2,
    sigmas: { rotation_deg: 0, decentre_mm: 0, tilt_deg: 0, ELP_mm: 0, K_D: 0 }
  });
  assert(asyncResult && asyncResult.ok, 'async accelerated search should succeed');
  assert(Math.abs(asyncResult.best.cyl_D - syncOne.result.best.cyl_D) < 1e-9,
    'sync and async accelerated searches must return the same cylinder');
  assert(axisDistance(asyncResult.best.axis_deg, syncOne.result.best.axis_deg) < 1e-9,
    'sync and async accelerated searches must return the same axis');

  console.log('PASS toric search acceleration contract');
  console.log(JSON.stringify({
    legacy: { cyl_D: legacy.result.best.cyl_D, axis_deg: legacy.result.best.axis_deg, evaluations: legacy.result.n_evaluations },
    accelerated: { cyl_D: accelerated.result.best.cyl_D, axis_deg: accelerated.result.best.axis_deg, evaluations: accelerated.result.n_evaluations, diagnostics: accelerated.result.searchDiagnostics },
    reductionFactor: legacy.result.n_evaluations / accelerated.result.n_evaluations,
    providerCalls: accelerated.counter.providerCalls
  }, null, 2));
}

main().catch(function (error) {
  console.error(error && error.stack || error);
  process.exit(1);
});
