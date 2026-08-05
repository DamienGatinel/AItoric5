#!/bin/bash
# ============================================================================
# quick_rebuild.sh — portable build pipeline for AIOLSci
# ----------------------------------------------------------------------------
# Audit P0.5 (2026-05-02) :
#   - relative paths derived from the script location (no hardcoded user dir)
#   - passphrase from env var $AIOLSCI_PROTECT_PASSPHRASE (no hardcoded secret)
#   - profile from env var $AIOLSCI_PROFILE (default: validation)
#   - public-repo copy is OPTIONAL via env var $AIOLSCI_PUBLIC_REPO
# ----------------------------------------------------------------------------
# Pipeline :
#   1. python3 tools/build_monolith.py --profile $AIOLSCI_PROFILE
#      → dist/monolith.html
#   2. python3 tools/build_protected.py
#      → dist/monolith_protected.html (AES-256-GCM encrypted)
#   3. (optional) cp dist/monolith_protected.html "$AIOLSCI_PUBLIC_REPO/"
#
# USAGE :
#   AIOLSCI_PROTECT_PASSPHRASE='your-pass' bash tools/quick_rebuild.sh
#   AIOLSCI_PROTECT_PASSPHRASE='your-pass' \
#     AIOLSCI_PROFILE=internal \
#     AIOLSCI_PUBLIC_REPO=/path/to/public \
#     bash tools/quick_rebuild.sh
# ============================================================================

# Audit 2026-05-02 (post-audit external #7) — strict shell mode.
# `set -e` alone lets a `python3 ... | tail -3` mask a python failure
# behind tail's success. `pipefail` propagates the python exit code.
# `nounset` catches typos in env-var names. Combined : a build that
# announces "✓ Done" actually succeeded.
set -euo pipefail

# Resolve project root from the script location (portable across machines).
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
AIOLSCI_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

# Profile : default = validation (audit-grade build, no debug shortcuts).
PROFILE="${AIOLSCI_PROFILE:-validation}"

# Passphrase : MUST come from env (never hardcoded in the repo).
if [ -z "${AIOLSCI_PROTECT_PASSPHRASE:-}" ]; then
  echo "ERROR : AIOLSCI_PROTECT_PASSPHRASE env var is not set."
  echo "Export it before running, e.g. :"
  echo "  export AIOLSCI_PROTECT_PASSPHRASE='your-passphrase'"
  echo "  bash tools/quick_rebuild.sh"
  exit 1
fi

cd "$AIOLSCI_DIR"

# Sanity : both build scripts must exist and be readable.
test -r "tools/build_monolith.py"  || { echo "ERROR : tools/build_monolith.py missing";  exit 2; }
test -r "tools/build_protected.py" || { echo "ERROR : tools/build_protected.py missing"; exit 2; }

echo "[1/3] Rebuild dist/monolith.html  (profile : $PROFILE)"
python3 tools/build_monolith.py --profile "$PROFILE"
test -s "dist/monolith.html" || { echo "ERROR : dist/monolith.html missing or empty after build";  exit 3; }
echo ""

echo "[2/3] Build dist/monolith_protected.html"
python3 tools/build_protected.py \
    --input  dist/monolith.html \
    --output dist/monolith_protected.html \
    --passphrase "$AIOLSCI_PROTECT_PASSPHRASE"
test -s "dist/monolith_protected.html" || { echo "ERROR : dist/monolith_protected.html missing or empty after build"; exit 4; }
echo ""

# Optional : copy to a public repo / distribution directory.
if [ -n "${AIOLSCI_PUBLIC_REPO:-}" ]; then
  if [ -d "$AIOLSCI_PUBLIC_REPO" ]; then
    echo "[3/3] Copy -> $AIOLSCI_PUBLIC_REPO/"
    cp dist/monolith_protected.html "$AIOLSCI_PUBLIC_REPO/"
    ls -lh "$AIOLSCI_PUBLIC_REPO/monolith_protected.html"
  else
    echo "[3/3] WARNING : AIOLSCI_PUBLIC_REPO=$AIOLSCI_PUBLIC_REPO does not exist, skipping copy"
  fi
else
  echo "[3/3] (skip) AIOLSCI_PUBLIC_REPO not set — no public copy"
fi
echo ""
echo "Done."
echo "  Built : $AIOLSCI_DIR/dist/monolith_protected.html"
echo "  Test  : open '$AIOLSCI_DIR/dist/monolith_protected.html'"
