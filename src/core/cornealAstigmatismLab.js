/*
 * cornealAstigmatismLab.js
 *
 * Standalone corneal astigmatism analysis module for anterior/posterior
 * elevation topographies. It can be used alone with Pentacam-style CSV grids,
 * or integrated into AIOLSci before the toric optimizer.
 *
 * Design goal:
 *   Do not force an irregular cornea into one K1/K2 pair. Compute several
 *   clinically meaningful astigmatism descriptions, expose their conventions,
 *   and let the image-quality/ray-tracing optimizer decide the final IOL toric
 *   cylinder and axis.
 *
 * Public API:
 *   CornealAstigmatismLab.parsePentacamGridCSV(text, opts)
 *   CornealAstigmatismLab.parsePentacamMetadataCSV(text)
 *   CornealAstigmatismLab.analyze({ front, back, pachy, opts })
 *   CornealAstigmatismLab.canonicalizeKPair(k)
 *   CornealAstigmatismLab.selfTest()
 *
 * Surface format:
 *   {
 *     x: Float64Array | number[],      // mm, ascending preferred
 *     y: Float64Array | number[],      // mm, ascending or descending
 *     z: Float64Array | number[][],    // elevation, mm unless units='um'
 *     nx: number,
 *     ny: number,
 *     units: 'mm' | 'um',
 *     name: string
 *   }
 *
 * Keratometric convention used by this module:
 *   K1 = flattest principal meridian = lowest positive corneal power = longest radius.
 *   K2 = steepest principal meridian = highest positive corneal power = shortest radius.
 *   K1_axis_deg and K2_axis_deg are meridian axes in TABO 0..180 degrees.
 *   K2_axis_deg = K1_axis_deg + 90 mod 180 when the method enforces orthogonal axes.
 */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CornealAstigmatismLab = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DEG = Math.PI / 180;
  var RAD = 180 / Math.PI;
  var DEFAULTS = {
    nAir: 1.000,
    nCornea: 1.376,
    nAqueous: 1.336,
    nKerato: 1.3375,
    vertexX_mm: 0,
    vertexY_mm: 0,
    biconicZoneRadius_mm: 1.5,
    quadraticZoneRadius_mm: 1.5,
    zernikeDiameter_mm: 6.0,
    zernikeMaxOrder: 6,
    fourierRings_mm: [1.0, 1.5, 2.0, 3.0],
    fourierNTheta: 360,
    minPoints: 60,
    lmMaxIterations: 80,
    lmFiniteDiff: 1e-5,
    // Set to true only if you want a small optimized center shift. For
    // Pentacam-like Rh/Rv matching, vertex-centered fixed fitting is clearer.
    optimizeBiconicCenter: false,
    maxCenterShift_mm: 0.25,
    centralThickness_mm: null,
    posteriorElevationSign: 1,
    frontElevationSign: 1
  };

  function isFiniteNumber(v) { return Number.isFinite(+v); }
  function norm180(a) {
    a = +a;
    if (!Number.isFinite(a)) return NaN;
    a = a % 180;
    if (a < 0) a += 180;
    // Avoid 180.000000000 artifacts.
    if (a >= 179.999999999) a = 0;
    return a;
  }
  function angleDiff180(a, b) {
    if (!Number.isFinite(+a) || !Number.isFinite(+b)) return NaN;
    var d = norm180(a) - norm180(b);
    d = ((d + 90) % 180 + 180) % 180 - 90;
    return d;
  }
  function cloneDefaults(opts) {
    var out = {};
    Object.keys(DEFAULTS).forEach(function (k) { out[k] = DEFAULTS[k]; });
    if (opts) Object.keys(opts).forEach(function (k) { if (opts[k] !== undefined) out[k] = opts[k]; });
    return out;
  }
  function toArray(v) { return Array.prototype.slice.call(v || []); }

  function normalizeSurface(surface, defaultUnits) {
    if (!surface || !surface.x || !surface.y || !surface.z) return null;
    var x = toArray(surface.x).map(Number);
    var y = toArray(surface.y).map(Number);
    var nx = surface.nx || x.length;
    var ny = surface.ny || y.length;
    var zRaw = surface.z;
    var z = new Float64Array(nx * ny);
    var units = surface.units || defaultUnits || 'mm';
    var scale = units === 'um' || units === 'µm' ? 1 / 1000 : 1;

    if (Array.isArray(zRaw) && Array.isArray(zRaw[0])) {
      for (var j = 0; j < ny; j++) {
        for (var i = 0; i < nx; i++) {
          var vv = zRaw[j] && zRaw[j][i];
          z[j * nx + i] = Number.isFinite(+vv) ? +vv * scale : NaN;
        }
      }
    } else {
      for (var k = 0; k < nx * ny; k++) {
        var v = zRaw[k];
        z[k] = Number.isFinite(+v) ? +v * scale : NaN;
      }
    }
    return {
      x: x,
      y: y,
      z: z,
      nx: nx,
      ny: ny,
      units: 'mm',
      name: surface.name || ''
    };
  }

  function parsePentacamGridCSV(text, opts) {
    opts = opts || {};
    if (!text || typeof text !== 'string') return null;
    var lines = text.replace(/\r/g, '').split('\n').filter(function (s) { return s.length > 0; });
    if (!lines.length) return null;
    var header = lines[0].split(';');
    var x = [];
    for (var i = 1; i < header.length; i++) {
      if (header[i] === '') break;
      var xv = parseFloat(header[i].replace(',', '.'));
      if (!Number.isFinite(xv)) break;
      x.push(xv);
    }
    var rows = [];
    var y = [];
    for (var r = 1; r < lines.length; r++) {
      var cols = lines[r].split(';');
      var yv = parseFloat((cols[0] || '').replace(',', '.'));
      if (!Number.isFinite(yv)) break;
      y.push(yv);
      var row = [];
      for (var c = 1; c <= x.length; c++) {
        var raw = cols[c];
        var v = raw === '' || raw == null ? NaN : parseFloat(String(raw).replace(',', '.'));
        row.push(Number.isFinite(v) ? v : NaN);
      }
      rows.push(row);
    }
    var units = opts.units || inferGridUnits(rows);
    return normalizeSurface({ x: x, y: y, z: rows, units: units, name: opts.name || '' });
  }

  function inferGridUnits(rows) {
    var vals = [];
    for (var j = 0; j < rows.length; j++) {
      for (var i = 0; i < rows[j].length; i++) {
        var v = rows[j][i];
        if (Number.isFinite(v)) vals.push(Math.abs(v));
      }
    }
    if (!vals.length) return 'mm';
    vals.sort(function (a, b) { return a - b; });
    var p95 = vals[Math.floor(0.95 * (vals.length - 1))];
    // Elevation grids are usually in µm; radius/curvature grids are not fed here.
    return p95 > 3 ? 'um' : 'mm';
  }

  function parsePentacamMetadataCSV(text) {
    var out = {};
    if (!text || typeof text !== 'string') return out;
    var lines = text.replace(/\r/g, '').split('\n');
    lines.forEach(function (line) {
      var c = line.split(';');
      if (!c.length) return;
      var key = (c[0] || '').trim();
      var val = parseFloat(String(c[1] || '').replace(',', '.'));
      if (!key || !Number.isFinite(val)) return;
      if (/Cornea Front Rh/i.test(key)) out.corneaFrontRh_mm = val;
      if (/Cornea Front Rv/i.test(key)) out.corneaFrontRv_mm = val;
      if (/Cornea Front Axis/i.test(key)) out.corneaFrontAxis_deg = val;
      if (/Cornea Front Astig/i.test(key)) out.corneaFrontAstig_D = val;
      if (/Pachy Apex/i.test(key)) out.pachyApex_um = val;
      if (/Pachy Min;/i.test(line) || /^Pachy Min$/i.test(key)) out.pachyMin_um = val;
    });
    if (Number.isFinite(out.corneaFrontRh_mm)) out.K_Rh_D = 337.5 / out.corneaFrontRh_mm;
    if (Number.isFinite(out.corneaFrontRv_mm)) out.K_Rv_D = 337.5 / out.corneaFrontRv_mm;
    if (Number.isFinite(out.corneaFrontAxis_deg)) {
      out.corneaFrontAxis_flat_deg = norm180(out.corneaFrontAxis_deg);
      // Backward-compatible raw alias only. Do not use this name to infer role:
      // audited CUR exports use Cornea Front Axis as the clinical flat/K1 axis.
      out.Rh_axis_deg = out.corneaFrontAxis_flat_deg;
    }

    // Canonical Pentacam simK from CUR [GENERAL DATA].  The exported
    // `Cornea Front Axis` is treated as the clinical flat/K1 axis.  This is
    // the convention that matches the supplied Pentacam examples and their
    // elevation-derived biconic fits, including Rh<Rv cases.  Rh/Rv determine
    // only the magnitudes; K1/K2 axes are derived from the reported flat axis.
    if (Number.isFinite(out.K_Rh_D) && Number.isFinite(out.K_Rv_D)) {
      var Kh = out.K_Rh_D, Kv = out.K_Rv_D;
      var axFlat = Number.isFinite(out.corneaFrontAxis_flat_deg) ? out.corneaFrontAxis_flat_deg : NaN;
      var kcan = canonicalizeKPair({
        K1_D: Math.min(Kh, Kv),
        K2_D: Math.max(Kh, Kv),
        K1_axis_deg: axFlat,
        K2_axis_deg: Number.isFinite(axFlat) ? norm180(axFlat + 90) : NaN
      });
      kcan.Rh_role = (Kh <= Kv) ? 'Rh_is_flat_magnitude' : 'Rh_is_steep_magnitude_but_axis_field_still_flat';
      out.K1_D = kcan.K1_D;
      out.K2_D = kcan.K2_D;
      out.K_mean_D = 0.5 * (kcan.K1_D + kcan.K2_D);
      out.cyl_D = kcan.K2_D - kcan.K1_D;
      out.K1_axis_deg = kcan.K1_axis_deg;
      out.K2_axis_deg = kcan.K2_axis_deg;
      out.axis_deg = kcan.K2_axis_deg;
      out.pentacamSimK = {
        K1_D: kcan.K1_D,
        K2_D: kcan.K2_D,
        K_mean_D: out.K_mean_D,
        cyl_D: out.cyl_D,
        K1_axis_deg: kcan.K1_axis_deg,
        K2_axis_deg: kcan.K2_axis_deg,
        Rh_role: kcan.Rh_role,
        Axis_role: 'flat_K1_axis',
        raw: {
          Rh_mm: out.corneaFrontRh_mm,
          Rv_mm: out.corneaFrontRv_mm,
          Axis_deg: out.corneaFrontAxis_deg,
          Astig_D: out.corneaFrontAstig_D
        },
        source: 'pentacam_CUR_general_data'
      };
      // Backward-compatible aliases, now explicitly role-aware.
      out.K1_D_from_CUR = out.K1_D;
      out.K2_D_from_CUR = out.K2_D;
      out.K1_axis_from_CUR_deg = out.K1_axis_deg;
      out.K2_axis_from_CUR_deg = out.K2_axis_deg;
    }
    return out;
  }

  function bilin(surface, xq, yq) {
    var x = surface.x, y = surface.y, z = surface.z;
    var nx = surface.nx, ny = surface.ny;
    if (!nx || !ny || nx < 2 || ny < 2) return NaN;
    var ascX = x[nx - 1] > x[0];
    var ascY = y[ny - 1] > y[0];
    var xmin = Math.min(x[0], x[nx - 1]), xmax = Math.max(x[0], x[nx - 1]);
    var ymin = Math.min(y[0], y[ny - 1]), ymax = Math.max(y[0], y[ny - 1]);
    if (xq < xmin || xq > xmax || yq < ymin || yq > ymax) return NaN;
    var dx = (x[nx - 1] - x[0]) / (nx - 1);
    var dy = (y[ny - 1] - y[0]) / (ny - 1);
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || Math.abs(dx) < 1e-12 || Math.abs(dy) < 1e-12) return NaN;
    var ix = (xq - x[0]) / dx;
    var iy = (yq - y[0]) / dy;
    var i0 = Math.floor(ix), j0 = Math.floor(iy);
    if (i0 < 0) i0 = 0;
    if (j0 < 0) j0 = 0;
    if (i0 >= nx - 1) i0 = nx - 2;
    if (j0 >= ny - 1) j0 = ny - 2;
    var i1 = i0 + 1, j1 = j0 + 1;
    var tx = ix - i0, ty = iy - j0;
    var v00 = z[j0 * nx + i0], v10 = z[j0 * nx + i1];
    var v01 = z[j1 * nx + i0], v11 = z[j1 * nx + i1];
    if (!Number.isFinite(v00) || !Number.isFinite(v10) || !Number.isFinite(v01) || !Number.isFinite(v11)) return NaN;
    return (1 - tx) * (1 - ty) * v00 + tx * (1 - ty) * v10 + (1 - tx) * ty * v01 + tx * ty * v11;
  }

  function collectPoints(surface, radius, opts) {
    opts = opts || {};
    var cx = Number.isFinite(+opts.vertexX_mm) ? +opts.vertexX_mm : 0;
    var cy = Number.isFinite(+opts.vertexY_mm) ? +opts.vertexY_mm : 0;
    var pts = [];
    for (var j = 0; j < surface.ny; j++) {
      for (var i = 0; i < surface.nx; i++) {
        var xx = surface.x[i] - cx;
        var yy = surface.y[j] - cy;
        if (xx * xx + yy * yy > radius * radius) continue;
        var zz = surface.z[j * surface.nx + i];
        if (Number.isFinite(zz)) pts.push([xx, yy, zz]);
      }
    }
    return pts;
  }

  function solveLinear(A, b) {
    var n = b.length;
    var M = new Array(n);
    for (var i = 0; i < n; i++) {
      M[i] = A[i].slice();
      M[i].push(b[i]);
    }
    for (var k = 0; k < n; k++) {
      var piv = k;
      var best = Math.abs(M[k][k]);
      for (var r = k + 1; r < n; r++) {
        var av = Math.abs(M[r][k]);
        if (av > best) { best = av; piv = r; }
      }
      if (best < 1e-14) return null;
      if (piv !== k) { var tmp = M[k]; M[k] = M[piv]; M[piv] = tmp; }
      var div = M[k][k];
      for (var c = k; c <= n; c++) M[k][c] /= div;
      for (var rr = 0; rr < n; rr++) {
        if (rr === k) continue;
        var f = M[rr][k];
        if (Math.abs(f) < 1e-20) continue;
        for (var cc = k; cc <= n; cc++) M[rr][cc] -= f * M[k][cc];
      }
    }
    var x = new Array(n);
    for (var ii = 0; ii < n; ii++) x[ii] = M[ii][n];
    return x;
  }

  function fitLinear(points, basisFn, nCoef) {
    var A = new Array(nCoef);
    var b = new Array(nCoef);
    for (var i = 0; i < nCoef; i++) {
      A[i] = new Array(nCoef).fill(0);
      b[i] = 0;
    }
    var n = 0;
    points.forEach(function (p) {
      var phi = basisFn(p[0], p[1]);
      var z = p[2];
      if (!phi || !Number.isFinite(z)) return;
      for (var i = 0; i < nCoef; i++) {
        b[i] += phi[i] * z;
        for (var j = 0; j < nCoef; j++) A[i][j] += phi[i] * phi[j];
      }
      n++;
    });
    var coef = solveLinear(A, b);
    return coef ? { ok: true, coef: coef, n: n } : { ok: false, reason: 'singular_linear_fit', n: n };
  }

  function eigenSym2(a, b, c) {
    // Matrix [[a,b],[b,c]]. Returns eigenvalues ascending and matching unit vectors.
    var tr = a + c;
    var d = Math.sqrt((a - c) * (a - c) + 4 * b * b);
    var l1 = (tr - d) / 2;
    var l2 = (tr + d) / 2;
    function vecFor(lambda) {
      var vx, vy;
      if (Math.abs(b) > 1e-14) { vx = b; vy = lambda - a; }
      else { vx = (a <= c && lambda === l1) || (a > c && lambda === l2) ? 1 : 0; vy = vx ? 0 : 1; }
      var n = Math.sqrt(vx * vx + vy * vy) || 1;
      return [vx / n, vy / n];
    }
    return { lambda: [l1, l2], vector: [vecFor(l1), vecFor(l2)] };
  }

  function fitQuadraticSurface(surface, opts) {
    var O = cloneDefaults(opts);
    var radius = +O.quadraticZoneRadius_mm || 1.5;
    var pts = collectPoints(surface, radius, O);
    if (pts.length < O.minPoints) return { ok: false, reason: 'too_few_points', nPoints: pts.length };
    var lin = fitLinear(pts, function (x, y) { return [1, x, y, x * x, x * y, y * y]; }, 6);
    if (!lin.ok) return lin;
    var c = lin.coef;
    var H00 = 2 * c[3], H01 = c[4], H11 = 2 * c[5];
    var eig = eigenSym2(H00, H01, H11);
    var kFlat = eig.lambda[0];
    var kSteep = eig.lambda[1];
    if (kFlat <= 0 || kSteep <= 0) return { ok: false, reason: 'non_positive_curvature', coef: c };
    var Rflat = 1 / kFlat;
    var Rsteep = 1 / kSteep;
    var vFlat = eig.vector[0];
    var axisFlat = norm180(Math.atan2(vFlat[1], vFlat[0]) * RAD);
    return canonicalizeKPair({
      ok: true,
      method: 'quadratic_vertex_centered',
      nPoints: pts.length,
      zoneRadius_mm: radius,
      Rflat_mm: Rflat,
      Rsteep_mm: Rsteep,
      axisFlat_deg: axisFlat,
      K1_D: (+O.nKerato - 1) * 1000 / Rflat,
      K2_D: (+O.nKerato - 1) * 1000 / Rsteep,
      K1_axis_deg: axisFlat,
      K2_axis_deg: norm180(axisFlat + 90),
      coef: c,
      notes: 'Local second-order surface fit; robust axis/init, not a full Pentacam-like biconic.'
    });
  }

  function biconicSag(x, y, p, withCenter) {
    // p = [Rflat, Rsteep, Qflat, Qsteep, axisFlatRad, z0, cx?, cy?]
    var Rf = p[0], Rs = p[1], Qf = p[2], Qs = p[3], phi = p[4], z0 = p[5];
    var cx = withCenter ? p[6] : 0;
    var cy = withCenter ? p[7] : 0;
    var cp = Math.cos(phi), sp = Math.sin(phi);
    var X = (x - cx) * cp + (y - cy) * sp;
    var Y = -(x - cx) * sp + (y - cy) * cp;
    var g = 1 - (1 + Qf) * X * X / (Rf * Rf) - (1 + Qs) * Y * Y / (Rs * Rs);
    if (g < 1e-10) g = 1e-10;
    var denom = 1 + Math.sqrt(g);
    return z0 + (X * X / Rf + Y * Y / Rs) / denom;
  }

  function clampParams(p, O, withCenter) {
    p[0] = Math.min(12, Math.max(4, p[0]));
    p[1] = Math.min(12, Math.max(4, p[1]));
    p[2] = Math.min(2.0, Math.max(-3.0, p[2]));
    p[3] = Math.min(2.0, Math.max(-3.0, p[3]));
    while (p[4] < -Math.PI) p[4] += 2 * Math.PI;
    while (p[4] > Math.PI) p[4] -= 2 * Math.PI;
    p[5] = Math.min(0.25, Math.max(-0.25, p[5]));
    if (withCenter) {
      var m = +O.maxCenterShift_mm || 0.25;
      p[6] = Math.min(m, Math.max(-m, p[6]));
      p[7] = Math.min(m, Math.max(-m, p[7]));
    }
    return p;
  }

  function residualStats(points, p, withCenter) {
    var ss = 0, n = 0, maxAbs = 0;
    for (var i = 0; i < points.length; i++) {
      var r = biconicSag(points[i][0], points[i][1], p, withCenter) - points[i][2];
      if (!Number.isFinite(r)) continue;
      ss += r * r;
      maxAbs = Math.max(maxAbs, Math.abs(r));
      n++;
    }
    return { n: n, rms_um: Math.sqrt(ss / Math.max(1, n)) * 1000, maxAbs_um: maxAbs * 1000, ss: ss };
  }

  function lmFitBiconic(points, p0, O, withCenter) {
    var p = p0.slice();
    var nP = p.length;
    var lambda = 1e-3;
    var epsBase = +O.lmFiniteDiff || 1e-5;
    var stats = residualStats(points, p, withCenter);
    for (var iter = 0; iter < O.lmMaxIterations; iter++) {
      var A = new Array(nP);
      var b = new Array(nP);
      for (var i = 0; i < nP; i++) { A[i] = new Array(nP).fill(0); b[i] = 0; }
      for (var k = 0; k < points.length; k++) {
        var x = points[k][0], y = points[k][1], z = points[k][2];
        var f0 = biconicSag(x, y, p, withCenter);
        if (!Number.isFinite(f0)) continue;
        var r = f0 - z;
        var J = new Array(nP);
        for (var j = 0; j < nP; j++) {
          var step = epsBase * Math.max(1, Math.abs(p[j]));
          if (j === 4) step = 1e-5;
          var pp = p.slice();
          pp[j] += step;
          clampParams(pp, O, withCenter);
          var fp = biconicSag(x, y, pp, withCenter);
          J[j] = Number.isFinite(fp) ? (fp - f0) / step : 0;
        }
        for (var a = 0; a < nP; a++) {
          b[a] += -J[a] * r;
          for (var bb = 0; bb < nP; bb++) A[a][bb] += J[a] * J[bb];
        }
      }
      for (var d = 0; d < nP; d++) A[d][d] *= (1 + lambda);
      var dp = solveLinear(A, b);
      if (!dp) { lambda *= 10; continue; }
      var trial = p.slice();
      for (var t = 0; t < nP; t++) trial[t] += dp[t];
      clampParams(trial, O, withCenter);
      var st2 = residualStats(points, trial, withCenter);
      if (st2.ss < stats.ss) {
        p = trial;
        stats = st2;
        lambda = Math.max(lambda / 3, 1e-9);
        var normDp = Math.sqrt(dp.reduce(function (s, v) { return s + v * v; }, 0));
        if (normDp < 1e-8) break;
      } else {
        lambda *= 5;
      }
    }
    return { p: p, stats: stats };
  }

  function fitBiconicSurface(surface, opts) {
    var O = cloneDefaults(opts);
    var radius = +O.biconicZoneRadius_mm || 1.5;
    var pts = collectPoints(surface, radius, O);
    if (pts.length < O.minPoints) return { ok: false, reason: 'too_few_points', nPoints: pts.length };
    var q = fitQuadraticSurface(surface, Object.assign({}, O, { quadraticZoneRadius_mm: radius }));
    if (!q.ok) return { ok: false, reason: 'quadratic_init_failed', init: q };
    var axisFlat = q.K1_axis_deg;
    var p0 = [q.Rflat_mm, q.Rsteep_mm, -0.25, -0.25, axisFlat * DEG, 0];
    var withCenter = !!O.optimizeBiconicCenter;
    if (withCenter) p0.push(0, 0);
    clampParams(p0, O, withCenter);
    var fit = lmFitBiconic(pts, p0, O, withCenter);
    var p = fit.p;
    var Rflat = p[0], Rsteep = p[1], Qflat = p[2], Qsteep = p[3];
    axisFlat = norm180(p[4] * RAD);
    // Enforce canonical flat/steep by radius/power.
    if (Rflat < Rsteep) {
      var tmpR = Rflat; Rflat = Rsteep; Rsteep = tmpR;
      var tmpQ = Qflat; Qflat = Qsteep; Qsteep = tmpQ;
      axisFlat = norm180(axisFlat + 90);
    }
    var out = canonicalizeKPair({
      ok: true,
      method: 'biconic_vertex_centered',
      nPoints: pts.length,
      zoneRadius_mm: radius,
      Rflat_mm: Rflat,
      Rsteep_mm: Rsteep,
      Qflat: Qflat,
      Qsteep: Qsteep,
      z0_mm: p[5],
      centerShiftX_mm: withCenter ? p[6] : 0,
      centerShiftY_mm: withCenter ? p[7] : 0,
      K1_D: (+O.nKerato - 1) * 1000 / Rflat,
      K2_D: (+O.nKerato - 1) * 1000 / Rsteep,
      K1_axis_deg: axisFlat,
      K2_axis_deg: norm180(axisFlat + 90),
      rms_um: fit.stats.rms_um,
      maxAbs_um: fit.stats.maxAbs_um,
      notes: 'Pentacam-like local biconic fit. Best for matching Rh/Rv/axis in regular central corneas.'
    });
    return out;
  }

  function fitDoubleAngle(values, anglesRad) {
    var pts = [];
    for (var i = 0; i < values.length; i++) {
      var v = values[i];
      if (Number.isFinite(v)) pts.push([Math.cos(2 * anglesRad[i]), Math.sin(2 * anglesRad[i]), v]);
    }
    if (pts.length < 12) return { ok: false, reason: 'too_few_samples', n: pts.length };
    var S00 = pts.length, S01 = 0, S02 = 0, S11 = 0, S12 = 0, S22 = 0;
    var T0 = 0, T1 = 0, T2 = 0;
    pts.forEach(function (p) {
      var c = p[0], s = p[1], v = p[2];
      S01 += c; S02 += s; S11 += c * c; S12 += c * s; S22 += s * s;
      T0 += v; T1 += v * c; T2 += v * s;
    });
    var coef = solveLinear([[S00, S01, S02], [S01, S11, S12], [S02, S12, S22]], [T0, T1, T2]);
    if (!coef) return { ok: false, reason: 'singular_double_angle' };
    var mean = coef[0], b = coef[1], c2 = coef[2];
    var amp = Math.sqrt(b * b + c2 * c2);
    var axisSteep = norm180(0.5 * Math.atan2(c2, b) * RAD);
    return {
      ok: true,
      mean_D: mean,
      cyl_D: 2 * amp,
      K1_D: mean - amp,
      K2_D: mean + amp,
      K2_axis_deg: axisSteep,
      K1_axis_deg: norm180(axisSteep + 90),
      b: b,
      c: c2,
      n: pts.length
    };
  }

  function fourierCoefficients(values, anglesRad, maxHarmonic) {
    var out = { a0: NaN, harmonics: {}, n: 0 };
    var good = [];
    for (var i = 0; i < values.length; i++) if (Number.isFinite(values[i])) good.push([anglesRad[i], values[i]]);
    if (good.length < 2 * maxHarmonic + 3) return out;
    var a0 = 0;
    good.forEach(function (p) { a0 += p[1]; });
    a0 /= good.length;
    out.a0 = a0; out.n = good.length;
    for (var h = 1; h <= maxHarmonic; h++) {
      var ac = 0, bs = 0;
      good.forEach(function (p) { ac += p[1] * Math.cos(h * p[0]); bs += p[1] * Math.sin(h * p[0]); });
      ac *= 2 / good.length; bs *= 2 / good.length;
      out.harmonics[h] = { a: ac, b: bs, amplitude: Math.sqrt(ac * ac + bs * bs) };
    }
    return out;
  }

  function axialPowerAtRing(surface, radius, theta, deltaN, elevationSign) {
    var x = radius * Math.cos(theta);
    var y = radius * Math.sin(theta);
    var sag = bilin(surface, x, y);
    if (!Number.isFinite(sag) || radius <= 0) return NaN;
    sag *= elevationSign || 1;
    var curvature = 2 * sag / (radius * radius); // 1/mm, small-angle axial approximation.
    return deltaN * 1000 * curvature;            // D if curvature is 1/mm.
  }

  function fourierRingAstig(surface, opts, domainName, deltaN, elevationSign) {
    var O = cloneDefaults(opts);
    var rings = O.fourierRings_mm || [1, 1.5, 2, 3];
    var results = [];
    for (var r = 0; r < rings.length; r++) {
      var radius = +rings[r];
      var N = +O.fourierNTheta || 360;
      var vals = [], angles = [];
      for (var i = 0; i < N; i++) {
        var th = i * 2 * Math.PI / N;
        angles.push(th);
        vals.push(axialPowerAtRing(surface, radius, th, deltaN, elevationSign));
      }
      var f2 = fitDoubleAngle(vals, angles);
      var fFull = fourierCoefficients(vals, angles, 6);
      if (f2.ok) {
        results.push(canonicalizeKPair({
          ok: true,
          domain: domainName,
          method: 'fourier_axial_ring_' + radius.toFixed(1) + 'mm',
          radius_mm: radius,
          K1_D: f2.K1_D,
          K2_D: f2.K2_D,
          K1_axis_deg: f2.K1_axis_deg,
          K2_axis_deg: f2.K2_axis_deg,
          cyl_D: f2.cyl_D,
          mean_D: f2.mean_D,
          nSamples: f2.n,
          fourier: fFull,
          irregularity_D: fFull.harmonics[3] ? Math.sqrt(
            Math.pow(fFull.harmonics[1] ? fFull.harmonics[1].amplitude : 0, 2) +
            Math.pow(fFull.harmonics[3] ? fFull.harmonics[3].amplitude : 0, 2) +
            Math.pow(fFull.harmonics[4] ? fFull.harmonics[4].amplitude : 0, 2) +
            Math.pow(fFull.harmonics[5] ? fFull.harmonics[5].amplitude : 0, 2) +
            Math.pow(fFull.harmonics[6] ? fFull.harmonics[6].amplitude : 0, 2)
          ) : NaN,
          notes: 'Fourier second harmonic on axial power ring; higher harmonics quantify irregularity/asymmetry.'
        }));
      } else {
        results.push({ ok: false, domain: domainName, method: 'fourier_axial_ring_' + radius.toFixed(1) + 'mm', reason: f2.reason });
      }
    }
    return results;
  }

  function factorial(n) { var v = 1; for (var i = 2; i <= n; i++) v *= i; return v; }
  function zernikeRadial(n, mAbs, rho) {
    if ((n - mAbs) % 2 !== 0) return 0;
    var sum = 0;
    for (var k = 0; k <= (n - mAbs) / 2; k++) {
      var num = Math.pow(-1, k) * factorial(n - k);
      var den = factorial(k) * factorial((n + mAbs) / 2 - k) * factorial((n - mAbs) / 2 - k);
      sum += (num / den) * Math.pow(rho, n - 2 * k);
    }
    return sum;
  }
  function zernikeOSA(n, m, rho, theta) {
    var mAbs = Math.abs(m);
    var R = zernikeRadial(n, mAbs, rho);
    var norm = m === 0 ? Math.sqrt(n + 1) : Math.sqrt(2 * (n + 1));
    if (m === 0) return norm * R;
    if (m > 0) return norm * R * Math.cos(mAbs * theta);
    return norm * R * Math.sin(mAbs * theta);
  }
  function zernikeModeList(maxOrder) {
    var modes = [];
    for (var n = 0; n <= maxOrder; n++) {
      for (var m = -n; m <= n; m += 2) modes.push({ n: n, m: m, key: 'Z_' + n + '_' + m });
    }
    return modes;
  }

  function fitZernikeOPD(opdSurfaceUm, opts) {
    var O = cloneDefaults(opts);
    var radius = (+O.zernikeDiameter_mm || 6) / 2;
    var maxOrder = +O.zernikeMaxOrder || 6;
    var modes = zernikeModeList(maxOrder);
    var nCoef = modes.length;
    var pts = [];
    for (var j = 0; j < opdSurfaceUm.ny; j++) {
      for (var i = 0; i < opdSurfaceUm.nx; i++) {
        var x = opdSurfaceUm.x[i] - (+O.vertexX_mm || 0);
        var y = opdSurfaceUm.y[j] - (+O.vertexY_mm || 0);
        var rr = Math.sqrt(x * x + y * y);
        if (rr > radius) continue;
        var z = opdSurfaceUm.z[j * opdSurfaceUm.nx + i];
        if (Number.isFinite(z)) pts.push([x, y, z]);
      }
    }
    if (pts.length < Math.max(60, nCoef + 5)) return { ok: false, reason: 'too_few_zernike_points', nPoints: pts.length };
    var lin = fitLinear(pts, function (x, y) {
      var rho = Math.sqrt(x * x + y * y) / radius;
      var th = Math.atan2(y, x);
      var arr = new Array(nCoef);
      for (var k = 0; k < nCoef; k++) arr[k] = zernikeOSA(modes[k].n, modes[k].m, rho, th);
      return arr;
    }, nCoef);
    if (!lin.ok) return lin;
    var coef = {};
    for (var c = 0; c < nCoef; c++) coef[modes[c].key] = lin.coef[c];
    var c3 = coef['Z_2_-2'] || 0;
    var c5 = coef['Z_2_2'] || 0;
    var amp = Math.sqrt(c3 * c3 + c5 * c5);
    var cyl = 4 * Math.sqrt(6) * amp / (radius * radius);
    var axisWavefrontMax = norm180(0.5 * Math.atan2(c3, c5) * RAD);
    // For OPD maps generated directly from positive anterior elevation sag
    // W=(n2-n1)z, the astigmatic OPD maximum follows the steeper geometric
    // meridian. If an upstream wavefront module uses the opposite sign, compare
    // axis_wavefront_max_deg and its orthogonal complement explicitly.
    var axisK2Like = axisWavefrontMax;
    return {
      ok: true,
      method: 'zernike_opd_order_' + maxOrder + '_diam_' + (2 * radius).toFixed(1) + 'mm',
      maxOrder: maxOrder,
      diameter_mm: 2 * radius,
      nPoints: pts.length,
      coef_um: coef,
      c_astig_45_um: c3,
      c_astig_0_um: c5,
      astig_amp_um: amp,
      cyl_D: cyl,
      axis_wavefront_max_deg: axisWavefrontMax,
      K2_axis_deg: axisK2Like,
      K1_axis_deg: norm180(axisK2Like + 90),
      notes: 'Zernike astigmatism from OPD generated from surface elevation. K2 axis follows OPD maximum for positive anterior sag; also inspect orthogonal axis if using another wavefront sign convention.'
    };
  }

  function surfaceToOPD(surface, deltaN, elevationSign) {
    var s = normalizeSurface(surface, 'mm');
    if (!s) return null;
    var z = new Float64Array(s.nx * s.ny);
    var sign = elevationSign || 1;
    for (var i = 0; i < z.length; i++) z[i] = Number.isFinite(s.z[i]) ? sign * deltaN * s.z[i] * 1000 : NaN;
    return { x: s.x, y: s.y, z: z, nx: s.nx, ny: s.ny, units: 'um' };
  }

  function addOPD(a, b) {
    if (!a && !b) return null;
    if (!a) return b;
    if (!b) return a;
    var z = new Float64Array(a.nx * a.ny);
    for (var i = 0; i < z.length; i++) {
      var av = a.z[i], bv = b.z[i];
      z[i] = Number.isFinite(av) && Number.isFinite(bv) ? av + bv : NaN;
    }
    return { x: a.x, y: a.y, z: z, nx: a.nx, ny: a.ny, units: 'um' };
  }

  function biconicCurvatureByTheta(fit, theta, which) {
    if (!fit || !fit.ok) return NaN;
    var phi = (fit.K1_axis_deg || fit.axisFlat_deg || 0) * DEG;
    var d = theta - phi;
    var c = Math.cos(d), s = Math.sin(d);
    // Apex normal curvature of a biconic in direction theta.
    var k = (c * c) / fit.Rflat_mm + (s * s) / fit.Rsteep_mm;
    return k;
  }

  function thickLensTotalFromBiconics(frontFit, backFit, opts) {
    var O = cloneDefaults(opts);
    if (!frontFit || !frontFit.ok || !backFit || !backFit.ok) return { ok: false, reason: 'missing_biconic_fits' };
    var t = Number.isFinite(+O.centralThickness_mm) ? +O.centralThickness_mm : NaN;
    if (!Number.isFinite(t) && Number.isFinite(+opts.pachyApex_um)) t = +opts.pachyApex_um / 1000;
    if (!Number.isFinite(t)) t = 0.55;
    var N = 360;
    var vals = [], angles = [];
    for (var i = 0; i < N; i++) {
      var th = i * Math.PI / N; // 0..180 sufficient.
      angles.push(th);
      var cAnt = biconicCurvatureByTheta(frontFit, th);
      var cPost = biconicCurvatureByTheta(backFit, th);
      if (!Number.isFinite(cAnt) || !Number.isFinite(cPost)) { vals.push(NaN); continue; }
      var F1 = (O.nCornea - O.nAir) * 1000 * cAnt;
      var F2 = (O.nAqueous - O.nCornea) * 1000 * cPost;
      var F = F1 + F2 - (t / O.nCornea) * F1 * F2 / 1000; // D; t mm, F D.
      vals.push(F);
    }
    var fit = fitDoubleAngle(vals, angles);
    if (!fit.ok) return fit;
    return canonicalizeKPair({
      ok: true,
      method: 'total_corneal_power_thick_lens_biconic',
      K1_D: fit.K1_D,
      K2_D: fit.K2_D,
      K1_axis_deg: fit.K1_axis_deg,
      K2_axis_deg: fit.K2_axis_deg,
      cyl_D: fit.cyl_D,
      mean_D: fit.mean_D,
      centralThickness_mm: t,
      notes: 'Meridional thick-lens combination from anterior/posterior biconic apex curvatures.'
    });
  }

  function canonicalizeKPair(k) {
    if (!k || !Number.isFinite(+k.K1_D) || !Number.isFinite(+k.K2_D)) return k;
    var out = {};
    Object.keys(k).forEach(function (key) { out[key] = k[key]; });
    var K1 = +out.K1_D, K2 = +out.K2_D;
    var a1 = Number.isFinite(+out.K1_axis_deg) ? norm180(out.K1_axis_deg) : NaN;
    var a2 = Number.isFinite(+out.K2_axis_deg) ? norm180(out.K2_axis_deg) : NaN;
    if (K1 > K2) {
      var t = K1; K1 = K2; K2 = t;
      var ta = a1; a1 = a2; a2 = ta;
      out.swappedToCanonicalK1K2 = true;
    }
    if (!Number.isFinite(a1) && Number.isFinite(a2)) a1 = norm180(a2 + 90);
    if (!Number.isFinite(a2) && Number.isFinite(a1)) a2 = norm180(a1 + 90);
    out.K1_D = K1;
    out.K2_D = K2;
    out.K1_axis_deg = a1;
    out.K2_axis_deg = a2;
    out.cyl_D = Number.isFinite(+out.cyl_D) ? +out.cyl_D : K2 - K1;
    out.axis_deg = out.K2_axis_deg;
    out.flat_axis_deg = out.K1_axis_deg;
    out.steep_axis_deg = out.K2_axis_deg;
    out.convention = 'K1=flat/lowest_power/longest_radius; K2=steep/highest_power/shortest_radius; axes TABO 0..180';
    return out;
  }

  function rowsFromDomain(domain, methods) {
    var rows = [];
    function push(m) {
      if (!m) return;
      if (Array.isArray(m)) { m.forEach(push); return; }
      rows.push({
        domain: domain,
        method: m.method || 'unknown',
        ok: !!m.ok,
        K1_D: Number.isFinite(+m.K1_D) ? +m.K1_D : null,
        K2_D: Number.isFinite(+m.K2_D) ? +m.K2_D : null,
        K1_axis_deg: Number.isFinite(+m.K1_axis_deg) ? norm180(m.K1_axis_deg) : null,
        K2_axis_deg: Number.isFinite(+m.K2_axis_deg) ? norm180(m.K2_axis_deg) : null,
        cyl_D: Number.isFinite(+m.cyl_D) ? +m.cyl_D : null,
        irregularity_D: Number.isFinite(+m.irregularity_D) ? +m.irregularity_D : null,
        notes: m.notes || m.reason || ''
      });
    }
    Object.keys(methods || {}).forEach(function (k) { push(methods[k]); });
    return rows;
  }

  function consensus(rows) {
    var good = rows.filter(function (r) { return r.ok && Number.isFinite(+r.K2_axis_deg) && Number.isFinite(+r.cyl_D); });
    if (!good.length) return { ok: false, reason: 'no_valid_rows' };
    var sx = 0, sy = 0, sw = 0;
    good.forEach(function (r) {
      var w = Math.max(0.05, Math.abs(r.cyl_D));
      var a = 2 * r.K2_axis_deg * DEG;
      sx += w * Math.cos(a); sy += w * Math.sin(a); sw += w;
    });
    var axis = norm180(0.5 * Math.atan2(sy, sx) * RAD);
    var diffs = good.map(function (r) { return Math.abs(angleDiff180(r.K2_axis_deg, axis)); });
    diffs.sort(function (a, b) { return a - b; });
    var medianDiff = diffs[Math.floor(diffs.length / 2)];
    var maxDiff = diffs[diffs.length - 1];
    var cylMean = good.reduce(function (s, r) { return s + r.cyl_D; }, 0) / good.length;
    return {
      ok: true,
      K2_axis_consensus_deg: axis,
      median_abs_axis_disagreement_deg: medianDiff,
      max_abs_axis_disagreement_deg: maxDiff,
      mean_cyl_D: cylMean,
      nMethods: good.length,
      interpretation: maxDiff < 5 ? 'grouped_regular_pattern' : (maxDiff < 15 ? 'moderate_method_disagreement' : 'high_irregularity_or_convention_disagreement')
    };
  }

  function analyze(input) {
    input = input || {};
    var O = cloneDefaults(input.opts || input.options || {});
    var front = normalizeSurface(input.front, input.front && input.front.units);
    var back = normalizeSurface(input.back, input.back && input.back.units);
    if (!front) return { ok: false, reason: 'missing_front_surface' };

    if (input.pachy && Number.isFinite(+input.pachy.apex_um)) O.centralThickness_mm = +input.pachy.apex_um / 1000;
    if (input.metadata && Number.isFinite(+input.metadata.pachyApex_um)) O.centralThickness_mm = +input.metadata.pachyApex_um / 1000;

    var dNFront = O.nCornea - O.nAir;
    var dNBack = O.nAqueous - O.nCornea;

    var anterior = { methods: {} };
    anterior.methods.quadratic = fitQuadraticSurface(front, O);
    anterior.methods.biconic = fitBiconicSurface(front, O);
    anterior.methods.fourierRings = fourierRingAstig(front, O, 'anterior', dNFront, O.frontElevationSign);
    anterior.opd = surfaceToOPD(front, dNFront, O.frontElevationSign);
    anterior.methods.zernikeOPD = anterior.opd ? fitZernikeOPD(anterior.opd, O) : { ok: false, reason: 'no_anterior_opd' };

    var posterior = null;
    var total = { methods: {} };
    var totalOPD = anterior.opd;
    if (back) {
      posterior = { methods: {} };
      posterior.methods.quadratic = fitQuadraticSurface(back, O);
      posterior.methods.biconic = fitBiconicSurface(back, O);
      posterior.methods.fourierRings = fourierRingAstig(back, O, 'posterior', dNBack, O.posteriorElevationSign);
      posterior.opd = surfaceToOPD(back, dNBack, O.posteriorElevationSign);
      posterior.methods.zernikeOPD = posterior.opd ? fitZernikeOPD(posterior.opd, O) : { ok: false, reason: 'no_posterior_opd' };
      totalOPD = addOPD(anterior.opd, posterior.opd);
      total.methods.thickLensBiconic = thickLensTotalFromBiconics(anterior.methods.biconic, posterior.methods.biconic, O);
      total.methods.fourierRings = fourierRingAstigFromCombined(front, back, O);
    }
    total.opd = totalOPD;
    total.methods.zernikeOPD = totalOPD ? fitZernikeOPD(totalOPD, O) : { ok: false, reason: 'no_total_opd' };

    var rows = [];
    rows = rows.concat(rowsFromDomain('anterior', anterior.methods));
    if (posterior) rows = rows.concat(rowsFromDomain('posterior', posterior.methods));
    rows = rows.concat(rowsFromDomain('total', total.methods));

    return {
      ok: true,
      conventions: {
        K1: 'flattest principal meridian = lowest power = longest radius',
        K2: 'steepest principal meridian = highest power = shortest radius',
        axes: 'TABO 0..180. K2 axis is the steep meridian; K1 axis is orthogonal.',
        pentacamNote: 'Pentacam CUR Rh/Rv/Axis fields may report an astigmatism/flat-axis display; preserve raw fields and map explicitly.'
      },
      anterior: anterior,
      posterior: posterior,
      total: total,
      comparisonRows: rows,
      consensus: consensus(rows),
      opts: O
    };
  }

  function fourierRingAstigFromCombined(front, back, opts) {
    var O = cloneDefaults(opts);
    var rings = O.fourierRings_mm || [1, 1.5, 2, 3];
    var results = [];
    for (var r = 0; r < rings.length; r++) {
      var radius = +rings[r];
      var N = +O.fourierNTheta || 360;
      var vals = [], angles = [];
      for (var i = 0; i < N; i++) {
        var th = i * 2 * Math.PI / N;
        var pa = axialPowerAtRing(front, radius, th, O.nCornea - O.nAir, O.frontElevationSign);
        var pp = axialPowerAtRing(back, radius, th, O.nAqueous - O.nCornea, O.posteriorElevationSign);
        angles.push(th);
        vals.push(Number.isFinite(pa) && Number.isFinite(pp) ? pa + pp : NaN);
      }
      var f2 = fitDoubleAngle(vals, angles);
      var fFull = fourierCoefficients(vals, angles, 6);
      if (f2.ok) {
        results.push(canonicalizeKPair({
          ok: true,
          domain: 'total',
          method: 'total_fourier_axial_ring_' + radius.toFixed(1) + 'mm',
          radius_mm: radius,
          K1_D: f2.K1_D,
          K2_D: f2.K2_D,
          K1_axis_deg: f2.K1_axis_deg,
          K2_axis_deg: f2.K2_axis_deg,
          cyl_D: f2.cyl_D,
          mean_D: f2.mean_D,
          fourier: fFull,
          irregularity_D: fFull.harmonics[3] ? Math.sqrt(
            Math.pow(fFull.harmonics[1] ? fFull.harmonics[1].amplitude : 0, 2) +
            Math.pow(fFull.harmonics[3] ? fFull.harmonics[3].amplitude : 0, 2) +
            Math.pow(fFull.harmonics[4] ? fFull.harmonics[4].amplitude : 0, 2) +
            Math.pow(fFull.harmonics[5] ? fFull.harmonics[5].amplitude : 0, 2) +
            Math.pow(fFull.harmonics[6] ? fFull.harmonics[6].amplitude : 0, 2)
          ) : NaN,
          notes: 'Combined anterior+posterior Fourier ring power. Approximate; ray tracing remains final arbiter.'
        }));
      } else {
        results.push({ ok: false, domain: 'total', method: 'total_fourier_axial_ring_' + radius.toFixed(1) + 'mm', reason: f2.reason });
      }
    }
    return results;
  }

  function buildAnalyticToricSurface(opts) {
    opts = opts || {};
    var N = opts.N || 121;
    var half = opts.halfSize_mm || 4;
    var Rflat = opts.Rflat_mm || 7.8;
    var Rsteep = opts.Rsteep_mm || 7.3;
    var axisFlat = (opts.axisFlat_deg || 0) * DEG;
    var x = new Float64Array(N), y = new Float64Array(N), z = new Float64Array(N * N);
    var step = 2 * half / (N - 1);
    for (var i = 0; i < N; i++) { x[i] = -half + i * step; y[i] = -half + i * step; }
    for (var j = 0; j < N; j++) {
      for (var ii = 0; ii < N; ii++) {
        var xx = x[ii], yy = y[j];
        var r2 = xx * xx + yy * yy;
        if (r2 > half * half) { z[j * N + ii] = NaN; continue; }
        var cp = Math.cos(axisFlat), sp = Math.sin(axisFlat);
        var u = xx * cp + yy * sp;
        var v = -xx * sp + yy * cp;
        z[j * N + ii] = 0.5 * (u * u / Rflat + v * v / Rsteep);
      }
    }
    return { x: x, y: y, z: z, nx: N, ny: N, units: 'mm', name: 'analytic_toric' };
  }

  function selfTest() {
    var tests = [];
    function ok(name, cond, detail) { tests.push({ name: name, ok: !!cond, detail: detail || '' }); }
    var s = buildAnalyticToricSurface({ Rflat_mm: 7.8, Rsteep_mm: 7.3, axisFlat_deg: 177.5 });
    var q = fitQuadraticSurface(s, { quadraticZoneRadius_mm: 1.5 });
    ok('quadratic recovers K2 axis', q.ok && Math.abs(angleDiff180(q.K2_axis_deg, 87.5)) < 0.5, JSON.stringify(q));
    var b = fitBiconicSurface(s, { biconicZoneRadius_mm: 1.5, lmMaxIterations: 20 });
    ok('biconic recovers Rflat', b.ok && Math.abs(b.Rflat_mm - 7.8) < 0.05, JSON.stringify(b));
    ok('biconic recovers Rsteep', b.ok && Math.abs(b.Rsteep_mm - 7.3) < 0.05, JSON.stringify(b));
    ok('canonical swap', canonicalizeKPair({ K1_D: 45, K2_D: 43, K1_axis_deg: 90, K2_axis_deg: 0 }).K2_axis_deg === 90, '');
    var metaFlatRh = parsePentacamMetadataCSV('[GENERAL DATA];;\nCornea Front Rh;7.80;\nCornea Front Rv;7.30;\nCornea Front Axis;177.5;\n');
    ok('Pentacam CUR metadata: Rh flat magnitude -> K2 axis orthogonal', Math.abs(angleDiff180(metaFlatRh.K2_axis_deg, 87.5)) < 1e-9 && metaFlatRh.pentacamSimK.Rh_role === 'Rh_is_flat_magnitude', JSON.stringify(metaFlatRh.pentacamSimK));
    var metaSteepRh = parsePentacamMetadataCSV('[GENERAL DATA];;\nCornea Front Rh;7.30;\nCornea Front Rv;7.80;\nCornea Front Axis;58.4;\n');
    ok('Pentacam CUR metadata: Rh steep magnitude but Axis is flat -> K2 axis orthogonal', Math.abs(angleDiff180(metaSteepRh.K1_axis_deg, 58.4)) < 1e-9 && Math.abs(angleDiff180(metaSteepRh.K2_axis_deg, 148.4)) < 1e-9 && metaSteepRh.pentacamSimK.Rh_role === 'Rh_is_steep_magnitude_but_axis_field_still_flat', JSON.stringify(metaSteepRh.pentacamSimK));
    var a = analyze({ front: s, opts: { biconicZoneRadius_mm: 1.5, zernikeDiameter_mm: 3 } });
    ok('analyze ok', a.ok && a.comparisonRows.length > 0, 'rows=' + (a.comparisonRows || []).length);
    return { ok: tests.every(function (t) { return t.ok; }), tests: tests };
  }

  return {
    version: '0.13.0-module-draft',
    analyze: analyze,
    parsePentacamGridCSV: parsePentacamGridCSV,
    parsePentacamMetadataCSV: parsePentacamMetadataCSV,
    canonicalizeKPair: canonicalizeKPair,
    fitQuadraticSurface: fitQuadraticSurface,
    fitBiconicSurface: fitBiconicSurface,
    fitZernikeOPD: fitZernikeOPD,
    fourierRingAstig: fourierRingAstig,
    surfaceToOPD: surfaceToOPD,
    buildAnalyticToricSurface: buildAnalyticToricSurface,
    utils: { norm180: norm180, angleDiff180: angleDiff180, bilin: bilin },
    selfTest: selfTest
  };
});
