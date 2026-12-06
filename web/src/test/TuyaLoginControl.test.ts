import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import TuyaLoginControl from '../components/bundeck/widgets/TuyaLoginControl.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {}
  })
}))

vi.mock('qrcode.vue', () => ({
  default: { name: 'QrcodeVue', props: ['value'], template: '<svg data-cy="tuya-qr-mock" />' }
}))

function mockExecuteOnce(result: any) {
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true,
    json: async () => ({ success: true, result }),
  } as any)))
}

beforeEach(() => {
  vi.unstubAllGlobals()
})

describe('TuyaLoginControl: vinculación por QR', () => {
  it('pide el código de usuario antes de generar el QR', async () => {
    const wrapper = mount(TuyaLoginControl, { props: { action: { type: 'tuya.login-qr', parameters: {} } } })
    await wrapper.find('.action-button').trigger('click')
    expect(wrapper.find('.feedback.error').exists()).toBe(true)
    expect(vi.mocked(fetch ?? (() => {}) as any)).not.toHaveBeenCalled
    wrapper.unmount()
  })

  it('generar QR llama a tuya.login-qr y muestra el QR', async () => {
    mockExecuteOnce({ qrPayload: 'tuyaSmart--qrLogin?token=Q1', qrToken: 'Q1' })
    const wrapper = mount(TuyaLoginControl, { props: { action: { type: 'tuya.login-qr', parameters: {} } } })
    await wrapper.find('input').setValue('USER-1')
    await wrapper.find('.action-button').trigger('click')
    await wrapper.vm.$nextTick()
    await wrapper.vm.$nextTick()
    expect(fetch).toHaveBeenCalledTimes(1)
    const body = JSON.parse(String((vi.mocked(fetch).mock.calls[0] as any[])[1]?.body ?? '{}'))
    expect(body.action).toMatchObject({ type: 'tuya.login-qr', parameters: { userCode: 'USER-1' } })
    expect(wrapper.find('[data-cy="tuya-qr-mock"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('confirmar llama a tuya.login-confirm y muestra vinculado', async () => {
    mockExecuteOnce({ qrPayload: 'tuyaSmart--qrLogin?token=Q1', qrToken: 'Q1' })
    const wrapper = mount(TuyaLoginControl, { props: { action: { type: 'tuya.login-qr', parameters: {} } } })
    await wrapper.find('input').setValue('USER-1')
    await wrapper.find('.action-button').trigger('click')
    await wrapper.vm.$nextTick()
    await wrapper.vm.$nextTick()

    mockExecuteOnce({ connected: true })
    const buttons = wrapper.findAll('.button-row .action-button')
    await buttons[0].trigger('click')
    await wrapper.vm.$nextTick()
    await wrapper.vm.$nextTick()
    const bodies = vi.mocked(fetch).mock.calls.map((c) => JSON.parse(String((c as any[])[1]?.body ?? '{}')))
    expect(bodies[0].action).toMatchObject({ type: 'tuya.login-confirm', parameters: { userCode: 'USER-1', qrToken: 'Q1' } })
    expect(wrapper.find('.success').exists()).toBe(true)
    wrapper.unmount()
  })
})
