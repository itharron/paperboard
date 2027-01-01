import { ACCENT_COLORS, clamp, elementCenter, getElementBounds, sceneToScreen, themeColor } from './math'
import { getHandleScreenPositions, HANDLE_SIZE } from './handles'
import type { SelectionFrame } from './handles'
import { drawElementShape, paintFreedraw } from './shape'
import type { BackgroundPattern, BinaryFileData, Bounds, PbElement, Point, Theme, Viewport } from './types'
import type { Scene } from './scene'

const PAD = 12
const CACHE_SCALES = [0.2, 0.3, 0.4, 0.5, 0.7, 1, 1.4, 2, 2.8, 4, 5.6, 8]
const MAX_CACHE_ENTRIES = 2400
const MAX_CANVAS_DIM = 4096
/**
 * 书写中每帧重描的尾部窗口点数。
 * 窗口与已落下的墨迹重叠，接缝被后画的段盖住；成本只跟这个固定窗口有关，
 * 与笔画总长无关（整条轮廓只在抬笔时算一次）。
 */
const INK_TAIL_POINTS = 24

/** 静止层瓦片：目标设备像素边长约 256，按缩放换算成场景单位 */
const TILE_TARGET_PX = 384
const TILE_PAD = 2
/** 单次 renderStatic 里补画缺失瓦片的时间预算（脏瓦片不受预算限制） */
const TILE_BUDGET_MS = 5
const MAX_TILES = 160
/** 瓦片栅格化倍率档位：相邻档位 ≤1.25 倍，跨档时用旧档位放大顶着，肉眼无接缝 */
const TILE_SCALES = [
  0.1, 0.125, 0.16, 0.2, 0.25, 0.32, 0.4, 0.5, 0.63, 0.8, 1, 1.25, 1.6, 2, 2.5, 3.2, 4, 5, 6.3, 8, 10,
  12.6, 16, 20, 25,
]

export interface RenderConfig {
  theme: Theme
  /** 背景图案 */
  pattern: BackgroundPattern
  /** 背景图案密度（场景单位） */
  density: number
  background: string
  /** 减少动效：吸附高亮不闪、激光不淡出 */
  reduceMotion?: boolean
}

export interface SnapLine {
  orientation: 'v' | 'h'
  position: number
  from: number
  to: number
}

export interface LaserTrail {
  points: Point[]
  color: string
  alpha: number
}

export interface Overlay {
  selectionFrame: SelectionFrame | null
  showHandles: boolean
  marquee: Bounds | null
  /** 套索选择中的自由多边形（场景坐标） */
  lasso: Point[] | null
  /** 双击进入框内时高亮的框 */
  activeFrame: Bounds | null
  snapLines: SnapLine[]
  /** 吸附命中时被对齐元素的浅色高亮（约 120ms 淡出） */
  snapHighlight: { rects: Bounds[]; alpha: number } | null
  laser: LaserTrail[]
  eraserPoint: { x: number; y: number; radius: number } | null
  editingTextId: string | null
  hoverBounds: Bounds | null
}

export function emptyOverlay(): Overlay {
  return {
    selectionFrame: null,
    showHandles: false,
    marquee: null,
    lasso: null,
    activeFrame: null,
    snapLines: [],
    snapHighlight: null,
    laser: [],
    eraserPoint: null,
    editingTextId: null,
    hoverBounds: null,
  }
}

interface CacheItem {
  canvas: HTMLCanvasElement
  scale: number
}

interface CacheEntry {
  key: string
  items: CacheItem[]
}

/** 元素位图允许的复用倍率误差（1.6 倍以内直接缩放贴图，不重算轮廓） */
const REUSE_RATIO = Math.log(1.6)

/** 一块静止层瓦片（场景坐标固定、按档位栅格化） */
interface Tile {
  canvas: HTMLCanvasElement
  scale: number
  dirty: boolean
}

function pickCacheScale(needed: number) {
  for (const s of CACHE_SCALES) {
    if (s >= needed) return s
  }
  return CACHE_SCALES[CACHE_SCALES.length - 1]
}

function pickTileScale(needed: number) {
  for (const s of TILE_SCALES) {
    if (s >= needed) return s
  }
  return TILE_SCALES[TILE_SCALES.length - 1]
}

/** 瓦片边长（场景单位）：随缩放档位按 2 的幂切，保证同一档位内瓦片坐标稳定 */
function tileSceneSize(scale: number) {
  const power = Math.pow(2, Math.floor(Math.log2(Math.max(0.0625, scale))))
  return clamp(Math.round(TILE_TARGET_PX / power), 128, 1536)
}

/**
 * 三层缓冲渲染：
 * - 静止层：场景/视口变化时重绘；内部按「场景瓦片 + 缩放档位」离屏缓存。
 *   平移只重新贴图（不重画元素），单元素变更只重画它落到的 1–4 块瓦片，
 *   缩放跨档时先用旧档位放大顶着，再用每帧预算逐块补画精确档位。
 * - 墨迹层：书写中的自由笔只把「新增的那一小段」描到这一层（成本与笔画总长无关）
 * - 动态层：每帧只清空自己，画拖拽中的元素与选择框等覆盖物
 */
export class Renderer {
  container: HTMLElement
  staticCanvas: HTMLCanvasElement
  inkCanvas: HTMLCanvasElement
  dynamicCanvas: HTMLCanvasElement
  private sctx: CanvasRenderingContext2D
  private ictx: CanvasRenderingContext2D
  private dctx: CanvasRenderingContext2D
  dpr = 1
  width = 1
  height = 1

  /** 正在书写（走墨迹层）的自由笔元素 id；此时静止层/动态层都不画它，也不碰离屏缓存 */
  inkId: string | null = null
  /** 笔尖预测点（场景坐标），只在书写期间生效 */
  inkTip: Point | null = null
  private inkDrawnTo = 0
  /** 上次描绘时的元素原点（往左上追加点会整体平移元素，需整条重描） */
  private inkOrigin: [number, number] = [0, 0]
  private inkViewport = ''

  private cache = new Map<string, CacheEntry>()
  private images = new Map<string, HTMLImageElement>()
  private files: Record<string, BinaryFileData> = {}

  /* ----------------------------- 静止层瓦片缓存 ----------------------------- */
  /** coordKey(`tx,ty`) → 档位 → 瓦片 */
  private tiles = new Map<string, Map<string, Tile>>()
  private tileTotal = 0
  private lastViewportKey = ''
  private lastTileScene = 0
  /** 内容变了但还没补画的瓦片数（>0 时上层需要继续排帧） */
  pendingTiles = false
  private needFullClear = true
  /** 上一次静止层看到的元素状态（用于把「哪些元素变了」映射成「哪几块瓦片脏了」） */
  private seenVersion = new Map<string, number>()
  private seenBounds = new Map<string, Bounds>()
  private seenAnimated = new Set<string>()
  private seenHidden: string | null = null
  private seenSceneVersion = -1

  onImageLoaded: ((fileId: string) => void) | null = null

  /** 统计信息，便于性能自检 */
  lastStaticStats = { visible: 0, drawn: 0, ms: 0 }
  /** 静止层被整层重绘的次数（自检用：拖拽期间不应增长） */
  staticRenderCount = 0

  constructor(container: HTMLElement) {
    this.container = container
    this.staticCanvas = document.createElement('canvas')
    this.inkCanvas = document.createElement('canvas')
    this.dynamicCanvas = document.createElement('canvas')
    for (const c of [this.staticCanvas, this.inkCanvas, this.dynamicCanvas]) {
      c.style.position = 'absolute'
      c.style.inset = '0'
      c.style.display = 'block'
      c.style.touchAction = 'none'
    }
    container.appendChild(this.staticCanvas)
    container.appendChild(this.inkCanvas)
    container.appendChild(this.dynamicCanvas)
    this.sctx = this.staticCanvas.getContext('2d')!
    this.ictx = this.inkCanvas.getContext('2d')!
    this.dctx = this.dynamicCanvas.getContext('2d')!
    this.resize()
  }

  setFiles(files: Record<string, BinaryFileData>) {
    if (this.files !== files) {
      this.files = files
      this.images.clear()
    }
  }

  resize() {
    const rect = this.container.getBoundingClientRect()
    this.width = Math.max(1, rect.width)
    this.height = Math.max(1, rect.height)
    this.dpr = clamp(window.devicePixelRatio || 1, 1, 3)
    const w = Math.round(this.width * this.dpr)
    const h = Math.round(this.height * this.dpr)
    for (const c of [this.staticCanvas, this.inkCanvas, this.dynamicCanvas]) {
      if (c.width !== w || c.height !== h) {
        c.width = w
        c.height = h
      }
      c.style.width = `${this.width}px`
      c.style.height = `${this.height}px`
    }
    this.cache.clear()
    this.dropTiles()
    this.needFullClear = true
    // 画布尺寸变了要整条重描墨迹（正常书写期间不会发生）
    this.inkViewport = ''
  }

  /** 主题/图案/图片等全局性变化：元素位图与静止层瓦片全部作废 */
  clearCache() {
    this.cache.clear()
    this.dropTiles()
    this.needFullClear = true
  }

  private dropTiles() {
    this.tiles.clear()
    this.tileTotal = 0
    this.seenVersion.clear()
    this.seenBounds.clear()
    this.seenAnimated.clear()
    this.seenSceneVersion = -1
    this.lastViewportKey = ''
    this.pendingTiles = false
  }

  getImage = (fileId: string): HTMLImageElement | null => {
    let img = this.images.get(fileId)
    if (img) return img
    const file = this.files[fileId]
    if (!file || !file.dataURL) return null
    img = new Image()
    img.decoding = 'async'
    img.onload = () => {
      this.onImageLoaded?.(fileId)
    }
    img.src = file.dataURL
    this.images.set(fileId, img)
    return img
  }

  private viewSceneBounds(viewport: Viewport): Bounds {
    const minX = -viewport.scrollX - 64
    const minY = -viewport.scrollY - 64
    const maxX = -viewport.scrollX + this.width / viewport.zoom + 64
    const maxY = -viewport.scrollY + this.height / viewport.zoom + 64
    return { minX, minY, maxX, maxY }
  }

  private applySceneTransform(ctx: CanvasRenderingContext2D, viewport: Viewport) {
    const z = viewport.zoom * this.dpr
    ctx.setTransform(z, 0, 0, z, viewport.scrollX * z, viewport.scrollY * z)
  }

  /* -------------------------------- 墨迹层 -------------------------------- */

  /** 开始一条书写中的自由笔：清空墨迹层，后续每帧只往上面描新增段 */
  beginInk(id: string) {
    this.inkId = id
    this.inkTip = null
    this.inkDrawnTo = 0
    this.inkOrigin = [0, 0]
    this.inkViewport = ''
    this.clearInkCanvas()
  }

  /** 抬笔：清空墨迹层（最终笔迹由静止层一次性定型） */
  endInk() {
    this.inkId = null
    this.inkTip = null
    this.inkDrawnTo = 0
    this.inkOrigin = [0, 0]
    this.inkViewport = ''
    this.clearInkCanvas()
    this.inkCanvas.style.opacity = '1'
  }

  private clearInkCanvas() {
    this.ictx.setTransform(1, 0, 0, 1, 0, 0)
    this.ictx.clearRect(0, 0, this.inkCanvas.width, this.inkCanvas.height)
  }

  /**
   * 书写中的增量描绘：重描区间 = [上次已绘制索引 - INK_TAIL_POINTS, 当前点数)。
   *
   * 下界必须取「上次已经画到的索引」而不是「当前点数 - 固定窗口」：高速运笔时
   * 单帧可能新增几十个采样点，固定窗口会把窗口之前那段新点整段漏掉——既不在
   * 静止层（书写中的元素被排除）也没被墨迹层重描，于是出现空洞，抬笔后又补齐。
   * 现在每帧都和上次画到的地方重叠 INK_TAIL_POINTS 个点，接缝被后画的段盖住，
   * 且已画出的部分绝不回退；成本仍是「重叠段 + 本帧新增」。
   *
   * - 不透明上色 + 图层整体透明，重叠处不会叠深
   * - 元素原点变化（往左上追加点会整体平移）时整条重描，避免已画墨迹错位
   */
  private renderInk(scene: Scene, viewport: Viewport, config: RenderConfig) {
    const id = this.inkId
    if (!id) return
    const el = scene.get(id)
    if (!el || el.type !== 'freedraw') return
    const ctx = this.ictx
    const key = `${viewport.scrollX}|${viewport.scrollY}|${viewport.zoom}|${this.dpr}`
    if (key !== this.inkViewport) {
      this.inkViewport = key
      this.inkDrawnTo = 0
      this.clearInkCanvas()
    }
    // 追加点使元素左上角平移过：墨迹层里已有像素还在旧位置，整条重描一次
    if (el.x !== this.inkOrigin[0] || el.y !== this.inkOrigin[1]) {
      this.inkOrigin = [el.x, el.y]
      this.inkDrawnTo = 0
      this.clearInkCanvas()
    }
    const total = el.points.length
    // 没有新采样点、视口也没变：这一帧不用重描（停笔时不会反复刷同一段）
    if (total === this.inkDrawnTo && !this.inkTip) return
    const from = Math.max(0, this.inkDrawnTo - INK_TAIL_POINTS)
    this.inkDrawnTo = total
    ctx.save()
    this.applySceneTransform(ctx, viewport)
    const frame = el.frameId ? scene.get(el.frameId) : undefined
    if (frame) {
      ctx.beginPath()
      ctx.rect(frame.x, frame.y, frame.width, frame.height)
      ctx.clip()
    }
    // 元素点是局部坐标（原点 = 元素左上角），要跟着元素一起平移
    ctx.translate(el.x, el.y)
    // 荧光笔：墨迹层整层一次 alpha 合成（层内不透明，自重叠不叠色）
    const layerAlpha =
      (el.strokeKind === 'marker' ? clamp(el.markerAlpha ?? 0.3, 0, 1) : 1) * clamp(el.opacity / 100, 0, 1)
    this.inkCanvas.style.opacity = String(layerAlpha)
    const color = themeColor(el.strokeColor, config.theme)
    if (total >= 2) {
      // 只算这一帧要重描区间内的笔宽（freedrawWidths 会把整条压力数组都 map 一遍 → 又变回 O(n)）
      const pressures = el.pressures
      const usePressure = !!pressures && pressures.length === total
      const pts: Point[] = []
      const ws: number[] = []
      for (let i = from; i < total; i++) {
        pts.push(el.points[i])
        ws.push((usePressure ? clamp(Number(pressures![i]) || 1, 0.05, 4) : 1) * el.strokeWidth)
      }
      // 笔尖预测：把末端按当前速度外推一点点，抵消「输入→出像」的一帧延迟
      if (this.inkTip) {
        pts.push([this.inkTip[0] - el.x, this.inkTip[1] - el.y])
        ws.push(ws[ws.length - 1])
      }
      paintFreedraw(ctx, el, pts, ws, color, { scale: viewport.zoom * this.dpr })
    }
    ctx.restore()
  }

  /* ------------------------------- 元素离屏缓存 ------------------------------ */

  /** 元素位图的外扩量：毛笔 / 荧光笔的笔宽可能远大于描边宽度，不能被 12px 的内边距裁掉 */
  private padFor(el: PbElement) {
    return el.type === 'freedraw' ? PAD + el.strokeWidth / 2 : PAD
  }

  private getCacheEntry(el: PbElement, needed: number, theme: Theme, bgKey: string): HTMLCanvasElement | null {
    const scale = this.effectiveScale(el, needed)
    // 图案与密度也进 key：换背景图案时元素位图与静止层一起重建，避免残留旧网格
    const key = `${el.versionNonce}|${el.seed}|${theme}|${el.type}|${bgKey}`
    const cached = this.cache.get(el.id)
    if (cached && cached.key === key) {
      // 几何不变：就近档位的位图直接缩放复用，缩放不再逐元素重算轮廓
      let best = cached.items[0]
      let bestScore = Math.abs(Math.log(best.scale / scale))
      for (let i = 1; i < cached.items.length; i++) {
        const score = Math.abs(Math.log(cached.items[i].scale / scale))
        if (score < bestScore) {
          bestScore = score
          best = cached.items[i]
        }
      }
      if (best && bestScore <= REUSE_RATIO) return best.canvas
    }

    if (el.type === 'image') {
      const img = el.fileId ? this.getImage(el.fileId) : null
      if (!img || !img.complete || img.naturalWidth === 0) return null
    }

    const pad = this.padFor(el)
    const w = Math.max(el.width, 1) + pad * 2
    const h = Math.max(el.height, 1) + pad * 2
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.ceil(w * scale))
    canvas.height = Math.max(1, Math.ceil(h * scale))
    const ctx = canvas.getContext('2d')!
    ctx.setTransform(scale, 0, 0, scale, pad * scale, pad * scale)
    drawElementShape({ canvas, ctx, theme, scale, getImage: this.getImage }, el)
    const entry: CacheEntry = cached && cached.key === key ? cached : { key, items: [] }
    entry.items.push({ canvas, scale })
    // 只留最近的两档：缩放来回切换不会反复重算
    if (entry.items.length > 2) {
      let far = 0
      let farScore = -1
      for (let i = 0; i < entry.items.length; i++) {
        const score = Math.abs(Math.log(entry.items[i].scale / scale))
        if (score > farScore) {
          farScore = score
          far = i
        }
      }
      entry.items.splice(far, 1)
    }
    if (this.cache.size > MAX_CACHE_ENTRIES) this.cache.clear()
    this.cache.set(el.id, entry)
    return canvas
  }

  private effectiveScale(el: PbElement, needed: number) {
    const pad = this.padFor(el)
    const w = Math.max(el.width, 1) + pad * 2
    const h = Math.max(el.height, 1) + pad * 2
    let scale = pickCacheScale(needed)
    const maxSide = Math.max(w, h)
    if (maxSide * scale > MAX_CANVAS_DIM) scale = MAX_CANVAS_DIM / maxSide
    return Math.max(scale, 0.05)
  }

  /** 在给定上下文（场景坐标系已设好）里画一个元素，优先贴离屏位图 */
  private drawElementCached(
    ctx: CanvasRenderingContext2D,
    el: PbElement,
    scale: number,
    config: RenderConfig,
  ) {
    const [cx, cy] = elementCenter(el)
    const pad = this.padFor(el)
    const halfW = el.width / 2 + pad
    const halfH = el.height / 2 + pad
    const bgKey = `${config.pattern}:${config.density}`
    const cached = this.getCacheEntry(el, scale, config.theme, bgKey)
    ctx.save()
    ctx.translate(cx, cy)
    if (el.angle) ctx.rotate(el.angle)
    if (cached) {
      ctx.drawImage(cached, -halfW, -halfH, halfW * 2, halfH * 2)
    } else {
      ctx.translate(-el.width / 2, -el.height / 2)
      drawElementShape({ canvas: ctx.canvas, ctx, theme: config.theme, scale, getImage: this.getImage }, el)
    }
    ctx.restore()
  }

  /* -------------------------------- 背景图案 -------------------------------- */

  /**
   * 六种背景图案，在场景坐标下绘制（网格线固定在 density 的整数倍上，
   * 与改前的屏幕空间画法等价：换算下来同样落在场景网格上））。
   * 密度 = 格线间距（场景单位），因此瓦片缓存可以按场景切块复用。
   */
  private drawPatternInRect(
    ctx: CanvasRenderingContext2D,
    viewport: Viewport,
    config: RenderConfig,
    scale: number,
    rect: Bounds,
  ) {
    const pattern = config.pattern
    if (!pattern || pattern === 'none') return
    const density = clamp(config.density || 20, 4, 200)
    const step = density * viewport.zoom
    if (step < 3) return
    const color = themeColor('#ced4da', config.theme)
    const strong = themeColor('#adb5bd', config.theme)
    /** 1 设备像素对应的场景长度 */
    const px = 1 / scale
    /** 贴到设备像素中心，避免 1px 线发虚 */
    const snap = (v: number) => (Math.round(v * scale) + 0.5) / scale
    const x0 = Math.ceil(rect.minX / density)
    const x1 = Math.floor(rect.maxX / density)
    const y0 = Math.ceil(rect.minY / density)
    const y1 = Math.floor(rect.maxY / density)

    ctx.save()
    if (pattern === 'dots') {
      const size = (viewport.zoom < 0.6 ? 1.6 : 1) * px
      ctx.fillStyle = color
      for (let i = x0; i <= x1; i++) {
        const x = i * density - size / 2
        for (let j = y0; j <= y1; j++) {
          ctx.fillRect(x, j * density - size / 2, size, size)
        }
      }
      ctx.restore()
      return
    }

    if (pattern === 'grid-fine' || pattern === 'grid-bold') {
      const thinAlpha = pattern === 'grid-fine' ? 0.5 : 0.32
      const boldEvery = pattern === 'grid-bold' ? 5 : 0
      ctx.lineWidth = px
      ctx.globalAlpha = thinAlpha
      ctx.strokeStyle = color
      ctx.beginPath()
      for (let i = x0; i <= x1; i++) {
        const x = snap(i * density)
        ctx.moveTo(x, rect.minY)
        ctx.lineTo(x, rect.maxY)
      }
      for (let j = y0; j <= y1; j++) {
        const y = snap(j * density)
        ctx.moveTo(rect.minX, y)
        ctx.lineTo(rect.maxX, y)
      }
      ctx.stroke()
      if (boldEvery) {
        ctx.globalAlpha = 0.62
        ctx.strokeStyle = strong
        ctx.lineWidth = 1.6 * px
        ctx.beginPath()
        for (let i = x0; i <= x1; i++) {
          if (i % boldEvery !== 0) continue
          const x = snap(i * density)
          ctx.moveTo(x, rect.minY)
          ctx.lineTo(x, rect.maxY)
        }
        for (let j = y0; j <= y1; j++) {
          if (j % boldEvery !== 0) continue
          const y = snap(j * density)
          ctx.moveTo(rect.minX, y)
          ctx.lineTo(rect.maxX, y)
        }
        ctx.stroke()
      }
      ctx.restore()
      return
    }

    if (pattern === 'ruled') {
      ctx.lineWidth = px
      ctx.strokeStyle = color
      ctx.globalAlpha = 0.5
      ctx.beginPath()
      for (let j = y0; j <= y1; j++) {
        const y = snap(j * density)
        ctx.moveTo(rect.minX, y)
        ctx.lineTo(rect.maxX, y)
      }
      ctx.stroke()
      ctx.globalAlpha = 0.7
      ctx.strokeStyle = strong
      ctx.lineWidth = 1.4 * px
      ctx.beginPath()
      for (let j = y0; j <= y1; j++) {
        if (j % 5 !== 0) continue
        const y = snap(j * density)
        ctx.moveTo(rect.minX, y)
        ctx.lineTo(rect.maxX, y)
      }
      ctx.stroke()
      ctx.restore()
      return
    }

    // 等距网格：竖线 + 两条 ±30° 斜线（同样锚在场景网格上）
    const sqrt3 = Math.sqrt(3)
    const span = rect.maxX - rect.minX
    ctx.save()
    ctx.beginPath()
    ctx.rect(rect.minX, rect.minY, span, rect.maxY - rect.minY)
    ctx.clip()
    ctx.strokeStyle = color
    ctx.lineWidth = px
    ctx.globalAlpha = 0.42
    ctx.beginPath()
    for (let i = x0; i <= x1; i++) {
      const x = snap(i * density)
      ctx.moveTo(x, rect.minY)
      ctx.lineTo(x, rect.maxY)
    }
    const k0 = Math.floor((rect.minY - rect.maxX / sqrt3) / density) - 1
    const k1 = Math.ceil((rect.maxY - rect.minX / sqrt3) / density) + 1
    for (let k = k0; k <= k1; k++) {
      const c = k * density
      ctx.moveTo(rect.minX, c + rect.minX / sqrt3)
      ctx.lineTo(rect.maxX, c + rect.maxX / sqrt3)
    }
    const m0 = Math.floor((rect.minY + rect.minX / sqrt3) / density) - 1
    const m1 = Math.ceil((rect.maxY + rect.maxX / sqrt3) / density) + 1
    for (let k = m0; k <= m1; k++) {
      const c = k * density
      ctx.moveTo(rect.minX, c - rect.minX / sqrt3)
      ctx.lineTo(rect.maxX, c - rect.maxX / sqrt3)
    }
    ctx.stroke()
    ctx.restore()
    ctx.restore()
  }

  /* -------------------------------- 静止层瓦片 ------------------------------ */

  private tileScale(viewport: Viewport) {
    return pickTileScale(viewport.zoom * this.dpr)
  }

  private getTile(tx: number, ty: number, scaleKey: string, sceneSize: number) {
    return this.tiles.get(`${tx},${ty}@${sceneSize}`)?.get(scaleKey)
  }

  private setTile(tx: number, ty: number, scaleKey: string, sceneSize: number, tile: Tile) {
    const key = `${tx},${ty}@${sceneSize}`
    let perScale = this.tiles.get(key)
    if (!perScale) {
      perScale = new Map()
      this.tiles.set(key, perScale)
    }
    if (!perScale.has(scaleKey)) this.tileTotal++
    perScale.set(scaleKey, tile)
  }

  /** 同一块瓦片其它档位的旧图（缩放跨界时先贴它顶着，避免出现空洞） */
  private fallbackTile(tx: number, ty: number, scaleKey: string, sceneSize: number) {
    const perScale = this.tiles.get(`${tx},${ty}@${sceneSize}`)
    if (!perScale) return null
    let best: Tile | null = null
    let bestScore = Infinity
    const want = Number(scaleKey)
    for (const [k, tile] of perScale) {
      if (k === scaleKey) continue
      const score = Math.abs(Math.log(Number(k) / want))
      if (score < bestScore) {
        bestScore = score
        best = tile
      }
    }
    return best
  }

  private pruneTiles(keep: Set<string>, scaleKey: string) {
    if (this.tileTotal <= MAX_TILES) return
    for (const [key, perScale] of this.tiles) {
      if (keep.has(key)) continue
      this.tileTotal -= perScale.size
      this.tiles.delete(key)
      if (this.tileTotal <= MAX_TILES) return
    }
    // 视口内的旧档位也超了：只留当前档位
    for (const [key, perScale] of this.tiles) {
      for (const k of [...perScale.keys()]) {
        if (k === scaleKey) continue
        perScale.delete(k)
        this.tileTotal--
      }
      if (!perScale.size) this.tiles.delete(key)
      if (this.tileTotal <= MAX_TILES) return
    }
  }

  /** 把一块瓦片贴到静止层（恒等变换下按设备像素贴，避免二次缩放发虚） */
  private blitTile(
    ctx: CanvasRenderingContext2D,
    tx: number,
    ty: number,
    tile: Tile,
    sceneSize: number,
    viewport: Viewport,
  ) {
    const padCss = (TILE_PAD / tile.scale) * viewport.zoom
    const [sx, sy] = sceneToScreen(
      tx * sceneSize,
      ty * sceneSize,
      viewport.scrollX,
      viewport.scrollY,
      viewport.zoom,
    )
    const sizeCss = sceneSize * viewport.zoom + padCss * 2
    ctx.drawImage(
      tile.canvas,
      Math.round((sx - padCss) * this.dpr),
      Math.round((sy - padCss) * this.dpr),
      Math.round(sizeCss * this.dpr),
      Math.round(sizeCss * this.dpr),
    )
  }

  /** 重画一块瓦片（背景 + 图案 + 落在里面的元素），返回画了几个元素 */
  private renderTile(
    tile: Tile,
    tx: number,
    ty: number,
    sceneSize: number,
    scene: Scene,
    viewport: Viewport,
    config: RenderConfig,
    animatedIds: Set<string>,
    hiddenId: string | null,
  ) {
    const scale = tile.scale
    const size = Math.ceil(sceneSize * scale) + TILE_PAD * 2
    if (tile.canvas.width !== size || tile.canvas.height !== size) {
      tile.canvas.width = size
      tile.canvas.height = size
    }
    const ctx = tile.canvas.getContext('2d')!
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.fillStyle = config.background
    ctx.fillRect(0, 0, size, size)
    const minX = tx * sceneSize
    const minY = ty * sceneSize
    const rect: Bounds = { minX, minY, maxX: minX + sceneSize, maxY: minY + sceneSize }
    ctx.setTransform(scale, 0, 0, scale, TILE_PAD - minX * scale, TILE_PAD - minY * scale)
    this.drawPatternInRect(ctx, viewport, config, scale, rect)

    const visible = scene.getElementsInBounds(rect)
    let drawn = 0
    const frames = new Map<string, PbElement>()
    for (const el of visible) {
      if (el.type === 'frame') frames.set(el.id, el)
    }
    for (const el of visible) {
      if (el.type !== 'frame') continue
      if (animatedIds.has(el.id) || el.id === hiddenId || el.id === this.inkId) continue
      this.drawElementCached(ctx, el, scale, config)
      drawn++
    }
    for (const el of visible) {
      if (el.type === 'frame') continue
      if (animatedIds.has(el.id) || el.id === hiddenId || el.id === this.inkId) continue
      const frame = el.frameId ? frames.get(el.frameId) : undefined
      if (frame) {
        ctx.save()
        ctx.beginPath()
        ctx.rect(frame.x, frame.y, frame.width, frame.height)
        ctx.clip()
        this.drawElementCached(ctx, el, scale, config)
        ctx.restore()
      } else {
        this.drawElementCached(ctx, el, scale, config)
      }
      drawn++
    }
    tile.dirty = false
    return drawn
  }

  /**
   * 把「元素变了」映射成「哪几块瓦片脏了」。
   * - 变化元素：拿旧包围盒 ∪ 新包围盒覆盖到的所有瓦片
   * - 进出动态层（拖拽中/隐藏）的元素：同上
   * - 增删元素、场景版本变了却没有元素版本号变化（无法定位）：整体作废
   */
  private collectDirty(
    scene: Scene,
    animatedIds: Set<string>,
    hiddenId: string | null,
    sceneSize: number,
    out: Set<string>,
  ) {
    const mark = (b: Bounds) => {
      const x0 = Math.floor(b.minX / sceneSize)
      const x1 = Math.floor(b.maxX / sceneSize)
      const y0 = Math.floor(b.minY / sceneSize)
      const y1 = Math.floor(b.maxY / sceneSize)
      for (let tx = x0; tx <= x1; tx++) {
        for (let ty = y0; ty <= y1; ty++) out.add(`${tx},${ty}@${sceneSize}`)
      }
    }

    const els = scene.elements
    let changed = false
    // 元素数量变化：新增的标脏，删掉的按旧包围盒标脏
    if (els.length !== this.seenVersion.size) {
      const alive = new Set<string>()
      for (const el of els) alive.add(el.id)
      for (const [id, b] of this.seenBounds) {
        if (alive.has(id)) continue
        mark(b)
        this.seenBounds.delete(id)
        this.seenVersion.delete(id)
      }
      changed = true
    }
    for (const el of els) {
      const prev = this.seenVersion.get(el.id)
      if (prev === el.versionNonce) continue
      this.seenVersion.set(el.id, el.versionNonce)
      const b = getElementBounds(el)
      const old = this.seenBounds.get(el.id)
      if (old) mark(old)
      mark(b)
      if (old) {
        old.minX = b.minX
        old.minY = b.minY
        old.maxX = b.maxX
        old.maxY = b.maxY
      } else {
        this.seenBounds.set(el.id, b)
      }
      changed = true
    }
    // 进出动态层：静态层里要补上/去掉这个元素
    if (animatedIds.size !== this.seenAnimated.size || hiddenId !== this.seenHidden) {
      const touch = (id: string) => {
        const el = scene.get(id)
        if (!el) return
        const b = this.seenBounds.get(id) ?? getElementBounds(el)
        mark(b)
      }
      for (const id of this.seenAnimated) if (!animatedIds.has(id)) touch(id)
      for (const id of animatedIds) if (!this.seenAnimated.has(id)) touch(id)
      if (hiddenId !== this.seenHidden) {
        if (hiddenId) touch(hiddenId)
        if (this.seenHidden) touch(this.seenHidden)
      }
      this.seenAnimated = new Set(animatedIds)
      this.seenHidden = hiddenId
      changed = true
    }
    // 兜底：场景版本变了但没有任何元素版本号变化（改动路径没 bump nonce）→ 整体重画
    if (!changed && scene.version !== this.seenSceneVersion) {
      this.dropTiles()
      this.needFullClear = true
    }
    this.seenSceneVersion = scene.version
  }

  /* -------------------------------- 静止层 -------------------------------- */

  renderStatic(
    scene: Scene,
    viewport: Viewport,
    config: RenderConfig,
    animatedIds: Set<string>,
    hiddenId: string | null = null,
  ) {
    const t0 = performance.now()
    this.staticRenderCount++
    this.setFiles(scene.files)
    const ctx = this.sctx
    const scale = this.tileScale(viewport)
    const scaleKey = scale.toFixed(3)
    const sceneSize = tileSceneSize(scale)
    const vkey = `${viewport.scrollX.toFixed(2)}|${viewport.scrollY.toFixed(2)}|${viewport.zoom.toFixed(5)}|${this.width}|${this.height}|${this.dpr}`
    // 瓦片边长变了（缩放跨 2 倍档）→ 坐标体系变了，旧瓦片无法当作 LOD 用
    const gridChanged = sceneSize !== this.lastTileScene
    const viewportChanged = vkey !== this.lastViewportKey || gridChanged
    this.lastViewportKey = vkey
    this.lastTileScene = sceneSize

    const dirty = new Set<string>()
    this.collectDirty(scene, animatedIds, hiddenId, sceneSize, dirty)

    const view = this.viewSceneBounds(viewport)
    const tx0 = Math.floor(view.minX / sceneSize)
    const tx1 = Math.floor(view.maxX / sceneSize)
    const ty0 = Math.floor(view.minY / sceneSize)
    const ty1 = Math.floor(view.maxY / sceneSize)

    ctx.setTransform(1, 0, 0, 1, 0, 0)
    if (viewportChanged || this.needFullClear) {
      ctx.clearRect(0, 0, this.staticCanvas.width, this.staticCanvas.height)
      ctx.fillStyle = config.background
      ctx.fillRect(0, 0, this.staticCanvas.width, this.staticCanvas.height)
      this.needFullClear = false
    }

    const visibleCoords: string[] = []
    const missing: string[] = []
    for (let tx = tx0; tx <= tx1; tx++) {
      for (let ty = ty0; ty <= ty1; ty++) {
        const coordKey = `${tx},${ty}@${sceneSize}`
        visibleCoords.push(coordKey)
        const tile = this.getTile(tx, ty, scaleKey, sceneSize)
        if (!tile || tile.dirty || dirty.has(coordKey)) {
          missing.push(`${tx},${ty}`)
        } else if (viewportChanged) {
          this.blitTile(ctx, tx, ty, tile, sceneSize, viewport)
        }
      }
    }

    const budgetEnd = performance.now() + TILE_BUDGET_MS
    let drawn = 0
    let rendered = 0
    let pending = false
    for (const coord of missing) {
      const comma = coord.indexOf(',')
      const tx = Number(coord.slice(0, comma))
      const ty = Number(coord.slice(comma + 1))
      const existing = this.getTile(tx, ty, scaleKey, sceneSize)
      const forced = !!existing && (existing.dirty || dirty.has(`${coord}@${sceneSize}`))
      if (!forced && rendered > 0 && performance.now() > budgetEnd) {
        // 预算用尽：用旧档位放大顶着，下一帧继续补
        const fallback = this.fallbackTile(tx, ty, scaleKey, sceneSize)
        if (fallback) this.blitTile(ctx, tx, ty, fallback, sceneSize, viewport)
        pending = true
        continue
      }
      let tile = existing
      if (!tile) {
        tile = { canvas: document.createElement('canvas'), scale, dirty: true }
        this.setTile(tx, ty, scaleKey, sceneSize, tile)
      }
      if (tile.scale !== scale) {
        tile.scale = scale
        tile.dirty = true
      }
      drawn += this.renderTile(tile, tx, ty, sceneSize, scene, viewport, config, animatedIds, hiddenId)
      rendered++
      this.blitTile(ctx, tx, ty, tile, sceneSize, viewport)
    }

    if (!pending) {
      // 当前档位已经铺满：其它档位的旧瓦片不再需要
      this.pruneTiles(new Set(visibleCoords), scaleKey)
      for (const [key, perScale] of this.tiles) {
        if (!perScale.has(scaleKey)) continue
        for (const k of [...perScale.keys()]) {
          if (k === scaleKey) continue
          perScale.delete(k)
          this.tileTotal--
        }
        if (!perScale.size) this.tiles.delete(key)
      }
    }
    this.pendingTiles = pending
    this.lastStaticStats = {
      visible: scene.getElementsInBounds(view).length,
      drawn,
      ms: performance.now() - t0,
    }
  }

  /* -------------------------------- 动态层 -------------------------------- */

  renderDynamic(
    scene: Scene,
    viewport: Viewport,
    config: RenderConfig,
    animatedIds: Set<string>,
    overlay: Overlay,
  ) {
    const ctx = this.dctx
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, this.dynamicCanvas.width, this.dynamicCanvas.height)

    this.renderInk(scene, viewport, config)

    const scale = viewport.zoom * this.dpr
    if (animatedIds.size) {
      this.applySceneTransform(ctx, viewport)
      const animated: PbElement[] = []
      for (const id of animatedIds) {
        const el = scene.get(id)
        if (el) animated.push(el)
      }
      // 保持 z 序
      animated.sort((a, b) => scene.elements.indexOf(a) - scene.elements.indexOf(b))
      for (const el of animated) {
        if (el.id === overlay.editingTextId || el.id === this.inkId) continue
        const frame = el.frameId ? scene.get(el.frameId) : undefined
        if (frame) {
          ctx.save()
          ctx.beginPath()
          ctx.rect(frame.x, frame.y, frame.width, frame.height)
          ctx.clip()
          this.drawElementCached(ctx, el, scale, config)
          ctx.restore()
        } else {
          this.drawElementCached(ctx, el, scale, config)
        }
      }
    }

    // 覆盖物统一用屏幕坐标
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    this.drawOverlay(ctx, viewport, config, overlay)
  }

  private toScreen(p: { x: number; y: number }, viewport: Viewport) {
    const [x, y] = sceneToScreen(p.x, p.y, viewport.scrollX, viewport.scrollY, viewport.zoom)
    return { x, y }
  }

  private drawOverlay(ctx: CanvasRenderingContext2D, viewport: Viewport, config: RenderConfig, overlay: Overlay) {
    const accent = ACCENT_COLORS[config.theme]

    // 吸附参考线
    if (overlay.snapLines.length) {
      ctx.save()
      ctx.strokeStyle = themeColor('#e64980', config.theme)
      ctx.lineWidth = 1
      ctx.setLineDash([4, 4])
      ctx.beginPath()
      for (const line of overlay.snapLines) {
        if (line.orientation === 'v') {
          const [x] = sceneToScreen(line.position, 0, viewport.scrollX, viewport.scrollY, viewport.zoom)
          const [, y1] = sceneToScreen(0, line.from, viewport.scrollX, viewport.scrollY, viewport.zoom)
          const [, y2] = sceneToScreen(0, line.to, viewport.scrollX, viewport.scrollY, viewport.zoom)
          ctx.moveTo(Math.round(x) + 0.5, y1)
          ctx.lineTo(Math.round(x) + 0.5, y2)
        } else {
          const [, y] = sceneToScreen(0, line.position, viewport.scrollX, viewport.scrollY, viewport.zoom)
          const [x1] = sceneToScreen(line.from, 0, viewport.scrollX, viewport.scrollY, viewport.zoom)
          const [x2] = sceneToScreen(line.to, 0, viewport.scrollX, viewport.scrollY, viewport.zoom)
          ctx.moveTo(x1, Math.round(y) + 0.5)
          ctx.lineTo(x2, Math.round(y) + 0.5)
        }
      }
      ctx.stroke()
      ctx.restore()
    }

    // 悬停包围盒
    if (overlay.hoverBounds) {
      const b = overlay.hoverBounds
      const p1 = this.toScreen({ x: b.minX, y: b.minY }, viewport)
      const p2 = this.toScreen({ x: b.maxX, y: b.maxY }, viewport)
      ctx.save()
      ctx.strokeStyle = accent
      ctx.globalAlpha = 0.4
      ctx.lineWidth = 1
      ctx.strokeRect(p1.x, p1.y, p2.x - p1.x, p2.y - p1.y)
      ctx.restore()
    }

    // 吸附命中：被对齐元素加一层极浅高亮（无参考线时的视觉反馈）
    if (overlay.snapHighlight && overlay.snapHighlight.alpha > 0) {
      ctx.save()
      ctx.globalAlpha = clamp(overlay.snapHighlight.alpha, 0, 1) * 0.55
      ctx.strokeStyle = accent
      ctx.lineWidth = 2
      for (const b of overlay.snapHighlight.rects) {
        const p1 = this.toScreen({ x: b.minX, y: b.minY }, viewport)
        const p2 = this.toScreen({ x: b.maxX, y: b.maxY }, viewport)
        ctx.strokeRect(p1.x - 1.5, p1.y - 1.5, p2.x - p1.x + 3, p2.y - p1.y + 3)
      }
      ctx.restore()
    }

    // 框选
    if (overlay.marquee) {
      const b = overlay.marquee
      const p1 = this.toScreen({ x: b.minX, y: b.minY }, viewport)
      const p2 = this.toScreen({ x: b.maxX, y: b.maxY }, viewport)
      ctx.save()
      ctx.fillStyle = themeColor('#a5d8ff', config.theme)
      ctx.globalAlpha = 0.18
      ctx.fillRect(p1.x, p1.y, p2.x - p1.x, p2.y - p1.y)
      ctx.globalAlpha = 1
      ctx.strokeStyle = accent
      ctx.lineWidth = 1
      ctx.strokeRect(p1.x + 0.5, p1.y + 0.5, p2.x - p1.x, p2.y - p1.y)
      ctx.restore()
    }

    // 套索选择的多边形
    if (overlay.lasso && overlay.lasso.length > 1) {
      ctx.save()
      ctx.beginPath()
      overlay.lasso.forEach((p, i) => {
        const s = this.toScreen({ x: p[0], y: p[1] }, viewport)
        if (i === 0) ctx.moveTo(s.x, s.y)
        else ctx.lineTo(s.x, s.y)
      })
      ctx.closePath()
      ctx.fillStyle = themeColor('#a5d8ff', config.theme)
      ctx.globalAlpha = 0.14
      ctx.fill()
      ctx.globalAlpha = 1
      ctx.strokeStyle = accent
      ctx.lineWidth = 1.5
      ctx.setLineDash([5, 4])
      ctx.stroke()
      ctx.setLineDash([])
      ctx.restore()
    }

    // 双击进入的框：高亮边框
    if (overlay.activeFrame) {
      const b = overlay.activeFrame
      const p1 = this.toScreen({ x: b.minX, y: b.minY }, viewport)
      const p2 = this.toScreen({ x: b.maxX, y: b.maxY }, viewport)
      ctx.save()
      ctx.strokeStyle = accent
      ctx.lineWidth = 2
      ctx.setLineDash([6, 4])
      ctx.strokeRect(p1.x - 1, p1.y - 1, p2.x - p1.x + 2, p2.y - p1.y + 2)
      ctx.setLineDash([])
      ctx.restore()
    }

    // 选择框与控制点
    const frame = overlay.selectionFrame
    if (frame) {
      const center = { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 }
      const corners = [
        { x: frame.x, y: frame.y },
        { x: frame.x + frame.width, y: frame.y },
        { x: frame.x + frame.width, y: frame.y + frame.height },
        { x: frame.x, y: frame.y + frame.height },
      ].map((p) => {
        const rad = frame.angle
        const cos = Math.cos(rad)
        const sin = Math.sin(rad)
        const dx = p.x - center.x
        const dy = p.y - center.y
        return this.toScreen({ x: center.x + dx * cos - dy * sin, y: center.y + dx * sin + dy * cos }, viewport)
      })
      ctx.save()
      ctx.strokeStyle = accent
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(corners[0].x, corners[0].y)
      for (let i = 1; i < corners.length; i++) ctx.lineTo(corners[i].x, corners[i].y)
      ctx.closePath()
      ctx.stroke()

      if (overlay.showHandles) {
        const handles = getHandleScreenPositions(frame, viewport)
        // 旋转柄连线
        ctx.beginPath()
        ctx.moveTo(handles.n.x, handles.n.y)
        ctx.lineTo(handles.rotation.x, handles.rotation.y)
        ctx.stroke()
        const half = HANDLE_SIZE / 2
        for (const key of Object.keys(handles) as (keyof typeof handles)[]) {
          const p = handles[key]
          if (key === 'rotation') {
            ctx.beginPath()
            ctx.fillStyle = config.theme === 'dark' ? '#121212' : '#ffffff'
            ctx.arc(p.x, p.y, half + 1, 0, Math.PI * 2)
            ctx.fill()
            ctx.stroke()
          } else {
            ctx.fillStyle = config.theme === 'dark' ? '#121212' : '#ffffff'
            ctx.fillRect(p.x - half, p.y - half, HANDLE_SIZE, HANDLE_SIZE)
            ctx.strokeRect(p.x - half, p.y - half, HANDLE_SIZE, HANDLE_SIZE)
          }
        }
      }
      ctx.restore()
    }

    // 橡皮光标
    if (overlay.eraserPoint) {
      const p = this.toScreen(overlay.eraserPoint, viewport)
      ctx.save()
      ctx.strokeStyle = themeColor('#868e96', config.theme)
      ctx.setLineDash([3, 3])
      ctx.beginPath()
      ctx.arc(p.x, p.y, overlay.eraserPoint.radius * viewport.zoom, 0, Math.PI * 2)
      ctx.stroke()
      ctx.restore()
    }

    // 激光笔
    for (const trail of overlay.laser) {
      if (trail.points.length < 2) continue
      ctx.save()
      ctx.globalAlpha = trail.alpha
      ctx.strokeStyle = trail.color
      ctx.lineWidth = 3
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.beginPath()
      const first = this.toScreen({ x: trail.points[0][0], y: trail.points[0][1] }, viewport)
      ctx.moveTo(first.x, first.y)
      for (let i = 1; i < trail.points.length; i++) {
        const p = this.toScreen({ x: trail.points[i][0], y: trail.points[i][1] }, viewport)
        ctx.lineTo(p.x, p.y)
      }
      ctx.stroke()
      ctx.restore()
    }
  }

  /** 屏幕坐标（CSS 像素） */
  screenToCanvasPx(x: number, y: number) {
    return { x: x * this.dpr, y: y * this.dpr }
  }
}
