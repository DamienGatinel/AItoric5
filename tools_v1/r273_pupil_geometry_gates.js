'use strict';
// ============================================================================
//  r273_pupil_geometry_gates.js — contract gates for src/core/pupilGeometry.js
//
//  1  d = 0 or K = 0            → anatomical == entrance (no magnification)
//  2  Zemax anchor              → K̄ 42.9 D, d 4.40 mm gives µ = 0.8587
//                                 (5.24 mm corneal → 4.50 mm internal),
//                                 i.e. the ×1.1646 rule measured in Zemax
//  3  round trip                → entrance → anatomical → entrance is exact
//  4  no double correction      → a value declared anatomical is magnified,
//                                 never demagnified again
//  5  spherical cornea          → true-ray footprint is circular (ratio ≈ 1)
//  6  toric cornea              → footprint elliptical, smaller diameter along
//                                 the steeper meridian, paraxial cross-check
//                                 within a few percent of the ray trace
//  7  ELP monotonicity          → deeper plane ⇒ smaller beam
//  8  OD/OG mirror              → identical diameters, axis mirrored
//  9  Pentacam depth semantics  → endothelial ACD gets CCT added once
//  10 decentration              → beam-to-IOL offset matches the injected shift
//
//  Exit ≠ 0 on any failure.
// ============================================================================
const fs = require('fs'), path = require('path'), vm = require('vm');
global.window = global; global.self = global;
const ROOT = path.resolve(__dirname, '..'), SRC = path.join(ROOT, 'src');
function load(f) { vm.runInThisContext(fs.readFileSync(path.join(SRC, f), 'utf8'), { filename: f }); }
['core/math.js','core/utils.js','core/iolPose.js','core/toric.js','core/cornea.js','core/optics.js']
  .forEach(load);
const PG = require(path.join(SRC, 'core', 'pupilGeometry.js'));

let failures = 0, checks = 0;
function gate(name, cond, detail) {
  checks++;
  const ok = !!cond;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`);
  return ok;
}
const NAQ = 1.336, GRIDN = 128, KIDX = 1.3375;

console.log('--- R274 pupil geometry gates (' + PG.CONTRACT + ') ---');

// ---------------- 1 — degenerate cases ------------------------------------
gate('1 d=0 → magnification 1', Math.abs(PG.magnificationFactor(0, 43, NAQ) - 1) < 1e-12);
gate('1 K=0 → magnification 1', Math.abs(PG.magnificationFactor(4.4, 0, NAQ) - 1) < 1e-12);
gate('1 d=0 → anatomical == entrance',
  Math.abs(PG.anatomicalFromEntrance(5.0, 0, 43, NAQ) - 5.0) < 1e-12);

// ---------------- 2 — Zemax anchor ----------------------------------------
{
  const mu = PG.magnificationFactor(4.40, 42.9, NAQ);
  gate('2 µ(4.40 mm, 42.9 D) = 0.8587', Math.abs(mu - 0.8587) < 5e-4, 'µ=' + mu.toFixed(4));
  const Dint = PG.anatomicalFromEntrance(5.24, 4.40, 42.9, NAQ);
  gate('2 5.24 mm corneal → 4.50 mm internal (±0.01)', Math.abs(Dint - 4.50) < 0.01,
    Dint.toFixed(3) + ' mm');
  const Dint2 = PG.anatomicalFromEntrance(3.49, 4.40, 42.9, NAQ);
  gate('2 3.49 mm corneal → 3.00 mm internal (±0.01)', Math.abs(Dint2 - 3.00) < 0.01,
    Dint2.toFixed(3) + ' mm');
  gate('2 ratio reproduces the measured ×1.1646 rule', Math.abs(1 / mu - 1.1646) < 1e-3,
    (1 / mu).toFixed(4));
}

// ---------------- 3 — round trip ------------------------------------------
{
  const D = 4.87, d = 3.9, K = 43.5;
  const back = PG.entranceFromAnatomical(PG.anatomicalFromEntrance(D, d, K, NAQ), d, K, NAQ);
  gate('3 entrance → anatomical → entrance is exact', Math.abs(back - D) < 1e-12);
}

// ---------------- 4 / 9 — semantics, no double correction ------------------
{
  const depths = { ACD_mm: 3.20, CCT_um: 545, ELP_mm: 4.6, ACDSemantic: 'endothelium_to_anterior_lens' };   // Pentacam internal/endothelial
  const cornea = { K_mean_D: 43.0 };
  const asEntrance = PG.computePupilGeometry({
    input: { diameter_mm: 5.00, source: 'Pentacam', semantic: 'entrance_pupil' },
    cornea, depths, nAq: NAQ });
  const asAnatomical = PG.computePupilGeometry({
    input: { diameter_mm: 5.00, source: 'Pentacam3D', semantic: 'anatomical_iris' },
    cornea, depths, nAq: NAQ });
  gate('9 endothelial ACD + CCT used as iris depth (3.20+0.545)',
    Math.abs(asEntrance.anatomicalIris.planeDepth_mm - 3.745) < 1e-9,
    asEntrance.anatomicalIris.planeDepth_mm.toFixed(3) + ' mm · ' + asEntrance.anatomicalIris.depthSource);
  gate('4 entrance input → anatomical SMALLER, corneal equivalent unchanged',
    asEntrance.anatomicalIris.diameterEq_mm < 5.00
    && asEntrance.cornealEquivalent.diameterEq_mm === 5.00,
    'anat=' + asEntrance.anatomicalIris.diameterEq_mm.toFixed(3));
  gate('4 anatomical input → NOT demagnified again (kept 5.00)',
    asAnatomical.anatomicalIris.diameterEq_mm === 5.00
    && asAnatomical.anatomicalIris.method === 'measured');
  gate('4 anatomical input → corneal equivalent LARGER',
    asAnatomical.cornealEquivalent.diameterEq_mm > 5.00,
    asAnatomical.cornealEquivalent.diameterEq_mm.toFixed(3) + ' mm');
  gate('4 the two paths are inverse of one another',
    Math.abs(PG.anatomicalFromEntrance(asAnatomical.cornealEquivalent.diameterEq_mm, 3.745, 43.0, NAQ) - 5.00) < 1e-9);
  const unknown = PG.computePupilGeometry({
    input: { diameter_mm: 5.00, semantic: 'unknown' }, cornea, depths, nAq: NAQ });
  gate('4 unknown semantic → no anatomical conversion + warning',
    unknown.cornealEquivalent.diameterEq_mm === 5.00
    && unknown.anatomicalIris === null
    && unknown.warnings.some(w => /semantic unknown/.test(w)));
}

// ---------------- 5/6/7/8/10 — true ray-bundle footprint -------------------
function landing(rx, ry, pupil, d) {
  const elev = buildReferenceBiconicCornea({ diameterMm:10, gridN:141, thicknessMm:0.55,
    antRx:rx, antRy:ry, antQx:-0.26, antQy:-0.26, postRx:6.40, postRy:6.40,
    postQx:-0.24, postQy:-0.24, posteriorShellModel:'independent_biconic' });
  global.APP = { appState:{ pentacam:{ elevation: elev } } };
  const grid = buildPupilGrid(pupil, GRIDN);
  const L = corneaIOLPlaneRayLanding(grid, { nAir:1, nCornea:1.376, nAq:NAQ, corneaModel:'raytrace' }, d);
  if (!L.ok) throw new Error('landing failed: ' + L.reason);
  return L;
}
{
  const Lsph = landing(7.8, 7.8, 5.0, 4.6);
  const fSph = PG.footprintFromLandings(Lsph.Xt, Lsph.Yt, Lsph.valid);
  gate('5 spherical cornea → circular footprint (ratio ≤ 1.01)',
    fSph.ok && fSph.ellipticityRatio <= 1.01,
    'ratio=' + fSph.ellipticityRatio.toFixed(4) + ' Deq=' + fSph.diameterEq_mm.toFixed(3) + ' mm');
  gate('5 footprint smaller than the corneal pupil (converging beam)',
    fSph.diameterEq_mm < 5.0, fSph.diameterEq_mm.toFixed(3) + ' < 5.00');

  // toric: antRx 7.6 (steep along X) / antRy 8.0
  const Ltor = landing(7.6, 8.0, 5.0, 4.6);
  const fTor = PG.footprintFromLandings(Ltor.Xt, Ltor.Yt, Ltor.valid);
  // the footprint must be elliptical in the right SENSE and by the amount the
  // paraxial model predicts — not by an arbitrary threshold. For 7.6/8.0 the
  // predicted ellipticity is only ~1.009, so a ">1.01" test would be wrong.
  gate('6 toric cornea → elliptical footprint (ratio > 1, strictly)',
    fTor.ok && fTor.ellipticityRatio > 1.0, 'ratio=' + fTor.ellipticityRatio.toFixed(4));
  // steeper meridian (smaller radius 7.6 → along X, i.e. axis 0°) must carry
  // the SMALLER diameter, so the MAJOR axis must lie near 90°.
  const axDist = Math.min(Math.abs(fTor.axis_deg - 90), 180 - Math.abs(fTor.axis_deg - 90));
  gate('6 major axis along the FLAT meridian (≈90° here, ≤5°)', axDist <= 5,
    'axis=' + fTor.axis_deg.toFixed(1) + '°');
  const K1 = 1000*(KIDX-1)/7.6, K2 = 1000*(KIDX-1)/8.0;
  const paraTor = PG.footprintParaxial(5.0, 4.6, K1, K2, 0, NAQ);
  const relEq = Math.abs(paraTor.diameterEq_mm - fTor.diameterEq_mm) / fTor.diameterEq_mm;
  gate('6 paraxial cross-check within 6 % of the ray trace', relEq <= 0.06,
    'paraxial=' + paraTor.diameterEq_mm.toFixed(3) + ' ray=' + fTor.diameterEq_mm.toFixed(3)
    + ' (' + (100*relEq).toFixed(1) + '%)');
  gate('6 paraxial also predicts an ellipse in the same sense',
    paraTor.major_mm > paraTor.minor_mm
    && Math.abs((paraTor.major_mm/paraTor.minor_mm) - fTor.ellipticityRatio) < 0.02,
    'para ratio=' + (paraTor.major_mm/paraTor.minor_mm).toFixed(4));

  // stronger toricity → clearly elliptical footprint
  const Lhigh = landing(7.2, 8.4, 5.0, 4.6);
  const fHigh = PG.footprintFromLandings(Lhigh.Xt, Lhigh.Yt, Lhigh.valid);
  // gate on the PHYSICS, not on a magic number: the measured ellipticity must
  // match the paraxial prediction for THIS cornea (7.2/8.4 predicts ~1.029).
  const K1h = 1000*(KIDX-1)/7.2, K2h = 1000*(KIDX-1)/8.4;
  const paraHigh = PG.footprintParaxial(5.0, 4.6, K1h, K2h, 0, NAQ);
  const predHigh = paraHigh.major_mm / paraHigh.minor_mm;
  gate('6 strong toricity → ellipticity matches its paraxial prediction (≤2 %)',
    fHigh.ok && Math.abs(fHigh.ellipticityRatio - predHigh) / predHigh <= 0.02,
    'measured=' + fHigh.ellipticityRatio.toFixed(4) + ' predicted=' + predHigh.toFixed(4));
  gate('6 ellipticity grows with corneal toricity',
    fHigh.ellipticityRatio > fTor.ellipticityRatio && fTor.ellipticityRatio > fSph.ellipticityRatio,
    fSph.ellipticityRatio.toFixed(4) + ' < ' + fTor.ellipticityRatio.toFixed(4) + ' < ' + fHigh.ellipticityRatio.toFixed(4));

  // 7 — ELP monotonicity
  const f35 = PG.footprintFromLandings(...(() => { const L = landing(7.8,7.8,5.0,3.5); return [L.Xt,L.Yt,L.valid]; })());
  const f55 = PG.footprintFromLandings(...(() => { const L = landing(7.8,7.8,5.0,5.5); return [L.Xt,L.Yt,L.valid]; })());
  gate('7 deeper IOL plane → smaller beam', f55.diameterEq_mm < f35.diameterEq_mm,
    '3.5mm→' + f35.diameterEq_mm.toFixed(3) + ' · 5.5mm→' + f55.diameterEq_mm.toFixed(3));

  // 8 — OD/OG mirror (mirror the landings about x)
  const Xm = Float64Array.from(Ltor.Xt, v => -v);
  const fMir = PG.footprintFromLandings(Xm, Ltor.Yt, Ltor.valid);
  gate('8 mirrored eye → identical diameters', Math.abs(fMir.diameterEq_mm - fTor.diameterEq_mm) < 1e-9
    && Math.abs(fMir.major_mm - fTor.major_mm) < 1e-9);
  const mirAxisExpected = ((180 - fTor.axis_deg) % 180 + 180) % 180;
  const dMir = Math.min(Math.abs(fMir.axis_deg - mirAxisExpected), 180 - Math.abs(fMir.axis_deg - mirAxisExpected));
  gate('8 mirrored eye → axis mirrored about 0/180', dMir < 1e-6,
    fTor.axis_deg.toFixed(2) + '° → ' + fMir.axis_deg.toFixed(2) + '°');

  // 10 — decentration vs an injected IOL centre
  const geom = PG.computePupilGeometry({
    input: { diameter_mm: 5.0, source: 'test', semantic: 'entrance_pupil' },
    cornea: { K_mean_D: 0.5*(K1+K2), K1_D: K1, K2_D: K2, axis_deg: 0 },
    depths: { ACD_mm: 3.9, CCT_um: 545, ELP_mm: 4.6, ACDSemantic: 'front_vertex_to_anterior_lens' },
    landing: { Xt: Ltor.Xt, Yt: Ltor.Yt, valid: Ltor.valid },
    iol: { centerWorld_mm: { x: fTor.centerWorld_mm.x - 0.30, y: fTor.centerWorld_mm.y + 0.10 } },
    nAq: NAQ });
  const rel = geom.iolPlaneBeam.centerRelativeToIOL_mm;
  gate('10 beam-to-IOL decentration matches the injected shift',
    Math.abs(rel.x - 0.30) < 1e-9 && Math.abs(rel.y + 0.10) < 1e-9
    && Math.abs(rel.resultant - Math.hypot(0.30, 0.10)) < 1e-9,
    'x=' + rel.x.toFixed(3) + ' y=' + rel.y.toFixed(3) + ' r=' + rel.resultant.toFixed(3));
  gate('10 true ray bundle marked authoritative', geom.iolPlaneBeam.authoritative === true
    && geom.iolPlaneBeam.paraxialCrossCheck != null);

  // annotation
  const ann = PG.formatAnnotation(geom, { lang: 'fr' });
  gate('annotation string is compact and complete',
    /iris\s*~?\d/.test(ann) && /faisceau IOL/.test(ann), ann);
  console.log('       annotation → "' + ann + '"');
}

console.log(`--- ${checks - failures}/${checks} checks passed ---`);
if (failures > 0) { console.log('R274 PUPIL GEOMETRY GATES: FAIL'); process.exit(1); }
console.log('R274 PUPIL GEOMETRY GATES: PASS');
