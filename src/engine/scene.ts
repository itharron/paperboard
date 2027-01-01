import { ElementIndex } from './index'
import { hitTestElement } from './hitTest'
import type { HitOptions } from './hitTest'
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
    const slots = this.index.query(bounds, this.elements)
    const out: PbElement[] = new Array(slots.length)
    for (let i = 0; i < slots.length; i++) out[i] = this.elements[slots[i]]
    return out
  }

  /**
   * 命中判定（走空间索引）：只对与指针附近相交的元素做精确判定，按 z 序从上层往下。
   * 成本与文档规模基本无关，替代原来「全部元素线性遍历」。
   */
  hitTest(x: number, y: number, opts: HitOptions = {}): PbElement | null {
    const threshold = opts.threshold ?? 10
    // 框的标题栏与描边容差可能比阈值大，查询框留够余量
    const r = Math.max(threshold, 8)
    const slots = this.index.query({ minX: x - r, minY: y - r, maxX: x + r, maxY: y + r }, this.elements)
    for (let i = slots.length - 1; i >= 0; i--) {
      const el = this.elements[slots[i]]
      if (el.isDeleted) continue
      if (opts.excludeIds?.has(el.id)) continue
      if (opts.skipFrames && el.type === 'frame') continue
      if (hitTestElement(el, x, y, threshold)) return el
    }
    return null
  }

  /** 区域内所有可命中元素（橡皮用，同样只判候选） */
  hitTestAll(x: number, y: number, threshold: number): PbElement[] {
    const r = Math.max(threshold, 8)
    const slots = this.index.query({ minX: x - r, minY: y - r, maxX: x + r, maxY: y + r }, this.elements)
    const out: PbElement[] = []
    for (const slot of slots) {
      const el = this.elements[slot]
      if (el.isDeleted || el.locked) continue
      if (hitTestElement(el, x, y, threshold)) out.push(el)
    }
    return out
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
