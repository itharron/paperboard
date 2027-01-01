/**
 * 本轮专项自检：画框容器 / 激光笔 / 油漆桶 / 套索选择 / 画布底色按钮。
 * 用法：node scripts/verify-frames-lasso-bucket.mjs（需 dev server + 9222 调试端口的 Chrome）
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

async function click(x, y, modifiers = 0) {
  await mouse('mouseMoved', x, y, 0, modifiers)
  await mouse('mousePressed', x, y, 1, modifiers)
  await mouse('mouseReleased', x, y, 1, modifiers)
  await sleep(140)
}

async function key(keyName, code, vk, modifiers = 0) {
  const base = { key: keyName, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers }
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...base })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
  await sleep(90)
}

async function drag(x1, y1, x2, y2, steps = 10, modifiers = 0) {
  await mouse('mouseMoved', x1, y1, 0, modifiers)
  await mouse('mousePressed', x1, y1, 1, modifiers)
  for (let i = 1; i <= steps; i++) {
    const t = i / steps
    await mouse('mouseMoved', x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, 1, modifiers)
    await sleep(14)
  }
  await mouse('mouseReleased', x2, y2, 1, modifiers)
  await sleep(180)
}

/** 沿折线拖拽（套索用） */
async function dragPath(points, modifiers = 0) {
  await mouse('mouseMoved', points[0][0], points[0][1], 0, modifiers)
  await mouse('mousePressed', points[0][0], points[0][1], 1, modifiers)
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1]
    const [bx, by] = points[i]
    for (let s = 1; s <= 6; s++) {
      await mouse('mouseMoved', ax + ((bx - ax) * s) / 6, ay + ((by - ay) * s) / 6, 1, modifiers)
      await sleep(10)
    }
  }
  const last = points[points.length - 1]
  await mouse('mouseReleased', last[0], last[1], 1, modifiers)
  await sleep(200)
}

async function screenshot(name) {
  const res = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(EVIDENCE_DIR, `${name}.png`), Buffer.from(res.data, 'base64'))
}

async function connect() {
  const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json())
  const page =
    list.find((t) => t.type === 'page' && t.url.includes('localhost:5173')) ??
    list.find((t) => t.type === 'page')
  if (!page) throw new Error('没有可用的调试页面，请先用 --remote-debugging-port=9222 启动 Chrome')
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

const reset = async () => {
  await evaluate('__paperboard.newDocument(); __paperboard.resetZoom(); __paperboard.setTool("selection"); 1')
  await evaluate('__paperboard.resetPreferences(); 1')
  await sleep(220)
}

const els = () =>
  evaluate(
    'JSON.parse(JSON.stringify(__paperboard.scene.elements.map((e) => ({ id: e.id, type: e.type, x: e.x, y: e.y, w: e.width, h: e.height, frameId: e.frameId ?? null, name: e.name ?? null, backgroundColor: e.backgroundColor, strokeWidth: e.strokeWidth }))))',
  )

/** 场景坐标 → 页面 client 坐标 */
const toClient = (x, y) =>
  evaluate(`(() => {
    const r = document.querySelector('.canvas-host').getBoundingClientRect()
    const s = __paperboard.toScreen(${x}, ${y})
    return { x: r.left + s[0], y: r.top + s[1] }
  })()`)

async function main() {
  if (!existsSync(EVIDENCE_DIR)) mkdirSync(EVIDENCE_DIR, { recursive: true })
  await connect()
  await reload()

  const { w, h } = await evaluate('({ w: window.innerWidth, h: window.innerHeight })')
  const X = (p) => Math.round(p * w)
  const Y = (p) => Math.round(p * h)

  /* =========================== 1. 快捷键与工具栏 =========================== */
  await reset()
  await evaluate('__paperboard.setTool("selection"); 1')
  const keys = []
  for (const [k, code, vk] of [
    ['q', 'KeyQ', 81],
    ['g', 'KeyG', 71],
    ['k', 'KeyK', 75],
    ['f', 'KeyF', 70],
  ]) {
    await key(k, code, vk)
    keys.push(await evaluate('__paperboard.tool'))
  }
  // 0 是「更多工具」浮层：低频工具（套索/油漆桶/激光笔/画板）都在里面，主工具条只留 9 个常驻位
  const toolbarCount = await evaluate('document.querySelectorAll(".toolbar .tool-btn:not(.more-btn)").length')
  check(
    '低频工具（套索/油漆桶/激光笔/画板）在「更多工具 0」浮层里，Q/G/K/F 仍可用',
    keys[0] === 'lasso' && keys[1] === 'bucket' && keys[2] === 'laser' && keys[3] === 'frame' && toolbarCount === 9,
    `按键顺序 → ${keys.join(' → ')}；常驻工具位 ${toolbarCount} 个`,
  )

  /* ============================== 2. 画框容器 ============================== */
  await reset()
  await evaluate('__paperboard.setTool("frame"); 1')
  await drag(X(0.3), Y(0.3), X(0.62), Y(0.66))
  await sleep(250)
  let list = await els()
  const frame = list.find((e) => e.type === 'frame')
  check('画框：拖拽可创建 frame 元素', !!frame, frame ? `frame ${Math.round(frame.w)}x${Math.round(frame.h)} name=${frame.name}` : '未创建')

  // 框内新建矩形 → 自动归属
  await evaluate('__paperboard.setTool("rectangle"); 1')
  await drag(X(0.34), Y(0.36), X(0.44), Y(0.44))
  await sleep(250)
  list = await els()
  const child = list.find((e) => e.type === 'rectangle')
  check(
    '归属：在框内新建的元素自动挂到 frameId',
    !!child && child.frameId === frame.id,
    child ? `矩形 frameId=${String(child.frameId).slice(0, 8)}… 框=${String(frame.id).slice(0, 8)}…` : '未创建矩形',
  )

  // 拖到框外 → 解除归属（从描边上按下，未填充图形只有描边可命中）
  await evaluate('__paperboard.setTool("selection"); 1')
  const c1 = await toClient(child.x, child.y + child.h / 2)
  await drag(c1.x, c1.y, X(0.85), Y(0.8))
  await sleep(300)
  list = await els()
  const moved = list.find((e) => e.type === 'rectangle')
  check('归属：把元素拖出框外后 frameId 解除', moved && moved.frameId === null, `frameId=${moved?.frameId}`)

  // 拖回框内 → 重新归属（先清空选择，避免按在选中框的控制点上变成缩放）
  await evaluate('__paperboard.setSelection([]); 1')
  const c2 = await toClient(moved.x + moved.w * 0.3, moved.y)
  await drag(c2.x, c2.y, X(0.4), Y(0.4))
  await sleep(300)
  list = await els()
  const back = list.find((e) => e.type === 'rectangle')
  check('归属：拖回框内重新挂回 frameId', back && back.frameId === frame.id, `frameId=${String(back?.frameId).slice(0, 8)}…`)

  // 整体移动：直接在框边框上按下拖动（按下即选中并进入拖拽），子元素同步位移
  const frameNow = (await els()).find((e) => e.type === 'frame')
  const onBorder = await toClient(frameNow.x + frameNow.w / 2, frameNow.y + 1)
  const beforeMove = (await els()).find((e) => e.type === 'rectangle')
  await drag(onBorder.x, onBorder.y, onBorder.x + 70, onBorder.y + 50)
  await sleep(320)
  list = await els()
  const frameMoved = list.find((e) => e.type === 'frame')
  const childMoved = list.find((e) => e.type === 'rectangle')
  const selAfterFrameDrag = await evaluate('[...__paperboard.selection]')
  const dFrame = [Math.round(frameMoved.x - frameNow.x), Math.round(frameMoved.y - frameNow.y)]
  const dChild = [Math.round(childMoved.x - beforeMove.x), Math.round(childMoved.y - beforeMove.y)]
  check(
    '整体移动：选中框后拖动，框内元素同步位移',
    selAfterFrameDrag.includes(frameNow.id) && dFrame[0] === dChild[0] && dFrame[1] === dChild[1] && dFrame[0] !== 0,
    `选中框=${selAfterFrameDrag.includes(frameNow.id)}，框位移 ${dFrame.join(',')} / 子元素位移 ${dChild.join(',')}`,
  )
  await screenshot('r5-01-frame-with-child')

  // 整体缩放：拖右下角手柄，子元素按比例缩放
  const fr = (await els()).find((e) => e.type === 'frame')
  const kidBefore = (await els()).find((e) => e.type === 'rectangle')
  const se = await toClient(fr.x + fr.w, fr.y + fr.h)
  await drag(se.x, se.y, se.x + 90, se.y + 60)
  await sleep(320)
  list = await els()
  const fr2 = list.find((e) => e.type === 'frame')
  const kid2 = list.find((e) => e.type === 'rectangle')
  const sx = fr2.w / fr.w
  const sy = fr2.h / fr.h
  const kidSx = kid2.w / kidBefore.w
  check(
    '整体缩放：拖框手柄时框内元素按同比例缩放',
    Math.abs(kidSx - sx) < 0.05 && Math.abs(kid2.h / kidBefore.h - sy) < 0.05,
    `框 ${sx.toFixed(2)}x${sy.toFixed(2)}，子元素 ${(kid2.w / kidBefore.w).toFixed(2)}x${(kid2.h / kidBefore.h).toFixed(2)}`,
  )

  // 双击进框 / Esc 退出
  const inside = await toClient(fr2.x + fr2.w * 0.7, fr2.y + fr2.h * 0.7)
  await evaluate(`(() => {
    const host = document.querySelector('.canvas-host')
    host.dispatchEvent(new MouseEvent('dblclick', { clientX: ${inside.x}, clientY: ${inside.y}, bubbles: true }))
    return 1
  })()`)
  await sleep(320)
  const entered = await evaluate('({ id: __paperboard.activeFrameId, zoom: __paperboard.viewport.zoom, overlay: !!__paperboard.overlay.activeFrame })')
  await key('Escape', 'Escape', 27)
  await sleep(200)
  const exited = await evaluate('__paperboard.activeFrameId')
  check(
    '双击进框：进入框内模式（视图缩放 + 高亮），Esc 退出',
    entered.id === fr2.id && entered.overlay && exited === null,
    `activeFrame=${String(entered.id).slice(0, 8)}… 缩放=${entered.zoom.toFixed(2)}，Esc 后=${exited}`,
  )

  // 导出按框裁剪
  const svgText = await evaluate(`(async () => {
    const { exportSVGString } = await import('/src/engine/export.ts')
    return exportSVGString({
      elements: __paperboard.scene.elements,
      files: __paperboard.scene.files,
      theme: __paperboard.theme,
      background: '#ffffff',
      transparent: true,
      scale: 1,
      padding: 10,
    })
  })()`)
  const clipCount = (svgText.match(/clipPath/g) || []).length
  const clipUse = (svgText.match(/clip-path=/g) || []).length
  check(
    '导出：SVG 里为框生成 clipPath 且子元素按框裁剪',
    clipCount >= 2 && clipUse >= 1,
    `clipPath 定义 ${clipCount} 处，clip-path 引用 ${clipUse} 处，SVG ${svgText.length} 字节`,
  )

  // 删除框 → 子元素一起删除，可撤销
  await evaluate(`__paperboard.setSelection([${JSON.stringify(fr2.id)}])`)
  await sleep(150)
  const keysBefore = await evaluate('__paperboard.snapshot().canUndo')
  await evaluate('__paperboard.deleteSelection(); 1')
  await sleep(250)
  const afterDelete = await evaluate('__paperboard.scene.elements.length')
  await evaluate('__paperboard.undo(); 1')
  await sleep(300)
  const afterUndo = await evaluate('__paperboard.scene.elements.length')
  check(
    '删除框：框内元素一并删除，撤销可整体恢复',
    keysBefore && afterDelete === 0 && afterUndo === 2,
    `删除后 ${afterDelete} 个 → 撤销后 ${afterUndo} 个`,
  )

  /* ================================ 3. 激光笔 ================================ */
  await reset()
  await evaluate('__paperboard.setTool("laser"); 1')
  const canUndoBefore = await evaluate('__paperboard.snapshot().canUndo')
  await drag(X(0.3), Y(0.4), X(0.7), Y(0.45), 16)
  const during = await evaluate('({ trails: __paperboard.laserTrails.length, alpha: __paperboard.laserTrails[0]?.alpha ?? 0 })')
  await sleep(900)
  const after = await evaluate('({ trails: __paperboard.laserTrails.length, elements: __paperboard.scene.elements.length, canUndo: __paperboard.snapshot().canUndo })')
  check(
    '激光笔：瞬态轨迹不落元素、不进撤销栈，约 700ms 淡出',
    during.trails > 0 && after.trails === 0 && after.elements === 0 && after.canUndo === canUndoBefore,
    `拖动中 ${during.trails} 条（alpha=${during.alpha.toFixed(2)}），900ms 后 ${after.trails} 条 / 元素 ${after.elements} 个 / 撤销栈未变=${after.canUndo === canUndoBefore}`,
  )

  /* ================================ 4. 油漆桶 ================================ */
  await reset()
  await evaluate('__paperboard.setTool("rectangle"); 1')
  await drag(X(0.3), Y(0.3), X(0.5), Y(0.5))
  await sleep(250)
  // 先把填充色写进默认样式（此时无选中），再选中矩形用油漆桶刷填充
  await evaluate('__paperboard.setSelection([]); __paperboard.setStyle({ backgroundColor: "#b2f2bb" }, "backgroundColor"); __paperboard.setTool("selection"); 1')
  const rectOnly = (await els())[0]
  const center = await toClient(rectOnly.x + rectOnly.w / 2, rectOnly.y + rectOnly.h / 2)
  const onStroke = await toClient(rectOnly.x, rectOnly.y + rectOnly.h / 2)
  await click(onStroke.x, onStroke.y)
  const selectedForFill = await evaluate('__paperboard.selection.size')
  await evaluate('__paperboard.setTool("bucket"); 1')
  await click(center.x, center.y)
  await sleep(250)
  const filled = (await els())[0]
  await evaluate('__paperboard.undo(); 1')
  await sleep(200)
  const unfilled = (await els())[0]
  check(
    '油漆桶：选中元素时改填充属性（可撤销）',
    selectedForFill === 1 && filled.backgroundColor === '#b2f2bb' && unfilled.backgroundColor === 'transparent',
    `选中 ${selectedForFill} 个；填充前 transparent → 填充后 ${filled.backgroundColor} → 撤销后 ${unfilled.backgroundColor}`,
  )

  // 未选中 → 闭合区域扫描线泛洪
  await reset()
  await evaluate('__paperboard.setStyle({ roughness: 0 }, "roughness"); __paperboard.setTool("rectangle"); 1')
  await drag(X(0.3), Y(0.3), X(0.6), Y(0.6))
  await sleep(250)
  await evaluate('__paperboard.setSelection([]); __paperboard.setStyle({ backgroundColor: "#ffec99" }, "backgroundColor"); __paperboard.setTool("bucket"); 1')
  const box = (await els())[0]
  const fillPoint = await toClient(box.x + box.w / 2, box.y + box.h / 2)
  const beforeCount = await evaluate('__paperboard.scene.elements.length')
  await click(fillPoint.x, fillPoint.y)
  await sleep(600)
  const flood = await evaluate(`(() => {
    const list = __paperboard.scene.elements
    const img = list.find((e) => e.type === 'image')
    return { count: list.length, img: img ? { w: img.width, h: img.height } : null, canUndo: __paperboard.snapshot().canUndo }
  })()`)
  await evaluate('__paperboard.undo(); 1')
  await sleep(250)
  const afterFloodUndo = await evaluate('__paperboard.scene.elements.length')
  check(
    '油漆桶：未选中时对闭合区域做扫描线泛洪（生成位图填充，可撤销）',
    beforeCount === 1 && flood.count === 2 && !!flood.img && flood.img.w > 10 && flood.img.w <= box.w * 1.15 && afterFloodUndo === 1,
    `泛洪后元素 ${flood.count} 个（新增位图 ${flood.img ? `${Math.round(flood.img.w)}x${Math.round(flood.img.h)}` : '无'}，框 ${Math.round(box.w)}x${Math.round(box.h)}）→ 撤销后 ${afterFloodUndo} 个`,
  )
  await screenshot('r5-02-bucket-flood')

  /* ================================= 5. 套索 ================================= */
  await reset()
  await evaluate('__paperboard.setTool("rectangle"); 1')
  await drag(X(0.36), Y(0.32), X(0.42), Y(0.4))
  await drag(X(0.46), Y(0.32), X(0.52), Y(0.4))
  await drag(X(0.62), Y(0.66), X(0.68), Y(0.74))
  await sleep(250)
  await evaluate('__paperboard.setSelection([]); __paperboard.setTool("lasso"); 1')
  await sleep(120)
  await dragPath([
    [X(0.33), Y(0.28)],
    [X(0.58), Y(0.28)],
    [X(0.58), Y(0.46)],
    [X(0.33), Y(0.46)],
    [X(0.33), Y(0.28)],
  ])
  await sleep(300)
  const lassoSelected = await evaluate('__paperboard.selection.size')
  const lassoTypes = await evaluate(
    `__paperboard.scene.elements.map((e) => ({ t: e.type, c: [Math.round(e.x + e.width / 2), Math.round(e.y + e.height / 2)], picked: __paperboard.selection.has(e.id) }))`,
  )
  check(
    '套索：自由多边形射线法判定，只圈中心在区域内的元素',
    lassoSelected === 2,
    `圈中 ${lassoSelected} 个；元素 ${JSON.stringify(lassoTypes)}`,
  )
  await screenshot('r5-03-lasso')

  // 矩形框选仍旧可用（并存）
  await evaluate('__paperboard.setTool("selection"); __paperboard.setSelection([]); 1')
  await sleep(120)
  await drag(X(0.33), Y(0.28), X(0.58), Y(0.46))
  await sleep(250)
  const marqueeCount = await evaluate('__paperboard.selection.size')
  check('矩形框选与套索并存（框选仍能选中同一批元素）', marqueeCount === 2, `框选选中 ${marqueeCount} 个`)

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
