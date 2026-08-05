'use strict';
// ============================================================================
//  r287_shadow_base_iol_gates.js — P0-4 contract gates.
//
//  The claim to prove is NOT "the option exists". It is:
//    the posed base IOL is part of the optical system the optimiser sees, and
//    a base IOL that carries its own astigmatism CHANGES the recommended toric
//    overlay by the amount physics requires.
//
//  A  omitting the posed base IOL is REFUSED fail-closed, with a usable hint
//  B  supplying it without provenance is REFUSED (no anonymous phase)
//  C  an explicit, documented waiver is accepted and RECORDED
//  D  a wrong-length base OPD is refused before it can corrupt anything
//  E  PHYSICS: a base IOL with +0.50 D at 90° reduces the required overlay
//     from ~2.00 D to ~1.50 D through the SHADOW entry — the axis unchanged
//  F  the base IOL is NOT beam-rescaled a second time (no Q on the implant)
//  G  the anti-double-Q guarantees of R268 still hold with a base IOL present
//
//  Exit != 0 on any failure.
// ============================================================================
const fs = require('fs'), path = require('path'), vm = require('vm');
global.window = global; global.self = global;
const ROOT = path.resolve(__dirname, '..'), SRC = path.join(ROOT, 'src');
function load(f) { vm.runInThisContext(fs.readFileSync(f, 'utf8'), { filename: f }); }
['core/math.js', 'core/utils.js', 'core/iolPose.js', 'core/toric.js', 'core/cornea.js',
 'core/optics.js', 'core/fft.js', 'core/psfMtf.js', 'core/toricSynth.js'].forEach(f => load(path.join(SRC, f)));
if (global.toricSynth && !window.toricSynth) window.toricSynth = global.toricSynth;
load(path.join(SRC, 'core', 'toricSynthZernike.js'));
load(path.join(SRC, 'analysis', 'toricOptimizer.js'));
const TO = (typeof window !== 'undefined' && window.toricOptimizer) || global.toricOptimizer;

let failures = 0, checks = 0;
function gate(name, cond, detail) {
  checks++;
  const ok = !!cond;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`);
  return ok;
}

// ---- a small, fully controlled optical bench -------------------------------
const GRIDN = 64, R_IOL = 3.0, N = GRIDN * GRIDN;
const g = (function () {
  const X = new Float64Array(N), Y = new Float64Array(N), mask = new Uint8Array(N);
  const step = (2 * R_IOL) / (GRIDN - 1);
  for (let j = 0; j < GRIDN; j++) for (let i = 0; i < GRIDN; i++) {
    const k = j * GRIDN + i;
    X[k] = -R_IOL + i * step; Y[k] = -R_IOL + j * step;
    mask[k] = (X[k] * X[k] + Y[k] * Y[k] <= R_IOL * R_IOL) ? 1 : 0;
  }
  return { X, Y, mask, gridN: GRIDN, N: GRIDN, R_mm: R_IOL };
})();

// Same construction as the engine's own self-test (_buildCorneaToCancelPositiveCyl),
// replicated here so this gate does not depend on an internal symbol: a cornea
// whose optimum overlay is exactly cyl_D of positive cylinder at axis_deg.
const SQRT6 = Math.sqrt(6), DEG2RAD = Math.PI / 180;
function toricZernikeOPD(cyl_D, axis_deg, sign) {
  const R = g.R_mm, c = sign * cyl_D * R * R / (4 * SQRT6), a = axis_deg * DEG2RAD;
  const c3 = c * Math.sin(2 * a), c5 = c * Math.cos(2 * a);
  const opd = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    if (!g.mask[i]) { opd[i] = NaN; continue; }
    const rho2 = (g.X[i] * g.X[i] + g.Y[i] * g.Y[i]) / (R * R);
    const th = Math.atan2(g.Y[i], g.X[i]);
    opd[i] = c3 * SQRT6 * rho2 * Math.sin(2 * th) + c5 * SQRT6 * rho2 * Math.cos(2 * th);
  }
  return opd;
}
function corneaNeeding(cyl_D, axis_deg) { return toricZernikeOPD(cyl_D, axis_deg, -1); }
function baseIOL(cyl_D, axis_deg)      { return toricZernikeOPD(cyl_D, axis_deg, +1); }

// Marechal Strehl from the RMS after piston/tilt/defocus removal — the same
// criterion as the engine's own self-test. The evaluator contract returns a MAP
// OF METRICS ({Strehl, MTFa, EE_20um}), not a scalar: a scalar makes every
// candidate score NaN and the optimum silently stays at the seed.
function makeEvaluator() {
  return function (W, grid) {
    const A = Array.from({ length: 4 }, () => new Float64Array(5));
    let nv = 0;
    for (let k = 0; k < W.length; k++) {
      if (!grid.mask[k] || !Number.isFinite(W[k])) continue;
      const x = grid.X[k], y = grid.Y[k], c = [1, x, y, x * x + y * y];
      for (let p = 0; p < 4; p++) { for (let q = 0; q < 4; q++) A[p][q] += c[p] * c[q]; A[p][4] += c[p] * W[k]; }
      nv++;
    }
    if (nv < 24) return -1e9;
    for (let col = 0; col < 4; col++) {
      let pv = col;
      for (let r = col + 1; r < 4; r++) if (Math.abs(A[r][col]) > Math.abs(A[pv][col])) pv = r;
      const t = A[col]; A[col] = A[pv]; A[pv] = t;
      const d = A[col][col];
      if (Math.abs(d) < 1e-14) return -1e9;
      for (let q = col; q < 5; q++) A[col][q] /= d;
      for (let r = 0; r < 4; r++) {
        if (r === col) continue;
        const f = A[r][col];
        for (let q = col; q < 5; q++) A[r][q] -= f * A[col][q];
      }
    }
    let s = 0, s2 = 0, n = 0;
    for (let k = 0; k < W.length; k++) {
      if (!grid.mask[k] || !Number.isFinite(W[k])) continue;
      const x = grid.X[k], y = grid.Y[k];
      const res = W[k] - (A[0][4] + A[1][4] * x + A[2][4] * y + A[3][4] * (x * x + y * y));
      s += res; s2 += res * res; n++;
    }
    if (!n) return null;
    const mean = s / n;
    const sigma = Math.sqrt(Math.max(0, s2 / n - mean * mean));
    const phi = 2 * Math.PI * sigma / 0.555;
    const Strehl = Math.exp(-phi * phi);
    return { Strehl: Strehl, MTFa: Strehl, EE_20um: Strehl };
  };
}
function field(corneaOPD) {
  return {
    corneaOPD, grid: g, R_iol_mm: R_IOL,
    modelVersion: 'r287_synthetic_bench_v1',
    physicalELP_mm: 4.5, ELPSource: 'r287_gate_fixed_plane'
  };
}
const OPT = {
  evaluator: makeEvaluator(), cfg: { R_iol_mm: R_IOL },
  mcSamples: 1, k_std: 0,
  sigmas: { rotation_deg: 0, decentre_mm: 0, tilt_deg: 0, ELP_mm: 0 },
  coarseGrid: { cyl_min: 0, cyl_max: 3, cyl_step: 0.5, axis_full_search: true, axis_step_deg: 10 },
  fineGrid: { cyl_half_window: 0.4, cyl_step: 0.05, axis_half_window: 5, axis_step: 1 }
};
function axisDist(a, b) { const d = Math.abs(a - b) % 180; return Math.min(d, 180 - d); }

console.log('--- R287 posed base IOL in the shadow seed (P0-4) ---');

// ============================ A — omission is refused =======================
{
  const r = TO.optimizeToricIOLPlaneShadow({ iolPlaneField: field(corneaNeeding(2.0, 90)),
    optimizerOpts: OPT });
  gate('A omitting the posed base IOL is REFUSED', r.ok === false
    && r.reason === 'fail_closed_missing_posed_base_iol_opd', String(r.reason));
  gate('A the refusal explains BOTH ways out (supply it, or declare why not)',
    typeof r.hint === 'string' && /iolBaseOPD/.test(r.hint) && /noBaseIOLPhaseReason/.test(r.hint));
}

// ============================ B — no anonymous phase ========================
{
  const r = TO.optimizeToricIOLPlaneShadow({ iolPlaneField: field(corneaNeeding(2.0, 90)),
    iolBaseOPD: baseIOL(0.5, 90), optimizerOpts: OPT });
  gate('B a base IOL without provenance is REFUSED', r.ok === false
    && r.reason === 'fail_closed_undocumented_base_iol_provenance', String(r.reason));
}

// ============================ C — documented waiver =========================
{
  const r = TO.optimizeToricIOLPlaneShadow({ iolPlaneField: field(corneaNeeding(2.0, 90)),
    noBaseIOLPhaseReason: 'cornea_only_diagnostic_run', optimizerOpts: OPT });
  gate('C an explicit waiver is accepted', r.ok, r.ok ? '' : r.reason);
  gate('C and the waiver is RECORDED in the contract',
    r.ok && r.contract.posedBaseIOLIncluded === false
    && r.contract.noBaseIOLPhaseReason === 'cornea_only_diagnostic_run');
}

// ============================ D — length mismatch ===========================
{
  const r = TO.optimizeToricIOLPlaneShadow({ iolPlaneField: field(corneaNeeding(2.0, 90)),
    iolBaseOPD: new Float64Array(16), iolBaseOPDProvenance: 'x', optimizerOpts: OPT });
  gate('D a base OPD of the wrong length is refused before use',
    r.ok === false && r.reason === 'iol_base_opd_length_mismatch');
}

// ============================ E — THE PHYSICS ===============================
let withBase = null, without = null;
{
  const cornea = corneaNeeding(2.0, 90);
  without = TO.optimizeToricIOLPlaneShadow({ iolPlaneField: field(cornea),
    noBaseIOLPhaseReason: 'reference_run_without_base_phase', optimizerOpts: OPT });
  withBase = TO.optimizeToricIOLPlaneShadow({ iolPlaneField: field(cornea),
    iolBaseOPD: baseIOL(0.50, 90),
    iolBaseOPDProvenance: 'r287_synthetic_posed_base_0.50D_at_90',
    optimizerOpts: OPT });
  gate('E both runs succeed', without.ok && withBase.ok,
    (without.ok ? '' : without.reason) + ' ' + (withBase.ok ? '' : withBase.reason));
  gate('E without a base IOL the required overlay is ≈ 2.00 D',
    without.ok && Math.abs(without.result.best.cyl_D - 2.00) <= 0.08,
    without.ok ? without.result.best.cyl_D.toFixed(3) + ' D @ '
      + without.result.best.axis_deg.toFixed(1) + '°' : '');
  gate('E a base IOL of +0.50 D @ 90° REDUCES the overlay to ≈ 1.50 D',
    withBase.ok && Math.abs(withBase.result.best.cyl_D - 1.50) <= 0.08,
    withBase.ok ? withBase.result.best.cyl_D.toFixed(3) + ' D @ '
      + withBase.result.best.axis_deg.toFixed(1) + '°' : '');
  gate('E the reduction is the 0.50 D injected, not an arbitrary shift',
    without.ok && withBase.ok
    && Math.abs((without.result.best.cyl_D - withBase.result.best.cyl_D) - 0.50) <= 0.10,
    without.ok && withBase.ok
      ? 'Δ=' + (without.result.best.cyl_D - withBase.result.best.cyl_D).toFixed(3) + ' D' : '');
  gate('E the axis is unchanged by a co-axial base IOL',
    withBase.ok && axisDist(withBase.result.best.axis_deg, 90) <= 1.5,
    withBase.ok ? withBase.result.best.axis_deg.toFixed(1) + '°' : '');
  // and a base IOL at the ORTHOGONAL axis must INCREASE the overlay
  const ortho = TO.optimizeToricIOLPlaneShadow({ iolPlaneField: field(cornea),
    iolBaseOPD: baseIOL(0.50, 0),
    iolBaseOPDProvenance: 'r287_synthetic_posed_base_0.50D_at_0',
    optimizerOpts: OPT });
  gate('E a base IOL at the ORTHOGONAL axis increases the overlay to ≈ 2.50 D',
    ortho.ok && Math.abs(ortho.result.best.cyl_D - 2.50) <= 0.10,
    ortho.ok ? ortho.result.best.cyl_D.toFixed(3) + ' D @ '
      + ortho.result.best.axis_deg.toFixed(1) + '°' : ortho.reason);
}

// ====== E-bis — THE SHAPE THE PRODUCTION UI ACTUALLY SENDS ==================
// R294 regression: the UI passes the posed base IOL inside optimizerOpts, not
// at the top level of shadowOpts. Checking only the harness shape made every
// real UI call fail closed. This case reproduces the UI call shape exactly.
{
  const cornea = corneaNeeding(2.0, 90);
  const uiShaped = TO.optimizeToricIOLPlaneShadow({
    iolPlaneField: field(cornea),
    optimizerOpts: Object.assign({}, OPT, {
      iolBaseOPD: baseIOL(0.50, 90),          // ← where the UI puts it
      implantName: 'Clareon 22.20 D'
    })
  });
  gate('E-bis the PRODUCTION UI call shape is accepted', uiShaped.ok,
    uiShaped.ok ? '' : uiShaped.reason);
  gate('E-bis the base IOL is used, not ignored (overlay drops to ≈ 1.50 D)',
    uiShaped.ok && Math.abs(uiShaped.result.best.cyl_D - 1.50) <= 0.08,
    uiShaped.ok ? uiShaped.result.best.cyl_D.toFixed(3) + ' D' : '');
  gate('E-bis the contract records WHERE the base OPD came from',
    uiShaped.ok && uiShaped.contract.posedBaseIOLIncluded === true
    && uiShaped.contract.posedBaseIOLSource === 'optimizerOpts.iolBaseOPD');
  gate('E-bis and names the implant as provenance when the caller gave one',
    uiShaped.ok && uiShaped.contract.posedBaseIOLProvenance === 'Clareon 22.20 D');
  const stillRefused = TO.optimizeToricIOLPlaneShadow({
    iolPlaneField: field(cornea), optimizerOpts: OPT });
  gate('E-bis a call with NO base IOL anywhere is still refused',
    stillRefused.ok === false
    && stillRefused.reason === 'fail_closed_missing_posed_base_iol_opd');
  gate('E-bis the hint now names BOTH accepted locations',
    /shadowOpts\.iolBaseOPD/.test(String(stillRefused.hint))
    && /optimizerOpts\.iolBaseOPD/.test(String(stillRefused.hint)));
}

// ============================ F/G — contract still holds ====================
{
  gate('F the base IOL is declared included, with its provenance',
    withBase.ok && withBase.contract.posedBaseIOLIncluded === true
    && withBase.contract.posedBaseIOLProvenance === 'r287_synthetic_posed_base_0.50D_at_90');
  gate('F the base IOL is NOT beam-rescaled by the optimiser (no Q on the implant)',
    withBase.ok && withBase.contract.baseIOLRescaledByOptimizer === false);
  gate('G anti-double-Q still holds with a base IOL present',
    withBase.ok && withBase.contract.cylinderMagnificationEffective === 1
    && withBase.contract.kPlaneConversion === 'off'
    && withBase.contract.z2Restoration === 'off'
    && withBase.contract.optimizerPropagationDistance_mm === 0);
  gate('G the physical ELP is still carried and documented',
    withBase.ok && withBase.contract.physicalELP_mm === 4.5
    && withBase.contract.ELPSource === 'r287_gate_fixed_plane');
  let threw = false;
  try {
    TO.optimizeToricIOLPlaneShadow({ iolPlaneField: field(corneaNeeding(2.0, 90)),
      iolBaseOPD: baseIOL(0.5, 90), iolBaseOPDProvenance: 'x',
      optimizerOpts: Object.assign({}, OPT, { iolCoordinateScale: 0.9 }) });
  } catch (e) { threw = true; }
  gate('G a forbidden plane-change option still THROWS with a base IOL present', threw);
}

console.log(`--- ${checks - failures}/${checks} checks passed ---`);
console.log(failures ? 'R287 SHADOW BASE IOL GATES: FAIL' : 'R287 SHADOW BASE IOL GATES: PASS');
process.exit(failures ? 1 : 0);
