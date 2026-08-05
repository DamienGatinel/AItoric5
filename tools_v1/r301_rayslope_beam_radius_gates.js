'use strict';
// ============================================================================
//  r301_rayslope_beam_radius_gates.js — RAY-SLOPE FULL NEVER PROPAGATED FROM
//  THE APPLICATION, AND IT SAID NOTHING.
//
//  Two grid builders coexist and name the corneal beam radius differently:
//
//    the Toric Optimizer's builder   →  grid.R_mm = pupil_mm / 2
//    the application's buildPupilGrid →  grid.pupilRadiusMm
//
//  propagateCorneaOPDFull() read grid.R_mm. On the application's grid that is
//  undefined, so _computeRiolMmParaxial returned NaN, the IOL-plane mask could
//  not be built, and simulateResidualCase fell back to the UNPROPAGATED cornea
//  while the selector still read "Ray-slope full". Curves appeared, looked
//  plausible, and contained no propagation at all.
//
//  It also corrects my own first diagnosis. I blamed a missing mean K. The log
//  disproved it: _computeRiolMmParaxial DEGRADES when K is absent — it returns
//  R_corneal — so a missing K can never produce NaN. Only an unresolved radius
//  can. Section C pins that behaviour down so the wrong explanation cannot be
//  offered again.
//
//    A  on the APPLICATION's grid, propagation now returns a usable mask
//    B  on the Toric Optimizer's grid, the result is BIT-IDENTICAL (no drift)
//    C  a missing mean K does NOT break the mask — it only zeroes the shrinkage
//    D  the resolved radius is exact and its source is declared
//    E  a grid carrying neither field still resolves, from the mask extent
//    F  the shrinkage is physically right: R_iol = R_cornea·(1 − E·K/n)
//
//  Exit != 0 on any failure.
// ============================================================================
const fs = require('fs'), path = require('path'), vm = require('vm');
global.window = global; global.self = global;
const ROOT = path.resolve(__dirname, '..'), SRC = path.join(ROOT, 'src');
function load(f) { vm.runInThisContext(fs.readFileSync(f, 'utf8'), { filename: f }); }
['core/math.js', 'core/utils.js', 'core/iolPose.js', 'core/toric.js', 'core/cornea.js',
 'core/optics.js', 'core/fft.js', 'core/psfMtf.js'].forEach(f => load(path.join(SRC, f)));
load(path.join(SRC, 'analysis', 'toricOptimizer.js'));
const TO = global.toricOptimizer || (global.window && global.window.toricOptimizer);

let failures = 0, checks = 0;
function gate(name, cond, detail) {
  checks++;
  const ok = !!cond;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`);
  return ok;
}

const PUPIL = 4.0, GRIDN = 128, N = GRIDN * GRIDN, ELP = 4.5, NAQ = 1.336;
const K_FLAT = 43.0, K_STEEP = 45.0, K_MEAN = 0.5 * (K_FLAT + K_STEEP);

console.log('--- R301 rayon du faisceau cornéen, quel que soit le nom du champ ---');

gate('0 propagateCorneaOPDFull est exposée',
  TO && typeof TO.propagateCorneaOPDFull === 'function');
if (!TO || typeof TO.propagateCorneaOPDFull !== 'function') process.exit(2);

// the corneal OPD the application actually produces
const elev = buildReferenceBiconicCornea({
  diameterMm: 10, gridN: 141, thicknessMm: 0.55,
  antRx: 7.6, antRy: 8.0, antQx: -0.25, antQy: -0.25,
  postRx: 6.40, postRy: 6.40, postQx: -0.24, postQy: -0.24,
  posteriorShellModel: 'independent_biconic'
});
global.APP = { appState: { pentacam: { elevation: elev } } };
const appGrid = buildPupilGrid(PUPIL, GRIDN);
const cfgO = { nAir: 1, nCornea: 1.376, nAq: NAQ, gridN: GRIDN,
               pupilDiameter: PUPIL, corneaModel: 'raytrace' };
const rt = corneaRaytraceOPL(appGrid, elev, cfgO);
const corneaOPD = new Float64Array(N);
for (let i = 0; i < N; i++)
  corneaOPD[i] = (appGrid.mask[i] && Number.isFinite(rt.opl_um[i])) ? rt.opl_um[i] : NaN;

const BIO = { K_flat_D: K_FLAT, K_steep_D: K_STEEP };
function propagate(grid, bio) {
  return TO.propagateCorneaOPDFull(corneaOPD, grid, ELP,
    { biometry: bio || {}, mediumRefractiveIndex: NAQ });
}

// ===================== A — the application's grid ===========================
{
  gate('A la grille de l\'application ne porte PAS R_mm (c\'est le défaut d\'origine)',
    appGrid.R_mm === undefined && Number.isFinite(appGrid.pupilRadiusMm),
    'R_mm=' + appGrid.R_mm + ' · pupilRadiusMm=' + appGrid.pupilRadiusMm);

  const r = propagate(appGrid, BIO);
  gate('A la propagation renvoie un OPD', !!(r && r.opd));
  gate('A ET un masque — c\'est ce qui manquait, et qui supprimait toute la propagation',
    !!(r && r.mask), r && r.mask ? 'masque présent' : 'MASQUE NUL');
  gate('A simulateResidualCase accepterait ce résultat (opd && mask)',
    !!(r && r.opd && r.mask));
  let nMask = 0;
  if (r && r.mask) for (let i = 0; i < N; i++) if (r.mask[i]) nMask++;
  gate('A le masque couvre une part utile de la pupille',
    nMask > 0.4 * N * Math.PI / 4 && nMask < N,
    nMask + ' nœuds');
}

// ===================== B — the Toric Optimizer's grid is untouched ==========
{
  // exactly the shape the Toric Optimizer builds: R_mm declared
  const toGrid = Object.assign({}, appGrid, { R_mm: PUPIL / 2 });
  delete toGrid.pupilRadiusMm;                    // only R_mm, as in that path
  const rTO = propagate(toGrid, BIO);
  const rApp = propagate(appGrid, BIO);
  gate('B la grille « Toric Optimizer » propage toujours', !!(rTO && rTO.opd && rTO.mask));
  gate('B R_corneal vient bien de grid.R_mm sur ce chemin',
    rTO.R_corneal_source === 'grid.R_mm', String(rTO.R_corneal_source));
  gate('B et les deux chemins donnent EXACTEMENT le même R_iol',
    rTO.R_iol_mm === rApp.R_iol_mm,
    rTO.R_iol_mm + ' vs ' + rApp.R_iol_mm);
  let maxAbs = 0, sameMask = true;
  for (let i = 0; i < N; i++) {
    if (!!rTO.mask[i] !== !!rApp.mask[i]) { sameMask = false; break; }
    if (!rTO.mask[i]) continue;
    const a = rTO.opd[i], b = rApp.opd[i];
    if (Number.isFinite(a) && Number.isFinite(b)) maxAbs = Math.max(maxAbs, Math.abs(a - b));
  }
  gate('B masque identique', sameMask);
  gate('B champ BIT-IDENTIQUE — aucune dérive introduite sur le chemin historique',
    sameMask && maxAbs === 0, 'écart max = ' + maxAbs + ' µm');
}

// ===================== C — a missing K is NOT the cause =====================
{
  const noK = propagate(appGrid, {});
  gate('C sans K moyen, le masque existe TOUJOURS — mon premier diagnostic était faux',
    !!(noK && noK.mask), noK && noK.mask ? 'masque présent' : 'masque nul');
  gate('C R_iol se replie alors sur R_cornéen (dégradation, pas échec)',
    Number.isFinite(noK.R_iol_mm)
    && Math.abs(noK.R_iol_mm - PUPIL / 2) < 1e-12,
    noK.R_iol_mm + ' vs R_cornéen ' + (PUPIL / 2));
  gate('C et le rétrécissement annoncé est nul, ce qui est honnête',
    Math.abs(noK.shrinkage_pct) < 1e-9, noK.shrinkage_pct + ' %');
  gate('C avec K, le rétrécissement est réel',
    propagate(appGrid, BIO).shrinkage_pct > 5,
    propagate(appGrid, BIO).shrinkage_pct.toFixed(2) + ' %');
}

// ===================== D / E — the radius and its provenance ================
{
  const r = propagate(appGrid, BIO);
  gate('D le rayon résolu est exact, pas discrétisé',
    r.R_corneal_mm === PUPIL / 2, r.R_corneal_mm + ' mm');
  gate('D et sa source est déclarée',
    r.R_corneal_source === 'grid.pupilRadiusMm', String(r.R_corneal_source));

  // a grid carrying neither name: the mask extent is the last resort
  const bare = { X: appGrid.X, Y: appGrid.Y, mask: appGrid.mask, gridN: GRIDN };
  const rb = propagate(bare, BIO);
  gate('E une grille sans aucun des deux champs propage quand même',
    !!(rb && rb.opd && rb.mask), rb && rb.mask ? '' : 'masque nul');
  gate('E via l\'étendue mesurée du masque, déclarée comme telle',
    rb.R_corneal_source === 'measured_mask_extent', String(rb.R_corneal_source));
  gate('E et cette mesure approche le rayon vrai à un pas de grille près',
    Math.abs(rb.R_corneal_mm - PUPIL / 2) <= PUPIL / GRIDN,
    rb.R_corneal_mm.toFixed(5) + ' vs ' + (PUPIL / 2) + ' mm');
}

// ===================== F — the shrinkage is the paraxial one ================
{
  const r = propagate(appGrid, BIO);
  const expected = (PUPIL / 2) * (1 - (ELP * 1e-3) * K_MEAN / NAQ);
  gate('F R_iol = R_cornéen · (1 − E·K̄/n), à 1e-12 près',
    Math.abs(r.R_iol_mm - expected) < 1e-12,
    r.R_iol_mm.toFixed(9) + ' vs ' + expected.toFixed(9) + ' mm');
  const expPct = 100 * (PUPIL / 2 - expected) / (PUPIL / 2);
  gate('F le rétrécissement annoncé correspond',
    Math.abs(r.shrinkage_pct - expPct) < 1e-9,
    r.shrinkage_pct.toFixed(4) + ' % vs ' + expPct.toFixed(4) + ' %');
  gate('F ordre de grandeur physique attendu (~15 % à E=4,5 mm, K̄=44 D)',
    r.shrinkage_pct > 10 && r.shrinkage_pct < 20, r.shrinkage_pct.toFixed(2) + ' %');
}

console.log(`--- ${checks - failures}/${checks} checks passed ---`);
console.log(failures ? 'R301 RAYSLOPE BEAM RADIUS: FAIL' : 'R301 RAYSLOPE BEAM RADIUS: PASS');
process.exit(failures ? 1 : 0);
