import type { ImageSegmenter } from '@mediapipe/tasks-vision'
import type { CamSettings } from '../../shared/phoneCam'
import { openCameraVideo } from './cameraVideo'

type Options = Pick<CamSettings, 'background' | 'backgroundImage' | 'backgroundVideo'>
export interface CameraEffect {
  paint(source: CanvasImageSource, canvas: HTMLCanvasElement): void
  close(): void
}

// The selfie model reports one probability per pixel. Feather just the transition
// between background and subject. Reuse the mask's ImageData between frames.
export function writePersonAlpha(mask: Float32Array, rgba: Uint8ClampedArray): void {
  if (mask.length * 4 !== rgba.length) throw Error('Wrong camera mask size')
  for (let i = 0; i < mask.length; i++) {
    const t = Math.max(0, Math.min(1, (mask[i] - 0.32) / 0.48))
    rgba[4 * i + 3] = 255 * t * t * (3 - 2 * t)
  }
}

function layer(width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw Error('Camera processing is unavailable')
  return ctx
}

// The desktop app runs under file://. XHR can read a packaged file in Electron
// even on builds in which fetch() does not support local file URLs.
function readModel(path: string): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('GET', path)
    request.responseType = 'arraybuffer'
    request.onerror = () => reject(Error('Camera model unavailable'))
    request.onload = () => {
      if ((request.status === 200 || request.status === 0) && request.response?.byteLength) resolve(new Uint8Array(request.response))
      else reject(Error('Camera model unavailable'))
    }
    request.send()
  })
}

// MediaPipe's classic script loader is shared by all previews in this window.
// Serialize only initialization. The capture process has its own JS environment.
let loading = Promise.resolve()
function loadSegmenter(): Promise<ImageSegmenter> {
  const result = loading.then(async () => {
    const { ImageSegmenter } = await import('@mediapipe/tasks-vision')
    const asset = (name: string) => new URL((location.pathname.endsWith('/camera.html') ? './' : './camera/') + name, document.baseURI).href
    return ImageSegmenter.createFromOptions(
      { wasmLoaderPath: asset('vision_wasm_internal.js'), wasmBinaryPath: asset('vision_wasm_internal.wasm') },
      {
        baseOptions: { modelAssetBuffer: await readModel(asset('selfie_segmenter.tflite')), delegate: 'CPU' },
        outputConfidenceMasks: true,
        outputCategoryMask: false,
        runningMode: 'VIDEO',
      },
    )
  })
  loading = result.then(() => undefined, () => undefined)
  return result
}

// The source is already upright. Both preview and broadcast crop the final composite,
// so the replacement stays upright and follows the same zoom and corner radius.
export async function createCameraEffect(settings: Options, externalVideo?: HTMLVideoElement, signal?: AbortSignal): Promise<CameraEffect> {
  if (settings.background !== 'blur' && settings.background !== 'replace') throw Error('Select a camera background')
  const picture = settings.background === 'replace' && !externalVideo && !settings.backgroundVideo ? new Image() : null
  if (picture) {
    if (!settings.backgroundImage?.startsWith('data:image/jpeg;base64,')) throw Error('Choose a background image')
    picture.src = settings.backgroundImage
    await picture.decode()
  }
  const input = layer(256, 256)
  const mask = layer(256, 256)
  const alpha = mask.createImageData(256, 256)
  const foreground = layer(1, 1)
  // The local studio can bring its own decoded clip. Windows opens the
  // selected silent asset here, once per preview or active program camera.
  const clip = settings.background === 'replace' && !externalVideo && settings.backgroundVideo
    ? await openCameraVideo(settings.backgroundVideo, signal) : undefined
  const video = settings.background === 'replace' ? externalVideo ?? clip?.video : undefined
  const segmenter = await loadSegmenter().catch(error => {
    clip?.close()
    throw error
  })
  let timestamp = -1
  return {
    paint(source, canvas) {
      const { width, height } = canvas
      const out = canvas.getContext('2d')
      if (!out || !width || !height) throw Error('Camera picture unavailable')
      if (video?.error) throw Error('Background media unavailable')
      // At the loop boundary Chromium may seek before the next frame is
      // ready. Retain the last complete composite, never an unmasked frame.
      if (video && video.readyState < 2) return
      input.drawImage(source, 0, 0, 256, 256)
      timestamp = Math.max(timestamp + 1, Math.round(performance.now()))
      let ready = false
      segmenter.segmentForVideo(input.canvas, timestamp, (result) => {
        const probability = result.confidenceMasks?.[0]
        if (!probability) throw Error('Camera mask unavailable')
        writePersonAlpha(probability.getAsFloat32Array(), alpha.data)
        mask.putImageData(alpha, 0, 0)
        ready = true
      })
      if (!ready) throw Error('No camera mask produced')
      if (foreground.canvas.width !== width || foreground.canvas.height !== height) {
        foreground.canvas.width = width
        foreground.canvas.height = height
      }
      foreground.globalCompositeOperation = 'copy'
      foreground.drawImage(mask.canvas, 0, 0, width, height)
      foreground.globalCompositeOperation = 'source-in'
      foreground.drawImage(source, 0, 0, width, height)
      const backdrop = video ?? picture
      if (backdrop) {
        const bw = video?.videoWidth ?? picture?.naturalWidth ?? 0
        const bh = video?.videoHeight ?? picture?.naturalHeight ?? 0
        if (!bw || !bh) throw Error('Background media unavailable')
        const scale = Math.max(width / bw, height / bh)
        const w = bw * scale, h = bh * scale
        out.drawImage(backdrop, (width - w) / 2, (height - h) / 2, w, h)
      } else {
        // Blur the reduced picture, with overscan to avoid transparent borders.
        out.save()
        const radius = Math.max(3, height / 40)
        const pad = 3 * radius
        out.fillStyle = '#171a20'
        out.fillRect(0, 0, width, height)
        out.filter = 'blur(' + radius + 'px)'
        out.drawImage(input.canvas, -pad, -pad, width + 2 * pad, height + 2 * pad)
        out.restore()
      }
      out.drawImage(foreground.canvas, 0, 0)
    },
    close() {
      clip?.close()
      segmenter.close()
    },
  }
}
