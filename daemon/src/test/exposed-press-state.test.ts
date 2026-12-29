import { describe, test, expect } from 'bun:test'
import { extractExposedValues, applyExposedResult } from '../variables/exposed'

const prev = (_name: string) => undefined

describe('press-time state for previously dead declared variables', () => {
  test('net radios publish their real state on status and set', async () => {
    expect(extractExposedValues('net.wifi', { enabled: true }, {}, prev)).toEqual({ netWifiOn: true })
    expect(extractExposedValues('net.wifi', { enabled: false }, {}, prev)).toEqual({ netWifiOn: false })
    expect(extractExposedValues('net.bluetooth', { enabled: true }, {}, prev)).toEqual({ netBluetoothOn: true })
    expect(extractExposedValues('net.vpn', { connected: true }, {}, prev)).toEqual({ netVpnOn: true })
    expect(extractExposedValues('net.vpn', { connected: false }, {}, prev)).toEqual({ netVpnOn: false })
    expect(extractExposedValues('net.ping', { reachable: true }, {}, prev)).toEqual({ netHostReachable: true })
    // Failures carry no state: nothing is published.
    expect(extractExposedValues('net.wifi', { status: 'error' }, {}, prev)).toBeNull()
  })

  test('wled actions publish the real on flag', async () => {
    expect(extractExposedValues('wled.power', { on: true }, {}, prev)).toEqual({ wledOn: true })
    expect(extractExposedValues('wled.brightness', { on: true }, {}, prev)).toEqual({ wledOn: true })
    expect(extractExposedValues('wled.segment', { on: false }, {}, prev)).toEqual({ wledOn: false })
    expect(extractExposedValues('wled.status', { on: true, brightness: 80 }, {}, prev)).toEqual({ wledOn: true })
    // Preset carries no power state.
    expect(extractExposedValues('wled.preset' as any, { presetId: 3 }, {}, prev)).toBeNull()
  })

  test('shelly and nanoleaf publish on/state, skip null reads', async () => {
    expect(extractExposedValues('shelly.shelly', { state: 'on', on: true }, {}, prev)).toEqual({ shellyOn: true })
    expect(extractExposedValues('shelly.shelly', { state: 'off', on: false }, {}, prev)).toEqual({ shellyOn: false })
    expect(extractExposedValues('shelly.shelly', { state: 'unknown', on: null }, {}, prev)).toBeNull()
    expect(extractExposedValues('nanoleaf.nanoleaf', { state: 'on', on: true }, {}, prev)).toEqual({ nanoleafOn: true })
    expect(extractExposedValues('nanoleaf.nanoleaf', { state: 'unknown', on: null }, {}, prev)).toBeNull()
  })

  test('push-to-talk publishes the applied muted phase', async () => {
    expect(extractExposedValues('push-to-talk.mute', { muted: true }, {}, prev)).toEqual({ pttMuted: true })
    expect(extractExposedValues('push-to-talk.talk', { muted: false }, {}, prev)).toEqual({ pttMuted: false })
  })

  test('per-app writes and simulated reads publish nothing', async () => {
    // Per-app write: tunes one app, must not touch master variables.
    expect(
      extractExposedValues('audio-mixer.app-volume', { volume: 30, mute: 'true' }, { app: 'spotify.exe' }, prev),
    ).toBeNull()
    // Simulated example values (tool missing): never stored as real state.
    expect(extractExposedValues('audio-mixer.get-levels', { master: 50, muted: false, simulated: true }, {}, prev)).toBeNull()
    expect(
      extractExposedValues('audio-mixer.volume-control', { master: 50, muted: false, simulated: true }, {}, prev),
    ).toBeNull()
    expect(extractExposedValues('audio-mixer.app-volume', { applied: true }, {}, prev)).toBeNull()
    expect(extractExposedValues('multimedia.multimedia', { action: 'volumeup' }, {}, prev)).toBeNull()
  })

  test('applyExposedResult stores each new variable with bool type', async () => {
    const sets: Array<{ name: string; type?: string }> = []
    const storeLike = {
      get: () => null,
      set: (name: string, _value: unknown, opts?: { type?: string }) => {
        sets.push({ name, type: opts?.type })
      },
    }
    await applyExposedResult(storeLike as any, 'net.wifi', { enabled: true }, {})
    await applyExposedResult(storeLike as any, 'wled.power', { on: false }, {})
    await applyExposedResult(storeLike as any, 'shelly.shelly', { state: 'on', on: true }, {})
    expect(sets).toEqual([
      { name: 'netWifiOn', type: 'bool' },
      { name: 'wledOn', type: 'bool' },
      { name: 'shellyOn', type: 'bool' },
    ])
  })
})
