# AUDIT — le calcul v1 « IOL-plane ray-bundle », étape par étape

**Modèle audité** : `iol_plane_raybundle_astig_physical_focus_v1`
**Contrat de champ** : `R267_target_world_pose_aligned_v1`
**Politique de focus** : `natural_combined_field`
**Statut** : *Research / shadow*. Le défaut clinique (`legacy_q_cornea_plane_v1`) est inchangé et reste la source clinique.

Ce document décrit **ce que le code fait réellement**, dans l'ordre où il le fait,
avec pour chaque étape : l'équation, la fonction de production appelée, son
emplacement exact, les conventions de repère, les gardes *fail-closed*, et les
valeurs numériques mesurées sur cinq cas rejouables.

Il ne s'agit pas d'un résumé d'intention : chaque nombre cité ici est produit par
`tools/r280_v1_full_trace.js`, dont les sorties complètes sont jointes.

---

## 0. Comment rejouer (5 minutes, Node ≥ 18, aucune dépendance)

```bash
cd <racine AIOLsci>
node tools/r280_v1_full_trace.js                          # cas toric_ref
node tools/r280_v1_full_trace.js --case sph_3.49
node tools/r280_v1_full_trace.js --case toric_5.24 --json /tmp/t.json
bash tools/run_all_transport_gates.sh                     # 13 suites de gates
```

Cas disponibles : `sph_3.49`, `sph_5.24`, `toric_3.49`, `toric_5.24`, `toric_ref`.

Les traces déjà produites sont dans `traces/` (texte + JSON).
Les sorties de gates sont dans `gates_output/`.

---

## 1. Vue d'ensemble

```
  UI : sélecteur « Propagation method » = iol_plane_raybundle
        │  index.html:203
        ▼
  simulation.js : simulateResidualCase()
        │  branche v1 : src/core/simulation.js:1625-1725
        │
        ├─ S1  buildPupilGrid(pupille, gridN)                optics.js:53
        │        → X, Y (mm, repère LOCAL centré pupille), mask (disque)
        │
        ├─ S2  corneaRaytraceOPL(grid, elevation, cfg)       optics.js:410
        │        → opl_um   ⇒  corneaOPD = −opl_um   (convention W = −OPL)
        │
        ├─ S3  corneaIOLPlaneRayLanding(grid, cfg, ELP)      optics.js:603
        │        → Xt, Yt (atterrissages, repère MONDE vertex)
        │          opl    (vrai OPL AU PLAN IOL, W = −OPL)
        │          cornealBaseOPD, beamCenterWorld_mm, valid
        │
        ├─ S4  sampleImplant(IOL, X, Y, N, +1, 1, pose)      optics.js:926
        │        → implantOPD  ⟵ la POSE (tilt/décentrement/rotation) est
        │                         appliquée ICI, en amont, une seule fois
        │
        └─ S5/S6  composeCombinedField({...})                iolPlaneAstigPhysicalFocusV1.js:189
                   │
                   ├─ S5  propagateCorneaOPD_raybundle()     iolPlaneTransportPropagate.js:84
                   │        → OPD transportée au plan IOL
                   │
                   ├─ S6a  W = OPD_transportée + implantOPD_réaligné (+ toricOPD)
                   ├─ S6b  UN SEUL retrait piston/tilt/défocus sur W        (fitPTD)
                   ├─ S6c  gardes fail-closed : topologie du masque, support
                   └─      → field { W_um, mask, XLocal/YLocal, XWorld/YWorld, … }
                            │
  simulation.js:1890  residual = field.W_um   (jamais re-focalisé)
                            │
        ┌───────────────────┼────────────────────────┐
        ▼                   ▼                        ▼
  S8 applyVergence()   S9 psfFromWavefront()    S10 footprintFromLandings()
     (through-focus)      mtfFromPsf()               → result.pupilGeometry
                          NOYAUX PROTÉGÉS
```

**Point structurant** : le transport est le **seul** changement de plan. La
magnification paraxiale Q n'est jamais appliquée sur ce chemin (contrat
d'exclusivité « transport OU Q, jamais les deux »).

---

## 2. S1 — Grille pupillaire

**Fonction** : `buildPupilGrid(pupilDiam, gridN, apertureOffset)` — `src/core/optics.js:53`

Grille cartésienne régulière `gridN × gridN` couvrant `[−D/2, +D/2]²`, masque =
disque de rayon `D/2`.

| grandeur | toric_ref (D = 5,00 mm, gridN = 128) |
|---|---|
| nœuds totaux | 16 384 |
| nœuds dans le masque | 12 644 (77,17 %) |
| pas | 0,039370 mm |
| étendue | x ∈ [−2,5000 ; +2,5000] mm |

**Le pas est conservé par le transport** (`keepInputGrid: true`). C'est lui qui
fixe l'échelle de fréquence de la MTF : le faisceau comprimé s'inscrit *à
l'intérieur* de la même grille, il ne la redimensionne pas.

**Sémantique du diamètre** : c'est la **pupille d'entrée équivalente au plan
cornéen**, pas l'ouverture anatomique de l'iris. Voir §9.

---

## 3. S2 — Front d'onde cornéen

**Fonction** : `corneaRaytraceOPL(grid, elevation, cfg)` — `src/core/optics.js:410`

Vrai lancer de rayons à **deux dioptres** (face antérieure puis postérieure),
indices `n_air = 1`, `n_cornée = 1,376`, `n_aq = 1,336`.

```
corneaOPD[i] = −opl_um[i]        (convention clinique W = −OPL, en µm)
```

| grandeur | toric_ref |
|---|---|
| n valides | 12 644 / 12 644, 0 NaN |
| min / max | 0,0000 / 129,6699 µm |
| PtV | 129,6699 µm |

> La convention `W = −OPL` est **vérifiée** en aval par corrélation (§4, garde G5),
> pas seulement documentée.

---

## 4. S3 — Atterrissage des rayons au plan IOL

**Fonction** : `corneaIOLPlaneRayLanding(grid, cfg, d_mm)` — `src/core/optics.js:603`

Pour chaque rayon sorti de la cornée en `(x₂, y₂, z₂)` avec la direction unitaire
aqueuse `(tₓ, t_y, t_z)`, le paramètre de propagation jusqu'au plan `z = d` est

```
t = (d − z₂) / t_z                      (t < 0  ⇒ rejet : trajet arrière)
x_t = x₂ + t·tₓ ,  y_t = y₂ + t·t_y
OPL = 1000 · ( pathToPosterior + n_aq · t·‖t‖ )      [µm]
W_iol = −OPL
```

Code exact — `optics.js:640-661` :

```js
var t = (d - b.z2[i]) / b.tAqz[i];
if (!Number.isFinite(t) || t < 0) { nRejectedBackward++; … continue; }
var xt = b.x2[i] + t * b.tAqx[i];
var yt = b.y2[i] + t * b.tAqy[i];
…
var dirLen = Math.sqrt(b.tAqx[i]*b.tAqx[i] + b.tAqy[i]*b.tAqy[i] + b.tAqz[i]*b.tAqz[i]);
var seg = t * dirLen;
opl[i] = 1000 * (b.pathToPosterior[i] + nAq * seg);
```

| grandeur | toric_ref (ELP 4,50 mm) |
|---|---|
| rayons valides | 12 644 — couverture **100,00 %** du masque |
| rejets clampés / arrière | 0 / 0 |
| centre du faisceau (monde) | (−0,00000 ; −0,00000) mm |
| emprise des atterrissages | ΔX = 4,2385 mm · ΔY = 4,2754 mm |
| OPL au plan IOL | −6033,94 … −5915,70 µm, PtV = 118,24 µm |

**Ce que produit S3 et qui est essentiel** : `opl` est le **vrai chemin optique au
plan IOL**, pas le front d'onde cornéen re-projeté. C'est de lui que le modèle
extrait l'astigmatisme amplifié (§5).

**Garde G4** : `d` doit être fini, `> 0`, `≤ 20 mm`. Aucune valeur par défaut
anonyme (le « 4,5 mm » historique a été supprimé en R267a).

---

## 5. S4 — OPD de l'implant posé

**Fonction** : `sampleImplant(implant, X, Y, N, sign, scale, pose, options)` — `src/core/optics.js:926`

Appelée **en amont** du modèle figé, avec la pose faisant autorité
(`PhysicalIOLPose` : décentrement, rotation, tilt).

| grandeur | toric_ref, pose = dec (0,20 ; −0,15) mm, rot 7°, tilt (3 ; −2)° |
|---|---|
| OPD implant | −53,04 … +18,21 µm, PtV = 71,25 µm |
| effet mesuré de la pose | **12 644 échantillons modifiés**, \|Δ\|max = **11,69 µm** |

Ce dernier chiffre est la **preuve exécutable** que la pose est active et non
neutralisée : la même trace échantillonne l'implant avec et sans pose et compare.

**Contrat de préservation de la pose** — `iolPlaneAstigPhysicalFocusV1.js:220-223` :

```js
// 2. combine cornea@IOL + posed implant (+ toric) BEFORE any focus
//    (auditor rule 3). implantOPD is consumed as-is: tilt / decentration /
//    rotation / centres were applied upstream by sampleImplant with the
//    authoritative pose. This module must not touch them.
```

Le modèle figé ne contient **aucune** rotation, translation ou inclinaison de
l'implant. Il ne fait qu'un **rééchantillonnage de repère** (§8).

---

## 6. S5 — Transport au plan IOL

**Fonction** : `propagateCorneaOPD_raybundle(corneaOPD, grid, ELP_mm, opts)` — `src/analysis/iolPlaneTransportPropagate.js:84`

### 6.1 Le problème résolu

Porter directement l'OPD cornéenne brute à travers un *splat* bilinéaire vers un
faisceau comprimé de 12 % détruit la phase : des échantillons dont la phase
diffère de ≫ 0,5 onde tombent dans la même cellule cible. Mesuré : **50–73 %** des
pas adjacents dépassaient 0,5 onde/pixel à 3–4 mm.

### 6.2 La solution : séparation porteuse / résidu

1. **Ajuster une porteuse quadratique** dans le repère SOURCE (cornéen) :
   `W ≈ c₀ + cₓx + c_yy + cₓₓx² + c_yyy² + cₓ_yxy` → défocus sphérique `S_src`
2. **Ajuster la même forme dans le repère CIBLE** (atterrissages), **sur le vrai
   OPL au plan IOL** → astigmatisme amplifié `A_tgt`
3. **Reconstruire** la porteuse : *défocus + tilt + piston de la SOURCE*,
   *astigmatisme de la CIBLE*

```js
var _Ssrc = 0.5 * (_cS[3] + _cS[4]);      // défocus sphérique (source)
var _AxT  = 0.5 * (_cT[3] - _cT[4]);      // astig 0/90 amplifié (cible)
var _AxyT = _cT[5];                        // astig oblique amplifié (cible)
var _cxxMix = _Ssrc + _AxT, _cyyMix = _Ssrc - _AxT, _cxyMix = _AxyT;
```
*(`iolPlaneTransportPropagate.js:228-231`)*

4. **Ne « splatter » que le résidu HOA lisse** `r = OPL_cible − Q_cible` — gradients
   doux, donc sûr
5. **Recomposer** : `OPD(grille) = Q(grille) + r_splat(grille)`

### 6.3 Pourquoi le défocus vient de la SOURCE et l'astigmatisme de la CIBLE

Ajuster le défocus dans le repère comprimé l'amplifie de ~1/m², ce qui déplace le
meilleur foyer de plusieurs dioptries hors de la plage balayée — la PSF reste un
gros disque flou dans toutes les colonnes. La cible clinique est **le cylindre**,
pas la sphère. Le défocus reste donc *legacy-consistent*.

> **Cette hybridation est la limite physique connue de la v1.** Elle est
> explicitement nommée dans la version du transport :
> `iol_plane_raybundle_astig_carrier_legacy_sphere_v1`.

### 6.4 Mesures

| | sph_3.49 | sph_5.24 | toric_3.49 | toric_5.24 | toric_ref |
|---|---|---|---|---|---|
| compression du faisceau | 12,57 % | 12,11 % | 12,11 % | 11,58 % | 12,11 % |
| `S_src` (µm/mm²) | 20,1066 | 20,2803 | 20,1207 | 20,2953 | 20,2672 |
| `A_src` (µm/mm²) | −4,1·10⁻¹³ | −9,1·10⁻¹³ | 0,5686 | 0,5817 | 0,5795 |
| `A_tgt` (µm/mm²) | 3,3·10⁻¹¹ | −1,3·10⁻¹² | 0,8445 | 0,8536 | 0,8585 |
| **amplification `A_tgt/A_src`** | n/a¹ | n/a¹ | **1,4852** | **1,4674** | **1,4813** |
| corrélation de signe entrée/base | 1,000000 | 1,000000 | 1,000000 | 1,000000 | 1,000000 |
| masque transporté | 1 composante, 0 trou | idem | idem | idem | idem |
| pas de phase, résidu HOA seul (p99) | — | — | 0,0391 | — | 0,0613 |

¹ Sur cornée sphérique, `A_src` et `A_tgt` sont à 10⁻¹²–10⁻¹¹ µm/mm², c'est-à-dire
**le bruit numérique du solveur**. Le rapport est alors du bruit divisé par du
bruit : −81,03 pour `sph_3.49`, 1,4784 pour `sph_5.24` — cette dernière valeur
ressemble par pure coïncidence à l'amplification réelle. Voir §11, défaut D1.
La grandeur physiquement significative est que l'astigmatisme reste **nul** dans
les deux repères sur cornée sphérique, ce qui est le cas.

**Le facteur ≈ 1,48 est un résultat, pas un paramètre.** Il n'apparaît nulle part
dans le code : il émerge de la géométrie du faisceau réel.

---

## 7. S6 — Composition et focus unique

**Fonction** : `composeCombinedField(opts)` — `src/analysis/iolPlaneAstigPhysicalFocusV1.js:189`

### 7.1 Ordre imposé

```
W = OPD_transportée  +  implantOPD_réaligné  [+ toricOPD_réaligné]
                    ↓
        UN SEUL ajustement piston/tilt/défocus, sur le champ COMBINÉ
                    ↓
        W_um = W − (piston + tiltX·x + tiltY·y + défocus·(x²+y²))
```

Code — `iolPlaneAstigPhysicalFocusV1.js:259-266` :

```js
var ptd = fitPTD(W, M, grid.X, grid.Y);
if (!ptd) return { ok: false, reason: 'focus_fit_singular' };
var Wref = new Float64Array(N);
for (var k2 = 0; k2 < N; k2++) {
  if (!M[k2]) { Wref[k2] = NaN; continue; }
  var x = grid.X[k2], y = grid.Y[k2];
  Wref[k2] = W[k2] - (ptd.piston + ptd.tiltX * x + ptd.tiltY * y + ptd.defocus * (x * x + y * y));
}
```

`fitPTD` **délègue au noyau de production** `fitPistonTiltDefocus`
(`optics.js:1057`) quand il est chargé, et ne retombe sur son implémentation
locale que s'il est absent. La trace confirme :
`source de l'ajustement = production_fitPistonTiltDefocus`.

### 7.2 Ce que la politique `natural_combined_field` interdit

- pas d'héritage de `refPupil`
- pas de `far_peak_alignment`
- pas de recentrage d'affichage dans la physique

```js
naturalFocus: {
  defocusVergence_D: ptd.defocusVergence_D, …
  note: 'Display alignment (peaks to 0 D) must be a graphic translation applied '
      + 'AFTER this field; it never modifies W_um.'
}
```

### 7.3 Mesures

| | sph_3.49 | toric_3.49 | toric_ref |
|---|---|---|---|
| support combiné | 9 628 | 9 640 | 9 664 |
| topologie du masque | 1 comp., 0 trou | 1 comp., 0 trou | 1 comp., 0 trou |
| défocus BRUT avant retrait | 59,981 D | 59,987 D | 59,874 D |
| W résiduel RMS | 0,0478 µm | 0,7853 µm | 1,6434 µm |
| W résiduel PtV | 0,3042 µm | 3,8645 µm | 8,2099 µm |
| **pas de phase du champ final, p99** | 0,0500 | 0,1455 | **0,3183** |

Le défocus brut ≈ 60 D est la **courbure physique du faisceau au plan IOL** (il
converge vers la rétine à ~17 mm dans l'humeur aqueuse). Il est retiré **une
fois**, ce qui laisse un champ dont le défocus résiduel est nul à 10⁻¹⁴ D près.

Le pas de phase du champ **effectivement remis à la FFT** reste sous le critère de
Nyquist (< 0,5 onde/pixel) dans les cinq cas — c'est cette grandeur, et non celle
de la porteuse, qui gouverne la validité de l'échantillonnage.

---

## 8. Les trois repères — et pourquoi ils ne doivent pas être confondus

| repère | contenu | usage |
|---|---|---|
| `XLocal / YLocal` | grille pupillaire centrée sur le faisceau, mm | **FFT / PSF / MTF / vergence** |
| `XWorld / YWorld` | `XLocal + centre_faisceau_monde`, repère anatomique vertex | **échantillonnage de l'implant** |
| `axisFrame: raw_grid_world_vertex_centred` | repère brut du topographe, non miroité | conversion clinique OD/OS **différée** |

Le réalignement de l'OPD posé se fait par **interpolation bilinéaire pure** —
aucune pose n'est réappliquée :

```js
function _alignPosedOPDToTargetWorld(values, frame, grid, XWorldTarget, YWorldTarget, n) {
  if (frame === 'target_world_grid') return { ok:true, values:values, resampled:false };
  if (frame !== 'source_world_grid') return { ok:false, reason:'explicit_posed_opd_frame_required' };
  …
  for (var i=0;i<out.length;i++) out[i]=_sampleWorld(values,meta,XWorldTarget[i],YWorldTarget[i]);
```
*(`iolPlaneAstigPhysicalFocusV1.js:132-144`)*

Le repère du champ d'entrée doit être **déclaré explicitement** ; un repère absent
est un refus, pas une supposition.

---

## 9. S10 — Les trois grandeurs pupillaires

**Module** : `src/core/pupilGeometry.js` — calcul pur, partagé mot pour mot entre AIOLsci, AItoric et AIOLab.

| # | grandeur | définition | méthode |
|---|---|---|---|
| 1 | **pupille d'entrée équivalente au plan cornéen** | l'ouverture que le modèle consomme (`buildPupilGrid`) | valeur d'entrée |
| 2 | **ouverture anatomique de l'iris** | ouverture physique dans le plan irien | `D_anat = D_entrée · µ(d_iris)`, `µ(d) = 1 − d[m]·K[D]/n_aq` |
| 3 | **empreinte du faisceau au plan IOL** | section réelle du faisceau réfracté là où siège l'implant | ellipse des moments d'ordre 2 sur les **vrais** atterrissages |

L'empreinte est calculée par `footprintFromLandings` (`pupilGeometry.js:100`) :
covariance des atterrissages → valeurs propres → convention D4σ. Ce choix est
**invariant par rotation**, contrairement à `max(X) − min(X)`.

### Confrontation aux mesures Zemax

| pupille cornéenne | empreinte Zemax mesurée | **empreinte v1 (trace)** | écart |
|---|---|---|---|
| 3,49 mm | 3,00 mm | **3,0065 mm** | **+0,22 %** |
| 5,24 mm | 4,50 mm | **4,5332 mm** | **+0,74 %** |

Contrôle paraxial indépendant : écart 0,46 % et 0,89 % respectivement.
Ellipticité mesurée : 1,0000 (sphérique) / 1,0089–1,0093 (torique).

C'est la confirmation la plus directe du pack : **la géométrie du faisceau produite
par le lancer de rayons v1 reproduit la mesure Zemax à moins de 1 %**, sans
aucun ajustement.

### Discipline de sémantique de source

Une valeur importée n'est convertie que si sa sémantique est **déclarée**. Un
appareil non déclaré reste `unknown` et la conversion anatomique est **désactivée**,
avec avertissement — jamais devinée depuis le nom de l'appareil.

### Identité du run

Le `pupilGeometry` attaché à chaque résultat porte `eyeSideAtRun`, `poseId`,
`runId`, `sourcePupilDiameter_mm`, `physicalELP_mm`. Si la latéralité du run est
inconnue, l'axe clinique est **retiré** (l'axe brut restant dans `axis_deg_raw`)
plutôt que converti avec l'œil chargé au moment de l'affichage.

---

## 10. S8 / S9 — Vergence et PSF/MTF

### 10.1 Vergence (through-focus)

```
W_L(x, y) = W(x, y) + 0,5 · L · (x² + y²)
```
avec `(x, y)` = coordonnées **locales** du champ (mm), `L` en dioptries.

Fermeture mesurée sur les cinq cas : `|erreur|max ≤ 9,0 × 10⁻¹⁴ D`.

> ⚠ **Convention de plan.** Cette vergence est appliquée sur les coordonnées du
> champ **au plan IOL**. Zemax balaie la vergence en **espace objet**, avant la
> pupille. Le facteur de conversion mesuré est ≈ **1,31–1,35**
> (`(D_cornée/D_interne)²`). C'est pourquoi 3,42 D au plan IOL et 2,54 D sur l'axe
> Zemax décrivent le même œil. Le lot P0-1 du R279 vise à rendre cette référence
> explicite et calculée, jamais codée en dur.

### 10.2 PSF / MTF — noyaux protégés

`psfFromWavefront()` et `mtfFromPsf()` (`src/core/psfMtf.js`, `src/core/fft.js`)
sont consommés **sans aucune modification**.

**Garde FFT obligatoire** (`assertFFTContract`, `iolPlaneAstigPhysicalFocusV1.js:45`) :
`gridN` **et** `gridN × padFactor` doivent être des puissances de deux. La FFT de
production est radix-2 ; une grille 129 corrompt **silencieusement** la PSF —
défaut trouvé en R265b, désormais un refus explicite, sans résultat approché.

`preparePSFInput` refuse également tout échantillon non fini **à l'intérieur du
masque** : aucune PSF n'est produite sur un champ troué.

| cas | Strehl (vs limite de diffraction, même support) | MTF @ 10 / 50 cyc/mm | MTF limite de diffraction |
|---|---|---|---|
| sph_3.49 | 0,7519 | 0,9466 / 0,6982 | 0,9612 / 0,8062 |
| sph_5.24 | 0,1248 | — / 0,4065 | — |
| toric_3.49 | 0,0048 | — / 0,0332 | — |
| toric_ref | 0,0020 | 0,1744 / 0,0230 | 0,9730 / 0,8652 |

Les cas toriques ont un Strehl effondré : c'est attendu, le résidu porte
**3,3 D d'astigmatisme** (implant Clareon non torique sur cornée torique).

> ⚠ **`fAngular = 16,8 mm` est une constante non figée en v1** (lot 3 du R279).
> Elle fixe `dxRet` et donc l'axe en cyc/mm. La comparabilité **absolue** à Zemax
> en dépend directement.

---

## 11. Défauts et limites relevés **par cette trace**

> **Mise à jour R281a (patch de l'auditeur, appliqué et validé).** Les trois
> défauts D1, D2 et D3 ci-dessous sont **corrigés**, ainsi qu'un **quatrième que
> j'avais manqué** : le gate `r257_psf_mtf_gate.js` tournait avec `GRIDN = 129`,
> c'est-à-dire précisément la violation radix-2 contre laquelle le modèle figé se
> protège. Sa PSF était donc corrompue en plus d'être mal échantillonnée.
> Vérifié après application : forward model **inchangé** (trace `toric_ref`
> identique, cylindre de référence 3,395 D @ 180° conservé), 13 suites vertes,
> nouveau contrat `test_r281_diagnostics_hardening_contract.js` (5/5).
> Un effet de bord à connaître : `nRejectedClamped` ne compte désormais que les
> nœuds **dans** le masque, ce qui change sa valeur sans changer aucun `valid[]`.

Trois anomalies ont été trouvées en produisant ce document. Aucune n'affecte la
physique du chemin v1 ; toutes concernent la **mesure ou la journalisation**, et
elles sont listées ici plutôt que corrigées en silence.

### D1 — Rapport d'amplification non gardé quand `A_src ≈ 0`

`iolPlaneTransportPropagate.js:241` calcule
`amplRatio = A_tgt / A_src` sans garde de division. Sur cornée sphérique la trace
affiche **−81,03**, valeur dépourvue de sens. Diagnostic uniquement : la valeur
n'entre dans aucun calcul physique. Correctif proposé : renvoyer `null` quand
`|A_src|` est sous un seuil relatif à `|S_src|`.

### D2 — Échantillonnage MTF erroné dans `tools/r257_psf_mtf_gate.js`

`mtfFromPsf()` renvoie un tableau **fftshifté** (DC au centre) et **déjà normalisé
à 1**. Le helper local `mtfRadial` de R257 l'indexe depuis l'origine coin, donc
lit le plancher de bruit. Les colonnes `legMTF@0.25` / `trMTF@0.25` de R257
valent 0,001–0,029 : ce sont des **artefacts**, pas des MTF.

Le gate passe malgré tout car il déclare explicitement la MTF « diagnostic
only » — la conclusion de R257 (propreté de la PSF : pas de NaN, une composante,
pas de damier) reste valide. Mais les valeurs MTF imprimées doivent être
ignorées.

**Portée vérifiée** : `tools/r265b_v2_vs_zemax_level1.js` — d'où proviennent les
ancres externes MTF20/50/100 citées dans l'en-tête du modèle figé — utilise le
**bon** échantillonneur de production `sampleMTFaxesXY()`. **Les ancres R265b ne
sont pas affectées.** Le défaut est confiné à R257.

Le présent traceur utilise `sampleMTFaxesXY()`.

### D3 — Compteur `nRejectedNonFinite` trompeur

`optics.js:636` incrémente `nRejectedNonFinite` pour tout nœud dont
`b.mask[i]` est faux, c'est-à-dire aussi pour les nœuds **hors du disque
pupillaire**. Sur toric_ref il affiche 3740, soit exactement `16384 − 12644`,
alors qu'**aucun rayon du masque n'a été rejeté**. `rayCoverage_pct` est calculé
correctement (contre le compte du masque) et vaut 100 %. Correctif proposé :
séparer `nOutsideMask` de `nRejectedNonFinite`.

### Limites structurelles (déjà connues, rappelées ici)

| limite | conséquence |
|---|---|
| sphère hybride (défocus source / astig cible) | le nom honnête du modèle devrait être `…_astig_carrier_legacy_sphere_physical_focus_v1` (R279, P0-1) |
| amplitude uniforme | pas de Jacobien, pas de SCE physique, pas de transmission ni de clipping |
| FFT mono-plan | suspecté responsable du résidu MTF grande pupille (+9 à +47 %) |
| échelle rétinienne constante | `fAngular = 16,8` en dur (R279, lot 3) |
| carte Clareon vendorisée | 1,2 % d'écart d'amplitude avec le grid sag Zemax (R277, non corrigé) |
| `createRunContext` | présent dans `src/core/iolPlaneTransport.js`, **non consommé** par v1 (R279, P0-4) |

---

## 12. Inventaire des gardes *fail-closed*

| # | condition refusée | emplacement | motif renvoyé |
|---|---|---|---|
| G1 | grille absente / non carrée | v1:192-195 | `missing_grid`, `non_square_grid` |
| G2 | OPD cornéenne absente ou de mauvaise taille | v1:196-197 | `missing_corneaOPD` |
| G3 | atterrissage absent ou sans OPL | v1:198-199 | `fail_closed_no_true_ray_bundle_landing` |
| G4 | ELP non finie, ≤ 0 ou > 20 mm | v1:200-201 · optics:610 | `fail_closed_invalid_ELP` |
| G5 | source de l'ELP non documentée | v1:202-203 | `fail_closed_undocumented_ELP_source` |
| G6 | module de transport absent | v1:208-209 | `transport_module_unavailable` |
| G7 | transport sans vrai ray bundle / vrai OPL | v1:217-218 | `fail_closed_transport_without_true_ray_bundle` |
| G8 | repli sur le gradient demandé alors que le vrai bundle est exigé | transport:111-113 | `true_ray_bundle_required_no_gradient_fallback` |
| G9 | contrat OPL du plan cible non vérifié | transport:114-118 | `unverified_target_plane_opl_contract` |
| G10 | signe du front d'onde inversé (corr < −0,5) | transport:152-155 | `corneal_wavefront_sign_mismatch…` |
| G11 | repère de l'OPD posée non déclaré | v1:136 | `explicit_posed_opd_frame_required` |
| G12 | support combiné < 24 nœuds | v1:256 | `combined_support_too_small` |
| G13 | ajustement de focus singulier | v1:260 · v1:79 | `focus_fit_singular` |
| G14 | masque à plusieurs composantes | v1:270-271 | `fail_closed_mask_components_N` |
| G15 | trous intérieurs dans le masque | v1:272-273 | `fail_closed_mask_interior_holes_N` |
| G16 | `gridN` ou `gridN×pad` non puissance de 2 | v1:45-52 | *throw* explicite |
| G17 | échantillons non finis dans le masque avant PSF | v1:378-380 | *throw*, aucune PSF |
| G18 | échec du modèle sans repli explicite autorisé | simulation:1710-1711 | `iol_plane_raybundle_failed_closed` |

**Aucun repli silencieux vers le legacy.** Le repli diagnostique existe mais exige
`cfg.allowIOLPlaneTransportLegacyFallback === true` et le résultat est alors
étiqueté `legacy_rayslope_full_explicit_fallback` — jamais publié comme un
transport réussi.

---

## 13. Politique Q — exclusivité

```js
qPolicy: {
  cylinderMagnification: 1, inputScaleAlongAxis: 1, inputScalePerpendicular: 1,
  beamMagnification: 1, kPlaneConversion: 'off', q: 'diagnostic_only'
}
```
*(`iolPlaneAstigPhysicalFocusV1.js:339-342`)*

Le Q paraxial `Q = 1/[(1−E·K₁/n)(1−E·K₂/n)]` reste un **diagnostic** ailleurs dans
l'application. Il n'est jamais appliqué sur le chemin v1 : l'amplification y est
**mesurée**, pas postulée. L'entrée shadow du Toric Optimizer
(`optimizeToricIOLPlaneShadow`) impose ces valeurs **et les revérifie après le
run**, ce qui rend une double amplification impossible en pratique.

---

## 14. Suites de validation

| suite | portée | résultat |
|---|---|---|
| `r252` / `r254a` | cylindre transporté, 10 puis 60 cas | PASS |
| `r255` | axes obliques + OD/OG, 32 cas | PASS |
| `r256` | transport des modifications cornéennes (SIA, correction torique) | PASS |
| `r257` | propreté de la PSF via noyaux de production, 9 cas | PASS (MTF : voir D2) |
| `r265` | squelette v2 fullfield, 44 checks | PASS |
| `r266` | figeage v1 + repère de pose, 19 checks | PASS |
| `r267` | contrat post-intégration | PASS |
| `r268` | Toric Optimizer shadow, 25 checks | PASS |
| `r269` | matrice shadow, 28 cas / 130 checks | PASS |
| `r273` | géométrie pupillaire, 28 checks | PASS |
| `r275` | snapshot par résultat, 14 checks | PASS |
| `r276a` / `r276b` | identité du snapshot / du run, 10 + 11 checks | PASS |

Sorties intégrales dans `gates_output/`.

**Ces suites sont des gates de concordance interne et de contrat.** La validation
externe repose sur les données Zemax (§9 et R276/R277), qui restent partielles.

---

## 15. Ce que la v1 ne prétend pas faire

- ce n'est **pas** un clone de Zemax : c'est un modèle de pupille généralisée
  mono-plan ;
- elle ne modélise **pas** l'amplitude physique (Jacobien, SCE, transmission,
  clipping) ;
- elle ne modélise **pas** la position rétinienne ni la puissance de l'IOL comme
  variables ;
- elle n'est **pas validée** sur kératocône, post-laser, EDOF, SIA forte, tilt ou
  décentrement importants ;
- la MTF absolue au-delà de 5 mm de pupille est **indicative** (résidu +9 à +47 %).

**Le domaine validé** est : cylindre et axe au plan IOL sur cornée régulière, et
PSF/MTF autour de 3–3,5 mm.

---

## 16. Contenu du pack

```
AUDIT_V1_PIPELINE.md          ce document
MANIFEST.txt                  inventaire + SHA-256 de chaque fichier
src/                          code source INTÉGRAL du chemin v1 (§17)
tools/                        traceur + gates exécutables
traces/                       5 traces (texte + JSON) déjà produites
gates_output/                 sorties de toutes les suites
docs/                         R266 / R273 / R274 / R275 / R276 / R279
vendor/                       carte Clareon vendorisée (hash contrôlé)
```

## 17. Fichiers sources fournis en intégralité

| fichier | rôle | protégé |
|---|---|---|
| `src/analysis/iolPlaneAstigPhysicalFocusV1.js` | **le modèle figé** | non |
| `src/analysis/iolPlaneTransportPropagate.js` | transport ray-bundle | non |
| `src/analysis/iolPlaneTransportDiagnostics.js` | diagnostics additifs | non |
| `src/analysis/iolPlaneFullfield.js` | squelette v2 (hors chemin v1) | non |
| `src/core/pupilGeometry.js` | 3 grandeurs pupillaires | non |
| `src/ui/pupilAnnotation.js` | pont d'affichage | non |
| `src/core/optics.js` | raytrace, atterrissage, `sampleImplant`, `fitPistonTiltDefocus` | non |
| `src/core/cornea.js` | cornées de référence, surfaces | non |
| `src/core/simulation.js` | branchement de la branche v1 | non |
| `src/analysis/toricOptimizer.js` | entrée shadow | non |
| `src/core/iolPlaneTransport.js` | scaffold R246 (**non consommé**) | non |
| `src/core/fft.js` | FFT radix-2 | **oui** |
| `src/core/psfMtf.js` | PSF / MTF / métriques | **oui** |
| `src/core/fftConvolve.js` | convolution | **oui** |
| `src/core/opticsPipeline.js` | support optique, échelle rétinienne | **oui** |

Les quatre noyaux protégés sont fournis pour lecture : ils sont consommés, jamais
modifiés. Leur intégrité est vérifiable par les SHA-256 du `MANIFEST.txt`.
