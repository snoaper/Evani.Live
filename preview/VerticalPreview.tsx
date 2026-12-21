import { defaultPortrait, moveLayer, type PortraitLayout, type Layer } from './portrait'
import type { Channel } from './youtube'
import type { PointerEvent, KeyboardEvent } from 'react'
import { memo, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import './verticalPreview.css'

type Mode = 'center' | 'fit'

// YouTube can report receipt on a key, but only Studio shows the event's
// vertical assignment. A local render is never evidence of receipt.
export function verticalDelivery(channel?: Pick<Channel, 'verticalStatus' | 'verticalIssue' | 'phase'> | null) {
  if (channel?.phase === 'Ending') return '9:16 ending'
  if (channel?.phase === 'Reconnecting') return '9:16 reconnecting'
  if (channel?.verticalIssue) return '9:16 interrupted'
  switch (channel?.verticalStatus) {
    case 'starting':
      return '9:16 starting'
    case 'encoding':
      return 'Encoding 9:16 · Checking YouTube'
    case 'receiving':
      return 'YouTube receiving 9:16'
    case 'stalled':
      return '9:16 delivery problem · Check Studio'
    default:
      return '9:16 unverified · Check Studio'
  }
}

interface Props {
  canvas: RefObject<HTMLCanvasElement | null>
  mode: Mode
  customize?: () => void
  editor?: {
    layout: PortraitLayout
    aspect: RefObject<number>
    enabled: boolean
    camera: boolean
    change: (p: PortraitLayout, commit: boolean) => void
    save?: () => boolean
    saveDisabled?: boolean
    saved?: boolean
  }
}

function PortraitEditor({ layout, aspect, enabled, camera, change }: NonNullable<Props['editor']>) {
  const drag = useRef<{
    id: number
    x: number
    y: number
    from: PortraitLayout
    w: number
    h: number
    layer: Layer
    aspect: number
  } | null>(null)
  if (!enabled) return <span className="ev-portrait-message">Layout paused</span>
  function handlers(layer: Layer) {
    function update(e: PointerEvent<HTMLButtonElement>, commit: boolean) {
      const d = drag.current
      if (!d || d.id !== e.pointerId) return
      if (commit) drag.current = null
      change(moveLayer(d.from, d.layer, (e.clientX - d.x) / d.w, (e.clientY - d.y) / d.h, d.aspect), commit)
    }
    function cancel(e: PointerEvent<HTMLButtonElement>) {
      const d = drag.current
      if (d && d.id === e.pointerId) {
        drag.current = null
        change(d.from, true)
      }
    }
    return {
      onPointerDown(e: PointerEvent<HTMLButtonElement>) {
        if (e.button !== 0 || drag.current) return
        const rect = e.currentTarget.parentElement!.getBoundingClientRect()
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = {
          id: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          from: layout,
          w: rect.width,
          h: rect.height,
          layer,
          aspect: aspect.current,
        }
      },
      onPointerMove: (e: PointerEvent<HTMLButtonElement>) => update(e, false),
      onPointerUp: (e: PointerEvent<HTMLButtonElement>) => update(e, true),
      onPointerCancel: cancel,
      onLostPointerCapture: cancel,
      onKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
        const dx = Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')
        const dy = Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp')
        if (!dx && !dy) return
        e.preventDefault()
        const step = e.shiftKey ? 0.05 : 0.01
        change(moveLayer(layout, layer, dx * step, dy * step, aspect.current), true)
      },
    }
  }
  const b = layout.camera
  const pct = (n: number) => n * 100 + '%'
  return (
    <>
      <button
        type="button"
        className="ev-portrait-pan"
        title="Drag to frame the screen · Arrow keys to nudge"
        aria-label="Move vertical screen"
        {...handlers('screen')}
      />
      <button
        type="button"
        className="ev-portrait-camera"
        aria-label="Move vertical camera"
        title="Drag camera · Arrow keys to nudge"
        style={{ left: pct(b.x), top: pct(b.y), width: pct(b.w), height: pct(b.h) }}
        {...handlers('camera')}
      >
        {!camera && <span>Camera off</span>}
      </button>
      <button
        type="button"
        className="ev-portrait-resize"
        title="Resize camera"
        aria-label="Resize vertical camera"
        style={{ left: pct(b.x + b.w), top: pct(b.y + b.h) }}
        {...handlers('resize')}
      />
    </>
  )
}

// Draw a copy of the composited program. Never resize or draw on the source
// canvas, which also feeds the encoder.
export function drawVerticalFrame(ctx: CanvasRenderingContext2D, source: HTMLCanvasElement | null, mode: Mode) {
  const { width, height } = ctx.canvas
  if (!source?.width || !source.height) {
    ctx.clearRect(0, 0, width, height)
    return
  }
  if (mode === 'center') {
    const w = Math.min(source.width, (source.height * width) / height)
    const h = Math.min(source.height, (source.width * height) / width)
    ctx.drawImage(source, (source.width - w) / 2, (source.height - h) / 2, w, h, 0, 0, width, height)
  } else {
    const scale = Math.min(width / source.width, height / source.height)
    const w = source.width * scale
    const h = source.height * scale
    // The opaque target clears to black, including any previous crop.
    ctx.clearRect(0, 0, width, height)
    ctx.drawImage(source, (width - w) / 2, (height - h) / 2, w, h)
  }
}

export const VerticalPreview = memo(function VerticalPreview({ canvas, mode, editor, customize }: Props) {
  const target = useRef<HTMLCanvasElement>(null)
  const id = useId()
  const [expanded, setExpanded] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const editButton = useRef<HTMLButtonElement>(null)
  const focusEditButton = useRef(false)
  const framing = mode === 'center' ? 'Center crop' : 'Fit width'
  const custom = !!editor
  const editing = custom && editOpen

  function openEditor() {
    customize?.()
    setExpanded(true)
    setEditOpen(true)
  }

  function closeEditor() {
    if (editor?.save && !editor.save()) return
    focusEditButton.current = true
    setEditOpen(false)
  }

  useLayoutEffect(() => {
    if (!editing && focusEditButton.current) {
      focusEditButton.current = false
      editButton.current?.focus({ preventScroll: true })
    }
  }, [editing])
  useEffect(() => {
    if (!custom) setEditOpen(false)
  }, [custom])
  useEffect(() => {
    const output = target.current
    const context = output?.getContext('2d', { alpha: false })
    if (!output || !context) return
    let visible = false
    let disposed = false
    let timer: number | undefined
    const paint = () => drawVerticalFrame(context, canvas.current, mode)
    function update() {
      if (!visible || document.hidden) {
        window.clearInterval(timer)
        timer = undefined
      } else if (timer === undefined) {
        paint()
        timer = window.setInterval(paint, custom ? 33 : 100)
      }
    }
    // The browser also reports a collapsed mobile guide as offscreen.
    const observer = new IntersectionObserver((entries) => {
      if (disposed) return
      visible = !!entries.at(-1)?.isIntersecting
      update()
    })
    observer.observe(output)
    document.addEventListener('visibilitychange', update)
    return () => {
      disposed = true
      observer.disconnect()
      document.removeEventListener('visibilitychange', update)
      window.clearInterval(timer)
    }
  }, [canvas, mode, custom])

  return (
    <figure className="ev-vertical-guide" data-expanded={expanded}>
      <div className="ev-portrait-stage">
        <canvas
          ref={target}
          id={id}
          width={270}
          height={480}
          aria-label={editor ? 'Custom 9:16 preview' : '9:16 framing · ' + framing}
        />
        {editing && <PortraitEditor {...editor} />}
      </div>
      <figcaption>
        {editing ? (
          <div className="ev-crop-control">
            <label>
              Screen crop <output>{Math.round(editor.layout.crop * 100)}%</output>
              <input
                aria-label="Vertical screen crop"
                type="range"
                min={0}
                max={100}
                value={Math.round(editor.layout.crop * 100)}
                disabled={!editor.enabled}
                title="0% fits the entire screen · 100% fills the frame"
                onChange={(e) => editor.change({ ...editor.layout, crop: Number(e.target.value) / 100 }, true)}
              />
            </label>
            <button
              type="button"
              disabled={!editor.enabled}
              title="Reset vertical layout"
              aria-label="Reset vertical layout"
              onClick={() => editor.change(defaultPortrait, true)}
            >
              ↺
            </button>
            <button type="button" className="ev-save-portrait" onClick={closeEditor} disabled={editor.saveDisabled}>
              {editor.save ? 'Save layout' : 'Done'}
            </button>
          </div>
        ) : (
          <>
            {customize || editor ? (
              <button
                type="button"
                className="ev-customize"
                onClick={openEditor}
                ref={editButton}
                title={customize ? 'Switch to two encoders and edit your 9:16 layout' : 'Edit your 9:16 layout'}
              >
                Edit 9:16
              </button>
            ) : (
              <strong>9:16 preview</strong>
            )}
            <small role="status">
              {custom ? (editor.saved ? 'Layout saved' : 'Custom layout') : 'Local guide · ' + framing}
            </small>
          </>
        )}
        <button
          type="button"
          className="ev-guide-toggle"
          aria-expanded={expanded}
          aria-controls={id}
          aria-label={expanded ? 'Hide 9:16 preview' : 'Show 9:16 preview'}
          onClick={() => setExpanded((open) => !open)}
        >
          {expanded ? 'Hide' : 'Show'}
        </button>
      </figcaption>
    </figure>
  )
})
