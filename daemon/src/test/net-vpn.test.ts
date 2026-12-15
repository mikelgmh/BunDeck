/**
 * net-vpn.test.ts — Real VPN discovery + conditional status (no real hardware).
 *
 * Covers the pure parsers in `plugins/net-vpn.ts` plus the NetPlugin
 * VPN status/control paths with an injected `run` stub:
 * - rasdial empty (EN/ES "No connections"/"No hay conexiones") vs entries
 * - netbird status variants (Connected/Disconnected, 0/10 peers, JSON)
 * - Get-VpnConnection JSON + NetAdapter Up/Down filtering
 * - classify target (netbird/nordvpn/native) and NordVPN status parse
 * - net.vpn status reflects NetBird/NordVPN (netVpnOn wiring input)
 * - net.vpn-list aggregates all visible sources, never throws when tools miss
 * - toggle graceful errors in English for missing CLIs
 */
import { describe, test, expect } from 'bun:test'
import {
  classifyVpnTarget,
  filterVpnAdapters,
  isVpnAdapter,
  parseGetVpnConnectionJson,
  parseNetAdapterJson,
  parseNetbirdStatus,
  parseNetbirdStatusJson,
  parseNetbirdStatusText,
  parseNordvpnStatus,
  parseRasdialConnected,
  parseRasdialList,
} from '../plugins/net-vpn'
import { NetPlugin } from '../plugins/net.plugin'
import { readNetRadioState } from '../plugins/net-radio-provider'

function memCtx() {
  const store = new Map<string, string>()
  return {
    log: () => {},
    getSetting: (k: string) => store.get(k) ?? null,
    setSetting: (k: string, v: string) => { store.set(k, v) },
    deleteSetting: (k: string) => { store.delete(k) },
  }
}

/** NetPlugin with scripted `run` responses keyed by command prefix.
 * The stubs below simulate the Windows owner-PC shape (rasdial +
 * powershell Get-NetAdapter/Get-VpnConnection), so the platform seam is
 * pinned to win32: hermetic on Linux/macOS CI instead of branching on the
 * real runner OS. Pass another platform to cover other code paths. */
function rigged(routes: Array<{ match: (cmd: string[]) => boolean; stdout?: string | ((cmd: string[]) => string); stderr?: string; exitCode?: number; throwsMissing?: string }>, platform: NodeJS.Platform = 'win32') {
  const plugin = new NetPlugin(memCtx() as any)
  ;(plugin as any).currentPlatform = () => platform
  const calls: string[][] = []
  ;(plugin as any).run = async (cmd: string[]) => {
    calls.push(cmd)
    for (const r of routes) {
      if (r.match(cmd)) {
        if (r.throwsMissing) {
          const e = new Error(`No se encontró el comando "${r.throwsMissing}"`) as any
          e.code = 'COMMAND_NOT_FOUND'
          throw e
        }
        const stdout = typeof r.stdout === 'function' ? (r.stdout as (cmd: string[]) => string)(cmd) : (r.stdout ?? '')
        return { stdout, stderr: r.stderr ?? '', exitCode: r.exitCode ?? 0 }
      }
    }
    return { stdout: '', stderr: '', exitCode: 0 }
  }
  const h = plugin.getActionHandlers()
  return { plugin, h, calls }
}

const isRasdial = (cmd: string[]) => cmd[0] === 'rasdial' && cmd.length === 1
const isNetbirdStatus = (cmd: string[]) => cmd[0] === 'netbird' && cmd[1] === 'status'
const isNetbirdUpDown = (cmd: string[]) => cmd[0] === 'netbird' && (cmd[1] === 'up' || cmd[1] === 'down')
const isPowershell = (cmd: string[]) => cmd[0] === 'powershell.exe'

describe('parseRasdialList', () => {
  test('empty variants (EN/ES) yield []', () => {
    expect(parseRasdialList('No connections\nCommand completed successfully.')).toEqual([])
    expect(parseRasdialList('No hay conexiones\r\nComando completado correctamente.')).toEqual([])
    expect(parseRasdialList('')).toEqual([])
    expect(parseRasdialList('Connected to\nCommand completed successfully.')).toEqual([])
  })
  test('entries are returned trimmed', () => {
    expect(parseRasdialList('Connected to\n  Corp VPN\nCommand completed successfully.')).toEqual(['Corp VPN'])
    expect(parseRasdialList('A\nB\nCommand completed successfully.')).toEqual(['A', 'B'])
  })
  test('spanish/english completion lines are noise, never entries', () => {
    expect(parseRasdialList('No hay conexiones\nEl comando se completó correctamente.')).toEqual([])
    expect(parseRasdialList('No connections\nThe command completed successfully.')).toEqual([])
  })
  test('connected check is case-insensitive exact', () => {
    expect(parseRasdialConnected('Corp VPN\nCommand completed successfully.', 'corp vpn')).toBe(true)
    expect(parseRasdialConnected('Corp VPN\nCommand completed successfully.', 'Corp')).toBe(false)
  })
})

describe('parseNetbirdStatus', () => {
  const CONNECTED = [
    'OS: linux/amd64',
    'Management: Connected',
    'Signal: Connected',
    'NetBird IP: 100.119.62.6/16',
    'Peers count: 2/3 Connected',
  ].join('\n')
  test('human text: management+signal connected, 0/10 peers', () => {
    const s = parseNetbirdStatusText(['Management: Connected', 'Signal: Connected', 'Peers count: 0/10 Connected'].join('\n'))
    expect(s).toMatchObject({ managementConnected: true, signalConnected: true, connected: true, peersConnected: 0, peersTotal: 10 })
  })
  test('human text: signal down means disconnected', () => {
    const s = parseNetbirdStatusText(['Management: Connected', 'Signal: Disconnected', 'Peers count: 0/10 Connected'].join('\n'))
    expect(s.connected).toBe(false)
    expect(s.signalConnected).toBe(false)
  })
  test('combined parse handles the owner-machine shape', () => {
    const s = parseNetbirdStatus(['Management: Connected', 'Signal: Connected', 'Peers count: 0/10 Connected'].join('\n'))
    expect(s.connected).toBe(true)
  })
  test('full sample keeps the IP', () => {
    expect(parseNetbirdStatus(CONNECTED).ip).toBe('100.119.62.6/16')
  })
  test('JSON variant tolerant', () => {
    const s = parseNetbirdStatusJson(JSON.stringify({ management: { connected: true }, signal: { connected: true } }))
    expect(s?.connected).toBe(true)
    expect(parseNetbirdStatusJson('not json')).toBeNull()
  })
})

describe('windows discovery parsers', () => {
  test('Get-VpnConnection JSON: name + ConnectionStatus', () => {
    const rows = parseGetVpnConnectionJson(JSON.stringify([
      { Name: 'Corp', ConnectionStatus: 'Connected' },
      { Name: 'Lab', ConnectionStatus: 'Disconnected' },
    ]))
    expect(rows).toEqual([
      { name: 'Corp', connected: true },
      { name: 'Lab', connected: false },
    ])
    expect(parseGetVpnConnectionJson(JSON.stringify({ Name: 'Solo', ConnectionStatus: 'Connected' }))).toEqual([
      { name: 'Solo', connected: true },
    ])
    expect(parseGetVpnConnectionJson('garbage')).toEqual([])
  })
  test('NetAdapter JSON: Up/Down + VPN filter (NordLynx/wt0)', () => {
    const adapters = parseNetAdapterJson(JSON.stringify([
      { Name: 'NordLynx', InterfaceDescription: 'NordLynx Tunnel', Status: 'Up' },
      { Name: 'wt0', InterfaceDescription: 'Wintun Userspace Tunnel', Status: 'Up' },
      { Name: 'Ethernet', InterfaceDescription: 'Intel Ethernet', Status: 'Up' },
      { Name: 'wg0', InterfaceDescription: 'WireGuard Tunnel', Status: 'Down' },
    ]))
    expect(adapters).toHaveLength(4)
    expect(adapters[0]).toMatchObject({ name: 'NordLynx', up: true })
    expect(adapters[3]).toMatchObject({ name: 'wg0', up: false })
    const vpn = filterVpnAdapters(adapters)
    expect(vpn.map((a) => a.name).sort()).toEqual(['NordLynx', 'wg0', 'wt0'])
    expect(isVpnAdapter('Ethernet', 'Intel Ethernet')).toBe(false)
    expect(isVpnAdapter('wt0', 'Wintun Userspace Tunnel')).toBe(true)
  })
  test('classify + nordvpn status parse', () => {
    expect(classifyVpnTarget('NetBird')).toBe('netbird')
    expect(classifyVpnTarget('wt0')).toBe('netbird')
    expect(classifyVpnTarget('NordVPN')).toBe('nordvpn')
    expect(classifyVpnTarget('NordLynx')).toBe('nordvpn')
    expect(classifyVpnTarget('Corp')).toBe('native')
    expect(parseNordvpnStatus('Status: Connected')).toBe(true)
    expect(parseNordvpnStatus('Status: Not connected')).toBe(false)
    expect(parseNordvpnStatus('You are disconnected')).toBe(false)
  })
})

describe('net.vpn status reflects real app state', () => {
  test('NetBird status true even when rasdial is empty', async () => {
    const { h } = rigged([
      { match: isRasdial, stdout: 'No hay conexiones\n' },
      { match: isNetbirdStatus, stdout: 'Management: Connected\nSignal: Connected\nPeers count: 0/10 Connected\n' },
      { match: isPowershell, stdout: '[]' },
    ])
    const out = await h.get('vpn')!({ name: 'NetBird', state: 'status' }, {})
    expect(out).toMatchObject({ method: 'netbird', connected: true })
  })
  test('NetBird status false when signal down', async () => {
    const { h } = rigged([
      { match: isRasdial, stdout: 'No hay conexiones\n' },
      { match: isNetbirdStatus, stdout: 'Management: Connected\nSignal: Disconnected\n' },
      { match: isPowershell, stdout: '[]' },
    ])
    const out = await h.get('vpn')!({ name: 'netbird', state: 'status' }, {})
    expect(out.connected).toBe(false)
  })
  test('NordVPN status via NordLynx adapter Up when CLI missing', async () => {
    const { h: h2, calls } = rigged([
      { match: isRasdial, stdout: 'No hay conexiones\nEl comando se completó correctamente.\n' },
      { match: (c) => c[0] === 'nordvpn', throwsMissing: 'nordvpn' },
      { match: (c) => c[0].endsWith('nordvpn.exe'), throwsMissing: 'nordvpn' },
      { match: isPowershell, stdout: JSON.stringify([{ Name: 'NordLynx', InterfaceDescription: 'NordLynx Tunnel', Status: 'Up' }]) },
    ])
    const out = await h2.get('vpn')!({ name: 'NordVPN', state: 'status' }, {})
    expect(out.connected).toBe(true)
    expect(String(out.details)).toMatch(/NordLynx/i)
    // Regression (live 2026-12-15): the Windows CLI has no `status`
    // subcommand (`nordvpn status` exits 0 with empty output), so status must
    // never consult it — the adapter is the signal.
    expect(calls.some((c) => c.join(' ') === 'nordvpn status')).toBe(false)
  })
  test('NordVPN toggle without CLI fails gracefully in English', async () => {
    const { h } = rigged([
      { match: isRasdial, stdout: 'No hay conexiones\n' },
      { match: (c) => c[0] === 'nordvpn', throwsMissing: 'nordvpn' },
      { match: (c) => c[0].endsWith('nordvpn.exe'), throwsMissing: 'nordvpn' },
      { match: isPowershell, stdout: JSON.stringify([{ Name: 'NordLynx', InterfaceDescription: 'NordLynx Tunnel', Status: 'Up' }]) },
    ])
    await expect(h.get('vpn')!({ name: 'NordVPN', state: 'connect' }, {})).rejects.toThrow(/NordVPN.*CLI/i)
  })
  test('NetBird toggle uses up/down CLI', async () => {
    const { h, calls } = rigged([
      { match: isRasdial, stdout: 'No hay conexiones\n' },
      { match: isNetbirdStatus, stdout: 'Management: Disconnected\nSignal: Disconnected\n' },
      { match: isNetbirdUpDown, stdout: '' },
      { match: isPowershell, stdout: '[]' },
    ])
    const out = await h.get('vpn')!({ name: 'NetBird', state: 'connect' }, {})
    expect(out).toMatchObject({ method: 'netbird', state: 'connect', applied: true })
    expect(calls.some((c) => c.join(' ') === 'netbird up')).toBe(true)
  })
})

describe('readNetRadioState follows app VPNs (watcher input)', () => {
  test('windows NetBird name follows netbird status, not rasdial', async () => {
    const run = async (cmd: string[]) => {
      if (cmd[0] === 'rasdial') return { stdout: 'No hay conexiones\n', stderr: '', exitCode: 0 }
      if (cmd[0] === 'netbird') return { stdout: 'Management: Connected\nSignal: Connected\n', stderr: '', exitCode: 0 }
      if (cmd[0] === 'powershell.exe') return { stdout: '[]', stderr: '', exitCode: 0 }
      return { stdout: '', stderr: '', exitCode: 0 }
    }
    const s = await readNetRadioState({ wifiInterfaces: [], vpnNames: ['NetBird'] }, 'win32', run as any)
    expect(s.vpn['NetBird']).toBe(true)
    expect(s.simulated).toBe(false)
  })
  test('windows NordVPN name falls back to NordLynx adapter Up', async () => {
    const run = async (cmd: string[]) => {
      if (cmd[0] === 'rasdial') return { stdout: 'No hay conexiones\n', stderr: '', exitCode: 0 }
      if (cmd[0] === 'nordvpn') {
        const e = new Error('missing') as any
        e.code = 'COMMAND_NOT_FOUND'
        throw e
      }
      if (cmd[0] === 'powershell.exe' && cmd.join(' ').includes('Get-NetAdapter')) {
        return { stdout: JSON.stringify([{ Name: 'NordLynx', InterfaceDescription: 'NordLynx Tunnel', Status: 'Up' }]), stderr: '', exitCode: 0 }
      }
      if (cmd[0] === 'powershell.exe') return { stdout: '[]', stderr: '', exitCode: 0 }
      return { stdout: '', stderr: '', exitCode: 0 }
    }
    const s = await readNetRadioState({ wifiInterfaces: [], vpnNames: ['NordVPN'] }, 'win32', run as any)
    expect(s.vpn['NordVPN']).toBe(true)
  })
})

describe('net.vpn-list aggregates without throwing', () => {  test('owner-PC shape: empty rasdial + netbird connected + NordLynx Up', async () => {
    const { h } = rigged([
      { match: isRasdial, stdout: 'No hay conexiones\n' },
      {
        match: isPowershell,
        stdout: (cmd) => cmd.join(' ').includes('Get-NetAdapter')
          ? JSON.stringify([
            { Name: 'NordLynx', InterfaceDescription: 'NordLynx Tunnel', Status: 'Up' },
            { Name: 'wt0', InterfaceDescription: 'Wintun Userspace Tunnel', Status: 'Up' },
            { Name: 'Ethernet', InterfaceDescription: 'Intel Ethernet', Status: 'Up' },
          ])
          : '[]',
      },
      { match: isNetbirdStatus, stdout: 'Management: Connected\nSignal: Connected\nPeers count: 0/10 Connected\n' },
      { match: (c) => c[0] === 'nordvpn', throwsMissing: 'nordvpn' },
      { match: (c) => c[0].endsWith('nordvpn.exe'), throwsMissing: 'nordvpn' },
    ])
    const out = await h.get('vpn-list')!({}, {})
    expect(out.count).toBeGreaterThanOrEqual(2)
    const names = (out.vpns as any[]).map((v) => v.name)
    expect(names).toContain('NetBird')
    expect(names).toContain('NordVPN')
    expect(out.vpns.find((v: any) => v.name === 'NetBird')).toMatchObject({ connected: true })
  })
  test('all tools missing degrades to empty list + notes on every platform (never throws)', async () => {
    for (const platform of ['win32', 'linux', 'darwin'] as const) {
      const plugin = new NetPlugin(memCtx() as any)
      ;(plugin as any).currentPlatform = () => platform
      ;(plugin as any).run = async () => {
        const e = new Error('No se encontró el comando "x"') as any
        e.code = 'COMMAND_NOT_FOUND'
        throw e
      }
      const out = await plugin.getActionHandlers().get('vpn-list')!({}, {})
      expect(out.vpns).toEqual([])
      expect(out.notes.length).toBeGreaterThan(0)
    }
  })
})
