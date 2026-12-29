<template>
  <div class="bd-autolist" data-cy="bd-studio-autolist">
    <ul class="bd-autolist-rows" role="listbox" :aria-label="t('bd.studioTabAutomations')">
      <li v-for="a in automations" :key="a.id">
        <button
          type="button"
          role="option"
          class="bd-autorow"
          :class="{ on: a.id === selectedId, off: !a.enabled }"
          :aria-selected="a.id === selectedId"
          :data-cy="`bd-studio-auto-${a.id}`"
          @click="emit('select', a.id)"
        >
          <component :is="iconFor(a.trigger?.kind)" :size="18" stroke-width="1.75" aria-hidden="true" />
          <span class="bd-autorow-text">
            <span class="bd-autorow-name">{{ displayName(a) }}</span>
            <span class="bd-cap bd-autorow-sub">{{ a.enabled ? describeAutomation(a, t) : t('bd.studioPaused') }}</span>
          </span>
          <span
            class="bd-studio-dot"
            :class="dotClass(a)"
            :title="dotTitle(a)"
            aria-hidden="true"
          ></span>
        </button>
      </li>
    </ul>
    <button type="button" class="bd-btn bd-wide" data-cy="bd-studio-new" @click="emit('new')">
      <Plus :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.studioNewAutomation') }}
    </button>
    <button type="button" class="bd-btn bd-wide bd-autolist-ghost" data-cy="bd-studio-from-template" @click="emit('templates')">
      <Sparkles :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.studioFromTemplate') }}
    </button>
  </div>
</template>

<script setup lang="ts">
import { Clock, Timer, Variable, GitBranch, Power, Zap, Plus, Sparkles } from 'lucide-vue-next'
import { useI18nStore } from '../../../composables/useI18n'
import { describeAutomation, agoLabel, autoName } from '../../../utils/automationText'
import type { StudioAutomation, AutomationRun } from '../../../composables/useAutomations'

const { t } = useI18nStore()

const props = defineProps<{
  automations: StudioAutomation[]
  selectedId?: string
  runs: AutomationRun[]
  running: string[]
}>()

const emit = defineEmits<{
  (e: 'select', id: string): void
  (e: 'new'): void
  (e: 'templates'): void
}>()

const ICONS: Record<string, any> = {
  time: Clock, interval: Timer, timer: Timer, change: Variable, var: Variable,
  when: GitBranch, start: Power, event: Zap, load: Clock,
}
const iconFor = (kind?: string) => ICONS[String(kind ?? '')] ?? Zap

/** Nombre visible: el guardado o el auto-nombre mientras no se edita a mano. */
function displayName(a: StudioAutomation): string {
  return a.name && a.name.trim() ? a.name : autoName(a, t)
}

function lastRun(a: StudioAutomation): AutomationRun | undefined {
  return props.runs.find((r) => r.id === a.id)
}

function dotClass(a: StudioAutomation): string {
  if (props.running.includes(a.id)) return 'live'
  if (!a.enabled) return ''
  const last = lastRun(a)
  if (last?.errors?.length) return 'bad'
  return 'on'
}

function dotTitle(a: StudioAutomation): string {
  const last = lastRun(a)
  if (!last) return ''
  return `${agoLabel(last.at * 1000, t)}${last.errors?.length ? ` · ${last.errors[0]}` : ''}`
}
</script>

<style scoped>
.bd-autolist {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
  height: 100%;
}
.bd-autolist-rows {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1;
  min-height: 0;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
  scrollbar-width: thin;
}
.bd-autorow {
  display: flex;
  align-items: flex-start;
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
.bd-autorow:hover { background: var(--bd-sf); }
.bd-autorow.on { background: var(--bd-as); border-color: var(--bd-ln); }
.bd-autorow.off { color: var(--bd-mu); }
.bd-autorow-text {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.bd-autorow-name {
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bd-autorow-sub {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bd-studio-dot {
  flex: none;
  width: 8px;
  height: 8px;
  margin-top: 6px;
  border-radius: 50%;
  background: var(--bd-mu);
  opacity: 0.5;
}
.bd-studio-dot.on { background: #4ec27a; opacity: 1; }
.bd-studio-dot.bad { background: #ef6a5b; opacity: 1; }
.bd-studio-dot.live {
  background: var(--bd-ac);
  opacity: 1;
  animation: bd-studio-dot-pulse 1.2s steps(9) infinite;
}
@keyframes bd-studio-dot-pulse { 50% { opacity: 0.35; } }
@media (prefers-reduced-motion: reduce) {
  .bd-studio-dot.live { animation: none; }
}
.bd-autolist-ghost { color: var(--bd-mu); }
</style>
