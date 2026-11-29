# Install — BunDeck

Desktop bundles ship daemon + panel + `bundeck-cli` + launcher, self-contained (no Node, Bun, or admin rights needed).

- **Windows:** run `BunDeck-Setup.exe` (per-user, no admin). Installs to your user profile, sets up daemon + CLI + launcher + panel, tray icon included.
- **macOS / Linux:** managed bundles (versioned folder + launcher, no `.dmg`/`.deb` yet). Download the bundle from the [latest release](https://github.com/mikelgmh/BunDeck/releases/latest), or run the install script for your OS (see release notes). Installs to `~/Applications/BunDeck` / `~/.local/share/bundeck`.
- **Uninstall:** remove the app folder plus your data dir (`%APPDATA%/BunDeck/data` on Windows, `~/.local/share/bundeck` or `BUNDECK_DATA_DIR` elsewhere).
- **Gatekeeper (macOS):** builds aren't notarized yet — one-time approval per version in System Settings may be needed.
- **LAN / firewall:** everything works on loopback. Phone on LAN needs `BUNDECK_BIND_LAN=1` (set by the launcher) + allow the frontend port (`3002`) on private networks.
- **Integrity vs authorship:** install scripts verify sha256 integrity only. Authorship is verified by the launcher updater (Ed25519 signature per bundle). See `SECURITY.md` + `UPDATE_SYSTEM.md`.
- **Antivirus:** `bun build --compile` binaries can trip heuristics — allow-list + confirm the manifest hash if flagged.

From source: `bun run install:all` then `bun run dev`. Details: `CONTRIBUTING.md`.
