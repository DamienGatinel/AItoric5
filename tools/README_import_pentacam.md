# Pentacam → AIOLSci demo importer

This folder contains a small build-time pipeline to add Pentacam corneas as
example eyes in the AIOLSci demo (the cards in the "Pentacam example eyes"
grid of the Cornea tab).

## Files

| File | Role |
|---|---|
| `import_pentacam_demo.js` | The importer itself. Reads the config, encodes the four CSVs, builds curvature thumbnails, computes Pentacam SimK, and patches `src/data/exampleEyesData.js`. |
| `import_pentacam_demo.config.json` | The list of corneas to import (one entry per cornea = one demo card). Edit this file to add or remove corneas. |
| `README_import_pentacam.md` | This document. |

The script never touches existing entries: any cornea whose `id` is already
present in `EXAMPLE_EYES_DATA` is skipped.

## What the script produces

For each cornea in the config, one new entry is appended to
`EXAMPLE_EYES_DATA` with this schema (matches the existing demo format):

```js
{
  id:      "pen26_<patient>_<eye>_<year>",      // unique id (string)
  l:       "Surname Eye Year",                  // short label (used on the card)
  eye:     "OD" | "OS",                         // eye side
  date:    "DDMMYYYY",                          // capture date
  patient: "First Last",                        // human-readable patient name
  ele:     "<gzip+base64 of *_ELE.CSV>",         // anterior+posterior elevation grids
  bfs:     "<gzip+base64 of *_ELE_BFS_8mm.CSV>", // best-fit-sphere reference
  cur:     "<gzip+base64 of *_CUR.CSV>",         // sagittal/tangential curvature grids
  pac:     "<gzip+base64 of *_PAC.CSV>",         // pachymetry
  c:       { nx, ny, d },                        // anterior axial-curvature thumbnail
  simK:    {                                     // Pentacam-reported simK (from CUR
    K1_D, K2_D, K_mean_D, cyl_D,                 //  [GENERAL DATA] section), with
    K1_axis_deg, K2_axis_deg,                    //  K1 = flat / K2 = steep enforced
    raw: { Rh_mm, Rv_mm, Axis_deg, Astig_D },    //  raw Pentacam values preserved
    source: "pentacam_CUR_general_data"
  }
}
```

The `simK` block is what the Toric Optimizer surfaces in its
"Measured corneal cylinder" panel. The convention is :

- `K1_D` = flat meridian (lowest power, longest radius)
- `K2_D` = steep meridian (highest power, shortest radius)
- `K1_axis_deg`, `K2_axis_deg` = TABO axes (0..180), 90° apart
- `K1` is computed from the LARGER of (Rh, Rv); `K2` from the smaller
- "Cornea Front Axis" from the Pentacam CUR is interpreted as the axis of
  the Rh meridian and mapped to whichever of K1/K2 corresponds to Rh
- Raw Pentacam values are preserved verbatim under `simK.raw` for
  traceability and future re-interpretation

## Config schema

`import_pentacam_demo.config.json` :

```json
{
  "defaultSourceDir": "/Users/<you>/Documents/EXPORT_<date>",
  "corneas": [
    {
      "id":      "pen26_<surname>_<eye>_<year>",
      "l":       "<Surname> <eye> <year>",
      "eye":     "OD",
      "date":    "DDMMYYYY",
      "patient": "<First> <Last>",
      "base":    "<exact filename stem of the four CSVs>",
      "sourceDir": "<optional override, otherwise defaultSourceDir is used>"
    }
  ]
}
```

The `base` field must be the exact filename stem of the four sibling CSVs.
For example, if the export folder contains
`JOYAUX_JOACHIM_OD_31032026_103306_ELE.CSV` (and the matching `_ELE_BFS_8mm`,
`_CUR`, `_PAC`), then `base` is `JOYAUX_JOACHIM_OD_31032026_103306`.

## How to add corneas

1. Drop the four CSVs (`*_ELE.CSV`, `*_ELE_BFS_8mm.CSV`, `*_CUR.CSV`,
   `*_PAC.CSV`) into the folder pointed to by `defaultSourceDir`
   (or any folder you specify per-entry via `sourceDir`).
2. Open `tools/import_pentacam_demo.config.json` and add an entry to the
   `corneas` array (see schema above). Use a unique `id` — entries with an
   `id` already present in `EXAMPLE_EYES_DATA` are skipped silently.
3. From the project root, run :

   ```bash
   # Dry run (no write — reports what would happen) :
   node tools/import_pentacam_demo.js --dry-run

   # Apply for real :
   node tools/import_pentacam_demo.js
   ```

4. Hard-reload the AIOLSci page (Cmd-Shift-R) and the new cards appear in
   the "Pentacam example eyes" grid, with their axial-curvature thumbnail.
   Click one → it loads through the regular `parsePentacamCSV` pipeline,
   the Toric Optimizer reads `simK` from the entry, and the
   "Measured corneal cylinder" block displays `Δ = X.XX D @ N°` plus
   K1/K2 with their axes plus the multi-method cross-check.

## Safety net

- Each run creates a timestamped backup of `src/data/exampleEyesData.js`
  next to the file (`.before_pentacam_import.YYYYMMDDHHMMSS.bak`).
- Before patching, the script sanity-checks that the byte range of
  `EXAMPLE_EYES_DATA` contains the well-known existing id `demo_normal`.
  If not, it aborts WITHOUT writing — this guards against the v1 bug
  where the new entries ended up in `EXAMPLE_ANTERION_DATA`.
- The script is idempotent : re-running it never duplicates entries.
- After patching, run `node --check src/data/exampleEyesData.js` to verify
  syntactic validity (CI does this for you on every push).

## Known caveats

- Pentacam axis convention varies between firmware versions. The script
  assumes "Cornea Front Axis" = axis of the Rh meridian (the convention
  observed on the JOYAUX/BOURGES/CAMACHO samples). If a future Pentacam
  export uses a different convention, the visible Δ axis in the Toric
  Optimizer will be 90° off — easy to spot when comparing to the topographer
  print-out. If that happens, update `pentacamSimKFromMetadata()` in
  `import_pentacam_demo.js`.
- Each cornea adds ~400 KB to `exampleEyesData.js` (mostly the gzip+base64
  ELE blob). The page is currently fine up to ~25 MB total; beyond that,
  consider lazy-loading.
- The thumbnail (`c` field) uses 2 decimals for diopters (clinical
  precision; thumbnails do not need more).
