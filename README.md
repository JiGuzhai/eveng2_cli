# eveng2_cli

Real-time pixel control for Even Realities G2. Draw anything on the 576×288 monochrome display, and change a line of code without repackaging.

Three things included:

- **Block-level incremental rendering** — only flush the blocks that changed. A static screen costs almost nothing to re-push.
- **Live channel** — the on-phone plugin pulls commands from a server, so content changes don't require reinstalling.
- **Mirror preview** — see in a browser what the glasses *should* be displaying, and compare against the real device.

## Demo

No glasses required. The relay serves the demo at its root:

```bash
node relay.mjs 8088 ./preview
# open http://127.0.0.1:8088/demo.html
```

Four switchable demos render through the same 576×288 canvas pipeline as the hardware:

- **Type scale** — the same bitmap font at 8×, 4×, and 2×, side by side.
- **Block rendering** — only the bottom-right block changes; the four block indicators on the right show which blocks were actually pushed versus skipped.
- **Audio spectrum** — mirrored around the center axis, the same layout as real microphone input.
- **16-level grayscale** — one column per level with a drifting brightness wave.

The right-hand panel reports live `pushed` / `skipped` / elapsed time / frame count for every flush, so the dirty-block optimization is visible rather than asserted.

`http://127.0.0.1:8088/` serves the mirror preview instead — that page displays whatever a connected plugin last reported.

## Why this exists

The official SDK's text containers have a **hardcoded font size**. There is no `fontSize` or `fontScale`. If you need larger text, the only path is to **draw pixels yourself into an image container**.

Image containers have hard limits, and the SDK types, the community docs, and the real hardware disagree with each other — much of the community information is actually G1 data. This kit documents the real G2 limits, measured on hardware. See [Measured limits](#measured-limits).

## Install

```bash
npm install
```

The kit has no runtime dependencies. `@evenrealities/even_hub_sdk` is only imported by `src/device.ts`.

## Quick start

### 1. Start the relay

```bash
node relay.mjs 8088
```

An optional second argument serves a static directory (for the mirror preview page):

```bash
node relay.mjs 8088 ./preview
```

### Securing the relay

By default the relay is open: anyone who can reach the port can push frames to your glasses. Set `RT_TOKEN` to require a bearer token on every write:

```bash
RT_TOKEN=my-secret node relay.mjs 8088 ./preview
```

Then pass the same token to the CLI:

```bash
RT_TOKEN=my-secret node push.mjs image "HELLO" 6
```

Without the header, `/push` and `/reset` return `401`.

> **Do not expose an unauthenticated relay to the public internet.** The poll endpoint is read-only, but `/push` writes to the page running on your phone.

### `code` commands are disabled by default

The `code` command sends a JavaScript string to the plugin and evaluates it on the device:

```bash
node push.mjs code "log('hello from the glasses')"
```

This is genuinely useful while iterating — you can try a drawing routine, poke the bridge, or inspect state without editing a file and reinstalling the plugin. It is also **remote code execution on the phone**, so it is off unless you explicitly ask for it:

```bash
node relay.mjs 8088 ./preview --allow-code
```

Even with `--allow-code` you should keep `RT_TOKEN` set. The two controls are independent: the flag decides whether `code` is permitted at all, the token decides who may push.

If a plugin receives a `code` command it does not expect, reject it rather than evaluating. The reference poller in `src/relay.ts` only handles `text`, `image` and `model`; opt in to `code` yourself if you want it.

### 2. Connect the plugin to the relay

Inside your Even Hub plugin:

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
      // cmd.data is base64-encoded grayscale bytes, one byte per pixel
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

### 3. Push content

```bash
node push.mjs image "HELLO" 6
node push.mjs text "12:30"
node push.mjs status
node push.mjs reset
```

### 4. Open the mirror

Browse to `http://your-server:8088/`.

## API

### `G2Device`

| Method | Description |
|---|---|
| `G2Device.connect({ layout })` | Connect to the glasses and create the page. `layout` defaults to `LAYOUT_2x2`. |
| `flush(canvas, force?)` | Push the full canvas, skipping unchanged blocks. |
| `showText(content, { brightness })` | Display via a text container (fixed font size). |
| `microphone(on)` | Enable or disable the glasses microphone. |
| `onEvent(fn)` | Subscribe to events (microphone PCM, button presses). |
| `invalidate()` | Clear dirty-tracking state. |
| `close()` | Release the page on the glasses. |

`flush()` returns `{ pushed, skipped, failed, ms }`.

### Layout constants

```ts
LAYOUT_2x2     // four 288×144 blocks, fills the full 576×288
LAYOUT_SINGLE  // one 288×144 block in the top-left quarter, highest frame rate
```

### `Gray4Canvas`

A 16-level grayscale canvas. Methods: `set`, `rect`, `glyph`, `text`, `measure`, `wrapText`, `flipAxes`.

A built-in 5×7 bitmap font covers ASCII. **Bit order is bit4 = leftmost pixel.** Reading from bit0 instead renders `E` as `Ǝ`; symmetric letters like `H` and `O` hide the mistake, which makes it hard to spot.

## Measured limits

Everything below was verified on real G2 hardware (Android, December 2026).

### Image containers

| Item | Value | Notes |
|---|---|---|
| Max size | **288×144** | The SDK type comments are correct. The widely cited 200×100 figure is G1 data. |
| Container count per page | 4 | Four blocks exactly fill 576×288. |
| Grayscale | **16 full levels** | No compression. |
| All-black block | **No problem** | Dropped the app slot on G1; G2 handles it fine. |

`400×200` returns `false`.

### Performance

| Scenario | Time | Frame rate |
|---|---|---|
| One 288×144 block | **120 ms** | 8.3 fps |
| Four blocks | **479 ms** | 2.1 fps |
| Re-flush an unchanged screen | **3 ms** | effectively free |
| One block changed | **117 ms** | 8.5 fps |

**The cost is fixed overhead, not bandwidth.** The 41 KB payload itself only takes 20–30 ms; the remaining ~90 ms is SDK marshalling, the WebView-to-native hop, and the BLE round trip. That is why pushing one fewer block helps far more than optimizing a single block.

Timing is remarkably stable: p50 = 120 ms, p95 = 123 ms, spread of about 3 ms.

### Microphone

- After `audioControl(true)`, PCM arrives through `onEvenHubEvent`.
- The data lives at `ev.jsonData.audioPcm` and is a PCM16LE byte stream.
- Rate is roughly **18–20 Hz**.

### Temple touch input

`ImageContainerProperty` has **no `isEventCapture` field**, so image blocks cannot receive input. Only text and list containers can.

To get touch events while displaying pixel art, add a text container with `isEventCapture: 1` as one of the four slots, for example:

```
┌─────────────┬─────────────┐
│   image     │   image     │
├─────────────┼─────────────┤
│ text (evt)  │   image     │
└─────────────┴─────────────┘
```

Events arrive as `ev.jsonData.eventType`, using `OsEventTypeList`:

| Value | Gesture |
|---|---|
| 0 | click |
| 1 | scroll up |
| 2 | scroll down |
| 3 | double click |
| 9 / 10 | long press start / release |

### Readable font sizes

Measured on real hardware, both at night with brightness 1 on a black background:

| Content | Scale | Glyph size | Chars per line |
|---|---|---|---|
| Latin (5×7 bitmap) | **5×** | 25×35 px | 19 |
| CJK (16×16 bitmap) | **3×** | 48×48 px | 11 |

Latin at 5× and CJK at 3× land at a similar perceived size. Below that, both are hard to read; above it, you lose lines faster than you gain legibility.

### What it can't do

- **Video** — 24 fps needs 41 ms per frame; we have 3× that.
- **Full-screen animation across four blocks** — 2 fps. Pushing changed pixels does not help: the dirty check compares whole blocks, and continuously animating content changes all of them.
- **Chinese text out of the box** — `src/canvas.ts` only ships a 5×7 Latin bitmap. `scripts/extract-cjk.mjs` renders CJK glyphs from a system font into 16×16 bitmaps via headless Chrome, which you can convert into font data.

## Pitfalls

1. **`rebuildPageContainer` returns `false` the first time.** You cannot rebuild before a page exists. Call `createStartUpPageContainer` first.
2. **Only `success` from `updateImageRawData` means it worked.** `imageSizeInvalid` means the dimensions are out of range.
3. **After restarting the relay, the plugin never receives new commands.** The plugin remembers its old `since` value while the server's `seq` restarts at zero. The relay now treats an out-of-range `since` (greater than the current `seq`) as `0`.
4. **`pkill -f relay` over SSH kills your own session.** Find the PID by port and kill that instead.
5. **PowerShell writes JSON with a BOM**, which `evenhub pack` cannot parse. Write with `UTF8Encoding($false)`.
6. **Passing `containerTotalNum` to `rebuildPageContainer` can make it return `false`**, even when the arrays are correct. Omit the field and let the SDK derive the count.
7. **`shutDownPageContainer` terminates the plugin.** It does not reset the page — the app stops and must be reopened. There is no way to recreate a page after it.
8. **`onEvenHubEvent` accumulates listeners.** Each registration adds another handler and none are removed, so re-running setup code makes one gesture fire N times. Reload the page to clear them.

## Layout

```
src/
  canvas.ts   16-level grayscale canvas + 5×7 bitmap font
  device.ts   G2 device wrapper (create/rebuild/flush with dirty tracking)
  flush.ts    Block-splitting algorithm, standalone, no SDK dependency
  relay.ts    Relay client
relay.mjs     Relay server
push.mjs      Control CLI
preview/      Mirror preview page
```

## License

MIT
