'use strict';

const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const pose = fs.readFileSync(path.join(root, 'src/analysis/toricIOLPosePlay.js'), 'utf8');
const ui = fs.readFileSync(path.join(root, 'src/ui/toricOptimizerTab.js'), 'utf8');
const cornea3d = fs.readFileSync(path.join(root, 'src/render/corneaVisualization.js'), 'utf8');
const anterior3d = fs.readFileSync(path.join(root, 'src/render/anteriorSegmentTriptych.js'), 'utf8');

function assert(ok, message) {
  if (!ok) throw new Error('R479 anatomical 3-D/simK comparison contract: ' + message);
}

assert(html.includes("window.AIOLTORIC_BUILD = 'R479'"), 'build identity is not R479');
assert(html.includes('corneaVisualization.js?v=R478')
  && html.includes('anteriorSegmentTriptych.js?v=R478'),
  'shared anatomical renderers are not cache-busted');
assert(/global\.plotToricIOLAnteriorSegment = plotAnteriorSegmentOpticalTriptych/.test(anterior3d)
  && /compactSingleView/.test(anterior3d),
  'AIOLcustom-parity compact 3-D renderer is absent');
assert(/root\.plotToricIOLAnteriorSegment \|\| root\.plotAnteriorSegmentOpticalTriptych/.test(pose)
  && /render\(div, \{[\s\S]*compactSingleView:\s*true/.test(pose),
  'the pose panel does not call the shared compact anatomical renderer');
assert(/typeof APP !== 'undefined'/.test(anterior3d)
  && /global && global\.appState/.test(anterior3d),
  'APP lexical/window appState parity is not handled');
assert(/z:\s*iolZphase, surfacecolor:\s*colorIOL/.test(cornea3d)
  && /rowZO\.push\(IOL_Z_um \+ tiltZ\)/.test(cornea3d),
  'the toric correction is not a flat phase plane with colour-only OPD');
assert(/dragmode:\s*'orbit'/.test(anterior3d) && /plotly_relayout/.test(anterior3d),
  'trackpad orbit is not wired');
assert(/scrollZoom:\s*!\(extOpts && extOpts\.lockCamera\)/.test(cornea3d)
  && /Magnify landmark relationships/.test(anterior3d),
  'AIOLcustom-parity orbit/magnifier contract changed');
assert(!/var corneaPlane =/.test(pose) && !/vertical relief = IOL OPD \(not anatomical thickness\)/.test(pose),
  'the former synthetic corneal plane or pseudo-anatomical OPD mountain remains');
assert(/id="cioPlayResidual3D"/.test(html) && /id="cioPlayResidual3DReset"/.test(html)
  && /Residual OPD relief/.test(pose) && /S\.residual3D/.test(pose),
  'independent optional 3-D residual relief is incomplete');
assert(/hidePosteriorCorneaColorbar:\s*true/.test(anterior3d)
  && /corneaColorscale:\s*_corneaColorscale/.test(pose),
  'the requested independent cornea and IOL colour scales are not explicit');
assert(/pupilDiameterMm:\s*ctx\.pupilMm/.test(pose)
  && /explicit caller value therefore/.test(cornea3d),
  'the pose-panel pupil is not transmitted to the anatomical renderer');
assert(/frontColor = null/.test(pose)
  && /hideCorneaColorbars:\s*!S\.corneaOn \|\| !corneaColorAvailable/.test(pose),
  'a missing curvature map can still publish an invented measured scale');

assert(/_r476QG = res && res\.propagation[\s\S]*physicalAstigMagnification/.test(ui)
  && /res\.beamMagnification\.disabled !== true/.test(ui),
  'Q_G is not sourced from the physical cornea-to-IOL bundle');
assert(/_r476MechanicalIOL[\s\S]*_r222cSimKCyl \* _r476QG/.test(ui),
  'mechanical simK cylinder is not C_simK × Q_G');
assert(/not<\/b> corneal asphericity Q/.test(ui),
  'the two meanings of Q are not explicitly separated');
assert(/data-vc-candidate-source="simk_mechanical"/.test(ui)
  && /data-vc-canvas-host="0-simk_mechanical"/.test(ui)
  && /data-vc-canvas-host="0-optimizer"/.test(ui),
  'the two matched retinal-image arms are incomplete');
assert(/_computeFullVisualization\(simCtx, opticsCtx, e\.cyl_iol_D, e\.axis_iol_deg/.test(ui),
  'comparison candidates do not share the physical PSF pipeline');
assert(/var clinicalViz = \{\}/.test(ui)
  && /data-vc-clinical-metric/.test(ui)
  && /_vizMtfAt\(vvSim, 30\)/.test(ui)
  && /data-vc-clinical-benefit/.test(ui),
  'Strehl/MTF30 comparison metrics are not published');
assert(/not a reverse-engineered manufacturer calculator/.test(ui),
  'transparent comparator scope is not declared');

console.log('PASS R479 anatomical 3-D, residual relief and simK-Q comparison contract');
