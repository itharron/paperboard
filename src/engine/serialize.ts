import { normalizeElement } from './element'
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
}

export function parseDocument(raw: unknown): ParsedDocument {
  if (!raw || typeof raw !== 'object') throw new Error('文件内容不是有效 JSON 对象')
  const doc = raw as Partial<SceneDocument> & { elements?: unknown }
  if (!Array.isArray(doc.elements)) throw new Error('缺少 elements 字段')
  const elements = (doc.elements as Partial<PbElement>[])
    .filter((el) => el && !(el as PbElement).isDeleted)
    .map((el) => normalizeElement(el))
  const files = (doc.files ?? {}) as Record<string, BinaryFileData>
  return { elements, files, appState: (doc.appState ?? {}) as Partial<AppStateDoc> }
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
