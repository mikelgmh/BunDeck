#!/bin/bash

# BunDeck Build Script
# Builds all components for production

set -e

echo "🚀 Building BunDeck for production..."

# Versión única desde package.json (temprano: la usan daemon/CLI/launcher/bundle).
APP_VERSION="${BUNDECK_VERSION:-$(node -p "JSON.parse(require('fs').readFileSync('package.json')).version")}"
echo "📌 App version: $APP_VERSION"
export BUNDECK_VERSION="$APP_VERSION"

# Clean dist directory
echo "🧹 Cleaning dist directory..."
rm -rf dist/*

# Create dist directory
mkdir -p dist

# Build Web first (web usa npm, no bun — convención del repo)
echo "📦 Building Web..."
cd web
npm run build
cd ..

# Copy web dist to daemon
echo "📦 Copying Web dist to Daemon..."
mkdir -p daemon/web-dist
cp -r web/dist/* daemon/web-dist/

# Copy web dist to dist (for executable)
echo "📦 Copying Web dist to Dist..."
mkdir -p dist/web-dist
cp -r web/dist/* dist/web-dist/

# Build Unified Executable (includes daemon + web server)
echo "📦 Building Unified Executable..."
cd daemon
if [ "$(uname -s)" = "MINGW"* ] || [ "$(uname -s)" = "MSYS"* ] || [ -n "${WINDIR:-}" ]; then
  bun run build:win
else
  bun run build
fi
mv bundeck-daemon ../dist/
cd ..

# CLI as compiled executable
echo "📦 Building CLI..."
cd cli
bun run build
mv bundeck-cli ../dist/
cd ..

# Runtime HID nativo (hid/ junto al daemon): el binario --compile no
# incrusta `.node` ni resuelve bare specifiers (ver
# daemon/src/hw-driver/hid-support.ts). Sin esto, la StreamDeck nunca sale
# en la lista en producción.
echo "📦 Colectando runtime HID..."
node daemon/scripts/collect-hid.mjs --dest dist/hid || echo "⚠️ collect-hid falló (el daemon irá sin hid/, modo degradado)"

# Launcher GPUI (ventana de estado). Requiere Rust; si no está, se omite
# (el resto de flujos siguen funcionando con la ventana Electrobun).
echo "📦 Building Launcher (Rust)..."
if command -v cargo &> /dev/null; then
    (cd launcher && cargo build --release)
    cp launcher/target/release/bundeck-launcher dist/ 2>/dev/null || cp launcher/target/release/bundeck-launcher.exe dist/ 2>/dev/null || echo "⚠️ Launcher compilado pero no copiado a dist/"
    cp launcher/target/release/bundeck-updater dist/ 2>/dev/null || cp launcher/target/release/bundeck-updater.exe dist/ 2>/dev/null || echo "⚠️ Updater compilado pero no copiado a dist/"
    cp launcher/target/release/bundeck-spotify-auth dist/ 2>/dev/null || cp launcher/target/release/bundeck-spotify-auth.exe dist/ 2>/dev/null || echo "⚠️ Spotify-auth compilado pero no copiado a dist (el login usará el navegador del sistema)"
    cp launcher/target/release/bundeck-input dist/ 2>/dev/null || cp launcher/target/release/bundeck-input.exe dist/ 2>/dev/null || echo "⚠️ Input compilado pero no copiado a dist (el daemon irá sin captura por dispositivo)"
else
    echo "⚠️ cargo no encontrado: se omite el launcher (instala Rust o usa bun run dev:launcher)"
fi

# active.json gestionado (el updater migra instalaciones planas a versions/).
if [ -f dist/bundeck-daemon ] || [ -f dist/bundeck-daemon.exe ]; then
    echo "{\"version\":\"$APP_VERSION\"}" > dist/active.json
fi

# Espejo versionado: dist/ es una raíz instalable (installer.iss instala
# versions/<ver>/ + flip atómico de active.json; CI zipea el plano y el
# updater lo extrae en versions/<ver>/). El espejo sirve para probar el
# layout fresco en local sin instalador.
if [ -f dist/bundeck-daemon ] || [ -f dist/bundeck-daemon.exe ]; then
    rm -rf "dist/versions/$APP_VERSION"
    mkdir -p "dist/versions/$APP_VERSION"
    cp dist/bundeck-daemon* "dist/versions/$APP_VERSION/" 2>/dev/null || true
    cp dist/bundeck-cli* "dist/versions/$APP_VERSION/" 2>/dev/null || true
    cp dist/bundeck-launcher* "dist/versions/$APP_VERSION/" 2>/dev/null || true
    cp dist/bundeck-updater* "dist/versions/$APP_VERSION/" 2>/dev/null || true
    cp dist/bundeck-spotify-auth* "dist/versions/$APP_VERSION/" 2>/dev/null || true
    cp dist/bundeck-input* "dist/versions/$APP_VERSION/" 2>/dev/null || true
    cp -r dist/web-dist "dist/versions/$APP_VERSION/" 2>/dev/null || true
    [ -d dist/hid ] && cp -r dist/hid "dist/versions/$APP_VERSION/" || true
    cp icon.ico "dist/versions/$APP_VERSION/" 2>/dev/null || true
    echo "📌 Espejo versionado en dist/versions/$APP_VERSION"
fi

# Bundle gestionado (daemon+cli+launcher+updater+web) para auto-update.
if [ -f dist/bundeck-daemon ] || [ -f dist/bundeck-daemon.exe ]; then
    if [ "$(uname -s)" = "MINGW"* ] || [ "$(uname -s)" = "MSYS"* ] || [ -n "${WINDIR:-}" ]; then
        bash scripts/make-bundle.sh "$APP_VERSION" "windows-x64" || echo "⚠️ no se pudo crear el bundle"
    elif [ "$(uname)" = "Darwin" ]; then
        # Arch nativo: arm64 (Apple Silicon) vs x64 (Intel). El target se
        # etiqueta con la arch real; el updater elige por current_target().
        DARWIN_ARCH="$(uname -m)"
        if [ "$DARWIN_ARCH" = "arm64" ] || [ "$DARWIN_ARCH" = "aarch64" ]; then
            DARWIN_TARGET="darwin-arm64"
        else
            DARWIN_TARGET="darwin-x64"
        fi
        bash scripts/make-bundle.sh "$APP_VERSION" "$DARWIN_TARGET" || echo "⚠️ no se pudo crear el bundle"
        # .app + .dmg para instalación por doble clic (best-effort en local;
        # en CI lo hace el job de release con hdiutil).
        if [ -x scripts/make-macos-app.sh ]; then
            bash scripts/make-macos-app.sh "$APP_VERSION" "$DARWIN_TARGET" || echo "⚠️ no se pudo crear el .app/.dmg"
        fi
    else
        bash scripts/make-bundle.sh "$APP_VERSION" "linux-x64" || echo "⚠️ no se pudo crear el bundle"
    fi
fi

echo "📦 Building Installer..."
ISCC_PATH="/c/Users/Mikel/AppData/Local/Programs/Inno Setup 6/ISCC.exe"
# version.iss desde APP_VERSION (evita /DAppVersion en CLI, que ISCC bajo
# Git Bash interpreta como segundo fichero de script). BUNDECK_VERSION
# ya se exportó arriba para daemon/CLI/launcher.
echo "#define AppVersion \"$APP_VERSION\"" > version.iss
if [ -f "$ISCC_PATH" ]; then
    "$ISCC_PATH" installer.iss
    echo "✅ Installer created: installer/BunDeck-Setup.exe"
else
    echo "⚠️ Inno Setup not found at $ISCC_PATH"
    echo "   Install it from https://jrsoftware.org/isinfo.php"
    echo "   Then run: iscc installer.iss"
fi
