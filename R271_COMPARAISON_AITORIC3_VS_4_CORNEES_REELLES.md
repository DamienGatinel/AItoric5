# R271 — AItoric 3 vs AItoric 4 sur cornées réelles

**31 cornées Pentacam réelles** livrées avec l'application (2 exclues : une
couverture d'élévation à 88,5 % refusée par le validateur clinique, une démo
synthétique). Pupille 3,00 mm, plan IOL = ACD Pentacam + 0,7 mm (par œil),
**même `optimizeToric` de production des deux côtés** — seul le champ cornéen
qui lui est fourni change.

Harnais : `tools_v1/r271_real_corneas_compare.js` · données :
`tools_v1/out/r271_merged.json`

| | AItoric 3 | AItoric 4 |
|---|---|---|
| champ fourni à l'optimizer | OPD au **plan cornéen** | champ **transporté au plan IOL** (ray tracing double surface) |
| conversion de plan | amplification paraxiale Q/beam | portée par la géométrie réelle des rayons |
| Q/beam magnification | active | **neutralisée** (≡ 1, fail-closed) |

## Arbitre sans convention

Pour chaque œil, le candidat torique recommandé par chaque version est
**appliqué au même champ physique** (celui réellement transporté au plan IOL) et
on mesure le cylindre résiduel. C'est indépendant des conventions d'axe et de
plan : plus bas = mieux corrigé.

## Résultats globaux (31 yeux)

| grandeur | médiane | moyenne | max |
|---|---:|---:|---:|
| Δ cylindre v1 − legacy (D) | **+0,064** | +0,183 | **+2,05** |
| Δ axe (°) | 0,26 | 0,52 | 3,92 |
| **résidu du candidat AItoric 3** (D) | **0,093** | 0,210 | 2,169 |
| **résidu du candidat AItoric 4** (D) | **0,007** | 0,012 | 0,081 |

**AItoric 4 laisse un résidu plus faible sur 31/31 yeux** — médiane divisée par
~13 (0,093 → 0,007 D). Rétrécissement médian du faisceau cornée→IOL : 10,3 %.
Ratio médian des cylindres recommandés : **×1,050**.

## Par type de cornée

| groupe | n | Δcyl médian | Δcyl max | résidu legacy | résidu v1 | crans changés |
|---|---:|---:|---:|---:|---:|---:|
| régulière | 14 | +0,073 | +0,45 | 0,075 | 0,004 | 1/14 |
| irrégulière (KC / HOA) | 12 | +0,195 | **+2,05** | 0,190 | 0,017 | **5/12** |
| post-chirurgie (LASIK, MRS) | 5 | −0,013 | −0,17 | 0,039 | 0,008 | 0/5 |

## Par amplitude du cylindre cornéen

| cylindre cornéen | n | Δcyl médian | ratio v1/legacy | résidu legacy | résidu v1 |
|---|---:|---:|---:|---:|---:|
| < 1 D | 13 | +0,036 | ×1,042 | 0,039 | 0,003 |
| 1 – 2,5 D | 8 | +0,091 | ×1,051 | 0,095 | 0,007 |
| > 2,5 D | 10 | +0,230 | ×1,058 | 0,260 | 0,017 |

L'écart croît avec l'astigmatisme : le legacy sous-corrige d'autant plus que le
cylindre est fort, ce qui est cohérent avec l'origine de l'écart (l'amplification
paraxiale sous-estime la conversion réelle vers le plan IOL).

## Impact clinique : changement de cran commercial

Sur une échelle torique à 0,75 D au plan IOL, **6 yeux sur 31 changent de cran** :

| œil | AItoric 3 | AItoric 4 | Δ | résidu |
|---|---:|---:|---:|---|
| Normal OD | 1,03 D | 1,15 D | +1 | 0,113 → 0,004 |
| KC OD | 3,34 D | 3,53 D | +1 | 0,189 → 0,016 |
| KC OD | 3,90 D | 4,15 D | +1 | 0,243 → 0,017 |
| KC OD | 9,34 D | 9,80 D | +1 | 0,471 → 0,036 |
| **KC OS** | **3,80 D** | **5,85 D** | **+3** | **2,169 → 0,022** |
| HOA OS | 10,05 D | 10,25 D | +1 | 0,276 → 0,081 |

Le cas **KC OS** est le plus spectaculaire : le candidat legacy laisse 2,17 D de
cylindre non corrigé au plan IOL, contre 0,02 D pour le candidat v1. Sur une
cornée aussi irrégulière, le modèle paraxial n'est plus valable — c'est
exactement le régime où le transport physique change la décision.

## Lecture

1. **Sur cornée régulière, l'écart est modeste et systématique** : +0,04 à
   +0,45 D, un seul changement de cran sur 14 yeux. AItoric 3 reste globalement
   cohérent dans ce domaine.
2. **Sur cornée irrégulière, l'écart devient cliniquement significatif** :
   5 changements de cran sur 12, dont un de 3 crans. C'est là que le gain est
   réel.
3. **Les axes bougent peu** (médiane 0,26°, max 3,9° sur le cas KC extrême) : le
   changement porte sur la **magnitude**, pas sur l'orientation.
4. **Le sens est constant** (sauf 3 cas post-chirurgie à −0,01/−0,17 D) : le
   legacy sous-étiquette le cylindre au plan IOL.

## Réserves

- Ces chiffres comparent les **candidats recommandés** sur le champ physique ;
  ils ne constituent pas une validation clinique de réfraction postopératoire.
- L'évaluateur utilisé ici est un critère de cylindre résiduel (déterministe,
  sans PSF), volontairement simple pour isoler l'effet du modèle de plan. Un
  sweep complet avec l'évaluateur PSF de l'application peut décaler légèrement
  les optima.
- L'ELP est prise par l'hypothèse documentée ACD + 0,7 mm faute de biométrie
  complète dans les fichiers de démonstration ; l'écart legacy/v1 dépend de
  l'ELP réelle.
- Le domaine irrégulier (KC, post-laser) **n'est pas validé en externe** pour
  le modèle v1 : il montre ici un résidu bien plus faible, mais aucune référence
  Zemax n'existe encore sur ces cornées.

## Reproduire

```bash
node tools_v1/r271_real_corneas_compare.js                 # les 31 yeux
R271_SKIP=11 R271_MAX=11 node tools_v1/r271_real_corneas_compare.js   # par tranches
R271_PUPIL=4.5 node tools_v1/r271_real_corneas_compare.js  # autre pupille
```
