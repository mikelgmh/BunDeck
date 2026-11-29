import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DeviceStore } from '../src/store';
import { PairingStore } from '../src/pairing';
import { RelayServer } from '../src/relay';
import { LEGAL_VERSION } from '../src/legal';

const TOKEN = 'test-legal-token';
const servers: RelayServer[] = [];
const stores: DeviceStore[] = [];

function startRelay(): RelayServer {
  const dir = mkdtempSync(join(tmpdir(), 'relay-legal-'));
  const store = new DeviceStore(dir);
  stores.push(store);
  const relay = new RelayServer({ token: TOKEN, store, pairing: new PairingStore() });
  relay.listen(0, '127.0.0.1');
  servers.push(relay);
  return relay;
}

afterEach(async () => {
  for (const r of servers.splice(0)) r.stop();
  for (const s of stores.splice(0)) s.close();
  await new Promise((r) => setTimeout(r, 25));
});

describe('relay legal: GET /privacy y /terms', () => {
  test('HTML público con versión y enlaces cruzados', async () => {
    const relay = startRelay();
    const base = `http://127.0.0.1:${relay.port}`;
    const priv = await fetch(`${base}/privacy`);
    expect(priv.status).toBe(200);
    expect(priv.headers.get('content-type') ?? '').toContain('text/html');
    const pHtml = await priv.text();
    expect(pHtml).toContain(`/terms`);
    expect(pHtml).toContain(LEGAL_VERSION);

    const terms = await fetch(`${base}/terms`);
    expect(terms.status).toBe(200);
    const tHtml = await terms.text();
    expect(tHtml).toContain(`/privacy`);
    expect(tHtml).toContain(LEGAL_VERSION);
  });

  test('Accept: application/json → {document, version, lang}', async () => {
    const relay = startRelay();
    const base = `http://127.0.0.1:${relay.port}`;
    const r = await fetch(`${base}/privacy`, { headers: { accept: 'application/json' } });
    expect(r.status).toBe(200);
    const j = (await r.json()) as Record<string, unknown>;
    expect(j.document).toBe('privacy');
    expect(j.version).toBe(LEGAL_VERSION);
  });

  test('sala de espera enlaza privacidad/términos', async () => {
    const relay = startRelay();
    const base = `http://127.0.0.1:${relay.port}`;
    const gone = await fetch(`${base}/ui/ABC123def456`, { headers: { accept: 'text/html' } });
    // Código desconocido: página amable 404 con enlaces legales.
    expect(gone.status).toBe(404);
    const html = await gone.text();
    expect(html).toContain('/privacy');
    expect(html).toContain('/terms');
  });
});

describe('relay store: purga GDPR de dispositivos inactivos', () => {
  test('pruneIdleDevices respeta la ventana', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-legal-store-'));
    const store = new DeviceStore(dir);
    stores.push(store);
    store.upsert('dev-1', 'pubkey', 'd1');
    expect(store.count()).toBe(1);
    // Ventana enorme: nada se purga.
    expect(store.pruneIdleDevices(Number.MAX_SAFE_INTEGER)).toBe(0);
    expect(store.count()).toBe(1);
    // Ventana negativa (corte en el futuro): todo lo anterior se purga.
    expect(store.pruneIdleDevices(-1)).toBe(1);
    expect(store.count()).toBe(0);
  });
});
