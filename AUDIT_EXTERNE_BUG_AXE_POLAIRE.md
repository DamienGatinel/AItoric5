# AstigLab — Audit externe demandé : bug récurrent de l'origine de l'axe polaire

**Auteur** : Pr Damien Gatinel · gatinel@gmail.com
**Date** : 18 mai 2026
**Version analysée** : AstigLab 4 (post-Round 34f)
**Statut** : bug bloquant, multiples tentatives de correction infructueuses, demande d'un avis externe

---

## 1. Contexte produit

AstigLab est une suite d'optimisation toriques d'IOL bâtie sur AIOLSci, accessible
en navigateur (Chrome) sans serveur. Elle prend en entrée :
- Une cornée (Pentacam ELE/CUR/PAC/BFS, MS39, Anterion, OPDScan, Scansys)
- Un ou plusieurs implants (.json/.xlsx/.csv)
- Des paramètres biométriques (AL, ACD, WTW, A-constante, ELP)

Et produit :
- Une cartographie demi-disque polaire (cylindre × axe) du coût optique
- L'optimum toric (cylindre D, axe °) au plan IOL
- Plusieurs analyses différentielles (impact HOA postérieurs, antérieurs, total, résiduel)
- Un prédicteur ELP basé sur Gatinel (4 modèles auto-sélectionnés)

## 2. Le bug, en une phrase

**Dans la carte polaire demi-disque ([0,180°] × [0, 7 D]), la barre rouge
représentant l'axe optimum se termine systématiquement à r ≈ 1 D au lieu
de r = 0 D (l'origine polaire, sur la ligne du diamètre).**

Le décalage est constant (~28 px sur un demi-disque de 200 px de rayon =
exactement 1/R_MAX = 1/7 du rayon).

## 3. Reproduction

1. Ouvrir `index.html` dans Chrome
2. Cliquer « Load Example Eye » (charge un Pentacam de démo)
3. Cliquer « Run Optimization » dans le panneau Toric Optimizer
4. La carte polaire s'affiche avec :
   - Le label "0 D" rendu au bas du demi-disque sur l'axe à 90°
   - Une barre rouge allant de l'optimum (en haut, ex. 132° à 6 D) vers le centre
   - **MAIS la barre se termine sur un petit cercle blanc qui flotte au-dessus du label "0 D"**, à la position "1 D" du gridline radial

Voir captures d'écran jointes dans `screenshots/`.

## 4. Code concerné

### 4.1 Fichier principal

`src/ui/toricOptimizerTab.js`, fonction `_hemiPolarPixelOps(plotlyDiv)` autour
des lignes 3185-3450.

### 4.2 Configuration Plotly polar (ligne ~3992)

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
      range: [0, R_MAX],   // R_MAX = 7
      autorange: false,
      tickvals: [0, 1, 2, 3, 4, 5, 6, 7],
      ticksuffix: ' D',
      angle: 90,
      tickangle: 90,
      gridcolor: 'rgba(15,52,96,0.45)',
      gridwidth: 1,
      layer: 'above traces',
      showticklabels: false   // labels rendus comme scatterpolar text traces
    }
  },
  margin: { t: 50, b: 60, l: 60, r: 100 }
};
```

### 4.3 Dessin de la barre rouge

Le SVG overlay positionné `position:absolute; top:0; left:0; width:100%;
height:100%` au-dessus du div Plotly trace la barre :

```js
'<line x1="' + s.cx_px + '" y1="' + s.cy_px + '" '   // origine polaire
+ 'x2="' + rimX + '" y2="' + rimY + '" '              // pointe à r=cyl_D, θ=axis_deg
+ 'stroke="#dc2626" stroke-width="3"/>'
```

Avec `cx_px, cy_px` calculés depuis le DOM Plotly.

## 5. Comportement Plotly observé

Pour un sector polar `[0, 180]` direction CCW rotation 0 (= demi-disque
ouvrant vers le HAUT, diamètre en bas) :

| Source de coordonnées | Valeur cy retournée | Erreur vs vérité terrain |
|---|---|---|
| `_fullLayout.polar._subplot.cy` | y à r=1 D | -28 px (trop haut) |
| `_fullLayout.polar._subplot.radialAxis.l2p(0)` | retourne `0` (offset relatif) | utilisable si combiné avec `cy` |
| `.polar .plotbg path` getBoundingClientRect().bottom | y à r=1 D | -28 px |
| Trace ancrage scatterpolar à (r=0, θ=90°) marker invisible | y à r=1 D | -28 px |
| Trace texte scatterpolar "0 D" à (r=0, θ=90°) | y à r≈0.5 D | -14 px (mieux mais imparfait) |
| Labels angulaires "0°"/"180°" getBoundingClientRect | y à r=0 + padding | +6 px (presque correct) |

**Hypothèse principale** : Plotly polar v2.x dessine la zone d'affichage
(plotbg) en partant de r=tick0_effectif où `tick0_effectif > 0`, malgré
`range: [0, R_MAX]` et `tickvals` qui inclut 0. Toutes les sources de
coordonnées DOM/API convergent vers cette base "tick0 effectif" qui n'est PAS r=0.

## 6. Tentatives de correction (toutes infructueuses)

Sur 9 itérations (Rounds 30, 31, 33, 34, 34b, 34c, 34d, 34e, 34f) :

1. **Round 30** : utiliser `_subplot.cy` (Plotly interne) → barre à 1 D
2. **Round 31** : calculer cy depuis bbox de `.plotbg path` → idem 1 D
3. **Round 33** : ajouter une trace scatterpolar à (r=0, θ=0°) avec un marqueur
   invisible, lire sa position rendue → idem 1 D (Plotly clamp r=0 vers tick0)
4. **Round 34** : 3 marqueurs aux 3 coins du demi-disque, triangulation → idem
5. **Round 34b** : utiliser l'API `radialAxis.l2p(0)` → renvoie 0 (relatif), donc
   `cy = sub.cy + l2p(0) = sub.cy + 0` → idem 1 D
6. **Round 34c** : médiane de 5 sources (api, bbox, subplot, ancre, labels) →
   pire (la médiane atterrit n'importe où quand les sources sont incohérentes)
7. **Round 34d** : revenir à labels angulaires "0°"/"180°" + correction -6 px
   pour le padding sous la ligne → presque correct mais variable
8. **Round 34e** : ajouter le label "0 D" dans la trace texte radiale et chercher
   sa position rendue → Plotly rend "0 D" décalé par rapport à r=0 (problème
   de clamp identique)
9. **Round 34f** : abandon

## 7. Pourquoi c'est étrange

D'un point de vue mathématique, pour un sector `[0, 180]` avec `range: [0, 7]`,
la position de r=0 devrait être triviale à calculer :
- `cy_origin = div.height - margin.bottom - title_offset = ...`
- ou simplement : la coordonnée y du segment horizontal entre les labels "0°"
  et "180°" au bas du demi-disque

Plotly ajoute apparemment un padding interne (`pad_inner` ?) qui décale r=0 vers
le haut de 1/R_MAX du rayon. Aucune option `radialaxis.tick0: 0` ou
`radialaxis.rangemode: 'tozero'` ou `radialaxis.constrain: 'range'` n'a corrigé.

## 8. Questions à l'auditeur externe

1. **Est-ce un bug connu de Plotly polar v2.x** sur les sectors non-full
   (différent de 360°) qui force tick0 > 0 ?
2. **Quelle est la formule exacte** pour calculer la position pixel de r=0
   d'un sector polar dans Plotly ? Existe-t-il un getter interne caché ?
3. **Alternative recommandée** : faut-il abandonner Plotly polar et redessiner
   le demi-disque en SVG pur (avec un heatmap manuel sur `<rect>` ou
   `<canvas>`) ?
4. **Mesure rapide** : poser un breakpoint dans `_hemiPolarPixelOps` après
   chargement, inspecter `plotlyDiv._fullLayout.polar._subplot` et identifier
   le champ qui contient le vrai cy_origin (r=0). Faire un PR avec la
   correction.

## 9. Contenu du ZIP

```
AstigLab-v34f-audit-externe.zip
├── AUDIT_EXTERNE_BUG_AXE_POLAIRE.md   (ce document)
├── README.md                          (doc utilisateur original)
├── index.html                         (point d'entrée)
├── launch_AstigLab.command            (script de lancement macOS)
├── src/                               (tout le code source)
│   ├── core/                          (10 modules : optique, toric, ELP...)
│   ├── io/                            (parsers Pentacam, MS39, Anterion...)
│   ├── ui/                            (toricOptimizerTab.js = fichier concerné)
│   ├── analysis/                      (cornealWavefrontImpact, ...)
│   ├── render/                        (canvas2d, plots, ...)
│   └── data/                          (registry implants, démo)
├── assets/                            (icônes, polices)
├── styles/                            (CSS)
├── vendor/                            (Plotly, XLSX, ...)
├── tools/                             (scripts utilitaires)
├── _audit_reports/                    (rapports d'audits précédents)
├── _integration_dossiers/             (intégrations AIOLSci)
└── sample_data/
    └── ZANARELLI_OLIVIER_OS_..._CUR.CSV  (cas Pentacam réel)
```

## 10. Comment investiguer rapidement

1. Décompresser le ZIP
2. Ouvrir `index.html` dans Chrome (drag-drop sur Chrome, ou
   `launch_AstigLab.command`)
3. Cliquer « Load Example Eye » puis « Run Optimization »
4. F12 → Sources → `src/ui/toricOptimizerTab.js`
5. Mettre un breakpoint sur la première ligne de `_hemiPolarPixelOps`
6. Inspecter `plotlyDiv._fullLayout.polar._subplot` dans la console
7. Comparer `sub.cy` avec la vraie position en pixels du segment du diamètre
   visible (utiliser l'outil "Inspecter l'élément" de Chrome sur le label "180°")

## 11. Contact

gatinel@gmail.com
