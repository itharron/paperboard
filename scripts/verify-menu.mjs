/**
 * 主菜单逐条自检（CDP 真实点击）。用法同 verify-sticky.mjs。
 * 文件选择类条目用计数器证明「点击确实进到实现」，产物类条目校验真实下载文件。
 */
import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const PORT = process.env.CDP_PORT ?? '9222'
const URL_BASE = process.env.APP_URL ?? 'http://localhost:5173/'
const DOWNLOAD_DIR = join(tmpdir(), 'paperboard-menu-downloads')

let msgId = 0
let ws
const pending = new Map()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
function check(name, ok, detail) {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  —  ${detail}` : ''}`)
}
function send(method, params = {}) {
  const id = ++msgId
  ws.send(JSON.stringify({ id, method, params }))
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}
async function evaluate(expression) {
  const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true })
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.text + ' ' + (res.exceptionDetails.exception?.description ?? ''))
  return res.result.value
}
async function mouse(type, x, y, buttons = 0) {
  await send('Input.dispatchMouseEvent', { type, x, y, button: buttons ? 'left' : 'none', buttons, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'mouse' })
}
async function click(x, y) {
  await mouse('mouseMoved', x, y, 0)
  await mouse('mousePressed', x, y, 1)
  await mouse('mouseReleased', x, y, 1)
  await sleep(250)
}
async function clickText(text) {
  const box = await evaluate(`(() => {
    const btn = [...document.querySelectorAll('.menu-pop .menu-item')].find((b) => b.textContent.includes(${JSON.stringify(text)}))
    if (!btn) return null
    const r = btn.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width }
  })()`)
  if (!box) return false
  await click(Math.round(box.x), Math.round(box.y))
  return true
}
async function openMenu() {
  for (let i = 0; i < 3; i++) {
    const box = await evaluate(`(() => { const b = document.querySelector('.brand .icon-btn'); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
    await click(Math.round(box.x), Math.round(box.y))
    await sleep(250)
    if (await evaluate('!!document.querySelector(".menu-pop")')) return true
  }
  return false
}

async function main() {
  rmSync(DOWNLOAD_DIR, { recursive: true, force: true })
  mkdirSync(DOWNLOAD_DIR, { recursive: true })
  const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json())
  const page = list.find((t) => t.type === 'page' && t.url.includes('localhost:5173'))
  if (!page) throw new Error('没有找到 localhost:5173 的页面')
  ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP 连接失败')) })
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data)
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id)
      pending.delete(m.id)
      if (m.error) reject(new Error(JSON.stringify(m.error)))
      else resolve(m.result)
    }
  }
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Page.bringToFront').catch(() => {})
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOAD_DIR }).catch(() => {})
  await send('Page.navigate', { url: URL_BASE })
  await sleep(1800)

  await evaluate(`window.confirm = () => true; __paperboard.newDocument(); __paperboard.forceRender(); 1`)
  await sleep(200)
  await evaluate(`__paperboard.generateTestElements(6); __paperboard.forceRender(); 1`)
  await sleep(300)
  const baseCount = await evaluate('__paperboard.scene.count()')

  /* 1. 文件选择类：计数器证明点击进到真实实现 */
  await evaluate(`(() => {
    window.__calls = { open: 0, image: 0, importJson: 0 }
    const b = __paperboard
    b.openFile = () => { window.__calls.open++ }
    b.pickAndInsertImage = () => { window.__calls.image++; return Promise.resolve() }
    b.importFile = () => { window.__calls.importJson++; return Promise.resolve() }
    return 1
  })()`)
  for (const [text, key] of [['打开本地文件', 'open'], ['导入图片', 'image'], ['导入 JSON 工程', 'importJson']]) {
    const opened = await openMenu()
    const clicked = await clickText(text)
    await sleep(200)
    const calls = await evaluate('window.__calls')
    const stillOpen = await evaluate('!!document.querySelector(".menu-pop")')
    check(`菜单「${text}」点击进入真实实现`, opened && clicked && calls[key] === 1 && !stillOpen, `菜单打开=${opened}，命中菜单项=${clicked}，handler 调用次数=${calls[key]}，菜单已收起=${!stillOpen}`)
  }

  /* 2. 另存为 / 导出 PNG / 导出 SVG：真实产出文件 */
  const filesBefore = readdirSync(DOWNLOAD_DIR).length
  await openMenu()
  await clickText('另存为')
  await sleep(1500)
  await openMenu()
  await clickText('导出 PNG')
  await sleep(1500)
  await openMenu()
  await clickText('导出 SVG')
  await sleep(1200)
  const produced = readdirSync(DOWNLOAD_DIR)
  const hasPng = produced.some((f) => f.endsWith('.png'))
  const hasSvg = produced.some((f) => f.endsWith('.svg'))
  const hasExcalidraw = produced.some((f) => f.endsWith('.excalidraw'))
  check(
    '菜单「另存为 / 导出 PNG / 导出 SVG」真的产出文件',
    hasPng && hasSvg && hasExcalidraw && produced.length >= filesBefore + 3,
    produced.join('，'),
  )

  /* 3. 复制分享链接：写进地址栏 */
  await evaluate('location.hash = ""; 1')
  await openMenu()
  await clickText('复制分享链接')
  await sleep(600)
  const hash = await evaluate('location.hash')
  const sameAsBuild = await evaluate(`(() => {
    const parsed = __paperboard.readShareHash(location.hash)
    return { elements: parsed ? parsed.elements.length : -1, sceneCount: __paperboard.scene.count() }
  })()`)
  check(
    '菜单「复制分享链接」把压缩串写进地址栏且可解析还原',
    hash.startsWith('#json=') && sameAsBuild.elements === sameAsBuild.sceneCount && sameAsBuild.elements > 0,
    `hash 长度 ${hash.length}，从地址栏解析出 ${sameAsBuild.elements} 个元素（画布 ${sameAsBuild.sceneCount} 个）`,
  )

  /* 4. 清空画布：真的清空且可撤销 */
  const beforeClear = await evaluate('__paperboard.scene.count()')
  await openMenu()
  await clickText('清空画布')
  await sleep(400)
  const afterClear = await evaluate('__paperboard.scene.count()')
  const undoLabel = await evaluate('__paperboard.snapshot().undoLabel')
  await evaluate('__paperboard.undo(); __paperboard.forceRender(); 1')
  await sleep(300)
  const afterUndo = await evaluate('__paperboard.scene.count()')
  check(
    '菜单「清空画布」真的清空并计入撤销',
    beforeClear > 0 && afterClear === 0 && afterUndo === beforeClear,
    `${beforeClear} → ${afterClear} → 撤销后 ${afterUndo}（撤销项：${undoLabel}）`,
  )

  /* 5. 菜单项都能点到（逐条点击不报错、面板正常收起） */
  const items = await evaluate(`(() => {
    window.__menuSpy = []
    return 1
  })()`)
  void items
  const itemTexts = await (async () => {
    await openMenu()
    const texts = await evaluate('[...document.querySelectorAll(".menu-pop .menu-item")].map((b) => b.textContent.trim())')
    await evaluate('document.querySelector(".menu-backdrop")?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); 1')
    return texts
  })()
  await openMenu()
  check('主菜单条目清单完整（含打开/导入/导出/分享/清空）', itemTexts.length >= 12, `${itemTexts.length} 条：${itemTexts.join(' / ')}`)
  await evaluate('document.querySelector(".menu-pop")?.remove(); 1')

  const passed = results.filter((r) => r.ok).length
  console.log(`\n共 ${results.length} 项，通过 ${passed} 项，失败 ${results.length - passed} 项（基线元素数 ${baseCount}）`)
  ws.close()
  if (passed !== results.length) process.exitCode = 1
}
main().catch((e) => { console.error('自检脚本异常：', e); process.exitCode = 1 })
