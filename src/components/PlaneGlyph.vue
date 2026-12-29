<script setup>
import { computed } from 'vue';
import { PLANE_PATH } from '../utils/aircraft.js';

const props = defineProps({
  heading: { type: Number, default: 0 },
});

const rotation = computed(() => {
  const value = Number.isFinite(props.heading) ? props.heading : 0;
  return `rotate(${value}deg)`;
});
</script>

<template>
  <svg
    class="plane-glyph"
    viewBox="0 0 48 48"
    aria-hidden="true"
    focusable="false"
    :style="{ transform: rotation }"
  >
    <path :d="PLANE_PATH" fill="currentColor" />
  </svg>
</template>
