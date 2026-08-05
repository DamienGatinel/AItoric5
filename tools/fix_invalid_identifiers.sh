#!/bin/bash
# ============================================================================
# fix_invalid_identifiers.sh
# ----------------------------------------------------------------------------
# Corrige les identifiants JavaScript contenant des '-' (invalides) dans
# demoData.js et implantRepository.js. Ex : crystalens_symbiose_mid_-22d
# devient crystalens_symbiose_mid_neg22d.
#
# Puis rebuild monolith + protected + copy.
# ============================================================================

set -e

AIOLSCI_DIR="/Users/damiengatinel/Documents/CODES VALIDES/AIOLSCI_CODE/AIOLSci-refactor"
PUBLIC_REPO="/Users/damiengatinel/Documents/aiolsci-protected-public"
PASSPHRASE='@Aiolsciisgreat2026!'

cd "$AIOLSCI_DIR"

echo "========================================"
echo "Fix invalid JS identifiers + rebuild"
echo "========================================"
echo ""

# --- Étape 1 : Backup ---
TIMESTAMP=$(date +%Y%m%d_%H%M%S_idfix)
BACKUP_DIR="$AIOLSCI_DIR/_backup/$TIMESTAMP"
mkdir -p "$BACKUP_DIR"
cp src/data/demoData.js          "$BACKUP_DIR/"
cp src/data/implantRepository.js "$BACKUP_DIR/"
echo "[1/4] Backup → $BACKUP_DIR"
echo ""

# --- Étape 2 : Fix des identifiants invalides ---
echo "[2/4] Correction des identifiants contenant '-'"
python3 - << 'PYTHON_EOF'
import re
from pathlib import Path

demo_path = Path("src/data/demoData.js")
repo_path = Path("src/data/implantRepository.js")
demo = demo_path.read_text(encoding="utf-8")
repo = repo_path.read_text(encoding="utf-8")

# 1. Corrige les noms de variables : DEMO_IMPLANT_X_-YD_B64 → DEMO_IMPLANT_X_NEGYD_B64
var_pattern = re.compile(r"DEMO_IMPLANT_[A-Z0-9_]*?-[A-Z0-9_]*?_B64")
problematic_vars = set(var_pattern.findall(demo + repo))
print(f"  Variables JS à renommer: {len(problematic_vars)}")
for old in sorted(problematic_vars):
    # Remplace tous les '-' par 'NEG'
    new = old.replace("-", "NEG")
    demo = demo.replace(old, new)
    repo = repo.replace(old, new)
    print(f"    {old}  →  {new}")

# 2. Corrige les clés d'objet REGISTRY : id_-22d: → id_neg22d:
#    Pattern : début de ligne, indent, mot_-chiffres+lettres:
key_pattern = re.compile(r"^(\s+)(\w+_)-(\w+):", re.MULTILINE)
n_keys = 0
def fix_key(m):
    global n_keys
    n_keys += 1
    return f"{m.group(1)}{m.group(2)}neg{m.group(3)}:"
repo_new = key_pattern.sub(fix_key, repo)
print(f"  Clés REGISTRY à renommer: {n_keys}")

demo_path.write_text(demo, encoding="utf-8")
repo_path.write_text(repo_new, encoding="utf-8")
print(f"  Corrections appliquées")
PYTHON_EOF
echo ""

# --- Étape 3 : Rebuild monolith ---
echo "[3/4] Rebuild dist/monolith.html"
python3 tools/build_monolith.py | tail -3
echo ""

# --- Étape 4 : Build protected + copy ---
echo "[4/4] Rebuild monolith_protected.html + copy"
python3 tools/build_protected.py \
    --input dist/monolith.html \
    --output dist/monolith_protected.html \
    --passphrase "$PASSPHRASE" | tail -5
cp dist/monolith_protected.html "$PUBLIC_REPO/"
ls -lh "$PUBLIC_REPO/monolith_protected.html"
echo ""
echo "========================================"
echo "✓ Done. Test localement :"
echo "  open $PUBLIC_REPO/monolith_protected.html"
echo "========================================"
