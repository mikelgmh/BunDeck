<template>
  <div class="bd-apis" data-cy="bd-studio-apis">
    <header class="bd-apis-head">
      <div>
        <h2>{{ t('bd.studioApisTitle') }}</h2>
        <p class="bd-cap">{{ t('bd.studioApisIntro') }}</p>
      </div>
    </header>
    <p v-if="error" class="bd-err" role="alert" data-cy="bd-studio-apis-error">{{ error }}</p>

    <div v-if="!hits.length && !error" class="bd-studio-empty" data-cy="bd-studio-apis-empty">
      <span class="bd-studio-empty-icon" aria-hidden="true">
        <Globe :size="26" stroke-width="1.5" />
      </span>
      <h3>{{ t('bd.studioApisEmpty') }}</h3>
      <p>{{ t('bd.studioApisEmptyCta') }}</p>
      <button type="button" class="bd-btn bd-pri" data-cy="bd-studio-apis-cta" @click="emit('close-hint')">
        {{ t('bd.studioApisCreateHint') }}
      </button>
    </div>

    <div v-else class="bd-apis-split">
      <div class="bd-apis-list">
        <ul role="listbox" :aria-label="t('bd.studioApisTitle')">
          <li v-for="(hHit, i) in hits" :key="`${hHit.buttonId}-${i}`">
            <button
              type="button"
              role="option"
              class="bd-apis-row"
              :class="{ on: selected === hHit }"
              :aria-selected="selected === hHit"
              :data-cy="`bd-studio-api-${i}`"
              @click="selected = hHit"
            >
              <span class="bd-apis-method">{{ hHit.method }}</span>
              <span class="bd-autorow-text">
                <span class="bd-autorow-name">{{ hHit.label }}</span>
                <span class="bd-cap bd-autorow-sub">{{ hHit.profileName }} · {{ hHit.pageName }}</span>
              </span>
            </button>
          </li>
        </ul>
      </div>

      <div v-if="selected" class="bd-apis-detail" data-cy="bd-studio-api-detail">
        <div class="bd-apis-urlrow">
          <code class="bd-apis-url bd-mono" dir="ltr">{{ selected.url || '—' }}</code>
        </div>
        <p class="bd-cap">{{ selected.actionType }} · {{ selected.profileName }} / {{ selected.pageName }} · #{{ selected.position + 1 }}</p>
        <p class="bd-cap">{{ t('bd.studioApisNoHealth') }}</p>
        <div v-if="selected.headers.length">
          <h4>Headers</h4>
          <ul class="bd-apis-headers">
            <li v-for="hd in selected.headers" :key="hd.key">
              <span class="bd-mono">{{ hd.key }}</span>:
              <span class="bd-mono">{{ hd.value }}</span>
            </li>
          </ul>
        </div>
        <div v-if="selected.mappings.length">
          <h4>{{ t('bd.studioApisMappings') }}</h4>
          <ul class="bd-apis-headers">
            <li v-for="(m, mi) in selected.mappings" :key="mi">
              <span class="bd-mono">{{ m.path }}</span> → <span class="bd-mono">{{ m.varName }}</span>
              <span v-if="m.type" class="bd-cap">({{ m.type }})</span>
            </li>
          </ul>
        </div>
        <div>
          <button type="button" class="bd-btn bd-pri" data-cy="bd-studio-api-open" @click="emit('open-button', selected)">
            <ExternalLink :size="14" stroke-width="1.75" aria-hidden="true" />{{ t('bd.studioApisOpenInEditor') }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { ExternalLink, Globe } from 'lucide-vue-next'
import { useI18nStore } from '../../../composables/useI18n'
import { scanApiPollSources, type ApiSourceHit } from '../../../composables/useAutomations'

const { t } = useI18nStore()

const props = defineProps<{ apiBase: string }>()

const emit = defineEmits<{
  (e: 'open-button', hit: ApiSourceHit): void
  (e: 'close-hint'): void
  (e: 'count', n: number): void
}>()

const hits = ref<ApiSourceHit[]>([])
const selected = ref<ApiSourceHit | null>(null)
const error = ref('')

onMounted(async () => {
  try {
    hits.value = await scanApiPollSources(props.apiBase)
    selected.value = hits.value[0] ?? null
    emit('count', hits.value.length)
  } catch (e) {
    error.value = t('bd.studioApisScanError')
    emit('count', 0)
  }
})
</script>

<style scoped>
.bd-apis {
  height: 100%;
  overflow-y: auto;
  padding: 26px 32px 48px;
  scrollbar-width: thin;
}
.bd-apis-head { margin-bottom: 16px; max-width: 900px; }
.bd-apis-head h2 { margin: 0 0 4px; font-size: 22px; font-weight: 600; }
.bd-studio-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  height: 70%;
  text-align: center;
}
.bd-studio-empty-icon {
  display: grid;
  place-items: center;
  width: 56px;
  height: 56px;
  border-radius: 50%;
  background: var(--bd-sf);
  border: 1px solid var(--bd-ln);
  color: var(--bd-mu);
}
.bd-studio-empty h3 { margin: 0; font-size: 18px; font-weight: 600; }
.bd-studio-empty p { max-width: 48ch; margin: 0; color: var(--bd-mu); line-height: 1.5; }
.bd-apis-split {
  display: grid;
  grid-template-columns: 300px minmax(0, 1fr);
  gap: 0;
  max-width: 1100px;
}
.bd-apis-list {
  min-height: 0;
  padding-right: 12px;
  border-right: 1px solid var(--bd-ln);
}
.bd-apis-list ul {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
  overflow-y: auto;
  max-height: 60vh;
  scrollbar-width: thin;
}
.bd-apis-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 52px;
  padding: 9px 10px;
  border: 1px solid transparent;
  border-radius: 10px;
  background: transparent;
  color: var(--bd-ink);
  text-align: left;
  cursor: pointer;
}
.bd-apis-row:hover { background: var(--bd-sf); }
.bd-apis-row.on { background: var(--bd-as); border-color: var(--bd-ln); }
.bd-apis-method {
  flex: none;
  min-width: 52px;
  padding: 2px 6px;
  border-radius: 6px;
  background: var(--bd-sf);
  border: 1px solid var(--bd-ln);
  font-family: var(--bd-mono);
  font-size: 11px;
  font-weight: 600;
  text-align: center;
}
.bd-autorow-text { display: flex; flex: 1; flex-direction: column; gap: 2px; min-width: 0; }
.bd-autorow-name { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bd-autorow-sub { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bd-apis-detail {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  padding-left: 20px;
}
.bd-apis-detail h4 { margin: 8px 0 4px; font-size: 13px; }
.bd-apis-urlrow { min-width: 0; }
.bd-apis-url { overflow-wrap: anywhere; font-size: 13px; }
.bd-apis-headers { margin: 0; padding-left: 18px; }
@media (max-width: 820px) {
  .bd-apis { padding: 16px 16px 32px; }
  .bd-apis-split { grid-template-columns: minmax(0, 1fr); }
  .bd-apis-list { border-right: 0; border-bottom: 1px solid var(--bd-ln); padding: 0 0 12px; margin-bottom: 12px; }
  .bd-apis-list ul { max-height: 172px; }
  .bd-apis-detail { padding-left: 0; }
}
</style>
