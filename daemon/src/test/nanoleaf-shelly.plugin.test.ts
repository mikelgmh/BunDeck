/**
 * nanoleaf-shelly.plugin.test.ts — Nanoleaf panels + Shelly relay over LAN:
 * pure helpers, manifest validity and handler wiring (stubbed fetch).
 */
import { describe, it, expect, afterEach, beforeAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-nanoshelly-test-'));
process.env.BUNDECK_DATA_DIR = TMP;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase } from '../db';
import { getNativeManifests } from '../plugins/index';
import { validateManifest } from '../plugin-system/validator';

import {
    NanoleafShellyPlugin,
    nanoleafBrightness,
    nanoleafColorTemp,
    parseNanoleafState,
    shellyRelay,
    parseShellyGen1Status,
    parseShellyGen2Status,
} from '../plugins/nanoleaf-shelly.plugin';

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

function stubFetch(handler: (url: string, init: any) => { status: number; json?: any; text?: string }) {
    const seen: Array<{ url: string; init: any }> = [];
    (globalThis as any).fetch = async (url: string, init: any) => {
        seen.push({ url, init });
        const res = handler(url, init);
        const body = res.json !== undefined ? JSON.stringify(res.json) : (res.text ?? '');
        return new Response(body, { status: res.status, headers: { 'Content-Type': 'application/json' } });
    };
    return seen;
}

function failFetch(error: any) {
    (globalThis as any).fetch = async () => { throw error; };
}

// ---------- pure helpers ----------

describe('nanoleaf-shelly: pure helpers', () => {
    it('validates nanoleaf brightness and color temperature', () => {
        expect(nanoleafBrightness(80)).toBe(80);
        expect(() => nanoleafBrightness(0)).toThrow(/1 to 100/);
        expect(() => nanoleafBrightness(101)).toThrow(/1 to 100/);
        expect(nanoleafColorTemp(4000)).toBe(4000);
        expect(nanoleafColorTemp(1200)).toBe(1200);
        expect(nanoleafColorTemp(6500)).toBe(6500);
        expect(() => nanoleafColorTemp(1000)).toThrow(/1200 to 6500/);
        expect(() => nanoleafColorTemp(7000)).toThrow(/1200 to 6500/);
    });

    it('parses nanoleaf state null-safely', () => {
        expect(parseNanoleafState({
            state: { on: { value: true }, brightness: { value: 70 }, ct: { value: 4000 } },
            effects: { select: 'Fireworks' },
        })).toEqual({ on: true, brightness: 70, colorTemp: 4000, scene: 'Fireworks' });
        expect(parseNanoleafState(null)).toEqual({ on: null, brightness: null, colorTemp: null, scene: null });
    });

    it('validates shelly relay channels', () => {
        expect(shellyRelay(undefined)).toBe(0);
        expect(shellyRelay(2)).toBe(2);
        expect(() => shellyRelay(4)).toThrow(/0 to 3/);
        expect(() => shellyRelay(-1)).toThrow(/0 to 3/);
    });

    it('parses shelly gen1 and gen2 payloads null-safely', () => {
        expect(parseShellyGen1Status({ relays: [{ ison: true }], meters: [{ power: 12.5 }] }, 0))
            .toEqual({ on: true, powerW: 12.5 });
        expect(parseShellyGen1Status({}, 0)).toEqual({ on: null, powerW: null });
        expect(parseShellyGen2Status({ output: false, apower: 0 })).toEqual({ on: false, powerW: 0 });
        expect(parseShellyGen2Status(null)).toEqual({ on: null, powerW: null });
    });
});

// ---------- registration ----------

describe('nanoleaf-shelly: registration', () => {
    it('manifest is registered and valid', () => {
        const ids = (getNativeManifests() as any[]).map((m) => m.id);
        expect(ids).toContain('nanoleaf-shelly');
        const manifest = (getNativeManifests() as any[]).find((m) => m.id === 'nanoleaf-shelly');
        expect(validateManifest(manifest).errors).toEqual([]);
        expect(manifest.widgets.map((w: any) => w.id).sort()).toEqual(['nanoleaf-state', 'shelly-power']);
    });

    it('exposes handlers for every action', () => {
        const plugin = new NanoleafShellyPlugin(memContext());
        const handlers = plugin.getActionHandlers();
        for (const a of ['nanoleaf', 'shelly', 'pair']) expect(handlers.has(a)).toBe(true);
        expect(plugin.getManifest().actions.map((a: any) => a.id).sort()).toEqual(['nanoleaf', 'pair', 'shelly']);
        expect(() => plugin.dispose()).not.toThrow();
    });

    it('manifest carries complete es+en strings', () => {
        const manifest = new NanoleafShellyPlugin(memContext()).getManifest();
        expect(manifest.i18n.es.name).toBe('Nanoleaf y Shelly');
        expect(manifest.i18n.en.name).toBe('Nanoleaf + Shelly');
        for (const a of manifest.actions) {
            expect(typeof a.i18n.es.name).toBe('string');
            expect(typeof a.i18n.en.name).toBe('string');
        }
    });
});

// ---------- nanoleaf actions ----------

const NANO = { host: '192.168.1.51', token: 'abc123' };

describe('nanoleaf-shelly: nanoleaf', () => {
    it('power on posts to /state', async () => {
        const plugin = new NanoleafShellyPlugin(memContext());
        const seen = stubFetch(() => ({ status: 200, json: {} }));
        const res = await plugin.getActionHandlers().get('nanoleaf')!({ ...NANO, action: 'on' }, {});
        expect(res).toMatchObject({ success: true, state: 'on', on: true });
        expect(seen[0].url).toBe('http://192.168.1.51:16021/api/v1/abc123/state');
        expect(JSON.parse(seen[0].init.body)).toEqual({ on: { value: true } });
    });

    it('toggle reads before writing', async () => {
        const plugin = new NanoleafShellyPlugin(memContext());
        const seen = stubFetch((url, init) =>
            (init?.method ?? 'GET') === 'GET'
                ? { status: 200, json: { state: { on: { value: false } } } }
                : { status: 200, json: {} },
        );
        const res = await plugin.getActionHandlers().get('nanoleaf')!({ ...NANO, action: 'toggle' }, {});
        expect(res).toMatchObject({ state: 'on', on: true });
        const put = seen.find((s) => s.init?.method === 'PUT')!;
        expect(JSON.parse(put.init.body)).toEqual({ on: { value: true } });
    });

    it('brightness and color temperature post device units', async () => {
        const plugin = new NanoleafShellyPlugin(memContext());
        const seen = stubFetch(() => ({ status: 200, json: {} }));
        const b = await plugin.getActionHandlers().get('nanoleaf')!({ ...NANO, action: 'brightness', brightness: 60 }, {});
        expect(b).toMatchObject({ brightness: 60, on: true });
        expect(JSON.parse(seen[0].init.body)).toEqual({ on: { value: true }, brightness: { value: 60, duration: 0 } });
        const t = await plugin.getActionHandlers().get('nanoleaf')!({ ...NANO, action: 'color-temp', colorTemp: 4500 }, {});
        expect(t).toMatchObject({ colorTemp: 4500 });
        expect(JSON.parse(seen[1].init.body)).toEqual({ on: { value: true }, ct: { value: 4500 } });
        await expect(plugin.getActionHandlers().get('nanoleaf')!({ ...NANO, action: 'color-temp', colorTemp: 900 }, {}))
            .rejects.toThrow(/1200 to 6500/);
    });

    it('scene selects the effect by name', async () => {
        const plugin = new NanoleafShellyPlugin(memContext());
        const seen = stubFetch(() => ({ status: 200, json: {} }));
        const res = await plugin.getActionHandlers().get('nanoleaf')!({ ...NANO, action: 'scene', scene: 'Fireworks' }, {});
        expect(res).toMatchObject({ success: true, scene: 'Fireworks' });
        expect(seen[0].url).toBe('http://192.168.1.51:16021/api/v1/abc123/effects');
        expect(JSON.parse(seen[0].init.body)).toEqual({ select: { value: 'Fireworks' } });
        await expect(plugin.getActionHandlers().get('nanoleaf')!({ ...NANO, action: 'scene', scene: '  ' }, {}))
            .rejects.toThrow(/scene name is required/);
    });

    it('read returns the normalized panel state', async () => {
        const plugin = new NanoleafShellyPlugin(memContext());
        stubFetch(() => ({
            status: 200,
            json: {
                state: { on: { value: true }, brightness: { value: 70 }, ct: { value: 4000 } },
                effects: { select: '*Solid*' },
            },
        }));
        const res = await plugin.getActionHandlers().get('nanoleaf')!({ ...NANO, action: 'read' }, {});
        expect(res).toMatchObject({ state: 'on', brightness: 70, colorTemp: 4000, scene: '*Solid*' });
    });

    it('rejects bad tokens with a pairing hint', async () => {
        const plugin = new NanoleafShellyPlugin(memContext());
        stubFetch(() => ({ status: 401, text: 'Unauthorized' }));
        await expect(plugin.getActionHandlers().get('nanoleaf')!({ ...NANO, action: 'read' }, {}))
            .rejects.toThrow(/pair again/);
    });

    it('requires a token', async () => {
        const plugin = new NanoleafShellyPlugin(memContext());
        await expect(plugin.getActionHandlers().get('nanoleaf')!({ host: '192.168.1.51', action: 'read' }, {}))
            .rejects.toThrow(/token is missing/);
    });
});

// ---------- shelly actions ----------

const SHELLY = { host: '192.168.1.52' };

describe('nanoleaf-shelly: shelly', () => {
    it('gen1 power on uses /relay', async () => {
        const plugin = new NanoleafShellyPlugin(memContext());
        const seen = stubFetch(() => ({ status: 200, json: { ison: true } }));
        const res = await plugin.getActionHandlers().get('shelly')!({ ...SHELLY, action: 'on', relay: 0 }, {});
        expect(res).toMatchObject({ success: true, state: 'on', gen: 'gen1' });
        expect(seen[0].url).toBe('http://192.168.1.52:80/relay/0?turn=on');
    });

    it('gen2 toggle falls back to RPC when gen1 404s', async () => {
        const plugin = new NanoleafShellyPlugin(memContext());
        const seen = stubFetch((url) => {
            if (url === 'http://192.168.1.52:80/status') return { status: 404, text: 'not found' };
            if (url === 'http://192.168.1.52:80/rpc/Switch.GetStatus?id=0') {
                return { status: 200, json: { output: false, apower: 3.1 } };
            }
            if (url === 'http://192.168.1.52:80/rpc/Switch.Set?id=0&on=true') return { status: 200, json: { was_on: false } };
            return { status: 404, text: 'not found' };
        });
        const res = await plugin.getActionHandlers().get('shelly')!({ ...SHELLY, action: 'toggle' }, {});
        expect(res).toMatchObject({ success: true, state: 'on', gen: 'gen2' });
        expect(seen.some((s) => s.url.includes('/rpc/Switch.Set'))).toBe(true);
    });

    it('power action meters gen1 watts', async () => {
        const plugin = new NanoleafShellyPlugin(memContext());
        stubFetch((url) => {
            if (url === 'http://192.168.1.52:80/status') {
                return { status: 200, json: { relays: [{ ison: true }], meters: [{ power: 42.5 }] } };
            }
            return { status: 404, text: 'x' };
        });
        const res = await plugin.getActionHandlers().get('shelly')!({ ...SHELLY, action: 'power' }, {});
        expect(res).toMatchObject({ success: true, powerW: 42.5, state: 'on', gen: 'gen1' });
    });

    it('reports unknown devices instead of hanging', async () => {
        const plugin = new NanoleafShellyPlugin(memContext());
        stubFetch(() => ({ status: 404, text: 'not found' }));
        await expect(plugin.getActionHandlers().get('shelly')!({ ...SHELLY, action: 'read' }, {}))
            .rejects.toThrow(/No Shelly relay found/);
        failFetch(Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND' } }));
        await expect(plugin.getActionHandlers().get('shelly')!({ ...SHELLY, action: 'read' }, {}))
            .rejects.toThrow(/device not found on the LAN/);
    });

    it('validates relay channels', async () => {
        const plugin = new NanoleafShellyPlugin(memContext());
        await expect(plugin.getActionHandlers().get('shelly')!({ ...SHELLY, action: 'on', relay: 9 }, {}))
            .rejects.toThrow(/0 to 3/);
    });
});

// ---------- pairing ----------

describe('nanoleaf-shelly: pair', () => {
    it('returns the token from /api/v1/new', async () => {
        const plugin = new NanoleafShellyPlugin(memContext());
        const seen = stubFetch(() => ({ status: 200, json: { auth_token: 'tok-1' } }));
        const res = await plugin.getActionHandlers().get('pair')!({ host: '192.168.1.51' }, {});
        expect(res).toMatchObject({ success: true, token: 'tok-1' });
        expect(seen[0].url).toBe('http://192.168.1.51:16021/api/v1/new');
    });

    it('explains the hold-the-button step on 403', async () => {
        const plugin = new NanoleafShellyPlugin(memContext());
        stubFetch(() => ({ status: 403, text: 'forbidden' }));
        await expect(plugin.getActionHandlers().get('pair')!({ host: '192.168.1.51' }, {}))
            .rejects.toThrow(/hold the panel power button/);
    });
});
