'use strict';

const fs = require('fs');
const path = require('path');
const mapApi = require('../render/toricIOLWavefrontMap.js');

function near(actual, expected, tol, label) {
  if (!Number.isFinite(actual) || Math.abs(actual - expected) > tol) {
    throw new Error(label + ': expected ' + expected + ', got ' + actual);
  }
}

const cyl = 4.0;
const axis = 30.0;
const radius = 3.0;
const wf = mapApi.build({ best: { cyl_D: cyl, axis_deg: axis } }, { radius_mm: radius });
if (!wf) throw new Error('pure-cylinder map was not built');
if (wf.kind !== 'pure_toric_cylinder_transmitted_opd') throw new Error('wrong map kind');
if (wf.axisConvention !== 'positive_cylinder_IOL_mark_axis_TABO') throw new Error('axis convention missing');
near(wf.maxAbs, cyl * radius * radius / 4, 1e-12, 'full-optic max OPD');

const a = axis * Math.PI / 180;
const r = 2.0;
near(wf.sample(r * Math.cos(a), r * Math.sin(a)), +cyl * r * r / 4, 1e-10,
  'OPD on positive-cylinder axis');
near(wf.sample(-r * Math.sin(a), r * Math.cos(a)), -cyl * r * r / 4, 1e-10,
  'OPD on high-power meridian');
near(wf.sample(0, 0), 0, 1e-12, 'central OPD');
if (Number.isFinite(wf.sample(3.1, 0))) throw new Error('map must be masked outside 6-mm optic');
if (mapApi.build({ best: { cyl_D: 0, axis_deg: 90 } })) throw new Error('zero cylinder must remain neutral');
if (mapApi.build({ best: { cyl_D: 2, axis_deg: NaN } })) throw new Error('missing axis must remain neutral');
near(mapApi.axis180(190), 10, 1e-12, 'axis wrapping');
globalThis.__AIOLSCI_TORIC_LAST_RESULT_R159 = { best: { cyl_D: 3.25, axis_deg: 77 } };
const aliased = mapApi.resolveActive({});
if (!aliased) throw new Error('published optimizer alias was not resolved');
near(aliased.cylinder_D, 3.25, 1e-12, 'aliased cylinder');
near(aliased.axis_deg, 77, 1e-12, 'aliased axis');
delete globalThis.__AIOLSCI_TORIC_LAST_RESULT_R159;

const root = path.resolve(__dirname, '..', '..');
const triptych = fs.readFileSync(path.join(root, 'src/render/anteriorSegmentTriptych.js'), 'utf8');
const cornea3d = fs.readFileSync(path.join(root, 'src/render/corneaVisualization.js'), 'utf8');
const optimizer = fs.readFileSync(path.join(root, 'src/ui/toricOptimizerTab.js'), 'utf8');
const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

if (!/AIOLToricCylinderWavefront\.resolveActive/.test(triptych)) throw new Error('triptych does not resolve active toric map');
if (!/iolWavefrontMap:\s*toricWavefrontMap/.test(triptych)) throw new Error('triptych does not pass toric map to 3-D renderer');
if (!/data(?:set)?\.toricIolWavefront|dataset\.toricIolWavefront/.test(triptych)) throw new Error('triptych state marker missing');
if (!/Toric cylinder wavefront at optical ELP/.test(cornea3d)) throw new Error('3-D toric phase trace missing');
if (!/Toric IOL-mark axis/.test(cornea3d)) throw new Error('visible toric axis missing');
if (!/refreshAnteriorSegmentTab/.test(optimizer)) throw new Error('optimizer does not refresh existing anterior drawing');
if (!/toricIOLWavefrontMap\.js\?v=R446/.test(index)) throw new Error('map module is not loaded');

console.log('PASS R445 toric IOL wavefront drawing contract');
