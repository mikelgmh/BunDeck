<template>
  <!-- Idle veil (web/remote): opacity grows with time without
    interacting and the first touch wakes (poke) without passing through. -->
  <div
    v-if="veil.opacity.value > 0.01"
    class="bd-idle-veil"
    data-cy="bd-idle-veil"
    aria-hidden="true"
    :style="{ opacity: veil.opacity.value.toFixed(2) }"
    @pointerdown="veil.poke()"
  />
</template>

<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue'
import { createWebIdleVeil, webIdleMinutes } from '../../composables/useDeviceDisplay'

const veil = createWebIdleVeil(() => webIdleMinutes.value)

onMounted(() => veil.start())
onUnmounted(() => veil.stop())
</script>
