<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref } from 'vue'
import { BOARD_KEY, SNAP_KEY } from './context'
import { CANVAS_BACKGROUND_PRESETS } from '../engine/prefs'

const boardRef = inject(BOARD_KEY)!
const snap = inject(SNAP_KEY)!

const open = ref(false)
const root = ref<HTMLDivElement | null>(null)

const themeKey = computed(() => (snap.value?.theme === 'dark' ? 'dark' : 'light'))
const presets = computed(() => CANVAS_BACKGROUND_PRESETS[themeKey.value])
const current = computed(() =>
  themeKey.value === 'dark' ? snap.value?.prefs.backgroundDark : snap.value?.prefs.backgroundLight,
)
const fromFile = computed(() => snap.value?.backgroundFromFile ?? false)
const adjusted = computed(() => snap.value?.backgroundAdjusted ?? false)
const shown = computed(() => snap.value?.background ?? '#ffffff')

function setBackground(color: string) {
  boardRef.value?.setCanvasBackground(color)
}

function resetDefault() {
  boardRef.value?.resetCanvasBackground()
}

function onDocPointerDown(e: PointerEvent) {
  if (!open.value) return
  if (root.value && !root.value.contains(e.target as Node)) open.value = false
}

function onKey(e: KeyboardEvent) {
  if (open.value && e.key === 'Escape') open.value = false
}

onMounted(() => {
  document.addEventListener('pointerdown', onDocPointerDown, true)
  document.addEventListener('keydown', onKey)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocPointerDown, true)
  document.removeEventListener('keydown', onKey)
})
</script>

<template>
  <div ref="root" class="bg-menu">
    <button
      class="icon-btn"
      :title="`画布底色 ${shown}（点击选择）`"
      :aria-expanded="open"
      @click="open = !open"
    >
      <span class="bg-menu-dot" :style="{ background: shown }"></span>
    </button>

    <div v-if="open" class="bg-menu-pop panel">
      <div class="field-label">
        <span>画布底色</span>
        <span v-if="fromFile" class="pref-tag">来自文件底色</span>
      </div>
      <div class="swatches">
        <button
          v-for="p in presets"
          :key="p.color"
          class="swatch bg-swatch"
          :class="{ 'is-active': !fromFile && current === p.color }"
          :style="{ background: p.color }"
          :title="`${p.label} ${p.color}`"
          @click="setBackground(p.color)"
        ></button>
      </div>
      <div class="bg-menu-foot">
        <span class="pref-hint" style="margin: 0">当前 {{ shown }}</span>
        <button v-if="fromFile" class="btn small ghost" @click="resetDefault">恢复主题默认</button>
      </div>
      <div v-if="adjusted" class="pref-hint">
        这个底色与{{ themeKey === 'dark' ? '深色' : '浅色' }}主题反差太大，已自动{{ themeKey === 'dark' ? '压暗' : '提亮' }}后再显示
      </div>
      <div class="pref-hint">浅色与深色各记一套，随主题分别生效</div>
    </div>
  </div>
</template>
