/**
 * Contrato interno de los drivers de luces de la fachada `lights`.
 * Duck-typing deliberado (como hace DashHub): cada driver traduce el
 * vocabulario común (on/level/color/kelvin/efecto) a su protocolo LAN.
 * Sin dependencias nuevas: solo stdlib (dgram/net/fetch) vía transportes inyectables.
 */

export interface LightCapabilities {
    /** Enciende/apaga (todas las marcas de esta entrega lo soportan). */
    switch: boolean;
    /** Brillo 0..1 (las bombillas sí; los plugs Kasa no). */
    brightness: boolean;
    color: boolean;
    white: boolean;
    /** Rango kelvin válido si white=true (aproximado por marca). */
    kelvinRange?: [number, number];
    /** Efectos propios de la marca (sceneId/waveform/flow) vía applyEffect. */
    effects: boolean;
    /** Escenas guardadas en el dispositivo (solo ids/nombres propios). */
    scenes: boolean;
    /** Pintar N LEDs con colores por posición. */
    paint: boolean;
}

export interface LightTarget {
    /** Id estable de la marca (MAC, deviceId, ip…): compone la key `<brand>-<id>`. */
    id: string;
    name?: string;
    address: string;
    /** Datos propios del protocolo (mac binaria, modelo, token…). */
    extra?: Record<string, unknown>;
}

export interface LightState {
    on: boolean | null;
    /** 0..1 (null si la marca no lo reporta). */
    level: number | null;
    colorHex: string | null;
    kelvin: number | null;
    /** Nombre/id de efecto o escena en curso, si lo reporta. */
    effect: string | null;
}

export interface DiscoveredLight extends LightTarget {
    capabilities: LightCapabilities;
}

export interface Rgb { r: number; g: number; b: number }

export interface LightDriver {
    readonly brand: string;
    capabilities(light: LightTarget): LightCapabilities;
    discover(): Promise<DiscoveredLight[]>;
    getState(light: LightTarget): Promise<LightState | null>;
    setPower(light: LightTarget, on: boolean, fadeMs?: number): Promise<void>;
    setBrightness(light: LightTarget, level: number, fadeMs?: number): Promise<void>;
    setColor(light: LightTarget, rgb: Rgb, fadeMs?: number): Promise<void>;
    setWhite(light: LightTarget, kelvin: number, fadeMs?: number): Promise<void>;
    applyEffect(light: LightTarget, effect: string, speed?: number): Promise<void>;
    paint(light: LightTarget, colors: Rgb[], level?: number, fadeMs?: number): Promise<void>;
}

export function unsupported(brand: string, what: string): Error {
    return new Error(`${brand}: la operación "${what}" no está soportada por este driver/marca en esta entrega`);
}

export function clamp01(v: number): number {
    return Math.min(1, Math.max(0, v));
}

/** "#rrggbb" -> {r,g,b}. Pure. */
export function hexToRgb(hex: string): Rgb {
    const clean = String(hex ?? '').trim();
    if (!/^#[0-9a-fA-F]{6}$/.test(clean)) {
        throw new Error(`Color no válido: "${hex}". Usa formato #rrggbb (ej. #ff8800)`);
    }
    return {
        r: Number.parseInt(clean.slice(1, 3), 16),
        g: Number.parseInt(clean.slice(3, 5), 16),
        b: Number.parseInt(clean.slice(5, 7), 16),
    };
}

export function rgbToHex({ r, g, b }: Rgb): string {
    const c = (v: number) => Math.min(255, Math.max(0, Math.round(v))).toString(16).padStart(2, '0');
    return `#${c(r)}${c(g)}${c(b)}`;
}

/** rgb 0..255 -> hsv (h 0..360, s/v 0..1). Pure. */
export function rgbToHsv({ r, g, b }: Rgb): { h: number; s: number; v: number } {
    const rn = r / 255, gn = g / 255, bn = b / 255;
    const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn), d = max - min;
    let h = 0;
    if (d > 0) {
        if (max === rn) h = 60 * (((gn - bn) / d) % 6);
        else if (max === gn) h = 60 * ((bn - rn) / d + 2);
        else h = 60 * ((rn - gn) / d + 4);
    }
    if (h < 0) h += 360;
    return { h, s: max === 0 ? 0 : d / max, v: max };
}

/** Kelvin -> RGB blanco aproximado (Tanner Helland). Pure. */
export function kelvinToRgb(kelvin: number): Rgb {
    const t = Math.min(12000, Math.max(1000, kelvin)) / 100;
    const channel = (v: number) => Math.min(255, Math.max(0, Math.round(v)));
    const r = t <= 66 ? 255 : channel(329.698727446 * Math.pow(t - 60, -0.1332047592));
    const g = t <= 66 ? channel(99.4708025861 * Math.log(t) - 161.1195681661) : channel(288.1221695283 * Math.pow(t - 60, -0.0755148492));
    const b = t >= 66 ? 255 : t <= 19 ? 0 : channel(138.5177312231 * Math.log(t - 10) - 305.0447927307);
    return { r, g, b };
}

/** Slug estable para componer keys `<brand>-<id>`: minúsculas, sin separadores. */
export function slugId(id: string): string {
    return String(id).toLowerCase().replace(/[^a-z0-9]+/g, '') || 'light';
}
