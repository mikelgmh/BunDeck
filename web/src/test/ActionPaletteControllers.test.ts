import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import ActionCommandPalette from '../components/bundeck/ActionCommandPalette.vue'
import { actionControllersOf, isActionOfferedOnSurface } from '../composables/useActionPresentation'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
  }),
}))

const plugins = [
  [
    'com.ld.mixed',
    {
      manifest: { name: 'Mixed' },
      actions: [
        ['tap', { name: 'TapAction', icon: 'Settings', controllers: ['Keypad'] }],
        ['knob', { name: 'KnobAction', icon: 'Settings', controllers: ['Encoder'] }],
        ['both', { name: 'BothAction', icon: 'Settings', controllers: ['Keypad', 'Encoder'] }],
        ['plain', { name: 'NativePlainAction', icon: 'Settings' }],
      ],
    },
  ],
]

describe('palette controllers (item 235)', () => {
  it('helper: declared controllers gate each surface; unspecified is offered everywhere', () => {
    expect(actionControllersOf({ controllers: ['Encoder'] })).toEqual(['Encoder'])
    expect(actionControllersOf({})).toBeNull()
    expect(isActionOfferedOnSurface({ controllers: ['Encoder'] }, false)).toBe(false)
    expect(isActionOfferedOnSurface({ controllers: ['Encoder'] }, true)).toBe(true)
    expect(isActionOfferedOnSurface({ controllers: ['Keypad'] }, true)).toBe(false)
    expect(isActionOfferedOnSurface({ controllers: ['Keypad', 'Encoder'] }, false)).toBe(true)
    expect(isActionOfferedOnSurface({ controllers: ['Keypad', 'Encoder'] }, true)).toBe(true)
    expect(isActionOfferedOnSurface({}, false)).toBe(true)
    expect(isActionOfferedOnSurface({}, true)).toBe(true)
  })

  it('key palette hides the Encoder-only action and shows the rest', () => {
    const wrapper = mount(ActionCommandPalette, { props: { plugins } })
    const names = wrapper.findAll('[data-cy="bd-palette-item"]').map((i) => i.text())
    expect(names.some((n) => n.includes('KnobAction'))).toBe(false)
    expect(names.some((n) => n.includes('TapAction'))).toBe(true)
    expect(names.some((n) => n.includes('BothAction'))).toBe(true)
    expect(names.some((n) => n.includes('NativePlainAction'))).toBe(true)
    wrapper.unmount()
  })

  it('encoder palette hides the Keypad-only action and shows encoder-capable ones', () => {
    const wrapper = mount(ActionCommandPalette, { props: { plugins, encoderMode: true } })
    const names = wrapper.findAll('[data-cy="bd-palette-item"]').map((i) => i.text())
    expect(names.some((n) => n.includes('TapAction'))).toBe(false)
    expect(names.some((n) => n.includes('KnobAction'))).toBe(true)
    expect(names.some((n) => n.includes('BothAction'))).toBe(true)
    expect(names.some((n) => n.includes('NativePlainAction'))).toBe(true)
    wrapper.unmount()
  })
})
