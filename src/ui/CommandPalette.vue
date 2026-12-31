<script setup lang="ts">
import { computed, inject, nextTick, onMounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { BOARD_KEY } from './context'
import { buildActions, fuzzyScore, type Action } from './actions'

const props = defineProps<{
  open: boolean
  openDialog: (name: 'export' | 'share' | 'snapshots' | 'help' | 'library' | 'prefs') => void
  toggleTheme: () => void
  toast: (message: string) => void
}>()

const emit = defineEmits<{ close: [] }>()
const boardRef = inject(BOARD_KEY)!
const query = ref('')
const activeIndex = ref(0)
const inputRef = ref<HTMLInputElement | null>(null)
const listRef = ref<HTMLElement | null>(null)

const actions = computed<Action[]>(() => {
  const board = boardRef.value
  if (!board) return []
  return buildActions({
    board,
    openDialog: (name) => {
      emit('close')
      props.openDialog(name)
    },
    toggleTheme: () => {
      emit('close')
      props.toggleTheme()
    },
    toast: props.toast,
  })
})

const filtered = computed(() => {
  const q = query.value.trim()
  const items = actions.value.map((action) => ({
    action,
    score: fuzzyScore(q, `${action.label} ${action.group} ${action.keys ?? ''}`),
  }))
  return items
    .filter((item) => item.score !== null)
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
    .slice(0, 40)
    .map((item) => item.action)
})

watch(filtered, () => {
  activeIndex.value = 0
})

watch(
  () => props.open,
  async (open) => {
    if (open) {
      query.value = ''
      activeIndex.value = 0
      await nextTick()
      inputRef.value?.focus()
    }
  },
)

onMounted(() => {
  if (props.open) inputRef.value?.focus()
})

function run(action: Action) {
  emit('close')
  setTimeout(() => action.run(), 0)
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.preventDefault()
    emit('close')
    return
  }
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    activeIndex.value = (activeIndex.value + 1) % Math.max(filtered.value.length, 1)
    scrollActiveIntoView()
    return
  }
  if (e.key === 'ArrowUp') {
    e.preventDefault()
    activeIndex.value = (activeIndex.value - 1 + filtered.value.length) % Math.max(filtered.value.length, 1)
    scrollActiveIntoView()
    return
  }
  if (e.key === 'Enter') {
    e.preventDefault()
    const action = filtered.value[activeIndex.value]
    if (action) run(action)
  }
}

function scrollActiveIntoView() {
  nextTick(() => {
    const el = listRef.value?.querySelector('.palette-item.is-active') as HTMLElement | null
    el?.scrollIntoView({ block: 'nearest' })
  })
}
</script>

<template>
  <div v-if="open" class="overlay" style="padding-top: 14vh" @pointerdown.self="emit('close')">
    <div class="dialog palette" style="padding: 0">
      <input
        ref="inputRef"
        v-model="query"
        class="palette-input"
        placeholder="搜索命令…（例如：矩形、导出、深色）"
        @keydown="onKeydown"
      />
      <div ref="listRef" class="palette-list">
        <div
          v-for="(action, index) in filtered"
          :key="action.id"
          class="palette-item"
          :class="{ 'is-active': index === activeIndex }"
          @pointerenter="activeIndex = index"
          @click="run(action)"
        >
          <span class="label">{{ action.label }}</span>
          <span class="hint">{{ action.group }}</span>
          <span v-if="action.keys" class="kbd">{{ action.keys }}</span>
        </div>
        <div v-if="!filtered.length" class="palette-empty">没有匹配的命令</div>
      </div>
    </div>
  </div>
</template>
