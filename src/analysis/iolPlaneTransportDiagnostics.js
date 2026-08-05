'use strict';
// AIOLsci R251 — additive diagnostics for transported pupil fields and PSFs.
// No optical kernel is modified. Intended for shadow/debug use only.
(function (root) {
  function _finite(v) { return Number.isFinite(+v); }
  function _pct(sorted, p) {
    if (!sorted.length) return NaN;
    var i = Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))));
    return sorted[i];
  }
  function _stats(values) {
    var a = [];
    for (var i = 0; i < values.length; i++) if (_finite(values[i])) a.push(+values[i]);
    a.sort(function (x, y) { return x - y; });
    var sum = 0, sum2 = 0;
    for (var j = 0; j < a.length; j++) { sum += a[j]; sum2 += a[j] * a[j]; }
    var mean = a.length ? sum / a.length : NaN;
    var variance = a.length ? Math.max(0, sum2 / a.length - mean * mean) : NaN;
    return {
      n: a.length, min: a.length ? a[0] : NaN, p05: _pct(a, 0.05), p50: _pct(a, 0.50),
      p95: _pct(a, 0.95), p99: _pct(a, 0.99), max: a.length ? a[a.length - 1] : NaN,
      mean: mean, sd: Math.sqrt(variance), cv: mean ? Math.sqrt(variance) / Math.abs(mean) : NaN
    };
  }
  function _assertSquare(arr, n, name) {
    if (!arr || typeof arr.length !== 'number' || arr.length !== n * n) {
      throw new Error(name + ' length must equal n*n (' + (n * n) + '), got ' + (arr && arr.length));
    }
  }
  function maskDiagnostics(mask, n) {
    _assertSquare(mask, n, 'mask');
    var N = n * n, on = 0, minX = n, maxX = -1, minY = n, maxY = -1;
    var even = 0, odd = 0, ne = 0, no = 0, perimeter = 0;
    for (var y = 0; y < n; y++) for (var x = 0; x < n; x++) {
      var k = y * n + x;
      if (mask[k]) {
        on++; if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
        if ((x + y) & 1) { odd++; no++; } else { even++; ne++; }
        if (x === 0 || !mask[k - 1]) perimeter++;
        if (x === n - 1 || !mask[k + 1]) perimeter++;
        if (y === 0 || !mask[k - n]) perimeter++;
        if (y === n - 1 || !mask[k + n]) perimeter++;
      }
    }
    var seen = new Uint8Array(N), components = 0, sizes = [];
    var q = new Int32Array(N);
    for (var s = 0; s < N; s++) if (mask[s] && !seen[s]) {
      components++; var h = 0, t = 0, size = 0; q[t++] = s; seen[s] = 1;
      while (h < t) {
        var p = q[h++], py = (p / n) | 0, px = p - py * n; size++;
        var nb;
        if (px > 0) { nb = p - 1; if (mask[nb] && !seen[nb]) { seen[nb] = 1; q[t++] = nb; } }
        if (px + 1 < n) { nb = p + 1; if (mask[nb] && !seen[nb]) { seen[nb] = 1; q[t++] = nb; } }
        if (py > 0) { nb = p - n; if (mask[nb] && !seen[nb]) { seen[nb] = 1; q[t++] = nb; } }
        if (py + 1 < n) { nb = p + n; if (mask[nb] && !seen[nb]) { seen[nb] = 1; q[t++] = nb; } }
      }
      sizes.push(size);
    }
    // Flood-fill background from array boundary; unvisited zero cells are interior holes.
    var bg = new Uint8Array(N), hh = 0, tt = 0;
    function pushBg(k) { if (!mask[k] && !bg[k]) { bg[k] = 1; q[tt++] = k; } }
    for (var i = 0; i < n; i++) { pushBg(i); pushBg((n - 1) * n + i); pushBg(i * n); pushBg(i * n + n - 1); }
    while (hh < tt) {
      var pp = q[hh++], yy = (pp / n) | 0, xx = pp - yy * n, nn;
      if (xx > 0) { nn = pp - 1; if (!mask[nn] && !bg[nn]) { bg[nn] = 1; q[tt++] = nn; } }
      if (xx + 1 < n) { nn = pp + 1; if (!mask[nn] && !bg[nn]) { bg[nn] = 1; q[tt++] = nn; } }
      if (yy > 0) { nn = pp - n; if (!mask[nn] && !bg[nn]) { bg[nn] = 1; q[tt++] = nn; } }
      if (yy + 1 < n) { nn = pp + n; if (!mask[nn] && !bg[nn]) { bg[nn] = 1; q[tt++] = nn; } }
    }
    var holes = 0;
    for (var z = 0; z < N; z++) if (!mask[z] && !bg[z]) holes++;
    var bboxArea = maxX >= minX ? (maxX - minX + 1) * (maxY - minY + 1) : 0;
    return {
      n: n, nOn: on, fillFraction_pct: 100 * on / N, components: components,
      componentSizes: sizes.sort(function (a, b) { return b - a; }), interiorHoleCells: holes,
      interiorHoles_pctOfMask: on ? 100 * holes / on : NaN,
      bbox: { minX: minX, maxX: maxX, minY: minY, maxY: maxY, area: bboxArea },
      bboxFill_pct: bboxArea ? 100 * on / bboxArea : NaN,
      pixelPerimeter: perimeter,
      circularityApprox: perimeter ? 4 * Math.PI * on / (perimeter * perimeter) : NaN,
      parityCheckerboardIndex: on ? Math.abs(even - odd) / on : NaN
    };
  }
  function weightDiagnostics(weights, mask, n) {
    _assertSquare(weights, n, 'weights'); _assertSquare(mask, n, 'mask');
    var vals = [], zeroInside = 0, even = 0, odd = 0, ne = 0, no = 0;
    for (var y = 0; y < n; y++) for (var x = 0; x < n; x++) {
      var k = y * n + x; if (!mask[k]) continue;
      var v = +weights[k]; if (!_finite(v) || v <= 0) zeroInside++; else vals.push(v);
      if ((x + y) & 1) { if (_finite(v)) { odd += v; no++; } }
      else { if (_finite(v)) { even += v; ne++; } }
    }
    var me = ne ? even / ne : NaN, mo = no ? odd / no : NaN;
    return {
      values: _stats(vals), zeroOrInvalidInsideMask: zeroInside,
      zeroOrInvalidInsideMask_pct: vals.length + zeroInside ? 100 * zeroInside / (vals.length + zeroInside) : NaN,
      parityCheckerboardIndex: _finite(me) && _finite(mo) && (Math.abs(me) + Math.abs(mo))
        ? Math.abs(me - mo) / (0.5 * (Math.abs(me) + Math.abs(mo))) : NaN
    };
  }
  function phaseStepDiagnostics(W, mask, n, wavelength_um) {
    _assertSquare(W, n, 'W'); _assertSquare(mask, n, 'mask');
    var steps = [], aboveHalf = 0, edges = 0, lam = +wavelength_um;
    if (!(lam > 0)) throw new Error('wavelength_um must be positive');
    function add(a, b) {
      if (!mask[a] || !mask[b] || !_finite(W[a]) || !_finite(W[b])) return;
      var d = Math.abs(W[a] - W[b]) / lam; steps.push(d); edges++; if (d > 0.5) aboveHalf++;
    }
    for (var y = 0; y < n; y++) for (var x = 0; x < n; x++) {
      var k = y * n + x; if (x + 1 < n) add(k, k + 1); if (y + 1 < n) add(k, k + n);
    }
    var s = _stats(steps);
    s.nEdges = edges; s.edgesAboveHalfWave = aboveHalf;
    s.edgesAboveHalfWave_pct = edges ? 100 * aboveHalf / edges : NaN;
    s.units = 'waves_per_pixel';
    return s;
  }
  function psfDiagnostics(psf, m) {
    _assertSquare(psf, m, 'psf');
    var sum = 0, max = 0, edge = 0, even = 0, odd = 0;
    var edgeBand = Math.max(1, Math.round(m * 0.05));
    for (var y = 0; y < m; y++) for (var x = 0; x < m; x++) {
      var k = y * m + x, v = _finite(psf[k]) ? +psf[k] : 0;
      sum += v; if (v > max) max = v;
      if (x < edgeBand || x >= m - edgeBand || y < edgeBand || y >= m - edgeBand) edge += v;
      if ((x + y) & 1) odd += v; else even += v;
    }
    return {
      m: m, length: psf.length, sum: sum, max: max,
      edgeEnergy_pct: sum ? 100 * edge / sum : NaN,
      parityCheckerboardIndex: sum ? Math.abs(even - odd) / sum : NaN
    };
  }
  function validateArrayContract(field, cfg, psf, psfM) {
    var g = field && field.grid || {}, n = +(g.n || g.gridN || 0), issues = [];
    if (!Number.isInteger(n) || n < 2) issues.push('invalid field.grid.n');
    var N = n * n;
    [['corneaOPD_um', field && field.corneaOPD_um], ['mask', field && field.mask],
     ['amplitude', field && field.amplitude], ['XLocal', g.XLocal], ['YLocal', g.YLocal],
     ['XWorld', g.XWorld], ['YWorld', g.YWorld]].forEach(function (p) {
       if (!p[1] || p[1].length !== N) issues.push(p[0] + ' length != n*n');
     });
    if (cfg && +cfg.gridN !== n) issues.push('cfg.gridN (' + cfg.gridN + ') != field n (' + n + ')');
    if (psf && Number.isInteger(psfM) && psf.length !== psfM * psfM) issues.push('psf length != psfM^2');
    return { ok: issues.length === 0, n: n, N: N, issues: issues };
  }
  function capture(label, data) {
    var rec = { label: label, timestamp: new Date().toISOString(), data: data };
    if (root) {
      if (!root.__AIOLSCI_R251_CAPTURES) root.__AIOLSCI_R251_CAPTURES = [];
      root.__AIOLSCI_R251_CAPTURES.push(rec);
    }
    return rec;
  }
  var API = {
    maskDiagnostics: maskDiagnostics,
    weightDiagnostics: weightDiagnostics,
    phaseStepDiagnostics: phaseStepDiagnostics,
    psfDiagnostics: psfDiagnostics,
    validateArrayContract: validateArrayContract,
    capture: capture
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (root) root.AIOLsciTransportDiagnostics = API;
})(typeof globalThis !== 'undefined' ? globalThis : this);
