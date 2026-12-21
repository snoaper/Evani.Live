import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, statSync, unlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { build } from 'esbuild'

const b = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: [
      "export * from './src/shared/cameraVideo'",
      "export * from './src/main/cameraVideo'",
      "export * from './src/renderer/src/cameraVideo'",
      "export { createCameraEffect } from './src/renderer/src/cameraEffect'",
    ].join('\n'),
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
  external: ['electron'],
  plugins: [
    {
      name: 'synthetic-mask',
      setup(b) {
        b.onResolve({ filter: /^@mediapipe\/tasks-vision$/ }, () => ({ path: 'mask', namespace: 'mock' }))
        b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
          contents: `
        export const ImageSegmenter = { async createFromOptions() {
          return {
            close() {},
            segmentForVideo(_, __, done) {
              done({confidenceMasks:[{getAsFloat32Array() { return new Float32Array(256*256) }}]})
            }
          }
        }}
      `,
        }))
      },
    },
  ],
})
const m = {}
const require = createRequire(import.meta.url)
const dialog = { showOpenDialog: async () => ({ canceled: true }) }
new Function('module', 'require', b.outputFiles[0].text)(m, (id) => (id === 'electron' ? { dialog } : require(id)))
const api = m.exports
const id = 'a'.repeat(32) + '.mp4'
const ffmpeg = process.env.EVANI_TEST_FFMPEG

function folder(t) {
  const d = mkdtempSync(join(tmpdir(), 'evani-video-background-'))
  t.after(() => rmSync(d, { recursive: true, force: true }))
  return d
}

test('Windows background picker accepts opaque asset names only and cancellation never imports a renderer path', async (t) => {
  const dir = folder(t)
  assert.equal(api.isCameraVideo(id), true)
  assert.equal(api.cameraVideoUrl(id), 'vibedeck-asset://camera-video/' + id)
  for (const name of [
    'https://example.com/v.mp4',
    'C:/private/video.mp4',
    'file:///video.mp4',
    '../' + id,
    id + '?x',
    id + '#fragment',
    id.replace('mp4', 'exe'),
  ]) {
    assert.equal(api.isCameraVideo(name), false)
    assert.throws(() => api.cameraVideoUrl(name))
  }
  const pick = api.registerCameraVideo(
    dir,
    () => ({ isDestroyed: () => false }),
    () => '/unused/ffmpeg',
  )
  assert.equal(await pick('file:///arbitrary.mp4'), null)
  await assert.rejects(api.importCameraVideo('unused', dir, 'https://example.com/a.mp4'))
  await assert.rejects(api.importCameraVideo('unused', dir, '//remote/video.mp4'))
  await assert.rejects(api.importCameraVideo('unused', dir, 'relative.mp4'))
  writeFileSync(join(dir, id), 'private')
  for (const url of [
    api.cameraVideoUrl(id) + '?token=1',
    'vibedeck-asset://another/' + id,
    'vibedeck-asset://camera-video/%2f' + id,
  ]) {
    assert.equal((await api.cameraVideoResponse(new Request(url), dir)).status, 404)
  }
  assert.equal(
    (await api.cameraVideoResponse(new Request(api.cameraVideoUrl(id), { method: 'POST' }), dir)).status,
    404,
  )
})

test(
  'camera background import strips sound, keeps moving video and streams independently of the original file',
  { skip: !ffmpeg },
  async (t) => {
    const dir = folder(t)
    const src = join(dir, 'a private file.mp4')
    const store = join(dir, 'library')
    const run = (...args) => {
      const result = spawnSync(ffmpeg, ['-hide_banner', '-nostdin', ...args], { timeout: 10000 })
      assert.equal(result.status, 0, result.stderr.toString())
      return result
    }
    run(
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=160x90:r=8:d=1',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=550:duration=1',
      '-c:v',
      'mpeg4',
      '-c:a',
      'aac',
      src,
    )
    const picked = await api.importCameraVideo(ffmpeg, store, src)
    assert.deepEqual(Object.keys(picked), ['id'])
    assert.ok(api.isCameraVideo(picked.id))
    unlinkSync(src)
    const file = join(store, picked.id)
    const info = run('-stream_loop', '1', '-i', file, '-f', 'framemd5', '-')
    assert.doesNotMatch(info.stderr.toString(), /Audio:/)
    const hashes = info.stdout
      .toString()
      .split('\n')
      .filter((line) => /^0,/.test(line))
      .map((line) => line.split(',').at(-1).trim())
    assert.equal(hashes.length, 16)
    assert.deepEqual(hashes.slice(0, 8), hashes.slice(8))
    assert.ok(new Set(hashes).size > 1)
    const url = api.cameraVideoUrl(picked.id)
    const response = await api.cameraVideoResponse(new Request(url, { headers: { range: 'bytes=0-63' } }), store)
    assert.equal(response.status, 206)
    assert.equal(response.headers.get('content-type'), 'video/mp4')
    assert.equal(response.headers.get('content-range'), 'bytes 0-63/' + statSync(file).size)
    assert.equal(response.headers.get('access-control-allow-origin'), '*')
    assert.equal((await response.arrayBuffer()).byteLength, 64)
    writeFileSync(src, 'not a video')
    await assert.rejects(api.importCameraVideo(ffmpeg, store, src), (e) => !e.message.includes(src))
  },
)

function fakeBrowser(t, fail = false) {
  const videos = []
  const calls = []
  const canvas = () => {
    const c = { width: 320, height: 180 }
    const ctx = {
      canvas: c,
      drawImage(...args) {
        calls.push(args)
      },
      save() {},
      restore() {},
      getImageData() {},
      putImageData() {},
      createImageData(w, h) {
        return { data: new Uint8ClampedArray(w * h * 4) }
      },
    }
    c.getContext = () => ctx
    return c
  }
  const media = () => {
    const video = {
      videoWidth: 640,
      videoHeight: 480,
      readyState: 4,
      paused: false,
      loaded: false,
      async play() {
        if (fail) throw Error('Unsupported codec')
      },
      pause() {
        this.paused = true
      },
      removeAttribute(k) {
        delete this[k]
      },
      load() {
        this.loaded = true
      },
    }
    videos.push(video)
    return video
  }
  const env = {
    document: {
      baseURI: 'file:///camera.html',
      createElement(name) {
        return name === 'video' ? media() : canvas()
      },
    },
    location: { pathname: '/camera.html' },
    XMLHttpRequest: class {
      open() {}
      send() {
        this.response = new ArrayBuffer(16)
        this.status = 200
        this.onload()
      }
    },
  }
  for (const [key, value] of Object.entries(env)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => (old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]))
  }
  return { videos, calls, canvas, media }
}

test('muted looping video is decoded once, covers the scene without stretching and releases on close', async (t) => {
  const { videos, calls, canvas, media } = fakeBrowser(t)
  await api.checkCameraVideo(id)
  assert.ok(videos[0].paused && videos[0].loaded)
  const effect = await api.createCameraEffect({ background: 'replace', backgroundVideo: id })
  const video = videos[1]
  assert.equal(video.src, api.cameraVideoUrl(id))
  assert.ok(video.loop && video.muted && video.defaultMuted && video.playsInline)
  assert.equal(video.volume, 0)
  assert.equal(video.crossOrigin, 'anonymous')
  const scene = canvas()
  effect.paint({}, scene)
  const frame = calls.length
  video.readyState = 1
  effect.paint({}, scene)
  assert.equal(calls.length, frame, 'loop seeks retain the last complete picture')
  video.readyState = 4
  effect.paint({}, scene)
  assert.equal(videos.length, 2)
  assert.deepEqual(
    calls.filter(([v]) => v === video).map((a) => a.slice(1)),
    [
      [0, -30, 320, 240],
      [0, -30, 320, 240],
    ],
  )
  video.error = {}
  assert.throws(() => effect.paint({}, scene), /media unavailable/)
  effect.close()
  assert.ok(video.paused && video.loaded)
  assert.equal(video.src, undefined)
  const external = media()
  const ownedElsewhere = await api.createCameraEffect({ background: 'replace' }, external)
  ownedElsewhere.paint({}, canvas())
  ownedElsewhere.close()
  assert.equal(external.paused, false)
})

test('switching away during media startup closes the old decoder', async (t) => {
  const { videos } = fakeBrowser(t)
  const lifetime = new AbortController()
  const opening = api.openCameraVideo(id, lifetime.signal)
  lifetime.abort()
  await assert.rejects(opening, /Could not play/)
  assert.equal(videos.length, 1)
  assert.ok(videos[0].paused && videos[0].loaded)
  assert.equal(videos[0].src, undefined)
})

test('unreadable video is rejected and its decoder released before camera changes', async (t) => {
  const { videos } = fakeBrowser(t, true)
  await assert.rejects(api.checkCameraVideo(id), /Could not play/)
  assert.ok(videos[0].paused && videos[0].loaded)
  await assert.rejects(api.openCameraVideo('https://example.com/remote.mp4'))
  assert.equal(videos.length, 1)
})
