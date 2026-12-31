import { ElementIndex } from './index'
import { boundsIntersect, getElementBounds } from './math'
import type { BinaryFileData, Bounds, PbElement } from './types'

/**
 * 场景：元素数组（下标即 z 序）+ id 索引 + 空间索引。
 * 不依赖任何框架，所有变更都必须走这里，保证索引与版本号一致。
 */
export class Scene {
  elements: PbElement[] = []
  files: Record<string, BinaryFileData> = {}
  index = new ElementIndex()
  /** 任何结构/属性变化都自增，渲染层据此判断是否需要重绘 */
  version = 0

  private idMap = new Map<string, PbElement>()

  constructor(elements: PbElement[] = [], files: Record<string, BinaryFileData> = {}) {
    this.elements = elements
    this.files = files
    this.reindex()
  }

  /** 结构性变化（增删/改序）后调用 */
  reindex() {
    this.idMap.clear()
    for (const el of this.elements) this.idMap.set(el.id, el)
    this.index.invalidate()
    this.version++
  }

  /** 元素属性变化后调用 */
  touch() {
    this.index.invalidate()
    this.version++
  }

  get(id: string): PbElement | undefined {
    return this.idMap.get(id)
  }

  has(id: string) {
    return this.idMap.has(id)
  }

  getMany(ids: Iterable<string>): PbElement[] {
    const out: PbElement[] = []
    for (const id of ids) {
      const el = this.idMap.get(id)
      if (el) out.push(el)
    }
    return out
  }

  /** 按当前 z 序返回 ids 对应元素 */
  getManyOrdered(ids: Iterable<string>): PbElement[] {
    const set = new Set(ids)
    return this.elements.filter((el) => set.has(el.id))
  }

  add(el: PbElement, index?: number) {
    if (index == null || index >= this.elements.length) this.elements.push(el)
    else this.elements.splice(Math.max(0, index), 0, el)
    this.reindex()
  }

  addAll(els: PbElement[], atStart = false) {
    if (atStart) this.elements.unshift(...els)
    else this.elements.push(...els)
    this.reindex()
  }

  remove(ids: Iterable<string>) {
    const set = new Set(ids)
    if (!set.size) return
    this.elements = this.elements.filter((el) => !set.has(el.id))
    this.reindex()
  }

  replaceAll(elements: PbElement[], files?: Record<string, BinaryFileData>) {
    this.elements = elements
    if (files) this.files = files
    this.reindex()
  }

  clear() {
    this.elements = []
    this.files = {}
    this.reindex()
  }

  /** 全部元素（内存中不含 isDeleted 的占位元素） */
  all(): PbElement[] {
    return this.elements
  }

  count() {
    return this.elements.length
  }

  /** 视口裁剪：返回与矩形相交的元素（按 z 序） */
  getElementsInBounds(bounds: Bounds): PbElement[] {
    const ids = new Set(this.index.query(bounds, this.elements))
    if (ids.size === this.elements.length) return this.elements
    return this.elements.filter((el) => ids.has(el.id))
  }

  getBounds(): Bounds | null {
    if (!this.elements.length) return null
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const el of this.elements) {
      const b = getElementBounds(el)
      if (b.minX < minX) minX = b.minX
      if (b.minY < minY) minY = b.minY
      if (b.maxX > maxX) maxX = b.maxX
      if (b.maxY > maxY) maxY = b.maxY
    }
    return { minX, minY, maxX, maxY }
  }

  getElementsInRect(rect: Bounds, fullyInside = false): PbElement[] {
    const out: PbElement[] = []
    for (const el of this.elements) {
      if (el.locked) {
        // 锁定元素仍可被框选，但不参与拖动
      }
      const b = getElementBounds(el)
      if (fullyInside) {
        if (b.minX >= rect.minX && b.maxX <= rect.maxX && b.minY >= rect.minY && b.maxY <= rect.maxY) {
          out.push(el)
        }
      } else if (boundsIntersect(b, rect)) {
        out.push(el)
      }
    }
    return out
  }

  /** 元素所在帧（目前只支持单层帧） */
  getFrameOf(el: PbElement): PbElement | undefined {
    if (!el.frameId) return undefined
    return this.get(el.frameId)
  }

  getFrames(): PbElement[] {
    return this.elements.filter((el) => el.type === 'frame')
  }
}
