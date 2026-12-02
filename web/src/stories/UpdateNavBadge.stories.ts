import type { Meta, StoryObj } from '@storybook/vue3-vite'
import UpdateNavBadge from './helpers/UpdateNavBadge.vue'

/**
 * Badge de actualización del nav superior. Réplica 1:1 del botón de
 * src/components/bundeck/BunDeckApp.vue (data-cy="bd-update-badge"):
 * visible con staged pendiente de reinicio O versión nueva detectada.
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
