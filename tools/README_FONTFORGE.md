# AIOLSci Sloan Font Generation — FontForge Workflow

This document describes how to generate the **AIOLSci-SloanLike.otf** font
from scratch using FontForge — clean-room AIOLSci-SloanLike (NOT a faithful Sloan 1959 reproduction), for publication-grade and patent-ready
calibration data.

## Why generate our own Sloan font ?

The Louise Sloan 1959 geometric specification (5×5 grid, stroke = 1/5
height, sans-serif, specific letter shapes) is **public domain** —
factual specifications cannot be copyrighted, and the original paper
predates 1972.

Specific font implementations may have their own licenses :
- Pelli's Sloan distribution : free for non-commercial research, commercial
  use requires permission
- Psychtoolbox Sloan : included in the toolkit, license uncertain
- WolfChart : GPL-3.0 (incompatible with closed-source / patent strategy)

By generating our own font from the public spec via clean-room
implementation, AIOLSci can ship the font in its build with no
third-party licensing concerns. This is the only path that is
simultaneously :
- Compatible with publication (peer-reviewable, reproducible)
- Compatible with patent filing (no copyleft contamination)
- Compatible with commercial deployment (no royalties)

## Install FontForge (one-time setup)

### macOS
```bash
brew install fontforge
```

Verify install :
```bash
fontforge -version
which fontforge
```

### Linux
```bash
sudo apt-get install fontforge python3-fontforge
```

### Windows
Install FontForge from https://fontforge.org/

## Generate the font

From the project root :

```bash
cd "/Users/damiengatinel/Documents/CODES VALIDES/AIOLSCI_CODE/AIOLSci-refactor"
fontforge -lang=py -script tools/generate_aiolsci_sloan_font.py
```

Expected output :
```
[generate_aiolsci_sloan_font] generating to .../assets/fonts/AIOLSci-SloanLike.otf
[generate_aiolsci_sloan_font] OTF written to .../assets/fonts/AIOLSci-SloanLike.otf
```

## Verify the generated font

Check the OTF magic bytes :
```bash
head -c 4 assets/fonts/AIOLSci-SloanLike.otf | xxd
```

Must print `OTTO` (CFF-based OpenType signature).

Inspect with FontForge GUI :
```bash
fontforge assets/fonts/AIOLSci-SloanLike.otf
```

You should see the 10 Sloan letters (C D H K N O R S V Z) plus a space.

## Wire into AIOLSci build

The build script `tools/build_monolith.py` (audit 2026-05-02) auto-detects
`assets/fonts/AIOLSci-SloanLike.otf` directly — no rename or symlink
required. The legacy `Sloan.otf` filename is still accepted as a fallback
for backward compatibility, but the generator's canonical output name is
preferred.

Just run :

```bash
export AIOLSCI_PROTECT_PASSPHRASE='@Aiolsciisgreat2026!'
export AIOLSCI_PROFILE='validation'
bash tools/quick_rebuild.sh
```

The build output will show :
```
+ AIOLSci-SloanLike.otf embedded inline (~50,000 bytes -> ~67,000 chars b64, sig=b'OTTO')
```

The new font is now embedded in the encrypted HTML. Open it and
verify in DevTools console :

```javascript
console.log('Renderer mode :', window.AIOLSCI_SLOAN_RENDERER);
// Expected : 'font'
console.log('Font family :', window.SLOAN_REF_RENDERER.fontFamily);
// Expected : 'AIOLSci-SloanLike'
console.log('Designer :', window.SLOAN_REF_RENDERER.fontDesigner);
// Expected : 'Damien Gatinel'
```

## Geometry reference

The 10 AIOLSci-SloanLike letters are constructed in a 5×5 unit grid
where 1 unit = 200 em-units (so 5 units = 1000 em-units = 1 em-square).
Stroke width is uniformly 1 unit (200 em-units = 1/5 of letter height).
The general philosophy is INSPIRED BY Louise Sloan's 1959 paper "New
test charts for the measurement of visual acuity at far and near
distances" (*American Journal of Ophthalmology* 48:807–813), but our
geometry departs from the canonical Sloan letterforms in several
places — notably S (block-S rather than two stacked C-arcs), V
(single mitered polygon), Z (parallelogram with corner-anchored
diagonal). These are NOT a faithful Sloan 1959 reproduction.

Letter shapes :

| Letter | Construction |
|---|---|
| C | Annular ring with 108° gap centered on east (0°) — gap from -54° to +54° |
| D | Left vertical stem (1u wide, 5u tall) + right semicircle (gap on left) + top/bottom connectors |
| H | 2 vertical strokes + middle horizontal bar (full width) |
| K | Vertical stroke + 2 diagonals (parallelograms with flat caps) to upper-right and lower-right corners |
| N | 2 vertical strokes + diagonal parallelogram with flat horizontal caps (no overshoot) |
| O | Annular ring (no gap) |
| R | Vertical stem + half-ring bowl in upper half (r_out=300, r_in=100, gap on left) + diagonal leg parallelogram |
| S | Block-S (5 overlapping rectangles : top stripe, top-left vertical, middle stripe, bottom-right vertical, bottom stripe) |
| V | Single mitered polygon with sharp outer apex at (LW/2, 0) and inner notch where the inner edges meet above the apex |
| Z | Top horizontal + parallelogram diagonal (corner-anchored, hw fixed-point solved for STROKE perpendicular thickness) + bottom horizontal |

All letters fit a 5u × 5u bounding box. Stroke width = 1u throughout.

## Tagging convention

Calibration trials rendered with this font are tagged :
- `optotypeGeometryVersion: 'sloanlike_font_outline_v1'`     (single letter)
- `optotypeGeometryVersion: 'sloanlike_font_outline_row_v1'` (ETDRS row)
- `renderingPath: 'sloanlike_font_outline'`                  or `'sloanlike_font_outline_row'`
- `fontFamily: 'AIOLSci-SloanLike'`
- `fontDesigner: 'Damien Gatinel'`
- `templateMatchesStimulusRenderer: true`

Trials rendered with the analytical fallback are tagged
`optotypeGeometryVersion: 'sloan_like_vector_v1'` and
**must NOT be mixed** with publication-grade trials.

## Patent / publication considerations

The generated font is :
- **Not derivative** of any third-party font (clean-room, public-domain
  geometric spec only — the Sloan 1959 SPEC is public domain ; specific
  font outlines from Pelli, Psychtoolbox, WolfChart are NOT used)
- **Public domain** (CC0)
- **Reproducible** (regenerate by running this script)
- **Versionable** (`optotypeGeometryVersion` tracks the spec version)
- **Honest** : explicitly named "AIOLSci-SloanLike" with metadata stating
  *"NOT a faithful reproduction of Sloan 1959"*.

For peer review : the script + output font SHA-256 are sufficient to
reproduce the exact same OTF. Recommended to add the font hash to the
methods section of any AIOLSci publication.

## Iterating on the design

If the geometry needs refinement, edit the per-letter `draw_X`
functions in `tools/generate_aiolsci_sloan_font.py` and regenerate.
Bump `optotypeGeometryVersion` accordingly :
- `sloanlike_font_outline_v1` (initial release)
- `sloanlike_font_outline_v1_1` (geometry refinements)
- `sloanlike_font_outline_v2` (major redesign)

Do NOT mix data from different versions in the same training fold.
