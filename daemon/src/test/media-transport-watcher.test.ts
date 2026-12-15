import { describe, test, expect } from 'bun:test'
import {
  AudioStateWatcher,
  collectAudioUsage,
  AUDIO_ACTIVE_POLL_MS,
} from '../plugins/audio-state-watcher'

function fakeDb(buttons: any[]) {
  return {
    getProfiles: () => [{ id: 'p1' }],
    getPagesByProfile: () => [{ id: 'page1' }],
    getButtonsByPage: () => buttons,
  }
}

function multimediaButton(action?: string) {
  const parameters = action === undefined ? {} : { action }
  return { id: `b-${action ?? 'default'}`, data: { actions: [{ type: 'multimedia.multimedia', parameters }] } }
}

describe('collectAudioUsage transport tracking', () => {
  test('transport ops track playing (play/pause/playpause/stop)', () => {
    for (const op of ['play', 'pause', 'playpause', 'stop']) {
      expect(collectAudioUsage(fakeDb([multimediaButton(op)]))).toEqual({
        master: true, mic: false, transport: true, focus: false,
      })
    }
  })

  test('missing action defaults to playpause: transport tracked', () => {
    expect(collectAudioUsage(fakeDb([multimediaButton()]))).toEqual({
      master: true, mic: false, transport: true, focus: false,
    })
  })

  test('navigation/volume/mute ops track master but not transport', () => {
    for (const op of ['mute', 'next', 'previous', 'volumeup', 'volumedown']) {
      expect(collectAudioUsage(fakeDb([multimediaButton(op)]))).toEqual({
        master: true, mic: false, transport: false, focus: false,
      })
    }
  })

  test('non-multimedia boards track no transport', () => {
    const db = fakeDb([
      { id: 'b1', data: { actions: [{ type: 'audio-mixer.get-levels', parameters: {} }] } },
    ])
    expect(collectAudioUsage(db)).toEqual({ master: true, mic: false, transport: false, focus: false })
  })
})

describe('AudioStateWatcher transport publish path', () => {
  test('external play outside BunDeck publishes multimediaPlaying (diff only)', async () => {
    const published: Array<[string, boolean | number, string]> = []
    let playing: boolean | null = false
    const watcher = new AudioStateWatcher({
      readState: async () => ({ master: 50, muted: false, micMuted: null, simulated: false, source: 'coreaudio' }),
      readTransport: async () => ({ playing, simulated: false, source: 'smtc' }),
      publish: async (name, value, type) => {
        published.push([name, value, type])
      },
      autoPoll: false,
    })
    await watcher.start(fakeDb([multimediaButton('playpause')]) as any)
    expect(watcher.getStatus().trackedTransport).toBe(true)
    expect(watcher.getStatus().transportSource).toBeNull()

    // First sync publishes the full known state (volume + mute + playing).
    const n = await watcher.syncOnce()
    expect(n).toBe(3)
    expect(published).toContainEqual(['multimediaPlaying', false, 'bool'])
    expect(watcher.getStatus().transportSource).toBe('smtc')

    // Identical feed publishes nothing (noise-safe).
    published.length = 0
    expect(await watcher.syncOnce()).toBe(0)
    expect(published).toEqual([])

    // External change: user presses play on the keyboard media key.
    // BunDeck sent nothing; the OS transport flipped to Playing.
    playing = true
    expect(await watcher.syncOnce()).toBe(1)
    expect(published).toEqual([['multimediaPlaying', true, 'bool']])
    watcher.stop()
  })

  test('unknown transport is skipped, never published as stale-wrong', async () => {
    const published: Array<[string, unknown, string]> = []
    const watcher = new AudioStateWatcher({
      readState: async () => ({ master: 50, muted: false, micMuted: null, simulated: false, source: 'pactl' }),
      readTransport: async () => ({ playing: null, simulated: false, source: 'playerctl' }),
      publish: async (n, v, t) => {
        published.push([n, v, t])
      },
      autoPoll: false,
    })
    await watcher.start(fakeDb([multimediaButton('play')]) as any)
    // Audio publishes; playing:null publishes nothing.
    expect(await watcher.syncOnce()).toBe(2)
    expect(published.map((p) => p[0]).sort()).toEqual(['multimediaMuted', 'multimediaVolume'])
    expect(watcher.getStatus().lastError).toBeNull()
    watcher.stop()
  })

  test('simulated transport (macOS / missing playerctl) never publishes', async () => {
    const published: Array<[string, unknown, string]> = []
    const watcher = new AudioStateWatcher({
      readState: async () => ({ master: 50, muted: false, micMuted: null, simulated: false, source: 'osascript' }),
      readTransport: async () => ({ playing: null, simulated: true, source: 'none' }),
      publish: async (n, v, t) => {
        published.push([n, v, t])
      },
      autoPoll: false,
    })
    await watcher.start(fakeDb([multimediaButton('playpause')]) as any)
    expect(await watcher.syncOnce()).toBe(2)
    expect(published.every((p) => p[0] !== 'multimediaPlaying')).toBe(true)
    // Audio was real, so no failure state from the missing transport read.
    expect(watcher.getStatus().lastError).toBeNull()
    watcher.stop()
  })

  test('mute-only board never spawns the transport read', async () => {
    let audioReads = 0
    let transportReads = 0
    const watcher = new AudioStateWatcher({
      readState: async () => {
        audioReads++
        return { master: 50, muted: false, micMuted: null, simulated: false, source: 'pactl' }
      },
      readTransport: async () => {
        transportReads++
        return { playing: true, simulated: false, source: 'playerctl' }
      },
      publish: async () => {},
      autoPoll: false,
    })
    // `mute` tracks master but not transport: no SMTC/playerctl spawn.
    await watcher.start(fakeDb([multimediaButton('mute')]) as any)
    expect(watcher.getStatus().trackedMaster).toBe(true)
    expect(watcher.getStatus().trackedTransport).toBe(false)
    await watcher.syncOnce()
    expect(audioReads).toBe(1)
    expect(transportReads).toBe(0)
    watcher.stop()
  })

  test('store comparison converges when a press wrote without the OS changing', async () => {
    const published: Array<[string, unknown, string]> = []
    const store = new Map<string, unknown>()
    const watcher = new AudioStateWatcher({
      readState: async () => ({ master: 50, muted: false, micMuted: null, simulated: false, source: 'coreaudio' }),
      readTransport: async () => ({ playing: true, simulated: false, source: 'smtc' }),
      publish: async (n, v, t) => {
        published.push([n, v, t])
        store.set(n, v)
      },
      readStore: (n) => store.get(n),
      autoPoll: false,
    })
    await watcher.start(fakeDb([multimediaButton('playpause')]) as any)
    expect(await watcher.syncOnce()).toBe(3)
    // A press toggles the stored value without the OS changing
    // (optimistic playpause); the OS still reports Playing.
    store.set('multimediaPlaying', false)
    published.length = 0
    expect(await watcher.syncOnce()).toBe(1)
    expect(published).toEqual([['multimediaPlaying', true, 'bool']])
    watcher.stop()
  })

  test('transport read throwing never crashes the tick', async () => {
    const published: Array<[string, unknown, string]> = []
    const watcher = new AudioStateWatcher({
      readState: async () => ({ master: 50, muted: false, micMuted: null, simulated: false, source: 'pactl' }),
      readTransport: async () => {
        throw new Error('playerctl hung')
      },
      publish: async (n, v, t) => {
        published.push([n, v, t])
      },
      autoPoll: false,
    })
    await watcher.start(fakeDb([multimediaButton('play')]) as any)
    // Audio still publishes; the transport explosion is swallowed.
    expect(await watcher.syncOnce()).toBe(2)
    expect(watcher.getStatus().lastError).toBeNull()
    watcher.stop()
  })

  test('audio failure still lets transport publish', async () => {
    const published: Array<[string, unknown, string]> = []
    const watcher = new AudioStateWatcher({
      readState: async () => {
        throw new Error('pactl missing')
      },
      readTransport: async () => ({ playing: true, simulated: false, source: 'playerctl' }),
      publish: async (n, v, t) => {
        published.push([n, v, t])
      },
      autoPoll: false,
    })
    await watcher.start(fakeDb([multimediaButton('playpause')]) as any)
    expect(await watcher.syncOnce()).toBe(1)
    expect(published).toEqual([['multimediaPlaying', true, 'bool']])
    // The transport read was real, so the audio failure backoff clears.
    expect(watcher.getStatus().lastError).toBeNull()
    expect(watcher.getStatus().pollMs).toBe(AUDIO_ACTIVE_POLL_MS)
    watcher.stop()
  })

  test('both sides unreadable backs off without publishing', async () => {
    const published: Array<[string, unknown, string]> = []
    const watcher = new AudioStateWatcher({
      readState: async () => ({ master: null, muted: null, micMuted: null, simulated: true, source: 'none' }),
      readTransport: async () => ({ playing: null, simulated: true, source: 'none' }),
      publish: async (n, v, t) => {
        published.push([n, v, t])
      },
      autoPoll: false,
    })
    await watcher.start(fakeDb([multimediaButton('play')]) as any)
    expect(await watcher.syncOnce()).toBe(0)
    expect(published).toEqual([])
    const st = watcher.getStatus()
    expect(st.lastError).toMatch(/unreadable/)
    expect(st.pollMs).toBeGreaterThan(AUDIO_ACTIVE_POLL_MS)
    watcher.stop()
  })

  test('notifyExternalChange triggers an immediate transport sync', async () => {
    const published: Array<[string, unknown, string]> = []
    let playing: boolean | null = false
    const watcher = new AudioStateWatcher({
      readState: async () => ({ master: 50, muted: false, micMuted: null, simulated: false, source: 'coreaudio' }),
      readTransport: async () => ({ playing, simulated: false, source: 'smtc' }),
      publish: async (n, v, t) => {
        published.push([n, v, t])
      },
      autoPoll: false,
    })
    await watcher.start(fakeDb([multimediaButton('pause')]) as any)
    await watcher.syncOnce()
    published.length = 0
    // External pause -> play flip lands via the event seam, not the poll.
    playing = true
    await watcher.notifyExternalChange()
    expect(published).toEqual([['multimediaPlaying', true, 'bool']])
    watcher.stop()
  })
})
