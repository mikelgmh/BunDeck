/**
 * remote-ui-loop.test.ts — REAL end-to-end remote-UI loop, end to end:
 *
 * daemon (real TunnelClient) ↔ relay (real RelayServer)
 *        + browser HTTP endpoints (/ui/<code> and /ui/<code>/status).
 *
 * Flow: publishUiCode → visit /ui/<code> (fires ui-request at the daemon)
 * → the daemon queues it → decideUiRequest(allow) → ui-bind → the browser
 * poll returns approved + sessionToken. This is the test that would have caught
 * the persistent "expired or invalid link" (e.g. a publish that never
 * reaches the relay or decisions that do not propagate).
 */
import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// eslint-disable-next-line @typescript-eslint/no-require-imports
import { RelayServer } from '../../../relay/src/relay';
// eslint-disable-next-line @typescript-eslint/no-require-imports
import { DeviceStore } from '../../../relay/src/store';
// eslint-disable-next-line @typescript-eslint/no-require-imports
import { PairingStore } from '../../../relay/src/pairing';
import { TunnelClient } from '../remote/tunnel';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-remote-ui-loop-test-'));

let servers: RelayServer[] = [];
let stores: DeviceStore[] = [];
let tunnels: TunnelClient[] = [];
let savedRelayUrl: string | undefined;

function fakeDb(uiEnabled = true) {
  return {
    getSetting: (k: string) => {
      if (k === 'remote.ui.enabled') return uiEnabled ? '1' : '0';
      return null;
    },
  } as any;
}

function startRelay(): RelayServer {
  const dir = fs.mkdtempSync(path.join(ROOT, 'r-'));
  const store = new DeviceStore(dir);
  stores.push(store);
  const relay = new RelayServer({ token: '', store, pairing: new PairingStore() });
  relay.listen(0, '127.0.0.1');
  servers.push(relay);
  return relay;
}

function startTunnel(port: number, deviceId: string, uiEnabled = true): TunnelClient {
  const t = new TunnelClient(fakeDb(uiEnabled), null, {
    deviceId,
    relayUrl: `ws://127.0.0.1:${port}`,
  });
  tunnels.push(t);
  t.start();
  return t;
}

async function waitFor(cond: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (cond()) return;
    if (Date.now() - start > timeoutMs) throw new Error('timeout esperando condición del túnel');
    await new Promise((r) => setTimeout(r, 50));
  }
}

beforeEach(() => {
  savedRelayUrl = process.env.RELAY_URL;
  delete process.env.RELAY_URL;
});

afterEach(async () => {
  for (const t of tunnels.splice(0)) {
    try { t.stop(); } catch { /* noop */ }
  }
  for (const r of servers.splice(0)) {
    try { r.stop(); } catch { /* noop */ }
  }
  for (const s of stores.splice(0)) {
    try { s.close(); } catch { /* noop */ }
  }
  if (savedRelayUrl === undefined) delete process.env.RELAY_URL;
  else process.env.RELAY_URL = savedRelayUrl;
  await new Promise((r) => setTimeout(r, 100));
});

async function statusOf(base: string, code: string): Promise<any> {
  const res = await fetch(`${base}/ui/${code}/status`);
  return res.json();
}

describe('remote-ui-loop: bucle completo navegador↔daemon↔relay', () => {
  test('publish → visita → pending en daemon → allow → approved + token', async () => {
    const relay = startRelay();
    const base = `http://127.0.0.1:${relay.port}`;
    const tunnel = startTunnel(relay.port, 'loop-dev-1');
    await waitFor(() => tunnel.getState() === 'connected');

    const code = 'loopcode-abc123';
    tunnel.publishUiCode(code, Date.now() + 600_000);
    // Publishing is async over WS: wait for the relay to have it.
    await waitFor(async () => (await statusOf(base, code)).status === 'pending');

    // First browser visit: page (or 404 if there is no handler, does not matter)
    // and above all it fires ui-request at the daemon.
    await fetch(`${base}/ui/${code}`, { headers: { 'user-agent': 'LoopTest/1.0' } });
    await waitFor(() => tunnel.getPending().length > 0);
    const [req] = tunnel.getPending();
    expect(req.urlCode).toBe(code);

    // The owner approves on the daemon.
    const decision = tunnel.decideUiRequest(req.reqId, true);
    expect(decision.ok).toBe(true);
    expect(decision.allowed).toBe(true);
    expect(typeof decision.sessionToken).toBe('string');
    // REGRESSION BUG3: the decided pending entry is no longer listed.
    expect(tunnel.getPending()).toEqual([]);

    // The browser poll receives approved + token ONCE.
    const first = await statusOf(base, code);
    expect(first.status).toBe('approved');
    expect(typeof first.sessionToken).toBe('string');
    expect(first.sessionToken!.length).toBeGreaterThan(31);
    const second = await statusOf(base, code);
    expect(second.status).toBe('approved');
    expect(second.sessionToken).toBeUndefined();
  });

  test('deny → el poll dice denied', async () => {
    const relay = startRelay();
    const base = `http://127.0.0.1:${relay.port}`;
    const tunnel = startTunnel(relay.port, 'loop-dev-2');
    await waitFor(() => tunnel.getState() === 'connected');

    const code = 'loopcode-deny456';
    tunnel.publishUiCode(code, Date.now() + 600_000);
    await waitFor(async () => (await statusOf(base, code)).status === 'pending');
    await fetch(`${base}/ui/${code}`);
    await waitFor(() => tunnel.getPending().length > 0);

    const [req] = tunnel.getPending();
    const decision = tunnel.decideUiRequest(req.reqId, false);
    expect(decision.ok).toBe(true);
    expect(decision.allowed).toBe(false);
    // REGRESSION BUG3 (deny): the decided pending entry is no longer listed.
    expect(tunnel.getPending()).toEqual([]);
    expect(await statusOf(base, code)).toEqual({ status: 'denied' });
  });

  test('código nunca publicado → expired (el caso del bug reportado)', async () => {
    const relay = startRelay();
    const base = `http://127.0.0.1:${relay.port}`;
    const tunnel = startTunnel(relay.port, 'loop-dev-3');
    await waitFor(() => tunnel.getState() === 'connected');

    // No publishUiCode: the relay does not know the code.
    expect(await statusOf(base, 'loopcode-jamas-publicado')).toEqual({ status: 'expired' });
  });

  test('túnel caído: publish no llega y el status sigue expired', async () => {
    const relay = startRelay();
    const base = `http://127.0.0.1:${relay.port}`;
    const tunnel = startTunnel(relay.port, 'loop-dev-4');
    await waitFor(() => tunnel.getState() === 'connected');
    tunnel.stop();

    // Publishing with no connection is useless (it will be retried on reconnect, but
    // right now the relay knows nothing about the code).
    tunnel.publishUiCode('loopcode-offline789', Date.now() + 600_000);
    await new Promise((r) => setTimeout(r, 300));
    expect(await statusOf(base, 'loopcode-offline789')).toEqual({ status: 'expired' });
  });
});
