/**
 * audio-state-watcher.ts — Live external-state sync for audio (HA-watcher style).
 *
 * Problem: `multimedia.*` / `audio-mixer.*` buttons only updated their
 * `multimediaMuted` / `audioMicMuted` variables when the user pressed the
 * key (optimistic toggle in `variables/exposed.ts`). Changing the volume or
 * mute in the OS (tray slider, keyboard key, another app) left the buttons
 * stale until the next press.
 *
 * This watcher follows the `homeassistant-watcher.ts` pattern instead of a
 * parallel system:
 * - It tracks which buttons actually use audio actions (same DB scan idea as
 *   `collectHomeAssistantEntities`, see `collectAudioUsage` below).
 * - It publishes through the shared `VariableStore`, which already broadcasts
 *   `variable.changed` (topic `variables`) to web + Stream Deck repaint.
 *   No new transport, no new widget protocol.
 *
 * Mechanism (event-driven where the OS offers it, polling where it does not):
 * - Today all three desktop OSes go through lightweight polling via
 *   `audio-state-provider.ts` (see its capability matrix for what is readable
 *   where). None offers a cheap TS-level event feed without a native binding,
 *   so polling is the portable baseline.
 * - Future event sources (Windows IMMNotificationClient endpoint callbacks,
 *   Linux `pactl subscribe`, macOS CoreAudio listeners) plug into
 *   `notifyExternalChange()` / the `subscribe` seam: an event triggers an
 *   immediate `syncOnce()`, the poll loop stays as fallback. No busy loops.
 *
 * Polling discipline (no battery/CPU abuse):
 * - ACTIVE_POLL_MS = 3000 while at least one audio button exists. One OS read
 *   costs 1-2 short process spawns (~50-200 ms, well under 1% average CPU);
 *   3 s keeps the button lag imperceptible without spawn churn. Windows
 *   PowerShell startup (~300 ms) is the reason this is 3 s and not 1 s.
 * - TRACK_REFRESH_MS = 15000 supervisor: re-scans saved buttons so adding
 *   the first audio button starts polling (and removing the last one stops
 *   it) without a restart. One cheap DB scan; zero OS spawns while idle.
 * - Errors back off exponentially (3 s -> 6 s -> 12 s -> max 30 s, same
 *   ceiling as the HA watcher) and never throw: a missing `pactl` or a
 *   denied PowerShell must degrade to stale buttons, never a daemon crash.
 *   Unreadable-but-expected states (simulated reads) back off the same way.
 * - Noise-safe: values are rounded (volume int) and only actual changes are
 *   published (diff against the stored variable, so a press-time write that
 *   the OS later reverts still converges). Simulated reads are never
 *   published.
 *
 * Variables published (global scope):
 * - `multimediaMuted` (bool) + `multimediaVolume` (numeric 0-100): only when
 *   a master-volume button exists (`multimedia.*`, `audio-mixer.app-volume`,
 *   `audio-mixer.get-levels`, `audio-mixer.volume-control`).
 * - `audioMicMuted` (bool): only when an `audio-mixer.mic-mute` button exists
 *   and the OS actually reports it (null on Windows -> skipped).
 *
 * Lifecycle: started from `server.ts` after services init (next to the HA
 * watcher). Best-effort everywhere: never throws, never breaks daemon boot.
 */

import { readAudioState, type AudioState } from './audio-state-provider'
import { getVariableStore } from '../variables/store'

/** Active poll while audio buttons exist (see header for why 3 s). */
export const AUDIO_ACTIVE_POLL_MS = 3000
/** Backoff ceiling on repeated read errors (matches HA watcher). */
export const AUDIO_MAX_BACKOFF_MS = 30_000
/**
 * Tracking refresh while idle or active: re-scans saved buttons so adding
 * the first audio button starts polling (and removing the last one stops
 * it) without a daemon restart. 15 s keeps the steady-state cost to one
 * cheap DB scan; the active 3 s poll does its own refresh every tick.
 */
export const AUDIO_TRACK_REFRESH_MS = 15_000

const MASTER_TYPES = new Set([
  'multimedia.multimedia',
  'audio-mixer.app-volume',
  'audio-mixer.get-levels',
  'audio-mixer.volume-control',
])
const MIC_TYPES = new Set(['audio-mixer.mic-mute'])

export interface AudioUsage {
  master: boolean
  mic: boolean
}

/** Scan saved buttons for audio actions (any nesting, like the HA scan). */
export function collectAudioUsage(dbLike: any): AudioUsage {
  const out: AudioUsage = { master: false, mic: false }
  try {
    const profiles: any[] = dbLike?.getProfiles?.() ?? []
    for (const profile of profiles) {
      let pages: any[] = []
      try {
        pages = dbLike.getPagesByProfile(profile.id) ?? []
      } catch {
        continue
      }
      for (const page of pages) {
        let buttons: any[] = []
        try {
          buttons = dbLike.getButtonsByPage(page.id) ?? []
        } catch {
          continue
        }
        for (const b of buttons) {
          scanValue((b as any)?.data, out)
          if (out.master && out.mic) return out
        }
      }
    }
  } catch {
    /* best-effort */
  }
  return out
}

function scanValue(v: any, out: AudioUsage): void {
  if (!v || typeof v !== 'object') return
  if (Array.isArray(v)) {
    for (const item of v) scanValue(item, out)
    return
  }
  const t = (v as any).type
  if (typeof t === 'string') {
    if (MASTER_TYPES.has(t)) out.master = true
    if (MIC_TYPES.has(t)) out.mic = true
  }
  for (const k of Object.keys(v)) {
    const child = (v as any)[k]
    if (child && typeof child === 'object') scanValue(child, out)
  }
}

export interface AudioWatcherDeps {
  /** Override the OS read (tests inject a fake feed). */
  readState?: () => Promise<AudioState>
  /** Override the publish step (tests capture instead of touching the DB). */
  publish?: (name: string, value: boolean | number, type: string) => Promise<void> | void
  /**
   * Read the currently stored variable value (production: VariableStore).
   * Lets the watcher converge when a press wrote the variable without the
   * OS changing: the reading is compared against the store, not just the
   * watcher's own cache. Omit (unit tests) for cache-only comparison.
   */
  readStore?: (name: string) => unknown
  /** Unit tests set false to avoid real timers. */
  autoPoll?: boolean
  /** Injectable platform for the default reader (tests). */
  platform?: string
}

export interface AudioWatcherStatus {
  active: boolean
  trackedMaster: boolean
  trackedMic: boolean
  lastEventTs: number | null
  lastError: string | null
  pollMs: number
  simulated: boolean
  source: string | null
}

export class AudioStateWatcher {
  private activeTimer: ReturnType<typeof setInterval> | null = null
  private supervisorTimer: ReturnType<typeof setInterval> | null = null
  private usage: AudioUsage = { master: false, mic: false }
  private lastValues = new Map<string, boolean | number>()
  private lastEventTs: number | null = null
  private lastError: string | null = null
  private failures = 0
  private currentDelay = AUDIO_ACTIVE_POLL_MS
  private simulated = false
  private source: string | null = null
  private dbRef: any | null = null
  private starting = false
  private stopped = false
  private syncing = false
  private deps: AudioWatcherDeps

  constructor(deps: AudioWatcherDeps = {}) {
    this.deps = deps
  }

  getStatus(): AudioWatcherStatus {
    return {
      active: this.activeTimer != null,
      trackedMaster: this.usage.master,
      trackedMic: this.usage.mic,
      lastEventTs: this.lastEventTs,
      lastError: this.lastError,
      pollMs: this.currentDelay,
      simulated: this.simulated,
      source: this.source,
    }
  }

  async start(dbLike?: any, opts?: { readStore?: (name: string) => unknown }): Promise<void> {
    if (this.starting) return
    this.starting = true
    this.stopped = false
    try {
      if (dbLike) this.dbRef = dbLike
      if (opts?.readStore) this.deps.readStore = opts.readStore
      // Fresh (re)start: drop any previous backoff/error state.
      this.failures = 0
      this.currentDelay = AUDIO_ACTIVE_POLL_MS
      this.lastError = null
      this.refreshTracked(dbLike ?? this.dbRef)
      if (this.deps.autoPoll === false) return
      this.ensureSupervisor()
      // The supervisor starts active polling when audio buttons appear, so
      // a daemon booted with no audio buttons still picks them up later.
      this.refreshTrackedAndEnsure()
      // Initial sync so boot state is correct without pressing anything.
      void this.syncOnce().catch(() => {})
    } finally {
      this.starting = false
    }
  }

  async restart(dbLike?: any): Promise<void> {
    this.stop()
    await this.start(dbLike)
  }

  stop(): void {
    this.stopped = true
    this.stopActive()
    this.stopSupervisor()
  }

  refreshTracked(dbLike?: any): void {
    try {
      const db = dbLike ?? this.dbRef ?? lazyDb()
      if (!db) return
      this.usage = collectAudioUsage(db)
    } catch {
      /* keep previous */
    }
  }

  /**
   * Re-scan buttons and start/stop active polling accordingly. Called by
   * the supervisor tick; button-mutation paths can call it too for an
   * immediate reaction instead of waiting for the next tick.
   */
  refreshTrackedAndEnsure(dbLike?: any): void {
    this.refreshTracked(dbLike ?? this.dbRef)
    if (this.deps.autoPoll === false || this.stopped) return
    if (this.usage.master || this.usage.mic) {
      const wasActive = this.activeTimer != null
      this.ensureActive()
      // Transition idle -> tracked: sync now instead of waiting one tick.
      if (!wasActive) void this.syncOnce().catch(() => {})
    } else {
      this.stopActive()
    }
  }

  /**
   * External-event seam (future IMMNotificationClient / `pactl subscribe` /
   * CoreAudio listeners): an OS event calls this to sync immediately instead
   * of waiting for the next poll tick. Safe to call at any rate: concurrent
   * syncs collapse into one.
   */
  async notifyExternalChange(): Promise<void> {
    await this.syncOnce()
  }

  /** Single poll + diff + publish cycle (also used by tests). */
  async syncOnce(): Promise<number> {
    if (this.syncing) return 0
    this.syncing = true
    try {
      if (this.dbRef) this.refreshTracked(this.dbRef)
      if (!this.usage.master && !this.usage.mic) {
        this.stopActive()
        return 0
      }
      let state: AudioState
      if (this.deps.readState) {
        state = await this.deps.readState()
      } else {
        state = await readAudioState(this.deps.platform ?? process.platform)
      }
      this.simulated = state.simulated
      this.source = state.source ?? null
      if (state.simulated) {
        // Unreadable right now (missing tool, unsupported platform): never
        // publish, but back off like a read error instead of spawning a
        // failing process every 3 s forever.
        this.noteSoftFailure('OS audio state is currently unreadable (missing tool or unsupported platform)')
        return 0
      }
      let updated = 0
      // Master mute + volume only when a master button exists. Each reading
      // is compared against the stored variable (a press may have written
      // it without the OS changing), falling back to the watcher's cache.
      if (this.usage.master) {
        if (typeof state.muted === 'boolean') {
          if (this.differs('multimediaMuted', state.muted)) {
            await this.publish('multimediaMuted', state.muted, 'bool')
            this.lastValues.set('multimediaMuted', state.muted)
            updated++
          }
        }
        if (typeof state.master === 'number' && Number.isFinite(state.master)) {
          const vol = Math.min(100, Math.max(0, Math.round(state.master)))
          if (this.differs('multimediaVolume', vol)) {
            await this.publish('multimediaVolume', vol, 'numeric')
            this.lastValues.set('multimediaVolume', vol)
            updated++
          }
        }
      }
      // Mic mute only when a mic button exists and the OS reports it.
      if (this.usage.mic && typeof state.micMuted === 'boolean') {
        if (this.differs('audioMicMuted', state.micMuted)) {
          await this.publish('audioMicMuted', state.micMuted, 'bool')
          this.lastValues.set('audioMicMuted', state.micMuted)
          updated++
        }
      }
      // A successful real read clears failure state even when nothing
      // changed; only the event timestamp waits for an actual publication.
      if (this.failures !== 0 || this.currentDelay !== AUDIO_ACTIVE_POLL_MS || this.lastError !== null) {
        this.failures = 0
        this.currentDelay = AUDIO_ACTIVE_POLL_MS
        this.lastError = null
        this.recreateActive()
      }
      if (updated > 0) this.lastEventTs = Date.now()
      return updated
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : String(e)
      this.failures++
      // Exponential backoff with the same 30 s ceiling as the HA watcher.
      this.currentDelay = Math.min(
        AUDIO_ACTIVE_POLL_MS * Math.pow(2, Math.min(this.failures, 4)),
        AUDIO_MAX_BACKOFF_MS,
      )
      this.reschedule()
      return 0
    } finally {
      this.syncing = false
    }
  }

  /** True when the OS reading differs from the stored (or cached) value. */
  private differs(name: string, value: boolean | number): boolean {
    try {
      if (this.deps.readStore) {
        const stored = this.deps.readStore(name)
        if (stored !== undefined) return stored !== value
      }
    } catch {
      /* fall through to the cache */
    }
    return this.lastValues.get(name) !== value
  }

  /** Soft failure (unreadable, not an exception): back off without publishing. */
  private noteSoftFailure(message: string): void {
    this.lastError = message
    this.failures++
    this.currentDelay = Math.min(
      AUDIO_ACTIVE_POLL_MS * Math.pow(2, Math.min(this.failures, 4)),
      AUDIO_MAX_BACKOFF_MS,
    )
    this.reschedule()
  }

  private async publish(name: string, value: boolean | number, type: string): Promise<void> {
    if (this.deps.publish) {
      await this.deps.publish(name, value, type)
      return
    }
    const store = getVariableStore()
    await store.set(name, value, { type, source: 'integration:audio' })
  }

  private ensureActive(): void {
    if (this.activeTimer || this.stopped || this.deps.autoPoll === false) return
    if (!this.usage.master && !this.usage.mic) return
    this.activeTimer = setInterval(() => {
      if (this.stopped) return
      void this.syncOnce().catch(() => {})
    }, this.currentDelay)
    unrefTimer(this.activeTimer)
  }

  /** Restart the active interval at the current delay (e.g. after recovery). */
  private recreateActive(): void {
    if (this.deps.autoPoll === false || this.stopped) return
    if (!this.activeTimer) return
    this.stopActive()
    this.ensureActive()
  }

  private ensureSupervisor(): void {
    if (this.supervisorTimer || this.stopped || this.deps.autoPoll === false) return
    this.supervisorTimer = setInterval(() => {
      if (this.stopped) return
      try {
        this.refreshTrackedAndEnsure()
      } catch {
        /* best-effort */
      }
    }, AUDIO_TRACK_REFRESH_MS)
    unrefTimer(this.supervisorTimer)
  }

  private reschedule(): void {
    if (this.stopped || this.deps.autoPoll === false) return
    if (!this.activeTimer) {
      this.ensureActiveWithDelay()
      return
    }
    // Apply the new backoff delay to the running timer.
    this.stopActive()
    this.ensureActiveWithDelay()
  }

  private ensureActiveWithDelay(): void {
    if (this.stopped || this.deps.autoPoll === false) return
    if (!this.usage.master && !this.usage.mic) return
    this.activeTimer = setInterval(() => {
      if (this.stopped) return
      void this.syncOnce().catch(() => {})
    }, this.currentDelay)
    unrefTimer(this.activeTimer)
  }

  private stopActive(): void {
    if (this.activeTimer) {
      clearInterval(this.activeTimer)
      this.activeTimer = null
    }
  }

  private stopSupervisor(): void {
    if (this.supervisorTimer) {
      clearInterval(this.supervisorTimer)
      this.supervisorTimer = null
    }
  }
}

function unrefTimer(t: unknown): void {
  if (typeof (t as any)?.unref === 'function') {
    try {
      ;(t as any).unref()
    } catch {
      /* noop */
    }
  }
}

function lazyDb(): any | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { DatabaseService } = require('../db')
    return new DatabaseService()
  } catch {
    return null
  }
}

/** Process-wide singleton (server.ts shares it like the HA watcher). */
export const audioStateWatcher = new AudioStateWatcher()

export async function startAudioStateWatcher(dbLike?: any): Promise<void> {
  await audioStateWatcher.start(dbLike)
}

export async function restartAudioStateWatcher(dbLike?: any): Promise<void> {
  await audioStateWatcher.restart(dbLike)
}
