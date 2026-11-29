# Architecture — BunDeck

Browser panel ⇄ Bun daemon (API on `3001` / WS on `3003`) + native Rust launcher (status window, tray, lifecycle, updates).

- **Daemon (`daemon/`, Bun + SQLite):** owns data, actions, plugins, hardware, API/WS. Single source of truth — closing the window never stops automation.
- **Web panel (`web/`, Astro + Vue):** control UI only, static build served from the daemon or Astro dev (`4321`). Zero resident cost (lives in your browser).
- **Launcher (`launcher/`, Rust + GPUI):** status window + tray. Only lifecycle owner in prod — no double spawn, no double icon.
- **CLI (`cli/`, Bun):** `bundeck-cli` API client + process manager. No DB access, everything via `/api/v1`.
- **Electrobun (`src/bun/`):** dev-only OS-WebView host. Out of the canonical release.

One contract (`/api/v1`), one shutdown path (`POST /api/v1/admin/shutdown`), one tray owner. Ports/bind: `daemon/src/config.ts`, security model: `SECURITY.md`.
