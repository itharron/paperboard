/**
 * 静止层瓦片化 / 空间索引 / 离峰保存的正确性校验（CDP 驱动，只用指针事件与公开 API）。
 *
 * 用法：
 *   1) pnpm dev
 *   2) chrome --remote-debugging-port=9222 --user-data-dir=<临时目录> http://localhost:5173/
 *   3) node scripts/verify-static-tiles.mjs
 *
 * 关键回归点：瓦片缓存 + 脏矩形增量合成之后，
 * 「平移/缩放往返回来的画面」必须与首次渲染一致；单元素改动的瓦片必须重画；
 * 撤销必须让画面与改动前一致；抬笔后墨迹层清空、静止层有笔迹；Worker 保存能落库。
 * （键盘快捷键在这类非交互会话里注入不进去，所以全部走 board 的公开方法 + 指针事件。）
 */
const PORT = process.env.CDP_PORT ?? '9222'
let msgId = 0
const pending = new Map()
let ws

function send(method, params = {}) {
  const id = ++msgId
  ws.send(JSON.stringify({ id, method, params }))
  return new Promise((res, rej) => pending.set(id, { res, rej }))
}
async function evaluate(expression, timeout = 120000) {
  const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, timeout })
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text)
  }
  return res.result.value
}

async function main() {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
  const target = list.find((t) => t.type === 'page')
  if (!target) throw new Error('没找到页面 target')
  ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((res, rej) => {
    ws.onopen = res
    ws.onerror = rej
  })
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id)
      pending.delete(msg.id)
      msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result)
    }
  }
  await send('Runtime.enable')
  try {
    await send('Page.bringToFront')
  } catch {
    /* ignore */
  }
  for (let i = 0; i < 100; i++) {
    if (await evaluate('!!window.__paperboard')) break
    await new Promise((r) => setTimeout(r, 200))
  }

  const report = await evaluate(`(${pageChecks.toString()})()`)
  let failed = 0
  for (const c of report) {
    if (!c.ok) failed++
    console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.detail ? `  —  ${c.detail}` : ''}`)
  }
  console.log(failed ? `\n${failed} 项失败` : '\n全部通过')
  process.exitCode = failed ? 1 : 0
  ws.close()
}

/** 页面侧：所有检查都返回 { name, ok, detail } */
async function pageChecks() {
  const b = window.__paperboard
  const r = b.renderer
  const canvas = r.staticCanvas
  const ctx = canvas.getContext('2d')
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms))
  const out = []
  const check = (name, ok, detail) => out.push({ name, ok: !!ok, detail: detail ?? '' })
  const errors = []
  window.addEventListener('error', (ev) => errors.push(String(ev.error?.stack ?? ev.message)))
  window.addEventListener('unhandledrejection', (ev) => errors.push(String(ev.reason?.stack ?? ev.reason)))

  async function settle() {
    for (let i = 0; i < 80; i++) {
      b.forceRender()
      if (!r.pendingTiles) return true
      await sleep(16)
    }
    return false
  }
  const grab = () => ctx.getImageData(0, 0, canvas.width, canvas.height).data
  const diffRatio = (a, c) => {
    let n = 0
    for (let i = 0; i < a.length; i += 4) {
      if (Math.abs(a[i] - c[i]) > 10 || Math.abs(a[i + 1] - c[i + 1]) > 10 || Math.abs(a[i + 2] - c[i + 2]) > 10) n++
    }
    return n / (a.length / 4)
  }
  const inkRatio = (a) => {
    let n = 0
    for (let i = 0; i < a.length; i += 4) {
      if (a[i] < 245 || a[i + 1] < 245 || a[i + 2] < 245) n++
    }
    return n / (a.length / 4)
  }
  function pointer(type, x, y, extra = {}) {
    const rect = b.container.getBoundingClientRect()
    const ev = new PointerEvent(type, {
      clientX: rect.left + x,
      clientY: rect.top + y,
      button: type === 'pointermove' ? -1 : 0,
      buttons: type === 'pointerup' ? 0 : 1,
      bubbles: true,
      cancelable: true,
      pointerId: 11,
      pointerType: 'mouse',
      isPrimary: true,
      ...extra,
    })
    b.container.dispatchEvent(ev)
  }
  async function drag(x1, y1, x2, y2, steps = 8) {
    pointer('pointermove', x1, y1)
    await sleep(20)
    pointer('pointerdown', x1, y1)
    await sleep(20)
    for (let i = 1; i <= steps; i++) {
      const t = i / steps
      pointer('pointermove', x1 + (x2 - x1) * t, y1 + (y2 - y1) * t)
      await sleep(16)
    }
    pointer('pointerup', x2, y2)
    await sleep(60)
  }

  b.clearCanvas()
  b.generateTestElements(120)
  b.setTool('selection')
  await settle()

  // 1. 有内容
  const base = grab()
  check('静止层渲染出内容', inkRatio(base) > 0.02, `非背景像素 ${(inkRatio(base) * 100).toFixed(1)}%`)

  // 2. 平移往返：瓦片复用后画面必须与首次一致
  const v0 = { scrollX: b.viewport.scrollX, scrollY: b.viewport.scrollY, zoom: b.viewport.zoom }
  b.setViewport({ scrollX: v0.scrollX + 137, scrollY: v0.scrollY + 91 })
  await settle()
  const panned = grab()
  check('平移确实改变了画面', diffRatio(base, panned) > 0.01, `差异 ${(diffRatio(base, panned) * 100).toFixed(2)}%`)
  b.setViewport({ scrollX: v0.scrollX, scrollY: v0.scrollY })
  await settle()
  const back = grab()
  const panDiff = diffRatio(base, back)
  check('平移往返后画面一致（瓦片复用无残留）', panDiff < 0.002, `差异 ${(panDiff * 100).toFixed(3)}%`)

  // 3. 缩放往返：跨档放大再回来，画面必须复原
  b.setViewport({ zoom: v0.zoom * 1.9 })
  await settle()
  const zoomed = grab()
  check('缩放后画面有内容', inkRatio(zoomed) > 0.02, `非背景像素 ${(inkRatio(zoomed) * 100).toFixed(1)}%`)
  b.setViewport({ zoom: v0.zoom })
  await settle()
  const zoomBack = diffRatio(base, grab())
  check('缩放往返后画面一致', zoomBack < 0.004, `差异 ${(zoomBack * 100).toFixed(3)}%`)

  // 4. 拖动元素：脏瓦片必须重画（点在描边上：无填充的矩形只有描边可命中）
  const el = b.scene.elements.find((e) => e.type === 'rectangle')
  b.setSelection([el.id])
  const sx = (el.x + 2 + b.viewport.scrollX) * b.viewport.zoom
  const sy = (el.y + el.height / 2 + b.viewport.scrollY) * b.viewport.zoom
  const startX = el.x
  const startY = el.y
  const beforeDrag = grab()
  const sceneX = el.x + 2
  const sceneY = el.y + el.height / 2
  const hitProbe = b.scene.hitTest(sceneX, sceneY, { threshold: 10 / b.viewport.zoom })
  check('选择工具在描边上能命中元素', !!hitProbe, hitProbe ? `命中 ${hitProbe.type}` : '没命中')
  pointer('pointermove', sx, sy)
  await sleep(30)
  pointer('pointerdown', sx, sy)
  await sleep(40)
  check('按下后进入拖拽', b.interaction?.kind === 'drag', `interaction=${b.interaction?.kind ?? 'null'}`)
  for (let i = 1; i <= 8; i++) {
    const t = i / 8
    pointer('pointermove', sx + 80 * t, sy + 60 * t)
    await sleep(16)
  }
  pointer('pointerup', sx + 80, sy + 60)
  await sleep(80)
  await settle()
  const moved = b.scene.get(el.id)
  const afterDrag = grab()
  check('拖动后元素位置变化', Math.abs(moved.x - startX) > 40, `Δx=${(moved.x - startX).toFixed(1)}`)
  check(
    '拖动后静止层已更新（旧位置瓦片重画）',
    diffRatio(beforeDrag, afterDrag) > 0.0002,
    `差异 ${(diffRatio(beforeDrag, afterDrag) * 100).toFixed(3)}%`,
  )

  // 5. 撤销：画面回到拖动前
  b.undo()
  await settle()
  const undone = diffRatio(beforeDrag, grab())
  check('撤销后画面复原', undone < 0.0004, `差异 ${(undone * 100).toFixed(3)}%`)

  // 6. 自由笔：书写期间只有墨迹层，抬笔后墨迹层清空、静止层留下笔迹
  b.setTool('freedraw')
  const cx = 420
  const cy = 240
  pointer('pointermove', cx, cy)
  await sleep(20)
  pointer('pointerdown', cx, cy)
  for (let i = 1; i <= 24; i++) {
    pointer('pointermove', cx + i * 6, cy + Math.sin(i / 3) * 26)
    await sleep(16)
    if (i % 6 === 0) b.forceRender() // 这个会话里 rAF 会被节流，手动推一帧
  }
  b.forceRender()
  const inkCanvas = r.inkCanvas
  const ictx = inkCanvas.getContext('2d')
  const inkDuring = ictx.getImageData(0, 0, inkCanvas.width, inkCanvas.height).data
  let inkPixels = 0
  for (let i = 3; i < inkDuring.length; i += 4) if (inkDuring[i] > 8) inkPixels++
  check('书写期间墨迹层有内容', inkPixels > 200, `不透明像素 ${inkPixels}`)
  const liveStroke = b.scene.elements.find((e) => e.type === 'freedraw')
  check('书写期间已落采样点', (liveStroke?.points.length ?? 0) > 10, `${liveStroke?.points.length ?? 0} 点`)
  pointer('pointerup', cx + 24 * 6, cy)
  await settle()
  const inkAfter = ictx.getImageData(0, 0, inkCanvas.width, inkCanvas.height).data
  let inkLeft = 0
  for (let i = 3; i < inkAfter.length; i += 4) if (inkAfter[i] > 8) inkLeft++
  check('抬笔后墨迹层清空', inkLeft === 0, `残留 ${inkLeft}`)
  const afterStroke = grab()
  check('抬笔后静止层留下笔迹', diffRatio(base, afterStroke) > 0.0002, `差异 ${(diffRatio(base, afterStroke) * 100).toFixed(2)}%`)

  // 7. 保存：Worker 通道落库，读回来元素数与点集完整
  b.setTool('selection')
  await b.flushAutosave()
  const saved = await b.listSnapshots()
  const storage = await import('/src/engine/storage.ts')
  const current = await storage.loadCurrent()
  check('Worker 保存已写入 IndexedDB', !!current && current.elements.length === b.scene.count(),
    current ? `落库 ${current.elements.length} / 场景 ${b.scene.count()}` : '未读到文档')
  const live = b.scene.elements.find((e) => e.type === 'freedraw')
  const savedEl = current?.elements.find((e) => e.id === live?.id)
  check(
    '保存保留自由笔点集',
    !!savedEl && savedEl.points.length === live.points.length && (savedEl.pressures || []).length === (live.pressures || []).length,
    savedEl
      ? `点 ${savedEl.points.length}/${live.points.length}，压感 ${(savedEl.pressures || []).length}/${(live.pressures || []).length}`
      : '未找到该笔画',
  )
  check('快照列表可读', Array.isArray(saved), `${saved.length} 个快照`)

  // 8. 恢复文档后静止层能重画
  b.loadDocument({ elements: current.elements, files: current.files, appState: current.appState }, { resetViewport: true, restoreSession: true })
  await settle()
  check('重新载入后静止层有内容', inkRatio(grab()) > 0.02, `非背景像素 ${(inkRatio(grab()) * 100).toFixed(1)}%`)

  return [...out, { name: '全程无未捕获异常', ok: errors.length === 0, detail: errors.slice(0, 3).join(' | ') }]
}

main().catch((e) => {
  console.error('校验脚本异常：', e.message)
  process.exitCode = 1
  try {
    ws?.close()
  } catch {
    /* ignore */
  }
})
