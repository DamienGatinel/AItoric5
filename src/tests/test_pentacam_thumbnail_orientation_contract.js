// Regression contract for Pentacam example-eye thumbnails.
//
// The compact sagittal-curvature map displayed on the home page must use the
// same increasing-Y grid convention as parseCurvatureCSV(). Historical
// compact maps were stored in raw Pentacam row order and appeared vertically
// mirrored, most visibly for KC (CXL).
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..', '..');
const ctx = {
  window: {},
  console: { log() {}, info() {}, warn() {}, error() {} },
  Float64Array, Math, Number, Array, Object, parseFloat, parseInt, isNaN, Infinity
};
vm.createContext(ctx);
for (const file of [
  'src/core/utils.js',
  'src/io/parserUtils.js',
  'src/io/corneaMapsParser.js',
  'src/data/exampleEyesData.js'
]) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), ctx, { filename: file });
}

function decompress(payload) {
  if (!payload || payload === 'DEMO') return null;
  const bytes = Buffer.from(payload, 'base64');
  return (bytes[0] === 0x1f && bytes[1] === 0x8b ? zlib.gunzipSync(bytes) : bytes)
    .toString('utf8');
}

function decodeCompact(compact) {
  const grid = new Float64Array(compact.nx * compact.ny);
  grid.fill(NaN);
  for (const row of compact.d.split('|')) {
    if (!row) continue;
    const cells = row.split(',');
    const iy = Number(cells[0]);
    const firstX = Number(cells[1]);
    for (let index = 2; index < cells.length; index++) {
      if (cells[index] === '') continue;
      const ix = firstX + index - 2;
      const value = Number(cells[index]);
      if (ix >= 0 && ix < compact.nx && Number.isFinite(value)) {
        grid[iy * compact.nx + ix] = value;
      }
    }
  }
  return grid;
}

function rmse(compactGrid, compact, parsed, flipY) {
  let count = 0;
  let squaredError = 0;
  const width = Math.min(compact.nx, parsed.nx);
  const height = Math.min(compact.ny, parsed.ny);
  for (let iy = 0; iy < height; iy++) {
    const parsedY = flipY ? parsed.ny - 1 - iy : iy;
    for (let ix = 0; ix < width; ix++) {
      const a = compactGrid[iy * compact.nx + ix];
      const b = parsed.z[parsedY * parsed.nx + ix];
      if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
      const error = a - b;
      squaredError += error * error;
      count++;
    }
  }
  return count ? Math.sqrt(squaredError / count) : Infinity;
}

let checked = 0;
for (const eye of ctx.EXAMPLE_EYES_DATA) {
  const curvatureText = decompress(eye.cur);
  if (!curvatureText || !eye.c || !eye.c.d) continue;
  const parsed = ctx.parseCurvatureCSV(curvatureText).sagFront;
  const compact = decodeCompact(eye.c);
  const direct = rmse(compact, eye.c, parsed, false);
  const mirrored = rmse(compact, eye.c, parsed, true);
  assert.ok(direct < 0.15,
    `${eye.id}: compact curvature differs from full sagittal map (RMSE=${direct.toFixed(4)} D)`);
  assert.ok(direct <= mirrored + 1e-9,
    `${eye.id}: compact curvature is vertically mirrored (direct=${direct.toFixed(4)}, mirrored=${mirrored.toFixed(4)} D)`);
  checked++;
}
assert.ok(checked >= 30, `Expected at least 30 full Pentacam examples, checked ${checked}`);

const kc = ctx.EXAMPLE_EYES_DATA.find(eye => eye.id === 'demo_kc');
const bfs = ctx.parseElevationBFS(decompress(kc.bfs));
assert.strictEqual(bfs.radiusFront, 7.2, 'KC BFS anterior radius must be parsed');
assert.strictEqual(bfs.radiusBack, 5.98, 'KC BFS posterior radius must be parsed');

console.log(`PASS: ${checked} Pentacam thumbnails share the full-map Y orientation; KC BFS radii parsed.`);
