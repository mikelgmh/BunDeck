<template>
  <!--
    Fixed-size frame for free-mode widgets: widget container queries
    answer to the container size, not the viewport.
    1x1 ~ compact cell (144px), 1x2 ~ tall cell (144x296), 2x2 ~ double.
  -->
  <div
    class="widget-frame"
    :style="{ width: `${width}px`, height: `${height}px` }"
  >
    <slot />
  </div>
</template>

<script setup lang="ts">
withDefaults(
  defineProps<{ width?: number; height?: number }>(),
  { width: 296, height: 296 },
)
</script>

<style scoped>
.widget-frame {
  box-sizing: border-box;
  border: 1px dashed rgb(226 232 240 / 0.18);
  border-radius: 12px;
  padding: 4px;
  background: rgb(21 27 33 / 0.6);
  color: var(--ld-primary, #e8edf2);
  container-type: size;
}
.widget-frame > :first-child {
  width: 100%;
  height: 100%;
}
</style>
