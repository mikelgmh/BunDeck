/**
 * Fachada de luces `lights` (item 259): vocabulario único multi-marca que
 * DELEGA en los pluginIds actuales (tapo/tuya/govee/nanoleaf/wled/hue-extra/
 * shelly/keylight) vía el ActionExecutor inyectado por el ActionRunner —el
 * mismo mecanismo que timer/utility/multiaction— y aloja drivers LAN propios
 * para WiZ/LIFX/Kasa/Yeelight (`./lights/drivers/`). Ningún pluginId viejo
 * cambia de nombre ni de semántica; Home Assistant queda fuera por diseño.
 *
 * Traducción fachada -> plugin delegado (resumen):
 * - tapo/tuya:  *.device {action, brightness %, colorHex, temperature 0-1000}
 * - govee:      toggle/brightness/color(r,g,b)/scene + devices-list (toggle lee estado)
 * - hue-extra:  toggle/brightness 1-254/color colorHex/white kelvin/scene sceneId
 * - nanoleaf:   nanoleaf {action on/off/toggle/brightness/color-temp/color/scene/read}
 * - wled:       power/brightness/color/white/preset/effect/palette/nightlight/sync/status
 * - shelly:     shelly {action on/off/toggle/read/power} (solo switch)
 * - keylight:   power{on}/brightness/temperature{kelvin}/preset/status
 * El estado normalizado se publica en el VariableStore como
 * `lights_<key>_on|_level|_look` (el store no admite puntos en nombres).
 */
import { WizDriver } from './lights/drivers/wiz';
import { LifxDriver } from './lights/drivers/lifx';
import { KasaDriver } from './lights/drivers/kasa';
import { YeelightDriver } from './lights/drivers/yeelight';
import {
    clamp01, hexToRgb, rgbToHex, slugId,
    type LightDriver, type LightState, type Rgb,
} from './lights/drivers/types';
import {
    lightsVarName, registerLights, toDriverTarget,
    type RegisteredLight,
} from './lights/registry';
import { getVariableStore } from '../variables/store';

export interface PluginContext {
    log: (level: string, message: string, meta?: any) => void;
    getSetting?: (key: string) => string | null;
    setSetting?: (key: string, value: string) => void;
    deleteSetting?: (key: string) => void;
}

export interface ActionHandler {
    (params: any, context: any): Promise<any>;
}

type Executor = (action: { type: string; parameters?: Record<string, any> }, context: any) => Promise<any>;
type SettingsReader = (pluginId: string, key: string) => string | null;
type VarPublisher = (name: string, value: unknown, type?: string) => Promise<void> | void;

export interface LightsPluginDeps {
    drivers?: Partial<Record<string, LightDriver>>;
    executor?: Executor;
    settingsReader?: SettingsReader;
    publishVar?: VarPublisher;
}

interface Entry extends RegisteredLight { }

/** Ambientes comunes aplicados como color/blanco+nivel donde no hay efecto propio. */
export const AMBIENCES: Record<string, { kelvin?: number; colorHex?: string; level: number }> = {
    relax: { kelvin: 2700, level: 0.6 },
    reading: { kelvin: 4000, level: 1 },
    focus: { kelvin: 6000, level: 1 },
    night: { colorHex: '#ff6a14', level: 0.1 },
    blue: { colorHex: '#1e46ff', level: 0.8 },
    cinema: { colorHex: '#4a24c8', level: 0.25 },
    romance: { colorHex: '#ff2e6d', level: 0.45 },
};

const NEW_BRANDS = ['wiz', 'lifx', 'kasa', 'yeelight'] as const;

/** Parsea el setting `addresses` (una por línea `brand:address[:extra]`). Pure. */
export function parseManualAddresses(text: string): Array<{ brand: string; address: string; extra: string }> {
    return String(text ?? '')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#'))
        .map((l) => {
            const parts = l.split(':');
            const brand = (parts[0] ?? '').trim().toLowerCase();
            const address = (parts[1] ?? '').trim();
            const extra = parts.slice(2).join(':').trim();
            return { brand, address, extra };
        })
        .filter((x) => x.brand && x.address);
}

/** Kelvin -> escala 0..1000 de Tapo (2500..6500). Pure. */
export function kelvinToTapoTemp(kelvin: number): number {
    return Math.min(1000, Math.max(0, Math.round(((kelvin - 2500) / 4000) * 1000)));
}

/** Kelvin -> escala 0..1000 de Tuya (2000..9000 lineal, aproximado). Pure. */
export function kelvinToTuyaTemp(kelvin: number): number {
    return Math.min(1000, Math.max(0, Math.round(((kelvin - 2000) / 7000) * 1000)));
}

export function keyFor(brand: string, id: string): string {
    return `${brand}-${slugId(id)}`;
}

const lightProp = {
    type: 'string', title: 'Luz',
    description: 'Luz de la fachada: su clave (wiz-<mac>, tuya-<id>…), all (todas) o all-<marca>',
    ui: { component: 'input', type: 'text', placeholder: 'wiz-aabbcc112233' },
    i18n: { es: { title: 'Luz', description: 'Clave de la luz, all (todas) o all-<marca>', placeholder: 'ej. wiz-aabb…' }, en: { title: 'Light', description: 'Light key, all (every light) or all-<brand>', placeholder: 'e.g. wiz-aabb…' } },
};
const fadeProp = {
    type: 'integer', title: 'Desvanecido (ms)',
    description: 'Transición en ms 0-10000 (0 = inmediata; la aplican los drivers con fade: LIFX)',
    minimum: 0, maximum: 10000, default: 0,
    ui: { component: 'input', type: 'number', placeholder: '0' },
    i18n: { es: { title: 'Desvanecido (ms)', description: 'Transición en ms (0 = inmediata)', placeholder: '0' }, en: { title: 'Fade (ms)', description: 'Fade in ms (0 = immediate)', placeholder: '0' } },
};
const colorHexProp = {
    type: 'string', title: 'Color',
    description: 'Color #rrggbb',
    ui: { component: 'hsl-color' },
    i18n: { es: { title: 'Color', description: 'Color #rrggbb' }, en: { title: 'Colour', description: 'Colour as #rrggbb' } },
};

export class LightsPlugin {
    private context: PluginContext;
    private executor: Executor | null;
    private settingsReader: SettingsReader | null;
    private publishVar: VarPublisher;
    private drivers = new Map<string, LightDriver>();
    private entries = new Map<string, Entry>();
    private building: Promise<void> | null = null;
    private built = false;
    private lastScanAt = 0;

    constructor(context: PluginContext, deps: LightsPluginDeps = {}) {
        this.context = context;
        this.executor = deps.executor ?? null;
        this.settingsReader = deps.settingsReader ?? null;
        this.publishVar = deps.publishVar ?? (async (name: string, value: unknown, type?: string) => {
            try { await getVariableStore().set(name, value, { type, source: 'integration:lights' }); } catch { /* best-effort */ }
        });
        const defaults: Record<string, LightDriver> = {
            wiz: new WizDriver(), lifx: new LifxDriver(), kasa: new KasaDriver(), yeelight: new YeelightDriver(),
        };
        for (const [brand, driver] of Object.entries({ ...defaults, ...(deps.drivers ?? {}) })) {
            if (driver) this.drivers.set(brand, driver);
        }
    }

    /** Mismo mecanismo que timer/utility: el ActionRunner inyecta su executeAction. */
    public setActionExecutor(executor: Executor): void {
        this.executor = executor;
    }

    /** Lee settings de OTROS plugins por su clave namespaced real (`plugin.<id>.<key>`). */
    public setSettingsReader(reader: SettingsReader): void {
        this.settingsReader = reader;
    }

    private setting(key: string): string | null {
        try {
            const v = this.context.getSetting?.(key);
            return typeof v === 'string' && v.length > 0 ? v : null;
        } catch { return null; }
    }

    private otherSetting(pluginId: string, key: string): string | null {
        try {
            const v = this.settingsReader ? this.settingsReader(pluginId, key) : null;
            if (v) return v;
        } catch { /* sin reader: el plugin delegado usa sus propios settings al ser invocado */ }
        return null;
    }

    public getManifest() {
        return {
            id: 'lights',
            name: 'Luces (fachada)',
            version: '1.0.0',
            description: 'Una sola fachada para todas tus luces: WiZ/LIFX/Kasa/Yeelight directos y Tapo/Tuya/Govee/Nanoleaf/WLED/Hue/Shelly/KeyLight delegados en sus plugins actuales',
            i18n: {
                es: {
                    name: 'Luces (fachada)', description: 'Una sola fachada para todas tus luces (WiZ, LIFX, Kasa, Yeelight y las marcas con plugin propio, delegadas sin duplicar credenciales)',
                    instructions: 'Fachada multi-marca: elige la luz por su clave (mira «Listar luces») y usa siempre las mismas acciones («Luz», «Color», «Blanco»…).\n\n1. Las marcas con plugin propio (Tapo, Tuya, Govee, Nanoleaf, WLED, Hue, Shelly, KeyLight) se delegan: sus credenciales siguen en SUS ajustes, aquí no se copian.\n2. WiZ/LIFX/Kasa/Yeelight se descubren en tu LAN (acción «Detectar luces»): sin cuentas.\n3. Dirección manual (ajuste «Direcciones manuales», una por línea, formato marca:dirección[:extra]): wiz:192.168.1.50 · lifx:192.168.1.51:<mac> · kasa:192.168.1.52 · yeelight:192.168.1.53 · hue:<lightId> · govee:<deviceMac>:<modelo> · tapo:<ipOId> · tuya:<deviceId> · wled:<ip> · nanoleaf:<ip> · shelly:<ip> · keylight:<ip>.',
                },
                en: {
                    name: 'Lights (facade)', description: 'One facade for all your lights (WiZ, LIFX, Kasa, Yeelight plus delegated own-plugin brands, credentials stay in their plugins)',
                    instructions: 'Multi-brand facade: pick the light by its key (see “List lights”) and always use the same actions (“Light”, “Color”, “White”…).\n\n1. Brands with their own plugin (Tapo, Tuya, Govee, Nanoleaf, WLED, Hue, Shelly, KeyLight) are delegated: their credentials stay in THEIR settings, nothing is copied here.\n2. WiZ/LIFX/Kasa/Yeelight are discovered on your LAN (“Detect lights” action): no accounts.\n3. Manual addresses (setting “Manual addresses”, one per line, brand:address[:extra] format): wiz:192.168.1.50 · lifx:192.168.1.51:<mac> · kasa:192.168.1.52 · yeelight:192.168.1.53 · hue:<lightId> · govee:<deviceMac>:<model> · tapo:<ipOrId> · tuya:<deviceId> · wled:<ip> · nanoleaf:<ip> · shelly:<ip> · keylight:<ip>.',
                },
            },
            author: 'BunDeck',
            category: 'integrations',
            permissions: ['http', 'network'],
            settingsSchema: {
                type: 'object',
                properties: {
                    addresses: {
                        type: 'string', title: 'Direcciones manuales',
                        description: 'Una por línea, formato marca:dirección[:extra] (ej. wiz:192.168.1.50). Ver instrucciones del plugin.',
                        ui: { component: 'textarea', placeholder: 'wiz:192.168.1.50\ntuya:<deviceId>' },
                        i18n: { es: { title: 'Direcciones manuales', description: 'Una por línea: marca:dirección[:extra]', placeholder: 'wiz:192.168.1.50' }, en: { title: 'Manual addresses', description: 'One per line: brand:address[:extra]', placeholder: 'wiz:192.168.1.50' } },
                    },
                    scanOnStart: {
                        type: 'boolean', title: 'Escanear al arrancar',
                        description: 'Al primer uso, descubrir WiZ/LIFX/Kasa/Yeelight en la LAN (una vez; luego usa «Detectar luces»)',
                        default: true,
                        ui: { component: 'toggle', labelOn: 'Sí', labelOff: 'No' },
                        i18n: { es: { title: 'Escanear al arrancar', description: 'Descubrir marcas LAN al primer uso (una vez)' }, en: { title: 'Scan on start', description: 'Discover LAN brands on first use (once)' } },
                    },
                },
                required: [],
            },
            instructions: 'Fachada multi-marca: credenciales de cada marca en SU plugin; aquí solo direcciones manuales (marca:dirección[:extra] por línea) y escaneo LAN bajo demanda.',
            actions: [
                {
                    id: 'light', name: 'Luz (encender/apagar)', icon: 'Lightbulb',
                    description: 'Enciende, apaga o alterna una luz o grupo (all / all-<marca>)',
                    i18n: { es: { name: 'Luz (encender/apagar)', description: 'Enciende, apaga o alterna una luz o grupo (all / all-<marca>)' }, en: { name: 'Light (on/off)', description: 'Turn a light or group (all / all-<brand>) on, off or toggle' } },
                    surface: 'control', component: 'smart-home',
                    optionsFrom: { field: 'light', sourceAction: 'list', cacheMs: 30000, forwardParams: [] },
                    schema: {
                        type: 'object',
                        properties: {
                            light: { ...lightProp, default: 'all' },
                            mode: {
                                type: 'string', title: 'Qué hacer',
                                enum: ['toggle', 'on', 'off'], default: 'toggle',
                                ui: { component: 'select', options: [{ value: 'toggle', label: 'Alternar' }, { value: 'on', label: 'Encender' }, { value: 'off', label: 'Apagar' }] },
                                i18n: { es: { title: 'Qué hacer', description: 'Qué hacer con la luz', options: { toggle: 'Alternar', on: 'Encender', off: 'Apagar' } }, en: { title: 'What to do', description: 'What to do with the light', options: { toggle: 'Toggle', on: 'Turn on', off: 'Turn off' } } },
                            },
                            fadeMs: fadeProp,
                        },
                        required: ['light'],
                    },
                },
                {
                    id: 'brightness', name: 'Brillo (slider)', icon: 'Sun',
                    description: 'Slider de brillo 0 a 1; al tocar la tecla se alterna (tap -> lights.light)',
                    i18n: { es: { name: 'Brillo (slider)', description: 'Slider de brillo 0 a 1; un toque alterna encendido' }, en: { name: 'Brightness (slider)', description: 'Brightness slider 0 to 1; tap to toggle power' } },
                    surface: 'control', component: 'smart-home',
                    optionsFrom: { field: 'light', sourceAction: 'list', cacheMs: 30000, forwardParams: [] },
                    schema: {
                        type: 'object',
                        properties: { light: { ...lightProp, default: 'all' } },
                        required: ['light'],
                    },
                },
                {
                    id: 'set-brightness', name: 'Fijar brillo (%)', icon: 'Sun',
                    description: 'Fija el brillo en porcentaje (0 apaga) con desvanecido opcional',
                    i18n: { es: { name: 'Fijar brillo (%)', description: 'Fija el brillo en porcentaje (0 apaga)' }, en: { name: 'Set brightness (%)', description: 'Set brightness in percent (0 turns off)' } },
                    surface: 'control', component: 'smart-home',
                    optionsFrom: { field: 'light', sourceAction: 'list', cacheMs: 30000, forwardParams: [] },
                    schema: {
                        type: 'object',
                        properties: {
                            light: { ...lightProp, default: 'all' },
                            percent: {
                                type: 'integer', title: 'Porcentaje', minimum: 0, maximum: 100, default: 50,
                                ui: { component: 'fill-slider', unit: '%' },
                                i18n: { es: { title: 'Porcentaje', description: 'Brillo en porcentaje (0 apaga)', placeholder: '50' }, en: { title: 'Percent', description: 'Brightness in percent (0 turns off)', placeholder: '50' } },
                            },
                            fadeMs: fadeProp,
                        },
                        required: ['light', 'percent'],
                    },
                },
                {
                    id: 'color', name: 'Color', icon: 'Palette',
                    description: 'Cambia el color de la luz (solo marcas con color)',
                    i18n: { es: { name: 'Color', description: 'Cambia el color de la luz (solo marcas con color)' }, en: { name: 'Color', description: 'Set the light color (color brands only)' } },
                    surface: 'control', component: 'smart-home',
                    optionsFrom: { field: 'light', sourceAction: 'list', cacheMs: 30000, forwardParams: [] },
                    schema: {
                        type: 'object',
                        properties: {
                            light: { ...lightProp, default: 'all' },
                            colorHex: colorHexProp,
                            fadeMs: fadeProp,
                        },
                        required: ['light', 'colorHex'],
                    },
                },
                {
                    id: 'white', name: 'Blanco (temperatura)', icon: 'Sun',
                    description: 'Fija la temperatura de blanco en kelvin (error claro si la marca no tiene blanco)',
                    i18n: { es: { name: 'Blanco (temperatura)', description: 'Fija la temperatura de blanco en kelvin' }, en: { name: 'White temperature', description: 'Set white color temperature in kelvin' } },
                    surface: 'control', component: 'smart-home',
                    optionsFrom: { field: 'light', sourceAction: 'list', cacheMs: 30000, forwardParams: [] },
                    schema: {
                        type: 'object',
                        properties: {
                            light: { ...lightProp, default: 'all' },
                            kelvin: {
                                type: 'integer', title: 'Kelvin', minimum: 2000, maximum: 9000, default: 2700,
                                ui: { component: 'gradient-slider', gradient: 'linear-gradient(90deg,#ffb45e,#fff3e0,#ffffff,#d8e6ff,#a9c4ff)' },
                                i18n: { es: { title: 'Kelvin', description: 'Temperatura de blanco en kelvin', placeholder: '2700' }, en: { title: 'Kelvin', description: 'White temperature in kelvin', placeholder: '2700' } },
                            },
                            fadeMs: fadeProp,
                        },
                        required: ['light', 'kelvin'],
                    },
                },
                {
                    id: 'effect', name: 'Efecto / ambiente', icon: 'Sparkles',
                    description: 'Aplica un ambiente común (relax, focus…) o un efecto propio de la marca (wiz:Ocean, nanoleaf:Fireworks…)',
                    i18n: { es: { name: 'Efecto / ambiente', description: 'Ambiente común o efecto propio de la marca' }, en: { name: 'Effect / ambience', description: 'Shared ambience or brand effect' } },
                    surface: 'control', component: 'smart-home',
                    optionsFrom: { field: 'effect', sourceAction: 'effects', cacheMs: 30000, forwardParams: ['light'] },
                    schema: {
                        type: 'object',
                        properties: {
                            light: { ...lightProp, default: 'all' },
                            effect: {
                                type: 'string', title: 'Efecto',
                                description: 'Ambiente (relax, reading, focus, night, blue, cinema, romance) o efecto de marca (wiz:Ocean, yeelight:rainbow, wled:12, nanoleaf:Fireworks, govee:Sunset)',
                                ui: { component: 'input', type: 'text', placeholder: 'relax' },
                                i18n: { es: { title: 'Efecto', description: 'Ambiente común o efecto de marca', placeholder: 'ej. relax' }, en: { title: 'Effect', description: 'Shared ambience or brand effect', placeholder: 'e.g. relax' } },
                            },
                            speed: {
                                type: 'string', title: 'Velocidad',
                                enum: ['slow', 'normal', 'fast'], default: 'normal',
                                ui: { component: 'select', options: [{ value: 'slow', label: 'Lenta' }, { value: 'normal', label: 'Normal' }, { value: 'fast', label: 'Rápida' }] },
                                i18n: { es: { title: 'Velocidad', description: 'Velocidad del efecto', options: { slow: 'Lenta', normal: 'Normal', fast: 'Rápida' } }, en: { title: 'Speed', description: 'Effect speed', options: { slow: 'Slow', normal: 'Normal', fast: 'Fast' } } },
                            },
                            fadeMs: fadeProp,
                        },
                        required: ['light', 'effect'],
                    },
                },
                {
                    id: 'scene', name: 'Escena del puente', icon: 'Star',
                    description: 'Activa una escena Hue por su id (única marca puente con escenas en esta entrega)',
                    i18n: { es: { name: 'Escena del puente', description: 'Activa una escena Hue por su id' }, en: { name: 'Bridge scene', description: 'Activate a Hue scene by id' } },
                    surface: 'control', component: 'smart-home',
                    schema: {
                        type: 'object',
                        properties: {
                            scene: {
                                type: 'string', title: 'ID de escena',
                                description: 'Id de la escena en el puente Hue',
                                ui: { component: 'input', type: 'text', placeholder: 'abc123…' },
                                i18n: { es: { title: 'ID de escena', description: 'Id de la escena en el puente Hue', placeholder: 'abc123…' }, en: { title: 'Scene id', description: 'Hue bridge scene id', placeholder: 'abc123…' } },
                            },
                        },
                        required: ['scene'],
                    },
                },
                {
                    id: 'paint', name: 'Pintar LEDs', icon: 'Palette',
                    description: 'Pinta colores por posición (solo tiras con paint: LIFX con zonas)',
                    i18n: { es: { name: 'Pintar LEDs', description: 'Colores por posición (solo tiras con paint)' }, en: { name: 'Paint LEDs', description: 'Per-position colors (paint strips only)' } },
                    surface: 'control', component: 'smart-home',
                    optionsFrom: { field: 'light', sourceAction: 'list', cacheMs: 30000, forwardParams: [] },
                    schema: {
                        type: 'object',
                        properties: {
                            light: lightProp,
                            colors: {
                                type: 'array', title: 'Colores', description: 'Lista de colores #rrggbb, uno por LED/posición',
                                items: { type: 'string' },
                                ui: { component: 'input', type: 'text', placeholder: '#ff0000,#00ff00' },
                                i18n: { es: { title: 'Colores', description: 'Colores #rrggbb por LED', placeholder: 'ej. #ff0000,#00ff00' }, en: { title: 'Colors', description: 'Per-LED #rrggbb colors', placeholder: 'e.g. #ff0000,#00ff00' } },
                            },
                            fadeMs: fadeProp,
                        },
                        required: ['light', 'colors'],
                    },
                },
                {
                    id: 'flash', name: 'Parpadear (alerta)', icon: 'AlertTriangle',
                    description: 'Parpadea en un color y vuelve al estado previo (requiere lectura de estado; si no se puede leer, error sin parpadear)',
                    i18n: { es: { name: 'Parpadear (alerta)', description: 'Parpadeo transitorio con vuelta al estado previo' }, en: { name: 'Flash (alert)', description: 'Transient blink, then restores the previous state' } },
                    surface: 'control', component: 'smart-home',
                    optionsFrom: { field: 'light', sourceAction: 'list', cacheMs: 30000, forwardParams: [] },
                    schema: {
                        type: 'object',
                        properties: {
                            light: { ...lightProp, default: 'all' },
                            colorHex: { ...colorHexProp, default: '#ff3b30' },
                            times: {
                                type: 'integer', title: 'Destellos', minimum: 1, maximum: 10, default: 3,
                                ui: { component: 'input', type: 'number', placeholder: '3' },
                                i18n: { es: { title: 'Destellos', description: 'Número de destellos (1-10)', placeholder: '3' }, en: { title: 'Flashes', description: 'Number of flashes (1-10)', placeholder: '3' } },
                            },
                        },
                        required: [],
                    },
                },
                {
                    id: 'rename', name: 'Renombrar luz', icon: 'Pencil',
                    description: 'Asigna un alias a una luz (persiste en los ajustes de la fachada)',
                    i18n: { es: { name: 'Renombrar luz', description: 'Asigna un alias persistente a una luz' }, en: { name: 'Rename light', description: 'Set a persistent alias for a light' } },
                    surface: 'control', component: 'smart-home',
                    optionsFrom: { field: 'light', sourceAction: 'list', cacheMs: 30000, forwardParams: [] },
                    schema: {
                        type: 'object',
                        properties: {
                            light: lightProp,
                            name: {
                                type: 'string', title: 'Nombre nuevo',
                                description: 'Alias a mostrar (vacío restaura el nombre de la marca)',
                                ui: { component: 'input', type: 'text', placeholder: 'Luz del salón' },
                                i18n: { es: { title: 'Nombre nuevo', description: 'Alias a mostrar (vacío = nombre de la marca)', placeholder: 'Luz del salón' }, en: { title: 'New name', description: 'Display alias (empty = brand name)', placeholder: 'Living room light' } },
                            },
                        },
                        required: ['light'],
                    },
                },
                {
                    id: 'list', name: 'Listar luces', icon: 'List',
                    description: 'Estado completo del registro con capacidades por luz (sin leer cada dispositivo)',
                    i18n: { es: { name: 'Listar luces', description: 'Registro completo con capacidades por luz' }, en: { name: 'List lights', description: 'Full registry with per-light capabilities' } },
                    schema: { type: 'object', properties: {}, required: [] },
                },
                {
                    id: 'effects', name: 'Efectos disponibles', icon: 'Sparkles',
                    description: 'Lista de ambientes/efectos para el selector de «Efecto / ambiente»',
                    i18n: { es: { name: 'Efectos disponibles', description: 'Ambientes y efectos para el selector' }, en: { name: 'Available effects', description: 'Ambiences/effects for the picker' } },
                    hidden: true,
                    schema: {
                        type: 'object',
                        properties: { light: { ...lightProp, default: 'all' } },
                        required: [],
                    },
                },
                {
                    id: 'detected', name: 'Detectar luces (setup)', icon: 'Radar',
                    description: 'Escanea la LAN buscando WiZ/LIFX/Kasa/Yeelight y refresca el registro',
                    i18n: { es: { name: 'Detectar luces (setup)', description: 'Escanea la LAN (WiZ/LIFX/Kasa/Yeelight) y refresca el registro' }, en: { name: 'Detect lights (setup)', description: 'Scan the LAN (WiZ/LIFX/Kasa/Yeelight) and refresh the registry' } },
                    hidden: true,
                    timeoutMs: 30000,
                    schema: { type: 'object', properties: {}, required: [] },
                },
            ],
        };
    }

    public getActionHandlers(): Map<string, ActionHandler> {
        const handlers = new Map<string, ActionHandler>();
        handlers.set('light', this.executeLight.bind(this));
        handlers.set('brightness', this.executeBrightness.bind(this));
        handlers.set('set-brightness', this.executeSetBrightness.bind(this));
        handlers.set('color', this.executeColor.bind(this));
        handlers.set('white', this.executeWhite.bind(this));
        handlers.set('effect', this.executeEffect.bind(this));
        handlers.set('scene', this.executeScene.bind(this));
        handlers.set('paint', this.executePaint.bind(this));
        handlers.set('flash', this.executeFlash.bind(this));
        handlers.set('rename', this.executeRename.bind(this));
        handlers.set('list', this.executeList.bind(this));
        handlers.set('effects', this.executeEffects.bind(this));
        handlers.set('detected', this.executeDetected.bind(this));
        return handlers;
    }

    // ---------- registro ----------

    private aliases(): Record<string, string> {
        try {
            const raw = this.setting('aliases');
            const parsed = raw ? JSON.parse(raw) : {};
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch { return {}; }
    }

    private addEntry(entry: Entry): void {
        const alias = this.aliases()[entry.key];
        if (alias) entry.name = alias;
        this.entries.set(entry.key, entry);
    }

    private syncShared(): void {
        registerLights([...this.entries.values()].map((e) => ({
            key: e.key, brand: e.brand, name: e.name, address: e.address, id: e.id,
            color: e.color, white: e.white, brightness: e.brightness, paint: e.paint,
            effects: e.effects, scenes: e.scenes, leds: e.leds, driver: e.driver, extra: e.extra,
        })));
    }

    private exec(type: string, parameters: Record<string, any> = {}): Promise<any> {
        if (!this.executor) {
            throw new Error('Fachada de luces sin ejecutor interno: el ActionRunner debe inyectarlo (setActionExecutor)');
        }
        return this.executor({ type, parameters }, { source: 'lights-facade' } as any);
    }

    private async enumerateDelegated(): Promise<void> {
        // Cada plugin delegado lee SUS settings al ser invocado: enumerar no
        // copia credenciales, solo pide su listado público.
        const tryAdd = async (fn: () => Promise<void>) => { try { await fn(); } catch { /* marca no configurada: se omite */ } };
        await tryAdd(async () => {
            const res = await this.exec('hue-extra.lights-list', {});
            for (const l of res?.lights ?? []) {
                this.addEntry({
                    key: keyFor('hue', String(l.id)), brand: 'hue', id: String(l.id),
                    name: l.name ?? `Hue ${l.id}`, address: '', color: true, white: true, brightness: true,
                    paint: false, effects: false, scenes: true, extra: { lightId: String(l.id) },
                });
            }
        });
        await tryAdd(async () => {
            const res = await this.exec('govee.devices-list', {});
            for (const d of res?.devices ?? []) {
                this.addEntry({
                    key: keyFor('govee', d.device), brand: 'govee', id: String(d.device),
                    name: d.name ?? `Govee ${d.device}`, address: '', color: true, white: false, brightness: true,
                    paint: false, effects: true, scenes: false, extra: { device: d.device, model: d.model ?? '' },
                });
            }
        });
        await tryAdd(async () => {
            const res = await this.exec('tuya.device-list', {});
            for (const o of res?.options ?? []) {
                this.addEntry({
                    key: keyFor('tuya', o.value), brand: 'tuya', id: String(o.value),
                    name: String(o.label ?? o.value).split(' (')[0], address: '', color: true, white: true, brightness: true,
                    paint: false, effects: false, scenes: false, extra: { deviceId: String(o.value) },
                });
            }
        });
        await tryAdd(async () => {
            const res = await this.exec('tapo.device-list', {});
            for (const o of res?.options ?? []) {
                const id = String(o.value);
                this.addEntry({
                    key: keyFor('tapo', o.deviceId ?? id), brand: 'tapo', id,
                    name: String(o.label ?? id), address: String(o.ip ?? id), color: true, white: true, brightness: true,
                    paint: false, effects: false, scenes: false, extra: { deviceIp: id, deviceId: o.deviceId ?? id },
                });
            }
        });
    }

    private addSingletonDelegated(): void {
        const hostOf = (plugin: string, key: string, fallbackKey = 'host') =>
            this.otherSetting(plugin, key) ?? this.otherSetting(plugin, fallbackKey) ?? '';
        const wledHost = hostOf('wled', 'host');
        this.addEntry({
            key: wledHost ? keyFor('wled', wledHost) : 'wled-default', brand: 'wled', id: wledHost || 'default',
            name: wledHost ? `WLED ${wledHost}` : 'WLED', address: wledHost, color: true, white: true, brightness: true,
            paint: false, effects: true, scenes: true, extra: { host: wledHost, port: this.otherSetting('wled', 'port') ?? undefined },
        });
        const nanoHost = hostOf('nanoleaf', 'nanoleafHost');
        this.addEntry({
            key: nanoHost ? keyFor('nanoleaf', nanoHost) : 'nanoleaf-default', brand: 'nanoleaf', id: nanoHost || 'default',
            name: nanoHost ? `Nanoleaf ${nanoHost}` : 'Nanoleaf', address: nanoHost, color: true, white: true, brightness: true,
            paint: false, effects: true, scenes: true, extra: { host: nanoHost },
        });
        const shellyHost = this.otherSetting('shelly', 'shellyHost') ?? '';
        this.addEntry({
            key: shellyHost ? keyFor('shelly', shellyHost) : 'shelly-default', brand: 'shelly', id: shellyHost || 'default',
            name: shellyHost ? `Shelly ${shellyHost}` : 'Shelly', address: shellyHost, color: false, white: false, brightness: false,
            paint: false, effects: false, scenes: false, extra: { host: shellyHost },
        });
        const keylightHost = hostOf('keylight', 'host');
        this.addEntry({
            key: keylightHost ? keyFor('keylight', keylightHost) : 'keylight-default', brand: 'keylight', id: keylightHost || 'default',
            name: keylightHost ? `Key Light ${keylightHost}` : 'Key Light', address: keylightHost, color: false, white: true, brightness: true,
            paint: false, effects: false, scenes: false, extra: { host: keylightHost },
        });
    }

    private addManual(): void {
        for (const m of parseManualAddresses(this.setting('addresses') ?? '')) {
            const { brand, address, extra } = m;
            const base = { color: true, white: true, brightness: true, paint: false, effects: false, scenes: false, extra: {} as Record<string, unknown> };
            switch (brand) {
                case 'wiz': case 'lifx': case 'kasa': case 'yeelight': {
                    const driver = this.drivers.get(brand);
                    const id = brand === 'lifx' && extra ? extra : address;
                    const entry: Entry = {
                        ...base, key: keyFor(brand, brand === 'lifx' && extra ? extra : address), brand, id,
                        name: `${brand} ${address}`, address,
                        driver, extra: extra ? { mac: extra } : {},
                    };
                    if (driver) {
                        try {
                            const caps = driver.capabilities({ id, address, extra: entry.extra });
                            entry.color = caps.color; entry.white = caps.white; entry.brightness = caps.brightness;
                            entry.paint = caps.paint; entry.effects = caps.effects; entry.scenes = caps.scenes;
                        } catch { /* capacidades base */ }
                    }
                    this.addEntry(entry);
                    break;
                }
                case 'hue':
                    this.addEntry({ ...base, key: keyFor('hue', address), brand: 'hue', id: address, name: `Hue ${address}`, address: '', scenes: true, extra: { lightId: address } });
                    break;
                case 'govee':
                    this.addEntry({ ...base, key: keyFor('govee', address), brand: 'govee', id: address, name: `Govee ${address}`, address: '', white: false, effects: true, extra: { device: address, model: extra } });
                    break;
                case 'tapo':
                    this.addEntry({ ...base, key: keyFor('tapo', address), brand: 'tapo', id: address, name: `Tapo ${address}`, address, extra: { deviceIp: address } });
                    break;
                case 'tuya':
                    this.addEntry({ ...base, key: keyFor('tuya', address), brand: 'tuya', id: address, name: `Tuya ${address}`, address: '', extra: { deviceId: address } });
                    break;
                case 'wled':
                    this.addEntry({ ...base, key: keyFor('wled', address), brand: 'wled', id: address, name: `WLED ${address}`, address, effects: true, scenes: true, extra: { host: address } });
                    break;
                case 'nanoleaf':
                    this.addEntry({ ...base, key: keyFor('nanoleaf', address), brand: 'nanoleaf', id: address, name: `Nanoleaf ${address}`, address, effects: true, scenes: true, extra: { host: address } });
                    break;
                case 'shelly':
                    this.addEntry({ ...base, key: keyFor('shelly', address), brand: 'shelly', id: address, name: `Shelly ${address}`, address, color: false, white: false, brightness: false, extra: { host: address, relay: extra || undefined } });
                    break;
                case 'keylight':
                    this.addEntry({ ...base, key: keyFor('keylight', address), brand: 'keylight', id: address, name: `Key Light ${address}`, address, color: false, extra: { host: address } });
                    break;
                default:
                    this.context.log('warn', `lights: marca manual desconocida "${brand}" (línea ignorada)`);
            }
        }
    }

    private async scanNewBrands(force = false): Promise<DiscoveredLightCount> {
        const now = Date.now();
        if (!force && now - this.lastScanAt < 10_000) return { scanned: 0, found: 0 };
        this.lastScanAt = now;
        let found = 0;
        for (const brand of NEW_BRANDS) {
            const driver = this.drivers.get(brand);
            if (!driver) continue;
            try {
                const lights = await driver.discover();
                found += lights.length;
                for (const l of lights) {
                    this.addEntry({
                        key: keyFor(brand, l.id), brand, id: l.id, name: l.name ?? `${brand} ${l.id}`,
                        address: l.address, color: l.capabilities.color, white: l.capabilities.white,
                        brightness: l.capabilities.brightness, paint: l.capabilities.paint,
                        effects: l.capabilities.effects, scenes: l.capabilities.scenes,
                        driver, extra: l.extra ?? {},
                    });
                }
            } catch (e) {
                this.context.log('warn', `lights: escaneo ${brand} falló: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
        this.syncShared();
        return { scanned: NEW_BRANDS.length, found };
    }

    private async ensureRegistry(scan = false): Promise<void> {
        if (this.building) return this.building;
        this.building = (async () => {
            this.addSingletonDelegated();
            this.addManual();
            await this.enumerateDelegated().catch(() => {});
            const scanOnStart = this.setting('scanOnStart') !== 'false';
            if (scan || scanOnStart) await this.scanNewBrands(scan).catch(() => {});
            this.syncShared();
            this.built = true;
        })().finally(() => { this.building = null; });
        return this.building;
    }

    private async resolveTargets(lightParam: string): Promise<Entry[]> {
        await this.ensureRegistry();
        const light = String(lightParam ?? '').trim();
        if (!light) throw new Error('Elige una luz (o "all" para todas)');
        if (light === 'all') return [...this.entries.values()];
        if (light.startsWith('all-')) {
            const brand = light.slice(4);
            const members = [...this.entries.values()].filter((e) => e.brand === brand);
            if (members.length === 0) throw new Error(`No hay luces registradas de la marca "${brand}" (detecta con «Detectar luces» o añade su dirección manual)`);
            return members;
        }
        const entry = this.entries.get(light);
        if (!entry) {
            throw new Error(`Luz "${light}" no encontrada en el registro: usa «Listar luces» o «Detectar luces» (las luces solo-vía-Home-Assistant no aparecen en esta fachada)`);
        }
        return [entry];
    }

    // ---------- estado normalizado ----------

    private async publishState(entry: Entry, state: Partial<LightState>): Promise<void> {
        try {
            if (state.on !== undefined && state.on !== null) await this.publishVar(lightsVarName(entry.key, 'on'), state.on, 'bool');
            if (state.level !== undefined && state.level !== null) await this.publishVar(lightsVarName(entry.key, 'level'), Math.round(clamp01(state.level) * 100) / 100, 'numeric');
            const look = state.effect ?? state.colorHex ?? (state.kelvin ? `${Math.round(state.kelvin)}K` : null);
            if (look) await this.publishVar(lightsVarName(entry.key, 'look'), look, 'text');
        } catch { /* best-effort */ }
    }

    private stateFromResult(entry: Entry, res: any, fallback: Partial<LightState>): LightState {
        const on = typeof res?.on === 'boolean' ? res.on : res?.state === 'on' ? true : res?.state === 'off' ? false : fallback.on ?? null;
        const level = typeof res?.brightness === 'number'
            ? (entry.brand === 'hue' ? res.brightness / 254 : res.brightness / 100)
            : typeof res?.level === 'number' ? res.level : fallback.level ?? null;
        return {
            on,
            level: level !== null && level !== undefined ? clamp01(level) : null,
            colorHex: res?.colorHex ?? fallback.colorHex ?? null,
            kelvin: res?.kelvin ?? fallback.kelvin ?? null,
            effect: res?.effect ?? fallback.effect ?? null,
        };
    }

    /** Lee estado de una entrada: driver directo o lectura del plugin delegado. */
    async readState(entry: Entry): Promise<LightState | null> {
        try {
            if (entry.driver) {
                return await entry.driver.getState(toDriverTarget(entry));
            }
            switch (entry.brand) {
                case 'tapo': {
                    const r = await this.exec('tapo.device', { deviceIp: entry.extra.deviceIp ?? entry.id, action: 'read' });
                    return { on: typeof r?.on === 'boolean' ? r.on : null, level: null, colorHex: null, kelvin: null, effect: null };
                }
                case 'tuya': {
                    const r = await this.exec('tuya.device', { deviceId: entry.extra.deviceId ?? entry.id, action: 'read' });
                    return { on: typeof r?.on === 'boolean' ? r.on : null, level: null, colorHex: null, kelvin: null, effect: null };
                }
                case 'hue': {
                    const r = await this.exec('hue-extra.lights-list', {});
                    const l = (r?.lights ?? []).find((x: any) => String(x.id) === String(entry.extra.lightId ?? entry.id));
                    if (!l) return null;
                    return { on: typeof l.on === 'boolean' ? l.on : null, level: typeof l.brightness === 'number' ? l.brightness / 254 : null, colorHex: null, kelvin: null, effect: null };
                }
                case 'govee': {
                    const r = await this.exec('govee.devices-list', {});
                    const d = (r?.devices ?? []).find((x: any) => String(x.device) === String(entry.extra.device ?? entry.id));
                    if (!d) return null;
                    return { on: typeof d.powered === 'boolean' ? d.powered : null, level: null, colorHex: null, kelvin: null, effect: null };
                }
                case 'nanoleaf': {
                    const r = await this.exec('nanoleaf.nanoleaf', { host: entry.extra.host ?? entry.address, action: 'read' });
                    return { on: typeof r?.on === 'boolean' ? r.on : null, level: typeof r?.brightness === 'number' ? r.brightness / 100 : null, colorHex: null, kelvin: typeof r?.colorTemp === 'number' ? r.colorTemp : null, effect: r?.scene ?? null };
                }
                case 'wled': {
                    const r = await this.exec('wled.status', { host: entry.extra.host ?? entry.address });
                    return { on: typeof r?.on === 'boolean' ? r.on : null, level: typeof r?.brightness === 'number' ? r.brightness / 100 : null, colorHex: r?.colorHex ?? null, kelvin: null, effect: r?.effectId != null ? String(r.effectId) : null };
                }
                case 'shelly': {
                    const r = await this.exec('shelly.shelly', { host: entry.extra.host ?? entry.address, relay: entry.extra.relay, action: 'read' });
                    return { on: typeof r?.on === 'boolean' ? r.on : null, level: null, colorHex: null, kelvin: null, effect: null };
                }
                case 'keylight': {
                    const r = await this.exec('keylight.status', { host: entry.extra.host ?? entry.address });
                    return { on: typeof r?.on === 'boolean' ? r.on : null, level: typeof r?.brightness === 'number' ? r.brightness / 100 : null, colorHex: null, kelvin: typeof r?.kelvin === 'number' ? r.kelvin : null, effect: null };
                }
                default: return null;
            }
        } catch {
            return null;
        }
    }

    // ---------- despacho por entrada ----------

    private async applyTo(entry: Entry, op: string, arg: any, fallback: Partial<LightState> = {}): Promise<LightState> {
        const target = toDriverTarget(entry);
        if (entry.driver) {
            switch (op) {
                case 'toggle': case 'on': case 'off': {
                    let on: boolean;
                    if (op === 'toggle') {
                        const st = await entry.driver.getState(target).catch(() => null);
                        on = !(st?.on === true);
                    } else on = op === 'on';
                    await entry.driver.setPower(target, on, arg?.fadeMs);
                    return this.stateFromResult(entry, { on }, fallback);
                }
                case 'brightness': {
                    const level = clamp01(arg.level);
                    if (level <= 0) await entry.driver.setPower(target, false, arg?.fadeMs);
                    else await entry.driver.setBrightness(target, level, arg?.fadeMs);
                    return this.stateFromResult(entry, { on: level > 0, brightness: Math.round(level * 100) }, fallback);
                }
                case 'color':
                    await entry.driver.setColor(target, arg.rgb, arg?.fadeMs);
                    return this.stateFromResult(entry, { on: true, colorHex: arg.colorHex }, fallback);
                case 'white':
                    await entry.driver.setWhite(target, arg.kelvin, arg?.fadeMs);
                    return this.stateFromResult(entry, { on: true, kelvin: arg.kelvin }, fallback);
                case 'effect':
                    await entry.driver.applyEffect(target, arg.effect, arg.speedNum);
                    return this.stateFromResult(entry, { on: true, effect: arg.effect }, fallback);
                case 'paint':
                    await entry.driver.paint(target, arg.colors, arg.level, arg.fadeMs);
                    return this.stateFromResult(entry, { on: true }, fallback);
                case 'scene':
                    throw new Error(`lights.scene solo vale para el puente Hue (la luz es ${entry.brand}; usa lights.effect para efectos de marca)`);
                default: throw new Error(`Operación desconocida "${op}"`);
            }
        }
        // Delegadas: traducción a la acción real del plugin dueño.
        switch (entry.brand) {
            case 'tapo': {
                const base = { deviceIp: entry.extra.deviceIp ?? entry.id };
                if (op === 'on' || op === 'off' || op === 'toggle') {
                    const r = await this.exec('tapo.device', { ...base, action: op });
                    return this.stateFromResult(entry, r, fallback);
                }
                if (op === 'brightness') {
                    const pct = Math.round(clamp01(arg.level) * 100);
                    const r = await this.exec('tapo.device', { ...base, action: 'brightness', brightness: pct });
                    return this.stateFromResult(entry, r, fallback);
                }
                if (op === 'color') {
                    const r = await this.exec('tapo.device', { ...base, action: 'color', colorHex: arg.colorHex });
                    return this.stateFromResult(entry, r, fallback);
                }
                if (op === 'white') {
                    const r = await this.exec('tapo.device', { ...base, action: 'white', brightness: 100, temperature: kelvinToTapoTemp(arg.kelvin) });
                    return this.stateFromResult(entry, r, fallback);
                }
                if (op === 'effect' || op === 'paint' || op === 'scene') throw new Error(`lights: tapo no soporta "${op}" en la fachada (sin efecto propio expuesto)`);
                break;
            }
            case 'tuya': {
                const base = { deviceId: entry.extra.deviceId ?? entry.id };
                if (op === 'on' || op === 'off' || op === 'toggle') {
                    const r = await this.exec('tuya.device', { ...base, action: op });
                    return this.stateFromResult(entry, r, fallback);
                }
                if (op === 'brightness') {
                    const r = await this.exec('tuya.device', { ...base, action: 'brightness', brightness: Math.round(clamp01(arg.level) * 100) });
                    return this.stateFromResult(entry, r, fallback);
                }
                if (op === 'color') {
                    const r = await this.exec('tuya.device', { ...base, action: 'color', colorHex: arg.colorHex });
                    return this.stateFromResult(entry, r, fallback);
                }
                if (op === 'white') {
                    const r = await this.exec('tuya.device', { ...base, action: 'white', brightness: 100, temperature: kelvinToTuyaTemp(arg.kelvin) });
                    return this.stateFromResult(entry, r, fallback);
                }
                if (op === 'effect' || op === 'paint' || op === 'scene') throw new Error(`lights: tuya no soporta "${op}" en la fachada (sin efecto propio expuesto)`);
                break;
            }
            case 'govee': {
                const base = { device: entry.extra.device ?? entry.id, model: entry.extra.model ?? '' };
                if (op === 'on' || op === 'off' || op === 'toggle') {
                    const r = await this.exec('govee.toggle', { ...base, action: op });
                    return this.stateFromResult(entry, r?.state ? { on: r.state === 'on' } : r, fallback);
                }
                if (op === 'brightness') {
                    const r = await this.exec('govee.brightness', { ...base, brightness: Math.round(clamp01(arg.level) * 100) });
                    return this.stateFromResult(entry, { on: true, ...r }, fallback);
                }
                if (op === 'color') {
                    const r = await this.exec('govee.color', { ...base, red: arg.rgb.r, green: arg.rgb.g, blue: arg.rgb.b });
                    return this.stateFromResult(entry, { on: true, ...r }, fallback);
                }
                if (op === 'effect') {
                    const r = await this.exec('govee.scene', { ...base, scene: arg.effect });
                    return this.stateFromResult(entry, { on: true, ...r }, fallback);
                }
                if (op === 'white') throw new Error('lights: govee (cloud) no expone temperatura de blanco en su plugin; usa color para el blanco cálido');
                if (op === 'paint' || op === 'scene') throw new Error(`lights: govee no soporta "${op}" en la fachada`);
                break;
            }
            case 'hue': {
                const base = { lightId: entry.extra.lightId ?? entry.id };
                if (op === 'on' || op === 'off' || op === 'toggle') {
                    const r = await this.exec('hue-extra.toggle', { ...base, action: op });
                    return this.stateFromResult(entry, r, fallback);
                }
                if (op === 'brightness') {
                    const pct = clamp01(arg.level);
                    if (pct <= 0) {
                        const r = await this.exec('hue-extra.toggle', { ...base, action: 'off' });
                        return this.stateFromResult(entry, r, fallback);
                    }
                    const bri = Math.max(1, Math.round(pct * 254));
                    const r = await this.exec('hue-extra.brightness', { ...base, brightness: bri });
                    return this.stateFromResult(entry, { ...r, brightness: bri }, fallback);
                }
                if (op === 'color') {
                    const r = await this.exec('hue-extra.color', { ...base, colorHex: arg.colorHex });
                    return this.stateFromResult(entry, { on: true, ...r }, fallback);
                }
                if (op === 'white') {
                    const r = await this.exec('hue-extra.white', { ...base, kelvin: arg.kelvin });
                    return this.stateFromResult(entry, { on: true, kelvin: arg.kelvin, ...r }, fallback);
                }
                if (op === 'scene') {
                    const r = await this.exec('hue-extra.scene', { sceneId: arg.scene });
                    return this.stateFromResult(entry, { on: true, ...r }, fallback);
                }
                if (op === 'effect') throw new Error('lights: usa lights.scene para escenas Hue (lights.effect es para ambientes/efectos de marca)');
                if (op === 'paint') throw new Error('lights: hue no soporta paint por LED en la fachada');
                break;
            }
            case 'nanoleaf': {
                const base = { host: entry.extra.host ?? entry.address };
                if (op === 'on' || op === 'off' || op === 'toggle') {
                    const r = await this.exec('nanoleaf.nanoleaf', { ...base, action: op });
                    return this.stateFromResult(entry, r, fallback);
                }
                if (op === 'brightness') {
                    const r = await this.exec('nanoleaf.nanoleaf', { ...base, action: 'brightness', brightness: Math.max(1, Math.round(clamp01(arg.level) * 100)) });
                    return this.stateFromResult(entry, r, fallback);
                }
                if (op === 'color') {
                    const r = await this.exec('nanoleaf.nanoleaf', { ...base, action: 'color', hue: arg.hue, saturation: arg.saturation });
                    return this.stateFromResult(entry, { on: true, ...r }, fallback);
                }
                if (op === 'white') {
                    const r = await this.exec('nanoleaf.nanoleaf', { ...base, action: 'color-temp', colorTemp: arg.kelvin });
                    return this.stateFromResult(entry, { on: true, kelvin: arg.kelvin, ...r }, fallback);
                }
                if (op === 'effect') {
                    const r = await this.exec('nanoleaf.nanoleaf', { ...base, action: 'scene', scene: arg.effect });
                    return this.stateFromResult(entry, { on: true, effect: arg.effect, ...r }, fallback);
                }
                if (op === 'paint' || op === 'scene') throw new Error(`lights: nanoleaf no soporta "${op}" (paint por panel no expuesto por su plugin)`);
                break;
            }
            case 'wled': {
                const base = { host: entry.extra.host ?? entry.address, port: entry.extra.port };
                if (op === 'on' || op === 'off' || op === 'toggle') {
                    const r = await this.exec('wled.power', { ...base, action: op });
                    return this.stateFromResult(entry, r, fallback);
                }
                if (op === 'brightness') {
                    const r = await this.exec('wled.brightness', { ...base, brightness: Math.max(1, Math.round(clamp01(arg.level) * 100)) });
                    return this.stateFromResult(entry, r, fallback);
                }
                if (op === 'color') {
                    const r = await this.exec('wled.color', { ...base, colorHex: arg.colorHex });
                    return this.stateFromResult(entry, r, fallback);
                }
                if (op === 'white') {
                    const r = await this.exec('wled.white', { ...base, kelvin: arg.kelvin });
                    return this.stateFromResult(entry, { on: true, kelvin: arg.kelvin, ...r }, fallback);
                }
                if (op === 'effect') {
                    const n = Number(arg.effect);
                    if (!Number.isInteger(n)) throw new Error(`lights: para WLED el efecto debe ser su id numérico (0-255), no "${arg.effect}"`);
                    const r = await this.exec('wled.effect', { ...base, effectId: n });
                    return this.stateFromResult(entry, { on: true, ...r }, fallback);
                }
                if (op === 'paint') throw new Error('lights: wled solo pinta por segmento (se usa color), no paint por LED en la fachada');
                if (op === 'scene') throw new Error('lights: usa lights.effect con el id de preset numérico para WLED');
                break;
            }
            case 'shelly': {
                const base = { host: entry.extra.host ?? entry.address, relay: entry.extra.relay };
                if (op === 'on' || op === 'off' || op === 'toggle') {
                    const r = await this.exec('shelly.shelly', { ...base, action: op });
                    return this.stateFromResult(entry, r, fallback);
                }
                throw new Error(`lights: shelly es un relé (solo on/off); "${op}" no aplica`);
            }
            case 'keylight': {
                const base = { host: entry.extra.host ?? entry.address };
                if (op === 'on' || op === 'off' || op === 'toggle') {
                    let on: boolean;
                    if (op === 'toggle') {
                        const st = await this.readState(entry);
                        if (!st || st.on === null) throw new Error('lights: no se pudo leer el estado de la Key Light para alternar');
                        on = !st.on;
                    } else on = op === 'on';
                    const r = await this.exec('keylight.power', { ...base, on });
                    return this.stateFromResult(entry, { on, ...r }, fallback);
                }
                if (op === 'brightness') {
                    const r = await this.exec('keylight.brightness', { ...base, brightness: Math.max(1, Math.round(clamp01(arg.level) * 100)) });
                    return this.stateFromResult(entry, { on: true, ...r }, fallback);
                }
                if (op === 'white') {
                    const r = await this.exec('keylight.temperature', { ...base, kelvin: arg.kelvin });
                    return this.stateFromResult(entry, { on: true, kelvin: arg.kelvin, ...r }, fallback);
                }
                if (op === 'color') throw new Error('lights: Key Light no tiene color (solo blanco); usa lights.white');
                if (op === 'effect' || op === 'paint' || op === 'scene') throw new Error(`lights: keylight no soporta "${op}" (usa lights.white con kelvin)`);
                break;
            }
            default:
                throw new Error(`lights: marca delegada desconocida "${entry.brand}"`);
        }
        throw new Error(`lights: operación "${op}" no soportada para ${entry.brand}`);
    }

    private async applyOp(entries: Entry[], op: string, arg: any, fallback: Partial<LightState> = {}): Promise<Array<{ key: string; state: LightState }>> {
        const results: Array<{ key: string; state: LightState }> = [];
        const errors: string[] = [];
        for (const entry of entries) {
            try {
                const state = await this.applyTo(entry, op, arg, fallback);
                await this.publishState(entry, state);
                results.push({ key: entry.key, state });
            } catch (e) {
                errors.push(`${entry.key}: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
        if (errors.length && results.length === 0) throw new Error(errors[0]);
        return results;
    }

    private requireCapability(entry: Entry, cap: 'color' | 'white' | 'brightness' | 'paint', opLabel: string): void {
        if (cap === 'color' && !entry.color) throw new Error(`lights: ${entry.key} (${entry.brand}) no tiene color; usa lights.white`);
        if (cap === 'white' && !entry.white) throw new Error(`lights: ${entry.key} (${entry.brand}) no tiene blanco regulable; usa lights.color`);
        if (cap === 'brightness' && !entry.brightness) throw new Error(`lights: ${entry.key} (${entry.brand}) es solo on/off (relé/plug)`);
        if (cap === 'paint' && !entry.paint) throw new Error(`lights: ${entry.key} (${entry.brand}) no soporta paint por LED`);
        void opLabel;
    }

    private validateFade(params: any): number {
        const fade = params?.fadeMs === undefined || params?.fadeMs === '' ? 0 : Number(params.fadeMs);
        if (!Number.isFinite(fade) || fade < 0 || fade > 10000) throw new Error(`Desvanecido no válido: "${params?.fadeMs}". Usa 0-10000 ms`);
        return Math.round(fade);
    }

    private speedToNum(speed: unknown): number {
        return speed === 'slow' ? 0.5 : speed === 'fast' ? 2 : 1;
    }

    // ---------- acciones ----------

    private async executeLight(params: any): Promise<any> {
        const mode = String(params?.mode ?? 'toggle');
        if (!['toggle', 'on', 'off'].includes(mode)) throw new Error(`Modo no válido: "${mode}". Usa toggle, on u off`);
        const fadeMs = this.validateFade(params);
        const entries = await this.resolveTargets(String(params?.light ?? 'all'));
        // Toggle de grupo: si alguna está encendida, apagar todas (como DashHub).
        let effective = mode;
        if (mode === 'toggle' && entries.length > 1) {
            let anyOn = false;
            for (const e of entries) {
                const st = await this.readState(e).catch(() => null);
                if (st?.on === true) { anyOn = true; break; }
            }
            effective = anyOn ? 'off' : 'on';
        }
        const results = await this.applyOp(entries, effective, { fadeMs });
        return { success: true, action: 'light', mode: effective, requestedMode: mode, lights: results.map((r) => r.key), results };
    }

    private async executeBrightness(params: any): Promise<any> {
        const value = Number(params?.value);
        if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error(`Brillo no válido: "${params?.value}". Usa 0 a 1`);
        const entries = await this.resolveTargets(String(params?.light ?? 'all'));
        for (const e of entries) this.requireCapability(e, 'brightness', 'brightness');
        const results = await this.applyOp(entries, 'brightness', { level: value });
        return { success: true, action: 'brightness', value, lights: results.map((r) => r.key) };
    }

    private async executeSetBrightness(params: any): Promise<any> {
        const percent = Number(params?.percent);
        if (!Number.isInteger(percent) || percent < 0 || percent > 100) throw new Error(`Porcentaje no válido: "${params?.percent}". Usa 0-100`);
        const fadeMs = this.validateFade(params);
        const entries = await this.resolveTargets(String(params?.light ?? 'all'));
        for (const e of entries) this.requireCapability(e, 'brightness', 'set-brightness');
        const results = await this.applyOp(entries, 'brightness', { level: percent / 100, fadeMs });
        return { success: true, action: 'set-brightness', percent, lights: results.map((r) => r.key) };
    }

    private async executeColor(params: any): Promise<any> {
        const rgb = hexToRgb(String(params?.colorHex ?? ''));
        const fadeMs = this.validateFade(params);
        const entries = await this.resolveTargets(String(params?.light ?? 'all'));
        for (const e of entries) this.requireCapability(e, 'color', 'color');
        const hsv = rgbToHsvJs(rgb);
        const results = await this.applyOp(entries, 'color', { rgb, colorHex: String(params.colorHex), hue: Math.round(hsv.h), saturation: Math.round(hsv.s * 100), fadeMs });
        return { success: true, action: 'color', colorHex: String(params.colorHex), lights: results.map((r) => r.key) };
    }

    private async executeWhite(params: any): Promise<any> {
        const kelvin = Number(params?.kelvin ?? 2700);
        if (!Number.isInteger(kelvin) || kelvin < 2000 || kelvin > 9000) throw new Error(`Kelvin no válido: "${params?.kelvin}". Usa 2000-9000`);
        const fadeMs = this.validateFade(params);
        const entries = await this.resolveTargets(String(params?.light ?? 'all'));
        for (const e of entries) this.requireCapability(e, 'white', 'white');
        const results = await this.applyOp(entries, 'white', { kelvin, fadeMs });
        return { success: true, action: 'white', kelvin, lights: results.map((r) => r.key) };
    }

    private async executeEffect(params: any): Promise<any> {
        const effect = String(params?.effect ?? '').trim();
        if (!effect) throw new Error('Elige un efecto o ambiente (mira «Efectos disponibles»)');
        const speedNum = this.speedToNum(params?.speed);
        const fadeMs = this.validateFade(params);
        const entries = await this.resolveTargets(String(params?.light ?? 'all'));
        const results: Array<{ key: string; state: LightState }> = [];
        const errors: string[] = [];
        for (const entry of entries) {
            try {
                const state = await this.applyEffectTo(entry, effect, speedNum, fadeMs);
                await this.publishState(entry, state);
                results.push({ key: entry.key, state });
            } catch (e) { errors.push(`${entry.key}: ${e instanceof Error ? e.message : String(e)}`); }
        }
        if (errors.length && results.length === 0) throw new Error(errors[0]);
        return { success: true, action: 'effect', effect, lights: results.map((r) => r.key), results, ...(errors.length ? { errors } : {}) };
    }

    private async applyEffectTo(entry: Entry, effect: string, speedNum: number, fadeMs: number): Promise<LightState> {
        // Prefijo de marca: "<brand>:<efecto>".
        const brandPrefix = effect.includes(':') ? effect.split(':')[0] : null;
        const ownEffect = brandPrefix ? effect.slice(brandPrefix.length + 1) : effect;
        if (brandPrefix && brandPrefix !== entry.brand) {
            throw new Error(`lights: el efecto "${effect}" es de ${brandPrefix}, no de ${entry.brand}`);
        }
        const ambience = AMBIENCES[ownEffect.toLowerCase()];
        if (!brandPrefix && ambience) {
            if (ambience.kelvin !== undefined && entry.white) {
                return this.applyTo(entry, 'white', { kelvin: ambience.kelvin, fadeMs }, { level: ambience.level });
            }
            const hex = ambience.colorHex ?? '#ffb46b';
            if (entry.color) {
                const st = await this.applyTo(entry, 'color', { rgb: hexToRgb(hex), colorHex: hex, fadeMs }, { level: ambience.level });
                if (ambience.level < 1 && entry.brightness) {
                    return this.applyTo(entry, 'brightness', { level: ambience.level, fadeMs }, st);
                }
                return st;
            }
            if (entry.white) return this.applyTo(entry, 'white', { kelvin: 2700, fadeMs }, { level: ambience.level });
            throw new Error(`lights: ${entry.key} no puede mostrar el ambiente "${effect}" (sin color ni blanco)`);
        }
        // Efecto propio de la marca.
        if (entry.driver) {
            return this.applyTo(entry, 'effect', { effect: ownEffect, speedNum, fadeMs });
        }
        const hsv = rgbToHsvJs(hexToRgb('#ffffff'));
        void hsv;
        switch (entry.brand) {
            case 'nanoleaf':
                return this.applyTo(entry, 'effect', { effect: ownEffect, speedNum, fadeMs });
            case 'govee':
                return this.applyTo(entry, 'effect', { effect: ownEffect, speedNum, fadeMs });
            case 'wled':
                return this.applyTo(entry, 'effect', { effect: ownEffect, speedNum, fadeMs });
            default:
                throw new Error(`lights: "${effect}" no está soportado para ${entry.brand} (sin efecto propio expuesto; usa un ambiente común)`);
        }
    }

    private async executeScene(params: any): Promise<any> {
        const scene = String(params?.scene ?? '').trim();
        if (!scene) throw new Error('La escena (scene) es obligatoria (id de escena del puente Hue)');
        await this.ensureRegistry();
        const hues = [...this.entries.values()].filter((e) => e.brand === 'hue');
        if (hues.length === 0) {
            throw new Error('lights.scene solo vale para escenas Hue y no hay luces Hue registradas (configura hue-extra o una dirección manual hue:<lightId>)');
        }
        const results = await this.applyOp(hues.slice(0, 1), 'scene', { scene });
        return { success: true, action: 'scene', scene, lights: results.map((r) => r.key) };
    }

    private async executePaint(params: any): Promise<any> {
        const light = String(params?.light ?? '').trim();
        if (!light || light === 'all' || light.startsWith('all-')) throw new Error('lights.paint exige una luz concreta con LEDs (no grupos)');
        let colorsRaw: string[] = [];
        if (Array.isArray(params?.colors)) colorsRaw = params.colors.map((c: any) => String(c));
        else if (typeof params?.colors === 'string') colorsRaw = params.colors.split(/[,\s]+/).filter(Boolean);
        if (colorsRaw.length === 0) throw new Error('Indica al menos un color en «colors» (#rrggbb por LED)');
        const colors = colorsRaw.map((c) => hexToRgb(c));
        const fadeMs = this.validateFade(params);
        const entries = await this.resolveTargets(light);
        for (const e of entries) this.requireCapability(e, 'paint', 'paint');
        const results = await this.applyOp(entries, 'paint', { colors, fadeMs });
        return { success: true, action: 'paint', lights: results.map((r) => r.key), leds: colors.length };
    }

    private async executeFlash(params: any): Promise<any> {
        const colorHex = String(params?.colorHex ?? '#ff3b30');
        const rgb = hexToRgb(colorHex);
        const times = Number(params?.times ?? 3);
        if (!Number.isInteger(times) || times < 1 || times > 10) throw new Error(`Destellos no válidos: "${params?.times}". Usa 1-10`);
        const entries = await this.resolveTargets(String(params?.light ?? 'all'));
        // Snapshot primero para TODAS: si alguna no se puede leer, error sin tocar ninguna.
        const snapshots = new Map<string, LightState>();
        for (const entry of entries) {
            const st = await this.readState(entry).catch(() => null);
            if (!st || st.on === null || st.level === null) {
                throw new Error(`lights.flash: no se pudo leer el estado completo de ${entry.key} (on/nivel): no se parpadea a ciegas. Esta marca no expone lectura suficiente para flash`);
            }
            snapshots.set(entry.key, st);
        }
        const flashed: string[] = [];
        try {
            for (const entry of entries) {
                for (let i = 0; i < times; i++) {
                    await this.applyTo(entry, 'color', { rgb, colorHex });
                    await this.applyTo(entry, 'brightness', { level: 0.05 });
                }
                flashed.push(entry.key);
            }
        } finally {
            // Restore best-effort con el snapshot previo.
            for (const entry of entries) {
                const snap = snapshots.get(entry.key);
                if (!snap) continue;
                try {
                    if (snap.on === false) await this.applyTo(entry, 'off', {});
                    else {
                        if (snap.colorHex) await this.applyTo(entry, 'color', { rgb: hexToRgb(snap.colorHex), colorHex: snap.colorHex });
                        else if (snap.kelvin) await this.applyTo(entry, 'white', { kelvin: snap.kelvin });
                        if (snap.level !== null && snap.level !== undefined) await this.applyTo(entry, 'brightness', { level: snap.level });
                        else await this.applyTo(entry, 'on', {});
                    }
                    await this.publishState(entry, snap);
                } catch { /* restore best-effort: el error original manda */ }
            }
        }
        return { success: true, action: 'flash', colorHex, times, lights: flashed };
    }

    private async executeRename(params: any): Promise<any> {
        const light = String(params?.light ?? '').trim();
        if (!light || light === 'all' || light.startsWith('all-')) throw new Error('Renombrar exige una luz concreta');
        await this.ensureRegistry();
        const entry = this.entries.get(light);
        if (!entry) throw new Error(`Luz "${light}" no encontrada en el registro`);
        const name = String(params?.name ?? '').trim().slice(0, 60);
        const aliases = this.aliases();
        if (name) aliases[light] = name; else delete aliases[light];
        try { this.context.setSetting?.('aliases', JSON.stringify(aliases)); } catch { /* sin store: alias en memoria */ }
        entry.name = name || entry.name;
        this.syncShared();
        return { success: true, action: 'rename', light, name: entry.name };
    }

    private publicEntry(entry: Entry): Record<string, unknown> {
        return {
            key: entry.key, brand: entry.brand, id: entry.id, name: entry.name, address: entry.address,
            capabilities: {
                switch: true, brightness: entry.brightness, color: entry.color, white: entry.white,
                effects: entry.effects, scenes: entry.scenes, paint: entry.paint,
            },
            ...(entry.leds ? { leds: entry.leds } : {}),
        };
    }

    private async executeList(): Promise<any> {
        await this.ensureRegistry();
        const lights = [...this.entries.values()].sort((a, b) => a.key.localeCompare(b.key)).map((e) => this.publicEntry(e));
        return {
            success: true, action: 'list', count: lights.length, lights,
            options: lights.map((l: any) => ({ value: l.key, label: `${l.name} [${l.brand}]` })),
            groups: [
                { value: 'all', label: 'Todas las luces' },
                ...[...new Set(lights.map((l: any) => l.brand))].sort().map((b: string) => ({ value: `all-${b}`, label: `Todas (${b})` })),
            ],
        };
    }

    private async executeEffects(params: any): Promise<any> {
        await this.ensureRegistry();
        const light = String(params?.light ?? 'all');
        const entries = light === 'all' || light.startsWith('all-')
            ? await this.resolveTargets(light).catch(() => [...this.entries.values()])
            : await this.resolveTargets(light).catch(() => []);
        const seen = new Map<string, { value: string; label: string; group: string }>();
        for (const [name] of Object.entries(AMBIENCES)) seen.set(name, { value: name, label: name, group: 'ambientes' });
        for (const e of entries) {
            if (e.brand === 'wiz' && e.driver) {
                seen.set('wiz:Ocean', { value: 'wiz:Ocean', label: 'Ocean (WiZ)', group: 'WiZ' });
                seen.set('wiz:Party', { value: 'wiz:Party', label: 'Party (WiZ)', group: 'WiZ' });
            }
            if (e.brand === 'yeelight') seen.set('yeelight:rainbow', { value: 'yeelight:rainbow', label: 'rainbow (Yeelight)', group: 'Yeelight' });
            if (e.brand === 'nanoleaf') seen.set('nanoleaf:<escena>', { value: 'nanoleaf:<escena>', label: 'Escena Nanoleaf… (efecto: nanoleaf:<nombre>)', group: 'Nanoleaf' });
            if (e.brand === 'govee') seen.set('govee:<escena>', { value: 'govee:<escena>', label: 'Escena Govee… (efecto: govee:<nombre>)', group: 'Govee' });
            if (e.brand === 'wled') seen.set('wled:<id>', { value: 'wled:<id>', label: 'Efecto WLED por id (efecto: wled:<n>)', group: 'WLED' });
        }
        const effects = [...seen.values()];
        return { success: true, action: 'effects', effects, options: effects.map((e) => ({ value: e.value, label: e.label })) };
    }

    private async executeDetected(): Promise<any> {
        if (!this.built) await this.ensureRegistry(true);
        else await this.scanNewBrands(true);
        // El escaneo de marcas delegadas ya ocurrió al construir; se refresca también.
        await this.enumerateDelegated().catch(() => {});
        this.syncShared();
        const lights = [...this.entries.values()].map((e) => this.publicEntry(e));
        return { success: true, action: 'detected', count: lights.length, lights, scannedAt: Date.now() };
    }

    /** Snapshot para tests/debug: registro actual sin construir (no dispara red). */
    getRegistrySnapshot(): Array<Record<string, unknown>> {
        return [...this.entries.values()].map((e) => this.publicEntry(e));
    }

    public dispose(): void {
        // Sin timers ni sockets propios: el escaneo es bajo demanda vía drivers.
    }
}

interface DiscoveredLightCount { scanned: number; found: number }

function rgbToHsvJs(rgb: Rgb): { h: number; s: number; v: number } {
    const rn = rgb.r / 255, gn = rgb.g / 255, bn = rgb.b / 255;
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

export { rgbToHex };
