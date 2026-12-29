import { computed, ref } from 'vue'

/**
 * Checklist de incorporación (1. crea perfil, 2. añade botón, 3. prueba
 * desde el móvil, 4. instala plugin). Vive en el último paso del
 * WelcomeDialog y persiste en localStorage. Las marcas son manuales a
 * propósito: el diálogo no tiene acceso al estado de perfiles/botones y
 * una auto-detección acoplada rompería su aislamiento (pregunta abierta:
 * hidratar desde el estado real cuando el diálogo reciba props).
 */

export type OnboardingId = 'profile' | 'button' | 'mobile' | 'plugin'

export const ONBOARDING_IDS: OnboardingId[] = ['profile', 'button', 'mobile', 'plugin']

const LS_KEY = 'bundeck:onboarding-v1'

function load(): Record<OnboardingId, boolean> {
  const base: Record<OnboardingId, boolean> = { profile: false, button: false, mobile: false, plugin: false }
  try {
    const raw = localStorage.getItem(LS_KEY)
    if (!raw) return base
    const data = JSON.parse(raw) as Partial<Record<OnboardingId, boolean>>
    for (const id of ONBOARDING_IDS) base[id] = data[id] === true
  } catch { /* sin storage: todo pendiente */ }
  return base
}

const done = ref<Record<OnboardingId, boolean>>(load())

function persist() {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(done.value))
  } catch { /* mejor esfuerzo */ }
}

export function useOnboardingChecklist() {
  const set = (id: OnboardingId, value: boolean) => {
    done.value = { ...done.value, [id]: value }
    persist()
  }
  const reset = () => {
    done.value = { profile: false, button: false, mobile: false, plugin: false }
    persist()
  }
  const doneCount = computed(() => ONBOARDING_IDS.filter((id) => done.value[id]).length)
  const allDone = computed(() => doneCount.value === ONBOARDING_IDS.length)
  return { done, set, reset, doneCount, allDone, total: ONBOARDING_IDS.length }
}
