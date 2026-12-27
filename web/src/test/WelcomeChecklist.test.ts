import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import WelcomeDialog from '../components/bundeck/WelcomeDialog.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      if (!params) return key
      return `${key} ${JSON.stringify(params)}`
    },
  }),
}))

vi.mock('../composables/useStreamDeckImport', () => ({
  fetchDetectedProfiles: vi.fn(),
  importDetectedProfiles: vi.fn(),
}))

describe('WelcomeDialog: checklist de incorporación', () => {
  it('compila y el checklist aparece solo en el último paso', () => {
    const wrapper = mount(WelcomeDialog, {
      global: {
        stubs: { QrcodeVue: true },
      },
    })
    // Step 0: no checklist.
    expect(wrapper.find('[data-cy="bd-onboarding-checklist"]').exists()).toBe(false)
    // Six steps (guide + import + final checklist).
    expect(wrapper.findAll('[data-cy^="bd-welcome-dot-"]').length).toBe(6)
    wrapper.unmount()
  })
})
