import { computed, ref } from 'vue'

/**
 * Onboarding checklist (1. create profile, 2. add button, 3. test
 * from the phone, 4. install plugin). Lives in the last
 * WelcomeDialog step and persists in localStorage. Ticks are manual on
 * purpose: the dialog has no access to profile/button state and
 * coupled auto-detection would break its isolation (open question:
 * hydrate from real state when the dialog receives props).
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
  } catch { /* no storage: everything pending */ }
  return base
}

const done = ref<Record<OnboardingId, boolean>>(load())

function persist() {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(done.value))
  } catch { /* best effort */ }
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
