/**
 * `window.fetch` mock for stories: no component needs a real backend.
 * Install it in the story wrapper's `setup()` (before the children's
 * `onMounted`) and restore it in `onUnmounted`.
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

/** Default reply for `POST /api/v1/actions/execute` (widgets). */
export function actionResult(result: unknown = {}) {
  return { success: true, result }
}
