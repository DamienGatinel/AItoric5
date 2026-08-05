# AItoric 4 — compatibilité modèle v1 « IOL-plane ray-bundle »

**Base : AItoric 3, intégralement conservé.** Tout ce qui existait dans AItoric 3
fonctionne à l'identique ; le nouveau modèle est une **option supplémentaire**.
Le chemin clinique legacy est **bit-identique** (vérifié, voir §4).

Lancement : `launch_aitoric4.command` (port **8770**, AItoric 3 reste sur 8769 —
les deux versions peuvent tourner en parallèle).

## 1. Ce qui a été ajouté

| élément | fichier | nature |
|---|---|---|
| Ray bundle physique + masque d'invalidité par rayon | `src/core/optics.js` | additif (`cfg.returnCorneaRayBundle`, off par défaut) |
| Atterrissage au plan IOL + vraie OPL | `src/core/optics.js` → `corneaIOLPlaneRayLanding()` | nouvelle fonction, exportée dans `api.js` |
| Transport du champ cornéen vers le plan IOL | `src/analysis/iolPlaneTransportPropagate.js` | nouveau module |
| Modèle figé (composition + focus physique) | `src/analysis/iolPlaneAstigPhysicalFocusV1.js` | nouveau module |
| Diagnostics de transport | `src/analysis/iolPlaneTransportDiagnostics.js` | nouveau module |
| Entrée shadow du Toric Optimizer | `src/analysis/toricOptimizer.js` | +108 lignes, additif |
| 3ᵉ option de propagation + bandeau | `index.html` | additif |
| Branche du modèle figé (PSF/TF/MTF au plan IOL) | `src/core/simulation.js` | nouvelle branche `iol_plane_raybundle` |
| Run shadow du Toric Optimizer | `src/ui/toricOptimizerTab.js` | additif, résultat séparé |
| Gates de validation | `tools_v1/` | nouveaux |

## 2. Comment l'utiliser

**Propagation cornée → IOL.** Dans les réglages, sélecteur *Propagation method* :
la nouvelle entrée **« IOL-plane ray-bundle — Research / validation »** calcule
PSF / through-focus / MTF sur le champ cornée+IOL combiné au plan IOL, avec une
seule politique de focus. Le bandeau devient ambre : c'est une option Research.

**Toric Optimizer.** Quand cette option est active (ou avec
`window.__AIOLSCI_TORIC_SHADOW = true` en console), chaque run lance en plus un
**calcul shadow** sur le champ transporté. Résultat consultable dans :

```js
APP.appState.toricLastShadowIOLPlane      // ou window.__AIOLSCI_TORIC_SHADOW_R268
```

Il contient `opticalModelVersion`, le `contract` (ELP physique + source,
neutralisations) et `result` (seed / best / sweep complet). **Il n'écrase jamais
la recommandation clinique**, qui reste celle du legacy.

## 3. Contrat physique (ce qui change vs legacy)

Legacy : cylindre cornéen → plan IOL par amplification paraxiale Q/beam (×1,37
sur le cas de référence). Modèle v1 : le champ cornéen est **réellement
transporté** par ray tracing double surface jusqu'au plan IOL, puis composé avec
l'implant **posé** (tilt / décentrement / rotation / ELP inchangés, simplement
ré-échantillonnés dans le repère monde du faisceau), et un **seul** retrait
piston/tilt/défocus est appliqué au champ combiné.

Sur la cornée de référence 7,6/8,0 à ELP 4,5 : legacy **3,111 D**, v1
**3,396 D**, Zemax **3,414–3,419 D**. Évalués sur le même champ physique, le
candidat v1 laisse **0,002 D** de cylindre résiduel contre **0,283 D** pour le
candidat legacy.

**Transport OU Q, jamais les deux.** Sur le chemin v1 : magnification ≡ 1,
K-plane off, restauration Z2 R159 off, ELP interne 0 mais **ELP physique
conservée et documentée**. Toute violation lève une exception (fail-closed).

**Garde FFT.** Le modèle v1 exige `gridN` ET `gridN × padFactor` puissances de 2
(la FFT est radix-2 ; une grille 129 corrompait silencieusement la PSF). Il
refuse explicitement de produire un résultat approché.

**Pas de fallback silencieux.** Si le transport échoue, le résultat est bloqué et
étiqueté ; le legacy n'est calculé que sur demande explicite
(`cfg.allowIOLPlaneTransportLegacyFallback = true`).

## 4. Validation

```bash
bash tools_v1/run_all_v1_gates.sh          # suite complète (~50 s)
node tools_v1/r266_v1_freeze_gates.js      # 19/19 — modèle figé + pose
node tools_v1/r267_post_integration_contract.js
node tools_v1/r268_toric_shadow_integration.js   # 25/25
node tools_v1/r269_toric_shadow_matrix.js        # 130/130
node tools_v1/legacy_parity_check.js <chemin>    # signature legacy
```

Résultats sur AItoric 4 :

- **R266** 19/19 · **R267** OK · **R268** 25/25 · **R269** 130/130 — valeurs
  identiques à celles d'AIOLsci figé (3,396 D @ 90°, résidu 0,002 D,
  Δ128↔256 : cyl 0,0017 D / axe 0° / MTF50 0,75 %).
- **Non-régression legacy** : `legacy_parity_check.js` donne une sortie
  **strictement identique** sur AItoric 3 et AItoric 4 (seed 3,1106121648 ;
  best 3,111 @ 90° ; magnification 1,3706016066 ; 1320 évaluations).
- **Tests AItoric** : 15/15 (AItoric 3 en avait 12/15 — trois tests obsolètes
  réparés, voir §5).
- **Kernels protégés inchangés** : `fft.js`, `psfMtf.js`, `fftConvolve.js`,
  `opticsPipeline.js` — hashes identiques à AItoric 3.

## 5. Tests obsolètes réparés (échecs préexistants d'AItoric 3)

1. `test_toricOptimizerTab_r60/r61` cherchaient `index_toricOptimizer_section.html`
   à la racine, fichier archivé depuis dans `_to_delete_by_claude/`. Le test lit
   désormais `index.html` (le markup réellement livré), avec repli sur le fragment.
2. `test_mtf_vs_freq_r71` exigeait `mtfVsFreqTab.js?v=R71` alors que le fichier a
   été révisé depuis (`v=R198`). L'invariant vérifié est maintenant la présence
   d'un cache-bust, pas une version figée.

Aucun des deux n'était un bug applicatif.

## 6. Domaine de validité du modèle v1

| usage | statut |
|---|---|
| cylindre et axe au plan IOL, dépendance ELP, sensibilité rotation | **confiance élevée** (validé Zemax ±0,02 D) |
| PSF / MTF autour de 3–3,5 mm | bonne concordance (≤ 1–3 % à ouverture appariée) |
| MTF absolue ≥ 5 mm, profondeur de champ absolue | **indicatif / Research** (résidu ×1,08–1,45 documenté) |
| kératocône, post-laser, EDOF/multifocales, SIA forte, tilt/décentrement forts | non validé |

Le legacy reste la source clinique. Le modèle v1 est une option Research
destinée à la validation et au cross-check torique.

## 7. Hashes AItoric 4

```
fft.js            8a524e7162534e44   protégé, identique à AItoric 3
psfMtf.js         a88251ac6c7ec159   protégé, identique
fftConvolve.js    e4742daa229f914a   protégé, identique
opticsPipeline.js bd6a41856a28d820   protégé, identique
optics.js                     db2888aff2c59c48   (+ ray bundle, + landing)
simulation.js                 63236957b3cd4e3d   (+ branche modèle figé)
toricOptimizer.js             13fcca8455a4002b   (+ entrée shadow)
toricOptimizerTab.js          ceb2858df3c05acf   (+ run shadow)
```
