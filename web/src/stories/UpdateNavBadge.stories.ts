import type { Meta, StoryObj } from '@storybook/vue3-vite'
import UpdateNavBadge from './helpers/UpdateNavBadge.vue'

/**
 * Badge de actualización pendiente del nav superior. Réplica 1:1 del botón
 * de src/components/bundeck/BunDeckApp.vue (data-cy="bd-update-badge"):
 * solo existe cuando `pendingVersion` no es null.
 */
const meta: Meta<typeof UpdateNavBadge> = {
  title: 'BunDeck/NavUpdateBadge',
  component: UpdateNavBadge,
  tags: ['autodocs'],
  argTypes: {
    pendingVersion: { control: 'text' },
    onOpen: { action: 'open' },
  },
}

export default meta
type Story = StoryObj<typeof meta>

export const ActualizacionPendiente: Story = {
  name: 'Actualización pendiente (v1.3.0)',
  args: { pendingVersion: '1.3.0' },
}

export const SinActualizacion: Story = {
  name: 'Sin pendiente (badge oculto)',
  args: { pendingVersion: null },
}
