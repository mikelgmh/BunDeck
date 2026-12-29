/**
 * lights.plugin.test.ts — Fachada `lights` (item 259, L3) con drivers falsos
 * y ejecutor interno simulado: sin red, sin hardware, sin tocar otros plugins.
 */
import { describe, it, expect } from 'bun:test';
import { LightsPlugin, parseManualAddresses, kelvinToTapoTemp } from '../plugins/lights.plugin';
import type { LightDriver, LightState, LightTarget } from '../plugins/lights/drivers/types';
import { SmartHomeLanWatcher, collectSmartHomeTargets } from '../plugins/smarthome-lan-watcher';

class FakeDriver implements LightDriver {
    brand: string;
    calls: Array<{ op: string; args: any[] }> = [];
    state: LightState = { on: true, level: 0.8, colorHex: '#ff8800', kelvin: null, effect: null };
    discovered: any[] = [];
    constructor(brand: string) { this.brand = brand; }
    capabilities() { return { switch: true, brightness: true, color: true, white: true, effects: true, scenes: false, paint: false }; }
    async discover() { this.calls.push({ op: 'discover', args: [] }); return this.discovered; }
    async getState(_l: LightTarget) { this.calls.push({ op: 'getState', args: [] }); return this.state; }
    async setPower(_l: LightTarget, on: boolean) { this.calls.push({ op: 'setPower', args: [on] }); this.state = { ...this.state, on }; }
    async setBrightness(_l: LightTarget, level: number) { this.calls.push({ op: 'setBrightness', args: [level] }); this.state = { ...this.state, level, on: level > 0 }; }
    async setColor(_l: LightTarget, c: any) { this.calls.push({ op: 'setColor', args: [c] }); }
    async setWhite(_l: LightTarget, k: number) { this.calls.push({ op: 'setWhite', args: [k] }); }
    async applyEffect(_l: LightTarget, e: string) { this.calls.push({ op: 'applyEffect', args: [e] }); }
    async paint() { throw new Error('no paint'); }
}

function memCtx(settings: Record<string, string> = {}) {
    const store = new Map(Object.entries(settings));
    return {
        store,
        log: () => {},
        getSetting: (k: string) => store.get(k) ?? null,
        setSetting: (k: string, v: string) => { store.set(k, v); },
        deleteSetting: (k: string) => { store.delete(k); },
    } as any;
}

function fakeExecutor() {
    const calls: Array<{ type: string; parameters: any }> = [];
    const exec = async (action: { type: string; parameters?: any }) => {
        calls.push({ type: action.type, parameters: action.parameters ?? {} });
        const p = action.parameters ?? {};
        switch (action.type) {
            case 'hue-extra.lights-list': return { lights: [{ id: '7', name: 'Hue Salón', on: true, brightness: 200 }] };
            case 'govee.devices-list': return { devices: [{ device: 'AA:BB', model: 'H6159', name: 'Tira Govee', powered: true }], options: [] };
            case 'tuya.device-list': return { options: [{ value: 'dev-tuya-1', label: 'Tuya Salón (dev-tuya-1)' }] };
            case 'tapo.device-list': return { options: [{ value: '192.168.1.80', label: 'Tapo 192.168.1.80', deviceId: 'tapo-id-1', ip: '192.168.1.80' }] };
            case 'tapo.device':
                if (p.action === 'read') return { on: true };
                return { success: true, state: p.action === 'off' ? 'off' : 'on', on: p.action !== 'off' };
            case 'tuya.device':
                if (p.action === 'read') return { on: false };
                return { success: true, state: p.action === 'off' ? 'off' : 'on' };
            default: return { success: true };
        }
    };
    return { calls, exec };
}

function makePlugin(opts: { settings?: Record<string, string> } = {}) {
    const wiz = new FakeDriver('wiz');
    wiz.discovered = [{ id: 'aabbcc112233', address: '192.168.1.40', name: 'WiZ Salon', extra: { mac: 'aabbcc112233' }, capabilities: wiz.capabilities({ id: 'x', address: 'y' }) }];
    const drivers = { wiz, lifx: new FakeDriver('lifx'), kasa: new FakeDriver('kasa'), yeelight: new FakeDriver('yeelight') };
    for (const b of ['lifx', 'kasa', 'yeelight'] as const) (drivers[b] as FakeDriver).discovered = [];
    const { calls, exec } = fakeExecutor();
    const published: Array<{ name: string; value: unknown }> = [];
    const ctx = memCtx({
        addresses: 'wiz:192.168.1.40\ntuya:dev-tuya-1\nhue:7\nshelly:192.168.1.90',
        scanOnStart: 'false',
        ...(opts.settings ?? {}),
    });
    const plugin = new LightsPlugin(ctx, {
        drivers,
        executor: exec,
        settingsReader: (pluginId, key) => (pluginId === 'wled' && key === 'host' ? '192.168.1.70' : null),
        publishVar: (name, value) => { published.push({ name, value }); },
    });
    return { plugin, wiz, calls, published, ctx, drivers };
}

describe('lights facade: registro y vocabulario', () => {
    it('parseManualAddresses y mapeos kelvin puros', () => {
        expect(parseManualAddresses('wiz:192.168.1.40\n# comentario\n\nlifx:10.0.0.2:aa-bb')).toEqual([
            { brand: 'wiz', address: '192.168.1.40', extra: '' },
            { brand: 'lifx', address: '10.0.0.2', extra: 'aa-bb' },
        ]);
        expect(kelvinToTapoTemp(2500)).toBe(0);
        expect(kelvinToTapoTemp(6500)).toBe(1000);
        expect(kelvinToTapoTemp(4500)).toBe(500);
    });

    it('list construye el registro: manuales + settings ajenos + enumeración delegada', async () => {
        const { plugin } = makePlugin();
        const res = await plugin.getActionHandlers().get('list')!({}, {});
        const keys = res.lights.map((l: any) => l.key);
        expect(keys).toContain('wiz-192168140');
        expect(keys).toContain('tuya-devtuya1');
        expect(keys).toContain('hue-7');
        expect(keys).toContain('wled-192168170');
        expect(keys).toContain('govee-aabb'); // slug de AA:BB
        expect(keys).toContain('tapo-tapoid1');
        const govee = res.lights.find((l: any) => l.brand === 'govee');
        expect(govee.capabilities.white).toBe(false);
        expect(res.options.length).toBe(res.count);
        expect(res.groups.some((g: any) => g.value === 'all')).toBe(true);
    });

    it('detectado incorpora lo descubierto por drivers nuevos al registro', async () => {
        const { plugin } = makePlugin();
        const res = await plugin.getActionHandlers().get('detected')!({}, {});
        expect(res.lights.some((l: any) => l.key === 'wiz-aabbcc112233')).toBe(true);
    });

    it('color delega en tapo.device con colorHex y publica vars normalizadas', async () => {
        const { plugin, calls, published } = makePlugin({ settings: { addresses: 'tapo:192.168.1.80' } });
        const list = await plugin.getActionHandlers().get('list')!({}, {});
        const tapo = list.lights.find((l: any) => l.brand === 'tapo');
        calls.length = 0;
        await plugin.getActionHandlers().get('color')!({ light: tapo.key, colorHex: '#ff0000' }, {});
        const call = calls.find((c) => c.type === 'tapo.device' && c.parameters.action === 'color');
        expect(call).toBeTruthy();
        expect(call!.parameters.colorHex).toBe('#ff0000');
        expect(published.some((p) => p.name.startsWith('lights_tapo') && p.name.endsWith('_on'))).toBe(true);
    });

    it('toggle de grupo all: si alguna está encendida, apaga todas', async () => {
        const { plugin, wiz, calls } = makePlugin({ settings: { addresses: 'wiz:192.168.1.40' } });
        wiz.state = { on: true, level: 0.5, colorHex: null, kelvin: null, effect: null };
        const res = await plugin.getActionHandlers().get('light')!({ light: 'all', mode: 'toggle' }, {});
        expect(res.mode).toBe('off');
        expect(wiz.calls.some((c) => c.op === 'setPower' && c.args[0] === false)).toBe(true);
        expect(calls.some((c) => c.type === 'tuya.device' && c.parameters.action === 'off')).toBe(true);
    });

    it('errores accionables por capacidad: color en shelly, white en govee, paint en wiz', async () => {
        const { plugin } = makePlugin();
        const handlers = plugin.getActionHandlers();
        await expect(handlers.get('color')!({ light: 'shelly-192168190', colorHex: '#ff0000' }, {})).rejects.toThrow(/no tiene color/);
        const list = await handlers.get('list')!({}, {});
        const govee = list.lights.find((l: any) => l.brand === 'govee');
        await expect(handlers.get('white')!({ light: govee.key, kelvin: 2700 }, {})).rejects.toThrow(/no tiene blanco/);
        await expect(handlers.get('paint')!({ light: 'wiz-192168140', colors: ['#ff0000', '#00ff00'] }, {})).rejects.toThrow(/no soporta paint/);
    });

    it('brightness (control 0..1) y set-brightness delegan con nivel normalizado', async () => {
        const { plugin, wiz } = makePlugin({ settings: { addresses: 'wiz:192.168.1.40' } });
        const h = plugin.getActionHandlers();
        await h.get('brightness')!({ light: 'wiz-192168140', value: 0.5 }, {});
        expect(wiz.calls.some((c) => c.op === 'setBrightness' && c.args[0] === 0.5)).toBe(true);
        await expect(h.get('brightness')!({ light: 'wiz-192168140', value: 2 }, {})).rejects.toThrow(/0 a 1/);
        await h.get('set-brightness')!({ light: 'wiz-192168140', percent: 25 }, {});
        expect(wiz.calls.some((c) => c.op === 'setBrightness' && c.args[0] === 0.25)).toBe(true);
    });

    it('rename persiste el alias en settings de la fachada', async () => {
        const { plugin, ctx } = makePlugin({ settings: { addresses: 'wiz:192.168.1.40' } });
        const h = plugin.getActionHandlers();
        await h.get('list')!({}, {});
        const res = await h.get('rename')!({ light: 'wiz-192168140', name: 'Luz del salón' }, {});
        expect(res.name).toBe('Luz del salón');
        expect(JSON.parse(ctx.store.get('aliases') ?? '{}')['wiz-192168140']).toBe('Luz del salón');
        const list = await h.get('list')!({}, {});
        expect(list.lights.find((l: any) => l.key === 'wiz-192168140').name).toBe('Luz del salón');
    });

    it('scene solo vale para Hue; effect ambiente común aplica color+nivel en wiz', async () => {
        const { plugin, wiz, calls } = makePlugin({ settings: { addresses: 'wiz:192.168.1.40' } });
        const h = plugin.getActionHandlers();
        await h.get('scene')!({ scene: 'escena-1' }, {});
        expect(calls.some((c) => c.type === 'hue-extra.scene' && c.parameters.sceneId === 'escena-1')).toBe(true);
        await h.get('effect')!({ light: 'wiz-192168140', effect: 'relax', speed: 'normal' }, {});
        expect(wiz.calls.some((c) => c.op === 'setWhite' && c.args[0] === 2700)).toBe(true);
    });
});

describe('lights facade: flash con snapshot/restore', () => {
    it('wiz con estado completo: parpadea y restaura color+nivel', async () => {
        const { plugin, wiz } = makePlugin({ settings: { addresses: 'wiz:192.168.1.40' } });
        wiz.state = { on: true, level: 0.8, colorHex: '#ff8800', kelvin: null, effect: null };
        const res = await plugin.getActionHandlers().get('flash')!({ light: 'wiz-192168140', colorHex: '#ff0000', times: 2 }, {});
        expect(res.lights).toEqual(['wiz-192168140']);
        const ops = wiz.calls.map((c) => c.op);
        expect(ops.filter((o) => o === 'setColor').length).toBeGreaterThanOrEqual(2);
        expect(wiz.calls.some((c) => c.op === 'setBrightness' && c.args[0] === 0.05)).toBe(true);
        expect(wiz.calls.some((c) => c.op === 'setBrightness' && c.args[0] === 0.8)).toBe(true);
    });

    it('tapo sin nivel en lectura: error accionable y NO parpadea', async () => {
        const { plugin, calls } = makePlugin({ settings: { addresses: 'tapo:192.168.1.80' } });
        const h = plugin.getActionHandlers();
        const list = await h.get('list')!({}, {});
        const tapo = list.lights.find((l: any) => l.brand === 'tapo');
        calls.length = 0;
        await expect(h.get('flash')!({ light: tapo.key, colorHex: '#ff0000', times: 3 }, {})).rejects.toThrow(/no se pudo leer el estado completo/);
        expect(calls.some((c) => c.parameters?.action === 'color')).toBe(false);
    });
});

describe('lights facade: manifiesto', () => {
    it('declara el vocabulario §3.2 con handlers para todas', () => {
        const { plugin } = makePlugin();
        const m = plugin.getManifest();
        expect(m.id).toBe('lights');
        const ids = m.actions.map((a: any) => a.id).sort();
        expect(ids).toEqual(['brightness', 'color', 'detected', 'effect', 'effects', 'flash', 'light', 'list', 'paint', 'rename', 'scene', 'set-brightness', 'white']);
        const handlers = plugin.getActionHandlers();
        for (const id of ids) expect(handlers.has(id)).toBe(true);
    });
});

describe('smarthome watcher: integración lights', () => {
    it('collectSmartHomeTargets reconoce botones lights.* concretos con var por key', () => {
        const db = {
            getProfiles: () => [{ id: 'p1' }],
            getPagesByProfile: () => [{ id: 'pg1' }],
            getButtonsByPage: () => [{ data: { actions: [{ type: 'lights.light', parameters: { light: 'wiz-aabbcc112233', mode: 'toggle' } }, { type: 'lights.light', parameters: { light: 'all', mode: 'on' } }] } }],
        };
        const targets = collectSmartHomeTargets(db);
        const t = targets.find((x) => x.integration === 'lights');
        expect(t).toBeTruthy();
        expect(t!.varName).toBe('lights_wiz_aabbcc112233_on');
        expect(t!.basePollMs).toBe(15000);
    });

    it('syncTarget publica on + level + look con diff y backoff del watcher', async () => {
        const published: Array<{ name: string; value: unknown }> = [];
        const rich: Array<{ varName: string }> = [];
        const watcher = new SmartHomeLanWatcher({
            autoPoll: false,
            timers: false,
            richReaderLights: async () => ({ on: true, level: 0.5, look: '#ff8800' }),
            publish: (name, value) => { published.push({ name, value }); },
            publishRich: (target, state) => { rich.push({ varName: target.varName }); void state; },
        } as any);
        const target: any = {
            key: 'lights:wiz-aabbcc112233', integration: 'lights', varName: 'lights_wiz_aabbcc112233_on',
            params: { light: 'wiz-aabbcc112233' }, basePollMs: 15000, nextDue: 0, failures: 0, lastError: null,
        };
        const first = await watcher.syncTarget(target, 1000);
        expect(first).toBe(true);
        expect(published).toEqual([{ name: 'lights_wiz_aabbcc112233_on', value: true }]);
        expect(rich.length).toBe(1);
        const second = await watcher.syncTarget(target, 2000);
        expect(second).toBe(false);
        expect(published.length).toBe(1);
    });
});
