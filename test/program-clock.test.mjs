import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'evani-clock-'))
const outfile = join(dir, 'clock.cjs')
await build({ entryPoints: ['preview/programClock.ts'], bundle: true, platform: 'node', outfile })
const { createProgramClock } = createRequire(import.meta.url)(outfile)
rmSync(dir, { recursive: true, force: true })

// Advance both clocks explicitly so a single late wakeup can be distinguished
// from a sequence of on-time callbacks. No canvas or device is opened.
function studio(t, draw) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const paints = []
  const clock = createProgramClock(() => {
    paints.push(now)
    draw?.()
  })
  const advance = (ms) => {
    now += ms
    t.mock.timers.tick(ms)
  }
  return { clock, paints, advance }
}

function stream(requestFrame) {
  const track = {
    readyState: 'live',
    requestFrame,
    stop() {
      this.readyState = 'ended'
    },
  }
  const audio = { stop: () => assert.fail('The clock must not stop mixer audio') }
  return { track, getVideoTracks: () => [track], getAudioTracks: () => [audio], getTracks: () => [track, audio] }
}

test('one preview loop paints immediately and keeps fractional deadlines over a minute', (t) => {
  const { clock, paints, advance } = studio(t)
  clock.start()
  clock.start()
  assert.deepEqual(paints, [0])
  for (let i = 0; i < 60000; i++) advance(1)
  assert.equal(paints.length, 1801)
  for (const [i, at] of paints.entries()) assert(Math.abs(at - (i * 1000) / 30) <= 0.51)
  clock.stop()
  advance(5000)
  assert.equal(paints.at(-1), 60000)
  clock.start()
  advance(33)
  assert.deepEqual(paints.slice(-2), [65000, 65033])
  clock.stop()
})

test('a late callback skips missed frames without catch-up bursts or a permanent rate change', (t) => {
  const { clock, paints, advance } = studio(t)
  clock.start()
  advance(995)
  advance(30)
  assert.deepEqual(paints, [0, 995])
  for (let i = 0; i < 970; i++) advance(1)
  assert.equal(paints.length, 32)
  assert.equal(paints.at(-1), 1995)
  clock.stop()
})

test('only completed draws request a frame and release leaves preview and mixer audio running', (t) => {
  const log = []
  const { clock, advance } = studio(t, () => log.push('paint'))
  const video = stream(() => log.push('capture'))
  clock.start()
  assert.equal(
    clock.capture({
      captureStream(rate) {
        assert.equal(rate, 0)
        return video
      },
    }),
    video,
  )
  advance(33)
  advance(34)
  assert.deepEqual(log, ['paint', 'paint', 'capture', 'paint', 'capture'])
  clock.release(video)
  assert.equal(video.track.readyState, 'ended')
  advance(33)
  assert.deepEqual(log.slice(-2), ['capture', 'paint'])
  const next = stream(() => log.push('new'))
  clock.capture({ captureStream: () => next })
  clock.release(video)
  advance(33)
  assert.deepEqual(log.slice(-2), ['paint', 'new'])
  clock.stop()
  assert.equal(next.track.readyState, 'ended')
  advance(500)
  assert.equal(log.at(-1), 'new')
})

test('an ended track and an incomplete paint cannot publish a frame', (t) => {
  let fail = false
  let frames = 0
  const { clock, advance } = studio(t, () => {
    if (fail) throw new DOMException('Interrupted paint', 'InvalidStateError')
  })
  const video = stream(() => frames++)
  clock.capture({ captureStream: () => video })
  clock.start()
  assert.equal(frames, 1)
  fail = true
  advance(33)
  assert.equal(frames, 1)
  fail = false
  advance(34)
  assert.equal(frames, 2)
  video.track.stop()
  advance(33)
  assert.equal(frames, 2)
  clock.stop()
})

for (const mode of ['zero rate rejected', 'requestFrame missing']) {
  test('browser-paced fallback when ' + mode, (t) => {
    const { clock, paints, advance } = studio(t)
    const probe = stream()
    const auto = stream(() => assert.fail('Browser-paced tracks are never manually sampled'))
    const rates = []
    const canvas = {
      captureStream(rate) {
        rates.push(rate)
        if (rate === 30) return auto
        if (mode === 'zero rate rejected') throw Error('Unsupported rate')
        return probe
      },
    }
    clock.start()
    assert.equal(clock.capture(canvas), auto)
    assert.deepEqual(rates, [0, 30])
    if (mode === 'requestFrame missing') assert.equal(probe.track.readyState, 'ended')
    assert.throws(() => clock.capture(canvas), /already in progress/)
    advance(33)
    clock.release()
    assert.equal(auto.track.readyState, 'ended')
    advance(34)
    assert.deepEqual(paints, [0, 33, 67])
    clock.stop()
  })
}

test('both outputs sample the same paint and release video without stopping shared audio', (t) => {
  const log = []
  const { clock, advance } = studio(t, () => log.push('paint'))
  const wide = stream(() => log.push('wide'))
  const portrait = stream(() => log.push('portrait'))
  const canvas = { captureStream: () => portrait }
  assert.throws(() => clock.capturePortrait(canvas))
  clock.capture({ captureStream: () => wide })
  clock.capturePortrait(canvas)
  assert.throws(() => clock.capturePortrait(canvas))
  clock.start()
  advance(33)
  assert.deepEqual(log, ['paint', 'wide', 'portrait', 'paint', 'wide', 'portrait'])
  portrait.track.stop()
  advance(34)
  assert.deepEqual(log.slice(-2), ['paint', 'wide'])
  clock.release(wide)
  assert.equal(portrait.track.readyState, 'ended')
  const next = stream()
  clock.capture({ captureStream: () => next })
  const other = stream()
  clock.capturePortrait({ captureStream: () => other })
  clock.stop()
  assert.equal(other.track.readyState, 'ended')
})

function dualFixture(t, height = 720) {
  const log = []
  const { clock, advance } = studio(t, () => log.push('paint'))
  const camera = (name, width, height) => {
    const media = stream(() => log.push(name))
    media.addTrack = t.mock.fn()
    return { width, height, captureStream: () => media, media }
  }
  const wide = camera('wide', (height * 16) / 9, height)
  const portrait = camera('portrait', height, (height * 16) / 9)
  const clone = { kind: 'audio', readyState: 'live', stop: t.mock.fn() }
  const sound = { ...clone, stop: t.mock.fn(), clone: () => clone }
  return { clock, advance, log, wide, portrait, clone, sound }
}

for (const height of [720, 1080]) {
  test(
    'paired canvas capture has a shared paint clock, isolated mixer tracks and deterministic release at ' +
      height +
      'p',
    (t) => {
      const { clock, advance, log, wide, portrait, clone, sound } = dualFixture(t, height)
      const pair = clock.captureDual(wide, portrait, sound)
      assert.equal(pair.wide, wide.media)
      assert.equal(pair.portrait, portrait.media)
      assert.equal(wide.media.addTrack.mock.calls[0].arguments[0], sound)
      assert.equal(portrait.media.addTrack.mock.calls[0].arguments[0], clone)
      clock.start()
      advance(33)
      assert.deepEqual(log, ['paint', 'wide', 'portrait', 'paint', 'wide', 'portrait'])
      clock.release(pair.wide)
      clock.stop()
      assert.equal(sound.stop.mock.callCount(), 0)
      assert.equal(clone.stop.mock.callCount(), 1)
      assert.equal(wide.media.track.readyState, 'ended')
      assert.equal(portrait.media.track.readyState, 'ended')
    },
  )
}

test('mis-sized canvases and dead mixer audio fail closed before obtaining either capture', (t) => {
  const { clock, wide, portrait, sound } = dualFixture(t)
  assert.throws(() => clock.captureDual(wide, wide, sound), /9:16/)
  assert.throws(() => clock.captureDual(wide, portrait, { ...sound, readyState: 'ended' }), /audio/)
  assert.equal(wide.media.track.readyState, 'live')
  assert.equal(portrait.media.track.readyState, 'live')
  clock.captureDual(wide, portrait, sound)
  clock.stop()
})

test('partial dual capture failure releases both videos and the clone without invalidating the mixer or retry', (t) => {
  const { clock, wide, portrait, sound, clone } = dualFixture(t)
  portrait.media.addTrack = () => {
    throw Error('Missing recorder')
  }
  assert.throws(() => clock.captureDual(wide, portrait, sound), /Missing recorder/)
  assert.equal(sound.stop.mock.callCount(), 0)
  assert.equal(clone.stop.mock.callCount(), 1)
  assert.equal(wide.media.track.readyState, 'ended')
  assert.equal(portrait.media.track.readyState, 'ended')
  const retry = stream(() => {})
  assert.equal(clock.capture({ captureStream: () => retry }), retry)
  clock.stop()
})
