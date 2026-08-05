# AstigLab — Pentacam Toric Optimizer

AstigLab is a focused workspace built on the AIOLSci optical pipeline, with
a clean three-step workflow :

1. **Select cornea** — load a Pentacam (or MS-39 / Anterion / Scansys / OPDScan)
   measurement, or pick one of the 21 anonymised demo eyes.
2. **Physiological IOL orientation** — configure the angle α, temporal
   decentration, lens tilt and other pose parameters (jumps you to the
   existing AIOLSci panel in Simulation Parameters).
3. **AstigLab** — run the toric optimizer. **Identical AIOLSci environment**
   under the hood : same canonical optical pipeline, same Toric Optimizer
   engine, same clinical verdict table and interactive hemi-disc overlay.

Engineered by **Pr Damien Gatinel**.

## What changed vs AIOLSci

- **Tab bar** : only three tabs are visible — Select cornea, Physiological
  IOL orientation, AstigLab. Legacy tabs (Wavefront, Toric Benefit, HOA
  Impact, PSF Matrix, Through-Focus, Calibration, Report, Metrics, Glossary,
  Console) stay in the DOM so the AIOLSci bootstrap finishes correctly, but
  they are hidden via CSS (`.astiglab-hidden { display: none }`).
- **Branding** : title, splash, hero rebranded to AstigLab. Co-author credit
  limited to Pr Damien Gatinel (Benjamin Stern reference removed).
- **No magic boot wrapper** : the cornea-load, implant-load and parameter
  flow is identical to AIOLSci. In AISTILAB/AstigLab the base profile is
  restricted to a **non-toric monofocal** IOL/profile before the toric overlay
  is optimised. The previous "synthetic monofocal auto-injection" was a
  source of silent failures and has been REMOVED; future builds can replace
  the dropdown by 3–4 generic monofocal profiles without changing the optical
  optimiser contract.

## What is preserved

- Full AIOLSci optical pipeline (psfFromWavefront, mtfFromPsf,
  computeOpticalMetricsAtVergence, polychromatic mode, Stiles-Crawford
  apodisation, defocus subtraction, cornea→IOL beam scaling).
- All 5 tomographer parsers (Pentacam, MS-39, Anterion, Scansys, OPDScan).
- Zemax export (Round 21 audited : Grid Sag, Grid Phase, raw matrix CSV).
- 21 anonymised demo Pentacam corneas (KC, FFKC, KCS, Astig, Normal, post
  LASIK, HOA) embedded in `src/data/exampleEyesData.js`.
- The Toric Optimizer with the Round 18→22 cumulative fixes : multi-metric
  verdict column, real-time interactive hemi-disc overlay with target +
  ghost, simK provenance from Pentacam CUR.CSV `[GENERAL DATA]`, etc.

## Cumulative round history

AstigLab inherits every AIOLSci fix through Round 22 :

- **Round 18** — visual comparison series (7 critical bugs)
- **Round 19** — engine ↔ viz Strehl diagnostic
- **Round 20** — pipeline-orientation patch (simulateResidualCase canonical entry)
- **Round 21** — Zemax export Y-orientation + mask-aware derivatives + raw matrix CSV
- **Round 22** — Pentacam `Cornea Front Axis = K1/flat axis` convention ;
                 Run Simulations routed through simulateResidualCase

See `_audit_reports/AUDIT_RAPPORT_ROUND{20,21,22}_*.md` for details.

## Usage

1. Open `index.html` in a modern browser (Chrome / Edge / Safari).
2. Splash → AstigLab landing page.
3. Click ① **Select cornea**, then in the Step ① panel above the tabs,
   drop your Pentacam quadruplet or click on a demo eye.
4. Step ② Implant — pick a **non-toric monofocal** IOL/profile from the library.
   EDOF, multifocal and already-toric profiles are blocked for AISTILAB toric
   optimisation to avoid changing the generic-monofocal contract or double
   counting toricity.
5. Click ② **Physiological IOL orientation**, then the scroll-to button
   to be taken to the orientation panel where you set angle α, temporal
   decentration, etc.
6. Click ③ **AstigLab** to land in the Toric Optimizer environment.
   Click **Run** to compute the optimal (cylinder, axis) recommendation.

## Sanity check

```bash
for f in $(find src -name '*.js' | sort); do node --check "$f"; done
```

Should report 100% OK.
