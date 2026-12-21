import type { PeerCallbacks, ProducerPeer, WindowsPeer } from '../../shared/liveProducer'
import { startProducerPeer } from '../../shared/producerPeer'
import { drawDirectorGrid } from '../../shared/directorGrid'
import type { DirectorBoard } from '../../shared/windowsProducerIPC'

interface WindowsMediaPeer extends WindowsPeer {
  board(data: DirectorBoard): void
}

// Only the encoder helper supplies media. No getUserMedia, screen picker,
// microphone monitor, or audio route to the speakers in this renderer.
export function startWindowsPeer(callbacks: PeerCallbacks, screen: boolean, director = false): WindowsMediaPeer {
  const ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' })
  const queue = new Set<AudioBufferSourceNode>()
  let next = 0
  let output: MediaStreamAudioDestinationNode
  let picture: CanvasRenderingContext2D | undefined
  let video: CanvasCaptureMediaStreamTrack | undefined
  let pending: HTMLImageElement | undefined
  let cancelBoard: (() => void) | undefined
  let peer: ProducerPeer | undefined
  let closed = false
  let speechGap = false

  function flush() {
    for (const node of queue) {
      node.onended = null
      node.stop()
      node.disconnect()
    }
    queue.clear()
    next = 0
  }
  function discardImage() {
    if (!pending) return
    pending.onload = pending.onerror = null
    pending.removeAttribute('src')
    pending = undefined
  }
  function close() {
    if (closed) return
    closed = true
    peer?.close()
    discardImage()
    cancelBoard?.()
    flush()
    video?.stop()
    output?.stream.getTracks().forEach((track) => track.stop())
    void ctx.close().catch(() => undefined)
  }
  function status(state: 'connected' | 'closed' | 'error') {
    if (closed) return
    if (state !== 'connected') close()
    callbacks.status(state)
  }
  try {
    output = ctx.createMediaStreamDestination()
    output.channelCount = 1
    const [track] = output.stream.getAudioTracks()
    if (screen) {
      const canvas = document.createElement('canvas')
      canvas.width = director ? 960 : 640
      canvas.height = director ? 540 : 360
      picture = canvas.getContext('2d', { alpha: false }) ?? undefined
      if (!picture) throw Error('Producer video unavailable.')
      video = canvas.captureStream(1).getVideoTracks()[0] as CanvasCaptureMediaStreamTrack
      if (!video) throw Error('Producer video unavailable.')
      video.contentHint = 'detail'
    }
    void ctx.resume().catch(() => status('error'))
    peer = startProducerPeer(track, video, {
      ...callbacks,
      status,
      hostSpeech(text, boundary) {
        if (closed) return
        if (ctx.state !== 'running') {
          speechGap = true
          return
        }
        callbacks.hostSpeech?.(text, boundary || speechGap)
        speechGap = false
      },
    })
    if (closed) peer.close()
  } catch (error) {
    close()
    throw error
  }

  function audio(base64: string) {
    if (closed || ctx.state !== 'running' || !base64 || base64.length > 42668) return
    let bytes: string
    try {
      bytes = atob(base64)
    } catch {
      return
    }
    if (!bytes.length || bytes.length % 2 || bytes.length > 32000) return
    // Keep at most the latest 400 ms even when the helper returns a full
    // second in one packet. Web Audio resamples 16 kHz mono to the RTC clock.
    const samples = Math.min(6400, bytes.length / 2)
    const buffer = ctx.createBuffer(1, samples, 16000)
    const pcm = buffer.getChannelData(0)
    for (let i = 0, j = bytes.length - 2 * samples; i < samples; i++, j += 2) {
      const value = bytes.charCodeAt(j) | (bytes.charCodeAt(j + 1) << 8)
      pcm[i] = (value >= 32768 ? value - 65536 : value) / 32768
    }
    const now = ctx.currentTime
    if (next - now > 0.3 || queue.size >= 6) flush()
    if (next < now + 0.003) next = now + 0.04
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(output)
    source.onended = () => {
      queue.delete(source)
      source.disconnect()
    }
    source.start(next)
    queue.add(source)
    next += buffer.duration
  }

  function frame(dataURL: string) {
    if (
      director ||
      closed ||
      !picture ||
      !video ||
      dataURL.length >= 400000 ||
      !dataURL.startsWith('data:image/jpeg;base64,/9j/')
    )
      return
    discardImage()
    const image = new Image()
    pending = image
    const sent = performance.now()
    image.onerror = () => {
      if (pending === image) discardImage()
    }
    image.onload = () => {
      if (closed || pending !== image || !picture || !video) return
      const { naturalWidth: w, naturalHeight: h } = image
      try {
        if (!w || !h || w > 640 || h > 640 || performance.now() - sent >= 1200) return
        const scale = Math.min(640 / w, 360 / h)
        const width = Math.round(w * scale)
        const height = Math.round(h * scale)
        picture.clearRect(0, 0, 640, 360)
        picture.drawImage(image, (640 - width) / 2, (360 - height) / 2, width, height)
        video.requestFrame?.()
      } catch {
        status('error')
      } finally {
        discardImage()
      }
    }
    image.src = dataURL
  }

  // Decode one batch into the private canvas. A missing camera leaves its
  // slot empty. It must not delay the other feeds or retain an old picture.
  function board(data: DirectorBoard) {
    if (!director || closed || !picture || !video) return
    cancelBoard?.()
    const sent = performance.now()
    let active = true
    const images = new Set<HTMLImageElement>()
    const sources: Parameters<typeof drawDirectorGrid>[2] = []
    let program: HTMLImageElement | null = null
    let reading = true
    const cancel = () => {
      active = false
      clearTimeout(timer)
      for (const image of images) {
        image.onload = image.onerror = null
        image.removeAttribute('src')
      }
      images.clear()
      cancelBoard = undefined
    }
    const finish = () => {
      if (!active) return
      try {
        if (closed || !picture || !video || performance.now() - sent >= 1200) return
        drawDirectorGrid(picture, program, sources)
        video.requestFrame?.()
      } catch {
        status('error')
      } finally {
        cancel()
      }
    }
    const timer = setTimeout(finish, 600)
    cancelBoard = cancel
    const read = (url: string, take: (image: HTMLImageElement) => void) => {
      if (url.length >= 400000 || !url.startsWith('data:image/jpeg;base64,/9j/')) return
      const image = new Image()
      images.add(image)
      const done = (ok: boolean) => {
        if (!active || !images.delete(image)) return
        image.onload = image.onerror = null
        if (ok && image.naturalWidth && image.naturalWidth <= 640 && image.naturalHeight && image.naturalHeight <= 640)
          take(image)
        if (!reading && !images.size) finish()
      }
      image.onload = () => done(true)
      image.onerror = () => done(false)
      image.src = url
    }
    if (data.program)
      read(data.program, (image) => {
        program = image
      })
    for (const { kind, slot, data: url } of data.sources.slice(0, 8)) {
      if ((kind === 'camera' || kind === 'screen') && Number.isInteger(slot) && slot >= 1 && slot <= 4)
        read(url, (image) => sources.push({ kind, slot, image }))
    }
    reading = false
    if (!images.size) finish()
  }

  return {
    audio,
    frame,
    board,
    context(data) {
      if (!closed) peer?.context(data)
    },
    close,
  }
}
