import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'evani-capture-'))
const outfile = join(dir, 'capture.cjs')
await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      export * from './preview/captureHealth'
      export * from './preview/scenes'
      export { defaultFrame, cameraGeometry } from './src/shared/cameraFrame'
    `,
  },
  bundle: true,
  platform: 'node',
  outfile,
})
const { captureCounters, drawVideo, drawCamera, defaultFrame, cameraGeometry, drawClosedScene, studioScenes } =
  createRequire(import.meta.url)(outfile)
rmSync(dir, { recursive: true, force: true })

function makeVideo() {
  const track = { readyState: 'live', enabled: true, muted: false }
  const video = {
    videoWidth: 640,
    videoHeight: 480,
    readyState: 2,
    muted: true,
    srcObject: { getVideoTracks: () => [track] },
  }
  return { track, video }
}

test('drawing skips missing, muted or unavailable frames, then resumes without restarting capture', () => {
  const { track, video } = makeVideo()
  let draws = 0
  const draw = (source) => {
    assert.equal(source, video)
    draws++
  }
  assert.equal(drawVideo(undefined, draw), false)
  assert.equal(drawVideo(video, draw), true)
  for (const [object, key, value] of [
    [track, 'muted', true],
    [track, 'readyState', 'ended'],
    [track, 'enabled', false],
    [video, 'videoWidth', 0],
    [video, 'videoHeight', 0],
    [video, 'error', {}],
    [video, 'readyState', 1],
  ]) {
    const old = object[key]
    object[key] = value
    assert.equal(drawVideo(video, draw), false)
    object[key] = old
  }
  assert.equal(
    drawVideo(video, () => {
      throw new DOMException('Frame expired', 'InvalidStateError')
    }),
    false,
  )
  assert.equal(drawVideo(video, draw), true)
  assert.equal(draws, 2)
  // The intro can deliberately hold a paused, decoded first frame.
  assert.equal(
    drawVideo({ ...video, paused: true, srcObject: null }, () => {}),
    true,
  )
})

test('camera crop and masking survive a transient draw failure without clipping the next screen', () => {
  const { video } = makeVideo()
  const w = 1280,
    h = 720
  let depth = 0,
    fail = true
  const calls = []
  const ctx = {
    save() {
      depth++
    },
    restore() {
      depth--
    },
    beginPath() {},
    roundRect(...args) {
      calls.push(args)
    },
    clip() {},
    drawImage(...args) {
      if (fail) throw new DOMException('Frame lost', 'InvalidStateError')
      calls.push(args)
    },
  }
  assert.equal(drawCamera(ctx, video, defaultFrame, w, h), false)
  assert.equal(depth, 0)
  fail = false
  assert.equal(drawCamera(ctx, video, defaultFrame, w, h), true)
  assert.equal(depth, 0)
  const { box: b, crop } = defaultFrame
  const m = cameraGeometry(defaultFrame, 4 / 3)
  assert.deepEqual(calls[1], [b.x * w, b.y * h, b.w * w, b.h * h, (Math.min(b.w * w, b.h * h) * crop.radius) / 100])
  assert.deepEqual(calls[2], [video, m.x * w, m.y * h, m.w * w, m.h * h])
})

test('measures camera, Mac and canvas independently over actual elapsed time and cancels late callbacks', () => {
  const { video: camera, track } = makeVideo()
  const { video: mac } = makeVideo()
  let callback,
    total = 90,
    dropped = 10,
    id = 0,
    cancelled
  camera.requestVideoFrameCallback = (fn) => {
    callback = fn
    return ++id
  }
  camera.cancelVideoFrameCallback = (handle) => {
    cancelled = handle
  }
  mac.getVideoPlaybackQuality = () => ({ totalVideoFrames: total, droppedVideoFrames: dropped })
  const health = captureCounters(camera, mac, 0)
  callback(0, { presentedFrames: 900 })
  callback(0, { presentedFrames: 947 })
  total += 57
  dropped += 3
  assert.deepEqual(health.read(60, 2000), { camera: 'Camera 24 fps', screen: 'Mac 27 fps', paint: 'Canvas 30 fps' })
  assert.deepEqual(health.read(30, 3000), { camera: 'Camera 0 fps', screen: 'Mac 0 fps', paint: 'Canvas 30 fps' })
  track.muted = true
  assert.equal(health.read(30, 4000).camera, 'Camera paused')
  track.muted = false
  callback(0, { presentedFrames: 1 })
  callback(0, { presentedFrames: 30 })
  assert.equal(health.read(30, 5000).camera, 'Camera 30 fps')
  health.stop()
  callback(0, { presentedFrames: 31 })
  assert.equal(cancelled, id)
})

test('missing statistics never borrow the canvas rate or the requested capture rate', () => {
  const { video } = makeVideo()
  video.requestVideoFrameCallback = () => {
    throw Error('unsupported')
  }
  video.getVideoPlaybackQuality = () => {
    throw Error('unsupported')
  }
  const health = captureCounters(video, undefined, 0)
  assert.deepEqual(health.read(30, 1000), { camera: 'Camera fps unavailable', screen: '', paint: 'Canvas 30 fps' })
  health.stop()
})

test('a late callback cannot count the same interval on both playback and presentation clocks', () => {
  const { video } = makeVideo()
  let total = 0,
    send
  video.requestVideoFrameCallback = (fn) => {
    send = fn
    return 1
  }
  video.getVideoPlaybackQuality = () => ({ totalVideoFrames: total, droppedVideoFrames: 0 })
  const health = captureCounters(video, undefined, 0)
  send(0, { presentedFrames: 1 })
  total = 30
  send(0, { presentedFrames: total })
  assert.equal(health.read(30, 1000).camera, 'Camera 30 fps')
  total = 31
  assert.equal(health.read(30, 2000).camera, 'Camera 0 fps')
  send(0, { presentedFrames: total })
  assert.equal(health.read(30, 3000).camera, 'Camera 1 fps')
  video.srcObject.getVideoTracks = () => {
    throw Error('source gone')
  }
  assert.equal(health.read(30, 4000).camera, 'Camera paused')
  health.stop()
})

test('Camera only fills 16:9 without stretching, and a lost camera never exposes the screen', () => {
  const { video, track } = makeVideo()
  const draws = [],
    masks = [],
    labels = []
  const ctx = {
    save() {},
    restore() {},
    clip() {},
    beginPath() {},
    fillRect() {},
    roundRect(...args) {
      masks.push(args)
    },
    drawImage(...args) {
      draws.push(args)
    },
    fillText(text) {
      labels.push(text)
    },
  }
  assert.deepEqual(
    studioScenes.map((s) => s.name),
    ['Screen only', 'Screen + camera', 'Camera only', 'Two cameras', 'Break'],
  )
  const paint = (mode) => drawClosedScene(ctx, mode, video, 1280, 720)
  assert.equal(paint('normal'), false)
  assert.equal(paint('cameraOnly'), true)
  assert.deepEqual(masks[0], [0, 0, 1280, 720, 0])
  assert.equal(draws[0][0], video)
  assert.deepEqual(draws[0].slice(1).map(Math.round), [0, -120, 1280, 960])
  track.muted = true
  assert.equal(paint('cameraOnly'), true)
  assert.equal(paint('break'), true)
  assert.deepEqual(labels, ['Camera unavailable', 'Be right back'])
  assert.equal(draws.length, 1)
})
