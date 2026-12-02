/**
 * Mock de `window.fetch` para stories: ningún componente necesita backend real.
 * Instálalo en el `setup()` del wrapper de la story (antes del `onMounted`
 * de los hijos) y restáuralo en `onUnmounted`.
 */
export type FetchHandler = (
  url: string,
  init?: RequestInit,
) => unknown | Promise<unknown>

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

export function installFetchMock(handler: FetchHandler): () => void {
  const original = window.fetch
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const result = await handler(url, init)
    if (result instanceof Response) return result
    if (result instanceof Error) throw result
    return json(result ?? {})
  }) as typeof fetch
  return () => {
    window.fetch = original
  }
}

/** Respuesta por defecto para `POST /api/v1/actions/execute` (widgets). */
export function actionResult(result: unknown = {}) {
  return { success: true, result }
}
