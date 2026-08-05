# R272 — Le critère d'évaluation : ce qu'il est vraiment, et ce qu'il change

Question posée : *le critère est-il optique (donc PSF) ou simplement une
comparaison de cylindre calculé ?*

## 1. Ce que faisait R271 — à corriger

Le harnais R271 utilisait un évaluateur **de substitution** :

```
cyl = cylindre Z2 résiduel du champ total (cornée@IOL + candidat torique)
score = exp( −cyl² / 2·(0,25)² )
```

C'est une fonction monotone décroissante du **cylindre résiduel seul**. Aucune
PSF, aucune FFT, aucune HOA prise en compte. De plus, l'arbitre utilisé
(« résidu sur le champ physique ») est **exactement la quantité que l'optimiseur
v1 minimisait sur ce même champ** : la victoire de v1 y était en partie
structurelle. La conclusion « 31/31 » de R271 mesure donc une chose précise —
*quel candidat annule le mieux l'astigmatisme au plan IOL* — et rien de plus.

## 2. Découverte : l'application n'utilise pas non plus de critère PSF

En inspectant `_proxyEvaluator` (`src/ui/toricOptimizerTab.js`), l'évaluateur
réellement utilisé par le Toric Optimizer d'AItoric est :

```
projection des modes bas ordre (piston, tilt x/y, défocus) sur le disque
→ σ = RMS du front d'onde résiduel
→ φ = 2πσ/λ
→ Strehl = 1/(1+φ²)      (Maréchal étendu, borné)
   MTFa   = 1/(1+0,7φ²)
   EE     = 0,4 + 0,6·Strehl
```

C'est un **Strehl analytique dérivé du RMS**, pas une PSF calculée par FFT. Le
sweep torique d'AItoric 3 comme d'AItoric 4 n'exécute **aucune FFT**. C'est un
choix défendable (rapidité : ~1300 évaluations par run, monotonie identique pour
de petites aberrations) mais il faut le savoir : il est plus général que mon
critère R271 — il voit toutes les aberrations résiduelles, HOA comprises — sans
être une vraie métrique image.

Les PSF/MTF réelles n'interviennent qu'**en aval** : through-focus, affichage,
convolution d'optotypes.

## 3. R272 — la comparaison refaite proprement

Protocole, sans circularité :

1. **Optimisation** des deux modèles avec l'évaluateur **réel de l'application**
   (portage verbatim de `_proxyEvaluator`) — c'est ce que fait AItoric.
2. **Jugement** des deux candidats obtenus par un critère qu'**aucun des deux
   n'a optimisé** : PSF calculée par les **kernels FFT de production**
   (`psfFromWavefront` → `strehlRatio` contre la limite de diffraction sur le
   même support, + aire MTF 5–50 c/mm par `sampleMTFa`), sur le champ physique
   au plan IOL, après une seule suppression piston/tilt/défocus.

31 cornées Pentacam réelles, pupille 3 mm, λ 555 nm.

### Résultats

| grandeur | médiane | min | max |
|---|---:|---:|---:|
| Δ cylindre v1 − legacy (D) | +0,064 | −0,168 | +2,05 |
| **Δ Strehl mesuré (%)** | **+0,39** | **−19,2** | **+18,2** |
| Δ aire MTF (%) | +0,06 | −3,2 | +8,3 |
| cylindre résiduel legacy (D) | 0,093 | 0,014 | 2,169 |
| cylindre résiduel v1 (D) | 0,007 | 0,000 | 0,081 |

**v1 meilleur : Strehl 20/31, aire MTF 21/31.**

### Par type de cornée

| groupe | n | Δcyl méd | Δ Strehl méd | Δ Strehl max | Strehl méd legacy → v1 |
|---|---:|---:|---:|---:|---|
| régulière | 14 | +0,073 | **+1,46 %** | +15,1 % | 0,532 → 0,578 |
| irrégulière (KC/HOA) | 12 | +0,195 | +0,67 % | +18,2 % | 0,069 → 0,066 |
| post-chirurgie | 5 | −0,013 | **−3,54 %** | −19,2 % | 0,093 → 0,085 |

Gains les plus nets : Normal 5 (+15,1 %), Normal 6 (+14,7 %), Astig OS
(+14,5 %), KC OS (+18,2 %), KC OD (+16,4 %) — tous des cornées à cylindre
franc, où le candidat legacy sous-corrige.

Pertes : Shimon Preop OD (−19,2 %), HOA OS (−18,0 %), KC CXL OD (−13,8 % mais
aire MTF **+1,7 %**).

## 4. Le point important : minimiser le cylindre ≠ maximiser la netteté

Le cylindre résiduel de v1 est systématiquement plus faible (médiane
0,093 → 0,007 D) — et pourtant le Strehl ne suit pas toujours. La raison est
physique : quand les HOA dominent (kératocône, post-LASIK), l'astigmatisme
résiduel n'est plus le facteur limitant, et un léger astigmatisme résiduel peut
**compenser partiellement** une aberration d'ordre supérieur. Annuler
parfaitement le cylindre peut alors dégrader légèrement le pic de PSF.

Cela ne remet pas en cause la validité du transport : **la magnitude du cylindre
au plan IOL est plus juste avec v1** (validée en externe contre Zemax à
±0,02 D). Mais « quel cylindre torique donne la meilleure image » est une
question différente, dépendante du critère, et le classement s'inverse sur
quelques cornées très aberrées.

## 5. Conséquences pratiques

- Sur **cornée régulière** — le périmètre clinique du torique — v1 est meilleur
  sur les deux critères, de façon cohérente (+1,5 % de Strehl médian, jusqu'à
  +15 %). C'est le domaine validé en externe.
- Sur **cornée très aberrée**, le choix du critère devient déterminant. Aucune
  des deux versions n'est « la bonne » par construction : il faudrait un critère
  image explicite (Strehl mesuré, aire MTF, ou VSOTF) **dans le sweep**, pas un
  proxy RMS.
- Piste concrète pour la suite : proposer dans le Toric Optimizer un mode
  d'évaluation **PSF réelle** (les kernels existent et sont déjà utilisés ici),
  au moins pour le replay des meilleurs candidats — le coût FFT n'est acceptable
  que sur quelques candidats, pas sur les 1300 du sweep.

## Reproduire

```bash
node tools_v1/r272_psf_criterion_compare.js                    # 31 yeux
R272_SKIP=11 R272_MAX=11 node tools_v1/r272_psf_criterion_compare.js
```

Données : `tools_v1/out/r272_merged.json`.
