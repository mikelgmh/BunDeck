<template>
  <section class="tuya-login" :aria-label="label || copy.rootLabel" data-cy="widget-tuya-login">
    <div class="tuya-body">
      <header class="tuya-heading">
        <span class="icon-badge">
          <QrCode :size="19" aria-hidden="true" />
        </span>
        <div class="head-text">
          <strong>{{ label || copy.title }}</strong>
          <span class="subtitle">{{ subtitle }}</span>
        </div>
      </header>

      <!-- Paso 1: código de usuario + generar QR. -->
      <template v-if="phase === 'idle'">
        <label class="field only-m-plus">
          <span>{{ copy.userCode }}</span>
          <input
            v-model="userCode"
            type="text"
            autocomplete="off"
            spellcheck="false"
            :disabled="readonly || busy"
            :placeholder="copy.userCodePlaceholder"
            :aria-label="copy.userCode"
          />
        </label>
        <p class="hint only-m-plus">{{ copy.userCodeHint }}</p>
        <button class="action-button" type="button" :disabled="readonly || busy" @click="generateQr">
          <QrCode :size="16" aria-hidden="true" /> <span class="lbl">{{ busy ? copy.sending : copy.generateQr }}</span>
        </button>
      </template>

      <!-- Paso 2: QR para escanear con la app + confirmar. -->
      <template v-else-if="phase === 'qr'">
        <div class="qr-wrap">
          <QrcodeVue :value="qrPayload" :size="qrSize" level="M" render-as="svg" :margin="2" />
        </div>
        <p class="hint">{{ copy.scanHint }}</p>
        <div class="button-row">
          <button class="action-button" type="button" :disabled="readonly || busy" @click="confirm">
            <Check :size="16" aria-hidden="true" /> <span class="lbl">{{ busy ? copy.sending : copy.scanned }}</span>
          </button>
          <button class="ghost-button" type="button" :disabled="busy" @click="reset">
            <span class="lbl">{{ copy.newQr }}</span>
          </button>
        </div>
      </template>

      <!-- Vinculado: estado + desvincular. -->
      <template v-else>
        <p class="success" role="status"><Check :size="16" aria-hidden="true" /> {{ copy.linked }}</p>
        <button class="ghost-button" type="button" :disabled="readonly || busy" @click="unlink">
          <span class="lbl">{{ copy.unlink }}</span>
        </button>
      </template>

      <p v-if="message && !error" class="feedback" role="status">{{ message }}</p>
      <p v-if="error" class="feedback error" role="alert">{{ error }}</p>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue'
import { QrCode, Check } from 'lucide-vue-next'
import QrcodeVue from 'qrcode.vue'
import { useI18nStore } from '../../../composables/useI18n'
import { executeWidgetAction } from '../../../composables/useWidgetAction'

interface LoginAction {
  type: string
  parameters?: Record<string, any>
}

const props = withDefaults(defineProps<{
  action: LoginAction
  apiBase?: string
  label?: string
  readonly?: boolean
  position?: number | null
}>(), {
  apiBase: '',
  label: '',
  readonly: false,
  position: null,
})

const { currentLocale } = useI18nStore()

const copy = computed(() => currentLocale.value?.toLowerCase().startsWith('es') ? {
  rootLabel: 'Vinculación Tuya',
  title: 'Tuya',
  subtitleIdle: 'Vincula con la app',
  subtitleQr: 'Escanea con la app',
  subtitleDone: 'Vinculado',
  userCode: 'Código de usuario',
  userCodePlaceholder: 'Ej. eu1621…',
  userCodeHint: 'En la app: Ajustes → Cuenta y seguridad → Código de usuario.',
  generateQr: 'Generar QR',
  scanHint: 'Escanea con Tuya Smart / Smart Life y pulsa «Ya lo escaneé».',
  scanned: 'Ya lo escaneé',
  newQr: 'Nuevo QR',
  linked: 'Tuya vinculado',
  unlink: 'Desvincular',
  sending: 'Enviando…',
  confirmed: 'Sesión guardada',
  unlinked: 'Sesión borrada',
  failed: 'No se pudo completar',
} : {
  rootLabel: 'Tuya linking',
  title: 'Tuya',
  subtitleIdle: 'Link with the app',
  subtitleQr: 'Scan with the app',
  subtitleDone: 'Linked',
  userCode: 'User code',
  userCodePlaceholder: 'E.g. eu1621…',
  userCodeHint: 'In the app: Settings → Account and Security → User Code.',
  generateQr: 'Generate QR',
  scanHint: 'Scan with Tuya Smart / Smart Life, then press “I scanned it”.',
  scanned: 'I scanned it',
  newQr: 'New QR',
  linked: 'Tuya linked',
  unlink: 'Unlink',
  sending: 'Sending…',
  confirmed: 'Session stored',
  unlinked: 'Session cleared',
  failed: 'Could not complete',
})

type Phase = 'idle' | 'qr' | 'done'

const phase = ref<Phase>('idle')
const userCode = ref(String(props.action?.parameters?.userCode ?? ''))
const qrPayload = ref('')
const qrToken = ref('')
const busy = ref(false)
const error = ref('')
const message = ref('')

const subtitle = computed(() =>
  phase.value === 'qr' ? copy.value.subtitleQr : phase.value === 'done' ? copy.value.subtitleDone : copy.value.subtitleIdle,
)

/** QR legible en teclas pequeñas sin devorar la superficie. */
const qrSize = computed(() => 132)

function fail(cause: unknown) {
  error.value = cause instanceof Error && cause.message ? cause.message : copy.value.failed
}

async function generateQr() {
  error.value = ''
  message.value = ''
  const code = userCode.value.trim()
  if (!code) {
    error.value = copy.value.userCodeHint
    return
  }
  busy.value = true
  try {
    const res = await executeWidgetAction(props.apiBase, 'tuya.login-qr', { userCode: code })
    qrPayload.value = String(res?.qrPayload ?? '')
    qrToken.value = String(res?.qrToken ?? '')
    if (!qrPayload.value || !qrToken.value) throw new Error(copy.value.failed)
    phase.value = 'qr'
  } catch (cause) {
    fail(cause)
  } finally {
    busy.value = false
  }
}

async function confirm() {
  error.value = ''
  message.value = ''
  busy.value = true
  try {
    await executeWidgetAction(props.apiBase, 'tuya.login-confirm', { userCode: userCode.value.trim(), qrToken: qrToken.value })
    phase.value = 'done'
    message.value = copy.value.confirmed
  } catch (cause) {
    fail(cause)
  } finally {
    busy.value = false
  }
}

async function unlink() {
  error.value = ''
  message.value = ''
  busy.value = true
  try {
    await executeWidgetAction(props.apiBase, 'tuya.login-unlink', {})
    reset()
    message.value = copy.value.unlinked
  } catch (cause) {
    fail(cause)
  } finally {
    busy.value = false
  }
}

function reset() {
  phase.value = 'idle'
  qrPayload.value = ''
  qrToken.value = ''
  message.value = ''
  error.value = ''
}
</script>

<style scoped>
.tuya-login {
  display: grid;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  container-name: tuya-login;
  container-type: size;
}
.tuya-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  min-height: 0;
  overflow: hidden auto;
  padding: 8px;
}
.tuya-heading {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.icon-badge {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: 8px;
  background: color-mix(in srgb, currentColor 12%, transparent);
  flex: none;
}
.head-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.head-text strong {
  font-size: 13px;
  line-height: 1.2;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.subtitle {
  font-size: 11px;
  opacity: .65;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11px;
}
.field input {
  min-width: 0;
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, currentColor 22%, transparent);
  background: transparent;
  color: inherit;
  font-size: 13px;
}
.hint {
  margin: 0;
  font-size: 11px;
  line-height: 1.4;
  opacity: .7;
}
.qr-wrap {
  display: grid;
  place-items: center;
  padding: 6px;
  border-radius: 10px;
  background: #fff;
  align-self: center;
}
.action-button, .ghost-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 7px 10px;
  border-radius: 8px;
  font-size: 12px;
  cursor: pointer;
}
.action-button {
  border: none;
  background: color-mix(in srgb, currentColor 16%, transparent);
  color: inherit;
}
.ghost-button {
  border: 1px solid color-mix(in srgb, currentColor 22%, transparent);
  background: transparent;
  color: inherit;
}
.action-button:disabled, .ghost-button:disabled {
  cursor: not-allowed;
  opacity: .55;
}
.button-row {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.success {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: 13px;
}
.feedback {
  margin: 0;
  font-size: 11px;
  opacity: .8;
}
.feedback.error { opacity: 1; }
.only-m-plus { display: revert; }
@container tuya-login (max-width: 199px) {
  .only-m-plus { display: none; }
  .tuya-body { padding: 6px; }
}
</style>
