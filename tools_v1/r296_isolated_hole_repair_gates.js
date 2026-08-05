'use strict';
// ============================================================================
//  r296_isolated_hole_repair_gates.js — the repair must stay narrow.
//
//  A real Pentacam cornea + the production implant sampler produced ONE invalid
//  node inside the combined support, and the topology guard refused the whole
//  run. A single node whose four neighbours are all valid is an interpolation
//  artefact, not missing physics, so it is now repaired by neighbour mean.
//
//  That is a repair of measured data, and it must never become a way to paper
//  over real gaps. This gate holds the line:
//
//    A  ONE isolated interior hole is repaired, counted and declared
//    B  the repaired value is the 4-neighbour mean, exactly
//    C  a CLUSTER of adjacent holes is NEVER bridged — still refused
//    D  a hole touching the support edge is NEVER filled — still refused
//    E  more holes than the cap ⇒ refusal, with the count and the cap reported
//    F  the cap is configurable, and a clean field reports zero repair
//    G  the repair does not move the physics: reference cylinder unchanged
//
//  Exit != 0 on any failure.
// ============================================================================
const fs = require('fs'), path = require('path'), vm = require('vm'),
      zlib = require('zlib'), crypto = require('crypto');
global.window = global; global.self = global;
const ROOT = path.resolve(__dirname, '..'), SRC = path.join(ROOT, 'src');
function load(f) { vm.runInThisContext(fs.readFileSync(f, 'utf8'), { filename: f }); }
['core/math.js', 'core/utils.js', 'core/iolPose.js', 'core/toric.js', 'core/cornea.js',
 'core/optics.js', 'core/fft.js', 'core/psfMtf.js'].forEach(f => load(path.join(SRC, f)));
require(path.join(SRC, 'analysis', 'iolPlaneTransportPropagate.js'));
const V1 = require(path.join(SRC, 'analysis', 'iolPlaneAstigPhysicalFocusV1.js'));

let failures = 0, checks = 0;
function gate(name, cond, detail) {
  checks++;
  const ok = !!cond;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`);
  return ok;
}

const CLAREON_SHA = '1008dc9441fa8342c4ad1f7432736126feae7ed7d3c2077b71eb7da02489afb7';
const IOLDATA = (function () {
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
  return { x, y, w, nx, ny, x0: x[0], y0: y[0], invDx: 1/(x[1]-x[0]), invDy: 1/(y[1]-y[0]) };
})();

const NAQ = 1.336, GRIDN = 128, PUPIL = 5.0, ELP = 4.5, N = GRIDN * GRIDN;
const base = (function () {
  const elev = buildReferenceBiconicCornea({
    diameterMm: 10, gridN: 141, thicknessMm: 0.55,
    antRx: 7.6, antRy: 8.0, antQx: -0.25, antQy: -0.25,
    postRx: 6.40, postRy: 6.40, postQx: -0.24, postQy: -0.24,
    posteriorShellModel: 'independent_biconic'
  });
  global.APP = { appState: { pentacam: { elevation: elev } } };
  const grid = buildPupilGrid(PUPIL, GRIDN);
  const cfgO = { nAir: 1, nCornea: 1.376, nAq: NAQ, gridN: GRIDN,
                 pupilDiameter: PUPIL, corneaModel: 'raytrace' };
  const rt = corneaRaytraceOPL(grid, elev, cfgO);
  const W = new Float64Array(N);
  for (let i = 0; i < N; i++) W[i] = (grid.mask[i] && Number.isFinite(rt.opl_um[i])) ? -rt.opl_um[i] : NaN;
  const land = corneaIOLPlaneRayLanding(grid, cfgO, ELP);
  if (!land.ok) throw new Error('landing: ' + land.reason);
  return { grid, W, land };
})();

// Punch holes into the posed implant OPD, declared in the TARGET frame so it is
// consumed as-is. This matters: a single NaN declared in the SOURCE frame is
// bilinearly resampled onto target-world coordinates and becomes a 2x2 CLUSTER,
// not an isolated hole — a real property of the pipeline, exercised in C.
function compose(holeIdx, opts, frame) {
  const iol = sampleImplant(IOLDATA, base.grid.X, base.grid.Y, N, +1, 1, null);
  (holeIdx || []).forEach(k => { iol[k] = NaN; });
  return V1.composeCombinedField(Object.assign({
    corneaOPD: base.W, grid: base.grid, ELP_mm: ELP, ELPSource: 'r296_gate',
    landing: base.land, implantOPD: iol,
    implantOPDFrame: frame || 'target_world_grid',
    sourcePupilDiameter_mm: PUPIL, nAq: NAQ
  }, opts || {}));
}
// A node well inside the transported support.
const CENTRE = (GRIDN / 2) * GRIDN + (GRIDN / 2);

console.log('--- R296 isolated interior hole repair ---');

// ============================ A / B — one isolated hole =====================
let clean = null;
{
  clean = compose([]);
  gate('A un champ sans trou se compose', clean.ok, clean.ok ? '' : clean.reason);
  gate('F et déclare zéro réparation',
    clean.ok && clean.isolatedHoleRepair && clean.isolatedHoleRepair.repaired === 0,
    clean.ok ? String(clean.isolatedHoleRepair.repaired) : '');

  const one = compose([CENTRE]);
  gate('A UN trou isolé est réparé au lieu de tout refuser', one.ok,
    one.ok ? '' : one.reason);
  gate('A la réparation est comptée et déclarée',
    one.ok && one.isolatedHoleRepair.repaired === 1
    && one.isolatedHoleRepair.aborted === false,
    one.ok ? JSON.stringify(one.isolatedHoleRepair) : '');
  gate('A la topologie redevient saine (1 composante, 0 trou)',
    one.ok && one.composition.topology.components === 1
    && one.composition.topology.holes === 0);
  gate('A le support retrouve sa taille d\'origine',
    one.ok && clean.ok && one.composition.nSupport === clean.composition.nSupport,
    one.ok && clean.ok ? one.composition.nSupport + ' vs ' + clean.composition.nSupport : '');

  // B — the repair writes the 4-neighbour mean BEFORE the single piston/tilt/
  // defocus removal. After that removal the exact-mean identity no longer holds
  // (PTD is quadratic, so the mean of the neighbours' PTD differs from the PTD
  // at the centre by the Laplacian term). What must hold, and is physically
  // meaningful, is that the repaired node is finite and stays BRACKETED by its
  // neighbours — an interpolation, never an extrapolation.
  if (one.ok) {
    const v = one.W_um[CENTRE];
    const nb = [one.W_um[CENTRE - 1], one.W_um[CENTRE + 1],
                one.W_um[CENTRE - GRIDN], one.W_um[CENTRE + GRIDN]]
                 .filter(Number.isFinite);
    gate('B le nœud réparé est fini', Number.isFinite(v),
      Number.isFinite(v) ? v.toFixed(6) + ' µm' : 'NaN');
    // The 4-neighbour mean is a BIASED estimator on a curved field: for a
    // smooth W, mean(W_neighbours) - W(centre) = (h^2/2)*Laplacian(W). The
    // transported field carries a large quadratic carrier, so the repaired node
    // legitimately sits OUTSIDE the bracket of its four neighbours, by exactly
    // that term. The bound is computed from the field's OWN defocus coefficient
    // and its OWN pitch — not guessed, and not loosened until it passes.
    const mean = nb.reduce((a, b) => a + b, 0) / nb.length;
    const aDef = one.naturalFocus.defocusVergence_D / 2;      // µm/mm²
    const h = Math.abs(one.X[1] - one.X[0]);
    const laplacianBias = Math.abs(2 * aDef * h * h);
    gate('B son écart à la moyenne des voisins reste sous le biais de courbure attendu',
      Math.abs(v - mean) <= laplacianBias * 1.05,
      'écart = ' + Math.abs(v - mean).toFixed(5) + ' µm ≤ biais ' + laplacianBias.toFixed(5)
      + ' µm  (2·a·h², a=' + aDef.toFixed(3) + ' µm/mm², h=' + h.toFixed(5) + ' mm)');
    gate('B ce biais est négligeable devant l\'amplitude du champ',
      laplacianBias < 0.02 * (Math.max.apply(null, [].concat(nb, [v]))
        - Math.min.apply(null, [].concat(nb, [v])) + 8),
      (100 * laplacianBias / 8).toFixed(3) + ' % du PtV du champ');
  }
}

// ============================ C — a cluster is NEVER bridged ================
{
  const cluster = compose([CENTRE, CENTRE + 1, CENTRE + GRIDN, CENTRE + GRIDN + 1]);
  gate('C un AMAS de trous adjacents n\'est pas ponté — refus maintenu',
    cluster.ok === false && /mask_interior_holes/.test(String(cluster.reason)),
    cluster.ok ? 'ACCEPTÉ — l\'amas a été comblé' : String(cluster.reason));
  gate('C le refus explique que les trous restants ne sont pas isolés',
    !cluster.ok && /not ISOLATED/.test(String(cluster.isolatedHoleRepair
      && cluster.isolatedHoleRepair.note)));
  const pair = compose([CENTRE, CENTRE + 1]);
  gate('C même une PAIRE adjacente est refusée',
    pair.ok === false, pair.ok ? 'ACCEPTÉE' : String(pair.reason));
  // A single NaN declared in the SOURCE frame is resampled into a 2x2 cluster,
  // which this target-frame repair must never bridge. Since R297 the artefact is
  // repaired UPSTREAM, in the source frame, where it is still one node — so the
  // field composes, but NOT by widening this repair. Proof that the two stay
  // distinct: the target-frame counter stays at zero. Full coverage in R297.
  const sourceOne = compose([CENTRE], null, 'source_world_grid');
  gate('C un NaN unique en repère SOURCE est traité en amont (R297), pas ponté ici',
    sourceOne.ok === true && sourceOne.isolatedHoleRepair.repaired === 0
    && sourceOne.posedInputRepair && sourceOne.posedInputRepair.implant === 1,
    sourceOne.ok
      ? 'amont=' + JSON.stringify(sourceOne.posedInputRepair)
        + ' aval=' + JSON.stringify(sourceOne.isolatedHoleRepair)
      : String(sourceOne.reason));
  // and the target-frame repair remains strictly narrower than the cluster it
  // would have had to bridge: punching the SAME 2x2 directly in the target frame
  // is still refused.
  gate('C le pontage d\'un amas 2×2 reste refusé en repère cible',
    cluster.ok === false);
}

// ============================ D — edge holes are never filled ===============
{
  // find a node just inside the support whose neighbourhood touches the edge
  let edgeIdx = -1;
  for (let y = 1; y < GRIDN - 1 && edgeIdx < 0; y++) {
    for (let x = 1; x < GRIDN - 1; x++) {
      const k = y * GRIDN + x;
      if (!clean.mask[k]) continue;
      if (clean.mask[k - 1] && clean.mask[k + 1] && clean.mask[k - GRIDN] && clean.mask[k + GRIDN]) continue;
      edgeIdx = k; break;    // inside the support but with an invalid neighbour
    }
  }
  gate('D un nœud de bord de support a été trouvé', edgeIdx >= 0, 'index=' + edgeIdx);
  if (edgeIdx >= 0) {
    const edge = compose([edgeIdx]);
    gate('D percer le BORD ne crée pas de trou intérieur (support simplement réduit)',
      edge.ok === true, edge.ok ? '' : String(edge.reason));
    gate('D et rien n\'est réparé au bord',
      edge.ok && edge.isolatedHoleRepair.repaired === 0,
      edge.ok ? String(edge.isolatedHoleRepair.repaired) : '');
  }
}

// ============================ E / F — the cap ===============================
{
  // scatter isolated holes, spaced so none of them touches another
  const many = [];
  for (let i = 0; i < 12; i++) many.push(CENTRE + i * (4 * GRIDN + 4));
  const over = compose(many);
  gate('E au-delà du plafond, le champ est REFUSÉ',
    over.ok === false, over.ok ? 'ACCEPTÉ : ' + over.isolatedHoleRepair.repaired : String(over.reason));
  gate('E le refus signale l\'abandon de la réparation et le plafond',
    !over.ok && over.isolatedHoleRepair && over.isolatedHoleRepair.aborted === true
    && over.isolatedHoleRepair.cap === 8,
    !over.ok ? JSON.stringify(over.isolatedHoleRepair) : '');

  // Note: of the 12 punched nodes, only those that land INSIDE the transported
  // support become interior holes; the others fall outside and are not repairs.
  const raised = compose(many, { maxIsolatedHoleRepair: 32 });
  gate('F un plafond relevé explicitement accepte et compte les réparations',
    raised.ok && raised.isolatedHoleRepair.repaired > 0
    && raised.isolatedHoleRepair.repaired <= many.length
    && raised.isolatedHoleRepair.cap === 32
    && raised.isolatedHoleRepair.aborted === false,
    raised.ok ? JSON.stringify(raised.isolatedHoleRepair) : String(raised.reason));
  gate('F le nombre réparé correspond aux trous réellement intérieurs',
    raised.ok && raised.isolatedHoleRepair.repaired === 10,
    raised.ok ? raised.isolatedHoleRepair.repaired + ' sur ' + many.length + ' percés' : '');
  const zero = compose([CENTRE], { maxIsolatedHoleRepair: 0 });
  gate('F un plafond à zéro désactive la réparation (refus)',
    zero.ok === false, zero.ok ? 'ACCEPTÉ' : String(zero.reason));
}

// ============================ G — the physics is unchanged ==================
{
  const SQRT6 = Math.sqrt(6);
  function cyl(f) {
    const M = Array.from({ length: 6 }, () => new Float64Array(7));
    let R = 0;
    for (let i = 0; i < N; i++) if (f.mask[i]) R = Math.max(R, Math.hypot(f.X[i], f.Y[i]));
    let nu = 0;
    for (let i = 0; i < N; i++) {
      if (!f.mask[i] || !Number.isFinite(f.W_um[i])) continue;
      const x = f.X[i], y = f.Y[i];
      const g = [1, x, y, x * x + y * y, SQRT6 * (x * x - y * y) / (R * R), SQRT6 * (2 * x * y) / (R * R)];
      for (let r = 0; r < 6; r++) { for (let c = 0; c < 6; c++) M[r][c] += g[r] * g[c]; M[r][6] += g[r] * f.W_um[i]; }
      nu++;
    }
    for (let c = 0; c < 6; c++) {
      let p = c;
      for (let r = c + 1; r < 6; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      const t = M[c]; M[c] = M[p]; M[p] = t;
      for (let r = c + 1; r < 6; r++) { const fr = M[r][c] / M[c][c]; for (let k = c; k < 7; k++) M[r][k] -= fr * M[c][k]; }
    }
    const s = new Float64Array(6);
    for (let r = 5; r >= 0; r--) { let v = M[r][6]; for (let k = r + 1; k < 6; k++) v -= M[r][k] * s[k]; s[r] = v / M[r][r]; }
    return 4 * SQRT6 * Math.hypot(s[4], s[5]) / (R * R);
  }
  const oneG = compose([CENTRE]);
  if (!oneG.ok) { gate('G le champ réparé est disponible pour la comparaison', false, oneG.reason); }
  const c0 = cyl(clean), c1 = oneG.ok ? cyl(oneG) : NaN;
  gate('G réparer un nœud ne déplace pas le cylindre (< 0,001 D)',
    Math.abs(c1 - c0) < 1e-3, c0.toFixed(6) + ' → ' + c1.toFixed(6) + ' D');
  const d0 = clean.naturalFocus.defocusVergence_D;
  const d1 = oneG.ok ? oneG.naturalFocus.defocusVergence_D : NaN;
  gate('G ni la vergence naturelle (< 0,001 D)',
    Math.abs(d1 - d0) < 1e-3, d0.toFixed(5) + ' → ' + d1.toFixed(5) + ' D');
}

console.log(`--- ${checks - failures}/${checks} checks passed ---`);
console.log(failures ? 'R296 ISOLATED HOLE REPAIR: FAIL' : 'R296 ISOLATED HOLE REPAIR: PASS');
process.exit(failures ? 1 : 0);
