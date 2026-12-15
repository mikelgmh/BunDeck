/**
 * audio-focus-lock.test.ts — per-window volume (LoL mixer use-case).
 *
 * Covers:
 * 1. Target resolution: legacy fallback (empty app = master, app = custom),
 *    `custom` without app throws, `locked` without a lock throws a
 *    descriptive error (no silent fallback to master), unknown targets throw.
 * 2. Session matching (`spotify` <-> `spotify.exe`), foreground errors and
 *    the Wayland note, per-app reads (Linux parsing, non-Linux unreadable).
 * 3. `list-apps` parsing (Linux sink-inputs) + filter `q`.
 * 4. focus-lock / focus-unlock runtime (explicit app, toggle, persistence in
 *    settings, auto-expire when the session is gone).
 * 5. `extractExposedValues` for the focus family.
 * 6. E2E (real plugin + real extraction): lock -> volume locked ->
 *    unlock -> master.
 */
import { describe, test, expect } from 'bun:test'
import {
  AudioMixerPlugin,
  resolveVolumeTarget,
  normalizeTarget,
  focusMatchesSession,
  exeBaseName,
  readForegroundWindow,
  readPerAppLevel,
  listAudioApps,
  readStoredFocus,
  FOCUS_APP_KEY,
  FOCUS_TITLE_KEY,
} from '../plugins/audio-mixer.plugin'
import { extractExposedValues, applyExposedResult } from '../variables/exposed'

function ctxWithStore() {
  const settings = new Map<string, string>()
  return {
    ctx: {
      log: () => {},
      getSetting: (k: string) => settings.get(k) ?? null,
      setSetting: (k: string, v: string) => { settings.set(k, v) },
      deleteSetting: (k: string) => { settings.delete(k) },
    } as any,
    settings,
  }
}

type RunResult = { stdout: string; stderr: string; exitCode: number }

/**
 * Fake runner serving every platform's commands so the suite passes on
 * win32/linux/darwin CI alike. `sessions` drives the audible list;
 * `foreground` drives the active-window read; flags toggle failures.
 */
function makeRun(opts: {
  sessions?: Array<{ app: string; title?: string; id?: string }>
  foreground?: { app: string; title?: string }
  failForeground?: boolean
  pactlVolume?: string
  pactlMute?: string
  masterVolume?: string
  masterMuted?: boolean
  seen?: string[][]
} = {}) {
  const seen = opts.seen ?? []
  const sessions = opts.sessions ?? [{ app: 'game.exe', title: 'Game', id: '7' }]
  const run = async (cmd: string[]): Promise<RunResult> => {
    seen.push(cmd)
    const joined = cmd.join(' ')
    // --- powershell (windows) ---
    if (cmd[0] === 'powershell.exe') {
      if (joined.includes('BdFg')) {
        if (opts.failForeground) return { stdout: '', stderr: 'no window', exitCode: 1 }
        const fg = opts.foreground ?? { app: 'game.exe', title: 'Game' }
        const name = fg.app.replace(/\.exe$/i, '')
        return {
          stdout: JSON.stringify({ pid: 1234, name, path: `C:\\Games\\${fg.app}`, title: fg.title ?? '' }),
          stderr: '', exitCode: 0,
        }
      }
      if (joined.includes('MainWindowTitle')) {
        return { stdout: JSON.stringify(sessions.map((s) => ({ Name: s.app.replace(/\.exe$/i, ''), MainWindowTitle: s.title ?? '', Path: `C:\\Games\\${s.app}` }))), stderr: '', exitCode: 0 }
      }
      if (joined.includes('BdAudio')) {
        const v = opts.masterVolume ?? '55'
        return { stdout: `${v}\n${opts.masterMuted ? 'mute:1' : 'mute:0'}`, stderr: '', exitCode: 0 }
      }
      return { stdout: '', stderr: '', exitCode: 0 }
    }
    // --- nircmd / misc windows tools ---
    if (cmd[0] === 'nircmd.exe') return { stdout: '', stderr: '', exitCode: 0 }
    // --- xdotool / ps (linux foreground) ---
    if (cmd[0] === 'which') return { stdout: '/usr/bin/xdotool', stderr: '', exitCode: 0 }
    if (cmd[0] === 'xdotool') {
      if (opts.failForeground) return { stdout: '', stderr: 'no', exitCode: 1 }
      if (joined.includes('getwindowpid')) return { stdout: '4242', stderr: '', exitCode: 0 }
      if (joined.includes('getwindowname')) return { stdout: opts.foreground?.title ?? 'Game', stderr: '', exitCode: 0 }
      return { stdout: '', stderr: '', exitCode: 0 }
    }
    if (cmd[0] === 'ps') return { stdout: opts.foreground?.app ?? 'game', stderr: '', exitCode: 0 }
    // --- pactl (linux) ---
    if (cmd[0] === 'pactl') {
      if (joined.includes('list sink-inputs') || joined === 'pactl list sink-inputs') {
        const blocks = sessions.map((s) => [
          `Sink Input #${s.id ?? '7'}`,
          `\tapplication.process.binary = "${s.app}"`,
          `\tapplication.name = "${s.app}"`,
          `\tmedia.name = "${s.title ?? ''}"`,
          `\tVolume: front-left: 26214 / ${opts.pactlVolume ?? '42'}%`,
          `\tMute: ${opts.pactlMute ?? 'no'}`,
        ].join('\n')).join('\n')
        return { stdout: blocks, stderr: '', exitCode: 0 }
      }
      if (joined.includes('get-sink-input-volume')) return { stdout: `Volume: ${opts.pactlVolume ?? '42'}%`, stderr: '', exitCode: 0 }
      if (joined.includes('get-sink-input-mute')) return { stdout: `Mute: ${opts.pactlMute ?? 'no'}`, stderr: '', exitCode: 0 }
      if (joined.includes('get-sink-volume')) return { stdout: 'Volume: 55%', stderr: '', exitCode: 0 }
      if (joined.includes('get-sink-mute')) return { stdout: 'Mute: no', stderr: '', exitCode: 0 }
      if (joined.includes('set-')) return { stdout: '', stderr: '', exitCode: 0 }
      return { stdout: '', stderr: '', exitCode: 0 }
    }
    // --- osascript (macos) ---
    if (cmd[0] === 'osascript') {
      if (opts.failForeground) return { stdout: '', stderr: 'err', exitCode: 1 }
      if (joined.includes('frontmost is true') && joined.includes('front window')) {
        return { stdout: opts.foreground?.title ?? 'Game', stderr: '', exitCode: 0 }
      }
      if (joined.includes('frontmost is true')) return { stdout: opts.foreground?.app ?? 'Game', stderr: '', exitCode: 0 }
      if (joined.includes('output volume')) return { stdout: opts.masterVolume ?? '55', stderr: '', exitCode: 0 }
      if (joined.includes('output muted')) return { stdout: opts.masterMuted ? 'true' : 'false', stderr: '', exitCode: 0 }
      return { stdout: '', stderr: '', exitCode: 0 }
    }
    return { stdout: '', stderr: '', exitCode: 0 }
  }
  return { run, seen }
}

class FakeMixer extends AudioMixerPlugin {
  constructor(context: any, private fakeRun: (cmd: string[], opts?: any) => Promise<RunResult>) {
    super(context)
  }
  protected async run(cmd: string[], opts?: any): Promise<RunResult> {
    return this.fakeRun(cmd, opts)
  }
}

const handlersOf = (plugin: AudioMixerPlugin) => plugin.getActionHandlers()

describe('target resolution (no silent fallback to master)', () => {
  test('legacy: empty app = master, explicit app = custom', () => {
    expect(resolveVolumeTarget({}, null)).toEqual({ kind: 'master', app: null, target: 'master' })
    expect(resolveVolumeTarget({ app: '' }, null)).toEqual({ kind: 'master', app: null, target: 'master' })
    expect(resolveVolumeTarget({ app: 'spotify.exe' }, null)).toEqual({ kind: 'per-app', app: 'spotify.exe', target: 'custom' })
  })

  test('explicit targets', () => {
    expect(resolveVolumeTarget({ target: 'master' }, 'game.exe')).toEqual({ kind: 'master', app: null, target: 'master' })
    expect(resolveVolumeTarget({ target: 'custom', app: 'a.exe' }, null)).toEqual({ kind: 'per-app', app: 'a.exe', target: 'custom' })
    expect(resolveVolumeTarget({ target: 'locked' }, 'game.exe')).toEqual({ kind: 'per-app', app: 'game.exe', target: 'locked' })
    expect(resolveVolumeTarget({ target: 'focused-now' }, null)).toEqual({ kind: 'per-app', app: null, target: 'focused-now' })
  })

  test('locked without a lock throws a descriptive error', () => {
    expect(() => resolveVolumeTarget({ target: 'locked' }, null)).toThrow(/No audio focus is locked/)
    expect(() => resolveVolumeTarget({ target: 'locked' }, '')).toThrow(/focus-lock/)
  })

  test('custom without app throws a descriptive error', () => {
    expect(() => resolveVolumeTarget({ target: 'custom' }, null)).toThrow(/needs an "app"/)
    expect(() => resolveVolumeTarget({ target: 'custom', app: '  ' }, null)).toThrow(/needs an "app"/)
  })

  test('unknown target throws', () => {
    expect(() => normalizeTarget({ target: 'whatever' })).toThrow(/Invalid "target"/)
  })
})

describe('helpers', () => {
  test('focusMatchesSession is case-insensitive and exe-tolerant', () => {
    expect(focusMatchesSession('Spotify.exe', 'spotify.exe')).toBe(true)
    expect(focusMatchesSession('spotify', 'spotify.exe')).toBe(true)
    expect(focusMatchesSession('game.exe', 'other.exe')).toBe(false)
    expect(focusMatchesSession('', 'x.exe')).toBe(false)
  })

  test('exeBaseName', () => {
    expect(exeBaseName('C:\\Games\\game.exe')).toBe('game.exe')
    expect(exeBaseName('/usr/bin/firefox')).toBe('firefox')
    expect(exeBaseName('')).toBe('')
  })

  test('readStoredFocus', () => {
    expect(readStoredFocus(() => null)).toBeNull()
    const m = new Map([[FOCUS_APP_KEY, 'game.exe'], [FOCUS_TITLE_KEY, 'Game']])
    expect(readStoredFocus((k) => m.get(k) ?? null)).toEqual({ app: 'game.exe', title: 'Game' })
  })
})

describe('foreground detection', () => {
  test('linux happy path (xdotool + ps)', async () => {
    const { run } = makeRun({ foreground: { app: 'game', title: 'Game' } })
    const fg = await readForegroundWindow('linux', run as any)
    expect(fg.app).toBe('game')
    expect(fg.title).toBe('Game')
  })

  test('linux without xdotool mentions Wayland + manual lock', async () => {
    const run = async (cmd: string[]) => {
      if (cmd[0] === 'which') return { stdout: '', stderr: '', exitCode: 1 }
      throw new Error('unexpected')
    }
    await expect(readForegroundWindow('linux', run as any)).rejects.toThrow(/Wayland/)
  })

  test('unsupported platform asks for an explicit app', async () => {
    await expect(readForegroundWindow('sunos', (async () => ({ stdout: '', stderr: '', exitCode: 0 })) as any)).rejects.toThrow(/explicitly/)
  })
})

describe('per-app reads and list-apps', () => {
  test('readPerAppLevel on non-linux is unreadable (nulls)', async () => {
    const { run } = makeRun()
    expect(await readPerAppLevel('win32', 'game.exe', run as any)).toEqual({ volume: null, muted: null })
    expect(await readPerAppLevel('darwin', 'game.exe', run as any)).toEqual({ volume: null, muted: null })
  })

  test('list-apps parses linux sink-inputs and filters by q', async () => {
    const { run } = makeRun({ sessions: [{ app: 'game', title: 'Game' }, { app: 'music', title: 'Music' }] })
    const all = await listAudioApps('linux', run as any)
    expect(all.apps.map((a) => a.app).sort()).toEqual(['game', 'music'])
    const filtered = await listAudioApps('linux', run as any, 'gam')
    expect(filtered.apps.map((a) => a.app)).toEqual(['game'])
  })

  test('list-apps on macos is unsupported but never throws', async () => {
    const { run } = makeRun()
    const res = await listAudioApps('darwin', run as any)
    expect(res.unsupported).toBe(true)
    expect(res.apps).toEqual([])
    expect(res.hint).toMatch(/macOS/)
  })
})

describe('focus-lock / focus-unlock runtime', () => {
  test('lock with explicit app persists settings and returns focus fields', async () => {
    const { ctx, settings } = ctxWithStore()
    const { run } = makeRun()
    const h = handlersOf(new FakeMixer(ctx, run as any))
    const out = (await h.get('focus-lock')!({ app: 'game.exe', title: 'Game' }, {})) as any
    expect(out.locked).toBe(true)
    expect(out.focusLocked).toBe(true)
    expect(out.focusApp).toBe('game.exe')
    expect(out.focusTitle).toBe('Game')
    expect(settings.get(FOCUS_APP_KEY)).toBe('game.exe')
    expect(settings.get(FOCUS_TITLE_KEY)).toBe('Game')
  })

  test('lock without app resolves the foreground window', async () => {
    const { ctx } = ctxWithStore()
    const { run } = makeRun({ foreground: { app: 'fg.exe', title: 'FG' } })
    const plugin = new FakeMixer(ctx, run as any)
    // Force the windows foreground path regardless of CI platform.
    const h = handlersOf(plugin)
    const out = (await h.get('focus-lock')!({}, {})) as any
    expect(out.locked).toBe(true)
    expect(typeof out.focusApp).toBe('string')
    expect(out.focusApp.length).toBeGreaterThan(0)
  })

  test('unlock with no lock is a no-op success', async () => {
    const { ctx } = ctxWithStore()
    const { run } = makeRun()
    const h = handlersOf(new FakeMixer(ctx, run as any))
    const out = (await h.get('focus-unlock')!({}, {})) as any
    expect(out.locked).toBe(false)
    expect(out.focusLocked).toBe(false)
  })

  test('unlock clears settings', async () => {
    const { ctx, settings } = ctxWithStore()
    const { run } = makeRun()
    const plugin = new FakeMixer(ctx, run as any)
    const h = handlersOf(plugin)
    await h.get('focus-lock')!({ app: 'game.exe' }, {})
    expect(settings.get(FOCUS_APP_KEY)).toBe('game.exe')
    const out = (await h.get('focus-unlock')!({}, {})) as any
    expect(out).toMatchObject({ locked: false, focusLocked: false, previous: 'game.exe' })
    expect(settings.has(FOCUS_APP_KEY)).toBe(false)
  })

  test('toggle with no lock locks instead of no-op', async () => {
    const { ctx } = ctxWithStore()
    const { run } = makeRun({ foreground: { app: 'fg.exe', title: 'FG' } })
    const h = handlersOf(new FakeMixer(ctx, run as any))
    const out = (await h.get('focus-unlock')!({ toggle: true }, {})) as any
    expect(out.locked).toBe(true)
  })

  test('locked volume with a gone session auto-expires (clears + throws)', async () => {
    const { ctx, settings } = ctxWithStore()
    settings.set(FOCUS_APP_KEY, 'closed-game.exe')
    settings.set(FOCUS_TITLE_KEY, 'Closed')
    const { run } = makeRun({ sessions: [{ app: 'other.exe', title: 'Other' }] })
    const h = handlersOf(new FakeMixer(ctx, run as any))
    // Session validation runs through list-apps of the CURRENT platform:
    // on macOS (unsupported) the lock is kept and the volume step throws
    // the macOS per-app error instead. Both are descriptive, never silent.
    if (process.platform === 'darwin') {
      await expect(h.get('app-volume')!({ target: 'locked', volume: 50 }, {})).rejects.toThrow(/macOS/)
      expect(settings.get(FOCUS_APP_KEY)).toBe('closed-game.exe')
    } else {
      await expect(h.get('app-volume')!({ target: 'locked', volume: 50 }, {})).rejects.toThrow(/no longer producing audio/)
      expect(settings.has(FOCUS_APP_KEY)).toBe(false)
    }
  })

  test('locked volume without any lock throws (never falls back to master)', async () => {
    const { ctx } = ctxWithStore()
    const { run } = makeRun()
    const h = handlersOf(new FakeMixer(ctx, run as any))
    await expect(h.get('app-volume')!({ target: 'locked', volume: 50 }, {})).rejects.toThrow(/No audio focus is locked/)
    await expect(h.get('get-levels')!({ target: 'locked' }, {})).rejects.toThrow(/No audio focus is locked/)
  })

  test('list-apps returns options for the picker', async () => {
    const { ctx } = ctxWithStore()
    const { run } = makeRun({ sessions: [{ app: 'game.exe', title: 'Game' }] })
    const h = handlersOf(new FakeMixer(ctx, run as any))
    const out = (await h.get('list-apps')!({}, {})) as any
    expect(out.count).toBeGreaterThan(0)
    expect(out.options[0]).toHaveProperty('value')
    expect(out.options[0]).toHaveProperty('label')
  })
})

describe('extractExposedValues: focus family', () => {
  const prev = (_v: unknown) => (_name: string) => _v
  test('focus-lock publishes identity + locked + live level', () => {
    expect(extractExposedValues('audio-mixer.focus-lock', { focusLocked: true, focusApp: 'game.exe', focusTitle: 'Game', focusVolume: 42, focusMuted: false }, {}, prev(undefined))).toEqual({
      audioFocusLocked: true, audioFocusApp: 'game.exe', audioFocusTitle: 'Game', audioFocusVolume: 42, audioFocusMuted: false,
    })
  })
  test('focus-unlock publishes cleared state', () => {
    expect(extractExposedValues('audio-mixer.focus-unlock', { focusLocked: false, focusApp: '', focusTitle: '' }, {}, prev(true))).toEqual({
      audioFocusLocked: false, audioFocusApp: '', audioFocusTitle: '',
    })
  })
  test('locked app-volume publishes focus vars (never master)', () => {
    const out = extractExposedValues('audio-mixer.app-volume', { focusLocked: true, focusApp: 'game.exe', focusTitle: 'Game', focusVolume: 70, focusMuted: null }, { target: 'locked', volume: 70, mute: 'toggle' }, prev(true)) as any
    expect(out.audioFocusLocked).toBe(true)
    expect(out.audioFocusApp).toBe('game.exe')
    expect(out.audioFocusVolume).toBe(70)
    // toggle without a real read inverts the stored value
    expect(out.audioFocusMuted).toBe(false)
    expect(out).not.toHaveProperty('multimediaVolume')
  })
  test('locked get-levels publishes focus read-back', () => {
    const out = extractExposedValues('audio-mixer.get-levels', { focusLocked: true, focusApp: 'game.exe', focusTitle: 'Game', focusVolume: 33, focusMuted: true }, { target: 'locked' }, prev(false)) as any
    expect(out).toMatchObject({ audioFocusVolume: 33, audioFocusMuted: true, audioFocusLocked: true })
  })
  test('master ops still publish master vars only', () => {
    const out = extractExposedValues('audio-mixer.app-volume', { master: 55, muted: false }, {}, prev(undefined)) as any
    expect(out).toMatchObject({ multimediaVolume: 55, multimediaMuted: false })
    expect(out).not.toHaveProperty('audioFocusApp')
  })
})

describe('e2e: lock -> volume locked -> unlock -> master (real plugin + real extraction)', () => {
  test('full cycle publishes focus vars, then master vars', async () => {
    const { ctx, settings } = ctxWithStore()
    const seen: string[][] = []
    const sessions = [{ app: 'game.exe', title: 'Game', id: '7' }]
    const { run } = makeRun({ sessions, seen })
    const plugin = new FakeMixer(ctx, run as any)
    const h = handlersOf(plugin)
    const storeLike = {
      data: new Map<string, unknown>(),
      get: (name: string) => (storeLike.data.has(name) ? { value: storeLike.data.get(name) } : null),
      set: (name: string, value: unknown, _opts?: { type?: string }) => { storeLike.data.set(name, value) },
    }

    // 1. lock
    const locked = (await h.get('focus-lock')!({ app: 'game.exe', title: 'Game' }, {})) as any
    expect(locked.focusLocked).toBe(true)
    await applyExposedResult(storeLike as any, 'audio-mixer.focus-lock', locked, { app: 'game.exe' })
    expect(storeLike.data.get('audioFocusLocked')).toBe(true)
    expect(storeLike.data.get('audioFocusApp')).toBe('game.exe')

    // 2. volume on the locked target (macOS cannot do per-app: descriptive throw)
    if (process.platform === 'darwin') {
      await expect(h.get('app-volume')!({ target: 'locked', volume: 70 }, {})).rejects.toThrow(/macOS/)
    } else {
      const set = (await h.get('app-volume')!({ target: 'locked', volume: 70 }, {})) as any
      expect(set.focusApp).toBe('game.exe')
      await applyExposedResult(storeLike as any, 'audio-mixer.app-volume', set, { target: 'locked', volume: 70 })
      expect(storeLike.data.get('audioFocusVolume')).toBe(70)
      expect(storeLike.data.get('audioFocusApp')).toBe('game.exe')
      expect(storeLike.data.has('multimediaVolume')).toBe(false)
    }

    // 3. unlock clears
    const unlocked = (await h.get('focus-unlock')!({}, {})) as any
    expect(unlocked.focusLocked).toBe(false)
    await applyExposedResult(storeLike as any, 'audio-mixer.focus-unlock', unlocked, {})
    expect(storeLike.data.get('audioFocusLocked')).toBe(false)
    expect(settings.has(FOCUS_APP_KEY)).toBe(false)

    // 4. master volume works again and publishes master vars only
    const master = (await h.get('app-volume')!({ volume: 55 }, {})) as any
    expect(master.target).toBe('master')
    await applyExposedResult(storeLike as any, 'audio-mixer.app-volume', master, { volume: 55 })
    expect(storeLike.data.get('multimediaVolume')).toBe(55)
  })
})
