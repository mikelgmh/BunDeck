/**
 * remote-qr.test.ts — GET /api/v1/remote/qr (QR pairing).
 */
import { describe, it, expect, beforeEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-remote-qr-test-'));
process.env.BUNDECK_DATA_DIR = ROOT;

import { initDatabase, DatabaseService } from '../db';
import { handleRemote } from '../api/remote';
import { generateKeyPair, resetLocalSeq, resetReplay, configureReplayStore } from '../remote/crypto';

let db: DatabaseService;
let services: any;

function makeServices(): any {
  return {
    wsManager: { broadcast: () => {} },
    actionRunner: { executeAction: async (a: any) => ({ success: true, action: a?.type ?? '?' }) },
    pluginLoader: {},
    windowWatcher: {},
  };
}

async function remoteCall(d: DatabaseService, s: any, p: string, method: string, body?: any) {
  const init: RequestInit = { method, headers: { 'content-type': 'application/json' } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const req = new Request(`http://localhost:3001${p}`, init);
  const res = await handleRemote(req, {
    url: new URL(`http://localhost:3001${p}`),
    method,
    path: p,
    db: d,
    services: s,
  });
  if (!res) throw new Error(`sin handler para ${method} ${p}`);
  let json: any = {};
  try { json = await res.json(); } catch { json = {}; }
  return { status: res.status, body: json };
}

beforeEach(async () => {
  const dir = fs.mkdtempSync(path.join(ROOT, 't-'));
  process.env.BUNDECK_DATA_DIR = dir;
  delete process.env.RELAY_URL;
  await initDatabase();
  db = new DatabaseService();
  // Isolation: in the full suite action-runner.test.ts installs a global
  // `../db` mock with a shared Map (see remote-ui-policy.test.ts):
  // a "fresh" DB is not enough, the module keys are purged so file
  // execution order does not leak other tests' `remote.relay.url`.
  try {
    for (const k of Object.keys(db.getAllSettings())) {
      if (k.startsWith('remote.') || k === 'remote.relay.url') db.deleteSetting(k);
    }
  } catch { /* no getAllSettings: nothing to purge */ }
  services = makeServices();
  resetReplay();
  resetLocalSeq();
  configureReplayStore({
    getSeq: () => -1,
    setSeq: () => {},
    hasNonce: () => false,
    addNonce: () => {},
  });
  try { delete (globalThis as any).__bundeckRemote; } catch { /* noop */ }
});

describe('remote-qr: GET /qr', () => {
  it('devuelve todos los campos y qr parseable con v:1', async () => {
    const r = await remoteCall(db, services, '/api/v1/remote/qr', 'GET');
    expect(r.status).toBe(200);
    for (const k of ['code', 'fingerprint', 'deviceId', 'publicKey', 'expiresAt', 'relayUrl', 'qr']) {
      expect(r.body[k], `campo ${k}`).toBeDefined();
    }
    expect(r.body.code).toMatch(/^\d{6}$/);
    expect(typeof r.body.qr).toBe('string');
    // No secrets in the QR: public identity + code only.
    expect(r.body.qr).not.toMatch(/priv|secret|token/i);

    const payload = JSON.parse(r.body.qr);
    expect(payload.v).toBe(1);
    expect(payload.code).toMatch(/^\d{6}$/);
    expect(payload.code).toBe(r.body.code);
    expect(payload.dev).toBe(r.body.deviceId);
    expect(payload.pub).toBe(r.body.publicKey);
    expect(payload.fp).toBe(r.body.fingerprint);
    expect(typeof payload.exp).toBe('number');
    expect(payload.exp).toBeGreaterThan(Date.now());
    expect(Math.abs(payload.exp - r.body.expiresAt)).toBeLessThan(1000);
    expect(typeof payload.relay).toBe('string');
  });

  it('flujo completo: qr → pair-accept acepta el code; segundo uso → 400', async () => {
    const qr = await remoteCall(db, services, '/api/v1/remote/qr', 'GET');
    expect(qr.status).toBe(200);
    const payload = JSON.parse(qr.body.qr as string);
    const kp = generateKeyPair();
    const peerId = `peer-${Math.random().toString(36).slice(2, 8)}`;

    const acc = await remoteCall(db, services, '/api/v1/remote/pair-accept', 'POST', {
      code: payload.code, remoteDeviceId: peerId, remotePubKey: kp.publicKeyB64, name: 'Móvil',
    });
    expect(acc.status).toBe(200);
    expect(acc.body.ok).toBe(true);
    // Consumed pending (single-use)
    expect(db.getSetting(`remote.pending.${payload.code}`)).toBeNull();

    // Second use of the same code with a valid identity → 400 (already used)
    const kp2 = generateKeyPair();
    const reuse = await remoteCall(db, services, '/api/v1/remote/pair-accept', 'POST', {
      code: payload.code, remoteDeviceId: `peer-otro`, remotePubKey: kp2.publicKeyB64,
    });
    expect(reuse.status).toBe(400);
    expect(String(reuse.body.error)).toMatch(/utilizado/i);
  });

  it('relay público por defecto; override por env/setting; centinela lo desactiva', async () => {
    // No configuration → public relay by default
    const def = await remoteCall(db, services, '/api/v1/remote/qr', 'GET');
    expect(def.status).toBe(200);
    expect(def.body.relayUrl).toBe('wss://relay.bundeck.app');
    expect(JSON.parse(def.body.qr as string).relay).toBe('wss://relay.bundeck.app');

    // With RELAY_URL in the env → propagated to relayUrl and the payload
    process.env.RELAY_URL = 'wss://relay.example.test';
    const full = await remoteCall(db, services, '/api/v1/remote/qr', 'GET');
    expect(full.body.relayUrl).toBe('wss://relay.example.test');
    expect(JSON.parse(full.body.qr as string).relay).toBe('wss://relay.example.test');
    delete process.env.RELAY_URL;

    // With the remote.relay.url setting → propagated too
    db.setSetting('remote.relay.url', 'wss://relay-settings.example.test');
    const viaSetting = await remoteCall(db, services, '/api/v1/remote/qr', 'GET');
    expect(viaSetting.body.relayUrl).toBe('wss://relay-settings.example.test');
    expect(JSON.parse(viaSetting.body.qr as string).relay).toBe('wss://relay-settings.example.test');

    // Sentinel setting ('off') → disabled ("").
    // (getSetting coerces '' to null: hence the off state uses a sentinel.)
    db.setSetting('remote.relay.url', 'off');
    const off = await remoteCall(db, services, '/api/v1/remote/qr', 'GET');
    expect(off.status).toBe(200);
    expect(off.body.relayUrl).toBe('');
    expect(JSON.parse(off.body.qr as string).relay).toBe('');
  });
});
