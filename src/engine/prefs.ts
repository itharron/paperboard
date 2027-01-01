/**
 * 用户偏好：全部持久化到 localStorage，改动即时生效。
 * 只放「跨会话」的界面/输入习惯，不含场景数据。
 */
import type {
  ArrowheadStyle,
  BackgroundPattern,
  FillStyle,
  GuideMode,
  StrokeStyle,
  Theme,
  ThemePref,
} from './types'

export const PREF_KEY = 'paperboard:prefs:v1'
/** 旧版本只存过主题，迁移时读它 */
const LEGACY_THEME_KEY = 'paperboard:theme'

export interface SnapPreferences {
  /** 总开关 */
  enabled: boolean
  /** 吸附到元素（对齐元素的边/中心） */
  objectSnap: boolean
  /** 吸附到网格（吸附到背景图案的格线） */
  gridSnap: boolean
  /** 等距吸附（与其它元素保持同样间隔） */
  equalSpacing: boolean
  /** 吸附阈值（屏幕像素，4–20） */
  threshold: number
  /** 参考线显示方式 */
  guide: GuideMode
}

export interface DefaultStylePreferences {
  strokeColor: string
  backgroundColor: string
  fillStyle: FillStyle
  strokeWidth: number
  strokeStyle: StrokeStyle
  roughness: number
  fontSize: number
  fontFamily: number
  startArrowhead: ArrowheadStyle
  endArrowhead: ArrowheadStyle
}

export interface Preferences {
  theme: ThemePref
  pattern: BackgroundPattern
  /** 背景图案密度（场景单位，4–200） */
  gridDensity: number
  /** 浅色主题下的画布底色 */
  backgroundLight: string
  /** 深色主题下的画布底色 */
  backgroundDark: string
  /** 是否绘制选中包围盒与缩放手柄（关闭后一律不画） */
  showSelectionBox: boolean
  snap: SnapPreferences
  /** 笔锋强度 0–100 */
  penStrength: number
  /** 毛笔笔宽（场景单位，2–64） */
  brushWidth: number
  /** 荧光笔笔宽（场景单位，4–64） */
  markerWidth: number
  /** 荧光笔整层不透明度档位（0.05–0.9） */
  markerAlpha: number
  /** 属性面板是否展开（折叠状态跨会话保留） */
  showStylePanel: boolean
  /** 橡皮尺寸（屏幕像素，4–64） */
  eraserSize: number
  /** 粘滞工具：画完不弹回选择 */
  stickyTool: boolean
  defaultStyle: DefaultStylePreferences
  /** 撤销步数上限 */
  undoLimit: number
  /** 自动快照间隔（秒） */
  autosaveInterval: number
  exportScale: number
  exportTransparent: boolean
  /** 减少动效：激光不淡出、吸附高亮不闪 */
  reduceMotion: boolean
  /** 显示缩放比与元素数 */
  showStats: boolean
}

export const GRID_DENSITY_PRESETS = [10, 16, 20, 32]
export const GRID_DENSITY_MIN = 4
export const GRID_DENSITY_MAX = 200

/** 主题自带底色（「恢复主题默认」回到这里） */
export const THEME_DEFAULT_BACKGROUND: Record<Theme, string> = {
  light: '#ffffff',
  dark: '#121212',
}

/** 画布底色预设：明暗各一套，随主题切换只影响对应主题下的底色 */
export const CANVAS_BACKGROUND_PRESETS: Record<Theme, { label: string; color: string }[]> = {
  light: [
    { label: '纯白', color: '#ffffff' },
    { label: '米白', color: '#faf8f0' },
    { label: '浅灰', color: '#f1f3f5' },
    { label: '浅蓝', color: '#eaf2fb' },
    { label: '护眼绿', color: '#eaf5ea' },
  ],
  dark: [
    { label: '深灰', color: '#1e1e1e' },
    { label: '深蓝', color: '#121a2b' },
    { label: '纯黑', color: '#000000' },
  ],
}

/** 深/浅主题各自往这个锚点色靠，避免刺眼反差 */
const DARK_BACKGROUND_ANCHOR = { r: 18, g: 18, b: 18 }
const LIGHT_BACKGROUND_ANCHOR = { r: 255, g: 255, b: 255 }

function parseHexColor(color: string): { r: number; g: number; b: number } | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim())
  if (!m) return null
  let raw = m[1]
  if (raw.length === 3) raw = raw[0] + raw[0] + raw[1] + raw[1] + raw[2] + raw[2]
  return {
    r: parseInt(raw.slice(0, 2), 16),
    g: parseInt(raw.slice(2, 4), 16),
    b: parseInt(raw.slice(4, 6), 16),
  }
}

function toHexColor(c: { r: number; g: number; b: number }): string {
  return (
    '#' +
    [c.r, c.g, c.b]
      .map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0'))
      .join('')
  )
}

function mixRgb(
  from: { r: number; g: number; b: number },
  to: { r: number; g: number; b: number },
  k: number,
): { r: number; g: number; b: number } {
  return {
    r: from.r + (to.r - from.r) * k,
    g: from.g + (to.g - from.g) * k,
    b: from.b + (to.b - from.b) * k,
  }
}

/** 相对亮度（0–1），用来判断底色和当前主题是否冲突 */
export function colorLuminance(color: string): number | null {
  const rgb = parseHexColor(color)
  if (!rgb) return null
  const [r, g, b] = [rgb.r, rgb.g, rgb.b].map((v) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/**
 * 画布底色与主题的自动调和：深色主题压暗过亮的底色，浅色主题提亮过暗的底色，
 * 只改明暗、保留色相。非 hex（transparent / rgba）原样返回。
 */
export function harmonizeCanvasBackground(
  color: string,
  theme: Theme,
): { color: string; adjusted: boolean } {
  const rgb = parseHexColor(color)
  const lum = colorLuminance(color)
  if (!rgb || lum === null) return { color, adjusted: false }
  if (theme === 'dark' && lum > 0.3) {
    const k = Math.min(1, (lum - 0.3) / 0.7)
    return { color: toHexColor(mixRgb(rgb, DARK_BACKGROUND_ANCHOR, 0.7 + 0.22 * k)), adjusted: true }
  }
  if (theme === 'light' && lum < 0.5) {
    const k = Math.min(1, (0.5 - lum) / 0.5)
    return { color: toHexColor(mixRgb(rgb, LIGHT_BACKGROUND_ANCHOR, 0.6 + 0.3 * k)), adjusted: true }
  }
  return { color, adjusted: false }
}

export const DEFAULT_PREFS: Preferences = {
  theme: 'light',
  pattern: 'dots',
  gridDensity: 20,
  backgroundLight: THEME_DEFAULT_BACKGROUND.light,
  backgroundDark: THEME_DEFAULT_BACKGROUND.dark,
  showSelectionBox: true,
  snap: {
    enabled: true,
    objectSnap: true,
    gridSnap: false,
    equalSpacing: false,
    threshold: 8,
    guide: 'off',
  },
  penStrength: 55,
  brushWidth: 14,
  markerWidth: 20,
  markerAlpha: 0.3,
  showStylePanel: true,
  eraserSize: 12,
  stickyTool: true,
  defaultStyle: {
    strokeColor: '#1e1e1e',
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 2,
    strokeStyle: 'solid',
    roughness: 1,
    fontSize: 20,
    fontFamily: 1,
    startArrowhead: 'none',
    endArrowhead: 'arrow',
  },
  undoLimit: 100,
  autosaveInterval: 90,
  exportScale: 2,
  exportTransparent: false,
  reduceMotion: false,
  showStats: true,
}

const clampNum = (v: unknown, min: number, max: number, fallback: number) => {
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

const oneOf = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(v as T) ? (v as T) : fallback

const isHexColor = (v: unknown): v is string =>
  typeof v === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v.trim())

export const PATTERN_LIST: { value: BackgroundPattern; label: string }[] = [
  { value: 'none', label: '无' },
  { value: 'dots', label: '点阵' },
  { value: 'grid-fine', label: '细网格' },
  { value: 'grid-bold', label: '粗网格' },
  { value: 'isometric', label: '等距网格' },
  { value: 'ruled', label: '横线纸' },
]

export const GUIDE_LIST: { value: GuideMode; label: string }[] = [
  { value: 'off', label: '完全关闭' },
  { value: 'short', label: '短线段（约 40px）' },
  { value: 'full', label: '完整贯穿线' },
]

export const ARROWHEAD_LIST: { value: ArrowheadStyle; label: string }[] = [
  { value: 'none', label: '无' },
  { value: 'arrow', label: '箭头' },
  { value: 'triangle', label: '实心三角' },
  { value: 'bar', label: '横杠' },
  { value: 'dot', label: '圆点' },
]

/** 补齐/纠正外部传入的偏好（含旧版本迁移） */
export function normalizePreferences(raw: unknown): Preferences {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Partial<Preferences> & {
    snap?: Partial<SnapPreferences>
    defaultStyle?: Partial<DefaultStylePreferences>
  }
  const snap: Partial<SnapPreferences> = (obj.snap ?? {}) as Partial<SnapPreferences>
  const ds: Partial<DefaultStylePreferences> = (obj.defaultStyle ?? {}) as Partial<DefaultStylePreferences>
  const base = DEFAULT_PREFS
  return {
    theme: oneOf(obj.theme, ['light', 'dark', 'system'] as const, base.theme),
    pattern: oneOf(
      obj.pattern,
      ['none', 'dots', 'grid-fine', 'grid-bold', 'isometric', 'ruled'] as const,
      base.pattern,
    ),
    gridDensity: Math.round(clampNum(obj.gridDensity, GRID_DENSITY_MIN, GRID_DENSITY_MAX, base.gridDensity)),
    backgroundLight: isHexColor(obj.backgroundLight) ? obj.backgroundLight : base.backgroundLight,
    backgroundDark: isHexColor(obj.backgroundDark) ? obj.backgroundDark : base.backgroundDark,
    showSelectionBox:
      typeof obj.showSelectionBox === 'boolean' ? obj.showSelectionBox : base.showSelectionBox,
    snap: {
      enabled: typeof snap.enabled === 'boolean' ? snap.enabled : base.snap.enabled,
      objectSnap: typeof snap.objectSnap === 'boolean' ? snap.objectSnap : base.snap.objectSnap,
      gridSnap: typeof snap.gridSnap === 'boolean' ? snap.gridSnap : base.snap.gridSnap,
      equalSpacing: typeof snap.equalSpacing === 'boolean' ? snap.equalSpacing : base.snap.equalSpacing,
      threshold: Math.round(clampNum(snap.threshold, 4, 20, base.snap.threshold)),
      guide: oneOf(snap.guide, ['off', 'short', 'full'] as const, base.snap.guide),
    },
    penStrength: Math.round(clampNum(obj.penStrength, 0, 100, base.penStrength)),
    brushWidth: Math.round(clampNum(obj.brushWidth, 2, 64, base.brushWidth)),
    markerWidth: Math.round(clampNum(obj.markerWidth, 4, 64, base.markerWidth)),
    markerAlpha: clampNum(obj.markerAlpha, 0.05, 0.9, base.markerAlpha),
    showStylePanel: typeof obj.showStylePanel === 'boolean' ? obj.showStylePanel : base.showStylePanel,
    eraserSize: Math.round(clampNum(obj.eraserSize, 4, 64, base.eraserSize)),
    stickyTool: typeof obj.stickyTool === 'boolean' ? obj.stickyTool : base.stickyTool,
    defaultStyle: {
      strokeColor: typeof ds.strokeColor === 'string' ? ds.strokeColor : base.defaultStyle.strokeColor,
      backgroundColor:
        typeof ds.backgroundColor === 'string' ? ds.backgroundColor : base.defaultStyle.backgroundColor,
      fillStyle: oneOf(ds.fillStyle, ['solid', 'hachure', 'cross-hatch'] as const, base.defaultStyle.fillStyle),
      strokeWidth: clampNum(ds.strokeWidth, 1, 16, base.defaultStyle.strokeWidth),
      strokeStyle: oneOf(ds.strokeStyle, ['solid', 'dashed', 'dotted'] as const, base.defaultStyle.strokeStyle),
      roughness: clampNum(ds.roughness, 0, 2, base.defaultStyle.roughness),
      fontSize: Math.round(clampNum(ds.fontSize, 8, 96, base.defaultStyle.fontSize)),
      fontFamily: Math.round(clampNum(ds.fontFamily, 1, 3, base.defaultStyle.fontFamily)),
      startArrowhead: oneOf(
        ds.startArrowhead,
        ['none', 'arrow', 'triangle', 'bar', 'dot'] as const,
        base.defaultStyle.startArrowhead,
      ),
      endArrowhead: oneOf(
        ds.endArrowhead,
        ['none', 'arrow', 'triangle', 'bar', 'dot'] as const,
        base.defaultStyle.endArrowhead,
      ),
    },
    undoLimit: Math.round(clampNum(obj.undoLimit, 10, 500, base.undoLimit)),
    autosaveInterval: Math.round(clampNum(obj.autosaveInterval, 15, 900, base.autosaveInterval)),
    exportScale: clampNum(obj.exportScale, 1, 4, base.exportScale),
    exportTransparent:
      typeof obj.exportTransparent === 'boolean' ? obj.exportTransparent : base.exportTransparent,
    reduceMotion: typeof obj.reduceMotion === 'boolean' ? obj.reduceMotion : base.reduceMotion,
    showStats: typeof obj.showStats === 'boolean' ? obj.showStats : base.showStats,
  }
}

export function loadPreferences(): Preferences {
  try {
    const text = localStorage.getItem(PREF_KEY)
    if (text) return normalizePreferences(JSON.parse(text))
    // 旧版本只有主题开关，迁移一次
    const legacy = localStorage.getItem(LEGACY_THEME_KEY)
    if (legacy === 'dark' || legacy === 'light') {
      return normalizePreferences({ ...DEFAULT_PREFS, theme: legacy })
    }
  } catch {
    /* localStorage 不可用时用默认值 */
  }
  return normalizePreferences(null)
}

export function savePreferences(prefs: Preferences) {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify(prefs))
  } catch {
    /* 忽略配额/隐私模式错误 */
  }
}

/** 系统主题（跟随系统时使用） */
export function systemPrefersDark(): boolean {
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  } catch {
    return false
  }
}
