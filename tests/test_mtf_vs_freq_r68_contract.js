// tests/test_mtf_vs_freq_r68_contract.js
//
// R68 — static contract test for the "MTF vs freq" tab. No DOM, just file
// substring assertions, in the same style as
// test_toricOptimizerTab_r61_pupil_sweep_audit_contract.js and
// test_zemax_mtf_export_r67_contract.js.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(root, rel), 'utf8'); }
function readHtml() {
  const full = path.join(root, 'index.html');
  if (fs.existsSync(full)) return fs.readFileSync(full, 'utf8');
  return fs.readFileSync(path.join(root, 'index_excerpt_mtfVsFreq.html'), 'utf8');
}
function assert(cond, msg) { if (!cond) { throw new Error(msg); } }

// ── 1. src/core/psfMtf.js : new sampling primitives ──────────────────────
const psf = read('src/core/psfMtf.js');
assert(/function\s+sampleMTFcurve\s*\(/.test(psf),
       'R68 requires sampleMTFcurve() in psfMtf.js');
assert(/function\s+computeDiffractionLimitMTF\s*\(/.test(psf),
       'R68 requires computeDiffractionLimitMTF() in psfMtf.js');
assert(psf.indexOf('nSamples') >= 0 && psf.indexOf('freqMax') >= 0,
       'sampleMTFcurve must accept nSamples + freqMax options');
assert(psf.indexOf('meridianTangentialDeg') >= 0
    && psf.indexOf('meridianSagittalDeg')   >= 0,
       'sampleMTFcurve must return meridianTangentialDeg + meridianSagittalDeg');
assert(/radial:|radial\s*=/.test(psf) && /sag:|sag\s*=/.test(psf)
    && /tan:|tan\s*=/.test(psf),
       'sampleMTFcurve output must expose radial / sag / tan curves');

// computeDiffractionLimitMTF must build a flat wavefront and reuse the
// existing PSF→MTF primitives (no new FFT primitive).
assert(/psfFromWavefront\s*\(/.test(psf),
       'computeDiffractionLimitMTF must call psfFromWavefront');
assert(/mtfFromPsf\s*\(/.test(psf),
       'computeDiffractionLimitMTF must call mtfFromPsf');

// ── 2. src/analysis/mtfVsFreqTab.js : public API ─────────────────────────
const tab = read('src/analysis/mtfVsFreqTab.js');
assert(/window\.mtfVsFreqTab\s*=\s*\{/.test(tab),
       'mtfVsFreqTab.js must expose window.mtfVsFreqTab');
assert(/render\s*:\s*render/.test(tab) || /render\s*:\s*function/.test(tab),
       'window.mtfVsFreqTab must have a render method');
assert(/recomputeAtVergence\s*:\s*recomputeAtVergence/.test(tab)
    || /recomputeAtVergence\s*:\s*function/.test(tab),
       'window.mtfVsFreqTab must have a recomputeAtVergence method');
assert(/exportCSV/.test(tab),
       'mtfVsFreqTab.js must implement CSV export');
assert(/sampleMTFcurve\s*\(/.test(tab),
       'mtfVsFreqTab.js must call sampleMTFcurve');
assert(/computeDiffractionLimitMTF\s*\(/.test(tab),
       'mtfVsFreqTab.js must call computeDiffractionLimitMTF');

// Plotly layout must use a dual x-axis with overlaying.
assert(/xaxis2/.test(tab),
       'mtfVsFreqTab Plotly layout must declare xaxis2');
assert(/overlaying\s*:\s*['"]x['"]/.test(tab),
       'mtfVsFreqTab xaxis2 must overlay xaxis (overlaying: \"x\")');

// rAF-throttled slider handler.
assert(/requestAnimationFrame/.test(tab),
       'mtfVsFreqTab slider should be rAF-throttled');

// ── 3. index.html : new tab button + content + slider id + script tag ───
const html = readHtml();
assert(/data-tab="tabMTFvsFreq"/.test(html),
       'index.html must contain a tab button for tabMTFvsFreq');
assert(/id="tabMTFvsFreq"/.test(html),
       'index.html must contain <div id="tabMTFvsFreq" class="tab-content">');
assert(/id="mtfVsFreqVergSlider"/.test(html),
       'index.html must contain the vergence slider id="mtfVsFreqVergSlider"');
assert(/id="mtfVsFreqPlot"/.test(html),
       'index.html must contain the plot host id="mtfVsFreqPlot"');
assert(/id="mtfVsFreqExportCSV"/.test(html),
       'index.html must contain the CSV export button id="mtfVsFreqExportCSV"');
assert(/data-curve="radial"/.test(html)
    && /data-curve="sag"/.test(html)
    && /data-curve="tan"/.test(html)
    && /data-curve="x"/.test(html)
    && /data-curve="y"/.test(html)
    && /data-curve="DL"/.test(html),
       'toolbar must wire all 6 curve toggles : radial / sag / tan / x / y / DL');
assert(/data-scale="dual"/.test(html)
    && /data-scale="cpmm"/.test(html)
    && /data-scale="cpdeg"/.test(html),
       'toolbar must wire all 3 scale buttons : dual / cpmm / cpdeg');

// Script tag for the new module with an R-prefixed cache-buster (R68 or
// later — R70 bumped it to v=R70). Use a version-agnostic check so future
// cache-bust bumps don't break the contract.
assert(/src\/analysis\/mtfVsFreqTab\.js\?v=R\d+/.test(html),
       'index.html must reference src/analysis/mtfVsFreqTab.js?v=R<version>');

// ── 4. fEye disclosure for c/mm <-> c/deg conversion ────────────────────
assert(/fEye = 17\.0 mm|fEye\s*=\s*17\.0\s*mm/.test(html),
       'index.html toolbar footer must disclose fEye = 17.0 mm');

console.log('test_mtf_vs_freq_r68_contract OK');
