/**
 * 规模取证工装（只在 vite dev 下可用，不进入生产构建）。
 *
 * 目的：把「文档越大越卡」的怀疑拆成可重复测量的若干项，在 100 / 500 / 2000 元素
 * 三档同分布文档上分别测，改前改后跑同一份数据（doc 由固定种子生成，逐字节一致）。
 *
 * 测量项：
 *   static.warm   静止层无变化重绘（= 视口变化/整层重刷的成本，O(可见元素)）
 *   static.edit   静止层单元素变更后重绘（= 抬笔、拖拽结束后的常规重绘）
 *   static.pan    平移 40px 后重绘
 *   static.cold   清空元素位图缓存后整层重建（= 缩放换桶/换主题）
 *   ink.frames    书写期每帧（墨迹层增量描绘）耗时
 *   pen.up        抬笔一刻：endInk + 冻结新笔画 + 静止层整层重绘
 *   outline.*     单条自由笔的轮廓重算+栅格化（冷缓存 drawElementShape），按笔具分档
 *   hit.*         命中判定单次耗时（全量线性遍历 / 单条自由笔）
 *   serialize.*   文档深拷贝、JSON.stringify、IndexedDB 写入、快照写入
 *   mem.*         JS 堆占用
 *
 * 所有渲染 Canvas 都是 1600×900 CSS、dpr 由 CDP 固定为 1；每项测量都在绘制后
 * 读一个像素强制同步光栅化，所以 total 包含真实光栅成本，submit 只是命令提交。
 */
import { emptyOverlay, Renderer } from '../src/engine/renderer'
import type { RenderConfig } from '../src/engine/renderer'
import { Scene } from '../src/engine/scene'
import { appendFreedrawPoint, normalizeElement } from '../src/engine/element'
import { getElementAtPosition, getElementsAtPosition } from '../src/engine/hitTest'
import { drawElementShape } from '../src/engine/shape'
import { sceneToDocument } from '../src/engine/serialize'
import { maybeSaveSnapshot, saveCurrent } from '../src/engine/storage'
import { Persistence } from '../src/engine/persist'
import type { AppStateDoc, PbElement, Point, SceneDocument, Viewport } from '../src/engine/types'

const STAGE_W = 1600
const STAGE_H = 900

const config: RenderConfig = {
  theme: 'light',
  pattern: 'grid-fine',
  density: 20,
  background: '#ffffff',
}

const appState: AppStateDoc = {
  viewBackgroundColor: '#ffffff',
  gridSize: 20,
  scrollX: 0,
  scrollY: 0,
  zoom: 1,
}

const STROKE_POINTS = 240

function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 同分布文档：60% 自由笔（每条 240 点）+ 12% 矩形 + 10% 椭圆 + 8% 菱形 + 5% 线箭头 + 5% 文本 */
function buildDoc(n: number) {
  const rnd = mulberry32(20270101)
  const cols = Math.ceil(Math.sqrt(n))
  const cellW = 220
  const cellH = 190
  const els: PbElement[] = []
  let points = 0
  let freedraw = 0
  const strokeColors = ['#1e1e1e', '#e03131', '#2f9e44', '#1971c2', '#f08c00']
  const fills = ['transparent', '#ffc9c9', '#b2f2ff', '#ffec99']
  for (let i = 0; i < n; i++) {
    const cellX = (i % cols) * cellW + 12 + rnd() * 10
    const cellY = Math.floor(i / cols) * cellH + 12 + rnd() * 10
    const strokeColor = strokeColors[i % strokeColors.length]
    const backgroundColor = fills[i % fills.length]
    const r = rnd()
    if (r < 0.6) {
      const kr = rnd()
      const kind: 'pen' | 'brush' | 'marker' = kr < 0.55 ? 'pen' : kr < 0.78 ? 'brush' : 'marker'
      const pts: Point[] = []
      const pressures: number[] = []
      const phase = rnd() * Math.PI * 2
      const amp = 26 + rnd() * 26
      for (let k = 0; k < STROKE_POINTS; k++) {
        const t = k / (STROKE_POINTS - 1)
        const px = 4 + t * 150 + Math.sin(t * 3.1 + phase) * 6
        const py = 55 + Math.sin(t * Math.PI * 2.2 + phase) * amp + Math.sin(t * 9.3 + phase) * 3
        pts.push([px, py])
        pressures.push(0.45 + 0.6 * Math.abs(Math.sin(t * 6.7 + phase)))
      }
      let maxX = 0
      let maxY = 0
      for (const p of pts) {
        if (p[0] > maxX) maxX = p[0]
        if (p[1] > maxY) maxY = p[1]
      }
      els.push(
        normalizeElement({
          id: `el-${i}`,
          type: 'freedraw',
          x: cellX,
          y: cellY,
          width: maxX,
          height: maxY,
          strokeColor,
          strokeWidth: kind === 'brush' ? 12 : kind === 'marker' ? 16 : 2,
          seed: (i * 7919 + 13) % 2147483647,
          versionNonce: (i * 104729 + 7) % 2147483647,
          points: pts,
          pressures,
          simulatePressure: false,
          strokeKind: kind === 'pen' ? undefined : kind,
          brushHairs: kind === 'brush' ? 14 + (i % 8) : undefined,
          markerAlpha: kind === 'marker' ? 0.3 : undefined,
        }),
      )
      points += pts.length
      freedraw++
    } else if (r < 0.72 || r < 0.82 || r < 0.9) {
      const type = r < 0.72 ? 'rectangle' : r < 0.82 ? 'ellipse' : 'diamond'
      els.push(
        normalizeElement({
          id: `el-${i}`,
          type,
          x: cellX,
          y: cellY,
          width: 110 + rnd() * 50,
          height: 70 + rnd() * 40,
          strokeColor,
          backgroundColor,
          strokeWidth: 2,
          seed: (i * 7919 + 13) % 2147483647,
          versionNonce: (i * 104729 + 7) % 2147483647,
        }),
      )
    } else if (r < 0.95) {
      els.push(
        normalizeElement({
          id: `el-${i}`,
          type: rnd() < 0.5 ? 'arrow' : 'line',
          x: cellX,
          y: cellY,
          width: 120,
          height: 80,
          strokeColor,
          strokeWidth: 2,
          seed: (i * 7919 + 13) % 2147483647,
          versionNonce: (i * 104729 + 7) % 2147483647,
          points: [
            [0, 0],
            [120, 80],
          ],
        }),
      )
    } else {
      els.push(
        normalizeElement({
          id: `el-${i}`,
          type: 'text',
          x: cellX,
          y: cellY,
          width: 0,
          text: `文本 ${i}`,
          fontSize: 20,
          strokeColor,
          seed: (i * 7919 + 13) % 2147483647,
          versionNonce: (i * 104729 + 7) % 2147483647,
        }),
      )
    }
  }
  return { elements: els, freedraw, points }
}

/* ------------------------------- 运行时状态 ------------------------------- */

let stage: HTMLElement
let renderer: Renderer
let scene: Scene
let viewport: Viewport = { scrollX: 0, scrollY: 0, zoom: 1 }
let meta: Record<string, unknown> = {}

function agg(xs: number[]) {
  if (!xs.length) return { n: 0, p50: 0, p95: 0, max: 0, mean: 0 }
  const s = [...xs].sort((a, b) => a - b)
  const pick = (q: number) => s[Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * q)))]
  return {
    n: s.length,
    p50: +pick(0.5).toFixed(3),
    p95: +pick(0.95).toFixed(3),
    max: +s[s.length - 1].toFixed(3),
    mean: +(s.reduce((a, b) => a + b, 0) / s.length).toFixed(3),
  }
}

function flush(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d')
  if (ctx) ctx.getImageData(0, 0, 1, 1)
}

function staticNow(animated: Set<string> = new Set()) {
  const t0 = performance.now()
  renderer.renderStatic(scene, viewport, config, animated, null)
  const t1 = performance.now()
  flush(renderer.staticCanvas)
  const t2 = performance.now()
  return { submit: t1 - t0, total: t2 - t0 }
}

function dynamicNow(animated: Set<string>) {
  const t0 = performance.now()
  renderer.renderDynamic(scene, viewport, config, animated, emptyOverlay())
  const t1 = performance.now()
  flush(renderer.dynamicCanvas)
  const t2 = performance.now()
  return { submit: t1 - t0, total: t2 - t0 }
}

function both(xs: { submit: number; total: number }[]) {
  return { submit: agg(xs.map((v) => v.submit)), total: agg(xs.map((v) => v.total)) }
}

/**
 * 同步光栅化的读回开销：绘制已完成后对同一张 canvas 反复 getImageData 的耗时。
 * 它是个与人无关的常数，从 total 里减掉即可得到「真实绘制成本」。
 */
function flushCost() {
  const a: number[] = []
  const b: number[] = []
  for (let i = 0; i < 9; i++) {
    const t0 = performance.now()
    flush(renderer.staticCanvas)
    a.push(performance.now() - t0)
  }
  for (let i = 0; i < 9; i++) {
    const t0 = performance.now()
    flush(renderer.dynamicCanvas)
    b.push(performance.now() - t0)
  }
  return { static: agg(a), dynamic: agg(b) }
}

function fitViewport() {
  const b = scene.getBounds()
  if (!b) {
    viewport = { scrollX: 0, scrollY: 0, zoom: 1 }
    return
  }
  const pad = 64
  const zoom = Math.min(
    (STAGE_W - pad * 2) / Math.max(1, b.maxX - b.minX),
    (STAGE_H - pad * 2) / Math.max(1, b.maxY - b.minY),
  )
  viewport = {
    zoom,
    scrollX: STAGE_W / 2 / zoom - (b.minX + b.maxX) / 2,
    scrollY: STAGE_H / 2 / zoom - (b.minY + b.maxY) / 2,
  }
}

/** 建一份 n 元素的同分布文档，并把静止层与元素位图缓存预热到「刚打开文档」的状态 */
function load(n: number) {
  if (stage) stage.innerHTML = ''
  const { elements, freedraw, points } = buildDoc(n)
  scene = new Scene(elements)
  renderer = new Renderer(stage)
  renderer.setFiles(scene.files)
  fitViewport()
  renderer.clearCache()
  renderer.renderStatic(scene, viewport, config, new Set(), null)
  flush(renderer.staticCanvas)
  // 与 Renderer.viewSceneBounds 同口径（视口外扩 64）
  const visible = scene.getElementsInBounds({
    minX: -viewport.scrollX - 64,
    minY: -viewport.scrollY - 64,
    maxX: -viewport.scrollX + renderer.width / viewport.zoom + 64,
    maxY: -viewport.scrollY + renderer.height / viewport.zoom + 64,
  }).length
  meta = {
    n,
    freedraw,
    points,
    visible,
    zoom: +viewport.zoom.toFixed(4),
    dpr: renderer.dpr,
    canvas: `${renderer.staticCanvas.width}x${renderer.staticCanvas.height}`,
  }
  return meta
}

function info() {
  return meta
}

function memory() {
  const m = (performance as unknown as { memory?: { usedJSHeapSize: number; totalJSHeapSize: number } }).memory
  return {
    usedJSHeapMB: m ? +(m.usedJSHeapSize / 1048576).toFixed(2) : null,
    totalJSHeapMB: m ? +(m.totalJSHeapSize / 1048576).toFixed(2) : null,
  }
}

/* --------------------------------- 各项测量 -------------------------------- */

/** 先把按预算补画的瓦片补完，保证后续测量不受上一项残留影响 */
function settle() {
  let guard = 0
  while (renderer.pendingTiles && guard++ < 256) {
    renderer.renderStatic(scene, viewport, config, new Set(), null)
  }
  flush(renderer.staticCanvas)
}

function staticWarm(reps = 9) {
  settle()
  const xs: { submit: number; total: number }[] = []
  for (let k = 0; k < reps; k++) xs.push(staticNow())
  return both(xs)
}

function staticEdit(reps = 9) {
  settle()
  const els = scene.elements
  const xs: { submit: number; total: number }[] = []
  for (let k = 0; k < reps; k++) {
    const el = els[(k * 37 + 11) % els.length]
    el.versionNonce = (el.versionNonce + 1) % 2147483647
    scene.touch()
    xs.push(staticNow())
  }
  return both(xs)
}

function staticPan(reps = 9) {
  settle()
  const xs: { submit: number; total: number }[] = []
  const base = viewport.scrollX
  for (let k = 0; k < reps; k++) {
    viewport.scrollX = base + (k + 1) * 40
    xs.push(staticNow())
  }
  viewport.scrollX = base
  staticNow()
  return both(xs)
}

function staticCold() {
  settle()
  renderer.clearCache()
  // 冷重建：第一帧（预算内的部分）+ 补画到完整画面
  const t0 = performance.now()
  renderer.renderStatic(scene, viewport, config, new Set(), null)
  const first = performance.now() - t0
  let guard = 0
  while (renderer.pendingTiles && guard++ < 64) {
    renderer.renderStatic(scene, viewport, config, new Set(), null)
  }
  flush(renderer.staticCanvas)
  return { submit: first, total: performance.now() - t0, frames: guard + 1 }
}

/**
 * 书写期：在文档右侧空白处画一条新笔画，逐帧只追加 perFrame 个点，
 * 每帧走 renderDynamic（墨迹层增量），最后抬笔走 renderStatic（冻结 + 整层重绘）。
 */
function writing(frames = 40, perFrame = 6, saveAtFrame = -1) {
  settle()
  const b = scene.getBounds()!
  const startX = b.maxX + 80
  const startY = b.minY + 60
  const path: Point[] = []
  for (let k = 0; k < frames * perFrame; k++) {
    const t = k / (frames * perFrame - 1)
    path.push([startX + t * 160, startY + Math.sin(t * Math.PI * 2.4) * 40])
  }
  const el = normalizeElement({
    id: 'bench-live-stroke',
    type: 'freedraw',
    x: startX,
    y: startY,
    width: 0,
    height: 0,
    strokeColor: '#1e1e1e',
    strokeWidth: 2,
    seed: 987654321,
    versionNonce: 123456789,
    points: [[0, 0]],
    pressures: [1],
    simulatePressure: false,
  })
  scene.add(el)
  const animated = new Set([el.id])
  renderer.beginInk(el.id)
  const frameMs: number[] = []
  const frameSubmit: number[] = []
  let saveSpike: Record<string, number> | null = null
  let cursor = 1
  for (let f = 0; f < frames; f++) {
    for (let j = 0; j < perFrame; j++, cursor++) {
      const p = path[Math.min(cursor, path.length - 1)]
      appendFreedrawPoint(el, p, 0.6 + 0.5 * Math.abs(Math.sin(cursor * 0.7)))
    }
    el.versionNonce = (el.versionNonce + 1) % 2147483647
    scene.touch()
    if (f === saveAtFrame) {
      const t0 = performance.now()
      // 与真实自动保存同一条路径：主线程只压 TypedArray，序列化/写库在 Worker
      void benchPersistence.save(scene, appState, false)
      const saveCallMs = performance.now() - t0
      dynamicNow(animated)
      saveSpike = { cloneMs: saveCallMs, frameMs: performance.now() - t0, saveCallMs }
    } else {
      const r = dynamicNow(animated)
      frameMs.push(r.total)
      frameSubmit.push(r.submit)
    }
  }
  // 抬笔：清墨迹层 → 冻进静止层（新笔画位图冷建）→ 整层重绘（瓦片按预算补画）
  const tA = performance.now()
  renderer.endInk()
  el.versionNonce = (el.versionNonce + 1) % 2147483647
  scene.touch()
  renderer.renderStatic(scene, viewport, config, new Set(), null)
  const penUpFirst = performance.now() - tA
  let guard = 0
  while (renderer.pendingTiles && guard++ < 64) {
    renderer.renderStatic(scene, viewport, config, new Set(), null)
  }
  flush(renderer.staticCanvas)
  const penUp = performance.now() - tA
  // 紧接着的无变化整层重绘：抬笔里「全量重绘」那部分
  const redraw = staticNow()
  scene.remove([el.id])
  renderer.clearCache()
  staticNow()
  return {
    frames: agg(frameMs),
    frameSubmit: agg(frameSubmit),
    frameMs: frameMs.map((v) => +v.toFixed(3)),
    penUp: +penUp.toFixed(3),
    penUpFirst: +penUpFirst.toFixed(3),
    penUpSubmit: +penUpFirst.toFixed(3),
    penUpRedrawSubmit: +redraw.submit.toFixed(3),
    penUpRedrawWarm: +redraw.total.toFixed(3),
    penUpFreeze: +(penUpFirst - redraw.submit).toFixed(3),
    saveSpike,
    strokePoints: path.length,
  }
}

/** 单条自由笔的轮廓重算 + 栅格化（冷缓存），按笔具分档 */
function outlinePerStroke() {
  const groups: Record<string, number[]> = { pen: [], brush: [], marker: [] }
  for (const el of scene.elements) {
    if (el.type !== 'freedraw') continue
    const kind = el.strokeKind ?? 'pen'
    if (groups[kind].length >= 12) continue
    const scale = Math.max(0.2, viewport.zoom)
    const pad = 12 + el.strokeWidth / 2
    const w = Math.ceil((el.width + pad * 2) * scale)
    const h = Math.ceil((el.height + pad * 2) * scale)
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, w)
    canvas.height = Math.max(1, h)
    const ctx = canvas.getContext('2d')!
    const t0 = performance.now()
    ctx.setTransform(scale, 0, 0, scale, pad * scale, pad * scale)
    drawElementShape({ canvas, ctx, theme: 'light', scale, getImage: () => null }, el)
    flush(canvas)
    groups[kind].push(performance.now() - t0)
  }
  return { pen: agg(groups.pen), brush: agg(groups.brush), marker: agg(groups.marker) }
}

/** 悬停命中：走场景空间索引（改后的实现；改前版本没有这个方法，返回 0） */
function hitScene(reps = 80) {
  const els = scene.elements
  const threshold = 10 / viewport.zoom
  const xs: number[] = []
  for (let k = 0; k < reps; k++) {
    const el = els[(k * 977 + 3) % els.length]
    const x = el.x + el.width / 2 + 3
    const y = el.y + el.height / 2 + 2
    const t0 = performance.now()
    try {
      ;(scene as unknown as { hitTest?: (x: number, y: number, o: object) => unknown }).hitTest?.(
        x,
        y,
        { threshold },
      )
    } catch {
      /* 改前版本没有索引命中 */
    }
    xs.push(performance.now() - t0)
  }
  return agg(xs)
}

/** 橡皮：不早退出，候选内全部要判一遍 */
function hitSceneAll(reps = 20) {
  const els = scene.elements
  const threshold = 10 / viewport.zoom
  const xs: number[] = []
  for (let k = 0; k < reps; k++) {
    const el = els[(k * 613 + 5) % els.length]
    const x = el.x + el.width / 2 + 3
    const y = el.y + el.height / 2 + 2
    const t0 = performance.now()
    try {
      ;(scene as unknown as { hitTestAll?: (x: number, y: number, t: number) => unknown }).hitTestAll?.(
        x,
        y,
        threshold,
      )
    } catch {
      /* 改前版本没有索引命中 */
    }
    xs.push(performance.now() - t0)
  }
  return agg(xs)
}

/** 无变化重绘的逐帧明细（看是不是还有瓦片在反复补画） */
function warmProbe(reps = 6) {
  const out: Record<string, number | boolean>[] = []
  for (let k = 0; k < reps; k++) {
    const t0 = performance.now()
    renderer.renderStatic(scene, viewport, config, new Set(), null)
    out.push({
      ms: +(performance.now() - t0).toFixed(2),
      drawn: renderer.lastStaticStats.drawn,
      visible: renderer.lastStaticStats.visible,
      pending: renderer.pendingTiles,
      tiles: (renderer as unknown as { tileTotal: number }).tileTotal,
    })
  }
  return out
}

function diag() {
  return {
    pending: renderer.pendingTiles,
    stats: { ...renderer.lastStaticStats },
    tiles: (renderer as unknown as { tileTotal: number }).tileTotal,
    staticCount: renderer.staticRenderCount,
  }
}

/** 悬停命中：全量线性遍历（改前的实现，留作对照） */
function hitAny(reps = 80) {
  const els = scene.elements
  const threshold = 10 / viewport.zoom
  const xs: number[] = []
  for (let k = 0; k < reps; k++) {
    const el = els[(k * 977 + 3) % els.length]
    const x = el.x + el.width / 2 + 3
    const y = el.y + el.height / 2 + 2
    const t0 = performance.now()
    getElementAtPosition(els, x, y, { threshold })
    xs.push(performance.now() - t0)
  }
  return agg(xs)
}

/** 橡皮：不早退出，全部元素都要判一遍 */
function hitAll(reps = 20) {
  const els = scene.elements
  const threshold = 10 / viewport.zoom
  const xs: number[] = []
  for (let k = 0; k < reps; k++) {
    const el = els[(k * 613 + 5) % els.length]
    const x = el.x + el.width / 2 + 3
    const y = el.y + el.height / 2 + 2
    const t0 = performance.now()
    getElementsAtPosition(els, x, y, threshold)
    xs.push(performance.now() - t0)
  }
  return agg(xs)
}

/** 单条自由笔的命中成本（压感全量 map + RDP 抽稀都在这条路径上） */
function hitSingleStroke(reps = 80) {
  const el = scene.elements.find((e) => e.type === 'freedraw' && (e.points.length ?? 0) >= 60)!
  const threshold = 10 / viewport.zoom
  const xs: number[] = []
  for (let k = 0; k < reps; k++) {
    const x = el.x + el.width * (0.3 + 0.4 * (k / reps))
    const y = el.y + el.height / 2 + 6
    const t0 = performance.now()
    getElementAtPosition([el], x, y, { threshold })
    xs.push(performance.now() - t0)
  }
  return agg(xs)
}

async function serialize() {
  const t0 = performance.now()
  const doc: SceneDocument = sceneToDocument(scene, appState)
  const t1 = performance.now()
  const json = JSON.stringify(doc)
  const t2 = performance.now()
  await saveCurrent(doc)
  const t3 = performance.now()
  await maybeSaveSnapshot(doc, true)
  const t4 = performance.now()
  return {
    cloneMs: +(t1 - t0).toFixed(2),
    jsonMs: +(t2 - t1).toFixed(2),
    mb: +(json.length / 1048576).toFixed(2),
    idbMs: +(t3 - t2).toFixed(2),
    snapshotMs: +(t4 - t3).toFixed(2),
  }
}

/** 空间索引重建（增删元素 / 任何 touch 之后的第一次查询） */
function indexRebuild(reps = 5) {
  const xs: number[] = []
  const rect = { minX: 0, minY: 0, maxX: 800, maxY: 600 }
  for (let k = 0; k < reps; k++) {
    scene.index.invalidate()
    const t0 = performance.now()
    scene.getElementsInBounds(rect)
    xs.push(performance.now() - t0)
  }
  return agg(xs)
}

const benchPersistence = new Persistence()

/** 保存：主线程阻塞部分 + Worker 端到端 */
async function persist() {
  // 预热（建 Worker、建 store），不计入
  await benchPersistence.save(scene, appState, false)
  const t0 = performance.now()
  const running = benchPersistence.save(scene, appState, true)
  const mainThreadMs = performance.now() - t0
  const result = await running
  const totalMs = performance.now() - t0
  return {
    mainThreadMs: +mainThreadMs.toFixed(2),
    totalMs: +totalMs.toFixed(2),
    workerInnerMs: +result.ms.toFixed(2),
  }
}

/* ---------------------------------- 入口 ---------------------------------- */

stage = document.getElementById('stage') as HTMLElement

const BENCH = {
  load,
  info,
  memory,
  flushCost,
  staticWarm,
  staticEdit,
  staticPan,
  staticCold,
  writing,
  outlinePerStroke,
  hitAny,
  hitAll,
  hitSingleStroke,
  hitScene,
  hitSceneAll,
  diag,
  warmProbe,
  serialize,
  persist,
  indexRebuild,
  /** 一次性跑完整套（不含内存，内存需要宿主先 GC） */
  async all() {
    const out: Record<string, unknown> = { info: meta, flush: flushCost() }
    out.staticWarm = staticWarm()
    out.staticEdit = staticEdit()
    out.staticPan = staticPan()
    out.outline = outlinePerStroke()
    out.hitAny = hitAny()
    out.hitAll = hitAll()
    out.hitSingleStroke = hitSingleStroke()
    out.indexRebuild = indexRebuild()
    out.writing = writing(40, 6)
    out.writingSave = writing(40, 6, 20)
    out.staticCold = staticCold()
    out.serialize = await serialize()
    out.persist = await persist()
    return out
  },
}

;(window as unknown as Record<string, unknown>).BENCH = BENCH
;(window as unknown as Record<string, unknown>).BENCH_READY = true
