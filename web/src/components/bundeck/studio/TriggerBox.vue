<template>
  <div class="bd-triggerbox" data-cy="bd-studio-triggerbox">
    <header class="bd-triggerbox-head">
      <component :is="iconFor(trigger.kind)" :size="18" stroke-width="1.75" aria-hidden="true" />
      <strong>{{ cardName(trigger.kind) }}</strong>
      <span class="bd-cap bd-triggerbox-summary">{{ describeTrigger(trigger, t) }}</span>
      <button
        type="button"
        class="bd-btn"
        :aria-expanded="changing"
        data-cy="bd-studio-trigger-change"
        @click="changing = !changing"
      >
        <component :is="changing ? X : RefreshCw" :size="14" stroke-width="1.75" aria-hidden="true" />
        {{ changing ? t('bd.webhookCancel') : t('bd.studioChangeTrigger') }}
      </button>
      <button
        v-if="removable"
        type="button"
        class="bd-ibtn"
        :aria-label="t('bd.studioRemoveTrigger')"
        :title="t('bd.studioRemoveTrigger')"
        data-cy="bd-studio-trigger-remove"
        @click="emit('remove')"
      >
        <X :size="14" stroke-width="1.75" aria-hidden="true" />
      </button>
    </header>

    <div v-if="changing" class="bd-triggerbox-cards" data-cy="bd-studio-trigger-cards">
      <h4>{{ t('bd.studioStartMoment') }}</h4>
      <div class="bd-kindgrid">
        <button
          v-for="c in momentCards"
          :key="c.kind"
          type="button"
          class="bd-kindcard"
          :class="{ on: trigger.kind === c.kind }"
          :aria-pressed="trigger.kind === c.kind"
          :data-cy="`bd-studio-card-${c.kind}`"
          @click="pick(c.kind)"
        >
          <component :is="c.icon" :size="18" stroke-width="1.75" aria-hidden="true" />
          <span class="bd-kindcard-name">{{ c.name }}</span>
          <span class="bd-cap bd-kindcard-hint">{{ c.hint }}</span>
        </button>
      </div>
      <h4>{{ t('bd.studioStartHappens') }}</h4>
      <div class="bd-kindgrid">
        <button
          v-for="c in happenCards"
          :key="c.kind"
          type="button"
          class="bd-kindcard"
          :class="{ on: trigger.kind === c.kind }"
          :aria-pressed="trigger.kind === c.kind"
          :data-cy="`bd-studio-card-${c.kind}`"
          @click="pick(c.kind)"
        >
          <component :is="c.icon" :size="18" stroke-width="1.75" aria-hidden="true" />
          <span class="bd-kindcard-name">{{ c.name }}</span>
          <span class="bd-cap bd-kindcard-hint">{{ c.hint }}</span>
        </button>
      </div>
    </div>

    <div v-else class="bd-triggerbox-setup">
      <!-- Hora -->
      <template v-if="trigger.kind === 'time'">
        <div class="bd-fld">
          <label class="bd-lb" :for="`bd-trig-time-${uid}`">{{ t('bd.studioTimeLabel') }}</label>
          <input
            :id="`bd-trig-time-${uid}`"
            type="time"
            class="bd-inp bd-triggerbox-time"
            :value="trigger.at ?? '09:00'"
            data-cy="bd-studio-trig-time"
            @input="set({ at: ($event.target as HTMLInputElement).value })"
          />
        </div>
        <div class="bd-fld">
          <span class="bd-lb">{{ t('bd.studioDaysLabel') }}</span>
          <div class="bd-daychips" role="group" :aria-label="t('bd.studioDaysLabel')">
            <button
              v-for="d in ISO_DAYS"
              :key="d.iso"
              type="button"
              class="bd-chip bd-daychip"
              :data-cy="`bd-studio-day-${d.iso}`"
              :aria-pressed="(trigger.days ?? []).includes(d.iso)"
              @click="toggleDay(d.iso)"
            >
              {{ t(d.key) }}
            </button>
          </div>
          <p class="bd-cap">{{ t('bd.studioEveryDayAt', { time: trigger.at ?? '--:--' }) }}</p>
        </div>
      </template>

      <!-- Intervalo (nuevo) -->
      <div v-else-if="trigger.kind === 'interval'" class="bd-fld">
        <label class="bd-lb" :for="`bd-trig-int-${uid}`">{{ t('bd.studioEveryLabel') }}</label>
        <input
          :id="`bd-trig-int-${uid}`"
          type="number"
          class="bd-inp bd-triggerbox-num"
          min="1"
          max="1440"
          :value="trigger.everyMin ?? 30"
          data-cy="bd-studio-trig-interval"
          @input="set({ everyMin: Math.max(1, Math.min(1440, Math.round(Number(($event.target as HTMLInputElement).value) || 1))) })"
        />
      </div>

      <!-- Timer legado: se muestra en segundos sin reescribir el kind -->
      <div v-else-if="trigger.kind === 'timer'" class="bd-fld">
        <label class="bd-lb" :for="`bd-trig-tim-${uid}`">{{ t('bd.studioEverySecLabel') }}</label>
        <input
          :id="`bd-trig-tim-${uid}`"
          type="number"
          class="bd-inp bd-triggerbox-num"
          min="1"
          max="86400"
          :value="trigger.everySec ?? 5"
          data-cy="bd-studio-trig-timer"
          @input="set({ everySec: Math.max(1, Math.round(Number(($event.target as HTMLInputElement).value) || 1)) })"
        />
      </div>

      <!-- Cambio de variable / var legado -->
      <div v-else-if="trigger.kind === 'change' || trigger.kind === 'var'" class="bd-fld">
        <label class="bd-lb" :for="`bd-trig-var-${uid}`">{{ t('bd.studioVarLabel') }}</label>
        <select
          :id="`bd-trig-var-${uid}`"
          class="bd-inp"
          :value="trigger.varName ?? ''"
          data-cy="bd-studio-trig-var"
          @change="set({ varName: ($event.target as HTMLSelectElement).value })"
        >
          <option value="">{{ t('bd.studioPickVar') }}</option>
          <option v-for="v in varList" :key="v.n" :value="v.n">{{ v.n }}</option>
          <option v-if="trigger.varName && !varList.some((v) => v.n === trigger.varName)" :value="trigger.varName">{{ trigger.varName }}</option>
        </select>
      </div>

      <!-- Condición -->
      <template v-else-if="trigger.kind === 'when'">
        <div class="bd-fld">
          <label class="bd-lb" :for="`bd-trig-cond-${uid}`">{{ t('bd.studioCondLabel') }}</label>
          <input
            :id="`bd-trig-cond-${uid}`"
            type="text"
            class="bd-inp bd-mono"
            spellcheck="false"
            autocomplete="off"
            :value="trigger.cond ?? ''"
            placeholder="contador > 3"
            data-cy="bd-studio-trig-cond"
            @input="set({ cond: ($event.target as HTMLInputElement).value })"
          />
          <span v-if="condBadgeText" class="bd-cap" :class="{ 'bd-err': condBadgeError }" data-cy="bd-studio-trig-cond-badge">{{ condBadgeText }}</span>
        </div>
        <div class="bd-fld">
          <label class="bd-lb" :for="`bd-trig-hold-${uid}`">{{ t('bd.studioHoldLabel') }}</label>
          <input
            :id="`bd-trig-hold-${uid}`"
            type="number"
            class="bd-inp bd-triggerbox-num"
            min="0"
            max="3600"
            :value="trigger.holdSec ?? 0"
            data-cy="bd-studio-trig-hold"
            @input="set({ holdSec: Math.max(0, Math.round(Number(($event.target as HTMLInputElement).value) || 0)) })"
          />
        </div>
      </template>

      <!-- Evento legado -->
      <div v-else-if="trigger.kind === 'event'" class="bd-fld">
        <label class="bd-lb" :for="`bd-trig-ev-${uid}`">{{ t('bd.studioEventLabel') }}</label>
        <input
          :id="`bd-trig-ev-${uid}`"
          type="text"
          class="bd-inp bd-mono"
          spellcheck="false"
          :value="trigger.event ?? ''"
          data-cy="bd-studio-trig-event"
          @input="set({ event: ($event.target as HTMLInputElement).value })"
        />
      </div>

      <p v-else-if="trigger.kind === 'start'" class="bd-cap">{{ t('bd.studioStartHint') }}</p>
      <p v-else-if="trigger.kind === 'load'" class="bd-cap">{{ t('bd.studioLoadHint') }}</p>
      <p v-else class="bd-cap">{{ t('bd.studioTriggerPending') }}</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { Clock, Timer, Variable, GitBranch, Power, Zap, RefreshCw, X } from 'lucide-vue-next'
import { useI18nStore } from '../../../composables/useI18n'
import { vars, getEnv } from '../../../composables/useVars'
import { ev, fmt } from '../../../composables/useExpressions'
import { describeTrigger, freshTrigger, type CreatableKind } from '../../../utils/automationText'

const { t } = useI18nStore()

const uid = Math.random().toString(36).slice(2, 8)

const props = withDefaults(defineProps<{
  modelValue: any
  removable?: boolean
  /** Muestra la tarjeta Evento en la rejilla (solo si el actual ya es event). */
  offerEvent?: boolean
}>(), { removable: false, offerEvent: undefined })

const emit = defineEmits<{ (e: 'update:modelValue', v: any): void; (e: 'remove'): void }>()

const trigger = computed<any>(() => props.modelValue ?? { kind: 'interval', everyMin: 30 })
const changing = ref(false)
const varList = computed(() => vars.value)

const ICONS: Record<string, any> = {
  time: Clock, interval: Timer, timer: Timer, change: Variable, var: Variable,
  when: GitBranch, start: Power, event: Zap, load: Clock,
}
const iconFor = (kind: string) => ICONS[kind] ?? Zap

const CARD_NAMES: Record<string, string> = {
  time: 'bd.studioCardTime', interval: 'bd.studioCardInterval', change: 'bd.studioCardChange',
  when: 'bd.studioCardWhen', start: 'bd.studioCardStart', event: 'bd.studioCardEvent',
  timer: 'bd.studioCardInterval', var: 'bd.studioCardChange', load: 'bd.studioOnPageLoad',
}
const cardName = (kind: string) => t(CARD_NAMES[kind] ?? 'bd.studioCardInterval')

const momentCards = computed(() => [
  { kind: 'time' as const, icon: Clock, name: t('bd.studioCardTime'), hint: t('bd.studioCardTimeHint') },
  { kind: 'interval' as const, icon: Timer, name: t('bd.studioCardInterval'), hint: t('bd.studioCardIntervalHint') },
  { kind: 'start' as const, icon: Power, name: t('bd.studioCardStart'), hint: t('bd.studioCardStartHint') },
])
const happenCards = computed(() => {
  const base = [
    { kind: 'change' as const, icon: Variable, name: t('bd.studioCardChange'), hint: t('bd.studioCardChangeHint') },
    { kind: 'when' as const, icon: GitBranch, name: t('bd.studioCardWhen'), hint: t('bd.studioCardWhenHint') },
  ]
  const offerEvent = props.offerEvent ?? trigger.value.kind === 'event'
  return offerEvent
    ? [...base, { kind: 'event' as const, icon: Zap, name: t('bd.studioCardEvent'), hint: t('bd.studioCardEventHint') }]
    : base
})

const ISO_DAYS = [
  { iso: 1, key: 'bd.studioDayMon' }, { iso: 2, key: 'bd.studioDayTue' },
  { iso: 3, key: 'bd.studioDayWed' }, { iso: 4, key: 'bd.studioDayThu' },
  { iso: 5, key: 'bd.studioDayFri' }, { iso: 6, key: 'bd.studioDaySat' },
  { iso: 7, key: 'bd.studioDaySun' },
]

function set(patch: Record<string, any>): void {
  emit('update:modelValue', { ...trigger.value, ...patch })
}

function pick(kind: CreatableKind): void {
  changing.value = false
  if (kind === trigger.value.kind) return
  emit('update:modelValue', freshTrigger(kind))
}

function toggleDay(iso: number): void {
  const days: number[] = Array.isArray(trigger.value.days) ? [...trigger.value.days] : []
  const at = days.indexOf(iso)
  if (at >= 0) days.splice(at, 1)
  else days.push(iso)
  days.sort((a, b) => a - b)
  set({ days })
}

const condBadge = computed<{ text: string; error: boolean } | null>(() => {
  if (trigger.value.kind !== 'when') return null
  const src = String(trigger.value.cond ?? '')
  if (!src.trim()) return { text: t('bd.studioCondAlways'), error: false }
  try {
    return { text: `${t('bd.studioCondNow')}: ${fmt(ev(src, getEnv()))}`, error: false }
  } catch (e: any) {
    return { text: String(e?.message ?? e), error: true }
  }
})
const condBadgeText = computed(() => condBadge.value?.text ?? '')
const condBadgeError = computed(() => condBadge.value?.error ?? false)
</script>

<style scoped>
.bd-triggerbox {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.bd-triggerbox-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.bd-triggerbox-head strong { font-weight: 500; }
.bd-triggerbox-summary { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bd-triggerbox-cards h4 {
  margin: 4px 0 8px;
  color: var(--bd-mu);
  font-size: 13px;
  font-weight: 500;
}
.bd-kindgrid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 8px;
  margin-bottom: 14px;
}
.bd-kindcard {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 2px 9px;
  align-items: center;
  padding: 10px 12px;
  border: 1px solid var(--bd-ln);
  border-radius: 12px;
  background: transparent;
  color: var(--bd-mu);
  text-align: left;
  cursor: pointer;
}
.bd-kindcard:hover { border-color: var(--bd-mu); color: var(--bd-ink); }
.bd-kindcard.on {
  border-color: var(--bd-ac);
  color: var(--bd-ink);
  background: var(--bd-as);
}
.bd-kindcard-name { font-weight: 500; color: var(--bd-ink); }
.bd-kindcard-hint { grid-column: 1 / -1; }
.bd-triggerbox-setup { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.bd-triggerbox-setup .bd-fld { margin-bottom: 0; }
.bd-triggerbox-time { width: 160px !important; flex: none; }
.bd-triggerbox-num { width: 160px !important; flex: none; }
.bd-daychips { display: flex; flex-wrap: wrap; gap: 6px; }
.bd-daychip { min-width: 44px; justify-content: center; }
</style>
