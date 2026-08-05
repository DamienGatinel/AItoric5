#!/bin/bash
# ============================================================================
# push_to_github.sh
# ----------------------------------------------------------------------------
# Commit + push de monolith_protected.html dans le repo aiolsci-protected.
#
# USAGE :  bash push_to_github.sh ["message de commit optionnel"]
# ============================================================================

set -e

PUBLIC_REPO="/Users/damiengatinel/Documents/aiolsci-protected-public"
DEFAULT_MSG="Update protected build (134 implants, freeze defocus default, collapsible categories)"
COMMIT_MSG="${1:-$DEFAULT_MSG}"

cd "$PUBLIC_REPO"

echo "========================================"
echo "Push to GitHub : aiolsci-protected"
echo "========================================"
echo ""

# Diff status
echo "État actuel du repo :"
git status --short
echo ""

# Add the file
git add monolith_protected.html

# Check if anything to commit
if git diff --cached --quiet; then
    echo "Aucun changement à committer (le fichier est identique au dernier commit)."
    echo "Rien à pousser."
    exit 0
fi

# Show what will be committed
echo "À committer :"
git diff --cached --stat
echo ""

# Commit
echo "Message de commit : \"$COMMIT_MSG\""
git commit -m "$COMMIT_MSG"
echo ""

# Push
echo "Push vers GitHub..."
git push
echo ""

echo "========================================"
echo "✓ Done. Vérifiez sur :"
echo "  https://github.com/DamienGatinel/aiolsci-protected"
echo "========================================"
