# AIOLtoric5 — audit du défaut IOL-plane ray bundle

Date : 2026-08-04

## Comparaison reproduite (cornée seule)

Le runner `tools_v1/r271_real_corneas_compare.js` a été rejoué sur les 31
cornées Pentacam exploitables, aux pupilles 3,0, 3,5 et 4,5 mm, soit 93 paires.
Les deux branches utilisent le même optimiseur ; seule la propagation cornéenne
diffère. Aucune phase d'implant de base n'est injectée dans ce comparatif.

| Pupille | Médiane bundle − historique | Médiane écart d'axe | Résidu bundle inférieur | Changement de pas torique |
|---|---:|---:|---:|---:|
| 3,0 mm | +0,064 D | 0,26° | 31/31 | 6/31 |
| 3,5 mm | +0,060 D | 0,36° | 31/31 | 4/31 |
| 4,5 mm | +0,064 D | 0,42° | 30/31 | 7/31 |
| Ensemble | +0,064 D | 0,30° | 92/93 | 17/93 |

La conclusion historique est donc reproduite : sur la cornée seule, le bundle
est très proche et en médiane légèrement plus fort. L'écart peut toutefois être
beaucoup plus grand sur une cornée très irrégulière (cas KC avancé déjà décrit
dans `RAY_SLOPE_VS_RAY_BUNDLE_2026-07-28.md`).

## Contrôles synthétiques

- R268 intégration : 25/25 contrôles passés.
- R269 axes, pupilles et ELP : 130/130 contrôles passés.
- R287 phase de l'implant de base : 23/23 contrôles passés.
- Contrat d'intervalle axial ELP : passé.

Ces contrôles prouvent l'absence de double propagation Q sur la branche
transportée, la stabilité des conventions internes synthétiques et la prise en
compte de la phase de l'implant de base. Ils ne constituent pas une validation
clinique externe.

## Décomposition du premier écart d'interface

Le premier résultat d'interface (historique 5,21 D à 90° contre état interne
bundle 1,13 D à 160°) était confondu par plusieurs facteurs et ne doit pas être
interprété comme un effet physique de l'implant :

- l'ordre du catalogue sélectionnait silencieusement comme base le premier
  implant de la bibliothèque, un Avansee torique, au lieu de l'Asphina
  monofocal documenté comme défaut ;
- le transport produit le front d'onde clinique `W = -OPL`, alors que
  l'optimiseur torique historique consomme la convention `OPL` ; sans
  adaptateur explicite à cette frontière, l'axe de cylindre bascule de 90° ;
- l'écran comparait l'évaluateur PSF/MTF réaliste de la recommandation
  historique au proxy de Maréchal rapide du shadow bundle. Ces deux nombres
  n'isolent donc pas l'effet du transport.

Les cartes monofocales effectivement contrôlées ne contiennent pas de cylindre
Z2 significatif : environ `1,8e-13 D` pour l'Asphina radial et `3,1e-13 D` pour
le Clareon R397. L'hypothèse initiale d'un astigmatisme résiduel caché de ces
deux bases est réfutée.

Le runner `tools_v1/r447_demo_coupling.js` impose ensuite le même proxy aux deux
branches. Après l'adaptateur de convention :

| Branche, démo Pentacam 3,5 mm | Historique | Bundle au plan IOL |
|---|---:|---:|
| Cornée seule | 3,53 D @ 86° | 3,74 D @ 86° |
| Asphina, pose coaxiale | 4,15 D @ 86° | 3,74 D @ 86° |
| Asphina, pose patient réelle | 4,16 D @ 86° | 3,75 D @ 86° |

La pose patient (décentrement 0,384 / -0,176 mm en repère anatomique et tilt
total proche de 3,4°) ne recrée donc pas la dérive d'axe. L'écart résiduel de
cylindre reste un objet d'audit de la composition au plan IOL, mais le grand
basculement d'axe initial était logiciel et méthodologique, pas une découverte
clinique sur la phase propre de l'implant.

Après correction du défaut de sélection, l'interface charge bien l'Asphina et
affiche actuellement 2,72 D @ 86° pour la branche historique réaliste contre
2,25 D @ 53° pour le shadow bundle proxy. Cette différence reste non
interprétable comme un effet pur du transport tant que les deux branches de
l'interface n'utilisent pas le même évaluateur.

## Décision implémentée

- `iol_plane_raybundle` est le choix de transport par défaut sur installation
  neuve, dans Settings et dans le Toric Optimizer.
- Dai reste une référence académique explicite, jamais un défaut implicite.
- Le résultat torique historique reste opératoire et bit-identique.
- Le calcul bundle est exécuté séparément, affiché avec son ELP et son contrat,
  et marqué non opératoire (`toricCouplingValidated = false`).
- L'Asphina monofocal est désormais placée explicitement en tête du sélecteur ;
  l'ordre du dépôt d'implants ne peut plus définir implicitement la base.
- Le front d'onde transporté reste physiquement en convention `W = -OPL`, puis
  un adaptateur explicite `OPD_optimiseur = -W` est appliqué uniquement à la
  frontière de l'optimiseur torique historique.
- Aucun résultat bundle ne peut écraser silencieusement la recommandation
  historique tant que le gate complet avec implant de base mesuré n'est pas
  défini et passé.

## Gate requis avant promotion clinique du bundle torique

1. Comparer historique et bundle avec exactement le même évaluateur PSF/MTF,
   le même implant de base et la même pose ; ne plus afficher leur différence
   comme un contraste de transport si les évaluateurs diffèrent.
2. Revalider la convention d'axe contre SimK sur cornées régulières et
   irrégulières après transport.
3. Définir la gestion d'une éventuelle composante Z2 pour toute autre carte
   monofocale : provenance, reproductibilité et orientation ; Asphina et
   Clareon contrôlés ici sont pratiquement axisymétriques en Z2.
4. Exiger des seuils de non-régression sur cylindre, axe et résidu avant de
   permettre au bundle d'écrire `APP.appState.toricLastResult`.
