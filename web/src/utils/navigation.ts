/**
 * navigation — preferencias de la barra de navegación en uso (B1, item 255).
 *
 * Modelo traducido de la evidencia de DashHub (informe
 * dashhub-bar-wizard-study.md §1.2), con enums cerrados tomados de su código:
 * - `bar`: BARS en apps/ui/src/core/theme.ts:8 — show (siempre visible),
 *   swipe (detrás del borde), button (detrás de una pestaña).
 * - `side`/`dotsAt`: SIDES en theme.ts:5 — left/right/top/bottom.
 * - `nav`: full/slim (theme.ts:11; la fina fuerza 48px y dots por defecto).
 * - `dots`: boolean — puntos de página actual.
 * - `swipe`: eje de paso de página, x (lateral) o y (vertical).
 * - `size`: grosor de la tira en px. DashHub solo lo ofrece por pantalla con
 *   los valores [48, 60, 76, 96] (editor/screens/ScreenDialog.tsx:21); aquí se
 *   reutilizan tal cual como enum cerrado de nuestro rail.
 *
 * Niveles (simplificación deliberada frente a DashHub, que tiene
 * pantalla > perfil > tema > look): **local de pantalla > global sincronizado
 * > defaults**. Sin nivel por-perfil ni por-look (decisión cerrada del plan).
 * La resolución es campo a campo: cada campo definido en un nivel gana sobre
 * el inferior, igual que `navOf()` en DashHub (core/profiles.ts:172-178).
 * Defaults documentados: escritorio `bar:show`, mano `bar:swipe` (el llamador
 * pasa `handheld` desde su detección de puntero), `side:left`, `nav:full`,
 * `swipe:x`, `dots` derivado (true si slim o bar!=show) y `size` derivado
 * (48 si slim, 60 si no) salvo tamaño explícito.
 */

export const NAV_BARS = ['show', 'swipe', 'button'] as const
export type NavBarMode = (typeof NAV_BARS)[number]

export const NAV_SIDES = ['left', 'right', 'top', 'bottom'] as const
export type NavSide = (typeof NAV_SIDES)[number]

export const NAV_STYLES = ['full', 'slim'] as const
export type NavStyle = (typeof NAV_STYLES)[number]

export const NAV_SWIPE_AXES = ['x', 'y'] as const
export type NavSwipeAxis = (typeof NAV_SWIPE_AXES)[number]

/** Tamaños de tira ofrecidos por el RailPicker de DashHub (ScreenDialog.tsx:21). */
export const NAV_SIZES = [48, 60, 76, 96] as const
export type NavSize = (typeof NAV_SIZES)[number]

/** Preferencias parciales tal como se guardan (global sincronizado o local). */
export interface NavPrefs {
  bar?: NavBarMode
  side?: NavSide
  nav?: NavStyle
  dots?: boolean
  dotsAt?: NavSide
  swipe?: NavSwipeAxis
  size?: NavSize
}

/** Resolución completa: todos los campos decididos. */
export interface ResolvedNav {
  bar: NavBarMode
  side: NavSide
  nav: NavStyle
  slim: boolean
  dots: boolean
  /** Borde de los dots separados; undefined = el que derive `dotsSideOf`. */
  dotsAt?: NavSide
  swipe: NavSwipeAxis
  size: number
}

const includes = <T extends readonly string[]>(list: T, v: unknown): v is T[number] =>
  typeof v === 'string' && (list as readonly string[]).includes(v)

/**
 * Sanea valores arbitrarios (storage corrupto, snapshot remoto viejo) a una
 * NavPrefs parcial válida campo a campo. Nunca lanza: lo inválido se descarta
 * (la resolución aplicará defaults), no se inventa un valor sustituto.
 */
export function sanitizeNavPrefs(raw: unknown): NavPrefs {
  if (!raw || typeof raw !== 'object') return {}
  const o = raw as Record<string, unknown>
  const out: NavPrefs = {}
  if (includes(NAV_BARS, o.bar)) out.bar = o.bar
  if (includes(NAV_SIDES, o.side)) out.side = o.side
  if (includes(NAV_STYLES, o.nav)) out.nav = o.nav
  if (typeof o.dots === 'boolean') out.dots = o.dots
  if (includes(NAV_SIDES, o.dotsAt)) out.dotsAt = o.dotsAt
  if (includes(NAV_SWIPE_AXES, o.swipe)) out.swipe = o.swipe
  const size = typeof o.size === 'number' ? o.size : NaN
  if ((NAV_SIZES as readonly number[]).includes(size)) out.size = size as NavSize
  return out
}

export interface ResolveNavOptions {
  /** Pantalla de mano/puntero grueso: sin preferencia de `bar`, oculta (swipe). */
  handheld?: boolean
}

/**
 * Resuelve las preferencias efectivas: local > global > defaults, campo a
 * campo (mismo criterio que `navOf` de DashHub).
 */
export function resolveNav(
  global: NavPrefs | null | undefined,
  local: NavPrefs | null | undefined,
  opts: ResolveNavOptions = {},
): ResolvedNav {
  const pick = <K extends keyof NavPrefs>(key: K): NavPrefs[K] =>
    (local?.[key] !== undefined ? local[key] : global?.[key]) as NavPrefs[K]
  const bar: NavBarMode = pick('bar') ?? (opts.handheld ? 'swipe' : 'show')
  const nav: NavStyle = pick('nav') ?? 'full'
  const slim = nav === 'slim'
  const dots: boolean = pick('dots') ?? (slim || bar !== 'show')
  const size: number = pick('size') ?? (slim ? 48 : 60)
  return {
    bar,
    side: pick('side') ?? 'left',
    nav,
    slim,
    dots,
    dotsAt: pick('dotsAt'),
    swipe: pick('swipe') ?? 'x',
    size,
  }
}

/**
 * Borde donde se sientan los dots: el explícito si lo hay; si no, el de la
 * barra, salvo que el swipe pida el otro eje (espejo de `dotsSide` en
 * DashHub, core/profiles.ts:181-186).
 */
export function dotsSideOf(resolved: Pick<ResolvedNav, 'bar' | 'dotsAt' | 'swipe' | 'side'>): NavSide {
  if (resolved.dotsAt) return resolved.dotsAt
  const along: NavSwipeAxis = resolved.side === 'left' || resolved.side === 'right' ? 'y' : 'x'
  if (resolved.bar === 'show' || !resolved.swipe || resolved.swipe === along) return resolved.side
  return resolved.swipe === 'x' ? 'bottom' : 'right'
}

/** Umbral de swipe entre páginas (px), alineado con DashHub (Deck.tsx:417,709). */
export const SWIPE_THRESHOLD_PX = 60

/**
 * Delta de página para un gesto: +1 siguiente, -1 anterior, 0 sin cambio.
 * Exige desplazamiento dominante en el eje configurado (≥ umbral y más de
 * 1.5× el desplazamiento cruzado), como `swipeFrom`/`goToPage` de DashHub.
 */
export function pageDeltaForSwipe(dx: number, dy: number, axis: NavSwipeAxis): -1 | 0 | 1 {
  const along = axis === 'y' ? dy : dx
  const across = axis === 'y' ? dx : dy
  if (!Number.isFinite(along) || !Number.isFinite(across)) return 0
  if (Math.abs(along) < SWIPE_THRESHOLD_PX || Math.abs(along) <= Math.abs(across) * 1.5) return 0
  return along < 0 ? 1 : -1
}

/**
 * ¿Debe un gesto de swipe ignorarse por haber empezado sobre un control que
 * necesita el arrastre? Espejo simplificado de `keepsSwipe` (DashHub
 * Deck.tsx:398-410): sliders/roles slider, contenedores con scroll propio en
 * el eje del gesto y elementos `[data-noswipe]` (con valor `x`/`y` solo
 * bloquean su eje). Sin DOM (tests SSR) devuelve false.
 */
export function isSwipeBlockedTarget(el: Element | null, axis: NavSwipeAxis): boolean {
  try {
    let node: Element | null = el
    while (node) {
      if (node.matches?.('input[type="range"], [role="slider"], textarea, select')) return true
      const ds = (node as HTMLElement).dataset?.noswipe
      if (ds !== undefined && ds !== axis) return true
      const cs = typeof getComputedStyle === 'function' ? getComputedStyle(node) : null
      if (cs) {
        const overflow = axis === 'y' ? cs.overflowY : cs.overflowX
        const scrollable = axis === 'y'
          ? node.scrollHeight > node.clientHeight + 1
          : node.scrollWidth > node.clientWidth + 1
        if (scrollable && /auto|scroll/.test(overflow)) return true
      }
      node = node.parentElement
    }
  } catch { /* sin DOM utilizable: no bloquear */ }
  return false
}
