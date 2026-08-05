# R273 — Les trois grandeurs pupillaires, affichées sans jamais les confondre

Implémenté à l'identique dans **AIOLsci** et **AItoric 4**.
Modules : `src/core/pupilGeometry.js` (calcul pur) + `src/ui/pupilAnnotation.js`
(pont avec l'état de l'app et formatage). Gates : `r273_pupil_geometry_gates.js`
— **28/28**.

## 1. Les trois grandeurs

| grandeur | définition | rôle |
|---|---|---|
| **Pupille d'entrée équivalente au plan cornéen** | ouverture apparente vue de l'extérieur — image virtuelle de l'ouverture irienne à travers la cornée | **inchangée** : c'est la valeur saisie, affichée, et consommée par `buildPupilGrid()` |
| **Ouverture irienne anatomique** | orifice physique de l'iris, dans le plan irien | information clinique complémentaire, estimée |
| **Empreinte du faisceau au plan IOL** | section réelle du faisceau réfracté là où se trouve l'implant | grandeur optique réellement utilisée par la simulation |

Le diamètre affiché **ne change pas** : c'est bien la pupille d'entrée au plan
cornéen, ce que mesurent la clinique et la caméra frontale du Pentacam. Les deux
autres sont ajoutées **en petite police, entre parenthèses**.

## 2. Formules et conventions

**Démagnification vers l'iris** (d mesuré depuis le vertex cornéen antérieur) :

```
µ(d) = 1 − d[m]·K[D] / n_aq            n_aq = 1,336
D_anatomique = D_entrée × µ(d_iris)
D_entrée     = D_anatomique / µ(d_iris)
```

**`d_iris` n'est pas l'ELP.** L'ELP sert à l'empreinte au plan de l'implant ;
la profondeur irienne sert à l'ouverture anatomique. Le module résout
`d_iris` ainsi :

```
ACD Pentacam = "Chamber Height" = endothélium → face antérieure du cristallin
d_iris = ACD + CCT      (référé au vertex cornéen antérieur ; CCT par défaut 0,545 mm)
```

L'hypothèse — plan irien pris à la face antérieure du cristallin, où repose le
bord pupillaire — est **reportée dans le champ `assumption`**, et
`irisPlaneDepth_mm` permet de l'écraser explicitement.

**Ancrage de vérification** : µ(4,40 mm ; 42,9 D) = 0,8587, soit 5,24 mm cornéen
→ 4,50 mm interne et 3,49 → 3,00 mm. C'est exactement la règle ×1,1646 mesurée
dans Zemax, reproduite au 10⁻³ près par le module (gate 2).

## 3. Sémantique de source — jamais de double correction

```js
input: { diameter_mm, source, semantic: 'entrance_pupil' | 'anatomical_iris' | 'unknown' }
```

- `entrance_pupil` → l'anatomique est **démagnifiée** ; la pupille du modèle est
  la valeur saisie telle quelle.
- `anatomical_iris` → la valeur est **conservée** comme anatomique et
  **magnifiée une seule fois** pour obtenir l'équivalent cornéen que
  `buildPupilGrid()` doit consommer. Jamais démagnifiée à nouveau.
- `unknown` → traitée comme pupille d'entrée (convention clinique), **avec un
  avertissement** dans `warnings`.

**Pentacam** : les valeurs proviennent de la caméra frontale (topographie), donc
**pupille d'entrée** → la démagnification s'applique. C'est le réglage par
défaut dans les deux apps. Si une source fournit un jour un diamètre anatomique
vrai (reconstruction 3D Scheimpflug), il suffit de déclarer
`semantic: 'anatomical_iris'` : le module inverse le sens de lui-même.

## 4. Empreinte du faisceau — méthode

**Autoritatif** : ellipse par **moments d'ordre 2** sur les atterrissages réels
des rayons (covariance → valeurs propres → demi-axes = 2√λ). Invariant par
rotation et robuste, contrairement à `max(X)−min(X)` qui dépend de
l'orientation d'échantillonnage et des points aberrants.

Rapportés : diamètre équivalent (√(major·minor)), diamètres principaux, axe,
ratio d'ellipticité, centre monde, décentrement par rapport au centre de l'IOL,
nombre de rayons.

**Cross-check paraxial** (toujours calculé, jamais autoritatif) :
`D_i(d) = D_cornée · |1 − d·K_i/n|` par méridien. Quand le vrai ray bundle n'est
pas disponible, l'estimation paraxiale est affichée **suffixée « est. »**.

Vérifié par les gates : cornée sphérique → ellipticité 1,0000 ; toricité
croissante → ellipticité croissante et **conforme à la prédiction paraxiale à
2 % près** ; grand axe le long du méridien plat ; ELP plus profonde → faisceau
plus petit ; miroir OD/OG → mêmes diamètres, axe miroité ; décentrement
faisceau/IOL exact.

## 5. Affichage

**Annotation compacte** (petite police, gris, entre parenthèses), à côté du
diamètre :

```
pupil 5.00 mm (iris ~4,39 mm · faisceau IOL 4,29 mm (4,31×4,27 @90°))
```

Le `~` marque une estimation paraxiale ; le suffixe `est.` marque une empreinte
faisceau paraxiale (pas de ray bundle disponible pour ce run). Une infobulle
rappelle les trois définitions.

Points d'insertion :

| app | emplacement |
|---|---|
| AIOLsci | titre MTF vs fréquence · légendes des cartes TF/MTF (avec et sans compensation torique) · bandes optotypes · badge d'export GIF |
| AItoric 4 | titre MTF vs fréquence · légendes des cartes TF/MTF · légende optotype de la scène |

**Bloc avancé** (`detailLines()`) pour les diagnostics et les exports :

```
Pupille utilisée par le modèle (entrée équivalente, plan cornéen)  5.00 mm
Ouverture irienne anatomique (estimation paraxiale)               4.39 mm · plan iris 3.75 mm
Empreinte du faisceau au plan IOL                                 4.29 mm équivalent
  diamètres principaux                                            4.31 × 4.27 mm @ 90° · ellipticité 1.009
  décentrement faisceau/IOL                                       0.29 mm (x 0.28, y −0.06)
  plan IOL                                                        4.60 mm
  méthode                                                         second_moment_ellipse_on_true_ray_landings
```

## 6. Garanties

- **Aucun calcul optique n'est modifié.** L'annotation est purement additive et
  ne touche ni la grille pupillaire, ni la PSF, ni l'optimiseur.
- **Ne casse jamais l'affichage** : biométrie absente ⇒ chaîne vide, sans
  exception (vérifié).
- Non-régression : suites de gates vertes des deux côtés, tests AItoric 15/15.

## 7. Limite assumée

L'ouverture anatomique est une **estimation paraxiale scalaire** : elle utilise
K moyen et ignore l'ellipticité de la pupille d'entrée en cas de désalignement
ou d'observation oblique. La littérature Scheimpflug rapporte des
magnifications de l'ordre de 11–16 % selon la profondeur du plan irien, ce que
le modèle reproduit (≈ 12 % pour ACD 3,2 + CCT 0,545 et K 43 D). Pour un usage
strictement anatomique, une mesure 3D reste préférable à l'estimation — et le
module l'accepte directement via `semantic: 'anatomical_iris'`.
