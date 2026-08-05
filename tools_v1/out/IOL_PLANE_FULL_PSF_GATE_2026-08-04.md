# AIOLtoric5 — gate symétrique PSF/MTF avant promotion du bundle IOL-plane

Date : 2026-08-04

## Question

Le transport `iol_plane_raybundle` peut-il remplacer définitivement le chemin
historique pour la prescription torique si les deux branches utilisent le même
évaluateur PSF/MTF complet ?

## Contrat prédéfini

- mêmes 31 cornées Pentacam exploitables ;
- pupille 3,5 mm, grille 128 × 128 ;
- même Asphina 409M 20 D axisymétrique, échantillonnée séparément sur la grille
  propre de chaque branche ;
- même pose coaxiale et même recherche `seeded_guarded` ;
- même évaluateur de production `toricEvaluatorFull.makeOpticalEvaluator`
  (PSF FFT, pire méridien MTFa, pondération CSF) ;
- branche historique : OPD cornéenne au plan cornéen puis propagation
  ray-slope/Q par l'optimiseur ;
- branche bundle : transport vrai rayon une fois jusqu'à l'ELP optique,
  retour explicite à la convention OPD de l'optimiseur, ELP interne = 0 et Q
  neutralisé.

Seuils fixés avant lecture des résultats : médiane |Δ cylindre| ≤ 0,15 D,
P95 ≤ 0,50 D, médiane Δ axe ≤ 2° et P95 ≤ 10° pour les corrections ≥ 0,75 D,
aucune régression de la MTF physique, changements de pas commercial ≤ 10 %.

## Résultat

31 yeux ont été analysés ; un 32e fichier a été rejeté par le parseur pour
couverture cornéenne insuffisante (88,5 %).

| Critère | Observé | Seuil | Gate |
|---|---:|---:|---|
| médiane |Δ cylindre| | 1,70 D | ≤ 0,15 D | échec |
| P95 |Δ cylindre| | 6,02 D | ≤ 0,50 D | échec |
| médiane Δ axe | 32,87° | ≤ 2° | échec |
| P95 Δ axe | 84,91° | ≤ 10° | échec |
| bundle MTF non inférieure | 18/31 | 31/31 | échec |
| changements de pas 0,75 D | 23/31 | ≤ 3/31 | échec |

L'échec persiste dans toutes les classes de cylindre cornéen, y compris
< 1,5 D (médiane |Δ cylindre| 0,90 D ; 10 changements de pas sur 17).

## Diagnostic mécanistique

Sur `demo_normal5`, le Z2 du champ bundle est cohérent : 5,14 D @ 88°, la
carte Asphina apporte seulement 0,0013 D de Z2. Le résultat historique est
4,76 D @ 86°, tandis que l'optimisation PSF/MTF bundle choisit 8,60 D @ 2°.

Évaluation sur le même champ bundle :

| Candidat | Z2 résiduel | MTFa |
|---|---:|---:|
| historique 4,76 D @ 86° | 0,54 D | 0,00911 |
| optimum PSF/MTF bundle 8,60 D @ 2° | 13,71 D | 0,00930 |
| annulation Z2 5,14 D @ 88° | ~0 D | 0,00835 |

Le critère MTFa gagne donc seulement 0,00019 en préférant un résidu
astigmatique physiquement énorme. Cela démontre que l'objectif PSF/MTF non
contraint possède ici des optima parasites/aliasés et ne peut pas, seul,
arbitrer une prescription torique. Le champ transporté et son Z2 ne sont pas
la cause immédiate de cette sélection aberrante.

## Décision

**NO-GO : le bundle IOL-plane ne devient pas la recommandation opératoire.**

Le choix par défaut dans l'interface reste visible comme transport d'ingénierie,
mais `toricCouplingValidated` reste faux et le résultat historique protégé
continue d'alimenter la prescription. Aucun basculement silencieux n'est fait.

Avant une nouvelle tentative, il faut définir puis valider une fonction objectif
hybride : PSF/MTF + contrainte de plausibilité issue du vecteur Z2 physique
(ou pénalisation explicite du cylindre résiduel), avec recherche bornée autour
du seed physique et garde anti-minimum parasite. Ce changement concerne aussi
la robustesse de l'évaluateur historique ; il doit faire l'objet d'un gate
séparé avant toute promotion clinique.

## Artefacts

- runner : `tools_v1/r448_full_psf_bundle_gate.js` ;
- cohorte : `tools_v1/out/r448_full_psf_bundle_gate_31eyes.json` ;
- diagnostic ciblé : `tools_v1/out/r448_full_psf_bundle_gate_demo_normal5.json`.
