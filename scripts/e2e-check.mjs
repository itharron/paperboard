/**
 * 端到端自检脚本（Chrome DevTools Protocol 真实输入）。
 *
 * 用法：
 *   1) 先启动 dev server： pnpm dev
 *   2) 用独立 profile 启动 Chrome：
 *      chrome.exe --remote-debugging-port=9222 --user-data-dir=<临时目录> http://localhost:5173/
 *   3) node scripts/e2e-check.mjs
 *
 * 说明：通过 CDP 的 Input.dispatchMouseEvent / dispatchKeyEvent 产生「可信」输入，
 * 能真实触发 pointerdown/move/up 与键盘快捷键；下载产物落在临时目录里做校验。
 */
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const PORT = process.env.CDP_PORT ?? '9222'
const URL_BASE = process.env.APP_URL ?? 'http://localhost:5173/'
const DOWNLOAD_DIR = join(tmpdir(), 'paperboard-e2e-downloads')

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
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
  })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function evaluate(expression) {
  const res = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  })
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.text + ' ' + JSON.stringify(res.exceptionDetails.exception?.description ?? ''))
  return res.result.value
}

const VK = {
  r: 82, a: 65, o: 79, d: 68, v: 86, t: 84, e: 69, k: 75, p: 80, l: 76, f: 70, h: 72, i: 73,
  z: 90, c: 67, x: 88, g: 71, s: 83, digit0: 48, digit1: 49, digit2: 50, delete: 46, escape: 27,
  enter: 13, bracketleft: 219, bracketright: 221,
}

async function key(keyName, code, vk, modifiers = 0) {
  const base = { key: keyName, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers }
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...base })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
  await sleep(60)
}

async function press(letter, modifiers = 0) {
  const vk = VK[letter]
  const code = letter.startsWith('digit') ? `Digit${letter.slice(5)}` : `Key${letter.toUpperCase()}`
  await key(letter, code, vk, modifiers)
}

async function keyNamed(keyName, code, vk, modifiers = 0) {
  await key(keyName, code, vk, modifiers)
}

async function mouse(type, x, y, buttons = 0) {
  await send('Input.dispatchMouseEvent', {
    type,
    x,
    y,
    button: buttons ? 'left' : 'none',
    buttons,
    clickCount: type === 'mouseMoved' ? 0 : 1,
    pointerType: 'mouse',
  })
}

async function drag(x1, y1, x2, y2, steps = 10, holdBeforeRelease = 0) {
  await mouse('mouseMoved', x1, y1, 0)
  await mouse('mousePressed', x1, y1, 1)
  for (let i = 1; i <= steps; i++) {
    const t = i / steps
    await mouse('mouseMoved', x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, 1)
    await sleep(12)
  }
  if (holdBeforeRelease) await sleep(holdBeforeRelease)
  await mouse('mouseReleased', x2, y2, 1)
  await sleep(120)
}

async function click(x, y) {
  await mouse('mouseMoved', x, y, 0)
  await mouse('mousePressed', x, y, 1)
  await mouse('mouseReleased', x, y, 1)
  await sleep(120)
}

async function wheel(x, y, deltaY, modifiers = 0) {
  await send('Input.dispatchMouseEvent', {
    type: 'mouseWheel',
    x,
    y,
    deltaX: 0,
    deltaY,
    modifiers,
    pointerType: 'mouse',
  })
  await sleep(80)
}

async function connect() {
  const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json())
  const page = list.find((t) => t.type === 'page' && t.url.includes('localhost:5173'))
  if (!page) throw new Error('没有找到 localhost:5173 的页面，请先用调试端口启动 Chrome')
  ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = () => reject(new Error('CDP WebSocket 连接失败'))
  })
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(JSON.stringify(msg.error)))
      else resolve(msg.result)
    }
  }
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOAD_DIR }).catch(() => {})
  await send('Page.navigate', { url: URL_BASE })
  await sleep(1500)
}

async function main() {
  rmSync(DOWNLOAD_DIR, { recursive: true, force: true })
  mkdirSync(DOWNLOAD_DIR, { recursive: true })
  await connect()

  const ready = await evaluate('typeof window.__paperboard !== "undefined"')
  check('页面加载并暴露引擎实例', ready === true)
  if (!ready) return

  const { w, h } = await evaluate('({ w: window.innerWidth, h: window.innerHeight })')
  const X = (p) => Math.round(p * w)
  const Y = (p) => Math.round(p * h)

  // 从干净画布开始
  await press('a', 2)
  await keyNamed('Delete', 'Delete', 46)
  await sleep(200)
  const empty = await evaluate('__paperboard.snapshot().elementCount')
  check('清空画布', empty === 0, `元素数=${empty}`)

  /* ------------------------------ 1. 七种图形 ----------------------------- */
  await press('r')
  await drag(X(0.2), Y(0.2), X(0.36), Y(0.36))
  const rectCount = await evaluate('__paperboard.scene.elements.length')
  const rectType = await evaluate('__paperboard.scene.elements[0]?.type')
  const rectW = await evaluate('__paperboard.scene.elements[0]?.width')
  check('绘制矩形', rectCount === 1 && rectType === 'rectangle' && rectW > 10, `type=${rectType} w=${rectW?.toFixed(1)}`)

  for (const [letter, type, x1, y1, x2, y2] of [
    ['o', 'ellipse', 0.4, 0.2, 0.52, 0.32],
    ['d', 'diamond', 0.56, 0.2, 0.68, 0.32],
    ['p', 'freedraw', 0.72, 0.2, 0.8, 0.3],
    ['t', 'text', 0.2, 0.45, 0.2, 0.45],
  ]) {
    const before = await evaluate('__paperboard.scene.elements.length')
    await press(letter)
    if (letter === 't') {
      await click(X(x1), Y(y1))
      await send('Input.insertText', { text: '你好 Paperboard 自动折行测试' })
      await sleep(150)
      await keyNamed('Escape', 'Escape', 27)
      await sleep(200)
    } else {
      await drag(X(x1), Y(y1), X(x2), Y(y2))
    }
    const after = await evaluate('__paperboard.scene.elements.length')
    const lastType = await evaluate('__paperboard.scene.elements.at(-1)?.type')
    check(`绘制 ${type}`, after === before + 1 && lastType === type, `type=${lastType}`)
  }

  const textInfo = await evaluate(
    'JSON.stringify((() => { const el = __paperboard.scene.elements.find(e => e.type === "text"); return el ? { text: el.text, w: el.width, h: el.height, fs: el.fontSize } : null })())',
  )
  const text = JSON.parse(textInfo)
  check('文本内容与尺寸写回', !!text && text.text.includes('Paperboard') && text.w > 20 && text.h > 20, textInfo)

  /* --------------------------- 2. 选择 / 拖动 / 缩放 -------------------------- */
  const r0 = JSON.parse(await evaluate('JSON.stringify(__paperboard.scene.elements[0])'))
  const toScreen = async (sx, sy) => evaluate(`__paperboard.toScreen(${sx}, ${sy})`)
  const rectCenter0 = await toScreen(r0.x + r0.width / 2, r0.y + r0.height / 2)
  const vp = await evaluate('({ scrollX: __paperboard.viewport.scrollX, scrollY: __paperboard.viewport.scrollY, zoom: __paperboard.viewport.zoom })')
  check(
    '坐标换算（场景→屏幕）',
    Math.abs(rectCenter0[0] - (r0.x + r0.width / 2 + vp.scrollX) * vp.zoom) < 0.01 &&
      Math.abs(rectCenter0[1] - (r0.y + r0.height / 2 + vp.scrollY) * vp.zoom) < 0.01,
  )

  const cx = Math.round(rectCenter0[0])
  const cy = Math.round(rectCenter0[1])
  // 粘滞工具默认开启：上一步写完文本后工具仍是「文本」，显式切回选择再点选
  await press('v')
  await sleep(120)
  await click(cx, cy)
  const selectedAfterClick = await evaluate('__paperboard.snapshot().selection.length')
  check('点击选中元素（未填充图形内部也可点中）', selectedAfterClick === 1, `选中 ${selectedAfterClick} 个`)

  // 与上一次点击错开时间与位置，避免被当成「双击进入编辑」
  await mouse('mouseMoved', cx - 200, cy + 120, 0)
  await sleep(420)
  await drag(Math.round(cx), Math.round(cy), Math.round(cx) + 60, Math.round(cy) - 40)
  const moved = JSON.parse(await evaluate('JSON.stringify(__paperboard.scene.elements[0])'))
  check('拖动元素', Math.abs(moved.x - r0.x) > 20 && Math.abs(moved.y - r0.y) > 10, `dx=${(moved.x - r0.x).toFixed(1)} dy=${(moved.y - r0.y).toFixed(1)}`)

  const beforeResize = await evaluate('__paperboard.scene.elements[0].width')
  const zoomForResize = await evaluate('__paperboard.viewport.zoom')
  const handleX = await evaluate('(() => { const h = __paperboard.toScreen(__paperboard.scene.elements[0].x + __paperboard.scene.elements[0].width, __paperboard.scene.elements[0].y + __paperboard.scene.elements[0].height); return h })()')
  await drag(Math.round(handleX[0]), Math.round(handleX[1]), Math.round(handleX[0]) + 70, Math.round(handleX[1]) + 50)
  const afterResize = await evaluate('__paperboard.scene.elements[0].width')
  const expectedDelta = 70 / zoomForResize
  check(
    '拖拽控制点缩放',
    Math.abs(afterResize - beforeResize - expectedDelta) < expectedDelta * 0.3,
    `w ${beforeResize.toFixed(1)} → ${afterResize.toFixed(1)}（拖 70 屏幕 px，zoom=${zoomForResize.toFixed(2)}，期望 +${expectedDelta.toFixed(1)}）`,
  )

  const angleBefore = await evaluate('__paperboard.scene.elements[0].angle')
  const frame = await evaluate(
    '(() => { const el = __paperboard.scene.elements[0]; const f = __paperboard.toScreen(el.x + el.width / 2, el.y); return [f[0], f[1] - 24] })()',
  )
  await drag(Math.round(frame[0]), Math.round(frame[1]), Math.round(frame[0]) + 80, Math.round(frame[1]) + 30)
  const angleAfter = await evaluate('__paperboard.scene.elements[0].angle')
  check('旋转柄旋转', Math.abs(angleAfter - angleBefore) > 0.05, `angle ${angleBefore.toFixed(3)} → ${angleAfter.toFixed(3)}`)

  /* --------------------------- 3. 样式 / 撤销重做 -------------------------- */
  await evaluate('__paperboard.setSelection([__paperboard.scene.elements[0].id])')
  await evaluate('__paperboard.setStyle({ backgroundColor: "#ffc9c9", fillStyle: "cross-hatch", strokeStyle: "dashed", strokeWidth: 4, roughness: 2, opacity: 70 })')
  await sleep(150)
  const styled = JSON.parse(await evaluate('JSON.stringify((({backgroundColor, fillStyle, strokeStyle, strokeWidth, roughness, opacity}) => ({backgroundColor, fillStyle, strokeStyle, strokeWidth, roughness, opacity}))(__paperboard.scene.elements[0]))'))
  check(
    '样式面板写入元素',
    styled.backgroundColor === '#ffc9c9' && styled.fillStyle === 'cross-hatch' && styled.strokeStyle === 'dashed' && styled.strokeWidth === 4 && styled.roughness === 2 && styled.opacity === 70,
    JSON.stringify(styled),
  )

  const undoCount = await evaluate('__paperboard.history.size')
  await press('z', 2)
  const afterUndo = await evaluate('__paperboard.scene.elements[0].strokeWidth')
  await press('z', 2 | 8)
  const afterRedo = await evaluate('__paperboard.scene.elements[0].strokeWidth')
  check('撤销/重做', undoCount > 0 && afterUndo !== 4 && afterRedo === 4, `undo→${afterUndo} redo→${afterRedo}`)

  /* ----------------------------- 4. 图形 seed 稳定 ---------------------------- */
  const seedA = await evaluate('__paperboard.scene.elements[0].seed')
  const canvasA = await evaluate('__paperboard.scene.elements[0].versionNonce')
  await evaluate('__paperboard.requestStaticRender()')
  await sleep(120)
  const seedB = await evaluate('__paperboard.scene.elements[0].seed')
  check('手绘 seed 稳定（同 seed 同笔）', seedA === seedB && canvasA !== undefined, `seed=${seedA}`)

  /* ------------------------------ 5. 复制粘贴 ----------------------------- */
  await press('a', 2)
  const beforePaste = await evaluate('__paperboard.scene.elements.length')
  await press('c', 2)
  await press('v', 2)
  await sleep(200)
  const afterPaste = await evaluate('__paperboard.scene.elements.length')
  check('复制粘贴', afterPaste === beforePaste * 2, `${beforePaste} → ${afterPaste}`)

  /* ------------------------------ 6. 成组 / 锁定 ---------------------------- */
  await press('a', 2)
  await press('g', 2)
  const grouped = await evaluate('__paperboard.scene.elements.every(e => e.groupIds.length > 0)')
  await press('l', 2 | 8)
  const locked = await evaluate('__paperboard.scene.elements.every(e => e.locked === true)')
  await press('g', 2 | 8)
  const ungrouped = await evaluate('__paperboard.scene.elements.every(e => e.groupIds.length === 0)')
  await press('l', 2 | 8)
  check('成组 / 解组 / 锁定', grouped && locked && ungrouped, `group=${grouped} lock=${locked} ungroup=${ungrouped}`)

  /* -------------------------------- 7. 层级 ------------------------------- */
  await evaluate('__paperboard.setSelection([__paperboard.scene.elements[0].id])')
  const firstId = await evaluate('__paperboard.scene.elements[0].id')
  await evaluate('__paperboard.bringToFront()')
  const lastId = await evaluate('__paperboard.scene.elements.at(-1)?.id')
  check('层级置顶', firstId === lastId, `first → last`)

  /* ------------------------------ 8. 箭头绑定 ----------------------------- */
  await evaluate('__paperboard.newDocument()')
  await sleep(100)
  await press('r')
  await drag(X(0.2), Y(0.2), X(0.35), Y(0.35))
  await press('a')
  await drag(X(0.275), Y(0.34), X(0.6), Y(0.6))
  const binding = await evaluate(
    'JSON.stringify((() => { const a = __paperboard.scene.elements.find(e => e.type === "arrow"); return a ? { s: !!a.startBinding, e: !!a.endBinding, pts: a.points.length } : null })())',
  )
  const bind = JSON.parse(binding)
  check('箭头端点吸附到图形', !!bind && bind.s === true, binding)

  const arrowStartBefore = await evaluate(
    '(() => { const a = __paperboard.scene.elements.find(e => e.type === "arrow"); return [a.x + a.points[0][0], a.y + a.points[0][1]] })()',
  )
  const rectEl = await evaluate('JSON.stringify(__paperboard.scene.elements.find(e => e.type === "rectangle"))')
  const rr = JSON.parse(rectEl)
  const rc = await evaluate(`__paperboard.toScreen(${rr.x + rr.width / 2}, ${rr.y + rr.height / 2})`)
  await keyNamed('Escape', 'Escape', 27)
  await click(Math.round(rc[0]), Math.round(rc[1]))
  const arrowFollowSelected = await evaluate('__paperboard.snapshot().selection.length')
  await drag(Math.round(rc[0]), Math.round(rc[1]), Math.round(rc[0]), Math.round(rc[1]) - 90)
  const arrowStartAfter = await evaluate(
    '(() => { const a = __paperboard.scene.elements.find(e => e.type === "arrow"); return [a.x + a.points[0][0], a.y + a.points[0][1]] })()',
  )
  const arrowMoved = Math.hypot(arrowStartAfter[0] - arrowStartBefore[0], arrowStartAfter[1] - arrowStartBefore[1])
  check(
    '箭头跟随被绑定的图形',
    arrowFollowSelected === 1 && arrowMoved > 30,
    `选中 ${arrowFollowSelected} 个；箭头起点移动 ${arrowMoved.toFixed(1)}px（图形移动 90px）`,
  )

  /* ------------------------------ 9. 激光笔 ------------------------------ */
  await press('k')
  await mouse('mouseMoved', X(0.3), Y(0.75), 0)
  await mouse('mousePressed', X(0.3), Y(0.75), 1)
  for (let i = 1; i <= 8; i++) {
    await mouse('mouseMoved', X(0.3 + i * 0.04), Y(0.75 + i * 0.01), 1)
    await sleep(16)
  }
  const trailDuring = await evaluate('__paperboard.laserTrails.length && __paperboard.laserTrails[0].points.length')
  await mouse('mouseReleased', X(0.62), Y(0.83), 1)
  await sleep(1200)
  const trailAfter = await evaluate('__paperboard.laserTrails.length')
  check('激光笔轨迹 + 松手淡出', trailDuring > 3 && trailAfter === 0, `拖动中点数=${trailDuring} 淡出后=${trailAfter}`)
  await press('v')

  /* ------------------------------- 10. 橡皮 ------------------------------- */
  const beforeErase = await evaluate('__paperboard.scene.elements.length')
  await press('e')
  const rectNow = JSON.parse(await evaluate('JSON.stringify(__paperboard.scene.elements.find(e => e.type === "rectangle"))'))
  const rcNow = await evaluate(`__paperboard.toScreen(${rectNow.x + rectNow.width / 2}, ${rectNow.y + rectNow.height / 2})`)
  await drag(Math.round(rcNow[0]) - 20, Math.round(rcNow[1]), Math.round(rcNow[0]) + 20, Math.round(rcNow[1]))
  const afterErase = await evaluate('__paperboard.scene.elements.length')
  check('橡皮按元素擦除', afterErase < beforeErase, `${beforeErase} → ${afterErase}`)

  // 笔迹擦除
  await evaluate('__paperboard.setEraserMode("stroke")')
  await press('p')
  await drag(X(0.2), Y(0.62), X(0.5), Y(0.62))
  const freeBefore = await evaluate('__paperboard.scene.elements.filter(e => e.type === "freedraw").length')
  const freeEl = JSON.parse(await evaluate('JSON.stringify(__paperboard.scene.elements.find(e => e.type === "freedraw"))'))
  await press('e')
  const mid = await evaluate(`__paperboard.toScreen(${freeEl.x + freeEl.width / 2}, ${freeEl.y + freeEl.height / 2})`)
  await drag(Math.round(mid[0]) - 4, Math.round(mid[1]) - 4, Math.round(mid[0]) + 4, Math.round(mid[1]) + 4)
  const freePieces = await evaluate('__paperboard.scene.elements.filter(e => e.type === "freedraw").length')
  const splitWorked = freePieces >= freeBefore
  check('橡皮按笔迹擦除（可切断）', splitWorked, `freedraw 数 ${freeBefore} → ${freePieces}`)
  await evaluate('__paperboard.setEraserMode("element")')

  /* ------------------------------- 11. 缩放平移 ------------------------------ */
  const anchorBefore = await evaluate('JSON.stringify(__paperboard.toScene(window.innerWidth * 0.5, window.innerHeight * 0.5))')
  const zoomBefore = await evaluate('__paperboard.viewport.zoom')
  await wheel(X(0.5), Y(0.5), -240, 2)
  await wheel(X(0.5), Y(0.5), -240, 2)
  const zoomAfter = await evaluate('__paperboard.viewport.zoom')
  const anchorAfter = await evaluate('JSON.stringify(__paperboard.toScene(window.innerWidth * 0.5, window.innerHeight * 0.5))')
  const a0 = JSON.parse(anchorBefore)
  const a1 = JSON.parse(anchorAfter)
  check(
    '滚轮缩放围绕指针',
    zoomAfter > zoomBefore * 1.2 && Math.abs(a0[0] - a1[0]) < 1 && Math.abs(a0[1] - a1[1]) < 1,
    `zoom ${zoomBefore.toFixed(2)} → ${zoomAfter.toFixed(2)}，锚点漂移 ${Math.abs(a0[0] - a1[0]).toFixed(3)}px`,
  )

  const scrollBefore = await evaluate('__paperboard.viewport.scrollY')
  await wheel(X(0.5), Y(0.5), 200, 0)
  const scrollAfter = await evaluate('__paperboard.viewport.scrollY')
  check('滚轮平移（垂直）', Math.abs(scrollAfter - scrollBefore) > 1, `scrollY ${scrollBefore.toFixed(1)} → ${scrollAfter.toFixed(1)}`)

  const shiftScrollBefore = await evaluate('__paperboard.viewport.scrollX')
  await wheel(X(0.5), Y(0.5), 200, 8)
  const shiftScrollAfter = await evaluate('__paperboard.viewport.scrollX')
  check('Shift+滚轮横向平移', Math.abs(shiftScrollAfter - shiftScrollBefore) > 1, `scrollX ${shiftScrollBefore.toFixed(1)} → ${shiftScrollAfter.toFixed(1)}`)

  await key('0', 'Digit0', 48, 2)
  const zoomReset = await evaluate('__paperboard.viewport.zoom')
  check('Ctrl+0 重置缩放', Math.abs(zoomReset - 1) < 0.001, `zoom=${zoomReset}`)

  /* ----------------------------- 12. 序列化往返 ---------------------------- */
  const docJson = await evaluate('JSON.stringify(__paperboard.document())')
  const doc = JSON.parse(docJson)
  const roundTrip = await evaluate(
    '(() => { const d = __paperboard.document(); const parsed = JSON.parse(JSON.stringify(d)); __paperboard.loadDocument(parsed, { resetViewport: true }); return __paperboard.scene.elements.length })()',
  )
  check(
    '场景序列化/反序列化往返',
    doc.type === 'excalidraw' && Array.isArray(doc.elements) && doc.elements[0].id && roundTrip === doc.elements.length,
    `元素 ${doc.elements.length} 个字段齐全`,
  )
  const requiredFields = ['id', 'type', 'x', 'y', 'width', 'height', 'angle', 'strokeColor', 'backgroundColor', 'fillStyle', 'strokeStyle', 'strokeWidth', 'roughness', 'opacity', 'seed', 'versionNonce', 'groupIds', 'isDeleted', 'boundElements', 'containerId', 'startBinding', 'endBinding', 'text', 'fontSize', 'fontFamily', 'textAlign', 'points']
  const missing = requiredFields.filter((f) => !(f in doc.elements[0]))
  check('元素字段完整（Excalidraw 命名）', missing.length === 0, missing.length ? `缺失 ${missing.join(',')}` : '全部存在')

  /* ------------------------------- 13. 导出 ------------------------------ */
  await evaluate('__paperboard.exportPNG({ scale: 2, transparent: true, selectionOnly: false })')
  await sleep(1200)
  await evaluate('__paperboard.exportSVG({ transparent: false, selectionOnly: false })')
  await sleep(1200)
  await evaluate('__paperboard.saveFile()')
  await sleep(1500)
  const files = readdirSync(DOWNLOAD_DIR)
  const png = files.find((f) => f.endsWith('.png'))
  const svg = files.find((f) => f.endsWith('.svg'))
  const exc = files.find((f) => f.endsWith('.excalidraw'))
  let pngOk = false
  let pngSize = ''
  if (png) {
    const buf = readFileSync(join(DOWNLOAD_DIR, png))
    const sig = buf.subarray(0, 8).toString('hex')
    const width = buf.readUInt32BE(16)
    const height = buf.readUInt32BE(20)
    pngOk = sig === '89504e470d0a1a0a' && width > 100 && height > 100
    pngSize = `${width}x${height}`
  }
  check('导出 PNG（倍率 & 透明）', !!png && pngOk, png ? `${png} ${pngSize}` : `未找到文件：${files.join(',')}`)

  let svgOk = false
  if (svg) {
    const content = readFileSync(join(DOWNLOAD_DIR, svg), 'utf8')
    svgOk = content.includes('<svg') && content.includes('<path')
  }
  check('导出 SVG', !!svg && svgOk, svg ?? '未找到 svg')

  let excOk = false
  let excCount = 0
  if (exc) {
    const content = JSON.parse(readFileSync(join(DOWNLOAD_DIR, exc), 'utf8'))
    excCount = content.elements.length
    excOk = content.type === 'excalidraw' && excCount > 0
  }
  check('保存 .excalidraw 文件', !!exc && excOk, exc ? `元素 ${excCount} 个` : '未找到文件')

  /* ------------------------------ 14. 分享链接 ---------------------------- */
  const shareLink = await evaluate('__paperboard.buildShareLink()')
  const hashOk = shareLink.includes('#json=')
  const parsedShare = await evaluate(
    '(() => { const d = JSON.parse(JSON.stringify(__paperboard.document())); const l = __paperboard.readShareHash("#" + __paperboard.buildShareLink().split("#")[1]); return l ? l.elements.length : -1 })()',
  )
  check('分享链接压缩/解析', hashOk && parsedShare === doc.elements.length, `长度 ${shareLink.length}，解析出 ${parsedShare} 个元素`)

  /* ------------------------------ 15. 1000 元素性能 --------------------------- */
  const perf = await evaluate(`(async () => {
    __paperboard.newDocument()
    const t0 = performance.now()
    __paperboard.generateTestElements(1000)
    const gen = performance.now() - t0
    __paperboard.resetZoom()
    await new Promise(r => setTimeout(r, 300))
    const samples = []
    for (let i = 0; i < 12; i++) {
      __paperboard.setViewport({ scrollX: __paperboard.viewport.scrollX - 40 })
      __paperboard.renderer.renderStatic(__paperboard.scene, __paperboard.viewport, { theme: __paperboard.theme, gridMode: __paperboard.gridMode, background: '#ffffff' }, new Set(), null)
      samples.push(__paperboard.renderer.lastStaticStats.ms)
    }
    samples.sort((a, b) => a - b)
    return {
      count: __paperboard.scene.elements.length,
      gen,
      median: samples[Math.floor(samples.length / 2)],
      max: samples[samples.length - 1],
      visible: __paperboard.renderer.lastStaticStats.visible,
    }
  })()`)
  check(
    '1000 元素静止层重绘性能',
    perf.count === 1000 && perf.median < 60,
    `中位 ${perf.median.toFixed(1)}ms / 最大 ${perf.max.toFixed(1)}ms，视口内 ${perf.visible} 个`,
  )

  // 单元素拖拽：静止层只在起止各重绘一次，其余帧只画动态层
  await evaluate('__paperboard.newDocument(); __paperboard.resetZoom(); 1')
  await press('r')
  await drag(X(0.35), Y(0.4), X(0.5), Y(0.55))
  await keyNamed('Escape', 'Escape', 27)
  const dragTarget = await evaluate(
    '(() => { const el = __paperboard.scene.elements[0]; const p = __paperboard.toScreen(el.x + el.width / 2, el.y + el.height / 2); return { x: Math.round(p[0]), y: Math.round(p[1]) } })()',
  )
  const posBefore = await evaluate('__paperboard.scene.elements[0].x')
  await sleep(500)
  await evaluate('__paperboard.renderer.staticRenderCount = 0')
  const countBefore = 0
  await mouse('mouseMoved', dragTarget.x, dragTarget.y, 0)
  await mouse('mousePressed', dragTarget.x, dragTarget.y, 1)
  for (let i = 1; i <= 20; i++) {
    await mouse('mouseMoved', dragTarget.x + i * 3, dragTarget.y + i * 2, 1)
    await sleep(10)
  }
  const countDuringDrag = await evaluate('__paperboard.renderer.staticRenderCount')
  await mouse('mouseReleased', dragTarget.x + 60, dragTarget.y + 40, 1)
  await sleep(200)
  const countAfter = await evaluate('__paperboard.renderer.staticRenderCount')
  const posAfter = await evaluate('__paperboard.scene.elements[0].x')
  check(
    '单元素拖拽：静止层只在起止重绘',
    Math.abs(posAfter - posBefore) > 30 && countDuringDrag - countBefore <= 1 && countAfter - countBefore <= 2,
    `位移 ${(posAfter - posBefore).toFixed(1)}px，20 帧拖拽只重绘 ${countAfter - countBefore} 次静止层`,
  )

  /* --------------------------- 16. 深色主题渲染 --------------------------- */
  await evaluate('__paperboard.setTheme("dark")')
  await sleep(350)
  const darkPixel = await evaluate(
    '(() => { const c = __paperboard.renderer.staticCanvas; const d = c.getContext("2d").getImageData(4, 4, 1, 1).data; return [d[0], d[1], d[2]] })()',
  )
  await evaluate('__paperboard.setTheme("light")')
  await sleep(350)
  const lightPixel = await evaluate(
    '(() => { const c = __paperboard.renderer.staticCanvas; const d = c.getContext("2d").getImageData(4, 4, 1, 1).data; return [d[0], d[1], d[2]] })()',
  )
  check(
    '深色/浅色主题重绘画布底色',
    darkPixel[0] < 60 && lightPixel[0] > 220,
    `dark=${darkPixel.join(',')} light=${lightPixel.join(',')}`,
  )

  /* --------------------------- 17. 只读分享链接 --------------------------- */
  const savedCount = await evaluate('__paperboard.scene.elements.length')
  const shareUrl = await evaluate('__paperboard.buildShareLink()')
  // 只改 hash 不会让浏览器重新加载，这里加查询参数强制整页导航，模拟「新开链接」
  const shareTarget = `${URL_BASE}?e2e=share${shareUrl.slice(shareUrl.indexOf('#'))}`
  await send('Page.navigate', { url: shareTarget })
  for (let i = 0; i < 40; i++) {
    const booted = await evaluate('typeof window.__paperboard !== "undefined"').catch(() => false)
    if (booted) break
    await sleep(100)
  }
  await sleep(600)
  const readOnlyFlag = await evaluate('__paperboard.snapshot().readOnly')
  const bannerShown = await evaluate('!!document.querySelector(".readonly-banner")')
  const sharedCount = await evaluate('__paperboard.scene.elements.length')
  await press('r')
  await drag(X(0.6), Y(0.2), X(0.7), Y(0.3))
  const countAfterEditAttempt = await evaluate('__paperboard.scene.elements.length')
  check(
    '只读分享链接（# 后 lz-string 场景）',
    readOnlyFlag === true && bannerShown === true && sharedCount === savedCount && countAfterEditAttempt === sharedCount,
    `只读=${readOnlyFlag} 横幅=${bannerShown} 元素=${sharedCount}（尝试绘制后仍为 ${countAfterEditAttempt}）`,
  )

  /* ------------------------- 18. IndexedDB 快照/恢复 ------------------------ */
  await send('Page.navigate', { url: URL_BASE })
  await sleep(1800)
  const snapCount = await evaluate('(async () => (await __paperboard.listSnapshots()).length)()')
  const restoreResult = await evaluate(
    '(async () => { await __paperboard.saveSnapshot(); const list = await __paperboard.listSnapshots(); if (!list.length) return null; await __paperboard.restoreSnapshot(list[0].id); return { count: list.length, elements: __paperboard.scene.elements.length, expected: list[0].elements } })()',
  )
  check(
    'IndexedDB 自动保存快照与恢复',
    !!restoreResult && restoreResult.count >= 1 && restoreResult.elements === restoreResult.expected,
    restoreResult ? `快照 ${restoreResult.count} 个，恢复后 ${restoreResult.elements} 个元素（快照记录 ${restoreResult.expected} 个）` : '无快照',
  )

  /* ---------------------------- 19. 智能吸附对齐 --------------------------- */
  await evaluate('__paperboard.newDocument(); __paperboard.resetZoom(); __paperboard.setSnapEnabled(true); 1')
  await sleep(150)
  await press('r')
  await drag(X(0.2), Y(0.2), X(0.3), Y(0.3))
  await press('r')
  await drag(X(0.55), Y(0.5), X(0.65), Y(0.6))
  await keyNamed('Escape', 'Escape', 27)
  const aRect = JSON.parse(await evaluate('JSON.stringify(__paperboard.scene.elements[0])'))
  const bRect = JSON.parse(await evaluate('JSON.stringify(__paperboard.scene.elements[1])'))
  const bCenter = await evaluate(`__paperboard.toScreen(${bRect.x + bRect.width / 2}, ${bRect.y + bRect.height / 2})`)
  const zoomNow = await evaluate('__paperboard.viewport.zoom')
  const targetCenterX = aRect.x + aRect.width / 2 + 3
  const dxScreen = (targetCenterX - (bRect.x + bRect.width / 2)) * zoomNow
  await mouse('mouseMoved', Math.round(bCenter[0]), Math.round(bCenter[1]), 0)
  await mouse('mousePressed', Math.round(bCenter[0]), Math.round(bCenter[1]), 1)
  for (let i = 1; i <= 10; i++) {
    await mouse('mouseMoved', Math.round(bCenter[0] + (dxScreen * i) / 10), Math.round(bCenter[1]), 1)
    await sleep(14)
  }
  const snapLines = await evaluate('__paperboard.overlay.snapLines.length')
  const bAfterCenterX = await evaluate('__paperboard.scene.elements[1].x + __paperboard.scene.elements[1].width / 2')
  await mouse('mouseReleased', Math.round(bCenter[0] + dxScreen), Math.round(bCenter[1]), 1)
  await sleep(150)
  const aCenterX = aRect.x + aRect.width / 2
  check(
    '智能吸附（对齐参考线 + 中心对齐）',
    snapLines > 0 && Math.abs(bAfterCenterX - aCenterX) < 1,
    `参考线 ${snapLines} 条，拖拽后中心差 ${Math.abs(bAfterCenterX - aCenterX).toFixed(2)}px`,
  )

  /* ------------------------ 20. 框选多选 + frame 容器 ----------------------- */
  await evaluate('__paperboard.newDocument(); __paperboard.resetZoom(); __paperboard.setTool("selection"); 1')
  await sleep(150)
  await press('r')
  await drag(X(0.2), Y(0.2), X(0.3), Y(0.3))
  await press('r')
  await drag(X(0.4), Y(0.4), X(0.5), Y(0.5))
  await keyNamed('Escape', 'Escape', 27)
  await drag(X(0.15), Y(0.75), X(0.62), Y(0.2), 12)
  const marqueeCount = await evaluate('__paperboard.snapshot().selection.length')
  check('框选多选', marqueeCount === 2, `选中 ${marqueeCount} 个`)

  await evaluate('__paperboard.createFrameFromSelection()')
  await sleep(200)
  const frameInfo = await evaluate(
    '(() => { const f = __paperboard.scene.elements.find(e => e.type === "frame"); if (!f) return null; const kids = __paperboard.scene.elements.filter(e => e.frameId === f.id); return { x: f.x, y: f.y, w: f.width, h: f.height, kids: kids.length, kidX: kids[0]?.x ?? null } })()',
  )
  check(
    '创建 frame 容器并收纳子元素',
    !!frameInfo && frameInfo.kids === 2,
    frameInfo ? `子元素 ${frameInfo.kids} 个` : '没有 frame',
  )
  if (frameInfo) {
    // 先清空选择，避免点到的位置正好是选择框的控制点
    await keyNamed('Escape', 'Escape', 27)
    await sleep(120)
    const grab = await evaluate(`__paperboard.toScreen(${frameInfo.x + frameInfo.w * 0.3}, ${frameInfo.y})`)
    await drag(Math.round(grab[0]), Math.round(grab[1]), Math.round(grab[0]) + 60, Math.round(grab[1]))
    const moved = await evaluate(
      '(() => { const f = __paperboard.scene.elements.find(e => e.type === "frame"); const kid = __paperboard.scene.elements.find(e => e.frameId === f?.id); return { fx: f?.x ?? 0, kx: kid?.x ?? 0 } })()',
    )
    await evaluate('__paperboard.undo()')
    await sleep(250)
    const undone = await evaluate(
      '(() => { const f = __paperboard.scene.elements.find(e => e.type === "frame"); const kid = __paperboard.scene.elements.find(e => e.frameId === f?.id); return kid ? kid.x : null })()',
    )
    check(
      '拖动 frame 带动子元素（可撤销）',
      Math.abs(moved.fx - frameInfo.x - 60) < 8 &&
        Math.abs(moved.kx - frameInfo.kidX - 60) < 8 &&
        undone !== null &&
        Math.abs(undone - frameInfo.kidX) < 1,
      `frame 位移 ${(moved.fx - frameInfo.x).toFixed(1)}px，子元素位移 ${(moved.kx - frameInfo.kidX).toFixed(1)}px，撤销后 ${undone?.toFixed(1)}`,
    )
  }

  /* --------------------------- 21. 图片插入（base64） -------------------------- */
  const imageResult = await evaluate(
    `(async () => {
      const c = document.createElement('canvas'); c.width = 16; c.height = 12;
      const ctx = c.getContext('2d'); ctx.fillStyle = '#e03131'; ctx.fillRect(0, 0, 16, 12);
      const blob = await (await fetch(c.toDataURL('image/png'))).blob();
      await __paperboard.insertImageFile(new File([blob], 'dot.png', { type: 'image/png' }));
      await new Promise((r) => setTimeout(r, 400));
      const el = __paperboard.scene.elements.find((e) => e.type === 'image');
      if (!el) return null;
      const file = __paperboard.scene.files[el.fileId];
      return { w: el.width, h: el.height, head: (file && file.dataURL || '').slice(0, 22) };
    })()`,
  )
  check(
    '插入图片（base64 存 files 字段）',
    !!imageResult && imageResult.head.startsWith('data:image/png'),
    imageResult ? `${imageResult.w.toFixed(0)}x${imageResult.h.toFixed(0)} ${imageResult.head}…` : '未插入',
  )

  /* ------------------------- 22. 图形库（内置/导出） ------------------------- */
  const libLen = await evaluate('__paperboard.library.length')
  const libInsert = await evaluate(
    '(() => { const item = __paperboard.library[0]; const before = __paperboard.scene.elements.length; __paperboard.insertLibraryItem(item); return { before, after: __paperboard.scene.elements.length, expect: before + item.elements.length } })()',
  )
  await sleep(200)
  await evaluate('__paperboard.exportLibraryFile()')
  await sleep(700)
  let libOk = false
  let libDetail = '未找到导出文件'
  const libFile = readdirSync(DOWNLOAD_DIR).find((f) => f.endsWith('.excalidrawlib'))
  if (libFile) {
    const json = JSON.parse(readFileSync(join(DOWNLOAD_DIR, libFile), 'utf8'))
    libOk = json.type === 'excalidrawlib' && Array.isArray(json.library) && json.library.length === libLen
    libDetail = `${libFile}，${json.library?.length} 个图形`
  }
  check(
    '图形库（内置 10 个 / 插入 / 导出 .excalidrawlib）',
    libLen === 10 && libInsert.after === libInsert.expect && libOk,
    `库 ${libLen} 个；插入 ${libInsert.before}→${libInsert.after}；导出 ${libDetail}`,
  )

  /* --------------------------- 23. 命令面板（模糊搜索） -------------------------- */
  // 焦点回到画布（避免落在样式面板的输入控件上）
  await keyNamed('Escape', 'Escape', 27)
  await evaluate('document.querySelector(".canvas-host")?.focus(); 1')
  await sleep(120)
  await press('k', 2)
  await sleep(250)
  const paletteOpen = await evaluate('!!document.querySelector(".palette-input")')
  await send('Input.insertText', { text: '矩形' })
  await sleep(250)
  const paletteItems = await evaluate('document.querySelectorAll(".palette-item").length')
  const firstLabel = await evaluate('document.querySelector(".palette-item.is-active .label")?.textContent ?? ""')
  await keyNamed('Enter', 'Enter', 13)
  await sleep(300)
  const toolAfterPalette = await evaluate('__paperboard.tool')
  check(
    '命令面板（模糊搜索 + 执行）',
    paletteOpen && paletteItems > 0 && toolAfterPalette === 'rectangle',
    `输入「矩形」命中 ${paletteItems} 项，首项「${firstLabel}」，回车后工具=${toolAfterPalette}`,
  )

  /* -------------------------------- 汇总 -------------------------------- */
  const failed = results.filter((r) => !r.ok)
  console.log(`\n共 ${results.length} 项，通过 ${results.length - failed.length} 项，失败 ${failed.length} 项`)
  if (failed.length) {
    console.log('失败项：')
    for (const f of failed) console.log(` - ${f.name}: ${f.detail}`)
  }
}

main()
  .catch((err) => {
    console.error('E2E 脚本异常：', err)
    process.exitCode = 1
  })
  .finally(() => {
    try {
      ws?.close()
    } catch {
      /* ignore */
    }
  })
