import type { CamSettings } from '../shared/phoneCam'

// Only the consumer of composited pictures has the native relay's address.
// Keep the original framing, crop, RGBA padding and NV12 conversion there.
// Rotate before segmentation so an upside-down phone leaves the background upright.
export function cameraEffectPlan(args: string[], settings: CamSettings) {
  if (settings.background !== 'blur' && settings.background !== 'replace') return null
  const filter = args.indexOf('-vf')
  if (filter < 0 || !args[filter + 1]) throw Error('Missing camera fit filter')
  const rotation = settings.turn ? 'hflip,vflip,' : ''
  const scale = "scale='min(1280,iw)':'min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2:flags=bilinear"
  const capture = [
    ...args.slice(0, filter), '-vf', rotation + scale + ',format=yuvj420p',
    '-fps_mode', 'passthrough', '-c:v', 'mjpeg', '-threads', '2', '-q:v', '2', '-flush_packets', '1', '-f', 'mpjpeg', 'pipe:1'
  ]
  const relay = [
    '-hide_banner', '-nostdin', '-loglevel', 'error', '-probesize', '32', '-analyzeduration', '0',
    '-threads', '1', '-f', 'mjpeg', '-i', 'pipe:0', '-vf', args[filter + 1].replace(/^hflip,vflip,/, ''),
    ...args.slice(filter + 2)
  ]
  return { capture, relay }
}

const limit = 4 << 20

// Unlike the stream relay, a recording has no native video clock. Duplicate
// the most recent processed picture on slow PCs, never any unprocessed frame.
export function createEffectClipClock(seconds: number, write: (picture: Buffer) => boolean) {
  let latest: Buffer | null = null
  let start = 0, last = 0, sent = 0
  const total = seconds * 30
  return {
    picture(frame: Buffer, now: number) {
      if (!latest) start = now
      latest = frame
      last = now
    },
    tick(now: number): 'waiting' | 'stalled' | 'writing' | 'done' {
      if (sent === total) return 'done'
      if (!latest) return 'waiting'
      if (now - last > 1500) return 'stalled'
      const due = Math.min(total, Math.floor((now - start) * 30 / 1000) + 1)
      while (sent < due) {
        sent++
        if (!write(latest)) break
      }
      return sent === total ? 'done' : 'writing'
    }
  }
}

// FFmpeg mpjpeg, including headers or pictures split across pipe reads.
export function createJpegReader(onPicture: (jpeg: Buffer) => void) {
  let buf = Buffer.alloc(0)
  return (data: Buffer) => {
    buf = Buffer.concat([buf, data])
    while (buf.length) {
      const end = buf.indexOf('\r\n\r\n')
      if (end < 0) {
        if (buf.length > 4096) buf = Buffer.alloc(0)
        return
      }
      const size = Number(/Content-length:\s*(\d+)/i.exec(buf.subarray(0, end).toString('latin1'))?.[1])
      const start = end + 4
      if (!Number.isSafeInteger(size) || size <= 0 || size > limit) {
        buf = buf.subarray(start)
        continue
      }
      if (buf.length < start + size) return
      onPicture(buf.subarray(start, start + size))
      buf = buf.subarray(start + size)
    }
  }
}

// Never accumulate a queue of old poses. A stalled renderer or relay can hold
// one picture, while the newest camera picture replaces all pending frames.
export function createCameraQueue(send: (frame: Buffer) => void) {
  let busy = true
  let pending: Buffer | null = null
  let ended = false
  let next = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  function pump() {
    if (busy || ended || !pending || timer) return
    const delay = next - performance.now()
    if (delay > 0) {
      timer = setTimeout(() => {
        timer = null
        pump()
      }, Math.ceil(delay))
      return
    }
    const frame = pending
    pending = null
    next = performance.now() + 1000 / 30
    busy = true
    send(frame)
  }
  return {
    push(frame: Buffer) {
      if (ended) return
      pending = frame
      pump()
    },
    ready() {
      busy = false
      pump()
    },
    close() {
      ended = true
      pending = null
      if (timer) clearTimeout(timer)
    },
  }
}
