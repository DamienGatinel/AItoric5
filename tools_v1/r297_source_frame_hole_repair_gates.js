'use strict';
// ============================================================================
//  r297_source_frame_hole_repair_gates.js — repair the artefact WHERE IT IS ONE
//  NODE, and nowhere else.
//
//  R296 repaired isolated holes in the COMBINED field, in the target frame.
//  That was not enough, and the reason is structural rather than accidental:
//
//    _sampleWorld invalidates an output node as soon as ANY of its four
//    bilinear corners is NaN. One missing sample in the posed implant map
//    therefore poisons up to FOUR target nodes — a 2x2 cluster — which the
//    narrow target-frame repair refuses to bridge, and rightly so.
//
//  So the application kept being refused with fail_closed_mask_interior_holes_1
//  for what was a single missing sample. The repair belongs upstream, in the
//  map's own frame, before resampling — exactly what the R266 Clareon loader
//  already does on the vendored map.
//
//  This gate proves the upstream repair is a strict improvement and not a
//  loosening:
//
//    A  a single SOURCE-frame hole now composes, counted as an UPSTREAM repair
//    B  the result is BIT-IDENTICAL to feeding a map repaired by hand
//    C  the target-frame repair is NOT widened: it still reports zero, and a
//       real 2x2 cluster in the source map is still refused
//    D  a source hole on the map's edge is never filled
//    E  the cap applies upstream too, and is reported
//    F  the physics does not move: cylinder and natural vergence unchanged
//    G  when a hole DOES survive both repairs, the refusal now says what it is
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

// The posed implant map exactly as the application produces it, then punched.
// The APPLICATION declares this map in the SOURCE frame (simulation.js:
// implantOPDFrame: 'source_world_grid'), so this is the real path.
function makeImplant(holeIdx) {
  const iol = sampleImplant(IOLDATA, base.grid.X, base.grid.Y, N, +1, 1, null);
  (holeIdx || []).forEach(k => { iol[k] = NaN; });
  return iol;
}
function composeWith(iol, opts, frame) {
  return V1.composeCombinedField(Object.assign({
    corneaOPD: base.W, grid: base.grid, ELP_mm: ELP, ELPSource: 'r297_gate',
    landing: base.land, implantOPD: iol,
    implantOPDFrame: frame || 'source_world_grid',
    sourcePupilDiameter_mm: PUPIL, nAq: NAQ
  }, opts || {}));
}
function compose(holeIdx, opts, frame) { return composeWith(makeImplant(holeIdx), opts, frame); }
const CENTRE = (GRIDN / 2) * GRIDN + (GRIDN / 2);

console.log('--- R297 réparation en repère SOURCE, avant rééchantillonnage ---');

// ================== A — a single source hole now composes ===================
const clean = compose([]);
gate('A un champ sans trou se compose (repère source)', clean.ok, clean.ok ? '' : clean.reason);
gate('A et ne déclare aucune réparation amont',
  clean.ok && clean.posedInputRepair && clean.posedInputRepair.implant === 0
  && clean.posedInputRepair.aborted === false,
  clean.ok ? JSON.stringify(clean.posedInputRepair) : '');

const one = compose([CENTRE]);
gate('A UN trou dans la carte SOURCE ne refuse plus tout le run', one.ok,
  one.ok ? '' : String(one.reason));
gate('A il est compté comme réparation AMONT, sur la carte implant',
  one.ok && one.posedInputRepair.implant === 1 && one.posedInputRepair.toric === 0
  && one.posedInputRepair.aborted === false,
  one.ok ? JSON.stringify(one.posedInputRepair) : '');
gate('A la topologie du champ combiné est saine',
  one.ok && one.composition.topology.components === 1 && one.composition.topology.holes === 0);
gate('A le support a exactement la taille du champ sans trou',
  one.ok && clean.ok && one.composition.nSupport === clean.composition.nSupport,
  one.ok && clean.ok ? one.composition.nSupport + ' vs ' + clean.composition.nSupport : '');

// ================== B — identical to a hand-repaired map ====================
// The strongest statement available: the repair is not "close enough", it is
// the same computation as if the map had never had the hole filled in by us —
// it writes the 4-neighbour mean of the SOURCE map and changes nothing else.
{
  const byHand = makeImplant([CENTRE]);
  byHand[CENTRE] = 0.25 * (byHand[CENTRE - 1] + byHand[CENTRE + 1]
                         + byHand[CENTRE - GRIDN] + byHand[CENTRE + GRIDN]);
  const ref = composeWith(byHand);
  gate('B la carte réparée à la main se compose', ref.ok, ref.ok ? '' : String(ref.reason));
  let maxAbs = 0, nCmp = 0, sameMask = true;
  if (ref.ok && one.ok) {
    for (let i = 0; i < N; i++) {
      if (!!ref.mask[i] !== !!one.mask[i]) { sameMask = false; break; }
      if (!ref.mask[i]) continue;
      maxAbs = Math.max(maxAbs, Math.abs(ref.W_um[i] - one.W_um[i]));
      nCmp++;
    }
  }
  gate('B le masque est identique', sameMask);
  gate('B le champ est BIT-IDENTIQUE à la carte réparée à la main',
    ref.ok && one.ok && sameMask && maxAbs === 0,
    'écart max = ' + maxAbs + ' µm sur ' + nCmp + ' nœuds');
  gate('B et donc la valeur écrite est EXACTEMENT la moyenne des 4 voisins source',
    ref.ok && one.ok && maxAbs === 0);
}

// ================== C — the downstream repair is NOT widened ================
{
  gate('C la réparation en repère cible reste à zéro (aucune double réparation)',
    one.ok && one.isolatedHoleRepair.repaired === 0,
    one.ok ? JSON.stringify(one.isolatedHoleRepair) : '');

  // A genuine 2x2 hole in the SOURCE map is real missing data, not a resampling
  // artefact. It must still be refused — upstream and downstream alike.
  const srcCluster = compose([CENTRE, CENTRE + 1, CENTRE + GRIDN, CENTRE + GRIDN + 1]);
  gate('C un AMAS 2×2 dans la carte SOURCE est toujours refusé',
    srcCluster.ok === false && /mask_interior_holes/.test(String(srcCluster.reason)),
    srcCluster.ok ? 'ACCEPTÉ — l\'amas a été comblé' : String(srcCluster.reason));
  gate('C et aucune réparation amont n\'a été tentée sur cet amas',
    !srcCluster.ok && srcCluster.posedInputRepair
    && srcCluster.posedInputRepair.implant === 0,
    !srcCluster.ok ? JSON.stringify(srcCluster.posedInputRepair) : '');
  const srcPair = compose([CENTRE, CENTRE + 1]);
  gate('C même une PAIRE adjacente en repère source est refusée',
    srcPair.ok === false, srcPair.ok ? 'ACCEPTÉE' : String(srcPair.reason));

  // Two holes far apart are each isolated: both repaired, still one run.
  const two = compose([CENTRE, CENTRE + 6 * GRIDN + 6]);
  gate('C deux trous ÉLOIGNÉS sont chacun isolés, et réparés',
    two.ok && two.posedInputRepair.implant === 2,
    two.ok ? JSON.stringify(two.posedInputRepair) : String(two.reason));
}

// ================== D — edge of the map is never filled =====================
{
  // a node inside the pupil mask but with at least one neighbour outside it
  let edgeIdx = -1;
  for (let y = 1; y < GRIDN - 1 && edgeIdx < 0; y++) {
    for (let x = 1; x < GRIDN - 1; x++) {
      const k = y * GRIDN + x;
      if (!base.grid.mask[k]) continue;
      if (base.grid.mask[k - 1] && base.grid.mask[k + 1]
          && base.grid.mask[k - GRIDN] && base.grid.mask[k + GRIDN]) continue;
      edgeIdx = k; break;
    }
  }
  gate('D un nœud de bord de pupille a été trouvé', edgeIdx >= 0, 'index=' + edgeIdx);
  if (edgeIdx >= 0) {
    // MEASURED, and it corrected my own expectation: this node IS repaired.
    // The pupil mask is not the map's data boundary — sampleImplant returns
    // valid optic values beyond the pupil, so this node's four neighbours all
    // carry data and interpolating it is legitimate. What must never happen is
    // filling a node where the MAP itself has no data on a side, which is the
    // check immediately below.
    const edge = compose([edgeIdx]);
    gate('D un nœud au bord de la PUPILLE mais entouré de données est réparé',
      edge.posedInputRepair && edge.posedInputRepair.implant === 1,
      JSON.stringify(edge.posedInputRepair));
    const iolE = makeImplant([edgeIdx]);
    let sides = 0;
    [-1, +1, -GRIDN, +GRIDN].forEach(o => { if (Number.isFinite(iolE[edgeIdx + o])) sides++; });
    gate('D — et c\'est justifié : ses 4 voisins portent bien des données',
      sides === 4, sides + '/4 voisins finis dans la carte implant');
  }
  // The real boundary rule: no data on a side ⇒ no fill. Punch the node AND one
  // of its neighbours, so the hole has a missing side: nothing is repaired.
  {
    const noSide = compose([CENTRE, CENTRE - GRIDN]);
    gate('D un trou dont un CÔTÉ manque de données n\'est jamais comblé',
      noSide.posedInputRepair.implant === 0 && noSide.ok === false,
      JSON.stringify(noSide.posedInputRepair) + ' ' + String(noSide.reason));
  }
  // The array border itself is excluded: index arithmetic must never wrap.
  {
    const iolB = makeImplant([]);
    iolB[0] = NaN; iolB[GRIDN - 1] = NaN; iolB[N - 1] = NaN;
    const border = composeWith(iolB);
    gate('D les nœuds du bord du tableau sont exclus (pas de repli d\'indices)',
      border.posedInputRepair.implant === 0,
      JSON.stringify(border.posedInputRepair));
  }
  // A node OUTSIDE the pupil mask is not a hole at all and must be ignored.
  let outIdx = -1;
  for (let k = 1; k < N - 1 && outIdx < 0; k++) if (!base.grid.mask[k]) outIdx = k;
  const out = compose([outIdx]);
  gate('D un nœud hors pupille n\'est pas un trou et n\'est pas réparé',
    out.ok && out.posedInputRepair.implant === 0,
    out.ok ? JSON.stringify(out.posedInputRepair) : String(out.reason));
}

// ================== E — the cap applies upstream ============================
{
  const many = [];
  for (let i = 0; i < 12; i++) many.push(CENTRE + i * (4 * GRIDN + 4));
  const over = compose(many);
  gate('E au-delà du plafond, la réparation amont est abandonnée',
    over.posedInputRepair && over.posedInputRepair.aborted === true
    && over.posedInputRepair.implant === 0,
    JSON.stringify(over.posedInputRepair));
  gate('E et le champ est refusé', over.ok === false,
    over.ok ? 'ACCEPTÉ' : String(over.reason));

  const raised = compose(many, { maxIsolatedHoleRepair: 32 });
  gate('E un plafond relevé explicitement répare et compte',
    raised.posedInputRepair && raised.posedInputRepair.implant > 0
    && raised.posedInputRepair.cap === 32 && raised.posedInputRepair.aborted === false,
    JSON.stringify(raised.posedInputRepair));
  const zero = compose([CENTRE], { maxIsolatedHoleRepair: 0 });
  gate('E un plafond à zéro désactive la réparation amont (refus)',
    zero.ok === false && zero.posedInputRepair.implant === 0,
    zero.ok ? 'ACCEPTÉ' : String(zero.reason));
}

// ================== F — the physics does not move ===========================
{
  const SQRT6 = Math.sqrt(6);
  function cyl(f) {
    const M = Array.from({ length: 6 }, () => new Float64Array(7));
    let R = 0;
    for (let i = 0; i < N; i++) if (f.mask[i]) R = Math.max(R, Math.hypot(f.X[i], f.Y[i]));
    for (let i = 0; i < N; i++) {
      if (!f.mask[i] || !Number.isFinite(f.W_um[i])) continue;
      const x = f.X[i], y = f.Y[i];
      const g = [1, x, y, x * x + y * y, SQRT6 * (x * x - y * y) / (R * R), SQRT6 * (2 * x * y) / (R * R)];
      for (let r = 0; r < 6; r++) { for (let c = 0; c < 6; c++) M[r][c] += g[r] * g[c]; M[r][6] += g[r] * f.W_um[i]; }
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
  const c0 = cyl(clean), c1 = one.ok ? cyl(one) : NaN;
  gate('F réparer un nœud amont ne déplace pas le cylindre (< 0,001 D)',
    Math.abs(c1 - c0) < 1e-3, c0.toFixed(6) + ' → ' + c1.toFixed(6) + ' D');
  const d0 = clean.naturalFocus.defocusVergence_D;
  const d1 = one.ok ? one.naturalFocus.defocusVergence_D : NaN;
  gate('F ni la vergence naturelle (< 0,001 D)',
    Math.abs(d1 - d0) < 1e-3, d0.toFixed(5) + ' → ' + d1.toFixed(5) + ' D');
  gate('F le champ sans trou est inchangé par l\'ajout du code amont',
    clean.ok && clean.posedInputRepair.implant === 0 && clean.isolatedHoleRepair.repaired === 0);
}

// ================== G — a surviving hole is now DESCRIBED ===================
{
  const srcCluster = compose([CENTRE, CENTRE + 1, CENTRE + GRIDN, CENTRE + GRIDN + 1]);
  const d = srcCluster.holeDiagnostics;
  gate('G le refus porte un diagnostic de trou', Array.isArray(d) && d.length >= 1,
    JSON.stringify(d));
  gate('G il donne la TAILLE du trou, pas seulement leur nombre',
    Array.isArray(d) && d.length >= 1 && d[0].size >= 2,
    Array.isArray(d) && d[0] ? 'taille=' + d[0].size + ' nœuds' : '');
  gate('G il ATTRIBUE le trou à l\'entrée fautive (ici la carte implant)',
    Array.isArray(d) && d[0] && d[0].cause.implant === d[0].size
    && d[0].cause.transport === 0,
    Array.isArray(d) && d[0] ? JSON.stringify(d[0].cause) : '');
  gate('G il donne l\'EMPRISE du trou, en indices et en millimètres',
    Array.isArray(d) && d[0] && d[0].bbox && d[0].extent_mm
    && d[0].bbox.x1 >= d[0].bbox.x0 && d[0].extent_mm.w > 0,
    Array.isArray(d) && d[0] ? JSON.stringify(d[0].bbox) + ' ≈ '
      + d[0].extent_mm.w.toFixed(3) + '×' + d[0].extent_mm.h.toFixed(3) + ' mm' : '');
  gate('G l\'emprise contient bien tous les nœuds du trou',
    Array.isArray(d) && d[0]
    && d[0].size <= (d[0].bbox.x1 - d[0].bbox.x0 + 1) * (d[0].bbox.y1 - d[0].bbox.y0 + 1),
    Array.isArray(d) && d[0] ? d[0].size + ' ≤ '
      + (d[0].bbox.x1 - d[0].bbox.x0 + 1) * (d[0].bbox.y1 - d[0].bbox.y0 + 1) : '');
  gate('G il localise le trou sur la grille',
    Array.isArray(d) && d[0] && Number.isFinite(d[0].firstNode.ix)
    && Number.isFinite(d[0].firstNode.iy),
    Array.isArray(d) && d[0] ? JSON.stringify(d[0].firstNode) : '');
  gate('G et le compte de trous de la raison correspond au diagnostic',
    /interior_holes_(\d+)$/.test(String(srcCluster.reason))
    && Number(String(srcCluster.reason).match(/(\d+)$/)[1]) === d.length,
    String(srcCluster.reason) + ' vs ' + d.length + ' composante(s)');
}

console.log(`--- ${checks - failures}/${checks} checks passed ---`);
console.log(failures ? 'R297 SOURCE FRAME HOLE REPAIR: FAIL' : 'R297 SOURCE FRAME HOLE REPAIR: PASS');
process.exit(failures ? 1 : 0);
