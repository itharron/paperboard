<script setup lang="ts">
import { inject, onMounted, ref } from 'vue'
import Modal from './Modal.vue'
import { BOARD_KEY } from './context'
import type { SnapshotMeta } from '../engine/storage'

const emit = defineEmits<{ close: [] }>()
const boardRef = inject(BOARD_KEY)!
const snapshots = ref<SnapshotMeta[]>([])
const loading = ref(true)

async function refresh() {
  loading.value = true
  snapshots.value = (await boardRef.value?.listSnapshots()) ?? []
  loading.value = false
}

onMounted(refresh)

function formatTime(ts: number) {
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

async function restore(id: string) {
  await boardRef.value?.restoreSnapshot(id)
  emit('close')
}

async function createNow() {
  await boardRef.value?.saveSnapshot()
  await refresh()
}
</script>

<template>
  <Modal title="版本快照" :width="520" @close="emit('close')">
    <div style="font-size: 12px; color: var(--text-dim); line-height: 1.6">
      画布会自动保存到本机 IndexedDB，并每隔约 90 秒留一个快照（最多 12 个）。恢复快照会覆盖当前画布。
    </div>
    <div v-if="loading" class="empty-state">读取中…</div>
    <div v-else-if="!snapshots.length" class="empty-state">还没有快照</div>
    <div v-else style="display: flex; flex-direction: column; gap: 8px">
      <div v-for="item in snapshots" :key="item.id" class="snapshot-item">
        <div style="display: flex; flex-direction: column; gap: 2px">
          <span>{{ formatTime(item.ts) }}</span>
          <span class="meta">{{ item.elements }} 个元素</span>
        </div>
        <button class="btn small ghost" @click="restore(item.id)">恢复</button>
      </div>
    </div>
    <template #footer>
      <button class="btn ghost" @click="createNow">立即创建快照</button>
      <button class="btn ghost" @click="emit('close')">关闭</button>
    </template>
  </Modal>
</template>
