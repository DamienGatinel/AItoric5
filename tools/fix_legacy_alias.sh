#!/bin/bash
# ============================================================================
# fix_legacy_alias.sh
# ----------------------------------------------------------------------------
# Retire la ligne "const DEMO_IMPLANT_B64 = DEMO_IMPLANT_MONO_B64;" de
# demoData.js qui référence une variable inexistante après le clear.
#
# Cette ligne héritée d'une ancienne version cause une ReferenceError au
# chargement, ce qui empêche app-monolith.js de voir DEMO_PENTACAM_B64.
#
# Puis rebuild monolith.html + monolith_protected.html + copy.
# ============================================================================

set -e

AIOLSCI_DIR="/Users/damiengatinel/Documents/CODES VALIDES/AIOLSCI_CODE/AIOLSci-refactor"
PUBLIC_REPO="/Users/damiengatinel/Documents/aiolsci-protected-public"
PASSPHRASE='@Aiolsciisgreat2026!'

cd "$AIOLSCI_DIR"

echo "========================================"
echo "Fix legacy alias + rebuild + copy"
echo "========================================"
echo ""

# --- Étape 1 : Backup ---
TIMESTAMP=$(date +%Y%m%d_%H%M%S_fix)
BACKUP_DIR="$AIOLSCI_DIR/_backup/$TIMESTAMP"
mkdir -p "$BACKUP_DIR"
cp src/data/demoData.js "$BACKUP_DIR/"
echo "[1/4] Backup → $BACKUP_DIR"
echo ""

# --- Étape 2 : Retirer la ligne morte ---
echo "[2/4] Retrait des lignes legacy fallback dans demoData.js"
python3 - << 'PYTHON_EOF'
import re
from pathlib import Path

p = Path("src/data/demoData.js")
code = p.read_text(encoding="utf-8")

# Retire les lignes "const DEMO_IMPLANT_B64 = DEMO_IMPLANT_MONO_B64;" et variantes
# qui référencent une variable inexistante depuis le clear.
patterns = [
    r"^\s*(?:var|const|let)\s+DEMO_IMPLANT_B64\s*=\s*DEMO_IMPLANT_\w+_B64\s*;.*\n?",
    r"^\s*//\s*legacy fallback.*\n?",
]
n_removed = 0
for pat in patterns:
    new_code, n = re.subn(pat, "", code, flags=re.MULTILINE)
    n_removed += n
    code = new_code

p.write_text(code, encoding="utf-8")
print(f"  Lignes legacy retirées: {n_removed}")
print(f"  Nouveau size : {p.stat().st_size:,} octets")
PYTHON_EOF
echo ""

# --- Étape 3 : Rebuild monolith ---
echo "[3/4] Rebuild dist/monolith.html"
python3 tools/build_monolith.py | tail -3
echo ""

# --- Étape 4 : Re-build protected + copy ---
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
