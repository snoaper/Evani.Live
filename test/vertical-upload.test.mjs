import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: ['preview/verticalUpload.ts'],
  bundle: true,
  format: 'esm',
  write: false,
})
const { publishVertical } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
)
const mb = 1024 * 1024
const chunk = '/youtube/verticalChunk/secondary'
const stop = '/youtube/verticalStop'
const ok = { ok: true, json: () => ({}) }

function fixture(t, { delay = 0, startError = false, generation = 0, keepTrack = false } = {}) {
  const videoPath = chunk + (generation ? '/' + generation : '')
  const identity = generation ? { id: 'secondary', generation } : { id: 'secondary' }
  const calls = []
  const messages = []
  const first = Promise.withResolvers()
  let now = 0
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(performance, 'now', () => now)
  t.mock.method(globalThis, 'fetch', async (path, req) => {
    calls.push({ path, ...req })
    if (path === videoPath && calls.length === 1) return first.promise
    return ok
  })
  const video = Object.assign(new EventTarget(), { readyState: 'live', stop: t.mock.fn() })
  const audio = Object.assign(new EventTarget(), { readyState: 'live', stop: t.mock.fn() })
  const recorder = {
    state: 'inactive',
    stream: {
      getVideoTracks: () => [video],
      getAudioTracks: () => [audio],
      getTracks: () => [video, audio],
    },
    start(ms) {
      this.timeslice = ms
      if (startError) throw Error()
      this.state = 'recording'
    },
    stop() {
      this.state = 'inactive'
      this.onstop?.()
    },
  }
  const release = publishVertical(recorder, 'secondary', (text) => messages.push(text), delay, generation, keepTrack)
  t.after(() => {
    release()
    assert.equal(recorder.state, 'inactive')
    assert.equal(video.stop.mock.callCount(), keepTrack ? 0 : 1)
    assert.equal(audio.stop.mock.callCount(), 0)
    for (const request of calls) {
      assert.equal(request.method, 'POST')
      assert.equal(request.headers['X-Evani-Studio'], '1')
      assert.ok(request.headers['X-Evani-Window'])
      assert.ok(request.signal instanceof AbortSignal)
      if (request.path === stop) assert.deepEqual(JSON.parse(request.body), identity)
      else assert.equal(request.path, videoPath)
    }
  })
  return {
    calls,
    messages,
    recorder,
    first,
    release,
    push: (data) => recorder.ondataavailable?.({ data: new Blob([data]) }),
    advance(ms) {
      now += ms
      t.mock.timers.tick(ms)
    },
    failed(reason) {
      assert.equal(video.stop.mock.callCount(), keepTrack ? 0 : 1)
      assert.equal(messages.length, 1)
      assert.match(messages[0], reason)
      assert.equal(calls.filter((r) => r.path === stop).length, 1)
      assert.equal(calls.at(-1).path, stop)
    },
  }
}

test('portrait follows primary startup timing and serializes bounded batches without dropping bytes', async (t) => {
  const f = fixture(t, { delay: 660 })
  assert.equal(f.recorder.timeslice, 250)
  f.advance(250)
  f.push('A')
  f.advance(250)
  f.push('B')
  assert.equal(f.calls.length, 0)
  f.advance(160)
  assert.equal(await f.calls[0].body.text(), 'AB')
  f.push('C'.repeat(mb + 3))
  f.push('D')
  assert.equal(f.calls.length, 1)
  f.first.resolve(ok)
  await setImmediate()
  assert.deepEqual(
    f.calls.map((r) => r.body.size),
    [2, mb, 4],
  )
  assert.equal(await f.calls[2].body.text(), 'CCCD')
  f.push('E')
  assert.equal(f.calls.length, 4)
  f.release()
  assert.deepEqual(f.messages, [])
})

for (const delay of [0, 660]) {
  test('primary shutdown cancels portrait uploads without a stop request, delay ' + delay, async (t) => {
    const f = fixture(t, { delay })
    f.push('A')
    f.push('B')
    f.release()
    f.first.resolve({ ok: false })
    f.advance(20_000)
    await setImmediate()
    assert.deepEqual(
      f.calls.map((r) => r.path),
      delay ? [] : [chunk],
    )
    if (!delay) assert.equal(f.calls[0].signal.aborted, true)
    assert.deepEqual(f.messages, [])
  })
}

test('a silent recorder times out despite empty events', (t) => {
  const f = fixture(t)
  f.advance(9000)
  f.push('')
  f.advance(1000)
  f.failed(/No video/)
})

test('audio-only chunks cannot keep a lost portrait picture alive', (t) => {
  const f = fixture(t, { generation: 1, keepTrack: true })
  f.push('first')
  const [video] = f.recorder.stream.getVideoTracks()
  video.readyState = 'ended'
  f.push('audio')
  assert.equal(f.calls[0].signal.aborted, true)
  f.failed(/vertical picture/)
})

test('a stopped audio clone drops only its own attempt, while late events after release do nothing', (t) => {
  const f = fixture(t, { delay: 660, keepTrack: true })
  f.push('first')
  const [audio] = f.recorder.stream.getAudioTracks()
  audio.dispatchEvent(new Event('ended'))
  audio.dispatchEvent(new Event('ended'))
  f.advance(1000)
  f.failed(/audio mix/)
})

test('in-flight fragments time out even when later data keeps arriving', (t) => {
  const f = fixture(t)
  f.push('A')
  f.advance(9500)
  f.push('B')
  f.advance(500)
  assert.equal(f.calls[0].signal.aborted, true)
  f.failed(/10 seconds/)
})

test('byte bound includes the unacknowledged request', (t) => {
  const f = fixture(t)
  f.push(new Uint8Array(8 * mb))
  f.push('X')
  f.failed(/buffer/)
})

test('fragment bound limits tiny events during the initial reserve', (t) => {
  const f = fixture(t, { delay: 660 })
  for (let i = 0; i < 257; i++) f.push('X')
  f.failed(/buffer/)
})

test('HTTP errors stop only portrait without retrying', async (t) => {
  const f = fixture(t)
  f.push('A')
  f.push('B')
  f.first.resolve({ ok: false })
  await setImmediate()
  assert.deepEqual(
    f.calls.map((r) => r.path),
    [chunk, stop],
  )
  f.failed(/encoder/)
})

test('recorder startup failure leaves the shared audio running', (t) => {
  fixture(t, { startError: true }).failed(/could not start/)
})

test('a late network rejection after recorder error does not double report', async (t) => {
  const f = fixture(t)
  f.push('A')
  f.recorder.onerror()
  f.first.reject(Error())
  await setImmediate()
  f.failed(/browser/)
})

test('an unexpected recorder stop fails portrait only', (t) => {
  const f = fixture(t)
  f.recorder.stop()
  f.failed(/unexpectedly/)
})

test('a resumed portrait uses the new generation and leaves the studio capture available', async (t) => {
  const f = fixture(t, { generation: 3, keepTrack: true })
  f.push('fresh container')
  f.first.resolve({ ok: false })
  await setImmediate()
  assert.equal(f.calls[0].path, chunk + '/3')
  assert.deepEqual(JSON.parse(f.calls.at(-1).body), { id: 'secondary', generation: 3 })
  f.failed(/encoder/)
})
