import type { Meta, StoryObj } from '@storybook/vue3-vite'
import WorkflowControl from '../components/bundeck/widgets/WorkflowControl.vue'
import WidgetFrame from './helpers/WidgetFrame.vue'
import { withActionMock, clipboardFilled } from './helpers/widgetMocks'

const API_BASE = 'http://storybook.local'

const clipboardMock = withActionMock(clipboardFilled())
const flowMock = withActionMock((type: string) => {
  if (type === 'flow.get-var') return { value: true, type: 'bool' }
  if (type === 'flow.toggle-var') return { value: false, type: 'bool' }
  if (type === 'flow.set-var') return { value: '1', type: 'num' }
  return {}
})
const oscMock = withActionMock(() => ({}))

function framed(width: number, height: number) {
  return (args: Record<string, unknown>) => ({
    components: { WorkflowControl, WidgetFrame },
    setup() {
      return { args, width, height }
    },
    template: `
      <WidgetFrame :width="width" :height="height">
        <WorkflowControl v-bind="args" />
      </WidgetFrame>
    `,
  })
}

/**
 * Control de flujos en tres variantes. Los slots del portapapeles, el valor
 * de la variable y el envío OSC vienen del mock, sin daemon real.
 */
const meta: Meta<typeof WorkflowControl> = {
  title: 'Widgets/WorkflowControl',
  component: WorkflowControl,
  tags: ['autodocs'],
  argTypes: {
    readonly: { control: 'boolean' },
    label: { control: 'text' },
    action: { control: 'object' },
  },
  args: { apiBase: API_BASE, label: '', readonly: false },
}

export default meta
type Story = StoryObj<typeof meta>

export const Portapapeles1x1: Story = {
  name: 'Portapapeles 1×1 (carrusel)',
  decorators: [clipboardMock],
  args: { action: { type: 'clipboard.list-slots', parameters: {} } },
  render: framed(144, 144),
}

export const Portapapeles2x2: Story = {
  name: 'Portapapeles 2×2 (lista)',
  decorators: [clipboardMock],
  args: { action: { type: 'clipboard.list-slots', parameters: {} } },
  render: framed(296, 296),
}

export const VariableDeFlujo: Story = {
  name: 'Variable de flujo 1×2',
  decorators: [flowMock],
  args: {
    action: { type: 'flow.set-var', parameters: { name: 'autoMode', value: '1', type: 'num' } },
  },
  render: framed(144, 296),
}

export const OscPad: Story = {
  name: 'OSC pad 1×1',
  decorators: [oscMock],
  args: {
    action: {
      type: 'midi-osc.send-osc',
      parameters: { host: '127.0.0.1', port: 8000, address: '/cue/1/go' },
    },
  },
  render: framed(144, 144),
}
