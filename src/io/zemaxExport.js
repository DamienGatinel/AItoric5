/**
 * src/io/zemaxExport.js
 * ----------------------------------------------------------------------------
 * Exporte les données IOL Bench dans un format directement utilisable par
 * Zemax OpticStudio pour cross-validation des résultats AIOLSci.
 *
 * Le bundle ZIP contient :
 *   1. iol_grid_phase_<N>px_<lambda>nm.dat
 *      Format Zemax Grid Phase-style : phase in radians on the AIOLSci
 *      pupil grid, intended for import as a Grid Phase surface.
 *
 *   2. eye_model_parameters.txt
 *      Paramètres du modèle d'œil sélectionné (rayons, indices, épaisseurs,
 *      pupille). À reproduire manuellement dans le Lens Data Editor de Zemax.
 *
 *   3. README_zemax.txt
 *      Procédure pas-à-pas pour reconstituer l'œil + IOL dans Zemax.
 *
 * Dépendance : JSZip (déjà chargé par AIOLSci pour d'autres exports).
 *
 * Convention Grid Sag Zemax (cf. Zemax help, "Grid Sag Surface") :
 *   Ligne 1 :  nx ny delx dely unitflag xdec ydec
 *   Lignes suivantes (nx × ny) :  z dz/dx dz/dy d2z/dxdy
 *
 *   - nx, ny    : nombre de points en x et y
 *   - delx, dely : pas de grille (en unités lensunit, par défaut mm)
 *   - unitflag  : 0 = mm, 1 = cm, 2 = inches, 3 = m
 *   - z         : sag (mm)
 *   - les dérivées peuvent être 0 (Zemax les recalcule par interpolation)
 */

(function () {
  "use strict";

  // ─────────────────────────────────────────────────────────────────────
  //  PARAMÈTRES DES MODÈLES D'ŒIL — anatomie complète
  // ─────────────────────────────────────────────────────────────────────
  // Sources :
  //   Arizona     : Schwiegerling, ANSI Z80.28, "Field Guide to Visual & Ophthalmic Optics"
  //   Liou-Brennan: Liou & Brennan, JOSA A, 1997
  //   Navarro     : Navarro et al, JOSA A, 1985
  //   Gullstrand  : Gullstrand schematic eye n°1, 1909
  //   ISO 11979-2 : ISO standard model eye for IOL bench testing
  //
  // Toutes les longueurs en mm, indices à λ=550 nm.
  var EYE_MODELS = {
    arizona: {
      label: "Arizona Eye Model (Schwiegerling)",
      ref: "Schwiegerling, Field Guide to Visual & Ophthalmic Optics, 2004 ; ANSI Z80.28",
      lambda_nm: 555,
      surfaces: [
        { name: "Anterior cornea", radius_mm: 7.80,  conic: -0.250, thickness_mm: 0.55, n_after: 1.377 },
        { name: "Posterior cornea", radius_mm: 6.50, conic: -0.250, thickness_mm: 2.97, n_after: 1.337 },
        { name: "Iris/Pupil", radius_mm: Infinity,    conic: 0,       thickness_mm: 0.00, n_after: 1.337 },
        { name: "Anterior IOL (in-bag)", radius_mm: 12.0, conic: 0,    thickness_mm: 0.85, n_after: 1.461 },  // typique
        { name: "Posterior IOL", radius_mm: -19.0, conic: 0,         thickness_mm: 18.07, n_after: 1.336 },  // vitreous
        { name: "Retina", radius_mm: -13.4, conic: 0,                 thickness_mm: 0,    n_after: 1.336 }
      ],
      total_axial_length_mm: 24.20
    },
    iso11979: {
      label: "ISO 11979-2 model eye (in-vitro IOL bench)",
      ref: "ISO 11979-2:2014",
      lambda_nm: 546,
      surfaces: [
        { name: "Aqueous chamber inlet", radius_mm: Infinity, conic: 0, thickness_mm: 5.00, n_after: 1.336 },
        { name: "IOL anterior surface", radius_mm: 18.0, conic: 0, thickness_mm: 0.80, n_after: 1.461 },
        { name: "IOL posterior surface", radius_mm: -18.0, conic: 0, thickness_mm: 18.0, n_after: 1.336 },
        { name: "Image plane", radius_mm: Infinity, conic: 0, thickness_mm: 0, n_after: 1.336 }
      ],
      total_axial_length_mm: 23.80
    },
    liou_brennan: {
      label: "Liou-Brennan Eye Model",
      ref: "Liou & Brennan, JOSA A 14(8), 1684-1695, 1997",
      lambda_nm: 555,
      surfaces: [
        { name: "Anterior cornea", radius_mm: 7.77, conic: -0.18, thickness_mm: 0.50, n_after: 1.376 },
        { name: "Posterior cornea", radius_mm: 6.40, conic: -0.60, thickness_mm: 3.16, n_after: 1.336 },
        { name: "Iris/Pupil", radius_mm: Infinity, conic: 0, thickness_mm: 0.00, n_after: 1.336 },
        { name: "Anterior lens (in-bag IOL)", radius_mm: 12.4, conic: -0.94, thickness_mm: 1.59, n_after: 1.420 },
        { name: "Posterior lens", radius_mm: -8.10, conic: 0.96, thickness_mm: 16.38, n_after: 1.336 },
        { name: "Retina", radius_mm: -12.0, conic: 0, thickness_mm: 0, n_after: 1.336 }
      ],
      total_axial_length_mm: 21.63
    },
    navarro: {
      label: "Navarro Eye Model (wide-field)",
      ref: "Navarro, Santamaría, Bescós, JOSA A 2(8), 1273-1281, 1985",
      lambda_nm: 543,
      surfaces: [
        { name: "Anterior cornea", radius_mm: 7.72, conic: -0.26, thickness_mm: 0.55, n_after: 1.376 },
        { name: "Posterior cornea", radius_mm: 6.50, conic: 0, thickness_mm: 3.05, n_after: 1.337 },
        { name: "Iris/Pupil", radius_mm: Infinity, conic: 0, thickness_mm: 0.00, n_after: 1.337 },
        { name: "Anterior lens", radius_mm: 10.20, conic: -3.13, thickness_mm: 4.00, n_after: 1.420 },
        { name: "Posterior lens", radius_mm: -6.00, conic: -1.00, thickness_mm: 16.32, n_after: 1.336 },
        { name: "Retina", radius_mm: -12.0, conic: 0, thickness_mm: 0, n_after: 1.336 }
      ],
      total_axial_length_mm: 23.92
    },
    gullstrand: {
      label: "Gullstrand schematic eye n°1 (1909)",
      ref: "Gullstrand, Helmholtz Physiological Optics, 1909",
      lambda_nm: 555,
      surfaces: [
        { name: "Anterior cornea", radius_mm: 7.70, conic: 0, thickness_mm: 0.50, n_after: 1.376 },
        { name: "Posterior cornea", radius_mm: 6.80, conic: 0, thickness_mm: 3.10, n_after: 1.336 },
        { name: "Iris/Pupil", radius_mm: Infinity, conic: 0, thickness_mm: 0.00, n_after: 1.336 },
        { name: "Anterior cortex", radius_mm: 10.0, conic: 0, thickness_mm: 0.546, n_after: 1.386 },
        { name: "Anterior nucleus", radius_mm: 7.911, conic: 0, thickness_mm: 2.419, n_after: 1.406 },
        { name: "Posterior nucleus", radius_mm: -5.76, conic: 0, thickness_mm: 0.635, n_after: 1.386 },
        { name: "Posterior cortex", radius_mm: -6.0, conic: 0, thickness_mm: 16.6, n_after: 1.336 },
        { name: "Retina", radius_mm: -12.0, conic: 0, thickness_mm: 0, n_after: 1.336 }
      ],
      total_axial_length_mm: 24.4
    },
    custom: {
      label: "Custom (free parameters from UI)",
      ref: "User-defined image distance and aqueous index",
      lambda_nm: 543,
      surfaces: [],
      total_axial_length_mm: null
    }
  };

  // ─────────────────────────────────────────────────────────────────────
  //  FORMATAGE GRID SAG ZEMAX
  // ─────────────────────────────────────────────────────────────────────
  /**
   * Génère le contenu d'un fichier Grid Sag Zemax depuis une carte
   * de wavefront 2D.
   *
   * @param {Array<number>}        x        coords X en mm
   * @param {Array<number>}        y        coords Y en mm
   * @param {Array<Array<number>>} w_2d     valeurs wavefront en µm (NaN hors pupille)
   * @param {Object}               options
   *   - convert_um_to_mm : default true (Zemax veut des mm)
   *   - decenter_x_mm, decenter_y_mm : décalage de la grille (typiquement 0)
   *   - unitflag : 0=mm, 1=cm, 2=in, 3=m (default 0)
   *   - nan_replacement : valeur pour les pixels NaN (default 0)
   *
   * @return {string}
   */
  // Audit 2026-05-03 + 2026-05-04 — validate a wavefront grid before export.
  // Accepts both 2D shape (Array<Array<number>>, w[iy][ix]) and 1D shape
  // (Float64Array or Array<number>, w[iy*nx + ix]) which is what most
  // implants produce in practice. The 1D case was wrongly reported as
  // "0 x N" by the previous validator because `w_2d[0]` is a number not
  // an array, so .length was undefined → 0.
  //
  // Returns a normalized accessor object {nx, ny, get(iy, ix), shape, stats}.
  function _validateWavefrontGrid(w_data, label, expectedNx, expectedNy) {
    var lab = label || 'wavefront grid';
    if (!w_data || !w_data.length) {
      throw new Error('Zemax export aborted : ' + lab + ' is empty / undefined.');
    }
    // Detect shape : w_data[0] being a number (or undefined for empty rows)
    // means 1D ; w_data[0] being an array-like means 2D.
    var first = w_data[0];
    var is1D = (typeof first === 'number') || (typeof first === 'undefined' && w_data.length > 1);
    var nxG, nyG, getVal;
    if (is1D) {
      // 1D : we need the dimensions from the caller (x.length, y.length)
      if (!Number.isFinite(expectedNx) || !Number.isFinite(expectedNy)
          || expectedNx < 2 || expectedNy < 2) {
        throw new Error('Zemax export aborted : ' + lab + ' is 1D '
          + '(length=' + w_data.length + ') but expected dimensions '
          + 'are missing or invalid (nx=' + expectedNx + ', ny=' + expectedNy + ').');
      }
      if (expectedNx * expectedNy !== w_data.length) {
        throw new Error('Zemax export aborted : ' + lab + ' length mismatch — '
          + 'flat array has ' + w_data.length + ' elements but x*y = '
          + expectedNx + ' * ' + expectedNy + ' = ' + (expectedNx * expectedNy) + '.');
      }
      nxG = expectedNx;
      nyG = expectedNy;
      getVal = function (iy, ix) { return w_data[iy * nxG + ix]; };
    } else {
      // 2D
      nyG = w_data.length;
      nxG = (w_data[0] && w_data[0].length) || 0;
      if (nxG < 2 || nyG < 2) {
        throw new Error('Zemax export aborted : ' + lab + ' too small ('
          + nxG + ' x ' + nyG + ').');
      }
      getVal = function (iy, ix) {
        var row = w_data[iy];
        return row ? row[ix] : undefined;
      };
    }
    var nFinite = 0, nNonZero = 0, maxAbs = 0, vMin = +Infinity, vMax = -Infinity;
    for (var iy = 0; iy < nyG; iy++) {
      for (var ix = 0; ix < nxG; ix++) {
        var v = getVal(iy, ix);
        if (Number.isFinite(v)) {
          nFinite++;
          var av = Math.abs(v);
          if (av > 1e-15) nNonZero++;
          if (av > maxAbs) maxAbs = av;
          if (v < vMin) vMin = v;
          if (v > vMax) vMax = v;
        }
      }
    }
    if (nFinite === 0) {
      throw new Error('Zemax export aborted : ' + lab + ' contains no finite '
        + 'value (all NaN / undefined). The implant likely has only Zernike '
        + 'coefficients ; reconstruct the 2D map first via the Optics '
        + 'pipeline before exporting.');
    }
    if (nNonZero === 0 || maxAbs < 1e-9) {
      throw new Error('Zemax export aborted : ' + lab + ' is identically zero '
        + '(maxAbs = ' + maxAbs.toExponential(2) + '). Possible causes : (1) '
        + 'wavefront not materialized yet, (2) lazy-init returned a placeholder '
        + 'Float64Array, (3) bug in the source pipeline. Verify the implant is '
        + 'fully loaded (Optics tab > Implant > preview shows colored phase) '
        + 'before exporting.');
    }
    return {
      ok:        true,
      nx:        nxG,
      ny:        nyG,
      nFinite:   nFinite,
      nNonZero:  nNonZero,
      maxAbs_um: maxAbs,
      min_um:    vMin,
      max_um:    vMax,
      range_um:  vMax - vMin
    };
  }

  function _isFlatWavefrontData(w) {
    if (!w || typeof w.length !== 'number') return false;
    if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(w)) return true;
    return (typeof w[0] === 'number') || (typeof w[0] === 'undefined' && w.length > 1);
  }

  function _axisToArray(axis, label) {
    if (!axis || typeof axis.length !== 'number' || axis.length < 2) {
      throw new Error('Zemax export aborted : invalid ' + label + ' axis.');
    }
    var out = new Array(axis.length);
    for (var i = 0; i < axis.length; i++) {
      var v = +axis[i];
      if (!Number.isFinite(v)) {
        throw new Error('Zemax export aborted : ' + label + '[' + i + '] is not finite.');
      }
      out[i] = v;
    }
    return out;
  }

  function _checkUniformAxis(axis, label) {
    var n = axis.length;
    var step = (axis[n - 1] - axis[0]) / (n - 1);
    if (!Number.isFinite(step) || Math.abs(step) < 1e-12) {
      throw new Error('Zemax export aborted : ' + label + ' axis has zero / invalid step.');
    }
    var tol = Math.max(1e-9, Math.abs(step) * 1e-5);
    for (var i = 1; i < n; i++) {
      var d = axis[i] - axis[i - 1];
      if (Math.abs(d - step) > tol) {
        throw new Error('Zemax export aborted : ' + label + ' axis is not uniformly sampled. '
          + 'Grid Sag requires a regular grid. Step[' + i + ']=' + d + ', expected ' + step + '.');
      }
    }
    return step;
  }

  // Normalize all exported grids to the same convention used by buildPupilGrid:
  // x ascending, y ascending, row-major index = iy*nx + ix.  This removes the
  // most common Zemax mismatch when source instruments export rows from +Y to
  // -Y.  The returned `w` is flat and carries NaN for missing samples.
  function _normaliseXYGrid(xIn, yIn, w_data, label) {
    var x0 = _axisToArray(xIn, 'x');
    var y0 = _axisToArray(yIn, 'y');
    var nx = x0.length, ny = y0.length;
    _checkUniformAxis(x0, 'x');
    _checkUniformAxis(y0, 'y');

    var xFlip = x0[0] > x0[nx - 1];
    var yFlip = y0[0] > y0[ny - 1];
    var x = xFlip ? x0.slice().reverse() : x0.slice();
    var y = yFlip ? y0.slice().reverse() : y0.slice();
    var dx = _checkUniformAxis(x, 'x-normalized');
    var dy = _checkUniformAxis(y, 'y-normalized');
    if (dx <= 0 || dy <= 0) {
      throw new Error('Zemax export aborted : normalized grid axes are not ascending.');
    }

    var is1D = _isFlatWavefrontData(w_data);
    if (is1D && w_data.length !== nx * ny) {
      throw new Error('Zemax export aborted : ' + (label || 'grid') + ' length mismatch — '
        + 'flat array has ' + w_data.length + ' elements but axes imply ' + nx + ' × ' + ny + '.');
    }
    if (!is1D && (!w_data || typeof w_data.length !== 'number' || w_data.length !== ny)) {
      throw new Error('Zemax export aborted : ' + (label || 'grid') + ' row count mismatch.');
    }

    function readSrc(srcIy, srcIx) {
      if (is1D) return w_data[srcIy * nx + srcIx];
      var row = w_data[srcIy];
      return row ? row[srcIx] : undefined;
    }

    var w = new Float64Array(nx * ny);
    for (var iy = 0; iy < ny; iy++) {
      var srcIy = yFlip ? (ny - 1 - iy) : iy;
      for (var ix = 0; ix < nx; ix++) {
        var srcIx = xFlip ? (nx - 1 - ix) : ix;
        var vv = readSrc(srcIy, srcIx);
        w[iy * nx + ix] = Number.isFinite(vv) ? +vv : NaN;
      }
    }
    return {
      x: x,
      y: y,
      w: w,
      nx: nx,
      ny: ny,
      dx: dx,
      dy: dy,
      xReversed: xFlip,
      yReversed: yFlip,
      xCenter: 0.5 * (x[0] + x[nx - 1]),
      yCenter: 0.5 * (y[0] + y[ny - 1])
    };
  }

  function _finiteAt(finite, nx, iy, ix) {
    return iy >= 0 && ix >= 0 && ix < nx && finite[iy * nx + ix];
  }

  function _valueAt(arr, nx, iy, ix) {
    return arr[iy * nx + ix];
  }

  // Audit 2026-05-03 — `outputMode` selects what the per-cell values represent :
  //   'opd_mm'    (default)  : optical path difference, in millimeters.
  //                            Derivatives in mm / mm (dimensionless).
  //                            Use this as a generic OPD reference. It is not
  //                            a physical geometric sag unless the user has
  //                            explicitly converted OPD to a material surface.
  //   'phase_rad'             : phase in radians at the wavelength given by
  //                            options.lambda_nm (no default — must be
  //                            provided). Conversion : phi = 2*pi*OPD/lambda.
  //                            Derivatives are scaled by 2*pi/lambda_mm so
  //                            they remain consistent (rad/mm and rad/mm^2).
  //                            Use this for Zemax Grid Phase.
  function buildGridSag(x, y, w_2d, options) {
    options = options || {};
    var convert = (options.convert_um_to_mm !== false);
    var unitflag = options.unitflag != null ? options.unitflag : 0;
    var nanRepl = options.nan_replacement != null ? options.nan_replacement : 0;
    var outputMode = options.outputMode || 'opd_mm';
    var phaseScale = 1; // multiplier applied to OPD-in-mm to obtain chosen output
    if (outputMode === 'phase_rad') {
      var lambdaNm = +options.lambda_nm;
      if (!Number.isFinite(lambdaNm) || lambdaNm < 100 || lambdaNm > 2000) {
        throw new Error('buildGridSag : outputMode=phase_rad requires options.lambda_nm '
          + 'in the visible range (100-2000 nm). Got : ' + options.lambda_nm);
      }
      var lambdaMm = lambdaNm * 1e-6; // nm -> mm
      phaseScale = (2 * Math.PI) / lambdaMm; // rad / mm  (applies to OPD in mm)
    } else if (outputMode !== 'opd_mm') {
      throw new Error('buildGridSag : unknown outputMode "' + outputMode + '". '
        + 'Expected "opd_mm" or "phase_rad".');
    }

    var nx0 = x.length;
    var ny0 = y.length;
    if (nx0 < 2 || ny0 < 2) {
      throw new Error('Grid too small for Zemax export');
    }

    var stats = _validateWavefrontGrid(w_2d, options.gridLabel || 'wavefront grid', nx0, ny0);
    if (typeof console !== 'undefined' && console.info) {
      console.info('[zemaxExport] Grid Sag validated :',
        stats.nx + ' x ' + stats.ny + ' grid,',
        stats.nFinite + ' finite,',
        stats.nNonZero + ' non-zero,',
        'range = [' + stats.min_um.toFixed(4) + ', ' + stats.max_um.toFixed(4) + '] um');
    }

    var G = _normaliseXYGrid(x, y, w_2d, options.gridLabel || 'wavefront grid');
    var nx = G.nx, ny = G.ny, dx = G.dx, dy = G.dy;
    var decX = (options.decenter_x_mm != null) ? +options.decenter_x_mm : G.xCenter;
    var decY = (options.decenter_y_mm != null) ? +options.decenter_y_mm : G.yCenter;
    if (!Number.isFinite(decX)) decX = 0;
    if (!Number.isFinite(decY)) decY = 0;

    var lines = [];
    // Header : nx ny delx dely unitflag xdec ydec.  Data rows below are in
    // normalized +Y row order, +X column order.  delx/dely are always positive.
    lines.push([nx, ny,
                dx.toFixed(8),
                dy.toFixed(8),
                unitflag,
                decX.toFixed(6),
                decY.toFixed(6)].join(' '));

    // Convert to mm and keep a finite mask.  Derivatives are computed from
    // finite neighbours only; missing outside-aperture samples are written as
    // nanRepl but do not create artificial edge slopes inside the aperture.
    var sagMM = new Float64Array(nx * ny);
    var finite = new Uint8Array(nx * ny);
    for (var i = 0; i < nx * ny; i++) {
      var vv = G.w[i];
      if (Number.isFinite(vv)) {
        finite[i] = 1;
        sagMM[i] = convert ? (vv * 1e-3) : vv; // µm -> mm when requested
      } else {
        finite[i] = 0;
        sagMM[i] = nanRepl;
      }
    }

    function _dzdx(iy, ix) {
      var idx = iy * nx + ix;
      if (!finite[idx]) return 0;
      if (_finiteAt(finite, nx, iy, ix - 1) && _finiteAt(finite, nx, iy, ix + 1)) {
        return (_valueAt(sagMM, nx, iy, ix + 1) - _valueAt(sagMM, nx, iy, ix - 1)) / (2 * dx);
      }
      if (_finiteAt(finite, nx, iy, ix + 1)) {
        return (_valueAt(sagMM, nx, iy, ix + 1) - _valueAt(sagMM, nx, iy, ix)) / dx;
      }
      if (_finiteAt(finite, nx, iy, ix - 1)) {
        return (_valueAt(sagMM, nx, iy, ix) - _valueAt(sagMM, nx, iy, ix - 1)) / dx;
      }
      return 0;
    }
    function _dzdy(iy, ix) {
      var idx = iy * nx + ix;
      if (!finite[idx]) return 0;
      if (_finiteAt(finite, nx, iy - 1, ix) && _finiteAt(finite, nx, iy + 1, ix)) {
        return (_valueAt(sagMM, nx, iy + 1, ix) - _valueAt(sagMM, nx, iy - 1, ix)) / (2 * dy);
      }
      if (_finiteAt(finite, nx, iy + 1, ix)) {
        return (_valueAt(sagMM, nx, iy + 1, ix) - _valueAt(sagMM, nx, iy, ix)) / dy;
      }
      if (_finiteAt(finite, nx, iy - 1, ix)) {
        return (_valueAt(sagMM, nx, iy, ix) - _valueAt(sagMM, nx, iy - 1, ix)) / dy;
      }
      return 0;
    }
    function _d2zdxdy(iy, ix) {
      if (_finiteAt(finite, nx, iy - 1, ix - 1) && _finiteAt(finite, nx, iy - 1, ix + 1)
          && _finiteAt(finite, nx, iy + 1, ix - 1) && _finiteAt(finite, nx, iy + 1, ix + 1)) {
        return (_valueAt(sagMM, nx, iy + 1, ix + 1) - _valueAt(sagMM, nx, iy + 1, ix - 1)
              - _valueAt(sagMM, nx, iy - 1, ix + 1) + _valueAt(sagMM, nx, iy - 1, ix - 1)) / (4 * dx * dy);
      }
      return 0;
    }

    for (var iy = 0; iy < ny; iy++) {
      for (var ix = 0; ix < nx; ix++) {
        var idx2 = iy * nx + ix;
        var sag   = sagMM[idx2]       * phaseScale;
        var sx    = _dzdx(iy, ix)     * phaseScale;
        var sy    = _dzdy(iy, ix)     * phaseScale;
        var sxy   = _d2zdxdy(iy, ix)  * phaseScale;
        lines.push(
          sag.toFixed(10) + ' '
          + sx.toFixed(10) + ' '
          + sy.toFixed(10) + ' '
          + sxy.toFixed(10)
        );
      }
    }

    return lines.join('\n') + '\n';
  }



  // ─────────────────────────────────────────────────────────────────────
  //  TEXTE PARAMÈTRES ŒIL
  // ─────────────────────────────────────────────────────────────────────
  function buildEyeModelText(eyeModelKey, currentBenchParams, implantInfo) {
    var em = EYE_MODELS[eyeModelKey] || EYE_MODELS.custom;
    var lines = [];
    lines.push("===========================================================");
    lines.push("  Eye model parameters — exported by AIOLSci for Zemax");
    lines.push("===========================================================");
    lines.push("");
    lines.push("Selected model : " + em.label);
    lines.push("Reference      : " + em.ref);
    lines.push("Wavelength     : " + em.lambda_nm + " nm");
    lines.push("");
    lines.push("Bench parameters (from AIOLSci UI):");
    lines.push("  Pupil diameter  : " + currentBenchParams.pupil_mm.toFixed(3) + " mm");
    lines.push("  Image distance  : " + currentBenchParams.fEye_mm.toFixed(3) + " mm  (IOL -> retina, in aqueous)");
    lines.push("  Medium index n  : " + currentBenchParams.n_aq.toFixed(4));
    if (currentBenchParams.vergMin != null) {
      lines.push("  Vergence sweep  : " + currentBenchParams.vergMin.toFixed(2)
                 + " to " + currentBenchParams.vergMax.toFixed(2) + " D (rel. far focus)");
    }
    lines.push("");

    // Audit 2026-05-03 — full optics config block for Amy / cross-validation.
    // Reads the cfg* inputs from index.html so the report is self-contained
    // and reproducible without the user having to translate UI state.
    lines.push("Optics configuration (read from cfg* inputs):");
    function _gv(id, dflt) {
      if (typeof document === 'undefined') return dflt;
      var el = document.getElementById(id);
      if (!el) return dflt;
      if (el.type === 'checkbox') return !!el.checked;
      var v = parseFloat(el.value);
      return Number.isFinite(v) ? v : (el.value || dflt);
    }
    var lambda_nm = _gv('cfgWavelength', 543);
    var n_air     = _gv('cfgNair',       1.000);
    var n_cornea  = _gv('cfgNcornea',    1.376);
    var n_aq      = _gv('cfgNaq',        1.336);
    var f_eye     = _gv('cfgFeye',       17.0);
    var grid_n    = _gv('cfgGridN',      512);
    var sce_on    = _gv('cfgSCE',        true);
    var sce_rho   = _gv('cfgSCERho',     0.05);
    var verg_min  = _gv('cfgVergMin',   -4.0);
    var verg_max  = _gv('cfgVergMax',    0.5);
    var verg_step = _gv('cfgVergStep',   0.05);
    lines.push("  Wavelength       : " + lambda_nm + " nm  (monochromatic by default)");
    lines.push("  n air            : " + Number(n_air).toFixed(4));
    lines.push("  n cornea         : " + Number(n_cornea).toFixed(4));
    lines.push("  n aqueous        : " + Number(n_aq).toFixed(4));
    lines.push("  n vitreous       : " + Number(n_aq).toFixed(4) + "  (assumed = n_aqueous)");
    lines.push("  f_eye (IOL->retina): " + Number(f_eye).toFixed(3) + " mm");
    lines.push("  Grid N (FFT)     : " + grid_n);
    lines.push("  Apodization (SCE1): " + (sce_on ? "ON" : "OFF") + ", rho = "
               + Number(sce_rho).toFixed(4) + " mm^-2");
    lines.push("    Formula        : A(r) = 10^(-rho * r^2), r in mm");
    lines.push("    Zemax mapping  : Apodization Type = Gaussian,");
    lines.push("                     Apodization Factor = sqrt(rho * ln(10))");
    lines.push("                     ~ " + Math.sqrt(Math.max(0, sce_rho * Math.log(10))).toFixed(4)
               + " for rho = " + Number(sce_rho).toFixed(4));
    lines.push("  Vergence sweep   : " + Number(verg_min).toFixed(2) + " to "
               + Number(verg_max).toFixed(2) + " D, step " + Number(verg_step).toFixed(3) + " D");
    lines.push("  Best focus       : value that maximizes Strehl ratio in the sweep");
    lines.push("");

    // Audit 2026-05-03 — ACD convention block, addresses Amy's question
    // about the 3.52 mm vs 4.5 mm inconsistency.
    if (em.surfaces && em.surfaces.length > 0) {
      var antC = em.surfaces[0];
      var postC = em.surfaces[1];
      var pupS = em.surfaces[2];
      var iolS = em.surfaces[3];
      var corneaToIolAnterior = null;
      if (antC && postC && iolS) {
        // anterior cornea -> IOL anterior = thicknessAnt + thicknessPost + (pupil thickness, usually 0)
        corneaToIolAnterior = (antC.thickness_mm || 0)
                            + (postC.thickness_mm || 0)
                            + (pupS ? (pupS.thickness_mm || 0) : 0);
      }
      lines.push("ACD convention (anterior cornea -> IOL anterior):");
      if (corneaToIolAnterior != null) {
        lines.push("  ACD (model)    : " + corneaToIolAnterior.toFixed(3) + " mm");
      }
      lines.push("  Reference      : measured at the optical axis,");
      lines.push("                   from anterior cornea apex to IOL anterior face.");
      lines.push("  Note           : the 'cornea -> IOL' distance referenced in");
      lines.push("                   AIOLSci is ALWAYS this convention. If a");
      lines.push("                   downstream tool reports a different value");
      lines.push("                   (e.g. 3.52 mm), it is referenced from the");
      lines.push("                   POSTERIOR cornea, not the anterior.");
      lines.push("");
    }

    // Audit 2026-05-03 — surface IQ metrics that Amy can cross-check.
    lines.push("AIOLSci IQ metrics (computed by src/metrics/imageQuality.js):");
    lines.push("  Strehl ratio     : peak normalized PSF, computed at best focus");
    lines.push("  Encircled energy : EE in user-defined apertures (default 50% / 80% radii)");
    lines.push("  MTF              : 1D radial slice + 2D map");
    lines.push("  PSF FWHM         : full width at half max along principal axis");
    lines.push("");

    if (implantInfo) {
      lines.push("Loaded implant:");
      lines.push("  Name          : " + (implantInfo.name || "(unnamed)"));
      lines.push("  Grid          : " + (implantInfo.nx || "?") + " × " + (implantInfo.ny || "?"));
      lines.push("  Export aperture: " + (implantInfo.diameter_mm
                  ? implantInfo.diameter_mm.toFixed(3) + " mm" : "?")
                  + "  (active AIOLSci pupil grid)");
      if (Number.isFinite(implantInfo.source_diameter_mm)
          && Math.abs(implantInfo.source_diameter_mm - implantInfo.diameter_mm) > 1e-6) {
        lines.push("  Source IOL map : " + implantInfo.source_diameter_mm.toFixed(3)
                  + " mm window (sampled down to active pupil)");
      }
      lines.push("  Wavefront unit: µm (converted to radians for Grid Phase and mm for OPD reference)");

      // Audit 2026-05-04 — wavefront content diagnostic (residual vs full).
      // Lets Amy verify the convention of the source file directly from the
      // exported parameters, without re-fitting on the Zemax side.
      if (Number.isFinite(implantInfo.opd_pv_um)
          || Number.isFinite(implantInfo.opd_rms_um)
          || Number.isFinite(implantInfo.defocus_coef_a3)
          || Number.isFinite(implantInfo.iol_power_inferred_D)) {
        lines.push("");
        lines.push("  Wavefront content diagnostic (computed by AIOLSci on load):");
        if (Number.isFinite(implantInfo.opd_pv_um)) {
          lines.push("    OPD peak-to-valley : " + implantInfo.opd_pv_um.toFixed(3) + " µm");
        }
        if (Number.isFinite(implantInfo.opd_rms_um)) {
          lines.push("    OPD RMS            : " + implantInfo.opd_rms_um.toFixed(3) + " µm");
        }
        if (Number.isFinite(implantInfo.defocus_coef_a3)) {
          lines.push("    Parabolic fit a3   : " + implantInfo.defocus_coef_a3.toFixed(4) + " µm/mm²");
        }
        if (Number.isFinite(implantInfo.iol_power_inferred_D)) {
          lines.push("    Inferred IOL power : " + implantInfo.iol_power_inferred_D.toFixed(2) + " D");
          lines.push("      (= 2 * a3, paraxial parabolic vergence ; sign per AIOLSci convention)");
          var absL = Math.abs(implantInfo.iol_power_inferred_D);
          var verdict;
          if (absL < 1.0) {
            verdict = "RESIDUAL  — file contains aberrations only (no nominal IOL power)";
          } else if (absL < 5.0) {
            verdict = "MIXED     — small residual power present (check sign convention)";
          } else {
            verdict = "FULL WAVEFRONT — file carries the IOL nominal power (~"
                   + implantInfo.iol_power_inferred_D.toFixed(1) + " D)";
          }
          lines.push("    Verdict            : " + verdict);
          lines.push("    -> in Zemax : " + (absL < 1.0
            ? "place this Grid Phase ON TOP of a paraxial surface carrying the nominal +X D."
            : "use this Grid Phase ALONE (no extra power on the underlying surface)."));
        }
      }
      lines.push("");
    }

    if (em.surfaces && em.surfaces.length > 0) {
      lines.push("------------------------------------------------------------");
      lines.push("  LENS DATA TABLE — to reproduce in Zemax LDE");
      lines.push("------------------------------------------------------------");
      lines.push("");
      lines.push("Surface | Name                     | Radius(mm) | Conic   | Thick(mm) | n after");
      lines.push("--------|--------------------------|------------|---------|-----------|---------");
      var idx = 0;
      em.surfaces.forEach(function (s) {
        var r = (s.radius_mm === Infinity) ? "Infinity"
                : s.radius_mm.toFixed(3);
        lines.push(
          ("  " + idx).padEnd(8) + "|"
          + (" " + s.name).padEnd(26) + "|"
          + ("  " + r).padEnd(12) + "|"
          + ("  " + s.conic.toFixed(3)).padEnd(9) + "|"
          + ("  " + s.thickness_mm.toFixed(3)).padEnd(11) + "|"
          + ("  " + s.n_after.toFixed(4))
        );
        idx++;
      });
      lines.push("");
      lines.push("Total axial length : "
                  + (em.total_axial_length_mm != null
                       ? em.total_axial_length_mm.toFixed(3) + " mm"
                       : "n/a"));
      lines.push("");
    }

    lines.push("------------------------------------------------------------");
    lines.push("  IMPORTING THE IOL WAVEFRONT INTO ZEMAX");
    lines.push("------------------------------------------------------------");
    lines.push("");
    lines.push("Primary import : iol_grid_phase_<N>px_<lambda>nm.dat");
    lines.push("  This is a Zemax Grid Phase-style export: values are PHASE");
    lines.push("  in radians at the configured wavelength, on the same +X/+Y");
    lines.push("  grid convention as AIOLSci's optical pipeline.");
    lines.push("");
    lines.push("  1. In LDE, select the phase surface at the IOL plane.");
    lines.push("  2. Change Surface Type to 'Grid Phase'.");
    lines.push("  3. Import iol_grid_phase_<N>px_<lambda>nm.dat.");
    lines.push("  4. Set a matching circular aperture; outside-aperture .dat");
    lines.push("     samples are zero-filled for Zemax, while raw CSV companions");
    lines.push("     keep NaN for numerical masking.");
    lines.push("");
    lines.push("OPD reference : iol_opd_mm_<N>px.dat");
    lines.push("  Same AIOLSci map expressed as OPD in millimetres. This file is");
    lines.push("  useful for Matlab/Python checks or custom Zemax workflows. Do");
    lines.push("  not treat OPD(mm) as physical geometric sag unless you also");
    lines.push("  apply the corresponding refractive-index conversion.");
    lines.push("");
    lines.push("Reminder: AIOLSci stores wavefronts in MICRONS. Grid Phase exports");
    lines.push("convert OPD to RADIANS; OPD references convert to MILLIMETERS.");
    lines.push("All exported grids are normalized to +X column order and +Y row order.");
    lines.push("");
    lines.push("Generated : " + new Date().toISOString());

    return lines.join("\n") + "\n";
  }


  // ─────────────────────────────────────────────────────────────────────
  //  README EXPLICATIF
  // ─────────────────────────────────────────────────────────────────────
  function _readNumericControl(ids, fallback) {
    if (!Array.isArray(ids)) ids = [ids];
    if (typeof document !== 'undefined' && document.getElementById) {
      for (var i = 0; i < ids.length; i++) {
        var el = document.getElementById(ids[i]);
        if (!el) continue;
        var v = parseFloat(el.value);
        if (Number.isFinite(v)) return v;
      }
    }
    return fallback;
  }

  function _buildCorneaPipelineCfgStub(gridN, wavelengthNm, corneaModel, nAqOverride, fEyeOverride) {
    var nAir = _readNumericControl('cfgNair', 1.000);
    var nCornea = _readNumericControl('cfgNcornea', 1.376);
    var nAq = Number.isFinite(nAqOverride) ? nAqOverride
            : _readNumericControl(['cfgNaq', 'iolBenchNAq'], 1.336);
    var fEye = Number.isFinite(fEyeOverride) ? fEyeOverride
             : _readNumericControl(['cfgFeye', 'iolBenchFEye'], 17.0);
    var cfg = {
      gridN:      gridN,
      wavelength: wavelengthNm,
      corneaModel: corneaModel || 'phase_screen',
      nAir:       nAir,
      nCornea:    nCornea,
      nAq:        nAq,
      fEye:       fEye
    };
    // Aliases kept for older helpers / diagnostics.  The optical core uses
    // camelCase nAir/nCornea/nAq/fEye.
    cfg.n_air = nAir;
    cfg.n_cornea = nCornea;
    cfg.n_aq = nAq;
    cfg.f_eye = fEye;
    return cfg;
  }

  function _finiteArrayCount(arr) {
    if (!arr || typeof arr.length !== 'number') return 0;
    var n = 0;
    for (var i = 0; i < arr.length; i++) if (Number.isFinite(arr[i])) n++;
    return n;
  }

  function buildReadme() {
    return [
      "AIOLSci -> Zemax cross-validation export",
      "========================================",
      "",
      "AUDIT 2026-05-03 — corrected per Amy's feedback. Both phase-in-radians",
      "(for Zemax Grid Phase) AND OPD-in-millimeters (reference) are shipped.",
      "",
      "",
      "1. WHAT IS IN THIS BUNDLE",
      "--------------------------",
      "",
      "AIOLSci is a Fourier-optics simulator, not a surface-by-surface ray",
      "tracer. Each IOL is modeled as a complex phase function in the IOL",
      "plane, derived directly from wavefront measurements (Wasca / iWAS /",
      "Zemax-mode wavefront sensors). We do NOT reconstruct anterior and",
      "posterior surfaces of the IOL ; we have no sag data.",
      "",
      "Two equivalent representations of the same wavefront are provided,",
      "each at MULTIPLE grid resolutions (suffix _<N>px in the file names) :",
      "",
      "  iol_grid_phase_<N>px_<lambda>nm.dat",
      "    Phase in RADIANS at the wavelength reported in",
      "    eye_model_parameters.txt (default 543 nm — the filename embeds",
      "    the actual lambda used). Derivatives in rad/mm and rad/mm^2.",
      "    This is the format Zemax 'Grid Phase' expects natively :",
      "    per-cell value is interpreted as radians, slopes deflect rays.",
      "    Use this file directly with Grid Phase.",
      "",
      "    This export is monochromatic by construction. For white-light",
      "    Zemax simulations, either generate wavelength-specific phase",
      "    files (one per lambda) or move to a physical sag/material model",
      "    — do NOT reuse this single-lambda phase file across wavelengths.",
      "",
      "  iol_opd_mm_<N>px.dat",
      "    Same wavefront expressed as OPD in MILLIMETERS. Derivatives in",
      "    mm/mm (dimensionless) and mm/mm^2 (1/mm). Provided as a",
      "    wavelength-independent reference and for tools that want OPD",
      "    rather than phase. NOT directly usable in Zemax Grid Phase",
      "    without conversion (multiply each value by 2*pi/lambda_mm).",
      "",
      "Why TWO resolutions ?",
      "  - The _512px (or whatever matches AIOLSci's cfgGridN at export",
      "    time) file is the EXACT grid the AIOLSci PSF / MTF / image",
      "    quality pipeline operates on, so it is the right one for",
      "    point-for-point cross-validation with the AIOLSci output.",
      "  - The _1024px file is a higher-density companion grid (~6 um/px",
      "    over a 6-mm pupil) generated by re-sampling the same axisymmetric",
      "    radial profile. It exists to suppress visible bilinear-resampling",
      "    banding in Zemax's wavefront-map renderer on diffractive IOLs",
      "    (Panoptix, Synergy, FineVision…) where the outer phase rings are",
      "    near the Nyquist limit of the 512^2 grid. Both files describe the",
      "    same physical wavefront — only the sampling density differs.",
      "",
      "Both files are computed from the same source through the same",
      "finite-difference kernels, so they are guaranteed to be consistent",
      "up to the constant 2*pi/lambda_mm.",
      "",
      "",
      "2. FILE FORMAT (both .dat files use the same Zemax-style schema)",
      "-----------------------------------------------------------------",
      "",
      "Header line :  nx ny delx dely unitflag xdec ydec",
      "Per-cell    :  z dz/dx dz/dy d2z/dxdy",
      "",
      "  - For iol_grid_phase_<N>px_<lambda>nm.dat :",
      "      z       = phase, radians",
      "      dz/dx   = phase slope, rad/mm",
      "      dz/dy   = phase slope, rad/mm",
      "      d2z/dxdy= cross-derivative, rad/mm^2",
      "    Conversion from AIOLSci OPD (microns) :",
      "      phi_rad = (2*pi / lambda_mm) * OPD_mm",
      "      lambda_mm = lambda_nm * 1e-6",
      "",
      "  - For iol_opd_mm_<N>px.dat :",
      "      z       = OPD, mm",
      "      dz/dx   = OPD slope, mm/mm (dimensionless)",
      "      dz/dy   = OPD slope, mm/mm (dimensionless)",
      "      d2z/dxdy= cross-derivative, mm/mm^2 = 1/mm",
      "",
      "Common to both :",
      "  - Derivatives are computed by central finite differences on the",
      "    in-mm OPD map (one-sided at borders) before applying the",
      "    rad/mm scaling. This makes ray tracing direct in Zemax without",
      "    re-interpolation.",
      "  - unitflag = 0 (lensunit = millimeters in Zemax).",
      "  - xdec = ydec = 0 (no decentration ; AIOLSci registers the IOL on",
      "    the pupil center).",
      "",
      "",
      "3. EYE GEOMETRY CONVENTION",
      "---------------------------",
      "",
      "AIOLSci uses a single effective IOL representation between the",
      "posterior cornea and the retina. The eye_model_parameters.txt file",
      "lists the schematic eye in surface-by-surface form for reference,",
      "BUT the AIOLSci pipeline only consumes :",
      "",
      "  - the cornea wavefront (HOA from Pentacam / MS39 / Scansys, plus",
      "    the user-selected base curvature, all summed into one corneal",
      "    phase function),",
      "  - the IOL phase function (this file),",
      "  - the in-aqueous distance from the IOL to the retina (set by",
      "    the bench parameter 'fEye' in the UI, default 17.0 mm in aqueous).",
      "",
      "The 'two-surface' table in eye_model_parameters.txt is provided so",
      "that you can rebuild a comparable schematic eye in Zemax — but the",
      "cornea-to-IOL distance and the IOL itself are exported separately,",
      "so you do not need to faithfully reconstruct anterior+posterior IOL",
      "surfaces. Replace them with a single Grid Phase surface at the",
      "correct axial position.",
      "",
      "ACD convention (AIOLSci -> Zemax) :",
      "  - 'ACD' as defined in AIOLSci = anterior cornea -> IOL anterior face.",
      "  - Default value in the schematic eye is 4.5 mm if the user did not",
      "    override it ; the actual value used at run time is reported in",
      "    eye_model_parameters.txt under 'ACD (anterior cornea -> IOL).'",
      "",
      "",
      "4. WAVELENGTH AND DISPERSION",
      "-----------------------------",
      "",
      "AIOLSci runs MONOCHROMATIC by default at the wavelength reported in",
      "eye_model_parameters.txt (system default : 543 nm — green He-Ne",
      "equivalent, photopic peak-sensitivity range).",
      "",
      "Polychromatic mode is supported in AIOLSci (V-lambda weighted) but",
      "is OFF for the validation runs to keep the comparison clean.",
      "",
      "Per-lens index and Abbe number : AIOLSci does NOT model the IOL",
      "with a refractive index. The IOL is a wavefront-modifying element",
      "with no internal dispersion. Only the eye media indices matter for",
      "ray propagation around the lens :",
      "    n_air     = 1.0000  (default ; cfgNair in the UI)",
      "    n_cornea  = 1.376   (default ; cfgNcornea)",
      "    n_aqueous = 1.336   (default ; cfgNaq)",
      "    n_vitreous= 1.336   (assumed equal to aqueous in our pipeline)",
      "",
      "",
      "5. APODIZATION",
      "---------------",
      "",
      "RECOMMENDATION FOR THE FIRST VALIDATION PASS : disable apodization",
      "on both sides. AIOLSci must be run with cfgSCE unchecked, and Zemax",
      "should use uniform pupil illumination / no apodization. This removes",
      "apodization as a possible source of mismatch in the base model.",
      "Once the base model is matched, Stiles-Crawford can be added back",
      "as a second-order comparison (it is then a useful sanity check, but",
      "should not be part of the initial pass/fail criterion).",
      "",
      "If apodization IS enabled on the AIOLSci side (cfgSCE checked, the",
      "current state is reported in eye_model_parameters.txt), the formula",
      "is :",
      "    A(r) = 10^(-rho * r^2)        with r in mm",
      "    default rho = 0.05 mm^-2     (cfgSCERho in the UI)",
      "",
      "Equivalent Zemax mapping :",
      "    Apodization Type   = Gaussian",
      "    Apodization Factor = sqrt(rho * ln(10))   for the same rho",
      "                       ~ 0.34 for rho = 0.05 mm^-2",
      "",
      "For an exact match, the SCE pupil mask can also be imported as a",
      "User-Defined Apodization with the explicit formula above.",
      "",
      "",
      "6. POSITION OF BEST FOCUS (IOL -> RETINA)",
      "-------------------------------------------",
      "",
      "AIOLSci runs an internal vergence sweep from cfgVergMin to cfgVergMax",
      "(default -4.0 D to +0.5 D, step 0.05 D) and reports PSF / MTF / IQ",
      "at each defocus. The 'best focus' is the defocus value that maximizes",
      "the Strehl ratio for the given configuration.",
      "",
      "On the Zemax side, treat the IOL -> retina distance as a free",
      "variable and let Zemax optimize for best focus (e.g. minimize spot",
      "RMS or maximize Strehl). Compare the BEST-FOCUS PSF / MTF on both",
      "sides — comparing two arbitrarily-defocused states is not",
      "meaningful.",
      "",
      "",
      "7. VALIDATION TARGETS",
      "----------------------",
      "",
      "Proposed metrics for cross-validation pass / fail :",
      "  - Strehl ratio       : within +/- 5 % relative",
      "  - MTF at 5 / 10 / 25 cyc/deg : within +/- 10 % absolute",
      "  - PSF FWHM            : within +/- 0.5 arcmin",
      "",
      "Apply progressively :",
      "  Step 1 : Arizona schematic eye + AIOLSci IOL phase (no cornea HOA).",
      "  Step 2 : add measured cornea HOA from a pilot patient.",
      "  Step 3 : sweep IOL position tolerance (decenter, tilt) and confirm",
      "           the agreement degrades smoothly on both sides.",
      "",
      "",
      "8. WAVEFRONT REFERENCE CONVENTION (defocus / power)",
      "----------------------------------------------------",
      "",
      "IMPORTANT - what is and is NOT in the exported phase file :",
      "",
      "AIOLSci is a pass-through exporter for the IOL wavefront. The values",
      "written to iol_grid_phase_<N>px_<lambda>nm.dat and iol_opd_mm_<N>px.dat are the",
      "wavefront EXACTLY as loaded from the source implant file (CSV / XLSX",
      "/ JSON), with no piston, tilt, or defocus removed inside AIOLSci.",
      "",
      "The convention is therefore inherited from the input file :",
      "",
      "  - If the input file is an IOL DESIGN/RESIDUAL file (asphere +",
      "    multifocal additions only, with the nominal +X D power already",
      "    factored out), the exported phase is RESIDUAL ABERRATION ONLY.",
      "    Typical magnitude : a few hundred nm OPD (a few rad).",
      "",
      "  - If the input file is a FULL MEASURED wavefront (e.g. raw output",
      "    of a Wasca / iWAS sensor on the unmounted IOL, with the lens",
      "    power present), the exported phase INCLUDES the parabolic defocus",
      "    of the IOL. Typical magnitude : several tens of microns OPD over",
      "    a 6 mm pupil (hundreds to thousands of rad).",
      "",
      "Sanity check : the file 'eye_model_parameters.txt' reports the IOL",
      "diameter and the value of the central / parabolic-fit OPD coefficient",
      "computed by AIOLSci from the loaded grid. If that coefficient is",
      "close to zero, the input is residual ; otherwise it carries power.",
      "",
      "Internal AIOLSci analysis (through-focus sweep, MTF curves) DOES",
      "subtract piston+tilt+defocus when needed, but those subtractions are",
      "applied to internal copies and never to the exported file.",
      "",
      "Recommendation for Zemax cross-validation :",
      "  - Use Grid Phase as a freeform OPD modifier on top of a paraxial",
      "    refractive surface that carries the nominal IOL power. Do NOT",
      "    add the IOL power twice if the input file is residual.",
      "  - If the input file is full-wavefront, the Grid Phase already",
      "    contains the parabolic component ; the underlying refractive",
      "    surface should be set to zero power (or replaced by a flat).",
      "",
      "",
      "9. KNOWN LIMITS",
      "----------------",
      "",
      "  - The exported wavefront covers a square grid bounding the",
      "    declared IOL pupil window. Pixels outside the optical area are",
      "    exported as 0 (replace by the appropriate Zemax extrapolation",
      "    if your import requires it).",
      "  - AIOLSci's WF sign / mirror convention follows the user-set",
      "    'WF sign' / 'WF mirror X' / 'WF mirror Y' flags ; the export",
      "    file is the wavefront AS USED by AIOLSci internally, so any",
      "    mirroring is already applied.",
      "  - Diffractive IOLs (multifocal) : the OPD map captures the design",
      "    correctly because the wavefront sensor measurement already",
      "    integrates the diffractive structure. No special handling",
      "    needed beyond Grid Phase.",
      "",
      "",
      "Generated : " + new Date().toISOString(),
      ""
    ].join("\n");
  }


  // ─────────────────────────────────────────────────────────────────────
  //  POINT D'ENTRÉE PRINCIPAL
  // ─────────────────────────────────────────────────────────────────────
  function exportIOLBenchForZemax() {
    var APP_ = (typeof APP !== "undefined") ? APP : (window.APP || null);
    var store = (APP_ && APP_.appState) ? APP_.appState.pentacam : null;

    // Sélection de l'implant courant
    var implant = null;
    var implantData = null;
    if (store && Array.isArray(store.implants) && store.implants.length > 0) {
      // Si un sélecteur est actif, prendre celui-là
      var selEl = document.getElementById("cfgSingleImplantSelect");
      var selectedId = selEl ? selEl.value : null;
      if (selectedId) {
        implant = store.implants.find(function (i) { return i.id === selectedId; });
      }
      if (!implant) implant = store.implants[0];
      implantData = implant && implant.data;
    }

    if (!implant || !implantData || !implantData.x || !implantData.y || !implantData.w) {
      alert("No implant loaded. Load an implant first (Step 2 → Load demo or upload).");
      return;
    }

    // Paramètres bench depuis l'UI
    var eyeModelKey = (document.getElementById("iolBenchEyeModel") || {}).value || "custom";
    var pupil_mm = parseFloat((document.getElementById("iolBenchPupil") || {}).value) || NaN;
    var fEye_mm  = parseFloat((document.getElementById("iolBenchFEye")  || {}).value) || NaN;
    var n_aq     = parseFloat((document.getElementById("iolBenchNAq")   || {}).value) || NaN;
    var vergMin  = parseFloat((document.getElementById("iolBenchVergMin") || {}).value);
    var vergMax  = parseFloat((document.getElementById("iolBenchVergMax") || {}).value);

    var benchParams = {
      pupil_mm: pupil_mm,
      fEye_mm:  fEye_mm,
      n_aq:     n_aq,
      vergMin:  Number.isFinite(vergMin) ? vergMin : null,
      vergMax:  Number.isFinite(vergMax) ? vergMax : null
    };

    // Round 21 audit — export on the optical-pipeline aperture, not blindly on
    // the native implant diameter.  AIOLSci's PSF/MTF grid is built from the
    // active pupil diameter; using the full IOL window here made the raw matrix
    // and Grid Phase files disagree with the simulation whenever pupil < IOL.
    var exportAperture_mm = Number.isFinite(pupil_mm) && pupil_mm > 0
      ? pupil_mm
      : (Number.isFinite(implantData.diameter) && implantData.diameter > 0 ? implantData.diameter : 6);

    // Audit 2026-05-04 — compute wavefront content diagnostic so the
    // exported eye_model_parameters.txt tells Amy explicitly whether the
    // input file is residual (no sphere) or full wavefront (carries IOL
    // power). The diagnostic is purely informational : the .dat itself is
    // still a verbatim pass-through of implantData.w.
    var diag = (function _computeImplantDiagnostic() {
      try {
        var x = implantData.x, y = implantData.y, w = implantData.w;
        var nx = x.length, ny = y.length;
        var R = (implantData.diameter || 6) * 0.5;
        var R2 = R * R;
        // Accumulators for least-squares plane + parabola fit :
        //   w(rho) ≈ a0 + a1*x + a2*y + a3*(x²+y²)
        var n = 0, sx = 0, sy = 0, sr2 = 0;
        var sxx = 0, syy = 0, sr2r2 = 0;
        var sxy = 0, sxr2 = 0, syr2 = 0;
        var sw = 0, swx = 0, swy = 0, swr2 = 0;
        var wmin = Infinity, wmax = -Infinity, sw2 = 0;
        var is1D = (typeof w[0] === 'number');
        for (var iy = 0; iy < ny; iy++) {
          for (var ix = 0; ix < nx; ix++) {
            var xi = x[ix], yi = y[iy];
            var r2 = xi * xi + yi * yi;
            if (r2 > R2) continue;
            var v = is1D ? w[iy * nx + ix] : (w[iy] && w[iy][ix]);
            if (!Number.isFinite(v)) continue;
            n++;
            sx += xi; sy += yi; sr2 += r2;
            sxx += xi * xi; syy += yi * yi; sr2r2 += r2 * r2;
            sxy += xi * yi; sxr2 += xi * r2; syr2 += yi * r2;
            sw += v; swx += v * xi; swy += v * yi; swr2 += v * r2;
            sw2 += v * v;
            if (v < wmin) wmin = v;
            if (v > wmax) wmax = v;
          }
        }
        if (n < 16) return null;
        // Build 4x4 normal equations and solve via Gauss-Jordan.
        var A = [
          [n,   sx,  sy,  sr2 ],
          [sx,  sxx, sxy, sxr2],
          [sy,  sxy, syy, syr2],
          [sr2, sxr2,syr2,sr2r2]
        ];
        var b = [sw, swx, swy, swr2];
        // Augmented matrix
        var M = [];
        for (var r = 0; r < 4; r++) M.push(A[r].concat([b[r]]));
        for (var c = 0; c < 4; c++) {
          // Pivot
          var pivRow = c, pivVal = Math.abs(M[c][c]);
          for (var rr = c + 1; rr < 4; rr++) {
            if (Math.abs(M[rr][c]) > pivVal) { pivVal = Math.abs(M[rr][c]); pivRow = rr; }
          }
          if (pivVal < 1e-12) return null;
          if (pivRow !== c) { var tmp = M[c]; M[c] = M[pivRow]; M[pivRow] = tmp; }
          var pv = M[c][c];
          for (var k = c; k <= 4; k++) M[c][k] /= pv;
          for (var rr2 = 0; rr2 < 4; rr2++) {
            if (rr2 === c) continue;
            var f = M[rr2][c];
            if (f === 0) continue;
            for (var kk = c; kk <= 4; kk++) M[rr2][kk] -= f * M[c][kk];
          }
        }
        var coef = [M[0][4], M[1][4], M[2][4], M[3][4]]; // a0, a1, a2, a3
        var pv_um = wmax - wmin;
        var rms_um = Math.sqrt(Math.max(0, sw2 / n - (sw / n) * (sw / n)));
        var a3 = coef[3]; // µm / mm²
        // Paraxial vergence : OPD ≈ L/2 * r² → a3 = L/2 → L = 2*a3 (in 1/mm × 1000 = D)
        // a3 is in µm/mm² ; convert to mm/mm² → 1e-3 ; vergence in 1/mm × 1000 = D :
        //   L_D = 2 * a3 [µm/mm²] * 1e-3 [mm/µm] * 1000 [D·mm] = 2 * a3
        // (signe selon convention : positive OPD curvature = converging if sign+)
        var L_D = 2.0 * a3;
        return {
          opd_pv_um: pv_um,
          opd_rms_um: rms_um,
          defocus_coef_a3: a3,
          iol_power_inferred_D: L_D
        };
      } catch (e) {
        console.warn('Implant diagnostic failed:', e);
        return null;
      }
    })();

    var implantInfo = {
      name: implant.name,
      nx: implantData.x.length,
      ny: implantData.y.length,
      diameter_mm: exportAperture_mm,
      source_diameter_mm: implantData.diameter
    };
    if (diag) Object.assign(implantInfo, diag);

    // Audit 2026-05-03 — emit BOTH formats :
    //   1. iol_grid_phase_<N>px_<lambda>nm.dat : phase in radians at the configured
    //      wavelength. Directly importable by Zemax Grid Phase, which
    //      expects values in radians (NOT in mm or in waves).
    //   2. iol_opd_mm_<N>px.dat    : OPD in millimeters with derivatives
    //      in mm/mm. Provided as a wavelength-independent reference and
    //      for tools that want OPD rather than phase.
    // Both are computed from the same source (implantData.w in microns)
    // through the same finite-difference kernels in buildGridSag, so they
    // are guaranteed to be consistent up to the constant 2*pi/lambda_mm.
    var lambdaNmCfg = (function () {
      if (typeof document === 'undefined') return 543;
      var el = document.getElementById('cfgWavelength');
      var v = el ? parseFloat(el.value) : NaN;
      return Number.isFinite(v) ? v : 543;
    })();

    // 2026-05-09 (REBAKE-6) — resample sur la grille FFT avant l'export.
    // Garantit la cohérence Zemax ↔ AIOLSci : le fichier .dat exporté est
    // exactement ce que voit la convolution / MTF / TF du pipeline. Avant
    // ce fix, la sortie était à la résolution native du fichier source
    // (ex. 239² pour la library embarquée). Désormais on sample sur cfgGridN
    // (par défaut 512²), ce qui supporte aussi les implants radiaux 1D.
    var _gN = (function () {
      if (typeof document === 'undefined') return 512;
      var el = document.getElementById('cfgGridN');
      var v = el ? parseInt(el.value, 10) : NaN;
      return Number.isFinite(v) && v >= 64 ? v : 512;
    })();

    // 2026-05-13 — Export BOTH the AIOLSci-pipeline resolution and a 1024²
    // high-density companion grid. Diffractive multifocals (Panoptix,
    // Synergy, FineVision) carry sub-30 µm radial steps that are right at
    // the Nyquist limit of a 512² grid over a 6-mm pupil (~12 µm/pixel),
    // which produces visible bilinear-resampling banding in Zemax's
    // wavefront-map renderer. 1024² (~6 µm/pixel) resolves the rings
    // cleanly while the 512² file remains the one that matches AIOLSci's
    // own simulation pipeline. The Zemax engineer can compare both.
    var exportResolutions = [_gN];
    if (exportResolutions.indexOf(1024) === -1 && _gN < 4096) {
      exportResolutions.push(1024);
    }
    // De-dup and sort ascending so file names appear in a predictable order.
    exportResolutions = exportResolutions
      .filter(function (n, i, a) { return a.indexOf(n) === i; })
      .filter(function (n)       { return Number.isFinite(n) && n >= 64 && n <= 4096; })
      .sort(function (a, b)      { return a - b; });

    // Helper : sample the implant on a fresh pupil grid at resolution gN
    // and return { x, y, w, nx, ny, diameter, refWavelengthNm }. Falls back
    // to the source-resolution map only if buildPupilGrid/sampleImplant are
    // unavailable (very early in app boot).
    function _sampleAtRes(gN) {
      try {
        if (typeof buildPupilGrid === 'function' && typeof sampleImplant === 'function') {
          var pg  = buildPupilGrid(exportAperture_mm, gN);
          var wS  = sampleImplant(implantData, pg.X, pg.Y, gN * gN, +1, 1, null);
          if (typeof console !== 'undefined' && console.info) {
            console.info('[zemaxExport] resampled implant '
              + (implantData.nx || '?') + 'x' + (implantData.ny || '?') + ' '
              + '→ grid ' + gN + 'x' + gN + ' '
              + '(sourceKind=' + (implantData.sourceKind || 'implant_wavefront') + ')');
          }
          return { x: pg.x, y: pg.y, w: wS, nx: gN, ny: gN,
                   diameter: exportAperture_mm,
                   refWavelengthNm: implantData.refWavelengthNm };
        }
      } catch (resampleErr) {
        console.warn('[zemaxExport] resample to FFT grid failed at gN='
          + gN + ', skipping :', resampleErr && resampleErr.message);
      }
      return null;
    }

    // Update implantInfo so the report and validators reflect both grids.
    implantInfo.nx = _gN;
    implantInfo.ny = _gN;
    implantInfo.exportGridN = _gN;
    implantInfo.exportResolutions = exportResolutions.slice();
    implantInfo.exportResampled = true;

    function _checkNonZero(text, label) {
      var nonZero = 0;
      var ls = text.split('\n');
      for (var li = 1; li < ls.length && nonZero < 5; li++) {
        var first = parseFloat(ls[li].split(/\s+/)[0]);
        if (Number.isFinite(first) && Math.abs(first) > 1e-12) nonZero++;
      }
      if (nonZero === 0) {
        throw new Error('Post-write check : produced ' + label + ' has no '
          + 'non-zero data lines (validation passed but the output text is '
          + 'all zeros — this should not happen, please report).');
      }
    }

    var lambdaTag = String(Math.round(lambdaNmCfg)) + 'nm';

    // Build one phase + one OPD file per requested resolution.
    var datFiles = [];  // [{ filename, text }]
    for (var gi = 0; gi < exportResolutions.length; gi++) {
      var gN = exportResolutions[gi];
      var sampled = _sampleAtRes(gN);
      if (!sampled) continue;
      var resTag    = gN + 'px';
      var phaseText, opdText;
      try {
        phaseText = buildGridSag(sampled.x, sampled.y, sampled.w, {
          convert_um_to_mm: true,
          decenter_x_mm:    0,
          decenter_y_mm:    0,
          unitflag:         0,
          outputMode:       'phase_rad',
          lambda_nm:        lambdaNmCfg,
          gridLabel:        'IOL wavefront (phase, rad, ' + resTag + ') for ' + (implant.name || 'unnamed implant')
        });
        opdText = buildGridSag(sampled.x, sampled.y, sampled.w, {
          convert_um_to_mm: true,
          decenter_x_mm:    0,
          decenter_y_mm:    0,
          unitflag:         0,
          outputMode:       'opd_mm',
          gridLabel:        'IOL wavefront (OPD, mm, ' + resTag + ') for ' + (implant.name || 'unnamed implant')
        });
      } catch (e) {
        console.error("Wavefront export generation failed at gN=" + gN + ":", e);
        alert("Wavefront export generation failed at gN=" + gN + ":\n\n" + (e && e.message ? e.message : e));
        return;
      }
      try {
        _checkNonZero(phaseText, 'phase_rad ' + resTag + ' file');
        _checkNonZero(opdText,   'opd_mm '    + resTag + ' file');
      } catch (eVerify) {
        console.error("Wavefront export verification failed at gN=" + gN + ":", eVerify);
        alert("Wavefront export verification failed at gN=" + gN + ":\n\n" + (eVerify && eVerify.message ? eVerify.message : eVerify));
        return;
      }
      datFiles.push({ filename: 'iol_grid_phase_' + resTag + '_' + lambdaTag + '.dat', text: phaseText });
      datFiles.push({ filename: 'iol_opd_mm_'    + resTag + '.dat',                   text: opdText });
      // Round 21 — raw matrix companion. Same data as opdText but plain
      // CSV (one row per y, comma-separated, NaN outside aperture, units in
      // µm) for downstream Matlab / Python / OpticStudio cross-checks.
      try {
        var rawText = buildRawMatrixCSV(sampled.x, sampled.y, sampled.w, {
          units:           'um',
          diameter_mm:     sampled.diameter,
          refWavelengthNm: sampled.refWavelengthNm,
          label:           'IOL wavefront OPD (µm) at AIOLSci pipeline grid '
                            + sampled.nx + 'x' + sampled.ny
                            + ' for ' + (implant.name || 'unnamed implant')
        });
        datFiles.push({ filename: 'iol_wavefront_raw_matrix_um_' + resTag + '.csv', text: rawText });
      } catch (eRaw) {
        console.warn('[zemaxExport] raw matrix export failed at gN=' + gN + ':', eRaw && eRaw.message);
      }
    }
    if (datFiles.length === 0) {
      alert('Wavefront export failed: no resolution could be sampled.');
      return;
    }

    // Round 21 — also export the CORNEA OPD as the AIOLSci pipeline sees
    // it (same grid, same units), if a cornea is currently loaded.  This
    // is the matrix that gets ADDED to the IOL OPD inside computeOpticalMetricsAtVergence,
    // so the Zemax engineer can sum (cornea + IOL) outside AIOLSci and
    // verify the through-focus PSF/MTF match exactly.
    try {
      var hasGetCornea = (typeof getCurrentCorneaResult === 'function');
      var hasBuildPupil = (typeof buildPupilGrid === 'function');
      var corneaLoaded  = (typeof APP !== 'undefined' && APP.appState && APP.appState.pentacam
                           && (APP.appState.pentacam.elevation || APP.appState.pentacam.wavefront));
      if (hasGetCornea && hasBuildPupil && corneaLoaded) {
        for (var giC = 0; giC < exportResolutions.length; giC++) {
          var gNc = exportResolutions[giC];
          var pupil_for_cornea = exportAperture_mm;
          var cornGrid = buildPupilGrid(pupil_for_cornea, gNc);
          var corneaModelForExport = (typeof document !== 'undefined' && document.getElementById('cfgCorneaModel'))
                          ? document.getElementById('cfgCorneaModel').value
                          : (corneaLoaded.wavefront ? 'wavefront' : 'phase_screen');
          var corneaCfgStub = _buildCorneaPipelineCfgStub(gNc, lambdaNmCfg, corneaModelForExport, n_aq, fEye_mm);
          try {
            var corneaResult = getCurrentCorneaResult(cornGrid, corneaCfgStub);
            if (corneaResult && corneaResult.opl_um && corneaResult.opl_um.length === gNc * gNc
                && _finiteArrayCount(corneaResult.opl_um) > 0) {
              var corneaText = buildRawMatrixCSV(cornGrid.x, cornGrid.y, corneaResult.opl_um, {
                units:       'um',
                diameter_mm: pupil_for_cornea,
                refWavelengthNm: lambdaNmCfg,
                label:       'Cornea OPD (µm) at AIOLSci pipeline input · grid '
                              + gNc + 'x' + gNc + ' · pupil ' + pupil_for_cornea.toFixed(2) + ' mm'
              });
              datFiles.push({ filename: 'cornea_opd_raw_matrix_um_' + gNc + 'px.csv', text: corneaText });
            }
          } catch (eCorR) {
            console.warn('[zemaxExport] cornea OPD raw matrix failed at gN=' + gNc + ':', eCorR && eCorR.message);
          }
        }
      }
    } catch (eCornea) {
      console.warn('[zemaxExport] cornea matrix companion skipped:', eCornea && eCornea.message);
    }

    var eyeText    = buildEyeModelText(eyeModelKey, benchParams, implantInfo);
    var readmeText = buildReadme();

    var safeName = (implant.name || "implant")
      .replace(/[^A-Za-z0-9_\-]/g, "_")
      .substring(0, 40);

    // Bundle ZIP via JSZip si dispo
    if (typeof JSZip !== "undefined") {
      var zip = new JSZip();
      for (var di = 0; di < datFiles.length; di++) {
        zip.file(datFiles[di].filename, datFiles[di].text);
      }
      zip.file("eye_model_parameters.txt", eyeText);
      zip.file("README_zemax.txt",         readmeText);
      zip.generateAsync({ type: "blob" }).then(function (blob) {
        _triggerDownload(blob, "aiolsci_zemax_export_" + safeName + ".zip");
      });
    } else {
      // Fallback : fichiers individuels
      for (var dj = 0; dj < datFiles.length; dj++) {
        _triggerDownload(new Blob([datFiles[dj].text], { type: "text/plain" }), datFiles[dj].filename);
      }
      _triggerDownload(new Blob([eyeText],    { type: "text/plain" }), "eye_model_parameters.txt");
      _triggerDownload(new Blob([readmeText], { type: "text/plain" }), "README_zemax.txt");
    }
  }


  function _triggerDownload(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 100);
  }


  // ─────────────────────────────────────────────────────────────────────
  //  R5.6 — CORNEA → ZEMAX EXPORT
  //
  //  Exports the currently-loaded cornea (Pentacam / MS39 / Scansys /
  //  Anterion / synthetic) as a ZIP bundle ready for Zemax OpticStudio :
  //
  //    cornea_anterior_grid_sag.dat
  //      Zemax Grid Sag of the anterior surface (mm), straight from the
  //      Pentacam-style elevation map currently in APP.appState.pentacam.
  //
  //    cornea_zernike_osa.dat (optional, when the user has run the
  //      "Compute Zernike decomposition" toolbar button on the Cornea tab)
  //      OSA-ordered Zernike coefficients in mm (Zemax lens units),
  //      matching what the Cornea tab displays.
  //
  //    README_cornea_zemax.txt
  //      Step-by-step procedure : load the Arizona Eye Model in Zemax,
  //      replace the anterior cornea with Grid Sag, import the .dat file.
  // ─────────────────────────────────────────────────────────────────────
  function _gridFromSurface(surf) {
    if (!surf) return null;
    if (Array.isArray(surf.x) && Array.isArray(surf.y) && surf.z) {
      return { x: surf.x, y: surf.y, z: surf.z, nx: surf.nx, ny: surf.ny };
    }
    return null;
  }

  /**
   * Convert a flat Float64Array surface (z indexed by iy * nx + ix) into
   * the row-of-rows form (Array<Array<number>>) that buildGridSag expects.
   * NaNs are passed through — buildGridSag replaces them with 0.
   * Detects unit by sampling the finite range : if the central spread
   * is > 1 we assume µm (Pentacam default) and convert to mm.
   */
  function _flatSurfaceToRows(grid) {
    var nx = grid.nx, ny = grid.ny;
    var rows = new Array(ny);
    var minV = Infinity, maxV = -Infinity;
    for (var iy = 0; iy < ny; iy++) {
      var row = new Array(nx);
      for (var ix = 0; ix < nx; ix++) {
        var v = grid.z[iy * nx + ix];
        row[ix] = v;
        if (Number.isFinite(v)) {
          if (v < minV) minV = v;
          if (v > maxV) maxV = v;
        }
      }
      rows[iy] = row;
    }
    var range = (Number.isFinite(maxV) && Number.isFinite(minV)) ? (maxV - minV) : 0;
    return { rows: rows, range: range };
  }

  /**
   * Build a RAW MATRIX export of a wavefront / surface as a CSV-like text
   * file, alongside the Zemax-formatted Grid Sag / Grid Phase files.
   *
   * Round 21 — added per user request : Zemax users have reported
   * difficulties with the Grid Sag / Grid Phase formats on certain implant
   * shapes (steps, multifocal rings).  The raw matrix is the one number
   * per pixel that AIOLSci's optical pipeline actually consumes — so the
   * Zemax engineer can read it back into Matlab / Python / OpticStudio's
   * "Wavefront Map → User Defined" tooling and compare numerically with
   * AIOLSci's PSF / MTF / convolution results.
   *
   * Format :
   *   #-prefixed comment header carrying nx / ny / pixel pitch / units /
   *   diameter / label / generation timestamp ; then ny lines of nx
   *   comma-separated values.  NaN is written verbatim for cells outside
   *   the optical aperture so downstream code can mask them.
   *
   *   Default value units are µm (the AIOLSci canonical OPD unit for the
   *   pipeline) ; pass opts.units = 'mm' to convert at export time.
   */
  function buildRawMatrixCSV(x, y, w_2d, opts) {
    opts = opts || {};
    // By default, raw matrices are exported in the same canonical physical
    // orientation as Grid Sag and buildPupilGrid: columns ascend +X and rows
    // ascend +Y.  This is deliberate.  Many Pentacam CSVs store rows from +Y
    // to -Y; exporting them verbatim while claiming "row ascends +Y" silently
    // mirrors the map in Matlab/Python/Zemax comparisons.  Set
    // preserveSourceOrientation=true only for forensic parser debugging.
    var preserve = !!opts.preserveSourceOrientation;
    var G = preserve ? null : _normaliseXYGrid(x, y, w_2d, opts.label || 'raw matrix');
    var xOut, yOut, nx, ny, readVal, sourceOrientationNote;
    if (G) {
      xOut = G.x; yOut = G.y; nx = G.nx; ny = G.ny;
      readVal = function (iy, ix) { return G.w[iy * nx + ix]; };
      sourceOrientationNote = 'normalized_to_x_ascending_y_ascending'
        + (G.xReversed ? ' ; source_x_was_reversed' : '')
        + (G.yReversed ? ' ; source_y_was_reversed' : '');
    } else {
      xOut = _axisToArray(x, 'x'); yOut = _axisToArray(y, 'y');
      nx = xOut.length; ny = yOut.length;
      _checkUniformAxis(xOut, 'x');
      _checkUniformAxis(yOut, 'y');
      var is1D0 = _isFlatWavefrontData(w_2d);
      readVal = function (iy, ix) {
        return is1D0 ? w_2d[iy * nx + ix] : (w_2d[iy] && w_2d[iy][ix]);
      };
      sourceOrientationNote = 'preserved_source_order ; row index follows y[] as exported by source';
    }

    var convToMm = !!opts.convert_um_to_mm;
    var units = convToMm ? 'mm' : (opts.units || 'um');
    var scale = convToMm ? 1e-3 : 1.0;
    var dx = (nx > 1) ? ((xOut[nx - 1] - xOut[0]) / (nx - 1)) : 0;
    var dy = (ny > 1) ? ((yOut[ny - 1] - yOut[0]) / (ny - 1)) : 0;
    var xMin = Math.min(xOut[0], xOut[nx - 1]);
    var xMax = Math.max(xOut[0], xOut[nx - 1]);
    var yMin = Math.min(yOut[0], yOut[ny - 1]);
    var yMax = Math.max(yOut[0], yOut[ny - 1]);

    var lines = [];
    lines.push('# AIOLSci raw matrix export');
    lines.push('# Generated   : ' + new Date().toISOString());
    lines.push('# Description : ' + (opts.label || 'wavefront / OPD'));
    lines.push('# nx          : ' + nx);
    lines.push('# ny          : ' + ny);
    lines.push('# delx_mm     : ' + (Number.isFinite(dx) ? dx.toExponential(8) : 'NaN'));
    lines.push('# dely_mm     : ' + (Number.isFinite(dy) ? dy.toExponential(8) : 'NaN'));
    lines.push('# x_min_mm    : ' + (Number.isFinite(xMin) ? xMin.toExponential(8) : 'NaN'));
    lines.push('# x_max_mm    : ' + (Number.isFinite(xMax) ? xMax.toExponential(8) : 'NaN'));
    lines.push('# y_min_mm    : ' + (Number.isFinite(yMin) ? yMin.toExponential(8) : 'NaN'));
    lines.push('# y_max_mm    : ' + (Number.isFinite(yMax) ? yMax.toExponential(8) : 'NaN'));
    lines.push('# x_first_mm  : ' + (Number.isFinite(xOut[0]) ? xOut[0].toExponential(8) : 'NaN'));
    lines.push('# x_last_mm   : ' + (Number.isFinite(xOut[nx-1]) ? xOut[nx-1].toExponential(8) : 'NaN'));
    lines.push('# y_first_mm  : ' + (Number.isFinite(yOut[0]) ? yOut[0].toExponential(8) : 'NaN'));
    lines.push('# y_last_mm   : ' + (Number.isFinite(yOut[ny-1]) ? yOut[ny-1].toExponential(8) : 'NaN'));
    if (Number.isFinite(opts.diameter_mm))     lines.push('# diameter_mm : ' + Math.abs(opts.diameter_mm).toFixed(4));
    if (Number.isFinite(opts.refWavelengthNm)) lines.push('# wavelength_nm : ' + opts.refWavelengthNm);
    lines.push('# units       : ' + units);
    lines.push('# orientation : ' + (preserve
      ? 'source order; inspect x_first/x_last and y_first/y_last'
      : 'row index iy ascends with +y ; column index ix ascends with +x'));
    lines.push('# orientation_mode : ' + sourceOrientationNote);
    lines.push('# layout      : ' + ny + ' rows of ' + nx + ' comma-separated values ; NaN = outside aperture');

    for (var iy = 0; iy < ny; iy++) {
      var row = new Array(nx);
      for (var ix = 0; ix < nx; ix++) {
        var v = readVal(iy, ix);
        row[ix] = Number.isFinite(v) ? (v * scale).toExponential(8) : 'NaN';
      }
      lines.push(row.join(','));
    }
    return lines.join('\n') + '\n';
  }


  /**
   * Build a Grid Sag string from a flat surface (Pentacam-style).
   * Auto-detects µm (range > 1) vs mm (range ≤ 1).
   */
  function _gridSagFromFlatSurface(grid, opts) {
    opts = opts || {};
    var conv = _flatSurfaceToRows(grid);
    var unitIsMicrons = conv.range > 1.0;  // Pentacam default = µm
    return buildGridSag(grid.x, grid.y, conv.rows, {
      convert_um_to_mm: unitIsMicrons,
      decenter_x_mm: opts.decX || 0,
      decenter_y_mm: opts.decY || 0,
      unitflag: 0,
      nan_replacement: 0
    });
  }

  function buildCorneaReadme(metadata, anterRange) {
    var lines = [];
    lines.push('AIOLsci → Zemax — corneal surface export');
    lines.push('=========================================');
    lines.push('');
    lines.push('Source         : ' + (metadata.instrument || 'unknown'));
    lines.push('Eye            : ' + (metadata.eye || '?'));
    lines.push('Patient label  : ' + (metadata.label || '—'));
    lines.push('Source file    : ' + (metadata.sourceFile || '—'));
    lines.push('Generated      : ' + new Date().toISOString());
    lines.push('');
    lines.push('Files');
    lines.push('-----');
    lines.push('  cornea_anterior_grid_sag.dat');
    lines.push('     Zemax "Grid Sag" surface — anterior corneal sag (mm).');
    lines.push('     Header line : nx ny delx dely unitflag(0=mm) xdec ydec');
    lines.push('     Data lines  : sag(mm) dz/dx dz/dy d2z/dxdy.');
    lines.push('                   Derivatives are finite-difference derivatives');
    lines.push('                   on the orientation-normalized grid.');
    lines.push('     Source unit : ' + (anterRange > 1 ? 'µm (auto-converted to mm)'
                                                       : 'mm (no conversion)'));
    lines.push('');
    lines.push('  cornea_zernike_osa.dat (if present)');
    lines.push('     OSA-normalised Zernike coefficients in mm (Zemax lens units),');
    lines.push('     one per line in OSA single-index j order. Matches the');
    lines.push('     decomposition shown in the Cornea tab.');
    lines.push('');
    lines.push('How to import in Zemax OpticStudio (Arizona Eye Model)');
    lines.push('------------------------------------------------------');
    lines.push('1. Open the Arizona Eye Model template (or build it from');
    lines.push('   eye_model_parameters.txt produced by the IOL Bench export).');
    lines.push('2. In Lens Data Editor, on the anterior cornea row, change');
    lines.push('   "Surface Type" → "Grid Sag".');
    lines.push('3. Right-click that surface → "Surface Properties" → "Sag" tab');
    lines.push('   → "Read Grid Data" → browse to cornea_anterior_grid_sag.dat.');
    lines.push('4. Set "Decenter X/Y" to 0. Set the surface aperture to a');
    lines.push('   circular aperture matching the Pentacam disc (typ. 7 mm).');
    lines.push('5. Compute the Zemax MTF / PSF / wavefront and compare with');
    lines.push('   AIOLsci\'s IOL Bench MTF CSV export (button "⬇ MTF CSV").');
    lines.push('');
    lines.push('Alternative — apply as a wavefront PHASE map :');
    lines.push('   1. Use "Grid Phase" instead of "Grid Sag".');
    lines.push('   2. Replace cornea_anterior_grid_sag.dat with an OPD map');
    lines.push('      generated by the Cornea tab (not provided here by default).');
    lines.push('');
    lines.push('Reminder : AIOLsci stores anterior cornea elevations as Pentacam');
    lines.push('exports them — usually in MICRONS for the FRONT section. The');
    lines.push('export auto-converts to MILLIMETERS (Zemax default unit).');
    return lines.join('\n') + '\n';
  }

  /**
   * Public entry — wire to a button in the Cornea tab. Reads
   * APP.appState.pentacam.elevation.front (anterior surface) and packages
   * it as a Zemax-ready ZIP bundle.
   */
  function exportCorneaForZemax() {
    if (typeof APP === 'undefined' || !APP.appState || !APP.appState.pentacam) {
      alert('No cornea loaded. Load a Pentacam / MS39 / Scansys / Anterion file first.');
      return;
    }
    var store = APP.appState.pentacam;
    var elev  = store.elevation;
    if (!elev || !elev.front) {
      alert('No anterior corneal surface available in the current cornea data.');
      return;
    }
    var grid = _gridFromSurface(elev.front);
    if (!grid || !grid.x || !grid.y || !grid.z || grid.nx < 2 || grid.ny < 2) {
      alert('Anterior surface grid is too small for Zemax export.');
      return;
    }

    var sagText, anterRange;
    try {
      var conv = _flatSurfaceToRows(grid);
      anterRange = conv.range;
      var unitIsMicrons = conv.range > 1.0;
      sagText = buildGridSag(grid.x, grid.y, conv.rows, {
        convert_um_to_mm: unitIsMicrons,
        decenter_x_mm: 0,
        decenter_y_mm: 0,
        unitflag: 0,
        nan_replacement: 0
      });
    } catch (e) {
      console.error('[Cornea Zemax export] Grid Sag failed:', e);
      alert('Grid Sag generation failed: ' + (e && e.message));
      return;
    }

    // Optional Zernike coefficients — stored by the Cornea tab's
    // computeZernikeDecomposition() under APP.appState.pentacam.zernikeFit
    // (key set by displayZernikeResults). We accept either shape.
    var zernText = null;
    var zfit = (APP.appState.pentacam && (APP.appState.pentacam.zernikeFit
                                       || APP.appState.pentacam.lastZernike)) || null;
    if (zfit && Array.isArray(zfit.coefs) && zfit.coefs.length) {
      var zlines = [];
      zlines.push('! AIOLsci Cornea OSA Zernike (instrument='
                  + (store.instrument || '?') + ' eye=' + (store.eyeSide || '?') + ')');
      if (Number.isFinite(zfit.diameter)) {
        zlines.push('! Pupil diameter for normalisation : ' + zfit.diameter.toFixed(3) + ' mm');
      }
      zlines.push('! Number of modes : ' + zfit.coefs.length);
      zlines.push('! Coefficients in mm (Zemax lens units), OSA j order, one per line.');
      for (var ic = 0; ic < zfit.coefs.length; ic++) {
        var c = zfit.coefs[ic];
        var mm = (typeof c === 'number') ? (c * 1e-3)   // µm → mm
              : (c && Number.isFinite(c.coef_um) ? c.coef_um * 1e-3 : NaN);
        zlines.push(Number.isFinite(mm) ? mm.toExponential(10) : '0');
      }
      zernText = zlines.join('\n') + '\n';
    }

    var meta = {
      instrument: store.instrument || 'unknown',
      eye:        store.eyeSide || (store.metadata && store.metadata.eye) || '?',
      label:      (store.metadata && store.metadata.label) || null,
      sourceFile: (store.metadata && store.metadata.sourceFile) || null
    };
    var readmeText = buildCorneaReadme(meta, anterRange);

    var safeName = (meta.label || meta.instrument || 'cornea')
                     .replace(/[^A-Za-z0-9_\-]/g, '_').substring(0, 40);

    // Round 21 — raw matrix companions for the cornea export.
    //  (a) anterior elevation as N×N CSV at the source resolution (so the
    //      Zemax engineer can read the raw Pentacam grid back into Matlab).
    //  (b) cornea OPD as the AIOLSci optical pipeline computes it, sampled
    //      at the pipeline grid (cfg.gridN, default 512²).  This matches
    //      exactly the corneaResult.opl_um that Toric Benefit / Toric
    //      Optimizer / Run Simulations all consume.
    var anteriorRawText = null;
    try {
      var conv2 = _flatSurfaceToRows(grid);   // µm or mm depending on source
      var unitIsMicrons2 = conv2.range > 1.0;
      anteriorRawText = buildRawMatrixCSV(grid.x, grid.y, conv2.rows, {
        units:       unitIsMicrons2 ? 'um' : 'mm',
        diameter_mm: Math.abs(grid.x[grid.nx - 1] - grid.x[0]),
        label:       'Cornea anterior elevation at source resolution '
                      + grid.nx + 'x' + grid.ny
                      + ' (' + (unitIsMicrons2 ? 'µm — Pentacam native' : 'mm') + ')'
      });
    } catch (eAR) {
      console.warn('[Cornea Zemax export] anterior raw matrix failed:', eAR && eAR.message);
    }

    var pipelineRawText = null;
    try {
      var hasGetCornea  = (typeof getCurrentCorneaResult === 'function');
      var hasBuildPupil = (typeof buildPupilGrid === 'function');
      if (hasGetCornea && hasBuildPupil) {
        var pipelineGN = (function () {
          if (typeof document === 'undefined') return 512;
          var el = document.getElementById('cfgGridN');
          var v = el ? parseInt(el.value, 10) : NaN;
          return Number.isFinite(v) && v >= 64 ? v : 512;
        })();
        var pupilForCornea = (function () {
          if (typeof document === 'undefined') return 6;
          var el = document.getElementById('cfgPupil') || document.getElementById('iolBenchPupil');
          var v = el ? parseFloat(el.value) : NaN;
          return Number.isFinite(v) ? v : 6;
        })();
        var pipeGrid = buildPupilGrid(pupilForCornea, pipelineGN);
        var lambdaNmExport = (function () {
          if (typeof document === 'undefined') return 543;
          var el = document.getElementById('cfgWavelength');
          var v = el ? parseFloat(el.value) : NaN;
          return Number.isFinite(v) ? v : 543;
        })();
        var pipeModel = (typeof document !== 'undefined' && document.getElementById('cfgCorneaModel'))
                        ? document.getElementById('cfgCorneaModel').value
                        : 'phase_screen';
        var pipeCfgStub = _buildCorneaPipelineCfgStub(pipelineGN, lambdaNmExport, pipeModel, NaN, NaN);
        var corneaResult = getCurrentCorneaResult(pipeGrid, pipeCfgStub);
        if (corneaResult && corneaResult.opl_um && corneaResult.opl_um.length === pipelineGN * pipelineGN
            && _finiteArrayCount(corneaResult.opl_um) > 0) {
          pipelineRawText = buildRawMatrixCSV(pipeGrid.x, pipeGrid.y, corneaResult.opl_um, {
            units:       'um',
            diameter_mm: pupilForCornea,
            refWavelengthNm: lambdaNmExport,
            label:       'Cornea OPD (µm) at AIOLSci pipeline input · grid '
                          + pipelineGN + 'x' + pipelineGN + ' · pupil '
                          + pupilForCornea.toFixed(2) + ' mm · model='
                          + (pipeCfgStub.corneaModel || 'default')
          });
        }
      }
    } catch (ePR) {
      console.warn('[Cornea Zemax export] pipeline raw matrix failed:', ePR && ePR.message);
    }

    if (typeof JSZip !== 'undefined') {
      var zip = new JSZip();
      zip.file('cornea_anterior_grid_sag.dat', sagText);
      if (zernText)        zip.file('cornea_zernike_osa.dat',           zernText);
      if (anteriorRawText) zip.file('cornea_anterior_raw_matrix.csv',   anteriorRawText);
      if (pipelineRawText) zip.file('cornea_opd_pipeline_raw_matrix.csv', pipelineRawText);
      zip.file('README_cornea_zemax.txt', readmeText);
      zip.generateAsync({ type: 'blob' }).then(function (blob) {
        _triggerDownload(blob, 'aiolsci_cornea_zemax_' + safeName + '.zip');
      });
    } else {
      _triggerDownload(new Blob([sagText],   { type: 'text/plain' }),
                       'cornea_anterior_grid_sag.dat');
      if (zernText) {
        _triggerDownload(new Blob([zernText], { type: 'text/plain' }),
                         'cornea_zernike_osa.dat');
      }
      if (anteriorRawText) {
        _triggerDownload(new Blob([anteriorRawText], { type: 'text/plain' }),
                         'cornea_anterior_raw_matrix.csv');
      }
      if (pipelineRawText) {
        _triggerDownload(new Blob([pipelineRawText], { type: 'text/plain' }),
                         'cornea_opd_pipeline_raw_matrix.csv');
      }
      _triggerDownload(new Blob([readmeText], { type: 'text/plain' }),
                       'README_cornea_zemax.txt');
    }
  }


  // ─────────────────────────────────────────────────────────────────────
  //  EXPOSITION PUBLIQUE
  // ─────────────────────────────────────────────────────────────────────
  var g = (typeof window !== "undefined") ? window : globalThis;
  g.io = g.io || {};
  g.io.zemaxExport = {
    exportIOLBenchForZemax: exportIOLBenchForZemax,
    exportCorneaForZemax:   exportCorneaForZemax,
    buildGridSag:           buildGridSag,
    buildRawMatrixCSV:      buildRawMatrixCSV,    // Round 21 — exposed for tests
    buildEyeModelText:      buildEyeModelText,
    EYE_MODELS:             EYE_MODELS
  };
  // Alias direct pour le bouton onclick
  g.exportIOLBenchForZemax = exportIOLBenchForZemax;
  g.exportCorneaForZemax   = exportCorneaForZemax;
})();
