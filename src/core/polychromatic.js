// src/core/polychromatic.js
//
// Gestion chromatique : spectres photopiques, lignes spectrales,
// longueur d'onde de reference pour les implants importes.
//
// 5 fonctions :
//   - normalizeSpectrumLines(lines)
//   - buildDefaultPhotopicSpectrum543()
//   - buildFastPhotopicSpectrum543()
//   - parseNmValuePairs(raw)
//   - getDefaultImportedWavefrontRefNm()
//
// Extrait de src/app-monolith.js sans modification de code.

// ============================================================
//  POLYCHROMATIC PIPELINE & CENTRALIZED CONFIG
// ============================================================

// ── Spectrum helpers ──
function normalizeSpectrumLines(lines) {
  var out = [], sum = 0;
  for (var i = 0; i < (lines || []).length; i++) {
    var nm = Number(lines[i].nm), wt = Number(lines[i].weight);
    if (Number.isFinite(nm) && Number.isFinite(wt) && wt > 0) {
      out.push({ nm: nm, weight: wt }); sum += wt;
    }
  }
  if (!out.length) return [{ nm: WF_REF_LAMBDA_NM_DEFAULT, weight: 1 }];
  for (var j = 0; j < out.length; j++) out[j].weight /= sum;
  out.sort(function(a, b) { return a.nm - b.nm; });
  return out;
}

function buildDefaultPhotopicSpectrum543() {
  return normalizeSpectrumLines([
    { nm: 470, weight: 0.08 }, { nm: 510, weight: 0.22 },
    { nm: 543, weight: 0.40 }, { nm: 580, weight: 0.20 }, { nm: 610, weight: 0.10 }
  ]);
}

function buildFastPhotopicSpectrum543() {
  return normalizeSpectrumLines([
    { nm: 490, weight: 0.25 }, { nm: 543, weight: 0.50 }, { nm: 610, weight: 0.25 }
  ]);
}

function parseNmValuePairs(text) {
  var map = new Map();
  String(text || '').split(/[;,]/).map(function(s) { return s.trim(); }).filter(Boolean).forEach(function(token) {
    var parts = token.split(':');
    if (parts.length !== 2) return;
    var nm = Math.round(Number(parts[0])), val = Number(parts[1]);
    if (Number.isFinite(nm) && Number.isFinite(val)) map.set(nm, val);
  });
  return map;
}

function getDefaultImportedWavefrontRefNm() {
  var store = APP.appState.pentacam || {};
  if (store.wavefront && Number.isFinite(store.wavefront.refWavelengthNm)) return store.wavefront.refWavelengthNm;
  var impSel = document.getElementById('cfgSingleImplantSelect');
  var impId = impSel ? impSel.value : null;
  var imp = (store.implants || []).find(function(it) { return it.id === impId; }) || (store.implants || [])[0];
  if (imp && imp.data && Number.isFinite(imp.data.refWavelengthNm)) return imp.data.refWavelengthNm;
  return WF_REF_LAMBDA_NM_DEFAULT;
}

// ── Chromatic config reader ──
