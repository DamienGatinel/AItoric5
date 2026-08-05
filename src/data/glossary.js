// src/data/glossary.js
//
// Extrait de src/app-monolith.js sans modification.
// 1 fonctions (APP=0, DOM=1).

// ============================================================
//  GLOSSARY
// ============================================================
const GLOSSARY_ENTRIES = [

  { term: 'Angle \u03b1, Angle \u03ba, Chord \u03b1, Chord \u03bc \u2014 Ocular Axes & IOL Orientation',
    short: 'The eye\u2019s optical axis and visual axis are not aligned: the fovea is offset temporally, creating angle \u03b1 \u2248 5\u00b0. This geometric fact explains the commonly reported \u201cIOL tilt\u201d of ~5\u00b0.',
    body: '<svg viewBox="0 0 520 260" xmlns="http://www.w3.org/2000/svg" style="width:100%;max-width:520px;height:auto;margin:8px auto;display:block;background:#fff;border:1px solid #e0e0e0;border-radius:8px;">'
      // Eye outline
      + '<ellipse cx="320" cy="130" rx="160" ry="110" fill="none" stroke="#999" stroke-width="1.5"/>'
      // Cornea
      + '<path d="M170 55 Q140 130 170 205" fill="none" stroke="#0f3460" stroke-width="2.5"/>'
      // IOL
      + '<ellipse cx="235" cy="130" rx="8" ry="55" fill="none" stroke="#e94560" stroke-width="2" transform="rotate(-5,235,130)"/>'
      + '<text x="220" y="80" fill="#e94560" font-size="10" font-weight="600" transform="rotate(-5,235,80)">IOL</text>'
      // Optical axis
      + '<line x1="50" y1="130" x2="490" y2="130" stroke="#888" stroke-width="1" stroke-dasharray="6,3"/>'
      + '<text x="492" y="128" fill="#888" font-size="9" text-anchor="start">Optical axis</text>'
      // Fovea (offset temporally = superior in this inferior view)
      + '<circle cx="470" cy="108" r="5" fill="#ff6600" stroke="#c44" stroke-width="1"/>'
      + '<text x="458" y="98" fill="#c44" font-size="9" font-weight="600">Fovea</text>'
      // Visual axis
      + '<line x1="50" y1="152" x2="470" y2="108" stroke="#2e7d32" stroke-width="1.5"/>'
      + '<text x="52" y="162" fill="#2e7d32" font-size="9">Visual axis</text>'
      // Angle alpha arc
      + '<path d="M100 130 A30 30 0 0 0 98 142" fill="none" stroke="#0f3460" stroke-width="1.5"/>'
      + '<text x="108" y="142" fill="#0f3460" font-size="11" font-weight="700">\u03b1 \u2248 5\u00b0</text>'
      // Chord alpha
      + '<line x1="160" y1="130" x2="160" y2="148" stroke="#6a1b9a" stroke-width="1.5" marker-end="none"/>'
      + '<line x1="155" y1="130" x2="165" y2="130" stroke="#6a1b9a" stroke-width="1"/>'
      + '<line x1="155" y1="148" x2="165" y2="148" stroke="#6a1b9a" stroke-width="1"/>'
      + '<text x="130" y="155" fill="#6a1b9a" font-size="9">chord \u03b1</text>'
      // Pupil
      + '<line x1="193" y1="100" x2="193" y2="160" stroke="#1565c0" stroke-width="1.5"/>'
      + '<text x="178" y="170" fill="#1565c0" font-size="9">Pupil</text>'
      // Chord mu
      + '<line x1="193" y1="125" x2="193" y2="135" stroke="#1565c0" stroke-width="2"/>'
      + '<text x="196" y="120" fill="#1565c0" font-size="8">chord \u03bc</text>'
      // Labels
      + '<text x="280" y="20" fill="#333" font-size="11" font-weight="700" text-anchor="middle">Right eye \u2014 inferior view (standard ophthalmic convention)</text>'
      + '<text x="320" y="245" fill="#555" font-size="8.5" text-anchor="middle">The IOL replaces the crystalline lens in the capsular bag, tilted ~5\u00b0 temporal relative to the visual axis.</text>'
      + '</svg>'
      + '<div style="margin-top:8px; line-height:1.6;">'
      + '<strong>Angle \u03b1 (alpha)</strong>: the angle between the optical axis and the visual axis, created by the fovea being offset temporally from the optical axis. Average value \u2248 5\u00b0 horizontally. Both the crystalline lens and a well-centred IOL in the capsular bag are tilted by this amount relative to the visual axis. This is <em>not</em> a malposition \u2014 it is the normal geometric consequence of foveal offset.<br>'
      + '<strong>Angle \u03ba (kappa)</strong>: the angle between the visual axis and the pupillary axis. It depends on pupil centration and can vary with illumination. It is often confused with angle \u03b1 but is a different quantity.<br>'
      + '<strong>Chord \u03b1</strong>: the distance (mm) from the visual axis (vertex normal) to the optical axis (limbal centre) in the frontal image. Average \u2248 0.45 mm preoperatively. It is a chord-based representation of angle \u03b1.<br>'
      + '<strong>Chord \u03bc</strong>: the distance (mm) from the visual axis to the pupil centre. Average \u2248 0.25\u20130.30 mm. It is related to angle \u03ba.<br>'
      + '<strong>P / L / V landmarks</strong>: three reference points tracked on the corneal map by the patient-specific pose mode. '
      +   '<strong>P</strong> = <em>pupil center</em> (entrance pupil projection on the corneal plane). '
      +   '<strong>L</strong> = <em>limbus center</em>, used as the proxy of the expected IOL centration in the capsular bag. '
      +   '<strong>V</strong> = <em>vertex projection</em>, taken as the proxy of the visual axis (corneal reflex of the patient\u2019s fixation light). '
      +   'Chord \u03bc \u2245 V \u2192 P, chord \u03b1 \u2245 V \u2192 L.<br>'
      + '<strong>Clinical implication</strong>: when biometry reports an IOL tilt of ~5\u00b0 or a chord \u03b1 of ~0.5 mm, this is the expected physiological orientation \u2014 not evidence of instability. The simulation can model this baseline tilt to predict optical performance in a more realistic configuration.'
      + '</div>'
      + '<div style="margin-top:8px; font-size:0.82em; color:#666; border-top:1px solid #eee; padding-top:6px;">'
      + '<strong>Reference:</strong> Simpson MJ, Georgiev S, Findl O. \u201cRelating intraocular lens tilt to the optical axes of the eye.\u201d <em>J. Opt. Soc. Am. A</em> 43(3):524\u2013534, March 2026. <a href="https://doi.org/10.1364/JOSAA.587441" target="_blank" style="color:#0f3460;">doi:10.1364/JOSAA.587441</a>'
      + '</div>'
  },

  { term: 'OPD \u2014 Optical Path Difference',
    short: 'How "wavy" the wavefront is, measured in micrometres (\u00b5m).',
    body: 'Think of OPD as a topography of optical error: where the wavefront is too fast or too slow relative to perfection. A perfectly flat OPD (0 everywhere) would give a diffraction-limited eye. In practice, typical post-cataract corneas show ~0.1\u20130.5 \u00b5m of total higher-order OPD at 5 mm. This simulator starts from OPD and propagates it to the PSF and MTF \u2014 so everything downstream depends on it.' },
  { term: 'PSF \u2014 Point Spread Function',
    short: 'The retinal "fingerprint" of a single point of light.',
    body: 'Imagine a tiny star imaged through the patient\u2019s optical system. A perfect eye would produce a tight Airy disk (~2\u20133 \u00b5m core at f/17). In reality, aberrations spread the light outward: a broader PSF means blur, lost contrast, and halos around lights at night. In this simulator, the PSF is computed via FFT from the pupil function \u2014 you can inspect it directly in the PSF matrix tab.' },
  { term: 'MTF \u2014 Modulation Transfer Function',
    short: 'How much contrast survives at each level of detail.',
    body: 'The MTF is the Fourier transform of the PSF, plotted from 0 to 100 c/mm (or equivalent c/deg). At low frequencies (big letters) it\u2019s usually high; at high frequencies (20/20 details, ~50 c/mm) it drops off. A "good" result for MTF50 at far focus would be around 0.15\u20130.30 depending on the lens design. Monofocals tend to peak higher; multifocals trade some peak for breadth. When comparing IOLs, don\u2019t just look at the peak \u2014 look at the whole curve shape.' },
  { term: 'Radial MTF',
    short: 'The MTF averaged across all meridians \u2014 a single, robust number.',
    body: 'Instead of picking horizontal or vertical MTF (which can be misleading if the astigmatism axis is oblique), the radial MTF averages over 360\u00b0. It\u2019s the most fair metric when comparing different corneas or IOLs because it doesn\u2019t favour one direction over another.' },
  { term: 'MTFa \u2014 Area under the MTF',
    short: 'A single number that captures the "total contrast performance" across all spatial frequencies.',
    body: 'MTFa integrates the radial MTF from 0 to 50 c/mm (by default), then divides by 50 to normalise between 0 and 1. It\u2019s widely used in bench IOL studies to compare designs in a single through-focus curve. Unlike MTF at a single frequency (say MTF50), MTFa captures the full bandwidth contribution \u2014 so a lens that\u2019s mediocre at 50 c/mm but excellent at 20 c/mm will score higher than one that\u2019s zero everywhere except one frequency. Think of it as "how much total contrast this lens delivers".' },
  { term: 'MTF anisotropy',
    short: 'How much contrast depends on the direction you\u2019re looking at.',
    body: 'If the MTF along 0\u00b0 is very different from the MTF along 90\u00b0, the patient sees some orientations more clearly than others (think: reading horizontal text fine but struggling with vertical bars). This usually reflects residual astigmatism or coma. Low anisotropy = uniform vision; high anisotropy = direction-dependent blur.' },
  { term: 'Strehl ratio',
    short: 'A 0-to-1 score of how close to "perfect optics" the system is.',
    body: 'The Strehl ratio compares the PSF peak to what a theoretically perfect eye would produce. A Strehl of 1.0 = diffraction-limited perfection (never achieved in a real eye). Above 0.8 is often considered "excellent" (Mar\u00e9chal criterion). A typical post-cataract eye with a monofocal at 3 mm pupil might achieve 0.4\u20130.8. Multifocals are usually lower (0.1\u20130.3) because they split light intentionally. Strehl is a quick "how good is this?" number, but it doesn\u2019t tell you where the light went \u2014 for that, you need the full PSF or MTF.' },
  { term: 'VSOTF \u2014 Visual Strehl OTF',
    short: 'A neurally weighted optical quality score: how well the eye performs as perceived by the brain, not just the optics.',
    body: 'The VSOTF (Visual Strehl computed in the OTF domain) takes the Optical Transfer Function (OTF) of the eye and weights each spatial frequency by the neural Contrast Sensitivity Function (CSF) before computing a Strehl-like ratio. In plain language: instead of treating all spatial frequencies equally (as the classic Strehl does), the VSOTF gives more importance to the frequencies the brain is most sensitive to (around 3\u201312 cycles per degree) and less importance to very low or very high frequencies that matter less for perceived sharpness.'
      + '<br><br><strong>How it\u2019s calculated:</strong> the simulator computes the full complex OTF from the PSF, then multiplies it by the Mannos\u2013Sakrison CSF weighting function (a well-established neural sensitivity model). The weighted OTF is summed and divided by the same quantity computed for a diffraction-limited eye (same pupil, same CSF weights). The result is a ratio between 0 and 1, analogous to the classic Strehl but with built-in perceptual relevance.'
      + '<br><br><strong>Why it matters clinically:</strong> the classic Strehl ratio weights all spatial frequencies equally, so a tiny amount of defocus that wipes out very high frequencies (which the retina barely detects anyway) can dramatically lower the Strehl score. VSOTF is more forgiving of these high-frequency losses and more sensitive to mid-frequency degradation \u2014 exactly where patients notice blur. In published studies, VSOTF correlates better with subjective visual quality ratings than the standard Strehl ratio.'
      + '<br><br><strong>Typical values:</strong> for a well-corrected pseudophakic eye with a monofocal IOL at 3 mm pupil, VSOTF values of 0.4\u20130.8 are typical. Multifocal IOLs will show lower values (0.1\u20130.4) at each focus because they split light intentionally. EDOF lenses usually fall in between. On through-focus plots, the VSOTF curve tends to be smoother and slightly more optimistic than the classic Strehl, especially in the valleys between peaks.'
      + '<br><br><strong>Practical tip:</strong> compare VSOTF and Strehl side by side on the through-focus chart. If they tell the same story, your interpretation is robust. If VSOTF is substantially higher than Strehl at a given focus, it means the optical degradation is mostly at high spatial frequencies \u2014 which may bother the patient less than the raw Strehl suggests.'
      + '<br><br><div style="font-size:0.82em; color:#666; border-top:1px solid #eee; padding-top:6px;">'
      + '<strong>References:</strong> Marsack JD, Thibos LN, Applegate RA. \u201cMetrics of optical quality derived from wave aberrations predict visual performance.\u201d <em>J Vis.</em> 2004;4(4):322\u2013328. Mannos JL, Sakrison DJ. \u201cThe effects of a visual fidelity criterion on the encoding of images.\u201d <em>IEEE Trans Inf Theory.</em> 1974;20(4):525\u2013536.'
      + '</div>' },

  { term: 'Through-focus curve',
    short: 'The "signature profile" of an IOL: optical quality from far to near.',
    body: 'This is arguably the most clinically informative plot in the simulator. The x-axis is object vergence (0 D = infinity, \u22121 D \u2248 1 m, \u22122.5 D \u2248 40 cm). The y-axis is a quality metric (MTF, Strehl, etc.). A monofocal shows one sharp peak near 0 D; an EDOF shows a broader, flatter plateau; a trifocal shows distinct peaks at far, intermediate and near. The shape tells you what your patient will experience at each distance.' },
  { term: 'Far / Intermediate / Near peak',
    short: 'The main "sweet spots" on the through-focus curve.',
    body: 'The simulator automatically detects peaks in different vergence zones: Far (\u22480 D \u2014 infinity), Intermediate (\u2248\u22121.5 D \u2014 60\u201380 cm), Near (\u2248\u22122.5 to \u22123.5 D \u2014 30\u201340 cm). A trifocal should show three clear peaks. If the far peak is not at 0 D, that\u2019s a "focus shift" (see below). Higher peak values = better optical quality at that distance.' },
  { term: 'Valley depth',
    short: 'The "dip" between two peaks \u2014 how much quality you lose between focal zones.',
    body: 'A deep valley (e.g. MTF drops to 0.02 between far and intermediate) means the patient has a pronounced gap in functional vision at that distance. A shallow valley (MTF stays above 0.08) suggests smoother continuity. EDOF lenses are designed to minimise valley depth, sometimes at the expense of peak height. Clinically, valley depth correlates with complaints about "in-between" distances.' },
  { term: 'DOF \u2014 Depth of Focus',
    short: 'How wide the "usable" zone is around the distance peak, in dioptres.',
    body: 'DOF50 = range where the metric stays above 50% of its peak; DOF80 = above 80% (stricter). For example, a monofocal might have a DOF50 of 0.6 D (sharp but narrow), while an EDOF might reach 1.5\u20132.0 D (more tolerant but lower peak). In practical terms, every 0.5 D of extra DOF means the patient can tolerate about 20 cm closer viewing without glasses at 1 m.' },
  { term: 'AUC \u2014 Area Under the Curve',
    short: 'The "total performance" across all distances, in a single number.',
    body: 'AUC integrates the through-focus curve across the tested vergence range. A large AUC means the implant maintains quality broadly, not just at one sharp peak. Useful to compare a monofocal (high peak, low AUC) to an EDOF (lower peak, higher AUC). Think of it as "total optical capital" distributed across distances.' },
  { term: 'Encircled Energy (EE)',
    short: 'How much light falls within a given radius on the retina.',
    body: 'EE10 = fraction of light within 10 \u00b5m of the PSF centre, EE20 = within 20 \u00b5m, EE50 = within 50 \u00b5m. For context, a foveal cone subtends roughly 2.5 \u00b5m, and useful visual resolution needs energy concentrated within ~10\u201320 \u00b5m. A monofocal at best focus typically achieves EE10 > 50%; a multifocal might reach only 20\u201330% (the rest goes to secondary foci and halos). High EE at small radii = sharp, concentrated image.' },
  { term: 'Halo ratio',
    short: 'How much "stray light" surrounds the central image \u2014 the photic phenomena predictor.',
    body: 'How it\u2019s calculated: the simulator takes the PSF (Point Spread Function) at a given focus distance and divides it into two zones: a central core (radius \u2264 10 \u00b5m) and a surrounding annulus (10\u201360 \u00b5m). The halo ratio = energy in the annulus / energy in the core. In other words, it measures how much light "spills" around the central image relative to the focused peak.\n\nWhy these radii? 10 \u00b5m corresponds roughly to 2 arc-minutes on the retina \u2014 close to foveal resolution. The 60 \u00b5m outer boundary (\u224812 arc-min) captures the clinically relevant halo zone that patients perceive around point light sources at night.\n\nTypical values: a monofocal IOL at best focus typically shows a halo ratio \u2264 0.3 (most energy is concentrated in the core). A diffractive trifocal may reach 0.5\u20131.0+ at distance focus because out-of-focus orders (intermediate and near) scatter energy into the annulus. An EDOF tends to fall in between. At the near or intermediate peaks, the halo ratio may actually be lower because the out-of-focus contribution from the far peak is relatively weaker.\n\nClinical analogy: think of it like the corona around the moon on a hazy night \u2014 the brighter the ring relative to the moon disc, the higher the halo ratio. The simulator labels Low (< 0.4), Moderate (0.4\u20130.8), or High (> 0.8) to give a quick clinical read.' },
  { term: 'Vergence',
    short: 'The optical "demand" of viewing at a certain distance, in dioptres (D).',
    body: 'Vergence = \u22121 / distance(m). So: 0 D = infinity (far), \u22121 D = 1 m, \u22122 D = 50 cm, \u22122.5 D = 40 cm (typical reading). In this simulator, the x-axis of through-focus plots is vergence. More negative = nearer. This is the standard convention in IOL optics, and it lets you directly read off "how much add power is needed" between two peaks.' },
  { term: 'Focus shift',
    short: 'The far peak isn\u2019t exactly at 0 D \u2014 where did it go?',
    body: 'If the best distance focus lands at \u22120.15 D instead of 0 D, the patient is slightly myopic. This can happen because of IOL spherical aberration, corneal HOA, or design-related shifts. A shift of \u22120.25 D is a quarter-dioptre myopic surprise. The simulator reports this value so you can anticipate refractive outcomes. Small shifts (\u22640.12 D) are generally clinically insignificant.' },
  { term: 'Pupil sensitivity',
    short: 'How much the simulation changes when you dial the pupil up or down.',
    body: 'Some IOL designs are very pupil-dependent (e.g. apodized diffractive lenses shift energy distribution with pupil size). The simulator tests performance at multiple pupil diameters and reports a slope (change per mm). A steep slope means mesopic/scotopic conditions (larger pupil at night) will produce very different results than photopic (3 mm in a bright clinic). Check this if your patient drives at night.' },
  { term: 'Zernike coefficients',
    short: 'The "alphabet" for describing wavefront shape over a circular pupil.',
    body: 'Zernike polynomials break down any wavefront into standard building blocks, like decomposing a chord into musical notes. Low orders (2nd) are defocus and astigmatism \u2014 what spectacles correct. Higher orders (3rd: coma, trefoil; 4th: spherical aberration, etc.) are what remain after glasses. Coefficients are in \u00b5m (OSA/ANSI normalised). Typical total HOA RMS for a post-cataract cornea: 0.3\u20130.6 \u00b5m at 6 mm.' },
  { term: 'Astigmatism \u2014 Z(2,\u00b12)',
    short: 'The classic cylinder \u2014 the one toric IOLs exist to fix.',
    body: 'This is the 2nd-order Zernike mode that generates a meridional focus difference. A cornea with 1.5 D of astigmatism at steep axis 90\u00b0 creates a characteristic "cross-shaped" blur. Toric IOLs correct this, but only if the axis is aligned and the magnitude matches. The simulator lets you test realistic scenarios: what if there\u2019s 3\u00b0 of misalignment? What if only 85% of the cylinder is corrected? The toric benefit analysis answers exactly that.' },
  { term: 'Coma \u2014 Z(3,\u00b11)',
    short: 'The Zernike mode that captures corneal asymmetry \u2014 the "bow-tie shift" you see on topography.',
    body: 'In Zernike decomposition, coma Z(3,\u00b11) represents the first-order asymmetry of the corneal wavefront. Clinically, it maps directly to the asymmetric patterns you recognise on corneal topography: an inferior steepening, a decentred bow-tie, or any situation where one half of the cornea is optically different from the other. Even 0.2 \u00b5m of corneal coma at 6 mm can noticeably degrade MTF and shift the PSF into a comet-like tail, producing directional blur. No current IOL corrects corneal coma, but this simulator lets you measure exactly how much it costs your patient\u2019s optical quality. Think of it as: "what would this patient see if the corneal asymmetry magically disappeared?"' },
  { term: 'Trefoil \u2014 Z(3,\u00b13)',
    short: 'The three-lobed aberration \u2014 a hallmark of irregular astigmatism and SRAX.',
    body: 'Trefoil creates a three-pointed star pattern in the PSF. Clinically, it is strongly associated with irregular astigmatism and SRAX (Skewed Radial Axes) \u2014 the pattern where the steep and flat meridians on topography are not 90\u00b0 apart, which breaks the classical regular bow-tie. When the semi-meridians are skewed, the resulting wavefront error projects heavily onto trefoil. This is common in subclinical keratoconus, pellucid marginal degeneration, post-surgical corneas, and any cornea where the astigmatism does not fit neatly into a symmetric cylinder. Typical values: 0.05\u20130.3 \u00b5m at 6 mm. Combined with coma, trefoil produces complex, irregular blur that even experienced refractionists can\u2019t fully correct with spectacles. Like coma, no IOL corrects it, but the HOA impact analysis shows you its exact optical cost \u2014 and may explain why some patients remain symptomatic despite a perfect sphero-cylindrical refraction.' },
  { term: 'Spherical aberration \u2014 Z(4,0)',
    short: 'The only HOA that IOL designers routinely address.',
    body: 'SA describes how peripheral rays focus differently from central rays. A normal cornea has about +0.27 \u00b5m of SA at 6 mm. Aspheric monofocal IOLs target different residual values: some aim for zero total SA (maximum contrast at 3 mm), others leave some positive SA intentionally. But SA plays a much bigger role with EDOF and non-diffractive multifocal designs: these lenses deliberately manipulate spherical aberration to extend depth of focus. Their optical performance is therefore highly sensitive to the actual corneal SA value \u2014 a patient with +0.15 \u00b5m of corneal SA will not get the same through-focus profile as one with +0.40 \u00b5m. This is why measuring and simulating the real corneal SA matters so much for these implants. The simulator lets you force any SA target and see exactly how it changes the through-focus curve. Key insight: SA interacts strongly with pupil size \u2014 at 3 mm it barely matters; at 5 mm it dominates the optical behaviour.' },
  { term: 'HOA \u2014 Higher-Order Aberrations',
    short: 'Everything the refractionist can\u2019t fix with sphere and cylinder.',
    body: 'HOA are 3rd-order and above: coma, trefoil, spherical aberration, quadrafoil, secondary astigmatism, and many more. Their total RMS on a typical post-cataract cornea is 0.3\u20130.6 \u00b5m at 6 mm. They degrade contrast, create halos, and reduce the effective benefit of premium IOLs. The HOA impact analysis in this simulator lets you virtually remove individual groups to quantify their cost \u2014 a kind of optical "what if" experiment.' },
  { term: 'Ray-tracing mode',
    short: 'The "physics-first" corneal model \u2014 slower but more realistic.',
    body: 'Ray-tracing traces individual light rays through the measured anterior and posterior corneal surfaces, applying Snell\u2019s law at each interface. It captures effects that a phase-screen misses: thick-lens geometry, peripheral refraction on highly aspheric or irregular corneas (e.g. post-LASIK, keratoconus). It\u2019s the recommended mode for clinical decisions. Computation time: a few seconds longer, but worth it.' },
  { term: 'Phase-screen mode',
    short: 'The "quick and approximate" corneal model.',
    body: 'Instead of tracing rays through surfaces, the phase-screen condenses the entire cornea into a single OPD map. It\u2019s faster and works well for near-normal corneas, but it can underestimate peripheral aberrations on irregular corneas. Use it for quick exploratory comparisons; switch to ray-tracing for final clinical assessment.' },
  { term: 'Perfect cornea (ISO SA)',
    short: 'A synthetic "ideal" cornea to test the implant on its own.',
    body: 'This virtual cornea has zero coma, zero trefoil, zero irregular HOA \u2014 only a controlled amount of spherical aberration (default: +0.28 \u00b5m at 6 mm, which is the ISO eye model value). By comparing results with the patient\u2019s real cornea vs this perfect cornea, you can separate "how much is the IOL design" from "how much is this cornea". If performance drops a lot with the real cornea, the corneal HOA are a limiting factor.' },
  { term: 'Monofocal / EDOF / Multifocal',
    short: 'The three IOL families \u2014 and their optical trade-offs.',
    body: 'Monofocal: one sharp peak, excellent contrast, minimal halos, but essentially no near vision without glasses. EDOF: a broader plateau (DOF50 often 1.5\u20132.0 D), good intermediate, less near, moderate halos. Multifocal (bifocal/trifocal): distinct peaks at far + near (or far + intermediate + near), each peak somewhat lower, more halos. The through-focus curve is the best way to visualise these trade-offs for a specific cornea.' },
  { term: '\u0394 vs Perfect cornea',
    short: 'The cornea\u2019s "optical tax" on your IOL.',
    body: 'This metric compares each result (far peak, AUC, DOF, halo) between the real and perfect cornea. Negative \u0394 far peak = the real cornea costs you contrast at distance. Negative \u0394 AUC = the cornea narrows the total functional range. Positive \u0394 halo = the cornea adds extra scatter. If the deltas are small, your IOL is the bottleneck. If they\u2019re large, corneal optimisation (e.g. addressing irregular astigmatism, or choosing a less HOA-sensitive IOL) could make a bigger difference than swapping the implant design.' },
  { term: 'Stiles-Crawford Effect (SCE1) \u2014 Pupil Apodization',
    short: 'Photoreceptors are most sensitive to light entering near the pupil centre \u2014 this naturally softens the role of peripheral rays.',
    body: 'The Stiles-Crawford effect of the first kind (SCE1) describes the directional sensitivity of retinal cone photoreceptors: light entering near the pupil centre produces a stronger visual response than light entering near the pupil edge. Physically, this arises because cones act as waveguides oriented towards the pupil centre; oblique rays couple less efficiently into the outer segments.\n\nIn this simulator, SCE1 is modelled as a Gaussian pupil amplitude apodization: \u03b7(r) = 10^(\u2212\u03c1\u00b7r\u00b2), where r is the distance from the pupil centre in mm and \u03c1 is the directionality parameter (typically 0.05 mm\u207b\u00b2 at 550 nm for a normal eye). This effectively down-weights peripheral pupil contributions before the FFT that computes the PSF.\n\nClinical implications: SCE1 is particularly relevant for large pupils (\u22654 mm). At 3 mm, the effect is subtle (edge amplitude still ~83% of centre). At 6 mm, it drops to ~40%, significantly reducing the impact of peripheral aberrations \u2014 especially spherical aberration. This means: (1) real-world Strehl ratios are somewhat higher than non-apodized calculations would suggest, (2) peripheral halos from multifocal IOLs are less intense than a uniform-pupil model predicts, and (3) depth of focus may appear slightly narrower because peripheral ray tolerance is weighted down.\n\nThe diffraction-limited reference PSF is also apodized with the same function, ensuring that the Strehl ratio remains a physically meaningful ratio of peak intensities.\n\nDefault: enabled, \u03c1 = 0.05 mm\u207b\u00b2. You can adjust \u03c1 in Settings. Values in the range 0.04\u20130.06 cover the normal population; 0 disables the effect entirely.\n\nReferences: Stiles WS, Crawford BH. The luminous efficiency of rays entering the eye pupil at different points. Proc R Soc Lond B. 1933;112(778):428\u2013450. Applegate RA, Lakshminarayanan V. Parametric representation of Stiles-Crawford functions: normal variation of peak location and directionality. J Opt Soc Am A. 1993;10(7):1611\u20131623.' },
  { term: 'Physiological IOL Orientation \u2014 Model & Reference Points',
    short: 'Three-tier model for IOL baseline pose: Population defaults, Biometric (patient data), or Custom (free entry). Based on angle \u03b1, chord \u03b1, chord \u03bc, and crystalline lens tilt.',
    body: '<strong>Why model the physiological orientation?</strong> The IOL sits in the capsular bag, roughly aligned with the eye\u2019s optical axis. But vision uses the visual axis, which is offset \u2248 5\u00b0 temporally (angle \u03b1). This means a perfectly centred IOL appears tilted and decentred relative to the visual axis. Ignoring this overestimates the impact of small measured tilts.'
      + '<br><br><strong>Key anatomical reference points (Simpson et al., JOSA A 2026):</strong>'
      + '<br>\u2022 <strong>Angle \u03b1</strong> \u2248 5\u00b0: angle between the optical and visual axes, created by the foveal offset (1.4 mm temporal to the optical axis). Similar in phakic and pseudophakic eyes.'
      + '<br>\u2022 <strong>Chord \u03b1</strong> \u2248 0.45 mm: distance from the vertex normal (visual axis) to the limbal centre (optical axis) in the corneal en-face image. Relatively stable across instruments (range 0.40\u20130.52 mm).'
      + '<br>\u2022 <strong>Chord \u03bc</strong> \u2248 0.25 mm (pseudophakic): distance from the vertex normal to the pupil centre. Directly represents the IOL decentration relative to the visual axis, because the IOL is centred by the capsular bag on the optical axis while the pupil is slightly nasal (\u2248 0.15 mm from the optical axis).'
      + '<br>\u2022 <strong>ACD / ELP</strong>: anterior chamber depth predicts IOL position depth. Optional refinement; does not strongly affect tilt/decentration baseline.'
      + '<br>\u2022 <strong>Crystalline lens tilt</strong>: measurable by Scheimpflug or OCT. Predicts the post-operative IOL tilt because the capsular bag retains its orientation.'
      + '<br><br><strong>\u2460 Population mode</strong> (default): \u03b1 = 5\u00b0, temporal decentration = 0.25 mm. No patient data required. Based on published averages (Simpson et al. 2026, Mahr et al. JCRS 2020).'
      + '<br><strong>\u2461 Biometric mode</strong>: uses patient-specific chord \u03bc (decentration), chord \u03b1 or measured lens tilt, and optionally ACD and pupil decentration from the biometer/topographer.'
      + '<br><strong>\u2462 Custom mode</strong>: free entry of all tilt and decentration values. For research or atypical cases.' },

  { term: 'IOL Position Tolerance \u2014 Tilt Range Rationale',
    short: 'Why the default tilt exploration range changes depending on whether the physiological baseline (angle \u03b1) is enabled.',
    body: '<strong>With physiological baseline enabled (\u2248 5\u00b0 temporal tilt):</strong> the simulation centres the IOL at its expected in-bag orientation. Clinical studies of well-centred capsular bag IOLs show that tilt variability around this physiological position is small \u2014 typically \u00b1 2\u00b0 in both the horizontal and vertical meridians (Rosales &amp; Marcos, <em>JCRS</em> 2006; de Castro et al., <em>Invest Ophthalmol Vis Sci</em> 2007; Crnej et al., <em>JCRS</em> 2018). This is because the capsular bag geometry constrains the IOL: once centred, only minor tilting is possible without haptic deformation. Therefore, with baseline enabled, the default range is set to <strong>\u00b1 2\u00b0</strong> for both Tilt H and Tilt V \u2014 representing realistic in-bag perturbations around the physiological orientation.'
      + '<br><br><strong>Without physiological baseline (exploration mode):</strong> the IOL is modelled starting from on-axis (0\u00b0 tilt). In this mode, the user may want to explore the full range of possible tilts, including the physiological ~5\u00b0 temporal posterior tilt and beyond. The default horizontal range is set to <strong>\u00b1 7\u00b0</strong> to cover the expected physiological offset (~5\u00b0) plus a safety margin. In the vertical meridian, there is no physiological offset, so a range of <strong>\u00b1 3\u00b0</strong> is sufficient since vertical tilts beyond 3\u00b0 are rare in uncomplicated surgery.'
      + '<br><br><strong>Clinical note:</strong> an in-bag IOL that shows a tilt significantly exceeding the expected physiological \u03b1 (\u2248 5\u00b0 temporal) or any substantial nasal posterior tilt (positive horizontal tilt in OD) should raise the suspicion of capsular bag asymmetry, zonular weakness, or haptic malposition. The position tolerance analysis can help quantify the optical impact of such deviations.' },

  { term: 'Neural PSF (Visual Filtering) \u2014 CSF-weighted Convolution',
    short: 'Simulates the retinal image after early neural contrast sensitivity filtering, rather than the purely optical image.',
    body: '<strong>Concept:</strong> The standard optotype matrix uses the optical PSF \u2014 the image of a point source formed on the retina by the eye\u2019s optics alone. But the visual system does not "see" this raw retinal image: retinal ganglion cells and the lateral geniculate nucleus apply a spatial frequency-dependent filtering before the signal reaches the visual cortex. This neural filtering is well described by the <strong>Contrast Sensitivity Function (CSF)</strong>.'
      + '<br><br><strong>How it works:</strong> When the "Neural PSF" option is enabled, the simulator replaces the optical PSF with a <strong>visual PSF (vPSF)</strong>:'
      + '<br>1. Compute the optical PSF normally (from wavefront \u2192 FFT \u2192 PSF)'
      + '<br>2. Transform the PSF to the frequency domain to obtain the <strong>OTF</strong> (Optical Transfer Function)'
      + '<br>3. Multiply the OTF element-wise by the <strong>Mannos\u2013Sakrison CSF</strong>: CSF(f) = 2.6 \u00d7 (0.0192 + 0.114f) \u00d7 exp(\u2212(0.114f)<sup>1.1</sup>), where f is spatial frequency in cycles/degree'
      + '<br>4. The product CSF \u00d7 OTF is the <strong>neural OTF</strong> \u2014 the effective transfer function of the entire visual chain (optics + early neural processing)'
      + '<br>5. Inverse FFT of the neural OTF yields the <strong>visual PSF</strong> (a signed kernel with negative lobes, as expected from a band-pass filter)'
      + '<br>6. This vPSF is convolved with the optotype letters instead of the optical PSF; negative pixel values are clipped to zero only at the final display step'
      + '<br><br><strong>What you see:</strong> Letters convolved with the vPSF show a more realistic simulation of perceived image quality: high spatial frequencies (fine edges) are attenuated by the neural filter, while the midrange frequencies where human vision is most sensitive are preserved or slightly enhanced. The result is that optotype letters appear slightly softer at the edges but may appear more "readable" overall \u2014 closer to what the patient actually perceives.'
      + '<br><br><strong>Link with VSOTF:</strong> The Visual Strehl OTF (VSOTF) metric is the integral of this same CSF \u00d7 OTF product, normalised by the diffraction-limited reference. The neural PSF convolution is simply the spatial-domain equivalent: instead of summarising the neural-weighted OTF into a single scalar, it uses the full 2D function to generate a filtered retinal image.'
      + '<br><br><strong>Clinical interpretation:</strong> If two IOLs have similar optical PSF-based optotype renderings but different VSOTF scores, the neural PSF mode can make the difference visible in the letter images. It is especially useful for comparing EDOF and multifocal designs, where the interaction between the IOL\u2019s phase profile and the neural CSF determines whether subtle focus extensions translate into perceived reading ability.'
      + '<br><br><strong>Reference:</strong> Mannos JL, Sakrison DJ. The effects of a visual fidelity criterion on the encoding of images. <em>IEEE Trans Inform Theory</em>. 1974;20(4):525\u2013536.' }
];

function renderGlossary() {
  const container = document.getElementById('glossaryContainer');
  if (!container) return;
  let html = '<div style="max-width:1100px; margin:0 auto;">' +
    '<h3 style="margin:0 0 10px 0; color:#0f3460;">Glossary \u2014 a friendly guide for clinicians</h3>' +
    '<p style="margin:0 0 18px 0; color:#555; line-height:1.5;">' +
    'Written for ophthalmologists who do not necessarily live and breathe optical engineering every day. ' +
    'Each entry explains what the metric means, gives typical values and orders of magnitude, ' +
    'and \u2014 where possible \u2014 tells you what to look for clinically. ' +
    'Think of it as the field guide you wish someone had handed you the first time you stared at an MTF curve.</p>';
  GLOSSARY_ENTRIES.forEach(function(g, idx) {
    html += '<div style="background:' + (idx % 2 === 0 ? '#fff' : '#f8f9fb') + '; border:1px solid #e4e7ec; border-radius:10px; padding:14px 16px; margin-bottom:10px;">' +
      '<div style="font-weight:700; color:#0f3460; margin-bottom:4px;">' + g.term + '</div>' +
      '<div style="font-size:0.92em; color:#334155; margin-bottom:6px;"><strong>Short definition:</strong> ' + g.short + '</div>' +
      '<div style="font-size:0.9em; color:#475569; line-height:1.55;"><strong>Clinical reading:</strong> ' + g.body + '</div></div>';
  });
  html += '</div>';
  container.innerHTML = html;
}


