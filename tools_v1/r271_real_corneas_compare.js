'use strict';
// ============================================================================
//  r271_real_corneas_compare.js — Ray-slope full (legacy geometric + Q) vs
//  IOL-plane ray-bundle transport on the REAL Pentacam corneas shipped with
//  the app.
//
//  Both models run the SAME production optimizeToric; only the corneal field
//  handed to it differs:
//    legacy  : corneal-plane OPD + paraxial Q/beam magnification  (= AItoric 3)
//    v1      : field physically transported to the IOL plane, Q neutralised
//
//  Reported per eye:
//    - corneal-plane cylinder (context)
//    - legacy recommended cylinder / axis      (what AItoric 3 outputs)
//    - v1 recommended cylinder / axis          (what AItoric 4 outputs)
//    - residual cylinder each candidate leaves on the PHYSICAL IOL-plane field
//      (convention-free arbiter: lower is better)
//    - commercial-step impact (0.75 D IOL-plane steps, typical toric ladder)
//
//  Headless, no UI. Env: R271_PUPIL (default 3.0), R271_ELP (default from the
//  Pentacam ACD + 0.7 documented fallback), R271_MAX (limit eye count).
// ============================================================================
const fs = require('fs'), path = require('path'), vm = require('vm'), zlib = require('zlib');
global.window = global; global.self = global;
const ROOT = path.resolve(__dirname, '..'), SRC = path.join(ROOT, 'src');
function load(f) { vm.runInThisContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), { filename: f }); }
['src/core/math.js','src/core/utils.js','src/core/bfs.js','src/core/cornea.js','src/core/iolPose.js',
 'src/core/toric.js','src/core/optics.js','src/core/fft.js','src/core/psfMtf.js',
 'src/core/opticsPipeline.js'].forEach(load);
load('src/io/pentacamParser.js');
load('src/core/toricSynth.js');
if (global.toricSynth && !window.toricSynth) window.toricSynth = global.toricSynth;
load('src/core/toricSynthZernike.js');
const TO = require(path.join(SRC, 'analysis', 'toricOptimizer.js'));
require(path.join(SRC, 'analysis', 'iolPlaneTransportPropagate.js'));
const TRANSPORT = globalThis.AIOLsciIOLPlaneTransportPropagate;
vm.runInThisContext(fs.readFileSync(path.join(SRC, 'data', 'exampleEyesData.js'), 'utf8'), { filename: 'exampleEyesData.js' });

const SQRT6 = Math.sqrt(6), NAQ = 1.336, GRIDN = 128, KIDX = 1.3375;
const PUPIL = Number.isFinite(+process.env.R271_PUPIL) ? +process.env.R271_PUPIL : 3.0;
const STEP = 0.75;   // commercial toric ladder step at the IOL plane

function decomp(b64) {
  const b = Buffer.from(b64, 'base64');
  return (b[0] === 0x1f && b[1] === 0x8b) ? zlib.gunzipSync(b).toString('utf8') : b.toString('utf8');
}
function fitCylAxis(W, mask, X, Y, R) {
  const M = Array.from({ length: 6 }, () => new Float64Array(7));
  let nu = 0;
  for (let i = 0; i < W.length; i++) {
    if (!mask[i] || !Number.isFinite(W[i]) || !Number.isFinite(X[i]) || !Number.isFinite(Y[i])) continue;
    const x = X[i], y = Y[i];
    const g = [1, x, y, x*x + y*y, SQRT6*(x*x - y*y)/(R*R), SQRT6*(2*x*y)/(R*R)];
    for (let r = 0; r < 6; r++) { for (let c = 0; c < 6; c++) M[r][c] += g[r]*g[c]; M[r][6] += g[r]*W[i]; }
    nu++;
  }
  if (nu < 24) return { cyl: NaN, axis: NaN };
  for (let c = 0; c < 6; c++) {
    let p = c;
    for (let r = c+1; r < 6; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    const t = M[c]; M[c] = M[p]; M[p] = t;
    for (let r = c+1; r < 6; r++) { const f = M[r][c]/M[c][c]; for (let k = c; k < 7; k++) M[r][k] -= f*M[c][k]; }
  }
  const s = new Float64Array(6);
  for (let r = 5; r >= 0; r--) { let v = M[r][6]; for (let k = r+1; k < 6; k++) v -= M[r][k]*s[k]; s[r] = v/M[r][r]; }
  const cyl = 4*SQRT6*Math.hypot(s[4], s[5])/(R*R);
  return { cyl, axis: cyl > 1e-10 ? ((0.5*Math.atan2(s[5], s[4])*180/Math.PI)%180 + 180)%180 : NaN };
}
function makeEvaluator(R) {
  return function (W, grid) {
    const c = fitCylAxis(W, grid.mask, grid.X, grid.Y, R);
    const q = Math.exp(-(c.cyl*c.cyl)/(2*0.25*0.25));
    return { Strehl: q, MTFa: q, EE_20um: q, residualCyl_D: c.cyl };
  };
}
function axisDist(a, b) { let d = Math.abs((((a-b)%180)+180)%180); return d > 90 ? 180-d : d; }

// K from the anterior surface curvature at the pupil centre (SimK-like)
function keratometry(elev, grid) {
  const rt = corneaRaytraceOPL(grid, elev, { nAir:1, nCornea:1.376, nAq:NAQ, gridN:GRIDN,
    pupilDiameter:PUPIL, corneaModel:'raytrace' });
  const N = GRIDN*GRIDN, W = new Float64Array(N);
  for (let i = 0; i < N; i++) W[i] = (grid.mask[i] && Number.isFinite(rt.opl_um[i])) ? -rt.opl_um[i] : NaN;
  return { W, rt };
}

const eyes = global.EXAMPLE_EYES_DATA.filter(e => e.ele && e.ele !== 'DEMO' && e.bfs && e.cur && e.pac);
const MAX = Number.isFinite(+process.env.R271_MAX) ? +process.env.R271_MAX : eyes.length;
const SKIP = Number.isFinite(+process.env.R271_SKIP) ? +process.env.R271_SKIP : 0;
const rows = [];
console.log('# Ray-slope full vs IOL-plane ray bundle — real Pentacam corneas');
console.log('# pupil ' + PUPIL.toFixed(2) + ' mm · same production optimizeToric on both sides\n');
console.log(['eye','side','ELP','cylCornea','LEGACY cyl@axis','V1 cyl@axis','Δcyl','Δaxis','resid LEGACY','resid V1','Δcrans'].join('\t'));

for (let k = SKIP; k < Math.min(SKIP + MAX, eyes.length); k++) {
  const e = eyes[k];
  let elev;
  try {
    elev = parsePentacamCSV(decomp(e.ele));
    // the UI does this right after parsing (exampleEyesUI.loadExampleEye)
    addGradientsToSurf(elev.front);
    if (elev.backRelFront) addGradientsToSurf(elev.backRelFront);
    if (elev.back) addGradientsToSurf(elev.back);
  }
  catch (err) { console.log(e.id + '\tPARSE FAILED: ' + (err.code || err.message)); continue; }
  global.APP = { appState: { pentacam: { elevation: elev } } };
  const grid = buildPupilGrid(PUPIL, GRIDN), N = GRIDN*GRIDN;
  // physical IOL plane: documented ACD + 0.7 fallback (no bare ACD as ELP)
  const acd = Number.isFinite(+elev.ACD_mm) ? +elev.ACD_mm : NaN;
  const ELP = Number.isFinite(+process.env.R271_ELP) ? +process.env.R271_ELP
            : (Number.isFinite(acd) ? +(acd + 0.7).toFixed(2) : 4.5);
  let W, cornealCyl;
  try {
    const kk = keratometry(elev, grid);
    W = kk.W;
    const cc = fitCylAxis(W, grid.mask, grid.X, grid.Y, PUPIL/2);
    cornealCyl = cc;
  } catch (err) { console.log(e.id + '\tRAYTRACE FAILED: ' + err.message); continue; }

  // meridional K for the legacy beam magnification (from the fitted corneal cyl)
  const Kmean = 1000*(KIDX-1)/7.8;
  const Kf = Kmean - cornealCyl.cyl/2, Ks = Kmean + cornealCyl.cyl/2;
  const gridOpt = { X: grid.X, Y: grid.Y, mask: grid.mask, R_mm: PUPIL/2 };

  // ---- AItoric 3 path: corneal-plane OPD + paraxial Q -----------------------
  let legacy = null;
  try {
    legacy = TO.optimizeToric({
      corneaOPD: W, grid: gridOpt, evaluator: makeEvaluator(PUPIL/2),
      R_iol_mm: PUPIL/2, ELP_mm: ELP, cfg: { R_iol_mm: PUPIL/2 },
      K_flat_D: Kf, K_steep_D: Ks, K_mean_D: Kmean,
      mcSamples: 1, surrounding_index: NAQ, mediumRefractiveIndex: NAQ
    });
  } catch (err) { console.log(e.id + '\tLEGACY FAILED: ' + err.message); continue; }

  // ---- AItoric 4 path: physically transported field, Q neutralised ---------
  let v1 = null, tr = null;
  try {
    const land = corneaIOLPlaneRayLanding(grid, { nAir:1, nCornea:1.376, nAq:NAQ, corneaModel:'raytrace' }, ELP);
    if (!land || !land.ok) throw new Error('landing:' + (land && land.reason));
    tr = TRANSPORT(W, { X: grid.X, Y: grid.Y, mask: grid.mask }, ELP,
      { nAq: NAQ, keepInputGrid: true, landing: land });
    if (!tr || !tr.ok) throw new Error('transport:' + (tr && tr.reason));
    v1 = TO.optimizeToricIOLPlaneShadow({
      // This comparison isolates corneal transport. No measured/base IOL
      // phase is intentionally present on either side of the comparison.
      noBaseIOLPhaseReason: 'r271_cornea_only_transport_comparison',
      iolPlaneField: {
        corneaOPD: tr.opd, grid: { X: tr.X, Y: tr.Y, mask: tr.mask, R_mm: tr.R_iol_mm },
        R_iol_mm: tr.R_iol_mm, modelVersion: tr.modelVersion,
        physicalELP_mm: ELP, ELPSource: 'pentacam_ACD_plus_0.7'
      },
      optimizerOpts: {
        evaluator: makeEvaluator(tr.R_iol_mm), cfg: { R_iol_mm: tr.R_iol_mm },
        mcSamples: 1, surrounding_index: NAQ, mediumRefractiveIndex: NAQ,
        K_flat_D: Kf, K_steep_D: Ks, K_mean_D: Kmean
      }
    });
    if (!v1.ok) throw new Error('shadow:' + v1.reason);
  } catch (err) { console.log(e.id + '\tV1 FAILED: ' + err.message); continue; }

  const lb = legacy.best || legacy.coarseBest, vb = v1.result.best || v1.result.coarseBest;
  // convention-free arbiter: residual left on the PHYSICAL transported field
  function residualOnPhysical(cyl_D, axis_deg) {
    if (!Number.isFinite(cyl_D) || !Number.isFinite(axis_deg)) return NaN;
    const opd = window.toricSynthZernike.synthesizeToricIOL_OPD({
      X: tr.X, Y: tr.Y, mask: tr.mask, cyl_D, axis_deg, R_iol_mm: tr.R_iol_mm,
      iol_refractive_index: 1.55, surrounding_index: NAQ,
      inputScaleAlongAxis: 1, inputScalePerpendicular: 1
    });
    const tot = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      tot[i] = (tr.mask[i] && Number.isFinite(tr.opd[i]) && Number.isFinite(opd[i]))
        ? tr.opd[i] + opd[i] : NaN;
    }
    return Math.abs(fitCylAxis(tot, tr.mask, tr.X, tr.Y, tr.R_iol_mm).cyl);
  }
  const rL = residualOnPhysical(lb.cyl_D, lb.axis_deg);
  const rV = residualOnPhysical(vb.cyl_D, vb.axis_deg);
  const dSteps = Math.round(vb.cyl_D/STEP) - Math.round(lb.cyl_D/STEP);

  rows.push({ id: e.id, label: e.l, side: e.eye, ELP_mm: ELP,
    cornealCyl_D: +cornealCyl.cyl.toFixed(3), cornealAxis_deg: +cornealCyl.axis.toFixed(1),
    legacy_cyl_D: +lb.cyl_D.toFixed(3), legacy_axis_deg: +lb.axis_deg.toFixed(1),
    v1_cyl_D: +vb.cyl_D.toFixed(3), v1_axis_deg: +vb.axis_deg.toFixed(1),
    dCyl_D: +(vb.cyl_D - lb.cyl_D).toFixed(3), dAxis_deg: +axisDist(vb.axis_deg, lb.axis_deg).toFixed(2),
    residual_legacy_D: +rL.toFixed(3), residual_v1_D: +rV.toFixed(3),
    dCommercialSteps: dSteps,
    beamShrinkage_pct: +tr.shrinkage_pct.toFixed(1) });

  console.log([ (e.l || e.id).slice(0, 22), e.eye, ELP.toFixed(2),
    cornealCyl.cyl.toFixed(2),
    lb.cyl_D.toFixed(2) + '@' + lb.axis_deg.toFixed(0) + '°',
    vb.cyl_D.toFixed(2) + '@' + vb.axis_deg.toFixed(0) + '°',
    (vb.cyl_D - lb.cyl_D >= 0 ? '+' : '') + (vb.cyl_D - lb.cyl_D).toFixed(2),
    axisDist(vb.axis_deg, lb.axis_deg).toFixed(1) + '°',
    rL.toFixed(3), rV.toFixed(3),
    (dSteps >= 0 ? '+' : '') + dSteps ].join('\t'));
}

// ---- summary ---------------------------------------------------------------
function stats(a) {
  const v = a.filter(Number.isFinite).sort((x, y) => x - y);
  if (!v.length) return null;
  const mean = v.reduce((s, x) => s + x, 0)/v.length;
  return { n: v.length, mean: +mean.toFixed(3), min: +v[0].toFixed(3),
    med: +v[Math.floor(v.length/2)].toFixed(3), max: +v[v.length-1].toFixed(3) };
}
const dC = stats(rows.map(r => r.dCyl_D)), dA = stats(rows.map(r => r.dAxis_deg));
const rL = stats(rows.map(r => r.residual_legacy_D)), rV = stats(rows.map(r => r.residual_v1_D));
const stepsChanged = rows.filter(r => r.dCommercialSteps !== 0).length;
const v1Better = rows.filter(r => r.residual_v1_D < r.residual_legacy_D).length;

console.log('\n=== SUMMARY (' + rows.length + ' real corneas, pupil ' + PUPIL.toFixed(2) + ' mm) ===');
console.log('Δcylinder v1−legacy (D)   : ' + JSON.stringify(dC));
console.log('Δaxis (deg)               : ' + JSON.stringify(dA));
console.log('residual LEGACY candidate : ' + JSON.stringify(rL));
console.log('residual V1 candidate     : ' + JSON.stringify(rV));
console.log('v1 leaves less residual   : ' + v1Better + '/' + rows.length + ' eyes');
console.log('commercial step changes   : ' + stepsChanged + '/' + rows.length + ' eyes');

const OUT = path.join(ROOT, 'tools_v1', 'out');
if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'r271_real_corneas_pupil' + PUPIL.toFixed(2) + '_s' + SKIP + '.json'),
  JSON.stringify({ contract: 'R271_real_cornea_legacy_vs_v1', pupil_mm: PUPIL, step_D: STEP,
    summary: { dCyl: dC, dAxis: dA, residualLegacy: rL, residualV1: rV,
               v1Better: v1Better, stepChanges: stepsChanged, n: rows.length },
    rows }, null, 1));
console.log('\n-> tools_v1/out/r271_real_corneas_pupil' + PUPIL.toFixed(2) + '_s' + SKIP + '.json');
