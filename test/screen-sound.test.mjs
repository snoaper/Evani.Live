import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'

const dir = mkdtempSync(join(tmpdir(), 'evani-sound-'))
const outfile = join(dir, 'screen.cjs')
await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
 export * from './preview/linkRelay'
 export * from './preview/linkSound'
 export { microphoneInput, missingSamples } from './preview/audio'
 export { screenName, screenAudio } from './preview/macScreens'
 export { Pictures } from './preview/linkFrames'
`,
  },
  bundle: true,
  platform: 'node',
  outfile,
})
const {
  relayScreen,
  relayScreenSound,
  ScreenSound,
  screenPlayout,
  Pictures,
  microphoneInput,
  missingSamples,
  screenName,
  screenAudio,
} = createRequire(import.meta.url)(outfile)
rmSync(dir, { recursive: true, force: true })
const id = 'c'.repeat(64)
test('sound follows only the on-screen Mac share and never falls back to another capture', () => {
  const source = (id, tracks) => ({ id, stream: { getAudioTracks: () => tracks } })
  const first = source('mac:1', [{ readyState: 'live' }])
  const second = source('mac:2', [{ readyState: 'live' }])
  const all = [first, second, source('mac:3', []), source('mac:4', [{ readyState: 'ended' }])]
  assert.equal(screenAudio(all, 'mac:1'), first)
  assert.equal(screenAudio(all, 'mac:2'), second)
  for (const other of ['mac:3', 'mac:4', 'link:pc', 'sample', 'image', 'mac:5']) {
    assert.equal(screenAudio(all, other), undefined)
  }
})
test('capture counters distinguish missing audio samples from unavailable browser statistics', () => {
  const count = (totalFrames, deliveredFrames) => missingSamples({ stats: { totalFrames, deliveredFrames } })
  assert.equal(count(48000, 48000), 0)
  assert.equal(count(48000, 47520), 480)
  for (const bad of [
    undefined,
    {},
    {
      get stats() {
        throw Error('Track closed')
      },
    },
  ])
    assert.equal(missingSamples(bad), null)
  for (const pair of [
    [0, 0],
    [1, 2],
    [4, -1],
    [1, NaN],
    [Infinity, 2],
  ])
    assert.equal(count(...pair), null)
})
test('virtual Link mics request mono without double speech processing, physical input settings are unchanged', () => {
  const raw = {
    channelCount: { ideal: 1 },
    sampleRate: { ideal: 48000 },
    autoGainControl: false,
    noiseSuppression: false,
    echoCancellation: false,
  }
  assert.deepEqual(microphoneInput('remote', 'Evani.Link Microphone (Virtual)'), {
    ...raw,
    deviceId: { exact: 'remote' },
  })
  assert.deepEqual(microphoneInput('', 'Default - Evani.Link Microphone'), raw)
  assert.deepEqual(microphoneInput('hp', 'HP E34m G4 USB Audio'), { deviceId: { exact: 'hp' } })
  assert.equal(microphoneInput('', ''), true)
  assert.equal(microphoneInput('', 'USB PnP Audio Device'), true)
})
test('long tab handles remain private and screen choices stay distinct after a source closes', () => {
  const tab = 'web-contents-media-stream://' + 'X'.repeat(64)
  assert.equal(screenName(tab, []), 'Mac tab')
  assert.equal(screenName(tab, [{ name: 'Mac tab' }, { name: 'Mac tab (3)' }]), 'Mac tab (2)')
  assert.equal(screenName('screen:5:0', []), 'Mac screen')
  assert.equal(screenName('window:110:0', []), 'Mac window')
  assert.equal(screenName('Game', [{ name: 'Game' }]), 'Game (2)')
})
const start = {
  type: 'started',
  source: { id },
  codec: 'pcm_s16le',
  channels: 2,
  sample_rate: 48000,
  frame_samples: 960,
}
const meta = (v) => Buffer.concat([Buffer.from([1]), Buffer.from(JSON.stringify(v))])
const audio = (seq) => {
  const frame = Buffer.alloc(26 + 3840)
  frame[0] = 3
  frame.writeBigUInt64BE(BigInt(seq), 2)
  frame.writeInt16LE(16384, 26)
  frame.writeInt16LE(-8192, 28)
  return frame
}
function packet(body) {
  const header = Buffer.alloc(4)
  header.writeUInt32BE(body.length)
  return Buffer.concat([header, body])
}
test('a PC that announces stereo then stops before the first packet never shows working audio', () => {
  const statuses = []
  const sound = new ScreenSound(
    id,
    (s) => statuses.push(s),
    () => assert.fail('Unexpected PCM'),
    () => {},
  )
  sound.read(meta(start))
  sound.read(meta({ type: 'ended', reason: 'unavailable' }))
  sound.read(audio(1))
  sound.read(meta({ type: 'ended', reason: 'unsupported' }))
  assert.deepEqual(statuses, ['connecting', 'unavailable', 'unsupported'])
})
test('after pause and rejoin the new first packet is required and duplicate sequence numbers stay silent', () => {
  const statuses = [],
    played = []
  const sound = new ScreenSound(
    id,
    (s) => statuses.push(s),
    (_, gap) => played.push(gap),
    () => {},
  )
  for (const record of [
    meta(start),
    audio(1),
    meta({ type: 'paused', reason: 'sound_off' }),
    audio(2),
    meta(start),
    meta({ type: 'idle' }),
    audio(1),
    audio(1),
    audio(2),
  ])
    sound.read(record)
  assert.deepEqual(statuses, ['connecting', 'ready', 'off', 'connecting', 'quiet', 'ready'])
  assert.deepEqual(played, [false, false, false])
})
test('heartbeats indicate an idle PC only with permission and resume on fresh stereo without another viewer', () => {
  const statuses = [],
    played = []
  const sound = new ScreenSound(
    id,
    (s) => statuses.push(s),
    (_, gap) => played.push(gap),
    () => {},
  )
  const idle = meta({ type: 'idle' })
  for (const record of [
    idle,
    meta(start),
    idle,
    idle,
    audio(1),
    idle,
    audio(1),
    audio(2),
    meta({ type: 'paused', reason: 'sound_off' }),
    idle,
    audio(3),
    meta({ type: 'ended', reason: 'unsupported' }),
    idle,
  ])
    sound.read(record)
  assert.deepEqual(statuses, ['connecting', 'quiet', 'ready', 'quiet', 'ready', 'off', 'unsupported'])
  assert.deepEqual(played, [false, false])
})
test('only stereo from the selected screen is accepted, with fragmented packets, gaps, pauses and duplicate sequences', () => {
  const status = [],
    played = []
  const sound = new ScreenSound(
    id,
    (s) => status.push(s),
    (pcm, gap) => played.push([pcm.getInt16(0, true), pcm.getInt16(2, true), gap]),
    () => {},
  )
  const reader = new Pictures(8192)
  const bytes = Buffer.concat(
    [
      audio(1),
      meta(start),
      audio(1),
      audio(2),
      audio(2),
      audio(4),
      meta({ type: 'paused', reason: 'sound_off' }),
      audio(5),
      meta({ type: 'ended', reason: 'unsupported' }),
    ].map(packet),
  )
  for (let i = 0; i < bytes.length; i += 7) reader.push(bytes.subarray(i, i + 7), sound.read)
  assert.deepEqual(status, ['connecting', 'ready', 'off', 'unsupported'])
  assert.deepEqual(played, [
    [16384, -8192, false],
    [16384, -8192, false],
    [16384, -8192, true],
  ])
  for (const bad of [
    { source: { id: 'another' } },
    { channels: 1 },
    { codec: 'other' },
    { sample_rate: 44100 },
    { frame_samples: 1024 },
  ]) {
    assert.throws(() => sound.read(meta({ ...start, ...bad })))
  }
  assert.throws(() => reader.push(Buffer.from([0, 1, 0, 0])))
  sound.read(meta(start))
  assert.throws(() => sound.read(audio(1).subarray(0, 2000)))
})
test('screen sound stays on the desktop bus with bounded delay across unequal clocks and muting flushes pending audio', () => {
  const desktop = {},
    active = new Set(),
    times = []
  const ctx = {
    currentTime: 0,
    state: 'running',
    createBuffer: (channels, n, rate) => {
      assert.equal(channels, 2)
      const data = [new Float32Array(n), new Float32Array(n)]
      return { duration: n / rate, getChannelData: (i) => data[i] }
    },
    createBufferSource: () => ({
      playbackRate: { value: 1 },
      connect: (target) => assert.equal(target, desktop),
      start(time) {
        assert.equal(this.buffer.getChannelData(0)[0], 0.5)
        assert.equal(this.buffer.getChannelData(1)[0], -0.25)
        this.end = time + this.buffer.duration / this.playbackRate.value
        times.push([time, this.end])
        active.add(this)
      },
      disconnect() {
        active.delete(this)
      },
      stop() {
        active.delete(this)
      },
    }),
  }
  const player = screenPlayout({ ctx, desktop })
  const buf = audio(1)
  const pcm = new DataView(buf.buffer, buf.byteOffset + 26, 3840)
  for (let i = 0; i < 6000; i++) {
    ctx.currentTime = i * 0.02002 + 0.009 * Math.sin(i * 0.39)
    for (const node of active) if (node.end < ctx.currentTime) node.onended()
    player.play(pcm, false)
    assert(active.size <= 8)
    const [time, end] = times.at(-1)
    assert(time >= ctx.currentTime && end - ctx.currentTime < 0.14)
    if (i > 0) assert.equal(time, times[i - 1][1])
  }
  for (let i = 0; i < 100; i++) player.play(pcm, false)
  assert(active.size <= 8)
  player.clear()
  assert.equal(active.size, 0)
})
class Response extends EventEmitter {
  setTimeout() {}
  writeHead(status, headers) {
    this.status = status
    this.headers = headers
    this.headersSent = true
    return this
  }
  flushHeaders() {}
  end() {
    this.writableEnded = true
    return this
  }
  write() {
    return true
  }
}
test('only the current watch may attach computer sound, and its lifetime ends with the picture', () => {
  const requests = [],
    closed = []
  const api = {
    stream(route, write, end) {
      requests.push(route)
      if (route.endsWith('/sound')) write(packet(meta(start)))
      return {
        close() {
          closed.push(route)
        },
      }
    },
  }
  const video = new Response(),
    sound = new Response()
  relayScreen(api, id, video, 'jpeg')
  const view = video.headers['X-Evani-View']
  assert.equal(relayScreenSound(id, 'other', new Response()).status, 409)
  assert.equal(requests.length, 1)
  relayScreenSound(id, view, sound)
  assert.equal(sound.status, 200)
  assert.equal(requests[1], '/v1/screen/sources/' + id + '/sound')
  sound.emit('close')
  assert.deepEqual(closed, [requests[1]])
  const again = new Response()
  relayScreenSound(id, view, again)
  video.emit('close')
  assert.equal(again.writableEnded, true)
  assert.equal(closed.length, 3)
  assert.equal(relayScreenSound(id, view, new Response()).status, 409)
  assert.equal(requests.length, 3)
})
