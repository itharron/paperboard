<script setup lang="ts">
import { computed, inject, ref } from 'vue'
import Icon from './Icon.vue'
import { BOARD_KEY, SNAP_KEY } from './context'
import { exportSVGString } from '../engine/export'
import type { LibraryItem } from '../engine/library'

const emit = defineEmits<{ close: [] }>()
const boardRef = inject(BOARD_KEY)!
const snap = inject(SNAP_KEY)!

const thumbCache = new Map<string, string>()
const lib = computed(() => boardRef.value?.library ?? [])
const theme = computed(() => snap.value?.theme ?? 'light')

function thumb(item: LibraryItem): string {
  const key = `${item.id}:${theme.value}`
  const cached = thumbCache.get(key)
  if (cached) return cached
  try {
    const svg = exportSVGString({
      elements: item.elements,
      files: {},
      theme: theme.value,
      background: '#ffffff',
      transparent: true,
      scale: 1,
      padding: 6,
    })
    const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
    thumbCache.set(key, url)
    return url
  } catch {
    return ''
  }
}

function insert(item: LibraryItem) {
  boardRef.value?.insertLibraryItem(item)
  emit('close')
}

function importLib() {
  void boardRef.value?.importLibraryFile()
}

function exportLib() {
  boardRef.value?.exportLibraryFile()
}

function addSelection() {
  const item = boardRef.value?.libraryItemFromSelection()
  if (!item) return
  boardRef.value?.addLibraryItemToLibrary(item)
}
</script>

<template>
  <div class="library-panel panel">
    <div class="library-header">
      <span>图形库</span>
      <button class="icon-btn" style="width: 24px; height: 24px" @click="emit('close')">
        <Icon name="close" :size="14" />
      </button>
    </div>
    <div class="library-grid">
      <div v-for="item in lib" :key="item.id" class="library-item" :title="`点击插入：${item.name}`" @click="insert(item)">
        <div class="library-thumb">
          <img v-if="thumb(item)" :src="thumb(item)" alt="" style="max-width: 100%; max-height: 100%" />
        </div>
        <div class="library-name">{{ item.name }}</div>
      </div>
    </div>
    <div class="library-actions">
      <button class="btn ghost small" style="flex: 1" @click="addSelection">选区入库</button>
      <button class="btn ghost small" style="flex: 1" @click="importLib">导入库</button>
      <button class="btn ghost small" style="flex: 1" @click="exportLib">导出库</button>
    </div>
  </div>
</template>
