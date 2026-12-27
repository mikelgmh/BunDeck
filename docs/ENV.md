# Env reference — BunDeck

| Var | Effect |
|---|---|
| `PORT` / `WS_PORT` / `FRONTEND_PORT` / `HOST_PORT` | Ports (3001 / 3003 / 3002 / 3031) |
| `DEV_MODE=true` | No embedded frontend; UI on Astro `:4321` |
| `BUNDECK_DATA_DIR` | Explicit data dir |
| `BUNDECK_INSTALL_DIR` | Managed install root (updater layout) |
| `BUNDECK_BIND` / `BUNDECK_BIND_LAN=1` | `0.0.0.0` for LAN; loopback by default. Unknown values fail closed to `127.0.0.1` |
| `network.lan_enabled` (DB setting) | Persistent LAN opt-in (`1` = `0.0.0.0`, requires daemon restart). Env wins over it. Set from Settings → Remote access |
| `BUNDECK_ALLOW_ANY_BIND=1` | Opt-in to bind any other value |
| `BUNDECK_LOG_BIND=1` | Log resolved `BIND_HOST` |
| `BUNDECK_VERSION` / `BUNDECK_UPDATE_CHANNEL` | Version / channel override (`beta` default) |
| `BUNDECK_UPDATE_PUBKEY` | Update signing pubkey override |
| `BUNDECK_MANAGED=1` | Daemon skips self-management (set by launcher) |
| `BUN_PATH` / `NO_LAUNCHER=1` / `NO_BROWSER=1` | Dev host options |
| `BUNDECK_VIRTUAL_DECK=1` | Enables the dev-only Virtual Deck simulator (item 234): a fake Stream Deck + / + XL (`virtual-plus-1`) inside the daemon, driven from Settings → Hardware. Off by default; never exposed to LAN guests |

Source of truth: `daemon/src/config.ts`.
