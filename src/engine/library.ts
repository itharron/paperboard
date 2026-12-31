import { DEFAULT_STYLE, newElement, newTextElement, normalizeLinearElement } from './element'
import { nanoid } from './math'
import type { ElementStyle, PbElement, Point } from './types'

export interface LibraryItem {
  id: string
  name: string
  elements: PbElement[]
  /** 来自哪个库文件 */
  origin?: string
}

export interface LibraryFile {
  type: 'excalidrawlib'
  version: number
  source: string
  library: PbElement[][]
}

function lineElement(points: Point[], style: Partial<ElementStyle> = {}, closed = false): PbElement {
  const s: ElementStyle = { ...DEFAULT_STYLE, ...style }
  const el = newElement('line', s, 0, 0)
  const pts = closed ? [...points, points[0]] : points
  el.points = pts.map(([x, y]) => [x, y] as Point)
  normalizeLinearElement(el)
  return el
}

function shape(
  type: 'rectangle' | 'ellipse' | 'diamond',
  x: number,
  y: number,
  w: number,
  h: number,
  style: Partial<ElementStyle> = {},
): PbElement {
  const s: ElementStyle = { ...DEFAULT_STYLE, ...style }
  return newElement(type, s, x, y, w, h)
}

function text(content: string, x: number, y: number, fontSize = 16, style: Partial<ElementStyle> = {}): PbElement {
  const s: ElementStyle = { ...DEFAULT_STYLE, fontSize, ...style }
  return newTextElement(content, s, x, y)
}

function regularPolygon(cx: number, cy: number, r: number, sides: number, rotation = -Math.PI / 2): Point[] {
  const pts: Point[] = []
  for (let i = 0; i < sides; i++) {
    const a = rotation + (i * Math.PI * 2) / sides
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r])
  }
  return pts
}

function starPoints(cx: number, cy: number, outer: number, inner: number, spikes = 5): Point[] {
  const pts: Point[] = []
  for (let i = 0; i < spikes * 2; i++) {
    const r = i % 2 === 0 ? outer : inner
    const a = -Math.PI / 2 + (i * Math.PI) / spikes
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r])
  }
  return pts
}

function makeItem(name: string, elements: PbElement[]): LibraryItem {
  return { id: nanoid('lib-'), name, elements }
}

/** 内置图形库：基础图形与常用标注 */
export function createBuiltinLibrary(): LibraryItem[] {
  const items: LibraryItem[] = []

  items.push(makeItem('五角星', [lineElement(starPoints(60, 60, 56, 24), { strokeColor: '#f08c00' }, true)]))
  items.push(makeItem('三角形', [lineElement(regularPolygon(60, 62, 56, 3), {}, true)]))
  items.push(makeItem('六边形', [lineElement(regularPolygon(60, 60, 56, 6), {}, true)]))
  items.push(makeItem('双向箭头', [
    lineElement([[-60, 0], [60, 0]], { strokeWidth: 2 }),
    lineElement([[-60, 0], [-42, -12]]),
    lineElement([[-60, 0], [-42, 12]]),
    lineElement([[60, 0], [42, -12]]),
    lineElement([[60, 0], [42, 12]]),
  ]))
  items.push(makeItem('便签', [
    shape('rectangle', 0, 0, 180, 120, { backgroundColor: '#ffec99', fillStyle: 'solid', roundness: { type: 3 } }),
    text('便签内容', 16, 16, 16),
  ]))
  items.push(makeItem('勾选框', [
    shape('rectangle', 0, 0, 24, 24, { roundness: { type: 3 } }),
    lineElement([[5, 12], [10, 18], [19, 6]], { strokeWidth: 2 }),
    text('待办事项', 34, 1, 16),
  ]))
  items.push(makeItem('流程节点', [
    shape('rectangle', 0, 0, 160, 70, { roundness: { type: 3 }, backgroundColor: '#a5d8ff', fillStyle: 'solid' }),
    text('开始', 56, 20, 18),
  ]))
  items.push(makeItem('判断菱形', [
    shape('diamond', 0, 0, 160, 100, { backgroundColor: '#b2f2bb', fillStyle: 'solid' }),
    text('是否满足？', 40, 36, 16),
  ]))
  items.push(makeItem('笑脸', [
    shape('ellipse', 0, 0, 100, 100, { backgroundColor: '#ffec99', fillStyle: 'solid' }),
    shape('ellipse', 28, 30, 10, 10, { backgroundColor: '#1e1e1e', fillStyle: 'solid' }),
    shape('ellipse', 62, 30, 10, 10, { backgroundColor: '#1e1e1e', fillStyle: 'solid' }),
    lineElement([[28, 68], [42, 78], [58, 78], [72, 68]], { strokeWidth: 2 }),
  ]))
  items.push(makeItem('云朵', [
    shape('ellipse', 0, 20, 70, 60, { backgroundColor: '#ffffff', fillStyle: 'solid' }),
    shape('ellipse', 40, 0, 80, 80, { backgroundColor: '#ffffff', fillStyle: 'solid' }),
    shape('ellipse', 90, 20, 70, 60, { backgroundColor: '#ffffff', fillStyle: 'solid' }),
  ]))
  return items
}

export function parseLibraryFile(raw: unknown, origin = '导入的库'): LibraryItem[] {
  if (!raw || typeof raw !== 'object') throw new Error('图形库文件格式不正确')
  const doc = raw as Partial<LibraryFile> & { library?: unknown }
  if (!Array.isArray(doc.library)) throw new Error('图形库文件缺少 library 字段')
  const items: LibraryItem[] = []
  for (const group of doc.library as unknown[]) {
    if (!Array.isArray(group) || !group.length) continue
    const elements = group as PbElement[]
    const firstText = elements.find((el) => el.type === 'text' && el.text) as PbElement | undefined
    items.push({
      id: nanoid('lib-'),
      name: firstText?.text?.slice(0, 12) || '图形',
      elements: JSON.parse(JSON.stringify(elements)),
      origin,
    })
  }
  return items
}

export function serializeLibrary(items: LibraryItem[]): string {
  const lib: LibraryFile = {
    type: 'excalidrawlib',
    version: 2,
    source: 'paperboard',
    library: items.map((item) => item.elements),
  }
  return JSON.stringify(lib, null, 2)
}
