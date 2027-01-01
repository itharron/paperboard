/**
 * 毛笔 / 荧光笔 / 工具栏收敛的实测脚本（CDP 驱动，dev server 与构建产物通用）。
 *
 * 用法：
 *   1) pnpm dev   （或带 --remote-debugging-port 启动构建产物）
 *   2) chrome.exe --remote-debugging-port=9222 --user-data-dir=<临时目录> http://localhost:5173/
 *   3) node scripts/verify-brushes.mjs
 *
 * 覆盖：
 *   A. 增量墨迹 underrun 回归：超高速度（单帧新增 60–120 点）逐帧墨迹单调增长 / 连通块 / 书写帧 vs 抬笔帧 IoU
 *   B. 毛笔：笔宽包络范围（慢 / 快 / 转折）、飞白覆盖率、毫毛数、书写帧耗时
 *   C. 荧光笔：自重叠处 alpha 是否与原值一致、端帽形状
 *   D. 工具栏：常驻 9 位、角标键位、0 键浮层、纵向溢出
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PORT = process.env.CDP_PORT ?? '9222'
const OUT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'perf-out', 'brush')

let ws
let msgId = 0
const pending = new Map()
const results = []
function check(name, ok, detail) {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  —  ${detail}` : ''}`)
}
function send(method, params = {}) {
  const id = ++msgId
  ws.send(JSON.stringify({ id, method, params }))
  return new Promise((res, rej) => pending.set(id, { res, rej }))
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function evaluate(expression, timeout = 300000) {
  const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, timeout })
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text)
  return res.result.value
}

async function connect() {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
  const page = list.find((t) => t.type === 'page')
  if (!page) throw new Error('没有找到页面 target')
  ws = new WebSocket(page.webSocketDebuggerUrl)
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
  await send('Page.navigate', { url: 'http://localhost:5173/' })
  for (let i = 0; i < 80; i++) {
    const ok = await evaluate('!!window.__paperboard && document.querySelectorAll("canvas").length >= 3').catch(() => false)
    if (ok) break
    await sleep(200)
  }
  await sleep(400)
}

/** 页面侧主流程 */
function pageHarness() {
  const board = window.__paperboard
  const host = document.querySelector('.canvas-host')
  const rect0 = host.getBoundingClientRect()
  const canvases = Array.from(host.querySelectorAll('canvas'))
  const fullW = canvases[0].width
  const fullH = canvases[0].height
  const dpr = fullW / rect0.width
  const scratch = document.createElement('canvas')
  scratch.width = fullW
  scratch.height = fullH
  const sctx = scratch.getContext('2d', { willReadFrequently: true })
  const raf = () => new Promise((r) => requestAnimationFrame(() => r()))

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
    const px = Math.max(0, Math.round(x * dpr))
    const py = Math.max(0, Math.round(y * dpr))
    const pw = Math.min(fullW - px, Math.max(1, Math.round(w * dpr)))
    const ph = Math.min(fullH - py, Math.max(1, Math.round(h * dpr)))
    return { image: sctx.getImageData(px, py, pw, ph), x: px, y: py }
  }

  /* 合成快照 → 墨迹掩码（与背景色差 > 阈值即算墨迹） */
  function inkMask(shot, bg, threshold = 24) {
    const d = shot.image.data
    const mask = new Uint8Array(d.length / 4)
    let count = 0
    for (let i = 0, p = 0; i < d.length; i += 4, p++) {
      const diff = Math.max(
        Math.abs(d[i] - bg[0]),
        Math.abs(d[i + 1] - bg[1]),
        Math.abs(d[i + 2] - bg[2]),
      )
      if (diff > threshold) {
        mask[p] = 1
        count++
      }
    }
    return { mask, count, w: shot.image.width, h: shot.image.height }
  }
  function components(mask, w, h) {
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
        const x = p % w
        const y = (p / w) | 0
        if (x > 0 && mask[p - 1] && !seen[p - 1]) (seen[p - 1] = 1), stack.push(p - 1)
        if (x < w - 1 && mask[p + 1] && !seen[p + 1]) (seen[p + 1] = 1), stack.push(p + 1)
        if (y > 0 && mask[p - w] && !seen[p - w]) (seen[p - w] = 1), stack.push(p - w)
        if (y < h - 1 && mask[p + w] && !seen[p + w]) (seen[p + w] = 1), stack.push(p + w)
      }
      if (size > largest) largest = size
    }
    return { count, largest }
  }
  function dilate(mask, w, h) {
    const out = new Uint8Array(mask.length)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x
        if (!mask[i]) continue
        out[i] = 1
        if (x > 0) out[i - 1] = 1
        if (x < w - 1) out[i + 1] = 1
        if (y > 0) out[i - w] = 1
        if (y < h - 1) out[i + w] = 1
      }
    }
    return out
  }
  function bbox(mask, w, h) {
    let x0 = w
    let y0 = h
    let x1 = -1
    let y1 = -1
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (!mask[y * w + x]) continue
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
    }
    return [x0, y0, x1, y1]
  }
  function iou(a, b, ignore) {
    let inter = 0
    let uni = 0
    for (let i = 0; i < a.mask.length; i++) {
      if (ignore && ignore(i)) continue
      const x = a.mask[i]
      const y = b.mask[i]
      if (x && y) inter++
      if (x || y) uni++
    }
    return uni ? inter / uni : 1
  }

  /* 输入投喂：pointerdown / pointerrawupdate / pointermove / pointerup */
  function fire(type, sx, sy, stamp, pressure = 0.5, pointerType = 'mouse') {
    const ev = new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: rect0.left + sx,
      clientY: rect0.top + sy,
      pointerId: 31,
      pointerType,
      isPrimary: true,
      button: type === 'pointerdown' ? 0 : -1,
      buttons: type === 'pointerup' ? 0 : 1,
      pressure,
    })
    if (stamp != null) Object.defineProperty(ev, 'timeStamp', { value: stamp })
    host.dispatchEvent(ev)
  }

  const reset = async (tool, prefs) => {
    board.clearCanvas()
    board.setPattern('none')
    board.setCanvasBackground('#ffffff')
    board.setViewport({ scrollX: 0, scrollY: 0, zoom: 1 })
    if (prefs) board.setPrefs(prefs)
    board.setTool(tool)
    await raf()
    await raf()
  }

  /* ------------------------- A. 高速书写的增量墨迹 ------------------------- */
  async function underrunTest(pointsPerFrame, label) {
    await reset('freedraw')
    const box = { x: 40, y: 60, w: rect0.width - 80, h: rect0.height - 140 }
    const bgShot = grab(box.x, box.y, box.w, box.h)
    const bg = [bgShot.image.data[0], bgShot.image.data[1], bgShot.image.data[2]]
    const x0 = box.x + 40
    const y0 = box.y + 40
    // 来回涂鸦：单帧塞进几十上百个采样点，但笔画始终留在视口里（否则 IoU 会被裁切干扰）
    const per = 2.4
    const band = Math.floor((box.w - 120) / per)
    const posOf = (i) => {
      const pass = Math.floor(i / band)
      const k = i % band
      const x = x0 + (pass % 2 === 0 ? k : band - k) * per
      const y = y0 + pass * 7
      return [x, y]
    }
    let idx = 0
    const t0 = performance.now()
    const [sx0, sy0] = posOf(0)
    fire('pointerdown', sx0, sy0, t0, 0.5)
    const frames = []
    const framesNeeded = pointsPerFrame < 10 ? 40 : 14
    for (let f = 0; f < framesNeeded; f++) {
      const stamp = performance.now()
      for (let k = 0; k < pointsPerFrame; k++) {
        idx++
        const [x, y] = posOf(idx)
        fire('pointerrawupdate', x, y, stamp + k * 0.1)
      }
      await raf()
      const shot = grab(box.x, box.y, box.w, box.h)
      const mask = inkMask(shot, bg)
      const comp = components(mask.mask, mask.w, mask.h)
      const el = board.scene.elements.find((e) => e.type === 'freedraw')
      frames.push({
        frame: f + 1,
        points: el ? el.points.length : 0,
        inkPx: mask.count,
        components: comp.count,
        largestShare: mask.count ? comp.largest / mask.count : 1,
      })
    }
    // 等两帧让引擎把这批点画稳，再取「抬笔前最后一帧」
    await raf()
    await raf()
    frames.push({
      frame: frames.length + 1,
      points: board.scene.elements.find((e) => e.type === 'freedraw')?.points.length ?? 0,
      inkPx: (() => {
        const s = grab(box.x, box.y, box.w, box.h)
        return inkMask(s, bg).count
      })(),
      components: 1,
      largestShare: 1,
    })
    const midShot = grab(box.x, box.y, box.w, box.h)
    const mid = inkMask(midShot, bg)
    const midPng = (() => {
      const c = document.createElement('canvas')
      c.width = midShot.image.width
      c.height = midShot.image.height
      c.getContext('2d').putImageData(midShot.image, 0, 0)
      return c.toDataURL('image/png')
    })()
    const last = board.scene.elements.find((e) => e.type === 'freedraw')
    const endX = last ? last.x + last.points[last.points.length - 1][0] : sx0
    const endY = last ? last.y + last.points[last.points.length - 1][1] : sy0
    fire('pointerup', endX, endY, performance.now(), 0.5)
    await raf()
    await raf()
    const finShot = grab(box.x, box.y, box.w, box.h)
    const fin = inkMask(finShot, bg)
    const perFrameAdded = frames.map((f, i) => (i ? f.points - frames[i - 1].points : f.points))
    const drops = frames.filter((f, i) => i > 0 && f.inkPx < frames[i - 1].inkPx)
    const multi = frames.filter((f) => f.components > 1)
    // 收笔渐细只作用在笔尖最后几点，按「除笔尖邻域外」比对身体一致性
    const tipX = (endX - box.x) * dpr
    const tipY = (endY - box.y) * dpr
    const mw = mid.w
    const ignoreTip = (i) => {
      const x = i % mw
      const y = (i / mw) | 0
      return Math.hypot(x - tipX, y - tipY) <= 26 * dpr
    }
    let bodyInter = 0
    let bodyUni = 0
    for (let i = 0; i < mid.mask.length; i++) {
      if (ignoreTip(i)) continue
      if (mid.mask[i] && fin.mask[i]) bodyInter++
      if (mid.mask[i] || fin.mask[i]) bodyUni++
    }
    const midDil = { mask: dilate(mid.mask, mid.w, mid.h) }
    // 单向 recall：最终笔迹有多少像素被「中间帧 ±1px」覆盖（真正的空洞检测）
    let covered = 0
    let finTotal = 0
    for (let i = 0; i < fin.mask.length; i++) {
      if (!fin.mask[i]) continue
      finTotal++
      if (midDil.mask[i]) covered++
    }
    const tolRecall = finTotal ? covered / finTotal : 1
    return {
      label,
      pointsPerFrame,
      frames: frames.length,
      maxPointsPerFrame: Math.max(...perFrameAdded),
      maxInkDropPx: drops.length ? Math.max(...frames.map((f, i) => (i ? frames[i - 1].inkPx - f.inkPx : 0))) : 0,
      monotonic: drops.length === 0,
      framesWithMultiComponents: multi.length,
      componentsMax: Math.max(...frames.map((f) => f.components)),
      totalPoints: last ? last.points.length : 0,
      iouMidFinal: +iou(mid, fin).toFixed(4),
      bodyIou: +(bodyUni ? bodyInter / bodyUni : 1).toFixed(4),
      tolRecall: +tolRecall.toFixed(4),
      pressureLen: last ? [last.pressures?.length ?? -1, last.points.length, last.strokeWidth] : null,
      bboxMid: bbox(mid.mask, mid.w, mid.h),
      bboxFinal: bbox(fin.mask, fin.w, fin.h),
      inkPxMid: mid.count,
      inkPxFinal: fin.count,
      frameSeries: frames,
      midPng,
    }
  }

  /* --------------------------- B. 毛笔包络与飞白 --------------------------- */
  async function brushTest() {
    await reset('brush', { brushWidth: 16, penStrength: 70 })
    const y0 = rect0.height * 0.45
    const box = { x: 60, y: y0 - 90, w: rect0.width - 120, h: 180 }
    const bgShot = grab(box.x, box.y, box.w, box.h)
    const bg = [bgShot.image.data[0], bgShot.image.data[1], bgShot.image.data[2]]
    const frames = []
    let idx = 0
    const t0 = performance.now()

    // 分段速度 + 连续曲率：慢起（铺毫）→ 加速（收锋）→ 快 → 减速 → 收笔
    const phases = [
      { n: 26, step: 2, dt: 9 },
      { n: 26, step: 3.5, dt: 4.5 },
      { n: 36, step: 8, dt: 1.2 },
      { n: 26, step: 5, dt: 3 },
      { n: 26, step: 2, dt: 9 },
    ]
    const plan = []
    for (const ph of phases) for (let i = 0; i < ph.n; i++) plan.push({ step: ph.step, dt: ph.dt })

    let x = box.x + 30
    let y = y0
    let total = 0
    let stamp = t0
    fire('pointerdown', x, y, stamp, 0.5)
    for (const seg of plan) {
      idx++
      total++
      stamp += seg.dt
      x += seg.step
      // 正弦曲率：转折处会触发「按曲率局部加宽」的顿笔
      y = y0 + Math.sin(total / 17) * 42
      fire('pointerrawupdate', x, y, stamp, 0.5)
      // 每 ~3 个原始点刷新一帧，模拟 60/240 的采样比
      if (idx % 3 === 0) {
        const f0 = performance.now()
        await raf()
        frames.push(performance.now() - f0)
      }
    }
    for (let i = 0; i < 3; i++) {
      stamp += 8
      x += 2
      fire('pointerrawupdate', x, y, stamp, 0.5)
      await raf()
    }
    const el = board.scene.elements.find((e) => e.type === 'freedraw')
    const elInfo = el
      ? {
          points: el.points.length,
          hairs: el.brushHairs,
          widths: el.pressures.slice(),
          strokeWidth: el.strokeWidth,
          speedGroups: null,
        }
      : null
    const midShot = grab(box.x, box.y, box.w, box.h)
    const mid = inkMask(midShot, bg)
    // 放大 2 倍截取一段，便于肉眼查看毫毛纹理
    const cropW = Math.min(360, box.w)
    const cropH = Math.min(200, box.h)
    const zoom2 = document.createElement('canvas')
    zoom2.width = cropW * 2
    zoom2.height = cropH * 2
    const zctx = zoom2.getContext('2d')
    zctx.imageSmoothingEnabled = false
    zctx.drawImage(scratch, box.x * dpr, box.y * dpr, cropW * dpr, cropH * dpr, 0, 0, cropW * 2, cropH * 2)
    const midPng = zoom2.toDataURL('image/png')

    fire('pointerup', x, y, performance.now(), 0.5)
    await raf()
    await raf()
    const finShot = grab(box.x, box.y, box.w, box.h)
    const fin = inkMask(finShot, bg)
    const finPng = (() => {
      const c = document.createElement('canvas')
      c.width = finShot.image.width
      c.height = finShot.image.height
      c.getContext('2d').putImageData(finShot.image, 0, 0)
      return c.toDataURL('image/png')
    })()

    // 包络面积：用同一套闭合轮廓规则（左岸 + 右岸）在同样变换下填充
    let envelope = { count: 0, mask: new Uint8Array(0) }
    if (el) {
      const c = document.createElement('canvas')
      c.width = Math.round(box.w * dpr)
      c.height = Math.round(box.h * dpr)
      const ctx = c.getContext('2d', { willReadFrequently: true })
      ctx.setTransform(dpr, 0, 0, dpr, -box.x * dpr, -box.y * dpr)
      ctx.fillStyle = '#000'
      const pts = el.points
      const widths = el.pressures.map((p) => p * el.strokeWidth)
      const left = []
      const right = []
      for (let i = 0; i < pts.length; i++) {
        const prev = pts[Math.max(0, i - 1)]
        const next = pts[Math.min(pts.length - 1, i + 1)]
        let dx = next[0] - prev[0]
        let dy = next[1] - prev[1]
        const len = Math.hypot(dx, dy) || 1
        dx /= len
        dy /= len
        const half = widths[i] / 2
        left.push([el.x + pts[i][0] - dy * half, el.y + pts[i][1] + dx * half])
        right.push([el.x + pts[i][0] + dy * half, el.y + pts[i][1] - dx * half])
      }
      right.reverse()
      const poly = [...left, ...right]
      ctx.beginPath()
      ctx.moveTo(poly[0][0], poly[0][1])
      for (let i = 1; i < poly.length; i++) ctx.lineTo(poly[i][0], poly[i][1])
      ctx.closePath()
      ctx.fill()
      const img = ctx.getImageData(0, 0, c.width, c.height)
      const mask = new Uint8Array(img.data.length / 4)
      let count = 0
      for (let i = 0, p = 0; i < img.data.length; i += 4, p++) {
        if (img.data[i + 3] > 100) {
          mask[p] = 1
          count++
        }
      }
      envelope = { count, mask }
    }
    // 飞白覆盖率 = 包络内没有被墨迹填上的比例
    let inside = 0
    let painted = 0
    for (let i = 0; i < envelope.mask.length; i++) {
      if (!envelope.mask[i]) continue
      inside++
      if (fin.mask[i]) painted++
    }
    const dryCoverage = inside ? 1 - painted / inside : 0

    // 分段统计：按弧长进度把点分成 5 段，分别看包络宽度与飞白
    const segStats = []
    if (el) {
      const n = el.points.length
      const total = 5
      for (let s = 0; s < total; s++) {
        const a = Math.floor((n * s) / total)
        const b = Math.floor((n * (s + 1)) / total)
        const ws = el.pressures.slice(a, b).map((p) => p * el.strokeWidth)
        segStats.push({
          seg: s + 1,
          meanW: +(ws.reduce((x, y) => x + y, 0) / Math.max(1, ws.length)).toFixed(2),
          minW: +Math.min(...ws).toFixed(2),
          maxW: +Math.max(...ws).toFixed(2),
        })
      }
    }
    const allW = el ? el.pressures.map((p) => p * el.strokeWidth) : [0]
    const sorted = allW.slice().sort((a, b) => a - b)
    const pick = (q) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]
    return {
      points: el ? el.points.length : 0,
      hairs: el ? el.brushHairs : 0,
      strokeWidth: el ? el.strokeWidth : 0,
      envelopeMin: +sorted[0].toFixed(2),
      envelopeMax: +sorted[sorted.length - 1].toFixed(2),
      envelopeP5: +pick(0.05).toFixed(2),
      envelopeP95: +pick(0.95).toFixed(2),
      envelopeRange: +(sorted[sorted.length - 1] - sorted[0]).toFixed(2),
      dryCoveragePct: +(dryCoverage * 100).toFixed(2),
      inkPxFinal: fin.count,
      envelopePx: inside,
      iouMidFinal: +iou(mid, fin).toFixed(4),
      frameMs: frames.length ? +(frames.reduce((a, b) => a + b, 0) / frames.length).toFixed(2) : 0,
      frameP95: frames.length ? +frames.slice().sort((a, b) => a - b)[Math.floor(frames.length * 0.95)].toFixed(2) : 0,
      segStats,
      midPng,
      finPng,
    }
  }

  /* --------------------------- C. 荧光笔重叠 alpha --------------------------- */
  async function markerTest(alpha) {
    await reset('marker', { markerWidth: 26, markerAlpha: alpha })
    board.setStyle({ strokeColor: '#f08c00' }, 'strokeColor')
    const box = { x: 80, y: 100, w: 560, h: 300 }
    const bgShot = grab(box.x, box.y, box.w, box.h)
    const bg = [bgShot.image.data[0], bgShot.image.data[1], bgShot.image.data[2]]
    const y0 = box.y + 150
    const x0 = box.x + 60
    fire('pointerdown', x0, y0, performance.now(), 0.5)
    // 一笔：往右，再折回压在同一行上（自重叠），最后往上抬
    const path = []
    for (let i = 0; i <= 40; i++) path.push([x0 + i * 6, y0])
    for (let i = 1; i <= 40; i++) path.push([x0 + (40 - i) * 6, y0 + 1.5])
    for (let i = 1; i <= 10; i++) path.push([x0, y0 - i * 6])
    let stamp = performance.now()
    for (const [px, py] of path) {
      stamp += 6
      fire('pointerrawupdate', px, py, stamp, 0.5)
      if (Math.random() < 0.25) await raf()
    }
    const end = path[path.length - 1]
    fire('pointerup', end[0], end[1], performance.now(), 0.5)
    await raf()
    await raf()
    const shot = grab(box.x, box.y, box.w, box.h)
    const d = shot.image.data
    const W = shot.image.width
    const at = (sx, sy) => {
      const px = Math.round((sx - box.x) * dpr)
      const py = Math.round((sy - box.y) * dpr)
      const i = (py * W + px) * 4
      return [d[i], d[i + 1], d[i + 2]]
    }
    // 单次覆盖点：靠右段（只有去程）；重叠点：折返段中线；空白点：左上角
    const single = at(x0 + 200, y0 - 6)
    const overlap = at(x0 + 200, y0 + 1)
    const blank = at(box.x + 10, box.y + 10)
    const capInside = at(x0 + 11, y0)
    const capOutside = at(x0 - 20, y0)
    const expected = [0xf0, 0x8c, 0x00].map((c, i) => Math.round(blank[i] * (1 - alpha) + c * alpha))
    const png = (() => {
      const c = document.createElement('canvas')
      c.width = shot.image.width
      c.height = shot.image.height
      c.getContext('2d').putImageData(shot.image, 0, 0)
      return c.toDataURL('image/png')
    })()
    return { alpha, single, overlap, blank, capInside, capOutside, expected, png }
  }

  /* ------------------------------ D. 工具栏 ------------------------------ */
  return (async () => {
    const out = {}
    out.underrun = {
      slow: await underrunTest(4, '慢速 4 点/帧'),
      fast: await underrunTest(90, '极速 90 点/帧'),
      insane: await underrunTest(120, '极速 120 点/帧'),
    }
    out.brush = await brushTest()
    out.marker = {
      a20: await markerTest(0.2),
      a35: await markerTest(0.35),
      a50: await markerTest(0.5),
    }
    board.setTool('selection')
    return out
  })()
}

/** 工具栏探针（独立函数：主流程与按键验证都复用它） */
function toolbarProbe() {
  const bar = document.querySelector('.toolbar')
  const btns = Array.from(bar.querySelectorAll('.tool-btn'))
  const pinned = btns.filter((b) => !b.classList.contains('more-btn'))
  const badges = pinned.map((b) => b.querySelector('.badge')?.textContent?.trim())
  const active = pinned.findIndex((b) => b.classList.contains('is-active'))
  const box = bar.getBoundingClientRect()
  const hostRect = document.querySelector('.canvas-host').getBoundingClientRect()
  return {
    pinnedCount: pinned.length,
    badges,
    toolbarHeight: Math.round(box.height),
    viewportHeight: Math.round(hostRect.height),
    overflow: box.height > hostRect.height - 80,
    moreOpen: !!document.querySelector('.more-pop'),
    moreItems: Array.from(document.querySelectorAll('.more-pop .more-item')).map((el) => ({
      label: el.querySelector('.label')?.textContent?.trim(),
      key: el.querySelector('.kbd')?.textContent?.trim(),
    })),
    activeIndex: active,
  }
}

function savePng(name, dataUrl) {
  if (!dataUrl) return null
  const file = resolve(OUT_DIR, name)
  writeFileSync(file, Buffer.from(dataUrl.split(',')[1], 'base64'))
  return file.replace(/\\/g, '/')
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true })
  await connect()
  const out = await evaluate(`(${pageHarness.toString()})()`)

  /* ---------- A. underrun ---------- */
  for (const key of ['slow', 'fast', 'insane']) {
    const r = out.underrun[key]
    check(
      `增量墨迹不回退（${r.label}）`,
      r.monotonic && r.maxInkDropPx === 0,
      `单帧最多新增 ${r.maxPointsPerFrame} 点，墨迹像素最大回退 ${r.maxInkDropPx}px，共 ${r.totalPoints} 点`,
    )
    check(
      `增量墨迹无空洞（${r.label}）`,
      r.componentsMax === 1,
      `逐帧连通块最大 ${r.componentsMax} 个（>1 即有空洞），跨帧多连通帧 ${r.framesWithMultiComponents}`,
    )
    check(
      `书写帧 vs 抬笔帧一致（${r.label}）`,
      r.tolRecall >= 0.99,
      `最终笔迹被中间帧 ±1px 覆盖率 ${(r.tolRecall * 100).toFixed(2)}%（IoU ${r.iouMidFinal}，中间帧 ${r.inkPxMid}px / 抬笔帧 ${r.inkPxFinal}px，pressures/points=${r.pressureLen?.slice(0, 2)}）`,
    )
  }
  savePng('underrun-fast-mid.png', out.underrun.fast.midPng)

  /* ---------- B. 毛笔 ---------- */
  const b = out.brush
  check(
    '毛笔笔宽包络在动（慢铺毫 / 快收锋）',
    b.envelopeRange > 4 && b.envelopeMax > b.envelopeMin * 2,
    `${b.envelopeMin}–${b.envelopeMax}px（P5 ${b.envelopeP5} / P95 ${b.envelopeP95}，跨度 ${b.envelopeRange}px，名义笔宽 ${b.strokeWidth}px）`,
  )
  check('毛笔毫毛束数量在 8–24', b.hairs >= 8 && b.hairs <= 24, `${b.hairs} 根（${b.points} 采样点）`)
  check(
    '毛笔飞白覆盖率（枯笔率）',
    b.dryCoveragePct > 4 && b.dryCoveragePct < 70,
    `包络 ${b.envelopePx}px 中未着墨 ${b.dryCoveragePct}%（墨迹 ${b.inkPxFinal}px）`,
  )
  check(
    '毛笔书写性能',
    b.frameMs < 16,
    `书写期帧回调均值 ${b.frameMs}ms / P95 ${b.frameP95}ms`,
  )
  console.log(
    '  包络分段（弧长 1→5）：',
    b.segStats.map((s) => `#${s.seg} 均值${s.meanW}px[${s.minW}–${s.maxW}]`).join('  '),
  )
  savePng('brush-texture-2x.png', b.midPng)
  savePng('brush-final.png', b.finPng)

  /* ---------- C. 荧光笔 ---------- */
  for (const key of ['a20', 'a35', 'a50']) {
    const m = out.marker[key]
    const dbl = Math.max(...m.overlap.map((v, i) => Math.abs(v - m.single[i])))
    const exp = Math.max(...m.single.map((v, i) => Math.abs(v - m.expected[i])))
    check(
      `荧光笔自重叠不叠色（alpha=${m.alpha}）`,
      dbl <= 1,
      `单次覆盖 rgb(${m.single.join(',')}) vs 重叠处 rgb(${m.overlap.join(',')})，最大差 ${dbl}`,
    )
    check(
      `荧光笔整层 alpha 与档位一致（alpha=${m.alpha}）`,
      exp <= 2,
      `实测 rgb(${m.single.join(',')}) vs 期望 rgb(${m.expected.join(',')})，最大差 ${exp}`,
    )
    check(
      `荧光笔圆头端帽（alpha=${m.alpha}）`,
      m.capInside.some((v, i) => Math.abs(v - m.blank[i]) > 6) && m.capOutside.every((v, i) => Math.abs(v - m.blank[i]) <= 2),
      `端帽内 rgb(${m.capInside.join(',')}) / 端帽外 rgb(${m.capOutside.join(',')})`,
    )
  }
  savePng('marker-overlap.png', out.marker.a35.png)

  /* ---------- D. 工具栏 ---------- */
  out.toolbar = out.toolbar ?? (await evaluate(`(${toolbarProbe.toString()})()`))
  const t = out.toolbar
  check('工具栏常驻 9 个工具', t.pinnedCount === 9, `${t.pinnedCount} 个`)
  check(
    '角标键位 = 位序 1–9',
    t.badges.join(',') === '1,2,3,4,5,6,7,8,9',
    `角标 ${t.badges.join(' ')}`,
  )
  check(
    '主工具条不溢出',
    !t.overflow,
    `工具条高 ${t.toolbarHeight}px / 画布高 ${t.viewportHeight}px`,
  )
  check('浮层默认收起', t.moreOpen === false, `moreOpen=${t.moreOpen}`)

  // 0 键开合 + 浮层内数字直选（真实按键）
  const press = async (key, code, vk) => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk })
    await sleep(120)
  }
  await evaluate('document.querySelector(".canvas-host")?.focus()')
  await press('0', 'Digit0', 48)
  const opened = await evaluate(`(${toolbarProbe.toString()})()`)
  check(
    '0 键打开更多工具浮层',
    opened.moreOpen === true && opened.moreItems.length === 8,
    `浮层 ${opened.moreItems.length} 项：${opened.moreItems.map((i) => `${i.key}=${i.label}`).join(' / ')}`,
  )
  await press('0', 'Digit0', 48)
  const closed = await evaluate(`(${toolbarProbe.toString()})()`)
  check('0 键再按一次收起', closed.moreOpen === false, `moreOpen=${closed.moreOpen}`)

  await press('0', 'Digit0', 48)
  await press('6', 'Digit6', 54)
  const afterPick = await evaluate(
    '({ tool: __paperboard.tool, open: !!document.querySelector(".more-pop") })',
  )
  check(
    '浮层内数字直选（6 = 油漆桶）',
    afterPick.tool === 'bucket' && afterPick.open === false,
    `tool=${afterPick.tool}，浮层已收起=${!afterPick.open}`,
  )

  // 数字键 1–9 直选常驻工具，并核对角标（先切到非选择工具，避免「同键反切」语义）
  await evaluate('__paperboard.setTool("text")')
  const seq = []
  for (let i = 1; i <= 9; i++) {
    await press(String(i), `Digit${i}`, 48 + i)
    const s = await evaluate(`(${toolbarProbe.toString()})()`)
    seq.push({ key: i, badge: s.badges[i - 1], active: s.activeIndex })
  }
  check(
    '数字键与角标逐位对应',
    seq.every((s) => s.active === s.key - 1),
    seq.map((s) => `${s.key}→${s.badge}#${s.active + 1}`).join(' '),
  )

  // 截图
  const toolbarShot = await send('Page.captureScreenshot', { format: 'png' })
  savePng('toolbar.png', `data:image/png;base64,${toolbarShot.data}`)
  await press('0', 'Digit0', 48)
  await sleep(200)
  const menuShot = await send('Page.captureScreenshot', { format: 'png' })
  savePng('more-menu.png', `data:image/png;base64,${menuShot.data}`)
  await press('Escape', 'Escape', 27)

  const reportFile = resolve(OUT_DIR, 'report.json')
  writeFileSync(reportFile, JSON.stringify({ at: new Date().toISOString(), out }, null, 2))

  const failed = results.filter((r) => !r.ok)
  console.log(`\n共 ${results.length} 项，通过 ${results.length - failed.length} 项，失败 ${failed.length} 项`)
  if (failed.length) for (const f of failed) console.log(` - ${f.name}: ${f.detail}`)
  console.log(`\n原始数据：${reportFile.replace(/\\/g, '/')}`)
  console.log(`截图目录：${OUT_DIR.replace(/\\/g, '/')}`)
  ws.close()
  if (failed.length) process.exitCode = 1
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
