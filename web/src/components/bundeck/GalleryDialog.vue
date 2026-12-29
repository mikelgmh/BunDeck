<template>
  <dialog ref="dialog" class="bd-dlg bd-flex" :aria-label="t('bd.galleryTitle')" data-cy="bd-gallery-dialog">
    <div class="bd-dh">
      <h2>{{ t('bd.galleryTitle') }}</h2>
      <span class="bd-sp"></span>
      <button class="bd-ibtn" :aria-label="t('bd.close')" @click="close">
        <X :size="20" stroke-width="1.75" aria-hidden="true" />
      </button>
    </div>
    <div class="bd-pb">
      <p class="bd-hint" style="margin-top: 0">{{ t('bd.galleryHint') }}</p>
      <p v-if="error" class="bd-err" role="alert">{{ error }}</p>
      <p v-else-if="!loading && !templates.length" class="bd-hint" data-cy="bd-gallery-empty">
        {{ t('bd.galleryEmpty') }}
      </p>
      <ul v-else class="bd-glist" data-cy="bd-gallery-list">
        <li v-for="tpl in templates" :key="tpl.id" class="bd-pr">
          <div style="min-width: 0">
            <b>{{ tpl.name }}</b>
            <p class="bd-cap" style="margin: 2px 0">{{ tpl.description }}</p>
            <p class="bd-cap bd-mono">
              {{ t('bd.galleryCounts', { pages: tpl.counts.pages, buttons: tpl.counts.buttons }) }}
            </p>
          </div>
          <button
            class="bd-btn bd-pri"
            :disabled="installing === tpl.id"
            :data-cy="`bd-gallery-install-${tpl.id}`"
            @click="install(tpl.id)"
          >
            <Download :size="16" stroke-width="1.75" aria-hidden="true" />{{
              installing === tpl.id ? t('bd.galleryInstalling') : t('bd.galleryInstall')
            }}
          </button>
        </li>
      </ul>
    </div>
  </dialog>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { Download, X } from 'lucide-vue-next'
import { useI18nStore } from '../../composables/useI18n'
import { fetchGalleryTemplates, installGalleryTemplate, type GalleryTemplate } from '../../composables/useGallery'

const { t } = useI18nStore()

interface Emits {
  (e: 'installed', profileId: string, profileName: string): void
  (e: 'notify', message: string): void
}

const props = defineProps<{ apiBase: string }>()
const emit = defineEmits<Emits>()

const dialog = ref<HTMLDialogElement | null>(null)
const templates = ref<GalleryTemplate[]>([])
const loading = ref(false)
const installing = ref<string | null>(null)
const error = ref('')

const show = async () => {
  dialog.value?.showModal()
  loading.value = true
  error.value = ''
  try {
    templates.value = await fetchGalleryTemplates(props.apiBase)
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
}
const close = () => {
  dialog.value?.close()
}

const install = async (templateId: string) => {
  if (installing.value) return
  installing.value = templateId
  error.value = ''
  try {
    const res = await installGalleryTemplate(props.apiBase, templateId)
    emit('notify', t('bd.galleryInstalled', { name: res.profileName }))
    emit('installed', res.profileId, res.profileName)
    close()
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    installing.value = null
  }
}

defineExpose({ show, close })
</script>
