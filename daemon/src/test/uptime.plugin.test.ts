/**
 * uptime.plugin.test.ts — Uptime monitors (HTTP + Uptime Kuma):
 * pure helpers, manifest validity and handlers (stubbed fetch).
 * Never touches the real network or the user's data dir.
 */
import { describe, it, expect, afterEach, beforeAll, beforeEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-uptime-test-'));
process.env.BUNDECK_DATA_DIR = TMP;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase } from '../db';
import { getNativeManifests } from '../plugins/index';
import { validateManifest } from '../plugin-system/validator';
import { resetVariableStore, getVariableStore } from '../variables/store';

import {
    UptimePlugin,
    normalizeMonitors,
    normalizeSlug,
    uptimeVarNames,
    expectedMatches,
    parseKumaHeartbeats,
    kumaPageUp,
} from '../plugins/uptime.plugin';

function memContext(settings: Record<string, string> = {}) {
    const store = new Map<string, string>(Object.entries(settings));
    const logs: Array<{ level: string; message: string }> = [];
    return {
        store,
        logs,
        log: (level: string, message: string) => { logs.push({ level, message }); },
        getSetting: (k: string) => store.get(k) ?? null,
        setSetting: (k: string, v: string) => { store.set(k, v); },
        deleteSetting: (k: string) => { store.delete(k); },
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

beforeEach(() => {
    try { resetVariableStore(); } catch { /* shared mock */ }
});

function stubFetch(handler: (url: string, init: any) => { status: number; json?: any; text?: string }) {
    const seen: Array<{ url: string; init: any }> = [];
    (globalThis as any).fetch = async (url: string, init: any) => {
        seen.push({ url, init });
        if (init?.signal?.aborted) {
            const e = new Error('aborted');
            e.name = 'AbortError';
            throw e;
        }
        const res = handler(url, init);
        const body = res.json !== undefined ? JSON.stringify(res.json) : (res.text ?? '');
        return new Response(body, { status: res.status, headers: { 'Content-Type': 'application/json' } });
    };
    return seen;
}

const HTTP_MONITORS = JSON.stringify([
    { slug: 'nas', kind: 'http', url: 'https://nas.local.home', intervalSec: 60 },
    { slug: 'kuma-home', kind: 'kuma', kumaBaseUrl: 'https://status.example.com/' },
]);

// ---------- pure helpers ----------

describe('uptime: pure helpers', () => {
    it('normalizes monitors from array and JSON string, skipping unusable entries', () => {
        const list = normalizeMonitors(HTTP_MONITORS);
        expect(list).toHaveLength(2);
        expect(list[0]).toMatchObject({ slug: 'nas', kind: 'http', url: 'https://nas.local.home', intervalSec: 60 });
        expect(list[1]).toMatchObject({ slug: 'kuma-home', kind: 'kuma', kumaBaseUrl: 'https://status.example.com', kumaSlug: 'kuma-home' });
        expect(normalizeMonitors([{ slug: 'X!', kind: 'http', url: 'https://x.example' }])).toEqual([]);
        expect(normalizeMonitors([{ slug: 'x', kind: 'http', url: 'ftp://x.example' }])).toEqual([]);
        expect(normalizeMonitors('not json')).toEqual([]);
        expect(normalizeSlug(' NAS_1 ')).toBe('nas_1');
        expect(normalizeSlug('1bad')).toBeNull();
        // Duplicated slugs: first wins.
        expect(normalizeMonitors([
            { slug: 'a', kind: 'http', url: 'https://a.example' },
            { slug: 'a', kind: 'http', url: 'https://b.example' },
        ])).toHaveLength(1);
    });

    it('expectedMatches supports codes and 2xx patterns', () => {
        expect(expectedMatches(200)).toBe(true);
        expect(expectedMatches(500)).toBe(false);
        expect(expectedMatches(201, 201)).toBe(true);
        expect(expectedMatches(200, 201)).toBe(false);
        expect(expectedMatches(204, '2xx')).toBe(true);
        expect(expectedMatches(301, '2xx')).toBe(false);
    });

    it('variable names are valid VariableStore names (no dots, <= 40 chars)', () => {
        const names = uptimeVarNames('kuma-home');
        expect(names).toEqual({
            up: 'uptime_kuma-home_up',
            status: 'uptime_kuma-home_status',
            ms: 'uptime_kuma-home_ms',
            transition: 'uptime_kuma-home_transition',
        });
        for (const n of Object.values(names)) {
            expect(n.length).toBeLessThanOrEqual(40);
            expect(n).toMatch(/^[\p{L}_][\p{L}\p{N}_-]*$/u);
        }
    });

    it('parses kuma heartbeats and derives whole-page state', () => {
        const beats = parseKumaHeartbeats({
            heartbeatList: {
                '1': [{ status: 0, time: '2026-01-01 00:00:00' }, { status: 1, time: '2026-01-01 00:01:00' }],
                '2': [{ status: 1, time: '2026-01-01 00:01:00' }],
            },
        });
        expect(beats).toHaveLength(2);
        expect(kumaPageUp(beats)).toBe(true);
        expect(kumaPageUp(parseKumaHeartbeats({ heartbeatList: { '1': [{ status: 0 }] } }))).toBe(false);
        expect(kumaPageUp(parseKumaHeartbeats({}))).toBeNull();
        expect(parseKumaHeartbeats(null)).toEqual([]);
    });
});

// ---------- registration ----------

describe('uptime: registration', () => {
    it('manifest is registered, valid and declares the list widget', () => {
        const manifests = getNativeManifests() as any[];
        expect(manifests.map((m) => m.id)).toContain('uptime');
        const manifest = manifests.find((m) => m.id === 'uptime');
        expect(validateManifest(manifest).errors).toEqual([]);
        expect(manifest.widgets.map((w: any) => w.id)).toEqual(['monitors']);
        expect(manifest.widgets[0]).toMatchObject({ kind: 'list', sourceAction: 'list' });
        const plugin = new UptimePlugin(memContext());
        const handlers = plugin.getActionHandlers();
        for (const a of ['check', 'list']) expect(handlers.has(a)).toBe(true);
        expect(plugin.getManifest().actions.map((a: any) => a.id)).toEqual(['check', 'list']);
        expect(() => plugin.dispose()).not.toThrow();
    });

    it('without settings the error is actionable', async () => {
        const plugin = new UptimePlugin(memContext());
        stubFetch(() => ({ status: 200 }));
        await expect(plugin.getActionHandlers().get('check')!({ slug: 'nas' }, {}))
            .rejects.toThrow(/monitors.*ajustes del plugin Uptime/i);
        await expect(plugin.getActionHandlers().get('list')!({}, {}))
            .rejects.toThrow(/monitors/i);
    });
});

// ---------- actions ----------

describe('uptime: actions', () => {
    it('http 200 -> up, publishes variables', async () => {
        const plugin = new UptimePlugin(memContext({ monitors: HTTP_MONITORS }), { now: () => 1000 });
        const seen = stubFetch(() => ({ status: 200 }));
        const res = await plugin.getActionHandlers().get('check')!({ slug: 'nas' }, {});
        expect(res).toMatchObject({ slug: 'nas', kind: 'http', up: true, status: 200, state: 'up' });
        expect(seen[0].url).toBe('https://nas.local.home');
        expect(seen[0].init.method).toBe('HEAD');
        const store = getVariableStore();
        expect(store.get('uptime_nas_up')?.value).toBe(true);
        expect(store.get('uptime_nas_status')?.value).toBe(200);
    });

    it('http 500 -> down; transition down->up published on recovery', async () => {
        let status = 500;
        const plugin = new UptimePlugin(memContext({ monitors: HTTP_MONITORS }));
        stubFetch(() => ({ status }));
        const first = await plugin.getActionHandlers().get('check')!({ slug: 'nas' }, {});
        expect(first).toMatchObject({ up: false, status: 500, state: 'down' });
        expect(getVariableStore().get('uptime_nas_up')?.value).toBe(false);

        status = 200;
        const second = await plugin.getActionHandlers().get('check')!({ slug: 'nas' }, {});
        expect(second).toMatchObject({ up: true, transition: 'down->up' });
        expect(getVariableStore().get('uptime_nas_transition')?.value).toBe('down->up');
        expect(getVariableStore().get('uptime_nas_up')?.value).toBe(true);
    });

    it('HEAD 405 falls back to GET', async () => {
        const plugin = new UptimePlugin(memContext({ monitors: HTTP_MONITORS }));
        const seen = stubFetch((url, init) => ({ status: init?.method === 'HEAD' ? 405 : 200 }));
        const res = await plugin.getActionHandlers().get('check')!({ slug: 'nas' }, {});
        expect(res).toMatchObject({ up: true, status: 200 });
        expect(seen.map((s) => s.init.method)).toEqual(['HEAD', 'GET']);
    });

    it('timeout/network error keeps the last published variable values', async () => {
        const plugin = new UptimePlugin(memContext({ monitors: HTTP_MONITORS }));
        stubFetch(() => ({ status: 200 }));
        await plugin.getActionHandlers().get('check')!({ slug: 'nas' }, {});
        expect(getVariableStore().get('uptime_nas_up')?.value).toBe(true);

        (globalThis as any).fetch = async () => {
            const e = new Error('The operation was aborted');
            e.name = 'AbortError';
            throw e;
        };
        const res = await plugin.getActionHandlers().get('check')!({ slug: 'nas' }, {});
        expect(res.up).toBe(true); // cached state reported
        expect(res.error).toMatch(/timeout/i);
        // Variables are untouched on error.
        expect(getVariableStore().get('uptime_nas_up')?.value).toBe(true);
        expect(getVariableStore().get('uptime_nas_status')?.value).toBe(200);
    });

    it('kuma slug ok/down via heartbeat API', async () => {
        let beats: any = { heartbeatList: { '1': [{ status: 1, time: '2026-01-01 00:00:00' }] } };
        const plugin = new UptimePlugin(memContext({ monitors: HTTP_MONITORS }));
        const seen = stubFetch(() => ({ status: 200, json: beats }));
        const ok = await plugin.getActionHandlers().get('check')!({ slug: 'kuma-home' }, {});
        expect(seen[0].url).toBe('https://status.example.com/api/status-page/heartbeat/kuma-home');
        expect(ok).toMatchObject({ slug: 'kuma-home', kind: 'kuma', up: true, state: 'up' });

        beats = { heartbeatList: { '1': [{ status: 1 }, { status: 0 }] } };
        const down = await plugin.getActionHandlers().get('check')!({ slug: 'kuma-home' }, {});
        expect(down).toMatchObject({ up: false, state: 'down', transition: 'up->down' });
    });

    it('unknown slug error lists the configured monitors', async () => {
        const plugin = new UptimePlugin(memContext({ monitors: HTTP_MONITORS }));
        stubFetch(() => ({ status: 200 }));
        await expect(plugin.getActionHandlers().get('check')!({ slug: 'nope' }, {}))
            .rejects.toThrow(/nas.*kuma-home/);
    });

    it('list re-probes only due monitors and serves options for the picker', async () => {
        let now = 0;
        const plugin = new UptimePlugin(memContext({ monitors: HTTP_MONITORS }), { now: () => now });
        const seen = stubFetch(() => ({ status: 200, json: { heartbeatList: { '1': [{ status: 1 }] } } }));
        const first = await plugin.getActionHandlers().get('list')!({}, {});
        expect(first.count).toBe(2);
        expect(first.options.map((o: any) => o.value)).toEqual(['nas', 'kuma-home']);
        expect(first.widget).toMatchObject({ kind: 'list', value: '2/2 up' });
        const callsAfterFirst = seen.length;
        expect(callsAfterFirst).toBeGreaterThan(0);

        // Within intervalSec=60 nothing is re-probed.
        now = 30_000;
        await plugin.getActionHandlers().get('list')!({}, {});
        expect(seen.length).toBe(callsAfterFirst);

        // After the interval, monitors are probed again.
        now = 61_000;
        await plugin.getActionHandlers().get('list')!({}, {});
        expect(seen.length).toBeGreaterThan(callsAfterFirst);
    });
});
