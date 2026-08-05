# AItoric5 R449 — bundle IOL plane avec ancre historique

Date : 2026-08-04

## Décision

La propagation physique reste le **true-ray bundle au plan de l’IOL**. Le choix clinique du cylindre et de l’axe reste ancré sur la méthode historique validée. Le résultat historique est ensuite réévalué avec le champ bundle, l’implant de base rééchantillonné sur la même grille et l’évaluateur PSF/MTF complet.

Un optimum bundle global et non contraint ne peut pas devenir une prescription. Les candidats bundle locaux restent diagnostiques.

## Origine de la discordance majeure

Le champ bundle lui-même n’était pas en désaccord avec le cylindre historique. Sur `demo_normal5`, par exemple :

- champ bundle Z2 : environ 5,14 D @ 88° ;
- recommandation historique : 4,76 D @ 86° ;
- optimum PSF/MTF global non contraint : 8,60 D @ 2° ;
- cylindre résiduel de cet optimum : 13,71 D ;
- gain MTFa : seulement environ 0,00019.

L’écart provenait donc d’un optimum parasite de la fonction MTF en présence des HOA et de la phase résiduelle de l’implant, pas d’une inversion physique du bundle. Une recherche globale 0–180° sans contrainte sur le vecteur Z2 pouvait exploiter de faibles interactions de phase et préférer une solution cliniquement incohérente.

## Gate non contraint R448

31 yeux évaluables :

- médiane |Δ cylindre| : 1,70 D ;
- P95 |Δ cylindre| : 6,02 D ;
- médiane Δ axe : 32,87° ;
- P95 Δ axe : 84,91° ;
- MTF non inférieure : 18/31 ;
- changement de palier commercial : 23/31.

Conclusion : échec, pas de bascule clinique vers l’optimum bundle brut.

## Gate hybride R449 v3

Contrat expérimental :

- ancre historique ;
- recherche locale bornée à ±0,50 D et ±10° ;
- résiduel Z2 candidat ≤ résiduel historique + 0,10 D ;
- gain MTFa rejoué ≥ 0,0005 ;
- aucune régression MTFa ;
- tout changement de palier commercial doit aussi réduire le résiduel Z2 ;
- sinon repli exact sur l’historique.

Résultat sur 31 yeux évaluables, avec un cas exclu pour couverture Pentacam insuffisante :

- médiane |Δ cylindre| : 0 D ;
- P95 |Δ cylindre| : 0,45 D ;
- maximum |Δ cylindre| : 0,50 D ;
- médiane Δ axe : 0° ;
- P95 Δ axe : 8,10° ;
- maximum Δ axe : 10° ;
- aucune régression MTFa : 31/31 ;
- changements de palier commercial : 2/31 ;
- tous les gates prédéfinis : PASS.

## Contrat déployé, plus conservateur

La version installée n’autorise pas encore les deux changements de palier issus du raffinement expérimental. Elle applique une règle plus stricte :

1. sélection du cylindre et de l’axe par la méthode historique ;
2. transport du champ cornéen par le true-ray bundle jusqu’au plan optique de l’IOL ;
3. conversion explicite `W clinique = -OPL` vers la convention historique de l’optimiseur ;
4. rééchantillonnage de l’implant mesuré sur la grille bundle ;
5. évaluation PSF/MTF du candidat historique sur ce système physique ;
6. conservation de l’optimum bundle local comme diagnostic interne uniquement ;
7. repli sur l’historique si un élément du contrat physique manque.

Le choix clinique est donc bit-identique à la méthode historique, tandis que la propagation et l’évaluation physiques utilisent le bundle.

## Vérifications

- syntaxe JavaScript : PASS ;
- contrats ray-bundle par défaut : PASS ;
- contrat minimal bundle/historique : PASS ;
- R268 anti-double-propagation : 25/25 PASS ;
- matrice R269 : PASS ;
- totalité des gates v1 R266–R296 : PASS.

