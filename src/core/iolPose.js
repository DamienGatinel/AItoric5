// src/core/iolPose.js
//
// Helpers de pose IOL : matrices de rotation 3x3, conversion degres/radians,
// normalisation de la structure de pose, construction d'une matrice d'orientation.
//
// 8 fonctions pures, aucune dependance externe (Math uniquement).
// Doit etre charge AVANT src/core/optics.js et src/app-monolith.js.
//
// Extrait de src/app-monolith.js sans modification de code.

// ============================================================
//  IOL POSE GEOMETRY HELPERS
// ============================================================

function deg2rad(deg) {
  return deg * Math.PI / 180.0;
}

function matMul3(A, B) {
  return [
    A[0]*B[0] + A[1]*B[3] + A[2]*B[6],
    A[0]*B[1] + A[1]*B[4] + A[2]*B[7],
    A[0]*B[2] + A[1]*B[5] + A[2]*B[8],
    A[3]*B[0] + A[4]*B[3] + A[5]*B[6],
    A[3]*B[1] + A[4]*B[4] + A[5]*B[7],
    A[3]*B[2] + A[4]*B[5] + A[5]*B[8],
    A[6]*B[0] + A[7]*B[3] + A[8]*B[6],
    A[6]*B[1] + A[7]*B[4] + A[8]*B[7],
    A[6]*B[2] + A[7]*B[5] + A[8]*B[8],
  ];
}

function rotX3(a) {
  const c = Math.cos(a), s = Math.sin(a);
  return [1,0,0, 0,c,-s, 0,s,c];
}

function rotY3(a) {
  const c = Math.cos(a), s = Math.sin(a);
  return [c,0,s, 0,1,0, -s,0,c];
}

function rotZ3(a) {
  const c = Math.cos(a), s = Math.sin(a);
  return [c,-s,0, s,c,0, 0,0,1];
}

function normalizeIOLPose(pose) {
  pose = pose || {};
  return {
    decXmm: Number.isFinite(pose.decXmm) ? pose.decXmm : 0,
    decYmm: Number.isFinite(pose.decYmm) ? pose.decYmm : 0,
    rotDeg: Number.isFinite(pose.rotDeg) ? pose.rotDeg : 0,
    tiltXdeg: Number.isFinite(pose.tiltXdeg) ? pose.tiltXdeg : 0,
    tiltYdeg: Number.isFinite(pose.tiltYdeg) ? pose.tiltYdeg : 0,
  };
}

function buildIOLPoseMatrix(pose) {
  const p = normalizeIOLPose(pose);
  const rx = deg2rad(p.tiltXdeg);
  const ry = deg2rad(p.tiltYdeg);
  const rz = deg2rad(p.rotDeg);
  const R = matMul3(rotZ3(rz), matMul3(rotY3(ry), rotX3(rx)));
  return {
    decXmm: p.decXmm,
    decYmm: p.decYmm,
    ex: [R[0], R[3], R[6]],
    ey: [R[1], R[4], R[7]],
    ez: [R[2], R[5], R[8]],
  };
}

function hasNonZeroIOLPose(pose) {
  if (!pose) return false;
  return !!(pose.decXmm || pose.decYmm || pose.rotDeg || pose.tiltXdeg || pose.tiltYdeg);
}

