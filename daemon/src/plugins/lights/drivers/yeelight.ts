/**
 * Driver Yeelight (LAN, sin credenciales): descubrimiento SSDP M-SEARCH
 * multicast :1982 y control TCP JSON-RPC :55443 (líneas JSON por conexión).
 * Los efectos usan `start_cf` (la bombilla ejecuta el flujo: límite ~60
 * comandos/min) con un set básico; el resto devuelve error accionable.
 */
import net from 'node:net';
import { defaultUdpTransport, type UdpTransport } from './udp';
import {
    clamp01, kelvinToRgb, rgbToHex, slugId, unsupported,
    type DiscoveredLight, type LightCapabilities, type LightDriver, type LightState, type LightTarget, type Rgb,
} from './types';

export const YEELIGHT_SCAN_PORT = 1982;
export const YEELIGHT_PORT = 55443;
export const YEELIGHT_MULTICAST = '239.255.255.250';

/** Petición SSDP de descubrimiento. Pure (bytes). */
export function buildSsdpSearch(): Buffer {
    return Buffer.from(
        `M-SEARCH * HTTP/1.1\r\nHOST: ${YEELIGHT_MULTICAST}:${YEELIGHT_SCAN_PORT}\r\nMAN: "ssdp:discover"\r\nST: wifi_bulb\r\n\r\n`,
        'utf8',
    );
}

/** Parse de la respuesta SSDP (cabeceras). Pure (null-safe). */
export function parseSsdpResponse(text: string): { id: string; model: string; address: string; port: number } | null {
    const headers = new Map<string, string>();
    for (const line of text.split(/\r?\n/)) {
        const idx = line.indexOf(':');
        if (idx <= 0) continue;
        headers.set(line.slice(0, idx).trim().toLowerCase(), line.slice(idx + 1).trim());
    }
    const location = headers.get('location') ?? '';
    const m = location.match(/yeelight:\/\/([\d.]+):(\d{1,5})/);
    const id = headers.get('id') ?? '';
    if (!m || !id) return null;
    return { id, model: headers.get('model') ?? '', address: m[1], port: Number(m[2]) };
}

/** Comando JSON-RPC (una línea). Pure. */
export function buildYeelightCommand(id: number, method: string, params: unknown[]): Buffer {
    return Buffer.from(`${JSON.stringify({ id, method, params })}\r\n`, 'utf8');
}

/** Frames de un flow `start_cf` básico (tuplas [duration,mode,value,brightness,delay,count]). Pure. */
export function buildYeelightFlowFrames(palette: Rgb[], opts: { stepMs?: number; brightness?: number; cycles?: number } = {}): number[] {
    const step = Math.max(50, Math.round(opts.stepMs ?? 1000));
    const bright = Math.max(1, Math.min(100, Math.round((opts.brightness ?? 1) * 100)));
    const frames: number[] = [];
    for (const c of palette) {
        const rgb = (c.r << 16) | (c.g << 8) | c.b;
        frames.push(step, 1, rgb, bright);
    }
    return frames;
}

const RAINBOW: Rgb[] = [
    { r: 255, g: 0, b: 0 }, { r: 255, g: 165, b: 0 }, { r: 255, g: 255, b: 0 },
    { r: 0, g: 255, b: 0 }, { r: 0, g: 0, b: 255 }, { r: 128, g: 0, b: 128 },
];

export interface YeelightTcpConnection {
    write(data: Buffer): void;
    /** Registra el lector de líneas crudas (con \r\n). */
    onLine(cb: (line: string) => void): void;
    close(): void;
}

export type YeelightConnect = (host: string, port: number) => Promise<YeelightTcpConnection>;

export const defaultYeelightConnect: YeelightConnect = (host, port) => new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let buffer = '';
    const listeners: Array<(line: string) => void> = [];
    socket.once('error', reject);
    socket.on('connect', () => {
        socket.removeListener('error', reject);
        resolve({
            write: (data) => { try { socket.write(data); } catch { /* cerrado */ } },
            onLine: (cb) => { listeners.push(cb); },
            close: () => { try { socket.destroy(); } catch { /* noop */ } },
        });
    });
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
        buffer += chunk;
        let idx: number;
        while ((idx = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, idx).trim();
            buffer = buffer.slice(idx + 1);
            if (line) for (const cb of listeners) cb(line);
        }
    });
});

export interface YeelightDriverOptions {
    transport?: UdpTransport;
    connect?: YeelightConnect;
    timeoutMs?: number;
}

export class YeelightDriver implements LightDriver {
    readonly brand = 'yeelight';
    private transport: UdpTransport;
    private connectFn: YeelightConnect;
    private timeoutMs: number;
    private nextId = 1;
    private cache = new Map<string, LightState>();

    constructor(opts: YeelightDriverOptions = {}) {
        this.transport = opts.transport ?? defaultUdpTransport;
        this.connectFn = opts.connect ?? defaultYeelightConnect;
        this.timeoutMs = opts.timeoutMs ?? 3000;
    }

    capabilities(light: LightTarget): LightCapabilities {
        void light;
        return {
            switch: true, brightness: true, color: true, white: true,
            kelvinRange: [1700, 6500],
            effects: true, scenes: false, paint: false,
        };
    }

    private async rpc(light: LightTarget, method: string, params: unknown[]): Promise<any> {
        const host = String(light.address).split(':')[0];
        const port = light.address.includes(':') ? Number(light.address.split(':')[1]) || YEELIGHT_PORT : YEELIGHT_PORT;
        const conn = await this.connectFn(host, port);
        const id = this.nextId++;
        try {
            return await new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error(`Yeelight ${host}: timeout en ${method}`)), this.timeoutMs);
                conn.onLine((line) => {
                    try {
                        const json = JSON.parse(line);
                        if (json.id === id && Array.isArray(json.result)) {
                            clearTimeout(timer);
                            resolve(json.result);
                        } else if (json.id === id && json.error) {
                            clearTimeout(timer);
                            reject(new Error(`Yeelight ${host}: ${method} rechazado (${json.error.message ?? 'error'})`));
                        }
                    } catch { /* línea no JSON: se ignora */ }
                });
                conn.write(buildYeelightCommand(id, method, params));
            });
        } finally {
            try { conn.close(); } catch { /* noop */ }
        }
    }

    private smooth(light: LightTarget): ['smooth', number] {
        return ['smooth', 300];
    }

    async discover(): Promise<DiscoveredLight[]> {
        const replies = await this.transport.exchange(
            [{ data: buildSsdpSearch(), address: YEELIGHT_MULTICAST, port: YEELIGHT_SCAN_PORT }],
            this.timeoutMs,
        );
        const out: DiscoveredLight[] = [];
        const seen = new Set<string>();
        for (const r of replies) {
            const parsed = parseSsdpResponse(r.data.toString('utf8'));
            if (!parsed || seen.has(parsed.id)) continue;
            seen.add(parsed.id);
            const target: LightTarget = { id: parsed.id, address: r.from ? `${r.from}:${parsed.port}` : parsed.address, extra: { model: parsed.model } };
            out.push({ ...target, name: `Yeelight ${parsed.model}`.trim(), capabilities: this.capabilities(target) });
        }
        return out;
    }

    async getState(light: LightTarget): Promise<LightState | null> {
        try {
            const result = await this.rpc(light, 'get_prop', [['power', 'bright', 'rgb', 'ct', 'color_mode', 'hue', 'sat', 'name']]);
            if (!Array.isArray(result)) return null;
            const [power, bright, rgb, ct, mode, hue, sat] = result;
            const state: LightState = {
                on: power === 'on',
                level: Number.isFinite(Number(bright)) ? Math.min(100, Math.max(0, Number(bright))) / 100 : null,
                colorHex: mode === '1' && Number.isFinite(Number(rgb)) ? rgbToHex(rgbIntToRgb(Number(rgb))) : null,
                kelvin: mode === '2' && Number.isFinite(Number(ct)) && Number(ct) > 0 ? Number(ct) : null,
                effect: null,
            };
            if (state.colorHex === null && state.kelvin === null && mode === '0' && Number.isFinite(Number(hue))) {
                void sat;
            }
            this.cache.set(light.id, state);
            return state;
        } catch {
            return this.cache.get(light.id) ?? null;
        }
    }

    async setPower(light: LightTarget, on: boolean): Promise<void> {
        await this.rpc(light, 'set_power', [on ? 'on' : 'off', ...this.smooth(light)]);
    }

    async setBrightness(light: LightTarget, level: number): Promise<void> {
        const pct = Math.max(1, Math.min(100, Math.round(clamp01(level) * 100)));
        await this.rpc(light, 'set_bright', [pct, ...this.smooth(light)]);
    }

    async setColor(light: LightTarget, color: Rgb): Promise<void> {
        const rgb = (color.r << 16) | (color.g << 8) | color.b;
        await this.rpc(light, 'set_power', ['on', ...this.smooth(light)]);
        await this.rpc(light, 'set_rgb', [Math.max(1, rgb), ...this.smooth(light)]);
    }

    async setWhite(light: LightTarget, kelvin: number): Promise<void> {
        const k = Math.max(1700, Math.min(6500, Math.round(kelvin)));
        await this.rpc(light, 'set_power', ['on', ...this.smooth(light)]);
        await this.rpc(light, 'set_ct_abx', [k, ...this.smooth(light)]);
    }

    async applyEffect(light: LightTarget, effect: string, speed = 1): Promise<void> {
        if (String(effect).toLowerCase() !== 'rainbow') {
            throw unsupported('yeelight', `efecto "${effect}" (solo rainbow básico vía start_cf en esta entrega)`);
        }
        const level = (await this.getState(light))?.level ?? 1;
        const frames = buildYeelightFlowFrames(RAINBOW, { stepMs: Math.max(300, Math.round(1000 / Math.max(0.1, speed))), brightness: level || 1 });
        await this.rpc(light, 'set_power', ['on', ...this.smooth(light)]);
        await this.rpc(light, 'start_cf', [0, 1, frames.join(',')]);
    }

    async paint(): Promise<void> {
        throw unsupported('yeelight', 'paint por LED');
    }
}

function rgbIntToRgb(v: number): Rgb {
    return { r: (v >> 16) & 255, g: (v >> 8) & 255, b: v & 255 };
}

export { kelvinToRgb, slugId };
