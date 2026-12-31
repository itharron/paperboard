import { clamp } from './math'
import type { SnapLine } from './renderer'
import type { Bounds } from './types'

export interface SnapResult {
  dx: number
  dy: number
  lines: SnapLine[]
}

function centerX(b: Bounds) {
  return (b.minX + b.maxX) / 2
}
function centerY(b: Bounds) {
  return (b.minY + b.maxY) / 2
}

function overlapsY(a: Bounds, b: Bounds) {
  return a.minY <= b.maxY && a.maxY >= b.minY
}
function overlapsX(a: Bounds, b: Bounds) {
  return a.minX <= b.maxX && a.maxX >= b.minX
}

/** 对齐吸附：边缘 + 中心线 */
function alignmentSnap(moving: Bounds, others: Bounds[], threshold: number): SnapResult {
  const result: SnapResult = { dx: 0, dy: 0, lines: [] }
  const movingXs = [moving.minX, centerX(moving), moving.maxX]
  const movingYs = [moving.minY, centerY(moving), moving.maxY]

  let bestDx = Infinity
  let bestDy = Infinity
  let matchedX: { value: number; bounds: Bounds[] } | null = null
  let matchedY: { value: number; bounds: Bounds[] } | null = null

  for (const other of others) {
    const xs = [other.minX, centerX(other), other.maxX]
    for (const mx of movingXs) {
      for (const ox of xs) {
        const d = ox - mx
        if (Math.abs(d) <= threshold && Math.abs(d) < Math.abs(bestDx)) {
          bestDx = d
          matchedX = { value: ox, bounds: [other] }
        }
      }
    }
    const ys = [other.minY, centerY(other), other.maxY]
    for (const my of movingYs) {
      for (const oy of ys) {
        const d = oy - my
        if (Math.abs(d) <= threshold && Math.abs(d) < Math.abs(bestDy)) {
          bestDy = d
          matchedY = { value: oy, bounds: [other] }
        }
      }
    }
  }

  if (matchedX && Number.isFinite(bestDx)) {
    result.dx = bestDx
    const moved: Bounds = {
      ...moving,
      minX: moving.minX + bestDx,
      maxX: moving.maxX + bestDx,
    }
    let from = moved.minY
    let to = moved.maxY
    for (const b of matchedX.bounds) {
      from = Math.min(from, b.minY)
      to = Math.max(to, b.maxY)
    }
    result.lines.push({ orientation: 'v', position: matchedX.value, from, to })
  }
  if (matchedY && Number.isFinite(bestDy)) {
    result.dy = bestDy
    const moved: Bounds = {
      ...moving,
      minY: moving.minY + bestDy,
      maxY: moving.maxY + bestDy,
    }
    let from = moved.minX
    let to = moved.maxX
    for (const b of matchedY.bounds) {
      from = Math.min(from, b.minX)
      to = Math.max(to, b.maxX)
    }
    result.lines.push({ orientation: 'h', position: matchedY.value, from, to })
  }
  return result
}

/** 等距吸附：与其它元素保持同样的间隔 */
function equalSpacingSnap(moving: Bounds, others: Bounds[], threshold: number): SnapResult {
  const result: SnapResult = { dx: 0, dy: 0, lines: [] }

  // 水平方向：只看纵向有重叠的元素
  const horizontal = others.filter((o) => overlapsY(o, moving)).sort((a, b) => a.minX - b.minX)
  if (horizontal.length >= 2) {
    const gaps: number[] = []
    for (let i = 0; i < horizontal.length - 1; i++) {
      const gap = horizontal[i + 1].minX - horizontal[i].maxX
      if (gap > 1) gaps.push(gap)
    }
    let best = Infinity
    let bestDx = 0
    let line: SnapLine | null = null
    for (const gap of gaps) {
      for (let i = 0; i < horizontal.length; i++) {
        const o = horizontal[i]
        // 放在右侧
        const dxRight = o.maxX + gap - moving.minX
        if (Math.abs(dxRight) <= threshold && Math.abs(dxRight) < Math.abs(best)) {
          best = dxRight
          bestDx = dxRight
          line = { orientation: 'h', position: centerY(moving), from: o.maxX, to: o.maxX + gap + moving.maxX - moving.minX }
        }
        // 放在左侧
        const dxLeft = o.minX - gap - moving.maxX
        if (Math.abs(dxLeft) <= threshold && Math.abs(dxLeft) < Math.abs(best)) {
          best = dxLeft
          bestDx = dxLeft
          line = { orientation: 'h', position: centerY(moving), from: moving.minX + dxLeft, to: o.minX }
        }
      }
    }
    if (Number.isFinite(best) && line) {
      result.dx = bestDx
      result.lines.push(line)
    }
  }

  // 垂直方向
  const vertical = others.filter((o) => overlapsX(o, moving)).sort((a, b) => a.minY - b.minY)
  if (vertical.length >= 2) {
    const gaps: number[] = []
    for (let i = 0; i < vertical.length - 1; i++) {
      const gap = vertical[i + 1].minY - vertical[i].maxY
      if (gap > 1) gaps.push(gap)
    }
    let best = Infinity
    let bestDy = 0
    let line: SnapLine | null = null
    for (const gap of gaps) {
      for (const o of vertical) {
        const dyBelow = o.maxY + gap - moving.minY
        if (Math.abs(dyBelow) <= threshold && Math.abs(dyBelow) < Math.abs(best)) {
          best = dyBelow
          bestDy = dyBelow
          line = { orientation: 'v', position: centerX(moving), from: o.maxY, to: o.maxY + gap + moving.maxY - moving.minY }
        }
        const dyAbove = o.minY - gap - moving.maxY
        if (Math.abs(dyAbove) <= threshold && Math.abs(dyAbove) < Math.abs(best)) {
          best = dyAbove
          bestDy = dyAbove
          line = { orientation: 'v', position: centerX(moving), from: moving.minY + dyAbove, to: o.minY }
        }
      }
    }
    if (Number.isFinite(best) && line) {
      result.dy = bestDy
      result.lines.push(line)
    }
  }

  return result
}

/** 智能吸附：对齐优先，其次等距 */
export function computeSnapping(moving: Bounds, others: Bounds[], zoom: number): SnapResult {
  const threshold = clamp(8 / zoom, 2, 40)
  const align = alignmentSnap(moving, others, threshold)
  const spacing = equalSpacingSnap(
    {
      minX: moving.minX + align.dx,
      minY: moving.minY + align.dy,
      maxX: moving.maxX + align.dx,
      maxY: moving.maxY + align.dy,
    },
    others,
    threshold,
  )
  return {
    dx: align.dx + spacing.dx,
    dy: align.dy + spacing.dy,
    lines: [...align.lines, ...spacing.lines],
  }
}
