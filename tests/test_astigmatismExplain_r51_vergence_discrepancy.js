'use strict';

const expl = require('../src/analysis/astigmatismExplain.js');

function axisDist(a, b) {
  let d = Math.abs(((a % 180) + 180) % 180 - ((b % 180) + 180) % 180);
  return d > 90 ? 180 - d : d;
}

function makeGrid(N, R) {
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
  const a = axisDeg * Math.PI / 180;
  const coeffs = {
    '2:-2': -c * Math.sin(2*a),
    '2:2':  -c * Math.cos(2*a)
  };
  return expl.buildOPDFromModes(coeffs, grid, [{n:2,m:-2},{n:2,m:2}]);
}

(function run() {
  const grid = makeGrid(121, 3.0);
  const tests = [0, 30, 60, 90, 135, 170];
  for (const axis of tests) {
    const opd = pureCylinderOPD(grid, 2.0, axis);
    const va = expl.analyzeVergenceAxes(opd, grid, { rings_mm: [1.5, 2.5] });
    if (!va.ok) throw new Error('vergence analysis failed: ' + va.reason);
    if (!va.centralVL.ok) throw new Error('central VL failed');
    if (Math.abs(va.centralVL.cyl_D - 2.0) > 0.06) {
      throw new Error(`central VL cyl mismatch axis=${axis}: ${va.centralVL.cyl_D}`);
    }
    if (axisDist(va.centralVL.axis_K2_deg, axis) > 0.8) {
      throw new Error(`central VL axis mismatch: got ${va.centralVL.axis_K2_deg}, expected ${axis}`);
    }
    const r15 = va.rings.find(r => Math.abs(r.radius_mm - 1.5) < 0.1);
    if (!r15 || Math.abs(r15.cyl_D - 2.0) > 0.08 || axisDist(r15.axis_K2_deg, axis) > 1.0) {
      throw new Error(`ring fit mismatch axis=${axis}: ${JSON.stringify(r15)}`);
    }
    const disc = expl.explainK2Discrepancy({
      result: { best: { cyl_D: 3.0, axis_deg: axis }, beamMagnification: { cylinderMagnification: 1.5 } },
      bio: { K1_D: 43, K2_D: 45, K2_axis_deg: axis },
      grid,
      corneaAstig: { cyl_pupil_D: 2.0, axis_positive_cylinder_deg: axis },
      corneaOPDInput: opd
    });
    if (!disc.ok) throw new Error('discrepancy failed');
    if (Math.abs(disc.z2PureCylinder.cyl_iol_D - 3.0) > 1e-9) throw new Error('Z2 IOL scaling failed');
    if (axisDist(disc.z2PureCylinder.axis_deg, axis) > 1e-9) throw new Error('Z2 axis failed');
  }
  console.log('[R51] astigmatismExplain vergence discrepancy self-test OK');
})();
