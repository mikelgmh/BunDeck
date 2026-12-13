import { describe, expect, it, vi, beforeEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import SmartHomeControl from '../components/bundeck/widgets/SmartHomeControl.vue'
import { controlComponentOf } from '../composables/useActionPresentation'
import { executeWidgetAction } from '../composables/useWidgetAction'
import { useI18nStore } from '../composables/useI18n'

vi.mock('../composables/useWidgetAction', () => ({ executeWidgetAction: vi.fn() }))

const execute = vi.mocked(executeWidgetAction)

describe('SmartHomeControl LAN (wled / nanoleaf / shelly)', () => {
  beforeEach(() => {
    execute.mockReset()
    execute.mockResolvedValue({ result: { success: true } })
    useI18nStore().setLocale('en')
  })

  it('maps every new LAN action to the smart-home component', () => {
    for (const type of [
      'wled.power',
      'wled.brightness',
      'wled.color',
      'wled.preset',
      'wled.effect',
      'wled.segment',
      'wled.status',
      'nanoleaf.nanoleaf',
      'nanoleaf.pair',
      'shelly.shelly',
    ]) {
      expect(controlComponentOf(type)).toBe('smart-home')
    }
  })

  it('sends WLED on/off through the power action without leaking the host', async () => {
    const wrapper = mount(SmartHomeControl, {
      props: {
        action: { type: 'wled.power', parameters: { host: '192.168.1.50', action: 'toggle' } },
        apiBase: '',
      },
    })
    await flushPromises()
    const buttons = wrapper.findAll('.button-row button')
    expect(buttons.length).toBeGreaterThanOrEqual(2)
    await buttons[0].trigger('click')
    await flushPromises()
    expect(execute).toHaveBeenLastCalledWith('', 'wled.power', {
      host: '192.168.1.50',
      port: undefined,
      action: 'on',
    })
    await buttons[1].trigger('click')
    await flushPromises()
    expect(execute).toHaveBeenLastCalledWith('', 'wled.power', {
      host: '192.168.1.50',
      port: undefined,
      action: 'off',
    })
    wrapper.unmount()
  })

  it('applies WLED brightness, color, effect and preset from the panel', async () => {
    const wrapper = mount(SmartHomeControl, {
      props: {
        action: { type: 'wled.power', parameters: { host: '192.168.1.50' } },
        apiBase: '',
      },
    })
    await flushPromises()

    await wrapper.get('[aria-label="Target light brightness"]').setValue('72')
    await wrapper.get('[aria-label="Target light brightness"]').trigger('change')
    await flushPromises()
    expect(execute).toHaveBeenLastCalledWith('', 'wled.brightness', {
      host: '192.168.1.50',
      port: undefined,
      brightness: 72,
    })

    await wrapper.get('[aria-label="Target light color"]').setValue('#ff8800')
    await wrapper.findAll('.action-button')[0].trigger('click')
    await flushPromises()
    expect(execute).toHaveBeenLastCalledWith('', 'wled.color', {
      host: '192.168.1.50',
      port: undefined,
      colorHex: '#ff8800',
    })

    await wrapper.get('[aria-label="Effect id"]').setValue('9')
    await wrapper.findAll('.action-button')[1].trigger('click')
    await flushPromises()
    expect(execute).toHaveBeenLastCalledWith('', 'wled.effect', {
      host: '192.168.1.50',
      port: undefined,
      effectId: 9,
    })

    await wrapper.get('[aria-label="Preset id"]').setValue('4')
    await wrapper.findAll('.action-button')[2].trigger('click')
    await flushPromises()
    expect(execute).toHaveBeenLastCalledWith('', 'wled.preset', {
      host: '192.168.1.50',
      port: undefined,
      presetId: 4,
    })
    wrapper.unmount()
  })

  it('drives Nanoleaf brightness, white temperature and scenes', async () => {
    const wrapper = mount(SmartHomeControl, {
      props: {
        action: { type: 'nanoleaf.nanoleaf', parameters: { host: '192.168.1.51', token: 'tok' } },
        apiBase: '',
      },
    })
    await flushPromises()

    await wrapper.get('[aria-label="Target light brightness"]').setValue('60')
    await wrapper.get('[aria-label="Target light brightness"]').trigger('change')
    await flushPromises()
    expect(execute).toHaveBeenLastCalledWith('', 'nanoleaf.nanoleaf', {
      host: '192.168.1.51',
      token: 'tok',
      action: 'brightness',
      brightness: 60,
    })

    await wrapper.get('[aria-label="White temperature"]').setValue('4500')
    await wrapper.get('[aria-label="White temperature"]').trigger('change')
    await flushPromises()
    expect(execute).toHaveBeenLastCalledWith('', 'nanoleaf.nanoleaf', {
      host: '192.168.1.51',
      token: 'tok',
      action: 'color-temp',
      colorTemp: 4500,
    })

    await wrapper.get('[aria-label="Scene name"]').setValue('Fireworks')
    await wrapper.find('.action-button').trigger('click')
    await flushPromises()
    expect(execute).toHaveBeenLastCalledWith('', 'nanoleaf.nanoleaf', {
      host: '192.168.1.51',
      token: 'tok',
      action: 'scene',
      scene: 'Fireworks',
    })
    wrapper.unmount()
  })

  it('meters Shelly power and shows the wattage', async () => {
    execute.mockResolvedValue({ result: { success: true, powerW: 42.5, state: 'on' } })
    const wrapper = mount(SmartHomeControl, {
      props: {
        action: { type: 'shelly.shelly', parameters: { host: '192.168.1.52' } },
        apiBase: '',
      },
    })
    await flushPromises()
    await wrapper.find('.action-button').trigger('click')
    await flushPromises()
    expect(execute).toHaveBeenLastCalledWith('', 'shelly.shelly', {
      host: '192.168.1.52',
      action: 'power',
    })
    expect(wrapper.text()).toContain('42.5 W')
    wrapper.unmount()
  })

  it('shows NeedsConfig without executing when the host is missing', async () => {
    for (const action of [
      { type: 'wled.power', parameters: {} },
      { type: 'shelly.shelly', parameters: {} },
      { type: 'nanoleaf.nanoleaf', parameters: {} },
    ]) {
      const wrapper = mount(SmartHomeControl, { props: { action, apiBase: '' } })
      await flushPromises()
      expect(wrapper.find('[data-cy="bd-needs-config"]').exists()).toBe(true)
      wrapper.unmount()
    }
    expect(execute).not.toHaveBeenCalled()
  })

  it('localizes headings per locale', async () => {
    useI18nStore().setLocale('es')
    const es = mount(SmartHomeControl, {
      props: { action: { type: 'wled.power', parameters: { host: '192.168.1.50' } }, apiBase: '' },
    })
    await flushPromises()
    expect(es.text()).toContain('Tira WLED')
    expect(es.text()).toContain('Control de WLED')
    es.unmount()

    useI18nStore().setLocale('en')
    const nano = mount(SmartHomeControl, {
      props: {
        action: { type: 'nanoleaf.nanoleaf', parameters: { host: '192.168.1.51', token: 'tok' } },
        apiBase: '',
      },
    })
    await flushPromises()
    expect(nano.text()).toContain('Nanoleaf')
    nano.unmount()

    const shelly = mount(SmartHomeControl, {
      props: {
        action: { type: 'shelly.shelly', parameters: { host: '192.168.1.52' } },
        apiBase: '',
      },
    })
    await flushPromises()
    expect(shelly.text()).toContain('Shelly')
    shelly.unmount()
  })
})
