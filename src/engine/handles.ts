import { clamp, getElementBounds, mergeBounds, rotatePoint, sceneToScreen } from './math'
import type { Bounds, Viewport } from './types'
import type { PbElement } from './types'

export type HandleType = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'rotation'

export interface SelectionFrame {
  x: number
  y: number
  width: number
  height: number
  angle: number
}

export const HANDLE_SIZE = 8
export const ROTATE_HANDLE_OFFSET = 24

export function getSelectionFrame(elements: PbElement[]): SelectionFrame | null {
  if (!elements.length) return null
  if (elements.length === 1) {
    const el = elements[0]
    return { x: el.x, y: el.y, width: el.width, height: el.height, angle: el.angle }
  }
  let b: Bounds | null = null
  for (const el of elements) b = mergeBounds(b, getElementBounds(el))
  if (!b) return null
  return { x: b.minX, y: b.minY, width: b.maxX - b.minX, height: b.maxY - b.minY, angle: 0 }
}

export function frameCenter(f: SelectionFrame) {
  return { x: f.x + f.width / 2, y: f.y + f.height / 2 }
}

/** 帧内局部点（以左上角为 0,0）→ 场景坐标 */
export function frameLocalToScene(f: SelectionFrame, lx: number, ly: number) {
  const c = frameCenter(f)
  const [rx, ry] = rotatePoint(f.x + lx, f.y + ly, c.x, c.y, f.angle)
  return { x: rx, y: ry }
}

/** 场景坐标 → 帧内局部点（相对帧左上角） */
export function sceneToFrameLocal(f: SelectionFrame, x: number, y: number) {
  const c = frameCenter(f)
  const [rx, ry] = rotatePoint(x, y, c.x, c.y, -f.angle)
  return { x: rx - f.x, y: ry - f.y }
}

export function handleLocalPoints(f: SelectionFrame): Record<Exclude<HandleType, 'rotation'>, { x: number; y: number }> {
  const { width: w, height: h } = f
  return {
    nw: { x: 0, y: 0 },
    n: { x: w / 2, y: 0 },
    ne: { x: w, y: 0 },
    e: { x: w, y: h / 2 },
    se: { x: w, y: h },
    s: { x: w / 2, y: h },
    sw: { x: 0, y: h },
    w: { x: 0, y: h / 2 },
  }
}

/** 八个控制点 + 旋转柄的屏幕坐标 */
export function getHandleScreenPositions(
  f: SelectionFrame,
  viewport: Viewport,
): Record<HandleType, { x: number; y: number }> {
  const toScreen = (p: { x: number; y: number }) => {
    const s = sceneToScreen(p.x, p.y, viewport.scrollX, viewport.scrollY, viewport.zoom)
    return { x: s[0], y: s[1] }
  }

  const local = handleLocalPoints(f)
  const result = {} as Record<HandleType, { x: number; y: number }>
  for (const key of Object.keys(local) as Exclude<HandleType, 'rotation'>[]) {
    const sp = frameLocalToScene(f, local[key].x, local[key].y)
    result[key] = toScreen(sp)
  }
  // 旋转柄：顶边中点沿法线外移
  const c = frameCenter(f)
  const [nx, ny] = rotatePoint(c.x, c.y - 1, c.x, c.y, f.angle)
  const topMid = frameLocalToScene(f, f.width / 2, 0)
  const dirLen = Math.hypot(nx - c.x, ny - c.y) || 1
  const offsetScene = ROTATE_HANDLE_OFFSET / viewport.zoom
  const rotPoint = {
    x: topMid.x + ((nx - c.x) / dirLen) * offsetScene,
    y: topMid.y + ((ny - c.y) / dirLen) * offsetScene,
  }
  result.rotation = toScreen(rotPoint)
  return result
}

export function hitTestHandle(
  f: SelectionFrame,
  screenX: number,
  screenY: number,
  viewport: Viewport,
  tolerance = HANDLE_SIZE,
): HandleType | null {
  const positions = getHandleScreenPositions(f, viewport)
  // 旋转柄优先
  const order: HandleType[] = ['rotation', 'nw', 'ne', 'se', 'sw', 'n', 'e', 's', 'w']
  for (const key of order) {
    const p = positions[key]
    if (Math.abs(p.x - screenX) <= tolerance && Math.abs(p.y - screenY) <= tolerance) return key
  }
  return null
}

export function handleToCursor(handle: HandleType, angle: number): string {
  if (handle === 'rotation') return 'grab'
  const baseAngles: Record<string, number> = {
    n: 0,
    ne: 45,
    e: 90,
    se: 135,
    s: 180,
    sw: 225,
    w: 270,
    nw: 315,
  }
  const deg = (baseAngles[handle] + (angle * 180) / Math.PI + 360 * 2) % 360
  const cursors = ['ns-resize', 'nesw-resize', 'ew-resize', 'nwse-resize']
  const idx = Math.round(deg / 45) % 4
  return cursors[idx]
}

/** 依据拖拽控制点算新的选中框（坐标是相对帧左上角的局部坐标） */
export function resizedFrame(
  f: SelectionFrame,
  handle: Exclude<HandleType, 'rotation'>,
  pointerLocalX: number,
  pointerLocalY: number,
  keepAspect: boolean,
  minSize = 2,
): SelectionFrame {
  let x0 = 0
  let y0 = 0
  let x1 = f.width
  let y1 = f.height
  const px = pointerLocalX
  const py = pointerLocalY

  if (handle.includes('w')) x0 = Math.min(px, x1 - minSize)
  if (handle.includes('e')) x1 = Math.max(px, x0 + minSize)
  if (handle.includes('n')) y0 = Math.min(py, y1 - minSize)
  if (handle.includes('s')) y1 = Math.max(py, y0 + minSize)

  let nw = x1 - x0
  let nh = y1 - y0
  const ratio = f.width / (f.height || 1)

  if (keepAspect && handle.length === 2 && f.width > 0 && f.height > 0) {
    const targetRatio = ratio
    if (nw / nh > targetRatio) nw = nh * targetRatio
    else nh = nw / targetRatio
    if (handle.includes('w')) x0 = x1 - nw
    if (handle.includes('n')) y0 = y1 - nh
    if (handle.includes('e')) x1 = x0 + nw
    if (handle.includes('s')) y1 = y0 + nh
  }

  return {
    x: x0,
    y: y0,
    width: Math.max(nw, minSize),
    height: Math.max(nh, minSize),
    angle: f.angle,
  }
}

export function normalizeAngle(a: number) {
  let angle = a % (Math.PI * 2)
  if (angle < 0) angle += Math.PI * 2
  return angle
}

export function snapAngle(a: number, step = Math.PI / 12) {
  return Math.round(a / step) * step
}

export { clamp }
