/**
 * Cliente API del Studio de automatizaciones (Fase A/B).
 *
 * Todo el estado vive en el daemon (flow-automations / flow-scripts /
 * activity): este módulo solo hace fetch tipado, sin estado propio salvo
 * el escaneo de fuentes API (B7) que se calcula de botones ya guardados.
 */

export interface StudioTrigger {
  kind: string
  at?: string
  days?: number[]
  everyMin?: number
  everySec?: number
  varName?: string
  cond?: string
  holdSec?: number
  event?: string
  [k: string]: any
}

export interface StudioAutomation {
  id: string
  name: string
  enabled: boolean
  trigger: StudioTrigger
  also?: StudioTrigger[]
  only?: { cond: string }
  cooldown?: number
  repeat?: { mode: 'again' | 'until'; pauseSec?: number; times?: number; seconds?: number; cond?: string }
  scriptId?: string
  nodes?: any[]
  inputs?: Record<string, any>
  scope?: any
  created_at?: number
  updated_at?: number
  [k: string]: any
}

export interface StudioScript {
  id: string
  name: string
  inputs?: string[]
  timeout?: number
  nodes: any[]
  created_at?: number
  updated_at?: number
  [k: string]: any
}

export interface AutomationRun {
  id: string
  name: string
  label?: string
  at: number // segundos (como DashHub)
  ms: number
  status: string
  source: string | null // trigger | manual | gate
  times: number | null
  errors: string[]
}

export interface AutomationActivity {
  runs: AutomationRun[]
  running: string[]
}

async function readError(res: Response): Promise<string> {
  const body = await res.json().catch(() => null)
  return body?.error || `HTTP ${res.status}`
}

async function apiJson(apiBase: string, path: string, init?: RequestInit): Promise<any> {
  const res = await fetch(`${apiBase}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  })
  if (!res.ok) throw new Error(await readError(res))
  return res.json()
}

export const fetchAutomations = async (apiBase: string): Promise<StudioAutomation[]> => {
  const body = await apiJson(apiBase, '/flow-automations')
  return Array.isArray(body) ? body : []
}

export const createAutomation = (apiBase: string, a: Partial<StudioAutomation>) =>
  apiJson(apiBase, '/flow-automations', { method: 'POST', body: JSON.stringify(a) }) as Promise<StudioAutomation>

export const updateAutomation = (apiBase: string, a: StudioAutomation) =>
  apiJson(apiBase, `/flow-automations/${encodeURIComponent(a.id)}`, { method: 'PUT', body: JSON.stringify(a) }) as Promise<StudioAutomation>

export const deleteAutomation = (apiBase: string, id: string) =>
  apiJson(apiBase, `/flow-automations/${encodeURIComponent(id)}`, { method: 'DELETE' })

export const runAutomationNow = (apiBase: string, id: string) =>
  apiJson(apiBase, `/flow-automations/${encodeURIComponent(id)}/run`, { method: 'POST', body: '{}' })

export const stopAutomation = (apiBase: string, id: string) =>
  apiJson(apiBase, `/flow-automations/${encodeURIComponent(id)}/stop`, { method: 'POST', body: '{}' })

export const fetchAutomationActivity = async (apiBase: string): Promise<AutomationActivity> => {
  const body = await apiJson(apiBase, '/flow-automations/activity')
  return { runs: Array.isArray(body?.runs) ? body.runs : [], running: Array.isArray(body?.running) ? body.running : [] }
}

export const fetchScripts = async (apiBase: string): Promise<StudioScript[]> => {
  const body = await apiJson(apiBase, '/flow-scripts')
  return Array.isArray(body) ? body : []
}

export const createScript = (apiBase: string, s: Partial<StudioScript>) =>
  apiJson(apiBase, '/flow-scripts', { method: 'POST', body: JSON.stringify(s) }) as Promise<StudioScript>

export const updateScript = (apiBase: string, s: StudioScript) =>
  apiJson(apiBase, `/flow-scripts/${encodeURIComponent(s.id)}`, { method: 'PUT', body: JSON.stringify(s) }) as Promise<StudioScript>

export const deleteScript = (apiBase: string, id: string) =>
  apiJson(apiBase, `/flow-scripts/${encodeURIComponent(id)}`, { method: 'DELETE' })

/** Plantilla propia guardada por el usuario (C5, settings del daemon). */
export interface UserTemplate {
  id: string
  name: string
  kind: 'automation' | 'sequence'
  /** Data canónica Fase A: automatización {trigger,...} o secuencia {nodes}. */
  data: Record<string, any>
  needs?: string[]
}

export const USER_TEMPLATES_SETTING_KEY = 'studio.userTemplates'

function sanitizeUserTemplates(raw: any): UserTemplate[] {
  let list: any = raw
  if (typeof raw === 'string') {
    try { list = JSON.parse(raw) } catch { return [] }
  }
  if (!Array.isArray(list)) return []
  return list.filter((ut) =>
    ut && typeof ut.id === 'string' && typeof ut.name === 'string'
    && (ut.kind === 'automation' || ut.kind === 'sequence')
    && ut.data && typeof ut.data === 'object',
  )
}

export async function fetchUserTemplates(apiBase: string): Promise<UserTemplate[]> {
  try {
    const body = await apiJson(apiBase, `/settings?key=${encodeURIComponent(USER_TEMPLATES_SETTING_KEY)}`)
    return sanitizeUserTemplates(body?.value)
  } catch { return [] }
}

export async function saveUserTemplates(apiBase: string, list: UserTemplate[]): Promise<void> {
  await apiJson(apiBase, '/settings', {
    method: 'POST',
    body: JSON.stringify({ key: USER_TEMPLATES_SETTING_KEY, value: JSON.stringify(list) }),
  })
}

/** Ejecuta una acción suelta (test de acción / grabar macro). */
export const executeStudioAction = (apiBase: string, action: any, context: Record<string, any> = {}) =>
  apiJson(apiBase, '/actions/execute', { method: 'POST', body: JSON.stringify({ action, context: { source: 'studio', ...context } }) })

// ---------------------------------------------------------------------------
// B7: fuentes API encontradas en botones ya guardados (sin servicio nuevo)
// ---------------------------------------------------------------------------

export interface ApiSourceHit {
  buttonId: string
  profileId: string
  profileName: string
  pageId: string
  pageName: string
  position: number
  label: string
  actionType: 'http.api-poll' | 'http.http'
  method: string
  url: string
  /** Claves de headers con valores enmascarados si son secretos. */
  headers: Array<{ key: string; value: string; secret: boolean }>
  mappings: Array<{ path: string; varName: string; type?: string }>
  intervalMs?: number
}

const SECRET_HEADER_RE = /auth|key|token|secret|pass|cookie/i

export function maskHeaderValue(key: string, value: any): { value: string; secret: boolean } {
  const secret = SECRET_HEADER_RE.test(key)
  return { value: secret ? '••••••' : String(value ?? ''), secret }
}

function collectActionsDeep(data: any, out: any[]): void {
  if (!data || typeof data !== 'object') return
  const pushList = (list: any) => { if (Array.isArray(list)) for (const a of list) if (a && typeof a === 'object') out.push(a) }
  pushList(data.actions)
  if (data.pressActions && typeof data.pressActions === 'object') {
    for (const v of Object.values(data.pressActions)) pushList(v)
  }
  if (Array.isArray(data.rules)) {
    for (const r of data.rules) { pushList(r?.then); pushList(r?.else) }
  }
  // Widgets embebidos en la propia data del botón (misma recursión acotada).
  if (Array.isArray(data.widgets)) for (const w of data.widgets) collectActionsDeep(w?.data ?? w, out)
}

function parseHeaders(raw: any): Array<{ key: string; value: string; secret: boolean }> {
  let obj: any = raw
  if (typeof raw === 'string' && raw.trim()) {
    try { obj = JSON.parse(raw) } catch { return [] }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return []
  return Object.entries(obj).map(([key, value]) => ({ key, ...maskHeaderValue(key, value) }))
}

function parseMappings(action: any): Array<{ path: string; varName: string; type?: string }> {
  const out: Array<{ path: string; varName: string; type?: string }> = []
  const push = (m: any) => {
    if (m && typeof m === 'object' && (m.varName || m.name) && m.path !== undefined) {
      out.push({ path: String(m.path), varName: String(m.varName ?? m.name), type: m.type ? String(m.type) : undefined })
    }
  }
  const raw = action.parameters?.mappings
  if (Array.isArray(raw)) raw.forEach(push)
  else if (typeof raw === 'string' && raw.trim()) {
    try { const p = JSON.parse(raw); if (Array.isArray(p)) p.forEach(push) } catch { /* sin mappings legibles */ }
  }
  return out
}

function buttonLabel(data: any, position: number): string {
  const raw = data?.label ?? data?.text ?? data?.title ?? data?.caption
  return typeof raw === 'string' && raw.trim() ? raw.trim() : `#${position + 1}`
}

/**
 * Escanea perfiles→páginas→botones (API existente) buscando acciones
 * http.api-poll y http.http con mappings. Devuelve hits con secretos
 * enmascarados. Sin poller nuevo: la salud no se inventa (B7 v1).
 */
export async function scanApiPollSources(apiBase: string): Promise<ApiSourceHit[]> {
  const profiles: any[] = await apiJson(apiBase, '/profiles').catch(() => [])
  const hits: ApiSourceHit[] = []
  await Promise.all((Array.isArray(profiles) ? profiles : []).map(async (profile: any) => {
    const pages: any[] = await apiJson(apiBase, `/pages?profileId=${encodeURIComponent(profile.id)}`).catch(() => [])
    await Promise.all((Array.isArray(pages) ? pages : []).map(async (page: any) => {
      const buttons: any[] = await apiJson(apiBase, `/buttons?pageId=${encodeURIComponent(page.id)}`).catch(() => [])
      for (const btn of Array.isArray(buttons) ? buttons : []) {
        const actions: any[] = []
        collectActionsDeep(btn.data ?? btn, actions)
        for (const action of actions) {
          if (action.type !== 'http.api-poll' && action.type !== 'http.http') continue
          const mappings = parseMappings(action)
          if (action.type === 'http.http' && !mappings.length) continue
          const params = action.parameters ?? {}
          hits.push({
            buttonId: String(btn.id),
            profileId: String(profile.id),
            profileName: String(profile.name ?? profile.id),
            pageId: String(page.id),
            pageName: String(page.name ?? page.id),
            position: Number(btn.position ?? 0),
            label: buttonLabel(btn.data ?? {}, Number(btn.position ?? 0)),
            actionType: action.type,
            method: String(params.method ?? 'GET').toUpperCase(),
            url: String(params.url ?? ''),
            headers: parseHeaders(params.headers),
            mappings,
            intervalMs: params.intervalMs !== undefined ? Number(params.intervalMs) : undefined,
          })
        }
      }
    }))
  }))
  return hits
}
