// R274 — PoseResolver must not silently assume OD when eye laterality is unknown.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..', '..');
global.window = global;
global.APP = {};

vm.runInThisContext(fs.readFileSync(path.join(root, 'src/support/iolPose.js'), 'utf8'), { filename: 'iolPose.js' });
vm.runInThisContext(fs.readFileSync(path.join(root, 'src/support/poseResolver.js'), 'utf8'), { filename: 'poseResolver.js' });

function assert(cond, msg) { if (!cond) throw new Error(msg); }
function approx(a, b, msg) { assert(Math.abs(a - b) < 1e-12, `${msg}: got ${a}, expected ${b}`); }

const pose = {
  ok: true,
  limbusCenter_eye_mm: { x: 0.4, y: 0.1 },
  temporalTiltDeg: 5,
  verticalTiltDeg: 1
};
global.getPentacamPoseFromStore = () => pose;

function store(side) {
  const s = { elevation: { pupillaryAxis: { ok: true } } };
  if (side) s.eyeSide = side;
  return s;
}

let r = global.PoseResolver.resolvePatientPoseRawGrid(store(null));
approx(r.decXmm, 0.4, 'unknown side preserves decX sign');
approx(r.tiltYdeg, 5, 'unknown side preserves temporal tilt sign');
assert(r.eyeSide == null, 'unknown side is not reported as OD');

r = global.PoseResolver.resolvePatientPoseRawGrid(store('OD'));
approx(r.decXmm, -0.4, 'explicit OD flips decX');
approx(r.tiltYdeg, -5, 'explicit OD flips temporal tilt');
assert(r.eyeSide === 'OD', 'explicit OD retained');

r = global.PoseResolver.resolvePatientPoseRawGrid(store('OS'));
approx(r.decXmm, 0.4, 'explicit OS preserves decX');
approx(r.tiltYdeg, 5, 'explicit OS preserves temporal tilt');
assert(r.eyeSide === 'OS', 'explicit OS retained');

console.log('R274 PoseResolver unknown laterality contract OK');
