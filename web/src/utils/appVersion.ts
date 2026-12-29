/**
 * appVersion — fuente ÚNICA de versión de la app para la web (Fases 3/4).
 *
 * Verdad: el root package.json (única fuente canónica del repo, ver
 * AGENTS.md) expuesto por el daemon en GET /api/v1/version
 * ({version, channel, buildDate} vía getVersion()). El package.json de
 * web/ (0.1.0) es un placeholder y NO se usa. Si el daemon no responde,
 * la versión es null (whats-new no se muestra y el diagnóstico dice
 * "unknown"): nunca se hardcodea un string de versión en componentes.
 */

const cache = new Map<string, Promise<string | null>>()

export async function fetchAppVersion(apiBase: string): Promise<string | null> {
  const base = String(apiBase ?? '').trim()
  if (!base) return null
  const hit = cache.get(base)
  if (hit) return hit
  const promise = (async () => {
    try {
      const res = await fetch(`${base.replace(/\/+$/, '')}/version`, {
        signal: AbortSignal.timeout(8000),
      })
      if (!res.ok) return null
      const data = await res.json().catch(() => null)
      const v = typeof data?.version === 'string' ? data.version.trim() : ''
      return v || null
    } catch {
      return null
    }
  })()
  cache.set(base, promise)
  return promise
}

/** Solo tests: limpia la caché entre escenarios. */
export function __resetAppVersionCacheForTests(): void {
  cache.clear()
}
