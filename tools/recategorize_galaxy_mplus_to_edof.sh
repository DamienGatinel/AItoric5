#!/bin/bash
# ============================================================================
# recategorize_galaxy_mplus_to_edof.sh
# ----------------------------------------------------------------------------
# Reclasse les implants Galaxy et Oculentis Mplus de la catégorie "trifocal"
# vers "edof" dans :
#   - src/data/implantRepository.js  (champ category dans le REGISTRY)
#   - clean_library/library_manifest.csv  (colonne category)
#   - clean_library/{trifocal,edof}/  (déplacement des fichiers .csv.enc + PNG)
#
# Puis rebuild monolith + protected + copy.
# ============================================================================

set -e

AIOLSCI_DIR="/Users/damiengatinel/Documents/CODES VALIDES/AIOLSCI_CODE/AIOLSci-refactor"
LIBRARY_DIR="/Users/damiengatinel/Documents/clean_library"
PUBLIC_REPO="/Users/damiengatinel/Documents/aiolsci-protected-public"
PASSPHRASE='@Aiolsciisgreat2026!'

cd "$AIOLSCI_DIR"

echo "========================================"
echo "Reclasser Galaxy + Mplus en EDOF"
echo "========================================"
echo ""

# --- Étape 1 : Backup ---
TIMESTAMP=$(date +%Y%m%d_%H%M%S_recat)
BACKUP_DIR="$AIOLSCI_DIR/_backup/$TIMESTAMP"
mkdir -p "$BACKUP_DIR"
cp src/data/implantRepository.js "$BACKUP_DIR/"
cp "$LIBRARY_DIR/library_manifest.csv" "$BACKUP_DIR/library_manifest.csv" 2>/dev/null || true
echo "[1/4] Backup → $BACKUP_DIR"
echo ""

# --- Étape 2 : Reclassification ---
echo "[2/4] Reclassification dans les fichiers"
python3 - << 'PYTHON_EOF'
import re
import shutil
from pathlib import Path

aiolsci_dir = Path("/Users/damiengatinel/Documents/CODES VALIDES/AIOLSCI_CODE/AIOLSci-refactor")
library_dir = Path("/Users/damiengatinel/Documents/clean_library")
repo_path = aiolsci_dir / "src" / "data" / "implantRepository.js"
manifest_path = library_dir / "library_manifest.csv"

# Patterns d'ids à reclasser (matchent galaxy*, mplus*, rayner_galaxy*, oculentis_mplus*)
RECLASS_PATTERNS = [
    re.compile(r"^galaxy(?:_\w+)?$", re.IGNORECASE),
    re.compile(r"^rayner_galaxy(?:_\w+)?$", re.IGNORECASE),
    re.compile(r"^oculentis_mplus(?:_\w+)?$", re.IGNORECASE),
]

def should_reclass(implant_id: str) -> bool:
    if not implant_id:
        return False
    return any(p.match(implant_id) for p in RECLASS_PATTERNS)


# --- 1. implantRepository.js ---
repo = repo_path.read_text(encoding="utf-8")

# Pattern pour matcher chaque entrée
entry_re = re.compile(
    r'(\s+)(\w+):(\s*\{[^}]*?varName:\s*"[^"]+"[^}]*?displayName:\s*"[^"]+"[^}]*?color:\s*"[^"]+"[^}]*?category:\s*")'
    r'(trifocal|monofocal|edof)'
    r'(")',
    re.DOTALL
)
n_repo_changes = 0
def replace_cat(m):
    global n_repo_changes
    indent, iid, prefix, current_cat, suffix = m.groups()
    if should_reclass(iid) and current_cat != "edof":
        n_repo_changes += 1
        print(f"  REPO {iid}: {current_cat} → edof")
        return f"{indent}{iid}:{prefix}edof{suffix}"
    return m.group(0)

repo_new = entry_re.sub(replace_cat, repo)
print(f"  implantRepository.js : {n_repo_changes} entrees reclassees")

# --- 2. library_manifest.csv ---
import pandas as pd
n_manifest_changes = 0
manifest_df = None
if manifest_path.exists():
    manifest_df = pd.read_csv(manifest_path)
    if "id" in manifest_df.columns and "category" in manifest_df.columns:
        for idx, row in manifest_df.iterrows():
            iid = str(row.get("id", ""))
            old_cat = str(row.get("category", ""))
            if should_reclass(iid) and old_cat != "edof":
                manifest_df.at[idx, "category"] = "edof"
                # Met aussi à jour l'encrypted_path si le repertoire change
                old_path = str(row.get("encrypted_path", ""))
                if "/trifocal/" in old_path:
                    manifest_df.at[idx, "encrypted_path"] = old_path.replace("/trifocal/", "/edof/")
                n_manifest_changes += 1
                print(f"  MANIFEST {iid}: trifocal → edof")
print(f"  library_manifest.csv : {n_manifest_changes} entrees reclassees")

# --- 3. Déplacement physique des fichiers .csv.enc et .png ---
trifocal_dir = library_dir / "trifocal"
edof_dir = library_dir / "edof"
edof_dir.mkdir(parents=True, exist_ok=True)
n_files_moved = 0
if trifocal_dir.exists():
    for p in list(trifocal_dir.iterdir()):
        # Extrait le base id (sans extension)
        name = p.name
        # Cas .csv.enc
        if name.endswith(".csv.enc"):
            base = name[:-len(".csv.enc")]
        elif name.endswith("_diagnostic.png"):
            base = name[:-len("_diagnostic.png")]
        else:
            continue
        if should_reclass(base):
            target = edof_dir / name
            if not target.exists():
                shutil.move(str(p), str(target))
                print(f"  MOVED {name}: trifocal/ → edof/")
                n_files_moved += 1
print(f"  Fichiers deplaces : {n_files_moved}")

# Écrit les modifications
repo_path.write_text(repo_new, encoding="utf-8")
if manifest_df is not None:
    manifest_df.to_csv(manifest_path, index=False)

print()
print(f"Resume :")
print(f"  REGISTRY entries reclassees    : {n_repo_changes}")
print(f"  Manifest rows reclassees       : {n_manifest_changes}")
print(f"  Fichiers physiques deplaces    : {n_files_moved}")
PYTHON_EOF
echo ""

# --- Étape 3 : Rebuild + protect ---
echo "[3/4] Rebuild dist/monolith.html + monolith_protected.html"
python3 tools/build_monolith.py | tail -3
python3 tools/build_protected.py \
    --input dist/monolith.html \
    --output dist/monolith_protected.html \
    --passphrase "$PASSPHRASE" | tail -5
echo ""

# --- Étape 4 : Copy ---
echo "[4/4] Copy → $PUBLIC_REPO/"
cp dist/monolith_protected.html "$PUBLIC_REPO/"
ls -lh "$PUBLIC_REPO/monolith_protected.html"
echo ""
echo "========================================"
echo "✓ Done. Test :"
echo "  open $PUBLIC_REPO/monolith_protected.html"
echo "========================================"
