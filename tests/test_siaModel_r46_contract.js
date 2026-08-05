'use strict';
const sia = require('../src/core/siaModel.js');
const opt = require('../src/analysis/toricOptimizer.js');

function buildGrid(diamMm, N) {
  const R = diamMm / 2;
  const X = new Float64Array(N*N), Y = new Float64Array(N*N), mask = new Uint8Array(N*N);
  const x = new Float64Array(N), y = new Float64Array(N);
  for (let i=0;i<N;i++) { x[i] = -R + 2*R*i/(N-1); y[i] = -R + 2*R*i/(N-1); }
  for (let j=0;j<N;j++) for (let i=0;i<N;i++) {
    const k=j*N+i; X[k]=x[i]; Y[k]=y[j]; mask[k]=(X[k]*X[k]+Y[k]*Y[k]<=R*R)?1:0;
  }
  return { x, y, X, Y, mask, nx:N, ny:N, R_mm:R, gridN:N };
}
function axisDiff(a,b){ let d=Math.abs((((a-b)%180)+180)%180); return Math.min(d,180-d); }
const g = buildGrid(4, 81);
[0,45,90,135].forEach(axis => {
  const delta = sia.buildCornealAstigOPD(g, 1.0, axis);
  const est = opt.estimatePositiveCylinderFromOPD(delta, g, { astigFitMaxOrder:4 });
  if (!est.ok || Math.abs(est.cyl_D - 1.0) > 0.02 || axisDiff(est.axis_positive_cylinder_deg, axis) > 0.6) {
    console.error({ axis, est });
    process.exit(1);
  }
});
const disabled = sia.prepareToricOptimizerOptions({ corneaOPD: new Float64Array(4), grid: {x:[0,1],y:[0,1]} }, { enabled:false });
if (!disabled.corneaOPD || disabled.plannedSIA.enabled !== false) process.exit(2);
console.log('test_siaModel_r46_contract OK');
