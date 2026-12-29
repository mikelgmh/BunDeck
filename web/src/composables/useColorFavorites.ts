import { ref } from 'vue'
import { normalizeHex } from '../utils/color'

/**
 * useColorFavorites — the single app-wide store for custom-picker favorites.
 *
 * Every same-style color selector (key icon color, key background,
 * conditional-appearance icon/background overrides) reads and writes the
 * same list: starring a color in one selector makes it visible in all of
 * them. Persistence is the daemon SQLite `settings` table under
 * `ui.colorFavorites` (a JSON array string, via the generic settings
 * endpoint — no new table), with a localStorage mirror so the picker still
 * works offline and tests stay hermetic.
 */

export const COLOR_FAVORITES_KEY = 'ui.colorFavorites'
export const MAX_COLOR_FAVORITES = 16

const LS_KEY = 'bundeck:colorFavorites'

const favorites = ref<string[]>([])
let loadedFor: string | null = null
let inflight: Promise<void> | null = null
let apiBaseHint = ''

function parseStored(raw: unknown): string[] {
  try {
    const arr = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (!Array.isArray(arr)) return []
    const out: string[] = []
    for (const v of arr) {
      const hex = normalizeHex(v)
      if (hex && !out.includes(hex)) out.push(hex)
      if (out.length >= MAX_COLOR_FAVORITES) break
    }
    return out
  } catch {
    return []
  }
}

function readLocal(): string[] {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return []
  try {
    return parseStored(localStorage.getItem(LS_KEY))
  } catch {
    return []
  }
}

function writeLocal(list: string[]): void {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(list))
  } catch {
    /* private mode: the daemon copy still persists */
  }
}

async function persist(): Promise<void> {
  writeLocal(favorites.value)
  if (!apiBaseHint) return
  try {
    await fetch(`${apiBaseHint}/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: COLOR_FAVORITES_KEY, value: JSON.stringify(favorites.value) }),
    })
  } catch {
    /* best-effort: local copy + next load keep the UX working */
  }
}

function ensureLoaded(apiBase?: string): Promise<void> {
  const base = apiBase ?? ''
  if (apiBaseHint === '' && base) apiBaseHint = base
  if (loadedFor === (apiBaseHint || '(local)')) return Promise.resolve()
  if (inflight) return inflight
  inflight = (async () => {
    const local = readLocal()
    if (apiBaseHint) {
      try {
        const res = await fetch(`${apiBaseHint}/settings?key=${encodeURIComponent(COLOR_FAVORITES_KEY)}`)
        if (res.ok) {
          const body = await res.json().catch(() => ({}))
          const remote = parseStored((body as any)?.value)
          favorites.value = remote.length ? remote : local
          loadedFor = apiBaseHint
          writeLocal(favorites.value)
          return
        }
      } catch {
        /* daemon unreachable: fall through to local */
      }
    }
    favorites.value = local
    loadedFor = apiBaseHint || '(local)'
  })().finally(() => {
    inflight = null
  })
  return inflight
}

/** Test-only: drop the singleton state so suites stay isolated. */
export function resetColorFavoritesForTests(): void {
  favorites.value = []
  loadedFor = null
  inflight = null
  apiBaseHint = ''
  try {
    localStorage.removeItem(LS_KEY)
  } catch {
    /* noop */
  }
}

export function useColorFavorites(apiBase?: string) {
  void ensureLoaded(apiBase)

  const isFavorite = (hex: unknown): boolean => {
    const n = normalizeHex(hex)
    return n !== null && favorites.value.includes(n)
  }

  const toggleFavorite = (hex: unknown): boolean => {
    const n = normalizeHex(hex)
    if (!n) return false
    const i = favorites.value.indexOf(n)
    if (i >= 0) favorites.value = favorites.value.filter((c) => c !== n)
    else favorites.value = [n, ...favorites.value].slice(0, MAX_COLOR_FAVORITES)
    void persist()
    return i < 0
  }

  return { favorites, isFavorite, toggleFavorite, ensureLoaded: () => ensureLoaded(apiBase) }
}
