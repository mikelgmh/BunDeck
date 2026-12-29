/**
 * discord-voice-watcher.test.ts — Discord buttons follow mutes done in the
 * Discord app itself (live-sync audit follow-up).
 *
 * No network or Discord client: the RPC connection is faked, publishing is
 * captured. Covers subscription/diff/auth-gating plus the socket-level
 * `onVoiceSettings` hook on the real `DiscordRpcConnection`.
 */
import { describe, test, expect } from 'bun:test'
import {
  DiscordVoiceWatcher,
  collectDiscordVoiceUsage,
} from '../plugins/discord-voice-watcher'
import {
  DiscordRpcConnection,
  DiscordRpcError,
  type RpcVoiceState,
} from '../plugins/discord-rpc'

function fakeDb(buttons: any[]) {
  return {
    getProfiles: () => [{ id: 'p1' }],
    getPagesByProfile: () => [{ id: 'page1' }],
    getButtonsByPage: () => buttons,
  }
}

const MUTE_BTN = { id: 'b1', data: { actions: [{ type: 'discord.toggle-mute', parameters: {} }] } }
const DEAFEN_BTN = { id: 'b2', data: { pressActions: { click: [{ type: 'discord.toggle-deafen', parameters: {} }] } } }

interface FakeBehavior {
  connect?: 'ok' | 'closed'
  auth?: 'ok' | 'expired'
  subscribe?: 'ok' | 'refused'
  seed?: RpcVoiceState | null
}

class FakeRpc {
  onVoiceSettings: ((s: RpcVoiceState) => void) | null = null
  connectCalls = 0
  authCalls: string[] = []
  subscribeCalls = 0
  disconnectCalls = 0
  lastState: RpcVoiceState = { mute: false, deaf: false }
  constructor(private behavior: FakeBehavior = {}) {}
  get lastVoiceState(): RpcVoiceState {
    return { ...this.lastState }
  }
  async connect() {
    this.connectCalls++
    if (this.behavior.connect === 'closed') {
      throw new DiscordRpcError('discord-closed', 'Discord is closed', { retryable: true })
    }
    return { transport: 'pipe' as const, port: null, pipe: 'fake-pipe' }
  }
  async authenticate(token?: string) {
    this.authCalls.push(String(token ?? ''))
    if (this.behavior.auth === 'expired') {
      throw new DiscordRpcError('token-expired', 'Unauthorized', { retryable: false })
    }
    return { application: { id: 'x' } }
  }
  async subscribeVoiceSettings() {
    this.subscribeCalls++
    if (this.behavior.subscribe === 'refused') throw new Error('SUBSCRIBE refused by Discord')
    const seed = this.behavior.seed ?? this.lastState
    return { ...seed }
  }
  async disconnect() {
    this.disconnectCalls++
  }
  emit(state: RpcVoiceState) {
    this.onVoiceSettings?.({ ...state })
  }
}

function makeWatcher(opts: {
  settings?: { clientId: string; accessToken: string } | null
  behavior?: FakeBehavior
  db?: any
  readStore?: (name: string) => unknown
}) {
  const published: Array<[string, boolean, string]> = []
  const unknownMarks: Array<[string, boolean]> = []
  const fakes: FakeRpc[] = []
  const watcher = new DiscordVoiceWatcher({
    getSettings: () => opts.settings ?? null,
    createConnection: () => {
      const f = new FakeRpc(opts.behavior)
      fakes.push(f)
      return f as any
    },
    publish: async (name, value, type) => {
      published.push([name, value, type])
    },
    markUnknown: async (name, unavailable) => {
      unknownMarks.push([name, unavailable])
    },
    readStore: opts.readStore,
    autoReconnect: false,
  })
  return { watcher, published, unknownMarks, fakes }
}

describe('collectDiscordVoiceUsage', () => {
  test('finds mute and deafen actions in nested button data', () => {
    expect(collectDiscordVoiceUsage(fakeDb([MUTE_BTN, DEAFEN_BTN]))).toEqual({ mute: true, deafen: true })
  })

  test('unrelated actions track nothing', () => {
    const db = fakeDb([{ id: 'b9', data: { actions: [{ type: 'shell.run', parameters: {} }] } }])
    expect(collectDiscordVoiceUsage(db)).toEqual({ mute: false, deafen: false })
  })

  test('empty db tracks nothing', () => {
    expect(collectDiscordVoiceUsage(fakeDb([]))).toEqual({ mute: false, deafen: false })
  })
})

describe('DiscordVoiceWatcher auth gating', () => {
  test('no token: stays idle, never opens a socket', async () => {
    const { watcher, fakes } = makeWatcher({ settings: null, db: fakeDb([MUTE_BTN]) })
    await watcher.start(fakeDb([MUTE_BTN]) as any)
    await watcher.ensureActive()
    expect(fakes).toHaveLength(0)
    expect(watcher.getStatus()).toMatchObject({ authorized: false, connected: false })
    watcher.stop()
  })

  test('no tracked buttons: stays idle even when authorized (zero cost)', async () => {
    const { watcher, fakes } = makeWatcher({
      settings: { clientId: 'cid', accessToken: 'tok-abcdefghij' },
    })
    await watcher.start(fakeDb([]) as any)
    await watcher.ensureActive()
    expect(fakes).toHaveLength(0)
    expect(watcher.getStatus()).toMatchObject({ authorized: true, connected: false })
    watcher.stop()
  })

  test('expired token: clear error, no hot retry storm, daemon survives', async () => {
    const { watcher, fakes } = makeWatcher({
      settings: { clientId: 'cid', accessToken: 'tok-old-abcdefghij' },
      behavior: { auth: 'expired' },
    })
    await watcher.start(fakeDb([MUTE_BTN]) as any)
    await watcher.ensureActive()
    expect(fakes).toHaveLength(1)
    expect(watcher.getStatus().connected).toBe(false)
    expect(watcher.getStatus().lastError).toMatch(/reauthorize/)
    watcher.stop()
  })
})

describe('DiscordVoiceWatcher subscription and diff', () => {
  test('seed from subscribe publishes initial state once', async () => {
    const { watcher, published, fakes } = makeWatcher({
      settings: { clientId: 'cid', accessToken: 'tok-abcdefghij' },
      behavior: { seed: { mute: false, deaf: true } },
    })
    await watcher.start(fakeDb([MUTE_BTN, DEAFEN_BTN]) as any)
    await watcher.ensureActive()
    expect(fakes[0].subscribeCalls).toBe(1)
    expect(published).toEqual([
      ['discordMuted', false, 'bool'],
      ['discordDeafened', true, 'bool'],
    ])
    expect(watcher.getStatus()).toMatchObject({ connected: true, subscribed: true })
    watcher.stop()
  })

  test('external mute in the Discord app publishes discordMuted live (no press)', async () => {
    const { watcher, published, fakes } = makeWatcher({
      settings: { clientId: 'cid', accessToken: 'tok-abcdefghij' },
      behavior: { seed: { mute: false, deaf: false } },
    })
    await watcher.start(fakeDb([MUTE_BTN, DEAFEN_BTN]) as any)
    await watcher.ensureActive()
    published.length = 0
    // User mutes inside the Discord app: Discord pushes VOICE_SETTINGS_UPDATE.
    fakes[0].lastState = { mute: true, deaf: false }
    fakes[0].emit({ mute: true, deaf: false })
    await new Promise((r) => setTimeout(r, 10))
    expect(published).toEqual([['discordMuted', true, 'bool']])
    expect(watcher.getStatus().lastEventTs).not.toBeNull()
    watcher.stop()
  })

  test('identical pushes publish nothing (diff-only)', async () => {
    const { watcher, published, fakes } = makeWatcher({
      settings: { clientId: 'cid', accessToken: 'tok-abcdefghij' },
      behavior: { seed: { mute: true, deaf: false } },
    })
    await watcher.start(fakeDb([MUTE_BTN, DEAFEN_BTN]) as any)
    await watcher.ensureActive()
    published.length = 0
    fakes[0].emit({ mute: true, deaf: false })
    await new Promise((r) => setTimeout(r, 10))
    expect(published).toEqual([])
    watcher.stop()
  })

  test('deafen-only tracking publishes only discordDeafened', async () => {
    const { watcher, published, fakes } = makeWatcher({
      settings: { clientId: 'cid', accessToken: 'tok-abcdefghij' },
      behavior: { seed: { mute: true, deaf: false } },
    })
    await watcher.start(fakeDb([DEAFEN_BTN]) as any)
    await watcher.ensureActive()
    // Seed skips discordMuted (untracked), publishes discordDeafened only.
    expect(published).toEqual([['discordDeafened', false, 'bool']])
    published.length = 0
    fakes[0].emit({ mute: false, deaf: true })
    await new Promise((r) => setTimeout(r, 10))
    expect(published).toEqual([['discordDeafened', true, 'bool']])
    watcher.stop()
  })

  test('unknown (null) states are never published', async () => {
    const { watcher, published, fakes } = makeWatcher({
      settings: { clientId: 'cid', accessToken: 'tok-abcdefghij' },
      behavior: { seed: { mute: null, deaf: null } },
    })
    await watcher.start(fakeDb([MUTE_BTN, DEAFEN_BTN]) as any)
    await watcher.ensureActive()
    expect(published).toEqual([])
    fakes[0].emit({ mute: null, deaf: null })
    await new Promise((r) => setTimeout(r, 10))
    expect(published).toEqual([])
    watcher.stop()
  })

  test('store convergence: press-time write matching Discord state publishes nothing', async () => {
    const { watcher, published } = makeWatcher({
      settings: { clientId: 'cid', accessToken: 'tok-abcdefghij' },
      behavior: { seed: { mute: true, deaf: false } },
      readStore: () => true,
    })
    await watcher.start(fakeDb([MUTE_BTN]) as any)
    await watcher.ensureActive()
    // discordMuted is already true in the store (written at press time):
    // the identical Discord state converges without a redundant publish.
    expect(published).toEqual([])
    watcher.stop()
  })

  test('Discord closed: marks tracked variables unknown, never throws', async () => {
    const { watcher, unknownMarks } = makeWatcher({
      settings: { clientId: 'cid', accessToken: 'tok-abcdefghij' },
      behavior: { connect: 'closed' },
    })
    await watcher.start(fakeDb([MUTE_BTN, DEAFEN_BTN]) as any)
    await watcher.ensureActive()
    expect(watcher.getStatus().connected).toBe(false)
    expect(watcher.getStatus().lastError).toMatch(/closed/i)
    expect(unknownMarks).toEqual([
      ['discordMuted', true],
      ['discordDeafened', true],
    ])
    watcher.stop()
  })

  test('revoked token drops the live socket (no stale publishes after logout)', async () => {
    let settings: { clientId: string; accessToken: string } | null = {
      clientId: 'cid',
      accessToken: 'tok-abcdefghij',
    }
    const { watcher, published, fakes } = makeWatcher({
      settings: null,
      behavior: { seed: { mute: false, deaf: false } },
    })
    // Swap in a live settings source to simulate logout mid-run.
    ;(watcher as any).deps.getSettings = () => settings
    await watcher.start(fakeDb([MUTE_BTN]) as any)
    await watcher.ensureActive()
    expect(watcher.getStatus().connected).toBe(true)
    published.length = 0
    settings = null
    await watcher.ensureActive()
    expect(watcher.getStatus().connected).toBe(false)
    expect(fakes[0].disconnectCalls).toBe(1)
    watcher.stop()
  })
})

describe('DiscordRpcConnection onVoiceSettings hook', () => {
  test('unsolicited VOICE_SETTINGS_UPDATE notifies the listener; solicited subscribe resolves', async () => {
    const sent: string[] = []
    let sock: any = null
    const pipeConnect = async () => {
      sock = {
        send: (d: string) => {
          sent.push(d)
        },
        close() {},
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
      }
      queueMicrotask(() => sock.onopen?.())
      return sock
    }
    const conn = new DiscordRpcConnection({
      clientId: 'cid',
      accessToken: 'tok-abcdefghij',
      pipeConnectFn: pipeConnect as any,
      ipcIds: [0],
      ports: [],
      timeoutMs: 1000,
    })
    const seen: RpcVoiceState[] = []
    conn.onVoiceSettings = (st) => {
      seen.push(st)
    }
    const connectPromise = conn.connect()
    await new Promise((r) => setTimeout(r, 10))
    // Answer READY to finish the handshake.
    sock.onmessage({ data: JSON.stringify({ cmd: 'DISPATCH', evt: 'READY', data: { v: 1 }, nonce: null }) })
    await connectPromise
    // Authenticate: answer the pending nonce.
    const authPromise = conn.authenticate('tok-abcdefghij')
    const authNonce = JSON.parse(sent[sent.length - 1]).nonce
    sock.onmessage({ data: JSON.stringify({ cmd: 'AUTHENTICATE', data: {}, nonce: authNonce }) })
    await authPromise
    // Subscribe: answer with a seed state.
    const subPromise = conn.subscribeVoiceSettings()
    const subNonce = JSON.parse(sent[sent.length - 1]).nonce
    sock.onmessage({
      data: JSON.stringify({ cmd: 'SUBSCRIBE', data: { mute: false, deaf: false }, nonce: subNonce }),
    })
    await subPromise
    // External change in the Discord app (no nonce): listener fires.
    sock.onmessage({
      data: JSON.stringify({ cmd: 'DISPATCH', evt: 'VOICE_SETTINGS_UPDATE', data: { mute: true, deaf: false } }),
    })
    expect(seen).toEqual([{ mute: true, deaf: false }])
    expect(conn.lastVoiceState).toEqual({ mute: true, deaf: false })
    await conn.disconnect()
  })
})
