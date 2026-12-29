/**
 * Driver WiZ (LAN, sin credenciales): UDP 38899 JSON getPilot/setPilot.
 * Reimplementado en TS desde el comportamiento del protocolo (descubrimiento
 * por broadcast, modelo por getSystemConfig, escenas sceneId).
 */
import { defaultUdpTransport, type UdpTransport } from './udp';
import {
    clamp01, kelvinToRgb, rgbToHex, slugId, unsupported,
    type DiscoveredLight, type LightCapabilities, type LightDriver, type LightState, type LightTarget, type Rgb,
} from './types';

export const WIZ_PORT = 38899;

export const WIZ_SCENES: Record<number, string> = {};

// Escenas del firmware (sceneId 1-33), por nombre.
const SCENE_NAMES = [
    'Ocean', 'Romance', 'Sunset', 'Party', 'Fireplace', 'Cozy', 'Forest', 'Pastel colors', 'Wake-up',
    'Bedtime', 'Warm white', 'Daylight', 'Cool white', 'Night light', 'Focus', 'Relax', 'True colors',
    'TV time', 'Plant growth', 'Spring', 'Summer', 'Fall', 'Deep dive', 'Jungle', 'Mojito', 'Club',
    'Christmas', 'Halloween', 'Candlelight', 'Golden white', 'Pulse', 'Steampunk', 'Diwali',
];
for (let i = 0; i < SCENE_NAMES.length; i++) WIZ_SCENES[i + 1] = SCENE_NAMES[i];

export interface WizPilotResult {
    mac?: string;
    state?: boolean;
    dimming?: number;
    sceneId?: number;
    speed?: number;
    temp?: number;
    r?: number; g?: number; b?: number;
    [k: string]: unknown;
}

/** Packet JSON de un método WiZ. Pure. */
export function buildWizPacket(method: string, params: Record<string, unknown> = {}): Buffer {
    return Buffer.from(JSON.stringify({ method, params }), 'utf8');
}

/** Params de setPilot desde el vocabulario común. Pure. */
export function buildWizSetParams(change: {
    on?: boolean; level?: number; color?: Rgb; kelvin?: number; sceneId?: number; speedPct?: number; soft?: boolean;
}): Record<string, unknown> {
    const params: Record<string, unknown> = {};
    const forceOn = !change.soft;
    if (change.on !== undefined) params.state = change.on;
    if (change.sceneId !== undefined) {
        params.state = true;
        params.sceneId = change.sceneId;
        return params;
    }
    if (change.level !== undefined) {
        if (forceOn) params.state = true;
        params.dimming = Math.max(10, Math.min(100, Math.round(clamp01(change.level) * 100)));
    }
    if (change.color) {
        if (forceOn) params.state = true;
        params.r = change.color.r; params.g = change.color.g; params.b = change.color.b;
    }
    if (change.kelvin !== undefined) {
        if (forceOn) params.state = true;
        params.temp = Math.max(2200, Math.min(6500, Math.round(change.kelvin)));
    }
    return params;
}

/** Parse de la respuesta getPilot. Pure (null-safe). */
export function parseWizPilot(json: unknown): WizPilotResult | null {
    const result = (json as any)?.result;
    if (!result || typeof result !== 'object' || !result.mac) return null;
    return result as WizPilotResult;
}

export function wizStateFromPilot(p: WizPilotResult): LightState {
    const hasRgb = typeof p.r === 'number' && typeof p.g === 'number' && typeof p.b === 'number';
    return {
        on: typeof p.state === 'boolean' ? p.state : null,
        level: typeof p.dimming === 'number' ? Math.min(100, Math.max(0, p.dimming)) / 100 : null,
        colorHex: hasRgb ? rgbToHex({ r: p.r!, g: p.g!, b: p.b! }) : null,
        kelvin: typeof p.temp === 'number' && p.temp > 0 ? p.temp : null,
        effect: typeof p.sceneId === 'number' && WIZ_SCENES[p.sceneId] ? WIZ_SCENES[p.sceneId] : null,
    };
}

/** Capacidades según el módulo (RGB/TW del modelo). Pure. */
export function wizCapabilities(model: string): LightCapabilities {
    const m = model.toUpperCase();
    const color = m === '' || m.includes('RGB');
    const white = color || m.includes('TW');
    return {
        switch: true, brightness: true, color, white,
        kelvinRange: white ? [2200, 6500] : undefined,
        effects: color, scenes: true, paint: false,
    };
}

export interface WizDriverOptions {
    transport?: UdpTransport;
    timeoutMs?: number;
    /** Dirección de broadcast para descubrimiento (def. 255.255.255.255). */
    broadcast?: string;
}

export class WizDriver implements LightDriver {
    readonly brand = 'wiz';
    private transport: UdpTransport;
    private timeoutMs: number;
    private broadcast: string;
    private models = new Map<string, string>();

    constructor(opts: WizDriverOptions = {}) {
        this.transport = opts.transport ?? defaultUdpTransport;
        this.timeoutMs = opts.timeoutMs ?? 1500;
        this.broadcast = opts.broadcast ?? '255.255.255.255';
    }

    capabilities(light: LightTarget): LightCapabilities {
        return wizCapabilities(String(light.extra?.model ?? this.models.get(light.id) ?? ''));
    }

    private async pilotAt(address: string, port = WIZ_PORT): Promise<{ result: WizPilotResult; from: string } | null> {
        const replies = await this.transport.exchange(
            [{ data: buildWizPacket('getPilot'), address, port }],
            this.timeoutMs,
        );
        for (const r of replies) {
            try {
                const parsed = parseWizPilot(JSON.parse(r.data.toString('utf8')));
                if (parsed) return { result: parsed, from: r.from };
            } catch { /* respuesta no JSON: se ignora */ }
        }
        return null;
    }

    private async modelOf(address: string, mac: string): Promise<string> {
        const cached = this.models.get(mac);
        if (cached !== undefined) return cached;
        let model = '';
        try {
            const replies = await this.transport.exchange(
                [{ data: buildWizPacket('getSystemConfig'), address, port: WIZ_PORT }],
                this.timeoutMs,
            );
            for (const r of replies) {
                try {
                    const json = JSON.parse(r.data.toString('utf8'));
                    const name = json?.result?.moduleName;
                    if (typeof name === 'string') { model = name; break; }
                } catch { /* sigue */ }
            }
        } catch { /* sin modelo: capacidades conservadoras */ }
        this.models.set(mac, model);
        return model;
    }

    async discover(): Promise<DiscoveredLight[]> {
        const replies = await this.transport.exchange(
            [{ data: buildWizPacket('getPilot'), address: this.broadcast, port: WIZ_PORT }],
            this.timeoutMs,
        );
        const byMac = new Map<string, { pilot: WizPilotResult; from: string }>();
        for (const r of replies) {
            try {
                const parsed = parseWizPilot(JSON.parse(r.data.toString('utf8')));
                if (parsed?.mac && !byMac.has(String(parsed.mac))) byMac.set(String(parsed.mac), { pilot: parsed, from: r.from });
            } catch { /* ignora */ }
        }
        const out: DiscoveredLight[] = [];
        for (const [mac, { from }] of byMac) {
            const model = await this.modelOf(from, mac);
            const id = mac;
            out.push({
                id, address: from, name: `WiZ ${mac.slice(-4).toUpperCase()}`,
                extra: { mac, model },
                capabilities: wizCapabilities(model),
            });
        }
        return out;
    }

    async getState(light: LightTarget): Promise<LightState | null> {
        const hit = await this.pilotAt(light.address);
        if (!hit) return null;
        if (!this.models.has(String(hit.result.mac))) await this.modelOf(hit.from, String(hit.result.mac));
        return wizStateFromPilot(hit.result);
    }

    private async sendPilot(light: LightTarget, paramsList: Array<Record<string, unknown>>): Promise<void> {
        await this.transport.send(paramsList.map((params) => ({
            data: buildWizPacket('setPilot', params), address: light.address, port: WIZ_PORT,
        })));
    }

    async setPower(light: LightTarget, on: boolean): Promise<void> {
        await this.sendPilot(light, [buildWizSetParams({ on })]);
    }

    async setBrightness(light: LightTarget, level: number): Promise<void> {
        await this.sendPilot(light, [buildWizSetParams({ level })]);
    }

    async setColor(light: LightTarget, color: Rgb): Promise<void> {
        await this.sendPilot(light, [buildWizSetParams({ color })]);
    }

    async setWhite(light: LightTarget, kelvin: number): Promise<void> {
        await this.sendPilot(light, [buildWizSetParams({ kelvin })]);
    }

    async applyEffect(light: LightTarget, effect: string, speed = 1): Promise<void> {
        const n = Number(effect);
        const sceneId = Number.isInteger(n) && WIZ_SCENES[n] ? n
            : Object.entries(WIZ_SCENES).find(([, name]) => name.toLowerCase() === String(effect).toLowerCase())?.[0];
        if (sceneId === undefined) {
            throw unsupported('wiz', `efecto "${effect}" (usa un sceneId 1-33 o su nombre)`);
        }
        const packets = [buildWizSetParams({ sceneId: Number(sceneId) })];
        // WiZ ignora la velocidad enviada junto al encendido: va en paquete aparte.
        if (speed !== 1) packets.push({ speed: Math.max(10, Math.min(200, Math.round(100 * speed))) });
        await this.sendPilot(light, packets);
    }

    async paint(): Promise<void> {
        throw unsupported('wiz', 'paint por LED');
    }
}

export { kelvinToRgb, slugId };
