import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import PluginSettingsDialog from '../components/bundeck/PluginSettingsDialog.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
  }),
}))

vi.mock('qrcode.vue', () => ({
  default: { name: 'QrcodeVue', props: ['value'], template: '<svg data-cy="tuya-qr-mock" />' },
}))

function stubDialog(el: HTMLDialogElement | null) {
  if (!el) return
  if (!('showModal' in el) || typeof (el as any).showModal !== 'function') {
    ;(el as any).showModal = vi.fn()
  }
  if (!('close' in el) || typeof (el as any).close !== 'function') {
    ;(el as any).close = vi.fn()
  } else {
    vi.spyOn(el, 'close').mockImplementation(() => {})
    vi.spyOn(el, 'showModal' as any).mockImplementation(() => {})
  }
}

const realFetch = globalThis.fetch

let tuyaStatus: 'linked' | 'needs-auth' = 'needs-auth'

const tuyaBundle = () => ({
  schema: {
    properties: {
      userCode: { title: 'Código de usuario', type: 'string' },
      clientId: { title: 'Client ID (avanzado)', type: 'string' },
    },
    required: ['userCode'],
  },
  values: {},
  instructions: 'x',
  oauth: { provider: 'tuya', method: 'qr' },
  tuyaStatus,
  configured: tuyaStatus === 'linked',
})

const keyCalls: Array<{ action: string; params: any }> = []

function mockFetch() {
  keyCalls.length = 0
  globalThis.fetch = vi.fn(async (url: string, init?: any) => {
    if (String(url).endsWith('/key') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body ?? '{}'))
      keyCalls.push({ action: body.action, params: body.params ?? {} })
      if (body.action === 'login-qr') {
        return { ok: true, json: async () => ({ success: true, result: { qrPayload: 'tuyaSmart--qrLogin?token=Q1', qrToken: 'Q1' } }) }
      }
      if (body.action === 'login-confirm') {
        tuyaStatus = 'linked'
        return { ok: true, json: async () => ({ success: true, result: { connected: true } }) }
      }
      if (body.action === 'login-unlink') {
        tuyaStatus = 'needs-auth'
        return { ok: true, json: async () => ({ success: true, result: {} }) }
      }
      return { ok: false, status: 400, json: async () => ({ error: 'acción?' }) }
    }
    return { ok: true, json: async () => tuyaBundle() }
  }) as any
}

beforeEach(() => {
  tuyaStatus = 'needs-auth'
  mockFetch()
})

afterEach(() => {
  globalThis.fetch = realFetch
  vi.restoreAllMocks()
})

describe('PluginSettingsDialog sección Tuya', () => {
  it('muestra estado sin vincular y pide el código de usuario antes de generar el QR', async () => {
    const wrapper = mount(PluginSettingsDialog, { props: { apiBase: 'http://localhost:3001/api/v1' } })
    stubDialog(wrapper.find('dialog').element as HTMLDialogElement)
    await (wrapper.vm as any).show('tuya')
    await flushPromises()
    expect(wrapper.find('[data-cy="bd-tuya-box"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-tuya-status"]').text()).toContain('bd.tuyaNotLinked')
    // Sin userCode: error guiado, sin llamada a login-qr.
    await wrapper.find('[data-cy="bd-tuya-qr"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('bd.tuyaQrMissingUserCode')
    expect(keyCalls).toEqual([])
    wrapper.unmount()
  })

  it('generar QR usa el userCode del formulario y confirmar vincula', async () => {
    const wrapper = mount(PluginSettingsDialog, { props: { apiBase: 'http://localhost:3001/api/v1' } })
    stubDialog(wrapper.find('dialog').element as HTMLDialogElement)
    await (wrapper.vm as any).show('tuya')
    await flushPromises()
    await wrapper.find('#ps-userCode').setValue('USER-1')
    await wrapper.find('[data-cy="bd-tuya-qr"]').trigger('click')
    await flushPromises()
    expect(keyCalls).toEqual([{ action: 'login-qr', params: { userCode: 'USER-1' } }])
    expect(wrapper.find('[data-cy="tuya-qr-mock"]').exists()).toBe(true)
    await wrapper.find('[data-cy="bd-tuya-confirm"]').trigger('click')
    await flushPromises()
    expect(keyCalls[1]).toEqual({ action: 'login-confirm', params: { userCode: 'USER-1', qrToken: 'Q1' } })
    // Tras confirmar: sin QR y estado vinculado.
    expect(wrapper.find('[data-cy="tuya-qr-mock"]').exists()).toBe(false)
    expect(wrapper.find('[data-cy="bd-tuya-status"]').text()).toContain('bd.tuyaLinked')
    expect(wrapper.find('[data-cy="bd-tuya-unlink"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('desvincular llama a login-unlink y vuelve a needs-auth', async () => {
    tuyaStatus = 'linked'
    const wrapper = mount(PluginSettingsDialog, { props: { apiBase: 'http://localhost:3001/api/v1' } })
    stubDialog(wrapper.find('dialog').element as HTMLDialogElement)
    await (wrapper.vm as any).show('tuya')
    await flushPromises()
    expect(wrapper.find('[data-cy="bd-tuya-unlink"]').exists()).toBe(true)
    await wrapper.find('[data-cy="bd-tuya-unlink"]').trigger('click')
    await flushPromises()
    expect(keyCalls).toEqual([{ action: 'login-unlink', params: {} }])
    expect(wrapper.find('[data-cy="bd-tuya-status"]').text()).toContain('bd.tuyaNotLinked')
    wrapper.unmount()
  })

  it('plugins sin oauth tuya no muestran la sección', async () => {
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({ schema: { properties: { token: { title: 'Token' } } }, values: {}, instructions: '', configured: true }),
    })) as any
    const wrapper = mount(PluginSettingsDialog, { props: { apiBase: 'http://localhost:3001/api/v1' } })
    stubDialog(wrapper.find('dialog').element as HTMLDialogElement)
    await (wrapper.vm as any).show('obs')
    await flushPromises()
    expect(wrapper.find('[data-cy="bd-tuya-box"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
