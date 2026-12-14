# G2 RT Kit

Even Realities G2 的实时像素控制套件。让你在 576×288 单色屏上画任意内容，改一行代码不用重新打包。

内置三件事：

- **分块增量渲染** —— 只推变化的块。静止界面几乎零开销。
- **实时通道** —— 手机上跑的插件从服务器拉指令，改内容不用重装。
- **镜像预览** —— 浏览器里看到「眼镜上应该显示什么」，和真机对照。

## 为什么需要它

官方 SDK 的文本容器**字号是固件写死的**，没有 fontSize / fontScale。想调大字号只有一条路：**用图像容器自己画像素**。

但图像容器有硬限制，且 SDK 文档和社区资料互相矛盾（很多是 G1 的数据）。这个套件把 G2 的真实边界实测出来了，见下方「实测数据」。

## 安装

```bash
npm install
```

套件本身没有运行时依赖，`@evenrealities/even_hub_sdk` 只在 `src/device.ts` 里用到。

## 快速开始

### 1. 起中继

```bash
node relay.mjs 8088
```

可选第二个参数指定静态目录（放镜像预览页）：

```bash
node relay.mjs 8088 ./preview
```

### 2. 插件连中继

在你的 Even Hub 插件里：

```ts
import { G2Device, LAYOUT_2x2, SCREEN_W, SCREEN_H } from './src/device.js'
import { Gray4Canvas } from './src/canvas.js'
import { startRelayPoller } from './src/relay.js'

const g2 = await G2Device.connect({ layout: LAYOUT_2x2 })
const canvas = new Gray4Canvas(SCREEN_W, SCREEN_H)

startRelayPoller({
  base: 'http://your-server:8088',
  onCommand: async (cmd) => {
    if (cmd.kind === 'image') {
      // cmd.data 是 base64 的灰度字节
      const bytes = Uint8Array.from(atob(cmd.data), (c) => c.charCodeAt(0))
      canvas.raw().set(bytes)
    } else if (cmd.kind === 'text') {
      await g2.showText(cmd.content)
      return
    }
    await g2.flush(canvas)
  },
})
```

### 3. 推内容

```bash
node push.mjs image "HELLO" 6
node push.mjs text "12:30"
node push.mjs status
node push.mjs reset
```

### 4. 看镜像

浏览器打开 `http://your-server:8088/`。

## API

### `G2Device`

| 方法 | 说明 |
|---|---|
| `G2Device.connect({ layout })` | 连接眼镜并建页。`layout` 默认 `LAYOUT_2x2` |
| `flush(canvas, force?)` | 推整幅画布，只推变化的块 |
| `showText(content, {brightness})` | 用文本容器显示（字号固定） |
| `microphone(on)` | 开关麦克风 |
| `onEvent(fn)` | 订阅事件（麦克风 PCM、按键） |
| `invalidate()` | 清脏检查状态 |
| `close()` | 释放眼镜页面 |

`flush()` 返回 `{ pushed, skipped, failed, ms }`。

### 布局常量

```ts
LAYOUT_2x2     // 4 块 288×144，铺满 576×288
LAYOUT_SINGLE  // 1 块 288×144，占左上 1/4，帧率最高
```

### `Gray4Canvas`

16 级灰度画布。`set` / `rect` / `glyph` / `text` / `measure` / `wrapText` / `flipAxes`。

内置 5×7 点阵（ASCII）。**位序是 bit4=最左**，按 bit0 读会把 `E` 画成 `Ǝ`。

## 实测数据

以下全部在真机（G2，Android，2026-12）验证：

### 图像容器

| 项 | 值 | 说明 |
|---|---|---|
| 尺寸上限 | **288×144** | SDK 类型注释正确；社区文档的 200×100 是 G1 数据 |
| 每页容器数 | 4 | 4 块正好铺满 576×288 |
| 灰度 | **16 级完整** | 不压缩 |
| 全黑块 | **无问题** | G1 时代会掉槽位，G2 不会 |

`400×200` 实测返回 `false`。

### 性能

| 场景 | 耗时 | 帧率 |
|---|---|---|
| 单块 288×144 | **120ms** | 8.3 fps |
| 四块 | **479ms** | 2.1 fps |
| 静止界面重复 flush | **3ms** | 几乎零开销 |
| 只改一块 | **117ms** | 8.5 fps |

**延迟是固定开销**：41KB 数据本身只要 20-30ms，剩下 ~90ms 是 SDK 编组 + WebView 跨进程 + BLE 往返。所以少推一块比优化单块收益大得多。

实测 p50=120ms、p95=123ms，波动 3ms，非常稳定。

### 麦克风

- `audioControl(true)` 后 PCM 通过 `onEvenHubEvent` 推送
- 数据在 `ev.jsonData.audioPcm`，是 PCM16LE 字节流
- 约 **18-20 Hz**

### 不能做的

- **视频**：24fps 需要 41ms/帧，差 3 倍
- **四块全屏动画**：2 fps
- **中文**：点阵字库里没有汉字，需要自己做字库

## 踩过的坑

1. **`rebuildPageContainer` 首次调用返回 false** —— 页面还没创建时不能 rebuild，必须先 `createStartUpPageContainer`。
2. **`updateImageRawData` 返回 `success` 才是真成功**，`imageSizeInvalid` 说明尺寸超了。
3. **重启中继后插件永远收不到新指令** —— 插件记着旧的 `since`，服务重启后 seq 归零。中继现在把异常的 `since`（大于当前 seq）当成 0。
4. **Bash 里 `pkill -f relay` 会杀掉自己的 SSH 会话** —— 按端口找 pid 再 kill。
5. **PowerShell 写 JSON 会带 BOM** —— `evenhub pack` 解析不了，用 `UTF8Encoding($false)`。

## 目录

```
src/
  canvas.ts   16 级灰度画布 + 5×7 点阵
  device.ts   G2 设备封装（create/rebuild/flush 脏检查）
  flush.ts    分块算法（独立，不依赖 SDK）
  relay.ts    中继客户端
relay.mjs     中继服务器
push.mjs      导控 CLI
preview/      镜像预览页
```

## 许可

MIT
