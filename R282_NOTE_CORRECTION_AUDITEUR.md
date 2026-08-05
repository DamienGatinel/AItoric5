# R282 — Note de correction à l'auditeur : l'accord avec Zemax

**Objet** : le §1.1 du rapport R281 reprend une affirmation que j'avais retirée
en R277. Le chiffre final est proche, mais sa provenance ne l'est pas, et la
formulation correcte est plus solide que l'ancienne.

---

## 1. Ce qui figure dans le rapport R281

> cylindre au plan cornéen ≈ 2,263 D
> Q paraxial ≈ 3,08–3,13 D
> transport ray-bundle v1 ≈ 3,395 D
> **Zemax au plan IOL ≈ 3,414–3,419 D**
> *« Cet accord d'environ 0,02 D est le résultat le plus robuste du développement. »*

## 2. Pourquoi cette formulation doit être retirée

La valeur « Zemax 3,414–3,419 D » **n'a jamais été mesurée**. Elle venait d'une
courbe MTF tangentielle **tronquée à +1,45 D**, que j'avais prolongée par
symétrie pour en déduire la position du pic manquant. C'était une extrapolation,
et je l'ai présentée comme une mesure. La faute est mienne, pas celle de
l'auditeur, qui n'a fait que reprendre ma formulation antérieure.

Le sweep complet reçu le 26/07/2026 (131 points, étendu à +2,5 D, colonnes enfin
nommées par les métadonnées JSON) donne la séparation **réellement mesurée** :

| cas | MTF20 | MTF50 | MTF100 |
|---|---:|---:|---:|
| torique 7,6/8,0 · pupille 3,0 mm | **2,540 D** | 2,533 | 2,528 |
| torique 7,6/8,0 · pupille 4,5 mm | **2,594 D** | 2,379 | 2,553 |

Contrôles de cohérence de cette mesure :

- pics tangentiel (−1,256 D) et sagittal (+1,285 D) **symétriques** autour du
  meilleur foyer sphérique (+0,015 D) ;
- cornée sphérique : séparation **exactement 0,000 D** aux trois fréquences et
  aux deux pupilles — aucun astigmatisme parasite.

## 3. Ce que l'écart signifiait réellement

2 540 mD mesurés contre 3 441 mD prédits, soit **35 % d'écart apparent**. Il n'y
a pourtant pas de désaccord physique : **les deux quantités ne sont pas
exprimées dans le même plan**.

Zemax balaie la vergence **devant la pupille, en espace objet**. AIOLsci
l'applique sur les coordonnées du champ **au plan IOL**. Le passage de l'une à
l'autre est un facteur d'échelle quadratique `(D_cornée / D_interne)²`.

Les empreintes **mesurées** dans Zemax donnent ce facteur sans aucune hypothèse :

| pupille | empreinte cornéenne mesurée | rapport | facteur (rapport²) |
|---|---:|---:|---:|
| 3,0 mm | 3,48 mm | 1,1600 | **1,3456** |
| 4,5 mm | 5,16 mm | 1,1467 | **1,3148** |

Application :

| cas | Zemax brut (espace objet) | → converti au plan IOL | AIOLsci v1 | écart |
|---|---:|---:|---:|---:|
| 3,0 mm | 2,540 D | **3,418 D** | 3,441 D | +0,023 D (**+0,7 %**) |
| 4,5 mm | 2,594 D | **3,411 D** | 3,485 D | +0,074 D (**+2,2 %**) |

Une **seconde méthode indépendante** — le recalage des courbes sphériques,
proposée par l'auditeur lui-même en R279 — donne 1,355 et 1,348 pour le même
facteur, là où les empreintes donnent 1,3456 et 1,3148. Deux voies distinctes,
même conclusion.

## 4. La formulation correcte

> Après explicitation de la convention de plan de vergence, l'accord entre le
> transport ray-bundle v1 et Zemax est de **0,7 % à 3,0 mm** et **2,2 % à
> 4,5 mm** de pupille, sur cornée biconique régulière 7,6/8,0.

Elle est **plus défendable** que l'ancienne, pour trois raisons :

1. elle ne repose sur aucune extrapolation de courbe tronquée ;
2. elle ne repose sur aucun recalage par corrélation ;
3. le facteur de conversion est **mesuré**, et retrouvé par deux méthodes
   indépendantes.

Ce qu'il faut cesser d'écrire :

- « Zemax au plan IOL ≈ 3,414–3,419 D » sans préciser qu'il s'agit d'une
  **valeur convertie**, jamais d'une lecture directe ;
- « écart ±0,02 D » comme résultat global : c'est vrai à 3,0 mm, faux à 4,5 mm
  (0,074 D), et l'écart relatif est la grandeur à citer.

## 5. Conséquence sur la feuille de route

Cette note ne modifie aucune ligne de code. Elle renforce en revanche la
priorité **P0-2** de la feuille de route R281 : tant que la référence de
vergence n'est pas explicite dans le code, la même optique continuera d'être
présentée avec deux nombres différents selon le plan, et la conversion
continuera de vivre dans une note de bas de page.

L'implémentation en cours respecte la contrainte posée : `S_defocus` est
**calculé** par différence finie symétrique ±0,25 D sur le ray bundle de chaque
configuration. Le facteur ≈ 1,35 doit **émerger** du calcul et n'est jamais
écrit dans le code.

## 6. Ce qui reste inchangé dans le rapport R281

Tout le reste de l'analyse tient. En particulier :

- le patch R281a est correct et a été appliqué (voir §11 mis à jour du R280) ;
- `pseudophakicParaxialScale.js` est bien **dormant** : vérifié, aucune
  référence hors de ses deux propres tests, absent d'`index.html` ;
- l'incomplétude du pack R280 est réelle et chiffrée : **82 des 129 scripts**
  référencés par `index.html` en étaient absents ;
- le diagnostic sur le résidu MTF grande pupille, et la voie pupille de sortie
  comme levier le plus plausible, ne sont pas remis en cause par cette note.
