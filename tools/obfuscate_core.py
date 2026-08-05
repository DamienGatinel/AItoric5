#!/usr/bin/env python3
"""Obfusque tous les fichiers de src/core/ (sauf api.js) via javascript-obfuscator.

Strategie :
  - Les noms de fonctions GLOBALES sont PRESERVES (--rename-globals false).
    Ca permet a src/core/api.js (la facade) de continuer a referencer
    fft2d, psfFromWavefront, etc. par leur nom d'origine.
  - Tout le reste est obfusque agressivement :
      * Variables locales renommees en hexadecimal
      * Contrôle de flux aplati (machine a etats)
      * Chaines stockees dans un tableau encode en base64
      * Nombres convertis en expressions
      * Injection de code mort
      * Cles d'objets transformees

Sortie : dist/core-obfuscated/*.js
Utilisation : build_monolith.py --obfuscated pour bundler avec ces versions.

PREREQUIS
  npm install javascript-obfuscator  (global ou local)

Le chemin du binaire est auto-detecte : on cherche dans :
  1. javascript-obfuscator (dans le PATH)
  2. node_modules/.bin/javascript-obfuscator (projet)
  3. /sessions/sharp-eloquent-turing/tmp/node_modules/.bin/ (sandbox dev)
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import time


def find_obfuscator() -> str:
    """Renvoie le chemin absolu vers le binaire javascript-obfuscator."""
    candidates = [
        "/sessions/sharp-eloquent-turing/tmp/node_modules/.bin/javascript-obfuscator",
        os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                     "node_modules", ".bin", "javascript-obfuscator"),
        shutil.which("javascript-obfuscator") or "",
    ]
    for c in candidates:
        if c and os.path.isfile(c):
            return c
    raise RuntimeError(
        "javascript-obfuscator introuvable. Installe-le avec :\n"
        "  npm install javascript-obfuscator -g\n"
        "  # OU (local au projet) :\n"
        "  cd AIOLSci-refactor && npm install javascript-obfuscator --save-dev"
    )


# Options d'obfuscation. Voir :
# https://github.com/javascript-obfuscator/javascript-obfuscator
DEFAULT_OBFUSCATE_ARGS = [
    "--compact", "true",
    "--control-flow-flattening", "true",
    "--control-flow-flattening-threshold", "0.75",
    "--dead-code-injection", "true",
    "--dead-code-injection-threshold", "0.3",
    "--identifier-names-generator", "hexadecimal",
    "--numbers-to-expressions", "true",
    "--simplify", "true",
    "--string-array", "true",
    "--string-array-encoding", "base64",
    "--string-array-threshold", "0.75",
    "--transform-object-keys", "true",
    # CRUCIAL : ne PAS renommer les fonctions globales top-level.
    # Sinon la facade api.js ne peut plus les reference (elle pointe vers
    # des noms d'origine comme fft2d, psfFromWavefront).
    "--rename-globals", "false",
    # Aussi, on n'active PAS "debug-protection" (peut bloquer DevTools en dev).
    "--disable-console-output", "false",
]

# Fichiers a ne PAS obfusquer (reste en clair pour preserver l'API).
EXCLUDE_FILES = {"api.js"}


def obfuscate_file(obfuscator: str, src: str, dst: str, extra_args=None, verbose: bool = True) -> int:
    """Applique javascript-obfuscator sur un fichier. Renvoie la taille de sortie."""
    args = [obfuscator, src, "--output", dst] + DEFAULT_OBFUSCATE_ARGS
    if extra_args:
        args += extra_args
    t0 = time.time()
    proc = subprocess.run(args, capture_output=True, text=True)
    if proc.returncode != 0:
        print(f"  ERREUR obfuscation {src}:", file=sys.stderr)
        print(proc.stderr, file=sys.stderr)
        raise RuntimeError("Obfuscation failed")
    elapsed = time.time() - t0
    src_size = os.path.getsize(src)
    dst_size = os.path.getsize(dst)
    if verbose:
        ratio = dst_size / src_size if src_size > 0 else 0
        print(f"  {os.path.basename(src):25s}  {src_size:>8,} -> {dst_size:>8,} chars  "
              f"(x{ratio:.1f}, {elapsed:.1f}s)")
    return dst_size


def obfuscate_core_directory(core_dir: str, out_dir: str, verbose: bool = True) -> None:
    """Obfusque tous les .js de core_dir (sauf EXCLUDE_FILES) vers out_dir."""
    obfuscator = find_obfuscator()
    if verbose:
        print(f"Obfuscator : {obfuscator}")
        print(f"Source     : {core_dir}")
        print(f"Sortie     : {out_dir}")
        print()

    os.makedirs(out_dir, exist_ok=True)

    files = sorted(f for f in os.listdir(core_dir) if f.endswith(".js"))
    total_src = 0
    total_dst = 0
    total_time = time.time()

    for fn in files:
        src = os.path.join(core_dir, fn)
        dst = os.path.join(out_dir, fn)
        if fn in EXCLUDE_FILES:
            # Copie simple (api.js doit rester en clair)
            shutil.copyfile(src, dst)
            if verbose:
                print(f"  {fn:25s}  (copie sans obfuscation — facade publique)")
            continue

        dst_size = obfuscate_file(obfuscator, src, dst, verbose=verbose)
        total_src += os.path.getsize(src)
        total_dst += dst_size

    total_time = time.time() - total_time
    if verbose:
        print()
        print(f"Total : {total_src:,} -> {total_dst:,} chars  "
              f"(ratio x{total_dst/total_src:.2f}, {total_time:.1f}s)")


def main() -> int:
    script_dir = os.path.dirname(os.path.abspath(__file__))
    project_root = os.path.dirname(script_dir)

    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--core-dir", default=os.path.join(project_root, "src", "core"),
                        help="Dossier source des fichiers core/")
    parser.add_argument("--out-dir", default=os.path.join(project_root, "dist", "core-obfuscated"),
                        help="Dossier de sortie (defaut: dist/core-obfuscated)")
    parser.add_argument("--quiet", action="store_true")
    args = parser.parse_args()

    try:
        obfuscate_core_directory(args.core_dir, args.out_dir, verbose=not args.quiet)
    except RuntimeError as e:
        print(f"ERREUR : {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
