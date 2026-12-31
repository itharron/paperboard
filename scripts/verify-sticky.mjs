/**
 * 粘滞工具按钮专项自检（Chrome DevTools Protocol 真实点击）。
 * 用法：pnpm dev 起服务 + 带 --remote-debugging-port=9222 的 Chrome 打开页面，然后 node scripts/verify-sticky.mjs
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const PORT = process.env.CDP_PORT ?? '9222'
const URL_BASE = process.env.APP_URL ?? 'http://localhost:5173/'
const EVIDENCE = process.env.EVIDENCE_DIR ?? 'D:\\itharron\\Documents\\Trae-CN\\temp_20261231_01\\paperboard-evidence'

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
  await send('Input.dispatchMouseEvent', {
    type, x, y, button: buttons ? 'left' : 'none', buttons,
    clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'mouse',
  })
}
async function click(x, y) {
  await mouse('mouseMoved', x, y, 0)
  await mouse('mousePressed', x, y, 1)
  await mouse('mouseReleased', x, y, 1)
  await sleep(180)
}
async function drag(x1, y1, x2, y2, steps = 10) {
  await mouse('mouseMoved', x1, y1, 0)
  await mouse('mousePressed', x1, y1, 1)
  for (let i = 1; i <= steps; i++) {
    const t = i / steps
    await mouse('mouseMoved', x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, 1)
    await sleep(14)
  }
  await mouse('mouseReleased', x2, y2, 1)
  await sleep(200)
}
async function screenshot(name) {
  mkdirSync(EVIDENCE, { recursive: true })
  const { data } = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(EVIDENCE, `${name}.png`), Buffer.from(data, 'base64'))
}

async function main() {
  const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json())
  const page = list.find((t) => t.type === 'page' && t.url.includes('localhost:5173'))
  if (!page) throw new Error('没有找到 localhost:5173 的页面')
  ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((res, rej) => {
    ws.onopen = res
    ws.onerror = () => rej(new Error('CDP 连接失败'))
  })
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
  await send('Page.navigate', { url: URL_BASE })
  await sleep(1800)

  /* 0. 无任何已存偏好时：粘滞默认开启，图钉按钮初始为激活态 */
  await evaluate(`localStorage.removeItem('paperboard:prefs:v1'); 1`)
  await send('Page.reload')
  await sleep(2000)
  const fresh = await evaluate(`(() => {
    const btn = document.querySelector('.toolbar .sticky-btn')
    const d = btn?.querySelector('svg path')?.getAttribute('d') ?? ''
    return { pref: __paperboard.prefs.stickyTool, active: btn?.classList.contains('is-active') ?? null, icon: d, magnet: d.includes('M6 4v7.2') }
  })()`)
  check(
    '无已存偏好时粘滞默认开启（图钉按钮初始激活）',
    fresh.pref === true && fresh.active === true,
    `prefs.stickyTool=${fresh.pref}，按钮 is-active=${fresh.active}`,
  )
  check('粘滞按钮图标是图钉（不是 U 形磁铁）', fresh.magnet === false && fresh.icon.includes('4.4'), `路径=${fresh.icon}`)

  await evaluate('__paperboard.newDocument(); __paperboard.resetPreferences(); __paperboard.setStickyTool(false); __paperboard.forceRender(); 1')
  await sleep(200)
  const { w, h } = await evaluate('({ w: window.innerWidth, h: window.innerHeight })')

  /* 1. 位置：选择工具按钮正上方、左边缘对齐、宽度一致 */
  const layout = await evaluate(`(() => {
    const sticky = document.querySelector('.toolbar .sticky-btn')
    const sel = document.querySelector('.toolbar .tool-btn')
    if (!sticky || !sel) return null
    const a = sticky.getBoundingClientRect()
    const b = sel.getBoundingClientRect()
    return {
      sticky: [a.left, a.top, a.width, a.height].map(Math.round),
      sel: [b.left, b.top, b.width, b.height].map(Math.round),
      gap: Math.round(b.top - a.bottom),
      sameLeft: Math.abs(a.left - b.left) < 1,
      sameWidth: Math.abs(a.width - b.width) < 1,
      above: a.bottom <= b.top,
      selTitle: sel.getAttribute('title'),
    }
  })()`)
  check(
    '粘滞按钮在选择工具按钮正上方（同左边缘、同宽、无重叠）',
    !!layout && layout.above && layout.sameLeft && layout.sameWidth && layout.gap >= 0 && layout.gap <= 8,
    layout ? `粘滞按钮 ${layout.sticky.join('x')}，选择按钮 ${layout.sel.join('x')}（${layout.selTitle}），垂直间距 ${layout.gap}px` : '未找到按钮',
  )
  await screenshot('10-sticky-button-off')

  /* 2. 点击按钮：偏好 + 快照 + 偏好对话框三方同步 */
  const before = await evaluate('({ pref: __paperboard.prefs.stickyTool, snap: __paperboard.snapshot().prefs.stickyTool })')
  const stickyCenter = [Math.round(layout.sticky[0] + layout.sticky[2] / 2), Math.round(layout.sticky[1] + layout.sticky[3] / 2)]
  await click(stickyCenter[0], stickyCenter[1])
  const after = await evaluate(`(() => {
    const btn = document.querySelector('.toolbar .sticky-btn')
    return { pref: __paperboard.prefs.stickyTool, snap: __paperboard.snapshot().prefs.stickyTool, active: btn.classList.contains('is-active'), pressed: btn.getAttribute('aria-pressed') }
  })()`)
  check(
    '点击按钮：偏好与按钮激活态同步开启',
    before.pref === false && after.pref === true && after.snap === true && after.active === true && after.pressed === 'true',
    `按钮点击前 pref=${before.pref}/active=false → 点击后 pref=${after.pref}，snapshot=${after.snap}，class is-active=${after.active}，aria-pressed=${after.pressed}`,
  )
  await screenshot('11-sticky-button-on')

  /* 3. 开启后连续画多个图形：工具保持不弹回 */
  await evaluate('__paperboard.setTool("rectangle"); document.querySelector(".canvas-host")?.focus(); 1')
  await sleep(150)
  const toolAfterEach = []
  for (const [i, box] of [[0.28, 0.2], [0.42, 0.2], [0.56, 0.2]].entries()) {
    const [px, py] = box
    await drag(Math.round(w * px), Math.round(h * 0.55), Math.round(w * px) + 90, Math.round(h * 0.55) + 70)
    toolAfterEach.push(await evaluate('__paperboard.tool'))
    void i
  }
  const drawn = await evaluate('__paperboard.scene.count()')
  check(
    '开启后连续画 3 个图形，工具始终保持 rectangle',
    drawn === 3 && toolAfterEach.every((t) => t === 'rectangle'),
    `画完 3 个后工具=${toolAfterEach.join(' → ')}，元素数=${drawn}`,
  )
  await screenshot('12-sticky-draw-three')

  /* 4. 偏好设置里改关：按钮跟着变 */
  await evaluate(`__paperboard.onRequestUI?.({ type: 'prefs' }); 1`)
  await sleep(400)
  const dialogOpen = await evaluate('!!document.querySelector(".dialog")')
  const prefSync = await evaluate(`(() => {
    const cb = [...document.querySelectorAll('.dialog input[type=checkbox]')].find((x) => x.closest('label')?.textContent?.includes('粘滞'))
    if (!cb) return null
    const beforeChecked = cb.checked
    cb.click()
    return { beforeChecked, found: true }
  })()`)
  await sleep(300)
  const afterPrefClick = await evaluate(`(() => {
    const btn = document.querySelector('.toolbar .sticky-btn')
    return { pref: __paperboard.prefs.stickyTool, active: btn.classList.contains('is-active') }
  })()`)
  check(
    '偏好设置里关闭粘滞 → 工具栏按钮同步变为未激活',
    !!prefSync && dialogOpen && prefSync.beforeChecked === true && afterPrefClick.pref === false && afterPrefClick.active === false,
    prefSync ? `对话框打开=${dialogOpen}，对话框内开关点击前=${prefSync.beforeChecked} → 点击后 pref=${afterPrefClick.pref}，按钮 is-active=${afterPrefClick.active}` : '未找到偏好里的粘滞开关',
  )
  await screenshot('13-prefs-sticky-sync')
  await evaluate(`document.querySelector('.dialog-header .icon-btn').click(); 1`)
  await sleep(350)
  const dialogClosed = await evaluate('!document.querySelector(".dialog")')
  check('关闭偏好对话框', dialogClosed)

  /* 5. 再点按钮开启：偏好跟着变（反向同步） */
  await click(stickyCenter[0], stickyCenter[1])
  const backOn = await evaluate('({ pref: __paperboard.prefs.stickyTool, active: document.querySelector(".toolbar .sticky-btn").classList.contains("is-active") })')
  const persisted = await evaluate('JSON.parse(localStorage.getItem("paperboard:prefs:v1") || "{}").stickyTool ?? null')
  check(
    '再次点击按钮：偏好重新开启并持久化',
    backOn.pref === true && backOn.active === true && persisted === true,
    `pref=${backOn.pref}，按钮 is-active=${backOn.active}，localStorage.stickyTool=${persisted}`,
  )

  const passed = results.filter((r) => r.ok).length
  console.log(`\n共 ${results.length} 项，通过 ${passed} 项，失败 ${results.length - passed} 项`)
  console.log('证据目录：' + EVIDENCE)
  ws.close()
  if (passed !== results.length) process.exitCode = 1
}
main().catch((e) => {
  console.error('自检脚本异常：', e)
  process.exitCode = 1
})
