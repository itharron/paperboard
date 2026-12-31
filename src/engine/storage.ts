import { createStore, get, set } from 'idb-keyval'
import type { SceneDocument } from './types'

const store = createStore('paperboard', 'kv')
const KEY_CURRENT = 'scene:current'
const KEY_SNAPSHOTS = 'scene:snapshots'
const MAX_SNAPSHOTS = 12
const SNAPSHOT_INTERVAL = 90 * 1000

export interface SnapshotMeta {
  id: string
  ts: number
  elements: number
  doc: SceneDocument
}

export async function saveCurrent(doc: SceneDocument) {
  await set(KEY_CURRENT, doc, store)
}

export async function loadCurrent(): Promise<SceneDocument | null> {
  const doc = await get<SceneDocument>(KEY_CURRENT, store)
  return doc ?? null
}

export async function clearCurrent() {
  await set(KEY_CURRENT, null, store)
}

export async function listSnapshots(): Promise<SnapshotMeta[]> {
  const snaps = (await get<SnapshotMeta[]>(KEY_SNAPSHOTS, store)) ?? []
  return snaps.sort((a, b) => b.ts - a.ts)
}

/**
 * 自动快照：距离上一个快照超过 intervalMs（默认 90 秒）才写入，最多保留 12 个。
 */
export async function maybeSaveSnapshot(doc: SceneDocument, force = false, intervalMs = SNAPSHOT_INTERVAL): Promise<boolean> {
  const snaps = await listSnapshots()
  const last = snaps[0]
  const now = Date.now()
  if (!force && last && now - last.ts < Math.max(5_000, intervalMs)) return false
  const meta: SnapshotMeta = {
    id: `snap-${now}`,
    ts: now,
    elements: doc.elements.length,
    doc,
  }
  const next = [meta, ...snaps].slice(0, MAX_SNAPSHOTS)
  await set(KEY_SNAPSHOTS, next, store)
  return true
}

export async function saveSnapshotNow(doc: SceneDocument) {
  await maybeSaveSnapshot(doc, true)
}

export async function getSnapshot(id: string): Promise<SceneDocument | null> {
  const snaps = await listSnapshots()
  return snaps.find((s) => s.id === id)?.doc ?? null
}

export async function clearSnapshots() {
  await set(KEY_SNAPSHOTS, [], store)
}
