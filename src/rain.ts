/**
 * 数字雨。
 *
 * 一列一个"雨滴",头部最亮、拖尾按距离衰减。每帧整体下移一行,
 * 头部随机换字符,于是看起来像在滚动。
 *
 * 为什么用 16 级灰度而不是纯黑白:
 *   真机实测灰度完整可用不压缩,拖尾用 15/11/7/4/2 五档衰减,
 *   比纯二值看起来顺得多,而且一眼能看出哪些是新字符。
 */

// --- 依赖 canvas.ts 里的东西,由调用方注入,方便单独跑 ---
export const RAIN_CHARSET = '01'

export interface RainColumn {
  /** 头部当前所在行(浮点,方便调速度) */
  y: number
  /** 下落速度(行/秒) */
  speed: number
  /** 拖尾长度(行) */
  len: number
  /** 这一列当前的字符,索引即行号 */
  chars: string[]
  /** 头部停留时偶尔闪一下用 */
  spark: number
}

/** 拖尾每一级的亮度:头部 → 尾部 */
const TRAIL: number[] = [15, 13, 11, 9, 7, 5, 4, 3, 2, 1]

/**
 * 数字雨状态机。
 *
 * @param cols 列数(按字符宽度算)
 * @param rows 行数(按字符高度算)
 */
export class DigitalRain {
  readonly cols: number
  readonly rows: number
  columns: RainColumn[] = []

  constructor(cols: number, rows: number) {
    this.cols = cols
    this.rows = rows
    for (let i = 0; i < cols; i++) {
      this.columns.push(this.spawn(i, true))
    }
  }

  /** 造一列。initial=true 时分散在屏幕各处,避免一开始整齐划一 */
  private spawn(_i: number, initial = false): RainColumn {
    const len = 4 + Math.floor(Math.random() * 7)
    return {
      y: initial ? Math.random() * (this.rows + 10) - 10 : -Math.random() * 8 - 2,
      speed: 6 + Math.random() * 12,
      len,
      chars: Array.from({ length: len }, () =>
        RAIN_CHARSET[Math.floor(Math.random() * RAIN_CHARSET.length)],
      ),
      spark: 0,
    }
  }

  /** 推进 dt 秒 */
  step(dt: number): void {
    for (let i = 0; i < this.columns.length; i++) {
      const c = this.columns[i]
      c.y += c.speed * dt

      // 头部偶尔换字符,让它看起来在"跳"
      if (Math.random() < 0.35) {
        const k = Math.floor(Math.random() * c.chars.length)
        c.chars[k] = RAIN_CHARSET[Math.floor(Math.random() * RAIN_CHARSET.length)]
      }

      // 头部偶尔闪白
      if (Math.random() < 0.08) c.spark = 1
      c.spark *= 0.85

      // 整列落出屏幕后重新从顶部来
      if (c.y - c.len > this.rows) {
        this.columns[i] = this.spawn(i)
      }
    }
  }

  /**
   * 把当前状态画到画布上。
   *
   * @param drawChar (字符, 列, 行, 亮度) => void
   */
  paint(
    drawChar: (ch: string, col: number, row: number, brightness: number) => void,
  ): void {
    for (let i = 0; i < this.columns.length; i++) {
      const c = this.columns[i]
      const headRow = Math.floor(c.y)

      for (let k = 0; k < c.len; k++) {
        const row = headRow - k
        if (row < 0 || row >= this.rows) continue

        // 头部用最高亮,往后按 TRAIL 衰减;超出表长就取最暗
        let b = k === 0 ? 15 : TRAIL[Math.min(k, TRAIL.length - 1)]
        // 头部闪烁时更亮
        if (k === 0 && c.spark > 0.3) b = 15
        if (b <= 0) continue

        const ch = c.chars[k % c.chars.length] ?? RAIN_CHARSET[0]
        drawChar(ch, i, row, b)
      }
    }
  }
}

/**
 * 把数字雨渲染进 Gray4Canvas。
 *
 * 字符格按 scale 放大:5×7 点阵 × scale。
 * 576 宽放 5px 字符 → 每行约 96 列;留边距后取 88 列。
 */
export function renderRain(
  rain: DigitalRain,
  canvas: {
    w: number
    h: number
    glyph(ch: string, x: number, y: number, v: number, scale?: number): void
    rect(x: number, y: number, w: number, h: number, v: number): void
  },
  opts: { scale?: number; padding?: number; border?: boolean; borderBrightness?: number } = {},
): void {
  const scale = opts.scale ?? 1
  const pad = opts.padding ?? 4
  const cellW = 6 * scale
  const cellH = 8 * scale

  canvas.rect(0, 0, canvas.w, canvas.h, 0)

  if (opts.border) {
    const b = opts.borderBrightness ?? 1
    canvas.rect(0, 0, canvas.w, 2, b)
    canvas.rect(0, canvas.h - 2, canvas.w, 2, b)
    canvas.rect(0, 0, 2, canvas.h, b)
    canvas.rect(canvas.w - 2, 0, 2, canvas.h, b)
  }

  rain.paint((ch, col, row, brightness) => {
    const x = pad + col * cellW
    const y = pad + row * cellH
    if (x + 5 * scale > canvas.w || y + 7 * scale > canvas.h) return
    canvas.glyph(ch, x, y, brightness, scale)
  })
}

/** 根据画布尺寸算出能放多少列多少行 */
export function rainGrid(
  w: number,
  h: number,
  scale = 1,
  padding = 4,
): { cols: number; rows: number } {
  const cellW = 6 * scale
  const cellH = 8 * scale
  const cols = Math.max(1, Math.floor((w - padding * 2 + scale) / cellW))
  const rows = Math.max(1, Math.floor((h - padding * 2 + scale) / cellH))
  return { cols, rows }
}
