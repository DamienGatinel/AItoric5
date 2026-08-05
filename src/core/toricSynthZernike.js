// src/core/toricSynthZernike.js
//
// AIOLSci Phase 3 — Module 2 : Toric Synth — Wavefront Synthesis on Grid
//
// Synthesises the WAVEFRONT-EQUIVALENT toric OPD of an IOL on the AIOLSci
// grid, expressed as a pure Zernike combination of Z_2^{-2} + Z_2^{+2}
// (astigmatism) with an optional Z_4^0 spherical-aberration component
// (aspheric IOLs). The output matches the AIOLSci grid convention so it can be
// added directly to corneaResult.opl_um in the simulation pipeline.
//
// IMPORTANT: cyl_D is the cylinder magnitude of the synthetic toric IOL
// phase screen at the IOL plane.  By default, axis_deg follows ophthalmic
// POSITIVE-CYLINDER convention: axis_deg is the IOL mark/positive-cylinder axis,
// and the high-power meridian is axis_deg + 90°.  A legacy
// `axisConvention: 'high_power_meridian'` mode is kept for backward-compatible
// tests only.
//
// Coefficient relations (OSA-Noll normalisation) :
//   Z_2^{-2}(ρ,θ) = √6 ρ² sin(2θ)
//   Z_2^{+2}(ρ,θ) = √6 ρ² cos(2θ)
//   Z_4^{0}(ρ,θ) = √5 (6ρ⁴ − 6ρ² + 1)
//
// Positive-cylinder mapping to OSA Zernike (R in mm, cyl in D, c in µm) :
//   c_astig_µm = cyl_D · R(mm)² / (4√6)
//   c_3 = +c_astig · sin(2α)
//   c_5 = +c_astig · cos(2α)
// where α is the positive-cylinder/IOL-mark axis.  In the AIOLSci OPD sign
// convention, a regular steep corneal meridian has its corneal OPD maximum on
// the perpendicular flat meridian.  Therefore a +cylinder IOL whose marks are
// placed on the corneal steep meridian produces the opposite OPD vector and
// cancels the corneal Z₂ astigmatism.
//
// Sphere component (paraxial focus) for IOL : c_4 (Z_2^0) is left to 0 —
// the toric synth is meridian-differential, the spherical equivalent is
// already handled by the main IOL OPD upstream.
//
// Spherical aberration term Z_4^0 : optional, defaults to 0. Aspheric IOL
// designs target −0.20 µm at 6 mm pupil to compensate the average cornea.
//
// Perturbations (used by toricOptimizer Monte Carlo) :
//   • axis rotation δα (deg) : reapplies the axis with α + δα
//   • decentre (dx_mm, dy_mm) : shifts the sampled IOL phase map
//   • tilt (theta_tilt_deg, phi_axis_deg) : uses a rigid 3-D tilted-plane
//     sampling plus an optional Harris/Atchison thin-lens low-order response.
//     It is intentionally NOT represented as a pure Z_1 tip/tilt term, because
//     tip/tilt is removed by image-quality metrics and is not a realistic model
//     of a tilted refracting IOL.
//
// API :
//   synthesizeToricIOL_OPD({
//     cyl_D, axis_deg, R_iol_mm,     // positive-cylinder axis by default
//     X, Y, mask,
//     // optional :
//     sphAberr_um_at_6mm,
//     decentre_dx_mm, decentre_dy_mm,
//     tilt_theta_deg, tilt_phi_deg,
//     inputCoordinateScale / inputScaleAlongAxis / inputScalePerpendicular,
//     inputCoordinateCenterX_mm / inputCoordinateCenterY_mm
//   })  →  Float64Array (OPD in µm, NaN outside mask)
//
//   cylDtoCoefUm(cyl_D, R_mm)     →  c_astig_µm
//   coefUmToCylD(c_astig_um, R_mm) →  cyl_D
//   selfTest(verbose)              →  { ok, results }

(function () {
  'use strict';

  var SQRT3 = Math.sqrt(3);
  var SQRT5 = Math.sqrt(5);
  var SQRT6 = Math.sqrt(6);
  var TWO_PI = 2 * Math.PI;
  var DEG2RAD = Math.PI / 180;

  function _parseFiniteNumber(v, fallback) {
    if (typeof v === 'number') return Number.isFinite(v) ? v : fallback;
    var s = String(v == null ? '' : v).trim().replace(/\s+/g, '');
    if (s.indexOf(',') >= 0 && s.indexOf('.') < 0) s = s.replace(',', '.');
    var n = parseFloat(s);
    return Number.isFinite(n) ? n : fallback;
  }

  /** OSA mapping : cyl in D, R in mm → c_astig in µm. */
  function cylDtoCoefUm(cyl_D, R_mm) {
    cyl_D = _parseFiniteNumber(cyl_D, 0);
    R_mm = _parseFiniteNumber(R_mm, NaN);
    return (cyl_D * R_mm * R_mm) / (4 * SQRT6);
  }
  /** Inverse mapping. */
  function coefUmToCylD(c_astig_um, R_mm) {
    c_astig_um = _parseFiniteNumber(c_astig_um, 0);
    R_mm = _parseFiniteNumber(R_mm, NaN);
    return (c_astig_um * 4 * SQRT6) / (R_mm * R_mm);
  }

  function _normAxis180(axis_deg) {
    var a = _parseFiniteNumber(axis_deg, 0);
    a = a % 180;
    if (a < 0) a += 180;
    return a;
  }


  function _normaliseCylinderConvention(v) {
    var s = (v == null ? 'positive_cylinder' : String(v)).toLowerCase().trim();
    if (s === 'legacy' || s === 'old' || s === 'wavefront_correction_axis' ||
        s === 'steep_meridian' || s === 'high_power' || s === 'high_power_meridian') {
      return 'high_power_meridian';
    }
    return 'positive_cylinder';
  }


  function _finitePositiveOr(v, fallback) {
    v = _parseFiniteNumber(v, NaN);
    return (Number.isFinite(v) && v > 0) ? v : fallback;
  }

  /**
   * Cornea-grid coordinates are entrance-pupil coordinates.  A refracted beam is
   * smaller at the IOL plane by approximately m = 1 - E·K/n.  Applying this
   * coordinate transform before evaluating the IOL phase makes cyl_D a physical
   * IOL-plane labelled cylinder, instead of an effective corneal/pupil cylinder.
   *
   * Isotropic mode: x_iol = m x, y_iol = m y.
   * Anisotropic mode: scale independently along the corneal steep/flat axes.
   */
  function _inputCoordinateTransform(opts, defaultAxisDeg) {
    opts = opts || {};
    var iso = _finitePositiveOr(opts.inputCoordinateScale, NaN);
    if (!Number.isFinite(iso)) iso = _finitePositiveOr(opts.beamScale, NaN);
    if (!Number.isFinite(iso)) iso = _finitePositiveOr(opts.coordinateScale, 1);

    var along = _finitePositiveOr(opts.inputScaleAlongAxis, NaN);
    var perp  = _finitePositiveOr(opts.inputScalePerpendicular, NaN);
    if (!Number.isFinite(along)) along = iso;
    if (!Number.isFinite(perp))  perp  = iso;

    var axis = Number.isFinite(_parseFiniteNumber(opts.inputScaleAxis_deg, NaN)) ? _parseFiniteNumber(opts.inputScaleAxis_deg, 0)
             : (Number.isFinite(_parseFiniteNumber(opts.coordinateScaleAxis_deg, NaN)) ? _parseFiniteNumber(opts.coordinateScaleAxis_deg, 0)
                : defaultAxisDeg);
    axis = _normAxis180(axis) * DEG2RAD;
    var ca = Math.cos(axis), sa = Math.sin(axis);
    var anisotropic = Math.abs(along - perp) > 1e-12;
    // R159 — input beam scaling must be centred on the entrance pupil centre,
    // not necessarily on the vertex/global origin.  Defaults preserve legacy
    // centred-pupil behaviour.
    var cx = Number.isFinite(_parseFiniteNumber(opts.inputCoordinateCenterX_mm, NaN)) ? _parseFiniteNumber(opts.inputCoordinateCenterX_mm, 0)
           : (Number.isFinite(_parseFiniteNumber(opts.inputCoordCenterX_mm, NaN)) ? _parseFiniteNumber(opts.inputCoordCenterX_mm, 0)
              : (Number.isFinite(_parseFiniteNumber(opts.inputCenterX_mm, NaN)) ? _parseFiniteNumber(opts.inputCenterX_mm, 0) : 0));
    var cy = Number.isFinite(_parseFiniteNumber(opts.inputCoordinateCenterY_mm, NaN)) ? _parseFiniteNumber(opts.inputCoordinateCenterY_mm, 0)
           : (Number.isFinite(_parseFiniteNumber(opts.inputCoordCenterY_mm, NaN)) ? _parseFiniteNumber(opts.inputCoordCenterY_mm, 0)
              : (Number.isFinite(_parseFiniteNumber(opts.inputCenterY_mm, NaN)) ? _parseFiniteNumber(opts.inputCenterY_mm, 0) : 0));
    return {
      isotropic: !anisotropic,
      scale: iso,
      scaleAlongAxis: along,
      scalePerpendicular: perp,
      axis_deg: _normAxis180(axis / DEG2RAD),
      centerX_mm: cx,
      centerY_mm: cy,
      apply: function (x, y) {
        var dx = x - cx;
        var dy = y - cy;
        if (!anisotropic) return { x: cx + iso * dx, y: cy + iso * dy };
        var u =  dx * ca + dy * sa;
        var v = -dx * sa + dy * ca;
        u *= along;
        v *= perp;
        return {
          x: cx + u * ca - v * sa,
          y: cy + u * sa + v * ca
        };
      }
    };
  }

  function _cylinderCoefficients(cyl_D, axis_deg, R_iol_mm, convention) {
    var c = cylDtoCoefUm(cyl_D, R_iol_mm);
    var a = _normAxis180(axis_deg);
    var twoAlpha = 2 * a * DEG2RAD;
    if (convention === 'high_power_meridian') {
      // Backward-compatible legacy mode: axis_deg is the high-power/correction
      // meridian; the positive-cylinder axis is therefore 90° away.
      return {
        c3: -c * Math.sin(twoAlpha),
        c5: -c * Math.cos(twoAlpha),
        axis_positive_cylinder_deg: _normAxis180(a + 90),
        axis_iol_mark_deg: _normAxis180(a + 90),
        axis_high_power_meridian_deg: a,
        convention: 'legacy_high_power_meridian'
      };
    }
    // Ophthalmic positive-cylinder convention: axis_deg is the cylinder axis / IOL mark.
    return {
      c3: c * Math.sin(twoAlpha),
      c5: c * Math.cos(twoAlpha),
      axis_positive_cylinder_deg: a,
      axis_iol_mark_deg: a,
      axis_high_power_meridian_deg: _normAxis180(a + 90),
      convention: 'positive_cylinder_IOL_mark_axis'
    };
  }

  function _rotateVectorRodrigues(v, axis, angleRad) {
    var ux = axis.x, uy = axis.y, uz = axis.z;
    var c = Math.cos(angleRad), s = Math.sin(angleRad), one = 1 - c;
    var dot = ux * v.x + uy * v.y + uz * v.z;
    return {
      x: v.x * c + (uy * v.z - uz * v.y) * s + ux * dot * one,
      y: v.y * c + (uz * v.x - ux * v.z) * s + uy * dot * one,
      z: v.z * c + (ux * v.y - uy * v.x) * s + uz * dot * one
    };
  }

  /**
   * Rigid pose of the IOL mid-plane.
   *
   * Incoming rays are assumed parallel to the reference z-axis.  For each pupil
   * coordinate (x,y), the ray is intersected with the tilted IOL mid-plane, then
   * expressed in local IOL coordinates (u,v).  This preserves the geometric
   * effect of tilt on the sampled toric/aspheric phase map without adding a
   * clinically meaningless pure Z_1 wavefront tilt.
   */
  function _buildTiltPose(dx_mm, dy_mm, tilt_theta_deg, tilt_phi_deg) {
    var theta = (_parseFiniteNumber(tilt_theta_deg, 0) || 0) * DEG2RAD;
    var phi = (_parseFiniteNumber(tilt_phi_deg, 0) || 0) * DEG2RAD;
    if (Math.abs(theta) < 1e-12) {
      return {
        tilted: false,
        map: function (x, y) { return { u: x - dx_mm, v: y - dy_mm }; }
      };
    }

    // tilt_phi_deg is the direction toward which the IOL normal leans; the
    // physical rotation axis is therefore phi + 90°.
    var axis = { x: -Math.sin(phi), y: Math.cos(phi), z: 0 };
    var eX = _rotateVectorRodrigues({ x: 1, y: 0, z: 0 }, axis, theta);
    var eY = _rotateVectorRodrigues({ x: 0, y: 1, z: 0 }, axis, theta);
    var n  = _rotateVectorRodrigues({ x: 0, y: 0, z: 1 }, axis, theta);
    var nz = Math.abs(n.z) < 1e-9 ? (n.z < 0 ? -1e-9 : 1e-9) : n.z;

    return {
      tilted: true,
      normal: n,
      eX: eX,
      eY: eY,
      map: function (x, y) {
        // Ray p(t)=[x,y,t] intersects plane n·(p-c)=0, c=[dx,dy,0].
        var z = (n.x * dx_mm + n.y * dy_mm - n.x * x - n.y * y) / nz;
        var qx = x - dx_mm;
        var qy = y - dy_mm;
        var qz = z;
        return {
          u: qx * eX.x + qy * eX.y + qz * eX.z,
          v: qx * eY.x + qy * eY.y + qz * eY.z
        };
      }
    };
  }

  /** OSA/Thibos power-vector representation [M, J0, J45]. */
  function _powerVectorFromMeanCylinder(mean_D, cyl_D, axis_deg) {
    var C = _parseFiniteNumber(cyl_D, 0) || 0;
    var a = _normAxis180(axis_deg) * DEG2RAD;
    return {
      M: _parseFiniteNumber(mean_D, 0) || 0,
      J0: -0.5 * C * Math.cos(2 * a),
      J45: -0.5 * C * Math.sin(2 * a)
    };
  }

  /**
   * Harris/Atchison tilted thin-lens transform for a sphero-cylinder IOL.
   *
   * Returns the delta between the tilted and untilted IOL power vectors in
   * IOL-plane diopters.  This captures the main low-order effect of tilt:
   * induced sphere/cylinder and axis change.  Higher-order coma remains design
   * specific, so it is exposed separately as a calibrated coefficient rather
   * than guessed.
   */
  function tiltedThinLensDeltaPowerVector(opts) {
    opts = opts || {};
    var phiTilt = (_parseFiniteNumber(opts.tilt_theta_deg, 0) || 0) * DEG2RAD;
    if (Math.abs(phiTilt) < 1e-12) {
      return { M: 0, J0: 0, J45: 0, cyl_D: 0, axis_deg: NaN, ok: true, reason: 'zero_tilt' };
    }
    if (!Number.isFinite(_parseFiniteNumber(opts.iol_sphere_D, NaN))) {
      return { M: 0, J0: 0, J45: 0, cyl_D: 0, axis_deg: NaN, ok: false, reason: 'missing_iol_sphere_D' };
    }

    var f0 = _powerVectorFromMeanCylinder(_parseFiniteNumber(opts.iol_sphere_D, 0), _parseFiniteNumber(opts.iol_cyl_D, 0) || 0, opts.axis_deg || 0);

    // The formula uses the rotation-axis azimuth; our UI/optimizer provides the
    // lean direction of the normal.
    var thetaAxis = ((_parseFiniteNumber(opts.tilt_phi_deg, 0) || 0) + 90) * DEG2RAD;
    var mu = _parseFiniteNumber(opts.iol_refractive_index, 1.55);
    var nSur = _parseFiniteNumber(opts.surrounding_index, 1.336);

    var sinp = Math.sin(phiTilt);
    var tan2 = Math.tan(phiTilt); tan2 *= tan2;
    var sec = 1 / Math.cos(phiTilt);
    var secm1 = sec - 1;
    var c2 = Math.cos(2 * thetaAxis);
    var s2 = Math.sin(2 * thetaAxis);
    var s4 = Math.sin(4 * thetaAxis);

    // Harris thin-lens tilted power-vector matrix with surrounding medium term.
    var scale = 0.5 * (1 + (nSur / (2 * mu)) * sinp * sinp);
    var t00 = tan2 + 2;
    var t01 = -tan2 * c2;
    var t02 = -tan2 * s2;
    var t10 = -tan2 * c2;
    var t11 = 2 * sec + secm1 * secm1 * c2 * c2;
    var t12 = 0.5 * secm1 * secm1 * s4;
    var t20 = -tan2 * s2;
    var t21 = 0.5 * secm1 * secm1 * s4;
    var t22 = 2 * sec + secm1 * secm1 * s2 * s2;

    var ft = {
      M:   scale * (t00 * f0.M + t01 * f0.J0 + t02 * f0.J45),
      J0:  scale * (t10 * f0.M + t11 * f0.J0 + t12 * f0.J45),
      J45: scale * (t20 * f0.M + t21 * f0.J0 + t22 * f0.J45)
    };
    var d = { M: ft.M - f0.M, J0: ft.J0 - f0.J0, J45: ft.J45 - f0.J45 };
    d.cyl_D = 2 * Math.sqrt(d.J0 * d.J0 + d.J45 * d.J45);
    d.axis_deg = d.cyl_D > 0 ? _normAxis180(Math.atan2(d.J45, d.J0) / (2 * DEG2RAD) + 90) : NaN;
    d.ok = true;
    d.method = 'Harris_Atchison_tilted_thin_lens_power_vector';
    return d;
  }

  function _addTiltedThinLensLowOrder(cBase, opts, R_iol_mm) {
    var d = tiltedThinLensDeltaPowerVector(opts);
    if (!d.ok) return d;

    // Convert IOL-plane delta powers to the OPD plane used by the caller.  The
    // OPD-first optimizer passes ratio=1 because the cornea has already been
    // propagated to the IOL plane.  Legacy callers may still supply a ratio for
    // corneal-equivalent comparisons.  This remains a low-order surrogate for
    // robust ranking, not a substitute for full ray tracing of the IOL design.
    var ratio = Number.isFinite(_parseFiniteNumber(opts.iol_to_corneal_ratio, NaN)) ? _parseFiniteNumber(opts.iol_to_corneal_ratio, 1) : 1;
    var dM   = d.M   * ratio;
    var dJ0  = d.J0  * ratio;
    var dJ45 = d.J45 * ratio;

    cBase.c4 += -dM * R_iol_mm * R_iol_mm / (4 * SQRT3);
    cBase.c5 +=  dJ0 * R_iol_mm * R_iol_mm / (2 * SQRT6);
    cBase.c3 +=  dJ45 * R_iol_mm * R_iol_mm / (2 * SQRT6);

    d.M_wavefront_D = dM;
    d.J0_wavefront_D = dJ0;
    d.J45_wavefront_D = dJ45;
    d.cyl_wavefront_D = 2 * Math.sqrt(dJ0 * dJ0 + dJ45 * dJ45);
    return d;
  }

  /**
   * Synthesise the toric IOL OPD on the AIOLSci grid.
   *
   * @param {Object} opts
   *   cyl_D                {number}  IOL-plane toric positive cylinder magnitude
   *   axis_deg             {number}  TABO positive-cylinder/IOL-mark axis by default
   *   axisConvention       {string}  'positive_cylinder' [default] or 'high_power_meridian'
   *   R_iol_mm             {number}  pupil radius at IOL plane (mm)
   *   X, Y                 {Float64Array} flat grid (mm)
   *   mask                 {Uint8Array}   1=inside pupil
   *   sphAberr_um_at_6mm   {number} [0]   asphéric SA target at 6 mm pupil (µm)
   *   decentre_dx_mm       {number} [0]   horizontal decentre (mm)
   *   decentre_dy_mm       {number} [0]   vertical decentre (mm)
   *   tilt_theta_deg       {number} [0]   tilt magnitude (deg of optic axis tilt)
   *   tilt_phi_deg         {number} [0]   azimuth of tilt direction (deg)
   *   inputCoordinateScale {number} [1]   isotropic cornea→IOL lateral beam scale
   *   inputScaleAlongAxis  {number} [1]   anisotropic scale along inputScaleAxis_deg
   *   inputScalePerpendicular {number} [1] scale perpendicular to inputScaleAxis_deg
   *   inputScaleAxis_deg   {number} [axis_deg] axis for anisotropic scale
   *
   * @returns {Float64Array} OPD in µm (NaN outside mask)
   */
  function synthesizeToricIOL_OPD(opts) {
    if (!opts || !opts.X || !opts.Y || !opts.mask) {
      throw new Error('synthesizeToricIOL_OPD: need X, Y, mask');
    }
    var cyl_D    = _parseFiniteNumber(opts.cyl_D, 0) || 0;
    var axisDeg  = _parseFiniteNumber(opts.axis_deg, 0);
    var R_iol    = _parseFiniteNumber(opts.R_iol_mm, NaN);
    if (!Number.isFinite(R_iol) || R_iol <= 0) {
      throw new Error('synthesizeToricIOL_OPD: invalid R_iol_mm');
    }
    var N = opts.X.length;
    var X = opts.X, Y = opts.Y, mask = opts.mask;

    // Convert cylinder to OSA Zernike coefficients.  Default is ophthalmic
    // positive-cylinder convention: axis_deg is the IOL mark / positive-cylinder
    // axis.  The high-power meridian is axis_deg + 90°.
    var axisConvention = _normaliseCylinderConvention(opts.axisConvention || opts.cylinderConvention);
    var cylCoeffs = _cylinderCoefficients(cyl_D, axisDeg, R_iol, axisConvention);
    var c3 = cylCoeffs.c3;                          // Z_2^-2
    var c5 = cylCoeffs.c5;                          // Z_2^+2
    var inputCoord = _inputCoordinateTransform(opts, cylCoeffs.axis_positive_cylinder_deg);

    // Spherical aberration : Aspheric IOLs target a specific Z_4^0 magnitude.
    // The published convention quotes the value AT A 6 mm PUPIL — we have to
    // rescale to the current R_iol if R_iol != 3 mm.
    // Z_4^0 magnitude at the pupil edge ρ=1 scales as R^4 (since the radial
    // polynomial is dimensionless and the coefficient absorbs the scaling).
    // For an OSA coefficient quoted at R0=3mm, scaling to R=R_iol :
    //   c_sa(R) = c_sa(R0) · (R / R0)^4
    var c12 = 0;
    var sa6 = _parseFiniteNumber(opts.sphAberr_um_at_6mm, NaN);
    if (Number.isFinite(sa6) && sa6 !== 0) {
      var R0 = 3.0;      // 6 mm diameter = 3 mm radius
      c12 = sa6 * Math.pow(R_iol / R0, 4);
    }

    // Tilt is NOT added as Z_1 tip/tilt.  Pure Z_1 is removed by the
    // image-quality evaluator and does not represent a tilted refracting IOL.
    // We use two components instead:
    //   1) rigid 3-D sampling of the IOL phase map on its tilted mid-plane;
    //   2) optional Harris/Atchison tilted-thin-lens low-order response when
    //      iol_sphere_D is supplied by the optimizer.
    var tiltThetaDeg = _parseFiniteNumber(opts.tilt_theta_deg, 0) || 0;
    var tiltPhiDeg   = _parseFiniteNumber(opts.tilt_phi_deg, 0) || 0;
    var dx = _parseFiniteNumber(opts.decentre_dx_mm, 0) || 0;
    var dy = _parseFiniteNumber(opts.decentre_dy_mm, 0) || 0;
    var pose = _buildTiltPose(dx, dy, tiltThetaDeg, tiltPhiDeg);

    var coeffs = { c3: c3, c4: 0, c5: c5 };
    var tiltLowOrder = null;
    if (Number.isFinite(_parseFiniteNumber(opts.iol_sphere_D, NaN)) && Math.abs(tiltThetaDeg) > 1e-12) {
      tiltLowOrder = _addTiltedThinLensLowOrder(coeffs, {
        iol_sphere_D: opts.iol_sphere_D,
        iol_cyl_D: opts.iol_cyl_D,
        axis_deg: cylCoeffs.axis_positive_cylinder_deg,
        tilt_theta_deg: tiltThetaDeg,
        tilt_phi_deg: tiltPhiDeg,
        iol_refractive_index: opts.iol_refractive_index,
        surrounding_index: opts.surrounding_index,
        iol_to_corneal_ratio: opts.iol_to_corneal_ratio
      }, R_iol);
    }
    c3 = coeffs.c3;
    var c4 = coeffs.c4;
    c5 = coeffs.c5;

    // Optional calibrated coma response.  It is deliberately zero by default
    // because coma is highly IOL-design specific; set this from bench/Zemax data
    // for a given implant family if available.
    var comaPerDeg = Number.isFinite(_parseFiniteNumber(opts.tilt_coma_um_per_deg, NaN)) ? _parseFiniteNumber(opts.tilt_coma_um_per_deg, 0) : 0;
    var c_coma = comaPerDeg * tiltThetaDeg * Math.pow(R_iol / 3.0, 3);
    var tiltAzi = tiltPhiDeg * DEG2RAD;
    var c_coma_x = c_coma * Math.cos(tiltAzi); // OSA Z_3^+1
    var c_coma_y = c_coma * Math.sin(tiltAzi); // OSA Z_3^-1

    var opd = new Float64Array(N);
    var R2 = R_iol * R_iol;
    for (var i = 0; i < N; i++) {
      if (!mask[i]) { opd[i] = NaN; continue; }
      var xyIol = inputCoord.apply(X[i], Y[i]);
      var uv = pose.map(xyIol.x, xyIol.y);
      var xi = uv.u;
      var yi = uv.v;
      var r2 = xi * xi + yi * yi;
      if (r2 > R2) { opd[i] = NaN; continue; }
      var rho2 = r2 / R2;
      var rho  = Math.sqrt(rho2);
      var theta = Math.atan2(yi, xi);
      var sum = 0;
      // Z_2^-2 : √6 ρ² sin(2θ)
      sum += c3 * SQRT6 * rho2 * Math.sin(2 * theta);
      // Z_2^+2 : √6 ρ² cos(2θ)
      sum += c5 * SQRT6 * rho2 * Math.cos(2 * theta);
      // Z_2^0  : √3 (2ρ² − 1) — defocus induced by tilted lens power.
      if (c4 !== 0) {
        sum += c4 * SQRT3 * (2 * rho2 - 1);
      }
      // Z_4^0  : √5 (6ρ⁴ − 6ρ² + 1)
      if (c12 !== 0) {
        sum += c12 * SQRT5 * (6 * rho2 * rho2 - 6 * rho2 + 1);
      }
      // Optional OSA coma Z_3^±1, calibrated externally.
      if (c_coma_x !== 0) {
        sum += c_coma_x * Math.sqrt(8) * (3 * rho2 * rho - 2 * rho) * Math.cos(theta);
      }
      if (c_coma_y !== 0) {
        sum += c_coma_y * Math.sqrt(8) * (3 * rho2 * rho - 2 * rho) * Math.sin(theta);
      }
      opd[i] = sum;
    }
    try {
      Object.defineProperty(opd, '_toricSynthMeta', {
        value: {
          tiltPose: { tilted: !!pose.tilted },
          tiltLowOrder: tiltLowOrder,
          coma_um_per_deg: comaPerDeg,
          inputCoordinateTransform: {
            scale: inputCoord.scale,
            scaleAlongAxis: inputCoord.scaleAlongAxis,
            scalePerpendicular: inputCoord.scalePerpendicular,
            axis_deg: inputCoord.axis_deg,
            isotropic: inputCoord.isotropic
          },
          cylinderConvention: cylCoeffs.convention,
          axis_positive_cylinder_deg: cylCoeffs.axis_positive_cylinder_deg,
          axis_iol_mark_deg: cylCoeffs.axis_iol_mark_deg,
          axis_high_power_meridian_deg: cylCoeffs.axis_high_power_meridian_deg
        },
        enumerable: false
      });
    } catch (_) {}
    return opd;
  }

  // ── selfTest ─────────────────────────────────────────────────────

  function _buildTestGrid(N, R_mm) {
    var X = new Float64Array(N * N);
    var Y = new Float64Array(N * N);
    var mask = new Uint8Array(N * N);
    var step = (2 * R_mm) / (N - 1);
    for (var iy = 0; iy < N; iy++) {
      for (var ix = 0; ix < N; ix++) {
        var ii = iy * N + ix;
        var x = -R_mm + ix * step;
        var y = -R_mm + iy * step;
        X[ii] = x; Y[ii] = y;
        mask[ii] = (x * x + y * y <= R_mm * R_mm) ? 1 : 0;
      }
    }
    return { X: X, Y: Y, mask: mask, N: N, R_mm: R_mm };
  }

  function _rmsInsideMask(opd, mask) {
    var n = 0, sum = 0, sumSq = 0;
    for (var i = 0; i < opd.length; i++) {
      if (!mask[i]) continue;
      var v = opd[i];
      if (!Number.isFinite(v)) continue;
      sum += v;
      sumSq += v * v;
      n++;
    }
    if (n === 0) return NaN;
    var mean = sum / n;
    return Math.sqrt(Math.max(0, sumSq / n - mean * mean));
  }

  function selfTest(verbose) {
    var results = [];
    function ok(name, cond, detail) {
      results.push({ name: name, pass: !!cond, detail: detail });
      if (verbose && typeof console !== 'undefined' && console.log) {
        console.log('[toricSynthZernike.selfTest]', cond ? 'PASS' : 'FAIL',
                    '·', name, detail ? '· ' + detail : '');
      }
    }
    var g = _buildTestGrid(64, 3.0);

    // T1 — Round-trip cyl→coef→cyl
    var c1 = cylDtoCoefUm(1.0, 3.0);
    var c1back = coefUmToCylD(c1, 3.0);
    ok('cylDtoCoefUm round-trip', Math.abs(c1back - 1.0) < 1e-12,
       'c=' + c1.toFixed(4) + 'µm · back=' + c1back.toFixed(6) + 'D');

    // T2 — 1 D positive cylinder at axis 0° : c_5 should equal +c_astig, c_3 ≈ 0.
    var opd1 = synthesizeToricIOL_OPD({
      cyl_D: 1.0, axis_deg: 0, R_iol_mm: 3.0,
      X: g.X, Y: g.Y, mask: g.mask
    });
    var c_astig_expected = cylDtoCoefUm(1.0, 3.0);
    // At (x=R,y=0) → ρ=1, θ=0, OPD = +c_astig·√6·1·cos(0) = +c_astig·√6
    var idx_right = Math.floor(g.N / 2) * g.N + (g.N - 1);
    var opd_right = opd1[idx_right];
    // Account for the boundary mask : the rightmost pixel might be just inside.
    // Use a nearby pixel ρ ≈ 1 instead.
    var probe_idx = -1, max_r2 = 0;
    for (var i = 0; i < opd1.length; i++) {
      if (!g.mask[i]) continue;
      var yi = g.Y[i], xi = g.X[i];
      if (Math.abs(yi) > 0.1) continue;   // near y=0
      if (xi < 0) continue;                // right side
      var r2 = xi * xi + yi * yi;
      if (r2 > max_r2) { max_r2 = r2; probe_idx = i; }
    }
    var rho_probe = Math.sqrt(max_r2) / 3.0;
    var theta_probe = Math.atan2(g.Y[probe_idx], g.X[probe_idx]);
    var expected = c_astig_expected * SQRT6 * rho_probe * rho_probe * Math.cos(2 * theta_probe);
    ok('1D cyl axis 0° probe value',
       Math.abs(opd1[probe_idx] - expected) < 1e-9,
       'opd=' + opd1[probe_idx].toFixed(4) + 'µm · expected=' + expected.toFixed(4) + 'µm');

    // T3 — RMS scales linearly with cyl
    var opd2 = synthesizeToricIOL_OPD({
      cyl_D: 2.0, axis_deg: 0, R_iol_mm: 3.0,
      X: g.X, Y: g.Y, mask: g.mask
    });
    var rms1 = _rmsInsideMask(opd1, g.mask);
    var rms2 = _rmsInsideMask(opd2, g.mask);
    ok('RMS scales linearly with cyl (factor 2)',
       Math.abs(rms2 / rms1 - 2.0) < 0.01,
       'rms1=' + rms1.toFixed(4) + 'µm · rms2=' + rms2.toFixed(4) + 'µm · ratio=' + (rms2/rms1).toFixed(3));

    // T4 — Positive-cylinder axis 90° vs 0° should be sign-flipped on c_5.
    // For positive-cylinder axis 90° : c_5 = +c·cos(180°) = -c.
    // → wavefront has opposite sign at (x=R, y=0) compared to axis 0°.
    var opd90 = synthesizeToricIOL_OPD({
      cyl_D: 1.0, axis_deg: 90, R_iol_mm: 3.0,
      X: g.X, Y: g.Y, mask: g.mask
    });
    ok('Axis 90° flips sign vs axis 0° at (x=R,y=0)',
       Math.sign(opd90[probe_idx]) !== Math.sign(opd1[probe_idx])
         || Math.abs(opd90[probe_idx]) < 1e-9,
       'opd_0=' + opd1[probe_idx].toFixed(4) + ' · opd_90=' + opd90[probe_idx].toFixed(4));

    // T5 — Spherical aberration term adds Z_4^0 component
    var opd_with_SA = synthesizeToricIOL_OPD({
      cyl_D: 0, axis_deg: 0, R_iol_mm: 3.0,
      X: g.X, Y: g.Y, mask: g.mask,
      sphAberr_um_at_6mm: -0.20    // typical aspheric IOL target
    });
    var rmsSA = _rmsInsideMask(opd_with_SA, g.mask);
    // Z_4^0 at R_iol=3 mm, c_sa = -0.20 * (3/3)^4 = -0.20 µm
    // RMS of c · Z_4^0 over unit disk = |c| (orthonormal basis)
    ok('Aspheric Z_4^0 RMS ≈ |c_sa|',
       Math.abs(rmsSA - 0.20) < 0.02,
       'rms=' + rmsSA.toFixed(4) + 'µm · expected≈0.20µm');

    // T6 — Decentre shifts the pattern (peak OPD moves)
    var opd_decentre = synthesizeToricIOL_OPD({
      cyl_D: 1.0, axis_deg: 0, R_iol_mm: 3.0,
      X: g.X, Y: g.Y, mask: g.mask,
      decentre_dx_mm: 0.5
    });
    // The OPD at (x=R, y=0) should be different from the centred case
    ok('Decentre 0.5mm changes OPD at (x=R,y=0)',
       Math.abs(opd_decentre[probe_idx] - opd1[probe_idx]) > 0.05,
       'centred=' + opd1[probe_idx].toFixed(4)
       + ' · decentre=' + opd_decentre[probe_idx].toFixed(4) + 'µm');

    // T7 — Axis 45° gives equal c_3 and c_5 magnitudes (after sign)
    //  axis 45° → 2α=90° → c_3 = -c·sin(90°) = -c, c_5 = -c·cos(90°) = 0
    var opd45 = synthesizeToricIOL_OPD({
      cyl_D: 1.0, axis_deg: 45, R_iol_mm: 3.0,
      X: g.X, Y: g.Y, mask: g.mask
    });
    // RMS at axis 45° should equal RMS at axis 0° (rotation invariance of magnitude)
    var rms45 = _rmsInsideMask(opd45, g.mask);
    // Tolerance relaxed to 0.02 µm — finite-grid discretisation at 64×64
    // gives ~1% RMS difference between aligned/diagonal axes for the same
    // physical wavefront. In continuous space the equality is exact (OSA
    // basis is rotation-invariant in magnitude).
    ok('Axis 45° RMS equals axis 0° RMS (rotation invariance, grid 64²)',
       Math.abs(rms45 - rms1) < 0.02,
       'rms_0=' + rms1.toFixed(4) + ' · rms_45=' + rms45.toFixed(4)
       + ' · Δ=' + Math.abs(rms45-rms1).toFixed(4) + ' (grid discretisation)');

    // T8 — Positive-cylinder axis convention cancels a corneal OPD whose
    // maximum is 90° away from the positive-cylinder/IOL-mark axis.
    var corneaWTR = new Float64Array(opd90.length);
    for (var k = 0; k < corneaWTR.length; k++) {
      var v = opd90[k];
      corneaWTR[k] = Number.isFinite(v) ? -v : NaN;
    }
    var iolAxis90 = synthesizeToricIOL_OPD({
      cyl_D: 1.0, axis_deg: 90, axisConvention: 'positive_cylinder', R_iol_mm: 3.0,
      X: g.X, Y: g.Y, mask: g.mask
    });
    var sumCancel = new Float64Array(iolAxis90.length);
    for (var kk = 0; kk < sumCancel.length; kk++) {
      sumCancel[kk] = Number.isFinite(corneaWTR[kk]) && Number.isFinite(iolAxis90[kk])
        ? corneaWTR[kk] + iolAxis90[kk] : NaN;
    }
    ok('Positive-cylinder axis 90° cancels opposite corneal astigmatism',
       _rmsInsideMask(sumCancel, g.mask) < 1e-9,
       'rms=' + _rmsInsideMask(sumCancel, g.mask).toExponential(3) + 'µm');

    // T9 — A tilted spherical IOL induces low-order cylinder. This catches the
    // old bug where tilt was represented only as Z_1 tip/tilt and then removed
    // by the evaluator.
    var dTilt = tiltedThinLensDeltaPowerVector({
      iol_sphere_D: 20.0,
      iol_cyl_D: 0,
      axis_deg: 0,
      tilt_theta_deg: 5,
      tilt_phi_deg: 0,
      iol_refractive_index: 1.55,
      surrounding_index: 1.336
    });
    ok('Tilted thin-lens model induces ≈0.15D cyl for 20D IOL @5°',
       dTilt.ok && dTilt.cyl_D > 0.10 && dTilt.cyl_D < 0.20,
       'cyl=' + dTilt.cyl_D.toFixed(4) + 'D · axis='
       + (Number.isFinite(dTilt.axis_deg) ? dTilt.axis_deg.toFixed(1) : 'NaN'));

    // T10 — With a supplied sphere power, tilt changes the OPD even for a
    // non-toric IOL.
    var opdTiltedSphere = synthesizeToricIOL_OPD({
      cyl_D: 0, axis_deg: 0, R_iol_mm: 3.0,
      X: g.X, Y: g.Y, mask: g.mask,
      iol_sphere_D: 20.0,
      iol_cyl_D: 0,
      iol_to_corneal_ratio: 1,
      tilt_theta_deg: 5,
      tilt_phi_deg: 0
    });
    ok('Tilted spherical IOL produces residual low-order OPD',
       _rmsInsideMask(opdTiltedSphere, g.mask) > 0.02,
       'rms=' + _rmsInsideMask(opdTiltedSphere, g.mask).toFixed(4) + 'µm');

    // T11 — Cornea→IOL lateral beam scaling: a labelled physical cylinder
    // evaluated at x_iol=m·x has effective pupil-plane astigmatic amplitude m².
    var mScale = 0.82;
    var opdScaled = synthesizeToricIOL_OPD({
      cyl_D: 1.0, axis_deg: 0, R_iol_mm: 3.0,
      X: g.X, Y: g.Y, mask: g.mask,
      inputCoordinateScale: mScale
    });
    var ratioScale = _rmsInsideMask(opdScaled, g.mask) / _rmsInsideMask(opd1, g.mask);
    ok('inputCoordinateScale m makes effective toric OPD scale as m²',
       Math.abs(ratioScale - mScale*mScale) < 0.015,
       'ratio=' + ratioScale.toFixed(4) + ' · expected=' + (mScale*mScale).toFixed(4));

    var allPass = results.every(function (r) { return r.pass; });
    return { ok: allPass, results: results };
  }

  // ── Exports ──────────────────────────────────────────────────────
  if (typeof window !== 'undefined') {
    window.toricSynthZernike = {
      synthesizeToricIOL_OPD: synthesizeToricIOL_OPD,
      cylDtoCoefUm:           cylDtoCoefUm,
      coefUmToCylD:           coefUmToCylD,
      tiltedThinLensDeltaPowerVector: tiltedThinLensDeltaPowerVector,
      selfTest:               selfTest
    };
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      synthesizeToricIOL_OPD: synthesizeToricIOL_OPD,
      cylDtoCoefUm:           cylDtoCoefUm,
      coefUmToCylD:           coefUmToCylD,
      tiltedThinLensDeltaPowerVector: tiltedThinLensDeltaPowerVector,
      selfTest:               selfTest
    };
  }
})();
