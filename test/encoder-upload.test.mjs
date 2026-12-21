import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'

const dir = mkdtempSync(join(tmpdir(), 'evani-upload-'))
const outfile = join(dir, 'upload.cjs')
await build({
  entryPoints: ['preview/channel.tsx'],
  bundle: true,
  jsx: 'automatic',
  platform: 'node',
  outfile,
})
const { publish } = createRequire(import.meta.url)(outfile)
const encoder = join(dir, 'encoder.cjs')
await build({ entryPoints: ['preview/encoder.ts'], bundle: true, platform: 'node', outfile: encoder })
const { observeEncoder } = createRequire(import.meta.url)(encoder)
rmSync(dir, { recursive: true, force: true })
const mb = 1024 * 1024

test('encoder counts recent cadence corrections and only marks progress when frames and bytes advance', () => {
  const proc = Object.assign(new EventEmitter(), { stderr: new PassThrough() })
  const reported = [],
    advanced = []
  let now = 0
  observeEncoder(
    proc,
    (...data) => reported.push(data),
    assert.fail,
    () => now,
    () => advanced.push(now),
  )
  function write(second, frames, bytes, duplicates, drops) {
    now = second * 1000
    // Include a split diagnostic line that looks like a valid counter at its tail.
    const record = [
      'frame=' + frames,
      'total_size=' + bytes,
      'dup_frames=' + duplicates,
      'drop_frames=' + drops,
      'rtmps://example.invalid/DO_NOT_LOG/dup_frames=999',
      'progress=continue',
      '',
    ].join('\r\n')
    for (const letter of record) proc.stderr.write(letter)
  }
  write(0, 0, 0, 4, 1)
  write(1, 30, 750000, 6, 2)
  assert.deepEqual(reported.at(-1), [30, 6000, { duplicated: 2, dropped: 1 }])
  write(2, 30, 750001, 6, 2) // only audio progresses
  write(3, 30, 750001, 6, 2) // still a positive rolling FPS
  assert.deepEqual(advanced, [1000])
  write(4, 60, 1500000, 7, 4)
  write(5, 65, 1500000, 7, 4) // no bytes delivered
  assert.deepEqual(advanced, [1000, 4000])
  assert.deepEqual(reported.at(-1)[2], { duplicated: 1, dropped: 2 })
  write(6, 90, 2250000, 'N/A', '9007199254740992')
  assert.equal(reported.at(-1).length, 2)
  write(7, 120, 3000000, 0, 6)
  assert.deepEqual(reported.at(-1)[2], { duplicated: null, dropped: 4 })
  assert.doesNotMatch(JSON.stringify(reported), /DO_NOT_LOG|rtmps:/)
  proc.stderr.end()
})

function fakeRecorder() {
  return {
    state: 'inactive',
    start(ms) {
      assert.equal(ms, 250)
      this.state = 'recording'
    },
    stop() {
      assert.equal(this.state, 'recording')
      this.state = 'inactive'
      queueMicrotask(() => this.onstop?.())
    },
    push(part) {
      this.ondataavailable?.({ data: new Blob([part]) })
    },
  }
}

function fixture(t, { resume, startVertical, vertical = false } = {}) {
  const wait = Promise.withResolvers()
  const done = Promise.withResolvers()
  const sent = [],
    statuses = [],
    paths = [],
    recorders = [],
    generations = []
  let now = 0,
    pending = 0,
    peak = 0
  t.mock.method(performance, 'now', () => now)
  t.mock.method(globalThis, 'fetch', async (path, { body, signal }) => {
    paths.push(path)
    if (path === '/youtube/stop') {
      assert.deepEqual(JSON.parse(body), { id: 'offline-test' })
      return { ok: true, json: () => ({}) }
    }
    if (path === '/youtube/resume') {
      const arg = JSON.parse(body)
      assert.equal(arg.id, 'offline-test')
      generations.push(arg.generation)
      const value = resume
        ? await resume(arg, signal)
        : { status: 'ended', message: 'YouTube already closed the event.' }
      return { ok: true, json: () => value }
    }
    assert.match(path, /^\/youtube\/chunk\/offline-test(?:\/\d+)?$/)
    assert(body instanceof Blob && body.size <= mb)
    peak = Math.max(peak, ++pending)
    sent.push(body)
    try {
      if (sent.length === 1) await wait.promise
    } finally {
      pending--
    }
    return { ok: true, json: () => ({}) }
  })
  const renew = () => {
    const recorder = fakeRecorder()
    recorders.push(recorder)
    return recorder
  }
  const uploader = publish({
    recorder: renew(),
    renew,
    id: 'offline-test',
    generation: 0,
    finish: done.resolve,
    status: (value) => statuses.push(value),
    startupMs: 0,
    startVertical,
    vertical,
  })
  return {
    sent,
    paths,
    statuses,
    recorders,
    generations,
    clock: (ms) => {
      now = ms
    },
    push: (part) => recorders.at(-1).push(part),
    stop: () => uploader.stop(),
    dispose: () => uploader.dispose(),
    ack: wait.resolve,
    fail: wait.reject,
    done: done.promise,
    peak: () => peak,
  }
}

test('the initial reserve batches early fragments once then drains subsequent ones immediately', async (t) => {
  const body = []
  const recorder = fakeRecorder()
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const pause = Promise.withResolvers()
  const setTimeout = globalThis.setTimeout
  let reserved = false
  t.mock.method(globalThis, 'setTimeout', (resume, ms) => {
    if (ms === 410) {
      reserved = true
      pause.promise.then(resume)
    } else {
      return setTimeout(resume, ms)
    }
  })
  t.mock.method(globalThis, 'fetch', async (_url, req) => {
    body.push(req.body)
    return { ok: true, json: async () => ({}) }
  })
  const done = Promise.withResolvers()
  const uploader = publish({
    recorder,
    renew: assert.fail,
    id: 'fake',
    generation: 0,
    vertical: false,
    finish: done.resolve,
    status() {},
    startupMs: 660,
  })
  const fragment = (time, text) => {
    now = time
    recorder.ondataavailable({ data: new Blob([text]) })
  }
  fragment(250, 'a')
  fragment(500, 'b')
  assert.equal(body.length, 0)
  assert(reserved)
  now = 660
  pause.resolve()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(await body[0].text(), 'ab')
  fragment(750, 'c')
  assert.equal(await body[1].text(), 'c')
  uploader.stop()
  assert.equal(await done.promise, '')
})

test('short encoder stalls drain immediately in order and preserve the last bytes before stop', async (t) => {
  const f = fixture(t)
  f.push('')
  f.push('A')
  assert.equal(f.sent.length, 1)
  for (let i = 0; i < 45; i++) f.push('B')
  assert(f.statuses.every((value) => !value))
  f.clock(4500)
  f.push('C')
  assert.match(f.statuses.at(-1), /4\.5 s/)
  assert.equal(f.sent.length, 1)
  f.ack()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(f.statuses.at(-1), '')
  f.push('D')
  f.stop()
  assert.equal(await f.done, '')
  assert.equal(await new Blob(f.sent).text(), 'A' + 'B'.repeat(45) + 'CD')
  assert.equal(f.sent.length, 3)
  assert.equal(f.peak(), 1)
  assert.equal(f.paths.at(-1), '/youtube/stop')
})

test('queued fragments are sliced without losing or duplicating bytes', async (t) => {
  const f = fixture(t)
  const data = Buffer.alloc(mb * 2 + 37, 72)
  data[mb - 1] = 9
  data[mb] = 11
  f.push(data)
  f.push('last')
  f.stop()
  f.ack()
  assert.equal(await f.done, '')
  assert.deepEqual(
    f.sent.map((b) => b.size),
    [mb, mb, 41],
  )
  assert.deepEqual(Buffer.from(await new Blob(f.sent).arrayBuffer()), Buffer.concat([data, Buffer.from('last')]))
  assert.equal(f.peak(), 1)
})

test('a timed-out upload is never replayed and the remaining fragments are discarded', async (t) => {
  const f = fixture(t)
  f.push('first')
  f.push('next')
  f.fail(new DOMException('private data', 'TimeoutError'))
  assert.match(await f.done, /closed the event/)
  assert.deepEqual(f.paths, ['/youtube/chunk/offline-test', '/youtube/resume'])
  assert.equal(f.statuses.at(-1), '')
})

test('ten seconds of backlog triggers reconnect even with only two chunks', async (t) => {
  const f = fixture(t)
  f.push('first')
  f.clock(10_001)
  f.push('pending')
  f.ack()
  assert.match(await f.done, /closed the event/)
  assert.deepEqual(f.paths, ['/youtube/chunk/offline-test', '/youtube/resume'])
})

test('the byte limit includes in-flight data', async (t) => {
  const f = fixture(t)
  f.push('first')
  f.push(new Uint8Array(8 * mb))
  f.ack()
  assert.match(await f.done, /closed the event/)
  assert.deepEqual(f.paths, ['/youtube/chunk/offline-test', '/youtube/resume'])
})

test('a failed chunk starts a fresh recorder at the same event, with no replayed bytes', async (t) => {
  const companion = []
  const f = fixture(t, {
    vertical: true,
    resume: () => ({ status: 'ready', generation: 1, vertical: true }),
    startVertical(generation) {
      companion.push(['start', generation])
      return () => companion.push(['close', generation])
    },
  })
  f.push('partial failed header')
  f.push('obsolete fragment')
  f.fail(new Error('connection lost'))
  await new Promise(setImmediate)
  assert.equal(f.recorders.length, 2)
  assert.equal(f.recorders[0].state, 'inactive')
  assert.equal(f.recorders[1].state, 'recording')
  assert.deepEqual(companion, [
    ['start', 0],
    ['close', 0],
    ['start', 1],
  ])
  f.push('new container header')
  f.stop()
  assert.equal(await f.done, '')
  assert.deepEqual(f.paths, [
    '/youtube/chunk/offline-test',
    '/youtube/resume',
    '/youtube/chunk/offline-test/1',
    '/youtube/stop',
  ])
  assert.deepEqual(await Promise.all(f.sent.map((body) => body.text())), [
    'partial failed header',
    'new container header',
  ])
  assert.deepEqual(companion.at(-1), ['close', 1])
})

test('the chunk watchdog reconnects even when the recorder emits no events', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture(t, { resume: () => ({ status: 'ready', generation: 1 }) })
  f.clock(9999)
  t.mock.timers.tick(9999)
  assert.equal(f.paths.length, 0)
  f.clock(10000)
  t.mock.timers.tick(1)
  await new Promise(setImmediate)
  assert.deepEqual(f.paths, ['/youtube/resume'])
  assert.equal(f.recorders[1].state, 'recording')
  f.stop()
  assert.equal(await f.done, '')
})

test('a lost acknowledgement retries the same generation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let attempts = 0
  const f = fixture(t, {
    resume: () => {
      if (++attempts === 1) throw Error()
      return { status: 'ready', generation: 1 }
    },
  })
  f.recorders[0].onerror()
  await new Promise(setImmediate)
  t.mock.timers.tick(1000)
  await new Promise(setImmediate)
  assert.deepEqual(f.generations, [0, 0])
  assert.equal(f.recorders.length, 2)
  f.stop()
  assert.equal(await f.done, '')
})

test('End stream cancels a pending resume and sends exactly one stop to the same event', async (t) => {
  const resume = Promise.withResolvers()
  let signal
  const f = fixture(t, {
    resume: (_, cancel) => {
      signal = cancel
      return resume.promise
    },
  })
  f.recorders[0].onerror()
  assert.equal(signal.aborted, false)
  f.stop()
  f.stop()
  assert.equal(signal.aborted, true)
  resume.resolve({ status: 'ready', generation: 1, vertical: true })
  assert.equal(await f.done, '')
  assert.deepEqual(f.paths, ['/youtube/resume', '/youtube/stop'])
  assert.equal(f.recorders.length, 1)
})

test('unmounting during recovery abandons the request without ending the YouTube event', async (t) => {
  const resume = Promise.withResolvers()
  let signal
  const f = fixture(t, {
    resume: (_, cancel) => {
      signal = cancel
      return resume.promise
    },
  })
  f.recorders[0].onerror()
  f.dispose()
  assert.equal(signal.aborted, true)
  resume.resolve({ status: 'ready', generation: 1 })
  await new Promise(setImmediate)
  assert.deepEqual(f.paths, ['/youtube/resume'])
  assert.equal(f.recorders.length, 1)
})

test('temporary bridge responses do not turn a retry into a new start or a stop', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let attempts = 0
  const f = fixture(t, {
    resume: () => (++attempts < 3 ? { status: 'wait' } : { status: 'ready', generation: 1 }),
  })
  f.recorders[0].onerror()
  for (let j = 0; j < 3; j++) {
    await new Promise(setImmediate)
    t.mock.timers.tick(1000)
  }
  assert.deepEqual(f.paths, ['/youtube/resume', '/youtube/resume', '/youtube/resume'])
  assert.equal(f.recorders.length, 2)
  f.stop()
  assert.equal(await f.done, '')
})
