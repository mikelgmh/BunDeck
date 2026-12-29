<template>
  <dialog
    ref="dialog"
    class="bd-dlg bd-whatsnew"
    role="dialog"
    aria-modal="true"
    aria-labelledby="bd-whatsnew-title"
    data-cy="bd-whatsnew"
    @cancel.prevent="close"
  >
    <div class="bd-dh">
      <h2 id="bd-whatsnew-title">{{ t('bd.whatsNewTitle') }}</h2>
      <span class="bd-sp"></span>
      <button class="bd-ibtn" type="button" :aria-label="t('bd.close')" data-cy="bd-whatsnew-close" @click="close">
        <X :size="20" stroke-width="1.75" aria-hidden="true" />
      </button>
    </div>
    <div class="bd-pb bd-whatsnew-body">
      <section v-for="entry in entries" :key="entry.version" class="bd-whatsnew-entry">
        <h3 class="bd-whatsnew-version">v{{ entry.version }}</h3>
        <ul class="bd-whatsnew-items">
          <li v-for="(item, i) in entry.items" :key="i" class="bd-whatsnew-item">
            <span class="bd-whatsnew-icon" aria-hidden="true">
              <component :is="iconOf(item.icon)" :size="18" stroke-width="1.75" />
            </span>
            <span class="bd-whatsnew-text">
              <b>{{ t(item.titleKey) }}</b>
              <span>{{ t(item.bodyKey) }}</span>
            </span>
          </li>
        </ul>
      </section>
      <div class="bd-whatsnew-actions">
        <span class="bd-sp"></span>
        <button type="button" class="bd-btn bd-pri" data-cy="bd-whatsnew-gotit" @click="close">
          {{ t('bd.whatsNewGotIt') }}
        </button>
      </div>
    </div>
  </dialog>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { X } from 'lucide-vue-next'
import * as LucideIcons from 'lucide-vue-next'
import { useI18nStore } from '../../composables/useI18n'
import type { WhatsNewEntry } from '../../utils/whatsnew'

/**
 * Diálogo What's new versionado (4.2), patrón de SystemUpdateDialog
 * (dialog nativo bd-dlg con show/close expuestos). Se cierra con Entendido,
 * la X o Esc (cancel): en todos los casos emite `done` una sola vez para
 * que el padre persista seenVersion=actual.
 */
const props = defineProps<{ entries: WhatsNewEntry[] }>()
const emit = defineEmits<{ (e: 'done'): void }>()

const { t } = useI18nStore()
const icons = LucideIcons as Record<string, any>
const iconOf = (name?: string) => (name ? icons[name] : null) ?? icons.Sparkles

const dialog = ref<HTMLDialogElement | null>(null)
const doneEmitted = ref(false)

function close() {
  try {
    dialog.value?.close()
  } catch { /* noop */ }
  if (!doneEmitted.value) {
    doneEmitted.value = true
    emit('done')
  }
}

onMounted(() => {
  const el = dialog.value
  if (!el) return
  try {
    if (typeof el.showModal === 'function' && !el.open) el.showModal()
    else if (!el.open) el.setAttribute('open', '')
  } catch {
    try { el.setAttribute('open', '') } catch { /* noop */ }
  }
})

defineExpose({ close })
</script>

<style scoped>
.bd-whatsnew-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
  overflow-y: auto;
}
.bd-whatsnew-version {
  margin: 0 0 8px;
  font-size: 15px;
}
.bd-whatsnew-items {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.bd-whatsnew-item {
  display: flex;
  gap: 10px;
  align-items: flex-start;
}
.bd-whatsnew-icon {
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: 9px;
  border: 1px solid var(--bd-ln, #2f333a);
  color: var(--bd-ac, #e0a84a);
}
.bd-whatsnew-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.bd-whatsnew-text span {
  color: var(--bd-mu, #9aa0a8);
  line-height: 1.45;
}
.bd-whatsnew-actions {
  display: flex;
  align-items: center;
}
</style>
