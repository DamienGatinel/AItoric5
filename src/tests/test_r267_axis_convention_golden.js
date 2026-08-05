#!/usr/bin/env node
'use strict';
// R267 — Golden test for the corneal OPD → IOL toric axis convention.
//
// Pins the round-trip between :
//   (cyl_D, axis_deg)  →  cornealOPDCoeffsForPositiveCylinder  →  (c3, c5)
//   (c3, c5)           →  resolveAstigmatismConvention         →  (cyl_D, axis_deg)
//
// And pins the OS X-mirror transform :
//   for an OD eye sampled at axis θ_OD,
//   the X-mirrored OS sample should report axis θ_OS = (180° − θ_OD) mod 180°.
//
// Why this matters : a left/right (OD/OS) axis sign error or a 90° flip in
// the Z₂±² basis would produce a clinically wrong IOL toric mark, with no
// engineering signal. This contract pins the convention numerically so a
// future basis refactor cannot break it silently.
//
// Convention recap (OSA-Zernike, AIOLsci internal — see toricOptimizer.js:260) :
//   Z₂⁻² = √6 · ρ² · sin(2θ)         coefficient is c3 (µm)
//   Z₂⁺² = √6 · ρ² · cos(2θ)         coefficient is c5 (µm)
//   cyl_D = 4·√6·√(c3² + c5²) / R²
//   axis_positive_cylinder_deg = atan2(−c3, −c5) · (180°/π) / 2
//
// Under an X-mirror (x → −x, θ → π−θ) :
//   cos(2θ)   →   cos(2θ)        ⇒ c5 unchanged
//   sin(2θ)   → − sin(2θ)        ⇒ c3 changes sign

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..', '..');

// toricOptimizer.js is an IIFE that exposes its API via `window.toricOptimizer`.
// Provide a window stub so the IIFE binds onto something we can read.
global.window = global;
vm.runInThisContext(fs.readFileSync(path.join(root, 'src/analysis/toricOptimizer.js'), 'utf8'), {
  filename: 'src/analysis/toricOptimizer.js'
});

const TO = (global.window && global.window.toricOptimizer) || global.toricOptimizer;

let nOK = 0, nFAIL = 0;
function check(cond, label, detail) {
  if (cond) { nOK++; console.log('OK   ' + label); }
  else      { nFAIL++; console.error('FAIL ' + label + (detail ? ' — ' + detail : '')); }
}
function approx(a, b, tol, label) {
  check(Number.isFinite(a) && Math.abs(a - b) <= tol, label,
        'expected ' + b + ' got ' + a + ' (tol ' + tol + ')');
}
function axisApprox(a, b, tol, label) {
  // Axis is mod 180°. Compare circular distance.
  function _norm(x) { let v = ((x % 180) + 180) % 180; return v; }
  const da = Math.abs(_norm(a) - _norm(b));
  const d  = Math.min(da, 180 - da);
  check(Number.isFinite(a) && d <= tol, label,
        'expected ' + _norm(b) + '° got ' + _norm(a) + '° (circular Δ ' + d.toFixed(3) + '°)');
}

check(TO && typeof TO.resolveAstigmatismConvention === 'function',
      'toricOptimizer.resolveAstigmatismConvention is exported');
check(TO && typeof TO.cornealOPDCoeffsForPositiveCylinder === 'function',
      'toricOptimizer.cornealOPDCoeffsForPositiveCylinder is exported');

const R_mm = 2.5;  // pupil semi-diameter for the test
const TOL_AXIS_DEG = 1e-6;
const TOL_CYL_D    = 1e-9;

// =============================================================================
// Block 1 — Round-trip on canonical axes.
// =============================================================================
console.log('\n--- R267 block 1 : (cyl, axis) → (c3, c5) → (cyl, axis) round-trip ---');

const canonicalCases = [
  { cyl_D: 2.0, axis_deg:   0, label: 'horizontal IOL mark (0°)'   },
  { cyl_D: 2.0, axis_deg:  45, label: 'oblique IOL mark (45°)'     },
  { cyl_D: 2.0, axis_deg:  90, label: 'vertical IOL mark (90°)'    },
  { cyl_D: 2.0, axis_deg: 135, label: 'oblique IOL mark (135°)'    },
  { cyl_D: 3.5, axis_deg:  77, label: 'arbitrary cyl/axis (77°)'   },
  { cyl_D: 0.5, axis_deg: 168, label: 'small cyl near horizontal'  }
];

canonicalCases.forEach(function(tc) {
  // cornealOPDCoeffsForPositiveCylinder returns the corneal OPD (c3, c5) that
  // a positive-cylinder IOL at (cyl_D, axis_deg) would CANCEL. It already
  // applies the negative sign internally. Feed those c3, c5 directly to
  // resolveAstigmatismConvention to round-trip — no second sign flip.
  const cof = TO.cornealOPDCoeffsForPositiveCylinder(tc.cyl_D, tc.axis_deg, R_mm);
  const recovered = TO.resolveAstigmatismConvention(cof.c3_um, cof.c5_um, R_mm);
  approx(recovered.cyl_D, tc.cyl_D, TOL_CYL_D, tc.label + ' : cyl preserved');
  axisApprox(recovered.axis_positive_cylinder_deg, tc.axis_deg, TOL_AXIS_DEG, tc.label + ' : axis preserved');
});

// =============================================================================
// Block 2 — Single Zernike mode signatures (pin the basis ↔ axis mapping).
// =============================================================================
console.log('\n--- R267 block 2 : single-mode (c3, c5) golden axis ---');

// For a positive-cylinder corneal OPD aligned with axis α, AIOLsci writes:
//   c3 = − c · sin(2α)
//   c5 = − c · cos(2α)
// We test the four pure-mode signatures.

const pureModes = [
  // c3, c5, expected axis, label
  { c3:  0, c5: -1, axis_expected:   0, label: 'pure −Z₂⁺²  →  axis 0°'   },
  { c3: -1, c5:  0, axis_expected:  45, label: 'pure −Z₂⁻²  →  axis 45°'  },
  { c3:  0, c5:  1, axis_expected:  90, label: 'pure +Z₂⁺²  →  axis 90°'  },
  { c3:  1, c5:  0, axis_expected: 135, label: 'pure +Z₂⁻²  →  axis 135°' }
];

pureModes.forEach(function(m) {
  const r = TO.resolveAstigmatismConvention(m.c3, m.c5, R_mm);
  axisApprox(r.axis_positive_cylinder_deg, m.axis_expected, TOL_AXIS_DEG, m.label);
  check(r.cyl_D > 0, m.label + ' : cyl magnitude is positive', 'cyl=' + r.cyl_D);
});

// =============================================================================
// Block 3 — Cylinder magnitude scaling with c-vector length and pupil size.
// =============================================================================
console.log('\n--- R267 block 3 : cyl_D scales as 4·√6·|c| / R² ---');

const SQRT6 = Math.sqrt(6);
const baseC = 1.0;  // µm
const baseR = 2.5;  // mm
const baseExpected = 4 * SQRT6 * baseC / (baseR * baseR);

approx(TO.resolveAstigmatismConvention(0, baseC, baseR).cyl_D, baseExpected, 1e-12,
       'cyl_D = 4·√6·|c|/R² at base values');
approx(TO.resolveAstigmatismConvention(0, 2 * baseC, baseR).cyl_D, 2 * baseExpected, 1e-12,
       'cyl_D is linear in |c|');
approx(TO.resolveAstigmatismConvention(0, baseC, 2 * baseR).cyl_D, baseExpected / 4, 1e-12,
       'cyl_D scales as 1/R²');

// =============================================================================
// Block 4 — OD vs OS X-mirror axis transform.
// =============================================================================
// Under x → −x : c3 → −c3, c5 → +c5.
// Expected : axis_OS = (180° − axis_OD) mod 180°.
// =============================================================================
console.log('\n--- R267 block 4 : OD ↔ OS X-mirror axis transform ---');

const odCases = [
  { c3:  0,    c5: -1, label: 'horizontal IOL mark (axis 0°)' },
  { c3: -1,    c5:  0, label: 'oblique IOL mark (axis 45°)'   },
  { c3:  0,    c5:  1, label: 'vertical IOL mark (axis 90°)'  },
  { c3:  1,    c5:  0, label: 'oblique IOL mark (axis 135°)'  },
  { c3:  0.5,  c5: -0.8, label: 'arbitrary mix' }
];

odCases.forEach(function(od) {
  const odR = TO.resolveAstigmatismConvention(od.c3, od.c5, R_mm);
  const osR = TO.resolveAstigmatismConvention(-od.c3, od.c5, R_mm);  // x-mirror
  const expectedOS = ((180 - odR.axis_positive_cylinder_deg) % 180 + 180) % 180;

  approx(osR.cyl_D, odR.cyl_D, 1e-12, od.label + ' : cyl preserved by X-mirror');
  axisApprox(osR.axis_positive_cylinder_deg, expectedOS, TOL_AXIS_DEG,
             od.label + ' : axis_OS = (180° − axis_OD) mod 180°');
});

// =============================================================================
// Block 5 — Pure horizontal (0°) and pure vertical (90°) are X-mirror invariant.
// =============================================================================
console.log('\n--- R267 block 5 : horizontal and vertical axes are X-mirror invariant ---');

const invariantCases = [
  { c3: 0, c5: -1, expected: 0,  label: '0° axis invariant under X-mirror'  },
  { c3: 0, c5: +1, expected: 90, label: '90° axis invariant under X-mirror' }
];

invariantCases.forEach(function(ic) {
  const od = TO.resolveAstigmatismConvention( ic.c3, ic.c5, R_mm);
  const os = TO.resolveAstigmatismConvention(-ic.c3, ic.c5, R_mm);
  axisApprox(od.axis_positive_cylinder_deg, ic.expected, TOL_AXIS_DEG, 'OD ' + ic.label);
  axisApprox(os.axis_positive_cylinder_deg, ic.expected, TOL_AXIS_DEG, 'OS ' + ic.label);
});

// =============================================================================
// Block 6 — Axis is mod 180° (cylindrical axis identity).
// =============================================================================
console.log('\n--- R267 block 6 : axis is mod 180° ---');

const axA = TO.resolveAstigmatismConvention(0, +1, R_mm).axis_positive_cylinder_deg;
const axB = TO.resolveAstigmatismConvention(0, +1, R_mm).axis_positive_cylinder_deg;
axisApprox(axA, axB, TOL_AXIS_DEG, 'axis is deterministic on identical inputs');

// 45° and 225° (would be flipped by a 180° rotation of the cylinder) must
// report the same axis because cylinders have 180° rotational symmetry.
const a45  = TO.resolveAstigmatismConvention(-1, 0, R_mm).axis_positive_cylinder_deg;
const a225 = TO.resolveAstigmatismConvention(+1, 0, R_mm).axis_positive_cylinder_deg;
const a45_b = (a45 + 180) % 180;
const a225_b = (a225 + 180) % 180;
// Note : c3=+1 (135°) vs c3=−1 (45°) are different axes, not the same cyl.
// What we actually want to pin : axis_positive_cylinder_deg ∈ [0, 180).
check(a45  >= 0 && a45  < 180, 'axis_positive_cylinder_deg ∈ [0, 180) for −Z₂⁻²');
check(a225 >= 0 && a225 < 180, 'axis_positive_cylinder_deg ∈ [0, 180) for +Z₂⁻²');

// =============================================================================
// Summary.
// =============================================================================
console.log('\n--- R267 axis convention golden summary ---');
console.log('OK   : ' + nOK);
console.log('FAIL : ' + nFAIL);
if (nFAIL) process.exit(1);
console.log('R267 axis convention golden contract OK');
