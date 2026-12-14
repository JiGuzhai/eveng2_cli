/**
 * 演示:不用眼镜,在浏览器里看渲染效果。
 *
 * 关键点:这里的分块算法、脏检查、灰度映射和 src/flush.ts、src/canvas.ts
 * 是同一套逻辑。演示页为了能在纯浏览器里跑(不带 TypeScript 编译和设备连接),
 * 把核心部分复刻成 JS,行为保持一致。
 *
 * 右上的四块指示器实时反映「这一次 flush 推了哪几块」——
 * 这是套件最核心的价值,让它可见。
 */

const W = 576
const H = 288

const canvas = document.getElementById('screen')
const ctx = canvas.getContext('2d')
const frameEl = document.getElementById('frame')
const tabsEl = document.getElementById('tabs')
const noteEl = document.getElementById('note')

const mPushed = document.getElementById('m-pushed')
const mSkipped = document.getElementById('m-skipped')
const mMs = document.getElementById('m-ms')
const mFrames = document.getElementById('m-frames')

const blockEls = new Map()
for (const el of document.querySelectorAll('.blk')) {
  blockEls.set(Number(el.dataset.id), el)
}

/* ============================================================
   画布(与 src/canvas.ts 同款)
   ============================================================ */

/** 5×7 点阵。位序 bit4 = 最左像素。 */
const FONT = {
  ' ': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
  '!': [0x04, 0x04, 0x04, 0x04, 0x00, 0x00, 0x04],
  '-': [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
  '.': [0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x0c],
  ':': [0x00, 0x0c, 0x0c, 0x00, 0x0c, 0x0c, 0x00],
  '/': [0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x00],
  '?': [0x0e, 0x11, 0x01, 0x02, 0x04, 0x00, 0x04],
  0: [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  1: [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  2: [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f],
  3: [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e],
  4: [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  5: [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  6: [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  7: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  8: [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  9: [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  C: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  D: [0x1c, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1c],
  E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  F: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  G: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
  H: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  I: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  J: [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0c],
  K: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  L: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  M: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  N: [0x11, 0x11, 0x19, 0x15, 0x13, 0x11, 0x11],
  O: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  P: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  S: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
  T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  U: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
  X: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  Y: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
  Z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
}

class Canvas {
  constructor(w, h) {
    this.w = w
    this.h = h
    this.px = new Uint8Array(w * h)
  }
  clear() {
    this.px.fill(0)
  }
  set(x, y, v) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return
    const i = y * this.w + x
    const val = Math.max(0, Math.min(15, Math.round(v)))
    if (val > this.px[i]) this.px[i] = val
  }
  rect(x, y, w, h, v) {
    for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) this.set(xx, yy, v)
  }
  glyph(ch, x, y, v, scale = 1) {
    const rows = FONT[ch] ?? FONT['?']
    for (let ry = 0; ry < 7; ry++) {
      const bits = rows[ry]
      for (let rx = 0; rx < 5; rx++) {
        if ((bits >> (4 - rx)) & 1) {
          for (let sy = 0; sy < scale; sy++)
            for (let sx = 0; sx < scale; sx++) this.set(x + rx * scale + sx, y + ry * scale + sy, v)
        }
      }
    }
  }
  text(s, x, y, v, scale = 1) {
    let cx = x
    for (const ch of String(s).toUpperCase()) {
      this.glyph(ch, cx, y, v, scale)
      cx += 6 * scale
    }
    return cx - x
  }
  measure(s, scale = 1) {
    const n = [...String(s)].length
    return n === 0 ? 0 : n * 6 * scale - scale
  }
  /** 外边框,同时避免整块全黑 */
  frame(v = 1) {
    this.rect(0, 0, this.w, 2, v)
    this.rect(0, this.h - 2, this.w, 2, v)
    this.rect(0, 0, 2, this.h, v)
    this.rect(this.w - 2, 0, 2, this.h, v)
  }
}

/* ============================================================
   分块(与 src/flush.ts 同款)
   ============================================================ */

const BLOCKS = [
  { id: 11, x: 0, y: 0, w: 288, h: 144 },
  { id: 12, x: 288, y: 0, w: 288, h: 144 },
  { id: 13, x: 0, y: 144, w: 288, h: 144 },
  { id: 14, x: 288, y: 144, w: 288, h: 144 },
]

const lastHash = new Map()

function fnv1a(a) {
  let h = 0x811c9dc5
  for (let i = 0; i < a.length; i++) {
    h ^= a[i]
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** 模拟一次 flush:算出哪几块要推 */
function flush(cv) {
  const t0 = performance.now()
  let pushed = 0
  let skipped = 0

  for (const b of BLOCKS) {
    const tile = new Uint8Array(b.w * b.h)
    for (let y = 0; y < b.h; y++) {
      const sy = b.y + y
      if (sy >= cv.h) break
      for (let x = 0; x < b.w; x++) tile[y * b.w + x] = cv.px[sy * cv.w + b.x + x]
    }
    const h = fnv1a(tile)
    const el = blockEls.get(b.id)
    if (lastHash.get(b.id) === h) {
      skipped++
      if (el) el.dataset.s = 'skip'
    } else {
      lastHash.set(b.id, h)
      pushed++
      if (el) el.dataset.s = 'pushed'
    }
  }

  const ms = performance.now() - t0
  return { pushed, skipped, ms }
}

/* ============================================================
   渲染到屏幕(单色绿)
   ============================================================ */

const img = ctx.createImageData(W, H)

function present(cv) {
  const d = img.data
  for (let i = 0; i < W * H; i++) {
    const t = cv.px[i] / 15
    d[i * 4] = 0
    d[i * 4 + 1] = Math.round(255 * t)
    d[i * 4 + 2] = Math.round(80 * t)
    d[i * 4 + 3] = 255
  }
  ctx.putImageData(img, 0, 0)
}

/* ============================================================
   演示内容
   ============================================================ */

let frames = 0

function updateMetrics(r) {
  frames++
  mPushed.textContent = String(r.pushed)
  mSkipped.textContent = String(r.skipped)
  mMs.textContent = `${r.ms.toFixed(1)} ms`
  mFrames.textContent = String(frames)
}

/** 1. 灰度阶梯 */
function demoGradient(t) {
  const c = new Canvas(W, H)
  const bw = Math.floor(W / 16)
  const wave = Math.floor((Math.sin(t / 900) + 1) * 0.5 * 6)
  for (let i = 0; i < 16; i++) {
    c.rect(i * bw, 0, bw, H - 26, Math.max(0, Math.min(15, i + wave - 3)))
  }
  for (let i = 0; i < 16; i++) {
    const lab = String(i)
    const tw = c.measure(lab, 2)
    c.text(lab, i * bw + Math.max(0, (bw - tw) / 2), H - 22, 15, 2)
  }
  return c
}

/** 2. 文字排版:同一句在三种字号下 */
function demoType(t) {
  const c = new Canvas(W, H)
  c.frame(1)
  const rows = [
    { s: 'TRANSLATE', scale: 8, y: 24 },
    { s: 'LIVE CAPTION', scale: 4, y: 96 },
    { s: 'live caption', scale: 2, y: 140 },
  ]
  for (const r of rows) {
    const tw = c.measure(r.s, r.scale)
    c.text(r.s, Math.floor((W - tw) / 2), r.y, 2, r.scale)
  }
  // 一条随时间移动的光标
  const cx = 40 + Math.floor(((t / 12) % (W - 80)))
  c.rect(cx, H - 40, 4, 20, 4)
  return c
}

/** 3. 分块渲染:只在右下角动 */
function demoBlocks(t) {
  const c = new Canvas(W, H)
  c.frame(1)
  // 四个块各画边框和编号(静态部分)
  for (const b of BLOCKS) {
    c.rect(b.x + 6, b.y + 6, b.w - 12, 2, 1)
    c.rect(b.x + 6, b.y + 6, 2, b.h - 12, 1)
    const label = String(b.id)
    c.text(label, b.x + 16, b.y + 16, 1, 2)
  }
  // 只有右下块有一个方块在动
  const phase = (Math.sin(t / 400) + 1) * 0.5
  const bx = 288 + 40 + Math.floor(phase * 200)
  const by = 144 + 60
  c.rect(bx, by, 24, 24, 4)
  return c
}

/** 4. 频谱(模拟) */
function demoSpectrum(t) {
  const c = new Canvas(W, H)
  c.frame(1)
  const mid = Math.floor(H / 2)
  c.rect(2, mid - 1, W - 4, 2, 1)

  const peaks = 32
  const bw = Math.floor((W - 24) / peaks)
  for (let k = 0; k < peaks; k++) {
    // 几个正弦叠加,模拟音频
    const v =
      Math.abs(Math.sin(t / 260 + k * 0.34)) * 0.5 +
      Math.abs(Math.sin(t / 130 + k * 0.61)) * 0.3 +
      Math.abs(Math.sin(t / 700 + k * 0.13)) * 0.2
    const bh = Math.floor(v * (mid - 16))
    if (bh < 1) continue
    const x = 12 + k * bw
    const val = Math.max(1, Math.min(4, Math.round(v * 4) + 1))
    c.rect(x, mid - bh, bw - 2, bh, val)
    c.rect(x, mid + 1, bw - 2, bh, val)
  }
  return c
}

/* ------------------------------------------------------------
   数字雨(与 src/rain.ts 同一套算法)
   ------------------------------------------------------------ */

/** 拖尾每级亮度:头部最亮,往后衰减 */
const TRAIL = [15, 13, 11, 9, 7, 5, 4, 3, 2, 1]

/** 造一列雨 */
function makeColumn(rows, initial) {
  const len = 4 + Math.floor(Math.random() * 7)
  return {
    y: initial ? Math.random() * (rows + 10) - 10 : -Math.random() * 8 - 2,
    speed: 6 + Math.random() * 12,
    len,
    chars: Array.from({ length: len }, () => (Math.random() < 0.5 ? '0' : '1')),
    spark: 0,
  }
}

const RAIN_SCALE = 1
const RAIN_PAD = 4
const rainCellW = 6 * RAIN_SCALE
const rainCellH = 8 * RAIN_SCALE
const rainCols = Math.max(1, Math.floor((W - RAIN_PAD * 2 + RAIN_SCALE) / rainCellW))
const rainRows = Math.max(1, Math.floor((H - RAIN_PAD * 2 + RAIN_SCALE) / rainCellH))

let rainColumns = Array.from({ length: rainCols }, () => makeColumn(rainRows, true))
let rainLast = 0

/** 5. 数字雨 */
function demoRain(t) {
  const c = new Canvas(W, H)
  c.frame(1)

  // 按真实时间推进,不依赖帧率
  const dt = rainLast ? Math.min(0.1, (t - rainLast) / 1000) : 0.016
  rainLast = t

  for (let i = 0; i < rainColumns.length; i++) {
    const col = rainColumns[i]
    col.y += col.speed * dt

    // 随机换字符,看起来像在滚动
    if (Math.random() < 0.35) {
      const k = Math.floor(Math.random() * col.chars.length)
      col.chars[k] = Math.random() < 0.5 ? '0' : '1'
    }
    // 头部偶尔闪一下
    if (Math.random() < 0.08) col.spark = 1
    col.spark *= 0.85

    // 整列落出屏幕后从顶部重来
    if (col.y - col.len > rainRows) {
      rainColumns[i] = makeColumn(rainRows, false)
      continue
    }

    const headRow = Math.floor(col.y)
    for (let k = 0; k < col.len; k++) {
      const row = headRow - k
      if (row < 0 || row >= rainRows) continue
      let b = k === 0 ? 15 : TRAIL[Math.min(k, TRAIL.length - 1)]
      if (k === 0 && col.spark > 0.3) b = 15
      if (b <= 0) continue
      const ch = col.chars[k % col.chars.length]
      const x = RAIN_PAD + i * rainCellW
      const y = RAIN_PAD + row * rainCellH
      if (x + 5 * RAIN_SCALE > W || y + 7 * RAIN_SCALE > H) continue
      c.glyph(ch, x, y, b, RAIN_SCALE)
    }
  }

  return c
}

/* ============================================================
   切换与循环
   ============================================================ */

const demos = [
  {
    id: 'rain',
    name: '数字雨',
    note: '01 字符流带拖尾。头部最亮，往后按 15→13→11→9→7→5 逐级衰减。真机 16 级灰度完整可用，拖尾才显得顺。',
    draw: demoRain,
    fps: 14,
  },
  {
    id: 'type',
    name: '文字排版',
    note: '文本容器的字号是固件写死的。用图像容器自己画，字号随便定——这里 8 倍和 2 倍是同一个字库。',
    draw: demoType,
    fps: 12,
  },
  {
    id: 'blocks',
    name: '分块渲染',
    note: '只有右下块在变。其余三块内容没变，flush 直接跳过——右侧指示器会实时反映。',
    draw: demoBlocks,
    fps: 10,
    grid: true,
  },
  {
    id: 'spectrum',
    name: '音频频谱',
    note: '眼镜麦克风通过 onEvenHubEvent 送来 PCM（约 18-20 Hz），做频谱后上下对称绘制。',
    draw: demoSpectrum,
    fps: 12,
  },
  {
    id: 'gradient',
    name: '16 级灰度',
    note: '真机实测 16 级灰度完整可用，不压缩。这里每列一个灰度值，亮度线性。',
    draw: demoGradient,
    fps: 8,
  },
]

let current = 0
let rafId = 0
let lastDraw = 0

function stop() {
  if (rafId) cancelAnimationFrame(rafId)
  rafId = 0
}

function loop(now) {
  const d = demos[current]
  const interval = 1000 / d.fps
  if (now - lastDraw >= interval) {
    lastDraw = now
    const cv = d.draw(now)
    present(cv)
    updateMetrics(flush(cv))
  }
  rafId = requestAnimationFrame(loop)
}

/* ============================================================
   切换与启动
   ============================================================ */

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** 切到第 i 个演示。reduceMotion 时只画一帧静态。 */
function select(i) {
  stop()
  current = i
  const d = demos[i]

  lastHash.clear()
  frames = 0
  frameEl.dataset.grid = d.grid ? 'on' : 'off'
  noteEl.textContent = d.note

  for (const btn of tabsEl.querySelectorAll('button')) {
    btn.setAttribute('aria-selected', String(Number(btn.dataset.i) === i))
  }

  if (reduceMotion) {
    const cv = d.draw(0)
    present(cv)
    updateMetrics(flush(cv))
    return
  }

  lastDraw = 0
  rafId = requestAnimationFrame(loop)
}

for (let i = 0; i < demos.length; i++) {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.textContent = demos[i].name
  btn.dataset.i = String(i)
  btn.setAttribute('role', 'tab')
  btn.addEventListener('click', () => select(i))
  tabsEl.appendChild(btn)
}

select(0)
