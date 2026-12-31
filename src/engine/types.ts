/**
 * 元素数据模型（纯 JSON）。
 * 字段命名与 Excalidraw 的 .excalidraw 文件规范保持一致，便于以后互操作。
 */

export type ElementType =
  | 'rectangle'
  | 'ellipse'
  | 'diamond'
  | 'arrow'
  | 'line'
  | 'freedraw'
  | 'text'
  | 'image'
  | 'frame'

export type FillStyle = 'solid' | 'hachure' | 'cross-hatch'
export type StrokeStyle = 'solid' | 'dashed' | 'dotted'
export type TextAlign = 'left' | 'center' | 'right'
export type Theme = 'light' | 'dark'
/** 主题偏好：跟随系统 */
export type ThemePref = Theme | 'system'

/** 背景图案 */
export type BackgroundPattern = 'none' | 'dots' | 'grid-fine' | 'grid-bold' | 'isometric' | 'ruled'

/** 吸附参考线的显示方式 */
export type GuideMode = 'off' | 'short' | 'full'

/** 箭头端点样式（命名与 Excalidraw 对齐） */
export type ArrowheadStyle = 'none' | 'arrow' | 'triangle' | 'bar' | 'dot'

/** 元素局部坐标点：[x, y] */
export type Point = [number, number]

export interface BoundElement {
  id: string
  type: 'arrow' | 'text'
}

/** 箭头端点绑定：focus 是元素中心到边界点的极角（弧度） */
export interface PointBinding {
  elementId: string
  focus: number
  gap: number
}

export interface BinaryFileData {
  id: string
  mimeType: string
  dataURL: string
  created: number
}

export interface PbElement {
  id: string
  type: ElementType
  x: number
  y: number
  width: number
  height: number
  angle: number

  strokeColor: string
  backgroundColor: string
  fillStyle: FillStyle
  strokeStyle: StrokeStyle
  strokeWidth: number
  roughness: number
  opacity: number

  seed: number
  versionNonce: number
  version: number

  groupIds: string[]
  isDeleted: boolean

  boundElements: BoundElement[] | null
  containerId: string | null
  startBinding: PointBinding | null
  endBinding: PointBinding | null

  text: string
  fontSize: number
  fontFamily: number
  textAlign: TextAlign

  /** 线与箭头的局部坐标点（相对元素 x/y） */
  points: Point[]

  /** 自由笔每点的笔宽系数（1 = strokeWidth），与 points 等长；为空时按等宽绘制 */
  pressures?: number[]
  /** 笔宽是否由「速度 + 方向」模拟（鼠标等无压感设备） */
  simulatePressure?: boolean
  startArrowhead?: ArrowheadStyle | null
  endArrowhead?: ArrowheadStyle | null

  fileId?: string
  frameId?: string | null
  locked?: boolean
  roundness?: { type: number } | null
  link?: string | null
  /** frame 名称 */
  name?: string
  /** 文本原始内容（编辑中保留换行） */
  originalText?: string
}

/** 当前绘制样式（新建元素时套用） */
export interface ElementStyle {
  strokeColor: string
  backgroundColor: string
  fillStyle: FillStyle
  strokeStyle: StrokeStyle
  strokeWidth: number
  roughness: number
  opacity: number
  fontSize: number
  fontFamily: number
  textAlign: TextAlign
  roundness: { type: number } | null
  startArrowhead: ArrowheadStyle
  endArrowhead: ArrowheadStyle
}

export interface Bounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export interface Viewport {
  scrollX: number
  scrollY: number
  zoom: number
}

/** 文档级 appState（写进 .excalidraw 文件） */
export interface AppStateDoc {
  viewBackgroundColor: string
  gridSize: number | null
  scrollX: number
  scrollY: number
  zoom: number
  selectedIds?: string[]
  theme?: Theme
  /** 背景图案与密度（便于分享/文件还原外观） */
  gridPattern?: BackgroundPattern
  gridDensity?: number
}

export interface SceneDocument {
  type: 'excalidraw'
  version: number
  source: string
  elements: PbElement[]
  appState: AppStateDoc
  files: Record<string, BinaryFileData>
}
