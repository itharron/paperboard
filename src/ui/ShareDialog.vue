<script setup lang="ts">
import { inject, onMounted, ref } from 'vue'
import Modal from './Modal.vue'
import { BOARD_KEY } from './context'

const emit = defineEmits<{ close: [] }>()
const boardRef = inject(BOARD_KEY)!
const link = ref('')
const copied = ref(false)

onMounted(() => {
  link.value = boardRef.value?.buildShareLink() ?? ''
})

async function copy() {
  try {
    await navigator.clipboard.writeText(link.value)
    copied.value = true
    setTimeout(() => (copied.value = false), 1600)
  } catch {
    const el = document.querySelector<HTMLTextAreaElement>('.share-textarea')
    el?.select()
  }
}
</script>

<template>
  <Modal title="只读分享链接" :width="520" @close="emit('close')">
    <div style="font-size: 12px; color: var(--text-dim); line-height: 1.7">
      整份场景 JSON 用 lz-string 压缩后塞进 URL 的 <code>#</code> 后面，打开链接即可查看，不需要任何服务器。
      收到链接的人只能浏览与缩放，不能编辑（页面上仍可「导入到我的画布」再编辑）。
    </div>
    <textarea
      class="share-textarea"
      readonly
      :value="link"
      style="
        width: 100%;
        height: 110px;
        resize: none;
        border-radius: 8px;
        border: 1px solid var(--panel-border-strong);
        background: var(--bg);
        color: var(--text);
        font-family: ui-monospace, Consolas, monospace;
        font-size: 11px;
        padding: 8px;
        outline: none;
        user-select: text;
      "
    ></textarea>
    <div class="form-row">
      <span class="label">链接长度：{{ link.length }} 字符</span>
      <span class="label">场景元素：{{ boardRef?.snapshot().elementCount ?? 0 }} 个</span>
    </div>
    <template #footer>
      <button class="btn ghost" @click="emit('close')">关闭</button>
      <button class="btn" @click="copy">{{ copied ? '已复制' : '复制链接' }}</button>
    </template>
  </Modal>
</template>
