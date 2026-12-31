import type { Bounds, PbElement, Point, Theme } from './types'

export const PI = Math.PI
export const TAU = PI * 2
export const DEG = PI / 180

export function clamp(v: number, min: number, max: number) {
  return v < min ? min : v > max ? max : v
}

export function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

/** 近似相等，用于拖拽容差 */
export function almostEqual(a: number, b: number, eps = 0.001) {
  return Math.abs(a - b) < eps
}

let idCounter = 0
export function nanoid(prefix = ''): string {
  idCounter += 1
  const rand = Math.random().toString(36).slice(2, 8)
  return `${prefix}${Date.now().toString(36)}${idCounter.toString(36)}${rand}`
}

let seedCounter = Math.floor(Math.random() * 1e6)
/** 确定性手绘种子：同一个 seed 必须画出同一笔 */
export function randomSeed(): number {
  seedCounter += 1
  return (seedCounter * 2654435761) % 2147483647 || seedCounter
}

export function randomInteger(min: number, max: number) {
  return Math.floor(Math.random() * (max - min + 1)) + min
}

export function rotatePoint(px: number, py: number, cx: number, cy: number, angle: number): Point {
  if (!angle) return [px, py]
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const dx = px - cx
  const dy = py - cy
  return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos]
}

export function elementCenter(el: Pick<PbElement, 'x' | 'y' | 'width' | 'height'>): Point {
  return [el.x + el.width / 2, el.y + el.height / 2]
}

/** 元素未旋转时的四角 */
export function unrotatedCorners(el: Pick<PbElement, 'x' | 'y' | 'width' | 'height'>): Point[] {
  return [
    [el.x, el.y],
    [el.x + el.width, el.y],
    [el.x + el.width, el.y + el.height],
    [el.x, el.y + el.height],
  ]
}

/** 元素旋转后的四角（场景坐标） */
export function rotatedCorners(el: PbElement): Point[] {
  const pts = unrotatedCorners(el)
  if (!el.angle) return pts
  const [cx, cy] = elementCenter(el)
  return pts.map(([x, y]) => rotatePoint(x, y, cx, cy, el.angle))
}

/** 元素轴对齐包围盒（含旋转 + 描边余量） */
export function getElementBounds(el: PbElement, padding = 0): Bounds {
  const corners = rotatedCorners(el)
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const [x, y] of corners) {
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }
  const pad = padding + (el.type === 'text' ? 2 : el.strokeWidth / 2)
  return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad }
}

export function boundsFromPoints(points: Point[], padding = 0): Bounds {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const [x, y] of points) {
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }
  return { minX: minX - padding, minY: minY - padding, maxX: maxX + padding, maxY: maxY + padding }
}

export function mergeBounds(a: Bounds | null, b: Bounds | null): Bounds | null {
  if (!a) return b
  if (!b) return a
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  }
}

export function elementsBounds(elements: PbElement[], padding = 0): Bounds | null {
  let result: Bounds | null = null
  for (const el of elements) result = mergeBounds(result, getElementBounds(el, padding))
  return result
}

export function boundsContainPoint(b: Bounds, x: number, y: number) {
  return x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY
}

export function boundsIntersect(a: Bounds, b: Bounds) {
  return !(a.maxX < b.minX || a.minX > b.maxX || a.maxY < b.minY || a.minY > b.maxY)
}

export function boundsContainsBounds(outer: Bounds, inner: Bounds) {
  return (
    inner.minX >= outer.minX &&
    inner.maxX <= outer.maxX &&
    inner.minY >= outer.minY &&
    inner.maxY <= outer.maxY
  )
}

export function boundsSize(b: Bounds) {
  return { width: b.maxX - b.minX, height: b.maxY - b.minY }
}

/** 点是否在多边形内（射线法） */
export function pointInPolygon(point: Point, polygon: Point[]): boolean {
  const [x, y] = point
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i]
    const [xj, yj] = polygon[j]
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi
    if (intersect) inside = !inside
  }
  return inside
}

export function distanceToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number) {
  const dx = x2 - x1
  const dy = y2 - y1
  const lenSq = dx * dx + dy * dy
  if (lenSq === 0) return Math.hypot(px - x1, py - y1)
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq
  t = clamp(t, 0, 1)
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy))
}

export function distanceBetween(a: Point, b: Point) {
  return Math.hypot(a[0] - b[0], a[1] - b[1])
}

/** 把场景坐标点换算到元素局部坐标（去掉旋转） */
export function sceneToElementLocal(el: PbElement, x: number, y: number): Point {
  const [cx, cy] = elementCenter(el)
  const [rx, ry] = rotatePoint(x, y, cx, cy, -el.angle)
  return [rx, ry]
}

/** 局部坐标（相对元素左上角）→ 场景坐标 */
export function localToScene(el: PbElement, lx: number, ly: number): Point {
  const [cx, cy] = elementCenter(el)
  return rotatePoint(el.x + lx, el.y + ly, cx, cy, el.angle)
}

/** 从元素中心沿 localAngle 方向发出的射线，与元素边界的交点（元素局部坐标，相对左上角） */
export function rayToElementBoundary(el: PbElement, localAngle: number): Point {
  const w = el.width
  const h = el.height
  const cx = w / 2
  const cy = h / 2
  const dx = Math.cos(localAngle)
  const dy = Math.sin(localAngle)
  if (w === 0 || h === 0) return [cx, cy]

  if (el.type === 'ellipse') {
    const rx = w / 2
    const ry = h / 2
    const denom = Math.hypot(dx / rx, dy / ry) || 1
    return [cx + (dx / denom) * 1, cy + (dy / denom) * 1]
  }

  if (el.type === 'diamond') {
    // 菱形 |x/cx| + |y/cy| = 1
    const t = 1 / (Math.abs(dx) / cx + Math.abs(dy) / cy || 1)
    return [cx + dx * t, cy + dy * t]
  }

  if (el.type === 'line' || el.type === 'arrow' || el.type === 'freedraw') {
    const pts = el.points
    if (!pts.length) return [cx, cy]
    return [cx + dx * Math.min(cx, cy || cx), cy + dy * Math.min(cy || cx, cx)]
  }

  // rectangle / image / text / frame
  const tx = dx === 0 ? Infinity : cx / Math.abs(dx)
  const ty = dy === 0 ? Infinity : cy / Math.abs(dy)
  const t = Math.min(tx, ty)
  return [cx + dx * t, cy + dy * t]
}

/** 把元素上的极角换算成场景坐标点 */
export function boundPointOnElement(el: PbElement, angle: number, gap = 0): Point {
  const [lx, ly] = rayToElementBoundary(el, angle)
  const [cx, cy] = elementCenter(el)
  const [sx, sy] = rotatePoint(el.x + lx, el.y + ly, cx, cy, el.angle)
  const nx = sx - cx
  const ny = sy - cy
  const len = Math.hypot(nx, ny) || 1
  return [sx + (nx / len) * gap, sy + (ny / len) * gap]
}

/** 求元素上距离给定场景点最近的方向角（用于建立绑定） */
export function focusAngleForPoint(el: PbElement, x: number, y: number): number {
  const [cx, cy] = elementCenter(el)
  const [rx, ry] = rotatePoint(x, y, cx, cy, -el.angle)
  return Math.atan2(ry - cy, rx - cx)
}

/** 线段与矩形求交，返回靠近 start 一侧的交点（用于箭头指向元素边界） */
export function intersectSegmentWithElement(el: PbElement, fromX: number, fromY: number, toX: number, toY: number): Point | null {
  const w = el.width
  const h = el.height
  if (w <= 0 || h <= 0) return null
  // 转到元素局部坐标系
  const [cx, cy] = elementCenter(el)
  const [fx, fy] = rotatePoint(fromX, fromY, cx, cy, -el.angle)
  const [tx, ty] = rotatePoint(toX, toY, cx, cy, -el.angle)
  // 矩形边界求交
  const candidates: Point[] = []
  const dx = tx - fx
  const dy = ty - fy
  if (dx !== 0) {
    for (const bx of [el.x, el.x + w]) {
      const t = (bx - fx) / dx
      if (t >= 0 && t <= 1) {
        const y = fy + t * dy
        if (y >= el.y && y <= el.y + h) candidates.push([bx, y])
      }
    }
  }
  if (dy !== 0) {
    for (const by of [el.y, el.y + h]) {
      const t = (by - fy) / dy
      if (t >= 0 && t <= 1) {
        const x = fx + t * dx
        if (x >= el.x && x <= el.x + w) candidates.push([x, by])
      }
    }
  }
  if (!candidates.length) return null
  let best = candidates[0]
  let bestD = Infinity
  for (const c of candidates) {
    const d = Math.hypot(c[0] - fx, c[1] - fy)
    if (d < bestD) {
      bestD = d
      best = c
    }
  }
  return rotatePoint(best[0], best[1], cx, cy, el.angle)
}

/* ---------------------------------- 颜色 ---------------------------------- */

/** 主色：明暗各一套（与 styles.css 的 --accent 保持一致） */
export const ACCENT_COLORS: Record<Theme, string> = {
  light: '#6965db',
  dark: '#a8a5ff',
}

const DARK_COLOR_MAP: Record<string, string> = {
  '#1e1e1e': '#e8e8e8',
  '#e03131': '#ff8787',
  '#2f9e44': '#69db7c',
  '#1971c2': '#74c0fc',
  '#f08c00': '#ffd43b',
  '#ffffff': '#121212',
  '#ffc9c9': '#5c2b2b',
  '#b2f2bb': '#2b4d33',
  '#a5d8ff': '#1e3a5f',
  '#ffec99': '#5c4a1e',
  '#ced4da': '#3a3a3a',
  '#868e96': '#7a7a7a',
  '#343a40': '#d4d4d4',
  '#000000': '#ffffff',
}

function hexToHsl(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return null
  let raw = m[1]
  if (raw.length === 3) raw = raw[0] + raw[0] + raw[1] + raw[1] + raw[2] + raw[2]
  const r = parseInt(raw.slice(0, 2), 16) / 255
  const g = parseInt(raw.slice(2, 4), 16) / 255
  const b = parseInt(raw.slice(4, 6), 16) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = 0
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6
  else if (max === g) h = ((b - r) / d + 2) / 6
  else h = ((r - g) / d + 4) / 6
  return [h, s, l]
}

function hslToHex(h: number, s: number, l: number) {
  const hue = (p: number, q: number, t: number) => {
    let tt = t
    if (tt < 0) tt += 1
    if (tt > 1) tt -= 1
    if (tt < 1 / 6) return p + (q - p) * 6 * tt
    if (tt < 1 / 2) return q
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6
    return p
  }
  let r: number
  let g: number
  let b: number
  if (s === 0) {
    r = g = b = l
  } else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s
    const p = 2 * l - q
    r = hue(p, q, h + 1 / 3)
    g = hue(p, q, h)
    b = hue(p, q, h - 1 / 3)
  }
  const toHex = (v: number) =>
    Math.round(clamp(v, 0, 1) * 255)
      .toString(16)
      .padStart(2, '0')
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`
}

/** 深色主题下做「视觉反色」，数据本身不改 */
export function themeColor(color: string | undefined, theme: Theme): string {
  if (!color) return color as string
  if (theme === 'light') return color
  if (color === 'transparent' || color.startsWith('rgba')) return color
  const lower = color.toLowerCase()
  if (DARK_COLOR_MAP[lower]) return DARK_COLOR_MAP[lower]
  const hsl = hexToHsl(lower)
  if (!hsl) return color
  const [h, s, l] = hsl
  const newL = clamp(1 - l, 0.12, 0.94)
  return hslToHex(h, s, newL)
}

export function withOpacity(color: string, alpha: number): string {
  if (alpha >= 1) return color
  if (color === 'transparent') return color
  const hsl = hexToHsl(color)
  if (!hsl) return color
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim())
  if (!m) return color
  let raw = m[1]
  if (raw.length === 3) raw = raw[0] + raw[0] + raw[1] + raw[1] + raw[2] + raw[2]
  const r = parseInt(raw.slice(0, 2), 16)
  const g = parseInt(raw.slice(2, 4), 16)
  const b = parseInt(raw.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

export function isTransparent(color: string | undefined | null) {
  return !color || color === 'transparent'
}

/** 屏幕坐标 → 场景坐标（screen = (scene + scroll) * zoom） */
export function screenToScene(sx: number, sy: number, scrollX: number, scrollY: number, zoom: number): Point {
  return [sx / zoom - scrollX, sy / zoom - scrollY]
}

export function sceneToScreen(sceneX: number, sceneY: number, scrollX: number, scrollY: number, zoom: number): Point {
  return [(sceneX + scrollX) * zoom, (sceneY + scrollY) * zoom]
}
