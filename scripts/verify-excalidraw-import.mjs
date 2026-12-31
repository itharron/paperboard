/**
 * Excalidraw 兼容导入专项自检：真实打开 12026056018高数A.excalidraw（2441 条自由笔）。
 * 用法：node scripts/verify-excalidraw-import.mjs
 * 前置：dev server 跑在 5173；Chrome 带 --remote-debugging-port=9222 且已打开该站点。
 * 脚本会自己在 5199 端口起一个只读静态服务，把 .excalidraw 喂给页面（避免 10MB 走 CDP）。
 */
import { createServer } from 'node:http'
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const PORT = process.env.CDP_PORT ?? '9222'
const URL_BASE = process.env.APP_URL ?? 'http://localhost:5173/'
const FILE_DIR = process.env.IMPORT_DIR ?? 'D:\\itharron\\Documents\\Trae-CN\\temp_20261231_01'
const FILE_NAME = process.env.IMPORT_FILE ?? 'gaoshuA.excalidraw'
const FILE_PORT = Number(process.env.IMPORT_PORT ?? 5199)
const EVIDENCE_DIR = process.env.EVIDENCE_DIR ?? 'D:\\itharron\\Documents\\Trae-CN\\temp_20261231_01\\paperboard-evidence'

let msgId = 0
let ws
const pending = new Map()
const results = []
const consoleErrors = []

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

async function screenshot(name) {
  const res = await send('Page.captureScreenshot', { format: 'png' })
  const file = join(EVIDENCE_DIR, `${name}.png`)
  writeFileSync(file, Buffer.from(res.data, 'base64'))
  return file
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
      const text = msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text
      consoleErrors.push(text)
      console.log('  [页面异常]', text)
      return
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      const text = msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ')
      consoleErrors.push(text)
      console.log('  [console.error]', text)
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

async function reload(url = URL_BASE) {
  await send('Page.navigate', { url })
  for (let i = 0; i < 60; i++) {
    const ok = await evaluate('typeof window.__paperboard !== "undefined"').catch(() => false)
    if (ok) break
    await sleep(100)
  }
  await sleep(600)
}

function startFileServer() {
  const server = createServer((req, res) => {
    const name = decodeURIComponent((req.url ?? '/').split('?')[0]).replace(/^\//, '')
    const file = join(FILE_DIR, name)
    if (!existsSync(file)) {
      res.writeHead(404)
      res.end('not found')
      return
    }
    const body = readFileSync(file)
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Content-Length': body.length,
    })
    res.end(body)
  })
  return new Promise((resolve) => server.listen(FILE_PORT, () => resolve(server)))
}

async function main() {
  if (!existsSync(EVIDENCE_DIR)) mkdirSync(EVIDENCE_DIR, { recursive: true })
  const server = await startFileServer()
  await connect()
  await reload()
  await evaluate('__paperboard.newDocument(); __paperboard.resetPreferences(); __paperboard.resetZoom(); 1')
  await sleep(200)

  /* ---------------------- 1. 载入真实文件 ---------------------- */
  const loadInfo = await evaluate(`(async () => {
    const t0 = performance.now()
    const text = await (await fetch('http://127.0.0.1:${FILE_PORT}/${encodeURIComponent(FILE_NAME)}')).text()
    const t1 = performance.now()
    const raw = JSON.parse(text)
    __paperboard.loadDocumentJSON(raw, { resetViewport: false })
    const t2 = performance.now()
    __paperboard.forceRender()
    const t3 = performance.now()
    return { bytes: text.length, fetchParseMs: Math.round(t1 - t0), loadMs: Math.round(t2 - t1), renderMs: Math.round(t3 - t2) }
  })()`)
  await sleep(400)
  console.log(`  文件 ${(loadInfo.bytes / 1024 / 1024).toFixed(1)}MB，下载+解析 ${loadInfo.fetchParseMs}ms，载入 ${loadInfo.loadMs}ms，整层重绘 ${loadInfo.renderMs}ms`)

  const stats = await evaluate(`(() => {
    const els = __paperboard.scene.elements
    const types = {}
    let deviceMode = 0
    let points = 0
    let idxSorted = true
    for (let i = 0; i < els.length; i++) {
      const el = els[i]
      types[el.type] = (types[el.type] || 0) + 1
      if (el.pressureMode === 'device') deviceMode++
      points += el.points.length
      if (i && String(els[i - 1].index) > String(el.index)) idxSorted = false
    }
    return {
      count: els.length, types, deviceMode, points, idxSorted,
      firstIndex: els[0].index, lastIndex: els[els.length - 1].index,
      background: __paperboard.docBackground,
      pattern: __paperboard.prefs.pattern,
      density: __paperboard.prefs.gridDensity,
      zoom: Number(__paperboard.viewport.zoom.toFixed(3)),
    }
  })()`)
  check(
    '元素数 / 类型与原始文件一致（2441 条 freedraw，无丢失）',
    stats.count === 2441 && stats.types.freedraw === 2441,
    `共 ${stats.count} 个元素，类型分布 ${JSON.stringify(stats.types)}，点数 ${stats.points}`,
  )
  check(
    '自由笔按 Excalidraw 设备压感模式渲染（pressureMode=device）',
    stats.deviceMode === 2441,
    `${stats.deviceMode}/${stats.count} 个元素命中 device 模式`,
  )
  check(
    '图层顺序按 Excalidraw 的 index 排序（不是数组顺序）',
    stats.idxSorted && stats.firstIndex === 'al',
    `首 index=${stats.firstIndex}，末 index=${stats.lastIndex}，非递增处=${stats.idxSorted ? '无' : '有'}`,
  )
  check(
    '画布底色取文件 appState.viewBackgroundColor（#fffce8）',
    stats.background === '#fffce8',
    `docBackground=${stats.background}`,
  )
  check(
    '网格开关还原（gridModeEnabled=true, gridSize=20, gridStep=5 → 粗网格/20）',
    stats.pattern === 'grid-bold' && stats.density === 20,
    `pattern=${stats.pattern}，density=${stats.density}`,
  )

  /* ---------------------- 1b. 「打开文件」走的那条解析路径同样正确 ---------------------- */
  const openPath = await evaluate(`(async () => {
    const { parseDocumentText } = await import('/src/engine/serialize.ts')
    const text = await (await fetch('http://127.0.0.1:${FILE_PORT}/${encodeURIComponent(FILE_NAME)}')).text()
    const parsed = parseDocumentText(text)
    return {
      count: parsed.elements.length,
      device: parsed.elements.filter((e) => e.pressureMode === 'device').length,
      warnings: parsed.warnings ?? [],
      types: [...new Set(parsed.elements.map((e) => e.type))],
    }
  })()`)
  check(
    '「打开文件」解析路径（parseDocumentText）结果一致',
    openPath.count === 2441 && openPath.device === 2441 && openPath.warnings.length === 0,
    `元素 ${openPath.count} 个，device 模式 ${openPath.device} 个，降级提示 ${openPath.warnings.length} 条，类型 ${openPath.types.join('/')}`,
  )

  /* ---------------------- 2. 底色与网格真的画出来了 ---------------------- */
  const bgPixel = await evaluate(`(() => {
    __paperboard.forceRender()
    const c = __paperboard.renderer.staticCanvas
    const ctx = c.getContext('2d')
    // 取右下角一块远离内容的区域（内容包围盒在场景左侧）；
    // 单点可能正好落在网格点上，这里取 24x24 块里出现最多的颜色当底色
    const x = Math.round(c.width - 54)
    const y = Math.round(c.height - 54)
    const d = ctx.getImageData(x, y, 24, 24).data
    const tally = new Map()
    for (let i = 0; i < d.length; i += 4) {
      const key = d[i] + ',' + d[i + 1] + ',' + d[i + 2]
      tally.set(key, (tally.get(key) ?? 0) + 1)
    }
    const best = [...tally.entries()].sort((a, b) => b[1] - a[1])[0][0]
    return best.split(',').map(Number)
  })()`)
  check(
    '静止层确实铺了文件底色（#fffce8 = 255,252,232）',
    Math.abs(bgPixel[0] - 255) <= 3 && Math.abs(bgPixel[1] - 252) <= 3 && Math.abs(bgPixel[2] - 232) <= 5,
    `画布像素 rgb(${bgPixel.join(',')})`,
  )
  await screenshot('10-excalidraw-import-fit')

  /* ---------------------- 3. 笔画确实有墨迹，且笔宽符合 Excalidraw 语义 ---------------------- */
  const ink = await evaluate(`(() => {
    const c = __paperboard.renderer.staticCanvas
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
    let inkCount = 0
    for (let i = 0; i < d.length; i += 4) {
      const lum = (d[i] + d[i + 1] + d[i + 2]) / 3
      if (d[i + 3] > 40 && lum < 200) inkCount++
    }
    return { inkCount, total: c.width * c.height }
  })()`)
  check(
    '整页笔画有像素（不是空白页）',
    ink.inkCount > 20000,
    `深色像素 ${ink.inkCount} 个（占画布 ${((ink.inkCount / ink.total) * 100).toFixed(2)}%）`,
  )

  // 逐元素量笔宽：用同一套 drawElementShape 画到离屏画布，数墨迹面积 / 路径长度
  const widths = await evaluate(`(async () => {
    const { drawElementShape } = await import('/src/engine/shape.ts')
    const els = __paperboard.scene.elements.filter((e) => e.type === 'freedraw').slice(0, 40)
    const measure = (el) => {
      const scale = 2
      const pad = 12
      const c = document.createElement('canvas')
      c.width = Math.ceil((el.width + pad * 2) * scale)
      c.height = Math.ceil((el.height + pad * 2) * scale)
      const ctx = c.getContext('2d')
      ctx.setTransform(scale, 0, 0, scale, pad * scale, pad * scale)
      drawElementShape({ canvas: c, ctx, theme: 'light', scale, getImage: () => null }, el)
      const d = ctx.getImageData(0, 0, c.width, c.height).data
      let count = 0
      for (let i = 0; i < d.length; i += 4) {
        const lum = (d[i] + d[i + 1] + d[i + 2]) / 3
        if (d[i + 3] > 40 && lum < 200) count++
      }
      let len = 0
      for (let i = 1; i < el.points.length; i++) {
        len += Math.hypot(el.points[i][0] - el.points[i - 1][0], el.points[i][1] - el.points[i - 1][1])
      }
      // 面积 / （长度 × 缩放²） = 场景单位下的平均笔宽
      return { len, ink: count, width: count / (scale * scale) / Math.max(len, 1) }
    }
    const out = []
    for (const el of els) {
      const device = measure(el)
      // 对照组：把同一个笔画当作本项目「weight」语义（旧行为：宽度 ≈ strokeWidth×系数）
      const legacy = measure({ ...el, pressureMode: undefined, simulatePressure: true })
      out.push({ widthDevice: Number(device.width.toFixed(2)), widthLegacy: Number(legacy.width.toFixed(2)), len: Number(device.len.toFixed(1)) })
    }
    return out
  })()`)
  const med = (arr) => {
    const s = [...arr].sort((a, b) => a - b)
    return s.length ? s[Math.floor(s.length / 2)] : 0
  }
  const medDevice = med(widths.map((w) => w.widthDevice))
  const medLegacy = med(widths.map((w) => w.widthLegacy))
  // strokeWidth=1 时 Excalidraw 的笔宽范围是 1.7–6.8px（size=4.25、thinning=0.6）
  check(
    '笔宽落在 Excalidraw 语义区间（1.7–6.8px，中位约 4px）',
    widths.length >= 10 && medDevice > 1.9 && medDevice < 6.8,
    `${widths.length} 条笔画中位笔宽 ${medDevice}px（同批按旧 weight 语义只有 ${medLegacy}px）`,
  )
  await screenshot('11-excalidraw-import-zoom2')

  /* ---------------------- 4. 放大细看 + 平移性能 ---------------------- */
  const closeup = await evaluate(`(() => {
    const zoom = 4
    const cx = 1400
    const cy = 1400
    __paperboard.setViewport({
      zoom,
      scrollX: __paperboard.renderer.width / 2 / zoom - cx,
      scrollY: __paperboard.renderer.height / 2 / zoom - cy,
    })
    __paperboard.forceRender()
    const s = __paperboard.renderer.lastStaticStats
    return { zoom, visible: s.visible, drawn: s.drawn, ms: Number(s.ms.toFixed(1)) }
  })()`)
  await sleep(150)
  await screenshot('11-excalidraw-import-zoom4')
  check(
    '放大 4x：笔画按离屏缓存绘制且只画可见元素',
    closeup.drawn > 0 && closeup.visible < 2441,
    `4x 下可见 ${closeup.visible} 个、绘制 ${closeup.drawn} 个，整层 ${closeup.ms}ms`,
  )

  const perf = await evaluate(`(() => {
    const zoom = 1
    const cx = 1400
    const cy = 1400
    __paperboard.setViewport({
      zoom,
      scrollX: __paperboard.renderer.width / 2 / zoom - cx,
      scrollY: __paperboard.renderer.height / 2 / zoom - cy,
    })
    __paperboard.forceRender()
    const first = __paperboard.renderer.lastStaticStats.ms
    const t0 = performance.now()
    for (let i = 0; i < 6; i++) {
      __paperboard.viewport.scrollX -= 0.4
      __paperboard.forceRender()
    }
    const avg = (performance.now() - t0) / 6
    return { first: Number(first.toFixed(1)), avg: Number(avg.toFixed(1)), visible: __paperboard.renderer.lastStaticStats.visible, drawn: __paperboard.renderer.lastStaticStats.drawn }
  })()`)
  await screenshot('12-excalidraw-import-zoom1')
  check(
    '1x 平移：整层重绘耗时可接受（缓存命中后 < 120ms/帧）',
    perf.avg < 120,
    `首帧 ${perf.first}ms，连续平移 6 帧平均 ${perf.avg}ms（可见 ${perf.visible} 个）`,
  )

  /* ---------------------- 5. 交互可用性（命中 / 选中） ---------------------- */
  const hit = await evaluate(`(() => {
    const el = __paperboard.scene.elements[Math.floor(__paperboard.scene.elements.length / 2)]
    // hitTestAt 收场景坐标：取笔画首点（元素 x/y + 局部点）
    const list = __paperboard.hitTestAt(el.x + el.points[0][0], el.y + el.points[0][1])
    return { id: el.id, count: list.length, contains: list.some((e) => e.id === el.id) }
  })()`)
  check('命中测试：笔画上能命中该笔画', hit.contains, `命中 ${hit.count} 个元素（含目标=${hit.contains}）`)

  // 真点一下：导入的笔画要能被选中（可编辑）
  // 会话恢复会把上次的工具带回来，这里显式切回选择工具，避免拿绘图工具去点
  await evaluate('__paperboard.setTool("selection"); 1')
  await sleep(120)
  const dragInfo = await evaluate(`(() => {
    const el = __paperboard.scene.elements[Math.floor(__paperboard.scene.elements.length / 2)]
    __paperboard.setSelection([])
    // 视口换算：screen = (scene + scroll) * zoom，所以把目标点摆到画布中心
    const zoom = 2
    const cx = el.x + el.points[0][0]
    const cy = el.y + el.points[0][1]
    __paperboard.setViewport({
      zoom,
      scrollX: __paperboard.renderer.width / 2 / zoom - cx,
      scrollY: __paperboard.renderer.height / 2 / zoom - cy,
    })
    __paperboard.forceRender()
    const from = __paperboard.toScreen(cx, cy)
    return { id: el.id, from, check: __paperboard.toScene(from[0], from[1]) }
  })()`)
  await sleep(150)
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(dragInfo.from[0]), y: Math.round(dragInfo.from[1]), button: 'none', buttons: 0, pointerType: 'mouse' })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: Math.round(dragInfo.from[0]), y: Math.round(dragInfo.from[1]), button: 'left', buttons: 1, clickCount: 1, pointerType: 'mouse' })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(dragInfo.from[0]), y: Math.round(dragInfo.from[1]), button: 'left', buttons: 1, clickCount: 1, pointerType: 'mouse' })
  await sleep(250)
  const selInfo = await evaluate(`(() => {
    const ids = [...__paperboard.selection]
    const el = ids.length ? __paperboard.scene.get(ids[0]) : null
    return { count: ids.length, type: el?.type ?? null, sameAsTarget: ids.includes(${JSON.stringify(dragInfo.id)}) }
  })()`)
  check(
    '鼠标点选：导入的笔画可被选中（可编辑）',
    selInfo.count === 1 && selInfo.type === 'freedraw',
    `选中 ${selInfo.count} 个，类型=${selInfo.type}，是否同一笔=${selInfo.sameAsTarget}`,
  )

  /* ---------------------- 6. 新画的笔迹仍走本项目笔锋（不受影响） ---------------------- */
  await evaluate('__paperboard.clearSelection(); __paperboard.setPrefs({ penStrength: 70 }); __paperboard.setTool("freedraw"); __paperboard.resetZoom(); 1')
  await sleep(200)
  const { w, h } = await evaluate('({ w: window.innerWidth, h: window.innerHeight })')
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(w * 0.3), y: Math.round(h * 0.7), button: 'none', buttons: 0, pointerType: 'mouse' })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: Math.round(w * 0.3), y: Math.round(h * 0.7), button: 'left', buttons: 1, clickCount: 1, pointerType: 'mouse' })
  for (let i = 1; i <= 18; i++) {
    await send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: Math.round(w * 0.3 + (w * 0.3 * i) / 18),
      y: Math.round(h * 0.7 + Math.sin(i / 3) * 20),
      button: 'left',
      buttons: 1,
      pointerType: 'mouse',
    })
    await sleep(12)
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(w * 0.6), y: Math.round(h * 0.7), button: 'left', buttons: 1, clickCount: 1, pointerType: 'mouse' })
  await sleep(300)
  const newPen = await evaluate(`(() => {
    const els = __paperboard.scene.elements.filter((e) => e.type === 'freedraw')
    const el = els[els.length - 1]
    return { n: els.length, mode: el.pressureMode ?? 'weight', simulate: !!el.simulatePressure, hasPressures: Array.isArray(el.pressures) && el.pressures.length > 2, max: Math.max(...(el.pressures ?? [1])) }
  })()`)
  check(
    '本机新画的笔画仍是 weight 模式（不受导入兼容影响）',
    newPen.mode === 'weight' && newPen.hasPressures,
    `元素总数 ${newPen.n}，pressureMode=${newPen.mode}，simulatePressure=${newPen.simulate}，笔压峰值 ${newPen.max.toFixed(2)}`,
  )
  await screenshot('13-new-stroke-after-import')

  /* ---------------------- 7. 导出 SVG / PNG 带同样的笔画 ---------------------- */
  const svgInfo = await evaluate(`(async () => {
    const { exportSVGString } = await import('/src/engine/export.ts')
    const els = __paperboard.scene.elements.filter((e) => e.type === 'freedraw' && e.pressureMode === 'device').slice(0, 50)
    const svg = exportSVGString({ elements: els, files: __paperboard.scene.files, theme: 'light', background: '#ffffff', transparent: true, scale: 1, padding: 10 })
    return { bytes: svg.length, paths: (svg.match(/<path/g) ?? []).length }
  })()`)
  check('导出 SVG：导入的笔画写成填充轮廓路径', svgInfo.paths >= 50, `50 条笔画 → ${svgInfo.paths} 条 path，${svgInfo.bytes} 字节`)

  const pngInfo = await evaluate(`(async () => {
    const { exportPNGBlob } = await import('/src/engine/export.ts')
    const blob = await exportPNGBlob({ elements: __paperboard.scene.elements, files: __paperboard.scene.files, theme: 'light', background: '#fffce8', transparent: false, scale: 1, padding: 20 })
    const buf = new Uint8Array(await blob.arrayBuffer())
    let bin = ''
    for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i])
    return { b64: btoa(bin), size: buf.length }
  })()`)
  const pngBuf = Buffer.from(pngInfo.b64, 'base64')
  writeFileSync(join(EVIDENCE_DIR, '14-excalidraw-import-full.png'), pngBuf)
  check('导出 PNG：整页导出成功', pngInfo.size > 20000 && pngBuf.slice(1, 4).toString() === 'PNG', `${pngInfo.size} 字节`)

  /* ---------------------- 8. 不支持的类型降级 + 图片真渲染 ---------------------- */
  const compat = await evaluate(`(async () => {
    // 现场生成一张 40x40 的红色 PNG，当作 files 里的图片资源
    const c = document.createElement('canvas')
    c.width = 40
    c.height = 40
    const cx2 = c.getContext('2d')
    cx2.fillStyle = '#e03131'
    cx2.fillRect(0, 0, 40, 40)
    const dataURL = c.toDataURL('image/png')
    const base = { angle: 0, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeStyle: 'solid', strokeWidth: 2, roughness: 1, opacity: 100, seed: 1, version: 1, versionNonce: 1, groupIds: [], isDeleted: false, boundElements: null, roundness: null, frameId: null, locked: false, link: null, index: 'a' + Math.random() }
    const doc = {
      type: 'excalidraw', version: 2, source: 'https://excalidraw.com',
      elements: [
        { ...base, id: 'emb', type: 'embeddable', x: 0, y: 0, width: 200, height: 100, link: 'https://example.com' },
        { ...base, id: 'ifr', type: 'iframe', x: 0, y: 150, width: 200, height: 100 },
        { ...base, id: 'magic', type: 'magicframe', x: 0, y: 300, width: 300, height: 200, name: '魔法画板' },
        { ...base, id: 'sel', type: 'selection', x: 0, y: 0, width: 10, height: 10 },
        { ...base, id: 'future', type: 'futureThing', x: 0, y: 550, width: 120, height: 60 },
        { ...base, id: 'img', type: 'image', x: 400, y: 0, width: 120, height: 120, fileId: 'f1', strokeColor: 'transparent' },
      ],
      files: { f1: { id: 'f1', mimeType: 'image/png', dataURL, created: 1 } },
      appState: { viewBackgroundColor: '#ffffff', zoom: 1, scrollX: 0, scrollY: 0, gridModeEnabled: false },
    }
    __paperboard.loadDocumentJSON(doc, { resetViewport: false })
    // 图片是异步解码的：等它真的加载完再取样
    for (let i = 0; i < 60; i++) {
      const im = __paperboard.renderer.getImage('f1')
      if (im && im.complete && im.naturalWidth > 0) break
      await new Promise((r) => setTimeout(r, 50))
    }
    __paperboard.forceRender()
    const els = __paperboard.scene.elements
    const byId = {}
    for (const el of els) byId[el.id] = { type: el.type, link: el.link ?? null, fileId: el.fileId ?? null }
    // 图片区域取像素：把图片摆到画布中心，放大 2x
    const img = __paperboard.scene.get('img')
    const zoom = 2
    __paperboard.setViewport({ zoom, scrollX: __paperboard.renderer.width / 2 / zoom - (img.x + img.width / 2), scrollY: __paperboard.renderer.height / 2 / zoom - (img.y + img.height / 2) })
    __paperboard.forceRender()
    const p = __paperboard.toScreen(img.x + img.width / 2, img.y + img.height / 2)
    const dpr = __paperboard.renderer.dpr
    const d = __paperboard.renderer.staticCanvas.getContext('2d').getImageData(Math.round(p[0] * dpr), Math.round(p[1] * dpr), 4, 4).data
    const toast = document.querySelector('.toast')?.textContent ?? ''
    return {
      count: els.length, byId, toast,
      imgPixel: [d[0], d[1], d[2], d[3]],
    }
  })()`)
  await screenshot('15-degraded-types-and-image')
  check(
    '未知/外来类型降级为可编辑近似图形（不丢内容）',
    compat.byId.emb?.type === 'rectangle' &&
      compat.byId.ifr?.type === 'rectangle' &&
      compat.byId.magic?.type === 'frame' &&
      compat.byId.future?.type === 'rectangle' &&
      compat.byId.sel === undefined &&
      compat.byId.emb?.link === 'https://example.com',
    `共 ${compat.count} 个元素：embeddable→${compat.byId.emb?.type}（link 保留=${compat.byId.emb?.link}）、iframe→${compat.byId.ifr?.type}、magicframe→${compat.byId.magic?.type}、未知 futureThing→${compat.byId.future?.type}、selection 已跳过`,
  )
  check('降级有可见提示（toast 文案）', compat.toast.includes('降级'), `toast="${compat.toast}"`)
  check(
    '图片资源真的渲染出来了（files.dataURL → 红色像素）',
    compat.imgPixel[0] > 180 && compat.imgPixel[1] < 90 && compat.imgPixel[2] < 90,
    `图片中心像素 rgba(${compat.imgPixel.join(',')})`,
  )

  check('控制台无异常（Runtime.exceptionThrown / console.error）', consoleErrors.length === 0, consoleErrors.length ? consoleErrors.slice(0, 3).join(' | ') : '无')

  /* ---------------------- 收尾 ---------------------- */
  await evaluate(`(async () => { __paperboard.newDocument(); __paperboard.resetPreferences(); __paperboard.resetZoom(); await __paperboard.flushAutosave(); return 1 })()`)
  await sleep(300)
  server.close()

  const failed = results.filter((r) => !r.ok)
  console.log(`\n共 ${results.length} 项，通过 ${results.length - failed.length} 项，失败 ${failed.length} 项`)
  if (failed.length) {
    for (const f of failed) console.log(` - ${f.name}: ${f.detail}`)
    process.exitCode = 1
  }
  console.log(`证据目录：${EVIDENCE_DIR}`)
}

main()
  .catch((err) => {
    console.error('自检脚本异常：', err)
    process.exitCode = 1
  })
  .finally(() => {
    try {
      ws?.close()
    } catch {
      /* ignore */
    }
  })
