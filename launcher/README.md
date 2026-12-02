# BunDeck Launcher (Rust, tray ligero headless)

Sin ventana propia: asegura el daemon, expone el icono de bandeja (Windows),
aplica el autostart del SO según los settings del daemon, registra hotkeys
globales, abre el login de Spotify bajo demanda y gestiona el auto-update.
El panel visual vive en la web (`SettingsDialog` → Acerca de →
`SystemUpdateDialog`, endpoints `GET/POST /api/v1/update/*` del daemon).

Arranque manual: abre el panel web en el navegador y queda en tray.
Arranque minimizado (`--minimized`, lo registra el autostart cuando
`system.start_minimized` está activo): solo tray, sin navegador ni diálogos.

El icono de bandeja (system tray, solo Windows, ver `src/tray.rs`) es
propiedad del launcher, no del host Electrobun: al hacer clic abre el panel
en el navegador. El menú ofrece Abrir en la web, Iniciar / Detener /
Reiniciar daemon, Buscar actualizaciones y Salir (cierra el launcher; el
daemon sigue en marcha y se detiene con Detener).

## Panel de control (era XAMPP, ahora web)

Antes había pestañas GPUI (Estado + Registro + Ajustes). Ahora el panel vive en la web:

- **Estado / Registro**: `DiagnosticsPane.vue` (Ajustes → Registros).
- **Ajustes** (idioma, autostart, iniciar minimizado): siguen en la web
  (`SettingsDialog` → General); la web guarda `system.autostart` /
  `system.start_minimized` en el daemon y este launcher los aplica al SO.

- **Actualización**: `SystemUpdateDialog.vue` (Ajustes → Acerca de → Actualizaciones).
  Muestra versión en uso / instalada / última, barra de descarga, log del
  actualizador y botón de aplicar (habla con `GET/POST /api/v1/update/*`).

## Actualización gestionada (este launcher es el dueño)

El updater canónico es el launcher (`src/updater.rs` + `src/updater_bin.rs`),
no Electrobun (dev-only). Layout: `versions/<ver>/` (daemon, CLI, launcher,
updater, `web-dist/`) + `active.json`; backups de DB en `backups/`.
Cada release publica `bundeck-v<ver>-<target>.zip` y
`bundeck-update-manifest.json` (sha256 + firma ed25519; ver
`scripts/build-update-manifest.mjs` y `scripts/gen-update-keys.mjs`).
Instalaciones planas legacy se migran solas al primer update.

## Host Electrobun: API de control (solo dev)

`src/bun/launcher-server.ts` sirve solo en `127.0.0.1:3031`
(`HOST_PORT` para cambiarlo):

- `POST /__launcher/open-window` → abre la BrowserWindow del dashboard
- `GET  /__launcher/update-check` → `{ updateAvailable, version? }` (legacy)
- `POST /__launcher/update-apply` → `{ ok }` (legacy)

## Flujos que la muestran

| Flujo | Cómo salta |
|---|---|
| Instalado (Menú inicio / escritorio) | El acceso directo apunta a `bundeck-launcher.exe` (installer.iss) |
| `./dev.sh dev` | Lanza `launcher/target/{release,debug}` si existe (salta navegador auto) |
| `bun run dev` | `dev:launcher:open` → `scripts/open-launcher.ts` (respeta `CI` y `NO_LAUNCHER=1`) |
| `electrobun dev` / app Electrobun | El host (`src/bun/index.ts`) la spawnea y omite su BrowserWindow |

Si el binario no existe, cada flujo cae a su comportamiento anterior
(navegador / ventana Electrobun) sin romperse.

## Requisitos

- Rust estable (https://rustup.rs) + toolchain MSVC y Windows SDK en Windows.
- En dev: `bun` en PATH (el launcher spawnea `bun run daemon/src/server.ts`
  si la API no responde, espejo de `spawnDaemon()` en `src/bun/index.ts`).
- Instalado: `bundeck-daemon(.exe)` en `versions/<activa>/` (gestionado)
  o junto al launcher (legacy plano, se migra solo al primer update).
- Actualizaciones: el launcher comprueba el manifiesto cada 6 h (o a petición),
  descarga el bundle con progreso, verifica sha256+firma y lo deja staged en
  `versions/<ver>/`. NUNCA auto-aplica: se instala al próximo arranque del
  launcher o cuando el usuario lo fuerza (web → Actualizaciones → Reiniciar
  para actualizar, o `POST /api/v1/update/apply`). El apply lleva backup de
  DB + health-check + rollback. Sin internet, Buscar informa y sugiere descarga manual.

## Uso

```bash
cd launcher
cargo run --bin bundeck-launcher
cargo test   # updater: versiones, manifiesto, layout
```

Variables respetadas: `PORT` (API, defecto 3001), `WS_PORT` (defecto 3003),
`FRONTEND_PORT` (defecto 3002), `DEV_MODE=true` (prueba `:4321` primero),
`BUN_PATH` (bun alternativo).

## Notas de diseño

- `src/theme.rs` es un espejo **manual** de los tokens `--ld-*` de
  `web/src/styles/global.css`. Si cambias el front, actualízalo a mano.
- `src/monitor.rs` no habla con Electrobun: sondea HTTP/TCP en localhost,
  así funciona con daemon standalone, `dev.sh` o Electrobun.
- La ventana es solo estado + accesos (Abrir panel / Reintentar / Salir).
  No reemplaza `src/bun/index.ts` (tray, menú, updater) en esta fase.

## Build release

```bash
cd launcher
cargo build --release
# -> target/release/bundeck-launcher(.exe)
```
