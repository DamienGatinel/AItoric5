# R276 — Identité du run : durcissement (a) et raccordement (b)

Patch **R276a** de l'auditeur appliqué intégralement, puis **R276b** — le
raccordement côté producteur qu'il demandait explicitement. AIOLsci et
AItoric 4. Cinq suites vertes des deux côtés, tests AItoric 15/15.

| suite | résultat |
|---|---|
| R276a contrat d'identité du snapshot | **10/10** |
| R276b identité du run (nouveau) | **11/11** |
| R275 snapshot par résultat | 14/14 |
| R273/R274 géométrie pupillaire | 28/28 |
| R274 contrat d'intégration | 12/12 |

## 1. Les défauts R276a — tous réels

| # | défaut | correction |
|---|---|---|
| 1 | un snapshot sans `contract`, ni version de modèle, était accepté | validation complète : contrat, modèle, caractère autoritatif, diamètres, centre, `axisFrame` |
| 2 | une ELP absente ne provoquait pas de rejet | ELP obligatoire, finie, strictement positive |
| 3 | un changement d'ELP global faisait rejeter le snapshot du résultat | priorité : caller → `result.pupilGeometry` → champ du résultat → état global |
| 4 | l'axe suivait l'œil **chargé**, pas l'œil **du run** | `eyeSideAtRun` stocké et prioritaire |
| 5 | un résultat explicite pouvait retomber sur un champ global d'un autre run | plus de fallback global dès qu'un résultat est fourni |
| — | sémantique instrumentale | `entrance_pupil` réservé au contrat explicite `simulation_pupil_at_cornea` ; tout instrument non déclaré reste `unknown` |

Le défaut n°4 est le plus grave pour un usage professionnel : **le même rapport
sauvegardé changeait d'axe selon l'œil ouvert dans l'application**.

## 2. R276b — ce que j'ai ajouté

L'auditeur notait : *« sans ce petit raccordement, la version durcie restera
sûre — elle masquera l'axe — mais ne pourra pas toujours afficher l'axe
clinique »*. C'est fait.

**Producteur** (`simulation.js` → `composeCombinedField`) :

```js
sourcePupilDiameter_mm: cfg.pupilDiameter,   // DÉCLARÉ, plus inféré de la grille
eyeSide:  _r276ResolveEyeSide(cfg),          // latéralité du run
poseId:   _r276ResolvePoseId(cfg),           // identité de pose, déterministe
runId:    _r276RunId(cfg)
```

`_r276ResolvePoseId` fabrique un identifiant déterministe à partir des valeurs
de pose réellement utilisées (`dec`, `rot`, `tilt`, mode) quand aucun `poseId`
explicite n'existe. Les trois résolveurs sont défensifs : une valeur absente
reste `null`, ce qui fait **masquer** l'axe plutôt que deviner.

**Champ** : `eyeSideAtRun`, `poseId`, `runId`, `fieldContractVersion` propagés
jusqu'au snapshot.

**Un défaut résiduel trouvé et fermé.** Mon gate R276b a montré que même après
R276a, sur le chemin snapshot, une latéralité de run absente faisait encore
convertir l'axe avec l'œil chargé. Corrigé : l'axe clinique et le décentrement
faisceau/IOL (dont le signe en x dépend aussi de la latéralité) sont
**retirés**, l'axe brut restant disponible dans `axis_deg_raw` pour une
re-dérivation ultérieure.

## 3. Purge mémoire (question Q3 de l'auditeur)

Chiffrage de l'auditeur : ~272 KiB par résultat à 128², ~1,06 MiB à 256², soit
> 13 MiB pour 10 implants × 5 pupilles. Traité :

```js
result.pupilGeometry = _r276PurgeLandings(snapshot, field, cfg);
// → field.landingXt/Yt/Valid = null   après calcul du snapshot
// → conservés uniquement si cfg.retainTransportLandingsForDebug === true
```

Le snapshot n'a jamais contenu ces tableaux ; c'est le champ public qui les
gardait par référence. `landingsRetainedOnField` trace le choix.

## 4. Ce que vérifie le gate R276b (11 checks)

- le champ renvoie bien l'identité qu'on lui a donnée ;
- le diamètre pupillaire est la valeur **déclarée**, pas une inférence à partir
  de l'extension discrète de la grille ;
- **l'axe clinique est identique quel que soit l'œil chargé** (le run était OD) —
  le défaut R276a reproduit puis montré corrigé ;
- latéralité inconnue ⇒ axe clinique retiré, axe brut conservé ;
- modèle étranger, contrat absent, ELP absente ou nulle ⇒ refus (dont le piège
  `null → 0`).

## 5. Ce qui reste ouvert

- **`beam-to-IOL offset`** : affiché seulement si `poseId` est connu ; le
  raccordement d'un vrai identifiant de pose côté UI reste à faire quand la pose
  patient sera passée explicitement au run.
- **Chemins sans résultat unique** (titre MTF-vs-fréquence, badges GIF, bandes
  agrégées) : conformément à la recommandation, **aucune empreinte** n'y est
  affichée plutôt qu'un champ global.
- **`result.pupilAnatomyContext`** (suggestion Q2) : non implémenté ; le contexte
  anatomique reste calculé à l'affichage et n'est pas persisté avec le rapport.
