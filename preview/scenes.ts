import type { CameraFrame } from '../src/shared/cameraFrame'
import { drawCamera } from './captureHealth'

export const studioScenes = [
  { id: 'full', name: 'Screen only' },
  { id: 'cameraCorner', name: 'Screen + camera' },
  { id: 'cameraOnly', name: 'Camera only' },
  { id: 'break', name: 'Break' },
]
export type ProgramMode = 'normal' | 'cameraOnly' | 'break'
export const fullCamera: CameraFrame = {
  box: { x: 0, y: 0, w: 1, h: 1 },
  crop: { radius: 0, zoom: 1, focusX: 0.5, focusY: 0.5 },
}

// Closed scenes never fall through to a shared desktop, even on a lost camera.
export function drawClosedScene(
  ctx: CanvasRenderingContext2D,
  mode: ProgramMode,
  camera: HTMLVideoElement | undefined,
  w: number,
  h: number,
) {
  if (mode === 'normal') return false
  ctx.fillStyle = '#101821'
  ctx.fillRect(0, 0, w, h)
  if (mode === 'cameraOnly' && drawCamera(ctx, camera, fullCamera, w, h)) return true
  ctx.fillStyle = 'white'
  ctx.textAlign = 'center'
  ctx.font = 'bold ' + Math.min(h / 12, w / 12) + 'px system-ui'
  ctx.fillText(mode === 'break' ? 'Be right back' : 'Camera unavailable', w / 2, h / 2)
  return true
}
