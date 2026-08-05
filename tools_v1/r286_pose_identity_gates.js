'use strict';
// ============================================================================
//  r286_pose_identity_gates.js — P0-5 contract gates.
//
//  A  a complete, identical pose on both sides is declared identical
//  B  EVERY one of the seven required quantities is actually compared: each is
//     perturbed one at a time and must be detected (a gate that only checks the
//     happy path proves nothing)
//  C  the perturbation detected is the one injected, with the right magnitude
//  D  a quantity missing on ONE side is a violation, not a silent zero
//  E  a quantity missing on BOTH sides is still a violation (unverifiable ≠ equal)
//  F  tolerances behave: just under passes, just over fails
//  G  throwOnMismatch throws, and the message names the offending fields
//  H  end-to-end on a real config: the pose the v1 branch would use and the one
//     the legacy branch would use are compared through the same describePose()
//
//  Exit != 0 on any failure.
// ============================================================================
const fs = require('fs'), path = require('path'), vm = require('vm');
global.window = global; global.self = global;
const ROOT = path.resolve(__dirname, '..'), SRC = path.join(ROOT, 'src');
function load(f) { vm.runInThisContext(fs.readFileSync(f, 'utf8'), { filename: f }); }
['core/math.js', 'core/utils.js', 'core/iolPose.js'].forEach(f => load(path.join(SRC, f)));
const PI = require(path.join(SRC, 'core', 'poseIdentity.js'));

let failures = 0, checks = 0;
function gate(name, cond, detail) {
  checks++;
  const ok = !!cond;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`);
  return ok;
}

function fullCfg(over) {
  return Object.assign({
    ELP_mm: 4.53,
    eyeSide: 'OD',
    physicalIOLPose: {
      decXmm: 0.21, decYmm: -0.14, rotDeg: 6.5, tiltXdeg: 3.1, tiltYdeg: -2.2,
      centerXmm: 0.05, centerYmm: -0.03,
      poseId: 'pose:limbal_tilt:v3', mode: 'topographer'
    }
  }, over || {});
}
function withPose(over) {
  const c = fullCfg();
  c.physicalIOLPose = Object.assign({}, c.physicalIOLPose, over);
  return c;
}

console.log('--- R286 pose identity (' + PI.CONTRACT + ') ---');

// ============================ A — identical passes ==========================
{
  const r = PI.comparePoses(fullCfg(), fullCfg());
  gate('A two identical complete poses are declared identical', r.identical,
    r.identical ? '' : JSON.stringify(r.differences));
  gate('A the descriptor is complete (nothing defaulted)',
    r.a.complete === true && r.a.missing.length === 0, 'missing=' + r.a.missing.join(','));
  gate('A the ten required quantities are all in the compared list',
    ['ELP_mm', 'decXmm', 'decYmm', 'rotDeg', 'tiltXdeg', 'tiltYdeg',
     'centerXmm', 'centerYmm', 'eyeSide', 'poseId']
      .every(f => r.comparedFields.indexOf(f) >= 0),
    r.comparedFields.join(' '));
}

// ============================ B/C — each quantity is really checked =========
{
  const perturbations = [
    ['ELP_mm',    () => fullCfg({ ELP_mm: 4.53 + 0.01 }),        0.01],
    ['decXmm',    () => withPose({ decXmm: 0.21 + 0.001 }),      0.001],
    ['decYmm',    () => withPose({ decYmm: -0.14 - 0.001 }),     0.001],
    ['rotDeg',    () => withPose({ rotDeg: 6.5 + 0.01 }),        0.01],
    ['tiltXdeg',  () => withPose({ tiltXdeg: 3.1 + 0.01 }),      0.01],
    ['tiltYdeg',  () => withPose({ tiltYdeg: -2.2 - 0.01 }),     0.01],
    ['centerXmm', () => withPose({ centerXmm: 0.05 + 0.002 }),   0.002],
    ['centerYmm', () => withPose({ centerYmm: -0.03 - 0.002 }),  0.002]
  ];
  for (const [field, make, expected] of perturbations) {
    const r = PI.comparePoses(fullCfg(), make());
    const d = r.differences.find(x => x.field === field);
    gate('B perturbing ' + field + ' is DETECTED', !r.identical && !!d,
      r.identical ? 'NOT DETECTED — this quantity is not really compared' : '');
    gate('C ' + field + ': the reported Δ matches the injected one',
      !!d && Math.abs(d.delta - expected) < 1e-9,
      d ? 'Δ=' + d.delta.toExponential(3) + ' attendu ' + expected : '');
    gate('B ' + field + ' is the ONLY difference reported',
      r.differences.length === 1, r.differences.map(x => x.field).join(','));
  }
  // laterality and poseId are exact-match, not numeric
  const rSide = PI.comparePoses(fullCfg(), fullCfg({ eyeSide: 'OS' }));
  gate('B swapping the laterality is DETECTED',
    !rSide.identical && rSide.differences.some(d => d.field === 'eyeSide'),
    JSON.stringify(rSide.differences.map(d => d.field)));
  const rId = PI.comparePoses(fullCfg(), withPose({ poseId: 'pose:limbal_tilt:v4' }));
  gate('B a different poseId is DETECTED',
    !rId.identical && rId.differences.some(d => d.field === 'poseId'));
  // laterality aliases must NOT be treated as different
  const rAlias = PI.comparePoses(fullCfg({ eyeSide: 'OD' }), fullCfg({ eyeSide: 'right' }));
  gate('B OD and "right" are the same laterality (aliases normalised)',
    rAlias.identical, JSON.stringify(rAlias.differences.map(d => d.field)));
}

// ============================ D/E — missing values ==========================
{
  const bare = fullCfg();
  delete bare.ELP_mm;
  const r1 = PI.comparePoses(fullCfg(), bare);
  const d1 = r1.differences.find(x => x.field === 'ELP_mm');
  gate('D a quantity missing on ONE side is a violation, not a zero',
    !r1.identical && !!d1 && d1.kind === 'missing_on_one_side',
    d1 ? d1.kind : 'not reported');
  gate('D and it is NOT reported as a numeric delta of 4.53',
    !!d1 && d1.delta === undefined);

  const bare2 = fullCfg(); delete bare2.ELP_mm;
  const bare3 = fullCfg(); delete bare3.ELP_mm;
  const r2 = PI.comparePoses(bare2, bare3);
  const d2 = r2.differences.find(x => x.field === 'ELP_mm');
  gate('E missing on BOTH sides is STILL a violation (unverifiable ≠ equal)',
    !r2.identical && !!d2 && d2.kind === 'missing_on_both');

  const noId = fullCfg();
  noId.physicalIOLPose = Object.assign({}, noId.physicalIOLPose);
  delete noId.physicalIOLPose.poseId;
  const r3 = PI.comparePoses(fullCfg(), noId);
  gate('E an absent poseId on one side is a violation',
    !r3.identical && r3.differences.some(d => d.field === 'poseId'));
  gate('E and the descriptor lists it as missing',
    PI.describePose(noId).missing.indexOf('poseId') >= 0);
}

// ============================ F — tolerances behave =========================
{
  const tol = { dec_mm: 1e-3 };
  const under = PI.comparePoses(fullCfg(), withPose({ decXmm: 0.21 + 0.9e-3 }), tol);
  gate('F a difference just UNDER the tolerance passes', under.identical);
  const over = PI.comparePoses(fullCfg(), withPose({ decXmm: 0.21 + 1.1e-3 }), tol);
  gate('F a difference just OVER the tolerance fails',
    !over.identical && over.differences[0].tolerance === 1e-3);
  const dflt = PI.comparePoses(fullCfg(), withPose({ decXmm: 0.21 + 1e-5 }));
  gate('F the DEFAULT tolerance is tight enough to catch 10 µm',
    !dflt.identical, 'default dec_mm=' + PI.DEFAULT_TOL.dec_mm);
}

// ============================ G — fail-closed assertion =====================
{
  const ok = PI.assertPoseIdentity(fullCfg(), fullCfg(), { throwOnMismatch: true });
  gate('G an identical pose does not throw', ok.identical === true);
  let threw = false, msg = '';
  try {
    PI.assertPoseIdentity(fullCfg(), withPose({ rotDeg: 7.5 }),
      { throwOnMismatch: true, labelA: 'legacy', labelB: 'v1' });
  } catch (e) { threw = true; msg = e.message; }
  gate('G a mismatch throws when the caller asks for it', threw);
  gate('G the message names both sides and the offending field',
    /legacy/.test(msg) && /v1/.test(msg) && /rotDeg/.test(msg), msg.slice(0, 110));
  const soft = PI.assertPoseIdentity(fullCfg(), withPose({ rotDeg: 7.5 }), { labelA: 'legacy', labelB: 'v1' });
  gate('G without throwOnMismatch it returns a verdict instead of throwing',
    soft.identical === false && typeof soft.message === 'string');
  gate('G the verdict carries the caller context',
    PI.assertPoseIdentity(fullCfg(), fullCfg(), { context: 'toric_shadow_ranking' })
      .context === 'toric_shadow_ranking');
}

// ============================ H — realistic two-path comparison =============
{
  // What the two branches actually carry: the legacy path stores the pose under
  // cfg.iolPose, the v1 branch resolves cfg.physicalIOLPose. Same values must
  // still compare identical through the same descriptor.
  const legacyCfg = {
    ELP_mm: 4.53, eyeSide: 'OD',
    iolPose: { decXmm: 0.21, decYmm: -0.14, rotDeg: 6.5, tiltXdeg: 3.1, tiltYdeg: -2.2,
               centerXmm: 0.05, centerYmm: -0.03, poseId: 'pose:limbal_tilt:v3' }
  };
  const v1Cfg = fullCfg();
  const r = PI.comparePoses(legacyCfg, v1Cfg);
  gate('H legacy (cfg.iolPose) and v1 (cfg.physicalIOLPose) resolve to the same pose',
    r.identical, r.identical ? '' : JSON.stringify(r.differences));

  // and a realistic divergence — the legacy path falling back to a zero pose —
  // must be caught, because that is exactly the silent failure mode.
  const legacyZero = Object.assign({}, legacyCfg, {
    iolPose: { decXmm: 0, decYmm: 0, rotDeg: 0, tiltXdeg: 0, tiltYdeg: 0,
               centerXmm: 0, centerYmm: 0, poseId: 'pose:limbal_tilt:v3' } });
  const rz = PI.comparePoses(legacyZero, v1Cfg);
  gate('H a legacy fallback to a ZERO pose is caught',
    !rz.identical && rz.differences.length >= 5,
    rz.differences.map(d => d.field).join(','));
}

console.log(`--- ${checks - failures}/${checks} checks passed ---`);
console.log(failures ? 'R286 POSE IDENTITY GATES: FAIL' : 'R286 POSE IDENTITY GATES: PASS');
process.exit(failures ? 1 : 0);
