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
  let loading: AbortController | undefined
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
  function releaseEffect() {
    loading?.abort()
    loading = undefined
    effect?.close()
    effect = undefined
    source = undefined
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
      // The program camera now provides the composite. Retire any local
      // decoder and mask model that were active before the handoff.
      if (loading) releaseEffect()
      context.drawImage(frame, 0, 0)
      status('')
      return
    }
    if (!loading) {
      const request = loading = new AbortController()
      status('Preparing camera background…')
      createCameraEffect(settings, undefined, request.signal).then((model) => {
        if (closed || loading !== request) model.close()
        else effect = model
      }, () => { if (loading === request) fail() })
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
    releaseEffect()
  }
  return { paint, close }
}
