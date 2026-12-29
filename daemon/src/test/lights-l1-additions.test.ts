/**
 * lights-l1-additions.test.ts — Mejoras aditivas L1 (item 259): hue white/colorHex,
 * govee devices-list/toggle-real, nanoleaf color/scenes-list, wled palette/white/
 * nightlight/sync. Todo con fetch mockeado: sin red ni hardware.
 */
import { describe, it, expect, afterEach } from 'bun:test';
import { HueExtraPlugin, kelvinToMirek, hexToHueSat } from '../plugins/hue-extra.plugin';
import { GoveePlugin, parseGoveeDevices, parseGoveePowered } from '../plugins/govee.plugin';
import { NanoleafPlugin } from '../plugins/nanoleaf.plugin';
import { WledPlugin, buildStateBody, kelvinToRgb } from '../plugins/wled.plugin';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; delete process.env.GOVEE_API_BASE; });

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

const bodyOf = (call: { init: any }) => JSON.parse(call.init.body);

describe('L1 hue-extra: white + colorHex', () => {
    it('kelvinToMirek convierte y limita al rango ct del puente v1', () => {
        expect(kelvinToMirek(2700)).toBe(370);
        expect(kelvinToMirek(6500)).toBe(154);
        expect(kelvinToMirek(2000)).toBe(500);
        expect(() => kelvinToMirek('x')).toThrow(/kelvin/);
    });

    it('hexToHueSat mapea #rrggbb al espacio hue/sat de la API v1', () => {
        expect(hexToHueSat('#ff0000')).toEqual({ hue: 0, sat: 254 });
        expect(hexToHueSat('#00ff00')).toEqual({ hue: 21845, sat: 254 });
        expect(() => hexToHueSat('red')).toThrow(/#rrggbb/);
    });

    it('white 2700 envia ct=370 con on:true', async () => {
        const seen = stubFetch(() => ({ status: 200, json: [{ success: true }] }));
        const h = new HueExtraPlugin(memCtx()).getActionHandlers();
        const res = await h.get('white')!({ bridgeIp: '192.168.1.9', apiKey: 'k', lightId: '3', kelvin: 2700 }, {});
        expect(res).toMatchObject({ success: true, kelvin: 2700, ct: 370 });
        expect(seen[0].url).toBe('http://192.168.1.9/api/k/lights/3/state');
        expect(bodyOf(seen[0])).toEqual({ on: true, ct: 370 });
    });

    it('white rechaza kelvin fuera de rango antes de tocar la red', async () => {
        const h = new HueExtraPlugin(memCtx()).getActionHandlers();
        await expect(h.get('white')!({ bridgeIp: '192.168.1.9', apiKey: 'k', lightId: '3', kelvin: 900 }, {})).rejects.toThrow(/2000 y 6500/);
    });

    it('color con colorHex manda sobre hue/sat viejos; sin colorHex el comportamiento es el de siempre', async () => {
        const seen = stubFetch(() => ({ status: 200, json: [{ success: true }] }));
        const h = new HueExtraPlugin(memCtx()).getActionHandlers();
        await h.get('color')!({ bridgeIp: '192.168.1.9', apiKey: 'k', lightId: '1', hue: 100, saturation: 10, colorHex: '#ff0000' }, {});
        expect(bodyOf(seen[0])).toEqual({ on: true, hue: 0, sat: 254 });
        await h.get('color')!({ bridgeIp: '192.168.1.9', apiKey: 'k', lightId: '1', hue: 46920, saturation: 200 }, {});
        expect(bodyOf(seen[1])).toEqual({ on: true, hue: 46920, sat: 200 });
        await expect(h.get('color')!({ bridgeIp: '192.168.1.9', apiKey: 'k', lightId: '1' }, {})).rejects.toThrow(/Matiz no válido/);
    });
});

describe('L1 govee: devices-list + toggle real', () => {
    it('parsea dispositivos en sus formas data/devices y el powered de estado', () => {
        expect(parseGoveeDevices({ data: [{ device: 'AA:1', model: 'H6159', deviceName: 'Tira', properties: { powered: true } }] }))
            .toEqual([{ device: 'AA:1', model: 'H6159', name: 'Tira', powered: true }]);
        expect(parseGoveeDevices(null)).toEqual([]);
        expect(parseGoveePowered({ data: { properties: { powered: false } } })).toBe(false);
        expect(parseGoveePowered({ data: { properties: { onOff: 1 } } })).toBe(null);
        expect(parseGoveePowered({})).toBe(null);
    });

    it('devices-list pide /v1/devices con la key y devuelve options para el picker', async () => {
        const seen = stubFetch(() => ({ status: 200, json: { data: [{ device: 'AA:1', model: 'H6159', deviceName: 'Salón', properties: { powered: true } }] } }));
        const g = new GoveePlugin(memCtx()).getActionHandlers();
        const res = await g.get('devices-list')!({ apiKey: 'clave' }, {});
        expect(res.count).toBe(1);
        expect(res.options[0]).toMatchObject({ value: 'AA:1', model: 'H6159' });
        expect(seen[0].url).toContain('/v1/devices');
        expect(seen[0].init.headers['Govee-API-Key']).toBe('clave');
    });

    it('toggle lee el estado y solo entonces invierte; si la lectura falla, error sin invertir', async () => {
        const seen = stubFetch((url, init) => {
            if (url.includes('/state')) return { status: 200, json: { data: { properties: { powered: true } } } };
            return { status: 200, json: {} };
        });
        const g = new GoveePlugin(memCtx()).getActionHandlers();
        const res = await g.get('toggle')!({ apiKey: 'k', device: 'AA:1', model: 'H6159', action: 'toggle' }, {});
        expect(res.state).toBe('off');
        expect(seen.some((s) => s.url.includes('/state'))).toBe(true);
        const put = seen.find((s) => s.init?.method === 'PUT')!;
        expect(JSON.parse(put.init.body).cmd).toEqual({ name: 'turn', value: 'off' });

        stubFetch((url) => url.includes('/state') ? { status: 500, json: {}, text: 'boom' } : { status: 200, json: {} });
        await expect(g.get('toggle')!({ apiKey: 'k', device: 'AA:1', model: 'H6159', action: 'toggle' }, {})).rejects.toThrow(/No se pudo leer el estado/);
    });

    it('toggle/on/off viejos siguen funcionando sin leer estado', async () => {
        const seen = stubFetch(() => ({ status: 200, json: {} }));
        const g = new GoveePlugin(memCtx()).getActionHandlers();
        const res = await g.get('toggle')!({ apiKey: 'k', device: 'AA:1', model: 'H6159', action: 'on' }, {});
        expect(res.state).toBe('on');
        expect(seen.length).toBe(1);
    });
});

describe('L1 nanoleaf: color + scenes-list', () => {
    const ctx = () => memCtx({ nanoleafHost: '192.168.1.60', token: 'tok' });

    it('color envia hue/sat al PUT /state y valida rangos', async () => {
        const seen = stubFetch(() => ({ status: 204, text: '' }));
        const n = new NanoleafPlugin(ctx()).getActionHandlers();
        const res = await n.get('nanoleaf')!({ action: 'color', hue: 210, saturation: 80 }, {});
        expect(res).toMatchObject({ success: true, state: 'on', hue: 210, saturation: 80 });
        expect(bodyOf(seen[0])).toEqual({ on: { value: true }, hue: { value: 210 }, sat: { value: 80 } });
        await expect(n.get('nanoleaf')!({ action: 'color', hue: 400 }, {})).rejects.toThrow(/0 to 360/);
    });

    it('scenes-list devuelve effectsList como options', async () => {
        stubFetch(() => ({ status: 200, json: { effects: { effectsList: ['Fireworks', 'Rainbow'], select: 'Fireworks' } } }));
        const n = new NanoleafPlugin(ctx()).getActionHandlers();
        const res = await n.get('scenes-list')!({}, {});
        expect(res.scenes).toEqual(['Fireworks', 'Rainbow']);
        expect(res.options).toEqual([{ value: 'Fireworks', label: 'Fireworks' }, { value: 'Rainbow', label: 'Rainbow' }]);
    });
});

describe('L1 wled: palette/white/nightlight/sync', () => {
    it('buildStateBody extiende sin tocar los bodies existentes', () => {
        expect(buildStateBody({ paletteId: 7, segmentId: 1 })).toEqual({ seg: [{ id: 1, pal: 7 }] });
        expect(buildStateBody({ whiteKelvin: 2700 })).toEqual({ seg: [{ col: [kelvinToRgb(2700)], fx: 0 }] });
        expect(buildStateBody({ nightlight: { on: true, dur: 45 } })).toEqual({ nl: { on: true, dur: 45, mode: 1, tbri: 0 } });
        expect(buildStateBody({ nightlight: { on: false } })).toEqual({ nl: { on: false } });
        expect(buildStateBody({ syncSend: true })).toEqual({ udpn: { send: true } });
        expect(() => buildStateBody({ paletteId: 999 })).toThrow(/palette/);
        expect(() => buildStateBody({ nightlight: { on: true, dur: 0 } })).toThrow(/duration/);
        expect(kelvinToRgb(6500)[0]).toBeGreaterThanOrEqual(kelvinToRgb(2700)[0]);
    });

    it('las 4 acciones postean el body esperado', async () => {
        const seen = stubFetch(() => ({ status: 200, json: {} }));
        const w = new WledPlugin(memCtx()).getActionHandlers();
        await w.get('palette')!({ host: '192.168.1.70', paletteId: 3 }, {});
        expect(bodyOf(seen[0])).toEqual({ on: true, seg: [{ id: 0, pal: 3 }] });
        await w.get('white')!({ host: '192.168.1.70', kelvin: 2700, segmentId: 2 }, {});
        expect(bodyOf(seen[1]).seg[0]).toMatchObject({ id: 2, fx: 0 });
        expect(bodyOf(seen[1]).seg[0].col[0]).toEqual(kelvinToRgb(2700));
        await w.get('nightlight')!({ host: '192.168.1.70', on: true, dur: 15 }, {});
        expect(bodyOf(seen[2])).toEqual({ nl: { on: true, dur: 15, mode: 1, tbri: 0 } });
        await w.get('sync')!({ host: '192.168.1.70', action: 'on' }, {});
        expect(bodyOf(seen[3])).toEqual({ udpn: { send: true } });
    });

    it('sync toggle lee udpn.send antes de invertir', async () => {
        const seen = stubFetch((url, init) =>
            (init?.method ?? 'GET') === 'GET'
                ? { status: 200, json: { on: true, udpn: { send: true }, seg: [] } }
                : { status: 200, json: {} });
        const w = new WledPlugin(memCtx()).getActionHandlers();
        const res = await w.get('sync')!({ host: '192.168.1.70', action: 'toggle' }, {});
        expect(res.sync).toBe(false);
        const post = seen.find((s) => s.init?.method === 'POST')!;
        expect(JSON.parse(post.init.body)).toEqual({ udpn: { send: false } });
    });
});
