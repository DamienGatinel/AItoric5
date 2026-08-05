'use strict';
const fs=require('fs'), path=require('path'), vm=require('vm');
const ROOT=process.argv[2] || path.resolve(__dirname,'..','..');
global.window=global; global.self=global;
function load(rel){vm.runInThisContext(fs.readFileSync(path.join(ROOT,rel),'utf8'),{filename:rel});}
load('src/core/pupilGeometry.js');
load('src/ui/pupilAnnotation.js');
const PA=global.AIOLsciPupilAnnotation;
let n=0, fail=0;
function gate(name,cond,detail){n++; if(!cond) fail++; console.log((cond?'PASS':'FAIL')+'  '+name+(detail?' ['+detail+']':''));}
function beam(){return {diameterEq_mm:4.0,major_mm:4.1,minor_mm:3.9,axis_deg:10,axisFrame:'raw_grid_world_vertex_centred',ellipticityRatio:4.1/3.9,centerWorld_mm:{x:0.2,y:0.1},nRays:100,method:'second_moment_ellipse_on_true_ray_landings',authoritative:true};}
function snap(over){return Object.assign({contract:'R275_result_pupil_geometry_v1',sourcePupilDiameter_mm:5,physicalELP_mm:4.6,opticalModelVersion:'iol_plane_raybundle_astig_physical_focus_v1',eyeSideAtRun:'OS',poseId:'pose-A',runId:'run-A',iolPlaneBeam:beam(),landingsRetained:false},over||{});}

gate('snapshot without contract is rejected', PA.snapshotBeam({pupilGeometry:Object.assign(snap(),{contract:null}),opticalModelVersion:'iol_plane_raybundle_astig_physical_focus_v1'},5,4.6)===null);
gate('snapshot without finite ELP is rejected', PA.snapshotBeam({pupilGeometry:Object.assign(snap(),{physicalELP_mm:null}),opticalModelVersion:'iol_plane_raybundle_astig_physical_focus_v1'},5,4.6)===null);
gate('snapshot with foreign model is rejected', PA.snapshotBeam({pupilGeometry:snap({opticalModelVersion:'foreign'}),opticalModelVersion:'iol_plane_raybundle_astig_physical_focus_v1'},5,4.6)===null);
gate('snapshot with foreign pose is rejected when pose is specified', PA.snapshotBeam({pupilGeometry:snap(),opticalModelVersion:'iol_plane_raybundle_astig_physical_focus_v1'},5,4.6,{expectedPoseId:'pose-B'})===null);

// Per-result ELP must win over a later global app-state change.
global.APP={appState:{biometry:{K_mean_D:43,ACD_mm:3.2,ELP_mm:5.0,eyeSide:'OD'}}};
let res={opticalModelVersion:'iol_plane_raybundle_astig_physical_focus_v1',pupilGeometry:snap()};
let g=PA.geometry({pupil_mm:5,result:res});
gate('result snapshot survives global ELP drift',g&&g.iolPlaneBeam&&g.iolPlaneBeam.fromResultSnapshot===true,g&&g.iolPlaneBeam&&g.iolPlaneBeam.method);
gate('eye side stored at run wins over current global side',g&&Math.abs(g.iolPlaneBeam.axis_deg-10)<1e-12,'axis='+(g&&g.iolPlaneBeam&&g.iolPlaneBeam.axis_deg));

// Missing laterality must hide a raw-grid axis rather than label it clinical.
res={opticalModelVersion:'iol_plane_raybundle_astig_physical_focus_v1',pupilGeometry:snap({eyeSideAtRun:null})};
global.APP={appState:{biometry:{K_mean_D:43,ACD_mm:3.2,ELP_mm:4.6}}};
g=PA.geometry({pupil_mm:5,result:res});
gate('raw-grid axis is hidden when laterality is unresolved',g&&g.iolPlaneBeam&&g.iolPlaneBeam.axis_deg===null&&g.iolPlaneBeam.axis_deg_raw===10);

// Explicit result failure must not borrow another global result's field.
global.APP={appState:{biometry:{K_mean_D:43,ACD_mm:3.2,ELP_mm:4.6,eyeSide:'OS'},toricLastResult:{shadowIOLPlaneField:{landingXt:new Float64Array(30),landingYt:new Float64Array(30),landingValid:new Uint8Array(30).fill(1),sourcePupilDiameter_mm:5,planeDepth_mm:4.6,axisFrame:'raw_grid_world_vertex_centred'}}}};
res={opticalModelVersion:'iol_plane_raybundle_astig_physical_focus_v1',pupilGeometry:snap({sourcePupilDiameter_mm:3})};
g=PA.geometry({pupil_mm:5,result:res});
gate('invalid explicit result does not fall through to global landing',!g||!g.iolPlaneBeam||g.iolPlaneBeam.authoritative!==true,g&&g.iolPlaneBeam&&g.iolPlaneBeam.method);

// Unknown device source is not silently declared an entrance pupil.
global.APP={appState:{biometry:{K_mean_D:43,ACD_mm:3.2,ELP_mm:4.6}}};
g=PA.geometry({pupil_mm:5,source:'UnknownTopographer'});
gate('unknown device semantic blocks anatomical conversion',g&&g.anatomicalIris===null&&g.warnings.some(x=>/semantic unknown/.test(x)));
// The explicit simulation-plane pupil remains an entrance pupil by contract.
g=PA.geometry({pupil_mm:5});
gate('simulation pupil remains an entrance pupil by model contract',g&&g.anatomicalIris&&Number.isFinite(g.anatomicalIris.diameterEq_mm));

console.log(`--- ${n-fail}/${n} checks passed ---`);
if(fail){process.exitCode=1;} else console.log('R276 pupil snapshot identity contract OK');
