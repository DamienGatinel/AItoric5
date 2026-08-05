// src/analysis/toricCompareFullDomain.js
//
// AItoric 3 — Comparateur PLEIN DOMAINE : cylindre IOL "optique" vs "R".
//
// Calcule SUCCESSIVEMENT deux cylindres IOL par deux optimisations torique
// INDÉPENDANTES sur tout le domaine (même cornée/pose/ELP/grille — celles du
// dernier run), puis affiche les DEUX cylindres en évidence + les écarts, et
// DEUX demi-disques de coût (Optique | R) pour comparer les paysages.
//
//   • arm "optique" : évaluateur PSF -> composite orienté (0.15 Strehl +
//                     0.70 MTFa "pire méridien" + 0.15 EE), R_score absent.
//   • arm "R"       : évaluateur PSF + R-score optotype (ETDRS convolué,
//                     observateur à templates), classé sur R.
//
// L'arm R balaie le domaine COMPLET (axe 0–180) : un éventuel écart R-vs-optique
// n'est PAS bridé par une fenêtre locale (contrairement au run 2-étages normal).
//
// PI : colonne + diagramme R masquables via window.__AITORIC3_SHOW_R = false
//      (ou la case "afficher R"). Par défaut on affiche les deux.
//
// Dépendances : window.toricEvaluatorFull, window.toricOptimizer,
//               window.__AIOLSCI_TORIC_LAST_OPTS_R159 (stash du dernier run).

(function (global) {
  'use strict';
  var W = (typeof window !== 'undefined') ? window : global;

  // ── helpers math ─────────────────────────────────────────────────
  function _J(cyl, axDeg) { var a = 2 * axDeg * Math.PI / 180; return { J0: cyl * Math.cos(a), J45: cyl * Math.sin(a) }; }
  function _axisSignedDelta(a, b) { var d = (a - b) % 180; if (d > 90) d -= 180; if (d < -90) d += 180; return d; }
  function _assign(t) { for (var i = 1; i < arguments.length; i++) { var s = arguments[i]; if (s) for (var k in s) t[k] = s[k]; } return t; }
  function _fmt(v, n) { return Number.isFinite(+v) ? (+v).toFixed(n == null ? 2 : n) : '—'; }
  function _esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

  // ── cœur : deux optimisations plein domaine, successives ─────────
  function compareFullDomain(baseOpts, uiCfg, onStatus) {
    var T = W.toricEvaluatorFull, toric = W.toricOptimizer;
    if (!T || !toric) return Promise.reject(new Error('toricEvaluatorFull / toricOptimizer introuvable'));
    var run = toric.optimizeToricAsync || function (o) { return Promise.resolve(toric.optimizeToric(o)); };
    var cfg = uiCfg || {}; onStatus = onStatus || function () {};
    var optEval = T.makeOpticalEvaluator(cfg), rEval = T.makeRScoreEvaluator(cfg);

    function _clean(extra) { var o = _assign({}, baseOpts, extra); o.mcSamples = 1; o.recommendationMode = 'nominal'; return o; }

    onStatus('Passe 1/2 — cylindre OPTIQUE (plein domaine)…');
    var optOpts = _clean({
      evaluator: optEval,
      metricWeights: (cfg.compositeWeights || { Strehl: 0.15, MTFa: 0.70, EE: 0.15 }),
      onProgress: function (p, m) { onStatus('Optique ' + (p | 0) + '% ' + (m || '')); }
    });

    return run(optOpts).then(function (ro) {
      onStatus('Passe 2/2 — cylindre R (optotype, plein domaine, plus lent)…');
      var rOpts = _clean({
        evaluator: rEval, nFineSeeds: (cfg.rFineSeeds || 4),
        coarseGrid: { axis_full_search: true, axis_step_deg: (cfg.rAxisStepDeg || 10), cyl_step: (cfg.rCylStep || 0.5) },
        fineGrid: { cyl_half_window: 0.3, cyl_step: 0.05, axis_half_window: 4, axis_step: 1 },
        onProgress: function (p, m) { onStatus('R-score ' + (p | 0) + '% ' + (m || '')); }
      });
      return run(rOpts).then(function (rr) {
        var bo = ro && ro.best, br = rr && rr.best;
        var out = { ok: !!(bo && br), optical: bo || null, R: br || null, opticalRaw: ro, Rraw: rr };
        if (bo && br) {
          var jo = _J(bo.cyl_D, bo.axis_positive_cylinder_deg), jr = _J(br.cyl_D, br.axis_positive_cylinder_deg);
          out.delta = {
            dCyl_R_minus_opt: br.cyl_D - bo.cyl_D,
            dAxis_signed_deg: _axisSignedDelta(br.axis_positive_cylinder_deg, bo.axis_positive_cylinder_deg),
            dJ0: jr.J0 - jo.J0, dJ45: jr.J45 - jo.J45,
            vector_mag_D: Math.hypot(jr.J0 - jo.J0, jr.J45 - jo.J45)
          };
        }
        W.__AITORIC3_COMPARE = out;
        onStatus('Terminé.');
        if (typeof console !== 'undefined' && out.ok) {
          console.log('[AItoric3 compare] OPTIQUE cyl=' + _fmt(bo.cyl_D) + 'D@' + _fmt(bo.axis_positive_cylinder_deg, 1)
            + '° | R cyl=' + _fmt(br.cyl_D) + 'D@' + _fmt(br.axis_positive_cylinder_deg, 1)
            + '° | Δcyl=' + _fmt(out.delta.dCyl_R_minus_opt) + 'D Δaxe=' + _fmt(out.delta.dAxis_signed_deg, 1)
            + '° |Δvec|=' + _fmt(out.delta.vector_mag_D) + 'D');
        }
        return out;
      });
    });
  }

  // ── couleur (viridis, sûre daltoniens ; jaune = meilleur) ────────
  var _VIR = [[0.00, 68, 1, 84], [0.25, 59, 82, 139], [0.50, 33, 144, 141], [0.75, 93, 201, 99], [1.00, 253, 231, 37]];
  function _viridis(t) {
    t = Math.max(0, Math.min(1, t));
    for (var i = 1; i < _VIR.length; i++) {
      if (t <= _VIR[i][0]) {
        var a = _VIR[i - 1], b = _VIR[i], f = (t - a[0]) / (b[0] - a[0] || 1);
        return 'rgb(' + Math.round(a[1] + f * (b[1] - a[1])) + ',' + Math.round(a[2] + f * (b[2] - a[2])) + ',' + Math.round(a[3] + f * (b[3] - a[3])) + ')';
      }
    }
    return 'rgb(253,231,37)';
  }

  // ── demi-disque de coût (SVG autonome) ───────────────────────────
  //   angle = axe (0–180° sur le demi-cercle supérieur), rayon ∝ cyl,
  //   couleur = coût normalisé (higher = better). ★ = optimum.
  function _polarCostSVG(res, title, cylMax, best) {
    var cands = (res && res.allCandidates) || [];
    var Wd = 300, Hd = 210, cx = Wd / 2, cy = Hd - 28, Rmax = Math.min(cx - 18, cy - 18);
    cylMax = cylMax || 3;
    function XY(cyl, axDeg) { var r = (Math.max(0, cyl) / cylMax) * Rmax, a = axDeg * Math.PI / 180; return [cx + r * Math.cos(a), cy - r * Math.sin(a)]; }
    var p = [];
    p.push('<svg width="' + Wd + '" height="' + Hd + '" viewBox="0 0 ' + Wd + ' ' + Hd + '" style="background:#fff;border:1px solid #e2e8f0;border-radius:8px;">');
    p.push('<text x="' + cx + '" y="16" text-anchor="middle" font-size="13" font-weight="700" fill="#0f3460">' + _esc(title) + '</text>');
    // grille radiale (cercles de cyl entiers)
    for (var c = 1; c <= Math.ceil(cylMax); c++) {
      var rr = (c / cylMax) * Rmax; if (rr > Rmax + 0.5) break;
      p.push('<path d="M ' + (cx + rr) + ' ' + cy + ' A ' + rr + ' ' + rr + ' 0 0 0 ' + (cx - rr) + ' ' + cy + '" fill="none" stroke="#eef2f7" stroke-width="1"/>');
      p.push('<text x="' + (cx + rr - 2) + '" y="' + (cy - 3) + '" font-size="9" fill="#cbd5e1">' + c + '</text>');
    }
    // rayons angulaires + labels d'axe
    [0, 45, 90, 135, 180].forEach(function (ax) {
      var e = XY(cylMax, ax);
      p.push('<line x1="' + cx + '" y1="' + cy + '" x2="' + e[0] + '" y2="' + e[1] + '" stroke="#eef2f7" stroke-width="1"/>');
      var l = XY(cylMax * 1.1, ax);
      p.push('<text x="' + l[0] + '" y="' + (l[1] + 3) + '" text-anchor="middle" font-size="9" fill="#94a3b8">' + ax + '°</text>');
    });
    // normalisation du coût sur cet arm
    var vmin = Infinity, vmax = -Infinity, i;
    for (i = 0; i < cands.length; i++) { var v = +cands[i].rank_cost; if (Number.isFinite(v)) { if (v < vmin) vmin = v; if (v > vmax) vmax = v; } }
    var span = (vmax - vmin) || 1;
    // points candidats
    for (i = 0; i < cands.length; i++) {
      var cc = cands[i], ax = Number.isFinite(+cc.axis_positive_cylinder_deg) ? +cc.axis_positive_cylinder_deg : +cc.axis_deg;
      if (!Number.isFinite(+cc.cyl_D) || !Number.isFinite(ax)) continue;
      var xy = XY(cc.cyl_D, ax), t = (+cc.rank_cost - vmin) / span;
      p.push('<circle cx="' + xy[0].toFixed(1) + '" cy="' + xy[1].toFixed(1) + '" r="2.4" fill="' + _viridis(t) + '" fill-opacity="0.85"/>');
    }
    // optimum
    if (best && Number.isFinite(+best.cyl_D)) {
      var bax = Number.isFinite(+best.axis_positive_cylinder_deg) ? +best.axis_positive_cylinder_deg : +best.axis_deg;
      var bxy = XY(best.cyl_D, bax);
      p.push('<text x="' + bxy[0].toFixed(1) + '" y="' + (bxy[1] + 5).toFixed(1) + '" text-anchor="middle" font-size="18" fill="#b91c1c" font-weight="700">★</text>');
    }
    // légende cyl/axe
    p.push('<text x="' + cx + '" y="' + (Hd - 6) + '" text-anchor="middle" font-size="11" fill="#334155">'
      + (best ? ('cyl ' + _fmt(best.cyl_D) + ' D @ ' + _fmt(best.axis_positive_cylinder_deg, 0) + '°') : '') + '</text>');
    p.push('</svg>');
    return p.join('');
  }

  // ── rendu du panneau ─────────────────────────────────────────────
  function _showR() { return W.__AITORIC3_SHOW_R !== false; }
  function _card(title, cyl, axis, score, accent, muted) {
    return '<div style="flex:1;min-width:150px;padding:12px;border-radius:10px;border:1px solid ' + (muted ? '#e2e8f0' : accent)
      + ';background:' + (muted ? '#f8fafc' : '#ffffff') + ';">'
      + '<div style="font:600 12px system-ui;color:' + (muted ? '#94a3b8' : accent) + ';margin-bottom:4px;">' + _esc(title) + '</div>'
      + (muted
        ? '<div style="font:700 22px system-ui;color:#94a3b8;">— <span style="font-size:12px;font-weight:400;">(masqué PI)</span></div>'
        : ('<div style="font:700 24px system-ui;color:#0f172a;">' + _fmt(cyl) + ' <span style="font-size:14px;color:#64748b;">D</span></div>'
          + '<div style="font:14px system-ui;color:#334155;">axe ' + _fmt(axis, 0) + '°</div>'
          + '<div style="font:11px system-ui;color:#94a3b8;margin-top:2px;">score ' + _fmt(score, 1) + '</div>'))
      + '</div>';
  }

  function _renderPanel(out) {
    var panel = document.getElementById('toricFullDomainCompare');
    if (!panel) return;
    if (!out || !out.ok) {
      panel.innerHTML = '<div style="padding:10px;color:#dc2626;font:13px system-ui;">Comparaison indisponible '
        + '(lancez d\'abord une optimisation torique, puis relancez la comparaison).</div>';
      return;
    }
    var bo = out.optical, br = out.R, d = out.delta, showR = _showR();
    var cylMax = Math.max(1, Math.ceil(Math.max(bo.cyl_D, br.cyl_D) + 0.5));

    var html = ''
      + '<div style="font:700 14px system-ui;color:#0f3460;margin:4px 0 10px;">Comparaison plein domaine — deux cylindres IOL</div>'
      // cartes cylindres
      + '<div style="display:flex;gap:12px;flex-wrap:wrap;">'
      +   _card('Cylindre OPTIQUE (PSF · composite orienté)', bo.cyl_D, bo.axis_positive_cylinder_deg, bo.rank_cost, '#3730a3', false)
      +   _card('Cylindre R (lisibilité optotype ETDRS) ★', br.cyl_D, br.axis_positive_cylinder_deg, (br.R_score_mean != null ? br.R_score_mean : br.rank_cost), '#b45309', !showR)
      + '</div>'
      // bandeau écarts
      + '<div style="margin-top:10px;padding:9px 12px;border-radius:8px;background:#f1f5f9;font:13px system-ui;color:#334155;">'
      +   '<b>Écart R − Optique :</b> Δcyl = ' + _fmt(d.dCyl_R_minus_opt) + ' D · Δaxe = ' + _fmt(d.dAxis_signed_deg, 1)
      +   '° · |Δvecteur| = ' + _fmt(d.vector_mag_D) + ' D '
      +   '<span style="color:#64748b;">(ΔJ0=' + _fmt(d.dJ0) + ', ΔJ45=' + _fmt(d.dJ45) + ')</span>'
      + '</div>'
      // deux demi-disques
      + '<div style="display:flex;gap:12px;flex-wrap:wrap;margin-top:12px;align-items:flex-start;">'
      +   '<div>' + _polarCostSVG(out.opticalRaw, 'Optique — coût', cylMax, bo) + '</div>'
      +   (showR
            ? ('<div>' + _polarCostSVG(out.Rraw, 'R (optotype) — coût', cylMax, br) + '</div>')
            : '<div style="width:300px;height:210px;display:flex;align-items:center;justify-content:center;border:1px dashed #cbd5e1;border-radius:8px;color:#94a3b8;font:12px system-ui;">Diagramme R masqué (PI)</div>')
      + '</div>'
      + '<div style="margin-top:6px;font:11px system-ui;color:#94a3b8;">'
      +   'Deux optimisations indépendantes plein domaine (axe 0–180). Rayon ∝ cyl, angle = axe, couleur = coût '
      +   '(viridis, jaune = meilleur, normalisé par arm). ★ = optimum. mcSamples=1 (nominal). '
      +   'Arm R plus lent (FFT + optotype par candidat).'
      + '</div>';
    panel.innerHTML = html;
  }

  // ── câblage UI (bouton + panneau injectés dans l'onglet torique) ──
  function _inject() {
    if (typeof document === 'undefined') return;
    // MASQUÉ PAR DÉFAUT (AItoric 3 = optique pur, affichage natif à un seul
    // demi-disque). Réactivable : window.__AITORIC3_SHOW_COMPARE = true (puis
    // recharger), ou appeler window.aitoric3EnableCompare() à chaud.
    if (W.__AITORIC3_SHOW_COMPARE !== true && W.__AITORIC3_USE_R !== true) return;
    if (document.getElementById('toricCompareBar')) return;
    var anchor = document.getElementById('toricResults') || document.getElementById('toricHeatmap');
    if (!anchor || !anchor.parentNode) { setTimeout(_inject, 1500); return; }

    var bar = document.createElement('div');
    bar.id = 'toricCompareBar';
    bar.style.cssText = 'margin:10px 0;padding:8px;border:1px solid #c7d2fe;border-radius:8px;background:#f8fafc;';
    bar.innerHTML =
        '<button id="toricCompareBtn" style="font:600 13px system-ui;padding:7px 12px;border:0;border-radius:6px;background:#3730a3;color:#fff;cursor:pointer;">Comparer plein domaine · Optique vs R</button>'
      + '<label style="margin-left:12px;font:13px system-ui;color:#334155;"><input type="checkbox" id="toricCompareShowR" checked> afficher R</label>'
      + '<span id="toricCompareStatus" style="margin-left:12px;font:12px system-ui;color:#64748b;"></span>';
    var panel = document.createElement('div');
    panel.id = 'toricFullDomainCompare'; panel.style.cssText = 'margin-top:8px;';
    anchor.parentNode.insertBefore(bar, anchor);
    anchor.parentNode.insertBefore(panel, anchor);

    document.getElementById('toricCompareShowR').addEventListener('change', function (e) {
      W.__AITORIC3_SHOW_R = !!e.target.checked;
      if (W.__AITORIC3_COMPARE) _renderPanel(W.__AITORIC3_COMPARE);
    });
    document.getElementById('toricCompareBtn').addEventListener('click', function () {
      var st = document.getElementById('toricCompareStatus');
      var base = W.__AIOLSCI_TORIC_LAST_OPTS_R159 || W.__AIOLSCI_TORIC_LAST_OPTS_R157 || W.__AIOLSCI_TORIC_LAST_OPTS_R156B;
      if (!base) { st.textContent = '⚠ Lancez d\'abord une optimisation torique.'; return; }
      var opts = _assign({}, base); delete opts.evaluator; delete opts.onProgress;
      var btn = document.getElementById('toricCompareBtn'); btn.disabled = true;
      var t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : 0;
      compareFullDomain(opts, { optotypeKind: 'etdrs', optotypeLogmar: 0.25, mtfaMaxCyDeg: 30, mtfaUseCSF: true, sceFromCfg: true },
        function (msg) { st.textContent = msg; })
      .then(function (out) { _renderPanel(out); st.textContent = 'OK' + (t0 ? ' · ' + (((performance.now() - t0) / 1000) | 0) + ' s' : ''); })
      .catch(function (e) { st.textContent = '⚠ ' + (e && e.message || e); if (typeof console !== 'undefined') console.error(e); })
      .then(function () { btn.disabled = false; });
    });
  }

  W.toricCompareFullDomain = { run: compareFullDomain, renderPanel: _renderPanel, polarCostSVG: _polarCostSVG };
  // Active le comparateur (bouton + panneau) à chaud, sans recharger la page.
  W.aitoric3EnableCompare = function () { W.__AITORIC3_SHOW_COMPARE = true; _inject(); };
  W.aitoric3CompareFullDomain = function (uiCfg) {
    var base = W.__AIOLSCI_TORIC_LAST_OPTS_R159 || W.__AIOLSCI_TORIC_LAST_OPTS_R157;
    if (!base) return Promise.reject(new Error('Lancez d\'abord une optimisation torique.'));
    var opts = _assign({}, base); delete opts.evaluator; delete opts.onProgress;
    return compareFullDomain(opts, uiCfg || { optotypeKind: 'etdrs', optotypeLogmar: 0.25 }, function (m) { if (typeof console !== 'undefined') console.log('[compare] ' + m); });
  };

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(_inject, 800); });
    else setTimeout(_inject, 800);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
