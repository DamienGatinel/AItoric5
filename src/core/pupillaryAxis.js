// src/core/pupillaryAxis.js
//
// Round 44 (2026-05-23) — Compute the pupillary axis and angle kappa from a
// Pentacam corneal elevation grid + pupil offset + biometry.
//
// Background
// ----------
// In Pentacam acquisition, the patient fixates the instrument target with the
// VISUAL AXIS (VA). The instrument anchors the elevation grid on the VA, so
// the corneal vertex at (x=0, y=0) is the point where the VA crosses the
// anterior cornea. The IOL, however, sits in the capsular bag and aligns
// with the OPTICAL AXIS (OA). The angle alpha between OA and VA is ~5° on
// average (Simpson et al. JOSA A 2026), creating both:
//   - an apparent decentration d ≈ ELP × sin(κ) of the IOL relative to the VA
//   - an apparent tilt of ~κ degrees of the IOL plane relative to the VA
//
// "Angle kappa" definition used here (per D. Gatinel, ophthalmological convention):
//   κ = angle between PUPILLARY AXIS and VISUAL AXIS
//   PUPILLARY AXIS = the line through the pupil center that is perpendicular
//                    to the cornea at its intersection with the cornea.
//   VISUAL AXIS    = the z-axis of the Pentacam frame (through vertex (0,0,0)).
//
// Algorithm
// ---------
// 1. Pupil center 3D position: C = (px, py, -ACD) in apex frame, where
//    (px, py) is the chord-α (extracted from CUR.CSV [PUPIL] block) and
//    ACD is the anterior chamber depth (from [GENERAL DATA] or biometry).
// 2. Find point P on the cornea such that the normal at P passes through C.
//    Sphere approximation as initial guess (uses K_mean → R), then one
//    Newton refinement using the actual elevation gradient.
// 3. κ = angle between (C - sphere_center) and z-axis, or more generally
//    angle between the cornea normal at P and the z-axis.
//
// Sign convention (CRITICAL — R151g raw-grid / eye-frame split)
// -------------------------------------------------------------------------
//   Pentacam CSV matrix +X = examiner-screen-right / patient-left
//   (nasal for OD, temporal for OS).
//   Corneal sampling and Newton solving stay in this raw grid.
//   AIOLSci eye-frame diagnostics use +X = TEMPORAL and are sign-flipped for OD.
// Pass the raw Pentacam pupilOffset plus eyeSide; computeKappaFromBiometry
// performs the eye-frame conversion only for reported κ components/axes.
//
// API (browser global)
// --------------------
//   window.pupillaryAxis = {
//     cornealNormalAt(front, x_mm, y_mm) → { nx, ny, nz, ok }
//     findPupillaryAxisCrossing(front, pupilCenter3D, R_init, maxIter)
//                                       → { Px, Py, Pz, kappa_deg,
//                                           kappa_axis_deg, converged, iters }
//     computeKappaSpherical({ chord_mm, R_mm, ACD_mm })
//                                       → { kappa_deg, kappa_axis_deg }
//     computeKappaFromBiometry({ front, pupilOffset, K_mean_D, ACD_mm,
//                                eyeSide, nKerato })
//                                       → { kappa_deg, kappa_axis_deg,
//                                           method, source, ... }
//   }
//
// `front` must be { x: ascending mm, y: ascending mm, z: Float64Array
// (row-major iy*nx+ix), nx, ny } — same shape as elsewhere in AIOLSci.
//
// Round 44a — pure module, no DOM/APP dependency.

(function () {
  'use strict';

  var DEG = 180 / Math.PI;
  var RAD = Math.PI / 180;

  // R151g orientation audit — canonical eye-side parser used by every X bridge.
  // Raw Pentacam matrix grid: +X = topographer image right / patient-left.
  // Eye-frame diagnostics: +X = TEMPORAL.
  function _canonicalEyeSide(side) {
    var s = (side == null) ? '' : String(side).trim().toUpperCase();
    if (s === 'OD' || s === 'R' || s === 'RIGHT' || s === 'RE') return 'OD';
    if (s === 'OS' || s === 'OG' || s === 'L' || s === 'LEFT' || s === 'LE') return 'OS';
    return '';
  }
  function _isODEye(side) { return _canonicalEyeSide(side) === 'OD'; }
  function _isOSEye(side) { return _canonicalEyeSide(side) === 'OS'; }
  function _rawXToEyeSign(side) {
    side = _canonicalEyeSide(side);
    if (side === 'OD') return -1;  // raw +X nasal -> eye +X temporal is opposite
    if (side === 'OS') return +1;  // raw +X temporal -> eye +X temporal is same
    return +1;                     // unknown side: leave raw for diagnostics
  }
  function _rawXToEyeTemporalX(x, side) { return _rawXToEyeSign(side) * x; }

  // Standard corneal refractive index for keratometry → R conversion.
  // 1.3375 is the SimK convention; 1.3315 is Pentacam SUMMARY-LOAD calibrated
  // (see simKFromElevation.js Round 11). Default 1.3375 here; caller can override.
  var N_KERATO_DEFAULT = 1.3375;

  // ----------------------------------------------------------------------
  //  Round 44c (2026-05-23) — convention detection.
  //  Pentacam ELE.csv exports elevation in TWO possible conventions :
  //    apex-frame   : z = 0 at apex, z < 0 off-apex (standard ophthalmology)
  //    sag-frame    : z = 0 at apex, z > 0 off-apex (= depth below apex plane)
  //  Detect by sampling z at (1.5, 0). If positive, sag-frame; if negative
  //  (with |z| > 0.05), apex-frame; otherwise BFS-departure mode (small).
  //  Returns +1 for apex-frame OR BFS-departure (use as-is), -1 for sag-frame
  //  (need to negate values to convert to apex-frame internally).
  // ----------------------------------------------------------------------
  function _detectConventionSign(front) {
    if (!front || !front.z) return +1;
    var z15 = _bilin(front, 1.5, 0);
    if (!Number.isFinite(z15)) return +1;
    if (z15 > 0.05) return -1;   // sag-frame : invert to map to apex-frame
    return +1;                    // apex-frame (z15 < 0) or BFS-departure
  }

  // ----------------------------------------------------------------------
  //  Bilinear interpolation of elevation grid (same pattern as simKFromElevation)
  // ----------------------------------------------------------------------
  function _bilin(front, xQ, yQ) {
    var x = front.x, y = front.y, z = front.z;
    var nx = front.nx || x.length;
    var ny = front.ny || y.length;
    if (xQ < x[0] || xQ > x[nx - 1] || yQ < y[0] || yQ > y[ny - 1]) return NaN;
    var ix = (xQ - x[0]) / (x[1] - x[0]);
    var iy = (yQ - y[0]) / (y[1] - y[0]);
    var i0 = Math.floor(ix), j0 = Math.floor(iy);
    var i1 = Math.min(i0 + 1, nx - 1), j1 = Math.min(j0 + 1, ny - 1);
    var tx = ix - i0, ty = iy - j0;
    var v00 = z[j0 * nx + i0], v10 = z[j0 * nx + i1];
    var v01 = z[j1 * nx + i0], v11 = z[j1 * nx + i1];
    if (!Number.isFinite(v00) || !Number.isFinite(v10)
        || !Number.isFinite(v01) || !Number.isFinite(v11)) return NaN;
    return (1 - tx) * (1 - ty) * v00 + tx * (1 - ty) * v10
         + (1 - tx) * ty       * v01 + tx * ty       * v11;
  }

  // ----------------------------------------------------------------------
  //  Compute the outward unit normal to the elevation surface at (x_mm, y_mm).
  //  Convention: elevation is in mm, with apex at z=0 and points off-apex
  //  having z<0 (apex-frame, Pentacam standard). Outward normal points to +Z
  //  (toward the instrument).
  //  Returns { nx, ny, nz, ok } — { ok: false } if outside grid or non-finite.
  // ----------------------------------------------------------------------
  function cornealNormalAt(front, x_mm, y_mm, signFlip) {
    if (signFlip == null) signFlip = _detectConventionSign(front);
    var x = front.x || [];
    var y = front.y || [];
    var dx = (x.length > 1 && Number.isFinite(x[1] - x[0]) && Math.abs(x[1] - x[0]) > 1e-12)
      ? Math.abs(x[1] - x[0])
      : 0.1;
    var dy = (y.length > 1 && Number.isFinite(y[1] - y[0]) && Math.abs(y[1] - y[0]) > 1e-12)
      ? Math.abs(y[1] - y[0])
      : dx;
    // Central finite differences for ∂z/∂x and ∂z/∂y, in apex-frame.
    // signFlip = +1 if data is already apex-frame (z<0 off-apex)
    // signFlip = -1 if data is sag-frame (z>0 off-apex) — negate to convert
    var zPx = signFlip * _bilin(front, x_mm + dx, y_mm);
    var zMx = signFlip * _bilin(front, x_mm - dx, y_mm);
    var zPy = signFlip * _bilin(front, x_mm, y_mm + dy);
    var zMy = signFlip * _bilin(front, x_mm, y_mm - dy);
    if (!Number.isFinite(zPx) || !Number.isFinite(zMx)
        || !Number.isFinite(zPy) || !Number.isFinite(zMy)) {
      return { nx: 0, ny: 0, nz: 1, ok: false };
    }
    var dzdx = (zPx - zMx) / (2 * dx);
    var dzdy = (zPy - zMy) / (2 * dy);
    // Outward normal to surface z = f(x,y) is grad(z - f) = (-fx, -fy, 1).
    var nx_ = -dzdx;
    var ny_ = -dzdy;
    var nz_ = 1;
    var L = Math.sqrt(nx_ * nx_ + ny_ * ny_ + nz_ * nz_);
    return { nx: nx_ / L, ny: ny_ / L, nz: nz_ / L, ok: true };
  }

  // ----------------------------------------------------------------------
  //  Spherical approximation : κ = atan( chord / (R - ACD) ).
  //  This is the angle between the line through C=(px,py,-ACD) and the sphere
  //  center (0,0,-R) and the z-axis. The sphere normal at the cornea crossing
  //  also makes this angle with z.
  //
  //  Inputs:
  //    chord_mm   — sqrt(px² + py²), pupil decentration magnitude from apex (mm)
  //    R_mm       — corneal radius of curvature (mm), typically 7.5 ± 0.5
  //    ACD_mm     — anterior chamber depth (mm), typically 3.0 ± 0.5
  //  Returns { kappa_deg, kappa_axis_deg } — axis is the direction of the
  //  decentration in eye-frame degrees, computed by the caller.
  // ----------------------------------------------------------------------
  function computeKappaSpherical(args) {
    var chord = +args.chord_mm;
    var R = +args.R_mm;
    var ACD = +args.ACD_mm;
    if (!Number.isFinite(chord) || !Number.isFinite(R) || !Number.isFinite(ACD)) {
      return { kappa_deg: NaN, ok: false, reason: 'non-finite inputs' };
    }
    if (R <= 0 || ACD < 0 || ACD >= R) {
      return { kappa_deg: NaN, ok: false, reason: 'R or ACD out of range' };
    }
    var kappa = Math.atan(chord / (R - ACD)) * DEG;
    return { kappa_deg: kappa, ok: true, R_used_mm: R, ACD_used_mm: ACD };
  }

  // ----------------------------------------------------------------------
  //  Find the corneal point P where the surface normal passes through C
  //  (the pupil center). Iterative Newton refinement starting from the
  //  spherical guess.
  //
  //  Algorithm:
  //    1. Initial guess P₀ = sphere_intersection (computed analytically)
  //    2. At Pₖ, compute Nₖ (outward normal from ELE gradient)
  //    3. Line from C in direction Nₖ : L(t) = C + t · Nₖ
  //    4. Find t such that L(t) is on the surface (z(L_xy) = L_z), 1D Newton
  //    5. New P = L(t). Iterate until ||P_{k+1} - P_k|| < tol or maxIter.
  //
  //  Inputs:
  //    front           — elevation grid
  //    pupilCenter3D   — { x, y, z } where z is typically -ACD
  //    R_init_mm       — initial sphere radius guess (e.g., from K_mean)
  //    opts            — { maxIter: 5, tolMm: 1e-3 } optional
  //
  //  Returns:
  //    {
  //      Px, Py, Pz       — corneal crossing point (mm, apex-frame)
  //      kappa_deg        — angle between pupillary axis and z-axis
  //      kappa_axis_deg   — meridian of the kappa direction (eye-frame degrees,
  //                         0° = +X temporal, 90° = +Y superior)
  //      method           — 'ele-newton' if iteration succeeded, 'sphere' if fell back
  //      converged        — bool
  //      iters            — number of iterations performed
  //      ok               — bool
  //    }
  // ----------------------------------------------------------------------
  function findPupillaryAxisCrossing(front, pupilCenter3D, R_init_mm, opts) {
    opts = opts || {};
    var maxIter = Number.isFinite(opts.maxIter) ? opts.maxIter : 5;
    var tolMm = Number.isFinite(opts.tolMm) ? opts.tolMm : 1e-3;
    var signFlip = Number.isFinite(opts.signFlip) ? opts.signFlip : _detectConventionSign(front);
    var Cx = +pupilCenter3D.x, Cy = +pupilCenter3D.y, Cz = +pupilCenter3D.z;
    if (!Number.isFinite(Cx) || !Number.isFinite(Cy) || !Number.isFinite(Cz)) {
      return { ok: false, reason: 'non-finite pupil center' };
    }
    var R = +R_init_mm;
    if (!Number.isFinite(R) || R <= 0) {
      return { ok: false, reason: 'invalid R_init' };
    }
    // ---- Sphere initial guess ----
    // Sphere centered at (0,0,-R). Line from sphere_center through C:
    //   direction = (Cx, Cy, Cz - (-R)) = (Cx, Cy, Cz + R)
    //   length    = sqrt(Cx² + Cy² + (Cz+R)²)
    // P₀ = sphere_center + R · direction / length
    var dx = Cx, dy = Cy, dz = Cz + R;
    var L = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (L < 1e-9) {
      return { ok: false, reason: 'pupil at sphere center (degenerate)' };
    }
    var ux = dx / L, uy = dy / L, uz = dz / L;
    var Px = R * ux;
    var Py = R * uy;
    var Pz = -R + R * uz;
    var method = 'sphere';
    var converged = false;
    var iters = 0;

    // ---- Newton refinement using ELE gradient ----
    for (iters = 1; iters <= maxIter; iters++) {
      var N = cornealNormalAt(front, Px, Py, signFlip);
      if (!N.ok) {
        // ELE not valid here; keep sphere guess.
        method = 'sphere';
        converged = false;
        break;
      }
      // Line through C in direction N (which should point AWAY from cornea, so we
      // need to go BACKWARD along N from C to reach the cornea, i.e., t < 0).
      // L(t) = C + t · N. Want surface equation: L_z(t) = z_ELE(L_x(t), L_y(t)).
      // Define g(t) = L_z(t) - z_ELE(L_x(t), L_y(t)). Find t such that g(t)=0
      // via 1D Newton, starting from t such that L(t) is at the current Px,Py.
      //
      // Convenient init: t₀ such that L_x(t₀) = Px → t₀ = (Px - Cx) / N.nx if N.nx ≠ 0
      // Otherwise use t₀ = (Pz - Cz) / N.nz.
      var t0;
      if (Math.abs(N.nx) > Math.abs(N.ny) && Math.abs(N.nx) > 1e-6) {
        t0 = (Px - Cx) / N.nx;
      } else if (Math.abs(N.ny) > 1e-6) {
        t0 = (Py - Cy) / N.ny;
      } else {
        t0 = (Pz - Cz) / N.nz;
      }
      // Inner 1D Newton: find t such that g(t) = (Cz + t·N.nz) - z_ELE(Cx + t·N.nx, Cy + t·N.ny) = 0
      var t = t0;
      var innerOk = false;
      for (var k = 0; k < 6; k++) {
        var Lx = Cx + t * N.nx;
        var Ly = Cy + t * N.ny;
        var Lz = Cz + t * N.nz;
        var zE = signFlip * _bilin(front, Lx, Ly);
        if (!Number.isFinite(zE)) break;
        var g = Lz - zE;
        if (Math.abs(g) < tolMm * 0.5) { innerOk = true; break; }
        // dg/dt = N.nz - (dz/dx · N.nx + dz/dy · N.ny)
        // Approximate dz/dx, dz/dy via cornealNormalAt at (Lx, Ly): N_local =
        // (-dz/dx, -dz/dy, 1)/||. So dz/dx = -nx_local / nz_local etc.
        var Nloc = cornealNormalAt(front, Lx, Ly, signFlip);
        if (!Nloc.ok) break;
        var dzdx = -Nloc.nx / Nloc.nz;
        var dzdy = -Nloc.ny / Nloc.nz;
        var dgdt = N.nz - (dzdx * N.nx + dzdy * N.ny);
        if (Math.abs(dgdt) < 1e-9) break;
        t -= g / dgdt;
      }
      if (!innerOk) {
        // 1D Newton failed: fall back to sphere result.
        method = 'sphere';
        converged = false;
        break;
      }
      var newPx = Cx + t * N.nx;
      var newPy = Cy + t * N.ny;
      var newPz = Cz + t * N.nz;
      var step = Math.sqrt((newPx - Px) * (newPx - Px) + (newPy - Py) * (newPy - Py));
      Px = newPx; Py = newPy; Pz = newPz;
      method = 'ele-newton';
      if (step < tolMm) { converged = true; break; }
    }

    // ---- κ = angle between pupillary axis direction (C → P or reverse) and z-axis ----
    // Direction along the axis: from C toward P (this is OPPOSITE the outward normal
    // since C is anterior to cornea... actually wait, C is at z = -ACD, P is at
    // z ≈ -(chord²)/(2R) ≈ 0, so P is ABOVE C in our convention. Direction C→P has
    // positive z component, which matches outward normal at P. So direction = N.
    var dxP = Px - Cx, dyP = Py - Cy, dzP = Pz - Cz;
    var Ldir = Math.sqrt(dxP * dxP + dyP * dyP + dzP * dzP);
    if (Ldir < 1e-9) {
      return { ok: false, reason: 'pupil at corneal surface (degenerate)' };
    }
    // Angle with z-axis: cos(κ) = dz/L, so κ = acos(|dz/L|).
    var cosK = Math.abs(dzP) / Ldir;
    cosK = Math.max(-1, Math.min(1, cosK));
    var kappa_deg = Math.acos(cosK) * DEG;
    // Meridian of the kappa direction in eye-frame degrees (0° = +X = temporal,
    // 90° = +Y = superior, counterclockwise). Use the lateral component of the
    // pupillary axis direction.
    var kappa_axis_deg = Math.atan2(dyP, dxP) * DEG;
    // Normalize to [0, 360)
    if (kappa_axis_deg < 0) kappa_axis_deg += 360;

    return {
      Px: Px, Py: Py, Pz: Pz,
      kappa_deg: kappa_deg,
      kappa_axis_deg: kappa_axis_deg,
      method: method,
      converged: converged,
      iters: iters,
      ok: true
    };
  }

  // ----------------------------------------------------------------------
  //  High-level entry point: compute κ from Pentacam-extracted data.
  //  Inputs:
  //    front        — elevation grid {x, y, z, nx, ny}
  //    pupilOffset  — { dx, dy } in mm, Pentacam CSV matrix frame
  //                   (+X = screen-right / patient-left)
  //    K_mean_D     — mean keratometry in diopters (for R = (n-1)/K)
  //    ACD_mm       — anterior chamber depth in mm (from biometry)
  //    eyeSide      — 'OD' or 'OS' — controls X sign flip
  //    nKerato      — refractive index, default 1.3375
  //  Output:
  //    {
  //      ok: bool,
  //      reason: string (if !ok),
  //      kappa_deg, kappa_axis_deg : κ value and meridian
  //      kappa_x_deg, kappa_y_deg  : decomposed (X = temporal, Y = superior)
  //      pupilOffset_eye_mm        : { dx, dy } in eye-frame (+X temporal; OD raw-X sign flipped)
  //      R_used_mm, ACD_used_mm   : values used
  //      method                    : 'sphere' or 'ele-newton'
  //      source                    : 'pentacam_computed'
  //    }
  // ----------------------------------------------------------------------
  function computeKappaFromBiometry(args) {
    args = args || {};
    var pupilOffset = args.pupilOffset || null;
    var K_mean_D = +args.K_mean_D;
    var ACD_mm = +args.ACD_mm;
    var eyeSide = _canonicalEyeSide(args.eyeSide || null) || (args.eyeSide || null);
    var nKerato = Number.isFinite(args.nKerato) ? args.nKerato : N_KERATO_DEFAULT;
    var front = args.front || null;

    if (!pupilOffset || !Number.isFinite(pupilOffset.dx) || !Number.isFinite(pupilOffset.dy)) {
      return { ok: false, reason: 'no pupil offset' };
    }
    if (!Number.isFinite(K_mean_D) || K_mean_D < 30 || K_mean_D > 60) {
      return { ok: false, reason: 'invalid K_mean_D (' + K_mean_D + ')' };
    }
    if (!Number.isFinite(ACD_mm) || ACD_mm < 1.5 || ACD_mm > 6) {
      return { ok: false, reason: 'invalid ACD_mm (' + ACD_mm + ')' };
    }
    // ---- Raw matrix → eye-frame conversion ----
    // IMPORTANT: the elevation grid itself stays in the Pentacam CSV matrix
    // frame for sampling/Newton.  The CSV matrix horizontal axis behaves as an
    // examiner-facing image axis (+X = patient-left): nasal for OD, temporal
    // for OS.  Convert X only when reporting eye-frame κ components/axes.
    var dx_grid = pupilOffset.dx;
    var dy_grid = pupilOffset.dy;
    var dx_eye = _rawXToEyeTemporalX(dx_grid, eyeSide);
    var dy_eye = pupilOffset.dy;
    var flipped = _isODEye(eyeSide);
    // ---- Corneal radius from K_mean ----
    // K [D] = 1000 · (n - 1) / R [mm]  →  R = 1000 · (n - 1) / K
    var R_mm = 1000 * (nKerato - 1) / K_mean_D;
    var chord = Math.sqrt(dx_eye * dx_eye + dy_eye * dy_eye);

    // ---- Try ELE-based Newton if grid provided ----
    // Newton is solved in the raw Pentacam frame; only the result axis is
    // converted to eye-frame.  This avoids an OS double-mirror on asymmetric
    // or keratoconic maps.
    var pupilCenter3D = { x: dx_grid, y: dy_grid, z: -ACD_mm };
    var eleResult = null;
    if (front && front.z && front.x && front.y) {
      eleResult = findPupillaryAxisCrossing(front, pupilCenter3D, R_mm, { maxIter: 5, tolMm: 1e-3 });
    }
    if (eleResult && eleResult.ok && eleResult.method === 'ele-newton') {
      var axisDxGrid = eleResult.Px - dx_grid;
      var axisDyGrid = eleResult.Py - dy_grid;
      var axisDxEye = _rawXToEyeTemporalX(axisDxGrid, eyeSide);
      var axisDyEye = axisDyGrid;
      var kappa_axis_eye_deg = Math.atan2(axisDyEye, axisDxEye) * DEG;
      if (kappa_axis_eye_deg < 0) kappa_axis_eye_deg += 360;
      var crossXEye = _rawXToEyeTemporalX(eleResult.Px, eyeSide);
      return {
        ok: true,
        kappa_deg: eleResult.kappa_deg,
        kappa_axis_deg: kappa_axis_eye_deg,
        kappa_x_deg: eleResult.kappa_deg * Math.cos(kappa_axis_eye_deg * RAD),
        kappa_y_deg: eleResult.kappa_deg * Math.sin(kappa_axis_eye_deg * RAD),
        pupilOffset_eye_mm: { dx: dx_eye, dy: dy_eye, signFlippedForOD: flipped },
        pupilOffset_grid_mm: { dx: dx_grid, dy: dy_grid },
        corneal_crossing_mm: { x: crossXEye, y: eleResult.Py, z: eleResult.Pz, signFlippedForOD: flipped },
        corneal_crossing_grid_mm: { x: eleResult.Px, y: eleResult.Py, z: eleResult.Pz },
        R_used_mm: R_mm,
        ACD_used_mm: ACD_mm,
        chord_mm: chord,
        method: 'ele-newton',
        converged: eleResult.converged,
        iters: eleResult.iters,
        eyeSide: eyeSide || null,
        source: 'pentacam_computed'
      };
    }

    // ---- Fallback : pure spherical formula ----
    var sph = computeKappaSpherical({ chord_mm: chord, R_mm: R_mm, ACD_mm: ACD_mm });
    if (!sph.ok) {
      return { ok: false, reason: sph.reason };
    }
    // For pure sphere, the κ direction is along (dx_eye, dy_eye).
    var kappa_axis_deg = Math.atan2(dy_eye, dx_eye) * DEG;
    if (kappa_axis_deg < 0) kappa_axis_deg += 360;
    return {
      ok: true,
      kappa_deg: sph.kappa_deg,
      kappa_axis_deg: kappa_axis_deg,
      kappa_x_deg: sph.kappa_deg * Math.cos(kappa_axis_deg * RAD),
      kappa_y_deg: sph.kappa_deg * Math.sin(kappa_axis_deg * RAD),
      pupilOffset_eye_mm: { dx: dx_eye, dy: dy_eye, signFlippedForOD: flipped },
      corneal_crossing_mm: null,
      R_used_mm: R_mm,
      ACD_used_mm: ACD_mm,
      chord_mm: chord,
      method: 'sphere',
      converged: true,
      iters: 0,
      eyeSide: eyeSide || null,
      source: 'pentacam_computed'
    };
  }

  // ----------------------------------------------------------------------
  //  Compose final IOL pose components from kappa + ELP.
  //  Inputs:
  //    kappaResult  — output of computeKappaFromBiometry (ok=true)
  //    ELP_mm       — effective lens position, in mm, from gatinelELP.predict
  //  Output:
  //    {
  //      decXmm     — IOL center X (eye-frame, +X = TEMPORAL) = ELP·sin(κ)·cos(axis)
  //      decYmm     — IOL center Y                            = ELP·sin(κ)·sin(axis)
  //      tiltXdeg   — rotation around X-axis; small-angle normal.y ≈ -tiltX
  //      tiltYdeg   — rotation around Y-axis; small-angle normal.x ≈ +tiltY
  //      tiltMag_deg, tiltAxis_deg  — magnitude / meridian for clarity
  //      ELP_used_mm
  //      source                     — 'pentacam_computed' tagged
  //    }
  //  Sign convention for tilt: this pure helper returns an EYE-FRAME pose whose
  //  IOL/capsular-bag normal leans in the same anatomical meridian as κ.
  //  With core/support iolPose conventions: normal.x≈tiltY and normal.y≈-tiltX.
  // ----------------------------------------------------------------------
  function composeIOLPose(kappaResult, ELP_mm) {
    if (!kappaResult || !kappaResult.ok) {
      return { ok: false, reason: 'invalid kappa result' };
    }
    var E = +ELP_mm;
    if (!Number.isFinite(E) || E < 1 || E > 10) {
      return { ok: false, reason: 'invalid ELP_mm (' + E + ')' };
    }
    var kappa = kappaResult.kappa_deg;
    var axis = kappaResult.kappa_axis_deg;
    var kappaRad = kappa * RAD;
    var axisRad = axis * RAD;
    // Decentration components (eye-frame: +X = temporal, +Y = superior)
    // d = ELP × sin(κ), decomposed along the meridian axis.
    // For OD with chord pointing temporally (axis ≈ 0°), decXmm > 0 (temporal). ✓
    var d_total = E * Math.sin(kappaRad);
    var decXmm = d_total * Math.cos(axisRad);
    var decYmm = d_total * Math.sin(axisRad);
    // Tilt: κ gives the lateral lean of the pupillary/optical-axis normal.
    // The IOL plane normal follows that anatomical meridian.  Because
    // normal.x≈tiltY and normal.y≈-tiltX, decompose as below.
    var kx = kappa * Math.cos(axisRad);
    var ky = kappa * Math.sin(axisRad);
    var tiltYdeg = kx;
    var tiltXdeg = -ky;
    return {
      ok: true,
      decXmm: decXmm,
      decYmm: decYmm,
      tiltXdeg: tiltXdeg,
      tiltYdeg: tiltYdeg,
      tiltMag_deg: kappa,
      tiltAxis_deg: axis,
      ELP_used_mm: E,
      kappa_deg: kappa,
      kappa_axis_deg: axis,
      source: 'pentacam_computed'
    };
  }

  // ----------------------------------------------------------------------
  //  Round 44b (2026-05-23) — Limbus geometry from the elevation grid extent
  // ----------------------------------------------------------------------
  //  The Pentacam captures cornea data inside a circular (or slightly
  //  elliptical) zone bounded by the limbus. Three useful quantities come
  //  out of the grid extent :
  //
  //    1. Limbus CENTER  ≈ capsular bag center ≈ where the IOL physically
  //       sits laterally. This is what we use for IOL decentration relative
  //       to the visual axis (instead of the pupillary-axis crossing, which
  //       was the previous approximation).
  //
  //    2. Limbus RING tilt  — the boundary points have (x, y, z) where z is
  //       the corneal elevation at the limbus. Fitting a plane through these
  //       points yields a normal vector that is tilted relative to z-axis by
  //       an angle α_ring. Under the "external eye rotation at fixation"
  //       hypothesis, α_ring should correlate with κ (both measure the same
  //       eye rotation, from different geometric handles).
  //
  //    3. Limbus center OFFSET from vertex — the chord between (0,0) and the
  //       limbus center. This is typically temporal because the eye is
  //       externally rotated to fixate (Gatinel preprint, Simpson et al.).
  //
  //  We return all three (centers, ring tilt, offset) and the caller decides
  //  which to feed where.

  function _addNonNaNToBBox(front, accum) {
    var nx = front.nx, ny = front.ny;
    var x = front.x, y = front.y, z = front.z;
    for (var j = 0; j < ny; j++) {
      for (var i = 0; i < nx; i++) {
        var zv = z[j * nx + i];
        if (Number.isFinite(zv)) {
          if (x[i] < accum.xMin) accum.xMin = x[i];
          if (x[i] > accum.xMax) accum.xMax = x[i];
          if (y[j] < accum.yMin) accum.yMin = y[j];
          if (y[j] > accum.yMax) accum.yMax = y[j];
          accum.sumX += x[i];
          accum.sumY += y[j];
          accum.n++;
        }
      }
    }
  }

  // Finds the geometric center of the non-NaN data extent.
  //
  //   bbox_center  — midpoint of the bounding box. Stable under rotation but
  //                  biased by isolated outlier valid cells.
  //   centroid     — mean position of all valid cells. Drifts toward dense
  //                  regions. For a uniformly-sampled disc, agrees with bbox.
  //   row_midpoint — for each row, midpoint of the leftmost and rightmost
  //                  valid columns; averaged with width weighting. Robust to
  //                  asymmetric NaN at the corners and to slight ellipticity.
  //
  //  For a perfectly symmetric cornea, all three agree. On a real Pentacam
  //  with eye-rotation-induced asymmetry, they differ by < 0.1 mm typically.
  //  The `recommended` field is row_midpoint, the most clinically robust.
  function findLimbusCenter(front, opts) {
    opts = opts || {};
    var minRowWidth_cells = Number.isFinite(opts.minRowWidth_cells)
      ? opts.minRowWidth_cells : 6;
    if (!front || !front.z || !front.x || !front.y) {
      return { ok: false, reason: 'invalid front grid' };
    }
    var nx = front.nx, ny = front.ny;
    var x = front.x, y = front.y, z = front.z;
    var accum = {
      xMin: +Infinity, xMax: -Infinity,
      yMin: +Infinity, yMax: -Infinity,
      sumX: 0, sumY: 0, n: 0
    };
    var rowMids = [];
    var colMids = [];
    // Single pass : bbox + centroid + row midpoints
    for (var j = 0; j < ny; j++) {
      var iMin = -1, iMax = -1;
      for (var i = 0; i < nx; i++) {
        var zv = z[j * nx + i];
        if (Number.isFinite(zv)) {
          if (iMin < 0) iMin = i;
          iMax = i;
          if (x[i] < accum.xMin) accum.xMin = x[i];
          if (x[i] > accum.xMax) accum.xMax = x[i];
          if (y[j] < accum.yMin) accum.yMin = y[j];
          if (y[j] > accum.yMax) accum.yMax = y[j];
          accum.sumX += x[i]; accum.sumY += y[j]; accum.n++;
        }
      }
      if (iMin >= 0 && (iMax - iMin) >= minRowWidth_cells) {
        rowMids.push({
          y: y[j],
          xMid: (x[iMin] + x[iMax]) / 2,
          width: x[iMax] - x[iMin]
        });
      }
    }
    if (accum.n < 100) {
      return { ok: false, reason: 'too few valid cells (' + accum.n + ')' };
    }
    // Second pass : column midpoints (j-mid per fixed i)
    for (var i2 = 0; i2 < nx; i2++) {
      var jMin = -1, jMax = -1;
      for (var j2 = 0; j2 < ny; j2++) {
        var zv2 = z[j2 * nx + i2];
        if (Number.isFinite(zv2)) {
          if (jMin < 0) jMin = j2;
          jMax = j2;
        }
      }
      if (jMin >= 0 && (jMax - jMin) >= minRowWidth_cells) {
        colMids.push({
          x: x[i2],
          yMid: (y[jMin] + y[jMax]) / 2,
          height: y[jMax] - y[jMin]
        });
      }
    }
    // Weighted row/col midpoint method
    var sumXmid = 0, sumW = 0, sumY_w = 0;
    for (var k = 0; k < rowMids.length; k++) {
      var rm = rowMids[k];
      sumXmid += rm.xMid * rm.width;
      sumY_w  += rm.y    * rm.width;
      sumW    += rm.width;
    }
    var sumYmid = 0, sumH = 0, sumX_h = 0;
    for (var k2 = 0; k2 < colMids.length; k2++) {
      var cm = colMids[k2];
      sumYmid += cm.yMid * cm.height;
      sumX_h  += cm.x    * cm.height;
      sumH    += cm.height;
    }
    var bboxCx = (accum.xMin + accum.xMax) / 2;
    var bboxCy = (accum.yMin + accum.yMax) / 2;
    var centroidCx = accum.sumX / accum.n;
    var centroidCy = accum.sumY / accum.n;
    var rowMidCx = sumW > 0 ? sumXmid / sumW : bboxCx;
    var rowMidCy = sumW > 0 ? sumY_w  / sumW : bboxCy;
    var colMidCx = sumH > 0 ? sumX_h / sumH : bboxCx;
    var colMidCy = sumH > 0 ? sumYmid / sumH : bboxCy;
    // Recommended : average row-midpoint X (cleanest for x) with col-midpoint Y
    // (cleanest for y). This is the "central column ∩ central row" method
    // described in the round-44 specification.
    return {
      ok: true,
      bbox_center: { x: bboxCx, y: bboxCy },
      centroid:    { x: centroidCx, y: centroidCy },
      row_midpoint: { x: rowMidCx, y: rowMidCy },
      col_midpoint: { x: colMidCx, y: colMidCy },
      recommended: { x: rowMidCx, y: colMidCy },
      bbox: {
        xMin: accum.xMin, xMax: accum.xMax,
        yMin: accum.yMin, yMax: accum.yMax
      },
      width_mm: accum.xMax - accum.xMin,
      height_mm: accum.yMax - accum.yMin,
      n_valid_cells: accum.n,
      n_rows_used: rowMids.length,
      n_cols_used: colMids.length
    };
  }

  // Stable 2-D plane fit z = a*x + b*y + c through boundary points.
  // Uses mean-centering and a 2x2 normal system; this is much better
  // conditioned than the older raw 3x3 normal equations when x/y are close
  // to symmetric or when the ring is nearly planar.
  function _fitPlaneToBoundaryPoints(pts) {
    var M = pts && pts.length || 0;
    if (M < 8) return { ok: false, reason: 'too few boundary points (' + M + ')' };
    var mx = 0, my = 0, mz = 0;
    for (var i = 0; i < M; i++) { mx += pts[i].x; my += pts[i].y; mz += pts[i].z; }
    mx /= M; my /= M; mz /= M;
    var sXX = 0, sXY = 0, sYY = 0, sXZ = 0, sYZ = 0;
    for (var j = 0; j < M; j++) {
      var X = pts[j].x - mx;
      var Y = pts[j].y - my;
      var Z = pts[j].z - mz;
      sXX += X * X; sXY += X * Y; sYY += Y * Y;
      sXZ += X * Z; sYZ += Y * Z;
    }
    var det = sXX * sYY - sXY * sXY;
    var scale = Math.max(1, sXX * sYY);
    if (!Number.isFinite(det) || Math.abs(det) < 1e-14 * scale) {
      return { ok: false, reason: 'singular plane fit' };
    }
    var a = (sXZ * sYY - sYZ * sXY) / det;
    var b = (sYZ * sXX - sXZ * sXY) / det;
    var c = mz - a * mx - b * my;

    var L = Math.sqrt(a*a + b*b + 1);
    var nx_ = -a / L, ny_ = -b / L, nz_ = 1 / L;
    var alpha_deg = Math.acos(Math.min(1, Math.max(-1, nz_))) * DEG;

    // R151 orientation audit: the public axis is the PLANE GRADIENT / rise
    // direction, because corneaVisualization renders a tilted plane as
    //   Δz = x·sin(alpha·cos(axis)) + y·sin(alpha·sin(axis)).
    // Previous R150 code exposed atan2(normal.y, normal.x), i.e. (-a,-b),
    // which is 180° opposite to the renderer convention. Keep the normal below
    // for diagnostics, but do not use its lateral direction as alpha_axis_deg.
    var alpha_axis_deg = Math.atan2(b, a) * DEG;
    if (alpha_axis_deg < 0) alpha_axis_deg += 360;
    var normal_axis_deg = Math.atan2(ny_, nx_) * DEG;
    if (normal_axis_deg < 0) normal_axis_deg += 360;

    var sumRes = 0, radiusSum = 0, cx = 0, cy = 0;
    for (var k = 0; k < M; k++) { cx += pts[k].x; cy += pts[k].y; }
    cx /= M; cy /= M;
    for (var r = 0; r < M; r++) {
      var p = pts[r];
      var zFit = a * p.x + b * p.y + c;
      var e = p.z - zFit;
      sumRes += e * e;
      var rr = Number.isFinite(p.r) ? p.r : Math.sqrt((p.x-cx)*(p.x-cx) + (p.y-cy)*(p.y-cy));
      radiusSum += rr;
    }
    return {
      ok: true,
      alpha_deg: alpha_deg,
      alpha_axis_deg: alpha_axis_deg,
      plane: { a: a, b: b, c: c },
      gradient: { x: a, y: b },
      normal: { x: nx_, y: ny_, z: nz_ },
      normal_axis_deg: normal_axis_deg,
      n_boundary_points: M,
      rms_residual_mm: Math.sqrt(sumRes / M),
      boundary_radius_mean_mm: radiusSum / M,
      centroid_mm: { x: cx, y: cy }
    };
  }

  // Extracts the OUTER finite-mask boundary directly from the grid.  This is
  // more reliable than radial bilinear probing on real Pentacam maps because
  // keratoconus / partial coverage / isolated NaN holes can be non star-convex
  // around the estimated limbus center.  Row/column extrema capture the outer
  // data envelope while ignoring internal Swiss-cheese NaN holes.
  function _extractFiniteMaskBoundaryPoints(front, signFlip, opts) {
    opts = opts || {};
    var nx = front.nx || (front.x && front.x.length) || 0;
    var ny = front.ny || (front.y && front.y.length) || 0;
    var x = front.x, y = front.y, z = front.z;
    var minSpan = Number.isFinite(+opts.minBoundarySpan_cells)
      ? Math.max(2, Math.floor(+opts.minBoundarySpan_cells)) : 6;
    var seen = {};
    var pts = [];
    function add(ix, iy, source) {
      if (ix < 0 || ix >= nx || iy < 0 || iy >= ny) return;
      var key = ix + ':' + iy;
      if (seen[key]) return;
      var zv = z[iy * nx + ix];
      if (!Number.isFinite(zv)) return;
      seen[key] = 1;
      pts.push({ x: x[ix], y: y[iy], z: signFlip * zv, ix: ix, iy: iy, source: source });
    }
    for (var j = 0; j < ny; j++) {
      var iMin = -1, iMax = -1;
      for (var i = 0; i < nx; i++) {
        if (Number.isFinite(z[j * nx + i])) { if (iMin < 0) iMin = i; iMax = i; }
      }
      if (iMin >= 0 && (iMax - iMin) >= minSpan) {
        add(iMin, j, 'row_min');
        add(iMax, j, 'row_max');
      }
    }
    for (var ix = 0; ix < nx; ix++) {
      var jMin = -1, jMax = -1;
      for (var jy = 0; jy < ny; jy++) {
        if (Number.isFinite(z[jy * nx + ix])) { if (jMin < 0) jMin = jy; jMax = jy; }
      }
      if (jMin >= 0 && (jMax - jMin) >= minSpan) {
        add(ix, jMin, 'col_min');
        add(ix, jMax, 'col_max');
      }
    }
    return pts;
  }

  function _extractRadialBoundaryPoints(front, limbusCenter, signFlip, opts) {
    opts = opts || {};
    var N_THETA = opts.N_THETA || 180;
    var R_step = opts.R_step || 0.05;
    var R_max  = opts.R_max  || 7;
    var R_min  = opts.R_min  || 0.5;
    var cx = (limbusCenter && Number.isFinite(limbusCenter.x)) ? limbusCenter.x : 0;
    var cy = (limbusCenter && Number.isFinite(limbusCenter.y)) ? limbusCenter.y : 0;
    var pts = [];
    var n_no_valid = 0;
    for (var k = 0; k < N_THETA; k++) {
      var theta = k * 2 * Math.PI / N_THETA;
      var dxk = Math.cos(theta), dyk = Math.sin(theta);
      var found = null;
      for (var r = R_max; r >= R_min; r -= R_step) {
        var xQ = cx + r * dxk, yQ = cy + r * dyk;
        var zQ = signFlip * _bilin(front, xQ, yQ);
        if (Number.isFinite(zQ)) {
          found = { x: xQ, y: yQ, z: zQ, r: r, theta: theta, source: 'radial_farthest' };
          break;
        }
      }
      if (found) pts.push(found);
      else n_no_valid++;
    }
    pts._n_no_valid = n_no_valid;
    return pts;
  }

  /**
   * Finds the corneal data-boundary/limbus plane and fits z = a·x + b·y + c.
   *
   * R151 convention contract:
   *   - alpha_deg is the unsigned angle between the fitted limbus plane and the
   *     frontal plane.
   *   - alpha_axis_deg is the GRADIENT / rise direction of the plane, measured
   *     from +X counter-clockwise in the input grid. For z=a·x+b·y+c, this is
   *     atan2(b, a), not the lateral normal direction atan2(-b, -a).
   *   - computeFullGeometryFromBiometry() mirrors this axis into eye frame for
   *     OS, so downstream pose consumers see +X = TEMPORAL.
   *
   * ring_tilt.ok is also a quality flag, not merely a successful least-squares
   * solve. Unreliable boundary fits return ok:false so renderers and optical code
   * can fall back to κ rather than displaying a meaningless limbus tilt.
   */
  function findLimbusRingTilt(front, limbusCenter, opts) {
    opts = opts || {};
    if (!front || !front.z || !front.x || !front.y) {
      return { ok: false, reason: 'invalid front grid' };
    }
    var signFlip = Number.isFinite(opts.signFlip) ? opts.signFlip : _detectConventionSign(front);
    var minPts = Number.isFinite(+opts.minBoundaryPoints) ? Math.max(8, Math.floor(+opts.minBoundaryPoints)) : 12;
    var cx = (limbusCenter && Number.isFinite(limbusCenter.x)) ? limbusCenter.x : 0;
    var cy = (limbusCenter && Number.isFinite(limbusCenter.y)) ? limbusCenter.y : 0;

    function _qualityForRingFit(f) {
      var reasons = [];
      var maxRms = Number.isFinite(+opts.maxRmsResidualMm) ? Math.max(0.05, +opts.maxRmsResidualMm) : 0.35;
      var maxTilt = Number.isFinite(+opts.maxTiltDeg) ? Math.max(3, +opts.maxTiltDeg) : 20;
      var minRad = Number.isFinite(+opts.minBoundaryRadiusMm) ? +opts.minBoundaryRadiusMm : 3.0;
      var maxRad = Number.isFinite(+opts.maxBoundaryRadiusMm) ? +opts.maxBoundaryRadiusMm : 8.5;
      if (!f || !f.ok) reasons.push('plane fit failed');
      if (!Number.isFinite(f && f.alpha_deg) || f.alpha_deg > maxTilt) reasons.push('tilt ' + (f && Number.isFinite(f.alpha_deg) ? f.alpha_deg.toFixed(2) : '?') + '° > ' + maxTilt.toFixed(1) + '°');
      if (!Number.isFinite(f && f.rms_residual_mm) || f.rms_residual_mm > maxRms) reasons.push('RMS ' + (f && Number.isFinite(f.rms_residual_mm) ? f.rms_residual_mm.toFixed(3) : '?') + ' mm > ' + maxRms.toFixed(2) + ' mm');
      if (!Number.isFinite(f && f.boundary_radius_mean_mm) || f.boundary_radius_mean_mm < minRad || f.boundary_radius_mean_mm > maxRad) {
        reasons.push('mean boundary radius ' + (f && Number.isFinite(f.boundary_radius_mean_mm) ? f.boundary_radius_mean_mm.toFixed(2) : '?') + ' mm outside [' + minRad.toFixed(1) + ', ' + maxRad.toFixed(1) + ']');
      }
      return { ok: reasons.length === 0, reasons: reasons, maxRmsResidualMm: maxRms, maxTiltDeg: maxTilt, minBoundaryRadiusMm: minRad, maxBoundaryRadiusMm: maxRad };
    }

    var boundaryPts = _extractFiniteMaskBoundaryPoints(front, signFlip, opts);
    var fit = null;
    var method = 'finite_mask_boundary_extrema';
    var firstRejectedQuality = null;
    if (boundaryPts.length >= minPts) {
      fit = _fitPlaneToBoundaryPoints(boundaryPts);
      if (fit && fit.ok) {
        var q0 = _qualityForRingFit(fit);
        fit.quality = q0;
        if (!q0.ok) {
          firstRejectedQuality = { method: method, reasons: q0.reasons, fit: fit };
          fit = null;
        }
      }
    }
    if (!fit || !fit.ok) {
      var radialPts = _extractRadialBoundaryPoints(front, limbusCenter, signFlip, opts);
      method = 'radial_farthest_bilinear_fallback';
      if (radialPts.length < minPts) {
        return { ok: false, reason: 'too few boundary points (' + radialPts.length + '/' + (opts.N_THETA || 180)
                                  + ', ' + (radialPts._n_no_valid || 0) + ' meridians fully NaN)',
                 finite_mask_boundary_points: boundaryPts.length,
                 rejected_first_fit: firstRejectedQuality };
      }
      fit = _fitPlaneToBoundaryPoints(radialPts);
      if (!fit || !fit.ok) {
        return { ok: false, reason: (fit && fit.reason) || 'plane fit failed',
                 finite_mask_boundary_points: boundaryPts.length,
                 radial_boundary_points: radialPts.length,
                 rejected_first_fit: firstRejectedQuality };
      }
      fit.radial_no_valid_meridians = radialPts._n_no_valid || 0;
    }
    var q = _qualityForRingFit(fit);
    fit.method = method;
    fit.signFlip = signFlip;
    fit.limbus_center_used = { x: cx, y: cy };
    fit.quality = q;
    fit.rejected_first_fit = firstRejectedQuality;
    if (!q.ok) {
      fit.ok = false;
      fit.reason = 'unreliable limbus ring tilt: ' + q.reasons.join('; ');
      return fit;
    }
    fit.reliable = true;
    fit.ok = true;
    return fit;
  }

  // ----------------------------------------------------------------------
  //  R190 — Interpalpebral-band Kasa circle fit on the elevation envelope.
  //
  //  CLINICAL MOTIVATION:
  //    On most topographers (Pentacam, MS39, Anterion, Scansys), the upper
  //    eyelid truncates the elevation map in the superior cornea and, on
  //    smaller eyes, the lower lid clips the inferior boundary. The naïve
  //    finite-mask envelope used by findLimbusRingTilt then picks up the
  //    LID edge, not the LIMBUS, biasing the centroid downward and shrinking
  //    the apparent radius. (Cf. R188 cross-check: AIOLsci envelope under-
  //    estimated the limbus radius by 1.3 mm vs the Pentacam Cornea-Edge fit
  //    on patient DOUCOURE HOUNE OD.)
  //
  //  STRATEGY:
  //    The interpalpebral fissure (horizontal eye opening) reliably exposes
  //    the nasal and temporal limbus quadrants (±halfAngle around the +X and
  //    −X meridians). We extract the envelope, KEEP only points whose angle
  //    falls in these two arcs, then fit a circle through them by linear
  //    least-squares (Kåsa). The resulting (cx, cy, R) extrapolate the
  //    superior and inferior arcs that the lid hid from view.
  //
  //  USAGE:
  //    Used as the PREFERRED fallback when Pentacam Cornea-Edge points are
  //    not available (other topographers, or stripped Pentacam exports).
  //    The Pentacam Cornea-Edge fit (R188) remains the primary source when
  //    shipped — they come from Scheimpflug photographs and are more accurate
  //    still.
  //
  //  PARAMETERS (opts):
  //    halfAngleDeg       — half-aperture of each side-arc, default 60°.
  //                         Total kept angular coverage = 4·halfAngleDeg.
  //                         60° keeps angles in [-60..60] ∪ [120..240].
  //    minBoundaryPts     — minimum filtered points to attempt fit (default 12).
  //    centroidIterations — refine centroid → angle-filter → centroid loop
  //                         iterations (default 2). The initial centroid is
  //                         estimated on ALL boundary points; subsequent
  //                         iterations re-centre using only the kept points.
  //
  //  RETURNS:
  //    { ok:true,  cx_mm, cy_mm, R_mm, rms_mm, n_kept, n_total,
  //      halfAngleDeg, source: 'aiolsci_interpalpebral_kasa' }
  //    or
  //    { ok:false, reason: '...', n_kept, n_total }
  // ----------------------------------------------------------------------
  function findLimbusCircleInterpalpebral(front, opts) {
    opts = opts || {};
    if (!front || !front.z || !front.x || !front.y) {
      return { ok: false, reason: 'invalid front grid' };
    }
    var signFlip = Number.isFinite(opts.signFlip) ? opts.signFlip : _detectConventionSign(front);
    var halfAngleDeg = Number.isFinite(+opts.halfAngleDeg) ? Math.max(15, Math.min(85, +opts.halfAngleDeg)) : 60;
    var minPts       = Number.isFinite(+opts.minBoundaryPts) ? Math.max(8, Math.floor(+opts.minBoundaryPts)) : 12;
    var iters        = Number.isFinite(+opts.centroidIterations) ? Math.max(1, Math.min(5, +opts.centroidIterations)) : 2;

    var pts = _extractFiniteMaskBoundaryPoints(front, signFlip, opts);
    var nTotal = pts.length;
    if (nTotal < minPts) {
      return { ok: false, reason: 'too few boundary points (' + nTotal + ')', n_total: nTotal };
    }

    // Initial centroid: plain average over all boundary points.
    var cx = 0, cy = 0;
    for (var i0 = 0; i0 < nTotal; i0++) { cx += pts[i0].x; cy += pts[i0].y; }
    cx /= nTotal; cy /= nTotal;

    // Iterate: filter → re-centroid → filter. Two iterations usually plenty.
    var kept = pts;
    var halfRad = halfAngleDeg * Math.PI / 180;
    for (var it = 0; it < iters; it++) {
      kept = [];
      for (var ip = 0; ip < pts.length; ip++) {
        var dx = pts[ip].x - cx;
        var dy = pts[ip].y - cy;
        // Angle of point vs centroid, mapped to [-π, π].
        var ang = Math.atan2(dy, dx);
        // Distance from +X axis (temporal/nasal arc center 1)
        var d1 = Math.min(Math.abs(ang), Math.abs(Math.abs(ang) - 2 * Math.PI));
        // Distance from -X axis (other side arc center)
        var d2 = Math.min(Math.abs(Math.abs(ang) - Math.PI), Math.abs(Math.abs(ang) + Math.PI) % (2 * Math.PI));
        // Keep only points within halfRad of the +X or -X meridian.
        if (d1 <= halfRad || d2 <= halfRad) kept.push(pts[ip]);
      }
      if (kept.length < minPts) {
        return { ok: false, reason: 'too few interpalpebral points (' + kept.length + '/' + nTotal + ') at halfAngle ' + halfAngleDeg.toFixed(0) + '°',
                 n_kept: kept.length, n_total: nTotal, halfAngleDeg: halfAngleDeg };
      }
      // Re-centroid on kept points for the next iteration.
      cx = 0; cy = 0;
      for (var jk = 0; jk < kept.length; jk++) { cx += kept[jk].x; cy += kept[jk].y; }
      cx /= kept.length; cy /= kept.length;
    }

    // Kasa algebraic circle fit (mean-centred for conditioning) on kept points.
    var nK = kept.length;
    var mx = 0, my = 0;
    for (var im = 0; im < nK; im++) { mx += kept[im].x; my += kept[im].y; }
    mx /= nK; my /= nK;
    var Suu = 0, Svv = 0, Suv = 0, Suuu = 0, Svvv = 0, Suuv = 0, Suvv = 0;
    for (var ik = 0; ik < nK; ik++) {
      var u = kept[ik].x - mx;
      var v = kept[ik].y - my;
      Suu  += u * u;        Svv  += v * v;        Suv  += u * v;
      Suuu += u * u * u;    Svvv += v * v * v;
      Suuv += u * u * v;    Suvv += u * v * v;
    }
    var rhs1 = (Suuu + Suvv) / 2;
    var rhs2 = (Svvv + Suuv) / 2;
    var det  = Suu * Svv - Suv * Suv;
    if (!Number.isFinite(det) || Math.abs(det) < 1e-12) {
      return { ok: false, reason: 'singular Kasa fit', n_kept: nK, n_total: nTotal, halfAngleDeg: halfAngleDeg };
    }
    var uc = (Svv * rhs1 - Suv * rhs2) / det;
    var vc = (Suu * rhs2 - Suv * rhs1) / det;
    var cxFit = uc + mx;
    var cyFit = vc + my;
    var rFit  = Math.sqrt(uc * uc + vc * vc + (Suu + Svv) / nK);

    // Residuals on the kept set (radial deviation from the fitted circle).
    var sumRes2 = 0, maxRes = 0;
    for (var ir = 0; ir < nK; ir++) {
      var dxR = kept[ir].x - cxFit;
      var dyR = kept[ir].y - cyFit;
      var rPt = Math.sqrt(dxR * dxR + dyR * dyR);
      var res = rPt - rFit;
      sumRes2 += res * res;
      var arVal = Math.abs(res);
      if (arVal > maxRes) maxRes = arVal;
    }
    var rmsRes = Math.sqrt(sumRes2 / nK);

    // Sanity: a plausible limbus radius is 5.0 – 7.5 mm. Outside that window
    // the lid clip is so severe the side arcs are too short to constrain
    // the fit ; report failure rather than emit garbage.
    var radiusPlausible = (rFit >= 4.5 && rFit <= 8.5);

    return {
      ok:            radiusPlausible,
      reason:        radiusPlausible ? undefined : 'implausible Kasa radius ' + rFit.toFixed(2) + ' mm',
      cx_mm:         cxFit,
      cy_mm:         cyFit,
      R_mm:          rFit,
      rms_mm:        rmsRes,
      max_residual_mm: maxRes,
      n_kept:        nK,
      n_total:       nTotal,
      halfAngleDeg:  halfAngleDeg,
      source:        'aiolsci_interpalpebral_kasa'
    };
  }

  // ----------------------------------------------------------------------
  //  Round 44b — high-level wrapper : compute kappa + limbus geometry in
  //  one call. Used by the parser to produce out.iolGeometryFromPentacam.
  //
  //  Returns three independent estimates of the eye's rotation/optical
  //  axis offset, plus a simple correlation score :
  //
  //    1. κ_pupillary  — angle between pupillary axis and visual axis
  //    2. α_limbusRing — tilt of the limbus ring plane vs frontal plane
  //    3. limbus_offset — chord from vertex (0,0) to limbus center
  //
  //  These three should be CORRELATED in a physiologically tilted eye :
  //    |κ| ≈ |α_ring|
  //    direction(κ) ≈ direction(α_ring) ≈ direction(limbus_offset)
  //  Discrepancies between them signal either non-physiologic asymmetry
  //  (irregular cornea, eccentric pupil) or measurement noise.
  // ----------------------------------------------------------------------
  function computeFullGeometryFromBiometry(args) {
    args = args || {};
    var eyeSideCanonical = _canonicalEyeSide(args.eyeSide || null);
    var kappa = computeKappaFromBiometry(args);
    var limbusCenter = findLimbusCenter(args.front || null);
    var limbusRing = null;
    if (limbusCenter && limbusCenter.ok) {
      limbusRing = findLimbusRingTilt(args.front, limbusCenter.recommended);
      // R44h (2026-05-23) — log EVERY call to findLimbusRingTilt with its
      // result (ok or failure). Forces visibility regardless of success/failure.
      if (typeof console !== 'undefined') {
        if (limbusRing && limbusRing.ok) {
          console.info('[pupillaryAxis R44h] findLimbusRingTilt SUCCESS : α=' + limbusRing.alpha_deg.toFixed(2) + '° @ axis ' + limbusRing.alpha_axis_deg.toFixed(1) + '°, ' + limbusRing.n_boundary_points + ' boundary pts, RMS=' + limbusRing.rms_residual_mm.toFixed(4) + ' mm');
        } else if (limbusRing) {
          console.warn('[pupillaryAxis R44h] findLimbusRingTilt FAILED : ' + (limbusRing.reason || 'unknown'));
        } else {
          console.warn('[pupillaryAxis R44h] findLimbusRingTilt returned null/undefined');
        }
      }
    } else {
      if (typeof console !== 'undefined') {
        console.warn('[pupillaryAxis R44h] limbusCenter not ok, skipped findLimbusRingTilt : '
          + (limbusCenter ? limbusCenter.reason : 'no limbusCenter object'));
      }
    }
    // Bridge the raw limbus center/ring X component to the same eye-frame
    // convention as κ (+X = TEMPORAL). Raw +X is image-right/patient-left:
    // OD flips, OS is preserved.
    var xSignEye = _rawXToEyeSign(eyeSideCanonical || args.eyeSide);
    var limbus_eye = null;
    if (limbusCenter && limbusCenter.ok) {
      var cx = limbusCenter.recommended.x;
      var cy = limbusCenter.recommended.y;
      var cxEye = xSignEye * cx;
      var ringEye = null;
      if (limbusRing && limbusRing.ok) {
        var axisEye = limbusRing.alpha_axis_deg;
        if (xSignEye < 0) {
          axisEye = (180 - axisEye + 360) % 360;
        }
        ringEye = {
          ok: true,
          alpha_deg: limbusRing.alpha_deg,
          alpha_axis_deg: axisEye,
          method: limbusRing.method || 'unknown',
          plane: limbusRing.plane,
          plane_eye: limbusRing.plane ? {
            a: xSignEye * limbusRing.plane.a,
            b: limbusRing.plane.b,
            c: limbusRing.plane.c
          } : null,
          normal: limbusRing.normal,
          normal_eye: limbusRing.normal ? {
            x: xSignEye * limbusRing.normal.x,
            y: limbusRing.normal.y,
            z: limbusRing.normal.z
          } : null,
          rms_residual_mm: limbusRing.rms_residual_mm,
          n_boundary_points: limbusRing.n_boundary_points,
          boundary_radius_mean_mm: limbusRing.boundary_radius_mean_mm
        };
      }
      // Limbus offset chord (vertex → limbus center) in eye-frame
      var limbusOffsetChord_mm = Math.sqrt(cxEye*cxEye + cy*cy);
      var limbusOffsetAxis_deg = Math.atan2(cy, cxEye) * DEG;
      if (limbusOffsetAxis_deg < 0) limbusOffsetAxis_deg += 360;
      limbus_eye = {
        center_mm: { x: cxEye, y: cy, signFlippedForOD: xSignEye < 0 },
        offset_chord_mm: limbusOffsetChord_mm,
        offset_axis_deg: limbusOffsetAxis_deg,
        bbox: limbusCenter.bbox,
        width_mm: limbusCenter.width_mm,
        height_mm: limbusCenter.height_mm,
        n_valid_cells: limbusCenter.n_valid_cells,
        ring_tilt: ringEye
      };
    }
    return {
      ok: kappa.ok || (limbus_eye != null),
      kappa: kappa,
      limbus: limbus_eye,
      raw_limbus_center: limbusCenter,
      raw_limbus_ring: limbusRing
    };
  }

  // ----------------------------------------------------------------------
  //  Public API
  // ----------------------------------------------------------------------
  var API = {
    cornealNormalAt: cornealNormalAt,
    findPupillaryAxisCrossing: findPupillaryAxisCrossing,
    computeKappaSpherical: computeKappaSpherical,
    computeKappaFromBiometry: computeKappaFromBiometry,
    composeIOLPose: composeIOLPose,
    findLimbusCenter: findLimbusCenter,
    findLimbusRingTilt: findLimbusRingTilt,
    findLimbusCircleInterpalpebral: findLimbusCircleInterpalpebral,
    computeFullGeometryFromBiometry: computeFullGeometryFromBiometry
  };

  if (typeof window !== 'undefined') window.pupillaryAxis = API;
  if (typeof globalThis !== 'undefined') globalThis.pupillaryAxis = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();
