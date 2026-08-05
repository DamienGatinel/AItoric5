# AItoric 3 — changements par rapport à AITORIC2

AItoric 3 est une copie d'AITORIC2 (R385) où le **calcul du cylindre IOL optimal**
passe désormais par un évaluateur **réaliste** fondé sur l'image rétinienne
simulée, au lieu du proxy analytique de Maréchal.

## Ce qui change (uniquement le trajet de sélection du cylindre)

L'optimiseur torique note chaque candidat (cylindre, axe) sur :

1. **MTFa du méridien le plus faible** (aire de la MTF le long du pire méridien,
   0–30 c/deg, pondérée CSF) — métrique **orientée**, sensible à l'axe, et
   **non** radialement moyennée (les métriques radiales, aveugles à l'axe, sont
   évitées / faiblement pondérées).
2. **R-score optotype** (`iq.score`, lisibilité d'une rangée ETDRS convoluée par
   la PSF) — c'est la simulation perceptive complète, **déléguée** au pipeline
   d'affichage vivant (`computeConvolvedImageQuality`). Toute amélioration future
   de ce score est donc reprise automatiquement.

Le tout dans le **plan de l'IOL posé** (tilt/décentrement/rotation
personnalisés), sur la **même grille** que le trajet des rayons — cohérence de
référentiel garantie.

Schéma à deux étages : balayage optique rapide plein domaine (étage 1) puis
raffinement R-score local (étage 2).

## Fichiers touchés

| Fichier | Nature |
|---|---|
| `src/analysis/toricEvaluatorFull.js` | **NOUVEAU** — évaluateur + orchestrateur 2 étages |
| `index.html` | +1 balise `<script>` (avant `app-monolith.js`) ; titre → « AItoric 3 » |
| `src/ui/toricOptimizerTab.js` | point d'appel principal routé vers `optimizeToricRealistic` |
| `src/tests/test_aitoric3_realistic_evaluator_smoke.js` | **NOUVEAU** — test de fumée |

Aucun autre fichier n'est modifié : moteur `toricOptimizer.js`, ELP, pose,
cornée, `psfMtf.js`, pipeline optotype — tous **inchangés**.

## Interrupteur

Pour revenir au proxy rapide de Maréchal sans rien décharger, dans la console :

```js
window.__AITORIC3_REALISTIC = false;   // relance de l'optimiseur -> proxy
window.__AITORIC3_REALISTIC = true;    // (défaut) -> évaluateur réaliste
```

## Vérification

Charger l'app, ouvrir la console, coller le contenu de
`src/tests/test_aitoric3_realistic_evaluator_smoke.js` — il vérifie la forme des
sorties et la **sensibilité à l'axe** (worst ≪ best sur astigmatisme pur).

## Réserves

- `computeConvolvedImageQuality` est un global vivant du pipeline (appelé partout
  dans l'app) mais défini dans un module chargé au runtime : si pour une raison
  quelconque il est absent, le R-score bascule à 0 et l'optimiseur retombe sur le
  composite optique orienté (aucun crash).
- L'évaluateur réaliste est plus lourd que le proxy (2 FFT + observateur par
  candidat sur l'étage fin). Prévoir quelques dizaines de secondes par œil.
- Avant exploitation clinique, valider le garde-fou anti-artefact de référentiel
  (un offset d'échantillonnage de 0,3 mm ne doit pas déplacer le cylindre de plus
  de ~0,25 D).
