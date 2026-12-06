/**
 * tapo.test.ts — Plugin nativo Tapo (control local LAN, como `tplink` de HA).
 * Sin red real: el transporte `tp-link-tapo-connect` se inyecta simulado
 * vía `TapoDeps` (cloudLogin/loginByIp/loginDevice falsos).
 */
import { describe, it, expect } from 'bun:test'
import { validateManifest } from '../plugin-system/validator'
import { TapoPlugin, looksLikeHost, tapoTempToKelvin } from '../plugins/tapo.plugin'

function ctxWithSettings(initial: Record<string, string> = {}) {
    const store = new Map(Object.entries(initial))
    const logs: Array<{ level: string; message: string }> = []
    const ctx: any = {
        log: (level: string, message: string) => { logs.push({ level, message }) },
        getSetting: (k: string) => store.get(k) ?? null,
        setSetting: (k: string, v: string) => { store.set(k, v) },
        deleteSetting: (k: string) => { store.delete(k) },
    }
    return { ctx, store, logs }
}

/** Handle falso que registra llamadas y simula una bombilla encendida al 50%. */
function fakeDevice(overrides: Record<string, any> = {}) {
    const calls: Array<{ fn: string; args: any[] }> = []
    let on = overrides.device_on ?? true
    const device: any = {
        turnOn: async (id?: string) => { calls.push({ fn: 'turnOn', args: [id] }); on = true },
        turnOff: async (id?: string) => { calls.push({ fn: 'turnOff', args: [id] }); on = false },
        setBrightness: async (n: number) => { calls.push({ fn: 'setBrightness', args: [n] }) },
        setColour: async (c: string) => { calls.push({ fn: 'setColour', args: [c] }) },
        setHSL: async (h: number, s: number, l: number) => { calls.push({ fn: 'setHSL', args: [h, s, l] }) },
        getDeviceInfo: async () => {
            calls.push({ fn: 'getDeviceInfo', args: [] })
            return { device_on: on, brightness: 50, nickname: 'Salón' }
        },
        getChildDevicesInfo: async () => {
            calls.push({ fn: 'getChildDevicesInfo', args: [] })
            return overrides.children ?? [{ device_id: 'kid1', device_on: false }]
        },
    }
    return { device, calls, isOn: () => on }
}

const CREDS = { email: 'u@example.com', password: 'Secreto123' }

function pluginWithDevice(fake: { device: any; calls: any[] }, settings: Record<string, string> = CREDS) {
    const { ctx } = ctxWithSettings(settings)
    const plugin = new TapoPlugin(ctx, {
        loginByIp: async () => fake.device,
        loginDevice: async () => fake.device,
        cloudLogin: async () => ({ listDevices: async () => [], listDevicesByType: async () => [] }),
    })
    return plugin.getActionHandlers()
}

describe('tapo: manifiesto y contrato', () => {
    it('manifiesto válido con device + device-list y credenciales requeridas', () => {
        const m = new TapoPlugin({ log: () => {} } as any).getManifest()
        expect(m.id).toBe('tapo')
        expect(validateManifest(m).errors).toEqual([])
        expect(m.actions.map((a: any) => a.id).sort()).toEqual(['device', 'device-list'])
        expect(m.settingsSchema.required).toEqual(['email', 'password'])
        expect(m.permissions).toEqual(expect.arrayContaining(['http', 'network']))
        const device = m.actions.find((a: any) => a.id === 'device')
        expect(device.surface).toBe('control')
        expect(device.component).toBe('smart-home')
        expect(device.dynamic).toBe(true)
        expect(device.optionsFrom).toMatchObject({ field: 'deviceIp', sourceAction: 'device-list' })
        expect(device.variables).toEqual([
            expect.objectContaining({ name: 'tapoOn', type: 'bool' }),
        ])
        expect(device.states.map((s: any) => s.value)).toEqual(['on', 'off'])
    })
})

describe('tapo: helpers puros', () => {
    it('looksLikeHost distingue IP/hostname de IDs de nube', () => {
        expect(looksLikeHost('192.168.1.50')).toBe(true)
        expect(looksLikeHost('tapo.local')).toBe(true)
        expect(looksLikeHost('abc123DEVICEID')).toBe(false)
        expect(looksLikeHost('')).toBe(false)
    })
    it('tapoTempToKelvin mapea 0-1000 a 2500K-6500K', () => {
        expect(tapoTempToKelvin(0)).toBe(2500)
        expect(tapoTempToKelvin(1000)).toBe(6500)
        expect(tapoTempToKelvin(500)).toBe(4500)
    })
})

describe('tapo: dispositivo por IP', () => {
    it('on/off llaman al transporte y devuelven estado real', async () => {
        const fake = fakeDevice({ device_on: false })
        const h = pluginWithDevice(fake)
        const on = await h.get('device')!({ deviceIp: '192.168.1.50', action: 'on', ...CREDS }, {})
        expect(on).toMatchObject({ success: true, state: 'on' })
        expect(fake.calls[0]).toMatchObject({ fn: 'turnOn' })
        const off = await h.get('device')!({ deviceIp: '192.168.1.50', action: 'off', ...CREDS }, {})
        expect(off).toMatchObject({ success: true, state: 'off' })
    })

    it('toggle invierte el estado leído', async () => {
        const fake = fakeDevice({ device_on: true })
        const h = pluginWithDevice(fake)
        const t = await h.get('device')!({ deviceIp: '192.168.1.50', action: 'toggle', ...CREDS }, {})
        expect(t).toMatchObject({ success: true, state: 'off' })
        expect(fake.calls.map((c) => c.fn)).toEqual(['getDeviceInfo', 'turnOff'])
    })

    it('read devuelve on real sin actuar', async () => {
        const fake = fakeDevice({ device_on: true })
        const h = pluginWithDevice(fake)
        const r = await h.get('device')!({ deviceIp: '192.168.1.50', action: 'read', ...CREDS }, {})
        expect(r).toMatchObject({ success: true, state: 'on', on: true })
        expect(fake.calls.map((c) => c.fn)).toEqual(['getDeviceInfo'])
    })

    it('brightness 80 enciende y fija 80; 0 apaga', async () => {
        const fake = fakeDevice({ device_on: false })
        const h = pluginWithDevice(fake)
        const b = await h.get('device')!({ deviceIp: '192.168.1.50', action: 'brightness', brightness: 80, ...CREDS }, {})
        expect(b).toMatchObject({ success: true, state: 'on', brightness: 80 })
        expect(fake.calls.map((c) => c.fn)).toEqual(['turnOn', 'setBrightness'])
        expect(fake.calls[1].args).toEqual([80])
        fake.calls.length = 0
        const z = await h.get('device')!({ deviceIp: '192.168.1.50', action: 'brightness', brightness: 0, ...CREDS }, {})
        expect(z).toMatchObject({ success: true, state: 'off', brightness: 0 })
        expect(fake.calls.map((c) => c.fn)).toEqual(['turnOff'])
    })

    it('colorHex usa setColour; H/S/V usa setHSL con escala /10', async () => {
        const fake = fakeDevice()
        const h = pluginWithDevice(fake)
        const c = await h.get('device')!({ deviceIp: '192.168.1.50', action: 'color', colorHex: '#ff8800', ...CREDS }, {})
        expect(c).toMatchObject({ success: true, state: 'on', colorHex: '#ff8800' })
        expect(fake.calls.map((c) => c.fn)).toEqual(['turnOn', 'setColour'])
        fake.calls.length = 0
        const hsv = await h.get('device')!({ deviceIp: '192.168.1.50', action: 'color', colorH: 210, colorS: 500, colorV: 1000, ...CREDS }, {})
        expect(hsv).toMatchObject({ success: true, h: 210, s: 500, v: 1000 })
        expect(fake.calls[1]).toMatchObject({ fn: 'setHSL', args: [210, 50, 100] })
    })

    it('temperature mapea a Kelvin; white combina brillo + Kelvin', async () => {
        const fake = fakeDevice()
        const h = pluginWithDevice(fake)
        const t = await h.get('device')!({ deviceIp: '192.168.1.50', action: 'temperature', temperature: 500, ...CREDS }, {})
        expect(t).toMatchObject({ success: true, state: 'on', temperature: 500, kelvin: 4500 })
        expect(fake.calls[1]).toMatchObject({ fn: 'setColour', args: ['4500k'] })
        fake.calls.length = 0
        const w = await h.get('device')!({ deviceIp: '192.168.1.50', action: 'white', brightness: 70, temperature: 0, ...CREDS }, {})
        expect(w).toMatchObject({ success: true, state: 'on', brightness: 70, temperature: 0, kelvin: 2500 })
        expect(fake.calls.map((c) => c.fn)).toEqual(['turnOn', 'setBrightness', 'setColour'])
    })

    it('childId viaja como device_id en on/off/toggle/read de hijos', async () => {
        const fake = fakeDevice()
        const h = pluginWithDevice(fake)
        const on = await h.get('device')!({ deviceIp: '192.168.1.50', action: 'on', childId: 'kid1', ...CREDS }, {})
        expect(on).toMatchObject({ success: true, state: 'on', childId: 'kid1' })
        expect(fake.calls[0]).toMatchObject({ fn: 'turnOn', args: ['kid1'] })
        const r = await h.get('device')!({ deviceIp: '192.168.1.50', action: 'read', childId: 'kid1', ...CREDS }, {})
        expect(r).toMatchObject({ success: true, state: 'off', on: false })
    })

    it('childId con brillo/color/temperatura se rechaza', async () => {
        const fake = fakeDevice()
        const h = pluginWithDevice(fake)
        await expect(
            h.get('device')!({ deviceIp: '192.168.1.50', action: 'brightness', brightness: 50, childId: 'kid1', ...CREDS }, {}),
        ).rejects.toThrow(/solo vale/i)
        expect(fake.calls).toEqual([])
    })
})

describe('tapo: validación y errores legibles', () => {
    it('sin credenciales pide email/password de los ajustes', async () => {
        const fake = fakeDevice()
        const { ctx } = ctxWithSettings({})
        const h = new TapoPlugin(ctx, { loginByIp: async () => fake.device }).getActionHandlers()
        await expect(h.get('device')!({ deviceIp: '192.168.1.50', action: 'on' }, {})).rejects.toThrow(/email/i)
        expect(fake.calls).toEqual([])
    })

    it('sin deviceIp no toca la red', async () => {
        const fake = fakeDevice()
        const h = pluginWithDevice(fake)
        await expect(h.get('device')!({ action: 'on', ...CREDS }, {})).rejects.toThrow(/deviceIp/i)
        expect(fake.calls).toEqual([])
    })

    it('brillo/color/temperatura inválidos se rechazan antes de actuar', async () => {
        const fake = fakeDevice()
        const h = pluginWithDevice(fake)
        await expect(h.get('device')!({ deviceIp: '1.2.3.4', action: 'brightness', brightness: 150, ...CREDS }, {})).rejects.toThrow(/Brillo no válido/)
        await expect(h.get('device')!({ deviceIp: '1.2.3.4', action: 'color', colorHex: 'rojo', ...CREDS }, {})).rejects.toThrow(/Color no válido/)
        await expect(h.get('device')!({ deviceIp: '1.2.3.4', action: 'color', ...CREDS }, {})).rejects.toThrow(/Tono no válido/)
        await expect(h.get('device')!({ deviceIp: '1.2.3.4', action: 'temperature', temperature: 9999, ...CREDS }, {})).rejects.toThrow(/Temperatura no válida/)
        expect(fake.calls).toEqual([])
    })

    it('credenciales malas explican Third-Party Compatibility', async () => {
        const { ctx } = ctxWithSettings(CREDS)
        const h = new TapoPlugin(ctx, {
            loginByIp: async () => { throw new Error('Invalid credentials (authentication failed)') },
        }).getActionHandlers()
        await expect(
            h.get('device')!({ deviceIp: '192.168.1.50', action: 'on' }, {}),
        ).rejects.toThrow(/Third-Party Compatibility/)
    })

    it('dispositivo inalcanzable explica red local e IP fija', async () => {
        const { ctx } = ctxWithSettings(CREDS)
        const h = new TapoPlugin(ctx, {
            loginByIp: async () => { throw new Error('fetch failed: ENOTFOUND 192.168.1.50') },
        }).getActionHandlers()
        await expect(
            h.get('device')!({ deviceIp: '192.168.1.50', action: 'on' }, {}),
        ).rejects.toThrow(/misma red local/)
    })
})

describe('tapo: diagnóstico KLAP (firmware nuevo)', () => {
    const KLAP_1003 = 'Device supports KLAP protocol - Legacy login not supported'
    function pluginWithLogin(loginByIp: (e: string, p: string, ip: string) => Promise<any>) {
        const { ctx } = ctxWithSettings(CREDS)
        return new TapoPlugin(ctx, { loginByIp: loginByIp as any }).getActionHandlers()
    }
    async function loginError(h: Map<string, any>): Promise<string> {
        const err = await h.get('device')!({ deviceIp: '192.168.1.50', action: 'on' }, {}).catch((e: unknown) => e)
        return err instanceof Error ? err.message : String(err)
    }

    it('1003 con KLAP "email or password incorrect" distingue auth de red', async () => {
        const h = pluginWithLogin(async () => {
            console.warn('Failed to login due to Error: email or password incorrect\nFalling back to legacy login method')
            throw new Error(KLAP_1003)
        })
        const msg = await loginError(h)
        expect(msg).toMatch(/Tapo exige KLAP/)
        expect(msg).toMatch(/rechazó el email\/contraseña/)
        expect(msg).toMatch(/Third-Party Compatibility/)
        expect(msg).toMatch(/TPAP/)
    })

    it('1003 con handshake caído apunta a IP/red', async () => {
        const h = pluginWithLogin(async () => {
            console.warn('Failed to login due to Error: handshake1 failed: Error: connect ETIMEDOUT\nFalling back to legacy login method')
            throw new Error(KLAP_1003)
        })
        const msg = await loginError(h)
        expect(msg).toMatch(/Tapo exige KLAP/)
        expect(msg).toMatch(/misma red/)
        expect(msg).toMatch(/Third-Party Compatibility/)
    })

    it('1003 sin detalle KLAP sigue siendo accionable y restaura console.warn', async () => {
        const before = console.warn
        const h = pluginWithLogin(async () => { throw new Error(KLAP_1003) })
        const msg = await loginError(h)
        expect(msg).toMatch(/Tapo exige KLAP/)
        expect(msg).toMatch(/legacy está desactivado/)
        expect(msg).toMatch(/Third-Party Compatibility/)
        expect(msg).toMatch(/TPAP/)
        expect(console.warn).toBe(before)
    })
})

describe('tapo: device-list y resolución por ID', () => {
    const CLOUD_DEVICES = [
        { deviceId: 'id-bulb', alias: 'Salón', deviceModel: 'L530E', deviceType: 'SMART.TAPOBULB', ip: '192.168.1.51' },
        { deviceId: 'id-plug', deviceName: 'Enchufe', deviceModel: 'P100', deviceType: 'SMART.TAPOPLUG' },
    ]

    it('lista con IP conocida y fallback por tipo si listDevices falla', async () => {
        const { ctx } = ctxWithSettings(CREDS)
        const h = new TapoPlugin(ctx, {
            cloudLogin: async () => ({
                listDevices: async () => { throw new Error('not supported here') },
                listDevicesByType: async (t: string) => (t === 'SMART.TAPOBULB' ? [CLOUD_DEVICES[0]] : []),
            }),
        }).getActionHandlers()
        const list = await h.get('device-list')!({}, {})
        expect(list).toMatchObject({ success: true, count: 1 })
        expect(list.options[0]).toMatchObject({ value: '192.168.1.51', deviceId: 'id-bulb', ip: '192.168.1.51' })
        expect(list.options[0].label).toMatch(/Salón/)
    })

    it('sin IP usa el ID como value y device resuelve vía cloud', async () => {
        const fake = fakeDevice()
        const { ctx } = ctxWithSettings(CREDS)
        let logged: any = null
        const h = new TapoPlugin(ctx, {
            cloudLogin: async () => ({ listDevices: async () => CLOUD_DEVICES, listDevicesByType: async () => [] }),
            loginDevice: async (_e: string, _p: string, d: any) => { logged = d; return fake.device },
            loginByIp: async () => { throw new Error('no debería usarse por ID') },
        }).getActionHandlers()
        const list = await h.get('device-list')!({}, {})
        const plug = list.options.find((o: any) => o.deviceId === 'id-plug')
        expect(plug.value).toBe('id-plug')
        const r = await h.get('device')!({ deviceIp: 'id-plug', action: 'read' }, {})
        expect(r).toMatchObject({ success: true, state: 'on' })
        expect(logged?.deviceId).toBe('id-plug')
    })

    it('ID desconocido en la cuenta da error sin intentar login', async () => {
        const { ctx } = ctxWithSettings(CREDS)
        let logins = 0
        const h = new TapoPlugin(ctx, {
            cloudLogin: async () => ({ listDevices: async () => CLOUD_DEVICES, listDevicesByType: async () => [] }),
            loginDevice: async () => { logins++; throw new Error('unreachable') },
        }).getActionHandlers()
        await expect(h.get('device')!({ deviceIp: 'id-fantasma', action: 'on' }, {})).rejects.toThrow(/no encontrado en tu cuenta/)
        expect(logins).toBe(0)
    })
})
