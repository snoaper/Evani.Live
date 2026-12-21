import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: ['src/shared/agendaHtml.ts'],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  write: false,
})
const { agendaHtml, agendaPoster, producerStyle, styleFromPixels } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
)

const logo = 'data:image/png;base64,iVBORw0KGgo='
const banner = 'data:image/jpeg;base64,/9j/2Q=='
const page = {
  brand: { channel: 'Cup & Cone', logo, banner },
  style: { background: '#112233', accent: '#ffdd44', layout: 'cards', headline: 'Make sorbet' },
  topics: ['Pick a fruit', 'Test the recipe', 'Taste test'],
  current: 1,
  done: [true, false, false],
  links: ['', 'https://www.example.org/recipe?a=5&b=9', ''],
}
const brief = { ...page.brand, title: page.style.headline, topics: page.topics }

test('self-contained stream agenda includes brand, status, responsive layout and an HTTPS link on the correct topic', () => {
  const html = agendaHtml(page)
  assert.ok(html.startsWith('<!doctype html>'))
  assert.match(html, /Cup &amp; Cone/)
  assert.match(html, /<h1>Make sorbet<\/h1>/)
  assert.ok(html.includes('src="' + logo + '"'))
  assert.ok(html.includes('src="' + banner + '"'))
  assert.match(html, /<ol class="cards">/)
  assert.match(html, /class="done"[\s\S]+✓[\s\S]+Pick a fruit/)
  assert.match(
    html,
    /aria-current="step"[\s\S]+Test the recipe<a href="https:\/\/www.example.org\/recipe\?a=5&amp;b=9" target="_blank" rel="noopener noreferrer">example.org ↗<\/a>/,
  )
  assert.match(html, /@media \(max-aspect-ratio:/)
  assert.match(html, /default-src 'none'; img-src data:/)
  assert.doesNotMatch(html, /<script|<iframe|url\(/i)
})

test('hostile titles, CSS, URLs and artwork stay out of executable markup and requests', () => {
  const topics = ['<script>run()</script>', 'Try "it"', 'Cup & Cone', ...Array(7).fill('Plan')]
  const html = agendaHtml({
    ...page,
    topics,
    brand: {
      channel: '</title><script>channel()</script>',
      logo: 'data:image/svg+xml;base64,AAAA',
      banner: 'https://remote.invalid/file.png',
    },
    style: {
      layout: '"><iframe>',
      headline: '<img src=x onerror=run()>',
      background: 'red; background:url(https://remote.invalid/)',
      accent: '#fff</style><script>',
    },
    links: [
      'http://example.org',
      'javascript:run()',
      'file:///tmp/x',
      'https://user:pass@example.org',
      '//example.org',
      'https:///example.org',
      'https:\\evil',
      'data:image/png;base64,AAAA',
      'https://example.org/path?a="x"',
      'https://example.org/?q=<script>',
    ],
  })
  assert.doesNotMatch(html, /<(?:script|iframe|img)\b|\burl\(|remote.invalid|user:pass/i)
  assert.match(html, /&lt;script&gt;run\(\)&lt;\/script&gt;/)
  assert.match(html, /a=&quot;x&quot;/)
  assert.match(html, /q=&lt;script&gt;/)
  assert.equal((html.match(/<a href=/g) || []).length, 2)
  assert.equal((html.match(/<li\b/g) || []).length, topics.length)
})

function sampleCanvas(t) {
  const downloaded = [],
    canvases = []
  class Image {
    naturalWidth = 800
    naturalHeight = 400
    async decode() {
      downloaded.push(this.src)
    }
  }
  const doc = {
    createElement(tag) {
      assert.equal(tag, 'canvas')
      let scale = 1,
        offset = 0
      const text = [],
        art = [],
        shapes = []
      const context = {
        drawImage(img) {
          art.push(img.src)
        },
        getImageData() {
          return {
            data: Uint8ClampedArray.from(
              art[0] === banner
                ? [255, 150, 50, 255, 255, 150, 50, 255, 255, 255, 255, 255]
                : [0, 255, 255, 0, 0, 0, 0, 255],
            ),
          }
        },
        translate(x) {
          offset = x
        },
        scale(x) {
          scale = x
        },
        beginPath() {},
        fill() {},
        fillRect() {},
        save() {},
        restore() {},
        clip() {},
        roundRect(x, y, w, h) {
          shapes.push([offset + x * scale, y * scale, w * scale, h * scale])
        },
        measureText(value) {
          return { width: Array.from(value).length * Number(this.font.split('px')[0].split(' ')[1]) * 0.52 }
        },
        fillText(value, x, y) {
          text.push({ value, x: offset + x * scale, y: y * scale })
        },
      }
      const canvas = { text, art, shapes, getContext: () => context }
      canvases.push(canvas)
      return canvas
    },
  }
  const oldDoc = globalThis.document,
    oldImg = globalThis.Image
  globalThis.document = doc
  globalThis.Image = Image
  t.after(() => {
    if (oldDoc) globalThis.document = oldDoc
    else delete globalThis.document
    if (oldImg) globalThis.Image = oldImg
    else delete globalThis.Image
  })
  return { downloaded, canvases }
}
test('Producer samples the art locally and selects a contrast-safe color and layout', async (t) => {
  const { downloaded, canvases } = sampleCanvas(t)
  const style = await producerStyle(brief)
  assert.deepEqual(downloaded, [logo, banner])
  assert.ok(canvases.every((c) => c.width === 40 && c.height === 40))
  assert.equal(style.accent, '#ff9632')
  assert.equal(style.layout, 'cards')
  assert.equal(style.headline, 'Make sorbet')
  const muted = styleFromPixels({ ...brief, topics: Array(9).fill('Plan') }, [Uint8ClampedArray.from([0, 5, 45, 255])])
  assert.equal(muted.layout, 'list')
  const lum = (hex) =>
    hex
      .slice(1)
      .match(/../g)
      .map((s) => parseInt(s, 16) / 255)
      .reduce(
        (sum, n, i) => sum + [0.2126, 0.7152, 0.0722][i] * (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4),
        0,
      )
  assert.ok((lum(muted.accent) + 0.05) / (lum(muted.background) + 0.05) >= 4.5)
  await producerStyle({ ...brief, logo: 'https://example.org/logo', banner: 'data:image/svg+xml;base64,AAAA' })
  assert.deepEqual(downloaded, [logo, banner])
})

test('a blue logo stands out against dark artwork and a complete headline needs no ellipsis', () => {
  const title = 'Can I Finish My Open Game Submission in Time?'
  const samples = Uint8ClampedArray.from([...Array(20).fill([10, 12, 42, 255]).flat(), 40, 100, 255, 255])
  const style = styleFromPixels({ ...brief, title: title + ' Live playtest' }, [samples])
  assert.equal(style.headline, title)
  assert.match(style.accent, /^#\w{4}ff$/)
})

test('poster uses channel artwork and shows agenda progress without leaking private link destinations', async (t) => {
  sampleCanvas(t)
  const canvas = await agendaPoster(page, 1920, 1080)
  assert.deepEqual(canvas.art, [logo, banner])
  const text = canvas.text.map((item) => item.value)
  for (const item of ['Cup & Cone', 'Make sorbet', '✓', '02', 'NOW', '03', 'Taste test'])
    assert.ok(text.includes(item), item)
  assert.ok(!text.some((value) => /https:|example\.org/.test(value)))
})

test('long posters follow the current topic within both wide and vertical bounds while HTML keeps all topics', async (t) => {
  sampleCanvas(t)
  const long = {
    ...page,
    topics: Array.from({ length: 30 }, (_, i) => 'Step ' + (i + 1)),
    current: 22,
    style: { ...page.style, layout: 'list', headline: 'Long show title '.repeat(3) },
  }
  const html = agendaHtml(long)
  assert.equal((html.match(/<li\b/g) || []).length, 30)
  for (const [w, h] of [
    [1920, 1080],
    [1080, 1920],
    [1080, 1080],
  ]) {
    const canvas = await agendaPoster(long, w, h)
    assert.equal(canvas.width, w)
    assert.equal(canvas.height, h)
    const words = canvas.text.map((row) => row.value)
    assert.ok(words.includes('Step 23') && words.includes('NOW'))
    assert.ok(!words.includes('Step 1') && !words.includes('Step 30'))
    assert.ok(canvas.text.every(({ x, y }) => x >= 0 && y >= 0 && x <= w && y <= h))
    assert.ok(canvas.shapes.every(([x, y, a, b]) => x >= 0 && y >= 0 && a > 0 && b > 0 && x + a <= w && y + b <= h))
  }
})
