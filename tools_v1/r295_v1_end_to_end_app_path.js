'use strict';
// ============================================================================
//  r295_v1_end_to_end_app_path.js — THE TEST THAT SHOULD HAVE EXISTED.
//
//  Every gate so far builds its own corneal wavefront (W = −rt.opl_um) and its
//  own cfg. The APPLICATION does neither: it calls getCurrentCorneaResult() and
//  passes `corneaResult.opl_um` straight into simulateResidualCase(), with the
//  propagation selector set to 'iol_plane_raybundle'.
//
//  That difference is why 25 green suites coexisted with a v1 branch that had
//  NEVER produced a single result in the running application. Three separate
//  defects hid behind it — an unresolved ELP, a runtime gate that refused the
//  normal configuration, and a corneal-wavefront sign convention mismatch —
//  and each was only found by a user clicking Run.
//
//  This gate runs the REAL production entry point, on the REAL application data
//  path, through the v1 branch, and asserts that a usable result comes out.
//
//    A  the app's own corneal result feeds simulateResidualCase() without error
//    B  the v1 model is the one that actually ran (not a silent legacy fallback)
//    C  the result is USABLE: through-focus rows, finite residual, a real PSF
//    D  the atomic run context finalised
//    E  the physics is sane: converging beam, cylinder of the right order
//    F  a cornea-only / no-ELP configuration still fails CLOSED, with a reason
//
//  Exit != 0 on any failure.
// ============================================================================
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.resolve(process.argv[2] || path.join(__dirname, '..'));

// ---- load the page exactly as the browser does -----------------------------
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const scripts = [];
const re = /<script[^>]+src\s*=\s*"([^"]+)"/g;
let m;
while ((m = re.exec(html)) !== null) {
  const raw = m[1].split('?')[0];
  if (!/^https?:/.test(raw)) scripts.push(raw);
}
function stubEl() {
  return { style: {}, dataset: {}, classList: { add(){}, remove(){}, toggle(){}, contains(){ return false; } },
    children: [], value: '', textContent: '', innerHTML: '', checked: false, disabled: false,
    appendChild(c){ this.children.push(c); return c; }, removeChild(){}, setAttribute(){},
    getAttribute(){ return null; }, removeAttribute(){}, addEventListener(){}, removeEventListener(){},
    querySelector(){ return null; }, querySelectorAll(){ return []; }, getContext(){ return null; },
    focus(){}, blur(){}, click(){}, insertBefore(){}, remove(){} };
}
const _els = {};
const sandbox = {};
sandbox.window = sandbox; sandbox.self = sandbox; sandbox.globalThis = sandbox;
sandbox.console = { log(){}, info(){}, warn(){}, error(){}, debug(){} };   // quiet
sandbox.setTimeout = setTimeout; sandbox.clearTimeout = clearTimeout;
sandbox.setInterval = () => 0; sandbox.clearInterval = () => {};
sandbox.requestAnimationFrame = cb => setTimeout(cb, 0);
sandbox.navigator = { userAgent: 'r295', language: 'fr' };
sandbox.location = { href: 'file://' + ROOT + '/index.html', search: '', hash: '' };
sandbox.performance = { now: () => Date.now() };
sandbox.document = {
  readyState: 'loading', documentElement: stubEl(), body: stubEl(), head: stubEl(),
  getElementById(id) { return Object.prototype.hasOwnProperty.call(_els, id) ? _els[id] : null; },
  querySelector(){ return null; }, querySelectorAll(){ return []; },
  getElementsByClassName(){ return []; }, getElementsByTagName(){ return []; },
  createElement(){ return stubEl(); }, createElementNS(){ return stubEl(); },
  createTextNode(){ return stubEl(); }, createDocumentFragment(){ return stubEl(); },
  addEventListener(){}, removeEventListener(){}, cookie: ''
};
sandbox.localStorage = { _d:{}, getItem(k){ return this._d[k]===undefined?null:this._d[k]; },
  setItem(k,v){ this._d[k]=String(v); }, removeItem(k){ delete this._d[k]; }, clear(){ this._d={}; } };
sandbox.sessionStorage = sandbox.localStorage;
sandbox.fetch = () => Promise.reject(new Error('no network'));
sandbox.Worker = function(){ throw new Error('no workers'); };
sandbox.URL = URL; sandbox.Blob = function(){};
sandbox.matchMedia = () => ({ matches:false, addListener(){}, removeListener(){}, addEventListener(){} });
sandbox.alert = () => {}; sandbox.confirm = () => false;
sandbox.getComputedStyle = () => ({ getPropertyValue(){ return ''; } });
sandbox.Image = function(){ return stubEl(); };
sandbox.CustomEvent = function(){}; sandbox.Event = function(){};
sandbox.crypto = { getRandomValues(a){ for (let i=0;i<a.length;i++) a[i]=0; return a; } };
const ctx = vm.createContext(sandbox);
scripts.forEach(s => {
  const f = path.join(ROOT, s);
  if (!fs.existsSync(f)) return;
  try { vm.runInContext(fs.readFileSync(f, 'utf8'), ctx, { filename: s, timeout: 20000 }); } catch (_e) {}
});

let failures = 0, checks = 0;
function gate(name, cond, detail) {
  checks++;
  const ok = !!cond;
  if (!ok) failures++;
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}\n`);
  return ok;
}
function setUI(map) {
  Object.keys(_els).forEach(k => delete _els[k]);
  Object.keys(map || {}).forEach(k => { _els[k] = { value: String(map[k]), textContent: String(map[k]) }; });
}

(async function () {
  process.stdout.write('--- R295 v1 end to end, THROUGH THE APPLICATION PATH — '
    + path.basename(ROOT) + ' ---\n');

  const need = ['buildReferenceBiconicCornea', 'buildPupilGrid', 'getCurrentCorneaResult',
                'sampleImplant', 'simulateResidualCase', 'prepareOpticsSupport', 'buildSCEApod'];
  const missing = need.filter(n => typeof sandbox[n] !== 'function');
  if (!gate('0 toutes les fonctions de production sont chargées', missing.length === 0, missing.join(', '))) {
    process.exit(2);
  }

  const GRIDN = 128, PAD = 4, PUPIL = 4.0, ELP = 4.60;
  const elev = sandbox.buildReferenceBiconicCornea({
    diameterMm: 10, gridN: 141, thicknessMm: 0.55,
    antRx: 7.6, antRy: 8.0, antQx: -0.25, antQy: -0.25,
    postRx: 6.40, postRy: 6.40, postQx: -0.24, postQy: -0.24,
    posteriorShellModel: 'independent_biconic'
  });
  // The application declares APP with a script-scoped binding, so assigning
  // sandbox.APP from outside would create a DIFFERENT object from the one
  // optics.js sees. The store must be installed from INSIDE the context.
  sandbox.__r295_elev = elev;
  vm.runInContext(
    'APP.appState = APP.appState || {};\n'
    + 'APP.appState.pentacam = Object.assign(APP.appState.pentacam || {}, '
    + '{ elevation: __r295_elev, implants: [], importStatus: "ok" });\n'
    + 'globalThis.__r295_storeOk = !!(APP.appState.pentacam && APP.appState.pentacam.elevation);',
    ctx, { filename: 'r295_install_store' });

  // The ELP as the application holds it: in the interface.
  setUI({ toricELPValue: String(ELP) });

  const cfg = {
    gridN: GRIDN, padFactor: PAD, pupilDiameter: PUPIL, wavelength: 555,
    nAq: 1.336, nAir: 1, nCornea: 1.376, fEye: 16.8, corneaModel: 'raytrace',
    propagationEnabled: true,
    propagationMethod: 'iol_plane_raybundle',      // ← the v1 branch
    defocusMode: 'perPupil', polyEnabled: false, sceEnabled: false,
    // the frequency lists the production configBridge always supplies
    mtfFreqs: [20, 50, 100], mtfFreqsDisplay: [20, 50, 100],
    mtfFreqUnit: 'cycles_per_mm_retina', mtfSTMode: 'axesXY',
    biometry: {}
  };
  const grid = sandbox.buildPupilGrid(PUPIL, GRIDN);
  const N = GRIDN * GRIDN;

  // EXACTLY what the application passes: corneaResult.opl_um, untouched.
  const corneaResult = sandbox.getCurrentCorneaResult(grid, cfg);
  const corneaOPD = corneaResult.opl_um;
  gate('A la cornée vient de getCurrentCorneaResult (chemin de l\'app)',
    !!corneaOPD && corneaOPD.length === N);

  // A real posed implant, sampled the way the application samples it.
  const iolData = (function () {
    const zlib = require('zlib'), crypto = require('crypto');
    const raw = fs.readFileSync(path.join(ROOT, 'AIOLsci_astfix', 'vendor', 'demoData_clareon.js'), 'utf8');
    const mm2 = raw.match(/DEMO_IMPLANT_R397_ALCON_CLAREON_22_20_0DX2_B64\s*=\s*`([^`]*)`/);
    const R = JSON.parse(zlib.gunzipSync(Buffer.from(mm2[1], 'base64')).toString('utf8'));
    const x = Float64Array.from(R.x), y = Float64Array.from(R.y);
    const nx = x.length, ny = y.length, twoD = Array.isArray(R.w[0]);
    const w = new Float64Array(nx * ny);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const v = twoD ? R.w[j][i] : R.w[j * nx + i];
      w[j * nx + i] = (v == null || !Number.isFinite(+v)) ? NaN : +v;
    }
    for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
      const k = j * nx + i;
      if (Number.isFinite(w[k])) continue;
      const a = w[k - 1], b = w[k + 1], c = w[k - nx], d = w[k + nx];
      if ([a, b, c, d].every(Number.isFinite)) w[k] = 0.25 * (a + b + c + d);
    }
    return { x, y, w, nx, ny, x0: x[0], y0: y[0], invDx: 1/(x[1]-x[0]), invDy: 1/(y[1]-y[0]) };
  })();
  const implantOPD = sandbox.sampleImplant(iolData, grid.XWorld || grid.X,
    grid.YWorld || grid.Y, N, 1, 1, null);

  const apod = sandbox.buildSCEApod(grid, cfg);
  let support = null;
  try { support = sandbox.prepareOpticsSupport(grid, cfg, apod, null); } catch (_e) {}
  const vergences = [-1, -0.5, -0.25, 0, 0.25, 0.5, 1];

  let res = null, threw = null;
  try {
    res = await sandbox.simulateResidualCase(corneaOPD, implantOPD, grid, cfg, vergences, null,
      support && support.psfDL, support && support.dxRetMm, support && support.m,
      null, null, apod, support, NaN);
  } catch (e) { threw = e; }

  gate('A simulateResidualCase ne lève pas', !threw, threw ? threw.message : '');
  if (!res) { process.stdout.write('--- ' + (checks - failures) + '/' + checks + ' ---\nR295: FAIL\n'); process.exit(3); }

  // ============================ B — the v1 model really ran =================
  gate('B le résultat N\'EST PAS bloqué', res.blocked !== true,
    res.blocked ? String(res.blockedReason) + ' · ' + String(res.zernikePropBlocked
      && res.zernikePropBlocked.errorMessage) : '');
  gate('B le modèle qui a tourné est bien la v1',
    res.opticalModelVersion === 'iol_plane_raybundle_astig_physical_focus_v1',
    String(res.opticalModelVersion));
  gate('B un champ v1 est attaché au résultat', !!res.shadowIOLPlaneField);
  gate('B la convention cornéenne a été déclarée et convertie',
    !!res.shadowIOLPlaneField
    && res.shadowIOLPlaneField.corneaOPDConvention === 'raytrace_opl_um'
    && res.shadowIOLPlaneField.corneaOPDNegatedForTransport === true,
    res.shadowIOLPlaneField ? String(res.shadowIOLPlaneField.corneaOPDConvention) : '');
  gate('B l\'ELP a été résolue depuis l\'interface',
    !!res.zernikeProp && Math.abs(res.zernikeProp.physicalELP_mm - ELP) < 1e-9,
    res.zernikeProp ? res.zernikeProp.physicalELP_mm + ' mm via ' + res.zernikeProp.propagationDistanceSource : '');

  // ============================ C — the result is usable ====================
  gate('C des lignes through-focus sont produites',
    Array.isArray(res.tfRows) && res.tfRows.length === vergences.length,
    res.tfRows ? res.tfRows.length + ' lignes' : 'aucune');
  let nFin = 0;
  for (let i = 0; res.residual && i < res.residual.length; i++)
    if (Number.isFinite(res.residual[i])) nFin++;
  gate('C le résidu contient des valeurs finies', nFin > 1000, nFin + ' nœuds finis');
  const row0 = (res.tfRows || [])[0] || {};
  const anyMetric = (res.tfRows || []).some(r => Number.isFinite(r && r.strehl));
  gate('C au moins une métrique optique est calculée (Strehl)', anyMetric,
    Number.isFinite(row0.strehl) ? 'strehl[0]=' + row0.strehl.toExponential(3) : 'toutes nulles');

  // ============================ D — atomic run context ======================
  gate('D le contexte atomique a été finalisé',
    !!res.opticalRunContext && res.opticalRunContext.ok === true,
    res.opticalRunContext ? JSON.stringify(res.opticalRunContext.counts || res.opticalRunContext) : 'absent');

  // ============================ E — the physics is sane =====================
  {
    const f = res.shadowIOLPlaneField;
    const D = f && f.naturalFocus && f.naturalFocus.defocusVergence_D;
    gate('E le faisceau combiné converge (défocus brut entre +40 et +80 D)',
      Number.isFinite(D) && D > 40 && D < 80, Number.isFinite(D) ? D.toFixed(3) + ' D' : 'n/a');
    const amp = f && f.transport && f.transport.carrier && f.transport.carrier.astigMagnification;
    gate('E l\'amplification de l\'astigmatisme est positive et ≈ 1,4–1,6',
      Number.isFinite(amp) && amp > 1.3 && amp < 1.7, Number.isFinite(amp) ? amp.toFixed(5) : 'n/a');
    const shr = f && f.transport && f.transport.shrinkage_pct;
    gate('E le faisceau se comprime de 10 à 15 %',
      Number.isFinite(shr) && shr > 10 && shr < 15, Number.isFinite(shr) ? shr.toFixed(2) + ' %' : 'n/a');
    gate('E la politique Q reste neutre sur ce chemin',
      f && f.qPolicy && f.qPolicy.cylinderMagnification === 1
      && f.qPolicy.kPlaneConversion === 'off');
    gate('E un instantané pupillaire est attaché au résultat',
      !!res.pupilGeometry && res.pupilGeometry.contract === 'R275_result_pupil_geometry_v1');
  }

  // ============================ F — still fails closed ======================
  {
    setUI({});                                   // no ELP anywhere
    const cfgNoELP = Object.assign({}, cfg, { biometry: {} });
    let r2 = null;
    try {
      r2 = await sandbox.simulateResidualCase(corneaOPD, implantOPD, grid, cfgNoELP, vergences, null,
        support && support.psfDL, support && support.dxRetMm, support && support.m,
        null, null, apod, support, NaN);
    } catch (e) { r2 = { blocked: true, blockedReason: 'threw:' + e.message }; }
    gate('F sans aucune ELP, le run est TOUJOURS bloqué (fail-closed)',
      r2 && r2.blocked === true, r2 ? String(r2.blockedReason) : 'non bloqué');
    gate('F et la raison nomme le plan IOL non résolu',
      r2 && /physical_iol_plane_unresolved/.test(
        String(r2.blockedReason) + String(r2.zernikePropBlocked && r2.zernikePropBlocked.errorMessage)));
    setUI({ toricELPValue: String(ELP) });
  }

  process.stdout.write('--- ' + (checks - failures) + '/' + checks + ' checks passed ---\n');
  process.stdout.write(failures ? 'R295 V1 END-TO-END: FAIL\n' : 'R295 V1 END-TO-END: PASS\n');
  process.exit(failures ? 1 : 0);
})();
