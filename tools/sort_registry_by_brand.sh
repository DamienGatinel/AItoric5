#!/bin/bash
# ============================================================================
# sort_registry_by_brand.sh
# ----------------------------------------------------------------------------
# Réorganise implantRepository.js en groupant les implants par catégorie
# puis par marque puis par puissance, avec des commentaires séparateurs.
#
# Catégories : monofocal → edof → trifocal
# Marques     : Alcon → BVI Physiol → B&L → Hoya → JJ Tecnis → Zeiss →
#               Crystalens → Rayner → autres
# Puissance   : ascendant (5D, 10D, 14D, 18D, 20D, 22D, 30D, …)
#
# Puis rebuild monolith + protected + copy.
# ============================================================================

set -e

AIOLSCI_DIR="/Users/damiengatinel/Documents/CODES VALIDES/AIOLSCI_CODE/AIOLSci-refactor"
PUBLIC_REPO="/Users/damiengatinel/Documents/aiolsci-protected-public"
PASSPHRASE='@Aiolsciisgreat2026!'

cd "$AIOLSCI_DIR"

echo "========================================"
echo "Sort REGISTRY by category → brand → power"
echo "========================================"
echo ""

# --- Backup ---
TIMESTAMP=$(date +%Y%m%d_%H%M%S_sort)
BACKUP_DIR="$AIOLSCI_DIR/_backup/$TIMESTAMP"
mkdir -p "$BACKUP_DIR"
cp src/data/implantRepository.js "$BACKUP_DIR/"
echo "[1/4] Backup → $BACKUP_DIR"
echo ""

# --- Réorganisation Python ---
echo "[2/4] Tri du REGISTRY"
python3 - << 'PYTHON_EOF'
import re
from pathlib import Path

repo_path = Path("src/data/implantRepository.js")
code = repo_path.read_text(encoding="utf-8")

# Localise le bloc var REGISTRY = { ... } via balanced braces
m_reg = re.search(r"(var\s+REGISTRY\s*=\s*\{)", code)
if not m_reg:
    raise SystemExit("REGISTRY introuvable")
open_pos = m_reg.end() - 1

depth = 0
pos = open_pos
in_str = None
while pos < len(code):
    c = code[pos]
    if in_str:
        if c == "\\":
            pos += 2; continue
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
close_pos = pos
body = code[open_pos + 1 : close_pos]

# Parse les entrées
entry_pattern = re.compile(
    r'(\w+)\s*:\s*\{\s*'
    r'varName:\s*"([^"]+)"\s*,\s*'
    r'displayName:\s*"([^"]+)"\s*,\s*'
    r'color:\s*"([^"]+)"\s*,\s*'
    r'category:\s*"([^"]+)"\s*\}',
    re.DOTALL
)
entries = []
for m in entry_pattern.finditer(body):
    entries.append({
        "id": m.group(1),
        "varName": m.group(2),
        "displayName": m.group(3),
        "color": m.group(4),
        "category": m.group(5),
    })
print(f"  Entrées parsées : {len(entries)}")

# Brand detection à partir du préfixe de l'id
BRAND_PREFIXES = [
    ("alcon",       "Alcon"),
    ("panoptixpro", "Alcon"),
    ("acufocus",    "Acufocus"),
    ("akunex",      "Akunex"),
    ("asphina",     "Zeiss"),       # Asphina = Zeiss (mais id sans préfixe zeiss_)
    ("asquelio",    "Asquelio"),
    ("bl_",         "Bausch & Lomb"),
    ("bvi",         "BVI Physiol"),
    ("crystalens",  "Crystalens"),
    ("envy",        "Envy (BVI/Envista)"),
    ("freedom",     "Freedom"),
    ("hanita",      "Hanita"),
    ("hoya",        "Hoya"),
    ("jj_",         "Johnson & Johnson"),
    ("medicontour", "Medicontour"),
    ("miniwell",    "Miniwell"),
    ("nidek",       "Nidek"),
    ("oculentis",   "Oculentis"),
    ("odissey",     "Odyssey"),
    ("rayner",      "Rayner"),
    ("rxsight",     "RxSight"),
    ("sav",         "SAV"),
    ("synthesis",   "Synthesis"),
    ("voptica",     "Voptica"),
    ("zeiss",       "Zeiss"),
]
# Ordre d'affichage des marques (les plus connues d'abord)
BRAND_DISPLAY_ORDER = [
    "Alcon", "Johnson & Johnson", "Bausch & Lomb", "Zeiss", "Hoya",
    "BVI Physiol", "Rayner", "Crystalens", "Hanita", "Medicontour",
    "Oculentis", "Acufocus", "Akunex", "Asquelio", "Envy (BVI/Envista)",
    "Freedom", "Miniwell", "Nidek", "Odyssey", "RxSight", "SAV",
    "Synthesis", "Voptica",
]

def brand_of(implant_id):
    iid = implant_id.lower()
    for prefix, name in BRAND_PREFIXES:
        if iid.startswith(prefix):
            return name
    return "Other"

def power_of(implant_id):
    # Extrait XXd ou NEGXXD final
    m = re.search(r"_(neg)?(\d+)d?$", implant_id, re.IGNORECASE)
    if m:
        sign = -1 if m.group(1) else 1
        return sign * int(m.group(2))
    return 0

# Tri
CATEGORY_ORDER = {"monofocal": 0, "edof": 1, "trifocal": 2}
brand_idx = {b: i for i, b in enumerate(BRAND_DISPLAY_ORDER)}
def key(e):
    return (
        CATEGORY_ORDER.get(e["category"], 99),
        brand_idx.get(brand_of(e["id"]), 99),
        power_of(e["id"]),
        e["id"],
    )
entries.sort(key=key)

# Génère le nouveau body avec commentaires
lines = [""]
prev_cat = None
prev_brand = None
for e in entries:
    cat = e["category"]
    brand = brand_of(e["id"])
    if cat != prev_cat:
        lines.append("")
        lines.append(f"    // ╔══════════════════════════════════════════════════════════════════════")
        lines.append(f"    // ║  {cat.upper()}")
        lines.append(f"    // ╚══════════════════════════════════════════════════════════════════════")
        prev_cat = cat
        prev_brand = None
    if brand != prev_brand:
        lines.append(f"    // ── {brand} ──")
        prev_brand = brand
    # Pad pour alignement
    pad = " " * max(1, 30 - len(e["id"]))
    lines.append(
        f'    {e["id"]}:{pad}'
        f'{{ varName: "{e["varName"]}", '
        f'displayName: "{e["displayName"]}", '
        f'color: "{e["color"]}", '
        f'category: "{e["category"]}" }},'
    )
# Retire la dernière virgule
if lines[-1].rstrip().endswith(","):
    lines[-1] = lines[-1].rstrip().rstrip(",")
new_body = "\n".join(lines) + "\n  "

new_code = code[:open_pos + 1] + new_body + code[close_pos:]
repo_path.write_text(new_code, encoding="utf-8")

# Stats
from collections import Counter
cat_counts = Counter(e["category"] for e in entries)
brand_counts = Counter(brand_of(e["id"]) for e in entries)
print(f"  Par catégorie : {dict(cat_counts)}")
print(f"  Top 10 marques : {brand_counts.most_common(10)}")
print(f"  Total: {len(entries)} implants")
PYTHON_EOF
echo ""

# --- Rebuild monolith ---
echo "[3/4] Rebuild dist/monolith.html"
python3 tools/build_monolith.py | tail -3
echo ""

# --- Build protected + copy ---
echo "[4/4] Rebuild monolith_protected.html + copy"
python3 tools/build_protected.py \
    --input dist/monolith.html \
    --output dist/monolith_protected.html \
    --passphrase "$PASSPHRASE" | tail -5
cp dist/monolith_protected.html "$PUBLIC_REPO/"
ls -lh "$PUBLIC_REPO/monolith_protected.html"
echo ""
echo "========================================"
echo "✓ Done. Test : open $PUBLIC_REPO/monolith_protected.html"
echo "========================================"
