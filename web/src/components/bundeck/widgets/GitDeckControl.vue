<template>
  <section
    class="gitdeck"
    aria-live="polite"
    :aria-label="copy.ariaLabel"
    :aria-busy="busy !== ''"
    data-cy="widget-git-deck"
  >
    <NeedsConfig
      v-if="!isConfigured"
      :action-type="props.action.type"
      :position="props.position"
    />

    <header class="head">
      <span class="eyebrow"><GitBranch :size="15" aria-hidden="true" />{{ label || copy.title }}</span>
      <button
        class="quiet"
        type="button"
        :aria-label="copy.refresh"
        :title="copy.refresh"
        :disabled="busy !== '' || readonly"
        data-cy="git-refresh"
        @click="load"
      >
        <RefreshCw :size="14" :class="{ spin: busy !== '' }" aria-hidden="true" />
      </button>
    </header>

    <div v-if="busy && !loaded" class="state" role="status">
      <LoaderCircle class="spin" :size="18" aria-hidden="true" /> {{ copy.checking }}
    </div>
    <div v-else-if="error && !loaded" class="state error" role="alert" :title="error">
      <TriangleAlert :size="18" aria-hidden="true" />
      <p><span class="err-short">{{ copy.failedShort }}</span><span class="err-full">{{ error }}</span></p>
      <button class="quiet" type="button" :disabled="busy !== '' || readonly" @click="load">{{ copy.tryAgain }}</button>
    </div>
    <template v-else>
      <div class="branch-row">
        <Marquee class="branch" :text="status?.branch || copy.noBranch" />
        <span class="badge" :data-state="status?.dirty ? 'dirty' : 'clean'">{{ status?.dirty ? copy.dirty : copy.clean }}</span>
      </div>
      <p v-if="status" class="summary" :title="status.diffSummary">{{ status.diffSummary }}</p>
      <p v-if="syncText" class="sync">{{ syncText }}</p>

      <div v-if="!showCommit && !showSwitch" class="actions">
        <button class="primary" type="button" :disabled="busy !== '' || readonly || !status?.dirty" data-cy="git-commit-open" @click="showCommit = true">
          <Check :size="14" aria-hidden="true" /> {{ copy.commit }}
        </button>
        <button class="quiet" type="button" :disabled="busy !== '' || readonly" data-cy="git-push" :aria-label="copy.push" :title="copy.push" @click="push">
          <Upload :size="14" aria-hidden="true" />
        </button>
        <button class="quiet" type="button" :disabled="busy !== '' || readonly" data-cy="git-pull" :aria-label="copy.pull" :title="copy.pull" @click="pull">
          <Download :size="14" aria-hidden="true" />
        </button>
        <button class="quiet" type="button" :disabled="busy !== '' || readonly || !status?.dirty" data-cy="git-stash" :aria-label="copy.stash" :title="copy.stash" @click="stash">
          <Archive :size="14" aria-hidden="true" />
        </button>
        <button class="quiet" type="button" :disabled="busy !== '' || readonly" data-cy="git-switch-open" :aria-label="copy.switchBranch" :title="copy.switchBranch" @click="showSwitch = true">
          <Repeat :size="14" aria-hidden="true" />
        </button>
      </div>

      <form v-if="showCommit" class="dialog" data-cy="git-commit-dialog" @submit.prevent="commit">
        <label class="field">
          <span>{{ copy.commitMessage }}</span>
          <input v-model="commitMessage" type="text" maxlength="2000" :placeholder="copy.commitPlaceholder" data-cy="git-commit-message" />
        </label>
        <p v-if="status" class="summary">{{ status.diffSummary }}</p>
        <ul v-if="status?.files?.length" class="files">
          <li v-for="f in status.files.slice(0, 8)" :key="f.path">{{ f.path }}</li>
        </ul>
        <div class="dialog-actions">
          <button class="primary" type="submit" :disabled="busy !== '' || !commitMessage.trim()" data-cy="git-commit-confirm">
            <Check :size="14" aria-hidden="true" /> {{ copy.confirm }}
          </button>
          <button class="quiet" type="button" :disabled="busy !== ''" data-cy="git-commit-cancel" @click="showCommit = false">
            <X :size="14" aria-hidden="true" /> {{ copy.cancel }}
          </button>
        </div>
      </form>

      <form v-if="showSwitch && !showCommit" class="dialog" @submit.prevent="switchBranch">
        <label class="field">
          <span>{{ copy.branchName }}</span>
          <input v-model="switchName" type="text" maxlength="250" placeholder="develop" data-cy="git-switch-input" />
        </label>
        <div class="dialog-actions">
          <button class="primary" type="submit" :disabled="busy !== '' || !switchName.trim()" data-cy="git-switch-confirm">
            <Repeat :size="14" aria-hidden="true" /> {{ copy.confirm }}
          </button>
          <button class="quiet" type="button" :disabled="busy !== ''" @click="showSwitch = false">
            <X :size="14" aria-hidden="true" /> {{ copy.cancel }}
          </button>
        </div>
      </form>

      <p v-if="notice" class="notice" role="status">{{ notice }}</p>
      <p v-if="error && loaded" class="inline-error" role="alert">{{ error }}</p>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { Archive, Check, Download, GitBranch, LoaderCircle, RefreshCw, Repeat, TriangleAlert, Upload, X } from 'lucide-vue-next'
import { executeWidgetAction } from '../../../composables/useWidgetAction'
import { useI18nStore } from '../../../composables/useI18n'
import Marquee from './shared/Marquee.vue'
import NeedsConfig from './shared/NeedsConfig.vue'

type WidgetAction = { type: string; parameters: Record<string, any> }
const props = withDefaults(defineProps<{
  action: WidgetAction
  apiBase: string
  label?: string
  readonly?: boolean
  position?: number | null
}>(), { label: '', readonly: false, position: null })

const { currentLocale } = useI18nStore()
const spanish = computed(() => String(currentLocale.value || 'en').toLowerCase().startsWith('es'))
const copy = computed(() => spanish.value
  ? { title: 'GIT', ariaLabel: 'Estado del repositorio git', checking: 'Consultando repo…', tryAgain: 'Reintentar', failedShort: 'Sin repo', noBranch: 'Sin rama', dirty: 'Con cambios', clean: 'Limpio', commit: 'Commit', push: 'Subir (push)', pull: 'Bajar (pull)', stash: 'Guardar stash', switchBranch: 'Cambiar de rama', commitMessage: 'Mensaje del commit', commitPlaceholder: 'feat: anadir busqueda', branchName: 'Nombre de la rama', confirm: 'Confirmar', cancel: 'Cancelar', refresh: 'Actualizar', committed: 'Commit creado', pushed: 'Push completado', pulled: 'Pull completado', stashed: 'Stash guardado', switched: 'Rama cambiada' }
  : { title: 'GIT', ariaLabel: 'Git repository status', checking: 'Checking repo…', tryAgain: 'Try again', failedShort: 'No repo', noBranch: 'No branch', dirty: 'Dirty', clean: 'Clean', commit: 'Commit', push: 'Push', pull: 'Pull', stash: 'Stash changes', switchBranch: 'Switch branch', commitMessage: 'Commit message', commitPlaceholder: 'feat: add search', branchName: 'Branch name', confirm: 'Confirm', cancel: 'Cancel', refresh: 'Refresh', committed: 'Commit created', pushed: 'Push done', pulled: 'Pull done', stashed: 'Stash saved', switched: 'Branch switched' })

const status = ref<any>(null)
const busy = ref('')
const loaded = ref(false)
const error = ref('')
const notice = ref('')
const sourceOk = ref(false)
const showCommit = ref(false)
const showSwitch = ref(false)
const commitMessage = ref('')
const switchName = ref('')
let pollTimer: ReturnType<typeof setInterval> | undefined

const params = computed(() => props.action?.parameters ?? {})
const hasRepo = computed(() => typeof params.value.repoPath === 'string' && params.value.repoPath.trim().length > 0)
const isConfigured = computed(() => hasRepo.value || sourceOk.value || busy.value !== '')

const syncText = computed(() => {
  if (!status.value) return ''
  const ahead = Number(status.value.ahead ?? 0)
  const behind = Number(status.value.behind ?? 0)
  if (!ahead && !behind) return ''
  if (spanish.value) return `↑${ahead} ↓${behind}`
  return `↑${ahead} ↓${behind}`
})

const busyLabel = computed(() => busy.value)

async function load() {
  if (busy.value !== '') return
  busy.value = 'loading'
  error.value = ''
  try {
    const data = await executeWidgetAction(props.apiBase, 'git-deck.status', props.action.parameters)
    status.value = data
    sourceOk.value = true
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : (spanish.value ? 'No se pudo consultar el repo.' : 'Could not check the repo.')
  } finally {
    loaded.value = true
    busy.value = ''
  }
}

async function runAction(type: string, extra: Record<string, any>, doneKey: 'committed' | 'pushed' | 'pulled' | 'stashed' | 'switched') {
  if (busy.value !== '' || props.readonly) return
  busy.value = type
  error.value = ''
  notice.value = ''
  try {
    await executeWidgetAction(props.apiBase, type, { ...props.action.parameters, ...extra })
    notice.value = (copy.value as any)[doneKey] ?? doneKey
    showCommit.value = false
    showSwitch.value = false
    commitMessage.value = ''
    await load()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = ''
  }
}

async function commit() {
  await runAction('git-deck.commit', { message: commitMessage.value.trim() }, 'committed')
}

async function push() {
  await runAction('git-deck.push', {}, 'pushed')
}

async function pull() {
  await runAction('git-deck.pull', {}, 'pulled')
}

async function stash() {
  await runAction('git-deck.stash', {}, 'stashed')
}

async function switchBranch() {
  await runAction('git-deck.switch-branch', { branch: switchName.value.trim() }, 'switched')
}

onMounted(() => {
  void load()
  pollTimer = setInterval(() => void load(), 15_000)
})

onUnmounted(() => {
  if (pollTimer) clearInterval(pollTimer)
})

defineExpose({ busyLabel })
</script>

<style scoped>
.gitdeck {
  box-sizing: border-box; display: flex; flex-direction: column; gap: 8px;
  width: 100%; height: 100%; min-width: 0; min-height: 0; padding: 12px;
  overflow: hidden; color: var(--bd-ink, #ece8df); background: var(--bd-sf, #191a1d);
  border: 1px solid var(--bd-ln, #34363b); border-radius: var(--bd-rk, 14px);
  container-type: size; container-name: git-deck; position: relative;
}
.head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex: none; color: var(--bd-mu, #999da5); }
.eyebrow { display: inline-flex; align-items: center; gap: 7px; min-width: 0; color: var(--bd-ac, #e4b85e); font-size: 11px; font-weight: 700; letter-spacing: .08em; }
.branch-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.branch { flex: 1; min-width: 0; font-size: 16px; font-weight: 650; }
.badge { flex: none; font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--bd-ln, #34363b); }
.badge[data-state="dirty"] { color: #f0b429; border-color: #f0b429; }
.badge[data-state="clean"] { color: #7bc47f; border-color: #7bc47f; }
.summary, .sync { margin: 0; overflow: hidden; color: var(--bd-mu, #999da5); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
.actions { display: flex; gap: 6px; flex-wrap: wrap; }
.primary { display: inline-flex; align-items: center; gap: 6px; min-height: 32px; padding: 0 12px; color: #111; background: var(--bd-ac, #e4b85e); border: 1px solid transparent; border-radius: 9px; font: inherit; font-weight: 650; cursor: pointer; }
.quiet { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 32px; min-width: 34px; padding: 0 10px; color: var(--bd-ink, #ece8df); background: transparent; border: 1px solid var(--bd-ln, #34363b); border-radius: 9px; font: inherit; cursor: pointer; }
button:disabled { opacity: .55; cursor: not-allowed; }
.dialog { display: flex; flex-direction: column; gap: 8px; }
.field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; }
.field input { min-height: 32px; padding: 0 10px; color: inherit; background: transparent; border: 1px solid var(--bd-ln, #34363b); border-radius: 8px; font: inherit; }
.files { margin: 0; padding-left: 16px; font-size: 11px; color: var(--bd-mu, #999da5); max-height: 72px; overflow: hidden; }
.dialog-actions { display: flex; gap: 6px; }
.notice { margin: 0; font-size: 12px; color: #7bc47f; }
.inline-error { margin: 0; font-size: 11px; color: var(--bd-danger, #e56b6f); overflow: hidden; text-overflow: ellipsis; }
.state { display: flex; flex: 1; flex-direction: column; align-items: center; justify-content: center; gap: 8px; color: var(--bd-mu, #999da5); font-size: 13px; text-align: center; }
.state p { margin: 0; }
.error { color: var(--bd-danger, #e56b6f); }
.err-full { display: none; }
.spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
</style>
