/**
 * lights-drivers.test.ts — Drivers nuevos de la fachada (item 259, L2):
 * WiZ/LIFX/Kasa/Yeelight con transportes falsos (sin red ni hardware).
 * Se verifican builders/parsers puros y el cableado exchange/send.
 */
import { describe, it, expect } from 'bun:test';
import { WizDriver, buildWizPacket, buildWizSetParams, parseWizPilot, wizStateFromPilot, wizCapabilities, WIZ_PORT } from '../plugins/lights/drivers/wiz';
import { LifxDriver, buildLifxPacket, buildSetColorPayload, buildSetPowerPayload, buildSetZonesPayload, parseLifxState, LifxType, LIFX_PORT } from '../plugins/lights/drivers/lifx';
import { KasaDriver, seal, unseal, buildKasaLightState, parseKasaSysinfo, kasaCapabilities } from '../plugins/lights/drivers/kasa';
import { YeelightDriver, buildSsdpSearch, parseSsdpResponse, buildYeelightCommand, buildYeelightFlowFrames } from '../plugins/lights/drivers/yeelight';
import type { UdpTransport } from '../plugins/lights/drivers/udp';

function fakeUdp(handler: (packets: Array<{ data: Buffer; address: string; port: number }>) => Array<{ data: Buffer; from: string; fromPort: number }>) {
    const sent: Array<{ data: Buffer; address: string; port: number }> = [];
    const transport: UdpTransport = {
        async exchange(packets) {
            sent.push(...packets);
            return handler(packets).map((r) => ({ ...r, address: r.from, port: r.fromPort }));
        },
        async send(packets) { sent.push(...packets); },
    };
    return { sent, transport };
}

const jsonReply = (obj: any, from: string, fromPort: number) => ({ data: Buffer.from(JSON.stringify(obj), 'utf8'), from, fromPort });

describe('wiz driver', () => {
    it('builders puros: setPilot con dimming/rgb/temp y parse de getPilot', () => {
        expect(JSON.parse(buildWizPacket('getPilot').toString())).toEqual({ method: 'getPilot', params: {} });
        expect(buildWizSetParams({ level: 0.5 })).toEqual({ state: true, dimming: 50 });
        expect(buildWizSetParams({ level: 0 })).toEqual({ state: true, dimming: 10 });
        expect(buildWizSetParams({ color: { r: 1, g: 2, b: 3 } })).toEqual({ state: true, r: 1, g: 2, b: 3 });
        expect(buildWizSetParams({ kelvin: 99999 })).toEqual({ state: true, temp: 6500 });
        expect(buildWizSetParams({ on: false })).toEqual({ state: false });
        const pilot = parseWizPilot({ result: { mac: 'AABBCC112233', state: true, dimming: 80, r: 255, g: 0, b: 0 } });
        expect(pilot?.mac).toBe('AABBCC112233');
        expect(wizStateFromPilot(pilot!)).toMatchObject({ on: true, level: 0.8, colorHex: '#ff0000' });
        expect(parseWizPilot({})).toBeNull();
        expect(wizCapabilities('TW_RGB').color).toBe(true);
        expect(wizCapabilities('TW').color).toBe(false);
        expect(wizCapabilities('TW').white).toBe(true);
    });

    it('discover agrupa por mac y pide el modelo; getState/setColor usan el puerto 38899', async () => {
        const { sent, transport } = fakeUdp((packets) => {
            const first = packets[0];
            const msg = JSON.parse(first.data.toString());
            if (msg.method === 'getPilot') {
                return [jsonReply({ method: 'getPilot', result: { mac: 'AABBCC112233', state: true, dimming: 60 } }, '192.168.1.40', WIZ_PORT)];
            }
            if (msg.method === 'getSystemConfig') return [jsonReply({ result: { moduleName: 'TW_RGB' } }, '192.168.1.40', WIZ_PORT)];
            return [];
        });
        const driver = new WizDriver({ transport });
        const found = await driver.discover();
        expect(found).toHaveLength(1);
        expect(found[0]).toMatchObject({ id: 'AABBCC112233', address: '192.168.1.40' });
        expect(found[0].capabilities.color).toBe(true);

        const state = await driver.getState(found[0]);
        expect(state).toMatchObject({ on: true, level: 0.6 });
        await driver.setColor(found[0], { r: 255, g: 136, b: 0 });
        const set = sent.find((s) => JSON.parse(s.data.toString()).method === 'setPilot')!;
        expect(JSON.parse(set.data.toString()).params).toEqual({ state: true, r: 255, g: 136, b: 0 });
        expect(set.port).toBe(WIZ_PORT);
        await expect(driver.applyEffect(found[0], 'nope')).rejects.toThrow(/no está soportada/);
        await driver.applyEffect(found[0], 'Ocean');
        const eff = sent.filter((s) => JSON.parse(s.data.toString()).method === 'setPilot').pop()!;
        expect(JSON.parse(eff.data.toString()).params.sceneId).toBe(1);
    });
});

describe('lifx driver', () => {
    const mac = Buffer.from('d073d5000001', 'hex');
    function statePacket(): Buffer {
        const p = buildLifxPacket(LifxType.STATE_COLOR, Buffer.alloc(52), mac);
        p.writeUInt16LE(0, 36); // hue rojo
        p.writeUInt16LE(65535, 38); // sat
        p.writeUInt16LE(32768, 40); // bri ~50%
        p.writeUInt16LE(3500, 42);
        p.writeUInt16LE(65535, 46); // power
        Buffer.from('Salón').copy(p, 48);
        return p;
    }

    it('packets puros: cabecera, SetColor, SetPower, SetZones y parse de State', () => {
        const pkt = buildLifxPacket(LifxType.GET_COLOR, Buffer.alloc(0), Buffer.alloc(6), { tagged: true, sequence: 7 });
        expect(pkt.readUInt16LE(0)).toBe(36);
        expect(pkt.readUInt16LE(32)).toBe(101);
        expect(pkt.readUInt8(22)).toBe(7);
        expect(buildSetColorPayload({ h: 0, s: 1, b: 1, k: 3500 }).readUInt16LE(1)).toBe(0);
        expect(buildSetPowerPayload(true).readUInt16LE(0)).toBe(65535);
        const zones = buildSetZonesPayload([{ h: 120, s: 1, b: 1, k: 3500 }, { h: 240, s: 1, b: 1, k: 3500 }], 0, 1, 0);
        expect(zones.length).toBe(8 + 16);
        expect(zones.readUInt8(7)).toBe(2);
        const st = parseLifxState(statePacket());
        expect(st).toMatchObject({ mac: 'd073d5000001', power: 65535, b: 32768, label: 'Salón' });
        expect(parseLifxState(Buffer.alloc(10))).toBeNull();
    });

    it('discover/getState/paint usan 56700; applyEffect es error accionable honesto', async () => {
        const { sent, transport } = fakeUdp((packets) => {
            const kind = packets[0].data.readUInt16LE(32);
            if (kind === LifxType.GET_COLOR) return [{ data: statePacket(), from: '192.168.1.41', fromPort: LIFX_PORT }];
            if (kind === LifxType.GET_ZONES) {
                const p = buildLifxPacket(LifxType.STATE_ZONES, Buffer.alloc(16), mac);
                p.writeUInt8(4, 40);
                return [{ data: p, from: '192.168.1.41', fromPort: LIFX_PORT }];
            }
            return [];
        });
        const driver = new LifxDriver({ transport });
        const found = await driver.discover();
        expect(found).toHaveLength(1);
        expect(found[0].capabilities.paint).toBe(true);
        expect(found[0].name).toBe('Salón');
        const state = await driver.getState(found[0]);
        expect(state?.on).toBe(true);
        expect(state?.level).toBeCloseTo(0.5, 2);
        expect(state?.colorHex).toBe('#ff0000');
        await driver.setPower(found[0], false);
        await driver.paint(found[0], [{ r: 255, g: 0, b: 0 }, { r: 0, g: 0, b: 255 }], 1);
        const zonePkts = sent.filter((s) => s.data.readUInt16LE(32) === LifxType.SET_ZONES);
        expect(zonePkts.length).toBe(1);
        await expect(driver.applyEffect(found[0], 'rainbow')).rejects.toThrow(/no está soportada/);
        const bulb = { id: 'd073d5000002', address: '192.168.1.42', extra: { mac: 'd073d5000002', zonesCount: 0 } };
        await expect(driver.paint(bulb, [{ r: 1, g: 2, b: 3 }])).rejects.toThrow(/no está soportada/);
    });
});

describe('kasa driver', () => {
    it('seal/unseal son inversos y el sysinfo clasifica bombilla vs plug', () => {
        const raw = Buffer.from('{"system":{"get_sysinfo":{}}}', 'utf8');
        expect(unseal(seal(raw)).equals(raw)).toBe(true);
        const bulb = parseKasaSysinfo({ system: { get_sysinfo: { deviceId: 'dev1', alias: 'Salón', model: 'LB130', is_color: true, is_variable_color_temp: true, light_state: { on_off: 1, brightness: 80 } } } });
        expect(bulb).toMatchObject({ deviceId: 'dev1', isColor: true, isStrip: false });
        expect(kasaCapabilities(bulb!).brightness).toBe(true);
        const plug = parseKasaSysinfo({ system: { get_sysinfo: { deviceId: 'dev2', alias: 'Enchufe' } } });
        expect(kasaCapabilities(plug!)).toMatchObject({ switch: true, brightness: false, color: false });
        expect(buildKasaLightState({ on: true, level: 0.5 })).toMatchObject({ on_off: 1, brightness: 50 });
        expect(buildKasaLightState({ color: { r: 255, g: 0, b: 0 } })).toMatchObject({ hue: 0, saturation: 100, color_temp: 0 });
    });

    it('discover devuelve solo lo que responde el broadcast; setPower sella el JSON correcto', async () => {
        const { sent, transport } = fakeUdp(() => [{
            data: seal(Buffer.from(JSON.stringify({ system: { get_sysinfo: { deviceId: 'dev1', alias: 'Salón', model: 'LB130', is_color: false, light_state: { on_off: 0, brightness: 100 } } } }), 'utf8')),
            from: '192.168.1.43', fromPort: 9999,
        }]);
        const driver = new KasaDriver({ transport });
        const found = await driver.discover();
        expect(found).toHaveLength(1);
        expect(found[0].capabilities.color).toBe(false);
        await driver.setPower(found[0], true);
        const sentJson = JSON.parse(unseal(sent[sent.length - 1].data).toString('utf8'));
        expect(sentJson['smartlife.iot.smartbulb.lightingservice'].transition_light_state).toMatchObject({ on_off: 1 });
        expect(sent[sent.length - 1].port).toBe(9999);
        await expect(driver.applyEffect(found[0], 'party')).rejects.toThrow(/no está soportada/);
    });
});

describe('yeelight driver', () => {
    it('builders puros: SSDP, comando JSON-RPC y frames de flow', () => {
        expect(buildSsdpSearch().toString()).toContain('ST: wifi_bulb');
        const parsed = parseSsdpResponse('HTTP/1.1 200 OK\r\nLocation: yeelight://192.168.1.44:55443\r\nid: 0x1234\r\nmodel: color\r\n\r\n');
        expect(parsed).toMatchObject({ id: '0x1234', model: 'color', address: '192.168.1.44', port: 55443 });
        expect(parseSsdpResponse('nada')).toBeNull();
        expect(JSON.parse(buildYeelightCommand(3, 'set_power', ['on', 'smooth', 300]).toString().trim())).toEqual({ id: 3, method: 'set_power', params: ['on', 'smooth', 300] });
        const frames = buildYeelightFlowFrames([{ r: 255, g: 0, b: 0 }], { stepMs: 500, brightness: 0.5 });
        expect(frames).toEqual([500, 1, 16711680, 50]);
    });

    it('discover por SSDP y setColor/setWhite por TCP con fakes en memoria', async () => {
        const { transport } = fakeUdp(() => [{}] as any);
        const udp: UdpTransport = {
            exchange: async () => [{ data: Buffer.from('HTTP/1.1 200 OK\r\nLocation: yeelight://192.168.1.44:55443\r\nid: 0x1234\r\nmodel: color\r\n\r\n'), address: '192.168.1.44', port: 55443, from: '192.168.1.44', fromPort: 55443 }],
            send: async () => {},
        };
        void transport;
        const calls: Array<{ method: string; params: any }> = [];
        const connect = async () => {
            let cb: ((line: string) => void) | null = null;
            return {
                write(data: Buffer) {
                    const msg = JSON.parse(data.toString().trim());
                    calls.push(msg);
                    const result = msg.method === 'get_prop' ? ['on', '80', '16711680', '4000', '1', '0', '100', 'Yeelight'] : ['ok'];
                    queueMicrotask(() => cb?.(JSON.stringify({ id: msg.id, result })));
                },
                onLine(c: any) { cb = c; },
                close() {},
            };
        };
        const driver = new YeelightDriver({ transport: udp, connect });
        const found = await driver.discover();
        expect(found).toHaveLength(1);
        expect(found[0].id).toBe('0x1234');
        const state = await driver.getState(found[0]);
        expect(state).toMatchObject({ on: true, level: 0.8, colorHex: '#ff0000' });
        await driver.setWhite(found[0], 2700);
        expect(calls.some((c) => c.method === 'set_ct_abx' && c.params[0] === 2700)).toBe(true);
        await driver.applyEffect(found[0], 'rainbow', 1);
        const flow = calls.find((c) => c.method === 'start_cf');
        expect(flow).toBeTruthy();
        expect(String(flow!.params[2])).toContain('16711680');
        await expect(driver.applyEffect(found[0], 'police')).rejects.toThrow(/no está soportada/);
    });
});
