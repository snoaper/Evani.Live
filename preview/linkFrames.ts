// The loopback server frames each JPEG with a big-endian size. Copy each byte
// once, even when a large frame arrives in dozens of network chunks.
export class Pictures {
  constructor(private maxSize = 16 * 1024 * 1024) {}
  private header = new Uint8Array(4)
  private filled = 0
  private body?: Uint8Array<ArrayBuffer>
  push(chunk: Uint8Array, each?: (record: Uint8Array<ArrayBuffer>) => void) {
    let latest: Uint8Array<ArrayBuffer> | undefined
    while (chunk.length) {
      const target = this.body ?? this.header
      const count = Math.min(target.length - this.filled, chunk.length)
      target.set(chunk.subarray(0, count), this.filled)
      this.filled += count
      chunk = chunk.subarray(count)
      if (this.filled < target.length) break
      this.filled = 0
      if (this.body) {
        latest = this.body
        each?.(latest)
        this.body = undefined
      } else {
        const size = new DataView(this.header.buffer).getUint32(0)
        if (!size || size > this.maxSize) throw Error('Invalid record size')
        this.body = new Uint8Array(size)
      }
    }
    return latest
  }
}

// Never queue a backlog behind a slow decode. Keep just the newest pending picture.
export class LatestPicture {
  private busy = false
  private pending?: Uint8Array<ArrayBuffer>
  constructor(
    private signal: AbortSignal,
    private display: (image: ImageBitmap) => void,
    private decode = (bytes: Uint8Array<ArrayBuffer>) => createImageBitmap(new Blob([bytes], { type: 'image/jpeg' })),
  ) {}
  async push(bytes: Uint8Array<ArrayBuffer>) {
    this.pending = bytes
    if (this.busy) return
    this.busy = true
    try {
      while (this.pending && !this.signal.aborted) {
        const next = this.pending
        this.pending = undefined
        try {
          const image = await this.decode(next)
          if (this.signal.aborted) image.close()
          else this.display(image)
        } catch {
          // A single damaged JPEG needn't close a healthy connection.
        }
      }
    } finally {
      this.busy = false
    }
  }
}

export const frameHoldMs = 8000
export const linkRetryMs = (failures: number) => Math.min(8000, 500 * 2 ** Math.min(4, failures))

export type ScreenFrame = ImageBitmap | VideoFrame
export const screenSize = (f: ScreenFrame) =>
  'displayWidth' in f ? { width: f.displayWidth, height: f.displayHeight } : { width: f.width, height: f.height }

// Decode complete Annex-B frames immediately. JPEG remains available for
// WebViews without H.264 and older studio bridges. Never send image data out
// of this tab, or allow a decoder from the old PC to overwrite the new one.
export function screenDecoder(
  signal: AbortSignal,
  display: (frame: ScreenFrame, codec: string) => void,
  fallback: () => void,
  stop: (why: string) => void,
  stats: (ms: number | undefined, dropped?: number) => void,
) {
  let codec = 'jpeg',
    decoder: VideoDecoder | undefined,
    needKey = true,
    finished = false
  let epoch = 0
  const clear = () => {
    epoch++
    if (decoder && decoder.state !== 'closed') decoder.close()
    decoder = undefined
    needKey = true
  }
  const imageDecoder = () => {
    const current = epoch
    return new LatestPicture(signal, (image) => {
      if (finished || current !== epoch || signal.aborted) image.close()
      else display(image, 'JPEG')
    })
  }
  let jpeg = imageDecoder()
  let lastDecode: Promise<void> | undefined
  const close = () => {
    finished = true
    clear()
  }
  signal.addEventListener('abort', close, { once: true })
  const read = (record: Uint8Array<ArrayBuffer>) => {
    if (signal.aborted || finished) return
    if (record[0] === 1) {
      const m = JSON.parse(new TextDecoder().decode(record.subarray(1)))
      if (m.type === 'started') {
        clear()
        codec = m.codec
        if (codec === 'jpeg') jpeg = imageDecoder()
        else if (codec === 'h264') {
          const current = epoch
          try {
            if (!/^avc1\.[a-f0-9]{6}$/i.test(m.profile)) return fallback()
            decoder = new VideoDecoder({
              output(frame) {
                if (finished || signal.aborted || current !== epoch) frame.close()
                else display(frame, 'H.264')
              },
              error() {
                if (!signal.aborted && current === epoch) fallback()
              },
            })
            decoder.configure({ codec: m.profile, optimizeForLatency: true })
          } catch {
            fallback()
          }
        } else throw Error('Unsupported codec')
      } else if (m.type === 'stopped' || m.type === 'conflict') {
        close()
        stop(m.type)
      } else if (m.type === 'stats') {
        stats(
          Number.isFinite(m.ms) && m.ms >= 0 ? Math.round(m.ms) : undefined,
          Number.isFinite(m.dropped) && m.dropped >= 0 && m.dropped <= 100 ? m.dropped : undefined,
        )
      } else if (m.type === 'stalled') needKey = true
      return
    }
    if (record[0] !== 2 || record.length <= 10) return
    const data = record.subarray(10)
    if (codec === 'jpeg') lastDecode = jpeg.push(data)
    else if (decoder) {
      const key = record[1] === 1
      if (needKey && !key) return
      if (decoder.decodeQueueSize > 8) return fallback()
      needKey = false
      try {
        decoder.decode(
          new EncodedVideoChunk({
            type: key ? 'key' : 'delta',
            timestamp: new DataView(record.buffer, record.byteOffset + 2, 8).getFloat64(0),
            data,
          }),
        )
      } catch {
        fallback()
      }
    }
  }
  return {
    read,
    legacy: (bytes: Uint8Array<ArrayBuffer>) => {
      lastDecode = jpeg.push(bytes)
    },
    flush: () => lastDecode,
  }
}
