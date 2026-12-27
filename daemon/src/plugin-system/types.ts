/**
 * Plugin System v2 — centralized types
 * Uses native bun:sqlite for persistence, no external libs
 */

/** API version that the daemon offers to external plugins. */
export const PLUGIN_API_VERSION = '2.2';
/** Minimum BunDeck version that this daemon declares (for `engine`). */
export const BUNDECK_ENGINE_VERSION = '1.5.0';
/** Recommended engine range for current native/external manifests. */
export const RECOMMENDED_ENGINE_RANGE = '^1.5.0';

export type PluginPermission =
  | 'shell'
  | 'filesystem'
  | 'http'
  | 'network'
  | 'system'
  | 'monitoring'
  | 'clipboard'
  | 'notifications';

export interface PluginActionSchema {
  type: 'object';
  properties: Record<string, any>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface PluginSettingsSchema {
  type: 'object';
  properties: Record<string, any>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface PluginActionV2 {
  id: string;
  name: string;
  description?: string;
  icon?: string;
  /**
   * Declared Elgato controllers for imported actions (`['Keypad']`,
   * `['Encoder']`, or both). Absent on native actions = offered on every
   * surface; the palette and the Elgato shim use it to keep Encoder-only
   * actions out of key lists (and vice versa).
   */
  controllers?: string[];
  schema?: PluginActionSchema;
  // For dynamic actions (pc-vitals) that poll
  dynamic?: boolean;
  /**
   * Presentation that the action adds to the key.
   * - Absent = execution action: it does something on press, it does not change the key.
   * - `dynamic: true` = dynamic data: its value is shown INSIDE the
   *   standard key (icon/text/image are preserved).
   * - `surface: 'control'` = interactive control: it OWNS the key surface
   *   and replaces it with its own component (e.g. volume). There can only
   *   be one control per key; adding another asks to replace it.
   */
  surface?: 'control';
  /**
   * Visual component that renders the control. Closed list on the UI side
   * (the daemon never sends HTML/JS to render, for security).
   * Known values: 'volume-range'.
   */
  component?: string;
  /** The control is rendered as an interactive widget in free mode; in
   *  a fixed grid the key uses its normal appearance (icon + optional badge).
   *  Legacy: `freeModeOnly` is accepted and validated for compatibility with
   *  old manifests, but the daemon no longer emits it: every action
   *  assignable to a button works in fixed mode (run on press). */
  freeModeOnly?: boolean;
  /** Suggested polling interval for dynamic buttons (ms). */
  pollMs?: number;
  // Optional timeout and cooldown
  timeoutMs?: number;
  cooldownMs?: number;
  /**
   * State variables that the action exposes when it succeeds
   * (daemon contract `variables/exposed.ts` + runtime in ActionRunner).
   * The UI lists them in Appearance as "available variables" with their
   * live value. Only toggles/states: no complex logic.
   */
  variables?: PluginActionVarDecl[];
  /**
   * Discrete button states for dynamic icons from integrations
   * (e.g. spotify: playing/paused; obs: streaming on/off). The UI maps
   * `result.state` (string) to a label/icon with no custom logic per plugin.
   */
  states?: PluginButtonStateDef[];
  /**
   * Dynamic options for a schema field: resolved by running
   * another action from the SAME plugin (no direct network from the UI).
   * E.g. obs.scene.scene <- obs.scene-list.
   */
  optionsFrom?: PluginDynamicOptions;
}

/** State variable exposed by an action (variables/exposed.ts contract). */
export interface PluginActionVarDecl {
  /** Global name (valid for validateVarName: no dots). */
  name: string;
  /** Today they are all boolean (toggles/states). */
  type: 'bool';
  /** Human-readable label for the UI. */
  label?: string;
}

/** Discrete button/icon state declared by an action. */
export interface PluginButtonStateDef {
  /** Value returned by the action in `result.state`. */
  value: string;
  /** Human-readable label for the UI. */
  label: string;
  /** Icon (Lucide name) when the button is in this state. */
  icon?: string;
}

/** Source of dynamic options for a select field. */
export interface PluginDynamicOptions {
  /** Schema (properties) field whose options are filled in. */
  field: string;
  /** Action from the same plugin that returns `{ options: [{value,label}] }`. */
  sourceAction: string;
  /** Suggested cache time in the UI (ms). Default 30000. */
  cacheMs?: number;
  /** `params` fields forwarded to sourceAction (whitelist). */
  forwardParams?: string[];
}

/** Basic custom widget (text/progress/list). Renders `result.widget`. */
export interface PluginWidgetDefinition {
  id: string;
  kind: 'text' | 'progress' | 'list' | 'gauge' | 'toggle';
  title?: string;
  description?: string;
  /** Plugin action that returns the widget data. */
  sourceAction?: string;
  /** Suggested refresh (ms). Default 5000. */
  refreshMs?: number;
}

export interface PluginUpdateConfig {
  url?: string;
  ref?: string;
  channel?: string;
  checkInterval?: string;
  autoUpdate?: boolean;
}

export interface PluginManifestV2 {
  id: string; // e.g.: 'shell' or '@scope/my-plugin'
  name: string;
  version: string; // semver
  description?: string;
  author?: string;
  license?: string;
  engine?: string; // e.g.: '^1.0.0' required BunDeck version
  apiVersion?: string; // version of the Plugin API used (e.g.: '2.2')
  main?: string; // entry point (main.js by default)
  permissions: PluginPermission[];
  actions: PluginActionV2[];
  /** Functional category (system | integrations | media | input | utility). */
  category?: string;
  /** Supported OSs in process.platform style. All by default. */
  os?: string[];
  /**
   * Basic custom plugin widgets (public v2.2 contract).
   * Each widget declares kind + sourceAction; the daemon does not run third-party
   * JS to render: it only transports `result.widget`.
   */
  widgets?: PluginWidgetDefinition[];
  ui?: {
    components?: string[];
    routes?: string[];
    settingsSchema?: any;
  };
  // General plugin settings (token, URL...). Edited from the UI
  // (the plugin's ⋯ menu) and read by handlers as default values.
  settingsSchema?: PluginSettingsSchema;
  // Plain-text configuration/usage instructions (shown in the UI).
  instructions?: string;
  // Installable metadata
  homepage?: string;
  repository?: string | { url?: string; type?: string };
  /**
   * Update source for manual/periodic checking (opt-in).
   * - `url`: registry JSON, remote manifest.json, git repo or ZIP.
   * - `ref`: branch/tag/range for git repos (e.g. "^1.0.0", "main").
   * - `channel`: "stable" | "beta" | "latest" (informational).
   * - `autoUpdate`: per-plugin opt-in (the global setting rules by default).
   */
  updates?: PluginUpdateConfig;
  /** Legacy alias of `updates.url` (accepted for compatibility). */
  updateUrl?: string;
}

export interface LoadedPluginV2 {
  manifest: PluginManifestV2;
  path: string; // built-in:// or data/plugins/<id>
  enabled: boolean;
  // For external ones: worker or module
  worker?: Worker;
  module?: any;
  // State
  installedAt: number;
  updatedAt: number;
}

export type PluginSourceType = 'builtin' | 'zip' | 'git' | 'marketplace' | 'directory';

export interface PluginInstallSource {
  kind: PluginSourceType | 'url';
  /** Git URL, zip URL, or local path (depending on kind). */
  url?: string;
  /** branch/tag/commit for git. */
  ref?: string;
  /** Expected version (marketplace). */
  version?: string;
  /** expected sha256 checksum (zip/marketplace). */
  checksum?: string;
}

export interface PluginAPI {
  // Events → WS broadcast
  emitEvent(eventName: string, payload: any): void;
  /**
   * Button state (v2.2 contract): the UI maps it to a label/icon
   * according to the action's `states`. Transported over `button.state`.
   */
  setButtonState?(buttonId: string, state: PluginButtonStateUpdate): void;
  /** Custom widget update (transported over `widget.update`). */
  setWidget?(widgetId: string, data: unknown): void;
  /** All plugin settings at once (avoids N calls). */
  getSettings?(): Promise<Record<string, string>>;
  // Storage namespaced (bun:sqlite)
  getSetting(key: string): string | null;
  setSetting(key: string, value: string): void;
  deleteSetting(key: string): void;
  // Logging → db.addLog
  log(level: 'info' | 'warn' | 'error' | 'debug', message: string, meta?: any): void;
  // HTTP with a permission whitelist
  http: {
    fetch(url: string, init?: RequestInit): Promise<Response>;
  };
  // FS restricted to data/plugins/<id>/
  fs: {
    readFile(relativePath: string): Promise<string>;
    writeFile(relativePath: string, content: string): Promise<void>;
    exists(relativePath: string): Promise<boolean>;
  };
  // Register a handler (only inside register)
  onAction(actionId: string, handler: (params: any, context: any) => Promise<any>): void;
}

export interface PluginModule {
  register(api: PluginAPI): void | Promise<void>;
  unload?(): void | Promise<void>;
  // Optional: activate/deactivate
  activate?(): void;
  deactivate?(): void;
}

/** Button state update emitted by a plugin (v2.2). */
export interface PluginButtonStateUpdate {
  /** Must match one of the action's `states[].value` values if any exists. */
  state: string;
  /** Optional label (one-off override). */
  label?: string;
  /** Optional icon (Lucide name). */
  icon?: string;
  /** Main value for dynamic buttons (e.g. "23°C", "3 live"). */
  value?: string | number;
}

const SECRET_HINTS = ['token', 'secret', 'password', 'passwd', 'api_key', 'apikey', 'private', 'bearer', 'oauth'];

/** Does a settingsSchema/actionSchema field hold a secret? */
export function isSecretField(fieldName: string, prop: any): boolean {
  if (prop?.secret === true) return true;
  const ui = prop?.ui ?? {};
  if (ui.type === 'password' || prop?.format === 'password') return true;
  const lower = String(fieldName).toLowerCase();
  return SECRET_HINTS.some((h) => lower.includes(h));
}

/** Names of secret fields in a schema (settingsSchema). */
export function secretFieldsOf(schema: any): string[] {
  const props = schema?.properties ?? {};
  return Object.keys(props).filter((k) => isSecretField(k, props[k]));
}

/**
 * Copy of values with masked secrets (for logs/diagnostics).
 * Never persisted: only so as not to leak tokens in debug responses.
 */
export function redactSettings(schema: any, values: Record<string, any>): Record<string, any> {
  const secrets = new Set(secretFieldsOf(schema));
  const out: Record<string, any> = { ...(values ?? {}) };
  for (const k of secrets) {
    if (out[k] !== undefined && out[k] !== null && String(out[k]).length > 0) out[k] = '****';
  }
  return out;
}

/** Normalizes the `state` returned by an action to the `states` catalog. */
export function normalizeButtonState(states: PluginButtonStateDef[] | undefined, raw: unknown): string | null {
  if (!Array.isArray(states) || states.length === 0) return null;
  const s = String(raw ?? '');
  return states.some((d) => d.value === s) ? s : null;
}
