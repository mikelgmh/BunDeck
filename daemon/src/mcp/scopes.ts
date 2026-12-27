/**
 * Permission catalog (scopes) for MCP server tokens.
 *
 * Each MCP tool declares the scope it requires (see server.ts).
 * When creating a token, any subset can be selected; empty or
 * omitted = full access (admin). Legacy tokens without `scopes`
 * are treated as admin for compatibility.
 */

export interface McpScopeDef {
  /** e.g. "buttons.write" */
  id: string;
  /** group for the UI: profiles | pages | buttons | actions | plugins | system */
  group: string;
}

export const MCP_SCOPES: McpScopeDef[] = [
  { id: 'profiles.read', group: 'profiles' },
  { id: 'profiles.write', group: 'profiles' },
  { id: 'pages.read', group: 'pages' },
  { id: 'pages.write', group: 'pages' },
  { id: 'buttons.read', group: 'buttons' },
  { id: 'buttons.write', group: 'buttons' },
  { id: 'actions.read', group: 'actions' },
  { id: 'actions.execute', group: 'actions' },
  { id: 'plugins.read', group: 'plugins' },
  { id: 'plugins.manage', group: 'plugins' },
  { id: 'plugins.install', group: 'plugins' },
  { id: 'state.read', group: 'system' },
  { id: 'settings.read', group: 'system' },
  { id: 'settings.write', group: 'system' },
  { id: 'logs.read', group: 'system' },
  // New entities controllable via MCP (their own groups; the
  // previous ones are kept intact so as not to break tokens/roles).
  { id: 'widgets.read', group: 'widgets' },
  { id: 'widgets.write', group: 'widgets' },
  { id: 'flows.read', group: 'flows' },
  { id: 'flows.write', group: 'flows' },
  { id: 'automations.read', group: 'automations' },
  { id: 'automations.write', group: 'automations' },
  { id: 'variables.read', group: 'variables' },
  { id: 'variables.write', group: 'variables' },
  // Atomic batch + dedicated history/undo (system group).
  { id: 'batch.write', group: 'system' },
  { id: 'history.read', group: 'system' },
  { id: 'history.write', group: 'system' },
  // LAN webhooks, press logs and global shortcuts.
  { id: 'webhooks.read', group: 'webhooks' },
  { id: 'webhooks.write', group: 'webhooks' },
  { id: 'presslogs.read', group: 'presslogs' },
  { id: 'presslogs.write', group: 'presslogs' },
  { id: 'shortcuts.read', group: 'shortcuts' },
  { id: 'shortcuts.write', group: 'shortcuts' },
  // Logical devices, assignments and sessions (their own groups).
  { id: 'devices.read', group: 'devices' },
  { id: 'devices.write', group: 'devices' },
  { id: 'sessions.read', group: 'sessions' },
  { id: 'sessions.write', group: 'sessions' },
  // Backups, assets and system (their own groups).
  { id: 'backups.read', group: 'backups' },
  { id: 'backups.write', group: 'backups' },
  { id: 'assets.read', group: 'assets' },
  { id: 'assets.write', group: 'assets' },
  { id: 'system.read', group: 'system' },
  { id: 'system.write', group: 'system' },
];

/** All scope ids (full access). */
export const ALL_SCOPE_IDS: string[] = MCP_SCOPES.map((s) => s.id);

const KNOWN = new Set(ALL_SCOPE_IDS);

/**
 * Normalizes the scopes requested when creating/editing a token.
 * undefined/null/[] = all (admin). Throws if there are unknown ids.
 */
export function normalizeScopes(input: unknown): string[] {
  if (input === undefined || input === null) return [...ALL_SCOPE_IDS];
  if (!Array.isArray(input)) throw new Error('scopes debe ser un array de strings');
  if (input.length === 0) return [...ALL_SCOPE_IDS];
  const out: string[] = [];
  for (const s of input) {
    if (typeof s !== 'string' || !KNOWN.has(s)) {
      throw new Error(`Scope desconocido: ${JSON.stringify(s)}. Válidos: ${ALL_SCOPE_IDS.join(', ')}`);
    }
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

/** Does this token grant the requested scope? (legacy tokens without scopes = admin) */
export function hasScope(
  auth: { scopes?: string[] | null } | null | undefined,
  scope: string
): boolean {
  if (!auth) return true; // internal calls / tests without auth
  if (!auth.scopes || auth.scopes.length === 0) return true; // legacy = admin
  return auth.scopes.includes(scope);
}
