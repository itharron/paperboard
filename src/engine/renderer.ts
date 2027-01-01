import { ACCENT_COLORS, elementCenter, sceneToScreen, themeColor, clamp } from './math'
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

interface CacheEntry {
  canvas: HTMLCanvasElement
  key: string
}

function pickCacheScale(needed: number) {
  for (const s of CACHE_SCALES) {
    if (s >= needed) return s
  }
  return CACHE_SCALES[CACHE_SCALES.length - 1]
}

/**
 * 三层缓冲渲染：
 * - 静止层：仅场景/视口变化时整层重绘（带元素级离屏缓存，重绘成本≈drawImage 次数）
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
    // 画布尺寸变了要整条重描墨迹（正常书写期间不会发生）
    this.inkViewport = ''
  }

  clearCache() {
    this.cache.clear()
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

  private getCacheEntry(el: PbElement, zoom: number, theme: Theme, bgKey: string): HTMLCanvasElement | null {
    const scale = this.effectiveScale(el, zoom * this.dpr)
    // 图案与密度也进 key：换背景图案时元素位图与静止层一起重建，避免残留旧网格
    const key = `${el.versionNonce}|${el.seed}|${scale.toFixed(3)}|${theme}|${el.type}|${bgKey}`
    const cached = this.cache.get(el.id)
    if (cached && cached.key === key) return cached.canvas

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
    drawElementShape(
      { canvas, ctx, theme, scale, getImage: this.getImage },
      el,
    )
    if (this.cache.size > MAX_CACHE_ENTRIES) this.cache.clear()
    this.cache.set(el.id, { canvas, key })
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

  private drawElementCached(ctx: CanvasRenderingContext2D, el: PbElement, viewport: Viewport, config: RenderConfig) {
    const [cx, cy] = elementCenter(el)
    const pad = this.padFor(el)
    const halfW = el.width / 2 + pad
    const halfH = el.height / 2 + pad
    const bgKey = `${config.pattern}:${config.density}`
    const cached = this.getCacheEntry(el, viewport.zoom, config.theme, bgKey)
    ctx.save()
    ctx.translate(cx, cy)
    if (el.angle) ctx.rotate(el.angle)
    if (cached) {
      ctx.drawImage(cached, -halfW, -halfH, halfW * 2, halfH * 2)
    } else {
      ctx.translate(-el.width / 2, -el.height / 2)
      drawElementShape(
        { canvas: ctx.canvas, ctx, theme: config.theme, scale: viewport.zoom * this.dpr, getImage: this.getImage },
        el,
      )
    }
    ctx.restore()
  }

  /* -------------------------------- 背景图案 -------------------------------- */

  /**
   * 六种背景图案。密度 = 格线间距（场景单位），随缩放变化。
   * 图案与密度会进入元素缓存的 key，切换图案必定重绘静止层。
   */
  private drawPattern(ctx: CanvasRenderingContext2D, viewport: Viewport, config: RenderConfig) {
    const pattern = config.pattern
    if (!pattern || pattern === 'none') return
    const density = clamp(config.density || 20, 4, 200)
    const step = density * viewport.zoom
    if (step < 3) return
    const color = themeColor('#ced4da', config.theme)
    const strong = themeColor('#adb5bd', config.theme)
    const originX = viewport.scrollX * viewport.zoom
    const originY = viewport.scrollY * viewport.zoom
    const firstX = ((originX % step) + step) % step
    const firstY = ((originY % step) + step) % step
    const cols = Math.ceil(this.width / step) + 1
    const rows = Math.ceil(this.height / step) + 1

    ctx.save()
    if (pattern === 'dots') {
      if (cols * rows > 60000) {
        ctx.restore()
        return
      }
      ctx.fillStyle = color
      const size = viewport.zoom < 0.6 ? 1.6 : 1
      for (let i = 0; i < cols; i++) {
        const x = firstX + i * step
        for (let j = 0; j < rows; j++) {
          ctx.fillRect(x, firstY + j * step, size, size)
        }
      }
      ctx.restore()
      return
    }

    if (pattern === 'grid-fine' || pattern === 'grid-bold') {
      const thinAlpha = pattern === 'grid-fine' ? 0.5 : 0.32
      const boldEvery = pattern === 'grid-bold' ? 5 : 0
      const startIndexX = Math.round(-originX / step)
      const startIndexY = Math.round(-originY / step)
      ctx.lineWidth = 1
      // 普通线
      ctx.globalAlpha = thinAlpha
      ctx.strokeStyle = color
      ctx.beginPath()
      for (let i = 0; i < cols; i++) {
        const x = Math.round(firstX + i * step) + 0.5
        ctx.moveTo(x, 0)
        ctx.lineTo(x, this.height)
      }
      for (let j = 0; j < rows; j++) {
        const y = Math.round(firstY + j * step) + 0.5
        ctx.moveTo(0, y)
        ctx.lineTo(this.width, y)
      }
      ctx.stroke()
      // 每 5 格加粗
      if (boldEvery) {
        ctx.globalAlpha = 0.62
        ctx.strokeStyle = strong
        ctx.lineWidth = 1.6
        ctx.beginPath()
        for (let i = 0; i < cols; i++) {
          if ((startIndexX + i) % boldEvery !== 0) continue
          const x = Math.round(firstX + i * step) + 0.5
          ctx.moveTo(x, 0)
          ctx.lineTo(x, this.height)
        }
        for (let j = 0; j < rows; j++) {
          if ((startIndexY + j) % boldEvery !== 0) continue
          const y = Math.round(firstY + j * step) + 0.5
          ctx.moveTo(0, y)
          ctx.lineTo(this.width, y)
        }
        ctx.stroke()
      }
      ctx.restore()
      return
    }

    if (pattern === 'ruled') {
      ctx.lineWidth = 1
      ctx.strokeStyle = color
      const startIndexY = Math.round(-originY / step)
      ctx.beginPath()
      for (let j = 0; j < rows; j++) {
        const y = Math.round(firstY + j * step) + 0.5
        ctx.moveTo(0, y)
        ctx.lineTo(this.width, y)
      }
      ctx.globalAlpha = 0.5
      ctx.stroke()
      // 每 5 行略重，像笔记本分组线
      ctx.globalAlpha = 0.7
      ctx.strokeStyle = strong
      ctx.lineWidth = 1.4
      ctx.beginPath()
      for (let j = 0; j < rows; j++) {
        if ((startIndexY + j) % 5 !== 0) continue
        const y = Math.round(firstY + j * step) + 0.5
        ctx.moveTo(0, y)
        ctx.lineTo(this.width, y)
      }
      ctx.stroke()
      ctx.restore()
      return
    }

    // 等距网格：竖线 + 两条 ±30° 斜线
    const sqrt3 = Math.sqrt(3)
    const diagSpan = this.width / sqrt3
    ctx.strokeStyle = color
    ctx.lineWidth = 1
    ctx.globalAlpha = 0.42
    ctx.beginPath()
    for (let i = 0; i < cols; i++) {
      const x = Math.round(firstX + i * step) + 0.5
      ctx.moveTo(x, 0)
      ctx.lineTo(x, this.height)
    }
    const offY1 = ((originY - originX / sqrt3) % step + step) % step
    for (let b = offY1 - diagSpan - step; b < this.height + step; b += step) {
      ctx.moveTo(0, b)
      ctx.lineTo(this.width, b + diagSpan)
    }
    const offY2 = ((originY + originX / sqrt3) % step + step) % step
    for (let b = offY2 - step; b < this.height + diagSpan + step; b += step) {
      ctx.moveTo(0, b)
      ctx.lineTo(this.width, b - diagSpan)
    }
    ctx.stroke()
    ctx.restore()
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
    const ctx = this.sctx
    this.setFiles(scene.files)
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, this.staticCanvas.width, this.staticCanvas.height)
    ctx.fillStyle = config.background
    ctx.fillRect(0, 0, this.staticCanvas.width, this.staticCanvas.height)

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    this.drawPattern(ctx, viewport, config)

    this.applySceneTransform(ctx, viewport)
    const viewBounds = this.viewSceneBounds(viewport)
    const visible = scene.getElementsInBounds(viewBounds)
    let drawn = 0

    // 先画 frame 外壳，再画普通元素（frame 内元素裁剪）
    const frames = new Map<string, PbElement>()
    for (const el of visible) {
      if (el.type === 'frame') frames.set(el.id, el)
    }
    for (const el of visible) {
      if (el.type !== 'frame') continue
      if (animatedIds.has(el.id) || el.id === hiddenId || el.id === this.inkId) continue
      this.drawElementCached(ctx, el, viewport, config)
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
        this.drawElementCached(ctx, el, viewport, config)
        ctx.restore()
      } else {
        this.drawElementCached(ctx, el, viewport, config)
      }
      drawn++
    }
    this.lastStaticStats = { visible: visible.length, drawn, ms: performance.now() - t0 }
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
          this.drawElementCached(ctx, el, viewport, config)
          ctx.restore()
        } else {
          this.drawElementCached(ctx, el, viewport, config)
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
