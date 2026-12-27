import type { Meta, StoryObj } from '@storybook/vue3-vite'
import SystemUpdateStage from './helpers/SystemUpdateStage.vue'

/**
 * System update dialog with the REAL component and a simulated backend
 * (see helpers/SystemUpdateStage.vue). Each story forces a state
 * with no daemon or launcher. The `Applying` and `Done` scenarios press
 * the apply button by themselves to reach the final state.
 */
const meta: Meta<typeof SystemUpdateStage> = {
  title: 'BunDeck/SystemUpdateDialog',
  component: SystemUpdateStage,
  tags: ['autodocs'],
  argTypes: {
    scenario: {
      control: 'select',
      options: ['checking', 'uptodate', 'available', 'downloading', 'applying', 'done', 'error', 'unmanaged'],
    },
  },
}

export default meta
type Story = StoryObj<typeof meta>

export const Checking: Story = {
  name: 'Comprobando (sin respuesta)',
  args: { scenario: 'checking' },
}

export const UpToDate: Story = {
  name: 'Al día',
  args: { scenario: 'uptodate' },
}

export const UpdateAvailable: Story = {
  name: 'Actualización disponible',
  args: { scenario: 'available' },
}

export const Downloading: Story = {
  name: 'Descargando (42 %)',
  args: { scenario: 'downloading' },
}

export const ApplyingReconnecting: Story = {
  name: 'Aplicando / reconectando',
  args: { scenario: 'applying' },
}

export const Done: Story = {
  name: 'Aplicada correctamente',
  args: { scenario: 'done' },
}

export const ApplyError: Story = {
  name: 'Error al aplicar',
  args: { scenario: 'error' },
}

export const Unmanaged: Story = {
  name: 'Instalación no gestionada (dev)',
  args: { scenario: 'unmanaged' },
}
