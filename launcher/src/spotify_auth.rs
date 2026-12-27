//! Spotify login in an app-controlled window.
//!
//! `bundeck-spotify-auth` helper (see `spotify_auth_bin.rs`): opens the
//! official Spotify Web Player in its own webview (WebView2 on Windows,
//! WKWebView on macOS, WebKitGTK on Linux), injects the sniffer that extracts the
//! session token (`token-capture` of the daemon) and closes itself once it gets it.
//! If a session already exists, the player loads straight in and the token is extracted anyway.
//!
//! Why multi-strategy instead of a single endpoint: Spotify often changes
//! where the token lives (the `get_access_token` endpoint, `localStorage`, the
//! `Authorization` header of its internal calls) and the session cookie is usually
//! httpOnly (invisible to JS but usable via `fetch credentials:include`).
//! No single path is reliable alone; the sniffer tries them all in parallel and publishes
//! over IPC the first one that yields a plausible-looking token.
//!
//! Pure functions + POST to the daemon only (testable without a window); the
//! tao/wry loop lives in the binary.

/// Official Spotify Web Player.
pub const SPOTIFY_WEB_PLAYER_URL: &str = "https://open.spotify.com";
/// Endpoint of the Web Player itself that re-mints the access token from cookies.
pub const SPOTIFY_TOKEN_PATH: &str = "/get_access_token?reason=transport&productType=web_player";

/// Prefix of every sniffer `console.log` (the user may see the
/// helper window's console/devtools and paste whatever they see).
pub const SNIFFER_LOG_TAG: &str = "[bundeck-spotify-auth]";

/// Helper exit codes (see `spotify_auth_bin.rs`).
pub const EXIT_OK: i32 = 0;
pub const EXIT_USER_CLOSED: i32 = 1;
pub const EXIT_TIMEOUT: i32 = 2;
pub const EXIT_SETUP_FAILED: i32 = 3;

/// Daemon base on loopback (injectable in tests via the *_url params).
pub fn daemon_base(api_port: u16) -> String {
    format!("http://127.0.0.1:{api_port}")
}

/// Daemon token-capture URL.
pub fn capture_url(api_port: u16) -> String {
    format!("{}/api/v1/plugins/spotify/token-capture", daemon_base(api_port))
}

/// Token extracted from the Web Player (via `window.ipc.postMessage`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SpotifyToken {
    pub access_token: String,
    pub expires_in: u64,
    pub token_type: String,
    /// Strategy that found it (`mint`, `fetch-req:…`, `storage:…`, …).
    /// Diagnostics only: NEVER sent to the daemon.
    pub source: Option<String>,
}

/// Multi-strategy sniffer injected as `initialization_script`.
///
/// wry registers it as a document-start script: it runs BEFORE
/// the page scripts load (WebView2 `AddScriptToExecuteOnDocumentCreated`,
/// equivalent in WebKit/WKWebView), so the `fetch`/`XHR` hooks install
/// before the Spotify app makes its first call. On every
/// document navigation it re-runs (anti-duplicate guard + periodic
/// re-hook in case an SPA navigation replaces `window.fetch`).
///
/// Strategies, in parallel:
/// - (a) intercepted `fetch`/`XMLHttpRequest`: sniff `Authorization:
///   Bearer …` on requests to `*.spotify.com` and scan JSON response
///   bodies for `accessToken`.
/// - (b) `localStorage`/`sessionStorage` sweep: token-looking keys
///   (`accessToken`, `*.accessToken`, JWT) and long values.
/// - (c) the player's own `get_access_token` with `credentials:include`
///   (uses the httpOnly session cookies, invisible to JS).
/// - (d) readable-cookie presence: diagnostics (log) only, never a token.
///
/// Visible diagnostics: `console.log` with the `[bundeck-spotify-auth]` prefix
/// (installed strategy, request/Bearer count seen, storage with
/// session, errors) + discreet window overlay ("Esperando login…" →
/// "Token detectado, cerrando…") + `__log` IPC messages the binary
/// dumps to the log file. The token value is NEVER logged: only a
/// masked prefix/length.
pub fn build_sniffer_js() -> String {
    // NOTE: the Rust binary POSTs to the daemon over IPC (avoids CORS and
    // lets the window close on success). No `format!`: the JS travels as-is.
    r#"(function(){var TAG="[bundeck-spotify-auth]";function log(){try{var a=[TAG];for(var i=0;i<arguments.length;i++){a.push(arguments[i]);}console.log.apply(console,a);}catch(e){}}function logIpc(kind,detail){try{if(window.ipc&&window.ipc.postMessage){window.ipc.postMessage(JSON.stringify({__log:kind,detail:String(detail==null?"":detail).slice(0,200)}));}}catch(e){}}if(window.__ldSpotifySniffV2){log("sniffer ya instalado (re-navegacion)");return;}window.__ldSpotifySniffV2=true;if(!/(^|\.)spotify\.com$/.test(location.hostname)){if(location.hostname){log("host no-spotify ("+location.hostname+"): sniffer inactivo");}return;}log("init: instalando estrategias fetch/XHR/storage/mint en",location.hostname);var last="";var seenReq=0,seenBearer=0,mints=0,heartbeats=0;var inHook=false;function mask(t){t=String(t||"");return t.length>8?t.slice(0,4)+"...("+t.length+")":"(corto:"+t.length+")";}function overlay(msg){try{var el=document.getElementById("__ld-spotify-status");if(!el){el=document.createElement("div");el.id="__ld-spotify-status";el.setAttribute("style","position:fixed;left:12px;bottom:12px;z-index:2147483647;background:rgba(20,20,20,.88);color:#ffd75e;font:12px/1.4 system-ui,sans-serif;padding:8px 12px;border-radius:8px;pointer-events:none;max-width:70vw;");var root=document.documentElement||document.body;if(root){root.appendChild(el);}}el.textContent="BunDeck Spotify: "+msg;}catch(e){}}function shortHost(u){try{var m=String(u||"").match(/^https?:\/\/([^\/]+)/);return m?m[1]:"?";}catch(e){return "?";}}function scanTextForToken(s){try{s=String(s||"");var m=s.match(/"accessToken"\s*:\s*"([^"]{20,4000})"/)||s.match(/"access_token"\s*:\s*"([^"]{20,4000})"/);if(m){return m[1];}var j=s.match(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/);if(j){return j[0];}}catch(e){}return null;}function report(token,source){try{if(typeof token!=="string"){return;}token=token.trim();if(token.length<20||token===last){return;}last=token;log("token visto via "+source+": "+mask(token));overlay("Token detectado ("+source+"), cerrando...");logIpc("token-found",source+" len="+token.length);try{window.ipc.postMessage(JSON.stringify({accessToken:token,source:String(source||"")}));log("ipc token enviado ("+source+", len="+token.length+")");}catch(e){log("ipc postMessage fallo: "+e);}}catch(e){}}function headerVal(headers,name){try{if(!headers){return null;}if(typeof headers.get==="function"){return headers.get(name);}if(typeof headers==="object"){for(var k in headers){if(k&&k.toLowerCase()===name&&headers[k]){return headers[k];}}}if(typeof headers==="string"&&headers.toLowerCase().indexOf(name+":")>=0){return headers;}}catch(e){}return null;}var origFetch=window.fetch;function isOwnUrl(u){return String(u||"").indexOf("get_access_token")>=0;}function hookedFetch(input,init){var url="";try{url=typeof input==="string"?input:((input&&input.url)||"");}catch(e){}if(inHook||isOwnUrl(url)){return origFetch.apply(this,arguments);}inHook=true;var p;try{p=origFetch.apply(this,arguments);}catch(e){inHook=false;log("fetch original lanzo: "+(e&&e.message||e));throw e;}inHook=false;seenReq++;try{var h=(init&&init.headers)||(input&&input.headers);var auth=headerVal(h,"authorization");if(auth&&/^bearer\s+/i.test(String(auth))){var tok=String(auth).replace(/^bearer\s+/i,"").trim();if(tok&&tok!==last&&tok.length>=20){seenBearer++;log("fetch Bearer NUEVO hacia "+shortHost(url)+" ("+mask(tok)+")");report(tok,"fetch-req:"+shortHost(url));}}}catch(e){}if(seenReq%200===1){log("fetch req="+seenReq+" bearers-nuevos="+seenBearer);}try{return p.then(function(res){try{var ru=(res&&res.url)||url||"";if(/spotify\.com/i.test(ru)&&res&&typeof res.clone==="function"){res.clone().text().then(function(t){var tok=scanTextForToken(t);if(tok){report(tok,"fetch-res:"+shortHost(ru));}}).catch(function(){});}}catch(e){}return res;});}catch(e){return p;}}function ensureFetchHook(){try{if(window.fetch!==hookedFetch){log("re-instalando hook fetch (la app lo reemplazo; se conserva fetch nativo)");window.fetch=hookedFetch;}}catch(e){log("ensureFetchHook fallo: "+e);}}try{window.fetch=hookedFetch;log("hook fetch instalado");}catch(e){log("hook fetch NO instalado: "+e);}try{var OrigXHR=window.XMLHttpRequest;if(OrigXHR){var origOpen=OrigXHR.prototype.open;var origSend=OrigXHR.prototype.send;OrigXHR.prototype.open=function(method,url){try{this.__ldUrl=String(url||"");}catch(e){}return origOpen.apply(this,arguments);};OrigXHR.prototype.send=function(body){var xhr=this;try{xhr.addEventListener("load",function(){try{var ru=xhr.__ldUrl||xhr.responseURL||"";var t=String(xhr.responseText||"");if(/spotify\.com/i.test(ru)&&ru.indexOf("get_access_token")<0&&t){var tok=scanTextForToken(t);if(tok){report(tok,"xhr-res:"+shortHost(ru));}}}catch(e){}});}catch(e){}return origSend.apply(this,arguments);};log("hook XHR instalado");}else{log("sin XMLHttpRequest en esta pagina");}}catch(e){log("hook XHR NO instalado: "+e);}function scanStorage(store,name){var total=0,cand=[];try{total=store.length;for(var i=0;i<store.length;i++){var k=null;try{k=store.key(i);}catch(e){continue;}if(k&&/access.?token|bearer|sp_?dc|auth/i.test(k)){cand.push(k);}}}catch(e){log("storage "+name+" ilegible: "+e);logIpc("storage-scan",name+" error="+e);return;}log("storage "+name+": "+total+" claves, "+cand.length+" candidatas ["+cand.slice(0,8).join(",")+"]");logIpc("storage-scan",name+" total="+total+" candidatas="+cand.length);for(var j=0;j<cand.length;j++){var v=null;try{v=store.getItem(cand[j]);}catch(e){continue;}if(!v){continue;}var tok=null;try{var o=JSON.parse(v);tok=(o&&(o.accessToken||o.access_token||o.token))||scanTextForToken(v);}catch(e){if(/access.?token|bearer/i.test(cand[j])&&v.length>=20&&v.length<5000){tok=v.trim();}else{tok=scanTextForToken(v);}}if(tok){report(tok,"storage:"+name+":"+cand[j]);}}}function diagCookies(){try{var ck="";try{ck=document.cookie||"";}catch(e){log("document.cookie ilegible: "+e);}var n=ck?ck.split(";").length:0;var hasDc=/(?:^|;\s*)sp_dc=/.test(ck);log("cookies legibles: "+n+" (sp_dc visible: "+(hasDc?"si":"no")+")");logIpc("cookies","count="+n+" sp_dc="+(hasDc?"si":"no"));}catch(e){log("diagCookies fallo: "+e);}}function mint(){try{if(location.hostname!=="open.spotify.com"){return;}mints++;fetch("/get_access_token?reason=transport&productType=web_player",{credentials:"include"}).then(function(r){if(!r.ok){if(mints%6===1){log("mint intento "+mints+": HTTP "+r.status);}return null;}return r.json().catch(function(){return null;});}).then(function(t){if(t&&t.accessToken){report(t.accessToken,"mint");}else if(mints%6===1){log("mint intento "+mints+": sin accessToken en respuesta");logIpc("mint-empty","intento="+mints);}}).catch(function(e){if(mints%6===1){log("mint intento "+mints+" fallo red: "+e);}});}catch(e){log("mint fallo: "+e);}}overlay("Esperando login...");diagCookies();mint();setInterval(function(){try{ensureFetchHook();var onPlayer=location.hostname==="open.spotify.com";if(onPlayer){try{scanStorage(window.localStorage,"local");}catch(e){log("localStorage fallo: "+e);}try{scanStorage(window.sessionStorage,"session");}catch(e){log("sessionStorage fallo: "+e);}mint();}heartbeats++;if(heartbeats%15===0){log("latido: req="+seenReq+" bearers="+seenBearer+" mints="+mints+" host="+location.hostname);logIpc("heartbeat","req="+seenReq+" bearers="+seenBearer+" mints="+mints+" host="+location.hostname);}}catch(e){log("tick fallo: "+e);}},4000);log("init ok: overlay + tick 4s armados");})();"#
    .to_string()
}

/// Diagnostic IPC message (`{__log, detail}`). `None` when it is a token.
pub fn parse_ipc_log(body: &str) -> Option<(String, String)> {
    let v: serde_json::Value = serde_json::from_str(body).ok()?;
    let kind = v.get("__log")?.as_str()?;
    let detail = v
        .get("detail")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string();
    Some((kind.to_string(), detail))
}

/// Parses the sniffer IPC message. Accepts `accessToken` or `token` (JWT or
/// opaque ≥20 chars), `expiresIn`/`expires_in` and `tokenType`/`token_type`;
/// ignores the extra `source` field. `None` when it carries no valid token.
pub fn parse_ipc_token(body: &str) -> Option<SpotifyToken> {
    let v: serde_json::Value = serde_json::from_str(body).ok()?;
    if v.get("__log").is_some() {
        return None;
    }
    let access_token = v
        .get("accessToken")
        .or_else(|| v.get("access_token"))
        .or_else(|| v.get("token"))
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .trim();
    if access_token.len() < 20 {
        return None;
    }
    let expires_in = v
        .get("expiresIn")
        .or_else(|| v.get("expires_in"))
        .and_then(|x| x.as_u64())
        .filter(|&n| n > 0)
        .unwrap_or(3600);
    let token_type = v
        .get("tokenType")
        .or_else(|| v.get("token_type"))
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("Bearer");
    let source = v
        .get("source")
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    Some(SpotifyToken {
        access_token: access_token.to_string(),
        expires_in,
        token_type: token_type.to_string(),
        source,
    })
}

/// Publishes the token to the daemon (`token-capture` validates, saves and
/// clears the pending `login-request`). Ok with the daemon body. `source` only
/// goes to the local log, never to the daemon.
///
/// With explicit timeouts: the global `ureq::post` has none and a hung
/// daemon would leave the IPC handler blocked forever (a window that
/// never closes without a trace). Failing loudly here: `Err` with the reason.
pub fn post_token_capture(api_port: u16, token: &SpotifyToken) -> Result<String, String> {
    post_token_capture_to(&capture_url(api_port), token)
}

/// Injectable variant (tests): POST to any URL with timeouts.
pub fn post_token_capture_to(url: &str, token: &SpotifyToken) -> Result<String, String> {
    let body = serde_json::json!({
        "accessToken": token.access_token,
        "expiresIn": token.expires_in,
        "tokenType": token.token_type,
    });
    let agent: ureq::Agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(std::time::Duration::from_secs(8)))
            .timeout_per_read(Some(std::time::Duration::from_secs(10)))
            .timeout_per_write(Some(std::time::Duration::from_secs(8)))
            .build(),
    );
    let mut resp = agent
        .post(url)
        .header("Content-Type", "application/json")
        .send_json(body)
        .map_err(|e| format!("POST {url}: {e}"))?;
    let text = resp
        .body_mut()
        .read_to_string()
        .map_err(|e| format!("leer respuesta: {e}"))?;
    // Robust success: JSON with `success:true`, not substring (the daemon may
    // reorder keys or add wrappers).
    let ok = serde_json::from_str::<serde_json::Value>(&text)
        .ok()
        .and_then(|v| v.get("success").and_then(|s| s.as_bool()))
        .unwrap_or(false);
    if !ok {
        return Err(format!("token-capture rechazado: {}", clip(&text, 200)));
    }
    Ok(text)
}

/// Trims a text for logs (never tokens: only used with errors).
fn clip(s: &str, max: usize) -> String {
    let mut out: String = s.chars().take(max).collect();
    if s.chars().count() > max {
        out.push('…');
    }
    out
}

/// Top-level keys of an IPC message (diagnostics without values: never the token).
pub fn ipc_keys(body: &str) -> Vec<String> {
    serde_json::from_str::<serde_json::Value>(body)
        .ok()
        .and_then(|v| v.as_object().map(|o| o.keys().cloned().collect()))
        .unwrap_or_default()
}

/// Helper diagnostics file: `<user-data>/logs/spotify-auth.log`
/// (Windows `%APPDATA%/BunDeck/data`, macOS `~/Library/Application
/// Support/BunDeck/data`, otherwise `~/.local/share/bundeck/data`).
pub fn auth_log_path() -> Option<std::path::PathBuf> {
    #[cfg(target_os = "windows")]
    {
        std::env::var_os("APPDATA").map(|base| {
            std::path::PathBuf::from(base)
                .join("BunDeck")
                .join("data")
                .join("logs")
                .join("spotify-auth.log")
        })
    }
    #[cfg(target_os = "macos")]
    {
        std::env::var_os("HOME").map(|base| {
            std::path::PathBuf::from(base)
                .join("Library")
                .join("Application Support")
                .join("BunDeck")
                .join("data")
                .join("logs")
                .join("spotify-auth.log")
        })
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let base = std::env::var_os("XDG_DATA_HOME").map(std::path::PathBuf::from).or_else(|| {
            std::env::var_os("HOME").map(|h| std::path::PathBuf::from(h).join(".local").join("share"))
        })?;
        Some(
            base.join("bundeck")
                .join("data")
                .join("logs")
                .join("spotify-auth.log"),
        )
    }
}

/// Appends a line to the diagnostics log (best-effort). The caller must NEVER
/// pass the token value: only `source` and length.
pub fn append_auth_log(line: &str) -> bool {
    let path = match auth_log_path() {
        Some(p) => p,
        None => return false,
    };
    if let Some(parent) = path.parent() {
        if std::fs::create_dir_all(parent).is_err() {
            return false;
        }
    }
    use std::io::Write;
    let mut opts = std::fs::OpenOptions::new();
    opts.create(true).append(true);
    match opts.open(&path).and_then(|mut f| {
        writeln!(f, "[{}] {line}", chrono_stamp())?;
        Ok::<(), std::io::Error>(())
    }) {
        Ok(()) => true,
        Err(_) => false,
    }
}

/// Simple timestamp with no dependencies (`chrono` is not in the crate).
fn chrono_stamp() -> String {
    match std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH) {
        Ok(d) => format!("{}", d.as_secs()),
        Err(_) => "?".to_string(),
    }
}

/// Milliseconds since epoch (for the POST throttle).
pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// POST retry brake: the SAME token is attempted at most
/// once every 10 s (the sniffer only reports changes, but reloads/rehydrates
/// may resend it); a DIFFERENT token is always tried immediately.
/// Avoids hammering the daemon when `token-capture` fails.
#[derive(Debug, Clone)]
pub struct PostThrottle {
    last_token: String,
    last_attempt_ms: u64,
}

impl PostThrottle {
    pub fn new() -> Self {
        Self {
            last_token: String::new(),
            last_attempt_ms: 0,
        }
    }

    pub fn should_try(&mut self, token: &str, now: u64) -> bool {
        if token != self.last_token || now.saturating_sub(self.last_attempt_ms) >= 10_000 {
            self.last_token = token.to_string();
            self.last_attempt_ms = now;
            true
        } else {
            false
        }
    }
}

impl Default for PostThrottle {
    fn default() -> Self {
        Self::new()
    }
}

/// Daemon port: `--api-port N`, else `PORT`, else 3001.
pub fn resolve_api_port(args: &[String]) -> u16 {
    if let Some(i) = args.iter().position(|a| a == "--api-port") {
        if let Some(v) = args.get(i + 1).and_then(|s| s.parse::<u16>().ok()) {
            return v;
        }
    }
    std::env::var("PORT")
        .ok()
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(3001)
}

/// Window timeout: `--timeout-secs N` (clamped to 30–3600), else 600 s.
pub fn resolve_timeout_secs(args: &[String]) -> u64 {
    if let Some(i) = args.iter().position(|a| a == "--timeout-secs") {
        if let Some(v) = args.get(i + 1).and_then(|s| s.parse::<u64>().ok()) {
            return v.clamp(30, 3600);
        }
    }
    600
}

#[cfg(test)]
mod tests {
    use super::*;

    /// End of HTTP headers: index of the first byte after `\r\n\r\n`.
    fn find_headers_end(buf: &[u8]) -> Option<usize> {
        buf.windows(4)
            .position(|w| w == b"\r\n\r\n")
            .map(|pos| pos + 4)
    }

    /// Content-Length from the headers (0 when absent/unreadable).
    fn content_length(headers: &[u8]) -> usize {
        let text = String::from_utf8_lossy(headers).to_lowercase();
        text.lines()
            .find_map(|line| {
                let (name, value) = line.split_once(':')?;
                (name.trim() == "content-length")
                    .then(|| value.trim().parse().unwrap_or(0))
            })
            .unwrap_or(0)
    }

    #[test]
    fn urls_apuntan_a_loopback_y_capture() {
        assert_eq!(daemon_base(3001), "http://127.0.0.1:3001");
        assert!(capture_url(3001).ends_with("/api/v1/plugins/spotify/token-capture"));
    }

    #[test]
    fn sniffer_trae_todas_las_estrategias_y_diagnostico() {
        let js = build_sniffer_js();
        // Guard + early init script (hooks before the app).
        assert!(js.contains("__ldSpotifySniffV2"));
        // (a) fetch + XHR interceptors with Authorization Bearer.
        assert!(js.contains("window.fetch=hookedFetch"));
        assert!(js.contains("XMLHttpRequest"));
        assert!(js.contains("authorization"));
        assert!(js.contains("bearer"));
        // (b) Storage sweep.
        assert!(js.contains("localStorage"));
        assert!(js.contains("sessionStorage"));
        assert!(js.contains("scanStorage"));
        // (c) Player mint with cookies.
        assert!(js.contains("get_access_token"));
        assert!(js.contains("credentials"));
        // Diagnostics: prefixed console + overlay + IPC heartbeat.
        assert!(js.contains(SNIFFER_LOG_TAG));
        assert!(js.contains("console.log"));
        assert!(js.contains("__ld-spotify-status"));
        assert!(js.contains("Esperando login"));
        assert!(js.contains("heartbeat"));
        // Re-entrancy guard: never intercepts its own requests
        // (`get_access_token` from the mint) and never re-wraps the app's fetch.
        assert!(js.contains("inHook"));
        assert!(js.contains("isOwnUrl"));
        assert!(js.contains("no-spotify"));
        // Re-hook after SPA navigations (keeping the native fetch).
        assert!(js.contains("ensureFetchHook"));
        assert!(js.contains("fetch nativo"));
        // Sampling + Bearer→candidate (new tokens only, no flooding).
        assert!(js.contains("Bearer NUEVO"));
        assert!(js.contains("fetch-req:"));
        assert!(js.contains("bearers-nuevos="));
        // Post-postMessage confirmation + silence in empty iframes.
        assert!(js.contains("ipc token enviado"));
        assert!(js.contains("if(location.hostname)"));
        // IPC + no daemon URLs (Rust does the POST).
        assert!(js.contains("window.ipc.postMessage"));
        assert!(!js.contains("http://127.0.0.1"));
        // No obvious leaks: the token only reaches the console masked.
        assert!(js.contains("...("));
    }

    #[test]
    fn parse_ipc_token_multi_formato() {
        // Classic mint response.
        let t = parse_ipc_token(r#"{"accessToken":"tok-1234567890abcdef","expiresIn":3600,"tokenType":"Bearer"}"#).unwrap();
        assert_eq!((t.expires_in, t.token_type.as_str()), (3600, "Bearer"));
        assert!(t.source.is_none());
        // snake_case + diagnostic source.
        let t = parse_ipc_token(r#"{"access_token":"tok-1234567890abcdef","expires_in":1800,"token_type":"Bearer","source":"storage:local:x"}"#).unwrap();
        assert_eq!((t.expires_in, t.source.as_deref()), (1800, Some("storage:local:x")));
        // JWT in the `token` field.
        let jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dummy-signature-1234567890";
        let t = parse_ipc_token(&format!(r#"{{"token":"{jwt}"}}"#)).unwrap();
        assert_eq!(t.access_token, jwt);
        assert_eq!((t.expires_in, t.token_type.as_str()), (3600, "Bearer"));
        // Log messages are NOT tokens.
        assert!(parse_ipc_token(r#"{"__log":"heartbeat","detail":"req=3"}"#).is_none());
        // Rejections: short / empty / not-json. Threshold: 19 chars out, 20 in.
        assert!(parse_ipc_token(r#"{"accessToken":"corto123"}"#).is_none());
        assert!(parse_ipc_token(r#"{"accessToken":"1234567890123456789"}"#).is_none());
        assert!(parse_ipc_token(r#"{"accessToken":"12345678901234567890"}"#).is_some());
        assert!(parse_ipc_token(r#"{}"#).is_none());
        assert!(parse_ipc_token("no-json").is_none());
    }

    #[test]
    fn parse_ipc_log_distinque_diagnostico() {
        let (kind, detail) = parse_ipc_log(r#"{"__log":"storage-scan","detail":"local total=12 candidatas=2"}"#).unwrap();
        assert_eq!((kind.as_str(), detail.as_str()), ("storage-scan", "local total=12 candidatas=2"));
        assert!(parse_ipc_log(r#"{"accessToken":"tok-1234567890abcdef"}"#).is_none());
        assert!(parse_ipc_log("no-json").is_none());
    }

    #[test]
    fn resolve_flags_y_exit_codes() {
        assert_eq!(resolve_api_port(&["--api-port".into(), "4001".into()]), 4001);
        assert_eq!(resolve_api_port(&[]), 3001);
        assert_eq!(resolve_timeout_secs(&["--timeout-secs".into(), "60".into()]), 60);
        assert_eq!(resolve_timeout_secs(&[]), 600);
        // Clamp 30–3600.
        assert_eq!(resolve_timeout_secs(&["--timeout-secs".into(), "5".into()]), 30);
        assert_eq!(resolve_timeout_secs(&["--timeout-secs".into(), "99999".into()]), 3600);
        // Distinct, stable codes.
        assert_eq!((EXIT_OK, EXIT_USER_CLOSED, EXIT_TIMEOUT, EXIT_SETUP_FAILED), (0, 1, 2, 3));
    }

    #[test]
    fn ipc_keys_no_expone_valores() {
        let keys = ipc_keys(r#"{"accessToken":"tok-secreto-1234567890","source":"fetch-res:x"}"#);
        assert_eq!(keys, vec!["accessToken".to_string(), "source".to_string()]);
        assert!(ipc_keys("no-json").is_empty());
    }

    /// Full fetch-res→IPC→parse→POST-OK path with a body like the real one
    /// from open.spotify.com (JSON with accessToken among more fields).
    #[test]
    fn camino_fetch_res_a_post_ok_con_daemon_mock() {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock");
        let port = listener.local_addr().unwrap().port();
        let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::<u8>::new()));
        let seen2 = seen.clone();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept");
            stream
                .set_read_timeout(Some(std::time::Duration::from_secs(10)))
                .unwrap();
            // Read until headers + full body (the POST may
            // arrive in several chunks).
            let mut raw = Vec::new();
            let mut buf = vec![0u8; 4096];
            loop {
                let n = stream.read(&mut buf).unwrap_or(0);
                if n == 0 {
                    break;
                }
                raw.extend_from_slice(&buf[..n]);
                let s = String::from_utf8_lossy(&raw).to_string();
                if let Some(hend) = s.find("\r\n\r\n") {
                    let len = s[..hend]
                        .lines()
                        .find_map(|l| {
                            l.strip_prefix("Content-Length:")
                                .or_else(|| l.strip_prefix("content-length:"))
                                .and_then(|v| v.trim().parse::<usize>().ok())
                        })
                        .unwrap_or(0);
                    if raw.len() >= hend + 4 + len {
                        break;
                    }
                }
                if raw.len() > 65536 {
                    break;
                }
            }
            *seen2.lock().unwrap() = raw;
            let body = r#"{"success":true,"pluginId":"spotify","expiresAt":"123"}"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(resp.as_bytes()).unwrap();
        });
        // Realistic body: nested accessToken among other fields + source.
        let token_value = "BQDp".to_string() + &"x".repeat(384);
        let ipc = format!(
            r#"{{"accessToken":"{token_value}","source":"fetch-res:open.spotify.com"}}"#
        );
        let token = parse_ipc_token(&ipc).expect("el token fetch-res debe parsear");
        assert_eq!(token.access_token.len(), 388);
        assert_eq!(token.source.as_deref(), Some("fetch-res:open.spotify.com"));
        let url = format!("http://127.0.0.1:{port}/api/v1/plugins/spotify/token-capture");
        let out = post_token_capture_to(&url, &token).expect("POST-OK contra el mock");
        assert!(out.contains("\"success\":true"));
        // The daemon received the POST with the 3 known fields (no source).
        let raw = String::from_utf8_lossy(&seen.lock().unwrap()).to_string();
        assert!(raw.starts_with("POST "));
        assert!(raw.contains(&token_value));
        assert!(raw.contains("\"expiresIn\""));
        assert!(!raw.contains("fetch-res"));
        server.join().unwrap();
    }

    #[test]
    fn post_rechazado_si_success_false() {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock");
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept");
            stream
                .set_read_timeout(Some(std::time::Duration::from_secs(10)))
                .unwrap();
            // Read the full request (headers + body per Content-Length):
            // a single read may bring only the headers and replying
            // early would cut the body (RST on Windows loopback).
            let mut buf = vec![0u8; 8192];
            let mut got = 0;
            let mut body_len = 0usize;
            let mut headers_done = false;
            while got < buf.len() {
                match stream.read(&mut buf[got..]) {
                    Ok(0) => break,
                    Ok(n) => {
                        got += n;
                        if !headers_done {
                            if let Some(pos) = find_headers_end(&buf[..got]) {
                                headers_done = true;
                                body_len = content_length(&buf[..pos]);
                            }
                        }
                        if headers_done {
                            if let Some(pos) = find_headers_end(&buf[..got]) {
                                if got - pos >= body_len {
                                    break;
                                }
                            }
                        }
                    }
                    Err(_) => break,
                }
            }
            let body = r#"{"error":"token inválido"}"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(resp.as_bytes()).unwrap();
        });
        let token = SpotifyToken {
            access_token: "tok-1234567890abcdef".to_string(),
            expires_in: 3600,
            token_type: "Bearer".to_string(),
            source: None,
        };
        let url = format!("http://127.0.0.1:{port}/api/v1/plugins/spotify/token-capture");
        let err = post_token_capture_to(&url, &token).expect_err("success:false debe fallar");
        assert!(err.contains("rechazado"));
        server.join().unwrap();
    }

    #[test]
    fn post_throttle_frena_reintentos_del_mismo_token() {
        let mut th = PostThrottle::new();
        assert!(th.should_try("tok-abc", 0));
        // Same token immediately: no.
        assert!(!th.should_try("tok-abc", 1_000));
        assert!(!th.should_try("tok-abc", 9_999));
        // Same token after 10 s: yes (backoff).
        assert!(th.should_try("tok-abc", 10_000));
        // Different token: always yes, and resets the brake.
        assert!(th.should_try("tok-xyz", 10_001));
        assert!(!th.should_try("tok-xyz", 11_000));
    }

    #[test]
    fn auth_log_path_apunta_al_data_dir() {
        let p = auth_log_path().expect("debería resolverse con HOME/APPDATA");
        assert!(p.ends_with("spotify-auth.log"));
        assert!(p.to_string_lossy().contains("logs"));
    }
}
