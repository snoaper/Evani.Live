type Feed = { kind: 'camera' | 'screen'; slot: number; image: CanvasImageSource; drawn?: () => void }
type Tile = { label: string; image: CanvasImageSource; drawn?: () => void }

function dimensions(image: CanvasImageSource) {
  if ('videoWidth' in image) return image.readyState < 2 || image.ended ? [0, 0] : [image.videoWidth, image.videoHeight]
  if ('naturalWidth' in image) return [image.naturalWidth, image.naturalHeight]
  if ('displayWidth' in image) return [image.displayWidth, image.displayHeight]
  const { width, height } = image
  return [
    typeof width === 'number' ? width : width.baseVal.value,
    typeof height === 'number' ? height : height.baseVal.value,
  ]
}

// Draw only into the private Producer canvas. Never copy device names, window
// titles or studio controls into the feed. A missing slot keeps its number.
export function drawDirectorGrid(
  ctx: CanvasRenderingContext2D,
  program: CanvasImageSource | null,
  sources: Feed[],
): void {
  const { width, height } = ctx.canvas
  const scale = Math.min(width / 960, height / 540)
  const gap = Math.max(1, Math.round(3 * scale))
  const bar = Math.round(26 * scale)

  function draw({ image, label, drawn }: Tile, x: number, y: number, w: number, h: number) {
    // Keep the label above the entire picture, including portrait cameras.
    // A track can disappear between checking its size and drawing the frame.
    try {
      const [iw, ih] = dimensions(image)
      if (!(iw > 0 && ih > 0 && Number.isFinite(iw) && Number.isFinite(ih))) return
      const fit = Math.min((w - gap * 2) / iw, (h - gap * 2 - bar) / ih)
      if (fit <= 0) return
      const dw = iw * fit,
        dh = ih * fit
      const top = y + (h - dh - bar) / 2
      ctx.drawImage(image, x + (w - dw) / 2, top + bar, dw, dh)
      ctx.fillStyle = label === 'PROGRAM' ? '#9c2039' : '#1c3049'
      ctx.fillRect(x + gap, top, w - gap * 2, bar)
      ctx.fillStyle = '#fff'
      ctx.fillText(label, x + w / 2, top + bar / 2, w - gap * 4)
      drawn?.()
    } catch {
      // A detached VideoFrame or ImageBitmap must leave a blank tile.
    }
  }

  ctx.save()
  try {
    ctx.resetTransform()
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'source-over'
    ctx.clearRect(0, 0, width, height)
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, width, height)
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = 'bold ' + Math.round(18 * scale) + 'px sans-serif'

    const tiles: Tile[] = []
    for (const kind of ['camera', 'screen'] as const) {
      for (let slot = 1; slot <= 4; slot++) {
        const feed = sources.find((s) => s.kind === kind && s.slot === slot)
        if (!feed) continue
        const label = kind === 'screen' ? 'SCREEN ' + slot : slot === 1 ? 'CAMERA 1 (host)' : 'CAMERA ' + slot
        tiles.push({ image: feed.image, label, drawn: feed.drawn })
      }
    }
    if (program) {
      const main = { image: program, label: 'PROGRAM' }
      if (tiles.length <= 3) {
        const split = tiles.length ? (width * 2) / 3 : width
        draw(main, 0, 0, split, height)
        tiles.forEach((tile, i) => draw(tile, split, (i * height) / tiles.length, width - split, height / tiles.length))
        return
      }
      tiles.unshift(main)
    }
    if (!tiles.length) return
    const columns = Math.ceil(Math.sqrt(tiles.length))
    const w = width / columns,
      h = height / Math.ceil(tiles.length / columns)
    tiles.forEach((tile, i) => draw(tile, (i % columns) * w, Math.floor(i / columns) * h, w, h))
  } finally {
    ctx.restore()
  }
}
