import { distanceToSegment, elementCenter, isTransparent, pointInPolygon, rotatePoint } from './math'
import type { PbElement, Point } from './types'

const FRAME_TITLE_HEIGHT = 28

/** 指针 → 元素局部坐标（先绕中心逆旋转，再平移到左上角原点） */
function pointInRotated(el: PbElement, x: number, y: number): Point {
  const [cx, cy] = elementCenter(el)
  const [rx, ry] = rotatePoint(x, y, cx, cy, -el.angle)
  return [rx - el.x, ry - el.y]
}

function rectBorderDistance(lx: number, ly: number, w: number, h: number) {
  const inside = lx >= 0 && lx <= w && ly >= 0 && ly <= h
  if (inside) return Math.min(lx, w - lx, ly, h - ly)
  const dx = lx < 0 ? -lx : lx > w ? lx - w : 0
  const dy = ly < 0 ? -ly : ly > h ? ly - h : 0
  return Math.hypot(dx, dy)
}

/** Ramer–Douglas–Peucker 抽稀（自由笔点位很密，先抽稀再算距离） */
export function simplifyPoints(points: Point[], epsilon: number): Point[] {
  if (points.length <= 2 || epsilon <= 0) return points
  const keep = new Uint8Array(points.length)
  keep[0] = 1
  keep[points.length - 1] = 1
  const stack: [number, number][] = [[0, points.length - 1]]
  while (stack.length) {
    const [first, last] = stack.pop()!
    let maxDist = -1
    let index = -1
    for (let i = first + 1; i < last; i++) {
      const d = distanceToSegment(
        points[i][0],
        points[i][1],
        points[first][0],
        points[first][1],
        points[last][0],
        points[last][1],
      )
      if (d > maxDist) {
        maxDist = d
        index = i
      }
    }
    if (maxDist > epsilon && index > 0) {
      keep[index] = 1
      stack.push([first, index], [index, last])
    }
  }
  const out: Point[] = []
  for (let i = 0; i < points.length; i++) if (keep[i]) out.push(points[i])
  return out
}

function polylineDistance(pts: Point[], lx: number, ly: number): number {
  if (pts.length === 1) return Math.hypot(lx - pts[0][0], ly - pts[0][1])
  let min = Infinity
  for (let i = 0; i < pts.length - 1; i++) {
    const d = distanceToSegment(lx, ly, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1])
    if (d < min) min = d
  }
  return min
}

/**
 * 自由笔命中缓存：最大笔宽与抽稀后的点集只跟「几何 + 容差」有关，
 * 命中判定不再每次遍历整条压感数组、也不再每次重跑 RDP。
 */
const freedrawCache = new WeakMap<
  PbElement,
  { key: string; maxWidth: number; points: Point[] }
>()

function freedrawHitData(el: PbElement, tol: number) {
  const key = `${el.versionNonce}|${el.points.length}|${Math.round(tol * 4)}`
  const cached = freedrawCache.get(el)
  if (cached && cached.key === key) return cached
  let maxWidth = el.strokeWidth
  const pressures = el.pressures
  if (pressures && pressures.length) {
    for (let i = 0; i < pressures.length; i++) {
      const w = (Number(pressures[i]) || 1) * el.strokeWidth
      if (w > maxWidth) maxWidth = w
    }
  }
  const points =
    el.points.length > 60 ? simplifyPoints(el.points, Math.max(0.4, tol * 0.5)) : el.points
  const entry = { key, maxWidth, points }
  freedrawCache.set(el, entry)
  return entry
}

/**
 * 单元素命中测试（场景坐标）。
 *
 * 规则（按用户要求的「像素级」精度）：
 * - 旋转元素：先把指针逆变换回元素局部坐标再判定
 * - 有填充色（含斜线/交叉线）：命中填充区域
 * - 无填充：只命中描边附近，容差 = 命中阈值 + 线宽/2
 * - 线 / 箭头 / 自由笔：算点到折线的真实距离
 * - 文本 / 图片：命中包围盒
 * - frame：只有边框与标题可命中，内部穿透
 */
export function hitTestElement(el: PbElement, x: number, y: number, threshold: number): boolean {
  if (el.isDeleted) return false
  const [lx, ly] = pointInRotated(el, x, y)
  const w = el.width
  const h = el.height
  const t = threshold + el.strokeWidth / 2
  const filled = !isTransparent(el.backgroundColor)

  switch (el.type) {
    case 'rectangle': {
      if (filled) return lx >= 0 && ly >= 0 && lx <= w && ly <= h
      if (w <= 0 && h <= 0) return Math.hypot(lx, ly) <= t
      return rectBorderDistance(lx, ly, w, h) <= t
    }
    case 'image': {
      return lx >= -t && lx <= w + t && ly >= -t && ly <= h + t
    }
    case 'ellipse': {
      const rx = w / 2
      const ry = h / 2
      if (rx <= 0 || ry <= 0) return false
      const nx = (lx - rx) / rx
      const ny = (ly - ry) / ry
      const d = Math.hypot(nx, ny)
      if (filled) return d <= 1
      if (d === 0) return t >= Math.min(rx, ry)
      // 沿射线方向到椭圆边界的距离
      const r = Math.hypot(lx - rx, ly - ry)
      return (r * Math.abs(d - 1)) / d <= t
    }
    case 'diamond': {
      const cx = w / 2
      const cy = h / 2
      if (cx <= 0 || cy <= 0) return false
      const poly: Point[] = [
        [cx, 0],
        [w, cy],
        [cx, h],
        [0, cy],
      ]
      if (filled) return pointInPolygon([lx, ly], poly)
      return polylineDistance([...poly, poly[0]], lx, ly) <= t
    }
    case 'line':
    case 'arrow': {
      const pts = el.points
      if (!pts.length) return false
      // 箭头端点大同小异，线宽优先，容差里已经把线宽算进去了
      return polylineDistance(pts, lx, ly) <= t
    }
    case 'freedraw': {
      if (!el.points.length) return false
      // 一次命中只算一次缓存入口（最大笔宽 → 容差 → 抽稀点集）
      const data = freedrawHitData(el, threshold)
      return polylineDistance(data.points, lx, ly) <= threshold + data.maxWidth / 2
    }
    case 'text': {
      return lx >= -t && lx <= w + t && ly >= -t && ly <= h + t
    }
    case 'frame': {
      if (ly >= -FRAME_TITLE_HEIGHT && ly < 0 && lx >= 0 && lx <= w) return true
      return rectBorderDistance(lx, ly, w, h) <= Math.max(t, 6)
    }
    default:
      return false
  }
}

export interface HitOptions {
  /** 命中阈值（场景单位），调用方传 屏幕像素 / zoom */
  threshold?: number
  /** 排除某些元素（比如正在拖拽的元素） */
  excludeIds?: Set<string>
  /** 是否跳过 frame 内部元素 */
  skipFrames?: boolean
}

/** 从最上层往下找命中的元素（重叠时返回最上层可命中的那个） */
export function getElementAtPosition(
  elements: PbElement[],
  x: number,
  y: number,
  opts: HitOptions = {},
): PbElement | null {
  const threshold = opts.threshold ?? 10
  for (let i = elements.length - 1; i >= 0; i--) {
    const el = elements[i]
    if (el.isDeleted) continue
    if (opts.excludeIds?.has(el.id)) continue
    if (opts.skipFrames && el.type === 'frame') continue
    if (hitTestElement(el, x, y, threshold)) return el
  }
  return null
}

/** 橡皮（按元素删）用：返回区域内所有可删元素 */
export function getElementsAtPosition(
  elements: PbElement[],
  x: number,
  y: number,
  threshold: number,
): PbElement[] {
  const out: PbElement[] = []
  for (const el of elements) {
    if (el.isDeleted || el.locked) continue
    if (hitTestElement(el, x, y, threshold)) out.push(el)
  }
  return out
}
