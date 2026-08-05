# AstigLab — Audit pour synchronisation avec un autre script

**Auteur** : Pr Damien Gatinel · gatinel@gmail.com
**Date** : mai 2026
**Version** : AstigLab 4 — **Round 38 appliqué** (rendu polaire SVG natif + mode Lab `fast` + ELP Gatinel dynamique)
**Statut** : référence fonctionnelle stable, à utiliser pour synchroniser un autre script bogué

---

## 1. Objectif du document

Cet audit accompagne une archive complète d'AstigLab 4. Il est destiné à un travail
de **comparaison et synchronisation** avec un autre script (non joint ici) qui :

- comporte des **fonctionnalités supplémentaires** absentes d'AstigLab
- comporte des **bugs** qu'AstigLab a corrigés

L'objectif est donc une fusion :
- intégrer dans AstigLab les fonctionnalités utiles de l'autre script
- éviter de réintroduire les bugs déjà résolus ici

Le document fournit une cartographie exhaustive d'AstigLab pour faciliter la
diff structurelle module par module.

## 2. Architecture en une page

```
index.html
├── vendor/                            (Plotly v2.x, XLSX, autres libs CDN-bundled)
├── styles/                            (CSS application)
├── assets/                            (icônes, polices Sloan)
└── src/
    ├── core/                          (28 modules — physique / optique / maths)
    │   ├── api.js                     point d'entrée des fonctions optiques exposées
    │   ├── optics.js                  propagation cornée → OPD
    │   ├── opticsPipeline.js          pipeline complet (defocus, propagation Dai, …)
    │   ├── cornea.js                  modèles cornéens (biconique, etc.)
    │   ├── corneaHOA.js               extraction Zernike HOA
    │   ├── cornealAstigmatismLab.js   ★ multi-méthodes K (biconic/Fourier/Zernike)
    │   ├── simKFromElevation.js       SimK depuis grille d'élévation
    │   ├── toric.js                   modèle torique IOL
    │   ├── toricSynth.js              synthèse torique simple
    │   ├── toricSynthZernike.js       ★ synthèse torique au plan IOL (vectoriel)
    │   ├── gatinelELP.js              ★ prédicteur ELP 4 modèles
    │   ├── zernike.js                 polynômes Zernike (OSA convention)
    │   ├── zernikePropagationDaiTable1.js   propagation Dai 2009
    │   ├── zernikePropagationPipeline.js    pipeline cornée→IOL via Dai
    │   ├── psfMtf.js                  PSF + MTF
    │   ├── fft.js / fftConvolve.js    FFT 2D et convolutions
    │   ├── bench.js / iolPose.js      pose IOL, banc d'essai
    │   └── …
    ├── io/                            (10 parsers d'instruments)
    │   ├── pentacamParser.js          ★ Pentacam ELE/CUR/PAC/BFS + biometry header
    │   ├── ms39Parser.js              MS39 (CSO)
    │   ├── anterionParser.js          Anterion (Heidelberg)
    │   ├── opdscanParser.js           OPDScan (Nidek/Marco)
    │   ├── scansysParser.js           Scansys XLSX (Schwind)
    │   ├── corneaMapsParser.js        parsers de cartes (curvature/pachy)
    │   ├── implantParser.js           IOLs JSON/CSV/XLSX
    │   └── zemaxExport.js             export Zemax USR
    ├── analysis/                      (10 modules d'analyse fonctionnelle)
    │   ├── toricOptimizer.js          ★ moteur d'optimisation toric (Monte Carlo)
    │   ├── toricBenefit.js            bénéfice torique vs sphérique
    │   ├── hoaImpact.js               impact des HOA sur l'image
    │   ├── cornealWavefrontImpact.js  ★ 4 modes A/B/C/D différentiels
    │   ├── distanceRobustness.js      tolerance IOL pose
    │   ├── iolPositionDistance.js     position IOL → focus shift
    │   ├── opticalMetricsTab.js       métriques optiques (Strehl, MTFa, EE)
    │   ├── implantBench.js            comparaison multi-IOLs
    │   └── autoRotation.js            policy de rotation auto pour torique
    ├── ui/                            (interfaces utilisateur)
    │   ├── toricOptimizerTab.js       ★ onglet principal du Toric Optimizer (rendu polaire)
    │   ├── astigLabBoot.js            wiring AstigLab (badges, IOL pose, ELP)
    │   ├── internalTools.js           orchestration imports + commitCorneaImport
    │   ├── exampleEyesUI.js           UI démo eyes
    │   ├── calibrationTool.js         calibration outils
    │   ├── cornealWFImpactTab.js      onglet impact HOA
    │   ├── iqInspector.js             inspecteur de qualité image
    │   └── …
    ├── render/                        (rendu visuel : canvas, plots, fonts)
    ├── metrics/                       (métriques cliniques, multistim, etc.)
    ├── calibration/                   (calibration cross-rater)
    ├── data/                          (registry implants, démo, glossaire)
    └── tests/                         (nodeTests.js 4k lignes, self-tests, golden cases)
```

**Statistiques** :
- **107 modules JS**, **~74 000 lignes**
- Vendor libs : Plotly v2.x, SheetJS (XLSX), OpenType.js, lz-string
- 100 % vanilla JS, pas de framework (pas de React/Vue/Svelte)
- Pas de build : tout est servi tel quel via `<script>` dans `index.html`
- Pas de backend : tout tourne en local dans le navigateur (file://)

## 3. Modules critiques (★ ci-dessus)

Ces modules sont les plus importants pour la synchronisation. Si l'autre script
en a des versions différentes, il faut diff-er ligne à ligne.

| Module | Rôle | Lignes | Notes Round-37 |
|---|---|---|---|
| `core/optics.js` | Cornée → OPD raytracing | 690 | Fail-closed si validator manquant |
| `core/toricSynthZernike.js` | Synthèse torique IOL-plane | 718 | Convention OSA, R_iol_mm support |
| `core/cornealAstigmatismLab.js` | Multi-méthode K | 1050 | **Round 37 : mode `fast` par défaut** (skip biconic LM) |
| `core/gatinelELP.js` | Prédicteur ELP 4 modèles | 433 | Simple/Basic/Aware/Neural auto-select |
| `core/zernikePropagationPipeline.js` | Cornée→IOL via Dai 2009 | 643 | Ray-slope full Zemax-like |
| `io/pentacamParser.js` | Pentacam complet | 513 | **Round 33-36** : extraction ACD/WTW/AL `Chamber Height`, `Max. Diameter`, `AXL Axial Length` |
| `analysis/toricOptimizer.js` | Moteur d'optimisation | 2699 | Monte Carlo nominal + perturbed |
| `analysis/cornealWavefrontImpact.js` | 4 modes différentiels | 1309 | Round 28-29 audit-clean |
| `analysis/distanceRobustness.js` | Tolérance IOL pose | 1660 | Round 27 corneaOPDAtIOL |
| `ui/toricOptimizerTab.js` | Onglet principal + rendu polaire | 5024 | **Round 37 : rendu polaire SVG natif** (abandon de Plotly polar) |
| `ui/astigLabBoot.js` | Wiring AstigLab | 245 | Round 32 Gatinel ELP bridge |
| `ui/internalTools.js` | Orchestration imports | 3415 | Round 33b : direct push biometry |

## 4. Historique récent des fixes (Round 24-37)

À ne pas réintroduire en mergeant l'autre script.

| Round | Fichier(s) | Fix |
|---|---|---|
| R24 | core/toric.js, iolPositionDistance.js, distanceRobustness.js, toricOptimizerTab.js | Pipeline robustness |
| R25 | astigLabBoot.js | Simplification monkey-patch buildSynthetic |
| R26 | analysis/cornealWavefrontImpact.js + cornealWFImpactTab.js | 4 modes impact analysis |
| R27 | core/toric.js, cornealWavefrontImpact.js, distanceRobustness.js | iolSphere_D, RMS plane, corneaOPDAtIOL |
| R28 | cornealWavefrontImpact.js, toricOptimizerTab.js | Stale context blocking + MC table partagée + tilt params |
| R29 | cornealWavefrontImpact.js + cornealWFImpactTab.js | Mode D residual compensation diagnostics |
| R32 | gatinelELP.js + astigLabBoot.js + index.html biometry panel | Prédicteur ELP Gatinel intégré |
| R33 | pentacamParser.js + toricOptimizerTab.js (`bioMaps`) + internalTools.js | Extraction ACD/WTW/AL Pentacam `Chamber Height`, `Max. Diameter`, `AXL Axial Length` |
| R35 | toricOptimizerTab.js | Tentative formule géométrique cercle complet (échec partiel) |
| R36 | cornealAstigmatismLab.js + pentacamParser.js | Instrumentation timing + skip-flag KC |
| **R37** | cornealAstigmatismLab.js + pentacamParser.js + toricOptimizerTab.js | **Rendu polaire SVG natif** + mode Lab `fast` par défaut |
| **R38** | index.html + toricOptimizerTab.js + astigLabBoot.js + toricSynth.js | **ELP Gatinel DYNAMIQUE** : sélecteur `toricELPMode` (Gatinel auto / ACD+0.7 / Manual) + bridge live + fix P_iol_D + exports `getELPPredictor()`, `getELPManualValue()` |

## 5. API publique (window.*)

Ce que les modules exposent globalement, à matcher avec l'autre script :

| Symbole | Fichier | Rôle |
|---|---|---|
| `window.AstigLab` | astigLabBoot.js | Namespace global |
| `window.AstigLab.viz` | toricOptimizerTab.js | EHONC convolution + viz pipeline |
| `window.toricOptimizer` | toricOptimizer.js | `optimizeToricAsync` etc. |
| `window.toricOptimizerTab` | toricOptimizerTab.js | `init`, `_pullBiometryFromLoadedCornea` |
| `window.toricSynth` | toricSynth.js | Synthèse + ELP predictor registration |
| `window.toricSynthZernike` | toricSynthZernike.js | `synthesizeToricIOL_OPD`, `selfTest` |
| `window.gatinelELP` | gatinelELP.js | `predict`, `predictSimple/Basic/Aware/Neural`, `estimateLT` |
| `window.simKFromElevation` | simKFromElevation.js | `compute({front, ringRadius_mm})` |
| `window.zernikePropagationDai` | zernikePropagationDaiTable1.js | Dai 2009 table |
| `window.zernikePropagationPipeline` | zernikePropagationPipeline.js | Full pipeline |
| `window.buildSyntheticToricDescriptorFromCurrentCornea` | astigLabBoot.js | IOL pose wiring |
| `window.buildIOLPoseMatrix` | iolPose.js | Matrice pose |
| `window.extractPentacamBiometryFromText` | pentacamParser.js | Extracteur ACD/WTW/AL standalone |
| `window.scoreStatusHelpers` | divers | Helpers UI |
| `window.PlotlyLib` | astigLabBoot.js | Wrapper Plotly safe |

## 6. Contrats d'interface clés (à vérifier de l'autre côté)

### 6.1 Pentacam parser

Entrée : `parsePentacamCSV(text)` (texte CSV avec sections FRONT/BACK/BACK_REL_FRONT)

Sortie :
```js
{
  front:             { x, y, z, nx, ny, dzdx, dzdy, source: 'pentacam' },
  back:              { ... }  ou null,
  backRelFront:      { ... },
  pupilOffset:       { dx, dy } ou null,
  ACD_mm, WTW_mm, AL_mm, LT_mm,                 // si extraits du header
  K1_D, K2_D, K_flat_D, K_steep_D,
  K_mean_D, corneal_cyl_D, axis_deg,
  K1_axis_deg, K2_axis_deg, simK_steep_axis,
  pentacamLike_K1_D, pentacamLike_K2_D, …       // si Lab=full
  cornealAstigmatismAnalysis,                   // si Lab actif
  source: 'pentacam'
}
```

### 6.2 ELP predictor

Entrée :
```js
window.gatinelELP.predict({
  AL_mm, K_mean_D, ACD_mm, LT_mm, WTW_mm,
  CCT_um, A_const, P_iol_D
}, { model: 'auto' | 'simple' | 'basic' | 'aware' | 'neural' })
```

Sortie :
```js
{ E_mm, sigma_E_mm, model_id, confidence, source }
```

### 6.3 Toric optimizer

Entrée : `optimizeToricAsync({ corneaOPD, grid, cfg, R_iol_mm, biometry, ELP_mm, …})`

Sortie :
```js
{
  best:          { cyl_D, axis_deg, cost, … },
  ranked:        [ ... ],
  diagnostics:   { … },
  mcSamples:     [ ... ]
}
```

### 6.4 Rendu polaire (Round 37 — SVG natif)

Le demi-disque n'est plus rendu par Plotly. Géométrie déterministe :
```js
plotlyDiv._hemiNativeGeometry = {
  cx_px, cy_px, pxPerD,
  width, height,
  source: 'native_svg_renderer'
};
```

L'overlay (barre rouge + cible + ghost) lit ces valeurs directement. C'est la
SEULE source de vérité depuis Round 37.

## 7. Modes et flags localStorage

| Flag | Effet | Default |
|---|---|---|
| `astiglab_lab_mode` = `fast` \| `full` | Mode Corneal Astigmatism Lab | `fast` (skip biconic LM) |
| `astiglab_skip_lab` = `1` | Skip total du Lab | off |
| `astiglab_debug_polar` = `1` | Crosshair magenta sur l'origine | off |
| `astiglab_polar_cy_offset_px` | Override manuel cy (legacy R36b) | non utilisé en R37 |
| `astiglab_polar_cx_offset_px` | Override manuel cx (legacy R36b) | non utilisé en R37 |

## 8. Démarrage rapide pour comparer

### 8.1 Lancer AstigLab

```bash
open -a "Google Chrome" "/Users/damiengatinel/Documents/CODES VALIDES/AXISYMETRISATION WF/AstigLab 4/index.html"
```

Ou double-clic sur `launch_AstigLab.command`.

### 8.2 Comparer un fichier précis

```bash
diff -u other_script/src/io/pentacamParser.js \
        AstigLab/src/io/pentacamParser.js
```

### 8.3 Comparer un dossier entier

```bash
diff -rq other_script/src AstigLab/src | sort
```

### 8.4 Trouver les fonctions exportées qui manquent

```bash
grep -h "^[[:space:]]*window\." AstigLab/src/**/*.js | sort -u
grep -h "^[[:space:]]*window\." other_script/src/**/*.js | sort -u
diff <(...) <(...)
```

## 9. Recommandations de fusion

1. **Conserver la version AstigLab** des modules ★ (toricOptimizerTab, pentacamParser, cornealAstigmatismLab, …) — ils contiennent les fixes Round 24-37
2. **Importer depuis l'autre script** uniquement les fonctionnalités **additionnelles** (nouveaux modules, nouvelles métriques)
3. **Pour chaque module modifié des deux côtés**, faire un diff manuel et choisir patch par patch. Ne JAMAIS reprendre en bloc un module ★
4. Après fusion, lancer `tests/nodeTests.js` :
   ```bash
   cd src && node tests/nodeTests.js
   ```
5. Vérifier les exports `window.*` (cf. section 5) : un module manquant casse silencieusement l'app
6. Tester avec la cornée KC réelle `sample_data_ZANARELLI_OLIVIER_OS_..._CUR.CSV` (cas dur)

## 10. Bugs RÉSOLUS dans AstigLab (à ne pas réintroduire)

À surveiller dans l'autre script (potentielles régressions à corriger côté autre script via les patches d'AstigLab) :

- ❌ Origine polaire dérivant à r=1 D au lieu de r=0 D (10+ rounds — résolu Round 37 par SVG natif)
- ❌ Freeze 30s à l'import Pentacam KC (résolu Round 37 mode `fast`)
- ❌ ACD/WTW/AL non extraits du Pentacam (résolu Round 33 — patterns `Chamber Height` / `Max. Diameter` / `AXL Axial Length`)
- ❌ Page hang via 500 ms polling (résolu Round 34c — polling supprimé)
- ❌ Double propagation en mode C HOA Impact (résolu Round 28)
- ❌ stale context contamination cross-cornea (résolu Round 28)
- ❌ Run optimizer with stale toric synth context (résolu Round 27)
- ❌ Strip posterior frappait la mauvaise surface (résolu Round 26 fix #1)
- ❌ Anterior strip shiftait absolute back (résolu Round 26 fix #2)
- ❌ Wrong axis convention K1>K2 (résolu canonical K)

## 10bis. Synchronisation avec AIOLsci Toric Optimizer (Round 38)

Le retour d'audit externe Round 38 identifie l'autre script comme **AIOLsci Toric
Optimizer**. AstigLab v37/v38 reste la référence. Pour synchroniser AIOLsci :

### Modules à remplacer côté AIOLsci par les versions AstigLab

| Module AstigLab | Fichier AIOLsci équivalent | Pourquoi |
|---|---|---|
| `src/ui/toricOptimizerTab.js` | `src/ui/toricOptimizerTab.js` | Rendu polaire SVG natif Round 37 + ELP dynamique Round 38 |
| `src/analysis/toricOptimizer.js` | `src/analysis/toricOptimizer.js` | Moteur Monte Carlo stabilisé |
| `src/io/pentacamParser.js` | `src/io/pentacamParser.js` | Extraction ACD/WTW/AL (`Chamber Height`, `Max. Diameter`, `AXL`) |
| `src/core/toric.js` | `src/core/toric.js` | Convention canonique K1/K2, axes |
| `src/core/gatinelELP.js` | `src/core/gatinelELP.js` | Prédicteur 4 modèles |
| `src/core/toricSynth.js` | `src/core/toricSynth.js` | Exports `getELPPredictor` / `getELPManualValue` Round 38 |

### Wiring à appliquer côté AIOLsci

1. **Charger `src/core/gatinelELP.js` AVANT `astigLabBoot.js`** dans `index.html`
2. **Ajouter le panneau biométrie visible** dans `index.html` (AL, ACD, WTW, A-const, ELP mode, Manual ELP)
3. **Appliquer le snippet `AIOLSci_INTERNALTOOLS_PENTACAM_BIOMETRY_SNIPPET.js`** dans `internalTools.js` juste après la lecture du texte Pentacam et AVANT le commit cornée
4. **Reprendre le renderer SVG natif** d'AstigLab Round 37 (`plotlyDiv._hemiNativeGeometry` comme seule source de vérité)
5. **Reprendre l'overlay idempotent** (parents `.toric-hemi-stack` / `.toric-hemi-wrap` corrigés)

### Bugs AIOLsci à NE PAS reporter dans AstigLab

D'après l'audit externe :
- ❌ Rendu polaire/overlay non idempotent (créait des wrappers imbriqués au re-render)
- ❌ Import Pentacam pas poussé proprement vers la biométrie toric
- ❌ ELP Gatinel présent mais insuffisamment activable
- ❌ AIOLsci ZIP audité est incomplet (certains scripts référencés dans `index.html` manquent)

### Test de référence

Cornée Pentacam `02_Toric_OD_ELE.CSV` (utilisée par l'audit) doit donner :
- ACD = 2.87 mm
- WTW = 12.12 mm
- AL = 26.095 mm

Cornée `sample_data_ZANARELLI_OLIVIER_OS_..._CUR.CSV` (jointe) :
- ACD = 2.70 mm (libellé `Chamber Height`)
- WTW = 11.89 mm (libellé `Max. Diameter`)
- AL = 22.924 mm (libellé `AXL Axial Length`)

## 11. Contenu du ZIP joint

```
AstigLab-v37-pour-synchronisation.zip
├── AUDIT_SYNCHRO_ASTIGLAB.md                   (CE document)
├── _audit_reports/                             (rapports d'audits Round 20-29 par AstigLab)
├── AUDIT_EXTERNE_*.md                          (audits externes Round 34-36)
├── AUDIT_RAPPORT_AISTILAB_R*.md                (rapports externes Round 35, 37)
├── AISTILAB_round*.patch                       (patches externes appliqués)
├── README.md
├── index.html
├── launch_AstigLab.command
├── src/                                        (107 modules JS, Round 37 appliqué)
├── assets/ styles/ vendor/ tools/
├── _integration_dossiers/                      (intégrations AIOLSci)
└── sample_data_ZANARELLI_OLIVIER_OS_..._CUR.CSV  (cas Pentacam KC réel — test dur)
```

## 12. Contact

gatinel@gmail.com
