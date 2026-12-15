<template>
  <template v-if="mode === 'use'">
    <div class="bd-ibody">
      <div class="bd-emp">
        <h2>{{ t('bd.useModeTitle') }}</h2>
        <p>{{ t('bd.useModeHint') }}</p>
        <p class="bd-hint">{{ t('bd.useModeExportHint') }}</p>
      </div>
    </div>
  </template>
  <template v-else-if="selectedPosition === null || selectedPosition === undefined">
    <div class="bd-ibody">
      <div class="bd-emp">
        <h2>{{ t('bd.chooseKey') }}</h2>
        <p>{{ t('bd.chooseKeyHint') }}</p>
      </div>
      <div class="bd-chips" style="justify-content: center">
        <button class="bd-btn" @click="emit('import-key')">
          <FileDown :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.importKey') }}
        </button>
      </div>
    </div>
  </template>
  <template v-else>
    <div class="bd-ih">
      <button
        class="bd-pv bd-pvbtn"
        :style="{ '--bd-g': preview.color, background: preview.bg || undefined }"
        :aria-label="t('bd.changeImage')"
        :title="t('bd.changeImage')"
        data-cy="bd-key-preview"
        @click="emit('open-icon-picker')"
      >
        <img v-if="previewImage" :src="previewImage" class="bd-pvimg" alt="" aria-hidden="true" />
        <component v-else-if="previewIcon" :is="previewIcon" :size="26" stroke-width="1.75" aria-hidden="true" />
        <span class="bd-pvov" aria-hidden="true"><ImagePlus :size="20" stroke-width="1.75" /></span>
      </button>
      <div class="bd-it">
        <p class="bd-mono bd-cap">F{{ row + 1 }} Â· C{{ col + 1 }}<span v-if="isDisabled" class="bd-tag-def" data-cy="bd-key-disabled-badge" style="margin-left:8px">{{ t('bd.keyDisabledBadge') }}</span></p>
        <label class="bd-sr" for="bd-ft">{{ t('bd.keyTitle') }}</label>
        <input
          type="text"
          id="bd-ft"
          class="bd-tin"
          data-cy="bd-key-title"
          :value="buttonConfig.label ?? ''"
          maxlength="40"
          :placeholder="t('bd.keyTitle')"
          @input="emit('update-field', 'label', ($event.target as HTMLInputElement).value)"
        />
      </div>
      <div style="position: relative">
        <button
          ref="menuBtn"
          class="bd-ibtn"
          data-cy="bd-key-menu-btn"
          :aria-label="t('bd.keyOptions')"
          :title="t('bd.keyOptions')"
          aria-haspopup="menu"
          :aria-expanded="menuOpen"
          @click="menuOpen = !menuOpen"
          @keydown="onMenuBtnKey"
        >
          <Ellipsis :size="20" stroke-width="1.75" aria-hidden="true" />
        </button>
        <div v-if="menuOpen" class="bd-menu" role="menu" style="right: 0; left: auto" @keydown="onMenuKey">
          <button role="menuitem" @click="onMenuAction('test')">
            <Play :size="16" stroke-width="1.75" aria-hidden="true" /><span>{{ t('bd.pressKey') }}</span>
          </button>
          <button v-if="hasButton" role="menuitem" data-cy="bd-key-menu-logs" @click="onMenuAction('logs')">
            <ScrollText :size="16" stroke-width="1.75" aria-hidden="true" /><span>{{ t('bd.viewLogs') }}</span>
          </button>
          <button role="menuitem" :disabled="!hasButton" @click="onMenuAction('export')">
            <FileUp :size="16" stroke-width="1.75" aria-hidden="true" /><span>{{ t('bd.exportKey') }}</span>
          </button>
          <button role="menuitem" @click="onMenuAction('import')">
            <FileDown :size="16" stroke-width="1.75" aria-hidden="true" /><span>{{ t('bd.importKey') }}</span>
          </button>
          <button v-if="hasButton" role="menuitem" data-cy="bd-key-menu-maintenance" @click="onMenuAction('maintenance')">
            <Pause v-if="!isDisabled" :size="16" stroke-width="1.75" aria-hidden="true" /><Play v-else :size="16" stroke-width="1.75" aria-hidden="true" /><span>{{ isDisabled ? t('bd.keyResume') : t('bd.keyMaintenance') }}</span>
          </button>
          <button v-if="hasButton" role="menuitem" data-cy="bd-key-menu-copy" @click="onMenuAction('copy')">
            <Copy :size="16" stroke-width="1.75" aria-hidden="true" /><span>{{ t('bd.keyCopy') }}</span>
          </button>
          <button role="menuitem" data-cy="bd-key-menu-paste" @click="onMenuAction('paste')">
            <ClipboardPaste :size="16" stroke-width="1.75" aria-hidden="true" /><span>{{ t('bd.keyPaste') }}</span>
          </button>
          <button v-if="hasButton" role="menuitem" data-cy="bd-key-menu-duplicate" @click="onMenuAction('duplicate')">
            <CopyPlus :size="16" stroke-width="1.75" aria-hidden="true" /><span>{{ t('bd.keyDuplicate') }}</span>
          </button>
          <button v-if="canUndo" role="menuitem" data-cy="bd-key-menu-undo" @click="onMenuAction('undo')">
            <Undo2 :size="16" stroke-width="1.75" aria-hidden="true" /><span>{{ t('bd.keyUndo') }}</span>
          </button>
          <button v-if="canRedo" role="menuitem" data-cy="bd-key-menu-redo" @click="onMenuAction('redo')">
            <Redo2 :size="16" stroke-width="1.75" aria-hidden="true" /><span>{{ t('bd.keyRedo') }}</span>
          </button>
          <button v-if="hasButton" role="menuitem" class="bd-dng" @click="onMenuAction('clear')">
            <Trash2 :size="16" stroke-width="1.75" aria-hidden="true" /><span>{{ t('bd.clear') }}</span>
          </button>
        </div>
      </div>
    </div>

    <div v-if="hasButton" class="bd-itabs" role="tablist">
      <button
        role="tab"
        data-cy="bd-tab-actions"
        :aria-selected="tab === 'actions'"
        @click="tab = 'actions'"
      >
        {{ t('bd.tabActions') }} <span class="bd-cnt">{{ buttonConfig.actions?.length ?? 0 }}</span>
      </button>
      <button
        role="tab"
        data-cy="bd-tab-rules"
        :aria-selected="tab === 'rules'"
        @click="tab = 'rules'"
      >
        {{ t('bd.tabRules') }} <span class="bd-cnt">{{ ruleList.length }}</span>
      </button>
      <button
        role="tab"
        data-cy="bd-tab-appearance"
        :aria-selected="tab === 'appearance'"
        @click="tab = 'appearance'"
      >
        {{ t('bd.tabAppearance') }}
      </button>
    </div>

    <div class="bd-ibody">
      <template v-if="!hasButton">
        <div class="bd-emp">
          <h2>{{ t('bd.emptyKey') }}</h2>
          <p>{{ t('bd.emptyKeyHint') }}</p>
        </div>
        <div class="bd-chips" style="justify-content: center">
          <button class="bd-btn" @click="emit('open-palette', 'acts')">
            <Plus :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.addAction') }}
          </button>
          <button class="bd-btn" @click="emit('import-key')">
            <FileDown :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.importKey') }}
          </button>
        </div>
      </template>

      <!-- ACCIONES -->
      <template v-else-if="tab === 'actions'">
        <h1 class="bd-ttl" style="position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0)">{{ t('bd.inspectorTitle') }}</h1>
        <!-- Subtabs por tipo de pulsación: cada tipo tiene su propia lista.
             `click` equivale al `actions[]` legacy (espejo en lectura y
             escritura). Las reglas `when: double/triple` conviven: se
             ejecutan DESPUÉS de la lista del mismo tipo.
             `press`/`release` son el pulsar/soltar físico (hold-to-mute):
             el daemon los ejecuta como touch-start/touch-end. -->
        <div class="bd-kinds" ref="kindsRoot" style="margin-bottom: 12px">
          <button
            type="button"
            class="bd-kinds-nav"
            :class="{ 'is-off': !kindsCanPrev }"
            data-cy="bd-presskinds-prev"
            :disabled="!kindsCanPrev"
            :aria-label="t('bd.pressKindsPrev')"
            :title="t('bd.pressKindsPrev')"
            tabindex="0"
            @click="slideKinds(-1)"
          >
            <ChevronLeft :size="16" stroke-width="2" aria-hidden="true" />
          </button>
          <Swiper
            class="bd-kinds-swiper"
            data-cy="bd-presskinds-swiper"
            role="tablist"
            :aria-label="t('bd.pressKind')"
            :slides-per-view="'auto'"
            :space-between="4"
            :slides-per-group="2"
            :watch-overflow="true"
            :resistance-ratio="0.85"
            :speed="kindsInstant ? 0 : 220"
            @swiper="onKindsSwiper"
            @slide-change="syncKindsNav"
            @reach-beginning="syncKindsNav"
            @reach-end="syncKindsNav"
            @from-edge="syncKindsNav"
            @lock="syncKindsNav"
            @unlock="syncKindsNav"
            @resize="syncKindsNav"
          >
            <SwiperSlide v-for="k in pressKinds" :key="k" class="bd-kinds-slide">
              <button
                role="tab"
                :data-cy="`bd-press-kind-${k}`"
                :aria-selected="pressTab === k"
                :aria-pressed="pressTab === k"
                :title="t(pressKindTip[k])"
                @click="pressTab = k"
                @keydown="onKindKey($event, k)"
              >
                {{ t(pressKindLabel[k]) }} <span class="bd-cnt">{{ pressCount(k) }}</span>
              </button>
            </SwiperSlide>
          </Swiper>
          <button
            type="button"
            class="bd-kinds-nav"
            :class="{ 'is-off': !kindsCanNext }"
            data-cy="bd-presskinds-next"
            :disabled="!kindsCanNext"
            :aria-label="t('bd.pressKindsNext')"
            :title="t('bd.pressKindsNext')"
            tabindex="0"
            @click="slideKinds(1)"
          >
            <ChevronRight :size="16" stroke-width="2" aria-hidden="true" />
          </button>
        </div>
        <p class="bd-hint" style="margin: 0 0 12px">{{ t('bd.pressKindHint') }}</p>
        <p v-if="statsText" class="bd-hint" :class="{ 'bd-err': statsFailing }" style="margin: 0 0 12px" data-cy="bd-key-stats" role="status">{{ statsText }}</p>
        <div class="bd-fld" style="margin: 0 0 12px">
          <label class="bd-lb" for="bd-exec-mode">{{ t('bd.onPress') }}</label>
          <select
            id="bd-exec-mode"
            class="bd-inp"
            data-cy="bd-exec-mode"
            :value="execMode"
            @change="emit('update-field', 'mode', ($event.target as HTMLSelectElement).value)"
          >
            <option value="seq">{{ t('bd.execSeq') }}</option>
            <option value="par">{{ t('bd.execPar') }}</option>
            <option value="alt">{{ t('bd.execAlt') }}</option>
          </select>
        </div>
        <div
          @dragover.prevent="dragOver = true"
          @dragleave="dragOver = false"
          @drop.prevent="onDrop"
          :style="dragOver ? 'outline: 2px dashed var(--bd-ac); outline-offset: 4px; border-radius: 12px;' : undefined"
        >
          <ol v-if="pressList?.length" ref="actionsList" class="bd-al" :key="`bd-al-${pressTab}`">
            <li
              v-for="(action, i) in pressList"
              :key="action.id ?? i"
              :data-swapy-slot="`slot-${action.id ?? i}`"
            >
              <div
                class="bd-ac"
                data-cy="bd-action-row"
                :data-swapy-item="`item-${action.id ?? i}`"
                @contextmenu.prevent="onActionCtx($event, pressTab, i, action?.type)"
              >
                <ActionCard
                  :action="action"
                  :index="i"
                  :plugins="plugins"
                  :available-pages="availablePages"
                  :api-base="props.apiBase"
                  :start-collapsed="(pressList?.length ?? 0) > 4"
                  @update-param="(idx, k, v) => updPressParam(idx, k, v)"
                  @update-params="(idx, p) => updPressParams(idx, p)"
                  @remove="(idx) => rmPressAction(idx)"
                  @test="(idx) => emit('test-action', pressTab, idx)"
                  @toggle-enabled="(idx) => togglePressEnabled(idx)"
                  @open-plugin-settings="(pluginId) => emit('open-plugin-settings', pluginId)"
                >
                  <template #handle>
                    <button
                      data-swapy-handle
                      class="bd-grip"
                      :data-cy="`bd-action-drag-${action.id ?? i}`"
                      :aria-label="`${t('bd.dragToReorder')} ${i + 1}`"
                      :title="t('bd.dragToReorder')"
                    >
                      <GripVertical :size="16" stroke-width="1.75" aria-hidden="true" />
                    </button>
                    <span class="bd-n">{{ i + 1 }}</span>
                  </template>
                </ActionCard>
              </div>
            </li>
          </ol>
          <p v-else class="bd-hint">{{ t('bd.noActions') }}</p>
        </div>

        <button class="bd-btn bd-wide" data-cy="bd-add-action" @click="emit('open-palette', `press:${pressTab}`)">
          <Plus :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.addAction') }}<kbd class="bd-kbd">Ctrl K</kbd>
        </button>
        <p class="bd-hint" style="margin-top: 12px">{{ t('bd.rulesHintShort') }}</p>
      </template>

      <!-- REGLAS -->
      <template v-else-if="tab === 'rules'">
        <p class="bd-hint" style="margin: 0 0 16px">{{ t('bd.rulesHint') }}</p>
        <div v-for="(r, ri) in ruleList" :key="r.id ?? ri" class="bd-rl">
          <div class="bd-ah">
            <label class="bd-sw">
              <input
                type="checkbox"
                :checked="r.on !== false"
                :aria-label="`${t('bd.rule')} ${ri + 1}`"
                @change="setRule(ri, { on: ($event.target as HTMLInputElement).checked })"
              />
              <span></span>
            </label>
            <b>{{ t('bd.rule') }} {{ ri + 1 }}</b>
            <button :aria-label="t('bd.delete')" :title="t('bd.delete')" @click="delRule(ri)">
              <Trash2 :size="16" stroke-width="1.75" aria-hidden="true" />
            </button>
          </div>
          <div class="bd-rg3">
            <label class="bd-lb" :for="`bd-rw-${ri}`" style="margin: 0">{{ t('bd.ruleWhen') }}</label>
            <select :id="`bd-rw-${ri}`" class="bd-inp" :value="r.when ?? 'press'" @change="setRule(ri, { when: ($event.target as HTMLSelectElement).value })">
              <option value="press">{{ t('bd.whenPress') }}</option>
              <option value="double">{{ t('bd.whenDouble') }}</option>
              <option value="triple">{{ t('bd.whenTriple') }}</option>
              <option value="long">{{ t('bd.whenLong') }}</option>
              <option value="touch-start">{{ t('bd.whenTouchStart') }}</option>
              <option value="touch-end">{{ t('bd.whenTouchEnd') }}</option>
              <option value="load">{{ t('bd.whenLoad') }}</option>
              <option value="timer">{{ t('bd.whenTimer') }}</option>
              <option value="var">{{ t('bd.whenVar') }}</option>
            </select>
            <label v-if="(r.when ?? 'press') === 'timer'" class="bd-dl2" style="margin: 0">
              {{ t('bd.everySec') }}
              <input
                type="number"
                class="bd-inp"
                :value="r.every ?? 5"
                min="1"
                max="3600"
                :aria-label="t('bd.seconds')"
                @input="setRule(ri, { every: Math.max(1, +($event.target as HTMLInputElement).value || 1) })"
              />
            </label>
            <select
              v-if="(r.when ?? 'press') === 'var'"
              class="bd-inp"
              :value="r.vn ?? ''"
              :aria-label="t('bd.varName')"
              @change="setRule(ri, { vn: ($event.target as HTMLSelectElement).value })"
            >
              <option value="">{{ t('bd.varChoose') }}</option>
              <option v-for="v in varList" :key="v.n" :value="v.n">{{ v.n }}</option>
            </select>
          </div>
          <div class="bd-fld" style="margin-top: 8px">
            <label class="bd-lb" :for="`bd-ro-${ri}`">{{ t('bd.ruleOp') }}</label>
            <select :id="`bd-ro-${ri}`" class="bd-inp" :data-cy="`bd-rule-op-${ri}`" :value="r.op ?? 'if'" @change="setRule(ri, { op: ($event.target as HTMLSelectElement).value })">
              <option value="if">{{ t('bd.ruleOpIf') }}</option>
              <option value="wait-until">{{ t('bd.ruleOpWaitUntil') }}</option>
              <option value="loop">{{ t('bd.ruleOpLoop') }}</option>
              <option value="try-catch">{{ t('bd.ruleOpTryCatch') }}</option>
            </select>
            <p class="bd-hint" style="margin: 4px 0 0">{{ t('bd.ruleOpHint') }}</p>
          </div>
          <div v-if="(r.op ?? 'if') === 'wait-until'" class="bd-fld">
            <label class="bd-lb" :for="`bd-rt-${ri}`">{{ t('bd.ruleTimeoutMs') }}</label>
            <input
              :id="`bd-rt-${ri}`"
              type="number"
              class="bd-inp"
              :value="r.timeoutMs ?? 10000"
              min="0"
              max="120000"
              step="100"
              @input="setRule(ri, { timeoutMs: Math.min(120000, Math.max(0, +($event.target as HTMLInputElement).value || 0)) })"
            />
          </div>
          <template v-if="(r.op ?? 'if') === 'loop'">
            <div class="bd-fld">
              <label class="bd-lb" :for="`bd-rlc-${ri}`">{{ t('bd.ruleLoopCount') }}</label>
              <input
                :id="`bd-rlc-${ri}`"
                type="number"
                class="bd-inp bd-mono"
                :value="r.count ?? ''"
                min="0"
                max="1000"
                :placeholder="t('bd.ruleLoopCountPh')"
                @input="setRule(ri, { count: ($event.target as HTMLInputElement).value === '' ? undefined : Math.min(1000, Math.max(0, +($event.target as HTMLInputElement).value || 0)) })"
              />
            </div>
            <div class="bd-fld">
              <label class="bd-lb" :for="`bd-rlw-${ri}`">{{ t('bd.ruleLoopWhile') }}</label>
              <input
                :id="`bd-rlw-${ri}`"
                type="text"
                class="bd-inp bd-mono"
                :value="r.while ?? ''"
                :placeholder="t('bd.ruleLoopWhilePh')"
                spellcheck="false"
                autocomplete="off"
                @input="setRule(ri, { while: ($event.target as HTMLInputElement).value })"
              />
            </div>
          </template>
          <div class="bd-fld">
            <label class="bd-lb" :for="`bd-rc-${ri}`">{{ t('bd.ruleIf') }}</label>
            <input
              :id="`bd-rc-${ri}`"
              type="text"
              class="bd-inp bd-mono"
              :value="r.cond ?? ''"
              :placeholder="t('bd.ruleCondPh')"
              spellcheck="false"
              autocomplete="off"
              @input="setRule(ri, { cond: ($event.target as HTMLInputElement).value })"
            />
            <p class="bd-cb"><span v-html="condBadge(r.cond ?? '')"></span></p>
          </div>
          <p class="bd-sh2">{{ t('bd.ruleThen') }}</p>
          <div class="bd-al">
            <div v-for="(o, i) in asList(r.then)" :key="o.id ?? i" class="bd-ac" @contextmenu.prevent="onActionCtx($event, `r${ri}.then`, i, o?.type)">
              <ActionCard
                :action="o"
                :index="i"
                :plugins="plugins"
                :available-pages="availablePages"
                :start-collapsed="true"
                @update-param="(idx, k, v) => updRuleParam(ri, 'then', idx, k, v)"
                @update-params="(idx, p) => updRuleParams(ri, 'then', idx, p)"
                @remove="(idx) => delRuleAction(ri, 'then', idx)"
                @test="(idx) => emit('test-action', `r${ri}.then`, idx)"
                @toggle-enabled="(idx) => toggleRuleEnabled(ri, 'then', idx)"
                @open-plugin-settings="(pluginId) => emit('open-plugin-settings', pluginId)"
                :api-base="props.apiBase"
              />
            </div>
          </div>
          <button class="bd-btn bd-wide" @click="emit('open-palette', `r${ri}.then`)">
            <Plus :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.addAction') }}
          </button>
          <p class="bd-sh2">{{ t('bd.ruleElse') }}</p>
          <div class="bd-al">
            <div v-for="(o, i) in asList(r.else)" :key="o.id ?? i" class="bd-ac" @contextmenu.prevent="onActionCtx($event, `r${ri}.else`, i, o?.type)">
              <ActionCard
                :action="o"
                :index="i"
                :plugins="plugins"
                :available-pages="availablePages"
                :start-collapsed="true"
                @update-param="(idx, k, v) => updRuleParam(ri, 'else', idx, k, v)"
                @update-params="(idx, p) => updRuleParams(ri, 'else', idx, p)"
                @remove="(idx) => delRuleAction(ri, 'else', idx)"
                @test="(idx) => emit('test-action', `r${ri}.else`, idx)"
                @toggle-enabled="(idx) => toggleRuleEnabled(ri, 'else', idx)"
                @open-plugin-settings="(pluginId) => emit('open-plugin-settings', pluginId)"
                :api-base="props.apiBase"
              />
            </div>
          </div>
          <button class="bd-btn bd-wide" @click="emit('open-palette', `r${ri}.else`)">
            <Plus :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.addAction') }}
          </button>
        </div>
        <button class="bd-btn bd-wide" data-cy="bd-add-rule" @click="addRule">
          <Plus :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.newRule') }}
        </button>
        <details class="bd-hp">
          <summary>{{ t('bd.helpTitle') }}</summary>
          <p>{{ t('bd.helpOps') }}</p>
          <p>{{ t('bd.helpFns') }}</p>
          <p>{{ t('bd.helpBuiltins') }}</p>
        </details>
      </template>

      <!-- ASPECTO -->
      <template v-else-if="tab === 'appearance'">
        <section class="bd-sec" data-cy="bd-sec-text">
          <button
            type="button"
            class="bd-sec-h"
            :aria-expanded="sec.text"
            @click="sec.text = !sec.text"
          >
            <span>{{ t('bd.secText') }}</span>
            <small class="bd-sec-s">{{ buttonConfig.label || buttonConfig.textTop || t('bd.emptyKey') }}</small>
            <ChevronDown :size="18" stroke-width="1.75" class="bd-chev" :class="{ open: sec.text }" aria-hidden="true" />
          </button>
          <div v-show="sec.text" class="bd-sec-b">
        <div class="bd-row2">
          <span>{{ t('bd.showTitle') }}</span>
          <label class="bd-sw">
            <input
              type="checkbox"
              :aria-label="t('bd.showTitle')"
              :checked="buttonConfig.showTitle !== false"
              @change="emit('update-field', 'showTitle', ($event.target as HTMLInputElement).checked)"
            />
            <span></span>
          </label>
        </div>

        <div class="bd-fld">
          <label class="bd-lb" for="bd-ftop">{{ t('bd.textTopTitle') }}</label>
          <input
            type="text"
            id="bd-ftop"
            class="bd-inp"
            data-cy="bd-key-toptitle"
            :value="buttonConfig.textTop ?? ''"
            maxlength="40"
            :placeholder="t('bd.textTopPh')"
            spellcheck="false"
            autocomplete="off"
            @input="emit('update-field', 'textTop', ($event.target as HTMLInputElement).value)"
          />
          <p class="bd-hint" style="margin: 4px 0 0">{{ t('bd.textTopHint') }}</p>
        </div>

        <div class="bd-fld">
          <label class="bd-lb" for="bd-fbadge">{{ t('bd.keyBadge') }}</label>
          <input
            type="text"
            id="bd-fbadge"
            class="bd-inp"
            data-cy="bd-key-badge"
            :value="buttonConfig.badge ?? ''"
            maxlength="12"
            :placeholder="t('bd.keyBadgeHint')"
            spellcheck="false"
            autocomplete="off"
            @input="emit('update-field', 'badge', ($event.target as HTMLInputElement).value)"
          />
        </div>

        <div class="bd-fld">
          <label class="bd-lb" for="bd-ffsize">{{ t('bd.fontSizeTitle') }}</label>
          <div class="bd-stp">
            <button
              type="button"
              class="bd-btn"
              data-cy="bd-key-fontsize-dec"
              :aria-label="`${t('bd.fontSizeTitle')}: −`"
              :disabled="(buttonConfig.fontSize ?? 14) <= 8"
              @click="emit('update-field', 'fontSize', clampFs((buttonConfig.fontSize ?? 14) - 1))"
            >−</button>
            <input
              type="range"
              id="bd-ffsize"
              data-cy="bd-key-fontsize"
              :value="buttonConfig.fontSize ?? 14"
              min="8"
              max="48"
              step="1"
              :aria-label="t('bd.fontSizeTitle')"
              @input="emit('update-field', 'fontSize', clampFs(($event.target as HTMLInputElement).value))"
            />
            <button
              type="button"
              class="bd-btn"
              data-cy="bd-key-fontsize-inc"
              :aria-label="`${t('bd.fontSizeTitle')}: +`"
              :disabled="(buttonConfig.fontSize ?? 14) >= 48"
              @click="emit('update-field', 'fontSize', clampFs((buttonConfig.fontSize ?? 14) + 1))"
            >+</button>
            <output class="bd-fs-out">{{ buttonConfig.fontSize ?? 14 }} px</output>
          </div>
        </div>

        <div class="bd-row2">
          <span>{{ t('bd.fontRelief') }}</span>
          <label class="bd-sw">
            <input
              type="checkbox"
              :aria-label="t('bd.fontRelief')"
              data-cy="bd-key-relief"
              :checked="buttonConfig.textRelief === true"
              @change="emit('update-field', 'textRelief', ($event.target as HTMLInputElement).checked)"
            />
            <span></span>
          </label>
        </div>

        <div class="bd-fld">
          <label class="bd-lb" for="bd-fmarquee">{{ t('bd.marqueeSpeedTitle') }}</label>
          <div class="bd-stp">
            <button
              type="button"
              class="bd-btn"
              data-cy="bd-marquee-speed-dec"
              :aria-label="`${t('bd.marqueeSpeedTitle')}: −`"
              :disabled="marqueeSpeedVal <= MARQUEE_MIN"
              @click="emit('update-field', 'marqueeSpeed', clampMarquee(marqueeSpeedVal - 1))"
            >−</button>
            <input
              type="range"
              id="bd-fmarquee"
              data-cy="bd-marquee-speed"
              :value="marqueeSpeedVal"
              :min="MARQUEE_MIN"
              :max="MARQUEE_MAX"
              step="1"
              :aria-label="t('bd.marqueeSpeedTitle')"
              @input="emit('update-field', 'marqueeSpeed', clampMarquee(($event.target as HTMLInputElement).value))"
            />
            <button
              type="button"
              class="bd-btn"
              data-cy="bd-marquee-speed-inc"
              :aria-label="`${t('bd.marqueeSpeedTitle')}: +`"
              :disabled="marqueeSpeedVal >= MARQUEE_MAX"
              @click="emit('update-field', 'marqueeSpeed', clampMarquee(marqueeSpeedVal + 1))"
            >+</button>
            <output class="bd-fs-out">{{ marqueeSpeedVal }} s</output>
          </div>
          <div class="bd-hint" style="display: flex; align-items: center; gap: 8px; margin-top: 4px">
            <span style="flex: 1">{{ t('bd.marqueeSpeedHint') }}</span>
            <button
              v-if="isMarqueeCustom"
              type="button"
              class="bd-btn"
              data-cy="bd-marquee-speed-reset"
              @click="emit('update-field', 'marqueeSpeed', undefined)"
            >{{ t('bd.marqueeSpeedReset') }}</button>
          </div>
        </div>
          </div>
        </section>

        <section class="bd-sec" data-cy="bd-sec-icon">
          <button
            type="button"
            class="bd-sec-h"
            :aria-expanded="sec.icon"
            @click="sec.icon = !sec.icon"
          >
            <span>{{ t('bd.secIconBg') }}</span>
            <small class="bd-sec-s">{{ iconKebab }}</small>
            <ChevronDown :size="18" stroke-width="1.75" class="bd-chev" :class="{ open: sec.icon }" aria-hidden="true" />
          </button>
          <div v-show="sec.icon" class="bd-sec-b">
        <div class="bd-fld" style="margin-top: 12px">
          <span class="bd-lb">{{ t('bd.icon') }}</span>
          <button class="bd-icb" @click="emit('open-icon-picker')">
            <img v-if="previewImage" :src="previewImage" class="bd-ics" alt="" aria-hidden="true" />
            <component v-else-if="iconComponent" :is="iconComponent" :size="24" stroke-width="1.75" aria-hidden="true" />
            <span>{{ iconKebab }}</span>
            <i class="bd-sp"></i>
            {{ t('bd.change') }}
          </button>
          <button v-if="hasKeyImage" class="bd-btn bd-wide" style="margin-top: 8px" @click="emit('clear-image')">
            <Trash2 :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.removeImage') }}
          </button>
        </div>

        <div class="bd-fld">
          <span class="bd-lb">{{ t('bd.iconColor') }}</span>
          <div class="bd-cols">
            <ColorSwatches
              :swatches="SWATCHES"
              :active-index="activeSwatch"
              :custom-hex="iconCustomHex"
              custom-cy="bd-icon-custom-color"
              :custom-label="t('bd.iconCustom')"
              :swatch-label="(i: number) => `Color ${i + 1}`"
              popover-cy="bd-color-icon"
              :popover-color="toColorInput(buttonConfig.textColor)"
              :api-base="props.apiBase"
              @swatch="(i: number) => emit('update-field', 'textColor', SWATCHES[i])"
              @custom="(hex: string) => emit('update-field', 'textColor', hex)"
            />
          </div>
        </div>

        <div class="bd-fld">
          <span class="bd-lb">{{ t('bd.keyBackground') }}</span>
          <div class="bd-cols">
            <ColorSwatches
              :swatches="BG_SWATCHES"
              :active-index="activeBg"
              :custom-hex="bgCustomHex"
              :default-chip="{ active: !buttonConfig.backgroundColor, label: t('bd.keyBackgroundDefault'), cy: 'bd-bg-default' }"
              custom-cy="bd-bg-custom-color"
              :custom-label="t('bd.background')"
              :swatch-label="(i: number) => `${t('bd.background')} ${i + 1}`"
              popover-cy="bd-color-bg"
              :popover-color="toColorInput(buttonConfig.backgroundColor, '#374151')"
              :api-base="props.apiBase"
              @default="emit('update-field', 'backgroundColor', '')"
              @swatch="(i: number) => emit('update-field', 'backgroundColor', BG_SWATCHES[i])"
              @custom="(hex: string) => emit('update-field', 'backgroundColor', hex)"
            />
          </div>
        </div>
          </div>
        </section>

        <section class="bd-sec" data-cy="bd-sec-vars">
          <button
            type="button"
            class="bd-sec-h"
            :aria-expanded="sec.vars"
            @click="sec.vars = !sec.vars"
          >
            <span>{{ t('bd.availVarsTitle') }}</span>
            <small class="bd-sec-s">{{ t('bd.secVarsN', { n: availableVars.length }) }}</small>
            <ChevronDown :size="18" stroke-width="1.75" class="bd-chev" :class="{ open: sec.vars }" aria-hidden="true" />
          </button>
          <div v-show="sec.vars" class="bd-sec-b">
        <h3 class="bd-sh">
          <span>{{ t('bd.availVarsTitle') }}</span>
          <span class="bd-var-legend">
            <span><i class="bd-dot" style="background: #6fcf97"></i>{{ t('bd.availVarKey') }}</span>
            <span><i class="bd-dot" style="background: #82b4ea"></i>{{ t('bd.availVarGlobal') }}</span>
          </span>
        </h3>
        <p class="bd-hint" style="margin: 0 0 8px">{{ t('bd.availVarsHint') }}</p>
        <div v-if="availableVars.length" class="bd-vars-grid" data-cy="bd-available-vars">
          <div
            v-for="v in availableVars"
            :key="v.name"
            class="bd-var-chip"
            :data-scope="v.origin"
            :title="v.origin === 'action' ? `${v.fromAction ?? ''} — ${t('bd.availVarAutoHint')}` : t('bd.availVarEditHint')"
          >
            <span class="bd-dot" :style="{ background: v.origin === 'action' ? '#6fcf97' : '#82b4ea' }"></span>
            <span class="bd-var-name" @click="copyVar(v.name)" :title="t('bd.availVarCopyHint')">{{ copiedVar === v.name ? t('bd.availVarCopied') : v.name }}</span>
            <span v-if="v.origin === 'action'" class="bd-sr">{{ v.fromAction }}</span>
            <template v-if="v.origin === 'action'">
              <span class="bd-var-ro" :title="t('bd.availVarAutoHint')">{{ v.live || t('bd.availVarUnknownShort') }}</span>
            </template>
            <template v-else-if="globalVarType(v.name) === 'bool'">
              <button
                type="button"
                class="bd-var-val-bool"
                :data-val="String(globalVarVal(v.name))"
                :title="t('bd.availVarEditHint')"
                @click="toggleGlobalVar(v.name)"
              >{{ fmtBoolShort(globalVarVal(v.name)) }}</button>
            </template>
            <template v-else-if="globalVarType(v.name) === 'num'">
              <input
                type="number"
                class="bd-var-val-inp"
                :value="globalVarVal(v.name)"
                :aria-label="v.name"
                @input="setGlobalVar(v.name, ($event.target as HTMLInputElement).value)"
              />
            </template>
            <template v-else>
              <input
                type="text"
                class="bd-var-val-inp bd-var-val-txt"
                :value="globalVarVal(v.name)"
                :aria-label="v.name"
                spellcheck="false"
                autocomplete="off"
                @input="setGlobalVar(v.name, ($event.target as HTMLInputElement).value)"
              />
            </template>
            <button
              class="bd-use-mini"
              :data-cy="`bd-avail-use-${v.name}`"
              :title="t('bd.availVarUse')"
              :aria-label="t('bd.availVarUse')"
              @click="useCondFromVar(v)"
            >+</button>
          </div>
        </div>
        <p v-else class="bd-hint" data-cy="bd-available-vars-empty">{{ t('bd.availVarsEmpty') }}</p>
          </div>
        </section>

        <section class="bd-sec" data-cy="bd-sec-looks">
          <button
            type="button"
            class="bd-sec-h"
            :aria-expanded="sec.looks"
            @click="sec.looks = !sec.looks"
          >
            <span>{{ t('bd.looksTitle') }}</span>
            <small class="bd-sec-s">{{ t('bd.secLooksN', { n: lookList.length }) }}</small>
            <ChevronDown :size="18" stroke-width="1.75" class="bd-chev" :class="{ open: sec.looks }" aria-hidden="true" />
          </button>
          <div v-show="sec.looks" class="bd-sec-b">
        <p class="bd-hint" style="margin: 0 0 10px">{{ t('bd.looksHint') }}</p>
        <div v-if="varPresets.length" class="bd-presets" data-cy="bd-presets">
          <p class="bd-hint" style="margin: 0">{{ t('bd.presetHint') }}</p>
          <div v-for="g in varPresets" :key="g.varName" class="bd-preset-row">
            <span class="bd-mono bd-preset-var" :title="g.fromAction">{{ g.varName }}</span>
            <button
              class="bd-btn bd-preset-btn"
              :data-cy="`bd-preset-${g.varName}-on`"
              :title="g.on.cond"
              @click="addPreset(g.on, false)"
            >{{ t(g.on.titleKey) }}</button>
            <button
              class="bd-btn bd-preset-btn"
              :data-cy="`bd-preset-${g.varName}-off`"
              :title="g.off.cond"
              @click="addPreset(g.off, true)"
            >{{ t(g.off.titleKey) }}</button>
          </div>
        </div>
        <div v-for="(l, li) in lookList" :key="li" class="bd-rl" :class="{ 'is-matched': firstMatchedLook === li }">
          <div class="bd-ah">
            <span class="bd-look-pv" :style="lookMiniStyle(li)" aria-hidden="true">
              <component :is="lookIcon(li)" :size="14" stroke-width="2" aria-hidden="true" />
            </span>
            <button type="button" class="bd-look-h" :aria-expanded="isLookOpen(li)" @click="toggleLook(li)">
              <b>{{ t('bd.lookCond') }} {{ li + 1 }}</b>
              <small class="bd-look-sum">{{ condReadable(li) }}</small>
            </button>
            <ChevronDown :size="16" stroke-width="1.75" class="bd-chev" :class="{ open: isLookOpen(li) }" aria-hidden="true" />
            <span class="bd-status-pill" :class="{ active: firstMatchedLook === li }">{{ lookStatusText(li) }}</span>
            <button
              type="button"
              :disabled="li === 0"
              :aria-label="t('bd.lookUp')"
              :title="t('bd.lookUp')"
              :data-cy="`bd-look-up-${li}`"
              @click="moveLook(li, -1)"
            >
              <ChevronUp :size="16" stroke-width="1.75" aria-hidden="true" />
            </button>
            <button
              type="button"
              :disabled="li === lookList.length - 1"
              :aria-label="t('bd.lookDown')"
              :title="t('bd.lookDown')"
              :data-cy="`bd-look-down-${li}`"
              @click="moveLook(li, 1)"
            >
              <ChevronDown :size="16" stroke-width="1.75" aria-hidden="true" />
            </button>
            <button :aria-label="t('bd.delete')" :title="t('bd.delete')" @click="delLook(li)">
              <Trash2 :size="16" stroke-width="1.75" aria-hidden="true" />
            </button>
          </div>
          <div v-show="isLookOpen(li)" class="bd-look-b">
          <div class="bd-cond-builder">
            <template v-if="lookClauses(li) !== null">
              <div
                v-for="(cl, ci) in lookClauses(li) ?? []"
                :key="ci"
                class="bd-clause-row"
              >
                <select
                  class="bd-sel bd-sel-var"
                  :value="cl.name"
                  :aria-label="t('bd.varName')"
                  @change="setClause(li, ci, { name: ($event.target as HTMLSelectElement).value })"
                >
                  <optgroup v-if="keyVarsList.length" :label="t('bd.availVarKey')">
                    <option v-for="v in keyVarsList" :key="v.name" :value="v.name">{{ v.name }}</option>
                  </optgroup>
                  <optgroup v-if="globalVarsList.length" :label="t('bd.availVarGlobal')">
                    <option v-for="v in globalVarsList" :key="v.name" :value="v.name">{{ v.name }}</option>
                  </optgroup>
                </select>
                <select
                  class="bd-sel bd-sel-op"
                  :value="cl.op"
                  aria-label="="
                  @change="setClause(li, ci, { op: ($event.target as HTMLSelectElement).value })"
                >
                  <option v-for="o in condOpsFor(cl.name)" :key="o.v" :value="o.v">{{ o.label }}</option>
                </select>
                <select
                  v-if="condVarType(cl.name) === 'bool'"
                  class="bd-clause-val"
                  :value="cl.val"
                  @change="setClause(li, ci, { val: ($event.target as HTMLSelectElement).value })"
                >
                  <option value="true">{{ t('bd.varTrue') }}</option>
                  <option value="false">{{ t('bd.varFalse') }}</option>
                </select>
                <input
                  v-else
                  class="bd-clause-val"
                  :type="condVarType(cl.name) === 'num' ? 'number' : 'text'"
                  :value="cl.val"
                  :placeholder="t('bd.condValPh')"
                  spellcheck="false"
                  autocomplete="off"
                  @input="setClause(li, ci, { val: ($event.target as HTMLInputElement).value })"
                />
                <button
                  type="button"
                  class="bd-clause-del"
                  :aria-label="t('bd.delete')"
                  :title="t('bd.delete')"
                  :data-cy="`bd-del-clause-${li}-${ci}`"
                  @click="delClause(li, ci)"
                >
                  <Trash2 :size="14" stroke-width="1.75" aria-hidden="true" />
                </button>
              </div>
              <button class="bd-btn bd-wide" :data-cy="`bd-add-clause-${li}`" @click="addClause(li)">
                <Plus :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.addClause') }}
              </button>
            </template>
            <div v-else class="bd-fld">
              <label class="bd-sr" :for="`bd-lc-${li}`">{{ t('bd.ruleIf') }}</label>
              <input
                :id="`bd-lc-${li}`"
                type="text"
                class="bd-inp bd-mono"
                :value="l.cond ?? ''"
                :placeholder="t('bd.ruleCondPh')"
                spellcheck="false"
                autocomplete="off"
                @input="setLook(li, { cond: ($event.target as HTMLInputElement).value })"
              />
            </div>
          </div>
          <p class="bd-cb"><span v-html="condBadge(l.cond ?? '')"></span></p>
          <div class="bd-fld">
            <span class="bd-lb">{{ t('bd.lookOverride') }}</span>
            <div class="bd-ovchips" role="group" :aria-label="t('bd.lookOverride')">
              <button type="button" class="bd-ovchip" :data-cy="`bd-ovchip-t-${li}`" :aria-pressed="lookHas(li, 't')" @click="toggleLookOv(li, 't')">{{ t('bd.keyTitle') }}</button>
              <button type="button" class="bd-ovchip" :data-cy="`bd-ovchip-tt-${li}`" :aria-pressed="lookHas(li, 'tt')" @click="toggleLookOv(li, 'tt')">{{ t('bd.textTopTitle') }}</button>
              <button type="button" class="bd-ovchip" :data-cy="`bd-ovchip-i-${li}`" :aria-pressed="lookHas(li, 'i')" @click="toggleLookOv(li, 'i')">{{ t('bd.icon') }}</button>
              <button type="button" class="bd-ovchip" :data-cy="`bd-ovchip-fs-${li}`" :aria-pressed="lookHas(li, 'fs')" @click="toggleLookOv(li, 'fs')">{{ t('bd.fontSizeTitle') }}</button>
              <button type="button" class="bd-ovchip" :data-cy="`bd-ovchip-sh-${li}`" :aria-pressed="lookHas(li, 'sh')" @click="toggleLookOv(li, 'sh')">{{ t('bd.fontRelief') }}</button>
              <button type="button" class="bd-ovchip" :data-cy="`bd-ovchip-c-${li}`" :aria-pressed="lookHas(li, 'c')" @click="toggleLookOv(li, 'c')">{{ t('bd.iconColor') }}</button>
              <button type="button" class="bd-ovchip" :data-cy="`bd-ovchip-bg-${li}`" :aria-pressed="lookHas(li, 'bg')" @click="toggleLookOv(li, 'bg')">{{ t('bd.background') }}</button>
            </div>
            <p class="bd-hint">{{ t('bd.lookInheritHint') }}</p>
          </div>
          <div v-if="lookHas(li, 't')" class="bd-fld">
            <label class="bd-lb" :for="`bd-lt-${li}`">{{ t('bd.keyTitle') }}</label>
            <input
              :id="`bd-lt-${li}`"
              type="text"
              class="bd-inp"
              :value="l.t ?? ''"
              :placeholder="t('bd.lookTitlePh')"
              :aria-label="t('bd.keyTitle')"
              @input="setLook(li, { t: ($event.target as HTMLInputElement).value })"
            />
          </div>
          <div v-if="lookHas(li, 'i')" class="bd-fld">
            <span class="bd-lb">{{ t('bd.icon') }}</span>
            <button class="bd-btn" @click="emit('open-look-icon', li)">
              <component :is="lookIcon(li)" :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.icon') }}â€¦
            </button>
          </div>
          <div v-if="lookHas(li, 'tt')" class="bd-fld" style="margin-top: 8px">
            <label class="bd-lb" :for="`bd-ltt-${li}`">{{ t('bd.textTopTitle') }}</label>
            <input
              :id="`bd-ltt-${li}`"
              type="text"
              class="bd-inp"
              :value="(l as any).tt ?? ''"
              :placeholder="t('bd.lookTopPh')"
              :aria-label="t('bd.textTopTitle')"
              spellcheck="false"
              autocomplete="off"
              @input="setLook(li, { tt: ($event.target as HTMLInputElement).value || undefined })"
            />
          </div>
          <div v-if="lookHas(li, 'fs') || lookHas(li, 'sh')" class="bd-rg3" style="margin-top: 8px">
            <template v-if="lookHas(li, 'fs')">
            <label class="bd-lb" :for="`bd-lfs-${li}`" style="margin: 0">{{ t('bd.fontSizeTitle') }}</label>
            <input
              :id="`bd-lfs-${li}`"
              type="number"
              class="bd-inp"
              :value="(l as any).fs ?? ''"
              :placeholder="t('bd.fontSizeInherit')"
              min="8"
              max="48"
              step="1"
              style="width: 110px"
              :aria-label="t('bd.fontSizeTitle')"
              @input="setLookFs(li, ($event.target as HTMLInputElement).value)"
            />
            </template>
            <template v-if="lookHas(li, 'sh')">
            <label class="bd-lb" :for="`bd-lsh-${li}`" style="margin: 0">{{ t('bd.fontRelief') }}</label>
            <select
              :id="`bd-lsh-${li}`"
              class="bd-inp"
              :value="lookShVal(li)"
              :aria-label="t('bd.fontRelief')"
              @change="setLookSh(li, ($event.target as HTMLSelectElement).value)"
            >
              <option value="">{{ t('bd.reliefInherit') }}</option>
              <option value="on">{{ t('bd.reliefOn') }}</option>
              <option value="off">{{ t('bd.reliefOff') }}</option>
            </select>
            </template>
          </div>
          <div v-if="lookHas(li, 'c')" class="bd-cols" style="margin-bottom: 12px" role="group" :aria-label="t('bd.iconColor')">
            <ColorSwatches
              :swatches="SWATCHES"
              :active-index="typeof lookList[li]?.c === 'number' ? (lookList[li].c as number) : -1"
              :custom-hex="lookHex(lookList[li]?.c)"
              :custom-cy="`bd-look-custom-color-${li}`"
              :custom-label="t('bd.iconCustom')"
              :swatch-label="(i: number) => `Color ${i + 1}`"
              :popover-cy="`bd-look-color-${li}`"
              :popover-color="lookCustomColor(li)"
              :api-base="props.apiBase"
              @swatch="(i: number) => setLook(li, { c: lookList[li]?.c === i ? null : i })"
              @custom="(hex: string) => setLook(li, { c: hex })"
            />
          </div>
          <div v-if="lookHas(li, 'bg')" class="bd-cols" role="group" :aria-label="t('bd.keyBackground')">
            <ColorSwatches
              :swatches="LOOK_BGS.map((h) => h ?? '')"
              :active-index="typeof lookList[li]?.bg === 'number' ? (lookList[li].bg as number) : -1"
              :custom-hex="lookHex(lookList[li]?.bg)"
              :custom-cy="`bd-look-custom-bg-${li}`"
              :custom-label="t('bd.background')"
              :swatch-label="(i: number) => `${t('bd.background')} ${i + 1}`"
              :popover-cy="`bd-look-bg-${li}`"
              :popover-color="lookCustomBg(li)"
              :api-base="props.apiBase"
              @swatch="(i: number) => setLook(li, { bg: i === 0 ? '#2d3036' : i })"
              @custom="(hex: string) => setLook(li, { bg: hex })"
            />
          </div>
          </div>
        </div>
        <button class="bd-btn bd-wide" data-cy="bd-add-look" @click="addLook">
          <Plus :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.addLook') }}
        </button>
          </div>
        </section>
      </template>
    </div>

    <div class="bd-ifoot">
      <button class="bd-btn bd-pri" data-cy="bd-test-key" :disabled="!hasButton" @click="emit('test')">{{ t('bd.pressKey') }}</button>
      <button class="bd-btn" :disabled="!hasButton" @click="emit('export-key')">
        <FileUp :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.exportKey') }}
      </button>
      <button class="bd-btn" @click="emit('import-key')">
        <FileDown :size="16" stroke-width="1.75" aria-hidden="true" />{{ t('bd.importKey') }}
      </button>
    </div>

    <ContextMenu
      :show="actionMenu.show"
      :x="actionMenu.x"
      :y="actionMenu.y"
      :items="actionMenuItems"
      @item-click="onActionMenuItem"
      @close="actionMenu.show = false"
    />
  </template>
</template>

<script setup lang="ts">
import { computed, ref, watch, nextTick, onMounted, onUnmounted } from 'vue'
import { ChevronUp, ChevronDown, ChevronLeft, ChevronRight, Plus, GripVertical, Ellipsis, Play, Pause, Copy, CopyPlus, ClipboardPaste, Undo2, Redo2, FileUp, FileDown, Trash2, ImagePlus, Zap, ScrollText } from 'lucide-vue-next'
import { Swiper, SwiperSlide } from 'swiper/vue'
import type { Swiper as SwiperCore } from 'swiper'
import 'swiper/css'
import type { Swapy } from 'swapy'
import { dynamicIcon } from '../../composables/useDynamicIcon'
import ActionCard from './ActionCard.vue'
import ColorSwatches from './ColorSwatches.vue'
import ContextMenu from '../ContextMenu.vue'
import { useI18nStore } from '../../composables/useI18n'
import {
  normalizePressActions,
  setActionsForKind,
  type PressKind,
} from '../../composables/usePressActions'
import { ev, fmt, intp, usedVarNames } from '../../composables/useExpressions'
import { vars, getVar, getEnv, setVarValue, displayTick, pushVarToDaemon } from '../../composables/useVars'
import { availableVarsOf, presetsFor, resolvePresetLook, markLookManual, type VarStatePreset } from '../../composables/useExposedVariables'
import { assetUrl, isAssetRef } from '../../composables/useKeyShare'
import { DEFAULT_MARQUEE_SPEED, MARQUEE_MAX, MARQUEE_MIN, clampMarqueeSpeed } from '../../composables/useMarquee'
import { isButtonDisabled } from '../../utils/buttonState'
import { fetchButtonLogs, summarizeButtonStats, type ButtonStatSummary } from '../../composables/useButtonStats'

const { t } = useI18nStore()

const SWATCHES = ['#e8e9eb', '#e8b04e', '#86cba5', '#82b4ea', '#ec8e7f', '#c7a6e0']
const BG_SWATCHES = ['#374151', '#5a2b2b', '#2b5a3a', '#2b3f5a', '#5a4a24', '#4b315e']
const LOOK_BGS: Array<string | null> = [null, '#5a2b2b', '#2b5a3a', '#2b3f5a', '#5a4a24', '#4b315e']

interface Props {
  mode: 'edit' | 'use'
  selectedPosition: number | null
  hasButton: boolean
  row: number
  col: number
  buttonConfig: any
  plugins: any[]
  availablePages: Array<{ id: string; name: string }>
  profileName?: string
  pageName?: string
  /** Base de la API (puerto 3001): los assets `/assets/…` cuelgan de ahí. */
  apiBase?: string
  /** Id del botón seleccionado (para las estadísticas de uso). */
  buttonId?: string | null
  /** Hay historia para deshacer/rehacer en la tecla seleccionada. */
  canUndo?: boolean
  canRedo?: boolean
}

interface Emits {
  (e: 'update-field', key: string, value: any): void
  (e: 'update-action-param', index: number, paramKey: string, value: any): void
  (e: 'remove-action', index: number): void
  (e: 'reorder-actions', newOrderedActions: any[]): void
  (e: 'focus-library'): void
  (e: 'open-palette', path: string): void
  (e: 'test'): void
  /** Probar una sola fila (kind = pressTab o `r{i}.then|else`). */
  (e: 'test-action', kind: string, index: number): void
  (e: 'clear'): void
  (e: 'export-key'): void
  (e: 'import-key'): void
  (e: 'open-icon-picker'): void
  (e: 'open-look-icon', index: number): void
  (e: 'clear-image'): void
  (e: 'action-drop-selected', actionType: string, kind?: PressKind): void
  (e: 'view-logs'): void
  (e: 'toggle-disabled'): void
  (e: 'copy-key'): void
  (e: 'paste-key'): void
  (e: 'duplicate-key'): void
  (e: 'undo'): void
  (e: 'redo'): void
  (e: 'action-logs', payload: { kind: string; index: number; actionType: string }): void
  (e: 'open-plugin-settings', pluginId: string): void
}

const props = withDefaults(defineProps<Props>(), { profileName: '', pageName: '', apiBase: '', canUndo: false, canRedo: false, buttonId: null })
const emit = defineEmits<Emits>()

const tab = ref<'actions' | 'rules' | 'appearance'>('actions')
/** Secciones plegables de la pestaña Aspecto (Variables conserva su interior). */
const sec = ref({ text: true, icon: true, vars: false, looks: true })
/** Tamaño de fuente saneado (8–48). */
const clampFs = (n: unknown): number => {
  const x = Math.round(Number(n))
  return Number.isFinite(x) ? Math.min(48, Math.max(8, x)) : 14
}
/** Velocidad del marquee (2–30 s por vuelta; defecto 8). Solo aplica si el texto desborda. */
const MARQUEE_DEFAULT = DEFAULT_MARQUEE_SPEED
const clampMarquee = (n: unknown): number => clampMarqueeSpeed(n, MARQUEE_DEFAULT)
/** Velocidad efectiva (con defecto) para pintar el control. */
const marqueeSpeedVal = computed(() => {
  const v = Number((props.buttonConfig as any)?.marqueeSpeed)
  return Number.isFinite(v) ? clampMarquee(v) : MARQUEE_DEFAULT
})
const isMarqueeCustom = computed(() => {
  const v = (props.buttonConfig as any)?.marqueeSpeed
  return v !== undefined && v !== null && String(v) !== ''
})
// Subtab por tipo de pulsación dentro de Acciones.
const pressKinds: PressKind[] = ['click', 'double', 'triple', 'long', 'press', 'release']
const pressKindLabel: Record<PressKind, string> = {
  click: 'bd.pressClick',
  double: 'bd.pressDouble',
  triple: 'bd.pressTriple',
  long: 'bd.pressLong',
  press: 'bd.pressPress',
  release: 'bd.pressRelease',
}
/** Concise moment-of-fire tooltips: layout only, no behavior change.
 * click = full tap (down+up); press = key-down moment; release = key-up. */
const pressKindTip: Record<PressKind, string> = {
  click: 'bd.pressTipClick',
  double: 'bd.pressTipDouble',
  triple: 'bd.pressTipTriple',
  long: 'bd.pressTipLong',
  press: 'bd.pressTipPress',
  release: 'bd.pressTipRelease',
}
/** Press-kind strip pager (Swiper): one row of 6 tabs with snap paging.
 *  The border lives on the Swiper container (which never scrolls), so paging
 *  never repaints it and no seam renders where tabs meet. Arrows keep their
 *  28px slot with visibility (not display) so show/hide never shifts layout.
 *
 *  Lock state is measured, not taken from Swiper: with `slidesPerView:
 *  'auto'` Swiper's own `isLocked` (`snapGrid.length === 1`) never engages,
 *  so arrows would stay enabled even when everything fits. Instead the strip
 *  is locked when the natural slide widths fit the container; the `is-fit`
 *  class then stretches slides to fill the full width. */
const kindsSwiper = ref<SwiperCore | null>(null)
const kindsRoot = ref<HTMLElement | null>(null)
const kindsCanPrev = ref(false)
const kindsCanNext = ref(false)
/** Honor reduced motion: instant slides instead of the 220 ms animation. */
const kindsInstant = ref(false)
if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
  try {
    kindsInstant.value = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    kindsInstant.value = false
  }
}
const onKindsSwiper = (sw: SwiperCore) => {
  kindsSwiper.value = sw
  startKindsObservers()
  syncKindsNav(sw)
}
const kindsContentWidth = (s: SwiperCore): number | null => {
  // Live layout first: always fresh (action counts change tab widths) and
  // immune to Swiper's cached grids. Falls back to those grids when the
  // strip has no layout (jsdom tests, hidden tab).
  const root = kindsRoot.value
  if (root && typeof root.querySelectorAll === 'function') {
    const slides = root.querySelectorAll('.bd-kinds-slide')
    if (slides.length) {
      const gap = Number(s.params?.spaceBetween ?? 0) || 0
      let total = 0
      let measured = 0
      slides.forEach((sl) => {
        const w = (sl as HTMLElement).offsetWidth || 0
        if (w > 0) measured += 1
        total += w
      })
      if (measured > 0) return total + gap * (slides.length - 1)
    }
  }
  const sizes = (s as { slidesSizesGrid?: unknown }).slidesSizesGrid
  if (!Array.isArray(sizes) || !sizes.length) return null
  const gap = Number(s.params?.spaceBetween ?? 0) || 0
  return sizes.reduce((n: number, w: unknown) => n + (Number(w) || 0), 0) + gap * (sizes.length - 1)
}
const kindsStripWidth = (s: SwiperCore): number => {
  const el = s.el as HTMLElement | undefined
  if (el && typeof el.clientWidth === 'number' && el.clientWidth > 0) return el.clientWidth
  return Number(s.size ?? 0) || 0
}
/** Keep arrow state fresh without re-entering Swiper: a ResizeObserver on
 *  the strip (drawer/layout changes) and a MutationObserver on the strip
 *  subtree (counts/labels change tab widths). Both only call syncKindsNav,
 *  which toggles a class at most once per state change — no update() calls,
 *  so there is no feedback loop. Attribute mutations are not observed, so
 *  the is-fit toggle itself never retriggers. */
let kindsRO: ResizeObserver | null = null
let kindsMO: MutationObserver | null = null
const stopKindsObservers = () => {
  kindsRO?.disconnect()
  kindsRO = null
  kindsMO?.disconnect()
  kindsMO = null
}
const startKindsObservers = () => {
  stopKindsObservers()
  const el = kindsSwiper.value?.el as HTMLElement | undefined
  if (typeof ResizeObserver !== 'undefined' && el) {
    kindsRO = new ResizeObserver(() => syncKindsNav())
    kindsRO.observe(el)
  }
  if (typeof MutationObserver !== 'undefined' && kindsRoot.value) {
    kindsMO = new MutationObserver(() => syncKindsNav())
    kindsMO.observe(kindsRoot.value, { childList: true, subtree: true, characterData: true })
  }
}
const syncKindsNav = (sw?: SwiperCore | unknown) => {
  const s = (sw as SwiperCore | undefined) ?? kindsSwiper.value
  if (!s) {
    kindsCanPrev.value = false
    kindsCanNext.value = false
    return
  }
  const content = kindsContentWidth(s)
  const size = kindsStripWidth(s)
  const el = s.el as HTMLElement | undefined
  // Locked when every tab fits (1px tolerance for subpixel rounding).
  // Note: no swiper.update() here — syncKindsNav runs inside Swiper's own
  // events (slideChange/reachBeginning/reachEnd/fromEdge/lock/unlock/resize)
  // and re-entering update() flaps the strip into a resize loop. The fill
  // is pure CSS (is-fit); Swiper refreshes its own grids on container
  // resizes and tab switches (see the tab watcher).
  const locked = content !== null && content <= size + 1
  if (el && el.classList.contains('is-fit') !== locked) {
    el.classList.toggle('is-fit', locked)
  }
  const isFit = el ? el.classList.contains('is-fit') : locked
  if (content === null || isFit) {
    kindsCanPrev.value = false
    kindsCanNext.value = false
    return
  }
  kindsCanPrev.value = !s.isBeginning
  kindsCanNext.value = !s.isEnd
}
const slideKinds = (dir: 1 | -1) => {
  const s = kindsSwiper.value
  if (!s) return
  if (dir < 0) s.slidePrev()
  else s.slideNext()
}
const kindIndex = (kind: PressKind): number => pressKinds.indexOf(kind)
const revealKind = (kind: PressKind) => {
  const s = kindsSwiper.value
  const i = kindIndex(kind)
  if (s && typeof s.slideTo === 'function' && i >= 0) {
    s.slideTo(i, kindsInstant.value ? 0 : 220)
    return
  }
  const scope: ParentNode | null = kindsRoot.value ?? (typeof document !== 'undefined' ? document : null)
  const btn = scope?.querySelector?.(`[data-cy="bd-press-kind-${kind}"]`)
  if (btn instanceof HTMLElement && typeof btn.scrollIntoView === 'function') {
    btn.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
}
/** Arrow-key travel across press-kind tabs: arrows move focus and selection
 *  together, Home/End jump to the ends. Tab order itself stays native so
 *  keyboard users can always Tab into and out of the strip. */
const onKindKey = (e: KeyboardEvent, kind: PressKind) => {
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== 'Home' && e.key !== 'End') return
  e.preventDefault()
  const i = kindIndex(kind)
  let next = i
  if (e.key === 'ArrowRight') next = (i + 1) % pressKinds.length
  else if (e.key === 'ArrowLeft') next = (i - 1 + pressKinds.length) % pressKinds.length
  else if (e.key === 'Home') next = 0
  else next = pressKinds.length - 1
  pressTab.value = pressKinds[next]
  void nextTick(() => {
    const scope: ParentNode | null = kindsRoot.value ?? (typeof document !== 'undefined' ? document : null)
    const btn = scope?.querySelector?.(`[data-cy="bd-press-kind-${pressKinds[next]}"]`)
    if (btn instanceof HTMLElement) btn.focus()
  })
}
/** Mantenimiento: tecla desactivada sin borrar (dry-run reversible). */
const isDisabled = computed(() => isButtonDisabled(props.buttonConfig))
/** Estadísticas de uso (press logs existentes): ayuda, no telemetría. */
const keyStats = ref<ButtonStatSummary | null>(null)
const loadKeyStats = async () => {
  keyStats.value = null
  const id = props.buttonId
  if (!id || !props.apiBase) return
  try {
    keyStats.value = summarizeButtonStats(await fetchButtonLogs(props.apiBase, id, 100))
  } catch {
    keyStats.value = null
  }
}
watch(
  () => props.buttonId,
  () => {
    void loadKeyStats()
  },
  { immediate: true },
)
const statsFailing = computed(() => (keyStats.value?.errorRate ?? 0) >= 0.2 && (keyStats.value?.presses ?? 0) >= 3)
const statsText = computed(() => {
  const s = keyStats.value
  if (!s) return ''
  const pct = Math.round(s.errorRate * 100)
  const when = typeof s.lastRun === 'number' ? new Date(s.lastRun).toLocaleString() : '—'
  const base = t('bd.keyStatsSummary', { presses: s.presses, when, pct })
  if (s.worst) return `${t('bd.keyStatsFailing', { pct, type: s.worst.type })} ${base}`
  return base
})
const pressTab = ref<PressKind>('click')
/** Listas normalizadas (click migra de `actions[]` legacy en lectura). */
const pressLists = computed(() => normalizePressActions(props.buttonConfig))
const pressList = computed<any[]>(() =>
  pressTab.value === 'click' ? asList(props.buttonConfig?.actions) : pressLists.value[pressTab.value]
)
const pressCount = (k: PressKind): number =>
  k === 'click' ? asList(props.buttonConfig?.actions).length : pressLists.value[k].length
/** Escribe la lista del subtab activo (click espeja a `actions[]`). */
const setPressList = (list: any[]) => {
  const next = setActionsForKind(props.buttonConfig, pressTab.value, list)
  emit('update-field', 'pressActions', next.pressActions)
  if (pressTab.value === 'click') emit('update-field', 'actions', next.actions)
}
const rmPressAction = (i: number) => setPressList(pressList.value.filter((_, j) => j !== i))
/** On/off por fila (`enabled !== false`): se persiste en la acción y lo
 *  honran el motor web y el daemon al ejecutar (ver informe). */
const togglePressEnabled = (i: number) => {
  const list = [...pressList.value]
  if (!list[i]) return
  const cur = (list[i] as any)?.enabled !== false
  list[i] = { ...list[i], enabled: cur ? false : true }
  setPressList(list)
}
const toggleRuleEnabled = (ri: number, side: 'then' | 'else', i: number) => {
  const next = [...ruleList.value]
  const cur = Array.isArray(next[ri]?.[side]) ? [...next[ri][side]] : []
  if (!cur[i]) return
  const isOn = (cur[i] as any)?.enabled !== false
  cur[i] = { ...cur[i], enabled: isOn ? false : true }
  next[ri] = { ...next[ri], [side]: cur }
  setRules(next)
}
const updPressParam = (i: number, k: string, v: any) => {
  const list = [...pressList.value]
  list[i] = { ...list[i], parameters: { ...(list[i]?.parameters ?? {}), [k]: v } }
  setPressList(list)
}
/** Variante atómica (SchemaForm): aplica el objeto completo en una sola
 * escritura para no pisarse con lecturas rancias entre eventos. */
const updPressParams = (i: number, params: Record<string, any>) => {
  const list = [...pressList.value]
  list[i] = { ...list[i], parameters: { ...(list[i]?.parameters ?? {}), ...(params ?? {}) } }
  setPressList(list)
}
// Sin tecla no hay reglas/aspecto que mostrar: volver a acciones evita
// que las pestaÃ±as parezcan "no clicables" (mismo empty-state en todas).
watch(
  () => props.hasButton,
  (v) => {
    if (!v) tab.value = 'actions'
  }
)
/** Lista segura para ramas entonces/si-no corruptas (no-array). */
const asList = (v: unknown): any[] => (Array.isArray(v) ? v : [])
const menuOpen = ref(false)
const menuBtn = ref<HTMLElement | null>(null)
const dragOver = ref(false)

const actionsList = ref<HTMLElement | null>(null)
let swapyInstance: Swapy | null = null
let swapping = false
let orderBeforeSwap: string[] = []

const actionKey = (action: any, i: number) => String(action?.id ?? i)
const ruleList = computed<any[]>(() => {
  const r = props.buttonConfig?.rules
  return Array.isArray(r) ? r.filter((x) => x && typeof x === 'object') : []
})
const lookList = computed<any[]>(() => {
  const l = props.buttonConfig?.looks
  return Array.isArray(l) ? l.filter((x) => x && typeof x === 'object') : []
})
const varList = computed(() => vars.value)
/** Incorporadas de tiempo: solo entonces el badge depende del tick de 1 s. */
const BADGE_TIME_RE = /(^|[^\p{L}\p{N}_])(hora|minuto|segundo|dia)(?![\p{L}\p{N}_])/u
/** Badge "condiciÃ³n ahora: â€¦" memoizado por (cond + valores de vars usadas + tick si usa tiempo).
 *  Sin cachÃ©, cada render reevaluaba ev() por cada regla y look, y el tick
 *  suscribÃ­a todo el inspector al temporizador aunque nada fuese dinÃ¡mico. */
const badgeCache = new Map<string, string>()
const badgeKeyOf = (s: string): string => {
  const used = usedVarNames(s, vars.value.map((v) => v.n))
  // Leer el tick solo si hace falta: si no, este render no se suscribe al
  // temporizador y el v-html no se recalcula cada segundo.
  let key = BADGE_TIME_RE.test(s) ? `${s}\n#${displayTick.value}\n` : `${s}\n#\n`
  for (const n of used) key += `${n}=${String(getVar(n)?.v ?? '')};`
  return key
}

const condBadge = (src: unknown): string => {
  const s = String(src ?? '')
  if (!s.trim()) return esc(t('bd.condAlways'))
  const key = badgeKeyOf(s)
  const hit = badgeCache.get(key)
  if (hit !== undefined) return hit
  let out: string
  try {
    out = `${esc(t('bd.condNow'))}: <b>${esc(fmt(ev(s, getEnv(props.profileName, props.pageName))))}<\/b>`
  } catch (e: any) {
    out = `<span class="bd-err">${esc(e?.message ?? String(e))}<\/span>`
  }
  badgeCache.set(key, out)
  if (badgeCache.size > 200) badgeCache.clear()
  return out
}
const esc = (s: string) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string))

const destroySwapy = () => {
  swapyInstance?.destroy()
  swapyInstance = null
}

const initSwapy = async () => {
  await nextTick()
  destroySwapy()
  if (tab.value !== 'actions') return
  if (!actionsList.value || !(props.buttonConfig?.actions?.length > 0)) return
  // Import dinÃ¡mico: fuera del chunk inicial (ver StageBoard).
  try {
    const { createSwapy } = await import('swapy')
    // La pestaÃ±a o la lista pueden haber cambiado mientras se cargaba.
    if (tab.value !== 'actions' || !actionsList.value) return
    if (!(props.buttonConfig?.actions?.length > 0)) return
    swapyInstance = createSwapy(actionsList.value, { animation: 'dynamic' })
    swapyInstance.onSwapStart(() => {
      swapping = true
      orderBeforeSwap = pressList.value.map(actionKey)
    })
    swapyInstance.onSwapEnd((event: any) => {
      const map = event.slotItemMap
      if (!map) {
        swapping = false
        return
      }
      let itemIds: string[] = []
      if (map.asObject) {
        itemIds = (Object.values(map.asObject).filter(Boolean) as string[]).map((s) =>
          String(s).replace(/^item-/, '')
        )
      } else if (Array.isArray(map.asArray)) {
        itemIds = map.asArray
          .filter((x: any) => x?.itemId)
          .map((x: any) => String(x.itemId).replace(/^item-/, ''))
      }
      const actions = pressList.value
      const reordered = itemIds
        .map((k) => actions.find((a: any, i: number) => actionKey(a, i) === k))
        .filter(Boolean)
      const changed =
        reordered.length === actions.length &&
        itemIds.some((k, index) => k !== orderBeforeSwap[index])
      if (changed) {
        if (pressTab.value === 'click') emit('reorder-actions', reordered)
        else setPressList(reordered)
      }
    setTimeout(() => {
      swapping = false
      orderBeforeSwap = []
    }, 100)
    })
  } catch (e) {
    console.error('[swapy] initSwapy failed:', e)
    swapyInstance = null
  }
}

const onGlobalDragStart = (event: DragEvent) => {
  if (event.dataTransfer?.types.includes('application/json')) {
    dragOver.value = false
    swapyInstance?.enable(false)
  }
}
const onGlobalDragEnd = () => {
  swapyInstance?.enable(true)
}

watch(
  () => (tab.value === 'actions' ? pressList.value.length : 0),
  async (len) => {
    if (swapping) return
    if (len > 0 && tab.value === 'actions') await initSwapy()
    else destroySwapy()
  }
)
watch(pressTab, async (kind) => {
  await initSwapy()
  await nextTick()
  revealKind(kind)
  syncKindsNav()
})
watch(() => props.selectedPosition, async () => {
  await initSwapy()
})
watch(tab, async () => {
  await initSwapy()
  await nextTick()
  kindsSwiper.value?.update()
  syncKindsNav()
})

onMounted(() => {
  initSwapy()
  document.addEventListener('dragstart', onGlobalDragStart)
  document.addEventListener('dragend', onGlobalDragEnd)
  document.addEventListener('click', onDocClick)
  startKindsObservers()
  void nextTick(() => {
    kindsSwiper.value?.update()
    syncKindsNav()
  })
})
onUnmounted(() => {
  destroySwapy()
  document.removeEventListener('dragstart', onGlobalDragStart)
  document.removeEventListener('dragend', onGlobalDragEnd)
  document.removeEventListener('click', onDocClick)
  stopKindsObservers()
  kindsSwiper.value = null
})

const onDocClick = (e: MouseEvent) => {
  if (menuOpen.value && !(e.target as HTMLElement).closest?.('.bd-menu') && e.target !== menuBtn.value && !menuBtn.value?.contains(e.target as Node)) {
    menuOpen.value = false
  }
}

const execMode = computed(() => props.buttonConfig?.mode ?? 'seq')

const activeSwatch = computed(() => {
  const cur = String(props.buttonConfig?.textColor ?? '').toLowerCase()
  return SWATCHES.indexOf(cur)
})
const activeBg = computed(() => {
  const cur = String(props.buttonConfig?.backgroundColor ?? '').toLowerCase()
  return BG_SWATCHES.findIndex((h) => h.toLowerCase() === cur)
})
/** Custom `#rrggbb` on the base fields (a palette hit or empty = not custom). */
const customHexOf = (v: unknown, palette: string[]): string | null => {
  const n = typeof v === 'string' ? v.trim().toLowerCase() : ''
  if (!/^#[0-9a-f]{6}$/.test(n)) return null
  return palette.some((h) => h.toLowerCase() === n) ? null : n
}
const iconCustomHex = computed(() => customHexOf(props.buttonConfig?.textColor, SWATCHES))
const bgCustomHex = computed(() => customHexOf(props.buttonConfig?.backgroundColor, BG_SWATCHES))
const toColorInput = (v: any, fallback = '#e8e9eb') => {
  if (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v)) return v
  return fallback
}
/** Color libre `#rrggbb` en un look (frente a índice de paleta). */
const lookHex = (v: unknown): string | null =>
  (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v : null)
const lookCustomColor = (li: number): string => lookHex(lookList.value[li]?.c) ?? '#e8e9eb'
const lookCustomBg = (li: number): string => lookHex(lookList.value[li]?.bg) ?? '#374151'

const iconComponent = computed(() => {
  const name = props.buttonConfig?.icon
  return typeof name === 'string' && name ? dynamicIcon(name) : null
})
const iconKebab = computed(() => {
  const name: string = String(props.buttonConfig?.icon ?? '')
  return name.replace(/([a-z])([A-Z0-9])/g, '$1-$2').toLowerCase()
})

/** Vista previa con apariencia condicional aplicada. */
const preview = computed(() => {
  const rawStatic = props.buttonConfig ?? {}
  const rawLooks = Array.isArray(rawStatic.looks) ? rawStatic.looks : []
  const previewStatic =
    !rawLooks.some((l: any) => String(l?.cond ?? '').trim()) &&
    !/\{\{/.test(String(rawStatic.label ?? ''))
  try {
    // Solo suscribirse al tick si hay looks con condiciÃ³n o {{}} en el tÃ­tulo;
    // si no, la vista previa estÃ¡tica no se recalcula cada segundo.
    if (!previewStatic) void displayTick.value
    const E = getEnv(props.profileName, props.pageName)
    const raw = props.buttonConfig ?? {}
    const looks = Array.isArray(raw.looks) ? raw.looks : []
    const L = looks.find((l: any) => {
      try { return !!(l?.cond && String(l.cond).trim() && ev(String(l.cond), E)) } catch { return false }
    })
    const textColor = typeof raw.textColor === 'string' ? raw.textColor : '#e8e9eb'
    const backgroundColor = typeof raw.backgroundColor === 'string' ? raw.backgroundColor : null
    return {
      label: intp(String(L?.t ?? raw.label ?? ''), E),
      color: lookHex(L?.c) ?? (L && L.c != null && typeof SWATCHES[L.c as number] === 'string' ? SWATCHES[L.c as number] as string : textColor),
      bg: (lookHex(L?.bg) ?? (L && L.bg ? (typeof LOOK_BGS[L.bg as number] === 'string' ? LOOK_BGS[L.bg as number] as string : null) : null) ?? backgroundColor) as string | null,
      iconName: String(L?.i || raw.icon || ''),
      image: typeof raw.iconImage === 'string' ? raw.iconImage : ''
    }
  } catch {
    const raw = props.buttonConfig ?? {}
    return {
      label: String(raw?.label ?? ''),
      color: typeof raw?.textColor === 'string' ? raw.textColor : '#e8e9eb',
      bg: (typeof raw?.backgroundColor === 'string' ? raw.backgroundColor : null) as string | null,
      iconName: String(raw?.icon ?? ''),
      image: typeof raw?.iconImage === 'string' ? raw.iconImage : ''
    }
  }
})
const previewImage = computed(() => {
  const rel = String((preview.value as any).image ?? '')
  return isAssetRef(rel) ? assetUrl(props.apiBase, rel) : ''
})
const hasKeyImage = computed(() => previewImage.value !== '')
const previewIcon = computed(() => {
  const n = (preview.value as any).iconName
  return n ? dynamicIcon(n) : null
})

const setRules = (next: any[]) => emit('update-field', 'rules', next)
const setRule = (ri: number, patch: Record<string, any>) => {
  const next = [...ruleList.value]
  next[ri] = { ...next[ri], ...patch }
  setRules(next)
}
const addRule = () => {
  setRules([...ruleList.value, { id: 'g' + Math.random().toString(36).slice(2, 7), on: true, when: 'press', every: 5, vn: '', cond: '', then: [], else: [] }])
}
const delRule = (ri: number) => setRules(ruleList.value.filter((_, i) => i !== ri))
const updRuleParam = (ri: number, side: 'then' | 'else', i: number, k: string, v: any) => {
  const next = [...ruleList.value]
  const cur = Array.isArray(next[ri]?.[side]) ? next[ri][side] : []
  const list = [...cur]
  list[i] = { ...list[i], parameters: { ...(list[i]?.parameters ?? {}), [k]: v } }
  next[ri] = { ...next[ri], [side]: list }
  setRules(next)
}
/** Variante atómica (SchemaForm): ver updPressParams. */
const updRuleParams = (ri: number, side: 'then' | 'else', i: number, params: Record<string, any>) => {
  const next = [...ruleList.value]
  const cur = Array.isArray(next[ri]?.[side]) ? next[ri][side] : []
  const list = [...cur]
  list[i] = { ...list[i], parameters: { ...(list[i]?.parameters ?? {}), ...(params ?? {}) } }
  next[ri] = { ...next[ri], [side]: list }
  setRules(next)
}
const delRuleAction = (ri: number, side: 'then' | 'else', i: number) => {
  const next = [...ruleList.value]
  const cur = Array.isArray(next[ri]?.[side]) ? next[ri][side] : []
  next[ri] = { ...next[ri], [side]: cur.filter((_: any, j: number) => j !== i) }
  setRules(next)
}

const setLooks = (next: any[]) => emit('update-field', 'looks', next)
/** Any content edit makes the look user-owned: pristine auto-seeds lose
 *  their `auto` mark, so later merges never delete or overwrite them. */
const setLook = (li: number, patch: Record<string, any>) => {
  const next = [...lookList.value]
  next[li] = markLookManual({ ...next[li], ...patch })
  setLooks(next)
}
/** Tarjetas de apariencia plegables: estado local (no se persiste). */
const lookOpen = ref<boolean[]>([])
const isLookOpen = (li: number): boolean => lookOpen.value[li] ?? li === 0
const toggleLook = (li: number) => {
  lookOpen.value[li] = !isLookOpen(li)
}
/** Reorder conditions (first match wins). Reorder only: provenance untouched (content unchanged). */
const moveLook = (li: number, dir: -1 | 1) => {
  const j = li + dir
  if (j < 0 || j >= lookList.value.length) return
  const next = [...lookList.value]
  ;[next[li], next[j]] = [next[j], next[li]]
  const open = [...lookOpen.value]
  open[li] = isLookOpen(j)
  open[j] = isLookOpen(li)
  lookOpen.value = open
  setLooks(next)
}
/** Mini vista previa de la tarjeta: colores del look sobre la base. */
const lookMiniStyle = (li: number): Record<string, string> => {
  const l = lookList.value[li] as any
  const fg =
    lookHex(l?.c) ??
    (l?.c != null && typeof SWATCHES[l.c as number] === 'string' ? (SWATCHES[l.c as number] as string) : null) ??
    (typeof props.buttonConfig?.textColor === 'string' ? props.buttonConfig.textColor : '#e8e9eb')
  const bg =
    lookHex(l?.bg) ??
    (l?.bg ? (typeof LOOK_BGS[l.bg as number] === 'string' ? (LOOK_BGS[l.bg as number] as string) : null) : null) ??
    (typeof props.buttonConfig?.backgroundColor === 'string' ? props.buttonConfig.backgroundColor : '')
  const s: Record<string, string> = { color: fg }
  if (bg) s.background = bg
  return s
}
const addLook = () => {
  lookOpen.value = [...lookOpen.value, true]
  setLooks([...lookList.value, { cond: '', t: '', tt: undefined, tb: undefined, i: '', c: null, bg: 0, fs: null, sh: null }])
}
const delLook = (li: number) => {
  lookOpen.value = lookOpen.value.filter((_, i) => i !== li)
  setLooks(lookList.value.filter((_, i) => i !== li))
}
/** Tamaño de fuente del look: vacío = hereda la base. */
const setLookFs = (li: number, raw: unknown) => {
  const s = String(raw ?? '').trim()
  if (!s) { setLook(li, { fs: null }); return }
  const n = Math.min(48, Math.max(8, Math.round(Number(s))))
  setLook(li, { fs: Number.isFinite(n) ? n : null })
}
/** Relieve del look: '' = hereda, 'on'/'off' = override. */
const lookShVal = (li: number): string => {
  const v = (lookList.value[li] as any)?.sh
  return v === true ? 'on' : v === false ? 'off' : ''
}
const setLookSh = (li: number, v: string) => {
  setLook(li, { sh: v === 'on' ? true : v === 'off' ? false : null })
}
/** Cláusula de condición (`nombre op valor`, unidas con `y`). */
interface Clause { name: string; op: string; val: string }
/** Parte `cond` en cláusulas simples; null si es compleja (se edita como texto). */
const parseCondClauses = (cond: unknown): Clause[] | null => {
  const s = String(cond ?? '')
  if (!s.trim()) return []
  if (/{{|}}/.test(s)) return null
  // Corte por `y` de nivel superior (respeta comillas; paréntesis = complejo).
  const parts: string[] = []
  let cur = ''
  let q: string | null = null
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (q) {
      cur += ch
      if (ch === q) q = null
      continue
    }
    if (ch === '"' || ch === "'") { q = ch; cur += ch; continue }
    if (ch === '(' || ch === ')') return null
    if (s.startsWith(' y ', i)) { parts.push(cur); cur = ''; i += 2; continue }
    cur += ch
  }
  parts.push(cur)
  const out: Clause[] = []
  for (const p of parts) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*(==|!=|>=|<=|>|<|contains)?\s*([\s\S]*?)\s*$/.exec(p)
    if (!m || !m[1]) return null
    if (!m[2]) { out.push({ name: m[1], op: '==', val: 'true' }); continue }
    let val = m[3] ?? ''
    const qm = /^(['"])([\s\S]*)\1$/.exec(val)
    if (qm) val = qm[2]
    // El valor no puede esconder otra expresión.
    if (/[()!]/.test(val) || /\s+o\s+/.test(val) || /\s+y\s+/.test(val) || /(==|!=|>=|<=|>|<)/.test(val)) return null
    out.push({ name: m[1], op: m[2], val })
  }
  return out
}
/** ¿El look usa constructor visual (condición vacía o simple)? */
const lookClauses = (li: number): Clause[] | null => parseCondClauses(lookList.value[li]?.cond)
const fmtClauseVal = (val: unknown): string => {
  const s = String(val ?? '')
  if (s === '') return '""'
  if (/\s/.test(s)) return `"${s.replace(/"/g, '')}"`
  return s
}
const serClause = (c: Clause): string => {
  const name = String(c?.name ?? '').trim()
  if (!name) return ''
  let op = String(c?.op ?? '==')
  let val = String(c?.val ?? '')
  if (condVarType(name) === 'bool') {
    if (op !== '==' && op !== '!=') op = '=='
    if (val !== 'true' && val !== 'false') val = 'true'
  }
  if (op === '==' && val === '' && condVarType(name) !== 'bool') return name
  return `${name} ${op} ${fmtClauseVal(val)}`.trim()
}
const serializeClauses = (clauses: Clause[]): string =>
  clauses.map(serClause).filter((s) => s !== '').join(' y ')
const setClause = (li: number, ci: number, patch: Partial<Clause>) => {
  const cls = lookClauses(li)
  if (!cls || !cls[ci]) return
  const next = cls.map((c) => ({ ...c }))
  const name = patch.name ?? next[ci].name
  next[ci] = { ...next[ci], ...patch }
  // Al cambiar de variable, operador/valor acordes a su tipo.
  if (patch.name !== undefined && patch.op === undefined && patch.val === undefined) {
    const t = condVarType(name)
    if (t === 'bool') { next[ci].op = '=='; next[ci].val = 'true' }
    else if (t === 'num') { next[ci].val = '0' }
    else { next[ci].val = '' }
  }
  if (condVarType(next[ci].name) === 'bool' && next[ci].op !== '==' && next[ci].op !== '!=') {
    next[ci].op = '=='
  }
  setLook(li, { cond: serializeClauses(next) })
}
const addClause = (li: number) => {
  const cls = lookClauses(li)
  if (!cls) return
  const fallback = availableVars.value[0]?.name ?? ''
  const t = fallback ? condVarType(fallback) : 'txt'
  setLook(li, {
    cond: serializeClauses([...cls, { name: fallback, op: '==', val: t === 'bool' ? 'true' : t === 'num' ? '0' : '' }]),
  })
}
const delClause = (li: number, ci: number) => {
  const cls = lookClauses(li)
  if (!cls) return
  setLook(li, { cond: serializeClauses(cls.filter((_, i) => i !== ci)) })
}
/** ¿El look sustituye este aspecto sobre la base? (lo que no, se hereda). */
const lookHas = (li: number, k: string): boolean => {
  const l = lookList.value[li] as any
  switch (k) {
    case 't': return typeof l?.t === 'string' && l.t !== ''
    case 'tt': return typeof l?.tt === 'string'
    case 'i': return typeof l?.i === 'string' && l.i !== ''
    case 'fs': return l?.fs != null
    case 'sh': return l?.sh != null
    case 'c': return l?.c != null
    case 'bg': return l?.bg !== undefined && l?.bg !== null && l?.bg !== 0
    default: return false
  }
}
/** Activa el override (copia la base) o lo quita (vuelve a heredar). */
const toggleLookOv = (li: number, k: string) => {
  if (lookHas(li, k)) {
    if (k === 'bg') { setLook(li, { bg: 0 }); return }
    if (k === 'fs' || k === 'sh' || k === 'c') { setLook(li, { [k]: null }); return }
    const next = [...lookList.value]
    const o = { ...(next[li] as any) }
    delete o[k]
    next[li] = markLookManual(o)
    setLooks(next)
    return
  }
  const base = props.buttonConfig as any
  if (k === 't') setLook(li, { t: String(base?.label ?? '') })
  else if (k === 'tt') setLook(li, { tt: String(base?.textTop ?? '') })
  else if (k === 'i') setLook(li, { i: String(base?.icon ?? '') })
  else if (k === 'fs') setLook(li, { fs: clampFs(base?.fontSize ?? 14) })
  else if (k === 'sh') setLook(li, { sh: base?.textRelief === true })
  else if (k === 'c') setLook(li, { c: typeof base?.textColor === 'string' && base.textColor ? base.textColor : 0 })
  else if (k === 'bg') setLook(li, { bg: typeof base?.backgroundColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(base.backgroundColor) ? base.backgroundColor : 1 })
}
const lookIcon = (li: number) => {
  const n = typeof lookList.value[li]?.i === 'string' && lookList.value[li].i
    ? lookList.value[li].i
    : (typeof props.buttonConfig?.icon === 'string' ? props.buttonConfig.icon : '')
  return (n ? dynamicIcon(n) : null) ?? Zap
}

/** Variables disponibles en Aspecto: las que exponen las acciones de esta
 *  tecla (contrato variables/exposed.ts, valor en vivo) + globales. */
const availableVars = computed(() => availableVarsOf(props.buttonConfig))
/** Pares on/off predefinidos para las variables de estado de esta tecla. */
const varPresets = computed(() => presetsFor(props.buttonConfig))
/** Añade un look predefinido (se omite si la condición ya existe). El look
 *  del estado por defecto hereda el icono del botón si el usuario ya lo
 *  personalizó (si no, usa el de la acción). */
const addPreset = (p: VarStatePreset, isOff: boolean) => {
  const resolved = resolvePresetLook(p, isOff, props.buttonConfig, t)
  if (lookList.value.some((l: any) => String(l?.cond ?? '').trim() === resolved.cond)) return
  lookOpen.value = [...lookOpen.value, true]
  setLooks([...lookList.value, resolved])
}
/** Añade una condición `variable` (bool) a la apariencia condicional. */
const useCondFromVar = (v: { name: string; type: string }) => {
  const cond = v.type === 'bool' ? v.name : `${v.name} == ${v.name}`
  if (lookList.value.some((l: any) => String(l?.cond ?? '').trim() === cond)) return
  lookOpen.value = [...lookOpen.value, true]
  setLooks([...lookList.value, { cond, t: '', tt: undefined, tb: undefined, i: '', c: null, bg: 0, fs: null, sh: null }])
}

/** Variables en vivo (rejilla compacta): las de acción son de solo lectura
 *  (las controla la acción automáticamente); las globales se editan aquí. */
const copiedVar = ref<string | null>(null)
let copyTimer: ReturnType<typeof setTimeout> | null = null
const copyVar = (name: string) => {
  const text = `{{${name}}}`
  try {
    void navigator.clipboard?.writeText(text)
  } catch { /* portapapeles no disponible */ }
  copiedVar.value = name
  if (copyTimer) clearTimeout(copyTimer)
  copyTimer = setTimeout(() => { copiedVar.value = null }, 800)
}
const globalVarType = (name: string): string => {
  const v = getVar(name)
  if (v) return v.t
  const avail = availableVarsOf(props.buttonConfig).find((a) => a.name === name)
  return avail?.type === 'bool' ? 'bool' : avail?.type === 'num' ? 'num' : 'txt'
}
const globalVarVal = (name: string): any => getVar(name)?.v ?? ''
const fmtBoolShort = (v: any): string => {
  if (v === true) return t('bd.varTrue')
  if (v === false) return t('bd.varFalse')
  return t('bd.availVarUnknownShort')
}
const toggleGlobalVar = (name: string) => {
  const cur = getVar(name)
  if (!cur) return
  if (cur.t === 'bool') setVarValue(name, !cur.v)
  else if (cur.t === 'num') setVarValue(name, cur.v ? 0 : 1)
  else setVarValue(name, cur.v ? '' : '1')
  // El daemon debe enterarse (hardware + reglas): best-effort por WS.
  pushVarToDaemon(name)
}
const setGlobalVar = (name: string, raw: any) => {
  const cur = getVar(name)
  if (!cur) return
  if (cur.t === 'num') {
    const x = +raw
    setVarValue(name, Number.isFinite(x) ? x : 0)
  } else if (cur.t === 'bool') {
    setVarValue(name, raw === true || raw === 'true' || raw === '1')
  } else {
    setVarValue(name, String(raw ?? ''))
  }
  pushVarToDaemon(name)
}
/** Constructor visual de condiciones (una cláusula por look).
 *  Lee/escribe el mismo `cond` en texto: `nombre`, `nombre == valor`, etc. */
const COND_OPS = [
  { v: '==', label: '=' },
  { v: '!=', label: '≠' },
  { v: '>', label: '>' },
  { v: '>=', label: '≥' },
  { v: '<', label: '<' },
  { v: '<=', label: '≤' },
  { v: 'contains', label: '⊃' },
]
const keyVarsList = computed(() => availableVars.value.filter((v) => v.origin === 'action'))
const globalVarsList = computed(() => availableVars.value.filter((v) => v.origin !== 'action'))
const condVarType = (name: string): string => {
  const avail = availableVars.value.find((v) => v.name === name)
  if (avail) return avail.type === 'bool' ? 'bool' : avail.type === 'num' ? 'num' : 'txt'
  return getVar(name)?.t ?? 'txt'
}
const condOpsFor = (name: string) => {
  if (condVarType(name) === 'bool') return COND_OPS.filter((o) => o.v === '==' || o.v === '!=')
  return COND_OPS
}
const condParts = (li: number): { name: string; op: string; val: string } => {
  const cond = String(lookList.value[li]?.cond ?? '')
  const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*(==|!=|>=|<=|>|<|contains)?\s*([\s\S]*?)\s*$/.exec(cond)
  const fallback = availableVars.value[0]?.name ?? ''
  if (!m || !m[1]) return { name: fallback, op: '==', val: '' }
  if (!m[2]) return { name: m[1], op: '==', val: 'true' }
  let val = m[3] ?? ''
  const q = /^(['"])([\s\S]*)\1$/.exec(val)
  if (q) val = q[2]
  return { name: m[1], op: m[2], val }
}
const condReadable = (li: number): string => {
  const p = condParts(li)
  if (!String(lookList.value[li]?.cond ?? '').trim()) return t('bd.condAlways')
  const disp = p.val === 'true' ? t('bd.varTrue') : p.val === 'false' ? t('bd.varFalse') : p.val
  const opLabel = COND_OPS.find((o) => o.v === p.op)?.label ?? p.op
  return `${p.name} ${opLabel} ${disp}`
}
const lookTruth = (li: number): boolean | null => {
  const cond = String(lookList.value[li]?.cond ?? '')
  if (!cond.trim()) return true
  try {
    void displayTick.value
    return !!ev(cond, getEnv(props.profileName, props.pageName))
  } catch { return null }
}
const firstMatchedLook = computed(() => {
  for (let i = 0; i < lookList.value.length; i++) {
    if (lookTruth(i) === true) return i
  }
  return -1
})
const lookStatusText = (li: number): string => {
  const v = lookTruth(li)
  if (v === true) return firstMatchedLook.value === li ? t('bd.condActive') : t('bd.condWaiting')
  if (v === null) return t('bd.condFalse')
  return t('bd.condFalse')
}

const onDrop = (event: DragEvent) => {
  dragOver.value = false
  try {
    const raw = event.dataTransfer?.getData('application/json')
    if (!raw) return
    const data = JSON.parse(raw)
    if (data?.type) emit('action-drop-selected', data.type, pressTab.value)
  } catch {
    /* noop */
  }
}

const onMenuAction = (a: 'test' | 'export' | 'import' | 'clear' | 'logs' | 'maintenance' | 'copy' | 'paste' | 'duplicate' | 'undo' | 'redo') => {
  menuOpen.value = false
  if (a === 'test') emit('test')
  else if (a === 'logs') emit('view-logs')
  else if (a === 'export') emit('export-key')
  else if (a === 'import') emit('import-key')
  else if (a === 'maintenance') emit('toggle-disabled')
  else if (a === 'copy') emit('copy-key')
  else if (a === 'paste') emit('paste-key')
  else if (a === 'duplicate') emit('duplicate-key')
  else if (a === 'undo') emit('undo')
  else if (a === 'redo') emit('redo')
  else emit('clear')
}
const onMenuBtnKey = (e: KeyboardEvent) => {
  if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    menuOpen.value = true
    nextTick(() => document.querySelector<HTMLElement>('.bd-menu button')?.focus())
  }
}
const onMenuKey = (e: KeyboardEvent) => {
  const items = [...document.querySelectorAll<HTMLElement>('.bd-ih .bd-menu button')]
  const i = items.indexOf(document.activeElement as HTMLElement)
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    items[(i + 1) % items.length]?.focus()
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    items[(i - 1 + items.length) % items.length]?.focus()
  } else if (e.key === 'Escape') {
    menuOpen.value = false
    menuBtn.value?.focus()
  }
}

// Menú contextual sobre filas de acción: un único item «Ver registros»
// que emite la acción concreta (kind + índice + tipo) al contenedor.
const actionMenu = ref({
  show: false,
  x: 0,
  y: 0,
  kind: '',
  index: -1,
  actionType: '',
})
const actionMenuItems = computed(() => [
  { id: 'action-logs', label: t('bd.viewLogs'), icon: ScrollText, danger: false },
])
const onActionCtx = (e: MouseEvent, kind: string, index: number, actionType?: string) => {
  actionMenu.value = {
    show: true,
    x: e.clientX,
    y: e.clientY,
    kind: String(kind ?? ''),
    index,
    actionType: String(actionType ?? ''),
  }
}
const onActionMenuItem = () => {
  emit('action-logs', {
    kind: actionMenu.value.kind,
    index: actionMenu.value.index,
    actionType: actionMenu.value.actionType,
  })
  actionMenu.value.show = false
}
</script>
