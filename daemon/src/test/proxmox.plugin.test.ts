/**
 * proxmox.plugin.test.ts — Proxmox VE API token calls:
 * headers, guest parsing, power/status endpoints and error mapping
 * with stubbed fetch. Never touches the real network or the user's
 * data dir.
 */
import { describe, it, expect, afterEach, beforeAll, beforeEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-proxmox-test-'));
process.env.BUNDECK_DATA_DIR = TMP;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase } from '../db';
import { getNativeManifests } from '../plugins/index';
import { validateManifest } from '../plugin-system/validator';
import { resetVariableStore, getVariableStore } from '../variables/store';

import {
    ProxmoxPlugin,
    normalizeBaseUrl,
    pveAuthHeader,
    proxmoxVarName,
    parseGuestRef,
    parseGuests,
    parseNodes,
} from '../plugins/proxmox.plugin';

const SETTINGS = {
    baseUrl: 'https://192.168.1.10:8006',
    tokenId: 'homelab@pve!bundeck',
    tokenSecret: 's3cr3t-value',
};

function memContext(settings: Record<string, string> = SETTINGS) {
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

function stubFetch(handler: (url: string, init: any) => { status: number; json?: any }) {
    const seen: Array<{ url: string; init: any }> = [];
    (globalThis as any).fetch = async (url: string, init: any) => {
        seen.push({ url, init });
        const res = handler(url, init);
        return new Response(JSON.stringify(res.json ?? {}), { status: res.status, headers: { 'Content-Type': 'application/json' } });
    };
    return seen;
}

const NODES_JSON = { data: [{ node: 'pve', status: 'online' }, { node: 'pve2', status: 'offline' }] };
const RESOURCES_JSON = {
    data: [
        { vmid: 100, type: 'qemu', name: 'nas-vm', node: 'pve', status: 'running' },
        { vmid: 101, type: 'lxc', name: 'dns', node: 'pve2', status: 'stopped' },
        { vmid: 102, type: 'storage', name: 'pool', node: 'pve', status: 'available' },
    ],
};

// ---------- pure helpers ----------

describe('proxmox: pure helpers', () => {
    it('normalizes base URL and builds the PVEAPIToken header', () => {
        expect(normalizeBaseUrl('192.168.1.10:8006')).toBe('https://192.168.1.10:8006');
        expect(normalizeBaseUrl('https://192.168.1.10:8006/')).toBe('https://192.168.1.10:8006');
        expect(() => normalizeBaseUrl('')).toThrow(/baseUrl.*ajustes del plugin Proxmox/);
        expect(pveAuthHeader('homelab@pve!bundeck', 's3cr3t')).toBe('PVEAPIToken=homelab@pve!bundeck=s3cr3t');
        expect(() => pveAuthHeader('bad-format', 'x')).toThrow(/user@realm!tokenid/);
        expect(() => pveAuthHeader('', '')).toThrow(/tokenId.*tokenSecret/);
    });

    it('parses guest refs and resource payloads', () => {
        expect(parseGuestRef('pve/qemu/100')).toEqual({ node: 'pve', type: 'qemu', vmid: 100 });
        expect(parseGuestRef('lxc-101@pve2')).toEqual({ node: 'pve2', type: 'lxc', vmid: 101 });
        expect(parseGuestRef('qemu/100')).toBeNull();
        expect(parseGuestRef('')).toBeNull();
        expect(proxmoxVarName('qemu', 100)).toBe('proxmox_qemu_100_status');
        const guests = parseGuests(RESOURCES_JSON);
        expect(guests).toHaveLength(2); // storage filtered out
        expect(guests[0]).toMatchObject({ node: 'pve', type: 'qemu', vmid: 100, name: 'nas-vm', status: 'running' });
        expect(parseNodes(NODES_JSON)).toEqual([
            { node: 'pve', status: 'online' },
            { node: 'pve2', status: 'offline' },
        ]);
        expect(parseGuests(null)).toEqual([]);
    });
});

// ---------- registration ----------

describe('proxmox: registration', () => {
    it('manifest is registered and valid, secret setting flagged', () => {
        const manifests = getNativeManifests() as any[];
        expect(manifests.map((m) => m.id)).toContain('proxmox');
        const manifest = manifests.find((m) => m.id === 'proxmox');
        expect(validateManifest(manifest).errors).toEqual([]);
        expect(manifest.settingsSchema.properties.tokenSecret.secret).toBe(true);
        const plugin = new ProxmoxPlugin(memContext());
        const handlers = plugin.getActionHandlers();
        for (const a of ['guests', 'status', 'power']) expect(handlers.has(a)).toBe(true);
        const power = plugin.getManifest().actions.find((a: any) => a.id === 'power');
        expect(power.optionsFrom).toMatchObject({ field: 'guest', sourceAction: 'guests' });
        expect(() => plugin.dispose()).not.toThrow();
    });

    it('missing settings produce an actionable error', async () => {
        const plugin = new ProxmoxPlugin(memContext({}));
        stubFetch(() => ({ status: 200, json: { data: [] } }));
        await expect(plugin.getActionHandlers().get('guests')!({}, {}))
            .rejects.toThrow(/baseUrl.*ajustes del plugin Proxmox/);
        const noToken = new ProxmoxPlugin(memContext({ baseUrl: SETTINGS.baseUrl }));
        await expect(noToken.getActionHandlers().get('guests')!({}, {}))
            .rejects.toThrow(/tokenId.*tokenSecret/);
    });
});

// ---------- actions ----------

describe('proxmox: actions', () => {
    it('guests lists nodes+guests with the PVEAPIToken header and publishes statuses', async () => {
        const plugin = new ProxmoxPlugin(memContext());
        const seen = stubFetch((url) => url.includes('/nodes')
            ? { status: 200, json: NODES_JSON }
            : { status: 200, json: RESOURCES_JSON });
        const res = await plugin.getActionHandlers().get('guests')!({}, {});
        expect(res).toMatchObject({ success: true, count: 2, running: 1 });
        expect(res.guests[0]).toMatchObject({ name: 'nas-vm', vmid: 100, status: 'running' });
        expect(res.options[0]).toMatchObject({ value: 'pve/qemu/100' });
        for (const call of seen) {
            expect(call.init.headers.Authorization).toBe('PVEAPIToken=homelab@pve!bundeck=s3cr3t-value');
        }
        expect(seen.some((c) => c.url.endsWith('/api2/json/cluster/resources?type=vm'))).toBe(true);
        expect(getVariableStore().get('proxmox_qemu_100_status')?.value).toBe('running');
        expect(getVariableStore().get('proxmox_lxc_101_status')?.value).toBe('stopped');
    });

    it('status by typed params and by guest picker value', async () => {
        const plugin = new ProxmoxPlugin(memContext());
        const seen = stubFetch(() => ({ status: 200, json: { data: { status: 'running', name: 'nas-vm', cpu: 0.12, uptime: 3600 } } }));
        const byParams = await plugin.getActionHandlers().get('status')!({ node: 'pve', type: 'qemu', id: 100 }, {});
        expect(byParams).toMatchObject({ node: 'pve', type: 'qemu', vmid: 100, status: 'running', state: 'running' });
        expect(seen[0].url).toBe('https://192.168.1.10:8006/api2/json/nodes/pve/qemu/100/status/current');
        expect(seen[0].init.method).toBe('GET');

        const byGuest = await plugin.getActionHandlers().get('status')!({ guest: 'pve/qemu/100' }, {});
        expect(byGuest).toMatchObject({ vmid: 100, status: 'running' });
        expect(getVariableStore().get('proxmox_qemu_100_status')?.value).toBe('running');
    });

    it('power posts to the action endpoint and refreshes status', async () => {
        const plugin = new ProxmoxPlugin(memContext());
        const seen = stubFetch((url, init) => init?.method === 'POST'
            ? { status: 200, json: { data: 'UPID:pve:0001' } }
            : { status: 200, json: { data: { status: 'running' } } });
        const res = await plugin.getActionHandlers().get('power')!({ node: 'pve', type: 'qemu', id: 100, action: 'start' }, {});
        expect(res).toMatchObject({ success: true, action: 'start', upid: 'UPID:pve:0001', status: 'running' });
        const post = seen.find((c) => c.init?.method === 'POST');
        expect(post!.url).toBe('https://192.168.1.10:8006/api2/json/nodes/pve/qemu/100/status/start');
        expect(post!.init.headers.Authorization).toBe('PVEAPIToken=homelab@pve!bundeck=s3cr3t-value');
    });

    it('power with action=status only reads', async () => {
        const plugin = new ProxmoxPlugin(memContext());
        const seen = stubFetch(() => ({ status: 200, json: { data: { status: 'stopped' } } }));
        const res = await plugin.getActionHandlers().get('power')!({ guest: 'lxc-101@pve2', action: 'status' }, {});
        expect(res).toMatchObject({ action: 'status', status: 'stopped', vmid: 101 });
        expect(seen.every((c) => c.init?.method === 'GET')).toBe(true);
    });

    it('maps 401/403 to an actionable token error, 404 to not-found', async () => {
        const plugin = new ProxmoxPlugin(memContext());
        stubFetch(() => ({ status: 401, json: { message: 'invalid token' } }));
        await expect(plugin.getActionHandlers().get('guests')!({}, {}))
            .rejects.toThrow(/Token de Proxmox sin permisos o inválido/);
        stubFetch(() => ({ status: 403, json: {} }));
        await expect(plugin.getActionHandlers().get('guests')!({}, {}))
            .rejects.toThrow(/sin permisos o inválido/);
        stubFetch(() => ({ status: 404, json: {} }));
        await expect(plugin.getActionHandlers().get('status')!({ node: 'pve', type: 'qemu', id: 999 }, {}))
            .rejects.toThrow(/404 \(no encontrado\)/);
    });

    it('validates target and power action', async () => {
        const plugin = new ProxmoxPlugin(memContext());
        stubFetch(() => ({ status: 200, json: {} }));
        await expect(plugin.getActionHandlers().get('status')!({}, {}))
            .rejects.toThrow(/Indica el invitado/);
        await expect(plugin.getActionHandlers().get('power')!({ node: 'pve', type: 'qemu', id: 100, action: 'explode' }, {}))
            .rejects.toThrow(/Acción de energía no válida/);
        await expect(plugin.getActionHandlers().get('status')!({ node: 'pve', type: 'banana', id: 100 }, {}))
            .rejects.toThrow(/Indica el invitado/);
    });
});
