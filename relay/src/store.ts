import { Database } from 'bun:sqlite';
import { mkdirSync, accessSync, constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface DeviceRow {
  id: string;
  pubKey: string;
  name: string | null;
  lastSeen: number;
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY,
    pub_key TEXT NOT NULL,
    name TEXT,
    last_seen INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS tunnel_sessions (
    token TEXT PRIMARY KEY,
    device_id TEXT NOT NULL,
    exp INTEGER NOT NULL,
    url_code TEXT NOT NULL DEFAULT '',
    turn TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_tunnel_sessions_exp ON tunnel_sessions (exp);
  CREATE INDEX IF NOT EXISTS idx_tunnel_sessions_device ON tunnel_sessions (device_id);
`;

export type TunnelStorageMode = 'persistent' | 'fallback-tmp' | 'memory';

/**
 * Minimal persistence (daemon/src/db.ts convention: bun:sqlite,
 * JSON/TEXT columns, explicit upsert). Public identity only:
 * id + pubKey + name + lastSeen. NEVER private keys.
 *
 * PERSISTENCE DECISION (documented here because this is the point that
 * decides whether a redeploy kills the sessions):
 * - Load: 1 writer (the relay itself), modest traffic (devices +
 *   tunnel sessions with sporadic upsert/prune, no hot reads).
 * - SQLite on a persistent volume (/data) IS ENOUGH and is the right call: zero
 *   dependencies, backup = copy relay.db, local ACID, no
 *   multi-replica concurrency (the relay is single-instance behind the proxy).
 * - Postgres/Mongo only if one day there is real multi-replica use with writers
 *   concurrent or >10k sessions/s: today that would be overengineering (extra
 *   operations, network latency and secrets in exchange for nothing).
 * - What IS critical: DATA_DIR must point at persistent storage.
 *   With an ephemeral base (tmpdir/:memory:) each redeploy loses devices and
 *   sessions even if the restore/rebind code is correct.
 */
export class DeviceStore {
  private db: Database;
  /** Where the DB actually lives (may differ from dataDir if there was a fallback). */
  readonly storageDir: string;
  /** `persistent` = writable DATA_DIR; anything else = EPHEMERAL (see startup alert). */
  readonly storageMode: TunnelStorageMode;

  constructor(dataDir: string, filename = 'relay.db') {
    const opened = openDatabaseWithFallback(dataDir, filename);
    this.db = opened.db;
    this.storageDir = opened.dir;
    this.storageMode = opened.mode;
    this.db.exec(SCHEMA);
    try {
      const cols = this.db.prepare('PRAGMA table_info(tunnel_sessions)').all() as Array<{ name?: string }>;
      if (!cols.some((c) => c?.name === 'secret_hash')) {
        this.db.exec('ALTER TABLE tunnel_sessions ADD COLUMN secret_hash TEXT');
      }
    } catch {
      /* best-effort: memory stays in charge */
    }
  }

  upsert(id: string, pubKey: string, name?: string): void {
    this.db
      .prepare(
        `INSERT INTO devices (id, pub_key, name, last_seen)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET pub_key = excluded.pub_key,
           name = COALESCE(excluded.name, devices.name),
           last_seen = excluded.last_seen`,
      )
      .run(id, pubKey, name ?? null, Date.now());
  }

  touch(id: string): void {
    this.db.prepare('UPDATE devices SET last_seen = ? WHERE id = ?').run(Date.now(), id);
  }

  get(id: string): DeviceRow | null {
    const row = this.db
      .prepare('SELECT id, pub_key AS pubKey, name, last_seen AS lastSeen FROM devices WHERE id = ?')
      .get(id) as DeviceRow | undefined;
    return row ?? null;
  }

  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM devices').get() as { n: number }).n;
  }

  /**
   * GDPR purge (minimisation): deletes devices idle since
   * `maxIdleMs` (default 90 days). Called from the relay's periodic `prune()`.
   * Returns rows deleted. Never throws.
   */
  pruneIdleDevices(maxIdleMs = 90 * 24 * 60 * 60 * 1000): number {
    try {
      const cutoff = Date.now() - maxIdleMs;
      const r = this.db.prepare('DELETE FROM devices WHERE last_seen <= ?').run(cutoff);
      return Number(r?.changes ?? 0);
    } catch {
      return 0;
    }
  }

  // ---- UI tunnel sessions (survival across relay restarts) ----
  // Only what is needed to rehydrate `TunnelState.sessions`: token,
  // deviceId, exp, urlCode and TURN (JSON). For `/s/*` also `secret_hash`
  // (sha256 of the secret; the plain secret is never persisted).

  saveTunnelSession(row: { token: string; deviceId: string; exp: number; urlCode: string; turnJson: string | null; secretHash?: string | null }): void {
    let hasSecretCol = true;
    try {
      const cols = this.db.prepare('PRAGMA table_info(tunnel_sessions)').all() as Array<{ name?: string }>;
      hasSecretCol = cols.some((c) => c?.name === 'secret_hash');
    } catch {
      hasSecretCol = false;
    }
    if (hasSecretCol) {
      this.db
        .prepare(
          `INSERT INTO tunnel_sessions (token, device_id, exp, url_code, turn, secret_hash)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(token) DO UPDATE SET device_id = excluded.device_id,
             exp = excluded.exp, url_code = excluded.url_code, turn = excluded.turn, secret_hash = excluded.secret_hash`,
        )
        .run(row.token, row.deviceId, row.exp, row.urlCode, row.turnJson, row.secretHash ?? null);
      return;
    }
    this.db
      .prepare(
        `INSERT INTO tunnel_sessions (token, device_id, exp, url_code, turn)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(token) DO UPDATE SET device_id = excluded.device_id,
           exp = excluded.exp, url_code = excluded.url_code, turn = excluded.turn`,
      )
      .run(row.token, row.deviceId, row.exp, row.urlCode, row.turnJson);
  }

  deleteTunnelSession(token: string): void {
    this.db.prepare('DELETE FROM tunnel_sessions WHERE token = ?').run(token);
  }

  deleteTunnelSessionsByDevice(deviceId: string): void {
    this.db.prepare('DELETE FROM tunnel_sessions WHERE device_id = ?').run(deviceId);
  }

  listTunnelSessions(): Array<{ token: string; deviceId: string; exp: number; urlCode: string; turnJson: string | null; secretHash?: string | null }> {
    try {
      return this.db
        .prepare('SELECT token, device_id AS deviceId, exp, url_code AS urlCode, turn AS turnJson, secret_hash AS secretHash FROM tunnel_sessions')
        .all() as Array<{ token: string; deviceId: string; exp: number; urlCode: string; turnJson: string | null; secretHash?: string | null }>;
    } catch {
      return this.db
        .prepare('SELECT token, device_id AS deviceId, exp, url_code AS urlCode, turn AS turnJson FROM tunnel_sessions')
        .all() as Array<{ token: string; deviceId: string; exp: number; urlCode: string; turnJson: string | null }>;
    }
  }

  pruneTunnelSessions(now: number): number {
    // `exp = 0` = a perennial session: never pruned for expiry.
    const r = this.db.prepare('DELETE FROM tunnel_sessions WHERE exp != 0 AND exp <= ?').run(now);
    return Number(r?.changes ?? 0);
  }

  close(): void {
    this.db.close();
  }
}

/**
 * Opens the SQLite DB in dataDir; if the container user cannot write the volume
 * (e.g. /data mounted as root with USER bun), it falls back to a
 * writable temp directory instead of taking the relay down. The device
 * registry is minimal and is repopulated with every `register`, so the
 * degradation beats a crash-loop. Never throws.
 *
 * The fallback is EPHEMERAL by design (tmpdir/:memory: do not survive a
 * redeploy): whoever boots it MUST shout it (see index.ts) and the operator
 * MUST mount a persistent volume at DATA_DIR (see README "Despliegue
 * a prueba de pérdida"). The mode is exposed via `storageMode`/`storageDir`
 * for logs, /health and tests.
 */
export function openDatabaseWithFallback(
  dataDir: string,
  filename: string,
): { db: Database; dir: string; mode: TunnelStorageMode } {
  const tryOpen = (dir: string): Database | null => {
    try {
      mkdirSync(dir, { recursive: true });
      accessSync(dir, constants.W_OK);
      return new Database(join(dir, filename));
    } catch {
      return null;
    }
  };
  const primary = tryOpen(dataDir);
  if (primary) return { db: primary, dir: dataDir, mode: 'persistent' };
  const fallbackDir = join(tmpdir(), 'bundeck-relay');
  const fallback = tryOpen(fallbackDir);
  if (fallback) {
    console.error(
      `[relay][FATAL almacenamiento] ${dataDir} no es escribible, usando almacenamiento EFÍMERO en ${fallbackDir}. ` +
        `Las sesiones/devices SE PERDERÁN en el próximo redespliegue. ` +
        `Monta un volumen persistente en DATA_DIR y revisa permisos (chown 65532 o fsGroup).`,
    );
    return { db: fallback, dir: fallbackDir, mode: 'fallback-tmp' };
  }
  // Last resort: in-memory SQLite (no persistence across restarts).
  console.error(
    '[relay][FATAL almacenamiento] sin directorio escribible, usando SQLite EN MEMORIA (efímera). ' +
      'Todo se perderá al reiniciar. Monta un volumen persistente en DATA_DIR.',
  );
  return { db: new Database(':memory:'), dir: ':memory:', mode: 'memory' };
}
