import type { Preview } from '@storybook/vue3-vite'
import { setup } from '@storybook/vue3-vite'
import { createPinia } from 'pinia'

// Estilos globales de la app (ver src/pages/index.astro): Tailwind v4 +
// DaisyUI (theme dark por defecto) + sistema BunDeck + animaciones de datos.
import '../src/styles/global.css'
import '../src/styles/bundeck.css'
import '../src/styles/widget-data-anim.css'

import { useI18nStore } from '../src/composables/useI18n'

// Pinia para los componentes que lo necesiten (los widgets y diálogos usan
// el singleton de useI18n, pero las stories futuras pueden usar stores).
const pinia = createPinia()
setup((app) => {
  app.use(pinia)
})

const preview: Preview = {
  // Toolbar de idioma: es/en (ver src/i18n/locales/). El decorador aplica
  // el locale al singleton de useI18n antes de cada render.
  globalTypes: {
    locale: {
      name: 'Idioma',
      description: 'Idioma de la interfaz (es/en)',
      defaultValue: 'es',
      toolbar: {
        icon: 'globe',
        items: [
          { value: 'es', title: 'Español' },
          { value: 'en', title: 'English' },
        ],
        dynamicTitle: true,
      },
    },
  },
  decorators: [
    (story, context) => {
      useI18nStore().setLocale(context.globals.locale ?? 'es')
      return {
        components: { Story: story() },
        template: `
          <div class="bundeck" data-theme="dark" style="background: var(--ld-ground, #0e1216); color: var(--ld-primary, #e8edf2); min-height: 100%; padding: 24px; box-sizing: border-box;">
            <Story />
          </div>
        `,
      }
    },
  ],
  parameters: {
    controls: { expanded: true },
    docs: { toc: true },
    backgrounds: {
      default: 'bundeck-dark',
      values: [
        { name: 'bundeck-dark', value: '#0e1216' },
        { name: 'bundeck-surface', value: '#151b21' },
        { name: 'light', value: '#f4f6f8' },
      ],
    },
  },
  tags: ['autodocs'],
}

export default preview
