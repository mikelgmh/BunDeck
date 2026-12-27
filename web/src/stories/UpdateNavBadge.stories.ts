import type { Meta, StoryObj } from '@storybook/vue3-vite'
import UpdateNavBadge from './helpers/UpdateNavBadge.vue'

/**
 * Top-nav update badge. 1:1 replica of the button in
 * src/components/bundeck/BunDeckApp.vue (data-cy="bd-update-badge"):
 * visible with staged pending restart OR a detected new version.
 */
const meta: Meta<typeof UpdateNavBadge> = {
  title: 'BunDeck/NavUpdateBadge',
  component: UpdateNavBadge,
  tags: ['autodocs'],
  argTypes: {
    pendingVersion: { control: 'text' },
    availableVersion: { control: 'text' },
    onOpen: { action: 'open' },
  },
}

export default meta
type Story = StoryObj<typeof meta>

export const StagedPendienteDeReinicio: Story = {
  name: 'Staged pendiente (reiniciar para aplicar)',
  args: { pendingVersion: '1.35.0', availableVersion: null },
}

export const VersionNuevaDetectada: Story = {
  name: 'Versión nueva detectada',
  args: { pendingVersion: null, availableVersion: '1.35.0' },
}

export const SinNovedades: Story = {
  name: 'Sin novedades (badge oculto)',
  args: { pendingVersion: null, availableVersion: null },
}
