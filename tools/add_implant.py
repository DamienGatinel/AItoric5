#!/usr/bin/env python3
"""Ajouter un implant (fichier CSV de front d'onde) a la base de donnees demo.

Depuis la Phase N2 (registre data-driven), l'ajout d'un implant se resume a :
  1. Ajouter la constante DEMO_IMPLANT_<ID>_B64 dans src/data/demoData.js
  2. Ajouter l'entree {varName, displayName, color, category} dans le REGISTRY
     de src/data/implantRepository.js
  3. Rebuild dist/monolith.html (automatique)

AUCUNE edition de src/app-monolith.js n'est necessaire : loadDemo() itere sur
le REGISTRY. Pareil pour l'eventuel monolithe HTML — la source de verite est
toujours src/, et le monolithe est regenere par build_monolith.py.

EXEMPLE

    python3 tools/add_implant.py IMPLANT.csv \\
        --id mon_id \\
        --name "Nom - Type" \\
        --type trifocal \\
        --color '#9333ea'

OPTIONS

    --id             identifiant court (ex: 'asquelio')
    --name           nom commercial complet (ex: 'Asquelio - Trifocal')
    --type           monofocal | edof | trifocal
    --color          couleur hex (ex: '#9333ea')
    --max-grid       taille max grille (defaut 256, anti-alias au-dessus)
    --dry-run        simule sans modifier
    --no-rebuild     ne pas regenerer dist/monolith.html a la fin

PREREQUIS
    pip3 install --break-system-packages numpy
"""

from __future__ import annotations

import argparse
import base64
import gzip
import io
import json
import os
import re
import shutil
import sys
import tempfile
from typing import List, Tuple


# ═══════════════════════════════════════════════════════════════════════════
#  Support des fichiers .csv.enc cryptes par AXISYMETRISATION WF/library_crypto.py
#  (Fernet AES-128 + HMAC, header magic AIOLLIB1)
# ═══════════════════════════════════════════════════════════════════════════

CRYPTO_MAGIC = b"AIOLLIB1"


def _is_enc_file(path: str) -> bool:
    """Detecte un fichier crypte par sa magic header."""
    try:
        with open(path, "rb") as f:
            return f.read(len(CRYPTO_MAGIC)) == CRYPTO_MAGIC
    except OSError:
        return False


def _decrypt_to_tempfile(enc_path: str, key_path: str) -> str:
    """
    Decrypte un .csv.enc et ecrit le clair dans un fichier temporaire.
    Renvoie le chemin du fichier temp (a supprimer apres usage).
    Necessite cryptography et la cle Fernet du build.
    """
    try:
        from cryptography.fernet import Fernet, InvalidToken  # type: ignore
    except ImportError as e:
        raise RuntimeError(
            "cryptography requis pour lire les .csv.enc.\n"
            "  pip install cryptography  (ou --break-system-packages sur macOS)"
        ) from e

    with open(key_path, "rb") as f:
        key = f.read().strip()
    if len(key) != 44:
        raise RuntimeError(
            f"Cle Fernet invalide ({len(key)} octets, attendu 44) : {key_path}")

    with open(enc_path, "rb") as f:
        ciphertext = f.read()
    if ciphertext.startswith(CRYPTO_MAGIC):
        ciphertext = ciphertext[len(CRYPTO_MAGIC):]

    try:
        clear = Fernet(key).decrypt(ciphertext)
    except InvalidToken as e:
        raise RuntimeError(
            f"Decryption echouee : cle incorrecte ou fichier corrompu ({enc_path})"
        ) from e

    tmp = tempfile.NamedTemporaryFile(
        prefix="aiolsci_decrypted_", suffix=".csv", delete=False)
    tmp.write(clear)
    tmp.close()
    return tmp.name


def _resolve_input_path(input_path: str, key_path: str | None) -> Tuple[str, bool]:
    """
    Si l'input est un .enc, le decrypte vers un fichier temp et renvoie son
    chemin. Sinon, renvoie le chemin tel quel.

    Returns
    -------
    (effective_path, is_temp)
        is_temp=True si le caller doit supprimer le fichier apres usage.
    """
    if input_path.lower().endswith(".enc") or _is_enc_file(input_path):
        if key_path is None:
            raise RuntimeError(
                f"Le fichier {input_path} semble crypte. "
                f"Fournir --key chemin/vers/clean_library.key")
        tmp = _decrypt_to_tempfile(input_path, key_path)
        return tmp, True
    return input_path, False


# ═══════════════════════════════════════════════════════════════════════════
#  Encodage CSV -> gzip + base64
# ═══════════════════════════════════════════════════════════════════════════


def parse_csv_wavefront(csv_path: str) -> Tuple[List[float], List[float], List[List], float]:
    """Parse le CSV au format [diameter, x...] / [yi, w...] avec NaN hors pupille."""
    with open(csv_path, "r") as f:
        raw_lines = [line.strip() for line in f if line.strip()]
    first_row = raw_lines[0]
    sep = ";" if first_row.count(";") > first_row.count(",") else ","
    rows = [line.split(sep) for line in raw_lines]

    def parse_cell(s: str) -> float:
        s = s.strip()
        if s == "" or s.lower() in ("nan", "null", "none"):
            return float("nan")
        try:
            return float(s.replace(",", "."))
        except ValueError:
            return float("nan")

    data_start = 0
    while data_start < len(rows):
        v = parse_cell(rows[data_start][0])
        if v == v and v > 0.5:
            break
        data_start += 1
    if data_start >= len(rows) - 1:
        raise ValueError("Diameter row not found in CSV")

    diameter = parse_cell(rows[data_start][0])
    x = [parse_cell(s) for s in rows[data_start][1:]]
    nx = len(x)

    y: List[float] = []
    w_2d: List[List] = []
    for iy in range(data_start + 1, len(rows)):
        if len(rows[iy]) < 2:
            continue
        y.append(parse_cell(rows[iy][0]))
        row_w = []
        for ix in range(nx):
            if ix + 1 < len(rows[iy]):
                v = parse_cell(rows[iy][ix + 1])
                row_w.append(None if v != v else v)
            else:
                row_w.append(None)
        w_2d.append(row_w)

    if len(x) >= 2 and x[1] < x[0]:
        x = list(reversed(x))
        w_2d = [list(reversed(row)) for row in w_2d]
    if len(y) >= 2 and y[1] < y[0]:
        y = list(reversed(y))
        w_2d = list(reversed(w_2d))

    return x, y, w_2d, diameter


def resample_grid(x, y, w_2d, diameter, max_n: int = 256):
    import numpy as np  # type: ignore

    nx, ny = len(x), len(y)
    if nx <= max_n and ny <= max_n:
        return x, y, w_2d

    step_x = max(1, int(np.ceil(nx / max_n)))
    step_y = max(1, int(np.ceil(ny / max_n)))
    arr = np.array(
        [[float("nan") if v is None else v for v in row] for row in w_2d],
        dtype=np.float64,
    )
    new_nx = nx // step_x
    new_ny = ny // step_y
    arr_trim = arr[: new_ny * step_y, : new_nx * step_x]
    arr_reshaped = arr_trim.reshape(new_ny, step_y, new_nx, step_x)
    with np.errstate(invalid="ignore"):
        arr_resampled = np.nanmean(arr_reshaped, axis=(1, 3))

    x_new = [x[i * step_x] for i in range(new_nx)]
    y_new = [y[i * step_y] for i in range(new_ny)]

    w_new = []
    for iy in range(new_ny):
        row = []
        for ix in range(new_nx):
            v = arr_resampled[iy, ix]
            row.append(None if np.isnan(v) else float(v))
        w_new.append(row)

    return x_new, y_new, w_new


def encode_implant(csv_path: str, max_grid: int = 256):
    print(f"  [1/4] Lecture du CSV : {csv_path}")
    x, y, w_2d, diameter = parse_csv_wavefront(csv_path)
    print(f"        Grille brute : {len(x)} x {len(y)}, diametre {diameter:.3f} mm")

    if len(x) > max_grid or len(y) > max_grid:
        print(f"  [2/4] Resampling vers {max_grid}x{max_grid} (anti-alias)...")
        x, y, w_2d = resample_grid(x, y, w_2d, diameter, max_grid)
        print(f"        Grille resamplee : {len(x)} x {len(y)}")
    else:
        print(f"  [2/4] Pas de resampling necessaire.")

    payload = {
        "x": x, "y": y, "w": w_2d,
        "diameter": diameter,
        "refWavelengthNm": 543,
    }
    json_str = json.dumps(payload, separators=(",", ":"))
    print(f"  [3/4] JSON : {len(json_str):,} chars")

    gz = gzip.compress(json_str.encode("utf-8"), compresslevel=9)
    b64 = base64.b64encode(gz).decode("ascii")
    print(f"  [4/4] Gzip+Base64 : {len(b64):,} chars ({len(b64)/1024:.1f} kB)")

    return b64


# ═══════════════════════════════════════════════════════════════════════════
#  Ajout dans demoData.js + implantRepository.js
# ═══════════════════════════════════════════════════════════════════════════


def _safe_write(path: str, new_code: str, dry_run: bool = False) -> None:
    if dry_run:
        print(f"    [DRY-RUN] {path}  ({len(new_code):,} chars)")
        return
    shutil.copy(path, path + ".bak")
    with open(path, "w") as f:
        f.write(new_code)


def add_demo_const(demo_path: str, var_name: str, b64: str, dry_run: bool) -> bool:
    """Ajoute `var VAR_NAME = \\`b64\\`;` apres le dernier DEMO_IMPLANT_*_B64.

    Cas particulier : si AUCUNE constante DEMO_IMPLANT_*_B64 n'existe encore
    (ex. apres un clear_implants.py), insere apres la derniere constante de
    type DEMO_*_B64 (Pentacam, etc.) ou a defaut a la fin du fichier.

    Renvoie True si ajoute, False si deja present."""
    with open(demo_path, "r") as f:
        code = f.read()
    if re.search(rf"\b{re.escape(var_name)}\s*=", code):
        return False

    # Stratégie 1 : après le dernier DEMO_IMPLANT_*_B64
    matches = list(re.finditer(
        r"(?:var|const|let)\s+DEMO_IMPLANT_\w+_B64\s*=\s*`[^`]+`\s*;?",
        code,
    ))
    if matches:
        insertion = matches[-1].end()
    else:
        # Stratégie 2 : après la dernière constante DEMO_*_B64 (Pentacam, etc.)
        matches2 = list(re.finditer(
            r"(?:var|const|let)\s+DEMO_\w+_B64\s*=\s*`[^`]+`\s*;?",
            code,
        ))
        if matches2:
            insertion = matches2[-1].end()
        else:
            # Stratégie 3 : à la toute fin du fichier
            insertion = len(code.rstrip()) if code else 0

    new_decl = f"\nvar {var_name} = `{b64}`;\n"
    _safe_write(demo_path, code[:insertion] + new_decl + code[insertion:], dry_run)
    return True


def add_registry_entry(repo_path: str, id_short: str, var_name: str,
                        display_name: str, color: str, category: str,
                        dry_run: bool) -> bool:
    """Ajoute une entree enrichie dans le REGISTRY.

    Format ajoute :
        idShort: { varName: "...", displayName: "...", color: "#...", category: "..." }
    """
    with open(repo_path, "r") as f:
        code = f.read()

    # Idempotence : entry existe deja ?
    if re.search(rf'\b{re.escape(id_short)}\s*:\s*\{{', code):
        return False

    # Trouve la section du REGISTRY correspondant a la categorie demandee.
    # On veut inserer apres la derniere entree de meme categorie, ou a defaut
    # avant la fermeture } du REGISTRY.
    m_reg = re.search(r"var\s+REGISTRY\s*=\s*\{", code)
    if not m_reg:
        raise RuntimeError("Objet REGISTRY non trouve")

    # Trouver la fermeture }
    depth = 0
    pos = m_reg.end() - 1  # position du {
    in_s = None
    while pos < len(code):
        c = code[pos]
        if in_s:
            if c == "\\":
                pos += 2
                continue
            if c == in_s:
                in_s = None
        elif c in ('"', "'", "`"):
            in_s = c
        elif c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                break
        pos += 1
    registry_close = pos

    # Cherche la derniere entree de la meme category dans le body du REGISTRY
    body = code[m_reg.end():registry_close]
    pattern_same_cat = re.compile(
        r'(\w+):\s*\{[^}]*category:\s*"' + re.escape(category) + r'"[^}]*\}\s*[,]?',
        re.DOTALL,
    )
    matches_same = list(pattern_same_cat.finditer(body))

    new_entry = (
        f'    {id_short}:{" " * max(1, 14 - len(id_short))}'
        f'{{ varName: "{var_name}", '
        f'displayName: "{display_name}", '
        f'color: "{color}", '
        f'category: "{category}" }}'
    )

    if matches_same:
        # Insertion apres la derniere entree de meme categorie
        last = matches_same[-1]
        insertion_rel = last.end()
        before = body[:insertion_rel].rstrip()
        needs_comma = not before.endswith(",")
        sep = ",\n" if needs_comma else "\n"
        new_body = before + sep + new_entry + ",\n" + body[insertion_rel:].lstrip("\n, ")
        new_code = code[:m_reg.end()] + new_body + code[registry_close:]
    else:
        # Pas d'entree de cette categorie : insertion juste avant la fermeture
        before = body.rstrip()
        needs_comma = before and not before.endswith(",")
        sep = ",\n" if needs_comma else "\n"
        new_body = before + sep + new_entry + "\n  "
        new_code = code[:m_reg.end()] + new_body + code[registry_close:]

    _safe_write(repo_path, new_code, dry_run)
    return True


# ═══════════════════════════════════════════════════════════════════════════
#  Main
# ═══════════════════════════════════════════════════════════════════════════


def main() -> int:
    parser = argparse.ArgumentParser(
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument("csv", help="Chemin du CSV (ou .csv.enc avec --key)")
    parser.add_argument("--id", required=True)
    parser.add_argument("--name", required=True)
    parser.add_argument("--type", required=True, choices=["monofocal", "edof", "trifocal"])
    parser.add_argument("--color", required=True)
    parser.add_argument("--max-grid", type=int, default=256)
    parser.add_argument("--key", default=None,
                        help="Cle Fernet pour decrypter un .csv.enc "
                             "(defaut: cherche clean_library.key dans le dossier du CSV)")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--no-rebuild", action="store_true",
                        help="Ne pas regenerer dist/monolith.html a la fin")
    parser.add_argument("--monolith-output",
                        help="Chemin de sortie du monolithe (defaut: dist/monolith.html)")

    args = parser.parse_args()

    # Si le CSV semble crypte, on auto-localise la cle si pas fournie
    csv_input = args.csv
    if (csv_input.lower().endswith(".enc") or _is_enc_file(csv_input)) \
            and args.key is None:
        # Cherche clean_library.key dans dossier du CSV puis ses parents
        candidate = None
        d = os.path.dirname(os.path.abspath(csv_input))
        for _ in range(5):
            cand = os.path.join(d, "clean_library.key")
            if os.path.exists(cand):
                candidate = cand
                break
            new_d = os.path.dirname(d)
            if new_d == d:
                break
            d = new_d
        if candidate:
            print(f"Cle auto-detectee : {candidate}")
            args.key = candidate

    csv_effective, csv_is_temp = _resolve_input_path(csv_input, args.key)

    project_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    var_name = f"DEMO_IMPLANT_{args.id.upper()}_B64"
    demo_path = os.path.join(project_root, "src", "data", "demoData.js")
    repo_path = os.path.join(project_root, "src", "data", "implantRepository.js")

    print(f"Implant : {args.name}  (id={args.id}, var={var_name}, type={args.type})")
    if csv_is_temp:
        print(f"  (decrypte depuis : {csv_input})")
    print()
    print("=== Encodage du CSV ===")
    try:
        b64 = encode_implant(csv_effective, max_grid=args.max_grid)
    finally:
        if csv_is_temp:
            try:
                os.unlink(csv_effective)
            except OSError:
                pass

    print()
    print("=== Mise a jour demoData.js ===")
    if add_demo_const(demo_path, var_name, b64, args.dry_run):
        print(f"  + ajout de {var_name}")
    else:
        print(f"  - {var_name} deja present, skip")

    print()
    print("=== Mise a jour implantRepository.js ===")
    if add_registry_entry(repo_path, args.id, var_name, args.name, args.color,
                           args.type, args.dry_run):
        print(f"  + ajout de l'entree '{args.id}' ({args.type})")
    else:
        print(f"  - '{args.id}' deja present dans REGISTRY, skip")

    # Rebuild dist/monolith.html
    if not args.no_rebuild and not args.dry_run:
        print()
        print("=== Rebuild dist/monolith.html ===")
        try:
            sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
            import build_monolith  # type: ignore
            output_path = args.monolith_output or os.path.join(
                project_root, "dist", "monolith.html"
            )
            build_monolith.build(
                index_path=os.path.join(project_root, "index.html"),
                output_path=output_path,
                quiet=True,
                minify=False,
                profile="internal",
            )
            size = os.path.getsize(output_path)
            print(f"  + {output_path}  ({size/1e6:.2f} MB)")
        except Exception as e:
            print(f"  ATTENTION : rebuild echoue : {e}")
            print(f"  Relance manuelle : python3 tools/build_monolith.py")

    print()
    print("Termine.")
    if args.dry_run:
        print("(dry-run : aucune modification effective)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
