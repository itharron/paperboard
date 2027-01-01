import rough from 'roughjs'
import type { RoughCanvas } from 'roughjs/bin/canvas'
import type { Options } from 'roughjs/bin/core'
import { getStroke } from 'perfect-freehand'
import { BRUSH_TEXTURE_MIN_PX, brushBands } from './brush'
import { clamp, isTransparent, themeColor } from './math'
import { getFontDesc, layoutText } from './text'
import type { PbElement, Point, Theme } from './types'

export interface DrawInfo {
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D
  theme: Theme
  scale: number
  getImage: (fileId: string) => HTMLImageElement | null
  /** 强制展开毛笔毫毛纹理（导出时用：屏幕上低倍只画单带近似） */
  texture?: boolean
}

function strokeDashFor(el: PbElement): number[] | undefined {
  const w = Math.max(el.strokeWidth, 1)
  if (el.strokeStyle === 'dashed') return [w * 4, w * 3]
  if (el.strokeStyle === 'dotted') return [w * 1.2, w * 2.2]
  return undefined
}

/** 手绘参数：seed 固定 ⇒ 同一元素每次都画出同一笔 */
export function roughOptions(el: PbElement, theme: Theme): Options {
  const dash = strokeDashFor(el)
  return {
    seed: el.seed,
    roughness: el.roughness,
    stroke: isTransparent(el.strokeColor) ? undefined : themeColor(el.strokeColor, theme),
    strokeWidth: el.strokeWidth,
    fill: isTransparent(el.backgroundColor) ? undefined : themeColor(el.backgroundColor, theme),
    fillStyle:
      el.fillStyle === 'solid' ? 'solid' : el.fillStyle === 'cross-hatch' ? 'cross-hatch' : 'hachure',
    fillWeight: Math.max(el.strokeWidth / 2, 0.6),
    hachureGap: Math.max(el.strokeWidth * 4 + 1, 4),
    hachureAngle: -41,
    strokeLineDash: dash,
    disableMultiStroke: el.strokeStyle !== 'solid' || el.roughness === 0,
    preserveVertices: true,
    simplification: 0,
  }
}

function roundedRectPath(x: number, y: number, w: number, h: number, r: number): string {
  const radius = Math.min(r, w / 2, h / 2)
  if (radius <= 0) return `M${x},${y} L${x + w},${y} L${x + w},${y + h} L${x},${y + h} Z`
  return [
    `M${x + radius},${y}`,
    `L${x + w - radius},${y}`,
    `Q${x + w},${y} ${x + w},${y + radius}`,
    `L${x + w},${y + h - radius}`,
    `Q${x + w},${y + h} ${x + w - radius},${y + h}`,
    `L${x + radius},${y + h}`,
    `Q${x},${y + h} ${x},${y + h - radius}`,
    `L${x},${y + radius}`,
    `Q${x},${y} ${x + radius},${y}`,
    'Z',
  ].join(' ')
}

const roughCanvasCache = new WeakMap<HTMLCanvasElement, RoughCanvas>()
function getRough(info: DrawInfo): RoughCanvas {
  let rc = roughCanvasCache.get(info.canvas)
  if (!rc) {
    rc = rough.canvas(info.canvas)
    roughCanvasCache.set(info.canvas, rc)
  }
  return rc
}

function drawLinear(ctx: CanvasRenderingContext2D, points: Point[]) {
  if (!points.length) return
  ctx.beginPath()
  ctx.moveTo(points[0][0], points[0][1])
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1]
    const cur = points[i]
    const mx = (prev[0] + cur[0]) / 2
    const my = (prev[1] + cur[1]) / 2
    ctx.quadraticCurveTo(prev[0], prev[1], mx, my)
  }
  const last = points[points.length - 1]
  ctx.lineTo(last[0], last[1])
}

/** 自由笔每点的笔宽系数（相对 strokeWidth），无数据时返回 null（等宽绘制） */
export function freedrawWidths(el: PbElement): number[] | null {
  const p = el.pressures
  if (!p || p.length !== el.points.length || p.length < 2) return null
  return p.map((v) => clamp(Number(v) || 1, 0.05, 4))
}

/**
 * Excalidraw 的自由笔参数（与其 getFreeDrawSvgPath 完全一致）：
 * size = strokeWidth × 4.25，thinning 0.6，smoothing/streamline 0.5，easing = easeOutSine。
 * 导入文件里存的是设备压感（0–1），必须按这套参数才能画出与原文一致的笔宽。
 */
const EX_FREEDRAW_SIZE_FACTOR = 4.25
const EX_FREEDRAW_THINNING = 0.6

const deviceOutlineCache = new WeakMap<PbElement, { key: string; outline: Point[] }>()

/** 用 perfect-freehand 还原 Excalidraw 自由笔轮廓（闭合多边形，供屏幕 / PNG / SVG 共用） */
export function deviceStrokeOutline(el: PbElement): Point[] | null {
  if (el.points.length < 2) return null
  const key = `${el.versionNonce}|${el.points.length}|${el.strokeWidth}|${el.simulatePressure ? 1 : 0}`
  const cached = deviceOutlineCache.get(el)
  if (cached && cached.key === key) return cached.outline
  const pressures = el.pressures
  const usePressure = !el.simulatePressure && !!pressures && pressures.length === el.points.length
  const input: number[][] = usePressure
    ? el.points.map(([x, y], i) => [x, y, pressures![i]])
    : el.points.map(([x, y]) => [x, y])
  const outline = getStroke(input, {
    simulatePressure: !usePressure,
    size: el.strokeWidth * EX_FREEDRAW_SIZE_FACTOR,
    thinning: EX_FREEDRAW_THINNING,
    smoothing: 0.5,
    streamline: 0.5,
    easing: (t) => Math.sin((t * Math.PI) / 2),
    last: false,
  }) as Point[]
  deviceOutlineCache.set(el, { key, outline })
  return outline
}

/** 按每点笔宽生成闭合轮廓多边形（左岸正向 + 右岸反向） */
export function freedrawOutline(pts: Point[], widths: number[]): Point[] {
  const n = pts.length
  const left: Point[] = []
  const right: Point[] = []
  for (let i = 0; i < n; i++) {
    const prev = pts[Math.max(0, i - 1)]
    const next = pts[Math.min(n - 1, i + 1)]
    let dx = next[0] - prev[0]
    let dy = next[1] - prev[1]
    const len = Math.hypot(dx, dy)
    if (len < 1e-6) {
      dx = 1
      dy = 0
    } else {
      dx /= len
      dy /= len
    }
    const nx = -dy
    const ny = dx
    const half = widths[i] / 2
    left.push([pts[i][0] + nx * half, pts[i][1] + ny * half])
    right.push([pts[i][0] - nx * half, pts[i][1] - ny * half])
  }
  right.reverse()
  return [...left, ...right]
}

function fillPolygon(ctx: CanvasRenderingContext2D, poly: Point[]) {
  if (poly.length < 3) return
  ctx.beginPath()
  ctx.moveTo(poly[0][0], poly[0][1])
  for (let i = 1; i < poly.length; i++) ctx.lineTo(poly[i][0], poly[i][1])
  ctx.closePath()
  ctx.fill()
}

function maxOf(values: number[]): number {
  let m = 0
  for (const v of values) if (v > m) m = v
  return m
}

export interface InkPaintOptions {
  /** 场景单位 → 设备像素的倍率（决定毫毛纹理是否展开） */
  scale: number
  /** 强制展开毫毛纹理（导出用） */
  texture?: boolean
}

/**
 * 一条自由笔痕迹的几何：静止层、墨迹层、PNG 导出共用同一份实现。
 * - pen：按 pressures 生成闭合轮廓一次填充
 * - brush：毫毛窄带逐根叠加（低倍时退回单带近似，避免把书写流畅度拖回去）
 * - marker：等宽圆头线（整层 alpha 由调用方按 layer-level 方式合成）
 */
export function paintFreedraw(
  ctx: CanvasRenderingContext2D,
  el: PbElement,
  pts: Point[],
  widths: number[],
  color: string,
  opts: InkPaintOptions,
) {
  if (pts.length < 2) return
  const kind = el.strokeKind ?? 'pen'
  if (kind === 'marker') {
    ctx.strokeStyle = color
    ctx.lineWidth = Math.max(1, maxOf(widths))
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    drawLinear(ctx, pts)
    ctx.stroke()
    return
  }
  ctx.fillStyle = color
  if (kind === 'brush' && (opts.texture || maxOf(widths) * opts.scale >= BRUSH_TEXTURE_MIN_PX)) {
    for (const band of brushBands(pts, widths, el.seed, el.brushHairs, el.strokeWidth)) fillPolygon(ctx, band)
    return
  }
  fillPolygon(ctx, freedrawOutline(pts, widths))
}

/**
 * 荧光笔：整笔画在一张独立离屏层上（层内不透明），再以固定 alpha 整层合成。
 * 一笔自重叠处只被 alpha 乘一次，所以叠色与单次覆盖完全一致。
 */
export function paintMarkerLayer(
  ctx: CanvasRenderingContext2D,
  el: PbElement,
  pts: Point[],
  width: number,
  color: string,
  alpha: number,
  scale: number,
) {
  const pad = width / 2 + 3
  const wLocal = Math.max(el.width, 1) + pad * 2
  const hLocal = Math.max(el.height, 1) + pad * 2
  const s = Math.max(0.05, scale)
  const layer = document.createElement('canvas')
  layer.width = Math.max(1, Math.ceil(wLocal * s))
  layer.height = Math.max(1, Math.ceil(hLocal * s))
  const lctx = layer.getContext('2d')
  if (!lctx) return
  lctx.setTransform(s, 0, 0, s, pad * s, pad * s)
  lctx.fillStyle = color
  lctx.strokeStyle = color
  lctx.lineWidth = Math.max(1, width)
  lctx.lineCap = 'round'
  lctx.lineJoin = 'round'
  drawLinear(lctx, pts)
  lctx.stroke()
  ctx.save()
  ctx.globalAlpha = clamp(ctx.globalAlpha * clamp(alpha, 0, 1), 0, 1)
  ctx.drawImage(layer, -pad, -pad, wLocal, hLocal)
  ctx.restore()
}

/** 箭头端点的几何信息（canvas 与 SVG 共用，保证两种导出完全一致） */
export function arrowheadGeometry(pts: Point[], el: PbElement, which: 'start' | 'end') {
  const style = (which === 'start' ? el.startArrowhead : el.endArrowhead) ?? 'none'
  if (style === 'none' || pts.length < 2) return null
  const tip = which === 'end' ? pts[pts.length - 1] : pts[0]
  const inner = which === 'end' ? pts[pts.length - 2] : pts[1]
  const angle = Math.atan2(tip[1] - inner[1], tip[0] - inner[0])
  const lineLen = Math.hypot(tip[0] - inner[0], tip[1] - inner[1])
  const size = clamp(10 + el.strokeWidth * 3, 10, Math.max(10, Math.min(34, lineLen * 0.6)))
  const spread = Math.PI / 7
  const a: Point = [tip[0] - size * Math.cos(angle - spread), tip[1] - size * Math.sin(angle - spread)]
  const b: Point = [tip[0] - size * Math.cos(angle + spread), tip[1] - size * Math.sin(angle + spread)]
  return { style, tip, inner, angle, size, a, b }
}

function drawArrowHeads(info: DrawInfo, points: Point[], el: PbElement, opts: Options) {
  const headOpts: Options = { ...opts, fill: undefined, roughness: Math.min(el.roughness, 1) }
  const rc = getRough(info)
  const { ctx } = info
  const color = isTransparent(el.strokeColor) ? undefined : themeColor(el.strokeColor, info.theme)
  for (const which of ['start', 'end'] as const) {
    const geo = arrowheadGeometry(points, el, which)
    if (!geo) continue
    switch (geo.style) {
      case 'arrow':
        rc.linearPath([geo.a, geo.tip], headOpts)
        rc.linearPath([geo.b, geo.tip], headOpts)
        break
      case 'triangle': {
        ctx.save()
        if (color) ctx.fillStyle = color
        ctx.beginPath()
        ctx.moveTo(geo.tip[0], geo.tip[1])
        ctx.lineTo(geo.a[0], geo.a[1])
        ctx.lineTo(geo.b[0], geo.b[1])
        ctx.closePath()
        ctx.fill()
        ctx.restore()
        break
      }
      case 'bar': {
        ctx.save()
        if (color) ctx.strokeStyle = color
        ctx.lineWidth = Math.max(el.strokeWidth, 1)
        ctx.lineCap = 'round'
        ctx.beginPath()
        ctx.moveTo(geo.a[0], geo.a[1])
        ctx.lineTo(geo.b[0], geo.b[1])
        ctx.stroke()
        ctx.restore()
        break
      }
      case 'dot': {
        ctx.save()
        if (color) ctx.fillStyle = color
        ctx.beginPath()
        ctx.arc(geo.tip[0], geo.tip[1], geo.size * 0.3, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
        break
      }
      default:
        break
    }
  }
}

const FRAME_TITLE_HEIGHT = 24

function drawFrameTitle(info: DrawInfo, el: PbElement) {
  const { ctx, theme } = info
  const name = el.name || '画板'
  const color = themeColor(el.strokeColor || '#868e96', theme)
  ctx.save()
  ctx.font = getFontDesc(14, 2)
  ctx.textBaseline = 'bottom'
  ctx.textAlign = 'left'
  ctx.fillStyle = color
  ctx.globalAlpha = 0.9
  ctx.fillText(name, 2, -6)
  ctx.restore()
}

/** 在元素局部坐标系下绘制单个元素（原点 = 元素左上角） */
export function drawElementShape(info: DrawInfo, el: PbElement) {
  const { ctx } = info
  const w = el.width
  const h = el.height
  ctx.save()
  ctx.globalAlpha = clamp(el.opacity / 100, 0, 1)
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'

  switch (el.type) {
    case 'rectangle': {
      if (w <= 0 || h <= 0) break
      const rc = getRough(info)
      const opts = roughOptions(el, info.theme)
      if (el.roundness) {
        const r = Math.min(w, h) * 0.25
        rc.path(roundedRectPath(0, 0, w, h, r), opts)
      } else {
        rc.rectangle(0, 0, w, h, opts)
      }
      break
    }
    case 'ellipse': {
      if (w <= 0 || h <= 0) break
      const rc = getRough(info)
      rc.ellipse(w / 2, h / 2, w, h, roughOptions(el, info.theme))
      break
    }
    case 'diamond': {
      if (w <= 0 || h <= 0) break
      const rc = getRough(info)
      rc.polygon(
        [
          [w / 2, 0],
          [w, h / 2],
          [w / 2, h],
          [0, h / 2],
        ],
        roughOptions(el, info.theme),
      )
      break
    }
    case 'line':
    case 'arrow': {
      const pts = el.points.length >= 2 ? el.points : ([[0, 0], [w, h]] as Point[])
      const opts = roughOptions(el, info.theme)
      const rc = getRough(info)
      if (el.type === 'line' && !isTransparent(el.backgroundColor)) {
        // 闭合折线才填充
        const first = pts[0]
        const last = pts[pts.length - 1]
        if (Math.hypot(first[0] - last[0], first[1] - last[1]) < 1) {
          rc.polygon(pts as Point[], opts)
          break
        }
      }
      rc.linearPath(pts as Point[], opts)
      drawArrowHeads(info, pts as Point[], el, opts)
      break
    }
    case 'freedraw': {
      const pts = el.points
      if (pts.length < 2) break
      // Excalidraw 导入的笔画：按设备压感 + perfect-freehand 还原原始笔宽
      if (el.pressureMode === 'device') {
        const outline = deviceStrokeOutline(el)
        if (!outline || outline.length < 3) break
        ctx.fillStyle = themeColor(el.strokeColor, info.theme)
        ctx.beginPath()
        ctx.moveTo(outline[0][0], outline[0][1])
        for (let i = 1; i < outline.length; i++) ctx.lineTo(outline[i][0], outline[i][1])
        ctx.closePath()
        ctx.fill()
        break
      }
      const widths = freedrawWidths(el)
      const kind = el.strokeKind ?? 'pen'
      const color = themeColor(el.strokeColor, info.theme)
      if (kind === 'marker') {
        const w = el.strokeWidth * (widths ? maxOf(widths) : 1)
        paintMarkerLayer(ctx, el, pts as Point[], w, color, el.markerAlpha ?? 0.3, info.scale)
        break
      }
      if (kind === 'brush') {
        const ws = pts.map((_, i) => (widths ? widths[i] : 1) * el.strokeWidth)
        paintFreedraw(ctx, el, pts as Point[], ws, color, { scale: info.scale, texture: info.texture })
        break
      }
      ctx.strokeStyle = themeColor(el.strokeColor, info.theme)
      ctx.lineWidth = el.strokeWidth
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      if (widths) {
        // 有笔锋数据：按每点笔宽画闭合轮廓（PNG / SVG / 屏幕完全一致）
        const poly = freedrawOutline(
          pts as Point[],
          widths.map((w) => w * el.strokeWidth),
        )
        ctx.fillStyle = themeColor(el.strokeColor, info.theme)
        ctx.beginPath()
        ctx.moveTo(poly[0][0], poly[0][1])
        for (let i = 1; i < poly.length; i++) ctx.lineTo(poly[i][0], poly[i][1])
        ctx.closePath()
        ctx.fill()
      } else {
        drawLinear(ctx, pts as Point[])
        ctx.stroke()
      }
      break
    }
    case 'text': {
      const layout = layoutText(el.text, el.fontSize, el.fontFamily, Math.max(w, 1) + 1)
      ctx.font = getFontDesc(el.fontSize, el.fontFamily)
      ctx.textBaseline = 'top'
      ctx.fillStyle = themeColor(el.strokeColor, info.theme)
      for (let i = 0; i < layout.lines.length; i++) {
        const line = layout.lines[i]
        const y = i * layout.lineHeight
        if (el.textAlign === 'center') {
          ctx.textAlign = 'center'
          ctx.fillText(line, w / 2, y)
        } else if (el.textAlign === 'right') {
          ctx.textAlign = 'right'
          ctx.fillText(line, w, y)
        } else {
          ctx.textAlign = 'left'
          ctx.fillText(line, 0, y)
        }
      }
      break
    }
    case 'image': {
      const img = el.fileId ? info.getImage(el.fileId) : null
      if (img && img.complete && img.naturalWidth > 0) {
        ctx.drawImage(img, 0, 0, w, h)
      } else {
        ctx.strokeStyle = themeColor('#adb5bd', info.theme)
        ctx.lineWidth = 1
        ctx.setLineDash([6, 4])
        ctx.strokeRect(0.5, 0.5, Math.max(w - 1, 0), Math.max(h - 1, 0))
        ctx.setLineDash([])
        ctx.fillStyle = themeColor('#868e96', info.theme)
        ctx.font = getFontDesc(12, 2)
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText('图片', w / 2, h / 2)
      }
      break
    }
    case 'frame': {
      ctx.strokeStyle = themeColor(el.strokeColor || '#868e96', info.theme)
      ctx.lineWidth = 1
      ctx.globalAlpha = clamp(el.opacity / 100, 0, 1) * 0.85
      ctx.strokeRect(0.5, 0.5, Math.max(w - 1, 0), Math.max(h - 1, 0))
      drawFrameTitle(info, el)
      break
    }
  }
  ctx.restore()
}

export { FRAME_TITLE_HEIGHT, drawLinear }
