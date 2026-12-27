import { ref, computed, nextTick } from 'vue'
import { getTunnelToken, tunnelApiBase, tunnelConfigUrl, tunnelWsUrl } from './useTunnel'
import {
  tunnelRetryDelayMs,
  classifyTunnelError,
  TUNNEL_RETRY_MAX,
} from '../utils/tunnelRetry'
import { rtcFetchIfConnected, getRtcSingleton } from './useRemoteRtc'
import {
  parseLanInviteFromUrl, stripLanInviteFromUrl, parseRelayFallbackFromUrl,
  getStoredLanSession, setStoredLanSession, clearStoredLanSession,
  isLanDeniedError, isLanApprovalPendingError, LAN_DENIED_CODE, LAN_PENDING_CODE,
} from '../utils/lanInvite'
import { ensurePressMirror, getActionsForKind, pressExtraCount, setActionsForKind } from './usePressActions'
import { resolvePageSize } from './useDevices'
import { CONTROL_COMPONENTS, findActionAdata } from './useActionPresentation'
import {
  applyButtonDeleted as applyButtonDeletedPayload,
  applyButtonPayload,
  applyButtonsReordered,
  applyPageDeleted as applyPageDeletedPayload,
  applyPagePayload,
  upsertPage,
  buildExecuteManyBody,
  isBatchUnsupported,
  isDynamicDue,
  reloadDebounceMs,
} from '../utils/wsIncremental'
import { getOrCreateDeviceId, deviceDefaultName, isNavigationForMe, isBroadcastNav } from '../utils/sessionRouting'
import { setVarPushSender } from './useVars'
import { createRemoteBusy } from './useRemoteBusy'
import type { ActionType, ButtonData, ProfileData, PageData, ButtonEntity } from '../types/streamdeck'

/** Default Lucide icon for newly created keys (PascalCase name,
 *  like those the inspector stores: 'Zap', 'Play'...). */
export const DEFAULT_KEY_ICON = 'Zap'

/**
 * Guarantees a visual icon when CREATING a key: if there is no icon, iconImage or
 * emoji, it sets the default. Creation only (not updates: an
 * explicit emptying with icon:'' must be kept).
 */
export function ensureDefaultIcon<T extends Record<string, any>>(data: T): T {
  const d: any = data && typeof data === 'object' ? { ...data } : {}
  const hasVisual =
    (typeof d.icon === 'string' && d.icon.trim().length > 0) ||
    (typeof d.iconImage === 'string' && d.iconImage.trim().length > 0) ||
    (typeof d.emoji === 'string' && d.emoji.trim().length > 0)
  if (!hasVisual) d.icon = DEFAULT_KEY_ICON
  return d as T
}

// Shared (frozen) fallback for empty keys: avoids rebuilding the
// literal object on each getButtonData call. Read-only.
const EMPTY_BUTTON_DATA = Object.freeze({
  label: '',
  textTop: '',
  textBottom: '',
  fontSize: 14,
  textRelief: false,
  icon: '',
  iconImage: '',
  emoji: '',
  backgroundColor: '',
  textColor: '#e8e9eb',
  showTitle: true,
  mode: 'seq',
  actions: [],
  rules: [],
  looks: []
})

export function useStreamDeck() {
  // Connection State
  const connectionStatus = ref('bg-error')
  const connectionText = ref('Desconectado')

  // Data State
  const profiles = ref<ProfileData[]>([])
  const selectedProfile = ref('')
  const currentProfile = ref<ProfileData | null>(null)
  const currentPage = ref<PageData | null>(null)
  const currentPages = ref<PageData[]>([])
  const currentButtons = ref<ButtonEntity[]>([])
  const plugins = ref<any[]>([])
  // Plugin manager (detail for install/enable/update)
  const pluginsDetailed = ref<any[]>([])
  const marketplace = ref<any[]>([])
  const marketplaceRegistry = ref<string | null>(null)
  const pluginsLoading = ref(false)
  // Available updates (manual check + WS `plugin.update-available`).
  // Each entry: { pluginId, current, latest, updateAvailable, compatible, origin, kind, reason }.
  const pluginUpdates = ref<any[]>([])
  const pluginUpdatesCheckedAt = ref<number | null>(null)
  const pluginUpdatesLoading = ref(false)
  // In-flight loadPlugins flight (dedupe between boot and dynamic polling).
  let pluginsInFlight: Promise<void> | null = null

  // Live install progress (emitted by the daemon over WS)
  const installProgress = ref<{ key: string; stage: string; message: string } | null>(null)
  let installProgressTimer: ReturnType<typeof setTimeout> | null = null
  const clearInstallProgress = () => {
    installProgress.value = null
    if (installProgressTimer) {
      clearTimeout(installProgressTimer)
      installProgressTimer = null
    }
  }

  // Grid State
  const gridCols = ref(5)
  const gridRows = ref(3)
  const selectedButton = ref<number | null>(null)
  const executingButtons = ref<number[]>([])
  // Remote occupation (cross-device button-lock): flows another device
  // runs on the current page (via WS flow.started/finished events).
  const remoteBusy = createRemoteBusy(() => currentPage.value?.id ?? null)

  // Dynamic button values for real-time updates (any plugin with dynamic actions)
  const dynamicButtonValues = ref(new Map<number, any>())

  // Centralized polling of dynamic buttons: a single timer walks
  // the dynamic buttons respecting their individual updateInterval, with
  // limited concurrency (avoids N setInterval calls and N-POST bursts).
  const DYNAMIC_TICK_MS = 500
  const DYNAMIC_MAX_IN_FLIGHT = 4
  let dynamicTimer: ReturnType<typeof setInterval> | null = null
  let dynamicInFlight = 0
  const dynamicLastRun = new Map<number, number>()
  const dynamicActionsInFlight = new Set<string>()

  // Button Config
  const buttonConfig = ref<ButtonData>({
    label: '',
    textTop: '',
    textBottom: '',
    fontSize: 14,
    textRelief: false,
    emoji: '',
    icon: '',
    iconImage: '',
    backgroundColor: '',
    textColor: '#e8e9eb',
    showTitle: true,
    mode: 'seq',
    actions: [],
    rules: [],
    looks: [],
    stateVar: ''
  })

  // Light counter of local draft edits (autosave): each
  // local mutation increments it and the UI observes the counter instead of
  // comparing JSON.stringify of the config on each keystroke. Programmatic
  // sets (selectButton/selectPage) do not touch it.
  const buttonConfigVersion = ref(0)
  const bumpConfigVersion = () => {
    buttonConfigVersion.value += 1
  }

  // Draft snapshot after the last selection/save. The draft is
  // NORMALIZED (all keys) while the DB may store `{}` or
  // partials: comparing against the DB row always gave "dirty" and the
  // selection change deleted intact empty keys (or rewrote for no
  // reason). The real dirty-check is against this snapshot.
  let savedConfigJson = ''
  const snapshotButtonConfig = () => {
    try {
      savedConfigJson = JSON.stringify(buttonConfig.value)
    } catch {
      savedConfigJson = ''
    }
  }
  const isButtonConfigDirty = (): boolean => {
    try {
      return JSON.stringify(buttonConfig.value) !== savedConfigJson
    } catch {
      return false
    }
  }

  // WebSocket
  let ws: WebSocket | null = null
  // Retry of the `hello`: if the message is lost in the tunnel bridge
  // (orphan ws-msg on the daemon before creating the virtual client), the
  // client would end up with no session and no presence until page reload.
  // Resent until `session.state` arrives (max 3 attempts).
  let helloTimer: ReturnType<typeof setTimeout> | null = null
  let helloAttempts = 0
  let helloAcked = false

  // Device's own session: independent profile/page view per
  // browser (the daemon persists and restores it on reconnect).
  const deviceId = ref(getOrCreateDeviceId())
  /** Name proposed by the owner on approval (remote UI session). */
  const tunnelDeviceName = ref<string | null>(null)
  const lastHelloName = ref('')
  const clientId = ref<string | null>(null)
  const sessionStartupProfileId = ref<string | null>(null)
  // Connected clients and their current view (GET /sessions).
  const sessions = ref<any[]>([])

  // LAN invitation (?invite= from the QR/link): bearer session for the
  // daemon when we are NOT localhost. `lanDenied` shows the
  // "Sin permiso" screen (the localhost host never sees it: exempt).
  const lanDenied = ref(false)
  const lanSession = ref<string | null>(getStoredLanSession())
  const lanRedeeming = ref(false)
  // Host approval for QR/link attempts: the invite code only creates a
  // PENDING request. While pending the guest sees a waiting screen
  // (data-cy="lan-approval-pending"); deny shows data-cy="lan-approval-denied".
  const lanApprovalPending = ref(false)
  const lanApprovalDenied = ref(false)
  const lanApprovalReqId = ref<string | null>(null)
  // Escape path to the relay (`?relayFallback=<urlCode>`): only SHOWS
  // (code + copy) when LAN redemption fails; never redirects on its own.
  const lanRelayFallback = ref<string | null>(null)

  // Relay tunnel (/t/<token>/...): if the relay answers invalid-token /
  // expired / daemon-offline, the session is worthless (restart, 24h expiry or
  // daemon down) and instead of an empty grid the
  // "Sesión no válida" card shows. Clears on the first OK API call.
  type TunnelSessionInvalid = 'invalid-token' | 'expired' | 'daemon-offline' | null
  const tunnelSessionInvalid = ref<'invalid-token' | 'expired' | 'daemon-offline' | null>(null)
  // Auto-retry only for daemon-offline (retryable): backoff poll
  // to /config through the tunnel and self-reload on 200. expired/invalid-token
  // are definitive (request a new QR) and do NOT retry.
  const tunnelRetryAttempts = ref(0)
  const tunnelRetrying = ref(false)
  let tunnelRetryTimer: ReturnType<typeof setTimeout> | null = null
  const stopTunnelRetry = () => {
    if (tunnelRetryTimer) {
      clearTimeout(tunnelRetryTimer)
      tunnelRetryTimer = null
    }
    tunnelRetrying.value = false
  }
  const tunnelRetryTick = async () => {
    tunnelRetryTimer = null
    const token = getTunnelToken()
    if (!token || tunnelSessionInvalid.value !== 'daemon-offline') {
      stopTunnelRetry()
      return
    }
    if (tunnelRetryAttempts.value >= TUNNEL_RETRY_MAX) {
      stopTunnelRetry()
      return
    }
    tunnelRetryAttempts.value += 1
    try {
      const res = await fetch(tunnelConfigUrl(token), {
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
        signal: AbortSignal.timeout(10000),
      })
      if (res.ok) {
        // The daemon came back (re-announced with ui-rebind): reload to the session.
        stopTunnelRetry()
        tunnelSessionInvalid.value = null
        try {
          window.location.reload()
        } catch {
          /* no window: tests */
        }
        return
      }
      // 401 expired/invalid-token = definitive: stop retrying and show
      // the "request a new QR" card instead of the retry spinner.
      if (res.status === 401) {
        let err = ''
        try {
          const j = (await res.json()) as any
          err = String(j?.error ?? '')
        } catch {
          /* non-JSON body */
        }
        if (classifyTunnelError(res.status, err) === 'qr-new') {
          tunnelSessionInvalid.value = (err === 'expired' ? 'expired' : 'invalid-token') as NonNullable<TunnelSessionInvalid>
          stopTunnelRetry()
          return
        }
      }
    } catch {
      // No network / timeout: keep retrying with backoff.
    }
    const delay = tunnelRetryDelayMs(tunnelRetryAttempts.value + 1)
    tunnelRetryTimer = setTimeout(() => void tunnelRetryTick(), delay)
  }
  const startTunnelRetry = () => {
    stopTunnelRetry()
    tunnelRetryAttempts.value = 0
    tunnelRetrying.value = true
    tunnelRetryTimer = setTimeout(() => void tunnelRetryTick(), tunnelRetryDelayMs(1))
  }
  const markTunnelGone = (detail: string, status: number): void => {
    if (!getTunnelToken()) return
    if (status !== 401 && status !== 502 && status !== 403) return
    const m = /invalid-token|daemon-offline|expired/.exec(detail)
    if (!m) return
    const next = m[0] as NonNullable<TunnelSessionInvalid>
    tunnelSessionInvalid.value = next
    // Only daemon-offline auto-retries; the rest ask for a new QR.
    if (next === 'daemon-offline') startTunnelRetry()
    else stopTunnelRetry()
  }

  // Flag to prevent infinite loops when receiving page change broadcasts
  const isRemotePageChange = ref(false)

  // Flag to prevent infinite loops when receiving profile change broadcasts
  const isRemoteProfileChange = ref(false)

  // Get dynamic base URLs based on current host - centralized ports (API 3001, WS 3003, Frontend 3002, Astro 4321)
  // In tunnel mode (/t/<token>/...) the phone is off-LAN: API and WS go
  // over the same origin under the tunnel prefix (see useTunnel).
  const config = ref({ wsPort: 3003, apiPort: 3001, frontendPort: 3002 });

  const loadConfig = async () => {
    try {
      const tunnelToken = getTunnelToken()
      // In dev mode, fetch the daemon directly (API 3001).
      // NOTE LAN: use the current hostname, NEVER literal 'localhost' -
      // from a tablet/phone 'localhost' is the device itself and the
      // fetch fails -> the app starts with no profiles/pages/actions.
      const hostname = typeof window !== 'undefined' ? window.location.hostname : 'localhost'
      const configUrl = tunnelToken
        ? tunnelConfigUrl(tunnelToken)
        : typeof window !== 'undefined' && window.location.port !== '3001'
          ? `${window.location.protocol}//${hostname}:3001/config`
          : '/config';
      const res = await fetch(configUrl);
      const data = await res.json();
      config.value = data;
      console.log('🔧 Loaded config:', config.value);
    } catch (e) {
      console.error('Failed to load config', e);
    }
  };

  const getApiBase = () => {
    if (typeof window !== 'undefined') {
      const tunnelToken = getTunnelToken()
      if (tunnelToken) return tunnelApiBase(tunnelToken)
      const protocol = window.location.protocol
      const hostname = window.location.hostname
      return `${protocol}//${hostname}:${config.value.apiPort}/api/v1`
    }
    return 'http://localhost:3001/api/v1'
  }

  const getWsUrl = () => {
    if (typeof window !== 'undefined') {
      const tunnelToken = getTunnelToken()
      if (tunnelToken) return tunnelWsUrl(tunnelToken)
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
      const hostname = window.location.hostname
      const base = `${protocol}//${hostname}:${config.value.wsPort}`
      // Guest LAN: upgrades need the invite too; the cookie travels on its
      // own, but the query covers cookie-less clients. Read through to the
      // persisted session (see apiRequest).
      const sess = lanSession.value ?? getStoredLanSession()
      if (sess) {
        lanSession.value = sess
        return `${base}?invite=${encodeURIComponent(sess)}`
      }
      return base
    }
    return 'ws://localhost:3003'
  }

  const getFrontendUrl = () => {
    if (typeof window !== 'undefined') {
      return window.location.origin
    }
    return 'http://localhost:4321'
  };

  const API_BASE = computed(() => getApiBase())
  const WS_URL = computed(() => getWsUrl())
  const FRONTEND_URL = computed(() => getFrontendUrl())

  // Storage keys
  const STORAGE_KEYS = {
    SELECTED_PROFILE: 'bundeck_selected_profile'
  }

  // Auto-save state
  const saveTimeout = ref<NodeJS.Timeout | null>(null)
  const isChangingButton = ref(false)
  const isSaving = ref(false)
  const isSwapping = ref(false)

  // The selected key is tracked by button ID, not just by position:
  // if the button moves (drag & drop) and is then edited, the edit must go
  // to the button being edited (its id), not to whatever occupied that position.
  const selectedButtonId = ref<string | null>(null)

  // Own WebSocket echoes: each mutation carries a mutationId that the
  // daemon resends in the broadcast. On receiving our own echo we
  // ignore it (optimistic local state is already current) instead of reloading
  // from the DB and "bouncing" the key back to its previous position.
  const pendingMutations = new Set<string>()
  const newMutationId = (): string =>
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`
  const trackMutation = (id: string): string => {
    pendingMutations.add(id)
    // TTL in case the echo never arrives (mid-disconnect): do not grow unbounded.
    setTimeout(() => pendingMutations.delete(id), 10000)
    return id
  }
  const isOwnEcho = (payload: any): boolean => {
    const mid = payload?.mutationId
    if (typeof mid === 'string' && pendingMutations.has(mid)) {
      pendingMutations.delete(mid)
      return true
    }
    return false
  }

  // Guard for in-flight swaps/reorders (a counter, no arbitrary timeout):
  // while swap persistence is queued, broadcasts are ignored
  // (late echoes also arrive, covered additionally by mutationId).
  let swapDepth = 0
  const enterSwap = () => {
    swapDepth += 1
    isSwapping.value = true
  }
  const exitSwap = () => {
    swapDepth = Math.max(0, swapDepth - 1)
    if (swapDepth === 0) isSwapping.value = false
  }

  // Buttons epoch (optimistic UI): each local mutation increments it.
  // loadButtons discards responses started before the last mutation:
  // an old GET resolving late can no longer "bounce" the grid to previous
  // spots. Everything stays asynchronous, nothing blocks.
  let buttonsEpoch = 0
  const bumpButtonsEpoch = () => {
    buttonsEpoch += 1
  }

  // WS reloads with debounce + coalescing: a burst of N consecutive broadcasts
  // (e.g. 5 button.updated) produces a single reload per kind.
  // The WS protocol does not change, only local work batches.
  // In tunnel mode everything shares a single ordered daemon<->relay WS: the
  // debounce rises to ~1 s so as not to add full GETs to the queue.
  const reloadDebounceMsForMode = () => reloadDebounceMs(!!getTunnelToken())
  const reloadPending = new Set<'buttons' | 'plugins' | 'profiles' | 'pages'>()
  let reloadTimer: ReturnType<typeof setTimeout> | null = null
  const flushReloads = () => {
    reloadTimer = null
    if (reloadPending.size === 0) return
    // During swaps the optimistic UI rules: discard (as before).
    if (isSwapping.value) {
      reloadPending.clear()
      return
    }
    const kinds = [...reloadPending]
    reloadPending.clear()
    // loadProfiles already reloads profile + pages + buttons + plugins: it absorbs
    // the remaining pending kinds in this window.
    if (kinds.includes('profiles')) {
      void loadProfiles()
      return
    }
    if (kinds.includes('plugins')) void loadPlugins()
    if (kinds.includes('pages')) void reloadPages()
    if (kinds.includes('buttons') && currentPage.value) void loadButtons()
  }
  const scheduleReload = (kind: 'buttons' | 'plugins' | 'profiles' | 'pages') => {
    if (isSwapping.value) return
    reloadPending.add(kind)
    if (reloadTimer) return
    reloadTimer = setTimeout(flushReloads, reloadDebounceMsForMode())
  }

  /**
   * Cancels a pending reload of a kind: when the event payload
   * was already applied locally, the scheduled GET is redundant (it was what caused
   * refetching after each press/page change via relay).
   */
  const cancelPendingReload = (kind: 'buttons' | 'plugins' | 'profiles' | 'pages') => {
    if (!reloadPending.has(kind)) return
    reloadPending.delete(kind)
    if (reloadPending.size === 0 && reloadTimer) {
      clearTimeout(reloadTimer)
      reloadTimer = null
    }
  }

  /**
   * Applies `button.created/updated` with the event object (no
   * `GET /buttons`). Returns true if handled.
   */
  const applyRemoteButton = (payload: any): boolean => {
    // During a swap the optimistic UI rules (as the debounce did).
    if (isSwapping.value || !currentPage.value) return false
    const { list, handled } = applyButtonPayload(
      currentButtons.value,
      currentPage.value.id,
      payload,
    )
    if (!handled) return false
    currentButtons.value = list
    bumpButtonsEpoch()
    cancelPendingReload('buttons')
    // Selection follows the button by ID after applying the remote one.
    if (selectedButtonId.value) {
      const sel = currentButtons.value.find((b) => b.id === selectedButtonId.value)
      selectedButton.value = sel ? sel.position : null
      if (!sel) selectedButtonId.value = null
    }
    return true
  }

  /** Applies `button.deleted` with the event id (no `GET /buttons`). */
  const applyRemoteButtonDeleted = (payload: any): boolean => {
    if (isSwapping.value || !currentPage.value) return false
    const { list, handled } = applyButtonDeletedPayload(
      currentButtons.value,
      currentPage.value.id,
      payload,
    )
    if (!handled) return false
    currentButtons.value = list
    bumpButtonsEpoch()
    cancelPendingReload('buttons')
    const deletedId =
      (typeof payload?.buttonId === 'string' && payload.buttonId) ||
      (typeof payload?.button?.id === 'string' && payload.button.id) ||
      null
    if (deletedId && selectedButtonId.value === deletedId) {
      selectedButtonId.value = null
      selectedButton.value = null
    }
    return true
  }

  /**
   * Applies `page.created/updated` with the event object (no full
   * `GET /pages`). Syncs the current page if it is that one.
   */
  const applyRemotePage = (payload: any): boolean => {
    if (isSwapping.value) return false
    const { list, handled } = applyPagePayload(currentPages.value, payload)
    if (!handled) return false
    currentPages.value = list
    const page = payload?.page
    if (page && currentPage.value && page.id === currentPage.value.id) {
      currentPage.value = currentPages.value.find((p) => p.id === page.id) ?? currentPage.value
      applyGridForPage(currentPage.value, parseProfileData(currentProfile.value?.data))
    }
    cancelPendingReload('pages')
    return true
  }

  /** Applies `page.deleted` with no refetch (unless it was the current one). */
  const applyRemotePageDeleted = (payload: any): boolean => {
    if (isSwapping.value) return false
    const pageId = typeof payload?.pageId === 'string' ? payload.pageId : null
    if (!pageId) return false
    const { list, removed } = applyPageDeletedPayload(currentPages.value, pageId)
    if (!removed) {
      // We did not have it: nothing to refetch either.
      cancelPendingReload('pages')
      return true
    }
    currentPages.value = list
    if (currentPage.value && currentPage.value.id === pageId) return false
    cancelPendingReload('pages')
    return true
  }

  // Computed properties
  const getButtonData = computed(() => (position: number) => {
    const button = getButton(position)
    // If this is the selected button, always use current config for real-time updates
    if (selectedButton.value === position) {
      // Check for dynamic values even for selected button (any plugin with dynamic actions)
      const dynamicValue = dynamicButtonValues.value.get(position)
      if (dynamicValue && hasDynamicAction(button)) {
        return {
          ...buttonConfig.value,
          dynamicValue: dynamicValue.value !== undefined && dynamicValue.unit ?
            `${dynamicValue.value}${dynamicValue.unit}` :
            (dynamicValue.description || 'N/A'),
        }
      }
      // No copy: the reactive object already updates the view; creating a spread
      // per call invalidated memoizations and re-rendered the grid.
      return buttonConfig.value
    }
    // Otherwise return saved data or shared empty fallback (no copies unless
    // a dynamic value must be merged in).
    const savedData = button?.data ?? EMPTY_BUTTON_DATA

    // Check for dynamic values (any plugin with dynamic actions)
    const dynamicValue = dynamicButtonValues.value.get(position)
    if (dynamicValue && hasDynamicAction(button)) {
      // For dynamic actions, show dynamic value instead of static label
      return {
        ...savedData,
        dynamicValue: dynamicValue.value !== undefined && dynamicValue.unit ?
          `${dynamicValue.value}${dynamicValue.unit}` :
          (dynamicValue.description || 'N/A'),
        // Keep other properties from saved data
      }
    } return savedData
  })

  const getButtonStyle = computed(() => (position: number) => {
    const data = getButtonData.value(position)
    if (!data) return {}

    return {
      backgroundColor: data.backgroundColor ?? '',
      color: data.textColor || '#e8e9eb'
    }
  })

  // Utility functions
  const saveSelectedProfile = (profileId: string) => {
    localStorage.setItem(STORAGE_KEYS.SELECTED_PROFILE, profileId)
  }

  const getSelectedProfile = (): string | null => {
    return localStorage.getItem(STORAGE_KEYS.SELECTED_PROFILE)
  }

  const apiRequest = async (endpoint: string, options: RequestInit = {}) => {
    // Safety timeout: no fetch may hang forever
    // (it would leave the UI blocked in loading states). 30 s is generous.
    const { signal: callerSignal, ...rest } = options
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...((rest.headers as Record<string, string>) ?? {}),
    }
    // Guest LAN: the browser already sends the `ld_lan` cookie, but the
    // header covers clients without cookies and avoids depending on them.
    // Read through to the persisted session: each useStreamDeck() call owns
    // its refs, so the instance that redeemed (?invite= at boot) is usually
    // not the one firing this request. Cross-port fetches never carry the
    // cookie (no credentials:include by design), so without this fallback the
    // guest first load is a patchwork of 401s until a reload rehydrates
    // every instance from storage.
    if (!getTunnelToken() && !headers['Authorization']) {
      const sess = lanSession.value ?? getStoredLanSession()
      if (sess) {
        lanSession.value = sess
        headers['Authorization'] = `Bearer ${sess}`
      }
    }
    // WebRTC P2P first when in tunnel and the DataChannel is ready:
    // avoids the relay rate-limit and lowers latency. Fetch fallback otherwise.
    if (getTunnelToken()) {
      try {
        const rtcRes = await rtcFetchIfConnected(endpoint, { ...rest, headers })
        if (rtcRes) {
          if (!rtcRes.ok) {
            let detail = ''
            try {
              const txt = await rtcRes.text()
              try {
                const j = JSON.parse(txt)
                detail = String((j as any)?.error ?? (j as any)?.code ?? txt)
              } catch { detail = txt }
            } catch {}
            throw new Error(detail || `API Error: ${rtcRes.status}`)
          }
          return rtcRes.json()
        }
      } catch (e) {
        // If the error came from rtcFetchIfConnected with a Response, already thrown above.
        // If it is a transport error, fall back to the classic fetch.
        if (e instanceof Error && e.message.startsWith('API Error:')) throw e
      }
    }
    const response = await fetch(`${API_BASE.value}${endpoint}`, {
      ...rest,
      headers,
      // Through the tunnel (internet) heavy responses (plugins/actions,
      // profiles) exceed 30 s round-trip relay<->daemon: bigger budget.
      signal: callerSignal ?? AbortSignal.timeout(getTunnelToken() ? 60000 : 30000)
    })

    if (!response.ok) {
      let detail = ''
      try {
        const txt = await response.text()
        try {
          const j = JSON.parse(txt)
          detail = String((j as any)?.error ?? (j as any)?.code ?? txt)
          if ((j as any)?.code === LAN_DENIED_CODE && !getTunnelToken()) lanDenied.value = true
          if ((j as any)?.code === LAN_PENDING_CODE && !getTunnelToken()) lanApprovalPending.value = true
        } catch { detail = txt }
      } catch {}
      if ((response.status === 401 || response.status === 403) && isLanApprovalPendingError(detail, response.status) && !getTunnelToken()) {
        lanApprovalPending.value = true
      }
      if ((response.status === 401 || response.status === 403) && isLanDeniedError(detail, response.status) && !getTunnelToken()) {
        lanDenied.value = true
      }
      if (getTunnelToken()) markTunnelGone(detail, response.status)
      throw new Error(detail || `API Error: ${response.status}`)
    }
    if (getTunnelToken() && tunnelSessionInvalid.value) {
      tunnelSessionInvalid.value = null
      stopTunnelRetry()
    }

    return response.json()
  }

  /**
   * Request host approval for `?invite=<code>` (QR/link) and poll until the
   * host approves or denies. The code never grants control by itself: the
   * daemon creates a PENDING host approval and the session arrives only via
   * the status poll after approval. Deny blocks control; direct access
   * without code or session still shows "no permission".
   * Returns true when a usable session exists (newly approved or previous).
   */
  const LAN_STATUS_KEY = 'bundeck_lan_pending_req'
  const getStoredLanPendingReq = (): string | null => {
    try {
      const v = window.localStorage.getItem(LAN_STATUS_KEY)?.trim()
      return v ? v : null
    } catch { return lanApprovalReqId.value }
  }
  const setStoredLanPendingReq = (reqId: string) => {
    lanApprovalReqId.value = reqId
    try { window.localStorage.setItem(LAN_STATUS_KEY, reqId) } catch { /* noop */ }
  }
  const clearStoredLanPendingReq = () => {
    lanApprovalReqId.value = null
    try { window.localStorage.removeItem(LAN_STATUS_KEY) } catch { /* noop */ }
  }
  const pollLanApproval = async (reqId: string): Promise<boolean> => {
    // Poll host decision: approved returns the session token, denied blocks.
    for (let attempt = 0; attempt < 40; attempt++) {
      try {
        const res = await fetch(`${API_BASE.value}/remote/lan-status?reqId=${encodeURIComponent(reqId)}`, {
          signal: AbortSignal.timeout(15000),
        })
        if (res.ok) {
          const data = await res.json().catch(() => ({}))
          if (String((data as any)?.status) === 'approved') {
            const token = String((data as any)?.sessionToken ?? '')
            if (token) {
              lanSession.value = token
              setStoredLanSession(token)
            }
            lanApprovalPending.value = false
            lanApprovalDenied.value = false
            lanDenied.value = false
            clearStoredLanPendingReq()
            return true
          }
          // Still pending: wait and retry.
        } else if (res.status === 403) {
          lanApprovalPending.value = false
          lanApprovalDenied.value = true
          lanDenied.value = false
          clearStoredLanPendingReq()
          return false
        } else if (res.status === 404) {
          // Unknown/expired request: stop polling, fall through to probe.
          break
        }
      } catch {
        /* transient: retry */
      }
      await new Promise((r) => setTimeout(r, 3000))
    }
    return false
  }
  const redeemLanInviteFromUrl = async (search?: string): Promise<boolean> => {
    if (getTunnelToken()) return true
    // Capture BEFORE cleaning the URL (the strip keeps relayFallback, but
    // the explicit read makes clear it never depends on redemption).
    lanRelayFallback.value = parseRelayFallbackFromUrl(search)
    const code = parseLanInviteFromUrl(search)
    if (code && !lanRedeeming.value) {
      lanRedeeming.value = true
      try {
        const res = await fetch(`${API_BASE.value}/remote/lan-redeem`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code }),
          signal: AbortSignal.timeout(30000),
        })
        if (res.ok) {
          const data = await res.json().catch(() => ({}))
          const reqId = String((data as any)?.reqId ?? '')
          const legacyToken = String((data as any)?.sessionToken ?? '')
          if (legacyToken) {
            // Back-compat with daemons that still mint on redeem.
            lanSession.value = legacyToken
            setStoredLanSession(legacyToken)
            lanDenied.value = false
            lanApprovalPending.value = false
          } else if (reqId) {
            setStoredLanPendingReq(reqId)
            lanApprovalPending.value = true
            lanApprovalDenied.value = false
            lanDenied.value = false
            // Strip the single-use code from the URL (the pending reqId
            // resumes the wait after reload).
            try {
              const clean = stripLanInviteFromUrl(window.location.href)
              if (clean !== window.location.href) window.history.replaceState(null, '', clean)
            } catch { /* noop */ }
            lanRedeeming.value = false
            await pollLanApproval(reqId)
            return !!lanSession.value
          } else {
            lanDenied.value = false
          }
        } else if (res.status === 401 || res.status === 403) {
          const txt = await res.text().catch(() => '')
          if (isLanApprovalPendingError(txt, res.status)) {
            lanApprovalPending.value = true
            lanDenied.value = false
          }
        }
      } catch {
        /* no new session: continue with the previous/cookie one if any */
      } finally {
        lanRedeeming.value = false
        try {
          const clean = stripLanInviteFromUrl(window.location.href)
          if (clean !== window.location.href) window.history.replaceState(null, '', clean)
        } catch {
          /* no history */
        }
      }
    }
    // Resume a pending approval after reload (reqId survives the strip).
    if (!lanSession.value && !code) {
      const pendingReq = (() => {
        try { return window.localStorage.getItem(LAN_STATUS_KEY)?.trim() || null } catch { return lanApprovalReqId.value }
      })()
      if (pendingReq && !lanRedeeming.value) {
        lanApprovalPending.value = true
        await pollLanApproval(pendingReq)
        if (lanSession.value) return true
        if (lanApprovalDenied.value) return false
      }
    }
    if (lanSession.value) return true
    // Light probe: do we get in (valid cookie / localhost)?
    try {
      await apiRequest('/profiles')
      lanDenied.value = false
      return true
    } catch (e) {
      if (isLanDeniedError(e)) {
        lanDenied.value = true
        clearStoredLanSession()
        lanSession.value = null
        return false
      }
      // Other error (daemon down): not a denial, do not show "Sin permiso".
      return true
    }
  }

  // WebSocket functions
  const clearHelloTimer = () => {
    if (helloTimer !== null) {
      clearTimeout(helloTimer)
      helloTimer = null
    }
  }
  // Web -> daemon push of variables (`variable.set`): local edits
  // (inspector grid, Settings) must reach the hardware and the daemon rules
  // . Registered once per instance (in prod there is a single one).
  const sendVarPush = (message: unknown) => {
    if (!ws || ws.readyState !== 1) throw new Error('WS sin conexión')
    ws.send(JSON.stringify(message))
  }
  setVarPushSender(sendVarPush)
  /**
   * Initial hydration from the daemon (GET /variables?scope=global):
   * on (re)connect, the daemon is the source of truth (types and values
   * the web does not know yet, e.g. discordMuted after pressing). Without this,
   * conditions only converge with the next WS event.
   */
  const hydrateVarsFromDaemon = async () => {
    try {
      const data = await apiRequest('/variables?scope=global')
      const list = Array.isArray((data as any)?.variables) ? (data as any).variables : []
      if (!list.length) return
      const { upsertRemoteVar } = await import('./useVars')
      for (const item of list) {
        const n = typeof item?.name === 'string' ? item.name : ''
        if (!n) continue
        upsertRemoteVar(n, item?.value, typeof item?.type === 'string' ? item.type : undefined)
      }
    } catch { /* old or down daemon: converge over WS */ }
  }
  const sendHello = () => {
    if (!ws || ws.readyState !== 1) return false
    // Own session: the daemon restores our view (reconnection) or
    // applies the assigned startup profile, and answers `session.state`.
    // LAN guest: the invitation travels in `hello` (or already in the query).
    // Visible name: the owner-proposed one on approval (tunnel) or the
    // model + browser ("iPad Safari") instead of the generic one.
    const helloName = tunnelDeviceName.value ?? deviceDefaultName()
    lastHelloName.value = helloName
    ws.send(JSON.stringify({
      type: 'hello',
      payload: {
        deviceId: deviceId.value,
        kind: 'browser',
        name: helloName,
        ...(lanSession.value ? { invite: lanSession.value } : {}),
        // Remote UI (tunnel): the token travels in the URL (/t/...). It is
        // resent to bind deviceId <-> session (revoke = hide).
        ...(getTunnelToken() ? { sessionToken: getTunnelToken() } : {}),
      }
    }))
    ws.send(JSON.stringify({
      type: 'subscribe',
      payload: { topics: ['profiles', 'buttons', 'actions', 'plugins', 'pages', 'devices', 'remote', 'settings', 'shortcuts', 'hotkey', 'logs', 'variables', 'input'] }
    }))
    return true
  }
  const scheduleHelloRetry = () => {
    clearHelloTimer()
    helloTimer = setTimeout(() => {
      helloTimer = null
      if (helloAcked || helloAttempts >= 3) return
      if (!ws || ws.readyState !== 1) return
      helloAttempts += 1
      console.warn(`🔁 Reintentando hello (${helloAttempts}/3): sin session.state aún`)
      if (sendHello()) scheduleHelloRetry()
    }, 4000)
  }
  // Owner-proposed name on approval (tunnel path only): the daemon
  // stores it in the session and this client adopts it as the visible name.
  // Requested on each (re)connection to converge even if the owner sets it
  // late; if it differs from the last hello sent, it is resent.
  const loadTunnelDeviceName = async () => {
    const token = getTunnelToken()
    if (!token) return
    try {
      const res = await fetch(
        `${tunnelApiBase(token)}/remote/ui-session/device-name?token=${encodeURIComponent(token)}`,
        { signal: AbortSignal.timeout(8000) }
      )
      if (!res.ok) return
      const data = await res.json().catch(() => null)
      const name = typeof data?.deviceName === 'string' && data.deviceName.trim() ? data.deviceName.trim().slice(0, 80) : null
      tunnelDeviceName.value = name
      if (name && ws && ws.readyState === 1 && name !== lastHelloName.value) sendHello()
    } catch { /* no proposed name: keep the local one */ }
  }
  const connectWebSocket = () => {
    try {
      clearHelloTimer()
      helloAcked = false
      helloAttempts = 0
      // In tunnel, the owner-proposed name arrives in parallel to the
      // hello (and corrects it with a second hello if needed).
      void loadTunnelDeviceName()
      ws = new WebSocket(WS_URL.value)

      ws.onopen = () => {
        connectionStatus.value = 'bg-success'
        connectionText.value = 'Conectado'

        console.log('🔌 WebSocket connected, identifying session...', { deviceId: deviceId.value })
        sendHello()
        scheduleHelloRetry()
      }

      ws.onclose = () => {
        clearHelloTimer()
        connectionStatus.value = 'bg-error'
        connectionText.value = 'Desconectado'
        setTimeout(connectWebSocket, 3000)
      }

      ws.onmessage = (event) => {
        try {
          const message = JSON.parse(event.data)
          handleWebSocketMessage(message)
        } catch (error) {
          console.error('Invalid WebSocket message:', error)
        }
      }

      // WebRTC P2P: events arriving over DataChannel are processed
      // with the same handler as the WS ones (fallback intact).
      try {
        if (getTunnelToken()) {
          const rtc = getRtcSingleton()
          rtc.onEvent((raw: string) => {
            try {
              handleWebSocketMessage(JSON.parse(raw))
            } catch {
              /* noop */
            }
          })
        }
      } catch {
        /* optional RTC: never break the classic WS */
      }
    } catch (error) {
      console.error('Failed to connect WebSocket:', error)
    }
  }

  // Action errors -> app toast (before they were silently discarded).
  // Broadcast via window event: the shell (BunDeckApp) shows them and
  // tests can spy on them with no toasts mounted.
  const notifyActionError = (message: string, extra?: Record<string, any>) => {
    if (typeof window === 'undefined') return
    window.dispatchEvent(new CustomEvent('bundeck:action-error', {
      detail: { message, ...(extra ?? {}) }
    }))
  }

  // Key per in-flight simple run (`actionId` -> position): the daemon finished
  // does not always carry context, so it is remembered from started.
  // -1 = started with unknown position (ignored on release).
  const actionPos = new Map<string, number>()
  const releasePosition = (pos: number | null) => {
    if (pos === null || pos === undefined || pos < 0) return
    const i = executingButtons.value.indexOf(pos)
    if (i > -1) executingButtons.value.splice(i, 1)
  }
  const finishActionPosition = (actionId: string | null, payload: any) => {
    if (actionId && actionPos.has(actionId)) {
      const remembered = actionPos.get(actionId) as number
      actionPos.delete(actionId)
      releasePosition(remembered)
      return
    }
    const ctx = (payload?.context ?? {}) as any
    const raw = Number.isInteger(ctx?.position) ? ctx.position
      : Number.isInteger(payload?.position) ? payload.position : null
    releasePosition(raw === null || raw === undefined ? null : Number(raw))
  }

  const handleWebSocketMessage = async (message: any) => {
    switch (message.type) {
      case 'error':
        // With no invitation the daemon denies with LAN_INVITE_REQUIRED.
        if (message?.payload?.code === LAN_DENIED_CODE && !getTunnelToken()) {
          // A pending guest keeps waiting; only direct access shows denied.
          if (!lanApprovalPending.value) lanDenied.value = true
        }
        if (message?.payload?.code === LAN_PENDING_CODE && !getTunnelToken()) {
          lanApprovalPending.value = true
          lanDenied.value = false
        }
        break
      case 'connected':
        console.log('🔗 WebSocket connected:', message.payload)
        if (message.payload?.clientId) clientId.value = message.payload.clientId
        // Reconnection: previous remote runs are history (their finished will no
        // longer arrive); clear the cross spinner.
        remoteBusy.reset()
        if (message.payload?.lanAuthRequired && !getTunnelToken()) {
          // The socket stays quarantined until a `hello` with invitation.
          console.warn('🔒 WS en cuarentena: falta invitación LAN (?invite= del QR)')
        }
        break
      case 'session.state':
        console.log('🪪 Session state:', message.payload)
        // The `hello` arrived (tunnel race overcome): no more retries.
        // Refresh devices: on (re)connect there may be new presence.
        helloAcked = true
        clearHelloTimer()
        // Source of truth for variables: hydrates types+values from the daemon
        // (e.g. discordMuted already true before opening the page).
        void hydrateVarsFromDaemon()
        // Appearance: on (re)connect, `settings.changed` broadcasts may have been lost
        // (e.g. the host changed the theme during the outage).
        // Re-reads the snapshot (forward-only if newer: no loops).
        try {
          const { refreshAppearanceFromServer } = await import('./useBunDeckUi')
          void refreshAppearanceFromServer()
        } catch {
          /* best-effort */
        }
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('bundeck:devices-changed'))
        }
        if (message.payload?.clientId) clientId.value = message.payload.clientId
        if (message.payload?.deviceId) deviceId.value = message.payload.deviceId
        // Fresh hello: clears the cross spinner (runs from the previous session).
        remoteBusy.reset()
        if (message.payload?.lanSessionToken && typeof message.payload.lanSessionToken === 'string') {
          lanSession.value = message.payload.lanSessionToken
          setStoredLanSession(message.payload.lanSessionToken)
        }
        if (message.payload?.lanAuthed) lanDenied.value = false
        if ('startupProfileId' in (message.payload ?? {})) {
          sessionStartupProfileId.value = message.payload.startupProfileId
        }
        break
      case 'subscribed':
        console.log('✅ WebSocket subscribed to topics:', message.payload)
        break
      case 'profile.updated':
      case 'profile.created':
      case 'profile.deleted':
        scheduleReload('profiles')
        break
      case 'page.updated':
      case 'page.created':
        // The event already carries the page: apply locally with no
        // `GET /pages` (via relay, each refetch adds to the tunnel queue).
        if (!applyRemotePage(message.payload)) scheduleReload('pages')
        break
      case 'page.deleted':
        // No refetch unless it was the current one (reloadPages relocates it).
        if (!applyRemotePageDeleted(message.payload)) scheduleReload('pages')
        break
      case 'button.created':
        if (isOwnEcho(message.payload)) break
        // The event already carries the button: apply locally with no
        // `GET /buttons` (pressing via relay must not refetch).
        if (currentPage.value && !applyRemoteButton(message.payload)) {
          scheduleReload('buttons')
        }
        break
      case 'button.updated':
        if (isOwnEcho(message.payload)) break
        if (currentPage.value && !applyRemoteButton(message.payload)) {
          scheduleReload('buttons')
        }
        break
      case 'buttons.reordered': {
        // Atomic reorder: if it is the echo of our own swap (pending mutationId)
        // it is ignored - optimistic local state is already current and
        // reloading here is what "bounced" the key to its old spot.
        // If it comes from another client, apply the event list (no GET).
        if (isOwnEcho(message.payload)) break
        const reorderedPageId = (message.payload as any)?.pageId
        if (currentPage.value && !isSwapping.value && reorderedPageId === currentPage.value.id) {
          const { list, handled } = applyButtonsReordered(
            currentButtons.value,
            currentPage.value.id,
            message.payload,
          )
          if (handled) {
            currentButtons.value = list
            bumpButtonsEpoch()
            cancelPendingReload('buttons')
            break
          }
          scheduleReload('buttons')
        }
        break
      }
      case 'button.deleted':
        if (isOwnEcho(message.payload)) break
        if (currentPage.value && !applyRemoteButtonDeleted(message.payload)) {
          scheduleReload('buttons')
        }
        break
      case 'page.navigate':
        // Targeted: applies only if meant for this device; legacy broadcasts
        // (no target) apply to everyone (compat).
        if (!isNavigationForMe(message.payload, deviceId.value, clientId.value)) {
          console.log('🧭 Page navigation ignored (for another device):', message.payload)
          break
        }
        console.log('🧭 Page navigation requested:', message.payload)
        console.log('📥 Received page.navigate, calling selectPage with isRemotePageChange = true')
        isRemotePageChange.value = true
        try {
          if (message.payload.pageId) {
            // The assignment may come from another profile or a just-created page
            // not yet in currentPages (page.created vs page.navigate race):
            // switch profile and reload before selecting.
            const wantProfile = typeof message.payload.profileId === 'string' ? message.payload.profileId : null
            if (wantProfile && wantProfile !== selectedProfile.value) {
              selectedProfile.value = wantProfile
              await loadProfile()
            }
            if (!currentPages.value.some((p) => p.id === message.payload.pageId)) {
              await reloadPages()
            }
            if (currentPages.value.some((p) => p.id === message.payload.pageId)) {
              await selectPage(message.payload.pageId)
            } else {
              console.warn('🧭 Page navigation: página desconocida tras recargar:', message.payload.pageId)
            }
            // Only legacy broadcasts (no target) touch the global
            // `current.*` the physical HW reads: a TARGETED navigation
            // (screen distribution) must never move the host. The
            // daemon already keeps that invariant on its side; here it is not
            // undone with a direct POST.
            if (isBroadcastNav(message.payload)) {
              try {
                await apiRequest('/settings', {
                  method: 'POST',
                  body: JSON.stringify({
                    key: 'current.page_id',
                    value: message.payload.pageId
                  })
                })
                console.log('✅ Remote page change saved to database settings:', message.payload.pageId)
              } catch (error) {
                console.error('❌ Failed to save remote page change to database settings:', error)
              }
            }
            // NOTE: the view is not pushed to the HW. The physical Stream Deck keeps its
            // own session/assignment; it only changes by action or via the
            // "devices" button. (selectPage does not repaint the HW either.)
          }
          console.log('✅ Page navigation completed')
        } catch (error) {
          console.error('❌ Error during page navigation:', error)
        } finally {
          isRemotePageChange.value = false
        }
        break
      case 'profile.navigate':
        if (!isNavigationForMe(message.payload, deviceId.value, clientId.value)) {
          console.log('👤 Profile navigation ignored (for another device):', message.payload)
          break
        }
        console.log('👤 Profile navigation requested:', message.payload)
        isRemoteProfileChange.value = true
        if (message.payload.profileId) {
          selectedProfile.value = message.payload.profileId
          await loadProfile()
          // The daemon attaches the profile's first page: open it if not
          // the current one (loadProfile may have picked the assigned/global one).
          try {
            const wantPage = typeof message.payload.pageId === 'string' ? message.payload.pageId : null
            if (wantPage && wantPage !== currentPage.value?.id && currentPages.value.some((p) => p.id === wantPage)) {
              await selectPage(wantPage)
            }
          } catch { /* best effort: the profile already loaded */ }
          // As in page.navigate: only the broadcast moves the global.
          if (isBroadcastNav(message.payload)) {
            try {
              await apiRequest('/settings', {
                method: 'POST',
                body: JSON.stringify({
                  key: 'current.profile_id',
                  value: message.payload.profileId
                })
              })
              console.log('✅ Remote profile change saved to database settings:', message.payload.profileId)
            } catch (error) {
              console.error('❌ Failed to save remote profile change to database settings:', error)
            }
          }
        }
        isRemoteProfileChange.value = false
        break
      case 'action.started': {
        // Marks the key as running (spinner + lock): the daemon emits
        // one started per leaf action with the press context. Without
        // this, "test" (/actions/execute) and remote presses gave no
        // feedback in the panel. Dedupe with executeButton's local push.
        const p = (message.payload ?? {}) as any
        const ctx = (p?.context ?? {}) as any
        const raw = Number.isInteger(ctx?.position) ? ctx.position
          : Number.isInteger(p?.position) ? p.position : null
        const aid = typeof p?.actionId === 'string' ? p.actionId : null
        if (raw !== null && raw !== undefined) {
          if (aid) actionPos.set(aid, Number(raw))
          if (!executingButtons.value.includes(Number(raw))) {
            executingButtons.value.push(Number(raw))
          }
        } else if (aid) {
          actionPos.set(aid, -1)
        }
        break
      }
      case 'action.finished': {
        // Releases the key marked at started (or by the local push).
        const p = (message.payload ?? {}) as any
        finishActionPosition(typeof p?.actionId === 'string' ? p.actionId : null, p)
        break
      }
      case 'flow.started':
      case 'flow.finished':
      case 'flow.error':
        // Cross spinner (button-lock): another device runs a flow
        // on the current page -> the key marks busy (and locked)
        // until the daemon emits finished/error.
        remoteBusy.onFlowEvent(message)
        break
      case 'action.error': {
        // Run error (daemon): visible toast (before it was discarded).
        const p = (message.payload ?? {}) as any
        const err = p?.error
        const msg = typeof err === 'string' && err
          ? err
          : (err && typeof err.message === 'string' ? err.message : JSON.stringify(err ?? p))
        const actionType = typeof p?.actionType === 'string' ? p.actionType : ''
        const actionName = actionType
          ? findActionAdata(plugins.value, actionType)?.name ?? actionType
          : ''
        const positionLabel = Number.isInteger(p?.position) ? `tecla ${Number(p.position) + 1}` : ''
        const origin = [actionName, positionLabel].filter(Boolean).join(' · ')
        const prefix = origin
          ? `Error al ejecutar la acción (${origin})`
          : 'Error al ejecutar la acción'
        notifyActionError(`${prefix}: ${msg}`, {
          actionId: p?.actionId ?? null,
          actionType: actionType || null,
          buttonId: p?.buttonId ?? null,
          pageId: p?.pageId ?? null,
          position: Number.isInteger(p?.position) ? Number(p.position) : null,
          error: err ?? null,
        })
        // The failure also releases the key (see started/finished).
        finishActionPosition(typeof p?.actionId === 'string' ? p.actionId : null, p)
        break
      }
      case 'log.created': {
        // Live activity for the Logs menu (DiagnosticsPane listens).
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('bundeck:log-created', { detail: message.payload }))
        }
        break
      }
      // Keypad/numpad input (see useKeypads.ts): re-emitted via window
      // for KeypadsPane (list, permissions), KeyLearnWizard (grab +
      // flash) and the "unassigned key" toast in BunDeckApp.
      // TODO(daemon): `input.key/input.devices/input.learn/input.perm` events.
      case 'input.key': {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('bundeck:input-key', { detail: message.payload }))
        }
        break
      }
      case 'input.devices': {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('bundeck:input-devices', { detail: message.payload }))
        }
        break
      }
      case 'input.learn': {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('bundeck:input-learn', { detail: message.payload }))
        }
        break
      }
      case 'input.perm': {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('bundeck:input-perm', { detail: message.payload }))
        }
        break
      }
      case 'notification.show': {
        // System message (notify.show / local.toast from hardware or
        // remote): the OS already warned; this also paints the in-app toast if the
        // panel is open. Same event decoupling as action-error.
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('bundeck:notification', { detail: message.payload }))
        }
        break
      }
      case 'variable.changed':
      case 'variable.deleted': {
        // Live daemon values (actions publish their state after
        // running): merged into the local store with no page reload.
        // The payload carries `type` (text|numeric|bool|color): without it, a bool
        // would arrive as text and `var == true` would never match.
        try {
          const { upsertRemoteVar, removeVar, daemonTypeToLocal } = await import('./useVars')
          const p = (message.payload ?? {}) as any
          const name = String(p?.name ?? '')
          if (message.type === 'variable.deleted') {
            if (name) removeVar(name)
          } else if (name) {
            const mapped = daemonTypeToLocal(p?.type)
            upsertRemoteVar(name, p?.value, mapped)
          }
        } catch {
          /* best-effort */
        }
        break
      }
      case 'update.completed':
        console.log('🔄 Update completed:', message.payload);
        // Emit custom event for update completion
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('update-completed', {
            detail: message.payload
          }));
        }
        break
      case 'plugin.install-progress':
        installProgress.value = {
          key: String(message.payload?.key ?? ''),
          stage: String(message.payload?.stage ?? ''),
          message: String(message.payload?.message ?? '')
        }
        // Clears the notice a few seconds after finishing (the error stays until dismissed)
        if (installProgressTimer) clearTimeout(installProgressTimer)
        if (['done'].includes(installProgress.value.stage)) {
          installProgressTimer = setTimeout(() => { installProgress.value = null }, 6000)
        }
        break
      case 'plugin.status': {
        // Safety net: if the daemon emits error/success with no
        // install-progress (e.g. failed enable), reflect it in the notice
        // so as not to hang on "Arrancando…".
        const pid = String(message.payload?.pluginId ?? '')
        const st = String(message.payload?.status ?? '')
        if (pid && installProgress.value && installProgress.value.key === pid && !['done', 'error'].includes(installProgress.value.stage)) {
          if (st === 'error' || st === 'elgato-stopped') {
            installProgress.value = {
              key: pid,
              stage: 'error',
              message: String(message.payload?.error ?? message.payload?.status ?? 'Error al arrancar')
            }
          } else if (st === 'active') {
            installProgress.value = { key: pid, stage: 'done', message: 'Plugin activo' }
            if (installProgressTimer) clearTimeout(installProgressTimer)
            installProgressTimer = setTimeout(() => { installProgress.value = null }, 6000)
          }
        }
        // With debounce like the rest of plugin events (a burst of
        // consecutive statuses produced N full reloads in series).
        scheduleReload('plugins')
        break
      }
      case 'plugin.installed':
      case 'plugin.uninstalled':
      case 'plugin.enabled':
      case 'plugin.settings':
        // Something changed in the plugins: reload lists and actions (debounced).
        scheduleReload('plugins')
        break
      case 'plugin.update-available':
        upsertPluginUpdate(message.payload)
        break
      case 'plugin.updates-checked': {
        const avail = Array.isArray(message.payload?.available) ? message.payload.available : null
        if (Array.isArray(avail)) {
          // The daemon only sends ids: keep the already-known detail.
          const known = new Map((pluginUpdates.value ?? []).map((u: any) => [u.pluginId, u]))
          pluginUpdates.value = avail.map((pid: string) => known.get(pid) ?? { pluginId: pid, updateAvailable: true }).filter(Boolean)
        }
        pluginUpdatesCheckedAt.value = typeof message.payload?.checkedAt === 'number' ? message.payload.checkedAt : Date.now()
        break
      }
      case 'device.created':
      case 'device.updated':
      case 'device.deleted':
      case 'device.online':
      case 'device.offline':
      case 'assignment.updated':
        // Devices/assignments: another client changed something -> reload
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('bundeck:devices-changed'))
        }
        break
      case 'page.blocked': {
        // The physical HW rejected an incompatible navigation: warn
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('bundeck:page-blocked', { detail: message.payload }))
        }
        break
      }
      case 'settings.changed': {
        // Shared appearance host <-> remotes (see useBunDeckUi):
        // another client changed the theme -> apply it live.
        try {
          if ((message.payload as any)?.key === 'ui.appearance') {
            const { applyRemoteAppearance } = await import('./useBunDeckUi')
            applyRemoteAppearance((message.payload as any)?.value)
          }
        } catch {
          /* best-effort */
        }
        break
      }
      case 'shortcut.triggered': {
        // Shortcut fired on the daemon (launcher global or another client):
        // server actions were already applied by the daemon; here they are only
        // forwarded to the local UI (panels/kiosk). The consumer (Settings)
        // ignores echoes with an already-seen executionId.
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('bundeck:shortcut', { detail: message.payload }))
        }
        break
      }
      case 'hotkey.capture-result': {
        // Result of the global capture (launcher hook): consumed by
        // SchemaForm if the session matches (otherwise it was another dialog's).
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('bundeck:hotkey-capture-result', { detail: message.payload }))
        }
        break
      }
    }
  }

  // Data loading functions
  const loadProfiles = async () => {
    // Load config first
    await loadConfig();

    // Actions do not depend on profile/page: loaded in the background
    // from the start (before they were the LAST serial cascade step). With internal
    // dedupe there is no double fetch even if another path asks at once.
    const pluginsPromise = loadPlugins().catch((e) => {
      console.error('Background plugins load failed:', e)
    })

    try {
      // Profiles and the saved profile are independent: in parallel.
      const [profilesRes, profileSettingRes] = await Promise.all([
        apiRequest('/profiles'),
        apiRequest('/settings?key=current.profile_id').catch((error) => {
          console.log('⚠️ Could not load profile from database settings:', error)
          return null
        }),
      ])
      profiles.value = profilesRes

      // Check if we have at least one profile
      if (profiles.value.length === 0) {
        console.error('No profiles found in database. Please run setup first.')
        return
      }

      // Ensure there's always a default profile
      const hasDefaultProfile = profiles.value.some(p => {
        let data = p.data
        if (typeof data === 'string') {
          try {
            data = JSON.parse(data)
          } catch {
            data = {}
          }
        }
        return data?.isDefault === true
      })

      if (!hasDefaultProfile && profiles.value.length > 0) {
        // Mark the first profile as default
        const firstProfile = profiles.value[0]
        let data = firstProfile.data
        if (typeof data === 'string') {
          try {
            data = JSON.parse(data)
          } catch {
            data = {}
          }
        }
        // Anti-corruption (118 MB incident): if after parsing it is still not
        // a plain object (e.g. double-encoded string), the spread
        // `{...data}` would create numeric keys and the payload would blow up.
        // In that case start from {} and preserve isDefault.
        if (!data || typeof data !== 'object' || Array.isArray(data)) data = {}
        const updatedData = { ...data, isDefault: true }

        await apiRequest(`/profiles/${firstProfile.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            name: firstProfile.name,
            data: updatedData
          })
        })

        // Update local data
        firstProfile.data = updatedData
        console.log('Marked first profile as default:', firstProfile.id)
      }

      // Try to restore saved profile first from database settings, then localStorage
      let savedProfileId = profileSettingRes?.value ?? null;
      if (savedProfileId) {
        console.log('📂 Loaded profile from database settings:', savedProfileId);

        // Handle the case where "null" was saved as a string
        if (savedProfileId === 'null' || savedProfileId === null || savedProfileId === '') {
          savedProfileId = null;
          console.log('⚠️ Invalid profile_id found in settings, ignoring...');
        }
      } else {
        console.log('⚠️ Could not load profile from database settings, trying localStorage...');
        savedProfileId = getSelectedProfile();
        console.log('📂 Loaded profile from localStorage:', savedProfileId);
      }

      if (savedProfileId && profiles.value.find(p => p.id === savedProfileId)) {
        selectedProfile.value = savedProfileId
      } else if (profiles.value.length > 0) {
        // Fallback to first profile if no saved profile or saved profile doesn't exist
        selectedProfile.value = profiles.value[0].id
        saveSelectedProfile(profiles.value[0].id)
      }

      // Load the selected profile
      if (selectedProfile.value) {
        await loadProfile()

        // NOTE: at boot the editor page is NOT pushed to the HW. The driver
        // restores its own session (device_sessions) on connect; the HW only
        // changes by action or via the "devices" button.
        console.log('🔌 Profile loaded (sin empujar vista al StreamDeck).')
      }
    } catch (error) {
      console.error('Failed to load profiles:', error)
    }

    // Actions are already in flight from the start; here we only await
    // their end (they did not block profile/page/buttons, already visible).
    await pluginsPromise
  }

  // Grid size is PER PAGE (`pages.grid_cols/grid_rows`; NULL =
  // inherits from the profile). The profile only provides the default. Centralizes the
  // rule in resolvePageSize (daemon mirror), same as StageBoard.
  const parseProfileData = (d: any): Record<string, any> => {
    let cur: any = d
    if (typeof cur === 'string') {
      try {
        cur = JSON.parse(cur)
      } catch {
        return {}
      }
    }
    return cur && typeof cur === 'object' && !Array.isArray(cur) ? cur : {}
  }
  const applyGridForPage = (page: any, profileData: any) => {
    const size = resolvePageSize(
      { grid_cols: page?.grid_cols ?? null, grid_rows: page?.grid_rows ?? null },
      profileData
    )
    gridCols.value = size.cols
    gridRows.value = size.rows
  }

  const loadProfile = async () => {
    if (!selectedProfile.value) {
      stopDynamicUpdates()
      currentProfile.value = null
      currentPage.value = null
      currentButtons.value = []
      selectedButton.value = null
      selectedButtonId.value = null
      return
    }

    // Save selected profile to localStorage
    saveSelectedProfile(selectedProfile.value)

    try {
      // Profile, page list, saved page and assignments are independent: in parallel.
      const [profile, pages, pageSettingRes, assignRes] = await Promise.all([
        apiRequest(`/profiles/${selectedProfile.value}`),
        apiRequest(`/pages?profileId=${selectedProfile.value}`),
        apiRequest('/settings?key=current.page_id').catch(() => null),
        apiRequest(`/profiles/${selectedProfile.value}/assignments`).catch(() => null),
      ])
      currentProfile.value = profile

      console.log('📂 Loaded profile:', currentProfile.value)
      console.log('📦 Profile data (raw):', currentProfile.value.data)

      // Parse data if it's a string
      let profileData = currentProfile.value.data
      if (typeof profileData === 'string') {
        try {
          profileData = JSON.parse(profileData)
          console.log('📦 Profile data (parsed):', profileData)
        } catch (e) {
          console.error('Failed to parse profile data:', e)
          profileData = {}
        }
      }

      // Restore grid size: the page rules (own grid_cols/grid_rows);
      // the profile is only the inherited default (NULL = inherit).
      if (profileData?.gridCols) {
        gridCols.value = profileData.gridCols
        console.log('📐 Restored gridCols from profile:', gridCols.value)
      } else {
        console.log('⚠️ No gridCols found in profile data, using default:', gridCols.value)
      }

      if (profileData?.gridRows) {
        gridRows.value = profileData.gridRows
        console.log('📐 Restored gridRows from profile:', gridRows.value)
      } else {
        console.log('⚠️ No gridRows found in profile data, using default:', gridRows.value)
      }

      currentPages.value = pages

      // Try to load saved page from database settings, fallback to first non-folder page
      let targetPage = null;
      {
        // The screen assigned to this device rules over the global one:
        // on open (kiosk included) each screen shows ITS page.
        const mine = (assignRes as any)?.assignments?.[deviceId.value];
        if (mine) {
          const ap = pages.find(p => p.id === mine);
          if (ap) {
            targetPage = ap;
            console.log('📄 Loaded assigned page for this device:', mine);
          }
        }
      }
      if (!targetPage) {
        const savedPageId = (pageSettingRes as any)?.value;

        // Handle the case where invalid values were saved
        if (savedPageId && savedPageId !== 'null' && savedPageId !== null && savedPageId !== '') {
          targetPage = pages.find(p => p.id === savedPageId && p.is_folder === 0);
          console.log('📄 Loaded saved page from database settings:', savedPageId, targetPage ? 'found' : 'not found');
        } else {
          console.log('⚠️ Invalid or missing page_id in settings');
        }
      }

      // If no saved page or saved page not found, use first non-folder page
      if (!targetPage) {
        targetPage = pages.find(p => p.is_folder === 0) || pages[0];
        console.log('📄 Using fallback page:', targetPage?.name);
      }

      if (targetPage) {
        currentPage.value = targetPage
        applyGridForPage(targetPage, profileData)
        await loadButtons()

        // Start dynamic updates for PC Vitals buttons
        await startDynamicUpdates()
      } else {
        // Create default page (own size in columns, not in data)
        currentPage.value = await apiRequest('/pages', {
          method: 'POST',
          body: JSON.stringify({
            profile_id: selectedProfile.value,
            name: 'Página Principal',
            order_idx: 0,
            is_folder: 0,
            grid_cols: gridCols.value,
            grid_rows: gridRows.value,
            data: {}
          })
        })
        currentPages.value = [currentPage.value]
        currentButtons.value = []
      }
    } catch (error) {
      console.error('Failed to load profile:', error)
    }
  }

  const loadPlugins = async () => {
    // Dedupe of concurrent loads: loadProfiles launches it in the background
    // and startDynamicUpdates asks for it if the index is still empty; without this there would be
    // two GET /plugins/actions + /plugins in flight at once.
    if (pluginsInFlight) {
      await pluginsInFlight
      return
    }
    pluginsInFlight = (async () => {
      try {
        pluginsLoading.value = true
        const pluginData = await apiRequest('/plugins/actions')
        plugins.value = pluginData
        console.log('🔌 Loaded plugins:', plugins.value)
        try {
          const mgr = await apiRequest('/plugins')
          pluginsDetailed.value = mgr.detailed ?? []
        } catch (e) {
          console.warn('Plugin manager detail unavailable:', e)
        }
      } catch (error) {
        console.error('Failed to load plugins:', error)
      } finally {
        pluginsLoading.value = false
      }
    })()
    try {
      await pluginsInFlight
    } finally {
      pluginsInFlight = null
    }
  }

  /** Enables/disables a plugin (the state governs loading on the daemon). */
  const setPluginEnabled = async (pluginId: string, enabled: boolean) => {
    await apiRequest(`/plugins/${encodeURIComponent(pluginId)}`, {
      method: 'PUT',
      body: JSON.stringify({ enabled })
    })
    await loadPlugins()
  }

  const removePlugin = async (pluginId: string) => {
    await apiRequest(`/plugins/${encodeURIComponent(pluginId)}`, { method: 'DELETE' })
    await loadPlugins()
  }

  const reloadPlugin = async (pluginId: string) => {
    await apiRequest(`/plugins/${encodeURIComponent(pluginId)}/reload`, { method: 'POST' })
    await loadPlugins()
  }

  const rollbackPlugin = async (pluginId: string) => {
    await apiRequest(`/plugins/${encodeURIComponent(pluginId)}/rollback`, { method: 'POST' })
    await loadPlugins()
  }

  const updatePlugin = async (pluginId: string, source: any = {}) => {
    await apiRequest(`/plugins/${encodeURIComponent(pluginId)}/update`, {
      method: 'POST',
      body: JSON.stringify(source)
    })
    // After updating, the badge no longer applies: remove from the local list.
    pluginUpdates.value = (pluginUpdates.value ?? []).filter((u: any) => u.pluginId !== pluginId)
    await loadPlugins()
  }

  /** Manual check against the daemon (git tags or manifest/registry JSON). */
  const checkPluginUpdates = async () => {
    if (pluginUpdatesLoading.value) return { checkedAt: pluginUpdatesCheckedAt.value, updates: pluginUpdates.value }
    pluginUpdatesLoading.value = true
    try {
      const res: any = await apiRequest('/plugins/updates/check')
      const list = Array.isArray(res?.updates) ? res.updates : []
      // Actionable badges only: with a greater version. Everything is kept for debug.
      pluginUpdates.value = list.filter((u: any) => u?.updateAvailable)
      pluginUpdatesCheckedAt.value = typeof res?.checkedAt === 'number' ? res.checkedAt : Date.now()
      return { checkedAt: pluginUpdatesCheckedAt.value, updates: pluginUpdates.value, total: res?.total ?? list.length }
    } catch (e) {
      console.error('Failed to check plugin updates:', e)
      throw e
    } finally {
      pluginUpdatesLoading.value = false
    }
  }

  const upsertPluginUpdate = (entry: any) => {
    const pid = String(entry?.pluginId ?? '')
    if (!pid) return
    const rest = (pluginUpdates.value ?? []).filter((u: any) => u.pluginId !== pid)
    if (entry?.updateAvailable) pluginUpdates.value = [...rest, entry]
    else pluginUpdates.value = rest
  }

  const uploadPluginFile = async (file: File, force = false) => {
    const form = new FormData()
    form.append('file', file)
    if (force) form.append('force', 'true')
    const res = await fetch(`${API_BASE.value}/plugins/upload`, { method: 'POST', body: form })
    if (!res.ok) {
      const txt = await res.text()
      throw new Error(txt || `Upload failed: ${res.status}`)
    }
    await loadPlugins()
    return res.json()
  }

  const installPluginFromUrl = async (url: string, opts: any = {}) => {
    const res = await apiRequest('/plugins/install', {
      method: 'POST',
      body: JSON.stringify({ url, ...opts })
    })
    await loadPlugins()
    return res
  }

  const loadMarketplace = async () => {
    try {
      const data = await apiRequest('/marketplace')
      marketplace.value = data.plugins ?? []
      marketplaceRegistry.value = data.registryUrl ?? null
    } catch (e) {
      console.error('Failed to load marketplace:', e)
      marketplace.value = []
    }
  }

  // ---- MCP server (the daemon IS the server): access tokens ----
  const mcpTokens = ref<any[]>([])
  const mcpScopes = ref<Array<{ id: string; group: string }>>([])
  const loadMcpTokens = async () => {
    try {
      const data = await apiRequest('/mcp/tokens')
      mcpTokens.value = data.tokens ?? []
    } catch (e) {
      console.error('Failed to load MCP tokens:', e)
      mcpTokens.value = []
    }
  }
  const loadMcpScopes = async () => {
    try {
      const data = await apiRequest('/mcp/scopes')
      mcpScopes.value = data.scopes ?? []
    } catch (e) {
      console.error('Failed to load MCP scopes:', e)
      mcpScopes.value = []
    }
  }
  /** Creates a token; returns { token, secret }. The secret only shows once. */
  const createMcpToken = async (name: string, scopes?: string[]) => {
    const data = await apiRequest('/mcp/tokens', {
      method: 'POST',
      body: JSON.stringify({ name, ...(scopes !== undefined ? { scopes } : {}) })
    })
    await loadMcpTokens()
    return data as { token: any; secret: string }
  }
  /** Edits a token's name and/or scopes. */
  const updateMcpToken = async (id: string, patch: { name?: string; scopes?: string[] }) => {
    const data = await apiRequest(`/mcp/tokens/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(patch)
    })
    await loadMcpTokens()
    return data
  }
  const revokeMcpToken = async (id: string) => {
    await apiRequest(`/mcp/tokens/${encodeURIComponent(id)}`, { method: 'DELETE' })
    await loadMcpTokens()
  }

  const loadButtons = async (opts?: { force?: boolean }) => {
    if (!currentPage.value) {
      console.log('⚠️ No current page selected, cannot load buttons')
      return
    }

    const pageId = currentPage.value.id
    const epoch = buttonsEpoch
    try {
      const buttons = await apiRequest(`/buttons?pageId=${pageId}`)
      if (!opts?.force && epoch !== buttonsEpoch) {
        // Stale response: while in flight there were newer local optimistic mutations
        // . Applying it would bounce the grid -> discarded (non-blocking).
        console.log('🔄 Discarding stale buttons response (local optimistic state is newer)')
        return
      }
      // The page may have changed while the request was in flight
      if (!currentPage.value || currentPage.value.id !== pageId) {
        console.log('🔄 Discarding buttons response (page changed meanwhile)')
        return
      }
      currentButtons.value = buttons
      console.log(`🔘 Loaded ${buttons.length} buttons for page ${currentPage.value.name}`)
      // Selection follows the button by ID after reloading
      if (selectedButtonId.value) {
        const sel = currentButtons.value.find((b) => b.id === selectedButtonId.value)
        selectedButton.value = sel ? sel.position : null
        if (!sel) selectedButtonId.value = null
      }
    } catch (error) {
      console.error('Failed to load buttons:', error)
      currentButtons.value = []
    }
  }

  // Reloads the profile's page list (for debounced WS events).
  // If the current page vanished (deleted on another client), relocates to
  // another page as page.deleted's inline handler did.
  const reloadPages = async () => {
    if (!selectedProfile.value) return
    try {
      const pages = await apiRequest(`/pages?profileId=${selectedProfile.value}`)
      currentPages.value = pages
      // The current page may have changed size on another client: refresh
      // its row and the grid (selectPage already applies the size on relocate).
      if (currentPage.value) {
        const fresh = pages.find((p: PageData) => p.id === currentPage.value?.id)
        if (fresh) {
          currentPage.value = fresh
          applyGridForPage(fresh, parseProfileData(currentProfile.value?.data))
        }
      }
      if (currentPage.value && !pages.find((p: PageData) => p.id === currentPage.value?.id)) {
        const remainingPages = pages.filter((p: PageData) => p.is_folder === 0)
        if (remainingPages.length > 0) {
          await selectPage(remainingPages[0].id)
        } else {
          currentPage.value = null
          currentButtons.value = []
          selectedButton.value = null
          selectedButtonId.value = null
        }
      }
    } catch (error) {
      console.error('Failed to reload pages:', error)
    }
  }

  // Button management functions
  // The view queries several properties per key on each render. Indexing once
  // avoids walking the buttons array from each board helper.
  const buttonsByPosition = computed(() => {
    const index = new Map<number, ButtonEntity>()
    for (const button of currentButtons.value) index.set(button.position, button)
    return index
  })
  const getButton = (position: number): ButtonEntity | undefined =>
    buttonsByPosition.value.get(position)

  // Index of ALL actions by full type `${pluginId}.${actionId}`.
  // Rebuilt only when plugins.value changes (computed), not on each
  // tick/selection/render. Dynamic queries are O(1).
  const actionTypeIndex = computed(() => {
    const index = new Map<string, { pluginId: string; dynamic: boolean; pollMs: number | null; disabled: boolean }>()
    for (const plugin of plugins.value) {
      const [pid, pluginData] = plugin as [string, any]
      const actions = pluginData?.actions
      if (!Array.isArray(actions)) continue
      const disabled = (pluginData as any)?.enabled === false
      for (const entry of actions) {
        const actionId = entry?.[0]
        if (typeof actionId !== 'string') continue
        const actionData = entry?.[1]
        const hasControlSurface = actionData?.surface === 'control' &&
          typeof actionData?.component === 'string' &&
          (CONTROL_COMPONENTS as readonly string[]).includes(actionData.component)
        const pollMs = Number(actionData?.pollMs)
        index.set(`${pid}.${actionId}`, {
          pluginId: pid,
          // A disabled plugin does no polling: the 1st click enables it.
          // Indexed anyway to resolve names on already-created keys.
          dynamic: !disabled && actionData?.dynamic === true && !hasControlSurface,
          pollMs: Number.isFinite(pollMs) && pollMs > 0 ? pollMs : null,
          disabled,
        })
      }
    }
    return index
  })

  // Is this action object dynamic? O(1) via the index.
  const isDynamicActionType = (action: any): boolean => {
    if (!action || typeof action.type !== 'string') return false
    const type: string = action.type
    if (type.includes('.')) return actionTypeIndex.value.get(type)?.dynamic === true
    // Simple type with no prefix: resolves with an explicit pluginId if any.
    if (action.pluginId && typeof action.pluginId === 'string') {
      return actionTypeIndex.value.get(`${action.pluginId}.${type}`)?.dynamic === true
    }
    // No pluginId nor prefix (legacy): sweep the index only, not
    // pluginsxactions. The dynamic index is small.
    for (const [full, meta] of actionTypeIndex.value) {
      if (meta.dynamic && full.endsWith(`.${type}`)) return true
    }
    return false
  }

  // Does this button belong to the draft being edited? Only then does the draft
  // (buttonConfig) count for it. Before, the draft contaminated ALL buttons
  // (merely having something selected sufficed).
  const isSelectedButton = (button: ButtonEntity | null | undefined): boolean =>
    !!button && (button.position === selectedButton.value ||
      (!!selectedButtonId.value && button.id === selectedButtonId.value))

  const selectButton = async (position: number) => {
    // Stop dynamic updates for previously selected button if it doesn't have saved dynamic action
    if (selectedButton.value !== null && selectedButton.value !== position) {
      const prevButton = getButton(selectedButton.value)
      if (prevButton && !hasDynamicAction(prevButton)) {
        stopDynamicUpdateForButton(selectedButton.value)
      }
    }

    // Save current button before switching (only if the user edited the
    // draft since the last selection/save; comparing against the DB row
    // was invalid because the draft is normalized and the DB is not).
    // Includes re-selecting the SAME position: the base icon now saves
    // immediately, but if a dirty draft remained (<800 ms) it must
    // persist on re-clicking the key too, not only on switching.
    if (selectedButton.value !== null) {
      const currentButton = getButton(selectedButton.value)
      if (currentButton) {
        if (isButtonConfigDirty()) {
          await saveButtonConfig()
        }
      } else {
        // For new buttons, only save if there's actual content
        const hasContent = buttonConfig.value.label?.trim() || buttonConfig.value.textTop?.trim() ||
          buttonConfig.value.textBottom?.trim() || buttonConfig.value.emoji?.trim() ||
          buttonConfig.value.icon?.trim() ||
          buttonConfig.value.iconImage?.trim() || (buttonConfig.value.actions?.length ?? 0) > 0 ||
          pressExtraCount(buttonConfig.value) > 0 ||
          (buttonConfig.value.rules?.length ?? 0) > 0 || (buttonConfig.value.looks?.length ?? 0) > 0
        if (hasContent) {
          await saveButtonConfig()
        }
      }
    }

    const button = getButton(position)
    selectedButton.value = position
    selectedButtonId.value = button?.id ?? null
    if (button) {
      let buttonData = {
        label: button.data?.label || '',
        textTop: button.data?.textTop || '',
        textBottom: button.data?.textBottom || '',
        fontSize: button.data?.fontSize || 14,
        textRelief: button.data?.textRelief === true,
        icon: button.data?.icon || '',
        iconImage: typeof button.data?.iconImage === 'string' ? button.data.iconImage : '',
        emoji: button.data?.emoji || '',
        backgroundColor: typeof button.data?.backgroundColor === 'string' ? button.data.backgroundColor : '',
        textColor: button.data?.textColor || '#e8e9eb',
        showTitle: button.data?.showTitle !== false,
        mode: button.data?.mode || 'seq',
        actions: button.data?.actions ? JSON.parse(JSON.stringify(button.data.actions)) : [],
        rules: button.data?.rules ? JSON.parse(JSON.stringify(button.data.rules)) : [],
        looks: button.data?.looks ? JSON.parse(JSON.stringify(button.data.looks)) : [],
        stateVar: typeof button.data?.stateVar === 'string' ? button.data.stateVar : '',
        pressActions: button.data?.pressActions ? JSON.parse(JSON.stringify(button.data.pressActions)) : undefined
      }

      // Fix legacy PC Vitals actions that have pluginId: null
      if (buttonData.actions) {
        buttonData.actions = buttonData.actions.map((action: any) => {
          if (action.type === 'pc-vitals.monitor' && action.pluginId === null) {
            console.log('🔧 Fixing legacy PC Vitals action, setting pluginId to pc-vitals')
            return { ...action, pluginId: 'pc-vitals' }
          }
          return action
        })
      }

      buttonConfig.value = ensurePressMirror(buttonData)
    } else {
      buttonConfig.value = ensurePressMirror({
        label: '',
        textTop: '',
        textBottom: '',
        fontSize: 14,
        textRelief: false,
        icon: '',
        iconImage: '',
        emoji: '',
        backgroundColor: '',
        textColor: '#e8e9eb',
        showTitle: true,
        mode: 'seq',
        actions: [],
        rules: [],
        looks: [],
        stateVar: ''
      })
    }
    // The just-loaded draft is the clean point: no pending changes.
    snapshotButtonConfig()

    // Restart dynamic updates to include/exclude the newly selected button.
    // Non-blocking: selection must be instant even with dynamic buttons
    // (each fires an /actions/execute). All asynchronous.
    void startDynamicUpdates()

    // NOTE: do not repaint the HW here. Selecting a key does not change its
    // content (the daemon already repaints after each PUT/DELETE/reorder). Doing
    // a full repaint (15-32 keys with render+USB) on each click was
    // what left the StreamDeck "eternal" when moving across the grid.
  }

  const executeButton = async (position: number) => {
    const button = getButton(position)
    if (!button?.data?.actions?.length) return
    // Per-key lock (same as the engine): re-pressing is ignored.
    if (executingButtons.value.includes(position)) return
    executingButtons.value.push(position)

    // A single round-trip per button (`POST /actions/execute-many`): through the
    // tunnel each serial `POST /actions/execute` added its round-trip to
    // the relay's ordered queue (stutters). The daemon runs in order.
    const baseContext = {
      buttonId: button.id,
      pageId: button.page_id,
      profileId: currentProfile.value?.id,
      position,
      // Origin of the action: navigation it triggers (page.action) by
      // default only applies on this device.
      deviceId: deviceId.value
    }
    try {
      const actions = button.data.actions
      if (actions.length === 1) {
        const res = await apiRequest('/actions/execute', {
          method: 'POST',
          body: JSON.stringify({ action: actions[0], context: baseContext })
        }) as any
        // The daemon answers 200 with success:false on action failures
        // (it does not throw): the body must be checked to warn.
        if (res && res.success === false) {
          notifyActionError(`Error al ejecutar la acción: ${res.error ?? 'error desconocido'}`, { error: res.error ?? null })
        }
      } else {
        try {
          const res = await apiRequest(
            '/actions/execute-many',
            {
              method: 'POST',
              body: JSON.stringify(
                buildExecuteManyBody(actions.map((action: any) => ({ action, context: baseContext })))
              )
            }
          ) as any
          const failed = (res?.results ?? []).find((r: any) => r && r.success === false)
          if (failed) {
            notifyActionError(`Error al ejecutar la acción: ${failed.error ?? 'error desconocido'}`, { error: failed.error ?? null })
          }
        } catch (batchError) {
          // Compat with batch-less daemons: classic serial.
          if (!isBatchUnsupported(batchError)) throw batchError
          for (const action of actions) {
            const res = await apiRequest('/actions/execute', {
              method: 'POST',
              body: JSON.stringify({ action, context: baseContext })
            }) as any
            if (res && res.success === false) {
              notifyActionError(`Error al ejecutar la acción: ${res.error ?? 'error desconocido'}`, { error: res.error ?? null })
              break
            }
          }
        }
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      // Avoids the double toast when the failure was already notified (200 body):
      // here only transport/HTTP 500 errors arrive (exceptions).
      if (!/^Error al ejecutar la acción: /.test(msg)) {
        notifyActionError(`Error al ejecutar la acción: ${msg}`, { error: msg })
      }
      console.error('Failed to execute button:', error)
    } finally {
      const index = executingButtons.value.indexOf(position)
      if (index > -1) executingButtons.value.splice(index, 1)
    }
  }

  const deleteButton = async (position: number) => {
    const button = getButton(position)
    if (!button) {
      console.log('No button to delete at position:', position)
      return
    }

    try {
      console.log('🗑️ Deleting button at position:', position, 'Button ID:', button.id)

      const mutationId = trackMutation(newMutationId())
      await apiRequest(`/buttons/${button.id}`, {
        method: 'DELETE',
        body: JSON.stringify({ mutationId })
      })

      console.log('✅ Button deleted successfully')

      // If this was the selected button, deselect it
      if (selectedButtonId.value === button.id || selectedButton.value === position) {
        selectedButton.value = null
        selectedButtonId.value = null
      }

      // Local sync with no reload: a loadButtons here would clobber
      // in-flight optimistic swaps and "bounce" the grid. The own WS echo
      // is ignored by mutationId; others do reload.
      const index = currentButtons.value.findIndex(b => b.id === button.id)
      if (index > -1) {
        currentButtons.value.splice(index, 1)
      }
      bumpButtonsEpoch()
    } catch (error) {
      console.error('❌ Failed to delete button:', error)
      // Reconcile with the DB if the deletion failed.
      await loadButtons({ force: true })
    }
  }

  // Resolves the button being edited BY ID, not by position: if the
  // button moved (drag & drop) after being selected, the edit must
  // follow the button (its id), not stay at the old position.
  const getEditingButton = (): ButtonEntity | undefined => {
    if (selectedButtonId.value) {
      const byId = currentButtons.value.find((b) => b.id === selectedButtonId.value)
      if (byId) return byId
    }
    return selectedButton.value !== null ? getButton(selectedButton.value) : undefined
  }

  // Button configuration functions
  const saveButtonConfig = async () => {
    // If a save is pending and we save now (e.g. Empty), cancel it:
    // this save already carries the newest data.
    if (saveTimeout.value) {
      clearTimeout(saveTimeout.value)
      saveTimeout.value = null
    }
    // If a save is already in flight, reschedule instead of losing the change.
    if (isSaving.value) {
      debouncedSave()
      return
    }
    if (selectedButton.value === null || !currentPage.value) {
      return
    }
    isSaving.value = true

    // actions[] <-> pressActions.click mirror before persisting.
    buttonConfig.value = ensurePressMirror(buttonConfig.value)

    // Edit by ID: the selected button may have moved position
    // (drag & drop) after being selected. Resolving by id guarantees the
    // PUT/DELETE goes to the button being edited, not the current occupant
    // of the old position.
    const position = selectedButton.value
    const existingButton = getEditingButton()

    // Only save if there's actual content to save
    const hasContent = buttonConfig.value.label?.trim() ||
      buttonConfig.value.textTop?.trim() ||
      buttonConfig.value.textBottom?.trim() ||
      buttonConfig.value.emoji?.trim() ||
      buttonConfig.value.icon?.trim() ||
      buttonConfig.value.iconImage?.trim() ||
      (buttonConfig.value.actions?.length ?? 0) > 0 ||
      pressExtraCount(buttonConfig.value) > 0 ||
      (buttonConfig.value.rules?.length ?? 0) > 0 ||
      (buttonConfig.value.looks?.length ?? 0) > 0

    console.log('💾 Saving button at position:', position, 'Existing:', !!existingButton, 'HasContent:', hasContent)

    try {
      if (existingButton) {
        if (hasContent) {
          // Update existing button
          console.log('📝 Updating button', existingButton.id, 'with data:', buttonConfig.value)
          const mutationId = trackMutation(newMutationId())
          await apiRequest(`/buttons/${existingButton.id}`, {
            method: 'PUT',
            body: JSON.stringify({ data: buttonConfig.value, mutationId })
          })

          // Update local data
          existingButton.data = { ...buttonConfig.value }
          bumpButtonsEpoch()
          snapshotButtonConfig()
          console.log('✅ Button updated successfully')

          // Selection follows the button in case it moved (drag & drop).
          selectedButtonId.value = existingButton.id
          selectedButton.value = existingButton.position

          // Force reactivity update
          await nextTick()
        } else {
          // Delete button if no content
          console.log('🗑️ Deleting button', existingButton.id, 'because no content')
          const mutationId = trackMutation(newMutationId())
          await apiRequest(`/buttons/${existingButton.id}`, {
            method: 'DELETE',
            body: JSON.stringify({ mutationId })
          })

          // Remove from local data
          const index = currentButtons.value.findIndex(b => b.id === existingButton.id)
          if (index > -1) {
            currentButtons.value.splice(index, 1)
          }
          bumpButtonsEpoch()
          selectedButtonId.value = null
          snapshotButtonConfig()
          console.log('✅ Button deleted successfully')
        }
      } else if (hasContent) {
        // Create a new button only if there is content (with the default icon
        // if the user chose no visual). The draft normalizes BEFORE sending:
        // otherwise, the later autosave re-sent the draft without an icon
        // and deleted it from the just-created DB row.
        buttonConfig.value = ensureDefaultIcon(buttonConfig.value)
        console.log('➕ Creating new button at position', position, 'with data:', buttonConfig.value)
        const mutationId = trackMutation(newMutationId())
        const newButton = await apiRequest('/buttons', {
          method: 'POST',
          body: JSON.stringify({
            page_id: currentPage.value.id,
            position,
            data: ensureDefaultIcon(buttonConfig.value),
            mutationId
          })
        })

        currentButtons.value.push(newButton)
        selectedButtonId.value = newButton.id
        bumpButtonsEpoch()
        snapshotButtonConfig()
        console.log('✅ Button created:', newButton.id, 'Data:', newButton)
      } else {
        // No content and no existing button - nothing to do
        console.log('⏭️ No content to save for empty button at position:', position)
      }

      // Clear dynamic button values for this position to force refresh with new config
      dynamicButtonValues.value.delete(position)
      console.log('🧹 Cleared dynamic values for position', position, 'to force refresh')

      // Restart dynamic updates to include/exclude the newly saved button.
      // Non-blocking: saving already finished from the UI's point of view.
      void startDynamicUpdates()
    } catch (error) {
      console.error('❌ Failed to save button:', error)
    } finally {
      isSaving.value = false
    }
  }

  // Action management functions
  // NOTE: all click-list writes go through
  // setActionsForKind (keeps `actions[]` and `pressActions.click` as
  // mirrors). Writing only `actions[]` and normalizing with ensurePressMirror
  // does NOT work: the mirror prefers `pressActions.click` when non-empty and
  // would resurrect the previous list, discarding the edit silently
  // (adding a 2nd action, deleting, reordering or editing parameters did nothing).
  const addAction = (type: string) => {
    const newAction = createAction(type)

    // Creates a new object to trigger reactivity
    buttonConfig.value = setActionsForKind(buttonConfig.value, 'click', [
      ...getActionsForKind(buttonConfig.value, 'click'),
      newAction
    ])
    bumpConfigVersion()
  }

  const removeAction = (index: number) => {
    // Creates a new object to trigger reactivity
    buttonConfig.value = setActionsForKind(
      buttonConfig.value,
      'click',
      getActionsForKind(buttonConfig.value, 'click').filter((_, i) => i !== index)
    )
    bumpConfigVersion()
  }

  const reorderActions = async (newOrderedActions: any[]) => {
    // Blocks WebSocket reloads during the whole process
    enterSwap()
    console.log('🔒 isSwapping = true, blocking WebSocket reloads')

    // Do NOT update local buttonConfig to avoid re-renders breaking Swapy
    // Instead, save directly to the DB
    console.log(`🔄 Reordering actions:`, newOrderedActions.map(a => a.type).join(' → '))

    // Saves directly with the new order (by ID, not by position)
    const button = getEditingButton()
    if (!button || !currentPage.value) {
      exitSwap()
      return
    }
    const position = button.position

    // Builds the updated config with the reordered actions
    // (setActionsForKind keeps the actions[]/pressActions.click mirror;
    // see note in addAction).
    const updatedConfig = setActionsForKind(buttonConfig.value, 'click', newOrderedActions)

    try {
      const mutationId = trackMutation(newMutationId())
      await apiRequest(`/buttons/${button.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          page_id: currentPage.value.id,
          position,
          data: updatedConfig,
          mutationId
        })
      })

      console.log('✅ Actions reordered and saved')

      // Syncs the local draft with what was saved (otherwise the next
      // autosave would clobber the new order with the old one). The actions
      // component already shows newOrderedActions, so there is no disruptive
      // re-render. The later autosave PUT will carry the same thing.
      buttonConfig.value = { ...updatedConfig }
      bumpConfigVersion()
      const localBtn = currentButtons.value.find((b) => b.id === button.id)
      if (localBtn) localBtn.data = { ...updatedConfig }
      bumpButtonsEpoch()

      // Waits before unlocking so Swapy completes its animation
      setTimeout(() => {
        exitSwap()
        console.log('🔓 isSwapping = false, allowing WebSocket reloads')

        // Now reload from the API to sync (with epoch guard:
        // if meanwhile there were newer optimistic swaps, discard
        // so as not to bounce the grid).
        loadButtons()
      }, 300)
    } catch (error) {
      console.error('❌ Failed to save reordered actions:', error)
      exitSwap()
    }
  }

  const updateActionParameter = (actionIndex: number, paramKey: string, value: any) => {
    const actions = [...getActionsForKind(buttonConfig.value, 'click')]
    actions[actionIndex] = {
      ...actions[actionIndex],
      parameters: {
        ...actions[actionIndex].parameters,
        [paramKey]: value
      }
    }
    // Creates a new object to trigger reactivity (with the click mirror
    // synced; see note in addAction).
    buttonConfig.value = setActionsForKind(buttonConfig.value, 'click', actions)
    bumpConfigVersion()
  }

  const getDefaultActionParameters = (type: string) => {
    switch (type) {
      case 'shell':
        return { command: '' }
      case 'http':
        return { url: '', method: 'GET' }
      case 'hotkey':
        return { keys: '' }
      case 'multimedia':
        return { action: 'playpause' }
      case 'page':
        return { pageId: '', pageName: '' }
      case 'open-url':
        return { url: '' }
      case 'pc-vitals.monitor':
        return { component: 'cpu', metric: 'usage', updateInterval: 1000 }
      case 'local.set-var':
        return { name: '', expr: '' }
      case 'local.toggle-var':
        return { name: '' }
      case 'local.toast':
        return { text: '' }
      case 'notify.show':
        return { title: '', message: '' }
      default:
        return {}
    }
  }

  /** Builds an action object with default parameters (for keys and rules). */
  const createAction = (type: string) => {
    // O(1) resolution via the index (with legacy fallback if the plugin does not list
    // the action but the prefix matches a known plugin).
    let pluginId: string | null = null
    if (type.includes('.')) {
      pluginId = actionTypeIndex.value.get(type)?.pluginId ?? null
      if (!pluginId) {
        const prefix = type.slice(0, type.indexOf('.'))
        if ((plugins.value as Array<[string, any]>).some(([pid]) => pid === prefix)) {
          pluginId = prefix
        }
      }
    } else {
      for (const [full, meta] of actionTypeIndex.value) {
        if (full.endsWith(`.${type}`)) {
          pluginId = meta.pluginId
          break
        }
      }
      if (!pluginId) {
        for (const plugin of plugins.value) {
          const [pid, pluginData] = plugin as [string, any]
          if (pluginData.actions && pluginData.actions.some((action: any) => action[0] === type)) {
            pluginId = pid
            break
          }
        }
      }
    }

    return {
      id: Date.now().toString() + Math.random().toString(36).slice(2, 7),
      type,
      pluginId,
      parameters: getDefaultActionParameters(type)
    }
  }

  /** Runs a single remote action (the rules engine uses it per action). */
  const executeSingleAction = async (action: any, context: Record<string, any>) => {
    return apiRequest('/actions/execute', {
      method: 'POST',
      body: JSON.stringify({ action, context: { deviceId: deviceId.value, ...context } })
    })
  }

  // ---- Sessions per device (own profile/page view per client) ----

  /** Lists connected clients and their current view (plus persisted sessions). */
  const loadSessions = async () => {
    try {
      sessions.value = await apiRequest('/sessions')
    } catch (error) {
      console.error('Failed to load sessions:', error)
      sessions.value = []
    }
  }

  /**
   * Targeted navigation to another device (or broadcast with target 'all'):
   * pins its view and sends page/profile.navigate to it alone.
   */
  const navigateSession = async (
    targetDeviceId: string,
    view: { profileId?: string; pageId?: string }
  ) => {
    await apiRequest(`/sessions/${encodeURIComponent(targetDeviceId)}`, {
      method: 'PUT',
      body: JSON.stringify(view)
    })
    await loadSessions()
  }

  /** Assignable startup profile: applied on register/reconnect. */
  const setSessionStartupProfile = async (targetDeviceId: string, startupProfileId: string | null) => {
    await apiRequest(`/sessions/${encodeURIComponent(targetDeviceId)}`, {
      method: 'PUT',
      body: JSON.stringify({ startupProfileId })
    })
    await loadSessions()
  }

  // Profile management functions
  const selectProfile = async (profileId: string) => {
    // Stop existing dynamic updates
    stopDynamicUpdates()

    selectedProfile.value = profileId
    await loadProfile()

    // Save selected profile to localStorage
    saveSelectedProfile(selectedProfile.value)

    // Off the critical path: persisting the setting and repainting the HW must not
    // delay the visible profile change (fire-and-forget).
    // NOTE: if another device pushed the change, do not touch the global.
    if (!isRemoteProfileChange.value) {
      void apiRequest('/settings', {
        method: 'POST',
        body: JSON.stringify({
          key: 'current.profile_id',
          value: profileId
        })
      }).then(() => {
        console.log('✅ Profile saved to database settings:', profileId)
      }).catch((error) => {
        console.error('❌ Failed to save profile to database settings:', error)
      })
    }

    // Broadcast profile change to other devices (only for local changes)
    if (!isRemoteProfileChange.value) {
      ws?.send(JSON.stringify({
        type: 'profile.select',
        // GLOBAL profile change: broadcast to all screens and the
        // daemon resolves per device (each opens ITS assigned page
        // in the new profile, or the first one if none). Without this, the
        // global `current.profile_id` advanced but the rest of the screens
        // stayed on the old profile.
        payload: { profileId, target: 'all' }
      }))
    }

    // NOTE: on profile change the view IS pushed to the rest of the screens
    // (broadcast `profile.select` -> the daemon reassigns per device and
    // repaints the physical HW to its assigned page). Only PAGE navigation
    // inside the editor (selectPage) stays local: the HW keeps
    // its own session/assignment and only changes page by action,
    // via the "devices" button or by a profile change.
  }
  const createProfile = async (name: string) => {
    try {
      const newProfile = await apiRequest('/profiles', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          data: {} // New profiles are not default
        })
      })

      // Create default page for new profile
      await apiRequest('/pages', {
        method: 'POST',
        body: JSON.stringify({
          profile_id: newProfile.id,
          name: 'Página Principal',
          order_idx: 0,
          data: {}
        })
      })

      await loadProfiles()

      // Auto-select the new profile
      await selectProfile(newProfile.id)

      return newProfile
    } catch (error) {
      console.error('Failed to create profile:', error)
      throw error
    }
  }

  const updateProfile = async (profileId: string, updates: any) => {
    try {
      const profile = profiles.value.find(p => p.id === profileId)
      if (!profile) return

      const updatedProfile = await apiRequest(`/profiles/${profileId}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: updates.name || profile.name,
          data: updates.data || profile.data
        })
      })

      // Update local profile
      const index = profiles.value.findIndex(p => p.id === profileId)
      if (index > -1) {
        profiles.value[index] = updatedProfile
      }

      // If this is the current profile, update currentProfile
      if (currentProfile.value?.id === profileId) {
        currentProfile.value = updatedProfile
      }

      console.log('✅ Profile updated successfully')
    } catch (error) {
      console.error('❌ Failed to update profile:', error)
      throw error
    }
  }

  const deleteProfile = async (profileId: string) => {
    try {
      // Check if we're deleting the default profile
      const profileToDelete = profiles.value.find(p => p.id === profileId)
      let wasDefault = false
      if (profileToDelete) {
        let data = profileToDelete.data
        if (typeof data === 'string') {
          try {
            data = JSON.parse(data)
          } catch {
            data = {}
          }
        }
        wasDefault = data?.isDefault === true
      }

      await apiRequest(`/profiles/${profileId}`, {
        method: 'DELETE'
      })

      // Remove from local profiles
      const index = profiles.value.findIndex(p => p.id === profileId)
      if (index > -1) {
        profiles.value.splice(index, 1)
      }

      // If we deleted the default profile, mark another one as default
      if (wasDefault && profiles.value.length > 0) {
        const newDefaultProfile = profiles.value[0]
        let data = newDefaultProfile.data
        if (typeof data === 'string') {
          try {
            data = JSON.parse(data)
          } catch {
            data = {}
          }
        }
        // Anti-corruption: see comment in loadProfiles (numeric keys).
        if (!data || typeof data !== 'object' || Array.isArray(data)) data = {}
        const updatedData = { ...data, isDefault: true }

        await apiRequest(`/profiles/${newDefaultProfile.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            name: newDefaultProfile.name,
            data: updatedData
          })
        })

        // Update local data
        newDefaultProfile.data = updatedData
        console.log('Marked new default profile:', newDefaultProfile.id)
      }

      // If this was the selected profile, select another one
      if (selectedProfile.value === profileId) {
        if (profiles.value.length > 0) {
          await selectProfile(profiles.value[0].id)
        } else {
          selectedProfile.value = ''
          currentProfile.value = null
          currentPage.value = null
          currentButtons.value = []
        }
      }

      console.log('✅ Profile deleted successfully')
    } catch (error) {
      console.error('❌ Failed to delete profile:', error)
      throw error
    }
  }

  // Page management functions
  const selectPage = async (pageId: string) => {
    const page = currentPages.value.find(p => p.id === pageId)
    if (!page) {
      console.error('Page not found:', pageId)
      return
    }

    // Stop existing dynamic updates
    stopDynamicUpdates()

    // Save current page's button config before switching (see comment
    // in selectButton: the dirty-check is against the snapshot, not the DB row).
    if (selectedButton.value !== null && currentPage.value) {
      const currentButton = getButton(selectedButton.value)
      if (currentButton && isButtonConfigDirty()) {
        await saveButtonConfig()
      }
    }

    currentPage.value = page
    // The grid is defined by the page (inherits from the profile if NULL): on
    // page switch its size is restored, the previous one is not kept.
    applyGridForPage(page, parseProfileData(currentProfile.value?.data))
    selectedButton.value = null
    selectedButtonId.value = null
    buttonConfig.value = ensurePressMirror({
      label: '',
      textTop: '',
      textBottom: '',
      fontSize: 14,
      textRelief: false,
      emoji: '',
      icon: '',
      iconImage: '',
      backgroundColor: '',
      textColor: '#e8e9eb',
      showTitle: true,
      mode: 'seq',
      actions: [],
      rules: [],
      looks: [],
      stateVar: ''
    })
    snapshotButtonConfig()

    // New epoch: invalidates in-flight GETs from the previous page
    bumpButtonsEpoch()
    await loadButtons({ force: true })

    // Start dynamic updates for PC Vitals buttons (non-blocking)
    void startDynamicUpdates()

    // Persisting the setting and repainting the HW off the critical path: the
    // page is already visible; this must not delay the change (fire-and-forget).
    // NOTE: if another device pushed the navigation (assignment), do not
    // touch the global: each screen keeps its own view.
    if (!isRemotePageChange.value) {
      void apiRequest('/settings', {
        method: 'POST',
        body: JSON.stringify({
          key: 'current.page_id',
          value: pageId
        })
      }).then(() => {
        console.log('✅ Page saved to database settings:', pageId)
      }).catch((error) => {
        console.error('❌ Failed to save page to database settings:', error)
      })
    }

    // NOTE: navigating in the editor does NOT repaint the physical Stream Deck (see note in
    // updateStreamDeckButtons). The HW keeps its own session/assignment.

    // Broadcast page change to other devices (only for local changes)
    if (!isRemotePageChange.value) {
      console.log('📤 Sending page.select message:', { pageId })
      ws?.send(JSON.stringify({
        type: 'page.select',
        // By default only this device (see comment in selectProfile).
        payload: { pageId, deviceId: deviceId.value }
      }))
    } else {
      console.log('🔕 Skipping page.select broadcast (remote change)')
    }
  }

  const createPage = async (name: string, isFolder: boolean = false) => {
    if (!selectedProfile.value) {
      throw new Error('No profile selected')
    }

    try {
      const newPage = await apiRequest('/pages', {
        method: 'POST',
        body: JSON.stringify({
          profile_id: selectedProfile.value,
          name: name.trim(),
          order_idx: currentPages.value.length,
          is_folder: isFolder ? 1 : 0,
          // Own size in columns (inherits the current view); the daemon
          // no longer reads it from `data`.
          grid_cols: gridCols.value,
          grid_rows: gridRows.value,
          data: {}
        })
      })

      currentPages.value = upsertPage(currentPages.value, newPage)

      // If it's not a folder, switch to it after a small delay to allow broadcasts to propagate
      if (!isFolder) {
        setTimeout(() => {
          selectPage(newPage.id)
        }, 100)
      }

      return newPage
    } catch (error: any) {
      // Handle duplicate page name error
      if (error.message?.includes('409') || error.message?.includes('already exists')) {
        throw new Error(`Ya existe una página con el nombre "${name}" en este perfil`)
      }

      console.error('Failed to create page:', error)
      throw error
    }
  }

  const deletePage = async (pageId: string) => {
    try {
      await apiRequest(`/pages/${pageId}`, {
        method: 'DELETE'
      })

      // Remove from local pages
      const index = currentPages.value.findIndex(p => p.id === pageId)
      if (index > -1) {
        currentPages.value.splice(index, 1)
      }

      // If this was the current page, select another one
      if (currentPage.value?.id === pageId) {
        const remainingPages = currentPages.value.filter(p => p.is_folder === 0)
        if (remainingPages.length > 0) {
          await selectPage(remainingPages[0].id)
        } else {
          currentPage.value = null
          currentButtons.value = []
          selectedButton.value = null
          selectedButtonId.value = null
        }
      }

      console.log('✅ Page deleted successfully')
    } catch (error: any) {
      // If the page doesn't exist on the server (404), just remove it locally
      if (error.message?.includes('404') || error.message?.includes('Not Found')) {
        console.log('⚠️ Page not found on server, removing locally')

        // Remove from local pages anyway
        const index = currentPages.value.findIndex(p => p.id === pageId)
        if (index > -1) {
          currentPages.value.splice(index, 1)
        }

        // If this was the current page, select another one
        if (currentPage.value?.id === pageId) {
          const remainingPages = currentPages.value.filter(p => p.is_folder === 0)
          if (remainingPages.length > 0) {
            await selectPage(remainingPages[0].id)
          } else {
            currentPage.value = null
            currentButtons.value = []
            selectedButton.value = null
            selectedButtonId.value = null
          }
        }

        console.log('✅ Page removed locally (was not found on server)')
        return // Don't throw error for 404
      }

      console.error('❌ Failed to delete page:', error)
      throw error
    }
  }

  const normalizePageData = (d: any): Record<string, any> => {
    let cur: any = d
    for (let i = 0; i < 5 && typeof cur === 'string'; i++) {
      const t = cur.trim()
      if (!t) return {}
      try {
        cur = JSON.parse(t)
      } catch {
        return {}
      }
    }
    return cur && typeof cur === 'object' && !Array.isArray(cur) ? cur : {}
  }

  const updatePage = async (pageId: string, updates: Partial<PageData>) => {
    try {
      const page = currentPages.value.find(p => p.id === pageId)
      if (!page) return

      const updatedPage = await apiRequest(`/pages/${pageId}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: updates.name || page.name,
          order_idx: updates.order_idx || page.order_idx,
          is_folder: updates.is_folder !== undefined ? updates.is_folder : page.is_folder,
          // Page's own size (real columns, not `data`).
          ...(updates.grid_cols !== undefined ? { grid_cols: updates.grid_cols } : {}),
          ...(updates.grid_rows !== undefined ? { grid_rows: updates.grid_rows } : {}),
          // Normalize: page.data arrives as daemon-serialized TEXT;
          // resending it as-is added a JSON.stringify layer per save.
          data: updates.data !== undefined ? updates.data : normalizePageData((page as any).data)
        })
      })

      // Update local page
      const index = currentPages.value.findIndex(p => p.id === pageId)
      if (index > -1) {
        currentPages.value[index] = updatedPage
      }

      // If this is the current page, update currentPage
      if (currentPage.value?.id === pageId) {
        currentPage.value = updatedPage
      }

      console.log('✅ Page updated successfully')
    } catch (error: any) {
      // Duplicate name: readable message (as in createPage).
      if (error.message?.includes('already exists')) {
        throw new Error(`Ya existe una página con el nombre "${updates.name || page.name}" en este perfil`)
      }
      // If the page doesn't exist on the server (404), show warning but don't update locally
      if (error.message?.includes('404') || error.message?.includes('Not Found')) {
        console.warn('⚠️ Page not found on server, cannot update')
        return // Don't throw error for 404
      }

      console.error('❌ Failed to update page:', error)
      throw error
    }
  }

  // Serialized queue of grid-size saves: several clicks in a row on
  // +/- fired concurrent PUTs with the full object and the slowest won
  // (steppers, DB and F5 ended up different). Queued, the last wins.

  // Serialized queue of grid-size saves: several clicks in a row on
  // +/- fired concurrent PUTs with the full object and the slowest won
  // (steppers, DB and F5 ended up different). Queued, the last wins.
  let gridSaveChain: Promise<void> = Promise.resolve()

  // Grid management functions
  const changeGridSize = async (deltaX: number, deltaY: number) => {
    let changed = false

    if (deltaX !== 0) {
      const newCols = gridCols.value + deltaX
      if (newCols >= 3 && newCols <= 8) {
        gridCols.value = newCols
        changed = true
      }
    }

    if (deltaY !== 0) {
      const newRows = gridRows.value + deltaY
      if (newRows >= 2 && newRows <= 6) {
        gridRows.value = newRows
        changed = true
      }
    }

    // Save grid size to the CURRENT PAGE (serialized: the PUT body
    // is read at send time, not at click time, so as not to clobber in-flight clicks). The
    // profile is untouched: its grid is only the inherited default.
    if (changed && currentPage.value) {
      const pageId = currentPage.value.id
      const run = gridSaveChain.then(async () => {
        if (currentPage.value?.id !== pageId) return
        try {
          console.log('💾 Saving grid size:', { grid_cols: gridCols.value, grid_rows: gridRows.value })

          const updatedPage = await apiRequest(`/pages/${pageId}`, {
            method: 'PUT',
            body: JSON.stringify({
              grid_cols: gridCols.value,
              grid_rows: gridRows.value
            })
          })

          console.log('✅ Grid size saved successfully')

          // Reflects the daemon row (source of truth for the size).
          const index = currentPages.value.findIndex(p => p.id === pageId)
          if (index > -1) {
            currentPages.value[index] = updatedPage
          }
          if (currentPage.value?.id === pageId) {
            currentPage.value = updatedPage
          }
        } catch (error) {
          console.error('❌ Failed to save grid size:', error)
        }
      })
      gridSaveChain = run.then(() => undefined, () => undefined)
      await run
    }
  }

  // Swap handling
  const notifySwapyResync = () => {
    // Notifies the grids (StreamDeckGrid / StageBoard) so they rebind
    // Swapy to the DOM already synced with the new positions.
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('bundeck:swapy-resync'))
    }
  }

  // Serialized swap-persistence queue: fast drag & drops queue
  // in start order and run one by one. Without this, two swaps
  // of the same button in flight could reach the daemon out of order and the
  // last intent (the one the user sees) ended up clobbered by the previous one -> on
  // reload, the key "snapped back" to its old position.
  let swapChain: Promise<void> = Promise.resolve()

  const handleSwap = (event: any) => {
    // Get the new mapping after swap - onSwapEnd uses slotItemMap
    const newMap = event.slotItemMap?.asObject || event.newSlotItemMap?.asObject || event.map

    // Validate that newMap exists and is an object
    if (!newMap || typeof newMap !== 'object') {
      console.warn('❌ Invalid or missing map in swap event:', event)
      // Swapy's DOM may have ended up visually moved: reload
      // from DB (source of truth) and rebind Swapy. Non-blocking.
      // force: we come from an unknown state, the DB rules.
      void (async () => {
        await loadButtons({ force: true })
        await nextTick()
        notifySwapyResync()
      })()
      return
    }

    // Find all buttons that need position updates
    const positionUpdates: Array<{ button: ButtonEntity, newPosition: number }> = []
    const positionByItem = new Map<string, number>()
    for (const [slot, itemId] of Object.entries(newMap as Record<string, unknown>)) {
      if (typeof itemId !== 'string') continue
      const position = Number.parseInt(slot.replace(/^slot-/, ''), 10)
      if (Number.isInteger(position)) positionByItem.set(itemId, position)
    }

    for (const button of currentButtons.value) {
      const newPosition = positionByItem.get(`item-${button.id}`)
      if (newPosition === undefined || button.position === newPosition) continue
      positionUpdates.push({ button, newPosition })
    }

    if (positionUpdates.length === 0) {
      return
    }

    if (!currentPage.value) {
      console.error('❌ No current page, cannot save swap')
      void (async () => {
        await loadButtons({ force: true })
        await nextTick()
        notifySwapyResync()
      })()
      return
    }

    // Immediate optimistic: the grid and selection update WITHOUT waiting
    // for the network. Everything after is asynchronous and non-blocking.
    for (const { button, newPosition } of positionUpdates) {
      button.position = newPosition
    }
    bumpButtonsEpoch()
    // Selection follows the button by ID if it was one of the moved ones.
    if (selectedButtonId.value) {
      const sel = currentButtons.value.find((b) => b.id === selectedButtonId.value)
      if (sel) selectedButton.value = sel.position
    }
    // No explicit resync here: the grid-signature watcher in StageBoard
    // detects the position change and rebinds Swapy exactly once.

    // Serialized persistence on the daemon (atomic transaction per swap).
    // If it fails, the DB stays intact and we reconcile local state with it.
    const pageId = currentPage.value.id
    const mutationId = trackMutation(newMutationId())
    const order = positionUpdates.map(({ button, newPosition }) => ({
      id: button.id,
      position: newPosition
    }))
    enterSwap()
    swapChain = swapChain
      .then(async () => {
        await apiRequest('/buttons/reorder', {
          method: 'POST',
          body: JSON.stringify({ page_id: pageId, order, mutationId })
        })
      })
      .catch(async (error) => {
        console.error('❌ Failed to save swap, reconciling with database:', error)
        await loadButtons({ force: true })
        // After reconciling, selection follows the button again if it exists.
        if (selectedButtonId.value) {
          const sel = currentButtons.value.find((b) => b.id === selectedButtonId.value)
          selectedButton.value = sel ? sel.position : null
          if (!sel) selectedButtonId.value = null
        }
        await nextTick()
        notifySwapyResync()
      })
      .finally(() => {
        exitSwap()
      })
  }

  // Auto-save with debouncing.
  // FIX slow/hung emptying: before, isSaving=true was set when SCHEDULING the
  // save and the watcher blocked on isSaving. Two mutations in a row
  // (like onClearKey's: onUpdateField + assignment) did:
  // 1st schedules a timeout, 2nd clearTimeout + early-return on isSaving
  // -> the save was cancelled and nobody rescheduled it, isSaving stayed
  // true forever and autosave died. Now scheduling does not mark
  // isSaving; saveButtonConfig manages it during the run, and if a
  // change arrives while saving it is rescheduled instead of lost.
  const debouncedSave = () => {
    if (saveTimeout.value) clearTimeout(saveTimeout.value)
    if (isChangingButton.value || isSwapping.value) return // Don't save while changing buttons or swapping

    saveTimeout.value = setTimeout(() => {
      saveTimeout.value = null
      saveButtonConfig()
    }, 800) // 800ms to give time to type but keep it snappy
  }

  // Cleanup function
  const cleanup = () => {
    ws?.close()
    if (saveTimeout.value) clearTimeout(saveTimeout.value)
    if (reloadTimer) {
      clearTimeout(reloadTimer)
      reloadTimer = null
    }
    reloadPending.clear()
    stopTunnelRetry()
    stopDynamicUpdates()
  }

  // Dynamic button functions (generic for any plugin). All queries are
  // O(1) via actionTypeIndex; no loops over plugins and no console.log.
  const savedActionsHaveDynamic = (actions: any): boolean =>
    Array.isArray(actions) && actions.some(isDynamicActionType)

  // `pressActions.click` rules over `actions[]` on press (legacy mirror
  // in usePressActions): a key created via API/MCP may carry the dynamic action
  // ONLY in pressActions.click (no mirror in actions[]), and polling must
  // find it the same way, or the value never refreshes live.
  const pressClickActions = (data: any): any[] =>
    Array.isArray(data?.pressActions?.click) ? data.pressActions.click : []

  const hasDynamicAction = (button: ButtonEntity | null | undefined) => {
    // Check saved button data
    if (savedActionsHaveDynamic(button?.data?.actions)) return true
    if (savedActionsHaveDynamic(pressClickActions(button?.data))) return true
    // Check current button config, but only if the queried button is the
    // one being edited (or there is no button: ask the current draft).
    if ((!button && selectedButton.value !== null) || isSelectedButton(button)) {
      return savedActionsHaveDynamic(buttonConfig.value.actions) ||
        savedActionsHaveDynamic(pressClickActions(buttonConfig.value))
    }
    return false
  }

  const getDynamicAction = (button: ButtonEntity | null | undefined) => {
    // Check saved button data (actions[] first; pressActions.click if the
    // key only carries the dynamic one there).
    for (const list of [button?.data?.actions, pressClickActions(button?.data)]) {
      if (Array.isArray(list)) {
        const found = (list as any[]).find(isDynamicActionType)
        if (found) return found
      }
    }
    // Check current button config (only for the button being edited).
    if ((!button && selectedButton.value !== null) || isSelectedButton(button)) {
      for (const list of [buttonConfig.value.actions, pressClickActions(buttonConfig.value)]) {
        if (Array.isArray(list)) {
          const found = (list as any[]).find(isDynamicActionType)
          if (found) return found
        }
      }
    }
    return null
  }

  const dynamicActionKey = (button: ButtonEntity, action: any): string =>
    typeof action?.id === 'string' && action.id
      ? action.id
      : `${button.id}:${String(action?.type ?? '')}`

  const updateDynamicButtonValue = async (
    position: number,
    button: ButtonEntity,
    reservedActionKey?: string,
  ) => {
    const dynamicAction = getDynamicAction(button)
    if (!dynamicAction) return

    const actionKey = reservedActionKey ?? dynamicActionKey(button, dynamicAction)
    const ownsActionKey = reservedActionKey === undefined
    if (ownsActionKey) {
      if (dynamicActionsInFlight.has(actionKey)) return
      dynamicActionsInFlight.add(actionKey)
    }

    // Limited concurrency: the central tick already regulates it, but the counter
    // also covers direct calls without saturating the daemon.
    if (dynamicInFlight >= DYNAMIC_MAX_IN_FLIGHT) {
      if (ownsActionKey) dynamicActionsInFlight.delete(actionKey)
      return
    }
    dynamicInFlight += 1
    try {
      const response = await apiRequest('/actions/execute', {
        method: 'POST',
        body: JSON.stringify({
          action: dynamicAction,
          context: {
            buttonId: button.id,
            pageId: button.page_id,
            profileId: currentProfile.value?.id,
            position,
            // Periodic polling (500 ms): no DB logs or WS broadcasts.
            quiet: true
          }
        })
      })

      if (response.result) {
        dynamicButtonValues.value.set(position, response.result)
      }
    } catch {
      // Silent on purpose: polling must not spam the console on
      // each tick if the daemon or plugin fails punctually.
    } finally {
      dynamicInFlight -= 1
      if (ownsActionKey) dynamicActionsInFlight.delete(actionKey)
    }
  }

  // Buttons with active polling right now (saved with a dynamic action,
  // including the selected one if dynamic). With no saved button there is no
  // run context (buttonId/page_id), so the unsaved draft is not
  // polled until its first saveButtonConfig.
  const dynamicTargets = (): Array<{ position: number; button: ButtonEntity }> => {
    const out: Array<{ position: number; button: ButtonEntity }> = []
    for (const button of currentButtons.value) {
      if (typeof button.position !== 'number') continue
      if (hasDynamicAction(button)) out.push({ position: button.position, button })
    }
    return out
  }

  // A single tick for all dynamic buttons: respects each
  // action's individual updateInterval (via lastRun) and resolves it
  // in a SINGLE `POST /actions/execute-many` per page tick (each item
  // carries its context) instead of N burst POSTs. In tunnel mode the
  // interval multiplies x4 and with a hidden tab it pauses (background
  // polling added bursts to the tunnel queue).
  const dynamicTick = () => {
    if (typeof document !== 'undefined' && document.hidden) return
    const isTunnel = !!getTunnelToken()
    const now = Date.now()
    const due: Array<{ position: number; button: ButtonEntity; action: any; actionKey: string }> = []
    for (const { position, button } of dynamicTargets()) {
      const dynamicAction = getDynamicAction(button)
      if (!dynamicAction) continue
      const actionKey = dynamicActionKey(button, dynamicAction)
      if (dynamicActionsInFlight.has(actionKey)) continue
      const configuredInterval = Number(dynamicAction?.parameters?.updateInterval ?? dynamicAction?.parameters?.intervalMs)
      // http.api-poll declares 5000-600000 ms: clamp hand-edited values to
      // the schema range so a stale/foreign interval cannot hammer or stall
      // the poller. Other actions keep their updateInterval behavior.
      const clampedInterval = dynamicAction?.type === 'http.api-poll' && Number.isFinite(configuredInterval)
        ? Math.min(600000, Math.max(5000, configuredInterval))
        : configuredInterval
      const manifestInterval = actionTypeIndex.value.get(dynamicAction.type)?.pollMs
      const base = (Number.isFinite(clampedInterval) && (clampedInterval as number) > 0
        ? clampedInterval
        : manifestInterval) || 1000
      const last = dynamicLastRun.get(position) ?? 0
      if (!isDynamicDue(now, last, base, isTunnel)) continue
      dynamicLastRun.set(position, now)
      dynamicActionsInFlight.add(actionKey)
      due.push({ position, button, action: dynamicAction, actionKey })
    }
    if (due.length > 0) void updateDynamicButtonsBatch(due)
  }

  // Dynamic polling batch (1 round-trip per page tick). With an old
  // batch-less daemon it falls back to classic per-button polling.
  const updateDynamicButtonsBatch = async (
    due: Array<{ position: number; button: ButtonEntity; action: any; actionKey: string }>
  ) => {
    if (due.length === 0) return
    const releaseActionKeys = () => {
      for (const item of due) dynamicActionsInFlight.delete(item.actionKey)
    }
    if (dynamicInFlight >= DYNAMIC_MAX_IN_FLIGHT) {
      releaseActionKeys()
      return
    }
    dynamicInFlight += 1
    let batched = false
    let shouldFallback = false
    try {
      const res = await apiRequest('/actions/execute-many', {
        method: 'POST',
        body: JSON.stringify(
          buildExecuteManyBody(
            due.map(({ button, position, action }) => ({
              action,
              context: {
                buttonId: button.id,
                pageId: button.page_id,
                profileId: currentProfile.value?.id,
                position,
                // Periodic polling: no DB logs or WS broadcasts.
                quiet: true
              }
            }))
          )
        )
      })
      const results = (res as any)?.results
      if (Array.isArray(results)) {
        results.forEach((r: any, i: number) => {
          if (r?.result) dynamicButtonValues.value.set(due[i].position, r.result)
        })
        batched = true
      } else shouldFallback = true
    } catch (batchError) {
      // Batch-less daemon or other failure: if not "unknown endpoint" it
      // passes silently (polling does not spam) with no fallback.
      shouldFallback = isBatchUnsupported(batchError)
    } finally {
      dynamicInFlight -= 1
    }
    try {
      if (!batched && shouldFallback) {
        for (const { position, button, actionKey } of due) {
          if (dynamicInFlight >= DYNAMIC_MAX_IN_FLIGHT) break
          await updateDynamicButtonValue(position, button, actionKey)
        }
      }
    } finally {
      releaseActionKeys()
    }
  }

  const stopDynamicTimer = () => {
    if (dynamicTimer) {
      clearInterval(dynamicTimer)
      dynamicTimer = null
    }
  }

  const startDynamicUpdates = async () => {
    // Wait for plugins to be loaded
    if (plugins.value.length === 0) {
      await loadPlugins()
    }

    stopDynamicTimer()
    dynamicLastRun.clear()

    // Immediate first pass (staggered by concurrency); the rest is covered
    // by the central timer.
    dynamicTick()
    if (dynamicTargets().length === 0) return
    if (!dynamicTimer) {
      dynamicTimer = setInterval(dynamicTick, DYNAMIC_TICK_MS)
    }
  }

  const stopDynamicUpdates = () => {
    stopDynamicTimer()
    dynamicLastRun.clear()
    dynamicButtonValues.value.clear()
  }

  const stopDynamicUpdateForButton = (position: number) => {
    dynamicLastRun.delete(position)
    dynamicButtonValues.value.delete(position)
  }

  const testStreamDeck = async () => {
    try {
      console.log('🧪 Testing StreamDeck colors...');
      await apiRequest('/devices/streamdeck/test', {
        method: 'POST'
      });
      console.log('✅ StreamDeck test completed');
    } catch (error) {
      console.error('❌ Failed to test StreamDeck:', error);
    }
  }

  /**
   * MANUAL HW repaint (no automatic calls from navigation:
   * neither selectPage, nor selectProfile, nor remote page.navigate invoke it).
   * The physical Stream Deck keeps its own session/assignment; this function
   * exists only for explicit refresh/debug and the daemon decides which
   * page to show (the HW session rules over the requested pageId).
   */
  const updateStreamDeckButtons = async () => {
    try {
      // Check whether a StreamDeck is connected first
      const statusResponse = await fetch(`${API_BASE.value}/devices/streamdeck/status`);
      const status = await statusResponse.json();

      if (!status.isConnected) {
        return;
      }

      // Compute which positions have configured buttons
      const buttonStates = [];
      const totalButtons = gridCols.value * gridRows.value;

      for (let i = 0; i < totalButtons; i++) {
        const button = getButton(i);
        let hasContent = false;

        if (button && button.data) {
          hasContent = !!(
            button.data.label?.trim() ||
            button.data.textTop?.trim() ||
            button.data.textBottom?.trim() ||
            button.data.emoji?.trim() ||
            button.data.icon ||
            (typeof button.data.iconImage === 'string' && button.data.iconImage.trim()) ||
            (button.data.actions && button.data.actions.length > 0) ||
            (button.data.rules && button.data.rules.length > 0) ||
            (button.data.looks && button.data.looks.length > 0)
          );
        }

        buttonStates.push(hasContent);
      }

      // Send to the daemon
      await apiRequest('/devices/streamdeck/update-buttons', {
        method: 'POST',
        body: JSON.stringify({ buttonStates, pageId: currentPage.value?.id })
      });
    } catch (error) {
      console.error('❌ Failed to update StreamDeck buttons:', error);
    }
  }

  return {
    // State
    connectionStatus,
    connectionText,
    profiles,
    selectedProfile,
    currentProfile,
    currentPage,
    currentPages,
    currentButtons,
    plugins,
    gridCols,
    gridRows,
    selectedButton,
    selectedButtonId,
    getEditingButton,
    executingButtons,
    remoteBusyPositions: remoteBusy.positions,
    isRemoteBusy: remoteBusy.isBusy,
    buttonConfig,
    buttonConfigVersion,
    bumpConfigVersion,

    // Computed
    getButtonData,
    getButtonStyle,

    // Functions
    apiRequest,
    connectWebSocket,
    loadProfiles,
    loadProfile,
    selectProfile,
    loadButtons,
    loadPlugins,
    getButton,
    selectButton,
    executeButton,
    deleteButton,
    saveButtonConfig,
    addAction,
    createAction,
    executeSingleAction,
    removeAction,
    reorderActions,
    updateActionParameter,
    createProfile,
    updateProfile,
    deleteProfile,
    selectPage,
    createPage,
    deletePage,
    updatePage,
    changeGridSize,
    handleSwap,
    debouncedSave,
    cleanup,
    updateStreamDeckButtons,
    testStreamDeck,

    // Dynamic button functions (generic for any plugin)
    hasDynamicAction,
    getDynamicAction,
    updateDynamicButtonValue,
    startDynamicUpdates,
    stopDynamicUpdates,
    stopDynamicUpdateForButton,

    // Sessions per device (own view + targeted control)
    deviceId,
    clientId,
    sessionStartupProfileId,
    sessions,
    loadSessions,
    navigateSession,
    setSessionStartupProfile,

    // LAN invitation (QR/link): "Sin permiso" for direct uninvited guests
    lanDenied,
    lanSession,
    lanRedeeming,
    lanApprovalPending,
    lanApprovalDenied,
    lanApprovalReqId,
    redeemLanInviteFromUrl,
    // Escape to the relay when LAN redemption fails (display only, no redirect)
    lanRelayFallback,

    // Relay tunnel: dead session (restart/expiry/daemon down)
    tunnelSessionInvalid,
    // daemon-offline auto-retry (poll /config + self-reload)
    tunnelRetrying,
    tunnelRetryAttempts,

    // URLs
    API_BASE,
    WS_URL,
    FRONTEND_URL,

    // Plugin manager (install / marketplace / lifecycle)
    pluginsDetailed,
    marketplace,
    marketplaceRegistry,
    pluginsLoading,
    setPluginEnabled,
    removePlugin,
    reloadPlugin,
    rollbackPlugin,
    updatePlugin,
    uploadPluginFile,
    installPluginFromUrl,
    loadMarketplace,
    // Independent updates (manual check + WS)
    pluginUpdates,
    pluginUpdatesCheckedAt,
    pluginUpdatesLoading,
    checkPluginUpdates,

    // Own MCP server (tokens)
    mcpTokens,
    mcpScopes,
    loadMcpTokens,
    loadMcpScopes,
    createMcpToken,
    updateMcpToken,
    revokeMcpToken,

    // Live install progress (WS)
    installProgress,
    clearInstallProgress,

    // Internal state for watchers
    isChangingButton,
    isSaving,
    isSwapping,
    saveTimeout,

    // WS message handling (exposed for error-toast tests)
    handleWebSocketMessage
  }
}
