const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(root, rel), 'utf8'); }
function exists(rel) { return fs.existsSync(path.join(root, rel)); }
function readIfExists(rel) { return exists(rel) ? read(rel) : ''; }
function assert(cond, msg) { if (!cond) { throw new Error(msg); } }

const psf = read('src/core/psfMtf.js');
assert(/function\s+sampleMTFresolved\s*\(/.test(psf), 'R67 requires sampleMTFresolved()');
assert(/_axesXY/.test(psf) && /_st/.test(psf) && /_mtfAxisMode/.test(psf), 'R67 MTF sampler must expose XY, ST and mode metadata');
assert(/radial_/.test(psf), 'R67 sampler must expose radial MTF values');

const optics = readIfExists('src/core/opticsPipeline.js');
if (optics) {
  ['mtf50_x','mtf50_y','mtf50_sag','mtf50_tan','mtf50_radial','mtfAxisMode','mtfFreqUnit'].forEach(k => {
    assert(optics.includes(k), 'computeMetricsFromPSF must export ' + k);
  });
}

const sim = read('src/core/simulation.js');
['mtf50_x','mtf50_y','mtf50_sag','mtf50_tan','mtf50_radial','mtfAxisMode','propagationDistanceSource','hasImplantOPD'].forEach(k => {
  assert(sim.includes(k), 'simulation through-focus rows/meta must carry ' + k);
});
assert(sim.indexOf('cfg.ELP_mm') < sim.indexOf('cfg.ACD_mm') || sim.includes('IOL/effective-lens plane'), 'IOL-present ray-slope path must document/prioritize ELP before ACD');

const ui = readIfExists('src/ui/toricOptimizerTab.js');
if (ui) {
  assert(ui.includes('Through-frequency radial MTF'), 'visual chart must label radial-average MTF');
  assert(ui.includes('mtf*_sag') && ui.includes('mtf*_tan'), 'visual chart note must point to sag/tan export for Zemax');
}

const zcx = read('src/analysis/zemaxComparison.js');
assert(/buildZemaxThroughFocusCSV/.test(zcx), 'R67 requires Zemax CSV export helper');
assert(/freqCpmmToCyclesPerDegree/.test(zcx), 'R67 requires frequency conversion helper');
assert(/MTFS/.test(zcx) && /MTFT/.test(zcx), 'Zemax export must mention sag/tan operand mapping');

console.log('test_zemax_mtf_export_r67_contract OK');
