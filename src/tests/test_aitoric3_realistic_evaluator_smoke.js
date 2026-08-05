// src/tests/test_aitoric3_realistic_evaluator_smoke.js
//
// AItoric 3 — test de fumée de l'évaluateur torique réaliste.
// À exécuter dans la console du navigateur, l'app chargée (les globals du
// pipeline PSF/optotype doivent être présents). Ne dépend d'aucun helper
// de test externe : construit une grille + un front d'onde astigmate synthétiques.
//
// Vérifie :
//   1) le module est chargé et expose l'API attendue
//   2) l'évaluateur optique renvoie {Strehl, MTFa, EE_20um} finis, R_score=undefined
//   3) SENSIBILITÉ À L'AXE : un astigmatisme pur donne worst << best (la MTFa
//      "pire méridien" chute), preuve que la métrique n'est PAS radialement moyennée
//   4) l'évaluateur R-score renvoie un R_score FINI (0..100 ou 0 si pipeline absent)
//
(function () {
  'use strict';
  var T = (typeof window !== 'undefined') && window.toricEvaluatorFull;
  function ok(c, m) { console[(c ? 'log' : 'error')]((c ? '[PASS] ' : '[FAIL] ') + m); return !!c; }

  if (!ok(T && typeof T.makeRScoreEvaluator === 'function', 'module toricEvaluatorFull chargé')) return;
  if (typeof psfFromWavefront !== 'function') { console.warn('[SKIP] psfFromWavefront absent — charger l\'app d\'abord.'); return; }

  // -- grille circulaire synthétique (rayon 3 mm, 64x64) -------------
  var gridN = 64, R = 3.0;
  var X = new Float64Array(gridN * gridN), Y = new Float64Array(gridN * gridN);
  var mask = new Uint8Array(gridN * gridN);
  var half = (gridN - 1) / 2, dx = R / half;
  for (var iy = 0; iy < gridN; iy++) for (var ix = 0; ix < gridN; ix++) {
    var k = iy * gridN + ix, x = (ix - half) * dx, y = (iy - half) * dx;
    X[k] = x; Y[k] = y; mask[k] = (x * x + y * y <= R * R) ? 1 : 0;
  }
  var grid = { X: X, Y: Y, mask: mask, R_mm: R, gridN: gridN };
  var cfg = { wavelength_um: 0.555, padFactor: 2, fEyeMm: 16.84, sceFromCfg: false };

  // -- front d'onde : astigmatisme pur ~1.5 µm RMS à 0° (Z2^2) -------
  function astigOPD(ampUm) {
    var W = new Float64Array(gridN * gridN);
    for (var k = 0; k < W.length; k++) {
      if (!mask[k]) { W[k] = NaN; continue; }
      var xn = X[k] / R, yn = Y[k] / R;
      W[k] = ampUm * Math.sqrt(6) * (xn * xn - yn * yn); // Z(2,+2) OSA, astig à 0/90
    }
    return W;
  }

  var optEval = T.makeOpticalEvaluator(cfg);
  var mReg = optEval(new Float64Array(gridN * gridN).fill(0), grid, cfg, {}); // cornée parfaite
  var mAst = optEval(astigOPD(1.2), grid, cfg, {});

  ok(mReg && Number.isFinite(mReg.Strehl) && Number.isFinite(mReg.MTFa) && Number.isFinite(mReg.EE_20um),
     'évaluateur optique -> champs finis');
  ok(mReg && mReg.R_score === undefined, 'évaluateur optique -> R_score undefined (repli composite)');

  // Sensibilité à l'axe : worst effondré vs best sur astig pur
  var ratio = (mAst && mAst._mtfa_best > 0) ? (mAst._mtfa_worst / mAst._mtfa_best) : NaN;
  console.log('   astig: worst=' + (mAst._mtfa_worst||0).toFixed(4) + ' best=' + (mAst._mtfa_best||0).toFixed(4)
            + ' ratio=' + (Number.isFinite(ratio) ? ratio.toFixed(3) : 'NaN')
            + ' worstMerid=' + (mAst._worstMeridianDeg||0).toFixed(0) + '°');
  ok(Number.isFinite(ratio) && ratio < 0.85, 'MTFa "pire méridien" sensible à l\'axe (worst/best < 0.85 sur astig pur)');
  ok(mAst.MTFa < mReg.MTFa, 'astigmatisme dégrade la MTFa méridienne vs cornée parfaite');

  // R-score : doit rester FINI (0..100, ou 0 si pipeline optotype absent)
  var rEval = T.makeRScoreEvaluator(cfg);
  var mR = rEval(astigOPD(1.2), grid, cfg, {});
  ok(mR && Number.isFinite(mR.R_score), 'évaluateur R-score -> R_score fini (bascule R-score possible)');
  console.log('   R_score(astig)=' + (mR ? mR.R_score : 'n/a')
            + (mR && mR._rScoreUnavailable ? ' [pipeline optotype indisponible -> 0]' : ''));

  console.log('[AItoric3] smoke test terminé.');
})();
