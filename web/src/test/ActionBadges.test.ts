import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import ActionsPanel from '../components/bundeck/ActionsPanel.vue'
import ActionCommandPalette from '../components/bundeck/ActionCommandPalette.vue'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string) => key,
  }),
}))

const plugins = [
  [
    'audio-mixer',
    {
      manifest: { name: 'Mezclador' },
      actions: [
        ['app-volume', { name: 'Volumen de app', icon: 'SlidersHorizontal' }],
        ['volume-control', { name: 'Control de volumen', icon: 'SlidersHorizontal', surface: 'control', component: 'volume-range', freeModeOnly: true }]
      ]
    }
  ],
  [
    'pc-vitals',
    {
      manifest: { name: 'PC' },
      actions: [['monitor', { name: 'Monitor', icon: 'Activity', dynamic: true }]]
    }
  ]
]

/** Drawer a dos columnas: elegir plugin en la nav (columna 1). */
async function selectPlugin(wrapper: any, pid: string) {
  const nav = wrapper.find(`[data-cy="bd-plugin-nav-item"][data-pid="${pid}"]`)
  expect(nav.exists()).toBe(true)
  await nav.trigger('click')
}

describe('Badges de presentación (Control / Dato / Solo libre)', () => {
  it('la biblioteca marca el control con Solo libre y el dato dinámico', async () => {
    const wrapper = mount(ActionsPanel, { props: { plugins } })
    await selectPlugin(wrapper, 'audio-mixer')
    const controls = wrapper.findAll('[data-cy="bd-action-badge-control"]')
    expect(controls).toHaveLength(1)
    // Iconos compactos agrupados con tooltip nativo (los globos CSS se
    // recortarían con el scroll del drawer/diálogo), sin pills de texto.
    expect(controls[0].attributes('data-tip')).toBeUndefined()
    expect(controls[0].attributes('title')).toBe('bd.actFreeOnlyHint')
    expect(controls[0].text()).toBe('')
    // Los dos iconos van juntos en un grupo compacto.
    expect(controls[0].element.parentElement?.className).toContain('bd-icogrp')
    const frees = wrapper.findAll('[data-cy="bd-action-badge-free"]')
    expect(frees).toHaveLength(1)
    expect(frees[0].attributes('title')).toBe('bd.actFreeOnlyHint')
    // La acción de ejecución no lleva badge.
    const items = wrapper.findAll('[data-cy="bd-action-item"]')
    const appVol = items.find((i) => i.text().includes('Volumen de app'))!
    expect(appVol.find('[data-cy="bd-action-badge-control"]').exists()).toBe(false)
    await selectPlugin(wrapper, 'pc-vitals')
    const datas = wrapper.findAll('[data-cy="bd-action-badge-data"]')
    expect(datas).toHaveLength(1)
    expect(datas[0].attributes('title')).toBe('bd.actDataHint')
    wrapper.unmount()
  })

  it('el palette Ctrl+K marca igual', () => {
    const wrapper = mount(ActionCommandPalette, { props: { plugins } })
    expect(wrapper.findAll('[data-cy="bd-palette-badge-control"]')).toHaveLength(1)
    expect(wrapper.findAll('[data-cy="bd-palette-badge-data"]')).toHaveLength(1)
    wrapper.unmount()
  })
})

describe('Acciones ocultas (legacy)', () => {
  const hiddenPlugins = [
    [
      'multiaction',
      {
        manifest: { name: 'Multi-acción' },
        actions: [
          ['run-sequence', { name: 'Ejecutar secuencia', icon: 'Layers', hidden: true, deprecated: true }]
        ]
      }
    ],
    [
      'utility',
      {
        manifest: { name: 'Utility' },
        actions: [
          ['delay', { name: 'Delay', icon: 'Clock' }],
          ['macro', { name: 'Macro rápida', icon: 'ListOrdered', hidden: true, deprecated: true }]
        ]
      }
    ]
  ]

  it('la biblioteca no lista run-sequence ni macro (siguen funcionando)', async () => {
    const wrapper = mount(ActionsPanel, { props: { plugins: hiddenPlugins } })
    // multiaction solo tiene la acción oculta: ni siquiera sale en la nav.
    expect(wrapper.find('[data-cy="bd-plugin-nav-item"][data-pid="multiaction"]').exists()).toBe(false)
    await selectPlugin(wrapper, 'utility')
    const texts = wrapper.findAll('[data-cy="bd-action-item"]').map((i) => i.text())
    expect(texts.some((t) => t.includes('Ejecutar secuencia'))).toBe(false)
    expect(texts.some((t) => t.includes('Macro rápida'))).toBe(false)
    expect(texts.some((t) => t.includes('Delay'))).toBe(true)
    wrapper.unmount()
  })
})
