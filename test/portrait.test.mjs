import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'evani-portrait-'))
const outfile = join(dir, 'portrait.cjs')
await build({
  bundle: true,
  platform: 'node',
  outfile,
  stdin: {
    contents: `
export * from './preview/portrait'
export * from './preview/preferences'
export * from './preview/captureHealth'
export * from './preview/scenes'
`,
    resolveDir: process.cwd(),
  },
})
const {
  defaultPortrait: p,
  moveLayer,
  screenRect,
  paintScreen,
  preferences,
  drawCamera,
  drawClosedScene,
  fallback,
} = createRequire(import.meta.url)(outfile)
rmSync(dir, { recursive: true, force: true })
const near = (x, y) => assert(Math.abs(x - y) < 1e-8, x + ' vs ' + y)
test('fit to fill keeps the native proportions of Mac, ultrawide Link and portrait screens', () => {
  for (const aspect of [16 / 9, 3440 / 1440, 9 / 16, 1 / 3]) {
    for (const crop of [0, 0.24, 0.68, 1]) {
      const rect = screenRect({ ...p, crop }, aspect)
      near((rect.w * 720) / (rect.h * 1280), aspect)
      if (!crop) near(Math.max(rect.w, rect.h), 1)
      if (crop === 1) near(Math.min(rect.w, rect.h), 1)
      const shifted = moveLayer({ ...p, crop }, 'screen', 0.04, 0.02, aspect)
      assert.deepEqual(shifted.camera, p.camera)
      const next = screenRect(shifted, aspect)
      if (rect.w > 1.1) near(next.x - rect.x, 0.04)
    }
  }
})
test('drag and resize stay in the portrait and do not move the desktop or wide camera', () => {
  const moved = moveLayer(p, 'camera', -0.8, 0.9, 16 / 9)
  near(moved.camera.y + moved.camera.h, 1)
  near(moved.camera.x, 0)
  const resized = moveLayer(moved, 'resize', 2, 2, 16 / 9)
  near(resized.camera.w, 1)
  near(resized.camera.h, moved.camera.h)
  assert.deepEqual(screenRect(resized, 16 / 9), screenRect(p, 16 / 9))
  for (const vertical of ['custom', 'portrait']) {
    const saved = preferences(JSON.parse(JSON.stringify({ ...fallback, vertical, portrait: resized })))
    assert.deepEqual(saved.portrait, resized)
    assert.equal(saved.vertical, vertical)
    assert.deepEqual(saved.frame, fallback.frame)
  }
})
test('legacy and corrupt drafts restore a safe layout and cannot store encoder credentials', () => {
  assert.deepEqual(preferences({}).portrait, p)
  const clean = preferences({
    verticalStreamId: 'bad',
    portrait: { crop: Infinity, camera: { x: 1, w: 5, h: -1, y: NaN } },
  })
  assert.equal(clean.portrait.crop, p.crop)
  assert.equal(clean.portrait.camera.x, 0)
  assert.equal(clean.portrait.camera.w, 1)
  assert.equal(clean.portrait.camera.h, 0.08)
  assert.equal(clean.verticalStreamId, undefined)
})
test('a portrait program paints one raw screen and one undistorted camera. Closed scenes omit screen pixels', () => {
  const calls = []
  const ctx = {
    canvas: { width: 720, height: 1280 },
    drawImage: (...args) => calls.push(args),
    fillRect() {
      calls.length = 0
    },
    fillText() {},
    save() {},
    restore() {},
    clip() {},
    beginPath() {},
    roundRect() {},
  }
  const raw = { width: 3440, height: 1440 }
  const cam = { readyState: 4, videoWidth: 1920, videoHeight: 1080 }
  paintScreen(ctx, raw, 3440 / 1440, p)
  drawCamera(ctx, cam, { box: p.camera, crop: fallback.frame.crop }, 720, 1280)
  assert.deepEqual(
    calls.map((c) => c[0]),
    [raw, cam],
  )
  near(calls[0][3] / calls[0][4], 3440 / 1440)
  near(calls[1][3] / calls[1][4], 16 / 9)
  assert.ok(drawClosedScene(ctx, 'cameraOnly', cam, 720, 1280))
  assert.deepEqual(
    calls.map((c) => c[0]),
    [cam],
  )
  near(calls[0][3] / calls[0][4], 16 / 9)
  assert.ok(drawClosedScene(ctx, 'break', cam, 720, 1280))
  assert.deepEqual(calls, [])
})
