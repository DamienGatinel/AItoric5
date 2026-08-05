# AstigLab — Audit externe Round 36 : bug d'origine polaire PERSISTANT après 10+ rounds

**Auteur** : Pr Damien Gatinel · gatinel@gmail.com
**Date** : 19 mai 2026
**Statut** : DEMANDE D'AUDIT EXTERNE — bug bloquant non résolu après 10+ tentatives internes
**Version analysée** : AstigLab 4 (post-Round 36b)

---

## TL;DR pour l'auditeur

**Bug** : Dans la carte polaire demi-disque du Toric Optimizer (sector `[0,180°]`, range `[0, 7 D]`), la barre rouge représentant l'axe astigmatique optimum termine systématiquement à `r ≈ 1 D` au lieu de `r = 0 D` (la vraie origine, sur la ligne du diamètre du demi-disque).

**Tentatives infructueuses** : 10+ rounds de patches successifs (33, 34, 34b, 34c, 34d, 34e, 34f, 35, 36, 36b) — y compris un patch externe Round 35 utilisant une formule géométrique élégante du cercle complet sous-jacent.

**Demandes prioritaires** :
1. Reproduire le bug dans Chrome (3 minutes)
2. Inspecter le DOM Plotly polar pour identifier où le `.plotbg path` se termine réellement
3. Proposer un fix définitif OU recommander l'abandon de Plotly polar
4. Auditer également le freeze de 30s sur cornée KC (probablement `CornealAstigmatismLab.analyze`)

---

## 1. Contexte produit

AstigLab est un outil clinique d'optimisation toriques d'implants intraoculaires (IOL),
bâti sur AIOLSci. Il prend en entrée :
- Une cornée (Pentacam ELE/CUR/PAC/BFS, MS39, Anterion, OPDScan, Scansys)
- Un ou plusieurs implants (.json/.xlsx/.csv)
- Des paramètres biométriques (AL, ACD, WTW, A-constante, ELP)

Et produit :
- Une cartographie demi-disque polaire (cylindre × axe) du coût optique
- L'optimum toric (cylindre D, axe °) au plan IOL
- Plusieurs analyses différentielles (impact HOA postérieurs, antérieurs, total, résiduel)
- Un prédicteur ELP basé sur Gatinel (4 modèles auto-sélectionnés)

## 2. Le bug, en une phrase

Dans la carte polaire demi-disque ([0,180°] × [0, 7 D]), la barre rouge
représentant l'axe optimum se termine systématiquement à r ≈ 1 D au lieu
de r = 0 D. Le décalage est constant : ~1/7 du rayon (= 1 D quand R_MAX=7 D).

## 3. Reproduction

1. Décompresser le ZIP joint
2. Lancer Chrome sur `index.html` :
   ```bash
   open -a "Google Chrome" index.html
   ```
   (ou double-clic sur `launch_AstigLab.command` sous macOS)
3. Cliquer « Load Example Eye » → charge un Pentacam de démo
4. Cliquer « Run Optimization » dans le panneau Toric Optimizer
5. Observer la carte polaire :
   - L'optimum est marqué par un cercle noir avec étiquette `X.XX D`
   - L'axe optimum est marqué par un label rouge `Y°` à la périphérie
   - **Une barre rouge connecte l'optimum à l'origine — sauf qu'elle s'arrête à r ≈ 1 D au lieu de r = 0 D**

Captures jointes : `screenshot_round36_bug.png`

## 4. Historique exhaustif des tentatives (10+ rounds)

| Round | Approche | Code clé | Résultat |
|-------|----------|----------|----------|
| 30 | Utiliser `_subplot.cy` interne Plotly | `cy = ps.cy` | Barre à 1 D ❌ |
| 31 | Bbox du `.plotbg path` getBoundingClientRect | `cy = bbox.bottom` | Barre à 1 D ❌ |
| 33 | Trace d'ancrage scatterpolar à `(r=0,θ=0)` avec marqueur invisible | Lecture position rendue | Barre à 1 D ❌ (Plotly clamp r=0 vers tick0) |
| 34 | 3 marqueurs aux 3 coins du demi-disque + triangulation | `(r=0,θ=90), (R,0), (R,180)` | Barre à 1 D ❌ |
| 34b | API `radialAxis.l2p(0)` | `l2p(0) → 0` (relatif) | Inutile : ajoute 0 à un cy déjà faux |
| 34c | Médiane de 5 sources (api, bbox, subplot, ancre, labels) | `median(5 candidates)` | Pire : médiane atterrit n'importe où |
| 34d | Labels angulaires `"0°"/"180°"` + correction -6 px | `cy = mean(label_ys) - 6` | Presque correct mais variable |
| 34e | Label `"0 D"` dans trace texte radiale + lookup DOM | `labelDs.includes(0)` | Plotly rend "0 D" décalé aussi |
| 34f | Recherche `<text>0 D</text>` dans le DOM | `querySelectorAll('text')` | Même problème de décalage |
| **35** | **Formule géométrique externe : `cy = bbox.top + bbox.width/2`** | Reconstruction du cercle complet | **Échec sur cornées spécifiques (KC) ❌** |
| 36 | Instrumentation timing + skip-flag pour CornealAstigmatismLab | localStorage `astiglab_skip_lab` | Réduit freeze ✓ mais bug origine reste |
| 36b | Debug crosshair magenta + override manuel cx/cy via localStorage | `astiglab_polar_cy_offset_px` | Diagnostic en cours |

### Détail du patch Round 35 (le plus prometteur, qui ne résout pas tout)

L'audit externe précédent a identifié la formule :

```js
var radius_px = bbox.width / 2;
var cx_px = bbox.left + radius_px - divBox.left;
var cy_px = bbox.top  + radius_px - divBox.top;   // ← clé
var pxPerD = radius_px / R_MAX_D;
```

Logique : pour un sector `[0,180°]`, le vrai r=0 est le centre du cercle complet
sous-jacent. Plotly peut tronquer le path visible à `tick0_effectif > 0` (le
bbox.height rétrécit), MAIS :
- `bbox.width` reste = diamètre complet (les extrémités à θ=0° et θ=180° définissent ce diamètre)
- `bbox.top` reste = sommet du demi-disque (r=R_MAX à θ=90°)
- Donc `cy_centre = bbox.top + bbox.width/2` = sommet + 1 rayon = centre du cercle = r=0

**Cette formule a fonctionné sur la cornée de démo mais a échoué sur des cornées kératoconiques (KC) réelles.** Le log montre :

```
[hemi/geometry] cx=448.0, cy=449.1, pxPerD=55.43
| bbox top=61.0 bottom=449.0 h=388.0 w=776.0
```

→ `cy = top + radius_px = 61 + 388 = 449`. `bbox.height = 388`. `bbox.width/2 = 388`.
→ **height EST égale à width/2**, ce qui suggère que le demi-disque est rendu **entièrement** (sans clipping à tick0).
→ Pourtant la barre visible termine à r=1 D, donc le cy=449 calculé serait à r=1 D et non r=0 D.

**Question critique** : si bbox.height = bbox.width/2 (demi-disque visuellement complet), pourquoi la formule géométrique donne-t-elle une valeur de cy qui correspond visuellement à r=1 D et non r=0 D ?

Hypothèses possibles :
- A. Le `.plotbg path` Plotly ne couvre PAS la zone visible que l'utilisateur perçoit
- B. Le SVG overlay a un offset CSS (transform, padding, margin) qui décale les coordonnées
- C. Plotly applique un transform interne sur le polar group qui n'est pas répercuté dans les bbox
- D. Le `divBox` (référence pour la conversion viewport→div-relative) lui-même est mal défini

## 5. Outils de diagnostic intégrés (Round 36b)

Pour permettre une investigation rapide, j'ai ajouté trois outils activables via localStorage :

### 5.1 Debug crosshair magenta

```js
localStorage.setItem('astiglab_debug_polar', '1');
location.reload();
```

Affiche une **croix magenta** en pointillés à la position (cx, cy) calculée
par le code. L'auditeur peut mesurer visuellement le décalage entre la croix
et la vraie ligne du diamètre. Le label affiche aussi `cx=X cy=Y pxPerD=Z`.

### 5.2 Override manuel cy_px / cx_px

```js
localStorage.setItem('astiglab_polar_cy_offset_px', '28');  // pousse vers le bas
localStorage.setItem('astiglab_polar_cx_offset_px', '-5');  // pousse vers la gauche
location.reload();
```

Permet de corriger empiriquement la position. Une fois la valeur magique trouvée,
elle peut être intégrée en dur dans le code.

### 5.3 Skip CornealAstigmatismLab pour cornées KC

```js
localStorage.setItem('astiglab_skip_lab', '1');
location.reload();
```

Bypasse l'analyse multi-méthode des fits biconiques sur cornée kératocônique
(qui peut prendre 5-30s par cornée). Permet d'isoler le bug d'origine sans
le freeze parasite. **Sur ZANARELLI OS (KC) le temps de parse passe de 30s à 13ms.**

## 6. Le bug secondaire de freeze (Round 36)

**Symptôme** : Chargement d'une cornée Pentacam KC → page bloquée 30s.

**Diagnostic** : `CornealAstigmatismLab.analyze()` dans `src/core/cornealAstigmatismLab.js`
fait 12 fits (4 méthodes × 3 surfaces) en synchrone sur le main thread, dont des fits
biconiques (Levenberg-Marquardt) qui itèrent lentement sur topographies irrégulières.

**Status** : Mitigé via le flag `astiglab_skip_lab`, mais **architecturellement il faudrait
mettre cette analyse en Web Worker ou en async**.

## 7. Architecture du rendu polaire (pour l'auditeur)

Fichier : `src/ui/toricOptimizerTab.js`

### 7.1 Plotly polar layout (lignes ~3920-3990)

```js
var layout = {
  polar: {
    sector: [0, 180],
    angularaxis: {
      direction: 'counterclockwise',
      rotation: 0,
      tickmode: 'array',
      tickvals: [0, 30, 45, 60, 90, 120, 135, 150, 180],
      ticktext: ['0°','30°','45°','60°','90°','120°','135°','150°','180°'],
      gridcolor: 'rgba(15,52,96,0.30)',
      layer: 'above traces'
    },
    radialaxis: {
      range: [0, 7],
      autorange: false,
      tickvals: [0, 1, 2, 3, 4, 5, 6, 7],
      ticksuffix: ' D',
      angle: 90,
      tickangle: 90,
      gridcolor: 'rgba(15,52,96,0.45)',
      gridwidth: 1,
      layer: 'above traces',
      showticklabels: false   // labels rendus comme scatterpolar text
    }
  },
  margin: { t: 50, b: 60, l: 60, r: 100 }
};
```

### 7.2 Traces

- `meshTrace` : scatterpolar mode='markers', 73 × 60 = 4380 cellules avec colorscale
- `haloTrace` : scatterpolar mode='text', labels "1 D".."7 D" (halo blanc)
- `bodyTrace` : scatterpolar mode='text', labels "1 D".."7 D" (corps foncé)
- (Round 35 a SUPPRIMÉ : l'ancre invisible à r=0, et le label "0 D")

### 7.3 SVG overlay

Un `<svg>` est positionné `position:absolute; top:0; left:0; width:100%; height:100%`
par-dessus la div Plotly. Il contient :
- Un cercle blanc + label "0 D" à `(cx_px, cy_px)` — visuellement c'est ce que l'utilisateur voit comme "origine"
- La barre rouge de `(cx_px, cy_px)` à `(rim_x, rim_y)`
- Le marqueur de cible noir à la position `cyl_D × axis_deg`

C'est `cy_px` qui est calculé par `_hemiPolarPixelOps(plotlyDiv)`. Cette fonction
est le **cœur du bug**.

## 8. Code à auditer en priorité

### 8.1 `src/ui/toricOptimizerTab.js` lignes 3243-3330 : `_hemiPolarPixelOps`

Cherche `.polar .plotbg path` et calcule `cx_px, cy_px, pxPerD` selon la formule Round 35.
**C'est cette fonction qui retourne un cy_px placé à r=1 D au lieu de r=0 D.**

### 8.2 Hypothèses à valider par l'auditeur

1. **Le path Plotly est-il vraiment un demi-disque ?** Inspecter `getAttribute('d')` du path.
   Y a-t-il un `M`, un `A`, un `Z` ? Le path se ferme-t-il par la diamètre ou par
   une autre courbe ?
2. **Le `bbox` retourné correspond-il à la zone visible ?** Le path peut avoir un
   stroke-width qui élargit son bbox. Le path peut être à l'intérieur d'un `<g>`
   avec un `transform` qui change la position rendue.
3. **L'overlay SVG est-il vraiment au même référentiel que le polar ?** Le polar
   est dans une `<svg class="main-svg">` Plotly. L'overlay est dans une `<svg
   class="toric-hemi-overlay">` séparée. Les coordonnées doivent matcher mais
   c'est peut-être faux si l'une a un transform que l'autre n'a pas.
4. **`divBox = plotlyDiv.getBoundingClientRect()`** est-il le bon référentiel ?
   Le plotlyDiv est `#toricHeatmap` qui est l'enfant d'un `<div class="toric-hemi-stack">`.
   L'overlay est frère du plotlyDiv dans le stack.

## 9. Demandes précises à l'auditeur

### Tâche 1 — Reproduction et diagnostic (15-30 min)

1. Décompresser le ZIP
2. Lancer `index.html` dans Chrome
3. Charger Demo Eye → Run Optimization
4. Activer le crosshair : `localStorage.setItem('astiglab_debug_polar', '1'); location.reload();`
5. Re-charger Demo Eye → Run Optimization
6. **Prendre une screenshot avec la croix magenta visible**
7. Mesurer le décalage croix vs ligne du diamètre
8. Ouvrir F12 → Sources → mettre un breakpoint dans `_hemiPolarPixelOps` (ligne ~3243)
9. Inspecter dans la console :
   - `path.getAttribute('d')` → le SVG d attribute
   - `path.getBoundingClientRect()` → bbox brut
   - `plotlyDiv.getBoundingClientRect()` → divBox
   - `plotlyDiv._fullLayout.polar._subplot` → cx, cy, radius internes

### Tâche 2 — Proposer un fix (1-2 h)

Soit :
- **A. Patch ciblé** : ajuster `_hemiPolarPixelOps` pour utiliser la bonne référence DOM/API
- **B. Refactor SVG pur** : abandonner Plotly polar, redessiner tout le demi-disque en SVG natif (heatmap + axes + barre dans un seul SVG cohérent — ~1 jour de travail)

### Tâche 3 (bonus) — Audit du freeze

Profiler avec F12 → Performance, identifier la fonction qui bloque, proposer
Web Worker ou async pour `CornealAstigmatismLab.analyze`.

## 10. Contenu du ZIP

```
AstigLab-v36-audit-externe-bug-persistant.zip
├── AUDIT_EXTERNE_ROUND36_BUG_PERSISTANT.md         (ce document)
├── AUDIT_EXTERNE_ROUND35_REGRESSION_SUR_CHANGEMENT_CORNEE.md  (audit Round 35)
├── AUDIT_EXTERNE_BUG_AXE_POLAIRE.md                (audit Round 34 initial)
├── AUDIT_RAPPORT_AISTILAB_R35_BUG_AXE_POLAIRE.md   (rapport externe précédent)
├── AISTILAB_round35_polar_axis_origin_fix.patch    (patch externe appliqué)
├── README.md
├── index.html
├── launch_AstigLab.command
├── src/                                            (Round 36b appliqué)
│   ├── ui/toricOptimizerTab.js                     ★ fichier critique à auditer
│   ├── io/pentacamParser.js                        (avec instrumentation Round 36)
│   ├── core/cornealAstigmatismLab.js               (le freeze de 30s)
│   └── ...                                         (autres modules)
├── assets/ styles/ vendor/ tools/
├── _audit_reports/                                 (audits précédents R20-R29)
├── _integration_dossiers/
└── sample_data_ZANARELLI_OLIVIER_OS_27022024_083525_CUR.CSV   (KC réel pour reproduction)
```

## 11. Outils de la console F12 utiles pour l'auditeur

```js
// Activer crosshair de debug
localStorage.setItem('astiglab_debug_polar', '1'); location.reload();

// Override manuel (pour valider l'hypothèse de fix)
localStorage.setItem('astiglab_polar_cy_offset_px', '28'); location.reload();
localStorage.setItem('astiglab_polar_cx_offset_px', '-5'); location.reload();

// Skip CornealAstigmatismLab si freeze problématique
localStorage.setItem('astiglab_skip_lab', '1'); location.reload();

// Reset tous les overrides
['astiglab_debug_polar', 'astiglab_polar_cy_offset_px',
 'astiglab_polar_cx_offset_px', 'astiglab_skip_lab']
  .forEach(k => localStorage.removeItem(k));
location.reload();
```

## 12. Logs F12 attendus

Après `Run Optimization`, la console doit afficher :

```
[pentacamParser] biometry extracted from CSV header : ACD=3.60 mm, WTW=11.82 mm
[pentacamParser] parsePentacamCSV TOTAL : 14 ms
[toricOptimizerTab] biometry auto-filled from pentacam : ACD=3.60, WTW=11.82 mm.
[hemi/geometry] cx=448.0, cy=449.1, pxPerD=55.43 | bbox top=61.0 bottom=449.0 h=388.0 w=776.0
```

C'est ce dernier log `[hemi/geometry]` qui est critique. Il dit que :
- cx_px = 448.0 (centre horizontal)
- cy_px = 449.1 (origine verticale — bug ici)
- pxPerD = 55.43
- bbox top = 61, bottom = 449, height = 388, width = 776

Si on calcule : width/2 = 388, height = 388 → demi-disque visuellement complet
(pas de clipping). Pourtant la barre rouge termine à r=1 D visuellement.

**L'auditeur doit expliquer cette incohérence.**

## 13. Si l'audit confirme l'impossibilité de fix dans Plotly

**Recommandation** : abandonner Plotly polar pour cette carte et redessiner
le demi-disque entièrement en SVG natif. Estimation : 1 jour de travail.

Avantages :
- Contrôle total des coordonnées
- Fin du bug d'origine par construction
- Code maintenable (~300 lignes en moins)
- Pas de dépendance à un comportement Plotly opaque

Inconvénients :
- Réécriture du heatmap (4380 cellules en `<rect>` ou `<image>` via canvas)
- Perte du bouton « download as PNG » natif Plotly (remplaçable par export SVG)
- Pas de zoom natif (mais staticPlot:true le désactivait déjà)

## 14. Contact

gatinel@gmail.com

Note : cet audit a été demandé après que 10+ rounds internes (auteur + IA assistante)
n'ont pas pu résoudre ce bug récurrent. Le patch externe Round 35 avait l'air de
fonctionner sur la cornée de démo mais a échoué sur des cornées KC réelles, ce qui
suggère une dépendance subtile au DOM/state qui n'est pas reproductible sans investigation
directe dans le navigateur.
