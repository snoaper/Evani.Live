import { LAYOUT_PRESETS, PRESET_LABEL, type LayoutPreset } from '../../../shared/liveLayout'
import { useRef, type PointerEvent, type KeyboardEvent, type ReactNode } from 'react'
import {
  defaultFrame,
  dragCamera,
  frameRadius,
  frameShapes,
  handles,
  shapeCamera,
  type CameraAction,
  type CameraFrame,
} from '../../../shared/cameraFrame'
import './cameraFrame.css'

type Props = { frame: CameraFrame; change: (frame: CameraFrame, commit: boolean) => void }
interface FrameHandleProps extends Props {
  active: boolean
  edit: boolean
  pan?: boolean
  aspect: number
  onEdit?: () => void
  zIndex?: number
}
const labels = {
  nw: 'top left',
  n: 'top',
  ne: 'top right',
  e: 'right',
  se: 'bottom right',
  s: 'bottom',
  sw: 'bottom left',
  w: 'left',
}
export function CameraHandles({ frame, change, active, edit, pan, aspect, onEdit, zIndex }: FrameHandleProps) {
  const drag = useRef<{
    initial: CameraFrame
    last: CameraFrame
    x: number
    y: number
    rect: DOMRect
    action: CameraAction
    pointer: number
  } | null>(null)
  function start(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || drag.current) return
    const target = e.currentTarget,
      rect = target.parentElement?.getBoundingClientRect()
    if (!rect?.width || !rect.height) return
    const action = (e.target as HTMLElement).dataset.edge as CameraAction | undefined
    drag.current = {
      initial: frame,
      last: frame,
      x: e.clientX,
      y: e.clientY,
      rect,
      action: action ?? (pan ? 'pan' : 'move'),
      pointer: e.pointerId,
    }
    target.setPointerCapture(e.pointerId)
    target.focus({ preventScroll: true })
    e.preventDefault()
    e.stopPropagation()
    if (!edit) onEdit?.()
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current
    if (!d || d.pointer !== e.pointerId) return
    d.last = dragCamera(
      d.initial,
      d.action,
      (e.clientX - d.x) / d.rect.width,
      (e.clientY - d.y) / d.rect.height,
      aspect,
    )
    change(d.last, false)
  }
  function finish(e: PointerEvent<HTMLDivElement>, cancel = false) {
    const d = drag.current
    if (!d || d.pointer !== e.pointerId) return
    drag.current = null
    if (d.last !== d.initial) change(cancel ? d.initial : d.last, true)
  }
  function key(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onEdit?.()
      return
    }
    const x = Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')
    const y = Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp')
    if (!x && !y) return
    e.preventDefault()
    e.stopPropagation()
    const amount = e.shiftKey ? 10 : 1
    change(
      dragCamera(frame, e.altKey ? 'se' : pan ? 'pan' : 'move', (amount * x) / 1280, (amount * y) / 720, aspect),
      true,
    )
  }
  const b = frame.box
  return (
    <div
      className={'ev-camera-frame' + (edit ? ' editing' : '') + (pan ? ' panning' : '')}
      data-test="live-stage-camera"
      role="button"
      aria-label="Move camera frame"
      tabIndex={0}
      title="Drag to move. Resize from any edge. Arrow keys move, Alt + arrows resize."
      style={{ left: b.x * 100 + '%', top: b.y * 100 + '%', width: b.w * 100 + '%', height: b.h * 100 + '%', zIndex }}
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={finish}
      onPointerCancel={(e) => finish(e, true)}
      onLostPointerCapture={(e) => finish(e, true)}
      onKeyDown={key}
    >
      {!active && (
        <div className="ev-camera-place" style={{ borderRadius: frameRadius(frame) }}>
          Camera off
        </div>
      )}
      {handles.map((edge) => (
        <span key={edge} className={'ev-edge ev-' + edge} data-edge={edge} title={'Crop ' + labels[edge]} />
      ))}
    </div>
  )
}
export function CropControls({ frame, change }: { frame: CameraFrame; change: Props['change'] }) {
  const { crop: c, box: b } = frame
  const pending = useRef<CameraFrame | null>(null)
  const commit = () => {
    const value = pending.current
    pending.current = null
    if (value) change(value, true)
  }
  const range = (name: string, key: 'radius' | 'zoom', min: number, max: number, step: number) => (
    <label className="ev-frame-slider">
      <span>
        {name}
        <output>{key === 'radius' ? Math.round(c.radius) + '%' : Math.round(c.zoom * 100) + '%'}</output>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        aria-label={name}
        value={c[key]}
        onChange={(e) => {
          pending.current = { ...frame, crop: { ...c, [key]: Number(e.currentTarget.value) } }
          change(pending.current, false)
        }}
        onPointerUp={commit}
        onPointerCancel={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
    </label>
  )
  return (
    <div className="ev-crop-controls">
      <div className="ev-shapes">
        {(Object.keys(frameShapes) as (keyof typeof frameShapes)[]).map((name) => {
          const match =
            Math.abs((b.w * 16) / (9 * b.h) - frameShapes[name]) < 0.005 &&
            (name === 'Circle' ? c.radius === 50 : name !== 'Square' || c.radius < 50)
          return (
            <button
              type="button"
              key={name}
              onClick={() => change(shapeCamera(frame, name), true)}
              aria-pressed={match}
            >
              <span className={'ev-shape ev-shape-' + name} aria-hidden="true" />
              {name}
            </button>
          )
        })}
      </div>
      {range('Round corners', 'radius', 0, 50, 1)}
      {range('Zoom', 'zoom', 1, 4, 0.01)}
    </div>
  )
}
export function CameraLayoutPanel(
  p: Props & {
    active: boolean
    pan: boolean
    setPan: (yes: boolean) => void
    close: () => void
    toggleCamera: () => void
    busy: boolean
    live: boolean
    background?: ReactNode
    arrange: (id: LayoutPreset) => void
  },
) {
  return (
    <aside
      className="ev-checkout ev-layout"
      aria-label="Camera layout"
      onKeyDown={(e) => {
        if (e.key === 'Escape') p.close()
      }}
    >
      <header>
        <h2>Camera layout</h2>
        <button aria-label="Close layout" onClick={p.close}>
          ×
        </button>
      </header>
      <p>{p.live ? 'Changes are live. ' : ''}Drag the frame to move it. Pull any edge to crop the picture.</p>
      <label className="ev-line">
        Placement
        <select value="" disabled={p.busy} onChange={(event) => p.arrange(event.currentTarget.value as LayoutPreset)}>
          <option value="" disabled>
            Apply preset…
          </option>
          {LAYOUT_PRESETS.map((id) => (
            <option key={id} value={id}>
              {PRESET_LABEL[id]}
              {id !== 'full' && !p.active ? ' · camera on' : ''}
            </option>
          ))}
        </select>
      </label>
      <CropControls frame={p.frame} change={p.change} />
      {p.background}
      <div className="ev-position">
        <button aria-pressed={!p.pan} onClick={() => p.setPan(false)}>
          Move frame
        </button>
        <button aria-pressed={p.pan} onClick={() => p.setPan(true)}>
          Reframe video
        </button>
      </div>
      <p>
        {p.pan
          ? 'Drag inside the frame to move your picture. Zoom in for more room.'
          : 'Use arrow keys to move or Alt + arrows to crop.'}
      </p>
      {!p.active && (
        <button className="ev-record-local" disabled={p.busy} onClick={p.toggleCamera}>
          Turn camera on
        </button>
      )}
      <div className="ev-layout-actions">
        <button
          onClick={() => {
            p.setPan(false)
            p.change(defaultFrame, true)
          }}
        >
          Reset frame
        </button>
        <button onClick={p.close}>Done</button>
      </div>
    </aside>
  )
}
