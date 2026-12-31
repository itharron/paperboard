<script setup lang="ts">
import { computed, inject, ref } from 'vue'
import Icon from './Icon.vue'
import CanvasBackgroundMenu from './CanvasBackgroundMenu.vue'
import { BOARD_KEY, SNAP_KEY } from './context'

const boardRef = inject(BOARD_KEY)!
const snap = inject(SNAP_KEY)!
const menuOpen = ref(false)

const emit = defineEmits<{
  dialog: [name: 'export' | 'share' | 'snapshots' | 'help' | 'library' | 'command' | 'prefs']
  theme: []
  toast: [message: string]
}>()

const theme = computed(() => snap.value?.theme ?? 'light')
const patternLabel = computed(() => {
  const map: Record<string, string> = {
    none: '无',
    dots: '点阵',
    'grid-fine': '细网格',
    'grid-bold': '粗网格',
    isometric: '等距网格',
    ruled: '横线纸',
  }
  return map[snap.value?.pattern ?? 'dots'] ?? '点阵'
})
const readOnly = computed(() => snap.value?.readOnly ?? false)
const savedLabel = computed(() => {
  const ts = snap.value?.savedAt
  if (!ts) return '未保存'
  const d = new Date(ts)
  return `已保存 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
})

function menuAction(fn: () => void) {
  menuOpen.value = false
  fn()
}

function newDocument() {
  if ((snap.value?.elementCount ?? 0) > 0 && !window.confirm('新建会清空当前画布（本地缓存也会被覆盖），继续？')) return
  boardRef.value?.newDocument()
  void boardRef.value?.flushAutosave()
}

function openFile() {
  void boardRef.value?.openFile()
}

function importImage() {
  void boardRef.value?.pickAndInsertImage()
}

function importJSON() {
  void boardRef.value?.importFile()
}

function saveFile() {
  void boardRef.value?.saveFile()
}

function exportPNG() {
  void boardRef.value?.exportPNG({ scale: 2, transparent: false, selectionOnly: false })
}

function exportSVG() {
  boardRef.value?.exportSVG({ transparent: false, selectionOnly: false })
}

async function copyShareLink() {
  const link = await boardRef.value?.copyShareLink()
  emit('toast', link ? '分享链接已复制到剪贴板（同时写入地址栏）' : '分享链接生成失败')
}

function clearCanvas() {
  if ((snap.value?.elementCount ?? 0) === 0) return
  if (!window.confirm('清空整个画布？这一步可以撤销。')) return
  boardRef.value?.clearCanvas()
}
</script>

<template>
  <header class="topbar">
    <div style="display: flex; align-items: center; gap: 8px">
      <div class="brand panel">
        <div class="brand-mark">P</div>
        <div style="display: flex; flex-direction: column; line-height: 1.15">
          <span class="brand-title">Paperboard</span>
          <span style="font-size: 10px; color: var(--text-dim)">{{ savedLabel }}</span>
        </div>
        <div class="divider-v"></div>
        <button class="icon-btn" title="菜单" @click="menuOpen = !menuOpen">
          <Icon name="more" :size="18" :stroke-width="2.2" />
        </button>
      </div>

      <div
        v-if="menuOpen"
        class="panel menu-pop"
        style="position: absolute; top: 52px; left: 0; width: 244px; padding: 6px; z-index: 40; pointer-events: auto"
      >
        <button class="icon-btn menu-item" @click="menuAction(newDocument)">
          <Icon name="newFile" :size="16" /><span>新建画布</span>
        </button>
        <button class="icon-btn menu-item" @click="menuAction(openFile)">
          <Icon name="folder" :size="16" /><span>打开本地文件（.excalidraw）</span>
        </button>
        <button class="icon-btn menu-item" @click="menuAction(importImage)">
          <Icon name="image" :size="16" /><span>导入图片</span>
        </button>
        <button class="icon-btn menu-item" @click="menuAction(importJSON)">
          <Icon name="layers" :size="16" /><span>导入 JSON 工程（追加）</span>
        </button>
        <div class="toolbar-sep"></div>
        <button class="icon-btn menu-item" @click="menuAction(saveFile)">
          <Icon name="save" :size="16" /><span>另存为 .excalidraw</span>
        </button>
        <button class="icon-btn menu-item" @click="menuAction(exportPNG)">
          <Icon name="download" :size="16" /><span>导出 PNG（2x）</span>
        </button>
        <button class="icon-btn menu-item" @click="menuAction(exportSVG)">
          <Icon name="image" :size="16" /><span>导出 SVG</span>
        </button>
        <button class="icon-btn menu-item" @click="menuAction(copyShareLink)">
          <Icon name="share" :size="16" /><span>复制分享链接</span>
        </button>
        <div class="toolbar-sep"></div>
        <button class="icon-btn menu-item" @click="menuAction(clearCanvas)">
          <Icon name="trash" :size="16" /><span>清空画布（可撤销）</span>
        </button>
        <button class="icon-btn menu-item" @click="menuAction(() => emit('dialog', 'snapshots'))">
          <Icon name="history" :size="16" /><span>版本快照</span>
        </button>
        <div class="toolbar-sep"></div>
        <button class="icon-btn menu-item" @click="menuAction(() => emit('dialog', 'library'))">
          <Icon name="layers" :size="16" /><span>图形库</span>
        </button>
        <button class="icon-btn menu-item" @click="menuAction(() => emit('dialog', 'help'))">
          <Icon name="keyboard" :size="16" /><span>快捷键</span>
        </button>
        <button class="icon-btn menu-item" @click="menuAction(() => emit('dialog', 'prefs'))">
          <Icon name="settings" :size="16" /><span>偏好设置</span>
        </button>
      </div>
    </div>

    <div class="topbar-right panel">
      <button class="icon-btn" title="命令面板 — Ctrl+K" @click="emit('dialog', 'command')">
        <Icon name="search" :size="18" />
      </button>
      <button class="icon-btn" title="图形库" @click="emit('dialog', 'library')">
        <Icon name="layers" :size="18" />
      </button>
      <div class="divider-v"></div>
      <button
        class="icon-btn"
        :title="`背景图案：${patternLabel}（点击切换）`"
        :class="{ 'is-active': (snap?.pattern ?? 'none') !== 'none' }"
        @click="boardRef?.cyclePattern()"
      >
        <Icon name="grid" :size="18" />
      </button>
      <CanvasBackgroundMenu v-if="!readOnly" />
      <button class="icon-btn" :title="theme === 'dark' ? '切换到浅色' : '切换到深色'" @click="emit('theme')">
        <Icon :name="theme === 'dark' ? 'sun' : 'moon'" :size="18" />
      </button>
      <button class="icon-btn" title="偏好设置" @click="emit('dialog', 'prefs')">
        <Icon name="settings" :size="18" />
      </button>
      <div class="divider-v"></div>
      <button class="icon-btn" title="导出图片 — Ctrl+Shift+E" @click="emit('dialog', 'export')">
        <Icon name="download" :size="18" />
      </button>
      <button class="icon-btn" title="只读分享链接" :disabled="readOnly" @click="emit('dialog', 'share')">
        <Icon name="share" :size="18" />
      </button>
    </div>
  </header>
  <!-- 遮罩必须在 .topbar（z-index:30）之下，否则会把菜单一起盖住 -->
  <div v-if="menuOpen" style="position: fixed; inset: 0; z-index: 25" @pointerdown="menuOpen = false"></div>
</template>
