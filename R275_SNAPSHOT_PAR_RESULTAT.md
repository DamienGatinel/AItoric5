# R275 — Empreinte du faisceau enregistrée dans chaque résultat

Dernier point resté ouvert après R274. Implémenté à l'identique dans **AIOLsci**
et **AItoric 4**. Gates : **14/14** (R275) + 28/28 (R273/R274 rebasés) +
12/12 (contrat d'intégration), non-régression AItoric 15/15.

## Le problème que R274 avait seulement *bloqué*

R274 refusait toute empreinte issue d'un champ global non qualifié — la ligne
5 mm d'un rapport ne pouvait plus afficher le faisceau du run 3 mm. Mais le
refus laissait l'empreinte réelle presque toujours invisible : il manquait la
donnée qualifiée. R275 la fournit.

## Architecture

**1. Le champ figé devient auto-descriptif** (`iolPlaneAstigPhysicalFocusV1.js`)

```js
landingXt, landingYt, landingValid,        // références, pas de copie
sourcePupilDiameter_mm,                    // ouverture cornéenne du run
planeDepth_mm,                             // ELP physique du run
axisFrame: 'raw_grid_world_vertex_centred'
```

**2. Le snapshot est calculé UNE fois, au moment du run** (`simulation.js`)

```js
result.pupilGeometry = {
  contract: 'R275_result_pupil_geometry_v1',
  sourcePupilDiameter_mm, physicalELP_mm, physicalELPSource,
  opticalModelVersion, focusPolicy,
  iolPlaneBeam: { diameterEq_mm, major_mm, minor_mm, axis_deg, axisFrame,
                  ellipticityRatio, centerWorld_mm, nRays,
                  diameterDefinition, planeDepth_mm, method, authoritative:true },
  landingsRetained: false
};
```

**Contrat mémoire** : les tableaux d'atterrissage ne sont **pas** recopiés dans
le snapshot ; seul le résumé l'est (647 caractères, gaté < 1200). Le reproche de
l'auditeur sur les gros tableaux en singleton global est donc traité des deux
côtés : ni global, ni dupliqué.

**Frontière core/UI respectée** : le noyau ne calcule que ce qu'il sait avec
certitude — la géométrie du faisceau. L'ouverture **anatomique** reste au niveau
UI, car elle dépend des sémantiques instrument/ACD ; les deviner dans le noyau
serait exactement le défaut R274 n°2.

**3. L'annotation consomme le snapshot du résultat** (`pupilAnnotation.js`)

`snapshotBeam(result, pupille, ELP)` n'accepte le snapshot que si l'ouverture
source **et** la profondeur de plan correspondent (tolérance 0,03 mm). Sinon
il est refusé et rien d'autoritatif n'est fabriqué.

**4. Les points d'affichage passent leur résultat**

`_r273PupilSuffix(pupil, result)` dans les cartes TF/MTF et les bandes
optotypes, des deux côtés. Chaque ligne annote donc **son** run.

## Ce que les gates prouvent (14/14)

| gate | vérifie |
|---|---|
| 1 | le champ expose atterrissages + ouverture source + profondeur de plan |
| 2 | le snapshot mesure exactement la même chose qu'un calcul direct (écart < 1e-12) ; 3 mm → 2,563 mm, 5 mm → 4,290 mm |
| 3 | le snapshot est accepté pour sa propre pupille |
| 4 | **refusé** sur une autre pupille — et la tolérance est serrée (0,10 mm d'écart suffit à refuser) |
| 5 | **refusé** sur une autre ELP |
| 6 | rapport multi-pupilles : chaque ligne utilise son propre snapshot, les deux faisceaux diffèrent (2,563 vs 4,290 mm), et le bug classique « ligne 3 mm servie par le résultat 5 mm » ne produit jamais d'empreinte autoritative |
| 7 | contrat mémoire : aucun tableau d'atterrissage retenu |
| 8 | résultat legacy sans snapshot → **aucune** empreinte autoritative inventée, et la légende compacte reste sans mention de faisceau |

Rendu final avec snapshot apparié :

```
(iris ~2,64 mm · faisceau IOL 2,56 mm (2,58×2,55 @90°))
```

et sans snapshot :

```
(iris ~2,64 mm)
```

## Reste ouvert, assumé

- **Indicateur de non-ellipticité** sur cornées irrégulières : demandera le
  contour transporté, l'aire du maillage cible ou l'écart radial contour/ellipse.
  Le champ existe mais reste `null` avec sa raison — il ne prétend rien.
- **Sémantique pupillaire Pentacam** : politique déclarée avec provenance
  (`verifiedAgainstVendorDoc: false`) tant que la documentation OCULUS du champ
  CSV n'est pas obtenue.
