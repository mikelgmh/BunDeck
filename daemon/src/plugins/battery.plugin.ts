/**
 * Native Battery & Sensors Plugin
 * Laptop battery state per OS plus a single-sensor picker over the
 * same catalog pc-vitals exposes (`pc-vitals.sensors`).
 *
 * Battery audit of pc-vitals (verified in pc-vitals.plugin.ts): it
 * reads sensors via the local /api/v1/system/metrics endpoint,
 * LibreHardwareMonitor/OpenHardwareMonitor WMI (PowerShell CIM,
 * Sensor class, Windows), nvidia-smi/rocm-smi (GPU) and sysfs/sensors
 * (Linux) — but it never reads the battery on any OS, and there
 * is no exported helper to reuse. So this plugin follows the same
 * per-OS command pattern with its own minimal readers (previous
 * duplication is documented here deliberately; extracting from
 * pc-vitals would touch its catalog/endpoint logic for no shared
 * battery code):
 *   - Windows: PowerShell CIM `Win32_Battery`
 *     (EstimatedChargePercent, BatteryStatus, EstimatedRunTime)
 *   - Linux:   `upower -i` on BAT0/BAT1/CMB0
 *   - macOS:   `pmset -g batt`
 * Commands run through the shared sysrun.runCommand helper (the one
 * docker-dev uses) with a 10s timeout. A machine without a battery
 * yields an actionable "sin batería detectada" error, never a crash.
 *
 * Sensor picker: pc-vitals has a catalog action (`sensors`) but no
 * single-sensor action, and `optionsFrom` only resolves source
 * actions of the SAME plugin (api/plugins.ts action-options), so the
 * picker lives here as `sensor` + hidden `sensor-list`, reading the
 * same local metrics endpoint pc-vitals uses and the same sensor ids
 * (cpu.usage, cpu.temp, gpu.*, ram.*, fan.N, voltage.N).
 *
 * Variables (VariableStore names cannot contain dots):
 *   battery_level      numeric  percent 0-100 (after battery.status)
 *   battery_charging   bool     charging now (after battery.status)
 *   sensors_<sensorId> numeric  value of the picked sensor, dots and
 *                               dashes sanitized to '_' (battery.sensor)
 */

import { CONTRACT_API_VERSION, CONTRACT_ENGINE } from './contract'
import { runCommand, type RunResult } from './sysrun'
import { getVariableStore } from '../variables/store'

export interface PluginContext {
    log: (level: string, message: string, meta?: any) => void
    getSetting?: (key: string) => string | null
    setSetting?: (key: string, value: string) => void
}

export interface ActionHandler {
    (params: any, context: any): Promise<any>
}

export type CommandRunner = (cmd: string[], opts?: { timeoutMs?: number }) => Promise<RunResult>

export interface BatteryDeps {
    run?: CommandRunner
    platform?: string
    fetchMetrics?: () => Promise<any | null>
}

export const BATTERY_COMMAND_TIMEOUT_MS = 10000
const METRICS_TIMEOUT_MS = 8000

export interface BatteryReading {
    percent: number
    charging: boolean
    plugged: boolean
    etaMin: number | null
}

export interface SensorEntry {
    id: string
    label: string
    value: number | null
    unit: string
    source: string | null
    available: boolean
}

const NO_BATTERY_ERROR = 'Sin batería detectada en este equipo: o no tiene batería (equipo de sobremesa), o el sistema no la expone con las herramientas estándar (Windows: CIM Win32_Battery; Linux: upower; macOS: pmset).'

// BatteryStatus (Win32_Battery): 1 discharging, 2 on AC, 3 fully charged,
// 4 low, 5 critical, 6 charging, 7 charging+high, 8 charging+low,
// 9 charging+critical, 10 unknown, 11 partially charged.
const WIN_CHARGING = new Set([6, 7, 8, 9])
const WIN_PLUGGED = new Set([2, 3])

/** Parse `Get-CimInstance Win32_Battery ... | ConvertTo-Json -Compress`. Pure. */
export function parseWin32Battery(jsonText: unknown): BatteryReading | null {
    const text = String(jsonText ?? '').trim()
    if (!text) return null
    let data: any
    try { data = JSON.parse(text) } catch { return null }
    const row = Array.isArray(data) ? data.find((d) => d && typeof d === 'object') : data
    if (!row || typeof row !== 'object') return null
    const percent = Number(row.EstimatedChargePercent)
    if (!Number.isFinite(percent)) return null
    const status = Number(row.BatteryStatus)
    const charging = WIN_CHARGING.has(status)
    const plugged = WIN_PLUGGED.has(status) || charging
    const runtime = Number(row.EstimatedRunTime)
    const etaMin = !charging && Number.isFinite(runtime) && runtime > 0 ? Math.round(runtime) : null
    return { percent: Math.min(100, Math.max(0, Math.round(percent))), charging, plugged, etaMin }
}

/** Parse `upower -i /org/freedesktop/UPower/devices/battery_BAT0` output. Pure. */
export function parseUpower(text: unknown): BatteryReading | null {
    const body = String(text ?? '')
    const pct = /percentage:\s*(\d+(?:\.\d+)?)\s*%/i.exec(body)
    if (!pct) return null
    const state = (/state:\s*([a-z-]+)/i.exec(body)?.[1] ?? '').toLowerCase()
    const timeRe = /time to (?:empty|full):\s*([\d.]+)\s*(hours?|minutes?|seconds?)/i
    const time = timeRe.exec(body)
    let etaMin: number | null = null
    if (time) {
        const value = Number(time[1])
        const unit = time[2].toLowerCase()
        if (Number.isFinite(value) && value > 0) {
            etaMin = Math.round(unit.startsWith('hour') ? value * 60 : unit.startsWith('min') ? value : value / 60)
        }
    }
    const charging = state === 'charging'
    const plugged = ['charging', 'fully-charged', 'pending-charge'].includes(state)
    return { percent: Math.min(100, Math.max(0, Math.round(Number(pct[1])))), charging, plugged, etaMin }
}

/** Parse `pmset -g batt` output. Pure. */
export function parsePmset(text: unknown): BatteryReading | null {
    const body = String(text ?? '')
    const m = /(\d+)%\s*;\s*([^;]+);(?:\s*(\d+):(\d{2})\s*remaining)?/i.exec(body)
    if (!m) return null
    const onAc = /Now drawing from 'AC Power'/i.test(body)
    const state = m[2].trim().toLowerCase()
    const charging = state === 'charging' || state === 'finishing charge'
    const plugged = onAc || state === 'charged' || charging
    const etaMin = m[3] !== undefined ? Number(m[3]) * 60 + Number(m[4]) : null
    return {
        percent: Math.min(100, Math.max(0, Number(m[1]))),
        charging,
        plugged,
        etaMin: etaMin !== null && Number.isFinite(etaMin) ? etaMin : null,
    }
}

/** Variable name for a picked sensor (dots/dashes sanitized). Pure. */
export function sensorVarName(sensorId: unknown): string {
    return `sensors_${String(sensorId ?? '').trim().replace(/[^A-Za-z0-9_]/g, '_')}`
}

/** Sensor catalog from /api/v1/system/metrics payload (same ids as pc-vitals.sensors). Pure. */
export function buildSensorCatalog(metrics: any): SensorEntry[] {
    const num = (v: any): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
    const push = (id: string, label: string, value: number | null, unit: string, source: any): SensorEntry => ({
        id, label, value, unit, source: typeof source === 'string' ? source : null, available: value !== null,
    })
    const out: SensorEntry[] = [
        push('cpu.usage', 'CPU uso', num(metrics?.cpu?.usage), '%', metrics?.sources?.cpuUsage ?? 'system-metrics'),
        push('cpu.temp', 'CPU temperatura', num(metrics?.cpu?.temperature), '°C', metrics?.sources?.cpuTemp),
        push('gpu.usage', 'GPU uso', num(metrics?.gpu?.usage), '%', metrics?.sources?.gpuUsage),
        push('gpu.temp', 'GPU temperatura', num(metrics?.gpu?.temperature), '°C', metrics?.sources?.gpuTemp),
        push('ram.usage', 'RAM uso', num(metrics?.ram?.usage), '%', 'system-metrics'),
        push('ram.used', 'RAM usada', num(metrics?.ram?.used), 'GB', 'system-metrics'),
    ]
    const fans = Array.isArray(metrics?.fans) ? metrics.fans : []
    fans.slice(0, 8).forEach((f: any, i: number) => {
        out.push(push(`fan.${i}`, `Ventilador ${f?.name ?? i}`, num(f?.value), 'RPM', metrics?.sources?.hardware))
    })
    const volts = Array.isArray(metrics?.voltages) ? metrics.voltages : []
    volts.slice(0, 8).forEach((v: any, i: number) => {
        out.push(push(`voltage.${i}`, `Voltaje ${v?.name ?? i}`, num(v?.value), 'V', metrics?.sources?.hardware))
    })
    return out
}

export class BatteryPlugin {
    private context: PluginContext
    private run: CommandRunner
    private platform: string
    private fetchMetricsOverride: (() => Promise<any | null>) | null

    constructor(context: PluginContext, deps: BatteryDeps = {}) {
        this.context = context
        this.run = deps.run ?? ((cmd, opts) => runCommand(cmd, opts))
        this.platform = deps.platform ?? process.platform
        this.fetchMetricsOverride = deps.fetchMetrics ?? null
    }

    public getManifest() {
        return {
            id: 'battery',
            name: 'Battery & sensors',
            version: '1.0.0',
            description: 'Laptop battery level and charging state per OS, plus a single-sensor picker over the PC vitals catalog',
            i18n: {
                es: {
                    name: 'Batería y sensores',
                    description: 'Nivel y estado de carga de la batería por sistema operativo, más un selector de sensor único sobre el catálogo de PC Vitals',
                },
                en: {
                    name: 'Battery & sensors',
                    description: 'Laptop battery level and charging state per OS, plus a single-sensor picker over the PC vitals catalog',
                },
            },
            author: 'BunDeck',
            apiVersion: CONTRACT_API_VERSION,
            engine: CONTRACT_ENGINE,
            category: 'system',
            permissions: ['system', 'monitoring'],
            widgets: [
                { id: 'level', kind: 'text', title: 'Battery level', description: 'Battery percent and charging state', sourceAction: 'status', refreshMs: 60000 },
            ],
            actions: [
                {
                    id: 'status', name: 'Battery status', icon: 'BatteryCharging',
                    description: 'Battery percent, charging and plugged state (Windows CIM, Linux upower, macOS pmset); publishes battery_level and battery_charging',
                    i18n: { es: { name: 'Estado de la batería', description: 'Porcentaje, carga y conexión de la batería (Windows CIM, Linux upower, macOS pmset); publica battery_level y battery_charging' }, en: { name: 'Battery status', description: 'Battery percent, charging and plugged state (Windows CIM, Linux upower, macOS pmset); publishes battery_level and battery_charging' } },
                    surface: 'control',
                    dynamic: true,
                    pollMs: 60000,
                    timeoutMs: 15000,
                    states: [
                        { value: 'charging', label: 'Charging', icon: 'BatteryCharging', i18n: { es: { label: 'Cargando' }, en: { label: 'Charging' } } },
                        { value: 'discharging', label: 'On battery', icon: 'BatteryLow', i18n: { es: { label: 'Con batería' }, en: { label: 'On battery' } } },
                        { value: 'full', label: 'Full / on AC', icon: 'Plug', i18n: { es: { label: 'Llena / enchufe' }, en: { label: 'Full / on AC' } } },
                    ],
                    schema: { type: 'object', properties: {}, required: [] },
                },
                {
                    id: 'sensor', name: 'Sensor value', icon: 'Thermometer',
                    description: 'Current value of one PC sensor (same catalog as pc-vitals.sensors); publishes sensors_<sensor>',
                    i18n: { es: { name: 'Valor de sensor', description: 'Valor actual de un sensor del PC (mismo catálogo que pc-vitals.sensors); publica sensors_<sensor>' }, en: { name: 'Sensor value', description: 'Current value of one PC sensor (same catalog as pc-vitals.sensors); publishes sensors_<sensor>' } },
                    surface: 'control',
                    dynamic: true,
                    pollMs: 10000,
                    timeoutMs: 15000,
                    optionsFrom: { field: 'sensor', sourceAction: 'sensor-list', cacheMs: 30000, forwardParams: [] },
                    schema: {
                        type: 'object',
                        properties: {
                            sensor: {
                                type: 'string', title: 'Sensor',
                                description: 'Sensor id from pc-vitals catalog (e.g. cpu.temp)',
                                ui: { component: 'input', type: 'text', placeholder: 'cpu.temp' },
                                i18n: {
                                    es: { title: 'Sensor', description: 'Id de sensor del catálogo de PC Vitals (ej. cpu.temp)', placeholder: 'cpu.temp' },
                                    en: { title: 'PC sensor', description: 'Sensor id from pc-vitals catalog (e.g. cpu.temp)', placeholder: 'cpu.temp' },
                                },
                            },
                        },
                        required: ['sensor'],
                    },
                },
                {
                    id: 'sensor-list', name: 'List sensors', icon: 'ListOrdered',
                    description: 'Available sensors of the pc-vitals catalog as picker options',
                    i18n: { es: { name: 'Listar sensores', description: 'Sensores disponibles del catálogo de PC Vitals como opciones del selector' }, en: { name: 'List sensors', description: 'Available sensors of the pc-vitals catalog as picker options' } },
                    hidden: true,
                    schema: { type: 'object', properties: {}, required: [] },
                },
            ],
        }
    }

    public getActionHandlers(): Map<string, ActionHandler> {
        const handlers = new Map<string, ActionHandler>()
        handlers.set('status', this.batteryStatus.bind(this))
        handlers.set('sensor', this.sensorValue.bind(this))
        handlers.set('sensor-list', this.sensorList.bind(this))
        return handlers
    }

    private async publishVar(name: string, value: number | boolean, type: 'numeric' | 'bool'): Promise<void> {
        try {
            await getVariableStore().set(name, value, { scope: 'global', scopeId: '', type, source: 'action:battery' })
        } catch {
            // Best-effort (same pattern as http.api-poll): no store, no block.
        }
    }

    private async readBattery(): Promise<{ reading: BatteryReading; source: string }> {
        const opts = { timeoutMs: BATTERY_COMMAND_TIMEOUT_MS }
        try {
            if (this.platform === 'win32') {
                const ps = `Get-CimInstance Win32_Battery | Select-Object EstimatedChargePercent,BatteryStatus,EstimatedRunTime | ConvertTo-Json -Compress`
                const out = await this.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', ps], opts)
                const reading = out.exitCode === 0 ? parseWin32Battery(out.stdout) : null
                if (!reading) throw new Error(NO_BATTERY_ERROR)
                return { reading, source: 'cim-win32-battery' }
            }
            if (this.platform === 'linux') {
                for (const dev of ['battery_BAT0', 'battery_BAT1', 'battery_CMB0']) {
                    try {
                        const out = await this.run(['upower', '-i', `/org/freedesktop/UPower/devices/${dev}`], opts)
                        const reading = out.exitCode === 0 ? parseUpower(out.stdout) : null
                        if (reading) return { reading, source: `upower-${dev}` }
                    } catch { /* try next device */ }
                }
                throw new Error(NO_BATTERY_ERROR)
            }
            if (this.platform === 'darwin') {
                const out = await this.run(['pmset', '-g', 'batt'], opts)
                const reading = out.exitCode === 0 ? parsePmset(out.stdout) : null
                if (!reading) throw new Error(NO_BATTERY_ERROR)
                return { reading, source: 'pmset' }
            }
            throw new Error(`La lectura de batería no está soportada en ${this.platform}. ${NO_BATTERY_ERROR}`)
        } catch (error) {
            if (error instanceof Error && error.message.startsWith('Sin batería')) throw error
            throw new Error(`${NO_BATTERY_ERROR} Detalle: ${(error instanceof Error ? error.message : String(error)).slice(0, 160)}`)
        }
    }

    private async batteryStatus(_params: any, _context: any): Promise<any> {
        const { reading, source } = await this.readBattery()
        await this.publishVar('battery_level', reading.percent, 'numeric')
        await this.publishVar('battery_charging', reading.charging, 'bool')
        const state = reading.charging ? 'charging' : reading.plugged ? 'full' : 'discharging'
        const label = reading.charging ? 'cargando' : reading.plugged ? 'enchufe' : 'batería'
        this.context.log('info', `battery: ${reading.percent}% (${state}, ${source})`)
        return {
            success: true,
            percent: reading.percent,
            charging: reading.charging,
            plugged: reading.plugged,
            ...(reading.etaMin !== null ? { etaMin: reading.etaMin } : {}),
            value: reading.percent,
            unit: '%',
            state,
            monitored: true,
            source,
            label,
            widget: { kind: 'text', value: `${reading.percent}%`, label },
        }
    }

    /** Local metrics endpoint read (same pattern as pc-vitals.fetchEndpointMetrics). */
    private async fetchEndpointMetrics(): Promise<any | null> {
        if (this.fetchMetricsOverride) return this.fetchMetricsOverride()
        try {
            const { API_PORT } = await import('../config')
            const ctrl = new AbortController()
            const timer = setTimeout(() => ctrl.abort(), METRICS_TIMEOUT_MS)
            try {
                const response = await fetch(`http://localhost:${API_PORT}/api/v1/system/metrics`, { signal: ctrl.signal })
                if (!response.ok) return null
                return await response.json()
            } finally {
                clearTimeout(timer)
            }
        } catch {
            return null
        }
    }

    private async sensorList(_params: any, _context: any): Promise<any> {
        const metrics = await this.fetchEndpointMetrics()
        const sensors = buildSensorCatalog(metrics)
        return {
            success: true,
            monitored: metrics !== null,
            sensors,
            options: sensors
                .filter((s) => s.available)
                .map((s) => ({ value: s.id, label: `${s.label}: ${s.value}${s.unit}` })),
        }
    }

    private async sensorValue(params: any, _context: any): Promise<any> {
        const sensorId = String(params?.sensor ?? '').trim()
        const sensors = buildSensorCatalog(await this.fetchEndpointMetrics())
        if (!sensorId) {
            throw new Error(`La acción battery.sensor requiere el parámetro "sensor" (uno de: ${sensors.map((s) => s.id).join(', ')}).`)
        }
        const entry = sensors.find((s) => s.id === sensorId)
        if (!entry) {
            throw new Error(`Sensor "${sensorId}" no está en el catálogo de PC Vitals. Disponibles: ${sensors.map((s) => s.id).join(', ')}.`)
        }
        if (!entry.available || entry.value === null) {
            this.context.log('warn', `battery.sensor ${sensorId}: sin valor en el endpoint de métricas`)
            return {
                success: true,
                sensor: entry.id,
                label: entry.label,
                value: 'N/A',
                unit: entry.unit,
                available: false,
                monitored: false,
                source: entry.source,
                reason: 'Sensor sin valor: puede que el endpoint de métricas no lo exponga en este equipo (sin LHM/driver o sin sensor físico)',
            }
        }
        await this.publishVar(sensorVarName(entry.id), entry.value, 'numeric')
        return {
            success: true,
            sensor: entry.id,
            label: entry.label,
            value: entry.value,
            unit: entry.unit,
            available: true,
            monitored: true,
            source: entry.source,
            widget: { kind: 'text', value: `${entry.value}${entry.unit}`, label: entry.label },
        }
    }

    public dispose(): void {
        // No timers or persistent state.
    }
}
