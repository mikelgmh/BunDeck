/**
 * Access tokens for BunDeck's MCP server.
 *
 * Stored in settings (`mcp.tokens`) as JSON: only the SHA-256 hash
 * of the secret, never the secret itself. The secret (`bdmcp_...`) is shown ONCE
 * when created. Legacy tokens (`ldmcp_...`) continue to be accepted
 * indefinitely (only new generation changes).
 *
 * Each token carries `scopes` (permissions selectable in Settings → MCP).
 * Empty/absent = full access (admin, also for legacy tokens).
 */
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseService } from '../db';
import { normalizeScopes } from './scopes';

const SETTINGS_KEY = 'mcp.tokens';
const TOKEN_PREFIX = 'bdmcp_';
const LEGACY_TOKEN_PREFIX = 'ldmcp_';

export interface McpTokenRecord {
  id: string;
  name: string;
  prefix: string; // first chars of the secret, to identify it
  hash: string; // sha256(hex) of the full secret
  scopes: string[]; // granted permissions ([] = legacy → admin)
  createdAt: number;
  lastUsedAt: number | null;
}

function readAll(db: DatabaseService): McpTokenRecord[] {
  try {
    const raw = db.getSetting(SETTINGS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function writeAll(db: DatabaseService, tokens: McpTokenRecord[]): void {
  db.setSetting(SETTINGS_KEY, JSON.stringify(tokens));
}

export function listMcpTokens(db: DatabaseService): Omit<McpTokenRecord, 'hash'>[] {
  return readAll(db).map(({ hash, ...pub }) => pub);
}

/** Creates a token and returns the public record + the secret (once only). */
export function createMcpToken(
  db: DatabaseService,
  name: string,
  scopes?: unknown
): { record: Omit<McpTokenRecord, 'hash'>; secret: string } {
  const clean = (name ?? '').trim().slice(0, 80) || 'sin-nombre';
  const secret = TOKEN_PREFIX + randomBytes(32).toString('base64url');
  const record: McpTokenRecord = {
    id: `mcp_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`,
    name: clean,
    prefix: secret.slice(0, 12) + '…',
    hash: createHash('sha256').update(secret).digest('hex'),
    scopes: normalizeScopes(scopes),
    createdAt: Date.now(),
    lastUsedAt: null,
  };
  const all = readAll(db);
  all.push(record);
  writeAll(db, all);
  const { hash, ...pub } = record;
  return { record: pub, secret };
}

/** Edits a token's name and/or scopes. Returns the record or null. */
export function updateMcpToken(
  db: DatabaseService,
  id: string,
  patch: { name?: unknown; scopes?: unknown }
): Omit<McpTokenRecord, 'hash'> | null {
  const all = readAll(db);
  const found = all.find((t) => t.id === id);
  if (!found) return null;
  if (patch.name !== undefined) {
    const clean = String(patch.name ?? '').trim().slice(0, 80);
    if (clean) found.name = clean;
  }
  if (patch.scopes !== undefined) {
    found.scopes = normalizeScopes(patch.scopes);
  }
  writeAll(db, all);
  const { hash, ...pub } = found;
  return pub;
}

export function revokeMcpToken(db: DatabaseService, id: string): boolean {
  const all = readAll(db);
  const next = all.filter((t) => t.id !== id);
  if (next.length === all.length) return false;
  writeAll(db, next);
  return true;
}

/** Verifies a Bearer secret. Accepts new `bdmcp_` and legacy `ldmcp_`. Returns the token if valid. */
export function verifyMcpToken(db: DatabaseService, secret: string | null | undefined): McpTokenRecord | null {
  if (!secret || (!secret.startsWith(TOKEN_PREFIX) && !secret.startsWith(LEGACY_TOKEN_PREFIX))) return null;
  const hash = createHash('sha256').update(secret).digest('hex');
  const all = readAll(db);
  const found = all.find((t) => t.hash === hash) ?? null;
  if (found) {
    found.lastUsedAt = Date.now();
    writeAll(db, all);
  }
  return found;
}

/** Extracts the Bearer token from the Authorization header. */
export function bearerFromHeaders(req: Request): string | null {
  const h = req.headers.get('authorization') ?? '';
  const m = /^Bearer\s+(.+)$/i.exec(h.trim());
  return m ? m[1] : null;
}
