import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { build } from 'esbuild'

async function load(path) {
  const { outputFiles } = await build({
    entryPoints: [path],
    platform: 'node',
    bundle: true,
    write: false,
    format: 'esm',
  })
  return import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'))
}

const { producerFrame, startProducerMedia } = await load('src/main/windowsProducerMedia.ts')
const micPipe = 'evani-live-mic-123-a34b'

function tap(t, audio, pipe = micPipe) {
  const calls = [],
    packets = [],
    errors = []
  const rpc = {
    async ask(op, arg) {
      calls.push([op, arg])
      return audio
    },
  }
  const state = startProducerMedia({
    rpc,
    micPipe: pipe,
    onPCM: (pcm) => packets.push(pcm),
    onError: (err) => errors.push(err),
  })
  t.after(() => state.stop())
  return { ...state, calls, packets, errors }
}

test('Windows only reads the PC mic, forwards PCM unchanged and disables the tap on stop', async (t) => {
  const pcm = Buffer.from([1, 0, 0, 127]).toString('base64')
  const s = tap(t, pcm)
  await flush()
  assert.deepEqual(s.calls, [['producerMic', { pipe: micPipe, enabled: true }]])
  assert.deepEqual(s.packets, [pcm])
  s.stop()
  s.stop()
  assert.equal(s.calls.length, 2)
  assert.deepEqual(s.calls[1], ['producerMic', { pipe: micPipe, enabled: false }])
  assert.deepEqual(s.errors, [])
})

test('no desktop audio, muted samples, oversized packets or partial PCM', async (t) => {
  const desktop = tap(t, 'AQACAA==', 'evani-live-desktop-abc')
  assert.equal(desktop.errors.length, 1)
  assert.deepEqual(desktop.calls, [])
  for (const packet of [null, '', 'A'.repeat(21_336), 'AQ==', '!AAA!AAA']) {
    const s = tap(t, packet)
    await flush()
    assert.deepEqual(s.packets, [])
    s.stop()
  }
})

test('stopping while a helper request is running ignores its eventual audio', async (t) => {
  const { promise, resolve } = Promise.withResolvers()
  const s = tap(t, promise)
  s.stop()
  resolve('AQACAA==')
  await flush()
  assert.deepEqual(
    s.calls.map(([, arg]) => arg.enabled),
    [true, false],
  )
  assert.deepEqual(s.packets, [])
  assert.deepEqual(s.errors, [])
})

test('a failed media request stops sampling and does not expose RPC errors', async (t) => {
  const s = tap(t, Promise.reject(new Error('private data')))
  await flush()
  assert.deepEqual(
    s.calls.map(([, arg]) => arg.enabled),
    [true, false],
  )
  assert.equal(s.errors.length, 1)
  assert.doesNotMatch(s.errors[0], /private data/)
})

test('snapshots only use the encoder relays with complete mask geometry and reject malformed images', async () => {
  const jpeg = 'data:image/jpeg;base64,/9j/2Q=='
  const calls = []
  const rpc = {
    async ask(op, arg) {
      calls.push([op, arg])
      return jpeg
    },
  }
  const pipe = 'evani-live-sout-123-34'
  assert.equal(await producerFrame(rpc, 'evani-live-cout-123-34'), null)
  assert.equal(await producerFrame(rpc, pipe, [{ x: 8, y: 0, w: 42, h: NaN }]), null)
  assert.equal(calls.length, 0)
  assert.equal(await producerFrame(rpc, '\\\\.\\pipe\\' + pipe, [{ x: 1.7, y: 24.7, w: 466.2, h: 12 }]), jpeg)
  assert.deepEqual(calls, [['producerFrame', { pout: pipe, masks: [1, 24, 468, 13] }]])
  assert.equal(await producerFrame({ ask: async () => 'data:image/jpeg;base64,bad' }, pipe), null)
  assert.equal(
    await producerFrame(
      {
        ask: async () => {
          throw Error('ended')
        },
      },
      pipe,
    ),
    null,
  )
})

test('a Dynamic recovery frame never falls back to the full screen thumbnail', async () => {
  const { croppedThumbOf, thumbsOf } = await load('src/main/liveHelperCore.ts')
  const picker = { 'screen:456': 'data:image/jpeg;base64,/9j/AAAA' }
  const cropped = 'data:image/jpeg;base64,/9j/2Q=='
  assert.deepEqual(thumbsOf({ ...picker, cropped }), picker)
  assert.equal(croppedThumbOf({ ...picker, cropped }), cropped)
  assert.equal(croppedThumbOf(picker), null)
  assert.equal(croppedThumbOf({ ...picker, cropped: 'invalid' }), null)
})

test(
  'Windows media helper compiles and returns no media without active devices',
  { skip: process.platform !== 'win32' },
  async () => {
    const { spawnSync } = await import('node:child_process')
    const { helperSpawnArgs } = await load('src/main/liveHelperCore.ts')
    const { file, args, env } = helperSpawnArgs()
    const requests = [
      { id: 1, op: 'producerMic', pipe: micPipe, enabled: true },
      { id: 2, op: 'producerFrame', pout: 'evani-live-vout-123-abc', masks: [] },
    ]
    const result = spawnSync(file, args, {
      env: { ...process.env, ...env },
      windowsHide: true,
      timeout: 60000,
      input: requests.map((q) => JSON.stringify(q) + '\n').join(''),
      encoding: 'utf8',
    })
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stderr)
    const replies = result.stdout
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line))
    assert.deepEqual(replies, [{ ready: true }, { id: 1, ok: true, result: null }, { id: 2, ok: true, result: null }])
  },
)
