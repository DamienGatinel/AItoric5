'use strict';

// Behavioural contract for the AIOLcustom-parity posterior smoother. The
// authoritative absolute posterior surface and its complete quadratic carrier
// must survive smoothing; only its high-frequency residual may change.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..', '..');
const parserPath = path.join(root, 'src', 'io', 'parserUtils.js');
const source = fs.readFileSync(parserPath, 'utf8') + '\n' +
  'globalThis.__posteriorTest = {' +
  ' fit: _fitPosteriorQuadraticTrend,' +
  ' smooth: gaussianSmooth2DPreserveQuadratic,' +
  ' apply: maybeSmoothPosterior };';

const storage = {
  getItem(key) {
    if (key === 'aiolsci_smooth_posterior') return '1';
    if (key === 'aiolsci_smooth_posterior_sigma_um') return '100';
    return null;
  }
};
const context = {
  console: { info() {}, warn() {} },
  Float64Array,
  Number,
  Math,
  Object,
  Array,
  JSON,
  localStorage: storage,
  window: { localStorage: storage }
};
context.globalThis = context;
vm.createContext(context);
vm.runInContext(source, context, { filename: parserPath });
const api = context.__posteriorTest;

function assert(ok, message) {
  if (!ok) throw new Error('R469 posterior-smoothing contract: ' + message);
}

const nx = 61, ny = 61, step = 0.1;
const x = new Float64Array(nx), y = new Float64Array(ny);
for (let i = 0; i < nx; i++) x[i] = (i - 30) * step;
for (let i = 0; i < ny; i++) y[i] = (i - 30) * step;
const frontZ = new Float64Array(nx * ny);
const backZ = new Float64Array(nx * ny);
const brfZ = new Float64Array(nx * ny);
for (let iy = 0; iy < ny; iy++) for (let ix = 0; ix < nx; ix++) {
  const idx = iy * nx + ix, xx = x[ix], yy = y[iy];
  frontZ[idx] = 0.012 + 0.001 * xx - 0.0005 * yy + 0.020 * xx*xx + 0.001 * xx*yy + 0.017 * yy*yy;
  // Deliberately different absolute posterior carrier plus spatial noise.
  backZ[idx] = 0.528 - 0.0007 * xx + 0.0003 * yy + 0.014 * xx*xx - 0.0025 * xx*yy + 0.010 * yy*yy
    + 0.0007 * Math.sin(17 * xx + 5 * yy) + 0.0004 * Math.cos(9 * yy - 4 * xx);
  // Deliberately NOT back-front, reproducing the dual-map Pentacam condition.
  brfZ[idx] = -0.006 + 0.003 * xx*xx + 0.0004 * xx*yy - 0.002 * yy*yy
    + 0.0002 * Math.sin(13 * xx - 2 * yy);
  if ((ix === 12 && iy >= 20 && iy <= 24) || (ix === 44 && iy === 33)) {
    backZ[idx] = NaN;
    brfZ[idx] = NaN;
  }
}
const surface = z => ({ x, y, nx, ny, z });
const beforeBack = new Float64Array(backZ);
const beforeBrf = new Float64Array(brfZ);
const beforeFit = api.fit(beforeBack, surface(beforeBack), null);
const out = {
  front: surface(frontZ),
  back: surface(backZ),
  backRelFront: surface(brfZ)
};
api.apply(out, 'pentacam_contract');
const afterFit = api.fit(out.back.z, out.back, beforeBack);

assert(beforeFit && afterFit, 'quadratic fit failed');
let maxCarrierDelta = 0;
for (let i = 0; i < 6; i++) {
  maxCarrierDelta = Math.max(maxCarrierDelta, Math.abs(beforeFit.coeff[i] - afterFit.coeff[i]));
}
assert(maxCarrierDelta < 1e-10, 'quadratic carrier changed by ' + maxCarrierDelta);
assert(out.back._R93smoothed.sourceSurface === 'authoritative_absolute_posterior',
  'authoritative absolute posterior was not selected');
assert(out.back._R93smoothed.lowOrderPreserved === 'least_squares_quadratic_on_original_finite_support',
  'preservation method is not declared');

let changed = 0;
for (let i = 0; i < beforeBack.length; i++) {
  assert(Number.isFinite(beforeBack[i]) === Number.isFinite(out.back.z[i]),
    'absolute-posterior finite support changed at ' + i);
  if (Number.isFinite(beforeBack[i])) {
    const deltaAbs = out.back.z[i] - beforeBack[i];
    const deltaRel = out.backRelFront.z[i] - beforeBrf[i];
    assert(Math.abs(deltaAbs - deltaRel) < 1e-12,
      'relative companion map did not receive the same residual delta at ' + i);
    if (Math.abs(deltaAbs) > 1e-8) changed++;
  }
}
assert(changed > 100, 'smoothing did not remove high-frequency residual');

// The astigmatic quadratic proxy is exactly invariant; this is stronger than
// the requested <0.02-D smoothing ON/OFF clinical tolerance.
const astigProxy = fit => Math.hypot(fit.coeff[3] - fit.coeff[5], fit.coeff[4]);
assert(Math.abs(astigProxy(beforeFit) - astigProxy(afterFit)) < 1e-10,
  'low-order astigmatism changed under smoothing');

console.log('PASS R469 absolute-posterior quadratic-preserving smoothing contract');
