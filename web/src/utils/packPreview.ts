import type { DeckWidget } from '../composables/useDeckLayouts'
import type { OnboardingPackPage } from '../composables/useOnboarding'

/**
 * Adaptador pack → DeckWidget para la preview viva (2.2).
 *
 * La preview renderiza los componentes REALES de la superficie de uso
 * (DeckWidgetView, el mismo que DeckUseView/DeckLayoutGrid) dentro de un
 * contenedor inert: en memoria, sin tocar BD ni el store del deck. Los
 * botones de pack son action-buttons del seed (kind action/clock/timer/
 * slider según el bloque); las acciones de superficie de control
 * (ControlSurface) no se usan en los packs de 2A, así que DeckWidgetView
 * es el render exacto, no una aproximación.
 */
export function packButtonToDeckWidget(
  page: OnboardingPackPage,
  button: OnboardingPackPage['buttons'][number],
  index: number,
): DeckWidget {
  const data: Record<string, any> = button.data ?? {}
  const cols = Math.max(1, page.cols || 5)
  const hasGeometry = button.x !== undefined || button.y !== undefined
  const position = button.position ?? index
  const x = hasGeometry ? Number(button.x ?? 0) : position % cols
  const y = hasGeometry ? Number(button.y ?? 0) : Math.floor(position / cols)
  const rawKind = String(button.kind ?? data.kind ?? 'action_button')
  const kind: DeckWidget['kind'] =
    rawKind === 'clock' ? 'clock' : rawKind === 'timer' ? 'timer' : rawKind === 'slider' ? 'slider' : 'action'
  const firstAction = Array.isArray(data.actions) ? data.actions[0] : undefined
  return {
    id: `${page.specId}#${index}`,
    kind,
    x,
    y,
    w: Math.max(1, Number(button.w ?? 1)),
    h: Math.max(1, Number(button.h ?? 1)),
    label: typeof data.label === 'string' ? data.label : undefined,
    icon: typeof data.icon === 'string' ? data.icon : undefined,
    color: typeof data.textColor === 'string' ? data.textColor : undefined,
    bg: typeof data.backgroundColor === 'string' ? data.backgroundColor : undefined,
    buttonPosition: button.position ?? null,
    varName: typeof data.varName === 'string' ? data.varName : firstAction?.parameters?.varName,
    seconds: typeof data.seconds === 'number' ? data.seconds : firstAction?.parameters?.seconds,
    timerMode: data.timerMode === 'stopwatch' ? 'stopwatch' : undefined,
    clockFormat: data.clockFormat === 'HH:MM:SS' ? 'HH:MM:SS' : undefined,
  }
}

export function packPageToDeckWidgets(page: OnboardingPackPage): DeckWidget[] {
  return page.buttons.map((b, i) => packButtonToDeckWidget(page, b, i))
}
