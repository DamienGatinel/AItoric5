#!/bin/bash
# ============================================================================
# fix_dash_in_ids_complete.sh
# ----------------------------------------------------------------------------
# Élimine TOUTES les références aux identifiants contenant '-' (invalides en
# JS) dans :
#   - src/data/demoData.js  (var DEMO_IMPLANT_..._-..._B64 = `...`;)
#   - src/data/implantRepository.js  (foo_-Nd: { ... })
#   - clean_library/library_manifest.csv  (id avec '-')
#
# C'est un fix idempotent : on peut le relancer sans risque.
# Puis rebuild monolith + protected + copy.
# ============================================================================

set -e

AIOLSCI_DIR="/Users/damiengatinel/Documents/CODES VALIDES/AIOLSCI_CODE/AIOLSci-refactor"
LIBRARY_DIR="/Users/damiengatinel/Documents/clean_library"
PUBLIC_REPO="/Users/damiengatinel/Documents/aiolsci-protected-public"
PASSPHRASE='@Aiolsciisgreat2026!'

cd "$AIOLSCI_DIR"

echo "========================================"
echo "Fix tirets dans tous les identifiants"
echo "========================================"
echo ""

# --- Étape 1 : Backup ---
TIMESTAMP=$(date +%Y%m%d_%H%M%S_dashfix)
BACKUP_DIR="$AIOLSCI_DIR/_backup/$TIMESTAMP"
mkdir -p "$BACKUP_DIR"
cp src/data/demoData.js          "$BACKUP_DIR/"
cp src/data/implantRepository.js "$BACKUP_DIR/"
cp "$LIBRARY_DIR/library_manifest.csv" "$BACKUP_DIR/library_manifest.csv" 2>/dev/null || true
echo "[1/5] Backup → $BACKUP_DIR"
echo ""

# --- Étape 2 : Fix sur les 3 fichiers ---
echo "[2/5] Correction des identifiants avec '-'"
python3 - << 'PYTHON_EOF'
import re
from pathlib import Path

aiolsci_dir = Path("/Users/damiengatinel/Documents/CODES VALIDES/AIOLSCI_CODE/AIOLSci-refactor")
library_dir = Path("/Users/damiengatinel/Documents/clean_library")
demo_path = aiolsci_dir / "src" / "data" / "demoData.js"
repo_path = aiolsci_dir / "src" / "data" / "implantRepository.js"
manifest_path = library_dir / "library_manifest.csv"

# 1. demoData.js : retire TOUTES les declarations 'var DEMO_IMPLANT_..._-..._B64 = ...;'
# (on garde la version NEG correcte si elle existe déjà)
demo = demo_path.read_text(encoding="utf-8")
bad_var_pattern = re.compile(
    r"^var\s+DEMO_IMPLANT_[A-Z0-9_]*-[A-Z0-9_]*_B64\s*=\s*`[^`]+`\s*;?\s*\n?",
    re.MULTILINE,
)
removed_vars = bad_var_pattern.findall(demo)
demo_new = bad_var_pattern.sub("", demo)
print(f"  demoData.js : retire {len(removed_vars)} declaration(s) invalide(s)")

# 2. implantRepository.js : retire les entrées REGISTRY avec '-'
repo = repo_path.read_text(encoding="utf-8")
bad_entry_pattern = re.compile(
    r"^\s+\w+_-[A-Za-z0-9_]+:\s*\{[^}]+\}\s*,?\s*\n?",
    re.MULTILINE,
)
removed_entries = bad_entry_pattern.findall(repo)
repo_new = bad_entry_pattern.sub("", repo)
print(f"  implantRepository.js : retire {len(removed_entries)} entree(s) invalide(s)")

# 3. library_manifest.csv : renomme les ids avec '-' en remplaçant par 'neg'
import pandas as pd
if manifest_path.exists():
    df = pd.read_csv(manifest_path)
    n_renamed = 0
    for col in df.columns:
        if col == "id":
            for i, v in enumerate(df["id"]):
                if isinstance(v, str) and "-" in v:
                    new_v = v.replace("-", "neg")
                    df.at[i, "id"] = new_v
                    n_renamed += 1
        elif col == "varName":
            for i, v in enumerate(df["varName"]):
                if isinstance(v, str) and "-" in v:
                    df.at[i, "varName"] = v.replace("-", "NEG")
        elif col == "encrypted_path":
            # Renomme aussi les chemins de fichier si l'id était là
            for i, v in enumerate(df["encrypted_path"]):
                if isinstance(v, str) and "-" in v:
                    df.at[i, "encrypted_path"] = v.replace("-", "neg")
    print(f"  library_manifest.csv : renomme {n_renamed} id(s) avec '-' en 'neg'")
    df.to_csv(manifest_path, index=False)

# 4. Renomme aussi les fichiers physiques .csv.enc si nécessaires
import os, shutil
for cat_dir in ["monofocal", "edof", "trifocal"]:
    d = library_dir / cat_dir
    if not d.exists():
        continue
    for p in list(d.iterdir()):
        if "-" in p.name and p.is_file():
            new_name = p.name.replace("-", "neg")
            new_p = p.parent / new_name
            if not new_p.exists():
                shutil.move(str(p), str(new_p))
                print(f"  fichier renomme : {p.name}  →  {new_p.name}")

demo_path.write_text(demo_new, encoding="utf-8")
repo_path.write_text(repo_new, encoding="utf-8")

print(f"\nResultat :")
print(f"  demoData.js          : {demo_path.stat().st_size:>12,} octets")
print(f"  implantRepository.js : {repo_path.stat().st_size:>12,} octets")
PYTHON_EOF
echo ""

# --- Étape 3 : Rebuild monolith ---
echo "[3/5] Rebuild dist/monolith.html"
python3 tools/build_monolith.py | tail -3
echo ""

# --- Étape 4 : Build protected ---
echo "[4/5] Build dist/monolith_protected.html"
python3 tools/build_protected.py \
    --input dist/monolith.html \
    --output dist/monolith_protected.html \
    --passphrase "$PASSPHRASE" | tail -5
echo ""

# --- Étape 5 : Copy ---
echo "[5/5] Copy → $PUBLIC_REPO/"
cp dist/monolith_protected.html "$PUBLIC_REPO/"
ls -lh "$PUBLIC_REPO/monolith_protected.html"
echo ""
echo "========================================"
echo "✓ Done. Test :"
echo "  open $PUBLIC_REPO/monolith_protected.html"
echo "========================================"
