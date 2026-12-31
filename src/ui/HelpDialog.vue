<script setup lang="ts">
import Modal from './Modal.vue'
import { SHORTCUT_GROUPS } from './actions'

const emit = defineEmits<{ close: [] }>()
</script>

<template>
  <Modal title="快捷键与操作" :width="640" @close="emit('close')">
    <div class="shortcut-grid">
      <template v-for="group in SHORTCUT_GROUPS" :key="group.title">
        <div class="shortcut-section">{{ group.title }}</div>
        <div
          v-for="item in group.items"
          :key="group.title + item.label"
          class="row"
          style="grid-column: span 1"
        >
          <span>{{ item.label }}</span>
          <span class="kbd">{{ item.keys }}</span>
        </div>
      </template>
    </div>
    <div style="font-size: 11px; color: var(--text-dim); line-height: 1.7">
      提示：箭头两端靠近图形时会自动吸附并跟随图形移动；拖拽时按住 Ctrl 可临时关闭智能吸附；
      双击画布空白处可以直接输入文字；Alt + 拖拽 = 复制并移动。
    </div>
    <template #footer>
      <button class="btn" @click="emit('close')">知道啦</button>
    </template>
  </Modal>
</template>
