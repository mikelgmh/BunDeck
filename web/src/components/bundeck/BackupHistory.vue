<template>
  <section class="bd-settings-group" aria-labelledby="bd-backup-hist-title" data-cy="bd-backup-history">
    <h3 id="bd-backup-hist-title" class="bd-settings-group__title">{{ t('bd.backupHistTitle') }}</h3>
    <p class="bd-settings-group__sub">{{ t('bd.backupHistSub') }}</p>
    <div class="bd-srow" data-setting="backup-snapshot">
      <div>
        <b>{{ t('bd.backupSnapLabel') }}</b>
        <p>{{ t('bd.backupSnapHint') }}</p>
      </div>
      <div class="bd-ctl">
        <button
          class="bd-btn bd-pri"
          data-cy="bd-backup-snapshot-create"
          :disabled="busy"
          :aria-busy="busy"
          @click="create"
        >
          <Database :size="16" stroke-width="1.75" aria-hidden="true" />
          {{ busy ? t('bd.backupSnapCreating') : t('bd.backupSnapCreate') }}
        </button>
      </div>
    </div>
    <p v-if="error" class="bd-err" role="alert">{{ error }}</p>
    <p v-else-if="!loading && !snapshots.length" class="bd-hint" data-cy="bd-backup-empty">
      {{ t('bd.backupNoSnaps') }}
    </p>
    <ul v-else class="bd-glist" data-cy="bd-backup-list">
      <li v-for="(s, i) in snapshots" :key="s.id" class="bd-pr" :data-cy="`bd-backup-item-${i}`">
        <div style="min-width: 0">
          <b>{{ s.name }}</b>
          <p class="bd-cap" style="margin: 2px 0">{{ fmtDate(s.createdAt) }} · {{ fmtBytes(s.bytes) }}</p>
          <p class="bd-cap bd-mono" style="margin: 0">{{ summary(s) }}</p>
        </div>
        <div style="display: flex; gap: 8px; flex-wrap: wrap">
          <button class="bd-btn" :data-cy="`bd-backup-diff-${i}`" :disabled="busy" @click="toggleDiff(s)">
            {{ openId === s.id ? t('bd.backupHideDiff') : t('bd.backupShowDiff') }}
          </button>
          <button class="bd-btn bd-dng" :data-cy="`bd-backup-delete-${i}`" :disabled="busy" @click="remove(s)">
            {{ t('bd.backupDelete') }}
          </button>
        </div>
        <div v-if="openId === s.id" style="flex-basis: 100%; min-width: 0">
          <p v-if="diffError" class="bd-err" role="alert">{{ diffError }}</p>
          <template v-else-if="diff">
            <table class="bd-pl-table">
              <thead>
                <tr>
                  <th>{{ t('bd.backupSecCol') }}</th>
                  <th>{{ t('bd.backupCurrentCol') }}</th>
                  <th>{{ t('bd.backupSnapCol') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in diff.sections" :key="row.section" :data-cy="`bd-backup-sec-${row.section}`">
                  <td class="bd-mono">{{ row.section }}</td>
                  <td class="bd-mono">{{ row.current }}</td>
                  <td class="bd-mono">{{ row.snapshot }}</td>
                </tr>
              </tbody>
            </table>
            <p class="bd-lb" style="margin: 12px 0 4px">{{ t('bd.backupPagesCol') }}</p>
            <div v-for="p in diff.pages" :key="p.id" class="bd-sdimport-item">
              <label style="display: flex; align-items: center; gap: 8px">
                <input
                  type="checkbox"
                  :checked="picked.includes(p.id)"
                  :data-cy="`bd-backup-page-${p.id}`"
                  @change="togglePage(p.id, ($event.target as HTMLInputElement).checked)"
                />
                <span>{{ p.name }}</span>
                <span class="bd-cap">{{ t(pageStatusKey(p.status)) }}</span>
              </label>
            </div>
            <div class="bd-fld" style="margin-top: 8px">
              <label class="bd-lb" :for="`bd-backup-mode-${i}`">{{ t('bd.backupMode') }}</label>
              <select
                :id="`bd-backup-mode-${i}`"
                v-model="restoreMode"
                class="bd-inp"
                :data-cy="`bd-backup-mode-${i}`"
              >
                <option value="merge">{{ t('bd.backupModeMerge') }}</option>
                <option value="clean">{{ t('bd.backupModeClean') }}</option>
              </select>
            </div>
            <div style="display: flex; gap: 8px; margin-top: 8px">
              <button
                class="bd-btn bd-pri"
                :data-cy="`bd-backup-restore-${i}`"
                :disabled="busy || !picked.length"
                @click="restore(s)"
              >
                {{ busy ? t('bd.backupRestoring') : t('bd.backupRestore', { n: picked.length }) }}
              </button>
            </div>
          </template>
        </div>
      </li>
    </ul>
  </section>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { Database } from 'lucide-vue-next'
import { useI18nStore } from '../../composables/useI18n'
import {
  listSnapshots,
  createSnapshot,
  fetchSnapshotDiff,
  restoreSnapshot,
  deleteSnapshot,
  type BackupDiff,
  type SnapshotMeta,
} from '../../composables/useBackupHistory'

const { t } = useI18nStore()

interface Emits {
  (e: 'notify', message: string): void
  (e: 'restored'): void
}

const props = defineProps<{ apiBase: string }>()
const emit = defineEmits<Emits>()

const snapshots = ref<SnapshotMeta[]>([])
const loading = ref(false)
const busy = ref(false)
const error = ref('')
const openId = ref<string | null>(null)
const diff = ref<BackupDiff | null>(null)
const diffError = ref('')
const picked = ref<string[]>([])
const restoreMode = ref<'merge' | 'clean'>('merge')

const fmtDate = (ts: number): string => {
  try {
    return new Date(ts).toLocaleString()
  } catch {
    return String(ts)
  }
}
const fmtBytes = (n: number): string => {
  if (!Number.isFinite(n) || n < 0) return '—'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}
const summary = (s: SnapshotMeta): string =>
  ['profiles', 'pages', 'buttons', 'plugins']
    .filter((k) => (s.counts?.[k] ?? 0) > 0)
    .map((k) => `${k}: ${s.counts[k]}`)
    .join(' · ') || '—'
const pageStatusKey = (s: string): string =>
  s === 'added' ? 'bd.backupAdded'
  : s === 'removed' ? 'bd.backupRemoved'
  : s === 'modified' ? 'bd.backupModified'
  : 'bd.backupSame'

const reload = async () => {
  loading.value = true
  error.value = ''
  try {
    snapshots.value = await listSnapshots(props.apiBase)
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
}

const create = async () => {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const meta = await createSnapshot(props.apiBase)
    emit('notify', t('bd.backupSnapCreated', { name: meta.name }))
    await reload()
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}

const toggleDiff = async (s: SnapshotMeta) => {
  if (openId.value === s.id) {
    openId.value = null
    diff.value = null
    return
  }
  openId.value = s.id
  diff.value = null
  diffError.value = ''
  picked.value = []
  try {
    diff.value = await fetchSnapshotDiff(props.apiBase, s.id)
    picked.value = (diff.value?.pages ?? []).filter((p) => p.status !== 'added').map((p) => p.id)
  } catch (e) {
    diffError.value = e instanceof Error ? e.message : String(e)
  }
}

const togglePage = (id: string, on: boolean) => {
  picked.value = on ? [...new Set([...picked.value, id])] : picked.value.filter((p) => p !== id)
}

const restore = async (s: SnapshotMeta) => {
  if (busy.value || !picked.value.length) return
  busy.value = true
  error.value = ''
  try {
    const res = await restoreSnapshot(props.apiBase, s.id, {
      sections: ['profiles', 'pages', 'buttons'],
      pages: [...picked.value],
      mode: restoreMode.value,
    })
    const warns = res.warnings?.length ? ` (${res.warnings.length} ${t('bd.backupWarnings')})` : ''
    emit('notify', `${t('bd.backupRestored', { name: s.name })}${warns}`)
    openId.value = null
    diff.value = null
    emit('restored')
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}

const remove = async (s: SnapshotMeta) => {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await deleteSnapshot(props.apiBase, s.id)
    if (openId.value === s.id) {
      openId.value = null
      diff.value = null
    }
    await reload()
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}

void reload()
</script>
