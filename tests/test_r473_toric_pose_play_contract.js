'use strict';

const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const ui = fs.readFileSync(path.join(root, 'src/ui/toricOptimizerTab.js'), 'utf8');
const posePath = path.join(root, 'src/analysis/toricIOLPosePlay.js');
const pose = fs.readFileSync(posePath, 'utf8');
const cornea3d = fs.readFileSync(path.join(root, 'src/render/corneaVisualization.js'), 'utf8');
const anterior3d = fs.readFileSync(path.join(root, 'src/render/anteriorSegmentTriptych.js'), 'utf8');

function check(label, ok) {
  if (!ok) throw new Error('R479 FAIL — ' + label);
  console.log('R479 PASS — ' + label);
}
function near(a, b, tol) { return Number.isFinite(a) && Math.abs(a - b) <= tol; }
function axisDistance(a, b) {
  const d = Math.abs(((a - b) % 180 + 180) % 180);
  return Math.min(d, 180 - d);
}

check('complete interactive card is present',
  /window\.AIOLTORIC_BUILD = 'R479'/.test(html)
  && /id="toricPosePlayCard"/.test(html)
  && /id="cioPlayDecPad"/.test(html)
  && /id="cioPlayTiltPad"/.test(html)
  && /id="cioPlayRot"/.test(html)
  && /id="cioPlayResid"/.test(html)
  && /id="cioPlayMTF"/.test(html)
  && /id="cioPlayTF"/.test(html)
  && /id="cioPlayLetters"/.test(html));

check('pose replay module is cache-busted and loaded after the shared core',
  html.indexOf('customIOLCoreShared.js?v=R469') >= 0
  && html.indexOf('toricIOLPosePlay.js?v=R479')
     > html.indexOf('customIOLCoreShared.js?v=R469'));

check('the three measured Cornea-tab maps are selectable',
  /id="cioPlayCorneaMap"/.test(html)
  && /value="elevation"/.test(html)
  && /value="axial" selected/.test(html)
  && /value="tangential"/.test(html));

check('operative pure-Z2 result is frozen explicitly',
  /__AIOLTORIC5_POSE_LAST/.test(ui)
  && /bestCoeffs/.test(ui)
  && /fixedPrescription/.test(ui));

check('central replay is published before expensive axial ELP reruns',
  ui.indexOf('_publishToricPoseReplay(res);') >= 0
  && ui.indexOf('_publishToricPoseReplay(res);')
     < ui.indexOf('res.axialELPInterval = await _runAxialELPReoptimizations'));

check('module consumes only the frozen toric result',
  /return root\.__AIOLTORIC5_POSE_LAST/.test(pose)
  && /root\.toricIOLPosePlay\s*=/.test(pose)
  && !/__AIOLCUSTOM_LAST/.test(pose));

check('pose changes are replay-only — no optimizer or Q calibration',
  !/optimizeToric|scoreCandidate|\bQ\b/.test(pose)
  && /sampleImplant/.test(pose)
  && /fitPistonTiltDefocus/.test(pose));

check('coverage fails closed at the production 99.5% contract',
  /MAX_OUTSIDE_RATIO\s*=\s*0\.005/.test(pose)
  && /simulation would SKIP this pupil/.test(pose));

delete require.cache[require.resolve(posePath)];
require(posePath);
const I = globalThis.toricIOLPosePlay._internals;

check('corneal scales are explicit and the axial palette expands 39–47 D',
  I.CORNEA_MAP_SPECS.elevation.zmin === -75
  && I.CORNEA_MAP_SPECS.elevation.zmax === 75
  && I.CORNEA_MAP_SPECS.axial.zmin === 35
  && I.CORNEA_MAP_SPECS.axial.zmax === 50
  && I.CORNEA_MAP_SPECS.axial.palette === 'CUR_AXIAL_PHYSIO'
  && I.CORNEA_MAP_SPECS.tangential.zmin === 30
  && I.CORNEA_MAP_SPECS.tangential.zmax === 60
  && /corneaColorscale:\s*_corneaColorscale/.test(pose)
  && /hidePosteriorCorneaColorbar:\s*true/.test(anterior3d)
  && /hideIOLColorbar:\s*!view\.showScale/.test(anterior3d)
  && /_iolWavefrontColorTitle/.test(cornea3d));

const low = I.adaptiveResidualScale([0, 0.004, -0.009, 0.012], null);
const high = I.adaptiveResidualScale([0, 0.31, -0.44, 0.62], null);
check('residual scale shrinks and expands independently',
  low.limitUm >= 0.02 && low.limitUm < 0.1
  && high.limitUm >= 0.62
  && high.limitUm > low.limitUm);

function syntheticRefraction(axisDeg, cylIolD, magnification) {
  const R = 2;
  const coeffMag = cylIolD * R * R / (4 * Math.sqrt(6));
  const a = axisDeg * Math.PI / 180;
  const modes = [{n:2,m:-2},{n:2,m:0},{n:2,m:2}];
  // Minus-cylinder axis is wavefront maximum: [sin(2a), cos(2a)].
  const coeffs = [coeffMag * Math.sin(2*a), 0, coeffMag * Math.cos(2*a)];
  const ctx = {dom:{propInfo:{active:true, method:'iol_plane_raybundle',
    astigMagnification:magnification, R_corneal_mm:R*Math.sqrt(magnification), R_iol_mm:R}}};
  return I.residualSpectacleRefraction(ctx,
    {zern:{modes, coeffs, refRadiusMm:R}}, 12);
}

const rx0 = syntheticRefraction(0, 3.0, 1.5);   // 2.00 D corneal equivalent
const expectedAxisPower = I.corneaToSpectaclePower(+1.0, 12);
const expectedPerpPower = I.corneaToSpectaclePower(-1.0, 12);
check('12-mm spectacle conversion vertices both principal meridians before transposition',
  near(rx0.sphere_D, expectedAxisPower, 1e-12)
  && near(rx0.cylinder_D, expectedPerpPower - expectedAxisPower, 1e-12)
  && rx0.cylinder_D < 0
  && axisDistance(rx0.axis_deg, 0) < 1e-9);

const rx45 = syntheticRefraction(45, 3.0, 1.5);
const rx93 = syntheticRefraction(93, 3.0, 1.5);
check('minus-cylinder axis follows the least-power residual-eye meridian',
  axisDistance(rx45.axis_deg, 45) < 1e-9
  && axisDistance(rx93.axis_deg, 93) < 1e-9);

check('readout declares the 12-mm minus-cylinder focus-normalised estimate',
  /id="cioPlayResidualRx"/.test(pose)
  && /Estimated residual spectacle refraction/.test(pose)
  && /minus cylinder/.test(pose)
  && /axis = least-power residual-eye meridian/.test(pose)
  && /not an absolute postoperative spherical-refraction prediction/.test(pose));

const axialScale = I.corneaColorscale(I.CORNEA_MAP_SPECS.axial);
const axialMid = axialScale.reduce((best, stop) =>
  Math.abs(stop[0] - 8 / 15) < Math.abs(best[0] - 8 / 15) ? stop : best, axialScale[0]);
check('43 D remains near the chromatic midpoint of the expanded axial scale',
  Math.abs(axialMid[0] - 8 / 15) < 0.04);

console.log('R479 toric pose-play contract: PASS');
