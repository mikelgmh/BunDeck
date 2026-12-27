/**
 * Seed profiles: `default`, `work` and `gaming`.
 *
 * - Created automatically (with 5 screens each) if they do not exist.
 * - They CAN be deleted: deleting one sets `<id>.dismissed=1` and it does not
 *   get recreated on its own (the user's decision is respected). If the user
 *   creates another profile with the same name, it is managed again.
 * - Screens per profile (one per Stream Deck size + free panel):
 *   1. `Deck 5x3` (classic 5×3)
 *   2. `Mini 3x2` (classic 3×2)
 *   3. `Neo 4x2` (classic 4×2)
 *   4. `XL 8x4` (classic 8×4)
 *   5. `Panel libre` (gridstack 8×4) — demos with large widgets.
 * - Each profile has its own harmonious palette (color encodes FUNCTION):
 *   - Default (neutral): muted slates and indigos.
 *   - Work (sober/productivity): sober slate blues + teal + amber.
 *   - Gaming (vivid/readable neon): deep saturated backgrounds with white text.
 * - Idempotent: only creates what is missing and only seeds buttons into empty
 *   pages (never overwrites user edits).
 *
 * Local reset: `./dev.sh clean` (deletes `data/db.sqlite*`) or
 * `POST /api/v1/admin/reset` (factory reset: recreates the 3 profiles).
 *
 * Seed language (ES/EN):
 * - The effective locale comes from `resolveSeedLocale`: the
 *   `ui.language` setting (which the frontend persists via `POST /api/v1/settings` when
 *   the language is changed in Settings; the legacy `ui.locale` is also accepted)
 *   → OS locale (`LANG`/`Intl`) → `'en'` (by default; issue #3: on
 *   English installs the seed no longer comes out in Spanish).
 *   `ensureDefaultProfile(db, { locale })` lets you force it
 *   (tests and reset).
 * - Specs are authored in Spanish (source) and `buildSeedSpecs(locale)`
 *   translates them to English with the `SEED_EN` dict (exact string
 *   match: page names, descriptions, labels, textTop/Bottom,
 *   demo texts for `type-text`/pomodoro and example OBS scene/source
 *   names). Profile/page ids, icons, URLs, hotkeys and action
 *   types do NOT change.
 * - Never re-translated or overwritten: existing pages/buttons are
 *   kept as-is (only empty pages are filled) and changing the language
 *   in Settings does NOT rewrite already-created profiles. To get the
 *   seed in another language: change the language (it is saved in
 *   `ui.language`) and do a factory reset (the reset preserves `ui.language`).
 * - Freshly created profiles carry `data.seed = { v, locale }`
 *   (`SEED_I18N_VERSION` version): a stamp so existing DBs are not
 *   re-translated or duplicated (legacy ones, un-stamped, are respected).
 */
import type { DatabaseService } from './db';

export const DEFAULT_PROFILE_ID = 'default';
export const DEFAULT_DECK_PAGE_ID = 'default-page-deck';
export const DEFAULT_MINI_PAGE_ID = 'default-page-mini';
export const DEFAULT_NEO_PAGE_ID = 'default-page-neo';
export const DEFAULT_XL_PAGE_ID = 'default-page-xl';
export const DEFAULT_FREE_PAGE_ID = 'default-page-libre';
export const DEFAULT_DISMISSED_KEY = 'default.dismissed';

export const WORK_PROFILE_ID = 'work';
export const WORK_DECK_PAGE_ID = 'work-page-deck';
export const WORK_MINI_PAGE_ID = 'work-page-mini';
export const WORK_NEO_PAGE_ID = 'work-page-neo';
export const WORK_XL_PAGE_ID = 'work-page-xl';
export const WORK_FREE_PAGE_ID = 'work-page-libre';
export const WORK_DISMISSED_KEY = 'work.dismissed';

export const GAMING_PROFILE_ID = 'gaming';
export const GAMING_DECK_PAGE_ID = 'gaming-page-deck';
export const GAMING_MINI_PAGE_ID = 'gaming-page-mini';
export const GAMING_NEO_PAGE_ID = 'gaming-page-neo';
export const GAMING_XL_PAGE_ID = 'gaming-page-xl';
export const GAMING_FREE_PAGE_ID = 'gaming-page-libre';
export const GAMING_DISMISSED_KEY = 'gaming.dismissed';

/** Profiles managed by the seed (first startup + factory reset). */
export const SEED_PROFILE_IDS = [DEFAULT_PROFILE_ID, WORK_PROFILE_ID, GAMING_PROFILE_ID] as const;

/** Setting that stamps the migration of legacy stamps to `si:` (once only). */
export const DEFAULT_BRANDICONS_MIGRATION_KEY = 'default.brandicons_si_v1';

// ---------------------------------------------------------------------------
// Seed language (ES/EN). See the file header for the contract.
// ---------------------------------------------------------------------------

/** Locales supported by the seed. English via dict, Spanish = source. */
export type SeedLocale = 'es' | 'en';
export const SUPPORTED_SEED_LOCALES: ReadonlyArray<SeedLocale> = ['es', 'en'];

/** Seed i18n version: stamped into `profile.data.seed` on creation. */
export const SEED_I18N_VERSION = 2;

/** Settings (in priority order) from which the seed locale is read. */
export const SEED_LOCALE_SETTING_KEYS = ['ui.language', 'ui.locale'] as const;

/** Normalizes a BCP-47 tag («es-ES» → «es») if supported. */
export function normalizeSeedLocale(raw: unknown): SeedLocale | null {
  if (typeof raw !== 'string') return null;
  const base = raw.split('-')[0]?.trim().toLowerCase();
  return base === 'es' || base === 'en' ? base : null;
}

type SettingReader = { getSetting(key: string): string | null | undefined };

/**
 * Resolves the seed locale: `ui.language`/`ui.locale` setting → OS
 * locale (`LANG`/`LC_ALL`/`Intl`) → `'en'` (by default, issue #3).
 */
export function resolveSeedLocale(db?: SettingReader | null): SeedLocale {
  try {
    for (const key of SEED_LOCALE_SETTING_KEYS) {
      const hit = normalizeSeedLocale(db?.getSetting(key));
      if (hit) return hit;
    }
  } catch { /* no DB: fall through to the OS */ }
  try {
    const env = (globalThis as any)?.process?.env as Record<string, string | undefined> | undefined;
    const tag = env?.LC_ALL ?? env?.LC_MESSAGES ?? env?.LANG ?? null;
    const hit = normalizeSeedLocale(tag);
    if (hit) return hit;
  } catch { /* noop */ }
  try {
    const hit = normalizeSeedLocale(Intl.DateTimeFormat().resolvedOptions().locale);
    if (hit) return hit;
  } catch { /* no Intl: default to English */ }
  return 'en';
}

/**
 * ES→EN seed dict (exact match on the full string). Only
 * visible/demo texts; ids, icons, URLs, hotkeys and action types
 * stay intact (they are not dict keys).
 */
const SEED_EN: Record<string, string> = {
  // Profiles: descriptions (names are the ids, invariant).
  'Perfil por defecto de BunDeck': 'Default BunDeck profile',
  'Perfil de trabajo: pomodoro, reuniones y productividad': 'Work profile: pomodoro, meetings and productivity',
  'Perfil gaming: OBS, Discord, capturas y Steam': 'Gaming profile: OBS, Discord, captures and Steam',
  // Pages: name + descriptions.
  'Panel libre': 'Free Panel',
  'Pantalla para Stream Deck de 5×3: multimedia y streaming': '5×3 Stream Deck screen: multimedia and streaming',
  'Pantalla para Stream Deck Mini (3×2): esencial audio': 'Stream Deck Mini (3×2) screen: audio essentials',
  'Pantalla para Stream Deck Neo (4×2): productividad': 'Stream Deck Neo (4×2) screen: productivity',
  'Pantalla para Stream Deck XL (8×4): centro de control': 'Stream Deck XL (8×4) screen: control center',
  'Panel libre con demos y widgets grandes': 'Free panel with demos and large widgets',
  'Pantalla de trabajo 5×3: pomodoro, reuniones y atajos': 'Work 5×3 screen: pomodoro, meetings and shortcuts',
  'Pantalla de trabajo Mini (3×2): foco y reuniones': 'Work Mini (3×2) screen: focus and meetings',
  'Pantalla de trabajo Neo (4×2): foco y correo': 'Work Neo (4×2) screen: focus and mail',
  'Pantalla de trabajo XL (8×4): centro de productividad': 'Work XL (8×4) screen: productivity hub',
  'Panel libre de trabajo con widgets grandes': 'Work free panel with large widgets',
  'Pantalla gaming 5×3: directo, voz y juegos': 'Gaming 5×3 screen: live, voice and games',
  'Pantalla gaming Mini (3×2): voz y directo': 'Gaming Mini (3×2) screen: voice and live',
  'Pantalla gaming Neo (4×2): escenas y voz': 'Gaming Neo (4×2) screen: scenes and voice',
  'Pantalla gaming XL (8×4): centro de control del stream': 'Gaming XL (8×4) screen: stream control center',
  'Panel libre gaming con widgets grandes': 'Gaming free panel with large widgets',
  // Buttons: labels.
  Siguiente: 'Next',
  Anterior: 'Previous',
  Mutear: 'Mute',
  Copiar: 'Copy',
  Pegar: 'Paste',
  Deshacer: 'Undo',
  Recorte: 'Snip',
  Bloquear: 'Lock',
  Cortar: 'Cut',
  Rehacer: 'Redo',
  Calendario: 'Calendar',
  Detener: 'Stop',
  Escribe: 'Type',
  Correo: 'Mail',
  'El tiempo': 'Weather',
  Buscar: 'Search',
  'Copia+Pega': 'Copy+Paste',
  Escritorio: 'Desktop',
  Ventanas: 'Windows',
  'Silenciar micro': 'Mute mic',
  'Ver Twitch': 'Watch Twitch',
  'Panel Twitch': 'Twitch Panel',
  Sig: 'Next',
  Ant: 'Prev',
  'Volver al Deck': 'Back to Deck',
  'Foco 25’': 'Focus 25’',
  Descanso: 'Break',
  Silenciar: 'Mute',
  Cámara: 'Camera',
  Compartir: 'Share',
  'Nota rápida': 'Quick note',
  'Mutear Teams': 'Mute Teams',
  'Cámara Teams': 'Teams Camera',
  'Salir Teams': 'Leave Teams',
  'Mutear Zoom': 'Mute Zoom',
  'Cámara Zoom': 'Zoom Camera',
  'Entrar Zoom': 'Join Zoom',
  'Mano arriba': 'Raise hand',
  Documentos: 'Docs',
  'Escena Juego': 'Game Scene',
  'Escena Pausa': 'Break Scene',
  'Escena Inicio': 'Starting Scene',
  Directo: 'Go Live',
  Grabar: 'Record',
  'Mutear Discord': 'Mute Discord',
  Ensordecer: 'Deafen',
  'Replay NV': 'NV Replay',
  'Grabar NV': 'NV Record',
  'Overlay NV': 'NV Overlay',
  'Jugar CS2': 'Play CS2',
  'Jugar Dota 2': 'Play Dota 2',
  'Abrir Discord': 'Open Discord',
  'Micro OBS': 'OBS Mic',
  'Cámara OBS': 'OBS Camera',
  'Play/Pausa': 'Play/Pause',
  'Me gusta': 'Like',
  FOCO: 'FOCUS',
  DIRECTO: 'LIVE',
  // Buttons: textTop/textBottom and demo texts (example parameters).
  'EN VIVO': 'LIVE',
  '¡Hola!': 'Hi!',
  Hablar: 'Talk',
  '¡Hola desde BunDeck!': 'Hello from BunDeck!',
  'Seguimiento: ': 'Follow-up: ',
  'GG ¡Buena partida!': 'GG Great game!',
  'Foco profundo': 'Deep focus',
  GRABANDO: 'RECORDING',
  // Example OBS scenes/sources (seed demo values).
  Juego: 'Game',
  Pausa: 'Break',
  Inicio: 'Starting',
  Micrófono: 'Microphone',
};

/** Reads `profile.data` both as an object (just created) and as TEXT (read from SQLite). */
function readProfileData(profile: { data: any } | null | undefined): Record<string, any> {
  const raw = profile?.data;
  if (typeof raw === 'string') {
    try { return JSON.parse(raw) as Record<string, any>; } catch { return {}; }
  }
  return (raw ?? {}) as Record<string, any>;
}

/** `data.seed` stamp of a seed profile (`{ v, locale }`), or `null` if it has none (legacy DB). */
export function getSeedStamp(profile: { data: any } | null | undefined): { v: number; locale: SeedLocale } | null {
  const seed = readProfileData(profile)?.seed;
  if (!seed || typeof seed !== 'object') return null;
  const locale = normalizeSeedLocale((seed as any).locale);
  if (!locale || typeof (seed as any).v !== 'number') return null;
  return { v: (seed as any).v, locale };
}

/** Translates a seed value (recursive; exact dict strings only). */
function localizeSeedValue(locale: SeedLocale, value: any): any {
  if (typeof value === 'string') return locale === 'en' ? (SEED_EN[value] ?? value) : value;
  if (Array.isArray(value)) return value.map((v) => localizeSeedValue(locale, v));
  if (value && typeof value === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) out[k] = localizeSeedValue(locale, v);
    return out;
  }
  return value;
}

/** Default palette: muted tones from the same family (slate/indigo). */
export const DEFAULT_PALETTE = {
  transport: '#3f4a8a', // muted indigo — media transport
  volume: '#2a7d7a', // muted teal — volume
  mute: '#96344a', // muted pink — mute (one-off use)
  work: '#35425e', // bluish slate — productivity
  web: '#2f5d8a', // steel — web links
  system: '#5b4a9e', // muted violet — system and navigation
  stream: '#6e3a68', // plum — streaming
  time: '#8a6d2f', // muted amber — time/calendar
} as const;

/** Work palette: sober productivity (slate blues + teal + amber). */
export const WORK_PALETTE = {
  focus: '#1f5fa8', // sober blue — focus/pomodoro
  meet: '#2a7d7a', // teal — meetings
  mute: '#8a3b3b', // muted red — mute/leave (one-off use)
  work: '#3d4a5c', // slate — productivity shortcuts
  web: '#2f5d8a', // steel — web links and apps
  time: '#8a6d2f', // muted amber — calendar/mail
  brk: '#3a7d4f', // muted green — break
  system: '#4a4a6a', // purplish grey — system and navigation
} as const;

/** Gaming palette: vivid/neon but readable (deep backgrounds, white text). */
export const GAMING_PALETTE = {
  stream: '#6d28d9', // neon violet — live and OBS scenes
  record: '#be185d', // neon pink — recording and clips
  voice: '#0e7490', // cyan — voice/Discord
  game: '#c2410c', // orange — games/Steam
  system: '#312e81', // deep indigo — system and navigation
  alert: '#b91c1c', // red — mute (one-off use)
  music: '#15803d', // green — music/Spotify
} as const;

type Action = { type: string; pluginId: string; parameters: Record<string, any> };

function btn(
  label: string,
  icon: string,
  backgroundColor: string,
  actions: Action[],
  extra: Record<string, any> = {},
): any {
  return {
    label,
    // The UI prioritizes: dynamicValue > image > icon (Lucide) > emoji.
    icon,
    emoji: '',
    textTop: '',
    textBottom: '',
    backgroundColor,
    textColor: '#ffffff',
    actions,
    ...extra,
  };
}

const mm = (action: string): Action => ({ type: 'multimedia.multimedia', pluginId: 'multimedia', parameters: { action } });
const hk = (keys: string): Action => ({ type: 'hotkey.hotkey', pluginId: 'hotkey', parameters: { keys } });
const url = (u: string): Action => ({ type: 'browser.open-url', pluginId: 'browser', parameters: { url: u } });
const go = (pageId: string, pageName: string): Action => ({ type: 'page.page', pluginId: 'page', parameters: { pageId, pageName } });
const typ = (text: string): Action => ({ type: 'type-text.type', pluginId: 'type-text', parameters: { text } });
const pomo = (mode: 'work' | 'break', extra: Record<string, any> = {}): Action =>
  ({ type: 'timer.start', pluginId: 'timer', parameters: { mode, ...extra } });
const pomoStop = (): Action => ({ type: 'timer.stop', pluginId: 'timer', parameters: {} });
const spot = (action: 'play' | 'pause' | 'next' | 'previous'): Action =>
  ({ type: 'spotify.playback', pluginId: 'spotify', parameters: { action } });
const spotLike = (): Action => ({ type: 'spotify.like', pluginId: 'spotify', parameters: {} });
const obsScene = (scene: string): Action => ({ type: 'obs.scene', pluginId: 'obs', parameters: { scene } });
const obsStream = (): Action => ({ type: 'obs.stream', pluginId: 'obs', parameters: { action: 'toggle' } });
const obsRecord = (): Action => ({ type: 'obs.record', pluginId: 'obs', parameters: { action: 'toggle' } });
const obsReplay = (): Action => ({ type: 'obs.replay', pluginId: 'obs', parameters: {} });
const obsMute = (source: string): Action => ({ type: 'obs.mute', pluginId: 'obs', parameters: { source } });
const obsSource = (source: string): Action => ({ type: 'obs.source', pluginId: 'obs', parameters: { source } });
const discMute = (): Action => ({ type: 'discord.toggle-mute', pluginId: 'discord', parameters: {} });
const discDeafen = (): Action => ({ type: 'discord.toggle-deafen', pluginId: 'discord', parameters: {} });
const discPtt = (holdMs = 1500): Action => ({ type: 'discord.push-to-talk', pluginId: 'discord', parameters: { holdMs } });
const meetCtl = (app: 'zoom' | 'teams' | 'meet', command: string): Action =>
  ({ type: 'meetings.control', pluginId: 'meetings', parameters: { app, command } });
const shadow = (id: 'instant-replay-save' | 'toggle-record' | 'toggle-overlay'): Action =>
  ({ type: `shadowplay.${id}`, pluginId: 'shadowplay', parameters: {} });
const steamLaunch = (appId: string): Action => ({ type: 'steam.launch-game', pluginId: 'steam', parameters: { appId } });
const steamLib = (): Action => ({ type: 'steam.open-library', pluginId: 'steam', parameters: {} });

// ---------------------------------------------------------------------------
// Default (neutral): original content unchanged.
// ---------------------------------------------------------------------------

function deckButtons(freePageId: string): Array<{ position: number; data: any }> {
  const P = DEFAULT_PALETTE;
  return [
    { position: 0, data: btn('Play', 'Play', P.transport, [mm('playpause')]) },
    { position: 1, data: btn('Siguiente', 'SkipForward', P.transport, [mm('next')]) },
    { position: 2, data: btn('Anterior', 'SkipBack', P.transport, [mm('previous')]) },
    { position: 3, data: btn('Vol +', 'Volume2', P.volume, [mm('volumeup')]) },
    { position: 4, data: btn('Vol −', 'Volume1', P.volume, [mm('volumedown')]) },
    { position: 5, data: btn('Mutear', 'VolumeX', P.mute, [mm('mute')]) },
    { position: 6, data: btn('YouTube', 'si:youtube', P.web, [url('https://www.youtube.com')]) },
    { position: 7, data: btn('Spotify', 'si:spotify', P.web, [url('https://open.spotify.com')]) },
    { position: 8, data: btn('Twitch', 'si:twitch', P.stream, [url('https://dashboard.twitch.tv')]) },
    { position: 9, data: btn('Copiar', 'Copy', P.work, [hk('ctrl+c')]) },
    { position: 10, data: btn('Pegar', 'ClipboardPaste', P.work, [hk('ctrl+v')]) },
    { position: 11, data: btn('Deshacer', 'Undo2', P.work, [hk('ctrl+z')]) },
    { position: 12, data: btn('Recorte', 'Scissors', P.system, [hk('win+shift+s')]) },
    { position: 13, data: btn('Bloquear', 'Lock', P.system, [hk('win+l')]) },
    { position: 14, data: btn('Panel libre', 'ArrowLeftRight', P.system, [go(freePageId, 'Panel libre')]) },
  ];
}

function miniButtons(): Array<{ position: number; data: any }> {
  const P = DEFAULT_PALETTE;
  return [
    { position: 0, data: btn('Play', 'Play', P.transport, [mm('playpause')]) },
    { position: 1, data: btn('Siguiente', 'SkipForward', P.transport, [mm('next')]) },
    { position: 2, data: btn('Anterior', 'SkipBack', P.transport, [mm('previous')]) },
    { position: 3, data: btn('Vol +', 'Volume2', P.volume, [mm('volumeup')]) },
    { position: 4, data: btn('Vol −', 'Volume1', P.volume, [mm('volumedown')]) },
    { position: 5, data: btn('Mutear', 'VolumeX', P.mute, [mm('mute')]) },
  ];
}

function neoButtons(freePageId: string): Array<{ position: number; data: any }> {
  const P = DEFAULT_PALETTE;
  return [
    { position: 0, data: btn('Copiar', 'Copy', P.work, [hk('ctrl+c')]) },
    { position: 1, data: btn('Pegar', 'ClipboardPaste', P.work, [hk('ctrl+v')]) },
    { position: 2, data: btn('Cortar', 'Scissors', P.work, [hk('ctrl+x')]) },
    { position: 3, data: btn('Deshacer', 'Undo2', P.work, [hk('ctrl+z')]) },
    { position: 4, data: btn('Recorte', 'AppWindow', P.system, [hk('win+shift+s')]) },
    { position: 5, data: btn('Bloquear', 'Lock', P.system, [hk('win+l')]) },
    { position: 6, data: btn('Calendario', 'Calendar', P.time, [url('https://calendar.google.com')]) },
    { position: 7, data: btn('Panel libre', 'ArrowLeftRight', P.system, [go(freePageId, 'Panel libre')]) },
  ];
}

function xlButtons(pages: { deck: string; mini: string; neo: string; free: string }): Array<{ position: number; data: any }> {
  const P = DEFAULT_PALETTE;
  return [
    // Row 0: transport + volume
    { position: 0, data: btn('Play', 'Play', P.transport, [mm('playpause')]) },
    { position: 1, data: btn('Siguiente', 'SkipForward', P.transport, [mm('next')]) },
    { position: 2, data: btn('Anterior', 'SkipBack', P.transport, [mm('previous')]) },
    { position: 3, data: btn('Detener', 'Square', P.transport, [mm('stop')]) },
    { position: 4, data: btn('Vol +', 'Volume2', P.volume, [mm('volumeup')]) },
    { position: 5, data: btn('Vol −', 'Volume1', P.volume, [mm('volumedown')]) },
    { position: 6, data: btn('Mutear', 'VolumeX', P.mute, [mm('mute')]) },
    { position: 7, data: btn('Spotify', 'si:spotify', P.web, [url('https://open.spotify.com')]) },
    // Row 1: productivity
    { position: 8, data: btn('Copiar', 'Copy', P.work, [hk('ctrl+c')]) },
    { position: 9, data: btn('Pegar', 'ClipboardPaste', P.work, [hk('ctrl+v')]) },
    { position: 10, data: btn('Cortar', 'Scissors', P.work, [hk('ctrl+x')]) },
    { position: 11, data: btn('Deshacer', 'Undo2', P.work, [hk('ctrl+z')]) },
    { position: 12, data: btn('Rehacer', 'Redo2', P.work, [hk('ctrl+y')]) },
    { position: 13, data: btn('Recorte', 'AppWindow', P.system, [hk('win+shift+s')]) },
    { position: 14, data: btn('Bloquear', 'Lock', P.system, [hk('win+l')]) },
    {
      position: 15,
      data: btn('Escribe', 'Keyboard', P.work,
        [{ type: 'type-text.type', pluginId: 'type-text', parameters: { text: '¡Hola desde BunDeck!' } }]),
    },
    // Row 2: web and streaming
    { position: 16, data: btn('YouTube', 'si:youtube', P.web, [url('https://www.youtube.com')]) },
    { position: 17, data: btn('Twitch Studio', 'si:twitch', P.stream, [url('https://dashboard.twitch.tv')]) },
    { position: 18, data: btn('Correo', 'Mail', P.web, [url('https://mail.google.com')]) },
    { position: 19, data: btn('Calendario', 'Calendar', P.time, [url('https://calendar.google.com')]) },
    { position: 20, data: btn('El tiempo', 'CloudSun', P.time, [url('https://www.eltiempo.es')]) },
    { position: 21, data: btn('GitHub', 'Github', P.web, [url('https://github.com')]) },
    { position: 22, data: btn('Buscar', 'Search', P.work, [hk('win+s')]) },
    {
      position: 23,
      data: btn('Copia+Pega', 'Layers', P.work, [{
        type: 'multiaction.run-sequence',
        pluginId: 'multiaction',
        parameters: {
          actions: [
            { pluginId: 'hotkey', actionId: 'hotkey', params: { keys: 'ctrl+c' } },
            { pluginId: 'hotkey', actionId: 'hotkey', params: { keys: 'ctrl+v' }, delayMs: 300 },
          ],
        },
      }]),
    },
    // Row 3: system + navigation between screens
    { position: 24, data: btn('Escritorio', 'Monitor', P.system, [hk('win+d')]) },
    { position: 25, data: btn('Ventanas', 'AppWindow', P.system, [hk('alt+tab')]) },
    { position: 26, data: btn('Deck 5x3', 'LayoutGrid', P.system, [go(pages.deck, 'Deck 5x3')]) },
    { position: 27, data: btn('Mini 3x2', 'LayoutGrid', P.system, [go(pages.mini, 'Mini 3x2')]) },
    { position: 28, data: btn('Neo 4x2', 'LayoutGrid', P.system, [go(pages.neo, 'Neo 4x2')]) },
    { position: 29, data: btn('Panel libre', 'ArrowLeftRight', P.system, [go(pages.free, 'Panel libre')]) },
    { position: 30, data: btn('Silenciar micro', 'MicOff', P.mute, [mm('mute')]) },
    { position: 31, data: btn('Ver Twitch', 'si:twitch', P.stream, [url('https://www.twitch.tv')]) },
  ];
}

function freeWidgets(deckPageId: string): Array<{ x: number; y: number; w: number; h: number; data: any }> {
  const P = DEFAULT_PALETTE;
  return [
    {
      x: 0, y: 0, w: 2, h: 2,
      data: btn('STREAM', 'Clapperboard', P.stream, [url('https://dashboard.twitch.tv')],
        { textTop: 'EN VIVO', textBottom: 'Twitch' }),
    },
    { x: 2, y: 0, w: 2, h: 1, data: btn('Play', 'Play', P.transport, [mm('playpause')]) },
    { x: 4, y: 0, w: 1, h: 1, data: btn('Sig', 'SkipForward', P.transport, [mm('next')]) },
    { x: 5, y: 0, w: 1, h: 1, data: btn('Ant', 'SkipBack', P.transport, [mm('previous')]) },
    { x: 6, y: 0, w: 2, h: 1, data: btn('Vol +', 'Volume2', P.volume, [mm('volumeup')]) },
    { x: 2, y: 1, w: 2, h: 1, data: btn('Spotify', 'si:spotify', P.web, [url('https://open.spotify.com')]) },
    { x: 4, y: 1, w: 2, h: 1, data: btn('YouTube', 'si:youtube', P.web, [url('https://www.youtube.com')]) },
    { x: 6, y: 1, w: 2, h: 1, data: btn('Vol −', 'Volume1', P.volume, [mm('volumedown')]) },
    {
      x: 0, y: 2, w: 2, h: 1,
      data: btn('Escribe', 'Keyboard', P.work,
        [{ type: 'type-text.type', pluginId: 'type-text', parameters: { text: '¡Hola desde BunDeck!' } }],
        { textBottom: '¡Hola!' }),
    },
    {
      x: 2, y: 2, w: 2, h: 1,
      data: btn('Copia+Pega', 'Layers', P.work, [{
        type: 'multiaction.run-sequence',
        pluginId: 'multiaction',
        parameters: {
          actions: [
            { pluginId: 'hotkey', actionId: 'hotkey', params: { keys: 'ctrl+c' } },
            { pluginId: 'hotkey', actionId: 'hotkey', params: { keys: 'ctrl+v' }, delayMs: 300 },
          ],
        },
      }]),
    },
    { x: 4, y: 2, w: 2, h: 1, data: btn('Bloquear', 'Lock', P.system, [hk('win+l')]) },
    { x: 6, y: 2, w: 2, h: 1, data: btn('Recorte', 'Scissors', P.system, [hk('win+shift+s')]) },
    {
      x: 0, y: 3, w: 4, h: 1,
      data: btn('Volver al Deck', 'ArrowLeftRight', P.system, [go(deckPageId, 'Deck 5x3')]),
    },
    { x: 4, y: 3, w: 4, h: 1, data: btn('El tiempo', 'CloudSun', P.time, [url('https://www.eltiempo.es')]) },
  ];
}

// ---------------------------------------------------------------------------
// Work (sober productivity): pomodoro + meetings + shortcuts + mail.
// ---------------------------------------------------------------------------

function workDeckButtons(freePageId: string): Array<{ position: number; data: any }> {
  const P = WORK_PALETTE;
  return [
    { position: 0, data: btn('Foco 25’', 'Timer', P.focus, [pomo('work', { label: 'Foco profundo' })]) },
    { position: 1, data: btn('Descanso', 'Coffee', P.brk, [pomo('break')]) },
    { position: 2, data: btn('Detener', 'Square', P.system, [pomoStop()]) },
    { position: 3, data: btn('Silenciar', 'MicOff', P.mute, [meetCtl('teams', 'mute')]) },
    { position: 4, data: btn('Cámara', 'Video', P.meet, [meetCtl('teams', 'camera')]) },
    { position: 5, data: btn('Compartir', 'ScreenShare', P.meet, [meetCtl('teams', 'share')]) },
    { position: 6, data: btn('Copiar', 'Copy', P.work, [hk('ctrl+c')]) },
    { position: 7, data: btn('Pegar', 'ClipboardPaste', P.work, [hk('ctrl+v')]) },
    { position: 8, data: btn('Deshacer', 'Undo2', P.work, [hk('ctrl+z')]) },
    { position: 9, data: btn('Calendario', 'Calendar', P.time, [url('https://calendar.google.com')]) },
    { position: 10, data: btn('Correo', 'Mail', P.time, [url('https://mail.google.com')]) },
    { position: 11, data: btn('Meet', 'Video', P.meet, [url('https://meet.google.com')]) },
    { position: 12, data: btn('Nota rápida', 'Keyboard', P.work, [typ('Seguimiento: ')]) },
    { position: 13, data: btn('Bloquear', 'Lock', P.system, [hk('win+l')]) },
    { position: 14, data: btn('Panel libre', 'ArrowLeftRight', P.system, [go(freePageId, 'Panel libre')]) },
  ];
}

function workMiniButtons(freePageId: string): Array<{ position: number; data: any }> {
  const P = WORK_PALETTE;
  return [
    { position: 0, data: btn('Foco 25’', 'Timer', P.focus, [pomo('work', { label: 'Foco profundo' })]) },
    { position: 1, data: btn('Descanso', 'Coffee', P.brk, [pomo('break')]) },
    { position: 2, data: btn('Detener', 'Square', P.system, [pomoStop()]) },
    { position: 3, data: btn('Silenciar', 'MicOff', P.mute, [meetCtl('teams', 'mute')]) },
    { position: 4, data: btn('Cámara', 'Video', P.meet, [meetCtl('teams', 'camera')]) },
    { position: 5, data: btn('Panel libre', 'ArrowLeftRight', P.system, [go(freePageId, 'Panel libre')]) },
  ];
}

function workNeoButtons(freePageId: string): Array<{ position: number; data: any }> {
  const P = WORK_PALETTE;
  return [
    { position: 0, data: btn('Foco 25’', 'Timer', P.focus, [pomo('work', { label: 'Foco profundo' })]) },
    { position: 1, data: btn('Detener', 'Square', P.system, [pomoStop()]) },
    { position: 2, data: btn('Silenciar', 'MicOff', P.mute, [meetCtl('teams', 'mute')]) },
    { position: 3, data: btn('Cámara', 'Video', P.meet, [meetCtl('teams', 'camera')]) },
    { position: 4, data: btn('Compartir', 'ScreenShare', P.meet, [meetCtl('teams', 'share')]) },
    { position: 5, data: btn('Correo', 'Mail', P.time, [url('https://mail.google.com')]) },
    { position: 6, data: btn('Calendario', 'Calendar', P.time, [url('https://calendar.google.com')]) },
    { position: 7, data: btn('Panel libre', 'ArrowLeftRight', P.system, [go(freePageId, 'Panel libre')]) },
  ];
}

function workXlButtons(pages: { deck: string; mini: string; neo: string; free: string }): Array<{ position: number; data: any }> {
  const P = WORK_PALETTE;
  return [
    // Row 0: pomodoro + notes
    { position: 0, data: btn('Foco 25’', 'Timer', P.focus, [pomo('work', { label: 'Foco profundo' })]) },
    { position: 1, data: btn('Descanso', 'Coffee', P.brk, [pomo('break')]) },
    { position: 2, data: btn('Detener', 'Square', P.system, [pomoStop()]) },
    { position: 3, data: btn('Nota rápida', 'Keyboard', P.work, [typ('Seguimiento: ')]) },
    { position: 4, data: btn('Copiar', 'Copy', P.work, [hk('ctrl+c')]) },
    { position: 5, data: btn('Pegar', 'ClipboardPaste', P.work, [hk('ctrl+v')]) },
    { position: 6, data: btn('Cortar', 'Scissors', P.work, [hk('ctrl+x')]) },
    { position: 7, data: btn('Deshacer', 'Undo2', P.work, [hk('ctrl+z')]) },
    // Row 1: meetings (Teams + Zoom)
    { position: 8, data: btn('Mutear Teams', 'MicOff', P.mute, [meetCtl('teams', 'mute')]) },
    { position: 9, data: btn('Cámara Teams', 'Video', P.meet, [meetCtl('teams', 'camera')]) },
    { position: 10, data: btn('Compartir', 'ScreenShare', P.meet, [meetCtl('teams', 'share')]) },
    { position: 11, data: btn('Salir Teams', 'PhoneOff', P.mute, [meetCtl('teams', 'leave')]) },
    { position: 12, data: btn('Mutear Zoom', 'MicOff', P.mute, [meetCtl('zoom', 'mute')]) },
    { position: 13, data: btn('Cámara Zoom', 'Video', P.meet, [meetCtl('zoom', 'camera')]) },
    { position: 14, data: btn('Entrar Zoom', 'Phone', P.meet, [meetCtl('zoom', 'join')]) },
    { position: 15, data: btn('Mano arriba', 'Hand', P.meet, [meetCtl('zoom', 'hand')]) },
    // Row 2: web and docs
    { position: 16, data: btn('Calendario', 'Calendar', P.time, [url('https://calendar.google.com')]) },
    { position: 17, data: btn('Correo', 'Mail', P.time, [url('https://mail.google.com')]) },
    { position: 18, data: btn('Meet', 'Video', P.meet, [url('https://meet.google.com')]) },
    { position: 19, data: btn('Documentos', 'FileText', P.web, [url('https://docs.google.com')]) },
    { position: 20, data: btn('Drive', 'FolderOpen', P.web, [url('https://drive.google.com')]) },
    { position: 21, data: btn('GitHub', 'Github', P.web, [url('https://github.com')]) },
    { position: 22, data: btn('Buscar', 'Search', P.work, [hk('win+s')]) },
    {
      position: 23,
      data: btn('Copia+Pega', 'Layers', P.work, [{
        type: 'multiaction.run-sequence',
        pluginId: 'multiaction',
        parameters: {
          actions: [
            { pluginId: 'hotkey', actionId: 'hotkey', params: { keys: 'ctrl+c' } },
            { pluginId: 'hotkey', actionId: 'hotkey', params: { keys: 'ctrl+v' }, delayMs: 300 },
          ],
        },
      }]),
    },
    // Row 3: system + navigation between screens
    { position: 24, data: btn('Escritorio', 'Monitor', P.system, [hk('win+d')]) },
    { position: 25, data: btn('Ventanas', 'AppWindow', P.system, [hk('alt+tab')]) },
    { position: 26, data: btn('Deck 5x3', 'LayoutGrid', P.system, [go(pages.deck, 'Deck 5x3')]) },
    { position: 27, data: btn('Mini 3x2', 'LayoutGrid', P.system, [go(pages.mini, 'Mini 3x2')]) },
    { position: 28, data: btn('Neo 4x2', 'LayoutGrid', P.system, [go(pages.neo, 'Neo 4x2')]) },
    { position: 29, data: btn('Panel libre', 'ArrowLeftRight', P.system, [go(pages.free, 'Panel libre')]) },
    { position: 30, data: btn('Recorte', 'Scissors', P.system, [hk('win+shift+s')]) },
    { position: 31, data: btn('Bloquear', 'Lock', P.system, [hk('win+l')]) },
  ];
}

function workFreeWidgets(deckPageId: string): Array<{ x: number; y: number; w: number; h: number; data: any }> {
  const P = WORK_PALETTE;
  return [
    {
      x: 0, y: 0, w: 2, h: 2,
      data: btn('FOCO', 'Timer', P.focus, [pomo('work', { label: 'Foco profundo' })],
        { textTop: 'POMODORO', textBottom: '25 min' }),
    },
    { x: 2, y: 0, w: 2, h: 1, data: btn('Descanso', 'Coffee', P.brk, [pomo('break')]) },
    { x: 4, y: 0, w: 2, h: 1, data: btn('Detener', 'Square', P.system, [pomoStop()]) },
    { x: 6, y: 0, w: 2, h: 1, data: btn('Silenciar', 'MicOff', P.mute, [meetCtl('teams', 'mute')]) },
    { x: 2, y: 1, w: 2, h: 1, data: btn('Cámara', 'Video', P.meet, [meetCtl('teams', 'camera')]) },
    { x: 4, y: 1, w: 2, h: 1, data: btn('Compartir', 'ScreenShare', P.meet, [meetCtl('teams', 'share')]) },
    { x: 6, y: 1, w: 2, h: 1, data: btn('Meet', 'Video', P.meet, [url('https://meet.google.com')]) },
    { x: 0, y: 2, w: 2, h: 1, data: btn('Calendario', 'Calendar', P.time, [url('https://calendar.google.com')]) },
    { x: 2, y: 2, w: 2, h: 1, data: btn('Correo', 'Mail', P.time, [url('https://mail.google.com')]) },
    {
      x: 4, y: 2, w: 2, h: 1,
      data: btn('Nota rápida', 'Keyboard', P.work, [typ('Seguimiento: ')], { textBottom: 'Escribe' }),
    },
    {
      x: 6, y: 2, w: 2, h: 1,
      data: btn('Copia+Pega', 'Layers', P.work, [{
        type: 'multiaction.run-sequence',
        pluginId: 'multiaction',
        parameters: {
          actions: [
            { pluginId: 'hotkey', actionId: 'hotkey', params: { keys: 'ctrl+c' } },
            { pluginId: 'hotkey', actionId: 'hotkey', params: { keys: 'ctrl+v' }, delayMs: 300 },
          ],
        },
      }]),
    },
    {
      x: 0, y: 3, w: 4, h: 1,
      data: btn('Volver al Deck', 'ArrowLeftRight', P.system, [go(deckPageId, 'Deck 5x3')]),
    },
    { x: 4, y: 3, w: 2, h: 1, data: btn('Recorte', 'Scissors', P.system, [hk('win+shift+s')]) },
    { x: 6, y: 3, w: 2, h: 1, data: btn('Bloquear', 'Lock', P.system, [hk('win+l')]) },
  ];
}

// ---------------------------------------------------------------------------
// Gaming (neon): OBS + Discord + ShadowPlay + Steam + multimedia.
// ---------------------------------------------------------------------------

function gamingDeckButtons(freePageId: string): Array<{ position: number; data: any }> {
  const P = GAMING_PALETTE;
  return [
    { position: 0, data: btn('Escena Juego', 'Clapperboard', P.stream, [obsScene('Juego')]) },
    { position: 1, data: btn('Escena Pausa', 'Pause', P.stream, [obsScene('Pausa')]) },
    { position: 2, data: btn('Directo', 'Radio', P.stream, [obsStream()]) },
    { position: 3, data: btn('Grabar', 'Disc', P.record, [obsRecord()]) },
    { position: 4, data: btn('Clip', 'History', P.record, [obsReplay()]) },
    { position: 5, data: btn('PTT', 'Radio', P.voice, [discPtt()], { textBottom: 'Hablar' }) },
    { position: 6, data: btn('Mutear Discord', 'MicOff', P.alert, [discMute()]) },
    { position: 7, data: btn('Ensordecer', 'Headphones', P.voice, [discDeafen()]) },
    { position: 8, data: btn('Replay NV', 'History', P.record, [shadow('instant-replay-save')]) },
    { position: 9, data: btn('Grabar NV', 'CircleDot', P.record, [shadow('toggle-record')]) },
    { position: 10, data: btn('Steam', 'si:steam', P.game, [steamLib()]) },
    { position: 11, data: btn('Jugar CS2', 'Crosshair', P.game, [steamLaunch('730')]) },
    { position: 12, data: btn('Vol +', 'Volume2', P.system, [mm('volumeup')]) },
    { position: 13, data: btn('Vol −', 'Volume1', P.system, [mm('volumedown')]) },
    { position: 14, data: btn('Panel libre', 'ArrowLeftRight', P.system, [go(freePageId, 'Panel libre')]) },
  ];
}

function gamingMiniButtons(freePageId: string): Array<{ position: number; data: any }> {
  const P = GAMING_PALETTE;
  return [
    { position: 0, data: btn('PTT', 'Radio', P.voice, [discPtt()], { textBottom: 'Hablar' }) },
    { position: 1, data: btn('Mutear', 'MicOff', P.alert, [discMute()]) },
    { position: 2, data: btn('Directo', 'Radio', P.stream, [obsStream()]) },
    { position: 3, data: btn('Grabar', 'Disc', P.record, [obsRecord()]) },
    { position: 4, data: btn('Clip', 'History', P.record, [obsReplay()]) },
    { position: 5, data: btn('Panel libre', 'ArrowLeftRight', P.system, [go(freePageId, 'Panel libre')]) },
  ];
}

function gamingNeoButtons(freePageId: string): Array<{ position: number; data: any }> {
  const P = GAMING_PALETTE;
  return [
    { position: 0, data: btn('Escena Juego', 'Clapperboard', P.stream, [obsScene('Juego')]) },
    { position: 1, data: btn('Escena Pausa', 'Pause', P.stream, [obsScene('Pausa')]) },
    { position: 2, data: btn('Directo', 'Radio', P.stream, [obsStream()]) },
    { position: 3, data: btn('Grabar', 'Disc', P.record, [obsRecord()]) },
    { position: 4, data: btn('PTT', 'Radio', P.voice, [discPtt()]) },
    { position: 5, data: btn('Mutear', 'MicOff', P.alert, [discMute()]) },
    { position: 6, data: btn('Steam', 'si:steam', P.game, [steamLib()]) },
    { position: 7, data: btn('Panel libre', 'ArrowLeftRight', P.system, [go(freePageId, 'Panel libre')]) },
  ];
}

function gamingXlButtons(pages: { deck: string; mini: string; neo: string; free: string }): Array<{ position: number; data: any }> {
  const P = GAMING_PALETTE;
  return [
    // Row 0: OBS
    { position: 0, data: btn('Escena Juego', 'Clapperboard', P.stream, [obsScene('Juego')]) },
    { position: 1, data: btn('Escena Pausa', 'Pause', P.stream, [obsScene('Pausa')]) },
    { position: 2, data: btn('Escena Inicio', 'LayoutGrid', P.stream, [obsScene('Inicio')]) },
    { position: 3, data: btn('Directo', 'Radio', P.stream, [obsStream()]) },
    { position: 4, data: btn('Grabar', 'Disc', P.record, [obsRecord()]) },
    { position: 5, data: btn('Clip', 'History', P.record, [obsReplay()]) },
    { position: 6, data: btn('Micro OBS', 'MicOff', P.alert, [obsMute('Micrófono')]) },
    { position: 7, data: btn('Cámara OBS', 'Camera', P.stream, [obsSource('Cámara')]) },
    // Row 1: voice + captures
    { position: 8, data: btn('PTT', 'Radio', P.voice, [discPtt()], { textBottom: 'Hablar' }) },
    { position: 9, data: btn('Mutear Discord', 'MicOff', P.alert, [discMute()]) },
    { position: 10, data: btn('Ensordecer', 'Headphones', P.voice, [discDeafen()]) },
    { position: 11, data: btn('Abrir Discord', 'MessageCircle', P.voice, [url('https://discord.com/channels/@me')]) },
    { position: 12, data: btn('Replay NV', 'History', P.record, [shadow('instant-replay-save')]) },
    { position: 13, data: btn('Grabar NV', 'CircleDot', P.record, [shadow('toggle-record')]) },
    { position: 14, data: btn('Overlay NV', 'Layers', P.system, [shadow('toggle-overlay')]) },
    { position: 15, data: btn('Spotify Play', 'si:spotify', P.music, [spot('play')]) },
    // Row 2: games + multimedia
    { position: 16, data: btn('Steam', 'si:steam', P.game, [steamLib()]) },
    { position: 17, data: btn('Jugar CS2', 'Crosshair', P.game, [steamLaunch('730')]) },
    { position: 18, data: btn('Jugar Dota 2', 'Trophy', P.game, [steamLaunch('570')]) },
    { position: 19, data: btn('Panel Twitch', 'si:twitch', P.stream, [url('https://dashboard.twitch.tv')]) },
    { position: 20, data: btn('Ver Twitch', 'si:twitch', P.stream, [url('https://www.twitch.tv')]) },
    { position: 21, data: btn('YouTube', 'si:youtube', P.system, [url('https://www.youtube.com')]) },
    { position: 22, data: btn('Vol +', 'Volume2', P.system, [mm('volumeup')]) },
    { position: 23, data: btn('Vol −', 'Volume1', P.system, [mm('volumedown')]) },
    // Row 3: utilities + navigation
    { position: 24, data: btn('Play/Pausa', 'Play', P.music, [mm('playpause')]) },
    { position: 25, data: btn('Siguiente', 'SkipForward', P.music, [mm('next')]) },
    { position: 26, data: btn('GG', 'Keyboard', P.game, [typ('GG ¡Buena partida!')]) },
    { position: 27, data: btn('Escritorio', 'Monitor', P.system, [hk('win+d')]) },
    { position: 28, data: btn('Deck 5x3', 'LayoutGrid', P.system, [go(pages.deck, 'Deck 5x3')]) },
    { position: 29, data: btn('Mini 3x2', 'LayoutGrid', P.system, [go(pages.mini, 'Mini 3x2')]) },
    { position: 30, data: btn('Neo 4x2', 'LayoutGrid', P.system, [go(pages.neo, 'Neo 4x2')]) },
    { position: 31, data: btn('Panel libre', 'ArrowLeftRight', P.system, [go(pages.free, 'Panel libre')]) },
  ];
}

function gamingFreeWidgets(deckPageId: string): Array<{ x: number; y: number; w: number; h: number; data: any }> {
  const P = GAMING_PALETTE;
  return [
    {
      x: 0, y: 0, w: 2, h: 2,
      data: btn('DIRECTO', 'Radio', P.stream, [obsStream()],
        { textTop: 'EN VIVO', textBottom: 'OBS' }),
    },
    {
      x: 2, y: 0, w: 2, h: 2,
      data: btn('REC', 'Disc', P.record, [obsRecord()],
        { textTop: 'GRABANDO', textBottom: 'OBS' }),
    },
    { x: 4, y: 0, w: 2, h: 1, data: btn('PTT', 'Radio', P.voice, [discPtt()], { textBottom: 'Hablar' }) },
    { x: 6, y: 0, w: 2, h: 1, data: btn('Mutear', 'MicOff', P.alert, [discMute()]) },
    { x: 4, y: 1, w: 2, h: 1, data: btn('Clip', 'History', P.record, [obsReplay()]) },
    { x: 6, y: 1, w: 2, h: 1, data: btn('Ensordecer', 'Headphones', P.voice, [discDeafen()]) },
    { x: 0, y: 2, w: 2, h: 1, data: btn('Escena Juego', 'Clapperboard', P.stream, [obsScene('Juego')]) },
    { x: 2, y: 2, w: 2, h: 1, data: btn('Escena Pausa', 'Pause', P.stream, [obsScene('Pausa')]) },
    { x: 4, y: 2, w: 2, h: 1, data: btn('Steam', 'si:steam', P.game, [steamLib()]) },
    { x: 6, y: 2, w: 2, h: 1, data: btn('Spotify', 'si:spotify', P.music, [spot('play')]) },
    { x: 0, y: 3, w: 2, h: 1, data: btn('GG', 'Keyboard', P.game, [typ('GG ¡Buena partida!')]) },
    { x: 2, y: 3, w: 2, h: 1, data: btn('Me gusta', 'Heart', P.music, [spotLike()]) },
    {
      x: 4, y: 3, w: 4, h: 1,
      data: btn('Volver al Deck', 'ArrowLeftRight', P.system, [go(deckPageId, 'Deck 5x3')]),
    },
  ];
}

// ---------------------------------------------------------------------------
// Generic seeding engine (one spec per profile).
// ---------------------------------------------------------------------------

interface SeedPageSpec {
  id: string;
  name: string;
  order: number;
  cols: number;
  rows: number;
  layoutMode: 'classic' | 'gridstack';
  description: string;
  buttons: Array<{ position: number; data: any }>;
  widgets: Array<{ x: number; y: number; w: number; h: number; data: any }> | null;
}

interface SeedProfileSpec {
  profileId: string;
  name: string;
  description: string;
  dismissedKey: string;
  gridCols: number;
  gridRows: number;
  pages: SeedPageSpec[];
}

const DEFAULT_SPEC: SeedProfileSpec = {
  profileId: DEFAULT_PROFILE_ID,
  name: 'default',
  description: 'Perfil por defecto de BunDeck',
  dismissedKey: DEFAULT_DISMISSED_KEY,
  gridCols: 5,
  gridRows: 3,
  pages: [
    { id: DEFAULT_DECK_PAGE_ID, name: 'Deck 5x3', order: 0, cols: 5, rows: 3, layoutMode: 'classic', description: 'Pantalla para Stream Deck de 5×3: multimedia y streaming', buttons: deckButtons(DEFAULT_FREE_PAGE_ID), widgets: null },
    { id: DEFAULT_MINI_PAGE_ID, name: 'Mini 3x2', order: 1, cols: 3, rows: 2, layoutMode: 'classic', description: 'Pantalla para Stream Deck Mini (3×2): esencial audio', buttons: miniButtons(), widgets: null },
    { id: DEFAULT_NEO_PAGE_ID, name: 'Neo 4x2', order: 2, cols: 4, rows: 2, layoutMode: 'classic', description: 'Pantalla para Stream Deck Neo (4×2): productividad', buttons: neoButtons(DEFAULT_FREE_PAGE_ID), widgets: null },
    { id: DEFAULT_XL_PAGE_ID, name: 'XL 8x4', order: 3, cols: 8, rows: 4, layoutMode: 'classic', description: 'Pantalla para Stream Deck XL (8×4): centro de control', buttons: xlButtons({ deck: DEFAULT_DECK_PAGE_ID, mini: DEFAULT_MINI_PAGE_ID, neo: DEFAULT_NEO_PAGE_ID, free: DEFAULT_FREE_PAGE_ID }), widgets: null },
    { id: DEFAULT_FREE_PAGE_ID, name: 'Panel libre', order: 4, cols: 8, rows: 4, layoutMode: 'gridstack', description: 'Panel libre con demos y widgets grandes', buttons: [], widgets: freeWidgets(DEFAULT_DECK_PAGE_ID) },
  ],
};

const WORK_SPEC: SeedProfileSpec = {
  profileId: WORK_PROFILE_ID,
  name: 'work',
  description: 'Perfil de trabajo: pomodoro, reuniones y productividad',
  dismissedKey: WORK_DISMISSED_KEY,
  gridCols: 5,
  gridRows: 3,
  pages: [
    { id: WORK_DECK_PAGE_ID, name: 'Deck 5x3', order: 0, cols: 5, rows: 3, layoutMode: 'classic', description: 'Pantalla de trabajo 5×3: pomodoro, reuniones y atajos', buttons: workDeckButtons(WORK_FREE_PAGE_ID), widgets: null },
    { id: WORK_MINI_PAGE_ID, name: 'Mini 3x2', order: 1, cols: 3, rows: 2, layoutMode: 'classic', description: 'Pantalla de trabajo Mini (3×2): foco y reuniones', buttons: workMiniButtons(WORK_FREE_PAGE_ID), widgets: null },
    { id: WORK_NEO_PAGE_ID, name: 'Neo 4x2', order: 2, cols: 4, rows: 2, layoutMode: 'classic', description: 'Pantalla de trabajo Neo (4×2): foco y correo', buttons: workNeoButtons(WORK_FREE_PAGE_ID), widgets: null },
    { id: WORK_XL_PAGE_ID, name: 'XL 8x4', order: 3, cols: 8, rows: 4, layoutMode: 'classic', description: 'Pantalla de trabajo XL (8×4): centro de productividad', buttons: workXlButtons({ deck: WORK_DECK_PAGE_ID, mini: WORK_MINI_PAGE_ID, neo: WORK_NEO_PAGE_ID, free: WORK_FREE_PAGE_ID }), widgets: null },
    { id: WORK_FREE_PAGE_ID, name: 'Panel libre', order: 4, cols: 8, rows: 4, layoutMode: 'gridstack', description: 'Panel libre de trabajo con widgets grandes', buttons: [], widgets: workFreeWidgets(WORK_DECK_PAGE_ID) },
  ],
};

const GAMING_SPEC: SeedProfileSpec = {
  profileId: GAMING_PROFILE_ID,
  name: 'gaming',
  description: 'Perfil gaming: OBS, Discord, capturas y Steam',
  dismissedKey: GAMING_DISMISSED_KEY,
  gridCols: 5,
  gridRows: 3,
  pages: [
    { id: GAMING_DECK_PAGE_ID, name: 'Deck 5x3', order: 0, cols: 5, rows: 3, layoutMode: 'classic', description: 'Pantalla gaming 5×3: directo, voz y juegos', buttons: gamingDeckButtons(GAMING_FREE_PAGE_ID), widgets: null },
    { id: GAMING_MINI_PAGE_ID, name: 'Mini 3x2', order: 1, cols: 3, rows: 2, layoutMode: 'classic', description: 'Pantalla gaming Mini (3×2): voz y directo', buttons: gamingMiniButtons(GAMING_FREE_PAGE_ID), widgets: null },
    { id: GAMING_NEO_PAGE_ID, name: 'Neo 4x2', order: 2, cols: 4, rows: 2, layoutMode: 'classic', description: 'Pantalla gaming Neo (4×2): escenas y voz', buttons: gamingNeoButtons(GAMING_FREE_PAGE_ID), widgets: null },
    { id: GAMING_XL_PAGE_ID, name: 'XL 8x4', order: 3, cols: 8, rows: 4, layoutMode: 'classic', description: 'Pantalla gaming XL (8×4): centro de control del stream', buttons: gamingXlButtons({ deck: GAMING_DECK_PAGE_ID, mini: GAMING_MINI_PAGE_ID, neo: GAMING_NEO_PAGE_ID, free: GAMING_FREE_PAGE_ID }), widgets: null },
    { id: GAMING_FREE_PAGE_ID, name: 'Panel libre', order: 4, cols: 8, rows: 4, layoutMode: 'gridstack', description: 'Panel libre gaming con widgets grandes', buttons: [], widgets: gamingFreeWidgets(GAMING_DECK_PAGE_ID) },
  ],
};

/**
 * Seed specs in the requested locale. The source is Spanish; `'en'` applies the
 * `SEED_EN` dict over a copy (the base consts are never mutated).
 */
export function buildSeedSpecs(locale: SeedLocale): SeedProfileSpec[] {
  const base = [DEFAULT_SPEC, WORK_SPEC, GAMING_SPEC];
  if (locale === 'es') return base;
  return base.map((s) => localizeSeedValue(locale, s) as SeedProfileSpec);
}

function ensurePage(
  db: DatabaseService,
  profileId: string,
  id: string,
  name: string,
  order: number,
  cols: number,
  rows: number,
  layoutMode: 'classic' | 'gridstack',
  description: string,
): string {
  let page = db.getPage(id);
  if (!page) {
    const sameName = db.getPagesByProfile(profileId).find((p) => p.name === name);
    if (sameName) return sameName.id;
    db.createPage({
      id,
      profile_id: profileId,
      name,
      order_idx: order,
      is_folder: 0,
      grid_cols: cols,
      grid_rows: rows,
      data: { layoutMode, description },
    } as any);
    page = db.getPage(id);
  }
  return page!.id;
}

function seedClassic(db: DatabaseService, pageId: string, buttons: Array<{ position: number; data: any }>): boolean {
  if (db.getButtonsByPage(pageId).length > 0) return false;
  for (const b of buttons) {
    db.createButtonWidget({
      id: `${pageId}-btn-${String(b.position).padStart(2, '0')}`,
      page_id: pageId,
      position: b.position,
      kind: 'action_button',
      data: b.data,
    });
  }
  return true;
}

function seedGridstack(
  db: DatabaseService,
  pageId: string,
  widgets: Array<{ x: number; y: number; w: number; h: number; data: any }>,
): boolean {
  if (db.getButtonsByPage(pageId).length > 0) return false;
  let pos = 0;
  for (const w of widgets) {
    db.createButtonWidget({
      id: `${pageId}-w-${pos}`,
      page_id: pageId,
      position: pos++,
      kind: 'action_button',
      x: w.x, y: w.y, w: w.w, h: w.h,
      data: w.data,
    });
  }
  return true;
}

/** Seeds a seed profile (respects its `<id>.dismissed` veto). */
function ensureSeedProfile(db: DatabaseService, spec: SeedProfileSpec, locale: SeedLocale): { profileId: string; pageIds: string[]; seeded: boolean } | null {
  let profile = db.getProfile(spec.profileId)
    ?? db.getProfiles().find((p) => p.name.toLowerCase() === spec.name)
    ?? null;
  if (!profile) {
    if (db.getSetting(spec.dismissedKey) === '1') return null;
    profile = db.createProfile({
      id: spec.profileId,
      name: spec.name,
      data: {
        isDefault: spec.profileId === DEFAULT_PROFILE_ID,
        description: spec.description,
        gridCols: spec.gridCols,
        gridRows: spec.gridRows,
        seed: { v: SEED_I18N_VERSION, locale },
      },
    });
  } else if (db.getSetting(spec.dismissedKey) === '1') {
    // The user brought it back (or renamed it): lift the veto.
    db.deleteSetting(spec.dismissedKey);
  }
  // The canonical profile name is NOT imposed: if the user renamed it
  // (with or without a `data.seed` stamp), it is respected. The seed only creates what is
  // missing and fills empty pages; it never re-translates or overwrites
  // customizations. Pages are located by stable id.
  const profileId = profile.id;
  let seeded = false;
  const pageIds: string[] = [];

  for (const pg of spec.pages) {
    const pageId = ensurePage(db, profileId, pg.id, pg.name, pg.order, pg.cols, pg.rows, pg.layoutMode, pg.description);
    pageIds.push(pageId);
    try {
      if (pg.widgets) seeded = seedGridstack(db, pageId, pg.widgets) || seeded;
      else seeded = seedClassic(db, pageId, pg.buttons) || seeded;
    } catch { /* best-effort */ }
  }

  // Size repair: seed screens always had a per-page size of their own;
  // only NULLs are filled in with the design size
  // (an explicit user size is never overwritten).
  try {
    for (const pg of spec.pages) {
      const row = db.getPage(pg.id);
      if (!row) continue;
      const patch: { grid_cols?: number | null; grid_rows?: number | null } = {};
      if (row.grid_cols == null) patch.grid_cols = pg.cols;
      if (row.grid_rows == null) patch.grid_rows = pg.rows;
      if (patch.grid_cols !== undefined || patch.grid_rows !== undefined) {
        db.updatePage(pg.id, patch);
      }
    }
  } catch { /* best-effort */ }

  return { profileId, pageIds, seeded };
}

export function ensureDefaultProfile(db: DatabaseService, opts?: { locale?: string | null }): {
  profileId: string; deckPageId: string; miniPageId: string; neoPageId: string; xlPageId: string; freePageId: string; profileIds: string[]; seeded: boolean;
} | null {
  const locale = normalizeSeedLocale(opts?.locale) ?? resolveSeedLocale(db);
  const specs = buildSeedSpecs(locale);
  let seeded = false;
  const profileIds: string[] = [];
  for (const spec of specs) {
    try {
      const r = ensureSeedProfile(db, spec, locale);
      if (r) {
        profileIds.push(r.profileId);
        seeded = seeded || r.seeded;
      }
    } catch { /* best-effort: a broken profile does not block the others */ }
  }
  if (profileIds.length === 0) return null;

  // Migration of stamps to the Simple Icons catalog (`si:`): legacy seeds
  // used brand Lucide icons (`Youtube`/`Twitch`, removed
  // from Lucide and therefore invisible on the HW) or the generic `Music` for
  // Spotify. Only touches buttons with the exact seed signature (series
  // label + legacy icon): if the user customized anything, it is respected.
  // Idempotent per setting (`default.brandicons_si_v1`).
  try {
    if (db.getSetting(DEFAULT_BRANDICONS_MIGRATION_KEY) !== '1') {
      const targetByLabel: Record<string, string> = {
        YouTube: 'si:youtube',
        Twitch: 'si:twitch',
        'Twitch Studio': 'si:twitch',
        'Ver Twitch': 'si:twitch',
        'Watch Twitch': 'si:twitch',
        'Panel Twitch': 'si:twitch',
        'Twitch Panel': 'si:twitch',
        Spotify: 'si:spotify',
        'Spotify Play': 'si:spotify',
        Steam: 'si:steam',
      };
      const legacyIcons = new Set(['Youtube', 'Twitch', 'Music']);
      for (const pid of profileIds) {
        for (const page of db.getPagesByProfile(pid)) {
          for (const btn of db.getButtonsByPage(page.id)) {
            const data = (btn as any)?.data as any;
            const target = typeof data?.label === 'string' ? targetByLabel[data.label] : undefined;
            if (!target || data.icon === target || !legacyIcons.has(data.icon)) continue;
            db.updateButton(btn.id, { ...data, icon: target });
            seeded = true;
          }
        }
      }
      db.setSetting(DEFAULT_BRANDICONS_MIGRATION_KEY, '1');
    }
  } catch { /* best-effort */ }

  // Current profile: if there is none, the default is what the user sees.
  try {
    if (!db.getSetting('current.profile_id')) db.setSetting('current.profile_id', DEFAULT_PROFILE_ID);
  } catch { /* noop */ }

  // No example devices: detected HW and accepted browsers
  //    auto-provision themselves when they identify over WS.
  //    Default assignments make no sense without rows: the first
  //    GET /profiles/:id/assignments auto-assigns the first compatible root
  //    to each device with no screen (see fixAssignments).

  return {
    profileId: DEFAULT_PROFILE_ID,
    deckPageId: DEFAULT_DECK_PAGE_ID,
    miniPageId: DEFAULT_MINI_PAGE_ID,
    neoPageId: DEFAULT_NEO_PAGE_ID,
    xlPageId: DEFAULT_XL_PAGE_ID,
    freePageId: DEFAULT_FREE_PAGE_ID,
    profileIds,
    seeded,
  };
}
