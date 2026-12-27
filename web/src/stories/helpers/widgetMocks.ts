import { onUnmounted } from 'vue'
import { installFetchMock, json } from './fetchMock'

/**
 * Backend mock for free-mode widgets.
 * - `execute(type, params)`: answers POST /api/v1/actions/execute
 *   (via executeWidgetAction). If it returns an object already carrying `success`,
 *   it is sent as-is (allows simulating errors with success:false);
 *   otherwise it is wrapped in { success: true, result }.
 * - `get(path)`: answers GET /api/v1<path> (used by WorkflowControl for
 *   profiles/pages/settings).
 */
export function installActionMock(
  execute: (type: string, params: Record<string, any>) => unknown,
  get?: (path: string) => unknown,
): () => void {
  return installFetchMock((url, init) => {
    const method = (init?.method ?? 'GET').toUpperCase()
    if (url.endsWith('/api/v1/actions/execute') && method === 'POST') {
      const body = init?.body ? JSON.parse(String(init.body)) : {}
      const type = String(body?.action?.type ?? '')
      const params = (body?.action?.parameters ?? {}) as Record<string, any>
      const result = execute(type, params)
      if (result instanceof Response || result instanceof Error) return result
      if (result !== null && typeof result === 'object' && 'success' in result) return result
      return { success: true, result: result ?? {} }
    }
    if (get && method === 'GET') {
      const marker = '/api/v1'
      const idx = url.indexOf(marker)
      return json(get(idx >= 0 ? url.slice(idx + marker.length) : url))
    }
    return json({})
  })
}

/** Story decorator: installs the mock for the story's lifetime. */
export function withActionMock(
  execute: (type: string, params: Record<string, any>) => unknown,
  get?: (path: string) => unknown,
) {
  return (_story: unknown) => {
    const inner = _story as () => unknown
    return {
      components: { Story: inner() },
      setup() {
        const restore = installActionMock(execute, get)
        onUnmounted(restore)
      },
      template: '<Story />',
    }
  }
}

/** Ready replies for VoicePanelControl in connected-Discord mode. */
export function discordConnected() {
  return (type: string) => {
    if (type === 'discord.status') {
      return { transport: 'rpc', status: 'connected', voice: { mute: false, deaf: false } }
    }
    if (type === 'discord.toggle-mute') return { mute: true }
    if (type === 'discord.toggle-deafen') return { deaf: true }
    return {}
  }
}

/** Ready replies for VoicePanelControl in Voicemod mode. */
export function voicemodReady() {
  return (type: string) => {
    if (type === 'voicemod.get-status') {
      return { connected: true, status: { voice: { name: 'Robot' }, muted: false } }
    }
    if (type === 'voicemod.mute') return { muted: true }
    return {}
  }
}

/** Ready replies for WorkflowControl in clipboard mode. */
export function clipboardFilled() {
  return (type: string) => {
    if (type === 'clipboard.list-slots') {
      return {
        slots: [
          { slot: 'Firma', preview: 'Un saludo cordial', length: 18 },
          { slot: 'Enlace', preview: 'https://ejemplo.local', length: 21 },
          { slot: 'Snippet', preview: 'console.log("hola")', length: 19 },
        ],
      }
    }
    if (type === 'clipboard.history') {
      return {
        entries: [
          { preview: 'Texto copiado ayer', source: 'teclado', ts: 1 },
          { preview: 'Otro fragmento', source: 'widget', ts: 2 },
        ],
      }
    }
    return {}
  }
}
