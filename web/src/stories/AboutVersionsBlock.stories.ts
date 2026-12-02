import type { Meta, StoryObj } from '@storybook/vue3-vite'
import AboutVersionsBlock from './helpers/AboutVersionsBlock.vue'

/**
 * Bloque de versiones de la pestaña "Acerca de". Réplica del
 * div[data-setting="about-versions"] de src/components/bundeck/SettingsDialog.vue
 * con su misma lógica (etiquetas, mismatch en-uso≠instalada, aviso unmanaged
 * y error stale del launcher) y mismos data-cy.
 */
const meta: Meta<typeof AboutVersionsBlock> = {
  title: 'BunDeck/AboutVersionsBlock',
  component: AboutVersionsBlock,
  tags: ['autodocs'],
  argTypes: {
    versionLine: { control: 'text' },
    status: { control: 'object' },
  },
}

export default meta
type Story = StoryObj<typeof meta>

export const Sincronizado: Story = {
  name: 'Sincronizado',
  args: {
    versionLine: 'v1.2.0',
    status: { managed: true, current: '1.2.0', active: '1.2.0', pending: null },
  },
}

export const ActualizacionPendiente: Story = {
  name: 'Actualización pendiente',
  args: {
    versionLine: 'v1.2.0',
    status: { managed: true, current: '1.2.0', active: '1.2.0', pending: '1.3.0' },
  },
}

export const VersionMismatch: Story = {
  name: 'Mismatch en uso ≠ instalada',
  args: {
    versionLine: 'v1.3.0',
    status: { managed: true, current: '1.3.0', active: '1.2.0', pending: null },
  },
}

export const Unmanaged: Story = {
  name: 'No gestionada (dev)',
  args: {
    versionLine: 'v1.2.0',
    status: { managed: false, current: '1.2.0', active: null, pending: null },
  },
}

export const ErrorStale: Story = {
  name: 'Error stale del launcher',
  args: {
    versionLine: 'v1.2.0',
    status: {
      managed: true,
      current: '1.2.0',
      active: '1.2.0',
      pending: '1.3.0',
      download: { error: 'update-status.json corrupto tras reinicio' },
    },
  },
}
