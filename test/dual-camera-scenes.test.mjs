import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { buildSync } from 'esbuild'

const code = buildSync({
  entryPoints: ['preview/scenes.ts'],
  bundle: true,
  platform: 'node',
  write: false,
  external: ['react'],
}).outputFiles[0].text
const mod = { exports: {} }
new Function('module', 'require', code)(mod, createRequire(import.meta.url))
const { drawClosedScene, studioScenes } = mod.exports

function camera(videoWidth = 1920, videoHeight = 1080) {
  const track = { readyState: 'live', enabled: true, muted: false }
  return { videoWidth, videoHeight, muted: true, readyState: 4, track, srcObject: { getVideoTracks: () => [track] } }
}

// Emulate the visible canvas after each full repaint, including clip state
// and a previously shared desktop that must never survive a closed scene.
function paint(first, second, w = 1920, h = 1080, mode = 'twoCameras') {
  const visible = ['desktop'],
    labels = [],
    stack = []
  let mask
  const ctx = {
    fillRect(...rect) {
      assert.deepEqual(rect, [0, 0, w, h])
      assert.equal(mask, undefined)
      visible.length = 0
    },
    fillText(label) {
      labels.push(label)
    },
    save() {
      stack.push(mask)
    },
    restore() {
      mask = stack.pop()
    },
    beginPath() {},
    roundRect(...box) {
      this.box = box
    },
    clip() {
      mask = this.box
    },
    drawImage(video, ...rect) {
      if (video.fail) throw new DOMException('Camera frame expired', 'InvalidStateError')
      visible.push({ video, mask, rect })
    },
  }
  assert.equal(drawClosedScene(ctx, mode, first, w, h, second), true)
  assert.equal(stack.length, 0)
  assert.equal(mask, undefined)
  return { visible, labels }
}

function checkTile(draw, video, x, y, w, h) {
  assert.equal(draw.video, video)
  assert.deepEqual(draw.mask, [x, y, w, h, 0])
  const [left, top, width, height] = draw.rect
  assert.ok(Math.abs(width / height - video.videoWidth / video.videoHeight) < 1e-8)
  assert.ok(Math.abs(left + width / 2 - (x + w / 2)) < 1e-8)
  assert.ok(Math.abs(top + height / 2 - (y + h / 2)) < 1e-8)
  assert.ok(Math.abs(Math.min(width / w, height / h) - 1) < 1e-8)
}

test('Two cameras uses equal, centered cover crops side by side in landscape and stacked in portrait', () => {
  assert.deepEqual(studioScenes.at(-2), { id: 'twoCameras', name: 'Two cameras' })
  const a = camera(),
    b = camera(1080, 1920)
  const wide = paint(a, b)
  assert.equal(wide.visible.length, 2)
  assert.deepEqual(wide.labels, [])
  checkTile(wide.visible[0], a, 0, 0, 960, 1080)
  checkTile(wide.visible[1], b, 960, 0, 960, 1080)
  const tall = paint(a, b, 1080, 1920)
  assert.equal(tall.visible.length, 2)
  assert.deepEqual(tall.labels, [])
  checkTile(tall.visible[0], a, 0, 0, 1080, 960)
  checkTile(tall.visible[1], b, 0, 960, 1080, 960)
})

test('A lost feed leaves the other camera full frame, never a desktop or a frozen half', () => {
  const good = camera(640, 480)
  const muted = camera(),
    ended = camera(),
    disabled = camera()
  muted.track.muted = true
  ended.track.readyState = 'ended'
  disabled.track.enabled = false
  for (const bad of [
    undefined,
    muted,
    ended,
    disabled,
    { ...camera(), paused: true },
    { ...camera(), ended: true },
    { ...camera(), srcObject: null },
    { ...camera(), fail: true },
    good,
  ]) {
    for (const [a, b] of [
      [bad, good],
      [good, bad],
    ]) {
      const { visible, labels } = paint(a, b, 720, 1280)
      assert.deepEqual(labels, [])
      assert.equal(visible.length, 1)
      checkTile(visible[0], good, 0, 0, 720, 1280)
    }
  }
  muted.track.muted = false
  assert.equal(paint(good, muted).visible.length, 2)
})

test('Failed or missing feeds keep the studio closed, and other scenes ignore the second camera', () => {
  const bad = { ...camera(), fail: true }
  const unavailable = { visible: [], labels: ['Camera unavailable'] }
  assert.deepEqual(paint(undefined, undefined), unavailable)
  assert.deepEqual(paint(bad, { ...bad }), unavailable)
  assert.deepEqual(paint(undefined, camera(), 1280, 720, 'cameraOnly'), unavailable)
  assert.deepEqual(paint(camera(), camera(), 1280, 720, 'break'), { visible: [], labels: ['Be right back'] })
})
