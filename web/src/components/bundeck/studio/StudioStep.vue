<template>
  <section class="bd-studio-step" :class="{ 'has-error': error }">
    <span class="bd-studio-step-dot" aria-hidden="true">
      <component :is="icon" :size="16" stroke-width="1.75" />
    </span>
    <div class="bd-studio-step-card">
      <header class="bd-studio-step-head">
        <h3>{{ title }}</h3>
        <slot name="aside" />
      </header>
      <p v-if="hint" class="bd-cap bd-studio-step-hint">{{ hint }}</p>
      <slot />
    </div>
  </section>
</template>

<script setup lang="ts">
import type { Component } from 'vue'

defineProps<{
  icon: Component
  title: string
  hint?: string
  /** Marca el paso cuando el guardado falló en este paso (A6/400 inline). */
  error?: boolean
}>()
</script>

<style scoped>
.bd-studio-step {
  position: relative;
  display: grid;
  grid-template-columns: 34px minmax(0, 1fr);
  gap: 14px;
}
.bd-studio-step:not(:last-child)::before {
  content: '';
  position: absolute;
  top: 38px;
  bottom: -14px;
  left: 16px;
  width: 2px;
  background: var(--bd-ln);
}
.bd-studio-step-dot {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  background: var(--bd-ac);
  color: var(--bd-bg);
  flex: none;
}
.bd-studio-step.has-error .bd-studio-step-dot { background: #e5806f; }
.bd-studio-step-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  padding: 14px 16px 16px;
  border-radius: 12px;
  background: var(--bd-sf);
  border: 1px solid var(--bd-ln);
}
.bd-studio-step.has-error .bd-studio-step-card { border-color: #e5806f; }
.bd-studio-step-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 24px;
}
.bd-studio-step-head h3 {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.bd-studio-step-hint { margin: -6px 0 0; }
@media (max-width: 820px) {
  .bd-studio-step { grid-template-columns: minmax(0, 1fr); }
  .bd-studio-step-dot,
  .bd-studio-step:not(:last-child)::before { display: none; }
}
</style>
