# AstigLab — Audit externe Round 35+ : régression sur changement de cornée

**Auteur** : Pr Damien Gatinel · gatinel@gmail.com
**Date** : 19 mai 2026
**Patch précédent appliqué** : `AISTILAB_round35_polar_axis_origin_fix.patch` (formule géométrique du cercle complet)
**Statut** : Round 35 marche sur la première cornée, MAIS bug réapparaît sur changement de cornée + KC

---

## 1. Rappel du fix Round 35

Le patch externe a corrigé le bug récurrent de l'origine polaire en utilisant la formule géométrique :

```js
var radius_px = bbox.width / 2;
var cx_px = bbox.left + radius_px - divBox.left;
var cy_px = bbox.top  + radius_px - divBox.top;   // ← clé
```

Cette formule reconstruit le centre du cercle complet sous-jacent indépendamment du clip-path Plotly, donc reste correcte même quand Plotly clippe le path visible à `r=tick0_effectif > 0`.

**Sur la première cornée (charge initiale, optique normale) → ✓ la barre rouge démarre bien à r=0**.

## 2. Nouveau symptôme observé

Workflow :
1. Charger une cornée normale (œil de démo) → Run Optimization → résultat OK, barre à r=0 ✓
2. Décharger et charger une **nouvelle cornée Pentacam** (cas réel KC OS, kératocône)
3. **Page bloquée 30 s** avec dialog "page ne répond pas"
4. Au déblocage, cliquer Run Optimization → résultat affiché
5. **La barre rouge se termine à nouveau à r ≈ 1 D au lieu de r = 0 D** (le bug d'origine est de retour)

Capture jointe : `screenshot_round35_regression_KC.png` (la barre rouge termine clairement à 1 D, le label "0 D" est en bas du diamètre).

## 3. Hypothèses du Pr Gatinel

### Hypothèse A — Cache navigateur

Le navigateur n'a pas reloadé le `toricOptimizerTab.js` patché. Plotly continue de rendre l'ancien layout avec `labelDs = [0, 1, ..., 7]` et le calcul d'origine remonte vers l'ancien code Round 34f.

**Pour valider** : F12 → Network → Disable cache → reload. Vérifier que la console F12 affiche `[hemi/geometry] using sector-path full-circle centre` après chaque Run Optimization. Si ce log n'apparaît PAS, c'est du cache. Si il apparaît avec des cx/cy aberrants, c'est une vraie régression.

### Hypothèse B — Régression sur changement de cornée

Le bbox de `.polar .plotbg path` diffère entre le premier render et le re-render après `Plotly.purge`. Possibles raisons :
- Plotly v2 maintient des `<defs><clipPath>` réutilisés entre sessions
- Plotly auto-adjuste les margins selon le contenu (la cornée KC a un coût plus élevé partout → légende décalée → margin droit augmenté → recompute cx/cy)
- Le wrapper du heatmap (`#toricHeatmap`) garde un overlay SVG résiduel après reset incomplet, fauchant les coordonnées via overlap

### Hypothèse C — Le freeze de 30 s révèle un autre problème

Le freeze de 30 s pendant le run sur KC est anormalement long. Possibles causes :
- Monte Carlo de l'optimiseur torique : taille échantillon par défaut 200 → temps × complexité topographique
- Boucle bloquante dans `cornealAstigmatismLab.analyze()` qui s'exécute à chaque charge Pentacam
- `parsePentacamCSV` qui valide les grilles 142×142 (validateElevationSurfaceGrid)

Pendant le freeze, le main thread JS est complètement bloqué. Si la boucle est en root cause, après le freeze l'état Plotly est potentiellement inconsistant → le bbox queryé après peut donner des valeurs incorrectes.

## 4. Code Round 35 actuellement en place

`src/ui/toricOptimizerTab.js`, fonction `_hemiPolarPixelOps` (lignes ~3243-3290) :

```js
function _hemiPolarPixelOps(plotlyDiv) {
    if (!plotlyDiv) return null;
    var s = _hemiState;
    var bboxOps = null;
    var path = plotlyDiv.querySelector('.polar .plotbg path')
            || plotlyDiv.querySelector('.polar .plot path')
            || plotlyDiv.querySelector('g.polar path');
    var divBox = plotlyDiv.getBoundingClientRect();
    if (path) {
      var bbox = path.getBoundingClientRect();
      if (bbox.width > 0 && bbox.height > 0) {
        var radius_px = bbox.width / 2;
        var pxPerD_bbox = radius_px / s.R_MAX_D;
        var cyFromTop = bbox.top + radius_px - divBox.top;
        var cyFromBottom = bbox.bottom - divBox.top;
        var impliedTick0_D = Math.max(0, (cyFromTop - cyFromBottom) / Math.max(1e-9, pxPerD_bbox));
        bboxOps = {
          cx_px:  bbox.left + radius_px - divBox.left,
          cy_px:  cyFromTop,
          pxPerD: pxPerD_bbox,
          width:  divBox.width,
          height: divBox.height,
          source: 'sector_path_full_circle_geometry',
          impliedTick0_D: impliedTick0_D
        };
        console.info('[hemi/geometry] using sector-path full-circle centre : cx='
                     + bboxOps.cx_px.toFixed(1) + ', cy=' + bboxOps.cy_px.toFixed(1)
                     + ', pxPerD=' + bboxOps.pxPerD.toFixed(2)
                     + (impliedTick0_D > 0.05 ? ', Plotly visible path starts near r≈' + impliedTick0_D.toFixed(2) + 'D' : ''));
      }
    }
    // (fallbacks Plotly _subplot / labels conservés ensuite, mais non utilisés
    //  si bboxOps est valide)
    if (bboxOps && Number.isFinite(bboxOps.cx_px) && Number.isFinite(bboxOps.cy_px)
        && Number.isFinite(bboxOps.pxPerD) && bboxOps.pxPerD > 0) {
      return bboxOps;
    }
    // ... fallback angular labels, etc.
}
```

## 5. Reproduction demandée

1. Décompresser le ZIP
2. `open -a "Google Chrome" index.html`
3. Charger l'exemple "Demo Eye 1" (cornée normale)
4. Cliquer Run Optimization → vérifier que la barre rouge démarre à r=0 (ligne du diamètre)
5. Charger le fichier joint `sample_data_ZANARELLI_OLIVIER_OS_27022024_083525_CUR.CSV` (cornée KC réelle)
6. Attendre la fin du freeze de 30 s
7. Cliquer Run Optimization
8. **Le bug doit réapparaître : barre terminant à r ≈ 1 D**

Pendant cette procédure, garder F12 ouvert et noter :
- À chaque Run, la ligne `[hemi/geometry] using sector-path full-circle centre : cx=..., cy=..., pxPerD=..., impliedTick0=...`
- Comparer les valeurs entre le premier et le second Run
- Si `cy` change drastiquement (>1 px), c'est la régression
- Si `cy` reste identique, c'est du cache

## 6. Questions à l'auditeur

1. **Reproduire l'enchaînement** : démo eye → KC eye → comparer les logs `[hemi/geometry]` entre les deux Run
2. **Inspecter le DOM avant chaque Run** : combien d'éléments `.polar .plotbg path` existent dans `#toricHeatmap` après `Plotly.purge` ? Y a-t-il des `<clipPath>` orphelins dans `<defs>` ?
3. **Profiling du freeze 30 s** : F12 → Performance → enregistrer pendant le chargement du KC.CSV → identifier la fonction qui bloque (parsePentacamCSV ? validateElevationSurfaceGrid ? CornealAstigmatismLab.analyze ?). Cette fonction laisse-t-elle Plotly dans un état incohérent ?
4. **Alternative finale** : faut-il maintenant abandonner Plotly polar et redessiner le demi-disque entièrement en SVG ? Le polar Plotly v2 sur sector half-disc a fait perdre 35+ rounds de patches successifs.

## 7. Suggestions de fix

### Fix A — Re-créer la div Plotly à chaque Run (workaround)

Au lieu de `Plotly.purge(hEl)` puis `Plotly.newPlot(hEl, ...)` sur la même div, créer une NOUVELLE div à chaque fois :

```js
hEl.innerHTML = '';
var freshDiv = document.createElement('div');
freshDiv.id = hEl.id;
hEl.parentNode.replaceChild(freshDiv, hEl);
Plotly.newPlot(freshDiv, ...);
```

Cela garantit qu'aucun state Plotly résiduel ne contamine le re-render.

### Fix B — Rendu SVG pur (recommandation long terme)

Abandonner `Plotly.newPlot` pour la carte polaire et tout dessiner en SVG :
- 1 `<rect>` par cellule du heatmap (73 × 60 = 4380 rects, performance OK)
- 1 `<path>` par gridline radial/angulaire
- 1 `<text>` par label
- L'overlay interactif est natif SVG

Avantage : contrôle total des coordonnées, fin du bug d'origine définitivement.
Coût : ~1 jour de refactor du rendu polaire.

## 8. Contenu du ZIP

```
AstigLab-v35-round35-applied-regression-sur-changement-cornee.zip
├── AUDIT_EXTERNE_ROUND35_REGRESSION_SUR_CHANGEMENT_CORNEE.md  (ce document)
├── AUDIT_EXTERNE_BUG_AXE_POLAIRE.md                            (audit Round 34 précédent)
├── AISTILAB_round35_polar_axis_origin_fix.patch                (patch externe appliqué)
├── AUDIT_RAPPORT_AISTILAB_R35_BUG_AXE_POLAIRE.md               (rapport externe)
├── README.md
├── index.html
├── launch_AstigLab.command
├── src/                                                         (avec Round 35 appliqué)
├── assets/ styles/ vendor/ tools/
├── _audit_reports/
├── _integration_dossiers/
└── sample_data_ZANARELLI_OLIVIER_OS_27022024_083525_CUR.CSV    (cas Pentacam KC réel)
```

## 9. Contact

gatinel@gmail.com
