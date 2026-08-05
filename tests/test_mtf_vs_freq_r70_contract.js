// tests/test_mtf_vs_freq_r70_contract.js
//
// R70 — static contract test for three additions to the "MTF vs freq" tab :
//   a) the c/deg-only axis scale-bug fix (no double-multiplication by k)
//   b) the pupil selector (multi-pupil tf.results support)
//   c) the .aiol-slider thumb styling (concentric AIOLsci logo)
//
// Pure substring assertions, no DOM — same style as the R68 contract test.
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

// ── 1. R70a — scale-bug fix in src/analysis/mtfVsFreqTab.js ───────────────
const tab = read('src/analysis/mtfVsFreqTab.js');

// _buildLayout must now accept a freqMaxCpmm parameter (explicit c/mm max)
assert(/function\s+_buildLayout\s*\(\s*sample\s*,\s*freqMaxCpmm/.test(tab),
       'R70a : _buildLayout must accept freqMaxCpmm as 2nd arg');

// The call site in _renderInto must pass the c/mm-side freqMax explicitly
assert(/freqMaxCpmm\s*=\s*\(/.test(tab) && /_buildLayout\(\s*sampleForPlot\s*,\s*freqMaxCpmm\s*\)/.test(tab),
       'R70a : _renderInto must capture freqMaxCpmm and pass it to _buildLayout');

// ── 2. R70b — pupil selector logic ────────────────────────────────────────
assert(/pupilIdx\s*:\s*0/.test(tab),
       'R70b : _state must initialise pupilIdx');
assert(/pupilSelected\s*:\s*null/.test(tab),
       'R70b : _state must initialise pupilSelected');
assert(/_refreshPupilSelector\s*\(\)/.test(tab),
       'R70b : tab must define _refreshPupilSelector()');
assert(/mtfvf-pupil/.test(tab),
       'R70b : tab must wire the .mtfvf-pupil button class');
// _pickLatestResult must use _state.pupilIdx (not the hard-coded [0])
assert(/_state\.pupilIdx/.test(tab),
       'R70b : _pickLatestResult must consult _state.pupilIdx');

// Public API must expose refreshPupilSelector
assert(/refreshPupilSelector\s*:/.test(tab),
       'R70b : window.mtfVsFreqTab must expose refreshPupilSelector');

// ── 3. R70b — index.html toolbar pupil bar present ────────────────────────
const html = readHtml();
assert(/id="mtfVsFreqPupilButtons"/.test(html),
       'R70b : index.html must contain the pupil button container id=mtfVsFreqPupilButtons');

// ── 4. R70c — slider must carry the .aiol-slider class ────────────────────
assert(/id="mtfVsFreqVergSlider"[^>]*class="aiol-slider"|class="aiol-slider"[^>]*id="mtfVsFreqVergSlider"/.test(html),
       'R70c : the vergence slider must declare class="aiol-slider"');

// ── 5. R70c — styles/app.css must define .aiol-slider with a concentric SVG thumb
const css = read('styles/app.css');
assert(/input\.aiol-slider/.test(css),
       'R70c : styles/app.css must style input.aiol-slider');
assert(/aiol-slider::-webkit-slider-thumb/.test(css),
       'R70c : styles/app.css must define the webkit thumb');
assert(/data:image\/svg\+xml/.test(css),
       'R70c : the thumb must use an inline SVG data-URI (concentric AIOLsci logo)');
assert(/button\.mtfvf-pupil/.test(css),
       'R70c : styles/app.css must style .mtfvf-pupil buttons');

// ── 6. Cache-bust version bump ────────────────────────────────────────────
assert(/mtfVsFreqTab\.js\?v=R\d+/.test(html),
       'R70/R71 : index.html must carry an R-prefixed cache-bust');

console.log('test_mtf_vs_freq_r70_contract OK');
