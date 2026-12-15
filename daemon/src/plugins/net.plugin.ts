/**
 * Native Net Plugin
 * WiFi, Bluetooth y VPN de un toque, Wake-on-LAN y ping con estado para la tecla.
 * Windows (netsh/rasdial), Linux (nmcli/rfkill) y macOS (networksetup/scutil/blueutil).
 * Degrada con errores amigables en español si la herramienta no existe.
 */

import { runCommand, isCommandNotFound, missingToolError } from './sysrun'
import { parseNetshInterfaceEnabled } from './net-radio-provider'
import { CONTRACT_API_VERSION, CONTRACT_ENGINE } from './contract'

export interface PluginContext {
    log: (level: string, message: string, meta?: any) => void
    getSetting?: (key: string) => string | null
    setSetting?: (key: string, value: string) => void
    deleteSetting?: (key: string) => void
}

export interface ActionHandler {
    (params: any, context: any): Promise<any>
}

type ToggleState = 'on' | 'off' | 'toggle' | 'status'
type VpnState = 'connect' | 'disconnect' | 'toggle' | 'status'

const TOGGLE_STATES: ToggleState[] = ['on', 'off', 'toggle', 'status']
const VPN_STATES: VpnState[] = ['connect', 'disconnect', 'toggle', 'status']

const NMCLI_HINT = 'Instala NetworkManager (ej. "sudo apt install network-manager") y usa conexiones gestionadas por nmcli.'
const RFKILL_HINT = 'Instala rfkill (ej. "sudo apt install rfkill").'
const BLUEUTIL_HINT = 'Instala blueutil con Homebrew ("brew install blueutil") para controlar el Bluetooth por comandos.'

export class NetPlugin {
    private context: PluginContext

    constructor(context: PluginContext) {
        this.context = context
    }

    /** Punto de inyección para tests (por defecto runCommand real). */
    protected async run(cmd: string[], opts?: { timeoutMs?: number }): Promise<{ stdout: string; stderr: string; exitCode: number }> {
        return runCommand(cmd, { timeoutMs: opts?.timeoutMs ?? 15000, ...opts })
    }

    /** Punto de inyección para tests (envío UDP real del magic packet). */
    protected async sendPacket(data: Uint8Array, port: number, host: string): Promise<void> {
        const dgram = await import('node:dgram')
        const socket = dgram.createSocket('udp4')
        try {
            await new Promise<void>((resolve, reject) => {
                socket.send(Buffer.from(data), port, host, (err) => (err ? reject(err) : resolve()))
            })
        } finally {
            try { socket.close() } catch { /* ya cerrado */ }
        }
    }

    public getManifest() {
        const toggleOptions = (labels?: { on?: string; off?: string }) => [
            { value: 'on', label: labels?.on ?? 'Activar', i18n: { es: { label: labels?.on ?? 'Activar' }, en: { label: 'Enable' } } },
            { value: 'off', label: labels?.off ?? 'Desactivar', i18n: { es: { label: labels?.off ?? 'Desactivar' }, en: { label: 'Disable' } } },
            { value: 'toggle', label: 'Alternar', i18n: { es: { label: 'Alternar' }, en: { label: 'Toggle' } } },
            { value: 'status', label: 'Consultar estado', i18n: { es: { label: 'Consultar estado' }, en: { label: 'Check status' } } },
        ]
        return {
            id: 'net',
            name: 'Red y conectividad',
            version: '1.0.0',
            description: 'WiFi, Bluetooth y VPN de un toque, Wake-on-LAN y vigilancia por ping',
            i18n: { es: { name: 'Red y conectividad', description: 'WiFi, Bluetooth y VPN de un toque, Wake-on-LAN y vigilancia por ping', instructions: 'Conectividad del equipo.\n\n· Windows: netsh (WiFi), servicio Bluetooth (bthserv) y rasdial (VPN).\n· Linux: nmcli (WiFi/VPN) y rfkill (Bluetooth).\n· macOS: networksetup (WiFi), scutil (VPN) y blueutil (Bluetooth, instalar aparte).\n"Despertar (WoL)" envía el magic packet por UDP; "Vigilar (ping)" devuelve si el equipo responde para reflejarlo en la tecla.' }, en: { name: 'Network & connectivity', description: 'One-tap WiFi, Bluetooth and VPN, Wake-on-LAN and ping watch', instructions: 'Computer connectivity.\n\n· Windows: netsh (WiFi), Bluetooth service (bthserv) and rasdial (VPN).\n· Linux: nmcli (WiFi/VPN) and rfkill (Bluetooth).\n· macOS: networksetup (WiFi), scutil (VPN) and blueutil (Bluetooth, install separately).\n"Wake (WoL)" sends the magic packet over UDP; "Watch (ping)" reports whether the host answers so the key can reflect it.' } },
            author: 'BunDeck',
            apiVersion: CONTRACT_API_VERSION,
            engine: CONTRACT_ENGINE,
            category: 'system',
            permissions: ['system', 'network'],
            instructions:
                'Conectividad del equipo.\n\n' +
                '· Windows: netsh (WiFi), servicio Bluetooth (bthserv) y rasdial (VPN).\n' +
                '· Linux: nmcli (WiFi/VPN) y rfkill (Bluetooth).\n' +
                '· macOS: networksetup (WiFi), scutil (VPN) y blueutil (Bluetooth, instalar aparte).\n' +
                '"Despertar (WoL)" envía el magic packet por UDP; "Vigilar (ping)" devuelve si el equipo responde para reflejarlo en la tecla.',
            actions: [
                {
                    id: 'wifi',
                    name: 'WiFi',
                    description: 'Activa, desactiva o consulta el WiFi',
                    i18n: { es: { name: 'WiFi', description: 'Activa, desactiva o consulta el WiFi' }, en: { name: 'WiFi', description: 'Enable, disable or check WiFi' } },
                    icon: 'Wifi',
                    variables: [{ name: 'netWifiOn', type: 'bool', label: 'WiFi activado', i18n: { es: { label: 'WiFi activado' }, en: { label: 'WiFi enabled' } } }],
                    schema: {
                        type: 'object',
                        properties: {
                            state: {
                                type: 'string',
                                title: 'Estado',
                                enum: TOGGLE_STATES,
                                default: 'toggle',
                                ui: { component: 'select', options: toggleOptions() }
                            ,
                                i18n: { es: { 'title': 'Estado', 'options': { 'on': 'Activar', 'off': 'Desactivar', 'toggle': 'Alternar', 'status': 'Consultar estado' } }, en: { 'title': 'State', 'options': { 'on': 'Enable', 'off': 'Disable', 'toggle': 'Toggle', 'status': 'Check status' } } },},
                            interface: {
                                type: 'string',
                                title: 'Interfaz (Windows)',
                                description: 'Nombre de la interfaz en netsh (por defecto "Wi-Fi"). En Linux/macOS se ignora.',
                                ui: { component: 'input', type: 'text', placeholder: 'Wi-Fi' }
                            ,
                                i18n: { es: { 'title': 'Interfaz (Windows)', 'description': 'Nombre de la interfaz en netsh (por defecto "Wi-Fi"). En Linux/macOS se ignora.', 'placeholder': 'Wi-Fi' }, en: { 'title': 'Interface (Windows)', 'description': 'Interface name for netsh ("Wi-Fi" by default). Ignored on Linux/macOS.', 'placeholder': 'Wi-Fi' } },},
                        }
                    }
                },
                {
                    id: 'bluetooth',
                    name: 'Bluetooth',
                    description: 'Activa, desactiva o consulta el Bluetooth',
                    i18n: { es: { name: 'Bluetooth', description: 'Activa, desactiva o consulta el Bluetooth' }, en: { name: 'Bluetooth', description: 'Enable, disable or check Bluetooth' } },
                    icon: 'Bluetooth',
                    variables: [{ name: 'netBluetoothOn', type: 'bool', label: 'Bluetooth activado', i18n: { es: { label: 'Bluetooth activado' }, en: { label: 'Bluetooth enabled' } } }],
                    schema: {
                        type: 'object',
                        properties: {
                            state: {
                                type: 'string',
                                title: 'Estado',
                                enum: TOGGLE_STATES,
                                default: 'toggle',
                                ui: { component: 'select', options: toggleOptions() }
                            ,
                                i18n: { es: { 'title': 'Estado', 'options': { 'on': 'Activar', 'off': 'Desactivar', 'toggle': 'Alternar', 'status': 'Consultar estado' } }, en: { 'title': 'State', 'options': { 'on': 'Enable', 'off': 'Disable', 'toggle': 'Toggle', 'status': 'Check status' } } },},
                        }
                    }
                },
                {
                    id: 'vpn',
                    name: 'VPN',
                    description: 'Conecta, desconecta o consulta una VPN por su nombre',
                    i18n: { es: { name: 'VPN', description: 'Conecta, desconecta o consulta una VPN por su nombre' }, en: { name: 'VPN', description: 'Connect, disconnect or check a VPN by name' } },
                    icon: 'ShieldCheck',
                    variables: [{ name: 'netVpnOn', type: 'bool', label: 'VPN conectada', i18n: { es: { label: 'VPN conectada' }, en: { label: 'VPN connected' } } }],
                    schema: {
                        type: 'object',
                        properties: {
                            name: {
                                type: 'string',
                                title: 'Nombre',
                                description: 'Nombre de la conexión (perfil de rasdial, nmcli o scutil)',
                                ui: { component: 'input', type: 'text', placeholder: 'Mi VPN' }
                            ,
                                i18n: { es: { 'title': 'Nombre', 'description': 'Nombre de la conexión (perfil de rasdial, nmcli o scutil)', 'placeholder': 'Mi VPN' }, en: { 'title': 'Name', 'description': 'Connection name (rasdial, nmcli or scutil profile)', 'placeholder': 'My VPN' } },},
                            state: {
                                type: 'string',
                                title: 'Estado',
                                enum: VPN_STATES,
                                default: 'toggle',
                                ui: {
                                    component: 'select',
                                    options: [
                                        { value: 'connect', label: 'Conectar', i18n: { es: { label: 'Conectar' }, en: { label: 'Connect' } } },
                                        { value: 'disconnect', label: 'Desconectar', i18n: { es: { label: 'Desconectar' }, en: { label: 'Disconnect' } } },
                                        { value: 'toggle', label: 'Alternar', i18n: { es: { label: 'Alternar' }, en: { label: 'Toggle' } } },
                                        { value: 'status', label: 'Consultar estado', i18n: { es: { label: 'Consultar estado' }, en: { label: 'Check status' } } },
                                    ]
                                }
                            ,
                                i18n: { es: { 'title': 'Estado', 'options': { 'connect': 'Conectar', 'disconnect': 'Desconectar', 'toggle': 'Alternar', 'status': 'Consultar estado' } }, en: { 'title': 'State', 'options': { 'connect': 'Connect', 'disconnect': 'Disconnect', 'toggle': 'Toggle', 'status': 'Check status' } } },},
                        },
                        required: ['name']
                    }
                },
                {
                    id: 'wake',
                    name: 'Despertar (WoL)',
                    description: 'Enciende un equipo enviando el magic packet Wake-on-LAN',
                    i18n: { es: { name: 'Despertar (WoL)', description: 'Enciende un equipo enviando el magic packet Wake-on-LAN' }, en: { name: 'Wake (WoL)', description: 'Power on a computer by sending the Wake-on-LAN magic packet' } },
                    icon: 'Power',
                    schema: {
                        type: 'object',
                        properties: {
                            mac: {
                                type: 'string',
                                title: 'MAC destino',
                                description: 'Dirección MAC del equipo (AA:BB:CC:DD:EE:FF, con guiones o sin separadores)',
                                ui: { component: 'input', type: 'text', placeholder: 'AA:BB:CC:DD:EE:FF' }
                            ,
                                i18n: { es: { 'title': 'MAC destino', 'description': 'Dirección MAC del equipo (AA:BB:CC:DD:EE:FF, con guiones o sin separadores)', 'placeholder': 'AA:BB:CC:DD:EE:FF' }, en: { 'title': 'Target MAC', 'description': 'Computer MAC address (AA:BB:CC:DD:EE:FF, dashes or no separators)', 'placeholder': 'AA:BB:CC:DD:EE:FF' } },},
                            broadcast: {
                                type: 'string',
                                title: 'Difusión',
                                description: 'IP de broadcast de la red local',
                                default: '255.255.255.255',
                                ui: { component: 'input', type: 'text', placeholder: '255.255.255.255' }
                            ,
                                i18n: { es: { 'title': 'Difusión', 'description': 'IP de broadcast de la red local', 'placeholder': '255.255.255.255' }, en: { 'title': 'Broadcast', 'description': 'Broadcast IP of the local network', 'placeholder': '255.255.255.255' } },},
                            port: {
                                type: 'number',
                                title: 'Puerto',
                                description: 'Puerto UDP destino (7 o 9 lo habitual)',
                                minimum: 1,
                                maximum: 65535,
                                default: 9,
                                ui: { component: 'input', type: 'number', placeholder: '9' }
                            ,
                                i18n: { es: { 'title': 'Puerto', 'description': 'Puerto UDP destino (7 o 9 lo habitual)', 'placeholder': '9' }, en: { 'title': 'Port', 'description': 'Destination UDP port (7 or 9 are usual)', 'placeholder': '9' } },},
                        },
                        required: ['mac']
                    }
                },
                {
                    id: 'ping',
                    name: 'Vigilar (ping)',
                    description: 'Comprueba si un equipo responde y devuelve su latencia',
                    i18n: { es: { name: 'Vigilar (ping)', description: 'Comprueba si un equipo responde y devuelve su latencia' }, en: { name: 'Watch (ping)', description: 'Check whether a host answers and return its latency' } },
                    icon: 'Activity',
                    surface: 'control',
                    component: 'status-cards',
                    variables: [{ name: 'netHostReachable', type: 'bool', label: 'Equipo alcanzable', i18n: { es: { label: 'Equipo alcanzable' }, en: { label: 'Host reachable' } } }],
                    schema: {
                        type: 'object',
                        properties: {
                            host: {
                                type: 'string',
                                title: 'Equipo',
                                description: 'IP o nombre a vigilar (ej. 192.168.1.50)',
                                ui: { component: 'input', type: 'text', placeholder: '192.168.1.50' }
                            ,
                                i18n: { es: { 'title': 'Equipo', 'description': 'IP o nombre a vigilar (ej. 192.168.1.50)', 'placeholder': '192.168.1.50' }, en: { 'title': 'Host', 'description': 'IP or name to watch (e.g. 192.168.1.50)', 'placeholder': '192.168.1.50' } },},
                            timeoutMs: {
                                type: 'number',
                                title: 'Espera (ms)',
                                description: 'Tiempo máximo de espera de respuesta',
                                minimum: 500,
                                maximum: 10000,
                                default: 2000,
                                ui: { component: 'input', type: 'number', placeholder: '2000' }
                            ,
                                i18n: { es: { 'title': 'Espera (ms)', 'description': 'Tiempo máximo de espera de respuesta', 'placeholder': '2000' }, en: { 'title': 'Wait (ms)', 'description': 'Maximum time to wait for an answer', 'placeholder': '2000' } },},
                            carouselMs: {
                                type: 'number',
                                title: 'Rotación (ms)',
                                description: 'Cada cuántos ms rota el carrusel en teclas pequeñas (0 = desactivado; vacío = 4000)',
                                minimum: 0,
                                default: 4000,
                                ui: { component: 'input', type: 'number', placeholder: '4000' }
                            ,
                                i18n: { es: { 'title': 'Rotación (ms)', 'description': 'Cada cuántos ms rota el carrusel en teclas pequeñas (0 = desactivado; vacío = 4000)', 'placeholder': '4000' }, en: { 'title': 'Rotation (ms)', 'description': 'Carousel rotation period in ms on small keys (0 = disabled; empty = 4000)', 'placeholder': '4000' } },},
                        },
                        required: ['host']
                    }
                }
            ]
        }
    }

    public getActionHandlers(): Map<string, ActionHandler> {
        const handlers = new Map<string, ActionHandler>()
        handlers.set('wifi', this.executeWifi.bind(this))
        handlers.set('bluetooth', this.executeBluetooth.bind(this))
        handlers.set('vpn', this.executeVpn.bind(this))
        handlers.set('wake', this.executeWake.bind(this))
        handlers.set('ping', this.executePing.bind(this))
        return handlers
    }

    private needState(state: unknown, valid: string[], what: string): string {
        if (typeof state !== 'string' || !valid.includes(state)) {
            throw new Error(`Estado no válido: "${state}". Usa uno de: ${valid.join(', ')}. (${what})`)
        }
        return state
    }

    // ---------- wifi ----------

    private async executeWifi(params: any, _context: any): Promise<any> {
        const { interface: iface } = params ?? {}
        const state = this.needState(params?.state ?? 'toggle', TOGGLE_STATES, 'wifi')
        const platform = process.platform
        this.context.log('info', `Red: wifi ${state}`, { platform })
        try {
            if (platform === 'win32') return await this.winWifi(state, typeof iface === 'string' && iface ? iface : 'Wi-Fi')
            if (platform === 'linux') return await this.linuxWifi(state)
            return await this.macWifi(state)
        } catch (error) {
            this.context.log('error', `Red: no se pudo cambiar el WiFi: ${this.msg(error)}`)
            throw error
        }
    }

    private async winWifi(state: string, iface: string): Promise<any> {
        if (state === 'status') return { platform: 'windows', enabled: await this.winWifiEnabled(iface), method: 'netsh' }
        let target = state
        if (state === 'toggle') target = (await this.winWifiEnabled(iface)) ? 'off' : 'on'
        const r = await this.run(['netsh', 'interface', 'set', 'interface', `name="${iface}"`, target === 'on' ? 'enable' : 'disable'])
        this.checkOk(r, target === 'on' ? 'activar el WiFi' : 'desactivar el WiFi')
        return { platform: 'windows', method: 'netsh', state: target, enabled: target === 'on', interface: iface, applied: true }
    }

    private async winWifiEnabled(iface: string): Promise<boolean> {
        const r = await this.run(['netsh', 'interface', 'show', 'interface', `name="${iface}"`])
        this.checkOk(r, 'consultar el WiFi')
        // Admin-State parsing lives in the provider so press-time status and
        // the live watcher agree (`Disabled` contains `enabled`: a naive
        // substring test reads a disabled interface as enabled).
        return parseNetshInterfaceEnabled(r.stdout)
    }

    private async linuxWifi(state: string): Promise<any> {
        try {
            if (state === 'status') {
                const r = await this.run(['nmcli', '-t', '-f', 'WIFI', 'radio'])
                this.checkOk(r, 'consultar el WiFi')
                const enabled = /enabled|activado/i.test(r.stdout.trim())
                return { platform: 'linux', method: 'nmcli', enabled }
            }
            let target = state
            if (state === 'toggle') {
                const q = await this.run(['nmcli', '-t', '-f', 'WIFI', 'radio'])
                this.checkOk(q, 'consultar el WiFi')
                target = /enabled|activado/i.test(q.stdout.trim()) ? 'off' : 'on'
            }
            const r = await this.run(['nmcli', 'radio', 'wifi', target])
            this.checkOk(r, target === 'on' ? 'activar el WiFi' : 'desactivar el WiFi')
            return { platform: 'linux', method: 'nmcli', state: target, enabled: target === 'on', applied: true }
        } catch (error) {
            if (isCommandNotFound(error) || (error as any)?.code === 'COMMAND_NOT_FOUND') throw missingToolError('nmcli', NMCLI_HINT)
            throw error
        }
    }

    private async macWifi(state: string): Promise<any> {
        const service = 'Wi-Fi'
        if (state === 'status') {
            const r = await this.run(['networksetup', '-getairportpower', service])
            this.checkOk(r, 'consultar el WiFi')
            return { platform: 'macos', method: 'networksetup', enabled: /on/i.test(r.stdout) }
        }
        let target = state
        if (state === 'toggle') {
            const q = await this.run(['networksetup', '-getairportpower', service])
            this.checkOk(q, 'consultar el WiFi')
            target = /on/i.test(q.stdout) ? 'off' : 'on'
        }
        const r = await this.run(['networksetup', '-setairportpower', service, target])
        this.checkOk(r, target === 'on' ? 'activar el WiFi' : 'desactivar el WiFi')
        return { platform: 'macos', method: 'networksetup', state: target, enabled: target === 'on', applied: true }
    }

    // ---------- bluetooth ----------

    private async executeBluetooth(params: any, _context: any): Promise<any> {
        const state = this.needState(params?.state ?? 'toggle', TOGGLE_STATES, 'bluetooth')
        const platform = process.platform
        this.context.log('info', `Red: bluetooth ${state}`, { platform })
        try {
            if (platform === 'linux') return await this.linuxBluetooth(state)
            if (platform === 'darwin') return await this.macBluetooth(state)
            return await this.winBluetooth(state)
        } catch (error) {
            this.context.log('error', `Red: no se pudo cambiar el Bluetooth: ${this.msg(error)}`)
            throw error
        }
    }

    private async linuxBluetooth(state: string): Promise<any> {
        try {
            if (state === 'status') return { platform: 'linux', method: 'rfkill', enabled: await this.linuxBtEnabled() }
            let target = state
            if (state === 'toggle') target = (await this.linuxBtEnabled()) ? 'off' : 'on'
            const r = await this.run(['rfkill', target === 'on' ? 'unblock' : 'block', 'bluetooth'])
            this.checkOk(r, target === 'on' ? 'activar el Bluetooth' : 'desactivar el Bluetooth')
            return { platform: 'linux', method: 'rfkill', state: target, enabled: target === 'on', applied: true }
        } catch (error) {
            if (isCommandNotFound(error) || (error as any)?.code === 'COMMAND_NOT_FOUND') throw missingToolError('rfkill', RFKILL_HINT)
            throw error
        }
    }

    private async linuxBtEnabled(): Promise<boolean> {
        const r = await this.run(['rfkill', 'list', 'bluetooth'])
        this.checkOk(r, 'consultar el Bluetooth')
        // "Soft blocked: yes" = apagado por software.
        const m = r.stdout.match(/Soft blocked:\s*(yes|no)/i)
        if (m) return m[1].toLowerCase() === 'no'
        return !/blocked:\s*yes/i.test(r.stdout)
    }

    private async macBluetooth(state: string): Promise<any> {
        const read = async (): Promise<boolean> => {
            const r = await this.run(['blueutil', '--power'])
            this.checkOk(r, 'consultar el Bluetooth')
            return r.stdout.trim() === '1'
        }
        try {
            if (state === 'status') return { platform: 'macos', method: 'blueutil', enabled: await read() }
            const target = state === 'toggle' ? ((await read()) ? 'off' : 'on') : state
            const r = await this.run(['blueutil', '--power', target === 'on' ? '1' : '0'])
            this.checkOk(r, target === 'on' ? 'activar el Bluetooth' : 'desactivar el Bluetooth')
            return { platform: 'macos', method: 'blueutil', state: target, enabled: target === 'on', applied: true }
        } catch (error) {
            if (isCommandNotFound(error) || (error as any)?.code === 'COMMAND_NOT_FOUND') throw missingToolError('blueutil', BLUEUTIL_HINT)
            throw error
        }
    }

    private async winBluetooth(state: string): Promise<any> {
        const read = async (): Promise<boolean> => {
            const r = await this.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', "(Get-Service -Name bthserv).Status"])
            this.checkOk(r, 'consultar el Bluetooth')
            return /running/i.test(r.stdout)
        }
        if (state === 'status') return { platform: 'windows', method: 'bthserv', enabled: await read() }
        const target = state === 'toggle' ? ((await read()) ? 'off' : 'on') : state
        // Encender/apagar el servicio Bluetooth (requiere permisos de administrador).
        const r = await this.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command',
            target === 'on' ? 'Start-Service -Name bthserv' : 'Stop-Service -Name bthserv -Force'])
        if (r.exitCode !== 0) {
            throw new Error(`No se pudo ${target === 'on' ? 'activar' : 'desactivar'} el Bluetooth (¿falta permiso de administrador?).${r.stderr.trim() ? ` Detalle: ${r.stderr.trim().slice(0, 200)}` : ''}`)
        }
        return { platform: 'windows', method: 'bthserv', state: target, enabled: target === 'on', applied: true, note: 'Se conmuta el servicio Bluetooth (requiere administrador).' }
    }

    // ---------- vpn ----------

    private async executeVpn(params: any, _context: any): Promise<any> {
        const { name } = params ?? {}
        if (typeof name !== 'string' || name.trim().length === 0) {
            throw new Error('Indica el "name" de la conexión VPN (perfil de rasdial, nmcli o scutil).')
        }
        const state = this.needState(params?.state ?? 'toggle', VPN_STATES, 'vpn')
        const platform = process.platform
        this.context.log('info', `Red: vpn "${name}" ${state}`, { platform })
        try {
            if (platform === 'win32') return await this.winVpn(name.trim(), state)
            if (platform === 'linux') return await this.linuxVpn(name.trim(), state)
            return await this.macVpn(name.trim(), state)
        } catch (error) {
            this.context.log('error', `Red: no se pudo cambiar la VPN: ${this.msg(error)}`)
            throw error
        }
    }

    private async winVpn(name: string, state: string): Promise<any> {
        const connected = async (): Promise<boolean> => {
            const r = await this.run(['rasdial'])
            this.checkOk(r, 'listar las conexiones VPN')
            return r.stdout.split('\n').some(l => l.trim().toLowerCase() === name.toLowerCase())
        }
        if (state === 'status') return { platform: 'windows', method: 'rasdial', name, connected: await connected() }
        const target = state === 'toggle' ? ((await connected()) ? 'disconnect' : 'connect') : state
        const r = target === 'connect'
            ? await this.run(['rasdial', name])
            : await this.run(['rasdial', name, '/disconnect'])
        if (r.exitCode !== 0) {
            throw new Error(`No se pudo ${target === 'connect' ? 'conectar' : 'desconectar'} la VPN "${name}" (¿nombre o credenciales?).${r.stderr.trim() ? ` Detalle: ${r.stderr.trim().slice(0, 200)}` : ''}`)
        }
        return { platform: 'windows', method: 'rasdial', name, state: target, connected: target === 'connect', applied: true }
    }

    private async linuxVpn(name: string, state: string): Promise<any> {
        try {
            const connected = async (): Promise<boolean> => {
                const r = await this.run(['nmcli', '-t', '-f', 'NAME,TYPE', 'connection', 'show', '--active'])
                this.checkOk(r, 'listar las conexiones VPN')
                return r.stdout.split('\n').some(l => l.split(':')[0] === name && /:vpn$/i.test(l.trim()))
            }
            if (state === 'status') return { platform: 'linux', method: 'nmcli', name, connected: await connected() }
            const target = state === 'toggle' ? ((await connected()) ? 'disconnect' : 'connect') : state
            const r = target === 'connect'
                ? await this.run(['nmcli', 'connection', 'up', 'id', name])
                : await this.run(['nmcli', 'connection', 'down', 'id', name])
            this.checkOk(r, target === 'connect' ? 'conectar la VPN' : 'desconectar la VPN')
            return { platform: 'linux', method: 'nmcli', name, state: target, connected: target === 'connect', applied: true }
        } catch (error) {
            if (isCommandNotFound(error) || (error as any)?.code === 'COMMAND_NOT_FOUND') throw missingToolError('nmcli', NMCLI_HINT)
            throw error
        }
    }

    private async macVpn(name: string, state: string): Promise<any> {
        const connected = async (): Promise<boolean> => {
            const r = await this.run(['scutil', '--nc', 'status', name])
            return r.exitCode === 0 && /connected/i.test(r.stdout) && !/disconnected/i.test(r.stdout)
        }
        if (state === 'status') return { platform: 'macos', method: 'scutil', name, connected: await connected() }
        const target = state === 'toggle' ? ((await connected()) ? 'disconnect' : 'connect') : state
        const r = await this.run(['scutil', '--nc', target === 'connect' ? 'start' : 'stop', name])
        if (r.exitCode !== 0) {
            throw new Error(`No se pudo ${target === 'connect' ? 'conectar' : 'desconectar'} la VPN "${name}".${r.stderr.trim() ? ` Detalle: ${r.stderr.trim().slice(0, 200)}` : ''}`)
        }
        return { platform: 'macos', method: 'scutil', name, state: target, connected: target === 'connect', applied: true }
    }

    // ---------- wake-on-lan ----------

    /** Normaliza "AA:BB:.." / "AA-BB-.." / "AABB.." a 6 bytes. Lanza si no es MAC. */
    public parseMac(raw: unknown): Uint8Array {
        const clean = String(raw ?? '').trim().replace(/[^0-9a-fA-F]/g, '')
        if (!/^[0-9a-fA-F]{12}$/.test(clean)) {
            throw new Error(`MAC no válida: "${raw}". Usa AA:BB:CC:DD:EE:FF (guiones o sin separadores también valen).`)
        }
        const out = new Uint8Array(6)
        for (let i = 0; i < 6; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16)
        return out
    }

    private async executeWake(params: any, _context: any): Promise<any> {
        const { mac, broadcast = '255.255.255.255', port = 9 } = params ?? {}
        const bytes = this.parseMac(mac)
        const host = (typeof broadcast === 'string' && broadcast.length > 0) ? broadcast : '255.255.255.255'
        const udpPort = Number(port)
        if (!Number.isInteger(udpPort) || udpPort < 1 || udpPort > 65535) {
            throw new Error('El "port" debe ser un entero entre 1 y 65535.')
        }
        // Magic packet: 6 x 0xFF + 16 x MAC (102 bytes).
        const packet = new Uint8Array(102)
        packet.fill(0xff, 0, 6)
        for (let i = 0; i < 16; i++) packet.set(bytes, 6 + i * 6)
        this.context.log('info', `Red: WoL a ${String(mac)} via ${host}:${udpPort}`)
        try {
            await this.sendPacket(packet, udpPort, host)
        } catch (error) {
            throw new Error(`No se pudo enviar el magic packet a ${host}:${udpPort}: ${this.msg(error)} (¿red local y WoL activado en la BIOS del destino?).`)
        }
        const hex = [...bytes].map(b => b.toString(16).padStart(2, '0')).join(':').toUpperCase()
        return { mac: hex, broadcast: host, port: udpPort, bytes: packet.length, sent: true }
    }

    // ---------- ping ----------

    private async executePing(params: any, _context: any): Promise<any> {
        const { host, timeoutMs = 2000 } = params ?? {}
        if (typeof host !== 'string' || host.trim().length === 0) {
            throw new Error('Indica el "host" a vigilar (IP o nombre, ej. 192.168.1.50).')
        }
        const target = host.trim()
        if (/[\s;|&$`"'\\]/.test(target)) {
            throw new Error(`Host no válido: "${target}".`)
        }
        const timeout = Number(timeoutMs)
        if (!Number.isFinite(timeout) || timeout < 500 || timeout > 10000) {
            throw new Error('El "timeoutMs" debe estar entre 500 y 10000.')
        }
        const platform = process.platform
        let cmd: string[]
        if (platform === 'win32') cmd = ['ping', '-n', '1', '-w', String(Math.round(timeout)), target]
        else if (platform === 'darwin') cmd = ['ping', '-c', '1', '-t', String(Math.max(1, Math.ceil(timeout / 1000))), target]
        else cmd = ['ping', '-c', '1', '-W', String(Math.max(1, Math.ceil(timeout / 1000))), target]
        this.context.log('info', `Red: ping a ${target}`, { platform })
        try {
            const r = await this.run(cmd, { timeoutMs: timeout + 5000 })
            const m = r.stdout.match(/time[=<]([\d.,]+)\s*ms/i)
            const latencyMs = m ? Number(m[1].replace(',', '.')) : null
            const reachable = r.exitCode === 0
            return { host: target, reachable, latencyMs, timeoutMs: Math.round(timeout), source: 'ping' }
        } catch (error) {
            if (isCommandNotFound(error) || (error as any)?.code === 'COMMAND_NOT_FOUND') {
                throw missingToolError('ping', 'El comando ping debería existir en este equipo; comprueba que esté en el PATH.')
            }
            // Error de red/timeout: el equipo no responde, no es fallo de la acción.
            this.context.log('warn', `Red: ${target} no responde (${this.msg(error)})`)
            return { host: target, reachable: false, latencyMs: null, timeoutMs: Math.round(timeout), source: 'ping' }
        }
    }

    private checkOk(r: { exitCode: number; stderr: string }, what: string): void {
        if (r.exitCode !== 0) {
            const detail = r.stderr.trim() ? `: ${r.stderr.trim().slice(0, 300)}` : ''
            throw new Error(`No se pudo ${what} (código ${r.exitCode})${detail}.`)
        }
    }

    private msg(error: unknown): string {
        return error instanceof Error ? error.message : String(error)
    }

    public dispose(): void {
        // Sin recursos persistentes
    }
}
