# R284 — Mesure de l'échelle de vergence : ce que fait réellement la v1

**Statut** : mesure, pas encore correction. Elle **reformule** le lot P0-2 et
**invalide l'interprétation** que j'avais donnée en R277 — sans changer les
nombres.

Rejouer : `node tools/r284_probe_vergence_scale.js`

---

## 1. Ce que je cherchais

P0-2 exige un facteur de conversion **calculé**, jamais codé à 1,35. Avant
d'écrire le module, j'ai posé la question préalable : que fait le modèle v1 à
une perturbation de vergence appliquée au plan cornéen ?

Méthode — différence finie symétrique, sur le **vrai** ray bundle :

```
W_cornée(±δ) = W_cornée + 0,5·(±δ)·r²        [µm, r en mm]
     → transport (les modifications cornéennes sont portées par les mêmes rayons)
     → composition
     → lecture du défocus du champ au plan IOL

S_defocus = [D_iol(+δ) − D_iol(−δ)] / (2δ)
```

## 2. Le résultat

| cas | 1/m² attendu par la géométrie | **S_defocus mesuré** | **S_astig mesuré** |
|---|---:|---:|---:|
| toric 7,6/8,0 · 3,49 mm | 1,29467 | **0,999563** | 1,4852 |
| toric 7,6/8,0 · 5,24 mm | 1,27906 | **0,999214** | 1,4674 |
| sph 7,8 · 3,49 mm | 1,30811 | **0,999744** | n/a (bruit) |
| sph 7,8 · 5,24 mm | 1,29467 | **0,999475** | n/a (bruit) |
| toric 7,4/8,2 · 4,00 mm | 1,27906 | **0,998418** | 1,4813 |

Rigoureusement **identique** pour δ = 0,10 / 0,25 / 0,50 D : l'opérateur est
linéaire, ce n'est pas un artefact numérique.

> **Une dioptrie de sphère appliquée à la cornée arrive INCHANGÉE au plan IOL,
> alors qu'une dioptrie de cylindre y est amplifiée ×1,48.**

C'est la mesure directe, et chiffrée, de la **sphère hybride** : la porteuse
sphérique est conservée en repère SOURCE (`_Ssrc`), l'astigmatisme est pris en
repère CIBLE (`_AxT`). Le rapport `S_astig / S_defocus = 1,4825` quantifie
l'incohérence interne. La géométrie du faisceau, elle, dit que **les deux**
devraient valoir ≈ 1,29.

## 3. Ce que cela invalide dans le R277

R277 expliquait l'écart Zemax ainsi :

> *« Zemax applique la vergence devant la pupille, AIOLsci sur les coordonnées
> du champ au plan IOL. Le passage de l'une à l'autre est un facteur d'échelle
> quadratique. »*

**Cette phrase est fausse.** L'axe de vergence d'AIOLsci n'est **pas** à
l'échelle du plan IOL : `S_defocus = 1,000` prouve qu'il est déjà à l'échelle
**cornéenne**, exactement comme celui de Zemax. Il n'y a donc aucune conversion
de plan à faire sur l'axe.

Ce qu'il y a réellement, c'est un **mélange d'échelles à l'intérieur du même
graphe** : un astigmatisme mis à l'échelle du plan IOL (×1,48) tracé sur un axe
de vergence resté à l'échelle cornéenne (×1,00). La séparation lue est donc
surestimée d'un facteur ≈ 1,35 par rapport à un axe cohérent.

## 4. Ce que cela **ne** change **pas**

Les nombres du R277 tiennent, à la virgule près :

| cas | v1 lu | ÷ facteur mesuré | Zemax | écart |
|---|---:|---:|---:|---:|
| 3,0 mm | 3,441 D | ÷ 1,3456 = **2,5572** | 2,540 D | **+0,68 %** |
| 4,5 mm | 3,485 D | ÷ 1,3148 = **2,6506** | 2,594 D | **+2,18 %** |

Le rapport brut v1/Zemax vaut 1,3547 et 1,3435 — très proche des empreintes
mesurées (1,3456 / 1,3148) et du recalage sphérique de l'auditeur (1,355 /
1,348). **Trois méthodes indépendantes convergent sur le même facteur.**

Ce qui change est le **sens** de ce facteur :

| | avant (R277) | après (R284) |
|---|---|---|
| nature | conversion de plan de l'axe de vergence | compensation d'une incohérence d'échelle interne |
| origine | convention d'affichage | construction du modèle (sphère hybride) |
| correction | étiqueter le plan sur les graphes | rendre les deux échelles cohérentes |

Le facteur ≈ 1,35 n'était pas *faux* ; il était **attribué à la mauvaise cause**.
Le corriger par un diviseur d'affichage aurait été un pansement empirique sur un
défaut interne — précisément ce que la consigne « aucun facteur empirique »
interdit.

## 5. Conséquence sur le lot P0-2

Le module de référence de vergence ne doit **pas** diviser par un facteur de
plan. Il doit :

1. **mesurer** `S_defocus` et `S_astig` à chaque run, par la différence finie
   symétrique ci-dessus, et les **exposer** sur le champ ;
2. **signaler** l'incohérence quand `S_astig / S_defocus` s'écarte de 1 au-delà
   d'une tolérance — au lieu de la masquer ;
3. n'offrir la conversion `iol_plane | corneal_equivalent | spectacle_equivalent`
   qu'**à partir de ces deux facteurs mesurés**, et en indiquant explicitement
   que la conversion compense une incohérence connue, pas une convention.

## 6. La vraie correction, et pourquoi elle n'est pas dans la v1

Rendre la sphère cohérente (porteuse sphérique en repère CIBLE, `S_defocus`
= 1/m² ≈ 1,29) supprimerait le facteur : la séparation lue deviendrait
3,441 / 1,29 ≈ 2,67 D, à 5 % de Zemax, sans aucun diviseur.

Mais R251c avait choisi la sphère source pour une raison mesurée : en repère
cible, le défocus est amplifié de ~1/m², ce qui **déplace le meilleur foyer de
plusieurs dioptries hors de la plage balayée** — la PSF redevient un disque flou
dans toutes les colonnes. Le passage à une sphère cohérente exige donc de
recentrer tout le balayage through-focus, ce qui touche l'aval clinique complet.

C'est un changement de **v1.2 ou v2**, pas un patch v1. Il rejoint d'ailleurs la
voie « pupille de sortie » proposée par l'auditeur : une référence sphérique
unique et un seul repère règlent les deux problèmes en même temps.

## 7. Ce qui est acquis

- l'incohérence est désormais **mesurée**, reproductible et chiffrée ;
- elle n'est plus attribuée à une convention d'affichage ;
- le facteur ≈ 1,35 est confirmé par trois méthodes indépendantes ;
- aucun facteur empirique n'a été introduit dans le code.
