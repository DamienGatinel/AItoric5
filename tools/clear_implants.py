#!/usr/bin/env python3
"""Vide les implants démo de demoData.js et le REGISTRY de implantRepository.js.

Utilisé en mode "remplacer la démo par la library complète" : on vide d'abord
puis on relance import_clean_library.py qui ajoute les 134 nouveaux implants
clean sans aucune collision d'ID.

Le backup automatique est fait dans `_backup/<timestamp>_clear/` au cas où.

USAGE :
    python3 tools/clear_implants.py [--dry-run]
"""

from __future__ import annotations

import argparse
import os
import re
import shutil
import sys
from datetime import datetime
from pathlib import Path


def clear_demo_data(demo_path: Path, dry_run: bool) -> int:
    """Retire toutes les constantes DEMO_IMPLANT_*_B64 du fichier.
    Renvoie le nombre de constantes supprimées."""
    code = demo_path.read_text(encoding="utf-8")
    pattern = re.compile(
        r"(?:var|const|let)\s+DEMO_IMPLANT_\w+_B64\s*=\s*`[^`]+`\s*;?\s*\n?",
    )
    matches = pattern.findall(code)
    n = len(matches)
    if not n:
        return 0
    new_code = pattern.sub("", code)
    # Nettoie les lignes vides multiples laissées par les suppressions
    new_code = re.sub(r"\n{3,}", "\n\n", new_code)
    if not dry_run:
        demo_path.write_text(new_code, encoding="utf-8")
    return n


def clear_registry(repo_path: Path, dry_run: bool) -> int:
    """Vide l'objet REGISTRY = { ... } de implantRepository.js.
    Renvoie le nombre d'entrées supprimées."""
    code = repo_path.read_text(encoding="utf-8")

    m_reg = re.search(r"(var\s+REGISTRY\s*=\s*)\{", code)
    if not m_reg:
        raise RuntimeError("Objet 'var REGISTRY = {' introuvable dans " + str(repo_path))

    # Trouver la fermeture correspondante par parsing balanced braces
    open_brace_pos = m_reg.end() - 1
    depth = 0
    pos = open_brace_pos
    in_str = None
    while pos < len(code):
        c = code[pos]
        if in_str:
            if c == "\\":
                pos += 2
                continue
            if c == in_str:
                in_str = None
        elif c in ('"', "'", "`"):
            in_str = c
        elif c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                break
        pos += 1
    close_brace_pos = pos

    body = code[open_brace_pos + 1 : close_brace_pos]
    # Compte le nombre d'entrées (approximation : top-level "id: {")
    n_entries = len(re.findall(r"^\s*\w+\s*:\s*\{", body, re.MULTILINE))

    if n_entries == 0:
        return 0

    new_code = code[: open_brace_pos + 1] + "\n  " + code[close_brace_pos:]
    if not dry_run:
        repo_path.write_text(new_code, encoding="utf-8")
    return n_entries


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true",
                        help="Affiche ce qui serait fait sans modifier")
    parser.add_argument("--no-backup", action="store_true",
                        help="Ne fait pas de backup (déconseillé)")
    args = parser.parse_args()

    project_root = Path(__file__).resolve().parent.parent
    demo_path = project_root / "src" / "data" / "demoData.js"
    repo_path = project_root / "src" / "data" / "implantRepository.js"

    if not demo_path.exists() or not repo_path.exists():
        print(f"ERROR: fichiers introuvables", file=sys.stderr)
        return 1

    # Backup
    if not args.no_backup and not args.dry_run:
        ts = datetime.now().strftime("%Y%m%d_%H%M%S_clear")
        backup_dir = project_root / "_backup" / ts
        backup_dir.mkdir(parents=True, exist_ok=True)
        shutil.copy(demo_path, backup_dir / "demoData.js")
        shutil.copy(repo_path, backup_dir / "implantRepository.js")
        print(f"Backup → {backup_dir}")

    print(f"Avant clear:")
    print(f"  demoData.js          : {demo_path.stat().st_size:>12,} octets")
    print(f"  implantRepository.js : {repo_path.stat().st_size:>12,} octets")

    n_consts = clear_demo_data(demo_path, args.dry_run)
    n_entries = clear_registry(repo_path, args.dry_run)

    print()
    if args.dry_run:
        print(f"[DRY-RUN] Serait supprimé :")
    else:
        print(f"Supprimé :")
    print(f"  {n_consts} constantes DEMO_IMPLANT_*_B64 dans demoData.js")
    print(f"  {n_entries} entrées REGISTRY dans implantRepository.js")

    if not args.dry_run:
        print()
        print(f"Après clear:")
        print(f"  demoData.js          : {demo_path.stat().st_size:>12,} octets")
        print(f"  implantRepository.js : {repo_path.stat().st_size:>12,} octets")

    return 0


if __name__ == "__main__":
    sys.exit(main())
