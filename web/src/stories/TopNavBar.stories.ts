import type { Meta, StoryObj } from '@storybook/vue3-vite'
import TopNavBar from './helpers/TopNavBar.vue'

/**
 * Barra superior del index con el badge de actualización en contexto:
 * brand, estado de conexión, tabs de perfil y botones plugins, devices,
 * updates y ajustes. Réplica visual de `header.bd-top` de
 * src/components/bundeck/BunDeckApp.vue.
 */
const meta: Meta<typeof TopNavBar> = {
  title: 'BunDeck/TopNavBar',
  component: TopNavBar,
  tags: ['autodocs'],
  argTypes: {
    pendingVersion: { control: 'text' },
    availableVersion: { control: 'text' },
    downloading: { control: 'boolean' },
    downloadPct: { control: 'number' },
    selectedProfile: { control: 'text' },
    deviceConnected: { control: 'boolean' },
    isConnected: { control: 'boolean' },
    onSelectProfile: { action: 'select-profile' },
    onOpenPlugins: { action: 'open-plugins' },
    onOpenDevices: { action: 'open-devices' },
    onOpenUpdates: { action: 'open-updates' },
    onOpenSettings: { action: 'open-settings' },
  },
}

export default meta
type Story = StoryObj<typeof meta>

export const ConVersionNueva: Story = {
  name: 'Con versión nueva (badge visible)',
  args: {
    pendingVersion: null,
    availableVersion: '1.35.0',
    selectedProfile: 'Default',
    deviceConnected: true,
    isConnected: true,
  },
}

export const ConStagedPendiente: Story = {
  name: 'Con staged (reiniciar para aplicar)',
  args: {
    pendingVersion: '1.35.0',
    availableVersion: null,
    downloading: false,
    downloadPct: null,
    selectedProfile: 'Work',
    deviceConnected: false,
    isConnected: true,
  },
}

export const Descargando42: Story = {
  name: 'Descargando (spinner + 42%)',
  args: {
    pendingVersion: null,
    availableVersion: null,
    downloading: true,
    downloadPct: 42,
    selectedProfile: 'Default',
    deviceConnected: true,
    isConnected: true,
  },
}

export const SinNovedades: Story = {
  name: 'Sin novedades (badge oculto)',
  args: {
    pendingVersion: null,
    availableVersion: null,
    selectedProfile: 'Gaming',
    deviceConnected: false,
    isConnected: false,
  },
}
