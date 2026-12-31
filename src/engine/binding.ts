import {
  boundPointOnElement,
  boundsContainPoint,
  focusAngleForPoint,
  getElementBounds,
  getElementBounds as _gb,
  mergeBounds,
} from './math'
import { normalizeLinearElement } from './element'
import { getElementAtPosition } from './hitTest'
import type { PbElement, Point } from './types'

export const ARROW_BINDING_GAP = 4

/** 线性元素绝对坐标点 */
export function getAbsolutePoints(el: PbElement): Point[] {
  return el.points.map(([px, py]) => [el.x + px, el.y + py] as Point)
}

export function setArrowEndpoint(el: PbElement, which: 'start' | 'end', scenePoint: Point) {
  if (el.points.length < 2) return
  const idx = which === 'start' ? 0 : el.points.length - 1
  el.points[idx] = [scenePoint[0] - el.x, scenePoint[1] - el.y]
  normalizeLinearElement(el)
}

export interface BindingResolver {
  get(id: string): PbElement | undefined
}

/** 依据绑定关系重算箭头两端（元素移动后调用） */
export function updateArrowFromBindings(el: PbElement, scene: BindingResolver) {
  if (el.type !== 'arrow' && el.type !== 'line') return
  if (el.points.length < 2) return
  let changed = false
  if (el.startBinding) {
    const target = scene.get(el.startBinding.elementId)
    if (target && !target.isDeleted) {
      const p = boundPointOnElement(target, el.startBinding.focus, el.startBinding.gap)
      setArrowEndpoint(el, 'start', p)
      changed = true
    }
  }
  if (el.endBinding) {
    const target = scene.get(el.endBinding.elementId)
    if (target && !target.isDeleted) {
      const p = boundPointOnElement(target, el.endBinding.focus, el.endBinding.gap)
      setArrowEndpoint(el, 'end', p)
      changed = true
    }
  }
  return changed
}

/** 找出可以吸附的目标元素（排除箭头自身与线类） */
export function findBindingCandidate(
  elements: PbElement[],
  arrow: PbElement,
  x: number,
  y: number,
  threshold: number,
): PbElement | null {
  const point: Point = [x, y]
  let best: PbElement | null = null
  let bestDist = Infinity
  for (const el of elements) {
    if (el.isDeleted || el.id === arrow.id) continue
    if (el.type === 'arrow' || el.type === 'line' || el.type === 'freedraw') continue
    const b = getElementBounds(el, threshold)
    if (!boundsContainPoint(b, point[0], point[1])) continue
    const [cx, cy] = [el.x + el.width / 2, el.y + el.height / 2]
    const d = Math.hypot(cx - x, cy - y)
    if (d < bestDist) {
      bestDist = d
      best = el
    }
  }
  return best
}

/** 建立/解除端点绑定，返回是否发生变化 */
export function tryBindArrowEndpoint(
  arrow: PbElement,
  which: 'start' | 'end',
  candidate: PbElement | null,
  scene: BindingResolver,
): boolean {
  const key = which === 'start' ? 'startBinding' : 'endBinding'
  const old = arrow[key]
  if (!candidate) {
    if (old) {
      arrow[key] = null
      cleanupBoundElements(scene.get(old.elementId))
      return true
    }
    return false
  }
  const pts = getAbsolutePoints(arrow)
  const endpoint = which === 'start' ? pts[0] : pts[pts.length - 1]
  const focus = focusAngleForPoint(candidate, endpoint[0], endpoint[1])
  const same = old && old.elementId === candidate.id && Math.abs(old.focus - focus) < 0.02
  arrow[key] = { elementId: candidate.id, focus, gap: ARROW_BINDING_GAP }
  addBoundElement(candidate, arrow)
  if (old && old.elementId !== candidate.id) cleanupBoundElements(scene.get(old.elementId))
  return !same
}

export function addBoundElement(target: PbElement, arrow: PbElement) {
  if (!target.boundElements) target.boundElements = []
  if (!target.boundElements.some((b) => b.id === arrow.id)) {
    target.boundElements.push({ id: arrow.id, type: 'arrow' })
  }
}

export function cleanupBoundElements(target: PbElement | undefined) {
  if (!target || !target.boundElements) return
  target.boundElements = target.boundElements.filter((b) => b.type !== 'arrow')
  if (target.boundElements.length === 0) target.boundElements = null
}

/** 删除元素时，把引用它的箭头解绑但保留位置 */
export function detachArrowsFrom(elements: PbElement[], removedIds: Set<string>) {
  for (const el of elements) {
    if (el.type !== 'arrow' && el.type !== 'line') continue
    if (el.startBinding && removedIds.has(el.startBinding.elementId)) el.startBinding = null
    if (el.endBinding && removedIds.has(el.endBinding.elementId)) el.endBinding = null
  }
}

/** 箭头绑定到元素后，找出箭头附近需要重绘的 id 集合 */
export function collectBoundArrowIds(elements: PbElement[], targetIds: Iterable<string>): string[] {
  const ids = new Set(targetIds)
  const out: string[] = []
  for (const el of elements) {
    if (el.type !== 'arrow' && el.type !== 'line') continue
    const s = el.startBinding?.elementId
    const e = el.endBinding?.elementId
    if ((s && ids.has(s)) || (e && ids.has(e))) out.push(el.id)
  }
  return out
}

export function unionBoundsOf(elements: PbElement[]) {
  let b = null
  for (const el of elements) b = mergeBounds(b, _gb(el))
  return b
}

export function hitBoundArrowTarget(elements: PbElement[], x: number, y: number, threshold: number) {
  const el = getElementAtPosition(elements, x, y, { threshold })
  return el
}
