import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { setImmediate as tick } from 'node:timers/promises'
import { buildSync } from 'esbuild'
import { renderToStaticMarkup } from 'react-dom/server'

const require = createRequire(import.meta.url)
const compiled = buildSync({
  entryPoints: ['preview/FormatCheck.tsx'],
  bundle: true,
  write: false,
  platform: 'node',
  external: ['react'],
  loader: { '.css': 'empty' },
}).outputFiles[0].text

// Stub only local browser video primitives. No media devices, browser, network,
// recorded data or external services are used even when a test fails.
function fixture(patch = {}) {
  const tracks = [],
    videos = [],
    frames = [],
    encoders = [],
    calls = []
  function canvas(width, height) {
    return {
      width,
      height,
      captureStream(fps) {
        const track = {
          width,
          height,
          fps,
          readyState: 'live',
          enabled: true,
          muted: false,
          stop() {
            this.readyState = 'ended'
          },
        }
        tracks.push(track)
        return { getVideoTracks: () => [track] }
      },
    }
  }
  const document = {
    createElement() {
      const index = videos.length
      const video = {
        index,
        presented: 0,
        async play() {
          const [track] = this.srcObject.getVideoTracks()
          this.videoWidth = track.width
          this.videoHeight = track.height
        },
        pause() {
          this.paused = true
        },
        requestVideoFrameCallback(next) {
          this.pending = next
          if (!patch.stall)
            queueMicrotask(() => {
              this.pending = undefined
              if (patch.resize && index === 1) this.videoWidth++
              next(0, { presentedFrames: patch.stale ? 1 : ++this.presented })
            })
          return 23
        },
        cancelVideoFrameCallback(id) {
          if (id === 23) this.pending = undefined
        },
      }
      videos.push(video)
      return video
    },
  }
  class VideoFrame {
    constructor(video, { timestamp }) {
      this.video = video
      this.timestamp = timestamp
      frames.push(this)
    }
    close() {
      this.closed = true
    }
  }
  class VideoEncoder {
    static async isConfigSupported(config) {
      return { supported: !patch.unsupported && !(patch.avc && config.codec === 'vp8') }
    }
    constructor(callbacks) {
      this.index = encoders.length
      this.callbacks = callbacks
      encoders.push(this)
    }
    configure(config) {
      this.config = config
    }
    encode(frame) {
      if (patch.broken && this.index === 1) throw Error('private diagnostic')
      calls.push([this.index, frame.timestamp, frame.video.index, encoders.filter((e) => !e.closed).length])
      if (!(patch.silent && this.index === 1)) this.callbacks.output({ timestamp: frame.timestamp, byteLength: 25 })
    }
    async flush() {
      this.flushed = true
    }
    close() {
      this.closed = true
    }
  }

  let state, cleanup
  const active = { current: null }
  const hooks = {
    useRef: () => active,
    useLayoutEffect(effect) {
      if (!cleanup) cleanup = effect()
    },
    useState: () => [
      state,
      (value) => {
        state = value
      },
    ],
  }
  const mod = {}
  new Function('module', 'require', 'document', 'VideoEncoder', 'VideoFrame', compiled)(
    mod,
    (name) => (name === 'react' ? hooks : require(name)),
    document,
    VideoEncoder,
    VideoFrame,
  )
  const wide = canvas(1920, 1080),
    portrait = canvas(1080, 1920)
  return {
    wide,
    portrait,
    calls,
    tracks,
    videos,
    frames,
    encoders,
    check: (signal = new AbortController().signal) => mod.exports.checkFormats(wide, portrait, signal, 14_000_000),
    ui(disabled = false) {
      const node = mod.exports.FormatCheck({ wide: { current: wide }, portrait: { current: portrait }, disabled })
      return { html: renderToStaticMarkup(node), click: node.props.children[0].props.onClick, unmount: cleanup }
    },
    released() {
      assert.ok(tracks.every((track) => track.readyState === 'ended'))
      assert.ok(videos.every((v) => v.paused && !v.pending && !v.srcObject && v.muted && v.playsInline))
      assert.ok(frames.every((frame) => frame.closed))
      assert.ok(encoders.every((encoder) => encoder.closed))
    },
  }
}

test('nothing runs until Test both formats is clicked, and disabled Review cannot start a check', async () => {
  const f = fixture()
  assert.match(f.ui().html, /Test both formats/)
  assert.match(f.ui().html, /YouTube delivery is untested/)
  await f.ui(true).click()
  assert.equal(f.tracks.length, 0)
  await f.ui().click()
  assert.match(f.ui().html, /Encoded locally · 1920 × 1080 and 1080 × 1920/)
  f.released()
})

test('two independent live frame callbacks feed both encoders concurrently at the selected bitrate', async () => {
  const f = fixture({ avc: true })
  assert.equal((await f.check()).ok, true)
  assert.deepEqual(
    f.tracks.map((t) => t.fps),
    [30, 30],
  )
  assert.equal(f.calls.length, 24)
  for (let i = 0; i < f.calls.length; i++) {
    assert.deepEqual(f.calls[i], [i % 2, Math.round((Math.floor(i / 2) * 1e6) / 30), i % 2, 2])
  }
  assert.deepEqual(
    f.encoders.map((e) => [e.config.width, e.config.height]),
    [
      [1920, 1080],
      [1080, 1920],
    ],
  )
  assert.ok(f.encoders.every((e) => e.flushed && e.config.bitrate === 14_000_000 && e.config.codec.startsWith('avc1')))
  f.released()
})

test('incorrect dimensions, unsupported codecs and early cancellation never open either track', async () => {
  for (const reason of ['dimensions', 'unsupported', 'cancelled']) {
    const f = fixture({ unsupported: reason === 'unsupported' })
    if (reason === 'dimensions') f.portrait.height = 1918
    const result = await f.check(reason === 'cancelled' ? AbortSignal.abort() : undefined)
    assert.equal(result.ok, false)
    assert.equal(f.tracks.length, 0)
  }
})

test('a stale preview, mid-test resize, empty output or failed encoder cannot pass or leak diagnostics', async () => {
  for (const reason of ['stale', 'resize', 'silent', 'broken']) {
    const f = fixture({ [reason]: true })
    const result = await f.check()
    assert.equal(result.ok, false)
    assert.doesNotMatch(result.message, /private diagnostic/)
    assert.equal(f.encoders.length, 2)
    f.released()
  }
})

test('cancellation and unmount synchronously release both tracks, encoders and pending callbacks', async () => {
  for (const unmount of [false, true]) {
    const f = fixture({ stall: true })
    const running = f.ui().click()
    await tick()
    assert.match(f.ui().html, /Cancel test/)
    assert.equal(f.videos.length, 2)
    const late = f.videos.map((video) => video.pending)
    if (unmount) f.ui().unmount()
    else await f.ui().click()
    f.released()
    for (const callback of late) callback(0, { presentedFrames: 1 })
    await running
    assert.equal(f.frames.length, 0)
    if (!unmount) assert.match(f.ui().html, /Test cancelled/)
  }
})

test('missing canvas frames time out and release the entire check', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture({ stall: true })
  const result = f.check()
  await tick()
  t.mock.timers.tick(5001)
  assert.equal((await result).ok, false)
  f.released()
})
