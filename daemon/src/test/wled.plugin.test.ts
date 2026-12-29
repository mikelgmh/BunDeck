/**
 * wled.plugin.test.ts — WLED LAN strip: pure helpers, manifest validity
 * and handler wiring (stubbed fetch, no network).
 */
import { describe, it, expect, afterEach, beforeAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-wled-test-'));
process.env.BUNDECK_DATA_DIR = TMP;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase } from '../db';
import { getNativeManifests } from '../plugins/index';
import { validateManifest } from '../plugin-system/validator';

import {
    WledPlugin,
    wledBrightnessToBri,
    briToPercent,
    hexToRgb,
    rgbToHex,
    buildStateBody,
    parseWledStatus,
} from '../plugins/wled.plugin';

function memContext() {
    const store = new Map<string, string>();
    const logs: Array<{ level: string; message: string }> = [];
    return {
        store,
        logs,
        log: (level: string, message: string) => { logs.push({ level, message }); },
        getSetting: (k: string) => store.get(k) ?? null,
        setSetting: (k: string, v: string) => { store.set(k, v); },
    };
}

const realFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = realFetch;
});

beforeAll(async () => {
    process.env.BUNDECK_DATA_DIR = TMP;
    try { await initDatabase(); } catch { /* suite already booted */ }
});

function stubFetch(handler: (url: string, init: any) => { status: number; json?: any; text?: string } | Promise<{ status: number; json?: any; text?: string }>) {
    const seen: Array<{ url: string; init: any }> = [];
    (globalThis as any).fetch = async (url: string, init: any) => {
        seen.push({ url, init });
        const res = await handler(url, init);
        const body = res.json !== undefined ? JSON.stringify(res.json) : (res.text ?? '');
        return new Response(body, { status: res.status, headers: { 'Content-Type': 'application/json' } });
    };
    return seen;
}

function failFetch(error: any) {
    (globalThis as any).fetch = async () => { throw error; };
}

// ---------- pure helpers ----------

describe('wled: pure helpers', () => {
    it('maps brightness percent to device units', () => {
        expect(wledBrightnessToBri(100)).toBe(255);
        expect(wledBrightnessToBri(50)).toBe(128);
        expect(wledBrightnessToBri(1)).toBe(3);
        expect(() => wledBrightnessToBri(0)).toThrow(/1 to 100/);
        expect(() => wledBrightnessToBri(101)).toThrow(/1 to 100/);
        expect(() => wledBrightnessToBri(12.5)).toThrow(/1 to 100/);
    });

    it('maps device units back to percent', () => {
        expect(briToPercent(255)).toBe(100);
        expect(briToPercent(0)).toBe(0);
        expect(briToPercent(128)).toBe(50);
    });

    it('converts hex colors both ways and rejects garbage', () => {
        expect(hexToRgb('#ff8800')).toEqual([255, 136, 0]);
        expect(hexToRgb('#00FF00')).toEqual([0, 255, 0]);
        expect(() => hexToRgb('red')).toThrow(/#rrggbb/);
        expect(() => hexToRgb('#fff')).toThrow(/#rrggbb/);
        expect(rgbToHex(255, 136, 0)).toBe('#ff8800');
    });

    it('builds state bodies and rejects invalid ranges', () => {
        expect(buildStateBody({ on: true })).toEqual({ on: true });
        expect(buildStateBody({ brightness: 50 })).toEqual({ bri: 128 });
        expect(buildStateBody({ presetId: 3 })).toEqual({ ps: 3 });
        expect(buildStateBody({ colorHex: '#ff0000', segmentId: 1 })).toEqual({ seg: [{ id: 1, col: [[255, 0, 0]] }] });
        expect(buildStateBody({ effectId: 5, speed: 200, intensity: 100 })).toEqual({
            seg: [{ fx: 5, sx: 200, ix: 100 }],
        });
        expect(() => buildStateBody({})).toThrow(/Nothing to send/);
        expect(() => buildStateBody({ presetId: 0 })).toThrow(/preset/);
        expect(() => buildStateBody({ presetId: 251 })).toThrow(/preset/);
        expect(() => buildStateBody({ effectId: 300 })).toThrow(/effect/);
        expect(() => buildStateBody({ segmentId: -1 })).toThrow(/segment/);
        expect(() => buildStateBody({ colorHex: 'nope' })).toThrow(/#rrggbb/);
    });

    it('parses status payloads null-safely', () => {
        const full = parseWledStatus({
            on: true, bri: 128, ps: 3,
            seg: [{ id: 0, on: true, col: [[255, 136, 0]], fx: 5 }],
        });
        expect(full).toMatchObject({ on: true, brightness: 50, colorHex: '#ff8800', effectId: 5, presetId: 3, segments: 1 });
        expect(parseWledStatus(null)).toMatchObject({ on: false, brightness: null, colorHex: null });
        expect(parseWledStatus({})).toMatchObject({ on: false });
    });
});

// ---------- registration ----------

describe('wled: registration', () => {
    it('manifest is registered and valid', () => {
        const ids = (getNativeManifests() as any[]).map((m) => m.id);
        expect(ids).toContain('wled');
        const manifest = (getNativeManifests() as any[]).find((m) => m.id === 'wled');
        expect(validateManifest(manifest).errors).toEqual([]);
        expect(manifest.widgets.map((w: any) => w.id).sort()).toEqual(['color', 'state']);
        for (const w of manifest.widgets) expect(w.sourceAction).toBe('status');
    });

    it('exposes handlers for every action', () => {
        const plugin = new WledPlugin(memContext());
        const handlers = plugin.getActionHandlers();
        for (const a of ['power', 'brightness', 'color', 'preset', 'effect', 'segment', 'palette', 'white', 'nightlight', 'sync', 'status']) {
            expect(handlers.has(a)).toBe(true);
        }
        expect(plugin.getManifest().actions.map((a: any) => a.id).sort()).toEqual(
            ['brightness', 'color', 'effect', 'nightlight', 'palette', 'power', 'preset', 'segment', 'status', 'sync', 'white'],
        );
        expect(() => plugin.dispose()).not.toThrow();
    });

    it('manifest carries complete es+en strings', () => {
        const manifest = new WledPlugin(memContext()).getManifest();
        expect(manifest.i18n.es.name).toBe('Tira WLED');
        expect(manifest.i18n.en.name).toBe('WLED Strip');
        for (const a of manifest.actions) {
            expect(typeof a.i18n.es.name).toBe('string');
            expect(typeof a.i18n.en.name).toBe('string');
        }
    });
});

// ---------- actions (stubbed device) ----------

describe('wled: actions', () => {
    it('power on/off/toggle hits /json/state', async () => {
        const plugin = new WledPlugin(memContext());
        const seen = stubFetch(() => ({ status: 200, json: { ok: true } }));
        const on = await plugin.getActionHandlers().get('power')!({ host: '192.168.1.50', action: 'on' }, {});
        expect(on).toMatchObject({ success: true, state: 'on', on: true });
        expect(seen[0].url).toBe('http://192.168.1.50:80/json/state');
        expect(JSON.parse(seen[0].init.body)).toEqual({ on: true });

        const off = await plugin.getActionHandlers().get('power')!({ host: '192.168.1.50', action: 'off' }, {});
        expect(off.state).toBe('off');
        expect(() => plugin.getActionHandlers().get('power')!).not.toThrow();
        await expect(plugin.getActionHandlers().get('power')!({ host: '192.168.1.50', action: 'blink' }, {}))
            .rejects.toThrow(/Invalid action/);
    });

    it('toggle reads the current state first', async () => {
        const plugin = new WledPlugin(memContext());
        const seen = stubFetch((url, init) =>
            (init?.method ?? 'GET') === 'GET'
                ? { status: 200, json: { on: true, bri: 255, seg: [] } }
                : { status: 200, json: { ok: true } },
        );
        const res = await plugin.getActionHandlers().get('power')!({ host: 'wled-lan', action: 'toggle' }, {});
        expect(res).toMatchObject({ state: 'off', on: false });
        const post = seen.find((s) => s.init?.method === 'POST')!;
        expect(JSON.parse(post.init.body)).toEqual({ on: false });
    });

    it('brightness posts device units and turns the strip on', async () => {
        const plugin = new WledPlugin(memContext());
        const seen = stubFetch(() => ({ status: 200, json: {} }));
        const res = await plugin.getActionHandlers().get('brightness')!({ host: '192.168.1.50', brightness: 50 }, {});
        expect(res).toMatchObject({ success: true, brightness: 50, on: true });
        expect(JSON.parse(seen[0].init.body)).toEqual({ on: true, bri: 128 });
        await expect(plugin.getActionHandlers().get('brightness')!({ host: '192.168.1.50', brightness: 0 }, {}))
            .rejects.toThrow(/Invalid brightness/);
    });

    it('color posts the rgb slot of the target segment', async () => {
        const plugin = new WledPlugin(memContext());
        const seen = stubFetch(() => ({ status: 200, json: {} }));
        const res = await plugin.getActionHandlers().get('color')!({ host: '192.168.1.50', colorHex: '#ff8800', segmentId: 2 }, {});
        expect(res).toMatchObject({ success: true, colorHex: '#ff8800', segmentId: 2 });
        expect(JSON.parse(seen[0].init.body)).toEqual({ on: true, seg: [{ id: 2, col: [[255, 136, 0]] }] });
        await expect(plugin.getActionHandlers().get('color')!({ host: '192.168.1.50', colorHex: 'red' }, {}))
            .rejects.toThrow(/#rrggbb/);
    });

    it('preset recalls by id', async () => {
        const plugin = new WledPlugin(memContext());
        const seen = stubFetch(() => ({ status: 200, json: {} }));
        const res = await plugin.getActionHandlers().get('preset')!({ host: '192.168.1.50', presetId: 4 }, {});
        expect(res).toMatchObject({ success: true, presetId: 4 });
        expect(JSON.parse(seen[0].init.body)).toEqual({ ps: 4 });
        await expect(plugin.getActionHandlers().get('preset')!({ host: '192.168.1.50', presetId: 999 }, {}))
            .rejects.toThrow(/preset/);
    });

    it('effect posts fx with optional speed and intensity', async () => {
        const plugin = new WledPlugin(memContext());
        const seen = stubFetch(() => ({ status: 200, json: {} }));
        const res = await plugin.getActionHandlers().get('effect')!(
            { host: '192.168.1.50', effectId: 9, speed: 200, intensity: 100 }, {},
        );
        expect(res).toMatchObject({ success: true, effectId: 9 });
        expect(JSON.parse(seen[0].init.body)).toEqual({ on: true, seg: [{ id: 0, fx: 9, sx: 200, ix: 100 }] });
        await expect(plugin.getActionHandlers().get('effect')!({ host: '192.168.1.50', effectId: -1 }, {}))
            .rejects.toThrow(/effect/);
    });

    it('segment toggles a single segment with its own brightness', async () => {
        const plugin = new WledPlugin(memContext());
        const seen = stubFetch((url, init) =>
            (init?.method ?? 'GET') === 'GET'
                ? { status: 200, json: { on: true, seg: [{ id: 1, on: false }] } }
                : { status: 200, json: {} },
        );
        const res = await plugin.getActionHandlers().get('segment')!(
            { host: '192.168.1.50', segmentId: 1, action: 'toggle', brightness: 25 }, {},
        );
        expect(res).toMatchObject({ success: true, state: 'on', segmentId: 1 });
        const post = seen.find((s) => s.init?.method === 'POST')!;
        expect(JSON.parse(post.init.body)).toEqual({ seg: [{ id: 1, on: true, bri: 64 }] });
    });

    it('status returns the normalized device state', async () => {
        const plugin = new WledPlugin(memContext());
        stubFetch(() => ({
            status: 200,
            json: { on: true, bri: 255, ps: 2, seg: [{ id: 0, col: [[0, 255, 0]], fx: 1 }] },
        }));
        const res = await plugin.getActionHandlers().get('status')!({ host: '192.168.1.50' }, {});
        expect(res).toMatchObject({ success: true, state: 'on', brightness: 100, colorHex: '#00ff00', effectId: 1, presetId: 2 });
    });
});

// ---------- failures stay readable and fast ----------

describe('wled: failures', () => {
    it('requires a host', async () => {
        const plugin = new WledPlugin(memContext());
        await expect(plugin.getActionHandlers().get('status')!({}, {}))
            .rejects.toThrow(/host is required/);
    });

    it('reports a missing device without hanging', async () => {
        const plugin = new WledPlugin(memContext());
        failFetch(Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND' } }));
        await expect(plugin.getActionHandlers().get('status')!({ host: '192.168.1.99' }, {}))
            .rejects.toThrow(/device not found on the LAN/);
    });

    it('maps aborts to a timeout error', async () => {
        const plugin = new WledPlugin(memContext());
        failFetch(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }));
        await expect(plugin.getActionHandlers().get('status')!({ host: '192.168.1.99' }, {}))
            .rejects.toThrow(/did not respond within 8s/);
    });

    it('surfaces device HTTP errors', async () => {
        const plugin = new WledPlugin(memContext());
        stubFetch(() => ({ status: 500, text: 'boom' }));
        await expect(plugin.getActionHandlers().get('status')!({ host: '192.168.1.50' }, {}))
            .rejects.toThrow(/returned error 500/);
    });

    it('uses settings host/port when params omit them', async () => {
        const ctx = memContext();
        ctx.store.set('host', '192.168.1.60');
        ctx.store.set('port', '8080');
        const plugin = new WledPlugin(ctx);
        const seen = stubFetch(() => ({ status: 200, json: { on: false } }));
        await plugin.getActionHandlers().get('status')!({}, {});
        expect(seen[0].url).toBe('http://192.168.1.60:8080/json/state');
    });
});
