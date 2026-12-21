export type Banner = {
  title: string
  detail: string
  accent: string
  style: 'card' | 'strip'
  dock: 'bottom' | 'top'
}

const line = (value: unknown, size: number) =>
  typeof value === 'string'
    ? Array.from(
        value
          .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, ' ')
          .replace(/\s+/g, ' ')
          .trim(),
      )
        .slice(0, size)
        .join('')
    : ''
export function cleanBanner(raw: unknown): Banner {
  const v = (raw && typeof raw === 'object' ? raw : {}) as Partial<Banner>
  return {
    title: line(v.title, 52),
    detail: line(v.detail, 80),
    accent: typeof v.accent === 'string' && /^#[\da-f]{6}$/i.test(v.accent) ? v.accent : '#68e9c2',
    style: v.style === 'strip' ? 'strip' : 'card',
    dock: v.dock === 'top' ? 'top' : 'bottom',
  }
}

// A frame always uses the explicit Show snapshot. Automatic YouTube crop
// needs its own safe area inside the wide picture. The custom portrait
// encoder has an independent canvas and draws at its own resolution.
export function paintBanner(ctx: CanvasRenderingContext2D, w: number, h: number, b: Banner, centerCrop = false) {
  if (!b.title || !w || !h) return
  const area = centerCrop && w > h ? (h * 9) / 16 : w
  const tall = area < h
  const unit = Math.min(area, h)
  const strip = b.style === 'strip'
  const margin = strip ? 0 : area * 0.046
  const x = (w - area) / 2 + margin
  const pad = strip ? area * 0.046 : unit * 0.036
  const height = unit * (b.detail ? 0.154 : 0.107)
  const inset = h * (tall ? 0.13 : 0.058)
  const y = b.dock === 'top' ? inset : h - height - inset
  const cap = strip || tall ? area - 2 * margin : area * 0.64
  const size = unit * 0.056
  ctx.save()
  try {
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    ctx.font = '750 ' + size + 'px system-ui, sans-serif'
    const titleWidth = ctx.measureText(b.title).width
    ctx.font = '500 ' + size * 0.69 + 'px system-ui, sans-serif'
    const detailWidth = ctx.measureText(b.detail).width
    const width = strip ? cap : Math.min(cap, Math.max(unit * 0.4, Math.max(titleWidth, detailWidth) + pad * 2))
    ctx.fillStyle = '#0c1522'
    ctx.beginPath()
    ctx.roundRect(x, y, width, height, strip ? 0 : unit * 0.017)
    ctx.fill()
    ctx.fillStyle = b.accent
    ctx.beginPath()
    ctx.roundRect(x + pad * 0.38, y + height * 0.19, unit * 0.0075, height * 0.62, unit * 0.004)
    ctx.fill()
    function write(value: string, font: number, weight: number, fill: string, baseline: number) {
      const max = width - pad * 2
      ctx.font = weight + ' ' + font + 'px system-ui, sans-serif'
      let text = value
      if (ctx.measureText(text).width > max * 1.25) {
        const points = Array.from(value)
        let low = 1,
          high = points.length - 1
        while (low < high) {
          const middle = Math.ceil((low + high) / 2)
          if (ctx.measureText(points.slice(0, middle).join('') + '…').width > max * 1.25) high = middle - 1
          else low = middle
        }
        text = points.slice(0, low).join('').trimEnd() + '…'
      }
      ctx.fillStyle = fill
      ctx.fillText(text, x + pad, y + height * baseline, max)
    }
    write(b.title, size, 750, '#ffffff', b.detail ? 0.365 : 0.5)
    if (b.detail) write(b.detail, size * 0.69, 500, '#d0dce8', 0.746)
  } finally {
    ctx.restore()
  }
}
