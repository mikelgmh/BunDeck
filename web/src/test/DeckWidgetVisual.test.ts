import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import DeckWidgetView from '../components/bundeck/DeckWidgetView.vue'

/**
 * WYSIWYG: la tecla de acción pinta fontSize/colores del widget con los
 * mismos valores en edición (DeckLayoutGrid), uso (DeckUseView) y móvil:
 * el render es el mismo componente (DeckWidgetView), sin tercer renderer.
 */
describe('DeckWidgetView: pintura de la tecla de acción', () => {
  it('aplica fontSize, fondo y color del widget', () => {
    const wrapper = mount(DeckWidgetView, {
      props: {
        widget: {
          id: 'a', kind: 'action', x: 0, y: 0, w: 1, h: 1,
          label: 'Go', fontSize: 20, bg: '#112233', color: '#aabbcc',
        },
      },
    })
    const btn = wrapper.find('[data-cy="bd-widget-action-btn"]')
    expect(btn.exists()).toBe(true)
    const style = (btn.attributes('style') ?? '').replace(/\s/g, '')
    expect(style).toContain('font-size:20px')
    // El navegador normaliza el hex a rgb en el atributo style.
    expect(btn.element.style.background).toContain('rgb(17, 34, 51)')
    expect(btn.element.style.color).toContain('rgb(170, 187, 204)')
    wrapper.unmount()
  })

  it('sin personalizar no inyecta estilo inline (manda el CSS clásico)', () => {
    const wrapper = mount(DeckWidgetView, {
      props: {
        widget: { id: 'a', kind: 'action', x: 0, y: 0, w: 1, h: 1, label: 'Go' },
      },
    })
    const btn = wrapper.find('[data-cy="bd-widget-action-btn"]')
    expect(btn.attributes('style') ?? '').toBe('')
    wrapper.unmount()
  })

  it('el tamaño se acota a 8–48 px', () => {
    const wrapper = mount(DeckWidgetView, {
      props: {
        widget: { id: 'a', kind: 'action', x: 0, y: 0, w: 1, h: 1, fontSize: 200 },
      },
    })
    const btn = wrapper.find('[data-cy="bd-widget-action-btn"]')
    expect((btn.attributes('style') ?? '').replace(/\s/g, '')).toContain('font-size:48px')
    wrapper.unmount()
  })
})
