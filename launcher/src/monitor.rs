//! Sondeo del daemon: misma fuente de verdad que el front y el host.
//! - API:    GET http://localhost:<API_PORT>/health  (daemon/src/server.ts)
//! - Config: GET http://localhost:<API_PORT>/config  -> { wsPort, apiPort, frontendPort }
//! - WS:     TCP connect a 127.0.0.1:<WS_PORT> (Bun.serve en daemon/src/ws.ts)
//! - Front:  HEAD http://localhost:<FRONT_PORT>/  (o :4321 en dev con Astro)
//!
//! Puertos por defecto (daemon/src/config.ts): API 3001, WS 3003, Frontend 3002.

use std::net::{SocketAddr, TcpStream};
use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};

/// Mientras el apply del update está activo, el hilo monitor no debe spawnear
/// daemons por su cuenta: competiría con el cambio de `active.json`
/// (carrera viejo/nuevo). Lo activa `finish_apply`, lo libera el propio apply.
pub static UPDATE_IN_PROGRESS: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    Ok,
    Starting,
    Down,
}

impl State {
    pub fn label(self) -> &'static str {
        match self {
            State::Ok => crate::strings::get("state.ok"),
            State::Starting => crate::strings::get("state.starting"),
            State::Down => crate::strings::get("state.down"),
        }
    }
}

#[derive(Debug, Clone)]
pub struct ServiceSnapshot {
    pub state: State,
    pub detail: String,
}

#[derive(Debug, Clone)]
pub struct Snapshot {
    pub api: ServiceSnapshot,
    pub ws: ServiceSnapshot,
    pub frontend: ServiceSnapshot,
    pub dashboard_url: String,
}

impl Snapshot {
    /// Estado inmediato sin I/O para pintar la ventana mientras se sondea
    /// el daemon en segundo plano.
    pub fn initial() -> Self {
        let checking = crate::strings::get("state.checking").to_string();
        Self {
            api: ServiceSnapshot {
                state: State::Starting,
                detail: checking.clone(),
            },
            ws: ServiceSnapshot {
                state: State::Starting,
                detail: checking.clone(),
            },
            frontend: ServiceSnapshot {
                state: State::Starting,
                detail: checking,
            },
            dashboard_url: format!("http://localhost:{}", frontend_port()),
        }
    }
}

fn env_port(name: &str, fallback: u16) -> u16 {
    std::env::var(name)
        .ok()
        .and_then(|v| v.parse::<u16>().ok())
        .unwrap_or(fallback)
}

pub fn api_port() -> u16 {
    env_port("PORT", 3001)
}
pub fn ws_port() -> u16 {
    env_port("WS_PORT", 3003)
}
pub fn frontend_port() -> u16 {
    env_port("FRONTEND_PORT", 3002)
}

fn http_ok_with_agent(agent: &ureq::Agent, url: &str) -> Option<String> {
    match agent.get(url).call() {
        Ok(mut res) => res.body_mut().read_to_string().ok(),
        Err(_) => None,
    }
}

fn check_api(port: u16) -> ServiceSnapshot {
    let url = format!("http://127.0.0.1:{port}/health");
    let agent: ureq::Agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(900)))
            .timeout_per_read(Some(Duration::from_millis(900)))
            .timeout_per_write(Some(Duration::from_millis(900)))
            .build(),
    );
    check_api_with_agent(port, &url, &agent)
}

fn check_api_with_agent(port: u16, url: &str, agent: &ureq::Agent) -> ServiceSnapshot {
    match http_ok_with_agent(agent, url) {
        // El título ya no lleva el puerto; aquí tampoco: solo ":puerto".
        // (La versión se muestra en la sección ACTUALIZACIÓN.)
        Some(_) => ServiceSnapshot {
            state: State::Ok,
            detail: format!(":{port}"),
        },
        None => ServiceSnapshot {
            state: State::Down,
            detail: format!(":{port}"),
        },
    }
}

fn check_ws(port: u16) -> ServiceSnapshot {
    let addr: SocketAddr = format!("127.0.0.1:{port}").parse().unwrap();
    match TcpStream::connect_timeout(&addr, Duration::from_millis(600)) {
        Ok(_) => ServiceSnapshot {
            state: State::Ok,
            detail: format!(":{port}"),
        },
        Err(_) => ServiceSnapshot {
            state: State::Down,
            detail: format!(":{port}"),
        },
    }
}

/// Comprueba el frontend. Devuelve el estado y si sirve Astro en :4321
/// (para que el panel apunte ahí en vez de al puerto embebido).
fn check_frontend(port: u16) -> (ServiceSnapshot, bool) {
    // Astro sirve :4321 en dev; en prod el daemon sirve :FRONTEND_PORT.
    // Se prueban ambos siempre (auto-detección): el launcher abierto vía
    // `bun run dev` puede no heredar DEV_MODE=true y si no, ignoraría
    // a Astro aunque esté en línea.
    let mut candidates = vec![port];
    if port != 4321 {
        candidates.insert(0, 4321);
    }
    let agent: ureq::Agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(800)))
            .timeout_per_read(Some(Duration::from_millis(800)))
            .timeout_per_write(Some(Duration::from_millis(800)))
            .build(),
    );
    for p in candidates {
        let url = format!("http://127.0.0.1:{p}/");
        if agent.head(&url).call().is_ok() || agent.get(&url).call().is_ok() {
            return (
                ServiceSnapshot {
                    state: State::Ok,
                    detail: format!(":{p}"),
                },
                p == 4321,
            );
        }
    }
    (
        ServiceSnapshot {
            state: State::Down,
            detail: format!(":{port}"),
        },
        false,
    )
}

/// Un sondeo completo. Barato (<3s peor caso) para llamar cada 2s desde la UI.
///
/// `expect_running` distingue "arrancando" de "detenido": solo cuando la UI
/// espera el daemon en marcha (tras Iniciar/Reiniciar o un arranque recién
/// spawneado) los servicios caídos se muestran como `Starting`. Tras una
/// parada voluntaria (`expect_running = false`) todo lo caído es `Down`.
pub fn snapshot(expect_running: bool) -> Snapshot {
    let api = api_port();
    let ws = ws_port();
    let front = frontend_port();

    let mut api_snap = check_api(api);
    // Sin expectativa de arranque, lo caído es caído (no "arrancando").
    // Con ella, el boot a medias (~10s) se muestra en ámbar, no en rojo.
    if expect_running && api_snap.state == State::Down {
        api_snap.state = State::Starting;
    }
    let mut ws_snap = check_ws(ws);
    let (mut front_snap, front_is_astro) = check_frontend(front);
    if expect_running {
        if ws_snap.state == State::Down {
            ws_snap.state = State::Starting;
        }
        if front_snap.state == State::Down {
            front_snap.state = State::Starting;
        }
    }

    let dashboard_url = if front_is_astro {
        "http://localhost:4321".to_string()
    } else {
        format!("http://localhost:{front}")
    };

    Snapshot {
        api: api_snap,
        ws: ws_snap,
        frontend: front_snap,
        dashboard_url,
    }
}

/// No se usa: el estado "arrancando" lo decide la UI (`expect_running` en
/// `snapshot`), no una heurística de proceso. Se eliminó el stub
/// `daemon_process_alive()` (siempre-true) que pintaba "arrancando" también
/// tras una parada voluntaria.

/// Sin consola en Windows salvo en dev: con `CREATE_NO_WINDOW` el hijo
/// (bun o el daemon compilado) no abre ninguna terminal. En dev
/// (`DEV_MODE=true`) se conserva para ver los logs.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[cfg(windows)]
fn hide_console(cmd: &mut std::process::Command) {
    if std::env::var("DEV_MODE").as_deref() != Ok("true") {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
}

/// Intenta arrancar el daemon.
/// DUEÑO DEL CICLO DE VIDA: en instalado/producción este launcher es el
/// único que spawnea el daemon (el host Electrobun no spawnea en prod: ver
/// shouldHostManageDaemon en `src/bun/index.ts`). Marca al hijo con
/// BUNDECK_MANAGED=1 para que nadie lo duplique (el icono de bandeja
/// lo pone este launcher: `tray.rs`; el daemon no tiene tray propio).
/// Orden: 1) dev (`bun run daemon/src/server.ts`, espejo de `spawnDaemon()`
/// en `src/bun/index.ts`; SOLO con DEV_MODE=true o exe de dev bajo
/// `<repo>/launcher/target`: en producción un cwd heredado del repo no
/// debe colar el daemon de desarrollo); 2) instalado (`bundeck-daemon(.exe)` junto al
/// launcher, como lo deja installer.iss en {app}).
/// No bloquea: devuelve inmediatamente tras lanzar el hijo detached.
/// Devuelve líneas de registro para la UI y si se intentó un arranque
/// (para que la UI marque "arrancando" en vez de "detenido" durante el boot).
/// Versión que DEBERÍA estar en línea según `active.json` (con recovery ante
/// fichero corrupto). None = instalación legacy sin layout gestionado: no se
/// puede juzgar mismatch (cualquier daemon vale).
pub fn expected_daemon_version() -> Option<String> {
    let root = super::updater::install_root();
    super::updater::active_version_or_recover(&root)
        .or_else(|| super::updater::active_version(&root))
}

/// Decisión pura (testeable): ¿hay que reiniciar el daemon porque la API
/// responde una versión distinta de la esperada (zombie viejo/ajeno ocupando
/// los puertos)? `installed=None` = API caída o sin versión: no es mismatch,
/// es arranque normal.
pub fn daemon_needs_respawn_for_mismatch(
    expected: Option<&str>,
    installed: Option<&str>,
) -> bool {
    match (expected, installed) {
        (Some(exp), Some(inst)) => exp != inst,
        _ => false,
    }
}

/// Tope de respawns silenciosos ante un mismatch que NO se resuelve (el exe
/// en disco no es el de `active.json`: p. ej. el instalador no pudo
/// reemplazarlo). Sin tope, el watchdog respawnea el MISMO exe viejo en bucle
/// cada 5s sin decir nada (el "1.33 instalada muestra 1.30" eterno).
pub const MAX_MISMATCH_RESPAWNS: u32 = 3;

/// Decisión pura (testeable): ¿se permite otro respawn con esta racha?
/// `streak` = respawns ya intentados sin que el mismatch se resolviera.
pub fn mismatch_respawn_allowed(streak: u32) -> bool {
    streak < MAX_MISMATCH_RESPAWNS
}

/// Mensaje al agotar los respawns (va a `launcher-update.log`): literal
/// de diagnóstico más current/active. Localizado (issue #3); los tests
/// solo exigen las versiones, no el idioma.
pub fn stale_binary_message(expected: &str, installed: &str) -> String {
    crate::strings::format(
        "log.stale_binary",
        &[("installed", installed), ("expected", expected)],
    )
}

/// Fail-loud: ¿sigue el gate de mismatch activo con esta racha?
/// Tras `MAX_MISMATCH_RESPAWNS` sin converger, respawnear más es inútil
/// (el exe en disco no es el de `active.json`): el launcher debe negarse
/// a servir la API rancia en vez de insistir en silencio.
pub fn stale_gate_active(streak: u32) -> bool {
    !mismatch_respawn_allowed(streak)
}

/// Fail-loud puro: ¿se puede abrir el panel con estas versiones?
/// Solo con API convergente (o sin activa que juzgar en legacy): NUNCA se
/// muestra UI "conectada" contra un daemon viejo. El llamador registra el
/// motivo en `launcher-update.log` y lo expone en `update-status.json`.
pub fn dashboard_open_allowed(expected: Option<&str>, installed: Option<&str>) -> bool {
    !daemon_needs_respawn_for_mismatch(expected, installed)
}

/// Error para `update-status.json` cuando el gate fail-loud está activo:
/// el front (`/api/v1/update/status` → `download.error`) lo muestra en vez
/// de declarar éxito silencioso contra un daemon viejo. Localizado.
pub fn stale_status_error(expected: &str, installed: &str) -> String {
    let msg = stale_binary_message(expected, installed);
    crate::strings::format("log.stale_status", &[("msg", &msg)])
}

/// Espera a que API + frontend embebido respondan Ok (para no abrir el
/// navegador a ciegas contra un zombie o un daemon a medio arrancar).
/// Devuelve true si quedó listo antes del timeout.
pub fn wait_for_dashboard_ready(timeout_secs: u64) -> bool {
    let deadline = Instant::now() + Duration::from_secs(timeout_secs);
    while Instant::now() < deadline {
        let api_ok = check_api(api_port()).state == State::Ok;
        let front_ok = check_managed_frontend(frontend_port()).state == State::Ok;
        if api_ok && front_ok {
            return true;
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    check_api(api_port()).state == State::Ok
        && check_managed_frontend(frontend_port()).state == State::Ok
}

/// Decisión pura (testeable): ¿se puede abrir el panel ya?
/// Solo con API Ok (+ frontend embebido Ok, salvo dev donde vale Astro).
pub fn dashboard_ready_to_open(api_ok: bool, frontend_ok: bool, dev_mode: bool) -> bool {
    if dev_mode {
        api_ok && frontend_ok
    } else {
        api_ok && frontend_ok
    }
}

pub fn ensure_daemon_spawned() -> (Vec<String>, bool) {
    let mut log = Vec::new();
    if check_api(api_port()).state == State::Ok {
        // Anti-zombie: la API responde, pero ¿es la versión correcta? Un daemon
        // viejo (tras desinstalar 1.30 e instalar 1.31) o ajeno (dev en los
        // mismos puertos) responde /health igual. Si la versión no coincide
        // con active.json, se apaga y se respawnea el correcto AQUÍ (sin
        // esperar al update-check diferido ni a tener red).
        let expected = expected_daemon_version();
        let installed = installed_version();
        if daemon_needs_respawn_for_mismatch(expected.as_deref(), installed.as_deref()) {
            log.push(crate::strings::format(
                "log.zombie_mismatch",
                &[
                    ("installed", installed.as_deref().unwrap_or("?")),
                    ("expected", expected.as_deref().unwrap_or("?")),
                ],
            ));
            let _ = shutdown_daemon();
            wait_for_api_down();
        } else {
            log.push(crate::strings::get("log.daemon_online").to_string());
            return (log, false);
        }
    }
    // OJO: el launcher instalado/gestionado NUNCA spawnea `bun run
    // server.ts`. Un cwd heredado del repo (terminal, helper del updater
    // que hereda cwd) hacía arrancar el daemon de desarrollo, que reporta
    // la versión del repo en vez de la instalada y metía al updater en un
    // bucle aplicar -> reiniciar -> aplicar (el panel se abría y se cerraba
    // solo sin quedarse en el tray). La vía dev exige DEV_MODE=true o un
    // exe de dev (bajo <repo>/launcher/target/...); en producción solo
    // vale el daemon instalado de `versions/<activa>/`.
    if let Some(root) = find_dev_root() {
        let entry = root.join("daemon").join("src").join("server.ts");
        if entry.exists() {
            let bun = host_bun();
            log.push(crate::strings::format(
                "log.starting_daemon_dev",
                &[
                    ("bun", &bun),
                    ("entry", &entry.display().to_string()),
                    ("cwd", &root.display().to_string()),
                ],
            ));
            let mut cmd = std::process::Command::new(&bun);
            cmd.arg("run")
                .arg(&entry)
                .current_dir(&root)
                .env("DEV_MODE", std::env::var("DEV_MODE").unwrap_or("false".into()))
                // Gestionado por el launcher: sin supervisión ajena.
                .env("BUNDECK_MANAGED", "1")
                // El panel lo abre el launcher ("Panel web"); el daemon no
                // debe abrir pestañas solo (y menos una por cada apply).
                .env("BUNDECK_NO_AUTO_OPEN", "1")
                // Sin BUNDECK_BIND_LAN forzado: se hereda el env (dev.sh pone 1
                // en dev para QR/LAN) y en instalado manda el setting
                // `network.lan_enabled` que lee el daemon (loopback por defecto
                // para no disparar el firewall sin necesidad).
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null());
            #[cfg(windows)]
            hide_console(&mut cmd);
            match cmd.spawn()
            {
                Ok(child) => {
                    log.push(crate::strings::format(
                        "log.daemon_spawned",
                        &[("pid", &child.id().to_string())],
                    ));
                    return (log, true);
                }
                Err(e) => {
                    log.push(crate::strings::format(
                        "log.daemon_spawn_failed",
                        &[("bun", &bun), ("error", &e.to_string())],
                    ));
                    return (log, false);
                }
            }
        }
    }
    if let Some(exe) = {
        // Auto-repara el shim estable `{app}\bundeck-daemon(.exe)` para que el
        // firewall vea siempre la misma ruta (la regla sobrevive a updates).
        // En este punto el stack está caído (o nunca levantó), así que la
        // copia no colisiona con un exe bloqueado.
        let root = super::updater::install_root();
        let _ = super::updater::ensure_stable_daemon_synced(&root);
        find_installed_daemon()
    } {
        log.push(crate::strings::format(
            "log.starting_daemon_installed",
            &[("exe", &exe.display().to_string())],
        ));
        let mut cmd = std::process::Command::new(&exe);
        cmd.stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            // Gestionado por el launcher: sin supervisión ajena.
            .env("BUNDECK_MANAGED", "1")
            // Sin auto-open del daemon (lo abre el launcher a petición).
            .env("BUNDECK_NO_AUTO_OPEN", "1");
        // Sin BUNDECK_BIND_LAN forzado: loopback por defecto (no dispara el
        // firewall). Si el usuario activó "Red local" (`network.lan_enabled=1`
        // en la DB), el daemon bindea 0.0.0.0 él solo; un BUNDECK_BIND_LAN=1
        // explícito en el env (dev.sh / override manual) sigue mandando por
        // herencia.
        // Antes de spawnear, auto-repara el shim estable
        // `{app}\bundeck-daemon(.exe)` para que el firewall vea siempre la
        // misma ruta (la regla sobrevive a los updates).
        #[cfg(windows)]
        hide_console(&mut cmd);
        match cmd.spawn()
        {
            Ok(child) => {
                log.push(crate::strings::format(
                    "log.daemon_spawned",
                    &[("pid", &child.id().to_string())],
                ));
                return (log, true);
            }
            Err(e) => {
                log.push(crate::strings::format(
                    "log.daemon_start_failed",
                    &[("exe", &exe.display().to_string()), ("error", &e.to_string())],
                ));
                return (log, false);
            }
        }
    }
    log.push(crate::strings::get("log.no_daemon").to_string());
    (log, false)
}

/// Arranca el frontend dev (Astro en :4321).
/// Solo con dev-root (DEV_MODE=true o exe bajo target): en instalado sin
/// dev-root solo se explica que el embebido vuelve con el daemon.
/// No bloquea: devuelve inmediatamente tras lanzar el hijo detached.
pub fn ensure_frontend_dev_spawned() -> (Vec<String>, bool) {
    let mut log = Vec::new();
    let (snap, is_astro) = check_frontend(frontend_port());
    if snap.state == State::Ok {
        if is_astro {
            log.push(crate::strings::get("log.frontend_dev_online").to_string());
        } else {
            log.push(crate::strings::get("log.frontend_embedded_online").to_string());
        }
        return (log, false);
    }
    let Some(root) = find_dev_root() else {
        log.push(crate::strings::get("log.no_dev_root").to_string());
        return (log, false);
    };
    if !root.join("web").join("package.json").exists() {
        log.push(crate::strings::get("log.no_web_package").to_string());
        return (log, false);
    }
    let bun = host_bun();
    log.push(crate::strings::format(
        "log.starting_frontend_dev",
        &[("bun", &bun), ("cwd", &root.display().to_string())],
    ));
    let mut cmd = std::process::Command::new(&bun);
    cmd.arg("run")
        .arg("dev:web")
        .current_dir(&root)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    hide_console(&mut cmd);
    match cmd.spawn() {
        Ok(child) => {
            log.push(crate::strings::format(
                "log.frontend_dev_spawned",
                &[("pid", &child.id().to_string())],
            ));
            (log, true)
        }
        Err(e) => {
            log.push(crate::strings::format(
                "log.frontend_dev_spawn_failed",
                &[("bun", &bun), ("error", &e.to_string())],
            ));
            (log, false)
        }
    }
}

/// Pide un checkpoint WAL antes de hacer el backup. Best-effort.
pub fn prepare_update() -> bool {
    let url = format!(
        "http://127.0.0.1:{}/api/v1/admin/prepare-update",
        api_port()
    );
    let agent: ureq::Agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(1500)))
            .timeout_per_read(Some(Duration::from_millis(1500)))
            .timeout_per_write(Some(Duration::from_millis(1500)))
            .build(),
    );
    post_ok_with_agent(&agent, &url)
}

/// Pide al daemon que se apague (POST /api/v1/admin/shutdown: responde al
/// instante y el proceso muere en ~2s). true si el daemon aceptó la orden.
pub fn shutdown_daemon() -> bool {
    let url = format!("http://127.0.0.1:{}/api/v1/admin/shutdown", api_port());
    let agent: ureq::Agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(1500)))
            .timeout_per_read(Some(Duration::from_millis(1500)))
            .timeout_per_write(Some(Duration::from_millis(1500)))
            .build(),
    );
    post_ok_with_agent(&agent, &url)
}

fn post_ok_with_agent(agent: &ureq::Agent, url: &str) -> bool {
    agent.post(url).send_empty().is_ok()
}

/// Espera a que termine el daemon tras aceptar el apagado.
/// Timeout amplio (20s): el apagado del daemon es diferido 2s y con
/// keep-alives del frontend embebido el cierre puede tardar.
pub fn wait_for_api_down() {
    wait_for_api_down_secs(20);
}

fn wait_for_api_down_secs(secs: u64) {
    let url = format!("http://127.0.0.1:{}/health", api_port());
    let agent: ureq::Agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(500)))
            .timeout_per_read(Some(Duration::from_millis(500)))
            .timeout_per_write(Some(Duration::from_millis(500)))
            .build(),
    );
    let tries = secs.saturating_mul(10).max(10);
    for _ in 0..tries {
        if agent.get(&url).call().is_err() {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// ¿Sigue algo del stack levantado (API, WS o frontend embebido/Astro)?
/// Un solo snapshot (no tres): las tres sondas ya van dentro.
pub fn stack_down() -> bool {
    let snap = snapshot(false);
    snap.api.state == State::Down
        && snap.ws.state == State::Down
        && snap.frontend.state == State::Down
}

/// Sonda SOLO del frontend embebido gestionado (`:FRONTEND_PORT`).
/// A diferencia de `check_frontend`, jamás mira `:4321`: un Astro de
/// desarrollo es otro proceso y no debe bloquear un apply gestionado.
fn check_managed_frontend(port: u16) -> ServiceSnapshot {
    let agent: ureq::Agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(800)))
            .timeout_per_read(Some(Duration::from_millis(800)))
            .timeout_per_write(Some(Duration::from_millis(800)))
            .build(),
    );
    let url = format!("http://127.0.0.1:{port}/");
    if agent.head(&url).call().is_ok() || agent.get(&url).call().is_ok() {
        ServiceSnapshot {
            state: State::Ok,
            detail: format!(":{port}"),
        }
    } else {
        ServiceSnapshot {
            state: State::Down,
            detail: format!(":{port}"),
        }
    }
}

/// ¿Cayó todo lo que sirve el proceso daemon (API + WS + frontend embebido)?
/// El daemon es UN solo proceso con tres listeners (`server.ts`: API
/// + embebido, `ws.ts` en el mismo proceso), así que exigir los tres caídos
/// garantiza que el proceso murió y no habrá conflicto de puertos al
/// arrancar el nuevo. `:4321` (Astro dev, otro proceso) se ignora a
/// propósito: antes bloqueaba el apply para siempre.
pub fn daemon_stack_down() -> bool {
    check_api(api_port()).state == State::Down
        && check_ws(ws_port()).state == State::Down
        && check_managed_frontend(frontend_port()).state == State::Down
}

/// Espera a que caiga el daemon (API + WS + embebido). Acotado por deadline
/// (~25 s), no por iteraciones: con timeouts de sonda el bucle por conteo
/// podía tardar minutos.
pub fn wait_for_daemon_stack_down() {
    let deadline = Instant::now() + Duration::from_secs(25);
    while Instant::now() < deadline {
        if daemon_stack_down() {
            return;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

/// Espera a que TODO el stack caiga (no solo /health): el apply no debe
/// cambiar `active.json` con el frontend embebido aún sirviendo.
pub fn wait_for_stack_down() {
    for _ in 0..200 {
        if stack_down() {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// Versión instalada según el daemon (GET /api/v1/version -> {version}).
pub fn installed_version() -> Option<String> {
    let url = format!("http://127.0.0.1:{}/api/v1/version", api_port());
    let agent: ureq::Agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(1500)))
            .timeout_per_read(Some(Duration::from_millis(1500)))
            .timeout_per_write(Some(Duration::from_millis(1500)))
            .build(),
    );
    installed_version_with_agent(&agent, &url)
}

fn installed_version_with_agent(agent: &ureq::Agent, url: &str) -> Option<String> {
    let mut body = agent.get(url).call().ok()?;
    let v: serde_json::Value = body.body_mut().read_json().ok()?;
    v.get("version")?.as_str().map(|s| s.to_string())
}

/// Resultado de exigir el frontend embebido tras un update.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FrontendIndex {
    /// El embebido sirve `/index.html` con HTML de la app.
    Served,
    /// No hay embebido que verificar en este entorno (DEV_MODE: el daemon
    /// no levanta el servidor de frontend): el caller degrada a solo-API.
    SkippedDev,
}

/// Tras la API OK, exige que el frontend embebido sirva `/index.html` con
/// HTML de la app (regresión v1.44.2: la API respondía pero `web-dist` no
/// era resoluble y el embebido contestaba 200 con su página de
/// diagnóstico, así que "API OK" se declaraba éxito).
/// Reintenta unos segundos: el frontend bindea justo después de la API y
/// un solo intento podría pillar la ventana de arranque.
/// En DEV_MODE no hay servidor embebido que sondear: devuelve `SkippedDev`
/// para degradar a solo-API en vez de brickar el dev-loop.
pub fn verify_managed_frontend_index() -> Result<FrontendIndex, String> {
    verify_managed_frontend_index_at(
        std::env::var("DEV_MODE").as_deref() == Ok("true"),
        &format!("http://127.0.0.1:{}/index.html", frontend_port()),
    )
}

fn verify_managed_frontend_index_at(dev_mode: bool, url: &str) -> Result<FrontendIndex, String> {
    if dev_mode {
        return Ok(FrontendIndex::SkippedDev);
    }
    let agent: ureq::Agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(800)))
            .timeout_per_read(Some(Duration::from_millis(800)))
            .timeout_per_write(Some(Duration::from_millis(800)))
            .build(),
    );
    let mut last_err = String::new();
    for attempt in 0..6 {
        match managed_frontend_index_with_agent(&agent, url) {
            Ok(()) => return Ok(FrontendIndex::Served),
            Err(reason) => {
                last_err = reason;
                if attempt + 1 < 6 {
                    std::thread::sleep(Duration::from_millis(500));
                }
            }
        }
    }
    Err(last_err)
}

/// Un solo intento de GET /index.html exigiendo HTML de la app.
/// `Ok` solo con HTTP 200 y cuerpo con `<html` (la página de diagnóstico
/// del embebido —"BunDeck Frontend Server … Checked paths:"— también viaja
/// con 200 pero sin etiqueta html, y un 404/500 es web rota igualmente).
fn managed_frontend_index_with_agent(agent: &ureq::Agent, url: &str) -> Result<(), String> {
    let mut res = agent.get(url).call().map_err(|e| match e {
        ureq::Error::StatusCode(code) => format!("HTTP {code} en /index.html"),
        other => format!("sin respuesta del frontend ({other})"),
    })?;
    let body = res
        .body_mut()
        .read_to_string()
        .map_err(|e| format!("leer /index.html: {e}"))?;
    if body.contains("BunDeck Frontend Server") {
        return Err(
            "sirve la página de diagnóstico (web-dist irresoluble), no la app".to_string(),
        );
    }
    if body.to_lowercase().contains("<html") {
        Ok(())
    } else {
        Err("HTTP 200 sin HTML de la app en /index.html".to_string())
    }
}

/// Última release publicada en GitHub. Requiere internet; timeout corto.
#[derive(Debug, Clone, Default)]
pub struct LatestRelease {
    /// Tag tal cual lo publica GitHub ("v1.6.0").
    pub tag: String,
    /// URL de la página de la release para descarga manual.
    pub url: String,
}

pub fn latest_release() -> Option<LatestRelease> {
    let agent: ureq::Agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(3500)))
            .timeout_per_read(Some(Duration::from_millis(3500)))
            .timeout_per_write(Some(Duration::from_millis(3500)))
            .build(),
    );
    // La API de GitHub exige User-Agent.
    let mut res = agent
        .get("https://api.github.com/repos/mikelgmh/BunDeck/releases/latest")
        .header("User-Agent", "bundeck-launcher")
        .header("Accept", "application/vnd.github+json")
        .call()
        .ok()?;
    let v: serde_json::Value = res.body_mut().read_json().ok()?;
    Some(LatestRelease {
        tag: v.get("tag_name")?.as_str()?.to_string(),
        url: v
            .get("html_url")?
            .as_str()
            .unwrap_or("https://github.com/mikelgmh/BunDeck/releases/latest")
            .to_string(),
    })
}

/// Compara "1.5.0" con "v1.6.0": true si el tag es más nuevo.
pub fn is_newer(installed: &str, latest_tag: &str) -> bool {
    fn parts(s: &str) -> Vec<u64> {
        s.trim()
            .trim_start_matches(|c| c == 'v' || c == 'V')
            .split('.')
            .map(|p| {
                p.chars()
                    .take_while(|c| c.is_ascii_digit())
                    .collect::<String>()
                    .parse()
                    .unwrap_or(0)
            })
            .collect()
    }
    let (mut a, mut b) = (parts(installed), parts(latest_tag));
    let n = a.len().max(b.len()).max(1);
    a.resize(n, 0);
    b.resize(n, 0);
    a < b
}

/// Logo a todo color para la cabecera del panel (PNG de bundeck).
/// Gestionado: `versions/<activa>/web-dist`; instalado plano: `<exe>/web-dist`;
/// dev: `<root>/web/public` o `<root>/web/dist`.
/// Se prefiere el grande (`apple-touch-icon.png`) para que no se vea
/// borroso en pantallas HiDPI. None si no se encuentra.
pub fn logo_path() -> Option<std::path::PathBuf> {
    let mut dirs = Vec::new();
    if let Some(managed) = super::updater::resolve_web_dist() {
        dirs.push(managed);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            dirs.push(dir.join("web-dist"));
        }
    }
    if let Some(root) = find_project_root() {
        dirs.push(root.join("web/public"));
        dirs.push(root.join("web/dist"));
    }
    for dir in dirs {
        for name in ["apple-touch-icon.png", "favicon-32.png"] {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}
/// Puerto del servidorcito de control del host Electrobun
/// (rutas __launcher/* en `src/bun/launcher-server.ts`). 127.0.0.1 solo.
pub fn host_port() -> u16 {
    env_port("HOST_PORT", 3031)
}

fn host_url(path: &str) -> String {
    format!("http://127.0.0.1:{}/__launcher/{path}", host_port())
}

/// ¿Hay host Electrobun escuchando? (GET /__launcher/ping, sin efectos).
/// Solo se usa para NO duplicar su flujo dev de Spotify: con host vivo el
/// host abre su propia ventana y el launcher no abre el navegador.
pub fn host_alive() -> bool {
    let agent: ureq::Agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(1000)))
            .timeout_per_read(Some(Duration::from_millis(1000)))
            .timeout_per_write(Some(Duration::from_millis(1000)))
            .build(),
    );
    agent
        .get(&host_url("ping"))
        .call()
        .ok()
        .and_then(|mut r| r.body_mut().read_to_string().ok())
        .and_then(|b| serde_json::from_str::<serde_json::Value>(&b).ok())
        .and_then(|v| v.get("ok")?.as_bool())
        .unwrap_or(false)
}

/// login-request de Spotify pendiente (apertura bajo demanda desde cualquier
/// dispositivo, incluido remoto por túnel): GET
/// /api/v1/plugins/spotify/login-request. Devuelve el `requestedAt` si hay
/// petición pendiente. Best-effort: None ante cualquier fallo.
pub fn spotify_login_pending() -> Option<String> {
    let url = format!(
        "http://127.0.0.1:{}/api/v1/plugins/spotify/login-request",
        api_port()
    );
    let agent: ureq::Agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(1000)))
            .timeout_per_read(Some(Duration::from_millis(1500)))
            .timeout_per_write(Some(Duration::from_millis(1000)))
            .build(),
    );
    let mut body = agent.get(&url).call().ok()?;
    let v: serde_json::Value = body.body_mut().read_json().ok()?;
    if v.get("pending")?.as_bool() != Some(true) {
        return None;
    }
    let requested_at = v.get("requestedAt")?.as_str()?;
    if requested_at.is_empty() {
        None
    } else {
        Some(requested_at.to_string())
    }
}

/// Descarta el login-request de Spotify (DELETE .../login-request).
/// Best-effort para el botón Descartar del aviso del panel.
pub fn spotify_dismiss_login() -> bool {
    let url = format!(
        "http://127.0.0.1:{}/api/v1/plugins/spotify/login-request",
        api_port()
    );
    let agent: ureq::Agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(1500)))
            .timeout_per_read(Some(Duration::from_millis(1500)))
            .timeout_per_write(Some(Duration::from_millis(1500)))
            .build(),
    );
    agent.delete(&url).call().is_ok()
}

/// Ventana de login de Spotify controlada por la app.
///
/// Lanza el helper `bundeck-spotify-auth[.exe]` (webview con sniffer que
/// publica en `token-capture` y se cierra solo) junto al launcher/instalado.
/// Devuelve true si se pudo lanzar. Si el helper no existe (instalación
/// antigua sin él), recurre al navegador del sistema como último recurso
/// (sin captura automática: el usuario pega el token a mano).
pub fn open_spotify_auth_window() -> bool {
    if spawn_spotify_auth_helper() {
        return true;
    }
    open::that("https://open.spotify.com").is_ok()
}

/// Localiza el helper de login de Spotify: junto al exe actual (instalado o
/// `target/{release,debug}` en dev). None si no está (instalación antigua).
fn find_spotify_auth_helper() -> Option<std::path::PathBuf> {
    let dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    for name in ["bundeck-spotify-auth.exe", "bundeck-spotify-auth"] {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// Build the detached auth-helper command. Hidden on Windows like every
/// other launcher spawn, so no conhost window flashes when it starts.
fn spotify_auth_command(helper: &std::path::Path, port: &str) -> std::process::Command {
    let mut cmd = std::process::Command::new(helper);
    cmd.arg("--api-port")
        .arg(port)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    hide_console(&mut cmd);
    cmd
}

/// Lanza el helper detached (no bloquea el sondeo). True si se lanzó.
fn spawn_spotify_auth_helper() -> bool {
    let helper = match find_spotify_auth_helper() {
        Some(h) => h,
        None => return false,
    };
    let port = api_port().to_string();
    match spotify_auth_command(&helper, &port).spawn() {
        Ok(_) => true,
        Err(_) => false,
    }
}

/// Daemon compilado: `versions/<activa>/` (gestionado) o plano junto al
/// launcher (legacy, layout de installer.iss: todo en {app}).
fn find_installed_daemon() -> Option<std::path::PathBuf> {
    if let Some(exe) = super::updater::resolve_daemon_exe() {
        return Some(exe);
    }
    let dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    for name in ["bundeck-daemon.exe", "bundeck-daemon"] {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn host_bun() -> String {
    for candidate in [
        r"C:\Users\mikel\.bun\bin\bun.exe",
        &std::env::var("BUN_PATH").unwrap_or_default(),
        "bun",
    ] {
        if !candidate.is_empty() {
            if candidate == "bun" {
                return candidate.to_string();
            }
            if std::path::Path::new(candidate).exists() {
                return candidate.to_string();
            }
        }
    }
    "bun".to_string()
}

fn find_project_root() -> Option<std::path::PathBuf> {
    find_project_root_by_exe().or_else(find_project_root_by_cwd)
}

/// Repo por ruta del exe (dev: el exe vive en
/// `<repo>/launcher/target/...`). Vale en prod y en dev: un launcher
/// instalado nunca está bajo un checkout, así que no hay falso positivo.
fn find_project_root_by_exe() -> Option<std::path::PathBuf> {
    let mut dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    for _ in 0..6 {
        if dir.join("daemon").join("src").join("server.ts").exists()
            || dir.join("electrobun.config.ts").exists()
        {
            return Some(dir);
        }
        if !dir.pop() {
            break;
        }
    }
    None
}

/// Repo por cwd. SOLO dev (DEV_MODE=true): el cwd se hereda (terminal,
/// helper del updater, etc.) y en producción apuntaría al repo del
/// desarrollador aunque el launcher sea el instalado.
fn find_project_root_by_cwd() -> Option<std::path::PathBuf> {
    if std::env::var("DEV_MODE").as_deref() != Ok("true") {
        return None;
    }
    // Fallback dev: cwd
    let cwd = std::env::current_dir().ok()?;
    if cwd.join("daemon").join("src").join("server.ts").exists() {
        return Some(cwd);
    }
    None
}

/// Raíz dev utilizable para spawnear `bun run daemon/src/server.ts`:
/// exige DEV_MODE=true o exe de dev. En producción devuelve None aunque
/// el cwd caiga dentro del repo (ver nota en `ensure_daemon_spawned`).
fn find_dev_root() -> Option<std::path::PathBuf> {
    if std::env::var("DEV_MODE").as_deref() == Ok("true") {
        return find_project_root();
    }
    find_project_root_by_exe()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread::JoinHandle;

    fn test_agent(timeout: Duration) -> ureq::Agent {
        ureq::Agent::new_with_config(
            ureq::Agent::config_builder()
                .timeout_connect(Some(timeout))
                .timeout_per_read(Some(timeout))
                .timeout_per_write(Some(timeout))
                .build(),
        )
    }

    fn fake_daemon(
        request_count: usize,
        delay: Duration,
    ) -> (String, JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback listener");
        let address = listener.local_addr().expect("read listener address");
        let worker = std::thread::spawn(move || {
            let mut requests = Vec::with_capacity(request_count);
            for _ in 0..request_count {
                let (mut stream, _) = listener.accept().expect("accept local request");
                let mut bytes = [0; 2048];
                let read = stream.read(&mut bytes).expect("read local request");
                let request = String::from_utf8_lossy(&bytes[..read]).into_owned();
                let path = request
                    .lines()
                    .next()
                    .and_then(|line| line.split_whitespace().nth(1))
                    .unwrap_or("/")
                    .to_string();
                requests.push(request);

                if !delay.is_zero() {
                    std::thread::sleep(delay);
                }
                let (status, body) = match path.as_str() {
                    "/health" => ("200 OK", r#"{"status":"ok"}"#),
                    "/api/v1/version" => ("200 OK", r#"{"version":"2.3.4"}"#),
                    "/api/v1/admin/prepare-update" | "/api/v1/admin/shutdown" => {
                        ("200 OK", r#"{"ok":true}"#)
                    }
                    "/unavailable" => ("503 Service Unavailable", "unavailable"),
                    "/malformed-version" => ("200 OK", r#"{"version":42}"#),
                    _ => ("404 Not Found", "not found"),
                };
                let response = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(response.as_bytes());
            }
            requests
        });
        (format!("http://{address}"), worker)
    }

    #[test]
    fn local_daemon_routes_probe_health_version_and_admin_actions() {
        let (base_url, worker) = fake_daemon(4, Duration::ZERO);
        let agent = test_agent(Duration::from_secs(1));

        let health = check_api_with_agent(
            4567,
            &format!("{base_url}/health"),
            &agent,
        );
        assert_eq!(health.state, State::Ok);
        assert_eq!(health.detail, ":4567");
        assert_eq!(
            installed_version_with_agent(&agent, &format!("{base_url}/api/v1/version")),
            Some("2.3.4".to_string())
        );
        assert!(post_ok_with_agent(
            &agent,
            &format!("{base_url}/api/v1/admin/prepare-update")
        ));
        assert!(post_ok_with_agent(
            &agent,
            &format!("{base_url}/api/v1/admin/shutdown")
        ));

        let requests = worker.join().expect("fake daemon completed");
        assert!(requests[0].starts_with("GET /health "));
        assert!(requests[1].starts_with("GET /api/v1/version "));
        assert!(requests[2].starts_with("POST /api/v1/admin/prepare-update "));
        assert!(requests[3].starts_with("POST /api/v1/admin/shutdown "));
    }

    #[test]
    fn probes_report_unavailable_and_reject_malformed_version_data() {
        let (base_url, unavailable_worker) = fake_daemon(1, Duration::ZERO);
        let agent = test_agent(Duration::from_secs(1));
        let unavailable = check_api_with_agent(
            4568,
            &format!("{base_url}/unavailable"),
            &agent,
        );
        assert_eq!(unavailable.state, State::Down);
        assert_eq!(unavailable.detail, ":4568");
        unavailable_worker.join().expect("fake daemon completed");

        let (base_url, malformed_worker) = fake_daemon(1, Duration::ZERO);
        assert_eq!(
            installed_version_with_agent(&agent, &format!("{base_url}/malformed-version")),
            None
        );
        malformed_worker.join().expect("fake daemon completed");
    }

    /// Sirve UNA petición HTTP con el estado/cuerpo dados (para la sonda de
    /// `/index.html`: se prueba el intento único, sin los reintentos).
    fn serve_frontend_once(
        status: &str,
        content_type: &str,
        body: &str,
    ) -> (String, JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback listener");
        let address = listener.local_addr().expect("read listener address");
        let response = format!(
            "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let worker = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept local request");
            let mut bytes = [0; 2048];
            let _ = stream.read(&mut bytes);
            let _ = stream.write_all(response.as_bytes());
        });
        (format!("http://{address}/index.html"), worker)
    }

    #[test]
    fn embebido_sirve_index_exige_html_de_app() {
        let agent = test_agent(Duration::from_secs(2));
        // App real (Astro): 200 + etiqueta html → Ok (también en mayúsculas).
        for body in [
            "<!DOCTYPE html><html lang=\"es\"><head></head><body>hola</body></html>",
            "<HTML><BODY>mayúsculas</BODY></HTML>",
        ] {
            let (url, worker) = serve_frontend_once("200 OK", "text/html", body);
            assert!(
                managed_frontend_index_with_agent(&agent, &url).is_ok(),
                "body: {body}"
            );
            worker.join().expect("fake frontend completed");
        }
        // Regresión v1.44.2: web-dist irresoluble → el embebido responde 200
        // con su página de diagnóstico (ver daemon/src/server.ts), no la app.
        let (url, worker) = serve_frontend_once(
            "200 OK",
            "text/html",
            "BunDeck Frontend Server<br>CWD: C:\\x<br><br>Checked paths:<br>C:\\y: false",
        );
        let err = managed_frontend_index_with_agent(&agent, &url).unwrap_err();
        assert!(err.contains("diagnóstico"), "mensaje útil: {err}");
        worker.join().expect("fake frontend completed");
        // 200 con contenido no-HTML (p. ej. JSON) también es web rota.
        let (url, worker) =
            serve_frontend_once("200 OK", "application/json", r#"{"ok":true}"#);
        let err = managed_frontend_index_with_agent(&agent, &url).unwrap_err();
        assert!(err.contains("sin HTML"), "mensaje útil: {err}");
        worker.join().expect("fake frontend completed");
        // 404/500 del embebido: roto, con el código en el mensaje.
        for status in ["404 Not Found", "500 Internal Server Error"] {
            let (url, worker) = serve_frontend_once(status, "text/html", "nope");
            let err = managed_frontend_index_with_agent(&agent, &url).unwrap_err();
            assert!(err.contains("HTTP"), "código en el mensaje: {err}");
            worker.join().expect("fake frontend completed");
        }
    }

    #[test]
    fn verificacion_degrada_en_dev_y_falla_sin_frontend() {
        // DEV_MODE: sin tocar red, degradación inmediata a solo-API.
        assert_eq!(
            verify_managed_frontend_index_at(true, "http://127.0.0.1:9/index.html"),
            Ok(FrontendIndex::SkippedDev)
        );
        // Puerto cerrado (nada bindeado): tras los reintentos es error. En
        // prod el mismo proceso sirve API y embebido, así que "API OK +
        // embebido caído" es web rota, no "no verificable".
        let err = verify_managed_frontend_index_at(
            false,
            &format!("http://127.0.0.1:{}/index.html", pick_free_port()),
        )
        .unwrap_err();
        assert!(err.contains("sin respuesta"), "mensaje útil: {err}");
    }

    #[test]
    fn verificacion_embebida_respeta_frontend_port() {
        let _lock = lock_port_env();
        let front = pick_free_port();
        let _env = PortEnvGuard::set(pick_free_port(), pick_free_port(), front);
        // Sin DEV_MODE hay embebido que verificar: la sonda real lee
        // FRONTEND_PORT del entorno (patrón save/remove/restore como en
        // `dev_fallback_por_cwd_no_activo_sin_dev_mode`).
        let prev_dev = std::env::var("DEV_MODE").ok();
        std::env::remove_var("DEV_MODE");
        // El falso embebido sirve UNA petición: bindeado antes de sondear,
        // el primer intento ya conecta (sin reintentos).
        let listener =
            std::net::TcpListener::bind(("127.0.0.1", front)).expect("bind fake frontend");
        let worker = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept local request");
            let mut bytes = [0; 2048];
            let _ = stream.read(&mut bytes);
            let body = "<!DOCTYPE html><html><body>app</body></html>";
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(response.as_bytes());
        });
        let result = verify_managed_frontend_index();
        match prev_dev {
            Some(v) => std::env::set_var("DEV_MODE", v),
            None => std::env::remove_var("DEV_MODE"),
        }
        worker.join().expect("fake frontend completed");
        assert_eq!(result, Ok(FrontendIndex::Served));
    }

    #[test]
    fn health_probe_respects_http_read_timeout() {
        let (base_url, worker) = fake_daemon(1, Duration::from_millis(200));
        let agent = test_agent(Duration::from_millis(40));
        let probe = check_api_with_agent(4569, &format!("{base_url}/health"), &agent);

        assert_eq!(probe.state, State::Down);
        assert_eq!(probe.detail, ":4569");
        worker.join().expect("fake daemon completed");
    }

    /// El flag del apply nace apagado: el monitor solo pausa spawns mientras
    /// un apply real lo levanta (ver finish_apply en main.rs).
    #[test]
    fn update_flag_is_off_by_default() {
        use std::sync::atomic::Ordering;
        assert!(!UPDATE_IN_PROGRESS.load(Ordering::SeqCst));
    }

    #[test]
    fn mismatch_solo_con_versiones_distintas_conocidas() {        // Zombie viejo/ajeno: respawn.
        assert!(daemon_needs_respawn_for_mismatch(
            Some("1.31.0"),
            Some("1.30.0")
        ));
        // Al día: no tocar.
        assert!(!daemon_needs_respawn_for_mismatch(
            Some("1.31.0"),
            Some("1.31.0")
        ));
        // API caída o instalación legacy sin activa: arranque normal, no mismatch.
        assert!(!daemon_needs_respawn_for_mismatch(
            Some("1.31.0"),
            None
        ));
        assert!(!daemon_needs_respawn_for_mismatch(None, Some("1.30.0")));
        assert!(!daemon_needs_respawn_for_mismatch(None, None));
    }

    #[test]
    fn gate_frena_respawns_tras_n_rachas_y_pide_reinstalar() {
        // Racha 0..MAX: se permite respawnear (el zombie puede ser
        // transitorio: apply a medias, shutdown diferido…).
        assert!(mismatch_respawn_allowed(0));
        assert!(mismatch_respawn_allowed(1));
        assert!(mismatch_respawn_allowed(MAX_MISMATCH_RESPAWNS - 1));
        // Al llegar al tope: basta de respawnear en silencio.
        assert!(!mismatch_respawn_allowed(MAX_MISMATCH_RESPAWNS));
        assert!(!mismatch_respawn_allowed(MAX_MISMATCH_RESPAWNS + 10));
        // El mensaje es localizado (issue #3): solo se exige que lleve
        // current/active más la frase del idioma efectivo o de ambos.
        let msg = stale_binary_message("1.33.0", "1.30.0");
        assert!(msg.contains("1.33.0"), "activa: {msg}");
        assert!(msg.contains("1.30.0"), "en uso: {msg}");
        assert!(
            msg.contains("active.json"),
            "menciona active.json: {msg}"
        );
        // Paridad EN/ES de la plantilla.
        let en = crate::strings::get_in(crate::strings::Lang::En, "log.stale_binary");
        let es = crate::strings::get_in(crate::strings::Lang::Es, "log.stale_binary");
        assert!(en.contains("active.json") && es.contains("active.json"));
    }

    #[test]
    fn fail_loud_gate_y_apertura_del_panel() {
        // Sin mismatch el gate nunca está activo y el panel puede abrirse
        // (incluido legacy sin activa que juzgar).
        assert!(!stale_gate_active(0));
        assert!(!stale_gate_active(MAX_MISMATCH_RESPAWNS - 1));
        assert!(stale_gate_active(MAX_MISMATCH_RESPAWNS));
        assert!(stale_gate_active(MAX_MISMATCH_RESPAWNS + 10));

        // Panel: solo con versiones convergentes.
        assert!(dashboard_open_allowed(Some("1.33.0"), Some("1.33.0")));
        assert!(dashboard_open_allowed(None, Some("1.30.0")));
        assert!(dashboard_open_allowed(Some("1.33.0"), None));
        assert!(dashboard_open_allowed(None, None));
        // Mismatch = API rancia: no abrir ni servir como conectada.
        assert!(!dashboard_open_allowed(Some("1.33.0"), Some("1.30.0")));

        // El error de estado es localizado (issue #3): lleva el contexto
        // del gate más las versiones.
        let err = stale_status_error("1.33.0", "1.30.0");
        assert!(err.contains("1.33.0"), "activa: {err}");
        assert!(err.contains("1.30.0"), "en uso: {err}");
    }

    #[test]
    fn dashboard_solo_se_abre_con_api_y_frontend_ok() {
        // Anti-zombie: sin API Ok no se abre el navegador (nada de URL ciega
        // a localhost:3002 que deje "navegador abierto pero desconectado").
        assert!(!dashboard_ready_to_open(false, false, false));
        assert!(!dashboard_ready_to_open(true, false, false));
        assert!(!dashboard_ready_to_open(false, true, false));
        assert!(dashboard_ready_to_open(true, true, false));
        assert!(dashboard_ready_to_open(true, true, true));
    }

    /// El fallback por cwd nunca debe colar el repo del desarrollador en
    /// producción: con DEV_MODE desactivado devuelve None siempre, y el
    /// cwd del runner (launcher/) tampoco es un checkout con daemon.
    #[test]
    fn dev_fallback_por_cwd_no_activo_sin_dev_mode() {
        let prev = std::env::var("DEV_MODE").ok();
        std::env::remove_var("DEV_MODE");
        assert!(find_project_root_by_cwd().is_none());
        assert_eq!(find_dev_root(), find_project_root_by_exe());
        match prev {
            Some(v) => std::env::set_var("DEV_MODE", v),
            None => std::env::remove_var("DEV_MODE"),
        }
    }

    #[test]
    fn spotify_auth_helper_spawns_detached_with_api_port() {
        // The helper must launch through spotify_auth_command (hidden on
        // Windows) with the daemon API port, detached (null stdio).
        let helper = std::path::Path::new("/fake/bundeck-spotify-auth");
        let cmd = spotify_auth_command(helper, "3001");
        assert_eq!(
            cmd.get_program().to_string_lossy(),
            "/fake/bundeck-spotify-auth"
        );
        let args: Vec<String> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(args, vec!["--api-port".to_string(), "3001".to_string()]);
    }

    fn pick_free_port() -> u16 {
        std::net::TcpListener::bind("127.0.0.1:0")
            .expect("bind ephemeral port")
            .local_addr()
            .expect("read ephemeral port")
            .port()
    }

    struct PortEnvGuard {
        saved: Vec<(&'static str, Option<String>)>,
    }

    /// Los tests que tocan PORT/WS_PORT/FRONTEND_PORT comparten el env del
    /// proceso y corren en hilos paralelos: sin este candado se pisan los
    /// puertos y `stack_down` ve el stack del otro test (caído).
    static PORT_ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn lock_port_env() -> std::sync::MutexGuard<'static, ()> {
        PORT_ENV_LOCK
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
    }

    impl PortEnvGuard {
        fn set(api: u16, ws: u16, front: u16) -> Self {
            let saved = ["PORT", "WS_PORT", "FRONTEND_PORT"]
                .iter()
                .map(|k| (*k, std::env::var(k).ok()))
                .collect();
            // Estos tests son los únicos que tocan estos envs y restauran
            // al salir (aun con panic, vía Drop).
            std::env::set_var("PORT", api.to_string());
            std::env::set_var("WS_PORT", ws.to_string());
            std::env::set_var("FRONTEND_PORT", front.to_string());
            Self { saved }
        }
    }

    impl Drop for PortEnvGuard {
        fn drop(&mut self) {
            for (key, value) in self.saved.drain(..) {
                match value {
                    Some(v) => std::env::set_var(key, v),
                    None => std::env::remove_var(key),
                }
            }
        }
    }

    /// La sonda de frontend siempre prueba :4321 primero (Astro dev). Si hay
    /// un dev-stack levantado, estos tests se saltan: no pueden aislarse.
    fn dev_frontend_busy() -> bool {
        let addr: SocketAddr = "127.0.0.1:4321".parse().expect("loopback 4321");
        TcpStream::connect_timeout(&addr, Duration::from_millis(100)).is_ok()
    }

    /// Espera a que los 3 puertos acepten conexiones (los hilos del stack
    /// falso bindean de forma asíncrona: sin esto el primer snapshot puede
    /// sondear antes del bind y ver "caído" — flake visto en Windows CI).
    /// Manda un GET mínimo para no atascar al servidor falso en su
    /// read-timeout de 500ms.
    fn wait_for_ports(api: u16, ws: u16, front: u16) {
        use std::io::{Read, Write};
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        for port in [api, ws, front] {
            while std::time::Instant::now() < deadline {
                let addr: SocketAddr = format!("127.0.0.1:{port}").parse().unwrap();
                match TcpStream::connect_timeout(&addr, Duration::from_millis(100)) {
                    Ok(mut stream) => {
                        let _ = stream
                            .set_read_timeout(Some(Duration::from_millis(500)));
                        let _ = stream.write_all(b"GET /health HTTP/1.0\r\n\r\n");
                        let mut buf = [0u8; 64];
                        let _ = stream.read(&mut buf);
                        break;
                    }
                    Err(_) => std::thread::sleep(Duration::from_millis(20)),
                }
            }
        }
    }

    /// Sirve "stack levantado" en los 3 puertos durante `serve_for`: HTTP 200
    /// mínimo en API y frontend, TCP abierto en WS. Al expirar, los hilos
    /// sueltan los listeners y el stack cae solo (sin señalización).
    fn serve_fake_stack(
        api: u16,
        ws: u16,
        front: u16,
        serve_for: Duration,
    ) -> Vec<std::thread::JoinHandle<()>> {
        fn serve(port: u16, http: bool, serve_for: Duration) -> std::thread::JoinHandle<()> {
            std::thread::spawn(move || {
                let listener = std::net::TcpListener::bind(("127.0.0.1", port))
                    .expect("bind fake stack port");
                listener
                    .set_nonblocking(true)
                    .expect("nonblocking fake listener");
                let deadline = std::time::Instant::now() + serve_for;
                while std::time::Instant::now() < deadline {
                    match listener.accept() {
                        Ok((stream, _)) => {
                            let _ = stream.set_nonblocking(false);
                            if http {
                                use std::io::{Read, Write};
                                let mut stream = stream;
                                // Leer hasta fin de cabeceras: responder tras
                                // una sola lectura corta la petición a medias
                                // y el cliente ve RST (fallo visto en Windows).
                                let _ = stream.set_read_timeout(Some(
                                    Duration::from_millis(1500),
                                ));
                                let mut buf = Vec::new();
                                let mut chunk = [0u8; 1024];
                                loop {
                                    match stream.read(&mut chunk) {
                                        Ok(0) => break,
                                        Ok(n) => {
                                            buf.extend_from_slice(&chunk[..n]);
                                            if buf.windows(4).any(|w| w == b"\r\n\r\n")
                                                || buf.len() >= 8192
                                            {
                                                break;
                                            }
                                        }
                                        Err(_) => break,
                                    }
                                }
                                let _ = stream.write_all(
                                    b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok",
                                );
                            }
                            // WS: basta con aceptar; el connect ya es Ok.
                        }
                        Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                            std::thread::sleep(Duration::from_millis(20));
                        }
                        Err(_) => break,
                    }
                }
                // Al salir se suelta el listener: el puerto queda caído.
            })
        }
        vec![
            serve(api, true, serve_for),
            serve(ws, false, serve_for),
            serve(front, true, serve_for),
        ]
    }

    #[test]
    fn stack_down_when_nothing_listens() {
        if dev_frontend_busy() {
            eprintln!("skip: hay dev-stack en :4321");
            return;
        }
        let _lock = lock_port_env();
        let _env = PortEnvGuard::set(pick_free_port(), pick_free_port(), pick_free_port());
        assert!(stack_down());
    }

    #[test]
    fn stack_down_transitions_from_up_to_down() {
        if dev_frontend_busy() {
            eprintln!("skip: hay dev-stack en :4321");
            return;
        }
        let _lock = lock_port_env();
        let (api, ws, front) = (pick_free_port(), pick_free_port(), pick_free_port());
        let _env = PortEnvGuard::set(api, ws, front);
        let workers = serve_fake_stack(api, ws, front, Duration::from_secs(3));
        // Los hilos bindean de forma asíncrona: esperar a que acepten antes
        // de afirmar que el stack está levantado (flake en Windows CI).
        wait_for_ports(api, ws, front);
        // El stack falso responde: no está caído.
        assert!(!stack_down());
        // Al expirar el serveo los puertos caen: wait_for_stack_down vuelve
        // solo (y rápido tras la caída, no tras 20s de timeout).
        let start = std::time::Instant::now();
        wait_for_stack_down();
        assert!(start.elapsed() < Duration::from_secs(20));
        assert!(stack_down());
        for w in workers {
            w.join().expect("fake stack thread finished");
        }
    }

    /// El gate del apply solo mira puertos gestionados (API + WS + embebido)
    /// y nunca `:4321`: un Astro dev ajeno no debe bloquear la actualización.
    /// A diferencia de `stack_down`, este test no necesita saltarse cuando
    /// hay dev-stack en :4321 (no se sondea ese puerto).
    #[test]
    fn daemon_stack_down_tracks_managed_ports_only() {
        let _lock = lock_port_env();
        let (api, ws, front) = (pick_free_port(), pick_free_port(), pick_free_port());
        let _env = PortEnvGuard::set(api, ws, front);
        // Nada escuchando en los puertos gestionados: caído.
        assert!(daemon_stack_down());
        let workers = serve_fake_stack(api, ws, front, Duration::from_secs(3));
        wait_for_ports(api, ws, front);
        // Los tres puertos gestionados responden: levantado.
        assert!(!daemon_stack_down());
        for w in workers {
            w.join().expect("fake stack thread finished");
        }
        // Al expirar el serveo caen: de nuevo caído.
        assert!(daemon_stack_down());
    }
}
