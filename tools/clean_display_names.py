#!/usr/bin/env python3
"""Nettoie les displayNames du REGISTRY dans src/data/implantRepository.js.

Retire les marqueurs de mesure NIMO qui ne devraient pas apparaître dans
le nom affiché : "2nd MEAS", "MEAS2", "MEAS\\d+", "panpro\\d+", "1st", "first",
"PANPRO2", etc. Si après nettoyage le nom est vide ou trop court, on le
reconstruit depuis l'id (ex. "envy" → "Envy", "alcon_panoptix_22d" → "Alcon
Panoptix 22D").

USAGE :
    python3 tools/clean_display_names.py [--dry-run]
"""

from __future__ import annotations
import argparse
import re
import sys
from pathlib import Path


# Patterns à retirer (insensibles à la casse, séparateurs - / _ tolérés)
STRIP_PATTERNS = [
    # "2nd MEAS", "MEAS2", "meas 1", "MEAS3"
    r"\b\d+\s*(?:nd|rd|st|th)\s+MEAS\b\s*\d*",
    r"\bMEAS\s*\d*\b",
    r"\bmeas\s*\d+\b",
    # "panpro1", "PANPRO2", "Pan_Pro_3"
    r"\bpan_?pro\s*\d*\b",
    # "1st Meas", "first Meas", "second"
    r"\b\d+\s*(?:st|nd|rd|th)\s+(?:Meas|measurement)\b",
    r"\b(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\s+(?:Meas|measurement)\b",
    r"\b\d+\s*(?:st|nd|rd|th)\b\s*",  # "1st", "2nd", standalone
    r"\bnew\s+measurement\b",
    # "5_5MM", "5.8mm", "6mm" (aperture annotations)
    r"\b\d[._]\d\s*mm\b",
    r"\bTHIRD\b",
    r"\bFOURTH\b",
    r"\bFIFTH\b",
    # "lens A", "Lens B"
    r"\blens\s+[A-Z]\b",
    # "small tilt", "small asymetry", "with bubbles", etc.
    r"-?\s*small\s+(?:tilt|asymetry|asymmetry)\s*-?",
    r"-?\s*with\s+(?:bubbles|dust)\s*-?",
    r"-?\s*some\s+opacities\s*-?",
    r"-?\s*non\s+sterile.*?-",
    r"-?\s*excellent\s+quality.*?-?",
    r"-?\s*good\s+quality.*?-?",
    r"-?\s*medium\s+quality.*?-?",
    r"-?\s*best\s+quality.*?-?",
    r"-?\s*poor\s+quality.*?-?",
    r"-?\s*excellent.*?-?",
    r"-?\s*good\b\s*-?",
    r"-?\s*best\b\s*-?",
    # File-name leftovers: trailing "_first", "_second" if not already caught
    r"_first(?=\W|$)",
    r"_second(?=\W|$)",
    r"_third(?=\W|$)",
]

# Mapping id préfixes → nom de marque (cosmétique pour fallback display)
BRAND_DISPLAY = {
    "alcon": "Alcon",
    "panoptixpro": "PanOptix Pro",
    "acufocus": "Acufocus",
    "akunex": "Akunex",
    "asphina": "Asphina",
    "asquelio": "Asquelio",
    "bl_": "B&L",
    "bvi": "BVI Physiol",
    "crystalens": "Crystalens",
    "envy": "BVI Envy",
    "freedom": "Freedom",
    "hanita": "Hanita",
    "hoya": "Hoya",
    "jj_": "Tecnis",
    "medicontour": "Medicontour",
    "miniwell": "Miniwell",
    "nidek": "Nidek",
    "oculentis": "Oculentis",
    "odissey": "Odyssey",
    "rayner": "Rayner",
    "rxsight": "RxSight",
    "sav": "SAV",
    "synthesis": "Synthesis",
    "voptica": "Voptica",
    "zeiss": "Zeiss",
}


def fallback_displayname_from_id(implant_id: str, category: str) -> str:
    """Reconstruit un nom lisible depuis l'id, sous forme 'Marque Modèle 22D - Trifocal'."""
    iid = implant_id.lower()
    brand = None
    for prefix, name in BRAND_DISPLAY.items():
        if iid.startswith(prefix):
            brand = name
            break
    # Extrait la puissance (XXd ou negXXD finale)
    m = re.search(r"_(neg)?(\d+)d?$", iid)
    power = ""
    if m:
        sign = "-" if m.group(1) else "+"
        power = f"{sign}{m.group(2)}D"
    # Reste : ce qui n'est ni la marque ni la puissance
    remaining = iid
    if brand and remaining.startswith(brand.lower().replace(" ", "_").replace("&", "_")):
        # supprime le préfixe brand
        for prefix in BRAND_DISPLAY:
            if iid.startswith(prefix):
                remaining = iid[len(prefix):].lstrip("_")
                break
    if m:
        remaining = remaining[: m.start()]
    remaining = remaining.replace("_", " ").strip()
    parts = [p for p in [brand, remaining.title() if remaining else "", power] if p]
    label = " ".join(parts).strip()
    if category:
        cat_label = {"monofocal": "Monofocal", "edof": "EDOF", "trifocal": "Trifocal"}.get(category, category)
        label = f"{label} - {cat_label}"
    return label or implant_id


def clean_display_name(raw: str, implant_id: str = "", category: str = "") -> str:
    """Nettoie un displayName : retire les marqueurs de mesure NIMO."""
    s = raw
    for pat in STRIP_PATTERNS:
        s = re.sub(pat, " ", s, flags=re.IGNORECASE)
    # Compacte les espaces et tirets multiples
    s = re.sub(r"\s+", " ", s)
    s = re.sub(r"\s*-\s*-+\s*", " - ", s)
    s = re.sub(r"^\s*-\s*", "", s)
    s = re.sub(r"\s*-\s*$", "", s)
    s = s.strip(" -_")
    # Si le nom est devenu trop court ou ne contient plus que la catégorie,
    # on reconstruit depuis l'id
    cleaned_no_cat = re.sub(r"\s*-\s*(Trifocal|EDOF|Monofocal)\s*$", "", s, flags=re.IGNORECASE).strip()
    if len(cleaned_no_cat) < 3 and implant_id:
        return fallback_displayname_from_id(implant_id, category)
    return s


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true",
                        help="Affiche les changements sans modifier le fichier")
    args = parser.parse_args()

    project_root = Path(__file__).resolve().parent.parent
    repo_path = project_root / "src" / "data" / "implantRepository.js"
    if not repo_path.exists():
        print(f"ERROR: {repo_path} introuvable", file=sys.stderr)
        return 1

    code = repo_path.read_text(encoding="utf-8")

    # Pattern pour matcher chaque entrée du registry
    entry_re = re.compile(
        r'(\s*\w+:\s*\{\s*varName:\s*"[^"]+"\s*,\s*displayName:\s*")'
        r'([^"]*)'
        r'("\s*,\s*color:\s*"[^"]+"\s*,\s*category:\s*")'
        r'([^"]*)'
        r'("\s*\})',
        re.DOTALL
    )

    changes = []

    def replace_entry(m):
        prefix, raw_name, mid, category, suffix = m.groups()
        # Extraire l'id depuis le préfixe (avant le ':')
        m_id = re.search(r"(\w+)\s*:\s*\{", prefix)
        implant_id = m_id.group(1) if m_id else ""
        cleaned = clean_display_name(raw_name, implant_id, category)
        if cleaned != raw_name:
            changes.append((implant_id, raw_name, cleaned))
        return prefix + cleaned + mid + category + suffix

    new_code = entry_re.sub(replace_entry, code)

    print(f"Total changements : {len(changes)}")
    for implant_id, before, after in changes[:30]:
        print(f"  {implant_id:<35s}  '{before[:50]}'  →  '{after[:50]}'")
    if len(changes) > 30:
        print(f"  ... et {len(changes) - 30} de plus")

    if args.dry_run:
        print("\n[DRY-RUN] Aucune modification appliquée.")
    elif changes:
        # Backup
        from datetime import datetime
        ts = datetime.now().strftime("%Y%m%d_%H%M%S_names")
        backup_dir = project_root / "_backup" / ts
        backup_dir.mkdir(parents=True, exist_ok=True)
        (backup_dir / "implantRepository.js").write_bytes(repo_path.read_bytes())
        print(f"\nBackup → {backup_dir}")
        repo_path.write_text(new_code, encoding="utf-8")
        print(f"Modifié : {repo_path}")
    else:
        print("Aucun changement nécessaire.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
