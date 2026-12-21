import { createCameraEffect, type CameraEffect } from '../src/renderer/src/cameraEffect'
import { cameraKey } from './cameraPresets'

function videoElement() {
  const video = document.createElement('video')
  video.defaultMuted = true
  video.muted = true
  video.playsInline = true
  return video
}

async function photo(blob: Blob) {
  const bitmap = await createImageBitmap(blob)
  try {
    const canvas = document.createElement('canvas')
    const ratio = Math.min(1, 1920 / Math.max(bitmap.width, bitmap.height))
    canvas.width = Math.max(1, Math.round(bitmap.width * ratio))
    canvas.height = Math.max(1, Math.round(bitmap.height * ratio))
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx) throw Error()
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', 0.9)
  } finally {
    bitmap.close()
  }
}

// The camera belongs to the studio. Consume only its exact video track and
// return a second silent stream containing masked pixels. Never return raw
// frames on startup, decode errors or model failures.
export function startComposite(
  track: MediaStreamTrack,
  media: Blob | undefined,
  ready: (video: HTMLVideoElement) => void,
  fail: () => void,
) {
  let stopped = false
  let effect: CameraEffect | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  let movie: HTMLVideoElement | undefined
  let url: string | undefined
  let output: MediaStream | undefined
  const source = videoElement()
  const result = videoElement()
  const key = cameraKey(track)
  const label = track.label
  const timeout = setTimeout(failed, 20_000)
  function stop() {
    if (stopped) return
    stopped = true
    clearTimeout(timeout)
    clearInterval(timer)
    for (const player of [source, result, movie]) {
      if (!player) continue
      player.pause()
      player.srcObject = null
    }
    output?.getTracks().forEach((t) => t.stop())
    if (movie) {
      movie.removeAttribute('src')
      movie.load()
    }
    if (url) URL.revokeObjectURL(url)
    effect?.close()
  }
  function failed() {
    if (stopped) return
    stop()
    fail()
  }
  async function start() {
    source.srcObject = new MediaStream([track])
    await source.play()
    if (stopped) return
    let image: string | undefined
    if (media?.type.startsWith('video/')) {
      movie = videoElement()
      movie.loop = true
      movie.src = url = URL.createObjectURL(media)
      await movie.play()
      if (!movie.videoWidth || !movie.videoHeight) throw Error()
    } else if (media) image = await photo(media)
    if (stopped) return
    const engine = await createCameraEffect({ background: media ? 'replace' : 'blur', backgroundImage: image }, movie)
    if (stopped) {
      engine.close()
      return
    }
    effect = engine
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 1280 / Math.max(source.videoWidth, source.videoHeight))
    canvas.width = Math.round(source.videoWidth * scale)
    canvas.height = Math.round(source.videoHeight * scale)
    let lastPaint = Date.now()
    function paint() {
      if (stopped) return
      try {
        if (
          track.readyState !== 'live' ||
          !track.enabled ||
          track.muted ||
          cameraKey(track) !== key ||
          track.label !== label ||
          source.paused ||
          source.ended ||
          source.error ||
          source.readyState < 2 ||
          (movie && (movie.paused || movie.ended || movie.error))
        )
          throw Error()
        // A looping file may be seeking. Keep the last masked frame, never
        // substitute a camera picture while waiting for the next video frame.
        if (movie && movie.readyState < 2) {
          if (Date.now() - lastPaint > 2000) failed()
          return
        }
        engine.paint(source, canvas)
        lastPaint = Date.now()
      } catch {
        failed()
      }
    }
    paint()
    if (stopped) return
    output = canvas.captureStream(20)
    if (output.getTracks().length !== 1 || output.getVideoTracks().length !== 1) throw Error()
    result.srcObject = output
    timer = setInterval(paint, 50)
    await result.play()
    if (stopped) return
    clearTimeout(timeout)
    ready(result)
  }
  void start().catch(failed)
  return stop
}
