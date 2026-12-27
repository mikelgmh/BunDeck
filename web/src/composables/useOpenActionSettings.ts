import { isHostClient } from './useBunDeckUi'

/**
 * useOpenActionSettings - opens the right drawer (KeyInspector) with the
 * settings of a surface control's action.
 *
 * Mechanism (no event existed: created here):
 * - The widget fires `window.dispatchEvent(new CustomEvent(
 *   'bundeck:open-action-settings', { detail, cancelable: true }))`.
 * - `BunDeckApp` (local host, full view with drawer) listens:
 *   selects the key (`selectButton(position)`, same as a click on the
 *   key), ensures the right drawer is open (`bdSetPanels(..., true)`) and
 *   calls `preventDefault()` to mark itself as handled.
 * - Needed because `ControlSurface.vue` stops events in use
 *   mode: clicks inside the widget NEVER reach the key handler
 *   (`StageBoard` -> `button-click` -> `selectButton`). In editing events
 *   do bubble and select directly; the badge keeps using this
 *   event to also open the drawer with the action settings.
 *
 * Remotely (LAN/tunnel client, `!isHostClient()`, or use-only
 * `MobileDeck` view with no inspector): if the event was not handled the
 * bundeck web UI opens in a new tab to configure there. By default
 * `window.location.origin + '/'` is used (best-effort: on LAN it serves the app;
 * on tunnel it may not resolve); pass an explicit `remoteUrl` to pin it
 * (prepared hook, e.g. the connection QR URL).
 *
 * In kiosk there is no drawer: the event stays unhandled and nothing happens
 * (the NeedsConfig badge remains informational).
 */

export const OPEN_ACTION_SETTINGS_EVENT = 'bundeck:open-action-settings'

export interface OpenActionSettingsDetail {
  /** Action type (`pid.aid`), informational for the listener only. */
  actionType?: string
  /** Key position in the grid (the one StageBoard passes to ControlSurface). */
  position?: number | null
}

export type OpenActionSettingsResult = 'drawer' | 'remote' | 'unhandled'

export interface OpenActionSettingsOptions {
  actionType?: string
  position?: number | null
  /** Bundeck UI URL for the remote fallback. Default: origin + '/'. */
  remoteUrl?: string
}

/** Best-effort bundeck web UI URL (remote fallback). */
export function bundeckRootUrl(): string {
  try {
    if (typeof window !== 'undefined' && window.location?.origin) {
      return `${String(window.location.origin).replace(/\/$/, '')}/`
    }
  } catch {
    /* no window (SSR/tests) */
  }
  return '/'
}

export function useOpenActionSettings() {
  const openActionSettings = (opts: OpenActionSettingsOptions = {}): OpenActionSettingsResult => {
    const detail: OpenActionSettingsDetail = {
      actionType: opts.actionType,
      position: typeof opts.position === 'number' ? opts.position : null,
    }
    let handled = false
    try {
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        const event = new CustomEvent<OpenActionSettingsDetail>(OPEN_ACTION_SETTINGS_EVENT, {
          detail,
          cancelable: true,
        })
        // dispatchEvent returns false if some listener called preventDefault()
        // (= BunDeckApp handled the drawer).
        handled = window.dispatchEvent(event) === false
      }
    } catch {
      handled = false
    }
    if (handled) return 'drawer'
    // No local drawer and remote: open bundeck on the web to configure.
    try {
      if (!isHostClient() && typeof window !== 'undefined' && typeof window.open === 'function') {
        window.open(opts.remoteUrl ?? bundeckRootUrl(), '_blank', 'noopener')
        return 'remote'
      }
    } catch {
      /* best-effort */
    }
    return 'unhandled'
  }

  return { openActionSettings, bundeckRootUrl, OPEN_ACTION_SETTINGS_EVENT }
}
