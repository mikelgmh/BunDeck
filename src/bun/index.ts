import { BrowserWindow, ApplicationMenu, Updater, Utils } from "electrobun/bun";
import Electrobun from "electrobun/bun";
import { startSpotifyLoginPolling } from "./spotify-login";
import { startLauncherServer } from "./launcher-server";
import { spawn, spawnSync, type ChildProcess } from "child_process";
import { existsSync, appendFileSync } from "fs";
import path from "path";

/**
 * HOST ROLE: Electrobun is dev-only for the daemon lifecycle.
 * In production/installed setups the canonical owner is the Rust launcher
 * (launcher/src/main.rs + monitor.rs: ensure_daemon_spawned /
 * shutdown_daemon, tray in launcher/src/tray.rs). This host does NOT spawn the
 * daemon in prod (see shouldHostManageDaemon) to avoid double daemons and
 * duplicated icons; it only supervises it in dev (`electrobun dev`).
 */

const DEV_MODE = process.env.DEV_MODE === "true" || process.env.NODE_ENV !== "production";

function log(msg: string) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  try { console.log(msg); } catch {}
  try {
    const root = path.join(import.meta.dir, "..", "..");
    appendFileSync(path.join(root, "electrobun-debug.log"), line);
  } catch {}
  try {
    appendFileSync("C:\\Temp\\electrobun.log", line);
  } catch {}
  try {
    appendFileSync(path.join(process.cwd(), "electrobun-debug.log"), line);
  } catch {}
}
// Canonical BUNDECK_* env.
function envCompat(name: string): string | undefined {
  return process.env[`BUNDECK_${name}`];
}
if (import.meta.main) {
  if (envCompat('HOST_TEST') !== '1') {
  log(`[electrobun] main.ts loaded cwd=${process.cwd()} execPath=${process.execPath} dir=${import.meta.dir} DEV=${DEV_MODE} isMain=${import.meta.main}`);
}
}

const API_PORT = Number(process.env.PORT || 3001);
const FRONTEND_PORT = Number(process.env.FRONTEND_PORT || 3002);
const WS_PORT = Number(process.env.WS_PORT || 3003);
// Localhost-only control API for the GPUI launcher (open window, updates).
const HOST_PORT = Number(process.env.HOST_PORT || 3031);

let daemonProcess: ChildProcess | null = null;
// Astro frontend in dev (electrobun dev brings it up; it does not exist in prod).
let frontendProcess: ChildProcess | null = null;
// Real panel URL (4321 in dev if Astro replies, otherwise 3002/views).
let dashboardUrl = `http://localhost:${FRONTEND_PORT}`;
// Shutdown guard (before-quit vetoes the first time, cleans up and retries).
let quitting = false;

async function isDaemonRunning(): Promise<boolean> {
  try {
    const res = await fetch(`http://localhost:${API_PORT}/health`, { signal: AbortSignal.timeout(800) } as any);
    return res.ok;
  } catch {
    return false;
  }
}

function findProjectRoot(): string {
  const candidates = [
    process.cwd(),
    path.join(import.meta.dir, "..", ".."),
    path.join(import.meta.dir, "..", "..", ".."),
    path.join(import.meta.dir, "..", "..", "..", ".."),
    path.join(import.meta.dir, "..", "..", "..", "..", ".."),
    path.join(import.meta.dir, "..", "..", "..", "..", "..", ".."),
    "C:\\Users\\mikel\\OneDrive\\Documents\\GitHub\\BunDeck",
  ];
  for (const c of candidates) {
    const p = path.join(c, "daemon", "src", "server.ts");
    const q = path.join(c, "electrobun.config.ts");
    if (existsSync(p) || existsSync(q)) return path.resolve(c);
  }
  return path.join(import.meta.dir, "..", "..");
}

/**
 * Should the host spawn/supervise the daemon? In prod the owner is the
 * Rust launcher: the host does not spawn, to avoid double daemons. Dev only
 * (or an explicit override) manages it.
 * - BUNDECK_HOST_MANAGE_DAEMON=1 forces it, =0 forbids it.
 * - BUNDECK_MANAGED=1 is set by the launcher when spawning (never duplicate).
 */
export function shouldHostManageDaemon(
  env: NodeJS.ProcessEnv = process.env,
  devMode: boolean = DEV_MODE,
): boolean {
  const hostManage = env.BUNDECK_HOST_MANAGE_DAEMON;
  if (hostManage === "1") return true;
  if (hostManage === "0") return false;
  if (env.BUNDECK_MANAGED === "1") return false;
  return devMode;
}

async function spawnDaemon(): Promise<void> {
  if (await isDaemonRunning()) {
    log(`[electrobun] Daemon ya corre en :${API_PORT}, no spawneo`);
    return;
  }
  if (!shouldHostManageDaemon()) {
    // Prod/installed: the Rust launcher owns the lifecycle
    // (ensure_daemon_spawned in launcher/src/monitor.rs). Do not spawn, to
    // avoid a double daemon; the launcher brings it up if needed.
    log(`[electrobun] Prod: no spawneo daemon (dueño: launcher Rust). Usa el launcher o bun run dev:daemon`);
    return;
  }
  log(`[electrobun] Spawneando daemon... API:${API_PORT} WS:${WS_PORT} Frontend:${FRONTEND_PORT}`);

  const projectRoot = findProjectRoot();
  const daemonEntry = path.join(projectRoot, "daemon", "src", "server.ts");
  if (!existsSync(daemonEntry)) {
    log(`[electrobun] No encuentro daemon entry: ${daemonEntry} (cwd=${process.cwd()} root=${projectRoot} dir=${import.meta.dir})`);
    return;
  }
  // Host bun: electrobun's bun is dist-win-x64/bun.exe, it lacks the project's natives.
  // Use the host's bun if it exists, otherwise fall back to "bun" on the PATH
  const hostBun = existsSync("C:\\Users\\mikel\\.bun\\bin\\bun.exe")
    ? "C:\\Users\\mikel\\.bun\\bin\\bun.exe"
    : process.env.BUN_PATH || "bun";
  log(`[electrobun] hostBun=${hostBun} projectRoot=${projectRoot} daemonEntry=${daemonEntry}`);

  try {
    if (DEV_MODE) {
      // Dev (electrobun dev): same as `bun run dev:daemon` (watch + no
      // embedded frontend; Astro serves the UI on :4321). Explicit LAN for
      // QR/phone (the daemon defaults to loopback only).
      const daemonDir = path.join(projectRoot, "daemon");
      daemonProcess = spawn(hostBun, ["run", "--watch", "src/server.ts"], {
        cwd: daemonDir,
        env: { ...process.env, DEV_MODE: "true", BUNDECK_BIND_LAN: process.env.BUNDECK_BIND_LAN ?? "1" },
        stdio: "inherit",
        shell: false,
        detached: false,
        windowsHide: true,
      });
    } else {
      daemonProcess = spawn(hostBun, ["run", "daemon/src/server.ts"], {
        cwd: projectRoot,
        env: { ...process.env, DEV_MODE: "false" },
        stdio: "inherit",
        shell: false,
        detached: false,
        windowsHide: true,
      });
    }
    daemonProcess.on("error", (e) => console.error("[electrobun] spawn error", e));
    daemonProcess.on("exit", (code) => console.log(`[electrobun] daemon exit code=${code}`));

    // Wait until it is ready
    for (let i = 0; i < 20; i++) {
      await new Promise(r => setTimeout(r, 500));
      if (await isDaemonRunning()) {
        console.log("[electrobun] Daemon listo");
        return;
      }
    }
    console.warn("[electrobun] Daemon no respondió a /health tras 10s");
  } catch (e) {
    console.error("[electrobun] spawnDaemon failed", e);
  }
}

async function isFrontendRunning(): Promise<boolean> {
  try {
    const res = await fetch(`http://localhost:4321`, { method: "HEAD", signal: AbortSignal.timeout(1500) } as any);
    return res.ok;
  } catch {
    return false;
  }
}

// `electrobun dev` also brings up the front (Astro). web uses npm, not bun
// (repo convention); on Windows npm is npm.cmd and a shell is required.
async function spawnFrontend(): Promise<void> {
  if (!DEV_MODE) return;
  if (await isFrontendRunning()) {
    log(`[electrobun] Front ya corre en :4321, no spawneo`);
    return;
  }
  const projectRoot = findProjectRoot();
  const webDir = path.join(projectRoot, "web");
  if (!existsSync(path.join(webDir, "package.json"))) {
    log(`[electrobun] No encuentro web/: ${webDir}`);
    return;
  }
  log(`[electrobun] Spawneando front (Astro dev en ${webDir})...`);
  try {
    frontendProcess = spawn(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "dev"], {
      cwd: webDir,
      env: { ...process.env },
      stdio: "inherit",
      shell: process.platform === "win32",
      detached: false,
      windowsHide: true,
    });
    frontendProcess.on("error", (e) => console.error("[electrobun] spawn front error", e));
    frontendProcess.on("exit", (code) => console.log(`[electrobun] front exit code=${code}`));

    for (let i = 0; i < 90; i++) {
      await new Promise(r => setTimeout(r, 1000));
      if (await isFrontendRunning()) {
        console.log("[electrobun] Front listo en :4321");
        return;
      }
      if (i % 10 === 9) log(`[electrobun] esperando front... (${i + 1}s)`);
    }
    console.warn("[electrobun] Front no respondió en :4321 tras 90s (sigo con fallback)");
  } catch (e) {
    console.error("[electrobun] spawnFrontend failed", e);
  }
}

function killTree(child: ChildProcess | null, label: string) {
  if (!child || child.exitCode !== null) return;
  try { child.kill(); } catch {}
  // On Windows, npm.cmd leaves grandchildren (npm -> node/astro) that kill() cannot reach:
  // taskkill /T kills the whole tree.
  if (process.platform === "win32" && typeof child.pid === "number") {
    try {
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true } as any);
    } catch {}
  }
  log(`[electrobun] ${label} detenido`);
}

// Ordered shutdown: front (dev) + daemon (always, spawned by us or not:
// the "Salir" tray item must close the daemon). Never blocks for more than ~6s.
export interface ShutdownDeps {
  fetchFn: (url: string, init?: any) => Promise<unknown>;
  killChild: (child: ChildProcess | null, label: string) => void;
  takeDaemon: () => ChildProcess | null;
  takeFrontend: () => ChildProcess | null;
  apiPort: number;
}

export async function shutdownAll(deps?: Partial<ShutdownDeps>): Promise<void> {
  const {
    fetchFn = fetch,
    killChild = killTree,
    takeDaemon = () => {
      const c = daemonProcess;
      daemonProcess = null;
      return c;
    },
    takeFrontend = () => {
      const c = frontendProcess;
      frontendProcess = null;
      return c;
    },
    apiPort = API_PORT,
  } = deps ?? {};
  // 1. Astro front (only exists if we spawned it in dev)
  killChild(takeFrontend(), "front");
  // 2. Daemon: via its own endpoint (replies instantly, dies in ~2s;
  // works even if the user started it on their own)...
  try {
    await fetchFn(`http://localhost:${apiPort}/api/v1/admin/shutdown`, {
      method: "POST",
      signal: AbortSignal.timeout(2000),
    } as any);
    log("[electrobun] shutdown del daemon solicitado por API");
  } catch {
    // No daemon listening: nothing to shut down via API
  }
  // ...and a direct kill of the child in case the endpoint was not enough.
  killChild(takeDaemon(), "daemon");
}

async function checkAppUpdate() {
  try {
    const info = await Updater.getLocalInfo();
    if (info.channel !== "stable") return { updateAvailable: false, updateReady: false };
    const res = await Updater.checkForUpdate();
    if (!res.updateAvailable) return { updateAvailable: false, updateReady: false };
    if (res.version && info.version && res.version === info.version) return { updateAvailable: false, updateReady: false };
    return { updateAvailable: true, updateReady: false, version: res.version };
  } catch {
    return { updateAvailable: false, updateReady: false };
  }
}

async function applyAppUpdate() {
  try {
    await Updater.downloadUpdate();
    const ready = Updater.updateInfo?.()?.updateReady ?? false;
    if (!ready) return { ok: false };
    await new Promise(r => setTimeout(r, 1000));
    await Updater.applyUpdate();
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

const LAUNCHER_EXE = process.platform === "win32" ? "bundeck-launcher.exe" : "bundeck-launcher";

/**
 * Locates the GPUI launcher binary (status window):
 * 1) BUNDECK_LAUNCHER override, 2) next to the host (installed),
 * 3) launcher/target/{release,debug} in dev. Null if absent.
 */
export function findLauncherBinary(envBin: string | undefined = process.env.BUNDECK_LAUNCHER): string | null {
  if (envBin && existsSync(envBin)) return envBin;
  const nextToHost = path.join(path.dirname(process.execPath), LAUNCHER_EXE);
  if (existsSync(nextToHost)) return nextToHost;
  const root = findProjectRoot();
  for (const profile of ["release", "debug"]) {
    const c = path.join(root, "launcher", "target", profile, LAUNCHER_EXE);
    if (existsSync(c)) return c;
  }
  return null;
}

export interface LauncherDeps {
  binary: string | null;
  spawnFn: (bin: string) => unknown;
  onLog: (msg: string) => void;
}

/**
 * Launches the GPUI mini-window detached. Returns true if launched: the caller
 * must then skip Electrobun's BrowserWindow (the launcher is the entry
 * UI and offers "Abrir panel").
 */
export function spawnLauncher(deps?: Partial<LauncherDeps>): boolean {
  const {
    binary = findLauncherBinary(),
    spawnFn = (bin: string) =>
      (spawn(bin, [], { detached: true, stdio: "ignore", shell: false, windowsHide: true } as any).unref?.() as unknown),
    onLog = log,
  } = deps ?? {};
  if (!binary) return false;
  try {
    spawnFn(binary);
    onLog(`[electrobun] Launcher GPUI lanzado (${binary}), se omite BrowserWindow`);
    return true;
  } catch (e) {
    onLog(`[electrobun] No se pudo lanzar el launcher GPUI: ${e}`);
    return false;
  }
}

let dashboardWin: any = null;

/**
 * Opens (or reuses) the dashboard BrowserWindow. Used by main() and exposed
 * by the Launcher API (__launcher/open-window) for the GPUI mini-window.
 */
export function openDashboardWindow(targetUrl: string): { opened: boolean; url?: string; reason?: string } {
  if (dashboardWin) return { opened: false, url: targetUrl, reason: "already-open" };
  const trackClose = (w: any) => {
    dashboardWin = w;
    try {
      // @ts-ignore
      w.on?.("close", () => {
        if (dashboardWin === w) dashboardWin = null;
        console.log("[electrobun] Ventana cerrada — daemon sigue en LAN");
      });
    } catch { /* noop */ }
  };
  try {
    const win = new BrowserWindow({
      title: "BunDeck",
      url: targetUrl,
      // Frameless: the native bar is replaced by <TitleBar/> (web).
      // Drag works with the .electrobun-webkit-app-region-drag class.
      titleBarStyle: "hidden",
      frame: { width: 1280, height: 800, x: 100, y: 100 },
    });
    trackClose(win);
    console.log(`[electrobun] Ventana creada OK url=${targetUrl}`);
    return { opened: true, url: targetUrl };
  } catch (e) {
    console.error("[electrobun] Error creando ventana con", targetUrl, e);
    try {
      const fallback = new BrowserWindow({
        title: "BunDeck",
        url: "views://mainview/index.html",
        titleBarStyle: "hidden",
        frame: { width: 1280, height: 800, x: 100, y: 100 },
      });
      trackClose(fallback);
      console.log("[electrobun] Ventana fallback views:// creada");
      return { opened: true, url: "views://mainview/index.html" };
    } catch (e2) {
      console.error("[electrobun] Fallback también falló:", e2);
      return { opened: false, url: targetUrl, reason: String(e2) };
    }
  }
}

async function main() {
  log(`[electrobun] main() DEV:${DEV_MODE} cwd:${process.cwd()} execPath:${process.execPath} dir=${import.meta.dir}`);

  await spawnDaemon();
  await spawnFrontend();

  // GPUI mini-window as the entry door: if it launches, Electrobun does not open
  // its BrowserWindow (avoids duplicate windows; menu/updater stay, and the
  // tray belongs to the launcher: see launcher/src/tray.rs).
  const launcherActive = spawnLauncher();

  // Short wait
  await new Promise(r => setTimeout(r, 500));

  try {
    ApplicationMenu.setApplicationMenu([
      {
        label: "BunDeck",
        submenu: [
          { label: "Abrir en navegador", click: () => Utils.openExternal(dashboardUrl) },
          { type: "separator" },
          { role: "quit", label: "Salir" },
        ],
      },
      {
        label: "Editar",
        submenu: [
          { role: "undo" }, { role: "redo" }, { type: "separator" },
          { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" },
        ],
      },
      {
        label: "Ayuda",
        submenu: [
          {
            label: "Buscar actualizaciones",
            click: async () => {
              const res: any = await checkAppUpdate();
              if (res.updateAvailable) {
                const ok = await applyAppUpdate();
                console.log("[electrobun] update", res, ok);
              } else {
                console.log("[electrobun] No hay actualizaciones");
              }
            },
          },
          { label: "Abrir DevTools", role: "toggleDevTools" },
        ],
      },
    ]);
  } catch (e) {
    console.error("[electrobun] Error menu:", e);
  }

  // Hybrid window: in electrobun dev, prefer views:// if there is no Astro dev
  // If the daemon serves http://localhost:3002, use that (LAN). Otherwise fall back to views://
  let targetUrl = `http://localhost:${FRONTEND_PORT}`;
  if (DEV_MODE) {
    try {
      const res = await fetch("http://localhost:4321", { method: "HEAD", signal: AbortSignal.timeout(500) } as any);
      if (res.ok) targetUrl = "http://localhost:4321";
    } catch {}
  }

  // Probe whether targetUrl replies; if not, use views:// (even in DEV, as an offline fallback)
  let useViewsFallback = false;
  try {
    const res = await fetch(targetUrl, { method: "HEAD", signal: AbortSignal.timeout(800) } as any);
    if (!res.ok) useViewsFallback = true;
  } catch {
    useViewsFallback = true;
  }
  if (useViewsFallback) {
    log(`[electrobun] target ${targetUrl} no responde, fallback a views://`);
    targetUrl = "views://mainview/index.html";
  }
  dashboardUrl = targetUrl;

  console.log(`[electrobun] Creando ventana → ${targetUrl}`);

  // No tray of its own: the tray is owned by the GPUI launcher (see
  // launcher/src/tray.rs). Clicking the icon -> opens the launcher mini-window;
  // its menu ("Abrir panel"/"Salir") governs it remotely via
  // this host's Launcher API (__launcher/*).

  if (launcherActive) {
    log("[electrobun] Ventana Electrobun omitida: el launcher GPUI es la UI de entrada");
  } else {
    openDashboardWindow(targetUrl);
  }

  // Control API for the GPUI launcher (control panel).
  // 127.0.0.1 only; if the port is taken (another host), carry on without it.
  // Also used by <TitleBar/> (web) for min/max/close of the frameless window.
  try {
    startLauncherServer(
      {
        openWindow: () => openDashboardWindow(dashboardUrl),
        checkUpdate: checkAppUpdate,
        applyUpdate: applyAppUpdate,
        windowMinimize: () => {
          try { dashboardWin?.minimize?.(); } catch { /* noop */ }
        },
        windowToggleMaximize: () => {
          try {
            if (!dashboardWin) return { maximized: false };
            if (dashboardWin.isMaximized?.()) {
              dashboardWin.unmaximize?.();
              return { maximized: false };
            }
            dashboardWin.maximize?.();
            return { maximized: true };
          } catch {
            return { maximized: false };
          }
        },
        windowClose: () => {
          try { dashboardWin?.close?.(); } catch { /* noop */ }
        },
        windowIsMaximized: () => {
          try { return !!dashboardWin?.isMaximized?.(); } catch { return false; }
        },
      },
      HOST_PORT,
    );
    log(`[electrobun] Launcher API en 127.0.0.1:${HOST_PORT}`);
  } catch (e) {
    log(`[electrobun] No se pudo abrir la Launcher API (:${HOST_PORT}): ${e}`);
  }

  process.on("SIGINT", async () => {
    quitting = true; // the later exit is no longer vetoed (already cleaned up here)
    await shutdownAll();
    process.exit(0);
  });
  process.on("beforeExit", () => {
    killTree(daemonProcess, "daemon");
    daemonProcess = null;
    killTree(frontendProcess, "front");
    frontendProcess = null;
  });

  // Ordered shutdown on ALL exit paths (tray "Salir", quit menu,
  // native close): veto the first before-quit, clean up and retry.
  // quitting stays true until exit: the second quit() is no longer vetoed.
  (Electrobun as any).events?.on?.("before-quit", (e: any) => {
    if (quitting) return; // second pass: let it exit
    quitting = true;
    try {
      e.response = { allow: false };
    } catch {}
    void shutdownAll()
      .catch((err) => console.error("[electrobun] shutdownAll failed", err))
      .finally(() => {
        Utils.quit();
      });
  });

  // Spotify login with no Client ID: the host polls login-request and opens
  // the official Web Player window to extract the token locally.
  // Does not interfere with tests (BUNDECK_HOST_TEST=1 never reaches main()).
  try {
    startSpotifyLoginPolling({ apiPort: API_PORT, BrowserWindowCtor: BrowserWindow as any, onLog: log });
  } catch (e) {
    console.error("[electrobun] Spotify polling no iniciado:", e);
  }

  console.log("[electrobun] Main listo, esperando...");
}

// Unconditional startup: the Electrobun launcher evaluates this file
// as a module (import.meta.main === false) and if main() is not started the app
// hangs with no window or logs. Tests set
// BUNDECK_HOST_TEST=1 and import dynamically so nothing starts.
if (envCompat('HOST_TEST') !== '1') {
  main().catch(e => console.error("[electrobun] Fatal en main():", e));
}
