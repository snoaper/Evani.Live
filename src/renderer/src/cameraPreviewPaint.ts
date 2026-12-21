import type { CamSettings } from '../../shared/phoneCam'
import { createCameraEffect } from './cameraEffect'

// Keep raw pixels off the visible canvas while a background is selected.
// The webcam can instead deliver the already-composited stream picture
// (packet 6). In that case there is no second segmentation pass.
export function cameraPreviewPaint(
  canvas: HTMLCanvasElement,
  settings: CamSettings | undefined,
  note: (text: string) => void,
) {
  const context = canvas.getContext('2d', { alpha: false, desynchronized: true })
  const enabled = !!settings?.background && settings.background !== 'off'
  let closed = false
  let started = false
  let effect: Awaited<ReturnType<typeof createCameraEffect>> | undefined
  let source: HTMLCanvasElement | undefined
  let last = ''
  function status(text: string) {
    if (closed || text === last) return
    last = text
    note(text)
  }
  function fail() {
    status('Camera effect unavailable in preview.')
    effect?.close()
    effect = undefined
  }
  function paint(frame: VideoFrame | ImageBitmap, width: number, height: number, processed = false) {
    if (closed || !context) return
    // Drop a final composited packet from before an Off switch.
    if (processed && !enabled) return
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
    if (!enabled || processed) {
      context.drawImage(frame, 0, 0)
      status('')
      return
    }
    if (!started) {
      started = true
      status('Preparing camera background…')
      createCameraEffect(settings).then((model) => {
        if (closed) model.close()
        else effect = model
      }, fail)
    }
    if (!effect) return
    try {
      // Rotate the subject before segmentation so the backdrop stays upright.
      if (settings.turn) {
        source ??= document.createElement('canvas')
        if (source.width !== width || source.height !== height) {
          source.width = width
          source.height = height
        }
        const input = source.getContext('2d', { alpha: false })
        if (!input) return fail()
        input.setTransform(-1, 0, 0, -1, width, height)
        input.drawImage(frame, 0, 0)
      }
      effect.paint(source ?? frame, canvas)
      status('')
    } catch {
      fail()
    }
  }
  function close() {
    closed = true
    effect?.close()
    effect = undefined
    source = undefined
  }
  return { paint, close }
}
