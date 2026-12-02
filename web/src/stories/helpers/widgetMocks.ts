import { onUnmounted } from 'vue'
import { installFetchMock, json } from './fetchMock'

/**
 * Mock de backend para widgets de modo libre.
 * - `execute(type, params)`: responde a POST /api/v1/actions/execute
 *   (vía executeWidgetAction). Si devuelve un objeto que ya trae `success`,
 *   se envía tal cual (permite simular errores con success:false);
 *   si no, se envuelve en { success: true, result }.
 * - `get(path)`: responde a GET /api/v1<path> (lo usa WorkflowControl para
 *   perfiles/páginas/ajustes).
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

/** Decorador de story: instala el mock durante la vida de la story. */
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

/** Respuestas listas para VoicePanelControl en modo Discord conectado. */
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

/** Respuestas listas para VoicePanelControl en modo Voicemod. */
export function voicemodReady() {
  return (type: string) => {
    if (type === 'voicemod.get-status') {
      return { connected: true, status: { voice: { name: 'Robot' }, muted: false } }
    }
    if (type === 'voicemod.mute') return { muted: true }
    return {}
  }
}

/** Respuestas listas para WorkflowControl en modo portapapeles. */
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
