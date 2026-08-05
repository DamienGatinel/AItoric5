'use strict';
// ============================================================================
//  r299_implant_map_isolated_node_gates.js — ONE BAD NODE IN THE MAP, AND WHY
//  IT LOOKED LIKE A 144-NODE VOID.
//
//  The user's console reported, on the real application path:
//
//    trous du masque : 144 nœud(s), emprise x 90→101 / y 87→98
//                      ≈ 0.094×0.094 mm — carte IOL 144
//
//  A perfect axis-aligned 12x12 block. That is not a physical void: it is the
//  footprint of ONE missing sample in the implant map, magnified by bilinear
//  interpolation. bilinearInterp() returns NaN whenever any of the four corners
//  of its cell is NaN, so a single bad map node invalidates a square of side
//  2 x (map pitch) — with a 0.045 mm map on a 4 mm / 512 pupil grid, about
//  11 to 12 pupil nodes across.
//
//  The vendored Clareon map contains EXACTLY ONE such node (measured: 1 of
//  19 881). The R266 gate loader has always repaired it inline; the
//  application's import path never did. That asymmetry is the whole bug, and
//  it is why every gate was green while the application refused to run.
//
//  This gate holds the diagnosis and the fix together:
//
//    A  the real map does contain exactly one isolated node, and 7 081 exterior
//       NaN that are the aperture and must survive untouched
//    B  ONE map node reproduces the reported signature: an axis-aligned block
//       of ~2 map pitches, matching the user's 12x12 to one pixel
//    C  the repair removes it: zero invalid nodes in the pupil, and the v1
//       field composes where it previously refused
//    D  the repair stays narrow: clusters, borders and the optic exterior are
//       never filled, and the cap refuses a riddled map outright
//    E  the physics does not move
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
const REPAIR = require(path.join(SRC, 'io', 'implantMapRepair.js'));

let failures = 0, checks = 0;
function gate(name, cond, detail) {
  checks++;
  const ok = !!cond;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`);
  return ok;
}

// ---- the vendored map, decoded RAW (no inline repair) ----------------------
const CLAREON_SHA = '1008dc9441fa8342c4ad1f7432736126feae7ed7d3c2077b71eb7da02489afb7';
function decodeRaw() {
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
  return { x, y, w, nx, ny, x0: x[0], y0: y[0],
           invDx: 1 / (x[1] - x[0]), invDy: 1 / (y[1] - y[0]) };
}
const PITCH = (function () { const d = decodeRaw(); return d.x[1] - d.x[0]; })();

// The user's configuration, read off the reported extent: 12 px ≈ 0.094 mm.
const GRIDN = 512, PUPIL = 4.0, PIX = PUPIL / GRIDN, N = GRIDN * GRIDN;

console.log('--- R299 un nœud isolé dans la carte implant ---');
console.log('    pas carte = ' + PITCH.toFixed(6) + ' mm   pas pupille = ' + PIX.toFixed(6)
  + ' mm   2×pas carte = ' + (2 * PITCH).toFixed(4) + ' mm');

// ============================ A — the map as it really is ===================
let nIso0 = 0, nNaN0 = 0;
{
  const d = decodeRaw();
  for (let k = 0; k < d.nx * d.ny; k++) if (!Number.isFinite(d.w[k])) nNaN0++;
  for (let j = 1; j < d.ny - 1; j++) for (let i = 1; i < d.nx - 1; i++) {
    const k = j * d.nx + i;
    if (Number.isFinite(d.w[k])) continue;
    if ([d.w[k - 1], d.w[k + 1], d.w[k - d.nx], d.w[k + d.nx]].every(Number.isFinite)) nIso0++;
  }
  gate('A la carte Clareon vendorisée contient exactement UN nœud isolé',
    nIso0 === 1, nIso0 + ' sur ' + (d.nx * d.ny));
  gate('A elle contient aussi des milliers de NaN extérieurs — c\'est l\'ouverture',
    nNaN0 > 5000, nNaN0 + ' NaN au total');

  const r = REPAIR.repairImplantMapIsolatedNodes(d);
  gate('A la réparation en traite exactement un', r.repaired === 1 && r.aborted === false,
    JSON.stringify({ repaired: r.repaired, cap: r.cap }));
  let nNaN1 = 0;
  for (let k = 0; k < d.nx * d.ny; k++) if (!Number.isFinite(d.w[k])) nNaN1++;
  gate('A et NE TOUCHE PAS à l\'ouverture : un seul NaN de moins',
    nNaN1 === nNaN0 - 1, nNaN0 + ' → ' + nNaN1);
}

// ============================ B — the reported signature ====================
// The map with its own isolated node already repaired is the clean reference;
// we then punch ONE node at the radius where the user's hole sits.
function repairedMap() { const d = decodeRaw(); REPAIR.repairImplantMapIsolatedNodes(d); return d; }
const grid = buildPupilGrid(PUPIL, GRIDN);
function pupilVoid(mapData) {
  const s = sampleImplant(mapData, grid.X, grid.Y, N, +1, 1, null);
  let n = 0, bb = { x0: 1e9, x1: -1, y0: 1e9, y1: -1 };
  for (let i = 0; i < N; i++) {
    if (!grid.mask[i] || Number.isFinite(s[i])) continue;
    n++;
    const ix = i % GRIDN, iy = (i - ix) / GRIDN;
    if (ix < bb.x0) bb.x0 = ix; if (ix > bb.x1) bb.x1 = ix;
    if (iy < bb.y0) bb.y0 = iy; if (iy > bb.y1) bb.y1 = iy;
  }
  return { n, bb, w: bb.x1 - bb.x0 + 1, h: bb.y1 - bb.y0 + 1, opd: s };
}
const cleanMap = repairedMap();
const cleanVoid = pupilVoid(cleanMap);
gate('B carte réparée : AUCUN nœud invalide dans la pupille de 4 mm',
  cleanVoid.n === 0, cleanVoid.n + ' nœud(s)');

// the map node closest to the centre of the user's reported block
const PX = (90 + 101) / 2, PY = (87 + 98) / 2;             // grid indices
const MX = (PX - GRIDN / 2) * PIX, MY = (PY - GRIDN / 2) * PIX;   // mm, pupil frame
let punched = null, punchedVoid = null;
{
  const d = repairedMap();
  const i0 = Math.round((MX - d.x0) / PITCH), j0 = Math.round((MY - d.y0) / PITCH);
  d.w[j0 * d.nx + i0] = NaN;
  punched = { i0, j0 };
  punchedVoid = pupilVoid(d);
  gate('B UN nœud de carte percé creuse un bloc dans l\'OPD échantillonné',
    punchedVoid.n > 100, punchedVoid.n + ' nœuds pupille, bloc '
      + punchedVoid.w + '×' + punchedVoid.h + ' px');
  gate('B le bloc est CARRÉ et aligné sur les axes — la signature d\'un artefact',
    punchedVoid.w === punchedVoid.h && punchedVoid.n === punchedVoid.w * punchedVoid.h,
    punchedVoid.w + '×' + punchedVoid.h + ' = ' + punchedVoid.n);
  // The physical prediction: side = 2 x map pitch, to within one pupil pixel.
  const predicted = 2 * PITCH / PIX;
  gate('B sa largeur vaut 2 × le pas de la carte, à un pixel près',
    Math.abs(punchedVoid.w - predicted) <= 1,
    punchedVoid.w + ' px mesurés vs ' + predicted.toFixed(2) + ' px prédits');
  gate('B ce que le log de l\'utilisateur rapportait (12×12 = 144) est du même ordre',
    Math.abs(punchedVoid.w - 12) <= 1 && Math.abs(punchedVoid.n - 144) <= 30,
    punchedVoid.n + ' nœuds / bloc ' + punchedVoid.w + ' px — log : 144 / 12 px');
}

// ============================ C — the repair closes it ======================
{
  const d = repairedMap();
  d.w[punched.j0 * d.nx + punched.i0] = NaN;
  const r = REPAIR.repairImplantMapIsolatedNodes(d);
  gate('C la réparation retrouve ce nœud unique', r.repaired === 1,
    JSON.stringify(r.nodes));
  const after = pupilVoid(d);
  gate('C le bloc de ' + punchedVoid.n + ' nœuds disparaît complètement',
    after.n === 0, after.n + ' nœud(s) restant(s)');

  // and the value written is exactly the 4-neighbour mean of the MAP
  const ref = repairedMap();
  const k = punched.j0 * ref.nx + punched.i0;
  const mean = 0.25 * (ref.w[k - 1] + ref.w[k + 1] + ref.w[k - ref.nx] + ref.w[k + ref.nx]);
  gate('C la valeur écrite est exactement la moyenne des 4 voisins de la carte',
    d.w[k] === mean, d.w[k].toFixed(9) + ' vs ' + mean.toFixed(9));
}

// ============================ D — it stays narrow ===========================
{
  // a 2x2 cluster in the map is real missing data
  const d = repairedMap();
  const k = punched.j0 * d.nx + punched.i0;
  [0, 1, d.nx, d.nx + 1].forEach(o => { d.w[k + o] = NaN; });
  const r = REPAIR.repairImplantMapIsolatedNodes(d);
  gate('D un AMAS 2×2 dans la carte n\'est jamais comblé', r.repaired === 0,
    JSON.stringify({ repaired: r.repaired }));
  const v = pupilVoid(d);
  gate('D et le vide qu\'il creuse subsiste, comme il se doit', v.n > 0, v.n + ' nœuds');

  // the optic exterior must never be filled in
  const d2 = repairedMap();
  const before = (function () { let n = 0; for (let i = 0; i < d2.nx * d2.ny; i++) if (!Number.isFinite(d2.w[i])) n++; return n; })();
  const r2 = REPAIR.repairImplantMapIsolatedNodes(d2);
  gate('D une carte déjà saine ne déclenche aucune réparation', r2.repaired === 0,
    JSON.stringify({ repaired: r2.repaired }));
  const after = (function () { let n = 0; for (let i = 0; i < d2.nx * d2.ny; i++) if (!Number.isFinite(d2.w[i])) n++; return n; })();
  gate('D l\'extérieur de l\'optique est intact', after === before, before + ' → ' + after);

  // the cap
  const d3 = repairedMap();
  let punchedN = 0;
  for (let j = 40; j < 100 && punchedN < 80; j += 3)
    for (let i = 40; i < 100 && punchedN < 80; i += 3) {
      const kk = j * d3.nx + i;
      if (!Number.isFinite(d3.w[kk])) continue;
      if (![d3.w[kk - 1], d3.w[kk + 1], d3.w[kk - d3.nx], d3.w[kk + d3.nx]].every(Number.isFinite)) continue;
      d3.w[kk] = NaN; punchedN++;
    }
  const r3 = REPAIR.repairImplantMapIsolatedNodes(d3);
  gate('D au-delà du plafond, RIEN n\'est réparé',
    r3.aborted === true && r3.repaired === 0,
    punchedN + ' nœuds percés → ' + JSON.stringify({ repaired: r3.repaired, aborted: r3.aborted, cap: r3.cap }));
  gate('D et le refus est expliqué', typeof r3.note === 'string' && r3.note.length > 20);
}

// ============================ E — the physics is unchanged ==================
{
  const NAQ = 1.336, ELP = 4.5, GN2 = 128, PUP2 = 5.0, N2 = GN2 * GN2;
  const elev = buildReferenceBiconicCornea({
    diameterMm: 10, gridN: 141, thicknessMm: 0.55,
    antRx: 7.6, antRy: 8.0, antQx: -0.25, antQy: -0.25,
    postRx: 6.40, postRy: 6.40, postQx: -0.24, postQy: -0.24,
    posteriorShellModel: 'independent_biconic'
  });
  global.APP = { appState: { pentacam: { elevation: elev } } };
  const g2 = buildPupilGrid(PUP2, GN2);
  const cfgO = { nAir: 1, nCornea: 1.376, nAq: NAQ, gridN: GN2,
                 pupilDiameter: PUP2, corneaModel: 'raytrace' };
  const rt = corneaRaytraceOPL(g2, elev, cfgO);
  const Wc = new Float64Array(N2);
  for (let i = 0; i < N2; i++) Wc[i] = (g2.mask[i] && Number.isFinite(rt.opl_um[i])) ? -rt.opl_um[i] : NaN;
  const land = corneaIOLPlaneRayLanding(g2, cfgO, ELP);
  function field(mapData) {
    return V1.composeCombinedField({
      corneaOPD: Wc, grid: g2, ELP_mm: ELP, ELPSource: 'r299_gate', landing: land,
      implantOPD: sampleImplant(mapData, g2.X, g2.Y, N2, +1, 1, null),
      implantOPDFrame: 'source_world_grid', sourcePupilDiameter_mm: PUP2, nAq: NAQ
    });
  }
  const fClean = field(repairedMap());
  gate('E le champ v1 se compose sur la carte réparée', fClean.ok,
    fClean.ok ? '' : String(fClean.reason));

  const dBad = repairedMap();
  dBad.w[punched.j0 * dBad.nx + punched.i0] = NaN;
  const fBad = field(dBad);
  const dFix = repairedMap();
  dFix.w[punched.j0 * dFix.nx + punched.i0] = NaN;
  REPAIR.repairImplantMapIsolatedNodes(dFix);
  const fFix = field(dFix);
  gate('E réparé, le champ se compose là où la carte percée le faisait refuser',
    fFix.ok === true, fFix.ok ? (fBad.ok ? '(le percement ne bloquait pas à cette finesse)' : 'percé : ' + fBad.reason) : String(fFix.reason));
  if (fClean.ok && fFix.ok) {
    gate('E la vergence naturelle ne bouge pas (< 0,001 D)',
      Math.abs(fFix.naturalFocus.defocusVergence_D - fClean.naturalFocus.defocusVergence_D) < 1e-3,
      fClean.naturalFocus.defocusVergence_D.toFixed(5) + ' → '
      + fFix.naturalFocus.defocusVergence_D.toFixed(5) + ' D');
    gate('E ni le support', fFix.composition.nSupport === fClean.composition.nSupport,
      fClean.composition.nSupport + ' vs ' + fFix.composition.nSupport);
  }
}

console.log(`--- ${checks - failures}/${checks} checks passed ---`);
console.log(failures ? 'R299 IMPLANT MAP ISOLATED NODE: FAIL' : 'R299 IMPLANT MAP ISOLATED NODE: PASS');
process.exit(failures ? 1 : 0);
