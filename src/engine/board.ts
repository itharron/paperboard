import {
  DEFAULT_STYLE,
  appendFreedrawPoint,
  appendLinearPoint,
  applyTextLayout,
  duplicateElement,
  newElement,
  newFreedrawElement,
  newFrameElement,
  newImageElement,
  newLinearElement,
  newTextElement,
  newVersionNonce,
  normalizeLinearElement,
  normalizeElement,
} from './element'
import { History, deepClone, snapshotOf } from './history'
import type { ElementSnapshot } from './history'
import { hitTestElement } from './hitTest'
import { Scene } from './scene'
import { Renderer, emptyOverlay } from './renderer'
import type { Overlay, RenderConfig, SnapLine } from './renderer'
import {
  boundsContainPoint,
  clamp,
  elementCenter,
  getElementBounds,
  mergeBounds,
  nanoid,
  sceneToScreen,
  screenToScene,
  themeColor,
  randomSeed,
} from './math'
import {
  getSelectionFrame,
  hitTestHandle,
  resizedFrame,
  sceneToFrameLocal,
  frameLocalToScene,
  snapAngle,
  type HandleType,
  type SelectionFrame,
} from './handles'
import { computeSnapping } from './snapping'
import {
  detachArrowsFrom,
  findBindingCandidate,
  tryBindArrowEndpoint,
  updateArrowFromBindings,
} from './binding'
import {
  buildShareHash,
  documentToJSON,
  parseDocument,
  parseDocumentText,
  parseShareHash,
  sceneToDocument,
} from './serialize'
import type { ParsedDocument } from './serialize'
import { exportPNGBlob, exportSVGString } from './export'
import {
  downloadBlob,
  downloadText,
  pickFile,
  readFileAsDataURL,
  readFileAsText,
  timestampForFilename,
} from './io'
import {
  getSnapshot,
  listSnapshots,
  loadCurrent,
  saveSnapshotNow,
  type SnapshotMeta,
} from './storage'
import { Persistence } from './persist'
import { TextEditor } from './textEditor'
import { createBrushState, hash01, stepBrush, type BrushState } from './brush'
import { pinnedToolAt } from './toolLayout'
import { createBuiltinLibrary, parseLibraryFile, serializeLibrary, type LibraryItem } from './library'
import { naturalTextWidth } from './text'
import {
  DEFAULT_PREFS,
  THEME_DEFAULT_BACKGROUND,
  harmonizeCanvasBackground,
  loadPreferences,
  normalizePreferences,
  savePreferences,
  systemPrefersDark,
  type Preferences,
} from './prefs'
import type {
  AppStateDoc,
  BackgroundPattern,
  Bounds,
  ElementStyle,
  PbElement,
  Point,
  Theme,
  ThemePref,
  Viewport,
} from './types'

export type Tool =
  | 'selection'
  | 'hand'
  | 'rectangle'
  | 'ellipse'
  | 'diamond'
  | 'arrow'
  | 'line'
  | 'freedraw'
  | 'brush'
  | 'marker'
  | 'text'
  | 'eraser'
  | 'laser'
  | 'lasso'
  | 'bucket'
  | 'frame'
  | 'image'

export type EraserMode = 'element' | 'stroke'

export type UIRequestType =
  | 'commandPalette'
  | 'export'
  | 'share'
  | 'openFile'
  | 'help'
  | 'library'
  | 'snapshots'
  | 'prefs'
  | 'error'
  /** 轻提示（toast），不是错误 */
  | 'notice'

export interface UIRequest {
  type: UIRequestType
  message?: string
}

export interface BoardSnapshot {
  tool: Tool
  selection: string[]
  selectedCount: number
  style: ElementStyle
  zoom: number
  theme: Theme
  pattern: BackgroundPattern
  density: number
  /** 当前生效的画布底色 */
  background: string
  /** 底色是否来自导入文件自带的 viewBackgroundColor */
  backgroundFromFile: boolean
  /** 底色是否被当前主题调和过（深色压暗 / 浅色提亮） */
  backgroundAdjusted: boolean
  canUndo: boolean
  canRedo: boolean
  undoLabel: string
  redoLabel: string
  editing: boolean
  readOnly: boolean
  elementCount: number
  snapEnabled: boolean
  eraserMode: EraserMode
  hasSelection: boolean
  onlyTextSelected: boolean
  hasTextSelected: boolean
  selectionStyle: ElementStyle | null
  lockedSelected: boolean
  stats: { visible: number; drawn: number; ms: number }
  savedAt: number | null
  prefs: Preferences
}

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] }

type Interaction =
  | { kind: 'pan'; startScreen: Point; startScroll: { scrollX: number; scrollY: number } }
  | {
      kind: 'drag'
      start: Point
      originals: PbElement[]
      startBounds: Bounds
      moved: boolean
    }
  | {
      kind: 'resize'
      handle: Exclude<HandleType, 'rotation'>
      frame: SelectionFrame
      originals: PbElement[]
    }
  | {
      kind: 'rotate'
      center: Point
      startPointerAngle: number
      originals: PbElement[]
      frame: SelectionFrame
    }
  | { kind: 'create'; element: PbElement; start: Point; style: ElementStyle }
  | { kind: 'marquee'; start: Point; current: Point; base: string[] }
  | { kind: 'erase'; last: Point; ids: Set<string>; before: ElementSnapshot[] }
  | { kind: 'laser'; trail: { points: Point[]; color: string; alpha: number } }
  | { kind: 'lasso'; points: Point[]; base: string[] }

const MIN_ZOOM = 0.1
const MAX_ZOOM = 30
/** 会话恢复时校验工具名（避免旧文件里的脏值） */
const ALL_TOOLS = new Set<string>([
  'selection',
  'hand',
  'rectangle',
  'ellipse',
  'diamond',
  'arrow',
  'line',
  'freedraw',
  'brush',
  'marker',
  'text',
  'eraser',
  'laser',
  'frame',
  'image',
  'lasso',
  'bucket',
])

/** #rgb / #rrggbb → [r, g, b]（泛洪填充用，非法值退回黑色） */
function parseHexColor(color: string): [number, number, number] {
  const hex = color.trim().replace('#', '')
  const full = hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex
  if (!/^[0-9a-f]{6}$/i.test(full)) return [30, 30, 30]
  return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)]
}
/** 命中容差（屏幕像素）：要求「描边外 2px 不命中」，所以取 1.8 */
const HIT_TOLERANCE_PX = 1.8
/** 吸附高亮的淡出时长 */
const SNAP_FLASH_MS = 120
/** 起笔/收笔渐细比例：起笔三点在采样时写入，收笔三点在抬笔时套同一条曲线 */
const PEN_TAPER = [0.45, 0.7, 0.9]
/** 笔尖预测外推时长（毫秒）：只为补偿「输入→出像」的一帧延迟，位移另有三像素上限 */
const PEN_PREDICT_MS = 8

export class Board {
  container: HTMLElement
  scene = new Scene()
  history = new History()
  renderer: Renderer

  viewport: Viewport = { scrollX: 0, scrollY: 0, zoom: 1 }
  tool: Tool = 'selection'
  previousTool: Tool = 'selection'
  /** 「同快捷键反向切换」用的上一个工具槽位 */
  swapTool: Tool = 'selection'
  selection = new Set<string>()
  style: ElementStyle = { ...DEFAULT_STYLE }
  theme: Theme = 'light'
  prefs: Preferences = DEFAULT_PREFS
  readOnly = false
  eraserMode: EraserMode = 'element'
  library: LibraryItem[] = []
  laserTrails: { points: Point[]; color: string; alpha: number }[] = []
  /** 双击进入的框（框内模式），Esc 或双击框外退出 */
  activeFrameId: string | null = null

  /** 吸附命中高亮（无参考线时的反馈） */
  private snapFlash: { ids: string[]; at: number } | null = null
  /** 本次拖拽计算出的完整参考线（显示方式由 guide 设置裁剪） */
  private rawSnapLines: SnapLine[] = []
  /** 自由笔速度/方向状态 */
  private penState: { lastT: number; lastSpeed: number; lastP: number; lastAngle: number } | null = null
  /** 毛笔包络状态（笔宽三次样条 + 速度/曲率平滑），只在书写期间存在 */
  private brushState: BrushState | null = null
  /** 本次书写是否已经吃到 pointerrawupdate 原始采样（吃到就不再重复处理合并后的 pointermove） */
  private rawSampleSeen = false

  editingTextId: string | null = null
  private editingFixedWidth = false
  private textEditBefore: ElementSnapshot | null = null
  private textEditor: TextEditor

  overlay: Overlay = emptyOverlay()
  animatedIds = new Set<string>()
  private interaction: Interaction | null = null
  private pendingLinearId: string | null = null
  private spaceDown = false
  private pointerScreen: Point = [0, 0]
  private lastPointerScene: Point = [0, 0]
  private hoverId: string | null = null

  private needsStatic = true
  private rafId = 0
  private lastFrameAt = 0
  private notifyScheduled = false
  /** 文档画布底色（.excalidraw 的 appState.viewBackgroundColor）；null 表示用偏好里的主题底色 */
  private docBackground: string | null = null
  /** 选中框是否可见：只有选择工具主动点击/框选命中的选择才显示 */
  private selectionRevealed = false
  private listeners = new Set<() => void>()
  private autosaveTimer: number | null = null
  private autosaveIdleId: number | null = null
  /** 已写入的最近一次快照时间（避免每次保存都去读 12 份快照） */
  private lastSnapshotAt: number | null = null
  private persistence = new Persistence()
  private lastSavedAt: number | null = null
  private clipboard: PbElement[] = []
  private lastManualPasteAt = 0

  onRequestUI: ((req: UIRequest) => void) | null = null

  private ix: {
    label: string
    beforeIds: string[]
    before: ElementSnapshot[]
    selectionBefore: string[]
  } | null = null

  constructor(container: HTMLElement) {
    this.container = container
    this.renderer = new Renderer(container)
    this.library = createBuiltinLibrary()
    // 偏好先上身，再建文本编辑器/事件，保证首帧就用用户的图案与默认样式
    this.prefs = loadPreferences()
    const prefTheme = this.prefs.theme
    this.theme = prefTheme === 'system' ? (systemPrefersDark() ? 'dark' : 'light') : prefTheme
    this.applyPreferences()
    this.attachSystemThemeListener()
    this.renderer.onImageLoaded = () => {
      this.renderer.clearCache()
      this.requestStaticRender()
    }
    this.textEditor = new TextEditor(container, {
      onInput: (text) => this.updateEditingText(text),
      onCommit: () => this.commitTextEditing(),
      onCancel: () => this.commitTextEditing(),
    })
    this.history.onChange = () => this.notify()
    this.attachEvents()
    this.updateCursor()
    this.requestStaticRender()
  }

  destroy() {
    this.detachEvents()
    if (this.rafId) cancelAnimationFrame(this.rafId)
    if (this.autosaveTimer) window.clearTimeout(this.autosaveTimer)
    if (this.autosaveIdleId != null) window.cancelIdleCallback?.(this.autosaveIdleId)
    this.persistence.dispose()
    this.listeners.clear()
    this.container.innerHTML = ''
  }

  /* ------------------------------- 状态订阅 ------------------------------- */

  subscribe(fn: () => void) {
    this.listeners.add(fn)
    fn()
    return () => {
      this.listeners.delete(fn)
    }
  }

  private notify() {
    if (this.notifyScheduled) return
    this.notifyScheduled = true
    // 用微任务而不是 rAF：窗口被遮挡/后台时 rAF 会被节流，UI 会停在旧状态
    queueMicrotask(() => {
      this.notifyScheduled = false
      for (const fn of this.listeners) fn()
    })
  }

  snapshot(): BoardSnapshot {
    const selected = this.getSelected()
    return {
      tool: this.tool,
      selection: [...this.selection],
      selectedCount: this.selection.size,
      style: { ...this.style },
      zoom: this.viewport.zoom,
      theme: this.theme,
      pattern: this.prefs.pattern,
      density: this.prefs.gridDensity,
      background: this.backgroundState().color,
      backgroundFromFile: this.backgroundFromFile,
      backgroundAdjusted: this.backgroundState().adjusted,
      canUndo: this.history.canUndo,
      canRedo: this.history.canRedo,
      undoLabel: this.history.undoLabel,
      redoLabel: this.history.redoLabel,
      editing: !!this.editingTextId,
      readOnly: this.readOnly,
      elementCount: this.scene.count(),
      snapEnabled: this.prefs.snap.enabled,
      eraserMode: this.eraserMode,
      hasSelection: selected.length > 0,
      onlyTextSelected: selected.length > 0 && selected.every((el) => el.type === 'text'),
      hasTextSelected: selected.some((el) => el.type === 'text'),
      selectionStyle: selected.length ? this.styleOfElement(selected[selected.length - 1]) : null,
      lockedSelected: selected.length > 0 && selected.every((el) => el.locked),
      stats: { ...this.renderer.lastStaticStats },
      savedAt: this.lastSavedAt,
      prefs: {
        ...this.prefs,
        snap: { ...this.prefs.snap },
        defaultStyle: { ...this.prefs.defaultStyle },
      },
    }
  }

  /* -------------------------------- 渲染循环 ------------------------------- */

  private config(): RenderConfig {
    return {
      theme: this.theme,
      pattern: this.prefs.pattern,
      density: this.prefs.gridDensity,
      // 画布底色：文档自带（来自文件）优先，否则用当前主题的底色偏好
      background: this.effectiveBackground(),
      reduceMotion: this.prefs.reduceMotion,
    }
  }

  /** 当前生效的画布底色（含与主题的明暗调和） */
  private backgroundState(): { color: string; adjusted: boolean } {
    const raw = this.docBackground ?? (this.theme === 'dark' ? this.prefs.backgroundDark : this.prefs.backgroundLight)
    return harmonizeCanvasBackground(raw, this.theme)
  }

  /** 当前生效的画布底色 */
  private effectiveBackground(): string {
    return this.backgroundState().color
  }

  /** 底色是否来自文档（导入文件里带的 viewBackgroundColor） */
  get backgroundFromFile() {
    return !!this.docBackground
  }

  /** 底色是否被主题调和过（深色压暗 / 浅色提亮） */
  get backgroundAdjusted() {
    return this.backgroundState().adjusted
  }

  /** 设置当前主题下的画布底色（会覆盖文档自带底色） */
  setCanvasBackground(color: string) {
    this.docBackground = null
    this.setPrefs(this.theme === 'dark' ? { backgroundDark: color } : { backgroundLight: color })
  }

  /** 丢弃文档自带底色，回到当前主题的默认底色 */
  resetCanvasBackground() {
    this.docBackground = null
    this.setPrefs(
      this.theme === 'dark'
        ? { backgroundDark: THEME_DEFAULT_BACKGROUND.dark }
        : { backgroundLight: THEME_DEFAULT_BACKGROUND.light },
    )
  }

  requestStaticRender() {
    this.needsStatic = true
    this.scheduleFrame()
  }

  requestRender() {
    this.scheduleFrame()
  }

  /** 同步立即重绘（调试与自动化用：窗口被遮挡时 rAF 会被节流） */
  forceRender() {
    this.needsStatic = true
    this.paint()
  }

  private paint() {
    if (this.editingTextId) this.animatedIds.add(this.editingTextId)
    const config = this.config()
    if (this.needsStatic) {
      this.needsStatic = false
      // 瓦片是按预算逐块补画的：同步重绘时一次性补完，保证自动化/截图看到的是完整画面
      let guard = 0
      do {
        this.renderer.renderStatic(this.scene, this.viewport, config, this.animatedIds, this.editingTextId)
      } while (this.renderer.pendingTiles && ++guard < 32)
    }
    this.renderer.renderDynamic(this.scene, this.viewport, config, this.animatedIds, this.buildOverlay())
    this.notify()
  }

  private scheduleFrame() {
    if (this.rafId) return
    this.rafId = requestAnimationFrame(this.frame)
  }

  private frame = () => {
    this.rafId = 0
    if (this.editingTextId) this.animatedIds.add(this.editingTextId)
    // 激光笔：松手后 0.7s 内淡出
    const now = performance.now()
    const dt = this.lastFrameAt ? Math.min(now - this.lastFrameAt, 100) : 16
    this.lastFrameAt = now
    if (this.interaction?.kind !== 'laser' && this.laserTrails.length) {
      if (this.prefs.reduceMotion) {
        // 减少动效：不淡出，松手后直接消失
        this.laserTrails = []
      } else {
        for (const trail of this.laserTrails) trail.alpha -= dt / 700
        this.laserTrails = this.laserTrails.filter((t) => t.alpha > 0)
      }
    }
    const overlay = this.buildOverlay()
    const config = this.config()
    if (this.needsStatic) {
      this.needsStatic = false
      this.renderer.renderStatic(this.scene, this.viewport, config, this.animatedIds, this.editingTextId)
      this.notify()
    }
    this.renderer.renderDynamic(this.scene, this.viewport, config, this.animatedIds, overlay)
    if (
      this.laserTrails.length ||
      this.interaction ||
      overlay.snapHighlight ||
      this.renderer.pendingTiles
    ) {
      this.scheduleFrame()
    }
  }

  private buildOverlay(): Overlay {
    const overlay = this.overlay
    const selected = this.getSelected()
    // 绘制中/刚创建完成不显示包围盒，只有选择工具主动点击或框选命中才显示
    const frameVisible = this.selectionFrameVisible(selected)
    overlay.selectionFrame = frameVisible ? getSelectionFrame(selected) : null
    overlay.showHandles =
      frameVisible && this.tool === 'selection' && !this.readOnly && !this.editingTextId
    overlay.editingTextId = this.editingTextId
    // 参考线三档：关闭 / 鼠标附近约 40px 短线段 / 完整贯穿线
    const guide = this.prefs.snap.guide
    if (guide === 'off' || !this.rawSnapLines.length) {
      overlay.snapLines = []
    } else if (guide === 'full') {
      overlay.snapLines = this.rawSnapLines
    } else {
      const half = 20 / this.viewport.zoom
      overlay.snapLines = this.rawSnapLines.map((line) => {
        const center =
          line.orientation === 'v'
            ? this.lastPointerScene[1]
            : this.lastPointerScene[0]
        return {
          ...line,
          from: center - half,
          to: center + half,
        }
      })
    }
    // 吸附命中高亮（120ms 淡出；减少动效时保持不闪）
    if (this.snapFlash) {
      const age = performance.now() - this.snapFlash.at
      const alpha = this.prefs.reduceMotion ? 0.65 : 1 - age / SNAP_FLASH_MS
      if (alpha <= 0) {
        this.snapFlash = null
        overlay.snapHighlight = null
      } else {
        const rects: Bounds[] = []
        for (const id of this.snapFlash.ids) {
          const el = this.scene.get(id)
          if (el) rects.push(getElementBounds(el, 2))
        }
        overlay.snapHighlight = rects.length ? { rects, alpha } : null
      }
    } else {
      overlay.snapHighlight = null
    }
    overlay.hoverBounds =
      this.hoverId && !this.selection.has(this.hoverId)
        ? (() => {
            const el = this.scene.get(this.hoverId!)
            return el ? getElementBounds(el, 2) : null
          })()
        : null
    overlay.marquee =
      this.interaction?.kind === 'marquee'
        ? {
            minX: Math.min(this.interaction.start[0], this.interaction.current[0]),
            minY: Math.min(this.interaction.start[1], this.interaction.current[1]),
            maxX: Math.max(this.interaction.start[0], this.interaction.current[0]),
            maxY: Math.max(this.interaction.start[1], this.interaction.current[1]),
          }
        : null
    overlay.laser = this.laserTrails
    overlay.lasso = this.interaction?.kind === 'lasso' ? this.interaction.points : null
    overlay.activeFrame = this.activeFrameId
      ? (() => {
          const f = this.scene.get(this.activeFrameId!)
          return f ? getElementBounds(f) : null
        })()
      : null
    overlay.eraserPoint =
      this.tool === 'eraser' && !this.readOnly
        ? { x: this.lastPointerScene[0], y: this.lastPointerScene[1], radius: 10 }
        : null
    return overlay
  }

  /* -------------------------------- 坐标换算 ------------------------------- */

  private screenFromEvent(e: PointerEvent | MouseEvent | WheelEvent): Point {
    const rect = this.container.getBoundingClientRect()
    return [e.clientX - rect.left, e.clientY - rect.top]
  }

  toScene(sx: number, sy: number): Point {
    return screenToScene(sx, sy, this.viewport.scrollX, this.viewport.scrollY, this.viewport.zoom)
  }

  toScreen(x: number, y: number): Point {
    return sceneToScreen(x, y, this.viewport.scrollX, this.viewport.scrollY, this.viewport.zoom)
  }

  viewportCenterScene(): Point {
    return this.toScene(this.renderer.width / 2, this.renderer.height / 2)
  }

  setViewport(v: Partial<Viewport>) {
    if (v.scrollX != null) this.viewport.scrollX = v.scrollX
    if (v.scrollY != null) this.viewport.scrollY = v.scrollY
    if (v.zoom != null) this.viewport.zoom = clamp(v.zoom, MIN_ZOOM, MAX_ZOOM)
    this.requestStaticRender()
    this.syncTextEditor()
    this.notify()
    this.scheduleAutosave()
  }

  zoomAt(screenX: number, screenY: number, newZoom: number) {
    const z = clamp(newZoom, MIN_ZOOM, MAX_ZOOM)
    const [sceneX, sceneY] = this.toScene(screenX, screenY)
    this.viewport.zoom = z
    this.viewport.scrollX = screenX / z - sceneX
    this.viewport.scrollY = screenY / z - sceneY
    this.requestStaticRender()
    this.syncTextEditor()
    this.notify()
    this.scheduleAutosave()
  }

  zoomIn() {
    this.zoomAt(this.renderer.width / 2, this.renderer.height / 2, this.viewport.zoom * 1.2)
  }

  zoomOut() {
    this.zoomAt(this.renderer.width / 2, this.renderer.height / 2, this.viewport.zoom / 1.2)
  }

  resetZoom() {
    this.zoomAt(this.renderer.width / 2, this.renderer.height / 2, 1)
  }

  zoomToFit(padding = 64) {
    const bounds = this.scene.getBounds()
    if (!bounds) {
      this.setViewport({ scrollX: 0, scrollY: 0, zoom: 1 })
      return
    }
    this.fitBounds(bounds, padding)
  }

  zoomToSelection(padding = 80) {
    const selected = this.getSelected()
    if (!selected.length) {
      this.zoomToFit()
      return
    }
    let b: Bounds | null = null
    for (const el of selected) b = mergeBounds(b, getElementBounds(el))
    if (b) this.fitBounds(b, padding)
  }

  private fitBounds(bounds: Bounds, padding: number) {
    const w = bounds.maxX - bounds.minX
    const h = bounds.maxY - bounds.minY
    const availW = Math.max(this.renderer.width - padding * 2, 40)
    const availH = Math.max(this.renderer.height - padding * 2, 40)
    const zoom = clamp(Math.min(availW / Math.max(w, 1), availH / Math.max(h, 1)), MIN_ZOOM, 1)
    const centerX = (bounds.minX + bounds.maxX) / 2
    const centerY = (bounds.minY + bounds.maxY) / 2
    this.viewport.zoom = zoom
    this.viewport.scrollX = this.renderer.width / 2 / zoom - centerX
    this.viewport.scrollY = this.renderer.height / 2 / zoom - centerY
    this.requestStaticRender()
    this.notify()
    this.scheduleAutosave()
  }

  resizeCanvas() {
    this.renderer.resize()
    this.requestStaticRender()
    this.syncTextEditor()
  }

  /* --------------------------------- 选择 --------------------------------- */

  getSelected(): PbElement[] {
    return this.scene.getManyOrdered(this.selection)
  }

  /**
   * 选中包围盒是否可见：
   * 偏好「显示选中框」关闭时一律不画；绘制中/刚创建完成的选中状态也不算，
   * 只有选择工具点击或框选命中后才置为可见。
   */
  private selectionFrameVisible(selected: PbElement[] = this.getSelected()): boolean {
    return this.prefs.showSelectionBox && this.selectionRevealed && selected.length > 0
  }

  private styleOfElement(el: PbElement): ElementStyle {
    return {
      strokeColor: el.strokeColor,
      backgroundColor: el.backgroundColor,
      fillStyle: el.fillStyle,
      strokeStyle: el.strokeStyle,
      strokeWidth: el.strokeWidth,
      roughness: el.roughness,
      opacity: el.opacity,
      fontSize: el.fontSize,
      fontFamily: el.fontFamily,
      textAlign: el.textAlign,
      roundness: el.roundness ?? null,
      startArrowhead: el.startArrowhead ?? 'none',
      endArrowhead: el.endArrowhead ?? 'none',
    }
  }

  setSelection(ids: string[]) {
    this.selection = new Set(ids.filter((id) => this.scene.has(id)))
    this.notify()
    this.requestRender()
  }

  clearSelection() {
    if (!this.selection.size) return
    this.selection.clear()
    this.notify()
    this.requestRender()
  }

  selectAll() {
    this.setSelection(this.scene.elements.filter((el) => !el.type || true).map((el) => el.id))
    this.selectionRevealed = true
  }

  private expandGroupIds(elementId: string): string[] {
    const el = this.scene.get(elementId)
    if (!el || !el.groupIds.length) return [elementId]
    const groupSet = new Set(el.groupIds)
    return this.scene.elements.filter((e) => e.groupIds.some((g) => groupSet.has(g))).map((e) => e.id)
  }

  /* --------------------------------- 工具 --------------------------------- */

  setTool(tool: Tool) {
    if (this.readOnly) return
    this.commitTextEditing()
    this.finishPendingLinear(true)
    if (tool !== this.tool) this.swapTool = this.tool
    if (tool !== 'selection') this.previousTool = this.tool
    this.tool = tool
    this.overlay.snapLines = []; this.rawSnapLines = []
    this.updateCursor()
    this.requestRender()
    this.notify()
    this.scheduleAutosave()
  }

  /**
   * 快捷键触发的工具切换：同一工具再次按下则退回切换前的工具，
   * 形成两个工具之间来回跳（R → 矩形，再 R → 选择，再 R → 矩形）。
   */
  private activateTool(tool: Tool) {
    if (this.tool !== tool) {
      this.setTool(tool)
      return
    }
    const back = this.swapTool && this.swapTool !== tool ? this.swapTool : 'selection'
    this.setTool(back)
  }

  /* ------------------------------- 主题与偏好 ------------------------------ */

  /** 直接设置解析后的主题（不写偏好，自动化/分享场景用） */
  setTheme(theme: Theme) {
    this.theme = theme
    this.renderer.clearCache()
    this.requestStaticRender()
    this.syncTextEditor()
    this.notify()
  }

  /** 设置主题偏好：浅 / 深 / 跟随系统 */
  setThemePreference(pref: ThemePref) {
    this.prefs = normalizePreferences({ ...this.prefs, theme: pref })
    savePreferences(this.prefs)
    this.resolveTheme()
    this.notify()
  }

  /** 在浅/深之间切换（跟随系统时以当前解析结果为基准） */
  toggleThemePreference() {
    this.setThemePreference(this.theme === 'dark' ? 'light' : 'dark')
  }

  private resolveTheme() {
    const pref = this.prefs.theme
    const resolved: Theme = pref === 'system' ? (systemPrefersDark() ? 'dark' : 'light') : pref
    if (resolved !== this.theme) this.setTheme(resolved)
    else this.notify()
  }

  setPattern(pattern: BackgroundPattern) {
    this.setPrefs({ pattern })
  }

  setGridDensity(density: number) {
    this.setPrefs({ gridDensity: Math.round(clamp(density, 4, 200)) })
  }

  cyclePattern() {
    const order: BackgroundPattern[] = ['none', 'dots', 'grid-fine', 'grid-bold', 'isometric', 'ruled']
    const idx = order.indexOf(this.prefs.pattern)
    this.setPattern(order[(idx + 1) % order.length])
  }

  setSnapEnabled(v: boolean) {
    this.setPrefs({ snap: { ...this.prefs.snap, enabled: v } })
  }

  setPenStrength(v: number) {
    this.setPrefs({ penStrength: Math.round(clamp(v, 0, 100)) })
  }

  /** 毛笔笔宽（场景单位） */
  setBrushWidth(v: number) {
    this.setPrefs({ brushWidth: Math.round(clamp(v, 2, 64)) })
  }

  /** 荧光笔笔宽（场景单位） */
  setMarkerWidth(v: number) {
    this.setPrefs({ markerWidth: Math.round(clamp(v, 4, 64)) })
  }

  /** 荧光笔整层不透明度档位 */
  setMarkerAlpha(v: number) {
    this.setPrefs({ markerAlpha: Math.round(clamp(v, 0.05, 0.9) * 100) / 100 })
  }

  /** 笔具笔宽：有同种笔具的选中元素就改元素（可撤销），否则只改笔具参数 */
  setPenWidth(kind: 'brush' | 'marker', v: number) {
    const width = Math.round(clamp(v, 2, 64))
    const targets = this.getSelected().filter((el) => (el.strokeKind ?? 'pen') === kind)
    if (targets.length) {
      this.setStyle({ strokeWidth: width }, `${kind}Width`)
      return
    }
    if (kind === 'brush') this.setBrushWidth(width)
    else this.setMarkerWidth(width)
  }

  /** 荧光笔不透明度：改选中的荧光笔（可撤销），没有选中就只改笔具参数 */
  setMarkerAlphaForSelection(v: number) {
    const alpha = Math.round(clamp(v, 0.05, 0.9) * 100) / 100
    const targets = this.getSelected().filter((el) => el.strokeKind === 'marker')
    if (!targets.length) {
      this.setMarkerAlpha(alpha)
      return
    }
    const ids = targets.map((el) => el.id)
    this.change(
      '荧光笔不透明度',
      ids,
      () => {
        for (const el of this.getSelected()) {
          if (el.strokeKind !== 'marker') continue
          el.markerAlpha = alpha
          el.versionNonce = newVersionNonce()
        }
      },
      'markerAlpha',
    )
  }

  setEraserSize(v: number) {
    this.setPrefs({ eraserSize: Math.round(clamp(v, 4, 64)) })
  }

  /** 属性面板显隐（持久化，Ctrl/Cmd+Shift+P） */
  setShowStylePanel(v: boolean) {
    this.setPrefs({ showStylePanel: v })
  }

  toggleStylePanel() {
    this.setPrefs({ showStylePanel: !this.prefs.showStylePanel })
  }

  setStickyTool(v: boolean) {
    this.setPrefs({ stickyTool: v })
  }

  get snapEnabled() {
    return this.prefs.snap.enabled
  }

  get stickyTool() {
    return this.prefs.stickyTool
  }

  get penStrength() {
    return this.prefs.penStrength
  }

  /** 合并偏好：立即生效 + 持久化 */
  setPrefs(patch: DeepPartial<Preferences>) {
    const merged = normalizePreferences({
      ...this.prefs,
      ...patch,
      snap: { ...this.prefs.snap, ...(patch.snap ?? {}) },
      defaultStyle: { ...this.prefs.defaultStyle, ...(patch.defaultStyle ?? {}) },
    })
    this.prefs = merged
    savePreferences(merged)
    this.applyPreferences()
    this.notify()
  }

  private applyPreferences() {
    this.resolveTheme()
    this.history.limit = Math.max(10, this.prefs.undoLimit)
    this.history.trim()
    // 默认样式即时生效（只影响新建元素）
    const ds = this.prefs.defaultStyle
    this.style = {
      ...this.style,
      strokeColor: ds.strokeColor,
      backgroundColor: ds.backgroundColor,
      fillStyle: ds.fillStyle,
      strokeWidth: ds.strokeWidth,
      strokeStyle: ds.strokeStyle,
      roughness: ds.roughness,
      fontSize: ds.fontSize,
      fontFamily: ds.fontFamily,
      startArrowhead: ds.startArrowhead,
      endArrowhead: ds.endArrowhead,
    }
    this.renderer.clearCache()
    this.requestStaticRender()
    this.syncTextEditor()
  }

  /** 恢复出厂偏好 */
  resetPreferences() {
    this.prefs = normalizePreferences(DEFAULT_PREFS)
    savePreferences(this.prefs)
    this.applyPreferences()
    this.notify()
  }

  private attachSystemThemeListener() {    try {
      const mq = window.matchMedia('(prefers-color-scheme: dark)')
      mq.addEventListener('change', () => {
        if (this.prefs.theme === 'system') this.resolveTheme()
      })
    } catch {
      /* 不支持 matchMedia 时忽略 */
    }
  }

  setEraserMode(mode: EraserMode) {
    this.eraserMode = mode
    this.notify()
  }

  setReadOnly(v: boolean) {
    this.readOnly = v
    this.tool = 'selection'
    this.updateCursor()
    this.notify()
  }

  private updateCursor() {
    const cursor = this.readOnly
      ? 'grab'
      : this.spaceDown || this.tool === 'hand'
        ? 'grab'
        : this.tool === 'selection'
          ? 'default'
          : this.tool === 'text'
            ? 'text'
            : this.tool === 'eraser'
              ? 'cell'
              : 'crosshair'
    this.container.style.cursor = cursor
  }

  /* -------------------------------- 历史 ---------------------------------- */

  private beginIx(label: string, ids: string[]) {
    this.ix = {
      label,
      beforeIds: ids,
      before: snapshotOf(this.scene.elements, ids),
      selectionBefore: [...this.selection],
    }
  }

  private commitIx(extraIds: string[] = []) {
    if (!this.ix) return
    const ids = [...new Set([...this.ix.beforeIds, ...extraIds])]
    const after = snapshotOf(this.scene.elements, ids)
    this.history.push({
      label: this.ix.label,
      before: this.ix.before,
      after,
      selectionBefore: this.ix.selectionBefore,
      selectionAfter: [...this.selection],
    })
    this.ix = null
    this.afterChange()
  }

  private change(label: string, ids: string[], fn: () => void, coalesceKey?: string) {
    const before = snapshotOf(this.scene.elements, ids)
    const selectionBefore = [...this.selection]
    fn()
    this.scene.touch()
    const after = snapshotOf(this.scene.elements, ids)
    this.history.push({
      label,
      before,
      after,
      selectionBefore,
      selectionAfter: [...this.selection],
      coalesceKey,
    })
    this.afterChange()
  }

  private applyHistorySnapshots(snaps: ElementSnapshot[], otherSide: ElementSnapshot[]) {
    const allIds = new Set([...snaps.map((s) => s.element.id), ...otherSide.map((s) => s.element.id)])
    const keep = new Map(snaps.map((s) => [s.element.id, s]))
    this.scene.elements = this.scene.elements.filter((el) => !allIds.has(el.id) || keep.has(el.id))
    for (const snap of snaps) {
      const index = this.scene.elements.findIndex((el) => el.id === snap.element.id)
      const element = deepClone(snap.element)
      if (index >= 0) this.scene.elements[index] = element
      else {
        const at = Math.min(snap.index, this.scene.elements.length)
        this.scene.elements.splice(at, 0, element)
      }
    }
    this.scene.reindex()
    // 绑定箭头跟随
    for (const el of this.scene.elements) {
      if (el.type === 'arrow' || el.type === 'line') updateArrowFromBindings(el, this.scene)
    }
    this.scene.touch()
  }

  undo() {
    this.commitTextEditing()
    this.finishPendingLinear(true)
    const entry = this.history.undo()
    if (!entry) return
    this.applyHistorySnapshots(entry.before, entry.after)
    this.selection = new Set(entry.selectionBefore.filter((id) => this.scene.has(id)))
    this.afterChange()
  }

  redo() {
    this.commitTextEditing()
    const entry = this.history.redo()
    if (!entry) return
    this.applyHistorySnapshots(entry.after, entry.before)
    this.selection = new Set(entry.selectionAfter.filter((id) => this.scene.has(id)))
    this.afterChange()
  }

  private afterChange() {
    this.requestStaticRender()
    this.notify()
    this.scheduleAutosave()
    this.syncTextEditor()
  }

  /* -------------------------------- 元素操作 ------------------------------- */

  deleteSelection() {
    if (this.readOnly) return
    const ids = this.withFrameChildren([...this.selection])
    if (!ids.length) return
    this.change('删除', ids, () => {
      detachArrowsFrom(this.scene.elements, new Set(ids))
      this.scene.remove(ids)
      if (this.editingTextId && ids.includes(this.editingTextId)) this.closeTextEditor()
    })
    this.selection.clear()
    this.notify()
  }

  private duplicateElements(ids: string[], offsetX = 12, offsetY = 12): string[] {
    const source = this.scene.getManyOrdered(ids)
    const idMap = new Map<string, string>()
    const groupMap = new Map<string, string>()
    const copies: PbElement[] = []
    for (const el of source) {
      const copy = duplicateElement(el, offsetX, offsetY)
      idMap.set(el.id, copy.id)
      copy.groupIds = el.groupIds.map((g) => {
        if (!groupMap.has(g)) groupMap.set(g, nanoid('grp-'))
        return groupMap.get(g)!
      })
      copies.push(copy)
    }
    // 修正副本内部绑定
    for (const copy of copies) {
      if (copy.startBinding && idMap.has(copy.startBinding.elementId)) {
        copy.startBinding = { ...copy.startBinding, elementId: idMap.get(copy.startBinding.elementId)! }
      } else if (copy.startBinding) {
        copy.startBinding = null
      }
      if (copy.endBinding && idMap.has(copy.endBinding.elementId)) {
        copy.endBinding = { ...copy.endBinding, elementId: idMap.get(copy.endBinding.elementId)! }
      } else if (copy.endBinding) {
        copy.endBinding = null
      }
      if (copy.frameId) copy.frameId = idMap.get(copy.frameId) ?? copy.frameId
    }
    for (const copy of copies) {
      const target = copy.startBinding ? copies.find((c) => c.id === copy.startBinding!.elementId) : null
      if (target && target.startBinding) {
        if (!target.boundElements) target.boundElements = []
        if (!target.boundElements.some((b) => b.id === copy.id)) {
          target.boundElements.push({ id: copy.id, type: 'arrow' })
        }
      }
    }
    this.scene.addAll(copies)
    return copies.map((c) => c.id)
  }

  duplicateSelection() {
    if (this.readOnly) return
    const ids = [...this.selection]
    if (!ids.length) return
    let newIds: string[] = []
    this.change('创建副本', ids, () => {
      newIds = this.duplicateElements(ids)
    })
    this.setSelection(newIds)
  }

  copy() {
    const selected = this.getSelected()
    if (!selected.length) return
    this.clipboard = JSON.parse(JSON.stringify(selected))
    try {
      // 系统剪贴板只是尽力而为：无焦点/无权限时忽略
      navigator.clipboard
        ?.writeText(JSON.stringify({ type: 'paperboard/clipboard', elements: selected }))
        .catch(() => undefined)
    } catch {
      /* 忽略剪贴板权限错误 */
    }
  }

  cut() {
    this.copy()
    this.deleteSelection()
  }

  paste() {
    if (this.readOnly) return
    if (!this.clipboard.length) {
      this.onRequestUI?.({ type: 'error', message: '剪贴板为空' })
      return
    }
    this.lastManualPasteAt = Date.now()
    this.insertClonedElements(this.clipboard, 16, 16)
  }

  /** 把一批元素克隆进画布（粘贴 / 系统剪贴板 / 库插入共用） */
  insertClonedElements(source: PbElement[], offsetX: number, offsetY: number) {
    if (this.readOnly || !source.length) return
    const idMap = new Map<string, string>()
    const groupMap = new Map<string, string>()
    const copies = source.map((el) => {
      const copy = duplicateElement(el, offsetX, offsetY)
      copy.isDeleted = false
      idMap.set(el.id, copy.id)
      copy.groupIds = (el.groupIds ?? []).map((g) => {
        if (!groupMap.has(g)) groupMap.set(g, nanoid('grp-'))
        return groupMap.get(g)!
      })
      return copy
    })
    for (const copy of copies) {
      if (copy.startBinding && idMap.has(copy.startBinding.elementId)) {
        copy.startBinding = { ...copy.startBinding, elementId: idMap.get(copy.startBinding.elementId)! }
      } else copy.startBinding = null
      if (copy.endBinding && idMap.has(copy.endBinding.elementId)) {
        copy.endBinding = { ...copy.endBinding, elementId: idMap.get(copy.endBinding.elementId)! }
      } else copy.endBinding = null
      if (copy.frameId) copy.frameId = idMap.get(copy.frameId) ?? null
    }
    this.change('粘贴', copies.map((c) => c.id), () => {
      this.scene.addAll(copies)
    })
    this.setSelection(copies.map((c) => c.id))
  }

  /** 系统粘贴（支持从另一个标签页/本应用外部粘贴元素 JSON） */
  private onPaste = (e: ClipboardEvent) => {
    if (this.readOnly) return
    if (Date.now() - this.lastManualPasteAt < 400) return
    const text = e.clipboardData?.getData('text/plain')
    if (!text) return
    try {
      const parsed = JSON.parse(text) as { elements?: PbElement[] } | PbElement[]
      const elements = Array.isArray(parsed) ? parsed : (parsed?.elements ?? [])
      if (!elements.length) return
      e.preventDefault()
      this.insertClonedElements(elements, 16, 16)
    } catch {
      /* 不是元素数据，交给浏览器默认行为 */
    }
  }

  groupSelection() {
    if (this.readOnly) return
    const ids = [...this.selection]
    if (ids.length < 2) return
    const groupId = nanoid('grp-')
    this.change('成组', ids, () => {
      for (const el of this.getSelected()) {
        el.groupIds = [...el.groupIds, groupId]
        el.versionNonce = newVersionNonce()
      }
    })
  }

  ungroupSelection() {
    if (this.readOnly) return
    const ids = [...this.selection]
    if (!ids.length) return
    this.change('解组', ids, () => {
      for (const el of this.getSelected()) {
        if (!el.groupIds.length) continue
        el.groupIds = el.groupIds.slice(0, -1)
        el.versionNonce = newVersionNonce()
      }
    })
  }

  toggleLockSelection() {
    if (this.readOnly) return
    const ids = [...this.selection]
    if (!ids.length) return
    const selected = this.getSelected()
    const allLocked = selected.every((el) => el.locked)
    this.change(allLocked ? '解锁' : '锁定', ids, () => {
      for (const el of this.getSelected()) {
        el.locked = !allLocked
        el.versionNonce = newVersionNonce()
      }
    })
  }

  private reorderSelection(mode: 'front' | 'back' | 'forward' | 'backward') {
    if (this.readOnly) return
    const ids = new Set(this.selection)
    if (!ids.size) return
    this.change(
      '调整层级',
      [...ids],
      () => {
        const all = this.scene.elements
        const selectedEls = all.filter((el) => ids.has(el.id))
        const others = all.filter((el) => !ids.has(el.id))
        if (mode === 'front') {
          this.scene.elements = [...others, ...selectedEls]
        } else if (mode === 'back') {
          this.scene.elements = [...selectedEls, ...others]
        } else if (mode === 'forward') {
          for (let i = all.length - 2; i >= 0; i--) {
            if (ids.has(all[i].id) && !ids.has(all[i + 1].id)) {
              const tmp = all[i]
              all[i] = all[i + 1]
              all[i + 1] = tmp
            }
          }
        } else {
          for (let i = 1; i < all.length; i++) {
            if (ids.has(all[i].id) && !ids.has(all[i - 1].id)) {
              const tmp = all[i]
              all[i] = all[i - 1]
              all[i - 1] = tmp
            }
          }
        }
        this.scene.reindex()
      },
    )
  }

  bringToFront() {
    this.reorderSelection('front')
  }
  sendToBack() {
    this.reorderSelection('back')
  }
  bringForward() {
    this.reorderSelection('forward')
  }
  sendBackward() {
    this.reorderSelection('backward')
  }

  alignSelection(axis: 'left' | 'centerX' | 'right' | 'top' | 'centerY' | 'bottom') {
    const selected = this.getSelected()
    if (selected.length < 2) return
    let b: Bounds | null = null
    for (const el of selected) b = mergeBounds(b, getElementBounds(el))
    if (!b) return
    const ids = selected.map((el) => el.id)
    this.change('对齐', ids, () => {
      for (const el of this.getSelected()) {
        const eb = getElementBounds(el)
        let dx = 0
        let dy = 0
        if (axis === 'left') dx = b!.minX - eb.minX
        if (axis === 'centerX') dx = (b!.minX + b!.maxX) / 2 - (eb.minX + eb.maxX) / 2
        if (axis === 'right') dx = b!.maxX - eb.maxX
        if (axis === 'top') dy = b!.minY - eb.minY
        if (axis === 'centerY') dy = (b!.minY + b!.maxY) / 2 - (eb.minY + eb.maxY) / 2
        if (axis === 'bottom') dy = b!.maxY - eb.maxY
        el.x += dx
        el.y += dy
        el.versionNonce = newVersionNonce()
      }
      this.refreshArrowsFor(new Set(ids))
    })
  }

  /* --------------------------------- 样式 --------------------------------- */

  setStyle(patch: Partial<ElementStyle>, coalesceKey?: string) {
    this.style = { ...this.style, ...patch }
    const selected = this.getSelected().filter((el) => !el.locked)
    if (!selected.length || this.readOnly) {
      // 未选中元素时，属性面板编辑的就是「新元素默认样式」——全项目唯一入口
      if (!this.readOnly && !selected.length) this.persistDefaultStyle()
      this.notify()
      return
    }
    const ids = selected.map((el) => el.id)
    this.change(
      '修改样式',
      ids,
      () => {
        for (const el of this.getSelected()) {
          if (patch.strokeColor !== undefined) el.strokeColor = patch.strokeColor
          if (patch.backgroundColor !== undefined) el.backgroundColor = patch.backgroundColor
          if (patch.fillStyle !== undefined) el.fillStyle = patch.fillStyle
          if (patch.strokeStyle !== undefined) el.strokeStyle = patch.strokeStyle
          if (patch.strokeWidth !== undefined) el.strokeWidth = patch.strokeWidth
          if (patch.roughness !== undefined) el.roughness = patch.roughness
          if (patch.opacity !== undefined) el.opacity = patch.opacity
          if (patch.roundness !== undefined) el.roundness = patch.roundness ? { ...patch.roundness } : null
          if (patch.fontSize !== undefined) el.fontSize = patch.fontSize
          if (patch.fontFamily !== undefined) el.fontFamily = patch.fontFamily
          if (patch.textAlign !== undefined) el.textAlign = patch.textAlign
          if (patch.startArrowhead !== undefined && (el.type === 'arrow' || el.type === 'line')) {
            el.startArrowhead = patch.startArrowhead
          }
          if (patch.endArrowhead !== undefined && (el.type === 'arrow' || el.type === 'line')) {
            el.endArrowhead = patch.endArrowhead
          }
          if (el.type === 'text') applyTextLayout(el, el.width)
          el.versionNonce = newVersionNonce()
        }
      },
      coalesceKey,
    )
  }

  /** 把当前「新元素默认样式」写回偏好（持久化，下次打开仍生效） */
  private persistDefaultStyle() {
    const s = this.style
    this.prefs = normalizePreferences({
      ...this.prefs,
      defaultStyle: {
        strokeColor: s.strokeColor,
        backgroundColor: s.backgroundColor,
        fillStyle: s.fillStyle,
        strokeWidth: s.strokeWidth,
        strokeStyle: s.strokeStyle,
        roughness: s.roughness,
        fontSize: s.fontSize,
        fontFamily: s.fontFamily,
        startArrowhead: s.startArrowhead ?? 'none',
        endArrowhead: s.endArrowhead ?? 'none',
      },
    })
    savePreferences(this.prefs)
  }

  /* ------------------------------- 文本编辑 -------------------------------- */

  startTextEditing(id: string, isNew = false) {
    const el = this.scene.get(id)
    if (!el || el.type !== 'text' || this.readOnly) return
    this.commitTextEditing()
    this.editingTextId = id
    // 宽度≈自然宽度时按「自动宽度」编辑，否则保留固定宽度折行
    this.editingFixedWidth = isNew ? false : !this.isAutoWidthText(el)
    this.textEditBefore = snapshotOf(this.scene.elements, [id])[0] ?? null
    if (isNew) {
      el.text = ''
      el.versionNonce = newVersionNonce()
    }
    this.animatedIds.add(id)
    this.textEditor.openFor(el, this.viewport, this.theme, isNew, !this.editingFixedWidth)
    this.requestStaticRender()
    this.notify()
  }

  private isAutoWidthText(el: PbElement): boolean {
    const natural = naturalTextWidth(el.text, el.fontSize, el.fontFamily)
    return el.width <= natural + 1.5
  }

  private updateEditingText(text: string) {
    if (!this.editingTextId) return
    const el = this.scene.get(this.editingTextId)
    if (!el) return
    el.text = text
    el.originalText = text
    applyTextLayout(el, this.editingFixedWidth ? el.width : null)
    el.versionNonce = newVersionNonce()
    this.scene.touch()
    this.textEditor.sync(el, this.viewport, this.theme, !this.editingFixedWidth)
    this.requestRender()
  }

  private syncTextEditor() {
    if (!this.editingTextId) return
    const el = this.scene.get(this.editingTextId)
    if (el) this.textEditor.sync(el, this.viewport, this.theme, !this.editingFixedWidth)
  }

  private closeTextEditor() {
    this.editingTextId = null
    this.textEditor.close()
    this.requestStaticRender()
  }

  commitTextEditing() {
    if (!this.editingTextId) return
    const id = this.editingTextId
    const el = this.scene.get(id)
    const before = this.textEditBefore
    this.textEditBefore = null
    if (!el) {
      this.closeTextEditor()
      return
    }
    if (!el.text.trim()) {
      this.closeTextEditor()
      this.scene.remove([id])
      this.selection.delete(id)
      this.animatedIds.delete(id)
      this.afterChange()
      return
    }
    applyTextLayout(el, this.editingFixedWidth ? el.width : null)
    el.versionNonce = newVersionNonce()
    const after = snapshotOf(this.scene.elements, [id])
    if (before && JSON.stringify(before.element.text) !== JSON.stringify(el.text)) {
      this.history.push({
        label: '编辑文字',
        before: [before],
        after,
        selectionBefore: [id],
        selectionAfter: [id],
      })
    } else if (!before) {
      this.history.push({
        label: '添加文字',
        before: [],
        after,
        selectionBefore: [],
        selectionAfter: [id],
      })
    }
    this.closeTextEditor()
    this.animatedIds.delete(id)
    this.afterChange()
  }

  /* -------------------------------- 图形库 --------------------------------- */

  async importLibraryFile() {
    const files = await pickFile('.excalidrawlib,application/json')
    if (!files.length) return
    try {
      const text = await readFileAsText(files[0])
      const items = parseLibraryFile(JSON.parse(text), files[0].name)
      if (!items.length) throw new Error('图形库里没有可用元素')
      this.library = [...this.library, ...items]
      this.notify()
    } catch (err) {
      this.onRequestUI?.({ type: 'error', message: `导入图形库失败：${(err as Error).message}` })
    }
  }

  exportLibraryFile() {
    downloadText(serializeLibrary(this.library), timestampForFilename('paperboard-library', 'excalidrawlib'))
    void saveSnapshotNow(this.document())
  }

  insertLibraryItem(item: LibraryItem) {
    if (this.readOnly) return
    const center = this.viewportCenterScene()
    const copies = item.elements.map((el) => {
      const copy = duplicateElement(el, 0, 0)
      copy.groupIds = el.groupIds.map(() => nanoid('grp-'))
      if (!copy.groupIds.length) copy.groupIds = []
      return copy
    })
    let b: Bounds | null = null
    for (const el of copies) b = mergeBounds(b, getElementBounds(el))
    if (!b) return
    const dx = center[0] - (b.minX + b.maxX) / 2
    const dy = center[1] - (b.minY + b.maxY) / 2
    for (const el of copies) {
      el.x += dx
      el.y += dy
    }
    this.change('从图形库插入', copies.map((c) => c.id), () => {
      this.scene.addAll(copies)
    })
    this.setSelection(copies.map((c) => c.id))
  }

  addLibraryItemToLibrary(item: LibraryItem) {
    this.library = [...this.library, item]
    this.notify()
  }

  libraryItemFromSelection(): LibraryItem | null {
    const selected = this.getSelected()
    if (!selected.length) return null
    let b: Bounds | null = null
    for (const el of selected) b = mergeBounds(b, getElementBounds(el))
    if (!b) return null
    const copies = selected.map((el) => {
      const copy = deepClone(el)
      copy.x -= b!.minX
      copy.y -= b!.minY
      copy.groupIds = []
      return copy
    })
    return { id: nanoid('lib-'), name: `选区 ${this.library.length + 1}`, elements: copies }
  }

  /* -------------------------------- 图片 ---------------------------------- */

  async insertImageFile(file: File) {
    if (this.readOnly) return
    const dataURL = await readFileAsDataURL(file)
    this.insertImageDataURL(dataURL, file.type || 'image/png')
  }

  insertImageDataURL(dataURL: string, mimeType: string) {
    if (this.readOnly) return
    const img = new Image()
    img.onload = () => {
      const maxSide = 420
      const scale = Math.min(1, maxSide / Math.max(img.naturalWidth || 1, img.naturalHeight || 1))
      const w = (img.naturalWidth || maxSide) * scale
      const h = (img.naturalHeight || maxSide) * scale
      const fileId = nanoid('file-')
      this.scene.files[fileId] = { id: fileId, mimeType, dataURL, created: Date.now() }
      const center = this.viewportCenterScene()
      const el = newImageElement(fileId, center[0] - w / 2, center[1] - h / 2, w, h)
      this.change('插入图片', [el.id], () => this.scene.add(el))
      this.selectionRevealed = false
      this.setSelection([el.id])
      this.renderer.clearCache()
      this.requestStaticRender()
    }
    img.onerror = () => this.onRequestUI?.({ type: 'error', message: '图片读取失败' })
    img.src = dataURL
  }

  async pickAndInsertImage() {
    const files = await pickFile('image/*')
    if (files.length) await this.insertImageFile(files[0])
  }

  /* -------------------------------- 指针事件 ------------------------------- */

  private attachEvents() {
    const c = this.container
    c.addEventListener('pointerdown', this.onPointerDown)
    c.addEventListener('pointermove', this.onPointerMove)
    c.addEventListener('pointerrawupdate' as keyof HTMLElementEventMap, this.onPointerRaw as EventListener)
    c.addEventListener('pointerup', this.onPointerUp)
    c.addEventListener('pointercancel', this.onPointerUp)
    c.addEventListener('wheel', this.onWheel, { passive: false })
    c.addEventListener('dblclick', this.onDoubleClick)
    c.addEventListener('contextmenu', this.onContextMenu)
    window.addEventListener('keydown', this.onKeyDown)
    window.addEventListener('keyup', this.onKeyUp)
    window.addEventListener('paste', this.onPaste)
  }

  private detachEvents() {
    const c = this.container
    c.removeEventListener('pointerdown', this.onPointerDown)
    c.removeEventListener('pointermove', this.onPointerMove)
    c.removeEventListener('pointerrawupdate' as keyof HTMLElementEventMap, this.onPointerRaw as EventListener)
    c.removeEventListener('pointerup', this.onPointerUp)
    c.removeEventListener('pointercancel', this.onPointerUp)
    c.removeEventListener('wheel', this.onWheel)
    c.removeEventListener('dblclick', this.onDoubleClick)
    c.removeEventListener('contextmenu', this.onContextMenu)
    window.removeEventListener('keydown', this.onKeyDown)
    window.removeEventListener('keyup', this.onKeyUp)
    window.removeEventListener('paste', this.onPaste)
  }

  private onContextMenu = (e: MouseEvent) => {
    e.preventDefault()
  }

  private onWheel = (e: WheelEvent) => {
    e.preventDefault()
    const [sx, sy] = this.screenFromEvent(e)
    const zoomIntent = e.ctrlKey || e.metaKey
    if (zoomIntent) {
      const factor = Math.exp(-e.deltaY * 0.0022)
      this.zoomAt(sx, sy, this.viewport.zoom * factor)
    } else {
      const dx = e.shiftKey ? e.deltaY : e.deltaX
      const dy = e.shiftKey ? 0 : e.deltaY
      this.viewport.scrollX -= dx / this.viewport.zoom
      this.viewport.scrollY -= dy / this.viewport.zoom
      this.requestStaticRender()
      this.syncTextEditor()
    }
  }

  private onPointerDown = (e: PointerEvent) => {
    if (e.button === 2) return
    const [sx, sy] = this.screenFromEvent(e)
    const [sceneX, sceneY] = this.toScene(sx, sy)
    this.pointerScreen = [sx, sy]
    this.lastPointerScene = [sceneX, sceneY]
    e.preventDefault()
    try {
      this.container.setPointerCapture(e.pointerId)
    } catch {
      /* 某些环境不支持 */
    }

    if (this.editingTextId) this.commitTextEditing()

    const panRequest = e.button === 1 || this.tool === 'hand' || this.spaceDown || this.readOnly
    if (panRequest) {
      this.interaction = {
        kind: 'pan',
        startScreen: [sx, sy],
        startScroll: { scrollX: this.viewport.scrollX, scrollY: this.viewport.scrollY },
      }
      this.container.style.cursor = 'grabbing'
      return
    }

    // 多段线绘制中：追加一个点
    if (this.pendingLinearId && (this.tool === 'arrow' || this.tool === 'line')) {
      const el = this.scene.get(this.pendingLinearId)
      if (el) {
        appendLinearPoint(el, [sceneX, sceneY])
        el.versionNonce = newVersionNonce()
        this.scene.touch()
        this.animatedIds.add(el.id)
        this.requestRender()
      }
      return
    }

    switch (this.tool) {
      case 'selection':
        this.handleSelectPointerDown(e, sceneX, sceneY, sx, sy)
        break
      case 'rectangle':
      case 'ellipse':
      case 'diamond':
      case 'frame':
        this.startShapeCreation(sceneX, sceneY)
        break
      case 'arrow':
      case 'line':
        this.startLinearCreation(sceneX, sceneY)
        break
      case 'freedraw':
      case 'brush':
      case 'marker':
        this.startFreedraw(sceneX, sceneY, e)
        break
      case 'text':
        this.startTextCreation(sceneX, sceneY)
        break
      case 'eraser':
        this.startErase(sceneX, sceneY)
        break
      case 'laser':
        this.startLaser(sceneX, sceneY)
        break
      case 'lasso':
        this.startLasso(sceneX, sceneY)
        break
      case 'bucket':
        this.paintAt(sceneX, sceneY, sx, sy)
        break
      case 'image':
        void this.pickAndInsertImage()
        this.setTool('selection')
        break
    }
  }

  private handleSelectPointerDown(e: PointerEvent, sceneX: number, sceneY: number, sx: number, sy: number) {
    const selected = this.getSelected()
    const threshold = HIT_TOLERANCE_PX / this.viewport.zoom

    if (selected.length && !this.readOnly && this.selectionFrameVisible(selected)) {
      const frame = getSelectionFrame(selected)
      if (frame) {
        const handle = hitTestHandle(frame, sx, sy, this.viewport)
        if (handle === 'rotation') {
          const center: Point = [frame.x + frame.width / 2, frame.y + frame.height / 2]
          this.interaction = {
            kind: 'rotate',
            center,
            startPointerAngle: Math.atan2(sceneY - center[1], sceneX - center[0]),
            originals: selected.filter((el) => !el.locked).map((el) => deepClone(el)),
            frame,
          }
          this.beginIx('旋转', selected.map((el) => el.id))
          this.animatedIds = new Set(selected.map((el) => el.id))
          this.requestStaticRender()
          return
        }
        if (handle) {
          // 拖框的手柄时把框内元素一起缩放
          const resizeIds = this.withFrameChildren(
            selected.filter((el) => !el.locked).map((el) => el.id),
          )
          this.interaction = {
            kind: 'resize',
            handle,
            frame,
            originals: resizeIds
              .map((id) => this.scene.get(id))
              .filter((el): el is PbElement => !!el && !el.locked)
              .map((el) => deepClone(el)),
          }
          this.beginIx('缩放', resizeIds)
          this.animatedIds = new Set(resizeIds)
          this.requestStaticRender()
          return
        }
      }
    }

    const hit = this.scene.hitTest(sceneX, sceneY, { threshold })
    if (hit) {
      // 选择工具主动点击命中：此时才显示包围盒与手柄
      this.selectionRevealed = true
      const targetIds = this.expandGroupIds(hit.id)
      if (e.shiftKey) {
        const allSelected = targetIds.every((id) => this.selection.has(id))
        if (allSelected) targetIds.forEach((id) => this.selection.delete(id))
        else targetIds.forEach((id) => this.selection.add(id))
        this.notify()
        this.requestRender()
        return
      }
      if (!targetIds.every((id) => this.selection.has(id))) {
        this.setSelection(targetIds)
      }
      this.startDrag(sceneX, sceneY, e.altKey)
      return
    }

    if (!e.shiftKey) this.clearSelection()
    // 框选也是主动选择：拖拽期间就显示命中元素的包围盒
    this.selectionRevealed = true
    this.interaction = {
      kind: 'marquee',
      start: [sceneX, sceneY],
      current: [sceneX, sceneY],
      base: e.shiftKey ? [...this.selection] : [],
    }
    this.requestRender()
  }

  /** frame 容器：选中 frame 时把它内部的元素一起带上（拖动/删除共用） */
  private withFrameChildren(ids: string[]): string[] {
    const out = [...ids]
    for (const id of ids) {
      const el = this.scene.get(id)
      if (!el || el.type !== 'frame') continue
      for (const child of this.scene.elements) {
        if (child.frameId === id && !child.locked && !out.includes(child.id)) out.push(child.id)
      }
    }
    return out
  }

  private startDrag(sceneX: number, sceneY: number, duplicate: boolean) {
    let ids = [...this.selection]
    if (!ids.length) return
    // 锁定的元素不允许拖动
    const movable = ids.filter((id) => !this.scene.get(id)?.locked)
    if (!movable.length) {
      this.notify()
      return
    }
    if (duplicate) {
      this.beginIx('复制并移动', ids)
      const newIds = this.duplicateElements(ids)
      ids = this.withFrameChildren(newIds)
      this.setSelection(newIds)
      this.ix && (this.ix.beforeIds = [...this.ix.beforeIds, ...ids])
    } else {
      ids = this.withFrameChildren(movable)
      this.beginIx('移动', ids)
    }
    const originals = ids
      .map((id) => this.scene.get(id))
      .filter((el): el is PbElement => !!el)
      .map((el) => deepClone(el))
    let b: Bounds | null = null
    for (const el of originals) b = mergeBounds(b, getElementBounds(el))
    this.interaction = {
      kind: 'drag',
      start: [sceneX, sceneY],
      originals,
      startBounds: b ?? { minX: 0, minY: 0, maxX: 0, maxY: 0 },
      moved: false,
    }
    this.animatedIds = new Set(ids)
    this.requestStaticRender()
  }

  private startShapeCreation(sceneX: number, sceneY: number) {
    const style = { ...this.style }
    const type = this.tool === 'frame' ? 'frame' : this.tool
    const el =
      type === 'frame'
        ? newFrameElement(style, sceneX, sceneY, 0, 0)
        : newElement(type as 'rectangle' | 'ellipse' | 'diamond', style, sceneX, sceneY, 0, 0)
    this.interaction = { kind: 'create', element: el, start: [sceneX, sceneY], style }
    this.selectionRevealed = false
    this.animatedIds = new Set([el.id])
    this.beginIx('新增图形', [el.id])
    this.scene.add(el)
    this.setSelection([el.id])
    this.requestStaticRender()
  }

  private startLinearCreation(sceneX: number, sceneY: number) {
    const style = { ...this.style }
    const el = newLinearElement(this.tool === 'arrow' ? 'arrow' : 'line', style, [sceneX, sceneY])
    this.interaction = { kind: 'create', element: el, start: [sceneX, sceneY], style }
    this.selectionRevealed = false
    this.animatedIds = new Set([el.id])
    this.beginIx('新增线性元素', [el.id])
    this.scene.add(el)
    this.setSelection([el.id])
    this.requestStaticRender()
  }

  private startFreedraw(sceneX: number, sceneY: number, e: PointerEvent) {
    const kind = this.tool === 'brush' ? 'brush' : this.tool === 'marker' ? 'marker' : 'pen'
    const style = { ...this.style }
    // 笔具笔宽独立于图形描边宽度（荧光笔不能继承 2px 的描边）
    if (kind === 'brush') style.strokeWidth = clamp(this.prefs.brushWidth, 2, 64)
    if (kind === 'marker') style.strokeWidth = clamp(this.prefs.markerWidth, 4, 64)
    const el = newFreedrawElement(style, [sceneX, sceneY], kind)
    if (kind === 'brush') el.brushHairs = 8 + Math.round(hash01(el.seed * 0.37 + 5.7) * 16)
    if (kind === 'marker') el.markerAlpha = clamp(this.prefs.markerAlpha, 0.05, 0.9)
    const real = this.realPressure(e)
    const startP = real ?? 0.7
    // 毛笔起笔藏锋：宽度从 0 起步，第一个采样点只留极小一截
    el.pressures = [this.prefs.penStrength > 0 ? (kind === 'brush' ? 0.05 : PEN_TAPER[0]) : 1]
    el.simulatePressure = real == null
    this.penState = { lastT: performance.now(), lastSpeed: 0, lastP: startP, lastAngle: NaN }
    this.brushState = kind === 'brush' ? createBrushState() : null
    this.rawSampleSeen = false
    this.interaction = { kind: 'create', element: el, start: [sceneX, sceneY], style: { ...this.style } }
    this.selectionRevealed = false
    this.animatedIds = new Set([el.id])
    this.beginIx(kind === 'brush' ? '毛笔' : kind === 'marker' ? '荧光笔' : '自由绘制', [el.id])
    this.scene.add(el)
    this.setSelection([el.id])
    // 书写期走墨迹层：不建离屏缓存、不重算整条轮廓
    this.renderer.beginInk(el.id)
    this.requestStaticRender()
  }

  private startTextCreation(sceneX: number, sceneY: number) {
    const style = { ...this.style }
    const el = newTextElement('', style, sceneX, sceneY)
    this.scene.add(el)
    this.setTool('selection')
    this.selectionRevealed = false
    this.setSelection([el.id])
    this.textEditBefore = null
    this.startTextEditing(el.id, true)
    this.animatedIds.add(el.id)
    this.requestStaticRender()
  }

  private startErase(sceneX: number, sceneY: number) {
    const before = snapshotOf(this.scene.elements, this.scene.elements.map((el) => el.id))
    this.interaction = { kind: 'erase', last: [sceneX, sceneY], ids: new Set(), before }
    this.eraseAt(sceneX, sceneY)
  }

  private startLaser(sceneX: number, sceneY: number) {
    const trail = {
      points: [[sceneX, sceneY]] as Point[],
      color: themeColor('#e03131', this.theme),
      alpha: 1,
    }
    this.laserTrails.push(trail)
    this.interaction = { kind: 'laser', trail }
    this.scheduleFrame()
  }

  private startLasso(sceneX: number, sceneY: number) {
    this.interaction = {
      kind: 'lasso',
      points: [[sceneX, sceneY]],
      base: [...this.selection],
    }
    this.requestRender()
  }

  /** 射线法：点是否落在多边形内 */
  private pointInPolygon(x: number, y: number, poly: Point[]): boolean {
    let inside = false
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i]
      const [xj, yj] = poly[j]
      const crosses = yi > y !== yj > y
      if (!crosses) continue
      const crossX = ((xj - xi) * (y - yi)) / (yj - yi || 1e-9) + xi
      if (x < crossX) inside = !inside
    }
    return inside
  }

  /** 套索松手：元素中心落在多边形内即被圈中（与矩形框选的「完全包住」规则互补） */
  private finishLasso(ix: Extract<Interaction, { kind: 'lasso' }>) {
    const ids = new Set<string>(ix.base)
    if (ix.points.length >= 3) {
      for (const el of this.scene.elements) {
        if (el.isDeleted) continue
        const c = elementCenter(el)
        if (!this.pointInPolygon(c[0], c[1], ix.points)) continue
        for (const id of this.expandGroupIds(el.id)) ids.add(id)
      }
    }
    this.selectionRevealed = true
    this.setSelection([...ids])
    this.requestStaticRender()
  }

  /** 命中包含该点的最上层框 */
  private frameAtPoint(x: number, y: number): PbElement | null {
    let hit: PbElement | null = null
    for (const el of this.scene.elements) {
      if (el.type !== 'frame' || el.isDeleted) continue
      if (x < el.x || y < el.y || x > el.x + el.width || y > el.y + el.height) continue
      hit = el
    }
    return hit
  }

  /** 按「元素中心落在哪个框内」维护 frameId，移出框外自动解除归属 */
  private syncFrameMembership(ids: Iterable<string>) {
    for (const id of ids) {
      const el = this.scene.get(id)
      if (!el || el.type === 'frame' || el.locked) continue
      const c = elementCenter(el)
      const frame = this.frameAtPoint(c[0], c[1])
      const next = frame ? frame.id : null
      if (el.frameId !== next) {
        el.frameId = next
        el.versionNonce = newVersionNonce()
      }
    }
  }

  /** 双击进框：视图缩放到框，进入框内模式（Esc 或双击框外退出） */
  enterFrame(id: string) {
    const frame = this.scene.get(id)
    if (!frame || frame.type !== 'frame') return
    this.activeFrameId = id
    this.selection.clear()
    this.hoverId = null
    this.fitBounds(getElementBounds(frame), 80)
    this.requestStaticRender()
    this.notify()
  }

  exitFrame() {
    if (!this.activeFrameId) return
    this.activeFrameId = null
    this.requestStaticRender()
    this.notify()
  }

  /** 油漆桶：有选中（或点中元素）时改填充属性，否则对闭合区域做扫描线泛洪 */
  private paintAt(sceneX: number, sceneY: number, sx: number, sy: number) {
    const color =
      this.style.backgroundColor === 'transparent' ? this.style.strokeColor : this.style.backgroundColor
    const targets = this.selection.size
      ? this.getSelected().filter((el) => !el.locked && el.type !== 'frame')
      : (() => {
          const hit = this.scene.hitTest(sceneX, sceneY, {
            threshold: HIT_TOLERANCE_PX / this.viewport.zoom,
          })
          return hit && hit.type !== 'frame' && !hit.locked ? [hit] : []
        })()
    if (targets.length) {
      this.change('填充颜色', targets.map((el) => el.id), () => {
        for (const el of targets) {
          el.backgroundColor = color
          el.fillStyle = this.style.fillStyle
          el.versionNonce = newVersionNonce()
        }
      })
      this.requestStaticRender()
      return
    }
    this.floodFill(sx, sy, color)
  }

  /** 对静止层做扫描线泛洪，把闭合区域填成一张位图元素（可撤销） */
  private floodFill(sx: number, sy: number, color: string) {
    const canvas = this.renderer.staticCanvas
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const dpr = this.renderer.dpr || 1
    const w = canvas.width
    const h = canvas.height
    const px = Math.round(sx * dpr)
    const py = Math.round(sy * dpr)
    if (px < 1 || py < 1 || px >= w - 1 || py >= h - 1) return
    const img = ctx.getImageData(0, 0, w, h)
    const data = img.data
    const seed = (py * w + px) * 4
    const sr = data[seed]
    const sg = data[seed + 1]
    const sb = data[seed + 2]
    const sa = data[seed + 3]
    const tol = 26
    const near = (i: number) =>
      Math.abs(data[i] - sr) <= tol &&
      Math.abs(data[i + 1] - sg) <= tol &&
      Math.abs(data[i + 2] - sb) <= tol &&
      Math.abs(data[i + 3] - sa) <= tol
    const visited = new Uint8Array(w * h)
    const mask = new Uint8Array(w * h)
    let minX = w
    let minY = h
    let maxX = -1
    let maxY = -1
    const queue: number[] = [py * w + px]
    while (queue.length) {
      const p = queue.pop()!
      if (visited[p]) continue
      const y = (p / w) | 0
      const x = p - y * w
      if (!near((y * w + x) * 4)) {
        visited[p] = 1
        continue
      }
      let x1 = x
      while (x1 > 0 && !visited[y * w + x1 - 1] && near((y * w + x1 - 1) * 4)) x1--
      let x2 = x
      while (x2 < w - 1 && !visited[y * w + x2 + 1] && near((y * w + x2 + 1) * 4)) x2++
      for (let xi = x1; xi <= x2; xi++) {
        const q = y * w + xi
        visited[q] = 1
        mask[q] = 1
      }
      if (x1 < minX) minX = x1
      if (x2 > maxX) maxX = x2
      if (y < minY) minY = y
      if (y > maxY) maxY = y
      for (const ny of [y - 1, y + 1]) {
        if (ny < 0 || ny >= h) continue
        for (let xi = x1; xi <= x2; xi++) {
          const q = ny * w + xi
          if (!visited[q] && near((ny * w + xi) * 4)) queue.push(q)
        }
      }
    }
    if (maxX < minX || maxY < minY) return

    const bw = maxX - minX + 1
    const bh = maxY - minY + 1
    const out = document.createElement('canvas')
    out.width = bw
    out.height = bh
    const octx = out.getContext('2d')
    if (!octx) return
    const outImg = octx.createImageData(bw, bh)
    const [cr, cg, cb] = parseHexColor(color)
    const alpha = Math.round((Math.max(1, Math.min(100, this.style.opacity)) / 100) * 255)
    for (let y = 0; y < bh; y++) {
      for (let x = 0; x < bw; x++) {
        if (!mask[(y + minY) * w + (x + minX)]) continue
        const o = (y * bw + x) * 4
        outImg.data[o] = cr
        outImg.data[o + 1] = cg
        outImg.data[o + 2] = cb
        outImg.data[o + 3] = alpha
      }
    }
    octx.putImageData(outImg, 0, 0)
    const dataURL = out.toDataURL('image/png')
    const fileId = nanoid('file-')
    this.scene.files[fileId] = { id: fileId, mimeType: 'image/png', dataURL, created: Date.now() }
    const scale = this.viewport.zoom * dpr
    const x0 = minX / scale - this.viewport.scrollX
    const y0 = minY / scale - this.viewport.scrollY
    const el = newImageElement(fileId, x0, y0, bw / scale, bh / scale)
    this.change('油漆桶填充', [el.id], () => this.scene.add(el))
    this.renderer.clearCache()
    this.requestStaticRender()
  }

  /**
   * 原始指针采样（书写期）：一帧里设备上报的几个点全都在 getCoalescedEvents 里，
   * 按原始顺序逐个吃进来，中间点一个都不丢；吃到原始点后同一帧的 pointermove 只是
   * 它们的合并结果，不再重复处理。
   */
  private onPointerRaw = (e: PointerEvent) => {
    const ix = this.interaction
    if (!ix || ix.kind !== 'create' || ix.element.type !== 'freedraw') return
    this.rawSampleSeen = true
    const coalesced = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : []
    const samples = coalesced && coalesced.length ? coalesced : [e]
    for (const sample of samples) this.appendFreedrawSample(ix, sample)
  }

  /**
   * 单个原始采样点 → 笔迹。距离门槛压到 0.35 屏幕像素（原来 2px 会把慢速书写的点整段吞掉），
   * 笔宽/速度用采样点自己的时间戳算，合并点的时间分布是真实的。
   */
  private appendFreedrawSample(ix: Extract<Interaction, { kind: 'create' }>, e: PointerEvent) {
    const el = ix.element
    const [sx, sy] = this.screenFromEvent(e)
    const [sceneX, sceneY] = this.toScene(sx, sy)
    this.pointerScreen = [sx, sy]
    this.lastPointerScene = [sceneX, sceneY]
    const pts = el.points
    const last = pts[pts.length - 1]
    const dx = sceneX - (el.x + last[0])
    const dy = sceneY - (el.y + last[1])
    const sceneDist = Math.hypot(dx, dy)
    const isRaw = e.type === 'pointerrawupdate'
    if (sceneDist * this.viewport.zoom < (isRaw ? 0.35 : 1)) return
    const stamp = Number.isFinite(e.timeStamp) ? e.timeStamp : performance.now()
    const state = this.penState ?? { lastT: stamp - 16, lastSpeed: 0, lastP: 0.7, lastAngle: Number.NaN }
    const dt = Math.max(0.5, stamp - state.lastT)
    const angle = Math.atan2(dy, dx)
    const realP = this.realPressure(e)
    const kind = el.strokeKind ?? 'pen'
    let tapered: number
    if (kind === 'brush' && this.brushState) {
      // 毛笔：速度 + 方向变化率双通道 → 三次样条笔宽包络（含起笔藏锋）
      tapered = stepBrush(this.brushState, {
        dist: sceneDist,
        dt,
        angle,
        pressure: realP,
        strength: clamp(this.prefs.penStrength, 0, 100) / 100,
        hideLength: el.strokeWidth * 0.9 + 1.2,
      })
    } else if (kind === 'marker') {
      // 荧光笔：等宽；整层 alpha 由墨迹层 / 离屏层负责
      tapered = 1
    } else {
      const { factor, p } = this.penFactor(sceneDist, dt, realP, state.lastP, angle)
      // 起笔渐细：直接写进 pressures，墨迹层与最终静止层用的是同一批宽度，抬笔前后不会跳变
      tapered = this.prefs.penStrength > 0 && pts.length < PEN_TAPER.length ? factor * PEN_TAPER[pts.length] : factor
      state.lastP = p
    }
    appendFreedrawPoint(el, [sceneX, sceneY], tapered)
    this.penState = { lastT: stamp, lastSpeed: sceneDist / dt, lastP: state.lastP, lastAngle: angle }
    this.renderer.inkTip = this.predictTip(sceneDist * this.viewport.zoom, dt, angle)
    el.versionNonce = newVersionNonce()
    this.scene.touch()
    this.requestRender()
  }

  /**
   * 轻量笔尖预测：按最近一段的速度把笔尖往外推一点点（≤3 屏幕像素）。
   * 快速移动时下一帧的真实墨迹会盖过预测点，不会留下尖刺；只有停笔瞬间会多出极短一截，
   * 抬笔定型时自然消失。作用只是把感知延迟补回来一帧。
   */
  private predictTip(screenDist: number, dt: number, angle: number): Point | null {
    const speed = screenDist / dt // 屏幕像素 / 毫秒
    if (!(speed > 0.3)) return null
    const lead = Math.min(speed * PEN_PREDICT_MS, 3) / this.viewport.zoom
    if (lead < 0.2) return null
    const [x, y] = this.lastPointerScene
    return [x + Math.cos(angle) * lead, y + Math.sin(angle) * lead]
  }

  private onPointerMove = (e: PointerEvent) => {
    const [sx, sy] = this.screenFromEvent(e)
    const [sceneX, sceneY] = this.toScene(sx, sy)
    this.pointerScreen = [sx, sy]
    this.lastPointerScene = [sceneX, sceneY]
    const ix = this.interaction

    if (!ix) {
      // 悬停高亮
      if (this.tool === 'selection' && !this.readOnly && !this.editingTextId) {
        const hit = this.scene.hitTest(sceneX, sceneY, {
          threshold: HIT_TOLERANCE_PX / this.viewport.zoom,
        })
        const id = hit?.id ?? null
        if (id !== this.hoverId) {
          this.hoverId = id
          this.requestRender()
        }
        // 控制点光标
        const selected = this.getSelected()
        if (this.selectionFrameVisible(selected)) {
          const frame = getSelectionFrame(selected)
          if (frame) {
            const handle = hitTestHandle(frame, sx, sy, this.viewport)
            if (handle === 'rotation') this.container.style.cursor = 'grab'
            else if (handle) this.container.style.cursor = this.handleCursor(handle, frame.angle)
            else this.container.style.cursor = id ? 'move' : 'default'
          }
        } else {
          this.container.style.cursor = id ? 'move' : 'default'
        }
      } else if (this.tool === 'eraser') {
        this.requestRender()
      }
      return
    }

    switch (ix.kind) {
      case 'pan': {
        const dx = (sx - ix.startScreen[0]) / this.viewport.zoom
        const dy = (sy - ix.startScreen[1]) / this.viewport.zoom
        this.viewport.scrollX = ix.startScroll.scrollX + dx
        this.viewport.scrollY = ix.startScroll.scrollY + dy
        this.requestStaticRender()
        this.syncTextEditor()
        break
      }
      case 'drag': {
        this.updateDrag(ix, sceneX, sceneY, e)
        break
      }
      case 'resize': {
        this.updateResize(ix, sceneX, sceneY, e.shiftKey)
        break
      }
      case 'rotate': {
        this.updateRotate(ix, sceneX, sceneY, e.shiftKey)
        break
      }
      case 'create': {
        // 自由笔：原始点已经覆盖这一帧的移动，pointermove 不再重复追加
        if (ix.element.type === 'freedraw') {
          if (!this.rawSampleSeen) this.appendFreedrawSample(ix, e)
          break
        }
        this.updateCreate(ix, sceneX, sceneY, e.shiftKey, e.altKey)
        break
      }
      case 'marquee': {
        ix.current = [sceneX, sceneY]
        const rect = {
          minX: Math.min(ix.start[0], sceneX),
          minY: Math.min(ix.start[1], sceneY),
          maxX: Math.max(ix.start[0], sceneX),
          maxY: Math.max(ix.start[1], sceneY),
        }
        // 框选：只有完全包住元素才选中（相交不算）
        const hits = this.scene.getElementsInRect(rect, true)
        const ids = new Set(ix.base)
        for (const el of hits) {
          for (const id of this.expandGroupIds(el.id)) ids.add(id)
        }
        this.selection = ids
        this.requestRender()
        this.notify()
        break
      }
      case 'erase': {
        ix.last = [sceneX, sceneY]
        this.eraseAt(sceneX, sceneY)
        break
      }
      case 'laser': {
        if (ix.trail.points.length < 3000) ix.trail.points.push([sceneX, sceneY])
        this.scheduleFrame()
        break
      }
      case 'lasso': {
        const pts = ix.points
        const last = pts[pts.length - 1]
        // 抽稀，避免手抖产生过多点
        if (!last || Math.hypot(sceneX - last[0], sceneY - last[1]) * this.viewport.zoom > 2) {
          if (pts.length < 4000) pts.push([sceneX, sceneY])
        }
        this.requestRender()
        break
      }
    }
  }

  private handleCursor(handle: HandleType, angle: number) {
    if (handle === 'rotation') return 'grab'
    const base: Record<string, number> = { n: 0, ne: 45, e: 90, se: 135, s: 180, sw: 225, w: 270, nw: 315 }
    const deg = (base[handle] + (angle * 180) / Math.PI + 720) % 360
    const cursors = ['ns-resize', 'nesw-resize', 'ew-resize', 'nwse-resize']
    return cursors[Math.round(deg / 45) % 4]
  }

  private updateDrag(ix: Extract<Interaction, { kind: 'drag' }>, sceneX: number, sceneY: number, e: PointerEvent) {
    let dx = sceneX - ix.start[0]
    let dy = sceneY - ix.start[1]
    if (!ix.moved && Math.hypot(dx, dy) * this.viewport.zoom > 1) ix.moved = true
    if (e.shiftKey) {
      if (Math.abs(dx) > Math.abs(dy)) dy = 0
      else dx = 0
    }

    let snapLines: SnapLine[] = []
    this.rawSnapLines = []
    // 拖拽时按住 Alt 临时关闭吸附（不必进设置）
    if (this.prefs.snap.enabled && !e.altKey) {
      const moving: Bounds = {
        minX: ix.startBounds.minX + dx,
        minY: ix.startBounds.minY + dy,
        maxX: ix.startBounds.maxX + dx,
        maxY: ix.startBounds.maxY + dy,
      }
      const movingIds = new Set(ix.originals.map((o) => o.id))
      const viewBounds = {
        minX: -this.viewport.scrollX - 200,
        minY: -this.viewport.scrollY - 200,
        maxX: -this.viewport.scrollX + this.renderer.width / this.viewport.zoom + 200,
        maxY: -this.viewport.scrollY + this.renderer.height / this.viewport.zoom + 200,
      }
      const others = this.scene
        .getElementsInBounds(viewBounds)
        .filter((el) => !movingIds.has(el.id))
        .map((el) => ({ id: el.id, bounds: getElementBounds(el) }))
      const snap = computeSnapping(moving, others, this.viewport.zoom, {
        threshold: this.prefs.snap.threshold,
        objectSnap: this.prefs.snap.objectSnap,
        gridSnap: this.prefs.snap.gridSnap,
        equalSpacing: this.prefs.snap.equalSpacing,
        gridSize: this.prefs.gridDensity,
      })
      dx += snap.dx
      dy += snap.dy
      snapLines = snap.lines
      this.rawSnapLines = snap.lines
      // 不画线也要有反馈：被对齐的元素浅色高亮一下
      this.snapFlash = snap.hitIds.length ? { ids: snap.hitIds, at: performance.now() } : null
    } else {
      this.snapFlash = null
    }
    this.overlay.snapLines = snapLines

    for (const orig of ix.originals) {
      const el = this.scene.get(orig.id)
      if (!el || el.locked) continue
      el.x = orig.x + dx
      el.y = orig.y + dy
      el.versionNonce = newVersionNonce()
    }
    const movedIds = new Set(ix.originals.map((o) => o.id))
    for (const id of this.refreshArrowsFor(movedIds)) this.animatedIds.add(id)
    this.scene.touch()
    this.requestRender()
  }

  private updateResize(
    ix: Extract<Interaction, { kind: 'resize' }>,
    sceneX: number,
    sceneY: number,
    shiftKey: boolean,
  ) {
    // 图片：拖角手柄默认等比缩放（Shift 临时改为自由缩放）；其它元素：Shift 才等比
    const corner = ix.handle.length === 2
    const singleImage = ix.originals.length === 1 && ix.originals[0].type === 'image'
    const keepAspect = singleImage && corner ? !shiftKey : shiftKey
    const local = sceneToFrameLocal(ix.frame, sceneX, sceneY)
    const newFrame = resizedFrame(ix.frame, ix.handle, local.x, local.y, keepAspect)
    this.applyResize(ix.frame, newFrame, ix.originals)
  }

  private applyResize(frame: SelectionFrame, newFrame: SelectionFrame, originals: PbElement[]) {
    const sx = frame.width === 0 ? 1 : newFrame.width / frame.width
    const sy = frame.height === 0 ? 1 : newFrame.height / frame.height
    const single = originals.length === 1
    const rotated = Math.abs(originals[0]?.angle ?? 0) > 0.0001

    for (const orig of originals) {
      const el = this.scene.get(orig.id)
      if (!el || el.locked) continue

      if (single && el.type === 'text') {
        const newWidth = Math.max(orig.width * sx, 12)
        const origin = frameLocalToScene(frame, newFrame.x, newFrame.y)
        el.x = origin.x
        el.y = origin.y
        applyTextLayout(el, newWidth)
        el.versionNonce = newVersionNonce()
        continue
      }

      if (single && rotated) {
        const newCenter = frameLocalToScene(
          frame,
          newFrame.x + newFrame.width / 2,
          newFrame.y + newFrame.height / 2,
        )
        if (el.type === 'line' || el.type === 'arrow' || el.type === 'freedraw') {
          el.x = orig.x
          el.y = orig.y
          el.points = orig.points.map(([px, py]) => {
            const sp = frameLocalToScene(frame, px * sx, py * sy)
            return [sp.x - orig.x, sp.y - orig.y] as Point
          })
          normalizeLinearElement(el)
        } else {
          el.width = newFrame.width
          el.height = newFrame.height
          el.x = newCenter.x - el.width / 2
          el.y = newCenter.y - el.height / 2
        }
        el.versionNonce = newVersionNonce()
        continue
      }

      // 轴对齐：按帧局部坐标等比缩放
      const lx = (orig.x - frame.x) * sx
      const ly = (orig.y - frame.y) * sy
      const pos = frameLocalToScene(frame, lx, ly)
      el.x = pos.x
      el.y = pos.y
      if (el.type === 'text') {
        el.width = Math.max(orig.width * sx, 12)
        applyTextLayout(el, el.width)
      } else if (el.type === 'line' || el.type === 'arrow' || el.type === 'freedraw') {
        el.points = orig.points.map(([px, py]) => [px * sx, py * sy] as Point)
        normalizeLinearElement(el)
      } else {
        el.width = Math.max(orig.width * sx, 1)
        el.height = Math.max(orig.height * sy, 1)
      }
      el.versionNonce = newVersionNonce()
    }
    const ids = new Set(originals.map((o) => o.id))
    for (const id of this.refreshArrowsFor(ids)) this.animatedIds.add(id)
    this.scene.touch()
    this.requestRender()
  }

  private updateRotate(
    ix: Extract<Interaction, { kind: 'rotate' }>,
    sceneX: number,
    sceneY: number,
    snap: boolean,
  ) {
    const pointerAngle = Math.atan2(sceneY - ix.center[1], sceneX - ix.center[0])
    let delta = pointerAngle - ix.startPointerAngle
    if (ix.originals.length === 1) {
      const orig = ix.originals[0]
      let angle = orig.angle + delta
      if (snap) angle = snapAngle(angle)
      const el = this.scene.get(orig.id)
      if (el && !el.locked) {
        el.angle = angle
        el.versionNonce = newVersionNonce()
      }
    } else {
      if (snap) delta = snapAngle(delta)
      for (const orig of ix.originals) {
        const el = this.scene.get(orig.id)
        if (!el || el.locked) continue
        const ec = elementCenter(orig)
        const cos = Math.cos(delta)
        const sin = Math.sin(delta)
        const dx = ec[0] - ix.center[0]
        const dy = ec[1] - ix.center[1]
        const nx = ix.center[0] + dx * cos - dy * sin
        const ny = ix.center[1] + dx * sin + dy * cos
        el.angle = orig.angle + delta
        el.x = nx - orig.width / 2
        el.y = ny - orig.height / 2
        el.versionNonce = newVersionNonce()
      }
    }
    const ids = new Set(ix.originals.map((o) => o.id))
    for (const id of this.refreshArrowsFor(ids)) this.animatedIds.add(id)
    this.scene.touch()
    this.requestRender()
  }

  /** 真实压感（数位板 / 触屏笔）；鼠标返回 null，改用速度模拟 */
  private realPressure(e: PointerEvent): number | null {
    if (e.pointerType === 'mouse') return null
    if (e.pressure > 0 && Math.abs(e.pressure - 0.5) > 1e-6) return e.pressure
    return null
  }

  /**
   * 单点笔宽系数：慢则粗、快则细，方向突变处收细（像抬笔）；
   * 有真实压感时优先用真实 pressure。0 强度时恒为 1（等宽）。
   */
  private penFactor(dist: number, dt: number, realP: number | null, prevP: number, angle: number) {
    const strength = clamp(this.prefs.penStrength, 0, 100) / 100
    if (strength <= 0) return { factor: 1, p: 0.7, angle }
    let p: number
    if (realP != null) {
      p = clamp(realP, 0.05, 1)
    } else {
      const speed = dist / Math.max(dt, 1) // 场景单位 / 毫秒
      // 5 px/ms 以上算「快」（约 5000px/s），避免正常手速直接压到最细
      const target = clamp(1 - speed / 5, 0.05, 1)
      p = prevP * 0.3 + target * 0.7
      const prevAngle = this.penState?.lastAngle ?? Number.NaN
      if (Number.isFinite(prevAngle)) {
        const diff = Math.abs(angle - prevAngle) % (Math.PI * 2)
        const turn = diff > Math.PI ? Math.PI * 2 - diff : diff
        p *= 1 - 0.3 * clamp(turn / Math.PI, 0, 1)
      }
    }
    const base = 0.35 + 1.15 * p // 0.35（最快）..1.5（最慢）
    return { factor: 1 + (base - 1) * strength, p, angle }
  }

  /** 收笔：普通笔渐细（起笔那三点在采样时已按同一条曲线写入）；毛笔沿速度方向出锋 */
  private taperFreedraw(el: PbElement) {
    const kind = el.strokeKind ?? 'pen'
    if (kind === 'marker') {
      this.brushState = null
      return
    }
    if (kind === 'brush') {
      this.brushExit(el)
      this.brushState = null
      return
    }
    if (this.prefs.penStrength <= 0) return
    const p = el.pressures
    if (!p || p.length !== el.points.length || p.length < 4) return
    for (let i = 0; i < PEN_TAPER.length; i++) {
      p[p.length - 1 - i] *= PEN_TAPER[i]
    }
  }

  /**
   * 毛笔收笔出锋：沿最后一段方向按抬笔速度往外延伸一小截，宽度渐尖到 0。
   * 延伸点同样走 appendFreedrawPoint，包围盒与 pressures 长度自动一致。
   */
  private brushExit(el: PbElement) {
    const st = this.brushState
    const pts = el.points
    const n = pts.length
    if (!st || n < 2 || this.prefs.penStrength <= 0) return
    const p = el.pressures
    if (!p || p.length !== n) return
    const last = pts[n - 1]
    const prev = pts[n - 2]
    let dx = last[0] - prev[0]
    let dy = last[1] - prev[1]
    const seg = Math.hypot(dx, dy)
    if (seg < 1e-6) return
    dx /= seg
    dy /= seg
    // 出锋长度跟抬笔速度走：越快越尖越长，但不超过一个笔宽
    const len = clamp(st.speed * 26, 1.5, Math.max(2, el.strokeWidth * 1.1))
    const tip = p[n - 1]
    const decay = [0.55, 0.26, 0.07]
    let cx = el.x + last[0]
    let cy = el.y + last[1]
    for (let i = 0; i < decay.length; i++) {
      cx += (dx * len) / decay.length
      cy += (dy * len) / decay.length
      appendFreedrawPoint(el, [cx, cy], tip * decay[i])
    }
  }

  private updateCreate(
    ix: Extract<Interaction, { kind: 'create' }>,
    sceneX: number,
    sceneY: number,
    keepRatio: boolean,
    fromCenter: boolean,
  ) {
    const el = ix.element
    const type = el.type
    if (type === 'line' || type === 'arrow') {
      let tx = sceneX
      let ty = sceneY
      if (keepRatio) {
        const angle = Math.atan2(ty - ix.start[1], tx - ix.start[0])
        const snapped = snapAngle(angle)
        const len = Math.hypot(tx - ix.start[0], ty - ix.start[1])
        tx = ix.start[0] + Math.cos(snapped) * len
        ty = ix.start[1] + Math.sin(snapped) * len
      }
      if (el.points.length < 2) el.points.push([0, 0])
      const absFrom = this.sceneAbsoluteFirstPoint(el)
      el.points[el.points.length - 1] = [tx - el.x, ty - el.y]
      void absFrom
      normalizeLinearElement(el)
      el.versionNonce = newVersionNonce()
      this.scene.touch()
      this.requestRender()
      return
    }

    const [sx0, sy0] = ix.start
    let x = sx0
    let y = sy0
    let w = sceneX - sx0
    let h = sceneY - sy0
    if (keepRatio) {
      const size = Math.max(Math.abs(w), Math.abs(h))
      w = Math.sign(w || 1) * size
      h = Math.sign(h || 1) * size
    }
    if (fromCenter) {
      x = sx0 - Math.abs(w)
      y = sy0 - Math.abs(h)
      w = Math.abs(w) * 2
      h = Math.abs(h) * 2
    } else {
      if (w < 0) {
        x = sx0 + w
        w = -w
      }
      if (h < 0) {
        y = sy0 + h
        h = -h
      }
    }
    el.x = x
    el.y = y
    el.width = w
    el.height = h
    el.versionNonce = newVersionNonce()
    this.scene.touch()
    this.requestRender()
  }

  private sceneAbsoluteFirstPoint(el: PbElement): Point {
    const first = el.points[0]
    return [el.x + first[0], el.y + first[1]]
  }

  private onPointerUp = (e: PointerEvent) => {
    try {
      this.container.releasePointerCapture(e.pointerId)
    } catch {
      /* ignore */
    }
    const ix = this.interaction
    this.interaction = null
    this.overlay.snapLines = []; this.rawSnapLines = []
    this.container.style.cursor = this.readOnly
      ? 'grab'
      : this.spaceDown || this.tool === 'hand'
        ? 'grab'
        : this.tool === 'selection'
          ? 'default'
          : this.tool === 'text'
            ? 'text'
            : this.tool === 'eraser'
              ? 'cell'
              : 'crosshair'
    if (!ix) return

    switch (ix.kind) {
      case 'pan':
        this.notify()
        this.scheduleAutosave()
        break
      case 'drag':
      case 'resize':
      case 'rotate': {
        // 只是点了一下（没有实际位移）就不写历史
        const noop = ix.kind === 'drag' && !ix.moved
        if (noop) {
          this.ix = null
          this.animatedIds.clear()
          this.requestStaticRender()
          break
        }
        const movingIds = new Set(ix.originals.map((o) => o.id))
        // 松手时才重新判断箭头吸附
        const affected = this.refreshArrowsFor(movingIds, true)
        for (const id of affected) this.animatedIds.add(id)
        this.scene.touch()
        this.commitIx()
        // 拖进/拖出框时更新归属
        if (ix.kind === 'drag') this.syncFrameMembership([...movingIds])
        this.animatedIds.clear()
        this.requestStaticRender()
        break
      }
      case 'create': {
        this.finalizeCreate(ix)
        break
      }
      case 'marquee': {
        this.notify()
        this.requestRender()
        break
      }
      case 'erase': {
        if (ix.ids.size) {
          const after = snapshotOf(this.scene.elements, [...ix.ids])
          const allIds = new Set([...ix.before.map((s) => s.element.id), ...after.map((s) => s.element.id)])
          const beforeSnaps = ix.before.filter((s) => allIds.has(s.element.id))
          this.history.push({
            label: '橡皮擦除',
            before: beforeSnaps,
            after,
            selectionBefore: [],
            selectionAfter: [...this.selection],
          })
          this.afterChange()
        }
        break
      }
      case 'laser': {
        this.scheduleFrame()
        break
      }
      case 'lasso': {
        this.finishLasso(ix)
        break
      }
    }
  }

  private finalizeCreate(ix: Extract<Interaction, { kind: 'create' }>) {
    const el = ix.element
    const exists = this.scene.has(el.id)
    const tiny =
      (el.type === 'rectangle' || el.type === 'ellipse' || el.type === 'diamond' || el.type === 'frame') &&
      (el.width < 3 || el.height < 3)
    const linear = el.type === 'line' || el.type === 'arrow'

    if (!exists) {
      this.renderer.endInk()
      this.animatedIds.clear()
      return
    }

    if (tiny) {
      this.renderer.endInk()
      this.scene.remove([el.id])
      this.selection.delete(el.id)
      this.animatedIds.delete(el.id)
      this.ix = null
      this.afterChange()
      this.afterCreateToolReset()
      return
    }

    if (linear) {
      const pts = el.points
      const dist = Math.hypot(pts[pts.length - 1][0] - pts[0][0], pts[pts.length - 1][1] - pts[0][1])
      if (dist * this.viewport.zoom < 4) {
        // 单击模式：进入多段线绘制（历史事务保持打开，直到用户回车/双击结束）
        this.animatedIds.delete(el.id)
        this.pendingLinearId = el.id
        this.requestStaticRender()
        return
      }
      // 绑定端点
      this.bindArrowEnds(el)
    }

    if (el.type === 'freedraw') {
      // 抬笔：清掉墨迹层，整条轮廓一次性算出来冻结进静止层（同一帧完成，不会闪）
      this.renderer.endInk()
      this.taperFreedraw(el)
      el.versionNonce = newVersionNonce()
    }
    // 新建元素落在哪个框里就归属哪个框
    this.syncFrameMembership([el.id])
    this.commitIx()
    this.animatedIds.clear()
    this.requestStaticRender()
    this.afterCreateToolReset()
  }

  /** 画完一个图形后的工具归属：粘滞工具开启则保持当前工具，可连续画同类图形 */
  private afterCreateToolReset() {
    if (this.prefs.stickyTool) {
      this.notify()
      return
    }
    this.setTool('selection')
  }

  private bindArrowEnds(el: PbElement) {
    if (el.type !== 'arrow') return
    const pts = el.points
    const firstAbs: Point = [el.x + pts[0][0], el.y + pts[0][1]]
    const lastAbs: Point = [el.x + pts[pts.length - 1][0], el.y + pts[pts.length - 1][1]]
    const threshold = 16 / this.viewport.zoom
    const others = this.scene.elements.filter((e) => e.id !== el.id)
    const startTarget = findBindingCandidate(others, el, firstAbs[0], firstAbs[1], threshold)
    if (startTarget) tryBindArrowEndpoint(el, 'start', startTarget, this.scene)
    const endTarget = findBindingCandidate(others, el, lastAbs[0], lastAbs[1], threshold)
    if (endTarget) tryBindArrowEndpoint(el, 'end', endTarget, this.scene)
    updateArrowFromBindings(el, this.scene)
  }

  private updateBindingForMovingArrow(el: PbElement) {
    if (el.type !== 'arrow' && el.type !== 'line') return
    const pts = el.points
    const firstAbs: Point = [el.x + pts[0][0], el.y + pts[0][1]]
    const lastAbs: Point = [el.x + pts[pts.length - 1][0], el.y + pts[pts.length - 1][1]]
    const threshold = 16 / this.viewport.zoom
    const others = this.scene.elements.filter((e) => e.id !== el.id)
    const startTarget = findBindingCandidate(others, el, firstAbs[0], firstAbs[1], threshold)
    tryBindArrowEndpoint(el, 'start', startTarget, this.scene)
    const endTarget = findBindingCandidate(others, el, lastAbs[0], lastAbs[1], threshold)
    tryBindArrowEndpoint(el, 'end', endTarget, this.scene)
  }

  /** 元素变动后刷新依赖它的箭头，返回受影响的箭头 id */
  private refreshArrowsFor(ids: Set<string>, rebind = false): string[] {
    if (!ids.size) return []
    const affected: string[] = []
    for (const el of this.scene.elements) {
      if (el.type !== 'arrow' && el.type !== 'line') continue
      if (ids.has(el.id)) {
        if (rebind) {
          this.updateBindingForMovingArrow(el)
          updateArrowFromBindings(el, this.scene)
          el.versionNonce = newVersionNonce()
        }
        affected.push(el.id)
        continue
      }
      const s = el.startBinding?.elementId
      const e = el.endBinding?.elementId
      if ((s && ids.has(s)) || (e && ids.has(e))) {
        updateArrowFromBindings(el, this.scene)
        el.versionNonce = newVersionNonce()
        affected.push(el.id)
      }
    }
    return affected
  }

  private eraseAt(sceneX: number, sceneY: number) {
    const radius = this.prefs.eraserSize / this.viewport.zoom
    if (this.eraserMode === 'element') {
      const hits = this.scene.hitTestAll(sceneX, sceneY, radius)
      if (!hits.length) return
      const ids = hits.map((el) => el.id)
      const ix = this.interaction
      if (ix?.kind === 'erase') ids.forEach((id) => ix.ids.add(id))
      detachArrowsFrom(this.scene.elements, new Set(ids))
      this.scene.remove(ids)
      for (const id of ids) this.selection.delete(id)
      this.scene.touch()
      this.requestStaticRender()
      return
    }

    // 笔迹擦除：只处理 freedraw
    const targets = this.scene.elements.filter(
      (el) => el.type === 'freedraw' && boundsContainPoint(getElementBounds(el, radius), sceneX, sceneY),
    )
    const ix = this.interaction
    let changed = false
    for (const el of targets) {
      const origX = el.x
      const origY = el.y
      const pieces: Point[][] = []
      let currentPiece: Point[] = []
      for (const [px, py] of el.points) {
        const absX = origX + px
        const absY = origY + py
        const d = Math.hypot(absX - sceneX, absY - sceneY)
        if (d <= radius) {
          if (currentPiece.length > 1) pieces.push(currentPiece)
          currentPiece = []
        } else {
          currentPiece.push([px, py])
        }
      }
      if (currentPiece.length > 1) pieces.push(currentPiece)
      const originalCount = el.points.length
      const kept = pieces.reduce((sum, p) => sum + p.length, 0)
      if (kept === originalCount) continue
      changed = true
      if (ix?.kind === 'erase') ix.ids.add(el.id)
      if (!pieces.length) {
        this.scene.remove([el.id])
        continue
      }
      el.x = origX
      el.y = origY
      el.points = pieces[0]
      normalizeLinearElement(el)
      el.versionNonce = newVersionNonce()
      // 剩余片段作为新元素（同一笔迹被擦断的情况）
      for (let i = 1; i < pieces.length; i++) {
        const copy = duplicateElement(el, 0, 0)
        copy.x = origX
        copy.y = origY
        copy.points = pieces[i]
        normalizeLinearElement(copy)
        this.scene.add(copy)
        if (ix?.kind === 'erase') ix.ids.add(copy.id)
      }
    }
    if (changed) {
      this.scene.touch()
      this.requestStaticRender()
    }
  }

  private onDoubleClick = (e: MouseEvent) => {
    if (this.readOnly) return
    const [sx, sy] = this.screenFromEvent(e)
    const [sceneX, sceneY] = this.toScene(sx, sy)
    if (this.pendingLinearId) {
      this.finishPendingLinear(true)
      return
    }
    if (this.tool !== 'selection') {
      if (this.tool === 'text') return
    }
    const hit = this.scene.hitTest(sceneX, sceneY, {
      threshold: HIT_TOLERANCE_PX / this.viewport.zoom,
    })
    if (hit) {
      if (hit.type === 'text') {
        this.startTextEditing(hit.id, false)
      } else if (hit.type === 'frame') {
        // 双击标题改名字，双击框体进入框内
        const frameLocalY = sceneY - hit.y
        if (frameLocalY < 0) {
          const name = window.prompt('画板名称', hit.name ?? '画板')
          if (name != null) {
            this.change('重命名画板', [hit.id], () => {
              hit.name = name || '画板'
              hit.versionNonce = newVersionNonce()
            })
          }
        } else {
          this.enterFrame(hit.id)
        }
      }
      return
    }
    // 空白处双击：先看是不是落在某个框内（框体本身不参与命中，这里按几何判定进框）
    const insideFrame = this.frameAtPoint(sceneX, sceneY)
    if (insideFrame) {
      this.enterFrame(insideFrame.id)
      return
    }
    // 空白处双击 → 新建文本
    const style = { ...this.style }
    const el = newTextElement('', style, sceneX, sceneY)
    this.scene.add(el)
    this.setSelection([el.id])
    this.textEditBefore = null
    this.startTextEditing(el.id, true)
    this.requestStaticRender()
  }

  private finishPendingLinear(commit: boolean) {
    const id = this.pendingLinearId
    if (!id) return
    this.pendingLinearId = null
    const el = this.scene.get(id)
    if (!el) {
      this.ix = null
      return
    }
    if (!commit) {
      this.scene.remove([id])
      this.selection.delete(id)
      this.animatedIds.delete(id)
      this.ix = null
      this.afterChange()
      return
    }
    this.bindArrowEnds(el)
    this.animatedIds.delete(id)
    this.commitIx()
    this.afterChange()
  }

  /* -------------------------------- 键盘 ---------------------------------- */

  private onKeyUp = (e: KeyboardEvent) => {
    if (e.code === 'Space') {
      this.spaceDown = false
      this.updateCursor()
    }
  }

  private onKeyDown = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return
    }
    const mod = e.ctrlKey || e.metaKey
    const key = e.key
    const lower = key.toLowerCase()

    if (e.code === 'Space' && !mod) {
      e.preventDefault()
      this.spaceDown = true
      this.updateCursor()
      return
    }

    if (mod) {
      switch (lower) {
        case 'z':
          e.preventDefault()
          if (e.shiftKey) this.redo()
          else this.undo()
          return
        case 'y':
          e.preventDefault()
          this.redo()
          return
        case 'c':
          e.preventDefault()
          this.copy()
          return
        case 'x':
          e.preventDefault()
          this.cut()
          return
        case 'v':
          e.preventDefault()
          void this.paste()
          return
        case 'd':
          e.preventDefault()
          this.duplicateSelection()
          return
        case 'a':
          e.preventDefault()
          this.selectAll()
          return
        case 'g':
          e.preventDefault()
          if (e.shiftKey) this.ungroupSelection()
          else this.groupSelection()
          return
        case 'l':
          if (e.shiftKey) {
            e.preventDefault()
            this.toggleLockSelection()
            return
          }
          break
        case 's':
          e.preventDefault()
          if (e.shiftKey) this.onRequestUI?.({ type: 'export' })
          else void this.saveFile()
          return
        case 'o':
          e.preventDefault()
          void this.openFile()
          return
        case 'e':
          if (e.shiftKey) {
            e.preventDefault()
            this.onRequestUI?.({ type: 'export' })
            return
          }
          break
        case 'k':
          e.preventDefault()
          this.onRequestUI?.({ type: 'commandPalette' })
          return
        case '/':
          e.preventDefault()
          this.onRequestUI?.({ type: 'commandPalette' })
          return
        case ',':
          e.preventDefault()
          this.onRequestUI?.({ type: 'prefs' })
          return
        case 'p':
          if (e.shiftKey) {
            e.preventDefault()
            this.toggleStylePanel()
            return
          }
          break
        case '0':
          e.preventDefault()
          this.resetZoom()
          return
        case '=':
        case '+':
          e.preventDefault()
          this.zoomIn()
          return
        case '-':
          e.preventDefault()
          this.zoomOut()
          return
        case "'":
          e.preventDefault()
          this.cyclePattern()
          return
        case '[':
          e.preventDefault()
          if (e.shiftKey) this.sendToBack()
          else this.sendBackward()
          return
        case ']':
          e.preventDefault()
          if (e.shiftKey) this.bringToFront()
          else this.bringForward()
          return
        default:
          break
      }
      return
    }

    if (e.key === 'Shift') return
    if (e.shiftKey && (e.code === 'Digit1' || e.code === 'Digit2')) {
      e.preventDefault()
      if (e.code === 'Digit1') this.zoomToFit()
      else this.zoomToSelection()
      return
    }

    // 数字键 1–9：常驻工具栏位（角标写的就是这个键）；0 由工具栏接管（更多工具浮层）
    if (!e.shiftKey && /^Digit[1-9]$/.test(e.code)) {
      const picked = pinnedToolAt(Number(e.code.slice(-1)))
      if (picked) {
        e.preventDefault()
        this.activateTool(picked)
        return
      }
    }

    switch (lower) {
      case 'v':
        this.activateTool('selection')
        return
      case 'h':
        this.activateTool('hand')
        return
      case 'r':
        this.activateTool('rectangle')
        return
      case 'o':
        this.activateTool('ellipse')
        return
      case 'd':
        this.activateTool('diamond')
        return
      case 'a':
        this.activateTool('arrow')
        return
      case 'l':
        this.activateTool('line')
        return
      case 'p':
        this.activateTool('freedraw')
        return
      case 'b':
        this.activateTool('brush')
        return
      case 'm':
        this.activateTool('marker')
        return
      case 'g':
        this.activateTool('bucket')
        return
      case 't':
        this.activateTool('text')
        return
      case 'e':
        this.activateTool('eraser')
        return
      case 'f':
        this.activateTool('frame')
        return
      case 'k':
        this.activateTool('laser')
        return
      case 'q':
        this.activateTool('lasso')
        return
      case 'i':
        void this.pickAndInsertImage()
        return
      case 'delete':
      case 'backspace':
        e.preventDefault()
        this.deleteSelection()
        return
      case 'escape':
        if (this.pendingLinearId) {
          this.finishPendingLinear(false)
          return
        }
        if (this.interaction) {
          // 书写中被 Esc 打断：墨迹层收掉，已落下的部分照样冻结进静止层
          this.renderer.endInk()
          if (this.interaction.kind === 'create' && this.interaction.element.type === 'freedraw') {
            this.taperFreedraw(this.interaction.element)
          }
          this.interaction = null
          this.animatedIds.clear()
          this.requestStaticRender()
          return
        }
        if (this.selection.size) {
          this.clearSelection()
          return
        }
        if (this.activeFrameId) {
          this.exitFrame()
          return
        }
        this.setTool('selection')
        return
      case 'enter': {
        if (this.pendingLinearId) {
          this.finishPendingLinear(true)
          return
        }
        const selected = this.getSelected()
        if (selected.length === 1 && selected[0].type === 'text') {
          this.startTextEditing(selected[0].id, false)
          return
        }
        return
      }
      case 'arrowleft':
      case 'arrowright':
      case 'arrowup':
      case 'arrowdown': {
        if (!this.selection.size) return
        e.preventDefault()
        const step = e.shiftKey ? 10 : 1
        const dx = lower === 'arrowleft' ? -step : lower === 'arrowright' ? step : 0
        const dy = lower === 'arrowup' ? -step : lower === 'arrowdown' ? step : 0
        const ids = [...this.selection]
        this.change(
          '移动',
          ids,
          () => {
            for (const el of this.getSelected()) {
              if (el.locked) continue
              el.x += dx
              el.y += dy
              el.versionNonce = newVersionNonce()
            }
            this.refreshArrowsFor(new Set(ids))
          },
          'nudge',
        )
        return
      }
      case '[':
        this.sendBackward()
        return
      case ']':
        this.bringForward()
        return
      default:
        return
    }
  }

  /* ------------------------------ 文档与持久化 ----------------------------- */

  private buildAppState(): AppStateDoc {
    return {
      // 文档自带底色优先；否则把当前主题底色写进文件，保证别人打开时观感一致
      viewBackgroundColor:
        this.docBackground ??
        (this.theme === 'dark' ? this.prefs.backgroundDark : this.prefs.backgroundLight),
      gridSize: 20,
      scrollX: this.viewport.scrollX,
      scrollY: this.viewport.scrollY,
      zoom: this.viewport.zoom,
      selectedIds: [...this.selection],
      theme: this.theme,
      tool: this.tool,
      gridPattern: this.prefs.pattern,
      gridDensity: this.prefs.gridDensity,
    }
  }

  document() {
    return sceneToDocument(this.scene, this.buildAppState())
  }

  newDocument() {
    this.closeTextEditor()
    this.scene.clear()
    this.history.clear()
    this.selection.clear()
    this.viewport = { scrollX: 0, scrollY: 0, zoom: 1 }
    this.docBackground = null
    this.selectionRevealed = false
    this.animatedIds.clear()
    this.afterChange()
  }

  loadDocument(
    parsed: ParsedDocument,
    options: { resetViewport?: boolean; restoreSession?: boolean } = {},
  ) {
    this.closeTextEditor()
    this.scene.replaceAll(parsed.elements, parsed.files)
    this.selection.clear()
    this.selectionRevealed = false
    this.animatedIds.clear()
    this.history.clear()
    this.renderer.clearCache()
    const app = parsed.appState
    if (options.resetViewport !== false && app.zoom) {
      this.viewport = {
        scrollX: app.scrollX ?? 0,
        scrollY: app.scrollY ?? 0,
        zoom: clamp(app.zoom, MIN_ZOOM, MAX_ZOOM),
      }
    } else {
      this.zoomToFit()
    }
    if (app.theme === 'dark' || app.theme === 'light') this.theme = app.theme
    // 文件自带底色原样保留（例如高数 A 的米黄 #fffce8），与主题默认色相同时也视为跟随主题
    const fileBg = typeof app.viewBackgroundColor === 'string' ? app.viewBackgroundColor : ''
    const themeDefaults = Object.values(THEME_DEFAULT_BACKGROUND).map((c) => c.toLowerCase())
    this.docBackground = fileBg && !themeDefaults.includes(fileBg.toLowerCase()) ? fileBg : null
    if (app.gridPattern) this.prefs = normalizePreferences({ ...this.prefs, pattern: app.gridPattern })
    if (typeof app.gridDensity === 'number') {
      this.prefs = normalizePreferences({ ...this.prefs, gridDensity: app.gridDensity })
    }
    // Excalidraw 原生网格：gridSize 是格距，gridStep 是「每隔几格加粗」
    if (!app.gridPattern && typeof app.gridModeEnabled === 'boolean') {
      const size = Number(app.gridSize)
      const bold = Number(app.gridStep)
      this.prefs = normalizePreferences({
        ...this.prefs,
        pattern: app.gridModeEnabled ? (Number.isFinite(bold) && bold > 1 ? 'grid-bold' : 'grid-fine') : 'none',
        gridDensity: Number.isFinite(size) && size > 0 ? size : this.prefs.gridDensity,
      })
    }
    savePreferences(this.prefs)
    // 会话恢复：工具与选中项跟着一起回来，保证重开后观感与关闭前一致
    if (options.restoreSession) {
      const ids = (app.selectedIds ?? []).filter((id) => typeof id === 'string' && this.scene.has(id))
      if (ids.length) {
        this.selection = new Set(ids)
        this.selectionRevealed = true
      }
      const tool = typeof app.tool === 'string' ? app.tool : ''
      if (tool && ALL_TOOLS.has(tool) && tool !== this.tool && !this.readOnly) this.setTool(tool as Tool)
    }
    this.afterChange()
    if (parsed.warnings?.length) {
      this.onRequestUI?.({ type: 'notice', message: parsed.warnings.join('；') })
    }
  }

  /** 直接接收外部 JSON（拖拽 .excalidraw 文件落进画布时用） */
  loadDocumentJSON(raw: unknown, options: { resetViewport?: boolean } = { resetViewport: true }) {
    const parsed = parseDocument(raw)
    if (!parsed.elements.length) {
      this.onRequestUI?.({ type: 'error', message: '这个文件里没有可显示的元素' })
      return
    }
    this.loadDocument(parsed, options)
    void this.flushAutosave()
  }

  /**
   * 恢复上一次会话：当前文档优先；读不出来时回退到最近一次快照，
   * 任何一种成功都返回 true，避免刷新后给用户一个空白画布。
   */
  async loadFromStorage(): Promise<boolean> {
    try {
      const doc = await loadCurrent()
      if (doc) {
        this.loadDocument(parseDocument(doc), { resetViewport: true, restoreSession: true })
        return true
      }
    } catch {
      /* 当前文档损坏，走快照回退 */
    }
    try {
      const snaps = await listSnapshots()
      for (const meta of snaps) {
        try {
          const doc = await getSnapshot(meta.id)
          if (!doc) continue
          this.loadDocument(parseDocument(doc), { resetViewport: true, restoreSession: true })
          this.onRequestUI?.({ type: 'notice', message: '本地缓存不可用，已回退到最近一次快照' })
          return true
        } catch {
          continue
        }
      }
    } catch {
      /* 快照也读不出来就交给调用方提示 */
    }
    return false
  }

  private scheduleAutosave() {
    if (this.readOnly) return
    if (this.autosaveTimer) window.clearTimeout(this.autosaveTimer)
    if (this.autosaveIdleId != null) {
      window.cancelIdleCallback?.(this.autosaveIdleId)
      this.autosaveIdleId = null
    }
    // 当前文档：停手 700ms 后写回；历史快照按偏好里的「自动保存间隔」节流
    this.autosaveTimer = window.setTimeout(() => {
      this.autosaveTimer = null
      // 书写/拖拽进行中绝不抢主线程，等下一次空闲再来
      if (this.interaction) {
        this.scheduleAutosave()
        return
      }
      const run = () => {
        this.autosaveIdleId = null
        if (this.interaction) {
          this.scheduleAutosave()
          return
        }
        void this.flushAutosave()
      }
      // 序列化本体已经在 Worker 里，这里再把「压点集」这一步挪到空闲期
      if (typeof window.requestIdleCallback === 'function') {
        this.autosaveIdleId = window.requestIdleCallback(run, { timeout: 1500 })
      } else {
        run()
      }
    }, 700)
  }

  /**
   * 落库。mode='now' 走主线程同步路径（窗口关闭、手动保存时必须当场写完），
   * 默认走 Worker：主线程只剩一次 TypedArray 拷贝。
   */
  async flushAutosave(mode: 'idle' | 'now' = 'idle') {
    if (this.readOnly) return
    try {
      if (this.lastSnapshotAt == null) {
        const snaps = await listSnapshots()
        this.lastSnapshotAt = snaps[0]?.ts ?? 0
      }
      const interval = Math.max(5_000, this.prefs.autosaveInterval * 1000)
      const snapshot = Date.now() - (this.lastSnapshotAt ?? 0) >= interval
      const appState = this.buildAppState()
      const result =
        mode === 'now'
          ? await this.persistence.saveOnMainThread(this.scene, appState, snapshot)
          : await this.persistence.save(this.scene, appState, snapshot)
      if (result.snapshot) this.lastSnapshotAt = result.at
      this.lastSavedAt = result.at
      this.notify()
    } catch {
      /* IndexedDB 不可用时静默失败 */
    }
  }

  async listSnapshots(): Promise<SnapshotMeta[]> {
    return listSnapshots()
  }

  async restoreSnapshot(id: string) {
    const doc = await getSnapshot(id)
    if (!doc) return
    this.loadDocument(parseDocument(doc), { resetViewport: false })
    this.lastSnapshotAt = Date.now()
    await this.flushAutosave('now')
  }

  async saveSnapshot() {
    await saveSnapshotNow(this.document())
    this.notify()
  }

  async saveFile() {
    const doc = this.document()
    downloadText(documentToJSON(doc), timestampForFilename('paperboard', 'excalidraw'))
    await this.flushAutosave('now')
  }

  async openFile() {
    const files = await pickFile('.excalidraw,application/json')
    if (!files.length) return
    try {
      const text = await readFileAsText(files[0])
      const parsed = parseDocumentText(text)
      this.loadDocument(parsed, { resetViewport: true })
      await this.flushAutosave()
    } catch (err) {
      this.onRequestUI?.({ type: 'error', message: `打开文件失败：${(err as Error).message}` })
    }
  }

  /** 导入 JSON 工程：把另一个 .excalidraw/.json 的元素追加进当前画布（ID 重映射，可撤销） */
  async importFile() {
    const files = await pickFile('.excalidraw,.json,application/json')
    if (!files.length) return
    try {
      const text = await readFileAsText(files[0])
      const parsed = parseDocumentText(text)
      if (!parsed.elements.length) {
        this.onRequestUI?.({ type: 'error', message: '这个文件里没有可导入的元素' })
        return
      }
      const imported = parsed.elements.map((el) => normalizeElement({ ...deepClone(el), id: nanoid() }))
      this.beginIx('导入 JSON 工程', imported.map((el) => el.id))
      for (const [id, file] of Object.entries(parsed.files ?? {})) this.scene.files[id] = file
      this.scene.addAll(imported)
      this.selection = new Set(imported.map((el) => el.id))
      this.commitIx()
      this.zoomToSelection()
      await this.flushAutosave()
    } catch (err) {
      this.onRequestUI?.({ type: 'error', message: `导入失败：${(err as Error).message}` })
    }
  }

  /** 清空画布：一次性删除全部元素，计入历史（可撤销） */
  clearCanvas() {
    if (!this.scene.count()) return
    const ids = this.scene.elements.map((el) => el.id)
    this.beginIx('清空画布', ids)
    this.scene.replaceAll([], this.scene.files)
    this.clearSelection()
    this.commitIx()
    this.requestStaticRender()
    void this.flushAutosave()
  }

  async exportPNG(options: { scale: number; transparent: boolean; selectionOnly: boolean }) {
    const elements = options.selectionOnly ? this.getSelected() : this.scene.elements
    if (!elements.length) {
      this.onRequestUI?.({ type: 'error', message: '画布为空，无法导出' })
      return
    }
    try {
      const blob = await exportPNGBlob({
        elements,
        files: this.scene.files,
        theme: this.theme,
        background: this.config().background,
        transparent: options.transparent,
        scale: options.scale,
        padding: 20,
      })
      downloadBlob(blob, timestampForFilename('paperboard', 'png'))
    } catch (err) {
      this.onRequestUI?.({ type: 'error', message: `导出 PNG 失败：${(err as Error).message}` })
    }
  }

  exportSVG(options: { transparent: boolean; selectionOnly: boolean }) {
    const elements = options.selectionOnly ? this.getSelected() : this.scene.elements
    if (!elements.length) {
      this.onRequestUI?.({ type: 'error', message: '画布为空，无法导出' })
      return
    }
    try {
      const svg = exportSVGString({
        elements,
        files: this.scene.files,
        theme: this.theme,
        background: this.config().background,
        transparent: options.transparent,
        scale: 1,
        padding: 20,
      })
      downloadText(svg, timestampForFilename('paperboard', 'svg'), 'image/svg+xml')
    } catch (err) {
      this.onRequestUI?.({ type: 'error', message: `导出 SVG 失败：${(err as Error).message}` })
    }
  }

  /** 生成只读分享链接（不含任何服务器） */
  buildShareLink(): string {
    const doc = this.document()
    doc.appState.selectedIds = []
    const hash = buildShareHash(doc)
    const base = `${window.location.origin}${window.location.pathname}${window.location.search}`
    return `${base}${hash}`
  }

  async copyShareLink(): Promise<string> {
    const link = this.buildShareLink()
    try {
      await navigator.clipboard.writeText(link)
    } catch {
      /* 无剪贴板权限时返回链接由 UI 展示 */
    }
    // 同时把压缩串写进地址栏（replaceState 不触发 hashchange，不会把当前画布切成只读视图）
    try {
      window.history.replaceState(null, '', link.slice(link.indexOf('#')))
    } catch {
      window.location.hash = link.slice(link.indexOf('#'))
    }
    return link
  }

  /** 分享内容导入为可编辑画布 */
  importShareDocument(parsed: ParsedDocument) {
    this.setReadOnly(false)
    this.loadDocument(parsed, { resetViewport: true })
    this.history.clear()
    void this.flushAutosave()
  }

  readShareHash(hash: string): ParsedDocument | null {
    return parseShareHash(hash)
  }

  /** 供命令面板与外部调用的“创建 frame” */
  createFrameFromSelection() {
    const selected = this.getSelected().filter((el) => el.type !== 'frame')
    if (!selected.length) {
      this.onRequestUI?.({ type: 'error', message: '请先选中元素' })
      return
    }
    let b: Bounds | null = null
    for (const el of selected) b = mergeBounds(b, getElementBounds(el))
    if (!b) return
    const padding = 24
    const frame = newFrameElement(
      { ...this.style },
      b.minX - padding,
      b.minY - padding,
      b.maxX - b.minX + padding * 2,
      b.maxY - b.minY + padding * 2,
    )
    const ids = selected.map((el) => el.id)
    this.change('创建画板', [...ids, frame.id], () => {
      this.scene.add(frame, 0)
      for (const el of selected) {
        el.frameId = frame.id
        el.versionNonce = newVersionNonce()
      }
    })
    this.setSelection([frame.id])
  }

  /* ------------------------------ 调试与自检 ------------------------------- */

  /** 生成 N 个随机元素，用于性能自检 */
  generateTestElements(count: number) {
    const types: ('rectangle' | 'ellipse' | 'diamond' | 'arrow' | 'line' | 'text')[] = [
      'rectangle',
      'ellipse',
      'diamond',
      'arrow',
      'line',
      'text',
    ]
    const cols = Math.ceil(Math.sqrt(count))
    const elements: PbElement[] = []
    for (let i = 0; i < count; i++) {
      const type = types[i % types.length]
      const x = (i % cols) * 160 + Math.random() * 40
      const y = Math.floor(i / cols) * 140 + Math.random() * 40
      const style: ElementStyle = {
        ...this.style,
        strokeColor: ['#1e1e1e', '#e03131', '#2f9e44', '#1971c2', '#f08c00'][i % 5],
        backgroundColor: ['transparent', '#ffc9c9', '#b2f2ff', '#ffec99'][i % 4],
      }
      let el: PbElement
      if (type === 'text') {
        el = newTextElement(`文本 ${i}`, style, x, y)
      } else if (type === 'line' || type === 'arrow') {
        el = newLinearElement(type, style, [x, y])
        el.points = [
          [0, 0],
          [100 + Math.random() * 30, 60 + Math.random() * 30],
        ]
        normalizeLinearElement(el)
      } else {
        el = newElement(type, style, x, y, 100 + Math.random() * 40, 70 + Math.random() * 30)
      }
      el.seed = randomSeed()
      elements.push(el)
    }
    this.scene.addAll(elements)
    this.afterChange()
    this.zoomToFit()
  }

  /** 与 Excalidraw 互操作时的命中检查（调试用） */
  hitTestAt(sceneX: number, sceneY: number) {
    return this.scene.elements.filter((el) => hitTestElement(el, sceneX, sceneY, HIT_TOLERANCE_PX / this.viewport.zoom))
  }
}

export { mergeBounds }
