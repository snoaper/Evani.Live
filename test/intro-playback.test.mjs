import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as flush } from 'node:timers/promises'

// Drive the production player without a browser, account, capture device or
// network. The test clock and the media timeline advance independently.
const dir = mkdtempSync(join(tmpdir(), 'evani-intro-playback-'))
const outfile = join(dir, 'playback.cjs')
await build({ entryPoints: ['preview/introPlayback.ts'], bundle: true, platform: 'node', outfile })
const { createIntroPlayer, introTime, loadIntro, inspectIntro, introFormatError } = createRequire(import.meta.url)(
  outfile,
)
rmSync(dir, { recursive: true, force: true })

function video(duration = 13.25, result = Promise.resolve()) {
  return {
    duration,
    currentTime: 0,
    videoWidth: 1920,
    videoHeight: 1080,
    paused: true,
    plays: 0,
    released: 0,
    loads: 0,
    play() {
      this.paused = false
      this.plays++
      return result
    },
    pause() {
      this.paused = true
    },
    load() {
      this.loads++
    },
    removeAttribute(key) {
      assert.equal(key, 'src')
      delete this.src
      this.released++
    },
    advance(seconds) {
      this.currentTime = seconds
      this.ontimeupdate?.()
    },
  }
}

function studio(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const states = [],
    events = [],
    errors = []
  const mix = {
    intro() {
      events.push('gate normal audio')
      return () => events.push('restore normal audio')
    },
  }
  const player = createIntroPlayer(
    (state) => states.push(state),
    () => events.push(player.video ? 'paint intro' : 'paint scene'),
    (message) => errors.push(message),
  )
  return { player, mix, states, events, errors, status: () => states.at(-1), tick: (ms) => t.mock.timers.tick(ms) }
}

test('holds the first frame with normal audio gated until live, then plays exactly once', (t) => {
  const { player, mix, tick, status, events, errors } = studio(t)
  const clip = video(0.25)
  player.prepare(clip, mix)
  assert.deepEqual(events, ['gate normal audio', 'paint intro'])
  assert.deepEqual(status(), { phase: 'preparing', remaining: 1 })
  assert.equal(player.video, clip)
  tick(60000)
  assert.equal(clip.plays, 0)
  player.encoding()
  assert.equal(status().phase, 'waiting')
  tick(14999)
  assert.equal(clip.currentTime, 0)
  assert.equal(clip.paused, true)
  player.live()
  player.live()
  player.encoding()
  tick(2000)
  // The declared duration alone never cuts the video short.
  assert.equal(status().phase, 'playing')
  assert.equal(clip.plays, 1)
  clip.advance(0.25)
  assert.equal(status().remaining, 0)
  assert.equal(player.video, clip)
  const ended = clip.onended
  ended()
  ended()
  player.stop()
  tick(60000)
  assert.equal(status(), null)
  assert.equal(player.video, undefined)
  assert.equal(clip.released, 1)
  assert.equal(clip.loads, 1)
  assert.equal(clip.paused, true)
  assert.equal(clip.onerror, null)
  assert.equal(clip.ontimeupdate, null)
  assert.equal(clip.onended, null)
  assert.deepEqual(events, ['gate normal audio', 'paint intro', 'paint scene', 'restore normal audio'])
  assert.deepEqual(errors, [])
})

test('fallback starts once after 15 seconds and does not limit the clip length', (t) => {
  const { player, mix, tick, status, events } = studio(t)
  const clip = video(4 * 3600 + 0.125)
  player.prepare(clip, mix)
  player.encoding()
  tick(14999)
  assert.equal(clip.plays, 0)
  tick(1)
  assert.equal(clip.plays, 1)
  player.live()
  assert.equal(status().remaining, 14401)
  for (let second = 9; second < clip.duration; second += 9) {
    tick(9000)
    clip.advance(second)
  }
  assert.equal(clip.plays, 1)
  assert.deepEqual(status(), { phase: 'playing', remaining: 1 })
  assert.equal(events.includes('restore normal audio'), false)
  clip.onended()
  assert.equal(status(), null)
  assert.equal(events.at(-1), 'restore normal audio')
})

test('cancelling startup and skipping during playback cancel all deadlines and restore the scene once', (t) => {
  const { player, mix, tick, status, events, errors } = studio(t)
  for (const phase of ['preparing', 'waiting', 'playing']) {
    const clip = video()
    player.prepare(clip, mix)
    if (phase !== 'preparing') player.encoding()
    if (phase === 'playing') player.live()
    assert.equal(status().phase, phase)
    const { onended, onerror, ontimeupdate } = clip
    player.stop()
    player.stop()
    onended()
    onerror()
    ontimeupdate?.()
    player.live()
    tick(60000)
    assert.equal(clip.released, 1)
    assert.equal(clip.plays, phase === 'playing' ? 1 : 0)
    assert.equal(status(), null)
  }
  assert.equal(events.filter((x) => x === 'restore normal audio').length, 3)
  assert.equal(events.filter((x) => x === 'paint scene').length, 3)
  assert.deepEqual(errors, [])
})

test('a replaced video cannot stop the new one through late events or delayed play rejection', async (t) => {
  const { player, mix, events, errors, status } = studio(t)
  const pending = Promise.withResolvers()
  const old = video(11, pending.promise)
  player.prepare(old, mix)
  player.encoding()
  player.live()
  const { onended, onerror, ontimeupdate } = old
  const next = video()
  player.prepare(next, mix)
  player.encoding()
  const before = events.slice()
  onended()
  onerror()
  ontimeupdate()
  pending.reject(Error('late playback failure'))
  await flush()
  assert.equal(player.video, next)
  assert.equal(status().phase, 'waiting')
  assert.equal(old.released, 1)
  assert.deepEqual(events, before)
  assert.deepEqual(errors, [])
  player.live()
  next.onended()
  assert.equal(next.released, 1)
})

test('a stall, decoder failure or rejected play holds the scene and audio until an explicit cut', async (t) => {
  const { player, mix, tick, status, events, errors } = studio(t)
  for (const cause of ['stall', 'error before live', 'error while playing', 'rejected play']) {
    events.length = 0
    const pending = Promise.withResolvers()
    const clip = video(60, cause === 'rejected play' ? pending.promise : Promise.resolve())
    player.prepare(clip, mix)
    player.encoding()
    if (cause !== 'error before live') player.live()
    if (cause === 'stall') {
      tick(8000)
      clip.advance(7.5)
      tick(9999)
      assert.equal(status().phase, 'playing')
      clip.advance(7.5) // A repeated timeupdate is not decoder progress.
      tick(1)
    } else if (cause === 'rejected play') {
      pending.reject(Error('play refused'))
      await flush()
    } else clip.onerror()
    assert.equal(status().phase, 'interrupted', cause)
    assert.equal(clip.paused, true)
    clip.advance(60)
    clip.onended()
    player.live()
    tick(60000)
    assert.equal(player.video, clip)
    assert.equal(status().phase, 'interrupted')
    assert.deepEqual(events, ['gate normal audio', 'paint intro'])
    player.stop()
    assert.deepEqual(events.slice(-2), ['paint scene', 'restore normal audio'])
    assert.equal(clip.released, 1)
  }
  assert.deepEqual(errors, [])
})

test('offline preview plays immediately, cleans up on end or failure and never touches the stream mix', (t) => {
  const { player, errors, status, tick, events } = studio(t)
  const clip = video()
  player.prepare(clip)
  assert.equal(clip.plays, 1)
  assert.equal(status().phase, 'preview')
  clip.onended()
  assert.equal(status(), null)
  assert.equal(clip.released, 1)
  const stalled = video()
  player.prepare(stalled)
  tick(10000)
  assert.equal(status(), null)
  assert.equal(stalled.released, 1)
  assert.equal(errors.length, 1)
  assert.deepEqual(events, ['paint intro', 'paint scene', 'paint intro', 'paint scene'])
})

test('audio setup failures release the staged clip before any scene takeover', (t) => {
  const { player, events } = studio(t)
  const clip = video()
  assert.throws(
    () =>
      player.prepare(clip, {
        intro() {
          throw Error('private detail')
        },
      }),
    /Could not route intro audio/,
  )
  assert.equal(clip.released, 1)
  assert.equal(clip.plays, 0)
  assert.equal(player.video, undefined)
  assert.deepEqual(events, [])
})

test('clip loading waits for decoded video and releases invalid, timed-out and cancelled sources', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let next
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement(tag) {
        assert.equal(tag, 'video')
        return next
      },
    },
  })
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, 'document', prior)
    else delete globalThis.document
  })
  next = video()
  const cancel = new AbortController()
  const loaded = loadIntro('blob:fixture', cancel.signal)
  assert.equal(next.loop, false)
  assert.equal(next.plays, 0)
  next.onloadeddata()
  assert.equal(await loaded, next)
  cancel.abort()
  t.mock.timers.tick(20000)
  assert.equal(next.released, 0)
  assert.equal(next.onerror, null)
  next = video(Infinity)
  const unindexed = loadIntro('blob:unindexed')
  next.onloadeddata()
  assert(next.currentTime > 3600)
  next.duration = 17
  next.onseeked()
  assert.equal(next.currentTime, 0)
  next.onseeked()
  assert.equal(await unindexed, next)
  assert.equal(next.onseeked, null)
  for (const action of ['cancel', 'error', 'timeout', 'audio only', 'zero duration']) {
    next = video()
    const controller = new AbortController()
    const rejected = assert.rejects(loadIntro('blob:bad', controller.signal), { message: introFormatError })
    if (action === 'cancel') controller.abort()
    else if (action === 'error') next.onerror()
    else if (action === 'timeout') t.mock.timers.tick(15000)
    else {
      if (action === 'audio only') next.videoWidth = 0
      else next.duration = 0
      next.onloadeddata()
    }
    await rejected
    assert.equal(next.released, 1)
    assert.equal(next.onloadeddata, null)
    assert.equal(next.onerror, null)
  }
  const revoke = t.mock.method(URL, 'revokeObjectURL')
  for (const valid of [true, false]) {
    next = video()
    const inspected = inspectIntro(new Blob(['fixture']))
    const source = next.src
    if (valid) {
      next.onloadeddata()
      assert.equal(await inspected, next.duration)
    } else {
      next.onerror()
      await assert.rejects(inspected)
    }
    assert.equal(next.released, 1)
    assert.equal(revoke.mock.calls.at(-1).arguments[0], source)
  }
})

test('duration labels round up, do not go negative and support long videos', () => {
  for (const [seconds, expected] of [
    [-1, '0:00'],
    [0, '0:00'],
    [0.01, '0:01'],
    [59.99, '1:00'],
    [60, '1:00'],
    [3599.8, '1:00:00'],
    [3723, '1:02:03'],
    [90061, '25:01:01'],
  ])
    assert.equal(introTime(seconds), expected)
})
