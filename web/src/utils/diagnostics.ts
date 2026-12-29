/**
 * diagnostics — reporte "Reportar un problema" con diagnóstico copiable
 * (Fase 4, 4.3). Util pura + copiado compartido.
 *
 * Privacidad por construcción: el reporte solo lleva versión, superficie,
 * ruta SIN query, origen/puerto de la API, IP/host LAN ya resuelto en el
 * flujo (sin URL de invite ni código), online/offline, banderas
 * onboarded/wizardCompleted, ids de plugins pendientes (nunca valores) y
 * hora. Sin user-agent (mínimo necesario), sin paths personales y con
 * barrido defensivo: toda clave extra sospechosa (token/secret/password/
 * invite/code/credential/apiKey) se descarta y cualquier query string se
 * recorta de los valores de ruta/origen.
 */

export interface DiagnosticFacts {
  version?: string | null
  surface: string
  path?: string | null
  apiBase?: string | null
  lanIp?: string | null
  online?: boolean | null
  onboarded?: boolean | null
  wizardCompleted?: boolean | null
  pendingPluginIds?: string[]
  services?: string[]
  wsConnected?: boolean | null
  when?: Date | string
  [key: string]: unknown
}

const BANNED_KEY = /token|secret|password|passwd|invite|credential|api[_-]?key/i
const ID_RE = /^[A-Za-z0-9_-]+$/

function cleanScalar(v: unknown): string {
  return String(v ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function stripQuery(value: string): string {
  const q = value.indexOf('?')
  const h = value.indexOf('#')
  const cut = [q, h].filter((n) => n >= 0).sort((a, b) => a - b)[0]
  return cut === undefined ? value : value.slice(0, cut)
}

function apiOrigin(apiBase: string | null | undefined): string {
  if (!apiBase) return 'unknown'
  try {
    const u = new URL(apiBase)
    return u.origin
  } catch {
    return 'unknown'
  }
}

function sanitizeHost(value: string | null | undefined): string {
  if (!value) return 'unknown'
  const cleaned = stripQuery(cleanScalar(value))
  // Solo host/puerto: recorta cualquier resto de ruta tipo URL.
  const host = cleaned.split('/')[0].split('?')[0]
  return host || 'unknown'
}

function boolLabel(v: boolean | null | undefined): string {
  if (v === null || v === undefined) return 'unknown'
  return v ? 'yes' : 'no'
}

export function buildDiagnosticReport(input: DiagnosticFacts): string {
  const facts: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(input ?? {})) {
    if (BANNED_KEY.test(k)) continue
    facts[k] = v
  }
  const whenRaw = facts.when
  const when = whenRaw instanceof Date
    ? whenRaw.toISOString()
    : typeof whenRaw === 'string' && whenRaw
      ? whenRaw
      : new Date().toISOString()

  const pending = (Array.isArray(facts.pendingPluginIds) ? facts.pendingPluginIds : [])
    .map((id) => cleanScalar(id))
    .filter((id) => ID_RE.test(id))
  const services = (Array.isArray(facts.services) ? facts.services : [])
    .map((s) => cleanScalar(s).replace(/\?.*$/, ''))
    .filter(Boolean)

  const lines: string[] = [
    'BunDeck diagnostic report',
    `Version: ${cleanScalar(facts.version) || 'unknown'}`,
    `When: ${when}`,
    `Surface: ${cleanScalar(facts.surface) || 'unknown'}`,
    `Path: ${stripQuery(cleanScalar(facts.path)) || 'unknown'}`,
    `API: ${apiOrigin(typeof facts.apiBase === 'string' ? facts.apiBase : null)}`,
    `LAN host: ${sanitizeHost(typeof facts.lanIp === 'string' ? facts.lanIp : null)}`,
    `Online: ${boolLabel(typeof facts.online === 'boolean' ? facts.online : null)}`,
    `Onboarded: ${boolLabel(typeof facts.onboarded === 'boolean' ? facts.onboarded : null)}`,
    `Wizard completed: ${boolLabel(typeof facts.wizardCompleted === 'boolean' ? facts.wizardCompleted : null)}`,
    `Pending plugins: ${pending.length ? pending.join(', ') : 'none'}`,
  ]
  if (typeof facts.wsConnected === 'boolean') lines.push(`WS connected: ${facts.wsConnected ? 'yes' : 'no'}`)
  if (services.length) {
    lines.push('Services:')
    for (const s of services) lines.push(`- ${s}`)
  }
  return lines.join('\n')
}

/**
 * Copia texto al portapapeles: navigator.clipboard primero; si no está
 * disponible o falla, fallback con textarea temporal seleccionada
 * (execCommand). Devuelve éxito/fallo para el feedback en UI (fallback
 * visible con el texto ya relleno lo gestiona quien llama si devuelve false).
 */
export async function copyTextWithFallback(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch { /* sigue al fallback */ }
  try {
    if (typeof document === 'undefined') return false
    const ta = document.createElement('textarea')
    ta.value = text
    ta.readOnly = true
    ta.style.position = 'fixed'
    ta.style.left = '-9999px'
    ta.style.top = '0'
    document.body.appendChild(ta)
    ta.focus()
    ta.select()
    let ok = false
    const exec = (document as any).execCommand
    if (typeof exec === 'function') ok = !!exec.call(document, 'copy')
    ta.remove()
    return ok
  } catch {
    return false
  }
}
