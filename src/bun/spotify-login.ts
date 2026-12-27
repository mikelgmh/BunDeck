/**
 * Spotify login with no Client ID (local extraction via the Web Player).
 *
 * How it keeps the session alive for more than ~1h with no re-login:
 * the Web Player does NOT live off the access token (it expires in ~1h) but off the
 * session cookies (sp_dc/sp_key). With those cookies, the
 * `get_access_token` endpoint re-mints a fresh token when asked, with no
 * interaction. This module keeps a HIDDEN window holding the session and
 * a sniffer that re-publishes the token to the daemon every time it changes
 * (every 60s). Only if the cookies die is the window shown to the user.
 *
 * Why not an <iframe> in the dialog: accounts.spotify.com/open.spotify.com
 * send `X-Frame-Options: deny` (+ CSP `frame-ancestors 'none'`), so
 * any embedded iframe/webview stays blank and, even if it loaded,
 * SOP would block reading the token cross-origin. That is why a
 * top-level Electrobun BrowserWindow with the official Web Player is used.
 *
 * This module separates pure helpers (testable without Electrobun) from the
 * part that touches `BrowserWindow` (only runs in the real host).
 */
import { Session } from 'electrobun/bun';

export const SPOTIFY_WEB_PLAYER_URL = 'https://open.spotify.com';
export const SPOTIFY_TOKEN_PATH = '/get_access_token?reason=transport&productType=web_player';

/** Margin: renew when 5 min remain before expiry. */
export const SPOTIFY_REFRESH_SKEW_MS = 5 * 60_000;
/** Silent grace: try hidden before showing the window to the user. */
export const SPOTIFY_SILENT_GRACE_MS = 25_000;
/** If the hidden minter gets no token within 60s, the cookies are dead. */
export const SPOTIFY_MINTER_STALE_MS = 60_000;
/** Window open unsuccessfully for that long = abandoned: close and clean up. */
export const SPOTIFY_WINDOW_MAX_AGE_MS = 10 * 60_000;
/** A login request older than this counts as abandoned. */
export const SPOTIFY_LOGIN_TTL_MS = 15 * 60_000;
/** After the user closes the window, do not auto-reopen on this signal. */
export const SPOTIFY_RESIGNAL_COOLDOWN_MS = 5 * 60_000;

/** Daemon base URL (injectable in tests). */
export function daemonBase(apiPort: number): string {
  return `http://127.0.0.1:${apiPort}`;
}

export interface SpotifySessionCookie {
  name: string;
  value: string;
  domain?: string;
}

/**
 * MAIN PATH (robust): reads the Web Player's session cookies from
 * Electrobun's default session (the same one the login window uses).
 * It does not depend on JS injection or page timers: it works even if the
 * window is closed, hidden or with broken injection.
 * `sessionImpl` exists only for tests ({ cookies: { get(filter) } }).
 */
export function readSpotifySessionCookies(sessionImpl?: {
  cookies: { get: (filter: any) => any[] };
}): SpotifySessionCookie[] {
  try {
    const session = sessionImpl ?? Session.defaultSession;
    const cookies = session?.cookies?.get?.({ domain: 'open.spotify.com' });
    if (!Array.isArray(cookies)) return [];
    return cookies.filter(
      (c: any) => c && typeof c?.name === 'string' && typeof c?.value === 'string',
    );
  } catch {
    return [];
  }
}

/** Is there a live session? sp_dc is the Web Player's session cookie. */
export function hasSpotifySession(cookies: SpotifySessionCookie[]): boolean {
  return cookies.some((c) => c.name === 'sp_dc' && c.value.length > 10);
}

export interface MintedSpotifyToken {
  accessToken: string;
  expiresIn: number;
  tokenType: string;
}

/**
 * Re-mints a token with the session cookies (server-to-server call
 * from the host: no CORS, no webview, no interaction).
 */
export async function mintSpotifyTokenViaCookies(
  fetchFn: typeof fetch,
  cookies: SpotifySessionCookie[],
): Promise<MintedSpotifyToken | null> {
  const header = cookies
    .filter((c) => c.name && c.value)
    .map((c) => `${c.name}=${c.value}`)
    .join('; ');
  if (!header) return null;
  try {
    const res = await fetchFn(
      `https://open.spotify.com${SPOTIFY_TOKEN_PATH}`,
      {
        headers: {
          Cookie: header,
          Referer: 'https://open.spotify.com/',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
        },
      } as any,
    );
    if (!res?.ok) return null;
    const t = (await (res as any).json().catch(() => null)) as any;
    if (!t?.accessToken || typeof t.accessToken !== 'string') return null;
    const exp = Number(t.expiresIn ?? t.expires_in ?? 3600);
    return {
      accessToken: t.accessToken,
      expiresIn: Number.isFinite(exp) && exp > 0 ? Math.floor(exp) : 3600,
      tokenType: typeof t.tokenType === 'string' ? t.tokenType : 'Bearer',
    };
  } catch {
    return null;
  }
}

/** Publishes a token to the daemon (reuses token-capture). */
export async function postSpotifyTokenCapture(
  fetchFn: typeof fetch,
  apiPort: number,
  token: MintedSpotifyToken,
): Promise<boolean> {
  try {
    const res = await fetchFn(`${daemonBase(apiPort)}/api/v1/plugins/spotify/token-capture`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accessToken: token.accessToken,
        expiresIn: token.expiresIn,
        tokenType: token.tokenType,
      }),
    } as any);
    return !!res?.ok;
  } catch {
    return false;
  }
}

/**
 * Script injected into the Web Player window. Runs at the
 * https://open.spotify.com origin, so the fetch carries the session cookies.
 * Mints instantly and then every 10s; POSTs to the daemon ONLY when the
 * token changes (avoids constant writes and broadcasts). It does not close the
 * window: it must stay alive to renew. Exposes `__ldSpotifyNow()` to
 * force an on-demand mint from the host.
 * On accounts.spotify.com (login screen) it does nothing: it waits for the
 * redirect to open.spotify.com (the host re-injects after navigating).
 */
export function buildSpotifySnifferScript(apiPort: number): string {
  const captureUrl = `${daemonBase(apiPort)}/api/v1/plugins/spotify/token-capture`;
  return `(function(){if(window.__ldSpotifySniff)return;window.__ldSpotifySniff=true;var CAPTURE=${JSON.stringify(captureUrl)};var TOKEN_URL=${JSON.stringify(SPOTIFY_TOKEN_PATH)};var last="";function mint(){try{if(location.hostname!=='open.spotify.com')return;fetch(TOKEN_URL,{credentials:'include'}).then(function(r){if(!r.ok)return null;return r.json().catch(function(){return null;});}).then(function(t){if(!t||!t.accessToken||t.accessToken===last)return;last=t.accessToken;var exp=t.expiresIn||t.expires_in||3600;fetch(CAPTURE,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({accessToken:t.accessToken,expiresIn:exp,tokenType:t.tokenType||'Bearer'})}).catch(function(){});}).catch(function(){});}catch(e){}}window.__ldSpotifyNow=mint;mint();setInterval(mint,10000);})();`;
}

export interface LoginStatusResponse {
  pluginId: string;
  pending: boolean;
  requestedAt: string | null;
  configured: boolean;
  missing: string[];
}

export interface SettingsBundleResponse {
  configured?: boolean;
  values?: Record<string, any>;
}

/** Reads the daemon's pending-login state (polled by the host). */
export async function fetchSpotifyLoginStatus(
  fetchFn: typeof fetch,
  apiPort: number,
): Promise<LoginStatusResponse | null> {
  try {
    const res = await fetchFn(
      `${daemonBase(apiPort)}/api/v1/plugins/spotify/login-request`,
    );
    if (!res.ok) return null;
    return (await res.json()) as LoginStatusResponse;
  } catch {
    return null;
  }
}

/** Reads the daemon's settings bundle (configured + tokenExpiresAt). */
export async function fetchSpotifySettingsBundle(
  fetchFn: typeof fetch,
  apiPort: number,
): Promise<SettingsBundleResponse | null> {
  try {
    const res = await fetchFn(
      `${daemonBase(apiPort)}/api/v1/plugins/spotify/settings`,
    );
    if (!res.ok) return null;
    return (await res.json()) as SettingsBundleResponse;
  } catch {
    return null;
  }
}

/** Reads a generic daemon setting (e.g. loginDismissedAt). */export async function fetchSpotifyDaemonSetting(
  fetchFn: typeof fetch,
  apiPort: number,
  key: string,
): Promise<string | null> {
  try {
    const res = await fetchFn(
      `${daemonBase(apiPort)}/api/v1/settings?key=${encodeURIComponent(key)}`,
    );
    if (!res.ok) return null;
    const data = (await res.json()) as any;
    return typeof data?.value === 'string' ? data.value : null;
  } catch {
    return null;
  }
}

/** Writes a generic daemon setting (best-effort). */
export async function setSpotifyDaemonSetting(
  fetchFn: typeof fetch,
  apiPort: number,
  key: string,
  value: string,
): Promise<void> {
  try {
    await fetchFn(`${daemonBase(apiPort)}/api/v1/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, value }),
    } as any);
  } catch {
    /* best-effort */
  }
}

/** Clears the pending request (best-effort). */
export async function clearSpotifyLoginRequest(
  fetchFn: typeof fetch,
  apiPort: number,
): Promise<void> {
  try {
    await fetchFn(`${daemonBase(apiPort)}/api/v1/plugins/spotify/login-request`, {
      method: 'DELETE',
    } as any);
  } catch {
    /* best-effort */
  }
}

export type SpotifyWindowAction = 'none' | 'open-hidden' | 'open-visible' | 'show' | 'close';

export interface SpotifyWindowState {
  /** Is the stored token valid? */
  configured: boolean;
  /** Expiry epoch ms, or null if unknown (manual token). */
  expiresAtMs: number | null;
  /** Is there a pending login request? */
  pending: boolean;
  /** Is a Web Player window open? */
  winOpen: boolean;
  /** Is it hidden? */
  winHidden: boolean;
  /** Age of the open window (ms). */
  winAgeMs: number;
  nowMs: number;
}

/**
 * Pure decision of the window lifecycle (testable without Electrobun):
 * - First connect (no token + user request): VISIBLE entry
 *   window — the user expects to see something and may need to log in.
 * - Background renewal (expiring token): HIDDEN minter.
 *   If the cookies live, the sniffer re-mints on its own and nobody sees anything.
 * - Show only if hidden does not resolve it (dead cookies → manual login).
 * - Close once everything is fresh (saves a webview).
 */
export function decideSpotifyWindowAction(s: SpotifyWindowState): {
  action: SpotifyWindowAction;
  reason: string;
} {
  if (!s.configured) {
    if (!s.pending) return { action: 'none', reason: 'sin token y sin petición: espera al usuario' };
    if (!s.winOpen) return { action: 'open-visible', reason: 'primer connect: ventana visible de entrada' };
    if (s.winHidden && s.winAgeMs > SPOTIFY_SILENT_GRACE_MS) {
      return { action: 'show', reason: 'lo oculto no bastó: login manual necesario' };
    }
    return { action: 'none', reason: 'ventana ya abierta, dando margen silencioso' };
  }
  // Configured.
  const expiring =
    s.expiresAtMs !== null &&
    Number.isFinite(s.expiresAtMs) &&
    s.nowMs + SPOTIFY_REFRESH_SKEW_MS >= (s.expiresAtMs as number);
  if (expiring) {
    // Silent renewal is done by the tick via cookies BEFORE deciding.
    // If we are still here there is no readable session: do NOT open windows
    // from the background (they would startle the user and solve nothing).
    // The user reconnects explicitly when an action fails.
    return { action: 'none', reason: 'sin sesión legible: espera al usuario' };
  }
  if (s.winOpen) return { action: 'close', reason: 'token fresco: liberar la webview' };
  return { action: 'none', reason: 'todo fresco' };
}

export interface AuthWindowDeps {
  BrowserWindowCtor: any;
  apiPort: number;
  hidden?: boolean;
  onLog?: (msg: string) => void;
  /** Called when the user closes the window (so as not to reopen it). */
  onClose?: () => void;
}

/**
 * Opens the Web Player login window and injects the sniffer into it.
 * Returns the window for the caller to manage (or null if
 * Electrobun is unavailable, e.g. in tests or an external browser).
 */
export function openSpotifyLoginWindow(deps: AuthWindowDeps): any | null {
  const { BrowserWindowCtor, apiPort, hidden = false, onLog, onClose } = deps;
  try {
    if (typeof BrowserWindowCtor !== 'function') return null;
    const win = new BrowserWindowCtor({
      title: 'Conectar con Spotify — BunDeck',
      url: SPOTIFY_WEB_PLAYER_URL,
      frame: { width: 1024, height: 760, x: 120, y: 80 },
      // Untrusted remote content: sandbox if the host supports it.
      sandbox: true,
      ...(hidden ? { hidden: true } : {}),
    } as any);
    if (typeof onClose === 'function') {
      // If the user closes the window, do NOT reopen: the tick will know
      // via onClose (clears pending + marks dismissed).
      try {
        win?.on?.('close', onClose);
      } catch {
        /* no window events in this version */
      }
    }
    const inject = () => {
      try {
        win?.webview?.executeJavascript?.(buildSpotifySnifferScript(apiPort));
      } catch (e) {
        onLog?.(`[spotify-login] inject falló: ${String(e)}`);
      }
    };
    try {
      // Re-inject on every navigation (login -> open) because the context is lost.
      win?.webview?.on?.('did-navigate', inject);
      win?.webview?.on?.('did-commit-navigation', inject);
      win?.webview?.on?.('dom-ready', inject);
    } catch {
      /* window events unavailable in this version: carry on with the initial injection */
    }
    // The login→web-player navigation destroys the sniffer's timers, and
    // navigation events may not arrive: re-injecting on a timer is the
    // reliable path (the __ldSpotifySniff guard prevents duplicates).
    for (const ms of [2500, 7000, 15000, 30000, 60000, 120000]) {
      setTimeout(inject, ms);
    }
    onLog?.(`[spotify-login] ventana del Web Player abierta${hidden ? ' (oculta)' : ''}`);
    return win;
  } catch (e) {
    onLog?.(`[spotify-login] no se pudo abrir ventana: ${String(e)}`);
    return null;
  }
}

/** Forces an immediate mint in an already-open window. */
export function pokeSpotifyMinter(win: any): void {
  try {
    win?.webview?.executeJavascript?.(
      'if(window.__ldSpotifyNow)window.__ldSpotifyNow();',
    );
  } catch {
    /* best-effort */
  }
}

/**
 * Re-injects the full sniffer (idempotent thanks to the internal guard).
 * Late navigations (login with several attempts, redirects) destroy the
 * injected timers; the host tick restores them every few seconds
 * while the window stays open.
 */
export function reinjectSpotifySniffer(win: any, apiPort: number): void {
  try {
    win?.webview?.executeJavascript?.(buildSpotifySnifferScript(apiPort));
  } catch {
    /* best-effort */
  }
}

let spotifyPollTimer: ReturnType<typeof setInterval> | null = null;
let spotifyAuthWin: any | null = null;
let spotifyWinOpenedAt = 0;
let spotifyWinHidden = false;
/** The user closed the window by hand: do not reopen on stale signals. */
let spotifyUserClosedAt = 0;
/** Last accessToken published to the daemon (avoids repeated POSTs). */
let spotifyLastMinted = '';

function winAgeMs(): number {
  return spotifyWinOpenedAt > 0 ? Date.now() - spotifyWinOpenedAt : 0;
}

/**
 * Window open too long without getting a token (e.g. the `close` event
 * never arrived and the ref went stale, or injection fails): it is
 * considered abandoned and closed. Avoids the eternal `none` block.
 */
export function shouldReapStaleWindow(
  winOpen: boolean,
  ageMs: number,
  configured: boolean,
): boolean {
  return winOpen && !configured && ageMs > SPOTIFY_WINDOW_MAX_AGE_MS;
}

function closeSpotifyWin(onLog?: (msg: string) => void): void {
  try {
    spotifyAuthWin?.close?.();
  } catch (e) {
    onLog?.(`[spotify-login] close falló: ${String(e)}`);
  }
  spotifyAuthWin = null;
  spotifyWinOpenedAt = 0;
  spotifyWinHidden = false;
}

/**
 * Host loop: keeps the token fresh while the app stays open.
 *
 * Main path: session cookies (server-to-server, no windows).
 * The Web Player window only opens when there is NO session and the user
 * asked for it explicitly (click on "Conectar con Spotify"). Background signals
 * (auto-refresh) NEVER open visible windows.
 *
 * - No token + user request + live session → mints silently.
 * - No token + request + no session → visible login window.
 * - Token near expiry + session → re-mints silently.
 * - Everything fresh → close the webview to save resources.
 * Idempotent and safe to call several times.
 */
export function startSpotifyLoginPolling(opts: {
  fetchFn?: typeof fetch;
  apiPort: number;
  BrowserWindowCtor?: any;
  intervalMs?: number;
  onLog?: (msg: string) => void;
  /** Tests only: injects the session ({ cookies: { get() } }). */
  sessionImpl?: { cookies: { get: (filter: any) => any[] } };
  /** Tests only: runs one iteration with no interval created. */
  once?: boolean;
}): void {
  const {
    fetchFn = fetch,
    apiPort,
    BrowserWindowCtor,
    intervalMs = 5_000,
    onLog,
    sessionImpl,
    once = false,
  } = opts;
  const tick = async () => {
    try {
      const [bundle0, login, dismissedAt, autoReqAt] = await Promise.all([
        fetchSpotifySettingsBundle(fetchFn, apiPort),
        fetchSpotifyLoginStatus(fetchFn, apiPort),
        fetchSpotifyDaemonSetting(fetchFn, apiPort, 'plugin.spotify.loginDismissedAt'),
        fetchSpotifyDaemonSetting(fetchFn, apiPort, 'plugin.spotify.autoRefreshRequestedAt'),
      ]);
      const now = Date.now();
      let bundle = bundle0;
      let configured = bundle?.configured === true;
      let rawExp = Number(bundle?.values?.tokenExpiresAt);
      let expiresAtMs = Number.isFinite(rawExp) && rawExp > 0 ? rawExp : null;
      const requestedAt = Number(login?.requestedAt);
      const dismissedMs = Number(dismissedAt);
      const autoMs = Number(autoReqAt);
      const autoPending = Number.isFinite(autoMs) && now - autoMs < SPOTIFY_LOGIN_TTL_MS;
      // Effective EXPLICIT request: it exists, is recent (TTL) and posterior
      // to the last manual close (local or persisted). Closing the window
      // closes it DEFINITIVELY until the next click on "Conectar con Spotify".
      const pendingFresh =
        login?.pending === true &&
        Number.isFinite(requestedAt) &&
        now - requestedAt < SPOTIFY_LOGIN_TTL_MS &&
        !(Number.isFinite(dismissedMs) && dismissedMs >= requestedAt) &&
        requestedAt > spotifyUserClosedAt;
      const pending = pendingFresh;

      if (login?.pending === true && !pending) {
        // Stale request or user-dismissed: clear it so nothing
        // reopens (not even after host restarts in dev) and close orphans.
        await clearSpotifyLoginRequest(fetchFn, apiPort);
        if (spotifyAuthWin) closeSpotifyWin(onLog);
        onLog?.('[spotify-login] tick: petición obsoleta/descartada, limpiada');
        return;
      }

      // Hygiene: fresh token + hanging request → clear with no windows.
      if (configured && pending && !expiringSoon(expiresAtMs, now) && !spotifyAuthWin) {
        await clearSpotifyLoginRequest(fetchFn, apiPort);
      }

      // User manual close: local + persisted mark, clears pending.
      // Persists to the daemon to survive host restarts (dev).
      const handleUserClose = () => {
        spotifyUserClosedAt = Date.now();
        spotifyAuthWin = null;
        spotifyWinOpenedAt = 0;
        spotifyWinHidden = false;
        onLog?.('[spotify-login] ventana cerrada por el usuario: no se reabrirá sola');
        void clearSpotifyLoginRequest(fetchFn, apiPort);
        void setSpotifyDaemonSetting(
          fetchFn,
          apiPort,
          'plugin.spotify.loginDismissedAt',
          String(Date.now()),
        );
      };

      // MAIN PATH: live session → mint server-to-server, with no windows.
      // Covers: first connect with a prior session, expiry renewal and
      // background signals (401/expiry). Published only if the token changed.
      const cookies = readSpotifySessionCookies(sessionImpl);
      const sessionAlive = hasSpotifySession(cookies);
      const wantMint = !configured || expiringSoon(expiresAtMs, now) || autoPending;
      let mintedThisTick = false;
      if (wantMint && sessionAlive) {
        const token = await mintSpotifyTokenViaCookies(fetchFn, cookies);
        if (token && token.accessToken !== spotifyLastMinted) {
          const ok = await postSpotifyTokenCapture(fetchFn, apiPort, token);
          if (ok) {
            spotifyLastMinted = token.accessToken;
            mintedThisTick = true;
            // Refresh state: the capture already cleared pendings in the daemon.
            const fresh = await fetchSpotifySettingsBundle(fetchFn, apiPort);
            if (fresh) {
              bundle = fresh;
              configured = bundle?.configured === true;
              rawExp = Number(bundle?.values?.tokenExpiresAt);
              expiresAtMs = Number.isFinite(rawExp) && rawExp > 0 ? rawExp : null;
            }
            onLog?.('[spotify-login] token reacuñado vía sesión, sin ventanas');
          }
        } else if (token) {
          // Same token: the daemon already has it; nothing to do.
        }
      }

      // Anti-block: window open too long without success (e.g. the
      // close event never arrived and the ref went stale) = abandoned.
      if (shouldReapStaleWindow(!!spotifyAuthWin, winAgeMs(), configured)) {
        onLog?.('[spotify-login] ventana huérfana: cerrando y limpiando');
        closeSpotifyWin(onLog);
        await clearSpotifyLoginRequest(fetchFn, apiPort);
        return;
      }

      const decision = decideSpotifyWindowAction({
        configured,
        expiresAtMs,
        pending,
        winOpen: !!spotifyAuthWin,
        winHidden: spotifyWinHidden,
        winAgeMs: winAgeMs(),
        nowMs: now,
      });

      if (!BrowserWindowCtor && decision.action !== 'none' && decision.action !== 'close') {
        return; // no host (tests/browser): the daemon keeps the pending request
      }
      // Window open: restore the sniffer in case a late navigation
      // killed its context (idempotent). Also forces an immediate mint.
      if (spotifyAuthWin) {
        reinjectSpotifySniffer(spotifyAuthWin, apiPort);
        pokeSpotifyMinter(spotifyAuthWin);
      }
      switch (decision.action) {
        case 'open-visible':
          if (!spotifyAuthWin) {
            spotifyAuthWin = openSpotifyLoginWindow({
              BrowserWindowCtor,
              apiPort,
              hidden: false,
              onLog,
              onClose: handleUserClose,
            });
            spotifyWinOpenedAt = Date.now();
            spotifyWinHidden = false;
          } else if (spotifyWinHidden) {
            try {
              spotifyAuthWin?.show?.() ?? spotifyAuthWin?.activate?.();
            } catch {
              /* if it cannot be shown, it will be shown on the next 'show' */
            }
            spotifyWinHidden = false;
          }
          pokeSpotifyMinter(spotifyAuthWin);
          break;
        case 'show':
          try {
            spotifyAuthWin?.show?.() ?? spotifyAuthWin?.activate?.();
          } catch {
            // If it cannot be shown, reopen visibly.
            closeSpotifyWin(onLog);
            spotifyAuthWin = openSpotifyLoginWindow({ BrowserWindowCtor, apiPort, onLog, onClose: handleUserClose });
            spotifyWinOpenedAt = Date.now();
            spotifyWinHidden = false;
          }
          spotifyWinHidden = false;
          break;
        case 'close':
          closeSpotifyWin(onLog);
          break;
        case 'none':
        default:
          // The hidden minter with a fresh token but the window still open due to
          // a recent request: let the next tick close it.
          break;
      }
      onLog?.(
        `[spotify-login] tick: ${decision.action} (${decision.reason}) sesion:${sessionAlive ? 'si' : 'no'}${mintedThisTick ? ' minted' : ''}`,
      );
    } catch (e) {
      onLog?.(`[spotify-login] tick falló: ${String(e)}`);
    }
  };
  if (once) {
    void tick();
    return;
  }
  if (spotifyPollTimer) return;
  spotifyPollTimer = setInterval(() => void tick(), intervalMs);
}

function expiringSoon(expiresAtMs: number | null, nowMs: number): boolean {
  return (
    expiresAtMs !== null &&
    Number.isFinite(expiresAtMs) &&
    nowMs + SPOTIFY_REFRESH_SKEW_MS >= (expiresAtMs as number)
  );
}

/** Tests only: resets the module state. */
export function __resetSpotifyLoginStateForTests(): void {
  if (spotifyPollTimer) {
    clearInterval(spotifyPollTimer);
    spotifyPollTimer = null;
  }
  spotifyAuthWin = null;
  spotifyWinOpenedAt = 0;
  spotifyWinHidden = false;
  spotifyUserClosedAt = 0;
  spotifyLastMinted = '';
}
