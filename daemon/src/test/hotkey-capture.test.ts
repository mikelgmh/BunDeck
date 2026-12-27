/**
 * hotkey-capture.test.ts — global shortcut recording sessions:
 *  - start creates a session + broadcasts hotkey.capture-requested (topic hotkey)
 *  - a second start while one is running → 409
 *  - result with a combo → captured + broadcasts hotkey.capture-result
 *  - cancel → cancelled + broadcasts; unknown result → 404
 *  - timeout: an expired session flips to timeout when queried
 */
import { describe, it, expect } from 'bun:test';
import { handleHotkeyCapture } from '../api/hotkey-capture';

const broadcasts: any[] = [];
const services: any = {
  wsManager: {
    broadcast: (type: string, payload: any, topic?: string) => {
      broadcasts.push({ type, payload, topic });
    },
  },
};

function post(path: string, body: any) {
  return new Request(`http://localhost:3001${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function ctx(path: string, method: string) {
  return {
    url: new URL(`http://localhost:3001${path}`),
    method,
    path,
    db: {} as any,
    services,
  };
}

describe('POST /api/v1/hotkey-capture/start', () => {
  it('crea sesión y difunde la petición (topic hotkey)', async () => {
    broadcasts.length = 0;
    const res = await handleHotkeyCapture(
      post('/api/v1/hotkey-capture/start', { session: 'test-1', timeoutMs: 5000 }),
      ctx('/api/v1/hotkey-capture/start', 'POST'),
    );
    expect(res).not.toBeNull();
    const body = await res!.json();
    expect(body.success).toBe(true);
    expect(body.session).toBe('test-1');
    const req = broadcasts.find((b) => b.type === 'hotkey.capture-requested');
    expect(req).toBeDefined();
    expect(req.topic).toBe('hotkey');
    expect(req.payload.session).toBe('test-1');
    // Cleanup: cancel so no pending session is left behind.
    await handleHotkeyCapture(
      post('/api/v1/hotkey-capture/cancel', { session: 'test-1' }),
      ctx('/api/v1/hotkey-capture/cancel', 'POST'),
    );
  });

  it('rechaza una segunda captura en curso con 409', async () => {
    await handleHotkeyCapture(
      post('/api/v1/hotkey-capture/start', { session: 'test-busy-a', timeoutMs: 5000 }),
      ctx('/api/v1/hotkey-capture/start', 'POST'),
    );
    const res = await handleHotkeyCapture(
      post('/api/v1/hotkey-capture/start', { session: 'test-busy-b', timeoutMs: 5000 }),
      ctx('/api/v1/hotkey-capture/start', 'POST'),
    );
    expect(res!.status).toBe(409);
    await handleHotkeyCapture(
      post('/api/v1/hotkey-capture/cancel', { session: 'test-busy-a' }),
      ctx('/api/v1/hotkey-capture/cancel', 'POST'),
    );
  });
});

describe('POST /api/v1/hotkey-capture/result', () => {
  it('combo válido → captured + difunde el resultado', async () => {
    broadcasts.length = 0;
    await handleHotkeyCapture(
      post('/api/v1/hotkey-capture/start', { session: 'test-cap', timeoutMs: 5000 }),
      ctx('/api/v1/hotkey-capture/start', 'POST'),
    );
    const res = await handleHotkeyCapture(
      post('/api/v1/hotkey-capture/result', { session: 'test-cap', combo: 'ctrl+printscreen' }),
      ctx('/api/v1/hotkey-capture/result', 'POST'),
    );
    const body = await res!.json();
    expect(body.status).toBe('captured');
    expect(body.combo).toBe('ctrl+printscreen');
    const done = broadcasts.find((b) => b.type === 'hotkey.capture-result');
    expect(done?.payload).toMatchObject({ session: 'test-cap', status: 'captured', combo: 'ctrl+printscreen' });
    expect(done?.topic).toBe('hotkey');
  });

  it('sesión desconocida → 404', async () => {
    const res = await handleHotkeyCapture(
      post('/api/v1/hotkey-capture/result', { session: 'test-nope', combo: 'a' }),
      ctx('/api/v1/hotkey-capture/result', 'POST'),
    );
    expect(res!.status).toBe(404);
  });
});

describe('GET /api/v1/hotkey-capture/result', () => {
  it('sesión expirada pasa a timeout al consultarla', async () => {
    await handleHotkeyCapture(
      post('/api/v1/hotkey-capture/start', { session: 'test-exp', timeoutMs: 1000 }),
      ctx('/api/v1/hotkey-capture/start', 'POST'),
    );
    // Forcing expiry without waiting: the minimum timeout is 1000 ms; the sweep
    // uses Date.now, so querying after the real minimum suffices.
    await new Promise((r) => setTimeout(r, 1100));
    const getUrl = new URL('http://localhost:3001/api/v1/hotkey-capture/result?session=test-exp');
    const res = await handleHotkeyCapture(
      new Request(getUrl),
      { url: getUrl, method: 'GET', path: '/api/v1/hotkey-capture/result', db: {} as any, services },
    );
    const body = await res!.json();
    expect(body.status).toBe('timeout');
  });
});
