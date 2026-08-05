// src/ui/i18n.js
//
// Extrait de src/app-monolith.js sans modification.
// 5 fonctions (APP=0, DOM=5).
// Liste : T, switchLang, snellenToLogmar, snellenToDecimal, updateAcuityDisplay

// ============================================================
//  I18N SYSTEM
// ============================================================
/* [log removed] */
let currentLang = 'en';

const I18N = {
  en: {
    title: 'Monochromatic optics simulation — Cornea + Multifocal IOL',
    subtitle: 'AItoric 4 — Corneal raytrace + scalar monochromatic diffraction',
    inputFiles: 'Input files',
    pentacamLabel: 'Pentacam (cornea) — semicolon-separated CSV',
    implantLabel: 'Implant (wavefront) — comma-separated CSV',
    configuration: 'Configuration',
    wavelength: 'Wavelength (nm)',
    nAir: 'n air',
    nCornea: 'n cornea',
    nAq: 'n aqueous',
    fEye: 'f eye (mm)',
    gridN: 'Grid N',
    padFactor: 'Pad factor',
    implantSign: 'Implant sign',
    implantScale: 'Implant scale',
    corneaModel: 'Cornea model',
    vergMin: 'Vergence min (D)',
    vergMax: 'Vergence max (D)',
    vergStep: 'Vergence step (D)',
    snellenAcuity: 'Snellen acuity',
    acuityEquiv: 'Snellen {snellen} = decimal {decimal} = logMAR {logmar}',
    pupils: 'Pupils (mm, comma-separated)',
    compareAstig: 'Compare with toric correction (removal of corneal astigmatism Z2±2)',
    correctionFraction: 'Correction fraction:',
    loadDemo: 'Load demo',
    demoLoaded: '✓ Demo loaded',
    loading: 'Loading...',
    runSimulation: 'Run simulation',
    tabConsole: 'Console',
    tabTF: 'Through-Focus',
    tabMatrix: 'Optotype Matrix',
    tabPSF: 'PSF',
    tabPSFMatrix: 'PSF Matrix',
    tabMetrics: 'Metrics',
    tabGlossary: 'Glossary',
    tabToricBenefit: 'Toric Benefit',
    tabHOAImpact: 'HOA Impact',
    tabCentration: 'Centration',
    tabWF: 'Wavefront',
    physBaselineTitle: 'Enable physiological pose',
    physBaselineDesc: 'The eye is not optically centered. Because the fovea sits temporal to the cornea, the line the patient actually sees along \u2014 the <strong>visual axis (VA)</strong> \u2014 does not coincide with the cornea\u2019s <strong>optical axis (OA)</strong>, the line along which the IOL is implanted in the capsular bag. So <em>in vivo</em>, even a perfectly positioned IOL appears tilted and decentred relative to the patient\u2019s direction of gaze.<br><br>To simulate this faithfully, AIOLsci measures the angle <strong>\u03ba</strong> on the topographer / OCT (vertex reflex \u2194 pupil center) and uses it as a clinical proxy of the angle <strong>\u03b1</strong> between OA and VA \u2014 \u03b1 itself is not directly measurable on a live eye.<br><br>The figures below show this geometry : the IOL aligned with OA while VA points to the fovea, and the landmarks <strong>P</strong>, <strong>L</strong>, <strong>V</strong> tracked on the corneal map. <span class="glossaryToggleSpan" style="color:#0f3460;cursor:pointer;text-decoration:underline;">Glossary &rarr; Angle \u03b1</span> for the formal definitions.',
    simTitle: 'Monochromatic optics simulation — Cornea + Multifocal IOL · AItoric 4',
    corneaModelLabel: 'Cornea model',
    pupilsLabel: 'Pupils',
    grid: 'Grid',
    toricCompare: 'Toric comparison',
    correction: 'correction Z2±2',
    pupil: 'Pupil',
    corneaThick: 'Cornea: mean thickness',
    distanceFocus: 'Distance focus',
    bestFocus: 'Best focus',
    retinalSampling: 'Retinal sampling',
    toricAstigRMS: '[TORIC] Astigmatism removed RMS',
    toricDistFocus: '[TORIC] Distance focus',
    toricBestFocus: '[TORIC] Best focus',
    throughFocusTitle: 'Through-focus — pupil',
    throughFocusCompTitle: 'Through-focus — pupil {p} mm — Original vs w/o corneal toricity',
    objectVergence: 'Object vergence (D)',
    value: 'Value',
    original: 'original',
    toric: 'w/o corneal toricity',
    optimizedToric: 'optimized toric correction',
    optotypePupil: 'Optotypes — pupil',
    completed: 'Simulation completed.',
    demoPentacam: '✓ Demo Pentacam — front:',
    demoImplant: '✓ Demo PanOptix Pro —',
    phaseMapTitle: 'Phase maps — pupils at scale',
    corneaOPD: 'Cornea OPD (µm)',
    implantOPD: 'Implant OPD (µm)',
    residualOPD: 'Total residual (µm)',
    psfTitle: 'PSF — Pupil',
    tabCornea: 'Cornea',
    advancedSettings: '⚙️ Advanced settings',
    cylinderUncertainty: 'Cylinder magnitude uncertainty (D):',
    cylinderUncertaintyHint: '(0 = perfect, 0.5 = ±0.5D residual cylinder)',
    axisUncertainty: 'Axis misalignment (°):',
    axisUncertaintyHint: '(0 = perfect alignment, 10 = ±10° rotation)',
    corneaElevationTitle: 'Corneal Elevation Maps',
    anteriorElevation: 'Anterior elevation (µm)',
    posteriorElevation: 'Posterior elevation rel. to front (µm)',
    anteriorElevBFS: 'Anterior elevation vs BFS (µm)',
    posteriorElevBFS: 'Posterior elevation vs BFS (µm)',
    psfScale: 'PSF scale',
    psfLinear: 'Linear',
    psfLog: 'Log10',
    cornea3dTitle: '3D Cornea + IOL',
    cornea3Dtitle: '3D Cornea + IOL',
    anteriorSurface: 'Anterior',
    posteriorSurface: 'Posterior',
  },
  fr: {
    title: 'Simulation optique monochromatique — Cornée + IOL multifocal',
    subtitle: 'AItoric 4 — Raytrace cornéen + diffraction scalaire monochromatique',
    inputFiles: "Fichiers d'entrée",
    pentacamLabel: 'Pentacam (cornée) — CSV séparateur point-virgule',
    implantLabel: 'Implant (wavefront) — CSV séparateur virgule',
    configuration: 'Configuration',
    wavelength: "Longueur d'onde (nm)",
    nAir: 'n air',
    nCornea: 'n cornée',
    nAq: 'n aqueux',
    fEye: 'f œil (mm)',
    gridN: 'Grille N',
    padFactor: 'Pad factor',
    implantSign: 'Signe implant',
    implantScale: 'Échelle implant',
    corneaModel: 'Modèle cornéen',
    vergMin: 'Vergence min (D)',
    vergMax: 'Vergence max (D)',
    vergStep: 'Pas vergence (D)',
    snellenAcuity: 'Acuité Snellen',
    acuityEquiv: 'Snellen {snellen} = décimal {decimal} = logMAR {logmar}',
    pupils: 'Pupilles (mm, séparées par virgules)',
    compareAstig: 'Comparer avec correction torique (retrait astigmatisme cornéen Z2±2)',
    correctionFraction: 'Fraction de correction :',
    loadDemo: 'Charger la démo',
    demoLoaded: '✓ Démo chargée',
    loading: 'Chargement...',
    runSimulation: 'Lancer la simulation',
    tabConsole: 'Console',
    tabTF: 'Through-Focus',
    tabMatrix: 'Matrice Optotypes',
    tabPSF: 'PSF',
    tabPSFMatrix: 'Matrice PSF',
    tabMetrics: 'Métriques',
    tabGlossary: 'Glossaire',
    tabToricBenefit: 'Bénéfice Torique',
    tabHOAImpact: 'Impact HOA',
    tabCentration: 'Centration',
    tabWF: 'Wavefront',
    physBaselineTitle: 'Orientation physiologique de l\u2019IOL (angle \u03b1)',
    physBaselineDesc: 'L\u2019\u0153il n\u2019est pas optiquement centr\u00e9. La fov\u00e9a \u00e9tant situ\u00e9e en temporal de la corn\u00e9e, la droite r\u00e9ellement utilis\u00e9e pour voir \u2014 l\u2019<strong>axe visuel (VA)</strong> \u2014 ne co\u00efncide pas avec l\u2019<strong>axe optique (OA)</strong> de la corn\u00e9e, ligne le long de laquelle l\u2019IOL est implant\u00e9e dans le sac capsulaire. <em>In vivo</em>, m\u00eame une IOL parfaitement centr\u00e9e appara\u00eet donc inclin\u00e9e et d\u00e9centr\u00e9e par rapport \u00e0 la direction du regard du patient.<br><br>Pour simuler cela fid\u00e8lement, AIOLsci mesure l\u2019angle <strong>\u03ba</strong> sur le topographe / OCT (reflet du vertex \u2194 centre pupillaire) et l\u2019utilise comme proxy clinique de l\u2019angle <strong>\u03b1</strong> entre OA et VA \u2014 \u03b1 lui-m\u00eame n\u2019est pas directement mesurable sur un \u0153il vivant.<br><br>Les figures ci-dessous montrent cette g\u00e9om\u00e9trie : l\u2019IOL align\u00e9e sur OA, VA pointant vers la fov\u00e9a, et les rep\u00e8res <strong>P</strong>, <strong>L</strong>, <strong>V</strong> suivis sur la carte corn\u00e9enne. <span class="glossaryToggleSpan" style="color:#0f3460;cursor:pointer;text-decoration:underline;">Glossaire &rarr; Angle \u03b1</span> pour les d\u00e9finitions formelles.',
    simTitle: 'Simulation optique cornée + IOL multifocal · AItoric 4',
    corneaModelLabel: 'Modèle cornéen',
    pupilsLabel: 'Pupilles',
    grid: 'Grille',
    toricCompare: 'Comparaison torique',
    correction: 'correction Z2±2',
    pupil: 'Pupille',
    corneaThick: 'Cornée : épaisseur moy',
    distanceFocus: 'Focus distance',
    bestFocus: 'Meilleur focus',
    retinalSampling: 'Échantillonnage rétinien',
    toricAstigRMS: '[TORIQUE] Astigmatisme retiré RMS',
    toricDistFocus: '[TORIQUE] Focus distance',
    toricBestFocus: '[TORIQUE] Meilleur focus',
    throughFocusTitle: 'Through-focus — pupille',
    throughFocusCompTitle: 'Through-focus — pupille {p} mm — Original vs sans toricité cornéenne',
    objectVergence: 'Vergence objet (D)',
    value: 'Valeur',
    original: 'original',
    toric: 'sans toricité cornéenne',
    optimizedToric: 'correction torique optimisée',
    optotypePupil: 'Optotypes — pupille',
    completed: 'Simulation terminée.',
    demoPentacam: '✓ Démo Pentacam — front :',
    demoImplant: '✓ Démo PanOptix Pro —',
    phaseMapTitle: 'Cartes de phase — pupilles à l\'échelle',
    corneaOPD: 'Cornée OPD (µm)',
    implantOPD: 'Implant OPD (µm)',
    residualOPD: 'Résidu total (µm)',
    psfTitle: 'PSF — Pupille',
    tabCornea: 'Cornée',
    advancedSettings: '⚙️ Paramètres avancés',
    cylinderUncertainty: 'Incertitude magnitude cylindre (D) :',
    cylinderUncertaintyHint: '(0 = parfait, 0.5 = ±0.5D cylindre résiduel)',
    axisUncertainty: 'Désalignement axe (°) :',
    axisUncertaintyHint: '(0 = alignement parfait, 10 = ±10° de rotation)',
    corneaElevationTitle: 'Cartes d\'élévation cornéenne',
    anteriorElevation: 'Élévation antérieure (µm)',
    posteriorElevation: 'Élévation postérieure rel. face ant. (µm)',
    anteriorElevBFS: 'Élévation antérieure vs BFS (µm)',
    posteriorElevBFS: 'Élévation postérieure vs BFS (µm)',
    psfScale: 'Échelle PSF',
    psfLinear: 'Linéaire',
    psfLog: 'Log10',
    cornea3dTitle: 'Cornée 3D + IOL',
    cornea3Dtitle: 'Cornée 3D + IOL',
    anteriorSurface: 'Antérieure',
    posteriorSurface: 'Postérieure',
  }
};

function T(key) { return I18N[currentLang][key] || key; }

// R52a — Dynamic label for the "toric" series in renderers. The internal
// modeKey stays 'toric' (used as a dict key in many places), but the human-
// readable label depends on which RUN triggered the simulation :
//   * `APP.appState.lastRunToricTag === 'optimized toric correction'`
//          → label = "Optimized" / "Optim."
//   * otherwise (normal Run simulation / Toric Benefit run)
//          → label = "w/o CT" / "w/o corneal toricity"
//                       (or the French equivalent if currentLang === 'fr')
//
// `short` flag : true  → fits inside narrow PSF / scene cells (≤ 8 chars)
//                false → full label for plot legends / column headers.
function toricSeriesLabel(short) {
  var tag = '';
  try {
    if (typeof APP !== 'undefined' && APP.appState && APP.appState.lastRunToricTag) {
      tag = String(APP.appState.lastRunToricTag);
    }
  } catch (_) {}
  if (tag === 'optimized toric correction') {
    return short ? 'Optim.' : (currentLang === 'fr' ? 'Correction torique optimisée' : 'Optimized toric correction');
  }
  if (currentLang === 'fr') return short ? 'sans T.C.' : 'sans toricité cornéenne';
  return short ? 'w/o CT' : 'w/o corneal toricity';
}
if (typeof window !== 'undefined') window.toricSeriesLabel = toricSeriesLabel;

function switchLang(lang) {
  currentLang = lang;

  document.querySelectorAll('[data-i18n]').forEach(node => {
    const el = /** @type {HTMLElement} */ (node);
    const key = el.dataset.i18n || '';

    if (el.tagName === 'INPUT') {
      const input = /** @type {HTMLInputElement} */ (el);
      if (input.type === 'button' || input.type === 'submit') {
        input.value = T(key);
        return;
      }
    }

    el.textContent = T(key);
  });

  document.querySelectorAll('[data-i18n-html]').forEach(node => {
    const el = /** @type {HTMLElement} */ (node);
    const key = el.dataset.i18nHtml || '';
    const val = T(key);
    if (!val || val === key) return;

    const glossaryLink = /** @type {HTMLElement|null} */ (el.querySelector('#glossaryToggleSpan'));
    el.innerHTML = val;
    if (glossaryLink && !el.querySelector('#glossaryToggleSpan')) {
      el.appendChild(glossaryLink);
    }
  });

  document.title = 'AItoric 4 — ' + T('title');
  // GPT8-P2.1 (round-10 GPT-5.5 audit, 2026-05-08) — guard the
  // call-site, since `updateAcuityDisplay` and `renderGlossary` may
  // not be defined when this file runs in the audit package (no
  // monolith). Prevents ReferenceError on language switch.
  if (typeof updateAcuityDisplay === 'function') {
    try { updateAcuityDisplay(); } catch (e) { /* non-fatal */ }
  }
  if (typeof renderGlossary === 'function') {
    try { renderGlossary(); } catch (e) { /* non-fatal */ }
  }
}

function snellenToLogmar(snellen) {
  const parts = snellen.split('/');
  return Math.log10(parseFloat(parts[1]) / parseFloat(parts[0]));
}

function snellenToDecimal(snellen) {
  const parts = snellen.split('/');
  return parseFloat(parts[0]) / parseFloat(parts[1]);
}

function updateAcuityDisplay() {
  const snEl = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgSnellen'));
  const sn = snEl ? snEl.value : '20/20';
  const logmar = snellenToLogmar(sn);
  const decimal = snellenToDecimal(sn);
  const tmpl = T('acuityEquiv');
  /** @type {HTMLElement} */ (document.getElementById('acuityEquiv')).textContent = tmpl
    .replace('{snellen}', sn)
    .replace('{decimal}', decimal.toFixed(2))
    .replace('{logmar}', logmar.toFixed(2));
}
