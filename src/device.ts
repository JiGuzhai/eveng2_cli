/**
 * G2 设备封装。
 *
 * 把 Even Hub SDK 的那套 create/rebuild/update 包成更顺手的接口,
 * 并且内置分块脏检查 —— 这层是 eveng2_cli 的核心。
 *
 * 设计取舍:
 *   - 不引入状态管理库,只用闭包里的游标。眼镜只有一个,状态简单。
 *   - 所有更新默认走脏检查。想强制全推传 force。
 *   - 每块一次 updateImageRawData 约 120ms(真机实测,波动 ±5ms),
 *     4 块约 480ms。所以「少推一块」比「优化单块」收益大得多。
 */

import {
  waitForEvenAppBridge,
  CreateStartUpPageContainer,
  TextContainerProperty,
  TextContainerUpgrade,
  ImageContainerProperty,
  ImageRawDataUpdate,
  type EvenAppBridge,
} from '@evenrealities/even_hub_sdk'

import { Gray4Canvas } from './canvas.js'
import type { Block } from './flush.js'

/** 标准 2×2 四块布局,正好铺满 576×288 */
export const LAYOUT_2x2: Block[] = [
  { id: 11, name: 'b11', x: 0, y: 0, w: 288, h: 144 },
  { id: 12, name: 'b12', x: 288, y: 0, w: 288, h: 144 },
  { id: 13, name: 'b13', x: 0, y: 144, w: 288, h: 144 },
  { id: 14, name: 'b14', x: 288, y: 144, w: 288, h: 144 },
]

/** 单块布局:只占左上 1/4,帧率最高 */
export const LAYOUT_SINGLE: Block[] = [{ id: 2, name: 'img', x: 0, y: 0, w: 288, h: 144 }]

/** 全屏尺寸 */
export const SCREEN_W = 576
export const SCREEN_H = 288

/** 推进度回调:方便外面做 UI 或日志 */
export interface FlushResult {
  /** 实际推上去的块数 */
  pushed: number
  /** 因为没变而跳过的块数 */
  skipped: number
  /** 推送失败的块 */
  failed: number[]
  /** 耗时毫秒 */
  ms: number
}

/** 极简 FNV-1a,用来判断块内容是否变化 */
function fnv1a(data: Uint8Array): number {
  let h = 0x811c9dc5
  for (let i = 0; i < data.length; i++) {
    h ^= data[i]
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/**
 * 一台 G2 眼镜。
 *
 * 用法:
 * ```ts
 * const g2 = await G2Device.connect({ layout: LAYOUT_2x2 })
 * const canvas = new Gray4Canvas(576, 288)
 * // ... 画东西 ...
 * await g2.flush(canvas)   // 只推变化的块
 * ```
 */
export class G2Device {
  private bridge: EvenAppBridge
  private blocks: Block[]
  /** 每块上次推上去时的哈希;空 = 还没推过 */
  private hashes = new Map<number, number>()
  /** 页面是否已创建。首次必须 create,之后才能 rebuild */
  private created = false
  /** 当前布局签名,变化时才重建页面 */
  private layoutSig = ''

  private constructor(bridge: EvenAppBridge, blocks: Block[]) {
    this.bridge = bridge
    this.blocks = blocks
  }

  /**
   * 连接眼镜并准备好页面。
   *
   * @param opts.layout 块布局,默认 2×2 全屏
   * @param opts.initialContent 建页时的占位文本(可空)
   */
  static async connect(opts: { layout?: Block[] } = {}): Promise<G2Device> {
    const bridge = await waitForEvenAppBridge()
    const blocks = opts.layout ?? LAYOUT_2x2
    const dev = new G2Device(bridge, blocks)
    await dev.ensurePage()
    return dev
  }

  /** 底层 bridge,需要直接调 SDK 时用 */
  get raw(): EvenAppBridge {
    return this.bridge
  }

  /** 创建或重建页面(块布局变了才真的重建) */
  private async ensurePage(): Promise<void> {
    const sig = this.blocks.map((b) => `${b.id}@${b.x},${b.y},${b.w},${b.h}`).join('|')
    if (this.created && sig === this.layoutSig) return

    const imageObject = this.blocks.map(
      (b) =>
        new ImageContainerProperty({
          xPosition: b.x,
          yPosition: b.y,
          width: b.w,
          height: b.h,
          containerID: b.id,
          containerName: b.name,
          zOrderIndex: b.id,
        }),
    )

    if (!this.created) {
      await this.bridge.createStartUpPageContainer(
        new CreateStartUpPageContainer({
          containerTotalNum: this.blocks.length,
          imageObject,
        }),
      )
      this.created = true
    } else {
      await this.bridge.rebuildPageContainer({
        containerTotalNum: this.blocks.length,
        imageObject,
      } as never)
    }

    this.layoutSig = sig
    // 重建后画面是空的,哈希必须清掉,否则会误判"没变"而永远不推
    this.hashes.clear()
  }

  /**
   * 把整幅画布同步到眼镜。
   *
   * 只推内容变了的块。静止界面重复调用几乎零开销(真机实测 3ms)。
   *
   * @param canvas 整幅画布(通常是 576×288)
   * @param force  忽略脏检查,全推
   */
  async flush(canvas: Gray4Canvas, force = false): Promise<FlushResult> {
    const t0 = performance.now()
    await this.ensurePage()

    let pushed = 0
    let skipped = 0
    const failed: number[] = []
    const full = canvas.raw()

    for (const b of this.blocks) {
      const tile = this.crop(full, canvas.w, canvas.h, b)
      const h = fnv1a(tile)

      if (!force && this.hashes.get(b.id) === h) {
        skipped++
        continue
      }

      const res = await this.bridge.updateImageRawData(
        new ImageRawDataUpdate({
          containerID: b.id,
          containerName: b.name,
          imageData: Array.from(tile),
        }),
      )

      if (res === 'success') {
        this.hashes.set(b.id, h)
        pushed++
      } else {
        failed.push(b.id)
      }
    }

    return { pushed, skipped, failed, ms: performance.now() - t0 }
  }

  /** 从整幅画布里裁出某一块(超出部分补 0) */
  private crop(full: Uint8Array, W: number, H: number, b: Block): Uint8Array {
    const tile = new Uint8Array(b.w * b.h)
    for (let y = 0; y < b.h; y++) {
      const sy = b.y + y
      if (sy >= H) break
      const srcRow = sy * W + b.x
      const n = Math.min(b.w, W - b.x)
      for (let x = 0; x < n; x++) tile[y * b.w + x] = full[srcRow + x]
    }
    return tile
  }

  /** 清空脏检查状态。手动改了眼镜内容后调用。 */
  invalidate(): void {
    this.hashes.clear()
  }

  /**
   * 用文本容器显示内容(字小,但不用画图)。
   *
   * 文本容器字号是固件写死的,SDK 没有 fontSize。想调大字必须用图像容器。
   */
  async showText(content: string, opts: { brightness?: number; containerID?: number } = {}): Promise<void> {
    const brightness = Math.max(0, Math.min(4, opts.brightness ?? 4))
    const id = opts.containerID ?? 1

    if (!this.created) {
      await this.bridge.createStartUpPageContainer(
        new CreateStartUpPageContainer({
          containerTotalNum: 1,
          textObject: [
            new TextContainerProperty({
              xPosition: 0,
              yPosition: 0,
              width: SCREEN_W,
              height: SCREEN_H,
              containerID: id,
              containerName: 'text',
              content,
              isEventCapture: 1,
              textColor: brightness,
              paddingLength: 2,
              borderWidth: 0,
            }),
          ],
        }),
      )
      this.created = true
      this.layoutSig = 'text'
      return
    }

    await this.bridge.textContainerUpgrade(
      new TextContainerUpgrade({
        containerID: id,
        containerName: 'text',
        content,
        textColor: brightness,
      }),
    )
  }

  /** 打开/关闭眼镜麦克风。PCM 通过 onEvenHubEvent 推来,约 18-20Hz。 */
  async microphone(on: boolean): Promise<boolean> {
    const r = await this.bridge.audioControl(on)
    return r === true
  }

  /** 订阅事件(麦克风 PCM、按键等) */
  onEvent(handler: (ev: unknown) => void): void {
    this.bridge.onEvenHubEvent(handler)
  }

  /** 退出时调用,释放眼镜上的页面 */
  async close(): Promise<void> {
    await this.bridge.shutDownPageContainer(0).catch(() => undefined)
  }
}
