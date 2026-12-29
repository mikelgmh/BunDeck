/**
 * Driver LIFX (LAN, sin credenciales): UDP 56700 binario.
 * GetColor/SetColor/SetPower + zonas para tiras (paint). Los efectos
 * waveform/tile quedan fuera de esta entrega: applyEffect devuelve error
 * accionable en vez de fingir un efecto (decisión documentada en L2).
 */
import { defaultUdpTransport, type UdpTransport } from './udp';
import {
    clamp01, rgbToHex, rgbToHsv, slugId, unsupported,
    type DiscoveredLight, type LightCapabilities, type LightDriver, type LightState, type LightTarget, type Rgb,
} from './types';

export const LIFX_PORT = 56700;
export const LIFX_SOURCE = 0x44480001;

export const LifxType = {
    GET_COLOR: 101, SET_COLOR: 102, STATE_COLOR: 107, SET_POWER: 117,
    GET_ZONES: 511, SET_ZONES: 510, STATE_ZONES: 512,
} as const;

/** Cabecera LIFX de 36 bytes + payload. Pure. */
export function buildLifxPacket(kind: number, payload: Buffer = Buffer.alloc(0), target: Buffer = Buffer.alloc(6), opts: { tagged?: boolean; sequence?: number } = {}): Buffer {
    const out = Buffer.alloc(36 + payload.length);
    out.writeUInt16LE(36 + payload.length, 0);
    const flags = 1024 | (1 << 12) | (opts.tagged ? (1 << 13) : 0);
    out.writeUInt16LE(flags, 2);
    out.writeUInt32LE(LIFX_SOURCE, 4);
    // Layout del protocolo: target (MAC) en 8..13, secuencia en 22, tipo en 32.
    target.copy(out, 8);
    out.writeUInt8(opts.sequence ?? 0, 22);
    payload.copy(out, 36);
    out.writeUInt16LE(kind, 32);
    return out;
}

export interface LifxHsbk { h: number; s: number; b: number; k: number }

/** Payload SetColor: reserved u8 + HSBK + duration_ms u32. Pure. */
export function buildSetColorPayload(hsbk: LifxHsbk, durationMs = 0): Buffer {
    const p = Buffer.alloc(13);
    p.writeUInt16LE(Math.round(((hsbk.h % 360) + 360) % 360 / 360 * 65535), 1);
    p.writeUInt16LE(Math.round(clamp01(hsbk.s) * 65535), 3);
    p.writeUInt16LE(Math.round(clamp01(hsbk.b) * 65535), 5);
    p.writeUInt16LE(clamp01(hsbk.k / 9000) * 9000, 7);
    p.writeUInt32LE(Math.max(0, Math.round(durationMs)), 9);
    return p;
}

/** Payload SetPower: level u16 + duration_ms u32. Pure. */
export function buildSetPowerPayload(on: boolean, durationMs = 0): Buffer {
    const p = Buffer.alloc(6);
    p.writeUInt16LE(on ? 65535 : 0, 0);
    p.writeUInt32LE(Math.max(0, Math.round(durationMs)), 2);
    return p;
}

/** Payload SetZones (una tanda de ≤82 zonas): duration u32 + apply u8 + index u16 + count u8 + zonas. Pure. */
export function buildSetZonesPayload(zones: LifxHsbk[], index: number, apply: number, durationMs = 0): Buffer {
    const p = Buffer.alloc(8 + zones.length * 8);
    p.writeUInt32LE(Math.max(0, Math.round(durationMs)), 0);
    p.writeUInt8(apply, 4);
    p.writeUInt16LE(Math.max(0, index), 5);
    p.writeUInt8(zones.length & 0xff, 7);
    zones.forEach((z, i) => {
        const at = 8 + i * 8;
        p.writeUInt16LE(Math.round(((z.h % 360) + 360) % 360 / 360 * 65535), at);
        p.writeUInt16LE(Math.round(clamp01(z.s) * 65535), at + 2);
        p.writeUInt16LE(Math.round(clamp01(z.b) * 65535), at + 4);
        p.writeUInt16LE(Math.round(z.k), at + 6);
    });
    return p;
}

export interface LifxStateColor extends LifxHsbk {
    power: number;
    label: string;
    mac: string;
}

/** Parsea un paquete State (tipo 107). Pure (null-safe). */
export function parseLifxState(data: Buffer): LifxStateColor | null {
    if (data.length < 88) return null;
    if (data.readUInt16LE(32) !== LifxType.STATE_COLOR) return null;
    const mac = data.subarray(8, 14).toString('hex');
    const h = data.readUInt16LE(36), s = data.readUInt16LE(38), b = data.readUInt16LE(40), k = data.readUInt16LE(42);
    const power = data.readUInt16LE(46);
    const label = data.subarray(48, 80).toString('utf8').split('\0')[0].trim();
    return { h, s, b, k, power, label, mac };
}

function rgbToHsbk(rgb: Rgb, level: number): LifxHsbk {
    const { h, s } = rgbToHsv(rgb);
    return { h, s, b: clamp01(level), k: 3500 };
}

export interface LifxDriverOptions {
    transport?: UdpTransport;
    timeoutMs?: number;
    broadcast?: string;
    source?: number;
}

export class LifxDriver implements LightDriver {
    readonly brand = 'lifx';
    private transport: UdpTransport;
    private timeoutMs: number;
    private broadcast: string;
    private seq = 0;

    constructor(opts: LifxDriverOptions = {}) {
        this.transport = opts.transport ?? defaultUdpTransport;
        this.timeoutMs = opts.timeoutMs ?? 1500;
        this.broadcast = opts.broadcast ?? '255.255.255.255';
    }

    private nextSeq(): number { return this.seq = (this.seq + 1) & 0xff; }

    capabilities(light: LightTarget): LightCapabilities {
        const zones = Number(light.extra?.zonesCount ?? 0);
        return {
            switch: true, brightness: true, color: true, white: true,
            kelvinRange: [1500, 9000],
            effects: false, scenes: false,
            paint: zones > 1,
        };
    }

    private targetOf(light: LightTarget): Buffer {
        const macHex = String(light.extra?.mac ?? light.id).replace(/[^0-9a-fA-F]/g, '');
        if (/^[0-9a-fA-F]{12}$/.test(macHex)) return Buffer.from(macHex, 'hex');
        const buf = Buffer.alloc(6);
        Buffer.from(light.address).copy(buf);
        return buf;
    }

    private async queryColors(addresses: string[]): Promise<Map<string, { state: LifxStateColor; from: string }>> {
        const packets = addresses.map((address) => ({
            data: buildLifxPacket(LifxType.GET_COLOR, Buffer.alloc(0), Buffer.alloc(6), { tagged: addresses.length > 1 || address === this.broadcast, sequence: this.nextSeq() }),
            address, port: LIFX_PORT,
        }));
        const replies = await this.transport.exchange(packets, this.timeoutMs);
        const out = new Map<string, { state: LifxStateColor; from: string }>();
        for (const r of replies) {
            const st = parseLifxState(r.data);
            if (st) out.set(st.mac, { state: st, from: r.from });
        }
        return out;
    }

    private async queryZones(mac: string, address: string): Promise<number> {
        try {
            const replies = await this.transport.exchange(
                [{ data: buildLifxPacket(LifxType.GET_ZONES, Buffer.from([0, 0]), this.targetOf({ id: mac, address }), { sequence: this.nextSeq() }), address, port: LIFX_PORT }],
                this.timeoutMs,
            );
            for (const r of replies) {
                if (r.data.length >= 41 && r.data.readUInt16LE(32) === LifxType.STATE_ZONES) {
                    return r.data.readUInt8(40);
                }
            }
        } catch { /* sin zonas: bombilla simple */ }
        return 0;
    }

    async discover(): Promise<DiscoveredLight[]> {
        const found = await this.queryColors([this.broadcast]);
        const out: DiscoveredLight[] = [];
        for (const [mac, { state, from }] of found) {
            const zonesCount = await this.queryZones(mac, from).catch(() => 0);
            const light: LightTarget = { id: mac, address: from, extra: { mac, zonesCount } };
            out.push({
                ...light,
                name: state.label || `LIFX ${mac.slice(-4).toUpperCase()}`,
                capabilities: this.capabilities(light),
            });
        }
        return out;
    }

    async getState(light: LightTarget): Promise<LightState | null> {
        const found = await this.queryColors([light.address]);
        const mac = String(light.extra?.mac ?? light.id).replace(/[^0-9a-fA-F]/g, '').toLowerCase();
        for (const [key, { state }] of found) {
            if (mac && key.toLowerCase() !== mac && found.size > 1) continue;
            const hDeg = state.h / 65535 * 360;
            const rgb = state.s === 0
                ? { r: 255, g: 240, b: 220 }
                : (() => { const { h, s } = { h: hDeg, s: state.s / 65535 }; const c = s; const x = c * (1 - Math.abs((h / 60) % 2 - 1)); const m = 1 - c; const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x]; return { r: Math.round((r + m) * 255), g: Math.round((g + m) * 255), b: Math.round((b + m) * 255) }; })();
            return {
                on: state.power > 0,
                level: state.b / 65535,
                colorHex: state.s > 0 ? rgbToHex(rgb) : null,
                kelvin: state.s === 0 ? state.k : null,
                effect: null,
            };
        }
        return null;
    }

    private async put(light: LightTarget, packets: Buffer[]): Promise<void> {
        await this.transport.send(packets.map((data) => ({ data, address: light.address, port: LIFX_PORT })));
    }

    async setPower(light: LightTarget, on: boolean, fadeMs = 0): Promise<void> {
        await this.put(light, [buildLifxPacket(LifxType.SET_POWER, buildSetPowerPayload(on, fadeMs), this.targetOf(light), { sequence: this.nextSeq() })]);
    }

    async setBrightness(light: LightTarget, level: number, fadeMs = 0): Promise<void> {
        // Sin estado previo conocido se asume blanco cálido 3500K (la bombilla
        // conserva su color si luego se lee el estado real).
        const payload = buildSetColorPayload({ h: 0, s: 0, b: clamp01(level), k: 3500 }, fadeMs);
        await this.put(light, [
            buildLifxPacket(LifxType.SET_COLOR, payload, this.targetOf(light), { sequence: this.nextSeq() }),
            buildLifxPacket(LifxType.SET_POWER, buildSetPowerPayload(true, 0), this.targetOf(light), { sequence: this.nextSeq() }),
        ]);
    }

    async setColor(light: LightTarget, color: Rgb, fadeMs = 0): Promise<void> {
        const payload = buildSetColorPayload(rgbToHsbk(color, 1), fadeMs);
        await this.put(light, [
            buildLifxPacket(LifxType.SET_COLOR, payload, this.targetOf(light), { sequence: this.nextSeq() }),
            buildLifxPacket(LifxType.SET_POWER, buildSetPowerPayload(true, 0), this.targetOf(light), { sequence: this.nextSeq() }),
        ]);
    }

    async setWhite(light: LightTarget, kelvin: number, fadeMs = 0): Promise<void> {
        const k = Math.max(1500, Math.min(9000, Math.round(kelvin)));
        const payload = buildSetColorPayload({ h: 0, s: 0, b: 1, k }, fadeMs);
        await this.put(light, [
            buildLifxPacket(LifxType.SET_COLOR, payload, this.targetOf(light), { sequence: this.nextSeq() }),
            buildLifxPacket(LifxType.SET_POWER, buildSetPowerPayload(true, 0), this.targetOf(light), { sequence: this.nextSeq() }),
        ]);
    }

    async applyEffect(): Promise<void> {
        // Waveform/tile quedan fuera de alcance en esta entrega (ver cabecera):
        // error accionable en vez de fingir un efecto a medias.
        throw unsupported('lifx', 'efectos waveform/tile (usa color/blanco o paint en tiras)');
    }

    async paint(light: LightTarget, colors: Rgb[], level = 1, fadeMs = 0): Promise<void> {
        const zonesCount = Number(light.extra?.zonesCount ?? 0);
        if (!zonesCount || zonesCount < 2) {
            throw unsupported('lifx', 'paint por zonas (esta luz no declara tira de zonas)');
        }
        const hsbks = colors.map((c) => rgbToHsbk(c, clamp01(level)));
        const packets: Buffer[] = [];
        for (let start = 0; start < hsbks.length; start += 82) {
            const chunk = hsbks.slice(start, start + 82);
            const last = start + 82 >= hsbks.length ? 1 : 0;
            packets.push(buildLifxPacket(LifxType.SET_ZONES, buildSetZonesPayload(chunk, start, last, fadeMs), this.targetOf(light), { sequence: this.nextSeq() }));
        }
        await this.put(light, packets);
    }
}

export { slugId };
