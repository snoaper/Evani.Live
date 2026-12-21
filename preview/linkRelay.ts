import { type ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'
import { LinkRecordReader, type LinkApi, type LinkRecord } from '../src/main/liveLinkCore'

type Picture = Extract<LinkRecord, { type: 'picture' }>
const maxQueuedFrames = 3
const maxQueuedBytes = 2 * 1024 * 1024
const maxQueuedMs = 100

// One watch per PC in this studio. Link 0.7.10 shares the incoming picture
// with its own viewer. A second studio tab must not take over our audio.
type Watch = { api: LinkApi; view: string; sound?: () => void }
const active = new Map<string, Watch>()

// A sound reader belongs to the exact picture watch, even with multiple
// studio tabs. It never uses Link's standalone speaker or microphone routes.
export function relayScreenSound(id: string, view: string | undefined, res: ServerResponse) {
  const watch = active.get(id)
  if (!watch || !view || watch.view !== view) return res.writeHead(409).end()
  watch.sound?.()
  let upstream: ReturnType<LinkApi['stream']> | undefined
  let closed = false
  const close = (status = 200) => {
    if (closed) return
    closed = true
    if (watch.sound === close) watch.sound = undefined
    upstream?.close()
    if (!res.headersSent) res.writeHead(status)
    if (!res.writableEnded) res.end()
  }
  watch.sound = close
  res.once('close', () => close())
  res.setTimeout(15000, () => close(504))
  upstream = watch.api.stream(
    '/v1/screen/sources/' + id + '/sound',
    (chunk) => {
      if (closed || res.destroyed) return close()
      if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'application/x-evani-audio' })
      // Drop a stalled reader and reconnect instead of catching up old sound.
      if (!res.write(chunk) && res.writableLength > 64 * 1024) close()
    },
    (error) => close(error?.status === 404 ? 501 : error ? 503 : 200),
  )
  if (closed) upstream.close()
}

export function relayScreen(api: LinkApi, id: string, res: ServerResponse, format: 'annexb' | 'jpeg' | 'legacy') {
  if (active.has(id)) return res.writeHead(409).end()
  const watch: Watch = { api, view: randomUUID() }
  active.set(id, watch)
  const legacy = format === 'legacy'
  const video = format === 'annexb' ? 'h264,jpeg' : 'jpeg'
  const reader = new LinkRecordReader()
  const pending: { picture: Picture; at: number }[] = []
  let queuedBytes = 0
  let codec = '',
    blocked = false,
    needKey = true,
    lastKey = -Infinity
  let upstream: ReturnType<LinkApi['stream']> | undefined
  let stopped = false
  function resetPictures() {
    pending.length = 0
    queuedBytes = 0
    needKey = true
  }
  const stop = () => {
    if (stopped) return
    stopped = true
    res.off('drain', drain)
    resetPictures()
    active.delete(id)
    watch.sound?.()
    upstream?.close()
    if (!res.writableEnded) res.end()
  }
  res.once('close', stop)
  res.setTimeout(40000, stop)
  res.writeHead(200, {
    'Content-Type': legacy ? 'application/octet-stream' : 'application/x-evani-studio-frames',
    'X-Evani-View': watch.view,
  })
  res.flushHeaders()
  function write(header: Buffer, data: Buffer) {
    if (res.destroyed || stopped) return
    header.writeUInt32BE(header.length - 4 + data.length)
    res.cork()
    const headerReady = res.write(header)
    const bodyReady = res.write(data)
    // Both writes were accepted. Wait for drain before the next picture,
    // even if an intervening status message fits into the socket buffer.
    blocked ||= !headerReady || !bodyReady
    res.uncork()
  }
  function writePicture(picture: Picture) {
    const header = Buffer.alloc(legacy ? 4 : 14)
    if (!legacy) {
      header[4] = 2
      header[5] = picture.key ? 1 : 0
      header.writeDoubleBE(picture.ptsUs, 6)
    }
    write(header, picture.data)
  }
  function status(msg: object) {
    if (legacy) return
    const header = Buffer.alloc(5)
    header[4] = 1
    write(header, Buffer.from(JSON.stringify(msg)))
  }
  function key() {
    if (codec !== 'h264' || stopped || blocked || !needKey || performance.now() - lastKey < 900) return
    lastKey = performance.now()
    void api.post('/v1/screen/sources/' + id + '/key').catch(() => {})
  }
  function takePicture() {
    const { picture } = pending.shift()!
    queuedBytes -= picture.data.length
    return picture
  }
  function trim(now: number) {
    // A single missed H.264 delta breaks its dependents. After real overflow,
    // resume only at a recent buffered keyframe or request a new one on drain.
    while (
      pending.length &&
      (pending.length > maxQueuedFrames || queuedBytes > maxQueuedBytes || now - pending[0].at > maxQueuedMs)
    ) {
      takePicture()
      while (pending.length && !pending[0].picture.key) takePicture()
      if (!pending.length) needKey = true
    }
  }
  function drain() {
    if (res.destroyed || stopped) return stop()
    blocked = false
    try {
      trim(performance.now())
      while (!blocked && pending.length) writePicture(takePicture())
      key()
    } catch {
      stop()
    }
  }
  res.on('drain', drain)
  upstream = api.stream(
    '/v1/screen/sources/' + id + '/stream?codec=' + video + '&max_fps=30&max_width=1920&max_height=1080',
    (chunk) => {
      try {
        for (const record of reader.push(chunk)) {
          if (stopped || res.destroyed) return stop()
          if (record.type === 'json') {
            const m = record.msg
            if (m.type === 'ended') {
              status({ type: m.reason === 'sharing_stopped' ? 'stopped' : 'ended' })
              return stop()
            }
            if (m.type === 'started') {
              if (m.source?.id !== id || !(m.codec === 'jpeg' || (format === 'annexb' && m.codec === 'h264')))
                return stop()
              codec = m.codec
              resetPictures()
              status({ type: 'started', codec, profile: String(m.codec_string ?? '').slice(0, 20) })
            } else if (m.type === 'stalled') {
              resetPictures()
              status({ type: 'stalled', reason: String(m.reason ?? '').slice(0, 32) })
            } else if (m.type === 'resumed') resetPictures()
            else if (m.type === 'stats' && !blocked)
              status({ type: 'stats', ms: m.latency_ms?.p50, dropped: m.dropped_percent })
            continue
          }
          if (!codec) continue
          if (!record.data.length || record.data.length + (legacy ? 0 : 10) > 16 * 1024 * 1024) {
            resetPictures()
            key()
            continue
          }
          if (codec === 'h264' && needKey && !record.key) {
            key()
            continue
          }
          needKey = false
          if (!blocked) writePicture(record)
          else if (codec === 'h264') {
            // A burst of complete records in one read can arrive before
            // Node's next drain event. JPEGs remain independently skippable.
            const at = performance.now()
            pending.push({ picture: record, at })
            queuedBytes += record.data.length
            trim(at)
          }
        }
      } catch {
        stop()
      }
    },
    (err) => {
      if (err?.code === 'conflict') status({ type: 'conflict' })
      stop()
    },
  )
  if (stopped) upstream.close()
}
