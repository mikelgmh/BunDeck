<template>
  <div class="bd-ibody" data-cy="bd-encoder-inspector">
    <div class="bd-ih">
      <div class="bd-it">
        <p class="bd-mono bd-cap">{{ t('bd.encoderDial') }} {{ encoderIndex + 1 }}</p>
        <label class="bd-sr" for="bd-enc-label">{{ t('bd.encoderLabel') }}</label>
        <input
          type="text"
          id="bd-enc-label"
          class="bd-tin"
          data-cy="bd-encoder-label"
          :value="data?.label ?? ''"
          maxlength="40"
          :placeholder="t('bd.encoderLabel')"
          @input="emitUpdate({ ...data, label: ($event.target as HTMLInputElement).value })"
        />
      </div>
    </div>

    <!-- Subtabs del gesto: giro antihorario / pulsar / giro horario.
         Pulsar se despliega en sus subtipos como en las teclas. -->
    <div class="bd-itabs" role="tablist" :aria-label="t('bd.encoderDial')">
      <button
        role="tab"
        data-cy="bd-encoder-tab-ccw"
        :aria-selected="gesture === 'ccw'"
        @click="gesture = 'ccw'"
      >
        {{ t('bd.encoderCcw') }} <span class="bd-cnt">{{ encoderListFor(data, 'ccw').length }}</span>
      </button>
      <button
        role="tab"
        data-cy="bd-encoder-tab-push"
        :aria-selected="gesture === 'push'"
        @click="gesture = 'push'"
      >
        {{ t('bd.encoderPush') }} <span class="bd-cnt">{{ pushTotal }}</span>
      </button>
      <button
        role="tab"
        data-cy="bd-encoder-tab-cw"
        :aria-selected="gesture === 'cw'"
        @click="gesture = 'cw'"
      >
        {{ t('bd.encoderCw') }} <span class="bd-cnt">{{ encoderListFor(data, 'cw').length }}</span>
      </button>
      <!-- Tira táctil (item 233): solo modelos con tira (+ / + XL). -->
      <button
        v-if="hasTouchStrip"
        role="tab"
        data-cy="bd-encoder-tab-strip"
        :aria-selected="gesture === 'strip'"
        @click="gesture = 'strip'"
      >
        {{ t('bd.encoderStrip') }} <span class="bd-cnt">{{ stripTotal }}</span>
      </button>
    </div>

    <div v-if="gesture === 'strip' && hasTouchStrip" class="bd-kinds" role="tablist" :aria-label="t('bd.encoderStrip')" style="margin: 12px 0">
      <button
        v-for="k in stripKinds"
        :key="k"
        type="button"
        role="tab"
        :data-cy="`bd-encoder-strip-kind-${k}`"
        :aria-selected="stripKind === k"
        :aria-pressed="stripKind === k"
        @click="stripKind = k"
      >
        {{ t(stripKindLabel[k]) }} <span class="bd-cnt">{{ encoderListFor(data, k).length }}</span>
      </button>
    </div>

    <!-- Feedback del segmento (item 233): título + valor con preview. -->
    <div v-if="hasTouchStrip && gesture === 'strip'" data-cy="bd-encoder-strip-feedback">
      <div class="bd-strip-preview" data-cy="bd-encoder-strip-preview" aria-hidden="true">
        <span class="bd-strip-preview-title">{{ stripPreviewTitle }}</span>
        <span class="bd-strip-preview-value">{{ stripPreviewValue }}</span>
        <span v-if="stripPreviewPercent" class="bd-strip-preview-bar"><i :style="{ width: `${stripPreviewPercent}%` }"></i></span>
      </div>
      <label class="bd-sr" for="bd-enc-strip-title">{{ t('bd.encoderStripTitleTemplate') }}</label>
      <input
        type="text"
        id="bd-enc-strip-title"
        class="bd-tin"
        data-cy="bd-encoder-strip-title-template"
        :value="data?.feedback?.titleTemplate ?? ''"
        maxlength="80"
        :placeholder="t('bd.encoderStripTitleTemplate')"
        @input="updFeedback({ titleTemplate: ($event.target as HTMLInputElement).value })"
      />
      <label class="bd-sr" for="bd-enc-strip-valuevar">{{ t('bd.encoderStripValueVar') }}</label>
      <input
        type="text"
        id="bd-enc-strip-valuevar"
        class="bd-tin"
        data-cy="bd-encoder-strip-value-var"
        :value="data?.feedback?.valueVar ?? ''"
        maxlength="40"
        :placeholder="t('bd.encoderStripValueVar')"
        @input="updFeedback({ valueVar: ($event.target as HTMLInputElement).value })"
      />
      <select
        class="bd-tin"
        data-cy="bd-encoder-strip-format"
        :value="data?.feedback?.format ?? ''"
        :aria-label="t('bd.encoderStripFormat')"
        @change="updFeedback({ format: ($event.target as HTMLSelectElement).value })"
      >
        <option value="">{{ t('bd.encoderStripFormatRaw') }}</option>
        <option value="percent">{{ t('bd.encoderStripFormatPercent') }}</option>
      </select>
    </div>

    <div v-if="gesture === 'push'" class="bd-kinds" role="tablist" :aria-label="t('bd.pressKind')" style="margin: 12px 0">
      <button
        v-for="k in pushKinds"
        :key="k"
        type="button"
        role="tab"
        :data-cy="`bd-encoder-push-kind-${k}`"
        :aria-selected="pushKind === k"
        :aria-pressed="pushKind === k"
        @click="pushKind = k"
      >
        {{ t(pushKindLabel[k]) }} <span class="bd-cnt">{{ encoderListFor(data, `push:${k}`).length }}</span>
      </button>
    </div>

    <p class="bd-hint" style="margin: 12px 0">{{ t(pushKindTipKey) }}</p>

    <ol v-if="activeList.length" class="bd-al">
      <li v-for="(action, i) in activeList" :key="action.id ?? i">
        <div class="bd-ac" data-cy="bd-encoder-action-row">
          <ActionCard
            :action="action"
            :index="i"
            :plugins="plugins"
            :available-pages="availablePages"
            :api-base="props.apiBase"
            :start-collapsed="activeList.length > 4"
            @update-param="(idx, k, v) => updParam(idx, k, v)"
            @update-params="(idx, p) => updParams(idx, p)"
            @remove="(idx) => rmAction(idx)"
            @test="(idx) => emit('test-action', activeKey, idx)"
            @toggle-enabled="(idx) => toggleEnabled(idx)"
            @open-plugin-settings="(pluginId) => emit('open-plugin-settings', pluginId)"
          />
        </div>
      </li>
    </ol>
    <p v-else class="bd-hint">{{ t('bd.encoderNoActions') }}</p>

    <button class="bd-btn bd-wide" data-cy="bd-encoder-add-action" @click="emit('open-palette', `encoder:${activeKey}`)">
      <Plus :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.addAction') }}<kbd class="bd-kbd">Ctrl K</kbd>
    </button>

    <div style="margin-top: 12px">
      <button
        class="bd-btn bd-pri"
        data-cy="bd-encoder-test"
        :disabled="!activeList.length"
        @click="emit('test', activeKey)"
      >
        <Play :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.pressKey') }}
      </button>
      <p
        v-if="testResult && testResult.key === activeKey"
        class="bd-hint"
        :class="{ 'bd-err': !testResult.ok }"
        data-cy="bd-encoder-test-result"
        role="status"
      >{{ testResult.text }}</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { Plus, Play } from 'lucide-vue-next'
import ActionCard from './ActionCard.vue'
import { useI18nStore } from '../../composables/useI18n'
import {
  encoderListFor,
  setEncoderList,
  type EncoderDataShape,
  type EncoderPushKind,
  type EncoderStripKind,
  type EncoderTabKey,
} from '../../composables/useEncoders'

const { t } = useI18nStore()

interface Props {
  encoderIndex: number
  data: EncoderDataShape
  plugins: any[]
  availablePages: Array<{ id: string; name: string }>
  apiBase?: string
  /** El modelo trae tira táctil: subtabs de tira + feedback (item 233). */
  hasTouchStrip?: boolean
  /** Resultado del último "Probar" (lo ejecuta el padre por el camino del driver). */
  testResult?: { key: string; ok: boolean; text: string } | null
}

interface Emits {
  /** Data completa nueva (el padre persiste vía POST /api/v1/encoders). */
  (e: 'update', data: EncoderDataShape): void
  (e: 'open-palette', path: string): void
  /** Probar el gesto activo una vez (clave de subtab). */
  (e: 'test', key: EncoderTabKey): void
  /** Probar una sola fila de la lista activa. */
  (e: 'test-action', key: EncoderTabKey, index: number): void
  (e: 'open-plugin-settings', pluginId: string): void
}

const props = withDefaults(defineProps<Props>(), { apiBase: '', testResult: null, hasTouchStrip: false })
const emit = defineEmits<Emits>()

type Gesture = 'ccw' | 'push' | 'cw' | 'strip'
const gesture = ref<Gesture>('cw')
const pushKinds: EncoderPushKind[] = ['short', 'double', 'triple', 'long']
const pushKind = ref<EncoderPushKind>('short')
const pushKindLabel: Record<EncoderPushKind, string> = {
  short: 'bd.pressClick',
  double: 'bd.pressDouble',
  triple: 'bd.pressTriple',
  long: 'bd.pressLong',
}
const pushKindTip: Record<EncoderPushKind, string> = {
  short: 'bd.pressTipClick',
  double: 'bd.pressTipDouble',
  triple: 'bd.pressTipTriple',
  long: 'bd.pressTipLong',
}

const stripKinds: EncoderStripKind[] = ['touch', 'longTouch', 'swipe']
const stripKind = ref<EncoderStripKind>('touch')
const stripKindLabel: Record<EncoderStripKind, string> = {
  touch: 'bd.encoderTouch',
  longTouch: 'bd.encoderLongTouch',
  swipe: 'bd.encoderSwipe',
}
const stripKindTip: Record<EncoderStripKind, string> = {
  touch: 'bd.encoderTouchHint',
  longTouch: 'bd.encoderLongTouchHint',
  swipe: 'bd.encoderSwipeHint',
}

const activeKey = computed<EncoderTabKey>(() =>
  gesture.value === 'push'
    ? `push:${pushKind.value}`
    : gesture.value === 'strip'
      ? stripKind.value
      : gesture.value,
)
const activeList = computed<any[]>(() => encoderListFor(props.data, activeKey.value))
const pushTotal = computed(() =>
  pushKinds.reduce((n, k) => n + encoderListFor(props.data, `push:${k}`).length, 0),
)
const stripTotal = computed(() =>
  stripKinds.reduce((n, k) => n + encoderListFor(props.data, k).length, 0),
)
const pushKindTipKey = computed(() =>
  gesture.value === 'push'
    ? pushKindTip[pushKind.value]
    : gesture.value === 'strip'
      ? stripKindTip[stripKind.value]
      : 'bd.encoderRotateHint',
)
const stripPreviewTitle = computed(() => {
  const tpl = String(props.data?.feedback?.titleTemplate ?? '').trim()
  if (tpl) return tpl
  const label = String(props.data?.label ?? '').trim()
  return label || `${t('bd.encoderDial')} ${props.encoderIndex + 1}`
})
const stripPreviewValue = computed(() => {
  const v = String(props.data?.feedback?.valueVar ?? '').trim().replace(/^vars\./, '')
  return v ? `{{${v}}}` : ''
})
/** Mini-barra del preview: solo con formato percent (valor 50% de muestra). */
const stripPreviewPercent = computed(() => {
  const f = String(props.data?.feedback?.format ?? '').toLowerCase()
  return f === 'percent' || f === 'pct' ? 50 : 0
})
const updFeedback = (patch: Partial<NonNullable<EncoderDataShape['feedback']>>) => {
  emitUpdate({
    ...props.data,
    feedback: { ...(props.data?.feedback ?? {}), ...patch },
  })
}

const emitUpdate = (data: EncoderDataShape) => emit('update', data)
const setList = (list: any[]) => emitUpdate(setEncoderList(props.data, activeKey.value, list))
const rmAction = (i: number) => setList(activeList.value.filter((_, j) => j !== i))
const toggleEnabled = (i: number) => {
  const list = [...activeList.value]
  if (!list[i]) return
  const cur = (list[i] as any)?.enabled !== false
  list[i] = { ...list[i], enabled: cur ? false : true }
  setList(list)
}
const updParam = (i: number, k: string, v: any) => {
  const list = [...activeList.value]
  if (!list[i]) return
  list[i] = { ...list[i], parameters: { ...(list[i]?.parameters ?? {}), [k]: v } }
  setList(list)
}
const updParams = (i: number, params: Record<string, any>) => {
  const list = [...activeList.value]
  if (!list[i]) return
  list[i] = { ...list[i], parameters: { ...(list[i]?.parameters ?? {}), ...(params ?? {}) } }
  setList(list)
}
</script>
