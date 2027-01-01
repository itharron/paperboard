import { getElementBounds } from './math'
import type { Bounds, PbElement } from './types'

const CELL_SIZE = 320

/** 整数网格键：避免每次落格都拼字符串（重建时零字符串分配） */
function cellKey(cx: number, cy: number) {
  return (cx + 0x10000) * 0x20000 + (cy + 0x10000)
}

/**
 * 均匀网格空间索引：按元素 AABB 落格，查询时只取与矩形相交的格子里的元素。
 * 结构变化时惰性重建，平移/缩放不会触发重建。
 *
 * 实现要点（对应「文档越大越卡」的取证结论）：
 * - 包围盒存在一块 Float64Array 里，落格键是整数，重建时不再按元素分配对象/字符串
 * - 每个元素的下标即在 elements 里的 z 序，查询返回的槽位天然有序，
 *   命中判定可以从「全部元素线性遍历」退化成「几个候选按 z 序倒着判」
 */
export class ElementIndex {
  private boxes = new Float64Array(0)
  private count = 0
  private cells = new Map<number, number[]>()
  private stamp = new Uint32Array(0)
  private gen = 0
  private dirty = true
  private elementRef: PbElement[] | null = null

  invalidate() {
    this.dirty = true
  }

  rebuild(elements: PbElement[]) {
    const n = elements.length
    if (this.boxes.length < n * 4) this.boxes = new Float64Array(Math.max(n * 4, 1024))
    if (this.stamp.length < n) this.stamp = new Uint32Array(Math.max(n, 1024))
    this.cells.clear()
    for (let i = 0; i < n; i++) {
      const el = elements[i]
      let minX: number
      let minY: number
      let maxX: number
      let maxY: number
      if (el.angle) {
        const b = getElementBounds(el)
        minX = b.minX
        minY = b.minY
        maxX = b.maxX
        maxY = b.maxY
      } else {
        // 未旋转的快速路径：不分配四角数组
        const pad = (el.type === 'text' ? 2 : 0) + el.strokeWidth / 2
        minX = el.x - pad
        minY = el.y - pad
        maxX = el.x + el.width + pad
        maxY = el.y + el.height + pad
      }
      const o = i * 4
      this.boxes[o] = minX
      this.boxes[o + 1] = minY
      this.boxes[o + 2] = maxX
      this.boxes[o + 3] = maxY
      const x0 = Math.floor(minX / CELL_SIZE)
      const x1 = Math.floor(maxX / CELL_SIZE)
      const y0 = Math.floor(minY / CELL_SIZE)
      const y1 = Math.floor(maxY / CELL_SIZE)
      for (let cx = x0; cx <= x1; cx++) {
        for (let cy = y0; cy <= y1; cy++) {
          const key = cellKey(cx, cy)
          let list = this.cells.get(key)
          if (!list) {
            list = []
            this.cells.set(key, list)
          }
          list.push(i)
        }
      }
    }
    this.count = n
    this.dirty = false
    this.elementRef = elements
  }

  private ensure(elements: PbElement[]) {
    if (this.dirty || this.elementRef !== elements) this.rebuild(elements)
  }

  /**
   * 与矩形相交的元素槽位（升序 = z 序，可直接按下标取 elements[slot]）。
   * 视口覆盖的格子过多时退化为线性扫描，只返回包围盒真的相交的元素。
   */
  query(rect: Bounds, elements: PbElement[]): number[] {
    this.ensure(elements)
    const out: number[] = []
    const x0 = Math.floor(rect.minX / CELL_SIZE)
    const x1 = Math.floor(rect.maxX / CELL_SIZE)
    const y0 = Math.floor(rect.minY / CELL_SIZE)
    const y1 = Math.floor(rect.maxY / CELL_SIZE)
    const cellCount = (x1 - x0 + 1) * (y1 - y0 + 1)
    if (cellCount > 4096) {
      const boxes = this.boxes
      for (let i = 0; i < this.count; i++) {
        const o = i * 4
        if (boxes[o] > rect.maxX || boxes[o + 2] < rect.minX) continue
        if (boxes[o + 1] > rect.maxY || boxes[o + 3] < rect.minY) continue
        out.push(i)
      }
      return out
    }
    const g = ++this.gen
    const boxes = this.boxes
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const list = this.cells.get(cellKey(cx, cy))
        if (!list) continue
        for (let k = 0; k < list.length; k++) {
          const slot = list[k]
          if (this.stamp[slot] === g) continue
          this.stamp[slot] = g
          const o = slot * 4
          if (boxes[o] > rect.maxX || boxes[o + 2] < rect.minX) continue
          if (boxes[o + 1] > rect.maxY || boxes[o + 3] < rect.minY) continue
          out.push(slot)
        }
      }
    }
    out.sort((a, b) => a - b)
    return out
  }

  bounds(slot: number): Bounds {
    const o = slot * 4
    return {
      minX: this.boxes[o],
      minY: this.boxes[o + 1],
      maxX: this.boxes[o + 2],
      maxY: this.boxes[o + 3],
    }
  }

  get size() {
    return this.count
  }
}
