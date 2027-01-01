/**
 * 保存 Worker：重建元素对象 → 序列化 → 写 IndexedDB（当前文档 + 可选快照）。
 * 这里跑的都是「重活」，跑在 Worker 线程上，主线程只负责递数据。
 */
import { expandPersistPayload } from './persist'
import type { PersistRequestBody, PersistResponseBody, PersistPayload } from './persist'
import { maybeSaveSnapshot, saveCurrent } from './storage'
import type { SceneDocument } from './types'

self.onmessage = async (ev: MessageEvent<PersistRequestBody>) => {
  const { id, payload, snapshot } = ev.data
  const t0 = performance.now()
  let reply: PersistResponseBody
  try {
    const doc = toDocument(payload)
    await saveCurrent(doc)
    let wrote = false
    if (snapshot) wrote = await maybeSaveSnapshot(doc, true)
    reply = { id, ok: true, at: Date.now(), snapshot: wrote, ms: performance.now() - t0 }
  } catch (err) {
    reply = {
      id,
      ok: false,
      at: Date.now(),
      snapshot: false,
      ms: performance.now() - t0,
      error: err instanceof Error ? err.message : String(err),
    }
  }
  ;(self as unknown as Worker).postMessage(reply)
}

function toDocument(payload: PersistPayload): SceneDocument {
  return {
    type: 'excalidraw',
    version: 2,
    source: 'paperboard',
    elements: expandPersistPayload(payload),
    appState: payload.appState,
    files: payload.files,
  }
}
