import { memo, useEffect, useId, useRef, useState, type RefObject } from 'react'
import './verticalPreview.css'

type Mode = 'center' | 'fit'
interface Props {
  canvas: RefObject<HTMLCanvasElement | null>
  mode: Mode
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

export const VerticalPreview = memo(function VerticalPreview({ canvas, mode }: Props) {
  const target = useRef<HTMLCanvasElement>(null)
  const id = useId()
  const [expanded, setExpanded] = useState(false)
  const framing = mode === 'center' ? 'Center crop' : 'Fit width'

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
        timer = window.setInterval(paint, 100)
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
  }, [canvas, mode])

  return (
    <figure className="ev-vertical-guide" data-expanded={expanded}>
      <canvas ref={target} id={id} width={270} height={480} aria-label={'9:16 framing · ' + framing} />
      <figcaption>
        <strong>9:16 preview</strong>
        <small>Local guide · {framing}</small>
        <button
          type="button"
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
