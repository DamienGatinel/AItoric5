'use strict';
// ============================================================================
//  r291_provenance_gates.js — P1-11 contract gates.
//
//  A  a complete provenance is accepted and carries the ten required blocks
//  B  EVERY mandatory field is really mandatory: removed one at a time, each
//     must produce a refusal naming it (a completeness check that only tests
//     the happy path proves nothing)
//  C  hollow sub-objects are refused too (a pose without poseId, a grid without
//     padFactor, a retinal scale without fAngular)
//  D  the block is deeply FROZEN: a consumer cannot repair a result's history
//  E  comparability: the pupil DIAMETER may differ, everything else may not
//  F  the cornea digest is content-based and reacts to a single node
//  G  nothing is defaulted: absent optional values stay null, not 0 or ''
//
//  Exit != 0 on any failure.
// ============================================================================
const fs = require('fs'), path = require('path'), vm = require('vm');
global.window = global; global.self = global;
const ROOT = path.resolve(__dirname, '..'), SRC = path.join(ROOT, 'src');
function load(f) { vm.runInThisContext(fs.readFileSync(f, 'utf8'), { filename: f }); }
['core/math.js', 'core/utils.js', 'core/iolPose.js', 'core/toric.js', 'core/optics.js', 'core/cornea.js'].forEach(f => load(path.join(SRC, f)));
const PV = require(path.join(SRC, 'core', 'resultProvenance.js'));

let failures = 0, checks = 0;
function gate(name, cond, detail) {
  checks++;
  const ok = !!cond;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`);
  return ok;
}

function full(over) {
  return Object.assign({
    opticalModelVersion: 'iol_plane_raybundle_astig_physical_focus_v1',
    pose: { ELP_mm: 4.53, decXmm: 0.21, decYmm: -0.14, rotDeg: 6.5,
            tiltXdeg: 3.1, tiltYdeg: -2.2, eyeSide: 'OD', poseId: 'pose:limbal:v3' },
    physicalELP_mm: 4.53,
    physicalELPSource: 'bio._ELP_mm_predicted',
    pupilReference: { diameter_mm: 5.0, plane: 'corneal', semantic: 'entrance_pupil' },
    throughFocusVergenceReference: 'corneal_equivalent',
    toricPowerReference: 'iol_plane',
    retinalScale: { convention: 'legacy_image_div_n', fAngular_mm: 16.8, nImage: 1.336 },
    wavelengths_um: [0.555],
    grid: { gridN: 128, padFactor: 4, pitch_mm: 0.0393700787 },
    iolDigest: '691414d4cd2f954f00004da9',
    corneaDigest: 'aabbccdd11223344000004d2'
  }, over || {});
}

console.log('--- R291 result provenance (' + PV.CONTRACT + ') ---');

// ============================ A — complete is accepted ======================
let P = null;
{
  const r = PV.build(full());
  gate('A a complete provenance is accepted', r.ok, r.ok ? '' : JSON.stringify(r.missing));
  P = r.provenance;
  gate('A the ten required blocks are present',
    PV.REQUIRED.every(k => P[k] !== undefined && P[k] !== null), PV.REQUIRED.length + ' champs');
  gate('A the padded grid size is derived, not asked for', P.grid.paddedN === 512);
  gate('A the toric power reference defaults to iol_plane and is recorded',
    P.toricPowerReference === 'iol_plane');
}

// ============================ B — each field is mandatory ===================
{
  for (const k of PV.REQUIRED) {
    const broken = full(); delete broken[k];
    const r = PV.build(broken);
    gate('B removing "' + k + '" is REFUSED and the field is named',
      r.ok === false && r.missing.indexOf(k) >= 0,
      r.ok ? 'ACCEPTÉ — ce champ n\'est pas réellement obligatoire' : r.missing.join(','));
  }
  const r0 = PV.build({});
  gate('B an empty input names ALL missing fields',
    r0.ok === false && r0.missing.length === PV.REQUIRED.length,
    r0.missing.length + '/' + PV.REQUIRED.length);
  gate('B the refusal explains what is at stake',
    /must be able to state how it was produced/.test(String(r0.hint)));
}

// ============================ C — hollow sub-objects ========================
{
  const cases = [
    ['pose.poseId',            () => { const f = full(); delete f.pose.poseId; return f; }],
    ['pose.eyeSide',           () => { const f = full(); delete f.pose.eyeSide; return f; }],
    ['pose.rotDeg',            () => { const f = full(); delete f.pose.rotDeg; return f; }],
    ['grid.padFactor',         () => { const f = full(); delete f.grid.padFactor; return f; }],
    ['grid.pitch_mm',          () => { const f = full(); delete f.grid.pitch_mm; return f; }],
    ['retinalScale.fAngular_mm', () => { const f = full(); delete f.retinalScale.fAngular_mm; return f; }],
    ['retinalScale.convention',  () => { const f = full(); delete f.retinalScale.convention; return f; }],
    ['pupilReference.semantic',  () => { const f = full(); delete f.pupilReference.semantic; return f; }],
    ['pupilReference.plane',     () => { const f = full(); delete f.pupilReference.plane; return f; }]
  ];
  for (const [label, make] of cases) {
    const r = PV.build(make());
    gate('C a hollow "' + label + '" is REFUSED',
      r.ok === false && (r.missingSubFields || []).indexOf(label) >= 0,
      r.ok ? 'ACCEPTÉ' : (r.missingSubFields || []).join(','));
  }
  const empty = full({ wavelengths_um: [] });
  gate('C an empty wavelength list is refused',
    PV.build(empty).ok === false);
}

// ============================ D — frozen ====================================
{
  let mutated = false;
  try { P.opticalModelVersion = 'legacy_q_cornea_plane_v1'; } catch (e) { /* strict mode throws */ }
  if (P.opticalModelVersion === 'legacy_q_cornea_plane_v1') mutated = true;
  gate('D the top level cannot be rewritten', !mutated, P.opticalModelVersion);
  let nested = false;
  try { P.pose.rotDeg = 99; } catch (e) {}
  if (P.pose.rotDeg === 99) nested = true;
  gate('D nested objects cannot be rewritten either', !nested, String(P.pose.rotDeg));
  gate('D the block reports itself as frozen',
    Object.isFrozen(P) && Object.isFrozen(P.pose) && Object.isFrozen(P.grid));
}

// ============================ E — comparability =============================
{
  const a = PV.build(full()).provenance;
  const bSamePupilDifferent = PV.build(full({
    pupilReference: { diameter_mm: 3.0, plane: 'corneal', semantic: 'entrance_pupil' }
  })).provenance;
  const c = PV.comparable(a, bSamePupilDifferent);
  gate('E two results differing ONLY by pupil diameter are comparable',
    c.ok === true, c.ok ? '' : JSON.stringify(c.differences));

  const cases = [
    ['modèle',        full({ opticalModelVersion: 'legacy_q_cornea_plane_v1' }), 'opticalModelVersion'],
    ['ELP',           full({ physicalELP_mm: 4.90 }), 'physicalELP_mm'],
    ['référence TF',  full({ throughFocusVergenceReference: 'iol_plane' }), 'throughFocusVergenceReference'],
    ['digest IOL',    full({ iolDigest: 'deadbeef00000000000004d2' }), 'iolDigest'],
    ['digest cornée', full({ corneaDigest: 'feedface00000000000004d2' }), 'corneaDigest'],
    ['grille',        full({ grid: { gridN: 256, padFactor: 4, pitch_mm: 0.0196850393 } }), 'grid'],
    ['échelle rétinienne', full({ retinalScale: { convention: 'angular_reduced_v2', fAngular_mm: 17.2 } }), 'retinalScale'],
    ['longueurs d\'onde', full({ wavelengths_um: [0.48, 0.555, 0.65] }), 'wavelengths_um'],
    ['sémantique pupillaire', full({ pupilReference: { diameter_mm: 5, plane: 'corneal', semantic: 'anatomical_iris' } }), 'pupilReference']
  ];
  for (const [label, other, expectField] of cases) {
    const p = PV.build(other).provenance;
    const r = PV.comparable(a, p);
    gate('E différer par ' + label + ' rend INCOMPARABLE',
      r.ok === false && (r.differences || []).indexOf(expectField) >= 0,
      r.ok ? 'COMPARABLE À TORT' : (r.differences || []).join(','));
  }
  const poseChanged = PV.build(full({
    pose: Object.assign({}, full().pose, { rotDeg: 8.0 }) })).provenance;
  const rp = PV.comparable(a, poseChanged);
  gate('E différer par la pose rend INCOMPARABLE',
    rp.ok === false && rp.differences.indexOf('pose.rotDeg') >= 0, (rp.differences || []).join(','));
  gate('E la clé de comparabilité est stable et lisible',
    typeof PV.comparabilityKey(a) === 'string' && PV.comparabilityKey(a) === PV.comparabilityKey(a));
  gate('E une provenance invalide n\'est jamais déclarée comparable',
    PV.comparable(a, { foo: 1 }).ok === false);
}

// ============================ F — cornea digest =============================
{
  function elev(rx) {
    return buildReferenceBiconicCornea({
      diameterMm: 10, gridN: 141, thicknessMm: 0.55,
      antRx: rx, antRy: 8.0, antQx: -0.25, antQy: -0.25,
      postRx: 6.40, postRy: 6.40, postQx: -0.24, postQy: -0.24,
      posteriorShellModel: 'independent_biconic'
    });
  }
  const e1 = elev(7.6), e2 = elev(7.6), e3 = elev(7.61);
  gate('F two identical corneas give the same digest',
    PV.corneaDigest(e1) === PV.corneaDigest(e2), PV.corneaDigest(e1));
  gate('F a 10 µm radius change changes the digest',
    PV.corneaDigest(e1) !== PV.corneaDigest(e3));
  const e4 = elev(7.6);
  e4.front.z[Math.floor(e4.front.z.length / 2)] += 1e-9;
  gate('F a single node changed by 1e-9 changes the digest',
    PV.corneaDigest(e4) !== PV.corneaDigest(e1));
  gate('F an absent elevation has no digest', PV.corneaDigest(null) === null);
  gate('F digestValues is deterministic and length-sensitive',
    PV.digestValues([1, 2, 3]) === PV.digestValues([1, 2, 3])
    && PV.digestValues([1, 2, 3]) !== PV.digestValues([1, 2, 3, 0]));
}

// ============================ G — nothing is defaulted ======================
{
  const p = PV.build(full()).provenance;
  gate('G an unsupplied amplitude model stays null, not "unknown"',
    p.amplitudeModel === null);
  gate('G an unsupplied runtime-gate verdict stays null, not false',
    p.runtimeGatesPassed === null);
  gate('G an unsupplied carrier-consistency verdict stays null, not true',
    p.carrierScaleConsistent === null);
  gate('G an unsupplied runId stays null, not an empty string', p.runId === null);
  const q = PV.build(full({ amplitudeModel: 'uniform_unity_no_physical_amplitude_in_v1',
    runtimeGatesPassed: true, carrierScaleConsistent: false, runId: 'R291' })).provenance;
  gate('G supplied optional values ARE recorded',
    q.amplitudeModel === 'uniform_unity_no_physical_amplitude_in_v1'
    && q.runtimeGatesPassed === true && q.carrierScaleConsistent === false && q.runId === 'R291');
  gate('G dxRet stays null when the caller did not compute it',
    p.retinalScale.dxRet_mm === null);
}

console.log(`--- ${checks - failures}/${checks} checks passed ---`);
console.log(failures ? 'R291 PROVENANCE GATES: FAIL' : 'R291 PROVENANCE GATES: PASS');
process.exit(failures ? 1 : 0);
