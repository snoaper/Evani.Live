import type { LayoutBox } from './liveLayout'

export interface CameraCrop {
  // Radius as a percent of the shorter edge. Focus is a fraction of the
  // spill on each axis, keeping the picture inside its mask at every zoom.
  radius: number
  zoom: number
  focusX: number
  focusY: number
}
export interface CameraFrame {
  box: LayoutBox
  crop: CameraCrop
}
export const defaultCrop: CameraCrop = { radius: 12, zoom: 1, focusX: 0.5, focusY: 0.5 }
export const defaultFrame: CameraFrame = { box: { x: 0.73, y: 0.05, w: 0.24, h: 0.24 }, crop: defaultCrop }
const within = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
const number = (n: unknown, lo: number, hi: number, fallback: number) =>
  typeof n === 'number' && Number.isFinite(n) ? within(n, lo, hi) : fallback
export function cleanCrop(value: unknown, base: CameraCrop = defaultCrop): CameraCrop {
  const c = (value && typeof value === 'object' ? value : {}) as Partial<CameraCrop>
  return {
    radius: number(c.radius, 0, 50, base.radius),
    zoom: number(c.zoom, 1, 4, base.zoom),
    focusX: number(c.focusX, 0, 1, base.focusX),
    focusY: number(c.focusY, 0, 1, base.focusY),
  }
}
export function cameraFrameOf(value: unknown): CameraFrame {
  const v = (value && typeof value === 'object' ? value : {}) as Partial<CameraFrame>
  const b = v.box
  const w = number(b?.w, 0.05, 1, defaultFrame.box.w),
    h = number(b?.h, 0.05, 1, defaultFrame.box.h)
  return {
    box: {
      x: within(number(b?.x, 0, 1, defaultFrame.box.x), 0, 1 - w),
      y: within(number(b?.y, 0, 1, defaultFrame.box.y), 0, 1 - h),
      w,
      h,
    },
    crop: cleanCrop(v.crop),
  }
}
const aspect = 16 / 9
export function cameraGeometry(frame: CameraFrame, videoAspect: number, canvasAspect = aspect) {
  const { box: b, crop: c } = frame
  const ratio = (videoAspect > 0 ? videoAspect : aspect) / canvasAspect
  const w = Math.max(b.w, b.h * ratio) * c.zoom,
    h = w / ratio
  return { x: b.x - (w - b.w) * c.focusX, y: b.y - (h - b.h) * c.focusY, w, h }
}
export const handles = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const
export type CameraAction = (typeof handles)[number] | 'move' | 'pan'
const focus = (before: number, start: number, image: number, box: number) =>
  image - box < 0.00001 ? 0.5 : within((before - start) / (image - box), 0, 1)
export function dragCamera(
  from: CameraFrame,
  action: CameraAction,
  dx: number,
  dy: number,
  ratio: number,
): CameraFrame {
  const { box: b, crop } = from
  if (action === 'move')
    return { ...from, box: { ...b, x: within(b.x + dx, 0, 1 - b.w), y: within(b.y + dy, 0, 1 - b.h) } }
  const prev = cameraGeometry(from, ratio)
  if (action === 'pan')
    return {
      box: b,
      crop: { ...crop, focusX: focus(b.x, prev.x + dx, prev.w, b.w), focusY: focus(b.y, prev.y + dy, prev.h, b.h) },
    }
  const x = action.includes('w') ? within(b.x + dx, 0, b.x + b.w - 0.05) : b.x
  const y = action.includes('n') ? within(b.y + dy, 0, b.y + b.h - 0.05) : b.y
  const endX = action.includes('e') ? within(b.x + b.w + dx, x + 0.05, 1) : b.x + b.w
  const endY = action.includes('s') ? within(b.y + b.h + dy, y + 0.05, 1) : b.y + b.h
  const box = { x, y, w: endX - x, h: endY - y }
  // Moving an edge changes the crop window. Hold the underlying picture
  // still whenever it covers the new area. Enlarge uniformly only if needed.
  const baseline = cameraGeometry({ box, crop: defaultCrop }, ratio)
  const zoom = within(prev.w / baseline.w, 1, 4)
  return {
    box,
    crop: {
      ...crop,
      zoom,
      focusX: focus(x, prev.x, baseline.w * zoom, box.w),
      focusY: focus(y, prev.y, baseline.h * zoom, box.h),
    },
  }
}
export const frameShapes = { Wide: 16 / 9, Square: 1, Portrait: 9 / 16, Circle: 1 }
export function shapeCamera(from: CameraFrame, shape: keyof typeof frameShapes): CameraFrame {
  const { box: b, crop } = from,
    ratio = frameShapes[shape] / aspect
  const h = within(Math.sqrt((b.w * b.h) / ratio), 0.05 / ratio, 1),
    w = h * ratio
  const x = within(b.x + b.w / 2 - w / 2, 0, 1 - w),
    y = within(b.y + b.h / 2 - h / 2, 0, 1 - h)
  return {
    box: { x, y, w, h },
    crop: {
      ...crop,
      zoom: 1,
      focusX: 0.5,
      focusY: 0.5,
      radius: shape === 'Circle' ? 50 : crop.radius === 50 ? defaultCrop.radius : crop.radius,
    },
  }
}
export function frameRadius({ box, crop }: CameraFrame) {
  const ratio = (box.w * aspect) / box.h
  return Math.min(1, 1 / ratio) * crop.radius + '% / ' + Math.min(1, ratio) * crop.radius + '%'
}
