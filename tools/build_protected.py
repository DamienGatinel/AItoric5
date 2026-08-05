#!/usr/bin/env python3
"""
build_protected.py
==================

Construit une version PROTÉGÉE PAR MOT DE PASSE du monolithe AIOLSci, prête
à être poussée sur un dépôt Git public ou semi-public.

Pipeline
--------
1. Lit dist/monolith.html (le monolith complet à jour).
2. Compresse avec gzip (réduit ~26 MB → ~6 MB).
3. Chiffre avec AES-256-GCM. La clé est dérivée de la passphrase via PBKDF2
   (HMAC-SHA256, 600 000 itérations — recommandation OWASP 2023).
4. Génère dist/monolith_protected.html : un fichier HTML autonome qui
   - Affiche un écran de saisie du mot de passe
   - Décompresse + déchiffre côté navigateur via Web Crypto API
   - Injecte le monolith déchiffré via document.open/write/close

Sécurité
--------
- AES-256-GCM = chiffrement authentifié, casser la passphrase nécessite
  brute-force complet (impossible si la passphrase est forte).
- PBKDF2 600k itérations : ralentit massivement les attaques par dictionnaire
  (~0.5 s par tentative sur CPU moderne).
- Sel 16 octets aléatoire : empêche les rainbow tables.
- IV 12 octets aléatoire (recommandation NIST pour GCM).
- Le monolith déchiffré reste en mémoire navigateur après déverrouillage —
  un utilisateur ayant le mot de passe peut techniquement extraire le code
  source via DevTools/Save As. Cette protection vise à empêcher la copie
  CASUAL, pas un attaquant motivé qui détient déjà la passphrase.

Usage
-----
    python3 tools/build_protected.py \\
        --input dist/monolith.html \\
        --output dist/monolith_protected.html \\
        --passphrase '@Aiolsciisgreat2026!'

    # Variantes
    --passphrase-file path/passphrase.txt   # lit la passphrase depuis un fichier
    --iterations 600000                     # PBKDF2 iterations (défaut OWASP)
"""

from __future__ import annotations

import argparse
import base64
import gzip
import os
import sys
from pathlib import Path


def derive_key_pbkdf2(passphrase: str, salt: bytes, iterations: int) -> bytes:
    from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC
    from cryptography.hazmat.primitives import hashes
    kdf = PBKDF2HMAC(
        algorithm=hashes.SHA256(),
        length=32,
        salt=salt,
        iterations=iterations,
    )
    return kdf.derive(passphrase.encode("utf-8"))


def encrypt_aesgcm(plaintext: bytes, key: bytes, iv: bytes) -> bytes:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    aesgcm = AESGCM(key)
    return aesgcm.encrypt(iv, plaintext, None)


# =============================================================================
#  TEMPLATE HTML DU LOADER PROTÉGÉ
# =============================================================================
#
# Le wrapper contient :
#  - Un écran de login (passphrase + bouton)
#  - Le payload chiffré (base64) + sel + IV + nb iterations PBKDF2
#  - Un script Web Crypto qui déchiffre, gunzip, et injecte
#
# Une fois déverrouillé, le HTML chiffré est REMPLACÉ par le monolith complet
# via une Blob URL — l'app fonctionne ensuite exactement comme le monolith
# en clair. (document.write() ne marche pas pour des contenus > 10-20 MB.)

LOADER_TEMPLATE = r"""<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>AIOLSci - Protected</title>
<style>
  :root {
    --bg: #0f172a;
    --panel: #1e293b;
    --accent: #2563eb;
    --accent-hover: #1d4ed8;
    --text: #e2e8f0;
    --text-dim: #94a3b8;
    --error: #f87171;
    --success: #4ade80;
  }
  html, body {
    margin: 0; padding: 0; height: 100%;
    background: var(--bg);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  }
  #lock {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 100vh;
    padding: 1rem;
  }
  .panel {
    background: var(--panel);
    border-radius: 12px;
    padding: 2.5rem 2rem;
    width: 100%;
    max-width: 420px;
    box-shadow: 0 10px 40px rgba(0,0,0,0.5);
  }
  .panel h1 {
    margin: 0 0 0.5rem; font-size: 1.5rem; font-weight: 600;
  }
  .panel .subtitle {
    color: var(--text-dim);
    font-size: 0.95rem;
    margin-bottom: 1.5rem;
  }
  .field {
    display: flex; flex-direction: column; gap: 0.5rem;
    margin-bottom: 1.25rem;
  }
  .field label {
    font-size: 0.85rem; color: var(--text-dim);
  }
  .field input {
    padding: 0.7rem 0.9rem;
    border: 1px solid #334155;
    border-radius: 8px;
    background: #0f172a;
    color: var(--text);
    font-size: 1rem;
    font-family: monospace;
  }
  .field input:focus {
    outline: 2px solid var(--accent);
    border-color: var(--accent);
  }
  button {
    width: 100%;
    padding: 0.75rem 1rem;
    background: var(--accent);
    color: white;
    border: none;
    border-radius: 8px;
    font-size: 1rem;
    font-weight: 500;
    cursor: pointer;
    transition: background 0.15s;
  }
  button:hover:not(:disabled) { background: var(--accent-hover); }
  button:disabled { opacity: 0.5; cursor: wait; }
  .status {
    margin-top: 1rem;
    padding: 0.6rem 0.8rem;
    border-radius: 6px;
    font-size: 0.9rem;
    min-height: 1.2em;
  }
  .status.error { background: rgba(248, 113, 113, 0.15); color: var(--error); }
  .status.info  { background: rgba(96, 165, 250, 0.15); color: #93c5fd; }
  .status.ok    { background: rgba(74, 222, 128, 0.15); color: var(--success); }
  .footer {
    margin-top: 1.5rem;
    text-align: center;
    color: var(--text-dim);
    font-size: 0.78rem;
  }
</style>
</head>
<body>
<div id="lock">
  <div class="panel">
    <h1>AIOLSci</h1>
    <div class="subtitle">Protected build — accès restreint</div>
    <form id="lockForm" onsubmit="return false;">
      <div class="field">
        <label for="pp">Passphrase</label>
        <input id="pp" type="password" autocomplete="current-password" autofocus>
      </div>
      <button id="unlockBtn" type="submit">Déverrouiller</button>
      <div id="status" class="status"></div>
    </form>
    <div class="footer">AES-256-GCM · PBKDF2-SHA256 (__ITERATIONS__ iter)</div>
  </div>
</div>

<script>
(function () {
  "use strict";

  // ---- Charge utile chiffrée injectée par build_protected.py ----
  const SALT_B64       = "__SALT_B64__";
  const IV_B64         = "__IV_B64__";
  const CIPHERTEXT_B64 = "__CIPHERTEXT_B64__";
  const ITERATIONS     = __ITERATIONS__;

  // ---- Helpers ----
  function b64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function deriveKey(passphrase) {
    const enc = new TextEncoder();
    const baseKey = await crypto.subtle.importKey(
      "raw", enc.encode(passphrase), "PBKDF2", false, ["deriveKey"]
    );
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", salt: b64ToBytes(SALT_B64), iterations: ITERATIONS, hash: "SHA-256" },
      baseKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["decrypt"]
    );
  }

  async function gunzipBytes(bytes) {
    if (typeof DecompressionStream === "undefined") {
      throw new Error("Navigateur trop ancien (DecompressionStream requis)");
    }
    const stream = new Response(bytes).body
      .pipeThrough(new DecompressionStream("gzip"));
    return await new Response(stream).text();
  }

  function setStatus(msg, kind) {
    const el = document.getElementById("status");
    el.textContent = msg;
    el.className = "status" + (kind ? " " + kind : "");
  }

  async function unlock() {
    const btn = document.getElementById("unlockBtn");
    const passphrase = document.getElementById("pp").value;
    if (!passphrase) {
      setStatus("Saisir la passphrase", "error");
      return;
    }
    btn.disabled = true;
    setStatus("Dérivation de la clé...", "info");

    try {
      const key = await deriveKey(passphrase);
      setStatus("Déchiffrement...", "info");
      const decrypted = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: b64ToBytes(IV_B64) },
        key,
        b64ToBytes(CIPHERTEXT_B64)
      );
      setStatus("Décompression...", "info");
      const html = await gunzipBytes(new Uint8Array(decrypted));
      setStatus("Chargement de l'application...", "ok");

      // Remplace le document entier par le monolith déchiffré.
      // On utilise une Blob URL plutôt que document.write() qui échoue
      // sur les contenus > 10-20 MB (limite browser sur cette API legacy).
      // window.location.replace() ne crée pas d'entrée dans l'historique.
      setTimeout(() => {
        const blob = new Blob([html], { type: "text/html;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        window.location.replace(url);
      }, 200);

    } catch (e) {
      setStatus("Passphrase incorrecte ou archive corrompue.", "error");
      btn.disabled = false;
      console.error(e);
    }
  }

  document.getElementById("lockForm").addEventListener("submit", unlock);
  document.getElementById("unlockBtn").addEventListener("click", unlock);
})();
</script>
</body>
</html>
"""


# =============================================================================
#  MAIN
# =============================================================================

def main():
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--input", type=Path,
                        default=Path("dist/monolith.html"),
                        help="Monolith en clair à protéger (défaut: dist/monolith.html)")
    parser.add_argument("--output", type=Path,
                        default=Path("dist/monolith_protected.html"),
                        help="Fichier HTML protégé en sortie")
    grp = parser.add_mutually_exclusive_group(required=True)
    grp.add_argument("--passphrase", type=str,
                     help="Passphrase à utiliser (en clair en CLI ; préférer --passphrase-file)")
    grp.add_argument("--passphrase-file", type=Path,
                     help="Fichier contenant la passphrase (sera trim()é)")
    parser.add_argument("--iterations", type=int, default=600_000,
                        help="Itérations PBKDF2 (défaut OWASP 2023 : 600 000)")
    args = parser.parse_args()

    # Résout la passphrase
    if args.passphrase is not None:
        passphrase = args.passphrase
    else:
        passphrase = args.passphrase_file.read_text(encoding="utf-8").strip()
    if not passphrase:
        print("ERREUR : passphrase vide.", file=sys.stderr)
        sys.exit(2)

    if not args.input.exists():
        print(f"ERREUR : monolith introuvable : {args.input}", file=sys.stderr)
        print(f"Lancer d'abord : python3 tools/build_monolith.py", file=sys.stderr)
        sys.exit(2)

    # 1. Lecture
    print(f"Lecture du monolith : {args.input}")
    monolith = args.input.read_bytes()
    print(f"  Taille en clair : {len(monolith):>12,} octets ({len(monolith)/1e6:.2f} MB)")

    # 2. gzip
    compressed = gzip.compress(monolith, compresslevel=9)
    print(f"  Après gzip      : {len(compressed):>12,} octets ({len(compressed)/1e6:.2f} MB)  "
          f"(compression {len(monolith)/len(compressed):.1f}×)")

    # 3. Chiffrement
    salt = os.urandom(16)
    iv = os.urandom(12)
    print(f"Dérivation PBKDF2 ({args.iterations:,} itérations)...")
    key = derive_key_pbkdf2(passphrase, salt, args.iterations)
    print(f"Chiffrement AES-256-GCM...")
    ciphertext = encrypt_aesgcm(compressed, key, iv)
    print(f"  Ciphertext      : {len(ciphertext):>12,} octets ({len(ciphertext)/1e6:.2f} MB)")

    # 4. Encodage base64
    salt_b64 = base64.b64encode(salt).decode("ascii")
    iv_b64 = base64.b64encode(iv).decode("ascii")
    ciphertext_b64 = base64.b64encode(ciphertext).decode("ascii")
    print(f"  Base64          : {len(ciphertext_b64):>12,} chars ({len(ciphertext_b64)/1e6:.2f} MB)")

    # 5. Génération du HTML
    html = (LOADER_TEMPLATE
            .replace("__SALT_B64__", salt_b64)
            .replace("__IV_B64__", iv_b64)
            .replace("__CIPHERTEXT_B64__", ciphertext_b64)
            .replace("__ITERATIONS__", str(args.iterations)))

    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(html, encoding="utf-8")
    out_size = args.output.stat().st_size
    print()
    print(f"Écrit : {args.output}  ({out_size:,} octets, {out_size/1e6:.2f} MB)")
    print(f"Ratio de réduction vs monolith en clair : {len(monolith)/out_size:.2f}×")
    print()
    print("Test : ouvre le fichier dans un navigateur, entre la passphrase.")


if __name__ == "__main__":
    main()
