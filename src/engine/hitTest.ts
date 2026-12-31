import {
  distanceToSegment,
  elementCenter,
  isTransparent,
  pointInPolygon,
  rotatePoint,
} from './math'
import type { PbElement, Point } from './types'

const FRAME_TITLE_HEIGHT = 28

/** 是否算「有填充」（决定内部是否可点中） */
function hasFill(el: PbElement) {
  return !isTransparent(el.backgroundColor)
}

function pointInRotated(el: PbElement, x: number, y: number): Point {
  const [cx, cy] = elementCenter(el)
  return rotatePoint(x, y, cx, cy, -el.angle)
}

function rectBorderDistance(lx: number, ly: number, w: number, h: number) {
  const inside = lx >= 0 && lx <= w && ly >= 0 && ly <= h
  if (inside) return Math.min(lx, w - lx, ly, h - ly)
  const dx = lx < 0 ? -lx : lx > w ? lx - w : 0
  const dy = ly < 0 ? -ly : ly > h ? ly - h : 0
  return Math.hypot(dx, dy)
}

/** 单元素命中测试（场景坐标） */
export function hitTestElement(el: PbElement, x: number, y: number, threshold: number): boolean {
  if (el.isDeleted) return false
  const [lx, ly] = pointInRotated(el, x, y)
  const w = el.width
  const h = el.height
  const strokePad = el.strokeWidth / 2
  const t = threshold + strokePad

  switch (el.type) {
    case 'rectangle':
    case 'image': {
      if (el.type === 'image') {
        return lx >= -t && lx <= w + t && ly >= -t && ly <= h + t
      }
      if (hasFill(el) && lx >= 0 && ly >= 0 && lx <= w && ly <= h) return true
      return rectBorderDistance(lx, ly, w, h) <= t
    }
    case 'ellipse': {
      const rx = w / 2
      const ry = h / 2
      if (rx <= 0 || ry <= 0) return false
      const nx = (lx - rx) / rx
      const ny = (ly - ry) / ry
      const d = Math.hypot(nx, ny)
      if (hasFill(el) && d <= 1) return true
      return Math.abs(d - 1) * Math.min(rx, ry) <= t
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
      if (hasFill(el) && pointInPolygon([lx, ly], poly)) return true
      let min = Infinity
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i]
        const b = poly[(i + 1) % poly.length]
        min = Math.min(min, distanceToSegment(lx, ly, a[0], a[1], b[0], b[1]))
      }
      return min <= t
    }
    case 'line':
    case 'arrow':
    case 'freedraw': {
      const pts = el.points
      if (pts.length === 0) return false
      if (pts.length === 1) return Math.hypot(lx - pts[0][0], ly - pts[0][1]) <= t
      for (let i = 0; i < pts.length - 1; i++) {
        const d = distanceToSegment(lx, ly, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1])
        if (d <= t) return true
      }
      return false
    }
    case 'text': {
      return lx >= -t && lx <= w + t && ly >= -t && ly <= h + t
    }
    case 'frame': {
      // 只有边框和标题可点中，内部点击穿透
      if (ly >= -FRAME_TITLE_HEIGHT && ly < 0 && lx >= 0 && lx <= w) return true
      return rectBorderDistance(lx, ly, w, h) <= Math.max(t, 6)
    }
    default:
      return false
  }
}

export interface HitOptions {
  /** 命中阈值（场景单位），通常传 10 / zoom */
  threshold?: number
  /** 排除某些元素（比如正在拖拽的元素） */
  excludeIds?: Set<string>
  /** 是否跳过 frame 内部元素 */
  skipFrames?: boolean
}

/** 从最上层往下找命中的元素 */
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
