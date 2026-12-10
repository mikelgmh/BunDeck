#!/bin/bash
# make-bundle.sh — empaqueta dist/ en bundeck-v<ver>-<target>.zip
# Uso: ./scripts/make-bundle.sh <version> <target>
#   target: windows-x64 | linux-x64 | linux-arm64 | darwin-x64 | darwin-arm64
# Requiere que dist/ contenga: bundeck-daemon*, bundeck-cli*,
# bundeck-launcher*, bundeck-updater*, bundeck-spotify-auth* (opcional,
# con fallback al navegador), bundeck-input* (opcional, el daemon degrada
# sin captura por dispositivo) y web-dist/.
set -e
VER="${1:?falta version}"
TARGET="${2:?falta target}"
OUT="bundeck-v${VER}-${TARGET}.zip"

if [ ! -d dist ]; then
  echo "Error: no existe dist/ (ejecuta el build primero)" >&2
  exit 1
fi

# Runtime HID nativo: dist/hid lo genera collect-hid.mjs (build.sh / CI).
# Todo dist/ se zipea, así que hid/ entra solo; si falta, el daemon staged
# arranca igual en modo degradado (aviso visible en /health `hid`).
if [ ! -d dist/hid ]; then
  echo "⚠️ make-bundle: dist/hid ausente (daemon sin soporte HID nativo)" >&2
fi

# Normaliza nombres dentro de dist/ a los canónicos con ext de la plataforma.
# (CI ya los deja así; build.sh local también.)
ls dist/ >&2

if command -v zip >/dev/null 2>&1; then
  rm -f "$OUT"
  # active.json es del instalador (raíz de {app}); el stage la genera apply.
  # versions/ es el espejo local de build.sh (layout fresco para probar sin
  # instalador): el bundle lleva el plano y el updater lo extrae en
  # versions/<ver>/ (si entrara, la heurística de strip lo anidaría mal).
  (cd dist && zip -qr "../$OUT" . -x active.json 'versions/*')
elif command -v python3 >/dev/null 2>&1; then
  rm -f "$OUT"
  python3 -c "
import zipfile, pathlib
out = pathlib.Path('$OUT')
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
    for p in sorted(pathlib.Path('dist').rglob('*')):
        if p.is_file() and p.name != 'active.json' and 'versions' not in p.relative_to('dist').parts:
            z.write(p, p.relative_to('dist'))
"
else
  echo "Error: ni 'zip' ni 'python3' disponibles para empaquetar" >&2
  exit 1
fi

# sha256 alongside (formato coreutils: "<hash>  <file>")
if command -v sha256sum >/dev/null 2>&1; then
  sha256sum "$OUT" > "$OUT.sha256"
elif command -v shasum >/dev/null 2>&1; then
  shasum -a 256 "$OUT" > "$OUT.sha256"
else
  python3 -c "import hashlib;print(hashlib.sha256(open('$OUT','rb').read()).hexdigest()+'  $OUT')" > "$OUT.sha256"
fi
echo "Bundle: $OUT ($(cat "$OUT.sha256"))"
