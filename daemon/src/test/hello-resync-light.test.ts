/**
 * hello-resync-light.test.ts — lightweight WS-manager hello/resync.
 *
 * The hello storm after every micro-drop used to cost ~10 SQLite ops per
 * hello (getProfile/getPage/getPagesByProfile/getAssignments…). Now
 * profile/pages/assignments are cached (short TTL + invalidation on
 * every broadcast that mutates them):
 * - The 2nd hello in a row (reconnection) does NOT re-read profile/pages/assignments.
 * - A `page.updated` invalidates the cache: the next hello re-reads.
 * - `device.online` is only emitted when no other live connection of the
 *   same device existed (a 2nd tab / re-hello does not spam presence).
 */
import { describe, it, expect, beforeAll, afterEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-hello-test-'));
process.env.BUNDECK_DATA_DIR = ROOT;

import { initDatabase, DatabaseService } from '../db';
import { WebSocketManager } from '../ws';

let db: DatabaseService;
let profileId: string;
let pageId: string;

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = ROOT;
  await initDatabase();
  const suffix = Math.random().toString(36).slice(2, 8);
  db = new DatabaseService();
  profileId = `prof-hello-${suffix}`;
  pageId = `page-hello-${suffix}`;
  db.createProfile({ id: profileId, name: 'P hello', data: {} });
  db.createPage({ id: pageId, profile_id: profileId, name: 'Pg', order_idx: 0, is_folder: 0, data: {} } as any);
  db.setSetting('current.profile_id', profileId);
  db.setSetting('current.page_id', pageId);
});

let mgr: WebSocketManager | null = null;
afterEach(() => {
  try { mgr?.close(); } catch { /* noop */ }
  mgr = null;
});

async function startMgr(): Promise<number> {
  mgr = new WebSocketManager(0);
  await new Promise((r) => setTimeout(r, 50));
  const port = (mgr as any)?.server?.port ?? 0;
  expect(port).toBeGreaterThan(0);
  // The cache is per-instance: starts empty in each test.
  return port;
}

function connect(port: number): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    ws.addEventListener('open', () => resolve(ws), { once: true });
    ws.addEventListener('error', (e) => reject(e), { once: true });
  });
}

function nextMsg(ws: WebSocket): Promise<any> {
  return new Promise((resolve) => {
    ws.addEventListener('message', (ev: any) => {
      try { resolve(JSON.parse(String(ev.data))); } catch { resolve(null); }
    }, { once: true });
  });
}

async function hello(ws: WebSocket, deviceId: string): Promise<any> {
  await nextMsg(ws); // connected
  (ws as any).send(JSON.stringify({
    type: 'hello',
    // Explicit view: both hellos walk the same validation path
    // (profile/page/assignments) to measure the cache on equal footing.
    payload: { deviceId, kind: 'browser', name: `n-${deviceId}`, profileId, pageId },
  }));
  for (let i = 0; i < 20; i++) {
    const m = await nextMsg(ws);
    if (m?.type === 'session.state') return m;
    if (m?.type === 'error') throw new Error(`hello error: ${JSON.stringify(m?.payload)}`);
  }
  throw new Error('sin session.state');
}

function countDbReads(): { counts: Record<string, number>; restore: () => void } {
  const inner = (mgr as any).db as DatabaseService;
  const counts: Record<string, number> = { getProfile: 0, getPage: 0, getPagesByProfile: 0, getAssignments: 0 };
  const origs: Record<string, any> = {};
  for (const k of Object.keys(counts)) {
    origs[k] = (inner as any)[k].bind(inner);
    (inner as any)[k] = (...a: any[]) => { counts[k]++; return origs[k](...a); };
  }
  return {
    counts,
    restore() {
      for (const k of Object.keys(origs)) (inner as any)[k] = origs[k];
    },
  };
}

describe('hello ligero', () => {
  it('el 2º hello seguido no relee perfil/páginas/asignaciones (caché)', async () => {
    const port = await startMgr();
    const { counts, restore } = countDbReads();
    try {
      const a = await connect(port);
      try {
        await hello(a, 'dev-cache-1');
        const first = { ...counts };
        expect(first.getProfile + first.getPagesByProfile + first.getAssignments).toBeGreaterThan(0);

        // Immediate reconnection (storm after a micro-drop): everything cached.
        const b = await connect(port);
        try {
          await hello(b, 'dev-cache-1');
        } finally {
          try { b.close(); } catch { /* noop */ }
        }
        expect(counts.getProfile).toBe(first.getProfile);
        expect(counts.getPagesByProfile).toBe(first.getPagesByProfile);
        expect(counts.getAssignments).toBe(first.getAssignments);
        expect(counts.getPage).toBe(first.getPage);
      } finally {
        try { a.close(); } catch { /* noop */ }
      }
    } finally {
      restore();
    }
  });

  it('un broadcast page.updated invalida la caché (el hello relee)', async () => {
    const port = await startMgr();
    const { counts, restore } = countDbReads();
    try {
      const a = await connect(port);
      try {
        await hello(a, 'dev-cache-2');
        const first = { ...counts };
        (mgr as any).broadcastPageUpdate(pageId, { id: pageId, profile_id: profileId, name: 'Pg2' });
        const b = await connect(port);
        try {
          await hello(b, 'dev-cache-2');
        } finally {
          try { b.close(); } catch { /* noop */ }
        }
        // `page.updated` invalidates pages/assignments (not profiles): the
        // hello re-reads the page.
        expect(counts.getPage).toBeGreaterThan(first.getPage);
      } finally {
        try { a.close(); } catch { /* noop */ }
      }
    } finally {
      restore();
    }
  });

  it('device.online solo si no había otra conexión viva del dispositivo', async () => {
    const port = await startMgr();
    const proto = WebSocketManager.prototype as any;
    const orig = proto.broadcast;
    let online = 0;
    (mgr as any).broadcast = function (ev: string, payload: any, topic?: string) {
      if (ev === 'device.online') online++;
      return orig.call(this, ev, payload, topic);
    };
    try {
      const a = await connect(port);
      try {
        await hello(a, 'dev-dup-1');
        expect(online).toBe(1);
        // Second tab / re-hello of the same device: already online.
        const b = await connect(port);
        try {
          await hello(b, 'dev-dup-1');
          expect(online).toBe(1);
        } finally {
          try { b.close(); } catch { /* noop */ }
        }
        // Another device does notify.
        const c = await connect(port);
        try {
          await hello(c, 'dev-dup-2');
          expect(online).toBe(2);
        } finally {
          try { c.close(); } catch { /* noop */ }
        }
      } finally {
        try { a.close(); } catch { /* noop */ }
      }
    } finally {
      (mgr as any).broadcast = orig;
    }
  });
});
