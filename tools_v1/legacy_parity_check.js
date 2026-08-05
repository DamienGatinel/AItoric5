// AItoric4 — legacy non-regression: the production optimizeToric must give a
// byte-identical result in AItoric3 (pristine) and AItoric4 (ported).
const path=require('path'), fs=require('fs'), vm=require('vm');
const ROOT=process.argv[2];
global.window=global; global.self=global;
const SRC=path.join(ROOT,'src');
function load(f){vm.runInThisContext(fs.readFileSync(path.join(SRC,f),'utf8'),{filename:f});}
['core/math.js','core/utils.js','core/iolPose.js','core/toric.js','core/cornea.js','core/optics.js'].forEach(load);
load('core/toricSynth.js'); if(global.toricSynth&&!window.toricSynth)window.toricSynth=global.toricSynth;
load('core/toricSynthZernike.js');
const TO=require(path.join(SRC,'analysis','toricOptimizer.js'));
const SQRT6=Math.sqrt(6),NAQ=1.336,GRIDN=128,KIDX=1.3375;
function fitCyl(W,mask,X,Y,R){const M=Array.from({length:6},()=>new Float64Array(7));
 for(let i=0;i<W.length;i++){if(!mask[i]||!Number.isFinite(W[i]))continue;const x=X[i],y=Y[i];
  const g=[1,x,y,x*x+y*y,SQRT6*(x*x-y*y)/(R*R),SQRT6*(2*x*y)/(R*R)];
  for(let r=0;r<6;r++){for(let c=0;c<6;c++)M[r][c]+=g[r]*g[c];M[r][6]+=g[r]*W[i];}}
 for(let c=0;c<6;c++){let p=c;for(let r=c+1;r<6;r++)if(Math.abs(M[r][c])>Math.abs(M[p][c]))p=r;
  const t=M[c];M[c]=M[p];M[p]=t;for(let r=c+1;r<6;r++){const f=M[r][c]/M[c][c];for(let k=c;k<7;k++)M[r][k]-=f*M[c][k];}}
 const s=new Float64Array(6);for(let r=5;r>=0;r--){let v=M[r][6];for(let k=r+1;k<6;k++)v-=M[r][k]*s[k];s[r]=v/M[r][r];}
 return 4*SQRT6*Math.hypot(s[4],s[5])/(R*R);}
const elev=buildReferenceBiconicCornea({diameterMm:10,gridN:141,thicknessMm:0.55,antRx:7.6,antRy:8.0,
 antQx:-0.26,antQy:-0.26,postRx:6.40,postRy:6.40,postQx:-0.24,postQy:-0.24,posteriorShellModel:'independent_biconic'});
global.APP={appState:{pentacam:{elevation:elev}}};
const grid=buildPupilGrid(3.0,GRIDN),N=GRIDN*GRIDN;
const rt=corneaRaytraceOPL(grid,elev,{nAir:1,nCornea:1.376,nAq:NAQ,gridN:GRIDN,pupilDiameter:3.0,corneaModel:'raytrace'});
const W=new Float64Array(N);for(let i=0;i<N;i++)W[i]=(grid.mask[i]&&Number.isFinite(rt.opl_um[i]))?-rt.opl_um[i]:NaN;
const ev=(t,g)=>{const c=fitCyl(t,g.mask,g.X,g.Y,1.5);const q=Math.exp(-(c*c)/(2*0.0625));return{Strehl:q,MTFa:q,EE_20um:q,residualCyl_D:c};};
const res=TO.optimizeToric({corneaOPD:W,grid:{X:grid.X,Y:grid.Y,mask:grid.mask,R_mm:1.5},evaluator:ev,
 R_iol_mm:1.5,ELP_mm:4.5,cfg:{R_iol_mm:1.5},K_flat_D:1000*(KIDX-1)/8.0,K_steep_D:1000*(KIDX-1)/7.6,
 K_mean_D:0.5*(1000*(KIDX-1)/8.0+1000*(KIDX-1)/7.6),mcSamples:1,surrounding_index:NAQ,mediumRefractiveIndex:NAQ});
// also the raw corneal OPL signature, to prove optics.js is unchanged for legacy callers
let s=0,n=0;for(let i=0;i<N;i++)if(grid.mask[i]&&Number.isFinite(W[i])){s+=W[i];n++;}
function pick(o,k){return (o&&Number.isFinite(+o[k]))?+(+o[k]).toFixed(10):null;}
const b=res.best||res.coarseBest||null;
console.log(JSON.stringify({corneaOPD_mean:+(s/n).toFixed(10),nMask:n,ok:res.ok,
 seed:pick(res.seed,'cyl_D'),seedAxis:pick(res.seed,'axis_deg'),
 best:pick(b,'cyl_D'),bestAxis:pick(b,'axis_deg'),score:pick(b,'score'),
 mag:pick(res.beamMagnification,'cylinderMagnification'),
 method:res.propagation&&res.propagation.method,warnings:(res.warnings||[]).length,
 nEval:res.n_evaluations}));
