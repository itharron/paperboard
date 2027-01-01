<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch } from 'vue'
import { Board, type BoardSnapshot } from './engine/board'
import TopBar from './ui/TopBar.vue'
import Toolbar from './ui/Toolbar.vue'
import StylePanel from './ui/StylePanel.vue'
import CommandPalette from './ui/CommandPalette.vue'
import ExportDialog from './ui/ExportDialog.vue'
import ShareDialog from './ui/ShareDialog.vue'
import SnapshotsDialog from './ui/SnapshotsDialog.vue'
import LibraryPanel from './ui/LibraryPanel.vue'
import HelpDialog from './ui/HelpDialog.vue'
import PreferencesDialog from './ui/PreferencesDialog.vue'
import Icon from './ui/Icon.vue'
import { BOARD_KEY, SNAP_KEY } from './ui/context'
import { installCloseFlush, setDesktopNotice, takeStartupDocument } from './desktop'
import type { Theme } from './engine/types'

type DialogName = 'export' | 'share' | 'snapshots' | 'library' | 'help' | 'command' | 'prefs'

const host = ref<HTMLDivElement | null>(null)
const boardRef = shallowRef<Board | null>(null)
const snap = ref<BoardSnapshot | null>(null)
provide(BOARD_KEY, boardRef)
provide(SNAP_KEY, snap)

const dialog = ref<DialogName | null>(null)
const toastMessage = ref('')
const toastIsError = ref(false)
const shareMode = ref(false)

let unsubscribe: (() => void) | null = null
let resizeObserver: ResizeObserver | null = null
let toastTimer = 0

const theme = computed<Theme>(() => snap.value?.theme ?? 'light')
const showStats = computed(() => snap.value?.prefs.showStats ?? true)
const readOnly = computed(() => snap.value?.readOnly ?? false)
const tool = computed(() => snap.value?.tool ?? 'selection')
const showStylePanel = computed(() => {
  if (!snap.value) return false
  const s = snap.value
  if (s.readOnly) return s.hasSelection && s.prefs.showStylePanel
  const usable = s.tool !== 'hand' && s.tool !== 'laser'
  return usable && s.prefs.showStylePanel
})

/** 面板当前是否可用（折叠状态下据此显示重新展开的按钮） */
const stylePanelUsable = computed(() => {
  const s = snap.value
  if (!s) return false
  if (s.readOnly) return s.hasSelection
  return s.tool !== 'hand' && s.tool !== 'laser'
})

const hint = computed(() => {
  const s = snap.value
  if (!s) return ''
  if (s.readOnly) return '只读视图 · 拖拽平移 · 滚轮缩放'
  switch (s.tool) {
    case 'selection':
      return '拖拽框选 · Shift 加选 · 双击编辑文字 · 空格拖拽平移 · 滚轮缩放'
    case 'rectangle':
    case 'ellipse':
    case 'diamond':
      return '拖拽绘制 · Shift 等比 · Alt 从中心'
    case 'frame':
      return '拖拽创建画板 · 双击标题重命名 · 双击框体进框（Esc 退出）'
    case 'lasso':
      return '套索选择：拖出自由闭合区域，中心落在区域内的元素被选中（Shift 加选）'
    case 'bucket':
      return '油漆桶：点元素改填充色；点空白处对闭合区域泛洪填充（可撤销）'
    case 'arrow':
    case 'line':
      return '拖拽绘制 · 单击可连续折线 · Enter 完成 · Esc 取消'
    case 'freedraw':
      return '按住拖拽自由绘制，手绘抖动固定于元素 seed'
    case 'brush':
      return '毛笔：慢则铺毫、快则收锋，转折顿笔，压力不足处出飞白（抬笔后一次性成型）'
    case 'marker':
      return '荧光笔：低透明度宽笔，一笔画在独立层上整层合成，自重叠不叠色'
    case 'text':
      return '点击画布输入文字 · Ctrl+Enter 或 Esc 结束'
    case 'eraser':
      return '按住拖拽擦除'
    case 'laser':
      return '拖拽留下发光轨迹，松手后淡出'
    default:
      return ''
  }
})

function showToast(message: string, isError = false) {
  toastMessage.value = message
  toastIsError.value = isError
  if (toastTimer) window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => (toastMessage.value = ''), 2600)
}

function toggleTheme() {
  boardRef.value?.toggleThemePreference()
}

/** 主题解析结果（含跟随系统）由引擎给出，这里只同步到 DOM */
watch(
  () => snap.value?.theme,
  (next) => {
    if (!next) return
    document.documentElement.classList.toggle('dark', next === 'dark')
  },
  { immediate: true },
)

/** 减少动效：全局关掉过渡动画 */
watch(
  () => snap.value?.prefs.reduceMotion,
  (reduce) => {
    document.documentElement.classList.toggle('reduce-motion', !!reduce)
  },
  { immediate: true },
)

async function importShared() {
  const board = boardRef.value
  if (!board) return
  const parsed = board.readShareHash(window.location.hash)
  if (!parsed) {
    showToast('分享链接解析失败', true)
    return
  }
  board.importShareDocument(parsed)
  shareMode.value = false
  history.replaceState(null, '', window.location.pathname + window.location.search)
  showToast('已导入到本地画布，可以编辑了')
}

function onBeforeUnload() {
  void boardRef.value?.flushAutosave()
}

function onHashChange() {
  // 只有 hash 变化时浏览器不会重新加载页面，这里整页刷新一次，
  // 复用挂载阶段的分享链接解析流程（只读视图）。
  if (window.location.hash.includes('json=')) window.location.reload()
}

function onDrop(e: DragEvent) {
  e.preventDefault()
  const board = boardRef.value
  if (!board || board.readOnly) return
  const files = Array.from(e.dataTransfer?.files ?? [])
  for (const file of files) {
    if (file.type.startsWith('image/')) void board.insertImageFile(file)
    else if (file.name.endsWith('.excalidraw')) {
      void file.text().then((text) => {
        try {
          const parsed = JSON.parse(text)
          board.loadDocumentJSON(parsed)
          showToast('已打开画布文件')
        } catch {
          showToast('文件解析失败', true)
        }
      })
    }
  }
}

onMounted(async () => {
  const board = new Board(host.value!)
  boardRef.value = board
  // 桌面版：原生保存/打开的结果通过同一个 toast 通道反馈
  setDesktopNotice((message, isError) => showToast(message, !!isError))
  // 桌面版关窗前落盘，保证下次启动恢复到关闭前的状态
  void installCloseFlush(() => board.flushAutosave())

  board.onRequestUI = (req) => {
    if (req.type === 'error') {
      showToast(req.message ?? '出错了', true)
      return
    }
    if (req.type === 'notice') {
      showToast(req.message ?? '')
      return
    }
    if (req.type === 'commandPalette') dialog.value = 'command'
    else if (req.type === 'openFile') void board.openFile()
    else dialog.value = req.type
  }

  unsubscribe = board.subscribe(() => {
    snap.value = board.snapshot()
  })

  resizeObserver = new ResizeObserver(() => board.resizeCanvas())
  resizeObserver.observe(host.value!)

  // 主题、图案、默认样式等偏好由引擎在构造时从 localStorage 载入并持久化
  const shared = board.readShareHash(window.location.hash)
  if (shared) {
    board.loadDocument(shared, { resetViewport: true })
    board.setReadOnly(true)
    shareMode.value = true
  } else {
    // 桌面版可能由「带文件启动」唤起，优先打开它，其次才恢复本地缓存
    const opened = await takeStartupDocument()
    if (opened) {
      board.loadDocumentJSON(opened)
      showToast('已打开本地画布文件')
    } else {
      const restored = await board.loadFromStorage()
      if (!restored) {
        showToast('欢迎，按 R 画矩形、Ctrl+K 打开命令面板')
      }
    }
  }
  board.resizeCanvas()

  window.addEventListener('beforeunload', onBeforeUnload)
  window.addEventListener('hashchange', onHashChange)
  // 把引擎实例挂到 window，方便调试与自动化自检（打包产物里同样保留：
  // scripts/*.mjs 通过 CDP 驱动安装版做性能与回归实测，依赖这个句柄）
  ;(window as unknown as Record<string, unknown>).__paperboard = board
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void board.flushAutosave()
  })
})

onBeforeUnmount(() => {
  unsubscribe?.()
  resizeObserver?.disconnect()
  window.removeEventListener('beforeunload', onBeforeUnload)
  window.removeEventListener('hashchange', onHashChange)
  boardRef.value?.destroy()
})
</script>

<template>
  <div class="app" :class="{ dark: theme === 'dark' }">
    <div
      ref="host"
      class="canvas-host"
      role="application"
      aria-label="手绘画布"
      tabindex="0"
      @dragover.prevent
      @drop="onDrop"
    ></div>

    <TopBar
      @dialog="(name) => (dialog = name)"
      @theme="toggleTheme"
      @toast="(msg) => showToast(msg)"
    />

    <Toolbar />
    <StylePanel v-if="showStylePanel" />
    <button
      v-else-if="stylePanelUsable && !readOnly"
      class="style-panel-reopen panel"
      title="展开属性面板 Ctrl+Shift+P"
      @click="boardRef?.toggleStylePanel()"
    >
      <Icon name="chevronDown" :size="14" style="transform: rotate(-90deg)" />
    </button>

    <div v-if="readOnly" class="readonly-banner panel">
      <span class="dot"></span>
      <span>只读分享视图</span>
      <button class="btn small" @click="importShared">导入到我的画布</button>
    </div>

    <div v-if="showStats" class="zoombar panel">
      <button class="icon-btn" style="width: 28px; height: 28px" title="缩小" @click="boardRef?.zoomOut()">
        <Icon name="minus" :size="16" />
      </button>
      <button class="zoom-value" title="重置为 100%" @click="boardRef?.resetZoom()">
        {{ Math.round((snap?.zoom ?? 1) * 100) }}%
      </button>
      <button class="icon-btn" style="width: 28px; height: 28px" title="放大" @click="boardRef?.zoomIn()">
        <Icon name="plus" :size="16" />
      </button>
      <div class="divider-v"></div>
      <button class="icon-btn" style="width: 28px; height: 28px" title="适应画布 - Shift+1" @click="boardRef?.zoomToFit()">
        <Icon name="fit" :size="16" />
      </button>
    </div>

    <div class="hintbar">
      <span v-if="hint">{{ hint }}</span>
      <span v-if="!readOnly" style="pointer-events: auto">
        <button
          class="icon-btn"
          style="width: 24px; height: 24px"
          :class="{ 'is-active': snap?.snapEnabled }"
          :title="snap?.snapEnabled ? '智能吸附：开（拖拽时按住 Alt 临时关闭）' : '智能吸附：关'"
          @click="boardRef?.setSnapEnabled(!snap?.snapEnabled)"
        >
          <Icon name="magnet" :size="14" />
        </button>
        <button
          v-if="tool === 'eraser'"
          class="btn ghost small"
          style="margin-left: 6px"
          :title="'切换橡皮模式'"
          @click="boardRef?.setEraserMode(snap?.eraserMode === 'element' ? 'stroke' : 'element')"
        >
          {{ snap?.eraserMode === 'element' ? '按元素擦除' : '按笔迹擦除' }}
        </button>
      </span>
      <span v-if="snap && showStats" style="opacity: 0.7">{{ snap.elementCount }} 元素</span>
      <span v-if="snap && showStats && snap.elementCount" style="opacity: 0.45" title="静止层重绘耗时 / 可见元素数">
        {{ snap.stats.drawn }}/{{ snap.stats.visible }} · {{ snap.stats.ms.toFixed(1) }}ms
      </span>
    </div>

    <CommandPalette
      :open="dialog === 'command'"
      :open-dialog="(name) => (dialog = name)"
      :toggle-theme="toggleTheme"
      :toast="showToast"
      @close="dialog = null"
    />
    <ExportDialog v-if="dialog === 'export'" @close="dialog = null" />
    <ShareDialog v-if="dialog === 'share'" @close="dialog = null" />
    <SnapshotsDialog v-if="dialog === 'snapshots'" @close="dialog = null" />
    <HelpDialog v-if="dialog === 'help'" @close="dialog = null" />
    <LibraryPanel v-if="dialog === 'library'" @close="dialog = null" />
    <PreferencesDialog v-if="dialog === 'prefs'" @close="dialog = null" />

    <div v-if="toastMessage" class="toast" :class="{ 'is-error': toastIsError }">{{ toastMessage }}</div>
  </div>
</template>
