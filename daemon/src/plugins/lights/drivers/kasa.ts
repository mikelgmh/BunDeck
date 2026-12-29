/**
 * Driver Kasa / TP-Link legacy (LAN, sin credenciales): UDP 9999 con el
 * cifrado XOR encadenado de `seal/unseal` (clave inicial 171) sobre JSON
 * `smartlife.iot…`. Bombillas completas; plugs solo on/off.
 */
import { defaultUdpTransport, type UdpTransport } from './udp';
import {
    clamp01, rgbToHsv, slugId, unsupported,
    type DiscoveredLight, type LightCapabilities, type LightDriver, type LightState, type LightTarget, type Rgb,
} from './types';

export const KASA_PORT = 9999;
const BULB_SERVICE = 'smartlife.iot.smartbulb.lightingservice';
const STRIP_SERVICE = 'smartlife.iot.lightStrip';

/** Cifrado XOR encadenado del protocolo Kasa. Pure. */
export function seal(data: Buffer): Buffer {
    const out = Buffer.alloc(data.length);
    let key = 171;
    for (let i = 0; i < data.length; i++) {
        key ^= data[i];
        out[i] = key;
    }
    return out;
}

/** Inverso de seal. Pure. */
export function unseal(data: Buffer): Buffer {
    const out = Buffer.alloc(data.length);
    let key = 171;
    for (let i = 0; i < data.length; i++) {
        out[i] = key ^ data[i];
        key = data[i];
    }
    return out;
}

export function buildKasaPacket(payload: unknown): Buffer {
    return seal(Buffer.from(JSON.stringify(payload), 'utf8'));
}

export function parseKasaPacket(data: Buffer): any | null {
    try {
        return JSON.parse(unseal(data).toString('utf8'));
    } catch {
        return null;
    }
}

/** Construcción del estado a enviar (helper común bombilla/tiras). Pure. */
export function buildKasaLightState(change: { on?: boolean; level?: number; color?: Rgb; kelvin?: number }, opts: { soft?: boolean } = {}): Record<string, unknown> {
    const state: Record<string, unknown> = {};
    if (!opts.soft) state.on_off = change.on === false ? 0 : 1;
    if (change.on === false) state.ignore_default = 1;
    if (change.level !== undefined) state.brightness = Math.max(1, Math.round(clamp01(change.level) * 100));
    if (change.color) {
        const { h, s } = rgbToHsv(change.color);
        state.hue = Math.round(h) % 360;
        state.saturation = Math.round(s * 100);
        state.color_temp = 0;
    }
    if (change.kelvin !== undefined) {
        state.color_temp = Math.max(2500, Math.min(6500, Math.round(change.kelvin)));
    }
    return state;
}

export interface KasaSysinfo {
    deviceId: string;
    alias: string;
    model: string;
    isColor: boolean;
    isVariableColorTemp: boolean;
    isStrip: boolean;
    /** null = plug/enchufe (sin light_state propio). */
    lightState: { on_off?: number; brightness?: number; hue?: number; saturation?: number; color_temp?: number } | null;
}

export function parseKasaSysinfo(json: any): KasaSysinfo | null {
    const info = json?.system?.get_sysinfo;
    if (!info || !info.deviceId) return null;
    return {
        deviceId: String(info.deviceId),
        alias: String(info.alias ?? ''),
        model: String(info.model ?? ''),
        isColor: Boolean(info.is_color),
        isVariableColorTemp: Boolean(info.is_variable_color_temp),
        isStrip: Boolean(info.length),
        lightState: info.light_state ?? null,
    };
}

export function kasaCapabilities(info: KasaSysinfo): LightCapabilities {
    const isPlug = info.lightState === null;
    return {
        switch: true,
        brightness: !isPlug,
        color: !isPlug && info.isColor,
        white: !isPlug && (info.isVariableColorTemp || info.isColor),
        kelvinRange: info.isVariableColorTemp ? [2500, 6500] : undefined,
        effects: false, scenes: false, paint: false,
    };
}

export function kasaStateFromSysinfo(info: KasaSysinfo): LightState {
    const s = info.lightState;
    if (!s) return { on: null, level: null, colorHex: null, kelvin: null, effect: null };
    const on = s.on_off === undefined ? null : s.on_off !== 0;
    const active = on ? s : (s as any).dft_on_state ?? s;
    return {
        on,
        level: typeof active.brightness === 'number' ? active.brightness / 100 : null,
        colorHex: null,
        kelvin: typeof active.color_temp === 'number' && active.color_temp > 0 ? active.color_temp : null,
        effect: null,
    };
}

export interface KasaDriverOptions {
    transport?: UdpTransport;
    timeoutMs?: number;
    broadcast?: string;
}

export class KasaDriver implements LightDriver {
    readonly brand = 'kasa';
    private transport: UdpTransport;
    private timeoutMs: number;
    private broadcast: string;

    constructor(opts: KasaDriverOptions = {}) {
        this.transport = opts.transport ?? defaultUdpTransport;
        this.timeoutMs = opts.timeoutMs ?? 1500;
        this.broadcast = opts.broadcast ?? '255.255.255.255';
    }

    capabilities(light: LightTarget): LightCapabilities {
        const extra: any = light.extra ?? {};
        return {
            switch: true,
            brightness: extra.isPlug !== true,
            color: Boolean(extra.isColor),
            white: Boolean(extra.isVariableColorTemp || extra.isColor),
            kelvinRange: extra.isVariableColorTemp ? [2500, 6500] : undefined,
            effects: false, scenes: false, paint: false,
        };
    }

    private sysinfoRequest(address: string, port = KASA_PORT): { packet: Buffer; address: string; port: number } {
        return { packet: buildKasaPacket({ system: { get_sysinfo: {} } }), address, port };
    }

    async discover(): Promise<DiscoveredLight[]> {
        const replies = await this.transport.exchange([this.sysinfoRequest(this.broadcast)], this.timeoutMs);
        const out: DiscoveredLight[] = [];
        const seen = new Set<string>();
        for (const r of replies) {
            const info = parseKasaSysinfo(parseKasaPacket(r.data));
            if (!info || seen.has(info.deviceId)) continue;
            seen.add(info.deviceId);
            out.push({
                id: info.deviceId, address: r.from,
                name: info.alias || `Kasa ${info.model}`.trim(),
                extra: { isColor: info.isColor, isVariableColorTemp: info.isVariableColorTemp, isStrip: info.isStrip, isPlug: info.lightState === null, model: info.model },
                capabilities: kasaCapabilities(info),
            });
        }
        return out;
    }

    async getState(light: LightTarget): Promise<LightState | null> {
        const replies = await this.transport.exchange([this.sysinfoRequest(light.address)], this.timeoutMs);
        for (const r of replies) {
            const info = parseKasaSysinfo(parseKasaPacket(r.data));
            if (info) return kasaStateFromSysinfo(info);
        }
        return null;
    }

    private async sendState(light: LightTarget, change: Parameters<typeof buildKasaLightState>[0]): Promise<void> {
        const isStrip = Boolean((light.extra as any)?.isStrip);
        const service = isStrip ? STRIP_SERVICE : BULB_SERVICE;
        const method = isStrip ? 'set_light_state' : 'transition_light_state';
        const packet = buildKasaPacket({ [service]: { [method]: buildKasaLightState(change) } });
        await this.transport.send([{ data: packet, address: light.address, port: KASA_PORT }]);
    }

    async setPower(light: LightTarget, on: boolean): Promise<void> {
        await this.sendState(light, { on });
    }

    async setBrightness(light: LightTarget, level: number): Promise<void> {
        if ((light.extra as any)?.isPlug === true) throw unsupported('kasa', 'brillo en un plug (solo on/off)');
        await this.sendState(light, { level });
    }

    async setColor(light: LightTarget, color: Rgb): Promise<void> {
        await this.sendState(light, { color });
    }

    async setWhite(light: LightTarget, kelvin: number): Promise<void> {
        await this.sendState(light, { kelvin });
    }

    async applyEffect(): Promise<void> {
        throw unsupported('kasa', 'efectos de marca');
    }

    async paint(): Promise<void> {
        throw unsupported('kasa', 'paint por LED');
    }
}

export { slugId };
