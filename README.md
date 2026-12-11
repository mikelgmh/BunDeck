# BunDeck — Open, Local-First Button Deck

[![Release](https://github.com/mikelgmh/BunDeck/actions/workflows/release.yml/badge.svg)](https://github.com/mikelgmh/BunDeck/actions)
[![Version](https://img.shields.io/github/v/release/mikelgmh/BunDeck)](https://github.com/mikelgmh/BunDeck/releases)
[![Status](https://img.shields.io/badge/status-beta-orange)](https://github.com/mikelgmh/BunDeck/issues)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Web](https://img.shields.io/badge/web-bundeck.app-blue)](https://bundeck.app)

BunDeck is a free, open-source button deck for Windows, macOS, and Linux — physical keys or a browser/phone panel, local-first with no account and no telemetry.
Automate apps, scripts, OBS, Spotify, Home Assistant, and media. Start at **[bundeck.app](https://bundeck.app)** ([features](https://bundeck.app/features)).

> **Beta — works for daily use, APIs may still change · [See what's missing](#status-beta--whats-missing) · [Report an issue](https://github.com/mikelgmh/BunDeck/issues)**

![BunDeck dashboard](docs/shots/dashboard.png)
*Desktop panel: 3×5 button grid, action library, and inspector — all running locally.*

## Contents

1. [Download](#download-bundeck)
2. [In 60 seconds](#in-60-seconds)
3. [Daily use](#daily-use)
4. [Status (beta) & what's missing](#status-beta--whats-missing)
5. [Troubleshooting](#troubleshooting)
6. [Links](#links)

---

## Download BunDeck

Choose your platform. All links resolve to the latest release.

Desktop bundles ship daemon + panel + `bundeck-cli` + launcher (status/tray) + auto-updater, self-contained (no Node, Bun, or admin rights needed). ~150 MB on disk (Windows installer). Windows ships an installer and macOS a `.dmg`; Linux ships a managed bundle installed by a script. Full steps, sizes, and uninstall: [docs/INSTALL.md](docs/INSTALL.md).

| Windows | macOS | Linux |
|---|---|---|
| [**Download BunDeck-Setup.exe**](https://github.com/mikelgmh/BunDeck/releases/latest/download/BunDeck-Setup.exe)<br>Per-user install, ~150 MB on disk | [**Download for macOS (Apple Silicon)**](https://github.com/mikelgmh/BunDeck/releases/latest)<br>DMG: `BunDeck-v<version>-darwin-arm64.dmg` → drag `BunDeck.app` to `~/Applications` | [**Download for Linux (x64)**](https://github.com/mikelgmh/BunDeck/releases/latest)<br>Zip: `bundeck-v<version>-linux-x64.zip` → `~/.local/share/bundeck` |

- **Windows:** run the installer (no admin needed) — daemon + CLI + launcher + panel, with a system-tray icon.
- **macOS:** open the `.dmg` (Apple Silicon, ARM64 native) and drag `BunDeck.app` to `~/Applications`, then right-click → Open on first launch. Intel Macs: use the `darwin-x64` zip/dmg from the release assets.
- **Linux:** unzip the bundle to `~/.local/share/bundeck` and run `./bundeck-launcher` (no `.deb` yet). Full commands in [docs/INSTALL.md](docs/INSTALL.md).
- **Uninstall:** quit from the status window/tray, then remove the app folder plus your data dir — step-by-step in [docs/INSTALL.md](docs/INSTALL.md).
- **Requirements:** the core needs nothing else (Bun runtime compiled in). Only the optional Spotify login helper needs WebKitGTK system libs on minimal Linux distros — without them it falls back to browser login.

- **macOS Gatekeeper:** builds aren't notarized yet. On recent macOS right-click → Open is not enough ("damaged" warning). One-time fix after copying to Applications:
  ```bash
  sudo xattr -rd com.apple.quarantine /Applications/BunDeck.app
  # or ~/Applications/BunDeck.app if installed per-user
  ```
  Then open BunDeck normally.
- **Updates:** the launcher checks at startup, downloads in the background, and prompts **Restart to update** (applied on next launch otherwise). Details: [UPDATE_SYSTEM.md](UPDATE_SYSTEM.md).

---

## In 60 seconds

1. **Install** BunDeck from the links above.
2. **Open panel** from the status window, or visit `http://localhost:3002`.
3. **New button:** click an empty slot, pick an action (e.g. launch app), save.
4. **Press** the button — on screen, on your phone, or on a plugged-in Stream Deck.

No hardware? The browser panel is a fully virtual deck — Mini, Original/Classic, MK.2, XL, and Plus layouts are detected automatically when plugged in.

The panel is a local website: `http://localhost:3002` once installed. On your phone (same Wi-Fi), open the LAN URL shown in the status window — no login, no pairing codes.

---

## Daily use

- **Open panel:** status-window button, or `http://localhost:3002` (prod) / `:4321` (dev).
- **Phone on LAN:** use the IP shown by the launcher, e.g. `http://192.168.1.20:3002`.
- **Quit:** "Quit" in the status window (tray menu on Windows) stops daemon + window in order.
- **Physical keys:** plug in a Stream Deck and the daemon picks it up; a failed init never crashes the daemon.
- **Your data:** profiles, buttons, assets, and plugins live in the local data dir (`db.sqlite`, `assets/`, `plugins/`, `logs/`). Back it up by copying the folder.

**Architecture:** browser panel ⇄ Bun daemon (API/WS) + native Rust launcher (status/tray/updates). One API contract, one shutdown path. More: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

**Footprint:** ~100 MB idle — daemon ~46 MB + launcher ~54 MB, panel 0 (it lives in your browser). Equivalent Electron apps typically idle at 250–500 MB. Figures are measured in this repo, ranges are ecosystem-typical. More: [docs/PERFORMANCE.md](docs/PERFORMANCE.md).

**Ports & bind:** loopback (`127.0.0.1`) by default; LAN via opt-in (`BUNDECK_BIND_LAN=1`, set by the launcher). Full model: [SECURITY.md](SECURITY.md). Env reference: [docs/ENV.md](docs/ENV.md).

**Remote access:** end-to-end encrypted via `wss://relay.bundeck.app` (or self-host `relay/`), P2P when possible. The relay sees routing metadata only, never message contents. Turn it off anytime — local and LAN keep working.

**Plugins:** built-in actions work in one click from the panel library; write your own natively or externally. More: [daemon/src/plugins/README.md](daemon/src/plugins/README.md).

**CLI:** headless control and scripting via `bundeck-cli` (`start`, `status`, `stop`, `plugin`, `logs`) — same REST API as the panel.

**API:** REST under `http://localhost:3001/api/v1` (health at `GET /health`, UI config at `GET /config`) plus WebSocket `ws://localhost:3003` with the same contract (`subscribe`, `button.press`, `page.select`, live `button.pressed` / `action.*` events).

**Why no Electron, in one breath:** no embedded Chromium by design — Bun backend (~46 MB) + browser panel (0 MB) + Rust launcher. ~100 MB idle vs 250–500 MB typical. Why it matters: [features](https://bundeck.app/features) · how it's built: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## Status (beta) & what's missing

BunDeck is in **beta**: it works for daily use, but expect rough edges, changing APIs, and gaps. Concretely:

- Managed bundles for macOS/Linux instead of native installers (no `.dmg`/`.deb` yet); macOS builds are Intel-only (Apple Silicon via Rosetta 2, native arm64 planned) and aren't notarized yet (right-click → Open, one-time approval per version).
- Remote access and the internet-exposed UI tunnel are functional but young — review [SECURITY.md](SECURITY.md) before exposing anything beyond your LAN.
- Plugin ecosystem is small; external-plugin sandboxing exists but **treat external plugins as arbitrary code**.

What's next is tracked in the open: **[roadmap & issues](https://github.com/mikelgmh/BunDeck/issues)** — feature requests and bug reports are welcome there.

**No telemetry, ever.** BunDeck collects nothing: no analytics, no crash reports, no phone-home. The only network traffic is what you trigger (updater manifest/release checks, relay traffic when remote access is enabled).

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| Panel won't open on `:3002` | In dev use `:4321`; otherwise check `http://localhost:3001/health` — the daemon may not be running |
| Phone can't reach the panel | Enable LAN bind (`BUNDECK_BIND_LAN=1`, automatic via launcher) and allow port `3002` through the OS firewall on private networks |
| Antivirus quarantines a binary | Allow-list it — `bun build --compile` output trips some heuristics; the release-manifest hash confirms the file is intact |

Still stuck? [Report an issue](https://github.com/mikelgmh/BunDeck/issues) with your OS, version (`/api/v1/version`), and `bundeck-cli logs -n 50`.

Logs live alongside the data dir (`bundeck-cli logs --follow` streams them live over WebSocket).

---

## Links

- **Contributing:** [CONTRIBUTING.md](CONTRIBUTING.md) — issues and PRs welcome; please read the guide first.
- **Development:** `bun run install:all` (daemon/CLI via bun, web via npm) → `bun run dev` (daemon + Astro panel + launcher).
  Tests: `bun run test` (daemon + web, what CI runs); see [CONTRIBUTING.md](CONTRIBUTING.md) for per-package commands.
  Single version source: root `package.json`; canonical prod build is one line — `./build.sh` (details: [UPDATE_SYSTEM.md](UPDATE_SYSTEM.md)).
- **Security:** [SECURITY.md](SECURITY.md) — bind, CORS, relay privacy, and update signing.
- **Architecture:** [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — why each piece exists.
- **Updates:** [UPDATE_SYSTEM.md](UPDATE_SYSTEM.md) — launcher-owned updates with backup and rollback.
- **Remote relay:** self-host it with [relay/README.md](relay/README.md) if you prefer not to use the public relay.
- **Support:** [Issues](https://github.com/mikelgmh/BunDeck/issues) is the support channel — bugs, questions, and feature requests are welcome there.
- **Landing:** [bundeck.app](https://bundeck.app) · [features](https://bundeck.app/features) · [issues](https://github.com/mikelgmh/BunDeck/issues)
- **License:** MIT — see [LICENSE](LICENSE). Free and open-source, no account, no telemetry.
