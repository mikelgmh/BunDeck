/**
 * onboarding-detect — detección de apps/plugins para el wizard (Fase 1, 1.3).
 *
 * Allowlist CERRADA definida solo en el daemon: el cliente no puede pedir
 * rutas/comandos arbitrarios; aquí no se ejecuta nada derivado de input
 * externo. Cada plugin con señal declara cómo se le detecta:
 *   - process: nombre(s) de proceso en ejecución (un solo listado del SO,
 *     async con timeout corto; nunca bloquea el event loop ni por plugin),
 *   - binary: comando resuelto con Bun.which (sin spawn),
 *   - path: ruta conocida bajo carpetas del sistema (existsSync).
 * Severidad: process en ejecución > binary/path instalados. Sin entrada en
 * la allowlist ⇒ detected=null, signal='unknown' (nunca se inventa señal:
 * la mayoría de plugins son servicios web o funciones del sistema sin app
 * que detectar). Si el listado de procesos no está disponible y el plugin
 * solo declara process, el resultado es null/unknown (honesto), no false.
 *
 * `enabled` sale de la BD y `inUse` de escanear las acciones ya asignadas
 * en botones (pluginId, con respaldo en el prefijo de `type`): la
 * detección en sí NUNCA cambia enabled; solo la UI/finish aplica toggles
 * explícitos del usuario.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseService } from './db';
import { getNativeManifests } from './plugins/index';

export type DetectSignalKind = 'process' | 'binary' | 'path' | 'unknown';

export interface SignalDecl {
  process?: string[];
  processPrefix?: string[];
  binary?: string[];
  paths?: string[];
}

function steamPaths(env: Record<string, string | undefined>): string[] {
  const roots = [env['ProgramFiles(x86)'], env.ProgramFiles].filter(Boolean) as string[];
  return roots.map((r) => join(r, 'Steam', 'steam.exe'));
}

/** GOG Galaxy (W2): la ruta es GOG_DEFAULT_EXE de launchers-extra.plugin.ts:24. */
function gogPaths(env: Record<string, string | undefined>): string[] {
  const roots = [env['ProgramFiles(x86)'], env.ProgramFiles].filter(Boolean) as string[];
  return roots.map((r) => join(r, 'GOG Galaxy', 'GalaxyClient.exe'));
}

/** Allowlist de señales declaradas por plugin (solo built-ins conocidos). */
export const DETECT_SIGNAL_ALLOWLIST: Record<string, SignalDecl> = {
  obs: { process: ['obs64.exe', 'obs.exe', 'obs'], binary: ['obs'] },
  spotify: { process: ['spotify.exe', 'spotify'] },
  discord: { process: ['discord.exe', 'discord'] },
  steam: { process: ['steam.exe', 'steam'], paths: steamPaths(process.env) },
  // El propio plugin voicemeeter usa `tasklist IMAGENAME eq voicemeeter*`.
  voicemeeter: { processPrefix: ['voicemeeter'] },
  // El propio plugin shadowplay busca exactamente esta imagen.
  shadowplay: { process: ['nvidia share.exe'] },
  voicemod: { process: ['voicemod.exe', 'voicemod'] },
  blender: { binary: ['blender'] },
  photoshop: { process: ['photoshop.exe', 'photoshop'] },
  premiere: { process: ['adobe premiere pro.exe'] },
  davinci: { process: ['resolve.exe'] },
  // W2 (item 255): entradas nuevas SOLO con la señal que el propio plugin ya
  // usa en su código — verificado uno a uno, nada adivinado:
  // - docker-dev ejecuta el CLI `docker` (docker-dev.plugin.ts:35-46,301).
  'docker-dev': { binary: ['docker'] },
  // - git-deck ejecuta `git` (git-deck.plugin.ts:167).
  'git-deck': { binary: ['git'] },
  // - launchers-extra abre GOG Galaxy por su exe (launchers-extra.plugin.ts:24).
  'launchers-extra': { process: ['galaxyclient.exe'], paths: gogPaths(process.env) },
};

export interface PluginDetectResult {
  id: string;
  name: string;
  enabled: boolean;
  inUse: boolean;
  detected: boolean | null;
  signal: DetectSignalKind;
  signalAvailable: boolean;
  /**
   * W2 (item 255): «Te puede servir» — detectado de verdad (true) pero ni en
   * uso ni habilitado. Unknown/false nunca es sugerido; sugerir no habilita
   * nada por sí solo (la preselección sigue siendo enabled||inUse).
   */
  suggested: boolean;
}

export interface DetectDeps {
  /** Nombres de proceso en minúsculas; null = listado no disponible. */
  listProcessNames?: () => Promise<string[] | null>;
  whichBinary?: (cmd: string) => string | null;
  pathExists?: (p: string) => boolean;
  /** Timeout del listado (ms); el default real se autoprotege con 2500. */
  timeoutMs?: number;
}

const PROCESS_LIST_TIMEOUT_MS = 2500;

async function runProcessList(spawnCmd: string[]): Promise<string[] | null> {
  try {
    const proc = Bun.spawn({ windowsHide: true, cmd: spawnCmd, stdio: ['ignore', 'pipe', 'pipe'] } as any);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        try { (proc as any).kill?.(); } catch { /* noop */ }
        reject(new Error('process list timeout'));
      }, PROCESS_LIST_TIMEOUT_MS);
    });
    try {
      const out = await Promise.race([new Response(proc.stdout).text(), timeout]);
      const code = await proc.exited;
      if (timer) clearTimeout(timer);
      if (code !== 0) return null;
      return parseProcessList(String(out), spawnCmd[0]);
    } catch {
      if (timer) clearTimeout(timer);
      return null;
    }
  } catch {
    return null;
  }
}

function parseProcessList(out: string, cmd0: string): string[] {
  const names: string[] = [];
  for (const line of String(out).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let name = trimmed;
    if (cmd0 === 'tasklist') {
      // CSV: "Image Name","PID",... — primera columna entre comillas.
      const m = /^"([^"]+)"/.exec(trimmed);
      if (!m) continue;
      name = m[1];
    } else {
      // ps -Ao comm=: ruta posible; nos quedamos con el basename.
      name = trimmed.split(/[\\/]/).pop() ?? trimmed;
    }
    if (name) names.push(name.toLowerCase());
  }
  return names;
}

export async function defaultListProcessNames(): Promise<string[] | null> {
  if (process.platform === 'win32') return runProcessList(['tasklist', '/FO', 'CSV', '/NH']);
  return runProcessList(['ps', '-Ao', 'comm=']);
}

function collectUsedPluginIds(db: DatabaseService): Set<string> {
  const used = new Set<string>();
  const visitAction = (a: any, depth: number) => {
    if (!a || typeof a !== 'object' || depth > 4) return;
    if (typeof a.pluginId === 'string' && a.pluginId) used.add(a.pluginId);
    if (typeof a.type === 'string' && a.type.includes('.')) {
      const prefix = a.type.split('.')[0];
      if (prefix) used.add(prefix);
    }
    const nested = a.parameters?.actions;
    if (Array.isArray(nested)) for (const n of nested) visitAction(n, depth + 1);
  };
  try {
    for (const profile of db.getProfiles()) {
      for (const page of db.getPagesByProfile(profile.id)) {
        for (const btn of db.getButtonsByPage(page.id) as any[]) {
          const actions = (btn as any)?.data?.actions;
          if (Array.isArray(actions)) for (const a of actions) visitAction(a, 0);
        }
      }
    }
  } catch { /* BD a medio inicializar: inUse vacío es honesto */ }
  return used;
}

export function evaluateDetectSignal(
  pluginId: string,
  deps: Required<DetectDeps>,
  processNames: string[] | null,
): Pick<PluginDetectResult, 'detected' | 'signal' | 'signalAvailable'> {
  const decl = DETECT_SIGNAL_ALLOWLIST[pluginId];
  if (!decl) return { detected: null, signal: 'unknown', signalAvailable: false };

  let sawDefinitiveFalse = false;
  let strongestFalseSignal: DetectSignalKind = 'unknown';

  if (decl.process?.length || decl.processPrefix?.length) {
    if (processNames != null) {
      const exact = new Set((decl.process ?? []).map((n) => n.toLowerCase()));
      const prefixes = (decl.processPrefix ?? []).map((n) => n.toLowerCase());
      const hit = processNames.some(
        (n) => exact.has(n) || prefixes.some((p) => n.startsWith(p)),
      );
      if (hit) return { detected: true, signal: 'process', signalAvailable: true };
      sawDefinitiveFalse = true;
      strongestFalseSignal = 'process';
    }
  }
  if (decl.binary?.length) {
    if (decl.binary.some((cmd) => {
      try { return !!deps.whichBinary(cmd); } catch { return false; }
    })) {
      return { detected: true, signal: 'binary', signalAvailable: true };
    }
    sawDefinitiveFalse = true;
    if (strongestFalseSignal === 'unknown') strongestFalseSignal = 'binary';
  }
  if (decl.paths?.length) {
    if (decl.paths.some((p) => {
      try { return !!deps.pathExists(p); } catch { return false; }
    })) {
      return { detected: true, signal: 'path', signalAvailable: true };
    }
    sawDefinitiveFalse = true;
    if (strongestFalseSignal === 'unknown') strongestFalseSignal = 'path';
  }

  if (sawDefinitiveFalse) {
    return { detected: false, signal: strongestFalseSignal, signalAvailable: true };
  }
  // Declarada pero indeterminable ahora (p. ej. listado de procesos caído
  // y sin binary/path): honesto unknown, nunca un false inventado.
  return { detected: null, signal: 'unknown', signalAvailable: true };
}

/**
 * Detección completa: solo plugins built-in del código (allowlist cerrada
 * vía getNativeManifests), con enabled/inUse de la BD. Un único listado de
 * procesos para todos; el resto son comprobaciones sin spawn.
 */
export async function buildOnboardingDetection(
  db: DatabaseService,
  deps: DetectDeps = {},
): Promise<{ plugins: PluginDetectResult[] }> {
  const resolved: Required<DetectDeps> = {
    listProcessNames: deps.listProcessNames ?? defaultListProcessNames,
    whichBinary: deps.whichBinary ?? ((cmd: string) => {
      try { return (Bun as any).which?.(cmd) ?? null; } catch { return null; }
    }),
    pathExists: deps.pathExists ?? ((p: string) => existsSync(p)),
  };

  let processNames: string[] | null = null;
  try {
    const timeoutMs = deps.timeoutMs ?? 3000;
    processNames = await Promise.race([
      resolved.listProcessNames(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
    ]);
  } catch {
    processNames = null;
  }

  const enabledById = new Map<string, boolean>();
  try {
    for (const row of db.getPlugins() as any[]) {
      if (row?.id) enabledById.set(String(row.id), Number(row.enabled) === 1);
    }
  } catch { /* sin filas: enabled=false honesto */ }
  const used = collectUsedPluginIds(db);

  const plugins: PluginDetectResult[] = [];
  for (const manifest of getNativeManifests() as any[]) {
    const id = String(manifest?.id ?? '');
    if (!id) continue;
    const evaluated = evaluateDetectSignal(id, resolved, processNames);
    const enabled = enabledById.get(id) ?? false;
    const inUse = used.has(id);
    plugins.push({
      id,
      name: typeof manifest?.name === 'string' && manifest.name ? manifest.name : id,
      enabled,
      inUse,
      ...evaluated,
      suggested: evaluated.detected === true && !inUse && !enabled,
    });
  }
  return { plugins };
}
