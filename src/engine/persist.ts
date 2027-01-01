/**
 * 文档持久化：把「深拷贝 + JSON 序列化 + IndexedDB 写入」从主线程搬到 Worker。
 *
 * 取证结论：2000 元素文档里 sceneToDocument 的深拷贝约 106ms、JSON.stringify 约 62ms、
 * 写入 IDB 约 78ms，全部落在主线程——自动保存正好会在停笔 700ms 后的输入帧里执行，
 * 直接把一帧撑到 190ms 以上。
 *
 * 现在主线程只做一件事：把点集压进可转移的 TypedArray（拷贝是 memcpy 级），
 * 剩下重建对象、序列化、写库（含快照）都在 Worker 里做。
 */
import type { Scene } from './scene'
import { sceneToDocument } from './serialize'
import { maybeSaveSnapshot, saveCurrent } from './storage'
import type { AppStateDoc, BinaryFileData, PbElement, Point } from './types'

export interface PersistPayload {
  /** 已剥离 points / pressures 的元素元数据 */
  meta: PbElement[]
  /** 每个元素的点区间（len = meta.length + 1） */
  coordOffsets: Uint32Array
  /** 所有元素的点坐标（x0,y0,x1,y1,...） */
  coords: Float64Array
  /** 每个元素的压感区间（无压感时两端相等） */
  pressureOffsets: Uint32Array
  pressures: Float32Array
  appState: AppStateDoc
  files: Record<string, BinaryFileData>
}

export interface PersistResult {
  at: number
  snapshot: boolean
  /** Worker 内耗时（序列化 + 写库），用于自检 */
  ms: number
}

export interface PersistRequestBody {
  id: number
  payload: PersistPayload
  snapshot: boolean
}

export interface PersistResponseBody {
  id: number
  ok: boolean
  at: number
  snapshot: boolean
  ms: number
  error?: string
}

/** 复用缓冲区，避免每次保存都重新分配几十 MB */
let coordScratch = new Float64Array(1 << 16)
let pressScratch = new Float32Array(1 << 16)
let offsetScratch = new Uint32Array(1024)

export function buildPersistPayload(
  scene: Scene,
  appState: AppStateDoc,
): { payload: PersistPayload; transfer: ArrayBuffer[] } {
  const els = scene.elements
  const n = els.length
  let totalPoints = 0
  for (let i = 0; i < n; i++) totalPoints += els[i].points.length
  if (coordScratch.length < totalPoints * 2) coordScratch = new Float64Array(totalPoints * 2)
  if (pressScratch.length < totalPoints) pressScratch = new Float32Array(totalPoints)
  if (offsetScratch.length < (n + 1) * 2) offsetScratch = new Uint32Array((n + 1) * 2)

  const coordOffsets = offsetScratch.subarray(0, n + 1)
  const pressureOffsets = offsetScratch.subarray(n + 1, (n + 1) * 2)
  const meta: PbElement[] = new Array(n)
  let pi = 0
  let ci = 0
  for (let i = 0; i < n; i++) {
    const el = els[i]
    // 偏移量一律用「点序号」，coords 里每个点占两个 float
    coordOffsets[i] = ci >> 1
    pressureOffsets[i] = pi
    const pts = el.points
    for (let k = 0; k < pts.length; k++) {
      coordScratch[ci++] = pts[k][0]
      coordScratch[ci++] = pts[k][1]
    }
    const prs = el.pressures
    if (prs && prs.length === pts.length) {
      for (let k = 0; k < prs.length; k++) pressScratch[pi++] = prs[k]
    }
    const { points: _p, pressures: _q, ...rest } = el
    meta[i] = rest as PbElement
  }
  coordOffsets[n] = ci >> 1
  pressureOffsets[n] = pi

  const coords = coordScratch.slice(0, ci)
  const pressures = pressScratch.slice(0, pi)
  const payload: PersistPayload = {
    meta,
    coordOffsets: coordOffsets.slice(),
    coords,
    pressureOffsets: pressureOffsets.slice(),
    pressures,
    appState: { ...appState },
    files: scene.files,
  }
  const transfer: ArrayBuffer[] = [
    payload.coordOffsets.buffer as ArrayBuffer,
    payload.coords.buffer as ArrayBuffer,
    payload.pressureOffsets.buffer as ArrayBuffer,
    payload.pressures.buffer as ArrayBuffer,
  ]
  return { payload, transfer }
}

/** Worker 侧：把扁平数组还原成元素对象（不入库，只给需要时复用） */
export function expandPersistPayload(payload: PersistPayload): PbElement[] {
  const { meta, coords, coordOffsets, pressures, pressureOffsets } = payload
  const out: PbElement[] = new Array(meta.length)
  for (let i = 0; i < meta.length; i++) {
    const el = meta[i]
    const s = coordOffsets[i]
    const e = coordOffsets[i + 1]
    const points: Point[] = new Array(e - s)
    for (let k = s; k < e; k++) points[k - s] = [coords[k * 2], coords[k * 2 + 1]]
    const ps = pressureOffsets[i]
    const pe = pressureOffsets[i + 1]
    if (pe > ps) {
      const prs = new Array(pe - ps)
      for (let k = ps; k < pe; k++) prs[k - ps] = pressures[k]
      el.pressures = prs
    }
    el.points = points
    out[i] = el
  }
  return out
}

/**
 * 保存通道：优先走 Worker；Worker 不可用时退回主线程同步路径（保证功能不降级）。
 * 同一时刻只保留最新的待保存文档，避免连续保存互相排队。
 */
export class Persistence {
  private worker: Worker | null = null
  private seq = 0
  private pending = new Map<number, (r: PersistResponseBody) => void>()

  private ensureWorker() {
    if (this.worker) return this.worker
    try {
      const w = new Worker(new URL('./persist.worker.ts', import.meta.url), { type: 'module' })
      w.onmessage = (ev: MessageEvent<PersistResponseBody>) => {
        const body = ev.data
        const done = this.pending.get(body.id)
        if (done) {
          this.pending.delete(body.id)
          done(body)
        }
      }
      this.worker = w
    } catch {
      this.worker = null
    }
    return this.worker
  }

  /** 离峰保存（主线程只做 TypedArray 拷贝） */
  async save(scene: Scene, appState: AppStateDoc, snapshot: boolean): Promise<PersistResult> {
    const worker = this.ensureWorker()
    if (!worker) return this.saveOnMainThread(scene, appState, snapshot)
    const { payload, transfer } = buildPersistPayload(scene, appState)
    const id = ++this.seq
    const started = performance.now()
    const result = await new Promise<PersistResponseBody>((resolve) => {
      this.pending.set(id, resolve)
      worker.postMessage({ id, payload, snapshot } satisfies PersistRequestBody, transfer)
    })
    if (!result.ok) throw new Error(result.error ?? '保存失败')
    void started
    return { at: result.at, snapshot: result.snapshot, ms: result.ms }
  }

  /** 主线程同步落库（窗口关闭 / 手动保存等必须当场写实的场景） */
  async saveOnMainThread(
    scene: Scene,
    appState: AppStateDoc,
    snapshot: boolean,
  ): Promise<PersistResult> {
    const t0 = performance.now()
    const doc = sceneToDocument(scene, appState)
    await saveCurrent(doc)
    let wrote = false
    if (snapshot) wrote = await maybeSaveSnapshot(doc, true)
    return { at: Date.now(), snapshot: wrote, ms: performance.now() - t0 }
  }

  dispose() {
    this.worker?.terminate()
    this.worker = null
    this.pending.clear()
  }
}
