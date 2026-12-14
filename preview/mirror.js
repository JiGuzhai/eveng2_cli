/**
 * 镜像预览:把「理论上眼镜上应该显示的东西」画出来。
 *
 * 数据来源:插件每次推图后 POST /mirror 上报画面,这里轮询重放。
 *
 * 为什么不做手机截图:手机截图拿到的是手机页面,不是眼镜画面。
 * 上报的是「我们让眼镜显示的内容」,重放出来才是真机应该看到的样子。
 */

const canvas = document.getElementById('screen')
const ctx = canvas.getContext('2d')
const connEl = document.getElementById('conn')
const blocksEl = document.getElementById('blocks')

const W = 576
const H = 288

/** 4 块布局,与 src/device.ts 的 LAYOUT_2x2 一致 */
const BLOCKS = [
  { id: 11, x: 0, y: 0, w: 288, h: 144 },
  { id: 12, x: 288, y: 0, w: 288, h: 144 },
  { id: 13, x: 0, y: 144, w: 288, h: 144 },
  { id: 14, x: 288, y: 144, w: 288, h: 144 },
]

/** 中继地址:?relay= 优先,否则同源 */
const params = new URLSearchParams(location.search)
const relay = (params.get('relay') ?? location.origin).replace(/\/+$/, '')

const blockPixels = new Map()
const screen = new Uint8Array(W * H)

/* ---------------- 渲染 ---------------- */

function render() {
  const img = ctx.createImageData(W, H)
  const d = img.data
  for (let i = 0; i < W * H; i++) {
    // 真机是单色绿 MicroLED,亮度与灰度值线性
    const t = screen[i] / 15
    d[i * 4] = 0
    d[i * 4 + 1] = Math.round(255 * t)
    d[i * 4 + 2] = Math.round(80 * t)
    d[i * 4 + 3] = 255
  }
  ctx.putImageData(img, 0, 0)
}

function blit(blockId) {
  const b = BLOCKS.find((x) => x.id === blockId)
  const px = blockPixels.get(blockId)
  if (!b || !px) return
  for (let y = 0; y < b.h; y++) {
    const sy = b.y + y
    if (sy >= H) break
    for (let x = 0; x < b.w; x++) {
      const sx = b.x + x
      if (sx >= W) break
      screen[sy * W + sx] = px[y * b.w + x]
    }
  }
}

/* ---------------- 块状态 ---------------- */

const stateEls = new Map()
for (const el of blocksEl.querySelectorAll('.blk')) {
  const id = Number(el.dataset.id)
  if (id) stateEls.set(id, el)
}

const LABELS = { pushed: '已推', skip: '未变', fail: '失败', idle: '—' }

function setBlockState(id, state) {
  const el = stateEls.get(id)
  if (!el) return
  el.dataset.s = state
  const s = el.querySelector('.s')
  if (s) s.textContent = LABELS[state] ?? '—'
}

function setConn(state, text) {
  connEl.dataset.state = state
  connEl.textContent = text
}

/* ---------------- 轮询 ---------------- */

let lastSeq = -1

function base64ToBytes(b64) {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function applyFrame(f) {
  if (!f) return

  // 整幅优先
  if (typeof f.full === 'string') {
    const raw = base64ToBytes(f.full)
    if (raw.length === W * H) {
      screen.set(raw)
      render()
    } else if (raw.length === 288 * 144) {
      // 单块尺寸:贴到左上
      screen.fill(0)
      for (let y = 0; y < 144; y++) {
        for (let x = 0; x < 288; x++) screen[y * W + x] = raw[y * 288 + x]
      }
      render()
    }
  } else if (f.blocks) {
    let touched = false
    for (const [k, b64] of Object.entries(f.blocks)) {
      const id = Number(k)
      const bytes = base64ToBytes(b64)
      blockPixels.set(id, bytes)
      blit(id)
      touched = true
    }
    if (touched) render()
  }

  if (f.states) {
    for (const [k, s] of Object.entries(f.states)) {
      const id = Number(k)
      const st =
        s === 'success' || s === 'pushed'
          ? 'pushed'
          : s === 'skip'
            ? 'skip'
            : s === 'fail'
              ? 'fail'
              : 'idle'
      setBlockState(id, st)
    }
  }
}

async function loop() {
  for (;;) {
    try {
      const r = await fetch(`${relay}/mirror`, { cache: 'no-store' })
      if (!r.ok) throw new Error(String(r.status))
      const data = await r.json()
      setConn('live', `已连接 · seq ${data.seq ?? 0}`)
      if (data.seq !== lastSeq) {
        lastSeq = data.seq
        applyFrame(data.frame)
      }
      await new Promise((res) => setTimeout(res, 250))
    } catch {
      setConn('down', '未连接 · 重试中')
      await new Promise((res) => setTimeout(res, 1500))
    }
  }
}

render()
setConn('down', '未连接')
loop()
