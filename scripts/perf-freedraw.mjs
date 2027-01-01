/**
 * 自由笔书写性能实测（CDP 驱动，桌面构建产物 / dev server 通用）。
 *
 * 用法：
 *   1) 用带调试端口的构建产物启动窗口（不影响正式包，见 src-tauri/tauri.perf.json）：
 *        pnpm tauri build --no-bundle --config src-tauri/tauri.perf.json
 *        .\target\release\paperboard.exe
 *      或  pnpm dev  后  chrome --remote-debugging-port=9222 http://localhost:5173/
 *   2) node scripts/perf-freedraw.mjs --label before
 *
 * 统计口径（改前改后完全一致）：
 *   - 书写期间单帧耗时：包装 rAF，只统计引擎 frame 回调自身耗时
 *   - 1s / 5s / 20s 三档笔画：整段 + 首/末秒，验证成本是否随笔画总长上涨
 *   - 落笔到出像延迟：单独一档 0.4s 短的落笔，逐帧检测起笔邻域第一次出现墨迹
 *   - 采样点密度：输入按 240Hz 原始点 + 60Hz 合并 pointermove 投喂，统计真正落进笔画的点数/秒与点间距
 *   - 中间帧 vs 抬笔最终帧：抬笔前后各抓一次合成快照，比较差异像素比例 / 最大差值 / 墨迹 IoU，并留 PNG
 *   - 书写期间新建离屏 canvas 数量（整条重算 + 缓存失效重建的直接证据）
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PORT = process.env.CDP_PORT ?? '9222'
const args = process.argv.slice(2)
function arg(name, fallback) {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const LABEL = arg('label', 'run')
const OUT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'perf-out')

let ws
let msgId = 0
const pending = new Map()

function send(method, params = {}) {
  const id = ++msgId
  ws.send(JSON.stringify({ id, method, params }))
  return new Promise((res, rej) => pending.set(id, { res, rej }))
}

async function evaluate(expression, timeout = 240000) {
  const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, timeout })
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text)
  }
  return res.result.value
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
  const target = list.find((t) => t.type === 'page')
  if (!target) throw new Error('没找到页面 target，确认窗口带 --remote-debugging-port 启动')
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
  await send('Page.enable')
  // 窗口被遮挡时 Chromium 会把 rAF 降频，测出来的帧耗时会失真，先置前
  try {
    await send('Page.bringToFront')
  } catch {
    /* 桌面 webview 里可能不支持 */
  }

  for (let i = 0; i < 100; i++) {
    const ok = await evaluate('!!window.__paperboard && document.querySelectorAll("canvas").length > 0')
    if (ok) break
    await sleep(200)
  }
  const probe = await evaluate(`(${pageProbe.toString()})()`)
  console.log('环境：', JSON.stringify(probe))

  const report = await evaluate(`(${pageHarness.toString()})(${JSON.stringify({ durations: [1, 5, 20] })})`)
  report.trustedInput = await trustedStrokeCheck()
  report.label = LABEL
  report.env = probe
  report.at = new Date().toISOString()

  mkdirSync(OUT_DIR, { recursive: true })
  for (const s of report.scenarios) {
    for (const [key, field] of [
      ['mid', 'midPng'],
      ['final', 'finalPng'],
      ['zoom', 'zoomPng'],
    ]) {
      if (!s[field]) continue
      const file = resolve(OUT_DIR, `${LABEL}-${s.seconds}s-${key}.png`)
      writeFileSync(file, Buffer.from(s[field].split(',')[1], 'base64'))
      s[`${key}Png`] = file.replace(/\\/g, '/')
    }
  }
  const file = resolve(OUT_DIR, `${LABEL}.json`)
  writeFileSync(file, JSON.stringify(report, null, 2))
  printTable(report)
  console.log(`\n原生报告：${file}`)
  ws.close()
}

/** 页面侧环境探针 */
function pageProbe() {
  const canvases = document.querySelectorAll('canvas')
  return {
    canvasLayers: canvases.length,
    canvasSizes: Array.from(canvases).map((c) => `${c.width}x${c.height}`),
    dpr: window.devicePixelRatio,
    rawUpdateSupported: 'onpointerrawupdate' in window.HTMLElement.prototype,
    coalescedSupported: typeof PointerEvent.prototype.getCoalescedEvents === 'function',
    cores: navigator.hardwareConcurrency,
  }
}

/** 可信输入冒烟：CDP Input.dispatchMouseEvent 走真实事件链路（不经过页面内合成事件） */
async function trustedStrokeCheck() {
  await evaluate(`(() => {
    const b = window.__paperboard
    b.clearCanvas(); b.setTool('freedraw'); b.setViewport({ scrollX: 0, scrollY: 0, zoom: 1 })
    window.__hit = { down: 0, move: 0, raw: 0, up: 0, doc: 0 }
    const host = document.querySelector('.canvas-host')
    for (const t of ['pointerdown', 'pointermove', 'pointerrawupdate', 'pointerup']) {
      host.addEventListener(t, () => { window.__hit[t === 'pointerdown' ? 'down' : t === 'pointermove' ? 'move' : t === 'pointerrawupdate' ? 'raw' : 'up']++ }, true)
    }
    document.addEventListener('pointermove', () => { window.__hit.doc++ }, true)
    document.addEventListener('mousemove', () => { window.__hit.doc += 0.5 }, true)
  })()`)
  await sleep(200)
  try {
    await send('Page.bringToFront')
  } catch {
    /* 部分环境不支持 */
  }
  await evaluate('window.focus(); document.querySelector(".canvas-host").focus()')
  await sleep(120)
  const info = await evaluate('(() => { const r = document.querySelector(".canvas-host").getBoundingClientRect(); return { left: r.left, top: r.top } })()')
  const x0 = info.left + 560
  const y0 = info.top + 330
  const hit = await evaluate(`(() => {
    const el = document.elementFromPoint(${x0}, ${y0})
    const host = document.querySelector('.canvas-host').getBoundingClientRect()
    return { at: el ? (el.className || el.tagName) : null, host: [host.left, host.top, host.width, host.height], hasFocus: document.hasFocus(), vis: document.visibilityState }
  })()`)
  console.log('可信输入落点诊断：', JSON.stringify(hit))
  const mouse = (type, x, y, buttons) =>
    send('Input.dispatchMouseEvent', {
      type,
      x,
      y,
      button: buttons ? 'left' : 'none',
      buttons,
      clickCount: type === 'mouseMoved' ? 0 : 1,
      pointerType: 'mouse',
    })
  await mouse('mouseMoved', x0, y0, 0)
  await mouse('mousePressed', x0, y0, 1)
  await sleep(20)
  for (let i = 1; i <= 45; i++) {
    await mouse('mouseMoved', x0 + i * 6, y0 + Math.sin(i / 5) * 40, 1)
    await sleep(10)
  }
  await mouse('mouseReleased', x0 + 270, y0 + Math.sin(9) * 40, 1)
  await sleep(500)
  return evaluate(`(() => {
    const b = window.__paperboard
    const el = b.scene.elements.find((e) => e.type === 'freedraw')
    return {
      trustedEvents: window.__hit,
      strokeCreated: !!el,
      points: el ? el.points.length : 0,
      width: el ? Math.round(el.width) : 0,
      undoable: b.history.canUndo,
    }
  })()`)
}

/**
 * 页面侧主流程：纯 JS、无外部依赖，整段结果 returnByValue 回传。
 * 改前改后跑的是同一个函数，统计口径完全一致。
 */
function pageHarness(opts) {
  const board = window.__paperboard
  const host = document.querySelector('.canvas-host')
  const origRaf = window.requestAnimationFrame.bind(window)
  const perf = () => performance.now()
  const SPEED = 420
  const RAW_HZ = 240
  const MOVE_HZ = 60

  /* --------------------- 帧耗时探针：只统计引擎 rAF 回调 --------------------- */
  if (!window.__rafWrapped) {
    window.__rafWrapped = true
    const rawRaf = window.requestAnimationFrame.bind(window)
    window.requestAnimationFrame = (cb) =>
      rawRaf((t) => {
        const t0 = perf()
        try {
          cb(t)
        } finally {
          if (window.__rec) window.__rec.push({ t: t0, d: perf() - t0 })
        }
      })
  }

  /* ------------------------ 书写期间新建离屏 canvas 计数 ------------------------ */
  if (!window.__canvasPatched) {
    window.__canvasPatched = true
    window.__countCanvas = false
    window.__canvasAllocs = 0
    const rawCreate = document.createElement.bind(document)
    document.createElement = function (name, o) {
      if (window.__countCanvas && String(name).toLowerCase() === 'canvas') window.__canvasAllocs++
      return rawCreate(name, o)
    }
  }

  /* --------------------------------- 取像 --------------------------------- */
  const rect0 = host.getBoundingClientRect()
  const W0 = rect0.width
  const H0 = rect0.height
  const first = host.querySelector('canvas')
  const fullW = first.width
  const fullH = first.height
  const dpr = fullW / W0
  const scratch = document.createElement('canvas')
  scratch.width = fullW
  scratch.height = fullH
  const sctx = scratch.getContext('2d', { willReadFrequently: true })

  function composite() {
    sctx.setTransform(1, 0, 0, 1, 0, 0)
    sctx.clearRect(0, 0, fullW, fullH)
    for (const c of Array.from(host.querySelectorAll('canvas'))) {
      const op = Number(getComputedStyle(c).opacity)
      sctx.globalAlpha = Number.isFinite(op) ? op : 1
      sctx.drawImage(c, 0, 0)
    }
    sctx.globalAlpha = 1
  }

  function grab(x, y, w, h) {
    composite()
    return region(x, y, w, h)
  }

  /** 只合成目标区域（落笔延迟逐帧检测用，避免全画面合成拖慢测量本身） */
  function region(x, y, w, h) {
    const px = Math.max(0, Math.round(x * dpr))
    const py = Math.max(0, Math.round(y * dpr))
    const pw = Math.min(fullW - px, Math.max(1, Math.round(w * dpr)))
    const ph = Math.min(fullH - py, Math.max(1, Math.round(h * dpr)))
    sctx.setTransform(1, 0, 0, 1, 0, 0)
    sctx.clearRect(px, py, pw, ph)
    for (const c of Array.from(host.querySelectorAll('canvas'))) {
      const op = Number(getComputedStyle(c).opacity)
      sctx.globalAlpha = Number.isFinite(op) ? op : 1
      sctx.drawImage(c, px, py, pw, ph, px, py, pw, ph)
    }
    sctx.globalAlpha = 1
    return { image: sctx.getImageData(px, py, pw, ph) }
  }

  function diff(a, b, threshold) {
    const A = a.image.data
    const B = b.image.data
    const n = Math.min(A.length, B.length)
    let changed = 0
    let sum = 0
    let max = 0
    for (let i = 0; i < n; i += 4) {
      const d = Math.max(Math.abs(A[i] - B[i]), Math.abs(A[i + 1] - B[i + 1]), Math.abs(A[i + 2] - B[i + 2]))
      if (d > max) max = d
      if (d > threshold) changed++
      sum += d
    }
    const total = Math.floor(n / 4)
    return { changed, total, meanAbs: sum / total, max }
  }

  /* ------------------------------- 输入投喂 ------------------------------- */
  function fire(type, sx, sy, stamp, pressure) {
    const ev = new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: rect0.left + sx,
      clientY: rect0.top + sy,
      pointerId: 21,
      pointerType: 'pen',
      isPrimary: true,
      button: type === 'pointerdown' ? 0 : -1,
      buttons: type === 'pointerup' ? 0 : 1,
      pressure: pressure == null ? 0.5 : pressure,
      width: 1,
      height: 1,
    })
    if (stamp != null) Object.defineProperty(ev, 'timeStamp', { value: stamp })
    host.dispatchEvent(ev)
  }

  /* 蛇形长路径：20s 的笔画也留在视口内（按最长一档预生成） */
  const STEP = 2
  const maxLen = Math.max(...opts.durations) * SPEED + 2000
  const pathPts = (() => {
    const pts = []
    const x0 = 120
    const x1 = W0 - 120
    const top = 130
    const rowH = 64
    const rows = Math.max(2, Math.floor((H0 - top - 140) / rowH))
    let dir = 1
    let row = 0
    let len = 0
    while (len < maxLen && row < 400) {
      const y = top + (row % rows) * rowH
      const from = dir > 0 ? x0 : x1
      const to = dir > 0 ? x1 : x0
      const steps = Math.max(1, Math.round(Math.abs(to - from) / STEP))
      for (let i = 0; i <= steps; i++) {
        const x = from + ((to - from) * i) / steps
        const y2 = y + Math.sin(x / 90) * 10
        const prev = pts[pts.length - 1]
        if (prev) len += Math.hypot(x - prev[0], y2 - prev[1])
        pts.push([x, y2])
      }
      row++
      const yNext = top + (row % rows) * rowH
      const hopSteps = Math.max(1, Math.round(Math.abs(yNext - y) / STEP))
      for (let i = 1; i <= hopSteps; i++) {
        const y2 = y + ((yNext - y) * i) / hopSteps
        const prev = pts[pts.length - 1]
        len += Math.abs(y2 - prev[1])
        pts.push([to, y2])
      }
      dir = -dir
    }
    return pts
  })()

  function posAt(distance) {
    const i = Math.min(pathPts.length - 2, Math.max(0, Math.floor(distance / STEP)))
    const a = pathPts[i]
    const b = pathPts[i + 1]
    const seg = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
    const k = Math.min(1, Math.max(0, (distance - i * STEP) / seg))
    return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k]
  }

  const pressureAt = (dist) => 0.34 + 0.3 * Math.abs(Math.sin(dist / 260))
  const frameStats = (xs) => {
    if (!xs.length) return { count: 0, mean: 0, p50: 0, p95: 0, max: 0 }
    const s = xs.slice().sort((a, b) => a - b)
    const sum = xs.reduce((a, b) => a + b, 0)
    return {
      count: xs.length,
      mean: +(sum / xs.length).toFixed(3),
      p50: +s[Math.floor(s.length * 0.5)].toFixed(3),
      p95: +s[Math.min(s.length - 1, Math.floor(s.length * 0.95))].toFixed(3),
      max: +s[s.length - 1].toFixed(3),
    }
  }

  /* 投喂器：按墙钟节流，rawHz 原始点 + moveHz 合并 pointermove */
  function makeFeeder(t0) {
    const rawPeriod = 1000 / RAW_HZ
    const movePeriod = 1000 / MOVE_HZ
    let nextRaw = t0 + rawPeriod
    let nextMove = t0 + movePeriod
    let dispatched = 0
    let lastStamp = t0
    return {
      get dispatched() {
        return dispatched
      },
      pump(maxDist) {
        const now = perf()
        while (nextRaw <= now) {
          const dist = Math.min(maxDist, ((nextRaw - t0) / 1000) * SPEED)
          const p = posAt(dist)
          fire('pointerrawupdate', p[0], p[1], nextRaw, pressureAt(dist))
          lastStamp = nextRaw
          nextRaw += rawPeriod
          dispatched++
        }
        while (nextMove <= now) {
          const dist = Math.min(maxDist, ((nextMove - t0) / 1000) * SPEED)
          const p = posAt(dist)
          fire('pointermove', p[0], p[1], nextMove, pressureAt(dist))
          nextMove += movePeriod
        }
      },
      stamp: () => lastStamp,
    }
  }

  const resetBoard = async () => {
    board.clearCanvas()
    board.setTool('freedraw')
    board.setViewport({ scrollX: 0, scrollY: 0, zoom: 1 })
    await new Promise((r) => origRaf(() => r()))
    await new Promise((r) => origRaf(() => r()))
  }

  /* --------------------- 落笔到出像：短笔画逐帧检测起笔邻域 --------------------- */
  async function measurePressLatency() {
    await resetBoard()
    const R = 56
    const start = posAt(0)
    const before = region(start[0] - R, start[1] - R, R * 2, R * 2)
    // 空闲帧间隔（用于把「落笔到出像」拆成：等帧 + 引擎绘制 + 探针开销）
    const idle = []
    let prevT = perf()
    for (let i = 0; i < 8; i++) {
      await new Promise((r) => origRaf(() => r()))
      idle.push(perf() - prevT)
      prevT = perf()
    }
    window.__rec = []
    const tPress = perf()
    fire('pointerdown', start[0], start[1], tPress, pressureAt(0))
    const feeder = makeFeeder(tPress)
    let latency = null
    let frames = 0
    const frameLog = []
    for (let f = 0; f < 25; f++) {
      feeder.pump(200)
      const t0 = perf()
      await new Promise((r) => origRaf(() => r()))
      frames++
      frameLog.push(+(t0 - tPress).toFixed(1))
      // 第一帧真正画出墨迹 = 笔画有 ≥2 个点、且引擎已在本帧绘制完
      const el = board.scene.elements.find((e) => e.type === 'freedraw')
      if (el && el.points.length >= 2) {
        latency = perf() - tPress
        break
      }
    }
    const paintMs = (window.__rec || []).map((r) => r.d)
    idle.sort((a, b) => a - b)
    const end = posAt(((perf() - tPress) / 1000) * SPEED)
    fire('pointerup', end[0], end[1], perf(), pressureAt(200))
    await new Promise((r) => origRaf(() => r()))
    return {
      ms: latency == null ? null : +latency.toFixed(1),
      frames,
      idleFrameMs: +(idle[Math.floor(idle.length / 2)] || 0).toFixed(1),
      pollFramesAtMs: frameLog,
      paintMs: paintMs.map((d) => +d.toFixed(2)),
    }
  }

  /* ------------------------------ 单档笔画实测 ------------------------------ */
  async function runScenario(seconds) {
    await resetBoard()
    const box = { x: 30, y: 30, w: W0 - 60, h: H0 - 60 }
    const bg = grab(box.x, box.y, box.w, box.h)
    const totalDist = seconds * SPEED
    const start = posAt(0)

    const tPress = perf()
    fire('pointerdown', start[0], start[1], tPress, pressureAt(0))
    const feeder = makeFeeder(tPress)

    window.__rec = []
    window.__canvasAllocs = 0
    window.__countCanvas = true
    const tStart = perf()
    const tEnd = tStart + seconds * 1000
    let frames = 0
    while (perf() < tEnd) {
      await new Promise((r) => origRaf(() => r()))
      feeder.pump(totalDist)
      frames++
    }
    // 把最后一小段补完，避免尾段缺点
    for (let i = 0; i < 2; i++) {
      feeder.pump(totalDist)
      await new Promise((r) => origRaf(() => r()))
    }
    const elapsed = perf() - tStart
    const recs = (window.__rec || []).slice()
    window.__countCanvas = false
    const allocs = window.__canvasAllocs

    const el = board.scene.elements.find((e) => e.type === 'freedraw')
    const points = el ? el.points.length : 0

    /* 抬笔前（中间帧）与抬笔后（最终帧）各抓一张 */
    await new Promise((r) => origRaf(() => r()))
    const mid = grab(box.x, box.y, box.w, box.h)
    const midCanvas = document.createElement('canvas')
    midCanvas.width = fullW
    midCanvas.height = fullH
    midCanvas.getContext('2d').drawImage(scratch, 0, 0)
    const last = posAt(totalDist)
    fire('pointerup', last[0], last[1], perf(), pressureAt(totalDist))
    await new Promise((r) => origRaf(() => r()))
    await new Promise((r) => origRaf(() => r()))
    await new Promise((r) => origRaf(() => r()))
    const fin = grab(box.x, box.y, box.w, box.h)

    const cmp = diff(mid, fin, 8)
    // 收笔渐细只作用在笔尖最后几个点，单独统计，避免把刻意的收笔误判成接缝
    const endX = (last[0] - box.x) * dpr
    const endY = (last[1] - box.y) * dpr
    const tipR = 26 * dpr
    let tipChanged = 0
    let tipTotal = 0
    let bodyChanged = 0
    let bodyTotal = 0
    {
      const A = mid.image.data
      const B = fin.image.data
      const w0 = mid.image.width
      for (let i = 0; i < A.length; i += 4) {
        const d = Math.max(Math.abs(A[i] - B[i]), Math.abs(A[i + 1] - B[i + 1]), Math.abs(A[i + 2] - B[i + 2]))
        const px = i / 4
        const x = px % w0
        const y = (px / w0) | 0
        const inTip = Math.hypot(x - endX, y - endY) <= tipR
        if (inTip) {
          tipTotal++
          if (d > 8) tipChanged++
        } else {
          bodyTotal++
          if (d > 8) bodyChanged++
        }
      }
    }
    let inkMid = 0
    let inkFin = 0
    let inter = 0
    let uni = 0
    let bbox = { x0: fullW, y0: fullH, x1: 0, y1: 0 }
    const wpx = mid.image.width
    const hpx = mid.image.height
    const maskA = new Uint8Array(wpx * hpx)
    const maskB = new Uint8Array(wpx * hpx)
    {
      const A = mid.image.data
      const B = fin.image.data
      const C = bg.image.data
      for (let i = 0; i < A.length; i += 4) {
        const aInk = Math.max(Math.abs(A[i] - C[i]), Math.abs(A[i + 1] - C[i + 1]), Math.abs(A[i + 2] - C[i + 2])) > 24
        const bInk = Math.max(Math.abs(B[i] - C[i]), Math.abs(B[i + 1] - C[i + 1]), Math.abs(B[i + 2] - C[i + 2])) > 24
        const p = i / 4
        if (aInk) {
          maskA[p] = 1
          inkMid++
        }
        if (bInk) {
          maskB[p] = 1
          inkFin++
        }
        if (aInk && bInk) inter++
        if (aInk || bInk) uni++
        if (aInk || bInk) {
          const x = p % wpx
          const y = (p / wpx) | 0
          if (x < bbox.x0) bbox.x0 = x
          if (y < bbox.y0) bbox.y0 = y
          if (x > bbox.x1) bbox.x1 = x
          if (y > bbox.y1) bbox.y1 = y
        }
      }
    }
    // 连通块数量：增量描绘若把笔迹切成一段段（接缝断开），这里会 > 1
    const components = (mask) => {
      const seen = new Uint8Array(mask.length)
      const stack = []
      let count = 0
      let largest = 0
      for (let i = 0; i < mask.length; i++) {
        if (!mask[i] || seen[i]) continue
        count++
        let size = 0
        stack.push(i)
        seen[i] = 1
        while (stack.length) {
          const p = stack.pop()
          size++
          const x = p % wpx
          const y = (p / wpx) | 0
          if (x > 0 && mask[p - 1] && !seen[p - 1]) {
            seen[p - 1] = 1
            stack.push(p - 1)
          }
          if (x < wpx - 1 && mask[p + 1] && !seen[p + 1]) {
            seen[p + 1] = 1
            stack.push(p + 1)
          }
          if (y > 0 && mask[p - wpx] && !seen[p - wpx]) {
            seen[p - wpx] = 1
            stack.push(p - wpx)
          }
          if (y < hpx - 1 && mask[p + wpx] && !seen[p + wpx]) {
            seen[p + wpx] = 1
            stack.push(p + wpx)
          }
        }
        if (size > largest) largest = size
      }
      return { count, largest }
    }
    const compMid = components(maskA)
    const compFin = components(maskB)

    const perSecond = []
    for (let s = 0; s < Math.ceil(elapsed / 1000); s++) {
      const xs = recs.filter((r) => r.t - tStart >= s * 1000 && r.t - tStart < (s + 1) * 1000).map((r) => r.d)
      perSecond.push({ second: s + 1, ...frameStats(xs) })
    }

    const pad = 12
    const cropX = Math.max(0, bbox.x0 - pad)
    const cropY = Math.max(0, bbox.y0 - pad)
    const cropW = Math.min(fullW - cropX, bbox.x1 - bbox.x0 + pad * 2)
    const cropH = Math.min(fullH - cropY, bbox.y1 - bbox.y0 + pad * 2)
    const shot = (src) => {
      const c = document.createElement('canvas')
      c.width = Math.max(1, cropW)
      c.height = Math.max(1, cropH)
      c.getContext('2d').drawImage(src, cropX, cropY, cropW, cropH, 0, 0, cropW, cropH)
      return c.toDataURL('image/png')
    }
    const midPng = shot(midCanvas)
    const finalPng = shot(scratch)
    // 3x 放大书写中段（书写中的那一帧），便于人眼看接缝
    const zx = Math.max(0, Math.round(cropX + cropW * 0.45))
    const zy = Math.max(0, Math.round(cropY + cropH * 0.45))
    const zw = Math.max(1, Math.min(260, fullW - zx))
    const zh = Math.max(1, Math.min(180, fullH - zy))
    const zoomCanvas = document.createElement('canvas')
    zoomCanvas.width = zw * 3
    zoomCanvas.height = zh * 3
    const zctx = zoomCanvas.getContext('2d')
    zctx.imageSmoothingEnabled = false
    zctx.drawImage(midCanvas, zx, zy, zw, zh, 0, 0, zw * 3, zh * 3)
    const zoomPng = zoomCanvas.toDataURL('image/png')

    return {
      seconds,
      elapsedMs: +elapsed.toFixed(0),
      frames,
      dispatchedRawSamples: feeder.dispatched,
      points,
      pointsPerSecond: +((points / elapsed) * 1000).toFixed(1),
      meanSpacingPx: points > 1 ? +(totalDist / (points - 1)).toFixed(2) : 0,
      canvasAllocsDuringStroke: allocs,
      frameMs: frameStats(recs.map((r) => r.d)),
      firstSecondMeanMs: perSecond[0] ? perSecond[0].mean : 0,
      lastSecondMeanMs: perSecond.length ? perSecond[perSecond.length - 1].mean : 0,
      perSecond,
      midVsFinal: {
        diffFrac: +((cmp.changed / cmp.total) * 100).toFixed(3),
        bodyDiffFrac: bodyTotal ? +((bodyChanged / bodyTotal) * 100).toFixed(4) : 0,
        tipDiffFrac: tipTotal ? +((tipChanged / tipTotal) * 100).toFixed(3) : 0,
        meanAbs: +cmp.meanAbs.toFixed(3),
        maxAbs: cmp.max,
        inkPxMid: inkMid,
        inkPxFinal: inkFin,
        iou: uni ? +(inter / uni).toFixed(4) : 1,
        recall: inkMid ? +(inter / inkMid).toFixed(4) : 1,
        inkComponentsMid: compMid.count,
        inkComponentsFinal: compFin.count,
        largestComponentShare: inkMid ? +(compMid.largest / inkMid).toFixed(4) : 1,
        boxPx: cmp.total,
      },
      midPng,
      finalPng,
      zoomPng,
    }
  }

  return (async () => {
    const latency = await measurePressLatency()
    const out = []
    for (const s of opts.durations) {
      const r = await runScenario(s)
      r.pressToInkMs = latency.ms
      r.pressToInkFrames = latency.frames
      r.pressToInkDetail = latency
      out.push(r)
    }
    board.clearCanvas()
    board.setTool('selection')
    return {
      scenarios: out,
      pathLengthPx: Math.round(pathPts.length * STEP),
      speedPxPerSec: SPEED,
      rawHz: RAW_HZ,
      moveHz: MOVE_HZ,
    }
  })()
}

function printTable(report) {
  console.log(`\n=== 自由笔书写性能实测（${report.label}）===`)
  console.log(['时长', '点数', '点/秒', '点间距', '帧均值', '帧p95', '帧最大', '首秒', '末秒', '出像延迟', '新建画布', '中间帧vs最终帧', 'IoU'].join('\t'))
  for (const s of report.scenarios) {
    console.log(
      [
        `${s.seconds}s`,
        s.points,
        s.pointsPerSecond,
        `${s.meanSpacingPx}px`,
        `${s.frameMs.mean}ms`,
        `${s.frameMs.p95}ms`,
        `${s.frameMs.max}ms`,
        `${s.firstSecondMeanMs}ms`,
        `${s.lastSecondMeanMs}ms`,
        s.pressToInkMs == null ? 'n/a' : `${s.pressToInkMs}ms/${s.pressToInkFrames}f`,
        s.canvasAllocsDuringStroke,
        `${s.midVsFinal.diffFrac}% (body ${s.midVsFinal.bodyDiffFrac}% / tip ${s.midVsFinal.tipDiffFrac}%, max ${s.midVsFinal.maxAbs})`,
        s.midVsFinal.iou,
      ].join('\t'),
    )
  }
  for (const s of report.scenarios) {
    console.log(`  ${s.seconds}s 逐秒帧均值：`, s.perSecond.map((b) => b.mean).join(' / '))
    console.log(
      `  ${s.seconds}s 书写中间帧 vs 抬笔最终帧：IoU ${s.midVsFinal.iou} · 召回 ${s.midVsFinal.recall} · 连通块 ${s.midVsFinal.inkComponentsMid}/${s.midVsFinal.inkComponentsFinal} · 最大块占比 ${s.midVsFinal.largestComponentShare}`,
    )
  }
  if (report.trustedInput) console.log('可信输入冒烟：', JSON.stringify(report.trustedInput))
  const lat = report.scenarios[0] && report.scenarios[0].pressToInkDetail
  if (lat) console.log('落笔到出像细节：', JSON.stringify(lat))
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
