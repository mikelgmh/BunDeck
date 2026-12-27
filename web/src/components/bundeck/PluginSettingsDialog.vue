<template>
  <dialog ref="dialog" class="bd-dlg bd-flex" :aria-label="title" data-cy="bd-plugin-settings" style="width: min(560px, 94vw)">
    <div class="bd-dh">
      <h2>{{ title }}</h2>
      <span class="bd-sp"></span>
      <button class="bd-ibtn" :aria-label="t('bd.close')" @click="close">
        <X :size="20" stroke-width="1.75" aria-hidden="true" />
      </button>
    </div>
    <div class="bd-dtabs" role="tablist" v-if="hasSettings && hasInstructions">
      <button role="tab" :aria-selected="tab === 'settings'" @click="tab = 'settings'">{{ t('bd.pluginSettings') }}</button>
      <button role="tab" :aria-selected="tab === 'instructions'" @click="tab = 'instructions'">{{ t('bd.pluginInstructions') }}</button>
    </div>
    <div class="bd-pb" style="display: flex; flex-direction: column; gap: 12px">
      <p v-if="loadError" class="bd-err" role="alert">{{ loadError }}</p>
      <template v-else-if="tab === 'settings' || !hasInstructions">
        <div v-if="isTuya" class="bd-fld" data-cy="bd-tuya-box">
          <label><b>{{ t('bd.tuyaConnectTitle') }}</b></label>
          <p class="bd-hint">{{ t('bd.tuyaConnectHint') }}</p>
          <p v-if="tuyaLinked" class="bd-hint" data-cy="bd-tuya-status">✓ {{ t('bd.tuyaLinked') }}<span v-if="tuyaUid"> ({{ tuyaUid }})</span></p>
          <p v-else class="bd-hint" data-cy="bd-tuya-status">{{ t('bd.tuyaNotLinked') }}</p>
          <p class="bd-hint">{{ t('bd.tuyaUserCodeHint') }}</p>
          <div v-if="tuyaQrPayload" class="bd-tuya-qr">
            <QrcodeVue :value="tuyaQrPayload" :size="200" level="M" render-as="svg" :margin="2" />
            <p class="bd-hint">{{ t('bd.tuyaScanHint') }}</p>
          </div>
          <div class="bd-r2">
            <button
              v-if="!tuyaQrPayload"
              class="bd-btn bd-pri"
              :disabled="tuyaBusy"
              data-cy="bd-tuya-qr"
              @click="tuyaMakeQr"
            >
              {{ tuyaBusy ? t('bd.tuyaChecking') : t('bd.tuyaGenerateQr') }}
            </button>
            <button
              v-else
              class="bd-btn bd-pri"
              :disabled="tuyaBusy"
              data-cy="bd-tuya-confirm"
              @click="tuyaConfirm"
            >
              {{ tuyaBusy ? t('bd.tuyaChecking') : t('bd.tuyaScanned') }}
            </button>
            <button v-if="tuyaQrPayload" class="bd-btn" :disabled="tuyaBusy" @click="tuyaResetQr">
              {{ t('bd.tuyaRegenerateQr') }}
            </button>
            <button
              v-if="tuyaLinked"
              class="bd-btn"
              :disabled="tuyaBusy"
              data-cy="bd-tuya-unlink"
              @click="tuyaUnlink"
            >
              {{ t('bd.tuyaUnlink') }}
            </button>
          </div>
          <p v-if="tuyaError" class="bd-err" role="alert">{{ tuyaError }}</p>
        </div>
        <div v-if="oauth && !isTuya" class="bd-fld" data-cy="bd-oauth-box">
          <label><b>{{ oauthTitle }}</b></label>
          <p class="bd-hint">{{ oauth.notes ?? oauthHint }}</p>
          <p v-if="isDiscordOauth && discordChecking" class="bd-hint" role="status" data-cy="bd-discord-checking">
            <LoaderCircle :size="14" aria-hidden="true" class="bd-spin" /> {{ t('bd.discordStatusChecking') }}
          </p>
          <p v-if="isDiscordOauth && discordState === 'connected'" class="bd-hint" data-cy="bd-oauth-status">
            ✓ {{ oauthConnected }}
          </p>
          <div
            v-if="isDiscordOauth && (discordState === 'discord-closed' || discordState === 'authorized')"
            class="bd-warnbox"
            role="status"
            data-cy="bd-discord-state"
          >
            <p>{{ discordState === 'discord-closed' ? t('bd.discordClosed') : t('bd.discordAuthorized') }}</p>
            <p v-if="discordAutoRetrying" class="bd-hint" role="status" data-cy="bd-discord-autoretry">
              <LoaderCircle :size="14" aria-hidden="true" class="bd-spin" /> {{ t('bd.discordAutoRetry') }}
            </p>
          </div>
          <div
            v-if="isDiscordOauth && discordState === 'token-expired'"
            class="bd-warnbox"
            role="alert"
            data-cy="bd-discord-state"
          >
            <p class="bd-err">{{ t('bd.discordExpired') }}</p>
            <p v-if="discordAutoRetrying" class="bd-hint" role="status" data-cy="bd-discord-autoretry">
              <LoaderCircle :size="14" aria-hidden="true" class="bd-spin" /> {{ t('bd.discordAutoRetry') }}
            </p>
          </div>
          <p
            v-if="isDiscordOauth && (discordState === 'needs-auth' || discordState === 'not-configured' || discordState === null)"
            class="bd-hint"
            data-cy="bd-discord-state"
          >
            {{ t('bd.discordNotConnected') }}
          </p>
          <p v-if="!isDiscordOauth && configured" class="bd-hint" data-cy="bd-oauth-status">✓ {{ oauthConnected }}</p>
          <div class="bd-r2">
            <button
              :class="['bd-btn', discordNeedsAuth ? 'bd-pri bd-wide' : '']"
              :disabled="loginBusy"
              data-cy="bd-oauth-connect"
              @click="connectOAuth"
            >
              {{ discordNeedsAuth ? oauthConnect : oauthReconnect }}
            </button>
            <button
              v-if="loginBusy"
              class="bd-btn"
              data-cy="bd-oauth-cancel"
              @click="cancelLogin"
            >
              {{ t('bd.cancel') }}
            </button>
            <button
              v-if="isDiscordOauth && !discordNeedsAuth"
              class="bd-btn"
              :disabled="discordDisconnecting || discordChecking"
              data-cy="bd-discord-disconnect"
              @click="disconnectDiscord"
            >
              {{ discordDisconnecting ? t('bd.discordDisconnecting') : t('bd.discordDisconnect') }}
            </button>
          </div>
          <p v-if="loginBusy && !isDiscordOauth" class="bd-hint" data-cy="bd-oauth-pending" role="status">{{ oauthWaiting }}</p>
          <div v-if="loginBusy && isDiscordOauth" class="bd-hint" data-cy="bd-discord-auth-hint" role="status">
            <p>{{ t('bd.discordAuthorizeHint') }}</p>
            <p v-if="loginAuthorizeUrl">
              <a :href="loginAuthorizeUrl" target="_blank" rel="noopener" data-cy="bd-discord-authorize">{{
                t('bd.discordAuthorizeOpen')
              }}</a>
            </p>
          </div>
          <details v-if="isDiscordOauth" class="bd-hint" data-cy="bd-discord-advanced">
            <summary>{{ t('bd.discordAdvancedTitle') }}</summary>
            <p>{{ t('bd.discordAdvancedBody') }}</p>
          </details>
          <div v-if="isDiscordOauth" class="bd-fld" data-cy="bd-discord-fields">
            <label><b>{{ t('bd.discordSettingsTitle') }}</b></label>
            <p class="bd-hint">{{ t('bd.discordDefaultsNote') }}</p>
            <label :for="'ps-discord-clientId'"><b>{{ t('bd.discordClientId') }}</b></label>
            <input
              id="ps-discord-clientId"
              class="bd-inp"
              type="text"
              :placeholder="DISCORD_DEFAULTS.clientId"
              v-model="form.clientId"
              autocomplete="off"
              data-cy="bd-discord-client-id"
            />
            <label :for="'ps-discord-redirectUri'"><b>{{ t('bd.discordRedirectUri') }}</b></label>
            <input
              id="ps-discord-redirectUri"
              class="bd-inp"
              type="text"
              :placeholder="DISCORD_DEFAULTS.redirectUri"
              v-model="form.redirectUri"
              autocomplete="off"
              data-cy="bd-discord-redirect-uri"
            />
            <label :for="'ps-discord-mode'"><b>{{ t('bd.discordMode') }}</b></label>
            <select id="ps-discord-mode" class="bd-inp" v-model="form.mode" data-cy="bd-discord-mode">
              <option value="">{{ t('bd.discordModeAuto') }} (auto)</option>
              <option value="auto">Auto (RPC + fallback)</option>
              <option value="rpc">{{ t('bd.discordModeRpc') }}</option>
              <option value="hotkey">{{ t('bd.discordModeHotkey') }}</option>
            </select>
            <label :for="'ps-discord-proxyUrl'"><b>{{ t('bd.discordProxyUrl') }}</b></label>
            <input
              id="ps-discord-proxyUrl"
              class="bd-inp"
              type="text"
              :placeholder="DISCORD_DEFAULTS.proxyUrl"
              v-model="form.proxyUrl"
              autocomplete="off"
              data-cy="bd-discord-proxy-url"
            />
            <details class="bd-hint" data-cy="bd-discord-secret">
              <summary>{{ t('bd.discordSecretTitle') }}</summary>
              <p>{{ t('bd.discordSecretBody') }}</p>
              <input
                id="ps-discord-clientSecret"
                class="bd-inp"
                :type="revealed.clientSecret ? 'text' : 'password'"
                placeholder="••••••"
                v-model="form.clientSecret"
                autocomplete="off"
                data-cy="bd-discord-client-secret"
              />
              <button class="bd-btn" @click="revealed.clientSecret = !revealed.clientSecret">
                {{ revealed.clientSecret ? t('bd.hide') : t('bd.show') }}
              </button>
            </details>
          </div>
          <div v-else-if="loginBusy" class="bd-hint" data-cy="bd-spotify-host-hint" role="status">
            <p>{{ t('bd.spotifyHostWindow') }}</p>
            <p>
              {{ t('bd.spotifyRemoteHint') }}
              <a href="https://open.spotify.com" target="_blank" rel="noopener" data-cy="bd-spotify-open"
                >open.spotify.com</a
              >
            </p>
          </div>
          <p v-if="loginError" class="bd-err" role="alert">{{ loginError }}</p>
        </div>
        <p v-if="!hasSettings" class="bd-hint">{{ t('bd.pluginNoSettings') }}</p>
        <template v-else>
          <div v-for="field in fields" :key="field.key" class="bd-fld">
            <label :for="'ps-' + field.key"><b>{{ field.title }}</b></label>
            <p v-if="field.description" class="bd-hint">{{ field.description }}</p>
            <select
              v-if="field.enum"
              :id="'ps-' + field.key"
              class="bd-inp"
              v-model="form[field.key]"
            >
              <option value="">{{ t('bd.chooseOption') }}</option>
              <option v-for="opt in field.enum" :key="String(opt)" :value="opt">{{ fieldLabel(field, opt) }}</option>
            </select>
            <label v-else-if="field.type === 'boolean'" class="bd-sw">
              <input type="checkbox" v-model="form[field.key]" />
              <span></span>
            </label>
            <input
              v-else-if="field.type === 'number' || field.type === 'integer'"
              :id="'ps-' + field.key"
              class="bd-inp"
              type="number"
              :min="field.minimum"
              :max="field.maximum"
              :placeholder="field.placeholder"
              v-model.number="form[field.key]"
            />
            <div v-else class="bd-r2">
              <input
                :id="'ps-' + field.key"
                class="bd-inp"
                :type="field.secret && !revealed[field.key] ? 'password' : 'text'"
                :placeholder="field.placeholder"
                v-model="form[field.key]"
                autocomplete="off"
              />
              <button v-if="field.secret" class="bd-btn" @click="revealed[field.key] = !revealed[field.key]">
                {{ revealed[field.key] ? t('bd.hide') : t('bd.show') }}
              </button>
            </div>
          </div>
          <p v-if="saveError" class="bd-err" role="alert">{{ saveError }}</p>
          <div class="bd-r2">
            <span class="bd-sp"></span>
            <button class="bd-btn bd-pri" :disabled="saving" @click="save">
              {{ saving ? t('bd.installing') : t('bd.save') }}
            </button>
          </div>
        </template>
      </template>
      <pre v-else class="bd-pre">{{ localizedInstructions }}</pre>
    </div>
  </dialog>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { X, LoaderCircle } from 'lucide-vue-next'
import QrcodeVue from 'qrcode.vue'
import { useI18nStore } from '../../composables/useI18n'
import { usePluginLocale } from '../../composables/usePluginLocale'

const { t } = useI18nStore()
const { currentLocale, localizeProp, localizeManifestField } = usePluginLocale()

interface Props {
  apiBase: string
  plugins?: any[]
  detailed?: any[]
}

const props = defineProps<Props>()
const emit = defineEmits<{
  (e: 'saved', pluginId: string): void
  (e: 'notify', message: string): void
}>()

const dialog = ref<HTMLDialogElement | null>(null)
const pluginId = ref('')
const pluginName = ref('')
/** The dialog is open: window focus re-probes (the token may have arrived via the callback tab). */
const isOpen = ref(false)
const tab = ref<'settings' | 'instructions'>('settings')
const schema = ref<any>(null)
const instructions = ref('')
const oauth = ref<any>(null)
const configured = ref(false)
/** Discord OAuth state: bundle (`discordStatus`) + live probe (`discord.status`). */
type DiscordState = 'connected' | 'discord-closed' | 'needs-auth' | 'not-configured' | 'token-expired' | 'authorized' | null
const discordState = ref<DiscordState>(null)
const discordChecking = ref(false)
/** Automatic background retry while the token exists but Discord does not reply (or expired). */
const discordAutoRetrying = ref(false)
const discordDisconnecting = ref(false)
const DISCORD_AUTO_RETRY_MS = 5000
const DISCORD_AUTO_RETRY_MAX = 6
let discordRetryTimer: ReturnType<typeof setTimeout> | null = null
let discordRetryCount = 0
const loginBusy = ref(false)
const loginError = ref('')
const loginAuthorizeUrl = ref('')
let loginTimer: ReturnType<typeof setInterval> | null = null
/** Login generation in progress: cancelling/erroring invalidates it so the orphan poll does not resolve late. */
let loginGen = 0
/** Resolver of the in-progress poll (to settle it on cancel/close). */
let loginResolve: (() => void) | null = null
const form = ref<Record<string, any>>({})
const revealed = ref<Record<string, boolean>>({})
/** Tuya pairing by QR (own section, like Discord OAuth). */
const tuyaStatus = ref<'linked' | 'needs-auth' | null>(null)
const tuyaUid = ref<string | null>(null)
const tuyaQrPayload = ref('')
const tuyaQrToken = ref('')
const tuyaBusy = ref(false)
const tuyaError = ref('')
const isTuya = computed(() => (oauth.value as any)?.provider === 'tuya')
const tuyaLinked = computed(() => tuyaStatus.value === 'linked')
/** Secret fields per the daemon (v2.2 contract); [] if the daemon is old. */
const secretFields = ref<string[]>([])
const loadError = ref('')
const saveError = ref('')
const saving = ref(false)

const manifestFor = (pid: string) => {
  const det = (props.detailed ?? []).find((d: any) => d?.id === pid)
  if (det?.manifest) return det.manifest
  const entry = (props.plugins ?? []).find(([id]: any[]) => id === pid)
  return entry?.[1]?.manifest ?? det?.manifest ?? null
}
const title = computed(() => {
  const m = manifestFor(pluginId.value)
  if (m) return localizeManifestField(m, 'name', currentLocale.value, pluginName.value || pluginId.value)
  return pluginName.value || pluginId.value
})
const localizedInstructions = computed(() => {
  const m = manifestFor(pluginId.value)
  if (m) return localizeManifestField(m, 'instructions', currentLocale.value, instructions.value)
  return instructions.value
})
const hasSettings = computed(() => !!schema.value?.properties && Object.keys(schema.value.properties).length > 0)
const hasInstructions = computed(() => instructions.value.length > 0)

/** Generic OAuth: Discord asks for Client ID + explicit popup; Spotify uses the Web Player. */
const isDiscordOauth = computed(() => oauth.value?.provider === 'discord')
/** Daemon baked-in values (daemon/src/plugins/discord-rpc.ts): shown as placeholders; empty = use these. */
const DISCORD_DEFAULTS = {
  clientId: '1575201215791497256',
  redirectUri: 'https://relay.bundeck.app/api/discord/callback',
  proxyUrl: 'https://relay.bundeck.app/api/discord/rpc-token',
} as const
/** Keys edited by the dedicated Discord section (not duplicated in the generic loop). */
const DISCORD_MANAGED_KEYS = new Set(['mode', 'clientId', 'clientSecret', 'redirectUri', 'proxyUrl'])
const oauthTitle = computed(() => (isDiscordOauth.value ? t('bd.discordConnectTitle') : t('bd.spotifyConnectTitle')))
const oauthHint = computed(() => (isDiscordOauth.value ? t('bd.discordConnectHint') : t('bd.spotifyConnectHint')))
const oauthConnect = computed(() => (isDiscordOauth.value ? t('bd.discordConnect') : t('bd.spotifyConnect')))
const oauthReconnect = computed(() => (isDiscordOauth.value ? t('bd.discordReconnect') : t('bd.spotifyReconnect')))
const oauthWaiting = computed(() => (isDiscordOauth.value ? t('bd.discordWaiting') : t('bd.spotifyWaiting')))
const oauthConnected = computed(() => (isDiscordOauth.value ? t('bd.discordConnected') : t('bd.spotifyConnected')))
const discordNeedsAuth = computed(() => {
  if (!isDiscordOauth.value) return !configured.value
  return discordState.value === null || discordState.value === 'needs-auth' || discordState.value === 'not-configured'
})

const fields = computed(() => {
  const propsMap = schema.value?.properties ?? {}
  const required = new Set<string>(schema.value?.required ?? [])
  return Object.entries<any>(propsMap)
    .filter(([key]) => !(isDiscordOauth.value && DISCORD_MANAGED_KEYS.has(key)))
    .map(([key, p]) => {
      const loc = localizeProp(p, currentLocale.value)
      return {
        key,
        title: (loc.title || p.title) ?? key,
        description: (loc.description || p.description) ?? '',
        type: p.type ?? 'string',
        enum: Array.isArray(p.enum) ? p.enum : null,
        options: loc.options.length ? loc.options : p.ui?.options ?? null,
        minimum: p.minimum,
        maximum: p.maximum,
        placeholder: (loc.placeholder || p.ui?.placeholder) ?? p.examples?.[0] ?? '',
        required: required.has(key),
        secret:
          secretFields.value.includes(key) ||
          p.secret === true ||
          p.format === 'password' ||
          p.ui?.type === 'password' ||
          /token|password|secret|passwd|api[_-]?key/i.test(key + ' ' + (p.title ?? '')),
      }
    })
})

const fieldLabel = (field: any, opt: any) => {
  const found = (field.options ?? []).find((o: any) => String(o.value) === String(opt))
  return found?.label ?? String(opt)
}

const show = async (pid: string, initialTab: 'settings' | 'instructions' = 'settings') => {
  pluginId.value = pid
  tab.value = initialTab
  loadError.value = ''
  saveError.value = ''
  loginError.value = ''
  loginBusy.value = false
  loginAuthorizeUrl.value = ''
  loginGen += 1
  loginResolve?.()
  loginResolve = null
  stopLoginPoll()
  schema.value = null
  instructions.value = ''
  oauth.value = null
  configured.value = false
  discordState.value = null
  discordChecking.value = false
  stopDiscordAutoRetry()
  form.value = {}
  secretFields.value = []
  tuyaStatus.value = null
  tuyaUid.value = null
  tuyaQrPayload.value = ''
  tuyaQrToken.value = ''
  tuyaBusy.value = false
  tuyaError.value = ''
  try {
    const loc = String(currentLocale.value || 'en').toLowerCase().startsWith('es') ? 'es' : 'en'
    const res = await fetch(`${props.apiBase}/plugins/${encodeURIComponent(pid)}/settings?locale=${loc}`)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = await res.json()
    schema.value = data.schema ?? null
    secretFields.value = Array.isArray(data.secretFields) ? data.secretFields : []
    instructions.value = data.instructions ?? ''
    oauth.value = data.oauth ?? null
    configured.value = data.configured ?? false
    tuyaStatus.value = (data as any)?.tuyaStatus === 'linked' ? 'linked' : ((data as any)?.oauth?.provider === 'tuya' ? 'needs-auth' : null)
    if (typeof data?.values?.uid === 'string' && data.values.uid) tuyaUid.value = data.values.uid
    else tuyaUid.value = null
    pluginName.value = pid
    for (const [k, v] of Object.entries<any>(data.values ?? {})) {
      const prop = schema.value?.properties?.[k]
      form.value[k] = prop?.type === 'number' || prop?.type === 'integer' ? Number(v) : prop?.type === 'boolean' ? v === 'true' : v
    }
    if (isDiscordOauth.value) {
      // Real state: the bundle carries `discordStatus` (needs-auth /
      // token-expired / authorized with no token never lies); the live
      // probe (`discord.status`, launching nothing) also distinguishes
      // connected vs discord-closed.
      const bundleStatus = (data as any)?.discordStatus
      discordState.value =
        bundleStatus === 'needs-auth' || bundleStatus === 'not-configured' || bundleStatus === 'token-expired' || bundleStatus === 'authorized'
          ? bundleStatus
          : configured.value
            ? 'authorized'
            : 'needs-auth'
      void refreshDiscordLive()
    }
    if (!hasSettings.value && hasInstructions.value) tab.value = 'instructions'
    else if (!hasInstructions.value) tab.value = 'settings'
    else tab.value = initialTab
  } catch (e) {
    loadError.value = String((e as Error)?.message ?? e)
  }
  isOpen.value = true
  dialog.value?.showModal()
}
/** On window refocus, the token may have arrived via the callback tab: re-probe. */
const onWindowFocus = () => {
  if (!isOpen.value || !isDiscordOauth.value) return
  void refreshDiscordLive()
}
onMounted(() => {
  try {
    window.addEventListener('focus', onWindowFocus)
  } catch { /* SSR/tests with no window */ }
})
onUnmounted(() => {
  try {
    window.removeEventListener('focus', onWindowFocus)
  } catch { /* noop */ }
  stopDiscordAutoRetry()
})
/** Does this state deserve a background auto-retry? Saved token but no usable RPC. */
const discordNeedsRetry = (st: DiscordState) => st === 'authorized' || st === 'discord-closed' || st === 'token-expired'
const stopDiscordAutoRetry = () => {
  if (discordRetryTimer) {
    clearTimeout(discordRetryTimer)
    discordRetryTimer = null
  }
  discordRetryCount = 0
  discordAutoRetrying.value = false
}
/** After each probe: if the token exists but Discord does not reply, re-probe itself every ~5s (max ~6). */
const afterDiscordProbe = () => {
  if (!isOpen.value || !isDiscordOauth.value || !discordNeedsRetry(discordState.value)) {
    stopDiscordAutoRetry()
    return
  }
  if (discordRetryCount >= DISCORD_AUTO_RETRY_MAX) {
    stopDiscordAutoRetry()
    return
  }
  if (discordRetryTimer) return
  discordAutoRetrying.value = true
  discordRetryTimer = setTimeout(async () => {
    discordRetryTimer = null
    if (!isOpen.value || !isDiscordOauth.value) {
      stopDiscordAutoRetry()
      return
    }
    discordRetryCount += 1
    await refreshDiscordLive()
  }, DISCORD_AUTO_RETRY_MS)
}
/** Live probe of the Discord state (`status` action, launching/mutating nothing). */
const refreshDiscordLive = async () => {
  if (!isDiscordOauth.value) return
  discordChecking.value = true
  try {
    const res = await fetch(`${props.apiBase}/plugins/${encodeURIComponent(pluginId.value)}/key`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'status' }),
    })
    if (!res.ok) return
    const data = await res.json().catch(() => ({}))
    const st = (data as any)?.result?.status ?? (data as any)?.status
    if (st === 'connected' || st === 'discord-closed' || st === 'needs-auth' || st === 'token-expired' || st === 'not-configured' || st === 'authorized') {
      discordState.value = st
      if (st === 'connected') configured.value = true
      if (st === 'needs-auth' || st === 'token-expired' || st === 'not-configured') configured.value = false
    }
  } catch {
    /* no network/probe: the bundle state is kept */
  } finally {
    discordChecking.value = false
    afterDiscordProbe()
  }
}
/** Disconnect: deletes the local token (`discord.disconnect`) and returns to the "no token" state. */
const disconnectDiscord = async () => {
  if (!isDiscordOauth.value || discordDisconnecting.value) return
  discordDisconnecting.value = true
  stopDiscordAutoRetry()
  try {
    const res = await fetch(`${props.apiBase}/plugins/${encodeURIComponent(pluginId.value)}/key`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'disconnect' }),
    })
    await res.json().catch(() => ({}))
    discordState.value = 'needs-auth'
    configured.value = false
    emit('saved', pluginId.value)
    await refreshDiscordLive()
    if (discordState.value !== 'needs-auth' && discordState.value !== 'not-configured') {
      discordState.value = 'needs-auth'
      configured.value = false
    }
  } catch {
    discordState.value = 'needs-auth'
    configured.value = false
  } finally {
    discordDisconnecting.value = false
  }
}

/** Calls an action of the open plugin via POST .../key (with params). */
const tuyaCall = async (action: string, params: Record<string, unknown> = {}): Promise<any> => {
  const res = await fetch(`${props.apiBase}/plugins/${encodeURIComponent(pluginId.value)}/key`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, params }),
  })
  const data = await res.json().catch(() => ({} as any))
  if (!res.ok || (data as any)?.success === false) {
    throw new Error((data as any)?.error ?? `HTTP ${res.status}`)
  }
  return (data as any)?.result ?? data
}

/** Re-reads the settings bundle (valid after linking/unlinking). */
const refreshTuyaBundle = async (): Promise<void> => {
  try {
    const loc2 = String(currentLocale.value || 'en').toLowerCase().startsWith('es') ? 'es' : 'en'
    const res = await fetch(`${props.apiBase}/plugins/${encodeURIComponent(pluginId.value)}/settings?locale=${loc2}`)
    if (!res.ok) return
    const data = await res.json().catch(() => ({} as any))
    schema.value = (data as any)?.schema ?? schema.value
    instructions.value = (data as any)?.instructions ?? instructions.value
    oauth.value = (data as any)?.oauth ?? oauth.value
    configured.value = !!(data as any)?.configured
    tuyaStatus.value = (data as any)?.tuyaStatus === 'linked' ? 'linked' : 'needs-auth'
    const uid = (data as any)?.values?.uid
    tuyaUid.value = typeof uid === 'string' && uid ? uid : null
    for (const [k, v] of Object.entries<any>((data as any)?.values ?? {})) {
      const prop = schema.value?.properties?.[k]
      form.value[k] = prop?.type === 'number' || prop?.type === 'integer' ? Number(v) : prop?.type === 'boolean' ? v === 'true' : v
    }
  } catch { /* view keeps the last known state */ }
}

const tuyaMakeQr = async () => {
  tuyaError.value = ''
  const code = String((form.value as any)?.userCode ?? '').trim()
  if (!code) {
    tuyaError.value = t('bd.tuyaQrMissingUserCode')
    return
  }
  tuyaBusy.value = true
  try {
    const r = await tuyaCall('login-qr', { userCode: code })
    const payload = String(r?.qrPayload ?? '')
    const token = String(r?.qrToken ?? '')
    if (!payload || !token) throw new Error('QR vacío')
    tuyaQrPayload.value = payload
    tuyaQrToken.value = token
  } catch (e) {
    tuyaError.value = e instanceof Error ? e.message : String(e)
  } finally {
    tuyaBusy.value = false
  }
}

const tuyaResetQr = () => {
  tuyaQrPayload.value = ''
  tuyaQrToken.value = ''
  tuyaError.value = ''
}

const tuyaConfirm = async () => {
  tuyaError.value = ''
  if (!tuyaQrToken.value) {
    tuyaError.value = t('bd.tuyaQrMissingUserCode')
    return
  }
  tuyaBusy.value = true
  try {
    await tuyaCall('login-confirm', { userCode: String((form.value as any)?.userCode ?? '').trim(), qrToken: tuyaQrToken.value })
    tuyaResetQr()
    await refreshTuyaBundle()
    emit('saved', pluginId.value)
    emit('notify', t('bd.pluginSettingsSaved'))
  } catch (e) {
    tuyaError.value = e instanceof Error ? e.message : String(e)
  } finally {
    tuyaBusy.value = false
  }
}

const tuyaUnlink = async () => {
  tuyaError.value = ''
  tuyaBusy.value = true
  try {
    await tuyaCall('login-unlink', {})
    tuyaResetQr()
    await refreshTuyaBundle()
    emit('saved', pluginId.value)
    emit('notify', t('bd.pluginSettingsSaved'))
  } catch (e) {
    tuyaError.value = e instanceof Error ? e.message : String(e)
  } finally {
    tuyaBusy.value = false
  }
}
const close = () => {
  const wasLoggingIn = loginTimer !== null
  const pid = pluginId.value
  loginGen += 1
  loginResolve?.()
  loginResolve = null
  stopLoginPoll()
  stopDiscordAutoRetry()
  loginBusy.value = false
  isOpen.value = false
  // If it closes mid-login, discard the pending so neither the
  // host nor the launcher open windows afterwards.
  if (wasLoggingIn && pid) {
    try {
      void fetch(`${props.apiBase}/plugins/${encodeURIComponent(pid)}/login-request`, {
        method: 'DELETE',
      })
    } catch {
      /* best-effort */
    }
  }
  dialog.value?.close()
}

/** OAuth login with no Client ID: asks the Electrobun host to open the Web Player. */
const stopLoginPoll = () => {
  if (loginTimer) {
    clearInterval(loginTimer)
    loginTimer = null
  }
}

/** Cancels a pending login: stops the poll, notifies the daemon and re-enables the button. */
const cancelLogin = async () => {
  loginGen += 1
  stopLoginPoll()
  loginResolve?.()
  loginResolve = null
  loginBusy.value = false
  loginError.value = ''
  try {
    await fetch(`${props.apiBase}/plugins/${encodeURIComponent(pluginId.value)}/login-request`, {
      method: 'DELETE',
    })
  } catch {
    /* best-effort: the pending expires on its own by TTL */
  }
}

const connectOAuth = async () => {
  loginError.value = ''
  loginBusy.value = true
  loginAuthorizeUrl.value = ''
  loginGen += 1
  try {
    const req = await fetch(`${props.apiBase}/plugins/${encodeURIComponent(pluginId.value)}/login-request`, {
      method: 'POST',
    })
    if (!req.ok) {
      const d = await req.json().catch(() => ({}))
      throw new Error(d.error ?? `HTTP ${req.status}`)
    }
    // Discord returns the authorization URL: open it for the explicit consent.
    try {
      const d = await req.json().catch(() => ({}))
      if (typeof d?.authorizeUrl === 'string' && d.authorizeUrl) {
        loginAuthorizeUrl.value = d.authorizeUrl
        try {
          window.open(d.authorizeUrl, '_blank', 'noopener')
        } catch {
          /* popup blocked: the visible link stays */
        }
      }
    } catch {
      /* no authorizeUrl (Spotify): the host opens the Web Player */
    }
    // The login window is opened by the launcher (bundeck-spotify-auth helper,
    // once per login-request). The web does NOT auto-open tabs: if the
    // helper is missing or the popup is blocked, the manual link stays visible.
    // Poll: the helper opens the window and the sniffer POSTs token-capture.
    const started = Date.now()
    const gen = loginGen
    await new Promise<void>((resolve, reject) => {
      stopLoginPoll()
      loginResolve = resolve
      loginTimer = setInterval(async () => {
        if (gen !== loginGen) {
          stopLoginPoll()
          loginResolve = null
          resolve()
          return
        }
        if (Date.now() - started > 5 * 60_000) {
          stopLoginPoll()
          loginResolve = null
          reject(new Error('timeout'))
          return
        }
        try {
          const loc2 = String(currentLocale.value || 'en').toLowerCase().startsWith('es') ? 'es' : 'en'
          const res = await fetch(`${props.apiBase}/plugins/${encodeURIComponent(pluginId.value)}/settings?locale=${loc2}`)
          if (!res.ok) return
          const data = await res.json()
          if (data?.configured) {
            stopLoginPoll()
            loginResolve = null
            // Refreshes the form with the captured values.
            schema.value = data.schema ?? schema.value
            instructions.value = data.instructions ?? instructions.value
            oauth.value = data.oauth ?? oauth.value
            configured.value = true
            const bs = (data as any)?.discordStatus
            if (bs === 'authorized' || bs === 'connected') discordState.value = 'authorized'
            for (const [k, v] of Object.entries<any>(data.values ?? {})) {
              const prop = schema.value?.properties?.[k]
              form.value[k] = prop?.type === 'number' || prop?.type === 'integer' ? Number(v) : prop?.type === 'boolean' ? v === 'true' : v
            }
            // Live confirm (connected vs discord-closed) after capture.
            await refreshDiscordLive()
            resolve()
          }
        } catch {
          /* retry */
        }
      }, 2000)
    })
    if (gen !== loginGen) return
    emit('saved', pluginId.value)
    emit('notify', t('bd.pluginSettingsSaved'))
  } catch (e) {
    loginError.value = String((e as Error)?.message ?? e)
  } finally {
    loginBusy.value = false
    stopLoginPoll()
  }
}

const save = async () => {
  saveError.value = ''
  saving.value = true
  try {
    // Normalizes: empty numbers -> '' (deletes), checkbox -> boolean.
    // ALL form keys are saved (including the dedicated
    // Discord section, which does not go through the `fields` generic loop).
    const values: Record<string, any> = {}
    const fieldByKey = new Map(fields.value.map((f) => [f.key, f]))
    for (const [k, v] of Object.entries(form.value)) {
      const f = fieldByKey.get(k)
      if (f && (f.type === 'number' || f.type === 'integer') && (v === undefined || v === null || v === '')) {
        values[k] = ''
        continue
      }
      if (v === undefined || v === null || v === '') values[k] = ''
      else values[k] = v
    }
    const res = await fetch(`${props.apiBase}/plugins/${encodeURIComponent(pluginId.value)}/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ values }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`)
    emit('saved', pluginId.value)
    emit('notify', t('bd.pluginSettingsSaved'))
    close()
  } catch (e) {
    saveError.value = String((e as Error)?.message ?? e)
  } finally {
    saving.value = false
  }
}

defineExpose({ show, close })
</script>
