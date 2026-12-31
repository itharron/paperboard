/** 文本测量与自动折行（canvas measureText 自己排） */

export const FONT_FAMILIES: Record<number, string> = {
  1: '"Segoe Print", "Bradley Hand", "Comic Sans MS", "PingFang SC", "Microsoft YaHei", cursive',
  2: '"Helvetica Neue", Helvetica, Arial, "PingFang SC", "Microsoft YaHei", sans-serif',
  3: '"Cascadia Code", "JetBrains Mono", Consolas, "Courier New", ui-monospace, monospace',
}

export const FONT_NAMES: Record<number, string> = {
  1: '手写体',
  2: '无衬线',
  3: '等宽',
}

export const LINE_HEIGHT = 1.25

let measureCanvas: HTMLCanvasElement | null = null
function getMeasureCtx(): CanvasRenderingContext2D {
  if (!measureCanvas) {
    measureCanvas = document.createElement('canvas')
    measureCanvas.width = 8
    measureCanvas.height = 8
  }
  return measureCanvas.getContext('2d')!
}

export function getFontFamily(fontFamily: number): string {
  return FONT_FAMILIES[fontFamily] ?? FONT_FAMILIES[2]
}

export function getFontDesc(fontSize: number, fontFamily: number): string {
  return `${fontSize}px ${getFontFamily(fontFamily)}`
}

const measureCache = new Map<string, number>()
const MAX_CACHE = 4000

export function measureLine(text: string, font: string): number {
  const key = `${font}\u0000${text}`
  const cached = measureCache.get(key)
  if (cached !== undefined) return cached
  const ctx = getMeasureCtx()
  ctx.font = font
  const width = ctx.measureText(text).width
  if (measureCache.size > MAX_CACHE) measureCache.clear()
  measureCache.set(key, width)
  return width
}

function isCJK(ch: string): boolean {
  const code = ch.codePointAt(0)!
  return (
    (code >= 0x2e80 && code <= 0x9fff) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xff00 && code <= 0xffef) ||
    (code >= 0x3000 && code <= 0x303f)
  )
}

/** 切词：CJK 单字成词，西文按空格切 */
function tokenize(paragraph: string): string[] {
  const tokens: string[] = []
  let buf = ''
  for (const ch of paragraph) {
    if (isCJK(ch) || ch === ' ') {
      if (buf) {
        tokens.push(buf)
        buf = ''
      }
      tokens.push(ch)
    } else {
      buf += ch
    }
  }
  if (buf) tokens.push(buf)
  return tokens
}

/** 超长不可断词按字符硬切 */
function hardBreak(token: string, font: string, maxWidth: number): string[] {
  const out: string[] = []
  let current = ''
  for (const ch of token) {
    if (current && measureLine(current + ch, font) > maxWidth) {
      out.push(current)
      current = ch
    } else {
      current += ch
    }
  }
  if (current) out.push(current)
  return out
}

function wrapParagraph(paragraph: string, font: string, maxWidth: number): string[] {
  if (maxWidth <= 0) return [paragraph]
  if (measureLine(paragraph, font) <= maxWidth) return [paragraph]
  const lines: string[] = []
  let line = ''
  for (const token of tokenize(paragraph)) {
    const candidate = line + token
    if (line && measureLine(candidate, font) > maxWidth) {
      lines.push(line.replace(/\s+$/, ''))
      line = token === ' ' ? '' : token
      if (measureLine(line, font) > maxWidth) {
        const broken = hardBreak(line, font, maxWidth)
        if (broken.length) {
          lines.push(...broken.slice(0, -1))
          line = broken[broken.length - 1]
        }
      }
    } else if (!line && measureLine(token, font) > maxWidth) {
      const broken = hardBreak(token, font, maxWidth)
      lines.push(...broken.slice(0, -1))
      line = broken[broken.length - 1] ?? ''
    } else {
      line = candidate
    }
  }
  if (line) lines.push(line.replace(/\s+$/, ''))
  return lines.length ? lines : ['']
}

export interface TextLayout {
  lines: string[]
  width: number
  height: number
  lineHeight: number
}

const layoutCache = new Map<string, TextLayout>()

/**
 * 排版文本。
 * wrapWidth 为 null 表示按最长行自动撑宽；否则按 wrapWidth 折行。
 */
export function layoutText(
  text: string,
  fontSize: number,
  fontFamily: number,
  wrapWidth: number | null,
): TextLayout {
  const font = getFontDesc(fontSize, fontFamily)
  const key = `${text}\u0000${font}\u0000${wrapWidth ?? 'auto'}`
  const cached = layoutCache.get(key)
  if (cached) return cached

  const lineHeight = fontSize * LINE_HEIGHT
  const rawParagraphs = text.length ? text.split('\n') : ['']
  const lines: string[] = []
  for (const p of rawParagraphs) {
    if (p === '') {
      lines.push('')
      continue
    }
    if (wrapWidth == null) lines.push(p)
    else lines.push(...wrapParagraph(p, font, wrapWidth))
  }
  let maxWidth = 0
  for (const line of lines) {
    const w = measureLine(line, font)
    if (w > maxWidth) maxWidth = w
  }
  const layout: TextLayout = {
    lines,
    width: wrapWidth == null ? Math.max(maxWidth, 1) : Math.max(wrapWidth, maxWidth),
    height: Math.max(lines.length * lineHeight, lineHeight),
    lineHeight,
  }
  if (layoutCache.size > MAX_CACHE) layoutCache.clear()
  layoutCache.set(key, layout)
  return layout
}

export function naturalTextWidth(text: string, fontSize: number, fontFamily: number): number {
  const font = getFontDesc(fontSize, fontFamily)
  let max = 0
  for (const line of text.split('\n')) {
    max = Math.max(max, measureLine(line, font))
  }
  return Math.max(max, 1)
}
