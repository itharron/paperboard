<script setup lang="ts">
import { computed, inject, ref } from 'vue'
import Modal from './Modal.vue'
import { BOARD_KEY, SNAP_KEY } from './context'

const emit = defineEmits<{ close: [] }>()
const boardRef = inject(BOARD_KEY)!
const snap = inject(SNAP_KEY)!

const scale = ref(snap.value?.prefs.exportScale ?? 2)
const transparent = ref(snap.value?.prefs.exportTransparent ?? false)
const selectionOnly = ref(false)
const busy = ref(false)

const hasSelection = computed(() => snap.value?.hasSelection ?? false)

async function exportPng() {
  if (!boardRef.value) return
  busy.value = true
  try {
    await boardRef.value.exportPNG({
      scale: scale.value,
      transparent: transparent.value,
      selectionOnly: selectionOnly.value,
    })
    emit('close')
  } finally {
    busy.value = false
  }
}

function exportSvg() {
  boardRef.value?.exportSVG({
    transparent: transparent.value,
    selectionOnly: selectionOnly.value,
  })
  emit('close')
}
</script>

<template>
  <Modal title="导出图片" @close="emit('close')">
    <div class="field">
      <div class="field-label">导出范围</div>
      <div class="seg">
        <button :class="{ 'is-active': !selectionOnly }" @click="selectionOnly = false">整个画布</button>
        <button
          :class="{ 'is-active': selectionOnly }"
          :disabled="!hasSelection"
          @click="selectionOnly = true"
        >
          仅选中元素
        </button>
      </div>
    </div>

    <div class="field">
      <div class="field-label">PNG 倍率</div>
      <div class="seg">
        <button v-for="s in [1, 2, 3, 4]" :key="s" :class="{ 'is-active': scale === s }" @click="scale = s">
          {{ s }}x
        </button>
      </div>
    </div>

    <label class="checkbox">
      <input v-model="transparent" type="checkbox" />
      透明背景（不导出画布底色）
    </label>

    <div style="font-size: 11px; color: var(--text-dim); line-height: 1.6">
      导出会按内容包围盒裁切，四周留 20px 边距。SVG 为矢量手绘路径，可直接拖进 Figma。
    </div>

    <template #footer>
      <button class="btn ghost" :disabled="busy" @click="exportSvg">导出 SVG</button>
      <button class="btn" :disabled="busy" @click="exportPng">
        {{ busy ? '导出中…' : '导出 PNG' }}
      </button>
    </template>
  </Modal>
</template>
