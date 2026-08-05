# R274 — Durcissement production de la géométrie pupillaire

Patch de l'auditeur appliqué **intégralement** à AIOLsci et AItoric 4.
Gates : **28/28** (R273 rebasés) + **12/12** (contrat d'intégration R274), dans
les deux applications. Non-régression AItoric : 15/15.

## Les 8 défauts corrigés — tous réels

| # | défaut R273 | correction R274 |
|---|---|---|
| 1 | sémantique Pentacam **supposée** puis démagnifiée | fail-closed : une valeur importée sans sémantique déclarée ⇒ pas d'estimation anatomique |
| 2 | ACD **toujours** typée endothéliale | source-aware : Pentacam → endothélium (+CCT) ; biomètre/saisie → vertex antérieur (sans CCT) ; inconnue → estimation désactivée |
| 3 | axe paraxial = `axisK + 90` inconditionnel | axe majeur déduit des deux diamètres calculés (`d1 ≥ d2 ? axis1 : axis1+90`) |
| 4 | axe de l'ellipse en repère raw-grid affiché tel quel | conversion raw-grid → repère clinique temporal-positif, avec `axisFrame` et `eyeSide` |
| 5 | `+null === 0` : donnée absente convertie en 0 | `null`/`undefined`/`''` traités explicitement comme NaN |
| 6 | `lastLanding()` global, réutilisable pour une autre pupille/ELP | landing accepté seulement s'il est auto-documenté et **correspond** à la pupille et à l'ELP demandées |
| 7 | hiérarchie ELP incomplète | priorité au champ/résultat réellement simulé, puis ELP physique observée/prédite, puis manuelle, puis fallback documenté |
| 8 | `nonEllipticity` annoncé mais jamais calculé | ne prétend plus le calculer ; diamètre explicitement nommé **D4σ / second moment** |

### Effet chiffré du défaut n°2

Sur mon smoke test (D 5,00 mm, K 43 D, ACD 3,20 mm, CCT 0,545 mm, sans
instrument déclaré) :

```
R273  iris ~4,39 mm   (ACD supposée endothéliale → +CCT → d_iris 3,745 mm)
R274  iris ~4,48 mm   (ACD non-Pentacam → vertex antérieur → d_iris 3,20 mm)
```

Écart **0,088 mm**, exactement la valeur annoncée par l'auditeur. Le défaut
était donc numérique, pas seulement sémantique.

### Effet du défaut n°6

La chaîne compacte n'affiche plus l'empreinte faisceau tant qu'elle n'est pas
**autoritative et attachée au bon résultat** :

```
sans landing qualifié :  (iris ~4,48 mm)
avec landing qualifié :  (iris ~4,48 mm · faisceau IOL 4,29 mm (4,31×4,27 @90°))
```

L'estimation paraxiale reste disponible dans les diagnostics, marquée comme
estimation.

## Sémantique Pentacam — politique déclarée, pas devinée

L'auditeur exige `unknown` par défaut ; tu as tranché que les exports utilisés
portent la pupille **caméra frontale**, donc une pupille d'entrée. J'ai inscrit
cette détermination **avec sa provenance** plutôt que de la coder en dur :

```js
DEVICE_PUPIL_SEMANTIC_POLICY = {
  pentacam: {
    semantic: 'entrance_pupil',
    declaredBy: 'D. Gatinel',  declaredOn: '2026-07-25',
    basis: 'front-camera / topography pupil in the exports in use',
    verifiedAgainstVendorDoc: false        // ← à basculer si OCULUS confirme
  }
};
```

Tout autre instrument reste `unknown` (estimation anatomique désactivée) tant
qu'une politique n'est pas déclarée. Le drapeau `verifiedAgainstVendorDoc`
matérialise ce qui reste une déclaration clinique et non une spécification
constructeur vérifiée.

**Distinction importante** conservée : la pupille de **simulation** (saisie ou
balayée dans l'app) reste par contrat la pupille d'entrée équivalente au plan
cornéen. C'est un énoncé de modèle, pas une revendication instrumentale — donc
l'annotation anatomique continue de s'afficher normalement sur ce chemin.

## Ce qui reste ouvert

L'empreinte faisceau n'est **pas encore attachée à chaque résultat**. Le patch
la sécurise (refus des landings non qualifiés) mais l'architecture cible reste à
implémenter :

```js
result.pupilGeometry = { sourcePupilDiameter_mm, physicalELP_mm,
                         anatomicalIris, iolPlaneBeam,
                         opticalModelVersion, poseId };
// puis
AIOLsciPupilAnnotation.annotateText(pupil, { result: res });
```

Indispensable pour les rapports multi-pupilles et multi-implants. Tant que ce
snapshot n'existe pas, l'empreinte réelle ne s'affiche que lorsqu'un landing
qualifié est explicitement fourni — comportement volontairement conservateur.

L'indicateur de non-ellipticité, pertinent sur cornées irrégulières, demandera
soit le contour transporté, soit l'aire du maillage cible, soit l'écart radial
contour/ellipse.

## Verdict

L'estimation **anatomique** est désormais sûre et peut être affichée. L'empreinte
**faisceau IOL** est mathématiquement correcte et protégée contre les données
périmées, mais son affichage systématique attend le snapshot par résultat.
