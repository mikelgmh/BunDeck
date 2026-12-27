import { describe, it, expect, vi } from 'vitest'
import StageBoard from '../components/bundeck/StageBoard.vue'
import KeyInspector from '../components/bundeck/KeyInspector.vue'
// Import only: proves BunDeckApp + SettingsDialog compile with the
// new wiring (tap/long-press-ms/pressActions) without mounting them.
import BunDeckApp from '../components/bundeck/BunDeckApp.vue'
import SettingsDialog from '../components/bundeck/SettingsDialog.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {},
  }),
}))

/**
 * Phase A+B wiring contract: StageBoard emits button-tap and accepts
 * long-press-ms; KeyInspector exposes press:* subtabs and typed drops.
 * If someone renames an emit/prop, it fails here and not in production.
 */
describe('cableado press-kind entre componentes', () => {
  it('StageBoard declara button-tap y long-press-ms', () => {
    const emits = (StageBoard as any).emits ?? []
    expect(emits).toContain('button-tap')
    expect(emits).toContain('button-long-press')
    const props = (StageBoard as any).props ?? {}
    expect('longPressMs' in props).toBe(true)
  })

  it('KeyInspector declara open-palette y action-drop-selected', () => {
    const emits = (KeyInspector as any).emits ?? []
    expect(emits).toContain('open-palette')
    expect(emits).toContain('action-drop-selected')
    expect(emits).toContain('update-field')
  })

  it('BunDeckApp y SettingsDialog importan sin romperse', () => {
    expect(typeof BunDeckApp).toBe('object')
    expect(typeof SettingsDialog).toBe('object')
  })
})
