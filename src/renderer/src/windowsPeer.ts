import type { PeerCallbacks, ProducerPeer, WindowsPeer } from '../../shared/liveProducer'
import { startProducerPeer } from '../../shared/producerPeer'

// Only the encoder helper supplies media. No getUserMedia, screen picker,
// microphone monitor, or audio route to the speakers in this renderer.
export function startWindowsPeer(callbacks: PeerCallbacks, screen: boolean): WindowsPeer {
  const ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' })
  const queue = new Set<AudioBufferSourceNode>()
  let next = 0
  let output: MediaStreamAudioDestinationNode
  let picture: CanvasRenderingContext2D | undefined
  let video: CanvasCaptureMediaStreamTrack | undefined
  let pending: HTMLImageElement | undefined
  let peer: ProducerPeer | undefined
  let closed = false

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
      canvas.width = 640
      canvas.height = 360
      picture = canvas.getContext('2d', { alpha: false }) ?? undefined
      if (!picture) throw Error('Producer video unavailable.')
      video = canvas.captureStream(1).getVideoTracks()[0] as CanvasCaptureMediaStreamTrack
      if (!video) throw Error('Producer video unavailable.')
      video.contentHint = 'detail'
    }
    void ctx.resume().catch(() => status('error'))
    peer = startProducerPeer(track, video, { ...callbacks, status })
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
    if (closed || !picture || !video || dataURL.length >= 400000 || !dataURL.startsWith('data:image/jpeg;base64,/9j/'))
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

  return {
    audio,
    frame,
    context(data) {
      if (!closed) peer?.context(data)
    },
    close,
  }
}
