<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import Icon from './Icon.vue'
import { BOARD_KEY, SNAP_KEY } from './context'
import { MORE_TOOLS, PINNED_TOOLS } from '../engine/toolLayout'
import type { Tool } from '../engine/board'

const boardRef = inject(BOARD_KEY)!
const snap = inject(SNAP_KEY)!

const canUndo = computed(() => snap.value?.canUndo ?? false)
const canRedo = computed(() => snap.value?.canRedo ?? false)
const currentTool = computed(() => snap.value?.tool ?? 'selection')
const readOnly = computed(() => snap.value?.readOnly ?? false)
const stickyOn = computed(() => snap.value?.prefs?.stickyTool ?? false)

/** 「更多工具」浮层：0 键开合，方向键移动、数字直选、Enter 确认、Esc 收起 */
const moreOpen = ref(false)
const moreIndex = ref(0)

/** 当前工具是否在浮层里（用来给 0 键按钮加激活态） */
const activeInMore = computed(() => MORE_TOOLS.some((t) => t.tool === currentTool.value))

function setTool(tool: Tool) {
  boardRef.value?.setTool(tool)
  moreOpen.value = false
}

/** 浮层用 fixed 定位：按「更多」按钮的位置算坐标，避免撑高工具条或挤出视口 */
const moreBtn = ref<HTMLElement | null>(null)
const popEl = ref<HTMLElement | null>(null)
const popStyle = ref<Record<string, string>>({ left: '0px', top: '0px' })

async function positionPop() {
  await nextTick()
  const btn = moreBtn.value
  const pop = popEl.value
  if (!btn || !pop) return
  const r = btn.getBoundingClientRect()
  // 属性面板紧邻工具条，浮层要落在它右边，两者不互相遮挡
  const panel = document.querySelector('.style-panel')?.getBoundingClientRect()
  const left = panel && panel.right > r.right ? panel.right + 8 : r.right + 8
  const h = pop.offsetHeight
  const top = Math.min(Math.max(12, r.top - 24), Math.max(12, window.innerHeight - h - 12))
  popStyle.value = { left: `${Math.round(left)}px`, top: `${Math.round(top)}px` }
}

function toggleMore() {
  moreOpen.value = !moreOpen.value
  if (moreOpen.value) {
    moreIndex.value = Math.max(0, MORE_TOOLS.findIndex((t) => t.tool === currentTool.value))
    void positionPop()
  }
}

function pickMore(index: number) {
  const item = MORE_TOOLS[index]
  if (item) setTool(item.tool)
}

/** 浮层打开时接管键盘（capture 阶段先于画布快捷键处理并阻止冒泡） */
function onKeyCapture(e: KeyboardEvent) {
  const target = e.target as HTMLElement | null
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
  if (e.ctrlKey || e.metaKey || e.altKey) return
  if (e.code === 'Digit0' || e.code === 'Numpad0') {
    e.preventDefault()
    e.stopPropagation()
    toggleMore()
    return
  }
  if (!moreOpen.value) return
  if (/^Digit[1-8]$/.test(e.code)) {
    e.preventDefault()
    e.stopPropagation()
    pickMore(Number(e.code.slice(-1)) - 1)
    return
  }
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    moreOpen.value = false
    return
  }
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    e.stopPropagation()
    pickMore(moreIndex.value)
    return
  }
  const step =
    e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0
  if (step) {
    e.preventDefault()
    e.stopPropagation()
    moreIndex.value = (moreIndex.value + step + MORE_TOOLS.length) % MORE_TOOLS.length
  }
}

onMounted(() => window.addEventListener('keydown', onKeyCapture, true))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeyCapture, true))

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
      v-for="item in PINNED_TOOLS"
      :key="item.tool"
      class="icon-btn tool-btn"
      :class="{ 'is-active': currentTool === item.tool }"
      :title="`${item.label} — ${item.key} / ${item.letter}（再按一次切回上一个工具）`"
      :disabled="readOnly"
      @click="setTool(item.tool)"
    >
      <Icon :name="item.icon" :size="19" />
      <span class="badge">{{ item.key }}</span>
    </button>

    <div class="toolbar-sep"></div>

    <!-- 更多工具：0 键开合，低频工具都在这里，主工具条不再膨胀 -->
    <button
      ref="moreBtn"
      class="icon-btn tool-btn more-btn"
      :class="{ 'is-active': moreOpen || activeInMore }"
      title="更多工具 — 0（浮层内方向键移动 / 数字直选 / Esc 收起）"
      :aria-expanded="moreOpen"
      :disabled="readOnly"
      @click="toggleMore"
    >
      <Icon name="more" :size="19" />
      <span class="badge">0</span>
    </button>

    <div v-if="moreOpen" ref="popEl" class="more-pop panel" :style="popStyle" @keydown.stop>
      <div class="more-pop-title">更多工具<span class="kbd">0 收起</span></div>
      <button
        v-for="(item, i) in MORE_TOOLS"
        :key="item.tool"
        class="more-item"
        :class="{ 'is-active': currentTool === item.tool, 'is-cursor': i === moreIndex }"
        @mouseenter="moreIndex = i"
        @click="pickMore(i)"
      >
        <Icon :name="item.icon" :size="16" />
        <span class="label">{{ item.label }}</span>
        <span class="kbd">{{ item.key }}</span>
      </button>
    </div>

    <div class="toolbar-sep"></div>
    <button class="icon-btn" title="撤销 — Ctrl+Z" :disabled="!canUndo" @click="boardRef?.undo()">
      <Icon name="undo" :size="18" />
    </button>
    <button class="icon-btn" title="重做 — Ctrl+Shift+Z" :disabled="!canRedo" @click="boardRef?.redo()">
      <Icon name="redo" :size="18" />
    </button>
  </div>
</template>
