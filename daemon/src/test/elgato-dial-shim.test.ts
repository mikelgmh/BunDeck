/**
 * elgato-dial-shim.test.ts — Item 235 (Elgato dial shim phase).
 *
 * Covers, with the existing shim/encoder harnesses (no network, no hardware):
 * - (a) DialAction no longer throws: cw/ccw rotate fires onDialRotate ONCE
 *   per execution with signed ticks, pressed and per-encoder coordinates;
 *   touch/longTouch fires onTouchTap; swipe has no plugin event (no-op).
 * - (b) push pressTypes: one onDialDown/onDialUp pair per resolved gesture
 *   (short immediate, long with a real hold between down and up, double).
 * - (c) Keypad regression + surface guard: keypad actions still run as
 *   keys, an Encoder-only action fired as a key is ignored, and a
 *   Keypad-only action fired as an encoder gesture is ignored.
 * - (d) No encoder configured for the trigger: empty/no-op results with
 *   no visible error (POST /encoders/press, executeEncoderFlow, shim).
 * - Feedback: setFeedback maps title/value onto the visual snapshot;
 *   setFeedbackLayout/setTriggerDescription are bounded ignores.
 * - End-to-end along the merged encoder path: POST /encoders/press and
 *   ActionRunner.executeEncoderFlow reach the plugin handler exactly once
 *   per gesture, plus the raw-transport equivalent events.
 */
import { describe, it, expect, beforeAll, mock } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-elgato-dial-test-'));
process.env.BUNDECK_DATA_DIR = TMP;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase, DatabaseService } from '../db';
import {
  createElgatoShim,
  DialAction,
  SingletonAction,
  signedDialTicks,
  type ShimApi,
} from '../elgato/shim/sdk';
import { createRawHost, installRawGlobals, VirtualElgatoSocket, RAW_HOST_KEY } from '../elgato/shim/raw-transport';
import { analyzeElgatoManifest, convertElgatoManifest } from '../elgato/manifest';
import { handleEncoders } from '../api/encoders';
import { ActionRunner } from '../action-runner';
import type { PluginLoader } from '../plugin-loader';

const PROF = 'dial235-prof';
const PAGE = 'dial235-page';
const ENC = 'dial235-enc0';

let db: DatabaseService;

function fakeApi(calls: any[] = []): ShimApi {
  const store = new Map<string, string>();
  return {
    onAction: (id: string, h: any) => { calls.push(['onAction', id, h]); },
    getSetting: async (k: string) => store.get(k) ?? null,
    setSetting: async (k: string, v: string) => { store.set(k, v); },
    log: () => {},
    emitEvent: (name: string, payload: any) => { calls.push(['emit', name, payload]); },
    setButtonState: (buttonId: string, state: any) => { calls.push(['button-state', buttonId, state]); },
  };
}

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  db = new DatabaseService();
  if (!db.getProfile(PROF)) db.createProfile({ id: PROF, name: 'Dial235', data: {} } as any);
  if (!db.getPage(PAGE)) {
    db.createPage({
      id: PAGE, profile_id: PROF, name: 'Dial235 Page', order_idx: 0, is_folder: 0,
      parent_id: null, grid_cols: 4, grid_rows: 2, data: {},
    } as any);
  }
});

describe('(a) DialAction rotate: signed ticks, pressed, coordinates, once per gesture', () => {
  it('cw/ccw/touch/longTouch payloads; swipe is a bounded no-op', async () => {
    const calls: any[] = [];
    const uuid = 'com.ld.dial.a.knob';
    const shim = createElgatoShim(fakeApi(calls), {
      pluginId: 'com.ld.dial.a',
      actions: [{ shortId: 'knob', uuid, controllers: ['Encoder'] }],
    });
    const seen: any[] = [];
    class Knob extends DialAction {
      override async onDialRotate(ev: any) { seen.push(['rotate', ev.payload]); }
      override async onTouchTap(ev: any) { seen.push(['tap', ev.payload]); }
    }
    (Knob as any).manifestId = uuid;
    shim.streamDeck.actions.registerAction(new Knob());
    expect(shim.wasDialRejected(uuid)).toBe(false);
    expect(calls.some(([k, name]) => k === 'emit' && name === 'elgato.dial-rejected')).toBe(false);

    const cw = await shim.fireKey(uuid, {
      params: {},
      context: { trigger: 'cw', ticks: 3, pressed: false, encoderIndex: 2, encoderId: ENC, pageId: PAGE },
    });
    expect(seen).toHaveLength(1);
    expect(cw.gesture).toBe('dialRotate');
    expect(cw.dialRotateCalled).toBe(true);
    expect(seen[0][0]).toBe('rotate');
    expect(seen[0][1]).toMatchObject({
      ticks: 3, pressed: false, coordinates: { column: 2, row: 0 }, controller: 'Encoder',
    });
    // Encoder context segment, not a phantom button context.
    expect(cw.context).toBe(`ld:com.ld.dial.a:knob:encoder-${ENC}`);

    const ccw = await shim.fireKey(uuid, {
      params: {},
      context: { trigger: 'ccw', ticks: -2, pressed: true, encoderIndex: 0, pageId: PAGE },
    });
    expect(ccw.dialRotateCalled).toBe(true);
    expect(seen).toHaveLength(2);
    expect(seen[1][1]).toMatchObject({ ticks: -2, pressed: true, coordinates: { column: 0, row: 0 } });

    const touch = await shim.fireKey(uuid, {
      params: {},
      context: { trigger: 'touch', ticks: 0, pressed: false, encoderIndex: 1, pageId: PAGE, position: { x: 50, y: 30 } },
    });
    expect(touch.touchTapCalled).toBe(true);
    expect(seen[2][0]).toBe('tap');
    expect(seen[2][1]).toMatchObject({ coordinates: { column: 1, row: 0 }, tapPos: [50, 30], hold: false });

    await shim.fireKey(uuid, {
      params: {},
      context: { trigger: 'longTouch', ticks: 0, pressed: false, encoderIndex: 1, pageId: PAGE, position: { x: 10, y: 90 } },
    });
    expect(seen[3][1]).toMatchObject({ tapPos: [10, 90], hold: true });

    const before = seen.length;
    const swipe = await shim.fireKey(uuid, {
      params: {},
      context: { trigger: 'swipe', ticks: 0, pressed: false, encoderIndex: 1, pageId: PAGE, from: { x: 0, y: 50 }, to: { x: 190, y: 50 } },
    });
    expect(swipe.ok).toBe(true);
    expect(swipe.gesture).toBe('none');
    expect(seen).toHaveLength(before);
  });

  it('action(uuid).onDialRotate style registers the same slot', async () => {
    const uuid = 'com.ld.dial.style.knob';
    const shim = createElgatoShim(fakeApi(), {
      pluginId: 'com.ld.dial.style',
      actions: [{ shortId: 'knob', uuid, controllers: ['Encoder'] }],
    });
    const got: any[] = [];
    shim.action(uuid).onDialRotate((ev: any) => { got.push(ev.payload.ticks); });
    const r = await shim.fireKey(uuid, {
      params: {},
      context: { trigger: 'cw', ticks: 1, pressed: false, encoderIndex: 0 },
    });
    expect(r.dialRotateCalled).toBe(true);
    expect(got).toEqual([1]);
  });

  it('explicit context coordinates win over the encoderIndex emulation', async () => {
    const uuid = 'com.ld.dial.coords.knob';
    const shim = createElgatoShim(fakeApi(), {
      pluginId: 'com.ld.dial.coords',
      actions: [{ shortId: 'knob', uuid, controllers: ['Encoder'] }],
    });
    const payloads: any[] = [];
    shim.action(uuid).onDialRotate((ev: any) => { payloads.push(ev.payload); });
    const r = await shim.fireKey(uuid, {
      params: {},
      context: { trigger: 'cw', ticks: 2, pressed: false, encoderIndex: 2, coordinates: { column: 9, row: 1 } },
    });
    expect(r.dialRotateCalled).toBe(true);
    expect(payloads).toHaveLength(1);
    expect(payloads[0].coordinates).toEqual({ column: 9, row: 1 });
  });

  it('touch without a strip position carries no tapPos key (nothing invented)', async () => {
    const uuid = 'com.ld.dial.tappos.knob';
    const shim = createElgatoShim(fakeApi(), {
      pluginId: 'com.ld.dial.tappos',
      actions: [{ shortId: 'knob', uuid, controllers: ['Encoder'] }],
    });
    const payloads: any[] = [];
    shim.action(uuid).onTouchTap((ev: any) => { payloads.push(ev.payload); });
    const r = await shim.fireKey(uuid, {
      params: {},
      context: { trigger: 'touch', ticks: 0, pressed: false, encoderIndex: 1, pageId: PAGE },
    });
    expect(r.touchTapCalled).toBe(true);
    expect(payloads).toHaveLength(1);
    expect('tapPos' in payloads[0]).toBe(false);
    expect(payloads[0].hold).toBe(false);
  });

  it('explicit ticks:0 is authoritative — no invented tick (M2)', async () => {
    // Function semantics: present finite ticks (incl. 0) win verbatim;
    // the cw/ccw ±1 fallback applies only when ticks is absent/non-finite.
    expect(signedDialTicks({ trigger: 'cw', ticks: 0 })).toBe(0);
    expect(signedDialTicks({ trigger: 'ccw', ticks: 0 })).toBe(0);
    expect(signedDialTicks({ trigger: 'cw', ticks: -3 })).toBe(-3);
    expect(signedDialTicks({ trigger: 'cw' })).toBe(1);
    expect(signedDialTicks({ trigger: 'ccw' })).toBe(-1);
    expect(signedDialTicks({ trigger: 'ccw', ticks: undefined })).toBe(-1);

    // End-to-end: an explicit 0 through fireKey must not invent a ±1 tick
    // for the plugin (the rotate branch stays a no-op for a zero report).
    const uuid = 'com.ld.dial.zero.knob';
    const shim = createElgatoShim(fakeApi(), {
      pluginId: 'com.ld.dial.zero',
      actions: [{ shortId: 'knob', uuid, controllers: ['Encoder'] }],
    });
    const ticksSeen: number[] = [];
    shim.action(uuid).onDialRotate((ev: any) => { ticksSeen.push(ev.payload.ticks); });
    const r = await shim.fireKey(uuid, {
      params: {},
      context: { trigger: 'ccw', ticks: 0, pressed: false, encoderIndex: 0 },
    });
    expect(r.gesture).toBe('none');
    expect(ticksSeen).toEqual([]);
  });
});

describe('(b) push pressTypes: one down/up pair per resolved gesture', () => {
  it('short immediate, long with real hold, double still one pair', async () => {
    const uuid = 'com.ld.dial.b.knob';
    const shim = createElgatoShim(fakeApi(), {
      pluginId: 'com.ld.dial.b',
      actions: [{ shortId: 'knob', uuid, controllers: ['Encoder'] }],
    });
    const order: string[] = [];
    class Knob extends DialAction {
      override async onDialDown() { order.push('down'); }
      override async onDialUp() { order.push('up'); }
    }
    shim.action(uuid).register(new Knob());

    const base = { trigger: 'push', ticks: 0, pressed: false, encoderIndex: 0, pageId: PAGE };
    const short = await shim.fireKey(uuid, { params: {}, context: { ...base, pressType: 'short' } });
    expect(order).toEqual(['down', 'up']);
    expect(short.dialDownCalled).toBe(true);
    expect(short.dialUpCalled).toBe(true);
    expect(short.gesture).toBe('dialPush');

    order.length = 0;
    const t0 = Date.now();
    const long = await shim.fireKey(uuid, { params: {}, context: { ...base, pressType: 'long', holdMs: 40 } });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(35);
    expect(order).toEqual(['down', 'up']);
    expect(long.heldMs).toBeGreaterThanOrEqual(35);

    order.length = 0;
    await shim.fireKey(uuid, { params: {}, context: { ...base, pressType: 'double' } });
    expect(order).toEqual(['down', 'up']);
  });
});

describe('(c) keypad regression + surface guard', () => {
  it('keypad action still fires as a key; encoder-only as key is ignored; keypad-only as encoder is ignored', async () => {
    const keyUuid = 'com.ld.dial.c.tap';
    const knobUuid = 'com.ld.dial.c.knob';
    const shim = createElgatoShim(fakeApi(), {
      pluginId: 'com.ld.dial.c',
      actions: [
        { shortId: 'tap', uuid: keyUuid, controllers: ['Keypad'] },
        { shortId: 'knob', uuid: knobUuid, controllers: ['Encoder'] },
      ],
    });
    const seen: string[] = [];
    class Tap extends SingletonAction {
      override async onKeyDown() { seen.push('key-down'); }
      override async onKeyUp() { seen.push('key-up'); }
    }
    shim.action(keyUuid).register(new Tap());
    class Knob extends DialAction {
      override async onDialRotate() { seen.push('dial-rotate'); }
      override async onKeyDown() { seen.push('knob-key-down'); }
    }
    shim.action(knobUuid).register(new Knob());

    const key = await shim.fireKey(keyUuid, { params: {}, context: { buttonId: 'b1', pressType: 'short' } });
    expect(key.gesture).toBe('key');
    expect(seen).toEqual(['key-down', 'key-up']);

    seen.length = 0;
    const asKey = await shim.fireKey(knobUuid, { params: {}, context: { buttonId: 'b1', pressType: 'short' } });
    expect(asKey.ok).toBe(true);
    expect(asKey.skipped).toBe('encoder-only-action');
    expect(asKey.downCalled).toBe(false);
    expect(seen).toEqual([]);

    const asDial = await shim.fireKey(keyUuid, {
      params: {},
      context: { trigger: 'cw', ticks: 1, pressed: false, encoderIndex: 0 },
    });
    expect(asDial.ok).toBe(true);
    expect(asDial.skipped).toBe('keypad-only-action');
    expect(asDial.dialRotateCalled).toBeFalsy();
    expect(seen).toEqual([]);
  });
});

describe('feedback mapping (strip segment title/value)', () => {
  it('setFeedback maps title/value; layout and trigger description are bounded ignores', async () => {
    const uuid = 'com.ld.dial.fb.knob';
    const shim = createElgatoShim(fakeApi(), {
      pluginId: 'com.ld.dial.fb',
      actions: [{ shortId: 'knob', uuid, controllers: ['Encoder'] }],
    });
    class Knob extends DialAction {
      override async onDialRotate(ev: any) {
        ev.action.setFeedback({ title: 'Volume', value: 42, $B1: { value: 0.42, range: [0, 100] } });
        ev.action.setFeedbackLayout({ items: [{ key: '$X1' }] });
        ev.action.setTriggerDescription({ Push: 'Mute' });
      }
    }
    shim.action(uuid).register(new Knob());
    const r = await shim.fireKey(uuid, {
      params: {},
      context: { trigger: 'cw', ticks: 1, pressed: false, encoderIndex: 0 },
    });
    expect(r.ok).toBe(true);
    expect(r.visuals.feedback).toEqual({ title: 'Volume', value: 42 });
    expect(r.visuals.title).toBe('Volume');
  });

  it('setFeedback with no mapped title/value leaves feedback null and emits no elgato.feedback (M5)', async () => {
    const calls: any[] = [];
    const uuid = 'com.ld.dial.fbempty.knob';
    const shim = createElgatoShim(fakeApi(calls), {
      pluginId: 'com.ld.dial.fbempty',
      actions: [{ shortId: 'knob', uuid, controllers: ['Encoder'] }],
    });
    class Knob extends DialAction {
      override async onDialRotate(ev: any) {
        ev.action.setFeedback({ $B1: { value: 0.5 } });
        ev.action.setFeedback({});
      }
    }
    shim.action(uuid).register(new Knob());
    const r = await shim.fireKey(uuid, {
      params: {},
      context: { trigger: 'cw', ticks: 1, pressed: false, encoderIndex: 0 },
    });
    expect(r.ok).toBe(true);
    expect(r.visuals.feedback).toBeNull();
    expect(calls.some(([k, name]) => k === 'emit' && name === 'elgato.feedback')).toBe(false);
  });
});

describe('manifest analysis + conversion carry controllers', () => {
  it('mixed Keypad+Encoder imports both actions; dial-only is compatible', () => {
    const mixed = {
      UUID: 'com.ld.mix235', Name: 'Mix', Author: 'A', Version: '1.0.0.0', CodePath: 'plugin.js',
      Actions: [
        { UUID: 'com.ld.mix235.tap', Name: 'Tap', Controllers: ['Keypad'] },
        { UUID: 'com.ld.mix235.knob', Name: 'Knob', Controllers: ['Encoder'] },
      ],
    };
    const rep = analyzeElgatoManifest(mixed);
    expect(rep.compatible).toBe(true);
    expect(rep.actions).toEqual([
      expect.objectContaining({ id: 'tap', keypad: true, encoder: false, controllers: ['Keypad'], status: 'ok' }),
      expect.objectContaining({ id: 'knob', keypad: false, encoder: true, controllers: ['Encoder'], status: 'ok' }),
    ]);
    const converted = convertElgatoManifest(mixed as any, rep);
    expect(converted.actions).toEqual([
      expect.objectContaining({ id: 'tap', controllers: ['Keypad'] }),
      expect.objectContaining({ id: 'knob', controllers: ['Encoder'] }),
    ]);

    const dialOnly = {
      UUID: 'com.ld.donly235', Name: 'D', Author: 'A', Version: '1.0.0.0', CodePath: 'plugin.js',
      Actions: [{ UUID: 'com.ld.donly235.knob', Name: 'Knob', Controllers: ['Encoder'] }],
    };
    const repD = analyzeElgatoManifest(dialOnly);
    expect(repD.compatible).toBe(true);
    expect(repD.actions[0]).toMatchObject({ encoder: true, keypad: false, status: 'ok' });
  });
});

describe('merged encoder path: POST /encoders/press + executeEncoderFlow reach the plugin once', () => {
  const uuid = 'com.ld.dialpath.knob';
  const shortId = 'knob';
  const type = `com.ld.dialpath.${shortId}`;
  const seen: any[] = [];

  function makeRunner(shim: any) {
    const runner = new ActionRunner({ setActionCallbacks: () => {} } as unknown as PluginLoader);
    runner.registerAction(type, mock(async (params: any, ctx: any) => {
      const r = await shim.fireKey(uuid, { params, context: ctx });
      seen.push({ ctx, result: r });
      return r;
    }));
    return runner;
  }

  async function callPress(body: any, runner: any) {
    const req = new Request('http://localhost:3001/api/v1/encoders/press', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const url = new URL(req.url);
    const res = await handleEncoders(req, {
      url, method: 'POST', path: '/api/v1/encoders/press', db,
      services: { actionRunner: runner, wsManager: { broadcast() {} } } as any,
    } as any);
    return { status: (res as any)?.status ?? 200, json: await (res as any)!.json() };
  }

  it('cw gesture executes the Elgato dial action exactly once with ticks/pressed/coordinates', async () => {
    const shim = createElgatoShim(fakeApi(), {
      pluginId: 'com.ld.dialpath',
      actions: [{ shortId, uuid, controllers: ['Encoder'] }],
    });
    const pluginSeen: any[] = [];
    class Knob extends DialAction {
      override async onDialRotate(ev: any) { pluginSeen.push(ev.payload); }
    }
    shim.action(uuid).register(new Knob());

    db.upsertEncoder({
      id: ENC, page_id: PAGE, encoder_index: 0,
      data: {
        label: 'Knob',
        triggers: {
          cw: [{ type, parameters: {} }],
          push: { short: [{ type, parameters: {} }] },
        },
      },
    });

    const runner = makeRunner(shim);
    await runner.initFlows();
    seen.length = 0;

    const res = await callPress({
      pageId: PAGE, encoderIndex: 0, trigger: 'cw',
      context: { ticks: 4, pressed: true, source: 'streamdeck', deviceId: 'streamdeck-local' },
    }, runner);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ success: true, trigger: 'cw', encoderIndex: 0 });
    expect(pluginSeen).toHaveLength(1);
    expect(pluginSeen[0]).toMatchObject({ ticks: 4, pressed: true, coordinates: { column: 0, row: 0 } });
    expect(seen).toHaveLength(1);

    // Direct runner path (same merged execution the driver uses).
    const direct = await runner.executeEncoderFlow(
      db.getEncoder(ENC),
      { trigger: 'push', pressType: 'short', ticks: 0, pressed: false, encoderIndex: 0, pageId: PAGE, source: 'api', timestamp: Date.now() } as any,
    );
    expect(direct.success).toBe(true);
    expect(seen).toHaveLength(2);
    expect(seen[1].result.gesture).toBe('dialPush');
  });

  it('(d) no encoder configured for page+index: empty no-op, runner never called, no error', async () => {
    let ran = 0;
    const runner = {
      executeEncoderFlow: mock(async () => {
        ran += 1;
        return { success: true, runId: 'r', cancelled: false, results: [], duration: 0 };
      }),
    };
    const res = await callPress({ pageId: PAGE, encoderIndex: 9, trigger: 'cw', context: { ticks: 2 } }, runner);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ success: true, empty: true, trigger: 'cw', encoderIndex: 9 });
    expect(ran).toBe(0);
  });

  it('(d) shim gesture with no dial handler registered is an ok no-op', async () => {
    const otherUuid = 'com.ld.dialpath.other';
    const shim = createElgatoShim(fakeApi(), {
      pluginId: 'com.ld.dialpath',
      actions: [{ shortId: 'other', uuid: otherUuid, controllers: ['Encoder'] }],
    });
    const r = await shim.fireKey(otherUuid, {
      params: {},
      context: { trigger: 'cw', ticks: 1, pressed: false, encoderIndex: 3 },
    });
    expect(r.ok).toBe(true);
    expect(r.dialRotateCalled).toBe(false);
  });
});

describe('raw transport: dial gestures over the virtual socket', () => {
  it('dialRotate once with signed ticks; push emits dialDown/dialUp', async () => {
    const prevWS = (globalThis as any).WebSocket;
    const prevArgv = [...process.argv];
    const hadHost = RAW_HOST_KEY in (globalThis as any);
    const prevHost = (globalThis as any)[RAW_HOST_KEY];
    try {
      const host = createRawHost(fakeApi(), {
        pluginId: 'com.ld.dialraw',
        actions: [{ shortId: 'knob', uuid: 'com.ld.dialraw.knob', controllers: ['Encoder'] }],
        elgatoUuid: 'com.ld.dialraw',
      });
      installRawGlobals(host, { elgatoUuid: 'com.ld.dialraw' });
      const WS: any = VirtualElgatoSocket;
      const ws = new WS('ws://127.0.0.1:0');
      const events: any[] = [];
      ws.on('message', (m: string) => events.push(JSON.parse(String(m))));
      await new Promise((r) => setTimeout(r, 0));

      const rot = await host.fireKey('com.ld.dialraw.knob', {
        params: {},
        context: { trigger: 'ccw', ticks: -3, pressed: true, encoderIndex: 1 },
      });
      expect(rot.gesture).toBe('dialRotate');
      const rotEvents = events.filter((e) => e.event === 'dialRotate');
      expect(rotEvents).toHaveLength(1);
      expect(rotEvents[0].payload).toMatchObject({ ticks: -3, pressed: true, coordinates: { column: 1, row: 0 }, controller: 'Encoder' });

      events.length = 0;
      const push = await host.fireKey('com.ld.dialraw.knob', {
        params: {},
        context: { trigger: 'push', pressType: 'short', ticks: 0, pressed: false, encoderIndex: 1 },
      });
      expect(push.gesture).toBe('dialPush');
      // willAppear already fired on the rotate above: this push is down+up only.
      expect(events.map((e) => e.event)).toEqual(['dialDown', 'dialUp']);
      expect(events.filter((e) => e.event === 'dialDown')).toHaveLength(1);
      expect(events.filter((e) => e.event === 'dialUp')).toHaveLength(1);
    } finally {
      (globalThis as any).WebSocket = prevWS;
      process.argv = prevArgv;
      if (!hadHost) delete (globalThis as any)[RAW_HOST_KEY];
      else (globalThis as any)[RAW_HOST_KEY] = prevHost;
    }
  });
});
