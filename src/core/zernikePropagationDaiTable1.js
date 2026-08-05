// src/core/zernikePropagationDaiTable1.js
//
// Implementation of Table 1 from
//   Dai G.M., Campbell C.E., Chen L., Zhao H., Chernyak D. (2009)
//   "Wavefront propagation from one plane to another with the use of
//    Zernike polynomials and Taylor monomials."
//   Applied Optics 48 (3), 477-488. — Table 1 page 481.
//
// Coefficients g_i of the direction factor a(u, v) = |∇W|², expressed
// as functions of the original Zernike coefficients c_i (ANSI/Noll
// single index), up to the 4th order (i ≤ 14, so c_1..c_14 are inputs).
// The propagated wavefront on the new pupil radius R' is then
//
//     c'_i = c_i + (|d| / 2R²) · g_i      [Dai Eq. 19]
//
// Inputs : c is a Float64Array (or plain array) of length ≥ 15, with
// c[0] unused (we follow Dai's 1-based indexing), or length ≥ 14 if
// 0-based.
//
// IMPORTANT — verification status :
//   - Coefficients g_0 through g_26 are transcribed from the printed
//     paper Table 1 (page 481), provided by the AIOLSci operator
//     2026-05-09.
//   - g_27 is truncated in the source transcription; verify on the
//     printed paper before using order 6+ of the propagation.
//   - Identity tests (c = 0 → g = 0) and one cross-check against the
//     vertex-correction formula (pure sphere case) should be run
//     before clinical use.

(function () {
  'use strict';

  var SQRT2 = Math.sqrt(2);
  var SQRT3 = Math.sqrt(3);
  var SQRT5 = Math.sqrt(5);
  var SQRT6 = Math.sqrt(6);
  var SQRT7 = Math.sqrt(7);
  var SQRT10 = Math.sqrt(10);
  var SQRT15 = Math.sqrt(15);
  var SQRT_2_OVER_5 = Math.sqrt(2 / 5);
  var SQRT_2_OVER_7 = Math.sqrt(2 / 7);
  var SQRT_3_OVER_5 = Math.sqrt(3 / 5);

  /**
   * Compute the direction-factor Zernike coefficients g[0..27] from the
   * input wavefront Zernike coefficients c[1..14] (ANSI 1-based indices).
   *
   * The result g[i] is then combined with c[i] via Dai Eq. 19 :
   *     c'_i = c_i + (|d| / 2R²) · g_i
   *
   * @param {Array<number>|Float64Array} c
   *        Zernike coefficients ; length ≥ 15. c[0] is ignored.
   *        c[i] is the coefficient of Z_i (ANSI ordering).
   *        Coefficients beyond i=14 are not used by this Table-1
   *        implementation (Dai validates only up to 4th order).
   * @return {Float64Array} g of length 28, where g[i] is the
   *         induced Zernike coef on the new pupil. Indices 0..14
   *         correspond to existing modes (added to c_i in Eq. 19) ;
   *         indices 15..27 are *new* modes induced by the propagation
   *         (Dai Eq. 17 grows the radial order to p' = 2p − 2).
   */
  function daiTable1(c) {
    // Convenience accessors — Dai uses 1-based indexing in his tables.
    var c1 = c[1], c2 = c[2], c3 = c[3], c4 = c[4], c5 = c[5];
    var c6 = c[6], c7 = c[7], c8 = c[8], c9 = c[9];
    var c10 = c[10], c11 = c[11], c12 = c[12], c13 = c[13], c14 = c[14];

    var g = new Float64Array(28);

    // g0 — piston-like induced term (mode i=0)
    g[0] = 4 * (
      c1*c1 + c2*c2 + 3*c3*c3 + 6*c4*c4 + 3*c5*c5 + 6*c6*c6
      + 14*c7*c7 + 14*c8*c8 + 6*c9*c9
      + 10*c10*c10 + 25*c11*c11 + 30*c12*c12 + 25*c13*c13 + 10*c14*c14
      + 2*SQRT2 * (c1*c7 + c2*c8)
      + 2*SQRT15 * (c3*c11 + 2*c4*c12 + c5*c13)
    );

    // g1
    g[1] = 4 * (
      SQRT6 * c2*c3
      + c1 * (2*SQRT5*c12 - SQRT10*c13 + 2*SQRT3*c4 - SQRT6*c5)
      + 6*SQRT5*c13*c6 - 6*SQRT5*c14*c6 + 4*SQRT3*c5*c6
      + 14*SQRT10*c12*c7 - 14*SQRT5*c13*c7
      + 8*SQRT6*c4*c7 - 4*SQRT3*c5*c7
      + 4*SQRT3*c3*c8
      + SQRT5*c11 * (SQRT2*c2 + 14*c8 - 6*c9)
      + 6*SQRT5*c10*c9 - 4*SQRT3*c3*c9
    );

    // g2
    g[2] = 4 * (
      SQRT10*c13*c2
      + c1 * (SQRT10*c11 + SQRT6*c3)
      + 2*SQRT3*c2*c4 + SQRT6*c2*c5
      + 6*SQRT5*c10*c6 + 6*SQRT5*c11*c6 + 4*SQRT3*c3*c6
      + 14*SQRT5*c11*c7 + 4*SQRT3*c3*c7
      + 14*SQRT5*c13*c8 + 8*SQRT6*c4*c8 + 4*SQRT3*c5*c8
      + 2*SQRT5*c12 * (c2 + 7*SQRT2*c8)
      + 6*SQRT5*c13*c9 + 6*SQRT5*c14*c9 + 4*SQRT3*c5*c9
    );

    // g3
    g[3] = 4 * (
      9*SQRT6*c10*c13 + 6*SQRT5*c12*c3 - 3*SQRT10*c14*c3
      + 4*SQRT3*c3*c4
      + 3*c11 * (14*SQRT3*c12 - 3*SQRT6*c14 + 4*SQRT5*c4)
      + 3*SQRT10*c10*c5
      + 2*SQRT3*c2*c6 + 2*SQRT3*c2*c7 + 2*SQRT3*c1*c8
      + 5*SQRT6*c6*c8 + 10*SQRT6*c7*c8
      - 2*SQRT3*c1*c9 - 5*SQRT6*c7*c9
    );

    // g4
    g[4] = 4 * (
      6*SQRT3*c10*c10 + 15*SQRT3*c11*c11 + 18*SQRT3*c12*c12
      + 15*SQRT3*c13*c13 + 6*SQRT3*c14*c14
      + 6*SQRT5*c11*c3 + SQRT3*c3*c3
      + 12*SQRT5*c12*c4 + 2*SQRT3*c4*c4
      + 6*SQRT5*c13*c5 + SQRT3*c5*c5
      + 3*SQRT3*c6*c6
      + 2*SQRT6*c1*c7 + 7*SQRT3*c7*c7
      + 2*SQRT6*c2*c8 + 7*SQRT3*c8*c8
      + 3*SQRT3*c9*c9
    );

    // g5
    g[5] = 4 * (
      9*SQRT6*c10*c11 + 42*SQRT3*c12*c13 + 9*SQRT6*c13*c14
      + 3*SQRT10*c10*c3 + 12*SQRT5*c13*c4 + 6*SQRT5*c12*c5
      + 3*SQRT10*c14*c5 + 4*SQRT3*c4*c5
      + 2*SQRT3*c1*c6 - 2*SQRT3*c1*c7 + 5*SQRT6*c6*c7 - 5*SQRT6*c7*c7
      + 2*SQRT3*c2*c8 + 5*SQRT6*c8*c8
      + 2*SQRT3*c2*c9 + 5*SQRT6*c8*c9
    );

    // g6 — note the explicit /5 at the end
    g[6] = (
      8*SQRT5*c1*(c13 - c14)
      + 4 * (
        10*SQRT5*c11*c2 + 54*SQRT5*c12*c6 + 30*SQRT3*c4*c6
        + 55*SQRT10*c13*c7 - 28*SQRT10*c14*c7 + 15*SQRT6*c5*c7
        + 55*SQRT10*c11*c8 + 15*SQRT6*c3*c8
        + 2*SQRT5*c10*(5*c2 + 14*SQRT2*c8)
      )
    ) / 5;

    // g7
    g[7] = (
      4 * (
        10*SQRT5*c1*(SQRT2*c12 - c13)
        + 21*SQRT10*c13*c6 - 12*SQRT10*c14*c6 + 5*SQRT6*c5*c6
        + 86*SQRT5*c12*c7 - 34*SQRT10*c13*c7
        + 30*SQRT3*c4*c7 - 10*SQRT6*c5*c7
        + 10*SQRT6*c3*c8
        + SQRT5*c11*(10*c2 + SQRT2*(34*c8 - 21*c9))
        + 12*SQRT10*c10*c9 - 5*SQRT6*c3*c9
      )
    ) / 5;

    // g8
    g[8] = (
      4 * (
        10*SQRT5*c1*c11 + 10*SQRT5*c13*c2
        + 12*SQRT10*c10*c6 + 21*SQRT10*c11*c6 + 5*SQRT6*c3*c6
        + 34*SQRT10*c11*c7 + 10*SQRT6*c3*c7
        + 34*SQRT10*c13*c8 + 30*SQRT3*c4*c8 + 10*SQRT6*c5*c8
        + 2*SQRT5*c12*(5*SQRT2*c2 + 43*c8)
        + 21*SQRT10*c13*c9 + 12*SQRT10*c14*c9 + 5*SQRT6*c5*c9
      )
    ) / 5;

    // g9
    g[9] = (
      8*SQRT5*c1*(c10 - c11)
      + 4 * (
        10*SQRT5*c14*c2
        + 28*SQRT10*c10*c7 - 55*SQRT10*c11*c7 - 15*SQRT6*c3*c7
        + 28*SQRT10*c14*c8 + 15*SQRT6*c5*c8
        + 5*SQRT5*c13*(2*c2 + 11*SQRT2*c8)
        + 54*SQRT5*c12*c9 + 30*SQRT3*c4*c9
      )
    ) / 5;

    // g10
    g[10] = 8 * (
      10*SQRT6*c13*c3
      + 20*c10*(2*SQRT5*c12 + SQRT3*c4)
      + 10*c11*(4*SQRT10*c13 + SQRT6*c5)
      + 9*SQRT10*c6*c8 + 9*SQRT10*c7*c9
    ) / 5;

    // g11
    g[11] = 4 * (
      30*SQRT3*c12*c3 - 5*SQRT6*c14*c3
      + 5*c11*(22*SQRT5*c12 - 5*SQRT10*c14 + 8*SQRT3*c4)
      + 5*c10*(5*SQRT10*c13 + SQRT6*c5)
      + 9*SQRT10*c6*c8 + 18*SQRT10*c7*c8 - 9*SQRT10*c7*c9
    ) / 5;

    // g12 — pure quadratic-in-c terms
    g[12] = (
      8*SQRT5*c10*c10 + 32*SQRT5*c11*c11 + 48*SQRT5*c12*c12
      + 32*SQRT5*c13*c13 + 8*SQRT5*c14*c14
      + 16*SQRT3*c11*c3 + 32*SQRT3*c12*c4 + 16*SQRT3*c13*c5
      + 12*c6*c6 / SQRT5
      + 12*SQRT5*c7*c7 + 12*SQRT5*c8*c8
      + 12*c9*c9 / SQRT5
    );

    // g13
    g[13] = 4 * (
      110*SQRT5*c12*c13 + 25*SQRT10*c13*c14
      + 5*c10*(5*SQRT10*c11 + SQRT6*c3)
      + 40*SQRT3*c13*c4 + 30*SQRT3*c12*c5 + 5*SQRT6*c14*c5
      + 9*SQRT10*c6*c7 - 9*SQRT10*c7*c7
      + 9*SQRT10*c8*c8 + 9*SQRT10*c8*c9
    ) / 5;

    // g14
    g[14] = (
      -32*SQRT10*c11*c11 + 32*SQRT10*c13*c13 + 64*SQRT5*c12*c14
      - 16*SQRT6*c11*c3 + 32*SQRT3*c14*c4 + 16*SQRT6*c13*c5
      - 72*SQRT_2_OVER_5*c6*c7 + 72*SQRT_2_OVER_5*c8*c9
    );

    // ── Modes 15..27 : new (induced) Zernike modes that did not exist
    //    in the original 4th-order expansion ; they appear because
    //    propagation grows the radial order (Dai p' = 2p − 2, so an
    //    order-4 input generates an order-6 output).

    // g15
    g[15] = 16 * SQRT15 * (c13*c6 + c14*c7 + c10*c8 + c11*c9);

    // g16
    g[16] = 16 * SQRT_3_OVER_5 * (
      3*SQRT2*c12*c6 + 5*c13*c7 - 2*c14*c7 + 2*c10*c8 + 5*c11*c8
    );

    // g17
    g[17] = 8 * SQRT_3_OVER_5 * (
      3*c13*c6 - c14*c6 + 9*SQRT2*c12*c7 - 7*c13*c7
      + 7*c11*c8 + c10*c9 - 3*c11*c9
    );

    // g18
    g[18] = 8 * SQRT_3_OVER_5 * (
      c10*c6 + 3*c11*c6 + 7*c11*c7
      + 9*SQRT2*c12*c8 + 7*c13*c8 + 3*c13*c9 + c14*c9
    );

    // g19
    g[19] = 16 * SQRT_3_OVER_5 * (
      2*c10*c7 - 5*c11*c7 + 5*c13*c8 + 2*c14*c8 + 3*SQRT2*c12*c9
    );

    // g20
    g[20] = -16 * SQRT15 * (c11*c6 + c10*c7 - c14*c8 - c13*c9);

    // g21
    g[21] = 160 * SQRT_2_OVER_7 * (c10*c13 + c11*c14);

    // g22
    g[22] = 160 * (c10*c12 + SQRT2*c11*c13) / SQRT7;

    // g23
    g[23] = 32 * (8*c11*c12 + SQRT2*c10*c13 - SQRT2*c11*c14) / SQRT7;

    // g24
    g[24] = 8 * (c10*c10 + 10*c11*c11 + 18*c12*c12 + 10*c13*c13 + c14*c14)
            / SQRT7;

    // g25
    g[25] = 32 * (SQRT2*c10*c11 + 8*c12*c13 + SQRT2*c13*c14) / SQRT7;

    // g26
    g[26] = -80 * (SQRT2*c11*c11 - SQRT2*c13*c13 - 2*c12*c14) / SQRT7;

    // g27 — verified from operator transcription 2026-05-09 :
    //   "−160·sqrt(2/7)·(c10·c11 − c13·c14)"
    // Note the antisymmetric coupling between the (c10, c11) and
    // (c13, c14) Zernike pairs.
    g[27] = -160 * SQRT_2_OVER_7 * (c10*c11 - c13*c14);

    return g;
  }


  /**
   * Apply Dai Eq. 19 : propagate the original Zernike coefficients
   * by distance d (mm) across a wavefront of pupil radius R (mm).
   *
   *     c'_i = c_i + (|d| / 2R²) · g_i
   *
   * @param {Array|Float64Array} c       input ANSI 1-indexed Zernike
   *                                     coefficients (microns)
   * @param {number} d_mm                propagation distance in mm
   *                                     (positive = toward eye)
   * @param {number} R_mm                pupil radius in mm
   * @return {Float64Array}              propagated coefs, length 28
   */
  function applyDaiPropagation(c, d_mm, R_mm) {
    // 2026-05-10 — UNIT FIX. Dai Eq. 19 :
    //     c'_j = c_j + (|d| / 2R²) · g_j
    // requires self-consistent units throughout. AIOLSci stores c_j in
    // micrometers ; R and d are in millimeters. The g_j polynomials
    // are computed from c_j² (microns²), so the propagation term has
    // dimensions µm²/mm rather than µm — wrong by a factor of 10⁶.
    // Fix : work in mm internally (convert c µm → mm in, mm → µm out).
    var c_mm = new Float64Array(c.length);
    for (var i0 = 0; i0 < c.length; i0++) c_mm[i0] = c[i0] * 1e-3;

    var g = daiTable1(c_mm);                       // g now in mm²
    var k = Math.abs(d_mm) / (2 * R_mm * R_mm);    // mm / mm² = 1/mm
    var out_mm = new Float64Array(28);
    for (var i = 0; i < 28; i++) {
      var ci = (i < c_mm.length) ? c_mm[i] : 0;
      out_mm[i] = ci + k * g[i];                   // mm + (1/mm)·mm² = mm ✓
    }

    // Convert back to microns for downstream consumption.
    var out_um = new Float64Array(28);
    for (var i2 = 0; i2 < 28; i2++) out_um[i2] = out_mm[i2] * 1e3;
    return out_um;
  }


  /**
   * Compute the new pupil radius after propagation, Dai Eq. 23 :
   *     R' = R + (d/R) · ∂W/∂ρ |_{ρ=1}
   *
   * For an axisymmetric wavefront expressed only in radial Zernikes
   * (m=0 modes : Z_4 = defocus, Z_12 = sphere, Z_24 = secondary
   * sphere, …), ∂W/∂ρ at ρ=1 has a closed form derived from each
   * R_n^0 polynomial.
   *
   * For a general non-axisymmetric wavefront, this function ignores
   * the asymmetric contributions (Dai §3.C explicitly drops them
   * for the boundary calculation, treating the new pupil as
   * effectively circular).
   *
   * @param {Array|Float64Array} c    input ANSI 1-indexed Zernike coefs
   * @param {number} d_mm              propagation distance (mm)
   * @param {number} R_mm              original pupil radius (mm)
   * @return {number}                  new pupil radius R' (mm)
   */
  function propagatedPupilRadius(c, d_mm, R_mm) {
    // 2026-05-10 — UNIT FIX. Eq. 23 of Dai 2009 :
    //     R' = R + (d/R) · ∂W/∂ρ |_{ρ=1}
    // R and d are in mm ; W (and therefore ∂W/∂ρ) is in microns.
    // Convert ∂W/∂ρ to mm before adding to R.
    //
    // Radial Zernike R_n^0(ρ) derivatives at ρ=1, ANSI ordering :
    //   c_4  · Z_2^0 = √3 (2ρ²−1)        →  ∂/∂ρ |_1 = 4√3
    //   c_12 · Z_4^0 = √5 (6ρ⁴−6ρ²+1)    →  ∂/∂ρ |_1 = 12√5
    //   c_24 · Z_6^0 = √7 (20ρ⁶−30ρ⁴+12ρ²−1) → ∂/∂ρ |_1 = 24√7
    var dWdrho_um = 0;
    if (c.length > 4)  dWdrho_um += 4  * Math.sqrt(3) * (c[4]  || 0);
    if (c.length > 12) dWdrho_um += 12 * Math.sqrt(5) * (c[12] || 0);
    if (c.length > 24) dWdrho_um += 24 * Math.sqrt(7) * (c[24] || 0);
    var dWdrho_mm = dWdrho_um * 1e-3;              // µm → mm
    return R_mm + (d_mm / R_mm) * dWdrho_mm;
  }


  // Expose
  if (typeof window !== 'undefined') {
    window.zernikePropagationDai = {
      daiTable1: daiTable1,
      applyDaiPropagation: applyDaiPropagation,
      propagatedPupilRadius: propagatedPupilRadius
    };
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { daiTable1, applyDaiPropagation, propagatedPupilRadius };
  }
})();
