// src/tests/smokeTests.js
//
// Extrait de src/app-monolith.js sans modification.
// 1 fonctions (APP=8, DOM=4).

// ============================================================
//  §11 — SMOKE TESTS (application-level, async)
//  Validates the full boot → demo → simulation → analysis chain.
//  Call: APP.runSmokeTests()  or  ?selftest=1  in URL
// ============================================================
async function runSmokeTests() {
  var report = { boot: false, demo: false, simulation: false, toric: false, hoa: false, report: false, notes: /** @type {string[]} */ ([]) };
  var t0 = performance.now();

  // ── 1. Boot ──
  try {
    report.boot = !!(APP.appState && typeof initUIBindings === 'function'
      && typeof readRuntimeConfig === 'function'
      && document.getElementById('tabBar'));
  } catch (e) { console.error('[SMOKE] boot:', e); }

  // ── 2. Demo load ──
  try {
    await loadDemo();
    report.demo = !!(APP.appState.pentacam && APP.appState.pentacam.elevation);
  } catch (e) { console.error('[SMOKE] demo:', e); }

  // ── 3. Minimal simulation ──
  if (report.demo) {
    try {
      var cfgSmoke = readRuntimeConfig();
      cfgSmoke.wavelength = 555;
      cfgSmoke.gridN = 64;
      cfgSmoke.padFactor = 4;
      cfgSmoke.polyEnabled = false;
      validateRuntimeConfig(cfgSmoke);

      var pupilMm = 3.0;
      var grid = buildPupilGrid(pupilMm, cfgSmoke.gridN);
      var ws = createFFTWorkspace(cfgSmoke.gridN, cfgSmoke.padFactor);
      var apod = cfgSmoke.sceEnabled ? buildSCEApod(grid, cfgSmoke) : null;
      var support = prepareOpticsSupport(grid, cfgSmoke, apod, ws);

      var N = cfgSmoke.gridN * cfgSmoke.gridN;
      var residual = new Float64Array(N); // flat OPD, but via real production pipeline

      var bufs = {
        r2: precomputeR2(grid.X, grid.Y, N),
        W: new Float64Array(N),
        psfPoly: new Float64Array(support.m * support.m),
        tmpResamp: new Float64Array(support.m * support.m)
      };

      var metrics = computeOpticalMetricsAtVergence(
        residual, grid, cfgSmoke, 0, support, ws, apod, bufs
      );

      report.simulation = Number.isFinite(metrics.strehl) && metrics.strehl > 0.99;
    } catch (e) {
      console.error('[SMOKE] simulation:', e);
    }
  }

  // ── 4. Toric analysis (dry run) ──
  try {
    if (typeof runToricBenefitAnalysis === 'function' && report.demo) {
      // Set minimal toric config
      var toricEl = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgToricEnable'));
      if (toricEl) toricEl.checked = true;
      await runToricBenefitAnalysis();
      report.toric = !!(APP.appState.toricBenefit);
    }
  } catch (e) { console.error('[SMOKE] toric:', e); }

  // ── 5. HOA analysis (dry run) ──
  try {
    if (typeof runHOAImpactAnalysis === 'function' && report.demo) {
      var hoaEl = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgHOAEnable'));
      if (hoaEl) hoaEl.checked = true;
      await runHOAImpactAnalysis();
      report.hoa = !!(APP.appState.hoaImpact);
    }
  } catch (e) { console.error('[SMOKE] hoa:', e); }

  // ── 6. Report generation ──
  try {
    if (typeof generateReport === 'function' && APP.appState.tf) {
      generateReport();
      var reportEl = /** @type {HTMLElement|null} */ (document.getElementById('reportContent'));
      report.report = !!(reportEl && reportEl.innerHTML && reportEl.innerHTML.length > 100);
      if (!report.report) report.notes.push('report generated but content was empty');
    } else if (report.simulation) {
      report.notes.push('report skipped: no tf data');
    }
  } catch (e) { console.error('[SMOKE] report:', e); }

  var elapsed = ((performance.now() - t0) / 1000).toFixed(2);
  console.log('\n=== Smoke Test Report (' + elapsed + 's) ===');
  Object.keys(report).forEach(function(k) {
    if (k === 'notes') return;
    var v = report[k];
    console.log((v ? '✓' : '✗') + ' ' + k);
  });
  report.notes.forEach(function(note) { console.log('• ' + note); });

  return report;
}
APP.runSmokeTests = runSmokeTests;

