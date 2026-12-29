/**
 * whatsnew — registro de novedades por versión y selección (Fase 4, 4.2).
 *
 * La versión VIGENTE la dice el daemon (GET /api/v1/version, fuente única
 * root package.json vía utils/appVersion): este módulo nunca hardcodea la
 * versión actual en lógica, solo cataloga entradas por versión para que
 * funcionen tras futuros bumps de versión en el proceso de release.
 * Se muestran las entradas con version <= actual y > seenVersion; sin
 * seenVersion (null) se tratan como anteriores a todo. Si no hay entradas
 * aplicables no se abre diálogo vacío y seenVersion se iguala a la actual.
 */

export interface WhatsNewItem {
  icon?: string
  titleKey: string
  bodyKey: string
}

export interface WhatsNewEntry {
  version: string
  items: WhatsNewItem[]
}

/** Entrada para la versión actual al cerrar la Fase 4 (root package.json). */
export const WHATS_NEW_ENTRIES: WhatsNewEntry[] = [
  {
    version: '1.51.1',
    items: [
      { icon: 'Sparkles', titleKey: 'bd.whatsNewWizardTitle', bodyKey: 'bd.whatsNewWizardBody' },
      { icon: 'Radar', titleKey: 'bd.whatsNewDetectTitle', bodyKey: 'bd.whatsNewDetectBody' },
      { icon: 'Package', titleKey: 'bd.whatsNewPacksTitle', bodyKey: 'bd.whatsNewPacksBody' },
      { icon: 'SunMoon', titleKey: 'bd.whatsNewThemesTitle', bodyKey: 'bd.whatsNewThemesBody' },
      { icon: 'Play', titleKey: 'bd.whatsNewTourTitle', bodyKey: 'bd.whatsNewTourBody' },
    ],
  },
]

/** Compara versiones punteadas numéricas (1.51.1): -1/0/1. Sufijos tipo
 *  -beta se ignoran numéricamente tras el primer tramo no numérico. */
export function compareVersions(a: string, b: string): number {
  const pa = String(a).split(/[.+-]/).map((n) => Number.parseInt(n, 10))
  const pb = String(b).split(/[.+-]/).map((n) => Number.parseInt(n, 10))
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const na = Number.isFinite(pa[i]) ? pa[i] : 0
    const nb = Number.isFinite(pb[i]) ? pb[i] : 0
    if (na !== nb) return na < nb ? -1 : 1
  }
  return 0
}

/**
 * Entradas a mostrar: version <= current y (sin seen o version > seen),
 * en orden ascendente de versión. Sin versión actual válida ⇒ ninguna.
 */
export function selectWhatsNewEntries(
  currentVersion: string | null | undefined,
  seenVersion: string | null | undefined,
  entries: WhatsNewEntry[] = WHATS_NEW_ENTRIES,
): WhatsNewEntry[] {
  if (!currentVersion) return []
  return entries
    .filter((e) => compareVersions(e.version, currentVersion) <= 0)
    .filter((e) => !seenVersion || compareVersions(e.version, seenVersion) > 0)
    .slice()
    .sort((x, y) => compareVersions(x.version, y.version))
}
