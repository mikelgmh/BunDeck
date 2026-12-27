import type { Meta, StoryObj } from '@storybook/vue3-vite'
import VoicePanelControl from '../components/bundeck/widgets/VoicePanelControl.vue'
import WidgetFrame from './helpers/WidgetFrame.vue'
import { withActionMock, discordConnected, voicemodReady } from './helpers/widgetMocks'

const API_BASE = 'http://storybook.local'

const discordMock = withActionMock(discordConnected())
const meetingsMock = withActionMock(() => ({}))
const voicemodMock = withActionMock(voicemodReady())

function framed(width: number, height: number) {
  return (args: Record<string, unknown>) => ({
    components: { VoicePanelControl, WidgetFrame },
    setup() {
      return { args, width, height }
    },
    template: `
      <WidgetFrame :width="width" :height="height">
        <VoicePanelControl v-bind="args" />
      </WidgetFrame>
    `,
  })
}

/**
 * Voice panel in its three modes. The state (connected RPC, mute, active
 * voice...) comes from the action mock, with no real Discord or Voicemod.
 */
const meta: Meta<typeof VoicePanelControl> = {
  title: 'Widgets/VoicePanelControl',
  component: VoicePanelControl,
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

export const Discord1x1: Story = {
  name: 'Discord 1×1 (144 px)',
  decorators: [discordMock],
  args: { action: { type: 'discord.toggle-mute', parameters: {} } },
  render: framed(144, 144),
}

export const Discord1x2: Story = {
  name: 'Discord 1×2 (144×296)',
  decorators: [discordMock],
  args: { action: { type: 'discord.toggle-mute', parameters: {} } },
  render: framed(144, 296),
}

export const Reuniones2x2: Story = {
  name: 'Reuniones 2×2 (296 px)',
  decorators: [meetingsMock],
  args: {
    action: { type: 'meetings.control', parameters: { app: 'zoom', command: 'mute' } },
  },
  render: framed(296, 296),
}

export const Voicemod1x2: Story = {
  name: 'Voicemod 1×2 (144×296)',
  decorators: [voicemodMock],
  args: { action: { type: 'voicemod.mute', parameters: {} } },
  render: framed(144, 296),
}
