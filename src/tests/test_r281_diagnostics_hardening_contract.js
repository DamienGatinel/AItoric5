'use strict';
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '../..');
// R281a is shared verbatim by AIOLsci, AItoric4 and AIOLab. The two SOURCE
// files are mandatory everywhere; the two TOOL files live in tools/ in AIOLsci
// and tools_v1/ in the sibling apps, and r257 was never ported to the siblings.
// A tool that is absent from a given repository is reported as SKIP with its
// reason — never silently ignored, never counted as a pass.
function readRequired(p){ return fs.readFileSync(path.join(root,p),'utf8'); }
function readOptional(names){
  for (const n of names) {
    const f = path.join(root, n);
    if (fs.existsSync(f)) return { found:true, name:n, text:fs.readFileSync(f,'utf8') };
  }
  return { found:false, name:names[0], text:null };
}
let passed = 0, skipped = 0;
function check(c,m){ if(!c) throw new Error(m); passed++; console.log('PASS  '+m); }
function checkIf(src,c,m){
  if(!src.found){ skipped++; console.log('SKIP  '+m+'  ['+src.name+' absent de ce dépôt]'); return; }
  check(c(),m);
}
const tr = readRequired('src/analysis/iolPlaneTransportPropagate.js');
const op = readRequired('src/core/optics.js');
const g     = readOptional(['tools/r257_psf_mtf_gate.js', 'tools_v1/r257_psf_mtf_gate.js']);
const trace = readOptional(['tools/r280_v1_full_trace.js', 'tools_v1/r280_v1_full_trace.js']);
check(tr.includes('astigNoiseFloor') && tr.includes('amplRatioValid'),
  'spherical astigmatism ratio is guarded against noise/noise division');
check(op.includes('nOutsideMask') && op.includes('nRejectedNonFinite'),
  'outside-mask grid nodes have a dedicated landing diagnostic');
checkIf(g, () => /GRIDN=128(\D|$)/.test(g.text), 'R257 uses a radix-2-compatible pupil grid');
checkIf(g, () => g.text.includes('const c=m>>1') && g.text.includes('const dc=mtf[c*m+c]'),
  'R257 samples the FFT-shifted MTF around its centred DC');
checkIf(trace, () => trace.text.includes("return 'n/a'") && trace.text.includes('hors masque='),
  'R280 trace prints invalid ratios as n/a and separates outside-mask nodes');
console.log('R281 diagnostics hardening contract OK  ('+passed+' checks, '+skipped+' skipped)');
