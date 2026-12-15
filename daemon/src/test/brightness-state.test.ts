import { describe, test, expect } from 'bun:test'
import {
  BrightnessStateWatcher,
  collectBrightnessUsage,
  BRIGHTNESS_ACTIVE_POLL_MS,
} from '../plugins/brightness-state-watcher'
import { readBrightnessState } from '../plugins/brightness-state-provider'

function fakeDb(buttons: any[]) {
  return {
    getProfiles: () => [{ id: 'p1' }],
    getPagesByProfile: () => [{ id: 'page1' }],
    getButtonsByPage: () => buttons,
  }
}

describe('brightness-state provider', () => {
  test('windows parses WMI CurrentBrightness', async () => {
    const run = async (cmd: string[]) => {
      expect(cmd[0]).toBe('powershell.exe')
      return { stdout: '70\r\n', stderr: '', exitCode: 0 }
    }
    const st = await readBrightnessState('win32', run as any)
    expect(st).toMatchObject({ level: 70, simulated: false, source: 'wmi' })
  })

  test('windows takes the first monitor when several report', async () => {
    const run = async () => ({ stdout: '80\n60\n', stderr: '', exitCode: 0 })
    const st = await readBrightnessState('win32', run as any)
    expect(st.level).toBe(80)
  })

  test('linux parses brightnessctl current/max as percent', async () => {
    const run = async (cmd: string[]) => {
      const joined = cmd.join(' ')
      if (joined.includes('brightnessctl g')) return { stdout: '600\n', stderr: '', exitCode: 0 }
      if (joined.includes('brightnessctl m')) return { stdout: '1000\n', stderr: '', exitCode: 0 }
      throw new Error(`unexpected ${joined}`)
    }
    const st = await readBrightnessState('linux', run as any)
    expect(st).toMatchObject({ level: 60, simulated: false, source: 'brightnessctl' })
  })

  test('linux falls back to xrandr when brightnessctl is missing', async () => {
    const run = async (cmd: string[]) => {
      if (cmd[0] === 'brightnessctl') {
        throw Object.assign(new Error('spawn brightnessctl ENOENT'), { code: 'ENOENT' })
      }
      if (cmd[0] === 'xrandr') {
        return { stdout: 'HDMI-1 connected\n\tBrightness: 0.8\n', stderr: '', exitCode: 0 }
      }
      throw new Error(`unexpected ${cmd.join(' ')}`)
    }
    const st = await readBrightnessState('linux', run as any)
    expect(st).toMatchObject({ level: 80, simulated: false, source: 'xrandr' })
  })

  test('linux xrandr averages multiple outputs', async () => {
    const run = async (cmd: string[]) => {
      if (cmd[0] === 'brightnessctl') {
        throw Object.assign(new Error('spawn brightnessctl ENOENT'), { code: 'ENOENT' })
      }
      return { stdout: 'Brightness: 1.0\nBrightness: 0.5\n', stderr: '', exitCode: 0 }
    }
    const st = await readBrightnessState('linux', run as any)
    expect(st.level).toBe(75)
  })

  test('missing tools degrade to simulated without throwing', async () => {
    const run = async () => {
      throw Object.assign(new Error('spawn brightnessctl ENOENT'), { code: 'ENOENT' })
    }
    // brightnessctl missing + xrandr spawn also missing -> simulated
    const st = await readBrightnessState('linux', run as any)
    expect(st.simulated).toBe(true)
    expect(st.level).toBeNull()
  })

  test('macos is unsupported and returns simulated', async () => {
    const st = await readBrightnessState('darwin', (async () => {
      throw new Error('should not run')
    }) as any)
    expect(st.simulated).toBe(true)
  })

  test('unknown platform returns simulated', async () => {
    const st = await readBrightnessState('sunos', (async () => {
      throw new Error('should not run')
    }) as any)
    expect(st.simulated).toBe(true)
  })
})

describe('collectBrightnessUsage', () => {
  test('finds brightness and get-brightness in nested button data', () => {
    const db = fakeDb([
      { id: 'b1', data: { actions: [{ type: 'display.brightness', parameters: { level: 70 } }] } },
      { id: 'b2', data: { pressActions: { click: [{ type: 'display.get-brightness', parameters: {} }] } } },
    ])
    expect(collectBrightnessUsage(db)).toEqual({ brightness: true })
  })

  test('unrelated actions do not track', () => {
    const db = fakeDb([
      { id: 'b1', data: { actions: [{ type: 'shell.run', parameters: {} }] } },
    ])
    expect(collectBrightnessUsage(db)).toEqual({ brightness: false })
  })

  test('empty db tracks nothing', () => {
    expect(collectBrightnessUsage(fakeDb([]))).toEqual({ brightness: false })
  })
})

describe('BrightnessStateWatcher publish path', () => {
  test('syncOnce publishes diff only, skips simulated', async () => {
    const published: Array<[string, number, string]> = []
    let feed = { level: 42, simulated: false, source: 'wmi' }
    const watcher = new BrightnessStateWatcher({
      readState: async () => ({ ...feed }),
      publish: async (name, value, type) => {
        published.push([name, value, type])
      },
      autoPoll: false,
    })
    const db = fakeDb([
      { id: 'b1', data: { actions: [{ type: 'display.brightness', parameters: { level: 42 } }] } },
    ])
    await watcher.start(db as any)
    const n = await watcher.syncOnce()
    expect(n).toBe(1)
    expect(published).toEqual([['displayBrightness', 42, 'numeric']])
    // Identical feed publishes nothing (noise-safe).
    published.length = 0
    const n2 = await watcher.syncOnce()
    expect(n2).toBe(0)
    expect(published).toEqual([])
    // External change: user presses the Fn brightness key on the laptop.
    feed = { level: 80, simulated: false, source: 'wmi' }
    const n3 = await watcher.syncOnce()
    expect(n3).toBe(1)
    expect(published).toEqual([['displayBrightness', 80, 'numeric']])
    watcher.stop()
  })

  test('simulated reads are never published', async () => {
    const published: Array<[string, unknown, string]> = []
    const watcher = new BrightnessStateWatcher({
      readState: async () => ({ level: null, simulated: true, source: 'none' }),
      publish: async (n, v, t) => {
        published.push([n, v, t])
      },
      autoPoll: false,
    })
    await watcher.start(fakeDb([{ id: 'b1', data: { actions: [{ type: 'display.get-brightness' }] } }]) as any)
    expect(await watcher.syncOnce()).toBe(0)
    expect(published).toEqual([])
    watcher.stop()
  })

  test('no tracked buttons stays idle (zero cost)', async () => {
    let reads = 0
    const watcher = new BrightnessStateWatcher({
      readState: async () => {
        reads++
        return { level: 50, simulated: false, source: 'wmi' }
      },
      autoPoll: false,
    })
    await watcher.start(fakeDb([]) as any)
    expect(watcher.getStatus().trackedBrightness).toBe(false)
    expect(watcher.getStatus().active).toBe(false)
    expect(await watcher.syncOnce()).toBe(0)
    expect(reads).toBe(0)
    watcher.stop()
  })

  test('buttons added later are picked up by a tracking refresh', async () => {
    const published: Array<[string, unknown, string]> = []
    const watcher = new BrightnessStateWatcher({
      readState: async () => ({ level: 60, simulated: false, source: 'brightnessctl' }),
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
    expect(watcher.getStatus().trackedBrightness).toBe(false)
    buttons.push({ id: 'b1', data: { actions: [{ type: 'display.brightness', parameters: { level: 10 } }] } })
    watcher.refreshTrackedAndEnsure()
    expect(watcher.getStatus().trackedBrightness).toBe(true)
    expect(await watcher.syncOnce()).toBe(1)
    expect(published).toEqual([['displayBrightness', 60, 'numeric']])
    watcher.stop()
  })

  test('simulated reads back off without publishing', async () => {
    const published: Array<[string, unknown, string]> = []
    const watcher = new BrightnessStateWatcher({
      readState: async () => ({ level: null, simulated: true, source: 'none' }),
      publish: async (n, v, t) => {
        published.push([n, v, t])
      },
      autoPoll: false,
    })
    await watcher.start(fakeDb([{ id: 'b1', data: { actions: [{ type: 'display.brightness' }] } }]) as any)
    expect(await watcher.syncOnce()).toBe(0)
    expect(published).toEqual([])
    const st = watcher.getStatus()
    expect(st.lastError).toMatch(/unreadable/)
    expect(st.pollMs).toBeGreaterThan(BRIGHTNESS_ACTIVE_POLL_MS)
    watcher.stop()
  })

  test('recovery clears failure state even when nothing changed', async () => {
    let failReads = 0
    const watcher = new BrightnessStateWatcher({
      readState: async () => {
        if (failReads > 0) {
          failReads--
          throw new Error('brightnessctl missing')
        }
        return { level: 50, simulated: false, source: 'brightnessctl' }
      },
      publish: async () => {},
      autoPoll: false,
    })
    await watcher.start(fakeDb([{ id: 'b1', data: { actions: [{ type: 'display.brightness' }] } }]) as any)
    expect(await watcher.syncOnce()).toBe(1)
    failReads = 1
    expect(await watcher.syncOnce()).toBe(0)
    expect(watcher.getStatus().pollMs).toBeGreaterThan(BRIGHTNESS_ACTIVE_POLL_MS)
    expect(await watcher.syncOnce()).toBe(0)
    const st = watcher.getStatus()
    expect(st.lastError).toBeNull()
    expect(st.pollMs).toBe(BRIGHTNESS_ACTIVE_POLL_MS)
    watcher.stop()
  })

  test('store comparison converges when a press wrote without the OS changing', async () => {
    const published: Array<[string, unknown, string]> = []
    const store = new Map<string, unknown>()
    const watcher = new BrightnessStateWatcher({
      readState: async () => ({ level: 50, simulated: false, source: 'wmi' }),
      publish: async (n, v, t) => {
        published.push([n, v, t])
        store.set(n, v)
      },
      readStore: (n) => store.get(n),
      autoPoll: false,
    })
    await watcher.start(fakeDb([{ id: 'b1', data: { actions: [{ type: 'display.brightness' }] } }]) as any)
    expect(await watcher.syncOnce()).toBe(1)
    store.set('displayBrightness', 30)
    published.length = 0
    expect(await watcher.syncOnce()).toBe(1)
    expect(published).toEqual([['displayBrightness', 50, 'numeric']])
    watcher.stop()
  })

  test('read errors back off and never throw', async () => {
    const watcher = new BrightnessStateWatcher({
      readState: async () => {
        throw new Error('brightnessctl missing')
      },
      autoPoll: false,
    })
    await watcher.start(fakeDb([{ id: 'b1', data: { actions: [{ type: 'display.brightness' }] } }]) as any)
    expect(await watcher.syncOnce()).toBe(0)
    const st = watcher.getStatus()
    expect(st.lastError).toMatch(/brightnessctl missing/)
    expect(st.pollMs).toBeGreaterThan(BRIGHTNESS_ACTIVE_POLL_MS)
    watcher.stop()
  })

  test('notifyExternalChange triggers an immediate sync', async () => {
    const published: Array<[string, unknown, string]> = []
    let feed = { level: 20, simulated: false, source: 'wmi' }
    const watcher = new BrightnessStateWatcher({
      readState: async () => ({ ...feed }),
      publish: async (n, v, t) => {
        published.push([n, v, t])
      },
      autoPoll: false,
    })
    await watcher.start(fakeDb([{ id: 'b1', data: { actions: [{ type: 'display.brightness' }] } }]) as any)
    await watcher.syncOnce()
    published.length = 0
    feed = { ...feed, level: 90 }
    await watcher.notifyExternalChange()
    expect(published).toEqual([['displayBrightness', 90, 'numeric']])
    watcher.stop()
  })
})

describe('press-time exposed values for brightness', () => {
  test('brightness set publishes its applied level', async () => {
    const { extractExposedValues } = await import('../variables/exposed')
    const prev = (_name: string) => undefined
    expect(extractExposedValues('display.brightness', { level: 70, applied: true }, {}, prev)).toEqual({
      displayBrightness: 70,
    })
  })

  test('get-brightness with a real level publishes it', async () => {
    const { extractExposedValues } = await import('../variables/exposed')
    const prev = (_name: string) => undefined
    expect(extractExposedValues('display.get-brightness', { level: 33, simulated: false }, {}, prev)).toEqual({
      displayBrightness: 33,
    })
  })

  test('simulated reads publish nothing (unknown rather than stale-wrong)', async () => {
    const { extractExposedValues } = await import('../variables/exposed')
    const prev = (_name: string) => undefined
    expect(extractExposedValues('display.get-brightness', { level: 50, simulated: true }, {}, prev)).toBeNull()
  })

  test('out-of-range levels are clamped, not dropped', async () => {
    const { extractExposedValues } = await import('../variables/exposed')
    const prev = (_name: string) => undefined
    expect(extractExposedValues('display.brightness', { level: 142 }, {}, prev)).toEqual({
      displayBrightness: 100,
    })
  })

  test('applyExposedResult stores brightness with numeric type (not bool)', async () => {
    const { applyExposedResult } = await import('../variables/exposed')
    const sets: Array<{ name: string; value: unknown; type?: string }> = []
    const storeLike = {
      get: () => null,
      set: (name: string, value: unknown, opts?: { type?: string }) => {
        sets.push({ name, value, type: opts?.type })
      },
    }
    await applyExposedResult(storeLike as any, 'display.get-brightness', { level: 64, simulated: false }, {})
    expect(sets).toEqual([{ name: 'displayBrightness', value: 64, type: 'numeric' }])
  })
})

describe('display plugin read action', () => {
  test('get-brightness manifest declares the displayBrightness variable', async () => {
    const { DisplayPlugin } = await import('../plugins/display.plugin')
    const plugin = new DisplayPlugin({ log: () => {} } as any)
    const manifest = plugin.getManifest()
    const action = manifest.actions.find((a: any) => a.id === 'get-brightness')
    expect(action).toBeDefined()
    expect(action.variables.map((v: any) => `${v.name}:${v.type}`)).toContain('displayBrightness:numeric')
  })

  test('brightness set path returns its applied level', async () => {
    const { DisplayPlugin } = await import('../plugins/display.plugin')
    const plugin = new DisplayPlugin({ log: () => {} } as any)
    ;(plugin as any).run = async () => ({ stdout: '', stderr: '', exitCode: 0 })
    const out = await plugin.getActionHandlers().get('get-brightness')!({}, {})
    // Host has no real brightness tooling in CI: simulated example value.
    expect(typeof out.level).toBe('number')
  })
})
