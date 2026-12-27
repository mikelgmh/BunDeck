//! `bundeck-spotify-auth` — app-controlled Spotify login window.
//!
//! Usage: `bundeck-spotify-auth [--api-port 3001] [--timeout-secs 600]`
//!
//! Opens the official Web Player in its own webview, injects the
//! multi-strategy sniffer (`spotify_auth::build_sniffer_js`) and publishes the token
//! over IPC → daemon `token-capture`. Diagnostics in the window console
//! ([bundeck-spotify-auth] prefix), status overlay and the
//! `logs/spotify-auth.log` file in the data dir. Exit codes:
//! - `0`: token captured and saved (the window closes on its own).
//! - `1`: the user closed the window (the pending request expires by TTL).
//! - `2`: timeout without a token (the daemon clears the pending request by TTL).
//! - `3`: the window/webview could not be created.

mod spotify_auth;

use spotify_auth::{
    EXIT_OK, EXIT_SETUP_FAILED, EXIT_TIMEOUT, EXIT_USER_CLOSED, PostThrottle,
    SPOTIFY_WEB_PLAYER_URL, append_auth_log, build_sniffer_js, ipc_keys, now_ms, parse_ipc_log,
    parse_ipc_token, post_token_capture, resolve_api_port, resolve_timeout_secs,
};
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant};
use tao::{
    dpi::LogicalSize,
    event::{Event, StartCause, WindowEvent},
    event_loop::{ControlFlow, EventLoop},
    window::WindowBuilder,
};
use wry::WebViewBuilder;

/// Trimmed, secret-free view of an IPC message for the log: keys + length.
/// If it looks like a token, the length gives it away; the value is never logged.
fn clip_ipc(body: &str) -> String {
    let keys = ipc_keys(body);
    format!("claves={keys:?} len={}", body.len())
}
fn js_string(s: &str) -> String {
    s.replace('\\', "\\\\").replace('\'', "\\'")
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let api_port = resolve_api_port(&args);
    let timeout_secs = resolve_timeout_secs(&args);

    append_auth_log(&format!(
        "helper iniciado (api-port={api_port} timeout={timeout_secs}s)"
    ));

    // Watchdog: without a token within N seconds, exit so the login cannot hang.
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(timeout_secs));
        append_auth_log(&format!("timeout sin token ({timeout_secs}s)"));
        eprintln!("[spotify-auth] timeout sin token ({timeout_secs}s)");
        std::process::exit(EXIT_TIMEOUT);
    });

    let event_loop = EventLoop::new();
    let window = WindowBuilder::new()
        .with_title("Conectar con Spotify — BunDeck")
        .with_inner_size(LogicalSize::new(1024.0, 760.0))
        .build(&event_loop)
        .unwrap_or_else(|e| {
            append_auth_log(&format!("no se pudo crear la ventana: {e}"));
            eprintln!("[spotify-auth] no se pudo crear la ventana: {e}");
            std::process::exit(EXIT_SETUP_FAILED);
        });

    // IPC→loop channel: the handler (possibly on another thread) asks to
    // update the overlay; the loop applies it with evaluate_script.
    let (overlay_tx, overlay_rx) = mpsc::channel::<String>();
    let throttle = Arc::new(Mutex::new(PostThrottle::new()));

    let webview = WebViewBuilder::new()
        .with_url(SPOTIFY_WEB_PLAYER_URL)
        .with_initialization_script(&build_sniffer_js())
        .with_ipc_handler(move |req| {
            let body = req.body();
            // Sniffer diagnostics (never carries credentials).
            if let Some((kind, detail)) = parse_ipc_log(body) {
                append_auth_log(&format!("sniffer: {kind} {detail}"));
                if kind == "token-found" {
                    eprintln!("[spotify-auth] token detectado ({detail})");
                }
                return;
            }
            let token = match parse_ipc_token(body) {
                Some(t) => t,
                None => {
                    // This used to go only to stderr (invisible: the launcher
                    // starts the helper with stderr nulled). Now it lands in the
                    // log with the keys (never values) to diagnose
                    // format rejections.
                    append_auth_log(&format!(
                        "ipc sin token válido (ignorado), claves: {:?}, cuerpo: {}",
                        ipc_keys(body),
                        clip_ipc(body),
                    ));
                    let _ = overlay_tx.send(
                        "Respuesta del sniffer sin token válido: revisa logs/spotify-auth.log.".to_string(),
                    );
                    return;
                }
            };
            // Throttle: the same token, at most once every 10 s.
            let attempt = throttle
                .lock()
                .map(|mut th| th.should_try(&token.access_token, now_ms()))
                .unwrap_or(true);
            if !attempt {
                return;
            }
            let masked = format!(
                "{}…({}) vía {}",
                token.access_token.chars().take(4).collect::<String>(),
                token.access_token.len(),
                token.source.as_deref().unwrap_or("?"),
            );
            match post_token_capture(api_port, &token) {
                Ok(_) => {
                    append_auth_log(&format!("token guardado ({masked}), cerrando (exit 0)"));
                    eprintln!("[spotify-auth] token guardado, cerrando");
                    // Success = ALWAYS exit: the sniffer already showed "closing".
                    std::process::exit(EXIT_OK);
                }
                Err(e) => {
                    append_auth_log(&format!("token-capture falló ({masked}): {e}"));
                    eprintln!("[spotify-auth] token-capture falló: {e} (reintento con backoff)");
                    let _ = overlay_tx.send(format!(
                        "Error guardando token (daemon): {e}. Reintentando…"
                    ));
                }
            }
        })
        .build(&window)
        .unwrap_or_else(|e| {
            append_auth_log(&format!("no se pudo crear la webview: {e}"));
            eprintln!("[spotify-auth] no se pudo crear la webview: {e}");
            std::process::exit(EXIT_SETUP_FAILED);
        });

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::WaitUntil(Instant::now() + Duration::from_millis(500));
        match event {
            Event::NewEvents(StartCause::ResumeTimeReached { .. }) => {
                // Applies pending overlay messages (POST failures).
                for msg in overlay_rx.try_iter() {
                    let script = format!(
                        "try{{var el=document.getElementById('__ld-spotify-status');if(el)el.textContent='BunDeck Spotify: {m}';}}catch(e){{}}",
                        m = js_string(&msg),
                    );
                    if let Err(e) = webview.evaluate_script(&script) {
                        eprintln!("[spotify-auth] overlay no actualizable: {e}");
                    }
                }
            }
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                append_auth_log("ventana cerrada por el usuario");
                eprintln!("[spotify-auth] ventana cerrada por el usuario");
                std::process::exit(EXIT_USER_CLOSED);
            }
            _ => {}
        }
    });
}
