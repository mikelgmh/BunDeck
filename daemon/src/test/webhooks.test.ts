/**
 * webhooks.test.ts — webhooks LAN:
 * - CRUD de gestión (crear/listar/obtener/editar/regenerar/borrar)
 * - El disparo por token ejecuta las acciones vía ActionRunner
 * - Origen túnel/relay → 403 (gestión y disparo)
 * - Token inválido → 404; método distinto → 405; deshabilitado → 404
 * - Broadcasts WS `webhook.*` (topic `webhooks`)
 */
import { describe, it, expect, beforeAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-webhooks-test-'));
process.env.BUNDECK_DATA_DIR = TMP;

import { initDatabase, DatabaseService } from '../db';
import { handleWebhooks, __resetWebhookLimiterForTests, __setWebhookClockForTests } from '../api/webhooks';
import { markLanContext } from '../http/lan-guard';
import { isAllowedTunnelPath } from '../remote/tunnel';

let db: DatabaseService;

const broadcasts: any[] = [];
const executed: any[] = [];
const services: any = {
  wsManager: {
    broadcast: (type: string, payload: any, topic?: string) => {
      broadcasts.push({ type, payload, topic });
    },
  },
  actionRunner: {
    executeAction: async (action: any, context: any) => {
      executed.push({ action, context });
      return { success: true, result: { action: action.type } };
    },
  },
};

function ctx(path: string, method: string) {
  return {
    url: new URL(`http://localhost:3001${path}`),
    method,
    path,
    db,
    services,
  };
}

function req(path: string, method: string, body?: any) {
  return new Request(`http://localhost:3001${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

/** Marca la petición como llegada por el túnel/relay. */
function tunnelReq(path: string, method: string, body?: any) {
  const r = req(path, method, body);
  markLanContext(r, { via: 'tunnel', peerIp: null });
  return r;
}

let created: any;

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  db = new DatabaseService();
});

describe('webhooks: CRUD de gestión', () => {
  it('POST crea con token de 256 bits y valores por defecto', async () => {
    const res = await handleWebhooks(
      req('/api/v1/webhooks', 'POST', { name: 'Casa', actions: [{ type: 'local.toast', parameters: { text: 'hola' } }] }),
      ctx('/api/v1/webhooks', 'POST'),
    );
    expect(res!.status).toBe(201);
    created = await res!.json();
    expect(created.id).toBeString();
    expect(created.name).toBe('Casa');
    expect(created.token).toMatch(/^[0-9a-f]{64}$/);
    expect(created.method).toBe('POST');
    expect(created.enabled).toBe(1);
    expect(broadcasts.some((b) => b.type === 'webhook.created' && b.topic === 'webhooks')).toBe(true);
  });

  it('GET lista los webhooks', async () => {
    const res = await handleWebhooks(req('/api/v1/webhooks', 'GET'), ctx('/api/v1/webhooks', 'GET'));
    const list = await res!.json();
    expect(Array.isArray(list)).toBe(true);
    expect(list.some((w: any) => w.id === created.id)).toBe(true);
  });

  it('PUT edita nombre/método/acciones y emite updated', async () => {
    broadcasts.length = 0;
    const res = await handleWebhooks(
      req(`/api/v1/webhooks/${created.id}`, 'PUT', {
        name: 'Casa 2',
        method: 'get',
        actions: [{ type: 'local.toast', parameters: { text: 'x' } }, { type: 'local.toast', parameters: { text: 'y' } }],
      }),
      ctx(`/api/v1/webhooks/${created.id}`, 'PUT'),
    );
    const body = await res!.json();
    expect(body.name).toBe('Casa 2');
    expect(body.method).toBe('GET');
    expect(body.actions.length).toBe(2);
    expect(broadcasts.some((b) => b.type === 'webhook.updated')).toBe(true);
  });

  it('POST regenerate rota el token', async () => {
    const res = await handleWebhooks(
      req(`/api/v1/webhooks/${created.id}/regenerate`, 'POST'),
      ctx(`/api/v1/webhooks/${created.id}/regenerate`, 'POST'),
    );
    const body = await res!.json();
    expect(body.token).toMatch(/^[0-9a-f]{64}$/);
    expect(body.token).not.toBe(created.token);
    created = body;
  });

  it('rechaza acciones inválidas y métodos inválidos', async () => {
    const bad = await handleWebhooks(
      req('/api/v1/webhooks', 'POST', { name: 'x', actions: [{ nope: 1 }] }),
      ctx('/api/v1/webhooks', 'POST'),
    );
    expect(bad!.status).toBe(400);
    const badMethod = await handleWebhooks(
      req('/api/v1/webhooks', 'POST', { name: 'x', method: 'BREW' }),
      ctx('/api/v1/webhooks', 'POST'),
    );
    expect(badMethod!.status).toBe(400);
  });
});

describe('webhooks: veto en túnel/relay (defensa en profundidad)', () => {
  it('isAllowedTunnelPath deniega gestión y disparo', () => {
    expect(isAllowedTunnelPath('/api/v1/webhooks')).toBe(false);
    expect(isAllowedTunnelPath('/api/v1/webhooks/abc123')).toBe(false);
    // El resto de la API sigue pasando por el túnel.
    expect(isAllowedTunnelPath('/api/v1/profiles')).toBe(true);
    expect(isAllowedTunnelPath('/api/v1/actions/execute')).toBe(true);
  });
});

describe('webhooks: disparo por token', () => {
  it('dispara las acciones en orden y cuenta el trigger', async () => {
    __resetWebhookLimiterForTests();
    executed.length = 0;
    broadcasts.length = 0;
    const res = await handleWebhooks(
      req(`/api/v1/webhooks/${created.token}`, 'GET'),
      ctx(`/api/v1/webhooks/${created.token}`, 'GET'),
    );
    expect(res!.status).toBe(200);
    const body = await res!.json();
    expect(body.ok).toBe(true);
    expect(body.results.length).toBe(2);
    expect(executed.length).toBe(2);
    expect(executed[0].context.source).toBe('webhook');
    expect(executed[0].context.webhookId).toBe(created.id);
    const row = db.getWebhook(created.id)!;
    expect(row.trigger_count).toBe(1);
    expect(row.last_triggered_at).toBeNumber();
    expect(broadcasts.some((b) => b.type === 'webhook.triggered' && b.topic === 'webhooks')).toBe(true);
  });

  it('token inválido → 404', async () => {
    const badToken = 'b'.repeat(64);
    const badPath = `/api/v1/webhooks/${badToken}`;
    const res = await handleWebhooks(
      req(badPath, 'POST'),
      ctx(badPath, 'POST'),
    );
    expect(res!.status).toBe(404);
  });

  it('método distinto al configurado → 405', async () => {
    const res = await handleWebhooks(
      req(`/api/v1/webhooks/${created.token}`, 'POST'),
      ctx(`/api/v1/webhooks/${created.token}`, 'POST'),
    );
    expect(res!.status).toBe(405);
  });

  it('deshabilitado → 404 (no filtra existencia)', async () => {
    db.updateWebhook(created.id, { enabled: 0 });
    executed.length = 0;
    const res = await handleWebhooks(
      req(`/api/v1/webhooks/${created.token}`, 'GET'),
      ctx(`/api/v1/webhooks/${created.token}`, 'GET'),
    );
    expect(res!.status).toBe(404);
    expect(executed.length).toBe(0);
    db.updateWebhook(created.id, { enabled: 1 });
  });

  it('origen túnel/relay → 403 en disparo y en gestión', async () => {
    const trig = await handleWebhooks(
      tunnelReq(`/api/v1/webhooks/${created.token}`, 'GET'),
      ctx(`/api/v1/webhooks/${created.token}`, 'GET'),
    );
    expect(trig!.status).toBe(403);
    expect((await trig!.json()).code).toBe('WEBHOOK_RELAY_FORBIDDEN');
    const mgmt = await handleWebhooks(
      tunnelReq('/api/v1/webhooks', 'GET'),
      ctx('/api/v1/webhooks', 'GET'),
    );
    expect(mgmt!.status).toBe(403);
    const create = await handleWebhooks(
      tunnelReq('/api/v1/webhooks', 'POST', { name: 'evil' }),
      ctx('/api/v1/webhooks', 'POST'),
    );
    expect(create!.status).toBe(403);
  });

  it('DELETE borra y emite deleted', async () => {
    broadcasts.length = 0;
    const res = await handleWebhooks(
      req(`/api/v1/webhooks/${created.id}`, 'DELETE'),
      ctx(`/api/v1/webhooks/${created.id}`, 'DELETE'),
    );
    expect((await res!.json()).ok).toBe(true);
    expect(db.getWebhook(created.id)).toBeNull();
    expect(broadcasts.some((b) => b.type === 'webhook.deleted')).toBe(true);
  });
});

// ---- A9: body útil + lockout por IP ----
function ipReq(path: string, method: string, ip: string, body?: any, rawText?: string) {
  const r = rawText !== undefined
    ? new Request(`http://localhost:3001${path}`, { method, headers: { 'Content-Type': 'text/plain' }, body: rawText })
    : req(path, method, body);
  markLanContext(r, { via: 'loopback', peerIp: ip });
  return r;
}

describe('webhooks A9: body por disparo', () => {
  let hook: any;

  it('crea webhook con acción parametrizada por webhook.body', async () => {
    __resetWebhookLimiterForTests();
    const res = await handleWebhooks(
      req('/api/v1/webhooks', 'POST', {
        name: 'Sensor', method: 'POST',
        actions: [{ type: 'local.toast', parameters: { text: 'temp={{webhook.body.temp}} todo={{webhook.body}}' } }],
      }),
      ctx('/api/v1/webhooks', 'POST'),
    );
    expect(res!.status).toBe(201);
    hook = await res!.json();
  });

  it('JSON {temp:21} llega interpolado a la acción y el token no va en el contexto', async () => {
    executed.length = 0;
    const res = await handleWebhooks(
      ipReq(`/api/v1/webhooks/${hook.token}`, 'POST', '10.0.0.9', { temp: 21 }),
      ctx(`/api/v1/webhooks/${hook.token}`, 'POST'),
    );
    expect(res!.status).toBe(200);
    expect(executed.length).toBe(1);
    expect(executed[0].action.parameters.text).toBe('temp=21 todo={"temp":21}');
    expect(JSON.stringify(executed[0].context)).not.toContain(hook.token);
    // Sin contaminar el servicio de variables: no existe var con ese valor.
    expect(executed[0].context.source).toBe('webhook');
  });

  it('body de texto plano: {{webhook.body}} es el texto', async () => {
    executed.length = 0;
    const res = await handleWebhooks(
      ipReq(`/api/v1/webhooks/${hook.token}`, 'POST', '10.0.0.9', undefined, 'hola mundo'),
      ctx(`/api/v1/webhooks/${hook.token}`, 'POST'),
    );
    expect(res!.status).toBe(200);
    expect(executed[0].action.parameters.text).toBe('temp= todo=hola mundo');
  });
});

describe('webhooks A9: lockout por IP', () => {
  let hook: any;
  let fakeNow = 1_700_000_000_000;

  it('prepara webhook y reloj falso', async () => {
    __resetWebhookLimiterForTests();
    __setWebhookClockForTests(() => fakeNow);
    const res = await handleWebhooks(
      req('/api/v1/webhooks', 'POST', { name: 'Lock', method: 'POST', actions: [{ type: 'local.toast', parameters: { text: 'x' } }] }),
      ctx('/api/v1/webhooks', 'POST'),
    );
    hook = await res!.json();
  });

  it('10 tokens malos bloquean la IP (429 aun con token bueno); otra IP no', async () => {
    const ip = '192.168.1.50';
    for (let i = 0; i < 10; i++) {
      const bad = 'f'.repeat(64);
      const r = await handleWebhooks(ipReq(`/api/v1/webhooks/${bad}`, 'POST', ip), ctx(`/api/v1/webhooks/${bad}`, 'POST'));
      expect(r!.status).toBe(404);
    }
    const blocked = await handleWebhooks(
      ipReq(`/api/v1/webhooks/${hook.token}`, 'POST', ip, {}),
      ctx(`/api/v1/webhooks/${hook.token}`, 'POST'),
    );
    expect(blocked!.status).toBe(429);
    expect(blocked!.headers.get('Retry-After')).toBe('300');
    expect((await blocked!.json()).code).toBe('WEBHOOK_LOCKED_OUT');
    // Otra IP con el token bueno: entra.
    const other = await handleWebhooks(
      ipReq(`/api/v1/webhooks/${hook.token}`, 'POST', '192.168.1.51', {}),
      ctx(`/api/v1/webhooks/${hook.token}`, 'POST'),
    );
    expect(other!.status).toBe(200);
  });

  it('tras la ventana de bloqueo la IP vuelve a entrar', async () => {
    fakeNow += 301_000;
    const res = await handleWebhooks(
      ipReq(`/api/v1/webhooks/${hook.token}`, 'POST', '192.168.1.50', {}),
      ctx(`/api/v1/webhooks/${hook.token}`, 'POST'),
    );
    expect(res!.status).toBe(200);
  });

  it('un token válido deshabilitado no cuenta para el lockout', async () => {
    __resetWebhookLimiterForTests();
    __setWebhookClockForTests(() => fakeNow);
    db.updateWebhook(hook.id, { enabled: 0 });
    for (let i = 0; i < 12; i++) {
      const r = await handleWebhooks(
        ipReq(`/api/v1/webhooks/${hook.token}`, 'POST', '192.168.1.60', {}),
        ctx(`/api/v1/webhooks/${hook.token}`, 'POST'),
      );
      expect(r!.status).toBe(404);
    }
    db.updateWebhook(hook.id, { enabled: 1 });
    const okRes = await handleWebhooks(
      ipReq(`/api/v1/webhooks/${hook.token}`, 'POST', '192.168.1.60', {}),
      ctx(`/api/v1/webhooks/${hook.token}`, 'POST'),
    );
    expect(okRes!.status).toBe(200);
    __resetWebhookLimiterForTests();
  });
});
