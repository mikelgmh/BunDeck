import type { Meta, StoryObj } from '@storybook/vue3-vite'
import MediaTransportControl from '../components/bundeck/widgets/MediaTransportControl.vue'
import WidgetFrame from './helpers/WidgetFrame.vue'
import { withActionMock } from './helpers/widgetMocks'

const API_BASE = 'http://storybook.local'

const okMock = withActionMock(() => ({}))
const failMock = withActionMock(() => ({
  success: false,
  error: 'Altavoz no disponible',
}))

function framed(width: number, height: number) {
  return (args: Record<string, unknown>) => ({
    components: { MediaTransportControl, WidgetFrame },
    setup() {
      return { args, width, height }
    },
    template: `
      <WidgetFrame :width="width" :height="height">
        <MediaTransportControl v-bind="args" />
      </WidgetFrame>
    `,
  })
}

/**
 * Transporte multimedia en celda de modo libre. El mock responde a
 * POST /api/v1/actions/execute; en `ErrorDeEnvio` el backend falla y el
 * error aparece al pulsar cualquier botón.
 */
const meta: Meta<typeof MediaTransportControl> = {
  title: 'Widgets/MediaTransportControl',
  component: MediaTransportControl,
  tags: ['autodocs'],
  argTypes: {
    readonly: { control: 'boolean' },
    label: { control: 'text' },
    action: { control: 'object' },
  },
  args: {
    action: { type: 'multimedia.multimedia', parameters: {} },
    apiBase: API_BASE,
    label: '',
    readonly: false,
  },
}

export default meta
type Story = StoryObj<typeof meta>

export const Tamano1x1: Story = {
  name: '1×1 (144 px)',
  decorators: [okMock],
  render: framed(144, 144),
}

export const Tamano1x2: Story = {
  name: '1×2 alto (144×296)',
  decorators: [okMock],
  render: framed(144, 296),
}

export const SoloLectura: Story = {
  name: 'Solo lectura',
  decorators: [okMock],
  args: { readonly: true },
  render: framed(296, 200),
}

export const ErrorDeEnvio: Story = {
  name: 'Error de envío (pulsa un botón)',
  decorators: [failMock],
  render: framed(296, 200),
}
