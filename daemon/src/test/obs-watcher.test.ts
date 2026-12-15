import { describe, test, expect, afterEach } from 'bun:test'
import {
  ObsEventWatcher,
  collectObsUsage,
  obsComputeAuth,
  obsReconnectDelayMs,
  OBS_WATCH_SUBSCRIPTIONS,
  OBS_VAR_STREAMING,
  OBS_VAR_RECORDING,
  OBS_VAR_MUTED,
} from '../plugins/obs-watcher'
import { VariableStore, setVariableStore, resetVariableStore } from '../variables/store'
import { EventBus } from '../events/bus'

class FakeSocket {
  onopen: ((ev?: any) => void) | null = null
  onmessage: ((ev: any) => void) | null = null
  onerror: ((ev?: any) => void) | null = null
  onclose: ((ev?: any) => void) | null = null
  sent: any[] = []
  closed = false
  constructor(public url: string) {}
  send(data: string): void {
    this.sent.push(JSON.parse(data))
  }
  close(): void {
    this.closed = true
  }
  serverSend(obj: any): void {
    this.onmessage?.({ data: JSON.stringify(obj) })
  }
  serverClose(code = 1000): void {
    this.onclose?.({ code })
  }
}

const flush = () => new Promise<void>((r) => setTimeout(r, 5))

function fakeDb(buttons: any[], settings: Record<string, string> = {}) {
  return {
    getProfiles: () => [{ id: 'p1' }],
    getPagesByProfile: () => [{ id: 'page1' }],
    getButtonsByPage: () => buttons,
    getSetting: (key: string) => settings[key] ?? null,
  }
}

const streamBtn = (extra: any = {}) => ({
  id: 'b-stream',
  data: { actions: [{ type: 'obs.stream', parameters: { action: 'toggle', ...extra } }] },
})
const recordBtn = () => ({
  id: 'b-record',
  data: { actions: [{ type: 'obs.record', parameters: { action: 'toggle' } }] },
})
const muteBtn = (source: string) => ({
  id: `b-mute-${source}`,
  data: { actions: [{ type: 'obs.mute', parameters: { source } }] },
})

interface Setup {
  watcher: ObsEventWatcher
  published: Array<[string, boolean]>
  unknownMarks: Array<[string, boolean]>
  sockets: FakeSocket[]
  settings: { host: string; port: number; password?: string } | null
}

function setup(
  buttons: any[],
  opts: {
    settings?: { host: string; port: number; password?: string } | null
    dbSettings?: Record<string, string>
    readStore?: (name: string) => unknown
    createSocket?: (url: string) => FakeSocket
    throwOnConnect?: boolean
  } = {},
): Setup {
  const published: Array<[string, boolean]> = []
  const unknownMarks: Array<[string, boolean]> = []
  const sockets: FakeSocket[] = []
  const settings = opts.settings === undefined ? { host: '127.0.0.1', port: 4455 } : opts.settings
  const watcher = new ObsEventWatcher({
    getSettings: opts.dbSettings ? undefined : () => settings,
    publish: async (name, value) => {
      published.push([name, value])
    },
    markUnknown: async (name, unknown) => {
      unknownMarks.push([name, unknown])
    },
    readStore: opts.readStore,
    createSocket: opts.throwOnConnect
      ? () => {
          throw new Error('connect ECONNREFUSED')
        }
      : (url) => {
          if (opts.createSocket) {
            const s = opts.createSocket(url)
            sockets.push(s)
            return s
          }
          const s = new FakeSocket(url)
          sockets.push(s)
          return s
        },
    // No real waiting in tests: reconnects are scheduled far away.
    reconnectDelayMs: () => 60_000,
    autoConnect: true,
    autoTrack: false,
  })
  const db = opts.dbSettings ? fakeDb(buttons, opts.dbSettings) : fakeDb(buttons)
  return { watcher, published, unknownMarks, sockets, settings, db } as Setup & { db: any }
}

function hello(challenge?: { challenge: string; salt: string }) {
  return { op: 0, d: { rpcVersion: 1, ...(challenge ? { authentication: challenge } : {}) } }
}

const identified = () => ({ op: 2, d: { rpcVersion: 1 } })

function eventMsg(type: string, data: any) {
  return { op: 5, d: { eventType: type, eventIntent: 0, eventData: data } }
}

/** Answer every pending op-6 request with canned data until the sync drains. */
async function drainSync(sock: FakeSocket, canned: (type: string, data: any) => any): Promise<void> {
  const answered = new Set<string>()
  for (let i = 0; i < 30; i++) {
    const req = sock.sent.find((s: any) => s?.op === 6 && !answered.has(s?.d?.requestId))
    if (!req) {
      await flush()
      const late = sock.sent.find((s: any) => s?.op === 6 && !answered.has(s?.d?.requestId))
      if (!late) return
      continue
    }
    answered.add(req.d.requestId)
    sock.serverSend({
      op: 7,
      d: {
        requestId: req.d.requestId,
        requestStatus: { result: true, code: 100 },
        responseData: canned(req.d.requestType, req.d.requestData),
      },
    })
    await flush()
  }
  throw new Error('sync did not drain: requests keep arriving')
}

const trackers: ObsEventWatcher[] = []
afterEach(() => {
  for (const w of trackers.splice(0)) w.stop()
  resetVariableStore()
})

describe('collectObsUsage', () => {
  test('finds stream/record buttons and mute sources in nested data', () => {
    const db = fakeDb([
      streamBtn(),
      recordBtn(),
      { id: 'b2', data: { pressActions: { click: [{ type: 'obs.mute', parameters: { source: 'Mic' } }] } } },
      muteBtn('Desktop'),
      muteBtn('Mic'),
      { id: 'b3', data: { actions: [{ type: 'shell.run', parameters: {} }] } },
    ])
    expect(collectObsUsage(db)).toEqual({ stream: true, record: true, muteSources: ['Mic', 'Desktop'] })
  })

  test('empty db tracks nothing', () => {
    expect(collectObsUsage(fakeDb([]))).toEqual({ stream: false, record: false, muteSources: [] })
  })

  test('blank mute source names are ignored', () => {
    const db = fakeDb([muteBtn('   ')])
    expect(collectObsUsage(db)).toEqual({ stream: false, record: false, muteSources: [] })
  })
})

describe('obs watcher handshake', () => {
  test('identify subscribes Outputs|Inputs (36) for stream/record/mute', async () => {
    const s = setup([streamBtn(), recordBtn(), muteBtn('Mic')])
    trackers.push(s.watcher)
    await s.watcher.start((s as any).db)
    expect(s.sockets).toHaveLength(1)
    s.sockets[0].serverSend(hello())
    await flush()
    const identify = s.sockets[0].sent.find((m: any) => m?.op === 1)
    expect(identify).toBeDefined()
    expect(identify.d.rpcVersion).toBe(1)
    expect(identify.d.eventSubscriptions).toBe(OBS_WATCH_SUBSCRIPTIONS)
    expect(OBS_WATCH_SUBSCRIPTIONS).toBe(36)
    s.watcher.stop()
  })

  test('auth challenge is answered when a password is configured', async () => {
    const s = setup([streamBtn()], { settings: { host: '127.0.0.1', port: 4455, password: 'secret' } })
    trackers.push(s.watcher)
    await s.watcher.start((s as any).db)
    s.sockets[0].serverSend(hello({ challenge: 'chal123', salt: 'salt123' }))
    await flush()
    const identify = s.sockets[0].sent.find((m: any) => m?.op === 1)
    expect(identify?.d?.authentication).toBe(obsComputeAuth('secret', 'salt123', 'chal123'))
    expect(s.watcher.getStatus().lastError).toBeNull()
    s.watcher.stop()
  })

  test('auth challenge without a password records an error and does not identify', async () => {
    const s = setup([streamBtn()])
    trackers.push(s.watcher)
    await s.watcher.start((s as any).db)
    s.sockets[0].serverSend(hello({ challenge: 'chal123', salt: 'salt123' }))
    await flush()
    expect(s.sockets[0].sent.find((m: any) => m?.op === 1)).toBeUndefined()
    expect(s.watcher.getStatus().lastError).toMatch(/password/i)
    expect(s.watcher.getStatus().connected).toBe(false)
    s.watcher.stop()
  })

  test('connection target comes from plugin settings with localhost defaults', async () => {
    // No injected getSettings: readConfig falls back to db.getSetting
    // (the production path: plugin.obs.host/port/password rows).
    const s2 = setup([streamBtn()], { settings: null, dbSettings: { 'plugin.obs.host': '192.168.1.5' } })
    trackers.push(s2.watcher)
    await s2.watcher.start((s2 as any).db)
    expect(s2.sockets).toHaveLength(1)
    expect(s2.sockets[0].url).toBe('ws://192.168.1.5:4455')
    s2.watcher.stop()
  })
})

describe('obs auth construction (obs-websocket v5 protocol pin)', () => {
  test('matches the protocol fixed vectors exactly', () => {
    // Pinned wire values: base64(sha256(challenge + base64(sha256(password + salt)))).
    // Any construction change (order, encoding, hash) breaks OBS auth, so these
    // must fail loudly instead of silently sending a wrong Identify payload.
    expect(obsComputeAuth('secret', 'salt123', 'chal123')).toBe('QOyvU5/lS/V5IX2MorKxlUeWJkueNO3wyVwR8ciwiXQ=')
    expect(obsComputeAuth('obs-password', 'somesalt==', 'somechallenge==')).toBe(
      'aUMsmbgv0dXBb3psB/UQnFVLR6axqGdZArMHxLZowhg=',
    )
  })

  test('follows the mandated two-step construction step by step', async () => {
    const { createHash } = await import('node:crypto')
    const password = 'secret'
    const salt = 'salt123'
    const challenge = 'chal123'
    // Step 1 of the protocol: base64 secret from password + salt.
    // codeql[js/insufficient-password-hash]: test-only fixed vector for the protocol-mandated SHA-256 challenge-response (no real password).
    const secret = createHash('sha256').update(password + salt).digest('base64')
    expect(secret).toBe('JlNehE1ySMNAV1WZ9o08tgy1Xxca9j4SDKUC2uTAoRQ=')
    // Step 2 of the protocol: base64 auth from secret + challenge.
    expect(createHash('sha256').update(secret + challenge).digest('base64')).toBe(
      obsComputeAuth(password, salt, challenge),
    )
  })

  test('binds every input: password, salt and challenge all affect the output', () => {
    const base = obsComputeAuth('secret', 'salt123', 'chal123')
    expect(obsComputeAuth('other', 'salt123', 'chal123')).not.toBe(base)
    expect(obsComputeAuth('secret', 'other', 'chal123')).not.toBe(base)
    expect(obsComputeAuth('secret', 'salt123', 'other')).not.toBe(base)
    // Order matters: secret + challenge is not challenge + secret.
    expect(obsComputeAuth('salt123', 'secret', 'chal123')).not.toBe(base)
  })
})

describe('obs watcher events and diff-publish', () => {
  async function connected(s: Setup): Promise<FakeSocket> {
    await s.watcher.start((s as any).db)
    const sock = s.sockets[0]
    sock.serverSend(hello())
    await flush()
    sock.serverSend(identified())
    await flush()
    // Drain the initial sync (OBS reports everything off / unmuted).
    await drainSync(sock, (type) => {
      if (type === 'GetStreamStatus') return { outputActive: false }
      if (type === 'GetRecordStatus') return { outputActive: false }
      if (type === 'GetInputMute') return { inputMuted: false }
      return {}
    })
    return sock
  }

  test('StreamStateChanged publishes obsStreaming once per change (no spam)', async () => {
    const s = setup([streamBtn(), recordBtn(), muteBtn('Mic')])
    trackers.push(s.watcher)
    const sock = await connected(s)
    // Initial sync published the off-state diffs; reset the capture.
    s.published.length = 0
    // External change: user hits Start Streaming in the OBS UI.
    sock.serverSend(eventMsg('StreamStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' }))
    await flush()
    expect(s.published).toEqual([[OBS_VAR_STREAMING, true]])
    // Duplicate event: no republish.
    sock.serverSend(eventMsg('StreamStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' }))
    await flush()
    expect(s.published).toEqual([[OBS_VAR_STREAMING, true]])
    // User stops from OBS: publishes again.
    sock.serverSend(eventMsg('StreamStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED' }))
    await flush()
    expect(s.published).toEqual([
      [OBS_VAR_STREAMING, true],
      [OBS_VAR_STREAMING, false],
    ])
    s.watcher.stop()
  })

  test('RecordStateChanged publishes obsRecording with diff', async () => {
    const s = setup([recordBtn()])
    trackers.push(s.watcher)
    const sock = await connected(s)
    s.published.length = 0
    sock.serverSend(eventMsg('RecordStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' }))
    await flush()
    expect(s.published).toEqual([[OBS_VAR_RECORDING, true]])
    sock.serverSend(eventMsg('RecordStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' }))
    await flush()
    expect(s.published).toEqual([[OBS_VAR_RECORDING, true]])
    s.watcher.stop()
  })

  test('InputMuteStateChanged publishes tracked sources only', async () => {
    const s = setup([muteBtn('Mic')])
    trackers.push(s.watcher)
    const sock = await connected(s)
    s.published.length = 0
    // External change: user mutes the mic in the OBS audio mixer.
    sock.serverSend(eventMsg('InputMuteStateChanged', { inputName: 'Mic', inputMuted: true }))
    await flush()
    expect(s.published).toEqual([[OBS_VAR_MUTED, true]])
    // Another input the user never put on a key: ignored (no store churn).
    sock.serverSend(eventMsg('InputMuteStateChanged', { inputName: 'Desktop Audio', inputMuted: true }))
    await flush()
    expect(s.published).toEqual([[OBS_VAR_MUTED, true]])
    s.watcher.stop()
  })

  test('stream/record events without tracked buttons are ignored', async () => {
    const s = setup([muteBtn('Mic')])
    trackers.push(s.watcher)
    const sock = await connected(s)
    s.published.length = 0
    sock.serverSend(eventMsg('StreamStateChanged', { outputActive: true }))
    sock.serverSend(eventMsg('RecordStateChanged', { outputActive: true }))
    await flush()
    expect(s.published).toEqual([])
    s.watcher.stop()
  })

  test('press-time write converges: event republishes reality over a stale store', async () => {
    const store = new Map<string, unknown>([[OBS_VAR_STREAMING, true]])
    const s = setup([streamBtn()], { readStore: (n) => store.get(n) })
    trackers.push(s.watcher)
    const sock = await connected(s)
    // The press wrote true without OBS changing; the sync already published
    // false and updated the capture — reset and simulate a repeated reality.
    s.published.length = 0
    store.set(OBS_VAR_STREAMING, true)
    sock.serverSend(eventMsg('StreamStateChanged', { outputActive: false }))
    await flush()
    expect(s.published).toEqual([[OBS_VAR_STREAMING, false]])
    s.watcher.stop()
  })
})

describe('obs watcher initial sync', () => {
  test('identified connection syncs stream/record/mute state once', async () => {
    const s = setup([streamBtn(), recordBtn(), muteBtn('Mic'), muteBtn('Cam')])
    trackers.push(s.watcher)
    await s.watcher.start((s as any).db)
    const sock = s.sockets[0]
    sock.serverSend(hello())
    await flush()
    sock.serverSend(identified())
    await flush()
    await drainSync(sock, (type, data) => {
      if (type === 'GetStreamStatus') return { outputActive: true }
      if (type === 'GetRecordStatus') return { outputActive: false }
      if (type === 'GetInputMute') return { inputMuted: data?.inputName === 'Mic' }
      return {}
    })
    expect(s.published).toEqual([
      [OBS_VAR_STREAMING, true],
      [OBS_VAR_RECORDING, false],
      [OBS_VAR_MUTED, true],
      [OBS_VAR_MUTED, false],
    ])
    expect(s.watcher.getStatus().connected).toBe(true)
    s.watcher.stop()
  })

  test('unknown mute source (renamed in OBS) does not break the rest of the sync', async () => {
    const s = setup([muteBtn('Mic'), muteBtn('Gone')])
    trackers.push(s.watcher)
    await s.watcher.start((s as any).db)
    const sock = s.sockets[0]
    sock.serverSend(hello())
    await flush()
    sock.serverSend(identified())
    await flush()
    // Answer GetInputMute for Mic, reject it for Gone (like OBS code 600).
    const answered = new Set<string>()
    for (let i = 0; i < 30; i++) {
      const req = sock.sent.find((m: any) => m?.op === 6 && !answered.has(m?.d?.requestId))
      if (!req) break
      answered.add(req.d.requestId)
      if (req.d.requestType === 'GetInputMute' && req.d.requestData?.inputName === 'Gone') {
        sock.serverSend({
          op: 7,
          d: { requestId: req.d.requestId, requestStatus: { result: false, code: 600, comment: 'No source' }, responseData: {} },
        })
      } else {
        sock.serverSend({
          op: 7,
          d: { requestId: req.d.requestId, requestStatus: { result: true, code: 100 }, responseData: { inputMuted: false } },
        })
      }
      await flush()
    }
    expect(s.published).toEqual([[OBS_VAR_MUTED, false]])
    expect(s.watcher.getStatus().connected).toBe(true)
    s.watcher.stop()
  })
})

describe('obs watcher reconnect and graceful degradation', () => {
  test('OBS closed at boot never throws, marks unknown, schedules backoff', async () => {
    const s = setup([streamBtn()], { throwOnConnect: true })
    trackers.push(s.watcher)
    await s.watcher.start((s as any).db)
    await flush()
    const st = s.watcher.getStatus()
    expect(st.connected).toBe(false)
    expect(st.lastError).toMatch(/Cannot reach OBS/i)
    expect(st.retryCount).toBe(1)
    // Unknown rather than stale-wrong: all three variables flagged.
    expect(s.unknownMarks).toEqual([
      [OBS_VAR_STREAMING, true],
      [OBS_VAR_RECORDING, true],
      [OBS_VAR_MUTED, true],
    ])
    s.watcher.stop()
  })

  test('unexpected close marks unknown and backs off without throwing', async () => {
    const s = setup([streamBtn()])
    trackers.push(s.watcher)
    await s.watcher.start((s as any).db)
    const sock = s.sockets[0]
    sock.serverSend(hello())
    await flush()
    sock.serverClose(1006)
    await flush()
    const st = s.watcher.getStatus()
    expect(st.connected).toBe(false)
    expect(st.retryCount).toBe(1)
    expect(s.unknownMarks).toEqual([
      [OBS_VAR_STREAMING, true],
      [OBS_VAR_RECORDING, true],
      [OBS_VAR_MUTED, true],
    ])
    s.watcher.stop()
  })

  test('auth failure (close 4009) records a password error instead of hot-looping', async () => {
    const s = setup([streamBtn()], { settings: { host: '127.0.0.1', port: 4455, password: 'wrong' } })
    trackers.push(s.watcher)
    await s.watcher.start((s as any).db)
    const sock = s.sockets[0]
    sock.serverSend(hello())
    await flush()
    sock.serverClose(4009)
    await flush()
    const st = s.watcher.getStatus()
    expect(st.lastError).toMatch(/password/i)
    expect(st.retryCount).toBe(1)
    // Exactly one reconnect scheduled (pending timer), no spin.
    s.watcher.stop()
  })

  test('backoff math: 1s, 2s, 4s … capped at 30s', () => {
    expect(obsReconnectDelayMs(1)).toBe(1000)
    expect(obsReconnectDelayMs(2)).toBe(2000)
    expect(obsReconnectDelayMs(3)).toBe(4000)
    expect(obsReconnectDelayMs(6)).toBe(30_000)
    expect(obsReconnectDelayMs(99)).toBe(30_000)
  })

  test('no OBS buttons and no explicit settings stays idle at zero cost', async () => {
    const s = setup([], { settings: null })
    trackers.push(s.watcher)
    await s.watcher.start((s as any).db)
    await flush()
    expect(s.sockets).toHaveLength(0)
    expect(s.watcher.getStatus().configured).toBe(false)
    expect(s.watcher.getStatus().connected).toBe(false)
    s.watcher.stop()
  })

  test('buttons added later start watching on the next tracking refresh', async () => {
    const buttons: any[] = []
    const db = {
      getProfiles: () => [{ id: 'p1' }],
      getPagesByProfile: () => [{ id: 'page1' }],
      getButtonsByPage: () => buttons,
      // Explicit plugin settings (production path: readConfig from DB rows).
      getSetting: (key: string) => (key === 'plugin.obs.host' ? '127.0.0.1' : null),
    }
    const sockets: FakeSocket[] = []
    const watcher = new ObsEventWatcher({
      publish: async () => {},
      markUnknown: async () => {},
      createSocket: (url) => {
        const s = new FakeSocket(url)
        sockets.push(s)
        return s
      },
      reconnectDelayMs: () => 60_000,
      autoConnect: true,
      autoTrack: false,
    })
    trackers.push(watcher)
    await watcher.start(db as any)
    expect(sockets).toHaveLength(0)
    // The user adds the first OBS button: the supervisor tick picks it up
    // without a daemon restart (same contract as the audio watcher).
    buttons.push(streamBtn())
    watcher.refreshTrackedAndEnsure()
    expect(sockets).toHaveLength(1)
    expect(watcher.getStatus().trackedStream).toBe(true)
    watcher.stop()
  })
})

describe('obs watcher variable chain (button-update path)', () => {
  function memStore() {
    const rows = new Map<string, any>()
    const key = (n: string, scope: string, sid: string) => `${scope}\0${sid}\0${n}`
    const dbLike = {
      getProfiles: () => [{ id: 'p1' }],
      getPagesByProfile: () => [{ id: 'page1' }],
      getButtonsByPage: () => [streamBtn()],
      listVariableRows: (scope?: string, scopeId?: string) =>
        [...rows.values()].filter(
          (r) => (scope == null || r.scope === scope) && (scopeId == null || r.scope_id === (scopeId ?? '')),
        ),
      getVariableRow: (name: string, scope: string, scopeId: string) =>
        rows.get(key(name, scope, scopeId ?? '')) ?? null,
      setVariableRow: (row: any) => {
        rows.set(key(row.name, row.scope, row.scope_id ?? ''), { ...row })
      },
      deleteVariableRow: (name: string, scope: string, scopeId: string) => rows.delete(key(name, scope, scopeId ?? '')),
    }
    const bus = new EventBus()
    const store = new VariableStore(dbLike as any, bus)
    return { dbLike, bus, store }
  }

  test('external OBS toggle reaches the VariableStore and emits variable-changed', async () => {
    const { dbLike, store } = memStore()
    setVariableStore(store)
    const seen: any[] = []
    const off = store.onChange((p) => {
      seen.push(p)
    })
    const sockets: FakeSocket[] = []
    const watcher = new ObsEventWatcher({
      getSettings: () => ({ host: '127.0.0.1', port: 4455 }),
      createSocket: (url) => {
        const s = new FakeSocket(url)
        sockets.push(s)
        return s
      },
      reconnectDelayMs: () => 60_000,
      autoConnect: true,
      autoTrack: false,
    })
    trackers.push(watcher)
    try {
      await watcher.start(dbLike as any)
      const sock = sockets[0]
      sock.serverSend(hello())
      await flush()
      sock.serverSend(identified())
      await flush()
      await drainSync(sock, (type) => {
        if (type === 'GetStreamStatus') return { outputActive: false }
        return {}
      })
      // External change in the OBS UI: Start Streaming.
      sock.serverSend(eventMsg('StreamStateChanged', { outputActive: true }))
      await flush()
      // The button-update chain: store holds the live value…
      expect(store.get(OBS_VAR_STREAMING, 'global', '')?.value).toBe(true)
      // …and variable-changed (the WS `variable.changed` source) fired.
      const last = seen.filter((p) => p?.name === OBS_VAR_STREAMING).at(-1)
      expect(last).toMatchObject({ name: OBS_VAR_STREAMING, value: true, source: 'integration:obs' })
    } finally {
      off()
      watcher.stop()
    }
  })
})
