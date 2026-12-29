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

    <div v-else-if="status === 'error'" class="bd-obw-connect-status" data-cy="bd-onboarding-connect-error">
      <p class="bd-obw-connect-error" role="alert">{{ t('bd.onboardingConnectError') }}</p>
      <button type="button" class="bd-btn" data-cy="bd-onboarding-connect-retry" @click="load">
        {{ t('bd.catalogRetry') }}
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import QrcodeVue from 'qrcode.vue'
import { useI18nStore } from '../../composables/useI18n'
import { fetchLanInvite, resolveLanNetworkUrl } from '../../utils/lanBaseUrl'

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
  defineProps<{ apiBase?: string; active?: boolean }>(),
  { apiBase: '', active: false },
)

const { t } = useI18nStore()

const status = ref<'idle' | 'loading' | 'ready' | 'error'>('idle')
const url = ref('')
const expiresAt = ref(0)
const copied = ref(false)
const now = ref(Date.now())
let tick: number | null = null

const expired = computed(() => expiresAt.value > 0 && now.value >= expiresAt.value)

async function load() {
  if (!props.apiBase) {
    status.value = 'error'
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
  } catch {
    status.value = 'error'
  }
}

const copyUrl = async () => {
  try {
    await navigator.clipboard.writeText(url.value)
    copied.value = true
  } catch { /* noop */ }
}

watch(
  () => props.active,
  (active) => {
    if (!active) return
    if (status.value === 'idle' || expired.value) void load()
  },
  { immediate: true },
)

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
