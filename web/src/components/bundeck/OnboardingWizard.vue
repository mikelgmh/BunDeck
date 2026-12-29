<template>
  <div
    class="bd-obw"
    data-cy="bd-onboarding-wizard"
    role="group"
    :aria-label="t('bd.onboardingTitle')"
    :aria-busy="busy ? 'true' : 'false'"
    v-bind="busy ? { inert: '' } : {}"
    @keydown.escape.prevent.stop="onEscape"
  >
    <nav class="bd-obw-rail" :aria-label="t('bd.onboardingTitle')">
      <ol class="bd-obw-steps">
        <li v-for="(stepDef, i) in steps" :key="stepDef.id" class="bd-obw-step">
          <button
            type="button"
            class="bd-obw-step-btn"
            :class="{ 'is-current': i === currentIndex, 'is-done': i < reachedIndex }"
            :aria-current="i === currentIndex ? 'step' : undefined"
            :disabled="busy || i > reachedIndex"
            :data-cy="`bd-onboarding-step-${stepDef.id}`"
            @click="goTo(i)"
          >
            <span class="bd-obw-step-mark" aria-hidden="true">
              <Check v-if="i < reachedIndex" :size="14" stroke-width="2.5" />
              <template v-else>{{ i + 1 }}</template>
            </span>
            <span class="bd-obw-step-label">{{ t(stepDef.titleKey) }}</span>
            <span
              v-if="stepDef.id === 'settings' && settingsPendingCount > 0"
              class="bd-obw-step-count"
              data-cy="bd-onboarding-settings-rail-count"
            >
              {{ settingsPendingCount }}
            </span>
            <span v-if="i < reachedIndex" class="bd-obw-sr-only">
              ({{ t('bd.onboardingStepDone') }})
            </span>
          </button>
        </li>
      </ol>
    </nav>

    <div class="bd-obw-main">
      <div ref="stepBodyRef" class="bd-obw-body bd-obw-anim">
        <h1 class="bd-obw-title">{{ t(currentStep.titleKey) }}</h1>
        <p class="bd-obw-desc">{{ t(currentStep.descKey) }}</p>
        <OnboardingLanguageStep
          v-if="currentStep.id === 'language'"
          :api-base="apiBase"
        />
        <OnboardingStyleStep
          v-else-if="currentStep.id === 'style'"
          v-model="styleChoice"
        />
        <!-- Look (W1): v-show como el resto tras apps — la elección no aplicada
             sobrevive a ir/volver por el rail; solo Continue la aplica. -->
        <OnboardingLookStep
          v-show="currentStep.id === 'look'"
          ref="lookStepRef"
          :initial="lookChoice"
          :preview-page="lookPreviewPage"
          :preview-loading="packsStatus === 'loading'"
        />
        <!-- Apps siempre montado (v-show): la detección arranca al abrir el
          wizard y los toggles sobreviven al ir y volver entre pasos. -->
        <OnboardingAppsStep
          v-show="currentStep.id === 'apps'"
          ref="appsStepRef"
          :api-base="apiBase"
          :restored-toggles="restoredAppToggles"
          @toggles-change="refreshAppChosenIds"
        />
        <OnboardingPacksStep
          v-show="currentStep.id === 'packs'"
          v-model="selectedPackIds"
          :packs="packs"
          :status="packsStatus"
          :plugin-signals="detectionSignals"
          :autos-enabled="autosEnabled"
          :on-retry="loadPacks"
          @update:autos-enabled="(v: boolean) => { autosEnabled = v }"
        />
        <OnboardingPagesStep
          v-show="currentStep.id === 'pages'"
          v-model="selectedPageSpecIds"
          :packs="packs"
          :status="packsStatus"
          :selected-pack-ids="selectedPackIds"
          :on-retry="loadPacks"
        />
        <OnboardingSettingsStep
          v-show="currentStep.id === 'settings'"
          ref="settingsStepRef"
          :api-base="apiBase"
          :chosen-plugin-ids="chosenPluginIds"
          :later-plugin-ids="laterPluginIds"
          :plugin-names="pluginNames"
          :active="currentStep.id === 'settings'"
          @pending-change="(n, ids) => { settingsPendingCount = n; settingsPendingIds = ids }"
        />
        <OnboardingConnectStep
          v-show="currentStep.id === 'connect'"
          :api-base="apiBase"
          :active="currentStep.id === 'connect'"
          :diagnostic-pending-plugin-ids="settingsPendingIds"
        />
      </div>

      <footer class="bd-obw-foot">
        <p v-if="error" class="bd-obw-error" role="alert" data-cy="bd-onboarding-error">
          {{ error }}
        </p>
        <div class="bd-obw-foot-row">
          <button
            type="button"
            class="bd-btn"
            :disabled="busy"
            data-cy="bd-onboarding-skip-step"
            @click="skipStep"
          >
            {{ t('bd.onboardingSkipStep') }}
          </button>
          <button
            type="button"
            class="bd-btn"
            :disabled="busy"
            data-cy="bd-onboarding-skip-all"
            @click="emit('skipAll')"
          >
            {{ t('bd.onboardingSkipSetup') }}
          </button>
          <span class="bd-obw-sp" />
          <span class="bd-obw-counter" data-cy="bd-onboarding-step-counter">
            {{ t('bd.onboardingStepOf', { current: currentIndex + 1, total: steps.length }) }}
          </span>
          <button
            type="button"
            class="bd-btn bd-pri"
            :disabled="busy"
            data-cy="bd-onboarding-continue"
            @click="continueNext"
          >
            {{ isLast ? t('bd.onboardingFinish') : t('bd.onboardingContinue') }}
          </button>
        </div>
      </footer>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { bdAnimations } from '../../composables/useBunDeckUi'
import { Check } from 'lucide-vue-next'
import { useI18nStore } from '../../composables/useI18n'
import { loadWizardState, saveWizardState, buildPackAutomationPayload, type OnboardingCompletePayload, type OnboardingLookChoice, type OnboardingPack, type OnboardingPackPage, type OnboardingStyleChoice } from '../../composables/useOnboarding'
import OnboardingLanguageStep from './OnboardingLanguageStep.vue'
import OnboardingStyleStep from './OnboardingStyleStep.vue'
import OnboardingLookStep from './OnboardingLookStep.vue'
import OnboardingAppsStep from './OnboardingAppsStep.vue'
import OnboardingConnectStep from './OnboardingConnectStep.vue'
import OnboardingPacksStep from './OnboardingPacksStep.vue'
import OnboardingPagesStep from './OnboardingPagesStep.vue'
import OnboardingSettingsStep from './OnboardingSettingsStep.vue'
import { collectPluginIdsFromActions } from '../../utils/pluginSettings'

/**
 * OnboardingWizard — shell + pasos de la Fase 1 del wizard de primer
 * arranque. Pasos visibles: language, style, apps, connect (el array es
 * extensible: la Fase 2 insertará profiles/pages/settings entre apps y
 * connect). Cada paso registra su elección en sesión al pulsar Continue
 * (idioma es inmediata vía el store i18n); nada destructivo se aplica
 * hasta `complete`, que delega en el padre con el payload acumulado.
 *
 * Semántica de salida: `complete` (último paso con Continuar/Saltar,
 * payload con estilo y toggles de apps) y `skipAll` (saltar todo sin
 * aplicar elecciones pendientes). El PADRE aplica en orden, persiste
 * `onboarded=true` solo tras el resto sin error y cierra; mientras tanto
 * pasa `busy` (inert + botones deshabilitados) y `error` (role="alert").
 * Esc no hace nada: ni completa ni salta (solo se detiene aquí para que
 * el atajo global de la app no cierre nada por accidente). Saltar un paso
 * avanza sin aplicar la elección de ESE paso (en style vuelve a complete).
 */
export interface OnboardingStepDef {
  id: string
  titleKey: string
  descKey: string
}

const props = withDefaults(
  defineProps<{
    /** Guardando en el servidor: contenido inert/busy, sin navegación. */
    busy?: boolean
    /** Error de guardado ya traducido por el padre (role="alert"). */
    error?: string
    /** Base API (`.../api/v1`) para idioma/apps/connect del host. */
    apiBase?: string
    /** Nombres de plugin para el paso settings (desde el detalle del daemon). */
    pluginNames?: Record<string, string>
  }>(),
  { busy: false, error: '', apiBase: '', pluginNames: () => ({}) },
)

const emit = defineEmits<{
  (e: 'complete', payload: OnboardingCompletePayload): void
  (e: 'skipAll'): void
}>()

const { t } = useI18nStore()

/** Pasos visibles: Fase 1 (language/style/apps) + Fase 2A (packs/pages)
 *  + Fase 2B (settings) + connect. */
const steps: OnboardingStepDef[] = [
  { id: 'language', titleKey: 'bd.onboardingStepLanguage', descKey: 'bd.onboardingStepLanguageDesc' },
  { id: 'style', titleKey: 'bd.onboardingStepStyle', descKey: 'bd.onboardingStepStyleDesc' },
  { id: 'look', titleKey: 'bd.onboardingStepLook', descKey: 'bd.onboardingStepLookDesc' },
  { id: 'apps', titleKey: 'bd.onboardingStepApps', descKey: 'bd.onboardingStepAppsDesc' },
  { id: 'packs', titleKey: 'bd.onboardingStepPacks', descKey: 'bd.onboardingStepPacksDesc' },
  { id: 'pages', titleKey: 'bd.onboardingStepPages', descKey: 'bd.onboardingStepPagesDesc' },
  { id: 'settings', titleKey: 'bd.onboardingStepSettings', descKey: 'bd.onboardingStepSettingsDesc' },
  { id: 'connect', titleKey: 'bd.onboardingStepConnect', descKey: 'bd.onboardingStepConnectDesc' },
]

/** Estado restaurado al montar (2.5): si hay estado válido de la misma
 *  versión, se aterriza donde estaba el usuario con el rail coherente;
 *  corrupto/ausente ⇒ arranque en frío. Los ids desconocidos se podan
 *  contra detect/catálogo al cargar (nunca llegan a finish). */
const restoredState = loadWizardState()
const stepIndexById = (id: string) => steps.findIndex((s) => s.id === id)
const restoredCurrentIdx = Math.max(0, stepIndexById(restoredState?.currentStepId ?? ''))
const restoredReachedIdx = Math.max(restoredCurrentIdx, Math.max(0, stepIndexById(restoredState?.reachedStepId ?? '')))

/** Elección del paso style en sesión (default complete = seed actual).
 *  Saltar el paso la devuelve a complete (sin aplicar nada). */
const styleChoice = ref<OnboardingStyleChoice>(restoredState?.style ?? 'complete')

/**
 * Elección look ya APLICADA (W1): null = ninguna aplicada en esta sesión
 * (el paso parte de las prefs vigentes). Continue del paso la aplica y la
 * guarda aquí (y en la sesión vía el watch de abajo); Skip no la toca y el
 * paso vuelve a este valor con resetToApplied().
 */
const lookChoice = ref<OnboardingLookChoice | null>(restoredState?.look ?? null)
const lookStepRef = ref<InstanceType<typeof OnboardingLookStep> | null>(null)

const appsStepRef = ref<InstanceType<typeof OnboardingAppsStep> | null>(null)
const settingsStepRef = ref<InstanceType<typeof OnboardingSettingsStep> | null>(null)
const settingsPendingCount = ref(0)
const settingsPendingIds = ref<string[]>([])

/** Conjunto "elegidos" (a) del paso settings: enabled tras finish según el
 *  estado de sesión del paso apps (getter compartido del propio paso). */
const appChosenIds = ref<string[]>([])
/** Señales del servidor para el match de packs (W3) y el grupo «después» (W4). */
const detectionSignals = ref<Record<string, { detected: boolean | null; inUse: boolean; enabled: boolean }>>({})
const untouchedEnabledIds = ref<string[]>([])
function refreshAppChosenIds() {
  appChosenIds.value = appsStepRef.value?.getFinalEnabledIds() ?? []
  appSessionToggles.value = appsStepRef.value?.getSessionToggles() ?? appSessionToggles.value
  detectionSignals.value = appsStepRef.value?.getDetectionSignals() ?? {}
  untouchedEnabledIds.value = appsStepRef.value?.getUntouchedEnabledIds() ?? []
}

/** Conjunto "elegidos" (b): pluginIds de packs/páginas seleccionados. */
const packChosenIds = computed<string[]>(() => {
  const ids = new Set<string>()
  const pages: OnboardingPackPage[] = []
  for (const pack of packs.value) {
    if (selectedPackIds.value.includes(pack.id)) pages.push(...pack.pages)
  }
  for (const pack of packs.value) {
    for (const page of pack.pages) {
      if (selectedPageSpecIds.value.includes(page.specId)) pages.push(page)
    }
  }
  for (const page of pages) collectPluginIdsFromActions(page.buttons, ids)
  return [...ids]
})

const chosenPluginIds = computed<string[]>(() => [...new Set([...appChosenIds.value, ...packChosenIds.value])])

/**
 * Grupo «después» de settings (W4): habilitados en el servidor, no tocados en
 * apps y no pedidos por los packs/páginas elegidos. (Los elegidos (a) ya
 * incluyen a todo habilitado final, así que «no elegido» se mide contra lo
 * que el usuario eligió de verdad: toggles de apps + packs.)
 */
const laterPluginIds = computed<string[]>(() =>
  untouchedEnabledIds.value.filter(
    (id) => !packChosenIds.value.includes(id) && !Object.prototype.hasOwnProperty.call(appSessionToggles.value, id),
  ),
)

/** Selección de packs/páginas en sesión (2A): nada preseleccionado y nada
 *  escrito en BD hasta finish; saltar cada paso la descarta. Al restaurar
 *  (2.5) arrancan con lo persistido y se podan contra el catálogo al cargar. */
const selectedPackIds = ref<string[]>(restoredState?.packIds ?? [])
/** Fase C4: switch de automatizaciones de pack; estados viejos sin campo = ON. */
const autosEnabled = ref<boolean>(restoredState?.autosEnabled ?? true)
const selectedPageSpecIds = ref<string[]>(restoredState?.pageSpecIds ?? [])
const restoredAppToggles = ref<Record<string, boolean>>(restoredState?.appToggles ?? {})
const appSessionToggles = ref<Record<string, boolean>>({ ...restoredAppToggles.value })
const settingsVisited = ref(restoredState?.settingsVisited ?? false)

/** Catálogo de packs cargado una vez al abrir el wizard (packs y pages lo
 *  comparten; la preview lo consume en memoria). */
const packs = ref<OnboardingPack[]>([])

/** Página real para la preview del paso look (W1): la primera del catálogo. */
const lookPreviewPage = computed(() => packs.value[0]?.pages[0] ?? null)
const packsStatus = ref<'loading' | 'error' | 'ready'>('loading')

async function loadPacks() {
  if (!props.apiBase) {
    packsStatus.value = 'error'
    return
  }
  packsStatus.value = 'loading'
  try {
    const res = await fetch(`${props.apiBase}/onboarding/packs`, {
      signal: AbortSignal.timeout(10000),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const body = await res.json()
    if (!Array.isArray(body?.packs)) throw new Error('Respuesta de packs inválida')
    packs.value = body.packs as OnboardingPack[]
    packsStatus.value = 'ready'
  } catch {
    packsStatus.value = 'error'
  }
}

onMounted(() => {
  void loadPacks()
})

watch(
  () => props.apiBase,
  (base) => {
    if (base && packsStatus.value === 'error' && !packs.value.length) void loadPacks()
  },
)

// Si un pack pasa a estar seleccionado, sus páginas salen de la selección
// de sueltas (el servidor también lo guarda, pero la sesión queda limpia).
watch(selectedPackIds, (packIds) => {
  if (!selectedPageSpecIds.value.length) return
  const excluded = new Set(
    packs.value.filter((p) => packIds.includes(p.id)).flatMap((p) => p.pages.map((pg) => pg.specId)),
  )
  selectedPageSpecIds.value = selectedPageSpecIds.value.filter((s) => !excluded.has(s))
})

const currentIndex = ref(restoredCurrentIdx)
/** Mayor índice alcanzado: futuros (>reached) deshabilitados, anteriores
 *  son navegables (volver atrás reabre el paso ya visitado). */
const reachedIndex = ref(restoredReachedIdx)

const currentStep = computed(() => steps[currentIndex.value])
const isLast = computed(() => currentIndex.value === steps.length - 1)

const stepBodyRef = ref<HTMLElement | null>(null)

watch(
  () => currentStep.value.id,
  (id) => {
    if (id === 'settings') settingsVisited.value = true
    // Entrada animada del paso (3.3): reinicia la animación sin remontar los
    // cuerpos siempre-montados (apps/packs/pages/settings/connect). Con el
    // ajuste de animaciones apagado no se aplica; prefers-reduced-motion
    // anula la animación en el CSS scoped de abajo.
    const el = stepBodyRef.value
    if (el && bdAnimations.value) {
      el.classList.remove('bd-obw-anim')
      void el.offsetWidth
      el.classList.add('bd-obw-anim')
    }
  },
  { immediate: true },
)

/** Persistencia 2.5: solo ids/elecciones/paso (nunca valores de ajustes).
 *  Se actualiza al cambiar cada elección o paso; al recargar NO se borra
 *  (ese es su propósito) y al finish/skip con éxito el padre lo limpia. */
watch(
  [currentIndex, reachedIndex, styleChoice, selectedPackIds, selectedPageSpecIds, settingsVisited, appSessionToggles, lookChoice, autosEnabled],
  () => {
    saveWizardState({
      v: 1,
      currentStepId: steps[currentIndex.value]?.id ?? '',
      reachedStepId: steps[reachedIndex.value]?.id ?? '',
      style: styleChoice.value,
      appToggles: { ...appSessionToggles.value },
      packIds: [...selectedPackIds.value],
      pageSpecIds: [...selectedPageSpecIds.value],
      settingsVisited: settingsVisited.value,
      look: lookChoice.value,
      autosEnabled: autosEnabled.value,
    })
  },
  { deep: true },
)

/** Poda de ids restaurados desconocidos contra el catálogo ya cargado:
 *  nunca rompe el wizard ni deja elecciones imposibles para finish. */
watch(packsStatus, (status) => {
  if (status !== 'ready') return
  const packIds = new Set(packs.value.map((p) => p.id))
  const specIds = new Set(packs.value.flatMap((p) => p.pages.map((pg) => pg.specId)))
  selectedPackIds.value = selectedPackIds.value.filter((id) => packIds.has(id))
  selectedPageSpecIds.value = selectedPageSpecIds.value.filter((id) => specIds.has(id))
})

function goTo(i: number) {
  if (props.busy) return
  if (i < 0 || i > reachedIndex.value || i >= steps.length) return
  if (currentStep.value.id === 'settings' && steps[i].id !== 'settings') {
    void settingsStepRef.value?.flushCompletedSettings()
  }
  currentIndex.value = i
}

function advance() {
  if (currentIndex.value < steps.length - 1) {
    currentIndex.value++
    reachedIndex.value = Math.max(reachedIndex.value, currentIndex.value)
  }
}

function completePayload(): OnboardingCompletePayload {
  return {
    style: styleChoice.value,
    pluginToggles: appsStepRef.value?.getChangedToggles() ?? [],
    packIds: [...selectedPackIds.value],
    pageSpecIds: [...selectedPageSpecIds.value],
    autosEnabled: autosEnabled.value,
    packAutomations: buildPackAutomationPayload(
      packs.value,
      selectedPackIds.value,
      autosEnabled.value,
      (templateId) => t(`bd.tpl_${templateId}`),
    ),
  }
}

async function continueNext() {
  if (props.busy) return
  // onReady del paso saliente: idioma ya persistió al elegir; style/apps
  // solo registran en sesión (este estado). Settings reintenta guardar
  // los plugins completos con guardado fallido antes de avanzar. Nada
  // destructivo se aplica hasta finish.
  if (currentStep.value.id === 'settings') {
    await settingsStepRef.value?.flushCompletedSettings()
  }
  // Look (W1): salir hacia adelante con Continue SÍ aplica paleta+modo por el
  // canal global (y guarda la elección aplicada en la sesión). La navegación
  // por el rail (goTo) no aplica nada hasta este Continue.
  if (currentStep.value.id === 'look') {
    lookChoice.value = lookStepRef.value?.applyChoice() ?? lookChoice.value
  }
  if (isLast.value) emit('complete', completePayload())
  else advance()
}

function skipStep() {
  if (props.busy) return
  // Saltar un paso avanza SIN aplicar su elección: en style se descarta
  // la elección (vuelve al default complete, que no toca perfiles); en
  // apps se restauran los toggles iniciales sin tocar el servidor.
  if (currentStep.value.id === 'style') styleChoice.value = 'complete'
  if (currentStep.value.id === 'look') lookStepRef.value?.resetToApplied()
  if (currentStep.value.id === 'apps') appsStepRef.value?.resetToggles()
  if (currentStep.value.id === 'packs') selectedPackIds.value = []
  if (currentStep.value.id === 'pages') selectedPageSpecIds.value = []
  if (isLast.value) emit('complete', completePayload())
  else advance()
}

function onEscape(e: KeyboardEvent) {
  // Esc no completa ni salta setup: se traga aquí (el handler ya hace
  // preventDefault + stopPropagation vía modificadores).
  e.preventDefault()
  e.stopPropagation()
}

defineExpose({ steps })
</script>

<style scoped>
.bd-obw {
  min-height: 100dvh;
  display: grid;
  grid-template-columns: 248px minmax(0, 1fr);
  background: var(--bd-bg, #17181b);
  color: var(--bd-ink, #e8e9eb);
}
.bd-obw-rail {
  border-right: 1px solid var(--bd-ln, #2f333a);
  padding: 20px 14px;
  min-width: 0;
}
.bd-obw-steps {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.bd-obw-step-btn {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 40px;
  padding: 8px 10px;
  border: 1px solid transparent;
  border-radius: 10px;
  background: transparent;
  color: var(--bd-mu, #9aa0a8);
  font: inherit;
  font-size: 14px;
  text-align: left;
  cursor: pointer;
}
.bd-obw-step-btn:hover:not(:disabled) {
  background: var(--bd-sf, #202226);
  color: var(--bd-ink, #e8e9eb);
}
.bd-obw-step-btn:focus-visible {
  outline: 2px solid var(--bd-ac, #e0a84a);
  outline-offset: 2px;
}
.bd-obw-step-btn:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}
.bd-obw-step-btn.is-current {
  background: var(--bd-sf, #202226);
  border-color: var(--bd-ln, #2f333a);
  color: var(--bd-ink, #e8e9eb);
  font-weight: 600;
}
.bd-obw-step-mark {
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 999px;
  border: 1px solid var(--bd-ln, #2f333a);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.bd-obw-step-btn.is-done .bd-obw-step-mark {
  color: var(--bd-ac, #e0a84a);
  border-color: var(--bd-ac, #e0a84a);
}
.bd-obw-step-label {
  min-width: 0;
  overflow-wrap: anywhere;
}
.bd-obw-step-count {
  flex: none;
  margin-left: auto;
  min-width: 22px;
  text-align: center;
  font-size: 12px;
  font-weight: 700;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--bd-ac, #e0a84a);
  color: var(--bd-ac, #e0a84a);
}
.bd-obw-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
.bd-obw-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 100%;
}
.bd-obw-body {
  flex: 1;
  width: 100%;
  max-width: 720px;
  margin: 0 auto;
  padding: 40px 28px 24px;
  box-sizing: border-box;
  min-width: 0;
}
@keyframes bd-obw-in {
  from {
    opacity: 0;
    transform: translateY(8px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
.bd-obw-anim {
  animation: bd-obw-in 260ms ease-out;
}
.bd-obw-title {
  font-size: clamp(26px, 4vw, 40px);
  line-height: 1.15;
  margin: 0 0 12px;
}
.bd-obw-desc {
  max-width: 60ch;
  margin: 0 0 20px;
  color: var(--bd-mu, #9aa0a8);
  line-height: 1.5;
}
.bd-obw-placeholder {
  color: var(--bd-mu, #9aa0a8);
  line-height: 1.5;
}
.bd-obw-foot {
  border-top: 1px solid var(--bd-ln, #2f333a);
  padding: 14px 20px calc(14px + env(safe-area-inset-bottom, 0px));
}
.bd-obw-error {
  margin: 0 0 10px;
  color: var(--bd-dng, #ec8e7e);
  line-height: 1.5;
}
.bd-obw-foot-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.bd-obw-foot-row .bd-btn:focus-visible {
  outline: 2px solid var(--bd-ac, #e0a84a);
  outline-offset: 2px;
}
.bd-obw-sp {
  flex: 1;
}
.bd-obw-counter {
  color: var(--bd-mu, #9aa0a8);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
/* Ancho estrecho: el rail colapsa a lista horizontal superior,
   con wrap (sin scroll horizontal). */
@media (max-width: 720px) {
  .bd-obw {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr);
  }
  .bd-obw-foot {
    padding-left: 12px;
    padding-right: 12px;
  }
  .bd-obw-foot-row {
    gap: 8px;
  }
  .bd-obw-counter {
    order: 5;
    width: 100%;
    text-align: right;
  }
  .bd-obw-rail {
    border-right: none;
    border-bottom: 1px solid var(--bd-ln, #2f333a);
    padding: 12px 14px;
  }
  .bd-obw-steps {
    flex-direction: row;
    flex-wrap: wrap;
  }
  .bd-obw-step {
    flex: 1 1 auto;
    min-width: 0;
  }
  .bd-obw-body {
    padding: 24px 18px 16px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .bd-obw * {
    transition: none !important;
    animation: none !important;
  }
}
</style>
