<script setup lang="ts">
import { computed, inject } from 'vue'
import Icon from './Icon.vue'
import { BOARD_KEY, SNAP_KEY } from './context'
import type { Tool } from '../engine/board'

const boardRef = inject(BOARD_KEY)!
const snap = inject(SNAP_KEY)!

interface ToolDef {
  tool: Tool
  icon: string
  label: string
  key: string
}

const tools: ToolDef[] = [
  { tool: 'selection', icon: 'cursor', label: '选择', key: 'V' },
  { tool: 'hand', icon: 'hand', label: '抓手（平移）', key: 'H' },
  { tool: 'rectangle', icon: 'square', label: '矩形', key: 'R' },
  { tool: 'diamond', icon: 'diamond', label: '菱形', key: 'D' },
  { tool: 'ellipse', icon: 'circle', label: '椭圆', key: 'O' },
  { tool: 'arrow', icon: 'arrow', label: '箭头', key: 'A' },
  { tool: 'line', icon: 'line', label: '直线', key: 'L' },
  { tool: 'freedraw', icon: 'pen', label: '自由笔', key: 'P' },
  { tool: 'text', icon: 'type', label: '文本', key: 'T' },
  { tool: 'image', icon: 'image', label: '插入图片', key: 'I' },
  { tool: 'eraser', icon: 'eraser', label: '橡皮', key: 'E' },
  { tool: 'lasso', icon: 'lasso', label: '套索选择', key: 'Q' },
  { tool: 'bucket', icon: 'bucket', label: '油漆桶', key: 'B' },
  { tool: 'frame', icon: 'frame', label: '画板（frame）', key: 'F' },
  { tool: 'laser', icon: 'laser', label: '激光笔', key: 'K' },
]

const canUndo = computed(() => snap.value?.canUndo ?? false)
const canRedo = computed(() => snap.value?.canRedo ?? false)
const currentTool = computed(() => snap.value?.tool ?? 'selection')
const readOnly = computed(() => snap.value?.readOnly ?? false)
const stickyOn = computed(() => snap.value?.prefs?.stickyTool ?? false)

function setTool(tool: Tool) {
  boardRef.value?.setTool(tool)
}

/** 粘滞工具开关：与偏好设置里的同名开关共用一个数据源，天然双向同步 */
function toggleSticky() {
  boardRef.value?.setStickyTool(!stickyOn.value)
}
</script>

<template>
  <div class="toolbar panel">
    <button
      class="icon-btn sticky-btn"
      :class="{ 'is-active': stickyOn }"
      :title="`粘滞工具（${stickyOn ? '已开启：画完保持当前工具' : '已关闭：画完回到选择'}）`"
      :aria-pressed="stickyOn"
      :disabled="readOnly"
      @click="toggleSticky"
    >
      <Icon name="pin" :size="18" />
    </button>
    <button
      v-for="item in tools"
      :key="item.tool"
      class="icon-btn tool-btn"
      :class="{ 'is-active': currentTool === item.tool }"
      :title="`${item.label} — ${item.key}（再按一次切回上一个工具）`"
      :disabled="readOnly"
      @click="setTool(item.tool)"
    >
      <Icon :name="item.icon" :size="19" />
      <span class="badge">{{ item.key }}</span>
    </button>
    <div class="toolbar-sep"></div>
    <button
      class="icon-btn"
      title="撤销 — Ctrl+Z"
      :disabled="!canUndo"
      @click="boardRef?.undo()"
    >
      <Icon name="undo" :size="18" />
    </button>
    <button
      class="icon-btn"
      title="重做 — Ctrl+Shift+Z"
      :disabled="!canRedo"
      @click="boardRef?.redo()"
    >
      <Icon name="redo" :size="18" />
    </button>
  </div>
</template>
