import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DeviceStore } from '../src/store';
import { PairingStore } from '../src/pairing';
import { RelayServer } from '../src/relay';

// Item 225 (b1/b6): a SQLITE_FULL in registration must not take the process down.
// `register` still receives `registered` (best-effort like persistSession),
// the failure stays observable (bounded secret-free log + /stats counter) and
// exceptions escaping other handlers are contained by the global barrier.

const TOKEN = 'test-relay-token';
const PUBKEY_SENTINEL = 'PUBKEY-SENTINEL-do-not-log';
const listeners: Array<() => void> = [];

function wire(type: string, from: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ v: 1, type, from, nonce: `n-${Math.random()}`, exp: Date.now() + 60_000, ...extra });
}

function connect(port: number): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${TOKEN}`);
    (ws as any)._buf = [] as any[];
    ws.addEventListener('message', (e) => {
      try {
        (ws as any)._buf.push(JSON.parse(String((e as MessageEvent).data)));
      } catch {
        /* ignores non-JSON */
      }
    });
    ws.addEventListener('open', () => resolve(ws), { once: true });
    ws.addEventListener('error', () => reject(new Error('ws connect failed')), { once: true });
  });
}

function nextOf(ws: WebSocket, pred: (m: any) => boolean, timeoutMs = 3000): Promise<any> {
  const buf = (ws as any)._buf as any[];
  const take = (): any | undefined => {
    const i = buf.findIndex(pred);
    return i >= 0 ? buf.splice(i, 1)[0] : undefined;
  };
  const hit = take();
  if (hit !== undefined) return Promise.resolve(hit);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      clearInterval(poll);
      reject(new Error('timeout waiting for message'));
    }, timeoutMs);
    const poll = setInterval(() => {
      const m = take();
      if (m !== undefined) {
        clearTimeout(timer);
        clearInterval(poll);
        resolve(m);
      }
    }, 5);
  });
}

function failingUpsertStore() {
  return {
    calls: 0,
    upsert() {
      this.calls++;
      const e: any = new Error('database or disk is full');
      e.code = 'SQLITE_FULL';
      e.errno = 13;
      throw e;
    },
    count: () => 0,
    pruneIdleDevices: () => 0,
  } as any;
}

function startRelayWith(store: any, pairing: any = new PairingStore(), token: string = TOKEN): RelayServer {
  const relay = new RelayServer({ token, store, pairing });
  relay.listen(0, '127.0.0.1');
  listeners.push(() => relay.stop());
  return relay;
}

afterEach(() => {
  for (const fn of listeners.splice(0)) {
    try { fn(); } catch { /* noop */ }
  }
});

describe('store SQLITE_FULL en register (ítem 225 b1)', () => {
  test('upsert que lanza → registered igualmente, proceso vivo, 2º cliente no afectado', async () => {
    const store = failingUpsertStore();
    const relay = startRelayWith(store);

    // Log capture to verify redaction (never pubKey/token/name).
    const lines: string[] = [];
    const origLog = console.log;
    const origErr = console.error;
    console.log = (...a: any[]) => { lines.push(a.map(String).join(' ')); };
    console.error = (...a: any[]) => { lines.push(a.map(String).join(' ')); };
    try {
      const a = await connect(relay.port);
      listeners.push(() => { try { a.close(); } catch { /* noop */ } });
      a.send(wire('register', 'dev-fail-1', { payload: { deviceId: 'dev-fail-1', pubKey: PUBKEY_SENTINEL, name: 'NAME-SENTINEL' } }));
      const ackA = await nextOf(a, (m) => m.type === 'registered');
      expect(ackA.payload.deviceId).toBe('dev-fail-1');

      const b = await connect(relay.port);
      listeners.push(() => { try { b.close(); } catch { /* noop */ } });
      b.send(wire('register', 'dev-fail-2', { payload: { deviceId: 'dev-fail-2', pubKey: PUBKEY_SENTINEL } }));
      const ackB = await nextOf(b, (m) => m.type === 'registered');
      expect(ackB.payload.deviceId).toBe('dev-fail-2');
    } finally {
      console.log = origLog;
      console.error = origErr;
    }

    expect(store.calls).toBe(2);
    const stats = (await (await fetch(`http://127.0.0.1:${relay.port}/stats`)).json()) as any;
    expect(stats.online).toBe(2);
    expect(stats.storeWriteErrors).toBe(2);
    expect(stats.wsHandlerErrors).toBe(0);

    const joined = lines.join('\n');
    expect(joined).toContain('store upsert failed');
    expect(joined).toContain('SQLITE_FULL');
    expect(joined).not.toContain('database or disk is full'); // errLogInfo: code+name only, no message
    expect(joined).toContain('device=dev-fail');
    expect(joined).not.toContain(PUBKEY_SENTINEL);
    expect(joined).not.toContain('NAME-SENTINEL');
    expect(joined).not.toContain(TOKEN);
  });

  test('barrera global: excepción en otro handler cierra solo ese socket y el relay sigue vivo', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-barrier-'));
    const store = new DeviceStore(dir);
    listeners.push(() => store.close());
    const pairingBoom: any = {
      consume() {
        const e: any = new Error('pairing store exploded');
        e.code = 'BOOM';
        throw e;
      },
      size: () => 0,
      prune: () => 0,
    };
    const relay = startRelayWith(store, pairingBoom);

    const ws = await connect(relay.port);
    listeners.push(() => { try { ws.close(); } catch { /* noop */ } });
    const closed = new Promise<number>((res) => ws.addEventListener('close', (e: any) => res(e.code), { once: true }));
    ws.send(wire('request-pair', 'dev-boom', { payload: { code: '123456' } }));
    const closeCode = await Promise.race([
      closed,
      new Promise<number>((res) => setTimeout(() => res(-1), 3000)),
    ]);
    expect(closeCode).toBe(1011);

    const stats = (await (await fetch(`http://127.0.0.1:${relay.port}/stats`)).json()) as any;
    expect(stats.wsHandlerErrors).toBe(1);

    // The process lives on and accepts a normal registration on a fresh socket.
    const ws2 = await connect(relay.port);
    listeners.push(() => { try { ws2.close(); } catch { /* noop */ } });
    ws2.send(wire('register', 'dev-ok', { payload: { deviceId: 'dev-ok', pubKey: 'pk-ok' } }));
    const ack = await nextOf(ws2, (m) => m.type === 'registered');
    expect(ack.payload.deviceId).toBe('dev-ok');
  });

  // Item 225 (B1): the barrier also wraps close (handleSocketClose →
  // tunnel.removeSocket): if it throws, the process lives on and other sockets live.
  test('close: removeSocket que lanza queda contenido (wsHandlerErrors=1)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-close-'));
    const store = new DeviceStore(dir);
    listeners.push(() => store.close());
    const relay = startRelayWith(store);
    (relay.tunnel as any).removeSocket = () => {
      const e: any = new Error('removeSocket exploded');
      e.code = 'BOOM_CLOSE';
      throw e;
    };

    const ws = await connect(relay.port);
    listeners.push(() => { try { ws.close(); } catch { /* noop */ } });
    await nextOf(ws, (m) => m.type === 'connected');
    ws.close();
    await new Promise((r) => setTimeout(r, 300));

    const stats = (await (await fetch(`http://127.0.0.1:${relay.port}/stats`)).json()) as any;
    expect(stats.wsHandlerErrors).toBe(1);

    // The relay is still alive: a fresh socket registers normally.
    const ws2 = await connect(relay.port);
    listeners.push(() => { try { ws2.close(); } catch { /* noop */ } });
    ws2.send(wire('register', 'dev-after', { payload: { deviceId: 'dev-after', pubKey: 'pk-after' } }));
    const ack = await nextOf(ws2, (m) => m.type === 'registered');
    expect(ack.payload.deviceId).toBe('dev-after');
  });

  // Item 225 (B3c+B4): redaction on upgrade/register/quick-close/barrier and
  // logUpgrade sampling at 1 line/min/IP.
  test('redacción en todos los logs nuevos y muestreo de upgrade por IP', async () => {
    const TOKEN_SENTINEL = 'SENTINEL-TOKEN-xyz';
    const MSG_SENTINEL = 'SENTINEL-MSG-12345';
    const dir = mkdtempSync(join(tmpdir(), 'relay-redact-'));
    const store = new DeviceStore(dir);
    listeners.push(() => store.close());
    const pairingBoom: any = {
      consume() {
        const e: any = new Error(MSG_SENTINEL);
        e.code = 'BOOM';
        throw e;
      },
      size: () => 0,
      prune: () => 0,
    };
    const relay = startRelayWith(store, pairingBoom, '');

    const lines: string[] = [];
    const origLog = console.log;
    const origErr = console.error;
    console.log = (...a: any[]) => { lines.push(a.map(String).join(' ')); };
    console.error = (...a: any[]) => { lines.push(a.map(String).join(' ')); };
    try {
      // Upgrade with a sentinel token in the URL and a recognisable UA; registration with
      // sentinel pubKey/name; fast close (quick-close).
      const ws = new WebSocket(`ws://127.0.0.1:${relay.port}/?token=${TOKEN_SENTINEL}`, { headers: { 'user-agent': 'BunTestUA/1.0' } } as any);
      listeners.push(() => { try { ws.close(); } catch { /* noop */ } });
      (ws as any)._buf = [] as any[];
      ws.addEventListener('message', (ev: any) => {
        try { (ws as any)._buf.push(JSON.parse(String(ev.data))); } catch { /* noop */ }
      });
      await new Promise<void>((res, rej) => {
        ws.addEventListener('open', () => res(), { once: true });
        ws.addEventListener('error', () => rej(new Error('open failed')), { once: true });
        setTimeout(() => rej(new Error('timeout open')), 5000);
      });
      ws.send(wire('register', 'dev-redact-long-id', { payload: { deviceId: 'dev-redact-long-id', pubKey: PUBKEY_SENTINEL, name: 'NAME-SENTINEL' } }));
      await nextOf(ws, (m) => m.type === 'registered');
      ws.close();
      await new Promise((r) => setTimeout(r, 250));

      // Second client: the barrier contains the pairing exception.
      const ws2 = await connect(relay.port);
      listeners.push(() => { try { ws2.close(); } catch { /* noop */ } });
      ws2.send(wire('request-pair', 'dev-redact-long-id', { payload: { code: '123456' } }));
      await new Promise((r) => setTimeout(r, 300));

      // B4: 5 more fast upgrades from the same IP → no new upgrade lines.
      const extra: WebSocket[] = [];
      for (let i = 0; i < 5; i++) {
        const s = await connect(relay.port);
        extra.push(s);
        listeners.push(() => { try { s.close(); } catch { /* noop */ } });
      }
      await new Promise((r) => setTimeout(r, 200));
      for (const s of extra) { try { s.close(); } catch { /* noop */ } }
    } finally {
      console.log = origLog;
      console.error = origErr;
    }

    const joined = lines.join('\n');
    // Expected occurrences (bounded).
    expect(joined).toContain('ua=BunTestUA/1.0');
    expect(joined).toContain('device=dev-reda');
    expect(joined).toContain('code=BOOM');
    expect(joined).toContain('error=Error');
    expect(joined).toContain('quick-close');
    // Redaction: no full sentinel on any new line.
    expect(joined).not.toContain(TOKEN_SENTINEL);
    expect(joined).not.toContain(PUBKEY_SENTINEL);
    expect(joined).not.toContain('NAME-SENTINEL');
    expect(joined).not.toContain(MSG_SENTINEL);
    expect(joined).not.toContain('dev-redact-long-id');
    // B4: max. 1 upgrade line per IP in the window (the first client's).
    const upgradeLines = lines.filter((l) => l.includes('[relay] ws upgrade'));
    expect(upgradeLines.length).toBe(1);
  });
});
