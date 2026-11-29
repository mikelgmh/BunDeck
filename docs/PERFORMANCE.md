# Performance — BunDeck

Measured in this repo on a 64-bit desktop OS at idle (RSS):

| Component | Idle RAM | Notes |
|---|---|---|
| Daemon `bundeck-daemon` | ~46 MB | Compiled, SQLite + natives loaded |
| Launcher (release) | ~54 MB | With window, 2 s polling |
| Panel `web/dist` | 0 + ~1.3 MB disk | Lives in your browser |

**Prod total ~100 MB idle.** Typical equivalent Electron app: 250–500 MB (per-app Chromium + renderer per window). BunDeck splits: always-on cheap backend (Bun), on-demand UI (browser), minimal native control (Rust).

To reproduce: idle 1 min with same `BUNDECK_DATA_DIR`, compare via `Get-Process` (PowerShell) or `ps -o pid,rss,comm -p <pid>` (macOS/Linux).
