'use strict';
// ============================================================================
//  r272_psf_criterion_compare.js — does the CRITERION change the conclusion?
//
//  R271 judged the AItoric 3 vs AItoric 4 candidates by residual CYLINDER.
//  That is (a) a surrogate, and (b) partly circular, since the v1 optimizer
//  minimised exactly that quantity on exactly that field.
//
//  This harness settles the question with THREE criteria on the same 31 real
//  Pentacam corneas:
//
//    (A) residualCyl   — residual Z2 cylinder            [R271, surrogate]
//    (B) appProxy      — the PRODUCTION AItoric evaluator: low-order (piston/
//                        tilt/defocus) removal, residual wavefront RMS σ,
//                        φ = 2πσ/λ, Strehl = 1/(1+φ²), MTFa = 1/(1+0.7φ²).
//                        Verbatim port of _proxyEvaluator (toricOptimizerTab).
//                        NOTE: this is an ANALYTICAL Strehl proxy — the app's
//                        toric sweep does NOT run an FFT.
//    (C) truePSF       — production FFT: psfFromWavefront → measured Strehl
//                        (peak / diffraction-limited peak) + MTF area, on the
//                        PHYSICAL IOL-plane field, after ONE piston/tilt/
//                        defocus removal (natural_combined_field policy).
//
//  Optimisation is run twice per eye (legacy field / transported field) with
//  the APP evaluator (B) — i.e. what AItoric actually does. The resulting
//  candidates are then judged by (C), a criterion NEITHER optimiser used:
//  no circularity.
//
//  Env: R272_PUPIL (3.0), R272_SKIP, R272_MAX.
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
vm.runInThisContext(fs.readFileSync(path.join(SRC,'data','exampleEyesData.js'),'utf8'), { filename:'exampleEyesData.js' });

const SQRT6 = Math.sqrt(6), SQRT3 = Math.sqrt(3), NAQ = 1.336, GRIDN = 128, PAD = 4, LAMBDA = 0.555;
const PUPIL = Number.isFinite(+process.env.R272_PUPIL) ? +process.env.R272_PUPIL : 3.0;

function decomp(b64){const b=Buffer.from(b64,'base64');
  return (b[0]===0x1f&&b[1]===0x8b)?zlib.gunzipSync(b).toString('utf8'):b.toString('utf8');}

function fitCylAxis(W, mask, X, Y, R) {
  const M = Array.from({length:6},()=>new Float64Array(7)); let nu=0;
  for (let i=0;i<W.length;i++){ if(!mask[i]||!Number.isFinite(W[i])||!Number.isFinite(X[i]))continue;
    const x=X[i],y=Y[i],g=[1,x,y,x*x+y*y,SQRT6*(x*x-y*y)/(R*R),SQRT6*(2*x*y)/(R*R)];
    for(let r=0;r<6;r++){for(let c=0;c<6;c++)M[r][c]+=g[r]*g[c];M[r][6]+=g[r]*W[i];} nu++; }
  if(nu<24)return{cyl:NaN,axis:NaN};
  for(let c=0;c<6;c++){let p=c;for(let r=c+1;r<6;r++)if(Math.abs(M[r][c])>Math.abs(M[p][c]))p=r;
    const t=M[c];M[c]=M[p];M[p]=t;
    for(let r=c+1;r<6;r++){const f=M[r][c]/M[c][c];for(let k=c;k<7;k++)M[r][k]-=f*M[c][k];}}
  const s=new Float64Array(6);
  for(let r=5;r>=0;r--){let v=M[r][6];for(let k=r+1;k<6;k++)v-=M[r][k]*s[k];s[r]=v/M[r][r];}
  const cyl=4*SQRT6*Math.hypot(s[4],s[5])/(R*R);
  return {cyl, axis: cyl>1e-10?((0.5*Math.atan2(s[5],s[4])*180/Math.PI)%180+180)%180:NaN};
}

// (B) VERBATIM port of the production _proxyEvaluator (src/ui/toricOptimizerTab.js)
function appProxyEvaluator(wavefront, grid, cfg) {
  const N = wavefront.length, R = grid.R_mm;
  if (!Number.isFinite(R) || R <= 0) return null;
  let sum_W=0,n=0,sum_Wtx=0,sum_Wty=0,sum_Wdf=0,sum_tx2=0,sum_ty2=0,sum_df2=0;
  for (let i=0;i<N;i++){
    if(!grid.mask[i])continue; const v=wavefront[i]; if(!Number.isFinite(v))continue;
    const xN=grid.X[i]/R,yN=grid.Y[i]/R,rho2=xN*xN+yN*yN; if(rho2>1.0)continue;
    const tx=2*xN,ty=2*yN,df=SQRT3*(2*rho2-1);
    sum_W+=v; sum_Wtx+=v*tx; sum_Wty+=v*ty; sum_Wdf+=v*df;
    sum_tx2+=tx*tx; sum_ty2+=ty*ty; sum_df2+=df*df; n++;
  }
  if(n===0)return{Strehl:0,MTFa:0,EE_20um:0.4};
  const c_p=sum_W/n, c_tx=sum_tx2>1e-9?sum_Wtx/sum_tx2:0,
        c_ty=sum_ty2>1e-9?sum_Wty/sum_ty2:0, c_df=sum_df2>1e-9?sum_Wdf/sum_df2:0;
  let sumSq=0,nR=0;
  for(let j=0;j<N;j++){
    if(!grid.mask[j])continue; const w=wavefront[j]; if(!Number.isFinite(w))continue;
    const xj=grid.X[j]/R,yj=grid.Y[j]/R,r2=xj*xj+yj*yj; if(r2>1.0)continue;
    const res=w-c_p-c_tx*2*xj-c_ty*2*yj-c_df*SQRT3*(2*r2-1);
    sumSq+=res*res; nR++;
  }
  if(nR===0)return{Strehl:0,MTFa:0,EE_20um:0.4};
  const sigma=Math.sqrt(sumSq/nR);
  const lam=(cfg&&Number.isFinite(cfg.wavelength))?cfg.wavelength*1e-3:LAMBDA;
  const phi=(2*Math.PI*sigma)/lam, phi2=phi*phi;
  const S=1/(1+phi2);
  return { Strehl:Math.max(0,Math.min(1,S)), MTFa:Math.max(0,Math.min(1,1/(1+0.7*phi2))),
           EE_20um:Math.max(0,Math.min(1,0.4+0.6*S)), _sigma_um:sigma };
}

// (C) TRUE PSF criterion through the production FFT kernels
function removePTD(W, mask, X, Y) {
  const N=W.length, A=Array.from({length:4},()=>new Float64Array(5));
  for(let k=0;k<N;k++){ if(!mask[k]||!Number.isFinite(W[k]))continue;
    const x=X[k],y=Y[k],c=[1,x,y,x*x+y*y];
    for(let p=0;p<4;p++){for(let q=0;q<4;q++)A[p][q]+=c[p]*c[q];A[p][4]+=c[p]*W[k];}}
  for(let col=0;col<4;col++){let pv=col;
    for(let r=col+1;r<4;r++)if(Math.abs(A[r][col])>Math.abs(A[pv][col]))pv=r;
    [A[col],A[pv]]=[A[pv],A[col]]; const d=A[col][col];
    if(Math.abs(d)<1e-15)return null;
    for(let q=col;q<5;q++)A[col][q]/=d;
    for(let r=0;r<4;r++){if(r===col)continue;const f=A[r][col];for(let q=col;q<5;q++)A[r][q]-=f*A[col][q];}}
  const O=new Float64Array(N);
  for(let k=0;k<N;k++){ if(!mask[k]||!Number.isFinite(W[k])){O[k]=NaN;continue;}
    const x=X[k],y=Y[k]; O[k]=W[k]-(A[0][4]+A[1][4]*x+A[2][4]*y+A[3][4]*(x*x+y*y)); }
  return O;
}
const _m = GRIDN*PAD;
function psfMetrics(W, mask, X, Y, psfDL, dxRet) {
  const Wr = removePTD(W, mask, X, Y);
  if (!Wr) return { strehl:NaN, mtfa:NaN };
  const psf = psfFromWavefront(Wr, mask, GRIDN, LAMBDA, PAD, null, null);
  const strehl = strehlRatio(psf, psfDL);
  const mtf = mtfFromPsf(psf, _m, null);
  // MTF area 5→50 c/mm retina, radial mean over 32 angles (production helper)
  const mtfa = sampleMTFa(mtf, _m, dxRet, 50, 5, 32);
  return { strehl, mtfa: (mtfa && Number.isFinite(mtfa.mtfa)) ? mtfa.mtfa
            : (Number.isFinite(mtfa) ? mtfa : NaN) };
}

function synth(tr, cyl_D, axis_deg) {
  return window.toricSynthZernike.synthesizeToricIOL_OPD({
    X: tr.X, Y: tr.Y, mask: tr.mask, cyl_D, axis_deg, R_iol_mm: tr.R_iol_mm,
    iol_refractive_index: 1.55, surrounding_index: NAQ,
    inputScaleAlongAxis: 1, inputScalePerpendicular: 1 });
}

const eyes = global.EXAMPLE_EYES_DATA.filter(e=>e.ele&&e.ele!=='DEMO'&&e.bfs&&e.cur&&e.pac);
const SKIP = Number.isFinite(+process.env.R272_SKIP)?+process.env.R272_SKIP:0;
const MAX  = Number.isFinite(+process.env.R272_MAX)?+process.env.R272_MAX:eyes.length;
const rows = [];
console.log('# R272 — criterion sensitivity: AItoric 3 (legacy Q) vs AItoric 4 (transport v1)');
console.log('# optimisation with the APP evaluator (analytical Strehl from residual RMS)');
console.log('# judgement with a TRUE PSF/FFT criterion on the physical IOL-plane field\n');
console.log(['eye','side','LEG cyl','V1 cyl','Strehl LEG','Strehl V1','ΔStrehl%','MTFa LEG','MTFa V1','ΔMTFa%','residCyl LEG','residCyl V1'].join('\t'));

for (let k = SKIP; k < Math.min(SKIP+MAX, eyes.length); k++) {
  const e = eyes[k];
  let elev;
  try { elev = parsePentacamCSV(decomp(e.ele));
        addGradientsToSurf(elev.front);
        if (elev.backRelFront) addGradientsToSurf(elev.backRelFront);
        if (elev.back) addGradientsToSurf(elev.back); }
  catch (err) { console.log(e.id+'\tPARSE FAILED: '+(err.code||err.message)); continue; }
  global.APP = { appState:{ pentacam:{ elevation: elev } } };
  const grid = buildPupilGrid(PUPIL, GRIDN), N = GRIDN*GRIDN;
  const acd = Number.isFinite(+elev.ACD_mm)?+elev.ACD_mm:NaN;
  const ELP = Number.isFinite(acd)?+(acd+0.7).toFixed(2):4.5;
  let W, tr, land;
  try {
    const rt = corneaRaytraceOPL(grid, elev, {nAir:1,nCornea:1.376,nAq:NAQ,gridN:GRIDN,
      pupilDiameter:PUPIL,corneaModel:'raytrace'});
    W = new Float64Array(N);
    for (let i=0;i<N;i++) W[i]=(grid.mask[i]&&Number.isFinite(rt.opl_um[i]))?-rt.opl_um[i]:NaN;
    land = corneaIOLPlaneRayLanding(grid,{nAir:1,nCornea:1.376,nAq:NAQ,corneaModel:'raytrace'},ELP);
    if(!land||!land.ok) throw new Error('landing');
    tr = TRANSPORT(W,{X:grid.X,Y:grid.Y,mask:grid.mask},ELP,{nAq:NAQ,keepInputGrid:true,landing:land});
    if(!tr||!tr.ok) throw new Error('transport');
  } catch (err) { console.log(e.id+'\tFIELD FAILED: '+err.message); continue; }

  const cc = fitCylAxis(W, grid.mask, grid.X, grid.Y, PUPIL/2);
  const Kmean = 1000*(1.3375-1)/7.8, Kf = Kmean-cc.cyl/2, Ks = Kmean+cc.cyl/2;
  const gridOpt = {X:grid.X,Y:grid.Y,mask:grid.mask,R_mm:PUPIL/2};
  const evalApp = (w,g,c)=>appProxyEvaluator(w,g,c);

  let legacy, v1;
  try {
    legacy = TO.optimizeToric({ corneaOPD:W, grid:gridOpt, evaluator:evalApp,
      R_iol_mm:PUPIL/2, ELP_mm:ELP, cfg:{R_iol_mm:PUPIL/2, wavelength:555},
      K_flat_D:Kf, K_steep_D:Ks, K_mean_D:Kmean,
      mcSamples:1, surrounding_index:NAQ, mediumRefractiveIndex:NAQ });
    v1 = TO.optimizeToricIOLPlaneShadow({
      iolPlaneField:{ corneaOPD:tr.opd, grid:{X:tr.X,Y:tr.Y,mask:tr.mask,R_mm:tr.R_iol_mm},
        R_iol_mm:tr.R_iol_mm, modelVersion:tr.modelVersion,
        physicalELP_mm:ELP, ELPSource:'pentacam_ACD_plus_0.7' },
      optimizerOpts:{ evaluator:evalApp, cfg:{R_iol_mm:tr.R_iol_mm, wavelength:555},
        mcSamples:1, surrounding_index:NAQ, mediumRefractiveIndex:NAQ,
        K_flat_D:Kf, K_steep_D:Ks, K_mean_D:Kmean }});
    if(!v1.ok) throw new Error('shadow:'+v1.reason);
  } catch (err) { console.log(e.id+'\tOPTIM FAILED: '+err.message); continue; }

  const lb = legacy.best||legacy.coarseBest, vb = v1.result.best||v1.result.coarseBest;

  // diffraction-limited reference on the SAME transported support
  const Wzero = new Float64Array(N);
  for (let i=0;i<N;i++) Wzero[i] = tr.mask[i] ? 0 : NaN;
  const psfDL = psfFromWavefront(Wzero, tr.mask, GRIDN, LAMBDA, PAD, null, null).slice();
  const pitch = Math.abs(tr.X[1]-tr.X[0]);
  const dxRet = (LAMBDA*1e-3)*16.8/(_m*pitch);

  function judge(cyl_D, axis_deg) {
    const opd = synth(tr, cyl_D, axis_deg);
    const tot = new Float64Array(N);
    for (let i=0;i<N;i++) tot[i]=(tr.mask[i]&&Number.isFinite(tr.opd[i])&&Number.isFinite(opd[i]))
      ? tr.opd[i]+opd[i] : NaN;
    const pm = psfMetrics(tot, tr.mask, tr.X, tr.Y, psfDL, dxRet);
    const rc = Math.abs(fitCylAxis(tot, tr.mask, tr.X, tr.Y, tr.R_iol_mm).cyl);
    return { ...pm, residCyl: rc };
  }
  const jL = judge(lb.cyl_D, lb.axis_deg), jV = judge(vb.cyl_D, vb.axis_deg);
  const dS = 100*(jV.strehl-jL.strehl)/Math.max(jL.strehl,1e-9);
  const dM = 100*(jV.mtfa-jL.mtfa)/Math.max(jL.mtfa,1e-9);

  rows.push({ id:e.id, label:e.l, side:e.eye, ELP_mm:ELP, cornealCyl_D:+cc.cyl.toFixed(3),
    legacy_cyl_D:+lb.cyl_D.toFixed(3), legacy_axis_deg:+lb.axis_deg.toFixed(1),
    v1_cyl_D:+vb.cyl_D.toFixed(3), v1_axis_deg:+vb.axis_deg.toFixed(1),
    strehl_legacy:+jL.strehl.toFixed(5), strehl_v1:+jV.strehl.toFixed(5), dStrehl_pct:+dS.toFixed(2),
    mtfa_legacy:+jL.mtfa.toFixed(5), mtfa_v1:+jV.mtfa.toFixed(5), dMTFa_pct:+dM.toFixed(2),
    residCyl_legacy_D:+jL.residCyl.toFixed(3), residCyl_v1_D:+jV.residCyl.toFixed(3) });

  console.log([ (e.l||e.id).slice(0,20), e.eye, lb.cyl_D.toFixed(2), vb.cyl_D.toFixed(2),
    jL.strehl.toFixed(4), jV.strehl.toFixed(4), (dS>=0?'+':'')+dS.toFixed(1),
    jL.mtfa.toFixed(4), jV.mtfa.toFixed(4), (dM>=0?'+':'')+dM.toFixed(1),
    jL.residCyl.toFixed(3), jV.residCyl.toFixed(3) ].join('\t'));
}

const OUT = path.join(ROOT,'tools_v1','out');
if(!fs.existsSync(OUT)) fs.mkdirSync(OUT,{recursive:true});
fs.writeFileSync(path.join(OUT,'r272_psf_criterion_s'+SKIP+'.json'),
  JSON.stringify({contract:'R272_psf_criterion_compare',pupil_mm:PUPIL,lambda_um:LAMBDA,rows},null,1));
console.log('\n-> tools_v1/out/r272_psf_criterion_s'+SKIP+'.json ('+rows.length+' eyes)');
