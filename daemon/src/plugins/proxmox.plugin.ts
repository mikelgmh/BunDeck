/**
 * Native Proxmox VE Plugin
 * Lists nodes and guests (QEMU/LXC) and powers them over the PVE REST
 * API with an API token (`PVEAPIToken`). No password login, no OAuth,
 * no new dependencies: credentials live only in plugin settings.
 *
 * Settings: baseUrl (https://host:8006), tokenId (user@realm!tokenid)
 * and tokenSecret. Create the token in Datacenter > Permissions >
 * API Tokens and grant the user a role (PVEAuditor reads; power
 * actions need VM.PowerOperate or similar on the target path).
 *
 * Actions resolve their target either from typed params
 * {node, type, id} or from a single `guest` picker value
 * ("node/qemu/100", fed by the `guests` action through optionsFrom).
 *
 * State: after `status`/`guests` (and best-effort after `power`) the
 * guest status is published as the variable
 * proxmox_<type>_<vmid>_status (text: running/stopped/...). There is
 * no background polling in this plugin: state publishes only when an
 * action runs, by design.
 *
 * Transport: fetch with an 8s timeout. 401/403 map to an actionable
 * token error; the plugin never hangs.
 */

import { CONTRACT_API_VERSION, CONTRACT_ENGINE } from './contract'
import { getVariableStore } from '../variables/store'

export interface PluginContext {
    log: (level: string, message: string, meta?: any) => void
    getSetting?: (key: string) => string | null
    setSetting?: (key: string, value: string) => void
}

export interface ActionHandler {
    (params: any, context: any): Promise<any>
}

export const PROXMOX_TIMEOUT_MS = 8000
export const PROXMOX_ACTIONS = ['start', 'shutdown', 'stop', 'reboot', 'status'] as const
export type ProxmoxAction = (typeof PROXMOX_ACTIONS)[number]
export type ProxmoxGuestType = 'qemu' | 'lxc'

const TOKEN_ID_RE = /^[^@\s]+@[^@\s]+![A-Za-z0-9_-]+$/

export interface ProxmoxTarget { node: string; type: ProxmoxGuestType; vmid: number }
export interface ProxmoxGuest {
    node: string; type: ProxmoxGuestType; vmid: number; name: string; status: string; template?: boolean
}
export interface ProxmoxNode { node: string; status: string | null }

const TOKEN_HELP = 'Revisa tokenId y tokenSecret en los ajustes del plugin Proxmox (Datacenter > Permissions > API Tokens) y que el usuario tenga permisos sobre la ruta del guest.'

/** Normalize a PVE base URL (bare host:port gets https://). Pure. */
export function normalizeBaseUrl(raw: unknown): string {
    let s = String(raw ?? '').trim().replace(/\/+$/, '')
    if (!s) {
        throw new Error(`Falta la URL de Proxmox: define "baseUrl" en los ajustes del plugin Proxmox (ej. https://192.168.1.10:8006).`)
    }
    if (!/^https?:\/\//i.test(s)) s = `https://${s}`
    let parsed: URL
    try {
        parsed = new URL(s)
    } catch {
        throw new Error(`URL de Proxmox no válida: "${raw}". Usa el formato https://host:puerto (por defecto 8006).`)
    }
    return `${parsed.protocol}//${parsed.host}`
}

/** Build the PVEAPIToken Authorization header value. Pure. */
export function pveAuthHeader(tokenId: unknown, tokenSecret: unknown): string {
    const id = String(tokenId ?? '').trim()
    const secret = String(tokenSecret ?? '').trim()
    if (!id || !secret) {
        throw new Error(`Faltan credenciales de Proxmox: define "tokenId" y "tokenSecret" en los ajustes del plugin Proxmox. ${TOKEN_HELP}`)
    }
    if (!TOKEN_ID_RE.test(id)) {
        throw new Error(`tokenId de Proxmox con formato inválido: "${id}". Debe tener la forma user@realm!tokenid (ej. homelab@pve!bundeck). ${TOKEN_HELP}`)
    }
    return `PVEAPIToken=${id}=${secret}`
}

/** Variable name publishing a guest status. Pure. */
export function proxmoxVarName(type: string, vmid: number): string {
    return `proxmox_${String(type).replace(/[^A-Za-z0-9_]/g, '_')}_${vmid}_status`
}

/**
 * Parse a picker guest reference: "node/qemu/100" or "qemu-100@node".
 * Returns null when the shape is not recognized. Pure.
 */
export function parseGuestRef(raw: unknown): ProxmoxTarget | null {
    const s = String(raw ?? '').trim()
    const slash = /^([A-Za-z0-9_.-]+)\/(qemu|lxc)\/(\d+)$/i.exec(s)
    if (slash) {
        return { node: slash[1], type: slash[2].toLowerCase() as ProxmoxGuestType, vmid: Number(slash[3]) }
    }
    const at = /^(qemu|lxc)-(\d+)@([A-Za-z0-9_.-]+)$/i.exec(s)
    if (at) {
        return { node: at[3], type: at[1].toLowerCase() as ProxmoxGuestType, vmid: Number(at[2]) }
    }
    return null
}

/** Normalize cluster/resources (type=vm) payload into guests. Pure, null-safe. */
export function parseGuests(json: any): ProxmoxGuest[] {
    const data = Array.isArray(json?.data) ? json.data : Array.isArray(json) ? json : []
    const out: ProxmoxGuest[] = []
    for (const g of data) {
        const type = String(g?.type ?? '').toLowerCase()
        const vmid = Number(g?.vmid)
        if ((type !== 'qemu' && type !== 'lxc') || !Number.isInteger(vmid) || vmid <= 0) continue
        out.push({
            node: String(g?.node ?? ''),
            type,
            vmid,
            name: String(g?.name ?? `${type}-${vmid}`),
            status: String(g?.status ?? 'unknown'),
            ...(g?.template ? { template: true } : {}),
        })
    }
    return out
}

/** Normalize /nodes payload. Pure, null-safe. */
export function parseNodes(json: any): ProxmoxNode[] {
    const data = Array.isArray(json?.data) ? json.data : Array.isArray(json) ? json : []
    return data
        .map((n: any) => ({ node: String(n?.node ?? ''), status: typeof n?.status === 'string' ? n.status : null }))
        .filter((n: ProxmoxNode) => n.node.length > 0)
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = PROXMOX_TIMEOUT_MS): Promise<Response> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
        return await fetch(url, { ...init, signal: controller.signal })
    } finally {
        clearTimeout(timer)
    }
}

export class ProxmoxPlugin {
    private context: PluginContext

    constructor(context: PluginContext) {
        this.context = context
    }

    public getManifest() {
        const guestProp = {
            type: 'string', title: 'Guest (picker)',
            description: 'Guest from the picker (node/type/id); overrides the typed fields below when set',
            ui: { component: 'input', type: 'text', placeholder: 'pve/qemu/100' },
            i18n: {
                es: { title: 'Invitado (selector)', description: 'Invitado del selector (nodo/tipo/id); si se rellena manda sobre los campos tipados', placeholder: 'pve/qemu/100' },
                en: { title: 'Guest (picker)', description: 'Guest from the picker (node/type/id); overrides the typed fields below when set', placeholder: 'pve/qemu/100' },
            },
        }
        const nodeProp = {
            type: 'string', title: 'Node',
            description: 'Proxmox node name (e.g. pve)',
            ui: { component: 'input', type: 'text', placeholder: 'pve-1' },
            i18n: {
                es: { title: 'Nodo', description: 'Nombre del nodo Proxmox (ej. pve-1)', placeholder: 'pve-1' },
                en: { title: 'Node', description: 'Proxmox node name (e.g. pve-1)', placeholder: 'pve-1' },
            },
        }
        const typeProp = {
            type: 'string', title: 'Guest type',
            description: 'qemu for virtual machines, lxc for containers',
            enum: ['qemu', 'lxc'], default: 'qemu',
            ui: { component: 'select', options: [{ value: 'qemu', label: 'QEMU VM' }, { value: 'lxc', label: 'LXC container' }] },
            i18n: {
                es: { title: 'Tipo de invitado', description: 'qemu para máquinas virtuales, lxc para contenedores', options: { qemu: 'VM QEMU', lxc: 'Contenedor LXC' } },
                en: { title: 'Guest type', description: 'qemu for virtual machines, lxc for containers', options: { qemu: 'QEMU VM', lxc: 'LXC container' } },
            },
        }
        const idProp = {
            type: 'number', title: 'Guest ID (VMID)',
            description: 'Numeric guest id (e.g. 100)',
            minimum: 1,
            ui: { component: 'input', type: 'number', placeholder: '100' },
            i18n: {
                es: { title: 'ID del invitado (VMID)', description: 'Id numérico del invitado (ej. 100)', placeholder: '100' },
                en: { title: 'Guest ID (VMID)', description: 'Numeric guest id (e.g. 100)', placeholder: '100' },
            },
        }
        return {
            id: 'proxmox',
            name: 'Proxmox VE',
            version: '1.0.0',
            description: 'List Proxmox nodes and guests and start, stop, shut down or reboot them with an API token',
            i18n: {
                es: {
                    name: 'Proxmox VE',
                    description: 'Lista nodos e invitados de Proxmox y arranca, para, apaga o reinicia invitados con un token de API',
                    instructions: 'Proxmox VE con token de API (sin contraseña).\n\n1. En Proxmox: Datacenter > Permissions > API Tokens > Add (usuario con rol suficiente, p. ej. PVEAuditor para leer y VM.PowerOperate para encender/apagar).\n2. En los ajustes del plugin guarda baseUrl (https://host:8006), tokenId (user@realm!tokenid) y tokenSecret.\n3. Usa "Lista de invitados" para ver nodos e invitados y "Encender/apagar invitado" o "Estado del invitado" para actuar. Tras leer el estado se publica la variable proxmox_<tipo>_<vmid>_status.',
                },
                en: {
                    name: 'Proxmox VE server',
                    description: 'List Proxmox nodes and guests and start, stop, shut down or reboot them with an API token',
                    instructions: 'Proxmox VE with an API token (no password).\n\n1. In Proxmox: Datacenter > Permissions > API Tokens > Add (user with a suitable role, e.g. PVEAuditor to read and VM.PowerOperate to power).\n2. In the plugin settings save baseUrl (https://host:8006), tokenId (user@realm!tokenid) and tokenSecret.\n3. Use "List guests" to see nodes and guests and "Guest power" or "Guest status" to act. After reading state, the variable proxmox_<type>_<vmid>_status is published.',
                },
            },
            author: 'BunDeck',
            apiVersion: CONTRACT_API_VERSION,
            engine: CONTRACT_ENGINE,
            category: 'integrations',
            permissions: ['http', 'network'],
            settingsSchema: {
                type: 'object',
                properties: {
                    baseUrl: {
                        type: 'string', title: 'Proxmox base URL',
                        description: 'PVE API base URL (default port 8006)',
                        ui: { component: 'input', type: 'text', placeholder: 'https://192.168.1.10:8006' },
                        i18n: {
                            es: { title: 'URL base de Proxmox', description: 'URL base de la API de PVE (puerto 8006 por defecto)', placeholder: 'https://192.168.1.10:8006' },
                            en: { title: 'Proxmox base URL', description: 'PVE API base URL (default port 8006)', placeholder: 'https://192.168.1.10:8006' },
                        },
                    },
                    tokenId: {
                        type: 'string', title: 'API token ID',
                        description: 'Token id in user@realm!tokenid form',
                        ui: { component: 'input', type: 'text', placeholder: 'homelab@pve!bundeck' },
                        i18n: {
                            es: { title: 'ID del token de API', description: 'Id del token con forma user@realm!tokenid', placeholder: 'homelab@pve!bundeck' },
                            en: { title: 'API token ID', description: 'Token id in user@realm!tokenid form', placeholder: 'bundeck@lab!homelab' },
                        },
                    },
                    tokenSecret: {
                        type: 'string', title: 'API token secret',
                        description: 'Token secret shown once when the token is created',
                        secret: true,
                        ui: { component: 'input', type: 'password', placeholder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx' },
                        i18n: {
                            es: { title: 'Secreto del token de API', description: 'Secreto del token mostrado una sola vez al crearlo', placeholder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx' },
                            en: { title: 'API token secret', description: 'Token secret shown once when the token is created', placeholder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx' },
                        },
                    },
                },
            },
            instructions: 'Proxmox VE with an API token (no password).\n\n1. In Proxmox: Datacenter > Permissions > API Tokens > Add (user with a suitable role, e.g. PVEAuditor to read and VM.PowerOperate to power).\n2. In the plugin settings save baseUrl (https://host:8006), tokenId (user@realm!tokenid) and tokenSecret.\n3. Use "List guests" to see nodes and guests and "Guest power" or "Guest status" to act. After reading state, the variable proxmox_<type>_<vmid>_status is published.',
            widgets: [
                { id: 'guests-count', kind: 'text', title: 'Running guests', description: 'How many guests are running', sourceAction: 'guests', refreshMs: 60000 },
            ],
            actions: [
                {
                    id: 'guests', name: 'List guests', icon: 'Server',
                    description: 'Nodes and guests (QEMU/LXC) with their status; feeds the guest pickers',
                    i18n: { es: { name: 'Lista de invitados', description: 'Nodos e invitados (QEMU/LXC) con su estado; alimenta los selectores de invitado' }, en: { name: 'List guests', description: 'Nodes and guests (QEMU/LXC) with their status; feeds the guest pickers' } },
                    dynamic: true,
                    pollMs: 60000,
                    timeoutMs: 15000,
                    schema: { type: 'object', properties: {}, required: [] },
                },
                {
                    id: 'status', name: 'Guest status', icon: 'Activity',
                    description: 'Current status of one guest (running/stopped/…); publishes proxmox_<type>_<vmid>_status',
                    i18n: { es: { name: 'Estado del invitado', description: 'Estado actual de un invitado (running/stopped/…); publica proxmox_<tipo>_<vmid>_status' }, en: { name: 'Guest status', description: 'Current status of one guest (running/stopped/…); publishes proxmox_<type>_<vmid>_status' } },
                    surface: 'control',
                    dynamic: true,
                    pollMs: 60000,
                    timeoutMs: 15000,
                    states: [
                        { value: 'running', label: 'Running', icon: 'Play', i18n: { es: { label: 'En marcha' }, en: { label: 'Running' } } },
                        { value: 'stopped', label: 'Stopped', icon: 'Square', i18n: { es: { label: 'Parado' }, en: { label: 'Stopped' } } },
                        { value: 'unknown', label: 'Unknown', icon: 'CircleHelp', i18n: { es: { label: 'Desconocido' }, en: { label: 'Unknown' } } },
                    ],
                    optionsFrom: { field: 'guest', sourceAction: 'guests', cacheMs: 30000, forwardParams: [] },
                    schema: {
                        type: 'object',
                        properties: { guest: guestProp, node: nodeProp, type: typeProp, id: idProp },
                        required: [],
                    },
                },
                {
                    id: 'power', name: 'Guest power', icon: 'Power',
                    description: 'Start, gracefully shut down, stop or reboot one guest (or just read its status)',
                    i18n: { es: { name: 'Encender/apagar invitado', description: 'Arranca, apaga con gracia, para o reinicia un invitado (o solo lee su estado)' }, en: { name: 'Guest power', description: 'Start, gracefully shut down, stop or reboot one guest (or just read its status)' } },
                    timeoutMs: 15000,
                    optionsFrom: { field: 'guest', sourceAction: 'guests', cacheMs: 30000, forwardParams: [] },
                    schema: {
                        type: 'object',
                        properties: {
                            guest: guestProp,
                            node: nodeProp,
                            type: typeProp,
                            id: idProp,
                            action: {
                                type: 'string', title: 'Power action',
                                description: 'What to do with the guest',
                                enum: ['start', 'shutdown', 'stop', 'reboot', 'status'], default: 'status',
                                ui: {
                                    component: 'select', options: [
                                        { value: 'start', label: 'Start' },
                                        { value: 'shutdown', label: 'Shut down (graceful)' },
                                        { value: 'stop', label: 'Stop (hard)' },
                                        { value: 'reboot', label: 'Reboot' },
                                        { value: 'status', label: 'Status only' },
                                    ],
                                },
                                i18n: {
                                    es: { title: 'Acción de energía', description: 'Qué hacer con el invitado', options: { start: 'Arrancar', shutdown: 'Apagar con gracia', stop: 'Parar en seco', reboot: 'Reiniciar', status: 'Solo estado' } },
                                    en: { title: 'Power action', description: 'What to do with the guest', options: { start: 'Start', shutdown: 'Shut down (graceful)', stop: 'Stop (hard)', reboot: 'Reboot', status: 'Status only' } },
                                },
                            },
                        },
                        required: ['action'],
                    },
                },
            ],
        }
    }

    public getActionHandlers(): Map<string, ActionHandler> {
        const handlers = new Map<string, ActionHandler>()
        handlers.set('guests', this.listGuests.bind(this))
        handlers.set('status', this.guestStatus.bind(this))
        handlers.set('power', this.guestPower.bind(this))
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

    private connection(params: any): { base: string; auth: string } {
        const base = normalizeBaseUrl(params?.baseUrl ?? this.setting('baseUrl'))
        const auth = pveAuthHeader(this.setting('tokenId'), this.setting('tokenSecret'))
        return { base, auth }
    }

    private resolveTarget(params: any): ProxmoxTarget {
        const fromGuest = parseGuestRef(params?.guest)
        if (fromGuest) return fromGuest
        const node = String(params?.node ?? '').trim()
        const typeRaw = String(params?.type ?? 'qemu').trim().toLowerCase()
        const vmid = Number(params?.id)
        if (!node || (typeRaw !== 'qemu' && typeRaw !== 'lxc') || !Number.isInteger(vmid) || vmid <= 0) {
            throw new Error('Indica el invitado: elige uno con el selector "guest" (node/type/id) o rellena node, type (qemu|lxc) e id (VMID numérico) en la acción. La lista "Lista de invitados" muestra los disponibles.')
        }
        return { node, type: typeRaw as ProxmoxGuestType, vmid }
    }

    private async publishStatus(target: ProxmoxTarget, status: string): Promise<void> {
        try {
            await getVariableStore().set(proxmoxVarName(target.type, target.vmid), status, {
                scope: 'global', scopeId: '', type: 'text', source: 'action:proxmox',
            })
        } catch {
            // Best-effort (same pattern as http.api-poll): no store, no block.
        }
    }

    private async pveRequest(base: string, auth: string, method: 'GET' | 'POST', path: string): Promise<any> {
        let response: Response
        try {
            response = await fetchWithTimeout(`${base}${path}`, {
                method,
                headers: { Authorization: auth, Accept: 'application/json' },
            })
        } catch (error) {
            const msg = error instanceof Error && error.name === 'AbortError'
                ? 'sin respuesta (timeout)'
                : (error instanceof Error ? error.message : String(error)).slice(0, 160)
            throw new Error(`No se pudo contactar con Proxmox en ${base}: ${msg}. ¿Está encendido y accesible el puerto 8006?`)
        }
        const json = await response.json().catch(() => null)
        if (response.status === 401 || response.status === 403) {
            throw new Error(`Token de Proxmox sin permisos o inválido (HTTP ${response.status}). ${TOKEN_HELP}`)
        }
        if (response.status === 404) {
            throw new Error(`Proxmox respondió 404 (no encontrado) en ${path}: comprueba nodo, tipo (qemu|lxc) e id del invitado.`)
        }
        if (!response.ok) {
            const detail = typeof json?.message === 'string' ? json.message : typeof (json as any)?.errors === 'object' && (json as any)?.errors ? JSON.stringify((json as any).errors) : ''
            throw new Error(`Proxmox respondió HTTP ${response.status} en ${path}${detail ? `: ${detail.slice(0, 160)}` : ''}`)
        }
        return json
    }

    private async readStatus(base: string, auth: string, target: ProxmoxTarget): Promise<Record<string, any>> {
        const json = await this.pveRequest(base, auth, 'GET', `/api2/json/nodes/${encodeURIComponent(target.node)}/${target.type}/${target.vmid}/status/current`)
        const data = (json?.data && typeof json.data === 'object') ? json.data : {}
        const status = typeof data.status === 'string' && data.status ? data.status : 'unknown'
        await this.publishStatus(target, status)
        return {
            node: target.node,
            type: target.type,
            vmid: target.vmid,
            status,
            ...(typeof data.name === 'string' ? { name: data.name } : {}),
            ...(typeof data.cpu === 'number' ? { cpu: data.cpu } : {}),
            ...(typeof data.uptime === 'number' ? { uptimeSec: data.uptime } : {}),
            ...(typeof data.mem === 'number' && typeof data.maxmem === 'number' ? { mem: data.mem, maxmem: data.maxmem } : {}),
        }
    }

    private async listGuests(params: any, _context: any): Promise<any> {
        const { base, auth } = this.connection(params)
        const [nodesJson, resourcesJson] = await Promise.all([
            this.pveRequest(base, auth, 'GET', '/api2/json/nodes'),
            this.pveRequest(base, auth, 'GET', '/api2/json/cluster/resources?type=vm'),
        ])
        const nodes = parseNodes(nodesJson)
        const guests = parseGuests(resourcesJson)
        for (const g of guests) {
            await this.publishStatus(g, g.status)
        }
        const running = guests.filter((g) => g.status === 'running').length
        this.context.log('info', `proxmox: ${nodes.length} nodo(s), ${guests.length} invitado(s), ${running} en marcha`)
        return {
            success: true,
            nodes,
            guests,
            count: guests.length,
            running,
            options: guests.map((g) => ({
                value: `${g.node}/${g.type}/${g.vmid}`,
                label: `${g.name} (${g.type} ${g.vmid} en ${g.node}: ${g.status})`,
                node: g.node,
                type: g.type,
                vmid: g.vmid,
                status: g.status,
            })),
            value: `${running}/${guests.length}`,
            label: 'guests running',
            widget: { kind: 'text', value: `${running}/${guests.length}`, label: 'guests running' },
        }
    }

    private async guestStatus(params: any, _context: any): Promise<any> {
        const { base, auth } = this.connection(params)
        const target = this.resolveTarget(params)
        const current = await this.readStatus(base, auth, target)
        const state = current.status === 'running' ? 'running' : current.status === 'stopped' ? 'stopped' : 'unknown'
        this.context.log('info', `proxmox ${target.type}-${target.vmid} en ${target.node}: ${current.status}`)
        return {
            success: true,
            ...current,
            state,
            value: current.status,
            label: String(current.name ?? `${target.type}-${target.vmid}`),
            widget: { kind: 'text', value: current.status, label: String(current.name ?? `${target.type}-${target.vmid}`) },
        }
    }

    private async guestPower(params: any, _context: any): Promise<any> {
        const { base, auth } = this.connection(params)
        const target = this.resolveTarget(params)
        const action = String(params?.action ?? 'status').trim().toLowerCase()
        if (!(PROXMOX_ACTIONS as readonly string[]).includes(action)) {
            throw new Error(`Acción de energía no válida: "${action}". Usa una de: ${PROXMOX_ACTIONS.join(', ')}.`)
        }
        if (action === 'status') {
            const current = await this.readStatus(base, auth, target)
            return { success: true, action, ...current, state: current.status }
        }
        const json = await this.pveRequest(base, auth, 'POST', `/api2/json/nodes/${encodeURIComponent(target.node)}/${target.type}/${target.vmid}/status/${action}`)
        const upid = typeof json?.data === 'string' ? json.data : null
        this.context.log('info', `proxmox ${target.type}-${target.vmid} en ${target.node}: ${action}${upid ? ` (${upid})` : ''}`)
        // Best-effort refresh of the published status variable.
        let status: string | null = null
        try {
            status = (await this.readStatus(base, auth, target)).status
        } catch { /* power already applied; state refresh is best-effort */ }
        return {
            success: true,
            action,
            node: target.node,
            type: target.type,
            vmid: target.vmid,
            ...(upid ? { upid } : {}),
            ...(status ? { status } : {}),
            value: action,
            label: `${target.type}-${target.vmid}`,
        }
    }

    public dispose(): void {
        // No persistent state or timers.
    }
}
