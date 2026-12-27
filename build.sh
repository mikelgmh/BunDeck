#!/bin/bash

# BunDeck Build Script
# Builds all components for production

set -e

echo "🚀 Building BunDeck for production..."

# Single version source from package.json (early: daemon/CLI/launcher/bundle use it).
APP_VERSION="${BUNDECK_VERSION:-$(node -p "JSON.parse(require('fs').readFileSync('package.json')).version")}"
echo "📌 App version: $APP_VERSION"
export BUNDECK_VERSION="$APP_VERSION"

# Clean dist directory
echo "🧹 Cleaning dist directory..."
rm -rf dist/*

# Create dist directory
mkdir -p dist

# Build Web first (web uses npm, not bun — repo convention)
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

# Native HID runtime (hid/ next to the daemon): the --compile binary does not
# embed `.node` files nor resolve bare specifiers (see
# daemon/src/hw-driver/hid-support.ts). Without this, the StreamDeck never shows
# up in the list in production.
echo "📦 Colectando runtime HID..."
node daemon/scripts/collect-hid.mjs --dest dist/hid || echo "⚠️ collect-hid falló (el daemon irá sin hid/, modo degradado)"

# GPUI Launcher (status window). Requires Rust; if unavailable, it is skipped
# (the other flows keep working with the Electrobun window).
echo "📦 Building Launcher (Rust)..."
if command -v cargo &> /dev/null; then
    (cd launcher && cargo build --release)
    cp launcher/target/release/bundeck-launcher dist/ 2>/dev/null || cp launcher/target/release/bundeck-launcher.exe dist/ 2>/dev/null || echo "⚠️ Launcher compilado pero no copiado a dist/"
    cp launcher/target/release/bundeck-updater dist/ 2>/dev/null || cp launcher/target/release/bundeck-updater.exe dist/ 2>/dev/null || echo "⚠️ Updater compilado pero no copiado a dist/"
    cp launcher/target/release/bundeck-spotify-auth dist/ 2>/dev/null || cp launcher/target/release/bundeck-spotify-auth.exe dist/ 2>/dev/null || echo "⚠️ Spotify-auth compilado pero no copiado a dist (el login usará el navegador del sistema)"
    cp launcher/target/release/bundeck-input dist/ 2>/dev/null || cp launcher/target/release/bundeck-input.exe dist/ 2>/dev/null || echo "⚠️ Input compilado pero no copiado a dist (el daemon irá sin captura por dispositivo)"
    cp launcher/target/release/bundeck-virtual-deck dist/ 2>/dev/null || cp launcher/target/release/bundeck-virtual-deck.exe dist/ 2>/dev/null || echo "⚠️ Virtual-deck compilado pero no copiado a dist (sin ventana virtual supervisada)"
else
    echo "⚠️ cargo no encontrado: se omite el launcher (instala Rust o usa bun run dev:launcher)"
fi

# managed active.json (the updater migrates flat installs to versions/).
if [ -f dist/bundeck-daemon ] || [ -f dist/bundeck-daemon.exe ]; then
    echo "{\"version\":\"$APP_VERSION\"}" > dist/active.json
fi

# Versioned mirror: dist/ is an installable root (installer.iss installs
# versions/<ver>/ + atomic flip of active.json; CI zips the flat layout and the
# updater extracts it into versions/<ver>/). The mirror is for testing the
# fresh layout locally without the installer.
if [ -f dist/bundeck-daemon ] || [ -f dist/bundeck-daemon.exe ]; then
    rm -rf "dist/versions/$APP_VERSION"
    mkdir -p "dist/versions/$APP_VERSION"
    cp dist/bundeck-daemon* "dist/versions/$APP_VERSION/" 2>/dev/null || true
    cp dist/bundeck-cli* "dist/versions/$APP_VERSION/" 2>/dev/null || true
    cp dist/bundeck-launcher* "dist/versions/$APP_VERSION/" 2>/dev/null || true
    cp dist/bundeck-updater* "dist/versions/$APP_VERSION/" 2>/dev/null || true
    cp dist/bundeck-spotify-auth* "dist/versions/$APP_VERSION/" 2>/dev/null || true
    cp dist/bundeck-input* "dist/versions/$APP_VERSION/" 2>/dev/null || true
    cp dist/bundeck-virtual-deck* "dist/versions/$APP_VERSION/" 2>/dev/null || true
    cp -r dist/web-dist "dist/versions/$APP_VERSION/" 2>/dev/null || true
    [ -d dist/hid ] && cp -r dist/hid "dist/versions/$APP_VERSION/" || true
    cp icon.ico "dist/versions/$APP_VERSION/" 2>/dev/null || true
    echo "📌 Espejo versionado en dist/versions/$APP_VERSION"
fi

# Managed bundle (daemon+cli+launcher+updater+web) for auto-update.
if [ -f dist/bundeck-daemon ] || [ -f dist/bundeck-daemon.exe ]; then
    if [ "$(uname -s)" = "MINGW"* ] || [ "$(uname -s)" = "MSYS"* ] || [ -n "${WINDIR:-}" ]; then
        bash scripts/make-bundle.sh "$APP_VERSION" "windows-x64" || echo "⚠️ no se pudo crear el bundle"
    elif [ "$(uname)" = "Darwin" ]; then
        # Native arch: arm64 (Apple Silicon) vs x64 (Intel). The target is
        # labelled with the real arch; the updater picks via current_target().
        DARWIN_ARCH="$(uname -m)"
        if [ "$DARWIN_ARCH" = "arm64" ] || [ "$DARWIN_ARCH" = "aarch64" ]; then
            DARWIN_TARGET="darwin-arm64"
        else
            DARWIN_TARGET="darwin-x64"
        fi
        bash scripts/make-bundle.sh "$APP_VERSION" "$DARWIN_TARGET" || echo "⚠️ no se pudo crear el bundle"
        # .app + .dmg for double-click installation (best-effort locally;
        # in CI the release job does it with hdiutil).
        if [ -x scripts/make-macos-app.sh ]; then
            bash scripts/make-macos-app.sh "$APP_VERSION" "$DARWIN_TARGET" || echo "⚠️ no se pudo crear el .app/.dmg"
        fi
    else
        bash scripts/make-bundle.sh "$APP_VERSION" "linux-x64" || echo "⚠️ no se pudo crear el bundle"
    fi
fi

echo "📦 Building Installer..."
ISCC_PATH="/c/Users/Mikel/AppData/Local/Programs/Inno Setup 6/ISCC.exe"
# version.iss from APP_VERSION (avoids /DAppVersion on the CLI, which ISCC under
# Git Bash interprets as a second script file). BUNDECK_VERSION
# was already exported above for daemon/CLI/launcher.
echo "#define AppVersion \"$APP_VERSION\"" > version.iss
if [ -f "$ISCC_PATH" ]; then
    "$ISCC_PATH" installer.iss
    echo "✅ Installer created: installer/BunDeck-Setup.exe"
else
    echo "⚠️ Inno Setup not found at $ISCC_PATH"
    echo "   Install it from https://jrsoftware.org/isinfo.php"
    echo "   Then run: iscc installer.iss"
fi
