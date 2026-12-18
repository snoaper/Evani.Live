import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const dir = mkdtempSync(join(tmpdir(), 'evani-frame-'))
const outfile = join(dir, 'frame.cjs')
await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
    export * from './src/shared/cameraFrame'
    export * from './src/shared/liveLayout'
    export { fitFilter } from './src/main/phoneCamCore'
  `,
  },
  bundle: true,
  platform: 'node',
  outfile,
})
const frame = createRequire(import.meta.url)(outfile)
rmSync(dir, { recursive: true, force: true })

test('camera crop preserves the image as edges move, and bounds all eight handles', () => {
  const { defaultFrame, dragCamera, cameraGeometry, handles, shapeCamera } = frame
  const aspect = 16 / 9
  const original = cameraGeometry(defaultFrame, aspect)
  const resized = dragCamera(defaultFrame, 'w', 0.1, 0, aspect)
  const cropped = cameraGeometry(resized, aspect)
  for (const key of ['w', 'h', 'x', 'y']) assert(Math.abs(cropped[key] - original[key]) < 1e-6)
  const round = shapeCamera(resized, 'Circle')
  assert.equal(round.crop.radius, 50)
  assert(Math.abs(round.box.w * aspect - round.box.h) < 1e-6)
  for (const action of [...handles, 'move', 'pan']) {
    for (const delta of [-2, 0.05, 2]) {
      const next = dragCamera(round, action, delta, delta, 4 / 3)
      const { box: b } = next
      const m = cameraGeometry(next, 4 / 3)
      assert(b.x >= 0 && b.y >= 0 && b.x + b.w <= 1 + 1e-6 && b.y + b.h <= 1 + 1e-6)
      assert(b.w >= 0.04999 && b.h >= 0.04999)
      assert(m.x <= b.x + 1e-6 && m.y <= b.y + 1e-6)
      assert(m.x + m.w >= b.x + b.w - 1e-6 && m.y + m.h >= b.y + b.h - 1e-6)
      assert(Math.abs((m.w / m.h) * aspect - 4 / 3) < 1e-6)
    }
  }
})

test('camera crop is opt-in for older scenes, bounded, and survives unrelated patches', () => {
  const old = frame.cleanLayout({ camera: { on: true, box: { x: 0, y: 0, w: 0.25, h: 0.5 } } })
  const px = (layout) =>
    frame.layoutPixels({ layout, width: 1280, height: 720, screenAspect: 16 / 9, cameraAspect: 16 / 9 }).camera
  assert.deepEqual(px(old), { x: 0, y: 90, w: 320, h: 180 })
  assert.equal('crop' in old.camera, false)
  const next = frame.cleanLayout({ camera: { crop: { zoom: 15, focusX: Infinity, radius: -1, focusY: 1 } } }, old)
  assert.deepEqual(px(next), { x: 0, y: 0, w: 320, h: 360 })
  assert.deepEqual(next.camera.crop, { zoom: 4, focusX: 0.5, focusY: 1, radius: 0 })
  assert.deepEqual(frame.cleanLayout({ camera: { on: false } }, next).camera.crop, next.camera.crop)
  assert.equal('crop' in frame.cleanLayout({ camera: { crop: null } }, next).camera, false)
  assert.deepEqual(frame.standardLayout('camera-only', next, 'camera').camera.box, frame.FULL_BOX)
})

test(
  'native camera filter crops an unstretched picture and reuses a transparent mask',
  { skip: !process.env.EVANI_TEST_FFMPEG },
  () => {
    const width = 240,
      height = 160,
      bytes = width * height * 4
    for (const [focusX, red] of [
      [0, true],
      [1, false],
    ]) {
      const filter = frame.fitFilter(120, 120, false, {
        width,
        height,
        crop: { ...frame.defaultCrop, focusX, radius: 50 },
      })
      const result = spawnSync(
        process.env.EVANI_TEST_FFMPEG,
        [
          '-loglevel',
          'error',
          '-f',
          'lavfi',
          '-i',
          'color=blue:s=320x120:r=30,drawbox=x=0:y=0:w=160:h=120:c=red:t=fill',
          '-vf',
          filter,
          '-frames:v',
          '4',
          '-f',
          'rawvideo',
          '-pix_fmt',
          'rgba',
          'pipe:1',
        ],
        { timeout: 8000 },
      )
      assert.equal(result.status, 0, result.stderr?.toString())
      assert.equal(result.stdout.length, bytes * 4)
      for (let i = 0; i < 4; i++) {
        const channel = (x, y, n = 3) => result.stdout[i * bytes + 4 * (width * y + x) + n]
        assert.equal(channel(1, 1), 0)
        assert.equal(channel(140, 90), 0)
        assert.equal(channel(60, 60), 255)
        assert.equal(channel(60, 2), 255)
        assert(channel(60, 60, red ? 0 : 2) > 230)
        assert(channel(60, 60, red ? 2 : 0) < 25)
      }
    }
  },
)
