import rough from 'roughjs'
import type { Options } from 'roughjs/bin/core'
import { elementCenter, getElementBounds, mergeBounds, themeColor, isTransparent, clamp } from './math'
import { brushBands } from './brush'
import { arrowheadGeometry, deviceStrokeOutline, drawElementShape, freedrawOutline, freedrawWidths } from './shape'
import { getFontDesc, layoutText } from './text'
import type { BinaryFileData, PbElement, Theme } from './types'

export interface ExportInput {
  elements: PbElement[]
  files: Record<string, BinaryFileData>
  theme: Theme
  background: string
  transparent: boolean
  scale: number
  padding: number
}

export interface ExportBounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export function computeExportBounds(elements: PbElement[]): ExportBounds | null {
  let b: ExportBounds | null = null
  for (const el of elements) {
    b = mergeBounds(b, getElementBounds(el)) as ExportBounds | null
  }
  return b
}

async function preloadImages(
  files: Record<string, BinaryFileData>,
  elements: PbElement[],
): Promise<Map<string, HTMLImageElement>> {
  const map = new Map<string, HTMLImageElement>()
  const ids = new Set<string>()
  for (const el of elements) {
    if (el.type === 'image' && el.fileId) ids.add(el.fileId)
  }
  await Promise.all(
    [...ids].map(
      (id) =>
        new Promise<void>((resolve) => {
          const file = files[id]
          if (!file) {
            resolve()
            return
          }
          const img = new Image()
          img.onload = () => {
            map.set(id, img)
            resolve()
          }
          img.onerror = () => resolve()
          img.src = file.dataURL
        }),
    ),
  )
  return map
}

/** 渲染到离屏 canvas（用于 PNG 导出） */
export async function renderToCanvas(input: ExportInput): Promise<HTMLCanvasElement> {
  const bounds = computeExportBounds(input.elements)
  if (!bounds) throw new Error('画布为空，没有可导出的内容')
  const images = await preloadImages(input.files, input.elements)
  const pad = input.padding
  const sceneW = Math.max(bounds.maxX - bounds.minX, 1) + pad * 2
  const sceneH = Math.max(bounds.maxY - bounds.minY, 1) + pad * 2
  let scale = input.scale
  const maxSide = 10000
  if (sceneW * scale > maxSide) scale = maxSide / sceneW
  if (sceneH * scale > maxSide) scale = maxSide / sceneH
  scale = Math.max(scale, 0.05)

  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.ceil(sceneW * scale))
  canvas.height = Math.max(1, Math.ceil(sceneH * scale))
  const ctx = canvas.getContext('2d')!
  if (!input.transparent) {
    ctx.fillStyle = input.background
    ctx.fillRect(0, 0, canvas.width, canvas.height)
  }
  ctx.setTransform(scale, 0, 0, scale, (pad - bounds.minX) * scale, (pad - bounds.minY) * scale)

  const getImage = (id: string) => images.get(id) ?? null
  const frames = input.elements.filter((el) => el.type === 'frame')
  const drawOne = (el: PbElement) => {
    ctx.save()
    const [cx, cy] = elementCenter(el)
    ctx.translate(cx, cy)
    if (el.angle) ctx.rotate(el.angle)
    ctx.translate(-el.width / 2, -el.height / 2)
    drawElementShape({ canvas, ctx, theme: input.theme, scale, getImage, texture: true }, el)
    ctx.restore()
  }

  for (const frame of frames) drawOne(frame)
  for (const el of input.elements) {
    if (el.type === 'frame') continue
    const frame = el.frameId ? frames.find((f) => f.id === el.frameId) : undefined
    if (frame) {
      ctx.save()
      ctx.beginPath()
      ctx.rect(frame.x, frame.y, frame.width, frame.height)
      ctx.clip()
      drawOne(el)
      ctx.restore()
    } else {
      drawOne(el)
    }
  }
  return canvas
}

export async function exportPNGBlob(input: ExportInput): Promise<Blob> {
  const canvas = await renderToCanvas(input)
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error('PNG 生成失败'))
    }, 'image/png')
  })
}

/* ---------------------------------- SVG ---------------------------------- */

function escapeXml(s: string) {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function roundedRectPath(x: number, y: number, w: number, h: number, r: number) {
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

function svgOptions(el: PbElement, theme: Theme, scale: number): Options {
  const w = Math.max(el.strokeWidth, 1)
  const dash =
    el.strokeStyle === 'dashed' ? [w * 4, w * 3] : el.strokeStyle === 'dotted' ? [w * 1.2, w * 2.2] : undefined
  return {
    seed: el.seed,
    roughness: el.roughness,
    stroke: isTransparent(el.strokeColor) ? undefined : themeColor(el.strokeColor, theme),
    strokeWidth: el.strokeWidth * scale,
    fill: isTransparent(el.backgroundColor) ? undefined : themeColor(el.backgroundColor, theme),
    fillStyle:
      el.fillStyle === 'solid' ? 'solid' : el.fillStyle === 'cross-hatch' ? 'cross-hatch' : 'hachure',
    fillWeight: Math.max(el.strokeWidth / 2, 0.6) * scale,
    hachureGap: Math.max(el.strokeWidth * 4 + 1, 4) * scale,
    hachureAngle: -41,
    strokeLineDash: dash ? dash.map((d) => d * scale) : undefined,
    disableMultiStroke: el.strokeStyle !== 'solid' || el.roughness === 0,
    preserveVertices: true,
    simplification: 0,
  }
}

const NS = 'http://www.w3.org/2000/svg'

function svgElement<K extends keyof SVGElementTagNameMap>(tag: K): SVGElementTagNameMap[K] {
  return document.createElementNS(NS, tag)
}

export function buildSVG(input: ExportInput): string {
  const bounds = computeExportBounds(input.elements)
  if (!bounds) throw new Error('画布为空，没有可导出的内容')
  const pad = input.padding
  const width = Math.max(bounds.maxX - bounds.minX, 1) + pad * 2
  const height = Math.max(bounds.maxY - bounds.minY, 1) + pad * 2
  const svg = svgElement('svg')
  svg.setAttribute('xmlns', NS)
  svg.setAttribute('width', String(Math.round(width)))
  svg.setAttribute('height', String(Math.round(height)))
  svg.setAttribute('viewBox', `${bounds.minX - pad} ${bounds.minY - pad} ${width} ${height}`)
  if (!input.transparent) {
    const bg = svgElement('rect')
    bg.setAttribute('x', String(bounds.minX - pad))
    bg.setAttribute('y', String(bounds.minY - pad))
    bg.setAttribute('width', String(width))
    bg.setAttribute('height', String(height))
    bg.setAttribute('fill', input.background)
    svg.appendChild(bg)
  }

  const defs = svgElement('defs')
  svg.appendChild(defs)
  const rc = rough.svg(svg)

  const frames = input.elements.filter((el) => el.type === 'frame')
  for (const frame of frames) {
    const clip = svgElement('clipPath')
    clip.setAttribute('id', `clip-${frame.id}`)
    const r = svgElement('rect')
    r.setAttribute('x', String(frame.x))
    r.setAttribute('y', String(frame.y))
    r.setAttribute('width', String(frame.width))
    r.setAttribute('height', String(frame.height))
    clip.appendChild(r)
    defs.appendChild(clip)
  }

  const scale = 1
  const appendElement = (el: PbElement, parent: Element) => {
    const g = svgElement('g')
    const [cx, cy] = elementCenter(el)
    const deg = (el.angle * 180) / Math.PI
    g.setAttribute(
      'transform',
      `translate(${cx} ${cy}) rotate(${deg}) translate(${-el.width / 2} ${-el.height / 2})`,
    )
    g.setAttribute('opacity', String(clamp(el.opacity / 100, 0, 1)))
    const w = el.width
    const h = el.height

    switch (el.type) {
      case 'rectangle': {
        if (w <= 0 || h <= 0) break
        if (el.roundness) {
          g.appendChild(rc.path(roundedRectPath(0, 0, w, h, Math.min(w, h) * 0.25), svgOptions(el, input.theme, scale)))
        } else {
          g.appendChild(rc.rectangle(0, 0, w, h, svgOptions(el, input.theme, scale)))
        }
        break
      }
      case 'ellipse': {
        if (w <= 0 || h <= 0) break
        g.appendChild(rc.ellipse(w / 2, h / 2, w, h, svgOptions(el, input.theme, scale)))
        break
      }
      case 'diamond': {
        if (w <= 0 || h <= 0) break
        g.appendChild(
          rc.polygon(
            [
              [w / 2, 0],
              [w, h / 2],
              [w / 2, h],
              [0, h / 2],
            ],
            svgOptions(el, input.theme, scale),
          ),
        )
        break
      }
      case 'line':
      case 'arrow': {
        const pts = el.points.length >= 2 ? el.points : ([[0, 0], [w, h]] as [number, number][])
        g.appendChild(rc.linearPath(pts as [number, number][], svgOptions(el, input.theme, scale)))
        for (const which of ['start', 'end'] as const) {
          const geo = arrowheadGeometry(pts as [number, number][], el, which)
          if (!geo) continue
          const color = themeColor(el.strokeColor, input.theme)
          if (geo.style === 'arrow') {
            const opts = { ...svgOptions(el, input.theme, scale), fill: undefined }
            g.appendChild(rc.linearPath([geo.a, geo.tip], opts))
            g.appendChild(rc.linearPath([geo.b, geo.tip], opts))
          } else if (geo.style === 'triangle') {
            const path = svgElement('path')
            path.setAttribute(
              'd',
              `M${geo.tip[0]},${geo.tip[1]} L${geo.a[0]},${geo.a[1]} L${geo.b[0]},${geo.b[1]} Z`,
            )
            path.setAttribute('fill', color)
            path.setAttribute('stroke', 'none')
            g.appendChild(path)
          } else if (geo.style === 'bar') {
            const line = svgElement('line')
            line.setAttribute('x1', String(geo.a[0]))
            line.setAttribute('y1', String(geo.a[1]))
            line.setAttribute('x2', String(geo.b[0]))
            line.setAttribute('y2', String(geo.b[1]))
            line.setAttribute('stroke', color)
            line.setAttribute('stroke-width', String(Math.max(el.strokeWidth, 1)))
            line.setAttribute('stroke-linecap', 'round')
            g.appendChild(line)
          } else if (geo.style === 'dot') {
            const circle = svgElement('circle')
            circle.setAttribute('cx', String(geo.tip[0]))
            circle.setAttribute('cy', String(geo.tip[1]))
            circle.setAttribute('r', String(geo.size * 0.3))
            circle.setAttribute('fill', color)
            g.appendChild(circle)
          }
        }
        break
      }
      case 'freedraw': {
        if (el.points.length < 2) break
        // Excalidraw 导入的笔画：与屏幕渲染共用同一份 perfect-freehand 轮廓
        if (el.pressureMode === 'device') {
          const outline = deviceStrokeOutline(el)
          if (!outline || outline.length < 3) break
          const path = svgElement('path')
          path.setAttribute('d', `M${outline.map((p) => `${p[0]},${p[1]}`).join(' L')} Z`)
          path.setAttribute('fill', themeColor(el.strokeColor, input.theme))
          path.setAttribute('stroke', 'none')
          g.appendChild(path)
          break
        }
        const widths = freedrawWidths(el)
        const kind = el.strokeKind ?? 'pen'
        const color = themeColor(el.strokeColor, input.theme)
        if (kind === 'marker') {
          // 荧光笔：整层 alpha（同一 path 只填一次 + 组内 opacity），自重叠不叠色
          let maxCoef = 1
          if (widths) for (const v of widths) if (v > maxCoef) maxCoef = v
          const w = maxCoef * el.strokeWidth
          const path = svgElement('path')
          let d = `M${el.points[0][0]},${el.points[0][1]}`
          for (let i = 1; i < el.points.length; i++) {
            const prev = el.points[i - 1]
            const cur = el.points[i]
            d += ` Q${prev[0]},${prev[1]} ${(prev[0] + cur[0]) / 2},${(prev[1] + cur[1]) / 2}`
          }
          const last = el.points[el.points.length - 1]
          d += ` L${last[0]},${last[1]}`
          path.setAttribute('d', d)
          path.setAttribute('fill', 'none')
          path.setAttribute('stroke', color)
          path.setAttribute('stroke-width', String(w))
          path.setAttribute('stroke-linecap', 'round')
          path.setAttribute('stroke-linejoin', 'round')
          path.setAttribute('opacity', String(clamp(el.markerAlpha ?? 0.3, 0, 1)))
          g.appendChild(path)
          break
        }
        if (kind === 'brush') {
          // 毛笔：导出时一律展开毫毛束（与屏幕高倍一致）
          const ws = el.points.map((_, i) => (widths ? widths[i] : 1) * el.strokeWidth)
          for (const band of brushBands(el.points as [number, number][], ws, el.seed, el.brushHairs, el.strokeWidth)) {
            const path = svgElement('path')
            path.setAttribute('d', `M${band.map((p) => `${p[0]},${p[1]}`).join(' L')} Z`)
            path.setAttribute('fill', color)
            path.setAttribute('stroke', 'none')
            g.appendChild(path)
          }
          break
        }
        if (widths) {
          // 笔锋：每点宽度不同的闭合轮廓，与屏幕 / PNG 完全一致
          const poly = freedrawOutline(
            el.points as [number, number][],
            widths.map((p) => p * el.strokeWidth),
          )
          const path = svgElement('path')
          path.setAttribute(
            'd',
            `M${poly.map((p) => `${p[0]},${p[1]}`).join(' L')} Z`,
          )
          path.setAttribute('fill', themeColor(el.strokeColor, input.theme))
          path.setAttribute('stroke', 'none')
          g.appendChild(path)
          break
        }
        const path = svgElement('path')
        let d = `M${el.points[0][0]},${el.points[0][1]}`
        for (let i = 1; i < el.points.length; i++) {
          const prev = el.points[i - 1]
          const cur = el.points[i]
          const mx = (prev[0] + cur[0]) / 2
          const my = (prev[1] + cur[1]) / 2
          d += ` Q${prev[0]},${prev[1]} ${mx},${my}`
        }
        const last = el.points[el.points.length - 1]
        d += ` L${last[0]},${last[1]}`
        path.setAttribute('d', d)
        path.setAttribute('fill', 'none')
        path.setAttribute('stroke', themeColor(el.strokeColor, input.theme))
        path.setAttribute('stroke-width', String(el.strokeWidth))
        path.setAttribute('stroke-linecap', 'round')
        path.setAttribute('stroke-linejoin', 'round')
        g.appendChild(path)
        break
      }
      case 'text': {
        const layout = layoutText(el.text, el.fontSize, el.fontFamily, Math.max(w, 1) + 1)
        for (let i = 0; i < layout.lines.length; i++) {
          const t = svgElement('text')
          const y = i * layout.lineHeight + el.fontSize * 0.82
          let x = 0
          let anchor = 'start'
          if (el.textAlign === 'center') {
            x = w / 2
            anchor = 'middle'
          } else if (el.textAlign === 'right') {
            x = w
            anchor = 'end'
          }
          t.setAttribute('x', String(x))
          t.setAttribute('y', String(y))
          t.setAttribute('fill', themeColor(el.strokeColor, input.theme))
          t.setAttribute('font-size', String(el.fontSize))
          t.setAttribute('font-family', getFontDesc(el.fontSize, el.fontFamily).replace(/^\d+(\.\d+)?px /, ''))
          t.setAttribute('text-anchor', anchor)
          t.setAttribute('xml:space', 'preserve')
          t.textContent = layout.lines[i]
          g.appendChild(t)
        }
        break
      }
      case 'image': {
        const file = el.fileId ? input.files[el.fileId] : null
        if (file) {
          const img = svgElement('image')
          img.setAttribute('x', '0')
          img.setAttribute('y', '0')
          img.setAttribute('width', String(w))
          img.setAttribute('height', String(h))
          img.setAttribute('href', file.dataURL)
          g.appendChild(img)
        }
        break
      }
      case 'frame': {
        const rect = svgElement('rect')
        rect.setAttribute('x', '0.5')
        rect.setAttribute('y', '0.5')
        rect.setAttribute('width', String(Math.max(w - 1, 0)))
        rect.setAttribute('height', String(Math.max(h - 1, 0)))
        rect.setAttribute('fill', 'none')
        rect.setAttribute('stroke', themeColor(el.strokeColor || '#868e96', input.theme))
        rect.setAttribute('stroke-width', '1')
        g.appendChild(rect)
        const title = svgElement('text')
        title.setAttribute('x', '2')
        title.setAttribute('y', '-8')
        title.setAttribute('font-size', '14')
        title.setAttribute('fill', themeColor(el.strokeColor || '#868e96', input.theme))
        title.textContent = el.name ?? '画板'
        g.appendChild(title)
        break
      }
    }
    parent.appendChild(g)
  }

  for (const frame of frames) appendElement(frame, svg)
  for (const el of input.elements) {
    if (el.type === 'frame') continue
    if (el.frameId && frames.some((f) => f.id === el.frameId)) {
      const g = svgElement('g')
      g.setAttribute('clip-path', `url(#clip-${el.frameId})`)
      appendElement(el, g)
      svg.appendChild(g)
    } else {
      appendElement(el, svg)
    }
  }

  return new XMLSerializer().serializeToString(svg)
}

export function exportSVGString(input: ExportInput): string {
  return '<?xml version="1.0" encoding="UTF-8"?>\n' + buildSVG(input)
}
