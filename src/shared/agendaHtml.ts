import type { AgendaBrief, AgendaPage, AgendaStyle } from './agendaPage'
import { agendaLink } from './agendaLinks'

type RGB = [number, number, number]
const ink: RGB = [9, 15, 23]
const mint: RGB = [121, 236, 196]
const white: RGB = [255, 255, 255]
const black: RGB = [0, 0, 0]
const mix = (a: RGB, b: RGB, t: number) => a.map((v, i) => Math.round(v + t * (b[i] - v))) as RGB
const hex = (rgb: RGB) => '#' + rgb.map((c) => c.toString(16).padStart(2, '0')).join('')
function color(value: string, fallback: RGB): RGB {
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) return fallback
  return [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16)) as RGB
}
function luminance(rgb: RGB) {
  const [r, g, b] = rgb.map((n) => n / 255).map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
const foreground = (l: number) => (contrast(l, 1) > contrast(l, 0) ? white : black)

function palette(bg: RGB, requested: RGB) {
  const l = luminance(bg),
    text = foreground(l)
  const tile = mix(bg, text, 0.065)
  const surface = luminance(tile)
  let accent = requested
  for (let i = 1; i <= 20; i++) {
    const value = luminance(accent)
    if (contrast(l, value) >= 4.5 && contrast(surface, value) >= 4.5) break
    accent = mix(requested, text, i / 20)
  }
  return {
    bg: hex(bg),
    text: hex(text),
    muted: hex(mix(bg, text, 0.72)),
    tile: hex(tile),
    accent: hex(accent),
    onAccent: hex(foreground(luminance(accent))),
    rule: hex(mix(bg, text, 0.22)),
  }
}

// Only embedded raster art is eligible for either rendering path. In
// particular, do not fetch arbitrary channel URLs or interpolate SVG/XML.
function raster(src?: string) {
  return typeof src === 'string' &&
    src.length <= 4 * Math.ceil((2 * 1024 * 1024) / 3) + 32 &&
    /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(src)
    ? src
    : ''
}
async function load(src?: string) {
  const url = raster(src)
  if (!url || typeof Image === 'undefined') return
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    if (image.naturalWidth && image.naturalHeight) return image
  } catch {
    /* Missing artwork leaves a channel monogram. */
  }
}

// Quantize small samples from both images equally. Emphasize repeated,
// saturated brand colors over black margins, white lettering and isolated noise.
function dominant(samples: Uint8ClampedArray[]): RGB {
  const bins = new Map<number, { sum: RGB; weight: number }>()
  for (const data of samples) {
    for (let i = 0; i + 3 < data.length; i += 4) {
      const r = data[i],
        g = data[i + 1],
        b = data[i + 2]
      const chroma = Math.max(r, g, b) - Math.min(r, g, b)
      if (data[i + 3] < 128 || chroma < 24) continue
      const id = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5)
      const bin = bins.get(id) ?? { sum: [0, 0, 0] as RGB, weight: 0 }
      // A small logo should still win over a very large near-black backdrop.
      const weight = chroma ** 2 * data[i + 3]
      bin.sum[0] += r * weight
      bin.sum[1] += g * weight
      bin.sum[2] += b * weight
      bin.weight += weight
      bins.set(id, bin)
    }
  }
  const best = [...bins.values()].sort((a, b) => b.weight - a.weight)[0]
  return best ? (best.sum.map((v) => Math.round(v / best.weight)) as RGB) : mint
}

export async function producerStyle(brief: AgendaBrief): Promise<AgendaStyle> {
  const samples: Uint8ClampedArray[] = []
  for (const image of await Promise.all([load(brief.logo), load(brief.banner)])) {
    if (!image) continue
    try {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 40
      const ctx = canvas.getContext('2d')
      if (!ctx) continue
      ctx.drawImage(image, 0, 0, 40, 40)
      samples.push(ctx.getImageData(0, 0, 40, 40).data)
    } catch {
      /* A bad sample should not prevent designing the agenda. */
    }
  }
  return styleFromPixels(brief, samples)
}

export function styleFromPixels(brief: AgendaBrief, samples: Uint8ClampedArray[]): AgendaStyle {
  const swatch = dominant(samples)
  // Lift deep brand colors before adding white for contrast, preserving hue.
  const gain = Math.max(1, 200 / Math.max(...swatch))
  const { bg, accent } = palette(mix(ink, swatch, 0.09), swatch.map((v) => Math.round(v * gain)) as RGB)
  const cards = brief.topics.length >= 2 && brief.topics.length <= 6 && brief.topics.every((t) => t.length <= 34)
  const title = brief.title.trim() || 'Today’s show'
  const chars = Array.from(title)
  let headline = title
  if (chars.length > 48) {
    headline = chars.slice(0, 47).join('').replace(/\s+\S*$/, '')
    if (!/[.?!…。！？]$/.test(headline)) headline += '…'
  }
  return {
    background: bg,
    accent,
    layout: cards ? 'cards' : 'list',
    headline,
  }
}

function linkTo(value: string) {
  const href = agendaLink(value)
  if (href) return { href, host: new URL(href).hostname.replace(/^www\./, '') }
}
const count = (n: number) => String(n).padStart(2, '0')
function design(page: AgendaPage) {
  const channel = page.brand.channel.trim() || 'Evani Live'
  const headline = page.style.headline.trim() || 'Today’s show'
  const rows = page.topics.map((topic, i) => ({
    topic,
    number: count(i + 1),
    done: !!page.done[i],
    now: i === page.current && !page.done[i],
  }))
  return {
    channel,
    headline,
    rows,
    initials: Array.from(channel)[0].toUpperCase(),
    logo: raster(page.brand.logo),
    banner: raster(page.brand.banner),
    colors: palette(color(page.style.background, ink), color(page.style.accent, mint)),
    cards: page.style.layout === 'cards',
    headlineSize: headline.length > 60 ? 3.05 : headline.length > 32 ? 3.65 : 4.3,
    progress:
      rows.every((r) => r.done) && rows.length ? 'Complete' : rows.length + (rows.length === 1 ? ' topic' : ' topics'),
  }
}

const escape = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

export function agendaHtml(page: AgendaPage): string {
  const d = design(page),
    c = d.colors
  const topics = d.rows
    .map((row, i) => {
      // Link destinations exist only in the private HTML, never in the poster.
      const url = linkTo(page.links[i])
      const link = url
        ? `<a href="${escape(url.href)}" target="_blank" rel="noopener noreferrer">${escape(url.host)} ↗</a>`
        : ''
      return `<li${row.now ? ' aria-current="step"' : row.done ? ' class="done"' : ''}>
      <span class="index">${row.done ? '<span aria-label="Completed">✓</span>' : row.number}</span>
      <div class="topic">${escape(row.topic)}${link}</div>${row.now ? '<b>Now</b>' : ''}</li>`
    })
    .join('')
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${escape(d.headline)} — ${escape(d.channel)}</title>
<style>
*{box-sizing:border-box;min-width:0}
body{margin:0;color:${c.text};background:${c.bg};font-family:system-ui,sans-serif;overflow-wrap:anywhere}
main{display:grid;grid-template-columns:34vw 50vw;gap:6vw;align-items:center;min-height:100vh;padding:4vw 5vw}
header{display:grid;gap:2.1vw}
.brand{display:flex;align-items:center;gap:1.15vw;font-size:1.72vw;line-height:1.15;font-weight:700}
.avatar{display:grid;grid-template:100%/100%;place-items:center;flex:none;width:4.2vw;aspect-ratio:1;border-radius:50%;overflow:hidden;color:${c.onAccent};background:${c.accent};font-size:2.15vw}
img{display:block;width:100%;height:100%;object-fit:cover}
.banner{height:12vw;border-radius:1vw}
h1{font-size:${d.headlineSize}vw;line-height:1.065;font-weight:800;letter-spacing:-.043em;margin:0;text-wrap:balance}
h2{display:flex;justify-content:space-between;align-items:baseline;color:${c.accent};font-size:1.35vw;font-weight:800;letter-spacing:.14em;text-transform:uppercase;margin:0 0 1.15vw}
small{font-size:1.22vw;letter-spacing:normal;color:${c.muted};font-weight:550;text-transform:none}
.meter{display:flex;gap:.32vw;margin-bottom:1.65vw}
i{height:.3vw;min-height:1px;flex:1;background:${c.rule};border-radius:1vw}
i.on{background:${c.accent}}
ol{display:grid;list-style:none;padding:0;margin:0;gap:.75vw}
li{display:grid;grid-template-columns:3.3vw 1fr auto;align-items:center;gap:.9vw;background:${c.tile};padding:1.2vw 1.45vw;min-height:6vw;border-radius:.85vw}
.topic{font-size:2vw;line-height:1.17;letter-spacing:-.018em;font-weight:680}
.index,b{font-size:1.25vw;line-height:1.1;letter-spacing:.06em;font-weight:800;font-variant-numeric:tabular-nums;color:${c.accent}}
b{font-size:1.05vw;letter-spacing:.1em;text-transform:uppercase}
a{display:block;width:fit-content;max-width:100%;margin-top:.45vw;color:${c.accent};font-size:1.16vw;font-weight:550;letter-spacing:normal;text-underline-offset:.2em}
a:focus-visible{outline:2px solid currentColor;outline-offset:.25em}
.done,.done .index{color:${c.muted}}
[aria-current]{background:${c.accent};color:${c.onAccent}}
[aria-current] :is(.index,b,a){color:inherit}
.cards{grid-template-columns:1fr 1fr}
.cards li{grid-template-columns:1fr auto;grid-template-rows:auto 1fr;min-height:11vw;gap:1.2vw}
.cards .topic{grid-column:1/-1;align-self:end;font-size:1.83vw}
.cards li:last-child:nth-child(odd){grid-column:1/-1}
.cards b{grid-area:1/2}
@media (aspect-ratio > 11/10) {
  header{position:sticky;top:4vw;align-self:start;align-content:center;min-height:calc(100vh - 8vw)}
}
@media (max-aspect-ratio: 11/10) {
  main{min-height:0;grid-template-columns:1fr;padding:7vw 6vw;gap:8vw}
  header{gap:4.5vw}.brand{gap:3vw;font-size:4.4vw}.avatar{width:11vw;font-size:5.6vw}
  .banner{height:31vw;border-radius:3vw}h1{font-size:${Math.min(d.headlineSize * 2.15, 9)}vw}
  h2{font-size:3.5vw;margin-bottom:3vw}small{font-size:3.5vw}.meter{gap:.7vw;margin-bottom:4vw}i{height:.85vw}
  ol,.cards{grid-template-columns:1fr;gap:2.4vw}
  li,.cards li{grid-template-columns:7vw 1fr auto;grid-template-rows:auto;padding:4vw;gap:2vw;min-height:16vw;border-radius:2.6vw}
  .cards b,.cards .topic{grid-area:auto;align-self:center}
  .topic,.cards .topic{font-size:5vw}.index{font-size:3.6vw}b{font-size:3vw}a{font-size:3.8vw;margin-top:1.8vw}
}
</style></head>
<body><main><header>
<div class="brand"><span class="avatar">${d.logo ? `<img src="${d.logo}" alt="">` : escape(d.initials)}</span><span>${escape(d.channel)}</span></div>
${d.banner ? `<img class="banner" src="${d.banner}" alt="">` : ''}
<h1>${escape(d.headline)}</h1></header>
<section><h2>Agenda<small>${d.progress}</small></h2>
<div class="meter" aria-hidden="true">${d.rows.map((row) => (row.done || row.now ? '<i class="on"></i>' : '<i></i>')).join('')}</div>
<ol class="${d.cards ? 'cards' : 'list'}">${topics}</ol></section>
</main></body></html>`
}

// Render a flat video source, never the interactive HTML preview or studio UI.
// On long agendas, follow the current topic instead of shrinking the type.
export async function agendaPoster(page: AgendaPage, width: number, height: number): Promise<HTMLCanvasElement> {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) throw Error('Could not draw the agenda.')
  const d = design(page),
    c = d.colors
  const [logo, banner] = await Promise.all([load(d.logo), load(d.banner)])
  const narrow = width / height <= 1.1
  const w = narrow ? 52 : 100,
    unit = Math.min(width / w, height / (narrow ? 76 : 54)),
    h = height / unit
  const cards = d.cards && !narrow
  const margin = narrow ? 3 : 5,
    left = narrow ? 46 : 34,
    right = narrow ? 46 : 50,
    x = narrow ? 3 : 45
  ctx.fillStyle = c.bg
  ctx.fillRect(0, 0, width, height)
  ctx.translate((width - w * unit) / 2, 0)
  ctx.scale(unit, unit)
  ctx.textBaseline = 'middle'
  const box = (x: number, y: number, w: number, h: number, fill: string, r = 0.85) => {
    ctx.beginPath()
    ctx.roundRect(x, y, w, h, r)
    ctx.fillStyle = fill
    ctx.fill()
  }
  const cover = (img: HTMLImageElement, x: number, y: number, w: number, h: number, r: number) => {
    const s = Math.max(w / img.naturalWidth, h / img.naturalHeight)
    const dw = img.naturalWidth * s,
      dh = img.naturalHeight * s
    ctx.save()
    ctx.beginPath()
    ctx.roundRect(x, y, w, h, r)
    ctx.clip()
    ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh)
    ctx.restore()
  }
  const text = (
    value: string,
    x: number,
    y: number,
    size: number,
    fill: string,
    weight = 700,
    align: CanvasTextAlign = 'left',
  ) => {
    ctx.font = weight + ' ' + size + 'px system-ui, sans-serif'
    ctx.textAlign = align
    ctx.fillStyle = fill
    ctx.fillText(value, x, y)
  }
  const wrap = (value: string, limit: number, size: number, weight: number, lines: number) => {
    ctx.font = weight + ' ' + size + 'px system-ui, sans-serif'
    const result: string[] = []
    const rest = Array.from(value.trim().replace(/\s+/gu, ' '))
    while (rest.length && result.length < lines) {
      let n = 1,
        high = rest.length
      const last = result.length === lines - 1
      while (n < high) {
        const mid = Math.ceil((n + high) / 2)
        const candidate = rest.slice(0, mid).join('') + (last && mid < rest.length ? '…' : '')
        if (ctx.measureText(candidate).width > limit) high = mid - 1
        else n = mid
      }
      const more = n < rest.length
      if (more && !last && rest.lastIndexOf(' ', n) > 0) n = rest.lastIndexOf(' ', n)
      result.push(rest.splice(0, n).join('').trimEnd() + (more && last ? '…' : ''))
      if (rest[0] === ' ') rest.shift()
    }
    return result
  }

  const size = narrow ? Math.min(4.4, d.headlineSize * 1.1) : d.headlineSize
  const title = wrap(d.headline, left, size, 800, 4)
  const logoSize = narrow ? 5.4 : 4.2
  const hero = logoSize + 2.1 + (banner ? 14.1 : 0) + title.length * size * 1.07
  let y = narrow ? 3.5 : (h - hero) / 2
  if (logo) cover(logo, margin, y, logoSize, logoSize, logoSize / 2)
  else {
    box(margin, y, logoSize, logoSize, c.accent, logoSize / 2)
    text(d.initials, margin + logoSize / 2, y + logoSize / 2, logoSize * 0.52, c.onAccent, 750, 'center')
  }
  const channel = wrap(d.channel, left - logoSize - 1.15, 1.8, 700, 1)[0]
  text(channel, margin + logoSize + 1.15, y + logoSize / 2, 1.8, c.text)
  y += logoSize + 2.1
  if (banner) {
    cover(banner, margin, y, left, 12, 1)
    y += 14.1
  }
  for (const line of title) {
    text(line, margin, y + size * 0.535, size, c.text, 800)
    y += size * 1.07
  }

  const available = narrow ? h - y - 7 : h - 8
  const countRows = Math.min(cards ? 3 : 6, Math.max(1, Math.floor((available - 4) / (cards ? 12 : 7))))
  const capacity = countRows * (cards ? 2 : 1)
  const total = d.rows.length
  const first = Math.max(0, Math.min(total - capacity, page.current - Math.floor(capacity / 2)))
  const visible = d.rows.slice(first, first + capacity)
  const lines = cards ? Math.ceil(visible.length / 2) : visible.length
  const step = Math.min(cards ? 14 : 9, (available - 4) / Math.max(lines, 1))
  const progress = total > capacity ? first + 1 + '–' + (first + visible.length) + ' of ' + total : d.progress
  const label = narrow ? 1.8 : 1.35
  y = narrow ? y + 4.5 : (h - 4 - lines * step) / 2 + 1
  text('AGENDA', x, y, label, c.accent, 800)
  text(progress, x + right, y, label * 0.95, c.muted, 550, 'right')
  y += 1.75
  d.rows.forEach((row, i) => {
    const dx = (right + 0.32) / total
    box(x + i * dx, y, dx - 0.32, 0.3, row.done || row.now ? c.accent : c.rule, 0.15)
  })
  y += 1.8

  visible.forEach((row, i) => {
    const pair = cards && (i % 2 === 1 || i + 1 < visible.length)
    const tileWidth = pair ? (right - 0.75) / 2 : right
    const sx = x + (cards && i % 2 ? tileWidth + 0.75 : 0)
    const sy = y + (cards ? Math.floor(i / 2) : i) * step
    const tileHeight = step - 0.75
    box(sx, sy, tileWidth, tileHeight, row.now ? c.accent : c.tile)
    const fg = row.now ? c.onAccent : row.done ? c.muted : c.text
    const marker = row.now ? c.onAccent : c.accent
    const ty = sy + (cards ? 2 : tileHeight / 2)
    text(row.done ? '✓' : row.number, sx + 1.4, ty, label, row.done ? c.muted : marker, 800)
    if (row.now) text('NOW', sx + tileWidth - 1.4, ty, label * 0.88, marker, 800, 'right')
    const size = cards ? 1.82 : narrow ? 2.45 : 2
    const tx = sx + (cards ? 1.4 : 5.6)
    const maxWidth = sx + tileWidth - tx - 1.4 - (!cards && row.now ? 6 : 0)
    const maxLines = Math.max(1, Math.min(3, Math.floor((tileHeight - (cards ? 4.3 : 1.3)) / (size * 1.16))))
    const content = wrap(row.topic, maxWidth, size, 680, maxLines)
    const block = content.length * size * 1.16
    const top = sy + (cards ? tileHeight - block - 1.15 : (tileHeight - block) / 2)
    content.forEach((line, n) => text(line, tx, top + (n + 0.5) * size * 1.16, size, fg, 680))
  })
  return canvas
}
