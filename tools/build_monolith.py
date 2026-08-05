#!/usr/bin/env python3
"""Bundle la version refactorisee en un unique fichier HTML auto-portant.

Lit index.html et genere un HTML avec tous les <script src=...> et
<link rel=stylesheet href=...> remplaces par le contenu inline. Le fichier
resultant peut etre double-clique comme le monolithe d'origine.

EXEMPLES

    # Build par defaut -> dist/monolith.html
    python3 tools/build_monolith.py

    # Sortie personnalisee
    python3 tools/build_monolith.py -o ~/Desktop/ma_version.html

    # Mode watch : rebuild automatique a chaque modif dans src/
    # (necessite : pip3 install --break-system-packages watchdog)
    python3 tools/build_monolith.py --watch

OPTIONS
    --index PATH     : chemin du index.html d'entree (defaut: ../index.html)
    -o, --output PATH: fichier de sortie (defaut: dist/monolith.html)
    --watch          : surveille src/, vendor/, styles/, index.html et rebuild
                       automatiquement a chaque changement.
    --minify         : enleve les commentaires, les blanks, etc. (moins lisible
                       mais plus leger — utile pour la distribution).
    --quiet          : mode silencieux (pas de print sauf erreurs).
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
from typing import Optional


def escape_inline_script(content: str) -> str:
    """Echappe </script> dans du JS pour qu'il ne ferme pas le tag parent.

    C'est la seule transformation strictement necessaire : si un fichier JS
    contient la chaine `</script>` (par ex. dans un template HTML),
    l'inliner tel quel casserait le parsing HTML. L'echappement `<\\/script>`
    produit la meme string une fois le JS execute.
    """
    # Meme regex que navigateurs : match </script> insensible a la casse
    return re.sub(r"</(script)", r"<\\/\1", content, flags=re.IGNORECASE)


def escape_inline_style(content: str) -> str:
    return re.sub(r"</(style)", r"<\\/\1", content, flags=re.IGNORECASE)


# Audit 2026-05-02 (post-audit external pass 3) — strict-mode missing-file
# tracker. inline_script_tag and inline_style_tag append to this list when
# a local script/CSS is referenced but not found on disk. main() uses it
# to fail the build under --strict.
_MISSING_FILES = []


def read_otf_family_names(path: str) -> list:
    """Extract family-name strings from the OTF/TTF 'name' table.

    Pure-Python parser of the SFNT name table — no fontTools dependency.
    Returns the list of decoded strings for nameID in {1, 4, 6} :
      1 = Family name
      4 = Full font name
      6 = PostScript name

    Used by the publication strict check : we want to fail the build
    if the embedded font is binary-valid but its internal family-name
    is NOT 'AIOLSci-SloanLike' (catches the case where AIOLSci-Sloan.otf
    is renamed to AIOLSci-SloanLike.otf to bypass the filename check).

    On any parse error, returns [] (caller treats as 'unknown').
    """
    import struct
    names = []
    try:
        with open(path, "rb") as fh:
            data = fh.read()
    except Exception:
        return names
    if len(data) < 12:
        return names
    sfnt = data[:4]
    if sfnt not in (b"OTTO", b"\x00\x01\x00\x00", b"true", b"typ1"):
        return names
    try:
        num_tables = struct.unpack(">H", data[4:6])[0]
    except Exception:
        return names

    # Table directory : numTables * 16 bytes after the 12-byte sfnt header.
    name_offset = None
    name_length = None
    for i in range(num_tables):
        rec = data[12 + i * 16 : 12 + (i + 1) * 16]
        if len(rec) < 16:
            return names
        tag = rec[0:4]
        offset = struct.unpack(">I", rec[8:12])[0]
        length = struct.unpack(">I", rec[12:16])[0]
        if tag == b"name":
            name_offset = offset
            name_length = length
            break
    if name_offset is None or name_length is None:
        return names
    if name_offset + name_length > len(data):
        return names

    name_table = data[name_offset : name_offset + name_length]
    if len(name_table) < 6:
        return names
    try:
        version, count, storage_offset = struct.unpack(">HHH", name_table[0:6])
    except Exception:
        return names
    storage = name_table[storage_offset:]
    seen = set()
    for i in range(count):
        rec_off = 6 + i * 12
        rec = name_table[rec_off : rec_off + 12]
        if len(rec) < 12:
            break
        platform_id, encoding_id, language_id, name_id, str_len, str_off = \
            struct.unpack(">HHHHHH", rec)
        if name_id not in (1, 4, 6):
            continue
        raw = storage[str_off : str_off + str_len]
        # platformID 3 (Microsoft) and platformID 0 (Unicode) typically use UTF-16BE
        # platformID 1 (Macintosh) typically uses MacRoman / Latin-1.
        decoded = None
        if platform_id == 3 or platform_id == 0:
            try:
                decoded = raw.decode("utf-16-be", errors="replace")
            except Exception:
                pass
        if decoded is None:
            try:
                decoded = raw.decode("latin-1", errors="replace")
            except Exception:
                continue
        decoded = decoded.strip()
        if decoded and decoded not in seen:
            seen.add(decoded)
            names.append(decoded)
    return names


def _strip_query_string(path: str) -> tuple:
    """R221a (audit follow-up, 2026-06-07) — split a script/style src into
    (filesystem_path, query_suffix). index.html uses cache-busting suffixes
    of the form ``src/foo.js?v=R220c``, but the filesystem path is just
    ``src/foo.js``.  Before R221a, ``inline_script_tag`` and
    ``inline_style_tag`` fed the raw ``src`` straight into ``os.path.join``,
    so ``os.path.isfile`` returned False and the strict bundle silently
    skipped every cache-busted script, leaving the non-strict bundle with
    external ``<script src=...>`` references (ASTIG-BUILD-001).  This
    helper extracts the bare filesystem path and preserves the query
    string only as a provenance comment for the inlined block.
    """
    if not path:
        return path, ""
    idx = path.find("?")
    if idx < 0:
        return path, ""
    # Also drop any HTML fragment after the query, in case it ever appears.
    return path[:idx], path[idx:]


def inline_script_tag(match: re.Match, base_dir: str, verbose: bool = True,
                       obfuscated_core: bool = False) -> str:
    """Remplace <script src=X></script> par <script>CONTENU</script>."""
    src_raw = match.group(1).strip()
    # URL externe : on ne peut pas inliner, on garde le tag
    if src_raw.startswith(("http://", "https://", "//", "data:")):
        return match.group(0)
    # R221a — strip ?v=... cache-buster before filesystem lookup.
    src, src_query = _strip_query_string(src_raw)
    # Si obfuscated_core et le chemin commence par src/core/, on redirige
    # vers dist/core-obfuscated/ (MAIS PAS src/core/api.js — qui est copie
    # en clair pour preserver les noms publics)
    effective_src = src
    if obfuscated_core and src.startswith("src/core/") and src != "src/core/api.js":
        obf_path = src.replace("src/core/", "dist/core-obfuscated/")
        full_obf = os.path.normpath(os.path.join(base_dir, obf_path))
        if os.path.isfile(full_obf):
            effective_src = obf_path
        else:
            if verbose:
                print(f"  [WARN] version obfusquee manquante : {obf_path}", file=sys.stderr)
    full = os.path.normpath(os.path.join(base_dir, effective_src))
    if not os.path.isfile(full):
        if verbose:
            print(f"  [SKIP] fichier introuvable : {effective_src}", file=sys.stderr)
        _MISSING_FILES.append(("script", effective_src))
        return match.group(0)
    try:
        with open(full, "r", encoding="utf-8") as f:
            content = f.read()
    except UnicodeDecodeError:
        if verbose:
            print(f"  [SKIP] decodage UTF-8 impossible : {src}", file=sys.stderr)
        return match.group(0)
    if verbose:
        print(f"  + {src:40s}  {len(content):>10,} chars")
    escaped = escape_inline_script(content)
    # R221a — preserve the original cache-buster suffix in the provenance
    # comment so the bundle still documents which revision was inlined.
    provenance = src + src_query if src_query else src
    return f"<script>\n// ====== INLINED FROM {provenance} ======\n{escaped}\n</script>"


def inline_style_tag(match: re.Match, base_dir: str, verbose: bool = True) -> str:
    """Remplace <link rel=stylesheet href=X> par <style>CONTENU</style>."""
    href_raw = match.group(1).strip()
    if href_raw.startswith(("http://", "https://", "//", "data:")):
        return match.group(0)
    # R221a — same fix as inline_script_tag: strip cache-busting query
    # string before looking up the file on disk.
    href, href_query = _strip_query_string(href_raw)
    full = os.path.normpath(os.path.join(base_dir, href))
    if not os.path.isfile(full):
        if verbose:
            print(f"  [SKIP] fichier introuvable : {href}", file=sys.stderr)
        _MISSING_FILES.append(("style", href))
        return match.group(0)
    with open(full, "r", encoding="utf-8") as f:
        content = f.read()
    if verbose:
        print(f"  + {href:40s}  {len(content):>10,} chars")
    escaped = escape_inline_style(content)
    provenance = href + href_query if href_query else href
    return f"<style>\n/* ====== INLINED FROM {provenance} ====== */\n{escaped}\n</style>"


PROFILE_SCRIPT_FILTERS = {
    # Par profil, liste de chemins de scripts a EXCLURE du bundle.
    # Les matches sont des sous-chaines du `src="..."` dans index.html.
    #
    # IMPORTANT : n'exclure QUE des modules vraiment isoles (pas de fonctions
    # partagees avec d'autres modules). Pour desactiver une feature qui partage
    # des fonctions avec le reste (comme ANALYSIS_TORIC_BENEFIT, ANALYSIS_HOA_IMPACT
    # dont les fichiers contiennent runSimulation), il faut utiliser un flag RUNTIME
    # via featureEnabled('ANALYSIS_XXX') dans le handler du bouton, pas exclure
    # le script. Sinon on casse le Run simulation principal.
    #
    # Les exclusions ci-dessous sont donc conservatrices.
    "internal": [],
    "commercial-basic": [
        # Modules internes (R&D) uniquement
        "src/analysis/implantBench.js",
        "src/analysis/autoRotation.js",
    ],
    "commercial-premium": [
        "src/analysis/implantBench.js",
        "src/analysis/autoRotation.js",
    ],
    "validation": [
        # Build minimal pour validation ingenieur vs Zemax.
        # On retire uniquement les modules internes + previews lourds qui
        # ne servent pas a la validation numerique.
        "src/analysis/implantBench.js",
        "src/analysis/autoRotation.js",
        "src/render/nightDrivingScene.js",   # UI preview, pas necessaire
    ],
    # Audit 2026-05-02 (post-audit external pass 3) — strict publication
    # profile. main() turns --strict and --require-sloanlike-font ON
    # automatically. Use this for any build whose output will train a
    # model that ships in a peer-reviewed paper or patent.
    #
    # Audit 2026-05-02 (post-audit external pass 7) — KEEP nightDrivingScene.js
    # in the publication bundle. Its name is misleading : it also hosts
    # plotOptotypeMatrix() which is called by analysis/hoaImpact.js
    # (included in publication). Excluding nightDrivingScene.js silently
    # broke "Run simulation" with `ReferenceError: plotOptotypeMatrix is
    # not defined`.
    "publication": [
        "src/analysis/implantBench.js",
        "src/analysis/autoRotation.js",
    ],
}


def build(index_path: str, output_path: str, quiet: bool = False,
          minify: bool = False, profile: str = "internal",
          obfuscated_core: bool = False) -> int:
    """Genere le fichier monolithe. Renvoie la taille finale en caracteres.

    Le `profile` contrôle :
      - quel scripts sont exclus du bundle (cf. PROFILE_SCRIPT_FILTERS)
      - l'injection en haut du HTML d'une ligne `window.APP_BUILD_PROFILE = "X"`
        que src/config/features.js lit pour choisir les flags actifs.
    """
    base_dir = os.path.dirname(os.path.abspath(index_path))
    verbose = not quiet

    if profile not in PROFILE_SCRIPT_FILTERS:
        raise ValueError(
            f"Profil inconnu : {profile!r}. "
            f"Valides : {sorted(PROFILE_SCRIPT_FILTERS.keys())}"
        )
    excluded = PROFILE_SCRIPT_FILTERS[profile]

    with open(index_path, "r", encoding="utf-8") as f:
        html = f.read()

    initial_size = len(html)
    if verbose:
        print(f"Lecture : {index_path}  ({initial_size:,} chars)")
        print(f"Profil  : {profile}")
        if excluded:
            print(f"Exclus  : {len(excluded)} scripts supprimes du bundle")
        print()
        print("Inlining des dependances :")

    # Injecte le profil AVANT le premier <script> (doit etre visible par features.js)
    if profile != "internal":
        profile_inject = (
            f'<script>/* Build profile injected by build_monolith.py */ '
            f'window.APP_BUILD_PROFILE = {json.dumps(profile)};</script>\n'
        )
        # Insertion juste apres <head>
        m_head = re.search(r"<head[^>]*>", html, re.IGNORECASE)
        if m_head:
            pos = m_head.end()
            html = html[:pos] + "\n" + profile_inject + html[pos:]

    # Audit 2026-05-02 (post-audit external #3) — embed AIOLSci-SloanLike.otf
    # as base64 inside the build. The generator (tools/generate_aiolsci_sloan_font.py)
    # produces "AIOLSci-SloanLike.otf" — we look for THAT name first, then fall
    # back to the legacy "Sloan.otf" filename (e.g. for symlinks or older
    # workflows). Whatever we find, the log clearly states which file was
    # actually embedded.
    #
    # Validates the OTF magic bytes before embedding to avoid shipping an HTML
    # 404 page or git-LFS metadata as if it were a font file.
    #
    # Valid OTF signatures :
    #   "OTTO" (4F 54 54 4F)        — CFF-based OpenType
    #   "\x00\x01\x00\x00"          — TrueType in OTF wrapper
    #   "true" (74 72 75 65)        — older TrueType
    #   "typ1" (74 79 70 31)        — Type 1 in OTF wrapper
    valid_signatures = (
        b"OTTO",
        b"\x00\x01\x00\x00",
        b"true",
        b"typ1",
    )
    # Audit 2026-05-02 (post-audit external pass 4) — in publication-grade
    # builds, the legacy Sloan.otf fallback is REFUSED. Only the canonical
    # filename AIOLSci-SloanLike.otf is accepted, to avoid an out-of-date
    # Pelli or Psychtoolbox font slipping into a publication build.
    is_publication_build = (profile == "publication")
    if is_publication_build:
        candidate_font_paths = [
            os.path.join(base_dir, "assets", "fonts", "AIOLSci-SloanLike.otf"),
        ]
    else:
        candidate_font_paths = [
            # NEW canonical name (matches generate_aiolsci_sloan_font.py output).
            os.path.join(base_dir, "assets", "fonts", "AIOLSci-SloanLike.otf"),
            # Legacy filename (only for non-publication builds).
            os.path.join(base_dir, "assets", "fonts", "Sloan.otf"),
        ]
    sloan_font_path = None
    for cp in candidate_font_paths:
        if os.path.isfile(cp):
            sloan_font_path = cp
            break

    if sloan_font_path is not None:
        import base64
        font_basename = os.path.basename(sloan_font_path)
        with open(sloan_font_path, "rb") as fh:
            font_bytes = fh.read()
        magic4 = font_bytes[:4]
        if magic4 in valid_signatures:
            font_b64 = base64.b64encode(font_bytes).decode("ascii")
            font_inject = (
                f'<script>/* {font_basename} embedded by build_monolith.py — '
                f'{len(font_bytes):,} bytes, signature {magic4!r} */ '
                f'window.AIOLSCI_SLOAN_FONT_DATAURL = '
                f'"data:font/otf;base64,{font_b64}";</script>\n'
            )
            m_head2 = re.search(r"<head[^>]*>", html, re.IGNORECASE)
            if m_head2:
                pos2 = m_head2.end()
                html = html[:pos2] + "\n" + font_inject + html[pos2:]
                if verbose:
                    print(f"  + {font_basename} embedded inline "
                          f"({len(font_bytes):,} bytes -> "
                          f"{len(font_b64):,} chars b64, sig={magic4!r})")
        else:
            # File exists but is NOT a valid font. Skip embedding so the
            # bootstrap falls back to the analytical sloan_like_vector_v1
            # path cleanly.
            if verbose:
                print(f"  ! {font_basename} at {sloan_font_path} is INVALID "
                      f"(first 4 bytes : {magic4!r}). Skipping embed. "
                      f"Bootstrap will use analytical sloan_like_vector_v1 path.")
    else:
        if verbose:
            print(f"  i No AIOLSci-SloanLike.otf or Sloan.otf found in "
                  f"{os.path.dirname(candidate_font_paths[0])} — "
                  f"using analytical sloan_like_vector_v1 path "
                  f"(pilot-grade ; for publication, run "
                  f"tools/generate_aiolsci_sloan_font.py first).")

    # Retire les <script src="..."> exclus par le profil (avant l'inlining)
    for ex in excluded:
        # Regex qui matche le tag complet, meme avec des whitespaces
        pattern = re.compile(
            r'<script\s+[^>]*?\bsrc="[^"]*' + re.escape(ex) + r'"[^>]*>\s*</script>\s*\n?',
            re.IGNORECASE,
        )
        html, count = pattern.subn("", html)
        if count > 0 and verbose:
            print(f"  - {ex}  (supprime, profile={profile})")

    # Inline les <script src="...">  (matche aussi les attributs supplementaires genre crossorigin)
    html = re.sub(
        r'<script\s+[^>]*?\bsrc="([^"]+)"[^>]*>\s*</script>',
        lambda m: inline_script_tag(m, base_dir, verbose, obfuscated_core),
        html,
    )

    # Inline les <link rel="stylesheet" href="...">
    html = re.sub(
        r'<link\s+[^>]*?\brel="stylesheet"[^>]*?\bhref="([^"]+)"[^>]*?/?>',
        lambda m: inline_style_tag(m, base_dir, verbose),
        html,
    )
    # Aussi le format avec rel et href inverses
    html = re.sub(
        r'<link\s+[^>]*?\bhref="([^"]+)"[^>]*?\brel="stylesheet"[^>]*?/?>',
        lambda m: inline_style_tag(m, base_dir, verbose),
        html,
    )

    if minify:
        # Mini-minification : supprime les series de lignes vides excessives
        html = re.sub(r"\n{3,}", "\n\n", html)

    os.makedirs(os.path.dirname(os.path.abspath(output_path)) or ".", exist_ok=True)
    with open(output_path, "w", encoding="utf-8") as f:
        f.write(html)

    final_size = len(html)
    if verbose:
        print()
        print(f"Ecrit   : {output_path}  ({final_size:,} chars, {final_size/1e6:.2f} MB)")
        print(f"Ratio   : {final_size / initial_size:.1f}x la taille de index.html")
    return final_size


# ───────────────────────────────────────────────────────────────────────────
# MODE --watch : rebuild automatique sur modification
# ───────────────────────────────────────────────────────────────────────────


def watch_mode(index_path: str, output_path: str, minify: bool) -> int:
    """Surveille les dossiers src/, vendor/, styles/ + index.html et rebuild.

    Utilise watchdog si disponible, sinon fallback sur polling des mtimes.
    """
    base_dir = os.path.dirname(os.path.abspath(index_path))
    watched_dirs = [
        os.path.join(base_dir, "src"),
        os.path.join(base_dir, "vendor"),
        os.path.join(base_dir, "styles"),
    ]
    watched_files = [index_path]

    try:
        from watchdog.observers import Observer  # type: ignore
        from watchdog.events import FileSystemEventHandler  # type: ignore
        use_watchdog = True
    except ImportError:
        use_watchdog = False
        print("  watchdog non installe, fallback sur polling (1s).")
        print("  Pour le mode evenementiel : pip3 install --break-system-packages watchdog")

    # Premier build
    print("=== Watch mode demarre ===")
    print(f"Surveille : {', '.join(os.path.basename(d) for d in watched_dirs)} + index.html")
    print(f"Sortie    : {output_path}")
    print(f"Ctrl+C pour arreter")
    print()
    build(index_path, output_path, quiet=False, minify=minify)
    print()

    def do_rebuild(path_changed: Optional[str] = None) -> None:
        ts = time.strftime("%H:%M:%S")
        reason = f" ({os.path.basename(path_changed)})" if path_changed else ""
        print(f"\n[{ts}] Changement detecte{reason}, rebuild...")
        try:
            build(index_path, output_path, quiet=True, minify=minify)
            print(f"[{ts}] OK -> {output_path}")
        except Exception as e:
            print(f"[{ts}] ERREUR : {e}", file=sys.stderr)

    if use_watchdog:
        class Handler(FileSystemEventHandler):  # type: ignore
            def __init__(self):
                self._last_build = 0.0

            def on_any_event(self, event):
                # Debounce : evite rebuilds multiples rapproches
                now = time.time()
                if now - self._last_build < 0.3:
                    return
                # Ne pas rebuilder sur modification du fichier de sortie
                if os.path.abspath(event.src_path) == os.path.abspath(output_path):
                    return
                # Ignorer les .bak et fichiers caches
                if event.src_path.endswith(".bak") or "/.git/" in event.src_path:
                    return
                self._last_build = now
                do_rebuild(event.src_path)

        obs = Observer()
        h = Handler()
        for d in watched_dirs:
            if os.path.isdir(d):
                obs.schedule(h, d, recursive=True)
        obs.schedule(h, os.path.dirname(index_path), recursive=False)
        obs.start()
        try:
            while True:
                time.sleep(1)
        except KeyboardInterrupt:
            obs.stop()
        obs.join()
    else:
        # Polling fallback
        def collect_mtimes():
            mtimes = {}
            for f in watched_files:
                if os.path.isfile(f):
                    mtimes[f] = os.path.getmtime(f)
            for d in watched_dirs:
                if not os.path.isdir(d):
                    continue
                for root, _, files in os.walk(d):
                    for fn in files:
                        if fn.endswith(".bak"):
                            continue
                        full = os.path.join(root, fn)
                        try:
                            mtimes[full] = os.path.getmtime(full)
                        except OSError:
                            pass
            return mtimes

        last = collect_mtimes()
        try:
            while True:
                time.sleep(1)
                current = collect_mtimes()
                changed = [p for p in current if current.get(p) != last.get(p)]
                if changed:
                    do_rebuild(changed[0])
                    last = current
        except KeyboardInterrupt:
            pass

    print("\nWatch arrete.")
    return 0


# ───────────────────────────────────────────────────────────────────────────
# MAIN
# ───────────────────────────────────────────────────────────────────────────


def main() -> int:
    script_dir = os.path.dirname(os.path.abspath(__file__))
    project_root = os.path.dirname(script_dir)

    parser = argparse.ArgumentParser(
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument(
        "--index",
        default=os.path.join(project_root, "index.html"),
        help="Chemin du index.html source",
    )
    parser.add_argument(
        "-o", "--output",
        default=os.path.join(project_root, "dist", "monolith.html"),
        help="Fichier de sortie",
    )
    parser.add_argument("--watch", action="store_true", help="Mode surveillance continue")
    parser.add_argument("--minify", action="store_true", help="Compacte les lignes vides")
    parser.add_argument("--quiet", action="store_true", help="Silencieux (pas de logs)")
    parser.add_argument(
        "--profile",
        choices=sorted(PROFILE_SCRIPT_FILTERS.keys()),
        default="internal",
        help="Profil de build : internal (defaut, tout active), "
             "commercial-basic, commercial-premium, ou validation.",
    )
    parser.add_argument(
        "--obfuscated-core",
        action="store_true",
        help="Utilise dist/core-obfuscated/*.js au lieu de src/core/*.js au bundling. "
             "Necessite un 'python3 tools/obfuscate_core.py' prealable. api.js reste en clair.",
    )
    # Audit 2026-05-02 (post-audit external pass 3) — strict-mode flags.
    parser.add_argument(
        "--strict",
        action="store_true",
        help="Echoue avec exit code != 0 si un script ou un CSS local "
             "reference par index.html est introuvable au moment du bundling. "
             "Utiliser pour les builds CI/publication ou aucun [SKIP] n'est tolere.",
    )
    parser.add_argument(
        "--require-sloanlike-font",
        action="store_true",
        help="Echoue si assets/fonts/AIOLSci-SloanLike.otf est absent ou invalide. "
             "Activer pour tout build publication-grade.",
    )

    args = parser.parse_args()

    # publication profile auto-active strict + require-sloanlike-font.
    if args.profile == "publication":
        args.strict = True
        args.require_sloanlike_font = True

    index_path = os.path.abspath(os.path.expanduser(args.index))
    output_path = os.path.abspath(os.path.expanduser(args.output))

    if not os.path.isfile(index_path):
        print(f"ERREUR : index.html introuvable : {index_path}", file=sys.stderr)
        return 1

    if args.watch:
        return watch_mode(index_path, output_path, args.minify)

    # Reset the missing-files tracker for this build.
    _MISSING_FILES.clear()

    build(index_path, output_path, quiet=args.quiet, minify=args.minify,
          profile=args.profile, obfuscated_core=args.obfuscated_core)

    # Strict checks AFTER build.
    fatal = False
    if args.require_sloanlike_font:
        # Audit 2026-05-02 (post-audit external pass 5) — in publication-grade
        # strict, ONLY assets/fonts/AIOLSci-SloanLike.otf is acceptable. The
        # legacy Sloan.otf is REFUSED entirely. This catches the regression
        # where AIOLSci-SloanLike.otf was missing but Sloan.otf was present
        # and the build claimed strict OK while embedding nothing of value.
        font_paths = [
            os.path.join(project_root, "assets", "fonts", "AIOLSci-SloanLike.otf"),
        ]
        font_ok = False
        for fp in font_paths:
            if os.path.isfile(fp):
                with open(fp, "rb") as fh:
                    head = fh.read(4)
                if head in (b"OTTO", b"\x00\x01\x00\x00", b"true", b"typ1"):
                    # Audit 2026-05-02 (post-audit external pass 6 — P0-4) —
                    # validate the INTERNAL name table, not just the SFNT
                    # signature. A file named AIOLSci-SloanLike.otf could
                    # internally identify as AIOLSci-Sloan or some third-
                    # party font and that's the runtime _assertSloanLikeFont
                    # check, but we want the build itself to refuse this
                    # before any HTML is produced.
                    family_names = read_otf_family_names(fp)
                    if not any("AIOLSci-SloanLike" in n for n in family_names):
                        print(f"  ! Font at {fp} has invalid internal name : "
                              f"{family_names!r}. "
                              "Publication build requires fontFamily "
                              "containing 'AIOLSci-SloanLike'.",
                              file=sys.stderr)
                        # Don't set font_ok ; fatal will trigger below
                    else:
                        font_ok = True
                        if not args.quiet:
                            print(f"  [strict] font ok : {fp} "
                                  f"(family : {family_names!r})")
                    break
        if not font_ok:
            print("ERREUR strict : --require-sloanlike-font requires "
                  "EXACTLY assets/fonts/AIOLSci-SloanLike.otf "
                  "(legacy Sloan.otf is no longer accepted as fallback).",
                  file=sys.stderr)
            fatal = True

        # Audit 2026-05-02 (post-audit external pass 5) — vérifier que la
        # font a effectivement été embarquée dans le monolithe produit.
        # Catches the case where the build succeeded but
        # AIOLSCI_SLOAN_FONT_DATAURL is absent from the output HTML.
        if font_ok and os.path.isfile(output_path):
            try:
                with open(output_path, "r", encoding="utf-8") as oh:
                    out_html = oh.read()
                if "AIOLSCI_SLOAN_FONT_DATAURL" not in out_html \
                   or "data:font/otf;base64," not in out_html:
                    print("ERREUR strict : font ok on disk but NOT embedded "
                          "in the output monolith (missing data:font/otf;base64 "
                          "or AIOLSCI_SLOAN_FONT_DATAURL marker).",
                          file=sys.stderr)
                    fatal = True
                elif not args.quiet:
                    print("  [strict] font embedded inline in monolith : OK")
            except Exception as e:
                print(f"ERREUR strict : cannot verify font embedding : {e}",
                      file=sys.stderr)
                fatal = True

    if args.strict and _MISSING_FILES:
        print(f"ERREUR strict : {len(_MISSING_FILES)} fichier(s) local/aux "
              f"introuvable(s) au bundling :", file=sys.stderr)
        for kind, p in _MISSING_FILES:
            print(f"  - [{kind}] {p}", file=sys.stderr)
        fatal = True

    if fatal:
        # Best-effort cleanup so we don't leave a half-built monolith
        # claiming success to the next pipeline step (quick_rebuild.sh).
        try:
            if os.path.isfile(output_path):
                os.remove(output_path)
        except Exception:
            pass
        return 2

    return 0


if __name__ == "__main__":
    sys.exit(main())
