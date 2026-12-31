<script setup lang="ts">
import { computed, inject } from 'vue'
import Modal from './Modal.vue'
import { BOARD_KEY, SNAP_KEY } from './context'
import {
  CANVAS_BACKGROUND_PRESETS,
  GRID_DENSITY_MAX,
  GRID_DENSITY_MIN,
  GRID_DENSITY_PRESETS,
  GUIDE_LIST,
  PATTERN_LIST,
  type Preferences,
} from '../engine/prefs'
import { SHORTCUT_GROUPS } from './actions'
import type { BackgroundPattern, GuideMode, ThemePref } from '../engine/types'

const emit = defineEmits<{ close: [] }>()
const boardRef = inject(BOARD_KEY)!
const snap = inject(SNAP_KEY)!

const prefs = computed<Preferences>(() => snap.value!.prefs)
const themeKey = computed(() => (snap.value?.theme === 'dark' ? 'dark' : 'light'))
const bgPresets = computed(() => CANVAS_BACKGROUND_PRESETS[themeKey.value])
const bgCurrent = computed(() => (themeKey.value === 'dark' ? prefs.value.backgroundDark : prefs.value.backgroundLight))
const bgFromFile = computed(() => snap.value?.backgroundFromFile ?? false)

const THEMES: { value: ThemePref; label: string }[] = [
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
  { value: 'system', label: '跟随系统' },
]

function update(patch: Record<string, unknown>) {
  boardRef.value?.setPrefs(patch as never)
}

function updateSnap(patch: Record<string, unknown>) {
  boardRef.value?.setPrefs({ snap: { ...prefs.value.snap, ...patch } } as never)
}

function setDensity(value: number) {
  const v = Math.round(Number(value))
  if (!Number.isFinite(v)) return
  update({ gridDensity: Math.min(GRID_DENSITY_MAX, Math.max(GRID_DENSITY_MIN, v)) })
}

function setTheme(theme: ThemePref) {
  boardRef.value?.setThemePreference(theme)
}

function setBackground(color: string) {
  boardRef.value?.setCanvasBackground(color)
}

function resetAll() {
  boardRef.value?.resetPreferences()
}
</script>

<template>
  <Modal title="偏好设置" :width="560" @close="emit('close')">
    <!-- 外观 -->
    <div class="field">
      <div class="field-label">主题</div>
      <div class="seg">
        <button v-for="t in THEMES" :key="t.value" :class="{ 'is-active': prefs.theme === t.value }" @click="setTheme(t.value)">
          {{ t.label }}
        </button>
      </div>
    </div>

    <div class="field">
      <div class="field-label">
        <span>画布底色</span>
        <span v-if="bgFromFile" class="pref-tag">来自文件底色</span>
      </div>
      <div class="swatches">
        <button
          v-for="p in bgPresets"
          :key="p.color"
          class="swatch bg-swatch"
          :class="{ 'is-active': !bgFromFile && bgCurrent === p.color }"
          :style="{ background: p.color }"
          :title="`${p.label} ${p.color}`"
          @click="setBackground(p.color)"
        ></button>
      </div>
      <div class="pref-row" style="margin-top: 6px">
        <span class="pref-hint" style="margin: 0">当前 {{ snap?.background }}</span>
        <button v-if="bgFromFile" class="btn small ghost" @click="boardRef?.resetCanvasBackground()">
          恢复主题默认
        </button>
      </div>
      <div class="pref-hint">
        浅色与深色各记一套底色，切换主题时分别生效；新建画布默认跟随主题（{{ themeKey === 'dark' ? '深灰' : '纯白' }}）。
      </div>
    </div>

    <div class="field">
      <div class="field-label">背景图案</div>
      <div class="seg" style="flex-wrap: wrap">
        <button
          v-for="p in PATTERN_LIST"
          :key="p.value"
          :class="{ 'is-active': prefs.pattern === p.value }"
          @click="update({ pattern: p.value as BackgroundPattern })"
        >
          {{ p.label }}
        </button>
      </div>
    </div>

    <div class="field">
      <div class="field-label"><span>图案密度</span><span>{{ prefs.gridDensity }}</span></div>
      <div class="seg">
        <button
          v-for="d in GRID_DENSITY_PRESETS"
          :key="d"
          :class="{ 'is-active': prefs.gridDensity === d }"
          @click="setDensity(d)"
        >
          {{ d }}
        </button>
        <input
          class="text-input"
          style="height: 26px; width: 74px; margin-left: 6px"
          type="number"
          :min="GRID_DENSITY_MIN"
          :max="GRID_DENSITY_MAX"
          :value="prefs.gridDensity"
          @change="setDensity(($event.target as HTMLInputElement).valueAsNumber)"
        />
      </div>
      <div class="pref-hint">自定义范围 {{ GRID_DENSITY_MIN }}–{{ GRID_DENSITY_MAX }}（场景单位，随缩放变化）</div>
    </div>

    <div class="field">
      <div class="field-label">动效与显示</div>
      <label class="checkbox">
        <input
          type="checkbox"
          :checked="prefs.reduceMotion"
          @change="update({ reduceMotion: ($event.target as HTMLInputElement).checked })"
        />
        减少动效（激光不淡出、吸附高亮不闪）
      </label>
      <label class="checkbox">
        <input
          type="checkbox"
          :checked="prefs.showStats"
          @change="update({ showStats: ($event.target as HTMLInputElement).checked })"
        />
        显示缩放比与元素数
      </label>
      <label class="checkbox">
        <input
          type="checkbox"
          :checked="prefs.showSelectionBox"
          @change="update({ showSelectionBox: ($event.target as HTMLInputElement).checked })"
        />
        显示选中框（关闭后不画包围盒与缩放手柄）
      </label>
    </div>

    <!-- 吸附 -->
    <div class="pref-divider">智能吸附</div>
    <div class="field">
      <label class="checkbox">
        <input
          type="checkbox"
          :checked="prefs.snap.enabled"
          @change="updateSnap({ enabled: ($event.target as HTMLInputElement).checked })"
        />
        开启吸附（拖拽时按住 Alt 临时关闭）
      </label>
      <label class="checkbox">
        <input
          type="checkbox"
          :checked="prefs.snap.objectSnap"
          @change="updateSnap({ objectSnap: ($event.target as HTMLInputElement).checked })"
        />
        吸附到元素（边与中心）
      </label>
      <label class="checkbox">
        <input
          type="checkbox"
          :checked="prefs.snap.gridSnap"
          @change="updateSnap({ gridSnap: ($event.target as HTMLInputElement).checked })"
        />
        吸附到网格（与元素吸附互不影响）
      </label>
      <label class="checkbox">
        <input
          type="checkbox"
          :checked="prefs.snap.equalSpacing"
          @change="updateSnap({ equalSpacing: ($event.target as HTMLInputElement).checked })"
        />
        等距吸附（阈值更高，避免误触发）
      </label>
    </div>

    <div class="field">
      <div class="field-label"><span>吸附阈值</span><span>{{ prefs.snap.threshold }}px</span></div>
      <div class="slider-row">
        <input
          type="range"
          min="4"
          max="20"
          step="1"
          :value="prefs.snap.threshold"
          @input="updateSnap({ threshold: Number(($event.target as HTMLInputElement).value) })"
        />
      </div>
    </div>

    <div class="field">
      <div class="field-label">吸附参考线</div>
      <div class="seg">
        <button
          v-for="g in GUIDE_LIST"
          :key="g.value"
          :class="{ 'is-active': prefs.snap.guide === g.value }"
          @click="updateSnap({ guide: g.value as GuideMode })"
        >
          {{ g.label }}
        </button>
      </div>
      <div class="pref-hint">默认完全关闭；关掉参考线时，被对齐的元素仍会浅色高亮约 120ms。</div>
    </div>

    <!-- 绘制 -->
    <div class="pref-divider">绘制</div>
    <div class="field">
      <div class="field-label"><span>笔锋强度</span><span>{{ prefs.penStrength }}</span></div>
      <div class="slider-row">
        <input
          type="range"
          min="0"
          max="100"
          step="1"
          :value="prefs.penStrength"
          @input="update({ penStrength: Number(($event.target as HTMLInputElement).value) })"
        />
      </div>
      <div class="pref-hint">0 = 等宽；越大越「快细慢粗」。数位板/触屏笔有真实压感时优先用真实值。</div>
    </div>
    <label class="checkbox">
      <input
        type="checkbox"
        :checked="prefs.stickyTool"
        @change="update({ stickyTool: ($event.target as HTMLInputElement).checked })"
      />
      粘滞工具（画完不弹回选择，可连续画同类图形）
    </label>

    <!-- 新元素默认样式已统一到属性面板（未选中元素时编辑），这里不再重复 -->
    <div class="pref-hint" style="margin-top: 10px">
      新元素的描边、填充、字号等默认样式，请直接在右侧属性面板（未选中任何元素时）调整；偏好设置里不再重复提供。
    </div>

    <!-- 历史与存储 -->
    <div class="pref-divider">历史与存储</div>
    <div class="field">
      <div class="field-label"><span>撤销步数上限</span><span>{{ prefs.undoLimit }}</span></div>
      <div class="slider-row">
        <input
          type="range"
          min="10"
          max="500"
          step="10"
          :value="prefs.undoLimit"
          @input="update({ undoLimit: Number(($event.target as HTMLInputElement).value) })"
        />
      </div>
    </div>
    <div class="field">
      <div class="field-label"><span>自动保存间隔（自动快照）</span><span>{{ prefs.autosaveInterval }} 秒</span></div>
      <div class="slider-row">
        <input
          type="range"
          min="15"
          max="300"
          step="5"
          :value="prefs.autosaveInterval"
          @input="update({ autosaveInterval: Number(($event.target as HTMLInputElement).value) })"
        />
      </div>
      <div class="pref-hint">当前画布始终在停手 0.7 秒后写回本地；这里是历史快照的间隔。</div>
    </div>

    <!-- 导出 -->
    <div class="pref-divider">导出默认值</div>
    <div class="field">
      <div class="field-label">PNG 默认倍率</div>
      <div class="seg">
        <button v-for="s in [1, 2, 3, 4]" :key="s" :class="{ 'is-active': prefs.exportScale === s }" @click="update({ exportScale: s })">
          {{ s }}x
        </button>
      </div>
    </div>
    <label class="checkbox">
      <input
        type="checkbox"
        :checked="prefs.exportTransparent"
        @change="update({ exportTransparent: ($event.target as HTMLInputElement).checked })"
      />
      默认导出透明背景
    </label>

    <!-- 快捷键一览 -->
    <div class="pref-divider">快捷键一览</div>
    <div class="shortcut-grid">
      <div v-for="group in SHORTCUT_GROUPS" :key="group.title" class="shortcut-group">
        <div class="shortcut-title">{{ group.title }}</div>
        <div v-for="item in group.items" :key="item.label" class="shortcut-row">
          <span>{{ item.label }}</span>
          <span class="kbd">{{ item.keys }}</span>
        </div>
      </div>
    </div>

    <template #footer>
      <button class="btn ghost" @click="resetAll">恢复默认</button>
      <button class="btn" @click="emit('close')">完成</button>
    </template>
  </Modal>
</template>
