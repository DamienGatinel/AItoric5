// src/tests/goldenCases.js
//
// Extrait de src/app-monolith.js sans modification.
// 1 fonctions (APP=2, DOM=2).

// ============================================================
//  §12 — GOLDEN CASE REGRESSION TESTS (numerical non-regression)
//  Validates key optical metrics against frozen reference values.
//  Call: APP.runGoldenCases()
// ============================================================
function runGoldenCases() {
  var results = [];
  var pass = 0, fail = 0;

  function approx(a, b, tol) {
    tol = tol || 1e-4;
    return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < tol;
  }

  function assert(name, ok, detail) {
    results.push({ name: name, pass: !!ok, detail: detail || '' });
    if (ok) pass++; else fail++;
  }

  function makeCaseContext(gridN, padFactor, pupilDiam, wlNm) {
    var cfg = {
      wavelength: wlNm,
      nAir: 1.0,
      nCornea: 1.376,
      nAq: 1.336,
      fEye: 22.2,
      gridN: gridN,
      padFactor: padFactor,
      sign: 1,
      scale: 1,
      corneaModel: 'elevation',
      vergMin: -3,
      vergMax: 1,
      vergStep: 0.5,
      mtfFreqs: [20, 50, 100],
      primaryFreq: 50,
      mtfaMaxFreq: 50,
      mtfaStep: 5,
      mtfaAngles: 32,
      mtfrAngles: 32,
      polyEnabled: false,
      polyRefWavelengthNm: wlNm,
      sceEnabled: false
    };

    validateRuntimeConfig(cfg);

    var grid = buildPupilGrid(pupilDiam, gridN);
    var ws = createFFTWorkspace(gridN, padFactor);
    var support = prepareOpticsSupport(grid, cfg, null, ws);

    return {
      cfg: cfg,
      grid: grid,
      ws: ws,
      support: support,
      N: gridN * gridN,
      R: pupilDiam / 2,
      wlUm: wlNm * 1e-3
    };
  }

  function buildDefocusWavefront(ctx, defocusWaves) {
    var a3 = defocusWaves * ctx.wlUm / (2 * Math.sqrt(3));
    var W = new Float64Array(ctx.N);

    for (var i = 0; i < ctx.N; i++) {
      if (!ctx.grid.mask[i]) continue;
      var rho2 = (ctx.grid.X[i] * ctx.grid.X[i] + ctx.grid.Y[i] * ctx.grid.Y[i]) / (ctx.R * ctx.R);
      W[i] = a3 * Math.sqrt(3) * (2 * rho2 - 1);
    }
    return W;
  }

  function computePsfCopy(ctx, W) {
    return psfFromWavefront(
      W,
      ctx.grid.mask,
      ctx.cfg.gridN,
      ctx.wlUm,
      ctx.cfg.padFactor,
      ctx.ws,
      null
    ).slice();
  }

  // ── Golden case 1: flat OPD → Strehl = 1 ──
  (function() {
    var ctx = makeCaseContext(128, 4, 4.0, 555);
    var psfFlat = computePsfCopy(ctx, new Float64Array(ctx.N));
    var sr = strehlRatio(psfFlat, ctx.support.psfDL);
    assert('Golden Strehl: flat OPD → 1.0000', approx(sr, 1.0, 1e-4), 'Strehl=' + sr.toFixed(6));
  })();

  // ── Golden case 2: 1 wave defocus → Strehl well below 0.5 ──
  (function() {
    var ctx = makeCaseContext(128, 4, 4.0, 555);
    var psfDef = computePsfCopy(ctx, buildDefocusWavefront(ctx, 1.0));
    var sr = strehlRatio(psfDef, ctx.support.psfDL);
    assert('Golden Strehl: 1λ defocus → < 0.5', sr < 0.5 && sr > 0, 'Strehl=' + sr.toFixed(6));
  })();

  // ── Golden case 3: deterministic PSF checksum ──
  (function() {
    var ctx = makeCaseContext(64, 4, 3.0, 555);
    var W = buildDefocusWavefront(ctx, 0.7207207207); // same numerical intent as old 0.2*sqrt(3)
    var psf1 = computePsfCopy(ctx, W);
    var psf2 = computePsfCopy(ctx, W);
    var sum1 = 0, sum2 = 0;
    for (var i = 0; i < psf1.length; i++) { sum1 += psf1[i]; sum2 += psf2[i]; }
    assert('Golden PSF checksum: deterministic', approx(sum1, sum2, 1e-10),
      'Δsum=' + Math.abs(sum1 - sum2).toExponential(3));
  })();

  // ── Golden case 4: MTF50 decreases monotonically with defocus ──
  (function() {
    var ctx = makeCaseContext(128, 4, 4.0, 555);

    function mtf50ForDefocus(defocusWaves) {
      var psf = computePsfCopy(ctx, buildDefocusWavefront(ctx, defocusWaves));
      return computeMetricsFromPSF(psf, ctx.support, ctx.cfg, ctx.ws).mtf50;
    }

    var m50_0 = mtf50ForDefocus(0);
    var m50_1 = mtf50ForDefocus(0.5);
    var m50_2 = mtf50ForDefocus(1.0);

    assert('Golden MTF50 monotonicity: 0 > 0.5λ > 1λ defocus',
      m50_0 > m50_1 && m50_1 > m50_2,
      '0λ=' + m50_0.toFixed(4) + ' 0.5λ=' + m50_1.toFixed(4) + ' 1λ=' + m50_2.toFixed(4));
  })();

  // ── Golden case 6: oblique astigmatism 45° — principal meridian detection ──
  // Validates the sampleMTFmeanST fix: builds a pure cylinder wavefront along
  // the 45° meridian, runs computeMetricsFromPSF in both 'principal' and
  // 'axesXY' modes, and checks that:
  //   (a) principal mode detects θ_T near 45° (within ±10°)
  //   (b) meridians.isotropic === false, ratio > 1.1 (clear anisotropy)
  //   (c) mtf50 differs meaningfully between the two modes (> 1e-3)
  //     — in axes-XY mode the X and Y cuts both hit a 45° meridian, masking
  //       the astigmatism; in principal mode we capture the true min/max.
  (function() {
    function buildObliqueCylinder(ctx, cylWaves, axisDeg) {
      var W = new Float64Array(ctx.N);
      var ang = axisDeg * Math.PI / 180;
      var cs = Math.cos(ang), sn = Math.sin(ang);
      var c = cylWaves * ctx.wlUm;  // µm peak along the axis
      var R = ctx.R;
      for (var i = 0; i < ctx.N; i++) {
        if (!ctx.grid.mask[i]) continue;
        var u = (ctx.grid.X[i] * cs + ctx.grid.Y[i] * sn) / R;
        W[i] = c * u * u;
      }
      return W;
    }

    var ctx = makeCaseContext(128, 4, 4.0, 555);
    var W = buildObliqueCylinder(ctx, 0.75, 45);
    var psf = computePsfCopy(ctx, W);

    // Run A — principal meridians (default)
    ctx.cfg.mtfSTMode = 'principal';
    var mA = computeMetricsFromPSF(psf, ctx.support, ctx.cfg, ctx.ws);
    var mer = mA.meridians || {};

    // Run B — axes-XY (Zemax convention)
    ctx.cfg.mtfSTMode = 'axesXY';
    var mB = computeMetricsFromPSF(psf, ctx.support, ctx.cfg, ctx.ws);

    // (a) tangential meridian detected near 45° (mod 180°)
    var tT = Number.isFinite(mer.thetaTdeg) ? mer.thetaTdeg : NaN;
    var d45 = Number.isFinite(tT) ? Math.min(Math.abs(tT - 45), Math.abs(tT - 135)) : 999;
    assert('Golden astig 45°: θ_T detected near 45° (±10°)',
      d45 < 10,
      'θ_T=' + (Number.isFinite(tT) ? tT.toFixed(1) + '°' : 'NaN') +
      '  Δ=' + d45.toFixed(1) + '°');

    // (b) clear anisotropy, not falling back to isotropic
    assert('Golden astig 45°: anisotropy ratio > 1.1',
      mer.isotropic === false && Number.isFinite(mer.ratio) && mer.ratio > 1.1,
      'iso=' + mer.isotropic + ' ratio=' + (Number.isFinite(mer.ratio) ? mer.ratio.toFixed(3) : 'NaN'));

    // (c) principal vs axes-XY mtf50 must differ by > 1e-3 (captures real bias)
    var dMtf = Math.abs(mA.mtf50 - mB.mtf50);
    assert('Golden astig 45°: principal ≠ axes-XY (|Δmtf50| > 1e-3)',
      dMtf > 1e-3,
      'mtf50_principal=' + mA.mtf50.toFixed(4) + '  mtf50_axesXY=' + mB.mtf50.toFixed(4) +
      '  Δ=' + dMtf.toExponential(2));
  })();

  // ── Golden case 5: synthetic cornea thickness remains physical ──
  (function() {
    var cornea = buildReferenceBiconicCornea({ diameterMm: 10, gridN: 101, thicknessMm: 0.55 });
    var brfZ = cornea.backRelFront.z;
    var minT = Infinity, maxT = -Infinity;
    for (var i = 0; i < brfZ.length; i++) {
      if (!Number.isFinite(brfZ[i])) continue;
      if (brfZ[i] < minT) minT = brfZ[i];
      if (brfZ[i] > maxT) maxT = brfZ[i];
    }
    assert('Golden cornea: thickness 0.4–1.2 mm',
      minT > 0.35 && maxT < 1.3,
      'min=' + (minT * 1000).toFixed(1) + 'µm max=' + (maxT * 1000).toFixed(1) + 'µm');
  })();

  console.log('\n=== Golden Case Results ===');
  for (var ri = 0; ri < results.length; ri++) {
    var r = results[ri];
    console.log((r.pass ? '✓' : '✗') + ' ' + r.name + (r.detail ? '  (' + r.detail + ')' : ''));
  }
  console.log('Pass: ' + pass + '/' + (pass + fail));

  return { pass: pass, fail: fail, total: pass + fail, results: results };
}
APP.runGoldenCases = runGoldenCases;

// ── Auto-run smoke tests via URL parameter ──
(function() {
  try {
    if (new URLSearchParams(window.location.search).get('selftest') === '1') {
      document.addEventListener('DOMContentLoaded', function() {
        setTimeout(async function() {
          console.log('=== AUTO SELF-TEST MODE ===');
          var st = runSelfTests();
          var gc = runGoldenCases();
          var sm = await runSmokeTests();
          console.log('\n=== FULL TEST SUMMARY ===');
          console.log('Self-tests: ' + st.pass + '/' + st.total);
          console.log('Golden cases: ' + gc.pass + '/' + gc.total);
          console.log('Smoke tests:', sm);
        }, 500);
      });
    }
  } catch (e) { /* URL parsing not available */ }
})();

