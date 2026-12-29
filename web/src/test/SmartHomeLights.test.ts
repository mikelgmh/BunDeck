import { describe, expect, it, vi, beforeEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import SmartHomeControl from '../components/bundeck/widgets/SmartHomeControl.vue'
import { controlComponentOf } from '../composables/useActionPresentation'
import { executeWidgetAction } from '../composables/useWidgetAction'
import { useI18nStore } from '../composables/useI18n'

vi.mock('../composables/useWidgetAction', () => ({ executeWidgetAction: vi.fn() }))

const execute = vi.mocked(executeWidgetAction)

function buttonByText(wrapper: any, text: string) {
  return wrapper.findAll('button').find((b: any) => b.text().includes(text))
}

describe('SmartHomeControl lights facade (generic branch)', () => {
  beforeEach(() => {
    execute.mockReset()
    execute.mockResolvedValue({ result: { success: true } })
    useI18nStore().setLocale('en')
  })

  it('maps lights.* actions to the smart-home component', () => {
    for (const type of ['lights.light', 'lights.color', 'lights.white', 'lights.effect', 'lights.set-brightness', 'hue-extra.white', 'wled.palette', 'wled.nightlight']) {
      expect(controlComponentOf(type)).toBe('smart-home')
    }
  })

  it('lights generic branch: no execution on mount, on button emits lights.light', async () => {
    const wrapper = mount(SmartHomeControl, {
      props: { action: { type: 'lights.light', parameters: { light: 'wiz-abc' } }, apiBase: '' },
    })
    await flushPromises()
    expect(execute).not.toHaveBeenCalled()
    expect(wrapper.find('input[type="color"]').exists()).toBe(true)
    expect(wrapper.findAll('input[type="range"]').length).toBeGreaterThanOrEqual(2)
    const on = buttonByText(wrapper, 'On')
    expect(on).toBeTruthy()
    await on!.trigger('click')
    await flushPromises()
    expect(execute).toHaveBeenLastCalledWith('', 'lights.light', { light: 'wiz-abc', mode: 'on' })
    wrapper.unmount()
  })

  it('lights branch respects declared capabilities (color hidden when false)', async () => {
    const wrapper = mount(SmartHomeControl, {
      props: { action: { type: 'lights.color', parameters: { light: 'shelly-x', capabilities: { color: false, white: false, brightness: false } } }, apiBase: '' },
    })
    await flushPromises()
    expect(execute).not.toHaveBeenCalled()
    expect(wrapper.find('input[type="color"]').exists()).toBe(false)
    expect(buttonByText(wrapper, 'On')).toBeTruthy()
    wrapper.unmount()
  })

  it('tapo branch paints on/off/brightness/color/temperature and emits tapo.device', async () => {
    const wrapper = mount(SmartHomeControl, {
      props: { action: { type: 'tapo.device', parameters: { deviceIp: '192.168.1.80', action: 'toggle' } }, apiBase: '' },
    })
    await flushPromises()
    expect(execute).not.toHaveBeenCalled()
    expect(buttonByText(wrapper, 'On')).toBeTruthy()
    expect(buttonByText(wrapper, 'Off')).toBeTruthy()
    expect(wrapper.find('input[type="color"]').exists()).toBe(true)
    // brillo (0-100) + temperatura (0-1000) sliders present
    const ranges = wrapper.findAll('input[type="range"]')
    expect(ranges.length).toBeGreaterThanOrEqual(2)
    await buttonByText(wrapper, 'On')!.trigger('click')
    await flushPromises()
    expect(execute).toHaveBeenLastCalledWith('', 'tapo.device', expect.objectContaining({ deviceIp: '192.168.1.80', action: 'on' }))
    wrapper.unmount()
  })

  it('hue color branch uses a color picker + kelvin slider (no 0-65535 slider) and emits colorHex/white', async () => {
    const wrapper = mount(SmartHomeControl, {
      props: { action: { type: 'hue-extra.color', parameters: { lightId: '1', bridgeIp: '192.168.1.9', apiKey: 'k' } }, apiBase: '' },
    })
    await flushPromises()
    expect(execute).not.toHaveBeenCalled()
    const colorInput = wrapper.find('input[type="color"]')
    expect(colorInput.exists()).toBe(true)
    const ranges = wrapper.findAll('input[type="range"]')
    expect(ranges.some((r: any) => r.attributes('max') === '65535')).toBe(false)
    await colorInput.setValue('#00ff00')
    await buttonByText(wrapper, 'Apply color')!.trigger('click')
    await flushPromises()
    expect(execute).toHaveBeenLastCalledWith('', 'hue-extra.color', expect.objectContaining({ lightId: '1', colorHex: '#00ff00' }))
    // kelvin slider (2000-6500) + apply white
    expect(ranges.some((r: any) => r.attributes('min') === '2000')).toBe(true)
    await buttonByText(wrapper, 'Apply white')!.trigger('click')
    await flushPromises()
    expect(execute).toHaveBeenLastCalledWith('', 'hue-extra.white', expect.objectContaining({ lightId: '1', kelvin: 2700 }))
    wrapper.unmount()
  })
})
