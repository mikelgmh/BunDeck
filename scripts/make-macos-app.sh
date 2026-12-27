#!/bin/bash
# make-macos-app.sh — packs dist/ into BunDeck.app + .dmg (double-click installation).
# Usage: ./scripts/make-macos-app.sh <version> [target]
#   target: darwin-arm64 (default on ARM) | darwin-x64 (Intel)
# Requires dist/ with: bundeck-daemon, bundeck-cli, bundeck-launcher,
# bundeck-updater (+ optional spotify-auth/input/virtual-deck) and web-dist/.
# On Linux it only produces the .app (no hdiutil); the .dmg needs macOS.
set -e
VER="${1:?falta version (p.ej. 1.6.0)}"
TARGET="${2:-darwin-arm64}"
APP_NAME="BunDeck"
APP="$APP_NAME.app"
DMG="BunDeck-v${VER}-${TARGET}.dmg"
IDENTIFIER="dev.bundeck.app"

if [ ! -d dist ]; then
  echo "Error: no existe dist/ (ejecuta el build primero)" >&2
  exit 1
fi
for f in bundeck-daemon bundeck-cli bundeck-launcher bundeck-updater; do
  if [ ! -f "dist/$f" ] && [ ! -f "dist/$f.exe" ]; then
    echo "Error: dist/$f no encontrado" >&2
    exit 1
  fi
done
if [ ! -d dist/web-dist ]; then
  echo "Error: dist/web-dist no encontrado" >&2
  exit 1
fi

echo "→ Limpiando $APP..."
rm -rf "$APP" dmg-staging "$DMG"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

echo "→ Copiando binarios..."
for f in bundeck-daemon bundeck-cli bundeck-launcher bundeck-updater bundeck-spotify-auth bundeck-input bundeck-virtual-deck; do
  if [ -f "dist/$f" ]; then
    cp "dist/$f" "$APP/Contents/MacOS/$f"
    chmod +x "$APP/Contents/MacOS/$f"
  fi
done
echo "→ Copiando web-dist + hid..."
cp -r dist/web-dist "$APP/Contents/MacOS/web-dist"
if [ -d dist/hid ]; then
  cp -r dist/hid "$APP/Contents/MacOS/hid"
else
  echo "  (sin hid/: el daemon irá en modo degradado)"
fi
echo "{\"version\":\"$VER\"}" > "$APP/Contents/MacOS/active.json"

# Icon: generates icon.icns from assets/bundeck-512.png when macOS tools exist.
# Without sips/iconutil it continues icon-less (the .app works the same).
ICON_SRC=""
for c in assets/bundeck-512.png assets/bundeck-256.png assets/icon.ico; do
  if [ -f "$c" ]; then ICON_SRC="$c"; break; fi
done
if [ -n "$ICON_SRC" ] && command -v sips >/dev/null 2>&1 && command -v iconutil >/dev/null 2>&1; then
  echo "→ Generando icon.icns desde $ICON_SRC..."
  rm -rf BunDeck.iconset
  mkdir -p BunDeck.iconset
  for s in 16 32 64 128 256 512; do
    sips -z $s $s "$ICON_SRC" --out "BunDeck.iconset/icon_${s}x${s}.png" >/dev/null
    if [ "$s" -le 256 ]; then
      sips -z $((s*2)) $((s*2)) "$ICON_SRC" --out "BunDeck.iconset/icon_${s}x${s}@2x.png" >/dev/null
    fi
  done
  iconutil -c icns BunDeck.iconset -o "$APP/Contents/Resources/icon.icns" 2>/dev/null || echo "  (iconutil falló: sin icono)"
  rm -rf BunDeck.iconset
else
  echo "  (sin sips/iconutil o sin png: .app sin icono personalizado)"
fi

# Minimal Info.plist so Finder treats it as a real app.
ARCH_LABEL="Apple Silicon"
if [ "$TARGET" = "darwin-x64" ]; then ARCH_LABEL="Intel"; fi
cat > "$APP/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>BunDeck</string>
  <key>CFBundleDisplayName</key><string>BunDeck</string>
  <key>CFBundleIdentifier</key><string>$IDENTIFIER</string>
  <key>CFBundleVersion</key><string>$VER</string>
  <key>CFBundleShortVersionString</key><string>$VER</string>
  <key>CFBundleExecutable</key><string>bundeck-launcher</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleSignature</key><string>BNDK</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <!-- Agente de barra de menús: sin icono en el Dock ni Cmd-Tab (el icono
       vive arriba a la derecha vía tray-icon; el panel es el navegador). -->
  <key>LSUIElement</key><true/>
  <key>LSArchitecturePriority</key><string>$(if [ "$TARGET" = "darwin-arm64" ]; then echo "arm64"; else echo "x86_64"; fi)</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppleEventsUsageDescription</key><string>BunDeck necesita automatización para atajos globales.</string>
</dict>
</plist>
EOF
if [ -f "$APP/Contents/Resources/icon.icns" ]; then
  # Adds the icon key only if generated (avoids a Finder warning).
  python3 - "$APP/Contents/Info.plist" <<'PY'
import plistlib, sys
p = sys.argv[1]
with open(p, 'rb') as f: d = plistlib.load(f)
d['CFBundleIconFile'] = 'icon'
with open(p, 'wb') as f: plistlib.dump(d, f)
PY
fi

# Ad-hoc signing (no Apple account): leaves the bundle consistent so
# Gatekeeper reports it as "not signed" instead of "damaged" (same
# strategy as soundcloud-dl). Real notarization ($99/year) is still pending.
if command -v codesign >/dev/null 2>&1; then
  echo "→ Firma ad-hoc..."
  codesign --force --deep --sign - "$APP" 2>/dev/null || echo "  (codesign falló: sigo sin firma)"
  # Removes quarantine inherited from the local build.
  xattr -dr com.apple.quarantine "$APP" 2>/dev/null || true
fi

# .dmg only on macOS (hdiutil). Recipe reused from soundcloud-dl:
# staging with the app + symlink to /Applications.
if command -v hdiutil >/dev/null 2>&1; then
  echo "→ Creando $DMG..."
  rm -rf dmg-staging
  mkdir -p dmg-staging
  cp -R "$APP" "dmg-staging/$APP"
  ln -s /Applications "dmg-staging/Applications"
  xattr -dr com.apple.quarantine "dmg-staging/$APP" 2>/dev/null || true
  rm -f "$DMG"
  hdiutil create -volname "BunDeck $VER ($ARCH_LABEL)" -srcfolder dmg-staging -ov -format UDZO "$DMG" >/dev/null
  rm -rf dmg-staging
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$DMG" > "$DMG.sha256"
  else
    sha256sum "$DMG" > "$DMG.sha256"
  fi
  echo "✅ $APP + $DMG ($(cat "$DMG.sha256"))"
else
  echo "✅ $APP (sin hdiutil en este SO: no hay .dmg; el .app sirve igual)"
fi
