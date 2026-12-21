// Sample media already going to the Windows encoder. Explicitly approved
// Director alternates use a separate path in windowsDirectorFeeds.ts.
import type { LineRpc } from './desktopProbeCore'

type ProducerRpc = Pick<LineRpc, 'ask'>
type Mask = { x: number; y: number; w: number; h: number }

// Only the screen layer or the main relay can be sampled. A broken or
// incomplete overlay mask must drop a picture instead of revealing it.
export async function producerFrame(rpc: ProducerRpc, pout: string, masks: Mask[] = []): Promise<string | null> {
  const pipe = pout.split('\\').pop() ?? ''
  if (!/^evani-live-(vout|sout)-[a-z0-9-]+$/.test(pipe)) return null
  return readFrame(rpc, pipe, masks)
}

// Only the Director can opt into a camera. The camera spot fills the top-left
// corner of an otherwise transparent relay. Crop that corner before downsizing.
export async function directorCameraFrame(rpc: ProducerRpc, pout: string, masks: Mask[], crop?: { w: number; h: number }) {
  const pipe = pout.split('\\').pop() ?? ''
  if (!/^evani-live-(vout|cout)-[a-z0-9-]+$/.test(pipe)) return null
  if (crop && (!pipe.startsWith('evani-live-cout-') || ![crop.w, crop.h].every(n => Number.isInteger(n) && n > 0 && n <= 4096))) return null
  return readFrame(rpc, pipe, masks, crop)
}

async function readFrame(rpc: ProducerRpc, pipe: string, masks: Mask[], crop?: { w: number; h: number }): Promise<string | null> {
  if (masks.length > 8) return null
  const boxes: number[] = []
  for (const { x, y, w, h } of masks) {
    if (![x, y, w, h].every((v) => Number.isFinite(v) && Math.abs(v) <= 8192) || w <= 0 || h <= 0) return null
    boxes.push(Math.floor(x), Math.floor(y), Math.ceil(w) + 1, Math.ceil(h) + 1)
  }
  try {
    const jpeg = await rpc.ask('producerFrame', { pout: pipe, masks: boxes, ...(crop && { cw: crop.w, ch: crop.h }) }, 1000)
    return typeof jpeg === 'string' &&
      jpeg.length < 400_000 &&
      /^data:image\/jpeg;base64,\/9j\/[a-zA-Z0-9+/]+=*$/.test(jpeg)
      ? jpeg
      : null
  } catch {
    return null
  }
}

// Feed the private WebRTC renderer 16 kHz, mono signed little-endian PCM.
// One request at a time. Never queue microphone packets behind a busy helper.
export function startProducerMedia(o: {
  rpc: ProducerRpc
  micPipe: string | null
  onPCM: (base64: string) => void
  onError: (message: string) => void
}): { stop(): void } {
  const pipe = o.micPipe
  if (!pipe || !/^evani-live-mic-[a-z0-9-]+$/.test(pipe)) {
    o.onError('Use a PC microphone for Producer.')
    return { stop() {} }
  }
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined

  function stop() {
    if (stopped) return
    stopped = true
    clearTimeout(timer)
    void o.rpc.ask('producerMic', { pipe, enabled: false }, 1000).catch(() => undefined)
  }

  async function poll() {
    if (stopped) return
    const sent = Date.now()
    try {
      const chunk = await o.rpc.ask('producerMic', { pipe, enabled: true }, 1000)
      if (stopped) return
      // An empty response arms the tap. Null means the hardware is muted,
      // disconnected or stopped. Drop incomplete samples or a backlog exceeding
      // half a second (16,000 bytes, rounded up to 21,336 base64 characters).
      if (typeof chunk === 'string' && chunk.length && chunk.length <= 21_336 && Date.now() - sent < 500) {
        const bytes = (chunk.length / 4) * 3 - (chunk.endsWith('==') ? 2 : chunk.endsWith('=') ? 1 : 0)
        if (bytes <= 16_000 && bytes % 2 === 0 && /^[a-zA-Z0-9+/]+={0,2}$/.test(chunk)) o.onPCM(chunk)
      }
      if (!stopped) timer = setTimeout(poll, Math.max(10, 120 - (Date.now() - sent)))
    } catch {
      if (stopped) return
      stop()
      o.onError('Live microphone feed unavailable. Restart Producer to retry.')
    }
  }

  void poll()
  return { stop }
}
