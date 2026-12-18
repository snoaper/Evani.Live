import type { LayoutBox } from '../src/shared/liveLayout'

export interface PortraitLayout {
  crop: number
  x: number
  y: number
  camera: LayoutBox
}
export const defaultPortrait: PortraitLayout = {
  crop: 0.5,
  x: 0.5,
  y: 0.08,
  camera: { x: 0.18, y: 0.7, w: 0.64, h: 0.27 },
}
const unit = (value: unknown, fallback: number, min = 0, max = 1) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback

export function cleanPortrait(value: unknown): PortraitLayout {
  const d = defaultPortrait
  const v = (value ?? {}) as Partial<PortraitLayout>
  const c = v.camera
  const w = unit(c?.w, d.camera.w, 0.12)
  const h = unit(c?.h, d.camera.h, 0.08)
  return {
    crop: unit(v.crop, d.crop),
    x: unit(v.x, d.x),
    y: unit(v.y, d.y),
    camera: { w, h, x: Math.min(1 - w, unit(c?.x, d.camera.x)), y: Math.min(1 - h, unit(c?.y, d.camera.y)) },
  }
}

// Work in fractions of the portrait output so drafts survive a resolution or source change.
// Interpolate uniform scale between contain and cover, then place any overhang or spare space.
export function screenRect(p: PortraitLayout, aspect: number): LayoutBox {
  const ratio = aspect / (9 / 16)
  const height = 1 / ratio
  const h = Math.min(1, height) + Math.abs(1 - height) * p.crop
  const w = h * ratio
  return { x: (1 - w) * p.x, y: (1 - h) * p.y, w, h }
}

export type Layer = 'screen' | 'camera' | 'resize'
export function moveLayer(p: PortraitLayout, layer: Layer, dx: number, dy: number, aspect: number) {
  const b = p.camera
  if (layer === 'camera') return cleanPortrait({ ...p, camera: { ...b, x: b.x + dx, y: b.y + dy } })
  if (layer === 'resize')
    return cleanPortrait({ ...p, camera: { ...b, w: Math.min(1 - b.x, b.w + dx), h: Math.min(1 - b.y, b.h + dy) } })
  const r = screenRect(p, aspect)
  const shift = (from: number, delta: number, length: number) =>
    Math.abs(1 - length) < 1e-5 ? from : from + delta / (1 - length)
  return cleanPortrait({ ...p, x: shift(p.x, dx, r.w), y: shift(p.y, dy, r.h) })
}

export function paintScreen(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  aspect: number,
  p: PortraitLayout,
) {
  const r = screenRect(p, aspect)
  const { width: w, height: h } = ctx.canvas
  ctx.drawImage(source, r.x * w, r.y * h, r.w * w, r.h * h)
}
