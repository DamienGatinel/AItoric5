// test_r385_cornea_edge_sanity_contract.js
//
// R385 (audit Shimon OD 2022-10-25) — pentacamParser must REJECT the
// Pentacam-shipped Cornea-Edge fit when the resulting centre is > 8 mm
// from the corneal apex.
//
// Root cause: some Pentacam exports leave the "Cornea Center Pos X (related
// to apex, [mm])" / "Cornea Center Pos Y (related to apex, [mm])" fields
// EMPTY. When that happens, the Left/Right Cornea-Edge µm values (which
// live in the image-sensor frame, not apex-relative, despite the section
// label) are read verbatim by the parser and yield an absurd limbus centre
// at ~(217, -215) mm off the apex. Downstream simulation then places the
// pupil / IOL / raytrace geometry hundreds of mm off, and the sim crashes.
//
// This test builds a minimal synthetic Pentacam-like CSV whose Cornea-Edge
// values would yield a limbus centre >>10 mm from apex, feeds it through
// the parser's inner _extractBiometry pathway (via the public
// parsePentacamCSV entry point), and asserts:
//   1) The parser must NOT return a limbusFitPentacam.
//   2) The rejection reason must be logged with the R385 marker.
//   3) A companion synthetic CSV whose Cornea-Edge sits at a sane centre
//      (<< 1 mm) must still be accepted (regression sanity).
//
// The test is source-only; no runtime image data is required.
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const MODULES = [
  'src/core/utils.js',
  'src/core/opticsPipeline.js',
  'src/io/parserUtils.js',
  'src/io/corneaMapsParser.js',
  'src/core/pupillaryAxis.js',
  'src/io/pentacamParser.js',
];

// Load and run all modules in a fresh vm context so function declarations
// become globals we can call.
const script = MODULES.map(m => fs.readFileSync(path.join(REPO_ROOT, m), 'utf8')).join('\n');
const logs = [];
const ctx = {
  console: {
    log:   (...a) => logs.push(a.join(' ')),
    info:  (...a) => logs.push('[info] '  + a.join(' ')),
    warn:  (...a) => logs.push('[warn] '  + a.join(' ')),
    error: (...a) => logs.push('[error] ' + a.join(' ')),
  },
  performance: { now: () => Date.now() },
  TextDecoder, TextEncoder,
};
vm.createContext(ctx);
vm.runInContext(script, ctx);

// ─────────────────────────────────────────────────────────────────────
//  Fixture 1 — synthetic 141×141 elevation matrix with three sections
//  (FRONT, BACK, BACK related to FRONT) plus a header block whose
//  Left/Right Cornea-Edge points sit at ~(210, -215) mm from origin.
//  All grid values are zero (analytical apex), so front.validPct == 100.
// ─────────────────────────────────────────────────────────────────────

function _xAxis() {
  const parts = [];
  for (let i = 0; i < 141; i++) parts.push((-7 + 0.1 * i).toFixed(3));
  return parts.join(';');
}
const X_AXIS = _xAxis();

function _emptyMatrix(sectionLabel) {
  const rows = [];
  rows.push(sectionLabel + ';' + X_AXIS + ';');
  for (let iy = 0; iy < 141; iy++) {
    const y = (7 - 0.1 * iy).toFixed(3);
    const cells = new Array(141).fill('0').join(';');
    rows.push(y + ';' + cells + ';');
  }
  return rows.join('\r\n');
}

function _buildCsv(leftPts, rightPts) {
  const parts = [
    _emptyMatrix('FRONT'),
    _emptyMatrix('BACK'),
    _emptyMatrix('BACK related to FRONT'),
    '',
    'Name;Pentacam;',
    'LastName;Test;',
    'FirstName;Synthetic;',
    'Eye;OD;',
    'ACD;3.0;',
    'HWTW;5.5;',
    // R385: apex-relative pos deliberately EMPTY, as seen in the Shimon file
    'Cornea Center Pos X (related to apex, [mm]);;',
    'Cornea Center Pos Y (related to apex, [mm]);;',
    'Iris Image mm per Pixel;0.0210;',
    'Left Cornea-Edge X (related to Apex, [um]);Left Cornea-Edge Y (related to Apex, [um]);',
  ];
  for (const p of leftPts) parts.push(p[0] + ';' + p[1] + ';');
  parts.push('');
  parts.push('Right Cornea-Edge X (related to Apex, [um]);Right Cornea-Edge Y (related to Apex, [um]);');
  for (const p of rightPts) parts.push(p[0] + ';' + p[1] + ';');
  return parts.join('\r\n');
}

// Absurd fixture: 20 left + 20 right points around image-sensor coord
// (~212 000, -214 000) µm — mimics the Shimon Pentacam CSV.
const leftAbsurd = [], rightAbsurd = [];
for (let k = 0; k < 20; k++) {
  const theta = -Math.PI/2 + 0.1 * k;
  leftAbsurd.push([
    Math.round(212631 + 1000 * Math.cos(theta)),
    Math.round(-215000 + 1000 * Math.sin(theta)),
  ]);
  rightAbsurd.push([
    Math.round(222931 + 1000 * Math.cos(theta)),
    Math.round(-215000 + 1000 * Math.sin(theta)),
  ]);
}

// Sane fixture: 20 left + 20 right points around a real 5.5 mm limbus
const leftSane = [], rightSane = [];
for (let k = 0; k < 20; k++) {
  const theta = Math.PI - 0.15 * k;   // left half
  leftSane.push([
    Math.round(1000 * 5.5 * Math.cos(theta)),
    Math.round(1000 * 5.5 * Math.sin(theta)),
  ]);
  const theta2 = -0.15 * k;           // right half
  rightSane.push([
    Math.round(1000 * 5.5 * Math.cos(theta2)),
    Math.round(1000 * 5.5 * Math.sin(theta2)),
  ]);
}

// ─────────────────────────────────────────────────────────────────────
//  Test 1 — parser must reject the absurd Cornea-Edge fit
// ─────────────────────────────────────────────────────────────────────
logs.length = 0;
let elev;
try {
  elev = ctx.parsePentacamCSV(_buildCsv(leftAbsurd, rightAbsurd), 'R385_absurd.CSV');
} catch (e) {
  assert.fail('parsePentacamCSV should not throw on absurd Cornea-Edge — ' + e.message);
}

const rejectionLogged = logs.some(l => /R385.*Cornea-Edge fit rejected/i.test(l));
assert.strictEqual(rejectionLogged, true,
  'R385: parser must log an INFO line when rejecting an absurd Cornea-Edge fit ' +
  '(> 8 mm from apex). Logs seen: ' + logs.filter(l => l.includes('R385') || l.includes('Cornea')).join(' | '));

const limbusFit = elev && elev._pentacamHeader && elev._pentacamHeader.limbusFitPentacam;
assert.strictEqual(limbusFit, null,
  'R385: pentacamHeader.limbusFitPentacam must be null after R385 rejection ' +
  '(actually got: ' + JSON.stringify(limbusFit) + ')');

// ─────────────────────────────────────────────────────────────────────
//  Test 2 — regression: sane Cornea-Edge fits must still be accepted
// ─────────────────────────────────────────────────────────────────────
logs.length = 0;
elev = ctx.parsePentacamCSV(_buildCsv(leftSane, rightSane), 'R385_sane.CSV');

const rejectionLoggedSane = logs.some(l => /R385.*Cornea-Edge fit rejected/i.test(l));
assert.strictEqual(rejectionLoggedSane, false,
  'R385: a SANE Cornea-Edge fit (|cx|, |cy| < 1 mm) must NOT trigger the R385 rejection.');

const saneFit = elev && elev._pentacamHeader && elev._pentacamHeader.limbusFitPentacam;
assert.ok(saneFit !== null,
  'R385: sane fixture must produce a non-null limbusFitPentacam (regression check). ' +
  'Logs: ' + logs.slice(-5).join(' | '));
assert.ok(Math.abs(saneFit.cx_mm) < 1,
  'R385: sane fixture cx must be within ±1 mm (got ' + saneFit.cx_mm + ')');
assert.ok(Math.abs(saneFit.cy_mm) < 1,
  'R385: sane fixture cy must be within ±1 mm (got ' + saneFit.cy_mm + ')');
assert.ok(saneFit.R_mean_mm > 4.5 && saneFit.R_mean_mm < 8.5,
  'R385: sane fixture R must be 4.5-8.5 mm (got ' + saneFit.R_mean_mm + ')');

// ─────────────────────────────────────────────────────────────────────
//  Test 3 — source anchor: R385 marker must be present in parser
// ─────────────────────────────────────────────────────────────────────
const parserSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/io/pentacamParser.js'), 'utf8');
assert.ok(parserSrc.includes('R385'),
  'R385: pentacamParser.js must carry the R385 anchor comment.');
assert.ok(/Math\.abs\(limbusFitPentacam\.cx_mm\)\s*>\s*8/.test(parserSrc),
  'R385: pentacamParser.js must guard on |cx| > 8 mm.');
assert.ok(/Math\.abs\(limbusFitPentacam\.cy_mm\)\s*>\s*8/.test(parserSrc),
  'R385: pentacamParser.js must guard on |cy| > 8 mm.');

console.log('test_r385_cornea_edge_sanity_contract OK');
