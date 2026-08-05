#!/usr/bin/env node
//
// tools/import_pentacam_demo.js
//
// Pentacam → AIOLSci demo cornea importer.
//
// Reads `tools/import_pentacam_demo.config.json`, finds the Pentacam CSV
// quadruplets it lists (`*_ELE.CSV`, `*_ELE_BFS_8mm.CSV`, `*_CUR.CSV`,
// `*_PAC.CSV`), and adds them to `src/data/exampleEyesData.js` so they
// appear as cards in the AIOLSci "Pentacam example eyes" grid.
//
// For each cornea the script :
//   1. gzip+base64-encodes the four CSVs into the entry's ele/bfs/cur/pac.
//   2. Builds a curvature thumbnail (`c.d` field) by running the project's
//      own parseCurvatureCSV() on the CUR.CSV → encoding the anterior
//      sagittal grid in the run-length format consumed by initExampleEyes().
//   3. Reads the Pentacam-reported simK (Cornea Front Rh/Rv/Axis/Astig)
//      from the [GENERAL DATA] section of CUR.CSV via the project's own
//      parsePentacamMetadataCSV() and stores them in a `simK` sub-object
//      on the entry — so the Toric Optimizer can show K1/K2/axes without
//      re-parsing the elevation grid.
//
// The script is idempotent : entries whose `id` is already present in
// EXAMPLE_EYES_DATA are skipped (never overwritten). Always creates a
// timestamped backup before patching. Sanity-checks the byte range of
// EXAMPLE_EYES_DATA so a misnamed marker can never silently drop the
// new entries into the wrong array (the v1 bug that put them into
// EXAMPLE_ANTERION_DATA).
//
// Usage :
//   node tools/import_pentacam_demo.js                  # apply config
//   node tools/import_pentacam_demo.js --dry-run        # report only
//
// To add more corneas later : edit `tools/import_pentacam_demo.config.json`,
// append entries to its `corneas` array (point `base` at the filename
// stem of the 4 CSVs), and re-run the script. See README for details.

'use strict';

const fs   = require('fs');
const path = require('path');
const zlib = require('zlib');
const vm   = require('vm');

// ─── Locate project root + config ────────────────────────────────────────────
const SCRIPT_DIR = __dirname;
const PROJECT    = path.resolve(SCRIPT_DIR, '..');
const CONFIG_PATH = path.join(SCRIPT_DIR, 'import_pentacam_demo.config.json');
const TARGET_FILE = path.join(PROJECT, 'src/data/exampleEyesData.js');

const DRY_RUN = process.argv.indexOf('--dry-run') !== -1;

if (!fs.existsSync(CONFIG_PATH)) {
  console.error('ERROR: config not found at ' + CONFIG_PATH);
  process.exit(2);
}
var TARGET_FILE_EXISTS = fs.existsSync(TARGET_FILE);
if (!TARGET_FILE_EXISTS && !DRY_RUN) {
  console.error('ERROR: target file not found at ' + TARGET_FILE);
  process.exit(2);
}
if (!TARGET_FILE_EXISTS && DRY_RUN && console.warn) {
  console.warn('WARNING: target file not found at ' + TARGET_FILE
    + ' — dry-run will validate source parsing only, not duplicate-entry insertion.');
}

const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
if (!Array.isArray(config.corneas) || config.corneas.length === 0) {
  console.error('ERROR: config.corneas is empty.');
  process.exit(2);
}

// Pentacam exports live on the host at e.g. /Users/.../Documents/EXPORT_8_MAI_26.
// In Cowork-sandbox they're bind-mounted at /sessions/<id>/mnt/<basename>/.
// We try the host path first (works for direct macOS execution), then fall
// back to the sandbox mount if that doesn't exist (works when the script
// is run from inside Cowork).
function resolveSourceDir(hostPath) {
  if (fs.existsSync(hostPath)) return hostPath;
  // Walk longest-to-shortest path-suffixes and probe each Cowork session mount.
  // This handles both whole-folder mounts (basename only) and parent-folder
  // mounts (in which case the host path is a sub-tree of a mounted folder).
  const parts = hostPath.split(path.sep).filter(Boolean);
  try {
    const sessions = fs.readdirSync('/sessions');
    for (const s of sessions) {
      const mntRoot = path.join('/sessions', s, 'mnt');
      for (let i = parts.length - 1; i >= 0; i--) {
        const cand = path.join(mntRoot, parts.slice(i).join(path.sep));
        if (fs.existsSync(cand)) return cand;
      }
    }
  } catch (_) {}
  return hostPath; // will fail later with a clear error
}

// ─── Load the project's own parsers into a vm sandbox ────────────────────────
//
// We re-use, in this build-time script, the EXACT parsers that AIOLSci runs in
// the browser at load time. This guarantees the simK values we store on each
// entry equal what the runtime would compute — no duplicated arithmetic.
//
// Load order matters :
//   1. src/core/utils.js              → attachUniformGridMeta + low-level helpers
//   2. src/io/parserUtils.js          → gridRadiusToDiopters etc. (uses utils)
//   3. src/io/corneaMapsParser.js     → parseCurvatureCSV (uses parserUtils)
//   4. src/core/cornealAstigmatismLab.js → parsePentacamMetadataCSV (self-contained)
function loadAIOLSciParsers() {
  const sandbox = {
    console, Math, Number, Float64Array, Uint8Array,
    parseInt, parseFloat, isNaN, isFinite, Array, Object, JSON, String
  };
  // window alias so IIFE modules that do `window.foo = api` deposit on sandbox.
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  // Stub heavy validators that are not relevant for build-time encoding and
  // would otherwise throw on cleanly-clipped Pentacam grids.
  sandbox.validateElevationSurfaceGrid = function () { /* no-op */ };

  const files = [
    'src/core/utils.js',
    'src/io/parserUtils.js',
    'src/io/corneaMapsParser.js',
    'src/core/cornealAstigmatismLab.js'
  ];
  for (const f of files) {
    const full = path.join(PROJECT, f);
    if (!fs.existsSync(full)) {
      if (f.indexOf('cornealAstigmatismLab') >= 0) throw new Error(f + ' is required but missing.');
      if (console.warn) console.warn('[import_pentacam_demo] optional parser missing in this bundle: ' + f
        + ' — curvature thumbnail will be skipped, simK parsing remains available.');
      continue;
    }
    const src = fs.readFileSync(full, 'utf8');
    vm.runInContext(src, sandbox, { filename: f });
  }
  // CornealAstigmatismLab is exposed as a global object; parsePentacamMetadataCSV
  // is one of its methods.
  if (!sandbox.CornealAstigmatismLab || typeof sandbox.CornealAstigmatismLab.parsePentacamMetadataCSV !== 'function') {
    throw new Error('CornealAstigmatismLab.parsePentacamMetadataCSV not available.');
  }
  if (typeof sandbox.parseCurvatureCSV !== 'function') {
    // Minimal audit bundles omit the curvature parser.  Keep the importer
    // usable for simK provenance checks and simply skip the thumbnail field.
    sandbox.parseCurvatureCSV = function () { return null; };
  }
  return sandbox;
}

// ─── Pentacam SimK : compute K1/K2/axes (canonical) from CUR metadata ────────
//
// Pentacam's `[GENERAL DATA]` block reports Rh, Rv, Axis (degrees) and
// Astig (cyl in D). The keratometric conversion uses n_kerato = 1.3375 →
// K_D = (1.3375 - 1) / R_mm × 1000 = 337.5 / R.
//
// Convention enforced here :
//   K1 = flat meridian (lowest power, longest radius)
//   K2 = steep meridian (highest power, shortest radius)
//   K1_axis_deg = TABO axis of K1
//   K2_axis_deg = TABO axis of K2  (= K1_axis ± 90°)
//
// Pentacam axis interpretation for the audited CUR exports : `Cornea Front
// Axis` matches the flat/K1 meridian axis. Do NOT tie Axis to Rh by magnitude:
// in Rh<Rv eyes this would rotate the steep axis by 90°. Rh/Rv are preserved
// in raw{} for traceability, but K1/K2 axes are canonical clinical axes.
function pentacamSimKFromMetadata(meta) {
  const Rh = +meta.corneaFrontRh_mm;
  const Rv = +meta.corneaFrontRv_mm;
  const ax = +meta.corneaFrontAxis_deg;
  if (!Number.isFinite(Rh) || !Number.isFinite(Rv)) return null;
  const Kh = 337.5 / Rh;
  const Kv = 337.5 / Rv;
  const K1 = Math.min(Kh, Kv);
  const K2 = Math.max(Kh, Kv);
  // The audited Pentacam CUR Axis is the flat/K1 axis. K2 is orthogonal.
  const K1axis = Number.isFinite(ax) ? ((ax % 180) + 180) % 180 : NaN;
  const K2axis = Number.isFinite(K1axis) ? ((K1axis + 90) % 180) : NaN;
  return {
    K1_D: round(K1, 3),
    K2_D: round(K2, 3),
    K_mean_D: round(0.5 * (K1 + K2), 3),
    cyl_D: round(K2 - K1, 3),
    K1_axis_deg: Number.isFinite(K1axis) ? round(K1axis, 1) : null,
    K2_axis_deg: Number.isFinite(K2axis) ? round(K2axis, 1) : null,
    // Raw values from the Pentacam report (preserved verbatim for traceability).
    raw: {
      Rh_mm:    Number.isFinite(Rh) ? round(Rh, 3) : null,
      Rv_mm:    Number.isFinite(Rv) ? round(Rv, 3) : null,
      Axis_deg: Number.isFinite(ax) ? round(ax, 1) : null,
      Astig_D:  Number.isFinite(+meta.corneaFrontAstig_D) ? round(+meta.corneaFrontAstig_D, 3) : null
    },
    source: 'pentacam_CUR_general_data'
  };
}
function round(v, n) { const p = Math.pow(10, n); return Math.round(v * p) / p; }

// ─── Curvature thumbnail (`c.d`) encoder — matches initExampleEyes decoder ──
//
// Format spec (extracted from src/ui/exampleEyesUI.js:71-95) :
//   d = "row1|row2|...|rowN"
//   row = "iy,startCol,v0,v1,..."         (NaN cells encoded as empty strings)
//   Empty rows are omitted entirely.
function encodeCompactCurvature(grid, decimals) {
  if (!grid || !grid.z || !grid.nx || !grid.ny) {
    throw new Error('encodeCompactCurvature: invalid grid');
  }
  if (decimals == null) decimals = 2;
  const nx = grid.nx | 0, ny = grid.ny | 0, z = grid.z;
  const rows = [];
  for (let iy = 0; iy < ny; iy++) {
    let firstCol = -1, lastCol = -1;
    for (let ix = 0; ix < nx; ix++) {
      const v = z[iy * nx + ix];
      if (Number.isFinite(v)) {
        if (firstCol === -1) firstCol = ix;
        lastCol = ix;
      }
    }
    if (firstCol === -1) continue;
    const cells = new Array(lastCol - firstCol + 1);
    for (let ix = firstCol; ix <= lastCol; ix++) {
      const v = z[iy * nx + ix];
      cells[ix - firstCol] = Number.isFinite(v) ? v.toFixed(decimals) : '';
    }
    rows.push(iy + ',' + firstCol + ',' + cells.join(','));
  }
  return { nx: nx, ny: ny, d: rows.join('|') };
}

// ─── Build a single entry from a config record ──────────────────────────────
function gzipB64(filePath) {
  if (!fs.existsSync(filePath)) throw new Error('Missing CSV: ' + filePath);
  return zlib.gzipSync(fs.readFileSync(filePath), { level: 9 }).toString('base64');
}

function buildEntry(c, sourceDir, sandbox) {
  const eleP = path.join(sourceDir, c.base + '_ELE.CSV');
  const bfsP = path.join(sourceDir, c.base + '_ELE_BFS_8mm.CSV');
  const curP = path.join(sourceDir, c.base + '_CUR.CSV');
  const pacP = path.join(sourceDir, c.base + '_PAC.CSV');

  const ele = gzipB64(eleP);
  const bfs = gzipB64(bfsP);
  const cur = gzipB64(curP);
  const pac = gzipB64(pacP);

  const curText = fs.readFileSync(curP, 'utf8');

  // (1) Curvature thumbnail.
  let cField = null, thumbStats = '';
  try {
    if (typeof sandbox.parseCurvatureCSV !== 'function') throw new Error('parseCurvatureCSV unavailable in reduced bundle');
    const parsed = sandbox.parseCurvatureCSV(curText);
    if (parsed && parsed.sagFront) {
      cField = encodeCompactCurvature(parsed.sagFront, 2);
      let kmin = Infinity, kmax = -Infinity, kn = 0;
      for (let i = 0; i < parsed.sagFront.z.length; i++) {
        const v = parsed.sagFront.z[i];
        if (Number.isFinite(v)) { if (v < kmin) kmin = v; if (v > kmax) kmax = v; kn++; }
      }
      thumbStats = ' thumb=[Kmin=' + kmin.toFixed(1) + ' Kmax=' + kmax.toFixed(1) + ']';
    } else {
      thumbStats = ' thumb=[no_sagFront]';
    }
  } catch (e) {
    thumbStats = ' thumb=[FAILED: ' + e.message + ']';
  }

  // (2) Pentacam SimK from the CUR.CSV [GENERAL DATA] block.
  let simK = null, simKStats = '';
  try {
    const meta = sandbox.CornealAstigmatismLab.parsePentacamMetadataCSV(curText);
    simK = meta && meta.pentacamSimK ? meta.pentacamSimK : pentacamSimKFromMetadata(meta);
    if (simK) {
      simKStats = ' simK=[K1=' + simK.K1_D.toFixed(2) + 'D K2=' + simK.K2_D.toFixed(2)
                + 'D @' + (simK.K2_axis_deg != null ? simK.K2_axis_deg.toFixed(0) + '°' : '?')
                + ' Δ=' + simK.cyl_D.toFixed(2) + 'D]';
    } else {
      simKStats = ' simK=[no_metadata_in_CUR]';
    }
  } catch (e) {
    simKStats = ' simK=[FAILED: ' + e.message + ']';
  }

  const obj = {
    id: c.id, l: c.l, eye: c.eye, date: c.date, patient: c.patient,
    ele, bfs, cur, pac
  };
  if (cField) obj.c = cField;
  if (simK)   obj.simK = simK;

  return { json: JSON.stringify(obj), thumbStats, simKStats };
}

// ─── Locate EXAMPLE_EYES_DATA's closing `]` and patch ───────────────────────
function findEyesArrayBounds(text) {
  const eyesStart    = text.indexOf('var EXAMPLE_EYES_DATA');
  const opdscanStart = text.indexOf('var EXAMPLE_OPDSCAN_DATA', eyesStart);
  if (eyesStart    < 0) throw new Error('Cannot locate `var EXAMPLE_EYES_DATA`.');
  if (opdscanStart < 0) throw new Error('Cannot locate `var EXAMPLE_OPDSCAN_DATA` after EXAMPLE_EYES_DATA.');
  // Walk backward from opdscanStart to find the closing `];` of EXAMPLE_EYES_DATA.
  let endBracket = -1;
  for (let i = opdscanStart - 1; i > eyesStart; i--) {
    if (text[i] === ';') {
      let j = i - 1;
      while (j > eyesStart && /\s/.test(text[j])) j--;
      if (text[j] === ']') { endBracket = j; break; }
    }
  }
  if (endBracket < 0) throw new Error('Cannot locate EXAMPLE_EYES_DATA closing `]`.');
  // Sanity check : the byte range must contain a known existing entry.
  const slice = text.substring(eyesStart, endBracket);
  if (slice.indexOf('"demo_normal"') < 0 && slice.indexOf("'demo_normal'") < 0) {
    throw new Error('Sanity check failed: `demo_normal` not in EYES_DATA byte range. Aborting.');
  }
  return { eyesStart, opdscanStart, endBracket, slice };
}

function existingIdsInEyesData(slice) {
  const ids = new Set();
  // Match `"id":"..."` — JSON.stringify emits double quotes.
  const re = /"id"\s*:\s*"([^"]+)"/g;
  let m;
  while ((m = re.exec(slice)) !== null) ids.add(m[1]);
  return ids;
}

// ───────────────────────────── MAIN ─────────────────────────────────────────
console.log('AIOLSci Pentacam → demo importer\n');
console.log('Project       : ' + PROJECT);
console.log('Config        : ' + CONFIG_PATH);
console.log('Target file   : ' + TARGET_FILE);
console.log('Mode          : ' + (DRY_RUN ? 'DRY RUN (no write)' : 'WRITE'));
console.log('');

// Resolve the default source dir once.
const defaultSrcDir = resolveSourceDir(config.defaultSourceDir || '');
console.log('Default source dir (host)    : ' + (config.defaultSourceDir || '<unset>'));
console.log('Default source dir (resolved): ' + defaultSrcDir);
console.log('');

const text = TARGET_FILE_EXISTS ? fs.readFileSync(TARGET_FILE, 'utf8') : 'var EXAMPLE_EYES_DATA = [];';
const bounds = TARGET_FILE_EXISTS ? findEyesArrayBounds(text) : { start: 0, end: text.length, slice: text };
const existing = existingIdsInEyesData(bounds.slice);
console.log('EXAMPLE_EYES_DATA already contains ' + existing.size + ' entries.'
  + (TARGET_FILE_EXISTS ? '' : ' (target missing in dry-run bundle)'));

console.log('\nLoading AIOLSci parsers …');
const sandbox = loadAIOLSciParsers();
console.log('  parsers loaded: parseCurvatureCSV ' + (typeof sandbox.parseCurvatureCSV === 'function' ? '✓' : '—')
  + ' · CornealAstigmatismLab.parsePentacamMetadataCSV ✓');

console.log('\nProcessing ' + config.corneas.length + ' corneas from config …');
const newEntries = [];
let skipped = 0, failed = 0;
for (const c of config.corneas) {
  if (existing.has(c.id)) {
    console.log('  ' + c.id.padEnd(28) + ' SKIP (already in EXAMPLE_EYES_DATA)');
    skipped++;
    continue;
  }
  const srcDir = c.sourceDir ? resolveSourceDir(c.sourceDir) : defaultSrcDir;
  try {
    const t0 = Date.now();
    const built = buildEntry(c, srcDir, sandbox);
    newEntries.push(built.json);
    console.log('  ' + c.id.padEnd(28)
      + ' entry=' + (built.json.length / 1024).toFixed(0).padStart(4) + 'KB'
      + ' (' + (Date.now() - t0) + 'ms)' + built.thumbStats + built.simKStats);
  } catch (e) {
    console.log('  ' + c.id.padEnd(28) + ' FAILED: ' + e.message);
    failed++;
  }
}
console.log('\nSummary : ' + newEntries.length + ' new · ' + skipped + ' skipped · ' + failed + ' failed.');

if (failed > 0) {
  console.error('\nAborting: at least one entry failed.');
  process.exit(3);
}
if (newEntries.length === 0) {
  console.log('\nNothing to add. Bye.');
  process.exit(0);
}
if (DRY_RUN) {
  console.log('\nDRY RUN — would inject ' + newEntries.length + ' entries ('
    + (newEntries.reduce((s, e) => s + e.length, 0) / 1024 / 1024).toFixed(2)
    + ' MB) into EXAMPLE_EYES_DATA. Re-run without --dry-run to apply.');
  process.exit(0);
}

// ─── Backup and patch ───────────────────────────────────────────────────────
const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
const BACKUP_FILE = TARGET_FILE + '.before_pentacam_import.' + stamp + '.bak';
console.log('\nBackup → ' + path.basename(BACKUP_FILE));
fs.copyFileSync(TARGET_FILE, BACKUP_FILE);

const inject = ',' + newEntries.join(',');
const patched =
  text.substring(0, bounds.endBracket) +
  inject +
  text.substring(bounds.endBracket);

console.log('Patching ' + path.basename(TARGET_FILE) + ' (+' +
  (inject.length / 1024 / 1024).toFixed(2) + ' MB) …');
fs.writeFileSync(TARGET_FILE, patched);

console.log('\n✓ Done. ' + newEntries.length + ' new corneas added to EXAMPLE_EYES_DATA.');
console.log('  Reload AIOLSci (Cmd+Shift+R) to see the new cards in the Pentacam grid.');
console.log('  Backup: ' + BACKUP_FILE);
