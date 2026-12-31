import { clamp } from './math'
import type { SnapLine } from './renderer'
import type { Bounds } from './types'

export interface SnapSettings {
  /** 吸附阈值（屏幕像素 4–20） */
  threshold: number
  /** 吸附到元素（边 / 中心） */
  objectSnap: boolean
  /** 吸附到网格 */
  gridSnap: boolean
  /** 等距吸附（单独开关） */
  equalSpacing: boolean
  /** 网格间距（场景单位，来自背景图案密度） */
  gridSize: number
}

export interface SnapCandidate {
  id: string
  bounds: Bounds
}

export interface SnapResult {
  dx: number
  dy: number
  /** 需要画出的参考线（是否显示由 guide 设置决定） */
  lines: SnapLine[]
  /** 被对齐的元素 id（用于极浅高亮反馈） */
  hitIds: string[]
  snappedX: boolean
  snappedY: boolean
}

const centerX = (b: Bounds) => (b.minX + b.maxX) / 2
const centerY = (b: Bounds) => (b.minY + b.maxY) / 2
const overlapsY = (a: Bounds, b: Bounds) => a.minY <= b.maxY && a.maxY >= b.minY
const overlapsX = (a: Bounds, b: Bounds) => a.minX <= b.maxX && a.maxX >= b.minX

interface AxisMatch {
  delta: number
  position: number
  ids: string[]
}

/**
 * 单轴对齐吸附：中心对齐优先于边对齐，同类候选取距离最近的一个
 * （避免密集元素之间来回跳）。
 */
function alignAxis(
  moving: Bounds,
  others: SnapCandidate[],
  axis: 'x' | 'y',
  threshold: number,
): AxisMatch | null {
  const movingCenter = axis === 'x' ? centerX(moving) : centerY(moving)
  const movingEdges = axis === 'x' ? [moving.minX, moving.maxX] : [moving.minY, moving.maxY]

  let bestCenter: AxisMatch | null = null
  let bestEdge: AxisMatch | null = null

  for (const other of others) {
    const oc = axis === 'x' ? centerX(other.bounds) : centerY(other.bounds)
    const dc = oc - movingCenter
    if (Math.abs(dc) <= threshold && (!bestCenter || Math.abs(dc) < Math.abs(bestCenter.delta))) {
      bestCenter = { delta: dc, position: oc, ids: [other.id] }
    }
    const oEdges = axis === 'x' ? [other.bounds.minX, other.bounds.maxX] : [other.bounds.minY, other.bounds.maxY]
    for (const me of movingEdges) {
      for (const oe of oEdges) {
        const d = oe - me
        if (Math.abs(d) <= threshold && (!bestEdge || Math.abs(d) < Math.abs(bestEdge.delta))) {
          bestEdge = { delta: d, position: oe, ids: [other.id] }
        }
      }
    }
  }
  return bestCenter ?? bestEdge
}

/** 网格吸附：把最近的边吸到网格线上（不画参考线，网格本身就是参照） */
function gridSnapAxis(moving: Bounds, axis: 'x' | 'y', gridSize: number, threshold: number): number | null {
  const size = clamp(gridSize, 4, 200)
  if (!Number.isFinite(size) || size <= 0) return null
  const edges = axis === 'x' ? [moving.minX, moving.maxX] : [moving.minY, moving.maxY]
  let best: number | null = null
  for (const edge of edges) {
    const target = Math.round(edge / size) * size
    const d = target - edge
    if (Math.abs(d) <= threshold && (best === null || Math.abs(d) < Math.abs(best))) best = d
  }
  return best
}

/** 等距吸附：与相邻元素保持同样的间隔（阈值更宽，只作为兜底） */
function equalSpacingAxis(
  moving: Bounds,
  others: SnapCandidate[],
  axis: 'x' | 'y',
  threshold: number,
): AxisMatch | null {
  const horizontal = axis === 'x'
  const list = others
    .filter((o) => (horizontal ? overlapsY(o.bounds, moving) : overlapsX(o.bounds, moving)))
    .sort((a, b) => (horizontal ? a.bounds.minX - b.bounds.minX : a.bounds.minY - b.bounds.minY))
  if (list.length < 2) return null
  const gaps: number[] = []
  for (let i = 0; i < list.length - 1; i++) {
    const gap = horizontal
      ? list[i + 1].bounds.minX - list[i].bounds.maxX
      : list[i + 1].bounds.minY - list[i].bounds.maxY
    if (gap > 1) gaps.push(gap)
  }
  if (!gaps.length) return null
  let best: AxisMatch | null = null
  for (const gap of gaps) {
    for (const o of list) {
      // 放到右侧 / 下方
      const after = horizontal ? o.bounds.maxX + gap - moving.minX : o.bounds.maxY + gap - moving.minY
      if (Math.abs(after) <= threshold && (!best || Math.abs(after) < Math.abs(best.delta))) {
        best = { delta: after, position: horizontal ? centerY(moving) : centerX(moving), ids: [o.id] }
      }
      // 放到左侧 / 上方
      const before = horizontal ? o.bounds.minX - gap - moving.maxX : o.bounds.minY - gap - moving.maxY
      if (Math.abs(before) <= threshold && (!best || Math.abs(before) < Math.abs(best.delta))) {
        best = { delta: before, position: horizontal ? centerY(moving) : centerX(moving), ids: [o.id] }
      }
    }
  }
  return best
}

/**
 * 智能吸附：元素吸附 > 网格吸附 > 等距吸附（同轴只取一个来源）。
 * 参考线交给调用方决定怎么画（关闭 / 短线段 / 贯穿线）。
 */
export function computeSnapping(
  moving: Bounds,
  others: SnapCandidate[],
  zoom: number,
  settings: SnapSettings,
): SnapResult {
  const result: SnapResult = { dx: 0, dy: 0, lines: [], hitIds: [], snappedX: false, snappedY: false }
  const threshold = clamp(settings.threshold / zoom, 0.5, 400)
  const spacingThreshold = clamp((settings.threshold * 1.5) / zoom, 0.5, 600)

  const applyAxis = (axis: 'x' | 'y', match: AxisMatch | null, drawLine: boolean) => {
    if (!match) return false
    if (axis === 'x') {
      result.dx = match.delta
      result.snappedX = true
    } else {
      result.dy = match.delta
      result.snappedY = true
    }
    for (const id of match.ids) if (!result.hitIds.includes(id)) result.hitIds.push(id)
    if (drawLine) result.lines.push(lineFor(axis, match, moving, others))
    return true
  }

  if (settings.objectSnap && others.length) {
    const mx = alignAxis(moving, others, 'x', threshold)
    const my = alignAxis(moving, others, 'y', threshold)
    applyAxis('x', mx, true)
    applyAxis('y', my, true)
  }

  if (settings.gridSnap) {
    if (!result.snappedX) {
      const d = gridSnapAxis(moving, 'x', settings.gridSize, threshold)
      if (d != null) {
        result.dx = d
        result.snappedX = true
      }
    }
    if (!result.snappedY) {
      const d = gridSnapAxis(moving, 'y', settings.gridSize, threshold)
      if (d != null) {
        result.dy = d
        result.snappedY = true
      }
    }
  }

  if (settings.equalSpacing && others.length) {
    if (!result.snappedX) {
      const m = equalSpacingAxis(moving, others, 'x', spacingThreshold)
      if (m) applyAxis('x', m, true)
    }
    if (!result.snappedY) {
      const m = equalSpacingAxis(moving, others, 'y', spacingThreshold)
      if (m) applyAxis('y', m, true)
    }
  }

  return result
}

/** 参考线端点：覆盖「移动元素 + 被对齐元素」的范围 */
function lineFor(axis: 'x' | 'y', match: AxisMatch, moving: Bounds, others: SnapCandidate[]): SnapLine {
  const involved = others.filter((o) => match.ids.includes(o.id)).map((o) => o.bounds)
  if (axis === 'x') {
    let from = moving.minY
    let to = moving.maxY
    for (const b of involved) {
      from = Math.min(from, b.minY)
      to = Math.max(to, b.maxY)
    }
    return { orientation: 'v', position: match.position, from, to }
  }
  let from = moving.minX
  let to = moving.maxX
  for (const b of involved) {
    from = Math.min(from, b.minX)
    to = Math.max(to, b.maxX)
  }
  return { orientation: 'h', position: match.position, from, to }
}
