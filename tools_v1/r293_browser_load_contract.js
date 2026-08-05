'use strict';
// ============================================================================
//  r293_browser_load_contract.js — does the PAGE actually work?
//
//  Every gate so far loads a hand-picked subset of modules in an order chosen
//  by the gate itself. None of them proves the thing the user actually runs:
//  index.html, loading its scripts in ITS order. A missing file, a syntax
//  error, a module that reads a global its predecessor has not defined yet —
//  none of that is visible to a Node gate that requires four files.
//
//  This gate reads index.html, extracts the <script src> list IN ORDER, and:
//    A  every referenced file exists
//    B  every file parses
//    C  loading them IN PAGE ORDER does not throw
//    D  the globals the v1 path depends on are registered afterwards
//    E  each v1 module loads BEFORE its first consumer
//    F  no duplicate script tag (a module loaded twice silently resets state)
//
//  Usage:  node tools/r293_browser_load_contract.js [rootDir]
//  It is deliberately app-agnostic so AIOLsci, AItoric4 and AIOLab can all be
//  checked with the same file.
// ============================================================================
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const SRC = path.join(ROOT, 'src');

let failures = 0, checks = 0;
function gate(name, cond, detail) {
  checks++;
  const ok = !!cond;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`);
  return ok;
}

const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const scripts = [];
const re = /<script[^>]+src\s*=\s*"([^"]+)"/g;
let mm;
while ((mm = re.exec(html)) !== null) {
  const raw = mm[1].split('?')[0];
  if (/^https?:/.test(raw)) continue;          // CDN, not ours
  scripts.push(raw);
}

console.log('--- R293 browser load contract — ' + path.basename(ROOT) + ' ---');
console.log('    ' + scripts.length + ' scripts locaux référencés par index.html');

// ============================ A — existence =================================
const missing = scripts.filter(s => !fs.existsSync(path.join(ROOT, s)));
gate('A tous les scripts référencés existent', missing.length === 0,
  missing.length ? missing.slice(0, 8).join(', ') + (missing.length > 8 ? ' …(+' + (missing.length - 8) + ')' : '') : scripts.length + ' fichiers');

// ============================ F — duplicates ================================
{
  const seen = new Map(), dup = [];
  scripts.forEach(s => {
    seen.set(s, (seen.get(s) || 0) + 1);
    if (seen.get(s) === 2) dup.push(s);
  });
  gate('F aucun script chargé deux fois', dup.length === 0, dup.join(', ') || 'aucun');
}

// ============================ B — parse =====================================
const present = scripts.filter(s => fs.existsSync(path.join(ROOT, s)));
{
  const bad = [];
  present.forEach(s => {
    try { new Function(fs.readFileSync(path.join(ROOT, s), 'utf8')); }
    catch (e) { bad.push(s + ' (' + e.message + ')'); }
  });
  gate('B tous les scripts présents parsent', bad.length === 0,
    bad.length ? bad.slice(0, 4).join(' | ') : present.length + ' fichiers');
}

// ============================ C — load in page order ========================
// A browser-like sandbox: a shared global, a minimal document, no network.
const sandbox = {};
sandbox.window = sandbox;
sandbox.self = sandbox;
sandbox.globalThis = sandbox;
sandbox.console = console;
sandbox.setTimeout = setTimeout; sandbox.clearTimeout = clearTimeout;
sandbox.setInterval = setInterval; sandbox.clearInterval = clearInterval;
sandbox.requestAnimationFrame = function (cb) { return setTimeout(cb, 0); };
sandbox.navigator = { userAgent: 'r293', language: 'fr' };
sandbox.location = { href: 'file://' + ROOT + '/index.html', search: '', hash: '' };
sandbox.performance = { now: function () { return Date.now(); } };
function stubEl() {
  const el = {
    style: {}, dataset: {}, classList: { add(){}, remove(){}, toggle(){}, contains(){ return false; } },
    children: [], value: '', textContent: '', innerHTML: '', checked: false,
    appendChild(c){ this.children.push(c); return c; }, removeChild(){}, setAttribute(){},
    getAttribute(){ return null; }, removeAttribute(){}, addEventListener(){},
    removeEventListener(){}, querySelector(){ return null; }, querySelectorAll(){ return []; },
    getContext(){ return null; }, focus(){}, blur(){}, click(){}, insertBefore(){}, remove(){}
  };
  return el;
}
sandbox.document = {
  readyState: 'loading',
  documentElement: stubEl(), body: stubEl(), head: stubEl(),
  getElementById(){ return null; }, querySelector(){ return null; },
  querySelectorAll(){ return []; }, getElementsByClassName(){ return []; },
  getElementsByTagName(){ return []; }, createElement(){ return stubEl(); },
  createElementNS(){ return stubEl(); }, createTextNode(){ return stubEl(); },
  createDocumentFragment(){ return stubEl(); },
  addEventListener(){}, removeEventListener(){}, cookie: ''
};
sandbox.localStorage = {
  _d: {}, getItem(k){ return this._d[k] === undefined ? null : this._d[k]; },
  setItem(k, v){ this._d[k] = String(v); }, removeItem(k){ delete this._d[k]; }, clear(){ this._d = {}; }
};
sandbox.sessionStorage = sandbox.localStorage;
sandbox.fetch = function () { return Promise.reject(new Error('r293: no network')); };
sandbox.Worker = function () { throw new Error('r293: no workers'); };
sandbox.URL = URL; sandbox.Blob = typeof Blob !== 'undefined' ? Blob : function () {};
sandbox.matchMedia = function () { return { matches: false, addListener(){}, removeListener(){}, addEventListener(){} }; };
sandbox.alert = function () {}; sandbox.confirm = function () { return false; };
sandbox.getComputedStyle = function () { return { getPropertyValue(){ return ''; } }; };
sandbox.Image = function () { return stubEl(); };
sandbox.CustomEvent = function () {}; sandbox.Event = function () {};
sandbox.crypto = { getRandomValues(a){ for (let i = 0; i < a.length; i++) a[i] = 0; return a; } };

const ctx = vm.createContext(sandbox);
const loadErrors = [], vendorErrors = [];
// Third-party bundles (Plotly, html2pdf…) need a real DOM and a real canvas.
// Failing to run them in this sandbox says nothing about the application: they
// are loaded anyway, so a later app script that depends on them still sees what
// it would see, and their failures are reported SEPARATELY rather than hidden.
function isVendor(s) { return /(^|\/)vendor\//.test(s) || /\.min\.js$/.test(s); }
present.forEach(s => {
  const code = fs.readFileSync(path.join(ROOT, s), 'utf8');
  try { vm.runInContext(code, ctx, { filename: s, timeout: 20000 }); }
  catch (e) {
    const rec = { file: s, message: String(e && e.message).slice(0, 160) };
    (isVendor(s) ? vendorErrors : loadErrors).push(rec);
  }
});
gate('C charger les scripts APPLICATIFS dans l\'ordre de la page ne lève rien',
  loadErrors.length === 0,
  loadErrors.length
    ? loadErrors.slice(0, 5).map(e => e.file + ' → ' + e.message).join(' | ')
    : (present.length - vendorErrors.length) + ' scripts applicatifs chargés');
if (vendorErrors.length) {
  console.log('INFO  ' + vendorErrors.length + ' bibliothèque(s) tierce(s) non exécutable(s) '
    + 'dans ce bac à sable (DOM/canvas réels requis) — NON couvert par ce gate : '
    + vendorErrors.map(e => path.basename(e.file)).join(', '));
}

// ============================ D — v1 globals registered =====================
{
  const REQUIRED_GLOBALS = [
    ['AIOLsciIOLPlaneTransport',            'contexte atomique (P0-1)'],
    ['AIOLsciAstigPhysicalFocusV1',         'modèle figé v1'],
    ['AIOLsciIOLPlaneTransportPropagate',   'transport ray-bundle'],
    ['AIOLsciThroughFocusVergenceReference','référence de vergence (P0-2)'],
    ['AIOLsciPoseIdentity',                 'identité de pose (P0-5)'],
    ['AIOLsciPupilGeometry',                'géométrie pupillaire'],
    ['AIOLsciIOLNominalFit',                'fit nominal IOL (P1-8)'],
    ['AIOLsciPhysicalAmplitude',            'amplitude physique (P1-9)'],
    ['AIOLsciResultProvenance',             'provenance (P1-11)'],
    ['AIOLsciConvolutionEnergyPolicy',      'énergie de convolution (P1-10)']
  ];
  REQUIRED_GLOBALS.forEach(([g, label]) => {
    gate('D global "' + g + '" enregistré — ' + label, !!sandbox[g]);
  });
  gate('D les noyaux protégés sont bien exposés',
    typeof sandbox.psfFromWavefront === 'function'
    && typeof sandbox.mtfFromPsf === 'function'
    && typeof sandbox.fft2d === 'function');
  gate('D le raytrace et l\'atterrissage sont exposés',
    typeof sandbox.corneaRaytraceOPL === 'function'
    && typeof sandbox.corneaIOLPlaneRayLanding === 'function'
    && typeof sandbox.sampleImplant === 'function');
}

// ============================ E — load order ================================
{
  function idx(p) { return scripts.findIndex(s => s.indexOf(p) >= 0); }
  const ORDER = [
    ['src/core/iolPlaneTransport.js',                 'src/core/simulation.js'],
    ['src/analysis/iolPlaneTransportPropagate.js',    'src/core/simulation.js'],
    ['src/analysis/iolPlaneAstigPhysicalFocusV1.js',  'src/core/simulation.js'],
    ['src/core/pupilGeometry.js',                     'src/ui/pupilAnnotation.js'],
    ['src/core/optics.js',                            'src/analysis/iolPlaneTransportPropagate.js']
  ];
  ORDER.forEach(([before, after]) => {
    const a = idx(before), b = idx(after);
    gate('E ' + path.basename(before) + ' est chargé avant ' + path.basename(after),
      a >= 0 && b >= 0 && a < b, a < 0 ? before + ' absent' : (b < 0 ? after + ' absent' : a + ' < ' + b));
  });
}

// ============================ F — the API must SURVIVE the load =============
//
// R302 — this gate verified that scripts load and that functions exist, but
// never that a namespace survives a LATER script. It did not:
//
//   iolPlaneTransportPropagate.js  publishes propagateCorneaOPD_raybundle with
//                                  Object.assign  → present
//   iolPlaneTransport.js           then assigned the whole object → WIPED
//
// An external auditor found it; this suite did not. Loading is not the
// contract — the API surface after the last script is. That is what F asserts.
{
  const NS = sandbox.AIOLsciIOLPlaneTransport;
  gate('F le namespace du transport existe après chargement complet',
    NS && typeof NS === 'object');
  gate('F propagateCorneaOPD_raybundle SURVIT à tous les scripts suivants',
    NS && typeof NS.propagateCorneaOPD_raybundle === 'function',
    NS ? typeof (NS.propagateCorneaOPD_raybundle) : 'namespace absent');
  gate('F les fonctions de contexte atomique survivent aussi',
    NS && typeof NS.createRunContext === 'function'
    && typeof NS.recordStage === 'function'
    && typeof NS.finalizeRunContext === 'function');
  gate('F la policy du modèle optique survit',
    NS && (typeof NS.OpticalModel === 'object' || typeof NS.assertModelPolicy === 'function'
           || typeof NS.resolveOpticalModel === 'function'),
    NS ? Object.keys(NS).slice(0, 12).join(',') : '');
  // the never-shared fallback name, published as the function itself
  gate('F le nom de repli non partagé expose bien la primitive',
    typeof sandbox.AIOLsciIOLPlaneTransportPropagate === 'function',
    typeof sandbox.AIOLsciIOLPlaneTransportPropagate);
  // and the two routes must be the SAME function, not two implementations
  gate('F les deux voies pointent sur la MÊME fonction',
    NS && NS.propagateCorneaOPD_raybundle === sandbox.AIOLsciIOLPlaneTransportPropagate);
}

console.log(`--- ${checks - failures}/${checks} checks passed ---`);
console.log(failures ? 'R293 BROWSER LOAD CONTRACT: FAIL' : 'R293 BROWSER LOAD CONTRACT: PASS');
process.exit(failures ? 1 : 0);
