import type { PbElement } from './types'

/** 元素快照 + 它在 z 序里的位置，undo 时能原样插回去 */
export interface ElementSnapshot {
  element: PbElement
  index: number
}

export interface HistoryEntry {
  label: string
  before: ElementSnapshot[]
  after: ElementSnapshot[]
  selectionBefore: string[]
  selectionAfter: string[]
  coalesceKey?: string
  time: number
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T
}

function mergeSnapshots(base: ElementSnapshot[], patch: ElementSnapshot[]): ElementSnapshot[] {
  const map = new Map(base.map((s) => [s.element.id, s]))
  for (const s of patch) map.set(s.element.id, s)
  return [...map.values()]
}

/**
 * 命令式撤销栈：记录改动前后涉及的元素数组。
 * 连续同类操作（同一 coalesceKey）在时间窗口内合并成一条，上限 100 步。
 */
export class History {
  private undoStack: HistoryEntry[] = []
  private redoStack: HistoryEntry[] = []
  limit = 100
  onChange: () => void = () => {}

  get canUndo() {
    return this.undoStack.length > 0
  }

  get canRedo() {
    return this.redoStack.length > 0
  }

  get undoLabel() {
    return this.undoStack[this.undoStack.length - 1]?.label ?? ''
  }

  get redoLabel() {
    return this.redoStack[this.redoStack.length - 1]?.label ?? ''
  }

  push(entry: Omit<HistoryEntry, 'time'> & { time?: number }) {
    const full: HistoryEntry = { ...entry, time: entry.time ?? Date.now() }
    const top = this.undoStack[this.undoStack.length - 1]
    if (
      full.coalesceKey &&
      top &&
      top.coalesceKey === full.coalesceKey &&
      full.time - top.time < 900
    ) {
      top.after = mergeSnapshots(top.after, full.after)
      top.selectionAfter = full.selectionAfter
      top.time = full.time
      this.redoStack.length = 0
      this.onChange()
      return
    }
    this.undoStack.push(full)
    if (this.undoStack.length > this.limit) this.undoStack.shift()
    this.redoStack.length = 0
    this.onChange()
  }

  undo(): HistoryEntry | null {
    const entry = this.undoStack.pop()
    if (!entry) return null
    this.redoStack.push(entry)
    this.onChange()
    return entry
  }

  redo(): HistoryEntry | null {
    const entry = this.redoStack.pop()
    if (!entry) return null
    this.undoStack.push(entry)
    this.onChange()
    return entry
  }

  clear() {
    this.undoStack.length = 0
    this.redoStack.length = 0
    this.onChange()
  }

  /** 缩小上限后裁掉多余的历史（偏好里改撤销步数时调用） */
  trim() {
    while (this.undoStack.length > this.limit) this.undoStack.shift()
  }

  /** 给外部展示用 */
  get size() {
    return this.undoStack.length
  }
}

export function snapshotOf(elements: PbElement[], ids: string[]): ElementSnapshot[] {
  const snaps: ElementSnapshot[] = []
  const idSet = new Set(ids)
  elements.forEach((el, index) => {
    if (idSet.has(el.id)) snaps.push({ element: clone(el), index })
  })
  return snaps
}

export { clone as deepClone }
