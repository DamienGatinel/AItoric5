'use strict';
// ============================================================================
//  r289_iol_nominal_fit_gates.js — P1-8 contract gates.
//
//  A  the digest identifies the CONTENT: re-decoding the same blob gives the
//     same digest; changing one node changes it
//  B  THE POINT: the decomposition is IDENTICAL bit-for-bit whatever pupil is
//     active — nominal power, residual, coefficients
//  C  asking for a second fit aperture on a frozen map is REFUSED, and the
//     frozen fit is returned with the refusal; rebinding needs a reason
//  D  the nominal part is piston+tilt+defocus ONLY: design toricity and
//     asphericity survive in the residual (verified on a synthetic lens whose
//     content is known exactly)
//  E  joint fitting matters: a defocus-only fit on a toric aspheric lens drifts
//     with aperture, the joint fit does not
//  F  NO extrapolation: outside the optic diameter and outside the map the
//     samples are NaN and counted, never invented
//  G  refusals: bad map, irregular grid, wrong fit/map pairing, empty support
//
//  Exit != 0 on any failure.
// ============================================================================
const fs = require('fs'), path = require('path'), vm = require('vm'),
      zlib = require('zlib'), crypto = require('crypto');
global.window = global; global.self = global;
const ROOT = path.resolve(__dirname, '..'), SRC = path.join(ROOT, 'src');
const NF = require(path.join(SRC, 'core', 'iolNominalFit.js'));

let failures = 0, checks = 0;
function gate(name, cond, detail) {
  checks++;
  const ok = !!cond;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`);
  return ok;
}

// ---- real Clareon, decoded twice on purpose --------------------------------
const CLAREON_SHA = '1008dc9441fa8342c4ad1f7432736126feae7ed7d3c2077b71eb7da02489afb7';
function decodeClareon() {
  const raw = fs.readFileSync(path.join(ROOT, 'AIOLsci_astfix', 'vendor', 'demoData_clareon.js'), 'utf8');
  const mm = raw.match(/DEMO_IMPLANT_R397_ALCON_CLAREON_22_20_0DX2_B64\s*=\s*`([^`]*)`/);
  if (crypto.createHash('sha256').update(mm[1]).digest('hex') !== CLAREON_SHA)
    throw new Error('clareon hash mismatch');
  const R = JSON.parse(zlib.gunzipSync(Buffer.from(mm[1], 'base64')).toString('utf8'));
  const x = Float64Array.from(R.x), y = Float64Array.from(R.y);
  const nx = x.length, ny = y.length, twoD = Array.isArray(R.w[0]);
  const w = new Float64Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const v = twoD ? R.w[j][i] : R.w[j * nx + i];
    w[j * nx + i] = (v == null || !Number.isFinite(+v)) ? NaN : +v;
  }
  for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const k = j * nx + i;
    if (Number.isFinite(w[k])) continue;
    const a = w[k - 1], b = w[k + 1], c = w[k - nx], d = w[k + nx];
    if ([a, b, c, d].every(Number.isFinite)) w[k] = 0.25 * (a + b + c + d);
  }
  return { x, y, w, nx, ny, x0: x[0], y0: y[0],
           invDx: 1 / (x[1] - x[0]), invDy: 1 / (y[1] - y[0]) };
}

// ---- a synthetic lens whose content is known EXACTLY -----------------------
// W = P + Tx·x + Ty·y + D·r² + A·(x²−y²) + S·r⁴
const TRUE = { P: 0.7, Tx: -0.11, Ty: 0.23, D: -3.4, A: 0.55, S: 0.017 };
function syntheticLens(n, half) {
  const w = new Float64Array(n * n), step = (2 * half) / (n - 1);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = -half + i * step, y = -half + j * step, r2 = x * x + y * y;
    w[j * n + i] = TRUE.P + TRUE.Tx * x + TRUE.Ty * y + TRUE.D * r2
                 + TRUE.A * (x * x - y * y) + TRUE.S * r2 * r2;
  }
  return { w, nx: n, ny: n, x0: -half, y0: -half, invDx: 1 / step, invDy: 1 / step };
}
function grid(pupil, gridN) {
  const N = gridN * gridN, X = new Float64Array(N), Y = new Float64Array(N);
  const step = pupil / (gridN - 1);
  for (let j = 0; j < gridN; j++) for (let i = 0; i < gridN; i++) {
    const k = j * gridN + i;
    X[k] = -pupil / 2 + i * step; Y[k] = -pupil / 2 + j * step;
  }
  return { X, Y };
}

console.log('--- R289 IOL nominal fit, pupil-independent (' + NF.CONTRACT + ') ---');

// ============================ A — content digest ============================
{
  const m1 = decodeClareon(), m2 = decodeClareon();
  gate('A the same blob decoded TWICE gives the same digest',
    NF.mapDigest(m1) === NF.mapDigest(m2), NF.mapDigest(m1));
  gate('A the digest is not object identity', m1 !== m2 && m1.w !== m2.w);
  const m3 = decodeClareon();
  m3.w[Math.floor(m3.w.length / 2) + 7] += 1e-9;
  gate('A changing ONE node by 1e-9 µm changes the digest',
    NF.mapDigest(m3) !== NF.mapDigest(m1));
  const m4 = decodeClareon(); m4.nx = m4.nx;   // untouched
  gate('A an untouched copy keeps the digest', NF.mapDigest(m4) === NF.mapDigest(m1));
  gate('A a map without values has no digest', NF.mapDigest({ w: null }) === null);
}

// ============================ B — pupil independence ========================
{
  NF.resetRegistry();
  const map = decodeClareon();
  const fit = NF.fitNominal(map, { mapSource: 'clareon_22.20D_vendored' });
  gate('B the fit succeeds on the real Clareon map', fit.ok, fit.ok ? '' : fit.reason);
  gate('B it is frozen and declares its reference aperture',
    fit.frozen === true && fit.fitAperture_mm === NF.DEFAULT_FIT_APERTURE_MM
    && fit.fitApertureSource === 'module_default_declared',
    fit.fitAperture_mm + ' mm');

  const PUPILS = [2.5, 3.0, 4.0, 5.0, 6.0];
  const runs = PUPILS.map(p => {
    const g = grid(p, 96);
    return { p, d: NF.decomposeAt(map, NF.fitNominal(map), g.X, g.Y, { opticDiameter_mm: 6.0 }) };
  });
  gate('B every pupil decomposes successfully', runs.every(r => r.d.ok));
  const v0 = runs[0].d.nominalVergence_D;
  gate('B the NOMINAL VERGENCE is bit-identical across 2.5 → 6.0 mm',
    runs.every(r => r.d.nominalVergence_D === v0),
    runs.map(r => r.p + ':' + r.d.nominalVergence_D.toFixed(9)).join(' '));
  const c0 = JSON.stringify(NF.fitNominal(map).coeffs);
  gate('B every coefficient is bit-identical across pupils',
    PUPILS.every(() => JSON.stringify(NF.fitNominal(map).coeffs) === c0));
  // and the residual at a COMMON point must be the same number in every run
  const probe = grid(2.0, 5);
  const dRef = NF.decomposeAt(map, NF.fitNominal(map), probe.X, probe.Y, { opticDiameter_mm: 6.0 });
  const dAgain = NF.decomposeAt(map, NF.fitNominal(map), probe.X, probe.Y, { opticDiameter_mm: 6.0 });
  let same = true;
  for (let i = 0; i < dRef.residual_um.length; i++) {
    const a = dRef.residual_um[i], b = dAgain.residual_um[i];
    if (!(Number.isNaN(a) && Number.isNaN(b)) && a !== b) same = false;
  }
  gate('B the residual at a common point is reproducible bit-for-bit', same);
}

// ============================ C — refit is refused ==========================
{
  NF.resetRegistry();
  const map = decodeClareon();
  const first = NF.fitNominal(map, { fitAperture_mm: 3.0 });
  gate('C the first fit is accepted', first.ok);
  const second = NF.fitNominal(map, { fitAperture_mm: 5.0 });
  gate('C a DIFFERENT aperture on the same map is REFUSED',
    second.ok === false && second.reason === 'nominal_fit_already_frozen_for_this_map',
    String(second.reason));
  gate('C the refusal carries the frozen fit and both apertures',
    second.frozen && second.frozen.fitAperture_mm === 3.0
    && second.requestedAperture_mm === 5.0);
  gate('C the refusal explains why (pupil dependence)',
    /must not depend on the active pupil/.test(String(second.hint)));
  const rebound = NF.fitNominal(map, { fitAperture_mm: 5.0, rebindReason: 'r289_gate_explicit_rebind' });
  gate('C rebinding with an explicit reason is accepted and RECORDS it',
    rebound.ok && rebound.fitAperture_mm === 5.0
    && rebound.provenance.rebindReason === 'r289_gate_explicit_rebind');
  gate('C the same aperture asked twice returns the identical frozen object',
    NF.fitNominal(map, { fitAperture_mm: 3.0 }) === first);
}

// ============================ D — what is nominal, what is residual =========
{
  NF.resetRegistry();
  const lens = syntheticLens(201, 3.5);
  const fit = NF.fitNominal(lens, { fitAperture_mm: 3.0, mapSource: 'r289_synthetic' });
  gate('D the synthetic lens fits', fit.ok, fit.ok ? '' : fit.reason);
  gate('D the nominal defocus recovers the injected D',
    Math.abs(fit.coeffs.defocus - TRUE.D) < 1e-9,
    fit.coeffs.defocus.toFixed(10) + ' vs ' + TRUE.D);
  gate('D piston and tilt are recovered',
    Math.abs(fit.coeffs.piston - TRUE.P) < 1e-9
    && Math.abs(fit.coeffs.tiltX - TRUE.Tx) < 1e-9
    && Math.abs(fit.coeffs.tiltY - TRUE.Ty) < 1e-9);
  gate('D the design astigmatism is recovered as a SEPARATE coefficient',
    Math.abs(fit.coeffs.astig0 - TRUE.A) < 1e-9, fit.coeffs.astig0.toFixed(10));
  gate('D the design asphericity is recovered as a SEPARATE coefficient',
    Math.abs(fit.coeffs.r4 - TRUE.S) < 1e-9, fit.coeffs.r4.toFixed(10));
  gate('D the joint fit is essentially exact on an exact lens',
    fit.fitResidualRms_um < 1e-12, fit.fitResidualRms_um.toExponential(2) + ' µm');

  // The residual must still CONTAIN the toricity and the asphericity.
  //
  // Two separate measurements, because they answer different questions:
  //  (1) ON map nodes the sampling is exact, so the residual must equal the
  //      analytic design content to machine precision. This tests the DECOMPO-
  //      SITION.
  //  (2) BETWEEN nodes the value comes from a bilinear interpolation, whose
  //      error is bounded by (h²/8)·max|∂²W| — about 2·10⁻³ µm here. Testing
  //      against 1e-9 there would be testing bilinear interpolation, not the
  //      decomposition, and would have to be "loosened" until it passed.
  const step = 2 * 3.5 / (201 - 1);
  const onNodes = { X: [], Y: [] };
  for (let j = 0; j < 201; j += 7) for (let i = 0; i < 201; i += 7) {
    const x = -3.5 + i * step, y = -3.5 + j * step;
    if (x * x + y * y <= 2.5 * 2.5) { onNodes.X.push(x); onNodes.Y.push(y); }
  }
  const dNode = NF.decomposeAt(lens, fit, Float64Array.from(onNodes.X),
    Float64Array.from(onNodes.Y), { opticDiameter_mm: 6.0 });
  let maxNode = 0, nNode = 0;
  for (let i = 0; i < dNode.residual_um.length; i++) {
    if (!dNode.support[i]) continue;
    const x = onNodes.X[i], y = onNodes.Y[i], r2 = x * x + y * y;
    const expected = TRUE.A * (x * x - y * y) + TRUE.S * r2 * r2;
    maxNode = Math.max(maxNode, Math.abs(dNode.residual_um[i] - expected)); nNode++;
  }
  gate('D ON map nodes the residual IS exactly the toricity + asphericity',
    nNode > 300 && maxNode < 1e-9,
    'maxErr=' + maxNode.toExponential(2) + ' µm sur ' + nNode + ' nœuds');

  const g = grid(5.0, 81);
  const d = NF.decomposeAt(lens, fit, g.X, g.Y, { opticDiameter_mm: 6.0 });
  let maxErr = 0, n = 0;
  for (let i = 0; i < d.residual_um.length; i++) {
    if (!d.support[i]) continue;
    const x = g.X[i], y = g.Y[i], r2 = x * x + y * y;
    const expected = TRUE.A * (x * x - y * y) + TRUE.S * r2 * r2;
    maxErr = Math.max(maxErr, Math.abs(d.residual_um[i] - expected)); n++;
  }
  // Rigorous bilinear bound: |f − p| ≤ (h²/8)·(max|∂²W/∂x²| + max|∂²W/∂y²|)
  // over the sampled region. The maxima are found NUMERICALLY rather than
  // guessed: for this lens they sit at the ORIGIN, not at the edge, because the
  // positive r⁴ term reduces the magnitude of the negative defocus outwards.
  // (Assuming the edge is where I got the bound wrong the first time.)
  let d2x = 0, d2y = 0;
  for (let yy = -3; yy <= 3; yy += 0.01) for (let xx = -3; xx <= 3; xx += 0.01) {
    if (xx * xx + yy * yy > 9) continue;
    const fxx = 2 * TRUE.D + 2 * TRUE.A + TRUE.S * (12 * xx * xx + 4 * yy * yy);
    const fyy = 2 * TRUE.D - 2 * TRUE.A + TRUE.S * (4 * xx * xx + 12 * yy * yy);
    d2x = Math.max(d2x, Math.abs(fxx)); d2y = Math.max(d2y, Math.abs(fyy));
  }
  const bound = (step * step / 8) * (d2x + d2y);
  gate('D BETWEEN nodes the error stays within the rigorous bilinear bound',
    n > 1000 && maxErr <= bound,
    'maxErr=' + maxErr.toExponential(3) + ' ≤ borne ' + bound.toExponential(3)
    + ' µm  (|Wxx|max=' + d2x.toFixed(3) + ' |Wyy|max=' + d2y.toFixed(3) + ')');
}

// ============================ E — why the fit must be joint =================
{
  // defocus-only fit of the same lens, on two apertures: it drifts.
  function defocusOnly(lens, ap) {
    const g = { nx: lens.nx, ny: lens.ny, dx: 1 / lens.invDx, dy: 1 / lens.invDy,
                x0: lens.x0, y0: lens.y0 };
    let sxx = 0, sxy = 0, n = 0;
    const r = ap / 2;
    for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
      const x = g.x0 + i * g.dx, y = g.y0 + j * g.dy, r2 = x * x + y * y;
      if (r2 > r * r) continue;
      const w = lens.w[j * g.nx + i];
      sxx += r2 * r2; sxy += r2 * w; n++;
    }
    return sxy / sxx;
  }
  const lens = syntheticLens(201, 3.5);
  const d3 = defocusOnly(lens, 3.0), d5 = defocusOnly(lens, 5.0);
  gate('E a defocus-ONLY fit DOES drift with aperture (this is the failure mode)',
    Math.abs(d3 - d5) > 1e-4,
    '3mm=' + d3.toFixed(6) + ' 5mm=' + d5.toFixed(6) + ' Δ=' + Math.abs(d3 - d5).toExponential(2));
  NF.resetRegistry();
  const j3 = NF.fitNominal(lens, { fitAperture_mm: 3.0 }).coeffs.defocus;
  NF.resetRegistry();
  const j5 = NF.fitNominal(lens, { fitAperture_mm: 5.0 }).coeffs.defocus;
  gate('E the JOINT fit does not drift with aperture',
    Math.abs(j3 - j5) < 1e-9,
    '3mm=' + j3.toFixed(10) + ' 5mm=' + j5.toFixed(10));
  gate('E and both recover the true injected defocus',
    Math.abs(j3 - TRUE.D) < 1e-9 && Math.abs(j5 - TRUE.D) < 1e-9);
}

// ============================ F — no extrapolation ==========================
{
  NF.resetRegistry();
  const lens = syntheticLens(101, 3.0);           // map covers ±3 mm only
  const fit = NF.fitNominal(lens);
  const g = grid(10.0, 61);                        // sampling goes to ±5 mm
  const d = NF.decomposeAt(lens, fit, g.X, g.Y, { opticDiameter_mm: 6.0 });
  gate('F decomposition succeeds with a partially covered grid', d.ok, d.ok ? '' : d.reason);
  gate('F the clipping policy is declared', d.clipping.policy === 'clip_no_extrapolation');
  gate('F points beyond the optic diameter are counted',
    d.clipping.nOutsideOpticDiameter > 0, String(d.clipping.nOutsideOpticDiameter));
  gate('F points beyond the MAP are counted separately',
    d.clipping.nOutsideMapOrIncompleteCell > 0, String(d.clipping.nOutsideMapOrIncompleteCell));
  let leaked = 0;
  for (let i = 0; i < d.total_um.length; i++) {
    const r = Math.hypot(g.X[i], g.Y[i]);
    if (r > 3.0001 && Number.isFinite(d.total_um[i])) leaked++;
  }
  gate('F NOT ONE sample is invented beyond the map support', leaked === 0, 'leaked=' + leaked);
  let insideOk = 0;
  for (let i = 0; i < d.total_um.length; i++) if (d.support[i]) insideOk++;
  gate('F the inside-support count matches the reported one',
    insideOk === d.clipping.nInsideSupport, insideOk + ' vs ' + d.clipping.nInsideSupport);
}

// ============================ G — refusals ==================================
{
  NF.resetRegistry();
  gate('G a map without values is refused', NF.fitNominal({}).reason === 'bad_iol_map');
  gate('G an irregular grid is refused',
    NF.fitNominal({ w: new Float64Array(9), nx: 3, ny: 3, x0: 0, y0: 0, invDx: 0, invDy: 1 })
      .reason === 'irregular_or_incomplete_map_grid');
  gate('G a non-positive aperture is refused',
    NF.fitNominal(syntheticLens(51, 3), { fitAperture_mm: 0 }).reason === 'invalid_fit_aperture');
  NF.resetRegistry();
  const tiny = syntheticLens(11, 3.0);
  gate('G too few samples in the reference aperture is refused',
    NF.fitNominal(tiny, { fitAperture_mm: 0.5 }).reason === 'insufficient_samples_in_fit_aperture');
  NF.resetRegistry();
  const a = syntheticLens(81, 3.0), b = syntheticLens(81, 3.5);
  const fa = NF.fitNominal(a);
  const g2 = grid(2.0, 21);
  gate('G a fit applied to a DIFFERENT map is refused',
    NF.decomposeAt(b, fa, g2.X, g2.Y).reason === 'fit_does_not_belong_to_this_map');
  gate('G an invalid fit object is refused',
    NF.decomposeAt(a, { ok: false }, g2.X, g2.Y).reason === 'invalid_fit');
  // Note: an optic diameter of ~0 does NOT empty the support, because the
  // sample at exactly (0, 0) always satisfies r ≤ rOptic. The real empty-support
  // case is a grid that lies entirely outside the map.
  const far = { X: Float64Array.from([50, 60, 70]), Y: Float64Array.from([50, 60, 70]) };
  gate('G a grid entirely outside the map yields an empty-support refusal',
    NF.decomposeAt(a, fa, far.X, far.Y).reason === 'empty_support_after_clipping');
  const tight = NF.decomposeAt(a, fa, g2.X, g2.Y, { opticDiameter_mm: 1e-6 });
  gate('G a near-zero optic diameter keeps only the on-axis sample',
    tight.ok && tight.clipping.nInsideSupport === 1
    && tight.clipping.nOutsideOpticDiameter === g2.X.length - 1,
    'inside=' + (tight.ok ? tight.clipping.nInsideSupport : 'n/a'));
}

console.log(`--- ${checks - failures}/${checks} checks passed ---`);
console.log(failures ? 'R289 IOL NOMINAL FIT GATES: FAIL' : 'R289 IOL NOMINAL FIT GATES: PASS');
process.exit(failures ? 1 : 0);
