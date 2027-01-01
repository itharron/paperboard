/**
 * 规模取证驱动：起 vite dev + 无头/有头 Chrome（远程调试），逐档跑 bench/scale.ts 的测量项，
 * 结果写 perf-out/scale-<label>.json 并打印表格。
 *
 * 用法：
 *   node scripts/perf-scale.mjs --label before
 *   node scripts/perf-scale.mjs --label after --sizes 100,500,2000
 *
 * 三档文档由固定种子生成，改前改后逐字节一致，所以两轮结果可以直接对比。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = resolve(ROOT, 'perf-out')
const args = process.argv.slice(2)
function arg(name, fallback) {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const LABEL = arg('label', 'run')
const SIZES = arg('sizes', '100,500,2000').split(',').map((v) => Number(v.trim()))
const VITE_PORT = Number(arg('vite-port', '5199'))
const CDP_PORT = Number(arg('cdp-port', '9333'))
const CHROME =
  process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const URL = `http://127.0.0.1:${VITE_PORT}/bench/scale.html`

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitFor(fn, label, tries = 120, interval = 250) {
  for (let i = 0; i < tries; i++) {
    try {
      const v = await fn()
      if (v) return v
    } catch {
      /* 继续等 */
    }
    await sleep(interval)
  }
  throw new Error(`等待超时：${label}`)
}

let viteProc = null
let chromeProc = null
let ws = null
let msgId = 0
const pending = new Map()

function send(method, params = {}) {
  const id = ++msgId
  ws.send(JSON.stringify({ id, method, params }))
  return new Promise((res, rej) => pending.set(id, { res, rej }))
}

async function evaluate(expression, timeout = 300000) {
  const res = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
    timeout,
  })
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text)
  }
  return res.result.value
}

async function collectGarbage() {
  try {
    await send('HeapProfiler.collectGarbage')
  } catch {
    /* 未开启也能跑 */
  }
}

function startVite() {
  const bin = resolve(ROOT, 'node_modules/vite/bin/vite.js')
  viteProc = spawn(process.execPath, [bin, '--port', String(VITE_PORT), '--strictPort', '--host', '127.0.0.1'], {
    cwd: ROOT,
    stdio: 'ignore',
    windowsHide: true,
  })
  return viteProc
}

function startChrome() {
  const profile = resolve(tmpdir(), `paperboard-bench-${process.pid}`)
  chromeProc = spawn(
    CHROME,
    [
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-features=Translate,MediaRouter',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      '--enable-precise-memory-info',
      '--window-size=1700,1000',
      '--window-position=0,0',
      'about:blank',
    ],
    { stdio: 'ignore', windowsHide: true },
  )
  return chromeProc
}

async function connect() {
  const target = await waitFor(async () => {
    const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()
    return list.find((t) => t.type === 'page')
  }, 'Chrome 调试端口')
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
  await send('HeapProfiler.enable')
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1700,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  })
  await send('Page.navigate', { url: URL })
  await waitFor(() => evaluate('!!window.BENCH_READY'), 'bench 页面就绪', 200, 250)
}

function fmt(v, unit = 'ms') {
  if (v == null || Number.isNaN(v)) return '-'
  const n = typeof v === 'object' ? v : { p50: v }
  return `${n.p50}/${n.p95}/${n.max}`.replace(/\//g, ` ${unit} | `)
}

function line(label, perSize, pick) {
  const cells = perSize.map((r) => {
    const v = pick(r)
    return typeof v === 'number' ? v.toFixed(2) : v == null ? '-' : String(v)
  })
  return `| ${label} | ${cells.join(' | ')} |`
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true })
  startVite()
  await waitFor(async () => {
    const r = await fetch(URL)
    return r.ok
  }, 'vite dev server')
  startChrome()
  await connect()
  console.log(`环境：${await evaluate('JSON.stringify({dpr: window.devicePixelRatio, ua: navigator.userAgent})')}`)

  const report = { label: LABEL, at: new Date().toISOString(), sizes: SIZES, rows: [] }
  for (const n of SIZES) {
    const t0 = Date.now()
    const info = await evaluate(`BENCH.load(${n})`)
    await collectGarbage()
    await sleep(120)
    const mem = await evaluate('BENCH.memory()')
    const row = { n, info, mem }
    row.flush = await evaluate('BENCH.flushCost()')
    row.staticWarm = await evaluate('BENCH.staticWarm()')
    row.staticEdit = await evaluate('BENCH.staticEdit()')
    row.staticPan = await evaluate('BENCH.staticPan()')
    row.outline = await evaluate('BENCH.outlinePerStroke()')
    row.hitAny = await evaluate('BENCH.hitAny()')
    row.hitAll = await evaluate('BENCH.hitAll()')
    row.hitScene = await evaluate('BENCH.hitScene()')
    row.hitSceneAll = await evaluate('BENCH.hitSceneAll()')
    row.warmProbe = await evaluate('BENCH.warmProbe()')
    row.hitSingleStroke = await evaluate('BENCH.hitSingleStroke()')
    row.diagAfterLoad = await evaluate('BENCH.diag()')
    row.indexRebuild = await evaluate('BENCH.indexRebuild()')
    row.writing = await evaluate('BENCH.writing(40, 6)')
    row.writingSave = await evaluate('BENCH.writing(40, 6, 20)')
    row.staticCold = await evaluate('BENCH.staticCold()')
    row.serialize = await evaluate('BENCH.serialize()')
    row.persist = await evaluate('BENCH.persist()')
    row.elapsedSec = +((Date.now() - t0) / 1000).toFixed(1)
    report.rows.push(row)
    console.log(`  ${n} 元素档完成（${row.elapsedSec}s）`)
    await evaluate('BENCH.load(1)')
    await collectGarbage()
  }

  const file = resolve(OUT_DIR, `scale-${LABEL}.json`)
  writeFileSync(file, JSON.stringify(report, null, 2))

  const rows = report.rows
  const head = `| 指标（p50 / p95 / max，ms） | ${SIZES.map((s) => `${s} 元素`).join(' | ')} |`
  const sep = `| --- | ${SIZES.map(() => '---').join(' | ')} |`
  console.log(`\n### ${LABEL}`)
  console.log(head)
  console.log(sep)
  console.log(line('可见元素 / 总点数', rows, (r) => `${r.info.visible} / ${r.info.points}`))
  console.log(line('读回开销（同步光栅常数）', rows, (r) => r.flush.static.p50.toFixed(2)))
  console.log(line('静止层 无变化重绘（提交）', rows, (r) => r.staticWarm.submit.p50.toFixed(2)))
  console.log(line('静止层 无变化重绘（含光栅）', rows, (r) => r.staticWarm.total.p50.toFixed(2)))
  console.log(line('静止层 单元素变更（提交）', rows, (r) => r.staticEdit.submit.p50.toFixed(2)))
  console.log(line('静止层 单元素变更（含光栅）', rows, (r) => r.staticEdit.total.p50.toFixed(2)))
  console.log(line('静止层 平移 40px（提交）', rows, (r) => r.staticPan.submit.p50.toFixed(2)))
  console.log(line('静止层 平移 40px（含光栅）', rows, (r) => r.staticPan.total.p50.toFixed(2)))
  console.log(line('静止层 冷重建·首帧（提交）', rows, (r) => r.staticCold.submit.toFixed(2)))
  console.log(line('静止层 冷重建·补完（含光栅）', rows, (r) => r.staticCold.total.toFixed(2)))
  console.log(line('书写帧（提交 p50/p95/max）', rows, (r) => fmt(r.writing.frameSubmit)))
  console.log(line('书写帧（含光栅 p50/p95/max）', rows, (r) => fmt(r.writing.frames)))
  console.log(line('抬笔·首帧（含光栅）', rows, (r) => r.writing.penUpFirst.toFixed(2)))
  console.log(line('抬笔·补完（含光栅）', rows, (r) => r.writing.penUp.toFixed(2)))
  console.log(line('抬笔-其中整层重绘（提交）', rows, (r) => r.writing.penUpRedrawSubmit.toFixed(2)))
  console.log(line('抬笔-其中冻结（轮廓重算）', rows, (r) => r.writing.penUpFreeze.toFixed(2)))
  console.log(line('轮廓 钢笔 单条', rows, (r) => fmt(r.outline.pen)))
  console.log(line('轮廓 毛笔 单条', rows, (r) => fmt(r.outline.brush)))
  console.log(line('轮廓 荧光笔 单条', rows, (r) => fmt(r.outline.marker)))
  console.log(line('命中 悬停（线性·改前）', rows, (r) => fmt(r.hitAny)))
  console.log(line('命中 橡皮（全量·改前）', rows, (r) => fmt(r.hitAll)))
  console.log(line('命中 悬停（索引·改后）', rows, (r) => fmt(r.hitScene)))
  console.log(line('命中 橡皮（索引·改后）', rows, (r) => fmt(r.hitSceneAll)))
  console.log(line('命中 单条自由笔', rows, (r) => fmt(r.hitSingleStroke)))
  console.log(line('空间索引重建', rows, (r) => fmt(r.indexRebuild)))
  console.log(line('首帧后残留瓦片', rows, (r) => (r.diagAfterLoad.pending ? 'pending' : '0')))
  console.log(`\n无变化重绘逐帧明细：\n${rows.map((r) => `  ${r.n}: ${JSON.stringify(r.warmProbe)}`).join('\n')}`)
  console.log(line('保存 文档深拷贝（旧路径）', rows, (r) => r.serialize.cloneMs.toFixed(2)))
  console.log(line('保存 JSON.stringify（旧路径）', rows, (r) => r.serialize.jsonMs.toFixed(2)))
  console.log(line('保存 IndexedDB 写入（旧路径）', rows, (r) => r.serialize.idbMs.toFixed(2)))
  console.log(line('保存 快照写入（旧路径）', rows, (r) => r.serialize.snapshotMs.toFixed(2)))
  console.log(line('保存 主线程阻塞（新路径）', rows, (r) => r.persist.mainThreadMs.toFixed(2)))
  console.log(line('保存 端到端（新路径）', rows, (r) => r.persist.totalMs.toFixed(2)))
  console.log(line('文档 JSON 体量（MB）', rows, (r) => r.serialize.mb.toFixed(2)))
  console.log(line('写入帧内叠加保存（该帧）', rows, (r) => (r.writingSave.saveSpike ? r.writingSave.saveSpike.frameMs.toFixed(2) : '-')))
  console.log(line('JS 堆（MB）', rows, (r) => (r.mem.usedJSHeapMB == null ? '-' : r.mem.usedJSHeapMB.toFixed(1))))
  console.log(`\n报告：${file}`)
}

function killTree(proc) {
  if (!proc?.pid) return
  try {
    spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  } catch {
    try {
      proc.kill()
    } catch {
      /* ignore */
    }
  }
}

main()
  .catch((e) => {
    console.error('失败：', e.message)
    process.exitCode = 1
  })
  .finally(async () => {
    try {
      ws?.close()
    } catch {
      /* ignore */
    }
    killTree(chromeProc)
    killTree(viteProc)
  })
