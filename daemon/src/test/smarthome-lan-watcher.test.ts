import { describe, test, expect } from 'bun:test'
import {
  SmartHomeLanWatcher,
  collectSmartHomeTargets,
  basePollMsFor,
  parseHueEventLine,
  parseShellyNotifyMessage,
  SMART_HOME_FAST_POLL_MS,
  SMART_HOME_SLOW_POLL_MS,
  SMART_HOME_MAX_BACKOFF_MS,
} from '../plugins/smarthome-lan-watcher'

function fakeDb(buttons: any[]) {
  return {
    getProfiles: () => [{ id: 'p1' }],
    getPagesByProfile: () => [{ id: 'page1' }],
    getButtonsByPage: () => buttons,
  }
}

const BTN = {
  tuya: { id: 'b1', data: { actions: [{ type: 'tuya.device', parameters: { deviceId: 'dev1' } }] } },
  tapo: { id: 'b2', data: { actions: [{ type: 'tapo.device', parameters: { deviceIp: '192.168.1.50' } }] } },
  hue: { id: 'b3', data: { actions: [{ type: 'hue-extra.toggle', parameters: { bridgeIp: '192.168.1.2', apiKey: 'k', lightId: '1' } }] } },
  govee: { id: 'b4', data: { actions: [{ type: 'govee.toggle', parameters: { device: 'AA:BB', model: 'H6159' } }] } },
  wled: { id: 'b5', data: { actions: [{ type: 'wled.power', parameters: { host: '192.168.1.60' } }] } },
  shelly: { id: 'b6', data: { actions: [{ type: 'shelly.shelly', parameters: { host: '192.168.1.52' } }] } },
  nanoleaf: { id: 'b7', data: { actions: [{ type: 'nanoleaf.nanoleaf', parameters: { host: '192.168.1.51' } }] } },
}

describe('smart-home poll intervals', () => {
  test('LAN reads poll every 15 s, cloud/login-heavy reads every 30 s', () => {
    expect(basePollMsFor('hue')).toBe(SMART_HOME_FAST_POLL_MS)
    expect(basePollMsFor('wled')).toBe(SMART_HOME_FAST_POLL_MS)
    expect(basePollMsFor('shelly')).toBe(SMART_HOME_FAST_POLL_MS)
    expect(basePollMsFor('nanoleaf')).toBe(SMART_HOME_FAST_POLL_MS)
    expect(basePollMsFor('tuya')).toBe(SMART_HOME_SLOW_POLL_MS)
    expect(basePollMsFor('tapo')).toBe(SMART_HOME_SLOW_POLL_MS)
    expect(basePollMsFor('govee')).toBe(SMART_HOME_SLOW_POLL_MS)
    expect(SMART_HOME_FAST_POLL_MS).toBe(15_000)
    expect(SMART_HOME_SLOW_POLL_MS).toBe(30_000)
  })
})

describe('collectSmartHomeTargets', () => {
  test('finds one target per device with the legacy *On variable', () => {
    const targets = collectSmartHomeTargets(fakeDb(Object.values(BTN)))
    expect(targets).toHaveLength(7)
    const byVar = new Map(targets.map((t) => [t.varName, t.integration]))
    expect(byVar.get('tuyaOn')).toBe('tuya')
    expect(byVar.get('tapoOn')).toBe('tapo')
    expect(byVar.get('hueOn')).toBe('hue')
    expect(byVar.get('goveeOn')).toBe('govee')
    expect(byVar.get('wledOn')).toBe('wled')
    expect(byVar.get('shellyOn')).toBe('shelly')
    expect(byVar.get('nanoleafOn')).toBe('nanoleaf')
  })

  test('dedupes two buttons driving the same device', () => {
    const db = fakeDb([
      { id: 'a', data: { actions: [{ type: 'wled.power', parameters: { host: '192.168.1.60' } }] } },
      { id: 'b', data: { actions: [{ type: 'wled.status', parameters: { host: '192.168.1.60' } }] } },
    ])
    expect(collectSmartHomeTargets(db)).toHaveLength(1)
  })

  test('empty db tracks nothing (zero cost)', () => {
    expect(collectSmartHomeTargets(fakeDb([]))).toEqual([])
  })
})

describe('SmartHomeLanWatcher poll/diff/backoff', () => {
  test('syncDue publishes on change, skips when unchanged (diff-only)', async () => {
    const published: Array<[string, boolean]> = []
    let feed: boolean | null = false
    const watcher = new SmartHomeLanWatcher({
      readers: { wled: async () => feed },
      publish: async (name, value) => { published.push([name, value]) },
      autoPoll: false,
      sleep: async () => {},
    })
    await watcher.start(fakeDb([BTN.wled]) as any)
    expect(await watcher.syncDue(1_000)).toBe(1)
    expect(published).toEqual([['wledOn', false]])
    published.length = 0
    // Identical poll publishes nothing (no WS churn).
    expect(await watcher.syncDue(20_000)).toBe(0)
    expect(published).toEqual([])
    // External toggle: physical switch turned the strip on.
    feed = true
    expect(await watcher.syncDue(40_000)).toBe(1)
    expect(published).toEqual([['wledOn', true]])
    watcher.stop()
  })

  test('unknown (null) states publish nothing and do not back off', async () => {
    const published: Array<[string, boolean]> = []
    const watcher = new SmartHomeLanWatcher({
      readers: { shelly: async () => null },
      publish: async (name, value) => { published.push([name, value]) },
      autoPoll: false,
      sleep: async () => {},
    })
    await watcher.start(fakeDb([BTN.shelly]) as any)
    expect(await watcher.syncDue(1_000)).toBe(0)
    expect(published).toEqual([])
    const [t] = watcher.getTargets()
    expect(t.failures).toBe(0)
    expect(t.lastValue).toBeUndefined()
    watcher.stop()
  })

  test('unreachable hosts back off exponentially and recover', async () => {
    let fail = true
    const watcher = new SmartHomeLanWatcher({
      readers: {
        hue: async () => {
          if (fail) throw new Error('fetch failed: ECONNREFUSED')
          return true
        },
      },
      publish: async () => {},
      autoPoll: false,
      sleep: async () => {},
    })
    await watcher.start(fakeDb([BTN.hue]) as any)
    const [t] = watcher.getTargets()
    // First failure: next poll pushed by 2x base (30 s for the 15 s lane).
    expect(await watcher.syncDue(0)).toBe(0)
    expect(t.failures).toBe(1)
    expect(t.nextDue).toBe(2 * 15_000)
    // Still failing while backed off: syncDue skips it (no LAN hammering).
    expect(await watcher.syncDue(16_000)).toBe(0)
    expect(t.failures).toBe(1)
    // Recovery clears the failure state and re-arms the base interval.
    fail = false
    expect(await watcher.syncDue(31_000)).toBe(1)
    expect(t.failures).toBe(0)
    expect(t.lastValue).toBe(true)
    expect(t.nextDue).toBe(31_000 + 15_000)
    const st = watcher.getStatus()
    expect(st.failures).toBe(0)
    watcher.stop()
  })

  test('backoff caps at the 120 s ceiling', async () => {
    const watcher = new SmartHomeLanWatcher({
      readers: { govee: async () => { throw new Error('fetch failed') } },
      autoPoll: false,
      sleep: async () => {},
    })
    await watcher.start(fakeDb([BTN.govee]) as any)
    const [t] = watcher.getTargets()
    let now = 0
    for (let i = 0; i < 6; i++) {
      now = t.nextDue
      await watcher.syncTarget(t, now)
    }
    expect(t.nextDue - now).toBe(SMART_HOME_MAX_BACKOFF_MS)
    watcher.stop()
  })

  test('converges when a press wrote the variable without the device changing', async () => {
    const published: Array<[string, boolean]> = []
    const store = new Map<string, unknown>()
    const watcher = new SmartHomeLanWatcher({
      readers: { tapo: async () => true },
      publish: async (name, value) => {
        published.push([name, value])
        store.set(name, value)
      },
      readStore: (name) => store.get(name),
      autoPoll: false,
      sleep: async () => {},
    })
    await watcher.start(fakeDb([BTN.tapo]) as any)
    expect(await watcher.syncDue(0)).toBe(1)
    // A press writes false without the device changing…
    store.set('tapoOn', false)
    published.length = 0
    // …the watcher compares against the store and republishes reality.
    expect(await watcher.syncDue(40_000)).toBe(1)
    expect(published).toEqual([['tapoOn', true]])
    watcher.stop()
  })

  test('read errors never throw out of syncTarget', async () => {
    const watcher = new SmartHomeLanWatcher({
      readers: { tuya: async () => { throw new Error('boom') } },
      autoPoll: false,
      sleep: async () => {},
    })
    await watcher.start(fakeDb([BTN.tuya]) as any)
    const [t] = watcher.getTargets()
    await expect(watcher.syncTarget(t, 0)).resolves.toBe(false)
    expect(watcher.getStatus().lastError).toMatch(/tuya/)
    watcher.stop()
  })
})

describe('SmartHomeLanWatcher push paths (Hue SSE + Shelly WS)', () => {
  test('parseHueEventLine extracts on/off, ignores unrelated frames', () => {
    expect(parseHueEventLine(JSON.stringify([{ id: '1', on: { on: true } }]), '1')).toBe(true)
    expect(parseHueEventLine(JSON.stringify({ events: [{ id: '1', on: { on: false } }] }), '1')).toBe(false)
    expect(parseHueEventLine(JSON.stringify([{ id: '2', on: { on: true } }]), '1')).toBeNull()
    expect(parseHueEventLine('not json', '1')).toBeNull()
  })

  test('parseShellyNotifyMessage extracts relay output, ignores other frames', () => {
    expect(parseShellyNotifyMessage(JSON.stringify({ method: 'NotifyStatus', params: { 'switch:0': { output: true } } }), 0)).toBe(true)
    expect(parseShellyNotifyMessage(JSON.stringify({ method: 'NotifyStatus', params: { 'switch:1': { output: false } } }), 0)).toBeNull()
    expect(parseShellyNotifyMessage(JSON.stringify({ method: 'NotifyFullStatus', params: {} }), 0)).toBeNull()
    expect(parseShellyNotifyMessage('garbage', 0)).toBeNull()
  })

  test('handlePushEvent publishes immediately and skips unknown', async () => {
    const published: Array<[string, boolean]> = []
    const watcher = new SmartHomeLanWatcher({
      publish: async (name, value) => { published.push([name, value]) },
      autoPoll: false,
      sleep: async () => {},
    })
    await watcher.start(fakeDb([BTN.shelly]) as any)
    const [t] = watcher.getTargets()
    expect(await watcher.handlePushEvent(t.key, true)).toBe(true)
    expect(published).toEqual([['shellyOn', true]])
    // Unknown push event: ignored, never published as stale-wrong.
    expect(await watcher.handlePushEvent(t.key, null)).toBe(false)
    expect(published).toHaveLength(1)
    // Unknown device key: ignored.
    expect(await watcher.handlePushEvent('shelly:nope', true)).toBe(false)
    watcher.stop()
  })

  test('push-connected Hue/Shelly devices skip polling (fallback only when down)', async () => {
    let polls = 0
    const watcher = new SmartHomeLanWatcher({
      readers: { hue: async () => { polls++; return true } },
      pushFactories: { hueSubscribe: () => ({ close: () => {} }) },
      autoPoll: false,
      sleep: async () => {},
    })
    await watcher.start(fakeDb([BTN.hue]) as any)
    expect(watcher.getStatus().pushConnected.hue).toBe(1)
    expect(await watcher.syncDue(0)).toBe(0)
    expect(polls).toBe(0)
    watcher.stop()
  })
})

describe('widget/state path: *On variables flip on external toggles', () => {
  test('every integration publishes its legacy *On variable name', async () => {
    const published = new Map<string, boolean>()
    const readers: any = {}
    for (const k of ['tuya', 'tapo', 'hue', 'govee', 'wled', 'shelly', 'nanoleaf'] as const) {
      readers[k] = async () => true
    }
    const watcher = new SmartHomeLanWatcher({
      readers,
      publish: async (name, value) => { published.set(name, value) },
      autoPoll: false,
      sleep: async () => {},
    })
    await watcher.start(fakeDb(Object.values(BTN)) as any)
    const n = await watcher.syncDue(0)
    expect(n).toBe(7)
    for (const name of ['tuyaOn', 'tapoOn', 'hueOn', 'goveeOn', 'wledOn', 'shellyOn', 'nanoleafOn']) {
      expect(published.get(name)).toBe(true)
    }
    watcher.stop()
  })
})
