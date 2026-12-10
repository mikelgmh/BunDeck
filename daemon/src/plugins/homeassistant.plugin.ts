/**
 * Native Home Assistant Plugin
 * Una sola acción «Entidad»: el dominio se deduce del entity_id
 * (light.salon, switch.cafetera, cover.salon, climate.salon, scene.x,
 * automation.x, sensor.x…). Las acciones antiguas se conservan como
 * alias ocultos para no romper botones existentes.
 */

import { CONTRACT_API_VERSION, CONTRACT_ENGINE } from './contract'

export interface PluginContext {
    log: (level: string, message: string, meta?: any) => void
    getSetting?: (key: string) => string | null
    setSetting?: (key: string, value: string) => void
}

export interface ActionHandler {
    (params: any, context: any): Promise<any>
}

const REQUEST_TIMEOUT_MS = 15000

/** Dominios de solo lectura: cualquier acción de escritura se rechaza. */
const READ_ONLY_DOMAINS = new Set(['sensor', 'binary_sensor'])

/**
 * Visibilidad condicional de campos por dominio de entidad (la UI solo
 * muestra los campos con sentido para el dominio seleccionado).
 * Dominios ausentes en la tabla o entidad vacia -> fallback: mostrar todo.
 */
export const HA_DOMAIN_FIELDS: Record<string, string[]> = {
    light: ['brightness', 'colorTemp'],
    cover: ['position'],
    climate: ['hvacMode', 'temperature'],
    sensor: [],
    binary_sensor: [],
    scene: [],
    script: [],
    automation: []
}

/**
 * Campos visibles para un dominio; `null` = todos (fallback para dominios
 * desconocidos o entidad vacia). Acepta dominio o entity_id completo.
 */
export function visibleFieldsForDomain(domainOrEntityId: string): string[] | null {
    const d = String(domainOrEntityId ?? '').split('.')[0]?.trim().toLowerCase() ?? ''
    if (!d) return null
    if (d in HA_DOMAIN_FIELDS) return HA_DOMAIN_FIELDS[d]
    return null
}

function normalizeBaseUrl(baseUrl: string): string {
    return (baseUrl || '').trim().replace(/\/+$/, '')
}

function maskToken(token: string): string {
    if (!token || token.length <= 8) return '****'
    return `${token.slice(0, 4)}****${token.slice(-4)}`
}

function domainOf(entityId: string): string {
    return String(entityId).split('.')[0]?.trim().toLowerCase() ?? ''
}

/**
 * Estado discreto on/off para persianas: lo lee del estado real de HA
 * (`open`/`opening` ⇒ on, `closed`/`closing` ⇒ off). Sin lectura usa la
 * acción pedida (`open`/`close`, alias de on/off, o `set-position` > 0).
 * `null` = indeterminado (stop/toggle sin lectura: no se publica).
 */
function coverDiscreteState(raw: unknown, normalized: string, position?: unknown): 'on' | 'off' | null {
    const s = String(raw ?? '').trim().toLowerCase()
    if (s === 'open' || s === 'opening' || s === 'on') return 'on'
    if (s === 'closed' || s === 'closing' || s === 'off') return 'off'
    if (normalized === 'open') return 'on'
    if (normalized === 'close') return 'off'
    if (normalized === 'set-position') {
        const p = Number(position)
        if (Number.isFinite(p)) return p > 0 ? 'on' : 'off'
    }
    return null
}

/**
 * Estado discreto on/off para clima: cualquier modo hvac activo
 * (`heat`, `cool`, `auto`…) ⇒ on; `off` ⇒ off. `null` = sin lectura o
 * estado no disponible (no se publica nada).
 */
function climateDiscreteState(raw: unknown): 'on' | 'off' | null {
    const s = String(raw ?? '').trim().toLowerCase()
    if (!s || s === 'unavailable' || s === 'unknown') return null
    if (s === 'off') return 'off'
    return 'on'
}

async function fetchWithTimeout(url: string, init: RequestInit = {}): Promise<Response> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    try {
        return await fetch(url, { ...init, signal: controller.signal })
    } finally {
        clearTimeout(timer)
    }
}

function toConnectionError(error: any, baseUrl: string): Error {
    if (error instanceof Error && error.name === 'AbortError') {
        return new Error(`Tiempo de espera agotado (15s) al conectar con Home Assistant en ${baseUrl}`)
    }
    return new Error(
        `No se pudo conectar con Home Assistant en ${baseUrl}: ${error instanceof Error ? error.message : String(error)}`
    )
}

function sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms))
}

export class HomeAssistantPlugin {
    private context: PluginContext

    constructor(context: PluginContext) {
        this.context = context
    }

    public getManifest() {
        // NOTA: la conexion (URL base + token) vive SOLO en settingsSchema
        // (ajustes del plugin, menu ⋯). Las acciones la heredan via
        // requireConnection(); los params baseUrl/token antiguos se siguen
        // aceptando por compatibilidad pero ya no se muestran por accion.
                const entityIdProp = {
            type: 'string',
            title: 'Entidad',
            description: 'Cualquier entidad: light.salon, switch.cafetera, cover.salon, climate.salon, scene.pelicula, automation.buenos_dias, sensor.temperatura… (conexión: ajustes del plugin, menú ⋯).',
            i18n: { es: { 'title': 'Entidad', 'description': 'Cualquier entidad: light.salon, switch.cafetera, cover.salon, climate.salon, scene.pelicula, automation.buenos_dias, sensor.temperatura… (conexión: ajustes del plugin, menú ⋯).', 'placeholder': 'light.salon' }, en: { 'title': 'Entity', 'description': 'Any entity: light.living_room, switch.coffee_maker, cover.living_room, climate.living_room, scene.movie, automation.good_morning, sensor.temperature… (connection: plugin settings, ⋯ menu).', 'placeholder': 'light.living_room' } },
            examples: ['light.salon'],
            ui: {
                component: 'input',
                type: 'text',
                placeholder: 'light.salon'
            }
        }
        const hiddenAlias = { deprecated: true, hidden: true }
        return {
            id: 'homeassistant',
            name: 'Home Assistant',
            version: '2.2.3',
            description: 'Controla cualquier entidad de Home Assistant con una sola acción; la lista de entidades se obtiene de tu instancia',
            i18n: { es: { name: 'Home Assistant', description: 'Controla cualquier entidad de Home Assistant con una sola acción; la lista de entidades se obtiene de tu instancia', instructions: 'Para conectar con Home Assistant:\n\n1. En Home Assistant abre tu perfil de usuario y crea un "Token de acceso de larga duración".\n2. Pega la URL base (ej. http://homeassistant.local:8123) y el token en los ajustes del plugin (menú ⋯).\n3. Añade la acción «Entidad», indica cualquier entity_id (ej. light.salon, cover.salon, climate.salon) y elige la acción.' }, en: { name: 'Home Assistant', description: 'Control any Home Assistant entity with a single action; the entity list comes from your instance', instructions: 'To connect to Home Assistant:\n\n1. In Home Assistant open your user profile and create a "Long-lived access token".\n2. Paste the base URL (e.g. http://homeassistant.local:8123) and the token in the plugin settings (⋯ menu).\n3. Add the "Entity" action, enter any entity_id (e.g. light.living_room, cover.living_room, climate.living_room) and pick the action.' } },
            author: 'BunDeck',
            apiVersion: CONTRACT_API_VERSION,
            engine: CONTRACT_ENGINE,
            category: 'integrations',
            permissions: ['http', 'network'],
            settingsSchema: {
                type: 'object',
                properties: {
                    baseUrl: {
                        type: 'string',
                        format: 'uri',
                        title: 'URL base',
                        description: 'URL base de Home Assistant. Vale para todas las acciones (los botones antiguos con URL propia la conservan).',
                        examples: ['http://homeassistant.local:8123'],
                        ui: { component: 'input', type: 'url', placeholder: 'http://homeassistant.local:8123' }
                    ,
                        i18n: { es: { 'title': 'URL base', 'description': 'URL base de Home Assistant. Vale para todas las acciones (los botones antiguos con URL propia la conservan).', 'placeholder': 'http://homeassistant.local:8123' }, en: { 'title': 'Base URL', 'description': 'Home Assistant base URL. Applies to every action (old buttons with their own URL keep it).', 'placeholder': 'http://homeassistant.local:8123' } },},
                    token: {
                        type: 'string',
                        title: 'Token de acceso',
                        description: 'Token de larga duración (perfil de usuario → Tokens de acceso de larga duración)',
                        ui: { component: 'input', type: 'password', placeholder: 'Pega aquí tu token de larga duración' }
                    ,
                        i18n: { es: { 'title': 'Token de acceso', 'description': 'Token de larga duración (perfil de usuario → Tokens de acceso de larga duración)', 'placeholder': 'Pega aquí tu token de larga duración' }, en: { 'title': 'Access token', 'description': 'Long-lived token (user profile → Long-lived access tokens)', 'placeholder': 'Paste your long-lived token here' } },}
                },
                required: ['baseUrl', 'token']
            },
            instructions: 'Para conectar con Home Assistant:\n\n1. En Home Assistant abre tu perfil de usuario y crea un "Token de acceso de larga duración".\n2. Pega la URL base (ej. http://homeassistant.local:8123) y el token en los ajustes del plugin (menú ⋯).\n3. Añade la acción «Entidad», indica cualquier entity_id (ej. light.salon, cover.salon, climate.salon) y elige la acción.',
            actions: [
                {
                    id: 'entity',
                    name: 'Entidad',
                    description: 'Controla o lee cualquier entidad: el dominio se deduce del entity_id (luz, interruptor, persiana, clima, escena, automatización, sensor…)',
                    i18n: { es: { name: 'Entidad', description: 'Controla o lee cualquier entidad: el dominio se deduce del entity_id (luz, interruptor, persiana, clima, escena, automatización, sensor…)' }, en: { name: 'Entity', description: 'Control or read any entity: the domain is inferred from the entity_id (light, switch, cover, climate, scene, automation, sensor...)' } },
                    icon: 'House',
                    surface: 'control',
                    component: 'smart-home',
                    dynamic: true,
                    pollMs: 15000,
                    timeoutMs: REQUEST_TIMEOUT_MS,
                    states: [
                        { value: 'on', label: 'Encendido', icon: 'ToggleRight', i18n: { es: { label: 'Encendido' }, en: { label: 'On' } } },
                        { value: 'off', label: 'Apagado', icon: 'ToggleLeft', i18n: { es: { label: 'Apagado' }, en: { label: 'Off' } } }
                    ],
                    variables: [{ name: 'homeassistantOn', type: 'bool', label: 'Entidad encendida', i18n: { es: { label: 'Entidad encendida' }, en: { label: 'Entity on' } } }],
                    optionsFrom: { field: 'entityId', sourceAction: 'entity-list', cacheMs: 30000, forwardParams: [] },
                    schema: {
                        type: 'object',
                        properties: {
                            entityId: entityIdProp,
                            action: {
                                type: 'string',
                                title: 'Acción',
                                description: 'Qué hacer con la entidad',
                                enum: ['toggle', 'on', 'off', 'open', 'close', 'stop', 'set-position', 'activate', 'trigger', 'set-climate', 'read'],
                                default: 'toggle',
                                ui: {
                                    component: 'select',
                                    options: [
                                        { value: 'toggle', label: 'Alternar' },
                                        { value: 'on', label: 'Encender' },
                                        { value: 'off', label: 'Apagar' },
                                        { value: 'open', label: 'Abrir (persiana)' },
                                        { value: 'close', label: 'Cerrar (persiana)' },
                                        { value: 'stop', label: 'Detener (persiana)' },
                                        { value: 'set-position', label: 'Ir a posición (persiana)' },
                                        { value: 'activate', label: 'Activar (escena / script)' },
                                        { value: 'trigger', label: 'Disparar (automatización)' },
                                        { value: 'set-climate', label: 'Ajustar clima (modo / temperatura)' },
                                        { value: 'read', label: 'Leer estado (sensor / cualquiera)' }
                                    ]
                                }
                            ,
                                i18n: { es: { 'title': 'Acción', 'description': 'Qué hacer con la entidad', 'options': { 'toggle': 'Alternar', 'on': 'Encender', 'off': 'Apagar', 'open': 'Abrir (persiana)', 'close': 'Cerrar (persiana)', 'stop': 'Detener (persiana)', 'set-position': 'Ir a posición (persiana)', 'activate': 'Activar (escena / script)', 'trigger': 'Disparar (automatización)', 'set-climate': 'Ajustar clima (modo / temperatura)', 'read': 'Leer estado (sensor / cualquiera)' } }, en: { 'title': 'Action', 'description': 'What to do with the entity', 'options': { 'toggle': 'Toggle', 'on': 'On', 'off': 'Off', 'open': 'Open (blind)', 'close': 'Close (blind)', 'stop': 'Stop (blind)', 'set-position': 'Go to position (blind)', 'activate': 'Activate (scene / script)', 'trigger': 'Trigger (automation)', 'set-climate': 'Set climate (mode / temperature)', 'read': 'Read state (sensor / any)' } } },},
                            brightness: {
                                type: 'integer',
                                title: 'Brillo',
                                description: 'Brillo 0-255. Solo luces al encender.',
                                minimum: 0,
                                maximum: 255,
                                ui: { component: 'input', type: 'number', placeholder: '255' },
                                visibleWhen: { field: 'entityId', domains: ['light'] }
                            ,
                                i18n: { es: { 'title': 'Brillo', 'description': 'Brillo 0-255. Solo luces al encender.', 'placeholder': '255' }, en: { 'title': 'Brightness', 'description': 'Brightness 0-255. Lights only when turning on.', 'placeholder': '255' } },},
                            colorTemp: {
                                type: 'integer',
                                title: 'Temperatura de color',
                                description: 'Kelvin 1000-10000. Solo luces al encender.',
                                minimum: 1000,
                                maximum: 10000,
                                ui: { component: 'input', type: 'number', placeholder: '4000' },
                                visibleWhen: { field: 'entityId', domains: ['light'] }
                            ,
                                i18n: { es: { 'title': 'Temperatura de color', 'description': 'Kelvin 1000-10000. Solo luces al encender.', 'placeholder': '4000' }, en: { 'title': 'Color temperature', 'description': 'Kelvin 1000-10000. Lights only when turning on.', 'placeholder': '4000' } },},
                            position: {
                                type: 'integer',
                                title: 'Posición',
                                description: 'Posición 0-100. Solo persianas con «Ir a posición».',
                                minimum: 0,
                                maximum: 100,
                                ui: { component: 'input', type: 'number', placeholder: '50' },
                                visibleWhen: { field: 'entityId', domains: ['cover'] }
                            ,
                                i18n: { es: { 'title': 'Posición', 'description': 'Posición 0-100. Solo persianas con «Ir a posición».', 'placeholder': '50' }, en: { 'title': 'Position', 'description': 'Position 0-100. Blinds only with “Go to position”.', 'placeholder': '50' } },},
                            hvacMode: {
                                type: 'string',
                                title: 'Modo',
                                description: 'Modo HVAC. Solo clima con «Ajustar clima».',
                                enum: ['off', 'heat', 'cool', 'auto', 'fan_only', 'dry'],
                                visibleWhen: { field: 'entityId', domains: ['climate'] },
                                ui: {
                                    component: 'select',
                                    options: [
                                        { value: 'off', label: 'Apagado' },
                                        { value: 'heat', label: 'Calor' },
                                        { value: 'cool', label: 'Frío' },
                                        { value: 'auto', label: 'Automático' },
                                        { value: 'fan_only', label: 'Solo ventilador' },
                                        { value: 'dry', label: 'Deshumidificar' }
                                    ]
                                }
                            ,
                                i18n: { es: { 'title': 'Modo', 'description': 'Modo HVAC. Solo clima con «Ajustar clima».', 'options': { 'off': 'Apagado', 'heat': 'Calor', 'cool': 'Frío', 'auto': 'Automático', 'fan_only': 'Solo ventilador', 'dry': 'Deshumidificar' } }, en: { 'title': 'Mode', 'description': 'HVAC mode. Climate only with “Set climate”.', 'options': { 'off': 'Off', 'heat': 'Heat', 'cool': 'Cool', 'auto': 'Automatic', 'fan_only': 'Fan only', 'dry': 'Dry' } } },},
                            temperature: {
                                type: 'number',
                                title: 'Temperatura',
                                description: 'Temperatura objetivo en °C. Solo clima con «Ajustar clima».',
                                minimum: 5,
                                maximum: 35,
                                ui: { component: 'input', type: 'number', placeholder: '21' },
                                visibleWhen: { field: 'entityId', domains: ['climate'] }
                            ,
                                i18n: { es: { 'title': 'Temperatura', 'description': 'Temperatura objetivo en °C. Solo clima con «Ajustar clima».', 'placeholder': '21' }, en: { 'title': 'Temperature', 'description': 'Target temperature in °C. Climate only with “Set climate”.', 'placeholder': '21' } },}
                        },
                        required: ['entityId']
                    }
                },
                {
                    // Fuente de opciones para el campo Entidad (no se muestra: la llama la UI).
                    id: 'entity-list',
                    name: 'Listar entidades',
                    description: 'Devuelve las entidades de Home Assistant con sus acciones compatibles',
                    i18n: { es: { name: 'Listar entidades', description: 'Devuelve las entidades de Home Assistant con sus acciones compatibles' }, en: { name: 'List entities', description: 'Return the Home Assistant entities with their compatible actions' } },
                    icon: 'List',
                    timeoutMs: REQUEST_TIMEOUT_MS,
                    ...hiddenAlias,
                    schema: {
                        type: 'object',
                        properties: {
                        },
                        required: []
                    }
                },
                // ---- Alias heredados (ocultos): no se muestran en la biblioteca,
                // ---- pero siguen funcionando para no romper botones existentes.
                {
                    id: 'light',
                    name: 'Luz (clásico)',
                    description: 'Alias de «Entidad» para light.*',
                    i18n: { es: { name: 'Luz (clásico)', description: 'Alias de «Entidad» para light.*' }, en: { name: 'Light (legacy)', description: 'Alias of Entity for light.*' } },
                    icon: 'Lightbulb',
                    surface: 'control',
                    component: 'smart-home',
                    timeoutMs: REQUEST_TIMEOUT_MS,
                    ...hiddenAlias,
                    states: [
                        { value: 'on', label: 'Encendida', icon: 'Lightbulb', i18n: { es: { label: 'Encendida' }, en: { label: 'On' } } },
                        { value: 'off', label: 'Apagada', icon: 'LightbulbOff', i18n: { es: { label: 'Apagada' }, en: { label: 'Off' } } }
                    ],
                    variables: [{ name: 'homeassistantOn', type: 'bool', label: 'Entidad encendida', i18n: { es: { label: 'Entidad encendida' }, en: { label: 'Entity on' } } }],
                    schema: {
                        type: 'object',
                        properties: {
                            entityId: {
                                type: 'string',
                                title: 'Entidad',
                                description: 'Entidad de la luz (ej. light.salon)',
                                examples: ['light.salon'],
                                ui: { component: 'input', type: 'text', placeholder: 'light.salon' }
                            ,
                                i18n: { es: { 'title': 'Entidad', 'description': 'Entidad de la luz (ej. light.salon)', 'placeholder': 'light.salon' }, en: { 'title': 'Entity', 'description': 'Light entity (e.g. light.living_room)', 'placeholder': 'light.living_room' } },},
                            action: {
                                type: 'string',
                                title: 'Acción',
                                description: 'Acción a realizar sobre la luz',
                                enum: ['on', 'off', 'toggle'],
                                default: 'toggle',
                                ui: {
                                    component: 'select',
                                    options: [
                                        { value: 'on', label: 'Encender' },
                                        { value: 'off', label: 'Apagar' },
                                        { value: 'toggle', label: 'Alternar' }
                                    ]
                                }
                            ,
                                i18n: { es: { 'title': 'Acción', 'description': 'Acción a realizar sobre la luz', 'options': { 'on': 'Encender', 'off': 'Apagar', 'toggle': 'Alternar' } }, en: { 'title': 'Action', 'description': 'Action to perform on the light', 'options': { 'on': 'On', 'off': 'Off', 'toggle': 'Toggle' } } },},
                            brightness: {
                                type: 'integer',
                                title: 'Brillo',
                                description: 'Brillo de la luz (0-255). Solo para encender.',
                                minimum: 0,
                                maximum: 255,
                                ui: { component: 'input', type: 'number', placeholder: '255' }
                            ,
                                i18n: { es: { 'title': 'Brillo', 'description': 'Brillo de la luz (0-255). Solo para encender.', 'placeholder': '255' }, en: { 'title': 'Brightness', 'description': 'Light brightness (0-255). Only for turning on.', 'placeholder': '255' } },},
                            colorTemp: {
                                type: 'integer',
                                title: 'Temperatura de color',
                                description: 'Temperatura de color en kelvin. Solo para encender.',
                                minimum: 1000,
                                maximum: 10000,
                                ui: { component: 'input', type: 'number', placeholder: '4000' }
                            ,
                                i18n: { es: { 'title': 'Temperatura de color', 'description': 'Temperatura de color en kelvin. Solo para encender.', 'placeholder': '4000' }, en: { 'title': 'Color temperature', 'description': 'Color temperature in kelvin. Only for turning on.', 'placeholder': '4000' } },}
                        },
                        required: ['entityId']
                    }
                },
                {
                    id: 'scene',
                    name: 'Ambiente (clásico)',
                    description: 'Alias de «Entidad» → Activar para scene.*',
                    i18n: { es: { name: 'Ambiente (clásico)', description: 'Alias de «Entidad» → Activar para scene.*' }, en: { name: 'Ambience (legacy)', description: 'Alias of Entity - turn on for scene.*' } },
                    icon: 'Sparkles',
                    ...hiddenAlias,
                    schema: {
                        type: 'object',
                        properties: {
                            entityId: {
                                type: 'string',
                                title: 'Escena',
                                description: 'Entidad de la escena (ej. scene.pelicula)',
                                examples: ['scene.pelicula'],
                                ui: { component: 'input', type: 'text', placeholder: 'scene.pelicula' }
                            ,
                                i18n: { es: { 'title': 'Escena', 'description': 'Entidad de la escena (ej. scene.pelicula)', 'placeholder': 'scene.pelicula' }, en: { 'title': 'Scene', 'description': 'Scene entity (e.g. scene.movie)', 'placeholder': 'scene.movie' } },}
                        },
                        required: ['entityId']
                    }
                },
                {
                    id: 'switch',
                    name: 'Interruptor (clásico)',
                    description: 'Alias de «Entidad» para switch.*',
                    i18n: { es: { name: 'Interruptor (clásico)', description: 'Alias de «Entidad» para switch.*' }, en: { name: 'Switch (legacy)', description: 'Alias of Entity for switch.*' } },
                    icon: 'Plug',
                    surface: 'control',
                    component: 'smart-home',
                    timeoutMs: REQUEST_TIMEOUT_MS,
                    ...hiddenAlias,
                    states: [
                        { value: 'on', label: 'Encendido', icon: 'Plug', i18n: { es: { label: 'Encendido' }, en: { label: 'On' } } },
                        { value: 'off', label: 'Apagado', icon: 'PlugZap', i18n: { es: { label: 'Apagado' }, en: { label: 'Off' } } }
                    ],
                    variables: [{ name: 'homeassistantOn', type: 'bool', label: 'Entidad encendida', i18n: { es: { label: 'Entidad encendida' }, en: { label: 'Entity on' } } }],
                    schema: {
                        type: 'object',
                        properties: {
                            entityId: {
                                type: 'string',
                                title: 'Entidad',
                                description: 'Entidad del interruptor (ej. switch.cafetera)',
                                examples: ['switch.cafetera'],
                                ui: { component: 'input', type: 'text', placeholder: 'switch.cafetera' }
                            ,
                                i18n: { es: { 'title': 'Entidad', 'description': 'Entidad del interruptor (ej. switch.cafetera)', 'placeholder': 'switch.cafetera' }, en: { 'title': 'Entity', 'description': 'Switch entity (e.g. switch.coffee_maker)', 'placeholder': 'switch.coffee_maker' } },},
                            action: {
                                type: 'string',
                                title: 'Acción',
                                description: 'Acción a realizar sobre el interruptor',
                                enum: ['on', 'off', 'toggle'],
                                default: 'toggle',
                                ui: {
                                    component: 'select',
                                    options: [
                                        { value: 'on', label: 'Encender' },
                                        { value: 'off', label: 'Apagar' },
                                        { value: 'toggle', label: 'Alternar' }
                                    ]
                                }
                            ,
                                i18n: { es: { 'title': 'Acción', 'description': 'Acción a realizar sobre el interruptor', 'options': { 'on': 'Encender', 'off': 'Apagar', 'toggle': 'Alternar' } }, en: { 'title': 'Action', 'description': 'Action to perform on the switch', 'options': { 'on': 'On', 'off': 'Off', 'toggle': 'Toggle' } } },}
                        },
                        required: ['entityId']
                    }
                },
                {
                    id: 'scene-activate',
                    name: 'Activar escena (clásico)',
                    description: 'Alias de «Entidad» → Activar',
                    i18n: { es: { name: 'Activar escena (clásico)', description: 'Alias de «Entidad» → Activar' }, en: { name: 'Activate scene (legacy)', description: 'Alias of Entity - turn on' } },
                    icon: 'Sparkles',
                    ...hiddenAlias,
                    schema: {
                        type: 'object',
                        properties: {
                            entityId: {
                                type: 'string',
                                title: 'Escena',
                                description: 'Entidad de la escena (ej. scene.atardecer)',
                                examples: ['scene.atardecer'],
                                ui: { component: 'input', type: 'text', placeholder: 'scene.atardecer' }
                            ,
                                i18n: { es: { 'title': 'Escena', 'description': 'Entidad de la escena (ej. scene.atardecer)', 'placeholder': 'scene.atardecer' }, en: { 'title': 'Scene', 'description': 'Scene entity (e.g. scene.sunset)', 'placeholder': 'scene.sunset' } },}
                        },
                        required: ['entityId']
                    }
                },
                {
                    id: 'automation-trigger',
                    name: 'Disparar automatización (clásico)',
                    description: 'Alias de «Entidad» → Disparar',
                    i18n: { es: { name: 'Disparar automatización (clásico)', description: 'Alias de «Entidad» → Disparar' }, en: { name: 'Trigger automation (legacy)', description: 'Alias of Entity - trigger' } },
                    icon: 'Zap',
                    ...hiddenAlias,
                    schema: {
                        type: 'object',
                        properties: {
                            entityId: {
                                type: 'string',
                                title: 'Automatización',
                                description: 'Entidad de la automatización (ej. automation.buenos_dias)',
                                examples: ['automation.buenos_dias'],
                                ui: { component: 'input', type: 'text', placeholder: 'automation.buenos_dias' }
                            ,
                                i18n: { es: { 'title': 'Automatización', 'description': 'Entidad de la automatización (ej. automation.buenos_dias)', 'placeholder': 'automation.buenos_dias' }, en: { 'title': 'Automation', 'description': 'Automation entity (e.g. automation.good_morning)', 'placeholder': 'automation.good_morning' } },}
                        },
                        required: ['entityId']
                    }
                },
                {
                    id: 'cover-control',
                    name: 'Persiana / Toldo (clásico)',
                    description: 'Alias de «Entidad» para cover.*',
                    i18n: { es: { name: 'Persiana / Toldo (clásico)', description: 'Alias de «Entidad» para cover.*' }, en: { name: 'Blind / awning (legacy)', description: 'Alias of Entity for cover.*' } },
                    icon: 'Blinds',
                    surface: 'control',
                    component: 'smart-home',
                    ...hiddenAlias,
                    schema: {
                        type: 'object',
                        properties: {
                            entityId: {
                                type: 'string',
                                title: 'Entidad',
                                description: 'Entidad de la persiana (ej. cover.salon)',
                                examples: ['cover.salon'],
                                ui: { component: 'input', type: 'text', placeholder: 'cover.salon' }
                            ,
                                i18n: { es: { 'title': 'Entidad', 'description': 'Entidad de la persiana (ej. cover.salon)', 'placeholder': 'cover.salon' }, en: { 'title': 'Entity', 'description': 'Blind entity (e.g. cover.living_room)', 'placeholder': 'cover.living_room' } },},
                            action: {
                                type: 'string',
                                title: 'Acción',
                                description: 'Acción a realizar',
                                enum: ['open', 'close', 'stop', 'set-position'],
                                default: 'open',
                                ui: {
                                    component: 'select',
                                    options: [
                                        { value: 'open', label: 'Abrir' },
                                        { value: 'close', label: 'Cerrar' },
                                        { value: 'stop', label: 'Detener' },
                                        { value: 'set-position', label: 'Ir a posición' }
                                    ]
                                }
                            ,
                                i18n: { es: { 'title': 'Acción', 'description': 'Acción a realizar', 'options': { 'open': 'Abrir', 'close': 'Cerrar', 'stop': 'Detener', 'set-position': 'Ir a posición' } }, en: { 'title': 'Action', 'description': 'Action to perform', 'options': { 'open': 'Open', 'close': 'Close', 'stop': 'Stop', 'set-position': 'Go to position' } } },},
                            position: {
                                type: 'integer',
                                title: 'Posición',
                                description: 'Posición 0-100 (solo para Ir a posición)',
                                minimum: 0,
                                maximum: 100,
                                ui: { component: 'input', type: 'number', placeholder: '50' }
                            ,
                                i18n: { es: { 'title': 'Posición', 'description': 'Posición 0-100 (solo para Ir a posición)', 'placeholder': '50' }, en: { 'title': 'Position', 'description': 'Position 0-100 (only for Go to position)', 'placeholder': '50' } },}
                        },
                        required: ['entityId']
                    }
                },
                {
                    id: 'climate-set',
                    name: 'Climatización (clásico)',
                    description: 'Alias de «Entidad» → Ajustar clima',
                    i18n: { es: { name: 'Climatización (clásico)', description: 'Alias de «Entidad» → Ajustar clima' }, en: { name: 'Climate (legacy)', description: 'Alias of Entity - set climate' } },
                    icon: 'Thermometer',
                    surface: 'control',
                    component: 'smart-home',
                    ...hiddenAlias,
                    schema: {
                        type: 'object',
                        properties: {
                            entityId: {
                                type: 'string',
                                title: 'Entidad',
                                description: 'Entidad del clima (ej. climate.salon)',
                                examples: ['climate.salon'],
                                ui: { component: 'input', type: 'text', placeholder: 'climate.salon' }
                            ,
                                i18n: { es: { 'title': 'Entidad', 'description': 'Entidad del clima (ej. climate.salon)', 'placeholder': 'climate.salon' }, en: { 'title': 'Entity', 'description': 'Climate entity (e.g. climate.living_room)', 'placeholder': 'climate.living_room' } },},
                            hvacMode: {
                                type: 'string',
                                title: 'Modo',
                                description: 'Modo HVAC (vacío = no cambiar)',
                                enum: ['off', 'heat', 'cool', 'auto', 'fan_only', 'dry'],
                                ui: {
                                    component: 'select',
                                    options: [
                                        { value: 'off', label: 'Apagado' },
                                        { value: 'heat', label: 'Calor' },
                                        { value: 'cool', label: 'Frío' },
                                        { value: 'auto', label: 'Automático' },
                                        { value: 'fan_only', label: 'Solo ventilador' },
                                        { value: 'dry', label: 'Deshumidificar' }
                                    ]
                                }
                            ,
                                i18n: { es: { 'title': 'Modo', 'description': 'Modo HVAC (vacío = no cambiar)', 'options': { 'off': 'Apagado', 'heat': 'Calor', 'cool': 'Frío', 'auto': 'Automático', 'fan_only': 'Solo ventilador', 'dry': 'Deshumidificar' } }, en: { 'title': 'Mode', 'description': 'HVAC mode (empty = keep)', 'options': { 'off': 'Off', 'heat': 'Heat', 'cool': 'Cool', 'auto': 'Automatic', 'fan_only': 'Fan only', 'dry': 'Dry' } } },},
                            temperature: {
                                type: 'number',
                                title: 'Temperatura',
                                description: 'Temperatura objetivo en °C (vacío = no cambiar)',
                                minimum: 5,
                                maximum: 35,
                                ui: { component: 'input', type: 'number', placeholder: '21' }
                            ,
                                i18n: { es: { 'title': 'Temperatura', 'description': 'Temperatura objetivo en °C (vacío = no cambiar)', 'placeholder': '21' }, en: { 'title': 'Temperature', 'description': 'Target temperature in °C (empty = keep)', 'placeholder': '21' } },}
                        },
                        required: ['entityId']
                    }
                },
                {
                    id: 'sensor-value',
                    name: 'Leer sensor (clásico)',
                    description: 'Alias de «Entidad» → Leer estado',
                    i18n: { es: { name: 'Leer sensor (clásico)', description: 'Alias de «Entidad» → Leer estado' }, en: { name: 'Read sensor (legacy)', description: 'Alias of Entity - read state' } },
                    icon: 'Gauge',
                    surface: 'control',
                    component: 'smart-home',
                    dynamic: true,
                    pollMs: 30000,
                    timeoutMs: REQUEST_TIMEOUT_MS,
                    ...hiddenAlias,
                    schema: {
                        type: 'object',
                        properties: {
                            entityId: {
                                type: 'string',
                                title: 'Entidad',
                                description: 'Entidad del sensor (ej. sensor.temperatura_salon)',
                                examples: ['sensor.temperatura_salon'],
                                ui: { component: 'input', type: 'text', placeholder: 'sensor.temperatura_salon' }
                            ,
                                i18n: { es: { 'title': 'Entidad', 'description': 'Entidad del sensor (ej. sensor.temperatura_salon)', 'placeholder': 'sensor.temperatura_salon' }, en: { 'title': 'Entity', 'description': 'Sensor entity (e.g. sensor.living_room_temperature)', 'placeholder': 'sensor.living_room_temperature' } },}
                        },
                        required: ['entityId']
                    }
                },
                {
                    id: 'get-state',
                    name: 'Estado de entidad (clásico)',
                    description: 'Alias de «Entidad» → Leer estado',
                    i18n: { es: { name: 'Estado de entidad (clásico)', description: 'Alias de «Entidad» → Leer estado' }, en: { name: 'Entity state (legacy)', description: 'Alias of Entity - read state' } },
                    icon: 'Activity',
                    surface: 'control',
                    component: 'smart-home',
                    dynamic: true,
                    pollMs: 15000,
                    timeoutMs: REQUEST_TIMEOUT_MS,
                    ...hiddenAlias,
                    states: [
                        { value: 'on', label: 'Encendido', icon: 'ToggleRight', i18n: { es: { label: 'Encendido' }, en: { label: 'On' } } },
                        { value: 'off', label: 'Apagado', icon: 'ToggleLeft', i18n: { es: { label: 'Apagado' }, en: { label: 'Off' } } }
                    ],
                    schema: {
                        type: 'object',
                        properties: {
                            entityId: {
                                type: 'string',
                                title: 'Entidad',
                                description: 'Cualquier entidad (ej. light.salon, switch.cafetera, sensor.temperatura)',
                                examples: ['light.salon'],
                                ui: { component: 'input', type: 'text', placeholder: 'light.salon' }
                            ,
                                i18n: { es: { 'title': 'Entidad', 'description': 'Cualquier entidad (ej. light.salon, switch.cafetera, sensor.temperatura)', 'placeholder': 'light.salon' }, en: { 'title': 'Entity', 'description': 'Any entity (e.g. light.living_room, switch.coffee_maker, sensor.temperature)', 'placeholder': 'light.living_room' } },}
                        },
                        required: ['entityId']
                    }
                }
            ]
        }
    }

    public getActionHandlers(): Map<string, ActionHandler> {
        const handlers = new Map<string, ActionHandler>()
        handlers.set('entity', this.executeEntityAction.bind(this))
        handlers.set('entity-list', this.executeEntityListAction.bind(this))
        // Alias heredados: delegan en la acción unificada.
        handlers.set('light', async (p, c) => this.executeEntityAction({ ...p, action: p?.action ?? 'toggle' }, c))
        handlers.set('switch', async (p, c) => this.executeEntityAction({ ...p, action: p?.action ?? 'toggle' }, c))
        handlers.set('cover-control', async (p, c) => this.executeEntityAction({ ...p, action: p?.action ?? 'open' }, c))
        handlers.set('scene', async (p, c) => this.executeEntityAction({ ...p, action: 'activate' }, c))
        handlers.set('scene-activate', async (p, c) => this.executeEntityAction({ ...p, action: 'activate' }, c))
        handlers.set('automation-trigger', async (p, c) => this.executeEntityAction({ ...p, action: 'trigger' }, c))
        handlers.set('climate-set', async (p, c) => this.executeEntityAction({ ...p, action: 'set-climate' }, c))
        handlers.set('sensor-value', async (p, c) => this.executeEntityAction({ ...p, action: 'read' }, c))
        handlers.set('get-state', async (p, c) => this.executeEntityAction({ ...p, action: 'read' }, c))
        return handlers
    }

    private setting(key: string): string | null {
        try {
            const v = this.context.getSetting?.(key)
            return typeof v === 'string' && v.length > 0 ? v : null
        } catch {
            return null
        }
    }

    private requireConnection(params: any): { baseUrl: string; token: string } {
        // Conexión con fallback a los ajustes del plugin (sin exigir entidad:
        // la usa entity-list para descubrir entidades).
        const baseUrl = params?.baseUrl ?? this.setting('baseUrl')
        const token = params?.token ?? this.setting('token')
        if (!baseUrl) throw new Error('La URL base es obligatoria: ponla en los ajustes del plugin (⋯) o en baseUrl, ej. http://homeassistant.local:8123')
        if (!token) throw new Error('El token de acceso es obligatorio: ponlo en los ajustes del plugin (⋯) o en token')
        return { baseUrl: normalizeBaseUrl(String(baseUrl)), token: String(token) }
    }

    private requireBaseParams(params: any): { baseUrl: string; token: string; entityId: string } {
        // Los parámetros de la acción tienen prioridad; si faltan, se usan los ajustes del plugin.
        const { baseUrl, token } = this.requireConnection(params)
        const entityId = params?.entityId
        if (!entityId) throw new Error('La entidad (entityId) es obligatoria, ej. light.salon')
        return { baseUrl, token, entityId: String(entityId) }
    }

    private async callService(
        baseUrl: string,
        token: string,
        domain: string,
        service: string,
        entityId: string,
        extraData: Record<string, unknown> = {}
    ): Promise<void> {
        const url = `${baseUrl}/api/services/${domain}/${service}`
        const body = JSON.stringify({ entity_id: entityId, ...extraData })
        let response: Response
        try {
            response = await fetchWithTimeout(url, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${token}`,
                    'Content-Type': 'application/json'
                },
                body
            })
        } catch (error) {
            throw toConnectionError(error, baseUrl)
        }
        if (response.status === 401) {
            throw new Error('Token inválido o sin autorización (401): revisa el long-lived access token de Home Assistant')
        }
        if (response.status === 404) {
            throw new Error(`Entidad no encontrada (404): "${entityId}" no existe en Home Assistant`)
        }
        if (!response.ok) {
            const detail = (await response.text().catch(() => '')).slice(0, 300)
            throw new Error(`Home Assistant devolvió el error ${response.status} al llamar a ${domain}.${service}${detail ? `: ${detail}` : ''}`)
        }
    }

    private async readState(baseUrl: string, token: string, entityId: string): Promise<any | null> {
        try {
            const response = await fetchWithTimeout(`${baseUrl}/api/states/${entityId}`, {
                method: 'GET',
                headers: { Authorization: `Bearer ${token}` }
            })
            if (!response.ok) return null
            return await response.json().catch(() => null)
        } catch {
            return null
        }
    }

    /**
     * Lee el estado hasta que refleja la acción (`want`) o se agota el
     * margen (~1s). Sin esto, la lectura inmediata tras `toggle`/`turn_on`
     * suele devolver el estado PREVIO (HA lo aplica de forma asíncrona) y
     * el icono publicado quedaba invertido de forma persistente.
     * - `want: 'on'|'off'` = estado discreto esperado (on/off, open/closed y
     *   modos hvac se normalizan con los mismos mapeos del resultado).
     * - `want: null` + `notRaw` = alternancia: vale cualquier lectura
     *   distinta de la previa.
     * - Sin expectativa (`want` y `notRaw` nulos) = primera lectura válida.
     * Devuelve la última lectura válida (o null): nunca inventa un estado.
     */
    private async readSettled(
        baseUrl: string,
        token: string,
        entityId: string,
        opts: { want?: 'on' | 'off' | null; notRaw?: string | null } = {},
        tries = 4,
        delayMs = 250
    ): Promise<any | null> {
        const { want = null, notRaw = null } = opts
        let last: any | null = null
        for (let i = 0; i < tries; i++) {
            const st = await this.readState(baseUrl, token, entityId)
            if (st) {
                last = st
                const raw = String(st?.state ?? '')
                if (want == null && notRaw == null) return st
                if (want != null && (
                    raw === want ||
                    coverDiscreteState(raw, '', undefined) === want ||
                    climateDiscreteState(raw) === want
                )) return st
                if (want == null && notRaw != null && raw !== notRaw) return st
            }
            if (i < tries - 1) await sleep(delayMs)
        }
        return last
    }

    private hasValue(v: unknown): boolean {
        return v !== undefined && v !== null && v !== ''
    }

    /** Acciones de «Entidad» válidas por dominio (las muestra entity-list y las aplica executeEntityAction). */
    public static supportedActionsFor(domain: string): string[] {
        if (domain === 'scene' || domain === 'script') return ['activate', 'read']
        if (domain === 'automation') return ['trigger', 'read']
        if (domain === 'climate') return ['set-climate', 'read']
        if (domain === 'cover') return ['toggle', 'on', 'off', 'open', 'close', 'stop', 'set-position', 'read']
        if (READ_ONLY_DOMAINS.has(domain)) return ['read']
        return ['toggle', 'on', 'off', 'read']
    }

    /** Descubre entidades (GET /api/states) con sus acciones compatibles. Fuente de `optionsFrom`. */
    private async executeEntityListAction(params: any, _context: any): Promise<any> {
        const { baseUrl, token } = this.requireConnection(params)
        this.context.log('info', `Home Assistant: listar entidades en ${baseUrl}`, { token: maskToken(token) })
        let response: Response
        try {
            response = await fetchWithTimeout(`${baseUrl}/api/states`, {
                method: 'GET',
                headers: { Authorization: `Bearer ${token}` }
            })
        } catch (error) {
            throw toConnectionError(error, baseUrl)
        }
        if (response.status === 401) {
            throw new Error('Token inválido o sin autorización (401): revisa el long-lived access token de Home Assistant')
        }
        if (!response.ok) {
            const detail = (await response.text().catch(() => '')).slice(0, 200)
            throw new Error(`Home Assistant devolvió el error ${response.status} al listar entidades${detail ? `: ${detail}` : ''}`)
        }
        const states: any[] = await response.json().catch(() => [])
        const options = (Array.isArray(states) ? states : [])
            .filter((s) => s && typeof s.entity_id === 'string')
            .map((s) => {
                const entityId: string = s.entity_id
                const domain = domainOf(entityId)
                const state = s.state ?? 'unknown'
                const friendly = s.attributes?.friendly_name
                return {
                    value: entityId,
                    label: friendly && friendly !== entityId ? `${friendly} (${entityId})` : entityId,
                    domain,
                    state: String(state),
                    actions: HomeAssistantPlugin.supportedActionsFor(domain)
                }
            })
            .sort((a, b) => a.value.localeCompare(b.value))
        this.context.log('info', `Home Assistant: ${options.length} entidades encontradas`)
        return { success: true, count: options.length, options, action: 'entity-list' }
    }

    /** Acción unificada: deduce el dominio del entity_id y llama al servicio que toca. */
    private async executeEntityAction(params: any, _context: any): Promise<any> {
        const { baseUrl, token, entityId } = this.requireBaseParams(params)
        const domain = domainOf(entityId)
        if (!domain || !entityId.includes('.')) {
            throw new Error(`Entidad no válida: "${entityId}". Usa el formato dominio.nombre, ej. light.salon, cover.salon, climate.salon`)
        }
        const action: string = params?.action ?? 'toggle'
        const valid = ['toggle', 'on', 'off', 'open', 'close', 'stop', 'set-position', 'activate', 'trigger', 'set-climate', 'read']
        if (!valid.includes(action)) {
            throw new Error(`Acción no válida: "${action}". Usa ${valid.join(', ')}.`)
        }

        // ---- Solo lectura (vale para cualquier dominio, único camino para sensores).
        if (action === 'read') {
            this.context.log('info', `Home Assistant: leer ${entityId} en ${baseUrl}`, { token: maskToken(token) })
            const full = await this.readState(baseUrl, token, entityId)
            if (!full) {
                throw new Error(`No se pudo leer "${entityId}": no existe o no responde (revisa la entidad)`)
            }
            const raw: string = String(full.state ?? 'unknown')
            const discreteState = raw === 'on' ? 'on' : raw === 'off' ? 'off' : raw
            return { success: true, entityId, domain, state: discreteState, rawState: raw, fullState: full, attributes: full.attributes ?? null, action: 'read' }
        }

        // ---- Sensores: solo se pueden leer.
        if (READ_ONLY_DOMAINS.has(domain)) {
            throw new Error(`"${entityId}" es de solo lectura: usa la acción «Leer estado» en lugar de "${action}"`)
        }

        // ---- Escenas y scripts: solo activar.
        if (domain === 'scene' || domain === 'script') {
            if (!['activate', 'on', 'toggle'].includes(action)) {
                throw new Error(`"${entityId}" solo se puede activar: usa «Activar» en lugar de "${action}"`)
            }
            this.context.log('info', `Home Assistant: activar ${entityId} en ${baseUrl}`, { token: maskToken(token) })
            await this.callService(baseUrl, token, domain, 'turn_on', entityId)
            const state = await this.readState(baseUrl, token, entityId)
            return { success: true, entityId, domain, action: 'activate', service: `${domain}.turn_on`, state }
        }

        // ---- Automatizaciones: solo disparar.
        if (domain === 'automation') {
            if (!['trigger', 'activate', 'on', 'toggle'].includes(action)) {
                throw new Error(`"${entityId}" solo se puede disparar: usa «Disparar» en lugar de "${action}"`)
            }
            this.context.log('info', `Home Assistant: disparar automatización ${entityId} en ${baseUrl}`, { token: maskToken(token) })
            await this.callService(baseUrl, token, 'automation', 'trigger', entityId)
            const state = await this.readState(baseUrl, token, entityId)
            return { success: true, entityId, domain, action: 'trigger', service: 'automation.trigger', state }
        }

        // ---- Clima: solo ajustar modo/temperatura.
        if (domain === 'climate') {
            if (action !== 'set-climate') {
                throw new Error(`"${entityId}" es climatización: usa «Ajustar clima» con modo o temperatura en lugar de "${action}"`)
            }
            return this.applyClimate(baseUrl, token, entityId, params)
        }
        if (action === 'set-climate') {
            throw new Error(`«Ajustar clima» solo vale para climate.*: "${entityId}" es del dominio ${domain}`)
        }

        // ---- Persianas / toldos / cortinas.
        if (domain === 'cover') {
            return this.applyCover(baseUrl, token, entityId, action, params)
        }
        if (['open', 'close', 'stop', 'set-position'].includes(action)) {
            throw new Error(`«${action}» solo vale para cover.*: "${entityId}" es del dominio ${domain}`)
        }
        if (['activate', 'trigger'].includes(action)) {
            throw new Error(`«${action}» no vale para "${entityId}" (dominio ${domain}): las escenas se activan y las automatizaciones se disparan`)
        }

        // ---- Resto (light, switch, fan, input_boolean, group y genéricos):
        // ---- encender / apagar / alternar con el servicio del propio dominio.
        if (!['on', 'off', 'toggle'].includes(action)) {
            throw new Error(`Acción no válida para "${entityId}": usa on, off o toggle (o «Leer estado» para consultar)`)
        }
        const service = action === 'on' ? 'turn_on' : action === 'off' ? 'turn_off' : 'toggle'
        const serviceData: Record<string, unknown> = {}
        if (domain === 'light' && service === 'turn_on') {
            if (this.hasValue(params?.brightness)) {
                const brightness = Number(params.brightness)
                if (!Number.isInteger(brightness) || brightness < 0 || brightness > 255) {
                    throw new Error('El brillo (brightness) debe ser un entero entre 0 y 255')
                }
                serviceData.brightness = brightness
            }
            if (this.hasValue(params?.colorTemp)) {
                const colorTemp = Number(params.colorTemp)
                if (!Number.isInteger(colorTemp) || colorTemp < 1000 || colorTemp > 10000) {
                    throw new Error('La temperatura de color (colorTemp) debe ser un entero en kelvin (1000-10000)')
                }
                serviceData.color_temp_kelvin = colorTemp
            }
        } else if ((this.hasValue(params?.brightness) || this.hasValue(params?.colorTemp)) && service === 'turn_on') {
            throw new Error(`Brillo y temperatura de color solo aplican a light.*: "${entityId}" es del dominio ${domain}`)
        }
        if (this.hasValue(params?.position)) {
            throw new Error(`La posición solo aplica a cover.* con «Ir a posición»: quítala para "${entityId}"`)
        }
        if (this.hasValue(params?.hvacMode) || this.hasValue(params?.temperature)) {
            throw new Error(`Modo y temperatura solo aplican a climate.* con «Ajustar clima»: quítalos para "${entityId}"`)
        }

        this.context.log('info', `Home Assistant: ${domain} ${action} ${entityId} en ${baseUrl}`, { token: maskToken(token) })
        // Pre-lectura para `toggle`: sirve de referencia para detectar el
        // cambio (la lectura posterior debe diferir de esta).
        const preToggle = action === 'toggle' ? await this.readState(baseUrl, token, entityId) : null
        const preRaw = preToggle ? String(preToggle?.state ?? '') : null
        await this.callService(baseUrl, token, domain, service, entityId, serviceData)
        this.context.log('info', `Home Assistant: ${entityId} -> ${service} OK`)
        // Lectura asentada: HA aplica la orden de forma asíncrona y la
        // lectura inmediata suele traer el estado PREVIO, que se publicaba
        // como definitivo y dejaba el icono invertido hasta la próxima
        // pulsación. Se espera hasta ~1s a ver el estado esperado.
        let state: any | null
        if (action === 'toggle') {
            state = await this.readSettled(baseUrl, token, entityId, preRaw != null ? { notRaw: preRaw } : {})
        } else {
            state = await this.readSettled(baseUrl, token, entityId, { want: action === 'on' ? 'on' : 'off' })
        }
        const discreteState = state?.state === 'on' ? 'on' : state?.state === 'off' ? 'off' : action
        return { success: true, entityId, domain, action, state, discreteState, service: `${domain}.${service}` }
    }

    private async applyCover(baseUrl: string, token: string, entityId: string, action: string, params: any): Promise<any> {
        // on/off como alias amables de abrir/cerrar.
        const normalized = action === 'on' ? 'open' : action === 'off' ? 'close' : action
        const serviceMap: Record<string, string> = { open: 'open_cover', close: 'close_cover', stop: 'stop_cover', toggle: 'toggle', 'set-position': 'set_cover_position' }
        const service = serviceMap[normalized]
        if (!service) {
            throw new Error(`Acción de persiana no válida: "${action}". Usa open, close, stop, set-position o toggle.`)
        }
        const extraData: Record<string, unknown> = {}
        if (normalized === 'set-position') {
            const position = Number(params?.position)
            if (!Number.isInteger(position) || position < 0 || position > 100) {
                throw new Error('La posición (position) debe ser un entero entre 0 y 100 para set-position')
            }
            extraData.position = position
        }
        this.context.log('info', `Home Assistant: persiana ${normalized} ${entityId} en ${baseUrl}`, { token: maskToken(token) })
        await this.callService(baseUrl, token, 'cover', service, entityId, extraData)
        this.context.log('info', `Home Assistant: persiana ${entityId} -> ${service} OK`)
        // Lectura asentada: el estado tarda en reflejar la orden; sin esperar,
        // el icono publicado era el previo (invertido persistente).
        let state: any | null
        if (normalized === 'open') {
            state = await this.readSettled(baseUrl, token, entityId, { want: 'on' })
        } else if (normalized === 'close') {
            state = await this.readSettled(baseUrl, token, entityId, { want: 'off' })
        } else if (normalized === 'set-position') {
            const p = Number(params?.position)
            state = await this.readSettled(baseUrl, token, entityId, Number.isFinite(p) ? { want: p > 0 ? 'on' : 'off' } : {})
        } else if (normalized === 'toggle') {
            const pre = await this.readState(baseUrl, token, entityId)
            const preRaw = pre ? String(pre?.state ?? '') : null
            state = await this.readSettled(baseUrl, token, entityId, preRaw != null ? { notRaw: preRaw } : {})
        } else {
            state = await this.readState(baseUrl, token, entityId)
        }
        return { success: true, entityId, domain: 'cover', action: normalized, service: `cover.${service}`, state, discreteState: coverDiscreteState(state?.state, normalized, params?.position) }
    }

    private async applyClimate(baseUrl: string, token: string, entityId: string, params: any): Promise<any> {
        const hvacMode = params?.hvacMode
        const temperature = params?.temperature
        if (!this.hasValue(hvacMode) && !this.hasValue(temperature)) {
            throw new Error('Indica al menos hvacMode o temperature para climatización')
        }
        const applied: string[] = []
        if (this.hasValue(hvacMode)) {
            if (!['off', 'heat', 'cool', 'auto', 'fan_only', 'dry'].includes(hvacMode)) {
                throw new Error(`Modo HVAC no válido: "${hvacMode}". Usa off, heat, cool, auto, fan_only o dry.`)
            }
            this.context.log('info', `Home Assistant: clima ${entityId} modo ${hvacMode}`, { token: maskToken(token) })
            await this.callService(baseUrl, token, 'climate', 'set_hvac_mode', entityId, { hvac_mode: hvacMode })
            applied.push(`climate.set_hvac_mode(${hvacMode})`)
        }
        if (this.hasValue(temperature)) {
            const temp = Number(temperature)
            if (!Number.isFinite(temp) || temp < 5 || temp > 35) {
                throw new Error('La temperatura (temperature) debe estar entre 5 y 35 °C')
            }
            await this.callService(baseUrl, token, 'climate', 'set_temperature', entityId, { temperature: temp })
            applied.push(`climate.set_temperature(${temp})`)
        }
        this.context.log('info', `Home Assistant: clima ${entityId} actualizado: ${applied.join(', ')}`)
        // Lectura asentada: el modo tarda en reflejarse; sin esperar, el
        // icono publicado era el previo (invertido persistente).
        const wantClimate = this.hasValue(hvacMode) ? (hvacMode === 'off' ? 'off' as const : 'on' as const) : null
        const state = await this.readSettled(baseUrl, token, entityId, wantClimate != null ? { want: wantClimate } : {})
        return { success: true, entityId, domain: 'climate', action: 'set-climate', applied, state, discreteState: climateDiscreteState(state?.state) }
    }

    public dispose(): void {
        // Sin recursos que liberar (fetch con timeout por petición)
    }
}
