'use strict';
// ============================================================================
//  r275_result_snapshot_gates.js — per-result pupil-geometry snapshot.
//
//  The R274 audit closed the stale-landing hole by REFUSING unqualified data.
//  R275 supplies the qualified data: every simulated result carries its own
//  pupil-geometry snapshot, computed at run time from the field that produced
//  it. These gates prove the snapshot is (a) present, (b) correct, and
//  (c) impossible to use on the wrong row.
//
//  1  the frozen field is self-describing (landings + source aperture + plane)
//  2  the snapshot measures the same beam as a direct footprint computation
//  3  the snapshot is used when it matches the annotated pupil
//  4  a snapshot from another PUPIL is refused
//  5  a snapshot from another ELP is refused
//  6  multi-pupil report: each row gets its own beam, never the neighbour's
//  7  no landing arrays are retained in the snapshot (memory contract)
//  8  legacy result without snapshot → no authoritative beam is invented
//
//  Exit ≠ 0 on any failure.
// ============================================================================
const fs = require('fs'), path = require('path'), vm = require('vm');
global.window = global; global.self = global;
const ROOT = path.resolve(__dirname, '..'), SRC = path.join(ROOT, 'src');
function load(f) { vm.runInThisContext(fs.readFileSync(path.join(SRC, f), 'utf8'), { filename: f }); }
['core/math.js','core/utils.js','core/iolPose.js','core/toric.js','core/cornea.js',
 'core/optics.js','core/pupilGeometry.js','ui/pupilAnnotation.js'].forEach(load);
require(path.join(SRC, 'analysis', 'iolPlaneTransportPropagate.js'));
const V1 = require(path.join(SRC, 'analysis', 'iolPlaneAstigPhysicalFocusV1.js'));
const PG = window.AIOLsciPupilGeometry, PA = window.AIOLsciPupilAnnotation;

let failures = 0, checks = 0;
function gate(name, cond, detail) {
  checks++;
  const ok = !!cond;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`);
  return ok;
}
const NAQ = 1.336, GRIDN = 128;

function buildField(pupil, ELP, rx, ry) {
  const elev = buildReferenceBiconicCornea({ diameterMm:10, gridN:141, thicknessMm:0.55,
    antRx:rx||7.6, antRy:ry||8.0, antQx:-0.26, antQy:-0.26,
    postRx:6.40, postRy:6.40, postQx:-0.24, postQy:-0.24,
    posteriorShellModel:'independent_biconic' });
  global.APP = { appState: { pentacam: { elevation: elev },
    biometry: { K_flat_D: 42.2, K_steep_D: 44.4, K_mean_D: 43.3,
                ACD_mm: 3.20, CCT_um: 545, ELP_mm: ELP,
                instrument: 'Pentacam', eyeSide: 'OS' } } };
  const grid = buildPupilGrid(pupil, GRIDN), N = GRIDN*GRIDN;
  const cfgO = { nAir:1, nCornea:1.376, nAq:NAQ, gridN:GRIDN, pupilDiameter:pupil, corneaModel:'raytrace' };
  const rt = corneaRaytraceOPL(grid, elev, cfgO);
  const W = new Float64Array(N);
  for (let i=0;i<N;i++) W[i] = (grid.mask[i] && Number.isFinite(rt.opl_um[i])) ? -rt.opl_um[i] : NaN;
  const land = corneaIOLPlaneRayLanding(grid, cfgO, ELP);
  if (!land.ok) throw new Error('landing: ' + land.reason);
  const field = V1.composeCombinedField({
    corneaOPD: W, grid: grid, ELP_mm: ELP, ELPSource: 'r275_gate',
    landing: land, nAq: NAQ });
  if (!field.ok) throw new Error('compose: ' + field.reason);
  return { field, land, grid, pupil, ELP };
}

// the production snapshot builder, mirrored here (simulation.js is async/DOM-bound)
function snapshotOf(field) {
  const fp = PG.footprintFromLandings(field.landingXt, field.landingYt, field.landingValid,
    { axisFrame: field.axisFrame });
  if (!fp.ok) return null;
  return {
    contract: 'R275_result_pupil_geometry_v1',
    sourcePupilDiameter_mm: field.sourcePupilDiameter_mm,
    physicalELP_mm: field.planeDepth_mm,
    opticalModelVersion: field.modelVersion,
    iolPlaneBeam: {
      diameterEq_mm: fp.diameterEq_mm, major_mm: fp.major_mm, minor_mm: fp.minor_mm,
      axis_deg: fp.axis_deg, axisFrame: fp.axisFrame, ellipticityRatio: fp.ellipticityRatio,
      centerWorld_mm: fp.centerWorld_mm, nRays: fp.nRays,
      diameterDefinition: fp.diameterDefinition,
      planeDepth_mm: field.planeDepth_mm, method: fp.method, authoritative: true
    },
    landingsRetained: false
  };
}

console.log('--- R275 per-result pupil-geometry snapshot gates ---');

// ---------------- 1 — the field is self-describing --------------------------
const A = buildField(3.0, 4.60);
const B = buildField(5.0, 4.60);
const C = buildField(3.0, 3.50);
gate('1 field exposes landings + source aperture + plane depth',
  !!(A.field.landingXt && A.field.landingYt && A.field.landingValid)
  && Math.abs(A.field.sourcePupilDiameter_mm - 3.0) < 0.05
  && Math.abs(A.field.planeDepth_mm - 4.60) < 1e-9
  && A.field.axisFrame === 'raw_grid_world_vertex_centred',
  'D=' + A.field.sourcePupilDiameter_mm.toFixed(3) + ' ELP=' + A.field.planeDepth_mm);

// ---------------- 2 — snapshot equals a direct measurement -------------------
const sA = snapshotOf(A.field), sB = snapshotOf(B.field), sC = snapshotOf(C.field);
const direct = PG.footprintFromLandings(A.land.Xt, A.land.Yt, A.land.valid);
gate('2 snapshot beam == direct footprint on the same landings',
  Math.abs(sA.iolPlaneBeam.diameterEq_mm - direct.diameterEq_mm) < 1e-12,
  sA.iolPlaneBeam.diameterEq_mm.toFixed(4) + ' mm');
gate('2 a 5 mm pupil yields a strictly larger beam than a 3 mm pupil',
  sB.iolPlaneBeam.diameterEq_mm > sA.iolPlaneBeam.diameterEq_mm,
  sA.iolPlaneBeam.diameterEq_mm.toFixed(3) + ' < ' + sB.iolPlaneBeam.diameterEq_mm.toFixed(3));

// ---------------- 3/4/5 — matching discipline -------------------------------
gate('3 snapshot accepted for its own pupil', !!PA.snapshotBeam({ pupilGeometry: sA }, 3.0, 4.60));
gate('4 snapshot REFUSED on another pupil', PA.snapshotBeam({ pupilGeometry: sA }, 5.0, 4.60) === null);
gate('5 snapshot REFUSED on another ELP',  PA.snapshotBeam({ pupilGeometry: sC }, 3.0, 4.60) === null);
gate('4 tolerance is tight (0.10 mm off is refused)',
  PA.snapshotBeam({ pupilGeometry: sA }, 3.10, 4.60) === null);

// ---------------- 6 — multi-pupil report: no cross-contamination ------------
{
  const rows = [{ pupil: 3.0, res: { pupilGeometry: sA } },
                { pupil: 5.0, res: { pupilGeometry: sB } }];
  const beams = rows.map(r => PA.geometry({ pupil_mm: r.pupil, result: r.res, ELP_mm: 4.60 }));
  const ok = beams.every(g => g && g.iolPlaneBeam && g.iolPlaneBeam.fromResultSnapshot === true);
  gate('6 each row uses its OWN snapshot', ok);
  gate('6 the two rows report different beams',
    ok && Math.abs(beams[0].iolPlaneBeam.diameterEq_mm - beams[1].iolPlaneBeam.diameterEq_mm) > 0.5,
    ok ? beams[0].iolPlaneBeam.diameterEq_mm.toFixed(3) + ' vs ' + beams[1].iolPlaneBeam.diameterEq_mm.toFixed(3) : 'n/a');
  // the classic bug: 3 mm row handed the 5 mm result
  const wrong = PA.geometry({ pupil_mm: 3.0, result: { pupilGeometry: sB }, ELP_mm: 4.60 });
  gate('6 a mismatched snapshot never produces an authoritative beam',
    !wrong || !wrong.iolPlaneBeam || wrong.iolPlaneBeam.authoritative !== true
      || wrong.iolPlaneBeam.fromResultSnapshot !== true);
}

// ---------------- 7 — memory contract ---------------------------------------
gate('7 snapshot retains no landing arrays',
  sA.landingsRetained === false && !sA.landingXt && !sA.iolPlaneBeam.Xt
  && JSON.stringify(sA).length < 1200,
  JSON.stringify(sA).length + ' chars');

// ---------------- 8 — legacy result invents nothing --------------------------
{
  const g = PA.geometry({ pupil_mm: 3.0, result: { /* no pupilGeometry */ }, ELP_mm: 4.60 });
  const authoritative = g && g.iolPlaneBeam && g.iolPlaneBeam.authoritative === true;
  gate('8 legacy result → no authoritative beam invented', !authoritative,
    g && g.iolPlaneBeam ? ('method=' + g.iolPlaneBeam.method) : 'no beam');
  const txt = PA.annotateText(3.0, { result: {}, ELP_mm: 4.60 });
  gate('8 compact caption stays free of a non-authoritative beam',
    !/faisceau IOL/.test(txt), JSON.stringify(txt));
}

// ---------------- annotation end-to-end -------------------------------------
{
  const txt = PA.annotateText(3.0, { result: { pupilGeometry: sA }, ELP_mm: 4.60 });
  gate('caption carries the run-specific beam', /faisceau IOL/.test(txt), JSON.stringify(txt));
  console.log('       → ' + txt.trim());
}

console.log(`--- ${checks - failures}/${checks} checks passed ---`);
if (failures > 0) { console.log('R275 SNAPSHOT GATES: FAIL'); process.exit(1); }
console.log('R275 SNAPSHOT GATES: PASS');
