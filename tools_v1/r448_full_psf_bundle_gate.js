'use strict';
// R448 — symmetric full-PSF/MTF gate: historical ray-slope versus true-ray
// IOL-plane bundle. Both branches use the same production full optical
// evaluator, the same Asphina base IOL, the same coaxial pose and the same
// search. Only the cornea-to-IOL propagation changes.
const fs=require('fs'),path=require('path'),vm=require('vm'),zlib=require('zlib');
global.window=global; global.self=global;
const ROOT=process.argv[2]||path.resolve(__dirname,'..'),SRC=path.join(ROOT,'src');
function load(f){vm.runInThisContext(fs.readFileSync(path.join(ROOT,f),'utf8'),{filename:f});}
['src/core/math.js','src/core/utils.js','src/core/bfs.js','src/core/cornea.js','src/core/iolPose.js',
 'src/core/toric.js','src/core/optics.js','src/core/fft.js','src/core/psfMtf.js',
 'src/core/opticsPipeline.js'].forEach(load);
load('src/io/pentacamParser.js'); load('src/core/toricSynth.js');
if(global.toricSynth&&!window.toricSynth)window.toricSynth=global.toricSynth;
load('src/core/toricSynthZernike.js');
const TO=require(path.join(SRC,'analysis','toricOptimizer.js'));
const FULL=require(path.join(SRC,'analysis','toricEvaluatorFull.js'));
require(path.join(SRC,'analysis','iolPlaneTransportPropagate.js'));
const TRANSPORT=globalThis.AIOLsciIOLPlaneTransportPropagate;
vm.runInThisContext(fs.readFileSync(path.join(SRC,'data','exampleEyesData.js'),'utf8'),{filename:'exampleEyesData.js'});

const NAQ=1.336,KIDX=1.3375,SQRT6=Math.sqrt(6);
const GRIDN=Number.isFinite(+process.env.R448_GRID)?+process.env.R448_GRID:128;
const PUPIL=Number.isFinite(+process.env.R448_PUPIL)?+process.env.R448_PUPIL:3.5;
const MAX=Number.isFinite(+process.env.R448_MAX)?+process.env.R448_MAX:Infinity;
const SKIP=Number.isFinite(+process.env.R448_SKIP)?+process.env.R448_SKIP:0;
const STEP=0.75,R=PUPIL/2;
const fullCfg={disableR:true,optotypeKind:'etdrs',optotypeLogmar:0.25,mtfaMaxCyDeg:30,mtfaUseCSF:true,sceFromCfg:true};

function decomp(b64){let b=Buffer.from(b64,'base64');if(b[0]===0x1f&&b[1]===0x8b)b=zlib.gunzipSync(b);return b.toString('utf8');}
function getConst(name,file){const s=fs.readFileSync(file,'utf8'),re=new RegExp('const\\s+'+name+'\\s*=\\s*([`"])([\\s\\S]*?)\\1\\s*;'),m=s.match(re);if(!m)throw new Error('missing '+name);return m[2];}
function radialObj(obj){const r=Float32Array.from(obj.radial.r_mm),z=Float32Array.from(obj.radial.z_um);return{x:Float64Array.from([-obj.diameter_mm/2,obj.diameter_mm/2]),y:Float64Array.from([-obj.diameter_mm/2,obj.diameter_mm/2]),w:Float64Array.from([0,0,0,0]),nx:2,ny:2,x0:-obj.diameter_mm/2,y0:-obj.diameter_mm/2,invDx:1/obj.diameter_mm,invDy:1/obj.diameter_mm,sourceKind:'implant_radial_1d',radial:{r_mm:r,z_um:z,maxR:r[r.length-1]}};}
const demoFile=path.join(SRC,'data','demoData.js');
const asphinaObj=radialObj(JSON.parse(decomp(getConst('DEMO_IMPLANT_ZEISS_ASPHINA_409M_20D_B_FIRST_BEST_QUALITY_SOME_ASYMMETRY_B64',demoFile))));
function sampleBase(grid){return sampleImplant(asphinaObj,grid.X,grid.Y,grid.mask.length,1,1,null);}
function clinicalFromRaw(raw){const o=new Float64Array(raw.length);for(let i=0;i<raw.length;i++)o[i]=Number.isFinite(raw[i])?-raw[i]:NaN;return o;}
function rawEquivalentFromClinical(w){return clinicalFromRaw(w);}
function percentile(a,p){const v=a.filter(Number.isFinite).sort((x,y)=>x-y);if(!v.length)return NaN;const q=(v.length-1)*p,i=Math.floor(q),f=q-i;return v[i]+f*((v[i+1]===undefined?v[i]:v[i+1])-v[i]);}
function mean(a){const v=a.filter(Number.isFinite);return v.length?v.reduce((s,x)=>s+x,0)/v.length:NaN;}
function axisDist(a,b){let d=Math.abs((((a-b)%180)+180)%180);return d>90?180-d:d;}
function fitCyl(W,grid){const M=Array.from({length:6},()=>new Float64Array(7));let n=0;for(let k=0;k<W.length;k++){if(!grid.mask[k]||!Number.isFinite(W[k]))continue;const x=grid.X[k],y=grid.Y[k],g=[1,x,y,x*x+y*y,SQRT6*(x*x-y*y)/(grid.R_mm*grid.R_mm),SQRT6*(2*x*y)/(grid.R_mm*grid.R_mm)];for(let i=0;i<6;i++){for(let j=0;j<6;j++)M[i][j]+=g[i]*g[j];M[i][6]+=g[i]*W[k];}n++;}if(n<24)return{cyl:NaN,axis:NaN};for(let c=0;c<6;c++){let p=c;for(let i=c+1;i<6;i++)if(Math.abs(M[i][c])>Math.abs(M[p][c]))p=i;[M[c],M[p]]=[M[p],M[c]];for(let i=c+1;i<6;i++){const f=M[i][c]/M[c][c];for(let j=c;j<7;j++)M[i][j]-=f*M[c][j];}}const a=new Float64Array(6);for(let i=5;i>=0;i--){let v=M[i][6];for(let j=i+1;j<6;j++)v-=M[i][j]*a[j];a[i]=v/M[i][i];}const cyl=4*SQRT6*Math.hypot(a[4],a[5])/(grid.R_mm*grid.R_mm),wave=((.5*Math.atan2(a[5],a[4])*180/Math.PI)%180+180)%180;return{cyl,axis:(wave+90)%180};}
function evaluator(){return FULL.makeOpticalEvaluator(fullCfg);}
function fullAppCfg(grid){return{R_iol_mm:grid.R_mm,gridN:GRIDN,padFactor:2,wavelength:555,nAq:NAQ,fEye:16.84,polyEnabled:false,sceEnabled:false};}
function shapedGrid(g,r){const n=Math.round(Math.sqrt(g.mask.length)),x=g.x?Float64Array.from(g.x):new Float64Array(n),y=g.y?Float64Array.from(g.y):new Float64Array(n);if(!g.x)for(let i=0;i<n;i++)x[i]=g.X[i];if(!g.y)for(let j=0;j<n;j++)y[j]=g.Y[j*n];return{X:g.X,Y:g.Y,mask:g.mask,R_mm:r,x,y,gridN:n};}
function common(grid,base,Kf,Ks,Km){return{grid,cfg:fullAppCfg(grid),R_iol_mm:grid.R_mm,iolBaseOPD:base,iolBaseOPDAlreadyAtIOLCoordinates:true,evaluator:evaluator(),metricWeights:FULL.DEFAULTS.compositeWeights,mcSamples:1,recommendationMode:'nominal',searchStrategy:'seeded_guarded',enableNominalFirstSearch:true,astigFitMaxOrder:4,nFineSeeds:2,K_flat_D:Kf,K_steep_D:Ks,K_mean_D:Km,surrounding_index:NAQ,mediumRefractiveIndex:NAQ};}
function best(res){return res&&(res.best||res.coarseBest);}
function physicalMetric(field,grid,base,b){const tor=window.toricSynthZernike.synthesizeToricIOL_OPD({X:grid.X,Y:grid.Y,mask:grid.mask,cyl_D:b.cyl_D,axis_deg:b.axis_deg,R_iol_mm:grid.R_mm,iol_refractive_index:1.55,surrounding_index:NAQ,inputScaleAlongAxis:1,inputScalePerpendicular:1});const total=new Float64Array(field.length);for(let i=0;i<field.length;i++)total[i]=grid.mask[i]&&Number.isFinite(field[i])&&Number.isFinite(base[i])&&Number.isFinite(tor[i])?field[i]+base[i]+tor[i]:NaN;const om=evaluator()(total,grid,fullAppCfg(grid),{});om._residualZ2=fitCyl(total,grid);return om;}

const eyes=global.EXAMPLE_EYES_DATA.filter(e=>e.ele&&e.ele!=='DEMO'&&e.bfs&&e.cur&&e.pac).slice(SKIP,SKIP+MAX),rows=[];
console.log('# R448 full PSF/MTF symmetric gate · pupil '+PUPIL+' mm · grid '+GRIDN+' · eyes '+eyes.length);
for(let k=0;k<eyes.length;k++){
 const e=eyes[k];let elev;
 try{elev=parsePentacamCSV(decomp(e.ele));addGradientsToSurf(elev.front);if(elev.backRelFront)addGradientsToSurf(elev.backRelFront);if(elev.back)addGradientsToSurf(elev.back);}catch(err){console.log(e.id+' PARSE_FAIL '+err.message);continue;}
 global.APP={cache:{vsotfSupport:new Map()},appState:{pentacam:{elevation:elev}}};const g0=buildPupilGrid(PUPIL,GRIDN),grid0=shapedGrid(g0,R),cfgRT={nAir:1,nCornea:1.376,nAq:NAQ,gridN:GRIDN,pupilDiameter:PUPIL,corneaModel:'raytrace',wavelength:555};
 const rt=corneaRaytraceOPL(g0,elev,cfgRT),raw=rt.opl_um,cc=fitCyl(raw,grid0),Km=1000*(KIDX-1)/7.8,Kf=Km-cc.cyl/2,Ks=Km+cc.cyl/2,ELP=Number.isFinite(+elev.ACD_mm)?+(+elev.ACD_mm+0.7).toFixed(2):4.5;
 const base0=sampleBase(grid0);let legacy,bundle,tr;
 const t0=Date.now();
 try{legacy=TO.optimizeToric(Object.assign(common(grid0,base0,Kf,Ks,Km),{corneaOPD:raw,ELP_mm:ELP,physicalELP_mm:ELP,beamScalingELP_mm:ELP,planeConversionELP_mm:ELP,enableKPlaneConversionCalibration:false,biometry:{K_flat_D:Kf,K_steep_D:Ks,K_mean_D:Km,ELP_mm:ELP}}));}catch(err){console.log(e.id+' LEGACY_FAIL '+err.message);continue;}
 try{const land=corneaIOLPlaneRayLanding(g0,cfgRT,ELP);if(!land||!land.ok)throw new Error('landing '+(land&&land.reason));tr=TRANSPORT(clinicalFromRaw(raw),grid0,ELP,{nAq:NAQ,keepInputGrid:true,landing:land,requireTrueRayBundle:true,requireClinicalWConvention:true});if(!tr||!tr.ok)throw new Error('transport '+(tr&&tr.reason));const grid1=shapedGrid(tr,tr.R_iol_mm),base1=sampleBase(grid1),bundleFit=fitCyl(rawEquivalentFromClinical(tr.opd),grid1),baseFit=fitCyl(base1,grid1),opt=Object.assign(common(grid1,base1,Kf,Ks,Km),{corneaOPD:rawEquivalentFromClinical(tr.opd),ELP_mm:0,physicalELP_mm:ELP,corneaOPDPrePropagatedToIOLPlane:true,disablePrepropagatedZ2Restore:true,disableIOLBeamScaling:true,enableKPlaneConversionCalibration:false,biometry:{K_flat_D:Kf,K_steep_D:Ks,K_mean_D:Km,ELP_mm:ELP}});bundle=TO.optimizeToric(opt);const lb=best(legacy),bb=best(bundle),mL=physicalMetric(opt.corneaOPD,grid1,base1,lb),mB=physicalMetric(opt.corneaOPD,grid1,base1,bb),mZ=physicalMetric(opt.corneaOPD,grid1,base1,{cyl_D:bundleFit.cyl,axis_deg:bundleFit.axis}),dc=bb.cyl_D-lb.cyl_D,da=axisDist(bb.axis_deg,lb.axis_deg),clin=Math.max(lb.cyl_D,bb.cyl_D)>=0.75;rows.push({id:e.id,label:e.l,side:e.eye,ELP_mm:ELP,corneal_cyl_D:cc.cyl,corneal_axis_deg:cc.axis,bundle_field_cyl_D:bundleFit.cyl,bundle_field_axis_deg:bundleFit.axis,base_cyl_D:baseFit.cyl,legacy_cyl_D:lb.cyl_D,legacy_axis_deg:lb.axis_deg,bundle_cyl_D:bb.cyl_D,bundle_axis_deg:bb.axis_deg,delta_cyl_D:dc,delta_axis_deg:da,axis_clinically_relevant:clin,legacy_physical_MTFa:mL.MTFa,bundle_physical_MTFa:mB.MTFa,z2_candidate_physical_MTFa:mZ.MTFa,legacy_residual_z2_D:mL._residualZ2.cyl,bundle_residual_z2_D:mB._residualZ2.cyl,z2_candidate_residual_z2_D:mZ._residualZ2.cyl,delta_physical_MTFa:mB.MTFa-mL.MTFa,commercial_step_changed:Math.round(lb.cyl_D/STEP)!==Math.round(bb.cyl_D/STEP),beam_shrinkage_pct:tr.shrinkage_pct,elapsed_s:(Date.now()-t0)/1000});console.log(`${k+1}/${eyes.length} ${e.id} Z2 ${cc.cyl.toFixed(2)}@${cc.axis.toFixed(0)} -> ${bundleFit.cyl.toFixed(2)}@${bundleFit.axis.toFixed(0)} base ${baseFit.cyl.toExponential(1)} | H ${lb.cyl_D.toFixed(2)}@${lb.axis_deg.toFixed(0)} B ${bb.cyl_D.toFixed(2)}@${bb.axis_deg.toFixed(0)} | residual Z2 H/B/Z ${mL._residualZ2.cyl.toFixed(2)}/${mB._residualZ2.cyl.toFixed(2)}/${mZ._residualZ2.cyl.toFixed(2)} | MTF H/B/Z ${mL.MTFa.toFixed(5)}/${mB.MTFa.toFixed(5)}/${mZ.MTFa.toFixed(5)} t ${((Date.now()-t0)/1000).toFixed(1)}s`);
 }catch(err){console.log(e.id+' BUNDLE_FAIL '+err.message);continue;}
}
const absC=rows.map(r=>Math.abs(r.delta_cyl_D)),axis=rows.filter(r=>r.axis_clinically_relevant).map(r=>r.delta_axis_deg),dM=rows.map(r=>r.delta_physical_MTFa),summary={n:rows.length,pupil_mm:PUPIL,gridN:GRIDN,median_abs_delta_cyl_D:percentile(absC,.5),p95_abs_delta_cyl_D:percentile(absC,.95),max_abs_delta_cyl_D:percentile(absC,1),median_axis_delta_deg:percentile(axis,.5),p95_axis_delta_deg:percentile(axis,.95),max_axis_delta_deg:percentile(axis,1),mean_delta_physical_MTFa:mean(dM),median_delta_physical_MTFa:percentile(dM,.5),bundle_metric_not_worse_n:rows.filter(r=>r.delta_physical_MTFa>=-1e-9).length,commercial_step_changes:rows.filter(r=>r.commercial_step_changed).length};
summary.gates={n_at_least_25:summary.n>=25,median_abs_cyl_le_0_15:summary.median_abs_delta_cyl_D<=.15,p95_abs_cyl_le_0_50:summary.p95_abs_delta_cyl_D<=.50,median_axis_le_2:summary.median_axis_delta_deg<=2,p95_axis_le_10:summary.p95_axis_delta_deg<=10,no_physical_MTFa_regression:summary.bundle_metric_not_worse_n===summary.n,commercial_step_change_le_10pct:summary.commercial_step_changes<=Math.floor(.1*summary.n)};summary.pass=Object.values(summary.gates).every(Boolean);
console.log('\nSUMMARY '+JSON.stringify(summary,null,2));
const out=process.env.R448_OUT||path.join('/private/tmp',`r448_full_psf_bundle_gate_p${PUPIL.toFixed(1)}_g${GRIDN}.json`);fs.writeFileSync(out,JSON.stringify({contract:'R448_symmetric_full_PSF_MTF_Asphina_zero_pose',summary,rows},null,2));console.log('OUT '+out);
