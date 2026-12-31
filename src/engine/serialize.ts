import { normalizeElement, UI_ONLY_TYPES } from './element'
import type { AppStateDoc, PbElement, SceneDocument, BinaryFileData } from './types'
import type { Scene } from './scene'
import LZString from 'lz-string'

export const SOURCE = 'paperboard'
export const SHARE_PREFIX = '#json='

export function sceneToDocument(scene: Scene, appState: AppStateDoc): SceneDocument {
  return {
    type: 'excalidraw',
    version: 2,
    source: SOURCE,
    elements: JSON.parse(JSON.stringify(scene.elements)) as PbElement[],
    appState: { ...appState },
    files: JSON.parse(JSON.stringify(scene.files)) as Record<string, BinaryFileData>,
  }
}

export function documentToJSON(doc: SceneDocument): string {
  return JSON.stringify(doc, null, 2)
}

export interface ParsedDocument {
  elements: PbElement[]
  files: Record<string, BinaryFileData>
  appState: Partial<AppStateDoc>
  /** 导入外部文件时产生的降级说明（用于提示用户「哪些内容被近似处理」） */
  warnings?: string[]
}

/** 外部文件里被降级的类型统计文案（同类按标签合并计数） */
function buildWarnings(degraded: Map<string, { to: string; count: number }>): string[] {
  const merged = new Map<string, { to: string; count: number }>()
  for (const [from, info] of degraded) {
    const label =
      from === 'embeddable' || from === 'iframe' ? '网页嵌入' : from === 'magicframe' ? '魔法画板' : from
    const entry = merged.get(label) ?? { to: info.to, count: 0 }
    entry.count += info.count
    merged.set(label, entry)
  }
  return [...merged].map(
    ([label, info]) =>
      `${info.count} 个「${label}」已降级为${info.to === 'frame' ? '画板' : '矩形'}`,
  )
}

export function parseDocument(raw: unknown): ParsedDocument {
  if (!raw || typeof raw !== 'object') throw new Error('文件内容不是有效 JSON 对象')
  const doc = raw as Partial<SceneDocument> & { elements?: unknown }
  if (!Array.isArray(doc.elements)) throw new Error('缺少 elements 字段')
  // 外部文件（Excalidraw 原生导出）里的自由笔存的是设备压感，需要按 Excalidraw 语义渲染
  const external = doc.source !== SOURCE
  const degraded = new Map<string, { to: string; count: number }>()
  const elements: PbElement[] = []
  for (const item of doc.elements as Partial<PbElement>[]) {
    if (!item || (item as PbElement).isDeleted) continue
    const rawType = typeof item.type === 'string' ? item.type : ''
    // Excalidraw 的 selection 只是框选辅助对象，不是画布内容
    if (UI_ONLY_TYPES.has(rawType)) continue
    const el = normalizeElement(item)
    if (rawType && rawType !== el.type) {
      const entry = degraded.get(rawType) ?? { to: el.type, count: 0 }
      entry.count++
      degraded.set(rawType, entry)
    }
    if (external && el.type === 'freedraw' && !el.pressureMode) el.pressureMode = 'device'
    elements.push(el)
  }
  // Excalidraw 用分数索引（字符串字典序）表达图层顺序，数组顺序不一定是绘制顺序
  if (elements.length > 1 && elements.every((el) => typeof el.index === 'string')) {
    elements.sort((a, b) => (a.index! < b.index! ? -1 : a.index! > b.index! ? 1 : 0))
  }
  const files = (doc.files ?? {}) as Record<string, BinaryFileData>
  const warnings = buildWarnings(degraded)
  return { elements, files, appState: (doc.appState ?? {}) as Partial<AppStateDoc>, warnings }
}

export function parseDocumentText(text: string): ParsedDocument {
  return parseDocument(JSON.parse(text))
}

/** 场景 JSON → lz-string → URI 安全字符串 */
export function buildShareHash(doc: SceneDocument): string {
  const json = JSON.stringify(doc)
  return SHARE_PREFIX + LZString.compressToEncodedURIComponent(json)
}

export function parseShareHash(hash: string): ParsedDocument | null {
  if (!hash) return null
  const clean = hash.startsWith('#') ? hash.slice(1) : hash
  if (!clean.startsWith('json=')) return null
  const payload = clean.slice('json='.length)
  if (!payload) return null
  try {
    const json = LZString.decompressFromEncodedURIComponent(payload)
    if (!json) return null
    return parseDocument(JSON.parse(json))
  } catch {
    return null
  }
}

export function defaultAppState(overrides: Partial<AppStateDoc> = {}): AppStateDoc {
  return {
    viewBackgroundColor: '#ffffff',
    gridSize: 20,
    scrollX: 0,
    scrollY: 0,
    zoom: 1,
    ...overrides,
  }
}
