/**
 * Web press feedback: click sound (Web Audio, short oscillator with no
 * external assets, no MIDI) and vibration (navigator.vibrate guarded, mobile
 * above all). Respects the `bdClickSound` / `bdHaptic` toggles of
 * `useBunDeckUi` (persisted in `bundeck:ui` and synced host <-> remotes).
 *
 * HW (physical Stream Deck) has no speaker or vibration: this feedback is
 * web/remotes only and fires from StageBoard and MobileDeck on each
 * press (short/long/double/triple).
 */

import { bdClickSound, bdHaptic } from './useBunDeckUi'

export type FeedbackKind = 'click' | 'double' | 'triple' | 'long'

let ctx: AudioContext | null = null

/** Tests only: releases the cached AudioContext between cases. */
export function __resetFeedbackAudio(): void {
  ctx = null
}

function ensureCtx(): AudioContext | null {
  try {
    if (typeof window === 'undefined') return null
    const AC =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AC) return null
    if (!ctx) ctx = new AC()
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
    return ctx
  } catch {
    return null
  }
}

/** Soft click: only sounds if the sound toggle is on. */
export function playClick(): void {
  if (!bdClickSound.value) return
  try {
    const ac = ensureCtx()
    if (!ac) return
    const t = ac.currentTime
    const osc = ac.createOscillator()
    const gain = ac.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(1900, t)
    gain.gain.setValueAtTime(0.0001, t)
    gain.gain.exponentialRampToValueAtTime(0.18, t + 0.006)
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.07)
    osc.connect(gain)
    gain.connect(ac.destination)
    osc.start(t)
    osc.stop(t + 0.09)
  } catch {
    /* best-effort: feedback never breaks the press */
  }
}

/**
 * Vibration: only if the haptic toggle is on AND the browser
 * supports it (`'vibrate' in navigator`). Returns whatever the browser returns.
 */
export function vibrate(pattern: number | number[] = 12): boolean {
  if (!bdHaptic.value) return false
  try {
    if (typeof navigator === 'undefined') return false
    if (!('vibrate' in navigator)) return false
    return navigator.vibrate(pattern)
  } catch {
    return false
  }
}

const LONG_PATTERN = [25, 40, 60]
const DOUBLE_PATTERN = [15, 30, 25]
const TRIPLE_PATTERN = [15, 25, 15, 25, 30]

/** Full feedback of an already-resolved press (short/long/double/triple). */
export function pressFeedback(kind: FeedbackKind = 'click'): void {
  playClick()
  if (kind === 'long') vibrate(LONG_PATTERN)
  else if (kind === 'double') vibrate(DOUBLE_PATTERN)
  else if (kind === 'triple') vibrate(TRIPLE_PATTERN)
  else vibrate(12)
}

/** Sugar for components (same singleton instance, no own state). */
export function useFeedback() {
  return { playClick, vibrate, pressFeedback }
}
