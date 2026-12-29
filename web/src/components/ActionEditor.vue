<template>
  <div
    class="card bg-base-300 p-3 cursor-default"
    data-cy="bd-action-row"
    :data-action-type="action.type"
    :class="{ 'opacity-60': !enabled }"
  >
    <div class="flex items-center gap-2 mb-2">
      <!-- Drag Handle - ONLY draggable element -->
      <button
        data-swapy-handle
        class="btn btn-ghost btn-xs px-1 cursor-grab active:cursor-grabbing hover:bg-base-content/10"
        :data-cy="`bd-action-drag-${action.id ?? index}`"
        :title="t('bd.actionReorder')"
        :aria-label="t('bd.actionReorder')"
      >
        <GripVertical :size="16" class="text-base-content/50" />
      </button>

      <!-- Cabecera plegable: icono + nombre + estado -->
      <button
        class="flex items-center gap-2 min-w-0 flex-1 text-left"
        data-swapy-no-drag
        data-cy="bd-action-collapse"
        :aria-expanded="!collapsed"
        :aria-label="collapsed ? t('bd.expandAction') : t('bd.collapseAction')"
        :title="collapsed ? t('bd.expandAction') : t('bd.collapseAction')"
        @click="$emit('toggle')"
      >
        <component :is="actionIcon" :size="16" class="text-base-content/70 shrink-0" aria-hidden="true" />
        <span class="text-xs font-medium text-base-content/70 uppercase tracking-wider truncate">{{ getActionDisplayName(action.type) }}</span>
        <ChevronDown :size="14" class="text-base-content/40 shrink-0 transition-transform" :class="{ '-rotate-90': collapsed }" aria-hidden="true" />
      </button>

      <!-- On/off por acción (lo honra el daemon al ejecutar; ver informe) -->
      <button
        role="switch"
        :aria-checked="enabled"
        :aria-label="t('bd.toggleAction')"
        :title="t('bd.toggleAction')"
        class="btn btn-ghost btn-xs px-1"
        data-swapy-no-drag
        data-cy="bd-action-enabled"
        @click="$emit('toggle-enabled')"
      >
        <Power :size="14" :class="enabled ? 'text-success' : 'text-base-content/30'" />
      </button>

      <button
        class="btn btn-ghost btn-xs px-1 hover:bg-base-content/10"
        data-swapy-no-drag
        data-cy="bd-action-test"
        :disabled="testing"
        :title="t('bd.testAction')"
        :aria-label="t('bd.testAction')"
        @click="onTestClick"
      >
        <Play :size="14" />
      </button>

      <button
        @click="$emit('remove')"
        class="btn btn-ghost btn-xs hover:btn-error"
        data-swapy-no-drag
        :title="t('bd.actionRemove')"
        :aria-label="t('bd.actionRemove')"
      >
        <Trash2 :size="14" />
      </button>
    </div>

    <!-- Cuerpo plegable (plegado por defecto: 5+ acciones rompen Swapy a la vista) -->
    <div v-show="!collapsed" data-cy="bd-action-body">
      <p v-if="testResult" class="text-xs mb-2" data-cy="bd-action-test-result" aria-live="polite" :class="testResult.ok ? 'text-success' : 'text-error'">
        {{ testResult.message }}
      </p>

      <!-- Generic Schema-based Form -->
      <SchemaForm
        v-if="actionSchema"
        :schema="actionSchema"
        :model-value="action.parameters"
        :available-pages="availablePages"
        :plugin-id="actionMeta.pluginId"
        :action-id="actionMeta.actionId"
        :dynamic-options="actionMeta.dynamicOptions"
        @update:model-value="updateParameters"
        data-swapy-no-drag
      />

      <!-- Fallback for actions without schema -->
      <div v-else class="text-xs text-base-content/60" data-swapy-no-drag>
        {{ t('bd.actionNoConfig') }}
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue'
import { GripVertical, Trash2, Play, Power, ChevronDown, Settings, Variable, ToggleLeft, MessageSquare } from 'lucide-vue-next'
import SchemaForm from './SchemaForm.vue'
import { dynamicIcon } from '../composables/useDynamicIcon'
import { useI18nStore } from '../composables/useI18n'
import { usePluginLocale } from '../composables/usePluginLocale'

const { t } = useI18nStore()
const { currentLocale, localizeActionField } = usePluginLocale()

interface ActionData {
  id?: string
  type: string
  parameters: Record<string, any>
  enabled?: boolean
}

interface SchemaProperty {
  type: string
  title?: string
  description?: string
  default?: any
  enum?: string[]
  ui?: {
    component: string
    type?: string
    placeholder?: string
    options?: Array<{ value: any; label: string }>
    min?: number
    max?: number
    rows?: number
  }
}

interface ActionSchema {
  type: 'object'
  properties: Record<string, SchemaProperty>
  required?: string[]
}

interface Props {
  action: ActionData
  index: number
  plugins: any[]
  availablePages?: Array<{ id: string; name: string }>
  /** Plegado por defecto: con 5+ acciones la lista deja de ser operable. */
  collapsed?: boolean
  /** Estado on/off (lo honra el daemon al ejecutar; ver informe). */
  enabled?: boolean
  /** Base de la API del daemon (puerto 3001). Vacío = mismo origen. */
  apiBase?: string
}

interface Emits {
  (e: 'update-parameter', paramKey: string, value: any): void
  (e: 'remove'): void
  (e: 'toggle'): void
  (e: 'toggle-enabled'): void
  (e: 'test'): void
}

const props = withDefaults(defineProps<Props>(), { collapsed: true, enabled: true, apiBase: '' })
const emit = defineEmits<Emits>()

/** Clic en probar: avisa al padre (cadena test-action, si existe) y además
 *  ejecuta la acción tal cual contra el daemon con resultado inline. */
const onTestClick = () => {
  emit('test')
  void testAction()
}

/** Disparo de prueba: ejecuta la acción tal cual contra el daemon, sin tecla física. */
const testing = ref(false)
const testResult = ref<{ ok: boolean; message: string } | null>(null)

const testAction = async () => {
  if (testing.value) return
  testing.value = true
  testResult.value = null
  try {
    const base = (props.apiBase ?? '').replace(/\/$/, '')
    const res = await fetch(`${base}/api/v1/actions/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: { type: props.action.type, parameters: props.action.parameters ?? {} },
        context: { source: 'ui-test' },
      }),
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok || body?.success === false) {
      const detail = typeof body?.error === 'string' && body.error ? `: ${body.error}` : ''
      testResult.value = { ok: false, message: `${t('bd.actionTestFail')}${detail}` }
    } else {
      testResult.value = { ok: true, message: t('bd.actionTestOk') }
    }
  } catch (e) {
    testResult.value = { ok: false, message: `${t('bd.actionTestFail')}: ${e instanceof Error ? e.message : String(e)}` }
  } finally {
    testing.value = false
  }
}

// Find the schema for this action type from plugins
const actionSchema = computed(() => {
  if (!props.plugins) return null

  for (const pluginEntry of props.plugins) {
    const [pluginId, pluginData] = pluginEntry

    if (pluginData.actions) {
      for (const [actionId, actionData] of pluginData.actions) {
        const fullActionType = `${pluginId}.${actionId}`

        if (fullActionType === props.action.type && actionData.schema) {
          return actionData.schema as ActionSchema
        }
      }
    }
  }

  return null
})

// Plugin/acción que se edita + declaración optionsFrom (listas remotas).
const actionMeta = computed(() => {
  let pluginId: string | null = null
  let actionId: string | null = null
  let dynamicOptions: any = null
  const type: string = props.action.type ?? ''
  if (type.includes('.')) {
    const [pid, ...rest] = type.split('.')
    pluginId = pid
    actionId = rest.join('.')
  }
  if (props.plugins && pluginId && actionId) {
    for (const pluginEntry of props.plugins) {
      const [pid, pluginData] = pluginEntry
      if (pid !== pluginId) continue
      if (pluginData.actions) {
        for (const [aid, actionData] of pluginData.actions) {
          if (aid === actionId) {
            dynamicOptions = actionData.optionsFrom ?? null
            break
          }
        }
      }
    }
  }
  return { pluginId, actionId, dynamicOptions }
})

/** Icono de la cabecera: locales directos, plugins por nombre diferido. */
const localIcons: Record<string, any> = {
  'local.set-var': Variable,
  'local.toggle-var': ToggleLeft,
  'local.toast': MessageSquare,
}
const actionIcon = computed(() => {
  if (localIcons[props.action.type]) return localIcons[props.action.type]
  if (!props.plugins) return Settings
  for (const pluginEntry of props.plugins) {
    const [pluginId, pluginData] = pluginEntry
    if (pluginData.actions) {
      for (const [actionId, actionData] of pluginData.actions) {
        if (`${pluginId}.${actionId}` === props.action.type) {
          return dynamicIcon(actionData?.icon) ?? Settings
        }
      }
    }
  }
  return Settings
})

// Helper functions for action types
const getActionBaseType = (type: string): string => {
  // Handle plugin.action format (e.g., "shell.shell" -> "shell")
  if (type.includes('.')) {
    return type.split('.')[1] || type
  }
  return type
}

const getActionDisplayName = (type: string): string => {
  // Try to get name from plugin data first
  if (props.plugins) {
    for (const pluginEntry of props.plugins) {
      const [pluginId, pluginData] = pluginEntry

      if (pluginData.actions) {
        for (const [actionId, actionData] of pluginData.actions) {
          const fullActionType = `${pluginId}.${actionId}`

          if (fullActionType === type) {
            return localizeActionField(actionData, 'name', currentLocale.value, actionId)
          }
        }
      }
    }
  }

  // Fallback to base type
  const baseType = getActionBaseType(type)

  const displayNames: Record<string, string> = {
    'shell': t('bd.actionFallback.shell'),
    'http': t('bd.actionFallback.http'),
    'hotkey': t('bd.actionFallback.hotkey'),
    'type': t('bd.actionFallback.type'),
    'multimedia': t('bd.actionFallback.multimedia'),
    'page': t('bd.actionFallback.page'),
    'open-app': t('bd.actionFallback.openApp'),
    'open-url': t('bd.actionFallback.openUrl'),
    'delay': t('bd.actionFallback.delay')
  }

  return displayNames[baseType] || baseType.toUpperCase()
}

/**
 * Parámetros con debounce (250 ms): SchemaForm emite el objeto completo por
 * tecla; sin esto cada tecla dispara un update-parameter (y su guardado).
 * Se fusiona lo pendiente y se emite por clave al expirar el temporizador.
 */
let pendingParams: Record<string, any> | null = null
let paramTimer: ReturnType<typeof setTimeout> | null = null
const PARAM_DEBOUNCE_MS = 250
const flushParameters = () => {
  if (paramTimer) {
    clearTimeout(paramTimer)
    paramTimer = null
  }
  if (!pendingParams) return
  const toEmit = pendingParams
  pendingParams = null
  for (const [key, value] of Object.entries(toEmit)) {
    emit('update-parameter', key, value)
  }
}
const updateParameters = (newParameters: Record<string, any>) => {
  pendingParams = { ...(pendingParams ?? {}), ...(newParameters ?? {}) }
  if (paramTimer) clearTimeout(paramTimer)
  paramTimer = setTimeout(flushParameters, PARAM_DEBOUNCE_MS)
}
onUnmounted(() => {
  if (paramTimer) clearTimeout(paramTimer)
  paramTimer = null
  pendingParams = null
})
</script>
