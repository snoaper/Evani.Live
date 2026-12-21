import { cameraVideoUrl } from '../../shared/cameraVideo'

const unavailable = () => Error('Could not play this background. Choose an H.264 MP4 or WebM video.')

// The same playback path is used by the on-air compositor and preview.
// Set muted before src/play, even though the importer removes audio tracks.
export async function openCameraVideo(id: string, signal?: AbortSignal) {
  const url = cameraVideoUrl(id)
  if (signal?.aborted) throw unavailable()
  const video = document.createElement('video')
  video.defaultMuted = video.muted = true
  video.volume = 0
  video.loop = video.playsInline = true
  video.crossOrigin = 'anonymous'
  video.preload = 'auto'
  video.disablePictureInPicture = true
  let closed = false
  function close() {
    if (closed) return
    closed = true
    signal?.removeEventListener('abort', close)
    video.pause()
    video.removeAttribute('src')
    video.load()
  }
  signal?.addEventListener('abort', close, { once: true })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    video.src = url
    await Promise.race([
      video.play(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(unavailable()), 12000)
      }),
    ])
    if (closed || video.error || !video.videoWidth || !video.videoHeight || video.readyState < 2) throw unavailable()
    return { video, close }
  } catch {
    close()
    throw unavailable()
  } finally {
    clearTimeout(timer)
  }
}

// Check decoding and cross-origin canvas readback before replacing an active
// camera. A failed selection leaves the current effect and feed untouched.
export async function checkCameraVideo(id: string) {
  const clip = await openCameraVideo(id)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const ctx = canvas.getContext('2d')
    if (!ctx) throw unavailable()
    ctx.drawImage(clip.video, 0, 0, 1, 1)
    ctx.getImageData(0, 0, 1, 1)
  } catch {
    throw unavailable()
  } finally {
    clip.close()
  }
}
