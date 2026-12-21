import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { setImmediate } from 'node:timers/promises'

const { outputFiles } = await build({
  entryPoints: ['src/shared/producerPeer.ts'],
  bundle: true,
  platform: 'browser',
  format: 'esm',
  write: false,
})
const { startProducerPeer } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
)

function fixture(t, { video = true, exchange, gathering = false } = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 })
  const audioTrack = new EventTarget()
  const videoTrack = new EventTarget()
  const requests = [],
    statuses = [],
    cues = [],
    sent = []
  const channel = {
    readyState: 'open',
    send(raw) {
      sent.push(JSON.parse(raw))
    },
    close() {
      this.readyState = 'closed'
      this.onclose()
    },
  }
  let rtc
  const old = globalThis.RTCPeerConnection
  globalThis.RTCPeerConnection = class {
    iceGatheringState = gathering ? 'gathering' : 'complete'
    transceivers = []
    constructor() {
      rtc = this
    }
    addTrack(track) {
      this.audio = track
    }
    addTransceiver(track, init) {
      this.transceivers.push({ sender: { track }, currentDirection: init.direction })
    }
    getTransceivers() {
      return this.transceivers
    }
    getSenders() {
      return [{ track: this.audio }, ...this.transceivers.map((x) => x.sender)]
    }
    removed = []
    removeTrack(sender) {
      this.removed.push(sender.track)
    }
    createDataChannel(name) {
      this.channelName = name
      return channel
    }
    async createOffer() {
      return { type: 'offer', sdp: 'initial' }
    }
    async setLocalDescription() {
      this.localDescription = { type: 'offer', sdp: 'gathered' }
    }
    async setRemoteDescription(answer) {
      this.answer = answer
    }
    close() {
      this.closed = true
    }
  }
  const peer = startProducerPeer(audioTrack, video ? videoTrack : undefined, {
    exchange: async (offer) => {
      requests.push(offer)
      return exchange ? exchange() : 'answer'
    },
    cue: (cue) => cues.push(cue),
    status: (state) => statuses.push(state),
  })
  t.after(() => {
    peer.close()
    if (old) globalThis.RTCPeerConnection = old
    else delete globalThis.RTCPeerConnection
  })
  const emit = (type, extra = {}) => channel.onmessage({ data: JSON.stringify({ type, ...extra }) })
  const delta = (delta, start_ms, end_ms) => emit('session.output_transcript.delta', { delta, start_ms, end_ms })
  const context = (topic, chat = []) => peer.context({ title: 'Games', topic, next: 'Verdict', chat })
  return { rtc, peer, channel, requests, statuses, cues, sent, emit, delta, context, audioTrack, videoTrack }
}

test('negotiates only local tracks, keeps assistant silent, waits for session.started and closes once', async (t) => {
  const x = fixture(t, { gathering: true })
  x.context('Loop')
  await setImmediate()
  assert.equal(x.rtc.audio, x.audioTrack)
  assert.deepEqual(x.rtc.transceivers, [{ sender: { track: x.videoTrack }, currentDirection: 'sendonly' }])
  assert.equal(x.rtc.channelName, 'oai-events')
  assert.deepEqual(x.requests, [])
  x.rtc.iceGatheringState = 'complete'
  await x.rtc.onicegatheringstatechange()
  await x.rtc.onicegatheringstatechange()
  assert.deepEqual(x.requests, ['gathered'])
  assert.deepEqual(x.rtc.answer, { type: 'answer', sdp: 'answer' })
  const returned = { enabled: true }
  x.rtc.ontrack({ track: returned })
  assert.equal(returned.enabled, false)
  assert.deepEqual(x.statuses, [])
  assert.deepEqual(x.sent, [])
  x.context('New subtopic')
  x.emit('session.started')
  assert.deepEqual(x.statuses, ['connected'])
  assert.equal(x.sent[0].type, 'session.thinking.append')
  x.peer.close()
  x.peer.close()
  assert.equal(x.sent.at(-1).type, 'session.close')
  assert.deepEqual(x.rtc.removed, [x.audioTrack, x.videoTrack])
  x.emit('session.closed', { reason: 'close_requested' })
  assert.equal(x.rtc.closed, true)
  assert.deepEqual(x.statuses, ['connected'])
})

test('coalesces busy chat, never sends author IDs, never sends model/tool commands, bounds updates', async (t) => {
  const x = fixture(t, { video: false })
  await setImmediate()
  x.emit('session.started')
  x.context('One')
  x.context('One')
  assert.deepEqual(x.rtc.transceivers, [])
  const msg = (id, text) => ({ id: 'private' + id, text })
  x.context('One', [msg(1, 'first')])
  x.context('One', [msg(1, 'first'), msg(2, 'stale')])
  x.context('One', [msg(3, '語'.repeat(250)), msg(4, 'newest')])
  assert.equal(x.sent.length, 2)
  t.mock.timers.tick(1800)
  assert.equal(x.sent.length, 3)
  assert.match(x.sent[2].content, /newest/)
  for (const entry of x.sent) {
    assert.equal(entry.type, 'session.thinking.append')
    assert.equal(entry.delegation_id, null)
    assert.doesNotMatch(entry.content, /private|stale/)
    assert.ok(Buffer.byteLength(entry.content) < 500)
  }
  x.emit('session.delegation.created', { content: 'notify' })
  assert.equal(x.sent.length, 3)
})

test('displays complete assistant cues, with no user captions, duplicates, malformed or late suggestions', async (t) => {
  const x = fixture(t)
  await setImmediate()
  x.delta('Check: Too early.', 1, 2)
  x.emit('session.started')
  x.context('Loop', [{ id: 'a', text: 'When did it restart?' }])
  x.emit('session.input_transcript.delta', { delta: 'Check: Never.' })
  x.delta('Try', 10, 20)
  x.delta(' this. ', 20, 100)
  x.delta('Hide the play', 100, 200)
  x.delta('head.', 200, 300)
  t.mock.timers.tick(500)
  assert.deepEqual(x.cues, [{ kind: 'try', text: 'Hide the playhead.' }])
  x.delta('Try this. Hide the playhead.', 500, 520)
  t.mock.timers.tick(300)
  x.delta('Chat: Ask when it restarted?', 900, 950)
  t.mock.timers.tick(400)
  x.delta('Check. Read out the units.', 1200, 1210)
  t.mock.timers.tick(300)
  assert.deepEqual(x.cues.slice(1), [
    { kind: 'chat', text: 'Ask when it restarted?' },
    { kind: 'check', text: 'Read out the units.' },
  ])
  let at = 1500
  for (const text of [
    'Check: Still talking',
    'Hi! Check: no.',
    'Chat: https://bad.test.',
    'Check: ' + 'repeat '.repeat(19) + '.',
    'Check: Old. Next.',
    'Try this: <svg>.',
  ]) {
    x.delta(text, at, at + 400)
    t.mock.timers.tick(1700)
    at += 1700
  }
  x.delta('Check: Nope.', 400, 500)
  x.channel.onmessage({ data: 'not json' })
  t.mock.timers.tick(400)
  assert.equal(x.cues.length, 3)
})

test('changing agenda, closing or dropping connection cancels buffered output', async (t) => {
  const x = fixture(t)
  await setImmediate()
  x.context('First')
  x.emit('session.started')
  x.delta('Check: Stale item.', 10, 20)
  t.mock.timers.tick(150)
  x.context('New')
  x.delta('Check: Old turn.', 40, 60)
  t.mock.timers.tick(300)
  x.delta('Check: Disconnected.', 460, 500)
  x.emit('session.closed', { reason: 'expired' })
  t.mock.timers.tick(22000)
  assert.deepEqual(x.statuses, ['connected', 'closed'])
  assert.deepEqual(x.cues, [])
})

test('stop while exchange is pending prevents a late answer from sending media', async (t) => {
  const deferred = Promise.withResolvers()
  const x = fixture(t, { exchange: () => deferred.promise })
  await setImmediate()
  assert.equal(x.requests.length, 1)
  x.peer.close()
  deferred.resolve('late')
  await setImmediate()
  x.emit('session.started')
  assert.equal(x.rtc.answer, undefined)
  assert.deepEqual(x.statuses, [])
})

test('startup failure emits only terminal status and tears down media transport', async (t) => {
  const x = fixture(t, {
    exchange: () => {
      throw Error('sensitive')
    },
  })
  await setImmediate()
  t.mock.timers.tick(22000)
  assert.deepEqual(x.statuses, ['error'])
  assert.ok(x.rtc.closed)
})

test('stop never waits for a silent server, and late packets are inert while draining', async (t) => {
  const x = fixture(t)
  await setImmediate()
  x.emit('session.started')
  x.peer.close()
  x.delta('Check: Too late.', 1, 10)
  t.mock.timers.tick(1001)
  assert.deepEqual(x.cues, [])
  assert.deepEqual(x.statuses, ['connected'])
  assert.ok(x.rtc.closed)
})

test('ICE timeout never creates a paid session', async (t) => {
  const x = fixture(t, { gathering: true })
  await setImmediate()
  t.mock.timers.tick(20001)
  assert.deepEqual(x.statuses, ['error'])
  assert.deepEqual(x.requests, [])
  assert.ok(x.rtc.closed)
})
