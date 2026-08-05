#!/bin/bash
# ============================================================================
# launch_full_import.sh
# ----------------------------------------------------------------------------
# Pipeline complet en mode REPLACE :
#   1. Backup demoData.js et implantRepository.js (rollback possible)
#   2. CLEAR : vide les anciens implants démo (DEMO_IMPLANT_*_B64 + REGISTRY)
#   3. Import des 134 implants du clean_library/ dans AIOLSci (zéro collision)
#   4. Rebuild dist/monolith.html
#   5. Build dist/monolith_protected.html (chiffré AES-256)
#   6. Copy monolith_protected.html → ~/Documents/aiolsci-protected-public/
#   7. Affiche la commande GitHub Desktop ou git pour pousser
#
# Estimation : ~10 minutes
#
# USAGE :  bash launch_full_import.sh
# ============================================================================

set -e

AIOLSCI_DIR="/Users/damiengatinel/Documents/CODES VALIDES/AIOLSCI_CODE/AIOLSci-refactor"
LIBRARY_DIR="/Users/damiengatinel/Documents/clean_library"
LIBRARY_KEY="/Users/damiengatinel/Documents/CODES VALIDES/AXISYMETRISATION WF/clean_library.key"
PUBLIC_REPO="/Users/damiengatinel/Documents/aiolsci-protected-public"
PASSPHRASE='@Aiolsciisgreat2026!'

cd "$AIOLSCI_DIR"

echo "========================================"
echo "AIOLSci — Full library REPLACE pipeline"
echo "========================================"
echo ""

# --- Étape 1 : Backup explicite ---
TIMESTAMP=$(date +%Y%m%d_%H%M%S)
BACKUP_DIR="$AIOLSCI_DIR/_backup/$TIMESTAMP"
mkdir -p "$BACKUP_DIR"
cp src/data/demoData.js          "$BACKUP_DIR/"
cp src/data/implantRepository.js "$BACKUP_DIR/"
echo "[1/6] Backup → $BACKUP_DIR"
echo ""

# --- Étape 2 : Clear des anciens implants ---
echo "[2/6] Clear des anciens implants démo (DEMO_IMPLANT_*_B64 + REGISTRY)"
python3 tools/clear_implants.py
echo ""

# --- Étape 3 : Import des nouveaux ---
echo "[3/6] Import des 134 implants du clean_library/ (zéro collision attendue)"
echo ""
python3 tools/import_clean_library.py \
    --library "$LIBRARY_DIR" \
    --key     "$LIBRARY_KEY" \
    --no-rebuild

echo ""
echo "[4/6] Rebuild dist/monolith.html"
python3 tools/build_monolith.py | tail -3
echo ""

# --- Étape 5 : Génération du monolith protégé ---
echo "[5/6] Build dist/monolith_protected.html (AES-256 + PBKDF2 600k)"
python3 tools/build_protected.py \
    --input dist/monolith.html \
    --output dist/monolith_protected.html \
    --passphrase "$PASSPHRASE"
echo ""

# --- Étape 6 : Copie vers le repo public ---
echo "[6/6] Copy → $PUBLIC_REPO/"
cp dist/monolith_protected.html "$PUBLIC_REPO/"
ls -lh "$PUBLIC_REPO/monolith_protected.html"
echo ""

echo "========================================"
echo "✓ Done"
echo "========================================"
echo ""
echo "Pour pousser la nouvelle version sur GitHub :"
echo ""
echo "Option A — GitHub Desktop :"
echo "  1. Ouvrez GitHub Desktop"
echo "  2. Current Repository → aiolsci-protected"
echo "  3. Vous verrez monolith_protected.html modifié"
echo "  4. Summary : 'Add 134 clean implants from library'"
echo "  5. Commit to main → Push origin"
echo ""
echo "Option B — Terminal :"
echo "  cd \"$PUBLIC_REPO\" && git add monolith_protected.html && git commit -m 'Add 134 clean implants from library' && git push"
echo ""
echo "Backup local en cas de problème : $BACKUP_DIR"
echo ""
echo "Pour rollback (si besoin) :"
echo "  cp $BACKUP_DIR/demoData.js          $AIOLSCI_DIR/src/data/"
echo "  cp $BACKUP_DIR/implantRepository.js $AIOLSCI_DIR/src/data/"
echo "  cd $AIOLSCI_DIR && python3 tools/build_monolith.py"
