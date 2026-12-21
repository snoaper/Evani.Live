import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

// Inject a fake peer and DOM at the module boundary. No real devices,
// network sessions, browser windows or system audio are involved.
const { outputFiles } = await build({
  entryPoints: ['src/renderer/src/windowsPeer.ts'],
  external: ['../../shared/producerPeer'],
  bundle: true,
  format: 'cjs',
  write: false,
})
const load = new Function('module', 'require', 'AudioContext', 'Image', 'document', outputFiles[0].text)
const jpeg = 'data:image/jpeg;base64,/9j/AAAA'

function fixture(t) {
  const module = {}
  const audio = { stop: t.mock.fn() }
  const video = { stop: t.mock.fn(), requestFrame: t.mock.fn() }
  const output = { stream: { getAudioTracks: () => [audio], getTracks: () => [audio] } }
  const sources = []
  const images = []
  const drawing = {
    clearRect: t.mock.fn(),
    drawImage: t.mock.fn(),
    fillRect: t.mock.fn(),
    fillText: t.mock.fn(),
    save: t.mock.fn(),
    resetTransform: t.mock.fn(),
    restore: t.mock.fn(),
  }
  const calls = []
  const peer = { context: t.mock.fn(), close: t.mock.fn() }
  const context = {
    state: 'running',
    currentTime: 0,
    resume: async () => {},
    close: t.mock.fn(async () => {}),
    createMediaStreamDestination: () => output,
    createBuffer(channels, size, rate) {
      assert.equal(channels, 1)
      assert.equal(rate, 16000)
      const pcm = new Float32Array(size)
      return { duration: size / rate, getChannelData: () => pcm }
    },
    createBufferSource() {
      const source = {
        start: t.mock.fn(),
        stop: t.mock.fn(),
        connect(node) {
          assert.equal(node, output)
        },
        disconnect: t.mock.fn(),
      }
      sources.push(source)
      return source
    },
  }
  function Image() {
    this.naturalWidth = this.naturalHeight = 640
    this.removeAttribute = t.mock.fn()
    images.push(this)
  }
  const canvas = {
    getContext: () => drawing,
    captureStream: () => ({ getVideoTracks: () => [video] }),
  }
  drawing.canvas = canvas
  const document = { createElement: t.mock.fn(() => canvas) }
  function startProducerPeer(...args) {
    calls.push(...args)
    return peer
  }
  load(
    module,
    () => ({ startProducerPeer }),
    function AudioContext() {
      return context
    },
    Image,
    document,
  )
  const status = t.mock.fn()
  const hostSpeech = t.mock.fn()
  const start = (screen, director = false) => module.exports.startWindowsPeer({ status, hostSpeech }, screen, director)
  return { start, audio, video, sources, images, drawing, calls, peer, context, document, canvas, status, hostSpeech }
}

test('host speech is private to the running Windows audio graph and stops on close', (t) => {
  const { start, calls, hostSpeech, context } = fixture(t)
  const stream = start(false)
  const speak = calls[2].hostSpeech
  speak('Wel', true)
  speak('come', false)
  context.state = 'suspended'
  speak(' muted', false)
  context.state = 'running'
  speak('again', false)
  stream.close()
  speak(' late', false)
  assert.deepEqual(
    hostSpeech.mock.calls.map((c) => c.arguments),
    [
      ['Wel', true],
      ['come', false],
      ['again', true],
    ],
  )
})

test('Windows relay emits signed LE mono PCM, caps backlog and releases sources on close', (t) => {
  const { start, audio, sources, calls, peer, document, context, status } = fixture(t)
  const stream = start(false)
  assert.equal(calls[0], audio)
  assert.equal(calls[1], undefined)
  stream.frame(jpeg)
  assert.equal(document.createElement.mock.callCount(), 0)
  stream.context({ topic: 'Now' })
  assert.equal(peer.context.mock.callCount(), 1)
  for (const bad of ['', 'bad!!', 'AAAA', 'A'.repeat(43000)]) stream.audio(bad)
  assert.equal(sources.length, 0)
  const pcm = Buffer.alloc(3840)
  pcm.writeInt16LE(-32768)
  pcm.writeInt16LE(16384, 2)
  const send = () => stream.audio(pcm.toString('base64'))
  send()
  send()
  assert.deepEqual([...sources[0].buffer.getChannelData(0).slice(0, 3)], [-1, 0.5, 0])
  assert.equal(sources[0].start.mock.calls[0].arguments[0], 0.04)
  assert.equal(sources[1].start.mock.calls[0].arguments[0], 0.16)
  sources[0].onended()
  send()
  send()
  assert.equal(sources[0].stop.mock.callCount(), 0)
  assert.equal(sources[1].stop.mock.callCount(), 1)
  assert.equal(sources.at(-1).start.mock.calls[0].arguments[0], 0.04)
  const late = Buffer.alloc(32000)
  late.writeInt16LE(-16384, late.length - 2)
  stream.audio(late.toString('base64'))
  assert.equal(sources.at(-1).buffer.duration, 0.4)
  assert.equal(sources.at(-1).buffer.getChannelData(0).at(-1), -0.5)
  stream.close()
  stream.close()
  send()
  stream.context({ topic: 'Late' })
  calls[2].status('error')
  assert.equal(sources.length, 5)
  assert.ok(sources.every((node) => node.disconnect.mock.callCount() === 1))
  assert.equal(peer.context.mock.callCount(), 1)
  assert.equal(status.mock.callCount(), 0)
  for (const method of [context.close, audio.stop, peer.close]) assert.equal(method.mock.callCount(), 1)
})

test('screen sharing accepts only fresh JPEGs, letterboxes and cancels pending decode on peer failure', (t) => {
  const { start, video, audio, calls, images, drawing, context, status } = fixture(t)
  const stream = start(true)
  assert.equal(calls[1], video)
  stream.frame('https://example.invalid/screen')
  stream.frame(jpeg + 'A'.repeat(400000))
  assert.equal(images.length, 0)
  stream.frame(jpeg)
  const outdated = images[0].onload
  stream.frame(jpeg)
  outdated()
  images[1].onload()
  assert.deepEqual(drawing.drawImage.mock.calls[0].arguments, [images[1], 140, 0, 360, 360])
  assert.equal(video.requestFrame.mock.callCount(), 1)
  stream.frame(jpeg)
  const pending = images[2].onload
  calls[2].status('error')
  assert.equal(status.mock.calls[0].arguments[0], 'error')
  assert.equal(images[2].onload, null)
  pending()
  stream.frame(jpeg)
  assert.equal(images.length, 3)
  assert.equal(drawing.drawImage.mock.callCount(), 1)
  for (const method of [context.close, audio.stop, video.stop]) assert.equal(method.mock.callCount(), 1)
})

test('unsupported video releases the audio graph before returning a startup error', (t) => {
  const { start, canvas, context, audio, calls } = fixture(t)
  canvas.getContext = () => null
  assert.throws(() => start(true), /video unavailable/)
  assert.equal(calls.length, 0)
  assert.equal(context.close.mock.callCount(), 1)
  assert.equal(audio.stop.mock.callCount(), 1)
})

test('director uses only numbered private tiles and cancels older batches on replacement or close', (t) => {
  const { start, images, drawing, video, canvas } = fixture(t)
  const stream = start(true, true)
  assert.deepEqual([canvas.width, canvas.height], [960, 540])
  stream.frame(jpeg)
  assert.equal(images.length, 0)
  const board = {
    program: jpeg,
    sources: [
      { kind: 'camera', slot: 1, data: jpeg },
      { kind: 'screen', slot: 3, data: jpeg },
      { kind: 'camera', slot: 5, data: jpeg },
      { kind: 'screen', slot: 4, data: 'https://example.invalid' },
      { kind: 'other', slot: 1, data: jpeg },
    ],
  }
  stream.board(board)
  assert.equal(images.length, 3)
  const previous = images[0].onload
  stream.board(board)
  previous()
  assert.ok(images.slice(0, 3).every((i) => i.onload === null))
  for (const i of images.slice(3).reverse()) i.onload()
  assert.equal(video.requestFrame.mock.callCount(), 1)
  assert.deepEqual(
    drawing.fillText.mock.calls.map((c) => c.arguments[0]),
    ['PROGRAM', 'CAMERA 1 (host)', 'SCREEN 3'],
  )
  stream.board({ program: null, sources: [] })
  assert.equal(drawing.clearRect.mock.callCount(), 2)
  assert.equal(drawing.drawImage.mock.callCount(), 3)
  stream.board(board)
  const pending = images.at(-1).onload
  stream.close()
  pending()
  assert.ok(images.every((i) => i.onload === null))
  assert.equal(video.requestFrame.mock.callCount(), 2)
})
