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
 * - No tracked buttons -> the timer stops entirely (zero cost, same idle
 *   idea as the HA watcher with no entities configured).
 * - Errors back off exponentially (3 s -> 6 s -> 12 s -> max 30 s, same
 *   ceiling as the HA watcher) and never throw: a missing `pactl` or a
 *   denied PowerShell must degrade to stale buttons, never a daemon crash.
 * - Noise-safe: values are rounded (volume int) and only actual changes are
 *   published (diff against `lastValues`, same as HA `syncAllFromRest`).
 *   Simulated reads (tool missing) are never published.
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
  private pollTimer: ReturnType<typeof setInterval> | null = null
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
      active: this.pollTimer != null,
      trackedMaster: this.usage.master,
      trackedMic: this.usage.mic,
      lastEventTs: this.lastEventTs,
      lastError: this.lastError,
      pollMs: this.currentDelay,
      simulated: this.simulated,
      source: this.source,
    }
  }

  async start(dbLike?: any): Promise<void> {
    if (this.starting) return
    this.starting = true
    this.stopped = false
    try {
      if (dbLike) this.dbRef = dbLike
      this.refreshTracked(dbLike ?? this.dbRef)
      if (!this.usage.master && !this.usage.mic) {
        this.stopTimer()
        return
      }
      if (this.deps.autoPoll === false) return
      this.ensureTimer()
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
    this.stopTimer()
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
        this.stopTimer()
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
      if (state.simulated) return 0
      let updated = 0
      // Master mute + volume only when a master button exists.
      if (this.usage.master) {
        if (typeof state.muted === 'boolean') {
          if (this.changed('multimediaMuted', state.muted)) {
            await this.publish('multimediaMuted', state.muted, 'bool')
            this.lastValues.set('multimediaMuted', state.muted)
            updated++
          }
        }
        if (typeof state.master === 'number' && Number.isFinite(state.master)) {
          const vol = Math.min(100, Math.max(0, Math.round(state.master)))
          if (this.changed('multimediaVolume', vol)) {
            await this.publish('multimediaVolume', vol, 'numeric')
            this.lastValues.set('multimediaVolume', vol)
            updated++
          }
        }
      }
      // Mic mute only when a mic button exists and the OS reports it.
      if (this.usage.mic && typeof state.micMuted === 'boolean') {
        if (this.changed('audioMicMuted', state.micMuted)) {
          await this.publish('audioMicMuted', state.micMuted, 'bool')
          this.lastValues.set('audioMicMuted', state.micMuted)
          updated++
        }
      }
      if (updated > 0) {
        this.lastEventTs = Date.now()
        this.failures = 0
        this.currentDelay = AUDIO_ACTIVE_POLL_MS
        this.lastError = null
      }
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

  private changed(name: string, value: boolean | number): boolean {
    return this.lastValues.get(name) !== value
  }

  private async publish(name: string, value: boolean | number, type: string): Promise<void> {
    if (this.deps.publish) {
      await this.deps.publish(name, value, type)
      return
    }
    const store = getVariableStore()
    await store.set(name, value, { type, source: 'integration:audio' })
  }

  private ensureTimer(): void {
    if (this.pollTimer || this.stopped) return
    this.currentDelay = AUDIO_ACTIVE_POLL_MS
    this.pollTimer = setInterval(() => {
      if (this.stopped) return
      void this.syncOnce().catch(() => {})
    }, this.currentDelay)
    if (typeof (this.pollTimer as any)?.unref === 'function') {
      try {
        ;(this.pollTimer as any).unref()
      } catch {
        /* noop */
      }
    }
  }

  private reschedule(): void {
    if (this.stopped || this.deps.autoPoll === false) return
    if (!this.pollTimer) {
      this.ensureTimerWithDelay()
      return
    }
    // Apply the new backoff delay to the running timer.
    this.stopTimer()
    this.ensureTimerWithDelay()
  }

  private ensureTimerWithDelay(): void {
    if (this.stopped) return
    this.pollTimer = setInterval(() => {
      if (this.stopped) return
      void this.syncOnce().catch(() => {})
    }, this.currentDelay)
    if (typeof (this.pollTimer as any)?.unref === 'function') {
      try {
        ;(this.pollTimer as any).unref()
      } catch {
        /* noop */
      }
    }
  }

  private stopTimer(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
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
