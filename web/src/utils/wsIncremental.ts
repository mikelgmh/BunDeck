/**
 * wsIncremental - applies broadcast payloads instead of refetching.
 *
 * Through the relay tunnel everything (bulk HTTP + events + signaling) travels over
 * a single ordered WS, so each full `GET /buttons` after pressing a
 * key or switching page adds to the tunnel queue (stutters). Broadcasts
 * ALREADY carry the object (`button.updated` includes the full `button`,
 * `page.updated` the page, `buttons.reordered` the list), so the UI
 * applies them locally and only refetches when the payload falls short.
 *
 * Pure functions (testable with no Vue/DOM) + tunnel pace constants:
 * - reload debounce: 200 ms local -> ~1 s in tunnel.
 * - dynamic interval: x4 in tunnel.
 */
import type { ButtonEntity, PageData } from '../types/streamdeck'

export const LOCAL_RELOAD_DEBOUNCE_MS = 200
export const TUNNEL_RELOAD_DEBOUNCE_MS = 1000
export const TUNNEL_DYNAMIC_INTERVAL_SCALE = 4

/** WS reload debounce per mode (tunnel ~1 s, local 200 ms). */
export function reloadDebounceMs(isTunnel: boolean): number {
  return isTunnel ? TUNNEL_RELOAD_DEBOUNCE_MS : LOCAL_RELOAD_DEBOUNCE_MS
}

/** Dynamic polling interval factor (x4 in tunnel). */
export function dynamicIntervalScale(isTunnel: boolean): number {
  return isTunnel ? TUNNEL_DYNAMIC_INTERVAL_SCALE : 1
}

/** Should this dynamic button poll now? (individual interval x scale). */
export function isDynamicDue(
  now: number,
  lastRun: number,
  baseIntervalMs: number,
  isTunnel: boolean,
): boolean {
  const interval = (baseIntervalMs > 0 ? baseIntervalMs : 1000) * dynamicIntervalScale(isTunnel)
  return now - lastRun >= interval
}

const pageOfButton = (button: any): string | null =>
  (typeof button?.page_id === 'string' && button.page_id) ||
  (typeof button?.pageId === 'string' && button.pageId) ||
  null

const pageOfPayload = (payload: any, button?: any): string | null =>
  (typeof payload?.pageId === 'string' && payload.pageId) ||
  (button ? pageOfButton(button) : null)

/**
 * Inserts or replaces a button by id (fresh copy, no input mutation).
 * Always "handles" the event if the button carries an id: the caller decides whether the
 * page matches before calling (see `applyButtonPayload`).
 */
export function upsertButton(list: ButtonEntity[], button: any): ButtonEntity[] {
  if (!button || typeof button.id !== 'string') return list
  const idx = list.findIndex((b) => b.id === button.id)
  if (idx === -1) return [...list, button as ButtonEntity]
  const next = list.slice()
  next[idx] = { ...list[idx], ...button, data: (button as any).data ?? list[idx].data } as ButtonEntity
  return next
}

/** Removes a button by id. Returns the list (new only if changed) and whether it was present. */
export function removeButton(
  list: ButtonEntity[],
  buttonId: string,
): { list: ButtonEntity[]; removed: boolean } {
  const idx = list.findIndex((b) => b.id === buttonId)
  if (idx === -1) return { list, removed: false }
  const next = list.slice()
  next.splice(idx, 1)
  return { list: next, removed: true }
}

export interface ApplyResult<T> {
  /** New state (the same array if nothing changed). */
  list: T
  /**
   * Was it handled WITHOUT refetch? true = the caller must NOT request
   * `GET /buttons` (the payload sufficed or it was another page's).
   */
  handled: boolean
}

/**
 * Applies `button.created` / `button.updated` with the event object.
 * - Another page -> handled (nothing to refetch: not our view).
 * - No `button` in the payload -> unhandled (reload fallback).
 */
export function applyButtonPayload(
  list: ButtonEntity[],
  currentPageId: string | null,
  payload: any,
): ApplyResult<ButtonEntity[]> {
  const button = payload?.button
  if (!button || typeof button.id !== 'string') return { list, handled: false }
  if (!currentPageId) return { list, handled: false }
  const target = pageOfPayload(payload, button)
  if (target && target !== currentPageId) return { list, handled: true }
  return { list: upsertButton(list, button), handled: true }
}

/** Applies `button.deleted` with the event id (no `GET /buttons`). */
export function applyButtonDeleted(
  list: ButtonEntity[],
  currentPageId: string | null,
  payload: any,
): ApplyResult<ButtonEntity[]> {
  const buttonId =
    (typeof payload?.buttonId === 'string' && payload.buttonId) ||
    (typeof payload?.button?.id === 'string' && payload.button.id) ||
    null
  if (!buttonId || !currentPageId) return { list, handled: false }
  const target = pageOfPayload(payload, payload?.button)
  if (target && target !== currentPageId) return { list, handled: true }
  const { list: next } = removeButton(list, buttonId)
  return { list: next, handled: true }
}

/**
 * Applies `buttons.reordered` merging by id: if the payload covers the whole
 * view it is adopted as-is (daemon order rules); if partial (only the
 * moved ones) it updates position/data of those with no touch to the rest.
 * An empty payload or with no useful ids never shrinks the grid: returned
 * unhandled to force the full reload (`GET /buttons`).
 */
export function applyButtonsReordered(
  list: ButtonEntity[],
  currentPageId: string | null,
  payload: any,
): ApplyResult<ButtonEntity[]> {
  const pageId = typeof payload?.pageId === 'string' ? payload.pageId : null
  if (!currentPageId || !pageId || pageId !== currentPageId) {
    // Another page (or no page): not our view, nothing to refetch.
    return { list, handled: pageId !== currentPageId }
  }
  if (!Array.isArray(payload?.buttons)) return { list, handled: false }
  const incoming = (payload.buttons as ButtonEntity[]).filter(
    (b) => b && typeof (b as any).id === 'string',
  )
  if (incoming.length === 0) return { list, handled: false }
  const current = Array.isArray(list) ? list : []
  const byId = new Map(incoming.map((b) => [(b as any).id as string, b]))
  const coversAll = current.every(
    (b) => b && typeof (b as any).id === 'string' && byId.has((b as any).id),
  )
  // Full page: total replacement (also picks up additions).
  if (coversAll) return { list: incoming.slice(), handled: true }
  // Partial: merge moved ones, keep the rest.
  const next = current.map((b) =>
    b && typeof (b as any).id === 'string' && byId.has((b as any).id)
      ? byId.get((b as any).id)!
      : b,
  )
  for (const b of incoming) {
    if (!next.some((x) => x && (x as any).id === (b as any).id)) next.push(b)
  }
  return { list: next, handled: true }
}

/** Inserts or replaces a page by id (`page.created/updated` events). */
export function upsertPage(list: PageData[], page: any): PageData[] {
  if (!page || typeof page.id !== 'string') return list
  const idx = list.findIndex((p) => p.id === page.id)
  if (idx === -1) return [...list, page as PageData]
  const next = list.slice()
  next[idx] = { ...list[idx], ...page } as PageData
  return next
}

/**
 * Applies `page.created` / `page.updated` with the event object.
 * No `page` in the payload -> unhandled (reload fallback).
 */
export function applyPagePayload(
  list: PageData[],
  payload: any,
): ApplyResult<PageData[]> {
  const page = payload?.page
  if (!page || typeof page.id !== 'string') {
    // Some emitters send only the id: if we already have it, marking handled suffices
    // (the rename travels in the next full `page.updated`
    // complete); otherwise, reload.
    const onlyId = typeof payload?.pageId === 'string' ? payload.pageId : null
    if (onlyId && list.some((p) => p.id === onlyId)) return { list, handled: true }
    return { list, handled: false }
  }
  return { list: upsertPage(list, page), handled: true }
}

/** Removes a page by id (`page.deleted`). */
export function applyPageDeleted(
  list: PageData[],
  pageId: string | null | undefined,
): { list: PageData[]; removed: boolean } {
  if (typeof pageId !== 'string' || !pageId) return { list, removed: false }
  const idx = list.findIndex((p) => p.id === pageId)
  if (idx === -1) return { list, removed: false }
  const next = list.slice()
  next.splice(idx, 1)
  return { list: next, removed: true }
}

export interface BatchItem {
  action: any
  context: Record<string, any>
}

/**
 * Execution/polling batch body (`POST /actions/execute-many`):
 * a single round-trip per button (press) or per page tick (polling)
 * instead of N serial/burst `POST /actions/execute` calls.
 */
export function buildExecuteManyBody(items: BatchItem[]): { items: BatchItem[] } {
  return { items: items.map(({ action, context }) => ({ action, context })) }
}

/** Is the error "endpoint not found" (old batch-less daemon)? -> serial fallback. */
export function isBatchUnsupported(error: unknown): boolean {
  const msg = String((error as any)?.message ?? error ?? '')
  return /404|endpoint not found|not found/i.test(msg)
}
