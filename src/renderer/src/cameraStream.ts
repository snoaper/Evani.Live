import { createCameraEffect, type CameraEffect } from './cameraEffect'

// Only this off-screen renderer does live inference. The studio can be minimized,
// switch tabs or close its camera preview without interrupting the broadcast.
window.addEventListener('message', (event) => {
  if (event.source !== window || event.data !== 'evani:camera-port' || !event.ports[0]) return
  const port = event.ports[0]
  const canvas = document.createElement('canvas')
  const lifetime = new AbortController()
  let effect: CameraEffect | undefined
  port.onmessage = async ({ data }) => {
    try {
      if (!effect) {
        effect = await createCameraEffect(data, undefined, lifetime.signal)
        if (lifetime.signal.aborted) return effect.close()
        port.postMessage('ready')
        return
      }
      const frame = await createImageBitmap(new Blob([data], { type: 'image/jpeg' }))
      try {
        if (canvas.width !== frame.width || canvas.height !== frame.height) {
          canvas.width = frame.width
          canvas.height = frame.height
        }
        effect.paint(frame, canvas)
      } finally {
        frame.close()
      }
      const jpeg = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.95))
      if (!jpeg) throw Error('Could not encode camera frame')
      const result = await jpeg.arrayBuffer()
      port.postMessage(result, [result])
    } catch {
      port.postMessage('failed')
    }
  }
  window.addEventListener('pagehide', () => {
    lifetime.abort()
    effect?.close()
  }, { once: true })
}, { once: true })
