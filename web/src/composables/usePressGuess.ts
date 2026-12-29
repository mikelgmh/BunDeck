/**
 * usePressGuess — guess optimista de pulsación en superficies de solo uso
 * (Fase 2B, 2.6; patrón DashHub guess()).
 *
 * Al pulsar, la tecla se pinta con el estado "adivinado" al instante, sin
 * esperar a la confirmación del daemon. El guess vive GUESS_MS (5s) como
 * mucho y se retira antes si llega la confirmación autoritativa de ESE
 * botón (broadcast button.pressed/action.finished), si la acción falla
 * (revierte; el toast de error existente sigue saliendo como hoy) o al
 * vencer el timeout (revierte en silencio). Re-pulsar refresca el timer
 * de esa tecla. Es SOLO visual: no toca aria-busy ni anuncia nada por
 * aria-live (nunca se afirma al lector de pantalla una acción no
 * confirmada). Al desmontar la superficie se limpian todos los timers.
 *
 * Clave por botón: posición en StageBoard (BunDeckApp uso/kiosco) o widget
 * id en MobileDeck; el mapeo opcional key↔buttonId permite limpiar al
 * llegar el broadcast con buttonId del daemon.
 */
import { onScopeDispose, ref, type Ref } from 'vue'

export const GUESS_MS = 5000

export interface PressGuess {
  /** Claves con guess activo (reactivo, para pintar bd-guess). */
  guessed: Ref<string[]>
  guess: (key: string, buttonId?: string | null) => void
  clear: (key: string) => void
  clearByButtonId: (buttonId: string) => void
  clearAll: () => void
  has: (key: string) => boolean
}

export function usePressGuess(): PressGuess {
  const guessed = ref<string[]>([])
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const buttonByKey = new Map<string, string>()

  function clear(key: string) {
    const timer = timers.get(key)
    if (timer) clearTimeout(timer)
    timers.delete(key)
    for (const [buttonId, k] of buttonByKey) {
      if (k === key) buttonByKey.delete(buttonId)
    }
    if (guessed.value.includes(key)) {
      guessed.value = guessed.value.filter((g) => g !== key)
    }
  }

  function guess(key: string, buttonId?: string | null) {
    if (!key) return
    const existing = timers.get(key)
    if (existing) clearTimeout(existing)
    if (!guessed.value.includes(key)) guessed.value = [...guessed.value, key]
    if (buttonId) buttonByKey.set(String(buttonId), key)
    timers.set(key, setTimeout(() => clear(key), GUESS_MS))
  }

  function clearByButtonId(buttonId: string) {
    const key = buttonByKey.get(String(buttonId))
    if (key) clear(key)
  }

  function clearAll() {
    for (const key of [...timers.keys()]) clear(key)
    guessed.value = []
  }

  function has(key: string): boolean {
    return guessed.value.includes(key)
  }

  try {
    onScopeDispose(clearAll)
  } catch { /* fuera de scope (tests sin effectScope): el llamante limpia */ }

  return { guessed, guess, clear, clearByButtonId, clearAll, has }
}
