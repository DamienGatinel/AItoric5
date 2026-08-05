# R279 — Synthèse et liste résiduelle pour la v1

Croisement de la checklist R279 (7 lots) avec **l'état réel du code** après les
patchs R266 → R276b. Objectif : ne lister que ce qui reste, avec le statut
vérifié dans les sources, sans redite.

---

## Partie A — Synthèse de ce que disent les données Zemax

### A.1 Le point majeur : trois grandeurs, trois plans

Les fichiers Arizona (sphérique + torique) et l'ancien jeu « IOL Plane »
décrivent **le même système optique** — PSF à vergence nulle identiques à
~10⁻⁸, hauteurs de pics MTF identiques à ≤0,9 % — mais sur un **axe de vergence
comprimé d'un facteur ≈ 1,35**.

Il faut donc séparer définitivement :

| grandeur | valeur cas 7,6/8,0 | usage |
|---|---|---|
| **cylindre physique au plan IOL** | **≈ 3,40 D** | Toric Optimizer, cran commercial, rotation |
| **séparation TF en vergence clinique** | ≈ 2,54 D | axe horizontal des courbes through-focus |
| **échelle spatiale rétinienne** | fAngular 16,8 mm | µm/pixel, c/mm ↔ c/deg, taille optotypes |

Mon rejeu R277 avait déjà obtenu cette réconciliation **par les empreintes
mesurées** (3,48 / 5,16 mm → facteurs 1,3456 / 1,3148), donnant un accord de
**0,7 % à 3 mm et 2,2 % à 4,5 mm**. L'analyse indépendante retrouve le même
facteur (1,355 / 1,348) par recalage des courbes sphériques — **deux méthodes
indépendantes, même conclusion**.

### A.2 Écarts app/Zemax à ce jour (R277, grid sag réel, ouvertures mesurées)

| grandeur | 3,48 mm | 5,16 mm |
|---|---|---|
| séparation astigmate | −1,6 / −1,5 / −1,4 % | −0,1 / +8,0* / +0,1 % |
| hauteurs MTF20/50/100 | −0,8 / −1,4 / −3,1 % | **+8,9 / +46,9 / +15,8 %** |
| étalement focal MTF20−MTF100 | 0,041 vs 0,058 D | 0,232 vs 0,295 D |

\* la valeur Zemax MTF50 à 4,5 mm (2,379) est elle-même aberrante vs ses 20/100
(2,594 / 2,553).

**Ce que la convention de vergence n'explique pas** : l'excès de hauteur MTF à
grande pupille. R277 a éliminé les deux derniers suspects (carte d'implant
désormais identique des deux côtés ; ouverture mesurée et non estimée). Il reste
l'écart architectural.

### A.3 Correction d'une affirmation antérieure

L'ancien « ±0,02 D vs Zemax » reposait sur l'extrapolation d'une courbe tronquée.
Il est **retiré** et remplacé par les écarts mesurés ci-dessus, mieux fondés.

---

## Partie B — État réel des 7 lots (vérifié dans les sources)

### Lot 1 — Contrat champ/pose · **fait à ~85 %**

| point | statut |
|---|---|
| pose résolue en amont, jamais réappliquée | ✅ R267b (`implantOPDFrame`, resampling monde) |
| `XWorld = XLocal + beamCenterWorld` | ✅ gaté (R267) |
| ELP physique ≠ distance interne optimizer | ✅ R267c |
| identité par résultat (`runId`, `poseId`, `eyeSideAtRun`) | ✅ R276b |
| empreinte/ELP/pose d'un ancien run réutilisées | ✅ impossible (R275/R276a) |
| **objet de contexte unique par run** | ⚠️ `createRunContext` existe dans `iolPlaneTransport.js` (scaffold R246) mais **n'est pas consommé** par le chemin v1 |
| **gate d'identité de pose legacy ↔ v1** | ❌ le gate R266-P prouve le passthrough byte-identique de l'OPD implant, **pas** l'égalité champ à champ (ELP/tilt/déc./rot./centre) |

**Résiduel L1** : (a) faire consommer `createRunContext` par la branche v1 ;
(b) écrire un gate comparant explicitement les six valeurs de pose entre les
deux chemins.

### Lot 2 — Focus et référence de vergence TF · **fait à ~50 %**

| point | statut |
|---|---|
| un seul retrait PTD sur cornée+IOL+torique | ✅ `natural_combined_field` (R266) |
| `refPupil` / `far_peak_alignment` hors physique | ✅ R267c |
| fermeture de vergence 1,000 ± 0,010 D | ✅ gaté |
| **`throughFocusVergenceReference`** | ❌ **absent** (grep : aucune occurrence) |
| **`S_defocus` par ABCD / différence finie** | ❌ absent |
| **libellé du plan de vergence sur les graphes** | ❌ absent |

**Résiduel L2** — c'est **le lot le plus important issu des données Zemax** :

1. deux paramètres indépendants : `toricPowerReference = 'iol_plane'` (figé) et
   `throughFocusVergenceReference ∈ {iol_plane, corneal_equivalent, spectacle_equivalent}` ;
2. `S_defocus` calculé **par œil**, une fois par (cornée, ELP, pupille, IOL,
   plan de référence), par différence finie symétrique ±0,25 D propagée avec le
   ray bundle déjà disponible — **jamais 1,35 codé en dur** ;
3. `L_phaseIOL = S_defocus × L_affichée`, conversion **avant** l'ajout de phase ;
4. axe des graphes et CSV **étiquetés** avec le plan et `S_defocus` ;
5. gates : symétrie ±δ, monotonie, fermeture 1,000 D dans les deux références,
   `S_defocus` retrouvé à ≤2 % sur le cas Arizona (≈1,35) **sans** l'y forcer.

### Lot 3 — Échelle rétinienne biométrique · **non fait**

`fAngular` = 16,8 mm en dur ; aucun `retinal_scale_model`.

**Résiduel L3** : module à deux modes (`fixed_reduced_eye_16p8_v1`,
`biometry_paraxial_chief_ray_v1`), n'affectant **que** µm/pixel, c/mm ↔ c/deg et
la taille des optotypes. Gate : changer AL modifie l'échelle spatiale et **ne
modifie ni l'OPD, ni le cylindre, ni l'axe** ; contrôle par la MTF analytique
d'une pupille circulaire limitée par la diffraction.

### Lot 4 — Carte IOL et puissance nominale · **fait à ~20 %**

`decomposeIOLMapNominal` (fit unique, base orthogonalisée S4/S6, re-fit par
pupille interdit) existe **uniquement dans le squelette v2**
(`iolPlaneFullfield.js`), pas dans le chemin v1. La réparation contrôlée du trou
central Clareon n'existe que dans le gate R266, pas dans un loader de production.

**Résiduel L4** : promouvoir la décomposition dans un loader v1 ; stocker
porteur nominal + résiduel + ouverture de fit + hash + convention de signe +
diamètre optique ; distinguer clipping physique / phase indisponible /
échantillon intérieur réparé / extrapolation interdite. Le grid sag Zemax fourni
(nd 1,49175571089) doit devenir la carte de référence : le blob vendorisé
actuel diffère de **1,2 % d'amplitude** (n_lens implicite 1,48991) — écart
mesuré en R277, non corrigé à ce jour.

### Lot 5 — Numérique et amplitude · **fait à ~70 %**

| point | statut |
|---|---|
| gardes radix-2 fail-closed | ✅ `assertFFTContract` |
| longueurs de tableaux = gridN² | ✅ |
| masque : 1 composante, 0 trou | ✅ `maskTopology` |
| OPD finie dans le masque | ✅ `preparePSFInput` |
| convergence 128/256 | ✅ gaté (Δcyl 0,0017 D · Δaxe 0° · ΔMTF50 0,75 %) |
| sweep auto-élargi, pas d'optimum en bord | ✅ (harnais R265b) |
| **couverture ≥ 99,5 % et p99 marche de phase < 0,5 onde/pixel au runtime** | ⚠️ mesurés dans les gates, **pas imposés** dans le chemin de production |
| **amplitude physique complète** (Jacobien × SCE × transmission × clipping) | ❌ v1 utilise une amplitude uniforme ; le Jacobien n'existe que dans le squelette v2 |

**Résiduel L5** : (a) porter les deux seuils dans `composeCombinedField` en
fail-closed ; (b) composer l'amplitude physique, avec ablation mesurée et
**jamais** de coefficient de calibration.

### Lot 6 — Toric Optimizer atomique · **fait à ~80 %**

| point | statut |
|---|---|
| même modèle seed/coarse/fine/replay/exports | ✅ un seul `optimizeToric` sur le champ transporté |
| mag = 1, inputScales = 1, K-plane off, Z2 off, Q diagnostic | ✅ imposé **et relu après coup** (exception sinon) |
| sphérique < 0,01 D · 7,6/8,0 ≈ 3,40 D | ✅ 0,0000 / 3,396 D |
| axes obliques, OD/OG, ELP, pupilles | ✅ R269 (306 cas) |
| **seed incluant l'IOL de base posée** | ⚠️ `_combineWavefronts` accepte `iolBaseOPD` mais le chemin shadow ne le fournit pas |
| **branchement UI production** | ❌ shadow seulement (voulu à ce stade) |
| **SIA forte : retrace au lieu de frozen-ray** | ❌ résiduel 0,32 D documenté |

**Résiduel L6** : (a) passer l'IOL de base posée au seed shadow ; (b) gate de
parité SIA frozen-ray vs retrace ; (c) branchement UI quand la validation
externe le permettra.

### Lot 7 — Sorties, unités, convolution · **fait à ~45 %**

| point | statut |
|---|---|
| trois grandeurs pupillaires + empreinte par résultat | ✅ R273→R276b |
| pas de fallback silencieux | ✅ R267c |
| version du modèle dans le résultat | ✅ `opticalModelVersion` |
| **provenance complète** (plan, pitch, taille FFT, λ, focus, vergence, échelle rétinienne) dans chaque export | ⚠️ partiel |
| **fréquence jamais un simple indice FFT** | ⚠️ `sampleMTFaxesXY` prend `dxRetMm`, mais l'axe n'est pas étiqueté dans tous les exports |
| **mode énergie physique vs normalisé pour la convolution** | ❌ absent (grep : aucune occurrence) |
| **énergie retenue dans le crop rapportée** | ❌ absent |
| **même PSF pour métriques et convolution** | ⚠️ à prouver par un gate |

**Résiduel L7** : bloc de provenance complet exporté ; deux modes de convolution
explicites avec énergie retenue ; gate d'identité PSF métriques ↔ convolution.

---

## Partie C — Liste résiduelle consolidée, ordonnée

### P0 — à faire avant tout usage professionnel élargi

| # | action | lot | gate d'acceptation |
|---|---|---|---|
| 1 | **Référence de vergence TF** + `S_defocus` patient-specific par différence finie ±0,25 D | L2 | fermeture 1,000 ± 0,010 D dans les deux références ; symétrie ±δ ; `S_defocus` ≈ 1,35 retrouvé sur Arizona sans forçage |
| 2 | **Étiquetage** du plan de vergence sur graphes, CSV et rapports | L2/L7 | aucun axe TF sans mention de plan |
| 3 | **Seuils runtime** couverture ≥ 99,5 % et p99 marche de phase < 0,5 onde/pixel, fail-closed | L5 | champ dégradé ⇒ refus explicite |
| 4 | **Contexte de run unique** consommé par la branche v1 (`createRunContext`) | L1 | un seul objet source pour pose/ELP/modèle |
| 5 | **Gate d'identité de pose legacy ↔ v1** (six valeurs) | L1 | égalité stricte |
| 6 | **Seed shadow incluant l'IOL de base posée** | L6 | seed inchangé si l'IOL de base est asymétrique nulle |

### P1 — qualité physique et interprétabilité

| # | action | lot | gate |
|---|---|---|---|
| 7 | **Loader IOL de production** : fit nominal unique, base orthogonalisée, provenance, clipping typé | L4 | porteur nominal invariant avec la pupille ; S4/S6 stables dans le résiduel |
| 8 | **Adopter le grid sag Zemax** comme carte Clareon de référence (écart 1,2 % documenté) | L4 | OPD identiques des deux côtés à ≤0,05 µm |
| 9 | **Amplitude physique** Jacobien × SCE × transmission × clipping, effet mesuré par ablation | L5 | ablation rapportée, aucun coefficient libre |
| 10 | **Provenance complète** dans tous les exports | L7 | tout export rejouable sans contexte externe |
| 11 | **Convolution** : modes énergie physique / normalisé, énergie de crop rapportée | L7 | même PSF que les métriques, prouvé par gate |

### P2 — personnalisation et validation élargie

| # | action | lot | gate |
|---|---|---|---|
| 12 | **Échelle rétinienne biométrique** (`biometry_paraxial_chief_ray_v1`) | L3 | AL modifie l'échelle spatiale, jamais l'OPD/cylindre/axe |
| 13 | **SIA forte** : retrace au lieu de frozen-ray | L6 | parité frozen-ray ↔ retrace sur petites modifications |
| 14 | **Branchement UI** du Toric Optimizer v1 (hors shadow) | L6 | après validation externe élargie |
| 15 | **Replay Huygens / exit-pupil** pour le meilleur candidat et les cas hors domaine | — | optionnel, hors boucle de sweep |

### Non résolu par ces lots — à traiter séparément

**L'excès de MTF à grande pupille (+9 à +47 %)** n'est expliqué par aucun des
lots ci-dessus. R277 a éliminé la carte d'implant et l'ouverture. Les pistes
restantes, par ordre de vraisemblance : (a) la sphère encore hybride du porteur
v1 ; (b) l'amplitude uniforme (lot 9) ; (c) la limite architecturale mono-plan.
Seul un export d'**OPD Zemax au plan pupillaire interne** permettrait de
trancher entre (a)/(b) et (c) — c'est la demande à formuler à Amy.

---

## Partie D — Interdits maintenus

Facteur par fréquence MTF · facteur TF fixe 1,35 · +9 % Atoric · Z40/Z60
empirique · re-fit nominal par pupille · longueur axiale modifiant le cylindre ·
transport **et** Q · fallback silencieux · métriques après alignement des pics ·
modification des kernels FFT pour masquer un défaut du champ.

## Partie E — Nom de version

L'identifiant honnête proposé par l'auditeur est adopté pour la suite :

```
iol_plane_raybundle_astig_carrier_legacy_sphere_physical_focus_v1
```

Il sera appliqué lors du lot P0-1 (contexte de run unique), pour éviter une
migration de chaîne isolée sans changement de comportement.
