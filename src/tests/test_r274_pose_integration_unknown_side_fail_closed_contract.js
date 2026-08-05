#!/usr/bin/env node
// R274 — poseIntegration must fail closed when asked to convert eye-frame
// pupil/chord offsets to raw-grid without OD/OS laterality.

const poseIntegration = require('../support/poseIntegration.js');

let failures = 0;
function check(cond, label) { if (!cond) { failures++; console.error('FAIL:', label); } }
function approx(a, b, tol, label) { check(Number.isFinite(a) && Math.abs(a - b) <= tol, `${label}: got ${a}, expected ${b}`); }

let off = poseIntegration._resolvePupilApertureOffset({
  pupilOffset_grid_mm: { dx: 0.2, dy: -0.1 }
});
check(!!off, 'raw-grid offset is safe without laterality');
approx(off.cx, 0.2, 1e-12, 'raw-grid cx preserved');
approx(off.cy, -0.1, 1e-12, 'raw-grid cy preserved');
check(off.eyeSideKnown === false, 'raw-grid-only diagnostic marks unknown side');

off = poseIntegration._resolvePupilApertureOffset({
  pupilOffset_eye_mm: { dx: 0.4, dy: 0.1 }
});
check(off === null, 'eye-frame offset without laterality fails closed');

off = poseIntegration._resolvePupilApertureOffset({
  eyeSide: 'OD',
  pupilOffset_eye_mm: { dx: 0.4, dy: 0.1 }
});
check(!!off, 'OD eye-frame offset resolves');
approx(off.cx, -0.4, 1e-12, 'OD eye-frame +temporal maps to raw -X');
approx(off.cy, 0.1, 1e-12, 'OD y preserved');

off = poseIntegration._resolvePupilApertureOffset({
  chord_mm: 0.5,
  kappa_axis_deg: 0
});
check(off === null, 'chord-axis fallback without laterality fails closed');

off = poseIntegration._resolvePupilApertureOffset({
  eyeSide: 'OD',
  chord_mm: 0.5,
  kappa_axis_deg: 0
});
check(!!off, 'OD chord-axis fallback resolves');
approx(off.cx, -0.5, 1e-12, 'OD chord temporal axis maps to raw -X');
approx(off.cy, 0, 1e-12, 'OD chord temporal axis y');

if (failures) {
  console.error('R274 pose integration unknown-side fail-closed contract FAILED (' + failures + ')');
  process.exit(1);
}
console.log('R274 pose integration unknown-side fail-closed contract OK');
