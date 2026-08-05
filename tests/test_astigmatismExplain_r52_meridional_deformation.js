'use strict';

const A = require('../src/analysis/astigmatismExplain.js');

function axisDist(a, b) {
  let d = Math.abs((((a % 180) + 180) % 180) - (((b % 180) + 180) % 180));
  return d > 90 ? 180 - d : d;
}

function buildGrid(N, R) {
  const X = new Float64Array(N*N);
  const Y = new Float64Array(N*N);
  const mask = new Uint8Array(N*N);
  let k = 0;
  for (let iy = 0; iy < N; iy++) {
    const y = -R + 2 * R * iy / (N - 1);
    for (let ix = 0; ix < N; ix++) {
      const x = -R + 2 * R * ix / (N - 1);
      X[k] = x; Y[k] = y; mask[k] = (x*x + y*y <= R*R) ? 1 : 0; k++;
    }
  }
  return { X, Y, mask, R_mm: R, nx: N, ny: N };
}

function pureCylinderOPD(grid, cylD, axisDeg) {
  const R = grid.R_mm;
  const c = cylD * R * R / (4 * Math.sqrt(6));
  const a = 2 * axisDeg * Math.PI / 180;
  const coeffs = {
    '2:-2': -c * Math.sin(a),
    '2:2':  -c * Math.cos(a)
  };
  return A.buildOPDFromModes(coeffs, grid, [{ n: 2, m: -2 }, { n: 2, m: 2 }]);
}

(function run() {
  const grid = buildGrid(121, 3.0);
  const opd = pureCylinderOPD(grid, 2.0, 90);
  const md = A.analyzeMeridionalDeformation(opd, grid, { radii_mm: [1.5], maxHarmonic: 8 });
  if (!md.ok || !md.summary) throw new Error('meridional deformation failed');
  if (axisDist(md.summary.n2Axis_deg, 90) > 0.5) throw new Error('n=2 axis wrong: ' + md.summary.n2Axis_deg);
  if (axisDist(md.summary.steepAxis_deg, 90) > 1.0) throw new Error('steep axis wrong: ' + md.summary.steepAxis_deg);
  if (axisDist(md.summary.flatAxis_deg, 0) > 1.0) throw new Error('flat axis wrong: ' + md.summary.flatAxis_deg);
  if (Math.abs(md.summary.orthogonalityBreak_deg) > 0.5) throw new Error('pure cylinder should be orthogonal: ' + md.summary.orthogonalityBreak_deg);
  if (Math.abs(md.summary.hemiAsymmetryHalfRMS_D) > 1e-6) throw new Error('pure cylinder should have no hemimeridian asymmetry');

  // Add asymmetric coma-like OPD. This should not corrupt the n=2 axis, but it
  // should be detected as hemimeridian asymmetry in the vergence profile.
  const fit = A.fitZernikeCoefficientsFromOPD(opd, grid, { nMax: 4 });
  const c = Object.assign({}, fit.coeffs);
  c['3:1'] = 0.35;
  const deformed = A.buildOPDFromModes(c, grid, [
    { n: 2, m: -2 }, { n: 2, m: 2 },
    { n: 3, m: 1 }
  ]);
  const md2 = A.analyzeMeridionalDeformation(deformed, grid, { radii_mm: [1.5], maxHarmonic: 8 });
  if (!md2.ok || !md2.summary) throw new Error('deformed analysis failed');
  if (!(md2.summary.hemiAsymmetryHalfRMS_D > 0.02)) throw new Error('coma-like deformation was not detected');

  console.log('[R52] meridional deformation self-test OK');
})();
