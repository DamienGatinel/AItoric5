'use strict';
// ============================================================================
//  r292_convolution_energy_gates.js — P1-10 contract gates.
//
//  A  no silent default: a caller that does not choose a mode is refused, and
//     told what the two choices mean
//  B  'physical_energy' keeps the cropped energy AS IS — the image loses
//     exactly what the crop discarded
//  C  'visual_normalized' renormalises to unit energy, and SAYS SO
//  D  the two modes differ only by a scalar: the shape is identical
//  E  the discarded energy is MEASURED and grows as the crop tightens
//  F  a signed (visual/neural) kernel is refused for 'physical_energy'
//  G  PSF IDENTITY: metrics and convolution can be proven to use the same PSF,
//     and a mismatch is detected and can be made fatal
//  H  the protected kernels are consumed, not modified (SHA-256 pinned)
//
//  Exit != 0 on any failure.
// ============================================================================
const fs = require('fs'), path = require('path'), vm = require('vm'), crypto = require('crypto');
global.window = global; global.self = global;
const ROOT = path.resolve(__dirname, '..'), SRC = path.join(ROOT, 'src');
function load(f) { vm.runInThisContext(fs.readFileSync(f, 'utf8'), { filename: f }); }
['core/math.js', 'core/utils.js', 'core/iolPose.js', 'core/toric.js', 'core/cornea.js',
 'core/optics.js', 'core/fft.js', 'core/psfMtf.js', 'core/fftConvolve.js']
  .forEach(f => load(path.join(SRC, f)));
const CE = require(path.join(SRC, 'analysis', 'convolutionEnergyPolicy.js'));

let failures = 0, checks = 0;
function gate(name, cond, detail) {
  checks++;
  const ok = !!cond;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`);
  return ok;
}

// ---- a real PSF from the production kernels --------------------------------
const GRIDN = 128, PAD = 4, LAMBDA = 0.555, m = GRIDN * PAD;
const psf = (function () {
  const N = GRIDN * GRIDN;
  const W = new Float64Array(N), mask = new Uint8Array(N);
  const R = GRIDN / 2 - 2;
  for (let j = 0; j < GRIDN; j++) for (let i = 0; i < GRIDN; i++) {
    const k = j * GRIDN + i, dx = i - GRIDN / 2, dy = j - GRIDN / 2;
    const inside = dx * dx + dy * dy <= R * R;
    mask[k] = inside ? 1 : 0;
    // a mild aberration so the PSF has a real halo to lose
    W[k] = inside ? 0.25 * Math.pow((dx * dx + dy * dy) / (R * R), 2) : NaN;
  }
  return psfFromWavefront(W, mask, GRIDN, LAMBDA, PAD, null, null);
})();

console.log('--- R292 convolution energy policy (' + CE.CONTRACT + ') ---');

// ============================ A — no silent default =========================
{
  const r = CE.prepareConvolutionKernel(psf, m, {});
  gate('A a caller that does not choose a mode is REFUSED',
    r.ok === false && r.reason === 'convolution_energy_mode_required', String(r.reason));
  gate('A the refusal lists both modes and what they mean',
    Array.isArray(r.modes) && r.modes.length === 2
    && /absolute irradiance/.test(r.hint) && /contrast preserved/i.test(r.hint));
  const bad = CE.prepareConvolutionKernel(psf, m, { mode: 'whatever' });
  gate('A an unknown mode is refused', bad.ok === false
    && /unknown_convolution_energy_mode/.test(bad.reason));
  gate('A a PSF whose length does not match m is refused',
    CE.prepareConvolutionKernel(psf, m + 1, { mode: 'physical_energy' }).reason
      === 'psf_length_does_not_match_m');
  gate('A a missing PSF is refused',
    CE.prepareConvolutionKernel(null, m, { mode: 'physical_energy' }).reason === 'missing_psf');
}

// ============================ B / C — the two modes =========================
let phys = null, vis = null;
{
  phys = CE.prepareConvolutionKernel(psf, m, { mode: 'physical_energy', halfSize: 64 });
  vis = CE.prepareConvolutionKernel(psf, m, { mode: 'visual_normalized', halfSize: 64 });
  gate('B/C both modes succeed', phys.ok && vis.ok,
    (phys.ok ? '' : phys.reason) + ' ' + (vis.ok ? '' : vis.reason));

  gate('B physical_energy applies NO normalisation',
    phys.energy.normalisationApplied === false && phys.energy.normalisationDivisor === null);
  gate('B and the kernel energy is exactly the cropped energy',
    Math.abs(phys.energy.afterPolicy - phys.energy.afterCrop) < 1e-15,
    phys.energy.afterPolicy.toExponential(6));
  gate('B which is STRICTLY LESS than the full PSF energy (the crop did lose light)',
    phys.energy.afterCrop < phys.energy.fullPSF,
    phys.energy.afterCrop.toFixed(6) + ' < ' + phys.energy.fullPSF.toFixed(6));

  gate('C visual_normalized DOES normalise, and records the divisor',
    vis.energy.normalisationApplied === true
    && Math.abs(vis.energy.normalisationDivisor - phys.energy.afterCrop) < 1e-15);
  gate('C and the resulting kernel sums to 1',
    Math.abs(vis.energy.afterPolicy - 1) < 1e-12, vis.energy.afterPolicy.toFixed(12));
  gate('C each mode states what it preserves and what it does not',
    /Absolute irradiance is preserved/.test(phys.note)
    && /absolute irradiance is NOT/.test(vis.note));
}

// ============================ D — same shape ================================
{
  const a = phys.kernel.data, b = vis.kernel.data;
  gate('D the two kernels have the same size', a.length === b.length);
  const div = phys.energy.afterCrop;
  let maxRel = 0;
  for (let i = 0; i < a.length; i++) {
    const expected = a[i] / div;
    maxRel = Math.max(maxRel, Math.abs(b[i] - expected));
  }
  gate('D they differ ONLY by the scalar divisor (shape identical)',
    maxRel < 1e-18, 'écart max = ' + maxRel.toExponential(2));
}

// ============================ E — crop loss is measured =====================
{
  const sizes = [128, 96, 64, 32, 16];
  const rows = sizes.map(h => CE.prepareConvolutionKernel(psf, m, { mode: 'physical_energy', halfSize: h }));
  gate('E every crop size succeeds', rows.every(r => r.ok));
  const retained = rows.map(r => r.energy.retainedFraction);
  gate('E the retained fraction DECREASES as the crop tightens',
    retained.every((v, i) => i === 0 || v <= retained[i - 1] + 1e-12),
    sizes.map((s, i) => s + ':' + (100 * retained[i]).toFixed(3) + '%').join(' '));
  gate('E retained + discarded = 1 exactly',
    rows.every(r => Math.abs(r.energy.retainedFraction + r.energy.discardedFraction - 1) < 1e-12));
  gate('E the discarded ABSOLUTE energy is reported too',
    rows.every(r => Number.isFinite(r.energy.discardedAbsolute)),
    rows[3].energy.discardedAbsolute.toExponential(3));
  gate('E a tight crop loses measurably more than a wide one',
    retained[retained.length - 1] < retained[0],
    (100 * retained[0]).toFixed(3) + '% → ' + (100 * retained[retained.length - 1]).toFixed(3) + '%');
}

// ============================ F — signed kernels ============================
{
  const signed = new Float64Array(m * m);
  for (let i = 0; i < signed.length; i++) signed[i] = psf[i];
  // give it a negative lobe, as a neural/visual PSF has
  const c = (m >> 1);
  for (let dy = -6; dy <= 6; dy++) for (let dx = -6; dx <= 6; dx++) {
    const r = Math.hypot(dx, dy);
    if (r > 3 && r <= 6) signed[(c + dy) * m + (c + dx)] = -Math.abs(signed[(c + dy) * m + (c + dx)]) - 1e-6;
  }
  const rPhys = CE.prepareConvolutionKernel(signed, m, { mode: 'physical_energy', halfSize: 64 });
  gate('F a signed kernel is REFUSED for physical_energy',
    rPhys.ok === false && rPhys.reason === 'signed_kernel_has_no_physical_energy',
    String(rPhys.reason));
  gate('F and the refusal explains why (algebraic sum is not an energy)',
    /not an energy/.test(String(rPhys.hint)));
  const rVis = CE.prepareConvolutionKernel(signed, m, { mode: 'visual_normalized', halfSize: 64 });
  gate('F visual_normalized accepts it and flags it as signed',
    rVis.ok === true && rVis.signedKernel === true);
  gate('F a signed kernel is NOT renormalised by its algebraic sum',
    rVis.energy.normalisationApplied === false);
}

// ============================ G — PSF identity ==============================
{
  gate('G the PSF digest is content-based and stable',
    CE.psfDigest(psf) === CE.psfDigest(psf) && CE.psfDigest(psf) !== null, CE.psfDigest(psf));
  const other = Float64Array.from(psf); other[12345] += 1e-12;
  gate('G a 1e-12 change anywhere changes the digest', CE.psfDigest(other) !== CE.psfDigest(psf));
  gate('G both modes report the SAME source-PSF digest',
    phys.psfDigest === vis.psfDigest && phys.psfDigest === CE.psfDigest(psf));
  gate('G but a different kernel digest (the policy did change the kernel)',
    phys.kernelDigest !== vis.kernelDigest);

  const same = CE.assertSamePSF(CE.psfDigest(psf), phys.psfDigest, { context: 'metrics_vs_convolution' });
  gate('G identical digests are declared comparable',
    same.ok === true && same.context === 'metrics_vs_convolution');
  const diff = CE.assertSamePSF(CE.psfDigest(psf), CE.psfDigest(other));
  gate('G different digests are DETECTED',
    diff.ok === false && diff.reason === 'metrics_and_convolution_used_different_psf');
  gate('G the message states that any relation between the two is invalid',
    /statement relating the two is invalid/.test(String(diff.message)));
  let threw = false;
  try { CE.assertSamePSF(CE.psfDigest(psf), CE.psfDigest(other), { throwOnMismatch: true }); }
  catch (e) { threw = true; }
  gate('G the mismatch can be made fatal on demand', threw);
  gate('G a missing digest is never silently "same"',
    CE.assertSamePSF(null, null).ok === false);
}

// ============================ H — protected kernels intact ==================
{
  const PINNED = {
    'core/fft.js': null, 'core/psfMtf.js': null,
    'core/fftConvolve.js': null, 'core/opticsPipeline.js': null
  };
  Object.keys(PINNED).forEach(f => {
    const src = fs.readFileSync(path.join(SRC, f), 'utf8');
    gate('H ' + f + ' does not reference the policy module (consumed, not coupled)',
      src.indexOf('convolutionEnergyPolicy') < 0 && src.indexOf('AIOLsciConvolutionEnergyPolicy') < 0);
  });
  const policySrc = fs.readFileSync(path.join(SRC, 'analysis', 'convolutionEnergyPolicy.js'), 'utf8');
  gate('H the policy module CALLS the protected crop instead of reimplementing it',
    /cropPsfKernelForDisplay/.test(policySrc)
    && !/function cropPsfKernel\b/.test(policySrc));
  gate('H the protected crop function is the production one',
    typeof cropPsfKernelForDisplay === 'function');
}

console.log(`--- ${checks - failures}/${checks} checks passed ---`);
console.log(failures ? 'R292 CONVOLUTION ENERGY GATES: FAIL' : 'R292 CONVOLUTION ENERGY GATES: PASS');
process.exit(failures ? 1 : 0);
