/**
 * net-radio-provider.ts — OS readers for live net radio state (no dependencies).
 *
 * Returns the real WiFi / Bluetooth / VPN switch state by reusing the exact
 * commands the `net` plugin acts on (see `net.plugin.ts`), so the watcher
 * never disagrees with a press. Never throws: an unreadable kind degrades to
 * `null` (unknown, never published) and a fully unreadable platform returns
 * `{ simulated: true }` so the watcher backs off instead of crashing.
 *
 * Per-OS capability matrix (graceful degradation, never crashes the daemon):
 * - Windows: WiFi per interface via `netsh interface show interface`
 *   (`enabled|habilitado|connected|conectado`); Bluetooth via the `bthserv`
 *   service state through PowerShell (requires no extra tools); VPN per
 *   connection name via `rasdial` (a listed name means connected).
 * - Linux: WiFi via `nmcli -t -f WIFI radio`; Bluetooth via
 *   `rfkill list bluetooth` (`Soft blocked: yes` means off); VPN per
 *   connection name via `nmcli -t -f NAME,TYPE connection show --active`.
 *   Missing nmcli/rfkill degrades that kind to unknown.
 * - macOS: WiFi via `networksetup -getairportpower Wi-Fi`; Bluetooth via
 *   `blueutil --power` (`1` means on, install separately); VPN per service
 *   name via `scutil --nc status <name>` (connected and not disconnected).
 * - Other platforms: simulated (no publish).
 *
 * Event-driven story: none of these OSes offer a cheap always-on TS-level
 * event feed without a native binding (Windows would need WMI
 * `__InstanceModificationEvent` or `WlanRegisterNotification` via FFI, Linux
 * would need a long-lived `nmcli monitor` / D-Bus `PropertiesChanged`
 * subscription, macOS would need SystemConfiguration `SCDynamicStore`
 * callbacks). The watcher therefore polls through this provider; its
 * `notifyExternalChange` seam is where a future native/event source plugs in
 * (events drive a sync, the poll stays as fallback). See
 * net-radio-watcher.ts for intervals.
 */

import { runCommand } from './sysrun'

export interface NetRadioTargets {
    /** Windows interface names as written on buttons (ignored elsewhere). */
    wifiInterfaces: string[]
    /** VPN connection names as written on buttons (all platforms). */
    vpnNames: string[]
}

export interface NetRadioState {
    /** WiFi state per tracked interface name, or key `default` when untargeted. */
    wifi: Record<string, boolean | null>
    /** Bluetooth state, or null when unreadable on this OS. */
    bluetooth: boolean | null
    /** VPN state per tracked connection name. */
    vpn: Record<string, boolean | null>
    /** True when nothing was readable (do not publish). */
    simulated: boolean
    /** Where the reading came from (netsh/nmcli/networksetup/…/none). */
    source: string
}

export type NetRunFn = (
    cmd: string[],
    opts?: { timeoutMs?: number },
) => Promise<{ stdout: string; stderr: string; exitCode: number }>

const DEFAULT_RUN: NetRunFn = (cmd, opts) =>
    runCommand(cmd, { timeoutMs: opts?.timeoutMs ?? 15000 })

/** Windows interface name used when buttons carry no explicit one. */
export const DEFAULT_WIFI_INTERFACE = 'Wi-Fi'

/** Key used for the untargeted WiFi read (non-Windows or no interface given). */
export const DEFAULT_WIFI_KEY = 'default'

/**
 * Parse `netsh interface show interface` output into an enabled flag.
 *
 * The Admin State line decides (`Enabled`/`Habilitado` vs
 * `Disabled`/`Deshabilitado`): a whole-output substring test misfires
 * because `Disabled` contains `enabled` and `Disconnected` contains
 * `connected`. Without a recognizable Admin line it falls back to the
 * legacy substring test so unexpected outputs keep the old behavior.
 */
export function parseNetshInterfaceEnabled(stdout: string): boolean {
    const admin = String(stdout ?? '').match(/admin[^:\r\n]*:\s*([^\r\n]+)/i)?.[1]?.trim() ?? ''
    if (admin) {
        const v = admin.toLowerCase()
        // Exclude first: "disabled" contains "enabled" ("deshabilitado"
        // contains "habilitado", "disconnected" contains "connected").
        if (/^(dis|des)/.test(v)) return false
        return /enabled|habilitado|connected|conectado/i.test(v)
    }
    return /enabled|habilitado|connected|conectado/i.test(String(stdout ?? ''))
}

function normName(raw: unknown): string {
    return String(raw ?? '').trim()
}

async function readWindowsWifi(run: NetRunFn, iface: string): Promise<boolean> {
    const r = await run(['netsh', 'interface', 'show', 'interface', `name="${iface}"`])
    if (r.exitCode !== 0) throw new Error(`netsh exit ${r.exitCode}`)
    return parseNetshInterfaceEnabled(r.stdout)
}

async function readLinuxWifi(run: NetRunFn): Promise<boolean> {
    const r = await run(['nmcli', '-t', '-f', 'WIFI', 'radio'])
    if (r.exitCode !== 0) throw new Error(`nmcli exit ${r.exitCode}`)
    return /enabled|activado/i.test(r.stdout.trim())
}

async function readMacWifi(run: NetRunFn): Promise<boolean> {
    const r = await run(['networksetup', '-getairportpower', 'Wi-Fi'])
    if (r.exitCode !== 0) throw new Error(`networksetup exit ${r.exitCode}`)
    return /on/i.test(r.stdout)
}

async function readLinuxBluetooth(run: NetRunFn): Promise<boolean> {
    const r = await run(['rfkill', 'list', 'bluetooth'])
    if (r.exitCode !== 0) throw new Error(`rfkill exit ${r.exitCode}`)
    const m = r.stdout.match(/Soft blocked:\s*(yes|no)/i)
    if (m) return m[1].toLowerCase() === 'no'
    return !/blocked:\s*yes/i.test(r.stdout)
}

async function readMacBluetooth(run: NetRunFn): Promise<boolean> {
    const r = await run(['blueutil', '--power'])
    if (r.exitCode !== 0) throw new Error(`blueutil exit ${r.exitCode}`)
    return r.stdout.trim() === '1'
}

async function readWindowsBluetooth(run: NetRunFn): Promise<boolean> {
    const r = await run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', '(Get-Service -Name bthserv).Status'])
    if (r.exitCode !== 0) throw new Error(`bthserv query exit ${r.exitCode}`)
    return /running/i.test(r.stdout)
}

async function readWindowsVpn(run: NetRunFn, names: string[]): Promise<Record<string, boolean | null>> {
    const out: Record<string, boolean | null> = {}
    if (names.length === 0) return out
    // One `rasdial` listing serves every tracked name (it prints one line per
    // connected entry, exactly like the net plugin's status read).
    const r = await run(['rasdial'])
    if (r.exitCode !== 0) throw new Error(`rasdial exit ${r.exitCode}`)
    const lines = r.stdout.split('\n').map((l) => l.trim().toLowerCase())
    for (const name of names) out[name] = lines.includes(name.toLowerCase())
    return out
}

async function readLinuxVpn(run: NetRunFn, names: string[]): Promise<Record<string, boolean | null>> {
    const out: Record<string, boolean | null> = {}
    if (names.length === 0) return out
    // One `nmcli ... --active` listing serves every tracked name.
    const r = await run(['nmcli', '-t', '-f', 'NAME,TYPE', 'connection', 'show', '--active'])
    if (r.exitCode !== 0) throw new Error(`nmcli exit ${r.exitCode}`)
    const active = r.stdout.split('\n')
    for (const name of names) {
        out[name] = active.some((l) => l.split(':')[0] === name && /:vpn$/i.test(l.trim()))
    }
    return out
}

async function readMacVpn(run: NetRunFn, names: string[]): Promise<Record<string, boolean | null>> {
    const out: Record<string, boolean | null> = {}
    for (const name of names) {
        // `scutil --nc status` exits non-zero for unknown services; that
        // means "not connected", not a failure — only a spawn error is.
        const r = await run(['scutil', '--nc', 'status', name])
        out[name] = r.exitCode === 0 && /connected/i.test(r.stdout) && !/disconnected/i.test(r.stdout)
    }
    return out
}

/**
 * Read the current OS net radio state. `platform` and `run` are injectable for
 * tests (defaults: real `process.platform` + real `runCommand`).
 */
export async function readNetRadioState(
    targets: NetRadioTargets = { wifiInterfaces: [], vpnNames: [] },
    platform: string = process.platform,
    run: NetRunFn = DEFAULT_RUN,
): Promise<NetRadioState> {
    const ifaces = [...new Set((targets.wifiInterfaces ?? []).map(normName).filter(Boolean))]
    const vpns = [...new Set((targets.vpnNames ?? []).map(normName).filter(Boolean))]
    const wifi: Record<string, boolean | null> = {}
    let bluetooth: boolean | null = null
    let vpn: Record<string, boolean | null> = {}
    let source = 'none'

    if (platform === 'win32') {
        source = 'netsh+bthserv+rasdial'
        const keys = ifaces.length > 0 ? ifaces : [DEFAULT_WIFI_KEY]
        for (const key of keys) {
            const iface = key === DEFAULT_WIFI_KEY ? DEFAULT_WIFI_INTERFACE : key
            try {
                wifi[key] = await readWindowsWifi(run, iface)
            } catch {
                wifi[key] = null
            }
        }
        try {
            bluetooth = await readWindowsBluetooth(run)
        } catch {
            bluetooth = null
        }
        try {
            vpn = await readWindowsVpn(run, vpns)
        } catch {
            vpn = Object.fromEntries(vpns.map((n) => [n, null]))
        }
    } else if (platform === 'linux') {
        source = 'nmcli+rfkill'
        // The interface parameter is ignored outside Windows (single radio):
        // one read feeds every tracked name so per-interface variables stay
        // live everywhere with documented shared semantics.
        try {
            const enabled = await readLinuxWifi(run)
            for (const key of ifaces.length > 0 ? ifaces : [DEFAULT_WIFI_KEY]) wifi[key] = enabled
        } catch {
            for (const key of ifaces.length > 0 ? ifaces : [DEFAULT_WIFI_KEY]) wifi[key] = null
        }
        try {
            bluetooth = await readLinuxBluetooth(run)
        } catch {
            bluetooth = null
        }
        try {
            vpn = await readLinuxVpn(run, vpns)
        } catch {
            vpn = Object.fromEntries(vpns.map((n) => [n, null]))
        }
    } else if (platform === 'darwin') {
        source = 'networksetup+scutil+blueutil'
        try {
            const enabled = await readMacWifi(run)
            for (const key of ifaces.length > 0 ? ifaces : [DEFAULT_WIFI_KEY]) wifi[key] = enabled
        } catch {
            for (const key of ifaces.length > 0 ? ifaces : [DEFAULT_WIFI_KEY]) wifi[key] = null
        }
        try {
            bluetooth = await readMacBluetooth(run)
        } catch {
            bluetooth = null
        }
        try {
            vpn = await readMacVpn(run, vpns)
        } catch {
            vpn = Object.fromEntries(vpns.map((n) => [n, null]))
        }
    }

    const wifiKnown = Object.values(wifi).some((v) => typeof v === 'boolean')
    const vpnKnown = Object.values(vpn).some((v) => typeof v === 'boolean')
    const simulated = !wifiKnown && bluetooth == null && !vpnKnown
    return { wifi, bluetooth, vpn, simulated, source: simulated ? 'none' : source }
}
