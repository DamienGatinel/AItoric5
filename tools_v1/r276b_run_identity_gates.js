'use strict';
// ============================================================================
//  r276b_run_identity_gates.js — the run-identity wiring R276a asked for.
//
//  R276a hardened the CONSUMER (snapshotBeam refuses anything it cannot
//  identify). R276b supplies the identity at the PRODUCER side, so the axis and
//  the beam can actually be displayed instead of being permanently hidden:
//
//    composeCombinedField now receives  sourcePupilDiameter_mm, eyeSide,
//                                       poseId, runId
//    the field echoes them              eyeSideAtRun / poseId / runId
//    the snapshot carries them          + fieldContractVersion
//
//  Gates
//   1  the field echoes the identity it was given
//   2  the source pupil diameter is the DECLARED one, not one inferred from
//      the discrete grid extent (that inference is off by up to half a cell)
//   3  a snapshot built from such a field is accepted for its own row
//   4  the clinical axis follows eyeSideAtRun, NOT the eye currently loaded
//      — the R276a defect reproduced and shown fixed
//   5  no eyeSideAtRun ⇒ the clinical axis is withheld (fail-closed)
//   6  a foreign optical model is refused
//   7  a snapshot without contract is refused
//   8  missing ELP in the snapshot is refused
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
const NAQ = 1.336, GRIDN = 128, ELP = 4.60, PUPIL = 5.0;

function buildField(identity) {
  const elev = buildReferenceBiconicCornea({ diameterMm:10, gridN:141, thicknessMm:0.55,
    antRx:7.6, antRy:8.0, antQx:-0.26, antQy:-0.26, postRx:6.40, postRy:6.40,
    postQx:-0.24, postQy:-0.24, posteriorShellModel:'independent_biconic' });
  global.APP = { appState: { pentacam: { elevation: elev },
    biometry: { K_flat_D:42.2, K_steep_D:44.4, K_mean_D:43.3,
                ACD_mm:3.20, CCT_um:545, ELP_mm:ELP, instrument:'Pentacam' } } };
  const grid = buildPupilGrid(PUPIL, GRIDN), N = GRIDN*GRIDN;
  const cfgO = { nAir:1, nCornea:1.376, nAq:NAQ, gridN:GRIDN, pupilDiameter:PUPIL, corneaModel:'raytrace' };
  const rt = corneaRaytraceOPL(grid, elev, cfgO);
  const W = new Float64Array(N);
  for (let i=0;i<N;i++) W[i] = (grid.mask[i] && Number.isFinite(rt.opl_um[i])) ? -rt.opl_um[i] : NaN;
  const land = corneaIOLPlaneRayLanding(grid, cfgO, ELP);
  if (!land.ok) throw new Error('landing: ' + land.reason);
  const f = V1.composeCombinedField(Object.assign({
    corneaOPD: W, grid: grid, ELP_mm: ELP, ELPSource: 'r276b_gate',
    landing: land, nAq: NAQ }, identity || {}));
  if (!f.ok) throw new Error('compose: ' + f.reason);
  return f;
}
function snapshotOf(field) {
  const fp = PG.footprintFromLandings(field.landingXt, field.landingYt, field.landingValid,
    { axisFrame: field.axisFrame });
  return {
    contract: 'R275_result_pupil_geometry_v1',
    sourcePupilDiameter_mm: field.sourcePupilDiameter_mm,
    physicalELP_mm: field.planeDepth_mm,
    opticalModelVersion: field.modelVersion,
    fieldContractVersion: field.contractVersion || null,
    eyeSideAtRun: field.eyeSideAtRun || null,
    poseId: field.poseId || null,
    runId: field.runId || null,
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

console.log('--- R276b run-identity gates ---');

// ---------------- 1/2 — producer side --------------------------------------
const ID = { sourcePupilDiameter_mm: PUPIL, eyeSide: 'OD', poseId: 'pose:test-1', runId: 'run-42' };
const fId = buildField(ID);
gate('1 field echoes the run identity', fId.eyeSideAtRun === 'OD'
  && fId.poseId === 'pose:test-1' && fId.runId === 'run-42',
  'eye=' + fId.eyeSideAtRun + ' pose=' + fId.poseId + ' run=' + fId.runId);
gate('2 source pupil diameter is the DECLARED value',
  Math.abs(fId.sourcePupilDiameter_mm - PUPIL) < 1e-12,
  fId.sourcePupilDiameter_mm.toFixed(6) + ' mm (declared ' + PUPIL + ')');
const fNoId = buildField(null);
gate('2 without a declared diameter the inferred one is only approximate',
  Math.abs(fNoId.sourcePupilDiameter_mm - PUPIL) < 0.05,
  'inferred ' + fNoId.sourcePupilDiameter_mm.toFixed(4) + ' mm — declared value is exact, inference is not');

// ---------------- 3 — accepted for its own row ------------------------------
const snap = snapshotOf(fId);
const res = { pupilGeometry: snap, opticalModelVersion: snap.opticalModelVersion };
gate('3 snapshot accepted for its own pupil/ELP',
  !!PA.snapshotBeam(res, PUPIL, ELP), 'D=' + PUPIL + ' ELP=' + ELP);

// ---------------- 4 — THE R276a DEFECT: axis must follow the RUN ------------
{
  function axisFor(currentEye) {
    global.APP.appState.pentacam.eyeSide = currentEye;
    global.APP.appState.biometry.eyeSide = currentEye;
    const g = PA.geometry({ pupil_mm: PUPIL, result: res, ELP_mm: ELP });
    return g && g.iolPlaneBeam ? g.iolPlaneBeam.axis_deg : null;
  }
  const aOD = axisFor('OD'), aOS = axisFor('OS');
  gate('4 clinical axis identical whatever eye is CURRENTLY loaded (run was OD)',
    aOD !== null && aOS !== null && Math.abs(aOD - aOS) < 1e-9,
    'OD loaded → ' + (aOD === null ? 'null' : aOD.toFixed(2)) + '°  ·  OS loaded → '
    + (aOS === null ? 'null' : aOS.toFixed(2)) + '°');
  // and it must be the OD conversion of the raw axis
  const raw = snap.iolPlaneBeam.axis_deg;
  const expectOD = ((180 - raw) % 180 + 180) % 180;
  gate('4 axis is the OD conversion of the raw-grid axis',
    aOD !== null && Math.min(Math.abs(aOD - expectOD), 180 - Math.abs(aOD - expectOD)) < 1e-6,
    'raw ' + raw.toFixed(2) + '° → clinical ' + (aOD === null ? 'null' : aOD.toFixed(2)) + '°');
}

// ---------------- 5 — no laterality ⇒ axis withheld -------------------------
{
  const anon = JSON.parse(JSON.stringify(snap)); anon.eyeSideAtRun = null;
  global.APP.appState.pentacam.eyeSide = 'OD';
  global.APP.appState.biometry.eyeSide = 'OD';
  const g = PA.geometry({ pupil_mm: PUPIL,
    result: { pupilGeometry: anon, opticalModelVersion: anon.opticalModelVersion }, ELP_mm: ELP });
  const ax = g && g.iolPlaneBeam ? g.iolPlaneBeam.axis_deg : undefined;
  gate('5 unknown run laterality → clinical axis withheld (not guessed)',
    ax === null || ax === undefined || (g.iolPlaneBeam.axisFrame || '').indexOf('clinical') < 0,
    'axis=' + ax + ' frame=' + (g && g.iolPlaneBeam ? g.iolPlaneBeam.axisFrame : 'n/a'));
}

// ---------------- 6/7/8 — identity rejections -------------------------------
{
  const foreign = JSON.parse(JSON.stringify(snap));
  foreign.opticalModelVersion = 'some_other_model_v9';
  gate('6 foreign optical model refused',
    PA.snapshotBeam({ pupilGeometry: foreign, opticalModelVersion: snap.opticalModelVersion }, PUPIL, ELP) === null);
  const noContract = JSON.parse(JSON.stringify(snap)); delete noContract.contract;
  gate('7 snapshot without contract refused',
    PA.snapshotBeam({ pupilGeometry: noContract }, PUPIL, ELP) === null);
  const noELP = JSON.parse(JSON.stringify(snap)); noELP.physicalELP_mm = null;
  gate('8 snapshot without a finite ELP refused',
    PA.snapshotBeam({ pupilGeometry: noELP }, PUPIL, ELP) === null);
  const zeroELP = JSON.parse(JSON.stringify(snap)); zeroELP.physicalELP_mm = 0;
  gate('8 snapshot with ELP = 0 refused (null→0 coercion trap)',
    PA.snapshotBeam({ pupilGeometry: zeroELP }, PUPIL, ELP) === null);
}

console.log(`--- ${checks - failures}/${checks} checks passed ---`);
if (failures > 0) { console.log('R276b RUN-IDENTITY GATES: FAIL'); process.exit(1); }
console.log('R276b RUN-IDENTITY GATES: PASS');
