/**
 * 毛笔的笔迹几何（纯函数，同 seed 同结果）。
 *
 * 两层模型：
 * 1. 动态笔宽包络：沿弧长用三次（Catmull–Rom）样条插值，由「速度」与「方向变化率」
 *    两条通道驱动——慢则铺毫变宽、快则收锋变细，转折处按曲率局部加宽。
 *    最终写进 element.pressures（逐采样点的宽度），屏幕 / 墨迹层 / PNG / SVG 共用同一批数字。
 * 2. 笔毫束：一笔拆成 8–24 根虚拟毫毛，沿法线分布、各自带偏移与墨量门槛；
 *    墨量不足的毫毛整段断开，形成飞白 / 枯笔。毫毛只在「笔宽 × 缩放」够大时展开，
 *    低倍下退回单带近似（书写流畅度不受影响）。
 */
import { clamp } from './math'
import type { Point } from './types'

/** 包络的上/下界：最慢时约 1.35 倍笔宽，最快时约 0.38 倍 */
const ENV_MAX = 1.35
const ENV_MIN = 0.38
/** 速度归一化参考：2 场景单位/毫秒 ≈ 2000px/s，足够快 */
const SPEED_REF = 2
/** 转折顿笔：曲率带来的局部加宽上限（15%） */
const TURN_BOOST_MAX = 0.15
/** 包络控制点间距（场景单位） */
const ENV_STEP = 2.5
/** 毫毛纹理展开阈值：笔宽 × 缩放达到这个设备像素数才画毫毛 */
export const BRUSH_TEXTURE_MIN_PX = 6.5
export const BRUSH_HAIRS_MIN = 8
export const BRUSH_HAIRS_MAX = 24

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)
const smoothstep = (t: number) => {
  const x = clamp01(t)
  return x * x * (3 - 2 * x)
}

/* --------------------------------- 噪声 ---------------------------------- */

/** 确定性哈希：0–1（不用 Math.random，保证刷新后同一笔长得一样） */
export function hash01(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123
  return s - Math.floor(s)
}

function valueNoise1(x: number): number {
  const i = Math.floor(x)
  const f = x - i
  const a = hash01(i)
  const b = hash01(i + 1)
  return a + (b - a) * smoothstep(f)
}

/** 一维低频 fBm：3 个八度，返回 -1–1（毛边位移、飞白缝隙共用） */
export function fbm1(x: number, octaves = 3): number {
  let sum = 0
  let amp = 0.5
  let freq = 1
  let norm = 0
  for (let i = 0; i < octaves; i++) {
    sum += amp * (valueNoise1(x * freq) * 2 - 1)
    norm += amp
    amp *= 0.5
    freq *= 2.03
  }
  return norm > 0 ? sum / norm : 0
}

/* ------------------------------ 笔宽包络 ------------------------------ */

export interface EnvelopeSpline {
  /** 控制点弧长 */
  s: number[]
  /** 控制点笔宽系数 */
  w: number[]
}

export function createEnvelope(): EnvelopeSpline {
  return { s: [], w: [] }
}

/** 追加控制点：间距不足时滑动平均，保证样条不被噪声打散 */
export function pushEnvelope(env: EnvelopeSpline, s: number, w: number, keep = 6) {
  const n = env.s.length
  if (n && s - env.s[n - 1] < ENV_STEP) {
    env.w[n - 1] = env.w[n - 1] * 0.6 + w * 0.4
    return
  }
  env.s.push(s)
  env.w.push(w)
  while (env.s.length > keep) {
    env.s.shift()
    env.w.shift()
  }
}

/** 三次 Catmull–Rom 插值（非等距控制点用 Hermite 形式 + 差商切线） */
export function envelopeAt(env: EnvelopeSpline, s: number): number {
  const S = env.s
  const W = env.w
  const n = S.length
  if (!n) return 1
  if (n === 1 || s <= S[0]) return W[0]
  if (s >= S[n - 1]) return W[n - 1]
  let i = 0
  for (let k = 0; k < n - 1; k++) {
    if (s <= S[k + 1]) {
      i = k
      break
    }
  }
  const s0 = S[i]
  const s1 = S[i + 1]
  const h = s1 - s0 || 1
  const t = (s - s0) / h
  const p1 = W[i]
  const p2 = W[i + 1]
  const p0 = i > 0 ? W[i - 1] : p1
  const p3 = i + 2 < n ? W[i + 2] : p2
  const m1 = i > 0 ? (p2 - p0) / Math.max(1e-6, s1 - S[i - 1]) : 0
  const m2 = i + 2 < n ? (p3 - p1) / Math.max(1e-6, S[i + 2] - s0) : 0
  const t2 = t * t
  const t3 = t2 * t
  const h00 = 2 * t3 - 3 * t2 + 1
  const h10 = t3 - 2 * t2 + t
  const h01 = -2 * t3 + 3 * t2
  const h11 = t3 - t2
  return h00 * p1 + h10 * h * m1 + h01 * p2 + h11 * h * m2
}

export interface BrushState {
  env: EnvelopeSpline
  /** 累计弧长（场景单位） */
  arc: number
  /** 平滑后的速度（场景单位/毫秒） */
  speed: number
  /** 上一采样点的方向（弧度） */
  angle: number
}

export function createBrushState(): BrushState {
  return { env: createEnvelope(), arc: 0, speed: 0, angle: Number.NaN }
}

export interface BrushStepInput {
  /** 与上一点的距离（场景单位） */
  dist: number
  /** 与上一点的时间差（毫秒） */
  dt: number
  /** 当前方向（弧度） */
  angle: number
  /** 真实压感（数位笔），鼠标为 null */
  pressure: number | null
  /** 铺毫强度 0–1 */
  strength: number
  /** 起笔藏锋距离（场景单位）：宽度从 0 在这段距离内涨满 */
  hideLength: number
}

/**
 * 单点包络：返回该采样点应写入 pressures 的笔宽系数。
 * 速度通道 → 铺毫/收锋；方向通道 → 曲率顿笔；再加起笔藏锋。
 */
export function stepBrush(st: BrushState, inp: BrushStepInput): number {
  const dt = Math.max(inp.dt, 0.5)
  const speed = inp.dist / dt
  st.speed = st.speed * 0.6 + speed * 0.4
  let turn = 0
  if (Number.isFinite(st.angle)) {
    let d = Math.abs(inp.angle - st.angle) % (Math.PI * 2)
    if (d > Math.PI) d = Math.PI * 2 - d
    turn = d
  }
  st.angle = inp.angle
  st.arc += inp.dist

  const speedTerm = clamp01(st.speed / SPEED_REF)
  let target =
    inp.pressure != null
      ? 0.42 + 0.95 * clamp(inp.pressure, 0.05, 1)
      : ENV_MAX - (ENV_MAX - ENV_MIN) * speedTerm
  // 转折顿笔：曲率 = 方向变化率 / 弧长，局部加宽 5–15%
  const kappa = inp.dist > 0.05 ? turn / inp.dist : 0
  target *= 1 + Math.min(TURN_BOOST_MAX, kappa * 0.5)

  pushEnvelope(st.env, st.arc, target)
  let w = envelopeAt(st.env, st.arc)
  // 起笔藏锋：宽度从 0 短距离涨满
  if (inp.hideLength > 0 && st.arc < inp.hideLength) w *= smoothstep(st.arc / inp.hideLength)
  // 强度 0 → 等宽
  w = 1 + (w - 1) * clamp01(inp.strength)
  return clamp(w, 0.02, 2.4)
}

/* -------------------------------- 毫毛束 -------------------------------- */

export interface BrushHair {
  /** 沿法线的位置（-1 内侧 .. 1 外侧） */
  u: number
  /** 留痕所需的墨量门槛 */
  tau: number
  /** 飞白缝隙的空间频率 */
  freq: number
  /** 缝隙相位 */
  phase: number
  /** 这根毫毛的带宽系数（0.7–1.25，制造疏密） */
  w: number
}

export function brushHairCount(seed: number, explicit?: number): number {
  if (explicit && explicit >= BRUSH_HAIRS_MIN) {
    return Math.min(BRUSH_HAIRS_MAX, Math.round(explicit))
  }
  return BRUSH_HAIRS_MIN + Math.round(hash01(seed * 0.0007 + 3.1) * (BRUSH_HAIRS_MAX - BRUSH_HAIRS_MIN))
}

/**
 * 毫毛属性：相邻毫毛共用一段低频噪声（cluster），所以干湿是「成片」的——
 * 掉墨时一整簇毫毛一起断，才会出现宽窄不一的飞白，而不是均匀噪点。
 */
export function brushHairs(seed: number, count: number): BrushHair[] {
  const out: BrushHair[] = []
  const n = Math.max(2, Math.min(BRUSH_HAIRS_MAX, count))
  for (let i = 0; i < n; i++) {
    const fine = hash01(seed + i * 3.77)
    const cluster = valueNoise1(i * 0.42 + seed * 0.0011 + 7.3)
    const phaseNoise = valueNoise1(i * 0.5 + seed * 0.0013 + 41)
    out.push({
      u: ((i + 0.5) / n) * 2 - 1 + (hash01(seed + i * 17.13) - 0.5) * (0.9 / n),
      tau: 0.06 + 1.0 * (0.58 * cluster + 0.42 * fine),
      freq: 0.04 + 0.07 * valueNoise1(i * 0.3 + seed * 0.0007 + 19),
      phase: phaseNoise * 100 + fine * 12,
      w: 0.72 + 0.5 * fine,
    })
  }
  return out
}

/** 每点法线 + 弧长（毫毛共用一份，避免重复计算） */
function frameOf(pts: Point[]) {
  const n = pts.length
  const nx = new Float64Array(n)
  const ny = new Float64Array(n)
  const arc = new Float64Array(n)
  let acc = 0
  for (let i = 0; i < n; i++) {
    const prev = pts[Math.max(0, i - 1)]
    const next = pts[Math.min(n - 1, i + 1)]
    let dx = next[0] - prev[0]
    let dy = next[1] - prev[1]
    const len = Math.hypot(dx, dy)
    if (len < 1e-6) {
      dx = 1
      dy = 0
    } else {
      dx /= len
      dy /= len
    }
    nx[i] = -dy
    ny[i] = dx
    if (i > 0) acc += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])
    arc[i] = acc
  }
  return { nx, ny, arc }
}

/**
 * 笔毫束分解：每根毫毛按「墨量 → 留痕 / 断开」得到若干段窄带。
 * 返回的多边形都在元素局部坐标下，逐个 fill 叠加即得到带飞白的毛笔笔迹。
 *
 * 墨量按「本点笔宽 / 名义笔宽」归一（refWidth = 元素的 strokeWidth），
 * 而不是按这一批点的最大值——这样书写中的尾部窗口与抬笔后的整条轮廓
 * 在同一处得到的干湿程度完全一致，中间帧与最终帧不会出现质感跳变。
 */
export function brushBands(
  pts: Point[],
  widths: number[],
  seed: number,
  explicitHairs?: number,
  refWidth?: number,
): Point[][] {
  const n = pts.length
  if (n < 2) return []
  const count = brushHairCount(seed, explicitHairs)
  const hairs = brushHairs(seed, count)
  let ref = refWidth && refWidth > 0 ? refWidth : 0
  if (!ref) {
    for (let i = 0; i < n; i++) if (widths[i] > ref) ref = widths[i]
    if (ref <= 0) return []
  }
  const { nx, ny, arc } = frameOf(pts)

  // 每个点的「墨量」：笔宽越足越湿，收锋/快笔处越枯
  const load = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    load[i] = clamp01((widths[i] / ref - 0.3) / 0.85)
  }

  const bands: Point[][] = []
  const flush = (run: number[], hair: BrushHair) => {
    if (run.length < 2) return
    const left: Point[] = []
    const right: Point[] = []
    for (let k = 0; k < run.length; k++) {
      const i = run[k]
      const half = widths[i] / 2
      // 单根毫毛的窄带半宽：按「相邻毫毛间距」给，再叠毫毛自己的粗细抖动，
      // 湿润时刚好铺满、干枯时相邻毫毛之间留出可见缝隙
      const bw = Math.max(0.12, (widths[i] / count) * 0.5 * hair.w)
      const off = hair.u * Math.max(0, half - bw)
      // 毛边：轮廓每点叠两级低频 fBm 位移（长波起伏 + 短波毛刺），幅度随笔宽与「枯 / 湿」走
      const amp = 0.3 + half * (0.07 + 0.22 * (1 - load[i])) + bw * 0.25
      const waveL = fbm1(arc[i] * hair.freq * 0.55 + hair.phase + 11, 2) * amp * 1.7
      const waveR = fbm1(arc[i] * hair.freq * 0.55 + hair.phase + 47, 2) * amp * 1.7
      const jitterL = fbm1(arc[i] * hair.freq * 2.6 + hair.phase + 73, 2) * amp * 0.55
      const jitterR = fbm1(arc[i] * hair.freq * 2.6 + hair.phase + 91, 2) * amp * 0.55
      const dl = off + bw + waveL + jitterL
      const dr = off - bw + waveR + jitterR
      left.push([pts[i][0] + nx[i] * dl, pts[i][1] + ny[i] * dl])
      right.push([pts[i][0] + nx[i] * dr, pts[i][1] + ny[i] * dr])
    }
    right.reverse()
    bands.push([...left, ...right])
  }

  for (const hair of hairs) {
    let run: number[] = []
    for (let i = 0; i < n; i++) {
      // 墨量 + 低频噪声决定这根毫毛此刻是否出墨（压力不足 → 成簇断开 → 飞白）
      const ink = 0.3 + 0.7 * load[i] + 0.3 * fbm1(arc[i] * hair.freq + hair.phase, 2)
      if (ink > hair.tau) {
        run.push(i)
      } else {
        flush(run, hair)
        run = []
      }
    }
    flush(run, hair)
  }
  return bands
}
