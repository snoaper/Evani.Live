import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

async function loadGuide() {
  const dir = mkdtempSync(join(tmpdir(), 'evani-vertical-preview-'))
  const outfile = join(dir, 'guide.cjs')
  try {
    await build({
      bundle: true,
      platform: 'node',
      outfile,
      jsx: 'automatic',
      loader: { '.css': 'empty' },
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
          import { renderToStaticMarkup } from 'react-dom/server'
          import { VerticalPreview } from './preview/VerticalPreview'
          export { drawVerticalFrame, verticalDelivery } from './preview/VerticalPreview'
          export const render = mode => renderToStaticMarkup(
            <VerticalPreview canvas={{current: null}} mode={mode} />
          )
        `,
      },
    })
    return createRequire(import.meta.url)(outfile)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
const { drawVerticalFrame, verticalDelivery, render } = await loadGuide()

test('a local 9:16 preview or encoder never counts as confirmed receipt at YouTube', () => {
  assert.match(verticalDelivery(null), /unverified/)
  assert.match(verticalDelivery({ phase: 'Live' }), /unverified/)
  for (const verticalStatus of ['starting', 'encoding', 'unavailable', 'stalled']) {
    assert.doesNotMatch(verticalDelivery({ phase: 'Live', verticalStatus }), /receiving/)
  }
  const receiving = { phase: 'Live', verticalStatus: 'receiving' }
  assert.match(verticalDelivery(receiving), /YouTube receiving 9:16/)
  assert.match(verticalDelivery({ ...receiving, phase: 'Reconnecting' }), /reconnecting/)
  assert.match(verticalDelivery({ ...receiving, verticalIssue: 'Encoder stopped' }), /interrupted/)
})

// Only the target has drawing operations. The simulated program offers no
// capture or pixel access, and any attempt to resize it fails.
function fixture() {
  const calls = []
  const ctx = {
    canvas: Object.freeze({ width: 270, height: 480 }),
    clearRect: (...args) => calls.push(['clear', ...args]),
    drawImage: (...args) => calls.push(['draw', ...args]),
  }
  return { ctx, calls }
}

test('center crops the same middle strip at 720p and 1080p without stretching', () => {
  for (const height of [720, 1080]) {
    const source = Object.freeze({ width: (height * 16) / 9, height })
    const { ctx, calls } = fixture()
    drawVerticalFrame(ctx, source, 'center')
    const width = (height * 9) / 16
    assert.deepEqual(calls, [['draw', source, (source.width - width) / 2, 0, width, height, 0, 0, 270, 480]])
  }
})

test('fit clears the previous crop and centers the whole widescreen picture with equal bars', () => {
  const source = Object.freeze({ width: 1920, height: 1080 })
  const { ctx, calls } = fixture()
  drawVerticalFrame(ctx, source, 'center')
  drawVerticalFrame(ctx, source, 'fit')
  assert.deepEqual(calls.slice(1), [
    ['clear', 0, 0, 270, 480],
    ['draw', source, 0, 164.0625, 270, 151.875],
  ])
})

test('a missing or empty program clears the guide until the next available frame', () => {
  const { ctx, calls } = fixture()
  drawVerticalFrame(ctx, null, 'fit')
  drawVerticalFrame(ctx, { width: 0, height: 720 }, 'center')
  const next = Object.freeze({ width: 720, height: 1280 })
  drawVerticalFrame(ctx, next, 'center')
  assert.deepEqual(calls, [
    ['clear', 0, 0, 270, 480],
    ['clear', 0, 0, 270, 480],
    ['draw', next, 0, 0, 720, 1280, 0, 0, 270, 480],
  ])
})

test('the 9:16 guide identifies its local framing and starts collapsed on narrow screens', () => {
  for (const [mode, label] of [
    ['center', 'Center crop'],
    ['fit', 'Fit width'],
  ]) {
    const html = render(mode)
    assert.match(html, /9:16 preview/)
    assert.match(html, /width="270" height="480"/)
    assert.ok(html.includes('Local guide · ' + label))
    assert.match(html, /aria-expanded="false"/)
    assert.match(html, /aria-label="Show 9:16 preview"/)
    assert.doesNotMatch(html, /on air|broadcasting|streaming|<video|<audio/i)
  }
})
