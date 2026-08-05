# AstigLab (AITORIC2) — Demande d'audit complet

**Commanditaire** : Pr Damien Gatinel · gatinel@gmail.com
**Date** : 7 juin 2026
**Objet** : Audit indépendant et complet de l'application AstigLab / pipeline AIOLSci
**Code de référence** : `CODES VALIDES/AITORIC/AITORIC2`
**Type de demande** : audit externe couvrant l'exactitude scientifique, la qualité du code, la fiabilité clinique et la sécurité/conformité.

---

## 1. Contexte et objectif

AstigLab est un poste de travail d'optimisation torique d'implants intraoculaires (IOL), bâti sur le pipeline optique **AIOLSci**. L'application fonctionne entièrement côté navigateur (Chrome / Edge / Safari), sans serveur, à partir de `index.html`. Elle prend en entrée une cornée mesurée (Pentacam, MS-39, Anterion, Scansys, OPDScan), un ou plusieurs implants, et des paramètres biométriques, puis produit une recommandation torique (cylindre en D, axe en degrés) au plan IOL, accompagnée de cartographies et d'analyses différentielles.

Le code a déjà fait l'objet de nombreux cycles de correction internes (« Rounds » 18 → 36+) et de plusieurs audits ciblés (cf. `_audit_reports/` et les fichiers `AUDIT_EXTERNE_*.md`). L'objectif de la **présente demande** n'est pas de corriger un bug isolé, mais d'obtenir une **revue indépendante et exhaustive** de l'ensemble, afin de :

1. confirmer (ou infirmer) l'**exactitude scientifique** des calculs optiques et des conventions ;
2. évaluer la **qualité, la robustesse et la maintenabilité** du code ;
3. mesurer la **fiabilité clinique** et la **traçabilité** des résultats produits ;
4. identifier les **risques de sécurité et les enjeux de conformité** liés à un logiciel à visée potentiellement médicale.

L'auditeur est explicitement encouragé à remettre en cause les hypothèses du code, y compris celles considérées comme « validées » par les rounds précédents.

---

## 2. Périmètre technique

| Élément | Détail |
|---|---|
| Langage principal | JavaScript (ES modules), exécution navigateur sans build serveur |
| Volume | ~116 fichiers `.js`, ~92 000 lignes dans `src/` |
| Point d'entrée | `index.html` (~220 Ko), bootstrap `src/ui/bootstrap.js` / `src/ui/astigLabBoot.js` |
| Outillage | scripts Python/shell dans `tools/` (import implants, build monolithe, obfuscation, export) |
| Tests | `tests/` (13 fichiers « contract »), `src/tests/nodeTests.js` (~4 000 lignes) |
| Données embarquées | 21 cornées Pentacam anonymisées (`src/data/exampleEyesData.js`) |

Répartition indicative du code source :

| Dossier | Fichiers | Lignes (approx.) | Rôle |
|---|---|---|---|
| `src/ui/` | 19 | 27 500 | Interface, onglet Toric Optimizer, calibration, bootstrap |
| `src/core/` | 29 | 14 200 | Pipeline optique, Zernike, FFT, optique, pose IOL, torique |
| `src/analysis/` | 13 | 14 000 | Optimiseur torique, impact HOA, robustesse à la distance |
| `src/render/` | 16 | 13 400 | Visualisations cornée, PSF/MTF, scène de conduite nocturne |
| `src/metrics/` | 13 | 8 100 | Qualité d'image, ROI, observateur template, scoring |
| `src/io/` | 10 | 5 300 | Parsers tomographes, export Zemax |
| `src/tests/` | 4 | 4 550 | Suite de tests node |
| autres (`calibration`, `data`, `config`, `state`, `support`) | — | ~4 000 | — |

---

## 3. Axe 1 — Exactitude scientifique et optique

C'est l'axe le plus critique : une erreur de signe, de convention d'axe ou d'échelle peut produire une recommandation torique cliniquement fausse tout en paraissant plausible.

### 3.1 Conventions d'axes et de signes
- Vérifier la cohérence **de bout en bout** des conventions d'axes : axe cornéen (K1/flat axis), axe de l'astigmatisme, axe de l'IOL torique, repère polaire de la carte demi-disque. La convention « Pentacam *Cornea Front Axis = K1 / flat axis* » (Round 22) doit être tracée depuis le parser jusqu'à l'affichage et l'export.
- Confirmer l'absence de double comptage de la toricité (la cornée porte l'astigmatisme, l'IOL le compense) et la gestion des astigmatismes direct / inverse / oblique.
- Auditer les transformations d'orientation entre repère patient (TABO), repère écran (Plotly polar, `sector [0,180]`) et repère d'export Zemax (orientation Y, Round 21).

### 3.2 Pipeline optique
- Revue de `src/core/opticsPipeline.js`, `psfMtf.js`, `optics.js`, `simulation.js` : `psfFromWavefront`, `mtfFromPsf`, `computeOpticalMetricsAtVergence`, soustraction du défocus, apodisation Stiles-Crawford, mode polychromatique, mise à l'échelle du faisceau cornée→IOL.
- Vérifier la **propagation de Zernike** (`zernike.js`, `zernikePropagationPipeline.js`, `zernikePropagationDaiTable1.js`, `gatinelBases.js`) : normalisation (OSA/ANSI vs Noll), redimensionnement de pupille (table de Dai), gestion du masque et des dérivées « mask-aware ».
- Auditer la **FFT** (`fft.js`, `fftConvolve.js`) : échantillonnage, zéro-padding, échelle physique (mm ↔ cycles/degré), repliement (aliasing).

### 3.3 Optimiseur torique et prédicteurs
- `src/analysis/toricOptimizer.js` et `src/ui/toricOptimizerTab.js` : critère de coût optimisé, balayage (cylindre × axe), multi-métrique de la colonne « verdict », robustesse à la distance (`distanceRobustness.js`), balayage pupillaire.
- **Prédicteur ELP Gatinel** (4 modèles auto-sélectionnés) : domaines de validité, sélection automatique du modèle, comportement sur cornées irrégulières (cf. tests `test_gatinelELP_r72/r73`).
- Provenance et utilisation des **simK** issus du Pentacam (`simKFromElevation.js`, bloc `[GENERAL DATA]` du CUR.CSV) : reconstruction depuis l'élévation vs valeurs constructeur.

### 3.4 Validation numérique attendue
- Indiquer pour chaque module les **invariants vérifiables** (énergie PSF conservée, MTF(0)=1, symétries attendues sur cornée sphérique, cas torique pur).
- Confronter au moins 3 cas de référence (cornée normale, astigmatisme régulier fort, post-LASIK) à un calcul indépendant (Zemax/OpticStudio ou implémentation tierce) lorsque c'est possible.

---

## 4. Axe 2 — Qualité du code et architecture

### 4.1 Architecture
- Évaluer la séparation des responsabilités entre `core` / `analysis` / `render` / `ui`, et le couplage avec l'héritage AIOLSci (onglets « legacy » conservés cachés dans le DOM pour ne pas casser le bootstrap — cf. `README.md`).
- Examiner le mécanisme de boot (`bootstrap.js`, `astigLabBoot.js`, `configBridge.js`) et les dépendances implicites entre l'ordre de chargement des modules et l'état global (`src/state/`).
- Apprécier le `app-monolith.js` et le pipeline de build (`tools/build_monolith.py`, `build_protected.py`, `obfuscate_core.py`) : reproductibilité du build, divergence possible entre source modulaire et monolithe livré.

### 4.2 Robustesse et gestion d'erreurs
- Comportement face à des entrées invalides ou partielles (quadruplet Pentacam incomplet, fichiers implants malformés, paramètres biométriques hors domaine).
- Recenser les ~48 `console.log` résiduels et les 3 marqueurs `TODO/FIXME/HACK` ; signaler les chemins d'échec **silencieux** (la suppression de l'« auto-injection monofocal synthétique » est citée comme ancienne source d'échecs silencieux).
- Vérifier l'absence d'états globaux mutables partagés susceptibles de produire des résultats dépendants de l'historique de la session.

### 4.3 Tests
- Évaluer la **couverture réelle** des 13 tests « contract » + `nodeTests.js` : quels modules critiques (optimiseur, Zernike, FFT, ELP) sont couverts, lesquels ne le sont pas.
- Confirmer que le « sanity check » `node --check` documenté ne valide que la syntaxe, pas le comportement ; recommander une stratégie de tests de non-régression numérique.
- Proposer un cadre de tests automatisés (runner, CI) — aucun `package.json` / configuration de runner n'a été détecté à la racine.

### 4.4 Lisibilité et maintenabilité
- Identifier les fichiers à complexité excessive (ex. `toricOptimizerTab.js` ~9 900 lignes, `calibrationTool.js` ~9 300 lignes) et proposer un découpage.
- Cohérence du style, documentation des fonctions à fort contenu mathématique, dette technique prioritaire.

---

## 5. Axe 3 — Fiabilité clinique et traçabilité

- **Reproductibilité** : un même jeu d'entrées produit-il systématiquement la même recommandation (cylindre, axe), indépendamment de l'ordre des actions de l'utilisateur, du navigateur et de la session ?
- **Traçabilité de la donnée** : chaque valeur affichée doit pouvoir être reliée à sa source (mesure importée vs valeur recalculée vs hypothèse par défaut). Auditer en particulier la provenance des simK et des paramètres ELP.
- **Garde-fous cliniques** : blocage documenté des profils EDOF / multifocaux / déjà toriques en mode optimisation torique — vérifier qu'il est effectif et qu'aucun contournement ne l'invalide.
- **Domaines de validité** : signalement à l'utilisateur lorsque les entrées sortent du domaine validé (cornées très irrégulières, kératocône, post-chirurgie réfractive).
- **Présentation des résultats** : risques de mauvaise interprétation de la carte demi-disque, des unités, des conventions d'axe affichées ; cohérence entre l'optimum numérique et le rendu graphique (historique de bugs sur l'origine de l'axe polaire).
- **Anonymisation** : confirmer que les 21 cornées de démonstration et tout exemple embarqué sont effectivement anonymisés (aucune donnée patient identifiante résiduelle dans le code, les fichiers de données ou les archives `.zip`).

---

## 6. Axe 4 — Sécurité et conformité (dispositif médical)

> ⚠️ Cet axe relève d'une **évaluation préliminaire de risques**, pas d'une certification réglementaire. L'auditeur précisera ses limites et recommandera, le cas échéant, une expertise réglementaire dédiée.

- **Statut réglementaire** : un logiciel qui recommande un cylindre et un axe d'implant torique est susceptible de relever du **dispositif médical logiciel** (MDR 2017/745 en UE, FDA SaMD aux US). Évaluer si l'usage prévu (aide à la décision vs simple démonstrateur/recherche) déclenche des obligations, et recommander la qualification et la classe probable.
- **Gestion des risques** : esquisse d'analyse type ISO 14971 (dangers liés à une recommandation erronée, défaillance silencieuse, mauvaise saisie), et mention de la pertinence d'IEC 62304 pour le cycle de vie logiciel.
- **Sécurité applicative** : surface d'attaque côté client (parsing de fichiers utilisateur, injection via noms de fichiers/identifiants — cf. scripts `fix_*_in_ids_*`), dépendances tierces dans `vendor/` (Plotly et autres : versions, vulnérabilités connues, intégrité).
- **Confidentialité** : traitement local des données patient (aucune transmission serveur à confirmer), persistance éventuelle (stockage navigateur, exports), traces dans la console.
- **Protection du code** : pertinence et limites de l'obfuscation (`obfuscate_core.py`, `build_protected.py`) au regard de la traçabilité et de l'auditabilité réglementaire.

---

## 7. Méthodologie attendue

1. **Revue statique** du code source par module, en suivant les axes 1 à 4.
2. **Exécution** de l'application sur les 21 cornées de démonstration + cas limites fournis, avec captures et relevés.
3. **Vérification numérique indépendante** d'au moins 3 cas de référence (cf. § 3.4).
4. **Revue des tests** existants et exécution (`node --check`, `nodeTests.js`, tests « contract »).
5. **Hiérarchisation des constats** par gravité.

---

## 8. Livrables attendus

1. **Rapport d'audit** structuré par axe, avec pour chaque constat : description, fichier/fonction/ligne, gravité, impact clinique potentiel, recommandation.
2. **Registre des constats** priorisé selon la grille ci-dessous.
3. **Synthèse exécutive** (1–2 pages) destinée à une lecture non technique.
4. **Liste d'actions correctives** recommandées, avec estimation d'effort.
5. (Optionnel) Cas de test numériques de référence réutilisables.

### Grille de gravité

| Niveau | Définition |
|---|---|
| **Bloquant** | Résultat cliniquement faux, perte de données, ou risque patient direct |
| **Majeur** | Erreur de calcul dans un cas non rare, défaillance silencieuse, faille exploitable |
| **Mineur** | Imprécision limitée, robustesse insuffisante sur cas rare |
| **Cosmétique / dette** | Lisibilité, maintenabilité, sans impact sur les résultats |

---

## 9. Questions ouvertes prioritaires

1. Les conventions d'axe sont-elles **rigoureusement** cohérentes du parser à l'export Zemax, sans aucune inversion résiduelle ?
2. L'optimiseur torique converge-t-il vers un optimum **unique et correct**, ou des minima locaux / artefacts de discrétisation sont-ils possibles ?
3. Le prédicteur ELP Gatinel se comporte-t-il correctement **hors domaine** (cornées irrégulières) — alerte ou extrapolation silencieuse ?
4. Existe-t-il des chemins où une entrée invalide produit un résultat **plausible mais faux** sans avertissement ?
5. Le monolithe / build obfusqué livré est-il **strictement équivalent** à la source modulaire auditée ?
6. Quel est le statut réglementaire le plus probable de l'outil au regard de son usage prévu ?

---

## 10. Éléments fournis à l'auditeur

- Code source complet `AITORIC2/` (`src/`, `tools/`, `tests/`, `vendor/`, `index.html`).
- 21 cornées Pentacam anonymisées embarquées.
- Historique des audits internes : `_audit_reports/AUDIT_RAPPORT_ROUND{20,21,22}_*.md`.
- Demandes d'audit ciblées antérieures : `AUDIT_EXTERNE_*.md`, `AUDIT_SYNCHRO_ASTIGLAB.md`.
- `README.md` (architecture, historique des rounds, procédure d'usage).

---

*Document préparé pour transmission à un auditeur indépendant. Toute hypothèse du code peut et doit être remise en cause.*
