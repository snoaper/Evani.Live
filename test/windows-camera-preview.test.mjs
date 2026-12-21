import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Exercise the real preview and controls with no camera, sockets or model downloads.
async function load() {
  const dir = mkdtempSync(join(tmpdir(), 'evani-camera-preview-'))
  const outfile = join(dir, 'preview.cjs')
  try {
    await build({
      bundle: true,
      platform: 'node',
      outfile,
      jsx: 'automatic',
      loader: { '.css': 'empty' },
      plugins: [
        {
          name: 'local-preview',
          setup(b) {
            b.onResolve({ filter: /^(\.\.\/util|\.\/cameraEffect)$/ }, (a) => ({ path: a.path, namespace: 'stub' }))
            b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
              contents: 'export const api = {}; export const createCameraEffect = (settings) => settings.model()',
            }))
          },
        },
      ],
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
          import { renderToStaticMarkup } from 'react-dom/server'
          import { CameraBackground } from './src/renderer/src/components/CameraBackground'
          export { backgroundPhoto } from './src/renderer/src/components/CameraBackground'
          export { cameraPreviewPaint } from './src/renderer/src/cameraPreviewPaint'
          export { openPreview } from './src/renderer/src/phoneCamPreview'
          export const render = (cam, phase = 'idle', cameraId) => renderToStaticMarkup(
            <CameraBackground view={{settings: {cam, cameraId}, phase}} pid="p" busy={{}} />
          )
        `,
      },
    })
    return createRequire(import.meta.url)(outfile)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
const { cameraPreviewPaint, backgroundPhoto, render, openPreview } = await load()

function inject(t, key, value) {
  const old = Object.getOwnPropertyDescriptor(globalThis, key)
  Object.defineProperty(globalThis, key, { configurable: true, value })
  t.after(() => (old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]))
}

test('background controls reflect settings, expose an image picker and flag immediate live changes', () => {
  assert.match(render({}), /aria-pressed="true">Off/)
  assert.match(render({ background: 'blur' }), /aria-pressed="true">Blur/)
  const replace = render({ background: 'replace', backgroundImage: 'data:image/jpeg;base64,/9j/AAAA' }, 'live')
  assert.match(replace, /aria-pressed="true">Replace/)
  assert.match(replace, /type="file" accept="image\/jpeg,image\/png,image\/webp"/)
  assert.match(replace, /Change image/)
  assert.match(replace, /Remove saved background image/)
  assert.match(replace, /go on air immediately/)
})

test('named video template controls follow only the selected camera', () => {
  const clip = 'f'.repeat(32) + '.mp4'
  const cam = { backgroundLibrary: {
    styles: [{ background: 'replace', backgroundVideo: clip }],
    cameras: { 'webcam:61': 0 },
    templates: [{ name: 'Moving lights', index: 0 }],
  } }
  const active = render(cam, 'idle', 'webcam:61')
  assert.match(active, /aria-pressed="true">Video/)
  assert.match(active, /Moving lights/)
  assert.match(active, /Change video/)
  assert.match(active, /Save as template/)
  assert.match(active, /camera-video\//)
  const fresh = render(cam, 'idle', 'webcam:62')
  assert.match(fresh, /aria-pressed="true">Off/)
  assert.match(fresh, /Moving lights/)
  assert.ok(!fresh.includes(clip))
})

test('camera background files are type and size limited, resized and re-encoded before saving', async (t) => {
  const photo = { width: 4000, height: 3000, close: t.mock.fn() }
  const decode = t.mock.fn(async () => photo)
  const image = 'data:image/jpeg;base64,/9j/AAAA'
  const canvas = {
    getContext: () => ({ drawImage() {} }),
    toDataURL: (type, quality) => (quality > 0.8 ? image + 'A'.repeat(1_000_000) : image),
  }
  inject(t, 'document', { createElement: () => canvas })
  inject(t, 'createImageBitmap', decode)
  await assert.rejects(backgroundPhoto({ type: 'image/svg+xml', size: 1024 }), /JPG/)
  await assert.rejects(backgroundPhoto({ type: 'image/png', size: 30 * 1024 * 1024 }), /20 MB/)
  assert.equal(decode.mock.callCount(), 0)
  assert.equal(await backgroundPhoto({ type: 'image/png', size: 100_000 }), image)
  assert.deepEqual([canvas.width, canvas.height], [1200, 900])
  assert.equal(photo.close.mock.callCount(), 1)
})

test('raw webcam and phone frames stay hidden during model startup, failure and cancellation', async (t) => {
  const drawImage = t.mock.fn()
  const canvas = { getContext: () => ({ drawImage }) }
  const model = { paint: t.mock.fn(), close: t.mock.fn() }
  const notes = []
  const p = cameraPreviewPaint(canvas, { background: 'blur', model: async () => model }, (text) => notes.push(text))
  const video = {}
  p.paint(video, 640, 480)
  assert.match(notes.at(-1), /Preparing/)
  assert.equal(model.paint.mock.callCount(), 0)
  await Promise.resolve()
  p.paint(video, 640, 480)
  assert.deepEqual(model.paint.mock.calls[0].arguments, [video, canvas])
  assert.equal(notes.at(-1), '')
  model.paint.mock.mockImplementation(() => {
    throw Error('No mask')
  })
  p.paint(video, 640, 480)
  assert.match(notes.at(-1), /unavailable/)
  p.close()
  assert.equal(model.close.mock.callCount(), 1)
  const late = cameraPreviewPaint(canvas, { background: 'blur', model: async () => model }, () => {})
  late.paint(video, 640, 480)
  late.close()
  await Promise.resolve()
  assert.equal(model.close.mock.callCount(), 2)
  assert.equal(drawImage.mock.callCount(), 0)
})

test('turning the camera rotates the raw subject once before adding the upright backdrop', async (t) => {
  const context = { setTransform: t.mock.fn(), drawImage: t.mock.fn() }
  const source = { getContext: () => context }
  inject(t, 'document', { createElement: () => source })
  const canvas = { getContext: () => ({}) }
  const frame = {}
  const model = { paint: t.mock.fn(), close: t.mock.fn() }
  const settings = { background: 'replace', turn: true, model: async () => model }
  const painter = cameraPreviewPaint(canvas, settings, () => {})
  t.after(painter.close)
  painter.paint(frame, 720, 1280)
  await Promise.resolve()
  painter.paint(frame, 720, 1280)
  assert.deepEqual(context.setTransform.mock.calls[0].arguments, [-1, 0, 0, -1, 720, 1280])
  assert.deepEqual(context.drawImage.mock.calls[0].arguments, [frame, 0, 0])
  assert.deepEqual(model.paint.mock.calls[0].arguments, [source, canvas])
})

test('processed webcam packets bypass the model while ordinary preview JPEGs still use it', async (t) => {
  let socket
  const jpeg = { width: 320, height: 180, close: t.mock.fn() }
  inject(
    t,
    'WebSocket',
    class {
      constructor() {
        socket = this
      }
      close() {}
    },
  )
  inject(t, 'createImageBitmap', async () => jpeg)
  const drawImage = t.mock.fn()
  const model = { paint: t.mock.fn(), close: t.mock.fn() }
  const settings = { background: 'replace', model: t.mock.fn(async () => model) }
  const handle = openPreview(
    'local',
    { getContext: () => ({ drawImage }) },
    () => {},
    () => {},
    { settings },
  )
  t.after(handle.close)
  const packet = async (type) => {
    socket.onmessage({ data: new Uint8Array([type, 0xff, 0xd8]).buffer })
    await Promise.resolve()
  }
  await packet(6)
  assert.equal(drawImage.mock.callCount(), 1)
  assert.equal(settings.model.mock.callCount(), 0)
  await packet(3)
  await packet(3)
  assert.equal(settings.model.mock.callCount(), 1)
  assert.equal(model.paint.mock.callCount(), 1)
  assert.equal(drawImage.mock.callCount(), 1)
  assert.equal(jpeg.close.mock.callCount(), 3)
})
