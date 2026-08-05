'use strict';
const fs=require('fs'), path=require('path'), vm=require('vm');
const ROOT=process.argv[2] || path.resolve(__dirname, '..', '..');
global.window=global; global.self=global;
function load(f){vm.runInThisContext(fs.readFileSync(path.join(ROOT,f),'utf8'),{filename:f});}
['src/core/math.js','src/core/utils.js','src/core/iolPose.js','src/core/toric.js','src/core/cornea.js','src/core/optics.js','src/core/pupilGeometry.js','src/ui/pupilAnnotation.js'].forEach(load);
const PG=global.AIOLsciPupilGeometry, PA=global.AIOLsciPupilAnnotation;
let fail=0, n=0;
function gate(name,cond,detail){n++; if(!cond) fail++; console.log((cond?'PASS':'FAIL')+'  '+name+(detail?' ['+detail+']':''));}
// null must never be silently treated as 0
gate('null depth is not converted to zero', Number.isNaN(PG.magnificationFactor(null,43,1.336)));
// unknown source semantics must not create an anatomical number
let g=PG.computePupilGeometry({input:{diameter_mm:5,semantic:'unknown'},cornea:{K_mean_D:43},depths:{ACD_mm:3.2,ACDSemantic:'front_vertex_to_anterior_lens',ELP_mm:4.6}});
gate('unknown pupil semantic blocks anatomical conversion', g.anatomicalIris===null && g.warnings.some(x=>/semantic unknown/.test(x)));
// ACD semantics are different by one CCT and must not be conflated
const ge=PG.computePupilGeometry({input:{diameter_mm:5,semantic:'entrance_pupil'},cornea:{K_mean_D:43},depths:{ACD_mm:3.2,CCT_um:545,ACDSemantic:'endothelium_to_anterior_lens',ELP_mm:4.6}});
const gf=PG.computePupilGeometry({input:{diameter_mm:5,semantic:'entrance_pupil'},cornea:{K_mean_D:43},depths:{ACD_mm:3.2,CCT_um:545,ACDSemantic:'front_vertex_to_anterior_lens',ELP_mm:4.6}});
gate('ACD semantic changes iris depth by CCT',Math.abs((ge.anatomicalIris.planeDepth_mm-gf.anatomicalIris.planeDepth_mm)-0.545)<1e-12);
gate('wrong ACD semantic would alter 5-mm anatomical estimate by >0.08 mm',Math.abs(ge.anatomicalIris.diameterEq_mm-gf.anatomicalIris.diameterEq_mm)>0.08);
// K1/flat-axis convention: low power yields the larger diameter along that same axis
const p=PG.footprintParaxial(5,4.5,42,44,10,1.336);
gate('paraxial major axis follows lower-power K1/flat axis',p.ok && Math.abs(p.axis_deg-10)<1e-9,'axis='+p.axis_deg);
// near-circular second moments: axis is undefined rather than a noisy arbitrary angle
const Xt=[],Yt=[]; for(let j=0;j<64;j++){const r=Math.sqrt((j+0.5)/64); for(let k=0;k<64;k++){const a=2*Math.PI*k/64;Xt.push(r*Math.cos(a));Yt.push(r*Math.sin(a));}}
const fc=PG.footprintFromLandings(Xt,Yt,null,{});
gate('near-circular footprint suppresses unstable axis',fc.ok && fc.axis_deg===null,'ratio='+fc.ellipticityRatio);
// stale landing from another pupil is rejected
const stale={Xt:Float64Array.from([-.5,.5,-.5,.5,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]),Yt:Float64Array.from([-.5,-.5,.5,.5,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]),valid:new Uint8Array(24).fill(1),sourcePupilDiameter_mm:3,planeDepth_mm:4.6};
const gs=PG.computePupilGeometry({input:{diameter_mm:5,semantic:'entrance_pupil'},cornea:{K_mean_D:43,K1_D:42,K2_D:44,axis_deg:10},depths:{ACD_mm:3.2,ACDSemantic:'front_vertex_to_anterior_lens',ELP_mm:4.6},landing:stale});
gate('landing from wrong pupil is rejected',gs.iolPlaneBeam && gs.iolPlaneBeam.authoritative===false && gs.warnings.some(x=>/landing_pupil_mismatch/.test(x)));
// source-aware runtime context: biometry ACD defaults front-vertex, Pentacam elevation ACD defaults endothelial
global.APP={appState:{biometry:{K_flat_D:42,K_steep_D:44,K_flat_axis_deg:10,ACD_mm:3.2,CCT_um:545,physicalIOLPlane:{E_mm:4.7}}}};
let c=PA.collectContext({});
gate('biometry ACD defaults to front-vertex semantic',c.depths.ACDSemantic==='front_vertex_to_anterior_lens',c.depths.ACDSemantic);
gate('actual physicalIOLPlane ELP has priority',Math.abs(c.depths.ELP_mm-4.7)<1e-12,c.depths.ELPSource);
gate('K_flat/K_steep aliases are consumed',c.cornea.K1_D===42 && c.cornea.K2_D===44 && c.cornea.axis_deg===10);

// Raw-grid oblique axis must be mirrored for OD into the clinical temporal-positive frame.
const Xo=[],Yo=[]; const th=10*Math.PI/180;
for(let j=0;j<32;j++){const r=Math.sqrt((j+0.5)/32);for(let k=0;k<32;k++){const a=2*Math.PI*k/32;const u=2*r*Math.cos(a),v=1.6*r*Math.sin(a);Xo.push(u*Math.cos(th)-v*Math.sin(th));Yo.push(u*Math.sin(th)+v*Math.cos(th));}}
global.APP={appState:{biometry:{eyeSide:'OD',K_mean_D:43,ACD_mm:3.2,ELP_mm:4.6}}};
const go=PA.geometry({pupil_mm:5,eyeSide:'OD',landing:{Xt:Xo,Yt:Yo,valid:null,sourcePupilDiameter_mm:5,planeDepth_mm:4.6,axisFrame:'raw_grid_world_vertex_centred'}});
gate('OD raw-grid oblique beam axis is mirrored into clinical eye-frame',go && go.iolPlaneBeam && Math.abs(go.iolPlaneBeam.axis_deg-170)<0.2,'axis='+go.iolPlaneBeam.axis_deg);

// Global field without self-describing pupil+ELP must not be reused blindly
global.APP={appState:{biometry:{K_mean_D:43,ACD_mm:3.2,ELP_mm:4.6},lastIOLPlaneField:{landingXt:new Float64Array(30),landingYt:new Float64Array(30),landingValid:new Uint8Array(30).fill(1)}}};
gate('unqualified global landing is not reused',PA.lastLanding(5,4.6,null)===null);
console.log(`--- ${n-fail}/${n} checks passed ---`);
if(fail){process.exitCode=1;} else console.log('R274 pupil geometry integration contract OK');
