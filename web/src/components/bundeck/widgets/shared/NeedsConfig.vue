<template>
  <button
    type="button"
    class="bd-needs-config"
    data-cy="bd-needs-config"
    :aria-label="ariaLabel"
    :title="ariaLabel"
    @click.stop="onClick"
  >
    <Settings :size="13" stroke-width="2" aria-hidden="true" />
    <TriangleAlert :size="13" stroke-width="2" aria-hidden="true" class="bd-needs-config-warn" />
  </button>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { Settings, TriangleAlert } from 'lucide-vue-next'
import {
  useOpenActionSettings,
  type OpenActionSettingsResult,
} from '../../../../composables/useOpenActionSettings'
import { useI18nStore } from '../../../../composables/useI18n'

/**
 * "not configured" badge common to the 13 surface controls.
 *
 * When to show it: the widget paints it with `v-if="!isConfigured"` where
 * `isConfigured` is defined by each action (e.g. empty `entityId` in
 * SmartHome/HomeAssistant, no `videoId` in YouTube, no `host` in OBS...).
 * Each widget documents its own condition; this component only paints.
 *
 * Position: absolute top-right of the key. Requires the widget root to have
 * `position: relative` (or any positioned ancestor
 * inside the key). It intercepts no other clicks (it is a small
 * corner button).
 *
 * On press: `useOpenActionSettings().openActionSettings({ actionType,
 * position })` -> `bundeck:open-action-settings` event that BunDeckApp
 * turns into key selection + right drawer open; remotely with no
 * drawer it opens the bundeck web (see the composable). Emits `opened` with the
 * result for tests/telemetry.
 */

interface Props {
  /** Action type (`pid.aid`), informational for the drawer listener. */
  actionType?: string
  /** Key position (the `position` prop ControlSurface forwards). */
  position?: number | null
  /** Bundeck UI URL for the remote fallback (prepared hook). */
  remoteUrl?: string
  /** Accessible text. i18n default. */
  label?: string
}

const props = withDefaults(defineProps<Props>(), {
  actionType: '',
  position: null,
  remoteUrl: '',
  label: '',
})

const emit = defineEmits<{
  (e: 'opened', result: OpenActionSettingsResult): void
}>()

const { t } = useI18nStore()
const { openActionSettings } = useOpenActionSettings()

const ariaLabel = computed(() => props.label || t('bd.widgetNeedsConfig'))

const onClick = () => {
  const result = openActionSettings({
    actionType: props.actionType || undefined,
    position: props.position,
    remoteUrl: props.remoteUrl || undefined,
  })
  emit('opened', result)
}
</script>

<style scoped>
.bd-needs-config {
  position: absolute;
  top: 4px;
  right: 4px;
  z-index: 5;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 3px 5px;
  border: 1px solid var(--bd-ln, #34363b);
  border-radius: 8px;
  color: var(--bd-mu, #9b9da1);
  background: var(--bd-sf, #191a1d);
  cursor: pointer;
  line-height: 1;
}
.bd-needs-config:hover {
  color: inherit;
  border-color: var(--bd-ac, #e0a84a);
}
.bd-needs-config:focus-visible {
  outline: 2px solid var(--bd-ac, #e0a84a);
  outline-offset: 2px;
}
.bd-needs-config-warn {
  color: var(--bd-warn, #e0a84a);
  animation: bd-needs-config-blink 1.2s ease-in-out infinite;
}
@keyframes bd-needs-config-blink {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.25;
  }
}
@media (prefers-reduced-motion: reduce) {
  .bd-needs-config-warn {
    animation: none;
  }
}
</style>
