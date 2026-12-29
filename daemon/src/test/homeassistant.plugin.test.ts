import { describe, test, expect } from 'bun:test'
import { HomeAssistantPlugin } from '../plugins/homeassistant.plugin'

function makePlugin() {
    const logs: Array<{ level: string; message: string; meta?: any }> = []
    const plugin = new HomeAssistantPlugin({
        log: (level: string, message: string, meta?: any) => {
            logs.push({ level, message, meta })
        }
    })
    return { plugin, logs }
}

interface RecordedRequest {
    method: string
    path: string
    auth: string | null
    body: any
}

/** Levanta un HA falso en 127.0.0.1 con puerto efímero. */
function startFakeHA(handler: (req: Request) => Response | Promise<Response>) {
    const requests: RecordedRequest[] = []
    const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch: async (req) => {
            const url = new URL(req.url)
            let body: any = null
            if (req.method !== 'GET') {
                try {
                    body = await req.json()
                } catch {
                    body = null
                }
            }
            requests.push({
                method: req.method,
                path: url.pathname,
                auth: req.headers.get('authorization'),
                body
            })
            return handler(req)
        }
    })
    return { server, requests, baseUrl: `http://127.0.0.1:${server.port}` }
}

describe('HomeAssistantPlugin manifest', () => {
    test('manifest válido con 3 acciones visibles (entity, event, notify) + 10 ocultas (alias y entity-list)', () => {
        const { plugin } = makePlugin()
        const manifest = plugin.getManifest()
        expect(manifest.id).toBe('homeassistant')
        expect(manifest.name).toBe('Home Assistant')
        expect(manifest.version).toBe('2.4.0')
        expect(manifest.author).toBe('BunDeck')
        expect(manifest.permissions).toContain('http')
        expect(manifest.permissions).toContain('network')
        expect(manifest.actions).toHaveLength(13)

        const ids = manifest.actions.map((a: any) => a.id).sort()
        expect(ids).toEqual(['automation-trigger', 'climate-set', 'cover-control', 'entity', 'entity-list', 'event', 'get-state', 'light', 'notify', 'scene', 'scene-activate', 'sensor-value', 'switch'])

        // «entity», «event» y «notify» son visibles; el resto son alias heredados
        // ocultos más entity-list (fuente de opciones, la llama la UI).
        const visible = manifest.actions.filter((a: any) => a.hidden !== true)
        expect(visible.map((a: any) => a.id)).toEqual(['entity', 'event', 'notify'])
        for (const legacy of ['light', 'scene', 'switch', 'scene-activate', 'automation-trigger', 'cover-control', 'climate-set', 'sensor-value', 'get-state', 'entity-list']) {
            expect(manifest.actions.find((a: any) => a.id === legacy).hidden).toBe(true)
        }

        for (const action of manifest.actions) {
            expect(action.schema).toBeDefined()
            expect(action.schema.type).toBe('object')
            expect(Array.isArray(action.schema.required)).toBe(true)
            // baseUrl/token viven en los ajustes del plugin (⋯) con fallback:
            // ninguna acción los exige.
            expect(action.schema.required).not.toContain('baseUrl')
            expect(action.schema.required).not.toContain('token')
        }
        for (const id of ['entity', 'light', 'scene', 'switch', 'scene-activate', 'automation-trigger', 'cover-control', 'climate-set', 'sensor-value', 'get-state']) {
            expect(manifest.actions.find((a: any) => a.id === id).schema.required).toContain('entityId')
        }

        // Ajustes generales del plugin: baseUrl + token requeridos + instrucciones
        expect(manifest.settingsSchema).toBeDefined()
        expect(manifest.settingsSchema.required).toEqual(
            expect.arrayContaining(['baseUrl', 'token'])
        )
        expect(typeof manifest.instructions).toBe('string')

        const entity = manifest.actions.find((a: any) => a.id === 'entity')
        expect(entity.schema.properties.action.enum).toEqual(['toggle', 'on', 'off', 'press', 'open', 'close', 'stop', 'set-position', 'set-tilt', 'activate', 'trigger', 'set-climate', 'lock', 'unlock', 'open-lock', 'media-play', 'media-pause', 'media-stop', 'media-next', 'media-prev', 'media-volume', 'media-mute', 'media-unmute', 'vacuum-start', 'vacuum-pause', 'vacuum-stop', 'vacuum-home', 'vacuum-locate', 'vacuum-spot', 'set-fan', 'set-humidity', 'set-value', 'increment', 'decrement', 'reset-counter', 'select-option', 'select-next', 'select-prev', 'set-text', 'set-datetime', 'timer-start', 'timer-pause', 'timer-cancel', 'timer-finish', 'alarm-home', 'alarm-away', 'alarm-night', 'alarm-disarm', 'alarm-trigger', 'read'])
        expect(entity.schema.properties.action.default).toBe('toggle')
        expect(entity.schema.properties.brightness.maximum).toBe(255)
        expect(entity.schema.properties.brightness.minimum).toBe(0)
        expect(entity.schema.properties.colorTemp).toBeDefined()
        expect(entity.schema.properties.color).toBeDefined()
        expect(entity.schema.properties.position.maximum).toBe(100)
        expect(entity.schema.properties.tilt).toBeDefined()
        expect(entity.schema.properties.hvacMode).toBeDefined()
        expect(entity.dynamic).toBe(true)

        // Descubrimiento de entidades: optionsFrom válido hacia entity-list.
        expect(entity.optionsFrom).toMatchObject({ field: 'entityId', sourceAction: 'entity-list' })
        expect(entity.schema.properties[entity.optionsFrom.field]).toBeDefined()
        expect(manifest.actions.some((a: any) => a.id === entity.optionsFrom.sourceAction)).toBe(true)
        expect(HomeAssistantPlugin.supportedActionsFor('light')).toEqual(['toggle', 'on', 'off', 'read'])
        expect(HomeAssistantPlugin.supportedActionsFor('cover')).toContain('set-position')
        expect(HomeAssistantPlugin.supportedActionsFor('cover')).toContain('set-tilt')
        expect(HomeAssistantPlugin.supportedActionsFor('cover')).not.toContain('on')
        expect(HomeAssistantPlugin.supportedActionsFor('scene')).toEqual(['activate', 'read'])
        expect(HomeAssistantPlugin.supportedActionsFor('automation')).toEqual(['trigger', 'on', 'off', 'toggle', 'read'])
        expect(HomeAssistantPlugin.supportedActionsFor('button')).toEqual(['press', 'read'])
        expect(HomeAssistantPlugin.supportedActionsFor('input_button')).toEqual(['press', 'read'])
        expect(HomeAssistantPlugin.supportedActionsFor('lock')).toEqual(['lock', 'unlock', 'open-lock', 'read'])
        expect(HomeAssistantPlugin.supportedActionsFor('vacuum')).toContain('vacuum-start')
        expect(HomeAssistantPlugin.supportedActionsFor('media_player')).toContain('media-play')
        expect(HomeAssistantPlugin.supportedActionsFor('input_number')).toContain('set-value')
        expect(HomeAssistantPlugin.supportedActionsFor('input_select')).toContain('select-option')
        expect(HomeAssistantPlugin.supportedActionsFor('counter')).toContain('reset-counter')
        expect(HomeAssistantPlugin.supportedActionsFor('timer')).toContain('timer-start')
        expect(HomeAssistantPlugin.supportedActionsFor('alarm_control_panel')).toContain('alarm-disarm')
        expect(HomeAssistantPlugin.supportedActionsFor('climate')).toEqual(['set-climate', 'read'])
        expect(HomeAssistantPlugin.supportedActionsFor('sensor')).toEqual(['read'])
        expect(HomeAssistantPlugin.supportedActionsFor('fan')).toContain('set-fan')
    })

    test('handlers registrados para entity + entity-list + 9 alias + event + notify', () => {
        const { plugin } = makePlugin()
        const handlers = plugin.getActionHandlers()
        for (const id of ['entity', 'entity-list', 'light', 'switch', 'cover-control', 'scene', 'scene-activate', 'automation-trigger', 'climate-set', 'sensor-value', 'get-state', 'event', 'notify']) {
            expect(handlers.has(id)).toBe(true)
        }
    })

    test('el manifiesto pasa el validador del contrato', async () => {
        const { validateManifest } = await import('../plugin-system/validator')
        const { plugin } = makePlugin()
        const result = validateManifest(plugin.getManifest())
        expect(result.valid).toBe(true)
        expect(result.errors).toEqual([])
    })

    test('ninguna accion expone baseUrl/token: la conexion es SOLO del plugin', () => {
        const { plugin } = makePlugin()
        const manifest = plugin.getManifest()
        for (const action of manifest.actions) {
            expect(Object.keys(action.schema.properties)).not.toContain('baseUrl')
            expect(Object.keys(action.schema.properties)).not.toContain('token')
        }
        // Los ajustes del plugin conservan ambos como obligatorios.
        expect(manifest.settingsSchema.required).toEqual(
            expect.arrayContaining(['baseUrl', 'token'])
        )
        // entity-list se alimenta de los ajustes del servidor: nada que reenviar.
        const entity = manifest.actions.find((a: any) => a.id === 'entity')
        expect(entity.optionsFrom.forwardParams ?? []).toEqual([])
    })

    test('tabla dominio→campos y visibleWhen del schema (fallback: desconocido = todo)', async () => {
        const { HA_DOMAIN_FIELDS, visibleFieldsForDomain } = await import('../plugins/homeassistant.plugin')
        expect(HA_DOMAIN_FIELDS).toMatchObject({
            light: ['brightness', 'color', 'colorTemp', 'transition'],
            cover: ['position', 'tilt'],
            climate: ['hvacMode', 'temperature'],
            fan: ['percentage', 'presetMode'],
            media_player: ['volume']
        })
        expect(HA_DOMAIN_FIELDS.sensor).toEqual([])
        expect(HA_DOMAIN_FIELDS.button).toEqual([])
        // Dominios sin parámetros propios (switch, etc.): existen en la tabla
        // con [] para NO caer en el fallback de "mostrar todo".
        expect(HA_DOMAIN_FIELDS.switch).toEqual([])
        expect(HA_DOMAIN_FIELDS.vacuum).toEqual([])
        expect(HA_DOMAIN_FIELDS.timer).toEqual([])
        expect(visibleFieldsForDomain('light.salon')).toEqual(['brightness', 'color', 'colorTemp', 'transition'])
        expect(visibleFieldsForDomain('cover')).toEqual(['position', 'tilt'])
        expect(visibleFieldsForDomain('climate.salon')).toEqual(['hvacMode', 'temperature'])
        expect(visibleFieldsForDomain('sensor.t')).toEqual([])
        expect(visibleFieldsForDomain('button.x')).toEqual([])
        expect(visibleFieldsForDomain('switch.cafetera')).toEqual([])
        // Fallback sensato: dominios desconocidos o sin entidad muestran todo.
        expect(visibleFieldsForDomain('cafemaker.x')).toBeNull()
        expect(visibleFieldsForDomain('')).toBeNull()
        const { plugin } = makePlugin()
        const props = plugin.getManifest().actions.find((a: any) => a.id === 'entity').schema.properties
        expect(props.brightness.visibleWhen).toEqual({ field: 'entityId', domains: ['light'], actions: ['on', 'toggle'] })
        expect(props.color.visibleWhen).toEqual({ field: 'entityId', domains: ['light'], actions: ['on', 'toggle'] })
        expect(props.colorTemp.visibleWhen).toEqual({ field: 'entityId', domains: ['light'], actions: ['on', 'toggle'] })
        expect(props.position.visibleWhen).toEqual({ field: 'entityId', domains: ['cover'], actions: ['set-position'] })
        expect(props.tilt.visibleWhen).toEqual({ field: 'entityId', domains: ['cover'], actions: ['set-tilt'] })
        expect(props.hvacMode.visibleWhen).toEqual({ field: 'entityId', domains: ['climate'], actions: ['set-climate'] })
        expect(props.temperature.visibleWhen).toEqual({ field: 'entityId', domains: ['climate'], actions: ['set-climate'] })
        expect(props.volume.visibleWhen).toEqual({ field: 'entityId', domains: ['media_player'], actions: ['media-volume'] })
        expect(props.entityId.visibleWhen).toBeUndefined()
        expect(props.action.visibleWhen).toBeUndefined()
    })

    test('la accion usa la configuracion del plugin cuando no trae credenciales', async () => {
        const { server, requests, baseUrl } = startFakeHA(async (req) => {
            const url = new URL(req.url)
            if (url.pathname === '/api/states/light.salon') {
                return Response.json({ entity_id: 'light.salon', state: 'on' })
            }
            return Response.json([])
        })
        try {
            const plugin = new HomeAssistantPlugin({
                log: () => {},
                getSetting: (k: string) => (k === 'baseUrl' ? baseUrl : k === 'token' ? 'tok-settings' : null)
            })
            const result = await plugin.getActionHandlers().get('entity')!(
                { entityId: 'light.salon', action: 'toggle' },
                {}
            )
            expect(result.success).toBe(true)
            const call = requests.find((r) => r.path === '/api/services/light/toggle')
            expect(call?.auth).toBe('Bearer tok-settings')
            // Sin credenciales en ningun sitio: error que lleva a ajustes del plugin.
            const bare = makePlugin().plugin
            await expect(
                bare.getActionHandlers().get('entity')!({ entityId: 'light.salon' }, {})
            ).rejects.toThrow(/ajustes del plugin/)
        } finally {
            server.stop()
        }
    })
})

describe('HomeAssistantPlugin handlers (servidor falso)', () => {
    test('entity toggle en light llama a light/toggle con Authorization Bearer', async () => {
        const { server, requests, baseUrl } = startFakeHA(async (req) => {
            const url = new URL(req.url)
            if (url.pathname === '/api/states/light.salon') {
                return Response.json({ entity_id: 'light.salon', state: 'on' })
            }
            return Response.json([{ entity_id: 'light.salon' }])
        })
        try {
            const { plugin } = makePlugin()
            const result = await plugin.getActionHandlers().get('entity')!(
                { baseUrl: `${baseUrl}/`, token: 'test-token-123', entityId: 'light.salon', action: 'toggle' },
                {}
            )
            const serviceCall = requests.find((r) => r.path === '/api/services/light/toggle')
            expect(serviceCall).toBeDefined()
            expect(serviceCall!.method).toBe('POST')
            expect(serviceCall!.auth).toBe('Bearer test-token-123')
            expect(serviceCall!.body).toMatchObject({ entity_id: 'light.salon' })
            expect(result.success).toBe(true)
            expect(result.domain).toBe('light')
            expect(result.state).toMatchObject({ entity_id: 'light.salon', state: 'on' })
        } finally {
            server.stop()
        }
    })

    test('entity deduce cover/climate/scene/automation/sensor por el prefijo', async () => {
        const { server, requests, baseUrl } = startFakeHA(async (req) => {
            const url = new URL(req.url)
            if (url.pathname.startsWith('/api/states/')) {
                return Response.json({ entity_id: url.pathname.split('/').pop(), state: 'on' })
            }
            return Response.json([])
        })
        try {
            const { plugin } = makePlugin()
            const h = plugin.getActionHandlers().get('entity')!
            const creds = { baseUrl, token: 'tok' }
            await h({ ...creds, entityId: 'cover.salon', action: 'open' }, {})
            await h({ ...creds, entityId: 'cover.salon', action: 'set-position', position: 50 }, {})
            await h({ ...creds, entityId: 'climate.salon', action: 'set-climate', temperature: 21 }, {})
            await h({ ...creds, entityId: 'scene.noche', action: 'activate' }, {})
            await h({ ...creds, entityId: 'automation.x', action: 'trigger' }, {})
            await h({ ...creds, entityId: 'switch.cafetera', action: 'off' }, {})
            const paths = requests.map((r) => r.path)
            expect(paths).toContain('/api/services/cover/open_cover')
            expect(paths).toContain('/api/services/cover/set_cover_position')
            expect(paths).toContain('/api/services/climate/set_temperature')
            expect(paths).toContain('/api/services/scene/turn_on')
            expect(paths).toContain('/api/services/automation/trigger')
            expect(paths).toContain('/api/services/switch/turn_off')
            const sensor = await h({ ...creds, entityId: 'sensor.t', action: 'read' }, {})
            expect(sensor.state).toBe('on')
            // sensor-value solo lee: no POSTea a services con sensor
            expect(paths.filter((p) => p.startsWith('/api/services') && p.includes('sensor'))).toEqual([])
        } finally {
            server.stop()
        }
    })

    test('entity rechaza acciones cruzadas con error legible', async () => {
        const { server, baseUrl } = startFakeHA(() => Response.json([]))
        try {
            const { plugin } = makePlugin()
            const h = plugin.getActionHandlers().get('entity')!
            const creds = { baseUrl, token: 'tok' }
            await expect(h({ ...creds, entityId: 'sensor.t', action: 'on' }, {})).rejects.toThrow(/solo lectura/)
            await expect(h({ ...creds, entityId: 'light.salon', action: 'open' }, {})).rejects.toThrow(/cover/)
            await expect(h({ ...creds, entityId: 'light.salon', action: 'volar' }, {})).rejects.toThrow(/no válida/)
            await expect(h({ ...creds, entityId: 'climate.salon', action: 'toggle' }, {})).rejects.toThrow(/Ajustar clima/)
            await expect(h({ ...creds, entityId: 'climate.salon', action: 'set-climate' }, {})).rejects.toThrow(/hvacMode|temperature/)
            await expect(h({ ...creds, entityId: 'sin-dominio', action: 'toggle' }, {})).rejects.toThrow(/no válida/)
        } finally {
            server.stop()
        }
    })

    test('alias heredados delegan en entity (compatibilidad)', async () => {
        const { server, requests, baseUrl } = startFakeHA(async (req) => {
            const url = new URL(req.url)
            if (url.pathname.startsWith('/api/states/')) {
                return Response.json({ entity_id: url.pathname.split('/').pop(), state: 'off' })
            }
            return Response.json([])
        })
        try {
            const { plugin } = makePlugin()
            const h = plugin.getActionHandlers()
            const creds = { baseUrl, token: 'tok' }
            await h.get('scene')!({ ...creds, entityId: 'scene.pelicula' }, {})
            await h.get('cover-control')!({ ...creds, entityId: 'cover.salon', action: 'open' }, {})
            await h.get('climate-set')!({ ...creds, entityId: 'climate.s', temperature: 21 }, {})
            await h.get('automation-trigger')!({ ...creds, entityId: 'automation.x' }, {})
            await h.get('sensor-value')!({ ...creds, entityId: 'sensor.t' }, {})
            const paths = requests.map((r) => r.path)
            expect(paths).toContain('/api/services/scene/turn_on')
            expect(paths).toContain('/api/services/cover/open_cover')
            expect(paths).toContain('/api/services/climate/set_temperature')
            expect(paths).toContain('/api/services/automation/trigger')
            // cover-control con acción inválida sigue dando error legible
            await expect(h.get('cover-control')!({ ...creds, entityId: 'cover.s', action: 'volar' }, {})).rejects.toThrow(/no válida/)
        } finally {
            server.stop()
        }
    })

    test('cover y clima devuelven discreteState on/off para la variable expuesta', async () => {
        const { server, baseUrl } = startFakeHA(async (req) => {
            const url = new URL(req.url)
            if (url.pathname === '/api/states/cover.salon') {
                return Response.json({ entity_id: 'cover.salon', state: 'open' })
            }
            if (url.pathname === '/api/states/cover.cerrada') {
                return Response.json({ entity_id: 'cover.cerrada', state: 'closed' })
            }
            if (url.pathname === '/api/states/climate.salon') {
                return Response.json({ entity_id: 'climate.salon', state: 'heat', attributes: { temperature: 21 } })
            }
            if (url.pathname === '/api/states/climate.apagado') {
                return Response.json({ entity_id: 'climate.apagado', state: 'off' })
            }
            return Response.json([])
        })
        try {
            const { plugin } = makePlugin()
            const h = plugin.getActionHandlers().get('entity')!
            const creds = { baseUrl, token: 'tok' }
            const opened = await h({ ...creds, entityId: 'cover.salon', action: 'open' }, {})
            expect(opened.discreteState).toBe('on')
            const closed = await h({ ...creds, entityId: 'cover.cerrada', action: 'close' }, {})
            expect(closed.discreteState).toBe('off')
            // Sin lectura (entidad sin estado): set-position decide por la posición pedida.
            const posHigh = await h({ ...creds, entityId: 'cover.fantasma', action: 'set-position', position: 80 }, {})
            expect(posHigh.discreteState).toBe('on')
            const posZero = await h({ ...creds, entityId: 'cover.fantasma', action: 'set-position', position: 0 }, {})
            expect(posZero.discreteState).toBe('off')
            const heating = await h({ ...creds, entityId: 'climate.salon', action: 'set-climate', temperature: 21 }, {})
            expect(heating.discreteState).toBe('on')
            const off = await h({ ...creds, entityId: 'climate.apagado', action: 'set-climate', hvacMode: 'off' }, {})
            expect(off.discreteState).toBe('off')
        } finally {
            server.stop()
        }
    })

    test('entity-list devuelve entidades con acciones compatibles por dominio', async () => {
        const states: any[] = [
            { entity_id: 'light.comedor', state: 'on', attributes: { friendly_name: 'Comedor' } },
            { entity_id: 'cover.salon', state: 'open', attributes: { friendly_name: 'Persiana salón' } },
            { entity_id: 'climate.salon', state: 'heat', attributes: {} },
            { entity_id: 'scene.noche', state: 'unknown', attributes: { friendly_name: 'Noche' } },
            { entity_id: 'automation.x', state: 'on', attributes: {} },
            { entity_id: 'sensor.t', state: '21.5', attributes: { friendly_name: 'Temperatura', unit_of_measurement: '°C' } }
        ]
        const { server, requests, baseUrl } = startFakeHA(async (req) => {
            const url = new URL(req.url)
            if (url.pathname === '/api/states') return Response.json(states)
            return Response.json([])
        })
        try {
            const { plugin, logs } = makePlugin()
            const result = await plugin.getActionHandlers().get('entity-list')!(
                { baseUrl, token: 'tok-abc' },
                {}
            )
            expect(result.success).toBe(true)
            expect(result.count).toBe(6)
            expect(result.options).toHaveLength(6)
            const byId = Object.fromEntries(result.options.map((o: any) => [o.value, o]))
            expect(byId['light.comedor'].label).toBe('Comedor (light.comedor)')
            expect(byId['light.comedor'].actions).toEqual(['toggle', 'on', 'off', 'read'])
            expect(byId['cover.salon'].actions).toContain('set-position')
            expect(byId['climate.salon'].actions).toEqual(['set-climate', 'read'])
            expect(byId['scene.noche'].actions).toEqual(['activate', 'read'])
            expect(byId['automation.x'].actions).toEqual(['trigger', 'on', 'off', 'toggle', 'read'])
            expect(byId['sensor.t'].state).toBe('21.5')
            expect(byId['sensor.t'].actions).toEqual(['read'])
            // Ordenadas por entity_id y sin token en logs.
            expect(result.options.map((o: any) => o.value)).toEqual([...result.options.map((o: any) => o.value)].sort())
            expect(JSON.stringify(logs)).not.toContain('tok-abc')
            const listCall = requests.find((r) => r.path === '/api/states')
            expect(listCall?.method).toBe('GET')
            expect(listCall?.auth).toBe('Bearer tok-abc')
        } finally {
            server.stop()
        }
    })

    test('entity-list sin credenciales o con 401 da error legible', async () => {
        const { server, baseUrl } = startFakeHA(() => new Response('Unauthorized', { status: 401 }))
        try {
            const { plugin } = makePlugin()
            const h = plugin.getActionHandlers().get('entity-list')!
            await expect(h({ baseUrl, token: 'mal' }, {})).rejects.toThrow(/401/)
            await expect(h({ baseUrl }, {})).rejects.toThrow(/token/i)
            await expect(h({ token: 'tok' }, {})).rejects.toThrow(/URL base/)
        } finally {
            server.stop()
        }
    })

    test('scene (alias) llama a scene/turn_on', async () => {
        const { server, requests, baseUrl } = startFakeHA(async (req) => {
            const url = new URL(req.url)
            if (url.pathname === '/api/states/scene.pelicula') {
                return Response.json({ entity_id: 'scene.pelicula', state: 'on' })
            }
            return Response.json([])
        })
        try {
            const { plugin } = makePlugin()
            const result = await plugin.getActionHandlers().get('scene')!(
                { baseUrl, token: 'tok', entityId: 'scene.pelicula' },
                {}
            )
            const serviceCall = requests.find((r) => r.path === '/api/services/scene/turn_on')
            expect(serviceCall).toBeDefined()
            expect(serviceCall!.method).toBe('POST')
            expect(serviceCall!.body).toMatchObject({ entity_id: 'scene.pelicula' })
            expect(result.success).toBe(true)
            expect(result.service).toBe('scene.turn_on')
        } finally {
            server.stop()
        }
    })

    test('401 produce un error legible de token inválido', async () => {
        const { server, baseUrl } = startFakeHA(() => {
            return new Response('Unauthorized', { status: 401 })
        })
        try {
            const { plugin } = makePlugin()
            const err = await plugin
                .getActionHandlers()
                .get('light')!({ baseUrl, token: 'bad-token', entityId: 'light.salon' }, {})
                .then(() => null)
                .catch((e: Error) => e)
            expect(err).not.toBeNull()
            expect(err.message).toMatch(/401/)
            expect(err.message.toLowerCase()).toMatch(/token/)
        } finally {
            server.stop()
        }
    })

    test('switch off llama a switch/turn_off y 404 da error legible', async () => {
        const { server, requests, baseUrl } = startFakeHA(() => {
            return new Response('Not found', { status: 404 })
        })
        try {
            const { plugin } = makePlugin()
            const err = await plugin
                .getActionHandlers()
                .get('switch')!({ baseUrl, token: 'tok', entityId: 'switch.inexistente', action: 'off' }, {})
                .then(() => null)
                .catch((e: Error) => e)
            expect(err).not.toBeNull()
            expect(err.message).toMatch(/404/)
            const serviceCall = requests.find((r) => r.path === '/api/services/switch/turn_off')
            expect(serviceCall).toBeDefined()
        } finally {
            server.stop()
        }
    })

    test('nunca loguea el token completo', async () => {
        const { server, baseUrl } = startFakeHA(async (req) => {
            const url = new URL(req.url)
            if (url.pathname.startsWith('/api/states/')) {
                return Response.json({ entity_id: 'light.salon', state: 'off' })
            }
            return Response.json([])
        })
        try {
            const secret = 'supersecreto-token-abcdef123456'
            const { plugin, logs } = makePlugin()
            await plugin.getActionHandlers().get('light')!(
                { baseUrl, token: secret, entityId: 'light.salon', action: 'on' },
                {}
            )
            const dumped = JSON.stringify(logs)
            expect(dumped).not.toContain(secret)
        } finally {
            server.stop()
        }
    })

    test('button press llama a button/press (los botones no tienen on/off)', async () => {
        const { server, requests, baseUrl } = startFakeHA(async (req) => {
            const url = new URL(req.url)
            if (url.pathname === '/api/states/button.timbre') {
                return Response.json({ entity_id: 'button.timbre', state: '2026-12-10T10:00:00+00:00' })
            }
            return Response.json([])
        })
        try {
            const { plugin } = makePlugin()
            const h = plugin.getActionHandlers().get('entity')!
            const creds = { baseUrl, token: 'tok' }
            const result = await h({ ...creds, entityId: 'button.timbre', action: 'press' }, {})
            expect(result.success).toBe(true)
            expect(result.service).toBe('button.press')
            expect(requests.find((r) => r.path === '/api/services/button/press')).toBeDefined()
            // on/off en un botón: error dirigido, no 400 de HA.
            await expect(h({ ...creds, entityId: 'button.timbre', action: 'on' }, {})).rejects.toThrow(/no vale|button|press/i)
            await expect(h({ ...creds, entityId: 'input_button.x', action: 'toggle' }, {})).rejects.toThrow(/press/i)
        } finally {
            server.stop()
        }
    })

    test('lock, media, vacuum y fan usan sus servicios propios', async () => {
        const { server, requests, baseUrl } = startFakeHA(async (req) => {
            const url = new URL(req.url)
            if (url.pathname.startsWith('/api/states/')) {
                return Response.json({ entity_id: url.pathname.split('/').pop(), state: 'on' })
            }
            return Response.json([])
        })
        try {
            const { plugin } = makePlugin()
            const h = plugin.getActionHandlers().get('entity')!
            const creds = { baseUrl, token: 'tok' }
            await h({ ...creds, entityId: 'lock.puerta', action: 'lock', code: '1234' }, {})
            await h({ ...creds, entityId: 'lock.puerta', action: 'unlock' }, {})
            await h({ ...creds, entityId: 'media_player.salon', action: 'media-play' }, {})
            await h({ ...creds, entityId: 'media_player.salon', action: 'media-volume', volume: 40 }, {})
            await h({ ...creds, entityId: 'vacuum.roomba', action: 'vacuum-home' }, {})
            await h({ ...creds, entityId: 'fan.techo', action: 'set-fan', percentage: 50 }, {})
            await h({ ...creds, entityId: 'input_number.nivel', action: 'set-value', value: 3 }, {})
            await h({ ...creds, entityId: 'input_select.modo', action: 'select-option', option: 'eco' }, {})
            await h({ ...creds, entityId: 'input_text.nota', action: 'set-text', textValue: 'hola' }, {})
            await h({ ...creds, entityId: 'timer.cocina', action: 'timer-start' }, {})
            await h({ ...creds, entityId: 'alarm_control_panel.casa', action: 'alarm-disarm', code: '1234' }, {})
            const paths = requests.map((r) => r.path)
            expect(paths).toContain('/api/services/lock/lock')
            expect(paths).toContain('/api/services/lock/unlock')
            expect(paths).toContain('/api/services/media_player/media_play')
            expect(paths).toContain('/api/services/media_player/volume_set')
            expect(paths).toContain('/api/services/vacuum/return_to_base')
            expect(paths).toContain('/api/services/fan/set_percentage')
            expect(paths).toContain('/api/services/input_number/set_value')
            expect(paths).toContain('/api/services/input_select/select_option')
            expect(paths).toContain('/api/services/input_text/set_value')
            expect(paths).toContain('/api/services/timer/start')
            expect(paths).toContain('/api/services/alarm_control_panel/alarm_disarm')
            const vol = requests.find((r) => r.path === '/api/services/media_player/volume_set')
            expect(vol!.body).toMatchObject({ volume_level: 0.4 })
            // Volumen fuera de rango: error antes de llamar a HA.
            await expect(h({ ...creds, entityId: 'media_player.salon', action: 'media-volume', volume: 500 }, {})).rejects.toThrow(/volumen/i)
        } finally {
            server.stop()
        }
    })

    test('parámetros fuera de ámbito se rechazan con error dirigido (no 400)', async () => {
        const { server, baseUrl } = startFakeHA(() => Response.json([]))
        try {
            const { plugin } = makePlugin()
            const h = plugin.getActionHandlers().get('entity')!
            const creds = { baseUrl, token: 'tok' }
            // Brillo en un botón: antes era un 400 críptico de HA.
            await expect(h({ ...creds, entityId: 'button.timbre', action: 'press', brightness: 200 }, {})).rejects.toThrow(/brillo/i)
            // Posición fuera de cover/set-position.
            await expect(h({ ...creds, entityId: 'light.salon', action: 'on', position: 50 }, {})).rejects.toThrow(/posición/i)
            // Tilt sin set-tilt.
            await expect(h({ ...creds, entityId: 'cover.salon', action: 'open', tilt: 10 }, {})).rejects.toThrow(/inclinación/i)
            // Color con formato inválido.
            await expect(h({ ...creds, entityId: 'light.salon', action: 'on', color: 'rojo' }, {})).rejects.toThrow(/hexadecimal/i)
        } finally {
            server.stop()
        }
    })

    test('cover set-tilt llama a set_cover_tilt_position', async () => {
        const { server, requests, baseUrl } = startFakeHA(async () => Response.json({ entity_id: 'cover.salon', state: 'open' }))
        try {
            const { plugin } = makePlugin()
            await plugin.getActionHandlers().get('entity')!(
                { baseUrl, token: 'tok', entityId: 'cover.salon', action: 'set-tilt', tilt: 30 },
                {}
            )
            const call = requests.find((r) => r.path === '/api/services/cover/set_cover_tilt_position')
            expect(call).toBeDefined()
            expect(call!.body).toMatchObject({ tilt_position: 30 })
        } finally {
            server.stop()
        }
    })

    test('luz con color+brillo+temperatura envía rgb_color y kelvin', async () => {
        const { server, requests, baseUrl } = startFakeHA(async (req) => {
            const url = new URL(req.url)
            if (url.pathname === '/api/states/light.salon') {
                return Response.json({ entity_id: 'light.salon', state: 'on' })
            }
            return Response.json([])
        })
        try {
            const { plugin } = makePlugin()
            await plugin.getActionHandlers().get('entity')!(
                { baseUrl, token: 'tok', entityId: 'light.salon', action: 'on', brightness: 128, color: '#ff8800', colorTemp: 3000 },
                {}
            )
            const call = requests.find((r) => r.path === '/api/services/light/turn_on')
            expect(call).toBeDefined()
            expect(call!.body).toMatchObject({ brightness: 128, rgb_color: [255, 136, 0], color_temp_kelvin: 3000 })
        } finally {
            server.stop()
        }
    })

    test('event: POST /api/events/<event> con Bearer y data JSON (objeto y string)', async () => {
        const { server, requests, baseUrl } = startFakeHA(async () => Response.json({ event: 'bundeck_notify' }))
        try {
            const { plugin } = makePlugin()
            const h = plugin.getActionHandlers()
            const res = await h.get('event')!({ baseUrl, token: 'tok', event: 'bundeck_notify', data: '{"mensaje":"hola"}' }, {})
            expect(res).toMatchObject({ success: true, event: 'bundeck_notify' })
            expect(requests[0]).toMatchObject({ method: 'POST', path: '/api/events/bundeck_notify', auth: 'Bearer tok' })
            expect(requests[0].body).toEqual({ mensaje: 'hola' })
            await h.get('event')!({ baseUrl, token: 'tok', event: 'otro', data: { n: 1 } }, {})
            expect(requests[1].body).toEqual({ n: 1 })
            await h.get('event')!({ baseUrl, token: 'tok', event: 'vacio' }, {})
            expect(requests[2].body).toEqual({})
        } finally {
            server.stop()
        }
    })

    test('event: data JSON inválida y sin token dan error legible sin tocar HA', async () => {
        const { plugin } = makePlugin()
        const h = plugin.getActionHandlers()
        await expect(h.get('event')!({ baseUrl: 'http://127.0.0.1:9', token: 'tok', event: 'x', data: 'no-json' }, {})).rejects.toThrow(/Datos de evento no válidos/)
        await expect(h.get('event')!({ event: 'x' }, {})).rejects.toThrow(/obligatoria/)
        await expect(h.get('notify')!({ target: 'persistent_notification', message: 'hola' }, {})).rejects.toThrow(/obligatoria/)
        await expect(h.get('notify')!({ baseUrl: 'http://127.0.0.1:8123', token: 'tok', target: 'persistent_notification' }, {})).rejects.toThrow(/mensaje.*obligatorio/)
    })

    test('notify: POST /api/services/notify/<target> con title/message y Bearer', async () => {
        const { server, requests, baseUrl } = startFakeHA(async (req) => {
            const url = new URL(req.url)
            if (url.pathname !== '/api/services/notify/persistent_notification') {
                return Response.json({ message: 'not found' }, { status: 404 })
            }
            return Response.json([])
        })
        try {
            const { plugin } = makePlugin()
            const res = await plugin.getActionHandlers().get('notify')!(
                { baseUrl, token: 'tok', target: 'persistent_notification', title: 'Aviso', message: 'Hola' }, {})
            expect(res).toMatchObject({ success: true, target: 'persistent_notification' })
            expect(requests[0]).toMatchObject({ method: 'POST', path: '/api/services/notify/persistent_notification', auth: 'Bearer tok' })
            expect(requests[0].body).toEqual({ message: 'Hola', title: 'Aviso' })
            await expect(plugin.getActionHandlers().get('notify')!(
                { baseUrl, token: 'tok', target: 'no_existe', message: 'x' }, {})).rejects.toThrow(/no encontrado.*no_existe/)
        } finally {
            server.stop()
        }
    })
})
