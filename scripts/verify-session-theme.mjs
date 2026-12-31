/**
 * 本轮专项自检：会话恢复 / 底色与主题调和 / 底色按钮迁到顶栏。
 * 用法：node scripts/verify-session-theme.mjs（需 dev server + 9222 调试端口的 Chrome）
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
  // 打个标记，等新文档把标记冲掉再等引擎挂载，避免拿到上一次会话的上下文
  await evaluate('window.__sessionProbe = 1; 1').catch(() => {})
  await send('Page.navigate', { url: URL_BASE })
  for (let i = 0; i < 120; i++) {
    const fresh = await evaluate(
      'typeof window.__sessionProbe === "undefined" && typeof window.__paperboard !== "undefined"',
    ).catch(() => false)
    if (fresh === true) break
    await sleep(120)
  }
  await sleep(900)
}

const reset = async () => {
  await evaluate('__paperboard.newDocument(); __paperboard.resetZoom(); __paperboard.setTool("selection"); 1')
  await evaluate('__paperboard.resetPreferences(); 1')
  await sleep(250)
}

/** 静止层画布的像素指纹，用来判断「恢复后渲染是否和关闭前一致」 */
const canvasFingerprint = async () => {
  await evaluate('__paperboard.forceRender(); 1')
  await sleep(260)
  return evaluate(`(() => {
    const el = __paperboard.renderer.staticCanvas
    const ctx = el.getContext('2d')
    const w = Math.min(el.width, 1200)
    const h = Math.min(el.height, 800)
    const d = ctx.getImageData(0, 0, w, h).data
    let a = 0, b = 0, nonWhite = 0
    for (let i = 0; i < d.length; i += 4) {
      a = (a * 31 + d[i] + d[i + 1] * 3 + d[i + 2] * 7) % 2147483647
      b = (b * 17 + d[i + 3]) % 2147483647
      if (d[i + 3] > 0 && (d[i] < 250 || d[i + 1] < 250 || d[i + 2] < 250)) nonWhite++
    }
    return { w, h, a, b, nonWhite }
  })()`)
}

/** 读当前主题下的底色预设数量（确保弹层是先关后开，避免同一次点击把弹层关掉） */
async function readPresetCount() {
  await evaluate(
    `(() => { if (document.querySelector('.bg-menu-pop')) document.querySelector('.bg-menu .icon-btn').click(); return 1 })()`,
  )
  await sleep(160)
  await evaluate(`document.querySelector('.bg-menu .icon-btn').click(); 1`)
  await sleep(280)
  const n = await evaluate(`document.querySelectorAll('.bg-menu-pop .bg-swatch').length`)
  await evaluate(
    `(() => { if (document.querySelector('.bg-menu-pop')) document.querySelector('.bg-menu .icon-btn').click(); return 1 })()`,
  )
  await sleep(160)
  return n
}

const stateOf = () =>
  evaluate(`(() => {
    const s = __paperboard.snapshot()
    return {
      count: s.elementCount,
      tool: s.tool,
      theme: s.theme,
      zoom: s.zoom,
      scroll: [__paperboard.viewport.scrollX, __paperboard.viewport.scrollY],
      background: s.background,
      fromFile: s.backgroundFromFile,
      adjusted: s.backgroundAdjusted,
      selection: s.selection,
      order: __paperboard.scene.elements.map((e) => e.id),
    }
  })()`)

async function main() {
  if (!existsSync(EVIDENCE_DIR)) mkdirSync(EVIDENCE_DIR, { recursive: true })
  await connect()
  await reload()

  const { w, h } = await evaluate('({ w: window.innerWidth, h: window.innerHeight })')
  const X = (p) => Math.round(p * w)
  const Y = (p) => Math.round(p * h)

  /* ===================== 1. 底色按钮迁到顶栏右上角 ===================== */
  await reset()
  const place = await evaluate(`(() => {
    const menu = document.querySelector('.bg-menu')
    const btn = menu?.querySelector('button')
    const themeBtn = document.querySelector('.topbar-right button[title^="切换到"]')
    const inTopbar = !!menu && !!menu.closest('.topbar-right')
    const r = btn?.getBoundingClientRect()
    const tr = themeBtn?.getBoundingClientRect()
    return {
      inTopbar,
      classes: btn?.className ?? '',
      nearTheme: !!r && !!tr && Math.abs(r.top - tr.top) < 2 && r.right <= tr.left + 2 && tr.left - r.right < 12,
      size: r ? [Math.round(r.width), Math.round(r.height)] : null,
      themeSize: tr ? [Math.round(tr.width), Math.round(tr.height)] : null,
      rightAligned: r ? window.innerWidth - r.right < 260 : false,
    }
  })()`)
  check(
    '底色按钮位于顶栏右上角、与主题按钮同排同尺寸',
    place.inTopbar &&
      place.nearTheme &&
      place.classes.includes('icon-btn') &&
      place.size?.[0] === place.themeSize?.[0] &&
      place.size?.[1] === place.themeSize?.[1] &&
      place.rightAligned,
    `topbar=${place.inTopbar} 相邻=${place.nearTheme} class=${place.classes} 尺寸 ${place.size} / 主题 ${place.themeSize}`,
  )
  await screenshot('31-bg-in-topbar')

  /* ======================= 2. 会话恢复（内容/视口/工具/主题/底色） ======================= */
  await reset()
  await evaluate('__paperboard.setTool("rectangle"); __paperboard.setThemePreference("dark"); 1')
  await sleep(200)
  await drag(X(0.3), Y(0.3), X(0.42), Y(0.44))
  await evaluate('__paperboard.setTool("ellipse"); 1')
  await drag(X(0.5), Y(0.32), X(0.6), Y(0.42))
  await evaluate('__paperboard.setTool("rectangle"); 1')
  await evaluate('__paperboard.setCanvasBackground("#121a2b"); 1')
  await evaluate('__paperboard.setViewport({ zoom: 1.75, scrollX: -210, scrollY: -150 }); 1')
  await evaluate(`(() => {
    const ids = __paperboard.scene.elements.slice(0, 1).map((e) => e.id)
    __paperboard.setSelection(ids)
    return ids.length
  })()`)
  await sleep(1100)
  // 把指针挪到空白处，清掉悬停高亮，保证前后两次指纹的绘制条件一致
  await mouse('mouseMoved', X(0.86), Y(0.82), 0)
  await sleep(350)
  const before = await stateOf()
  const fpBefore = await canvasFingerprint()
  await screenshot('32-before-reload')

  await reload()
  await sleep(600)
  await mouse('mouseMoved', X(0.86), Y(0.82), 0)
  await sleep(350)
  const after = await stateOf()
  const fpAfter = await canvasFingerprint()
  await screenshot('33-after-reload')

  const restored =
    after.count === before.count &&
    after.tool === before.tool &&
    after.theme === before.theme &&
    Math.abs(after.zoom - before.zoom) < 0.001 &&
    Math.abs(after.scroll[0] - before.scroll[0]) < 0.5 &&
    Math.abs(after.scroll[1] - before.scroll[1]) < 0.5 &&
    after.background === before.background &&
    after.adjusted === before.adjusted &&
    JSON.stringify(after.selection) === JSON.stringify(before.selection) &&
    JSON.stringify(after.order) === JSON.stringify(before.order)
  check(
    '刷新后恢复文档/视口/工具/主题/底色/选中，且元素顺序不变',
    restored,
    `关闭前 ${before.count} 元素 zoom=${before.zoom.toFixed(2)} tool=${before.tool} theme=${before.theme} bg=${before.background} 选中=${before.selection.length}` +
      ` → 恢复后 ${after.count} 元素 zoom=${after.zoom.toFixed(2)} tool=${after.tool} theme=${after.theme} bg=${after.background} 选中=${after.selection.length}`,
  )
  check(
    '恢复后的画布与关闭前逐像素一致（无错位/空白/图层错乱）',
    fpBefore.a === fpAfter.a && fpBefore.b === fpAfter.b && fpAfter.nonWhite > 500,
    `指纹 ${fpBefore.a}/${fpBefore.b} → ${fpAfter.a}/${fpAfter.b}，非纯色像素 ${fpBefore.nonWhite} → ${fpAfter.nonWhite}`,
  )

  /* ======================= 3. 缓存损坏时回退到最近快照 ======================= */
  await reset()
  await evaluate('__paperboard.setTool("rectangle"); 1')
  await drag(X(0.34), Y(0.36), X(0.46), Y(0.48))
  await sleep(1100)
  await evaluate('__paperboard.saveSnapshot(); 1')
  await sleep(500)
  const snapshotCount = await evaluate('__paperboard.scene.count()')
  const deleted = await evaluate(`(async () => {
    const db = await new Promise((res, rej) => {
      const req = indexedDB.open('paperboard')
      req.onsuccess = () => res(req.result)
      req.onerror = () => rej(req.error)
    })
    await new Promise((res, rej) => {
      const tx = db.transaction('kv', 'readwrite')
      tx.objectStore('kv').delete('scene:current')
      tx.oncomplete = res
      tx.onerror = () => rej(tx.error)
    })
    return true
  })()`)
  const currentGone = await evaluate(`(async () => {
    const db = await new Promise((res, rej) => {
      const req = indexedDB.open('paperboard')
      req.onsuccess = () => res(req.result)
      req.onerror = () => rej(req.error)
    })
    const value = await new Promise((res, rej) => {
      const tx = db.transaction('kv', 'readonly')
      const req = tx.objectStore('kv').get('scene:current')
      req.onsuccess = () => res(req.result)
      req.onerror = () => rej(req.error)
    })
    return value == null
  })()`)
  await reload()
  await sleep(700)
  const fallback = await evaluate(`(() => ({
    count: __paperboard.scene.count(),
    toast: document.querySelector('.toast')?.textContent ?? '',
  }))()`)
  await screenshot('34-snapshot-fallback')
  check(
    '当前缓存被删后回退到最近快照，不给空白画布',
    deleted === true && currentGone === true && snapshotCount === 1 && fallback.count === 1,
    `快照前 ${snapshotCount} 元素，current 已删除=${currentGone}，恢复后 ${fallback.count} 元素（提示：${fallback.toast || '已超时不可见'}）`,
  )

  /* ======================= 4. 底色与主题的明暗调和 ======================= */
  await reset()
  await evaluate('__paperboard.setThemePreference("dark"); 1')
  await sleep(250)
  await evaluate(`__paperboard.loadDocumentJSON({
    type: 'excalidraw', version: 2, source: 'paperboard-test',
    elements: [{ id: 'theme-test-rect', type: 'rectangle', x: 320, y: 260, width: 120, height: 80, angle: 0,
      strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2,
      strokeStyle: 'solid', roughness: 1, opacity: 100, seed: 1, version: 1, versionNonce: 1,
      updated: 1, groupIds: [], boundElements: null, roundness: null, locked: false }],
    appState: { viewBackgroundColor: '#fffce8', zoom: 1, scrollX: 0, scrollY: 0 },
    files: {}
  }); 1`)
  await sleep(600)
  const darkFileBg = await evaluate(`(() => {
    const s = __paperboard.snapshot()
    return { bg: s.background, fromFile: s.backgroundFromFile, adjusted: s.backgroundAdjusted }
  })()`)
  const darkLum = await evaluate(`(() => {
    const c = __paperboard.snapshot().background.replace('#', '')
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(c.slice(i, i + 2), 16))
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
  })()`)
  const darkHint = await evaluate(`(() => {
    if (!document.querySelector('.bg-menu-pop')) document.querySelector('.bg-menu .icon-btn').click()
    return 1
  })()`)
  await sleep(300)
  const hintText = await evaluate(`document.querySelector('.bg-menu-pop')?.textContent ?? ''`)
  await screenshot('35-dark-harmonized-file-bg')

  await evaluate('__paperboard.setThemePreference("light"); 1')
  await sleep(350)
  const lightFileBg = await evaluate(`(() => {
    const s = __paperboard.snapshot()
    return { bg: s.background, adjusted: s.backgroundAdjusted }
  })()`)

  // 浅色主题下塞一个过暗的底色偏好，应被提亮（先丢掉文件自带底色，否则它优先）
  await evaluate(`(() => {
    if (document.querySelector('.bg-menu-pop')) document.querySelector('.bg-menu .icon-btn').click()
    __paperboard.resetCanvasBackground()
    __paperboard.setPrefs({ backgroundLight: '#101010' })
    return 1
  })()`)
  await sleep(300)
  const lightDarkPref = await evaluate(`(() => {
    const s = __paperboard.snapshot()
    const c = s.background.replace('#', '')
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(c.slice(i, i + 2), 16))
    return { bg: s.background, adjusted: s.backgroundAdjusted, lum: (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 }
  })()`)
  await screenshot('36-light-harmonized-dark-bg')

  check(
    '深色主题下浅色文件底色被自动压暗，并给出调和提示',
    darkFileBg.fromFile === true && darkFileBg.adjusted === true && darkLum < 0.2 && hintText.includes('自动压暗'),
    `文件底色 #fffce8 → 实际 ${darkFileBg.bg}（亮度 ${darkLum.toFixed(3)}），提示「${hintText.includes('自动压暗') ? '已自动压暗' : hintText.slice(0, 20)}」`,
  )
  check(
    '浅色主题下恢复文件原色、不做多余处理',
    lightFileBg.bg === '#fffce8' && lightFileBg.adjusted === false,
    `切回浅色后 ${lightFileBg.bg}（adjusted=${lightFileBg.adjusted}）`,
  )
  check(
    '浅色主题下过暗的底色会被自动提亮，不出现深色画布',
    lightDarkPref.adjusted === true && lightDarkPref.lum > 0.5,
    `#101010 → ${lightDarkPref.bg}（亮度 ${lightDarkPref.lum.toFixed(3)}）`,
  )

  /* ======================= 5. 预设仍按主题分组 ======================= */
  await evaluate('__paperboard.resetPreferences(); __paperboard.setThemePreference("light"); 1')
  await sleep(300)
  const groups = await readPresetCount()
  await evaluate('__paperboard.setThemePreference("dark"); 1')
  await sleep(300)
  const darkGroups = await readPresetCount()
  check(
    '底色预设继续按主题分组（浅色 5 档 / 深色 3 档）',
    groups === 5 && darkGroups === 3,
    `浅色 ${groups} 档，深色 ${darkGroups} 档`,
  )

  await evaluate('__paperboard.resetPreferences(); __paperboard.newDocument(); 1')
  console.log(`\n共 ${results.length} 项：通过 ${results.filter((r) => r.ok).length}，失败 ${results.filter((r) => !r.ok).length}`)
  process.exit(results.every((r) => r.ok) ? 0 : 1)
}

main().catch((err) => {
  console.error('自检执行失败：', err)
  process.exit(1)
})
