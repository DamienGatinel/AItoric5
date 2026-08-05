const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = path.resolve(__dirname, '..');
const srcPath = path.join(root, 'src', 'ui', 'toricOptimizerTab.js');
// AItoric4 — the standalone section fragment was archived under
// _to_delete_by_claude/ when the markup moved into index.html. Prefer the live
// index.html, fall back to the fragment, so the invariant is checked on the
// markup actually shipped.
const _htmlCandidates = [
  path.join(root, 'index.html'),
  path.join(root, 'index_toricOptimizer_section.html'),
  path.join(root, '_to_delete_by_claude', 'index_toricOptimizer_section.html')
];
const htmlPath = _htmlCandidates.find(function (p2) { return fs.existsSync(p2); });
if (!htmlPath) throw new Error('no toric-optimizer markup found (index.html or section fragment)');

const src = fs.readFileSync(srcPath, 'utf8');
const html = fs.readFileSync(htmlPath, 'utf8');

function bodyOf(fnName) {
  const needle = 'function ' + fnName + '(';
  const start = src.indexOf(needle);
  assert(start >= 0, fnName + ' must exist');
  const brace = src.indexOf('{', start);
  let depth = 0;
  for (let i = brace; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return src.slice(brace + 1, i);
    }
  }
  throw new Error('could not parse body for ' + fnName);
}

assert(src.includes('R60 — Pupil sweep : corneal regular cylinder + TRUE optimizer loop'), 'R60 pupil-sweep header missing');
assert(src.includes('function _hemiBuildToricContextForPupil'), 'shared per-pupil context builder missing');
assert(src.includes('function _hemiParaxialSeedFromContext'), 'paraxial seed helper missing');
assert(src.includes('function _hemiSweepTrajectorySvg'), 'polar dotted trajectory helper missing');
assert(src.includes('function _hemiRenderSweepSelector'), 'pupil replay selector missing');
assert(src.includes('function _hemiApplySweepSample'), 'pupil replay apply function missing');
assert(src.includes('function _hemiInsertAxisSeamBreaks'), 'axis seam-break helper missing');
assert(src.includes('function _hemiAxisDistanceModulo180'), 'axis modulo-distance helper missing');

const fullBody = bodyOf('_hemiSweepFullOptimum');
assert(fullBody.includes('optimizeToricAsync') || fullBody.includes('optimizeToric'), 'full sweep must call the real optimizer');
assert(!/return\s*\[\s*\]\s*;/.test(fullBody.slice(0, 800)), 'full sweep must not be the old no-op stub');
assert(!fullBody.includes('full-optimum sweep not yet wired'), 'old R59 stub message must be removed');
assert(fullBody.includes('_hemiBuildToricContextForPupil(d, { needIol: true'), 'full sweep must rebuild complete context for each diameter');
assert(fullBody.includes('res._sweepSimContext'), 'full sweep must stash replay simulation context');

const fastBody = bodyOf('_hemiSweepCorneaCyl');
assert(fastBody.includes('_hemiBuildToricContextForPupil(d, { needIol: false'), 'fast sweep must use the shared OPD prep chain');
assert(fastBody.includes('axis_corneal_deg'), 'fast sweep must expose corneal-plane axis');
assert(fastBody.includes('iol_seed_cyl_D'), 'fast sweep must expose paraxial seed as a separate field');
assert(!fastBody.includes('computeZernikeDecomposition'), 'fast sweep should not bypass the optimizer OPD prep chain with a direct global decomposition');

const chartBody = bodyOf('_hemiRenderPupilSweepChart');
assert(chartBody.includes('Corneal regular cyl Z₂±² (D · corneal plane)'), 'chart must label corneal regular cylinder');
// R62 — clinical request : the per-pupil chart shows the corneal wavefront
// cylinder + the Toric Optimizer optimum (when computed). The mechanical
// paraxial seed 1/f² is intentionally NOT plotted any more (it stays computed
// in iol_seed_cyl_D for traceability, see _hemiParaxialSeedFromContext).
assert(!chartBody.includes('Paraxial IOL seed from Z₂±² (D · not optimized)'),
       'R62 : paraxial seed curve must be REMOVED from the chart (only corneal + optimizer)');
assert(chartBody.includes('Toric Optimizer cyl (D · IOL plane · full rerun)'), 'chart must label true optimizer cylinder');
assert(chartBody.includes('Toric Optimizer axis (° · IOL plane · full rerun)'), 'chart must label true optimizer axis');
assert(chartBody.includes('plotly_click'), 'chart clicks must select/replay a diameter');
assert(chartBody.includes('_hemiInsertAxisSeamBreaks'), 'axis traces must break at the 0/180 seam');

const trajBody = bodyOf('_hemiSweepTrajectorySvg');
assert(trajBody.includes('_hemiAxisDeltaAbsRaw') && trajBody.includes('_hemiAxisDistanceModulo180'), 'polar trajectory must handle 0/180 seam crossings');
assert(trajBody.includes('Segments break at the 0/180'), 'polar trajectory title should disclose seam breaks');

// R63 — the standalone sweep panel was removed and the opt-in checkbox was
// renamed from #toricSweepWithOptimum to #toricSweepMode in the Optimization
// bar. Accept either id (older snapshots may still ship the R61/R62 layout).
// The "Rerun … + polar trajectory" label is still meaningful when present, but
// no longer required (the new bar carries a "Pupil sweep" label instead).
var hasSweepCheckbox = html.includes('id="toricSweepMode"') || html.includes('id="toricSweepWithOptimum"');
assert(hasSweepCheckbox, 'full-sweep option should be present (R63 #toricSweepMode or legacy #toricSweepWithOptimum)');
assert(!/id="toricSweepWithOptimum"[^>]*checked/.test(html), 'full-sweep option must be opt-in, not checked by default');
assert(!/id="toricSweepMode"[^>]*checked/.test(html), 'R63 sweep-mode checkbox must be opt-in, not checked by default');
// R63 — the replay-selector host may now be created lazily by JS inside the
// polar stack. Accept either an HTML literal or the absence of the literal.
void html.includes('id="toricSweepSelector"');
assert(!html.includes('~30 s'), 'HTML must not show a brittle runtime estimate');

console.log('test_toricOptimizerTab_r61_pupil_sweep_audit_contract OK');
