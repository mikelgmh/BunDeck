/**
 * Registro compartido de luces descubiertas: lo puebla la fachada `lights`
 * al construirse/escanear y lo lee `smarthome-lan-watcher` (integración
 * `lights`) para refrescar estado sin segundo poller ni segundo escaneo.
 * En memoria a propósito: el escaneo LAN es bajo demanda (lights.detected).
 */
import type { LightDriver, LightTarget } from './drivers/types';

export interface RegisteredLight {
    key: string;
    brand: string;
    name: string;
    address: string;
    /** Id propio de la marca para delegar (deviceId/lightId/device…); si falta, `id`. */
    id: string;
    color: boolean;
    white: boolean;
    brightness: boolean;
    paint: boolean;
    effects: boolean;
    scenes: boolean;
    leds?: number;
    /** Driver directo (marcas nuevas sin plugin propio); undefined = delegada. */
    driver?: LightDriver;
    extra: Record<string, unknown>;
}

const registry = new Map<string, RegisteredLight>();

export function registerLights(entries: RegisteredLight[]): void {
    for (const e of entries) registry.set(e.key, e);
}

export function getRegisteredLight(key: string): RegisteredLight | null {
    return registry.get(key) ?? null;
}

export function listRegisteredLights(): RegisteredLight[] {
    return [...registry.values()];
}

export function clearRegisteredLights(): void {
    registry.clear();
}

/**
 * Nombre de variable normalizado por luz. El VariableStore solo admite
 * identificadores sin puntos (NAME_RE), así que `lights.<key>.on` de la
 * especificación se codifica como `lights_<key>_on` (key con guiones → `_`).
 */
export function lightsVarName(key: string, field: 'on' | 'level' | 'look'): string {
    const clean = String(key).replace(/[^a-zA-Z0-9_]/g, '_');
    return `lights_${clean}_${field}`;
}

export function toDriverTarget(entry: RegisteredLight): LightTarget {
    return { id: entry.id, name: entry.name, address: entry.address, extra: entry.extra };
}
