/**
 * 中继客户端。
 *
 * 解决的问题:
 *   Even Hub 插件跑在手机 App 的 WebView 里,开发时改一行代码就要重新打包、
 *   重新安装。用这个中继把「眼镜上显示什么」变成从服务器拉取的指令,
 *   改内容不用重新装包。
 *
 * 极简协议(全 HTTP,无 WebSocket):
 *   GET  /poll?since=N&wait=0   手机取指令(短轮询)
 *   POST /push                  电脑推指令
 *   POST /mirror                手机上报当前画面(给预览页)
 *   GET  /mirror                预览页取最新画面
 *   POST /reset                 清空队列
 */

/** 一条指令 */
export type RelayCommand =
  | { kind: 'text'; content: string; brightness?: number }
  | { kind: 'image'; data: string; w: number; h: number; x?: number; y?: number }
  | { kind: 'model'; pixels: string; w: number; h: number }

export interface RelayOptions {
  /** 中继根地址,如 http://1.2.3.4:10100 */
  base: string
  /** 轮询间隔毫秒,默认 600 */
  intervalMs?: number
  /** 每轮取到指令后的回调 */
  onCommand: (cmd: RelayCommand) => void | Promise<void>
  /** 连接状态变化 */
  onState?: (state: 'live' | 'down', detail: string) => void
}

/**
 * 启动轮询循环。
 * @returns 停止函数
 */
export function startRelayPoller(opts: RelayOptions): () => void {
  const base = opts.base.replace(/\/+$/, '')
  const interval = opts.intervalMs ?? 600
  let since = 0
  let alive = true
  let fails = 0

  async function loop() {
    while (alive) {
      try {
        const r = await fetch(`${base}/poll?since=${since}&wait=0`, { cache: 'no-store' })
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        const data = (await r.json()) as { seq: number; cmds: RelayCommand[] }

        fails = 0
        if (data.seq > since) since = data.seq
        opts.onState?.('live', `seq ${data.seq}`)

        if (data.cmds?.length) {
          for (const c of data.cmds) {
            try {
              await opts.onCommand(c)
            } catch {
              /* 单条指令失败不影响后续 */
            }
          }
        }
        await sleep(interval)
      } catch (e) {
        fails++
        opts.onState?.('down', `失败 ${fails} 次`)
        await sleep(Math.min(5000, 1500 * fails))
      }
    }
  }

  void loop()
  return () => {
    alive = false
  }
}

/**
 * 把当前画面报给中继,供预览页显示。
 *
 * @param base 中继地址
 * @param pixels 整幅或单块像素(0..15)
 * @param states 块状态
 */
export async function reportMirror(
  base: string,
  pixels: Uint8Array | null,
  states: Record<string, string> = {},
): Promise<void> {
  const url = `${base.replace(/\/+$/, '')}/mirror`
  let full: string | undefined
  if (pixels) {
    let s = ''
    for (let i = 0; i < pixels.length; i++) s += String.fromCharCode(pixels[i])
    full = btoa(s)
  }
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ full, states }),
    })
  } catch {
    /* 镜像失败不影响主流程 */
  }
}

/** 清空中继队列 */
export async function resetRelay(base: string): Promise<void> {
  await fetch(`${base.replace(/\/+$/, '')}/reset`, { method: 'POST' })
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms))
}
