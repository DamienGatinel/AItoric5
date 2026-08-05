'use strict';
const fs=require('fs'), path=require('path'), vm=require('vm');
global.window=global; global.self=global;
const ROOT=path.resolve(__dirname,'..'), SRC=path.join(ROOT,'src');
function load(f){vm.runInThisContext(fs.readFileSync(f,'utf8'),{filename:f});}
function assert(c,m,d){if(!c){const e=new Error(m);e.detail=d;throw e;}}
['core/math.js','core/utils.js','core/iolPose.js','core/toric.js','core/cornea.js','core/optics.js']
  .forEach(f=>load(path.join(SRC,f)));
require(path.join(SRC,'analysis','iolPlaneTransportPropagate.js'));
const V1=require(path.join(SRC,'analysis','iolPlaneAstigPhysicalFocusV1.js'));

// Per-ray validity must survive the legacy finite-vector clamp.
{
  const N=2, a=new Float64Array([0,0]), z=new Float64Array([1,1]);
  const nx=new Float64Array([0,NaN]), ny=new Float64Array([0,0]), nz=new Float64Array([1,1]);
  const r=refractDirection(a,a,z,nx,ny,nz,1,1.336,N);
  assert(r.invalidMask && r.invalidMask[0]===0 && r.invalidMask[1]===1,'per-ray invalidMask contract failed',r);
}

function buildCornea(){
  return buildReferenceBiconicCornea({diameterMm:10,gridN:141,thicknessMm:0.55,
    antRx:7.6,antRy:8.0,antQx:-0.25,antQy:-0.25,
    postRx:6.4,postRy:6.4,postQx:-0.24,postQy:-0.24,
    posteriorShellModel:'independent_biconic'});
}
const elev=buildCornea();
global.APP={appState:{pentacam:{elevation:elev}}};
const n=128,N=n*n,pd=3.49;
const grid=buildPupilGrid(pd,n,{cx:0.35,cy:-0.08,source:'R267_contract_chord'});
const cfg={nAir:1,nCornea:1.376,nAq:1.336,gridN:n,pupilDiameter:pd,corneaModel:'raytrace'};
const rt=corneaRaytraceOPL(grid,elev,cfg);
const W=new Float64Array(N);
for(let i=0;i<N;i++)W[i]=(grid.mask[i]&&Number.isFinite(rt.opl_um[i]))?-rt.opl_um[i]:NaN;

assert(corneaIOLPlaneRayLanding(grid,cfg,0).ok===false,'zero physical ELP must fail closed');
const land=corneaIOLPlaneRayLanding(grid,cfg,4.6);
assert(land.ok&&land.trueOPLAtTargetPlane===true,'true target-plane OPL landing missing',land);
assert(land.wavefrontConvention==='clinical_W_equals_minus_OPL','landing wavefront convention missing',land);
assert(land.rayCoverage_pct>99,'regular-cornea ray coverage unexpectedly low',land.rayCoverage_pct);
assert(Number.isFinite(land.beamCenterWorld_mm.x)&&Number.isFinite(land.beamCenterWorld_mm.y),'beam centre missing');

const transport=global.AIOLsciIOLPlaneTransportPropagate;
const noBundle=transport(W,{X:grid.X,Y:grid.Y,mask:grid.mask},4.6,{nAq:1.336,requireTrueRayBundle:true});
assert(!noBundle.ok&&/true_ray_bundle_required/.test(noBundle.reason),'strict transport accepted gradient fallback',noBundle);
const wrong=new Float64Array(N);
for(let i=0;i<N;i++)wrong[i]=Number.isFinite(W[i])?-W[i]:NaN;
const wrongRes=transport(wrong,{X:grid.X,Y:grid.Y,mask:grid.mask},4.6,{nAq:1.336,landing:land,requireTrueRayBundle:true,requireClinicalWConvention:true});
assert(!wrongRes.ok&&/sign_mismatch/.test(wrongRes.reason),'wrong W sign was not rejected',wrongRes);

// A posed source-world field must be mapped onto the target-world beam grid.
const posed=new Float64Array(N);
for(let i=0;i<N;i++)posed[i]=grid.mask[i]
  ? 0.15*grid.XWorld[i]*grid.XWorld[i]-0.08*grid.YWorld[i]+0.03*grid.XWorld[i]*grid.YWorld[i]
  : NaN;
const missingFrame=V1.composeCombinedField({corneaOPD:W,grid,ELP_mm:4.6,ELPSource:'contract',landing:land,implantOPD:posed,nAq:1.336});
assert(!missingFrame.ok&&missingFrame.reason==='explicit_posed_opd_frame_required','ambiguous posed-OPD frame was accepted',missingFrame);
const field=V1.composeCombinedField({corneaOPD:W,grid,ELP_mm:4.6,ELPSource:'contract',landing:land,
  implantOPD:posed,implantOPDFrame:'source_world_grid',nAq:1.336});
assert(field.ok,'frozen field failed',field);
assert(field.contractVersion==='R267_target_world_pose_aligned_v1','wrong R267 field contract',field.contractVersion);
assert(field.composition.implantResampledToTargetWorld===true,'posed IOL not target-world aligned',field.composition);
let err=0;
for(let i=0;i<N;i++){
  err=Math.max(err,Math.abs((field.XWorld[i]-field.XLocal[i])-field.beamCenterWorld_mm.x));
  err=Math.max(err,Math.abs((field.YWorld[i]-field.YLocal[i])-field.beamCenterWorld_mm.y));
}
assert(err<1e-10,'target local/world coordinate relation failed',err);
assert(field.naturalFocus&&field.naturalFocus.fitSource==='production_fitPistonTiltDefocus','production PTD fit not used',field.naturalFocus);

// Static wiring contract for the mini-checkout.
const html=fs.readFileSync(path.join(ROOT,'index.html'),'utf8');
const sim=fs.readFileSync(path.join(SRC,'core','simulation.js'),'utf8');
assert(html.indexOf('iolPlaneAstigPhysicalFocusV1.js')>=0,'frozen model not loaded by index');
assert(html.indexOf('iolPlaneAstigPhysicalFocusV1.js')<html.indexOf('src/core/simulation.js'),'frozen model must load before simulation');
assert(sim.includes("implantOPDFrame: 'source_world_grid'"),'simulation does not declare posed-OPD frame');
assert(sim.includes("mode: 'natural_combined_field'"),'simulation does not bypass legacy focus on frozen field');
assert(sim.includes('allowIOLPlaneTransportLegacyFallback === true'),'explicit-only fallback gate missing');

console.log('R267 post-integration ray-validity / pose-frame / frozen-wiring contract OK');
