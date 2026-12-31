import { sceneToScreen, themeColor } from './math'
import { getFontFamily } from './text'
import type { PbElement, Theme, Viewport } from './types'

export interface TextEditorHost {
  onInput: (text: string) => void
  onCommit: () => void
  onCancel: () => void
}

/**
 * 叠在画布上的 contenteditable 文本编辑层。
 * 只负责 DOM 与光标，文本写回与折行由 Board 处理。
 */
export class TextEditor {
  private div: HTMLDivElement | null = null
  private open = false
  private composing = false
  private host: TextEditorHost
  private container: HTMLElement

  constructor(container: HTMLElement, host: TextEditorHost) {
    this.container = container
    this.host = host
  }

  get isOpen() {
    return this.open
  }

  private ensureDiv() {
    if (this.div) return this.div
    const div = document.createElement('div')
    div.setAttribute('contenteditable', 'true')
    div.spellcheck = false
    div.style.cssText = [
      'position:absolute',
      'display:none',
      'outline:none',
      'border:none',
      'margin:0',
      'padding:0',
      'background:transparent',
      'white-space:pre-wrap',
      'overflow-wrap:break-word',
      'word-break:break-word',
      'line-height:1.25',
      'transform-origin:0 0',
      'z-index:20',
      'cursor:text',
      'caret-color:currentColor',
      'min-width:4px',
    ].join(';')
    div.addEventListener('input', () => {
      if (this.composing) return
      this.host.onInput(this.readValue())
    })
    div.addEventListener('blur', () => {
      if (this.open) this.host.onCommit()
    })
    div.addEventListener('compositionstart', () => {
      this.composing = true
    })
    div.addEventListener('compositionend', () => {
      this.composing = false
      this.host.onInput(this.readValue())
    })
    div.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        this.host.onCancel()
      } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        this.host.onCommit()
      }
      e.stopPropagation()
    })
    div.addEventListener('pointerdown', (e) => e.stopPropagation())
    this.container.appendChild(div)
    this.div = div
    return div
  }

  private readValue() {
    const div = this.div!
    const text = div.innerText.replace(/\u00a0/g, ' ')
    return text.replace(/\n$/, '')
  }

  openFor(el: PbElement, viewport: Viewport, theme: Theme, selectAll = false, autoWidth = false) {
    const div = this.ensureDiv()
    this.open = true
    div.style.display = 'block'
    div.textContent = el.text
    this.sync(el, viewport, theme, autoWidth)
    requestAnimationFrame(() => {
      div.focus({ preventScroll: true })
      const selection = window.getSelection()
      if (!selection) return
      const range = document.createRange()
      if (selectAll || !el.text) {
        range.selectNodeContents(div)
      } else {
        range.selectNodeContents(div)
        range.collapse(false)
      }
      selection.removeAllRanges()
      selection.addRange(range)
    })
  }

  /** 元素变化后同步位置与字号 */
  sync(el: PbElement, viewport: Viewport, theme: Theme, autoWidth = false) {
    if (!this.div) return
    const [sx, sy] = sceneToScreen(el.x, el.y, viewport.scrollX, viewport.scrollY, viewport.zoom)
    const zoom = viewport.zoom
    const width = Math.max(el.width * zoom, 8)
    const height = Math.max(el.height * zoom, el.fontSize * zoom * 1.25)
    this.div.style.left = `${sx}px`
    this.div.style.top = `${sy}px`
    if (autoWidth) {
      // 自动宽度：不自动折行，靠输入自然撑宽（提交时再按宽度折行）
      this.div.style.whiteSpace = 'pre'
      this.div.style.width = 'auto'
      this.div.style.minWidth = '4px'
    } else {
      this.div.style.whiteSpace = 'pre-wrap'
      this.div.style.width = `${width}px`
      this.div.style.minWidth = ''
    }
    this.div.style.minHeight = `${height}px`
    this.div.style.fontSize = `${el.fontSize * zoom}px`
    this.div.style.fontFamily = getFontFamily(el.fontFamily)
    this.div.style.color = themeColor(el.strokeColor, theme)
    this.div.style.textAlign = el.textAlign
    this.div.style.transform = el.angle ? `rotate(${el.angle}rad)` : ''
    this.div.style.transformOrigin = `${(el.width * zoom) / 2}px ${(el.height * zoom) / 2}px`
  }

  close() {
    if (!this.div) return
    this.open = false
    this.div.style.display = 'none'
    this.div.textContent = ''
  }

  get element() {
    return this.div
  }
}
