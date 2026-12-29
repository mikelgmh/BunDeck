<template>
  <section class="smart-home" :aria-label="label || copy.rootLabel" data-cy="widget-smart-home">
    <NeedsConfig
      v-if="!isConfigured"
      :action-type="props.action.type"
      :position="props.position"
    />

    <div class="sh-body">
    <header class="control-heading">
      <span class="icon-badge">
        <component :is="headingIcon" :size="19" aria-hidden="true" />
      </span>
      <div class="head-text">
        <strong>{{ label || heading }}</strong>
        <Marquee :text="subtitle" />
      </div>
      <button
        v-if="canReadHa"
        class="refresh only-m-plus"
        type="button"
        :aria-label="copy.refreshState"
        :disabled="readonly || busy"
        @click="readHomeAssistant"
      >
        <RefreshCw :size="16" aria-hidden="true" />
      </button>
    </header>

    <!-- Lectura principal (sensores y entidades HA con estado): héroe en XS. -->
    <div v-if="showHeroReading" class="reading" aria-live="polite">
      <span>{{ heroLabel }}</span>
      <strong class="bd-data-swap" :key="displayedState ?? ''">{{ displayedState || '—' }}</strong>
    </div>

    <!-- Hue: lista de luces descubiertas (varios datos → carrusel en pequeño). -->
    <template v-if="isHueList">
      <p v-if="listBusy && !lights.length" class="feedback" role="status">{{ copy.sending }}</p>
      <AutoCarousel
        v-else-if="lights.length"
        :count="lights.length"
        :interval-ms="carouselMs"
        :show-dots="true"
        :dots-label="copy.lightsListLabel"
        class="lights-carousel"
      >
        <template #default="{ index }">
          <div class="light-hero" :aria-label="lightLabel(lights[index])">
            <Lightbulb :size="20" aria-hidden="true" :class="{ 'is-on': lights[index]?.on }" />
            <Marquee :text="lights[index]?.name || copy.unnamedLight(lights[index]?.id)" />
            <small>{{ lightStateLabel(lights[index]) }}</small>
          </div>
        </template>
      </AutoCarousel>
      <p v-else-if="!listBusy" class="supporting-copy only-m-plus">{{ copy.noLights }}</p>
      <p v-else-if="!listBusy" class="empty-xs">{{ copy.noLightsShort }}</p>
    </template>

    <template v-else-if="isHa && isSensor">
      <button class="action-button only-m-plus" type="button" :disabled="busy || !entityId" @click="readHomeAssistant">
        <Activity :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.readSensor }}</span>
      </button>
    </template>

    <template v-else-if="isHa && isClimate">
      <div class="climate-grid">
        <label class="field only-m-plus">
          <span>{{ copy.hvacMode }}</span>
          <select v-model="climateMode" :disabled="readonly || busy" :aria-label="copy.hvacMode">
            <option value="">{{ copy.keepCurrentMode }}</option>
            <option v-for="mode in hvacModes" :key="mode" :value="mode">{{ modeLabel(mode) }}</option>
          </select>
        </label>
        <label class="field only-m-plus">
          <span>{{ copy.targetTemperature }}</span>
          <input v-model="climateTemperature" type="number" min="5" max="35" step="0.5" :disabled="readonly || busy" :aria-label="copy.targetTemperature" />
        </label>
      </div>
      <button class="action-button" type="button" :disabled="readonly || busy || (!climateMode && !climateTemperature)" @click="applyClimate">
        <Thermometer :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.applyClimate }}</span>
      </button>
    </template>

    <template v-else-if="isHa && isCover">
      <div class="button-row" role="group" :aria-label="copy.coverControls">
        <button type="button" :disabled="readonly || busy" @click="runHaAction('open')"><ArrowUp :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.open }}</span></button>
        <button type="button" :disabled="readonly || busy" @click="runHaAction('stop')"><Square :size="14" aria-hidden="true" /> <span class="lbl">{{ copy.stop }}</span></button>
        <button type="button" :disabled="readonly || busy" @click="runHaAction('close')"><ArrowDown :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.close }}</span></button>
      </div>
      <label class="field only-m-plus">
        <span>{{ copy.targetPosition }} <output>{{ coverPosition }}%</output></span>
        <input v-model.number="coverPosition" type="range" min="0" max="100" step="1" :disabled="readonly || busy" :aria-label="copy.targetPosition" @change="setCoverPosition" />
      </label>
    </template>

    <template v-else-if="isHa && isLight">
      <div class="button-row" role="group" :aria-label="copy.lightControls">
        <button type="button" :disabled="readonly || busy" @click="runHaAction('on')"><Power :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.on }}</span></button>
        <button type="button" :disabled="readonly || busy" @click="runHaAction('off')"><PowerOff :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.off }}</span></button>
      </div>
      <label class="field only-m-plus">
        <span>{{ copy.brightnessTarget }} <output>{{ haBrightness }} / 255</output></span>
        <input v-model.number="haBrightness" type="range" min="0" max="255" step="1" :disabled="readonly || busy" :aria-label="copy.targetLightBrightness" @change="setHaBrightness" />
      </label>
      <label class="field only-m-plus color-field">
        <span>{{ copy.targetColor }}</span>
        <input v-model="haColor" type="color" :disabled="readonly || busy" :aria-label="copy.targetLightColor" @change="markHaColor" />
      </label>
      <label class="field only-m-plus">
        <span>{{ copy.targetColorTemp }} <output>{{ haColorTemp }} K</output></span>
        <input v-model.number="haColorTemp" type="range" min="1000" max="10000" step="100" :disabled="readonly || busy" :aria-label="copy.targetColorTemp" @change="markHaColorTemp" />
      </label>
      <button class="action-button only-m-plus" type="button" :disabled="readonly || busy || !haLightTouched" @click="setHaLight">
        <Palette :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.applyLight }}</span>
      </button>
    </template>

    <template v-else-if="isHa && (entityDomain === 'button' || entityDomain === 'input_button')">
      <p class="supporting-copy only-m-plus">{{ copy.pressHaButtonHint }}</p>
      <button class="action-button" type="button" :disabled="readonly || busy || !entityId" @click="runHaAction('press')">
        <Pointer :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.press }}</span>
      </button>
    </template>

    <template v-else-if="isHa && entityDomain === 'lock'">
      <div class="button-row" role="group" :aria-label="copy.lockControls">
        <button type="button" :disabled="readonly || busy" @click="runHaAction('lock')"><Lock :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.lock }}</span></button>
        <button type="button" :disabled="readonly || busy" @click="runHaAction('unlock')"><LockOpen :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.unlock }}</span></button>
        <button type="button" :disabled="readonly || busy" @click="runHaAction('open-lock')"><DoorOpen :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.openLock }}</span></button>
      </div>
    </template>

    <template v-else-if="isHa && entityDomain === 'media_player'">
      <div class="button-row" role="group" :aria-label="copy.mediaControls">
        <button type="button" :disabled="readonly || busy" @click="runHaAction('media-play')"><Play :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.play }}</span></button>
        <button type="button" :disabled="readonly || busy" @click="runHaAction('media-pause')"><Pause :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.pause }}</span></button>
        <button type="button" :disabled="readonly || busy" @click="runHaAction('media-stop')"><Square :size="14" aria-hidden="true" /> <span class="lbl">{{ copy.stopMedia }}</span></button>
        <button type="button" :disabled="readonly || busy" @click="runHaAction('media-prev')"><SkipBack :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.previous }}</span></button>
        <button type="button" :disabled="readonly || busy" @click="runHaAction('media-next')"><SkipForward :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.next }}</span></button>
      </div>
      <label class="field only-m-plus">
        <span>{{ copy.volumeTarget }} <output>{{ haVolume }}%</output></span>
        <input v-model.number="haVolume" type="range" min="0" max="100" step="1" :disabled="readonly || busy" :aria-label="copy.volumeTarget" @change="setMediaVolume" />
      </label>
    </template>

    <template v-else-if="isHa && entityDomain === 'vacuum'">
      <div class="button-row" role="group" :aria-label="copy.vacuumControls">
        <button type="button" :disabled="readonly || busy" @click="runHaAction('vacuum-start')"><Play :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.vacuumStart }}</span></button>
        <button type="button" :disabled="readonly || busy" @click="runHaAction('vacuum-pause')"><Pause :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.vacuumPause }}</span></button>
        <button type="button" :disabled="readonly || busy" @click="runHaAction('vacuum-home')"><House :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.vacuumHome }}</span></button>
      </div>
      <button class="action-button only-m-plus" type="button" :disabled="readonly || busy" @click="runHaAction('vacuum-locate')">
        <MapPin :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.vacuumLocate }}</span>
      </button>
    </template>

    <template v-else-if="isHa && (entityDomain === 'scene' || entityDomain === 'script')">
      <p class="supporting-copy only-m-plus">{{ copy.activateHaSceneHint }}</p>
      <button class="action-button" type="button" :disabled="readonly || busy || !entityId" @click="runHaAction('activate')">
        <Sparkles :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.activateScene }}</span>
      </button>
    </template>

    <template v-else-if="isHa && entityDomain === 'automation'">
      <p class="supporting-copy only-m-plus">{{ copy.triggerHaAutomationHint }}</p>
      <button class="action-button" type="button" :disabled="readonly || busy || !entityId" @click="runHaAction('trigger')">
        <Zap :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.triggerAutomation }}</span>
      </button>
    </template>

    <template v-else-if="isHa">
      <template v-if="supportsGenericToggle">
        <div class="button-row" role="group" :aria-label="copy.entityControls">
          <button type="button" :disabled="readonly || busy" @click="runHaAction('on')"><Power :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.on }}</span></button>
          <button type="button" :disabled="readonly || busy" @click="runHaAction('off')"><PowerOff :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.off }}</span></button>
          <button type="button" :disabled="readonly || busy" @click="runHaAction('toggle')"><RefreshCw :size="15" aria-hidden="true" /> <span class="lbl">{{ copy.toggle }}</span></button>
        </div>
      </template>
      <template v-else>
        <p class="supporting-copy only-m-plus">{{ copy.configureInEditor }}</p>
        <button class="action-button" type="button" :disabled="readonly || busy || !entityId" @click="readHomeAssistant">
          <Activity :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.readState }}</span>
        </button>
      </template>
    </template>

    <!-- Tuya: encendido + brillo/color/blanco con controles propios. -->
    <template v-else-if="isTuya">
      <div class="button-row" role="group" :aria-label="copy.lightControls">
        <button type="button" :disabled="readonly || busy" @click="runTuya('on')"><Power :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.on }}</span></button>
        <button type="button" :disabled="readonly || busy" @click="runTuya('off')"><PowerOff :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.off }}</span></button>
        <button class="only-m-plus" type="button" :disabled="readonly || busy" @click="runTuya('toggle')"><RefreshCw :size="15" aria-hidden="true" /> <span class="lbl">{{ copy.toggle }}</span></button>
      </div>
      <label class="field only-m-plus">
        <span>{{ copy.brightnessTarget }} <output>{{ tuyaBrightness }}%</output></span>
        <input v-model.number="tuyaBrightness" type="range" min="0" max="100" step="1" :disabled="readonly || busy" :aria-label="copy.targetLightBrightness" @change="setTuyaBrightness" />
      </label>
      <label class="field only-m-plus color-field">
        <span>{{ copy.targetColor }}</span>
        <input v-model="tuyaColorHex" type="color" :disabled="readonly || busy" :aria-label="copy.targetLightColor" />
      </label>
      <button class="action-button only-m-plus" type="button" :disabled="readonly || busy" @click="setTuyaColor"><Palette :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.applyColor }}</span></button>
      <label class="field only-m-plus">
        <span>{{ copy.whiteTemperature }} <output>{{ tuyaTemperature }}</output></span>
        <input v-model.number="tuyaTemperature" type="range" min="0" max="1000" step="1" :disabled="readonly || busy" :aria-label="copy.whiteTemperature" @change="setTuyaTemperature" />
      </label>
      <button class="action-button only-m-plus" type="button" :disabled="readonly || busy" @click="setTuyaWhite"><Sun :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.applyWhite }}</span></button>
    </template>

    <!-- WLED / Nanoleaf / Shelly: on-off + brightness slider + color card + effect selector. -->
    <template v-else-if="isWled || isNanoleaf || isShelly">
      <div class="button-row" role="group" :aria-label="copy.lightControls">
        <button type="button" :disabled="readonly || busy" @click="lanPower('on')"><Power :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.on }}</span></button>
        <button type="button" :disabled="readonly || busy" @click="lanPower('off')"><PowerOff :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.off }}</span></button>
        <button v-if="isWled" class="only-m-plus" type="button" :disabled="readonly || busy" @click="lanPower('toggle')"><RefreshCw :size="15" aria-hidden="true" /> <span class="lbl">{{ copy.toggle }}</span></button>
      </div>
      <label v-if="lanHasBrightness" class="field only-m-plus">
        <span>{{ copy.brightnessTarget }} <output>{{ lanBrightness }}%</output></span>
        <input v-model.number="lanBrightness" type="range" min="1" max="100" step="1" :disabled="readonly || busy" :aria-label="copy.targetLightBrightness" @change="lanApplyBrightness" />
      </label>
      <label v-if="isWled" class="field only-m-plus color-field">
        <span>{{ copy.targetColor }}</span>
        <input v-model="lanColorHex" type="color" :disabled="readonly || busy" :aria-label="copy.targetLightColor" />
      </label>
      <button v-if="isWled" class="action-button only-m-plus" type="button" :disabled="readonly || busy" @click="lanApplyColor"><Palette :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.applyColor }}</span></button>
      <label v-if="isNanoPanel" class="field only-m-plus">
        <span>{{ copy.whiteTemperature }} <output>{{ lanColorTemp }} K</output></span>
        <input v-model.number="lanColorTemp" type="range" min="1200" max="6500" step="50" :disabled="readonly || busy" :aria-label="copy.whiteTemperature" @change="lanApplyColorTemp" />
      </label>
      <label v-if="isWled" class="field only-m-plus">
        <span>{{ copy.effectId }}</span>
        <input v-model.number="lanEffectId" type="number" min="0" max="255" step="1" :disabled="readonly || busy" :aria-label="copy.effectId" />
      </label>
      <button v-if="isWled" class="action-button only-m-plus" type="button" :disabled="readonly || busy || lanEffectId === ''" @click="lanApplyEffect"><Sparkles :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.applyEffect }}</span></button>
      <label v-if="isWled" class="field only-m-plus">
        <span>{{ copy.presetId }}</span>
        <input v-model.number="lanPresetId" type="number" min="1" max="250" step="1" :disabled="readonly || busy" :aria-label="copy.presetId" />
      </label>
      <button v-if="isWled" class="action-button only-m-plus" type="button" :disabled="readonly || busy || lanPresetId === ''" @click="lanApplyPreset"><Bookmark :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.applyPreset }}</span></button>
      <label v-if="isNanoPanel" class="field only-m-plus">
        <span>{{ copy.sceneName }}</span>
        <input v-model="lanScene" type="text" :disabled="readonly || busy" :aria-label="copy.sceneName" placeholder="Fireworks" />
      </label>
      <button v-if="isNanoPanel" class="action-button only-m-plus" type="button" :disabled="readonly || busy || !lanScene.trim()" @click="lanApplyScene"><Sparkles :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.activateScene }}</span></button>
      <button v-if="isShellyRelay" class="action-button only-m-plus" type="button" :disabled="readonly || busy" @click="lanMeterPower"><Activity :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.meterPower }}</span></button>
      <p v-if="lanInfo" class="supporting-copy only-m-plus">{{ lanInfo }}</p>
    </template>

    <!-- Fachada lights: controles según capacidades (params.capabilities si vienen; si no, todos). -->
    <template v-else-if="isLights">
      <div class="button-row" role="group" :aria-label="copy.lightControls">
        <button type="button" :disabled="readonly || busy" @click="runLights('on')"><Power :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.on }}</span></button>
        <button type="button" :disabled="readonly || busy" @click="runLights('off')"><PowerOff :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.off }}</span></button>
        <button class="only-m-plus" type="button" :disabled="readonly || busy" @click="runLights('toggle')"><RefreshCw :size="15" aria-hidden="true" /> <span class="lbl">{{ copy.toggle }}</span></button>
      </div>
      <template v-if="actionId !== 'list'">
        <label v-if="lightsCaps.brightness !== false" class="field only-m-plus">
          <span>{{ copy.brightnessTarget }} <output>{{ lightsBrightness }}%</output></span>
          <input v-model.number="lightsBrightness" type="range" min="0" max="100" step="1" :disabled="readonly || busy" :aria-label="copy.targetLightBrightness" @change="setLightsBrightness" />
        </label>
        <label v-if="lightsCaps.color !== false" class="field only-m-plus color-field">
          <span>{{ copy.targetColor }}</span>
          <input v-model="lightsColorHex" type="color" :disabled="readonly || busy" :aria-label="copy.targetLightColor" />
        </label>
        <button v-if="lightsCaps.color !== false" class="action-button only-m-plus" type="button" :disabled="readonly || busy" @click="setLightsColor"><Palette :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.applyColor }}</span></button>
        <label v-if="lightsCaps.white !== false" class="field only-m-plus">
          <span>{{ copy.whiteTemperature }} <output>{{ lightsKelvin }} K</output></span>
          <input v-model.number="lightsKelvin" type="range" min="2000" max="9000" step="50" :disabled="readonly || busy" :aria-label="copy.whiteTemperature" @change="setLightsWhite" />
        </label>
        <label class="field only-m-plus">
          <span>{{ copy.effectName }}</span>
          <input v-model="lightsEffect" type="text" :disabled="readonly || busy" :aria-label="copy.effectName" placeholder="relax" />
        </label>
        <button class="action-button only-m-plus" type="button" :disabled="readonly || busy || !lightsEffect.trim()" @click="setLightsEffect"><Sparkles :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.applyEffect }}</span></button>
      </template>
      <p v-else class="supporting-copy only-m-plus">{{ copy.lightsListHint }}</p>
    </template>

    <!-- Tapo: on/off + brillo/color/blanco con las acciones reales de tapo.device. -->
    <template v-else-if="isTapo">
      <div class="button-row" role="group" :aria-label="copy.lightControls">
        <button type="button" :disabled="readonly || busy" @click="runTapo('on')"><Power :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.on }}</span></button>
        <button type="button" :disabled="readonly || busy" @click="runTapo('off')"><PowerOff :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.off }}</span></button>
        <button class="only-m-plus" type="button" :disabled="readonly || busy" @click="runTapo('toggle')"><RefreshCw :size="15" aria-hidden="true" /> <span class="lbl">{{ copy.toggle }}</span></button>
      </div>
      <label class="field only-m-plus">
        <span>{{ copy.brightnessTarget }} <output>{{ tapoBrightness }}%</output></span>
        <input v-model.number="tapoBrightness" type="range" min="0" max="100" step="1" :disabled="readonly || busy" :aria-label="copy.targetLightBrightness" @change="setTapoBrightness" />
      </label>
      <label class="field only-m-plus color-field">
        <span>{{ copy.targetColor }}</span>
        <input v-model="tapoColorHex" type="color" :disabled="readonly || busy" :aria-label="copy.targetLightColor" />
      </label>
      <button class="action-button only-m-plus" type="button" :disabled="readonly || busy" @click="setTapoColor"><Palette :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.applyColor }}</span></button>
      <label class="field only-m-plus">
        <span>{{ copy.whiteTemperature }} <output>{{ tapoTemperature }}</output></span>
        <input v-model.number="tapoTemperature" type="range" min="0" max="1000" step="1" :disabled="readonly || busy" :aria-label="copy.whiteTemperature" @change="setTapoTemperature" />
      </label>
      <button class="action-button only-m-plus" type="button" :disabled="readonly || busy" @click="setTapoWhite"><Sun :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.applyWhite }}</span></button>
    </template>

    <!-- Fuego-ciego (Hue/Govee): sin estado en vivo, 1-2 botones en pequeño. -->
    <template v-else-if="isLightToggle">
      <div class="button-row" role="group" :aria-label="copy.lightControls">
        <button type="button" :disabled="readonly || busy" @click="sendLightState('on')"><Power :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.on }}</span></button>
        <button type="button" :disabled="readonly || busy" @click="sendLightState('off')"><PowerOff :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.off }}</span></button>
        <button v-if="isHue" class="only-m-plus" type="button" :disabled="readonly || busy" @click="sendLightState('toggle')"><RefreshCw :size="15" aria-hidden="true" /> <span class="lbl">{{ copy.toggle }}</span></button>
      </div>
      <p class="supporting-copy only-m-plus">{{ copy.noLiveDeviceState }}</p>
    </template>

    <template v-else-if="isBrightness">
      <label class="field only-m-plus">
        <span>{{ copy.brightnessTarget }} <output>{{ brightness }}{{ isHue ? ' / 254' : '%' }}</output></span>
        <input v-model.number="brightness" type="range" min="0" :max="isHue ? 254 : 100" step="1" :disabled="readonly || busy" :aria-label="copy.targetLightBrightness" @change="setBrightness" />
      </label>
      <button class="action-button" type="button" :disabled="readonly || busy" @click="setBrightness">
        <Sun :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.applyBrightness }}</span>
      </button>
      <p class="supporting-copy only-m-plus">{{ copy.noLiveBrightness }}</p>
    </template>

    <template v-else-if="isColor">
      <template v-if="isHue">
        <label class="field only-m-plus color-field">
          <span>{{ copy.targetColor }}</span>
          <input v-model="hueColorHex" type="color" :disabled="readonly || busy" :aria-label="copy.targetLightColor" />
        </label>
        <button class="action-button" type="button" :disabled="readonly || busy" @click="setHueColor"><Palette :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.applyColor }}</span></button>
        <label class="field only-m-plus">
          <span>{{ copy.whiteTemperature }} <output>{{ hueKelvin }} K</output></span>
          <input v-model.number="hueKelvin" type="range" min="2000" max="6500" step="50" :disabled="readonly || busy" :aria-label="copy.whiteTemperature" />
        </label>
        <button class="action-button only-m-plus" type="button" :disabled="readonly || busy" @click="setHueWhite"><Sun :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.applyWhite }}</span></button>
      </template>
      <template v-else>
        <label class="field only-m-plus color-field">
          <span>{{ copy.targetColor }}</span>
          <input v-model="goveeColor" type="color" :disabled="readonly || busy" :aria-label="copy.targetLightColor" />
        </label>
        <button class="action-button" type="button" :disabled="readonly || busy" @click="setGoveeColor"><Palette :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.applyColor }}</span></button>
      </template>
      <p class="supporting-copy only-m-plus">{{ copy.noLiveColor }}</p>
    </template>

    <template v-else-if="isScene">
      <p v-if="sceneName" class="scene-name"><Marquee :text="sceneName" /></p>
      <p v-else class="supporting-copy only-m-plus">{{ copy.noScene }}</p>
      <button class="action-button" type="button" :disabled="readonly || busy || !sceneName" @click="activateScene">
        <Sparkles :size="16" aria-hidden="true" /> <span class="lbl">{{ copy.activateScene }}</span>
      </button>
    </template>

    <p v-if="busy" class="feedback" role="status" aria-live="polite">{{ copy.sending }}</p>
    <p v-else-if="message" class="feedback only-m-plus" role="status" aria-live="polite">{{ message }}</p>
    <p v-if="error" class="feedback error" role="alert" :title="error">
      <TriangleAlert :size="14" aria-hidden="true" class="err-icon" />
      <span class="err-text">{{ error }}</span>
      <span class="err-short">{{ copy.commandFailed }}</span>
    </p>
    <p v-if="readonly" class="readonly-note only-m-plus">{{ copy.readOnly }}</p>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  Activity, ArrowDown, ArrowUp, Bookmark, DoorOpen, House, Lightbulb, Lock, LockOpen,
  MapPin, Palette, Play, Pointer, Power, PowerOff, Pause,
  RefreshCw, SkipBack, SkipForward, Sparkles, Square, Sun, Thermometer, TriangleAlert, Zap,
} from 'lucide-vue-next'
import { useI18nStore } from '../../../composables/useI18n'
import { executeWidgetAction } from '../../../composables/useWidgetAction'
import { resolveCarouselMs } from '../../../composables/useAutoCarousel'
import Marquee from './shared/Marquee.vue'
import NeedsConfig from './shared/NeedsConfig.vue'
import AutoCarousel from './shared/AutoCarousel.vue'

interface Props {
  action: { type: string; parameters: Record<string, any> }
  apiBase: string
  label?: string
  readonly?: boolean
  /** Posición de la tecla (la reenvía ControlSurface; la usa NeedsConfig). */
  position?: number | null
}

const props = withDefaults(defineProps<Props>(), { label: '', readonly: false, position: null })
const { currentLocale } = useI18nStore()
const copy = computed(() => currentLocale.value?.toLowerCase().startsWith('es') ? {
  rootLabel: 'Control de hogar inteligente',
  sensor: 'Sensor',
  climate: 'Climatización',
  cover: 'Persiana',
  light: 'Luz',
  hue: 'Philips Hue',
  govee: 'Luz Govee',
  tuya: 'Luz Tuya',
  tapo: 'Tapo',
  lightsFacade: 'Luces',
  effectName: 'Efecto',
  lightsListHint: 'Usa «Listar luces» en el editor para ver el registro completo.',
  wled: 'Tira WLED',
  nanoleaf: 'Nanoleaf',
  shelly: 'Shelly',
  smartHome: 'Hogar inteligente',
  lightsList: 'Luces Hue',
  lightsListLabel: 'Luces del puente Hue',
  haEntity: 'Entidad de Home Assistant',
  hueSubtitle: 'Control del puente Hue',
  goveeSubtitle: 'Control de Govee en la nube',
  tuyaSubtitle: 'Control de Tuya en la nube',
  tapoSubtitle: 'Control de Tapo en LAN',
  wledSubtitle: 'Control de WLED',
  nanoleafSubtitle: 'Luz en LAN',
  shellySubtitle: 'Relé en LAN',
  deviceSubtitle: 'Control del dispositivo',
  refreshState: 'Actualizar estado de Home Assistant',
  refreshLights: 'Actualizar lista de luces',
  latestReading: 'Última lectura',
  latestHaState: 'Último estado de Home Assistant',
  readSensor: 'Leer sensor',
  hvacMode: 'Modo de climatización',
  keepCurrentMode: 'Mantener el modo actual',
  targetTemperature: 'Temperatura objetivo (°C)',
  applyClimate: 'Aplicar ajustes de clima',
  applyBrightness: 'Aplicar brillo',
  whiteTemperature: 'Temperatura de blanco',
  applyWhite: 'Aplicar blanco',
  effectId: 'ID de efecto',
  applyEffect: 'Aplicar efecto',
  presetId: 'ID de preset',
  applyPreset: 'Aplicar preset',
  sceneName: 'Nombre de escena',
  meterPower: 'Medir consumo',
  coverControls: 'Controles de persiana',
  open: 'Abrir',
  stop: 'Detener',
  close: 'Cerrar',
  targetPosition: 'Posición objetivo',
  lightControls: 'Controles de luz',
  on: 'Encendido',
  off: 'Apagado',
  brightnessTarget: 'Brillo objetivo',
  targetLightBrightness: 'Brillo objetivo de la luz',
  targetColorTemp: 'Temperatura de color',
  applyLight: 'Aplicar luz (color y brillo)',
  press: 'Pulsar',
  pressHaButtonHint: 'Pulsa el botón configurado de Home Assistant.',
  lock: 'Bloquear',
  unlock: 'Desbloquear',
  openLock: 'Abrir',
  lockControls: 'Controles de cerradura',
  play: 'Reproducir',
  pause: 'Pausar',
  stopMedia: 'Detener',
  next: 'Siguiente',
  previous: 'Anterior',
  mediaControls: 'Controles multimedia',
  volumeTarget: 'Volumen objetivo',
  vacuumControls: 'Controles de aspiradora',
  vacuumStart: 'Iniciar',
  vacuumPause: 'Pausar',
  vacuumHome: 'Volver a base',
  vacuumLocate: 'Localizar',
  configureInEditor: 'Esta entidad se configura en el editor (acción y parámetros).',
  readState: 'Leer estado',
  activateHaSceneHint: 'Activa la escena configurada de Home Assistant.',
  activateScene: 'Activar escena',
  triggerHaAutomationHint: 'Dispara la automatización configurada de Home Assistant.',
  triggerAutomation: 'Disparar automatización',
  entityControls: 'Controles de entidad',
  toggle: 'Alternar',
  noLiveDeviceState: 'Se envían comandos al dispositivo configurado; aquí no se muestra su estado en tiempo real.',
  noLiveBrightness: 'Solo es un valor objetivo; esta integración no informa del brillo actual.',
  hueColorValue: 'Valor del tono de color',
  saturation: 'Saturación',
  colorSaturation: 'Saturación del color',
  applyColor: 'Aplicar color',
  targetColor: 'Color objetivo',
  targetLightColor: 'Color objetivo de la luz',
  noLiveColor: 'El color se envía como objetivo; no se consulta el color actual del dispositivo.',
  noScene: 'No hay ninguna escena configurada para esta acción.',
  noLights: 'No se encontraron luces en el puente. Revisa la conexión en los ajustes.',
  noLightsShort: 'Sin luces',
  unnamedLight: (id: unknown) => `Luz ${String(id ?? '?')}`,
  sending: 'Enviando comando…',
  readOnly: 'Control de solo lectura',
  commandAccepted: 'Comando aceptado.',
  brightnessAccepted: 'Se aceptó el comando de brillo.',
  colorAccepted: 'Se aceptó el comando de color.',
  stateRefreshed: 'Estado actualizado.',
  noStateReturned: 'No se devolvió ningún estado.',
  readFailed: 'No se pudo leer el estado de Home Assistant.',
  commandFailed: 'La acción de hogar inteligente falló.',
  modes: { off: 'Apagado', heat: 'Calor', cool: 'Frío', auto: 'Automático', fan_only: 'Solo ventilador', dry: 'Deshumidificar' },
} : {
  rootLabel: 'Smart home control',
  sensor: 'Sensor',
  climate: 'Climate',
  cover: 'Cover',
  light: 'Light',
  hue: 'Philips Hue',
  govee: 'Govee light',
  tuya: 'Tuya light',
  tapo: 'Tapo',
  lightsFacade: 'Lights',
  effectName: 'Effect',
  lightsListHint: 'Use “List lights” in the editor to see the full registry.',
  wled: 'WLED Strip',
  nanoleaf: 'Nanoleaf',
  shelly: 'Shelly',
  smartHome: 'Smart home',
  lightsList: 'Hue lights',
  lightsListLabel: 'Hue Bridge lights',
  haEntity: 'Home Assistant entity',
  hueSubtitle: 'Hue Bridge control',
  goveeSubtitle: 'Govee cloud control',
  tuyaSubtitle: 'Tuya cloud control',
  tapoSubtitle: 'Tapo control on LAN',
  wledSubtitle: 'WLED control',
  nanoleafSubtitle: 'LAN light',
  shellySubtitle: 'LAN relay',
  deviceSubtitle: 'Device control',
  refreshState: 'Refresh Home Assistant state',
  refreshLights: 'Refresh light list',
  latestReading: 'Latest reading',
  latestHaState: 'Latest Home Assistant state',
  readSensor: 'Read sensor',
  hvacMode: 'HVAC mode',
  keepCurrentMode: 'Keep current mode',
  targetTemperature: 'Target temperature (°C)',
  applyClimate: 'Apply climate settings',
  applyBrightness: 'Apply brightness',
  whiteTemperature: 'White temperature',
  applyWhite: 'Apply white',
  effectId: 'Effect id',
  applyEffect: 'Apply effect',
  presetId: 'Preset id',
  applyPreset: 'Apply preset',
  sceneName: 'Scene name',
  meterPower: 'Meter power',
  coverControls: 'Cover controls',
  open: 'Open',
  stop: 'Stop',
  close: 'Close',
  targetPosition: 'Target position',
  lightControls: 'Light controls',
  on: 'On',
  off: 'Off',
  brightnessTarget: 'Brightness target',
  targetLightBrightness: 'Target light brightness',
  targetColorTemp: 'Color temperature',
  applyLight: 'Apply light (color and brightness)',
  press: 'Press',
  pressHaButtonHint: 'Press the configured Home Assistant button.',
  lock: 'Lock',
  unlock: 'Unlock',
  openLock: 'Open',
  lockControls: 'Lock controls',
  play: 'Play',
  pause: 'Pause',
  stopMedia: 'Stop',
  next: 'Next',
  previous: 'Previous',
  mediaControls: 'Media controls',
  volumeTarget: 'Target volume',
  vacuumControls: 'Vacuum controls',
  vacuumStart: 'Start',
  vacuumPause: 'Pause',
  vacuumHome: 'Return to base',
  vacuumLocate: 'Locate',
  configureInEditor: 'This entity is configured in the editor (action and parameters).',
  readState: 'Read state',
  activateHaSceneHint: 'Activate the configured Home Assistant scene.',
  activateScene: 'Activate scene',
  triggerHaAutomationHint: 'Trigger the configured Home Assistant automation.',
  triggerAutomation: 'Trigger automation',
  entityControls: 'Entity controls',
  toggle: 'Toggle',
  noLiveDeviceState: 'Commands are sent to the configured device; live state is not available here.',
  noLiveBrightness: 'Target value only; this integration does not report current brightness.',
  hueColorValue: 'Hue color value',
  saturation: 'Saturation',
  colorSaturation: 'Color saturation',
  applyColor: 'Apply color',
  targetColor: 'Target color',
  targetLightColor: 'Target light color',
  noLiveColor: 'Color is sent as a target; current device color is not queried.',
  noScene: 'No scene is configured for this action.',
  noLights: 'No lights found on the bridge. Check the connection in settings.',
  noLightsShort: 'No lights',
  unnamedLight: (id: unknown) => `Light ${String(id ?? '?')}`,
  sending: 'Sending command…',
  readOnly: 'Read-only control',
  commandAccepted: 'Command accepted.',
  brightnessAccepted: 'Brightness command accepted.',
  colorAccepted: 'Color command accepted.',
  stateRefreshed: 'State refreshed.',
  noStateReturned: 'No state was returned.',
  readFailed: 'Could not read Home Assistant state.',
  commandFailed: 'Smart home command failed.',
  modes: { off: 'Off', heat: 'Heat', cool: 'Cool', auto: 'Auto', fan_only: 'Fan only', dry: 'Dry' },
})
const actionId = computed(() => props.action.type.split('.').at(-1) ?? '')
const pluginId = computed(() => props.action.type.split('.').slice(0, -1).join('.'))
const params = computed(() => props.action.parameters ?? {})
const isHa = computed(() => pluginId.value === 'homeassistant')
const isHue = computed(() => pluginId.value === 'hue-extra')
const isGovee = computed(() => pluginId.value === 'govee')
const isTuya = computed(() => pluginId.value === 'tuya')
const isWled = computed(() => pluginId.value === 'wled')
const isNanoleaf = computed(() => pluginId.value === 'nanoleaf')
const isShelly = computed(() => pluginId.value === 'shelly')
const isLights = computed(() => pluginId.value === 'lights')
const isTapo = computed(() => pluginId.value === 'tapo')
const lightsCaps = computed(() => {
  const c = (params.value as any)?.capabilities
  return c && typeof c === 'object' ? c : { brightness: true, color: true, white: true }
})
const isNanoPanel = computed(() => isNanoleaf.value && actionId.value === 'nanoleaf')
const isShellyRelay = computed(() => isShelly.value && actionId.value === 'shelly')
const lanHasBrightness = computed(() => isWled.value || isNanoPanel.value)
const isHueList = computed(() => isHue.value && actionId.value === 'lights-list')
const isLightToggle = computed(() => (isHue.value || isGovee.value) && actionId.value === 'toggle')
const isBrightness = computed(() => (isHue.value || isGovee.value) && actionId.value === 'brightness')
const isColor = computed(() => (isHue.value || isGovee.value) && actionId.value === 'color')
const isScene = computed(() => (isHue.value || isGovee.value) && actionId.value === 'scene')
const entityId = computed(() => String(params.value.entityId ?? ''))
const entityDomain = computed(() => entityId.value.split('.')[0]?.toLowerCase() ?? '')
const isSensor = computed(() => ['sensor', 'binary_sensor', 'device_tracker', 'person', 'zone', 'weather', 'sun'].includes(entityDomain.value) || ['sensor-value', 'get-state'].includes(actionId.value) || params.value.action === 'read')
const isClimate = computed(() => entityDomain.value === 'climate' || actionId.value === 'climate-set')
const isCover = computed(() => entityDomain.value === 'cover' || actionId.value === 'cover-control')
const isLight = computed(() => entityDomain.value === 'light' || actionId.value === 'light')

/**
 * Dominios sin encendido genérico: la botonera on/off/toggle del fallback
 * no tiene sentido para ellos (tienen rama propia o se configuran en el
 * editor con su acción específica).
 */
const HA_NO_GENERIC_TOGGLE = new Set([
  'button', 'input_button', 'lock', 'media_player', 'vacuum',
  'input_number', 'number', 'input_select', 'select',
  'input_text', 'text', 'input_datetime', 'counter', 'timer', 'alarm_control_panel'
])
const supportsGenericToggle = computed(() => !HA_NO_GENERIC_TOGGLE.has(entityDomain.value))

/**
 * Condición "sin configurar" por acción (la pinta NeedsConfig):
 * - Home Assistant: exige entityId.
 * - Hue: exige lightId (toggle/brillo/color), sceneId (escena); la lista no
 *   exige nada (usa la conexión del plugin).
 * - Govee: exige device + model (+ scene en escena).
 */
const isConfigured = computed(() => {
  if (isHa.value) return entityId.value.trim().length > 0
  if (isHue.value) {
    if (actionId.value === 'lights-list') return true
    if (actionId.value === 'scene') return sceneName.value.length > 0
    return String(params.value.lightId ?? '').trim().length > 0
  }
  if (isGovee.value) {
    const target = String(params.value.device ?? '').trim().length > 0
      && String(params.value.model ?? '').trim().length > 0
    if (actionId.value === 'scene') return target && sceneName.value.length > 0
    return target
  }
  if (isTuya.value) return String(params.value.deviceId ?? '').trim().length > 0
  if (isTapo.value) return String(params.value.deviceIp ?? params.value.deviceId ?? '').trim().length > 0
  if (isLights.value) return actionId.value === 'list' || actionId.value === 'detected' || String(params.value.light ?? '').trim().length > 0
  if (isWled.value) return String(params.value.host ?? '').trim().length > 0
  if (isNanoleaf.value || isShelly.value) return String(params.value.host ?? '').trim().length > 0
  return true
})

const canReadHa = computed(() => isHa.value && actionId.value !== 'climate-set')
const showHeroReading = computed(() => !isHueList.value && isHa.value && hasState.value)
const heroLabel = computed(() => isSensor.value ? copy.value.latestReading : copy.value.latestHaState)
const heading = computed(() => isLights.value ? copy.value.lightsFacade : isTapo.value ? copy.value.tapo : isHueList.value ? copy.value.lightsList : isSensor.value ? copy.value.sensor : isClimate.value ? copy.value.climate : isCover.value ? copy.value.cover : isLight.value ? copy.value.light : isHue.value ? copy.value.hue : isGovee.value ? copy.value.govee : isTuya.value ? copy.value.tuya : isWled.value ? copy.value.wled : isNanoleaf.value ? copy.value.nanoleaf : isShelly.value ? copy.value.shelly : copy.value.smartHome)
const subtitle = computed(() => {
  if (isHueList.value) return copy.value.hueSubtitle
  if (isHa.value) return entityId.value || copy.value.haEntity
  if (isLights.value) return String(params.value.light ?? '') || copy.value.lightsFacade
  if (isTapo.value) return String(params.value.deviceIp ?? params.value.deviceId ?? '') || copy.value.tapoSubtitle
  if (isHue.value || isGovee.value) {
    const target = isHue.value
      ? (actionId.value === 'scene' ? sceneName.value : String(params.value.lightId ?? ''))
      : (actionId.value === 'scene' ? sceneName.value : String(params.value.device ?? ''))
    const base = isHue.value ? copy.value.hueSubtitle : copy.value.goveeSubtitle
    return target ? `${base} · ${target}` : base
  }
  if (isTuya.value) {
    const target = String(params.value.deviceId ?? '')
    return target ? `${copy.value.tuyaSubtitle} · ${target}` : copy.value.tuyaSubtitle
  }
  if (isWled.value || isNanoleaf.value || isShelly.value) {
    const target = String(params.value.host ?? '')
    const base = isWled.value ? copy.value.wledSubtitle : isNanoleaf.value ? copy.value.nanoleafSubtitle : copy.value.shellySubtitle
    return target ? `${base} · ${target}` : base
  }
  return copy.value.deviceSubtitle
})
const headingIcon = computed(() => isHa.value ? (isClimate.value ? Thermometer : isLight.value ? Lightbulb : House) : Lightbulb)
const hvacModes = ['off', 'heat', 'cool', 'auto', 'fan_only', 'dry']
const busy = ref(false)
const listBusy = ref(false)
const error = ref('')
const message = ref('')
const hasState = ref(false)
const displayedState = ref('')
const lights = ref<Array<{ id: string; name?: string | null; on?: boolean | null; brightness?: number | null; reachable?: boolean | null }>>([])
const carouselMs = computed(() => resolveCarouselMs(params.value))
const haBrightness = ref(Number(params.value.brightness ?? 128))
const haColor = ref(/^#[0-9a-fA-F]{6}$/.test(String(params.value.color ?? '')) ? String(params.value.color) : '#ffffff')
const haColorTemp = ref(Number(params.value.colorTemp ?? 4000))
const haColorTouched = ref(false)
const haColorTempTouched = ref(false)
const haVolume = ref(Number(params.value.volume ?? 50))
const haLightTouched = computed(() => haColorTouched.value || haColorTempTouched.value)
const coverPosition = ref(Number(params.value.position ?? 50))
const climateMode = ref(String(params.value.hvacMode ?? ''))
const climateTemperature = ref(params.value.temperature === undefined ? '' : String(params.value.temperature))
const brightness = ref(Number(params.value.brightness ?? (isHue.value ? 127 : 50)))
const hue = ref(Number(params.value.hue ?? 0))
const saturation = ref(Number(params.value.saturation ?? 254))
const goveeColor = ref(rgbToHex(params.value.red, params.value.green, params.value.blue))
const tuyaBrightness = ref(Number(params.value.brightness ?? 80))
const tuyaTemperature = ref(Number(params.value.temperature ?? 500))
const tuyaColorHex = ref(initialTuyaHex(params.value))
const lanBrightness = ref(Number(params.value.brightness ?? 80))
const lanColorHex = ref(/^#[0-9a-fA-F]{6}$/.test(String(params.value.colorHex ?? '')) ? String(params.value.colorHex) : '#ffffff')
const lanEffectId = ref(params.value.effectId ?? '')
const lanPresetId = ref(params.value.presetId ?? '')
const lanScene = ref(String(params.value.scene ?? ''))
const lightsBrightness = ref(Number(params.value.percent ?? 50))
const lightsColorHex = ref(/^#[0-9a-fA-F]{6}$/.test(String(params.value.colorHex ?? '')) ? String(params.value.colorHex) : '#ffffff')
const lightsKelvin = ref(Number(params.value.kelvin ?? 2700))
const lightsEffect = ref(String(params.value.effect ?? ''))
const tapoBrightness = ref(Number(params.value.brightness ?? 80))
const tapoTemperature = ref(Number(params.value.temperature ?? 500))
const tapoColorHex = ref(/^#[0-9a-fA-F]{6}$/.test(String(params.value.colorHex ?? '')) ? String(params.value.colorHex) : '#ffffff')
const hueColorHex = ref(/^#[0-9a-fA-F]{6}$/.test(String(params.value.colorHex ?? '')) ? String(params.value.colorHex) : '#ffffff')
const hueKelvin = ref(Number(params.value.kelvin ?? 2700))
const lanColorTemp = ref(Number(params.value.colorTemp ?? 4000))
const lanInfo = ref('')

function initialTuyaHex(p: Record<string, any>): string {
  const direct = String(p?.colorHex ?? '')
  if (/^#[0-9a-fA-F]{6}$/.test(direct)) return direct
  const h = Number(p?.colorH)
  if (Number.isFinite(h)) {
    const s = Number(p?.colorS ?? 1000)
    const v = Number(p?.colorV ?? 1000)
    return hsvToHex(h, Number.isFinite(s) ? s : 1000, Number.isFinite(v) ? v : 1000)
  }
  return '#ffffff'
}

function hsvToHex(h: number, s1000: number, v1000: number): string {
  const hh = ((Number(h) % 360) + 360) % 360
  const s = Math.min(1, Math.max(0, Number(s1000) / 1000))
  const v = Math.min(1, Math.max(0, Number(v1000) / 1000))
  const c = v * s
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1))
  const m = v - c
  let r = 0; let g = 0; let b = 0
  if (hh < 60) { r = c; g = x; b = 0 }
  else if (hh < 120) { r = x; g = c; b = 0 }
  else if (hh < 180) { r = 0; g = c; b = x }
  else if (hh < 240) { r = 0; g = x; b = c }
  else if (hh < 300) { r = x; g = 0; b = c }
  else { r = c; g = 0; b = x }
  const ch = (n: number) => Math.round((n + m) * 255).toString(16).padStart(2, '0')
  return `#${ch(r)}${ch(g)}${ch(b)}`
}
const sceneName = computed(() => String(isHue.value ? params.value.sceneId ?? '' : params.value.scene ?? '').trim())

function rgbToHex(red: unknown, green: unknown, blue: unknown) {
  const channel = (value: unknown) => Math.min(255, Math.max(0, Number(value ?? 255))).toString(16).padStart(2, '0')
  return `#${channel(red)}${channel(green)}${channel(blue)}`
}

function unwrap(response: any) {
  return response?.result ?? response
}

function modeLabel(mode: string) {
  const modes = (copy.value as any).modes as Record<string, string> | undefined
  return modes?.[mode] ?? mode.replaceAll('_', ' ').replace(/\b\w/g, (char) => char.toUpperCase())
}

function lightLabel(light: { id: string; name?: string | null }): string {
  return light?.name || copy.value.unnamedLight(light?.id)
}

function lightStateLabel(light: { on?: boolean | null; brightness?: number | null; reachable?: boolean | null }): string {
  if (light?.reachable === false) return '—'
  if (light?.on === true) return typeof light?.brightness === 'number' ? `${copy.value.on} · ${light.brightness}` : String(copy.value.on)
  if (light?.on === false) return String(copy.value.off)
  return '—'
}

function readStateFromResult(result: any) {
  const full = result?.fullState ?? result?.state
  const value = result?.rawState ?? (typeof full === 'object' ? full?.state : full) ?? result?.state
  if (value === undefined || value === null || typeof value === 'object') return
  const attributes = result?.attributes ?? result?.fullState?.attributes
  const unit = attributes?.unit_of_measurement
  displayedState.value = `${String(value)}${unit ? ` ${unit}` : ''}`
  hasState.value = true
}

async function execute(type = props.action.type, parameters = params.value) {
  return unwrap(await executeWidgetAction(props.apiBase, type, parameters))
}

async function perform(operation: () => Promise<any>, success = copy.value.commandAccepted) {
  if (props.readonly || busy.value) return
  busy.value = true
  error.value = ''
  message.value = ''
  try {
    const result = await operation()
    readStateFromResult(result)
    message.value = success
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : copy.value.commandFailed
  } finally {
    busy.value = false
  }
}

async function readHomeAssistant() {
  if (!canReadHa.value || !entityId.value || busy.value) return
  busy.value = true
  error.value = ''
  message.value = ''
  try {
    const readParams = { ...params.value, action: 'read' }
    const result = await execute(props.action.type, readParams)
    readStateFromResult(result)
    message.value = hasState.value ? copy.value.stateRefreshed : copy.value.noStateReturned
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : copy.value.readFailed
  } finally {
    busy.value = false
  }
}

/** Silent background refresh (poll): never touches busy/message/error. */
async function readHomeAssistantSilent() {
  if (!canReadHa.value || !entityId.value || busy.value) return
  try {
    const readParams = { ...params.value, action: 'read' }
    const result = await execute(props.action.type, readParams)
    readStateFromResult(result)
  } catch {
    // Silent by design: polling must not spam the widget on transient errors.
  }
}

async function readHueLights() {
  if (!isHueList.value || listBusy.value) return
  listBusy.value = true
  error.value = ''
  try {
    const result = await execute('hue-extra.lights-list', params.value)
    const found = Array.isArray(result?.lights) ? result.lights : []
    lights.value = found.filter((l: any) => l && l.id !== undefined).map((l: any) => ({
      id: String(l.id),
      name: typeof l.name === 'string' ? l.name : null,
      on: typeof l.on === 'boolean' ? l.on : null,
      brightness: typeof l.brightness === 'number' ? l.brightness : null,
      reachable: typeof l.reachable === 'boolean' ? l.reachable : null,
    }))
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : copy.value.commandFailed
  } finally {
    listBusy.value = false
  }
}

function runHaAction(action: string, extra: Record<string, any> = {}) {
  return perform(() => execute(props.action.type, { ...params.value, action, ...extra }))
}

function applyClimate() {
  const update: Record<string, any> = {}
  if (climateMode.value) update.hvacMode = climateMode.value
  if (climateTemperature.value !== '') update.temperature = Number(climateTemperature.value)
  if (props.action.type.endsWith('.entity')) update.action = 'set-climate'
  return perform(() => execute(props.action.type, { ...params.value, ...update }))
}

function setCoverPosition() {
  return runHaAction('set-position', { position: Number(coverPosition.value) })
}

function setHaBrightness() {
  return runHaAction('on', { brightness: Number(haBrightness.value) })
}

function markHaColor() {
  haColorTouched.value = true
}

function markHaColorTemp() {
  haColorTempTouched.value = true
}

/** Aplica brillo + color + temperatura en una sola llamada (estilo Lovelace). */
function setHaLight() {
  const extra: Record<string, any> = { brightness: Number(haBrightness.value) }
  if (haColorTouched.value && /^#[0-9a-fA-F]{6}$/.test(haColor.value)) extra.color = haColor.value
  if (haColorTempTouched.value) extra.colorTemp = Number(haColorTemp.value)
  return runHaAction('on', extra)
}

function setMediaVolume() {
  return runHaAction('media-volume', { volume: Math.max(0, Math.min(100, Math.round(Number(haVolume.value)))) })
}

function sendLightState(action: 'on' | 'off' | 'toggle') {
  return perform(() => execute(props.action.type, { ...params.value, action }))
}

function setBrightness() {
  const value = Math.round(Number(brightness.value))
  const next = isHue.value ? { ...params.value, brightness: Math.max(1, value) } : { ...params.value, brightness: value }
  return perform(() => execute(props.action.type, next), copy.value.brightnessAccepted)
}

function setHueColor() {
  return perform(() => execute(props.action.type, {
    ...params.value,
    colorHex: hueColorHex.value,
  }), copy.value.colorAccepted)
}

function setHueWhite() {
  return perform(() => execute('hue-extra.white', {
    ...params.value,
    kelvin: Math.round(Number(hueKelvin.value)),
  }), copy.value.brightnessAccepted)
}

function runLights(mode: string) {
  return perform(() => execute('lights.light', { ...params.value, mode }))
}

function setLightsBrightness() {
  const percent = Math.max(0, Math.min(100, Math.round(Number(lightsBrightness.value))))
  return perform(() => execute('lights.set-brightness', { light: params.value.light ?? 'all', percent }), copy.value.brightnessAccepted)
}

function setLightsColor() {
  return perform(() => execute('lights.color', { light: params.value.light ?? 'all', colorHex: lightsColorHex.value }), copy.value.colorAccepted)
}

function setLightsWhite() {
  return perform(() => execute('lights.white', { light: params.value.light ?? 'all', kelvin: Math.round(Number(lightsKelvin.value)) }), copy.value.brightnessAccepted)
}

function setLightsEffect() {
  const effect = lightsEffect.value.trim()
  if (!effect) return
  return perform(() => execute('lights.effect', { light: params.value.light ?? 'all', effect, speed: 'normal' }))
}

function runTapo(action: string, extra: Record<string, any> = {}) {
  return perform(() => execute(props.action.type, { ...params.value, action, ...extra }))
}

function setTapoBrightness() {
  return runTapo('brightness', { brightness: Math.max(0, Math.min(100, Math.round(Number(tapoBrightness.value)))) })
}

function setTapoColor() {
  return runTapo('color', { colorHex: tapoColorHex.value })
}

function setTapoTemperature() {
  return runTapo('temperature', { temperature: Math.max(0, Math.min(1000, Math.round(Number(tapoTemperature.value)))) })
}

function setTapoWhite() {
  return runTapo('white', {
    brightness: Math.max(0, Math.min(100, Math.round(Number(tapoBrightness.value)))),
    temperature: Math.max(0, Math.min(1000, Math.round(Number(tapoTemperature.value)))),
  })
}

function setGoveeColor() {
  const hex = goveeColor.value.replace('#', '')
  const red = Number.parseInt(hex.slice(0, 2), 16)
  const green = Number.parseInt(hex.slice(2, 4), 16)
  const blue = Number.parseInt(hex.slice(4, 6), 16)
  return perform(() => execute(props.action.type, { ...params.value, red, green, blue }), copy.value.colorAccepted)
}

function runTuya(action: string, extra: Record<string, any> = {}) {
  return perform(() => execute(props.action.type, { ...params.value, action, ...extra }))
}

function setTuyaBrightness() {
  return runTuya('brightness', { brightness: Math.max(0, Math.min(100, Math.round(Number(tuyaBrightness.value)))) })
}

function setTuyaColor() {
  return perform(() => execute(props.action.type, { ...params.value, action: 'color', colorHex: tuyaColorHex.value }), copy.value.colorAccepted)
}

function setTuyaWhite() {
  return perform(() => execute(props.action.type, {
    ...params.value,
    action: 'white',
    brightness: Math.max(0, Math.min(100, Math.round(Number(tuyaBrightness.value)))),
    temperature: Math.max(0, Math.min(1000, Math.round(Number(tuyaTemperature.value)))),
  }), copy.value.brightnessAccepted)
}

function setTuyaTemperature() {
  return perform(() => execute(props.action.type, {
    ...params.value,
    action: 'temperature',
    temperature: Math.max(0, Math.min(1000, Math.round(Number(tuyaTemperature.value)))),
  }), copy.value.brightnessAccepted)
}

function activateScene() {
  return perform(() => execute())
}

function lanHostParams(extra: Record<string, any> = {}) {
  const { host, port } = params.value as any
  return { host, port, ...extra }
}

function lanPower(state: 'on' | 'off' | 'toggle') {
  if (isWled.value) return perform(() => execute('wled.power', lanHostParams({ action: state })))
  return perform(() => execute(props.action.type, { ...params.value, action: state }))
}

function lanApplyBrightness() {
  const value = Math.max(1, Math.min(100, Math.round(Number(lanBrightness.value))))
  if (isWled.value) {
    return perform(() => execute('wled.brightness', lanHostParams({ brightness: value })), copy.value.brightnessAccepted)
  }
  return perform(() => execute(props.action.type, { ...params.value, action: 'brightness', brightness: value }), copy.value.brightnessAccepted)
}

function lanApplyColor() {
  return perform(() => execute('wled.color', lanHostParams({ colorHex: lanColorHex.value })), copy.value.colorAccepted)
}

function lanApplyColorTemp() {
  const value = Math.max(1200, Math.min(6500, Math.round(Number(lanColorTemp.value))))
  return perform(() => execute(props.action.type, { ...params.value, action: 'color-temp', colorTemp: value }), copy.value.brightnessAccepted)
}

function lanApplyEffect() {
  return perform(() => execute('wled.effect', lanHostParams({ effectId: Math.round(Number(lanEffectId.value)) })))
}

function lanApplyPreset() {
  return perform(() => execute('wled.preset', lanHostParams({ presetId: Math.round(Number(lanPresetId.value)) })))
}

function lanApplyScene() {
  return perform(() => execute(props.action.type, { ...params.value, action: 'scene', scene: lanScene.value }))
}

function lanMeterPower() {
  return perform(async () => {
    const result = await execute(props.action.type, { ...params.value, action: 'power' })
    const watts = (result as any)?.powerW
    lanInfo.value = typeof watts === 'number' ? `${watts} W` : ''
    return result
  })
}

/**
 * Fallback polling for Home Assistant entities.
 * The daemon now pushes realtime updates via WS (subscribe_events), but the
 * widget keeps a light 15s `read` poll so the hero reading self-heals even if
 * the socket drops or the daemon runs an older version without the watcher.
 * Mirrors StreamStudioControl's pollTimer pattern; skipped when hidden.
 */
const haPollMs = computed(() => {
  const raw = Number((params.value as any)?.pollMs ?? (params.value as any)?.updateInterval)
  if (Number.isFinite(raw) && raw > 0) return Math.min(Math.max(Math.round(raw), 5000), 120_000)
  return 15_000
})
let haPollTimer: ReturnType<typeof setInterval> | undefined

function startHaPolling() {
  stopHaPolling()
  if (!canReadHa.value || !entityId.value) return
  haPollTimer = setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return
    if (busy.value) return
    void readHomeAssistantSilent()
  }, haPollMs.value)
}

function stopHaPolling() {
  if (haPollTimer) {
    clearInterval(haPollTimer)
    haPollTimer = undefined
  }
}

onMounted(() => {
  if (canReadHa.value && entityId.value) void readHomeAssistant()
  if (isHueList.value) void readHueLights()
  startHaPolling()
})

watch([canReadHa, entityId, haPollMs], () => {
  startHaPolling()
})

onUnmounted(() => {
  stopHaPolling()
})
</script>

<style scoped>
.smart-home {
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  color: inherit;
  container-type: size;
  container-name: smart-home;
  position: relative;
}
.sh-body {
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: clamp(6px, 2.5cqi, 11px);
  overflow: hidden;
  padding: clamp(8px, 3.5cqi, 18px);
  color: inherit;
}
.control-heading { display: flex; align-items: center; gap: 10px; min-width: 0; flex: none; }
.head-text { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 1px; }
.control-heading strong { display: block; overflow: hidden; font-size: clamp(13px, 3cqi, 16px); text-overflow: ellipsis; white-space: nowrap; }
.head-text .bd-marquee { min-width: 0; font-size: 11px; }
.icon-badge {
  display: grid;
  width: 38px;
  height: 38px;
  flex: none;
  place-items: center;
  border: 1px solid var(--bd-ln, #303237);
  border-radius: 12px;
  color: var(--bd-ac, #e0a84a);
  background: var(--bd-sf, #1a1c1f);
}
.refresh {
  display: grid;
  width: 36px;
  min-height: 36px;
  flex: none;
  place-items: center;
  border: 1px solid var(--bd-ln, #303237);
  border-radius: 9px;
  color: inherit;
  background: var(--bd-sf, #1a1c1f);
  cursor: pointer;
}
.reading {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 11px;
  border: 1px solid var(--bd-ln, #303237);
  border-radius: 10px;
  background: var(--bd-sf, #1a1c1f);
  min-width: 0;
}
.reading span { flex: none; color: var(--bd-mu, #9b9da1); font-size: 11px; }
.reading strong {
  min-width: 0;
  overflow: hidden;
  font-family: var(--bd-mono, ui-monospace, monospace);
  font-size: clamp(15px, 9cqi, 26px);
  font-variant-numeric: tabular-nums;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.lights-carousel { min-height: 0; flex: 1 1 auto; }
.light-hero {
  display: flex;
  flex: 1;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  text-align: center;
}
.light-hero svg { color: var(--bd-mu, #9b9da1); }
.light-hero svg.is-on { color: var(--bd-ac, #e0a84a); }
.light-hero small { color: var(--bd-mu, #9b9da1); font-size: 11px; }
.field { display: grid; gap: 5px; min-width: 0; }
.field > span { display: flex; justify-content: space-between; gap: 8px; }
.field output { color: inherit; font-family: var(--bd-mono, ui-monospace, monospace); }
.field input[type="range"] { width: 100%; min-height: 28px; accent-color: var(--bd-ac, #e0a84a); }
.field input[type="number"], .field select {
  box-sizing: border-box;
  width: 100%;
  min-height: 40px;
  padding: 7px 9px;
  border: 1px solid var(--bd-ln, #303237);
  border-radius: 9px;
  color: inherit;
  background: var(--bd-sf, #1a1c1f);
  font: inherit;
}
.field input[type="color"] { width: 100%; height: 42px; padding: 3px; border: 1px solid var(--bd-ln, #303237); border-radius: 9px; background: var(--bd-sf, #1a1c1f); }
.button-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(66px, 1fr)); gap: 7px; }
.button-row button, .action-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 0;
  min-height: 40px;
  padding: 7px 9px;
  border: 1px solid var(--bd-ln, #303237);
  border-radius: 9px;
  color: inherit;
  background: var(--bd-sf, #1a1c1f);
  font: inherit;
  cursor: pointer;
  touch-action: manipulation;
}
.lbl { overflow: hidden; min-width: 0; text-overflow: ellipsis; white-space: nowrap; }
.climate-grid { display: contents; }
.action-button { width: 100%; border-color: color-mix(in srgb, var(--bd-ac, #e0a84a) 55%, var(--bd-ln, #303237)); }
.button-row button:hover:not(:disabled), .action-button:hover:not(:disabled), .refresh:hover:not(:disabled) { border-color: var(--bd-ac, #e0a84a); }
.smart-home button:focus-visible, .smart-home input:focus-visible, .smart-home select:focus-visible {
  outline: 2px solid var(--bd-ac, #e0a84a);
  outline-offset: 2px;
}
.smart-home button:disabled, .smart-home input:disabled, .smart-home select:disabled { cursor: not-allowed; opacity: .55; }
.supporting-copy, .feedback, .readonly-note { margin: 0; }
.supporting-copy, .readonly-note { color: var(--bd-mu, #9b9da1); font-size: 12px; }
.feedback { font-size: 12px; }
.scene-name { margin: 0; min-width: 0; overflow-wrap: anywhere; font-family: var(--bd-mono, ui-monospace, monospace); }
.error { color: #ff8d86; display: flex; align-items: center; gap: 6px; min-width: 0; }
.err-icon { flex: none; }
.err-text { overflow: hidden; text-overflow: ellipsis; }
.err-short { display: none; }
.empty-xs { display: none; margin: 0; text-align: center; color: var(--bd-mu, #9b9da1); font-size: 12px; }
.sr-only {
  position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
  overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
}

/* XS (<200px ≈ 1×1): héroe + 1-2 botones; sin refresh, formularios ni textos largos. */
@container smart-home (max-width: 199px) {
  .sh-body { gap: 3px; padding: 5px; }
  .icon-badge { display: none; }
  .control-heading { gap: 7px; }
  .control-heading strong { font-size: 12px; }
  .head-text .bd-marquee { display: none; }
  .only-m-plus { display: none !important; }
  .supporting-copy { display: none; }
  .button-row { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px; }
  .button-row button:nth-child(n + 3) { display: none; }
  .button-row button { min-height: 38px; padding: 4px 3px; }
  .action-button { min-height: 38px; padding: 5px 6px; gap: 4px; font-size: 11px; }
  .action-button svg { flex: none; width: 15px; height: 15px; }
  .button-row .lbl { display: none; }
  .action-button .lbl { font-size: 11px; }
  .reading { flex-direction: column; align-items: stretch; gap: 0; padding: 5px 7px; }
  .reading span { font-size: 10px; }
  .reading strong { font-size: clamp(15px, 11cqi, 19px); }
  .err-text { display: none; }
  .err-short {
    display: inline;
    position: static; width: auto; height: auto; margin: 0;
    overflow: hidden; clip: auto; white-space: nowrap; text-overflow: ellipsis;
    font-size: 11px;
  }
  .empty-xs { display: block; }
  .lights-carousel :deep(.bd-carousel-dots) { display: none; }
  .scene-name { font-size: 12px; }
}

/* M (≥200px): héroe + acción principal + dots del carrusel. */
@container smart-home (min-width: 200px) {
  .err-short { display: none; }
}

/* Alturas cortas (2×1, 3×1…): compactar; sin sliders cuando no caben. */
@container smart-home (max-height: 270px) {
  .sh-body { gap: 6px; }
  .reading { padding: 6px 9px; }
  .field input[type="number"], .field select { min-height: 34px; padding: 5px 8px; }
  .button-row button, .action-button { min-height: 36px; }
}
@container smart-home (max-height: 200px) {
  .sh-body .field, .sh-body .supporting-copy { display: none; }
}

/* M estrecho (200–339px): botones compactos con texto. */
@container smart-home (max-width: 339px) {
  .button-row button { gap: 4px; padding: 7px 5px; font-size: 11px; }
}

/* Tiras bajas (≤150px, cualquier ancho: 1×1, 2×1, 3×1…): sin cabecera
   ni dots; botonera a 34px. Nada a medias. */
@container smart-home (max-height: 150px) {
  .control-heading { display: none; }
  .lights-carousel :deep(.bd-carousel-dots) { display: none; }
  .button-row button, .action-button { min-height: 34px; }
}

/* 1×1 y tiras bajas estrechas (<200px y ≤150px ≈ 72px de alto útil):
   lectura compacta (solo valor) + 1–2 botones icono a 34px. */
@container smart-home (max-width: 199px) and (max-height: 150px) {
  .sh-body { gap: 3px; padding: 4px; justify-content: center; }
  .reading { padding: 4px 6px; }
  .reading span { display: none; }
  .reading strong { font-size: clamp(14px, 11cqi, 17px); }
  .button-row button, .action-button { min-height: 34px; padding: 4px 3px; }
  .scene-name { font-size: 11px; }
  .light-hero { gap: 2px; }
  .feedback { display: none; }
  .error { font-size: 10px; }
  .empty-xs { font-size: 10px; }
}

/* L (≥340px): clima en 2 columnas, textos largos. */
@container smart-home (min-width: 340px) {
  .climate-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 7px; }
  .button-row button:nth-child(n + 3) { display: inline-flex; }
  .feedback { font-size: 12px; }
}

/* Alta (≥1×3 apilado): aire vertical. */
@container smart-home (max-aspect-ratio: 77/100) {
  .sh-body { justify-content: center; }
}

/* Ancha (botonera horizontal): héroe a la izquierda, acciones a la derecha. */
@container smart-home (min-aspect-ratio: 13/10) {
  .sh-body { gap: clamp(6px, 2cqi, 10px); }
}

@media (prefers-reduced-motion: reduce) {
  .smart-home * { animation: none; }
}
</style>
