import { join } from 'path';
import { existsSync } from 'fs';

function parsePort(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

// Puertos centralizados — evita colisión WS vs Frontend (bug original ambos en 3002)
// API: 3001, WS: 3003, Frontend: 3002 (LAN accesible incluso con Electrobun)
export const API_PORT = parsePort(
  process.argv.find(arg => arg.startsWith('--port='))?.split('=')[1] || process.env.PORT,
  3001
);
export const WS_PORT = parsePort(process.env.WS_PORT, 3003);
export const FRONTEND_PORT = parsePort(
  process.argv.find(arg => arg.startsWith('--web-port='))?.split('=')[1] || process.env.FRONTEND_PORT,
  3002
);

export const DEV_MODE = process.env.DEV_MODE === 'true';
export const ELECTROBUN_MODE = process.env.ELECTROBUN === 'true' || !!process.env.ELECTROBUN_DATA_DIR;

// Env canónico BUNDECK_* (sin fallbacks legacy).
function envCompat(name: string): string | undefined {
  return process.env[`BUNDECK_${name}`];
}

// Bind de los Bun.serve del daemon (API, WS y frontend embebido).
// Seguro por defecto: solo loopback. Para LAN (QR del panel, móvil):
//   BUNDECK_BIND=0.0.0.0 (o BUNDECK_BIND_LAN=1)
// dev.sh y el launcher Rust ya ponen BUNDECK_BIND_LAN=1 al spawnear.
// Para forzar loopback aunque haya LAN: BUNDECK_BIND=127.0.0.1 (o BUNDECK_BIND_LAN=0).
// Solo se aceptan: '127.0.0.1', 'localhost', '::1', '0.0.0.0' (o BUNDECK_ALLOW_ANY_BIND=1
// para una IP concreta). El resto se degrada a loopback con aviso (fail-closed:
// un typo como BUNDECK_BIND=0.0.0 nunca debe abrir LAN).
function resolveBindHost(): string {
  const explicit = envCompat('BIND')?.trim();
  if (explicit) {
    const norm = explicit.toLowerCase();
    if (norm === '127.0.0.1' || norm === 'localhost' || norm === '::1' || norm === '0.0.0.0') return explicit;
    if (envCompat('ALLOW_ANY_BIND') === '1') return explicit;
    console.warn(`[config] BUNDECK_BIND="${explicit}" no reconocido: usando 127.0.0.1 (loopback). Valores válidos: 127.0.0.1, ::1, 0.0.0.0.`);
    return '127.0.0.1';
  }
  const lan = envCompat('BIND_LAN');
  if (lan === '1' || lan === 'true') return '0.0.0.0';
  return '127.0.0.1';
}
export const BIND_HOST = resolveBindHost();
if (process.env.BUNDECK_LOG_BIND === '1' || process.env.DEV_MODE === 'true') {
  console.log(`[config] BIND_HOST=${BIND_HOST}`);
}

// Data dir absoluto — compatible con Bun --compile y Electrobun.
//
// Canónico: %APPDATA%/BunDeck/data (instalado).
// En dev (<repo>/data) la ruta deriva del checkout.
// Migración pre-rebrand: si el dir canónico aún no tiene db.sqlite pero existe
// %APPDATA%/LibreDeck/data/db.sqlite (instalaciones anteriores al rename), se
// reutiliza ese dir para no arrancar con una DB vacía silenciosa.
function libreDeckLegacyDataDir(): string | null {
  try {
    let base: string | undefined;
    if (process.platform === 'win32') base = process.env.APPDATA || process.env.LOCALAPPDATA;
    else base = process.env.HOME ? join(process.env.HOME, '.local', 'share') : undefined;
    if (!base) return null;
    const dir = join(base, 'LibreDeck', 'data');
    return dir;
  } catch { return null; }
}

export function resolveDataDir(): string {
  const custom = envCompat('DATA_DIR');
  if (custom) return custom;
  if (process.env.ELECTROBUN_DATA_DIR) return join(process.env.ELECTROBUN_DATA_DIR, 'bundeck');
  // Electrobun: Utils.getDataPath() no disponible aquí, fallback a APPDATA
  const execPath = process.execPath || '';
  const isInstalled = execPath.includes('Program Files') || execPath.includes('Program Files (x86)') || execPath.includes('bundeck');
  if (isInstalled) {
    const base = process.env.APPDATA || process.env.LOCALAPPDATA || process.cwd();
    const canonical = join(base, 'BunDeck', 'data');
    // Solo si el canónico está vacío de DB y hay legado con datos: reutilizar
    // el legado evita la "DB vacía silenciosa" tras el rebrand.
    try {
      const legacy = libreDeckLegacyDataDir();
      if (
        legacy &&
        !existsSync(join(canonical, 'db.sqlite')) &&
        existsSync(join(legacy, 'db.sqlite'))
      ) return legacy;
    } catch { /* sin fs: canónico */ }
    return canonical;
  }
  // Dev: daemon/src -> ../../data (projectRoot/data) absoluto, no relativo
  return join(import.meta.dir, '..', '..', 'data');
}

export const config = {
  apiPort: API_PORT,
  wsPort: WS_PORT,
  frontendPort: FRONTEND_PORT,
  devMode: DEV_MODE,
  electrobunMode: ELECTROBUN_MODE,
} as const;
