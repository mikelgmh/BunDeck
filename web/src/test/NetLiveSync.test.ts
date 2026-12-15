import { describe, it, expect, beforeEach } from 'vitest'
import {
  availableVarsOf,
  presetsForAction,
  netWifiVarFor,
  netVpnVarFor,
  netWifiStateVarFor,
  netVpnStateVarFor,
} from '../composables/useExposedVariables'
import { vars, upsertRemoteVar, getVar } from '../composables/useVars'

beforeEach(() => {
  vars.value = []
})

describe('net live sync (watcher → variable.changed → button)', () => {
  it('daemon radio writes merge into the local store like variable.changed', async () => {
    // Simulates what useStreamDeck does on WS `variable.changed`:
    // daemon VariableStore → broadcast → upsertRemoteVar.
    upsertRemoteVar('netWifiOn', true, 'bool')
    upsertRemoteVar('netBluetoothOn', false, 'bool')
    upsertRemoteVar('netVpnOn', false, 'bool')
    expect(getVar('netWifiOn')?.v).toBe(true)
    expect(getVar('netBluetoothOn')?.v).toBe(false)
    expect(getVar('netVpnOn')?.v).toBe(false)
    // External change: user disables WiFi in the OS settings → watcher
    // publishes again. The button flips without a press or reload.
    upsertRemoteVar('netWifiOn', false, 'bool')
    upsertRemoteVar('netvpn_corp', true, 'bool')
    expect(getVar('netWifiOn')?.v).toBe(false)
    expect(getVar('netvpn_corp')?.v).toBe(true)
  })

  it('per-name variables follow the daemon naming rule', () => {
    expect(netWifiVarFor('Wi-Fi')).toBe('netwifi_wi_fi')
    expect(netVpnVarFor('My VPN')).toBe('netvpn_my_vpn')
    expect(netWifiVarFor('  ')).toBeNull()
    expect(netVpnVarFor(undefined)).toBeNull()
    expect(netWifiStateVarFor(undefined)).toBe('netWifiOn')
    expect(netVpnStateVarFor('Corp')).toBe('netvpn_corp')
    const longWifi = netWifiVarFor('a'.repeat(60))!
    const longVpn = netVpnVarFor('a'.repeat(60))!
    expect(longWifi.length).toBeLessThanOrEqual(40)
    expect(longVpn.length).toBeLessThanOrEqual(40)
  })

  it('net buttons list their live vars, including the per-name one', () => {
    upsertRemoteVar('netWifiOn', true, 'bool')
    upsertRemoteVar('netwifi_wi_fi', true, 'bool')
    const wifiNames = availableVarsOf({
      actions: [{ type: 'net.wifi', parameters: { interface: 'Wi-Fi', state: 'toggle' } }],
    }).map((v) => v.name)
    expect(wifiNames).toContain('netWifiOn')
    expect(wifiNames).toContain('netwifi_wi_fi')

    const vpnNames = availableVarsOf({
      actions: [{ type: 'net.vpn', parameters: { name: 'Corp', state: 'toggle' } }],
    }).map((v) => v.name)
    expect(vpnNames).toContain('netVpnOn')
    expect(vpnNames).toContain('netvpn_corp')

    const btNames = availableVarsOf({
      actions: [{ type: 'net.bluetooth', parameters: { state: 'toggle' } }],
    }).map((v) => v.name)
    expect(btNames).toContain('netBluetoothOn')
  })

  it('presets offer on/off pairs for wifi, bluetooth and vpn', () => {
    const wifi = presetsForAction('net.wifi', { interface: 'Wi-Fi' })
    expect(wifi).toHaveLength(1)
    expect(wifi[0].varName).toBe('netwifi_wi_fi')
    expect(wifi[0].on.cond).toBe('netwifi_wi_fi')
    expect(wifi[0].off.cond).toBe('netwifi_wi_fi == falso')
    expect(wifi[0].on.icon).toBe('Wifi')
    expect(wifi[0].off.icon).toBe('WifiOff')
    expect(wifi[0].on.titleKey).toBe('bd.presetWifiOn')

    // Without an interface the legacy global is used.
    const wifiGlobal = presetsForAction('net.wifi', {})
    expect(wifiGlobal).toHaveLength(1)
    expect(wifiGlobal[0].varName).toBe('netWifiOn')

    const bt = presetsForAction('net.bluetooth', {})
    expect(bt).toHaveLength(1)
    expect(bt[0].varName).toBe('netBluetoothOn')
    expect(bt[0].on.icon).toBe('Bluetooth')
    expect(bt[0].off.icon).toBe('BluetoothOff')

    const vpn = presetsForAction('net.vpn', { name: 'Corp' })
    expect(vpn).toHaveLength(1)
    expect(vpn[0].varName).toBe('netvpn_corp')
    expect(vpn[0].on.icon).toBe('ShieldCheck')
    expect(vpn[0].off.icon).toBe('ShieldOff')
  })
})
