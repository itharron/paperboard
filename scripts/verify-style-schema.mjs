/**
 * 本轮专项自检：属性面板按工具/元素 schema 条件渲染、折叠持久化与快捷键、
 * 橡皮尺寸、图片等比缩放。
 * 用法：node scripts/verify-style-schema.mjs（需 dev server + 9222 调试端口的 Chrome）
 */
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const PORT = process.env.CDP_PORT ?? '9222'
const URL_BASE = process.env.APP_URL ?? 'http://localhost:5173/'
const EVIDENCE_DIR =
  process.env.EVIDENCE_DIR ?? 'D:\\itharron\\Documents\\Trae-CN\\temp_20261231_01\\paperboard-evidence'

let msgId = 0
let ws
const pending = new Map()
const results = []

function check(name, ok, detail) {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  —  ${detail}` : ''}`)
}

function send(method, params = {}) {
  const id = ++msgId
  ws.send(JSON.stringify({ id, method, params }))
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function evaluate(expression) {
  const res = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  })
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.text + ' ' + (res.exceptionDetails.exception?.description ?? ''))
  }
  return res.result.value
}

async function mouse(type, x, y, buttons = 0, modifiers = 0) {
  await send('Input.dispatchMouseEvent', {
    type,
    x,
    y,
    button: buttons ? 'left' : 'none',
    buttons,
    modifiers,
    clickCount: type === 'mouseMoved' ? 0 : 1,
    pointerType: 'mouse',
  })
}

async function key(keyName, code, vk, modifiers = 0) {
  const base = { key: keyName, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers }
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...base })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
  await sleep(80)
}

async function drag(x1, y1, x2, y2, steps = 8, modifiers = 0) {
  await mouse('mouseMoved', x1, y1, 0, modifiers)
  await mouse('mousePressed', x1, y1, 1, modifiers)
  for (let i = 1; i <= steps; i++) {
    const t = i / steps
    await mouse('mouseMoved', x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, 1, modifiers)
    await sleep(16)
  }
  await mouse('mouseReleased', x2, y2, 1, modifiers)
  await sleep(180)
}

async function screenshot(name) {
  const res = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(EVIDENCE_DIR, `${name}.png`), Buffer.from(res.data, 'base64'))
}

async function connect() {
  const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json())
  const page = list.find((t) => t.type === 'page' && t.url.includes('localhost:5173'))
  if (!page) throw new Error('没有找到 localhost:5173 页面，请先用 --remote-debugging-port=9222 启动 Chrome')
  ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = () => reject(new Error('CDP WebSocket 连接失败'))
  })
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data)
    if (msg.method === 'Runtime.exceptionThrown') {
      console.log(
        '  [页面异常]',
        msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text,
      )
      return
    }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(JSON.stringify(msg.error)))
      else resolve(msg.result)
    }
  }
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Network.enable')
  // 关掉 HTTP 缓存，避免 reload 后仍跑上一版源码（Vite 的 304 会被 Chromium 复用）
  await send('Network.setCacheDisabled', { cacheDisabled: true })
  await send('Page.bringToFront').catch(() => {})
  await sleep(200)
}

async function reload() {
  await send('Page.navigate', { url: URL_BASE })
  for (let i = 0; i < 60; i++) {
    const ok = await evaluate('typeof window.__paperboard !== "undefined"').catch(() => false)
    if (ok) break
    await sleep(100)
  }
  await sleep(600)
}

/** 面板上实际渲染出来的字段标签（透明度这类带数值的取第一个 span） */
const fieldLabels = () =>
  evaluate(`[...document.querySelectorAll('.style-panel .field-label')].map((el) =>
    (el.firstElementChild ? el.firstElementChild.textContent : el.textContent).trim())`)

const labelsEqual = (expected) => JSON.stringify(expected)

/** 直接往场景里塞一个探针元素并选中，避免依赖绘制手势 */
async function makeElement(type, extra = {}) {
  return evaluate(`(() => {
    const el = Object.assign({
      id: 'probe-' + Math.random().toString(36).slice(2),
      type: ${JSON.stringify(type)},
      x: 200, y: 200, width: 160, height: 90, angle: 0,
      strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid',
      strokeStyle: 'solid', strokeWidth: 2, roughness: 1, opacity: 100,
      seed: 1234, versionNonce: 1, version: 1, groupIds: [], isDeleted: false,
      boundElements: null, containerId: null, startBinding: null, endBinding: null,
      text: '', fontSize: 20, fontFamily: 1, textAlign: 'left', points: [],
      roundness: null, locked: false, frameId: null, link: null,
    }, ${JSON.stringify(extra)})
    __paperboard.scene.add(el)
    __paperboard.scene.touch()
    __paperboard.setSelection([el.id])
    __paperboard.requestStaticRender()
    return el.id
  })()`)
}

const reset = async () => {
  await evaluate('__paperboard.newDocument(); __paperboard.resetZoom(); __paperboard.setTool("selection"); 1')
  await evaluate('__paperboard.resetPreferences(); 1')
  await sleep(220)
}

/** 单个元素的手柄屏幕坐标（clientX/clientY） */
const handles = (index = 0) =>
  evaluate(`(() => {
    const el = __paperboard.scene.elements[${index}]
    const r = document.querySelector('.canvas-host').getBoundingClientRect()
    const at = (x, y) => {
      const s = __paperboard.toScreen(x, y)
      return { x: r.left + s[0], y: r.top + s[1] }
    }
    return {
      se: at(el.x + el.width, el.y + el.height),
      e: at(el.x + el.width, el.y + el.height / 2),
      nw: at(el.x, el.y),
    }
  })()`)

const sizeOf = (index = 0) =>
  evaluate(`(() => { const el = __paperboard.scene.elements[${index}]; return { w: Math.round(el.width * 100) / 100, h: Math.round(el.height * 100) / 100 } })()`)

async function main() {
  if (!existsSync(EVIDENCE_DIR)) mkdirSync(EVIDENCE_DIR, { recursive: true })
  await connect()
  await reload()

  /* ===================== 1. 按工具 / 元素类型条件渲染 ===================== */
  await reset()
  await evaluate('__paperboard.setSelection([]); __paperboard.setTool("selection"); 1')
  await sleep(150)
  const noSel = await evaluate('document.querySelectorAll(".style-panel").length')
  check('选择工具未选中元素：不渲染任何绘制属性', noSel === 0, `面板节点数 ${noSel}`)

  await makeElement('rectangle')
  await sleep(150)
  let labels = await fieldLabels()
  check(
    '矩形：描边/填充/填充样式/线宽/虚线/粗糙度/透明度/圆角',
    JSON.stringify(labels) ===
      labelsEqual(['描边', '背景', '填充样式', '描边宽度', '描边风格', '粗糙度', '不透明度', '圆角', '层级', '操作']),
    `[${labels}]`,
  )
  await screenshot('schema-01-rectangle')

  for (const [type, name] of [
    ['diamond', '菱形'],
    ['ellipse', '椭圆'],
  ]) {
    await evaluate('__paperboard.newDocument(); 1')
    await makeElement(type)
    await sleep(150)
    labels = await fieldLabels()
    check(
      `${name}：同矩形但无圆角`,
      JSON.stringify(labels) ===
        labelsEqual(['描边', '背景', '填充样式', '描边宽度', '描边风格', '粗糙度', '不透明度', '层级', '操作']),
      `[${labels}]`,
    )
  }

  await evaluate('__paperboard.newDocument(); __paperboard.setSelection([]); __paperboard.setTool("freedraw"); 1')
  await sleep(150)
  labels = await fieldLabels()
  check(
    '手绘：描边/线宽/透明度/笔锋强度',
    JSON.stringify(labels) === labelsEqual(['描边', '描边宽度', '不透明度', '笔锋强度']),
    `[${labels}]`,
  )
  await screenshot('schema-02-freedraw')

  await evaluate('__paperboard.setTool("line"); 1')
  await sleep(150)
  labels = await fieldLabels()
  check(
    '直线：描边/线宽/虚线/透明度',
    JSON.stringify(labels) === labelsEqual(['描边', '描边宽度', '描边风格', '不透明度']),
    `[${labels}]`,
  )

  await evaluate('__paperboard.setTool("arrow"); 1')
  await sleep(150)
  labels = await fieldLabels()
  check(
    '箭头：直线那套 + 起点/终点样式',
    JSON.stringify(labels) === labelsEqual(['描边', '描边宽度', '描边风格', '不透明度', '箭头样式']),
    `[${labels}]`,
  )

  await evaluate('__paperboard.newDocument(); 1')
  await makeElement('text', { text: '探针文字', originalText: '探针文字', width: 120, height: 26 })
  await sleep(150)
  labels = await fieldLabels()
  check(
    '文本：字号/字体/文字色/透明度/对齐',
    JSON.stringify(labels) === labelsEqual(['字号', '字体', '文字色', '不透明度', '对齐', '层级', '操作']),
    `[${labels}]`,
  )
  await screenshot('schema-03-text')

  await evaluate('__paperboard.newDocument(); 1')
  await makeElement('image', { fileId: 'probe-missing-file' })
  await sleep(150)
  labels = await fieldLabels()
  check(
    '图片：只保留透明度',
    JSON.stringify(labels) === labelsEqual(['不透明度', '层级', '操作']),
    `[${labels}]`,
  )

  await evaluate('__paperboard.newDocument(); __paperboard.setSelection([]); __paperboard.setTool("eraser"); 1')
  await sleep(150)
  labels = await fieldLabels()
  const eraserSizeShown = await evaluate(
    'document.querySelector(".style-panel input[type=range]")?.getAttribute("max")',
  )
  check('橡皮：只有橡皮尺寸', JSON.stringify(labels) === labelsEqual(['橡皮尺寸']) && eraserSizeShown === '64', `[${labels}] max=${eraserSizeShown}`)
  await screenshot('schema-04-eraser')

  await evaluate('__paperboard.newDocument(); __paperboard.setTool("selection"); 1')
  const a = await makeElement('rectangle')
  const b = await makeElement('text', { text: 'T', width: 60, height: 26, x: 400, y: 200 })
  await evaluate(`__paperboard.setSelection([${JSON.stringify(a)}, ${JSON.stringify(b)}]); 1`)
  await sleep(150)
  labels = await fieldLabels()
  check(
    '多选：按元素类型取并集，无关项仍不渲染',
    JSON.stringify(labels) ===
      labelsEqual([
        '字号',
        '字体',
        '描边',
        '背景',
        '填充样式',
        '描边宽度',
        '描边风格',
        '粗糙度',
        '不透明度',
        '圆角',
        '对齐',
        '层级',
        '操作',
      ]),
    `[${labels}]`,
  )

  /* ===================== 2. 折叠 / 快捷键 / 持久化 ===================== */
  await evaluate('__paperboard.newDocument(); __paperboard.setSelection([]); __paperboard.setTool("rectangle"); 1')
  await sleep(150)
  const beforeCollapse = await evaluate('!!document.querySelector(".style-panel")')
  await key('p', 'KeyP', 80, 10) // Ctrl+Shift+P
  await sleep(250)
  const collapsed = await evaluate(`({
    panel: !!document.querySelector('.style-panel'),
    reopen: !!document.querySelector('.style-panel-reopen'),
    pref: __paperboard.prefs.showStylePanel,
    stored: JSON.parse(localStorage.getItem('paperboard:prefs:v1')).showStylePanel,
    snapshot: __paperboard.snapshot().prefs.showStylePanel,
  })`)
  check(
    'Ctrl+Shift+P 折叠：面板隐藏、出现展开按钮、偏好已持久化',
    beforeCollapse && !collapsed.panel && collapsed.reopen && collapsed.pref === false && collapsed.stored === false && collapsed.snapshot === false,
    JSON.stringify(collapsed),
  )
  await screenshot('schema-05-collapsed')

  await reload()
  const afterReload = await evaluate(`({
    panel: !!document.querySelector('.style-panel'),
    reopen: !!document.querySelector('.style-panel-reopen'),
    pref: __paperboard.prefs.showStylePanel,
  })`)
  check(
    '刷新后折叠状态依旧（localStorage 持久化生效）',
    !afterReload.panel && afterReload.reopen && afterReload.pref === false,
    JSON.stringify(afterReload),
  )

  await evaluate('__paperboard.setTool("rectangle"); 1')
  await sleep(120)
  await evaluate('document.querySelector(".style-panel-reopen").click(); 1')
  await sleep(250)
  const reopened = await evaluate(`({
    panel: !!document.querySelector('.style-panel'),
    reopen: !!document.querySelector('.style-panel-reopen'),
    pref: __paperboard.prefs.showStylePanel,
    stored: JSON.parse(localStorage.getItem('paperboard:prefs:v1')).showStylePanel,
  })`)
  check(
    '点击展开按钮恢复面板并写回偏好',
    reopened.panel && !reopened.reopen && reopened.pref === true && reopened.stored === true,
    JSON.stringify(reopened),
  )
  await screenshot('schema-06-reopened')

  /* ===================== 3. 橡皮尺寸 ===================== */
  await evaluate('__paperboard.newDocument(); __paperboard.setSelection([]); 1')
  await makeElement('rectangle', { x: 200, y: 200, width: 100, height: 60 })
  await sleep(120)
  await evaluate('__paperboard.setSelection([]); __paperboard.setEraserSize(4); __paperboard.eraseAt(310, 230); 1')
  const leftSmall = await evaluate('__paperboard.scene.elements.length')
  await evaluate('__paperboard.setEraserSize(20); __paperboard.eraseAt(310, 230); 1')
  const leftBig = await evaluate('__paperboard.scene.elements.length')
  const sizePref = await evaluate('__paperboard.prefs.eraserSize')
  check(
    '橡皮尺寸参与擦除半径（距边 10px：4 擦不掉、20 擦掉）',
    leftSmall === 1 && leftBig === 0 && sizePref === 20,
    `尺寸4 剩 ${leftSmall} 个 / 尺寸20 剩 ${leftBig} 个 / 偏好 ${sizePref}`,
  )

  /* ===================== 4. 图片等比缩放 ===================== */
  await evaluate('__paperboard.newDocument(); __paperboard.setTool("selection"); 1')
  await makeElement('image', { x: 300, y: 200, width: 200, height: 100, fileId: 'probe-missing-file' })
  await evaluate('__paperboard.selectionRevealed = true; __paperboard.requestRender(); 1')
  await sleep(200)
  let h = await handles(0)
  await drag(h.se.x, h.se.y, h.se.x + 80, h.se.y + 10)
  const corner = await sizeOf(0)
  check(
    '图片拖角：锁定 2:1 宽高比（不被横向拉伸）',
    Math.abs(corner.w / corner.h - 2) < 0.02 && corner.w !== 280,
    `拖角 +80/+10 → ${corner.w}x${corner.h}（比例 ${(corner.w / corner.h).toFixed(2)}）`,
  )
  await screenshot('schema-07-image-corner-aspect')

  h = await handles(0)
  await drag(h.e.x, h.e.y, h.e.x + 60, h.e.y)
  const edge = await sizeOf(0)
  check(
    '图片拖边：单轴拉伸，高度不变',
    Math.abs(edge.h - corner.h) < 0.5 && edge.w > corner.w + 40,
    `拖右边 +60 → ${edge.w}x${edge.h}`,
  )

  await evaluate('__paperboard.newDocument(); 1')
  await makeElement('image', { x: 300, y: 200, width: 200, height: 100, fileId: 'probe-missing-file' })
  await evaluate('__paperboard.selectionRevealed = true; __paperboard.requestRender(); 1')
  await sleep(200)
  h = await handles(0)
  await drag(h.se.x, h.se.y, h.se.x + 80, h.se.y + 10, 8, 8) // Shift
  const shiftCorner = await sizeOf(0)
  check(
    '图片拖角 + Shift：临时改为自由缩放',
    Math.abs(shiftCorner.w - 280) < 1 && Math.abs(shiftCorner.h - 110) < 1,
    `拖角 +80/+10 → ${shiftCorner.w}x${shiftCorner.h}（比例 ${(shiftCorner.w / shiftCorner.h).toFixed(2)}）`,
  )

  await evaluate('__paperboard.newDocument(); 1')
  await makeElement('rectangle', { x: 300, y: 200, width: 200, height: 100 })
  await evaluate('__paperboard.selectionRevealed = true; __paperboard.requestRender(); 1')
  await sleep(200)
  h = await handles(0)
  await drag(h.se.x, h.se.y, h.se.x + 80, h.se.y + 10)
  const rectFree = await sizeOf(0)
  check(
    '矩形拖角（无 Shift）：仍是自由缩放',
    Math.abs(rectFree.w - 280) < 1 && Math.abs(rectFree.h - 110) < 1,
    `拖角 +80/+10 → ${rectFree.w}x${rectFree.h}`,
  )

  await evaluate('__paperboard.newDocument(); 1')
  await makeElement('rectangle', { x: 300, y: 200, width: 200, height: 100 })
  await evaluate('__paperboard.selectionRevealed = true; __paperboard.requestRender(); 1')
  await sleep(200)
  h = await handles(0)
  await drag(h.se.x, h.se.y, h.se.x + 80, h.se.y + 10, 8, 8) // Shift
  const rectShift = await sizeOf(0)
  check(
    '矩形拖角 + Shift：约束等比',
    Math.abs(rectShift.w / rectShift.h - 2) < 0.02 && rectShift.w !== 280,
    `拖角 +80/+10 → ${rectShift.w}x${rectShift.h}（比例 ${(rectShift.w / rectShift.h).toFixed(2)}）`,
  )

  const failed = results.filter((r) => !r.ok)
  console.log(`\n共 ${results.length} 项：通过 ${results.length - failed.length}，失败 ${failed.length}`)
  if (failed.length) {
    console.log('失败项：')
    for (const f of failed) console.log(` - ${f.name}`)
  }
  process.exit(failed.length ? 1 : 0)
}

main().catch((err) => {
  console.error('自检中断：', err)
  process.exit(2)
})
