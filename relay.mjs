#!/usr/bin/env node
/**
 * eveng2_cli 中继服务器。
 *
 * 一个几十 KB 的 HTTP 服务,让开发时改内容不用重新打包插件:
 *   电脑/脚本 推指令 → 服务器排队 → 手机插件轮询取走 → 更新眼镜
 *
 * 另外提供镜像:插件把「让眼镜显示的内容」上报上来,预览页重放,
 * 于是开发者和用户都能看到「理论上眼镜上应该是什么样」。
 *
 * 用法:
 *   node relay.mjs [port] [staticDir]
 *     port       默认 8088
 *     staticDir  可选,静态文件目录(放镜像预览页)
 *
 * 协议:
 *   POST /push      推指令,body 是 {kind:...} 或数组
 *   GET  /poll      ?since=N&wait=0 短轮询;省略 wait 则长轮询(最长 25s)
 *   POST /mirror    上报画面 {full?: base64, blocks?: {id: b64}, states?: {}}
 *   GET  /mirror    取最新画面 {seq, frame}
 *   POST /reset     清空队列和日志
 *   GET  /status    服务状态
 *   GET  /logs      插件上报的日志
 *   GET  /polls     轮询记录(排查连接问题用)
 */

import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { join, extname, resolve, normalize } from 'node:path'

/**
 * core 指令开关。默认关闭。
 *
 * `code` 让开发时能推任意 JS 到插件里执行,调参非常方便,但它就是一个远程代码
 * 执行后门 —— 中继没有认证时,任何人 push 一段代码就能在手机上跑。
 * 所以默认关,要单独用 `--allow-code` 打开。
 */
const ALLOW_CODE = process.argv.includes('--allow-code')

/** 位置参数:去掉所有 --flag 之后剩下的 */
const positional = process.argv.slice(2).filter((a) => !a.startsWith('--'))
const PORT = Number(positional[0] ?? 8088)
const STATIC_ROOT = positional[1] ? resolve(positional[1]) : null

/**
 * 可选认证 token。设了之后,/push 和 /reset 必须带 `Authorization: Bearer <token>`。
 * 从环境变量 READ_RT_TOKEN 读,没设就不校验(本地开发方便)。
 *
 * 为什么 /push 一定要能加认证:它能往插件里塞 code 指令,等于远程执行。
 */
const TOKEN = process.env.RT_TOKEN ?? ''

/** 队列上限,防止长时间运行内存增长 */
const MAX_QUEUE = 200
/** 日志上限 */
const MAX_LOGS = 500

/**
 * 指令序号。
 *
 * 起点取当前时间戳的秒数:这样重启服务后序号仍然比之前大,
 * 已经连着的插件(它记着旧的 since)不会因为归零而永远等不到新指令。
 */
let seq = Math.floor(Date.now() / 1000) % 1000000

let queue = []
let waiting = []
let logs = []
let pollLog = []
let mirrorSeq = 0
let mirrorFrame = null

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Cache-Control': 'no-store',
}

/** 校验请求是否带对的 token。没配 TOKEN 时一律放行。 */
function checkAuth(req) {
  if (!TOKEN) return true
  const h = String(req.headers['authorization'] ?? '')
  return h === `Bearer ${TOKEN}`
}

function sendJson(res, code, obj) {
  res.writeHead(code, { ...CORS, 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(obj))
}

/**
 * 取 since 之后的新指令。
 *
 * 只返回最新一条,并把更旧的丢掉 —— 这是「状态同步」语义而不是「消息队列」。
 * 理由:插件每 0.6 秒才轮询一次,如果积压了 14 条指令,它会一条条慢慢执行,
 * 眼镜上就会看到一堆过期的画面(实际踩过:清屏指令排在贪吃蛇后面,等了 8 秒才生效)。
 * 这里只关心「现在应该显示什么」,中间过程没有意义。
 */
function takeSince(since) {
  const fresh = queue.filter((x) => x.seq > since)
  if (fresh.length === 0) return []
  const latest = fresh[fresh.length - 1]
  // 丢弃所有更旧的,队列里只留最新那条(已取走也算消费)
  queue = queue.filter((x) => x.seq > latest.seq)
  return [latest.cmd]
}

/** 唤醒所有挂起的长轮询 */
function wake() {
  const list = waiting
  waiting = []
  for (const w of list) {
    if (w.res.writableEnded) continue
    sendJson(w.res, 200, { seq, cmds: takeSince(w.since) })
  }
}

function readBody(req, limit, cb) {
  let body = ''
  req.setEncoding('utf8')
  req.on('data', (c) => {
    body += c
    if (body.length > limit) req.destroy()
  })
  req.on('end', () => cb(body))
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host}`)

  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS)
    res.end()
    return
  }

  // ---- 推指令 ----
  if (req.method === 'POST' && url.pathname === '/push') {
    if (!checkAuth(req)) {
      sendJson(res, 401, { ok: false, error: 'unauthorized: missing or wrong token' })
      return
    }
    readBody(req, 4_000_000, (body) => {
      let parsed
      try {
        parsed = JSON.parse(body)
      } catch (e) {
        sendJson(res, 400, { ok: false, error: 'JSON 解析失败: ' + String(e) })
        return
      }
      const cmds = Array.isArray(parsed) ? parsed : [parsed]
      const accepted = []
      for (const c of cmds) {
        if (!c || typeof c !== 'object' || typeof c.kind !== 'string') {
          sendJson(res, 400, { ok: false, error: '每条指令必须有 kind 字段' })
          return
        }
        // `code` 是远程代码执行,必须显式 --allow-code 才放行
        if (c.kind === 'code' && !ALLOW_CODE) {
          sendJson(res, 403, {
            ok: false,
            error: 'code commands are disabled. Restart the relay with --allow-code to enable.',
          })
          return
        }
        seq++
        queue.push({ seq, cmd: c })
        accepted.push(seq)
      }
      if (queue.length > MAX_QUEUE) queue = queue.slice(-MAX_QUEUE)
      console.log(`[push] +${accepted.length} seq=${seq}`)
      sendJson(res, 200, { ok: true, accepted, seq })
      wake()
    })
    return
  }

  // ---- 插件取指令 ----
  if (req.method === 'GET' && url.pathname === '/poll') {
    let since = Number(url.searchParams.get('since') ?? '0')
    // since 比当前 seq 大 = 服务重启前的旧值,当成 0,否则永远等不到
    if (!Number.isFinite(since) || since > seq) since = 0

    const waitMode = url.searchParams.get('wait') !== '0'
    const ua = String(req.headers['user-agent'] ?? '').slice(0, 60)
    const cmds = takeSince(since)

    if (cmds.length > 0) {
      pollLog.push({ at: Date.now(), since, mode: waitMode ? 'long' : 'short', got: cmds.length, ua })
      sendJson(res, 200, { seq, cmds })
      return
    }

    if (!waitMode) {
      pollLog.push({ at: Date.now(), since, mode: 'short', got: 0, ua })
      if (pollLog.length > 100) pollLog = pollLog.slice(-100)
      sendJson(res, 200, { seq, cmds: [] })
      return
    }

    const w = { res, since }
    waiting.push(w)
    pollLog.push({ at: Date.now(), since, mode: 'long-hang', got: 0, ua })
    if (pollLog.length > 100) pollLog = pollLog.slice(-100)

    const timer = setTimeout(() => {
      const i = waiting.indexOf(w)
      if (i >= 0) waiting.splice(i, 1)
      if (!res.writableEnded) sendJson(res, 200, { seq, cmds: [] })
    }, 25000)

    req.on('close', () => {
      clearTimeout(timer)
      const i = waiting.indexOf(w)
      if (i >= 0) waiting.splice(i, 1)
    })
    return
  }

  // ---- 插件上报画面 ----
  if (req.method === 'POST' && url.pathname === '/mirror') {
    readBody(req, 4_000_000, (body) => {
      try {
        mirrorFrame = JSON.parse(body)
        mirrorSeq++
        sendJson(res, 200, { ok: true, seq: mirrorSeq })
      } catch (e) {
        sendJson(res, 400, { ok: false, error: String(e) })
      }
    })
    return
  }

  // ---- 预览页取画面 ----
  if (req.method === 'GET' && url.pathname === '/mirror') {
    sendJson(res, 200, { seq: mirrorSeq, frame: mirrorFrame })
    return
  }

  // ---- 插件上报日志 ----
  if (req.method === 'POST' && url.pathname === '/log') {
    readBody(req, 200_000, (body) => {
      try {
        const d = JSON.parse(body)
        const lines = Array.isArray(d?.lines) ? d.lines : []
        for (const l of lines) logs.push({ at: Date.now(), line: String(l) })
        if (logs.length > MAX_LOGS) logs = logs.slice(-MAX_LOGS)
        sendJson(res, 200, { ok: true, count: logs.length })
      } catch (e) {
        sendJson(res, 400, { ok: false, error: String(e) })
      }
    })
    return
  }

  if (req.method === 'GET' && url.pathname === '/logs') {
    const clear = url.searchParams.get('clear') === '1'
    sendJson(res, 200, { count: logs.length, entries: logs })
    if (clear) logs = []
    return
  }

  if (req.method === 'GET' && url.pathname === '/polls') {
    sendJson(res, 200, { count: pollLog.length, entries: pollLog.slice(-30) })
    return
  }

  // ---- 清空 ----
  if (req.method === 'POST' && url.pathname === '/reset') {
    if (!checkAuth(req)) {
      sendJson(res, 401, { ok: false, error: 'unauthorized' })
      return
    }
    queue = []
    logs = []
    pollLog = []
    mirrorFrame = null
    mirrorSeq = 0
    sendJson(res, 200, { ok: true, seq, cleared: true })
    return
  }

  // ---- 状态 ----
  if (req.method === 'GET' && url.pathname === '/status') {
    sendJson(res, 200, {
      ok: true,
      seq,
      queued: queue.length,
      waiting: waiting.length,
      mirrorSeq,
      uptime: Math.round(process.uptime()),
    })
    return
  }

  // ---- 静态文件 ----
  if (req.method === 'GET' && STATIC_ROOT) {
    const rel = url.pathname === '/' ? '/index.html' : url.pathname
    const safe = normalize(rel).replace(/^(\.\.[/\\])+/, '')
    const filePath = join(STATIC_ROOT, safe)
    if (filePath.startsWith(STATIC_ROOT)) {
      void serveStatic(res, filePath)
      return
    }
  }

  sendJson(res, 404, { ok: false, error: 'not found' })
})

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.map': 'application/json',
}

async function serveStatic(res, filePath) {
  try {
    let st = await stat(filePath)
    let p = filePath
    if (st.isDirectory()) {
      p = join(filePath, 'index.html')
      st = await stat(p)
    }
    const data = await readFile(p)
    res.writeHead(200, {
      ...CORS,
      'Content-Type': MIME[extname(p).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': data.length,
    })
    res.end(data)
  } catch {
    sendJson(res, 404, { ok: false, error: 'file not found' })
  }
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`eveng2_cli relay listening on http://0.0.0.0:${PORT}`)
  if (STATIC_ROOT) console.log(`  static files: ${STATIC_ROOT}`)
  console.log(`  auth: ${TOKEN ? 'ON (Authorization: Bearer <RT_TOKEN>)' : 'OFF (set RT_TOKEN to enable)'}`)
  console.log(`  code commands: ${ALLOW_CODE ? 'ENABLED (--allow-code)' : 'DISABLED (default)'}`)
  console.log(`  try: curl -X POST http://127.0.0.1:${PORT}/push -d '{"kind":"text","content":"HELLO"}'`)
})
