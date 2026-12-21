import type { CameraFrame } from '../src/shared/cameraFrame'
import { drawCamera } from './captureHealth'

export const studioScenes = [
  { id: 'full', name: 'Screen only' },
  { id: 'cameraCorner', name: 'Screen + camera' },
  { id: 'cameraOnly', name: 'Camera only' },
  { id: 'twoCameras', name: 'Two cameras' },
  { id: 'break', name: 'Break' },
]
export type ProgramMode = 'normal' | 'cameraOnly' | 'twoCameras' | 'break'
export const fullCamera: CameraFrame = {
  box: { x: 0, y: 0, w: 1, h: 1 },
  crop: { radius: 0, zoom: 1, focusX: 0.5, focusY: 0.5 },
}

const sideBySide = [
  { box: { x: 0, y: 0, w: 0.5, h: 1 }, crop: fullCamera.crop },
  { box: { x: 0.5, y: 0, w: 0.5, h: 1 }, crop: fullCamera.crop },
]
const stacked = [
  { box: { x: 0, y: 0, w: 1, h: 0.5 }, crop: fullCamera.crop },
  { box: { x: 0, y: 0.5, w: 1, h: 0.5 }, crop: fullCamera.crop },
]

// Use only the outputs of the two background pipelines. A disconnected
// video can still have a decoded frame after its stream is detached.
function playing(video?: HTMLVideoElement) {
  return video?.paused || video?.ended || video?.srcObject === null ? undefined : video
}

// Closed scenes never fall through to a shared desktop, even on a lost camera.
export function drawClosedScene(
  ctx: CanvasRenderingContext2D,
  mode: ProgramMode,
  camera: HTMLVideoElement | undefined,
  w: number,
  h: number,
  secondCamera?: HTMLVideoElement,
) {
  if (mode === 'normal') return false
  ctx.fillStyle = '#101821'
  ctx.fillRect(0, 0, w, h)
  if (mode === 'cameraOnly' && drawCamera(ctx, camera, fullCamera, w, h)) return true
  if (mode === 'twoCameras') {
    const first = playing(camera)
    const second = playing(secondCamera)
    const [a, b] = w >= h ? sideBySide : stacked
    if (first && second && first !== second && drawCamera(ctx, first, a, w, h)) {
      if (drawCamera(ctx, second, b, w, h)) return true
      // The second feed dropped. Clear the first half before reframing it.
      ctx.fillRect(0, 0, w, h)
      if (drawCamera(ctx, first, fullCamera, w, h)) return true
    } else if (drawCamera(ctx, second ?? first, fullCamera, w, h)) return true
  }
  ctx.fillStyle = 'white'
  ctx.textAlign = 'center'
  ctx.font = 'bold ' + Math.min(h / 12, w / 12) + 'px system-ui'
  ctx.fillText(mode === 'break' ? 'Be right back' : 'Camera unavailable', w / 2, h / 2)
  return true
}
