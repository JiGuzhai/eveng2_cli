/**
 * 分块增量更新器。
 *
 * 核心思路:
 *   眼镜分 4 块(2×2),每块一次 updateImageRawData 要 ~120ms。
 *   全推 = 480ms;只推变化的块能省下大部分。
 *
 * 三层优化,按收益排序:
 *   1) 块级脏检查 —— 某块和上一帧完全一样就跳过。静态界面收益最大。
 *   2) 块级哈希 —— 避免逐像素比较,几百字节比较是纳秒级。
 *   3) 可选的时间合并 —— 高频率调用时把多次更新合并成一次,
 *      只推最终状态(对打字机、滚动这类场景有用)。
 *
 * 已知硬件事实(真机实测):
 *   - 每块 288×144,灰度 0..15,一次 updateImageRawData ≈ 120ms,波动 ±5ms
 *   - 每块之间不需要 sleep,连续推不会崩(之前崩是因为 imageSizeInvalid)
 *   - 4 块全推 479ms,严格线性
 */

export interface Block {
  /** 容器 ID */
  id: number
  /** 容器名 */
  name: string
  /** 容器左上角坐标 */
  x: number
  y: number
  w: number
  h: number
}

/** 标准 2×2 四块布局 */
export const LAYOUT_2x2: Block[] = [
  { id: 11, name: 'b11', x: 0, y: 0, w: 288, h: 144 },
  { id: 12, name: 'b12', x: 288, y: 0, w: 288, h: 144 },
  { id: 13, name: 'b13', x: 0, y: 144, w: 288, h: 144 },
  { id: 14, name: 'b14', x: 288, y: 144, w: 288, h: 144 },
]

/** 单块布局(只占左上角 1/4) */
export const LAYOUT_SINGLE: Block[] = [
  { id: 2, name: 'img', x: 0, y: 0, w: 288, h: 144 },
]

/** 上一帧每块的哈希,用来跳过没变的块 */
const lastHash = new Map<number, number>()

/** 统计:累计推了多少次、跳过多少次 */
export const stats = {
  pushed: 0,
  skipped: 0,
  frames: 0,
  reset() {
    this.pushed = 0
    this.skipped = 0
    this.frames = 0
  },
}

/**
 * FNV-1a 32 位哈希。
 * 用来快速判断两块像素是否一样 —— 比逐字节比较快,且足够可靠
 * (碰撞概率 1/2^32,对"这帧要不要推"这个判断完全够)。
 */
function fnv1a(data: Uint8Array | number[]): number {
  let h = 0x811c9dc5
  for (let i = 0; i < data.length; i++) {
    h ^= data[i]
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** SDK updateImageRawData 需要的最小接口 */
interface RawDataBridge {
  updateImageRawData(data: unknown): Promise<unknown>
}

/**
 * 把整幅画布切成块,增量推给眼镜。
 *
 * @param bridge  SDK bridge
 * @param full    整幅画布的像素(宽 W 高 H,灰度 0..15)
 * @param W       整幅宽
 * @param H       整幅高
 * @param blocks  块布局
 * @param opts.force 强制全推(忽略脏检查)
 * @returns 实际推了几块、跳了几块、耗时
 */
export async function flushDirty(
  bridge: RawDataBridge,
  full: Uint8Array | number[],
  W: number,
  H: number,
  blocks: Block[] = LAYOUT_2x2,
  opts: { force?: boolean } = {},
): Promise<{ pushed: number; skipped: number; ms: number }> {
  const t0 = performance.now()
  let pushed = 0
  let skipped = 0

  for (const b of blocks) {
    // 从整幅画布里裁出这一块
    const tile = new Uint8Array(b.w * b.h)
    for (let y = 0; y < b.h; y++) {
      const sy = b.y + y
      if (sy >= H) break
      const rowStart = sy * W + b.x
      const n = Math.min(b.w, W - b.x)
      for (let x = 0; x < n; x++) {
        tile[y * b.w + x] = full[rowStart + x]
      }
    }

    // 脏检查
    const hash = fnv1a(tile)
    if (!opts.force && lastHash.get(b.id) === hash) {
      skipped++
      continue
    }

    const res = await bridge.updateImageRawData({
      containerID: b.id,
      containerName: b.name,
      imageData: Array.from(tile),
    })

    if (res === 'success') {
      lastHash.set(b.id, hash)
      pushed++
    }
  }

  stats.pushed += pushed
  stats.skipped += skipped
  stats.frames++

  return { pushed, skipped, ms: performance.now() - t0 }
}

/** 清空脏检查状态(重建页面后必须调,否则会误判为"没变") */
export function resetDirty() {
  lastHash.clear()
}

/**
 * 时间合并器:高频调用时只保留最后一次。
 *
 * 典型场景:打字机效果每 30ms 更新一次画布,但眼镜 120ms 才能推一块。
 * 不合并 = 请求积压;合并 = 始终推最新状态。
 */
export class Coalescer {
  private pending: (() => Promise<unknown>) | null = null
  private running = false

  /** 提交一次更新。如果正在跑,只记住最后一次。 */
  submit(task: () => Promise<unknown>) {
    this.pending = task
    if (!this.running) void this.drain()
  }

  private async drain() {
    this.running = true
    while (this.pending) {
      const t = this.pending
      this.pending = null
      try {
        await t()
      } catch {
        /* 单次失败不影响后续 */
      }
    }
    this.running = false
  }
}
