// src/analysis/astigmatismExplain.js
//
// R50 (2026-05-25) — Toric Optimizer mode-explanation helper.
//
// Purpose
// -------
// Explain the cylinder/axis selected by the Toric Optimizer in terms of the
// corneal wavefront decomposition.  Two complementary levels are provided:
//
//   1. explainAstigmatism(...)      : fast, deterministic, algebraic.  It
//      projects OPD subsets onto the best regular positive-cylinder vector.
//      This explains the part of the optimum that is directly attributable to
//      |m|=2 astigmatic families such as Z(2,±2), Z(4,±2), Z(6,±2).
//
//   2. explainAstigmatismAsync(...) : optional numerical marginal analysis.
//      If a caller provides runOptimizer()/optimizerOptions, each mode group is
//      removed and the Toric Optimizer is replayed.  This captures indirect
//      PSF/metric coupling from coma, trefoil, spherical aberration, etc.
//
// Clinical convention
// -------------------
// Cylinder vectors are represented in Alpins-style double-angle coordinates:
//      vx = cyl_D * cos(2 axis)
//      vy = cyl_D * sin(2 axis)
// where axis is the positive-cylinder / IOL-mark axis in degrees.
//
// The module intentionally separates:
//      direct regular-cylinder explanation      (fast projection)
//      indirect metric-coupled HOA explanation  (optimizer replay)
// so that clinicians do not mistake coma/HOA compensation for anatomical
// regular astigmatism.

(function (root) {
  'use strict';

  var DEG2RAD = Math.PI / 180;
  var RAD2DEG = 180 / Math.PI;
  var SQRT6 = Math.sqrt(6);

  function _norm180(a) {
    a = +a || 0;
    a %= 180;
    if (a < 0) a += 180;
    return a;
  }

  function _axisDist(a, b) {
    if (!Number.isFinite(+a) || !Number.isFinite(+b)) return NaN;
    var d = Math.abs(_norm180(a) - _norm180(b));
    return d > 90 ? 180 - d : d;
  }

  function _axisSignedDelta(a, b) {
    if (!Number.isFinite(+a) || !Number.isFinite(+b)) return NaN;
    var d = _norm180(a) - _norm180(b);
    while (d <= -90) d += 180;
    while (d > 90) d -= 180;
    return d;
  }

  function _vecFromCylAxis(cyl_D, axis_deg) {
    cyl_D = Number.isFinite(+cyl_D) ? +cyl_D : 0;
    var a = _norm180(axis_deg) * DEG2RAD;
    return { x: cyl_D * Math.cos(2*a), y: cyl_D * Math.sin(2*a) };
  }

  function _cylAxisFromVec(v) {
    var x = Number.isFinite(+v.x) ? +v.x : 0;
    var y = Number.isFinite(+v.y) ? +v.y : 0;
    var c = Math.hypot(x, y);
    return {
      cyl_D: c,
      axis_deg: c > 1e-12 ? _norm180(0.5 * Math.atan2(y, x) * RAD2DEG) : 0,
      x: x,
      y: y
    };
  }

  function _vecAdd(a, b) { return { x: (a.x || 0) + (b.x || 0), y: (a.y || 0) + (b.y || 0) }; }
  function _vecSub(a, b) { return { x: (a.x || 0) - (b.x || 0), y: (a.y || 0) - (b.y || 0) }; }
  function _vecNorm(a) { return Math.hypot(a.x || 0, a.y || 0); }
  function _vecDot(a, b) { return (a.x || 0) * (b.x || 0) + (a.y || 0) * (b.y || 0); }

  function _targetFromResult(polarRes) {
    var best = polarRes && polarRes.best ? polarRes.best : polarRes;
    if (!best) return null;
    var cyl = Number.isFinite(+best.cyl_D) ? +best.cyl_D
            : (Number.isFinite(+best.cyl_iol_D) ? +best.cyl_iol_D : NaN);
    var ax = Number.isFinite(+best.axis_deg) ? +best.axis_deg
           : (Number.isFinite(+best.axis_iol_deg) ? +best.axis_iol_deg : NaN);
    if (!Number.isFinite(cyl) || !Number.isFinite(ax)) return null;
    var v = _vecFromCylAxis(cyl, ax);
    return { cyl_D: cyl, axis_deg: _norm180(ax), vector: v };
  }

  function _modeKey(n, m) { return String(+n) + ':' + String(+m); }

  function _parseModeKey(key) {
    if (key == null) return null;
    if (typeof key === 'object' && Number.isFinite(+key.n) && Number.isFinite(+key.m)) {
      return { n: +key.n, m: +key.m };
    }
    var s = String(key).trim();
    var m;
    if ((m = /^Z_?(\d+)_([+-]?\d+)$/.exec(s))) return { n: +m[1], m: +m[2] };
    if ((m = /^Z?\(?\s*(\d+)\s*[,;:]\s*([+-]?\d+)\s*\)?$/i.exec(s))) return { n: +m[1], m: +m[2] };
    return null;
  }

  function _putCoeff(dst, n, m, value) {
    if (!Number.isFinite(+n) || !Number.isFinite(+m)) return;
    value = Number.isFinite(+value) ? +value : 0;
    dst[_modeKey(+n, +m)] = value;
  }

  function normalizeZernikeCoefficients(input, opts) {
    opts = opts || {};
    var nMax = Number.isFinite(+opts.nMax) ? Math.max(0, Math.floor(+opts.nMax)) : 6;
    var out = {};
    if (!input) return out;

    // corneaHOA.computeZernikeDecomposition() shape: { results:[...] }
    if (input.results && Array.isArray(input.results)) {
      for (var i = 0; i < input.results.length; i++) {
        var r = input.results[i] || {};
        var n = +r.n;
        if (!Number.isFinite(n) || n > nMax) continue;
        if (r.m === 0 || +r.m === 0) {
          _putCoeff(out, n, 0, ('signedCoeff' in r) ? r.signedCoeff : r.coeff);
        } else {
          var mAbs = Math.abs(+r.m);
          if (!Number.isFinite(mAbs)) continue;
          if ('signedCoeffNeg' in r) _putCoeff(out, n, -mAbs, r.signedCoeffNeg);
          if ('signedCoeffPos' in r) _putCoeff(out, n, +mAbs, r.signedCoeffPos);
          if (!('signedCoeffNeg' in r) && !('signedCoeffPos' in r) && Number.isFinite(+r.signedCoeff)) {
            _putCoeff(out, n, +mAbs, r.signedCoeff);
          }
        }
      }
      return out;
    }

    // fitZernikeModesOnOPD() shape: { modeList, coeffs }
    if (input.modeList && input.coeffs) {
      for (var j = 0; j < input.modeList.length; j++) {
        var md = input.modeList[j] || {};
        if (+md.n <= nMax) _putCoeff(out, +md.n, +md.m, input.coeffs[j]);
      }
      return out;
    }

    // Array of {n,m,c|coeff|value|signedCoeff}
    if (Array.isArray(input) || input instanceof Float64Array) {
      if (input.length && typeof input[0] === 'object') {
        for (var k = 0; k < input.length; k++) {
          var e = input[k] || {};
          if (+e.n <= nMax) {
            var v = ('c' in e) ? e.c : ('coeff' in e) ? e.coeff : ('value' in e) ? e.value : e.signedCoeff;
            _putCoeff(out, +e.n, +e.m, v);
          }
        }
      } else {
        var idx = 0;
        for (var nn = 0; nn <= nMax; nn++) {
          for (var mm = -nn; mm <= nn; mm += 2) {
            _putCoeff(out, nn, mm, input[idx++] || 0);
          }
        }
      }
      return out;
    }

    // Dict keys: "n:m", "n,m", "Z_n_m".
    if (typeof input === 'object') {
      Object.keys(input).forEach(function (key) {
        var p = _parseModeKey(key);
        if (p && p.n <= nMax) _putCoeff(out, p.n, p.m, input[key]);
      });
    }
    return out;
  }

  function _zernikeOSA(n, m, rho, theta) {
    var fn = (root && typeof root.zernikeOSA === 'function') ? root.zernikeOSA : null;
    if (fn) return fn(n, m, rho, theta);
    var ma = Math.abs(m);
    if (ma > n || ((n - ma) & 1)) return 0;
    var sum = 0;
    var kMax = (n - ma) / 2;
    function fact(a) { var v = 1; for (var i = 2; i <= a; i++) v *= i; return v; }
    for (var k = 0; k <= kMax; k++) {
      var sign = (k & 1) ? -1 : 1;
      sum += sign * fact(n - k) / (fact(k) * fact((n + ma) / 2 - k) * fact((n - ma) / 2 - k)) * Math.pow(rho, n - 2*k);
    }
    var norm = (m === 0) ? Math.sqrt(n + 1) : Math.sqrt(2 * (n + 1));
    if (m > 0) return norm * sum * Math.cos(m * theta);
    if (m < 0) return norm * sum * Math.sin(ma * theta);
    return norm * sum;
  }

  function _gridRadius(grid) {
    if (grid && Number.isFinite(+grid.R_mm) && +grid.R_mm > 0) return +grid.R_mm;
    var maxR2 = 0;
    if (!grid || !grid.X || !grid.Y) return 1;
    for (var i = 0; i < grid.X.length; i++) {
      if (grid.mask && !grid.mask[i]) continue;
      var r2 = grid.X[i]*grid.X[i] + grid.Y[i]*grid.Y[i];
      if (r2 > maxR2) maxR2 = r2;
    }
    return Math.sqrt(maxR2) || 1;
  }

  function fitZernikeCoefficientsFromOPD(opd, grid, opts) {
    opts = opts || {};
    var nMax = Number.isFinite(+opts.nMax) ? Math.floor(+opts.nMax) : 6;
    if (!opd || !grid || !grid.X || !grid.Y) return { ok: false, reason: 'missing_opd_or_grid' };
    var R = _gridRadius(grid);
    var modeList = [];
    for (var n = 0; n <= nMax; n++) for (var m = -n; m <= n; m += 2) modeList.push({ n: n, m: m });
    var fitter = (root && typeof root.fitZernikeModesOnOPD === 'function') ? root.fitZernikeModesOnOPD : null;
    if (fitter) {
      var fit = fitter(opd, grid.X, grid.Y, grid.mask, opd.length, R, modeList);
      if (fit && fit.ok) return { ok: true, coeffs: normalizeZernikeCoefficients(fit, { nMax: nMax }), fit: fit, modeList: modeList, pupilRadius_mm: R };
    }
    // Small internal normal-equation fitter for standalone/node tests.
    var M = modeList.length;
    var A = new Float64Array(M * M);
    var b = new Float64Array(M);
    var nPts = 0;
    for (var i = 0; i < opd.length; i++) {
      if (grid.mask && !grid.mask[i]) continue;
      var w = opd[i];
      if (!Number.isFinite(w)) continue;
      var x = grid.X[i] / R, y = grid.Y[i] / R;
      var rho = Math.hypot(x, y); if (rho > 1.000001) continue;
      var th = Math.atan2(y, x);
      var vals = new Float64Array(M);
      for (var a = 0; a < M; a++) vals[a] = _zernikeOSA(modeList[a].n, modeList[a].m, rho, th);
      for (var r = 0; r < M; r++) {
        b[r] += vals[r] * w;
        for (var c = 0; c < M; c++) A[r*M+c] += vals[r] * vals[c];
      }
      nPts++;
    }
    if (nPts < M) return { ok: false, reason: 'too_few_points', nPts: nPts };
    var solve = (root && typeof root.solveLinearSystemGeneral === 'function') ? root.solveLinearSystemGeneral : _solveLinearSystem;
    var coeff = solve(A, b, M);
    if (!coeff) return { ok: false, reason: 'singular_fit' };
    var out = {};
    for (var j = 0; j < M; j++) out[_modeKey(modeList[j].n, modeList[j].m)] = coeff[j];
    return { ok: true, coeffs: out, modeList: modeList, nPts: nPts, pupilRadius_mm: R };
  }

  function _solveLinearSystem(A, b, n) {
    var M = [];
    for (var r = 0; r < n; r++) {
      M[r] = new Float64Array(n + 1);
      for (var c = 0; c < n; c++) M[r][c] = A[r*n+c];
      M[r][n] = b[r];
    }
    for (var col = 0; col < n; col++) {
      var piv = col;
      for (var rr = col + 1; rr < n; rr++) if (Math.abs(M[rr][col]) > Math.abs(M[piv][col])) piv = rr;
      if (Math.abs(M[piv][col]) < 1e-12) return null;
      if (piv !== col) { var tmp = M[col]; M[col] = M[piv]; M[piv] = tmp; }
      for (var r2 = col + 1; r2 < n; r2++) {
        var f = M[r2][col] / M[col][col];
        for (var c2 = col; c2 <= n; c2++) M[r2][c2] -= f * M[col][c2];
      }
    }
    var x = new Float64Array(n);
    for (var r3 = n - 1; r3 >= 0; r3--) {
      var s = M[r3][n];
      for (var c3 = r3 + 1; c3 < n; c3++) s -= M[r3][c3] * x[c3];
      x[r3] = s / M[r3][r3];
    }
    return x;
  }

  function buildOPDFromModes(coeffs, grid, modes) {
    if (!coeffs || !grid || !grid.X || !grid.Y) return null;
    var R = _gridRadius(grid);
    var N = grid.X.length;
    var out = new Float64Array(N);
    for (var i = 0; i < N; i++) {
      if (grid.mask && !grid.mask[i]) { out[i] = NaN; continue; }
      var x = grid.X[i] / R, y = grid.Y[i] / R;
      var rho = Math.hypot(x, y);
      if (rho > 1.000001) { out[i] = NaN; continue; }
      var theta = Math.atan2(y, x);
      var v = 0;
      for (var k = 0; k < modes.length; k++) {
        var md = modes[k];
        v += (+coeffs[_modeKey(md.n, md.m)] || 0) * _zernikeOSA(md.n, md.m, rho, theta);
      }
      out[i] = v;
    }
    return out;
  }

  function subtractModesFromOPD(opd, coeffs, grid, modes) {
    var sub = buildOPDFromModes(coeffs, grid, modes);
    if (!sub) return null;
    var out = new Float64Array(opd.length);
    for (var i = 0; i < opd.length; i++) {
      var a = opd[i], b = sub[i];
      out[i] = (Number.isFinite(a) && Number.isFinite(b)) ? (a - b) : NaN;
    }
    return out;
  }

  function _defaultGroups(nMax) {
    var groups = [
      { id: 'primary_astig_Z2', label: 'Primary regular astigmatism Z(2,±2)', modes: [{n:2,m:-2},{n:2,m:2}], clinicalClass: 'regular_astigmatism' },
      { id: 'secondary_astig_Z4', label: 'Secondary astigmatism Z(4,±2)', modes: [{n:4,m:-2},{n:4,m:2}], clinicalClass: 'higher_order_astigmatism' },
      { id: 'coma_Z3', label: 'Coma Z(3,±1)', modes: [{n:3,m:-1},{n:3,m:1}], clinicalClass: 'asymmetric_HOA_indirect' },
      { id: 'trefoil_Z3', label: 'Trefoil Z(3,±3)', modes: [{n:3,m:-3},{n:3,m:3}], clinicalClass: 'HOA_indirect' },
      { id: 'spherical_Z4', label: 'Spherical aberration Z(4,0)', modes: [{n:4,m:0}], clinicalClass: 'HOA_indirect' },
      { id: 'quadrafoil_Z4', label: 'Quadrafoil Z(4,±4)', modes: [{n:4,m:-4},{n:4,m:4}], clinicalClass: 'HOA_indirect' }
    ];
    if (nMax >= 5) {
      groups.push({ id: 'secondary_coma_Z5', label: 'Secondary coma Z(5,±1)', modes: [{n:5,m:-1},{n:5,m:1}], clinicalClass: 'HOA_indirect' });
      groups.push({ id: 'secondary_trefoil_Z5', label: 'Secondary trefoil Z(5,±3)', modes: [{n:5,m:-3},{n:5,m:3}], clinicalClass: 'HOA_indirect' });
    }
    if (nMax >= 6) {
      groups.push({ id: 'tertiary_astig_Z6', label: 'Tertiary astigmatism Z(6,±2)', modes: [{n:6,m:-2},{n:6,m:2}], clinicalClass: 'higher_order_astigmatism' });
      groups.push({ id: 'secondary_spherical_Z6', label: 'Secondary spherical Z(6,0)', modes: [{n:6,m:0}], clinicalClass: 'HOA_indirect' });
    }
    return groups;
  }

  function _normaliseGroups(groups, nMax) {
    if (!groups || !groups.length) return _defaultGroups(nMax);
    return groups.map(function (g, idx) {
      if (!g) return null;
      if (g.n != null && g.m != null) return { id: 'Z_' + g.n + '_' + g.m, label: 'Z(' + g.n + ',' + g.m + ')', modes: [{ n:+g.n, m:+g.m }] };
      if (typeof g === 'string') {
        var p = _parseModeKey(g);
        if (p) return { id: 'Z_' + p.n + '_' + p.m, label: 'Z(' + p.n + ',' + p.m + ')', modes: [p] };
      }
      var modes = [];
      if (g.modes && g.modes.length) {
        for (var i = 0; i < g.modes.length; i++) {
          var pm = _parseModeKey(g.modes[i]);
          if (pm) modes.push(pm);
        }
      }
      return { id: g.id || ('group_' + idx), label: g.label || g.id || ('Group ' + idx), modes: modes, clinicalClass: g.clinicalClass || null };
    }).filter(function (g) { return g && g.modes && g.modes.length; });
  }

  function _estimateCylinderFromOPD(opd, grid, opts) {
    opts = opts || {};
    var to = (root && root.toricOptimizer) || null;
    if (to && typeof to.estimatePositiveCylinderFromOPD === 'function') {
      var est = to.estimatePositiveCylinderFromOPD(opd, grid, { alreadyStripped: !!opts.alreadyStripped, astigFitMaxOrder: opts.astigFitMaxOrder || 4 });
      if (est && est.ok) return est;
    }
    // fallback: fit coefficients then use convention opposite vector.
    var fit = fitZernikeCoefficientsFromOPD(opd, grid, { nMax: 4 });
    if (!fit.ok) return { ok: false, reason: fit.reason };
    var R = _gridRadius(grid);
    var c3 = fit.coeffs['2:-2'] || 0;
    var c5 = fit.coeffs['2:2'] || 0;
    var mag = Math.hypot(c3, c5);
    var cyl = 4 * SQRT6 * mag / (R * R);
    var axis = mag > 1e-12 ? _norm180(0.5 * Math.atan2(-c3, -c5) * RAD2DEG) : 0;
    return { ok: true, cyl_D: cyl, axis_positive_cylinder_deg: axis, axis_deg: axis, c3_um: c3, c5_um: c5, pupil_radius_mm: R };
  }

  function _estimateGroup(coeffs, group, grid, opts) {
    opts = opts || {};
    var opd = buildOPDFromModes(coeffs, grid, group.modes);
    if (!opd) return null;
    var est = _estimateCylinderFromOPD(opd, grid, opts);
    var magnification = Number.isFinite(+opts.cylinderMagnification) && +opts.cylinderMagnification > 0 ? +opts.cylinderMagnification : 1;
    var cylEffective = est && est.ok && Number.isFinite(+est.cyl_D) ? +est.cyl_D : 0;
    var axis = est && est.ok ? _norm180(est.axis_positive_cylinder_deg != null ? est.axis_positive_cylinder_deg : est.axis_deg) : 0;
    var cylIol = cylEffective * magnification;
    var vec = _vecFromCylAxis(cylIol, axis);
    var rms = 0;
    for (var i = 0; i < group.modes.length; i++) {
      var c = +coeffs[_modeKey(group.modes[i].n, group.modes[i].m)] || 0;
      rms += c*c;
    }
    return {
      id: group.id,
      label: group.label,
      modes: group.modes.slice(),
      clinicalClass: group.clinicalClass || null,
      coeff_rms_um: Math.sqrt(rms),
      cyl_effective_D: cylEffective,
      cyl_iol_D: cylIol,
      axis_deg: axis,
      vector: vec,
      directRegularCylinder: cylIol > 1e-6,
      estimate: est
    };
  }

  function _explanationQuality(vec, target) {
    var c = _cylAxisFromVec(vec);
    return {
      cyl_D: c.cyl_D,
      axis_deg: c.axis_deg,
      cylError_D: Math.abs(c.cyl_D - target.cyl_D),
      axisError_deg: c.cyl_D > 1e-9 && target.cyl_D > 1e-9 ? _axisDist(c.axis_deg, target.axis_deg) : 0,
      vectorError_D: _vecNorm(_vecSub(vec, target.vector))
    };
  }

  function _greedySubset(contributions, target, opts) {
    opts = opts || {};
    var maxTerms = Number.isFinite(+opts.maxTerms) ? Math.max(1, Math.floor(+opts.maxTerms)) : 5;
    var cylTol = Number.isFinite(+opts.cylTolerance_D) ? +opts.cylTolerance_D : 0.10;
    var axisTol = Number.isFinite(+opts.axisTolerance_deg) ? +opts.axisTolerance_deg : 5;
    var remaining = contributions.filter(function (c) { return c && c.directRegularCylinder && _vecNorm(c.vector) > 1e-9; });
    var picked = [];
    var sum = { x: 0, y: 0 };
    for (var iter = 0; iter < maxTerms && remaining.length; iter++) {
      var bestIdx = -1, bestScore = Infinity, bestSum = null;
      for (var i = 0; i < remaining.length; i++) {
        var cand = _vecAdd(sum, remaining[i].vector);
        var q = _explanationQuality(cand, target);
        var score = q.vectorError_D;
        if (score < bestScore) { bestScore = score; bestIdx = i; bestSum = cand; }
      }
      if (bestIdx < 0) break;
      var chosen = remaining.splice(bestIdx, 1)[0];
      picked.push(chosen);
      sum = bestSum;
      var qq = _explanationQuality(sum, target);
      if (qq.cylError_D <= cylTol && qq.axisError_deg <= axisTol) break;
    }
    var quality = _explanationQuality(sum, target);
    return { S: picked.map(function (p) { return p.id; }), groups: picked, vector: sum, quality: quality, cardinality: picked.length };
  }

  function explainAstigmatism(corneaOPD, zDecomposition, polarRes, opts) {
    opts = opts || {};
    var grid = opts.grid || (polarRes && polarRes.grid) || (opts.simContext && opts.simContext.grid);
    var nMax = Number.isFinite(+opts.nMax) ? Math.floor(+opts.nMax) : 6;
    var target = _targetFromResult(polarRes);
    if (!target) return { ok: false, reason: 'missing_target_cylinder_axis' };
    if (!grid && opts.simContext) grid = opts.simContext.grid;
    if (!grid || !grid.X || !grid.Y) return { ok: false, reason: 'missing_grid' };

    var coeffs = normalizeZernikeCoefficients(zDecomposition, { nMax: nMax });
    var fitInfo = null;
    if ((!coeffs || Object.keys(coeffs).length === 0) && corneaOPD) {
      fitInfo = fitZernikeCoefficientsFromOPD(corneaOPD, grid, { nMax: nMax });
      if (fitInfo && fitInfo.ok) coeffs = fitInfo.coeffs;
    }
    if (!coeffs || Object.keys(coeffs).length === 0) return { ok: false, reason: 'missing_zernike_coefficients' };

    var mag = opts.cylinderMagnification;
    if (!Number.isFinite(+mag) && polarRes && polarRes.beamMagnification) mag = polarRes.beamMagnification.cylinderMagnification;
    if (!Number.isFinite(+mag) && opts.simContext && opts.simContext.beamTransform) mag = opts.simContext.beamTransform.cylinderMagnification;
    mag = Number.isFinite(+mag) && +mag > 0 ? +mag : 1;

    var groups = _normaliseGroups(opts.groups, nMax);
    var contributions = [];
    for (var i = 0; i < groups.length; i++) {
      var c = _estimateGroup(coeffs, groups[i], grid, Object.assign({}, opts, { cylinderMagnification: mag }));
      if (!c) continue;
      c.targetProjection_D = target.cyl_D > 1e-9 ? _vecDot(c.vector, target.vector) / target.cyl_D : 0;
      c.vectorMagnitude_D = _vecNorm(c.vector);
      c.axisDeltaToTarget_deg = c.vectorMagnitude_D > 1e-9 ? _axisSignedDelta(c.axis_deg, target.axis_deg) : NaN;
      c.explainedFractionAlongTarget = target.cyl_D > 1e-9 ? c.targetProjection_D / target.cyl_D : 0;
      contributions.push(c);
    }
    contributions.sort(function (a, b) { return Math.abs(b.targetProjection_D) - Math.abs(a.targetProjection_D); });

    var directSum = { x: 0, y: 0 };
    for (var j = 0; j < contributions.length; j++) {
      if (contributions[j].directRegularCylinder) directSum = _vecAdd(directSum, contributions[j].vector);
    }
    var directQuality = _explanationQuality(directSum, target);
    var residualVec = _vecSub(target.vector, directSum);
    var residual = _cylAxisFromVec(residualVec);
    var greedy = _greedySubset(contributions, target, opts);

    var primary = null;
    for (var k = 0; k < contributions.length; k++) if (contributions[k].id === 'primary_astig_Z2') { primary = contributions[k]; break; }
    var primaryVec = primary ? primary.vector : { x: 0, y: 0 };
    var beyondPrimaryVec = _vecSub(target.vector, primaryVec);
    var beyondPrimary = _cylAxisFromVec(beyondPrimaryVec);

    var reading;
    var resFrac = target.cyl_D > 1e-9 ? residual.cyl_D / target.cyl_D : 0;
    if (target.cyl_D < 0.15) reading = 'No clinically meaningful toric cylinder to explain.';
    else if (directQuality.vectorError_D <= 0.15) reading = 'The optimum is almost entirely explained by regular astigmatic wavefront families |m|=2.';
    else if (resFrac > 0.35) reading = 'A substantial part of the selected cylinder is not explained by direct |m|=2 Zernike astigmatism; inspect numerical marginal analysis and irregular HOA coupling.';
    else reading = 'Most of the optimum is explained by regular astigmatic families, with a smaller residual likely due to HOA/metric coupling or Monte-Carlo robustness.';

    return {
      ok: true,
      algorithm: 'fast_direct_Zernike_astigmatic_vector_decomposition',
      limitation: 'Direct algebraic mode explains regular-cylinder projections. Non-|m|=2 modes require explainAstigmatismAsync()/optimizer replay to quantify indirect PSF-metric coupling.',
      target: target,
      cylinderMagnification: mag,
      coefficientSource: fitInfo && fitInfo.ok ? 'fit_from_corneaOPD' : 'provided_zernike_decomposition',
      contributions: contributions,
      directSum: Object.assign(_cylAxisFromVec(directSum), directQuality),
      residualUnexplained: residual,
      beyondPrimary: beyondPrimary,
      primaryAstigmatism: primary,
      greedySubset: greedy,
      clinicalReading: reading,
      diagnostics: {
        nGroups: contributions.length,
        nMax: nMax,
        pupilRadius_mm: _gridRadius(grid),
        directVectorError_D: directQuality.vectorError_D,
        directCylError_D: directQuality.cylError_D,
        directAxisError_deg: directQuality.axisError_deg,
        residualFractionOfTarget: resFrac
      }
    };
  }

  function _copyOptimizerOptions(base, corneaOPD) {
    var out = {};
    base = base || {};
    Object.keys(base).forEach(function (k) { out[k] = base[k]; });
    out.corneaOPD = corneaOPD;
    out.cornealOPD = corneaOPD;
    out.cornealOPD_um = corneaOPD;
    return out;
  }

  function _candidateVecFromRes(res) {
    if (!res || !res.ok || !res.best) return null;
    return { cyl_D: +res.best.cyl_D, axis_deg: _norm180(+res.best.axis_deg), vector: _vecFromCylAxis(+res.best.cyl_D, +res.best.axis_deg), result: res };
  }

  async function explainAstigmatismAsync(corneaOPD, zDecomposition, polarRes, opts) {
    opts = opts || {};
    var fast = explainAstigmatism(corneaOPD, zDecomposition, polarRes, opts);
    if (!fast.ok) return fast;
    var runOptimizer = opts.runOptimizer;
    if (!runOptimizer) {
      var to = (root && root.toricOptimizer) || null;
      if (to && typeof to.optimizeToricAsync === 'function') runOptimizer = function (o) { return to.optimizeToricAsync(o); };
      else if (to && typeof to.optimizeToric === 'function') runOptimizer = function (o) { return Promise.resolve(to.optimizeToric(o)); };
    }
    if (!runOptimizer || !corneaOPD) {
      fast.numerical = { ok: false, reason: 'optimizer_replay_not_available' };
      return fast;
    }
    var grid = opts.grid || (opts.simContext && opts.simContext.grid);
    var coeffs = normalizeZernikeCoefficients(zDecomposition, { nMax: opts.nMax || 6 });
    if (!coeffs || Object.keys(coeffs).length === 0) {
      var fit = fitZernikeCoefficientsFromOPD(corneaOPD, grid, { nMax: opts.nMax || 6 });
      if (fit && fit.ok) coeffs = fit.coeffs;
    }
    var baseOptions = opts.optimizerOptions || {};
    var target = fast.target;
    var marg = [];
    var groups = fast.contributions.map(function (c) { return { id: c.id, label: c.label, modes: c.modes, direct: c }; });
    var maxRuns = Number.isFinite(+opts.maxNumericalRuns) ? Math.max(0, Math.floor(+opts.maxNumericalRuns)) : groups.length;
    for (var i = 0; i < groups.length && i < maxRuns; i++) {
      var g = groups[i];
      var Wminus = subtractModesFromOPD(corneaOPD, coeffs, grid, g.modes);
      if (!Wminus) continue;
      var resMinus;
      try { resMinus = await runOptimizer(_copyOptimizerOptions(baseOptions, Wminus)); }
      catch (e) { marg.push({ id: g.id, label: g.label, ok: false, reason: e && e.message ? e.message : String(e) }); continue; }
      var minus = _candidateVecFromRes(resMinus);
      if (!minus) { marg.push({ id: g.id, label: g.label, ok: false, reason: resMinus && resMinus.reason || 'optimizer_failed' }); continue; }
      var delta = _vecSub(target.vector, minus.vector);
      var dc = _cylAxisFromVec(delta);
      marg.push({
        id: g.id,
        label: g.label,
        ok: true,
        removedModes: g.modes,
        full: { cyl_D: target.cyl_D, axis_deg: target.axis_deg },
        afterRemoval: { cyl_D: minus.cyl_D, axis_deg: minus.axis_deg },
        marginalVector: dc,
        marginalMagnitude_D: dc.cyl_D,
        axisShift_deg: _axisSignedDelta(minus.axis_deg, target.axis_deg),
        cylShift_D: minus.cyl_D - target.cyl_D,
        vectorDistance_D: _vecNorm(_vecSub(target.vector, minus.vector)),
        result: opts.keepResults ? resMinus : undefined
      });
    }
    marg.sort(function (a, b) { return (b.vectorDistance_D || 0) - (a.vectorDistance_D || 0); });
    fast.numerical = { ok: true, algorithm: 'leave_one_group_out_optimizer_replay', rows: marg, nRuns: marg.length };
    return fast;
  }



  // ────────────────────────────────────────────────────────────────────────
  // R51 — K2 / Zernike / vergence-map discrepancy explanation
  //
  // Clinical motivation
  // -------------------
  // K2 / steepest-K is a local or zonal curvature/vergence concept.  The
  // optimizer's analytical seed, by contrast, is a pupil-weighted Z(2,±2)
  // projection of the OPD, and the final toric power is chosen by a PSF/MTF
  // metric after adding the IOL wavefront.  These are not equivalent in
  // irregular corneas.  The helpers below provide a dioptric language that is
  // easier for clinicians: build a local vergence map V(x,y), fit its central
  // low-degree cylinder, fit rings, and compare those axes/magnitudes against
  // SimK and the IOL-plane optimum.
  // ────────────────────────────────────────────────────────────────────────

  function _firstFiniteValue(list) {
    for (var i = 0; i < list.length; i++) {
      var v = list[i];
      if (Number.isFinite(+v)) return +v;
    }
    return NaN;
  }

  function _axisVectorDistanceD(cylA, axisA, cylB, axisB) {
    if (!Number.isFinite(+cylA) || !Number.isFinite(+axisA)
        || !Number.isFinite(+cylB) || !Number.isFinite(+axisB)) return NaN;
    var a = 2 * _norm180(axisA) * DEG2RAD;
    var b = 2 * _norm180(axisB) * DEG2RAD;
    var ax = (+cylA) * Math.cos(a), ay = (+cylA) * Math.sin(a);
    var bx = (+cylB) * Math.cos(b), by = (+cylB) * Math.sin(b);
    return Math.hypot(ax - bx, ay - by);
  }

  function _dimsFromGrid(grid) {
    if (!grid || !grid.X || !grid.Y) return null;
    var n = grid.X.length;
    var nx = Number.isFinite(+grid.nx) ? Math.floor(+grid.nx)
           : (Number.isFinite(+grid.N) ? Math.floor(+grid.N) : Math.round(Math.sqrt(n)));
    var ny = Number.isFinite(+grid.ny) ? Math.floor(+grid.ny) : (nx > 0 ? Math.round(n / nx) : 0);
    if (nx <= 1 || ny <= 1 || nx * ny !== n) return null;
    return { nx: nx, ny: ny, n: n };
  }

  function _finiteAt(opd, grid, idx) {
    return idx >= 0 && idx < opd.length && Number.isFinite(opd[idx]) && (!grid.mask || !!grid.mask[idx]);
  }

  function _derivativeX(opd, grid, ix, iy, nx) {
    var i = iy * nx + ix;
    if (!_finiteAt(opd, grid, i)) return NaN;
    var il = (ix > 0) ? i - 1 : -1;
    var ir = (ix < nx - 1) ? i + 1 : -1;
    var x0 = grid.X[i];
    if (_finiteAt(opd, grid, il) && _finiteAt(opd, grid, ir)) {
      var dx = grid.X[ir] - grid.X[il];
      return dx ? (opd[ir] - opd[il]) / dx : NaN;
    }
    if (_finiteAt(opd, grid, ir)) {
      var dxr = grid.X[ir] - x0;
      return dxr ? (opd[ir] - opd[i]) / dxr : NaN;
    }
    if (_finiteAt(opd, grid, il)) {
      var dxl = x0 - grid.X[il];
      return dxl ? (opd[i] - opd[il]) / dxl : NaN;
    }
    return NaN;
  }

  function _derivativeY(opd, grid, ix, iy, nx, ny) {
    var i = iy * nx + ix;
    if (!_finiteAt(opd, grid, i)) return NaN;
    var iu = (iy > 0) ? i - nx : -1;
    var id = (iy < ny - 1) ? i + nx : -1;
    var y0 = grid.Y[i];
    if (_finiteAt(opd, grid, iu) && _finiteAt(opd, grid, id)) {
      var dy = grid.Y[id] - grid.Y[iu];
      return dy ? (opd[id] - opd[iu]) / dy : NaN;
    }
    if (_finiteAt(opd, grid, id)) {
      var dyr = grid.Y[id] - y0;
      return dyr ? (opd[id] - opd[i]) / dyr : NaN;
    }
    if (_finiteAt(opd, grid, iu)) {
      var dyl = y0 - grid.Y[iu];
      return dyl ? (opd[i] - opd[iu]) / dyl : NaN;
    }
    return NaN;
  }

  function buildVergenceMapFromOPD(opd_um, grid, opts) {
    opts = opts || {};
    if (!opd_um || !grid || !grid.X || !grid.Y) return { ok: false, reason: 'missing_opd_or_grid' };
    var dims = _dimsFromGrid(grid);
    if (!dims) return { ok: false, reason: 'grid_not_square_row_major' };
    var nx = dims.nx, ny = dims.ny, n = dims.n;
    var V = new Float64Array(n);
    var dWx = opts.returnSlopes ? new Float64Array(n) : null;
    var dWy = opts.returnSlopes ? new Float64Array(n) : null;
    var finite = 0, vMin = Infinity, vMax = -Infinity, vSum = 0, vSum2 = 0;
    for (var iy = 0; iy < ny; iy++) {
      for (var ix = 0; ix < nx; ix++) {
        var i = iy * nx + ix;
        if (!_finiteAt(opd_um, grid, i)) { V[i] = NaN; if (dWx) dWx[i] = dWy[i] = NaN; continue; }
        var gx = _derivativeX(opd_um, grid, ix, iy, nx);
        var gy = _derivativeY(opd_um, grid, ix, iy, nx, ny);
        if (dWx) { dWx[i] = gx; dWy[i] = gy; }
        if (!Number.isFinite(gx) || !Number.isFinite(gy)) { V[i] = NaN; continue; }
        var x = grid.X[i], y = grid.Y[i];
        var r2 = x*x + y*y;
        if (r2 < 1e-8) { V[i] = 0; continue; }
        // Tracey/Gatinel convention for local vergence in diopters:
        //     V = - dW/dρ / (ρ R²)
        // For a Cartesian OPD W(x,y) in µm and coordinates in mm this is
        // exactly V = -(W_x*x + W_y*y)/(x²+y²).  Since 1 µm/mm² = 1 D,
        // no extra 1000 factor is needed.
        var v = -(gx * x + gy * y) / r2;
        V[i] = Number.isFinite(v) ? v : NaN;
        if (Number.isFinite(V[i])) {
          finite++;
          vMin = Math.min(vMin, V[i]); vMax = Math.max(vMax, V[i]);
          vSum += V[i]; vSum2 += V[i] * V[i];
        }
      }
    }
    var mean = finite ? vSum / finite : NaN;
    var rms = finite ? Math.sqrt(Math.max(0, vSum2 / finite)) : NaN;
    return {
      ok: finite > 10,
      reason: finite > 10 ? null : 'too_few_finite_vergence_points',
      vergence_D: V,
      dWdx_um_per_mm: dWx,
      dWdy_um_per_mm: dWy,
      nx: nx,
      ny: ny,
      nFinite: finite,
      stats: { min_D: vMin, max_D: vMax, mean_D: mean, rms_D: rms },
      convention: 'Tracey/Gatinel radial vergence: V=-(dW/dρ)/(ρR²), OPD µm, coordinates mm'
    };
  }

  function fitVergenceAstigmatism(vergence_D, grid, opts) {
    opts = opts || {};
    if (!vergence_D || !grid || !grid.X || !grid.Y) return { ok: false, reason: 'missing_vergence_or_grid' };
    var R = _gridRadius(grid);
    var inner = Number.isFinite(+opts.innerRadius_mm) ? Math.max(0, +opts.innerRadius_mm) : 0;
    var outer = Number.isFinite(+opts.outerRadius_mm) ? Math.min(+opts.outerRadius_mm, R) : R;
    var sAA = 0, sAB = 0, sAC = 0, sBB = 0, sBC = 0, sCC = 0;
    var sYa = 0, sYb = 0, sYc = 0;
    var n = 0;
    var residStats = [];
    for (var i = 0; i < vergence_D.length; i++) {
      if (grid.mask && !grid.mask[i]) continue;
      var v = vergence_D[i]; if (!Number.isFinite(v)) continue;
      var x = grid.X[i], y = grid.Y[i];
      var r = Math.hypot(x, y);
      if (r < inner || r > outer || r < 1e-6) continue;
      var th = Math.atan2(y, x);
      var c2 = Math.cos(2*th), s2 = Math.sin(2*th);
      var w = 1;
      if (opts.weight === 'radius') w = Math.max(1e-6, r);
      sAA += w;      sAB += w*c2;      sAC += w*s2;
      sBB += w*c2*c2; sBC += w*c2*s2; sCC += w*s2*s2;
      sYa += w*v;    sYb += w*v*c2;    sYc += w*v*s2;
      n++;
    }
    if (n < 12) return { ok: false, reason: 'too_few_points', n: n, innerRadius_mm: inner, outerRadius_mm: outer };
    var A = new Float64Array([sAA,sAB,sAC, sAB,sBB,sBC, sAC,sBC,sCC]);
    var b = new Float64Array([sYa,sYb,sYc]);
    var coef = _solveLinearSystem(A, b, 3);
    if (!coef) return { ok: false, reason: 'singular_fit', n: n };
    var mean = coef[0], B = coef[1], C = coef[2];
    var amp = Math.hypot(B, C);
    var axis = amp > 1e-12 ? _norm180(0.5 * Math.atan2(C, B) * RAD2DEG) : 0;
    var cyl = 2 * amp;
    // Residual RMS in the same annulus/disk.
    var sse = 0, syy = 0, n2 = 0;
    var maxV = -Infinity, minV = Infinity, maxAxis = NaN, minAxis = NaN;
    for (var j = 0; j < vergence_D.length; j++) {
      if (grid.mask && !grid.mask[j]) continue;
      var vv = vergence_D[j]; if (!Number.isFinite(vv)) continue;
      var xx = grid.X[j], yy = grid.Y[j];
      var rr = Math.hypot(xx, yy);
      if (rr < inner || rr > outer || rr < 1e-6) continue;
      var tt = Math.atan2(yy, xx);
      var pred = mean + B*Math.cos(2*tt) + C*Math.sin(2*tt);
      var e = vv - pred;
      sse += e*e; syy += (vv - mean)*(vv - mean); n2++;
      if (vv > maxV) { maxV = vv; maxAxis = _norm180(tt * RAD2DEG); }
      if (vv < minV) { minV = vv; minAxis = _norm180(tt * RAD2DEG); }
    }
    var residRms = n2 ? Math.sqrt(sse/n2) : NaN;
    var totalRms = n2 ? Math.sqrt(syy/n2) : NaN;
    return {
      ok: true,
      method: 'vergence_double_angle_fit',
      innerRadius_mm: inner,
      outerRadius_mm: outer,
      n: n,
      mean_D: mean,
      B_cos2_D: B,
      C_sin2_D: C,
      cyl_D: cyl,
      axis_K2_deg: axis,
      axis_steep_deg: axis,
      regularAmplitude_D: amp,
      residualRMS_D: residRms,
      totalRMS_D: totalRms,
      regularityIndex: Number.isFinite(totalRms) && totalRms > 1e-9 ? Math.min(1, amp / totalRms) : NaN,
      maxVergence_D: maxV,
      maxVergenceAxis_deg: maxAxis,
      minVergence_D: minV,
      minVergenceAxis_deg: minAxis
    };
  }

  function analyzeVergenceAxes(opd_um, grid, opts) {
    opts = opts || {};
    var vm = buildVergenceMapFromOPD(opd_um, grid, opts);
    if (!vm.ok) return vm;
    var R = _gridRadius(grid);
    var centralRadius = Number.isFinite(+opts.vlFitRadius_mm) ? +opts.vlFitRadius_mm : Math.min(0.60, 0.30 * R);
    var rings = opts.rings_mm || [1.0, 1.5, 2.0, 3.0];
    var outRings = [];
    for (var i = 0; i < rings.length; i++) {
      var rr = +rings[i];
      if (!Number.isFinite(rr) || rr <= 0 || rr >= R*0.98) continue;
      var tol = Number.isFinite(+opts.ringHalfWidth_mm) ? +opts.ringHalfWidth_mm : Math.max(0.08, R / 80);
      var fr = fitVergenceAstigmatism(vm.vergence_D, grid, { innerRadius_mm: Math.max(0, rr - tol), outerRadius_mm: rr + tol, weight: 'radius' });
      if (fr && fr.ok) { fr.radius_mm = rr; fr.halfWidth_mm = tol; outRings.push(fr); }
    }
    var central = fitVergenceAstigmatism(vm.vergence_D, grid, { innerRadius_mm: 0.05, outerRadius_mm: centralRadius });
    var full = fitVergenceAstigmatism(vm.vergence_D, grid, { innerRadius_mm: 0.05, outerRadius_mm: R*0.98 });
    return {
      ok: true,
      algorithm: 'tracey_style_total_vergence_axis_analysis',
      sourcePlane: opts.sourcePlane || 'unknown',
      vergence: vm,
      centralVL: central,
      rings: outRings,
      fullPupil: full,
      pupilRadius_mm: R,
      clinicalNote: 'K2/topographic steep axis is a zonal/local vergence concept; Z₂±² is a pupil-weighted wavefront projection. Divergence is expected in irregular corneas.'
    };
  }



  // ────────────────────────────────────────────────────────────────────────
  // R52 — meridional deformation explainer
  //
  // R51 established that K2, Z₂±² and the toric optimum can diverge.  R52
  // explains the *shape* behind that divergence in dioptric language:
  //   - where the steepest and flattest meridians/hemimeridians are;
  //   - whether they remain orthogonal;
  //   - which angular harmonics (n=1,3,4,5,6...) deform the profile away from
  //     a pure n=2 cylinder;
  //   - how these axes compare with SimK, Z₂±² and the IOL optimum.
  //
  // This is deliberately based on the same Tracey-style vergence map used by
  // the K2 discrepancy module, because clinicians understand the result in D.
  // ────────────────────────────────────────────────────────────────────────

  function _gridBilinear(data, grid, xq, yq) {
    var dims = _dimsFromGrid(grid);
    if (!dims || !data) return NaN;
    var nx = dims.nx, ny = dims.ny;
    var x0 = grid.X[0], x1 = grid.X[nx - 1];
    var y0 = grid.Y[0], y1 = grid.Y[(ny - 1) * nx];
    var dx = (x1 - x0) / (nx - 1);
    var dy = (y1 - y0) / (ny - 1);
    if (!dx || !dy) return NaN;
    var fx = (xq - x0) / dx;
    var fy = (yq - y0) / dy;
    if (fx < -1e-9 || fy < -1e-9 || fx > nx - 1 + 1e-9 || fy > ny - 1 + 1e-9) return NaN;
    var ix = Math.floor(Math.max(0, Math.min(nx - 2, fx)));
    var iy = Math.floor(Math.max(0, Math.min(ny - 2, fy)));
    var tx = Math.max(0, Math.min(1, fx - ix));
    var ty = Math.max(0, Math.min(1, fy - iy));
    var i00 = iy * nx + ix;
    var i10 = i00 + 1;
    var i01 = i00 + nx;
    var i11 = i01 + 1;
    var v00 = data[i00], v10 = data[i10], v01 = data[i01], v11 = data[i11];
    if (!Number.isFinite(v00) || !Number.isFinite(v10) || !Number.isFinite(v01) || !Number.isFinite(v11)) return NaN;
    if (grid.mask && (!grid.mask[i00] || !grid.mask[i10] || !grid.mask[i01] || !grid.mask[i11])) return NaN;
    return (1 - tx) * (1 - ty) * v00 + tx * (1 - ty) * v10 + (1 - tx) * ty * v01 + tx * ty * v11;
  }

  function _sampleAngularVergenceProfile(vergence_D, grid, opts) {
    opts = opts || {};
    if (!vergence_D || !grid || !grid.X || !grid.Y) return { ok: false, reason: 'missing_vergence_or_grid' };
    var R = _gridRadius(grid);
    var nAngles = Number.isFinite(+opts.nAngles) ? Math.max(72, Math.floor(+opts.nAngles)) : 360;
    var radius = Number.isFinite(+opts.radius_mm) ? +opts.radius_mm : Math.min(1.5, 0.55 * R);
    radius = Math.max(0.10, Math.min(radius, 0.98 * R));
    var halfWidth = Number.isFinite(+opts.halfWidth_mm) ? Math.max(0.001, +opts.halfWidth_mm) : Math.max(0.12, R / 50);
    var radialSamples = Number.isFinite(+opts.radialSamples) ? Math.max(1, Math.floor(+opts.radialSamples)) : 7;
    var minR = Math.max(0.05, radius - halfWidth);
    var maxR = Math.min(0.98 * R, radius + halfWidth);
    if (maxR <= minR) { minR = Math.max(0.05, radius); maxR = Math.min(0.98 * R, radius + 0.01); }
    var values = new Float64Array(nAngles);
    var nPerAngle = new Uint16Array(nAngles);
    for (var ia = 0; ia < nAngles; ia++) {
      var th = 2 * Math.PI * ia / nAngles;
      var c = Math.cos(th), s = Math.sin(th);
      var sum = 0, sw = 0;
      for (var ir = 0; ir < radialSamples; ir++) {
        var t = radialSamples === 1 ? 0.5 : ir / (radialSamples - 1);
        var rr = minR + (maxR - minR) * t;
        var v = _gridBilinear(vergence_D, grid, rr * c, rr * s);
        if (!Number.isFinite(v)) continue;
        var w = opts.weight === 'radius' ? rr : 1;
        sum += w * v; sw += w; nPerAngle[ia]++;
      }
      values[ia] = sw > 0 ? sum / sw : NaN;
    }
    var nFinite = 0;
    for (var i = 0; i < nAngles; i++) if (Number.isFinite(values[i])) nFinite++;
    return {
      ok: nFinite >= Math.max(24, nAngles * 0.50),
      reason: nFinite >= Math.max(24, nAngles * 0.50) ? null : 'too_few_finite_angles',
      values_D: values,
      nPerAngle: nPerAngle,
      nAngles: nAngles,
      radius_mm: radius,
      innerRadius_mm: minR,
      outerRadius_mm: maxR,
      halfWidth_mm: halfWidth,
      nFinite: nFinite
    };
  }

  function _fitAngularFourier(profile, maxHarmonic) {
    maxHarmonic = Number.isFinite(+maxHarmonic) ? Math.max(1, Math.floor(+maxHarmonic)) : 8;
    if (!profile || !profile.values_D) return { ok: false, reason: 'missing_profile' };
    var vals = profile.values_D;
    var N = profile.nAngles || vals.length;
    var M = 1 + 2 * maxHarmonic;
    var A = new Float64Array(M * M);
    var b = new Float64Array(M);
    var n = 0;
    for (var i = 0; i < N; i++) {
      var y = vals[i];
      if (!Number.isFinite(y)) continue;
      var th = 2 * Math.PI * i / N;
      var row = new Float64Array(M);
      row[0] = 1;
      for (var h = 1; h <= maxHarmonic; h++) {
        row[2*h - 1] = Math.cos(h * th);
        row[2*h] = Math.sin(h * th);
      }
      for (var r = 0; r < M; r++) {
        b[r] += row[r] * y;
        for (var c = 0; c < M; c++) A[r*M+c] += row[r] * row[c];
      }
      n++;
    }
    if (n < M + 4) return { ok: false, reason: 'too_few_points', n: n, M: M };
    var coef = _solveLinearSystem(A, b, M);
    if (!coef) return { ok: false, reason: 'singular_fit', n: n };
    var harmonics = [];
    var sse = 0, syy = 0, mean = coef[0], n2 = 0;
    for (var hh = 1; hh <= maxHarmonic; hh++) {
      var a = coef[2*hh - 1], bb = coef[2*hh];
      harmonics.push({ n: hh, cos_D: a, sin_D: bb, amplitude_D: Math.hypot(a, bb), phase_deg: _norm180(Math.atan2(bb, a) * RAD2DEG / Math.max(1, hh)) });
    }
    for (var j = 0; j < N; j++) {
      var yy = vals[j]; if (!Number.isFinite(yy)) continue;
      var thj = 2 * Math.PI * j / N;
      var pred = _evalAngularFourier(coef, maxHarmonic, thj, null);
      var e = yy - pred;
      sse += e*e; syy += (yy - mean) * (yy - mean); n2++;
    }
    return { ok: true, maxHarmonic: maxHarmonic, coeffs: coef, mean_D: mean, harmonics: harmonics, n: n, residualRMS_D: n2 ? Math.sqrt(sse/n2) : NaN, totalRMS_D: n2 ? Math.sqrt(syy/n2) : NaN };
  }

  function _evalAngularFourier(coeffs, maxHarmonic, thetaRad, includeSet) {
    var v = coeffs[0] || 0;
    for (var h = 1; h <= maxHarmonic; h++) {
      if (includeSet && !includeSet[h]) continue;
      v += (coeffs[2*h - 1] || 0) * Math.cos(h * thetaRad) + (coeffs[2*h] || 0) * Math.sin(h * thetaRad);
    }
    return v;
  }

  function _profileExtremaFromEvaluator(evalFn, nSteps, halfTurnOnly) {
    nSteps = nSteps || 1440;
    var maxV = -Infinity, minV = Infinity, maxA = NaN, minA = NaN;
    var total = halfTurnOnly ? Math.PI : 2 * Math.PI;
    for (var i = 0; i < nSteps; i++) {
      var th = total * i / nSteps;
      var v = evalFn(th);
      if (!Number.isFinite(v)) continue;
      if (v > maxV) { maxV = v; maxA = _norm180(th * RAD2DEG); }
      if (v < minV) { minV = v; minA = _norm180(th * RAD2DEG); }
    }
    return { max_D: maxV, maxAxis_deg: maxA, min_D: minV, minAxis_deg: minA };
  }

  function _rawProfileExtrema(profile, halfTurnOnly) {
    var vals = profile && profile.values_D;
    if (!vals) return null;
    var N = vals.length;
    var n = halfTurnOnly ? Math.floor(N / 2) : N;
    var maxV = -Infinity, minV = Infinity, maxA = NaN, minA = NaN;
    for (var i = 0; i < n; i++) {
      var v = vals[i];
      if (!Number.isFinite(v)) continue;
      var period = Number.isFinite(+profile.period_deg) ? +profile.period_deg : 360;
      var ax = _norm180(period * i / N);
      if (v > maxV) { maxV = v; maxA = ax; }
      if (v < minV) { minV = v; minA = ax; }
    }
    return { max_D: maxV, maxAxis_deg: maxA, min_D: minV, minAxis_deg: minA };
  }

  function _oppositeAverageProfile(profile) {
    if (!profile || !profile.values_D) return null;
    var vals = profile.values_D;
    var N = vals.length;
    var H = Math.floor(N / 2);
    var out = new Float64Array(H);
    var nFinite = 0;
    for (var i = 0; i < H; i++) {
      var a = vals[i], b = vals[(i + H) % N];
      if (Number.isFinite(a) && Number.isFinite(b)) { out[i] = 0.5 * (a + b); nFinite++; }
      else if (Number.isFinite(a)) { out[i] = a; nFinite++; }
      else if (Number.isFinite(b)) { out[i] = b; nFinite++; }
      else out[i] = NaN;
    }
    return { ok: nFinite >= Math.max(12, H * 0.50), values_D: out, nAngles: H, period_deg: 180, radius_mm: profile.radius_mm, nFinite: nFinite };
  }

  function _oppositeAsymmetry(profile) {
    if (!profile || !profile.values_D) return null;
    var vals = profile.values_D, N = vals.length, H = Math.floor(N/2);
    var ss = 0, maxAbs = 0, maxAxis = NaN, n = 0;
    for (var i = 0; i < H; i++) {
      var a = vals[i], b = vals[(i + H) % N];
      if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
      var d = a - b;
      ss += d*d; n++;
      if (Math.abs(d) > maxAbs) { maxAbs = Math.abs(d); maxAxis = _norm180(360 * i / N); }
    }
    return { ok: n > 0, rmsDifference_D: n ? Math.sqrt(ss/n) : NaN, halfRms_D: n ? 0.5*Math.sqrt(ss/n) : NaN, maxDifference_D: maxAbs, maxDifferenceAxis_deg: maxAxis, nPairs: n };
  }

  function _harmonicByN(fit, n) {
    if (!fit || !fit.harmonics) return null;
    for (var i = 0; i < fit.harmonics.length; i++) if (fit.harmonics[i].n === n) return fit.harmonics[i];
    return null;
  }

  function _axisOfN2(fit) {
    var h2 = _harmonicByN(fit, 2);
    if (!h2) return null;
    return { cyl_D: 2 * h2.amplitude_D, axis_K2_deg: _norm180(0.5 * Math.atan2(h2.sin_D, h2.cos_D) * RAD2DEG), harmonic: h2 };
  }

  function _axisShiftCascade(fit) {
    if (!fit || !fit.ok) return { ok: false, reason: 'missing_fourier' };
    var maxH = fit.maxHarmonic;
    function ext(include) {
      return _profileExtremaFromEvaluator(function (th) { return _evalAngularFourier(fit.coeffs, maxH, th, include); }, 1440, true);
    }
    var sets = [
      { id: 'n2_only', label: 'pure n=2 regular cylinder', include: { 2: true } },
      { id: 'n2_n4', label: 'n=2 + n=4', include: { 2: true, 4: true } },
      { id: 'n2_n4_n6', label: 'n=2 + n=4 + n=6', include: { 2: true, 4: true, 6: true } }
    ];
    var all = { id: 'even_all', label: 'all even harmonics', include: {} };
    for (var h = 2; h <= maxH; h += 2) all.include[h] = true;
    sets.push(all);
    var rows = [];
    var prev = null;
    for (var i = 0; i < sets.length; i++) {
      var e = ext(sets[i].include);
      rows.push({ id: sets[i].id, label: sets[i].label, steepAxis_deg: e.maxAxis_deg, flatAxis_deg: e.minAxis_deg, axisShiftFromPrevious_deg: prev ? _axisSignedDelta(e.maxAxis_deg, prev.maxAxis_deg) : 0, cylLikeRange_D: e.max_D - e.min_D });
      prev = e;
    }
    return { ok: true, rows: rows };
  }

  function analyzeMeridionalDeformation(opd_um, grid, opts) {
    opts = opts || {};
    if (!opd_um || !grid) return { ok: false, reason: 'missing_opd_or_grid' };
    var vm = opts.vergenceMap && opts.vergenceMap.ok ? opts.vergenceMap : buildVergenceMapFromOPD(opd_um, grid, opts);
    if (!vm || !vm.ok) return { ok: false, reason: vm && vm.reason || 'vergence_map_failed', vergence: vm };
    var R = _gridRadius(grid);
    var radii = opts.radii_mm || [1.0, 1.5, 2.0, 3.0];
    var sections = [];
    var best = null;
    for (var ir = 0; ir < radii.length; ir++) {
      var rr = +radii[ir];
      if (!Number.isFinite(rr) || rr <= 0 || rr >= 0.98 * R) continue;
      var prof = _sampleAngularVergenceProfile(vm.vergence_D, grid, { radius_mm: rr, halfWidth_mm: opts.ringHalfWidth_mm, nAngles: opts.nAngles || 360, radialSamples: opts.radialSamples || 7, weight: 'radius' });
      if (!prof.ok) { sections.push({ ok: false, radius_mm: rr, reason: prof.reason }); continue; }
      var fit = _fitAngularFourier(prof, opts.maxHarmonic || 8);
      var avg = _oppositeAverageProfile(prof);
      var fitAvg = avg && avg.ok ? _fitAngularFourier(avg, opts.maxHarmonic || 8) : null;
      var rawHemi = _rawProfileExtrema(prof, false);
      var rawMer = avg && avg.ok ? _rawProfileExtrema(avg, false) : null;
      var n2 = _axisOfN2(fit);
      var n2Avg = _axisOfN2(fitAvg && fitAvg.ok ? fitAvg : fit);
      var opp = _oppositeAsymmetry(prof);
      var odd2 = 0, highEven2 = 0, h2amp = 0;
      if (fit && fit.ok) {
        for (var hidx = 0; hidx < fit.harmonics.length; hidx++) {
          var hrow = fit.harmonics[hidx];
          if (hrow.n === 2) h2amp = hrow.amplitude_D;
          else if (hrow.n % 2) odd2 += hrow.amplitude_D * hrow.amplitude_D;
          else highEven2 += hrow.amplitude_D * hrow.amplitude_D;
        }
      }
      var orthErr = rawMer && Number.isFinite(rawMer.maxAxis_deg) && Number.isFinite(rawMer.minAxis_deg)
        ? Math.abs(_axisDist(rawMer.minAxis_deg, _norm180(rawMer.maxAxis_deg + 90))) : NaN;
      var sec = {
        ok: true,
        radius_mm: rr,
        profile: opts.keepProfile ? prof : undefined,
        nFiniteAngles: prof.nFinite,
        rawHemimeridian: rawHemi,
        meridianOppositeAverage: rawMer,
        fourier: fit,
        n2Regular: n2,
        n2RegularOppositeAverage: n2Avg,
        oppositeAsymmetry: opp,
        orthogonalityBreak_deg: orthErr,
        steepAxisDriftFromN2_deg: (rawMer && n2) ? _axisSignedDelta(rawMer.maxAxis_deg, n2.axis_K2_deg) : NaN,
        flatAxisDriftFromOrthogonalN2_deg: (rawMer && n2) ? _axisSignedDelta(rawMer.minAxis_deg, _norm180(n2.axis_K2_deg + 90)) : NaN,
        oddHarmonicRMS_D: Math.sqrt(odd2),
        highEvenHarmonicRMS_D: Math.sqrt(highEven2),
        n2Amplitude_D: h2amp,
        deformationToN2Ratio: h2amp > 1e-9 ? Math.sqrt(odd2 + highEven2) / h2amp : NaN,
        cascade: fit && fit.ok ? _axisShiftCascade(fit) : null
      };
      sections.push(sec);
      if (!best || Math.abs(rr - 1.5) < Math.abs(best.radius_mm - 1.5)) best = sec;
    }
    var summary = null;
    if (best && best.ok) {
      var drivers = [];
      if (Number.isFinite(best.orthogonalityBreak_deg) && best.orthogonalityBreak_deg > 5) drivers.push('steep/flat meridians are not orthogonal on the vergence profile');
      if (best.oppositeAsymmetry && Number.isFinite(best.oppositeAsymmetry.halfRms_D) && best.oppositeAsymmetry.halfRms_D > 0.20) drivers.push('opposite hemimeridians are asymmetric, suggesting decentration/coma-like deformation');
      if (Number.isFinite(best.highEvenHarmonicRMS_D) && best.highEvenHarmonicRMS_D > 0.20) drivers.push('high even angular harmonics deform the steep/flat axes away from a pure cylinder');
      if (Number.isFinite(best.oddHarmonicRMS_D) && best.oddHarmonicRMS_D > 0.20) drivers.push('odd angular harmonics shift single hemimeridian maxima away from the regular meridian');
      summary = {
        referenceRadius_mm: best.radius_mm,
        steepAxis_deg: best.meridianOppositeAverage ? best.meridianOppositeAverage.maxAxis_deg : NaN,
        flatAxis_deg: best.meridianOppositeAverage ? best.meridianOppositeAverage.minAxis_deg : NaN,
        n2Axis_deg: best.n2Regular ? best.n2Regular.axis_K2_deg : NaN,
        orthogonalityBreak_deg: best.orthogonalityBreak_deg,
        steepAxisDriftFromN2_deg: best.steepAxisDriftFromN2_deg,
        hemiAsymmetryHalfRMS_D: best.oppositeAsymmetry ? best.oppositeAsymmetry.halfRms_D : NaN,
        deformationToN2Ratio: best.deformationToN2Ratio,
        drivers: drivers
      };
    }
    return {
      ok: sections.some(function (s) { return s.ok; }),
      algorithm: 'R52_meridional_vergence_deformation_analysis',
      sourcePlane: opts.sourcePlane || 'unknown',
      vergence: vm,
      sections: sections,
      summary: summary,
      clinicalNote: 'This module explains the deformation of the dioptric meridians themselves: non-orthogonality, hemimeridian asymmetry and angular harmonics beyond the n=2 cylinder.'
    };
  }

  function buildMeridionalDeformationHTML(md, opts) {
    opts = opts || {};
    if (!md || !md.ok) return '';
    function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
    function f(v, n) { return Number.isFinite(+v) ? (+v).toFixed(n == null ? 1 : n) : '—'; }
    var html = '';
    html += '<div class="toric-meridional-deformation" style="padding:10px 12px; background:#f0fdf4; border:1px solid #bbf7d0; border-left:4px solid #16a34a; border-radius:6px; margin:10px 0; font-size:0.82em; color:#14532d;">';
    html += '<div style="font-weight:800; color:#166534; margin-bottom:4px;">What deforms the steepest meridian? — dioptric meridian analysis</div>';
    if (md.summary) {
      html += '<div style="margin-bottom:6px;">At the reference ring <b>' + f(md.summary.referenceRadius_mm,1) + ' mm</b>: steep hemi/meridian ≈ <b>' + f(md.summary.steepAxis_deg,0) + '°</b>, flat ≈ <b>' + f(md.summary.flatAxis_deg,0) + '°</b>, n=2 axis ≈ <b>' + f(md.summary.n2Axis_deg,0) + '°</b>. Orthogonality error = <b>' + f(md.summary.orthogonalityBreak_deg,1) + '°</b>; steep-axis drift from n=2 = <b>' + f(md.summary.steepAxisDriftFromN2_deg,1) + '°</b>.</div>';
    }
    html += '<table style="width:100%; border-collapse:collapse; font-size:0.95em;"><thead><tr style="color:#166534;"><th style="text-align:left; border-bottom:1px solid #bbf7d0;">Ring</th><th style="text-align:right; border-bottom:1px solid #bbf7d0;">n=2 axis</th><th style="text-align:right; border-bottom:1px solid #bbf7d0;">steep / flat</th><th style="text-align:right; border-bottom:1px solid #bbf7d0;">orthog. error</th><th style="text-align:right; border-bottom:1px solid #bbf7d0;">hemi asym.</th><th style="text-align:right; border-bottom:1px solid #bbf7d0;">high-even / odd</th></tr></thead><tbody>';
    var rows = md.sections || [];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (!r || !r.ok) continue;
      html += '<tr><td>' + f(r.radius_mm,1) + ' mm</td>'
        + '<td style="text-align:right;">' + f(r.n2Regular && r.n2Regular.axis_K2_deg,0) + '°</td>'
        + '<td style="text-align:right;">' + f(r.meridianOppositeAverage && r.meridianOppositeAverage.maxAxis_deg,0) + '° / ' + f(r.meridianOppositeAverage && r.meridianOppositeAverage.minAxis_deg,0) + '°</td>'
        + '<td style="text-align:right;">' + f(r.orthogonalityBreak_deg,1) + '°</td>'
        + '<td style="text-align:right;">' + f(r.oppositeAsymmetry && r.oppositeAsymmetry.halfRms_D,2) + ' D</td>'
        + '<td style="text-align:right;">' + f(r.highEvenHarmonicRMS_D,2) + ' / ' + f(r.oddHarmonicRMS_D,2) + ' D</td></tr>';
    }
    html += '</tbody></table>';
    if (md.summary && md.summary.drivers && md.summary.drivers.length) {
      html += '<ul style="margin:7px 0 0 18px; padding:0; color:#14532d;">';
      for (var j = 0; j < md.summary.drivers.length; j++) html += '<li>' + esc(md.summary.drivers[j]) + '</li>';
      html += '</ul>';
    }
    html += '<div style="margin-top:6px; color:#166534; font-size:0.92em;">Interpretation: SimK/K2 may follow a local steep ridge or an annular maximum. Z₂±² follows the best pupil-weighted regular cylinder. Non-orthogonality and hemimeridian asymmetry quantify why the local steepest/least-steep directions no longer behave like a simple orthogonal cylinder.</div>';
    html += '</div>';
    return html;
  }

  function _readSimKFromBio(bio) {
    if (!bio) return null;
    var K1 = _firstFiniteValue([bio.K1_D, bio.K_flat_D, bio.simK_flat_D, bio.simKKf]);
    var K2 = _firstFiniteValue([bio.K2_D, bio.K_steep_D, bio.simK_steep_D, bio.simKKs]);
    var ax = _firstFiniteValue([bio.K2_axis_deg, bio.simK_steep_axis, bio.simKAxs, bio.axis_deg]);
    if (!Number.isFinite(K1) || !Number.isFinite(K2) || !Number.isFinite(ax)) return null;
    if (K2 < K1) { var t = K1; K1 = K2; K2 = t; ax = _norm180(ax + 90); }
    return {
      ok: true,
      K1_D: K1,
      K2_D: K2,
      cyl_D: Math.abs(K2 - K1),
      axis_K2_deg: _norm180(ax),
      source: bio._K_source || 'topographer_simK'
    };
  }

  function _readKmaxFromBio(bio) {
    if (!bio) return null;
    var Kmax = _firstFiniteValue([bio.KMax_D, bio.K_max_D, bio.KMaxFront_D, bio['K Max (Front)'], bio.kmax_D]);
    var x = _firstFiniteValue([bio.KMaxX_mm, bio.K_max_X_mm, bio.KMaxX, bio.kmaxX, bio.KMax_X]);
    var y = _firstFiniteValue([bio.KMaxY_mm, bio.K_max_Y_mm, bio.KMaxY, bio.kmaxY, bio.KMax_Y]);
    if (!Number.isFinite(Kmax)) return null;
    var axis = (Number.isFinite(x) && Number.isFinite(y) && Math.hypot(x,y) > 1e-6)
      ? _norm180(Math.atan2(y, x) * RAD2DEG) : NaN;
    return { ok: true, Kmax_D: Kmax, x_mm: x, y_mm: y, radialAxis_deg: axis, note: 'Kmax position is a cone/steepest-point direction, not a cylinder axis.' };
  }

  function explainK2Discrepancy(ctx) {
    ctx = ctx || {};
    var res = ctx.result || ctx.polarRes || null;
    var target = _targetFromResult(res);
    if (!target) return { ok: false, reason: 'missing_optimizer_target' };
    var bio = ctx.bio || (ctx.simContext && ctx.simContext.biometry) || null;
    var grid = ctx.grid || (ctx.simContext && ctx.simContext.grid) || null;
    var ratio = NaN;
    if (res && res.beamMagnification && Number.isFinite(+res.beamMagnification.cylinderMagnification)) ratio = +res.beamMagnification.cylinderMagnification;
    if (!Number.isFinite(ratio) && ctx.simContext && ctx.simContext.beamTransform && Number.isFinite(+ctx.simContext.beamTransform.cylinderMagnification)) ratio = +ctx.simContext.beamTransform.cylinderMagnification;
    if (!Number.isFinite(ratio) && res && res.propagation && Number.isFinite(+res.propagation.cylinderMagnification)) ratio = +res.propagation.cylinderMagnification;
    if (!Number.isFinite(ratio) || ratio <= 0) ratio = 1;

    var simK = _readSimKFromBio(bio);
    var corneaAstig = ctx.corneaAstig || (ctx.simContext && ctx.simContext.corneaAstig) || null;
    var z2 = null;
    if (corneaAstig && Number.isFinite(+corneaAstig.cyl_pupil_D) && Number.isFinite(+corneaAstig.axis_positive_cylinder_deg)) {
      z2 = { ok: true, cyl_corneal_D: Math.abs(+corneaAstig.cyl_pupil_D), axis_deg: _norm180(+corneaAstig.axis_positive_cylinder_deg), source: 'optimizer_Z2_seed' };
    } else if (ctx.corneaOPDInput && grid) {
      var est = _estimateCylinderFromOPD(ctx.corneaOPDInput, grid, { alreadyStripped: false, astigFitMaxOrder: 4 });
      if (est && est.ok) z2 = { ok: true, cyl_corneal_D: Math.abs(+est.cyl_D), axis_deg: _norm180(est.axis_positive_cylinder_deg || est.axis_deg), source: 'fit_from_corneaOPDInput' };
    }
    if (z2) {
      z2.cyl_iol_D = z2.cyl_corneal_D * ratio;
      z2.deltaToOptimum_vector_D = _axisVectorDistanceD(z2.cyl_iol_D, z2.axis_deg, target.cyl_D, target.axis_deg);
      z2.deltaToOptimum_cyl_D = target.cyl_D - z2.cyl_iol_D;
      z2.deltaToOptimum_axis_deg = _axisSignedDelta(target.axis_deg, z2.axis_deg);
    }
    if (simK) {
      simK.cyl_iol_D = simK.cyl_D * ratio;
      simK.deltaToOptimum_vector_D = _axisVectorDistanceD(simK.cyl_iol_D, simK.axis_K2_deg, target.cyl_D, target.axis_deg);
      simK.deltaToZ2_axis_deg = z2 ? _axisSignedDelta(z2.axis_deg, simK.axis_K2_deg) : NaN;
      simK.deltaToZ2_cyl_D = z2 ? (z2.cyl_corneal_D - simK.cyl_D) : NaN;
    }

    var sourceOPD = ctx.corneaOPDInput || (ctx.simContext && ctx.simContext.corneaOPDInput) || null;
    var sourcePlane = sourceOPD ? 'cornea_or_optimizer_input' : null;
    if (!sourceOPD && ctx.corneaOPDAtIOL) { sourceOPD = ctx.corneaOPDAtIOL; sourcePlane = 'iol_plane'; }
    var verg = (sourceOPD && grid) ? analyzeVergenceAxes(sourceOPD, grid, { sourcePlane: sourcePlane, rings_mm: ctx.vergenceRings_mm || [1.0,1.5,2.0,3.0] }) : { ok: false, reason: 'missing_opd_for_vergence' };
    var deformation = (sourceOPD && grid) ? analyzeMeridionalDeformation(sourceOPD, grid, { sourcePlane: sourcePlane, radii_mm: ctx.vergenceRings_mm || [1.0,1.5,2.0,3.0], ringHalfWidth_mm: ctx.ringHalfWidth_mm, maxHarmonic: ctx.maxHarmonic || 8 }) : { ok: false, reason: 'missing_opd_for_meridional_deformation' };
    var kmax = _readKmaxFromBio(bio);

    // R57 — explicit K1/K2 ↔ optical regular-cylinder audit.
    // Handles both concordant cases (K1/K2 is a good clinical surrogate)
    // and discordant cases (the optical optimum follows Z₂±² / vergence).
    var bidirectionalK2 = null;
    var _bidiApi = (root && root.bidirectionalK2Explainer) || null;
    if (_bidiApi && typeof _bidiApi.analyze === 'function' && sourceOPD && grid) {
      try {
        bidirectionalK2 = _bidiApi.analyze({
          corneaOPD: sourceOPD,
          grid: grid,
          optimizerResult: res,
          bio: bio,
          simK: simK,
          corneaAstig: corneaAstig,
          z2PureCylinder: z2,
          simContext: ctx.simContext,
          cylinderMagnification: ratio,
          sourcePlane: sourcePlane,
          simKRingRadius_mm: ctx.simKRingRadius_mm || 1.5,
          referenceRing_mm: ctx.referenceRing_mm,
          nMax: ctx.nMax || 6,
          maxHarmonic: ctx.maxHarmonic || 8,
          ringHalfWidth_mm: ctx.ringHalfWidth_mm
        });
      } catch (_eBidi) {
        bidirectionalK2 = { ok: false, reason: _eBidi && _eBidi.message || String(_eBidi) };
      }
    }

    var interpretation = [];
    if (bidirectionalK2 && bidirectionalK2.ok && bidirectionalK2.clinicalConclusion) {
      interpretation.push(bidirectionalK2.clinicalConclusion);
      if (bidirectionalK2.reliability && bidirectionalK2.reliability.reason) interpretation.push(bidirectionalK2.reliability.reason);
    }
    if (simK && z2) {
      var ad = Math.abs(_axisSignedDelta(z2.axis_deg, simK.axis_K2_deg));
      if (ad > 7) interpretation.push('K2 axis and Z₂±² axis diverge: K2 is a local/zonal steep-meridian estimate, whereas Z₂±² is a pupil-weighted wavefront projection.');
      else interpretation.push('K2 axis and Z₂±² axis are close; the selected axis is likely driven mainly by regular second-degree astigmatism.');
      if (Math.abs(z2.cyl_corneal_D - simK.cyl_D) > 0.25) interpretation.push('Magnitude differs from simK: the regular OPD projection over the optimizer pupil is not the same as the topographic ring cylinder.');
    }
    if (z2 && Number.isFinite(z2.deltaToOptimum_vector_D) && z2.deltaToOptimum_vector_D > 0.25) {
      interpretation.push('The final IOL optimum differs from the pure Z₂±² prediction; this residual is where HOA coupling, IOL wavefront, metric ranking, and Monte-Carlo robustness can matter.');
    }
    if (verg && verg.ok && verg.rings && verg.rings.length) {
      var r15 = null;
      for (var i = 0; i < verg.rings.length; i++) if (Math.abs(verg.rings[i].radius_mm - 1.5) < 0.12) r15 = verg.rings[i];
      if (r15 && simK) {
        var vd = Math.abs(_axisSignedDelta(r15.axis_K2_deg, simK.axis_K2_deg));
        if (vd > 7) interpretation.push('The computed 1.5 mm vergence ring does not align with simK; inspect map orientation, topographer convention, and irregular local steepening.');
      }
    }
    if (deformation && deformation.ok && deformation.summary) {
      if (Number.isFinite(deformation.summary.orthogonalityBreak_deg) && Math.abs(deformation.summary.orthogonalityBreak_deg) > 5) {
        interpretation.push('The dioptric steep and flat meridians are no longer orthogonal; a single regular cylinder is therefore only a best-fit simplification.');
      }
      if (Number.isFinite(deformation.summary.hemiAsymmetryHalfRMS_D) && deformation.summary.hemiAsymmetryHalfRMS_D > 0.20) {
        interpretation.push('Opposite hemimeridians differ materially; this asymmetry can shift local K2/Kmax without shifting the integrated Z₂±² cylinder by the same amount.');
      }
    }
    if (kmax && Number.isFinite(kmax.radialAxis_deg)) interpretation.push('Kmax is reported as a steepest-point location; its radial direction may indicate cone decentration but should not be treated as a cylinder axis.');

    return {
      ok: true,
      algorithm: 'K1K2_Zernike_vergence_regular_component_explainer_R57',
      target: target,
      cylinderMagnification: ratio,
      simK: simK,
      z2PureCylinder: z2,
      vergenceAnalysis: verg,
      meridionalDeformation: deformation,
      bidirectionalK2: bidirectionalK2,
      Kmax: kmax,
      interpretation: interpretation,
      diagnostics: {
        sourcePlane: sourcePlane,
        vectorDistance_simK_to_optimum_D: simK ? simK.deltaToOptimum_vector_D : NaN,
        vectorDistance_Z2_to_optimum_D: z2 ? z2.deltaToOptimum_vector_D : NaN,
        axisDelta_K2_to_Z2_deg: (simK && z2) ? _axisSignedDelta(z2.axis_deg, simK.axis_K2_deg) : NaN
      }
    };
  }

  function buildK2DiscrepancyHTML(disc, opts) {
    opts = opts || {};
    if (!disc || !disc.ok) return '';
    function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
    function f(v, n) { return Number.isFinite(+v) ? (+v).toFixed(n == null ? 2 : n) : '—'; }
    var bidiSeverity = (disc.bidirectionalK2 && disc.bidirectionalK2.severity) || 'info';
    var boxBg = bidiSeverity === 'warning' ? '#fff7ed' : (bidiSeverity === 'caution' ? '#fefce8' : '#eff6ff');
    var boxBorder = bidiSeverity === 'warning' ? '#fed7aa' : (bidiSeverity === 'caution' ? '#fde68a' : '#bfdbfe');
    var boxLeft = bidiSeverity === 'warning' ? '#ea580c' : (bidiSeverity === 'caution' ? '#eab308' : '#2563eb');
    var boxText = bidiSeverity === 'warning' ? '#7c2d12' : (bidiSeverity === 'caution' ? '#713f12' : '#1e3a8a');
    var html = '';
    html += '<div class="toric-k2-discrepancy" style="padding:10px 12px; background:' + boxBg + '; border:1px solid ' + boxBorder + '; border-left:4px solid ' + boxLeft + '; border-radius:6px; margin:10px 0; font-size:0.82em; color:' + boxText + ';">';
    html += '<div style="font-weight:800; color:' + boxText + '; margin-bottom:4px;">K1/K2 versus optical regular cylinder — toric rationale</div>';
    html += '<div style="color:' + boxText + '; margin-bottom:6px;">Optimum IOL = <b>' + f(disc.target.cyl_D,2) + ' D @ ' + f(disc.target.axis_deg,0) + '°</b>. Cornea→IOL cylinder magnification = <b>' + f(disc.cylinderMagnification,3) + '</b>.</div>';
    var hasBidiClinical = !!(disc.bidirectionalK2 && disc.bidirectionalK2.ok && root && root.bidirectionalK2Explainer && typeof root.bidirectionalK2Explainer.buildClinicalHTML === 'function');
    if (!hasBidiClinical) {
    html += '<table style="width:100%; border-collapse:collapse; font-size:0.95em;"><thead><tr style="color:' + boxText + ';"><th style="text-align:left; border-bottom:1px solid ' + boxBorder + ';">Reference</th><th style="text-align:right; border-bottom:1px solid ' + boxBorder + ';">Corneal/effective cyl</th><th style="text-align:right; border-bottom:1px solid ' + boxBorder + ';">IOL-plane prediction</th><th style="text-align:right; border-bottom:1px solid ' + boxBorder + ';">Axis</th><th style="text-align:right; border-bottom:1px solid ' + boxBorder + ';">Vector Δ vs optimum</th></tr></thead><tbody>';
    if (disc.simK) {
      html += '<tr><td>Topographer K1/K2 / simK</td><td style="text-align:right;">' + f(disc.simK.cyl_D,2) + ' D</td><td style="text-align:right;">' + f(disc.simK.cyl_iol_D,2) + ' D</td><td style="text-align:right;">' + f(disc.simK.axis_K2_deg,0) + '°</td><td style="text-align:right;">' + f(disc.simK.deltaToOptimum_vector_D,2) + ' D</td></tr>';
    }
    if (disc.z2PureCylinder) {
      html += '<tr><td>Pure Z₂±² cylinder on optimizer pupil</td><td style="text-align:right;">' + f(disc.z2PureCylinder.cyl_corneal_D,2) + ' D</td><td style="text-align:right;">' + f(disc.z2PureCylinder.cyl_iol_D,2) + ' D</td><td style="text-align:right;">' + f(disc.z2PureCylinder.axis_deg,0) + '°</td><td style="text-align:right;">' + f(disc.z2PureCylinder.deltaToOptimum_vector_D,2) + ' D</td></tr>';
    }
    var va = disc.vergenceAnalysis;
    if (va && va.ok && va.centralVL && va.centralVL.ok) {
      html += '<tr><td>Tracey-style central vergence V<sub>L</sub></td><td style="text-align:right;">' + f(va.centralVL.cyl_D,2) + ' D</td><td style="text-align:right;">' + f(va.centralVL.cyl_D * disc.cylinderMagnification,2) + ' D</td><td style="text-align:right;">' + f(va.centralVL.axis_K2_deg,0) + '°</td><td style="text-align:right;">' + f(_axisVectorDistanceD(va.centralVL.cyl_D * disc.cylinderMagnification, va.centralVL.axis_K2_deg, disc.target.cyl_D, disc.target.axis_deg),2) + ' D</td></tr>';
    }
    if (va && va.ok && Array.isArray(va.rings)) {
      for (var i = 0; i < va.rings.length; i++) {
        var r = va.rings[i];
        if (!r || !r.ok) continue;
        html += '<tr><td>Vergence ring ' + f(r.radius_mm,1) + ' mm</td><td style="text-align:right;">' + f(r.cyl_D,2) + ' D</td><td style="text-align:right;">' + f(r.cyl_D * disc.cylinderMagnification,2) + ' D</td><td style="text-align:right;">' + f(r.axis_K2_deg,0) + '°</td><td style="text-align:right;">' + f(_axisVectorDistanceD(r.cyl_D * disc.cylinderMagnification, r.axis_K2_deg, disc.target.cyl_D, disc.target.axis_deg),2) + ' D</td></tr>';
      }
    }
    html += '</tbody></table>';
    }
    if (hasBidiClinical) {
      html += root.bidirectionalK2Explainer.buildClinicalHTML(disc.bidirectionalK2, opts);
    }
    if (disc.meridionalDeformation && disc.meridionalDeformation.ok) {
      html += buildMeridionalDeformationHTML(disc.meridionalDeformation, opts);
    }
    if (disc.Kmax) {
      html += '<div style="margin-top:6px; color:' + boxText + ';">Kmax = <b>' + f(disc.Kmax.Kmax_D,2) + ' D</b>';
      if (Number.isFinite(+disc.Kmax.x_mm) && Number.isFinite(+disc.Kmax.y_mm)) html += ' at (' + f(disc.Kmax.x_mm,2) + ', ' + f(disc.Kmax.y_mm,2) + ') mm, radial direction ' + f(disc.Kmax.radialAxis_deg,0) + '°';
      html += '. This is a steepest-point location, not a regular-cylinder axis.</div>';
    }
    if (disc.interpretation && disc.interpretation.length) {
      html += '<ul style="margin:7px 0 0 18px; padding:0; color:' + boxText + ';">';
      for (var j = 0; j < disc.interpretation.length; j++) html += '<li>' + esc(disc.interpretation[j]) + '</li>';
      html += '</ul>';
    }
    // R185 — clinical rule sentence condensed.
    html += '<div style="margin-top:6px; color:' + boxText + '; font-size:0.92em;">'
         + 'Clinical rule: K1/K2 is a good toric proxy when it matches Z₂±²/vergence; when not, the final cylinder should be justified by the propagated image-quality metric.</div>';
    html += '</div>';
    return html;
  }

  // R84 — Condensed clinician-facing rewrite. The previous version
  // dumped a 4-table technical breakdown; this version surfaces a short
  // 3-paragraph clinical narrative and tucks every table behind a
  // collapsed <details> so audit-grade detail remains one click away.
  function buildClinicalHTML(exp, opts) {
    opts = opts || {};
    if (!exp || !exp.ok) return '';
    function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
    var rows = exp.contributions.slice(0, Number.isFinite(+opts.maxRows) ? +opts.maxRows : 6);

    // ── Pull a few clinical numbers from the discrepancy block (if present) ──
    var disc      = exp.discrepancy || null;
    var k2Cyl     = disc && Number.isFinite(disc.k_cyl_D) ? disc.k_cyl_D : null;
    var k2Axis    = disc && Number.isFinite(disc.k_axis_deg) ? disc.k_axis_deg : null;
    var iolFromK  = disc && Number.isFinite(disc.iol_pred_from_K_D) ? disc.iol_pred_from_K_D : null;
    var dAxis     = disc && Number.isFinite(disc.axis_delta_deg) ? Math.abs(disc.axis_delta_deg) : null;
    var dVec      = disc && Number.isFinite(disc.vector_delta_D) ? disc.vector_delta_D : null;
    var concordant = disc && (disc.concordance === 'concordant' || disc.concordance === 'agreement'
                              || (dAxis != null && dAxis < 5 && dVec != null && dVec < 0.25));
    var significant = disc && (disc.concordance === 'discordant' || disc.concordance === 'significant'
                              || (dAxis != null && dAxis > 15) || (dVec != null && dVec > 1.0));

    // ── Verdict sentence (adapts to concordance level) ──
    var verdict;
    if (!disc) {
      verdict = 'On this eye no topographer K1/K2 reference is available; the recommendation is taken directly from the optical optimum.';
    } else if (concordant) {
      verdict = 'On this eye, K1/K2 and the optical optimum <b>agree closely</b>'
              + (dAxis != null ? ' (axis Δ &lt; ' + Math.max(5, Math.round(dAxis)) + '°)' : '')
              + ' &mdash; either reference would give the same toric. The optimum confirms the keratometric choice.';
    } else if (significant) {
      verdict = 'On this eye, K1/K2 and the optical optimum are <b>significantly discordant</b>'
              + (dAxis != null ? ' (axis Δ ≈ ' + dAxis.toFixed(0) + '°' : '')
              + (dVec != null ? ', vector Δ ≈ ' + dVec.toFixed(2) + ' D' : '')
              + (dAxis != null ? ')' : '')
              + '. The IOL should neutralise the pupil-weighted optical cylinder, not the keratometric ring &mdash; the optimum supersedes K1/K2 here.';
    } else {
      verdict = 'On this eye, K1/K2 and the optical optimum show a <b>mild discordance</b>'
              + (dAxis != null ? ' (axis Δ ≈ ' + dAxis.toFixed(0) + '°' : '')
              + (dVec != null ? ', vector Δ ≈ ' + dVec.toFixed(2) + ' D' : '')
              + (dAxis != null ? ')' : '')
              + '. The optical optimum is the more reliable target.';
    }

    // R185 — Condensed clinical headline.  The three paragraphs that
    // used to occupy this card are folded into one compact summary
    // plus a one-line K1/K2-vs-optimum row.  The technical breakdown
    // (Zernike decomposition, K1/K2 discrepancy, meridional analysis)
    // remains available in the collapsed <details> below.
    var html = '';
    html += '<div class="toric-mode-explanation" style="padding:12px 14px; background:#f8fafc; border:1px solid #cbd5e1; border-left:4px solid #0f766e; border-radius:6px; margin:10px 0; font-size:0.86em; color:#0f172a; line-height:1.55;">';
    html += '<div style="font-weight:700; color:#0f3460; margin-bottom:6px; font-size:1.02em;">'
         + '◆ Why this toric'
         + '</div>';

    html += '<p style="margin:0 0 6px 0;">'
         + 'K1/K2 describes a small keratometric ring; the IOL sees the <b>refracted beam over the whole pupil</b>, '
         + 'shifted by tilt, decentration and ELP. AIOLsci picks the (cyl, axis) pair that maximises predicted retinal '
         + 'image quality &mdash; using <i>cyl_IOL = Q &times; cyl_corneal</i> only as a seed, then ranking ~700 candidates '
         + 'on Strehl + MTFa + EE.'
         + '</p>';

    html += '<div style="margin:6px 0 0 0; padding:6px 10px; background:#ffffff; border:1px solid #e2e8f0; border-radius:4px; font-variant-numeric:tabular-nums;">';
    if (iolFromK != null && k2Axis != null) {
      html += '<div><b>K1/K2 alone:</b> '   + iolFromK.toFixed(2) + ' D @ ' + k2Axis.toFixed(0) + '°</div>';
    }
    html += '<div><b>Optical optimum:</b> ' + exp.target.cyl_D.toFixed(2) + ' D @ ' + exp.target.axis_deg.toFixed(0) + '°</div>';
    html += '<div style="margin-top:3px; color:#475569; font-size:0.92em;">' + verdict + '</div>';
    html += '</div>';

    // ── Detailed audit-grade tables, collapsed ──
    html += '<details style="margin-top:10px;">'
         +   '<summary style="font-weight:600; color:#0f3460; cursor:pointer; user-select:none; font-size:0.92em;">Detailed Zernike decomposition &amp; K1/K2 audit (technical)</summary>'
         +   '<div style="margin-top:8px; padding-top:6px; border-top:1px dashed #cbd5e1;">';

    // — Audit subsection: Zernike contributions table
    html +=     '<div style="font-weight:600; color:#475569; margin-bottom:4px;">Modal decomposition of the optimum</div>';
    html +=     '<div style="color:#64748b; margin-bottom:6px; font-size:0.92em;">'
         +       'Optimum = <b>' + exp.target.cyl_D.toFixed(2) + ' D @ ' + exp.target.axis_deg.toFixed(0) + '°</b>. '
         +       esc(exp.clinicalReading || '')
         +     '</div>';
    html +=     '<table style="width:100%; border-collapse:collapse; font-size:0.92em;"><thead>'
         +       '<tr style="color:#475569;">'
         +         '<th style="text-align:left; border-bottom:1px solid #e2e8f0;">Component</th>'
         +         '<th style="text-align:right; border-bottom:1px solid #e2e8f0;">Coeff RMS</th>'
         +         '<th style="text-align:right; border-bottom:1px solid #e2e8f0;">Direct cyl</th>'
         +         '<th style="text-align:right; border-bottom:1px solid #e2e8f0;">Axis</th>'
         +         '<th style="text-align:right; border-bottom:1px solid #e2e8f0;">Along optimum</th>'
         +       '</tr></thead><tbody>';
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      html +=   '<tr>'
           +     '<td style="padding:3px 0;">' + esc(r.label) + '</td>'
           +     '<td style="text-align:right;">' + r.coeff_rms_um.toFixed(3) + ' µm</td>'
           +     '<td style="text-align:right;">' + r.cyl_iol_D.toFixed(2) + ' D</td>'
           +     '<td style="text-align:right;">' + (r.vectorMagnitude_D > 1e-6 ? r.axis_deg.toFixed(0) + '°' : '—') + '</td>'
           +     '<td style="text-align:right;">' + (100 * r.explainedFractionAlongTarget).toFixed(0) + '%</td>'
           +   '</tr>';
    }
    html +=     '</tbody></table>';
    html +=     '<div style="margin-top:6px; color:#64748b; font-size:0.92em;">'
         +       'Direct |m|=2 sum: ' + exp.directSum.cyl_D.toFixed(2) + ' D @ ' + exp.directSum.axis_deg.toFixed(0) + '°; '
         +       'residual not directly explained by regular astigmatic families: ' + exp.residualUnexplained.cyl_D.toFixed(2) + ' D.'
         +     '</div>';

    // — Audit subsection: K1/K2 discrepancy + meridian analysis
    if (exp.discrepancy) {
      html += '<div style="margin-top:10px;">' + buildK2DiscrepancyHTML(exp.discrepancy, opts) + '</div>';
    }

    html +=   '</div>'
         + '</details>';

    html += '</div>';
    return html;
  }

  function selfTest() {
    var N = 81, R = 3.0, X = new Float64Array(N*N), Y = new Float64Array(N*N), mask = new Uint8Array(N*N);
    var k = 0;
    for (var iy = 0; iy < N; iy++) {
      var y = -R + 2*R*iy/(N-1);
      for (var ix = 0; ix < N; ix++) {
        var x = -R + 2*R*ix/(N-1);
        X[k] = x; Y[k] = y; mask[k] = (x*x + y*y <= R*R) ? 1 : 0; k++;
      }
    }
    var grid = { X: X, Y: Y, mask: mask, R_mm: R };
    var cyl = 2.0, axis = 90;
    var c = cyl * R*R/(4*SQRT6);
    var coeffs = { '2:-2': -c * Math.sin(2*axis*DEG2RAD), '2:2': -c * Math.cos(2*axis*DEG2RAD) };
    var opd = buildOPDFromModes(coeffs, grid, [{n:2,m:-2},{n:2,m:2}]);
    var res = { best: { cyl_D: cyl, axis_deg: axis }, beamMagnification: { cylinderMagnification: 1 } };
    var e = explainAstigmatism(opd, coeffs, res, { grid: grid, nMax: 6 });
    var pass = e.ok && e.primaryAstigmatism && Math.abs(e.primaryAstigmatism.cyl_iol_D - cyl) < 0.02 && _axisDist(e.primaryAstigmatism.axis_deg, axis) < 0.5;
    return { ok: pass, details: e };
  }

  var api = {
    normalizeZernikeCoefficients: normalizeZernikeCoefficients,
    fitZernikeCoefficientsFromOPD: fitZernikeCoefficientsFromOPD,
    buildOPDFromModes: buildOPDFromModes,
    subtractModesFromOPD: subtractModesFromOPD,
    explainAstigmatism: explainAstigmatism,
    explainAstigmatismAsync: explainAstigmatismAsync,
    buildVergenceMapFromOPD: buildVergenceMapFromOPD,
    fitVergenceAstigmatism: fitVergenceAstigmatism,
    analyzeVergenceAxes: analyzeVergenceAxes,
    analyzeMeridionalDeformation: analyzeMeridionalDeformation,
    buildMeridionalDeformationHTML: buildMeridionalDeformationHTML,
    explainK2Discrepancy: explainK2Discrepancy,
    buildK2DiscrepancyHTML: buildK2DiscrepancyHTML,
    buildClinicalHTML: buildClinicalHTML,
    selfTest: selfTest,
    _vecFromCylAxis: _vecFromCylAxis,
    _cylAxisFromVec: _cylAxisFromVec,
    _axisDist: _axisDist
  };

  if (root) root.astigmatismExplain = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;

})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
