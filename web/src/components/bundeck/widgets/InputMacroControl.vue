<template>
  <section class="input-macro" aria-label="Input macro" data-cy="widget-input-macro">
    <header>
      <span class="eyebrow"><Keyboard :size="15" aria-hidden="true" /> {{ copy.heading }}</span>
      <span class="mode">{{ statusLabel }}</span>
    </header>

    <div v-if="fetching && !loaded" class="state" role="status">
      <LoaderCircle class="spin" :size="18" aria-hidden="true" /> {{ copy.loading }}
    </div>
    <div v-else-if="error && !hasData" class="state error" role="alert" :title="error">
      <TriangleAlert :size="18" aria-hidden="true" />
      <span>{{ error }}</span>
    </div>
    <template v-else>
      <p v-if="needsPermissionHint" class="note warn" :title="capabilities?.recordHint">{{ capabilities?.recordHint }}</p>
      <p v-if="cannotPlayHint" class="note error" role="alert">{{ capabilities?.playHint }}</p>

      <!-- Recorder: record button with live counter -->
      <div class="recorder">
        <input
          v-model="recordName"
          class="name-input"
          :placeholder="copy.namePlaceholder"
          :disabled="readonly || recording.recording"
          data-cy="im-name"
          maxlength="80"
        />
        <button
          v-if="!recording.recording"
          type="button"
          class="rec"
          :disabled="busy || readonly || !canRecord"
          :title="canRecord ? copy.record : recordBlockedHint"
          @click="startRecording"
          data-cy="im-record"
        >
          <CircleDot :size="15" aria-hidden="true" /> {{ copy.record }}
        </button>
        <button
          v-else
          type="button"
          class="stop-rec"
          :disabled="busy || readonly"
          @click="stopRecording"
          data-cy="im-stop-record"
        >
          <Square :size="14" aria-hidden="true" /> {{ copy.stopRecord }}
        </button>
        <strong v-if="recording.recording" class="counter" data-cy="im-counter" aria-live="polite">{{ counterText }}</strong>
      </div>

      <!-- Macro list with rename + delete -->
      <ul v-if="macros.length" class="macro-list" data-cy="im-list">
        <li v-for="m in macros" :key="m.id" class="macro-row" :data-cy="`im-row-${m.id}`">
          <div class="macro-meta">
            <template v-if="editingId === m.id">
              <input
                v-model="editingDraft"
                class="name-input"
                :disabled="busy"
                :data-cy="`im-rename-input-${m.id}`"
                maxlength="80"
                @keyup.enter="saveRename(m.id)"
                @keyup.escape="cancelRename"
              />
            </template>
            <template v-else>
              <b class="macro-name">{{ m.name }}</b>
              <span class="macro-sub">{{ m.eventCount }} {{ copy.events }} · {{ formatMs(m.durationMs) }}</span>
            </template>
          </div>
          <div class="row-actions">
            <template v-if="editingId === m.id">
              <button type="button" :disabled="busy" :title="copy.save" @click="saveRename(m.id)" :data-cy="`im-rename-save-${m.id}`"><Check :size="14" aria-hidden="true" /></button>
              <button type="button" :disabled="busy" :title="copy.cancel" @click="cancelRename" :data-cy="`im-rename-cancel-${m.id}`"><X :size="14" aria-hidden="true" /></button>
            </template>
            <template v-else>
              <button
                type="button"
                :disabled="busy || readonly || playing || !canPlay"
                :title="copy.play"
                :aria-label="`${copy.play} ${m.name}`"
                @click="playMacro(m.id)"
                :data-cy="`im-play-${m.id}`"
              ><Play :size="14" aria-hidden="true" /></button>
              <button
                type="button"
                :disabled="busy || readonly"
                :title="copy.rename"
                :aria-label="`${copy.rename} ${m.name}`"
                @click="beginRename(m)"
                :data-cy="`im-rename-${m.id}`"
              ><Pencil :size="14" aria-hidden="true" /></button>
              <button
                type="button"
                :disabled="busy || readonly"
                :title="copy.delete"
                :aria-label="`${copy.delete} ${m.name}`"
                @click="deleteMacro(m.id)"
                :data-cy="`im-delete-${m.id}`"
              ><Trash2 :size="14" aria-hidden="true" /></button>
            </template>
          </div>
        </li>
      </ul>
      <p v-else class="note">{{ copy.empty }}</p>

      <!-- Playback options: speed + repetitions -->
      <div class="playback">
        <label>
          <span>{{ copy.speed }}</span>
          <input
            v-model.number="speed"
            type="number"
            min="0.25"
            max="4"
            step="0.25"
            :disabled="readonly"
            data-cy="im-speed"
          />
        </label>
        <label>
          <span>{{ copy.reps }}</span>
          <input
            v-model.number="reps"
            type="number"
            min="1"
            max="100"
            step="1"
            :disabled="readonly"
            data-cy="im-reps"
          />
        </label>
        <button v-if="playing" type="button" class="stop" :disabled="busy" @click="stopPlayback" data-cy="im-stop-play">
          <Square :size="14" aria-hidden="true" /> {{ copy.stopPlay }}
        </button>
      </div>

      <p v-if="error" class="note error" role="alert">{{ error }}</p>
      <p v-if="notice" class="note ok" role="status">{{ notice }}</p>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { Check, CircleDot, Keyboard, LoaderCircle, Pencil, Play, Square, Trash2, TriangleAlert, X } from 'lucide-vue-next'
import { executeWidgetAction } from '../../../composables/useWidgetAction'
import { useI18nStore } from '../../../composables/useI18n'

type WidgetAction = { type: string; parameters: Record<string, any> }
const props = withDefaults(defineProps<{
  action: WidgetAction
  apiBase: string
  label?: string
  readonly?: boolean
  position?: number | null
}>(), { label: '', readonly: false, position: null })

const { currentLocale } = useI18nStore()
const spanish = computed(() => String(currentLocale.value || 'es').toLowerCase().startsWith('es'))
const copy = computed(() => spanish.value
  ? {
    heading: 'MACRO DE ENTRADA', loading: 'Cargando macros…', idle: 'Lista', recording: 'Grabando', playing: 'Reproduciendo',
    record: 'Grabar', stopRecord: 'Detener', stopPlay: 'Detener', play: 'Reproducir', rename: 'Renombrar',
    delete: 'Eliminar', save: 'Guardar', cancel: 'Cancelar', speed: 'Velocidad', reps: 'Repeticiones',
    namePlaceholder: 'Nombre de la macro…', empty: 'Sin macros: graba la primera con el botón Grabar.',
    events: 'eventos', recordBlocked: 'Grabación no disponible en este sistema.',
  }
  : {
    heading: 'INPUT MACRO', loading: 'Loading macros…', idle: 'Ready', recording: 'Recording', playing: 'Playing',
    record: 'Record', stopRecord: 'Stop', stopPlay: 'Stop', play: 'Play', rename: 'Rename',
    delete: 'Delete', save: 'Save', cancel: 'Cancel', speed: 'Speed', reps: 'Repetitions',
    namePlaceholder: 'Macro name…', empty: 'No macros yet: record the first one with Record.',
    events: 'events', recordBlocked: 'Recording is unavailable on this system.',
  })

interface MacroSummary { id: string; name: string; createdAt: number; updatedAt: number; durationMs: number; eventCount: number }
const macros = ref<MacroSummary[]>([])
const recording = ref<{ recording: boolean; name: string | null; startedAt: number | null; elapsedMs: number; eventCount: number }>(
  { recording: false, name: null, startedAt: null, elapsedMs: 0, eventCount: 0 },
)
const playing = ref(false)
const capabilities = ref<{ canRecord: boolean; canPlay: boolean; needsPermission: boolean; recordHint: string; playHint: string } | null>(null)
const recordName = ref('')
const speed = ref(1)
const reps = ref(1)
const editingId = ref<string | null>(null)
const editingDraft = ref('')
const busy = ref(false)
const fetching = ref(false)
const loaded = ref(false)
const hasData = ref(false)
const error = ref('')
const notice = ref('')
const now = ref(Date.now())
let pollTimer: ReturnType<typeof setInterval> | undefined
let clockTimer: ReturnType<typeof setInterval> | undefined

function actionType(name: string) {
  return `${props.action.type.split('.')[0] || 'input-macro'}.${name}`
}

const statusLabel = computed(() => {
  if (recording.value.recording) return copy.value.recording
  if (playing.value) return copy.value.playing
  return copy.value.idle
})

const canRecord = computed(() => capabilities.value?.canRecord !== false)
const canPlay = computed(() => capabilities.value?.canPlay !== false)
const recordBlockedHint = computed(() => capabilities.value?.recordHint || copy.value.recordBlocked)
const needsPermissionHint = computed(() => !!capabilities.value?.needsPermission && !!capabilities.value?.recordHint)
const cannotPlayHint = computed(() => !!capabilities.value && !capabilities.value.canPlay)
const counterText = computed(() => {
  const elapsed = recording.value.startedAt ? Math.max(0, now.value - recording.value.startedAt) : recording.value.elapsedMs
  return `${formatMs(elapsed)} · ${recording.value.eventCount}`
})

function formatMs(ms: number): string {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000))
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

async function refresh() {
  if (fetching.value) return
  fetching.value = true
  try {
    const data = await executeWidgetAction(props.apiBase, actionType('list'), {})
    macros.value = Array.isArray(data?.macros) ? data.macros : []
    if (data?.recording) recording.value = data.recording
    playing.value = !!data?.playing
    if (data?.capabilities) capabilities.value = data.capabilities
    // Do not clobber a fresh local name while the user types it.
    error.value = ''
    hasData.value = true
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    loaded.value = true
    fetching.value = false
  }
}

async function startRecording() {
  if (busy.value || props.readonly) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await executeWidgetAction(props.apiBase, actionType('record-start'), { name: recordName.value })
    recordName.value = ''
    await refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = false
  }
}

async function stopRecording() {
  if (busy.value || props.readonly) return
  busy.value = true
  error.value = ''
  try {
    const out = await executeWidgetAction(props.apiBase, actionType('record-stop'), {})
    if (out?.warning) notice.value = String(out.warning)
    await refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = false
  }
}

async function playMacro(macroId: string) {
  if (busy.value || props.readonly) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await executeWidgetAction(props.apiBase, actionType('play'), {
      macroId,
      speed: Number(speed.value) || 1,
      repetitions: Math.floor(Number(reps.value) || 1),
    })
    await refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = false
  }
}

async function stopPlayback() {
  if (busy.value) return
  busy.value = true
  try {
    await executeWidgetAction(props.apiBase, actionType('stop'), {})
    await refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = false
  }
}

function beginRename(m: MacroSummary) {
  editingId.value = m.id
  editingDraft.value = m.name
}

function cancelRename() {
  editingId.value = null
  editingDraft.value = ''
}

async function saveRename(macroId: string) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await executeWidgetAction(props.apiBase, actionType('rename'), { macroId, name: editingDraft.value })
    cancelRename()
    await refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = false
  }
}

async function deleteMacro(macroId: string) {
  if (busy.value || props.readonly) return
  busy.value = true
  error.value = ''
  try {
    await executeWidgetAction(props.apiBase, actionType('delete'), { macroId })
    await refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = false
  }
}

onMounted(() => {
  void refresh()
  pollTimer = setInterval(() => void refresh(), 2000)
  clockTimer = setInterval(() => { now.value = Date.now() }, 500)
})
onUnmounted(() => {
  if (pollTimer) clearInterval(pollTimer)
  if (clockTimer) clearInterval(clockTimer)
})
</script>

<style scoped>
.input-macro { box-sizing: border-box; display: flex; flex-direction: column; gap: 8px; width: 100%; height: 100%; min-width: 0; min-height: 0; padding: clamp(10px, 4cqi, 18px); overflow: hidden auto; color: var(--bd-ink, #ece8df); background: var(--bd-sf, #191a1d); border: 1px solid var(--bd-ln, #34363b); border-radius: var(--bd-rk, 14px); container-type: size; container-name: input-macro; position: relative; }
header { display: flex; align-items: center; justify-content: space-between; width: 100%; gap: 8px; flex: none; }
.eyebrow { display: inline-flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; color: var(--bd-ac, #e4b85e); font-size: 10px; font-weight: 700; letter-spacing: .08em; text-overflow: ellipsis; white-space: nowrap; }
.mode { flex: none; color: var(--bd-mu, #999da5); font-size: 11px; }
.state { display: flex; flex: 1; align-items: center; justify-content: center; gap: 8px; min-height: 0; color: var(--bd-mu, #999da5); font-size: 13px; }
.error { color: var(--bd-danger, #e56b6f); }
.warn { color: var(--bd-warn, #e4b85e); }
.ok { color: var(--bd-ok, #69b982); }
.note { flex: none; margin: 0; font-size: 11px; line-height: 1.4; }
.spin { animation: im-spin 1s linear infinite; }
@keyframes im-spin { to { transform: rotate(360deg); } }
.recorder { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; flex: none; }
.name-input { flex: 1 1 110px; min-width: 0; height: 32px; padding: 0 8px; color: var(--bd-ink, #ece8df); background: var(--bd-bg, #242629); border: 1px solid var(--bd-ln, #3b3d40); border-radius: 8px; font: inherit; font-size: 12px; }
.counter { color: var(--bd-danger, #e56b6f); font-family: var(--bd-mono, ui-monospace, monospace); font-size: 13px; font-variant-numeric: tabular-nums; }
button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-width: 34px; min-height: 32px; padding: 0 11px; color: var(--bd-ink, #ece8df); background: transparent; border: 1px solid var(--bd-ln, #34363b); border-radius: 9px; font: inherit; font-size: 12px; font-weight: 600; cursor: pointer; }
button:hover:not(:disabled) { border-color: var(--bd-ac, #e4b85e); }
button:focus-visible, .name-input:focus-visible { outline: 2px solid var(--bd-ac, #e4b85e); outline-offset: 2px; }
button:disabled { opacity: .45; cursor: not-allowed; }
.rec { color: var(--bd-bg-ink, #171819); background: var(--bd-danger, #e56b6f); border-color: var(--bd-danger, #e56b6f); }
.macro-list { display: flex; flex-direction: column; gap: 6px; margin: 0; padding: 0; list-style: none; overflow: hidden auto; }
.macro-row { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border: 1px solid var(--bd-ln, #34363b); border-radius: 9px; }
.macro-meta { display: flex; flex: 1; flex-direction: column; min-width: 0; gap: 2px; }
.macro-name { overflow: hidden; font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
.macro-sub { color: var(--bd-mu, #999da5); font-size: 11px; }
.row-actions { display: flex; flex: none; gap: 4px; }
.row-actions button { min-width: 30px; min-height: 30px; padding: 0 7px; }
.playback { display: flex; flex-wrap: wrap; align-items: end; gap: 7px; flex: none; }
.playback label { display: grid; flex: 1 1 80px; gap: 3px; color: var(--bd-mu, #999da5); font-size: 11px; }
.playback input { width: 100%; height: 30px; padding: 0 7px; color: var(--bd-ink, #ece8df); background: var(--bd-bg, #242629); border: 1px solid var(--bd-ln, #3b3d40); border-radius: 8px; font: inherit; font-size: 12px; }
</style>
