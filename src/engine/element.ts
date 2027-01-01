import { nanoid, randomInteger, randomSeed } from './math'
import { layoutText, naturalTextWidth } from './text'
import type { ElementStyle, ElementType, PbElement, Point } from './types'

export const DEFAULT_STYLE: ElementStyle = {
  strokeColor: '#1e1e1e',
  backgroundColor: 'transparent',
  fillStyle: 'solid',
  strokeStyle: 'solid',
  strokeWidth: 2,
  roughness: 1,
  opacity: 100,
  fontSize: 20,
  fontFamily: 1,
  textAlign: 'left',
  roundness: null,
  startArrowhead: 'none',
  endArrowhead: 'arrow',
}

export const STROKE_PALETTE = ['#1e1e1e', '#e03131', '#2f9e44', '#1971c2', '#f08c00']
export const BACKGROUND_PALETTE = ['transparent', '#ffc9c9', '#b2f2bb', '#a5d8ff', '#ffec99']

export function newVersionNonce() {
  return randomInteger(1, 2147483647)
}

function baseElement(type: ElementType, style: ElementStyle, x: number, y: number): PbElement {
  return {
    id: nanoid(),
    type,
    x,
    y,
    width: 0,
    height: 0,
    angle: 0,
    strokeColor: style.strokeColor,
    backgroundColor: style.backgroundColor,
    fillStyle: style.fillStyle,
    strokeStyle: style.strokeStyle,
    strokeWidth: style.strokeWidth,
    roughness: style.roughness,
    opacity: style.opacity,
    seed: randomSeed(),
    versionNonce: newVersionNonce(),
    version: 1,
    groupIds: [],
    isDeleted: false,
    boundElements: null,
    containerId: null,
    startBinding: null,
    endBinding: null,
    text: '',
    fontSize: style.fontSize,
    fontFamily: style.fontFamily,
    textAlign: style.textAlign,
    points: [],
    roundness: style.roundness ? { ...style.roundness } : null,
    frameId: null,
    locked: false,
    link: null,
  }
}

export function newElement(
  type: ElementType,
  style: ElementStyle,
  x: number,
  y: number,
  width = 0,
  height = 0,
): PbElement {
  const el = baseElement(type, style, x, y)
  el.width = width
  el.height = height
  if (type === 'frame') {
    el.name = '画板'
    el.strokeColor = '#868e96'
    el.backgroundColor = 'transparent'
    el.strokeWidth = 1
  }
  return el
}

export function newTextElement(text: string, style: ElementStyle, x: number, y: number, fixedWidth?: number): PbElement {
  const el = baseElement('text', style, x, y)
  el.text = text
  el.originalText = text
  el.roundness = null
  el.backgroundColor = 'transparent'
  applyTextLayout(el, fixedWidth ?? null)
  return el
}

/** 按文本内容重算尺寸（fixedWidth 为空时自动撑宽） */
export function applyTextLayout(el: PbElement, fixedWidth: number | null) {
  const layout = layoutText(el.text, el.fontSize, el.fontFamily, fixedWidth)
  el.width = layout.width
  el.height = layout.height
  if (fixedWidth != null) {
    el.width = Math.max(fixedWidth, layout.width)
  }
}

export function newLinearElement(type: 'line' | 'arrow', style: ElementStyle, start: Point): PbElement {
  const el = baseElement(type, style, start[0], start[1])
  el.points = [[0, 0]]
  el.width = 0
  el.height = 0
  el.roundness = null
  if (type === 'arrow') {
    el.startArrowhead = style.startArrowhead
    el.endArrowhead = style.endArrowhead
  } else {
    el.startArrowhead = 'none'
    el.endArrowhead = 'none'
  }
  return el
}

export function newFreedrawElement(
  style: ElementStyle,
  start: Point,
  kind: 'pen' | 'brush' | 'marker' = 'pen',
): PbElement {
  const el = baseElement('freedraw', style, start[0], start[1])
  el.points = [[0, 0]]
  el.pressures = [1]
  el.simulatePressure = false
  el.fillStyle = 'solid'
  el.backgroundColor = 'transparent'
  el.roundness = null
  if (kind !== 'pen') el.strokeKind = kind
  return el
}

export function newImageElement(fileId: string, x: number, y: number, width: number, height: number): PbElement {
  const el = baseElement('image', DEFAULT_STYLE, x, y)
  el.fileId = fileId
  el.width = width
  el.height = height
  el.strokeColor = 'transparent'
  el.backgroundColor = 'transparent'
  el.roundness = null
  return el
}

export function newFrameElement(style: ElementStyle, x: number, y: number, width: number, height: number): PbElement {
  const el = newElement('frame', style, x, y, width, height)
  el.name = '画板 ' + Math.floor(Math.random() * 100)
  return el
}

/** 线性元素：把点追加到末尾并重算包围盒 */
export function appendLinearPoint(el: PbElement, scenePoint: Point) {
  const last = el.points[el.points.length - 1]
  const lastAbs: Point = [el.x + last[0], el.y + last[1]]
  if (Math.hypot(scenePoint[0] - lastAbs[0], scenePoint[1] - lastAbs[1]) < 0.6) return
  el.points.push([scenePoint[0] - el.x, scenePoint[1] - el.y])
  normalizeLinearElement(el)
}

/**
 * 自由笔增量追加采样点：包围盒只做 O(1) 更新。
 * 只有往左/上越界时才整体平移一次（一次往返才发生一次），往右/下只更新宽高，
 * 所以单点成本与笔画已经多长无关（normalizeLinearElement 每个点都全量扫一遍会退化成 O(n²)）。
 */
export function appendFreedrawPoint(el: PbElement, scenePoint: Point, pressure: number) {
  const pts = el.points
  const n = pts.length
  if (!n) {
    el.points = [[0, 0]]
    el.pressures = [pressure]
    return
  }
  let lx = scenePoint[0] - el.x
  let ly = scenePoint[1] - el.y
  if (lx < 0 || ly < 0) {
    const dx = lx < 0 ? lx : 0
    const dy = ly < 0 ? ly : 0
    el.x += dx
    el.y += dy
    for (const p of pts) {
      p[0] -= dx
      p[1] -= dy
    }
    el.width -= dx
    el.height -= dy
    lx -= dx
    ly -= dy
  }
  pts.push([lx, ly])
  if (!el.pressures || el.pressures.length !== n) el.pressures = new Array(n).fill(1)
  el.pressures.push(pressure)
  if (lx > el.width) el.width = lx
  if (ly > el.height) el.height = ly
}

/** 元素 x/y 始终等于局部点包围盒的左上角 */
export function normalizeLinearElement(el: PbElement) {
  if (!el.points.length) {
    el.width = 0
    el.height = 0
    return
  }
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const [px, py] of el.points) {
    if (px < minX) minX = px
    if (py < minY) minY = py
    if (px > maxX) maxX = px
    if (py > maxY) maxY = py
  }
  if (minX !== 0 || minY !== 0) {
    el.x += minX
    el.y += minY
    el.points = el.points.map(([px, py]) => [px - minX, py - minY] as Point)
  }
  el.width = maxX - minX
  el.height = maxY - minY
}

export function newArrowFromPoints(style: ElementStyle, from: Point, to: Point): PbElement | null {
  if (Math.hypot(to[0] - from[0], to[1] - from[1]) < 1) return null
  const el = newElement('arrow', style, from[0], from[1], 0, 0)
  el.points = [
    [0, 0],
    [to[0] - from[0], to[1] - from[1]],
  ]
  normalizeLinearElement(el)
  return el
}

/** 复制元素（新 id / 新 seed），可选择偏移 */
export function duplicateElement(el: PbElement, offsetX = 0, offsetY = 0): PbElement {
  const copy: PbElement = JSON.parse(JSON.stringify(el))
  copy.id = nanoid()
  copy.seed = randomSeed()
  copy.versionNonce = newVersionNonce()
  copy.x += offsetX
  copy.y += offsetY
  copy.boundElements = null
  copy.startBinding = null
  copy.endBinding = null
  return copy
}

/** 本项目支持的元素类型 */
export const KNOWN_TYPES: ReadonlySet<string> = new Set([
  'rectangle',
  'ellipse',
  'diamond',
  'arrow',
  'line',
  'freedraw',
  'text',
  'image',
  'frame',
])

/**
 * 外部（Excalidraw）元素类型的降级映射：不支持的类型不丢弃，转成可编辑的近似图形。
 * - embeddable / iframe：保留尺寸与链接，画成矩形占位（链接仍可点开）
 * - magicframe：新版 Excalidraw 的「魔法画板」，等同 frame
 */
export const FOREIGN_TYPE_MAP: Record<string, ElementType> = {
  embeddable: 'rectangle',
  iframe: 'rectangle',
  magicframe: 'frame',
}

/** Excalidraw 里只用于交互、不属于画布内容的类型（可直接跳过，不算丢失内容） */
export const UI_ONLY_TYPES: ReadonlySet<string> = new Set(['selection'])

/** 把外部类型解析成本项目类型（未知类型统一降级为矩形） */
export function resolveElementType(raw: unknown): ElementType {
  const t = typeof raw === 'string' ? raw : ''
  if (KNOWN_TYPES.has(t)) return t as ElementType
  return FOREIGN_TYPE_MAP[t] ?? 'rectangle'
}

/** 把缺失字段补齐（兼容外部 .excalidraw 文件） */
export function normalizeElement(raw: Partial<PbElement>): PbElement {
  const style = { ...DEFAULT_STYLE }
  const el: PbElement = {
    id: raw.id || nanoid(),
    type: resolveElementType(raw.type),
    x: Number(raw.x) || 0,
    y: Number(raw.y) || 0,
    width: Number(raw.width) || 0,
    height: Number(raw.height) || 0,
    angle: Number(raw.angle) || 0,
    strokeColor: raw.strokeColor ?? style.strokeColor,
    backgroundColor: raw.backgroundColor ?? style.backgroundColor,
    fillStyle: raw.fillStyle ?? style.fillStyle,
    strokeStyle: raw.strokeStyle ?? style.strokeStyle,
    strokeWidth: Number(raw.strokeWidth) || style.strokeWidth,
    roughness: Number.isFinite(raw.roughness) ? Number(raw.roughness) : style.roughness,
    opacity: Number.isFinite(raw.opacity) ? Number(raw.opacity) : style.opacity,
    seed: Number.isFinite(raw.seed) ? Number(raw.seed) : randomSeed(),
    versionNonce: Number.isFinite(raw.versionNonce) ? Number(raw.versionNonce) : newVersionNonce(),
    version: Number(raw.version) || 1,
    groupIds: Array.isArray(raw.groupIds) ? raw.groupIds : [],
    isDeleted: !!raw.isDeleted,
    boundElements: raw.boundElements ?? null,
    containerId: raw.containerId ?? null,
    startBinding: raw.startBinding ?? null,
    endBinding: raw.endBinding ?? null,
    text: typeof raw.text === 'string' ? raw.text : '',
    fontSize: Number(raw.fontSize) || style.fontSize,
    fontFamily: Number(raw.fontFamily) || style.fontFamily,
    textAlign: raw.textAlign ?? style.textAlign,
    points: Array.isArray(raw.points) ? (raw.points as Point[]) : [],
    roundness: raw.roundness ?? null,
    // 0 也是合法笔压（抬笔处），不能退化成 1
    pressures: Array.isArray(raw.pressures)
      ? raw.pressures.map((p) => {
          const n = Number(p)
          return Number.isFinite(n) ? n : 1
        })
      : undefined,
    simulatePressure: !!raw.simulatePressure,
    pressureMode: raw.pressureMode === 'device' ? 'device' : undefined,
    strokeKind: raw.strokeKind === 'brush' || raw.strokeKind === 'marker' ? raw.strokeKind : undefined,
    brushHairs: Number.isFinite(raw.brushHairs) ? Number(raw.brushHairs) : undefined,
    markerAlpha: Number.isFinite(raw.markerAlpha) ? Number(raw.markerAlpha) : undefined,
    startArrowhead: raw.startArrowhead ?? null,
    endArrowhead: raw.endArrowhead ?? null,
    frameId: raw.frameId ?? null,
    locked: !!raw.locked,
    fileId: raw.fileId,
    link: raw.link ?? null,
    name: raw.name,
    originalText: raw.originalText,
    index: typeof raw.index === 'string' ? raw.index : undefined,
  }
  if (el.type === 'text' && el.text && el.width === 0) {
    applyTextLayout(el, null)
  }
  if ((el.type === 'line' || el.type === 'arrow') && el.points.length < 2) {
    // 保证至少两个点，避免渲染异常
    el.points = [
      [0, 0],
      [el.width || 1, el.height || 1],
    ]
  }
  return el
}

export function textShadowFor(el: PbElement) {
  return naturalTextWidth(el.text, el.fontSize, el.fontFamily)
}
