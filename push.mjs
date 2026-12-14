#!/usr/bin/env node
/**
 * eveng2_cli 导控 CLI —— 在电脑上把画面推到眼镜。
 *
 * 用法:
 *   node push.mjs text "HELLO" [--relay URL]
 *   node push.mjs image "BIG" [scale] [--w 288] [--h 144] [--relay URL]
 *   node push.mjs status [--relay URL]
 *   node push.mjs reset [--relay URL]
 *
 * 例子:
 *   node push.mjs image "HELLO" 6
 *   node push.mjs image "AB" 10 --w 288 --h 144
 *   node push.mjs text "12:30" --relay http://1.2.3.4:10100
 */

const args = process.argv.slice(2)

/** 解析 --key value 形式的参数 */
function takeFlag(flag, def) {
  const i = args.indexOf(flag)
  if (i < 0) return def
  const v = args[i + 1]
  args.splice(i, 2)
  return v
}

const relay = String(takeFlag('--relay', process.env.RT_RELAY ?? 'http://127.0.0.1:8088')).replace(/\/+$/, '')
const cmd = args.shift()

/**
 * 内置 5×7 点阵。
 * 位序:bit4 是最左像素。这个约定跟标准 5×7 字库一致,
 * 按 bit0 读会把 E 画成 Ǝ(L 画成 ┘),对称字母看不出来,踩过。
 */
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

/** 简易画布(0..15) */
function makeCanvas(w, h) {
  const px = new Uint8Array(w * h)
  const set = (x, y, v) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return
    const i = y * w + x
    const val = Math.max(0, Math.min(15, Math.round(v)))
    if (val > px[i]) px[i] = val
  }
  return {
    w,
    h,
    px,
    set,
    rect(x, y, rw, rh, v) {
      for (let yy = y; yy < y + rh; yy++) for (let xx = x; xx < x + rw; xx++) set(xx, yy, v)
    },
    glyph(ch, x, y, v, scale = 1) {
      const rows = FONT[ch] ?? FONT['?']
      for (let ry = 0; ry < 7; ry++) {
        const bits = rows[ry]
        for (let rx = 0; rx < 5; rx++) {
          if ((bits >> (4 - rx)) & 1) {
            for (let sy = 0; sy < scale; sy++)
              for (let sx = 0; sx < scale; sx++) set(x + rx * scale + sx, y + ry * scale + sy, v)
          }
        }
      }
    },
    text(s, x, y, v, scale = 1) {
      let cx = x
      for (const ch of String(s).toUpperCase()) {
        this.glyph(ch, cx, y, v, scale)
        cx += 6 * scale
      }
      return cx - x
    },
    measure(s, scale = 1) {
      const n = [...String(s)].length
      return n === 0 ? 0 : n * 6 * scale - scale
    },
    toBase64() {
      return Buffer.from(px).toString('base64')
    },
  }
}

/** 认证头。中继设了 RT_TOKEN 时必须带。 */
const TOKEN = process.env.RT_TOKEN ?? ''
const authHeaders = TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}

async function push(payload) {
  const r = await fetch(`${relay}/push`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders },
    body: JSON.stringify(payload),
  })
  const t = await r.text()
  console.log(`${r.ok ? 'ok' : 'FAIL'} ${t}`)
  return r.ok
}

async function main() {
  if (!cmd) {
    console.log(`eveng2_cli push
  用法:
    node push.mjs text "HELLO" [--relay URL]
    node push.mjs image "BIG" [scale=4] [--w 288] [--h 144] [--relay URL]
    node push.mjs code "log('hi')" [--relay URL]    需要中继带 --allow-code
    node push.mjs status [--relay URL]
    node push.mjs reset  [--relay URL]

  默认中继: http://127.0.0.1:8088 (可用环境变量 RT_RELAY 覆盖)
  认证:     中继设了 RT_TOKEN 时,这里也要设同样的 RT_TOKEN`)
    process.exit(0)
  }

  if (cmd === 'status') {
    const r = await fetch(`${relay}/status`)
    console.log(JSON.stringify(await r.json(), null, 2))
    return
  }

  if (cmd === 'reset') {
    const r = await fetch(`${relay}/reset`, { method: 'POST', headers: { ...authHeaders } })
    console.log(JSON.stringify(await r.json()))
    return
  }

  if (cmd === 'text') {
    const content = args[0] ?? 'HELLO'
    await push({ kind: 'text', content, brightness: 4 })
    return
  }

  if (cmd === 'image') {
    const label = args[0] ?? 'HELLO'
    const scale = Number(args[1] ?? 4)
    const w = Number(takeFlag('--w', 288))
    const h = Number(takeFlag('--h', 144))

    if (w < 20 || w > 288 || h < 20 || h > 144) {
      console.error('尺寸必须在 20..288 × 20..144 之间(真机实测上限)')
      process.exit(1)
    }

    const c = makeCanvas(w, h)
    // 边框:避免整块全黑(某些固件对全黑块处理不正常),也给内容一个参照
    c.rect(0, 0, w, 2, 1)
    c.rect(0, h - 2, w, 2, 1)
    c.rect(0, 0, 2, h, 1)
    c.rect(w - 2, 0, 2, h, 1)

    const tw = c.measure(label, scale)
    const th = 7 * scale
    const tx = Math.max(4, Math.floor((w - tw) / 2))
    const ty = Math.max(4, Math.floor((h - th) / 2))
    c.text(label, tx, ty, 1, scale)

    await push({ kind: 'image', data: c.toBase64(), w, h })
    return
  }

  if (cmd === 'code') {
    const code = args[0]
    if (!code) {
      console.error('code 需要一段 JS 字符串')
      process.exit(1)
    }
    // 中继默认拒绝 code,必须用 --allow-code 启动才生效
    await push({ kind: 'code', code })
    return
  }

  console.error('未知命令: ' + cmd)
  process.exit(1)
}

main().catch((e) => {
  console.error(String(e))
  process.exit(1)
})
