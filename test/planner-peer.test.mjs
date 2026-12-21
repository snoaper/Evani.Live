import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { setImmediate } from 'node:timers/promises'

const { outputFiles } = await build({
  entryPoints: ['src/shared/plannerPeer.ts'],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  write: false,
})
const { startPlannerPeer } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
)

class Track extends EventTarget {
  kind = 'audio'
  readyState = 'live'
  stop() {
    this.readyState = 'ended'
  }
}
class Stream {
  constructor(tracks) {
    this.tracks = tracks
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === 'audio')
  }
  getTracks() {
    return this.tracks
  }
}
function connect(t, options = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  function replace(target, key, value) {
    const prev = Object.getOwnPropertyDescriptor(target, key)
    Object.defineProperty(target, key, { value, configurable: true })
    t.after(() => (prev ? Object.defineProperty(target, key, prev) : delete target[key]))
  }
  const input = new Track(),
    remote = new Track()
  const microphone = new Stream([input])
  const constraints = [],
    offers = [],
    statuses = [],
    lines = [],
    sent = []
  let rtc, speaker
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
  replace(globalThis, 'window', new EventTarget())
  replace(globalThis, 'MediaStream', Stream)
  replace(
    globalThis,
    'Audio',
    class {
      constructor() {
        speaker = this
      }
      async play() {
        if (options.noPlayback) throw Error('private')
        this.playing = true
      }
      pause() {
        this.playing = false
      }
    },
  )
  replace(navigator, 'mediaDevices', {
    async getUserMedia(opts) {
      constraints.push(opts)
      if (options.deny) throw Error('private')
      await options.permission
      return microphone
    },
  })
  replace(
    globalThis,
    'RTCPeerConnection',
    class {
      iceGatheringState = 'complete'
      sentTracks = []
      constructor() {
        rtc = this
      }
      addTrack(track) {
        this.sentTracks.push(track)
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
      async setRemoteDescription(description) {
        this.answer = description
        this.ontrack({ track: remote })
      }
      close() {
        this.closed = true
      }
    },
  )
  const peer = startPlannerPeer({
    async exchange(offer) {
      offers.push(offer)
      await options.exchange
      return 'answer'
    },
    hostLine: options.hostLine,
    transcript(...entry) {
      lines.push(entry)
    },
    status(...entry) {
      statuses.push(entry)
    },
  })
  const emit = (type, event = {}) => channel.onmessage({ data: JSON.stringify({ type, ...event }) })
  const delta = (direction, delta, start_ms, end_ms) =>
    emit('session.' + direction + '_transcript.delta', { delta, start_ms, end_ms })
  t.after(() => peer.close())
  return {
    peer,
    input,
    remote,
    constraints,
    offers,
    statuses,
    lines,
    sent,
    channel,
    emit,
    delta,
    get rtc() {
      return rtc
    },
    get speaker() {
      return speaker
    },
  }
}

test('planning requests one echo-cancelled mic, plays only incoming audio and asks for a draft in session', async (t) => {
  const x = connect(t)
  x.peer.summarize()
  await setImmediate()
  assert.equal(x.constraints.length, 1)
  assert.equal(x.constraints[0].video, false)
  assert.equal(x.constraints[0].audio.echoCancellation, true)
  assert.deepEqual(x.offers, ['gathered'])
  assert.deepEqual(x.rtc.sentTracks, [x.input])
  assert.equal(x.rtc.channelName, 'oai-events')
  assert.deepEqual(x.speaker.srcObject.getTracks(), [x.remote])
  assert.equal(x.speaker.playing, true)
  assert.deepEqual(x.statuses, [['connecting']])
  assert.deepEqual(x.sent, [])
  x.emit('session.started')
  assert.equal(x.statuses.at(-1)[0], 'connected')
  x.peer.summarize()
  x.peer.summarize()
  assert.equal(x.sent.length, 1)
  assert.equal(x.sent[0].type, 'session.instructions.append')
  assert.equal(x.sent[0].delegation_id, null)
  assert.match(x.sent[0].content, /show title/i)
  x.peer.close()
  assert.equal(x.sent[1].type, 'session.close')
  assert.equal(x.speaker.playing, false)
  assert.equal(x.speaker.srcObject, null)
  assert.equal(x.input.readyState, 'ended')
  assert.equal(x.remote.readyState, 'ended')
  x.emit('session.closed')
  assert.equal(x.rtc.closed, true)
  assert.equal(x.statuses.length, 2)
})

test('lineup updates are bounded context, never instructions, and shut down safely on send failure', async (t) => {
  const x = connect(t)
  await setImmediate()
  const content = JSON.stringify({ type: 'untrusted lineup', selected: 2, topic: 'Choose a game' })
  x.peer.lineup(content)
  x.emit('session.started')
  x.peer.lineup('🎲'.repeat(121))
  assert.deepEqual(x.sent, [])
  x.peer.lineup(content)
  assert.deepEqual(x.sent, [{ type: 'session.thinking.append', event_id: 'lineup_1', delegation_id: null, content }])
  x.channel.send = () => {
    throw Error('Transport internals')
  }
  x.peer.lineup(content)
  x.peer.lineup(content)
  assert.equal(x.input.readyState, 'ended')
  assert.equal(x.remote.readyState, 'ended')
  assert.equal(x.statuses.at(-1)[0], 'error')
  assert.doesNotMatch(x.statuses.at(-1)[1], /Transport internals/)
})

test('interleaved captions are independent, commit once and stop with the user', async (t) => {
  const x = connect(t)
  await setImmediate()
  x.emit('session.started')
  x.delta('output', 'Show ti', 80, 160)
  x.delta('input', 'Great', 60, 180)
  x.delta('output', 'tle One.', 170, 220)
  x.delta('output', 'old', 10, 20)
  x.delta('input', '.', 180, 200)
  assert.deepEqual(x.lines, [
    ['producer', 'Show ti', false],
    ['you', 'Great', false],
    ['producer', 'Show title One.', false],
    ['you', 'Great.', false],
  ])
  t.mock.timers.tick(1300)
  assert.deepEqual(x.lines.slice(4), [
    ['producer', 'Show title One.', true],
    ['you', 'Great.', true],
  ])
  x.delta('output', 'End of plan.', 1800, 2200)
  x.peer.close()
  x.peer.close()
  x.delta('output', 'late', 2400, 2800)
  t.mock.timers.tick(3000)
  assert.deepEqual(x.lines.slice(6), [
    ['producer', 'End of plan.', false],
    ['producer', 'End of plan.', true],
  ])
  assert.equal(x.rtc.closed, true)
})

test('stopping during a mic permission request immediately discards a late track without billing', async (t) => {
  const permission = Promise.withResolvers()
  const x = connect(t, { permission: permission.promise })
  x.peer.close()
  permission.resolve()
  await setImmediate()
  assert.equal(x.input.readyState, 'ended')
  assert.deepEqual(x.offers, [])
  assert.equal(x.rtc, undefined)
})

test('late answers cannot restart a stopped planning conversation', async (t) => {
  const exchange = Promise.withResolvers()
  const x = connect(t, { exchange: exchange.promise })
  await setImmediate()
  x.peer.close()
  exchange.resolve()
  await setImmediate()
  assert.equal(x.input.readyState, 'ended')
  assert.equal(x.speaker, undefined)
  assert.equal(x.rtc.closed, true)
})

test('a session stops inside the one dollar planning cap with no automatic reconnect', async (t) => {
  const x = connect(t)
  await setImmediate()
  x.emit('session.started')
  t.mock.timers.tick(20 * 60_000 - 10_000)
  t.mock.timers.tick(1001)
  assert.equal(x.statuses.at(-1)[0], 'closed')
  assert.equal(x.input.readyState, 'ended')
  assert.equal(x.remote.readyState, 'ended')
  assert.equal(x.rtc.closed, true)
  assert.deepEqual(x.offers, ['gathered'])
})

test('no billed session when mic access is declined', async (t) => {
  const x = connect(t, { deny: true })
  await setImmediate()
  assert.equal(x.statuses.at(-1)[0], 'error')
  assert.doesNotMatch(JSON.stringify(x.statuses), /private/)
  assert.deepEqual(x.offers, [])
})

test('playback failure closes the mic and connection without exposing platform errors', async (t) => {
  const x = connect(t, { noPlayback: true })
  await setImmediate()
  assert.equal(x.statuses.at(-1)[0], 'error')
  assert.doesNotMatch(JSON.stringify(x.statuses), /private/)
  assert.equal(x.input.readyState, 'ended')
  assert.equal(x.rtc.closed, true)
})

test('leaving the studio releases local and remote tracks and suppresses further transcript updates', async (t) => {
  const x = connect(t)
  await setImmediate()
  x.emit('session.started')
  x.delta('output', 'Plan complete.', 10, 120)
  window.dispatchEvent(new Event('pagehide'))
  x.delta('output', 'Late caption.', 130, 150)
  x.emit('session.closed')
  assert.deepEqual(x.lines, [
    ['producer', 'Plan complete.', false],
    ['producer', 'Plan complete.', true],
  ])
  assert.equal(x.input.readyState, 'ended')
  assert.equal(x.remote.readyState, 'ended')
  assert.equal(x.speaker.playing, false)
  assert.equal(x.rtc.closed, true)
})

test('only settled host audio is eligible for thumbnail commands, with original speech time', async (t) => {
  const heard = []
  const x = connect(t, { hostLine: (...line) => heard.push(line) })
  await setImmediate()
  x.emit('session.started')
  t.mock.timers.tick(2000)
  x.delta('output', 'Publish number one.', 50, 520)
  x.delta('input', 'Publish', 350, 700)
  x.delta('input', ' number two', 710, 1300)
  assert.deepEqual(heard, [])
  t.mock.timers.tick(1300)
  assert.deepEqual(heard, [['Publish number two', 100350]])
  x.delta('input', 'Publish three', 2400, 2900)
  x.emit('session.closed')
  t.mock.timers.tick(1800)
  assert.equal(heard.length, 1)
  assert.deepEqual(x.lines.at(-1), ['you', 'Publish three', true])
})

test('no thumbnail command is inferred from interrupted speech or local stop', async (t) => {
  const x = connect(t, { hostLine: () => assert.fail('stopped input must not run') })
  await setImmediate()
  x.emit('session.started')
  x.delta('input', 'publish two', 10, 420)
  x.peer.close()
  t.mock.timers.tick(1800)
})
