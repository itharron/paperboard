<script setup lang="ts">
import { computed, inject } from 'vue'
import Icon from './Icon.vue'
import { BOARD_KEY, SNAP_KEY } from './context'
import type { ArrowheadStyle, ElementStyle, FillStyle, StrokeStyle, TextAlign } from '../engine/types'

const boardRef = inject(BOARD_KEY)!
const snap = inject(SNAP_KEY)!

const STROKE_COLORS = ['#1e1e1e', '#e03131', '#2f9e44', '#1971c2', '#f08c00']
const BACKGROUND_COLORS = ['transparent', '#ffc9c9', '#b2f2bb', '#a5d8ff', '#ffec99']

const style = computed<ElementStyle>(() => snap.value?.selectionStyle ?? snap.value!.style)
const hasSelection = computed(() => snap.value?.hasSelection ?? false)
const showTextFields = computed(
  () => (snap.value?.hasTextSelected ?? false) || snap.value?.tool === 'text',
)
const showFill = computed(() => style.value.backgroundColor !== 'transparent')
const showArrowFields = computed(() => {
  const s = snap.value
  if (!s) return false
  if (s.tool === 'arrow' || s.tool === 'line') return true
  return s.selection.some((id) => {
    const el = boardRef.value?.scene.get(id)
    return el?.type === 'arrow' || el?.type === 'line'
  })
})
const showPenFields = computed(() => {
  const s = snap.value
  if (!s) return false
  if (s.tool === 'freedraw') return true
  return s.selection.some((id) => boardRef.value?.scene.get(id)?.type === 'freedraw')
})
const penStrength = computed(() => snap.value?.prefs.penStrength ?? 0)
const ARROWHEADS: { value: ArrowheadStyle; label: string }[] = [
  { value: 'none', label: '无' },
  { value: 'arrow', label: '箭头' },
  { value: 'triangle', label: '三角' },
  { value: 'bar', label: '横杠' },
  { value: 'dot', label: '圆点' },
]

function apply(patch: Partial<ElementStyle>, key?: string) {
  boardRef.value?.setStyle(patch, key)
}

function setFillStyle(fillStyle: FillStyle) {
  apply({ fillStyle }, 'fillStyle')
}

function setStrokeStyle(strokeStyle: StrokeStyle) {
  apply({ strokeStyle }, 'strokeStyle')
}

function setTextAlign(textAlign: TextAlign) {
  apply({ textAlign }, 'textAlign')
}

const opacity = computed({
  get: () => style.value.opacity,
  set: (v: number) => apply({ opacity: v }, 'opacity'),
})

const FONT_SIZES = [
  { label: 'S', value: 16 },
  { label: 'M', value: 20 },
  { label: 'L', value: 28 },
  { label: 'XL', value: 40 },
]

const strokeWidths = [
  { value: 1, label: '细' },
  { value: 2, label: '中' },
  { value: 4, label: '粗' },
]

const roughnessLevels = [
  { value: 0, label: '顺滑' },
  { value: 1, label: '手绘' },
  { value: 2, label: '涂鸦' },
]
</script>

<template>
  <div class="style-panel panel">
    <!-- 未选中元素时，这个面板就是「新元素默认样式」的唯一入口 -->
    <div class="style-panel-title">
      <span>{{ hasSelection ? '已选中元素' : '新元素默认样式' }}</span>
      <span v-if="hasSelection" class="tag">{{ snap?.selectedCount }} 项</span>
    </div>

    <!-- 描边色 -->
    <div class="field">
      <div class="field-label">描边</div>
      <div class="swatches">
        <button
          v-for="color in STROKE_COLORS"
          :key="color"
          class="swatch"
          :class="{ 'is-active': style.strokeColor === color }"
          :style="{ background: color }"
          :title="color"
          @click="apply({ strokeColor: color }, 'strokeColor')"
        ></button>
        <label class="swatch-custom" title="自定义描边色">
          <span
            class="swatch"
            :style="{ background: style.strokeColor, border: 'none', width: '14px', height: '14px' }"
          ></span>
          <input
            type="color"
            :value="style.strokeColor"
            @input="apply({ strokeColor: ($event.target as HTMLInputElement).value }, 'strokeColor')"
          />
        </label>
      </div>
    </div>

    <!-- 填充色 -->
    <div class="field">
      <div class="field-label">背景</div>
      <div class="swatches">
        <button
          v-for="color in BACKGROUND_COLORS"
          :key="color"
          class="swatch"
          :class="{ 'is-active': style.backgroundColor === color, 'swatch-transparent': color === 'transparent' }"
          :style="color === 'transparent' ? {} : { background: color }"
          :title="color === 'transparent' ? '无填充' : color"
          @click="apply({ backgroundColor: color }, 'backgroundColor')"
        ></button>
        <label class="swatch-custom" title="自定义背景色">
          <span
            class="swatch"
            :style="{
              background: style.backgroundColor === 'transparent' ? '#fff' : style.backgroundColor,
              border: 'none',
              width: '14px',
              height: '14px',
            }"
          ></span>
          <input
            type="color"
            :value="style.backgroundColor === 'transparent' ? '#ffffff' : style.backgroundColor"
            @input="apply({ backgroundColor: ($event.target as HTMLInputElement).value }, 'backgroundColor')"
          />
        </label>
      </div>
    </div>

    <!-- 填充样式 -->
    <div v-if="showFill" class="field">
      <div class="field-label">填充样式</div>
      <div class="seg">
        <button
          :class="{ 'is-active': style.fillStyle === 'solid' }"
          title="实心"
          @click="setFillStyle('solid')"
        >
          <Icon name="fillSolid" :size="15" />
        </button>
        <button
          :class="{ 'is-active': style.fillStyle === 'hachure' }"
          title="斜线"
          @click="setFillStyle('hachure')"
        >
          <Icon name="fillHachure" :size="15" />
        </button>
        <button
          :class="{ 'is-active': style.fillStyle === 'cross-hatch' }"
          title="交叉线"
          @click="setFillStyle('cross-hatch')"
        >
          <Icon name="fillCross" :size="15" />
        </button>
      </div>
    </div>

    <!-- 描边宽度 -->
    <div class="field">
      <div class="field-label">描边宽度</div>
      <div class="seg">
        <button
          v-for="w in strokeWidths"
          :key="w.value"
          :class="{ 'is-active': style.strokeWidth === w.value }"
          @click="apply({ strokeWidth: w.value }, 'strokeWidth')"
        >
          {{ w.label }}
        </button>
      </div>
    </div>

    <!-- 描边风格 -->
    <div class="field">
      <div class="field-label">描边风格</div>
      <div class="seg">
        <button
          :class="{ 'is-active': style.strokeStyle === 'solid' }"
          title="实线"
          @click="setStrokeStyle('solid')"
        >
          <Icon name="strokeSolid" :size="15" />
        </button>
        <button
          :class="{ 'is-active': style.strokeStyle === 'dashed' }"
          title="虚线"
          @click="setStrokeStyle('dashed')"
        >
          <Icon name="strokeDashed" :size="15" />
        </button>
        <button
          :class="{ 'is-active': style.strokeStyle === 'dotted' }"
          title="点线"
          @click="setStrokeStyle('dotted')"
        >
          <Icon name="strokeDotted" :size="15" />
        </button>
      </div>
    </div>

    <!-- 粗糙度 -->
    <div class="field">
      <div class="field-label">粗糙度</div>
      <div class="seg">
        <button
          v-for="level in roughnessLevels"
          :key="level.value"
          :class="{ 'is-active': style.roughness === level.value }"
          @click="apply({ roughness: level.value }, 'roughness')"
        >
          {{ level.label }}
        </button>
      </div>
    </div>

    <!-- 透明度 -->
    <div class="field">
      <div class="field-label"><span>不透明度</span><span>{{ opacity }}%</span></div>
      <div class="slider-row">
        <input v-model.number="opacity" type="range" min="10" max="100" step="5" />
      </div>
    </div>

    <!-- 圆角 -->
    <div class="field">
      <div class="field-label">圆角</div>
      <div class="seg">
        <button
          :class="{ 'is-active': !style.roundness }"
          title="直角"
          @click="apply({ roundness: null }, 'roundness')"
        >
          <Icon name="cornerSharp" :size="15" />
        </button>
        <button
          :class="{ 'is-active': !!style.roundness }"
          title="圆角"
          @click="apply({ roundness: { type: 3 } }, 'roundness')"
        >
          <Icon name="cornerRound" :size="15" />
        </button>
      </div>
    </div>

    <!-- 箭头样式 -->
    <template v-if="showArrowFields">
      <div class="field">
        <div class="field-label">箭头样式</div>
        <div class="pref-row">
          <select
            class="text-input"
            style="height: 26px"
            :value="style.startArrowhead"
            @change="apply({ startArrowhead: ($event.target as HTMLSelectElement).value as ArrowheadStyle }, 'startArrowhead')"
          >
            <option v-for="a in ARROWHEADS" :key="a.value" :value="a.value">起点：{{ a.label }}</option>
          </select>
          <select
            class="text-input"
            style="height: 26px"
            :value="style.endArrowhead"
            @change="apply({ endArrowhead: ($event.target as HTMLSelectElement).value as ArrowheadStyle }, 'endArrowhead')"
          >
            <option v-for="a in ARROWHEADS" :key="a.value" :value="a.value">终点：{{ a.label }}</option>
          </select>
        </div>
      </div>
    </template>

    <!-- 笔锋 -->
    <template v-if="showPenFields">
      <div class="field">
        <div class="field-label"><span>笔锋强度</span><span>{{ penStrength }}</span></div>
        <div class="slider-row">
          <input
            type="range"
            min="0"
            max="100"
            step="1"
            :value="penStrength"
            @input="boardRef?.setPenStrength(Number(($event.target as HTMLInputElement).value))"
          />
        </div>
      </div>
    </template>

    <!-- 文本 -->
    <template v-if="showTextFields">
      <div class="field">
        <div class="field-label">字号</div>
        <div class="seg">
          <button
            v-for="fs in FONT_SIZES"
            :key="fs.value"
            :class="{ 'is-active': style.fontSize === fs.value }"
            @click="apply({ fontSize: fs.value }, 'fontSize')"
          >
            {{ fs.label }}
          </button>
        </div>
      </div>
      <div class="field">
        <div class="field-label">字体</div>
        <div class="seg">
          <button :class="{ 'is-active': style.fontFamily === 1 }" @click="apply({ fontFamily: 1 })">手写</button>
          <button :class="{ 'is-active': style.fontFamily === 2 }" @click="apply({ fontFamily: 2 })">无衬线</button>
          <button :class="{ 'is-active': style.fontFamily === 3 }" @click="apply({ fontFamily: 3 })">等宽</button>
        </div>
      </div>
      <div class="field">
        <div class="field-label">对齐</div>
        <div class="seg">
          <button :class="{ 'is-active': style.textAlign === 'left' }" @click="setTextAlign('left')">
            <Icon name="textLeft" :size="15" />
          </button>
          <button :class="{ 'is-active': style.textAlign === 'center' }" @click="setTextAlign('center')">
            <Icon name="textCenter" :size="15" />
          </button>
          <button :class="{ 'is-active': style.textAlign === 'right' }" @click="setTextAlign('right')">
            <Icon name="textRight" :size="15" />
          </button>
        </div>
      </div>
    </template>

    <!-- 层级与操作 -->
    <template v-if="hasSelection">
      <div class="field">
        <div class="field-label">层级</div>
        <div class="seg">
          <button title="置于顶层" @click="boardRef?.bringToFront()"><Icon name="front" :size="15" /></button>
          <button title="上移一层" @click="boardRef?.bringForward()"><Icon name="forward" :size="15" /></button>
          <button title="下移一层" @click="boardRef?.sendBackward()"><Icon name="backward" :size="15" /></button>
          <button title="置于底层" @click="boardRef?.sendToBack()"><Icon name="back" :size="15" /></button>
        </div>
      </div>
      <div class="field">
        <div class="field-label">操作</div>
        <div class="seg">
          <button title="成组 Ctrl+G" @click="boardRef?.groupSelection()">
            <Icon name="group" :size="15" />
          </button>
          <button title="解组 Ctrl+Shift+G" @click="boardRef?.ungroupSelection()">
            <Icon name="ungroup" :size="15" />
          </button>
          <button title="锁定/解锁" @click="boardRef?.toggleLockSelection()">
            <Icon :name="snap?.lockedSelected ? 'lock' : 'unlock'" :size="15" />
          </button>
          <button title="创建副本 Ctrl+D" @click="boardRef?.duplicateSelection()">
            <Icon name="copy" :size="15" />
          </button>
          <button title="删除 Delete" @click="boardRef?.deleteSelection()">
            <Icon name="trash" :size="15" />
          </button>
        </div>
      </div>
    </template>
  </div>
</template>
