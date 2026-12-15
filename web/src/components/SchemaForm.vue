<template>
  <div class="bd-schema" data-swapy-no-drag>
    <!-- Render each property based on its schema -->
    <div
      v-for="(property, propKey) in schemaProperties"
      :key="propKey"
      class="bd-fld"
    >
      <!-- Dynamic options field (optionsFrom): buscador con lista lazy.
           Solo renderiza las primeras N coincidencias (sin re-render completo
           por tecla). Escribe para filtrar, elige de la lista o escribe a mano. -->
      <template v-if="isDynField(propKey)">
        <label class="bd-lb" :for="`sf-${propKey}`">{{ property.title || propKey }}</label>
        <div class="bd-r2">
          <input
            :id="`sf-${propKey}`"
            :value="dynQuery"
            @input="onDynInput(propKey, ($event.target as HTMLInputElement).value)"
            @focus="dynOpen = true"
            @keydown.escape="dynOpen = false"
            type="text"
            :placeholder="property.ui.placeholder"
            class="bd-inp"
            data-swapy-no-drag
            data-cy="sf-dyn-input"
            autocomplete="off"
            spellcheck="false"
            role="combobox"
            :aria-expanded="dynOpen"
            :aria-controls="dynListId"
            aria-autocomplete="list"
          />
          <button
            @click="fetchDynamicOptions()"
            class="bd-btn"
            :title="es ? 'Recargar lista' : 'Reload list'"
            :aria-label="(es ? 'Recargar lista de ' : 'Reload options for ') + (property.title || propKey)"
            data-swapy-no-drag
            :disabled="dynLoading"
          >
            <component :is="RefreshCw" :size="16" stroke-width="1.75" aria-hidden="true" :class="{ 'animate-spin': dynLoading }" />
          </button>
          <button
            v-if="property.ui?.component === 'file'"
            @click="openFileDialog(propKey)"
            class="bd-btn"
            :title="es ? 'Seleccionar archivo' : 'Select file'"
            :aria-label="(es ? 'Seleccionar archivo: ' : 'Select file: ') + (property.title || propKey)"
            data-swapy-no-drag
          >
            <component :is="FolderOpen" :size="16" stroke-width="1.75" aria-hidden="true" />
          </button>
        </div>
        <ul
          v-if="dynOpen && dynLoaded && !dynError"
          :id="dynListId"
          class="bd-dyn-list"
          role="listbox"
          data-cy="sf-dyn-list"
        >
          <li v-for="o in visibleDynOptions" :key="o.value" role="option" :aria-selected="String(modelValue[propKey] ?? '') === o.value">
            <button type="button" class="bd-dyn-opt" data-cy="sf-dyn-opt" :data-value="o.value" @click="pickDynOption(propKey, o)">
              <span class="bd-dyn-val">{{ o.value }}</span>
              <small v-if="o.label !== o.value" class="bd-dyn-label">{{ o.label }}</small>
              <small v-if="o.state" class="bd-dyn-state">{{ o.state }}</small>
            </button>
          </li>
        </ul>
        <button
          v-if="dynOpen && dynHasMore"
          type="button"
          class="bd-btn bd-wide"
          data-cy="sf-dyn-more"
          data-swapy-no-drag
          @click="dynShowMore"
        >
          {{ es ? 'Mostrar más' : 'Show more' }} ({{ dynRemaining }} {{ es ? 'restantes' : 'remaining' }})
        </button>
        <p v-if="dynLoading" class="bd-hint">{{ es ? 'Cargando lista…' : 'Loading list…' }}</p>
        <p v-else-if="dynError" class="bd-hint">{{ (es ? 'No se pudo cargar la lista (' : 'Could not load the list (') + dynError + (es ? '). Puedes escribir el valor a mano.' : '). You can type the value manually.') }}</p>
        <p v-if="dynNeedsPluginConfig" class="bd-hint" data-cy="sf-dyn-config-hint">{{ es ? 'Configura la conexión en los ajustes del plugin (menú ⋯) y pulsa Recargar lista.' : 'Configure the connection in the plugin settings (⋯ menu) and press Reload list.' }}</p>
        <p v-else-if="dynHint" class="bd-hint">{{ dynHint }}</p>
        <p v-else-if="dynLoaded" class="bd-hint">{{ dynFilteredTotal }} {{ es ? 'opciones — mostrando' : 'options — showing' }} {{ visibleDynOptions.length }}. {{ es ? 'Escribe para filtrar.' : 'Type to filter.' }}</p>
      </template>

      <!-- Hotkey recorder (estilo Discord): Grabar captura la combinación -->
      <template v-else-if="isHotkeyField(String(propKey), property)">
        <label class="bd-lb" :for="`sf-${propKey}`">{{ property.title || propKey }}</label>
        <div class="bd-r2">
          <input
            :id="`sf-${propKey}`"
            :value="hotkeyDisplay(String(propKey))"
            @input="updateValue(propKey, ($event.target as HTMLInputElement).value)"
            type="text"
            :placeholder="property.ui?.placeholder || (es ? 'ctrl+c, alt+tab, etc' : 'ctrl+c, alt+tab, etc')"
            class="bd-inp bd-mono"
            :class="{ 'is-rec': hotkeyRecKey === String(propKey) }"
            data-swapy-no-drag
            autocomplete="off"
            spellcheck="false"
            :data-cy="`sf-hotkey-input-${propKey}`"
            :aria-label="property.title || String(propKey)"
          />
          <button
            type="button"
            class="bd-btn bd-hotkey-rec"
            :class="{ 'is-rec': hotkeyRecKey === String(propKey) }"
            :data-cy="`sf-hotkey-rec-${propKey}`"
            data-swapy-no-drag
            @click="toggleHotkeyRec(String(propKey))"
          >
            <span v-if="hotkeyRecKey === String(propKey)" class="bd-rec-dot" aria-hidden="true"></span>
            {{ hotkeyRecKey === String(propKey) ? (es ? 'Grabando…' : 'Recording…') : (es ? 'Grabar' : 'Record') }}
          </button>
        </div>
        <p v-if="hotkeyRecKey === String(propKey) && hotkeyGlobalSession" class="bd-hint" data-cy="sf-hotkey-hint-global">{{ es ? 'Grabando global… (incluye teclas del sistema). Esc cancela.' : 'Recording globally… (system keys included). Esc cancels.' }}</p>
        <p v-else-if="hotkeyRecKey === String(propKey)" class="bd-hint" data-cy="sf-hotkey-hint">{{ es ? 'Pulsa la combinación… (Esc cancela, Retroceso borra). Sin launcher global, teclas del sistema como Impr Pant o Win no se capturan: escríbelas a mano (p. ej. ctrl+printscreen)' : 'Press the combo… (Esc cancels, Backspace clears). Without the global launcher, system keys like PrintScreen or Win cannot be captured: type them manually (e.g. ctrl+printscreen)' }}</p>
      </template>

      <!-- String input -->
      <template v-else-if="property.ui?.component === 'input' && property.ui.type === 'text'">
        <label class="bd-lb" :for="`sf-${propKey}`">{{ property.title || propKey }}</label>
        <input
          :id="`sf-${propKey}`"
          :value="modelValue[propKey] || property.default || ''"
          @input="updateValue(propKey, ($event.target as HTMLInputElement).value)"
          type="text"
          :placeholder="property.ui.placeholder"
          class="bd-inp"
          data-swapy-no-drag
          autocomplete="off"
        />
      </template>

      <!-- URL input -->
      <template v-else-if="property.ui?.component === 'input' && property.ui.type === 'url'">
        <label class="bd-lb" :for="`sf-${propKey}`">{{ property.title || propKey }}</label>
        <input
          :id="`sf-${propKey}`"
          :value="modelValue[propKey] || property.default || ''"
          @input="updateValue(propKey, ($event.target as HTMLInputElement).value)"
          type="url"
          inputmode="url"
          :placeholder="property.ui.placeholder"
          class="bd-inp"
          data-swapy-no-drag
          autocomplete="off"
          spellcheck="false"
        />
      </template>

      <!-- Number input -->
      <template v-else-if="property.ui?.component === 'input' && property.ui.type === 'number'">
        <label class="bd-lb" :for="`sf-${propKey}`">{{ property.title || propKey }}</label>
        <input
          :id="`sf-${propKey}`"
          :value="modelValue[propKey] || property.default || 0"
          @input="updateValue(propKey, parseInt(($event.target as HTMLInputElement).value) || 0)"
          type="number"
          :placeholder="property.ui.placeholder"
          :min="property.ui.min"
          :max="property.ui.max"
          class="bd-inp"
          data-swapy-no-drag
        />
      </template>

      <!-- Slider (range + number for precision) -->
      <template v-else-if="property.ui?.component === 'slider'">
        <label class="bd-lb" :for="`sf-${propKey}`">{{ property.title || propKey }} <output class="bd-mono">{{ sliderVal(propKey, property) }}</output></label>
        <div class="bd-r2">
          <input
            :id="`sf-${propKey}`"
            :value="sliderVal(propKey, property)"
            @input="updateValue(propKey, sliderCoerce(($event.target as HTMLInputElement).value, property))"
            type="range"
            :min="sliderMin(property)"
            :max="sliderMax(property)"
            :step="sliderStep(property)"
            class="bd-inp bd-range"
            data-swapy-no-drag
            :aria-label="property.title || propKey"
          />
          <input
            :value="sliderVal(propKey, property)"
            @input="updateValue(propKey, sliderCoerce(($event.target as HTMLInputElement).value, property))"
            type="number"
            :min="sliderMin(property)"
            :max="sliderMax(property)"
            :step="sliderStep(property)"
            class="bd-inp bd-range-num"
            data-swapy-no-drag
            :aria-label="(property.title || propKey) + ' (valor)'"
          />
        </div>
      </template>

      <!-- Chips (píldoras; p. ej. acción HA filtrada por dominio de entidad) -->
      <template v-else-if="property.ui?.component === 'chips'">
        <span class="bd-lb" :id="`sf-${propKey}-lb`">{{ property.title || propKey }}</span>
        <div class="bd-chips" role="group" :aria-labelledby="`sf-${propKey}-lb`">
          <button
            v-for="option in optionsFor(propKey, property)"
            :key="option.value"
            type="button"
            class="bd-chip"
            :aria-pressed="String(modelValue[propKey] ?? property.default ?? '') === String(option.value)"
            data-swapy-no-drag
            @click="updateValue(propKey, option.value)"
          >{{ option.label }}</button>
        </div>
        <p v-if="propKey === 'action' && actionMismatch" class="bd-hint">{{ actionMismatch }}</p>
      </template>

      <!-- Paramétrico visual con tarjeta opcional (brillo, posición, …) -->
      <template v-else-if="isVisualCard(property)">
        <div class="bd-vcard" :class="{ 'is-off': isOptional(property) && !optOn(propKey) }">
          <div class="bd-vcard-h">
            <strong>{{ property.title || propKey }}</strong>
            <span class="bd-vcard-v">{{ visualText(propKey, property) }}</span>
            <button
              v-if="isOptional(property)"
              type="button"
              role="switch"
              class="bd-toggle"
              :aria-checked="optOn(propKey)"
              :aria-label="(es ? 'Establecer ' : 'Set ') + (property.title || propKey)"
              data-swapy-no-drag
              @click="toggleOpt(propKey, property)"
            ><span aria-hidden="true" /></button>
          </div>
          <div class="bd-vcard-b">
            <!-- Slider con relleno (brillo, posición, velocidad, …) -->
            <template v-if="property.ui?.component === 'fill-slider'">
              <div class="bd-fill" :style="{ '--p': fillPct(propKey, property) + '%' }">
                <div class="bd-fill-f" aria-hidden="true"></div>
                <input
                  :value="sliderVal(propKey, property)"
                  type="range"
                  :min="sliderMin(property)"
                  :max="sliderMax(property)"
                  :step="sliderStep(property)"
                  :aria-label="String(property.title || propKey)"
                  :disabled="isOptional(property) && !optOn(propKey)"
                  data-swapy-no-drag
                  @input="updateValue(propKey, sliderCoerce(($event.target as HTMLInputElement).value, property))"
                />
              </div>
            </template>
            <!-- Pista de gradiente con pomo (temperatura de color) -->
            <template v-else-if="property.ui?.component === 'gradient-slider'">
              <div
                class="bd-track"
                :style="{ '--q': fillFrac(propKey, property), '--c': kelvinColor(sliderVal(propKey, property)), ...(property.ui?.gradient ? { background: property.ui.gradient } : {}) }"
              >
                <i aria-hidden="true"></i>
                <input
                  :value="sliderVal(propKey, property)"
                  type="range"
                  :min="sliderMin(property)"
                  :max="sliderMax(property)"
                  :step="sliderStep(property)"
                  :aria-label="String(property.title || propKey)"
                  :disabled="isOptional(property) && !optOn(propKey)"
                  data-swapy-no-drag
                  @input="updateExclusive(propKey, sliderCoerce(($event.target as HTMLInputElement).value, property))"
                />
              </div>
            </template>
            <!-- Color HSL: muestras + tono + saturación (hex #rrggbb) -->
            <template v-else-if="property.ui?.component === 'hsl-color'">
              <div class="bd-swatches">
                <button
                  v-for="sw in HA_SWATCHES"
                  :key="sw.h + '-' + sw.s"
                  type="button"
                  class="bd-sw"
                  :style="{ background: hslToHex(sw.h, sw.s, 50) }"
                  :aria-label="(es ? 'Color ' : 'Color ') + sw.h + '°'"
                  :aria-pressed="swatchActive(propKey, sw)"
                  :disabled="isOptional(property) && !optOn(propKey)"
                  data-swapy-no-drag
                  @click="updateExclusive(propKey, hslToHex(sw.h, sw.s, 50))"
                ></button>
              </div>
              <div
                class="bd-track"
                :style="{ '--q': colorHsl(propKey).h / 360, '--c': hslToHex(colorHsl(propKey).h, 100, 50), background: 'linear-gradient(90deg,#f00,#ff0,#0f0,#0ff,#00f,#f0f,#f00)' }"
              >
                <i aria-hidden="true"></i>
                <input
                  :value="colorHsl(propKey).h"
                  type="range"
                  min="0"
                  max="360"
                  step="1"
                  :aria-label="(property.title || propKey) + (es ? ' (tono)' : ' (hue)')"
                  :disabled="isOptional(property) && !optOn(propKey)"
                  data-swapy-no-drag
                  @input="updateHue(propKey, Number(($event.target as HTMLInputElement).value))"
                />
              </div>
              <div
                class="bd-track"
                :style="{ '--q': colorHsl(propKey).s / 100, '--c': hslToHex(colorHsl(propKey).h, colorHsl(propKey).s, 50), background: `linear-gradient(90deg,#fff,${hslToHex(colorHsl(propKey).h, 100, 50)})` }"
              >
                <i aria-hidden="true"></i>
                <input
                  :value="colorHsl(propKey).s"
                  type="range"
                  min="0"
                  max="100"
                  step="1"
                  :aria-label="(property.title || propKey) + (es ? ' (saturación)' : ' (saturation)')"
                  :disabled="isOptional(property) && !optOn(propKey)"
                  data-swapy-no-drag
                  @input="updateSaturation(propKey, Number(($event.target as HTMLInputElement).value))"
                />
              </div>
            </template>
            <!-- Stepper − valor + (transición) -->
            <template v-else-if="property.ui?.component === 'stepper'">
              <div class="bd-stepper">
                <button type="button" class="bd-step" :aria-label="es ? 'Menos' : 'Less'" :disabled="isOptional(property) && !optOn(propKey)" data-swapy-no-drag @click="stepValue(propKey, property, -1)">−</button>
                <strong>{{ visualText(propKey, property) }}</strong>
                <button type="button" class="bd-step" :aria-label="es ? 'Más' : 'More'" :disabled="isOptional(property) && !optOn(propKey)" data-swapy-no-drag @click="stepValue(propKey, property, 1)">+</button>
              </div>
            </template>
            <!-- Dial de termostato (temperatura clima) -->
            <template v-else-if="property.ui?.component === 'dial'">
              <div class="bd-dial">
                <svg
                  viewBox="0 0 220 170" role="slider" tabindex="0"
                  :aria-label="String(property.title || propKey)"
                  :aria-valuemin="sliderMin(property)" :aria-valuemax="sliderMax(property)" :aria-valuenow="sliderVal(propKey, property)"
                  data-swapy-no-drag
                  @pointerdown="dialPointer(propKey, property, $event)"
                  @keydown="dialKey(propKey, property, $event)"
                >
                  <path :d="dialArc(135, 405)" fill="none" stroke="var(--bd-ln, #303237)" stroke-width="16" stroke-linecap="round" />
                  <path :d="dialArc(135, Math.max(135.1, 135 + dialFrac(propKey, property) * 270))" fill="none" stroke="var(--bd-ac, #e0a84a)" stroke-width="16" stroke-linecap="round" />
                  <circle :cx="dialKnob(propKey, property)[0]" :cy="dialKnob(propKey, property)[1]" r="11" fill="var(--bd-sf, #1a1c1f)" stroke="var(--bd-ac, #e0a84a)" stroke-width="4" />
                  <text x="110" y="108" text-anchor="middle" font-size="40" font-weight="600" fill="var(--bd-ink, currentColor)" class="bd-dial-t">{{ dialText(propKey, property) }}</text>
                  <text x="110" y="132" text-anchor="middle" font-size="13" fill="var(--bd-mu, #9b9da1)">{{ property.ui?.unit || '°C' }}</text>
                </svg>
                <div class="bd-stepper">
                  <button type="button" class="bd-step" :aria-label="es ? 'Bajar' : 'Decrease'" data-swapy-no-drag @click="stepValue(propKey, property, -1)">−</button>
                  <button type="button" class="bd-step" :aria-label="es ? 'Subir' : 'Increase'" data-swapy-no-drag @click="stepValue(propKey, property, 1)">+</button>
                </div>
              </div>
            </template>
            <div v-if="visualHints(propKey)" class="bd-hint-ends" aria-hidden="true"><span>{{ visualHints(propKey)?.left }}</span><span>{{ visualHints(propKey)?.right }}</span></div>
          </div>
        </div>
      </template>

      <!-- Color picker (hex #rrggbb + text for manual entry) -->
      <template v-else-if="property.ui?.component === 'color'">
        <label class="bd-lb" :for="`sf-${propKey}`">{{ property.title || propKey }}</label>
        <div class="bd-r2">
          <input
            :id="`sf-${propKey}`"
            :value="colorVal(propKey)"
            @input="updateValue(propKey, ($event.target as HTMLInputElement).value)"
            type="color"
            class="bd-inp bd-color"
            data-swapy-no-drag
            :aria-label="property.title || propKey"
          />
          <input
            :value="modelValue[propKey] ?? property.default ?? ''"
            @input="updateValue(propKey, ($event.target as HTMLInputElement).value)"
            type="text"
            :placeholder="property.ui.placeholder || '#ff8800'"
            class="bd-inp bd-mono"
            data-swapy-no-drag
            autocomplete="off"
            spellcheck="false"
            maxlength="7"
            :aria-label="(property.title || propKey) + ' (hex)'"
          />
        </div>
      </template>

      <!-- JSON object/array (headers, query, mappings): visible textarea with parse -->
      <template v-else-if="isJsonField(property)">
        <label class="bd-lb" :for="`sf-${propKey}`">{{ property.title || propKey }}</label>
        <textarea
          :id="`sf-${propKey}`"
          :value="jsonText(propKey, property)"
          @input="onJsonInput(propKey, ($event.target as HTMLTextAreaElement).value)"
          :placeholder="property.ui.placeholder"
          :rows="property.ui.rows || 4"
          class="bd-inp bd-mono"
          data-swapy-no-drag
          spellcheck="false"
          autocomplete="off"
          :data-cy="`sf-json-${propKey}`"
        ></textarea>
        <p v-if="jsonError(propKey)" class="bd-hint" data-cy="sf-json-error">{{ jsonError(propKey) }}</p>
      </template>

      <!-- Textarea -->
      <template v-else-if="property.ui?.component === 'textarea'">
        <label class="bd-lb" :for="`sf-${propKey}`">{{ property.title || propKey }}</label>
        <textarea
          :id="`sf-${propKey}`"
          :value="textAreaVal(propKey)"
          @input="updateValue(propKey, ($event.target as HTMLTextAreaElement).value)"
          :placeholder="property.ui.placeholder"
          :rows="property.ui.rows || 3"
          class="bd-inp"
          data-swapy-no-drag
        ></textarea>
      </template>

      <!-- Select dropdown -->
      <template v-else-if="property.ui?.component === 'select'">
        <label class="bd-lb" :for="`sf-${propKey}`">{{ property.title || propKey }}</label>
        <select
          :id="`sf-${propKey}`"
          :value="modelValue[propKey] || property.default || ''"
          @change="updateValue(propKey, ($event.target as HTMLSelectElement).value)"
          class="bd-inp"
          data-swapy-no-drag
        >
          <option value="">{{ property.ui.placeholder || (es ? 'Seleccionar…' : 'Select…') }}</option>
          <option
            v-for="option in optionsFor(propKey, property)"
            :key="option.value"
            :value="option.value"
          >
            {{ option.label }}
          </option>
        </select>
        <p v-if="propKey === 'action' && actionMismatch" class="bd-hint">{{ actionMismatch }}</p>
      </template>

      <!-- File input with button -->
      <template v-else-if="property.ui?.component === 'file'">
        <label class="bd-lb" :for="`sf-${propKey}`">{{ property.title || propKey }}</label>
        <div class="bd-r2">
          <input
            :id="`sf-${propKey}`"
            :value="modelValue[propKey] || property.default || ''"
            @input="updateValue(propKey, ($event.target as HTMLInputElement).value)"
            :type="property.ui.type || 'text'"
            :placeholder="property.ui.placeholder"
            class="bd-inp"
            data-swapy-no-drag
            autocomplete="off"
          />
          <button
            @click="openFileDialog(propKey)"
            class="bd-btn"
            :title="es ? 'Seleccionar archivo' : 'Select file'"
            :aria-label="(es ? 'Seleccionar archivo: ' : 'Select file: ') + (property.title || propKey)"
            data-swapy-no-drag
          >
            <component :is="FolderOpen" :size="16" stroke-width="1.75" aria-hidden="true" />
          </button>
        </div>
      </template>

      <!-- Special case: Page selector -->
      <template v-else-if="property.ui?.component === 'page-select'">
        <label class="bd-lb" :for="`sf-${propKey}`">{{ property.title || propKey }}</label>
        <select
          :id="`sf-${propKey}`"
          :value="modelValue[propKey] || property.default || ''"
          @change="updateValue(propKey, ($event.target as HTMLSelectElement).value)"
          class="bd-inp"
          data-swapy-no-drag
        >
          <option value="">{{ property.ui.placeholder || (es ? 'Seleccionar página…' : 'Select page…') }}</option>
          <option
            v-for="page in availablePages"
            :key="page.id"
            :value="page.id"
          >
            {{ page.name }}
          </option>
        </select>
        <p v-if="selectedPageName" class="bd-hint">
          {{ es ? 'Navegará a:' : 'Will navigate to:' }} {{ selectedPageName }}
        </p>
      </template>

      <!-- Hidden field (for internal use) -->
      <template v-else-if="property.ui?.component === 'hidden'">
        <!-- Hidden field, value managed internally -->
      </template>

      <!-- Fallback: Basic input for unknown types -->
      <template v-else>
        <label class="bd-lb" :for="`sf-${propKey}`">{{ property.title || propKey }}</label>
        <input
          :id="`sf-${propKey}`"
          :value="modelValue[propKey] || property.default || ''"
          @input="updateValue(propKey, ($event.target as HTMLInputElement).value)"
          type="text"
          :placeholder="property.ui?.placeholder"
          class="bd-inp"
          data-swapy-no-drag
          autocomplete="off"
        />
      </template>
      <p v-if="property.description" class="bd-hint">{{ property.description }}</p>
    </div>
    <div v-if="payloadPreview" class="bd-fld">
      <span class="bd-lb">{{ es ? 'Se enviará' : 'Will be sent' }}</span>
      <pre class="bd-mono bd-preview" aria-live="polite">{{ payloadPreview }}</pre>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { FolderOpen, RefreshCw } from 'lucide-vue-next'
import { getTunnelToken, tunnelApiBase } from '../composables/useTunnel'
import { usePluginLocale } from '../composables/usePluginLocale'

const { currentLocale, localizeProp } = usePluginLocale()
/** Visible copy follows the effective locale (English default, like the rest of the app). */
const es = computed(() => String(currentLocale.value || 'en').toLowerCase().startsWith('es'))

interface SchemaProperty {
  type: string
  title?: string
  description?: string
  default?: any
  enum?: string[]
  minimum?: number
  maximum?: number
  ui?: {
    component: string
    type?: string
    placeholder?: string
    options?: Array<{ value: any; label: string }>
    min?: number
    max?: number
    step?: number
    rows?: number
    /** Sufijo de la unidad mostrada junto al valor («%», « K», « s», «°C»). */
    unit?: string
    /** Fondo CSS de la pista (p. ej. gradiente cálido→frío de colorTemp). */
    gradient?: string
    /** Tarjeta con interruptor: apagado = no se envía el parámetro. */
    optional?: boolean
  }
  visibleWhen?: { field: string; domains?: string[]; actions?: string[]; values?: string[] }
}

interface Schema {
  type: 'object'
  properties: Record<string, SchemaProperty>
  required?: string[]
}

interface Props {
  schema: Schema
  modelValue: Record<string, any>
  availablePages?: Array<{ id: string; name: string }>
  /** Plugin/acción que se edita (para resolver opciones dinámicas). */
  pluginId?: string | null
  actionId?: string | null
  /** Declaración `optionsFrom` de la acción (campo con lista remota). */
  dynamicOptions?: { field: string; sourceAction?: string; cacheMs?: number; forwardParams?: string[] } | null
}

interface DynamicOption {
  value: string
  label: string
  domain?: string
  state?: string
  actions?: string[]
}

/** Caché en memoria por plugin/acción/campo+params (respeta cacheMs del plugin). */
const dynCache = new Map<string, { at: number; options: DynamicOption[] }>()

const props = defineProps<Props>()
const emit = defineEmits<Emits>()

/** Opciones visibles a la vez en el desplegable (lista lazy). */
const DYN_PAGE_SIZE = 50

const dynOptions = ref<DynamicOption[]>([])
const dynLoading = ref(false)
const dynError = ref('')
const dynLoaded = ref(false)
const dynOpen = ref(false)
const dynLimit = ref(DYN_PAGE_SIZE)
const dynUid = Math.random().toString(36).slice(2, 8)
const dynListId = computed(() => `dyn-${props.pluginId ?? 'p'}-${props.actionId ?? 'a'}-${dynUid}`)

const isDynField = (propKey: string): boolean =>
  !!props.pluginId && !!props.actionId && props.dynamicOptions?.field === propKey

const dynFieldKey = computed(() => props.dynamicOptions?.field ?? '')

const selectedDynOption = computed((): DynamicOption | null => {
  const k = dynFieldKey.value
  if (!k || !props.pluginId) return null
  const v = props.modelValue?.[k]
  if (v === undefined || v === null || v === '') return null
  return dynOptions.value.find((o) => o.value === String(v)) ?? null
})

/** Dominio de un entity_id ('' si no hay entidad). */
function domainOfEntityId(value: unknown): string {
  return String(value ?? '').split('.')[0]?.trim().toLowerCase() ?? ''
}

/**
 * Tabla dominio->campos (fallback para homeassistant cuando el schema no
 * trae `visibleWhen`). Dominios ausentes o entidad vacia: mostrar todo.
 * Debe reflejar HA_DOMAIN_FIELDS del daemon (daemon/.../homeassistant.plugin.ts).
 */
const HA_CONDITIONAL_FIELDS = ['brightness', 'color', 'colorTemp', 'transition', 'position', 'tilt', 'hvacMode', 'temperature', 'humidity', 'percentage', 'presetMode', 'volume', 'option', 'value', 'textValue', 'datetime', 'code']
const HA_DOMAIN_FIELDS: Record<string, string[]> = {
  light: ['brightness', 'color', 'colorTemp', 'transition'],
  switch: [],
  cover: ['position', 'tilt'],
  climate: ['hvacMode', 'temperature'],
  fan: ['percentage', 'presetMode'],
  input_boolean: [],
  group: [],
  siren: [],
  remote: [],
  camera: [],
  humidifier: ['humidity'],
  media_player: ['volume'],
  vacuum: [],
  input_number: ['value'],
  number: ['value'],
  input_select: ['option'],
  select: ['option'],
  input_text: ['textValue'],
  text: ['textValue'],
  input_datetime: ['datetime'],
  counter: [],
  timer: [],
  lock: ['code'],
  alarm_control_panel: ['code'],
  calendar: [],
  image: [],
  event: [],
  sensor: [],
  binary_sensor: [],
  device_tracker: [],
  person: [],
  zone: [],
  weather: [],
  sun: [],
  scene: [],
  script: [],
  automation: [],
  button: [],
  input_button: []
}

/**
 * Acciones por dominio (fallback local cuando la lista remota aún no cargó
 * y la entidad se escribió a mano). Debe reflejar HA_DOMAIN_ACTIONS del
 * daemon: lo que no está aquí no se ofrece para ese dominio.
 */
const HA_ACTIONS_BY_DOMAIN: Record<string, string[]> = {
  light: ['toggle', 'on', 'off', 'read'],
  switch: ['toggle', 'on', 'off', 'read'],
  fan: ['toggle', 'on', 'off', 'set-fan', 'read'],
  input_boolean: ['toggle', 'on', 'off', 'read'],
  group: ['toggle', 'on', 'off', 'read'],
  siren: ['toggle', 'on', 'off', 'read'],
  remote: ['toggle', 'on', 'off', 'read'],
  camera: ['toggle', 'on', 'off', 'read'],
  button: ['press', 'read'],
  input_button: ['press', 'read'],
  cover: ['open', 'close', 'stop', 'toggle', 'set-position', 'set-tilt', 'read'],
  climate: ['set-climate', 'read'],
  scene: ['activate', 'read'],
  script: ['activate', 'read'],
  automation: ['trigger', 'on', 'off', 'toggle', 'read'],
  lock: ['lock', 'unlock', 'open-lock', 'read'],
  media_player: ['on', 'off', 'toggle', 'media-play', 'media-pause', 'media-stop', 'media-next', 'media-prev', 'media-volume', 'media-mute', 'media-unmute', 'read'],
  vacuum: ['vacuum-start', 'vacuum-pause', 'vacuum-stop', 'vacuum-home', 'vacuum-locate', 'vacuum-spot', 'read'],
  humidifier: ['on', 'off', 'toggle', 'set-humidity', 'read'],
  input_number: ['set-value', 'increment', 'decrement', 'read'],
  number: ['set-value', 'read'],
  input_select: ['select-option', 'select-next', 'select-prev', 'read'],
  select: ['select-option', 'select-next', 'select-prev', 'read'],
  input_text: ['set-text', 'read'],
  text: ['set-text', 'read'],
  input_datetime: ['set-datetime', 'read'],
  counter: ['increment', 'decrement', 'reset-counter', 'read'],
  timer: ['timer-start', 'timer-pause', 'timer-cancel', 'timer-finish', 'read'],
  alarm_control_panel: ['alarm-home', 'alarm-away', 'alarm-night', 'alarm-disarm', 'alarm-trigger', 'read'],
  sensor: ['read'],
  binary_sensor: ['read'],
  device_tracker: ['read'],
  person: ['read'],
  zone: ['read'],
  weather: ['read'],
  sun: ['read']
}

/** Acciones conocidas para la entidad actual (remotas si cargaron, si no fallback por dominio). */
const haAllowedActions = computed((): string[] | null => {
  if (props.pluginId !== 'homeassistant') return null
  if (selectedDynOption.value?.actions) return selectedDynOption.value.actions.map(String)
  const domain = domainOfEntityId(props.modelValue?.['entityId'])
  if (!domain) return null
  return HA_ACTIONS_BY_DOMAIN[domain] ?? null
})

/** Texto del buscador (sincronizado con el valor del campo). */
const dynQuery = ref('')
watch(() => props.modelValue?.[dynFieldKey.value], (v) => {
  const s = String(v ?? '')
  if (s !== dynQuery.value) dynQuery.value = s
}, { immediate: true })

/** Coincidencias del buscador (bucle unico sobre datos; el DOM queda acotado). */
const dynFiltered = computed(() => {
  const q = dynQuery.value.trim().toLowerCase()
  if (!q) return dynOptions.value
  const out: DynamicOption[] = []
  for (const o of dynOptions.value) {
    if (o.value.toLowerCase().includes(q) || o.label.toLowerCase().includes(q)) out.push(o)
  }
  return out
})

const dynFilteredTotal = computed(() => dynFiltered.value.length)
const visibleDynOptions = computed(() => dynFiltered.value.slice(0, dynLimit.value))
const dynRemaining = computed(() => Math.max(0, dynFilteredTotal.value - visibleDynOptions.value.length))
const dynHasMore = computed(() => dynRemaining.value > 0)

/** Error por falta de configuracion del plugin (lleva a sus ajustes). */
const dynNeedsPluginConfig = computed(() => /ajuste.*plugin|URL base|token/i.test(dynError.value))

function onDynInput(fieldKey: string, value: string) {
  dynQuery.value = value
  dynLimit.value = DYN_PAGE_SIZE
  dynOpen.value = true
  updateValue(fieldKey, value)
  // Debounce 250 ms solo si el servidor filtra por `q` (app-list): evita
  // una petición por tecla. El resto filtra en cliente sin re-pedir.
  if (dynServerFilters.value) {
    if (dynDebounce) clearTimeout(dynDebounce)
    dynDebounce = setTimeout(() => { void fetchDynamicOptions() }, DYN_DEBOUNCE_MS)
  }
}

function pickDynOption(fieldKey: string, option: DynamicOption) {
  dynQuery.value = option.value
  updateValue(fieldKey, option.value)
  dynOpen.value = false
}

function dynShowMore() {
  dynLimit.value += DYN_PAGE_SIZE
}

/** Visibilidad condicional de un campo (metadata `visibleWhen` del schema
 *  o tabla dominio->campos para homeassistant). Fallback: mostrar todo.
 *  `actions` exige además que la acción elegida esté en la lista (si hay
 *  acción elegida); sin acción elegida no se oculta nada todavía.
 *  Sin entidad seleccionada solo se muestra el campo de entidad. */
function isPropVisible(propKey: string, property: SchemaProperty): boolean {
  // Sin elegir el elemento clave (entidad, dispositivo, escena…: el campo
  // con lista dinámica), solo se muestra ese campo: no hay nada que
  // configurar todavía (ni acciones ni controles).
  const dynKey = props.dynamicOptions?.field
  if (dynKey && propKey !== dynKey) {
    const v = props.modelValue?.[dynKey]
    if (v === undefined || v === null || String(v).trim() === '') return false
  }
  const vw = property.visibleWhen
  if (vw && ((vw.domains?.length ?? 0) > 0 || (vw.actions?.length ?? 0) > 0 || (vw.values?.length ?? 0) > 0)) {
    if (vw.values?.length) {
      const raw = props.modelValue?.[vw.field]
      if (raw === undefined || raw === null || raw === '') return true
      if (!vw.values.map(String).includes(String(raw))) return false
    }
    if (vw.domains?.length) {
      const domain = domainOfEntityId(props.modelValue?.[vw.field])
      if (!domain) return true
      if (!(domain in HA_DOMAIN_FIELDS) && !vw.domains.includes(domain)) return true
      if (!vw.domains.includes(domain)) return false
    }
    if (vw.actions?.length) {
      // La acción vive en el campo `action` del mismo formulario.
      const current = props.modelValue?.['action']
      if (current === undefined || current === null || current === '') return true
      if (!vw.actions.map(String).includes(String(current))) return false
    }
    return true
  }
  if (props.pluginId === 'homeassistant' && HA_CONDITIONAL_FIELDS.includes(propKey)) {
    const domain = domainOfEntityId(props.modelValue?.['entityId'])
    if (!domain || !(domain in HA_DOMAIN_FIELDS)) return true
    return HA_DOMAIN_FIELDS[domain].includes(propKey)
  }
  return true
}

const actionLabelOf = (value: string): string => {
  // Etiqueta localizada (schemaProperties ya pasa por el localizador).
  const act = (schemaProperties.value?.['action'] ?? props.schema.properties?.['action']) as SchemaProperty | undefined
  const opts = act?.ui?.options ?? []
  return opts.find((o) => String(o.value) === String(value))?.label ?? String(value)
}

/** Pista bajo el campo dinámico: estado + acciones compatibles de la entidad. */
const dynHint = computed(() => {
  const o = selectedDynOption.value
  const acts = o?.actions ?? haAllowedActions.value
  const parts: string[] = []
  if (o?.state) parts.push(`estado: ${o.state}`)
  if (Array.isArray(acts) && acts.length) {
    parts.push(`acciones: ${acts.map(actionLabelOf).join(', ')}`)
  }
  if (!o && acts?.length) {
    // Entidad escrita a mano sin lista remota: se filtra por dominio local.
    return parts.join(' · ')
  }
  return parts.join(' · ')
})

/**
 * Filtra el select `action` a las acciones compatibles con la entidad
 * elegida. Con lista remota usa sus `actions`; sin ella (entidad escrita
 * a mano o lista aún sin cargar) usa el fallback por dominio, así un
 * `button.*` nunca ofrece encender/apagar.
 */
const optionsFor = (propKey: string, property: SchemaProperty) => {
  const base = property.ui?.options ?? []
  if (propKey !== 'action') return base
  const acts = selectedDynOption.value?.actions ?? haAllowedActions.value
  if (!acts) return base
  const allowed = new Set(acts.map(String))
  const current = props.modelValue?.['action']
  const filtered = base.filter(
    (o) => allowed.has(String(o.value)) || (current !== undefined && String(o.value) === String(current))
  )
  return filtered.length ? filtered : base
}

/** Aviso cuando la acción elegida no es compatible con la entidad. */
const actionMismatch = computed(() => {
  const acts = selectedDynOption.value?.actions ?? haAllowedActions.value
  const cur = props.modelValue?.['action']
  if (!acts || cur === undefined || cur === null || cur === '') return ''
  if (!acts.map(String).includes(String(cur))) {
    const where = selectedDynOption.value?.value ?? props.modelValue?.['entityId']
    return es.value
      ? `«${actionLabelOf(String(cur))}» no es compatible con ${where}`
      : `«${actionLabelOf(String(cur))}» is not compatible with ${where}`
  }
  return ''
})

/** Debounce del buscador dinámico (ms entre tecla y petición). */
const DYN_DEBOUNCE_MS = 250
let dynDebounce: ReturnType<typeof setTimeout> | null = null

/**
 * ¿El servidor filtra por `q`? Solo entonces se re-pide al escribir
 * (app-list declara forwardParams:['q']; HA y otros filtran en cliente
 * con la lista ya cargada y no deben re-pedir por tecla).
 */
const dynServerFilters = computed(() => {
  const fp = (props.dynamicOptions as unknown as { forwardParams?: unknown })?.forwardParams
  return Array.isArray(fp) && fp.includes('q')
})

const fetchDynamicOptions = async () => {
  if (!props.pluginId || !props.actionId || !props.dynamicOptions?.field) return
  dynLoading.value = true
  dynError.value = ''
  try {
    const protocol = window.location.protocol === 'https:' ? 'https:' : 'http:'
    const hostname = window.location.hostname
    const tunnelToken = getTunnelToken()
    const apiBase = tunnelToken ? tunnelApiBase(tunnelToken) : `${protocol}//${hostname}:3001/api/v1`
    const cacheMs = props.dynamicOptions.cacheMs ?? 30000
    // El texto del buscador viaja como `q`: forma parte de la clave para no
    // servir lista sin filtrar cuando el servidor filtra (app-list).
    const params = { ...(props.modelValue ?? {}), q: dynQuery.value }
    const key = `${props.pluginId}.${props.actionId}.${props.dynamicOptions.field}:${JSON.stringify(params)}`
    const hit = dynCache.get(key)
    if (hit && Date.now() - hit.at < cacheMs) {
      dynOptions.value = hit.options
      dynLoaded.value = true
      dynLimit.value = DYN_PAGE_SIZE
      return
    }
    const res = await fetch(`${apiBase}/plugins/action-options`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pluginId: props.pluginId,
        actionId: props.actionId,
        field: props.dynamicOptions.field,
        // El texto del buscador viaja como `q` (app-list lo declara en
        // forwardParams; el resto de plugins lo ignora por su forwardParams).
        params
      }),
      signal: AbortSignal.timeout(25000)
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(String(body?.error ?? `Error ${res.status}`))
    if (body?.success === false) throw new Error(String(body?.error ?? 'No se pudieron obtener las opciones'))
    const list: DynamicOption[] = (Array.isArray(body?.options) ? body.options : [])
      .filter((o: any) => o && o.value !== undefined)
      .map((o: any) => ({
        value: String(o.value),
        label: String(o.label ?? o.value),
        domain: o.domain ? String(o.domain) : undefined,
        state: o.state !== undefined ? String(o.state) : undefined,
        actions: Array.isArray(o.actions) ? o.actions.map(String) : undefined
      }))
    dynOptions.value = list
    dynLoaded.value = true
    dynLimit.value = DYN_PAGE_SIZE
    dynCache.set(key, { at: Date.now(), options: list })
  } catch (e) {
    dynError.value = e instanceof Error ? e.message : String(e)
  } finally {
    dynLoading.value = false
  }
}

onMounted(() => {
  if (props.pluginId && props.actionId && props.dynamicOptions?.field) fetchDynamicOptions()
})

onUnmounted(() => {
  if (dynDebounce) clearTimeout(dynDebounce)
})

interface Emits {
  (e: 'update:modelValue', value: Record<string, any>): void
}

// Get only visible properties (not hidden), with display strings localized.
// Este computed es el ÚNICO punto de render de campos: title, description,
// placeholder y option.label pasan por el localizador con el idioma
// efectivo (locale → en → valor plano). Las claves de modelValue y los
// values de opciones no se tocan.
const schemaProperties = computed(() => {
  const properties: Record<string, SchemaProperty> = {}
  const locale = currentLocale.value

  for (const [key, property] of Object.entries(props.schema.properties)) {
    if (property.ui?.component !== 'hidden' && isPropVisible(key, property)) {
      const loc = localizeProp(property, locale)
      properties[key] = {
        ...property,
        title: loc.title || property.title,
        description: loc.description || property.description,
        ui: {
          ...property.ui,
          placeholder: loc.placeholder || property.ui?.placeholder,
          options: loc.options.length ? loc.options : property.ui?.options,
        },
      } as SchemaProperty
    }
  }

  return properties
})

// Get selected page name for display
const selectedPageName = computed(() => {
  if (!props.availablePages || !props.modelValue.pageId) return ''
  const page = props.availablePages.find(p => p.id === props.modelValue.pageId)
  return page ? page.name : ''
})

/** Helpers del control deslizante: el rango sale del schema (minimum/
 *  maximum) con fallback a ui.min/max; el valor respeta enteros. */
const sliderMin = (p: SchemaProperty): number =>
  (typeof p.minimum === 'number' ? p.minimum : undefined)
  ?? (typeof p.ui?.min === 'number' ? p.ui.min : undefined) ?? 0
const sliderMax = (p: SchemaProperty): number =>
  (typeof p.maximum === 'number' ? p.maximum : undefined)
  ?? (typeof p.ui?.max === 'number' ? p.ui.max : undefined) ?? 100
const sliderStep = (p: SchemaProperty): number =>
  (typeof p.ui?.step === 'number' && p.ui.step > 0 ? p.ui.step : undefined)
  ?? (String(p.type) === 'number' && !Number.isInteger(sliderMin(p)) ? 0.5 : 1)
const sliderVal = (key: string, p: SchemaProperty): number => {
  const raw = props.modelValue?.[key]
  const n = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isFinite(n)) return (typeof p.default === 'number' ? p.default : sliderMin(p))
  return Math.min(sliderMax(p), Math.max(sliderMin(p), n))
}
const sliderCoerce = (raw: string, p: SchemaProperty): number => {
  const n = Number(raw)
  if (!Number.isFinite(n)) return sliderMin(p)
  const clamped = Math.min(sliderMax(p), Math.max(sliderMin(p), n))
  return String(p.type) === 'integer' ? Math.round(clamped) : clamped
}
/** Valor hex válido para el <input type="color"> (fallback blanco). */
const colorVal = (key: string): string => {
  const v = String(props.modelValue?.[key] ?? '')
  return /^#[0-9a-fA-F]{6}$/.test(v) ? v : '#ffffff'
}

/* ---------- Campos JSON visibles (http headers/query/mappings) ---------- */

/** Object/array field rendered as an editable JSON textarea. */
const isJsonField = (p: SchemaProperty): boolean =>
  (String(p?.type) === 'object' && (p?.ui?.component === 'json' || p?.ui?.component === 'key-value')) ||
  (String(p?.type) === 'array' && p?.ui?.component === 'textarea')

/** Display text: raw strings pass through, objects/arrays are stringified. */
const jsonText = (key: string, p: SchemaProperty): string => {
  const v = props.modelValue?.[key]
  if (typeof v === 'string') return v
  if (v === undefined || v === null) {
    if (p.default !== undefined && p.default !== null) {
      try { return JSON.stringify(p.default, null, 2) } catch { return '' }
    }
    return ''
  }
  try { return JSON.stringify(v, null, 2) } catch { return String(v) }
}

const jsonErrors = ref<Record<string, string>>({})
const jsonError = (key: string): string => jsonErrors.value[key] ?? ''

/** Parse on input; keep raw text while invalid so typing never loses data. */
const onJsonInput = (key: string, text: string) => {
  const t = String(text ?? '')
  if (!t.trim()) {
    delete jsonErrors.value[key]
    updateValue(key, undefined)
    return
  }
  try {
    updateValue(key, JSON.parse(t))
    delete jsonErrors.value[key]
  } catch {
    jsonErrors.value[key] = es.value ? 'JSON inválido (se guarda el texto hasta que sea válido).' : 'Invalid JSON (text kept until it parses).'
    updateValue(key, t)
  }
}

/** Plain textarea display: stringify objects so they stay editable. */
const textAreaVal = (key: string): string => {
  const v = props.modelValue?.[key]
  if (v === undefined || v === null) return ''
  if (typeof v === 'string') return v
  try { return JSON.stringify(v, null, 2) } catch { return String(v) }
}

/* ---------- Controles visuales (tarjetas HA estilo Lovelace) ---------- */

const HA_VISUAL_COMPONENTS = ['fill-slider', 'gradient-slider', 'hsl-color', 'stepper', 'dial']
const isVisualCard = (p: SchemaProperty): boolean => HA_VISUAL_COMPONENTS.includes(p.ui?.component ?? '')
const isOptional = (p: SchemaProperty): boolean => p.ui?.optional === true

/** Muestras de color fijas (tono, saturación). */
const HA_SWATCHES = [
  { h: 0, s: 90 }, { h: 30, s: 95 }, { h: 50, s: 95 }, { h: 130, s: 70 },
  { h: 200, s: 80 }, { h: 270, s: 70 }, { h: 320, s: 80 }
]

const clampNum = (v: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, v))

function hslToHex(h: number, s: number, l = 50): string {
  h = ((Number(h) % 360) + 360) % 360
  s = clampNum(Number(s), 0, 100) / 100
  l = clampNum(Number(l), 0, 100) / 100
  const a = s * Math.min(l, 1 - l)
  const f = (n: number) => {
    const k = (n + h / 30) % 12
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0')
  }
  return `#${f(0)}${f(8)}${f(4)}`
}

function hexToHsl(hex: unknown): { h: number; s: number } {
  const m = /^#([0-9a-fA-F]{6})$/.exec(String(hex ?? '').trim())
  if (!m) return { h: 0, s: 0 }
  const n = parseInt(m[1], 16)
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (max === min) return { h: 0, s: 0 }
  const d = max - min
  const s = d / (1 - Math.abs(2 * l - 1))
  let h = 0
  if (max === r) h = ((g - b) / d) % 6
  else if (max === g) h = (b - r) / d + 2
  else h = (r - g) / d + 4
  return { h: Math.round(((h * 60) + 360) % 360), s: Math.round(s * 100) }
}

/** Tono/saturación actuales del campo color (hex del modelo). */
const colorHsl = (key: string): { h: number; s: number } => hexToHsl(colorVal(key))

const swatchActive = (key: string, sw: { h: number; s: number }): boolean => {
  if (!optOn(key)) return false
  return String(props.modelValue?.[key] ?? '').toLowerCase() === hslToHex(sw.h, sw.s, 50)
}

/** Color y temperatura de color son excluyentes (como en Lovelace):
 *  fijar uno retira el otro en el mismo evento atómico. */
const HA_EXCLUSIVE: Record<string, string> = { color: 'colorTemp', colorTemp: 'color' }

/** Escribe un valor retirando su excluyente, en un solo evento. */
const updateExclusive = (key: string, value: any) => {
  const peer = HA_EXCLUSIVE[key]
  if (!peer) {
    updateValue(key, value)
    return
  }
  emit('update:modelValue', { ...(props.modelValue ?? {}), [key]: value, [peer]: undefined })
}

/** Al mover el tono con saturación 0 el color seguiría blanco: se sube a 100. */
const updateHue = (key: string, h: number) => {
  const { s } = colorHsl(key)
  updateExclusive(key, hslToHex(h, s === 0 ? 100 : s, 50))
}
const updateSaturation = (key: string, s: number) => {
  updateExclusive(key, hslToHex(colorHsl(key).h, s, 50))
}

/** Aproximación cálido→frío para el pomo de temperatura de color. */
const kelvinColor = (kelvin: number): string => {
  const t = clampNum((Number(kelvin) - 2000) / 4500, 0, 1)
  return `rgb(${Math.round(255 - t * 70)},${Math.round(176 + t * 40)},${Math.round(90 + t * 165)})`
}

/** ¿El parámetro opcional está incluido (apagado = no se envía)? */
const optOn = (key: string): boolean => {
  const v = props.modelValue?.[key]
  return v !== undefined && v !== null && v !== ''
}

const clearOpt = (key: string) => {
  // Se propaga como `undefined` (no se borra la clave): los padres
  // fusionan objetos (merge) y una clave ausente sobreviviría en el
  // merge, haciendo imposible apagar el toggle. Con `undefined` el
  // toggle se apaga, la vista previa lo omite, el daemon no lo envía
  // y el JSON guardado lo descarta.
  updateValue(key, undefined)
}

/** Valor por defecto al activar una tarjeta opcional. */
const optEnableDefault = (key: string, p: SchemaProperty): any => {
  if (p.default !== undefined) return p.default
  if (p.ui?.component === 'hsl-color') return '#ffffff'
  if (String(p.type) === 'string') return ''
  return sliderMin(p)
}

const toggleOpt = (key: string, p: SchemaProperty) => {
  if (optOn(key)) {
    clearOpt(key)
    return
  }
  const next = { ...(props.modelValue ?? {}), [key]: optEnableDefault(key, p) }
  const peer = HA_EXCLUSIVE[key]
  if (peer && next[peer] !== undefined && next[peer] !== null && next[peer] !== '') {
    next[peer] = undefined
  }
  emit('update:modelValue', next)
}

/** Fracción 0-1 del valor dentro de [min,max] (para rellenos y pomos). */
const fillFrac = (key: string, p: SchemaProperty): number => {
  const min = sliderMin(p), max = sliderMax(p)
  if (!(max > min)) return 0
  return clampNum((sliderVal(key, p) - min) / (max - min), 0, 1)
}
const fillPct = (key: string, p: SchemaProperty): number => Math.round(fillFrac(key, p) * 100)

/** Texto del valor de una tarjeta visual («180 · 71%», «3000 K», …). */
const visualText = (key: string, p: SchemaProperty): string => {
  if (isOptional(p) && !optOn(key)) return es.value ? 'Sin cambios' : 'No change'
  const unit = p.ui?.unit ?? ''
  const comp = p.ui?.component ?? ''
  if (comp === 'hsl-color') return String(props.modelValue?.[key] ?? '#ffffff').toLowerCase()
  if (comp === 'fill-slider' && unit === '%' && sliderMax(p) === 255) {
    return `${Math.round(sliderVal(key, p) / 2.55)}%`
  }
  if (comp === 'dial') return dialText(key, p)
  return `${sliderVal(key, p)}${unit}`
}

/** Pistas en los extremos (posición, temperatura de color). */
const visualHints = (key: string): { left: string; right: string } | null => {
  if (key === 'position') return es.value ? { left: 'Cerrada', right: 'Abierta' } : { left: 'Closed', right: 'Open' }
  if (key === 'colorTemp') return es.value ? { left: 'Cálida', right: 'Fría' } : { left: 'Warm', right: 'Cool' }
  return null
}

/** ±paso con clamp a [min,max] (stepper y dial). Escribe el valor (auto-activa). */
const stepValue = (key: string, p: SchemaProperty, dir: 1 | -1) => {
  const min = sliderMin(p), max = sliderMax(p)
  const step = (typeof p.ui?.step === 'number' && p.ui.step > 0 ? p.ui.step : undefined) ?? sliderStep(p)
  const raw = sliderVal(key, p) + dir * step
  const rounded = Math.round(raw * 100) / 100
  updateValue(key, String(p.type) === 'integer' ? Math.round(clampNum(rounded, min, max)) : clampNum(rounded, min, max))
}

/* ----- Dial de termostato (arco SVG 135°→405°, arrastrable + teclado) ----- */
const DIAL_CX = 110, DIAL_CY = 100, DIAL_R = 84
const dialPoint = (angleDeg: number): [number, number] => [
  DIAL_CX + DIAL_R * Math.cos(angleDeg * Math.PI / 180),
  DIAL_CY + DIAL_R * Math.sin(angleDeg * Math.PI / 180)
]
const dialArc = (from: number, to: number): string => {
  const [x1, y1] = dialPoint(from), [x2, y2] = dialPoint(to)
  return `M${x1} ${y1}A${DIAL_R} ${DIAL_R} 0 ${to - from > 180 ? 1 : 0} 1 ${x2} ${y2}`
}
const dialFrac = (key: string, p: SchemaProperty): number => fillFrac(key, p)
const dialAngle = (key: string, p: SchemaProperty): number => 135 + dialFrac(key, p) * 270
const dialKnob = (key: string, p: SchemaProperty): [number, number] => dialPoint(dialAngle(key, p))
const dialText = (key: string, p: SchemaProperty): string => {
  const v = sliderVal(key, p)
  return (Math.round(v * 10) / 10).toFixed(1).replace(/\.0$/, '')
}
const dialSetPointer = (key: string, p: SchemaProperty, clientX: number, clientY: number, rect: DOMRect) => {
  const min = sliderMin(p), max = sliderMax(p)
  const step = (typeof p.ui?.step === 'number' && p.ui.step > 0 ? p.ui.step : undefined) ?? sliderStep(p)
  const k = 220 / rect.width
  const ang = Math.atan2((clientY - rect.top) * k - DIAL_CY, (clientX - rect.left) * k - DIAL_CX) * 180 / Math.PI
  let a = (ang - 135 + 360) % 360
  if (a > 270) a = a > 315 ? 0 : 270
  const raw = min + (a / 270) * (max - min)
  const steps = Math.round((raw - min) / step)
  const v = Math.round((min + steps * step) * 100) / 100
  updateValue(key, String(p.type) === 'integer' ? Math.round(clampNum(v, min, max)) : clampNum(v, min, max))
}
const dialPointer = (key: string, p: SchemaProperty, e: PointerEvent) => {
  const svg = e.currentTarget as SVGElement
  const move = (ev: PointerEvent) => {
    const rect = svg.getBoundingClientRect()
    dialSetPointer(key, p, ev.clientX, ev.clientY, rect)
  }
  const up = () => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  const rect = svg.getBoundingClientRect()
  dialSetPointer(key, p, e.clientX, e.clientY, rect)
}
const dialKey = (key: string, p: SchemaProperty, e: KeyboardEvent) => {
  const dir = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? -1 : 0
  if (dir !== 0) {
    e.preventDefault()
    stepValue(key, p, dir as 1 | -1)
  }
}

/** Vista previa del payload (formularios con selector dinámico; sin secretos). */
const payloadPreview = computed((): string => {
  const dynKey = props.dynamicOptions?.field
  if (!dynKey) return ''
  const key = props.modelValue?.[dynKey]
  if (key === undefined || key === null || String(key).trim() === '') return ''
  const out: Record<string, any> = {}
  for (const [k, v] of Object.entries(props.modelValue ?? {})) {
    if (v === undefined || v === null || v === '') continue
    if (/token|password|secret/i.test(k) || k === 'baseUrl' || k === 'apiKey') continue
    out[k] = v
  }
  return JSON.stringify(out, null, 1)
})

/* ---------- Grabadora de atajos (estilo Discord) ---------- */

/** ¿Campo de atajo? Componente explícito `hotkey` o `keys`/`hotkey` de tipo texto. */
const isHotkeyField = (key: string, prop: SchemaProperty): boolean => {
  if (prop?.ui?.component === 'hotkey') return true
  const k = String(key ?? '').toLowerCase()
  return (k === 'keys' || k === 'hotkey') && String(prop?.type) === 'string'
}

const hotkeyRecKey = ref<string | null>(null)
const hotkeyLive = ref('')

const hotkeyDisplay = (key: string): string => {
  if (hotkeyRecKey.value === key && hotkeyLive.value) return hotkeyLive.value
  return String(props.modelValue?.[key] ?? '')
}

/** Normaliza `KeyboardEvent.key` al vocabulario del daemon (minúsculas). */
function hotkeyNormKey(raw: string): string {
  const k = String(raw ?? '')
  if (k === ' ') return 'space'
  if (k.length === 1) return k.toLowerCase()
  const lower = k.toLowerCase()
  const aliases: Record<string, string> = {
    arrowleft: 'left', arrowright: 'right', arrowup: 'up', arrowdown: 'down',
    spacebar: 'space', esc: 'esc', del: 'del', ins: 'insert',
    pgup: 'pageup', pgdn: 'pagedown', pageup: 'pageup', pagedown: 'pagedown',
    return: 'enter', apps: 'contextmenu',
    snapshot: 'printscreen', prtsc: 'printscreen',
  }
  if (aliases[lower]) return aliases[lower]
  return lower
}

/** Construye "ctrl+shift+m" desde el evento. Null si solo hay modificadores. */
function hotkeyFromEvent(ev: KeyboardEvent): string | null {
  const key = String((ev as any).key ?? '')
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(key)) return null
  if (!key) return null
  const mods: string[] = []
  if (ev.ctrlKey) mods.push('ctrl')
  if (ev.altKey) mods.push('alt')
  if (ev.shiftKey) mods.push('shift')
  if (ev.metaKey) mods.push('meta')
  const norm = hotkeyNormKey(key)
  if (!norm) return null
  return [...mods, norm].join('+')
}

function stopHotkeyRec() {
  hotkeyRecKey.value = null
  hotkeyLive.value = ''
  window.removeEventListener('keydown', onHotkeyRecKeydown, true)
  window.removeEventListener('blur', stopHotkeyRec)
  void cancelGlobalCapture()
}

/* ----- Captura global vía launcher (push WS daemon → launcher) ----- */

const hotkeyGlobalSession = ref<string | null>(null)
const hotkeyGlobalKey = ref<string | null>(null)
const hotkeyGlobalTimer = ref<ReturnType<typeof setInterval> | null>(null)
const hotkeyGlobalTimeout = ref<ReturnType<typeof setTimeout> | null>(null)

/** Limpia la sesión global sin avisar al daemon (resultado ya aplicado o local manda). */
function clearGlobalCapture() {
  if (hotkeyGlobalTimer.value) {
    clearInterval(hotkeyGlobalTimer.value)
    hotkeyGlobalTimer.value = null
  }
  if (hotkeyGlobalTimeout.value) {
    clearTimeout(hotkeyGlobalTimeout.value)
    hotkeyGlobalTimeout.value = null
  }
  window.removeEventListener('bundeck:hotkey-capture-result', onHotkeyGlobalResult)
  hotkeyGlobalSession.value = null
  hotkeyGlobalKey.value = null
}

/** Cancela la sesión global en el daemon (fuego y olvido). */
async function cancelGlobalCapture() {
  const session = hotkeyGlobalSession.value
  clearGlobalCapture()
  if (!session) return
  try {
    const apiBase = await resolveApiBase()
    await fetch(`${apiBase}/hotkey-capture/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session }),
      signal: AbortSignal.timeout(4000),
    })
  } catch {
    /* mejor esfuerzo */
  }
}

function onHotkeyGlobalResult(e: Event) {
  const d = (e as CustomEvent).detail ?? {}
  if (!hotkeyGlobalSession.value || d.session !== hotkeyGlobalSession.value) return
  if (!hotkeyGlobalKey.value || hotkeyRecKey.value !== hotkeyGlobalKey.value) {
    clearGlobalCapture()
    return
  }
  if (d.status === 'captured' && d.combo) {
    const key = hotkeyGlobalKey.value
    hotkeyLive.value = String(d.combo)
    updateValue(key, String(d.combo))
    stopHotkeyRec()
  } else {
    // cancelled/timeout/unsupported: el grabador local del navegador sigue
    // activo como fallback (sin launcher no hay teclas del sistema).
    clearGlobalCapture()
  }
}

/** Respaldo por si el broadcast WS se pierde: sondeo del resultado. */
async function pollGlobalResult() {
  const session = hotkeyGlobalSession.value
  if (!session || hotkeyRecKey.value !== hotkeyGlobalKey.value) {
    clearGlobalCapture()
    return
  }
  try {
    const apiBase = await resolveApiBase()
    const res = await fetch(
      `${apiBase}/hotkey-capture/result?session=${encodeURIComponent(session)}`,
      { signal: AbortSignal.timeout(4000) },
    )
    if (!res.ok) return
    onHotkeyGlobalResult(
      new CustomEvent('bundeck:hotkey-capture-result', { detail: await res.json().catch(() => ({})) }),
    )
  } catch {
    /* reintenta en el siguiente tick */
  }
}

/**
 * Pide al daemon una sesión de captura global (el launcher la ve por WS e
 * instala su hook). Si falla (túnel, daemon viejo, launcher ausente, 409),
 * no pasa nada: el grabador local del navegador sigue activo.
 */
async function startGlobalCapture(key: string, session: string, timeoutMs: number) {
  try {
    const apiBase = await resolveApiBase()
    const res = await fetch(`${apiBase}/hotkey-capture/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session, timeoutMs }),
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) return
    const body = await res.json().catch(() => null)
    if (!body?.success) return
    if (hotkeyRecKey.value !== key) {
      // El usuario ya canceló mientras se pedía la sesión.
      try {
        await fetch(`${apiBase}/hotkey-capture/cancel`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ session }),
          signal: AbortSignal.timeout(4000),
        })
      } catch {
        /* mejor esfuerzo */
      }
      return
    }
    hotkeyGlobalSession.value = session
    hotkeyGlobalKey.value = key
    window.addEventListener('bundeck:hotkey-capture-result', onHotkeyGlobalResult)
    if (hotkeyGlobalTimer.value) clearInterval(hotkeyGlobalTimer.value)
    hotkeyGlobalTimer.value = setInterval(() => {
      void pollGlobalResult()
    }, 500)
    if (hotkeyGlobalTimeout.value) clearTimeout(hotkeyGlobalTimeout.value)
    hotkeyGlobalTimeout.value = setTimeout(() => {
      clearGlobalCapture()
    }, timeoutMs + 2000)
  } catch {
    /* sin daemon/launcher: sigue el grabador local */
  }
}

function newHotkeySession(): string {
  try {
    if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  } catch {
    /* fallback */
  }
  return `hk-${Date.now()}-${Math.floor(Math.random() * 1e9)}`
}

function onHotkeyRecKeydown(e: Event) {
  const ev = e as KeyboardEvent
  const recKey = hotkeyRecKey.value
  if (!recKey) return
  ev.preventDefault()
  ev.stopPropagation()
  const key = String((ev as any).key ?? '')
  const hasMods = !!(ev.ctrlKey || ev.altKey || ev.shiftKey || ev.metaKey)
  if (key === 'Escape' && !hasMods) {
    stopHotkeyRec()
    return
  }
  if (key === 'Backspace' && !hasMods) {
    updateValue(recKey, '')
    stopHotkeyRec()
    return
  }
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(key)) {
    const mods: string[] = []
    if (ev.ctrlKey) mods.push('ctrl')
    if (ev.altKey) mods.push('alt')
    if (ev.shiftKey) mods.push('shift')
    if (ev.metaKey) mods.push('meta')
    hotkeyLive.value = mods.join('+') + (mods.length ? '+…' : '')
    return
  }
  const combo = hotkeyFromEvent(ev)
  if (!combo) return
  hotkeyLive.value = combo
  updateValue(recKey, combo)
  stopHotkeyRec()
}

function toggleHotkeyRec(key: string) {
  if (hotkeyRecKey.value === key) {
    stopHotkeyRec()
    return
  }
  if (hotkeyRecKey.value) stopHotkeyRec()
  hotkeyRecKey.value = key
  hotkeyLive.value = String(props.modelValue?.[key] ?? '')
  window.addEventListener('keydown', onHotkeyRecKeydown, true)
  window.addEventListener('blur', stopHotkeyRec)
  // En paralelo se pide la captura global (launcher por WS): la primera que
  // complete gana; si no hay launcher, el grabador local sigue como siempre.
  void startGlobalCapture(key, newHotkeySession(), 20000)
}

onUnmounted(() => {
  if (hotkeyRecKey.value) stopHotkeyRec()
})

const updateValue = (key: string, value: any) => {
  // If updating pageId, also update pageName for display
  if (key === 'pageId' && props.availablePages) {
    const page = props.availablePages.find(p => p.id === value)
    if (page) {
      emit('update:modelValue', {
        ...props.modelValue,
        [key]: value,
        pageName: page.name
      })
      return
    }
  }

  emit('update:modelValue', {
    ...props.modelValue,
    [key]: value
  })
}

/** Puerto de la API cacheado (descubierto vía /config, no hardcodeado). */
let cachedApiPort: number | null = null
let cachedApiPortAt = 0
const API_PORT_CACHE_MS = 5 * 60 * 1000

/**
 * Base de la API igual que `apiRequest` (useStreamDeck): túnel → mismo
 * origen bajo el prefijo; local → puerto descubierto en /config (fallback
 * 3001). SchemaForm no puede reutilizar la instancia del composable
 * (crearía estado propio sin config), así que replica su `getApiBase`.
 */
const resolveApiBase = async (): Promise<string> => {
  const tunnelToken = getTunnelToken()
  if (tunnelToken) return tunnelApiBase(tunnelToken)
  const now = Date.now()
  if (cachedApiPort === null || now - cachedApiPortAt > API_PORT_CACHE_MS) {
    try {
      const protocol = window.location.protocol
      const hostname = window.location.hostname
      const configUrl =
        typeof window !== 'undefined' && window.location.port !== '3001'
          ? `${protocol}//${hostname}:3001/config`
          : '/config'
      const res = await fetch(configUrl, { signal: AbortSignal.timeout(5000) })
      if (res.ok) {
        const cfg = await res.json().catch(() => null)
        if (cfg && Number.isFinite(Number(cfg.apiPort))) {
          cachedApiPort = Number(cfg.apiPort)
          cachedApiPortAt = now
        }
      }
    } catch {
      /* sin /config: fallback al puerto canónico */
    }
  }
  const port = cachedApiPort ?? 3001
  return `${window.location.protocol}//${window.location.hostname}:${port}/api/v1`
}

const openFileDialog = async (propKey: string) => {
  try {
    const apiBase = await resolveApiBase()

    // Llamar al endpoint que abre el diálogo nativo (solo sesión local)
    const response = await fetch(`${apiBase}/files/select`)

    if (response.ok) {
      const result = await response.json()

      if (result.success && result.path) {
        // Actualizar el campo con la ruta completa
        updateValue(propKey, result.path)

        alert(es.value
          ? `Archivo seleccionado exitosamente:\n\n${result.filename}\n\nRuta: ${result.path}`
          : `File selected successfully:\n\n${result.filename}\n\nPath: ${result.path}`)
      }
      // Si el usuario canceló, no se muestra ningún mensaje de error
      return
    }
    if (response.status === 501) {
      alert(es.value
        ? 'El diálogo de archivos solo está disponible en este PC (sesión local). Escribe la ruta manualmente o elige un programa de la lista.'
        : 'The file dialog is only available on this PC (local session). Type the path manually or pick a program from the list.')
      return
    }
    console.error('❌ Error en selección de archivos:', response.status)
    alert(es.value
      ? 'Error al abrir el diálogo de selección de archivos. Verifica que el daemon esté ejecutándose.'
      : 'Could not open the file picker. Make sure the daemon is running.')
  } catch (error) {
    console.error('❌ Error de conexión:', error)
    alert(es.value
      ? `Error de conexión: ${error instanceof Error ? error.message : 'Error desconocido'}. Verifica que el daemon esté ejecutándose.`
      : `Connection error: ${error instanceof Error ? error.message : 'Unknown error'}. Make sure the daemon is running.`)
  }
}
</script>

<style scoped>
.bd-range {
  flex: 1;
  min-width: 0;
  accent-color: var(--bd-ac, #e0a84a);
  padding: 0;
}
.bd-range-num {
  flex: none;
  width: 84px;
}
.bd-color {
  flex: none;
  width: 56px;
  height: 40px;
  padding: 3px;
  cursor: pointer;
}
/* Chips de opciones (acción, modo HVAC…) */
.bd-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.bd-chip {
  padding: 7px 12px;
  border: 1px solid var(--bd-ln, #303237);
  border-radius: 999px;
  color: inherit;
  background: var(--bd-sf, #1a1c1f);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.bd-chip[aria-pressed='true'] {
  color: var(--bd-sf, #1a1c1f);
  border-color: var(--bd-ac, #e0a84a);
  background: var(--bd-ac, #e0a84a);
}
.bd-chip:focus-visible {
  outline: 2px solid var(--bd-ac, #e0a84a);
  outline-offset: 2px;
}
/* Tarjeta de parámetro visual con interruptor opcional */
.bd-vcard {
  border: 1px solid var(--bd-ln, #303237);
  border-radius: 12px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  background: var(--bd-sf, #1a1c1f);
}
.bd-vcard-h {
  display: flex;
  align-items: center;
  gap: 10px;
}
.bd-vcard-h strong { font-weight: 600; }
.bd-vcard-v {
  margin-left: auto;
  color: var(--bd-mu, #9b9da1);
  font-variant-numeric: tabular-nums;
  font-size: 12px;
}
.bd-toggle {
  appearance: none;
  width: 34px;
  height: 20px;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 99px;
  background: var(--bd-ln, #303237);
  position: relative;
  cursor: pointer;
  transition: background .15s;
  flex: none;
}
.bd-toggle > span {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--bd-sf, #1a1c1f);
  border: 1px solid var(--bd-ln, #303237);
  transition: transform .15s;
}
.bd-toggle[aria-checked='true'] { background: var(--bd-ac, #e0a84a); }
.bd-toggle[aria-checked='true'] > span { transform: translateX(14px); }
.bd-toggle:focus-visible { outline: 2px solid var(--bd-ac, #e0a84a); outline-offset: 2px; }
.bd-vcard.is-off .bd-vcard-b { opacity: .4; pointer-events: none; }
/* Slider con relleno */
.bd-fill {
  position: relative;
  height: 44px;
  border-radius: 12px;
  background: var(--bd-fl, #24272c);
  border: 1px solid var(--bd-ln, #303237);
  overflow: hidden;
  --p: 50%;
}
.bd-fill-f {
  position: absolute;
  inset: 0 auto 0 0;
  width: var(--p);
  background: var(--bd-ac, #e0a84a);
  opacity: .9;
}
.bd-fill input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  opacity: 0;
  cursor: ew-resize;
}
/* Pista de gradiente con pomo (temperatura de color, tono) */
.bd-track {
  position: relative;
  height: 34px;
  border-radius: 99px;
  --p: 50%;
  --c: #fff;
}
.bd-track i {
  position: absolute;
  top: 50%;
  /* El centro del pomo viaja entre los bordes (13px = mitad de los 26px
     totales con border-box). */
  left: calc(13px + var(--q, 0.5) * (100% - 26px));
  width: 26px;
  height: 26px;
  margin: -13px 0 0 -13px;
  border-radius: 50%;
  border: 3px solid #fff;
  box-shadow: 0 1px 4px rgba(0, 0, 0, .4);
  background: var(--c, #fff);
  pointer-events: none;
}
.bd-track input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  opacity: 0;
  cursor: ew-resize;
}
.bd-track:focus-within { outline: 2px solid var(--bd-ac, #e0a84a); outline-offset: 2px; }
.bd-vcard-b { display: flex; flex-direction: column; gap: 8px; }
.bd-hint-ends {
  display: flex;
  justify-content: space-between;
  color: var(--bd-mu, #9b9da1);
  font-size: 12px;
}
/* Muestras de color */
.bd-swatches { display: flex; gap: 8px; flex-wrap: wrap; }
.bd-sw {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  padding: 0;
  border: 2px solid var(--bd-sf, #1a1c1f);
  box-shadow: 0 0 0 1px var(--bd-ln, #303237);
  cursor: pointer;
}
.bd-sw[aria-pressed='true'] { box-shadow: 0 0 0 2px var(--bd-ac, #e0a84a); }
.bd-sw:focus-visible { outline: 2px solid var(--bd-ac, #e0a84a); outline-offset: 2px; }
/* Stepper − valor + */
.bd-stepper { display: flex; align-items: center; justify-content: center; gap: 12px; }
.bd-stepper strong { min-width: 64px; text-align: center; font-variant-numeric: tabular-nums; }
.bd-step {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  border: 1px solid var(--bd-ln, #303237);
  background: transparent;
  color: inherit;
  display: grid;
  place-items: center;
  font-size: 20px;
  cursor: pointer;
}
.bd-step:hover:not(:disabled) { border-color: var(--bd-ac, #e0a84a); }
.bd-step:focus-visible { outline: 2px solid var(--bd-ac, #e0a84a); outline-offset: 2px; }
.bd-step:disabled { cursor: not-allowed; opacity: .4; }
/* Dial de termostato */
.bd-dial { display: flex; flex-direction: column; align-items: center; gap: 4px; }
.bd-dial svg { touch-action: none; cursor: pointer; width: 100%; max-width: 260px; height: auto; }
.bd-dial svg:focus-visible { outline: 2px solid var(--bd-ac, #e0a84a); outline-offset: 2px; border-radius: 8px; }
.bd-dial-t { font-variant-numeric: tabular-nums; }
/* Vista previa del payload */
.bd-preview {
  margin: 0;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--bd-sf, #1a1c1f);
  border: 1px solid var(--bd-ln, #303237);
  font-size: 12px;
  white-space: pre-wrap;
  word-break: break-all;
}
/* Grabadora de atajos */
.bd-hotkey-rec.is-rec {
  border-color: var(--bd-danger, #e05a5a);
  color: var(--bd-danger, #e05a5a);
}
.bd-rec-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--bd-danger, #e05a5a);
  display: inline-block;
  margin-right: 6px;
  animation: bd-blink 1s infinite;
}
.bd-inp.is-rec {
  border-color: var(--bd-danger, #e05a5a);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--bd-danger, #e05a5a) 30%, transparent);
}
@keyframes bd-blink {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.25; }
}
</style>
