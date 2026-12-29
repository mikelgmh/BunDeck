<template>
  <section
    v-if="currentStep"
    ref="cardRef"
    class="bd-tour"
    :class="{ 'bd-tour--anim': bdAnimations }"
    role="dialog"
    :aria-label="t('bd.tourTitle')"
    data-cy="bd-tour"
    :style="cardStyle"
  >
    <h2 class="bd-tour-title">{{ t(currentStep.titleKey) }}</h2>
    <p class="bd-tour-body">{{ t(currentStep.bodyKey) }}</p>
    <div class="bd-tour-foot">
      <button type="button" class="bd-btn" data-cy="bd-tour-skip" @click="finish">
        {{ t('bd.tourSkip') }}
      </button>
      <span class="bd-tour-progress" data-cy="bd-tour-progress">
        {{ t('bd.onboardingStepOf', { current: index + 1, total: visibleSteps.length }) }}
      </span>
      <span class="bd-sp" />
      <button
        v-if="index > 0"
        type="button"
        class="bd-btn"
        data-cy="bd-tour-prev"
        @click="prev"
      >
        {{ t('bd.welcomePrev') }}
      </button>
      <button
        v-if="!isLast"
        ref="nextBtnRef"
        type="button"
        class="bd-btn bd-pri"
        data-cy="bd-tour-next"
        @click="next"
      >
        {{ t('bd.welcomeNext') }}
      </button>
      <button
        v-else
        ref="nextBtnRef"
        type="button"
        class="bd-btn bd-pri"
        data-cy="bd-tour-done"
        @click="finish"
      >
        {{ t('bd.tourDone') }}
      </button>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, getCurrentInstance, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { useI18nStore } from '../../composables/useI18n'
import { bdAnimations } from '../../composables/useBunDeckUi'

/**
 * Tour post-wizard con coachmarks ligeros (4.1): tarjeta anclada junto a
 * elementos REALES de la superficie host (perfiles, biblioteca, QR,
 * plugins, paleta Ctrl+K vía el botón de ajustes). NO es el tour
 * practicable de DashHub (sin páginas de práctica ni fetch fingido):
 * marcadores informativos que no bloquean la app. Los pasos cuyo target
 * no existe o está oculto se omiten en silencio y el progreso M refleja
 * solo los mostrados. Esc = saltar (esto es el tour, no el wizard).
 * Sin animación si el ajuste global de animaciones está apagado o hay
 * prefers-reduced-motion (CSS scoped).
 */
interface TourStepDef {
  selector: string
  titleKey: string
  bodyKey: string
}

const emit = defineEmits<{ (e: 'done'): void }>()

const { t } = useI18nStore()

const STEP_DEFS: TourStepDef[] = [
  { selector: '[data-cy="bd-profile-tab"]', titleKey: 'bd.tourProfilesTitle', bodyKey: 'bd.tourProfilesBody' },
  { selector: '#bd-drw', titleKey: 'bd.tourLibraryTitle', bodyKey: 'bd.tourLibraryBody' },
  { selector: '[data-cy="bd-open-qr"]', titleKey: 'bd.tourQrTitle', bodyKey: 'bd.tourQrBody' },
  { selector: '[data-cy="bd-open-plugins"]', titleKey: 'bd.tourPluginsTitle', bodyKey: 'bd.tourPluginsBody' },
  { selector: '[data-cy="bd-open-settings"]', titleKey: 'bd.tourPaletteTitle', bodyKey: 'bd.tourPaletteBody' },
]

function findTarget(selector: string): HTMLElement | null {
  try {
    // El tour vive dentro de .bundeck: buscar desde la raíz de ese árbol
    // (en navegador es el document; montar en tests detached también vale).
    const anchor = (cardRef.value as unknown as Node | null)
      ?? (getCurrentInstance()?.proxy as any)?.$el as Node | undefined
    let root: Element | null = (anchor as Element | undefined) ?? null
    while (root?.parentElement) root = root.parentElement
    const el = (root?.querySelector(selector) ?? document.querySelector(selector)) as HTMLElement | null
    return el
  } catch {
    return null
  }
}

function targetVisible(selector: string): HTMLElement | null {
  const el = findTarget(selector)
  if (!el) return null
  try {
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    return el
  } catch {
    return null
  }
}

const visibleSteps = ref<TourStepDef[]>([])
const index = ref(0)
const finished = ref(false)
const cardRef = ref<HTMLElement | null>(null)
const nextBtnRef = ref<HTMLElement | null>(null)
const cardPos = ref<{ left: number; top: number }>({ left: 12, top: 12 })

const currentStep = computed(() => visibleSteps.value[index.value] ?? null)
const isLast = computed(() => index.value >= visibleSteps.value.length - 1)

const cardStyle = computed(() => ({
  left: `${cardPos.value.left}px`,
  top: `${cardPos.value.top}px`,
}))

function positionCard() {
  const step = currentStep.value
  const el = step ? targetVisible(step.selector) : null
  if (!el) return
  const rect = el.getBoundingClientRect()
  const cardW = Math.min(330, Math.max(240, window.innerWidth - 24))
  const cardH = cardRef.value?.offsetHeight ?? 180
  let left = rect.left
  left = Math.min(Math.max(8, left), Math.max(8, window.innerWidth - cardW - 8))
  let top = rect.bottom + 12
  if (top + cardH > window.innerHeight - 8) top = rect.top - cardH - 12
  top = Math.min(Math.max(8, top), Math.max(8, window.innerHeight - cardH - 8))
  cardPos.value = { left, top }
}

function focusNext() {
  void nextTick(() => {
    positionCard()
    nextBtnRef.value?.focus()
  })
}

function next() {
  if (isLast.value) {
    finish()
    return
  }
  // Si el siguiente target desapareció, sáltalo también en silencio.
  let n = index.value + 1
  while (n < visibleSteps.value.length && !targetVisible(visibleSteps.value[n].selector)) n++
  if (n >= visibleSteps.value.length) {
    finish()
    return
  }
  index.value = n
  focusNext()
}

function prev() {
  let n = index.value - 1
  while (n >= 0 && !targetVisible(visibleSteps.value[n].selector)) n--
  if (n < 0) return
  index.value = n
  focusNext()
}

function finish() {
  if (finished.value) return
  finished.value = true
  emit('done')
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.preventDefault()
    finish()
  }
}

function onResize() {
  positionCard()
}

onMounted(() => {
  visibleSteps.value = STEP_DEFS.filter((s) => targetVisible(s.selector) !== null)
  if (!visibleSteps.value.length) {
    finish()
    return
  }
  index.value = 0
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('resize', onResize)
  focusNext()
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('resize', onResize)
})
</script>

<style scoped>
.bd-tour {
  position: fixed;
  z-index: 120;
  width: min(330px, calc(100vw - 16px));
  box-sizing: border-box;
  border: 1px solid var(--bd-ln, #2f333a);
  border-radius: 14px;
  background: var(--bd-sf, #202226);
  color: var(--bd-ink, #e8e9eb);
  padding: 14px 16px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.35);
}
.bd-tour--anim {
  animation: bd-tour-in 180ms ease-out;
}
@keyframes bd-tour-in {
  from {
    opacity: 0;
    transform: translateY(6px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
.bd-tour-title {
  font-size: 15px;
  margin: 0 0 6px;
}
.bd-tour-body {
  color: var(--bd-mu, #9aa0a8);
  line-height: 1.5;
  margin: 0 0 12px;
}
.bd-tour-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.bd-tour-progress {
  font-size: 12px;
  color: var(--bd-mu, #9aa0a8);
  font-variant-numeric: tabular-nums;
}
.bd-tour-foot .bd-btn:focus-visible {
  outline: 2px solid var(--bd-ac, #e0a84a);
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .bd-tour--anim {
    animation: none;
  }
}
</style>
