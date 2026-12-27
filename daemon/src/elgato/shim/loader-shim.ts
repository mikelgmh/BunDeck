/**
 * loader-shim.ts — Integration of the Elgato shim in the current Worker.
 *
 * Generates, in the plugin's installed folder (`<data>/plugins/<id>/`):
 *  1. `elgato-shim-sdk.js` — transpiled copy of `shim/sdk.ts` (the fake
 *     `@elgato/streamdeck`). No dependencies, no extra processes.
 *  2. `elgato/node_modules/@elgato/streamdeck/` (+ `node_modules/...`) —
 *     stub that re-exports the SDK, so the ORIGINAL CodePath resolves
 *     `@elgato/streamdeck` without touching its sources or depending on npm.
 *  3. `shim-bridge.js` — BunDeck entry (`register(api)`) that imports the
 *     CodePath (side-effect: auto-registers in the shim) and publishes ONE
 *     BunDeck action per Elgato Keypad action.
 *
 * The converted manifest points `main: 'shim-bridge.js'`, so the plugin
 * runs in the standard `ExternalPluginWorker`: real timeout with
 * `Worker.terminate()`, permissions mediated in the parent, no `node -port`
 * nor `Bun.serve` per plugin.
 */
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ElgatoReport } from '../manifest';
import { detectElgatoCodeStyle, type ElgatoCodeStyle } from './detect';

/** Re-exported for convenience (implementation in sdk.ts). */
export { buildSettingsSchema } from './sdk';
/** Re-exported for convenience (implementation in detect.ts). */
export { detectElgatoCodeStyle, importsElgatoSdk, looksLikeRawProtocol } from './detect';
export type { ElgatoCodeStyle } from './detect';

/** Inactivity after which the Worker is released (ms). */
export const SHIM_IDLE_MS = 60_000;
/** Version of the generated bridge format. */
export const SHIM_BRIDGE_VERSION = 3;

/**
 * Feature-flag: `BUNDECK_ELGATO_SHIM=0|false` returns to the legacy
 * per-process runtime (`elgato/host.ts`, deprecated). By default the shim is
 * active: zero `node` processes and zero `Bun.serve` per plugin.
 */
export function isShimEnabled(): boolean {
  const v = (process.env.BUNDECK_ELGATO_SHIM ?? '').trim().toLowerCase();
  return !(v === '0' || v === 'false' || v === 'no' || v === 'off');
}

/** Is the analysis report runnable in the shim? (JS + Keypad + CodePath). */
export function isShimCapable(report: ElgatoReport, codeText?: string | null): boolean {
  if (!report || !report.compatible) return false;
  if (report.runtime === 'native') return false;
  if (!report.codePath) return false;
  // Raw path (raw WebSocket protocol, no SDK): also capable —
  // the bridge generates the in-Worker raw adapter (no extra processes).
  if (typeof codeText === 'string' && codeText.trim()) {
    const style = detectElgatoCodeStyle(codeText);
    if (style === 'raw') return report.actions.some((a) => a.status === 'ok');
  }
  return report.actions.some((a) => a.status === 'ok');
}

/** `needs-manual` reason for the diagnostic registration. */
export function needsManualReason(report: ElgatoReport, codeText?: string | null): string {
  const reasons = [...(report.reasons ?? [])];
  if (report.runtime === 'native') {
    reasons.unshift('CodePath nativo (exe/dll/so): el shim solo ejecuta JS dentro del Worker');
  }
  if (!report.actions.some((a) => a.status === 'ok')) {
    reasons.unshift('Sin acciones Keypad ni Encoder ejecutables en el shim');
  }
  if (!report.codePath) {
    // With no CodePath the raw style has no possible adapter: the binary
    // (esbuild/rollup) must be generated first (`npm run bundle/build`).
    const style = typeof codeText === 'string' && codeText.trim() ? detectElgatoCodeStyle(codeText) : 'unknown';
    if (style === 'raw') {
      reasons.unshift('Raw sin adaptador: el plugin habla WebSocket en crudo pero no hay CodePath ejecutable (genera bin/plugin.js con esbuild/rollup y reimporta)');
    } else {
      reasons.unshift('Sin CodePath ejecutable en el paquete');
    }
  }
  return `needs-manual (shim v1): ${reasons.join('; ') || 'no analizable'}`;
}

/** Chooses the CodePath by platform (Win→CodePathWin, Mac→CodePathMac). */
export function resolveCodePathFor(elgato: any, platform: NodeJS.Platform = process.platform): string | null {
  if (!elgato || typeof elgato !== 'object') return null;
  const { CodePath, CodePathMac, CodePathWin } = elgato;
  let pick: unknown = null;
  if (platform === 'win32') pick = CodePathWin ?? CodePath ?? CodePathMac;
  else if (platform === 'darwin') pick = CodePathMac ?? CodePath ?? CodePathWin;
  else pick = CodePath ?? CodePathWin ?? CodePathMac;
  if (typeof pick !== 'string' || !pick.trim()) return null;
  return pick.trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

export interface ShimActionMap {
  shortId: string;
  uuid: string;
  /** Declared Elgato controllers (surface guard in the shim; absent = legacy). */
  controllers?: string[];
}

export interface WriteShimOpts {
  /** Installed root of the plugin (`<data>/plugins/<id>/`). */
  dest: string;
  /** Copy of the original package (`<dest>/elgato`). */
  elgatoDir: string;
  pluginId: string;
  /** CodePath relative within elgatoDir (e.g. `bin/plugin.js`). */
  codeRel: string;
  actions: ShimActionMap[];
  /** Elgato UUID of the plugin (raw path: `-pluginUUID` and registration). */
  elgatoUuid?: string;
  /** Force style (`sdk` by default); if omitted it is detected from the CodePath. */
  codeStyle?: ElgatoCodeStyle;
}

export interface WriteShimResult {
  sdkFile: string; // base name within dest
  bridgeFile: string; // base name within dest (manifest.main)
  codeStyle: ElgatoCodeStyle;
  /** Entry that imports the bridge, relative to dest (raw: generated copy). */
  entryRel: string;
}

function shimSourcePath(file: string): string {
  try {
    return path.join(path.dirname(fileURLToPath(import.meta.url)), file);
  } catch {
    return path.join(path.dirname(new URL(import.meta.url).pathname), file);
  }
}

function relPosix(fromDir: string, toFile: string): string {
  return path.relative(fromDir, toFile).split(path.sep).join('/');
}

/**
 * Transpiles a shim source (`sdk.ts`, `raw-transport.ts`) → JS (Bun.Transpiler)
 * or copies it as .ts (fallback). Rewrites relative imports to the
 * materialized SDK name (the transpiler does not touch them).
 */
function materialize(dest: string, srcName: string, outBase: string, sdkFile?: string): string {
  const src = fs.readFileSync(shimSourcePath(srcName), 'utf8');
  const js = `${outBase}.js`;
  const rewrite = (text: string): string => {
    if (!sdkFile) return text;
    return text.replace(/from\s+['"]\.\/sdk['"]/g, `from "./${sdkFile}"`);
  };
  try {
    const T = (globalThis as any).Bun?.Transpiler;
    if (typeof T === 'function') {
      const out = new T({ loader: 'ts' }).transformSync(src, 'ts');
      fs.writeFileSync(path.join(dest, js), rewrite(out));
      return js;
    }
  } catch { /* fallback below */ }
  fs.writeFileSync(path.join(dest, `${outBase}.ts`), rewrite(src));
  return `${outBase}.ts`;
}

/** Transpiles sdk.ts → JS (Bun.Transpiler) or copies it as .ts (fallback). */
function materializeSdk(dest: string): string {
  return materialize(dest, 'sdk.ts', 'elgato-shim-sdk');
}

function writeSdkStub(packageRoot: string, sdkAbs: string): void {
  const stubDir = path.join(packageRoot, 'node_modules', '@elgato', 'streamdeck');
  fs.mkdirSync(stubDir, { recursive: true });
  fs.writeFileSync(
    path.join(stubDir, 'package.json'),
    JSON.stringify({ name: '@elgato/streamdeck', version: '0.0.0-shim-bundeck', type: 'module', main: './index.js' })
  );
  const rel = relPosix(stubDir, sdkAbs);
  const prefix = rel.startsWith('.') ? rel : `./${rel}`;
  fs.writeFileSync(
    path.join(stubDir, 'index.js'),
    `// Stub BunDeck: redirige '@elgato/streamdeck' al shim en-Worker.\n` +
    `export * from "${prefix}";\n` +
    `import __shimDefault from "${prefix}";\n` +
    `export default __shimDefault;\n`
  );
}

/** `ws` stub → virtual socket of the raw transport (raw path only). */
function writeWsStub(packageRoot: string, rawAbs: string): void {
  const stubDir = path.join(packageRoot, 'node_modules', 'ws');
  fs.mkdirSync(stubDir, { recursive: true });
  fs.writeFileSync(
    path.join(stubDir, 'package.json'),
    JSON.stringify({ name: 'ws', version: '0.0.0-shim-bundeck', type: 'module', main: './index.js' })
  );
  const rel = relPosix(stubDir, rawAbs);
  const prefix = rel.startsWith('.') ? rel : `./${rel}`;
  fs.writeFileSync(
    path.join(stubDir, 'index.js'),
    `// Stub BunDeck: redirige 'ws' al socket virtual en-Worker (sin red).\n` +
    `export { VirtualElgatoSocket as default, VirtualElgatoSocket as WebSocket, VirtualElgatoSocket, getRawHost, createRawHost, installRawGlobals, RAW_TRANSPORT_VERSION } from "${prefix}";\n`
  );
}

const BRIDGE_TEMPLATE = `// AUTO-GENERATED by BunDeck (elgato shim, bridge v__BRIDGE_VERSION__). Do not edit.
// One BunDeck action per Elgato action (Keypad and/or Encoder, per the
// declared controllers); the original CodePath is imported as-is and
// auto-registers in the fake @elgato/streamdeck. Encoder gestures arrive
// through the same onAction handler with trigger/ticks/pressed context.
import { createElgatoShim } from "__SDK_REL__";
import "__CODE_REL__";

const PLUGIN_ID = "__PLUGIN_ID__";
const ACTIONS = __ACTIONS_JSON__;

let shim = null;

export function register(api) {
  shim = createElgatoShim(api, { pluginId: PLUGIN_ID, elgatoDir: "elgato", actions: ACTIONS });
  for (const a of ACTIONS) {
    api.onAction(a.shortId, async (params, context) => shim.fireKey(a.uuid, { params, context }));
  }
}
`;

const RAW_BRIDGE_TEMPLATE = `// AUTO-GENERATED by BunDeck (elgato shim raw, bridge v__BRIDGE_VERSION__). Do not edit.
// The CodePath speaks the raw WebSocket protocol (no SDK): BEFORE importing
// it, the virtual transport (socket + argv) is installed. The import is
// DYNAMIC on purpose: a static import would be hoisted and arrive before
// the globals. Everything runs in the current Worker, no extra processes
// or servers.
import { createRawHost, installRawGlobals } from "__RAW_REL__";

const PLUGIN_ID = "__PLUGIN_ID__";
const ELGATO_UUID = "__ELGATO_UUID__";
const REGISTER_EVENT = "__REGISTER_EVENT__";
const ACTIONS = __ACTIONS_JSON__;
const CODE_REL = "__CODE_REL__";

export async function register(api) {
  const host = createRawHost(api, { pluginId: PLUGIN_ID, elgatoDir: "elgato", actions: ACTIONS, elgatoUuid: ELGATO_UUID, registerEvent: REGISTER_EVENT });
  installRawGlobals(host, { elgatoUuid: ELGATO_UUID, registerEvent: REGISTER_EVENT });
  await import(CODE_REL);
  for (const a of ACTIONS) {
    api.onAction(a.shortId, async (params, context) => host.fireKey(a.uuid, { params, context }));
  }
}
`;

/** Reads the installed CodePath (if it exists) to detect the style. */
function readCodeText(elgatoDir: string, codeRel: string): string | null {
  try {
    if (!codeRel || codeRel.includes('..') || path.isAbsolute(codeRel)) return null;
    const abs = path.join(elgatoDir, codeRel);
    const st = fs.statSync(abs);
    if (!st.isFile() || st.size > 2 * 1024 * 1024) return null;
    return fs.readFileSync(abs, 'utf8');
  } catch {
    return null;
  }
}

/**
 * Does the source import the installable `ws` (`from "ws"`, `import("ws")`,
 * `require("ws")`)? The `ws://` prefixes in URLs do not count.
 */
export function hasBareWsSpecifier(code: string): boolean {
  if (typeof code !== 'string') return false;
  return /from\s+['"]ws['"]/.test(code)
    || /import\s*\(\s*['"]ws['"]\s*\)/.test(code)
    || /require\s*\(\s*['"]ws['"]\s*\)/.test(code);
}

/**
 * Rewrites the entry's `ws` specifiers toward the virtual transport.
 *
 * Why: Bun ships a built-in `ws` module with priority over
 * `node_modules` (neither tsconfig `paths` nor `Bun.plugin(onResolve)` sees
 * it), so the `node_modules/ws` stub is NOT enough. The generated copy
 * (`shim-raw-entry.js`, next to the original so as not to break its relative
 * imports) redirects `from "ws"` / `import("ws")` / `require("ws")` to the
 * in-Worker transport. Original sources are not touched.
 */
export function rewriteWsSpecifier(code: string, rel: string): string {
  return code
    .replace(/from\s+(['"])ws\1/g, `from $1${rel}$1`)
    .replace(/import\s*\(\s*(['"])ws\1\s*\)/g, `import($1${rel}$1)`)
    .replace(/require\s*\(\s*(['"])ws\1\s*\)/g, `require($1${rel}$1)`);
}

/**
 * Raw source preference: if the CodePath is NOT raw style (e.g. a
 * `bin/plugin.js` bundled with esbuild/rollup that carries `ws` inside and no longer
 * imports the SDK), it looks for a raw source among the package's .js files (same
 * action UUID) to use as the bridge entry. With no sources there is no
 * possible adapter: returns null.
 */
export function findRawSourceEntry(
  elgatoDir: string, skipRel: string, actions: ShimActionMap[],
): string | null {
  const normSkip = skipRel.replace(/\\/g, '/');
  const uuids = new Set(actions.map((a) => a.uuid));
  // Needles: action UUIDs + plugin prefixes (`com.x.a` → `com.x`).
  for (const u of [...uuids]) {
    const dot = u.lastIndexOf('.');
    if (dot > 0) uuids.add(u.slice(0, dot));
  }
  const cands: string[] = [];
  const walk = (dir: string, rel: string, depth: number): void => {
    if (depth > 2) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch { return; }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name === '.git' || e.name.startsWith('shim-raw-entry')) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { walk(path.join(dir, e.name), r, depth + 1); continue; }
      if (!/\.(m|c)?js$/.test(e.name)) continue;
      if (r === normSkip) continue;
      cands.push(r);
    }
  };
  walk(elgatoDir, '', 0);
  // Top level first (sources next to the manifest), then the rest.
  cands.sort((a, b) => a.split('/').length - b.split('/').length);
  for (const r of cands) {
    const text = readCodeText(elgatoDir, r);
    if (!text || detectElgatoCodeStyle(text) !== 'raw') continue;
    if (uuids.size === 0 || [...uuids].some((u) => text.includes(u))) return r;
  }
  return null;
}

/** Elgato UUID for the raw bridge (explicit or common prefix of the actions). */
function elgatoUuidFor(opts: WriteShimOpts): string {
  if (opts.elgatoUuid && opts.elgatoUuid.trim()) return opts.elgatoUuid.trim();
  const uuids = opts.actions.map((a) => a.uuid).filter(Boolean);
  if (uuids.length > 0) {
    // Common prefix up to the last dot (`<plugin>.<short>` → `<plugin>`).
    const first = uuids[0].split('.');
    let len = first.length;
    for (const u of uuids.slice(1)) {
      const parts = u.split('.');
      let i = 0;
      while (i < len && i < parts.length && parts[i] === first[i]) i++;
      len = i;
    }
    if (len > 1) return first.slice(0, len).join('.');
    if (uuids.length === 1 && uuids[0].includes('.')) {
      return uuids[0].slice(0, uuids[0].lastIndexOf('.'));
    }
  }
  return opts.pluginId;
}

/** Writes SDK + stubs + bridge. Idempotent (overwrites). */
export function writeShimFiles(opts: WriteShimOpts): WriteShimResult {
  const { dest, elgatoDir, pluginId, codeRel, actions } = opts;
  if (!codeRel || codeRel.includes('..') || path.isAbsolute(codeRel)) {
    throw new Error(`CodePath inválido para el shim: '${codeRel}'`);
  }
  const codeAbs = path.join(elgatoDir, codeRel);
  if (!fs.existsSync(codeAbs) || !fs.statSync(codeAbs).isFile()) {
    throw new Error(`CodePath no encontrado bajo elgato/: '${codeRel}'`);
  }
  const codeStyle: ElgatoCodeStyle = opts.codeStyle ?? detectElgatoCodeStyle(readCodeText(elgatoDir, codeRel));
  const sdkFile = materializeSdk(dest);
  const sdkAbs = path.join(dest, sdkFile);
  // The stub must cover resolution from ANY depth under
  // elgato/ (bin/, src/, ...): it is installed in elgato/ and in dest/.
  writeSdkStub(elgatoDir, sdkAbs);
  writeSdkStub(dest, sdkAbs);

  const bridgeFile = 'shim-bridge.js';
  let entryRelFromDest: string;
  {
    const codeRelFromDest = relPosix(dest, codeAbs);
    entryRelFromDest = codeRelFromDest.startsWith('.') ? codeRelFromDest : `./${codeRelFromDest}`;
  }
  let style = codeStyle;
  let bridge: string;
  let rawAbs: string | null = null;
  if (codeStyle === 'raw') {
    const rawFile = materialize(dest, 'raw-transport.ts', 'elgato-raw-transport', sdkFile);
    rawAbs = path.join(dest, rawFile);
    // The `ws` stub is only a fallback (other runtimes): under Bun the built-in `ws`
    // takes priority, so the entry is imported from a
    // generated copy with `ws` rewritten to the virtual transport.
    writeWsStub(elgatoDir, rawAbs);
    writeWsStub(dest, rawAbs);

    // Effective entry: the CodePath if it is raw with a rewritable `ws`; if it is a
    // bundle with no `ws` specifier (esbuild/rollup carry it inside), the
    // package's raw source is preferred (e.g. AUS-UV: `plugin.js`).
    let entryRel = codeRel;
    let entryText = readCodeText(elgatoDir, entryRel);
    if (detectElgatoCodeStyle(entryText ?? '') !== 'raw' || !hasBareWsSpecifier(entryText ?? '')) {
      const srcEntry = findRawSourceEntry(elgatoDir, codeRel, actions);
      if (srcEntry) {
        entryRel = srcEntry;
        entryText = readCodeText(elgatoDir, entryRel);
      }
    }
    if (detectElgatoCodeStyle(entryText ?? '') === 'raw') {
      style = 'raw';
      const entryAbs = path.join(elgatoDir, entryRel);
      const entryDir = path.dirname(entryAbs);
      const ext = path.extname(entryAbs) || '.js';
      const genName = `shim-raw-entry${ext}`;
      const relToRaw = relPosix(entryDir, rawAbs);
      const rewritten = `// AUTO-GENERATED by BunDeck (elgato shim raw, bridge v${SHIM_BRIDGE_VERSION}). Do not edit: copy of the entry\n` +
        `// original \`${entryRel}\` with the "ws" specifier redirected to the in-Worker\n` +
        `// virtual socket (Bun prepends its built-in ws to node_modules; see raw-transport.ts).\n` +
        rewriteWsSpecifier(entryText as string, relToRaw.startsWith('.') ? relToRaw : `./${relToRaw}`);
      fs.writeFileSync(path.join(entryDir, genName), rewritten);
      const genRel = relPosix(dest, path.join(entryDir, genName));
      entryRelFromDest = genRel.startsWith('.') ? genRel : `./${genRel}`;
    } else {
      // No raw source (opaque bundle only): the SDK bridge will try it as
      // unknown; the reported style remains the one detected from the CodePath.
      style = detectElgatoCodeStyle(entryText ?? '');
    }
  }
  if (style === 'raw' && rawAbs) {
    const rawFile = path.basename(rawAbs);
    bridge = RAW_BRIDGE_TEMPLATE
      .split('__BRIDGE_VERSION__').join(String(SHIM_BRIDGE_VERSION))
      .split('__RAW_REL__').join(`./${rawFile}`)
      .split('__PLUGIN_ID__').join(pluginId.replace(/"/g, ''))
      .split('__ELGATO_UUID__').join(elgatoUuidFor(opts).replace(/"/g, ''))
      .split('__REGISTER_EVENT__').join('registerPlugin')
      .split('__ACTIONS_JSON__').join(JSON.stringify(actions))
      .split('"__CODE_REL__"').join(JSON.stringify(entryRelFromDest));
  } else {
    const sdkRelFromDest = `./${sdkFile}`;
    bridge = BRIDGE_TEMPLATE
      .split('__BRIDGE_VERSION__').join(String(SHIM_BRIDGE_VERSION))
      .split('__SDK_REL__').join(sdkRelFromDest)
      .split('__CODE_REL__').join(entryRelFromDest.startsWith('.') ? entryRelFromDest : `./${entryRelFromDest}`)
      .split('__PLUGIN_ID__').join(pluginId.replace(/"/g, ''))
      .split('__ACTIONS_JSON__').join(JSON.stringify(actions));
  }
  fs.writeFileSync(path.join(dest, bridgeFile), bridge);
  return { sdkFile, bridgeFile, codeStyle: style, entryRel: entryRelFromDest };
}

/**
 * Lazy migration: if an installed Elgato plugin (formerly host) has no
 * bridge — or its bridge predates the current format version — regenerates
 * it from `elgato-manifest.json` + `manifest.json`. Returns `false` if
 * there is nothing to regenerate from (→ needs-manual).
 */
export function ensureShimBridge(dest: string): boolean {
  try {
    const manifestPath = path.join(dest, 'manifest.json');
    const rawPath = path.join(dest, 'elgato-manifest.json');
    if (!fs.existsSync(manifestPath) || !fs.existsSync(rawPath)) return false;
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const elgatoRaw = JSON.parse(fs.readFileSync(rawPath, 'utf8'));
    const elgatoDir = path.join(dest, 'elgato');
    const bridgeAbs = path.join(dest, 'shim-bridge.js');
    if (manifest?.main === 'shim-bridge.js' && fs.existsSync(bridgeAbs)) {
      // Current bridge format? The generated header carries `bridge v<N>`.
      try {
        const bridgeText = fs.readFileSync(bridgeAbs, 'utf8');
        if (bridgeText.includes(`bridge v${SHIM_BRIDGE_VERSION}`)) return true;
      } catch { /* regenerate below */ }
    }
    const codeRel = resolveCodePathFor(elgatoRaw);
    if (!codeRel) return false;
    const declaredFor = (uuid: string | null): string[] | undefined => {
      if (!uuid) return undefined;
      const orig = (Array.isArray(elgatoRaw?.Actions) ? elgatoRaw.Actions : []).find((x: any) => x?.UUID === uuid);
      const ctrls = Array.isArray(orig?.Controllers) ? orig.Controllers.filter((c: any) => typeof c === 'string' && c) : [];
      return ctrls.length > 0 ? ctrls : undefined;
    };
    const actions: ShimActionMap[] = Array.isArray(manifest?.actions)
      ? manifest.actions.map((a: any) => {
        const uuid = resolveUuid(elgatoRaw, manifest, String(a.id));
        const controllers = Array.isArray(a?.controllers) && a.controllers.length > 0
          ? a.controllers.map(String)
          : declaredFor(uuid);
        return { shortId: String(a.id), uuid, ...(controllers ? { controllers } : {}) };
      })
      : [];
    if (actions.some((a) => !a.uuid)) return false;
    writeShimFiles({ dest, elgatoDir, pluginId: String(manifest.id), codeRel, actions, elgatoUuid: String(elgatoRaw?.UUID ?? '') });
    manifest.main = 'shim-bridge.js';
    manifest['x-elgato'] = { ...(manifest['x-elgato'] ?? {}), shim: { version: SHIM_BRIDGE_VERSION, mode: 'worker-lazy' } };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    return true;
  } catch {
    return false;
  }
}

function resolveUuid(elgatoRaw: any, manifest: any, shortId: string): string | null {
  const origs: string[] = Array.isArray(manifest?.['x-elgato']?.originalActions)
    ? manifest['x-elgato'].originalActions
    : [];
  // First by suffix (<pluginUuid>.<shortId> is the Elgato convention)...
  const bySuffix = origs.find((o) => o === shortId || o.endsWith(`.${shortId}`));
  if (bySuffix) return bySuffix;
  // ...fallback by position among the converted actions (ok-only).
  // NOTE: only valid if no earlier action was skipped (dial).
  const idx = Array.isArray(manifest?.actions) ? manifest.actions.findIndex((a: any) => a?.id === shortId) : -1;
  if (idx >= 0 && origs[idx]) return String(origs[idx]);
  // Last resort: <pluginUuid>.<shortId> if it exists in the original.
  const cand = `${elgatoRaw?.UUID ?? ''}.${shortId}`;
  const found = (elgatoRaw?.Actions ?? []).some((a: any) => a?.UUID === cand);
  return found ? cand : null;
}
