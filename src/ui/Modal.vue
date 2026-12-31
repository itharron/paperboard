<script setup lang="ts">
import Icon from './Icon.vue'

withDefaults(defineProps<{ title: string; width?: number }>(), { width: 460 })
const emit = defineEmits<{ close: [] }>()
</script>

<template>
  <div class="overlay" @pointerdown.self="emit('close')">
    <div class="dialog" :style="{ width: `min(${width}px, calc(100vw - 32px))` }">
      <div class="dialog-header">
        <span>{{ title }}</span>
        <button class="icon-btn" style="width: 26px; height: 26px" @click="emit('close')">
          <Icon name="close" :size="15" />
        </button>
      </div>
      <div class="dialog-body">
        <slot />
      </div>
      <div class="dialog-footer">
        <slot name="footer" />
      </div>
    </div>
  </div>
</template>
