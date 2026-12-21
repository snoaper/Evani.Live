import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: ['src/shared/directorGrid.ts'],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  write: false,
})
const { drawDirectorGrid } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
)

const wide = { width: 1920, height: 1080 }
const camera = (slot, image = wide) => ({ kind: 'camera', slot, image })
const screen = (slot, image = wide) => ({ kind: 'screen', slot, image })

function fixture(width = 960, height = 540) {
  const events = [],
    pictures = [],
    labels = []
  const ctx = {
    canvas: { width, height },
    save() {
      events.push('saved')
    },
    resetTransform() {
      events.push('reset')
    },
    restore() {
      events.push('restored')
    },
    clearRect(...bounds) {
      events.push(['clear', ...bounds])
    },
    fillRect(...bounds) {
      events.push([this.fillStyle, ...bounds])
    },
    fillText(label, x, y) {
      labels.push({ label, x, y, font: this.font })
    },
    drawImage(image, x, y, w, h) {
      if (image.detached) throw Error('Frame closed')
      events.push('draw')
      pictures.push({ image, x, y, w, h })
    },
  }
  return { ctx, events, pictures, labels }
}

test('even an empty update completely replaces the previous private feed with opaque black', () => {
  const { ctx, events, pictures, labels } = fixture()
  drawDirectorGrid(ctx, wide, [])
  assert.equal(labels[0].label, 'PROGRAM')
  assert.ok(pictures[0].w > 900)
  const clear = ['saved', 'reset', ['clear', 0, 0, 960, 540], ['#000', 0, 0, 960, 540]]
  assert.deepEqual(events.slice(0, 4), clear)
  assert.equal(events.at(-1), 'restored')
  events.length = 0
  drawDirectorGrid(ctx, null, [])
  assert.deepEqual(events, [...clear, 'restored'])
  assert.equal(pictures.length, 1)
})

test('prioritizes program, fits portrait and wide feeds without cropping, and captions them outside the picture', () => {
  const { ctx, pictures, labels } = fixture()
  const host = { videoWidth: 720, videoHeight: 1280, width: 640, height: 360, readyState: 2, name: 'USB mic 55' }
  const game = { naturalWidth: 3440, naturalHeight: 1440, width: 100, height: 100, title: 'Secret window' }
  drawDirectorGrid(ctx, wide, [screen(3, game), camera(1, host)])
  assert.deepEqual(
    labels.map((l) => l.label),
    ['PROGRAM', 'CAMERA 1 (host)', 'SCREEN 3'],
  )
  const [main, cam, display] = pictures
  assert.ok(main.w > display.w * 1.9)
  assert.ok(main.x + main.w < cam.x)
  assert.ok(cam.y + cam.h < display.y)
  assert.ok(Math.abs(cam.w / cam.h - 9 / 16) < 1e-8)
  assert.ok(Math.abs(display.w / display.h - 3440 / 1440) < 1e-8)
  labels.forEach(({ x, y, font }, i) => {
    const p = pictures[i]
    assert.equal(x, p.x + p.w / 2)
    assert.ok(y < p.y)
    assert.equal(font, 'bold 18px sans-serif')
  })
})

test('shows at most one feed per numbered slot and ignores invalid slots and unknown types', () => {
  const { ctx, pictures, labels } = fixture()
  const duplicate = { width: 100, height: 100 }
  drawDirectorGrid(ctx, wide, [
    camera(4),
    camera(2),
    camera(2, duplicate),
    camera(1),
    camera(3),
    screen(2),
    screen(1),
    screen(3),
    screen(4),
    screen(-1),
    screen(0),
    camera(5),
    camera(1.5),
    screen('2'),
    { kind: 'window', slot: 1, image: wide },
  ])
  assert.deepEqual(
    labels.map((l) => l.label),
    ['PROGRAM', 'CAMERA 1 (host)', 'CAMERA 2', 'CAMERA 3', 'CAMERA 4', 'SCREEN 1', 'SCREEN 2', 'SCREEN 3', 'SCREEN 4'],
  )
  assert.equal(pictures.length, 9)
  assert.ok(pictures.every((p) => p.image === wide))
})

test('a stopped or detached frame cannot prevent another source from drawing', () => {
  const { ctx, pictures, labels } = fixture()
  const frame = { displayWidth: 640, displayHeight: 480 }
  drawDirectorGrid(ctx, { ...wide, detached: true }, [
    camera(1, { videoWidth: 1280, videoHeight: 720, readyState: 1 }),
    camera(2, { videoWidth: 1280, videoHeight: 720, ended: true }),
    screen(1, { width: 0, height: 0 }),
    screen(2, frame),
  ])
  assert.equal(pictures.length, 1)
  assert.equal(pictures[0].image, frame)
  assert.equal(labels[0].label, 'SCREEN 2')
})

test('every feed count stays inside the canvas without collisions, with or without a program feed', () => {
  const feeds = [1, 2, 3, 4].flatMap((slot) => [camera(slot), screen(slot)])
  for (const [width, height] of [
    [960, 540],
    [640, 360],
  ]) {
    for (const program of [null, wide]) {
      for (let n = 0; n <= feeds.length; n++) {
        const { ctx, pictures } = fixture(width, height)
        drawDirectorGrid(ctx, program, feeds.slice(0, n))
        assert.equal(pictures.length, n + Number(!!program))
        pictures.forEach(({ x, y, w, h }, i) => {
          assert.ok(x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= width && y + h <= height)
          assert.ok(Math.abs(w / h - 16 / 9) < 1e-8)
          for (const p of pictures.slice(0, i)) assert.ok(x + w < p.x || y + h < p.y || p.x + p.w < x || p.y + p.h < y)
        })
      }
    }
  }
})
