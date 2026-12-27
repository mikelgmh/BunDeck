<template>
  <section class="bd-settings-group" aria-labelledby="bd-virtual-decks-title" data-cy="bd-virtual-decks-pane">
    <div class="bd-kp-hero">
      <div class="bd-kp-hero__txt">
        <div class="bd-kp-hero__title">
          <h3 id="bd-virtual-decks-title">{{ t('bd.virtualDeckUserTitle') }}</h3>
        </div>
        <p class="bd-kp-hero__sub">{{ t('bd.virtualDeckUserSub') }}</p>
      </div>
      <button class="bd-btn bd-pri bd-kp-cta" data-cy="bd-virtual-deck-create-btn" @click="showCreate = !showCreate">
        {{ t('bd.virtualDeckAdd') }}
      </button>
    </div>

    <form v-if="showCreate" class="bd-vd-create" data-cy="bd-virtual-deck-create-form" @submit.prevent="createDeck">
      <label>
        <span>{{ t('bd.virtualDeckName') }}</span>
        <input v-model="newName" class="bd-inp" type="text" maxlength="80" data-cy="bd-virtual-deck-name-input" :placeholder="t('bd.virtualDeckUserTitle')" />
      </label>
      <label>
        <span>{{ t('bd.virtualDeckModel') }}</span>
        <select v-model="newModel" class="bd-inp" data-cy="bd-virtual-deck-model-select">
          <option value="keys">{{ t('bd.virtualDeckModelKeys') }}</option>
          <option value="plus">{{ t('bd.virtualDeckModelPlus') }}</option>
        </select>
      </label>
      <div class="bd-vd-create__btns">
        <button type="submit" class="bd-btn bd-pri" data-cy="bd-virtual-deck-create-confirm" :disabled="busy">{{ t('bd.virtualDeckCreate') }}</button>
        <button type="button" class="bd-btn" data-cy="bd-virtual-deck-create-cancel" @click="showCreate = false">{{ t('bd.virtualDeckCancel') }}</button>
      </div>
    </form>

    <p v-if="loadError" class="bd-err" role="alert" data-cy="bd-virtual-deck-error">{{ loadError }}</p>
    <p v-else-if="!loading && !decks.length" class="bd-hint" data-cy="bd-virtual-deck-empty">{{ t('bd.virtualDeckEmpty') }}</p>

    <div v-for="d in decks" :key="d.id" class="bd-vd-deck" :data-cy="`bd-virtual-deck-row-${d.id}`" :class="{ 'is-off': !d.online || d.paused }">
      <div class="bd-srow" :data-setting="`virtual-deck-${d.id}`">
        <div>
          <div class="bd-vd-namerow">
            <b>{{ d.name }}</b>
            <span class="bd-kp-tag">{{ d.virtualModel === 'plus' ? t('bd.virtualDeckModelPlus') : t('bd.virtualDeckModelKeys') }}</span>
            <span class="bd-kp-tag" :class="(d.online && !d.paused) ? 'bd-kp-tag--ok' : ''">
              {{ d.paused ? t('bd.virtualDeckPaused') : d.online ? t('bd.virtualDeckOnline') : t('bd.virtualDeckOffline') }}
            </span>
          </div>
          <p>{{ d.cols }}×{{ d.rows }} · {{ d.id }}</p>
        </div>
        <div class="bd-ctl bd-vd-actions">
          <input
            v-model="nameDraft[d.id]"
            class="bd-inp bd-vd-rename"
            type="text"
            maxlength="80"
            :aria-label="t('bd.virtualDeckName')"
            :data-cy="`bd-virtual-deck-rename-${d.id}`"
            @change="renameDeck(d)"
          />
          <button
            class="bd-btn"
            :disabled="d.paused"
            :title="d.paused ? t('bd.virtualDeckTestPaused') : undefined"
            :data-cy="`bd-virtual-deck-test-${d.id}`"
            @click="testDeck(d)"
          >{{ t('bd.test') }}</button>
          <button
            class="bd-btn"
            :data-cy="`bd-virtual-deck-reset-${d.id}`"
            @click="resetPosition(d)"
          >{{ t('bd.virtualDeckResetPosition') }}</button>
          <button class="bd-btn bd-dng" :data-cy="`bd-virtual-deck-delete-${d.id}`" @click="confirmDeleteId = d.id">
            {{ t('bd.virtualDeckDelete') }}
          </button>
        </div>
      </div>

      <div v-if="confirmDeleteId === d.id" class="bd-vd-confirm" role="alert" :data-cy="`bd-virtual-deck-delete-confirm-${d.id}`">
        <p>{{ t('bd.virtualDeckDeleteConfirm') }}</p>
        <div class="bd-vd-create__btns">
          <button class="bd-btn bd-dng" :data-cy="`bd-virtual-deck-delete-yes-${d.id}`" :disabled="busy" @click="deleteDeck(d)">{{ t('bd.virtualDeckDelete') }}</button>
          <button class="bd-btn" :data-cy="`bd-virtual-deck-delete-no-${d.id}`" @click="confirmDeleteId = null">{{ t('bd.virtualDeckCancel') }}</button>
        </div>
      </div>

      <div class="bd-srow">
        <div><b>{{ t('bd.virtualDeckEnabled') }}</b><p>{{ t('bd.virtualDeckEnabledHint') }}</p></div>
        <div class="bd-ctl">
          <label class="bd-sw">
            <input type="checkbox" :checked="d.enabled" :aria-label="t('bd.virtualDeckEnabled')" :data-cy="`bd-virtual-deck-enabled-${d.id}`" @change="patchDeck(d, { enabled: ($event.target as HTMLInputElement).checked })" /><span></span>
          </label>
        </div>
      </div>

      <div class="bd-srow">
        <div><b>{{ t('bd.virtualDeckAutostart') }}</b><p>{{ t('bd.virtualDeckAutostartHint') }}</p></div>
        <div class="bd-ctl">
          <label class="bd-sw">
            <input type="checkbox" :checked="d.autostart" :aria-label="t('bd.virtualDeckAutostart')" :data-cy="`bd-virtual-deck-autostart-${d.id}`" @change="patchDeck(d, { autostart: ($event.target as HTMLInputElement).checked })" /><span></span>
          </label>
        </div>
      </div>

      <div class="bd-srow">
        <div><b>{{ t('bd.virtualDeckAlwaysOnTop') }}</b></div>
        <div class="bd-ctl">
          <label class="bd-sw">
            <input type="checkbox" :checked="d.alwaysOnTop" :aria-label="t('bd.virtualDeckAlwaysOnTop')" :data-cy="`bd-virtual-deck-top-${d.id}`" @change="patchDeck(d, { alwaysOnTop: ($event.target as HTMLInputElement).checked })" /><span></span>
          </label>
        </div>
      </div>

      <div class="bd-srow">
        <div><b>{{ t('bd.virtualDeckOpacity') }}</b></div>
        <div class="bd-ctl">
          <div class="bd-rg">
            <input type="range" class="bd-inp" min="15" max="90" step="1" :value="d.opacityRest" :aria-label="t('bd.virtualDeckOpacity')" :data-cy="`bd-virtual-deck-opacity-${d.id}`" @change="patchDeck(d, { opacityRest: +($event.target as HTMLInputElement).value })" />
            <output>{{ d.opacityRest }}%</output>
          </div>
        </div>
      </div>

      <div class="bd-srow">
        <div><b>{{ t('bd.virtualDeckScale') }}</b></div>
        <div class="bd-ctl">
          <select class="bd-inp" :value="d.scale" :aria-label="t('bd.virtualDeckScale')" :data-cy="`bd-virtual-deck-scale-${d.id}`" @change="patchDeck(d, { scale: ($event.target as HTMLSelectElement).value })">
            <option value="S">S</option>
            <option value="M">M</option>
            <option value="L">L</option>
          </select>
        </div>
      </div>
    </div>

    <p v-if="decks.length" class="bd-hint">{{ t('bd.virtualDeckApplyNote') }}</p>
  </section>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useI18nStore } from '../../composables/useI18n'

const { t } = useI18nStore()

export interface VirtualDeckDefinition {
  id: string
  name: string
  model: string
  virtualModel: 'keys' | 'plus'
  cols: number
  rows: number
  enabled: boolean
  paused: boolean
  opacityRest: number
  alwaysOnTop: boolean
  scale: 'S' | 'M' | 'L'
  autostart: boolean
  online: boolean
}

const props = defineProps<{ apiBase: string }>()
const emit = defineEmits<{ (e: 'notify', message: string, undo?: () => void): void }>()

const decks = ref<VirtualDeckDefinition[]>([])
const loading = ref(true)
const loadError = ref('')
const busy = ref(false)
const showCreate = ref(false)
const newName = ref('')
const newModel = ref<'keys' | 'plus'>('keys')
const confirmDeleteId = ref<string | null>(null)
const nameDraft = ref<Record<string, string>>({})

const req = async (path: string, init?: RequestInit): Promise<any> => {
  const res = await fetch(`${props.apiBase}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(String(body?.error ?? `HTTP ${res.status}`))
  return body
}

const applyList = (list: VirtualDeckDefinition[]) => {
  // One block per deck, always: collapse repeated ids defensively so a
  // duplicated API payload can never render identical settings twice.
  const seen = new Set<string>()
  decks.value = (Array.isArray(list) ? list : []).filter((d) => {
    const id = String((d as any)?.id ?? '')
    if (!id || seen.has(id)) return false
    seen.add(id)
    return true
  })
  for (const d of decks.value) nameDraft.value[d.id] = d.name
}

const load = async () => {
  loading.value = true
  loadError.value = ''
  try {
    applyList(await req('/virtual-decks'))
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
}

const replaceOne = (updated: VirtualDeckDefinition) => {
  decks.value = decks.value.map((d) => (d.id === updated.id ? updated : d))
  nameDraft.value[updated.id] = updated.name
}

const patchDeck = async (d: VirtualDeckDefinition, patch: Record<string, unknown>) => {
  try {
    const updated = await req(`/virtual-decks/${encodeURIComponent(d.id)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    })
    replaceOne(updated)
  } catch (e) {
    emit('notify', e instanceof Error ? e.message : String(e))
    void load()
  }
}

const renameDeck = async (d: VirtualDeckDefinition) => {
  const name = (nameDraft.value[d.id] ?? '').trim()
  if (!name || name === d.name) {
    nameDraft.value[d.id] = d.name
    return
  }
  await patchDeck(d, { name })
}

const createDeck = async () => {
  busy.value = true
  try {
    const name = newName.value.trim()
    await req('/virtual-decks', {
      method: 'POST',
      body: JSON.stringify({ ...(name ? { name } : {}), model: newModel.value }),
    })
    showCreate.value = false
    newName.value = ''
    newModel.value = 'keys'
    await load()
  } catch (e) {
    emit('notify', e instanceof Error ? e.message : String(e))
  } finally {
    busy.value = false
  }
}

const resetPosition = async (d: VirtualDeckDefinition) => {
  try {
    await req(`/virtual-decks/${encodeURIComponent(d.id)}/reset-position`, { method: 'POST', body: '{}' })
    emit('notify', t('bd.virtualDeckResetDone'))
  } catch (e) {
    emit('notify', e instanceof Error ? e.message : String(e))
  }
}

const testDeck = async (d: VirtualDeckDefinition) => {
  try {
    const res = await req(`/virtual-decks/${encodeURIComponent(d.id)}/test`, { method: 'POST', body: '{}' })
    emit('notify', res?.flashed ? t('bd.virtualDeckTestFlashed') : t('bd.virtualDeckTestPending'))
    void load()
  } catch (e) {
    emit('notify', e instanceof Error ? e.message : String(e))
  }
}

const deleteDeck = async (d: VirtualDeckDefinition) => {
  busy.value = true
  try {
    await req(`/virtual-decks/${encodeURIComponent(d.id)}`, { method: 'DELETE' })
    confirmDeleteId.value = null
    await load()
  } catch (e) {
    emit('notify', e instanceof Error ? e.message : String(e))
  } finally {
    busy.value = false
  }
}

onMounted(() => { void load() })

defineExpose({ load })
</script>

<style scoped>
.bd-vd-create { display: flex; flex-wrap: wrap; gap: 12px; align-items: end; padding: 12px 0; }
.bd-vd-create label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; }
.bd-vd-create__btns { display: flex; gap: 8px; }
.bd-vd-deck { border-bottom: 1px solid var(--bd-ln); padding-bottom: 8px; margin-bottom: 8px; }
.bd-vd-deck.is-off { opacity: 0.65; }
.bd-vd-namerow { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.bd-vd-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.bd-vd-rename { max-width: 160px; }
.bd-vd-confirm { padding: 8px 0 12px; }
</style>
