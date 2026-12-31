/**
 * 本轮改动专项自检（只验新增/改动，不重跑旧用例）。
 * 用法：node scripts/verify-v2.mjs   （需 dev server + 9222 调试端口的 Chrome）
 * 产物：证据截图写到 EVIDENCE_DIR。
 */
import { mkdirSync, writeFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const PORT = process.env.CDP_PORT ?? '9222'
const URL_BASE = process.env.APP_URL ?? 'http://localhost:5173/'
const EVIDENCE_DIR = process.env.EVIDENCE_DIR ?? 'D:\\itharron\\Documents\\Trae-CN\\temp_20261231_01\\paperboard-evidence'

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

async function click(x, y) {
  await mouse('mouseMoved', x, y, 0)
  await mouse('mousePressed', x, y, 1)
  await mouse('mouseReleased', x, y, 1)
  await sleep(140)
}

async function key(keyName, code, vk, modifiers = 0) {
  const base = { key: keyName, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers }
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...base })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
  await sleep(70)
}

async function drag(x1, y1, x2, y2, steps = 10, opts = {}) {
  const { stepMs = 14, modifiers = 0, holdMs = 0 } = opts
  await mouse('mouseMoved', x1, y1, 0, modifiers)
  await mouse('mousePressed', x1, y1, 1, modifiers)
  for (let i = 1; i <= steps; i++) {
    const t = i / steps
    await mouse('mouseMoved', x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, 1, modifiers)
    await sleep(stepMs)
  }
  if (holdMs) await sleep(holdMs)
  await mouse('mouseReleased', x2, y2, 1, modifiers)
  await sleep(160)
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
      console.log('  [页面异常]', msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text)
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
  // 必须把标签页切到前台，否则 CDP 派发的鼠标事件会被丢弃
  await send('Page.bringToFront').catch(() => {})
  await sleep(200)
}

async function reload(url = URL_BASE) {
  await send('Page.navigate', { url })
  for (let i = 0; i < 50; i++) {
    const ok = await evaluate('typeof window.__paperboard !== "undefined"').catch(() => false)
    if (ok) break
    await sleep(100)
  }
  await sleep(500)
}

const rectOf = (selector) =>
  evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, left: r.left }
  })()`)

const fire = (x, y) => click(Math.round(x), Math.round(y))

async function main() {
  if (!existsSync(EVIDENCE_DIR)) mkdirSync(EVIDENCE_DIR, { recursive: true })
  await connect()
  await reload()

  const { w, h } = await evaluate('({ w: window.innerWidth, h: window.innerHeight })')
  const X = (p) => Math.round(p * w)
  const Y = (p) => Math.round(p * h)
  const reset = async () => {
    await evaluate('__paperboard.newDocument(); __paperboard.resetZoom(); __paperboard.setTool("selection"); 1')
    await evaluate('__paperboard.resetPreferences(); 1')
    await sleep(200)
  }

  /* ============================ 1. 样式面板 ============================ */
  await reset()
  await evaluate('__paperboard.setTool("rectangle")')
  await sleep(80)
  await drag(X(0.35), Y(0.28), X(0.55), Y(0.46))
  await sleep(200)
  const selected = await evaluate('__paperboard.selection.size')
  const panelProbe0 = await evaluate(`(() => {
    const input = document.querySelector('.style-panel .swatch-custom input')
    const r = input.getBoundingClientRect()
    const sw = document.querySelectorAll('.style-panel .swatches')[0].querySelectorAll('.swatch')[1]
    const sr = sw.getBoundingClientRect()
    const top = document.elementFromPoint(sr.left + sr.width / 2, sr.top + sr.height / 2)
    return { inputW: Math.round(r.width), inputH: Math.round(r.height), panelW: Math.round(document.querySelector('.style-panel').getBoundingClientRect().width), topTag: top.tagName, topClass: top.className }
  })()`)
  check(
    '样式面板：隐形取色框不再覆盖面板',
    selected === 1 && panelProbe0.inputW <= 24 && panelProbe0.topTag === 'BUTTON',
    `取色框 ${panelProbe0.inputW}x${panelProbe0.inputH}（面板宽 ${panelProbe0.panelW}），色块最上层=${panelProbe0.topTag}.${panelProbe0.topClass}`,
  )

  const canvasHash = async () => {
    await evaluate('__paperboard.forceRender(); 1')
    return evaluate(`(() => {
      const c = __paperboard.renderer.staticCanvas
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
      let sum = 0
      for (let i = 0; i < d.length; i += 4013) sum = (sum * 31 + d[i]) % 1000000007
      return sum
    })()`)
  }

  const before = await evaluate('JSON.stringify((() => { const e = __paperboard.scene.elements[0]; return { strokeColor: e.strokeColor, backgroundColor: e.backgroundColor, strokeWidth: e.strokeWidth, strokeStyle: e.strokeStyle, roughness: e.roughness, opacity: e.opacity, roundness: e.roundness } })())')
  const hash0 = await canvasHash()

  // 描边色（第 2 个色块 = #e03131）
  const strokeSwatch = await evaluate(`(() => { const sw = document.querySelectorAll('.style-panel .swatches')[0].querySelectorAll('.swatch')[1]; const r = sw.getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 } })()`)
  await fire(strokeSwatch.x, strokeSwatch.y)
  // 填充色（背景第 3 个 = #b2f2bb）
  const bgSwatch = await evaluate(`(() => { const sw = document.querySelectorAll('.style-panel .swatches')[1].querySelectorAll('.swatch')[2]; const r = sw.getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 } })()`)
  await fire(bgSwatch.x, bgSwatch.y)
  // 线宽「粗」
  const widthBtn = await evaluate(`(() => { const seg = [...document.querySelectorAll('.style-panel .seg')].find((s) => s.textContent.includes('粗')); const b = seg.querySelectorAll('button')[2]; const r = b.getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 } })()`)
  await fire(widthBtn.x, widthBtn.y)
  // 虚线
  const dashedBtn = await evaluate(`(() => { const b = document.querySelector('.style-panel button[title="虚线"]'); const r = b.getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 } })()`)
  await fire(dashedBtn.x, dashedBtn.y)
  // 粗糙度「涂鸦」
  const roughBtn = await evaluate(`(() => { const seg = [...document.querySelectorAll('.style-panel .seg')].find((s) => s.textContent.includes('涂鸦')); const b = seg.querySelectorAll('button')[2]; const r = b.getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 } })()`)
  await fire(roughBtn.x, roughBtn.y)
  // 透明度滑杆（点在 60% 位置）
  const opacityRange = await evaluate(`(() => { const r = document.querySelector('.style-panel input[type="range"]').getBoundingClientRect(); return { x: r.left + r.width * 0.6, y: r.top + r.height/2 } })()`)
  await fire(opacityRange.x, opacityRange.y)
  // 圆角
  const roundBtn = await evaluate(`(() => { const b = document.querySelector('.style-panel button[title="圆角"]'); const r = b.getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 } })()`)
  await fire(roundBtn.x, roundBtn.y)
  await sleep(250)

  const after = await evaluate('JSON.stringify((() => { const e = __paperboard.scene.elements[0]; return { strokeColor: e.strokeColor, backgroundColor: e.backgroundColor, strokeWidth: e.strokeWidth, strokeStyle: e.strokeStyle, roughness: e.roughness, opacity: e.opacity, roundness: e.roundness } })())')
  const hash1 = await canvasHash()
  const b0 = JSON.parse(before)
  const b1 = JSON.parse(after)
  const panelAll = [
    b1.strokeColor === '#e03131',
    b1.backgroundColor === '#b2f2bb',
    b1.strokeWidth === 4,
    b1.strokeStyle === 'dashed',
    b1.roughness === 2,
    b1.opacity !== b0.opacity,
    b1.roundness?.type === 3,
  ]
  check(
    '样式面板：7 个控件点击后元素全部更新',
    panelAll.every(Boolean) && hash0 !== hash1,
    `描边 ${b0.strokeColor}→${b1.strokeColor}，填充 ${b0.backgroundColor}→${b1.backgroundColor}，线宽 ${b0.strokeWidth}→${b1.strokeWidth}，${b0.strokeStyle}→${b1.strokeStyle}，粗糙度 ${b0.roughness}→${b1.roughness}，透明度 ${b0.opacity}→${b1.opacity}，圆角 ${JSON.stringify(b1.roundness)}，画布像素 ${hash0 !== hash1 ? '已重绘' : '未变'}`,
  )
  await screenshot('01-style-panel-after-clicks')

  // 撤销：7 次样式改动各一条历史
  for (let i = 0; i < 7; i++) await evaluate('__paperboard.undo(); 1')
  await sleep(300)
  const undone = await evaluate('(() => { const e = __paperboard.scene.elements[0]; if (!e) return null; return { strokeColor: e.strokeColor, strokeWidth: e.strokeWidth, roundness: e.roundness, opacity: e.opacity } })()')
  check(
    '样式面板：改动可撤销',
    !!undone && undone.strokeColor === b0.strokeColor && undone.strokeWidth === b0.strokeWidth && undone.roundness === null,
    undone
      ? `撤销后 描边=${undone.strokeColor} 线宽=${undone.strokeWidth} 圆角=${JSON.stringify(undone.roundness)} 透明度=${undone.opacity}`
      : '撤销后元素不存在（历史步数不符）',
  )

  /* ============================ 2. 笔锋 ============================ */
  await reset()
  await evaluate('__paperboard.setPrefs({ penStrength: 80 }); 1')
  await evaluate('__paperboard.setTool("freedraw")')
  await sleep(100)
  // 慢：40 步、每步 ~3px
  await drag(X(0.25), Y(0.3), X(0.75), Y(0.3), 40, { stepMs: 11 })
  await sleep(200)
  await evaluate('__paperboard.setSelection([]); 1')
  await evaluate('__paperboard.setTool("freedraw")')
  // 快：8 步、跨度相同
  await drag(X(0.25), Y(0.5), X(0.75), Y(0.5), 8, { stepMs: 4 })
  await sleep(300)

  const pen = await evaluate(`(() => {
    const els = __paperboard.scene.elements.filter((e) => e.type === 'freedraw')
    return els.map((e) => {
      const p = e.pressures ?? []
      const mid = p.slice(Math.floor(p.length * 0.25), Math.ceil(p.length * 0.75))
      const avg = mid.reduce((s, v) => s + v, 0) / Math.max(mid.length, 1)
      return { n: p.length, min: Math.min(...p), max: Math.max(...p), avg: Number(avg.toFixed(3)), first: Number(p[0].toFixed(2)), last: Number(p[p.length-1].toFixed(2)), simulate: !!e.simulatePressure, strokeWidth: e.strokeWidth, arr: p.slice(0, 12).map((v) => Number(v.toFixed(2))) }
    })
  })()`)
  const slow = pen[0]
  const fast = pen[1]
  console.log('  [pen] 慢笔 pressures=', JSON.stringify(slow?.arr), ' 快笔 pressures=', JSON.stringify(fast?.arr), ' simulate=', slow?.simulate, fast?.simulate)
  check(
    '笔锋：慢笔比快笔粗（速度推算）',
    !!slow && !!fast && slow.avg > fast.avg * 1.15,
    `慢笔 avg=${slow?.avg}（min ${slow?.min.toFixed(2)} / max ${slow?.max.toFixed(2)}，${slow?.n} 点）  vs  快笔 avg=${fast?.avg}（${fast?.n} 点）`,
  )
  check(
    '笔锋：起笔收笔渐细',
    !!slow && slow.first < slow.max * 0.8 && slow.last < slow.max * 0.8,
    `首点 ${slow?.first}、末点 ${slow?.last}、峰值 ${slow?.max.toFixed(2)}（strokeWidth=${slow?.strokeWidth}）`,
  )

  await evaluate('__paperboard.forceRender(); 1')
  await sleep(120)
  const thickness = await evaluate(`(() => {
    const c = __paperboard.renderer.staticCanvas
    const ctx = c.getContext('2d')
    const dpr = __paperboard.renderer.dpr
    // 在笔迹中段取 9 列，统计每列墨迹像素数取中位数（避免抗锯齿单列误差）
    const measure = (sceneX, sceneY) => {
      const p = __paperboard.toScreen(sceneX, sceneY)
      const columns = []
      for (let dx = -4; dx <= 4; dx++) {
        const x = Math.round((p[0] + dx) * dpr)
        const y0 = Math.round((p[1] - 30) * dpr)
        const col = ctx.getImageData(x, Math.max(0, y0), 1, Math.round(60 * dpr)).data
        let count = 0
        for (let i = 0; i < col.length; i += 4) {
          const lum = (col[i] + col[i + 1] + col[i + 2]) / 3
          if (col[i + 3] > 40 && lum < 235) count++
        }
        columns.push(count / dpr)
      }
      columns.sort((a, b) => a - b)
      return columns[Math.floor(columns.length / 2)]
    }
    const els = __paperboard.scene.elements.filter((e) => e.type === 'freedraw')
    const mid = (e) => [e.x + e.width * 0.5, e.y + e.height * 0.5]
    const s = els[0], f = els[1]
    return { slow: measure(...mid(s)), fast: measure(...mid(f)) }
  })()`)
  check(
    '笔锋：屏幕像素宽度慢 > 快（渲染生效）',
    thickness.slow > thickness.fast + 0.5,
    `慢笔中段笔宽 ${thickness.slow.toFixed(1)}px，快笔中段笔宽 ${thickness.fast.toFixed(1)}px`,
  )

  // 导出：PNG 与 SVG 都带笔锋
  const svg = await evaluate(`(() => {
    const mod = __paperboard
    const els = __paperboard.scene.elements.filter((e) => e.type === 'freedraw')
    return JSON.stringify({ pressuresKept: els.every((e) => Array.isArray(e.pressures) && e.pressures.length === e.points.length) })
  })()`)
  const svgText = await evaluate(`(async () => {
    const { exportSVGString } = await import('/src/engine/export.ts')
    return exportSVGString({ elements: __paperboard.scene.elements, files: __paperboard.scene.files, theme: __paperboard.theme, background: '#ffffff', transparent: true, scale: 1, padding: 10 })
  })()`)
  const penPaths = (svgText.match(/fill="#[0-9a-f]{6}" stroke="none"/gi) ?? []).length
  check(
    '笔锋：写进 SVG 导出（闭合轮廓填充）',
    penPaths >= 2 && JSON.parse(svg).pressuresKept,
    `SVG 中变宽笔迹路径 ${penPaths} 条，元素 pressures 与 points 等长`,
  )
  const pngB64 = await evaluate(`(async () => {
    const { exportPNGBlob } = await import('/src/engine/export.ts')
    const blob = await exportPNGBlob({ elements: __paperboard.scene.elements, files: __paperboard.scene.files, theme: __paperboard.theme, background: '#ffffff', transparent: true, scale: 2, padding: 10 })
    const buf = new Uint8Array(await blob.arrayBuffer())
    let bin = ''
    for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i])
    return btoa(bin)
  })()`)
  const pngBuf = Buffer.from(pngB64, 'base64')
  writeFileSync(join(EVIDENCE_DIR, '02-pen-pressure-export.png'), pngBuf)
  check(
    '笔锋：PNG 导出成功且尺寸正常',
    pngBuf.length > 2000 && pngBuf.slice(1, 4).toString() === 'PNG',
    `${pngBuf.length} 字节`,
  )
  await screenshot('03-pen-strokes-on-canvas')

  // 笔锋强度 0 = 等宽
  await reset()
  await evaluate('__paperboard.setPrefs({ penStrength: 0 }); __paperboard.setTool("freedraw")')
  await drag(X(0.3), Y(0.4), X(0.7), Y(0.4), 20, { stepMs: 10 })
  await sleep(200)
  const flat = await evaluate('(() => { const e = __paperboard.scene.elements[0]; return { all: e.pressures.every((v) => Math.abs(v - 1) < 1e-6), n: e.pressures.length } })()')
  check('笔锋：强度 0 时等宽', flat.all, `${flat.n} 个点压力系数全为 1`)

  /* ============================ 3. 粘滞工具 ============================ */
  await reset()
  await evaluate('__paperboard.setPrefs({ stickyTool: true }); __paperboard.setTool("rectangle")')
  await drag(X(0.2), Y(0.2), X(0.3), Y(0.3))
  const toolAfter1 = await evaluate('__paperboard.tool')
  await drag(X(0.4), Y(0.2), X(0.5), Y(0.3))
  const toolAfter2 = await evaluate('__paperboard.tool')
  const rectCount = await evaluate('__paperboard.scene.elements.length')
  await evaluate('__paperboard.setPrefs({ stickyTool: false }); 1')
  await drag(X(0.6), Y(0.2), X(0.7), Y(0.3))
  const toolAfter3 = await evaluate('__paperboard.tool')
  check(
    '粘滞工具：开启可连续画，关闭后弹回选择',
    toolAfter1 === 'rectangle' && toolAfter2 === 'rectangle' && rectCount === 2 && toolAfter3 === 'selection',
    `第 1 个后=${toolAfter1}，第 2 个后=${toolAfter2}（共 ${rectCount} 个），关闭后=${toolAfter3}`,
  )

  /* ============================ 4. 背景图案 ============================ */
  await reset()
  await evaluate('__paperboard.setPrefs({ gridDensity: 32 }); 1')
  const patterns = ['none', 'dots', 'grid-fine', 'grid-bold', 'isometric', 'ruled']
  const signatures = {}
  const hashes = {}
  for (const p of patterns) {
    await evaluate(`__paperboard.setPattern(${JSON.stringify(p)})`)
    await sleep(120)
    await evaluate('__paperboard.forceRender(); 1')
    await sleep(120)
    signatures[p] = await evaluate(`(() => {
      const c = __paperboard.renderer.staticCanvas
      const dpr = __paperboard.renderer.dpr
      const d = c.getContext('2d').getImageData(0, 0, Math.round(420 * dpr), Math.round(320 * dpr)).data
      let ink = 0
      for (let i = 0; i < d.length; i += 4) { const lum = (d[i] + d[i + 1] + d[i + 2]) / 3; if (d[i + 3] > 60 && lum < 245) ink++ }
      return ink
    })()`)
    hashes[p] = await evaluate(`(() => {
      const c = __paperboard.renderer.staticCanvas
      return c.toDataURL('image/png').slice(-80)
    })()`)
    await screenshot(`04-pattern-${p}`)
  }
  const uniqHash = new Set(Object.values(hashes)).size
  check(
    '背景图案：六种图案各自不同（渲染哈希 + 像素统计）',
    uniqHash === 6 && signatures.none === 0,
    patterns.map((p) => `${p}=${signatures[p]}`).join('，') + `；不同渲染 ${uniqHash}/6`,
  )
  const densitySig = {}
  const densityHash = {}
  for (const d of [10, 16, 20, 32]) {
    await evaluate(`__paperboard.setPrefs({ pattern: 'grid-fine', gridDensity: ${d} }); 1`)
    await sleep(100)
    await evaluate('__paperboard.forceRender(); 1')
    await sleep(120)
    densitySig[d] = await evaluate(`(() => {
      const c = __paperboard.renderer.staticCanvas
      const dpr = __paperboard.renderer.dpr
      const d = c.getContext('2d').getImageData(0, 0, Math.round(420 * dpr), Math.round(320 * dpr)).data
      let ink = 0
      for (let i = 0; i < d.length; i += 4) { const lum = (d[i] + d[i + 1] + d[i + 2]) / 3; if (d[i + 3] > 60 && lum < 245) ink++ }
      return ink
    })()`)
    densityHash[d] = await evaluate(`__paperboard.renderer.staticCanvas.toDataURL('image/png').slice(-80)`)
  }
  await evaluate('__paperboard.setPrefs({ gridDensity: 7 }); 1')
  await sleep(250)
  const customDensity = await evaluate('__paperboard.prefs.gridDensity')
  await evaluate('__paperboard.setPrefs({ gridDensity: 900 }); 1')
  await sleep(150)
  const clampedDensity = await evaluate('__paperboard.prefs.gridDensity')
  check(
    '背景密度：10/16/20/32 四档线量递减（间距越大越疏）+ 自定义范围钳制',
    densitySig[10] > densitySig[16] && densitySig[16] > densitySig[20] && densitySig[20] > densitySig[32] && customDensity === 7 && clampedDensity === 200,
    `ink 间距10→${densitySig[10]}，16→${densitySig[16]}，20→${densitySig[20]}，32→${densitySig[32]}（四档渲染哈希 ${new Set(Object.values(densityHash)).size}/4 不同）；自定义 7→${customDensity}，900→${clampedDensity}`,
  )
  // 换图案后静止层必须重绘（元素缓存 key 含图案）
  await evaluate(`__paperboard.newDocument(); 1`)
  await sleep(100)
  await evaluate(`__paperboard.setPrefs({ pattern: 'dots' }); 1`)
  await sleep(200)
  await evaluate('__paperboard.forceRender(); 1')
  const cnt0 = await evaluate('__paperboard.renderer.staticRenderCount')
  await evaluate(`__paperboard.setPrefs({ pattern: 'isometric' }); 1`)
  await sleep(200)
  await evaluate('__paperboard.forceRender(); 1')
  const cnt1 = await evaluate('__paperboard.renderer.staticRenderCount')
  const h0 = await evaluate(`__paperboard.renderer.staticCanvas.toDataURL('image/png').slice(-80)`)
  await evaluate(`__paperboard.setPrefs({ pattern: 'dots' }); 1`)
  await sleep(100)
  await evaluate('__paperboard.forceRender(); 1')
  const h1 = await evaluate(`__paperboard.renderer.staticCanvas.toDataURL('image/png').slice(-80)`)
  check('背景图案：切换触发静止层重绘（内容随之变化）', cnt1 > cnt0 && h0 !== h1, `重绘次数 ${cnt0} → ${cnt1}；两次渲染哈希${h0 !== h1 ? '不同' : '相同'}`)

  /* ============================ 5. 命中判定 ============================ */
  await reset()
  await evaluate(`(() => {
    const mk = (x, y, w, h, extra = {}) => ({
      id: 'hit-' + Math.random().toString(36).slice(2, 9),
      type: 'rectangle', x, y, width: w, height: h, angle: 0,
      strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeStyle: 'solid',
      strokeWidth: 2, roughness: 0, opacity: 100, seed: 1, versionNonce: 1, version: 1,
      groupIds: [], isDeleted: false, boundElements: null, containerId: null, startBinding: null, endBinding: null,
      text: '', fontSize: 20, fontFamily: 1, textAlign: 'left', points: [], roundness: null, frameId: null, locked: false,
      ...extra,
    })
    const a = mk(400, 200, 200, 100)
    const b = mk(900, 200, 100, 100, { backgroundColor: '#a5d8ff' })
    const c = mk(500, 240, 100, 100, { backgroundColor: '#ffc9c9' })  // 与 a 重叠，位于上层
    const r = mk(400, 500, 200, 100, { angle: Math.PI / 6 })
    __paperboard.scene.addAll([a, b, c, r])
    __paperboard.scene.touch()
    __paperboard.requestStaticRender()
    return 1
  })()`)
  await sleep(300)
  const hitAt = async (sx, sy) =>
    evaluate(`(() => { const list = __paperboard.hitTestAt(${sx}, ${sy}); return list && list.length ? list[0].id : null })()`)
  const ids = await evaluate(`(() => { const els = __paperboard.scene.elements; return { a: els[0].id, b: els[1].id, c: els[2].id, r: els[3].id } })()`)

  const onStroke = await hitAt(400.5, 250) // 左边框内 0.5px
  const outside2 = await hitAt(397, 250) // 描边外沿再往外 2px（中心线外 3px）
  const insideEmpty2 = await hitAt(460, 215) // 未填充图形内部
  const filledInside = await hitAt(950, 250)
  check(
    '命中：未填充只命中描边，填充命中内部',
    onStroke === ids.a && outside2 === null && insideEmpty2 === null && filledInside === ids.b,
    `描边内 0.5px→${onStroke === ids.a ? '命中' : '未命中'}，描边外沿+2px→${outside2 ?? '未命中'}，未填充内部→${insideEmpty2 ?? '未命中'}，填充内部→${filledInside === ids.b ? '命中' : '未命中'}`,
  )
  const overlapTop = await hitAt(550, 260) // a 与 c 重叠区域 → 应命中上层 c
  check('命中：重叠时选最上层', overlapTop === ids.c, `重叠点命中=${overlapTop === ids.c ? '上层 c' : overlapTop === ids.a ? '下层 a' : overlapTop}`)

  // 旋转矩形：局部坐标命中判定
  const rotProbe = await evaluate(`(() => {
    const el = __paperboard.scene.get(${JSON.stringify(ids.r)})
    const cx = el.x + el.width / 2
    const cy = el.y + el.height / 2
    const rad = el.angle
    const local = (lx, ly) => {
      const dx = lx - el.width / 2, dy = ly - el.height / 2
      return [cx + dx * Math.cos(rad) - dy * Math.sin(rad), cy + dx * Math.sin(rad) + dy * Math.cos(rad)]
    }
    return { border: local(0.5, 50), outside: local(-3.5, 50), corner: local(1, 1) }
  })()`)
  const rotOn = await hitAt(rotProbe.border[0], rotProbe.border[1])
  const rotOff = await hitAt(rotProbe.outside[0], rotProbe.outside[1])
  check(
    '命中：旋转元素按局部坐标判定',
    rotOn === ids.r && rotOff === null,
    `旋转后左边框内 0.5px→${rotOn === ids.r ? '命中' : '未命中'}，框外 3.5px→${rotOff ?? '未命中'}`,
  )

  // 框选：半包含 vs 全包含（用元素包围盒换算屏幕坐标）
  const selCount = async () => evaluate('__paperboard.selection.size')
  const boxPts = await evaluate(`(() => {
    const el = __paperboard.scene.get(${JSON.stringify(ids.a)})
    const t = (x, y) => __paperboard.toScreen(x, y)
    return {
      halfFrom: t(el.x - 12, el.y - 12),
      halfTo: t(el.x + el.width * 0.5, el.y + el.height * 0.5),
      fullFrom: t(el.x - 20, el.y - 20),
      fullTo: t(el.x + el.width + 20, el.y + el.height + 20),
    }
  })()`)
  await evaluate('__paperboard.clearSelection(); 1')
  await drag(Math.round(boxPts.halfFrom[0]), Math.round(boxPts.halfFrom[1]), Math.round(boxPts.halfTo[0]), Math.round(boxPts.halfTo[1]), 8)
  const halfSel = await selCount()
  await evaluate('__paperboard.clearSelection(); 1')
  await drag(Math.round(boxPts.fullFrom[0]), Math.round(boxPts.fullFrom[1]), Math.round(boxPts.fullTo[0]), Math.round(boxPts.fullTo[1]), 10)
  const fullSel = await selCount()
  check('框选：完全包住才选中（相交不算）', halfSel === 0 && fullSel >= 1, `半包含选中 ${halfSel} 个，全包含选中 ${fullSel} 个`)

  /* ============================ 6. 吸附与参考线 ============================ */
  await reset()
  /** 每个子测试前重建场景，避免上一步的拖拽/删除影响到后续 */
  const setupSnapScene = async (withB = false) => {
    await evaluate(`(() => {
      const mk = (id, x, y, w, h, extra = {}) => ({
        id, type: 'rectangle', x, y, width: w, height: h, angle: 0,
        strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeStyle: 'solid',
        strokeWidth: 2, roughness: 0, opacity: 100, seed: 1, versionNonce: 1, version: 1,
        groupIds: [], isDeleted: false, boundElements: null, containerId: null, startBinding: null, endBinding: null,
        text: '', fontSize: 20, fontFamily: 1, textAlign: 'left', points: [], roundness: null, frameId: null, locked: false,
        ...extra,
      })
      __paperboard.newDocument()
      const els = [mk('fixed-a', 630, 200, 100, 100), mk('mover', 1000, 400, 100, 100)]
      if (${withB}) els.push(mk('fixed-b', 930, 200, 100, 100))
      __paperboard.scene.addAll(els)
      __paperboard.scene.touch()
      __paperboard.forceRender()
      return __paperboard.scene.count()
    })()`)
    await sleep(120)
  }
  await setupSnapScene()

  // 未填充矩形只能从描边开始拖（新命中规则），所以抓左边框
  const dragMoverTo = async (targetMinX, targetMinY, opts = {}) => {
    const info = await evaluate(`(() => {
      const el = __paperboard.scene.get('mover')
      const from = __paperboard.toScreen(el.x + 0.5, el.y + el.height / 2)
      const to = __paperboard.toScreen(${targetMinX} + 0.5, ${targetMinY} + el.height / 2)
      return { from, to }
    })()`)
    await drag(Math.round(info.from[0]), Math.round(info.from[1]), Math.round(info.to[0]), Math.round(info.to[1]), 12, opts)
    return evaluate(`(() => { const el = __paperboard.scene.get('mover'); return { x: el.x, y: el.y } })()`)
  }

  const resetMover = async (x, y) => {
    await evaluate(`(() => { __paperboard.clearSelection(); const el = __paperboard.scene.get('mover'); el.x = ${x}; el.y = ${y}; __paperboard.scene.touch(); __paperboard.requestStaticRender(); return 1 })()`)
    await sleep(140)
    await evaluate('__paperboard.forceRender(); 1')
  }

  // 阈值 4：中心差 10px 不吸附
  await evaluate(`__paperboard.setPrefs({ snap: { enabled: true, objectSnap: true, gridSnap: false, equalSpacing: false, threshold: 4, guide: 'full' } }); 1`)
  await setupSnapScene()
  const moved = await dragMoverTo(640, 400)
  const t4Diff = Math.abs(moved.x + 50 - 680)
  // 阈值 20：同样操作应吸附到中心对齐
  await evaluate(`__paperboard.setPrefs({ snap: { enabled: true, objectSnap: true, gridSnap: false, equalSpacing: false, threshold: 20, guide: 'full' } }); 1`)
  await setupSnapScene()
  const snapped = await dragMoverTo(640, 400)
  const t20Diff = Math.abs(snapped.x + 50 - 680)
  check(
    '吸附阈值：4px 不吸、20px 吸（中心对齐）',
    t4Diff > 5 && t20Diff < 1,
    `阈值 4：中心差 ${t4Diff.toFixed(1)}px；阈值 20：中心差 ${t20Diff.toFixed(1)}px`,
  )

  // 参考线三档
  const guideResult = {}
  for (const mode of ['off', 'short', 'full']) {
    await evaluate(`__paperboard.setPrefs({ snap: { enabled: true, objectSnap: true, gridSnap: false, equalSpacing: false, threshold: 20, guide: ${JSON.stringify(mode)} } }); 1`)
    await setupSnapScene()
    const info = await evaluate(`(() => {
      const el = __paperboard.scene.get('mover')
      const from = __paperboard.toScreen(el.x + 0.5, el.y + el.height / 2)
      const to = __paperboard.toScreen(640.5, el.y + el.height / 2)
      return { from, to }
    })()`)
    await evaluate('__paperboard.clearSelection(); __paperboard.forceRender(); 1')
    await mouse('mouseMoved', Math.round(info.from[0]), Math.round(info.from[1]), 0)
    await mouse('mousePressed', Math.round(info.from[0]), Math.round(info.from[1]), 1)
    for (let i = 1; i <= 12; i++) {
      await mouse('mouseMoved', Math.round(info.from[0] + ((info.to[0] - info.from[0]) * i) / 12), Math.round(info.from[1] + ((info.to[1] - info.from[1]) * i) / 12), 1)
      await sleep(12)
    }
    const lines = await evaluate('JSON.stringify(__paperboard.overlay.snapLines)')
    const flash = await evaluate('JSON.stringify(__paperboard.overlay.snapHighlight ? __paperboard.overlay.snapHighlight.rects.length : null)')
    await mouse('mouseReleased', Math.round(info.to[0]), Math.round(info.to[1]), 1)
    await sleep(220)
    const parsed = JSON.parse(lines)
    const span = parsed.length ? Math.abs(parsed[0].to - parsed[0].from) : 0
    guideResult[mode] = { count: parsed.length, span: Number(span.toFixed(1)), flash }
  }
  check(
    '参考线三档：关闭 0 条 / 短线段约 40px / 贯穿线更长',
    guideResult.off.count === 0 && guideResult.short.count > 0 && Math.abs(guideResult.short.span - 40) < 2 && guideResult.full.count > 0 && guideResult.full.span > 60,
    `off=${guideResult.off.count} 条；short=${guideResult.short.count} 条、长度 ${guideResult.short.span}px；full=${guideResult.full.count} 条、长度 ${guideResult.full.span}px`,
  )
  check(
    '参考线关闭时仍有吸附高亮反馈',
    guideResult.off.count === 0 && guideResult.off.flash !== 'null' && guideResult.off.flash !== null,
    `off 档高亮元素数=${guideResult.off.flash}`,
  )

  // Alt 临时关闭
  await evaluate(`__paperboard.setPrefs({ snap: { enabled: true, objectSnap: true, gridSnap: false, equalSpacing: false, threshold: 20, guide: 'full' } }); 1`)
  await setupSnapScene()
  const altMoved = await dragMoverTo(640, 400, { modifiers: 1 })
  const altDiff = Math.abs(altMoved.x + 50 - 680)
  check('Alt 拖拽临时关闭吸附', altDiff > 5, `按住 Alt 拖到中心差 ${altDiff.toFixed(1)}px（未吸附）`)

  // 元素吸附 / 网格吸附互不影响
  await evaluate(`__paperboard.setPrefs({ snap: { enabled: true, objectSnap: false, gridSnap: true, equalSpacing: false, threshold: 20, guide: 'off' }, gridDensity: 100 }); 1`)
  await setupSnapScene()
  const gridOnly = await dragMoverTo(612, 403) // 212 → 吸到 200；403 → 吸到 400
  const gridSnapped = Math.abs(gridOnly.x - 600) < 1.5 && Math.abs(gridOnly.y - 400) < 1.5
  await evaluate(`__paperboard.setPrefs({ snap: { enabled: true, objectSnap: true, gridSnap: false, equalSpacing: false, threshold: 20, guide: 'off' }, gridDensity: 100 }); 1`)
  await setupSnapScene()
  const objOnly = await dragMoverTo(640, 400)
  const objSnapped = Math.abs(objOnly.x + 50 - 680) < 1 && Math.abs(objOnly.x - 600) > 1
  check(
    '元素吸附 / 网格吸附互不影响',
    gridSnapped && objSnapped,
    `仅网格：x=${gridOnly.x.toFixed(1)}、y=${gridOnly.y.toFixed(1)}（吸到 600/400）；仅元素：中心差 ${Math.abs(objOnly.x + 50 - 680).toFixed(1)}px 且未吸网格（x=${objOnly.x.toFixed(1)}）`,
  )

  // 等距吸附开关（场景里放 fixed-a 与 fixed-b，间隔 200）
  await evaluate(`__paperboard.setPrefs({ snap: { enabled: true, objectSnap: false, gridSnap: false, equalSpacing: false, threshold: 8, guide: 'off' } }); 1`)
  await setupSnapScene(true)
  const eqOff = await dragMoverTo(1238, 200) // 与 fixed-b（930..1030）间隔 208，差 8px → 关闭时不吸
  await evaluate(`__paperboard.setPrefs({ snap: { enabled: true, objectSnap: false, gridSnap: false, equalSpacing: true, threshold: 8, guide: 'off' } }); 1`)
  await setupSnapScene(true)
  const eqOn = await dragMoverTo(1238, 200)
  check(
    '等距吸附：关闭不触发、开启后贴齐等距',
    Math.abs(eqOff.x - 1238) < 2 && Math.abs(eqOn.x - 1230) < 2,
    `关闭时 x=${eqOff.x.toFixed(1)}，开启时 x=${eqOn.x.toFixed(1)}（期望 1238 vs 1230）`,
  )
  await screenshot('05-snap-grid-identity')

  /* ============================ 7. 工具栏徽标与反向切换 ============================ */
  await reset()
  const badgeInfo = await evaluate(`(() => {
    const btns = [...document.querySelectorAll('.toolbar .tool-btn')]
    const first = btns[0]
    const b = first.querySelector('.badge')
    const cs = b ? getComputedStyle(b) : null
    const rect = first.getBoundingClientRect()
    return {
      count: btns.length,
      withBadge: btns.filter((x) => x.querySelector('.badge')).length,
      labels: btns.map((x) => x.querySelector('.badge')?.textContent?.trim() ?? '').join(''),
      size: [Math.round(rect.width), Math.round(rect.height)],
      ctrlSize: (() => { const c = document.querySelector('.toolbar .icon-btn:not(.tool-btn)'); const cr = c.getBoundingClientRect(); return [Math.round(cr.width), Math.round(cr.height)] })(),
      position: cs?.position,
      pointerEvents: cs?.pointerEvents,
      fontSize: cs?.fontSize,
      badgeInIcon: !!b && b.getBoundingClientRect().right <= rect.right + 1 && b.getBoundingClientRect().bottom <= rect.bottom + 1 && b.getBoundingClientRect().left >= rect.left,
    }
  })()`)
  const TOOL_COUNT = 15
  check(
    '工具栏：快捷键徽标常驻（每个工具都有、图标内右下、不占布局）',
    badgeInfo.count === TOOL_COUNT &&
      badgeInfo.withBadge === TOOL_COUNT &&
      badgeInfo.position === 'absolute' &&
      badgeInfo.pointerEvents === 'none' &&
      badgeInfo.size[0] === badgeInfo.ctrlSize[0] &&
      badgeInfo.size[1] === badgeInfo.ctrlSize[1] &&
      badgeInfo.badgeInIcon,
    `${badgeInfo.count} 个按钮、${badgeInfo.withBadge} 个带徽标（${badgeInfo.labels}），按钮仍 ${badgeInfo.size.join('x')}，position=${badgeInfo.position}，pointer-events=${badgeInfo.pointerEvents}，font=${badgeInfo.fontSize}`,
  )

  const focusRing = await evaluate(`(() => {
    const btn = document.querySelector('.toolbar .tool-btn:nth-child(3)')
    btn.focus()
    const cs = getComputedStyle(btn)
    const res = { outlineWidth: cs.outlineWidth, outlineStyle: cs.outlineStyle, boxShadow: cs.boxShadow }
    btn.blur()
    return res
  })()`)
  check(
    '工具栏：聚焦态无 outline / 焦点环 / box-shadow',
    focusRing.outlineStyle === 'none' && (focusRing.boxShadow === 'none' || focusRing.boxShadow === ''),
    `outline=${focusRing.outlineStyle}/${focusRing.outlineWidth}，box-shadow=${focusRing.boxShadow}`,
  )

  // 三态截图：默认 / 悬停 / 激活
  await evaluate('__paperboard.setTool("selection"); __paperboard.forceRender(); 1')
  await sleep(200)
  await screenshot('07-toolbar-default')
  const rectTool = await evaluate(`(() => {
    const btn = [...document.querySelectorAll('.toolbar .tool-btn')].find((b) => b.querySelector('.badge')?.textContent?.trim() === 'R')
    const r = btn.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  })()`)
  await mouse('mouseMoved', Math.round(rectTool.x), Math.round(rectTool.y), 0)
  await sleep(250)
  await screenshot('08-toolbar-hover')
  await evaluate('__paperboard.setTool("rectangle"); __paperboard.forceRender(); 1')
  await sleep(200)
  await mouse('mouseMoved', Math.round(w * 0.6), Math.round(h * 0.5), 0)
  await sleep(200)
  await screenshot('09-toolbar-active')

  const activeStyle = await evaluate(`(() => {
    const btn = [...document.querySelectorAll('.toolbar .tool-btn')].find((b) => b.querySelector('.badge')?.textContent?.trim() === 'R')
    const cs = getComputedStyle(btn)
    return { bg: cs.backgroundColor, color: cs.color, outline: cs.outlineStyle, shadow: cs.boxShadow }
  })()`)
  check(
    '工具栏：激活态只靠底色明度 + 图标颜色（无矩形描边）',
    activeStyle.outline === 'none' && (activeStyle.shadow === 'none' || activeStyle.shadow === ''),
    `背景 ${activeStyle.bg}，图标 ${activeStyle.color}，outline=${activeStyle.outline}，shadow=${activeStyle.shadow}`,
  )

  // 同快捷键反向切换：R → R → R
  await evaluate('__paperboard.setTool("selection"); document.querySelector(".canvas-host")?.focus(); 1')
  await sleep(120)
  await key('r', 'KeyR', 82)
  const swap1 = await evaluate('__paperboard.tool')
  await key('r', 'KeyR', 82)
  const swap2 = await evaluate('__paperboard.tool')
  await key('r', 'KeyR', 82)
  const swap3 = await evaluate('__paperboard.tool')
  check('快捷键反向切换：R→R→R 在矩形与选择间来回跳', swap1 === 'rectangle' && swap2 === 'selection' && swap3 === 'rectangle', `${swap1} → ${swap2} → ${swap3}`)

  // 退出目标取切换前的实际工具（不是写死 selection）
  await evaluate('__paperboard.setTool("diamond"); document.querySelector(".canvas-host")?.focus(); 1')
  await sleep(120)
  await key('l', 'KeyL', 76)
  const swap4 = await evaluate('__paperboard.tool')
  await key('l', 'KeyL', 76)
  const swap5 = await evaluate('__paperboard.tool')
  check(
    '快捷键反向切换：退出到切换前的实际工具（diamond → line → diamond）',
    swap4 === 'line' && swap5 === 'diamond',
    `${swap4} → ${swap5}`,
  )

  /* ============================ 8. 偏好持久化 ============================ */
  await evaluate(`__paperboard.setPrefs({ pattern: 'ruled', gridDensity: 16, penStrength: 42, stickyTool: true, undoLimit: 50, autosaveInterval: 120, exportScale: 3, exportTransparent: true, reduceMotion: true, showStats: false, theme: 'dark', defaultStyle: { strokeColor: '#1971c2', strokeWidth: 4 } }); 1`)
  await sleep(400)
  await reload()
  const persisted = await evaluate(
    `(() => {
      const p = __paperboard.prefs
      return {
        pattern: p.pattern, density: p.gridDensity, pen: p.penStrength, sticky: p.stickyTool,
        undo: p.undoLimit, autosave: p.autosaveInterval, scale: p.exportScale,
        transparent: p.exportTransparent, reduce: p.reduceMotion, stats: p.showStats,
        themePref: p.theme, resolved: __paperboard.theme,
        stroke: p.defaultStyle.strokeColor, width: p.defaultStyle.strokeWidth,
        historyLimit: __paperboard.history.limit,
        domDark: document.documentElement.classList.contains("dark"),
        domReduce: document.documentElement.classList.contains("reduce-motion"),
        zoombar: !!document.querySelector(".zoombar"),
      }
    })()`,
  )
  check(
    '偏好设置：全部字段持久化 + 即时生效',
    persisted.pattern === 'ruled' &&
      persisted.density === 16 &&
      persisted.pen === 42 &&
      persisted.sticky === true &&
      persisted.undo === 50 &&
      persisted.autosave === 120 &&
      persisted.scale === 3 &&
      persisted.transparent === true &&
      persisted.reduce === true &&
      persisted.stats === false &&
      persisted.themePref === 'dark' &&
      persisted.resolved === 'dark' &&
      persisted.stroke === '#1971c2' &&
      persisted.width === 4 &&
      persisted.historyLimit === 50 &&
      persisted.domDark === true &&
      persisted.domReduce === true &&
      persisted.zoombar === false,
    `图案=${persisted.pattern}/${persisted.density}，笔锋=${persisted.pen}，粘滞=${persisted.sticky}，撤销=${persisted.undo}(history=${persisted.historyLimit})，快照=${persisted.autosave}s，导出=${persisted.scale}x/透明=${persisted.transparent}，减少动效=${persisted.reduce}(${persisted.domReduce})，显示统计=${persisted.stats}(zoombar=${persisted.zoombar})，主题=${persisted.themePref}→${persisted.resolved}(${persisted.domDark})，默认样式=${persisted.stroke}/${persisted.width}px`,
  )
  await screenshot('06-prefs-persisted-dark-ruled')

  // 跟随系统
  await evaluate(`__paperboard.setThemePreference('system'); 1`)
  await sleep(300)
  const systemTheme = await evaluate('({ pref: __paperboard.prefs.theme, resolved: __paperboard.theme })')
  check(
    '主题：跟随系统',
    systemTheme.pref === 'system' && ['light', 'dark'].includes(systemTheme.resolved),
    `pref=${systemTheme.pref} → resolved=${systemTheme.resolved}`,
  )

  /* -------------------------------- 汇总 -------------------------------- */
  const failed = results.filter((r) => !r.ok)
  console.log(`\n共 ${results.length} 项，通过 ${results.length - failed.length} 项，失败 ${failed.length} 项`)
  if (failed.length) {
    console.log('失败项：')
    for (const f of failed) console.log(` - ${f.name}: ${f.detail}`)
  }
  console.log(`证据目录：${EVIDENCE_DIR}`)
  console.log(readdirSync(EVIDENCE_DIR).join(', '))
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
