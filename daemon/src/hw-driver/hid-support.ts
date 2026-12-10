/**
 * Soporte HID externo (carpeta `hid/` shipped junto al daemon).
 *
 * Contexto: `bun build --compile` NO incrusta addons nativos `.node`. El
 * `import('@elgato-stream-deck/node')` empaquetado resuelve `node-hid` contra
 * la ruta ABSOLUTA de la máquina de build (ver `pkg-prebuilds/bindings` con
 * `__dirname` del bundle); en producción esa ruta no existe, el import lanza
 * y el driver quedaba en "modo sin hardware" silencioso.
 *
 * Estrategia (sin depender del cwd, que el launcher no fija al spawnear):
 *  1. Intentar el import empaquetado (funciona en dev, donde node_modules
 *     existe en la ruta original).
 *  2. Fallback: cargar `@elgato-stream-deck/node` desde la carpeta `hid/`
 *     que viaja junto al exe (`versions/<ver>/hid/` en instalado gestionado,
 *     plano junto al exe en legacy, `daemon/hid/` en dev). La copia de
 *     `hid/node_modules` lleva los `require()` internos relativizados (los
 *     genera `daemon/scripts/collect-hid.mjs`), así que el resolver de Bun
 *     del binario compilado nunca tiene que resolver especificadores bare:
 *     solo rutas absolutas/relativas, que sí funcionan en `--compile`.
 *
 * Estados (visibles vía `getHidStatus()`, servidos en `/health` y
 * `GET /api/v1/devices/streamdeck/status`):
 *  - (a) binding cargado pero sin dispositivo → `listStreamDecks()` devuelve
 *    `[]` SIN lanzar. Es un estado válido, no "sin soporte".
 *  - (b) binding ausente (módulo no encontrado / `.node` ilegible) → el
 *    import lanza. Solo este caso es "sin soporte HID".
 */

import { dirname, join, basename } from 'node:path';
import { existsSync } from 'node:fs';
import { managedVersionSubdir } from '../managed-layout';

export type HidOrigin = 'bundled' | 'external-hid' | 'none';
export type HidErrorKind = 'missing-binding' | 'usb-error';

export interface HidStatus {
  /** true si el binding nativo cargó (haya o no hardware conectado). */
  available: boolean;
  /** De dónde salió el módulo cargado. */
  origin: HidOrigin;
  /** Solo cuando available=false: causa clasificada. */
  error?: HidErrorKind;
  /** Mensaje original (truncado) para diagnóstico. */
  detail?: string;
}

const ELGATO_ENTRY = join('node_modules', '@elgato-stream-deck', 'node', 'dist', 'index.js');
const NODELIB_ENTRY = join('node_modules', '@elgato-stream-deck', 'node-lib', 'dist', 'lib.js');

/** Nombres de runtime que indican "ejecutable compilado", no `bun run`. */
function looksStandalone(execPath: string): boolean {
  const base = basename(execPath).toLowerCase();
  return base !== '' && base !== 'bun' && base !== 'bun.exe' && base !== 'node' && base !== 'node.exe';
}

/**
 * Directorios `hid/` candidatos, en orden de preferencia. Puros (sin FS).
 * Nunca usa `process.cwd()`: el launcher spawnea el daemon heredando su
 * propio cwd (raíz de instalación o donde arrancó), no el versionado.
 */
export function candidateHidDirs(opts: {
  execPath: string;
  /** `import.meta.dir` del llamador (ruta real en dev, virtual en --compile). */
  sourceDir: string;
}): string[] {
  const out: string[] = [];
  const push = (d: string) => {
    if (d && !out.includes(d)) out.push(d);
  };
  // Shim estable anti-firewall (exe en la raíz de instalación): el `hid/`
  // versionado ya no está junto al exe; se resuelve vía `active.json` y
  // manda sobre el resto (es el payload del update). Null en dev/plano.
  try {
    const managed = managedVersionSubdir('hid', opts.execPath);
    if (managed) push(managed);
  } catch { /* sin layout gestionado: solo exe + fuentes */ }
  // Junto al exe: cubre `versions/<ver>/hid/` (gestionado) y plano (legacy).
  if (looksStandalone(opts.execPath)) push(join(dirname(opts.execPath), 'hid'));
  // Árbol de fuentes (dev): daemon/src/hw-driver -> daemon/hid.
  // En binarios `--compile` import.meta.dir es virtual (B:/~BUN/…): inútil.
  if (opts.sourceDir && !/[~$]bun/i.test(opts.sourceDir)) {
    push(join(opts.sourceDir, '..', '..', 'hid'));
  }
  return out;
}

/** ¿Existe el entry de Elgato dentro de `hidDir`? (inyecta `existsSync` en tests). */
export function hidEntryFor(
  hidDir: string,
  exists: (p: string) => boolean = existsSync,
): { hidDir: string; entry: string } | null {
  const entry = join(hidDir, ELGATO_ENTRY);
  try {
    if (exists(entry)) return { hidDir, entry };
  } catch {
    /* sin acceso: como si no existiera */
  }
  return null;
}

/** Entry de node-lib (encodeJPEG) dentro de `hidDir`. */
export function hidNodeLibEntryFor(
  hidDir: string,
  exists: (p: string) => boolean = existsSync,
): string | null {
  const entry = join(hidDir, NODELIB_ENTRY);
  try {
    if (exists(entry)) return entry;
  } catch {
    /* noop */
  }
  return null;
}

/** Primer candidato con entry válido, o null. */
export function findHidEntry(
  candidates: string[],
  exists: (p: string) => boolean = existsSync,
): { hidDir: string; entry: string } | null {
  for (const dir of candidates) {
    const found = hidEntryFor(dir, exists);
    if (found) return found;
  }
  return null;
}

/**
 * Clasifica el error de carga del módulo:
 *  - 'missing-binding': el `.node`/paquete no existe (caso (b), sin soporte).
 *  - 'usb-error': el binding cargó pero falló algo USB/permisos (reintentable).
 */
export function classifyHidModuleError(err: unknown): HidErrorKind {
  const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  if (
    /cannot find (module|package)\b/i.test(msg) ||
    /failed to find binding/i.test(msg) ||
    /module_not_found/i.test(msg) ||
    /ENOENT/i.test(msg) ||
    /no such file/i.test(msg) ||
    /no encontrado/i.test(msg) ||
    /not found/i.test(msg)
  ) {
    return 'missing-binding';
  }
  return 'usb-error';
}

function truncate(s: string, n = 300): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

// ---- Estado en memoria (sin SQL: es diagnóstico del proceso, no dato) ----

let hidStatus: HidStatus = { available: false, origin: 'none' };

export function getHidStatus(): HidStatus {
  return { ...hidStatus };
}

export function setHidStatus(patch: Partial<HidStatus>): HidStatus {
  hidStatus = { ...hidStatus, ...patch };
  return getHidStatus();
}

/** Solo tests: vuelve al estado inicial. */
export function resetHidStatus(): void {
  hidStatus = { available: false, origin: 'none' };
}

/** Mensaje legible para logs cuando no hay soporte HID. */
export function hidUnavailableMessage(status: HidStatus = hidStatus): string {
  if (status.available) return 'HID disponible';
  const where =
    status.error === 'missing-binding'
      ? 'binding nativo no encontrado (falta hid/ junto al exe o instalación sin soporte USB)'
      : 'error USB al inicializar el binding';
  return `Sin soporte HID: ${where}${status.detail ? ` — ${truncate(status.detail, 160)}` : ''}`;
}
