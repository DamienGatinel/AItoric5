#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const uiSource = fs.readFileSync(path.join(root, 'src/ui/toricOptimizerTab.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

global.window = global;
window.toricSynthZernike = require('../src/core/toricSynthZernike.js');
const toric = require('../src/analysis/toricOptimizer.js');

function grid(n, r) {
  const X = new Float64Array(n * n), Y = new Float64Array(n * n);
  const mask = new Uint8Array(n * n), step = 2 * r / (n - 1);
  for (let iy = 0; iy < n; iy++) for (let ix = 0; ix < n; ix++) {
    const k = iy * n + ix;
    X[k] = -r + ix * step; Y[k] = -r + iy * step;
    mask[k] = X[k] * X[k] + Y[k] * Y[k] <= r * r ? 1 : 0;
  }
  return { X, Y, mask, gridN: n, N: n, R_mm: r };
}

function fieldRequiringCylinder(g, cylinderD, axisDeg) {
  const correction = window.toricSynthZernike.synthesizeToricIOL_OPD({
    cyl_D: cylinderD, axis_deg: axisDeg, axisConvention: 'positive_cylinder',
    R_iol_mm: g.R_mm, X: g.X, Y: g.Y, mask: g.mask
  });
  const out = new Float64Array(correction.length);
  for (let i = 0; i < out.length; i++) out[i] = g.mask[i] ? -correction[i] : NaN;
  return out;
}

function evaluator(W, g) {
  let ss = 0, n = 0;
  for (let i = 0; i < W.length; i++) {
    if (!g.mask[i] || !Number.isFinite(W[i])) continue;
    ss += W[i] * W[i]; n++;
  }
  const rms = Math.sqrt(ss / Math.max(1, n));
  const q = Math.exp(-rms * rms);
  return { Strehl: q, MTFa: q, EE_20um: q };
}

(async function () {
  assert(html.includes("window.AIOLTORIC_BUILD = 'R479'"));
  assert(html.includes('optical IOL plane with <strong>Gatinel ELP</strong>'));
  assert(uiSource.includes('optimizeToricIOLPlanePureZ2Async'));
  assert(uiSource.includes('delete optimizerOpts.iolBaseOPD'));
  assert(uiSource.includes('delete optimizerOpts.corneaAstig'));
  assert(!uiSource.includes("operativeCylinderPolicy: 'clinical_corneal_vector_q_anchor'"));

  const g = grid(41, 1.55), expected = { cyl_D: 5.20, axis_deg: 89 };
  const result = await toric.optimizeToricIOLPlanePureZ2Async({
    corneaOPD: fieldRequiringCylinder(g, expected.cyl_D, expected.axis_deg),
    grid: g, R_iol_mm: g.R_mm,
    ELP_mm: 0, physicalELP_mm: 5.29,
    corneaOPDPrePropagatedToIOLPlane: true,
    disablePrepropagatedZ2Restore: true,
    disableIOLBeamScaling: true,
    enableKPlaneConversionCalibration: false,
    pureZ2Only: true,
    // Deliberately wrong external seed: the physical engine must ignore it
    // and recover its origin from the transported field at this ELP.
    seedCyl_D: 0.50, seedAxis_deg: 5,
    evaluator,
    coarseGrid: { cyl_min: 0, cyl_max: 7, cyl_step: 0.5, axis_full_search: true, axis_step_deg: 10 },
    fineGrid: { cyl_half_window: 0.4, cyl_step: 0.05, axis_half_window: 5, axis_step: 1 },
    nFineSeeds: 3,
    propagationInfo: { ELPSource: 'test_Gatinel', R_corneal_mm: 1.75 }
  });

  assert(result && result.ok && result.best, result && result.reason);
  assert(result.engine === 'R458_iol_plane_pure_z2');
  assert(result.operativeCylinderPolicy === 'physical_iol_plane_pure_z2_rank_cost');
  assert(Math.abs(result.best.cyl_D - expected.cyl_D) <= 0.051,
    `got ${result.best.cyl_D} D instead of ${expected.cyl_D} D`);
  assert(Math.abs(result.best.axis_deg - expected.axis_deg) <= 1.01,
    `got axis ${result.best.axis_deg} instead of ${expected.axis_deg}`);
  assert(Math.abs(result.seed.cyl_D - expected.cyl_D) <= 0.051);
  assert(Math.abs(result.seed.axis_deg - expected.axis_deg) <= 1.01);

  const forbidden = await toric.optimizeToricIOLPlanePureZ2Async({
    corneaOPD: fieldRequiringCylinder(g, 2, 90), grid: g, R_iol_mm: g.R_mm,
    ELP_mm: 0, physicalELP_mm: 5,
    corneaOPDPrePropagatedToIOLPlane: true,
    disablePrepropagatedZ2Restore: true, disableIOLBeamScaling: true,
    pureZ2Only: true, evaluator,
    corneaAstig: { cyl_D: 2.9, axis_positive_cylinder_deg: 88 }
  });
  assert(forbidden.ok === false && /forbidden_q_base_or_clinical_anchor/.test(forbidden.reason));

  console.log('PASS R459 build · R458 dedicated IOL-plane pure-Z2 engine');
  console.log(JSON.stringify({ expected, best: result.best, engine: result.engine }, null, 2));
})().catch(function (e) { console.error(e); process.exit(1); });
