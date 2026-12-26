import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DeviceStore } from '../src/store';
import { PairingStore } from '../src/pairing';
import { RelayServer } from '../src/relay';

// Ítem 225 (b1/b6): un SQLITE_FULL en el registro no debe tumbar el proceso.
// El `register` recibe `registered` igualmente (best-effort como persistSession),
// el fallo queda observable (log acotado sin secretos + contador en /stats) y
// las excepciones que escapen de otros handlers las contiene la barrera global.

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
        /* ignora no-JSON */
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

function startRelayWith(store: any, pairing: any = new PairingStore()): RelayServer {
  const relay = new RelayServer({ token: TOKEN, store, pairing });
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

    // Captura de logs para verificar redacción (nunca pubKey/token/name).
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

    // El proceso sigue vivo y acepta un registro normal en un socket nuevo.
    const ws2 = await connect(relay.port);
    listeners.push(() => { try { ws2.close(); } catch { /* noop */ } });
    ws2.send(wire('register', 'dev-ok', { payload: { deviceId: 'dev-ok', pubKey: 'pk-ok' } }));
    const ack = await nextOf(ws2, (m) => m.type === 'registered');
    expect(ack.payload.deviceId).toBe('dev-ok');
  });
});
