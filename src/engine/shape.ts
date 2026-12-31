import rough from 'roughjs'
import type { RoughCanvas } from 'roughjs/bin/canvas'
import type { Options } from 'roughjs/bin/core'
import { clamp, isTransparent, themeColor } from './math'
import { getFontDesc, layoutText } from './text'
import type { PbElement, Point, Theme } from './types'

export interface DrawInfo {
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D
  theme: Theme
  scale: number
  getImage: (fileId: string) => HTMLImageElement | null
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

function drawArrowHead(
  info: DrawInfo,
  points: Point[],
  el: PbElement,
  opts: Options,
) {
  if (points.length < 2) return
  const tip = points[points.length - 1]
  const prev = points[points.length - 2]
  const angle = Math.atan2(tip[1] - prev[1], tip[0] - prev[0])
  const lineLen = Math.hypot(tip[0] - prev[0], tip[1] - prev[1])
  const size = clamp(10 + el.strokeWidth * 3, 10, Math.max(10, Math.min(34, lineLen * 0.6)))
  const spread = Math.PI / 7
  const a: Point = [tip[0] - size * Math.cos(angle - spread), tip[1] - size * Math.sin(angle - spread)]
  const b: Point = [tip[0] - size * Math.cos(angle + spread), tip[1] - size * Math.sin(angle + spread)]
  const rc = getRough(info)
  const headOpts: Options = { ...opts, fill: undefined, roughness: Math.min(el.roughness, 1) }
  rc.linearPath([a, tip], headOpts)
  rc.linearPath([b, tip], headOpts)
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
      if (el.type === 'arrow') drawArrowHead(info, pts as Point[], el, opts)
      break
    }
    case 'freedraw': {
      const pts = el.points
      if (pts.length < 2) break
      ctx.strokeStyle = themeColor(el.strokeColor, info.theme)
      ctx.lineWidth = el.strokeWidth
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      drawLinear(ctx, pts as Point[])
      ctx.stroke()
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
