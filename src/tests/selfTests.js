// src/tests/selfTests.js
//
// Extrait de src/app-monolith.js sans modification.
// 1 fonctions (APP=1, DOM=0).

// ============================================================
//  SELF-TESTS — Non-regression mini-suite
//  Call runSelfTests() from the browser console to execute.
// ============================================================

function runSelfTests() {
  var results = [];
  var pass = 0, fail = 0;

  function assert(name, condition, detail) {
    var ok = !!condition;
    results.push({ name: name, pass: ok, detail: detail || '' });
    if (ok) pass++; else fail++;
  }

  function approx(a, b, tol) {
    tol = tol || 1e-6;
    return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < tol;
  }

  // Test 1: OPD nul → Strehl ≈ 1
  (function() {
    var gridN = 64, padFactor = 4, pupilDiam = 4.0, wl = 0.555;
    var grid = buildPupilGrid(pupilDiam, gridN);
    var N = gridN * gridN;
    var W = new Float64Array(N);
    var m = gridN * padFactor, sz = m * m;
    var ws = { m: m, re: new Float64Array(sz), im: new Float64Array(sz), psf: new Float64Array(sz) };
    var psfDL = psfFromWavefront(new Float64Array(N), grid.mask, gridN, wl * 1e-3, padFactor, ws, null);
    var psfFlat = psfFromWavefront(W, grid.mask, gridN, wl * 1e-3, padFactor, ws, null);
    var sr = strehlRatio(psfFlat, psfDL);
    assert('Flat OPD → Strehl ≈ 1', approx(sr, 1.0, 0.01), 'Strehl=' + sr.toFixed(6));
  })();

  // Test 2: Pure defocus → iolPowerCentral coherent
  // Zernike Z2^0 = a3·√3·(2ρ²−1).  Fit model W = a0 + c·r².
  // ⇒ c = 2·a3·√3/R², power = 2c = 4·a3·√3/R².
  // With a3=0.5 µm, R=2 mm: power = 4×0.5×√3/4 = √3/2 ≈ 0.8660 D.
  (function() {
    var gridN = 64, pupilDiam = 4.0;
    var grid = buildPupilGrid(pupilDiam, gridN);
    var N = gridN * gridN, r = pupilDiam / 2;
    var W = new Float64Array(N);
    var a3 = 0.5;
    var expectedPower = 4 * a3 * Math.sqrt(3) / (r * r);
    for (var iy = 0; iy < gridN; iy++)
      for (var ix = 0; ix < gridN; ix++) {
        var idx = iy * gridN + ix;
        if (!grid.mask[idx]) continue;
        var rho2 = (grid.X[idx] * grid.X[idx] + grid.Y[idx] * grid.Y[idx]) / (r * r);
        W[idx] = a3 * Math.sqrt(3) * (2 * rho2 - 1);
      }
    var pw = iolPowerCentral(W, grid.X, grid.Y, grid.mask, N, r);
    assert('Pure defocus → power ≈ √3/2 D', approx(pw.power, expectedPower, 0.05),
      'power=' + (pw.power||NaN).toFixed(4) + ' expected=' + expectedPower.toFixed(4));
  })();

  // Test 3: iolPowerCentral stable with sub-mask
  (function() {
    var gridN = 64, pupilDiam = 6.0;
    var grid = buildPupilGrid(pupilDiam, gridN);
    var N = gridN * gridN, r = pupilDiam / 2;
    var W = new Float64Array(N);
    for (var iy = 0; iy < gridN; iy++)
      for (var ix = 0; ix < gridN; ix++) {
        var idx = iy * gridN + ix;
        if (!grid.mask[idx]) continue;
        var rho2 = (grid.X[idx] * grid.X[idx] + grid.Y[idx] * grid.Y[idx]) / (r * r);
        W[idx] = 0.3 * Math.sqrt(3) * (2 * rho2 - 1);
      }
    var pw1 = iolPowerCentral(W, grid.X, grid.Y, grid.mask, N, 1.0);
    var pw2 = iolPowerCentral(W, grid.X, grid.Y, grid.mask, N, 1.5);
    assert('iolPowerCentral stable r=1.0 vs 1.5', approx(pw1.power, pw2.power, 0.1),
      'r1.0=' + (pw1.power||NaN).toFixed(4) + ' r1.5=' + (pw2.power||NaN).toFixed(4));
  })();

  // Test 4: Resampling preserves quadratic
  (function() {
    var nx = 51, ny = 51, diam = 6.0, dx = diam / (nx - 1);
    var xArr = [], yArr = [];
    for (var i = 0; i < nx; i++) xArr.push(-diam / 2 + i * dx);
    for (var j = 0; j < ny; j++) yArr.push(-diam / 2 + j * dx);
    var w = new Float64Array(nx * ny);
    for (var iy = 0; iy < ny; iy++)
      for (var ix = 0; ix < nx; ix++) w[iy * nx + ix] = 0.1 * (xArr[ix] * xArr[ix] + yArr[iy] * yArr[iy]);
    var data = { x: Float64Array.from(xArr), y: Float64Array.from(yArr), w: w, nx: nx, ny: ny };
    var res = resampleToUniformGrid(data);
    var cx = Math.floor(res.nx / 2), cy = Math.floor(res.ny / 2);
    var cv = res.w[cy * res.nx + cx];
    assert('Resampling preserves quadratic center ≈ 0', Math.abs(cv) < 0.05, 'center=' + cv.toFixed(6));
  })();

  // Test 5: Synthetic cornea thickness > 0 everywhere
  (function() {
    var cornea = buildReferenceBiconicCornea({ diameterMm: 10, gridN: 101, thicknessMm: 0.55 });
    var brfZ = cornea.backRelFront.z;
    var minT = Infinity, negCount = 0;
    for (var i = 0; i < brfZ.length; i++) {
      if (!Number.isFinite(brfZ[i])) continue;
      if (brfZ[i] < minT) minT = brfZ[i];
      if (brfZ[i] <= 0) negCount++;
    }
    assert('Synthetic cornea: thickness > 0', negCount === 0 && minT > 0.05,
      'min=' + (minT * 1000).toFixed(1) + 'µm neg=' + negCount);
  })();

  // Test 6: Toric fraction = 0 → no change
  (function() {
    var gridN = 64, pupilDiam = 4.0;
    var grid = buildPupilGrid(pupilDiam, gridN);
    var N = gridN * gridN, r = pupilDiam / 2;
    var W_before = new Float64Array(N);
    for (var i = 0; i < N; i++) W_before[i] = grid.mask[i] ? 0.1 * Math.random() : 0;
    var W_after = W_before.slice();
    var toricFrac = 0.0;
    for (var j = 0; j < N; j++) {
      if (!grid.mask[j]) continue;
      var rho2 = (grid.X[j] * grid.X[j] + grid.Y[j] * grid.Y[j]) / (r * r);
      var theta = Math.atan2(grid.Y[j], grid.X[j]);
      W_after[j] += toricFrac * 2.0 * rho2 * Math.cos(2 * (theta - Math.PI / 2));
    }
    var maxDiff = 0;
    for (var k = 0; k < N; k++) { var d = Math.abs(W_after[k] - W_before[k]); if (d > maxDiff) maxDiff = d; }
    assert('Toric fraction=0 → no modification', maxDiff < 1e-15, 'maxDiff=' + maxDiff.toExponential(3));
  })();

  // Test: signed object vergence convention
  // With r in mm and OPD in µm:
  //   L = -2 D should add +1 µm/mm² of quadratic defocus
  //   L = +2 D should add -1 µm/mm² of quadratic defocus
  (function() {
    var gridN = 64, pupilDiam = 4.0;
    var grid = buildPupilGrid(pupilDiam, gridN);
    var N = gridN * gridN;

    var opdNear = objectVergenceOPD(grid.X, grid.Y, N, -2.0);
    var fitNear = fitPistonTiltDefocus(opdNear, grid.X, grid.Y, grid.mask, N);

    var opdPlus = objectVergenceOPD(grid.X, grid.Y, N, +2.0);
    var fitPlus = fitPistonTiltDefocus(opdPlus, grid.X, grid.Y, grid.mask, N);

    assert(
      'Signed vergence: -2D -> +1 µm/mm², +2D -> -1 µm/mm²',
      approx(fitNear.coeff[3], +1.0, 0.02) && approx(fitPlus.coeff[3], -1.0, 0.02),
      'a3(-2D)=' + fitNear.coeff[3].toFixed(4) + ', a3(+2D)=' + fitPlus.coeff[3].toFixed(4)
    );
  })();

  // Summary
  console.log('\n=== Self-Test Results ===');
  for (var ri = 0; ri < results.length; ri++) {
    var r = results[ri];
    console.log((r.pass ? '✓' : '✗') + ' ' + r.name + (r.detail ? '  (' + r.detail + ')' : ''));
  }
  console.log('Pass: ' + pass + '/' + (pass + fail));
  return { pass: pass, fail: fail, total: pass + fail, results: results };
}
APP.runSelfTests = runSelfTests;

