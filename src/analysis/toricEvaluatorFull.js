// src/analysis/toricEvaluatorFull.js
//
// AIOLSci — Évaluateur "full-FFT" réaliste pour l'optimiseur torique.
//
// Remplace le proxy analytique de Maréchal (_proxyEvaluator) par une notation
// fondée sur la PSF rétinienne réellement simulée : MTF résolue par méridien
// (sensible à l'axe) + lisibilité optotype (R-score), le tout dans le plan de
// l'IOL POSÉ (tilt/décentrement/rotation déjà appliqués en amont par
// toricOptimizer).
//
// Invariant de référentiel : cet évaluateur est TRANSPARENT. Il consomme le
// front d'onde `totalOPD` et la grille `grid` tels que fournis par
// toricOptimizer._evaluateCandidate, ne reconstruit jamais la pose ni la grille,
// et ne re-centre jamais la PSF. Toutes les métriques dérivent d'UNE seule PSF
// => même repère que le trajet des rayons.
//
// Auto-propagation du R-score : la notation de lisibilité est DÉLÉGUÉE à la
// fonction vivante `computeConvolvedImageQuality` du pipeline d'affichage
// (jamais recopiée). Toute amélioration future du modèle se répercute
// automatiquement. Point d'injection : ctx.rScoreProvider.
//
// Dépendances runtime (résolues défensivement sur window) :
//   psfFromWavefront, mtfFromPsf (ou otfFromPsf+mtfFromOtf), strehlRatio,
//   encircledEnergy, buildSCEApod, prepareOpticsSupport            [psfMtf.js]
//   renderPreviewStimulus, convolvePreviewStimulus                 [extendedOptotypes.js]
//   computeConvolvedImageQuality                                   [app-monolith.js]
//   window.toricOptimizer.optimizeToricAsync / optimizeToric       [toricOptimizer.js]
//
// Chargez ce fichier APRÈS psfMtf.js / extendedOptotypes.js / fftConvolve.js /
// templateObserver.js / le monolithe, et AVANT le binding de l'onglet.

(function (global) {
  'use strict';

  // ── Résolution défensive des globals ─────────────────────────────
  function G(name) {
    var w = (typeof window !== 'undefined') ? window : global;
    if (w && typeof w[name] === 'function') return w[name];
    if (typeof global !== 'undefined' && typeof global[name] === 'function') return global[name];
    return null;
  }
  function _warnOnce(key, msg) {
    _warnOnce._seen = _warnOnce._seen || {};
    if (_warnOnce._seen[key]) return;
    _warnOnce._seen[key] = true;
    if (typeof console !== 'undefined') console.warn('[toricEvaluatorFull] ' + msg);
  }

  // ── Config par défaut ────────────────────────────────────────────
  var DEFAULTS = {
    wavelength_um: 0.555,   // photopique
    padFactor:     2,
    fEyeMm:        16.84,   // longueur focale angulaire (nAq≈1.336) — foyer réduit
    // MTFa méridienne
    mtfaMaxCyDeg:  30,      // borne haute d'intégration (c/deg) — pertinent fovéa
    mtfaStepCyDeg: 1.0,
    mtfaAngleStepDeg: 10,   // pas de balayage angulaire pour trouver le pire méridien
    mtfaUseCSF:    true,    // pondération Mannos-Sakrison si dispo (garde l'orientation)
    // Optotype R-score
    optotypeKind:  'etdrs', // 'etdrs' (5 Sloan équilibrées) recommandé pour l'axe
    optotypeLetter:'C',     // utilisé si kind mono-lettre
    optotypeLogmar:0.25,    // proche du seuil : max de sensibilité au cylindre résiduel
    kernelHalfSize:96,
    // Foyer
    stripDefocus:  true,    // sphère corrigée, meilleur foyer de loin
    // SCE
    sceFromCfg:    true,    // buildSCEApod(grid,cfg) si sceEnabled
    // Poids composite de REPLI (R-score indispo) — évite les métriques radiales
    compositeWeights: { Strehl: 0.15, MTFa: 0.70, EE: 0.15 }
  };

  // ── Utilitaires géométriques ─────────────────────────────────────
  function _inferGridN(grid) {
    if (grid && Number.isFinite(grid.gridN)) return grid.gridN | 0;
    var n = grid && grid.mask ? Math.round(Math.sqrt(grid.mask.length)) : 0;
    return n;
  }

  // Retrait moindres-carrés de piston / tip / tilt / (defocus) — astig conservé.
  function _removeLowOrder(totalOPD, grid, stripDefocus) {
    var N = totalOPD.length, R = grid.R_mm;
    // R456 — use the same coupled least-squares PTD fit as AIOLcustom and the
    // simulation pipeline.  The former diagonal projection below assumes that
    // piston, tilt and defocus stay orthogonal on the sampled mask; this is not
    // true after a ray-bundle compression or at a clipped/elliptical pupil and
    // can leak low-order energy into Z(2,±2), moving the toric optimum.
    var ptdFn = G('fitPistonTiltDefocus');
    if (stripDefocus && ptdFn && grid && grid.X && grid.Y && grid.mask) {
      try {
        var gridN = Number.isFinite(+grid.gridN) ? (+grid.gridN | 0) : Math.round(Math.sqrt(N));
        var ptd = ptdFn(totalOPD, grid.X, grid.Y, grid.mask, gridN);
        var fit = ptd && ptd.fit;
        if (fit && fit.length === N) {
          var exact = new Float64Array(N), exactSumSq = 0, exactN = 0;
          for (var ei = 0; ei < N; ei++) {
            if (!grid.mask[ei] || !Number.isFinite(totalOPD[ei]) || !Number.isFinite(fit[ei])) {
              exact[ei] = NaN;
              continue;
            }
            exact[ei] = totalOPD[ei] - fit[ei];
            exactSumSq += exact[ei] * exact[ei];
            exactN++;
          }
          if (exactN) return { residual: exact, sigma: Math.sqrt(exactSumSq / exactN), n: exactN, method: 'shared_coupled_LS_PTD' };
        }
      } catch (ePTD) {
        _warnOnce('ptd_fallback', 'Shared coupled PTD fit failed; using the internal fallback (' + (ePTD && ePTD.message || ePTD) + ').');
      }
    }
    if (!Number.isFinite(R) || R <= 0) {
      // R non fourni : estimer via max rayon du masque
      var rmax = 0;
      for (var t = 0; t < N; t++) {
        if (!grid.mask[t]) continue;
        var rr = grid.X[t] * grid.X[t] + grid.Y[t] * grid.Y[t];
        if (rr > rmax) rmax = rr;
      }
      R = Math.sqrt(rmax) || 1;
    }
    var SQRT3 = Math.sqrt(3);
    var sW = 0, sWx = 0, sWy = 0, sWd = 0, sx2 = 0, sy2 = 0, sd2 = 0, n = 0;
    var i, xN, yN, r2, df, v;
    for (i = 0; i < N; i++) {
      if (!grid.mask[i]) continue;
      v = totalOPD[i];
      if (!Number.isFinite(v)) continue;
      xN = grid.X[i] / R; yN = grid.Y[i] / R; r2 = xN * xN + yN * yN;
      if (r2 > 1.0) continue;
      df = SQRT3 * (2 * r2 - 1);
      sW += v; sWx += v * (2 * xN); sWy += v * (2 * yN); sWd += v * df;
      sx2 += (2 * xN) * (2 * xN); sy2 += (2 * yN) * (2 * yN); sd2 += df * df; n++;
    }
    if (!n) return { residual: totalOPD, sigma: NaN, n: 0 };
    var cP = sW / n;
    var cx = sx2 > 1e-9 ? sWx / sx2 : 0;
    var cy = sy2 > 1e-9 ? sWy / sy2 : 0;
    var cd = (stripDefocus && sd2 > 1e-9) ? sWd / sd2 : 0;
    var out = new Float64Array(N);
    var sumSq = 0, nr = 0;
    for (i = 0; i < N; i++) {
      out[i] = totalOPD[i];
      if (!grid.mask[i] || !Number.isFinite(totalOPD[i])) { out[i] = NaN; continue; }
      xN = grid.X[i] / R; yN = grid.Y[i] / R; r2 = xN * xN + yN * yN;
      if (r2 > 1.0) { out[i] = NaN; continue; }
      df = SQRT3 * (2 * r2 - 1);
      out[i] = totalOPD[i] - cP - cx * (2 * xN) - cy * (2 * yN) - cd * df;
      sumSq += out[i] * out[i]; nr++;
    }
    return { residual: out, sigma: nr ? Math.sqrt(sumSq / nr) : NaN, n: nr };
  }

  // CSF Mannos-Sakrison (c/deg) — repli local si la globale n'existe pas.
  function _csf(cyDeg) {
    var f = G('mannosSakrisonCSF');
    if (f) return f(cyDeg);
    return 2.6 * (0.0192 + 0.114 * cyDeg) * Math.exp(-Math.pow(0.114 * cyDeg, 1.1));
  }

  // Aire de la MTF le long d'un méridien (angle en rad), en c/deg, trapézoïdale.
  // mtf : Float64Array m*m (module OTF normalisé DC=1) ; df_cyPerMm = 1/(m*dxRetMm)
  function _mtfAreaAlongAngle(mtf, m, df_cyPerMm, angleRad, mmPerDeg, cfg) {
    var maxCyDeg = cfg.mtfaMaxCyDeg, stepCyDeg = cfg.mtfaStepCyDeg;
    var c = m >> 1; // centre DC après fftshift
    var ct = Math.cos(angleRad), st = Math.sin(angleRad);
    var area = 0, wArea = 0, prevY = 1, prevW = cfg.mtfaUseCSF ? _csf(0) : 1, f0 = 0;
    for (var fcyDeg = stepCyDeg; fcyDeg <= maxCyDeg + 1e-9; fcyDeg += stepCyDeg) {
      var fcyMm = fcyDeg / mmPerDeg;         // c/deg -> c/mm rétine
      var rPx = fcyMm / df_cyPerMm;          // rayon en pixels dans le plan FFT
      var px = c + rPx * ct, py = c + rPx * st;
      var y = _bilinear(mtf, m, px, py);
      if (!Number.isFinite(y)) y = 0;
      var w = cfg.mtfaUseCSF ? _csf(fcyDeg) : 1;
      // aire brute (diagnostic) et aire pondérée
      area  += 0.5 * stepCyDeg * (prevY + y);
      wArea += 0.5 * stepCyDeg * (prevW * prevY + w * y);
      prevY = y; prevW = w;
    }
    var norm = cfg.mtfaUseCSF ? _csfArea(maxCyDeg, stepCyDeg) : maxCyDeg;
    return { raw: area / maxCyDeg, weighted: wArea / (norm || 1) };
  }
  function _csfArea(maxCyDeg, step) {
    var a = 0, prev = _csf(0);
    for (var f = step; f <= maxCyDeg + 1e-9; f += step) { var c = _csf(f); a += 0.5 * step * (prev + c); prev = c; }
    return a;
  }
  function _bilinear(arr, m, x, y) {
    var x0 = Math.floor(x), y0 = Math.floor(y);
    if (x0 < 0 || y0 < 0 || x0 + 1 >= m || y0 + 1 >= m) return 0;
    var fx = x - x0, fy = y - y0;
    var a = arr[y0 * m + x0], b = arr[y0 * m + x0 + 1];
    var cc = arr[(y0 + 1) * m + x0], d = arr[(y0 + 1) * m + x0 + 1];
    return a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + cc * (1 - fx) * fy + d * fx * fy;
  }

  // Méridien le plus faible (worst) et son perpendiculaire (best).
  function _worstMeridianMTFa(mtf, m, df_cyPerMm, mmPerDeg, cfg) {
    var stepDeg = cfg.mtfaAngleStepDeg, worst = Infinity, best = -Infinity, worstDeg = 0;
    for (var aDeg = 0; aDeg < 180 - 1e-9; aDeg += stepDeg) {
      var res = _mtfAreaAlongAngle(mtf, m, df_cyPerMm, aDeg * Math.PI / 180, mmPerDeg, cfg);
      var val = cfg.mtfaUseCSF ? res.weighted : res.raw;
      if (val < worst) { worst = val; worstDeg = aDeg; }
      if (val > best) best = val;
    }
    return { worst: worst, best: best, worstDeg: worstDeg };
  }

  // ── Contexte partagé (calculé une fois par run) ──────────────────
  // grid fixe sur tous les candidats -> on précalcule PSF de diffraction,
  // apodisation SCE, m, dxRetMm, et le raster d'optotype.
  function _buildSupport(grid, cfg) {
    var gridN = _inferGridN(grid);
    var padFactor = Number.isFinite(cfg.padFactor) ? cfg.padFactor : DEFAULTS.padFactor;
    var m = gridN * padFactor;
    var lambda = cfg.wavelength_um || (Number.isFinite(cfg.wavelength) ? cfg.wavelength * 1e-3 : DEFAULTS.wavelength_um);
    var fEye = cfg.fEyeMm || cfg.fEye || DEFAULTS.fEyeMm;

    // Apodisation Stiles-Crawford (optionnelle, cohérente eye+référence)
    var apod = null;
    if (cfg.sceFromCfg) {
      var fApod = G('buildSCEApod');
      if (fApod) { try { apod = fApod(grid, cfg); } catch (e) { apod = null; } }
    }

    // Support optique de l'app si dispo (m, dxRetMm, psfDL cohérents avec l'affichage)
    var dxRetMm = null, psfDL = null, ws = null;
    var prep = G('prepareOpticsSupport');
    if (prep) {
      try {
        var sup = prep(grid, cfg, apod, null);
        if (sup) { m = sup.m || m; dxRetMm = sup.dxRetMm; psfDL = sup.psfDL; ws = sup.workspace || sup.ws || null; }
      } catch (e) { _warnOnce('prep', 'prepareOpticsSupport a échoué, repli calcul interne : ' + e); }
    }
    // Repli : pitch rétinien FFT dxRet = lambda*fEye / (extentPupille) ; extent = 2*R_mm
    if (!Number.isFinite(dxRetMm)) {
      var R = grid.R_mm || _estimR(grid);
      var pupilExtentMm = 2 * R * (padFactor); // champ pupillaire zéro-paddé
      dxRetMm = (lambda * 1e-3 * fEye) / (pupilExtentMm); // mm/pixel (approx.)
      _warnOnce('dxret', 'dxRetMm estimé en interne (prepareOpticsSupport absent). Vérifier au runtime.');
    }
    // PSF de diffraction (front d'onde nul) pour le Strehl
    if (!psfDL) {
      var psfFn = G('psfFromWavefront');
      if (psfFn) {
        try {
          var zeroW = new Float64Array(grid.mask.length); // 0 partout
          psfDL = psfFn(zeroW, grid.mask, gridN, lambda, padFactor, ws, apod);
        } catch (e) { psfDL = null; }
      }
    }

    var mmPerDeg = fEye * Math.tan(Math.PI / 180); // mm rétine par degré
    var df_cyPerMm = 1 / (m * dxRetMm);

    // Raster d'optotype (taille invariante -> une seule fois)
    var stim = null;
    var renderFn = G('renderPreviewStimulus');
    if (renderFn) {
      try {
        stim = renderFn(cfg.optotypeKind || DEFAULTS.optotypeKind, dxRetMm, fEye,
                        Number.isFinite(cfg.optotypeLogmar) ? cfg.optotypeLogmar : DEFAULTS.optotypeLogmar,
                        { letter: cfg.optotypeLetter || DEFAULTS.optotypeLetter });
      } catch (e) { stim = null; _warnOnce('stim', 'renderPreviewStimulus a échoué : ' + e); }
    }

    return {
      gridN: gridN, padFactor: padFactor, m: m, lambda: lambda, fEye: fEye,
      apod: apod, ws: ws, dxRetMm: dxRetMm, psfDL: psfDL,
      mmPerDeg: mmPerDeg, df_cyPerMm: df_cyPerMm, stim: stim
    };
  }
  function _estimR(grid) {
    var rmax = 0;
    for (var t = 0; t < grid.mask.length; t++) {
      if (!grid.mask[t]) continue;
      var rr = grid.X[t] * grid.X[t] + grid.Y[t] * grid.Y[t];
      if (rr > rmax) rmax = rr;
    }
    return Math.sqrt(rmax) || 1;
  }

  // ── PSF + métriques optiques (sans optotype) ─────────────────────
  function _opticalMetrics(totalOPD, grid, cfg, support) {
    var psfFn = G('psfFromWavefront');
    if (!psfFn) { _warnOnce('psf', 'psfFromWavefront introuvable'); return null; }

    // R466 — the shared AIOLcustom/AItoric physical optimiser has already
    // removed piston, tilt and defocus from cornea + candidate on the exact
    // transported mask.  Re-running this evaluator's historical low-order
    // filter was both redundant and wrong: its fallback normalised coordinates
    // with the transported beam radius while X/Y still describe the source
    // sampling grid, turning four valid edge rays into NaN.  The resulting PSF
    // was computed on an undeclared reduced pupil.  An explicitly
    // focus-normalised input therefore passes through byte-for-byte.
    var lo = cfg.inputAlreadyFocusNormalized
      ? { residual: totalOPD, sigma: NaN, n: totalOPD.length,
          method: 'upstream_shared_coupled_LS_PTD' }
      : _removeLowOrder(totalOPD, grid, cfg.stripDefocus !== false);
    var residual = lo.residual;

    var psf;
    try {
      psf = psfFn(residual, grid.mask, support.gridN, support.lambda, support.padFactor, support.ws, support.apod);
    } catch (e) { return { _blocked: 'psf_error' }; }
    if (!psf) return { _blocked: 'psf_null' };

    // Strehl (pic) — insensible à l'orientation, garde-fou seulement
    var Strehl = 0;
    var strFn = G('strehlRatio');
    if (strFn && support.psfDL) { try { Strehl = strFn(psf, support.psfDL); } catch (e) {} }

    // MTF 2D
    var mtf = null;
    var mtfFromPsf = G('mtfFromPsf');
    if (mtfFromPsf) {
      try { mtf = mtfFromPsf(psf, support.m, support.ws); } catch (e) {}
    } else {
      var otfFromPsf = G('otfFromPsf'), mtfFromOtf = G('mtfFromOtf');
      if (otfFromPsf && mtfFromOtf) {
        try { var otf = otfFromPsf(psf, support.m, support.ws); mtf = mtfFromOtf(otf.re || otf[0], otf.im || otf[1], support.m, support.ws); } catch (e) {}
      }
    }

    // MTFa méridien-le-plus-faible (SENSIBLE À L'AXE) — jamais radiale
    var mer = { worst: 0, best: 0, worstDeg: NaN };
    if (mtf) mer = _worstMeridianMTFa(mtf, support.m, support.df_cyPerMm, support.mmPerDeg, cfg);

    // EE_20µm
    var EE = 0.4;
    var eeFn = G('encircledEnergy');
    if (eeFn) { try { EE = eeFn(psf, support.m, support.dxRetMm, 20); } catch (e) {} }

    return {
      _psf: psf,
      Strehl: _clamp01(Strehl),
      MTFa: _clamp01(mer.worst),        // <-- champ MTFa = pire méridien
      EE_20um: _clamp01(EE),
      _mtfa_worst: mer.worst,
      _mtfa_best: mer.best,
      _worstMeridianDeg: mer.worstDeg,
      _sigma_um: lo.sigma
    };
  }
  function _clamp01(v) { return Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0)); }

  // ── R-score optotype (DÉLÉGUÉ au pipeline vivant) ────────────────
  function _rScoreFromPsf(psf, cfg, support, ctx) {
    // Point d'injection : un scorer custom prime sur tout.
    if (ctx && typeof ctx.rScoreProvider === 'function') {
      try { var rv = ctx.rScoreProvider(psf, support, cfg); if (Number.isFinite(rv)) return rv; } catch (e) {}
    }
    if (!support.stim) return NaN;
    var convFn = G('convolvePreviewStimulus');
    var iqFn = G('computeConvolvedImageQuality'); // vit dans app-monolith.js
    if (!convFn || !iqFn) { _warnOnce('rscore', 'pipeline optotype indisponible (convolvePreviewStimulus / computeConvolvedImageQuality)'); return NaN; }
    var conv;
    try { conv = convFn(support.stim, psf, support.m, cfg.kernelHalfSize || DEFAULTS.kernelHalfSize, _convMode(cfg)); }
    catch (e) { return NaN; }
    var iq;
    try { iq = iqFn(support.stim, conv, _convMode(cfg)); } catch (e) { return NaN; }
    return _pickScore(iq);
  }
  function _convMode(cfg) { return (cfg.optotypeKind === 'grating') ? 'grating' : 'letters'; }
  // Extraction robuste du scalaire — délègue la NOTATION à iq, ne fait que lire.
  function _pickScore(iq) {
    if (!iq) return NaN;
    if (typeof iq.scoreStatus === 'string' && iq.scoreStatus.indexOf('blocked') === 0) return NaN;
    if (Number.isFinite(iq.score)) return iq.score;              // 0..100 (modèle vivant)
    if (Number.isFinite(iq.scoreCalibrated)) return iq.scoreCalibrated;
    if (Number.isFinite(iq.scoreHeuristic)) return iq.scoreHeuristic;
    return NaN;
  }

  // ── Fabriques d'évaluateurs ──────────────────────────────────────
  function _mergeCfg(cfg) {
    var out = {};
    for (var k in DEFAULTS) out[k] = DEFAULTS[k];
    if (cfg) for (var j in cfg) if (cfg[j] !== undefined) out[j] = cfg[j];
    if (!out.compositeWeights) out.compositeWeights = DEFAULTS.compositeWeights;
    return out;
  }

  // Évaluateur OPTIQUE (étage 1) : pas d'optotype, R_score:undefined.
  function makeOpticalEvaluator(userCfg) {
    var support = null;
    return function (totalOPD, grid, appCfg, ctx) {
      var cfg = _mergeCfg(_extend(userCfg, appCfg));
      if (!support) support = _buildSupport(grid, cfg);
      var om = _opticalMetrics(totalOPD, grid, cfg, support);
      if (!om || om._blocked) return { Strehl: 0, MTFa: 0, EE_20um: 0.4, R_score: undefined, _blocked: (om && om._blocked) || 'no_metrics' };
      om.R_score = undefined; // -> l'optimiseur classe sur le composite orienté
      delete om._psf;
      return om;
    };
  }

  // Évaluateur R-SCORE (étage 2) : optique + lisibilité optotype.
  // R_score toujours FINI (0 en cas de blocage) pour permettre la bascule R-score.
  function makeRScoreEvaluator(userCfg) {
    var support = null;
    return function (totalOPD, grid, appCfg, ctx) {
      var cfg = _mergeCfg(_extend(userCfg, appCfg));
      if (!support) support = _buildSupport(grid, cfg);
      var om = _opticalMetrics(totalOPD, grid, cfg, support);
      if (!om || om._blocked || !om._psf) {
        return { Strehl: 0, MTFa: 0, EE_20um: 0.4, R_score: 0, _blocked: (om && om._blocked) || 'no_psf' };
      }
      var R = _rScoreFromPsf(om._psf, cfg, support, ctx);
      delete om._psf;
      if (!Number.isFinite(R)) { om.R_score = 0; om._rScoreUnavailable = true; } // fini => bascule OK
      else om.R_score = R;
      return om;
    };
  }
  function _extend(a, b) { var o = {}; var k; if (a) for (k in a) o[k] = a[k]; if (b) for (k in b) if (o[k] === undefined) o[k] = b[k]; return o; }

  // ── Orchestrateur deux étages ────────────────────────────────────
  // baseOpts : les MÊMES options que celles passées aujourd'hui à optimizeToric
  //            avec _proxyEvaluator (corneaOPD, grid, cfg, R_iol_mm, biometry,
  //            pose, ELP, mcSamples, etc.), MOINS le champ `evaluator`.
  // uiCfg    : surcharges d'affichage (optotypeKind, logmar, sce, poids…).
  function optimizeToricRealistic(baseOpts, uiCfg) {
    var toric = (typeof window !== 'undefined' && window.toricOptimizer) || global.toricOptimizer;
    if (!toric) return Promise.reject(new Error('window.toricOptimizer introuvable'));
    var runAsync = toric.optimizeToricAsync || function (o) { return Promise.resolve(toric.optimizeToric(o)); };

    var cfg = _mergeCfg(uiCfg);
    var opticalEval = makeOpticalEvaluator(cfg);
    var rScoreEval  = makeRScoreEvaluator(cfg);

    // ── Étage 1 : balayage optique plein domaine (rapide, orienté)
    var stage1 = _assign({}, baseOpts, {
      evaluator: opticalEval,
      metricWeights: cfg.compositeWeights,   // {Strehl:.15, MTFa:.70, EE:.15}
      recommendationMode: 'nominal'
    });

    return runAsync(stage1).then(function (res1) {
      if (!res1 || !res1.ok || !res1.best) return _tag(res1, 'stage1_only', cfg);
      var c1 = res1.best.cyl_D, a1 = res1.best.axis_positive_cylinder_deg;

      // R DÉSACTIVÉ (défaut AItoric 3) -> calcul OPTIQUE PUR, un seul passage,
      // résultat = optimum optique, affichage natif à un seul demi-disque.
      if (cfg.disableR) return _tag(res1, 'optical_pure', cfg);

      // Optotype indispo -> on s'arrête au résultat optique orienté
      if (!G('computeConvolvedImageQuality') || !G('renderPreviewStimulus')) {
        _warnOnce('stage2skip', 'Pipeline optotype absent : arrêt à l\'étage optique.');
        return _tag(res1, 'optical_only_no_optotype', cfg);
      }

      // ── Étage 2 : raffinement R-score local, mcSamples=1 (1 R-score/candidat)
      var stage2 = _assign({}, baseOpts, {
        evaluator: rScoreEval,
        recommendationMode: 'nominal',
        mcSamples: 1,
        seedCyl_D: c1,
        seedAxis_deg: a1,
        coarseGrid: {
          cyl_min: Math.max(0, c1 - 0.6), cyl_max: c1 + 0.6, cyl_step: 0.1,
          axis_full_search: false, axis_half_window_deg: 12, axis_step_deg: 2
        },
        fineGrid: { cyl_half_window: 0.15, cyl_step: 0.05, axis_half_window: 3, axis_step: 1 }
      });

      return runAsync(stage2).then(function (res2) {
        if (!res2 || !res2.ok || !res2.best) return _tag(res1, 'stage2_failed_fallback_optical', cfg);
        var out = _tag(res2, 'two_stage_rscore', cfg);
        out.stage1 = { cyl_D: c1, axis_deg: a1, best: res1.best };
        return out;
      });
    });
  }
  function _assign(t) { for (var i = 1; i < arguments.length; i++) { var s = arguments[i]; if (s) for (var k in s) t[k] = s[k]; } return t; }
  function _tag(res, mode, cfg) {
    if (res && typeof res === 'object') {
      res._evaluatorMode = mode;
      res._evaluatorCfg = { optotypeKind: cfg.optotypeKind, logmar: cfg.optotypeLogmar, mtfaMaxCyDeg: cfg.mtfaMaxCyDeg, weights: cfg.compositeWeights };
    }
    return res;
  }

  // ── Export ───────────────────────────────────────────────────────
  var API = {
    DEFAULTS: DEFAULTS,
    makeOpticalEvaluator: makeOpticalEvaluator,
    makeRScoreEvaluator: makeRScoreEvaluator,
    optimizeToricRealistic: optimizeToricRealistic,
    // exposés pour tests unitaires
    _internals: {
      removeLowOrder: _removeLowOrder,
      worstMeridianMTFa: _worstMeridianMTFa,
      mtfAreaAlongAngle: _mtfAreaAlongAngle,
      buildSupport: _buildSupport,
      opticalMetrics: _opticalMetrics,
      pickScore: _pickScore
    }
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  (typeof window !== 'undefined' ? window : global).toricEvaluatorFull = API;

})(typeof globalThis !== 'undefined' ? globalThis : this);
