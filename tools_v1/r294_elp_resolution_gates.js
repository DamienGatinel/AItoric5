'use strict';
// ============================================================================
//  r294_elp_resolution_gates.js — the bug that made AIOLsci look dead.
//
//  With the v1 propagation selected, _r267ResolvePhysicalIOLPlane() returned
//  `physical_iol_plane_unresolved` for a user whose ELP was plainly visible on
//  screen (6.10 mm in the Toric Optimizer). The v1 branch then failed closed on
//  every case, simulateResidualCase returned blocked with empty tfRows, and the
//  progress bar swept with nothing to show.
//
//  Root cause: the resolver only inspected cfg/biometry OBJECTS. The running
//  application keeps the ELP in the UI.
//
//  A  the documented cfg/biometry hierarchy still wins, in order
//  B  a UI field is used when nothing is in cfg — the regression case
//  C  cfg ALWAYS takes precedence over the UI (the DOM is a last resort)
//  D  the source is always named, so a result can say where its ELP came from
//  E  out-of-range and unparsable UI values are ignored, not trusted
//  F  the ACD+0.7 fallback still works, from cfg or from the UI
//  G  when truly nothing exists, the refusal carries an actionable hint
//
//  Exit != 0 on any failure.
// ============================================================================
const fs = require('fs'), path = require('path'), vm = require('vm');
global.window = global; global.self = global;
const ROOT = path.resolve(__dirname, '..'), SRC = path.join(ROOT, 'src');

// Minimal DOM so the resolver's UI lookups can be exercised.
const _els = {};
global.document = {
  getElementById(id) { return Object.prototype.hasOwnProperty.call(_els, id) ? _els[id] : null; }
};
function setUI(map) {
  Object.keys(_els).forEach(k => delete _els[k]);
  Object.keys(map || {}).forEach(k => { _els[k] = { value: String(map[k]), textContent: String(map[k]) }; });
}

// Load only what the resolver needs, then extract it from simulation.js.
['core/math.js', 'core/utils.js'].forEach(f =>
  vm.runInThisContext(fs.readFileSync(path.join(SRC, f), 'utf8'), { filename: f }));
const simSrc = fs.readFileSync(path.join(SRC, 'core', 'simulation.js'), 'utf8');
const start = simSrc.indexOf('function _r267ResolvePhysicalIOLPlane');
if (start < 0) { console.error('resolver not found'); process.exit(2); }
// take the function up to the next top-level declaration
const after = simSrc.indexOf('\nfunction ', start + 10);
vm.runInThisContext(simSrc.slice(start, after > 0 ? after : undefined), { filename: 'resolver' });
const resolve = global._r267ResolvePhysicalIOLPlane;

let failures = 0, checks = 0;
function gate(name, cond, detail) {
  checks++;
  const ok = !!cond;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`);
  return ok;
}

console.log('--- R294 physical ELP resolution ---');

// ============================ A — cfg hierarchy =============================
{
  setUI({});
  const cases = [
    ['cfg.physicalIOLPlane.E_mm', { physicalIOLPlane: { E_mm: 4.11 } }, 4.11],
    ['bio.physicalIOLPlane.ELP_mm', { biometry: { physicalIOLPlane: { ELP_mm: 4.22 } } }, 4.22],
    ['bio._ELP_mm_observed', { biometry: { _ELP_mm_observed: 4.33 } }, 4.33],
    ['bio._ELP_mm_predicted', { biometry: { _ELP_mm_predicted: 4.44 } }, 4.44],
    ['cfg.ELP_mm', { ELP_mm: 4.55 }, 4.55],
    ['bio.ELP_mm', { biometry: { ELP_mm: 4.66 } }, 4.66],
    ['cfg.elpManualMm', { elpManualMm: 4.77 }, 4.77]
  ];
  for (const [label, cfg, expect] of cases) {
    const r = resolve(cfg);
    gate('A ' + label + ' est résolu', r.ok && Math.abs(r.ELP_mm - expect) < 1e-12,
      r.ok ? r.ELP_mm + ' via ' + r.source : r.reason);
  }
  const both = resolve({ physicalIOLPlane: { E_mm: 4.11 }, ELP_mm: 9.9 });
  gate('A la hiérarchie est respectée (le premier candidat gagne)',
    both.ok && both.ELP_mm === 4.11, both.source);
}

// ============================ B — THE REGRESSION CASE =======================
{
  setUI({ toricELPValue: '6.10' });
  const r = resolve({});                       // nothing in cfg — the real case
  gate('B une ELP présente UNIQUEMENT dans l\'UI est trouvée (cas de la panne)',
    r.ok && Math.abs(r.ELP_mm - 6.10) < 1e-9,
    r.ok ? r.ELP_mm + ' mm via ' + r.source : r.reason);
  gate('B et la source nomme le champ d\'interface',
    r.ok && r.source === 'ui#toricELPValue', r.source);

  setUI({ cfgElpManualMm: '4.90' });
  const r2 = resolve({});
  gate('B le champ Réglages #cfgElpManualMm est lu aussi',
    r2.ok && Math.abs(r2.ELP_mm - 4.90) < 1e-9, r2.ok ? r2.source : r2.reason);

  setUI({ cfgElpManualMm: '4.90', toricELPValue: '6.10' });
  const r3 = resolve({});
  gate('B #cfgElpManualMm prime sur #toricELPValue',
    r3.ok && r3.ELP_mm === 4.90, r3.source);

  setUI({ toricELPValue: '5,25' });            // virgule décimale française
  const r4 = resolve({});
  gate('B une virgule décimale est acceptée',
    r4.ok && Math.abs(r4.ELP_mm - 5.25) < 1e-9, r4.ok ? String(r4.ELP_mm) : r4.reason);
}

// ============================ C — cfg beats the DOM =========================
{
  setUI({ toricELPValue: '6.10', cfgElpManualMm: '6.20' });
  const r = resolve({ biometry: { _ELP_mm_predicted: 4.53 } });
  gate('C une valeur de cfg l\'emporte TOUJOURS sur l\'UI',
    r.ok && r.ELP_mm === 4.53 && r.source === 'bio._ELP_mm_predicted',
    r.ELP_mm + ' via ' + r.source);
}

// ============================ D — the source is named =======================
{
  setUI({ toricELPValue: '6.10' });
  const r = resolve({});
  gate('D toute résolution nomme sa source',
    typeof r.source === 'string' && r.source.length > 0, r.source);
  gate('D une source UI est reconnaissable comme telle',
    /^ui#/.test(r.source), r.source);
}

// ============================ E — bad UI values are ignored =================
{
  const bad = [['vide', ''], ['texte', 'n/a'], ['zéro', '0'], ['négatif', '-3'],
               ['hors plage', '45'], ['tiret', '—']];
  for (const [label, v] of bad) {
    setUI({ toricELPValue: v });
    const r = resolve({});
    gate('E une valeur UI ' + label + ' est ignorée, pas utilisée',
      r.ok === false, r.ok ? 'ACCEPTÉE : ' + r.ELP_mm : 'refusée');
  }
  setUI({ toricELPValue: 'n/a', cfgElpManualMm: '4.80' });
  const r = resolve({});
  gate('E un champ illisible n\'empêche pas de lire le suivant',
    r.ok && r.ELP_mm === 4.80, r.ok ? r.source : r.reason);
}

// ============================ F — ACD fallback ==============================
{
  setUI({});
  const r = resolve({ biometry: { ACD_mm: 3.41 } });
  gate('F le repli documenté ACD+0,7 fonctionne depuis cfg',
    r.ok && Math.abs(r.ELP_mm - 4.11) < 1e-9
    && r.source === 'documented_fallback_ACD_plus_0.7', r.ok ? String(r.ELP_mm) : r.reason);
  setUI({ toricACD: '4.5' });
  const r2 = resolve({});
  gate('F et depuis le champ #toricACD de l\'interface',
    r2.ok && Math.abs(r2.ELP_mm - 5.2) < 1e-9, r2.ok ? String(r2.ELP_mm) : r2.reason);
  setUI({ toricELPValue: '6.10', toricACD: '4.5' });
  const r3 = resolve({});
  gate('F une ELP explicite prime sur le repli ACD',
    r3.ok && r3.ELP_mm === 6.10, r3.source);
}

// ============================ G — honest refusal ============================
{
  setUI({});
  const r = resolve({});
  gate('G sans aucune source, la résolution échoue',
    r.ok === false && r.reason === 'physical_iol_plane_unresolved');
  gate('G et le refus explique quoi faire',
    typeof r.hint === 'string' && /cfgElpManualMm/.test(r.hint)
    && /Propagation method/.test(r.hint), String(r.hint).slice(0, 80) + '…');
  gate('G une ELP absurde dans cfg ne passe pas',
    resolve({ ELP_mm: 900 }).ok === false);
  gate('G l\'absence de document ne fait pas planter le résolveur',
    (function () {
      const saved = global.document; global.document = undefined;
      let ok = false;
      try { ok = resolve({ ELP_mm: 4.5 }).ok === true; } catch (e) { ok = false; }
      global.document = saved; return ok;
    })());
}

console.log(`--- ${checks - failures}/${checks} checks passed ---`);
console.log(failures ? 'R294 ELP RESOLUTION GATES: FAIL' : 'R294 ELP RESOLUTION GATES: PASS');
process.exit(failures ? 1 : 0);
