/**
 * useOnboarding — guard de primera ejecución (Fase 0 paridad DashHub).
 *
 * Fuente de verdad: el servidor (`settings.onboarded`, sembrado a 'false'
 * en BD limpia por el daemon). Este módulo concentra las decisiones puras
 * y testables del guard; `BunDeckApp.vue` solo cablea fetch/persistencia.
 *
 * Migración legacy (obligatoria): instalaciones existentes ya vieron el
 * `WelcomeDialog` viejo, cuya marca real en código es
 * `localStorage['bundeck:welcome-seen']` (ver WelcomeDialog.vue; NO existe
 * ninguna clave `bundeck:onboarding-v1` en el repo — los informes la citaban
 * de memoria). Si esa marca está presente y el servidor aún dice
 * `onboarded=false`, el guard persiste `onboarded=true` UNA vez antes de
 * decidir: el usuario legacy nunca ve el wizard nuevo, en ningún navegador
 * que luego abra la misma instalación. La persistencia es best-effort: si
 * falla (daemon caído), esta sesión se trata igualmente como onboarded
 * (nunca se castiga a un legacy con el wizard) y la migración se reintenta
 * en el próximo arranque.
 *
 * Superficie: el wizard SOLO aparece en la superficie local de edición del
 * host (`isHostClient()` y sin kiosco ni túnel). Kiosco, móvil/túnel y
 * vistas remotas de solo uso nunca lo ven: en cuanto el host complete el
 * setup, el flag de servidor vale para todos.
 *
 * Fail-open ante clave ausente: el wizard exige un 'false' EXPLÍCITO del
 * servidor (la BD limpia lo trae del seed 0.1). Si la clave no existe
 * (daemon anterior al seed, respuesta sin valor) o el valor es desconocido,
 * se asume onboarded y se va al dashboard — igual que si la lectura falla:
 * nunca se atrapa a un usuario en el wizard por una respuesta ambigua.
 */

import { templateById } from '../automationTemplates'

/**
 * Materializa las plantillas de los packs elegidos para el payload de
 * finish (C4 opción b). Puro y testeable: `nameOf(templateId)` pone el
 * nombre localizado; ids desconocidos en el catálogo se omiten.
 * Con autosEnabled=false devuelve [] (el daemon tampoco crea nada).
 */
export function buildPackAutomationPayload(
  packs: OnboardingPack[],
  selectedPackIds: string[],
  autosEnabled: boolean,
  nameOf: (templateId: string) => string,
): PackAutomationPayloadEntry[] {
  if (!autosEnabled) return []
  const out: PackAutomationPayloadEntry[] = []
  for (const packId of selectedPackIds) {
    const pack = packs.find((p) => p.id === packId)
    for (const templateId of pack?.autos ?? []) {
      const tpl = templateById(templateId)
      if (!tpl) continue
      out.push({
        templateId: tpl.id,
        packId,
        kind: tpl.kind,
        name: nameOf(tpl.id),
        needs: [...(tpl.needs ?? [])],
        data: tpl.make(),
      })
    }
  }
  return out
}

/** Estilo elegido en el paso 1.2 (se aplica en finish, nunca al entrar). */
export type OnboardingStyleChoice = 'minimal' | 'complete'

/**
 * Elección del paso look-lite (W1, item 255): paleta + modo ya APLICADOS con
 * Continue del paso. En la sesión del wizard es campo OPCIONAL retrocompatible:
 * un estado guardado de 7 pasos sin `look` (anterior a W1) se entiende como
 * «sin elección» y restaura en su paso equivalente sin romperse.
 */
export interface OnboardingLookChoice {
  palette: 'auto' | 'grafito' | 'papel' | 'medianoche' | 'bosque' | 'arena' | 'custom'
  colorMode: 'auto' | 'dark' | 'light' | 'hours' | 'system'
  colorFrom: string
  colorTo: string
}

const LOOK_PALETTES = ['auto', 'grafito', 'papel', 'medianoche', 'bosque', 'arena', 'custom']
const LOOK_MODES = ['auto', 'dark', 'light', 'hours', 'system']
const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/

function sanitizeLookChoice(raw: unknown): OnboardingLookChoice | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  if (typeof o.palette !== 'string' || !LOOK_PALETTES.includes(o.palette)) return null
  if (typeof o.colorMode !== 'string' || !LOOK_MODES.includes(o.colorMode)) return null
  return {
    palette: o.palette as OnboardingLookChoice['palette'],
    colorMode: o.colorMode as OnboardingLookChoice['colorMode'],
    colorFrom: typeof o.colorFrom === 'string' && HHMM_RE.test(o.colorFrom) ? o.colorFrom : '08:00',
    colorTo: typeof o.colorTo === 'string' && HHMM_RE.test(o.colorTo) ? o.colorTo : '20:00',
  }
}

/** Toggle de plugin movido explícitamente en el paso apps (1.3). */
export interface PluginToggleChange {
  id: string
  enabled: boolean
}

/** Plugin tal como lo devuelve GET /api/v1/onboarding/detect (1.3). */
export interface OnboardingDetectPlugin {
  id: string
  name: string
  enabled: boolean
  inUse: boolean
  detected: boolean | null
  signal: 'process' | 'binary' | 'path' | 'unknown'
  signalAvailable: boolean
  /** W2: detectado pero ni en uso ni habilitado («Te puede servir»). Opcional: daemons viejos no lo traen. */
  suggested?: boolean
}

/** Botón tal como viaja en el catálogo de packs (GET /onboarding/packs). */
export interface OnboardingPackButton {
  position?: number
  x?: number
  y?: number
  w?: number
  h?: number
  kind?: string
  data: Record<string, any>
}

/** Página de un pack (spec inmutable; specId estable para idempotencia). */
export interface OnboardingPackPage {
  specId: string
  sourcePageId?: string
  name: string
  description: string
  cols: number
  rows: number
  layoutMode: 'classic' | 'gridstack'
  buttons: OnboardingPackButton[]
}

/** Pack opcional del catálogo (2.1): sin preselección, aditivo al aplicar. */
export interface OnboardingPack {
  id: string
  name: string
  description: string
  icon: string
  pages: OnboardingPackPage[]
  /** Fase C4: ids de plantillas de automatización que el pack adjunta. */
  autos?: string[]
}

/** Plantilla de automatización ya materializada para el apply (C4, opción b). */
export interface PackAutomationPayloadEntry {
  templateId: string
  packId: string
  kind: 'automation' | 'sequence'
  name: string
  needs: string[]
  data: Record<string, any>
}

/** Payload de salida `complete` del wizard (1.5): el padre aplica estilo y
 *  toggles en orden y persiste onboarded solo tras el resto sin error. */
export interface OnboardingCompletePayload {
  style: OnboardingStyleChoice
  pluginToggles: PluginToggleChange[]
  /** Packs elegidos (2A): ninguno preseleccionado; skip del paso = []. */
  packIds: string[]
  /** Páginas sueltas elegidas (2A): van al perfil default en finish. */
  pageSpecIds: string[]
  /** Fase C4: incluir automatizaciones de los packs (defecto ON). */
  autosEnabled?: boolean
  /** Plantillas resueltas de los packs elegidos (solo si autosEnabled). */
  packAutomations?: PackAutomationPayloadEntry[]
}

export const ONBOARDED_SETTING_KEY = 'onboarded'
export const ONBOARDING_V1_SETTING_KEY = 'onboarding.v1'
/** 2.0: solo el wizard nuevo lo pone a true al terminar/saltar. Con esto en
 *  true, el auto-show del WelcomeDialog legacy se suprime también en
 *  navegadores que nunca lo vieron (cross-browser). */
export const WIZARD_COMPLETED_SETTING_KEY = 'onboarding.wizardCompleted'
/** Valor sembrado/persistido de `onboarding.v1` (versión del payload). */
export const ONBOARDING_V1_VALUE = '1'

/** Marca legacy real del WelcomeDialog (única salida que marca visto). */
export const LEGACY_WELCOME_SEEN_KEY = 'bundeck:welcome-seen'

/** Estado de sesión del wizard para reanudar tras recarga (2.5). Clave
 *  propia versionada; contiene SOLO ids, elecciones y paso actual —JAMÁS
 *  valores de ajustes de plugins (secretos), rutas ni contenido de packs. */
export const WIZARD_STATE_STORAGE_KEY = 'bd-onboarding-wizard-state-v1'

export interface WizardSessionState {
  v: 1
  currentStepId: string
  reachedStepId: string
  style: OnboardingStyleChoice
  appToggles: Record<string, boolean>
  packIds: string[]
  pageSpecIds: string[]
  settingsVisited: boolean
  /** Elección look ya aplicada (W1); ausente en estados v1 anteriores a 8 pasos. */
  look?: OnboardingLookChoice | null
  /** Fase C4: switch de automatizaciones de pack; ausente en estados viejos = ON. */
  autosEnabled?: boolean
}

type SessionStorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function defaultSessionStorage(): SessionStorageLike | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null
  } catch {
    return null
  }
}

function sanitizeWizardState(raw: any): WizardSessionState | null {
  if (!raw || typeof raw !== 'object' || raw.v !== 1) return null
  const strArray = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  const toggles: Record<string, boolean> = {}
  if (raw.appToggles && typeof raw.appToggles === 'object') {
    for (const [k, v] of Object.entries(raw.appToggles)) {
      if (typeof v === 'boolean') toggles[k] = v
    }
  }
  return {
    v: 1,
    currentStepId: typeof raw.currentStepId === 'string' ? raw.currentStepId : '',
    reachedStepId: typeof raw.reachedStepId === 'string' ? raw.reachedStepId : '',
    style: raw.style === 'minimal' ? 'minimal' : 'complete',
    appToggles: toggles,
    packIds: strArray(raw.packIds),
    pageSpecIds: strArray(raw.pageSpecIds),
    settingsVisited: raw.settingsVisited === true,
    look: sanitizeLookChoice(raw.look),
    autosEnabled: raw.autosEnabled === false ? false : raw.autosEnabled === true ? true : undefined,
  }
}

/** Lee el estado persistido; corrupto/de otra versión/no disponible ⇒ null. */
export function loadWizardState(
  storage: SessionStorageLike | null | undefined = defaultSessionStorage(),
): WizardSessionState | null {
  try {
    if (!storage) return null
    const raw = storage.getItem(WIZARD_STATE_STORAGE_KEY)
    if (!raw) return null
    return sanitizeWizardState(JSON.parse(raw))
  } catch {
    return null
  }
}

/** Persiste el estado (best-effort: storage lleno/bloqueado no rompe nada). */
export function saveWizardState(
  state: WizardSessionState,
  storage: SessionStorageLike | null | undefined = defaultSessionStorage(),
): void {
  try {
    storage?.setItem(WIZARD_STATE_STORAGE_KEY, JSON.stringify(state))
  } catch { /* degradar a memoria */ }
}

/** Limpia el estado (finish/skip con éxito o guard sin wizard). */
export function clearWizardState(
  storage: SessionStorageLike | null | undefined = defaultSessionStorage(),
): void {
  try {
    storage?.removeItem(WIZARD_STATE_STORAGE_KEY)
  } catch { /* noop */ }
}

type StorageLike = { getItem(key: string): string | null }

/** ¿El valor crudo de settings cuenta como onboarded? Tolerante: el daemon
 *  normaliza a 'true'/'false', pero lecturas viejas pueden traer 1/'1'. */
export function parseOnboardedSetting(value: unknown): boolean {
  if (value === true || value === 1) return true
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase()
    return v === 'true' || v === '1'
  }
  return false
}

/** ¿El servidor dice EXPLÍCITAMENTE que no hay onboarding? Solo esto muestra
 *  el wizard (la BD limpia trae 'false' del seed). Clave ausente (null/
 *  undefined) o valor desconocido NO cuenta: fail-open al dashboard. */
export function isExplicitlyNotOnboarded(value: unknown): boolean {
  if (value === false || value === 0) return true
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase()
    return v === 'false' || v === '0'
  }
  return false
}

/** ¿Este navegador ya vio/completó el welcome legacy? Solo `welcome-seen`
 *  cuenta: `welcome-step` es progreso a mitad (recargar debía reabrirlo),
 *  no una finalización. Nunca lanza (storage bloqueado = sin legacy). */
export function hasLegacyWelcomeSeen(
  storage: StorageLike | null | undefined = defaultStorage(),
): boolean {
  try {
    if (!storage) return false
    return !!storage.getItem(LEGACY_WELCOME_SEEN_KEY)
  } catch {
    return false
  }
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    return null
  }
}

/** Superficie donde aplica el guard: host local, sin kiosco ni túnel. */
export function isOnboardingSurface(surface: {
  isHost: boolean
  kiosk: boolean
  tunnel: boolean
}): boolean {
  return !!surface.isHost && !surface.kiosk && !surface.tunnel
}

/** Decisión pura del guard (sin IO): wizard solo si no onboarded y la
 *  superficie es la local de edición del host. */
export function shouldShowOnboardingWizard(input: {
  onboarded: boolean
  surface: { isHost: boolean; kiosk: boolean; tunnel: boolean }
}): boolean {
  return !input.onboarded && isOnboardingSurface(input.surface)
}

export interface OnboardingDecision {
  showWizard: boolean
  onboarded: boolean
  /** true si esta sesión migró el flag legacy a servidor (o lo intentó). */
  migratedLegacy: boolean
}

/**
 * Resolución del guard en el arranque, con IO inyectado (testeable):
 * 1) lee `onboarded` del servidor,
 * 2) si falta y hay marca legacy en este navegador, lo persiste una vez
 *    (best-effort: fallo ⇒ se asume onboarded en esta sesión),
 * 3) decide mostrar el wizard solo en la superficie local del host.
 *
 * `fetchOnboarded` debe devolver el valor crudo de la setting (string o
 * boolean; null si la clave no existe). Solo un 'false' explícito abre el
 * wizard; clave ausente/desconocida es fail-open al dashboard (el seed de
 * BD limpia garantiza el 'false' explícito en instalaciones nuevas, y en
 * las existentes la migración legacy convierte el 'false' del seed upgrade
 * en 'true' antes de decidir).
 */
export async function decideOnboardingWizard(deps: {
  fetchOnboarded: () => Promise<unknown>
  persistOnboarded: () => Promise<void>
  hasLegacySeen: boolean
  surface: { isHost: boolean; kiosk: boolean; tunnel: boolean }
}): Promise<OnboardingDecision> {
  const raw = await deps.fetchOnboarded()
  // Fail-open: sin 'false' explícito se asume onboarded (ver cabecera).
  let onboarded = !isExplicitlyNotOnboarded(raw) || parseOnboardedSetting(raw)
  let migratedLegacy = false

  if (!onboarded && deps.hasLegacySeen) {
    migratedLegacy = true
    onboarded = true
    try {
      await deps.persistOnboarded()
    } catch {
      /* best-effort: esta sesión ya va como onboarded; se reintenta luego */
    }
  }

  return {
    showWizard: shouldShowOnboardingWizard({ onboarded, surface: deps.surface }),
    onboarded,
    migratedLegacy,
  }
}
