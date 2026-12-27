#!/bin/bash
# install-linux.sh — managed per-user BunDeck installation on Linux.
# Downloads the manifest, verifies the bundle and puts it in:
#   ~/.local/share/bundeck/versions/<ver>/ + active.json
# Creates shims in ~/.local/bin (bundeck-launcher, bundeck-cli).
set -e
REPO="mikelgmh/BunDeck"
ROOT="${BUNDECK_HOME:-$HOME/.local/share/bundeck}"
BIN="${HOME}/.local/bin"
TARGET="linux-x64"

echo "→ Manifiesto..."
MANIFEST="$(curl -fsSL "https://github.com/${REPO}/releases/latest/download/bundeck-update-manifest.json")"
VER="$(echo "$MANIFEST" | python3 -c "import json,sys; print(json.load(sys.stdin)['version'])")"
URL="$(echo "$MANIFEST" | python3 -c "import json,sys; print(json.load(sys.stdin)['assets']['$TARGET']['url'])")"
SHA="$(echo "$MANIFEST" | python3 -c "import json,sys; print(json.load(sys.stdin)['assets']['$TARGET']['sha256'])")"
echo "  versión $VER"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
echo "→ Deteniendo daemon anterior (anti-zombie: evita puertos ocupados)..."
curl -fsS -m 3 -X POST http://127.0.0.1:3001/api/v1/admin/shutdown >/dev/null 2>&1 || true
sleep 2
pkill -x bundeck-daemon 2>/dev/null || true
pkill -x libredeck-daemon 2>/dev/null || true
pkill -x bundeck-launcher 2>/dev/null || true
pkill -x bundeck-virtual-deck 2>/dev/null || true
# Legacy migration: flat install (loose exes in $ROOT without versions/)
# → archived into versions/<old>/ before the flip. If the version
# cannot be determined, leave it: launcher/daemon migrate on their own at startup.
if [ ! -d "$ROOT/versions" ] && [ -f "$ROOT/bundeck-daemon" ]; then
  OLD_VER="$("$ROOT/bundeck-daemon" --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1 || true)"
  if [ -n "$OLD_VER" ]; then
    echo "→ Migrando instalación plana a versions/$OLD_VER..."
    mkdir -p "$ROOT/versions/$OLD_VER"
    for f in bundeck-daemon bundeck-cli bundeck-updater bundeck-spotify-auth bundeck-input bundeck-virtual-deck libredeck-daemon; do
      [ -f "$ROOT/$f" ] && mv -f "$ROOT/$f" "$ROOT/versions/$OLD_VER/$f" || true
    done
    [ -d "$ROOT/web-dist" ] && [ ! -e "$ROOT/versions/$OLD_VER/web-dist" ] && mv -f "$ROOT/web-dist" "$ROOT/versions/$OLD_VER/web-dist" || true
    echo "{\"version\":\"$OLD_VER\"}" > "$ROOT/active.json.tmp"
    mv -f "$ROOT/active.json.tmp" "$ROOT/active.json"
  else
    echo "  (plano sin versión detectable: el launcher lo migrará al arrancar)"
  fi
fi
echo "→ Descargando bundle..."
curl -fSL --progress-bar -o "$TMP/bundle.zip" "$URL"
echo "→ Verificando sha256..."
echo "$SHA  $TMP/bundle.zip" | sha256sum -c -
DEST="$ROOT/versions/$VER"
mkdir -p "$DEST"
echo "→ Extrayendo en $DEST..."
python3 -c "import zipfile; zipfile.ZipFile('$TMP/bundle.zip').extractall('$DEST')"
# Strips a single root folder if present (bundeck-v.../).
if [ ! -f "$DEST/bundeck-daemon" ] && [ ! -f "$DEST/libredeck-daemon" ]; then
  SUB="$(find "$DEST" -maxdepth 1 -mindepth 1 -type d | head -1)"
  if [ -n "$SUB" ] && { [ -f "$SUB/bundeck-daemon" ] || [ -f "$SUB/libredeck-daemon" ]; }; then
    cp -r "$SUB/." "$DEST/"
    rm -rf "$SUB"
  fi
fi
chmod +x "$DEST"/bundeck-* "$DEST"/libredeck-* 2>/dev/null || true
# Startup version gate (universal protection): the launcher compares
# active.json with GET /api/v1/version at startup and kills any stale zombie
# daemon occupying 3001/3002/3003 before opening the panel. Manual check:
#   curl -s http://127.0.0.1:3001/api/v1/version
#   ss -ltnp | grep -E '3001|3002|3003' || netstat -ltnp 2>/dev/null | grep -E '3001|3002|3003'
# ATOMIC flip of active.json (tmp + rename): no reader ever sees a half-
# written file if the process dies mid-flip.
echo "{\"version\":\"$VER\"}" > "$ROOT/active.json.tmp"
mv -f "$ROOT/active.json.tmp" "$ROOT/active.json"

# Post-install verification (fail-loud): the versioned daemon must
# report EXACTLY the installed version. On mismatch, abort with an
# error instead of silently declaring success ("phantom version" class).
if ! "$DEST/bundeck-daemon" --version 2>/dev/null | grep -qF "$VER"; then
  echo "❌ ERROR: $DEST/bundeck-daemon no reporta la versión $VER" >&2
  echo "   Salida: $("$DEST/bundeck-daemon" --version 2>&1 | head -1)" >&2
  echo "   No abras el panel contra una API vieja: revisa el bundle y reinstala." >&2
  exit 1
fi

mkdir -p "$BIN"
for b in bundeck-launcher bundeck-cli bundeck-updater; do
  ln -sf "$DEST/$b" "$BIN/$b"
  # compat: old shims
  case "$b" in
    bundeck-*) ln -sf "$DEST/$b" "$BIN/${b/bundeck-/libredeck-}" ;;
  esac
done

# .desktop
mkdir -p "$HOME/.local/share/applications"
cat > "$HOME/.local/share/applications/bundeck.desktop" <<EOF
[Desktop Entry]
Name=BunDeck
Comment=Open Source StreamDeck alternative
Exec=$DEST/bundeck-launcher
Icon=$DEST/web-dist/favicon-32.png
Terminal=false
Type=Application
Categories=Utility;
EOF

echo "✅ BunDeck $VER instalado en $ROOT"
echo "   Launcher: $BIN/bundeck-launcher (o menú de aplicaciones)"
echo "   Las actualizaciones se aplican desde el launcher (ACTUALIZACIÓN)."
