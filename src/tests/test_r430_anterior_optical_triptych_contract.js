#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

function element() {
  return {
    style: {}, dataset: {}, children: [], attributes: {},
    appendChild(child) { this.children.push(child); return child; },
    setAttribute(k, v) { this.attributes[k] = v; },
    addEventListener() {},
    querySelectorAll() { return []; },
    set innerHTML(v) { this._innerHTML = v; },
    get innerHTML() { return this._innerHTML || ''; }
  };
}

const front = { nx: 2, ny: 2, x: [-1, 1], y: [-1, 1], z: [0, 0, 0, 0] };
const calls = [];
const win = {
  APP: { appState: {
    pentacam: { elevation: { front }, pachymetry: null },
    _lastAnteriorSegmentInputs: { pentacamData: { front }, frontResid: [0, 0, 0, 0], backResid: null }
  } },
  _cvResolveRenderPose() { return { eyeSide: 'OD', kappa_deg: 2, kappa_axis_deg: 20,
    temporalTiltDeg: 3, verticalTiltDeg: 1, temporalDecMm: 0.2, decYmm: -0.1,
    limbusCenter_eye_mm: { x: 0.3, y: -0.2 } }; },
  _cvEyeSideCanonical(v) { return v; },
  _cvTemporalEnFaceDisplaySignForSide() { return -1; },
  _cvCardinalXLabelsForSide() { return { neg: 'T', pos: 'N' }; },
  _cvPupilPointEyeFromPose() { return { x: 0.1, y: 0.05 }; },
  _cvResolveTiltNormalEyeFromPose() { return { hDeg: 3, vDeg: 1, source: 'test' }; },
  plot3DCorneaIOL(shell, pentacam, f, b, p, opts) { calls.push(opts); return shell; }
};
const sandbox = { window: win, document: { createElement: element }, console, Math, Number,
  Object, Array, Float64Array, setTimeout, clearTimeout };
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../render/anteriorSegmentTriptych.js'), 'utf8'),
  sandbox, { filename: 'anteriorSegmentTriptych.js' });

if (typeof win.plotAnteriorSegmentOpticalTriptych !== 'function') throw new Error('triptych export missing');
const host = element();
if (!win.plotAnteriorSegmentOpticalTriptych(host, {})) throw new Error('triptych render refused valid cornea');
if (calls.length !== 3) throw new Error('expected exactly three triptych panels, got ' + calls.length);
if (!calls.every(o => o.iolNeutralDisk === true && !o.iolWavefrontMap)) {
  throw new Error('non-Custom applications must request only the neutral IOL disc');
}
if (!calls.every(o => o.hideIOLColorbar === true && o.hideCorneaColorbars === true
    && o.fineCorneaMesh === true && o.frontWireframeOnly === true)) {
  throw new Error('triptych decluttering/fine-mesh contract failed');
}
if (!(calls[0].layoutOverrides.camera.eye.x > 0
      && calls[1].layoutOverrides.camera.eye.x === 0
      && calls[2].layoutOverrides.camera.eye.x < 0)) {
  throw new Error('OD nasal/en-face/temporal camera convention failed');
}
if (!calls.every(o => ['S', 'I', 'T', 'N'].every(label =>
  o.layoutOverrides.annotations.some(a => String(a.text).includes(label))))) {
  throw new Error('S/I/N/T scene labels missing from at least one panel');
}
const internals = win.__ANTERIOR_SEGMENT_TRIPTYCH_INTERNALS;
const limited = internals.cameraFromOffsets({ x: 0, y: 0, z: 1.8 }, 80, -70, 10);
if (limited.yawDeg !== 10 || limited.pitchDeg !== -10) throw new Error('camera ±10° clamp failed');

const source = fs.readFileSync(path.join(__dirname, '../render/corneaVisualization.js'), 'utf8');
if (!/plotAnteriorSegmentOpticalTriptych/.test(source) || /plotEyeGlobeView\(globeWrap/.test(source)) {
  throw new Error('Anterior segment first figure still routes to the eye globe');
}

console.log('R430 shared anterior optical triptych contract OK');
