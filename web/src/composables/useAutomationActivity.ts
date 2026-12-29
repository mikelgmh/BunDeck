/**
 * Actividad en vivo del Studio (B2): polling de 3s a
 * GET /flow-automations/activity SOLO mientras el Studio está abierto.
 * Se pausa con el documento oculto (patrón de la casa) y se limpia por
 * completo al cerrar/desmontar (sin timers huérfanos).
 */
import { ref, watch, onUnmounted, type Ref } from 'vue'
import { fetchAutomationActivity, type AutomationActivity } from './useAutomations'

export interface AutomationActivityApi {
  activity: Ref<AutomationActivity>
  reload: () => Promise<void>
  lastByAutomation: (id: string) => AutomationActivity['runs'][number] | undefined
  failedToday: Ref<number>
}

export function useAutomationActivity(
  apiBase: string | Ref<string>,
  active: Ref<boolean>,
  intervalMs: number = 3000,
): AutomationActivityApi {
  const activity = ref<AutomationActivity>({ runs: [], running: [] })
  const failedToday = ref(0)
  let timer: ReturnType<typeof setInterval> | null = null

  const base = () => (typeof apiBase === 'string' ? apiBase : apiBase.value)

  const recomputeFailedToday = () => {
    const cutoff = Date.now() / 1000 - 24 * 3600
    failedToday.value = activity.value.runs.filter((r) => r.errors?.length && r.at >= cutoff).length
  }

  const reload = async () => {
    try {
      activity.value = await fetchAutomationActivity(base())
      recomputeFailedToday()
    } catch { /* best-effort: se reintenta en el siguiente tick */ }
  }

  const stop = () => {
    if (timer !== null) {
      clearInterval(timer)
      timer = null
    }
  }

  const start = () => {
    if (timer !== null) return
    void reload()
    timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      void reload()
    }, intervalMs)
    if (typeof (timer as any)?.unref === 'function') (timer as any).unref()
  }

  watch(active, (on) => {
    if (on) start()
    else stop()
  }, { immediate: true })

  onUnmounted(stop)

  const lastByAutomation = (id: string) => activity.value.runs.find((r) => r.id === id)

  return { activity, reload, lastByAutomation, failedToday }
}
