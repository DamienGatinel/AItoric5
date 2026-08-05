// src/analysis/bidirectionalK2Explainer.js
//
// R57 (2026-05-25) — Clinical K1/K2 ↔ optical regular-cylinder + robustness audit.
//
// Purpose
// -------
// The Toric Optimizer already explains the optimum from the regular Zernike
// cylinder (Z2±2) and from Tracey-style vergence maps.  This add-on answers a
// clinician-facing question in both concordant and discordant cases:
//
//   "Do the usual topographer K1/K2 values agree with the optical regular
//    cylinder, and if not, is the difference large enough to justify using
//    the wavefront/image-quality optimum rather than the conventional K2
//    axis/magnitude?"
//
// It deliberately reports quantities in diopters and double-angle cylinder
// vectors.  Odd/angular HOA are allowed to move a *local hemimeridian peak*
// (Kmax-like or K2-like ridge) but are not silently converted into a regular
// toric cylinder.  That distinction is essential for clinician-facing output, because most routine toric workflows still start from K1/K2.

(function (root) {
  'use strict';

  var DEG2RAD = Math.PI / 180;
  var RAD2DEG = 180 / Math.PI;
  var SQRT6 = Math.sqrt(6);

  function getAstigApi() {
    if (root && root.astigmatismExplain) return root.astigmatismExplain;
    if (typeof require === 'function') {
      try {
        var api = require('./astigmatismExplain.js');
        if (root) root.astigmatismExplain = api;
        return api;
      } catch (_) {}
    }
    return null;
  }

  function _norm180(a) {
    a = Number.isFinite(+a) ? +a : 0;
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
    return { cyl_D: c, axis_deg: c > 1e-12 ? _norm180(0.5 * Math.atan2(y, x) * RAD2DEG) : 0, x: x, y: y };
  }

  function _vecSub(a, b) { return { x: (a.x || 0) - (b.x || 0), y: (a.y || 0) - (b.y || 0) }; }
  function _vecDot(a, b) { return (a.x || 0) * (b.x || 0) + (a.y || 0) * (b.y || 0); }
  function _vecNorm(a) { return Math.hypot(a.x || 0, a.y || 0); }
  function _vectorDistance(c1, a1, c2, a2) { return _vecNorm(_vecSub(_vecFromCylAxis(c1, a1), _vecFromCylAxis(c2, a2))); }

  function _firstFinite(arr) {
    for (var i = 0; i < arr.length; i++) if (Number.isFinite(+arr[i])) return +arr[i];
    return NaN;
  }

  function _modeKey(n, m) { return String(+n) + ':' + String(+m); }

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

  function _dimsFromGrid(grid) {
    if (!grid || !grid.X || !grid.Y) return null;
    if (Number.isFinite(+grid.nx) && Number.isFinite(+grid.ny)) return { nx: +grid.nx, ny: +grid.ny };
    if (Number.isFinite(+grid.width) && Number.isFinite(+grid.height)) return { nx: +grid.width, ny: +grid.height };
    var N = grid.X.length;
    var n = Math.round(Math.sqrt(N));
    if (n*n === N) return { nx: n, ny: n };
    return null;
  }

  function _bilinear(data, grid, xq, yq) {
    var dims = _dimsFromGrid(grid);
    if (!dims || !data) return NaN;
    var nx = dims.nx, ny = dims.ny;
    if (nx < 2 || ny < 2) return NaN;
    var x0 = grid.X[0], x1 = grid.X[nx - 1];
    var y0 = grid.Y[0], y1 = grid.Y[(ny - 1) * nx];
    var dx = (x1 - x0) / (nx - 1);
    var dy = (y1 - y0) / (ny - 1);
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || Math.abs(dx) < 1e-12 || Math.abs(dy) < 1e-12) return NaN;
    var fx = (xq - x0) / dx;
    var fy = (yq - y0) / dy;
    if (fx < -1e-9 || fy < -1e-9 || fx > nx - 1 + 1e-9 || fy > ny - 1 + 1e-9) return NaN;
    var ix = Math.floor(Math.max(0, Math.min(nx - 2, fx)));
    var iy = Math.floor(Math.max(0, Math.min(ny - 2, fy)));
    var tx = Math.max(0, Math.min(1, fx - ix));
    var ty = Math.max(0, Math.min(1, fy - iy));
    var i00 = iy * nx + ix, i10 = i00 + 1, i01 = i00 + nx, i11 = i01 + 1;
    var v00 = data[i00], v10 = data[i10], v01 = data[i01], v11 = data[i11];
    if (!Number.isFinite(v00) || !Number.isFinite(v10) || !Number.isFinite(v01) || !Number.isFinite(v11)) return NaN;
    if (grid.mask && (!grid.mask[i00] || !grid.mask[i10] || !grid.mask[i01] || !grid.mask[i11])) return NaN;
    return (1 - tx) * (1 - ty) * v00 + tx * (1 - ty) * v10 + (1 - tx) * ty * v01 + tx * ty * v11;
  }

  function _sampleAngularProfile(vergence_D, grid, opts) {
    opts = opts || {};
    var R = _gridRadius(grid);
    var nAngles = Number.isFinite(+opts.nAngles) ? Math.max(72, Math.floor(+opts.nAngles)) : 360;
    var radius = Number.isFinite(+opts.radius_mm) ? +opts.radius_mm : Math.min(1.0, 0.65 * R);
    radius = Math.max(0.08, Math.min(radius, 0.96 * R));
    var halfWidth = Number.isFinite(+opts.halfWidth_mm) ? Math.max(0.001, +opts.halfWidth_mm) : Math.max(0.08, R / 60);
    var radialSamples = Number.isFinite(+opts.radialSamples) ? Math.max(1, Math.floor(+opts.radialSamples)) : 5;
    var minR = Math.max(0.04, radius - halfWidth);
    var maxR = Math.min(0.96 * R, radius + halfWidth);
    var vals = new Float64Array(nAngles);
    var nFinite = 0;
    for (var ia = 0; ia < nAngles; ia++) {
      var th = 2 * Math.PI * ia / nAngles;
      var c = Math.cos(th), s = Math.sin(th);
      var sum = 0, sw = 0;
      for (var ir = 0; ir < radialSamples; ir++) {
        var t = radialSamples === 1 ? 0.5 : ir / (radialSamples - 1);
        var rr = minR + (maxR - minR) * t;
        var v = _bilinear(vergence_D, grid, rr * c, rr * s);
        if (!Number.isFinite(v)) continue;
        var w = opts.weight === 'radius' ? rr : 1;
        sum += w * v; sw += w;
      }
      vals[ia] = sw > 0 ? sum / sw : NaN;
      if (Number.isFinite(vals[ia])) nFinite++;
    }
    return {
      ok: nFinite >= Math.max(24, 0.5 * nAngles),
      values_D: vals,
      nAngles: nAngles,
      radius_mm: radius,
      innerRadius_mm: minR,
      outerRadius_mm: maxR,
      nFinite: nFinite,
      reason: nFinite >= Math.max(24, 0.5 * nAngles) ? null : 'too_few_finite_angles'
    };
  }

  function _fitFourier(profile, maxHarmonic) {
    if (!profile || !profile.values_D) return { ok: false, reason: 'missing_profile' };
    maxHarmonic = Number.isFinite(+maxHarmonic) ? Math.max(2, Math.floor(+maxHarmonic)) : 8;
    var vals = profile.values_D;
    var N = profile.nAngles || vals.length;
    var mean = 0, n = 0;
    for (var i = 0; i < N; i++) if (Number.isFinite(vals[i])) { mean += vals[i]; n++; }
    if (n < Math.max(24, 2*maxHarmonic + 4)) return { ok: false, reason: 'too_few_points', n: n };
    mean /= n;
    var harmonics = [];
    var sse = 0, syy = 0;
    for (var h = 1; h <= maxHarmonic; h++) {
      var a = 0, b = 0, w = 0;
      for (var j = 0; j < N; j++) {
        var y = vals[j];
        if (!Number.isFinite(y)) continue;
        var th = 2 * Math.PI * j / N;
        a += y * Math.cos(h * th);
        b += y * Math.sin(h * th);
        w++;
      }
      a = w ? 2 * a / w : 0;
      b = w ? 2 * b / w : 0;
      harmonics.push({ n: h, cos_D: a, sin_D: b, amplitude_D: Math.hypot(a, b), phase_deg: _norm180(Math.atan2(b, a) * RAD2DEG / Math.max(1, h)) });
    }
    for (var k = 0; k < N; k++) {
      var yy = vals[k]; if (!Number.isFinite(yy)) continue;
      var thk = 2 * Math.PI * k / N;
      var pred = mean;
      for (var hh = 1; hh <= maxHarmonic; hh++) {
        var row = harmonics[hh - 1];
        pred += row.cos_D * Math.cos(hh * thk) + row.sin_D * Math.sin(hh * thk);
      }
      sse += (yy - pred) * (yy - pred);
      syy += (yy - mean) * (yy - mean);
    }
    return { ok: true, mean_D: mean, harmonics: harmonics, maxHarmonic: maxHarmonic, n: n, residualRMS_D: Math.sqrt(sse / n), totalRMS_D: Math.sqrt(syy / n) };
  }

  function _harmonic(fit, n) {
    if (!fit || !fit.harmonics) return null;
    for (var i = 0; i < fit.harmonics.length; i++) if (fit.harmonics[i].n === n) return fit.harmonics[i];
    return null;
  }

  function _n2Cylinder(fit) {
    var h2 = _harmonic(fit, 2);
    if (!h2) return { cyl_D: 0, axis_deg: 0, ok: false };
    return { ok: true, cyl_D: 2 * h2.amplitude_D, axis_deg: _norm180(0.5 * Math.atan2(h2.sin_D, h2.cos_D) * RAD2DEG), harmonic: h2 };
  }

  function _profileExtrema(profile) {
    if (!profile || !profile.values_D) return { ok: false, reason: 'missing_profile' };
    var vals = profile.values_D;
    var N = profile.nAngles || vals.length;
    var max = -Infinity, min = Infinity, imax = -1, imin = -1;
    for (var i = 0; i < N; i++) {
      var y = vals[i]; if (!Number.isFinite(y)) continue;
      if (y > max) { max = y; imax = i; }
      if (y < min) { min = y; imin = i; }
    }
    return {
      ok: imax >= 0,
      max_D: max,
      min_D: min,
      maxIndex: imax,
      minIndex: imin,
      maxAxis_deg: imax >= 0 ? _norm180((profile.period_deg || 360) * imax / N) : NaN,
      minAxis_deg: imin >= 0 ? _norm180((profile.period_deg || 360) * imin / N) : NaN,
      range_D: Number.isFinite(max) && Number.isFinite(min) ? max - min : NaN
    };
  }

  function _oppositeAverage(profile) {
    if (!profile || !profile.values_D) return null;
    var vals = profile.values_D;
    var N = profile.nAngles || vals.length;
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
    return { ok: nFinite >= Math.max(12, 0.5 * H), values_D: out, nAngles: H, period_deg: 180, radius_mm: profile.radius_mm, nFinite: nFinite };
  }

  function _profileSubtract(a, b) {
    if (!a || !a.values_D || !b || !b.values_D || a.values_D.length !== b.values_D.length) return null;
    var N = a.values_D.length;
    var out = new Float64Array(N);
    var nFinite = 0;
    for (var i = 0; i < N; i++) {
      var av = a.values_D[i], bv = b.values_D[i];
      if (Number.isFinite(av) && Number.isFinite(bv)) { out[i] = av - bv; nFinite++; }
      else out[i] = NaN;
    }
    return { ok: nFinite >= Math.max(24, 0.5*N), values_D: out, nAngles: a.nAngles || N, radius_mm: a.radius_mm, nFinite: nFinite };
  }

  function _oddHighEvenRMS(fit) {
    var odd2 = 0, highEven2 = 0;
    if (fit && fit.ok && fit.harmonics) {
      for (var i = 0; i < fit.harmonics.length; i++) {
        var h = fit.harmonics[i];
        if (h.n === 2) continue;
        if (h.n % 2) odd2 += h.amplitude_D * h.amplitude_D;
        else highEven2 += h.amplitude_D * h.amplitude_D;
      }
    }
    return { oddRMS_D: Math.sqrt(odd2), highEvenRMS_D: Math.sqrt(highEven2) };
  }

  function _targetFromResult(res) {
    var best = res && res.best ? res.best : res;
    if (!best) return null;
    var cyl = Number.isFinite(+best.cyl_D) ? +best.cyl_D : (Number.isFinite(+best.cyl_iol_D) ? +best.cyl_iol_D : NaN);
    var ax = Number.isFinite(+best.axis_deg) ? +best.axis_deg : (Number.isFinite(+best.axis_iol_deg) ? +best.axis_iol_deg : NaN);
    if (!Number.isFinite(cyl) || !Number.isFinite(ax)) return null;
    return { cyl_D: cyl, axis_deg: _norm180(ax), vector: _vecFromCylAxis(cyl, ax) };
  }

  function _readSimK(ctx) {
    var sim = ctx && ctx.simK;
    if (sim && Number.isFinite(+sim.cyl_D) && Number.isFinite(+(sim.axis_K2_deg != null ? sim.axis_K2_deg : sim.axis_deg))) {
      return { ok: true, cyl_D: Math.abs(+sim.cyl_D), axis_K2_deg: _norm180(sim.axis_K2_deg != null ? sim.axis_K2_deg : sim.axis_deg), source: sim.source || 'provided_simK' };
    }
    var bio = (ctx && (ctx.bio || (ctx.simContext && ctx.simContext.biometry))) || sim || null;
    if (!bio) return null;
    var K1 = _firstFinite([bio.K1_D, bio.K_flat_D, bio.simK_flat_D, bio.simKKf]);
    var K2 = _firstFinite([bio.K2_D, bio.K_steep_D, bio.simK_steep_D, bio.simKKs]);
    var ax = _firstFinite([bio.K2_axis_deg, bio.simK_steep_axis, bio.simKAxs, bio.axis_deg]);
    if (!Number.isFinite(K1) || !Number.isFinite(K2) || !Number.isFinite(ax)) return null;
    if (K2 < K1) { var t = K1; K1 = K2; K2 = t; ax = _norm180(ax + 90); }
    return { ok: true, K1_D: K1, K2_D: K2, cyl_D: Math.abs(K2 - K1), axis_K2_deg: _norm180(ax), source: bio._K_source || 'topographer_simK' };
  }

  function _getMagnification(ctx, res) {
    var m = ctx && ctx.cylinderMagnification;
    if (!Number.isFinite(+m) && res && res.beamMagnification) m = res.beamMagnification.cylinderMagnification;
    if (!Number.isFinite(+m) && ctx && ctx.simContext && ctx.simContext.beamTransform) m = ctx.simContext.beamTransform.cylinderMagnification;
    if (!Number.isFinite(+m) && res && res.propagation) m = res.propagation.cylinderMagnification;
    return Number.isFinite(+m) && +m > 0 ? +m : 1;
  }

  function _normaliseCoeffs(ctx, opd, grid) {
    var A = getAstigApi();
    if (!A) return { ok: false, reason: 'missing_astigmatismExplain_api' };
    var nMax = Number.isFinite(+ctx.nMax) ? Math.floor(+ctx.nMax) : 6;
    var z = ctx.zernikeDecomposition || ctx.zDecomposition || ctx.zernikeCoefficients || ctx.dec || (ctx.simContext && (ctx.simContext.zernikeDecomposition || ctx.simContext.zDecomposition));
    var coeffs = z && A.normalizeZernikeCoefficients ? A.normalizeZernikeCoefficients(z, { nMax: nMax }) : {};
    if ((!coeffs || Object.keys(coeffs).length === 0) && opd && grid && A.fitZernikeCoefficientsFromOPD) {
      var fit = A.fitZernikeCoefficientsFromOPD(opd, grid, { nMax: nMax });
      if (fit && fit.ok) return { ok: true, coeffs: fit.coeffs, source: 'fit_from_opd', fit: fit, nMax: nMax };
      return { ok: false, reason: fit && fit.reason || 'zernike_fit_failed' };
    }
    if (!coeffs || Object.keys(coeffs).length === 0) return { ok: false, reason: 'missing_zernike_coefficients' };
    return { ok: true, coeffs: coeffs, source: 'provided_zernike_coefficients', nMax: nMax };
  }

  function _z2FromCtx(ctx, coeffInfo, grid) {
    var ca = ctx.corneaAstig || (ctx.simContext && ctx.simContext.corneaAstig) || null;
    if (ca && Number.isFinite(+ca.cyl_pupil_D) && Number.isFinite(+ca.axis_positive_cylinder_deg)) {
      return { ok: true, cyl_corneal_D: Math.abs(+ca.cyl_pupil_D), axis_deg: _norm180(+ca.axis_positive_cylinder_deg), source: 'optimizer_pupil_Z2_seed' };
    }
    if (ctx.z2PureCylinder && Number.isFinite(+ctx.z2PureCylinder.cyl_corneal_D) && Number.isFinite(+ctx.z2PureCylinder.axis_deg)) {
      return { ok: true, cyl_corneal_D: Math.abs(+ctx.z2PureCylinder.cyl_corneal_D), axis_deg: _norm180(+ctx.z2PureCylinder.axis_deg), source: ctx.z2PureCylinder.source || 'provided_Z2' };
    }
    if (!coeffInfo || !coeffInfo.ok || !grid) return null;
    var R = _gridRadius(grid);
    var cNeg = +coeffInfo.coeffs['2:-2'] || 0;
    var cPos = +coeffInfo.coeffs['2:2'] || 0;
    var mag = Math.hypot(cNeg, cPos);
    var cyl = 4 * SQRT6 * mag / (R * R);
    var axis = mag > 1e-12 ? _norm180(0.5 * Math.atan2(-cNeg, -cPos) * RAD2DEG) : 0;
    return { ok: true, cyl_corneal_D: cyl, axis_deg: axis, source: 'computed_from_Z2_coefficients' };
  }

  function _defaultGroups(nMax) {
    var g = [
      { id: 'primary_astig_Z2', label: 'Primary regular astigmatism Z(2,±2)', modes: [{n:2,m:-2},{n:2,m:2}], mechanism: 'regular low-degree astigmatism: this is the toric-alignment component' },
      { id: 'coma_Z3', label: 'Coma Z(3,±1)', modes: [{n:3,m:-1},{n:3,m:1}], mechanism: 'odd/asymmetric vergence: can lift one hemimeridian or Kmax-like ridge, but is not a regular cylinder' },
      { id: 'trefoil_Z3', label: 'Trefoil Z(3,±3)', modes: [{n:3,m:-3},{n:3,m:3}], mechanism: 'odd angular harmonic: can split or bias local hemimeridian peaks without defining a toric axis' },
      { id: 'secondary_astig_Z4', label: 'Secondary astigmatism Z(4,±2)', modes: [{n:4,m:-2},{n:4,m:2}], mechanism: 'higher-order |m|=2: can add a real regular-cylinder component over the chosen pupil/ring' },
      { id: 'spherical_Z4', label: 'Spherical aberration Z(4,0)', modes: [{n:4,m:0}], mechanism: 'radial power variation: affects focus/MTF and cylinder magnitude more than axis unless sampling is asymmetric' },
      { id: 'quadrafoil_Z4', label: 'Quadrafoil Z(4,±4)', modes: [{n:4,m:-4},{n:4,m:4}], mechanism: 'even angular harmonic: can split steep ridges and distort local K values without becoming Z2' }
    ];
    if (nMax >= 5) g.push({ id: 'secondary_trefoil_Z5', label: 'Secondary trefoil Z(5,±3)', modes: [{n:5,m:-3},{n:5,m:3}], mechanism: 'odd higher-order angular deformation: mostly local/hemimeridional rather than toric' });
    if (nMax >= 6) g.push({ id: 'tertiary_astig_Z6', label: 'Tertiary astigmatism Z(6,±2)', modes: [{n:6,m:-2},{n:6,m:2}], mechanism: 'higher-order |m|=2: small true regular-cylinder contribution if present' });
    return g;
  }

  function _hasAnyCoeff(coeffs, modes) {
    if (!coeffs) return false;
    for (var i = 0; i < modes.length; i++) if (Math.abs(+coeffs[_modeKey(modes[i].n, modes[i].m)] || 0) > 1e-12) return true;
    return false;
  }

  function _makeGroupOPD(coeffs, grid, modes) {
    var A = getAstigApi();
    if (!A || !A.buildOPDFromModes) return null;
    return A.buildOPDFromModes(coeffs, grid, modes);
  }

  function _analyzeModeGroups(ctx, coeffInfo, grid, totalProfile, fullPeak, target, mag, radius_mm) {
    var A = getAstigApi();
    if (!A || !A.buildVergenceMapFromOPD || !coeffInfo || !coeffInfo.ok || !totalProfile || !totalProfile.ok) return [];
    var groups = ctx.groups || _defaultGroups(coeffInfo.nMax || 6);
    var rows = [];
    for (var i = 0; i < groups.length; i++) {
      var g = groups[i];
      if (!g || !g.modes || !g.modes.length || !_hasAnyCoeff(coeffInfo.coeffs, g.modes)) {
        rows.push({ id: g && g.id || ('group_' + i), label: g && g.label || ('Group ' + i), skipped: true, mechanism: g && g.mechanism || '' });
        continue;
      }
      var opd = _makeGroupOPD(coeffInfo.coeffs, grid, g.modes);
      var vm = opd ? A.buildVergenceMapFromOPD(opd, grid, ctx) : null;
      if (!vm || !vm.ok) {
        rows.push({ id: g.id, label: g.label, ok: false, reason: vm && vm.reason || 'group_vergence_failed', mechanism: g.mechanism || '' });
        continue;
      }
      var prof = _sampleAngularProfile(vm.vergence_D, grid, { radius_mm: radius_mm, nAngles: ctx.nAngles || 360, halfWidth_mm: ctx.ringHalfWidth_mm, weight: 'radius' });
      var fit = prof.ok ? _fitFourier(prof, ctx.maxHarmonic || 8) : null;
      var n2 = fit && fit.ok ? _n2Cylinder(fit) : { ok: false, cyl_D: 0, axis_deg: 0 };
      var local = prof.ok ? _profileExtrema(prof) : null;
      var minus = prof.ok ? _profileSubtract(totalProfile, prof) : null;
      var minusExt = minus && minus.ok ? _profileExtrema(minus) : null;
      var shiftIfRemoved = (fullPeak && fullPeak.ok && minusExt && minusExt.ok) ? _axisSignedDelta(fullPeak.maxAxis_deg, minusExt.maxAxis_deg) : NaN;
      var peakSupport = NaN;
      if (prof.ok && fullPeak && fullPeak.ok && fullPeak.maxIndex >= 0 && fullPeak.maxIndex < prof.values_D.length) peakSupport = prof.values_D[fullPeak.maxIndex];
      var rms = 0;
      for (var m = 0; m < g.modes.length; m++) {
        var c = +coeffInfo.coeffs[_modeKey(g.modes[m].n, g.modes[m].m)] || 0;
        rms += c * c;
      }
      var n2IOL = n2.cyl_D * mag;
      var vec = _vecFromCylAxis(n2IOL, n2.axis_deg);
      var along = target && target.cyl_D > 1e-9 ? _vecDot(vec, target.vector) / target.cyl_D : NaN;
      var hh = _oddHighEvenRMS(fit);
      rows.push({
        id: g.id,
        label: g.label,
        ok: true,
        modes: g.modes.slice(),
        coeff_rms_um: Math.sqrt(rms),
        direct_n2_cyl_corneal_D: n2.cyl_D,
        direct_n2_cyl_iol_D: n2IOL,
        direct_n2_axis_deg: n2.axis_deg,
        direct_along_optimum_D: along,
        local_peak_axis_deg: local && local.ok ? local.maxAxis_deg : NaN,
        local_peak_D: local && local.ok ? local.max_D : NaN,
        local_peak_support_at_total_peak_D: peakSupport,
        local_peak_shift_if_removed_deg: shiftIfRemoved,
        oddRMS_D: hh.oddRMS_D,
        highEvenRMS_D: hh.highEvenRMS_D,
        mechanism: g.mechanism || ''
      });
    }
    rows.sort(function (a, b) {
      var av = Math.max(Math.abs(a.direct_along_optimum_D || 0), Math.abs(a.local_peak_support_at_total_peak_D || 0), Math.abs(a.local_peak_shift_if_removed_deg || 0) / 10);
      var bv = Math.max(Math.abs(b.direct_along_optimum_D || 0), Math.abs(b.local_peak_support_at_total_peak_D || 0), Math.abs(b.local_peak_shift_if_removed_deg || 0) / 10);
      return bv - av;
    });
    return rows;
  }

  function _robustnessFromResult(res, target, ctx) {
    ctx = ctx || {};
    if (!res || !target || !res.robustBest || !Number.isFinite(+res.robustBest.cyl_D) || !Number.isFinite(+res.robustBest.axis_deg)) return null;
    var rb = res.robustBest;
    var cyl = +rb.cyl_D;
    var axis = _norm180(+rb.axis_deg);
    var vec = _vectorDistance(cyl, axis, target.cyl_D, target.axis_deg);
    var cylDelta = cyl - target.cyl_D;
    var axisDelta = _axisSignedDelta(axis, target.axis_deg);
    var cylAlert = Number.isFinite(+ctx.robustCylAlert_D) ? +ctx.robustCylAlert_D : 0.25;
    var axisAlert = Number.isFinite(+ctx.robustAxisAlert_deg) ? +ctx.robustAxisAlert_deg : 3;
    var vecAlert = Number.isFinite(+ctx.robustVectorAlert_D) ? +ctx.robustVectorAlert_D : 0.50;
    var meaningful = Math.abs(cylDelta) > cylAlert || Math.abs(axisDelta) > axisAlert || vec > vecAlert;
    var mode = res.recommendationMode || (rb.rank_mode || null) || 'nominal';
    var message = meaningful
      ? 'The Monte-Carlo risk-aware robustness optimum is displaced from the nominal optical optimum; inspect Robustness mode/maps before choosing the final available IOL step.'
      : 'The Monte-Carlo risk-aware robustness optimum remains close to the nominal optical optimum; mild simulated pose errors do not materially change the toric target.';
    return {
      ok: true,
      robust_cyl_D: cyl,
      robust_axis_deg: axis,
      vectorDeltaToNominal_D: vec,
      cylDeltaToNominal_D: cylDelta,
      axisDeltaToNominal_deg: axisDelta,
      materially_different_from_nominal: meaningful,
      recommendationMode: mode,
      nPerturbations: res.mcPerturbations && Number.isFinite(+res.mcPerturbations.n) ? +res.mcPerturbations.n : NaN,
      message: message
    };
  }

  function analyze(ctx) {
    ctx = ctx || {};
    var A = getAstigApi();
    if (!A) return { ok: false, reason: 'missing_astigmatismExplain_api' };
    var res = ctx.optimizerResult || ctx.result || ctx.polarRes || null;
    var target = _targetFromResult(res);
    if (!target) return { ok: false, reason: 'missing_optimizer_target' };
    var grid = ctx.grid || (ctx.simContext && ctx.simContext.grid) || null;
    if (!grid || !grid.X || !grid.Y) return { ok: false, reason: 'missing_grid' };
    var opd = ctx.corneaOPD || ctx.corneaOPDInput || ctx.optimizerCorneaOPD || (ctx.simContext && (ctx.simContext.corneaOPDInput || ctx.simContext.optimizerCorneaOPD || ctx.simContext.rawCorneaOPD || ctx.simContext.corneaOPDAtIOL)) || null;
    if (!opd) return { ok: false, reason: 'missing_cornea_opd' };
    var mag = _getMagnification(ctx, res);
    var simK = _readSimK(ctx);
    var coeffInfo = _normaliseCoeffs(ctx, opd, grid);
    var z2 = _z2FromCtx(ctx, coeffInfo, grid);
    if (z2) {
      z2.cyl_iol_D = z2.cyl_corneal_D * mag;
      z2.deltaToOptimum_vector_D = _vectorDistance(z2.cyl_iol_D, z2.axis_deg, target.cyl_D, target.axis_deg);
      z2.axisDeltaToOptimum_deg = _axisSignedDelta(target.axis_deg, z2.axis_deg);
    }
    if (simK) {
      simK.cyl_iol_D = simK.cyl_D * mag;
      simK.deltaToOptimum_vector_D = _vectorDistance(simK.cyl_iol_D, simK.axis_K2_deg, target.cyl_D, target.axis_deg);
      simK.axisDeltaToOptimum_deg = _axisSignedDelta(target.axis_deg, simK.axis_K2_deg);
      if (z2) {
        simK.axisDeltaToZ2_deg = _axisSignedDelta(z2.axis_deg, simK.axis_K2_deg);
        simK.vectorDeltaToZ2_iol_D = _vectorDistance(simK.cyl_iol_D, simK.axis_K2_deg, z2.cyl_iol_D, z2.axis_deg);
      }
    }

    var R = _gridRadius(grid);
    var requestedRing = Number.isFinite(+ctx.simKRingRadius_mm) ? +ctx.simKRingRadius_mm : 1.5;
    var radius = Math.min(requestedRing, Math.max(0.35, 0.68 * R));
    if (radius >= 0.96 * R) radius = Math.max(0.2, 0.80 * R);
    if (ctx.referenceRing_mm && Number.isFinite(+ctx.referenceRing_mm)) radius = Math.min(+ctx.referenceRing_mm, 0.96 * R);
    radius = Math.max(0.08, Math.min(radius, 0.96 * R));

    var vm = A.buildVergenceMapFromOPD ? A.buildVergenceMapFromOPD(opd, grid, ctx) : null;
    var totalProfile = vm && vm.ok ? _sampleAngularProfile(vm.vergence_D, grid, { radius_mm: radius, nAngles: ctx.nAngles || 360, halfWidth_mm: ctx.ringHalfWidth_mm, radialSamples: ctx.radialSamples || 5, weight: 'radius' }) : null;
    var totalFit = totalProfile && totalProfile.ok ? _fitFourier(totalProfile, ctx.maxHarmonic || 8) : null;
    var n2Ring = totalFit && totalFit.ok ? _n2Cylinder(totalFit) : null;
    var rawPeak = totalProfile && totalProfile.ok ? _profileExtrema(totalProfile) : null;
    var mer = totalProfile && totalProfile.ok ? _oppositeAverage(totalProfile) : null;
    var merPeak = mer && mer.ok ? _profileExtrema(mer) : null;
    var hh = _oddHighEvenRMS(totalFit);
    var central = null;
    var vergAxes = A.analyzeVergenceAxes ? A.analyzeVergenceAxes(opd, grid, { sourcePlane: ctx.sourcePlane || 'cornea_or_optimizer_input', rings_mm: [radius], vlFitRadius_mm: ctx.vlFitRadius_mm }) : null;
    if (vergAxes && vergAxes.ok && vergAxes.centralVL && vergAxes.centralVL.ok) central = vergAxes.centralVL;

    var ringRef = n2Ring && n2Ring.ok ? {
      ok: true,
      radius_mm: radius,
      requestedSimKRingRadius_mm: requestedRing,
      cyl_corneal_D: n2Ring.cyl_D,
      axis_deg: n2Ring.axis_deg,
      cyl_iol_D: n2Ring.cyl_D * mag,
      deltaToOptimum_vector_D: _vectorDistance(n2Ring.cyl_D * mag, n2Ring.axis_deg, target.cyl_D, target.axis_deg),
      localPeakAxis_deg: rawPeak && rawPeak.ok ? rawPeak.maxAxis_deg : NaN,
      meridianPeakAxis_deg: merPeak && merPeak.ok ? merPeak.maxAxis_deg : NaN,
      meridianFlatAxis_deg: merPeak && merPeak.ok ? merPeak.minAxis_deg : NaN,
      oddHarmonicRMS_D: hh.oddRMS_D,
      highEvenHarmonicRMS_D: hh.highEvenRMS_D,
      simKRingWasReachable: requestedRing <= 0.96 * R
    } : null;

    var rows = _analyzeModeGroups(ctx, coeffInfo, grid, totalProfile, rawPeak, target, mag, radius);

    var optimumFollowsRegular = !!(z2 && Number.isFinite(z2.deltaToOptimum_vector_D) && z2.deltaToOptimum_vector_D <= (Number.isFinite(+ctx.regularVectorTolerance_D) ? +ctx.regularVectorTolerance_D : 0.50));
    var z2AxisClose = !!(z2 && _axisDist(target.axis_deg, z2.axis_deg) <= (Number.isFinite(+ctx.regularAxisTolerance_deg) ? +ctx.regularAxisTolerance_deg : 5));
    var ringAxisClose = !!(z2 && ringRef && _axisDist(ringRef.axis_deg, z2.axis_deg) <= 6);
    var centralClose = !!(z2 && central && _axisDist(central.axis_K2_deg, z2.axis_deg) <= 6);

    var k2AxisAlert = Number.isFinite(+ctx.k2AxisAlert_deg) ? +ctx.k2AxisAlert_deg : 10;
    var k2VectorAlert = Number.isFinite(+ctx.k2VectorAlert_D) ? +ctx.k2VectorAlert_D : 1.00;
    var k2MagnitudeAlert = Number.isFinite(+ctx.k2MagnitudeAlert_D) ? +ctx.k2MagnitudeAlert_D : 0.50;
    var k2AxisDeltaAbs = (simK && z2) ? _axisDist(simK.axis_K2_deg, z2.axis_deg) : NaN;
    var k2MagDeltaCorneal = (simK && z2) ? (z2.cyl_corneal_D - simK.cyl_D) : NaN;
    var k2VecDeltaIol = (simK && z2) ? (simK.vectorDeltaToZ2_iol_D || 0) : NaN;
    var simKDiscordant = !!(simK && z2 && (
      k2AxisDeltaAbs > k2AxisAlert ||
      k2VecDeltaIol > k2VectorAlert ||
      Math.abs(k2MagDeltaCorneal) > k2MagnitudeAlert
    ));
    var simKConcordant = !!(simK && z2 && !simKDiscordant);
    var simKNotReproduced = !!(simK && ringRef && _axisDist(simK.axis_K2_deg, ringRef.axis_deg) > k2AxisAlert && (!central || _axisDist(simK.axis_K2_deg, central.axis_K2_deg) > k2AxisAlert));
    var robustness = _robustnessFromResult(res, target, ctx);

    var conclusion;
    var severity = 'info';
    var status = 'regular_component_only';
    if (optimumFollowsRegular && simKConcordant) {
      status = 'k1k2_regular_concordant';
      conclusion = 'K1/K2 and the pupil-weighted regular cylinder agree within the alert thresholds. In this eye the conventional keratometric plan is consistent with the optical simulation; the reported optimum remains the propagated image-quality maximum, not K2 by itself.';
    } else if (optimumFollowsRegular && simKDiscordant && simKNotReproduced) {
      severity = 'warning';
      status = 'k1k2_discordant_regular_preferred';
      conclusion = 'K1/K2 and the optical regular cylinder are significantly discordant. In this simulation the image-quality maximum follows the intra-pupillary regular cylinder (Z₂±² / vergence), while the K2 axis/magnitude is not reproduced by the optical pupil analysis.';
    } else if (optimumFollowsRegular && simKDiscordant) {
      severity = 'warning';
      status = 'k1k2_discordant_regular_preferred';
      conclusion = 'K1/K2 and the optical regular cylinder differ materially. The simulated optical maximum follows the regular Z₂±² cylinder; treat K2 as a clinical/zonal reference and explain the difference before overriding the optical plan.';
    } else if (optimumFollowsRegular) {
      conclusion = 'The IOL optimum is essentially the regular intra-pupillary astigmatism; the toric axis is not primarily HOA-driven.';
    } else {
      severity = 'caution';
      status = 'optimum_has_residual_or_robustness_component';
      conclusion = 'The optimum is not fully explained by Z₂±²; residual HOA/metric coupling, IOL wavefront interaction, and robustness to pose errors should be checked with replay/robustness diagnostics.';
    }
    if (robustness && robustness.materially_different_from_nominal && severity === 'info') severity = 'caution';

    var clinicalActions = [];
    if (simKConcordant && optimumFollowsRegular) clinicalActions.push('Report concordance: K1/K2 is an acceptable clinical surrogate here because it matches the regular pupil-weighted cylinder and the optical optimum.');
    if (simKDiscordant) clinicalActions.push('Report the K1/K2 ↔ regular-cylinder delta explicitly in axis, magnitude, and cylinder-vector distance; this is the clinically relevant reason for not simply following K2.');
    if (simKNotReproduced) clinicalActions.push('Audit the exported K2/SimK axis: ring diameter, zone, eye laterality/orientation, apex/vertex registration, and whether the axis refers to an anterior-only local ridge rather than total corneal OPD.');
    if (optimumFollowsRegular && simKDiscordant) clinicalActions.push('For toric alignment, give priority to the pupil-weighted regular component and the optical quality grid, not to a K2 axis that is absent from the internal vergence/Z₂±² analysis.');
    if (ringRef && !ringRef.simKRingWasReachable) clinicalActions.push('The requested SimK ring lies at or outside the available pupil/OPD radius; the displayed vergence ring is the closest reliable internal ring, so do not over-interpret exact equality with topographer SimK.');
    if (robustness) clinicalActions.push(robustness.message + ' Robustness mode perturbs rotation plus mild decentration/tilt/ELP around the nominal centered in-the-bag/limbal reference pose.');
    if (rows.some(function (r) { return r && (r.oddRMS_D > 0.20 || Math.abs(r.local_peak_shift_if_removed_deg || 0) > 5); })) clinicalActions.push('Use odd-mode/local-peak rows to explain Kmax/K2-like asymmetry, but keep them separate from the regular cylinder used to choose the toric axis.');

    return {
      ok: true,
      algorithm: 'R57_K1K2_optical_regular_component_and_robustness_audit',
      target: target,
      cylinderMagnification: mag,
      pupilRadius_mm: R,
      referenceRing_mm: radius,
      simK: simK,
      z2Regular: z2,
      centralVergence: central ? { ok: true, cyl_corneal_D: central.cyl_D, axis_deg: central.axis_K2_deg, cyl_iol_D: central.cyl_D * mag, deltaToOptimum_vector_D: _vectorDistance(central.cyl_D * mag, central.axis_K2_deg, target.cyl_D, target.axis_deg) } : null,
      ringVergence: ringRef,
      totalProfile: { oddHarmonicRMS_D: hh.oddRMS_D, highEvenHarmonicRMS_D: hh.highEvenRMS_D, rawPeakAxis_deg: rawPeak && rawPeak.ok ? rawPeak.maxAxis_deg : NaN, meridianPeakAxis_deg: merPeak && merPeak.ok ? merPeak.maxAxis_deg : NaN },
      modeRows: rows,
      robustness: robustness,
      comparison: {
        status: status,
        k2ConcordantWithRegular: simKConcordant,
        k2AxisDeltaAbs_deg: k2AxisDeltaAbs,
        k2MagnitudeDeltaCorneal_D: k2MagDeltaCorneal,
        k2VectorDeltaIol_D: k2VecDeltaIol,
        thresholds: { axis_deg: k2AxisAlert, vector_iol_D: k2VectorAlert, magnitude_corneal_D: k2MagnitudeAlert }
      },
      alignment: {
        optimum_follows_regular_component: optimumFollowsRegular,
        target_z2_axis_close: z2AxisClose,
        internal_vergence_consensus: !!(ringAxisClose && (centralClose || !central)),
        simK_discordant_from_regular: simKDiscordant,
        simK_not_reproduced_in_optical_pupil: simKNotReproduced
      },
      reliability: {
        K2_is_reliable_as_toric_axis: !!(simK && z2 && optimumFollowsRegular && !simKDiscordant),
        K2_is_consistent_surrogate_for_regular_component: !!(simK && z2 && !simKDiscordant),
        reason: simKNotReproduced ? 'K2/SimK axis is not reproduced by Z₂±², central vergence, or the internal reference ring.' : (simKDiscordant ? 'K2/SimK is significantly discordant from the regular pupil-weighted cylinder.' : (simK && z2 ? 'K1/K2 and Z₂±² are concordant within the alert thresholds; K1/K2 is a reasonable clinical surrogate in this eye.' : 'No K1/K2/Z₂±² comparison was available.'))
      },
      severity: severity,
      clinicalConclusion: conclusion,
      clinicalActions: clinicalActions,
      diagnostics: {
        coefficientSource: coeffInfo.source,
        coefficientFitOk: coeffInfo.ok,
        z2ToOptimumVector_D: z2 ? z2.deltaToOptimum_vector_D : NaN,
        simKToOptimumVector_D: simK ? simK.deltaToOptimum_vector_D : NaN,
        simKToZ2AxisDelta_deg: simK && z2 ? _axisSignedDelta(z2.axis_deg, simK.axis_K2_deg) : NaN,
        ringToZ2AxisDelta_deg: ringRef && z2 ? _axisSignedDelta(ringRef.axis_deg, z2.axis_deg) : NaN,
        centralToZ2AxisDelta_deg: central && z2 ? _axisSignedDelta(central.axis_K2_deg, z2.axis_deg) : NaN
      }
    };
  }

  function buildClinicalHTML(a, opts) {
    opts = opts || {};
    if (!a || !a.ok) return '';
    function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
    function f(v, n) { return Number.isFinite(+v) ? (+v).toFixed(n == null ? 2 : n) : '—'; }
    function row(name, cylCor, cylIol, axis, vec, note) {
      return '<tr><td style="padding:3px 0;">' + esc(name) + (note ? '<div style="color:#64748b; font-size:0.90em;">' + esc(note) + '</div>' : '') + '</td>'
        + '<td style="text-align:right;">' + f(cylCor,2) + ' D</td>'
        + '<td style="text-align:right;">' + f(cylIol,2) + ' D</td>'
        + '<td style="text-align:right;">' + f(axis,0) + '°</td>'
        + '<td style="text-align:right;">' + f(vec,2) + ' D</td></tr>';
    }
    var border = a.severity === 'warning' ? '#f59e0b' : (a.severity === 'caution' ? '#eab308' : '#2563eb');
    var bg = a.severity === 'warning' ? '#fffbeb' : (a.severity === 'caution' ? '#fefce8' : '#eff6ff');
    var text = a.severity === 'warning' ? '#78350f' : (a.severity === 'caution' ? '#713f12' : '#1e3a8a');
    var html = '';
    html += '<div class="toric-bidirectional-k2" style="padding:10px 12px; background:' + bg + '; border:1px solid #e5e7eb; border-left:4px solid ' + border + '; border-radius:6px; margin:10px 0; font-size:0.82em; color:' + text + ';">';
    html += '<div style="font-weight:800; margin-bottom:4px;">K1/K2 versus optical regular cylinder — toric alignment rationale</div>';
    html += '<div style="margin-bottom:6px;"><b>Clinical conclusion:</b> ' + esc(a.clinicalConclusion) + '</div>';
    if (a.comparison && a.comparison.k2ConcordantWithRegular) {
      html += '<div style="margin-bottom:6px; color:#166534;"><b>Concordance:</b> the usual K1/K2 reference and the regular wavefront cylinder point to the same toric strategy in this eye.</div>';
    } else if (a.comparison && a.alignment && a.alignment.simK_discordant_from_regular) {
      html += '<div style="margin-bottom:6px;"><b>Significant discrepancy:</b> K1/K2 is useful clinically, but here it is not a faithful surrogate for the regular optical cylinder.</div>';
    }
    html += '<table style="width:100%; border-collapse:collapse; font-size:0.95em;"><thead><tr><th style="text-align:left; border-bottom:1px solid #cbd5e1;">Reference</th><th style="text-align:right; border-bottom:1px solid #cbd5e1;">Corneal/effective cyl</th><th style="text-align:right; border-bottom:1px solid #cbd5e1;">IOL prediction</th><th style="text-align:right; border-bottom:1px solid #cbd5e1;">Axis</th><th style="text-align:right; border-bottom:1px solid #cbd5e1;">Vector Δ vs optimum</th></tr></thead><tbody>';
    html += row('Optical optimum', a.target.cyl_D / a.cylinderMagnification, a.target.cyl_D, a.target.axis_deg, 0, 'maximum simulated image quality after propagation and IOL wavefront addition');
    if (a.simK) html += row('Topographer K1/K2 / SimK', a.simK.cyl_D, a.simK.cyl_iol_D, a.simK.axis_K2_deg, a.simK.deltaToOptimum_vector_D, a.simK.source || 'standard clinical keratometric reference');
    if (a.z2Regular) html += row('Pupil-weighted regular Z₂±²', a.z2Regular.cyl_corneal_D, a.z2Regular.cyl_iol_D, a.z2Regular.axis_deg, a.z2Regular.deltaToOptimum_vector_D, a.z2Regular.source || 'regular component to be neutralised by the toric IOL');
    if (a.centralVergence) html += row('Central vergence Vᴸ', a.centralVergence.cyl_corneal_D, a.centralVergence.cyl_iol_D, a.centralVergence.axis_deg, a.centralVergence.deltaToOptimum_vector_D, 'dioptric low-degree vergence');
    if (a.ringVergence) html += row('Internal vergence ring ' + f(a.ringVergence.radius_mm,1) + ' mm', a.ringVergence.cyl_corneal_D, a.ringVergence.cyl_iol_D, a.ringVergence.axis_deg, a.ringVergence.deltaToOptimum_vector_D, a.ringVergence.simKRingWasReachable ? 'closest internal annular check' : 'requested SimK ring outside/near OPD edge');
    html += '</tbody></table>';
    if (a.comparison && a.comparison.k2ConcordantWithRegular) {
      html += '<div style="margin-top:7px;"><b>Clinical meaning:</b> K1/K2 is not discarded: when it matches Z₂±²/vergence, it is a practical clinical surrogate for the same regular astigmatism that the toric IOL is intended to neutralise.</div>';
    } else {
      html += '<div style="margin-top:7px;"><b>Clinical meaning:</b> a toric IOL should neutralise the <u>regular, pupil-weighted cylinder</u>. K1/K2 remains an important clinical reference, but if it is not reproduced by Z₂±² or by the internal vergence ring, the discrepancy must be reported before using K2 as the alignment target.</div>';
    }
    if (a.robustness && a.robustness.ok) {
      html += '<div style="margin-top:7px; padding:6px 8px; border-radius:4px; background:rgba(255,255,255,0.55); border:1px solid #e5e7eb;"><b>Robustness check:</b> nominal optimum = ' + f(a.target.cyl_D,2) + ' D @ ' + f(a.target.axis_deg,0) + '°; MC risk-aware alternative = ' + f(a.robustness.robust_cyl_D,2) + ' D @ ' + f(a.robustness.robust_axis_deg,0) + '° (vector Δ ' + f(a.robustness.vectorDeltaToNominal_D,2) + ' D). ' + esc(a.robustness.message) + ' The default plan is the centred in-the-bag/limbal reference pose; Robustness mode tests whether mild decentration, tilt, rotation or ELP errors favour another practical IOL step.</div>';
    }
    var rows = (a.modeRows || []).filter(function (r) { return r && !r.skipped && r.ok; }).slice(0, Number.isFinite(+opts.maxModeRows) ? +opts.maxModeRows : 6);
    if (rows.length) {
      html += '<div style="margin-top:8px; font-weight:700;">Which modes can move a local steep peak?</div>';
      html += '<table style="width:100%; border-collapse:collapse; font-size:0.93em; margin-top:2px;"><thead><tr><th style="text-align:left; border-bottom:1px solid #cbd5e1;">Mode family</th><th style="text-align:right; border-bottom:1px solid #cbd5e1;">direct n=2 cyl</th><th style="text-align:right; border-bottom:1px solid #cbd5e1;">axis</th><th style="text-align:right; border-bottom:1px solid #cbd5e1;">along optimum</th><th style="text-align:right; border-bottom:1px solid #cbd5e1;">local peak effect</th></tr></thead><tbody>';
      for (var i = 0; i < rows.length; i++) {
        var r = rows[i];
        var local = Number.isFinite(+r.local_peak_shift_if_removed_deg) ? ('shift ' + f(r.local_peak_shift_if_removed_deg,1) + '°') : '—';
        if (Number.isFinite(+r.local_peak_support_at_total_peak_D)) local += ' · ' + f(r.local_peak_support_at_total_peak_D,2) + ' D at peak';
        html += '<tr><td style="padding:3px 0;">' + esc(r.label) + '<div style="color:#64748b; font-size:0.90em;">' + esc(r.mechanism) + '</div></td>'
          + '<td style="text-align:right;">' + f(r.direct_n2_cyl_iol_D,2) + ' D</td>'
          + '<td style="text-align:right;">' + (Number.isFinite(+r.direct_n2_axis_deg) && r.direct_n2_cyl_iol_D > 0.02 ? f(r.direct_n2_axis_deg,0) + '°' : '—') + '</td>'
          + '<td style="text-align:right;">' + f(r.direct_along_optimum_D,2) + ' D</td>'
          + '<td style="text-align:right;">' + esc(local) + '</td></tr>';
      }
      html += '</tbody></table>';
    }
    if (a.clinicalActions && a.clinicalActions.length) {
      html += '<ul style="margin:7px 0 0 18px; padding:0;">';
      for (var j = 0; j < a.clinicalActions.length; j++) html += '<li>' + esc(a.clinicalActions[j]) + '</li>';
      html += '</ul>';
    }
    html += '<div style="margin-top:6px; color:#64748b; font-size:0.92em;">Vector distance uses double-angle cylinder coordinates, so a large axis error at high cylinder can produce a very large D-vector error even when scalar cylinder magnitude looks similar.</div>';
    html += '</div>';
    return html;
  }

  function selfTest() {
    var A = getAstigApi();
    if (!A) return { ok: false, reason: 'missing_astigmatismExplain_api' };
    var N = 101, R = 1.5;
    var X = new Float64Array(N*N), Y = new Float64Array(N*N), mask = new Uint8Array(N*N);
    var k = 0;
    for (var iy = 0; iy < N; iy++) {
      var y = -R + 2*R*iy/(N-1);
      for (var ix = 0; ix < N; ix++) {
        var x = -R + 2*R*ix/(N-1);
        X[k] = x; Y[k] = y; mask[k] = (x*x + y*y <= R*R) ? 1 : 0; k++;
      }
    }
    var grid = { X: X, Y: Y, mask: mask, R_mm: R, nx: N, ny: N };
    var cyl = 2.0, axis = 78;
    var c = cyl * R*R/(4*SQRT6);
    var coeffs = { '2:-2': -c * Math.sin(2*axis*DEG2RAD), '2:2': -c * Math.cos(2*axis*DEG2RAD), '3:1': 0.20 };
    var opd = A.buildOPDFromModes(coeffs, grid, [{n:2,m:-2},{n:2,m:2},{n:3,m:1}]);
    var res = { best: { cyl_D: cyl * 1.4, axis_deg: axis }, beamMagnification: { cylinderMagnification: 1.4 } };
    var good = analyze({ corneaOPD: opd, grid: grid, optimizerResult: res, simK: { cyl_D: cyl, axis_K2_deg: axis }, zernikeCoefficients: coeffs, referenceRing_mm: 1.0 });
    var bad = analyze({ corneaOPD: opd, grid: grid, optimizerResult: res, simK: { cyl_D: cyl, axis_K2_deg: 119 }, zernikeCoefficients: coeffs, referenceRing_mm: 1.0 });
    var pass = good.ok && good.alignment.optimum_follows_regular_component && good.reliability.K2_is_reliable_as_toric_axis
      && bad.ok && bad.alignment.simK_discordant_from_regular && bad.alignment.simK_not_reproduced_in_optical_pupil
      && bad.modeRows && bad.modeRows.length > 0;
    return { ok: !!pass, good: good, bad: bad };
  }

  var api = {
    analyze: analyze,
    buildClinicalHTML: buildClinicalHTML,
    selfTest: selfTest,
    _axisDist: _axisDist,
    _vectorDistance: _vectorDistance
  };

  if (root) root.bidirectionalK2Explainer = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;

})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
