/**
 * 桌面壳（Tauri）适配层。
 * 网页环境下 isDesktop() 恒为 false，所有行为与原来的浏览器实现完全一致。
 */

type Notice = (message: string, isError?: boolean) => void

let notice: Notice = () => {}

/** App 挂载时注入提示通道（桌面版借它弹 toast） */
export function setDesktopNotice(fn: Notice) {
  notice = fn
}

export function isDesktop(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message
  return String(err)
}

async function invokeCommand<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const api = await import('@tauri-apps/api/core')
  return api.invoke<T>(command, args)
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const url = String(reader.result ?? '')
      resolve(url.slice(url.indexOf(',') + 1))
    }
    reader.onerror = () => reject(reader.error ?? new Error('读取内容失败'))
    reader.readAsDataURL(blob)
  })
}

/** 桌面版「另存为」：走系统保存对话框写盘，替代浏览器的下载目录行为 */
export async function saveBlobNative(blob: Blob, filename: string) {
  try {
    const contents = await blobToBase64(blob)
    const path = await invokeCommand<string | null>('save_binary_file', { filename, contents })
    if (path) notice(`已保存到 ${path}`)
  } catch (err) {
    notice(`保存失败：${errorText(err)}`, true)
  }
}

/** 启动参数里带了 .excalidraw / .json 时，取回文件内容（取完即清空） */
export async function takeStartupDocument(): Promise<unknown> {
  if (!isDesktop()) return null
  try {
    return await invokeCommand<unknown>('take_startup_document')
  } catch (err) {
    notice(`打开启动文件失败：${errorText(err)}`, true)
    return null
  }
}
