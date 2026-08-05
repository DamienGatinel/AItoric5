#!/usr/bin/env python3
"""
import_clean_library.py
=======================

Importe en bloc une bibliothèque d'implants nettoyés (.csv.enc + manifest)
dans AIOLSci en appelant `add_implant.py` pour chaque entrée du manifest.

Workflow attendu
----------------
1. La bibliothèque a été générée par AXISYMETRISATION WF/build_clean_library.py
   et contient :
       <library_root>/
       ├── clean_library.key
       ├── library_manifest.csv
       ├── monofocal/<id>.csv.enc
       ├── edof/<id>.csv.enc
       └── trifocal/<id>.csv.enc

2. Ce script lit library_manifest.csv et pour CHAQUE ligne :
       python3 tools/add_implant.py <encrypted_path> \\
           --id <id> --name <displayName> --type <category> \\
           --color <color> --key <library_root>/clean_library.key \\
           [--no-rebuild si on veut différer le rebuild monolith]

3. À la fin, un seul rebuild final du monolith.

Usage
-----
    python3 tools/import_clean_library.py \\
        --library "/Users/damiengatinel/Documents/.../clean_library" \\
        --dry-run

    # Run réel (avec rebuild final automatique)
    python3 tools/import_clean_library.py \\
        --library "/Users/damiengatinel/Documents/.../clean_library"

    # Filtre par catégorie
    python3 tools/import_clean_library.py --library ... --only edof

    # Limite (test)
    python3 tools/import_clean_library.py --library ... --limit 5
"""

from __future__ import annotations

import argparse
import csv
import os
import subprocess
import sys
from pathlib import Path
from typing import List, Optional


_THIS_DIR = Path(__file__).resolve().parent
ADD_IMPLANT = _THIS_DIR / "add_implant.py"


def read_manifest(manifest_path: Path) -> List[dict]:
    rows = []
    with manifest_path.open("r", newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        for r in reader:
            rows.append(r)
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--library", required=True, type=Path,
                        help="Dossier de la bibliothèque (contient library_manifest.csv et clean_library.key)")
    parser.add_argument("--key", type=Path, default=None,
                        help="Cle Fernet (defaut: <library>/clean_library.key)")
    parser.add_argument("--manifest", type=Path, default=None,
                        help="Manifest CSV (defaut: <library>/library_manifest.csv)")
    parser.add_argument("--only", choices=["monofocal", "edof", "trifocal"],
                        default=None, help="Ne traite qu'une categorie")
    parser.add_argument("--limit", type=int, default=None,
                        help="Ne traite que les N premieres entrees")
    parser.add_argument("--max-grid", type=int, default=256)
    parser.add_argument("--dry-run", action="store_true",
                        help="Affiche ce qui serait fait, sans rien modifier")
    parser.add_argument("--no-rebuild", action="store_true",
                        help="Ne rebuild pas le monolith a la fin (utile pour batch)")
    args = parser.parse_args()

    lib = args.library.resolve()
    manifest = args.manifest or (lib / "library_manifest.csv")
    key = args.key or (lib / "clean_library.key")

    if not manifest.exists():
        print(f"ERREUR : manifest introuvable : {manifest}", file=sys.stderr)
        sys.exit(1)
    if not key.exists():
        print(f"ERREUR : cle introuvable : {key}", file=sys.stderr)
        sys.exit(1)

    rows = read_manifest(manifest)
    if args.only:
        rows = [r for r in rows if r.get("category") == args.only]
    if args.limit:
        rows = rows[:args.limit]

    print(f"Library : {lib}")
    print(f"Manifest: {manifest}  ({len(rows)} entrees a importer)")
    print(f"Cle     : {key}")
    print()

    n_ok = 0
    n_skip = 0
    n_err = 0
    for i, row in enumerate(rows, 1):
        implant_id = row["id"]
        display_name = row["displayName"]
        category = row["category"]
        color = row["color"]
        enc_rel = row["encrypted_path"]
        enc_path = lib / enc_rel

        if not enc_path.exists():
            print(f"[{i}/{len(rows)}] {implant_id}  --  SKIP (fichier absent: {enc_path})")
            n_skip += 1
            continue

        cmd = [
            sys.executable, str(ADD_IMPLANT), str(enc_path),
            "--id", implant_id,
            "--name", display_name,
            "--type", category,
            "--color", color,
            "--key", str(key),
            "--max-grid", str(args.max_grid),
            "--no-rebuild",  # On rebuild a la fin, une seule fois
        ]
        if args.dry_run:
            cmd.append("--dry-run")

        print(f"[{i}/{len(rows)}] {implant_id}  ({category})")
        result = subprocess.run(cmd, capture_output=True, text=True)
        if result.returncode != 0:
            print(f"    ERREUR : {result.stderr.strip()[:300]}")
            n_err += 1
            continue
        # Stdout d'add_implant.py est verbeux ; on affiche juste les lignes-cle
        for line in result.stdout.splitlines():
            if any(kw in line for kw in ("Gzip+Base64", "ajout de", "deja present", "ATTENTION")):
                print(f"    {line.strip()}")
        n_ok += 1

    print()
    print(f"=== Synthese ===")
    print(f"  OK    : {n_ok}")
    print(f"  SKIP  : {n_skip}")
    print(f"  ERROR : {n_err}")

    if not args.dry_run and not args.no_rebuild and n_ok > 0:
        print()
        print("=== Rebuild monolith.html ===")
        sys.path.insert(0, str(_THIS_DIR))
        try:
            import build_monolith  # type: ignore
            project_root = _THIS_DIR.parent
            output_path = project_root / "dist" / "monolith.html"
            build_monolith.build(
                index_path=str(project_root / "index.html"),
                output_path=str(output_path),
                quiet=True, minify=False, profile="internal",
            )
            sz = output_path.stat().st_size / 1e6
            print(f"  + {output_path}  ({sz:.2f} MB)")
        except Exception as e:
            print(f"  ATTENTION : rebuild echoue : {e}")
            print(f"  Relance manuelle : python3 tools/build_monolith.py")


if __name__ == "__main__":
    main()
