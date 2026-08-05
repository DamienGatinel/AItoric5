// tests/test_mtf_vs_freq_r71_metrics_contract.js
//
// R71 — static contract test for scalar MTF-vs-frequency metrics : radial
// cutoffs, MTF AUC, DL area ratio, Snellen/cutoff markers, CSV audit fields.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(root, rel), 'utf8'); }
function readHtml() {
  const full = path.join(root, 'index.html');
  if (fs.existsSync(full)) return fs.readFileSync(full, 'utf8');
  return fs.readFileSync(path.join(root, 'index_excerpt_mtfVsFreq.html'), 'utf8');
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

const psf = read('src/core/psfMtf.js');
assert(/function\s+computeMTFcurveMetrics\s*\(/.test(psf),
       'R71 requires computeMTFcurveMetrics() in psfMtf.js');
assert(/function\s+_aucMTF\s*\(/.test(psf) && /function\s+_freqAtMTFThreshold\s*\(/.test(psf),
       'R71 requires AUC and threshold cutoff helpers');
assert(/sampleMTFradial\(mtf,\s*m,\s*dxRetMm,\s*freq,\s*nAngles\)/.test(psf),
       'sampleMTFcurve must delegate the radial curve to sampleMTFradial');
assert(/nyquistCpmm/.test(psf) && /freqMaxRequestedCpmm/.test(psf),
       'sampleMTFcurve must expose Nyquist/frequency-span diagnostics');
assert(/mtfAreaRatioRadialDL/.test(psf) && /astigIndex/.test(psf),
       'R71 metrics must include DL area ratio and astigmatism index');

const tab = read('src/analysis/mtfVsFreqTab.js');
assert(/computeMTFcurveMetrics\(sample,\s*dl/.test(tab),
       'MTF-vs-freq tab must compute R71 scalar metrics from sample + DL');
assert(/f_radial_at_0p5/.test(tab) && /f_radial_at_0p1/.test(tab) && /f_radial_at_0p03/.test(tab),
       'tab must display radial f@0.5, f@0.1 and f@0.03 cutoffs');
assert(/mtfAreaRatioRadialDL/.test(tab),
       'tab must display/export MTF-area ratio vs DL');
assert(/astig_index_sag_minus_tan_over_sum/.test(tab),
       'CSV must export the residual astigmatism index');
assert(/freq_cpmm,freq_cpdeg,radial,sag,tan,x,y,DL,eye_over_DL/.test(tab),
       'CSV must export both c/mm and c/deg frequency columns plus eye/DL ratio');
assert(/strict_unapodized/.test(tab),
       'DL mode must be explicitly labelled strict_unapodized');
assert(/20\/40/.test(tab) && /20\/20/.test(tab) && /20\/10/.test(tab),
       'tab must add Snellen orientation markers');
assert(/getLastMetrics/.test(tab),
       'public API must expose getLastMetrics() for audit/debug');

const html = readHtml();
assert(/id="mtfVsFreqMetrics"/.test(html),
       'HTML/excerpt must contain the R71 metrics panel host');
// AItoric4 — the invariant is that the tab is cache-busted, not that it is
// frozen at v=R71 (the file has been revised since; index.html now ships R198).
assert(/mtfVsFreqTab\.js\?v=[A-Za-z0-9_.-]+/.test(html),
       'mtfVsFreqTab.js must carry a cache-bust query parameter');

console.log('test_mtf_vs_freq_r71_metrics_contract OK');
