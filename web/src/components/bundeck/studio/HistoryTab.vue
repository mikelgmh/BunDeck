<template>
  <div class="bd-history" data-cy="bd-studio-history">
    <div v-if="!runs.length" class="bd-studio-empty">
      <span class="bd-studio-empty-icon" aria-hidden="true">
        <Activity :size="26" stroke-width="1.5" />
      </span>
      <h3>{{ t('bd.studioHistoryEmptyTitle') }}</h3>
      <p>{{ t('bd.studioHistoryIntro') }}</p>
      <button type="button" class="bd-btn bd-pri" data-cy="bd-studio-history-cta" @click="emit('goto-automations')">
        {{ t('bd.studioGoAutomations') }}
      </button>
    </div>

    <template v-else>
      <header class="bd-history-head">
        <h2>{{ t('bd.studioTabHistory') }}</h2>
        <p class="bd-cap">{{ t('bd.studioHistoryIntro') }}</p>
      </header>
      <ol class="bd-runs" role="list">
        <li
          v-for="(r, i) in runs"
          :key="`${r.at}-${i}`"
          class="bd-run"
          :class="{ bad: r.errors?.length }"
        >
          <span class="bd-studio-dot" :class="r.errors?.length ? 'bad' : 'on'" aria-hidden="true"></span>
          <button
            type="button"
            class="bd-run-name"
            :data-cy="`bd-studio-run-${r.id}`"
            @click="emit('open-automation', r.id)"
          >{{ r.name }}</button>
          <span class="bd-cap bd-run-meta">
            {{ r.source === 'manual' ? t('bd.studioRunByHand') : t('bd.studioRunByTrigger') }}
            <template v-if="(r.times ?? 0) > 1"> · {{ t('bd.studioNRounds', { n: r.times }) }}</template>
            · {{ formatMs(r.ms) }}
          </span>
          <time
            class="bd-cap bd-run-time"
            :datetime="new Date(r.at * 1000).toISOString()"
            :title="new Date(r.at * 1000).toLocaleString()"
          >{{ agoLabel(r.at * 1000, t) }}</time>
          <p v-if="r.errors?.length" class="bd-run-error" :title="r.errors.join(' · ')">
            {{ r.errors.join(' · ') }}
          </p>
        </li>
      </ol>
    </template>
  </div>
</template>

<script setup lang="ts">
import { Activity } from 'lucide-vue-next'
import { useI18nStore } from '../../../composables/useI18n'
import { agoLabel } from '../../../utils/automationText'
import type { AutomationRun } from '../../../composables/useAutomations'

const { t } = useI18nStore()

defineProps<{ runs: AutomationRun[] }>()

const emit = defineEmits<{
  (e: 'open-automation', id: string): void
  (e: 'goto-automations'): void
}>()

function formatMs(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`
}
</script>

<style scoped>
.bd-history {
  height: 100%;
  overflow-y: auto;
  padding: 26px 32px 48px;
  scrollbar-width: thin;
}
.bd-history-head { margin-bottom: 20px; max-width: 900px; }
.bd-history-head h2 { margin: 0 0 4px; font-size: 22px; font-weight: 600; }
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
.bd-runs {
  display: flex;
  flex-direction: column;
  max-width: 900px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.bd-run {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto auto;
  gap: 4px 12px;
  align-items: center;
  padding: 12px 4px;
  border-bottom: 1px solid var(--bd-ln);
}
.bd-studio-dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--bd-mu);
  opacity: 0.5;
}
.bd-studio-dot.on { background: #4ec27a; opacity: 1; }
.bd-studio-dot.bad { background: #ef6a5b; opacity: 1; }
.bd-run-name {
  overflow: hidden;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--bd-ink);
  font: inherit;
  font-weight: 500;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}
.bd-run-name:hover { text-decoration: underline; }
.bd-run-error {
  grid-column: 2 / -1;
  margin: 0;
  color: #e5806f;
  font-size: 13px;
  overflow-wrap: anywhere;
}
@media (max-width: 820px) {
  .bd-history { padding: 16px 16px 32px; }
}
</style>
