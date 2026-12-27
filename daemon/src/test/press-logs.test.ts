/**
 * press-logs.test.ts — `button_press_logs` persistence (migration 10).
 *
 * Covers: table + indexes + seeds, add/list with filters, pagination
 * (total/limit/offset), clear by filters and prune keepMax/keepDays.
 *
 * Pattern: tmpdir + BUNDECK_DATA_DIR=TMP before importing db.
 */
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { claimDataDir, setDataDir } from './helpers/test-data-dir';

const CLAIM = claimDataDir('ld-press-logs-test-');
const TMP = CLAIM.dir;

import { initDatabase, getDatabase, DatabaseService } from '../db';
import { handlePressLogs } from '../api/press-logs';

let db: DatabaseService;

/**
 * Bun's mock.module calls are process-global: in the full suite this
 * file receives action-runner.test.ts's in-memory mock instead of
 * SQLite. The raw SQL assertions (migration, INTEGER, real prune) only
 * run with the real DB (isolated); the rest holds in both modes.
 * Detection is lazy (by beforeAll, initDatabase already ran).
 */
function isRealDb(): boolean {
  try {
    const t = getDatabase()
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='button_press_logs'")
      .get() as { name?: string } | undefined;
    return t?.name === 'button_press_logs';
  } catch {
    return false;
  }
}

beforeAll(async () => {
  setDataDir(TMP);
  await initDatabase();
  db = new DatabaseService();
});

afterAll(() => {
  CLAIM.restore();
  CLAIM.cleanup();
});

function seedRow(over: Record<string, any> = {}) {
  db.addPressLog({
    buttonId: 'b1',
    actionType: 'shell.shell',
    ...over,
  });
}

describe('button_press_logs: migración 10', () => {
  it('tabla, índices y seeds existen', () => {
    if (!isRealDb()) return;
    const raw = getDatabase();
    const table = raw.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='button_press_logs'"
    ).get() as { name: string } | undefined;
    expect(table?.name).toBe('button_press_logs');
    const idx = raw.prepare(
      "SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_bpl_%'"
    ).all() as Array<{ name: string }>;
    const names = idx.map((r) => r.name).sort();
    expect(names).toEqual([
      'idx_bpl_action_ts',
      'idx_bpl_button_ts',
      'idx_bpl_device_ts',
      'idx_bpl_run',
      'idx_bpl_ts',
    ]);
    expect(db.getSetting('logs.press_enabled')).toBe('true');
    expect(db.getSetting('logs.press_keep_max')).toBe('10000');
    expect(db.getSetting('logs.press_keep_days')).toBe('30');
  });
});

describe('button_press_logs: add/list con filtros', () => {
  it('filtra por buttonId/actionType/deviceId/success/pressType/since/until', () => {
    db.clearPressLogs();
    const t0 = Date.now();
    seedRow({ buttonId: 'b1', actionType: 'shell.shell', deviceId: 'd1', success: true, pressType: 'short', ts: t0 });
    seedRow({ buttonId: 'b1', actionType: 'http.request', deviceId: 'd1', success: false, error: 'boom', pressType: 'long', ts: t0 + 10 });
    seedRow({ buttonId: 'b2', actionType: 'shell.shell', deviceId: 'd2', success: true, pressType: 'short', ts: t0 + 20 });

    expect(db.listPressLogs({ buttonId: 'b1' }).total).toBe(2);
    expect(db.listPressLogs({ actionType: 'shell.shell' }).total).toBe(2);
    expect(db.listPressLogs({ deviceId: 'd2' }).items[0].buttonId).toBe('b2');
    expect(db.listPressLogs({ success: false }).items).toHaveLength(1);
    expect(db.listPressLogs({ success: false }).items[0].error).toBe('boom');
    expect(db.listPressLogs({ success: true }).total).toBe(2);
    expect(db.listPressLogs({ pressType: 'long' }).items[0].actionType).toBe('http.request');
    expect(db.listPressLogs({ since: t0 + 10 }).total).toBe(2);
    expect(db.listPressLogs({ until: t0 + 10 }).total).toBe(2);
    expect(db.listPressLogs({ buttonId: 'b1', actionType: 'http.request', success: false }).total).toBe(1);

    // success persists as INTEGER and reads back as boolean (real DB only)
    if (isRealDb()) {
      const raw = getDatabase().prepare('SELECT success FROM button_press_logs WHERE error = ?').get('boom') as { success: number };
      expect(raw.success).toBe(0);
    }
  });

  it('pagina con total/limit/offset y orden ts DESC', () => {
    db.clearPressLogs();
    for (let i = 0; i < 5; i++) seedRow({ buttonId: 'bp', ts: 1000 + i });
    const p1 = db.listPressLogs({ buttonId: 'bp', limit: 2, offset: 0 });
    expect(p1.total).toBe(5);
    expect(p1.items).toHaveLength(2);
    expect(p1.items[0].ts).toBe(1004); // most recent first
    const p2 = db.listPressLogs({ buttonId: 'bp', limit: 2, offset: 2 });
    expect(p2.total).toBe(5);
    expect(p2.items.map((r) => r.ts)).toEqual([1002, 1001]);
    const p3 = db.listPressLogs({ buttonId: 'bp', limit: 2, offset: 4 });
    expect(p3.items).toHaveLength(1);
  });
});

describe('button_press_logs: normalización de pressType', () => {
  it('DatabaseService.normalizePressType canoniza legados', () => {
    expect(DatabaseService.normalizePressType('press')).toBe('short');
    expect(DatabaseService.normalizePressType('click')).toBe('short');
    expect(DatabaseService.normalizePressType('short')).toBe('short');
    expect(DatabaseService.normalizePressType('long')).toBe('long');
    expect(DatabaseService.normalizePressType('double')).toBe('double');
    expect(DatabaseService.normalizePressType('triple')).toBe('triple');
    expect(DatabaseService.normalizePressType(undefined)).toBe('short');
    expect(DatabaseService.normalizePressType('raro')).toBe('short');
  });

  it('addPressLog guarda press_type canónico aunque llegue legado', () => {
    db.clearPressLogs();
    seedRow({ buttonId: 'n1', pressType: 'press' } as any);
    seedRow({ buttonId: 'n1', pressType: 'click' } as any);
    const all = db.listPressLogs({ buttonId: 'n1' });
    expect(all.total).toBe(2);
    expect(all.items.every((r) => r.pressType === 'short')).toBe(true);
    // The legacy filter matches too (tolerant in parseListQuery).
    expect(db.listPressLogs({ buttonId: 'n1', pressType: DatabaseService.normalizePressType('press') }).total).toBe(2);
  });
});

describe('button_press_logs: clear y prune', () => {
  it('clear por buttonId/actionType/before', () => {
    db.clearPressLogs();
    seedRow({ buttonId: 'c1', actionType: 'a.x', ts: 100 });
    seedRow({ buttonId: 'c1', actionType: 'a.y', ts: 200 });
    seedRow({ buttonId: 'c2', actionType: 'a.x', ts: 300 });

    expect(db.clearPressLogs({ buttonId: 'c1', actionType: 'a.x' })).toBe(1);
    expect(db.listPressLogs({}).total).toBe(2);
    expect(db.clearPressLogs({ before: 250 })).toBe(1); // ts=200
    expect(db.listPressLogs({}).total).toBe(1);
    expect(db.clearPressLogs({ buttonId: 'c2' })).toBe(1);
    expect(db.listPressLogs({}).total).toBe(0);
  });

  it('prune respeta keepMax (conserva los más recientes)', () => {
    if (!isRealDb()) return;
    db.clearPressLogs();
    for (let i = 0; i < 10; i++) seedRow({ buttonId: 'k', ts: 1000 + i });
    const deleted = db.prunePressLogs(3, 0);
    expect(deleted).toBe(7);
    const rest = db.listPressLogs({ buttonId: 'k', limit: 10 });
    expect(rest.total).toBe(3);
    expect(rest.items.map((r) => r.ts)).toEqual([1009, 1008, 1007]);
  });

  it('prune respeta keepDays (borra antiguos)', () => {
    if (!isRealDb()) return;
    db.clearPressLogs();
    const now = Date.now();
    const old = now - 40 * 86400000;
    seedRow({ buttonId: 'old', ts: old });
    seedRow({ buttonId: 'new', ts: now });
    const deleted = db.prunePressLogs(10000, 30);
    expect(deleted).toBe(1);
    expect(db.listPressLogs({}).items[0].buttonId).toBe('new');
  });
});

describe('press-logs: POST /api/v1/press-logs (baliza del cliente)', () => {
  const callPost = (body: any) =>
    handlePressLogs(
      { json: async () => body } as any,
      {
        url: new URL('http://x/api/v1/press-logs'),
        method: 'POST',
        path: '/api/v1/press-logs',
        db,
      } as any,
    ) as Promise<Response | null>;

  it('registra la acción local y se lista por botón+tipo', async () => {
    db.clearPressLogs();
    const res = await callPost({
      buttonId: 'blocal', pageId: 'p1', position: 3, pressType: 'press',
      deviceId: 'dev-1', source: 'web', actionType: 'local.toast',
      success: true, durationMs: 4,
    });
    expect(res?.status).toBe(200);
    expect(await res?.json()).toEqual({ ok: true });
    const listed = db.listPressLogs({ buttonId: 'blocal', actionType: 'local.toast' });
    expect(listed.total).toBe(1);
    // Legacy pressType normalized on write.
    expect(listed.items[0].pressType).toBe('short');
    expect(listed.items[0].deviceId).toBe('dev-1');
    expect(listed.items[0].runId).toBeNull();
  });

  it('registra el fallo local con su error', async () => {
    db.clearPressLogs();
    const res = await callPost({ buttonId: 'blocal', actionType: 'local.set-var', success: false, error: 'Elige una variable' });
    expect(res?.status).toBe(200);
    const listed = db.listPressLogs({ buttonId: 'blocal', success: false });
    expect(listed.total).toBe(1);
    expect(listed.items[0].error).toBe('Elige una variable');
  });

  it('400 sin buttonId/actionType y con JSON inválido', async () => {
    const noBtn = await callPost({ actionType: 'local.toast' });
    expect(noBtn?.status).toBe(400);
    const noType = await callPost({ buttonId: 'b' });
    expect(noType?.status).toBe(400);
    const badJson = await handlePressLogs(
      { json: async () => { throw new Error('boom'); } } as any,
      { url: new URL('http://x/api/v1/press-logs'), method: 'POST', path: '/api/v1/press-logs', db } as any,
    ) as Response | null;
    expect(badJson?.status).toBe(400);
  });
});
