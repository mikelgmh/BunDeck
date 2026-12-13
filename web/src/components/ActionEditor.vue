<template>
  <div class="card bg-base-300 p-3 cursor-default">
    <div class="flex items-center gap-2 mb-2">
      <!-- Drag Handle - ONLY draggable element -->
      <button
        data-swapy-handle
        class="btn btn-ghost btn-xs px-1 cursor-grab active:cursor-grabbing hover:bg-base-content/10"
        :title="t('bd.actionReorder')"
      >
        <GripVertical :size="16" class="text-base-content/50" />
      </button>

      <span class="text-xs font-medium text-base-content/70 uppercase tracking-wider" data-swapy-no-drag>{{ getActionDisplayName(action.type) }}</span>

      <button
        @click="testAction"
        class="btn btn-ghost btn-xs hover:btn-info ml-auto"
        data-swapy-no-drag
        data-cy="bd-action-test"
        :disabled="testing"
        :title="t('bd.actionTest')"
      >
        <Play :size="14" />
      </button>
      <button
        @click="$emit('remove')"
        class="btn btn-ghost btn-xs hover:btn-error"
        data-swapy-no-drag
        :title="t('bd.actionRemove')"
      >
        <Trash2 :size="14" />
      </button>
    </div>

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
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { GripVertical, Play, Trash2 } from 'lucide-vue-next'
import SchemaForm from './SchemaForm.vue'
import { useI18nStore } from '../composables/useI18n'
import { usePluginLocale } from '../composables/usePluginLocale'

const { t } = useI18nStore()
const { currentLocale, localizeActionField } = usePluginLocale()

interface ActionData {
  id?: string
  type: string
  parameters: Record<string, any>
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
  /** Base de la API del daemon (puerto 3001). Vacío = mismo origen. */
  apiBase?: string
}

interface Emits {
  (e: 'update-parameter', paramKey: string, value: any): void
  (e: 'remove'): void
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()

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

const updateParameters = (newParameters: Record<string, any>) => {
  // Emit updates for all changed parameters
  for (const [key, value] of Object.entries(newParameters)) {
    emit('update-parameter', key, value)
  }
}
</script>