/**
 * 专项自检：选中框可见性 / 偏好默认样式去重 / 画布底色与主色。
 * 用法：pnpm dev + 带 --remote-debugging-port=9222 的 Chrome 打开页面，然后 node scripts/verify-selection-bg.mjs
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const PORT = process.env.CDP_PORT ?? '9222'
const URL_BASE = process.env.APP_URL ?? 'http://localhost:5173/'
const EVIDENCE =
  process.env.EVIDENCE_DIR ?? 'D:\\itharron\\Documents\\Trae-CN\\temp_20261231_01\\paperboard-evidence'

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
/**
 * 指针输入用页面内派发的 PointerEvent（与引擎监听的是同一批事件），
 * 避免 CDP Input 依赖窗口焦点导致的偶发丢事件。
 */
async function pointer(type, x, y, opts = {}) {
  await evaluate(
    `window.__pbSend(${JSON.stringify(type)}, ${Math.round(x)}, ${Math.round(y)}, ${JSON.stringify(opts)})`,
  )
}
async function mouse(type, x, y, buttons = 0) {
  const map = { mouseMoved: 'pointermove', mousePressed: 'pointerdown', mouseReleased: 'pointerup' }
  await pointer(map[type], x, y, { buttons })
}
async function click(x, y) {
  await mouse('mouseMoved', x, y, 0)
  await mouse('mousePressed', x, y, 1)
  await mouse('mouseReleased', x, y, 0)
  await sleep(180)
}
async function dragHold(x1, y1, x2, y2, steps = 10) {
  await mouse('mouseMoved', x1, y1, 0)
  await mouse('mousePressed', x1, y1, 1)
  for (let i = 1; i <= steps; i++) {
    const t = i / steps
    await pointer('pointermove', x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, { buttons: 1 })
    await sleep(6)
  }
}
async function mouseUp(x, y) {
  await mouse('mouseReleased', x, y, 0)
  await sleep(200)
}
async function screenshot(name) {
  mkdirSync(EVIDENCE, { recursive: true })
  const { data } = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(EVIDENCE, `${name}.png`), Buffer.from(data, 'base64'))
}
/** overlay 由每帧 paint 组装，读取前先同步重绘一次 */
const overlayState = () =>
  evaluate(`(() => {
    __paperboard.forceRender()
    const o = __paperboard.overlay
    return { frame: !!o.selectionFrame, handles: o.showHandles === true, sel: __paperboard.selection.size }
  })()`)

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

  await evaluate(`localStorage.removeItem('paperboard:prefs:v1'); 1`)
  await send('Page.reload')
  await sleep(2200)
  await evaluate(
    '__paperboard.newDocument(); __paperboard.resetPreferences(); __paperboard.setTool("selection"); __paperboard.forceRender(); 1',
  )
  await sleep(300)
  await evaluate(`(() => {
    window.__pbSend = (type, x, y, opts = {}) => {
      const host = document.querySelector('.canvas-host')
      host.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, composed: true,
        clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', isPrimary: true,
        button: type === 'pointermove' ? -1 : 0,
        buttons: opts.buttons !== undefined ? opts.buttons : (type === 'pointerup' ? 0 : 1),
        shiftKey: !!opts.shiftKey, altKey: !!opts.altKey, ctrlKey: !!opts.ctrlKey,
      }))
      return true
    }
    return 1
  })()`)
  const { w, h } = await evaluate('({ w: window.innerWidth, h: window.innerHeight })')
  await evaluate('document.querySelector(".canvas-host")?.focus(); 1')

  /* ---------------- 1. 绘制过程中 & 刚创建完成：不画包围盒/手柄 ---------------- */
  const x1 = Math.round(w * 0.28)
  const y1 = Math.round(h * 0.34)
  const x2 = x1 + 170
  const y2 = y1 + 120
  await evaluate('__paperboard.setTool("rectangle"); 1')
  await dragHold(x1, y1, x2, y2)
  const during = await overlayState()
  await screenshot('20-creating-no-frame')
  await mouseUp(x2, y2)
  const justCreated = await overlayState()
  await evaluate('__paperboard.setTool("selection"); 1')
  await sleep(120)
  const afterSwitchTool = await overlayState()
  check(
    '绘制过程中不渲染选中包围盒与手柄',
    during.sel === 1 && during.frame === false && during.handles === false,
    `拖拽中 选中 ${during.sel} 个，frame=${during.frame}，handles=${during.handles}`,
  )
  check(
    '刚创建完成（含切回选择工具后）仍不渲染包围盒',
    justCreated.sel === 1 && justCreated.frame === false && afterSwitchTool.frame === false,
    `松手后 frame=${justCreated.frame}，切回选择工具后 frame=${afterSwitchTool.frame}`,
  )

  /* ---------------- 2. 选择工具点击命中：显示包围盒与手柄 ---------------- */
  // 无填充图形只命中描边附近（像素级命中规则），所以点边框而不是中心
  const edgeX = Math.round((x1 + x2) / 2)
  const edgeY = y1 + 1
  await click(edgeX, edgeY)
  const afterClick = await overlayState()
  await screenshot('21-click-shows-frame')
  check(
    '选择工具点击命中元素后显示包围盒与手柄',
    afterClick.sel === 1 && afterClick.frame === true && afterClick.handles === true,
    `点击描边(${edgeX},${edgeY})后 选中 ${afterClick.sel} 个，frame=${afterClick.frame}，handles=${afterClick.handles}`,
  )

  /* ---------------- 3. 框选命中：显示包围盒 ---------------- */
  const mx = Math.round(w * 0.62)
  const my = Math.round(h * 0.34)
  await evaluate('__paperboard.setTool("rectangle"); 1')
  await dragHold(mx, my, mx + 150, my + 110)
  await mouseUp(mx + 150, my + 110)
  await evaluate('__paperboard.setTool("selection"); 1')
  await sleep(120)
  const beforeMarquee = await overlayState()
  await dragHold(Math.round(w * 0.18), Math.round(h * 0.24), mx + 190, my + 145)
  const marqueeDuring = await overlayState()
  await screenshot('22-marquee-frame')
  await mouseUp(mx + 190, my + 145)
  const marqueeAfter = await overlayState()
  check(
    '框选命中后显示包围盒（框选前不显示）',
    beforeMarquee.frame === false && marqueeDuring.frame === true && marqueeAfter.frame === true && marqueeAfter.sel === 2,
    `框选前 frame=${beforeMarquee.frame} → 框选中 frame=${marqueeDuring.frame} → 松手后 frame=${marqueeAfter.frame}，选中 ${marqueeAfter.sel} 个`,
  )

  /* ---------------- 4. 偏好「显示选中框」关闭后一律不画 ---------------- */
  await evaluate('__paperboard.setPrefs({ showSelectionBox: false }); 1')
  await sleep(120)
  await click(edgeX, edgeY)
  const boxOff = await overlayState()
  await screenshot('23-show-box-off')
  await evaluate('__paperboard.setPrefs({ showSelectionBox: true }); 1')
  await sleep(120)
  const boxOn = await overlayState()
  check(
    '偏好「显示选中框」关闭后不画包围盒与手柄，重新开启恢复',
    boxOff.sel >= 1 && boxOff.frame === false && boxOff.handles === false && boxOn.frame === true,
    `关闭时 选中 ${boxOff.sel} 个/frame=${boxOff.frame}/handles=${boxOff.handles}，重新开启 frame=${boxOn.frame}`,
  )

  /* ---------------- 5. 偏好去重 + 属性面板即默认样式入口 ---------------- */
  await evaluate(`__paperboard.onRequestUI?.({ type: 'prefs' }); 1`)
  await sleep(400)
  const dialogProbe = await evaluate(`(() => {
    const dlg = document.querySelector('.dialog')
    if (!dlg) return null
    const text = dlg.textContent || ''
    return {
      hasOldBlock: text.includes('默认样式（新建元素）'),
      hasMovedHint: text.includes('右侧属性面板'),
      hasBgRow: text.includes('画布底色'),
      bgSwatches: dlg.querySelectorAll('.bg-swatch').length,
      hasSelectionBoxSwitch: [...dlg.querySelectorAll('label.checkbox')].some((l) => l.textContent.includes('显示选中框')),
      fromFileTag: text.includes('来自文件底色'),
    }
  })()`)
  check(
    '偏好弹窗不再有「默认样式」整块，并提示改用属性面板',
    !!dialogProbe && dialogProbe.hasOldBlock === false && dialogProbe.hasMovedHint === true,
    dialogProbe ? `旧块=${dialogProbe.hasOldBlock}，提示=${dialogProbe.hasMovedHint}` : '未找到弹窗',
  )
  check(
    '画布底色已移出偏好弹窗（改由左下角独立按钮承载）',
    !!dialogProbe && dialogProbe.hasBgRow === false && dialogProbe.bgSwatches === 0 && dialogProbe.hasSelectionBoxSwitch,
    dialogProbe
      ? `弹窗内底色行=${dialogProbe.hasBgRow}，底色色块 ${dialogProbe.bgSwatches} 个，选中框开关=${dialogProbe.hasSelectionBoxSwitch}`
      : '',
  )
  await screenshot('24-prefs-dedup-bg')

  // 关闭弹窗。属性面板改为按工具/元素 schema 条件渲染：选择工具空选中不渲染绘制属性
  await evaluate(`document.querySelector('.dialog-header .icon-btn').click(); 1`)
  await sleep(350)
  await evaluate(`document.querySelector('.bg-menu .bg-menu-btn').click(); 1`)
  await sleep(260)
  const bgMenuProbe = await evaluate(`(() => {
    const pop = document.querySelector('.bg-menu-pop')
    return { presets: pop ? pop.querySelectorAll('.bg-swatch').length : 0 }
  })()`)
  await evaluate(`document.querySelector('.bg-menu .bg-menu-btn').click(); 1`)
  await sleep(160)
  check(
    '画布左下角独立底色按钮：点开直接是浅色 5 档色块',
    !!bgMenuProbe && bgMenuProbe.presets === 5,
    bgMenuProbe ? `预设 ${bgMenuProbe.presets} 个` : '未找到底色按钮',
  )
  await evaluate('__paperboard.clearSelection(); __paperboard.setTool("selection"); 1')
  await sleep(200)
  const emptySelPanel = await evaluate(`({
    panels: document.querySelectorAll('.style-panel').length,
    fields: document.querySelectorAll('.style-panel .field').length,
  })`)
  check(
    '选择工具未选中元素：属性面板不渲染任何绘制属性',
    emptySelPanel.panels === 0 && emptySelPanel.fields === 0,
    `面板节点=${emptySelPanel.panels}，字段=${emptySelPanel.fields}`,
  )

  // 绘制工具下的空选中状态才是「新元素默认样式」入口
  await evaluate('__paperboard.setTool("rectangle"); 1')
  await sleep(200)
  const panelProbe = await evaluate(`(() => {
    const title = document.querySelector('.style-panel .style-panel-title')?.textContent ?? ''
    const swatches = [...document.querySelectorAll('.style-panel .field')][0]?.querySelectorAll('.swatch') ?? []
    const red = swatches[1]
    red?.click()
    return { title: title.replace(/\\s+/g, ' ').trim(), beforeStroke: __paperboard.snapshot().style.strokeColor, clicked: !!red }
  })()`)
  await sleep(250)
  const styleAfter = await evaluate(`({
    style: __paperboard.snapshot().style.strokeColor,
    pref: __paperboard.snapshot().prefs.defaultStyle.strokeColor,
    stored: (JSON.parse(localStorage.getItem('paperboard:prefs:v1') || '{}').defaultStyle || {}).strokeColor ?? null,
  })`)
  check(
    '绘制工具空选中时标题为「新元素默认样式」',
    panelProbe.title.includes('新元素默认样式'),
    `标题=${panelProbe.title}`,
  )
  check(
    '属性面板改描边色即写入新元素默认样式并持久化',
    styleAfter.style === '#e03131' && styleAfter.pref === '#e03131' && styleAfter.stored === '#e03131',
    `style=${styleAfter.style}，prefs.defaultStyle=${styleAfter.pref}，localStorage=${styleAfter.stored}（改前 ${panelProbe.beforeStroke}）`,
  )
  await screenshot('25-style-panel-default')

  // 新建元素真的用这套默认样式
  await evaluate('__paperboard.setTool("rectangle"); 1')
  await dragHold(Math.round(w * 0.28), Math.round(h * 0.62), Math.round(w * 0.28) + 130, Math.round(h * 0.62) + 90)
  await mouseUp(Math.round(w * 0.28) + 130, Math.round(h * 0.62) + 90)
  const newElStroke = await evaluate(`(() => {
    const all = __paperboard.scene.elements
    return all[all.length - 1]?.strokeColor ?? null
  })()`)
  check('新画出来的元素使用属性面板设定的默认描边色', newElStroke === '#e03131', `新元素 strokeColor=${newElStroke}`)

  /* ---------------- 6. 画布底色：主题槽位 / 文件底色 / 恢复默认 ---------------- */
  const bgDefault = await evaluate(
    '({ bg: __paperboard.snapshot().background, fromFile: __paperboard.snapshot().backgroundFromFile })',
  )
  await evaluate(`document.querySelector('.bg-menu .bg-menu-btn').click(); 1`)
  await sleep(250)
  await evaluate(`document.querySelectorAll('.bg-menu-pop .bg-swatch')[1].click(); 1`)
  await sleep(250)
  const bgCream = await evaluate('__paperboard.snapshot().background')
  await screenshot('26-bg-cream')
  await evaluate(`__paperboard.setThemePreference('dark'); 1`)
  await sleep(300)
  const darkProbe = await evaluate(`(() => {
    const pop = document.querySelector('.bg-menu-pop')
    return {
      bg: __paperboard.snapshot().background,
      presets: pop ? pop.querySelectorAll('.bg-swatch').length : 0,
      accent: __paperboard.prefs.backgroundDark,
    }
  })()`)
  await evaluate(`document.querySelectorAll('.bg-menu-pop .bg-swatch')[1].click(); 1`)
  await sleep(250)
  const bgDarkBlue = await evaluate('__paperboard.snapshot().background')
  await screenshot('27-bg-dark-blue')
  await evaluate(`__paperboard.setThemePreference('light'); 1`)
  await sleep(250)
  const backLight = await evaluate('__paperboard.snapshot().background')
  check(
    '画布底色默认跟随主题，明暗各记一套预设',
    bgDefault.bg === '#ffffff' && bgDefault.fromFile === false && bgCream === '#faf8f0' && darkProbe.bg === '#121212' && darkProbe.presets === 3 && bgDarkBlue === '#121a2b' && backLight === '#faf8f0',
    `默认 ${bgDefault.bg} → 米白 ${bgCream} → 深色主题默认 ${darkProbe.bg}（深色预设 ${darkProbe.presets} 个）→ 深蓝 ${bgDarkBlue} → 切回浅色 ${backLight}`,
  )

  // 导入带 viewBackgroundColor 的文件：保留原值 + 界面标注 + 可恢复
  await evaluate(`__paperboard.loadDocumentJSON({
    type: 'excalidraw', version: 2, source: 'paperboard-test',
    elements: [{ id: 'bg-test-rect', type: 'rectangle', x: 300, y: 300, width: 120, height: 80, angle: 0,
      strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2,
      strokeStyle: 'solid', roughness: 1, opacity: 100, seed: 1, version: 1, versionNonce: 1,
      updated: 1, groupIds: [], boundElements: null, roundness: null, locked: false }],
    appState: { viewBackgroundColor: '#fffce8', zoom: 1, scrollX: 0, scrollY: 0 },
    files: {}
  }); 1`)
  await sleep(500)
  const fileBg = await evaluate(
    '({ bg: __paperboard.snapshot().background, fromFile: __paperboard.snapshot().backgroundFromFile })',
  )
  await evaluate(`(() => {
    if (!document.querySelector('.bg-menu-pop')) document.querySelector('.bg-menu .bg-menu-btn').click()
    return 1
  })()`)
  await sleep(300)
  const fileTagUi = await evaluate(`(() => {
    const pop = document.querySelector('.bg-menu-pop')
    const text = pop?.textContent ?? ''
    const btn = pop ? [...pop.querySelectorAll('button')].find((b) => b.textContent.includes('恢复主题默认')) : null
    return { tag: text.includes('来自文件底色'), hasReset: !!btn, resetText: btn?.textContent.trim() ?? '' }
  })()`)
  await screenshot('28-bg-from-file')
  await evaluate(`(() => {
    const pop = document.querySelector('.bg-menu-pop')
    const btn = pop ? [...pop.querySelectorAll('button')].find((b) => b.textContent.includes('恢复主题默认')) : null
    btn?.click()
    return 1
  })()`)
  await sleep(300)
  await sleep(300)
  const afterReset = await evaluate(
    '({ bg: __paperboard.snapshot().background, fromFile: __paperboard.snapshot().backgroundFromFile })',
  )
  check(
    '文件自带 viewBackgroundColor 原样保留，并标注「来自文件底色」+ 可恢复主题默认',
    fileBg.bg === '#fffce8' && fileBg.fromFile === true && fileTagUi.tag === true && fileTagUi.hasReset === true && afterReset.bg === '#ffffff' && afterReset.fromFile === false,
    `文件底色 ${fileBg.bg}（fromFile=${fileBg.fromFile}），界面标注=${fileTagUi.tag}，恢复按钮=${fileTagUi.resetText} → 恢复后 ${afterReset.bg}`,
  )
  await evaluate(`document.querySelector('.dialog-header .icon-btn')?.click(); 1`)
  await sleep(300)

  /* ---------------- 7. 主色按明暗各配一套 ---------------- */
  const accents = await evaluate(`(async () => {
    const m = await import('/src/engine/math.ts')
    return m.ACCENT_COLORS
  })()`)
  check(
    '主色 accent 明暗各一套（浅 #6965db / 深 #a8a5ff）',
    accents.light === '#6965db' && accents.dark === '#a8a5ff',
    `light=${accents.light}，dark=${accents.dark}`,
  )
  await evaluate('__paperboard.setThemePreference("dark"); __paperboard.setTool("selection"); __paperboard.forceRender(); 1')
  await sleep(250)
  // 文件里唯一的矩形在场景 (300,300)-(420,380)，视口重置后即屏幕坐标；点描边才命中
  await click(360, 301)
  const darkFrame = await overlayState()
  await screenshot('29-accent-dark-frame')
  check(
    '深色主题下选中框仍按命中显示（主色 #a8a5ff）',
    darkFrame.frame === true && darkFrame.handles === true,
    `深色下 frame=${darkFrame.frame}，handles=${darkFrame.handles}`,
  )

  /* ---------------- 收尾：清干净 ---------------- */
  await evaluate(
    '__paperboard.setThemePreference("light"); __paperboard.newDocument(); __paperboard.resetPreferences(); localStorage.removeItem("paperboard:prefs:v1"); 1',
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
