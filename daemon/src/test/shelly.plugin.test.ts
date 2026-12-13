/**
 * shelly.plugin.test.ts — Shelly relay over LAN:
 * pure helpers, manifest validity and handler wiring (stubbed fetch).
 */
import { describe, it, expect, afterEach, beforeAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-shelly-test-'));
process.env.BUNDECK_DATA_DIR = TMP;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase } from '../db';
import { getNativeManifests } from '../plugins/index';
import { validateManifest } from '../plugin-system/validator';

import {
    ShellyPlugin,
    shellyRelay,
    parseShellyGen1Status,
    parseShellyGen2Status,
} from '../plugins/shelly.plugin';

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

describe('shelly: pure helpers', () => {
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

describe('shelly: registration', () => {
    it('manifest is registered and valid', () => {
        const ids = (getNativeManifests() as any[]).map((m) => m.id);
        expect(ids).toContain('shelly');
        const manifest = (getNativeManifests() as any[]).find((m) => m.id === 'shelly');
        expect(validateManifest(manifest).errors).toEqual([]);
        expect(manifest.widgets.map((w: any) => w.id)).toEqual(['shelly-power']);
    });

    it('exposes handlers for every action', () => {
        const plugin = new ShellyPlugin(memContext());
        const handlers = plugin.getActionHandlers();
        for (const a of ['shelly']) expect(handlers.has(a)).toBe(true);
        expect(plugin.getManifest().actions.map((a: any) => a.id)).toEqual(['shelly']);
        expect(() => plugin.dispose()).not.toThrow();
    });

    it('manifest carries complete es+en strings', () => {
        const manifest = new ShellyPlugin(memContext()).getManifest();
        expect(manifest.i18n.es.name).toBe('Shelly');
        expect(manifest.i18n.en.name).toBe('Shelly');
        for (const a of manifest.actions) {
            expect(typeof a.i18n.es.name).toBe('string');
            expect(typeof a.i18n.en.name).toBe('string');
        }
    });
});

// ---------- shelly actions ----------

const SHELLY = { host: '192.168.1.52' };

describe('shelly: actions', () => {
    it('gen1 power on uses /relay', async () => {
        const plugin = new ShellyPlugin(memContext());
        const seen = stubFetch(() => ({ status: 200, json: { ison: true } }));
        const res = await plugin.getActionHandlers().get('shelly')!({ ...SHELLY, action: 'on', relay: 0 }, {});
        expect(res).toMatchObject({ success: true, state: 'on', gen: 'gen1' });
        expect(seen[0].url).toBe('http://192.168.1.52:80/relay/0?turn=on');
    });

    it('gen2 toggle falls back to RPC when gen1 404s', async () => {
        const plugin = new ShellyPlugin(memContext());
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
        const plugin = new ShellyPlugin(memContext());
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
        const plugin = new ShellyPlugin(memContext());
        stubFetch(() => ({ status: 404, text: 'not found' }));
        await expect(plugin.getActionHandlers().get('shelly')!({ ...SHELLY, action: 'read' }, {}))
            .rejects.toThrow(/No Shelly relay found/);
        failFetch(Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND' } }));
        await expect(plugin.getActionHandlers().get('shelly')!({ ...SHELLY, action: 'read' }, {}))
            .rejects.toThrow(/device not found on the LAN/);
    });

    it('validates relay channels', async () => {
        const plugin = new ShellyPlugin(memContext());
        await expect(plugin.getActionHandlers().get('shelly')!({ ...SHELLY, action: 'on', relay: 9 }, {}))
            .rejects.toThrow(/0 to 3/);
    });
});
