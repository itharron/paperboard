<script setup lang="ts">
import { computed, inject } from 'vue'
import Icon from './Icon.vue'
import { BOARD_KEY, SNAP_KEY } from './context'
import type {
  ArrowheadStyle,
  ElementStyle,
  ElementType,
  FillStyle,
  StrokeStyle,
  TextAlign,
} from '../engine/types'

const boardRef = inject(BOARD_KEY)!
const snap = inject(SNAP_KEY)!

/** 面板可渲染的字段 */
type StyleField =
  | 'strokeColor'
  | 'backgroundColor'
  | 'fillStyle'
  | 'strokeWidth'
  | 'strokeStyle'
  | 'roughness'
  | 'opacity'
  | 'roundness'
  | 'arrowheads'
  | 'fontSize'
  | 'fontFamily'
  | 'textAlign'
  | 'penStrength'
  | 'markerAlpha'
  | 'eraserSize'

/** 面板的「类型键」：普通元素按 type，自由笔再按笔具细分（pen / brush / marker） */
type StyleKey = ElementType | 'brush' | 'marker'

/** 固定排列顺序：多选取并集时渲染次序也稳定 */
const FIELD_ORDER: StyleField[] = [
  'fontSize',
  'fontFamily',
  'strokeColor',
  'backgroundColor',
  'fillStyle',
  'strokeWidth',
  'strokeStyle',
  'roughness',
  'opacity',
  'roundness',
  'arrowheads',
  'textAlign',
  'penStrength',
  'markerAlpha',
  'eraserSize',
]

/** 矩形/菱形/椭圆共用的那套 */
const SHAPE_FIELDS: StyleField[] = [
  'strokeColor',
  'backgroundColor',
  'fillStyle',
  'strokeWidth',
  'strokeStyle',
  'roughness',
  'opacity',
]

/** 每种元素声明自己支持的属性集合，面板只渲染集合内的项，集合外直接不渲染 */
const TYPE_SCHEMA: Record<string, StyleField[]> = {
  rectangle: [...SHAPE_FIELDS, 'roundness'],
  diamond: [...SHAPE_FIELDS],
  ellipse: [...SHAPE_FIELDS],
  freedraw: ['strokeColor', 'strokeWidth', 'opacity', 'penStrength'],
  brush: ['strokeColor', 'strokeWidth', 'opacity', 'penStrength'],
  marker: ['strokeColor', 'strokeWidth', 'markerAlpha', 'opacity'],
  line: ['strokeColor', 'strokeWidth', 'strokeStyle', 'opacity'],
  arrow: ['strokeColor', 'strokeWidth', 'strokeStyle', 'opacity', 'arrowheads'],
  text: ['fontSize', 'fontFamily', 'strokeColor', 'opacity', 'textAlign'],
  image: ['opacity'],
  frame: [],
}

/** 绘制工具对应哪种类型（未选中元素时按它预览「新元素默认样式」） */
const TOOL_TYPE: Partial<Record<string, StyleKey>> = {
  rectangle: 'rectangle',
  ellipse: 'ellipse',
  diamond: 'diamond',
  arrow: 'arrow',
  line: 'line',
  freedraw: 'freedraw',
  brush: 'brush',
  marker: 'marker',
  text: 'text',
  image: 'image',
}

/** 单个元素的类型键：自由笔按 strokeKind 细分 */
function keyOfElement(el: { type: ElementType; strokeKind?: string }): StyleKey {
  if (el.type !== 'freedraw') return el.type
  if (el.strokeKind === 'brush') return 'brush'
  if (el.strokeKind === 'marker') return 'marker'
  return 'freedraw'
}

const STROKE_COLORS = ['#1e1e1e', '#e03131', '#2f9e44', '#1971c2', '#f08c00']
const BACKGROUND_COLORS = ['transparent', '#ffc9c9', '#b2f2bb', '#a5d8ff', '#ffec99']

const style = computed<ElementStyle>(() => snap.value?.selectionStyle ?? snap.value!.style)
const hasSelection = computed(() => snap.value?.hasSelection ?? false)

const selectedTypes = computed<StyleKey[]>(() => {
  const s = snap.value
  if (!s) return []
  const types = new Set<StyleKey>()
  for (const id of s.selection) {
    const el = boardRef.value?.scene.get(id)
    if (el) types.add(keyOfElement(el))
  }
  return [...types]
})

/** 当前上下文的主类型（选中优先，其次当前工具） */
const kind = computed<StyleKey | null>(() => {
  const s = snap.value
  if (!s) return null
  if (s.hasSelection && selectedTypes.value.length === 1) return selectedTypes.value[0]
  if (!s.hasSelection) return TOOL_TYPE[s.tool] ?? null
  return null
})

/** 当前上下文要显示的字段：擦除工具只给橡皮尺寸；否则按选中的元素类型（或当前工具的默认类型）取并集 */
const fields = computed<StyleField[]>(() => {
  const s = snap.value
  if (!s) return []
  if (s.tool === 'eraser') return ['eraserSize']
  const types = s.hasSelection
    ? selectedTypes.value
    : TOOL_TYPE[s.tool]
      ? [TOOL_TYPE[s.tool]!]
      : []
  if (!types.length) return []
  const allowed = new Set<StyleField>()
  for (const t of types) for (const f of TYPE_SCHEMA[t]) allowed.add(f)
  return FIELD_ORDER.filter((f) => allowed.has(f))
})

const has = (field: StyleField) => fields.value.includes(field)
/** 什么都没有就不占地方（例如选择工具未选中元素） */
const visible = computed(() => fields.value.length > 0 || hasSelection.value)

const title = computed(() => {
  const s = snap.value
  if (!s) return ''
  if (s.hasSelection) return '已选中元素'
  if (s.tool === 'eraser') return '橡皮'
  return '新元素默认样式'
})

/** 只涉及文本时，描边色就是「文字色」 */
const strokeLabel = computed(() => {
  const s = snap.value
  const types = s?.hasSelection ? selectedTypes.value : s && TOOL_TYPE[s.tool] ? [TOOL_TYPE[s.tool]!] : []
  return types.length > 0 && types.every((t) => t === 'text') ? '文字色' : '描边'
})

const penStrength = computed(() => snap.value?.prefs.penStrength ?? 0)
const eraserSize = computed(() => snap.value?.prefs.eraserSize ?? 12)

/** 毛笔 / 荧光笔的笔宽是「笔具参数」（偏好），图形描边宽度是元素样式，两套不能互相污染 */
const activeWidth = computed(() => {
  const s = snap.value
  if (s?.hasSelection) return style.value.strokeWidth
  if (kind.value === 'brush') return s?.prefs.brushWidth ?? 14
  if (kind.value === 'marker') return s?.prefs.markerWidth ?? 20
  return style.value.strokeWidth
})

const markerAlpha = computed(() => {
  const s = snap.value
  if (s?.hasSelection) {
    const el = s.selection.map((id) => boardRef.value?.scene.get(id)).find((e) => e?.strokeKind === 'marker')
    if (el?.markerAlpha != null) return el.markerAlpha
  }
  return s?.prefs.markerAlpha ?? 0.3
})

function applyWidth(v: number) {
  const k = kind.value
  if (k === 'brush' || k === 'marker') {
    boardRef.value?.setPenWidth(k, v)
    return
  }
  apply({ strokeWidth: v }, 'strokeWidth')
}

function applyMarkerAlpha(v: number) {
  boardRef.value?.setMarkerAlphaForSelection(v)
}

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

/** 笔宽档位：图形按描边宽度，毛笔 / 荧光笔按各自的笔具档位 */
const widthPresets = computed(() => {
  if (kind.value === 'brush') return [
    { value: 9, label: '小楷' },
    { value: 14, label: '中楷' },
    { value: 22, label: '大斗' },
  ]
  if (kind.value === 'marker') return [
    { value: 12, label: '细' },
    { value: 20, label: '中' },
    { value: 30, label: '宽' },
  ]
  return [
    { value: 1, label: '细' },
    { value: 2, label: '中' },
    { value: 4, label: '粗' },
  ]
})

/** 荧光笔的固定不透明度档位 */
const MARKER_ALPHAS = [
  { value: 0.2, label: '20%' },
  { value: 0.35, label: '35%' },
  { value: 0.5, label: '50%' },
]

const roughnessLevels = [
  { value: 0, label: '顺滑' },
  { value: 1, label: '手绘' },
  { value: 2, label: '涂鸦' },
]
</script>

<template>
  <div v-if="visible" class="style-panel panel">
    <div class="style-panel-title">
      <span>{{ title }}</span>
      <span style="display: flex; align-items: center; gap: 4px; pointer-events: auto">
        <span v-if="hasSelection" class="tag">{{ snap?.selectedCount }} 项</span>
        <button
          class="icon-btn"
          style="width: 20px; height: 20px"
          title="收起属性面板 Ctrl+Shift+P"
          @click="boardRef?.toggleStylePanel()"
        >
          <Icon name="chevronDown" :size="13" style="transform: rotate(90deg)" />
        </button>
      </span>
    </div>

    <!-- 字号 -->
    <div v-if="has('fontSize')" class="field">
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

    <!-- 字体 -->
    <div v-if="has('fontFamily')" class="field">
      <div class="field-label">字体</div>
      <div class="seg">
        <button :class="{ 'is-active': style.fontFamily === 1 }" @click="apply({ fontFamily: 1 })">手写</button>
        <button :class="{ 'is-active': style.fontFamily === 2 }" @click="apply({ fontFamily: 2 })">无衬线</button>
        <button :class="{ 'is-active': style.fontFamily === 3 }" @click="apply({ fontFamily: 3 })">等宽</button>
      </div>
    </div>

    <!-- 描边色 / 文字色 -->
    <div v-if="has('strokeColor')" class="field">
      <div class="field-label">{{ strokeLabel }}</div>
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
        <label class="swatch-custom" :title="`自定义${strokeLabel}`">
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
    <div v-if="has('backgroundColor')" class="field">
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
    <div v-if="has('fillStyle')" class="field">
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

    <!-- 笔宽 / 描边宽度 -->
    <div v-if="has('strokeWidth')" class="field">
      <div class="field-label">{{ kind === 'brush' ? '笔宽（毛笔）' : kind === 'marker' ? '笔宽（荧光笔）' : '描边宽度' }}</div>
      <div class="seg">
        <button
          v-for="w in widthPresets"
          :key="w.value"
          :class="{ 'is-active': activeWidth === w.value }"
          @click="applyWidth(w.value)"
        >
          {{ w.label }}
        </button>
      </div>
    </div>

    <!-- 描边风格（虚线） -->
    <div v-if="has('strokeStyle')" class="field">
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
    <div v-if="has('roughness')" class="field">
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
    <div v-if="has('opacity')" class="field">
      <div class="field-label"><span>不透明度</span><span>{{ opacity }}%</span></div>
      <div class="slider-row">
        <input v-model.number="opacity" type="range" min="10" max="100" step="5" />
      </div>
    </div>

    <!-- 圆角 -->
    <div v-if="has('roundness')" class="field">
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

    <!-- 箭头起点/终点 -->
    <div v-if="has('arrowheads')" class="field">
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

    <!-- 文字对齐 -->
    <div v-if="has('textAlign')" class="field">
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

    <!-- 荧光笔整层不透明度档位 -->
    <div v-if="has('markerAlpha')" class="field">
      <div class="field-label"><span>整层不透明度</span><span>{{ Math.round(markerAlpha * 100) }}%</span></div>
      <div class="seg">
        <button
          v-for="a in MARKER_ALPHAS"
          :key="a.value"
          :class="{ 'is-active': Math.abs(markerAlpha - a.value) < 0.01 }"
          @click="applyMarkerAlpha(a.value)"
        >
          {{ a.label }}
        </button>
      </div>
    </div>

    <!-- 笔锋强度 -->
    <div v-if="has('penStrength')" class="field">
      <div class="field-label">
        <span>{{ kind === 'brush' ? '铺毫强度' : '笔锋强度' }}</span><span>{{ penStrength }}</span>
      </div>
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

    <!-- 橡皮尺寸 -->
    <div v-if="has('eraserSize')" class="field">
      <div class="field-label"><span>橡皮尺寸</span><span>{{ eraserSize }}</span></div>
      <div class="slider-row">
        <input
          type="range"
          min="4"
          max="64"
          step="1"
          :value="eraserSize"
          @input="boardRef?.setEraserSize(Number(($event.target as HTMLInputElement).value))"
        />
      </div>
    </div>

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
