'use strict';
const fs=require('fs'),path=require('path'),vm=require('vm'),zlib=require('zlib');
global.window=global; global.self=global;
const ROOT=process.argv[2]; if(!ROOT)throw new Error('usage: node r447_demo_coupling.js <AIOLtoric5>');
const SRC=path.join(ROOT,'src');
function load(f){vm.runInThisContext(fs.readFileSync(path.join(ROOT,f),'utf8'),{filename:f});}
['src/core/math.js','src/core/utils.js','src/core/bfs.js','src/core/cornea.js','src/core/iolPose.js','src/core/toric.js','src/core/optics.js','src/core/fft.js','src/core/psfMtf.js','src/core/opticsPipeline.js'].forEach(load);
load('src/io/pentacamParser.js'); load('src/core/toricSynth.js');
if(global.toricSynth&&!window.toricSynth)window.toricSynth=global.toricSynth;
load('src/core/toricSynthZernike.js');
const TO=require(path.join(SRC,'analysis','toricOptimizer.js'));
require(path.join(SRC,'analysis','iolPlaneTransportPropagate.js'));
const TRANSPORT=globalThis.AIOLsciIOLPlaneTransportPropagate;
const uiSource=fs.readFileSync(path.join(SRC,'ui','toricOptimizerTab.js'),'utf8');
const proxyStart=uiSource.indexOf('function _proxyEvaluator(');
const proxyEnd=uiSource.indexOf('\n  // ── Render the heatmap',proxyStart);
if(proxyStart<0||proxyEnd<0)throw new Error('could not extract production _proxyEvaluator');
const PROXY_EVALUATOR=vm.runInThisContext('('+uiSource.slice(proxyStart,proxyEnd).trim()+')');

const GRIDN=128,PUPIL=3.5,R=PUPIL/2,ELP=5.29,NAQ=1.336,SQRT6=Math.sqrt(6);
function getConst(name,file){const s=fs.readFileSync(file,'utf8');const re=new RegExp('const\\s+'+name+'\\s*=\\s*([`\"])([\\s\\S]*?)\\1\\s*;');const m=s.match(re);if(!m)throw new Error('missing '+name);return m[2];}
function decomp(b64){let b=Buffer.from(b64,'base64');if(b[0]===0x1f&&b[1]===0x8b)b=zlib.gunzipSync(b);return b.toString('utf8');}
const demoFile=path.join(SRC,'data','demoData.js');
const elev=parsePentacamCSV(decomp(getConst('DEMO_PENTACAM_B64',demoFile)));
addGradientsToSurf(elev.front); if(elev.backRelFront)addGradientsToSurf(elev.backRelFront); if(elev.back)addGradientsToSurf(elev.back);
global.APP={appState:{pentacam:{elevation:elev}}};
const grid=buildPupilGrid(PUPIL,GRIDN),N=GRIDN*GRIDN,gopt={X:grid.X,Y:grid.Y,mask:grid.mask,R_mm:R};
const cfg={nAir:1,nCornea:1.376,nAq:NAQ,gridN:GRIDN,pupilDiameter:PUPIL,corneaModel:'raytrace',wavelength:555};
const rt=corneaRaytraceOPL(grid,elev,cfg),raw=rt.opl_um;
const simKAxis=88;
const diag=TO.diagnoseAstigmatismAxisConventions(raw,gopt,simKAxis,{astigFitMaxOrder:4,referenceAxisSource:'demo_SimK'});
const applied=diag&&diag.autoApplyRecommended?diag.recommendedTransform:null;
const corrected=applied?TO.applyAstigmatismAxisTransform(raw,gopt,applied):Float64Array.from(raw);
function clinicalFromRawLike(a){const o=new Float64Array(a.length);for(let i=0;i<a.length;i++)o[i]=Number.isFinite(a[i])?-a[i]:NaN;return o;}
// Current UI path always negates `corneaOPD`, even if an axis correction has
// already changed its sign. Corrected path accounts for the sign already used.
const currentClinical=clinicalFromRawLike(corrected);
const factor=applied&&applied.sign<0?1:-1;
const fixedClinical=new Float64Array(N);for(let i=0;i<N;i++)fixedClinical[i]=Number.isFinite(corrected[i])?factor*corrected[i]:NaN;

function solveLS(W,basisFns){const p=basisFns.length,M=Array.from({length:p},()=>new Float64Array(p+1));let n=0;
 for(let k=0;k<N;k++){if(!grid.mask[k]||!Number.isFinite(W[k]))continue;const g=basisFns.map(fn=>fn(grid.X[k],grid.Y[k]));if(!g.every(Number.isFinite))continue;for(let i=0;i<p;i++){for(let j=0;j<p;j++)M[i][j]+=g[i]*g[j];M[i][p]+=g[i]*W[k];}n++;}
 if(n<50)return null;for(let c=0;c<p;c++){let q=c;for(let i=c+1;i<p;i++)if(Math.abs(M[i][c])>Math.abs(M[q][c]))q=i;[M[c],M[q]]=[M[q],M[c]];for(let i=c+1;i<p;i++){const f=M[i][c]/M[c][c];for(let j=c;j<=p;j++)M[i][j]-=f*M[c][j];}}
 const a=new Float64Array(p);for(let i=p-1;i>=0;i--){let v=M[i][p];for(let j=i+1;j<p;j++)v-=M[i][j]*a[j];a[i]=v/M[i][i];}return{a,n};}
const lowBasis=[()=>1,(x)=>x,(_,y)=>y,(x,y)=>x*x+y*y,(x,y)=>SQRT6*(x*x-y*y)/(R*R),(x,y)=>SQRT6*(2*x*y)/(R*R)];
function astig(W){const s=solveLS(W,lowBasis);if(!s)return null;const c5=s.a[4],c3=s.a[5],cyl=4*SQRT6*Math.hypot(c3,c5)/(R*R),wave=((.5*Math.atan2(c3,c5)*180/Math.PI)%180+180)%180;return{cyl,waveAxis:wave,positiveAxis:(wave+90)%180,c3,c5,coef:s.a};}
function makeEvaluator(){return PROXY_EVALUATOR;}
function axisym(W){const b=[()=>1,(x,y)=>x*x+y*y,(x,y)=>(x*x+y*y)**2,(x,y)=>(x*x+y*y)**3,(x,y)=>(x*x+y*y)**4],s=solveLS(W,b),o=new Float64Array(N);for(let k=0;k<N;k++){if(!grid.mask[k]||!Number.isFinite(W[k])){o[k]=NaN;continue;}const gg=b.map(fn=>fn(grid.X[k],grid.Y[k]));o[k]=gg.reduce((v,x,i)=>v+x*s.a[i],0);}return o;}
function deAstig(W){const a=astig(W),o=new Float64Array(N);for(let k=0;k<N;k++){if(!grid.mask[k]||!Number.isFinite(W[k])){o[k]=NaN;continue;}o[k]=W[k]-a.c5*lowBasis[4](grid.X[k],grid.Y[k])-a.c3*lowBasis[5](grid.X[k],grid.Y[k]);}return o;}
function radialObj(obj){const r=Float32Array.from(obj.radial.r_mm),z=Float32Array.from(obj.radial.z_um);return{x:Float64Array.from([-obj.diameter_mm/2,obj.diameter_mm/2]),y:Float64Array.from([-obj.diameter_mm/2,obj.diameter_mm/2]),w:Float64Array.from([0,0,0,0]),nx:2,ny:2,x0:-obj.diameter_mm/2,y0:-obj.diameter_mm/2,invDx:1/obj.diameter_mm,invDy:1/obj.diameter_mm,sourceKind:'implant_radial_1d',radial:{r_mm:r,z_um:z,maxR:r[r.length-1]}};}
function twoDObj(obj){const x=Float64Array.from(obj.x),y=Float64Array.from(obj.y),nx=x.length,ny=y.length,w=new Float64Array(nx*ny),two=Array.isArray(obj.w[0]);for(let j=0;j<ny;j++)for(let i=0;i<nx;i++){const v=two?obj.w[j][i]:obj.w[j*nx+i];w[j*nx+i]=v==null?NaN:+v;}return{x,y,w,nx,ny,x0:x[0],y0:y[0],invDx:1/(x[1]-x[0]),invDy:1/(y[1]-y[0])};}
function sampleJSONText(txt,pose){const obj=JSON.parse(txt),imp=obj.radial?radialObj(obj):twoDObj(obj);return sampleImplant(imp,grid.X,grid.Y,N,1,1,pose||null);}
const asphinaText=decomp(getConst('DEMO_IMPLANT_ZEISS_ASPHINA_409M_20D_B_FIRST_BEST_QUALITY_SOME_ASYMMETRY_B64',demoFile));
const asphina=sampleJSONText(asphinaText);
// Exact patient-specific pose displayed by the production demo (OD):
// eye-frame 0.384 mm temporal / -0.176 mm vertical and 2.92° temporal /
// -1.68° vertical become the raw-grid pose below through the OD sign contract.
const demoPatientPose={decXmm:-0.384,decYmm:-0.176,tiltXdeg:1.68,tiltYdeg:-2.92,rotDeg:0};
const asphinaPosed=sampleJSONText(asphinaText,demoPatientPose);
const clareonRaw=fs.readFileSync(path.join(ROOT,'AIOLsci_astfix','vendor','demoData_clareon.js'),'utf8');
const cm=clareonRaw.match(/DEMO_IMPLANT_R397_ALCON_CLAREON_22_20_0DX2_B64\s*=\s*`([^`]*)`/);if(!cm)throw new Error('missing Clareon R397 map');
const clareon=sampleJSONText(decomp(cm[1]));
function variants(full){return[{name:'cornea_only',base:null},{name:'axisymmetric_base',base:axisym(full)},{name:'measured_deastig_Z2',base:deAstig(full)},{name:'full_measured_base',base:full}];}
const Kf=43.53,Ks=46.67,Km=(Kf+Ks)/2;
function bestOf(r){const b=r&&(r.best||r.coarseBest||(r.result&&(r.result.best||r.result.coarseBest)));return b?{cyl:+b.cyl_D,axis:+b.axis_deg,residual:b.metrics&&b.metrics.residualCyl_D}:null;}
function legacy(base){return TO.optimizeToric({corneaOPD:corrected,grid:gopt,evaluator:makeEvaluator(),R_iol_mm:R,ELP_mm:ELP,cfg:{R_iol_mm:R,wavelength:555},K_flat_D:Kf,K_steep_D:Ks,K_mean_D:Km,biometry:{K_flat_D:Kf,K_steep_D:Ks,K_mean_D:Km,ELP_mm:ELP},beamScalingELP_mm:ELP,planeConversionELP_mm:ELP,physicalELP_mm:ELP,enableKPlaneConversionCalibration:false,iolBaseOPD:base,iolBaseOPDAlreadyAtIOLCoordinates:false,mcSamples:1,recommendationMode:'nominal',searchStrategy:'seeded_guarded',enableNominalFirstSearch:true,astigFitMaxOrder:4,nFineSeeds:2,surrounding_index:NAQ,mediumRefractiveIndex:NAQ});}
function bundle(clinical,base,label,adaptToOptimizerOPL){const land=corneaIOLPlaneRayLanding(grid,cfg,ELP);const tr=TRANSPORT(clinical,{X:grid.X,Y:grid.Y,mask:grid.mask},ELP,{nAq:NAQ,keepInputGrid:true,landing:land,requireTrueRayBundle:true,requireClinicalWConvention:true});if(!tr||!tr.ok)return{transport:tr,result:null};let optimizerOPD=tr.opd;if(adaptToOptimizerOPL){optimizerOPD=new Float64Array(tr.opd.length);for(let i=0;i<tr.opd.length;i++)optimizerOPD[i]=Number.isFinite(tr.opd[i])?-tr.opd[i]:NaN;}const args={iolPlaneField:{corneaOPD:optimizerOPD,grid:{X:tr.X,Y:tr.Y,mask:tr.mask,R_mm:tr.R_iol_mm},R_iol_mm:tr.R_iol_mm,modelVersion:tr.modelVersion+(adaptToOptimizerOPL?'_optimizer_opl_adapter':''),physicalELP_mm:ELP,ELPSource:'r447_demo_fixed'},optimizerOpts:{evaluator:makeEvaluator(),cfg:{R_iol_mm:tr.R_iol_mm,wavelength:555},mcSamples:1,recommendationMode:'nominal',searchStrategy:'seeded_guarded',enableNominalFirstSearch:true,astigFitMaxOrder:4,nFineSeeds:2,K_flat_D:Kf,K_steep_D:Ks,K_mean_D:Km,surrounding_index:NAQ,mediumRefractiveIndex:NAQ}};if(base){args.iolBaseOPD=base;args.iolBaseOPDProvenance=label;}else{args.noBaseIOLPhaseReason='r447_cornea_only';}const sh=TO.optimizeToricIOLPlaneShadow(args);return{transport:tr,result:sh,optimizerOPD};}
function fmt(b){return b?`${b.cyl.toFixed(2)} D @ ${b.axis.toFixed(0)}°`:'BLOCKED';}
console.log('=== R447 demo full coupling diagnostic ===');
console.log('elevation metadata',JSON.stringify({ACD_mm:elev.ACD_mm,simKFlat:elev.simKFlat,simKSteep:elev.simKSteep,simKAxis:elev.simKAxis}));
console.log('axis diagnostic',JSON.stringify({identity:diag.identity&&{cyl:diag.identity.cyl_D,axis:diag.identity.axis_positive_cylinder_deg,drift:diag.identityDrift_deg},best:diag.best&&{name:diag.best.name,cyl:diag.best.cyl_D,axis:diag.best.axis_positive_cylinder_deg,drift:diag.bestDrift_deg},auto:diag.autoApplyRecommended,applied}));
console.log('cornea astig raw/corrected/currentClinical/fixedClinical',astig(raw),astig(corrected),astig(currentClinical),astig(fixedClinical));
console.log('base astig Asphina',astig(asphina)); console.log('base astig Clareon R397',astig(clareon));
for(const fam of [{name:'Asphina radial zero pose',full:asphina},{name:'Asphina radial patient pose',full:asphinaPosed},{name:'Clareon measured R397',full:clareon}]){
 console.log('\n--- '+fam.name+' ---');
 console.log('branch\tlegacy\tbundle-current\tbundle-OPL-adapted\ttransport current/adapted');
 for(const v of variants(fam.full)){
  const l=bestOf(legacy(v.base));const bc=bundle(currentClinical,v.base,fam.name+':'+v.name+':current',false);const bf=bundle(fixedClinical,v.base,fam.name+':'+v.name+':adapted',true);
  console.log(`${v.name}\t${fmt(l)}\t${fmt(bestOf(bc.result))}\t${fmt(bestOf(bf.result))}\t${bc.transport&&bc.transport.ok?'ok':'FAIL '+(bc.transport&&bc.transport.reason)} / ${bf.transport&&bf.transport.ok?'ok':'FAIL '+(bf.transport&&bf.transport.reason)}`);
 }
}
