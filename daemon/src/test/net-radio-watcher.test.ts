import { describe, test, expect } from 'bun:test'
import {
    NetRadioWatcher,
    collectNetUsage,
    NET_ACTIVE_POLL_MS,
} from '../plugins/net-radio-watcher'
import {
    readNetRadioState,
    parseNetshInterfaceEnabled,
    DEFAULT_WIFI_KEY,
    type NetRadioState,
} from '../plugins/net-radio-provider'
import { netVpnVarFor, netWifiVarFor } from '../variables/exposed'

function fakeDb(buttons: any[]) {
    return {
        getProfiles: () => [{ id: 'p1' }],
        getPagesByProfile: () => [{ id: 'page1' }],
        getButtonsByPage: () => buttons,
    }
}

function state(partial: Partial<NetRadioState>): NetRadioState {
    return {
        wifi: {},
        bluetooth: null,
        vpn: {},
        simulated: false,
        source: 'test',
        ...partial,
    }
}

describe('net-radio provider', () => {
    test('netsh admin-state parsing ignores disabled/disconnected substrings', () => {
        expect(parseNetshInterfaceEnabled('Admin State: Enabled\nState: Connected')).toBe(true)
        expect(parseNetshInterfaceEnabled('Admin State: Disabled\nState: Disconnected')).toBe(false)
        expect(parseNetshInterfaceEnabled('Estado administrativo : Habilitado\nEstado : Conectado')).toBe(true)
        expect(parseNetshInterfaceEnabled('Estado administrativo : Deshabilitado\nEstado : Desconectado')).toBe(false)
        // Legacy fallback when no admin line is recognizable.
        expect(parseNetshInterfaceEnabled('enabled')).toBe(true)
    })

    test('net plugin status agrees with the provider on a disabled interface', async () => {
        const { NetPlugin } = await import('../plugins/net.plugin')
        const plugin = new NetPlugin({ log: () => {} } as any)
        ;(plugin as any).run = async () => ({
            stdout: 'Admin State: Disabled\nState: Disconnected',
            stderr: '',
            exitCode: 0,
        })
        const out = await plugin.getActionHandlers().get('wifi')!({ state: 'status', interface: 'Wi-Fi' }, {})
        expect(out).toMatchObject({ enabled: false })
    })

    test('windows parses netsh enabled/disabled per interface', async () => {
        const run = async (cmd: string[]) => {
            expect(cmd[0]).toBe('netsh')
            const name = cmd.find((c) => c.startsWith('name=')) ?? ''
            const enabled = name.includes('Wi-Fi')
            return {
                stdout: enabled
                    ? 'Admin State: Enabled\nState: Connected'
                    : 'Admin State: Disabled\nState: Disconnected',
                stderr: '',
                exitCode: 0,
            }
        }
        const st = await readNetRadioState(
            { wifiInterfaces: ['Wi-Fi', 'Ethernet'], vpnNames: [] },
            'win32',
            run as any,
        )
        expect(st.simulated).toBe(false)
        expect(st.source).toBe('netsh+bthserv+rasdial')
        expect(st.wifi).toEqual({ 'Wi-Fi': true, Ethernet: false })
    })

    test('windows wifi failure degrades to null, not throw', async () => {
        const run = async (cmd: string[]) => {
            if (cmd[0] === 'netsh') return { stdout: '', stderr: 'no such interface', exitCode: 1 }
            throw Object.assign(new Error('spawn powershell ENOENT'), { code: 'ENOENT' })
        }
        const st = await readNetRadioState({ wifiInterfaces: ['Wi-Fi'], vpnNames: [] }, 'win32', run as any)
        expect(st.wifi).toEqual({ 'Wi-Fi': null })
        expect(st.bluetooth).toBeNull()
    })

    test('linux parses nmcli wifi radio', async () => {
        const run = async (cmd: string[]) => {
            const joined = cmd.join(' ')
            if (joined.includes('WIFI')) return { stdout: 'enabled\n', stderr: '', exitCode: 0 }
            if (joined.includes('rfkill')) return { stdout: 'Soft blocked: no\nHard blocked: no', stderr: '', exitCode: 0 }
            throw new Error(`unexpected ${joined}`)
        }
        const st = await readNetRadioState({ wifiInterfaces: [], vpnNames: [] }, 'linux', run as any)
        expect(st.wifi).toEqual({ [DEFAULT_WIFI_KEY]: true })
        expect(st.bluetooth).toBe(true)
        expect(st.simulated).toBe(false)
    })

    test('linux rfkill soft blocked yes means off', async () => {
        const run = async (cmd: string[]) => {
            const joined = cmd.join(' ')
            if (joined.includes('WIFI')) return { stdout: 'disabled', stderr: '', exitCode: 0 }
            return { stdout: 'Soft blocked: yes', stderr: '', exitCode: 0 }
        }
        const st = await readNetRadioState({ wifiInterfaces: [], vpnNames: [] }, 'linux', run as any)
        expect(st.wifi).toEqual({ [DEFAULT_WIFI_KEY]: false })
        expect(st.bluetooth).toBe(false)
    })

    test('linux copies the single radio read to every tracked interface', async () => {
        const run = async (cmd: string[]) => {
            const joined = cmd.join(' ')
            if (joined.includes('WIFI')) return { stdout: 'enabled', stderr: '', exitCode: 0 }
            if (cmd[0] === 'rfkill') throw Object.assign(new Error('spawn rfkill ENOENT'), { code: 'ENOENT' })
            throw new Error(`unexpected ${joined}`)
        }
        const st = await readNetRadioState({ wifiInterfaces: ['Wi-Fi'], vpnNames: [] }, 'linux', run as any)
        expect(st.wifi).toEqual({ 'Wi-Fi': true })
        expect(st.bluetooth).toBeNull()
        expect(st.simulated).toBe(false)
    })

    test('macos parses networksetup and blueutil', async () => {
        const run = async (cmd: string[]) => {
            const joined = cmd.join(' ')
            if (joined.includes('getairportpower')) return { stdout: 'Wi-Fi Power (en0): On', stderr: '', exitCode: 0 }
            if (joined.includes('blueutil')) return { stdout: '1', stderr: '', exitCode: 0 }
            throw new Error(`unexpected ${joined}`)
        }
        const st = await readNetRadioState({ wifiInterfaces: [], vpnNames: [] }, 'darwin', run as any)
        expect(st.wifi).toEqual({ [DEFAULT_WIFI_KEY]: true })
        expect(st.bluetooth).toBe(true)
    })

    test('windows bluetooth follows the bthserv service state', async () => {
        const run = async (cmd: string[]) => {
            if (cmd[0] === 'netsh') return { stdout: 'Enabled', stderr: '', exitCode: 0 }
            if (cmd[0] === 'powershell.exe') return { stdout: 'Stopped', stderr: '', exitCode: 0 }
            throw new Error(`unexpected ${cmd[0]}`)
        }
        const st = await readNetRadioState({ wifiInterfaces: [], vpnNames: [] }, 'win32', run as any)
        expect(st.bluetooth).toBe(false)
    })

    test('windows vpn matches rasdial names case-insensitively', async () => {
        const run = async (cmd: string[]) => {
            if (cmd[0] === 'rasdial' && cmd.length === 1) {
                return { stdout: 'Connected to\r\nMy VPN\r\nCommand completed successfully.', stderr: '', exitCode: 0 }
            }
            if (cmd[0] === 'netsh') return { stdout: 'Enabled', stderr: '', exitCode: 0 }
            if (cmd[0] === 'powershell.exe') return { stdout: 'Running', stderr: '', exitCode: 0 }
            throw new Error(`unexpected ${cmd.join(' ')}`)
        }
        const st = await readNetRadioState({ wifiInterfaces: [], vpnNames: ['my vpn', 'Office'] }, 'win32', run as any)
        expect(st.vpn).toEqual({ 'my vpn': true, Office: false })
    })

    test('linux vpn only counts active connections of type vpn', async () => {
        const run = async (cmd: string[]) => {
            const joined = cmd.join(' ')
            if (joined.includes('WIFI')) return { stdout: 'enabled', stderr: '', exitCode: 0 }
            if (joined.includes('rfkill')) return { stdout: 'Soft blocked: no', stderr: '', exitCode: 0 }
            if (joined.includes('--active')) {
                return { stdout: 'Office:wireguard\nHome:802-11-wireless\nCorp:vpn', stderr: '', exitCode: 0 }
            }
            throw new Error(`unexpected ${joined}`)
        }
        const st = await readNetRadioState({ wifiInterfaces: [], vpnNames: ['Corp', 'Office', 'Home'] }, 'linux', run as any)
        // Office is wireguard (not reported as :vpn by this listing), Home is
        // wifi: both must read as disconnected, Corp as connected.
        expect(st.vpn).toEqual({ Corp: true, Office: false, Home: false })
    })

    test('macos vpn parses scutil status per name', async () => {
        const run = async (cmd: string[]) => {
            if (cmd[0] !== 'scutil') {
                if (cmd[0] === 'networksetup') return { stdout: 'Wi-Fi Power (en0): Off', stderr: '', exitCode: 0 }
                if (cmd[0] === 'blueutil') return { stdout: '0', stderr: '', exitCode: 0 }
                throw new Error(`unexpected ${cmd.join(' ')}`)
            }
            const name = cmd[cmd.length - 1]
            if (name === 'Corp') return { stdout: 'Connected', stderr: '', exitCode: 0 }
            if (name === 'Old') return { stdout: 'Disconnected', stderr: '', exitCode: 0 }
            return { stdout: '', stderr: 'not found', exitCode: 1 }
        }
        const st = await readNetRadioState({ wifiInterfaces: [], vpnNames: ['Corp', 'Old', 'Ghost'] }, 'darwin', run as any)
        expect(st.vpn).toEqual({ Corp: true, Old: false, Ghost: false })
    })

    test('missing tools degrade to simulated without throwing', async () => {
        const run = async () => {
            throw Object.assign(new Error('spawn nmcli ENOENT'), { code: 'ENOENT' })
        }
        const st = await readNetRadioState({ wifiInterfaces: [], vpnNames: ['Corp'] }, 'linux', run as any)
        expect(st.simulated).toBe(true)
        expect(st.source).toBe('none')
        expect(st.vpn).toEqual({ Corp: null })
    })

    test('unknown platform returns simulated', async () => {
        const st = await readNetRadioState({ wifiInterfaces: [], vpnNames: [] }, 'sunos', (async () => {
            throw new Error('should not run')
        }) as any)
        expect(st.simulated).toBe(true)
        expect(st.bluetooth).toBeNull()
    })
})

describe('net variable naming', () => {
    test('wifi and vpn names sanitize like ha vars', () => {
        expect(netWifiVarFor('Wi-Fi')).toBe('netwifi_wi_fi')
        expect(netVpnVarFor('My VPN')).toBe('netvpn_my_vpn')
        expect(netWifiVarFor('  ')).toBeNull()
        expect(netVpnVarFor(undefined)).toBeNull()
    })

    test('long names truncate to 40 chars with a hash suffix', () => {
        const long = 'a'.repeat(60)
        const w = netWifiVarFor(long)!
        const v = netVpnVarFor(long)!
        expect(w.length).toBeLessThanOrEqual(40)
        expect(v.length).toBeLessThanOrEqual(40)
        expect(w).toMatch(/^netwifi_a+_[0-9a-f]{6}$/)
        expect(v).toMatch(/^netvpn_a+_[0-9a-f]{6}$/)
    })
})

describe('collectNetUsage', () => {
    test('finds wifi/bluetooth/vpn actions with params in nested button data', () => {
        const db = fakeDb([
            { id: 'b1', data: { actions: [{ type: 'net.wifi', parameters: { interface: 'Wi-Fi', state: 'toggle' } }] } },
            {
                id: 'b2',
                data: { pressActions: { click: [{ type: 'net.vpn', parameters: { name: 'Corp' } }] } },
            },
            { id: 'b3', data: { actions: [{ type: 'net.bluetooth', parameters: { state: 'toggle' } }] } },
            { id: 'b4', data: { actions: [{ type: 'net.ping', parameters: { host: 'x' } }] } },
        ])
        expect(collectNetUsage(db)).toEqual({
            wifi: true,
            wifiInterfaces: ['Wi-Fi'],
            bluetooth: true,
            vpnNames: ['Corp'],
        })
    })

    test('nameless vpn buttons track nothing to read', () => {
        const db = fakeDb([
            { id: 'b1', data: { actions: [{ type: 'net.vpn', parameters: {} }] } },
        ])
        expect(collectNetUsage(db)).toEqual({ wifi: false, wifiInterfaces: [], bluetooth: false, vpnNames: [] })
    })

    test('empty db tracks nothing', () => {
        expect(collectNetUsage(fakeDb([]))).toEqual({ wifi: false, wifiInterfaces: [], bluetooth: false, vpnNames: [] })
    })
})

describe('NetRadioWatcher publish path', () => {
    test('syncOnce publishes globals plus per-name vars, diff only', async () => {
        const published: Array<[string, unknown, string]> = []
        let feed = state({
            wifi: { 'Wi-Fi': true },
            bluetooth: true,
            vpn: { Corp: false },
        })
        const watcher = new NetRadioWatcher({
            readState: async () => ({ ...feed, wifi: { ...feed.wifi }, vpn: { ...feed.vpn } }),
            publish: async (name, value, type) => {
                published.push([name, value, type])
            },
            autoPoll: false,
        })
        const db = fakeDb([
            { id: 'b1', data: { actions: [{ type: 'net.wifi', parameters: { interface: 'Wi-Fi' } }] } },
            { id: 'b2', data: { actions: [{ type: 'net.bluetooth', parameters: {} }] } },
            { id: 'b3', data: { actions: [{ type: 'net.vpn', parameters: { name: 'Corp' } }] } },
        ])
        await watcher.start(db as any)
        const n = await watcher.syncOnce()
        expect(n).toBe(5)
        expect(published).toEqual([
            ['netwifi_wi_fi', true, 'bool'],
            ['netWifiOn', true, 'bool'],
            ['netBluetoothOn', true, 'bool'],
            ['netvpn_corp', false, 'bool'],
            ['netVpnOn', false, 'bool'],
        ])
        // Identical feed publishes nothing (noise-safe).
        published.length = 0
        expect(await watcher.syncOnce()).toBe(0)
        expect(published).toEqual([])
        // External change: user disables wifi in the OS settings.
        feed = state({ wifi: { 'Wi-Fi': false }, bluetooth: true, vpn: { Corp: false } })
        expect(await watcher.syncOnce()).toBe(2)
        expect(published).toEqual([
            ['netwifi_wi_fi', false, 'bool'],
            ['netWifiOn', false, 'bool'],
        ])
        watcher.stop()
    })

    test('vpn per-name isolation: a second vpn changing touches only its own var', async () => {
        const published: Array<[string, unknown, string]> = []
        let feed = state({ vpn: { Alpha: true, Beta: false } })
        const watcher = new NetRadioWatcher({
            readState: async () => ({ ...feed, vpn: { ...feed.vpn } }),
            publish: async (n, v, t) => {
                published.push([n, v, t])
            },
            autoPoll: false,
        })
        const db = fakeDb([
            { id: 'b1', data: { actions: [{ type: 'net.vpn', parameters: { name: 'Alpha' } }] } },
            { id: 'b2', data: { actions: [{ type: 'net.vpn', parameters: { name: 'Beta' } }] } },
        ])
        await watcher.start(db as any)
        await watcher.syncOnce()
        published.length = 0
        // Only Beta connects; Alpha is untouched. The legacy global follows
        // the primary (Alpha, alphabetically first), so it stays put.
        feed = state({ vpn: { Alpha: true, Beta: true } })
        expect(await watcher.syncOnce()).toBe(1)
        expect(published).toEqual([['netvpn_beta', true, 'bool']])
        watcher.stop()
    })

    test('legacy global follows the primary name deterministically', async () => {
        const published: Array<[string, unknown, string]> = []
        const watcher = new NetRadioWatcher({
            readState: async () => state({ vpn: { Beta: true, Alpha: false } }),
            publish: async (n, v, t) => {
                published.push([n, v, t])
            },
            autoPoll: false,
        })
        const db = fakeDb([
            { id: 'b1', data: { actions: [{ type: 'net.vpn', parameters: { name: 'Beta' } }] } },
            { id: 'b2', data: { actions: [{ type: 'net.vpn', parameters: { name: 'Alpha' } }] } },
        ])
        await watcher.start(db as any)
        await watcher.syncOnce()
        // Primary is Alpha (sorted first): legacy carries Alpha's value even
        // though Beta was tracked first in scan order.
        expect(published).toContainEqual(['netVpnOn', false, 'bool'])
        watcher.stop()
    })

    test('unknown (null) reads are never published', async () => {
        const published: Array<[string, unknown, string]> = []
        const watcher = new NetRadioWatcher({
            readState: async () => state({ wifi: { 'Wi-Fi': null }, bluetooth: null, vpn: { Corp: null } }),
            publish: async (n, v, t) => {
                published.push([n, v, t])
            },
            autoPoll: false,
        })
        await watcher.start(
            fakeDb([
                { id: 'b1', data: { actions: [{ type: 'net.wifi', parameters: { interface: 'Wi-Fi' } }] } },
                { id: 'b2', data: { actions: [{ type: 'net.bluetooth', parameters: {} }] } },
                { id: 'b3', data: { actions: [{ type: 'net.vpn', parameters: { name: 'Corp' } }] } },
            ]) as any,
        )
        expect(await watcher.syncOnce()).toBe(0)
        expect(published).toEqual([])
        const st = watcher.getStatus()
        expect(st.lastError).toMatch(/unreadable/)
        expect(st.pollMs).toBeGreaterThan(NET_ACTIVE_POLL_MS)
        watcher.stop()
    })

    test('partial reads publish what is known without backing off', async () => {
        const published: Array<[string, unknown, string]> = []
        const watcher = new NetRadioWatcher({
            // Bluetooth tool missing (null) while wifi reads fine.
            readState: async () => state({ wifi: { [DEFAULT_WIFI_KEY]: true }, bluetooth: null, vpn: {} }),
            publish: async (n, v, t) => {
                published.push([n, v, t])
            },
            autoPoll: false,
        })
        await watcher.start(
            fakeDb([
                { id: 'b1', data: { actions: [{ type: 'net.wifi', parameters: {} }] } },
                { id: 'b2', data: { actions: [{ type: 'net.bluetooth', parameters: {} }] } },
            ]) as any,
        )
        expect(await watcher.syncOnce()).toBe(1)
        expect(published).toEqual([['netWifiOn', true, 'bool']])
        expect(watcher.getStatus().lastError).toBeNull()
        expect(watcher.getStatus().pollMs).toBe(NET_ACTIVE_POLL_MS)
        watcher.stop()
    })

    test('untargeted wifi publishes the legacy global only', async () => {
        const published: Array<[string, unknown, string]> = []
        const watcher = new NetRadioWatcher({
            readState: async () => state({ wifi: { [DEFAULT_WIFI_KEY]: false } }),
            publish: async (n, v, t) => {
                published.push([n, v, t])
            },
            autoPoll: false,
        })
        await watcher.start(fakeDb([{ id: 'b1', data: { actions: [{ type: 'net.wifi', parameters: {} }] } }]) as any)
        expect(await watcher.syncOnce()).toBe(1)
        expect(published).toEqual([['netWifiOn', false, 'bool']])
        watcher.stop()
    })

    test('no tracked buttons stays idle (zero cost)', async () => {
        let reads = 0
        const watcher = new NetRadioWatcher({
            readState: async () => {
                reads++
                return state({ wifi: { [DEFAULT_WIFI_KEY]: true } })
            },
            autoPoll: false,
        })
        await watcher.start(fakeDb([]) as any)
        expect(watcher.getStatus().trackedWifi).toBe(false)
        expect(watcher.getStatus().active).toBe(false)
        expect(await watcher.syncOnce()).toBe(0)
        expect(reads).toBe(0)
        watcher.stop()
    })

    test('buttons added later are picked up by a tracking refresh', async () => {
        const published: Array<[string, unknown, string]> = []
        const watcher = new NetRadioWatcher({
            readState: async () => state({ bluetooth: true }),
            publish: async (n, v, t) => {
                published.push([n, v, t])
            },
            autoPoll: false,
        })
        const buttons: any[] = []
        const db = {
            getProfiles: () => [{ id: 'p1' }],
            getPagesByProfile: () => [{ id: 'page1' }],
            getButtonsByPage: () => buttons,
        }
        await watcher.start(db as any)
        expect(watcher.getStatus().trackedBluetooth).toBe(false)
        buttons.push({ id: 'b1', data: { actions: [{ type: 'net.bluetooth', parameters: {} }] } })
        watcher.refreshTrackedAndEnsure()
        expect(watcher.getStatus().trackedBluetooth).toBe(true)
        expect(await watcher.syncOnce()).toBe(1)
        expect(published).toEqual([['netBluetoothOn', true, 'bool']])
        watcher.stop()
    })

    test('read errors back off and never throw', async () => {
        const watcher = new NetRadioWatcher({
            readState: async () => {
                throw new Error('nmcli missing')
            },
            autoPoll: false,
        })
        await watcher.start(fakeDb([{ id: 'b1', data: { actions: [{ type: 'net.bluetooth', parameters: {} }] } }]) as any)
        expect(await watcher.syncOnce()).toBe(0)
        const st = watcher.getStatus()
        expect(st.lastError).toMatch(/nmcli missing/)
        expect(st.pollMs).toBeGreaterThan(NET_ACTIVE_POLL_MS)
        watcher.stop()
    })

    test('store comparison converges when a press wrote without the OS changing', async () => {
        const published: Array<[string, unknown, string]> = []
        const store = new Map<string, unknown>()
        const watcher = new NetRadioWatcher({
            readState: async () => state({ bluetooth: false }),
            publish: async (n, v, t) => {
                published.push([n, v, t])
                store.set(n, v)
            },
            readStore: (n) => store.get(n),
            autoPoll: false,
        })
        await watcher.start(fakeDb([{ id: 'b1', data: { actions: [{ type: 'net.bluetooth', parameters: {} }] } }]) as any)
        // Watcher publishes the OS state (off).
        expect(await watcher.syncOnce()).toBe(1)
        // A press writes on to the store without the watcher seeing it
        // (press-time path); the OS still reports off.
        store.set('netBluetoothOn', true)
        published.length = 0
        // The watcher compares against the store and republishes reality.
        expect(await watcher.syncOnce()).toBe(1)
        expect(published).toEqual([['netBluetoothOn', false, 'bool']])
        watcher.stop()
    })

    test('notifyExternalChange triggers an immediate sync', async () => {
        const published: Array<[string, unknown, string]> = []
        let feed = state({ vpn: { Corp: false } })
        const watcher = new NetRadioWatcher({
            readState: async () => ({ ...feed, vpn: { ...feed.vpn } }),
            publish: async (n, v, t) => {
                published.push([n, v, t])
            },
            autoPoll: false,
        })
        await watcher.start(fakeDb([{ id: 'b1', data: { actions: [{ type: 'net.vpn', parameters: { name: 'Corp' } }] } }]) as any)
        await watcher.syncOnce()
        published.length = 0
        feed = state({ vpn: { Corp: true } })
        await watcher.notifyExternalChange()
        expect(published).toContainEqual(['netvpn_corp', true, 'bool'])
        expect(published).toContainEqual(['netVpnOn', true, 'bool'])
        watcher.stop()
    })
})

describe('press-time exposed values for net radio', () => {
    test('wifi press publishes the legacy global without params', async () => {
        const { extractExposedValues } = await import('../variables/exposed')
        const prev = (_name: string) => undefined
        expect(extractExposedValues('net.wifi', { enabled: true }, {}, prev)).toEqual({ netWifiOn: true })
    })

    test('wifi press with interface publishes the per-interface variable too', async () => {
        const { extractExposedValues } = await import('../variables/exposed')
        const prev = (_name: string) => undefined
        expect(extractExposedValues('net.wifi', { enabled: false }, { interface: 'Wi-Fi' }, prev)).toEqual({
            netWifiOn: false,
            netwifi_wi_fi: false,
        })
    })

    test('vpn press with name publishes the per-vpn variable too', async () => {
        const { extractExposedValues } = await import('../variables/exposed')
        const prev = (_name: string) => undefined
        expect(extractExposedValues('net.vpn', { connected: true }, { name: 'Corp' }, prev)).toEqual({
            netVpnOn: true,
            netvpn_corp: true,
        })
    })

    test('bluetooth press publishes the global', async () => {
        const { extractExposedValues } = await import('../variables/exposed')
        const prev = (_name: string) => undefined
        expect(extractExposedValues('net.bluetooth', { enabled: true }, {}, prev)).toEqual({ netBluetoothOn: true })
    })

    test('press without a real read publishes nothing (watcher fills the gap)', async () => {
        const { extractExposedValues } = await import('../variables/exposed')
        const prev = (_name: string) => undefined
        expect(extractExposedValues('net.wifi', { applied: true }, {}, prev)).toBeNull()
        expect(extractExposedValues('net.vpn', { applied: true }, { name: 'Corp' }, prev)).toBeNull()
    })
})
