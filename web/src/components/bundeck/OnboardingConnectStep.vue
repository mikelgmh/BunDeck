<template>
  <div class="bd-obw-connect" data-cy="bd-onboarding-connect-step">
    <p class="bd-obw-connect-hint">{{ t('bd.lanInviteHint') }}</p>

    <p v-if="status === 'loading'" class="bd-obw-connect-status" role="status" aria-live="polite" data-cy="bd-onboarding-connect-loading">
      {{ t('bd.onboardingConnectLoading') }}
    </p>

    <template v-else-if="status === 'ready' && url">
      <div class="bd-obw-connect-qrbox" role="img" :aria-label="t('bd.qrTitle')">
        <QrcodeVue :value="url" :size="240" level="M" render-as="svg" :margin="2" data-cy="bd-onboarding-connect-qr" />
      </div>
      <div class="bd-obw-connect-row">
        <label class="bd-obw-sr-only" for="bd-obw-connect-url">{{ t('bd.lanInviteLinkLabel') }}</label>
        <input
          id="bd-obw-connect-url"
          type="text"
          class="bd-inp bd-obw-connect-url"
          readonly
          :value="url"
          data-cy="bd-onboarding-connect-url"
          @focus="($event.target as HTMLInputElement).select()"
        />
        <button type="button" class="bd-btn" data-cy="bd-onboarding-connect-copy" @click="copyUrl">
          {{ copied ? t('bd.lanInviteCopied') : t('bd.copy') }}
        </button>
      </div>
      <p v-if="expired" class="bd-obw-connect-error" role="alert" data-cy="bd-onboarding-connect-expired">
        {{ t('bd.lanInviteExpired') }}
        <button type="button" class="bd-btn" data-cy="bd-onboarding-connect-regen" @click="load">
          {{ t('bd.lanInviteRegen') }}
        </button>
      </p>
    </template>

    <div v-else-if="status === 'error' && !showNetHelp" class="bd-obw-connect-status" data-cy="bd-onboarding-connect-error">
      <p class="bd-obw-connect-error" role="alert">{{ t('bd.onboardingConnectError') }}</p>
      <button type="button" class="bd-btn" data-cy="bd-onboarding-connect-retry" @click="load">
        {{ t('bd.catalogRetry') }}
      </button>
    </div>

    <section
      v-if="showNetHelp"
      class="bd-obw-nethelp"
      role="status"
      aria-live="polite"
      data-cy="bd-onboarding-connect-nethelp"
    >
      <h3 class="bd-obw-nethelp-title">{{ t(netHelpTitleKey) }}</h3>
      <ul v-if="netHelpCause === 'pending'" class="bd-obw-nethelp-list">
        <li>{{ t('bd.netHelpPendingNetwork') }}</li>
        <li>{{ t('bd.netHelpPendingLan') }}</li>
        <li>{{ t('bd.netHelpPendingFirewall') }}</li>
      </ul>
      <p v-else class="bd-obw-nethelp-body">{{ t(netHelpBodyKey) }}</p>
      <button type="button" class="bd-btn" data-cy="bd-onboarding-connect-nethelp-retry" @click="load">
        {{ t('bd.catalogRetry') }}
      </button>
    </section>

    <div class="bd-obw-connect-diag">
      <button type="button" class="bd-btn" data-cy="bd-onboarding-connect-diagnostic" @click="copyDiagnostic">
        {{ diagCopied ? t('bd.diagCopied') : t('bd.diagCopy') }}
      </button>
      <textarea
        v-if="diagFallback"
        ref="diagFallbackRef"
        class="bd-inp bd-obw-connect-diag-text"
        readonly
        :value="diagFallback"
        data-cy="bd-onboarding-connect-diag-fallback"
        @focus="($event.target as HTMLTextAreaElement).select()"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import QrcodeVue from 'qrcode.vue'
import { useI18nStore } from '../../composables/useI18n'
import {
  CONNECT_HELP_MS,
  fetchLanInvite,
  fetchLanInviteMeta,
  resolveLanNetworkUrl,
} from '../../utils/lanBaseUrl'
import { fetchAppVersion } from '../../utils/appVersion'
import { buildDiagnosticReport, copyTextWithFallback } from '../../utils/diagnostics'

/**
 * Paso connect (Fase 1, 1.4): el MISMO QR/enlace de invitación LAN que la
 * barra superior (QrDialog) — misma resolución de base LAN
 * (utils/lanBaseUrl.resolveLanNetworkUrl, extraída de QrDialog), mismo
 * endpoint POST /remote/lan-invite y mismo buildLanInviteUrl, así la URL
 * del wizard es exactamente la de la barra superior. "Hecho" es el
 * Continue/Finish del footer (este paso no aplica nada al salir).
 * La invitación se pide al activar el paso (y se regenera si caducó al
 * volver), no al abrir el wizard.
 */
const props = withDefaults(
  defineProps<{ apiBase?: string; active?: boolean; diagnosticPendingPluginIds?: string[] }>(),
  { apiBase: '', active: false, diagnosticPendingPluginIds: () => [] },
)

const { t } = useI18nStore()

const status = ref<'idle' | 'loading' | 'ready' | 'error'>('idle')
const url = ref('')
const expiresAt = ref(0)
const copied = ref(false)
const now = ref(Date.now())
let tick: number | null = null

const expired = computed(() => expiresAt.value > 0 && now.value >= expiresAt.value)

// NetHelp (4.4): causas reales del flujo LAN/invite + pendiente sin confirmar.
type NetHelpCause = 'pending' | 'hostOnly' | 'legacyDaemon' | 'rateLimited' | 'unreachable'
const netHelpCause = ref<NetHelpCause | null>(null)
const confirmed = ref(false)
const sawPresent = ref(false)
let helpTimer: ReturnType<typeof setTimeout> | null = null
let pollTimer: ReturnType<typeof setInterval> | null = null

const showNetHelp = computed(() => netHelpCause.value !== null)
const netHelpTitleKey = computed(() => {
  switch (netHelpCause.value) {
    case 'hostOnly': return 'bd.netHelpHostOnlyTitle'
    case 'legacyDaemon': return 'bd.netHelpLegacyTitle'
    case 'rateLimited': return 'bd.netHelpRateLimitedTitle'
    case 'unreachable': return 'bd.netHelpUnreachableTitle'
    default: return 'bd.netHelpPendingTitle'
  }
})
const netHelpBodyKey = computed(() => {
  switch (netHelpCause.value) {
    case 'hostOnly': return 'bd.netHelpHostOnlyBody'
    case 'legacyDaemon': return 'bd.netHelpLegacyBody'
    case 'rateLimited': return 'bd.netHelpRateLimitedBody'
    default: return 'bd.netHelpUnreachableBody'
  }
})

function stopHelpTimers() {
  if (helpTimer) clearTimeout(helpTimer)
  if (pollTimer) clearInterval(pollTimer)
  helpTimer = null
  pollTimer = null
}

function mapLoadError(e: unknown): NetHelpCause {
  const status = (e as any)?.status
  const msg = String((e as Error)?.message ?? e ?? '')
  if (status === 403 || msg.includes('LAN_HOST_ONLY')) return 'hostOnly'
  if (status === 404) return 'legacyDaemon'
  if (status === 429) return 'rateLimited'
  return 'unreachable'
}

async function pollConfirmation() {
  if (!props.active || status.value !== 'ready' || confirmed.value || expired.value) return
  try {
    const meta = await fetchLanInviteMeta(props.apiBase)
    if (meta.present) {
      sawPresent.value = true
      return
    }
    if (sawPresent.value && !expired.value) {
      // La invitación desapareció antes de caducar: el móvil la canjeó
      // (o el anfitrión la revocó); en ambos casos la ayuda ya no aplica.
      confirmed.value = true
      netHelpCause.value = null
      stopHelpTimers()
    }
  } catch { /* sondeo best-effort: el timeout de ayuda cubre el resto */ }
}

function startHelpTimers() {
  stopHelpTimers()
  if (!props.active || status.value !== 'ready' || confirmed.value || expired.value) return
  helpTimer = setTimeout(() => {
    if (props.active && status.value === 'ready' && !confirmed.value && !expired.value) {
      netHelpCause.value = 'pending'
    }
  }, CONNECT_HELP_MS)
  pollTimer = setInterval(() => {
    void pollConfirmation()
  }, 4000)
}

async function load() {
  stopHelpTimers()
  netHelpCause.value = null
  confirmed.value = false
  sawPresent.value = false
  if (!props.apiBase) {
    status.value = 'error'
    netHelpCause.value = 'unreachable'
    return
  }
  status.value = 'loading'
  copied.value = false
  try {
    const base = await resolveLanNetworkUrl()
    const invite = await fetchLanInvite(props.apiBase, base)
    url.value = invite.url
    expiresAt.value = invite.expiresAt
    status.value = invite.url ? 'ready' : 'error'
    if (!invite.url) {
      netHelpCause.value = 'unreachable'
      return
    }
    sawPresent.value = true
    startHelpTimers()
  } catch (e) {
    status.value = 'error'
    netHelpCause.value = mapLoadError(e)
  }
}

const copyUrl = async () => {
  try {
    await navigator.clipboard.writeText(url.value)
    copied.value = true
  } catch { /* noop */ }
}

// Diagnóstico copiable (4.3): mismo helper que Ajustes > Diagnósticos.
// Nunca lleva la URL del invite (solo su host LAN, sin query) ni valores.
const diagCopied = ref(false)
const diagFallback = ref('')
const diagFallbackRef = ref<HTMLTextAreaElement | null>(null)
let diagCopiedTimer: ReturnType<typeof setTimeout> | null = null

async function copyDiagnostic() {
  let lanHost: string | null = null
  try {
    if (url.value) lanHost = new URL(url.value).hostname || null
  } catch { lanHost = null }
  const version = props.apiBase ? await fetchAppVersion(props.apiBase) : null
  const report = buildDiagnosticReport({
    version,
    surface: 'onboarding-connect',
    path: typeof window !== 'undefined' ? window.location.pathname : null,
    apiBase: props.apiBase,
    lanIp: lanHost,
    online: typeof navigator !== 'undefined' ? navigator.onLine : null,
    onboarded: false,
    wizardCompleted: false,
    pendingPluginIds: props.diagnosticPendingPluginIds,
  })
  diagFallback.value = ''
  const ok = await copyTextWithFallback(report)
  if (ok) {
    diagCopied.value = true
    if (diagCopiedTimer) clearTimeout(diagCopiedTimer)
    diagCopiedTimer = setTimeout(() => {
      diagCopied.value = false
    }, 2000)
  } else {
    diagFallback.value = report
    void nextTick(() => {
      diagFallbackRef.value?.focus()
      diagFallbackRef.value?.select()
    })
  }
}

watch(
  () => props.active,
  (active) => {
    if (!active) {
      stopHelpTimers()
      return
    }
    if (status.value === 'idle' || expired.value) void load()
    else if (status.value === 'ready') startHelpTimers()
  },
  { immediate: true },
)

watch(expired, (isExpired) => {
  if (!isExpired) return
  stopHelpTimers()
  if (netHelpCause.value === 'pending') netHelpCause.value = null
})

watch(
  () => props.apiBase,
  () => {
    if (props.active && status.value === 'idle') void load()
  },
)

onMounted(() => {
  tick = window.setInterval(() => {
    now.value = Date.now()
  }, 1000)
})

onUnmounted(() => {
  if (tick !== null) window.clearInterval(tick)
  if (diagCopiedTimer) clearTimeout(diagCopiedTimer)
  stopHelpTimers()
})
</script>

<style scoped>
.bd-obw-connect {
  max-width: 480px;
}
.bd-obw-connect-hint {
  color: var(--bd-mu, #9aa0a8);
  line-height: 1.5;
  margin: 0 0 16px;
}
.bd-obw-connect-status {
  color: var(--bd-mu, #9aa0a8);
  line-height: 1.5;
}
.bd-obw-connect-qrbox {
  display: flex;
  justify-content: center;
  padding: 16px;
  border: 1px solid var(--bd-ln, #2f333a);
  border-radius: 16px;
  background: var(--bd-sf, #202226);
  margin-bottom: 12px;
  max-width: 320px;
}
.bd-obw-connect-row {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}
.bd-obw-connect-url {
  flex: 1;
  min-width: 0;
}
.bd-obw-connect-error {
  color: var(--bd-dng, #ec8e7e);
  line-height: 1.5;
  margin: 12px 0 0;
}
.bd-obw-nethelp {
  margin-top: 16px;
  border: 1px solid var(--bd-ln, #2f333a);
  border-radius: 14px;
  background: var(--bd-sf, #202226);
  padding: 14px 16px;
  max-width: 480px;
}
.bd-obw-nethelp-title {
  font-size: 15px;
  margin: 0 0 8px;
}
.bd-obw-nethelp-list,
.bd-obw-nethelp-body {
  color: var(--bd-mu, #9aa0a8);
  line-height: 1.5;
  margin: 0 0 12px;
  padding-left: 18px;
}
.bd-obw-nethelp-body {
  padding-left: 0;
}
.bd-obw-nethelp .bd-btn:focus-visible {
  outline: 2px solid var(--bd-ac, #e0a84a);
  outline-offset: 2px;
}
.bd-obw-connect-diag {
  margin-top: 16px;
  max-width: 480px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  align-items: flex-start;
}
.bd-obw-connect-diag-text {
  width: 100%;
  min-height: 140px;
  box-sizing: border-box;
  font-size: 12px;
}
.bd-obw-connect-row .bd-btn:focus-visible,
.bd-obw-connect-error .bd-btn:focus-visible {
  outline: 2px solid var(--bd-ac, #e0a84a);
  outline-offset: 2px;
}
.bd-obw-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
</style>
