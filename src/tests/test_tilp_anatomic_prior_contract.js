#!/usr/bin/env node
'use strict';

// Contract for the power-agnostic optical-ELP → anatomical-IOL bridge shared
// by AIOLsci, AIOLtoric, AIOLab and AIOLcustom.

const fs = require('fs');
const path = require('path');

function assert(ok, message) {
  if (!ok) throw new Error(message);
}

function close(actual, expected, tolerance, message) {
  assert(Number.isFinite(actual), message + ' (non-finite)');
  assert(Math.abs(actual - expected) <= tolerance,
    message + ': expected ' + expected + ', got ' + actual);
}

function loadGatinel() {
  const win = {};
  const glb = {};
  const code = fs.readFileSync(
    path.join(__dirname, '../core/gatinelELP.js'), 'utf8'
  );
  const fn = new Function(
    'window', 'global',
    code + '\nreturn window.gatinelELP || global.gatinelELP;'
  );
  return fn(win, glb);
}

const g = loadGatinel();
assert(g && typeof g.estimateAnatomicIOLPosition === 'function',
  'anatomical estimator is not exposed');
assert(g.ANATOMIC_IOL_PRIOR && g.ANATOMIC_IOL_PRIOR.version,
  'anatomical prior provenance is missing');

// Gatinel operational convention: BASIC ELP is the effective vergence plane.
// A conflicting legacy +0.889-mm value must be ignored.
const mapped = g.estimateAnatomicIOLPosition({
  E_mm_physical: 5.889,
  E_mm_model: 5.000,
  sigma_E_mm: 0.40,
  CCT_um: 550
}, { mappingMode: 'gatinel_model_convention' });
assert(mapped.ok, 'Gatinel anatomical mapping failed');
close(mapped.optical_ELP_mm, 5.000, 1e-12,
  'Gatinel effective plane must use BASIC directly');
close(mapped.anterior_IOL_surface_from_vertex_mm, 5.08526, 1e-12,
  'generic Gatinel anterior-surface bridge changed');
close(mapped.TILP_mm, 4.53526, 1e-12,
  'TILP must use posterior-corneal reference');
close(mapped.optical_to_anterior_surface_mm, -0.08526, 1e-12,
  'generic Gatinel anatomy bridge changed');
assert(mapped.iol_family_match_status === 'generic_fallback',
  'unidentified implant must use the broad multi-family prior');
assert(mapped.iol_family_prior_n_eyes === 315,
  'generic anatomy cohort size is not exposed');
assert(mapped.warnings.some((warning) => /conflicting shifted/.test(warning)),
  'legacy shifted-input conflict was not reported');
assert(mapped.power_used === false, 'anatomical mapping must not require IOL power');
assert(mapped.sigma_TILP_mm > 0.40,
  'TILP uncertainty must include bridge uncertainty');
assert(mapped.TILP_CI95_mm[0] < mapped.TILP_mm
  && mapped.TILP_CI95_mm[1] > mapped.TILP_mm,
  'TILP confidence interval is invalid');

// A recognised family changes only the parallel anatomical bridge, never the
// optical plane used by the Gatinel refraction calculation.
const finevision = g.estimateAnatomicIOLPosition({
  E_mm_model: 5.000,
  sigma_E_mm: 0.20,
  CCT_um: 550,
  iol_id: 'physiol_finevision_pod_f'
}, { mappingMode: 'gatinel_model_convention', iol_id: 'physiol_finevision_pod_f' });
close(finevision.optical_ELP_mm, 5.000, 1e-12,
  'family bridge moved the optical plane');
close(finevision.anterior_IOL_surface_from_vertex_mm, 4.96677, 1e-12,
  'FineVision anterior-face bridge changed');
close(finevision.sigma_anterior_surface_minus_optical_ELP_mm, 0.16958, 1e-12,
  'FineVision bridge SD changed');
assert(finevision.iol_family_prior_id === 'finevision'
  && finevision.iol_family_prior_n_eyes === 48,
  'FineVision prior provenance missing');

// Manual ELP is interpreted as a literal optical principal plane and uses
// the generic h1 prior, not the Gatinel effective-plane mapping.
const manual = g.estimateAnatomicIOLPosition({
  opticalELP_mm: 5.000,
  sigmaELP_mm: 0.25,
  CCT_mm: 0.550
}, { mappingMode: 'generic_principal_plane' });
assert(manual.ok, 'manual principal-plane mapping failed');
close(manual.optical_to_anterior_surface_mm, 0.331, 1e-12,
  'generic h1 prior changed');
close(manual.anterior_IOL_surface_from_vertex_mm, 4.669, 1e-12,
  'manual anterior-surface inference changed');
close(manual.TILP_mm, 4.119, 1e-12,
  'manual TILP changed');

// Public prediction enriches the optical result without P_iol_D.
const prediction = g.predict({
  AL_mm: 23.5,
  K_mean_D: 43.0,
  ACD_mm: 3.2,
  LT_mm: 4.5,
  WTW_mm: 12.0,
  CCT_um: 540,
  A_const: 118.7
}, { model: 'auto', silent: true });
assert(Number.isFinite(prediction.E_mm_physical), 'optical ELP missing');
assert(Number.isFinite(prediction.TILP_mm), 'top-level TILP missing');
assert(Number.isFinite(prediction.sigma_TILP_mm), 'top-level TILP sigma missing');
assert(prediction.anatomic_iol && prediction.anatomic_iol.ok,
  'structured anatomical IOL estimate missing');
close(prediction.anterior_IOL_surface_mm - prediction.E_mm_physical,
  0.08526, 1e-12, 'predict() generic anatomy bridge changed');
close(prediction.E_mm_effective, prediction.E_mm, 1e-12,
  'effective ELP must equal the frozen model output');
close(prediction.E_mm_legacy_holladay_aligned - prediction.E_mm,
  0.889, 1e-12, 'historical audit coordinate is missing');
assert(prediction.anatomic_iol.geometry_source
  === 'empirical_postoperative_anterior_surface_bridge_plus_generic_thickness',
  'geometry provenance missing');

// Missing CCT remains explicit and increases uncertainty.
const noCct = g.estimateAnatomicIOLPosition({
  opticalELP_mm: 5.0,
  sigmaELP_mm: 0.25
}, { mappingMode: 'generic_principal_plane' });
assert(noCct.CCT_source === 'population_default', 'missing CCT was not flagged');
assert(noCct.warnings.some((warning) => /CCT was unavailable/.test(warning)),
  'missing-CCT warning absent');

console.log('TILP anatomical prior contract OK');
