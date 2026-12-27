/**
 * devices.ts — Logical devices and page ↔ device compatibility.
 *
 * PURE module (no daemon imports): the compatibility rule is used
 * from db.ts, api/devices.ts, ws.ts and the HW driver without cycles.
 *
 * - `deck` (Stream Deck): grid pages (`classic`) only, at their
 *   exact size. The size comes first from the detected HW and, if not
 *   identified, from the model configured on the logical device.
 * - `phone` / `tablet` / `browser`: accept any page (grid or free).
 *   `browser` is the auto-provisioned class for accepted browsers
 *   (LAN invitation or remote UI); `phone`/`tablet` remain as legacy.
 */

export type DeviceKind = 'deck' | 'phone' | 'tablet' | 'browser' | 'keypad';
/** Capture modes for an external keypad (how it is isolated from the OS). */
export type KeypadCaptureMode = 'exclusive' | 'shared' | 'hotkey';
const KEYPAD_CAPTURE_MODES: KeypadCaptureMode[] = ['exclusive', 'shared', 'hotkey'];
/** Is it a valid capture mode? (pure, for the API + manager). */
export function isKeypadCaptureMode(v: unknown): v is KeypadCaptureMode {
  return v === 'exclusive' || v === 'shared' || v === 'hotkey';
}
/** Classes that accept any page (everything that is not a physical deck). */
export function isGenericScreenKind(kind: unknown): boolean {
  return kind === 'phone' || kind === 'tablet' || kind === 'browser';
}
export type PageLayout = 'classic' | 'gridstack';

/**
 * Known physical models (fixed size in keys: cols × rows).
 * `encoders`/`lcdSegments`/`vid`/`pid` are optional so existing
 * presets do not break; on dial models they come from
 * `DEVICE_MODEL_INFO` in `@elgato-stream-deck/core` 7.9.0 (verified in
 * the installed package: `usb` + `controls` runtime, not just types).
 * `cols`×`rows` is the LCD button block (for Studio the keys
 * occupy columns 1..16 after an encoder; for Galleon rows 2..5 under
 * strip+encoders: the useful block is 16×2 and 3×4 respectively).
 */
export interface DeckModel {
  id: string;
  label: string;
  cols: number;
  rows: number;
  /** No. of physical encoders/dials (0 = no dials). */
  encoders?: number;
  /** No. of physical LCD segments/touch strips. */
  lcdSegments?: number;
  /** USB VID (from `DEVICE_MODEL_INFO[id].usb[0]` in the lib). */
  vid?: number | null;
  /** USB PID (from `DEVICE_MODEL_INFO[id].usb[0]` in the lib). */
  pid?: number | null;
}

export const DECK_MODELS: DeckModel[] = [
  { id: 'mini', label: 'Stream Deck Mini', cols: 3, rows: 2 },
  { id: 'mk2', label: 'Stream Deck MK.2', cols: 5, rows: 3 },
  { id: 'neo', label: 'Stream Deck Neo', cols: 4, rows: 2 },
  { id: 'xl', label: 'Stream Deck XL', cols: 8, rows: 4 },
  // + : 8 buttons 4×2 (120px), 4 encoders, 800×100 strip. VID 0x0FD9 PID 0x0084.
  { id: 'plus', label: 'Stream Deck +', cols: 4, rows: 2, encoders: 4, lcdSegments: 1, vid: 0x0fd9, pid: 0x0084 },
  // + XL: 36 buttons 9×4 (112px), 6 encoders, 1200×100 strip. VID 0x0FD9 PID 0x00C6.
  { id: 'plus-xl', label: 'Stream Deck + XL', cols: 9, rows: 4, encoders: 6, lcdSegments: 1, vid: 0x0fd9, pid: 0x00c6 },
  // Studio: 32 buttons in a 16×2 block (144×112 px, NOT square: the
  // current painting pipeline is square — detection yes, HW painting
  // rectangular support pending; see PR). 2 encoders, no strip.
  { id: 'studio', label: 'Stream Deck Studio', cols: 16, rows: 2, encoders: 2, lcdSegments: 0, vid: 0x0fd9, pid: 0x00aa },
  // Galleon K100 SD: 12 buttons in a 3×4 block (160px), 2 encoders,
  // 720×384 screen. Corsair VID 0x1B1C, PID 0x2B18 (lib match with
  // hidUsage/hidInterface; here identification only).
  { id: 'galleon-k100', label: 'Galleon K100 SD', cols: 3, rows: 4, encoders: 2, lcdSegments: 1, vid: 0x1b1c, pid: 0x2b18 },
];

export const DEFAULT_DECK_MODEL = 'mk2';

/* ------------------------------------------------------------------ *
 * External keypads ("Stream Deck without screens"): numpads/macropads  *
 * exposed by the `bundeck-input` helper over stdio (NDJSON protocol).  *
 * All pure and testable: no daemon imports.                            *
 * ------------------------------------------------------------------ */

/** Known keypad model (fixed size in keys: cols × rows). */
export interface KeypadModel {
  id: string;
  label: string;
  cols: number;
  rows: number;
  /** Known USB VID (null = documented generic, no own VID). */
  vid?: number | null;
  /** Known USB PID (null = documented generic). */
  pid?: number | null;
  /** Origin note (e.g. "genérico documentado"). */
  note?: string | null;
}

/**
 * Seed of known models. They are documented generics (no proprietary VID/PID):
 * any 17-key USB numpad fits `generic-17`.
 */
export const KEYPAD_MODELS: KeypadModel[] = [
  { id: 'generic-17', label: 'Numpad genérico 17 teclas', cols: 4, rows: 5, vid: null, pid: null, note: 'genérico documentado: cualquier numpad USB de 17 teclas (NumLock + 16)' },
  { id: 'generic-18', label: 'Numpad genérico 18 teclas', cols: 3, rows: 6, vid: null, pid: null, note: 'genérico documentado: numpad compacto de 18 teclas en 3 columnas' },
  { id: 'macropad-12', label: 'Macropad 12 teclas', cols: 3, rows: 4, vid: null, pid: null, note: 'genérico documentado: macropad 3×4 (sin pantallas)' },
  { id: 'macropad-6', label: 'Macropad 6 teclas', cols: 3, rows: 2, vid: null, pid: null, note: 'genérico documentado: macropad 3×2 (sin pantallas)' },
  { id: 'fpad-12', label: 'Pad F13–F24 (12 teclas)', cols: 4, rows: 3, vid: null, pid: null, note: 'genérico documentado: pad de función F13–F24 en 4×3' },
];

export const DEFAULT_KEYPAD_MODEL = 'generic-17';

/**
 * Canonical codes of the helper↔daemon protocol (`code` field).
 * `usage` (HID Keyboard/Keypad page 0x07) is the stable identity.
 */
export const KEYPAD_CANONICAL_CODES: string[] = [
  'NumLock',
  'NumpadDivide', 'NumpadMultiply', 'NumpadSubtract', 'NumpadAdd',
  'NumpadEnter', 'NumpadDecimal',
  'Numpad0', 'Numpad1', 'Numpad2', 'Numpad3', 'Numpad4',
  'Numpad5', 'Numpad6', 'Numpad7', 'Numpad8', 'Numpad9',
  ...Array.from({ length: 12 }, (_, i) => `F${13 + i}`),
];

/** HID Keyboard/Keypad page (0x07): canonical code → decimal usage. */
export const KEYPAD_CODE_TO_USAGE: Record<string, number> = {
  NumLock: 83,
  NumpadDivide: 84, NumpadMultiply: 85, NumpadSubtract: 86, NumpadAdd: 87,
  NumpadEnter: 88,
  Numpad1: 89, Numpad2: 90, Numpad3: 91, Numpad4: 92, Numpad5: 93,
  Numpad6: 94, Numpad7: 95, Numpad8: 96, Numpad9: 97,
  Numpad0: 98, NumpadDecimal: 99,
  F13: 104, F14: 105, F15: 106, F16: 107, F17: 108, F18: 109,
  F19: 110, F20: 111, F21: 112, F22: 113, F23: 114, F24: 115,
};

/** Inverse: decimal usage → canonical code. */
export const KEYPAD_USAGE_TO_CODE: Record<number, string> = Object.fromEntries(
  Object.entries(KEYPAD_CODE_TO_USAGE).map(([code, usage]) => [usage, code]),
);

/**
 * Normalizes a HID usage to its id on the Keyboard/Keypad page (0x07).
 *
 * The helper sends the FULL 32-bit usage (`0x07 << 16 | id`, e.g.
 * `0x070059` = 458841 = Numpad1), but the maps (`layout_map`),
 * validation (`validateKeypadLayout`, range 1..1024), selective grab and
 * the tests use the short id (e.g. 89). Without this normalization step 3
 * of the wizard bound `0x70059` keys that the PUT rejected ("the keys
 * are not saved") and injection resolved no key.
 *
 * Accepts a number or text (`"89"`, `"0x59"`, `"0x70059"`, `"458841"`);
 * returns the id (`0..0xFFFF`) or `null` if it is not a valid usage.
 * Canonical codes (`"Numpad1"`) are NOT usages: they return `null`
 * (they are resolved via `KEYPAD_CODE_TO_USAGE` where appropriate).
 */
export function hidFromUsageId(v: unknown): number | null {
  let n: number;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return null;
    n = Math.trunc(v);
  } else if (typeof v === 'string') {
    const t = v.trim();
    if (!t) return null;
    n = /^0x/i.test(t) ? Number.parseInt(t, 16) : Number.parseInt(t, 10);
    if (!Number.isFinite(n)) return null;
    n = Math.trunc(n);
  } else {
    return null;
  }
  if (n < 0 || n > 0xffffffff) return null;
  // Keyboard/Keypad page (0x07): strip the page, keep the id.
  if (n > 0xffff && (n >>> 16) === 0x07) return n & 0xffff;
  if (n > 0xffff) return null;
  return n;
}

/**
 * Default map usage(string) → position of the generic 17-key numpad
 * on a 4×5 grid (20 cells; 11/17/19 free due to the wide keys):
 *
 *   [NumLock][/][*][-]  →  0  1  2  3
 *   [7][8][9][+]        →  4  5  6  7
 *   [4][5][6](+)        →  8  9 10  ·
 *   [1][2][3][Enter]    → 12 13 14 15
 *   [0··][.][Enter]     → 16 18  ·
 */
export const DEFAULT_KEYPAD_USAGE_MAP: Record<string, number> = {
  '83': 0, '84': 1, '85': 2, '86': 3,
  '95': 4, '96': 5, '97': 6, '87': 7,
  '92': 8, '93': 9, '94': 10,
  '89': 12, '90': 13, '91': 14, '88': 15,
  '98': 16, '99': 18,
};

/** Effective size of a keypad (cols/rows override > model > 4×5). */
export function resolveKeypadSize(device: Pick<LogicalDevice, 'cols' | 'rows' | 'layout_model' | 'model'>): { cols: number; rows: number } {
  if (Number.isFinite(device.cols as number) && Number.isFinite(device.rows as number)) {
    return { cols: Number(device.cols), rows: Number(device.rows) };
  }
  const modelId = device.layout_model ?? device.model ?? DEFAULT_KEYPAD_MODEL;
  const model = KEYPAD_MODELS.find((m) => m.id === modelId)
    ?? KEYPAD_MODELS.find((m) => m.id === DEFAULT_KEYPAD_MODEL)!;
  return { cols: model.cols, rows: model.rows };
}

/**
 * Normalizes `layout_map` (object or serialized JSON) to a plain
 * usage/code → position object. Invalid entries are discarded (no crash).
 */
export function parseLayoutMap(v: unknown): Record<string, number> {
  let cur: any = v;
  if (typeof cur === 'string') {
    const t = cur.trim();
    if (!t) return {};
    try {
      cur = JSON.parse(t);
    } catch {
      return {};
    }
  }
  if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return {};
  const out: Record<string, number> = {};
  for (const [k, val] of Object.entries(cur)) {
    const n = typeof val === 'number' ? val : Math.floor(Number(val));
    if (k && Number.isInteger(n)) out[k] = n;
  }
  return out;
}

/**
 * Resolves usage → key position: the device's `layout_map`
 * (key = decimal usage or canonical code) or the default map.
 * Returns null if there is no key for that usage.
 *
 * Both the incoming `usage` (the helper sends the full `0x070059`) and
 * the map keys (old `0x70059` leftovers from recordings with the scale
 * bug) are normalized to the short id via `hidFromUsageId`: old maps
 * are healed on the fly without migrating the DB.
 */
export function resolveKeypadPosition(
  device: Pick<LogicalDevice, 'layout_map' | 'layout_model'>,
  usage: number,
  code?: string | null,
): number | null {
  const customRaw = parseLayoutMap(device?.layout_map);
  // Normalized view: numeric/hex keys → short id; codes as-is.
  const custom: Record<string, number> = {};
  for (const [k, val] of Object.entries(customRaw)) {
    const h = hidFromUsageId(k);
    custom[h === null ? k : String(h)] = val;
  }
  const hid = hidFromUsageId(usage);
  const uKey = hid === null ? String(usage) : String(hid);
  if (custom[uKey] !== undefined) return custom[uKey];
  if (code && custom[code] !== undefined) return custom[code];
  if (DEFAULT_KEYPAD_USAGE_MAP[uKey] !== undefined) return DEFAULT_KEYPAD_USAGE_MAP[uKey];
  if (code) {
    const u = KEYPAD_CODE_TO_USAGE[code];
    if (u !== undefined && DEFAULT_KEYPAD_USAGE_MAP[String(u)] !== undefined) {
      return DEFAULT_KEYPAD_USAGE_MAP[String(u)];
    }
  }
  return null;
}

export interface KeypadLayoutIssue {
  key: string;
  problem: string;
}

/**
 * Validates a usage/code → position map against a size:
 * - non-empty keys (HID usage 1..1024 in decimal, hex `0x..`
 *   case-insensitive or the helper's full usage `0x07<<16|id`, or a canonical
 *   code); hex keys are normalized to the short decimal id in `parsed`
 *   (e.g. `0x59`/`0X59`/`458841` → `'89'`);
 * - integer positions within `cols*rows`;
 * - no duplicate positions or duplicate normalized keys.
 * Pure and testable (used by POST/PUT /devices and by the manager on load).
 */
export function validateKeypadLayout(
  map: unknown,
  size: { cols: number; rows: number },
): { ok: boolean; errors: KeypadLayoutIssue[]; parsed: Record<string, number> } {
  const errors: KeypadLayoutIssue[] = [];
  if (!map || typeof map !== 'object' || Array.isArray(map)) {
    return { ok: false, errors: [{ key: '', problem: 'layout_map debe ser un objeto usage/code → posición' }], parsed: {} };
  }
  const cells = size.cols * size.rows;
  const parsed: Record<string, number> = {};
  const seenPos = new Map<number, string>();
  for (const [k, raw] of Object.entries(map as Record<string, unknown>)) {
    const key = String(k);
    const isCode = (KEYPAD_CANONICAL_CODES as string[]).includes(key);
    // Usages: short decimal, hex `0x..` (any case) or the helper's full usage
    // (0x07<<16|id). It is normalized to the short decimal id so that
    // the PUT accepts what the wizard binds (`usageKey` emits `0x59` in
    // uppercase) and old maps are healed on save.
    let normKey: string | null = null;
    if (isCode) {
      normKey = key;
    } else {
      const hid = hidFromUsageId(key);
      if (hid !== null && hid >= 1 && hid <= 1024) normKey = String(hid);
    }
    if (!key || normKey === null) {
      errors.push({ key, problem: 'clave debe ser un usage HID (1..1024) o un código canónico (Numpad0-9, F13-F24…)' });
      continue;
    }
    if (parsed[normKey] !== undefined) {
      errors.push({ key, problem: `clave duplicada (ya existe «${normKey}»)` });
      continue;
    }
    const n = typeof raw === 'number' ? raw : Math.floor(Number(raw));
    if (!Number.isInteger(n) || n < 0 || n >= cells) {
      errors.push({ key, problem: `posición debe estar entre 0 y ${cells - 1}` });
      continue;
    }
    const clash = seenPos.get(n);
    if (clash !== undefined) {
      errors.push({ key, problem: `posición ${n} duplicada (ya usada por «${clash}»)` });
      continue;
    }
    seenPos.set(n, normKey);
    parsed[normKey] = n;
  }
  return { ok: errors.length === 0, errors, parsed };
}

/** `devices` row (structural shape; db.ts defines the canonical interface). */
export interface LogicalDevice {
  id: string;
  name: string;
  kind: DeviceKind;
  /** DPRE model (deck only). */
  model?: string | null;
  /** Effective size in keys (deck only; from the model or custom). */
  cols?: number | null;
  rows?: number | null;
  /** HID path of the bound HW (optional, informational). */
  hw_path?: string | null;
  /** USB identity of the bound HW (keypad only; for re-matching). */
  hw_vid?: number | null;
  hw_pid?: number | null;
  hw_serial?: string | null;
  /** How the keypad is captured (keypad only). */
  capture_mode?: KeypadCaptureMode | null;
  /** Swallow the key at the OS level (keypad only; 1 = yes, 0 = no). */
  swallow?: number | null;
  /** Keypad layout model (e.g. 'generic-17'). */
  layout_model?: string | null;
  /** usage/code → position map (object or serialized JSON). */
  layout_map?: Record<string, number> | string | null;
}

/** Minimal view of a page for checking compatibility. */
export interface PageView {
  id: string;
  profile_id: string;
  name: string;
  is_folder: number;
  parent_id?: string | null;
  grid_cols?: number | null;
  grid_rows?: number | null;
  data: any;
}

export interface CompatResult {
  ok: boolean;
  /** Human-readable reason (e.g. «está en modo libre y un Stream Deck solo admite cuadrícula»). */
  why?: string;
  /** Short reason for the `title`/badge (e.g. «modo libre», «tamaño 4×3»). */
  short?: string;
}

const DEFAULT_COLS = 5;
const DEFAULT_ROWS = 3;

function parseData(d: any): Record<string, any> {
  let cur: any = d;
  // Tolerates historical double/triple encoding (JSON.stringify layers
  // accumulated when re-sending the already-serialized TEXT in updatePage).
  for (let i = 0; i < 5 && typeof cur === 'string'; i++) {
    const t = cur.trim();
    if (!t) return {};
    try {
      cur = JSON.parse(t);
    } catch {
      return {};
    }
  }
  if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return {};
  return cur;
}

/** Page `layoutMode`: 'gridstack' (free) or 'classic' (grid). */
export function parseLayoutMode(pageData: any): PageLayout {
  return parseData(pageData)?.layoutMode === 'gridstack' ? 'gridstack' : 'classic';
}

/**
 * Hardware device that locks the layout of a free page
 * (`data.lockedByDevice = deviceId`): no drag or resize in the UI, the
 * layout is dictated by the design chosen in its settings. Tolerates the
 * historical double encoding just like `parseData`.
 */
export function pageLockedBy(pageData: any): string | null {
  const d = parseData(pageData);
  const v = (d as any)?.lockedByDevice;
  return typeof v === 'string' && v ? v : null;
}

/**
 * Effective size of a page: own columns → profile → 5×3 default.
 * `profileData` is `profiles.data` (with `gridCols`/`gridRows`).
 */
export function resolvePageSize(
  page: Pick<PageView, 'grid_cols' | 'grid_rows'>,
  profileData?: any,
): { cols: number; rows: number } {
  const pd = parseData(profileData);
  const cols = page.grid_cols ?? pd.gridCols ?? DEFAULT_COLS;
  const rows = page.grid_rows ?? pd.gridRows ?? DEFAULT_ROWS;
  return { cols, rows };
}

export function resolvePageView(page: PageView, profileData?: any): {
  cols: number;
  rows: number;
  layout: PageLayout;
} {
  const { cols, rows } = resolvePageSize(page, profileData);
  return { cols, rows, layout: parseLayoutMode(page.data) };
}

/** Effective size of a logical deck (from its model or its own cols/rows). */
export function resolveDeckSize(device: LogicalDevice): { cols: number; rows: number } | null {
  if (device.kind !== 'deck') return null;
  if (Number.isFinite(device.cols as number) && Number.isFinite(device.rows as number)) {
    return { cols: Number(device.cols), rows: Number(device.rows) };
  }
  const model = DECK_MODELS.find((m) => m.id === device.model)
    ?? DECK_MODELS.find((m) => m.id === DEFAULT_DECK_MODEL)!;
  return { cols: model.cols, rows: model.rows };
}

/**
 * Can this device display this page?
 * `hwGrid` (optional) is the detected geometry of the connected physical HW:
 * if known, it takes precedence over the configured model for decks.
 * A keypad is treated as a deck (classic + exact size): it has no
 * screens, but its keys occupy grid positions.
 */
export function checkPageCompatibility(
  page: PageView,
  device: LogicalDevice,
  profileData?: any,
  hwGrid?: { cols: number; rows: number } | null,
): CompatResult {
  if (device.kind !== 'deck' && device.kind !== 'keypad') return { ok: true };
  const noun = device.kind === 'keypad' ? 'un keypad' : 'un Stream Deck';
  const view = resolvePageView(page, profileData);
  if (view.layout !== 'classic') {
    // Free page locked by hardware ("add screen" on a keypad): the
    // layout is fixed by the design in its settings, with no drag/resize. Only valid
    // for the device that locks it and at its exact size.
    if (device.kind === 'keypad' && pageLockedBy(page.data) === device.id) {
      const want = hwGrid ?? resolveKeypadSize(device);
      if (want && (view.cols !== want.cols || view.rows !== want.rows)) {
        return {
          ok: false,
          why: `es de ${view.cols}×${view.rows} y el dispositivo es de ${want.cols}×${want.rows}`,
          short: `tamaño ${view.cols}×${view.rows}`,
        };
      }
      return { ok: true };
    }
    return {
      ok: false,
      why: `está en modo libre y ${noun} solo admite cuadrícula`,
      short: 'modo libre',
    };
  }
  const want = device.kind === 'keypad'
    ? (hwGrid ?? resolveKeypadSize(device))
    : (hwGrid ?? resolveDeckSize(device));
  if (want && (view.cols !== want.cols || view.rows !== want.rows)) {
    return {
      ok: false,
      why: `es de ${view.cols}×${view.rows} y el dispositivo es de ${want.cols}×${want.rows}`,
      short: `tamaño ${view.cols}×${view.rows}`,
    };
  }
  return { ok: true };
}

/**
 * Guesses the DPRE model from a detected geometry
 * (e.g. the one exposed by the driver's `getGridGeometry()`).
 * NOTE: it is only a fallback with no real identity. + and Neo share 4×2:
 * without `modelInfo` the first catalog match is `neo`, so
 * a + without modelInfo would be labeled Neo (which is why the live path prefers
 * the library id, see `resolveLiveDeckModelId`).
 */
export function guessDeckModel(grid: { cols: number; rows: number } | null | undefined): string | null {
  if (!grid) return null;
  return DECK_MODELS.find((m) => m.cols === grid.cols && m.rows === grid.rows)?.id ?? null;
}

/**
 * Translates the `DeviceModelId` from `@elgato-stream-deck/core` 7.9.0
 * (`streamDeck.modelInfo.id`, e.g. `'original-mk2'`, `'plus-xl'`,
 * `'galleon-k100'`) to the BunDeck catalog id (`'mk2'`, `'plus-xl'`, …).
 * Modules 6/15/32 share a grid with mini/mk2/xl and map to
 * those presets. Returns null for ids with no preset (pedal, network-dock…)
 * or non-string/empty entries.
 */
export function deckModelIdFromLibModelId(libModelId: unknown): string | null {
  if (typeof libModelId !== 'string' || !libModelId) return null;
  switch (libModelId) {
    case 'mini':
    case '6-module':
      return 'mini';
    case 'original':
    case 'originalv2':
    case 'original-mk2':
    case 'original-mk2-scissor':
    case '15-module':
    case '15-module-scissor':
      return 'mk2';
    case 'xl':
    case '32-module':
      return 'xl';
    case 'neo':
      return 'neo';
    case 'plus':
      return 'plus';
    case 'plus-xl':
      return 'plus-xl';
    case 'studio':
      return 'studio';
    case 'galleon-k100':
      return 'galleon-k100';
    default:
      return null;
  }
}

/**
 * BunDeck model of the live hardware: if the library reports
 * `modelInfo.id`, that one wins (mapped); `guessDeckModel` is used ONLY
 * as a fallback when there is no library id. With an id present but no
 * preset the result is null (do not invent by grid: a future
 * 4×2 model with dials must not be labeled Neo).
 */
export function resolveLiveDeckModelId(
  libModelId: unknown,
  grid: { cols: number; rows: number } | null | undefined,
): string | null {
  if (typeof libModelId === 'string' && libModelId) {
    return deckModelIdFromLibModelId(libModelId);
  }
  return guessDeckModel(grid);
}

/**
 * Is this deviceId that of the dev Virtual Deck SIMULATOR (item 234)?
 * Its own, unmistakable namespace (`virtual-plus-1`, `virtual-plus-xl-1`):
 * never that of the physical one (`streamdeck-local`) nor the future `virt:` of the
 * user-facing GPUI Virtual Deck (item 237, another process/surface).
 */
export function isVirtualDevDeviceId(deviceId: string): boolean {
  return String(deviceId ?? '').startsWith('virtual-plus');
}

/** Is this deviceId the physical hardware session? */
export function isHardwareDeviceId(deviceId: string): boolean {
  return (
    deviceId === 'streamdeck-local'
    || deviceId.startsWith('streamdeck')
    || deviceId.startsWith('hw:')
    || deviceId.startsWith('hardware:')
  );
}

export interface AssignmentFix {
  /** deviceId → pageId (only valid assignments after the repair). */
  assignments: Record<string, string>;
  /** Assignments that had to be removed (for toasts/logs). */
  dropped: Array<{ deviceId: string; deviceName: string; pageName: string; reason: string }>;
  /** Devices left without a compatible screen. */
  unassigned: Array<{ deviceId: string; deviceName: string }>;
}

/**
 * Repairs a profile's assignments (pure, testable):
 * - removes those pointing to non-existent or incompatible devices/pages;
 * - auto-assigns to each device with no screen the first root page
 *   (not a folder, no parent) that is compatible; if there is none, it stays unassigned.
 */
export function fixAssignments(opts: {
  pages: PageView[];
  devices: LogicalDevice[];
  assignments: Record<string, string | null>;
  profileData?: any;
  hwGrid?: { cols: number; rows: number } | null;
}): AssignmentFix {
  const { pages, devices, profileData, hwGrid } = opts;
  const byId = new Map(pages.map((p) => [p.id, p]));
  const out: Record<string, string> = {};
  const dropped: AssignmentFix['dropped'] = [];
  const unassigned: AssignmentFix['unassigned'] = [];

  const roots = pages.filter((p) => p.is_folder === 0 && (p.parent_id ?? null) === null);

  for (const d of devices) {
    const current = opts.assignments[d.id] ?? null;
    const page = current ? byId.get(current) : undefined;
    if (page) {
      const c = checkPageCompatibility(page, d, profileData, hwGrid);
      if (c.ok) {
        out[d.id] = page.id;
        continue;
      }
      dropped.push({
        deviceId: d.id,
        deviceName: d.name,
        pageName: page.name,
        reason: c.why ?? 'incompatible',
      });
    }
    const fallback = roots.find((p) => checkPageCompatibility(p, d, profileData, hwGrid).ok);
    if (fallback) {
      out[d.id] = fallback.id;
    } else {
      unassigned.push({ deviceId: d.id, deviceName: d.name });
    }
  }
  return { assignments: out, dropped, unassigned };
}

/**
 * Resolves the page a device must display in a profile:
 * the assigned one if it exists and belongs to the profile, or the given fallback
 * (normally the profile's first page). Pure and testable.
 * Same rule as `pageFor` in `navigateProfileTo` (ws.ts).
 */
export function resolveAssignedPageForDevice(opts: {
  assignments: Record<string, string>;
  pageProfileIdOf: (pageId: string) => string | null;
  profileId: string;
  deviceId: string;
  firstPageId: string | null;
}): string | null {
  const want = opts.assignments[opts.deviceId];
  if (want) {
    try {
      if (opts.pageProfileIdOf(want) === opts.profileId) return want;
    } catch { /* falls back to the fallback */ }
  }
  return opts.firstPageId;
}

/**
 * Diagnoses why `pickHwDeckForRepaint` returned null (for the warn
 * on the PUT assignments: never again a silently skipped repaint).
 */
export function diagnoseHwPickMiss(opts: {
  devices: LogicalDevice[];
  changedDeckIds: string[];
  connectedPath: string | null;
  hwGrid: { cols: number; rows: number } | null;
}): string {
  const byId = new Map(opts.devices.map((d) => [d.id, d]));
  const changed = opts.changedDeckIds
    .map((id) => byId.get(id))
    .filter((d): d is LogicalDevice => !!d && d.kind === 'deck');
  if (changed.length === 0) return 'ningún deck cambiado existe como deck lógico';
  if (opts.connectedPath) {
    const bound = changed.find((d) => d.hw_path === opts.connectedPath);
    if (!bound) {
      return `ningún deck cambiado enlaza hw_path con el path conectado (${opts.connectedPath})`;
    }
  }
  if (opts.devices.some((d) => d.kind === 'deck' && d.hw_path)) {
    return 'existe un deck con hw_path enlazado y ningún deck cambiado sin enlazar empuja al HW';
  }
  if (opts.hwGrid) {
    const mismatched = changed.filter((d) => {
      const s = resolveDeckSize(d);
      return s === null || s.cols !== opts.hwGrid!.cols || s.rows !== opts.hwGrid!.rows;
    });
    if (mismatched.length === changed.length) {
      return `geometría viva ${opts.hwGrid.cols}×${opts.hwGrid.rows} no coincide con ningún deck cambiado (${changed.map((d) => {
        const s = resolveDeckSize(d);
        return `${d.id}:${s ? `${s.cols}×${s.rows}` : '?'}${d.model ? '' : ' (model:null→mk2 por defecto)'}`;
      }).join(', ')})`;
    }
  }
  return 'sin candidato (caso no clasificado)';
}
/**
 * Which logical deck should the physical HW follow when assignments change?
 * (pure, testable). Rules:
 * - Only decks with a non-null requested page matter (`changedDeckIds`).
 * - An explicit `hw_path` match with the connected path wins.
 * - If any deck has `hw_path`, an unbound deck does not push to the HW.
 * - With no bindings, the changed deck whose geometry matches the HW's
 *   (or the HW's geometry is unknown) is a candidate.
 * Returns the deviceId or null (do not push: the HW stays where it is).
 */
export function pickHwDeckForRepaint(opts: {
  devices: LogicalDevice[];
  changedDeckIds: string[];
  connectedPath: string | null;
  hwGrid: { cols: number; rows: number } | null;
}): string | null {
  const byId = new Map(opts.devices.map((d) => [d.id, d]));
  const changed = opts.changedDeckIds
    .map((id) => byId.get(id))
    .filter((d): d is LogicalDevice => !!d && d.kind === 'deck');
  if (changed.length === 0) return null;
  if (opts.connectedPath) {
    const bound = changed.find((d) => d.hw_path === opts.connectedPath);
    if (bound) return bound.id;
  }
  if (opts.devices.some((d) => d.kind === 'deck' && d.hw_path)) return null;
  const sized = opts.hwGrid
    ? changed.filter((d) => {
        const s = resolveDeckSize(d);
        return s !== null && s.cols === opts.hwGrid!.cols && s.rows === opts.hwGrid!.rows;
      })
    : changed;
  return sized[0]?.id ?? null;
}
