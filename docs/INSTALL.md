# Install — BunDeck

Desktop bundles ship daemon + panel + `bundeck-cli` + launcher (status/tray) + auto-updater (+ optional Spotify login helper), self-contained (no Node, Bun, or admin rights needed). ~150 MB on disk (Windows installer).

- **Windows:** run [`BunDeck-Setup.exe`](https://github.com/mikelgmh/BunDeck/releases/latest/download/BunDeck-Setup.exe) (per-user, no admin). Installs daemon + CLI + launcher + panel, tray icon included.
- **macOS (Apple Silicon ARM64, nativo):** download `BunDeck-v<version>-darwin-arm64.dmg` from the [latest release](https://github.com/mikelgmh/BunDeck/releases/latest), open it and drag `BunDeck.app` to `~/Applications` (or `/Applications`). First launch: right-click → Open → Open (one-time, unsigned build). BunDeck lives in the menu bar (top right, no Dock icon): click for the panel, right-click for start/stop/restart, updates and quit. Or via zip for headless installs:
  ```bash
  unzip ~/Downloads/bundeck-v*-darwin-arm64.zip -d ~/Applications/BunDeck
  ~/Applications/BunDeck/bundeck-launcher
  ```
- **macOS (Intel x64, legacy):** download `BunDeck-v<version>-darwin-x64.dmg` (if published) or `bundeck-v<version>-darwin-x64.zip`. Same install steps. On Apple Silicon the Intel zip runs via Rosetta 2, but prefer the arm64 dmg.
- **Linux (x64):** download `bundeck-v<version>-linux-x64.zip` from the [latest release](https://github.com/mikelgmh/BunDeck/releases/latest), unzip to `~/.local/share/bundeck`, run the launcher:
  ```bash
  unzip ~/Downloads/bundeck-v*-linux-x64.zip -d ~/.local/share/bundeck
  ~/.local/share/bundeck/bundeck-launcher
  ```
  The core needs no system dependencies. Only the optional Spotify login helper uses WebKitGTK (`libgtk-3`, `libwebkit2gtk-4.1`) — without it, Spotify falls back to browser login. No `.deb` yet.
- **Uninstall:** quit from the status window/tray first, then remove the app folder plus your data dir:
  - Windows: run the uninstaller, then remove `%APPDATA%/BunDeck/data`.
  - macOS: `rm -rf ~/Applications/BunDeck` plus the data dir below.
  - Linux: `rm -rf ~/.local/share/bundeck` plus the data dir below.
  - Data dir resolution: `BUNDECK_DATA_DIR` > Electrobun data dir > `%APPDATA%/BunDeck/data` (Windows) > `<repo>/data` (dev from source).
- **Gatekeeper (macOS):** builds aren't notarized yet. On recent macOS right-click → Open alone still shows "damaged". After first launch attempt, either approve in `System Settings → Privacy & Security → Security → Open Anyway`, or run (one-time per version):
  ```bash
  sudo xattr -rd com.apple.quarantine /Applications/BunDeck.app
  # or ~/Applications/BunDeck.app if installed per-user
  ```
- **LAN / firewall:** everything works on loopback (no firewall prompt). Phone on LAN needs opt-in: Settings → Remote access → "Allow local network", then restart BunDeck. Windows asks ONCE (private network, TCP 3001-3003 on the stable `bundeck-daemon.exe`); updates reuse the same path via the stable shim so they don't ask again. Manual fix: run `scripts/ensure-firewall-rule.ps1` as Administrator. Legacy override still works: `BUNDECK_BIND_LAN=1` (dev.sh) or `BUNDECK_BIND=0.0.0.0`.
- **Ports:** API `3001` (`PORT`), panel `3002` (`FRONTEND_PORT`), WebSocket `3003` (`WS_PORT`). Dev panel: `4321`.
- **Integrity vs authorship:** release zips ship a `.sha256` (integrity). Authorship is verified by the launcher updater (Ed25519 signature per bundle). See `SECURITY.md` + `UPDATE_SYSTEM.md`.
- **Antivirus:** `bun build --compile` binaries can trip heuristics — allow-list + confirm the manifest hash if flagged.

From source: `bun run install:all` then `bun run dev`. Details: `CONTRIBUTING.md`.
