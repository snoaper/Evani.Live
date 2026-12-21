import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { createRequire } from 'node:module'
import { setImmediate as flush } from 'node:timers/promises'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildCamera } from '../scripts/build-camera.mjs'

const require = createRequire(import.meta.url)
const code = buildSync({
  stdin: {
    contents: `
    export * from './preview/CameraBackground'
    export * from './preview/cameraPresets'
    export * from './preview/cameraAssets'
  `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: 'node',
  write: false,
  format: 'cjs',
  jsx: 'automatic',
  external: ['react', '../src/renderer/src/cameraEffect'],
}).outputFiles[0].text
const movie = () => new Blob(['clip'], { type: 'video/mp4' })
const image = () => new Blob(['still'], { type: 'image/png' })
function track(id) {
  return {
    kind: 'video',
    label: id,
    enabled: true,
    readyState: 'live',
    getSettings: () => ({ deviceId: id }),
    stop() {
      this.readyState = 'ended'
    },
  }
}
class Stream {
  constructor(tracks) {
    this.tracks = tracks
  }
  getTracks() {
    return this.tracks
  }
  getVideoTracks() {
    return this.tracks
  }
}
function fixture(t) {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  const saved = new Map(),
    videos = [],
    controls = [],
    tracks = []
  const indexedDB = {
    open() {
      const request = {
        result: {
          close() {},
          transaction() {
            const tx = {
              objectStore: () => ({
                get: (key) => ({ result: saved.get(key) }),
                put: (data, key) => {
                  saved.set(key, structuredClone(data))
                  return {}
                },
              }),
            }
            queueMicrotask(() => tx.oncomplete())
            return tx
          },
        },
      }
      queueMicrotask(() => request.onsuccess())
      return request
    },
  }
  const document = {
    createElement(type) {
      if (type === 'video') {
        const player = {
          videoWidth: 1920,
          videoHeight: 1080,
          readyState: 2,
          currentTime: 0,
          async play() {
            this.paused = false
          },
          pause() {
            this.paused = true
          },
          load() {},
          removeAttribute(name) {
            delete this[name]
          },
        }
        videos.push(player)
        return player
      }
      assert.equal(type, 'canvas')
      return {
        getContext: () => ({ drawImage() {} }),
        toDataURL: () => 'data:image/jpeg;base64,photo',
        captureStream(fps) {
          assert.equal(fps, 20)
          const synthetic = track('masked')
          tracks.push(synthetic)
          return new Stream([synthetic])
        },
      }
    },
  }
  const url = { createObjectURL: t.mock.fn(() => 'blob:local'), revokeObjectURL: t.mock.fn() }
  const bitmap = { width: 1920, height: 1080, close: t.mock.fn() }
  const createCameraEffect = t.mock.fn(async (options, movie) => {
    const effect = {
      options,
      movie,
      frames: [],
      paint(source, canvas) {
        this.frames.push({ source, canvas, position: movie?.currentTime })
      },
      close: t.mock.fn(),
    }
    controls.push(effect)
    return effect
  })
  const module = { exports: {} }
  new Function('module', 'require', 'document', 'MediaStream', 'indexedDB', 'URL', 'createImageBitmap', code)(
    module,
    (id) => (id.endsWith('cameraEffect') ? { createCameraEffect } : require(id)),
    document,
    Stream,
    indexedDB,
    url,
    async () => bitmap,
  )
  const camera = track('studio')
  const raw = { srcObject: new Stream([camera]) }
  const session = module.exports.cameraSession(camera)
  return {
    ...module.exports,
    camera,
    raw,
    session,
    saved,
    videos,
    controls,
    tracks,
    url,
    bitmap,
    createCameraEffect,
    indexedDB,
    tick: (ms) => t.mock.timers.tick(ms),
  }
}

test('named media and selected background restore only for the same camera', async (t) => {
  const { cameraSession, session, addPreset, saved, activeMedia, raw } = fixture(t)
  const release = session.subscribe(() => {})
  assert.equal(session.video(raw), undefined)
  await flush()
  assert.equal(session.video(raw), raw)
  const next = addPreset(session.state.profile, '  Night show  ', movie())
  assert.equal(next.presets[0].name, 'Night show')
  assert.throws(() => addPreset(next, 'NIGHT SHOW', image()))
  assert.throws(() => addPreset(next, 'Off', image()))
  assert.throws(() => addPreset(next, 'Slides', new Blob(['a'], { type: 'text/plain' })))
  assert.throws(() => activeMedia({ active: 'unknown', presets: [] }))
  session.apply(next)
  assert.equal(session.video(raw), undefined)
  await flush()
  assert.equal(saved.get('studio').active, next.active)
  release()
  const restored = cameraSession(track('studio')),
    guest = cameraSession(track('guest'))
  t.after(restored.subscribe(() => {}))
  t.after(guest.subscribe(() => {}))
  await flush()
  assert.equal(restored.state.profile.active, next.active)
  assert.deepEqual(guest.state.profile, { active: 'off', presets: [] })
  assert.equal(activeMedia(restored.state.profile).type, 'video/mp4')
})

test('only masked pixels leave a real-time looping video backdrop, with one shared session and no audio', async (t) => {
  const { session, addPreset, camera, raw, tracks, videos, controls, url, tick } = fixture(t)
  const first = session.subscribe(() => {}),
    second = session.subscribe(() => {})
  await flush()
  session.apply(addPreset(session.state.profile, 'Loop', movie()))
  await flush()
  assert.equal(controls.length, 1)
  const [engine] = controls
  assert.equal(engine.options.background, 'replace')
  assert.equal(engine.movie.loop, true)
  assert.equal(engine.movie.src, 'blob:local')
  assert.ok(videos.every((v) => v.muted && v.defaultMuted && v.playsInline))
  assert.equal(session.video(raw).srcObject.getVideoTracks()[0], tracks[0])
  assert.deepEqual(engine.frames[0].source.srcObject.getTracks(), [camera])
  assert.equal(engine.frames[0].canvas.width, 1280)
  assert.equal(engine.frames[0].canvas.height, 720)
  engine.movie.currentTime = 1.5
  tick(50)
  engine.movie.readyState = 1
  tick(50)
  engine.movie.readyState = 2
  engine.movie.currentTime = 0
  tick(50)
  assert.deepEqual(
    engine.frames.map((f) => f.position),
    [0, 1.5, 0],
  )
  first()
  assert.equal(engine.close.mock.callCount(), 0)
  second()
  tick(100)
  assert.equal(engine.frames.length, 3)
  assert.equal(engine.close.mock.callCount(), 1)
  assert.equal(url.revokeObjectURL.mock.callCount(), 1)
  assert.ok(videos.every((v) => v.paused && !v.srcObject))
  assert.equal(tracks[0].readyState, 'ended')
  assert.equal(camera.readyState, 'live')
})

test('image, blur, processing failure and deliberate off never expose raw frames during transitions', async (t) => {
  const { session, raw, addPreset, controls, camera, bitmap, tracks, tick } = fixture(t)
  t.after(session.subscribe(() => {}))
  await flush()
  session.apply(addPreset(session.state.profile, 'Office', image()))
  await flush()
  assert.equal(controls[0].options.backgroundImage, 'data:image/jpeg;base64,photo')
  assert.equal(bitmap.close.mock.callCount(), 1)
  session.apply({ ...session.state.profile, active: 'blur' })
  assert.equal(session.video(raw), undefined)
  assert.equal(tracks[0].readyState, 'ended')
  await flush()
  assert.equal(controls[1].options.background, 'blur')
  controls[1].paint = () => {
    throw Error('Missing mask')
  }
  tick(50)
  assert.equal(session.video(raw), undefined)
  assert.match(session.state.problem, /hidden/)
  assert.equal(tracks[1].readyState, 'ended')
  assert.equal(camera.readyState, 'live')
  session.apply({ ...session.state.profile, active: 'off' })
  assert.equal(session.video(raw), undefined)
  await flush()
  assert.equal(session.video(raw), raw)
})

test('late model startup after cancellation discards the model and the looping clip', async (t) => {
  const { session, addPreset, createCameraEffect, url, tracks } = fixture(t)
  let resolve
  createCameraEffect.mock.mockImplementation(() => new Promise((r) => (resolve = r)))
  const release = session.subscribe(() => {})
  await flush()
  session.apply(addPreset(session.state.profile, 'Outside', movie()))
  await flush()
  release()
  const close = t.mock.fn()
  resolve({ close })
  await flush()
  assert.equal(close.mock.callCount(), 1)
  assert.equal(tracks.length, 0)
  assert.equal(url.revokeObjectURL.mock.callCount(), 1)
})

test('without local storage the raw camera stays hidden until the user explicitly chooses Off', async (t) => {
  const { session, indexedDB, raw } = fixture(t)
  indexedDB.open = () => {
    throw Error('denied')
  }
  t.after(session.subscribe(() => {}))
  await flush()
  assert.equal(session.video(raw), undefined)
  assert.equal(session.state.temporary, true)
  session.apply({ active: 'off', presets: [] })
  assert.equal(session.video(raw), raw)
})

test('preview build packages local segmentation files and serves only exact whitelisted asset paths', async (t) => {
  const { serveCameraAsset } = fixture(t)
  const root = mkdtempSync(join(tmpdir(), 'evani-camera-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  await buildCamera(root)
  const html = join(root, 'Evani-Studio.html')
  for (const [name, type] of [
    ['vision_wasm_internal.js', 'text/javascript; charset=utf-8'],
    ['vision_wasm_internal.wasm', 'application/wasm'],
    ['selfie_segmenter.tflite', 'application/octet-stream'],
  ]) {
    const res = { writeHead: t.mock.fn(), end: t.mock.fn() }
    assert.equal(serveCameraAsset({ method: 'GET', url: '/camera/' + name }, res, html), true)
    const length = statSync(join(root, 'camera', name)).size
    assert.deepEqual(res.writeHead.mock.calls[0].arguments, [200, { 'Content-Type': type, 'Content-Length': length }])
    assert.equal(res.end.mock.calls[0].arguments[0].length, length)
  }
  for (const url of ['/camera/../LICENSE', '/camera/camera-preload.cjs', '/camera/vision_wasm_internal.js?x=1'])
    assert.equal(serveCameraAsset({ method: 'GET', url }, {}, html), false)
  assert.equal(serveCameraAsset({ method: 'POST', url: '/camera/selfie_segmenter.tflite' }, {}, html), false)
})
