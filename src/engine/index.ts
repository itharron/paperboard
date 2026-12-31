import { boundsIntersect, getElementBounds } from './math'
import type { Bounds, PbElement } from './types'

const CELL_SIZE = 320

/**
 * 均匀网格空间索引：按元素 AABB 落格，查询时只取与视口相交的格子里的元素。
 * 结构变化时惰性重建，平移/缩放不会触发重建。
 */
export class ElementIndex {
  private cells = new Map<string, string[]>()
  private boundsById = new Map<string, Bounds>()
  private dirty = true
  private elementRef: PbElement[] | null = null

  invalidate() {
    this.dirty = true
  }

  private cellKey(cx: number, cy: number) {
    return `${cx},${cy}`
  }

  rebuild(elements: PbElement[]) {
    this.cells.clear()
    this.boundsById.clear()
    for (const el of elements) {
      const b = getElementBounds(el)
      this.boundsById.set(el.id, b)
      const x0 = Math.floor(b.minX / CELL_SIZE)
      const x1 = Math.floor(b.maxX / CELL_SIZE)
      const y0 = Math.floor(b.minY / CELL_SIZE)
      const y1 = Math.floor(b.maxY / CELL_SIZE)
      for (let cx = x0; cx <= x1; cx++) {
        for (let cy = y0; cy <= y1; cy++) {
          const key = this.cellKey(cx, cy)
          let list = this.cells.get(key)
          if (!list) {
            list = []
            this.cells.set(key, list)
          }
          list.push(el.id)
        }
      }
    }
    this.dirty = false
    this.elementRef = elements
  }

  private ensure(elements: PbElement[]) {
    if (this.dirty || this.elementRef !== elements) this.rebuild(elements)
  }

  /** 返回与矩形区域相交的元素 id（无序） */
  query(rect: Bounds, elements: PbElement[]): string[] {
    this.ensure(elements)
    const result: string[] = []
    const seen = new Set<string>()
    const x0 = Math.floor(rect.minX / CELL_SIZE)
    const x1 = Math.floor(rect.maxX / CELL_SIZE)
    const y0 = Math.floor(rect.minY / CELL_SIZE)
    const y1 = Math.floor(rect.maxY / CELL_SIZE)
    const cellCount = (x1 - x0 + 1) * (y1 - y0 + 1)
    if (cellCount > 4096) {
      // 视口过大时直接线性扫描
      for (const el of elements) {
        const b = this.boundsById.get(el.id) ?? getElementBounds(el)
        if (boundsIntersect(b, rect)) result.push(el.id)
      }
      return result
    }
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const list = this.cells.get(this.cellKey(cx, cy))
        if (!list) continue
        for (const id of list) {
          if (seen.has(id)) continue
          seen.add(id)
          const b = this.boundsById.get(id)
          if (b && boundsIntersect(b, rect)) result.push(id)
        }
      }
    }
    return result
  }

  getBounds(id: string): Bounds | undefined {
    return this.boundsById.get(id)
  }
}
