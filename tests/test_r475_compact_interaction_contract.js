'use strict';

const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const posePath = path.join(root, 'src/analysis/toricIOLPosePlay.js');
const pose = fs.readFileSync(posePath, 'utf8');
const ui = fs.readFileSync(path.join(root, 'src/ui/toricOptimizerTab.js'), 'utf8');
const cornea3d = fs.readFileSync(path.join(root, 'src/render/corneaVisualization.js'), 'utf8');
const anterior3d = fs.readFileSync(path.join(root, 'src/render/anteriorSegmentTriptych.js'), 'utf8');

function check(label, ok) {
  if (!ok) throw new Error('R479 compact interaction FAIL — ' + label);
  console.log('R479 PASS — ' + label);
}

check('AIOLcustom-parity compact 3-D controls and independent reset are present',
  /compactSingleView/.test(anterior3d)
  && /Rotate 5° left/.test(anterior3d)
  && /Rotate 5° right/.test(anterior3d)
  && /Reset clinical reference camera/.test(anterior3d));

check('3-D view uses the same free orbit and explicit magnifier as AIOLcustom',
  /plot3DCorneaIOL/.test(pose)
  && /type:\s*'surface'/.test(cornea3d)
  && /type:\s*'scatter3d'/.test(cornea3d)
  && /dragmode:\s*'orbit'/.test(anterior3d)
  && /lockCamera:\s*false/.test(anterior3d)
  && /Magnify landmark relationships/.test(anterior3d));

check('ISNT landmarks are attached to the 3-D eye scene',
  /const cardinalAnnotations = \[/.test(cornea3d)
  && /text:\s*'<b>S<\/b>'/.test(cornea3d)
  && /text:\s*'<b>I<\/b>'/.test(cornea3d)
  && /_cvCardinalXLabelsForSide/.test(cornea3d));

check('compact diagnostic grid pairs residual/Zernike and both MTFs',
  html.indexOf('id="cioPlayResidualZernRow"') >= 0
  && html.indexOf('id="cioPlayResid"') > html.indexOf('id="cioPlayResidualZernRow"')
  && html.indexOf('id="cioPlayZern"') > html.indexOf('id="cioPlayResid"')
  && html.indexOf('id="cioPlayMtfRow"') > html.indexOf('id="cioPlayZern"')
  && html.indexOf('id="cioPlayTF"') > html.indexOf('id="cioPlayMTF"')
  && html.indexOf('id="cioPlayLetters"') > html.indexOf('id="cioPlayTF"')
  && html.indexOf('id="toricHeatmap"') > html.indexOf('id="cioPlayLetters"'));

check('old live-ghost optotype host is removed',
  !/id="toricHemiEHONCLiveHost"/.test(ui)
  && !/data-hemi-live-meta/.test(ui));

check('half-disc drives the shared optotype row and requests full release pass',
  /toricIOLPosePlay/.test(ui)
  && /bridge\.explorePrescription/.test(ui)
  && /_hemiScheduleLiveEHONC\('full'\)/.test(ui)
  && /var runQuality = _hemiLiveQuality/.test(ui)
  && /explorePrescription\(s\.ghost\.cyl_D, s\.ghost\.axis_deg, runQuality\)/.test(ui));

check('preview and full replay share all ten optotype vergences',
  /function _letterVergences\(quality\)\s*\{\s*return LETTER_FULL\.slice\(\);/.test(pose)
  && !/LETTER_PREVIEW/.test(pose));

check('ranked-cost control resets physical pose deltas',
  /function explorePrescription/.test(pose)
  && /S\.delta\s*=\s*\{ decXmm: 0, decYmm: 0, tiltXdeg: 0, tiltYdeg: 0, rotDeg: 0 \}/.test(pose)
  && /mode:\s*'ranked'/.test(pose));

delete require.cache[require.resolve(posePath)];
require(posePath);
const I = globalThis.toricIOLPosePlay._internals;

const eye0 = I.cameraEyeForYaw(0);
const eye25 = I.cameraEyeForYaw(25);
check('camera yaw changes viewpoint only and is safely bounded',
  Math.abs(eye0.x - eye25.x) > 0.1
  && Math.abs(eye0.z - eye25.z) > 0.1
  && Math.abs(eye0.y) < 1e-12 && Math.abs(eye25.y) < 1e-12
  && I.clampViewYaw(120) === 65
  && I.clampViewYaw(-120) === -65);

const modes = [{n:2,m:-2},{n:2,m:0},{n:2,m:2}];
const c90 = I.coeffsForPrescription({modes}, 4, 90);
const c45 = I.coeffsForPrescription({modes}, 4, 45);
const mag = 4 * 9 / (4 * Math.sqrt(6));
check('ranked cylinder is synthesized as physical pure Z(2,±2)',
  Math.abs(c90[0]) < 1e-12 && Math.abs(c90[1]) < 1e-12
  && Math.abs(c90[2] - mag) < 1e-12
  && Math.abs(c45[0] + mag) < 1e-12
  && Math.abs(c45[1]) < 1e-12 && Math.abs(c45[2]) < 1e-12);

check('R479 cache busts the axial-palette pose module',
  html.includes('toricOptimizerTab.js?v=R478')
  && html.includes('toricIOLPosePlay.js?v=R479'));

console.log('PASS R479 compact physical interaction contract');
