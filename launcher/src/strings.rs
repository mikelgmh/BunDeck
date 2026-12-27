//! Launcher-visible texts in English (default) and Spanish.
//!
//! Effective language: ① `ui.language` from the daemon if the API answers →
//! ② local file next to `launcher-update.log` → ③ OS locale.
//! The `monitor`/`shortcuts` logs shown in the panel and on
//! stderr also use these keys (`log.*`): they used to be hard-coded in
//! Spanish (issue #3).

use std::sync::OnceLock;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lang {
    En,
    Es,
}

impl Lang {
    pub fn code(self) -> &'static str {
        match self {
            Lang::En => "en",
            Lang::Es => "es",
        }
    }

    /// Normalizes a tag (`es-ES`, `es_ES.UTF-8`, `EN`, …) to the
    /// supported language, or `None` if unsupported (→ English by default).
    pub fn from_code(raw: &str) -> Option<Lang> {
        let no_encoding = raw.split('.').next().unwrap_or(raw);
        let base = no_encoding
            .split(['-', '_'])
            .next()
            .unwrap_or(no_encoding)
            .trim()
            .to_lowercase();
        match base.as_str() {
            "en" => Some(Lang::En),
            "es" => Some(Lang::Es),
            _ => None,
        }
    }
}

/// Languages supported by the launcher (English is the default and fallback).
pub const SUPPORTED: &[&str] = &["en", "es"];

/// OS locale, whitelisted (unsupported → English).
pub fn detect() -> Lang {
    #[cfg(windows)]
    if let Some(code) = os_locale_code_windows() {
        if let Some(lang) = Lang::from_code(&code) {
            return lang;
        }
    }
    for key in ["LC_ALL", "LANG", "LANGUAGE"] {
        if let Ok(val) = std::env::var(key) {
            let first = val.split(':').next().unwrap_or(&val);
            if let Some(lang) = Lang::from_code(first) {
                return lang;
            }
        }
    }
    Lang::En
}

#[cfg(windows)]
fn os_locale_code_windows() -> Option<String> {
    use windows::Win32::Globalization::GetUserDefaultLocaleName;
    // LOCALE_NAME_MAX_LENGTH = 85.
    let mut buf = [0u16; 85];
    let len = unsafe { GetUserDefaultLocaleName(&mut buf) };
    if len <= 1 {
        return None;
    }
    String::from_utf16(&buf[..(len as usize - 1)]).ok()
}

fn api_port() -> u16 {
    std::env::var("PORT")
        .ok()
        .and_then(|v| v.parse::<u16>().ok())
        .unwrap_or(3001)
}

/// `ui.language` saved in the daemon (best-effort, short timeout).
fn daemon_language() -> Option<Lang> {
    let url = format!(
        "http://127.0.0.1:{}/api/v1/settings?key=ui.language",
        api_port()
    );
    let agent: ureq::Agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(std::time::Duration::from_millis(900)))
            .timeout_per_read(Some(std::time::Duration::from_millis(900)))
            .timeout_per_write(Some(std::time::Duration::from_millis(900)))
            .build(),
    );
    let mut body = agent.get(&url).call().ok()?;
    let v: serde_json::Value = body.body_mut().read_json().ok()?;
    Lang::from_code(v.get("value")?.as_str()?)
}

/// Data directory (minimal mirror of `updater::user_data_dir` so this
/// module, which also compiles into `bundeck-updater`, stays decoupled).
fn data_dir() -> std::path::PathBuf {
    if let Ok(dir) = std::env::var("BUNDECK_DATA_DIR") {
        if !dir.trim().is_empty() {
            return std::path::PathBuf::from(dir);
        }
    }
    #[cfg(windows)]
    if let Some(base) = std::env::var_os("APPDATA")
        .or_else(|| std::env::var_os("LOCALAPPDATA"))
    {
        return std::path::PathBuf::from(base).join("BunDeck").join("data");
    }
    #[cfg(not(windows))]
    if let Some(home) = std::env::var_os("HOME") {
        return std::path::PathBuf::from(home)
            .join(".local")
            .join("share")
            .join("bundeck");
    }
    std::path::PathBuf::from(".")
}

fn lang_file() -> std::path::PathBuf {
    data_dir().join("launcher-lang")
}

fn file_language() -> Option<Lang> {
    let raw = std::fs::read_to_string(lang_file()).ok()?;
    Lang::from_code(raw.trim())
}

fn persist_lang_file(lang: Lang) {
    let path = lang_file();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(path, lang.code());
}

static OVERRIDE: OnceLock<Lang> = OnceLock::new();
static RESOLVED: OnceLock<Lang> = OnceLock::new();
/// Language set at runtime from the Settings tab (wins over the resolved
/// one but not over the test `OVERRIDE`). Persisted in `launcher-lang`.
static RUNTIME: std::sync::RwLock<Option<Lang>> = std::sync::RwLock::new(None);

/// Sets the language manually (tests). No disk or network access.
pub fn set_override(lang: Lang) {
    let _ = OVERRIDE.set(lang);
}

/// Sets the language at runtime (launcher Settings tab): applies
/// immediately and persists for the next startup.
pub fn set_runtime(lang: Lang) {
    if let Ok(mut slot) = RUNTIME.write() {
        *slot = Some(lang);
    }
    persist_lang_file(lang);
}

/// Effective language, resolved once: override (tests) → runtime (settings)
/// → daemon → local file → OS.
pub fn effective() -> Lang {
    if let Some(lang) = OVERRIDE.get() {
        return *lang;
    }
    if let Some(lang) = RUNTIME.read().ok().and_then(|slot| *slot) {
        return lang;
    }
    *RESOLVED.get_or_init(|| {
        if let Some(lang) = daemon_language() {
            persist_lang_file(lang);
            return lang;
        }
        if let Some(lang) = file_language() {
            return lang;
        }
        detect()
    })
}

/// Text in the effective language (English when the key is missing).
pub fn get(key: &str) -> &'static str {
    get_in(effective(), key)
}

/// Text in an explicit language (no I/O: suitable for tests).
pub fn get_in(lang: Lang, key: &str) -> &'static str {
    match (lang, key) {
        // System tray.
        (Lang::En, "tray.open_panel") => "Open panel",
        (Lang::Es, "tray.open_panel") => "Abrir panel",
        (Lang::En, "tray.open_web") => "Open in browser",
        (Lang::Es, "tray.open_web") => "Abrir en la web",
        (Lang::En, "tray.start") => "Start daemon",
        (Lang::Es, "tray.start") => "Iniciar daemon",
        (Lang::En, "tray.stop") => "Stop daemon",
        (Lang::Es, "tray.stop") => "Detener daemon",
        (Lang::En, "tray.restart_daemon") => "Restart daemon",
        (Lang::Es, "tray.restart_daemon") => "Reiniciar daemon",
        (Lang::En, "tray.check_updates") => "Check for updates",
        (Lang::Es, "tray.check_updates") => "Buscar actualizaciones",
        (Lang::En, "tray.quit") => "Quit",
        (Lang::Es, "tray.quit") => "Salir",
        (Lang::En, "tray.virtual_deck") => "Virtual Deck",
        (Lang::Es, "tray.virtual_deck") => "Virtual Deck",
        (Lang::En, "tray.vd_show") => "Show",
        (Lang::Es, "tray.vd_show") => "Mostrar",
        (Lang::En, "tray.vd_hide") => "Hide",
        (Lang::Es, "tray.vd_hide") => "Ocultar",
        (Lang::En, "tray.vd_always_on_top") => "Always on top",
        (Lang::Es, "tray.vd_always_on_top") => "Siempre al frente",
        (Lang::En, "tray.vd_quit") => "Quit deck",
        (Lang::Es, "tray.vd_quit") => "Salir del deck",
        (Lang::En, "tray.vd_none") => "No virtual decks",
        (Lang::Es, "tray.vd_none") => "Sin Virtual Decks",
        (_, "tray.tip") => "BunDeck",
        // Update balloons (tray → update_notify).
        (Lang::En, "tray.balloon_checking_title") => "Checking for updates",
        (Lang::Es, "tray.balloon_checking_title") => "Buscando actualizaciones",
        (Lang::En, "tray.balloon_checking") => "This takes a few seconds…",
        (Lang::Es, "tray.balloon_checking") => "Esto tarda unos segundos…",
        (Lang::En, "tray.balloon_uptodate_title") => "BunDeck is up to date",
        (Lang::Es, "tray.balloon_uptodate_title") => "BunDeck está al día",
        (Lang::En, "tray.balloon_uptodate") => "You're on v{current}.",
        (Lang::Es, "tray.balloon_uptodate") => "Estás en la v{current}.",
        (Lang::En, "tray.balloon_ready_title") => "Update ready (v{version})",
        (Lang::Es, "tray.balloon_ready_title") => "Actualización lista (v{version})",
        (Lang::En, "tray.balloon_ready") => "It will apply on restart. Open the panel to apply it now.",
        (Lang::Es, "tray.balloon_ready") => "Se aplicará al reiniciar. Abre el panel para aplicarla ahora.",
        (Lang::En, "tray.balloon_check_failed_title") => "Could not check for updates",
        (Lang::Es, "tray.balloon_check_failed_title") => "No se pudo comprobar",
        (Lang::En, "tray.balloon_check_failed") => "Check your connection (see launcher-update.log).",
        (Lang::Es, "tray.balloon_check_failed") => "Revisa tu conexión (ver launcher-update.log).",
        (Lang::En, "tray.balloon_download_failed_title") => "Download failed (v{version})",
        (Lang::Es, "tray.balloon_download_failed_title") => "Descarga fallida (v{version})",
        (Lang::En, "tray.balloon_download_failed") => "It will be retried later (see launcher-update.log).",
        (Lang::Es, "tray.balloon_download_failed") => "Se reintentará más tarde (ver launcher-update.log).",
        // Service states.
        (Lang::En, "state.ok") => "online",
        (Lang::Es, "state.ok") => "en línea",
        (Lang::En, "state.starting") => "starting…",
        (Lang::Es, "state.starting") => "arrancando…",
        (Lang::En, "state.down") => "stopped",
        (Lang::Es, "state.down") => "detenido",
        (Lang::En, "state.checking") => "checking…",
        (Lang::Es, "state.checking") => "consultando…",
        // Panel.
        (Lang::En, "common.unknown") => "unknown",
        (Lang::Es, "common.unknown") => "desconocida",
        (Lang::En, "ui.subtitle") => "Control panel",
        (Lang::Es, "ui.subtitle") => "Panel de control",
        (Lang::En, "ui.window_title") => "BunDeck — Control panel",
        (Lang::Es, "ui.window_title") => "BunDeck — Panel de control",
        (Lang::En, "tab.status") => "Status",
        (Lang::Es, "tab.status") => "Estado",
        (Lang::En, "tab.log") => "Log",
        (Lang::Es, "tab.log") => "Registro",
        (Lang::En, "tab.settings") => "Settings",
        (Lang::Es, "tab.settings") => "Ajustes",
        (Lang::En, "sec.settings") => "SETTINGS",
        (Lang::Es, "sec.settings") => "AJUSTES",
        (Lang::En, "set.language") => "Language",
        (Lang::Es, "set.language") => "Idioma",
        (Lang::En, "set.language_hint") => "Interface language. Applies immediately.",
        (Lang::Es, "set.language_hint") => "Idioma de la interfaz. Se aplica al momento.",
        (Lang::En, "set.opt_en") => "English",
        (Lang::Es, "set.opt_en") => "Inglés",
        (Lang::En, "set.opt_es") => "Spanish",
        (Lang::Es, "set.opt_es") => "Español",
        (Lang::En, "set.autostart") => "Start with the system",
        (Lang::Es, "set.autostart") => "Iniciar con el sistema",
        (Lang::En, "set.autostart_hint") => "Open BunDeck when you turn on your computer.",
        (Lang::Es, "set.autostart_hint") => "Abre BunDeck al encender el ordenador.",
        (Lang::En, "set.start_minimized") => "Start minimized",
        (Lang::Es, "set.start_minimized") => "Iniciar minimizado",
        (Lang::En, "set.start_minimized_hint") => {
            "When starting automatically, keep only the tray icon (no window)."
        }
        (Lang::Es, "set.start_minimized_hint") => {
            "En el arranque automático, dejar solo el icono del tray (sin ventana)."
        }
        (Lang::En, "set.on") => "On",
        (Lang::Es, "set.on") => "Activado",
        (Lang::En, "set.off") => "Off",
        (Lang::Es, "set.off") => "Desactivado",
        (Lang::En, "set.saved") => "Setting saved.",
        (Lang::Es, "set.saved") => "Ajuste guardado.",
        (Lang::En, "set.save_failed") => "Could not save the setting.",
        (Lang::Es, "set.save_failed") => "No se pudo guardar el ajuste.",
        (Lang::En, "set.offline") => "Daemon offline: showing the locally stored value.",
        (Lang::Es, "set.offline") => "Daemon sin conexión: se muestra el valor guardado localmente.",
        (Lang::En, "sec.services") => "SERVICES",
        (Lang::Es, "sec.services") => "SERVICIOS",
        (_, "sec.daemon") => "DAEMON",
        (_, "svc.api") => "API",
        (_, "svc.ws") => "WebSocket",
        (_, "svc.frontend") => "Frontend",
        (Lang::En, "sec.updates") => "UPDATES",
        (Lang::Es, "sec.updates") => "ACTUALIZACIÓN",
        (Lang::En, "sec.open") => "OPEN",
        (Lang::Es, "sec.open") => "ABRIR",
        (Lang::En, "btn.start") => "Start",
        (Lang::Es, "btn.start") => "Iniciar",
        (Lang::En, "btn.stop") => "Stop",
        (Lang::Es, "btn.stop") => "Detener",
        (Lang::En, "btn.restart") => "Restart",
        (Lang::Es, "btn.restart") => "Reiniciar",
        (Lang::En, "btn.restart_launcher") => "Restart launcher",
        (Lang::Es, "btn.restart_launcher") => "Reiniciar launcher",
        (Lang::En, "btn.dashboard") => "Web panel",
        (Lang::Es, "btn.dashboard") => "Panel web",
        (Lang::En, "btn.hide_tray") => "Hide to tray",
        (Lang::Es, "btn.hide_tray") => "Ocultar al tray",
        (Lang::En, "btn.clear") => "Clear",
        (Lang::Es, "btn.clear") => "Limpiar",
        (Lang::En, "btn.quit") => "Quit",
        (Lang::Es, "btn.quit") => "Salir",
        (Lang::En, "btn.reopen_spotify") => "Reopen Spotify",
        (Lang::Es, "btn.reopen_spotify") => "Reabrir Spotify",
        (Lang::En, "btn.dismiss") => "Dismiss",
        (Lang::Es, "btn.dismiss") => "Descartar",
        (Lang::En, "update.installed") => "Installed {installed} · Latest {latest}",
        (Lang::Es, "update.installed") => "Instalada {installed} · Última {latest}",
        (Lang::En, "update.applied_restart") => {
            "Update applied; restart the launcher to load the changes."
        }
        (Lang::Es, "update.applied_restart") => {
            "Actualización aplicada; reinicia el launcher para cargar los cambios."
        }
        (Lang::En, "update.applying") => {
            "Applying the update; the panel will reopen when done."
        }
        (Lang::Es, "update.applying") => {
            "Aplicando la actualización; el panel volverá a abrirse al terminar."
        }
        (Lang::En, "update.downloaded") => "v{version} downloaded and verified; installing…",
        (Lang::Es, "update.downloaded") => "v{version} descargada y verificada; iniciando instalación…",
        (Lang::En, "update.downloading_bg") => "Downloading the update in the background…",
        (Lang::Es, "update.downloading_bg") => "Descargando la actualización en segundo plano…",
        (Lang::En, "update.checking_auto") => "Checking for updates automatically…",
        (Lang::Es, "update.checking_auto") => "Comprobando actualizaciones automáticamente…",
        (Lang::En, "update.new_detected") => "New version detected; automatic download in progress.",
        (Lang::Es, "update.new_detected") => "Nueva versión detectada; descarga automática en curso.",
        (Lang::En, "update.auto") => "Updates are checked automatically.",
        (Lang::Es, "update.auto") => "Las actualizaciones se buscan automáticamente.",
        (Lang::En, "update.log_section") => "LOG · POLL #{n}",
        (Lang::Es, "update.log_section") => "REGISTRO · SONDEO #{n}",
        (Lang::En, "dash.still_starting") => "Services still starting: leaving the window open.",
        (Lang::Es, "dash.still_starting") => "Servicios aún arrancando: dejo la ventana abierta.",
        (Lang::En, "panel.url") => "Panel: {url}",
        (Lang::Es, "panel.url") => "Panel: {url}",
        (Lang::En, "spotify.notice") => {
            "Spotify needs connection: the login window was opened on this computer; sign in and access will complete on its own."
        }
        (Lang::Es, "spotify.notice") => {
            "Spotify necesita conexión: se abrió la ventana de login en este equipo; inicia sesión y el acceso se completará solo."
        }
        // Single-instance dialogs (Win32).
        (Lang::En, "dlg.check_fail") => "Could not check whether BunDeck is already open:\n\n{error}",
        (Lang::Es, "dlg.check_fail") => "No se pudo comprobar si BunDeck ya está abierto:\n\n{error}",
        (Lang::En, "dlg.already_open") => "BunDeck is already open",
        (Lang::Es, "dlg.already_open") => "BunDeck ya está abierto",
        (_, "dlg.app_title") => "BunDeck",
        (Lang::En, "dlg.meta_unreadable") => {
            "BunDeck is already open, but its data could not be read. Wait a few seconds and try again."
        }
        (Lang::Es, "dlg.meta_unreadable") => {
            "Ya hay otra instancia de BunDeck abierta, pero no pude leer sus datos. Espera unos segundos e inténtalo de nuevo."
        }
        (Lang::En, "dlg.meta_stale") => {
            "BunDeck seemed open but its process no longer exists. If it persists, wait a few seconds and try again."
        }
        (Lang::Es, "dlg.meta_stale") => {
            "BunDeck parecía abierto pero su proceso ya no existe. Si persiste, espera unos segundos e inténtalo de nuevo."
        }
        (Lang::En, "dlg.not_launcher") => {
            "BunDeck is already open, but the process could not be confirmed as the panel. It will not be closed for safety; close it from the tray (Quit) and try again."
        }
        (Lang::Es, "dlg.not_launcher") => {
            "Ya hay BunDeck abierto, pero no pude confirmar que el proceso sea el panel. No lo cerraré por seguridad; ciérralo desde el tray (Salir) e inténtalo de nuevo."
        }
        (Lang::En, "dlg.replace_ask") => {
            "BunDeck is already open in {mode} mode (PID {pid}).\n\nDo you want to close it and start this instance?\nNo: cancel; the previous instance keeps running."
        }
        (Lang::Es, "dlg.replace_ask") => {
            "Ya hay BunDeck abierto en modo {mode} (PID {pid}).\n\n¿Quieres cerrarlo y arrancar esta instancia?\nNo: cancelar; la instancia anterior seguirá ejecutándose."
        }
        (Lang::En, "dlg.could_not_close") => {
            "Could not close the previous instance. BunDeck will stay open in its place."
        }
        (Lang::Es, "dlg.could_not_close") => {
            "No se pudo cerrar la instancia anterior. BunDeck seguirá abierto en su lugar."
        }
        (Lang::En, "dlg.lock_timeout") => {
            "The previous instance did not release control in time. A second copy was not started."
        }
        (Lang::Es, "dlg.lock_timeout") => {
            "La instancia anterior no liberó el control a tiempo. No se inició una segunda copia."
        }
        (Lang::En, "dlg.updating") => {
            "BunDeck is finishing an update and will reopen on its own.\n\nPlease wait a few seconds instead of opening another copy (closing it now would interrupt the update)."
        }
        (Lang::Es, "dlg.updating") => {
            "BunDeck está terminando una actualización y se reabrirá solo.\n\nEspera unos segundos en vez de abrir otra copia (cerrarlo ahora interrumpiría la actualización)."
        }
        // Server already active (prepare_existing_server).
        (Lang::En, "dlg.server_active_port") => " on :{port}",
        (Lang::Es, "dlg.server_active_port") => " en :{port}",
        (Lang::En, "dlg.server_active") => {
            "There is already an active BunDeck service{port} (v{version}, {mode}).\n\nYes: close it and start a new one.\nNo: keep it and open the panel with that server."
        }
        (Lang::Es, "dlg.server_active") => {
            "Ya hay un servicio BunDeck activo{port} (v{version}, {mode}).\n\nSí: cerrarlo y arrancar uno nuevo.\nNo: conservarlo y abrir el panel con ese servidor."
        }
        (Lang::En, "dlg.server_dev_mode") => "development (Astro on :4321)",
        (Lang::Es, "dlg.server_dev_mode") => "desarrollo (Astro en :4321)",
        (Lang::En, "dlg.server_prod_mode") => "production / BunDeck server",
        (Lang::Es, "dlg.server_prod_mode") => "producción / servidor BunDeck",
        (Lang::En, "dlg.server_keep") => {
            "The active server rejected the shutdown order. It will be kept and BunDeck will not start a duplicate copy."
        }        (Lang::Es, "dlg.server_keep") => {
            "El servidor activo no aceptó la orden de cierre. Se conservará y BunDeck no iniciará una copia duplicada."
        }
        (Lang::En, "dlg.server_still_up") => {
            "The BunDeck server is still responding. The panel will open connected to the existing server."
        }
        (Lang::Es, "dlg.server_still_up") => {
            "El servidor BunDeck sigue respondiendo. Se abrirá el panel conectado al servidor existente."
        }
        (Lang::En, "dlg.server_unavailable") => "API unavailable",
        (Lang::Es, "dlg.server_unavailable") => "API no disponible",
        (Lang::En, "dlg.dev_no_astro") => {
            "The daemon stopped, but the Astro process on :4321 could not be identified. It will not be closed; the panel remains available."
        }
        (Lang::Es, "dlg.dev_no_astro") => {
            "Se detuvo el daemon, pero no pude identificar el proceso de Astro en :4321. No lo cerraré; el panel seguirá disponible."
        }
        (Lang::En, "dlg.dev_not_bundeck") => {
            "There is a process listening on :4321, but it could not be confirmed as BunDeck/Astro. It will not be closed; the panel remains available."
        }
        (Lang::Es, "dlg.dev_not_bundeck") => {
            "Hay un proceso escuchando en :4321, pero no pude confirmar que sea BunDeck/Astro. No lo cerraré; el panel seguirá disponible."
        }
        (Lang::En, "dlg.dev_no_close") => {
            "The daemon stopped, but the development server on :4321 could not be closed. The panel remains available and will use whichever services respond."
        }
        (Lang::Es, "dlg.dev_no_close") => {
            "Se detuvo el daemon, pero no se pudo cerrar el servidor de desarrollo en :4321. El panel seguirá disponible y usará los servicios que respondan."
        }
        // Startup/poll logs (panel + stderr). Issue #3: previously hard-coded
        // in Spanish; now they follow the effective language.
        (Lang::En, "log.zombie_mismatch") => {
            "Zombie detected: the API answers v{installed} but the active one is v{expected}; restarting the correct daemon."
        }
        (Lang::Es, "log.zombie_mismatch") => {
            "Zombie detectado: la API responde v{installed} pero la activa es v{expected}; reiniciando daemon correcto."
        }
        (Lang::En, "log.daemon_online") => "Daemon already online, not spawning.",
        (Lang::Es, "log.daemon_online") => "Daemon ya en línea, no se spawnea.",
        (Lang::En, "log.starting_daemon_dev") => "Starting daemon: {bun} run {entry} (cwd {cwd})",
        (Lang::Es, "log.starting_daemon_dev") => "Arrancando daemon: {bun} run {entry} (cwd {cwd})",
        (Lang::En, "log.daemon_spawned") => "Daemon spawned (pid {pid}).",
        (Lang::Es, "log.daemon_spawned") => "Daemon spawneado (pid {pid}).",
        (Lang::En, "log.daemon_spawn_failed") => "Could not spawn the daemon with {bun}: {error}",
        (Lang::Es, "log.daemon_spawn_failed") => "No se pudo spawnear el daemon con {bun}: {error}",
        (Lang::En, "log.starting_daemon_installed") => "Starting installed daemon: {exe}",
        (Lang::Es, "log.starting_daemon_installed") => "Arrancando daemon instalado: {exe}",
        (Lang::En, "log.daemon_start_failed") => "Could not start {exe}: {error}",
        (Lang::Es, "log.daemon_start_failed") => "No se pudo arrancar {exe}: {error}",
        (Lang::En, "log.no_daemon") => {
            "No daemon in sight: neither sources (daemon/src/server.ts) nor bundeck-daemon next to the launcher."
        }
        (Lang::Es, "log.no_daemon") => {
            "Sin daemon a la vista: ni fuentes (daemon/src/server.ts) ni bundeck-daemon junto al launcher."
        }
        (Lang::En, "log.frontend_dev_online") => "Dev frontend already online (:4321), not spawning.",
        (Lang::Es, "log.frontend_dev_online") => "Frontend dev ya en línea (:4321), no se spawnea.",
        (Lang::En, "log.frontend_embedded_online") => "Embedded frontend already online, not spawning.",
        (Lang::Es, "log.frontend_embedded_online") => "Frontend embebido ya en línea, no se spawnea.",
        (Lang::En, "log.no_dev_root") => "No dev-root: the embedded frontend comes back with the daemon.",
        (Lang::Es, "log.no_dev_root") => "Sin dev-root: el frontend embebido vuelve con el daemon.",
        (Lang::En, "log.no_web_package") => "No web/package.json in dev-root: cannot start Astro.",
        (Lang::Es, "log.no_web_package") => "Sin web/package.json en el dev-root: no se puede arrancar Astro.",
        (Lang::En, "log.starting_frontend_dev") => "Starting dev frontend: {bun} run dev:web (cwd {cwd})",
        (Lang::Es, "log.starting_frontend_dev") => "Arrancando frontend dev: {bun} run dev:web (cwd {cwd})",
        (Lang::En, "log.frontend_dev_spawned") => "Dev frontend spawned (pid {pid}).",
        (Lang::Es, "log.frontend_dev_spawned") => "Frontend dev spawneado (pid {pid}).",
        (Lang::En, "log.frontend_dev_spawn_failed") => "Could not spawn the dev frontend with {bun}: {error}",
        (Lang::Es, "log.frontend_dev_spawn_failed") => "No se pudo spawnear el frontend dev con {bun}: {error}",
        (Lang::En, "log.shortcuts_unsupported") => {
            "[shortcuts] global shortcuts not supported on this OS; in-app web shortcuts still work while the window is focused."
        }
        (Lang::Es, "log.shortcuts_unsupported") => {
            "[shortcuts] atajos globales no soportados en este SO; los atajos in-app de la web siguen funcionando con la ventana enfocada."
        }
        (Lang::En, "log.shortcut_hotkey_window_failed") => "[shortcuts] could not create the hotkey window",
        (Lang::Es, "log.shortcut_hotkey_window_failed") => "[shortcuts] no se pudo crear la ventana de hotkeys",
        (Lang::En, "log.shortcut_register_failed") => "[shortcuts] could not register {id} (in use by another app?)",
        (Lang::Es, "log.shortcut_register_failed") => "[shortcuts] no se pudo registrar {id} (¿en uso por otra app?)",
        (Lang::En, "log.shortcut_trigger_rejected") => "[shortcuts] the daemon rejected the trigger for {id}",
        (Lang::Es, "log.shortcut_trigger_rejected") => "[shortcuts] el daemon no aceptó el trigger de {id}",
        (Lang::En, "log.capture_unsupported") => {
            "[capture] global hotkey capture not supported on this OS; the web falls back to its in-page recorder."
        }
        (Lang::Es, "log.capture_unsupported") => {
            "[capture] captura global de atajos no soportada en este SO; la web usa su grabador local."
        }
        (Lang::En, "log.capture_ws_error") => "[capture] daemon WS error: {error}",
        (Lang::Es, "log.capture_ws_error") => "[capture] error de WS con el daemon: {error}",
        (Lang::En, "log.capture_done") => "[capture] captured {combo} (session {session})",
        (Lang::Es, "log.capture_done") => "[capture] capturado {combo} (sesión {session})",
        (Lang::En, "log.capture_finished") => "[capture] session {session} finished: {status}",
        (Lang::Es, "log.capture_finished") => "[capture] sesión {session} terminada: {status}",
        (Lang::En, "log.capture_post_failed") => "[capture] could not report session {session} to the daemon",
        (Lang::Es, "log.capture_post_failed") => "[capture] no se pudo devolver la sesión {session} al daemon",
        (Lang::En, "log.stale_binary") => {
            "binary on disk does not match active.json — reinstall (running v{installed}, active v{expected})"
        }
        (Lang::Es, "log.stale_binary") => {
            "el binario en disco no corresponde a active.json — reinstalar (en uso v{installed}, activa v{expected})"
        }
        (Lang::En, "log.stale_status") => {
            "ghost version: {msg} — not opening the panel against an old daemon. Reinstall BunDeck."
        }
        (Lang::Es, "log.stale_status") => {
            "versión fantasma: {msg} — no se abre el panel contra un daemon viejo. Reinstala BunDeck."
        }
        _ => "",
    }
}

/// Template with `{name}` placeholders replaced by key/value pairs.
pub fn format_in(lang: Lang, key: &str, args: &[(&str, &str)]) -> String {
    let mut out = get_in(lang, key).to_string();
    for (name, value) in args {
        out = out.replace(&format!("{{{name}}}"), value);
    }
    out
}

/// `format_in` with the effective language.
pub fn format(key: &str, args: &[(&str, &str)]) -> String {
    format_in(effective(), key, args)
}

/// Localized text as NUL-terminated UTF-16 for Win32 (no `w!`).
#[cfg(windows)]
pub fn wide(key: &str) -> Vec<u16> {
    get(key).encode_utf16().chain([0]).collect()
}

/// Localized template as NUL-terminated UTF-16 for Win32.
#[cfg(windows)]
pub fn wide_format(key: &str, args: &[(&str, &str)]) -> Vec<u16> {
    format(key, args).encode_utf16().chain([0]).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Key parity: every key exists in both languages with no
    /// untranslated gaps (empty = needs translating).
    #[test]
    fn key_parity_across_languages() {
        let keys = [
            "tray.open_panel",
            "tray.open_web",
            "tray.start",
            "tray.stop",
            "tray.restart_daemon",
            "tray.check_updates",
            "tray.quit",
            "tray.virtual_deck",
            "tray.vd_show",
            "tray.vd_hide",
            "tray.vd_always_on_top",
            "tray.vd_quit",
            "tray.vd_none",
            "tray.tip",
            "tray.balloon_checking_title",
            "tray.balloon_checking",
            "tray.balloon_uptodate_title",
            "tray.balloon_uptodate",
            "tray.balloon_ready_title",
            "tray.balloon_ready",
            "tray.balloon_check_failed_title",
            "tray.balloon_check_failed",
            "tray.balloon_download_failed_title",
            "tray.balloon_download_failed",
            "state.ok",
            "state.starting",
            "state.down",
            "state.checking",
            "common.unknown",
            "ui.subtitle",
            "ui.window_title",
            "tab.status",
            "tab.log",
            "tab.settings",
            "sec.settings",
            "set.language",
            "set.language_hint",
            "set.opt_en",
            "set.opt_es",
            "set.autostart",
            "set.autostart_hint",
            "set.start_minimized",
            "set.start_minimized_hint",
            "set.on",
            "set.off",
            "set.saved",
            "set.save_failed",
            "set.offline",
            "sec.services",
            "sec.daemon",
            "svc.api",
            "svc.ws",
            "svc.frontend",
            "sec.updates",
            "sec.open",
            "btn.start",
            "btn.stop",
            "btn.restart",
            "btn.restart_launcher",
            "btn.dashboard",
            "btn.hide_tray",
            "btn.clear",
            "btn.quit",
            "btn.reopen_spotify",
            "btn.dismiss",
            "update.installed",
            "update.applied_restart",
            "update.applying",
            "update.downloaded",
            "update.downloading_bg",
            "update.checking_auto",
            "update.new_detected",
            "update.auto",
            "update.log_section",
            "dash.still_starting",
            "panel.url",
            "spotify.notice",
            "dlg.check_fail",
            "dlg.already_open",
            "dlg.app_title",
            "dlg.meta_unreadable",
            "dlg.meta_stale",
            "dlg.not_launcher",
            "dlg.replace_ask",
            "dlg.could_not_close",
            "dlg.lock_timeout",
            "dlg.updating",
            "dlg.server_active_port",
            "dlg.server_active",
            "dlg.server_dev_mode",
            "dlg.server_prod_mode",
            "dlg.server_keep",
            "dlg.server_still_up",
            "dlg.server_unavailable",
            "dlg.dev_no_astro",
            "dlg.dev_not_bundeck",
            "dlg.dev_no_close",
            "log.zombie_mismatch",
            "log.daemon_online",
            "log.starting_daemon_dev",
            "log.daemon_spawned",
            "log.daemon_spawn_failed",
            "log.starting_daemon_installed",
            "log.daemon_start_failed",
            "log.no_daemon",
            "log.frontend_dev_online",
            "log.frontend_embedded_online",
            "log.no_dev_root",
            "log.no_web_package",
            "log.starting_frontend_dev",
            "log.frontend_dev_spawned",
            "log.frontend_dev_spawn_failed",
            "log.shortcuts_unsupported",
            "log.shortcut_hotkey_window_failed",
            "log.shortcut_register_failed",
            "log.shortcut_trigger_rejected",
            "log.capture_unsupported",
            "log.capture_ws_error",
            "log.capture_done",
            "log.capture_finished",
            "log.capture_post_failed",
            "log.stale_binary",
            "log.stale_status",
        ];
        for key in keys {
            let en = get_in(Lang::En, key);
            let es = get_in(Lang::Es, key);
            assert!(!en.is_empty(), "missing EN for {key}");
            assert!(!es.is_empty(), "missing ES for {key}");
        }
        // Unknown key → empty in both (caller falls back to English).
        assert_eq!(get_in(Lang::En, "nope.missing"), "");
        assert_eq!(get_in(Lang::Es, "nope.missing"), "");
    }

    /// Detection whitelist: supported languages are used, the rest fall back to English.
    #[test]
    fn lang_from_code_whitelist() {
        assert_eq!(Lang::from_code("en"), Some(Lang::En));
        assert_eq!(Lang::from_code("es"), Some(Lang::Es));
        assert_eq!(Lang::from_code("es-ES"), Some(Lang::Es));
        assert_eq!(Lang::from_code("es_ES.UTF-8"), Some(Lang::Es));
        assert_eq!(Lang::from_code("EN"), Some(Lang::En));
        assert_eq!(Lang::from_code("fr"), None);
        assert_eq!(Lang::from_code("de-DE"), None);
        assert_eq!(Lang::from_code(""), None);
        // detect() never returns a language outside the whitelist.
        assert!(SUPPORTED.contains(&detect().code()));
    }

    #[test]
    fn format_replaces_placeholders() {
        let s = format_in(Lang::En, "update.installed", &[("installed", "v1"), ("latest", "v2")]);
        assert_eq!(s, "Installed v1 · Latest v2");
        let s = format_in(
            Lang::Es,
            "dlg.replace_ask",
            &[("mode", "prod"), ("pid", "123")],
        );
        assert!(s.contains("modo prod (PID 123)"));
    }
}
