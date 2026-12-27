/**
 * keypad-protocol.test.ts — helper↔daemon NDJSON protocol and manager.
 *
 * - parseHelperLine: the 5 helper→daemon messages byte-for-byte per contract,
 *   errors and forward-compat ignores.
 * - daemon→helper command builders byte-for-byte.
 * - matchLogicalDevice / logicalIdForHelper / resolveKeyTarget (fake db).
 * - Manager: register+grab, re-grab on reappearance, canonical key→press,
 *   learn with timeout, safe mode with no grab.
 */
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import {
  parseHelperLine,
  cmdList,
  cmdGrab,
  cmdRelease,
  cmdPing,
  matchLogicalDevice,
  logicalIdForHelper,
  resolveKeyTarget,
  createKeypadManagerForTests,
  KEYPAD_LEARN_TIMEOUT_MS,
  type HelperDeviceInfo,
  type DbLike,
} from '../input/keypad-manager';

const hdev = (patch?: Partial<HelperDeviceInfo>): HelperDeviceInfo => ({
  id: '4660:22136:abc123', vid: 4660, pid: 22136, serial: 'SN1',
  name: 'USB HID Keyboard', path: '/dev/hidraw0', transport: 'usb',
  usages: [1, 6], isPrimary: false,
  parentName: null, mi: null, hasMouseSibling: false, ...patch,
});

const keypadRow = (patch?: Record<string, unknown>) => ({
  id: 'kp-1', name: 'Numpad', kind: 'keypad', model: null,
  cols: null, rows: null, hw_path: null,
  hw_vid: 4660, hw_pid: 22136, hw_serial: 'SN1',
  capture_mode: 'exclusive', swallow: 1,
  layout_model: 'generic-17', layout_map: null,
  created_at: 0, updated_at: 0, ...patch,
});

function makeFakeDb(opts?: {
  devices?: any[];
  buttons?: any[];
  assignments?: Record<string, string>;
}) {
  const devices: any[] = opts?.devices ?? [keypadRow()];
  const buttons: any[] = opts?.buttons ?? [
    { id: 'btn-12', position: 12, data: { mode: 'seq', actions: [{ type: 'local.toast', parameters: {} }], rules: [] } },
  ];
  return {
    devices,
    listDevices: () => devices,
    getDevice: (id: string) => devices.find((d) => d.id === id) ?? null,
    createDevice: (d: any) => {
      const row = { created_at: 0, updated_at: 0, ...d };
      devices.push(row);
      return row;
    },
    getCurrentProfile: () => ({ id: 'prof1' }),
    getProfiles: () => [{ id: 'prof1' }],
    getPage: (id: string) => (id === 'page1' ? { id: 'page1', profile_id: 'prof1' } : null),
    getPagesByProfile: () => [{ id: 'page1', profile_id: 'prof1', is_folder: 0 }],
    getButtonsByPage: () => buttons,
    getAssignments: () => opts?.assignments ?? { 'kp-1': 'page1' },
    getSetting: (_key: string) => null,
    upsertDeviceSession: () => {},
  } as unknown as DbLike & { devices: any[] };
}

function makeClock() {
  let t = 2_000_000;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => t,
    schedule: (fn: () => void, ms: number): unknown => {
      seq += 1;
      timers.set(seq, { at: t + ms, fn });
      return seq;
    },
    clearScheduled: (h: unknown) => {
      timers.delete(h as number);
    },
    advance: (ms: number) => {
      t += ms;
      const due = [...timers.entries()]
        .filter(([, x]) => x.at <= t)
        .sort((a, b) => a[1].at - b[1].at);
      for (const [k, x] of due) {
        timers.delete(k);
        x.fn();
      }
    },
  };
}

const flush = () => Bun.sleep(10);

describe('parseHelperLine (contrato al byte)', () => {
  it('hello', () => {
    const r = parseHelperLine('{"t":"hello","helper":"bundeck-input","version":"0.1.0","caps":{"grab":true,"attr":"per-device","block":true}}');
    expect(r.error).toBeUndefined();
    expect(r.msg).toEqual({
      t: 'hello',
      hello: { helper: 'bundeck-input', version: '0.1.0', caps: { grab: true, attr: 'per-device', block: true } },
    });
  });
  it('devices (+ nombre real/MI/sibling; isPrimary tal cual del helper)', () => {
    const r = parseHelperLine('{"t":"devices","list":[{"id":"vid:pid:x","vid":4660,"pid":22136,"serial":null,"name":"Razer BlackWidow","path":"…","transport":"usb","usages":[],"isPrimary":true,"parentName":"Razer BlackWidow","mi":0,"hasMouseSibling":false}]}');
    expect(r.msg?.t).toBe('devices');
    const list = (r.msg as any).list;
    expect(list[0]).toMatchObject({ id: 'vid:pid:x', vid: 4660, pid: 22136, serial: null, transport: 'usb', name: 'Razer BlackWidow', parentName: 'Razer BlackWidow', mi: 0, hasMouseSibling: false });
    // No auto-marking: the parse forwards the flag as-is (the current helper
    // always sends `false`; an old binary might send `true`).
    expect(list[0].isPrimary).toBe(true);
    const r2 = parseHelperLine('{"t":"devices","list":[{"id":"vid:pid:y","vid":1133,"pid":49762,"name":"G203 LIGHTSYNC"}]}');
    expect((r2.msg as any).list[0]).toMatchObject({ serial: null, parentName: null, mi: null, hasMouseSibling: false, isPrimary: false });
  });
  it('key', () => {
    const r = parseHelperLine('{"t":"key","dev":"<id>","vid":0,"pid":0,"usage":89,"code":"Numpad1","down":true,"ts":123456}');
    expect(r.msg).toMatchObject({ t: 'key', dev: '<id>', usage: 89, code: 'Numpad1', down: true, ts: 123456 });
  });
  it('key sin código deriva del usage', () => {
    const r = parseHelperLine('{"t":"key","dev":"d","usage":89,"down":false}');
    expect((r.msg as any).code).toBe('Numpad1');
  });
  it('grab-result y perm', () => {
    expect(parseHelperLine('{"t":"grab-result","dev":"<id>","ok":true}').msg).toEqual({ t: 'grab-result', dev: '<id>', ok: true });
    expect(parseHelperLine('{"t":"perm","area":"input-monitoring","status":"granted","hint":"…"}').msg)
      .toEqual({ t: 'perm', area: 'input-monitoring', status: 'granted', hint: '…' });
    expect((parseHelperLine('{"t":"perm","area":"hook","status":"raro"}').msg as any).status).toBe('unknown');
  });
  it('errores e ignorados', () => {
    expect(parseHelperLine('no-json').error).toBeDefined();
    expect(parseHelperLine('{"t":"devices"}').error).toBeDefined();
    expect(parseHelperLine('{"t":"key","dev":"d","usage":-3}').error).toBeDefined();
    expect(parseHelperLine('{"t":"futuro","x":1}').ignored).toBe(true);
  });
});

describe('daemon→helper (contrato al byte)', () => {
  it('comandos exactos', () => {
    expect(JSON.stringify(cmdList())).toBe('{"c":"list"}');
    expect(JSON.stringify(cmdGrab('d1', true))).toBe('{"c":"grab","dev":"d1","swallow":true}');
    expect(JSON.stringify(cmdRelease('d1'))).toBe('{"c":"release","dev":"d1"}');
    expect(JSON.stringify(cmdPing())).toBe('{"c":"ping"}');
  });
});

describe('matching y resolución', () => {
  it('logicalIdForHelper estable y saneado', () => {
    expect(logicalIdForHelper('4660:22136:abc')).toBe('keypad-4660-22136-abc');
    expect(logicalIdForHelper('4660:22136:abc')).toBe(logicalIdForHelper('4660:22136:abc'));
  });
  it('match: serie exacta > vid+pid > path', () => {
    const rows = [
      keypadRow({ id: 'exact', hw_vid: 1, hw_pid: 2, hw_serial: 'S', hw_path: null }),
      keypadRow({ id: 'loose', hw_vid: 1, hw_pid: 2, hw_serial: null, hw_path: null }),
      keypadRow({ id: 'bypath', hw_vid: 9, hw_pid: 9, hw_serial: null, hw_path: 'p1' }),
      { id: 'deck', kind: 'deck' },
    ];
    expect(matchLogicalDevice(rows, hdev({ vid: 1, pid: 2, serial: 'S' }))?.id).toBe('exact');
    expect(matchLogicalDevice(rows, hdev({ vid: 1, pid: 2, serial: null }))?.id).toBe('loose');
    expect(matchLogicalDevice(rows, hdev({ vid: 9, pid: 9, serial: 'ZZ', path: 'p1' }))?.id).toBe('bypath');
    expect(matchLogicalDevice(rows, hdev({ vid: 7, pid: 7, serial: 'ZZ' }))).toBeNull();
  });
  it('match: ids como TEXT (respaldo antiguo) matchean igual que números', () => {
    const rows = [
      keypadRow({ id: 'str', hw_vid: '5426', hw_pid: '590', hw_serial: null, hw_path: null }),
      keypadRow({ id: 'strserial', hw_vid: '1', hw_pid: '2', hw_serial: 'S', hw_path: null }),
    ];
    // Without numeric normalization these rows never matched: no grab and
    // silently dead recording (an orphan in practice).
    expect(matchLogicalDevice(rows, hdev({ vid: 5426, pid: 590, serial: null }))?.id).toBe('str');
    expect(matchLogicalDevice(rows, hdev({ vid: 1, pid: 2, serial: 'S' }))?.id).toBe('strserial');
    expect(matchLogicalDevice(rows, hdev({ vid: 1, pid: 3, serial: null }))).toBeNull();
  });
  it('resolveKeyTarget: usage→posición→botón (defecto 17 teclas)', () => {
    const db = makeFakeDb();
    const r = resolveKeyTarget(db, hdev(), 89, 'Numpad1');
    expect(r.reason).toBeUndefined();
    expect(r.target?.position).toBe(12);
    expect(r.target?.button.id).toBe('btn-12');
    expect(r.target?.logical.id).toBe('kp-1');
    expect(r.target?.pageId).toBe('page1');
  });
  it('resolveKeyTarget: auto-aprovisiona la fila si no hay match', () => {
    const db = makeFakeDb({ devices: [] });
    const r = resolveKeyTarget(db, hdev(), 89, 'Numpad1');
    expect(r.reason).toBeUndefined();
    expect(r.target?.logical.kind).toBe('keypad');
    expect((db as any).devices).toHaveLength(1);
  });
  it('resolveKeyTarget: usage sin tecla o posición vacía → reason', () => {
    const db = makeFakeDb();
    expect(resolveKeyTarget(db, hdev(), 4, 'a').reason).toMatch(/sin tecla/);
    const db2 = makeFakeDb({ buttons: [] });
    expect(resolveKeyTarget(db2, hdev(), 89, 'Numpad1').reason).toMatch(/vacía/);
  });
});

describe('manager: grab, press y learn', () => {
  const OLD_ENV = { ...process.env };
  beforeEach(() => {
    delete process.env.E2E_NO_SIDE_EFFECTS;
    delete process.env.BUNDECK_E2E_SAFE;
  });
  afterEach(() => {
    process.env.E2E_NO_SIDE_EFFECTS = OLD_ENV.E2E_NO_SIDE_EFFECTS;
    process.env.BUNDECK_E2E_SAFE = OLD_ENV.BUNDECK_E2E_SAFE;
    if (OLD_ENV.E2E_NO_SIDE_EFFECTS === undefined) delete process.env.E2E_NO_SIDE_EFFECTS;
    if (OLD_ENV.BUNDECK_E2E_SAFE === undefined) delete process.env.BUNDECK_E2E_SAFE;
  });

  function makeManager(opts?: { devices?: any[]; buttons?: any[]; assignments?: Record<string, string> }) {
    const db = makeFakeDb(opts);
    const clock = makeClock();
    const events: Array<{ event: string; payload: any; topic?: string }> = [];
    const posts: Array<{ buttonId: string; pressType: string; context: any }> = [];
    const writes: string[] = [];
    const fakeProc = {
      stdin: { write: (s: string) => { writes.push(s); } },
      stdout: { getReader: () => ({ read: async () => ({ done: true as const, value: undefined }), releaseLock: () => {} }) },
      exited: new Promise(() => {}) as Promise<void>,
      kill: () => {},
    };
    const mgr = createKeypadManagerForTests({
      db: () => db,
      broadcast: (event, payload, topic) => {
        events.push({ event, payload, topic });
      },
      poster: async (buttonId, pressType, context) => {
        posts.push({ buttonId, pressType, context });
        return { success: true };
      },
      now: clock.now,
      schedule: clock.schedule,
      clearScheduled: clock.clearScheduled,
      spawnFn: () => fakeProc,
      binaryPath: '/fake/bundeck-input',
    });
    return { mgr, db, clock, events, posts, writes };
  }

  it('devices → grab al aparecer (re-grab solo si cambia)', () => {
    const { mgr, writes, events } = makeManager();
    mgr.start();
    mgr.ingestLine(JSON.stringify({ t: 'devices', list: [hdev()] }));
    const grabs = writes.filter((w) => w.includes('"grab"'));
    expect(grabs).toHaveLength(1);
    expect(grabs[0]).toContain('"swallow":true');
    expect(events.some((e) => e.event === 'input.devices')).toBe(true);
    mgr.stop();
  });

  it('dispositivo desconocido NO se toca (sin grab): hay que adoptarlo primero', () => {
    const { mgr, writes } = makeManager({ devices: [] });
    mgr.ingestLine(JSON.stringify({ t: 'devices', list: [hdev()] }));
    expect(writes.filter((w) => w.includes('"grab"'))).toHaveLength(0);
    mgr.stop();
  });

  it('isPrimary se reenvía tal cual del helper (sin auto-marcado)', async () => {
    // The current helper always sends `false`; an old binary might send
    // `true`: the daemon forwards it without recomputing (no setting nor endpoint).
    const { mgr, events } = makeManager({ devices: [] });
    mgr.ingestLine(JSON.stringify({
      t: 'devices',
      list: [hdev({ id: 'a', isPrimary: true }), hdev({ id: 'b' })],
    }));
    const seen = (mgr as any).getDetectedKeyboards();
    expect(seen).toHaveLength(2);
    expect(seen.find((d: any) => d.id === 'a')!.isPrimary).toBe(true);
    expect(seen.find((d: any) => d.id === 'b')!.isPrimary).toBe(false);
    // `input.key` propagates `primary` from the helper as-is.
    mgr.ingestLine(JSON.stringify({ t: 'key', dev: 'a', usage: 89, code: 'Numpad1', down: true, ts: 1 }));
    await flush();
    const keys = events.filter((e) => e.event === 'input.key');
    expect(keys).toHaveLength(1);
    expect(keys[0].payload).toMatchObject({ dev: 'a', primary: true });
    mgr.stop();
  });

  it('learn agarra el objetivo (y hotkey lo rechaza con error claro)', async () => {
    const { mgr, writes } = makeManager();
    mgr.start();
    mgr.ingestLine(JSON.stringify({ t: 'devices', list: [hdev()] }));
    writes.length = 0;
    const { sessionId } = (mgr as any).startLearn('kp-1');
    expect(typeof sessionId).toBe('string');
    const grabs = writes.filter((w) => w.includes('"grab"'));
    expect(grabs).toHaveLength(1);
    expect(grabs[0]).toContain(hdev().id);
    mgr.stop();

    const hot = makeManager({ devices: [keypadRow({ capture_mode: 'hotkey' })] });
    expect(() => (hot.mgr as any).startLearn('kp-1')).toThrow(/hotkey/i);
    hot.mgr.stop();
  });

  it('input.key marca unassigned solo si la tecla no mapea (down)', async () => {
    const { mgr, events } = makeManager();
    mgr.ingestLine(JSON.stringify({ t: 'devices', list: [hdev()] }));
    mgr.ingestLine(JSON.stringify({ t: 'key', dev: hdev().id, usage: 4, code: 'a', down: true, ts: 1 }));
    await flush();
    mgr.ingestLine(JSON.stringify({ t: 'key', dev: hdev().id, usage: 89, code: 'Numpad1', down: true, ts: 2 }));
    await flush();
    const keys = events.filter((e) => e.event === 'input.key' && (e.payload as any).down);
    expect(keys).toHaveLength(2);
    expect(keys[0].payload).toMatchObject({ usage: 4, unassigned: true });
    expect(keys[1].payload).toMatchObject({ usage: 89, unassigned: false });
    mgr.stop();
  });

  it('hotkey no pide grab; primario desconocido sin fila tampoco', () => {
    const db = makeFakeDb({ devices: [keypadRow({ capture_mode: 'hotkey' })] });
    const clock = makeClock();
    const writes: string[] = [];
    const fakeProc = {
      stdin: { write: (s: string) => { writes.push(s); } },
      stdout: { getReader: () => ({ read: async () => ({ done: true as const, value: undefined }), releaseLock: () => {} }) },
      exited: new Promise(() => {}) as Promise<void>,
      kill: () => {},
    };
    const mgr = createKeypadManagerForTests({
      db: () => db as unknown as DbLike,
      broadcast: () => {},
      poster: async () => ({}),
      now: clock.now, schedule: clock.schedule, clearScheduled: clock.clearScheduled,
      spawnFn: () => fakeProc, binaryPath: '/fake/bundeck-input',
    });
    mgr.start();
    mgr.ingestLine(JSON.stringify({ t: 'devices', list: [hdev()] }));
    expect(writes.filter((w) => w.includes('"grab"'))).toHaveLength(0);
    mgr.stop();
  });

  it('modo seguro: no se envía grab', () => {
    process.env.E2E_NO_SIDE_EFFECTS = '1';
    const { mgr, writes } = makeManager();
    mgr.start();
    mgr.ingestLine(JSON.stringify({ t: 'devices', list: [hdev()] }));
    expect(writes.filter((w) => w.includes('"grab"'))).toHaveLength(0);
    expect(mgr.statusView().safeMode).toBe(true);
    mgr.stop();
  });

  it('sin binario: degradado con estado claro', () => {
    const mgr = createKeypadManagerForTests({
      db: () => makeFakeDb(),
      broadcast: () => {},
      poster: async () => ({}),
      binaryPath: null,
    });
    mgr.start();
    const s = mgr.statusView();
    expect(s.helper.alive).toBe(false);
    expect(s.helper.reason).toBe('missing-binary');
    mgr.stop();
  });

  it('input.key lleva la identidad del aparato (el wizard la usa si su lista está rancia)', async () => {
    const { mgr, events } = makeManager();
    mgr.ingestLine(JSON.stringify({ t: 'devices', list: [hdev()] }));
    mgr.ingestLine(JSON.stringify({ t: 'key', dev: hdev().id, vid: 4660, pid: 22136, usage: 89, code: 'Numpad1', down: true, ts: 1 }));
    await flush();
    const keys = events.filter((e) => e.event === 'input.key');
    expect(keys).toHaveLength(1);
    expect(keys[0].payload).toMatchObject({ dev: hdev().id, vid: 4660, pid: 22136, serial: 'SN1' });
    mgr.stop();
  });

  it('key down/up → input.key + press canónico con deviceId del keypad', async () => {
    const { mgr, posts, events } = makeManager();
    mgr.ingestLine(JSON.stringify({ t: 'devices', list: [hdev()] }));
    mgr.ingestLine(JSON.stringify({ t: 'key', dev: hdev().id, vid: 4660, pid: 22136, usage: 89, code: 'Numpad1', down: true, ts: 1 }));
    await flush();
    mgr.ingestLine(JSON.stringify({ t: 'key', dev: hdev().id, vid: 4660, pid: 22136, usage: 89, code: 'Numpad1', down: false, ts: 2 }));
    await flush();
    const keys = events.filter((e) => e.event === 'input.key');
    expect(keys).toHaveLength(2);
    expect(keys[0].payload).toMatchObject({ dev: hdev().id, usage: 89, code: 'Numpad1', down: true });
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ buttonId: 'btn-12', pressType: 'short' });
    expect(posts[0].context).toMatchObject({ deviceId: 'kp-1', source: 'keypad', position: 12 });
    mgr.stop();
  });

  it('long tras el umbral (Numpad1 → posición 12 del mapa por defecto)', async () => {
    const { mgr, posts, clock } = makeManager({
      buttons: [
        {
          id: 'btn-12', position: 12,
          data: {
            mode: 'seq',
            actions: [{ type: 'local.toast', parameters: {} }],
            pressActions: { long: [{ type: 'local.toast', parameters: {} }] },
            rules: [],
          },
        },
      ],
    });
    mgr.ingestLine(JSON.stringify({ t: 'devices', list: [hdev()] }));
    mgr.ingestLine(JSON.stringify({ t: 'key', dev: hdev().id, usage: 89, code: 'Numpad1', down: true, ts: 1 }));
    await flush();
    clock.advance(500);
    await flush();
    expect(posts.map((p) => p.pressType)).toEqual(['long']);
    mgr.stop();
  });

  it('learn: emite input.learn y caduca a los 30s', async () => {
    const { mgr, events, clock } = makeManager();
    const { sessionId } = (mgr as any).startLearn('kp-1');
    expect(typeof sessionId).toBe('string');
    mgr.ingestLine(JSON.stringify({ t: 'key', dev: hdev().id, usage: 89, code: 'Numpad1', down: true, ts: 1 }));
    await flush();
    const learned = events.filter((e) => e.event === 'input.learn' && !(e.payload as any).stopped);
    expect(learned).toHaveLength(1);
    expect(learned[0].payload).toMatchObject({ session: sessionId, usage: 89, code: 'Numpad1', dev: 'kp-1' });
    expect(KEYPAD_LEARN_TIMEOUT_MS).toBe(30_000);
    clock.advance(30_000);
    await flush();
    expect((mgr as any).statusView().learning.active).toBe(false);
    const stopped = events.filter((e) => e.event === 'input.learn' && (e.payload as any).stopped);
    expect(stopped.length).toBeGreaterThanOrEqual(1);
    mgr.stop();
  });

  it('startLearn exige keypad existente', () => {
    const { mgr } = makeManager({ devices: [] });
    expect(() => (mgr as any).startLearn('nope')).toThrow(/no encontrado/i);
    expect(() => (mgr as any).startLearn('')).toThrow(/requerido/i);
    mgr.stop();
  });

  it('startLearn en fila huérfana (sin hw) falla rápido en vez de grabar muda', () => {
    // The 00e160d6… BlackWidow row ended up with null hw_*: learn/start
    // returned ok but sent no grab at all (silent step 3).
    const orphan = keypadRow({ id: 'kp-huerfana', hw_vid: null, hw_pid: null, hw_serial: null, hw_path: null });
    const { mgr, writes } = makeManager({ devices: [orphan] });
    mgr.ingestLine(JSON.stringify({ t: 'devices', list: [hdev()] }));
    writes.length = 0;
    expect(() => (mgr as any).startLearn('kp-huerfana')).toThrow(/sin vínculo/i);
    expect(writes.filter((w) => w.includes('"grab"'))).toHaveLength(0);
    mgr.stop();
  });

  it('learn agarra TODAS las interfaces del aparato (MI_00/MI_01/…)', () => {
    // With only the first one, keys from the other interfaces are lost
    // in the helper (an ungrabbed Raw → hook with no emission).
    const { mgr, writes } = makeManager();
    mgr.start();
    const mi0 = hdev({ id: 'razer-mi0', path: '/dev/mi0' });
    const mi1 = hdev({ id: 'razer-mi1', path: '/dev/mi1' });
    mgr.ingestLine(JSON.stringify({ t: 'devices', list: [mi0, mi1] }));
    writes.length = 0;
    (mgr as any).startLearn('kp-1');
    const grabs = writes.filter((w) => w.includes('"grab"'));
    expect(grabs).toHaveLength(2);
    expect(grabs.some((g) => g.includes('razer-mi0'))).toBe(true);
    expect(grabs.some((g) => g.includes('razer-mi1'))).toBe(true);
    mgr.stop();
  });

  it('usage completo del helper (0x070059) se normaliza a id en key/learn/press', async () => {
    // The real helper sends 458841, not 89: without normalization, the wizard
    // bound "0x70059" (the PUT rejected it) and injection did not resolve.
    const { mgr, events, posts } = makeManager();
    const { sessionId } = (mgr as any).startLearn('kp-1');
    mgr.ingestLine(JSON.stringify({ t: 'key', dev: hdev().id, usage: 458841, code: 'Numpad1', down: true, ts: 1 }));
    await flush();
    const keys = events.filter((e) => e.event === 'input.key');
    expect(keys).toHaveLength(1);
    expect(keys[0].payload).toMatchObject({ usage: 89, code: 'Numpad1', down: true, unassigned: false });
    const learned = events.filter((e) => e.event === 'input.learn' && !(e.payload as any).stopped);
    expect(learned).toHaveLength(1);
    expect(learned[0].payload).toMatchObject({ session: sessionId, usage: 89, code: 'Numpad1', dev: 'kp-1' });
    mgr.ingestLine(JSON.stringify({ t: 'key', dev: hdev().id, usage: 458841, code: 'Numpad1', down: false, ts: 2 }));
    await flush();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ buttonId: 'btn-12', pressType: 'short' });
    expect(posts[0].context).toMatchObject({ usage: 89, code: 'Numpad1', position: 12 });
    mgr.stop();
  });

  it('usagesForGrab cura mapas viejos con usages completos (cualquier caja)', async () => {
    const mod = await import('../input/keypad-manager');
    expect(mod.usagesForGrab({ layout_map: { '0x70059': 0, F13: 7 } } as any)).toEqual([89, 104]);
    expect(mod.usagesForGrab({ layout_map: { '458841': 0 } } as any)).toEqual([89]);
    expect(mod.usagesForGrab({ layout_map: { '0x59': 0, '0X5A': 1, '0x5B': 2 } } as any)).toEqual([89, 90, 91]);
    expect(mod.usagesForGrab({ layout_map: {} } as any)).toEqual([]);
  });

  it('perm se guarda y difunde', () => {
    const { mgr, events } = makeManager();
    mgr.ingestLine(JSON.stringify({ t: 'perm', area: 'input-monitoring', status: 'denied', hint: 'hola' }));
    expect(mgr.statusView().permissions['input-monitoring']).toEqual({ status: 'denied', hint: 'hola' });
    expect(events.some((e) => e.event === 'input.perm')).toBe(true);
    mgr.stop();
  });
});

describe('manager: modo detección (paso 1 del wizard)', () => {
  const OLD_ENV = { ...process.env };
  beforeEach(() => {
    delete process.env.E2E_NO_SIDE_EFFECTS;
    delete process.env.BUNDECK_E2E_SAFE;
  });
  afterEach(() => {
    process.env.E2E_NO_SIDE_EFFECTS = OLD_ENV.E2E_NO_SIDE_EFFECTS;
    process.env.BUNDECK_E2E_SAFE = OLD_ENV.BUNDECK_E2E_SAFE;
    if (OLD_ENV.E2E_NO_SIDE_EFFECTS === undefined) delete process.env.E2E_NO_SIDE_EFFECTS;
    if (OLD_ENV.BUNDECK_E2E_SAFE === undefined) delete process.env.BUNDECK_E2E_SAFE;
  });

  function makeManagerDetect(opts?: { devices?: any[] }) {
    const db = makeFakeDb(opts);
    const clock = makeClock();
    const events: Array<{ event: string; payload: any; topic?: string }> = [];
    const writes: string[] = [];
    const fakeProc = {
      stdin: { write: (s: string) => { writes.push(s); } },
      stdout: { getReader: () => ({ read: async () => ({ done: true as const, value: undefined }), releaseLock: () => {} }) },
      exited: new Promise(() => {}) as Promise<void>,
      kill: () => {},
    };
    const mgr = createKeypadManagerForTests({
      db: () => db,
      broadcast: (event, payload, topic) => {
        events.push({ event, payload, topic });
      },
      poster: async () => ({}),
      now: clock.now,
      schedule: clock.schedule,
      clearScheduled: clock.clearScheduled,
      spawnFn: () => fakeProc,
      binaryPath: '/fake/bundeck-input',
    });
    return { mgr, db, clock, events, writes };
  }

  const grabsOf = (writes: string[]) =>
    writes.filter((w) => w.includes('"grab"')).map((w) => JSON.parse(w));
  const releasesOf = (writes: string[]) =>
    writes.filter((w) => w.includes('"release"')).map((w) => JSON.parse(w));

  it('startDetect monitor-grabea no-primarios sin vincular (swallow=false, sin tragar)', () => {
    // With no linked rows: two externals + the helper's flag (no
    // auto-marking in the current helper, but an old binary may carry it).
    const ext1 = hdev({ id: 'ext:1', serial: 'A' });
    const ext2 = hdev({ id: 'ext:2', serial: 'B' });
    const prim = hdev({ id: 'prim:1', serial: 'P', isPrimary: true });
    const { mgr, writes, events } = makeManagerDetect({ devices: [] });
    mgr.start();
    mgr.ingestLine(JSON.stringify({ t: 'devices', list: [ext1, ext2, prim] }));
    writes.length = 0;
    const { sessionId } = (mgr as any).startDetect();
    expect(typeof sessionId).toBe('string');
    const grabs = grabsOf(writes);
    expect(grabs).toHaveLength(2);
    for (const g of grabs) {
      expect(g.swallow).toBe(false); // harmless: it never swallows on any OS
      expect(g.usages).toEqual([]); // empty allowlist: listen only
    }
    expect(grabs.map((g) => g.dev).sort()).toEqual(['ext:1', 'ext:2']);
    expect(events.some((e) => e.event === 'input.detect' && (e.payload as any).active)).toBe(true);
    mgr.stop();
  });

  it('no toca primarios ni ya vinculados', () => {
    const ext = hdev({ id: 'ext:1', serial: 'B2' });
    const linked = hdev(); // vid/pid/serial of the keypadRow() row
    const prim = hdev({ id: 'prim:1', serial: 'P', isPrimary: true });
    const { mgr, writes } = makeManagerDetect(); // devices: [keypadRow()] linked to `linked`
    mgr.start(); // devices: [keypadRow()] linked to `linked`
    mgr.ingestLine(JSON.stringify({ t: 'devices', list: [linked, ext, prim] }));
    writes.length = 0; // (the linked one already requested its real grab on appearing)
    ;(mgr as any).startDetect();
    const grabs = grabsOf(writes);
    expect(grabs).toHaveLength(1);
    expect(grabs[0]).toMatchObject({ dev: 'ext:1', swallow: false, usages: [] });
    mgr.stop();
  });

  it('los recién llegados durante detect también se monitor-grabean', () => {
    const { mgr, writes } = makeManagerDetect({ devices: [] });
    mgr.start();
    mgr.ingestLine(JSON.stringify({ t: 'devices', list: [hdev({ id: 'ext:1', serial: 'A' })] }));
    ;(mgr as any).startDetect();
    const before = grabsOf(writes).length;
    expect(before).toBe(1);
    mgr.ingestLine(JSON.stringify({
      t: 'devices',
      list: [hdev({ id: 'ext:1', serial: 'A' }), hdev({ id: 'ext:2', serial: 'B' })],
    }));
    const grabs = grabsOf(writes);
    expect(grabs).toHaveLength(2);
    expect(grabs[1]).toMatchObject({ dev: 'ext:2', swallow: false, usages: [] });
    mgr.stop();
  });

  it('stopDetect suelta los monitor-grabs; el adoptado conserva su grab real', () => {
    const { mgr, db, writes } = makeManagerDetect({ devices: [] });
    mgr.start();
    const ext = hdev({ id: 'ext:1', serial: 'A' });
    mgr.ingestLine(JSON.stringify({ t: 'devices', list: [ext] }));
    ;(mgr as any).startDetect();
    expect(grabsOf(writes)).toHaveLength(1);
    // Adoption: the linked row is created (as the wizard does in step 2).
    (db as any).devices.push(keypadRow({ id: 'kp-new', hw_serial: 'A' }));
    const { stopped } = (mgr as any).stopDetect();
    expect(stopped).toBe(true);
    // The adopted one is NOT released (learn/devices-PUT re-emitted its real grab).
    expect(releasesOf(writes)).toHaveLength(0);
    expect((mgr as any).statusView().detect.active).toBe(false);
    mgr.stop();
  });

  it('stopDetect suelta lo que siga sin vincular', () => {
    const { mgr, writes } = makeManagerDetect({ devices: [] });
    mgr.start();
    mgr.ingestLine(JSON.stringify({ t: 'devices', list: [hdev({ id: 'ext:1', serial: 'A' })] }));
    ;(mgr as any).startDetect();
    ;(mgr as any).stopDetect();
    const rel = releasesOf(writes);
    expect(rel).toHaveLength(1);
    expect(rel[0]).toMatchObject({ dev: 'ext:1' });
    mgr.stop();
  });

  it('caduca a los 60s y learn sigue intacto', async () => {
    const { KEYPAD_DETECT_TIMEOUT_MS } = await import('../input/keypad-manager');
    expect(KEYPAD_DETECT_TIMEOUT_MS).toBe(60_000);
    const { mgr, clock, events } = makeManagerDetect({ devices: [] });
    mgr.start();
    ;(mgr as any).startDetect();
    expect((mgr as any).statusView().detect.active).toBe(true);
    clock.advance(60_000);
    expect((mgr as any).statusView().detect.active).toBe(false);
    expect(events.some((e) => e.event === 'input.detect' && (e.payload as any).stopped)).toBe(true);
    mgr.stop();
  });

  it('modo seguro: sesión activa pero sin ningún grab', () => {
    process.env.E2E_NO_SIDE_EFFECTS = '1';
    const { mgr, writes } = makeManagerDetect({ devices: [] });
    mgr.start();
    mgr.ingestLine(JSON.stringify({ t: 'devices', list: [hdev({ id: 'ext:1', serial: 'A' })] }));
    const { sessionId } = (mgr as any).startDetect();
    expect(typeof sessionId).toBe('string');
    expect(grabsOf(writes)).toHaveLength(0);
    expect((mgr as any).statusView().detect.active).toBe(true);
    mgr.stop();
  });
});

describe('manager: learn suprime acciones (wizard en grabación)', () => {
  const OLD_ENV = { ...process.env };
  beforeEach(() => {
    delete process.env.E2E_NO_SIDE_EFFECTS;
    delete process.env.BUNDECK_E2E_SAFE;
  });
  afterEach(() => {
    process.env.E2E_NO_SIDE_EFFECTS = OLD_ENV.E2E_NO_SIDE_EFFECTS;
    process.env.BUNDECK_E2E_SAFE = OLD_ENV.BUNDECK_E2E_SAFE;
    if (OLD_ENV.E2E_NO_SIDE_EFFECTS === undefined) delete process.env.E2E_NO_SIDE_EFFECTS;
    if (OLD_ENV.BUNDECK_E2E_SAFE === undefined) delete process.env.BUNDECK_E2E_SAFE;
  });

  function makeManagerLearn() {
    const db = makeFakeDb();
    const clock = makeClock();
    const events: Array<{ event: string; payload: any; topic?: string }> = [];
    const posts: Array<{ buttonId: string; pressType: string; context: any }> = [];
    const writes: string[] = [];
    const fakeProc = {
      stdin: { write: (s: string) => { writes.push(s); } },
      stdout: { getReader: () => ({ read: async () => ({ done: true as const, value: undefined }), releaseLock: () => {} }) },
      exited: new Promise(() => {}) as Promise<void>,
      kill: () => {},
    };
    const mgr = createKeypadManagerForTests({
      db: () => db,
      broadcast: (event, payload, topic) => {
        events.push({ event, payload, topic });
      },
      poster: async (buttonId, pressType, context) => {
        posts.push({ buttonId, pressType, context });
        return { success: true };
      },
      now: clock.now,
      schedule: clock.schedule,
      clearScheduled: clock.clearScheduled,
      spawnFn: () => fakeProc,
      binaryPath: '/fake/bundeck-input',
    });
    return { mgr, db, clock, events, posts, writes };
  }

  it('learn traga todo (swallow-all sin allowlist) y al cerrar restaura el grab', () => {
    const { mgr, writes } = makeManagerLearn();
    mgr.start();
    mgr.ingestLine(JSON.stringify({ t: 'devices', list: [hdev()] }));
    writes.length = 0;
    (mgr as any).startLearn('kp-1');
    const grabs = writes.filter((w) => w.includes('"grab"')).map((w) => JSON.parse(w));
    expect(grabs).toHaveLength(1);
    // Swallow-all: no `usages` (missing = swallow everything with swallow=true).
    expect(grabs[0]).toMatchObject({ dev: hdev().id, swallow: true });
    expect('usages' in grabs[0]).toBe(false);
    writes.length = 0;
    (mgr as any).stopLearn();
    const restored = writes.filter((w) => w.includes('"grab"')).map((w) => JSON.parse(w));
    expect(restored).toHaveLength(1);
    // Normal grab restored: the layout allowlist (here [] = empty map).
    expect(restored[0]).toMatchObject({ dev: hdev().id, swallow: true, usages: [] });
    mgr.stop();
  });

  it('teclas del aparato en learn bindean (input.learn) pero NO lanzan acciones', async () => {
    const { mgr, events, posts } = makeManagerLearn();
    mgr.ingestLine(JSON.stringify({ t: 'devices', list: [hdev()] }));
    (mgr as any).startLearn('kp-1');
    mgr.ingestLine(JSON.stringify({ t: 'key', dev: hdev().id, usage: 89, code: 'Numpad1', down: true, ts: 1 }));
    await flush();
    mgr.ingestLine(JSON.stringify({ t: 'key', dev: hdev().id, usage: 89, code: 'Numpad1', down: false, ts: 2 }));
    await flush();
    // Keeps emitting to bind…
    expect(events.filter((e) => e.event === 'input.learn' && !(e.payload as any).stopped)).toHaveLength(2);
    expect(events.filter((e) => e.event === 'input.key')).toHaveLength(2);
    // …but does not inject: 0 presses (neither touch nor tracker).
    expect(posts).toHaveLength(0);
    mgr.stop();
  });

  it('al cerrar el learn las teclas vuelven a lanzar acciones', async () => {
    const { mgr, posts } = makeManagerLearn();
    mgr.ingestLine(JSON.stringify({ t: 'devices', list: [hdev()] }));
    (mgr as any).startLearn('kp-1');
    (mgr as any).stopLearn();
    mgr.ingestLine(JSON.stringify({ t: 'key', dev: hdev().id, usage: 89, code: 'Numpad1', down: true, ts: 1 }));
    await flush();
    mgr.ingestLine(JSON.stringify({ t: 'key', dev: hdev().id, usage: 89, code: 'Numpad1', down: false, ts: 2 }));
    await flush();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ buttonId: 'btn-12', pressType: 'short' });
    mgr.stop();
  });

  it('otro aparato durante el learn sigue lanzando acciones', async () => {
    const other = hdev({ id: 'otro:1', serial: 'OTRO' });
    const db = makeFakeDb({
      devices: [
        keypadRow(),
        keypadRow({ id: 'kp-2', hw_serial: 'OTRO', layout_model: 'generic-17', layout_map: null }),
      ],
      assignments: { 'kp-1': 'page1', 'kp-2': 'page1' },
    });
    const clock = makeClock();
    const posts: Array<{ buttonId: string; pressType: string; context: any }> = [];
    const writes: string[] = [];
    const fakeProc = {
      stdin: { write: (s: string) => { writes.push(s); } },
      stdout: { getReader: () => ({ read: async () => ({ done: true as const, value: undefined }), releaseLock: () => {} }) },
      exited: new Promise(() => {}) as Promise<void>,
      kill: () => {},
    };
    const mgr = createKeypadManagerForTests({
      db: () => db,
      broadcast: () => {},
      poster: async (buttonId, pressType, context) => {
        posts.push({ buttonId, pressType, context });
        return { success: true };
      },
      now: clock.now,
      schedule: clock.schedule,
      clearScheduled: clock.clearScheduled,
      spawnFn: () => fakeProc,
      binaryPath: '/fake/bundeck-input',
    });
    mgr.ingestLine(JSON.stringify({ t: 'devices', list: [hdev(), other] }));
    (mgr as any).startLearn('kp-1');
    mgr.ingestLine(JSON.stringify({ t: 'key', dev: 'otro:1', usage: 89, code: 'Numpad1', down: true, ts: 1 }));
    await flush();
    mgr.ingestLine(JSON.stringify({ t: 'key', dev: 'otro:1', usage: 89, code: 'Numpad1', down: false, ts: 2 }));
    await flush();
    expect(posts).toHaveLength(1);
    expect(posts[0].context).toMatchObject({ deviceId: 'kp-2' });
    mgr.stop();
  });
});
