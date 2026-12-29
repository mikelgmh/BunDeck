import type { DeckWidgetKind } from '../composables/useDeckLayouts'

/**
 * Resolución del tamaño de una acción en modo libre (drawer, Fase 1).
 *
 * Fuente única para el Peek de la biblioteca y para la creación de teclas
 * libres al soltar/pulsar (BunDeckApp.createFreeKey). Prioridad:
 *  (a) metadato explícito `size: {w,h}` en la acción del manifiesto
 *      (campo aditivo validado en daemon/src/plugin-system/validator.ts);
 *  (b) tamaño por defecto del tipo de widget libre existente
 *      (espejo de useDeckLayouts.addWidget: slider 2×1, resto 1×1);
 *  (c) 1×1.
 *
 * En rejilla classic no aplica: la tecla es siempre un slot 1×1
 * (`announcedActionSize` lo garantiza para el Peek).
 */
export interface ActionSize {
  w: number
  h: number
}

export const ACTION_SIZE_MAX = 24

/** Defaults por tipo de widget libre: espejo de addWidget en useDeckLayouts. */
export const FREE_KIND_DEFAULT_SIZES: Record<DeckWidgetKind, ActionSize> = {
  slider: { w: 2, h: 1 },
  action: { w: 1, h: 1 },
  clock: { w: 1, h: 1 },
  timer: { w: 1, h: 1 },
}

const clampDim = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n)) return null
  const r = Math.round(n)
  return r < 1 ? null : Math.min(ACTION_SIZE_MAX, r)
}

/** Tamaño explícito válido de un adata (`size`), o null si no declara uno usable. */
export function explicitActionSize(adata: any): ActionSize | null {
  const s = adata?.size
  if (!s || typeof s !== 'object') return null
  const w = clampDim((s as any).w)
  const h = clampDim((s as any).h)
  return w !== null && h !== null ? { w, h } : null
}

/**
 * Tipo de widget libre que la preview debe renderizar para esta acción.
 * Solo se deriva de un kind declarado (`kind`/`widgetKind` en el adata);
 * las acciones de plugin sin kind son botones `action` (como hoy).
 */
export function actionPreviewKind(adata: any): DeckWidgetKind {
  const k = adata?.widgetKind ?? adata?.kind
  return k === 'slider' || k === 'clock' || k === 'timer' ? k : 'action'
}

/** Tamaño libre resuelto (explícito > default del tipo > 1×1). Siempre finito. */
export function resolveActionSize(adata: any): ActionSize {
  return explicitActionSize(adata) ?? { ...FREE_KIND_DEFAULT_SIZES[actionPreviewKind(adata)] }
}

/** Tamaño que REALMENTE se colocará según el modo de la página destino.
 *  Classic: siempre 1×1 (un slot). Libre y celdas: el resuelto (en celdas
 *  la creación puede encogerlo si no cabe; ver planCellsWidget). */
export function announcedActionSize(
  adata: any,
  layoutMode: 'classic' | 'gridstack' | 'cells' | string | undefined,
): ActionSize {
  return layoutMode === 'gridstack' || layoutMode === 'cells' ? resolveActionSize(adata) : { w: 1, h: 1 }
}
